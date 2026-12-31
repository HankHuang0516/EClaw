'use strict';
/* 看板卡 1420 Dot event47352-1：真 PostgreSQL 並行註冊/撤銷驗收。
   假 pool 測不到真交易/advisory lock/列鎖交錯，本檔用 pg Pool 真連
   HUB1420_TEST_DATABASE_URL（CI 由 .github/workflows/hub-app1420-postgres-ci.yml
   的 postgres:17 service 提供），建表用模組 prepare()/SCHEMA（ensure），
   真 HTTP 並行 Promise.all 同時 push-registrations 與 logout/revoke-one/
   revoke-all 多輪，斷言最終不半套：裝置 revoked 則 push 0 筆（註冊先成功
   也被撤銷刪掉），不得 revoked+push 殘留。
   無 HUB1420_TEST_DATABASE_URL 時整組 skip 並明寫（本地無 PG 不假驗）；
   依賴（pg/express/模組）延到 beforeAll 才載入，skip 路徑不需 deps。 */
const DATABASE_URL = process.env.HUB1420_TEST_DATABASE_URL || '';
if (!DATABASE_URL) {
    console.warn('[hub-app1420-postgres] SKIP: HUB1420_TEST_DATABASE_URL 未設定，'
        + '真 PostgreSQL 並行驗收未跑（CI postgres:17 service 會提供）；不以假 pool 代替。');
}
const testPg = DATABASE_URL ? test : test.skip;

describe('hub app 1420 真 PostgreSQL 並行註冊/撤銷（Dot event47352-1）', () => {
    let pool, server, base, runId;
    const outcomes = { push200: 0, push401: 0 };

    beforeAll(async () => {
        if (!DATABASE_URL) return; // skip 路徑：不載入 pg/express、不連線
        const { Pool } = require('pg');
        const express = require('express');
        const hubApp = require('../../aihankapps-hub-app1420');
        pool = new Pool({ connectionString: DATABASE_URL, max: 20 });
        pool.on('error', err => { console.error('[hub-app1420-postgres] pool error', err && err.message); });
        await hubApp.prepare(pool); // 模組 ensure/schema 建表（aihankapps_hub_devices/push_registrations）
        await pool.query("DELETE FROM aihankapps_hub_push_registrations WHERE identity LIKE 'admin:pg1420-%'");
        await pool.query("DELETE FROM aihankapps_hub_devices WHERE identity LIKE 'admin:pg1420-%'");
        runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        const app = express();
        const mod = hubApp.create({
            getPool: () => pool,
            epochOf: () => 'pg1420-epoch',
            identityOf: async req => req.get('x-test-id')
                || ((await mod.deviceOf(req).catch(() => null)) || {}).identity || null,
            primaryIdentityOf: async req => req.get('x-test-primary') || null,
            disabledOf: () => new Set(),
            verifyIdentity: async id => typeof id === 'string' && id.startsWith('admin:'),
            loadAlerts: async () => ({ computedAt: Date.now(), alerts: [] }),
        });
        mod.mountApi(app);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        base = 'http://127.0.0.1:' + server.address().port;
    }, 30000);

    afterAll(async () => {
        if (!DATABASE_URL) return;
        try {
            if (pool) {
                await pool.query("DELETE FROM aihankapps_hub_push_registrations WHERE identity LIKE 'admin:pg1420-%'");
                await pool.query("DELETE FROM aihankapps_hub_devices WHERE identity LIKE 'admin:pg1420-%'");
            }
        } finally {
            if (server) {
                if (server.closeAllConnections) server.closeAllConnections();
                await new Promise(resolve => server.close(resolve));
            }
            if (pool) await pool.end();
        }
    }, 30000);

    async function call(method, pathName, { identity, cookie, body } = {}) {
        const headers = {};
        if (identity) { headers['x-test-id'] = identity; headers['x-test-primary'] = identity; }
        if (cookie) headers.cookie = cookie;
        if (body !== undefined) headers['content-type'] = 'application/json';
        const res = await fetch(base + pathName, {
            method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        let parsed = null;
        try { parsed = JSON.parse(text); } catch (_) { /* 非 JSON 留 null，斷言 status */ }
        const setCookies = typeof res.headers.getSetCookie === 'function'
            ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
        const deviceCookie = setCookies
            .map(c => String(c).split(';')[0])
            .find(c => c.startsWith('aihankapps_hub_device=') && c.length > 'aihankapps_hub_device='.length);
        return { status: res.status, body: parsed, deviceCookie };
    }

    async function createDevice(round) {
        const identity = 'admin:pg1420-' + runId + '-' + round;
        const created = await call('POST', '/app/devices', { identity, body: { label: 'pg1420' } });
        expect(created.status).toBe(200);
        expect(created.deviceCookie).toBeTruthy();
        return { identity, deviceId: created.body.device.id, cookie: created.deviceCookie };
    }

    async function finalState(deviceId, identity) {
        const dev = await pool.query(
            'SELECT revoked_at FROM aihankapps_hub_devices WHERE id = $1', [deviceId]);
        const push = await pool.query(
            'SELECT COUNT(*)::int AS n FROM aihankapps_hub_push_registrations WHERE device_id = $1 OR identity = $2',
            [deviceId, identity]);
        return { revokedAt: dev.rows[0] && dev.rows[0].revoked_at, pushCount: push.rows[0].n };
    }

    testPg('基準（非並行）：註冊成功 push 1 筆，登出後裝置 revoked 且 push 0 筆', async () => {
        const { identity, deviceId, cookie } = await createDevice('base');
        const reg = await call('POST', '/app/push-registrations', {
            cookie, body: { platform: 'android', endpoint: 'fcm-pg1420-' + runId + '-base' },
        });
        expect(reg.status).toBe(200);
        expect((await finalState(deviceId, identity)).pushCount).toBe(1);
        const out = await call('POST', '/app/logout', { cookie, body: {} });
        expect(out.status).toBe(200);
        const fin = await finalState(deviceId, identity);
        expect(fin.revokedAt).toBeTruthy();
        expect(fin.pushCount).toBe(0);
    }, 60000);

    testPg('真並行多輪：push-registrations 與 logout/revoke-one/revoke-all 同時，最終不半套', async () => {
        const modes = ['logout', 'revoke-one', 'revoke-all'];
        const rounds = 18; // 每種撤銷路徑 6 輪，每輪 3 筆註冊與撤銷真並行
        for (let round = 0; round < rounds; round++) {
            const mode = modes[round % modes.length];
            const { identity, deviceId, cookie } = await createDevice(round);
            const pushes = [0, 1, 2].map(i => () => call('POST', '/app/push-registrations', {
                cookie,
                body: { platform: 'android', endpoint: 'fcm-pg1420-' + runId + '-' + round + '-' + i },
            }));
            const revoke = () => (mode === 'logout'
                ? call('POST', '/app/logout', { cookie, body: {} })
                : mode === 'revoke-one'
                    ? call('DELETE', '/app/devices/' + deviceId, { identity, cookie })
                    : call('POST', '/app/devices/revoke-all', { identity, cookie, body: {} }));
            // 交替發起順序，兩種交錯（註冊先/撤銷先）都盡量打到；同 tick 全數發出真並行。
            const thunks = round % 2 ? [revoke, ...pushes] : [...pushes, revoke];
            const results = await Promise.all(thunks.map(fn => fn()));
            const revokeResult = round % 2 ? results[0] : results[results.length - 1];
            const pushResults = round % 2 ? results.slice(1) : results.slice(0, -1);
            expect(revokeResult.status).toBe(200);
            for (const r of pushResults) {
                // 註冊先完成 200（隨後被撤銷刪掉）或撤銷先完成 401（不寫入）；不得 503/半套成功。
                expect([200, 401]).toContain(r.status);
                if (r.status === 200) outcomes.push200++; else outcomes.push401++;
            }
            const fin = await finalState(deviceId, identity);
            expect(fin.revokedAt).toBeTruthy(); // 撤銷必完成
            expect(fin.pushCount).toBe(0); // 不得 revoked+push 殘留
        }
        console.log('[hub-app1420-postgres] race outcomes push200=' + outcomes.push200
            + ' push401=' + outcomes.push401 + ' rounds=' + rounds);
    }, 120000);
});
