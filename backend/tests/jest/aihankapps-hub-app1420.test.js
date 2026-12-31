'use strict';
/* 看板卡 1420 B段：記住裝置（雜湊/400天滑動/清單/撤銷/換碼失效）與待裁決計數權限。 */
const express = require('express');
const supertest = require('supertest');
const hubApp = require('../../aihankapps-hub-app1420');
const fs = require('fs');
const path = require('path');

function fakePool() {
    const rows = [];
    return { rows, query: async (sql, v) => {
        if (/INSERT INTO aihankapps_hub_devices/.test(sql)) {
            rows.push({ id: v[0], identity: v[1], token_hash: v[2], label: v[3], epoch: v[4],
                created_at: v[5], last_seen_at: v[6], expires_at: v[7], revoked_at: null });
            return { rows: [], rowCount: 1 };
        }
        if (/WHERE token_hash/.test(sql)) return { rows: rows.filter(r => r.token_hash === v[0]) };
        if (/SET last_seen_at/.test(sql)) { const r = rows.find(x => x.id === v[0]); if (r) { r.last_seen_at = v[1]; r.expires_at = v[2]; } return { rows: [], rowCount: r ? 1 : 0 }; }
        if (/WHERE identity = \$1 AND epoch/.test(sql)) return { rows: rows.filter(r => r.identity === v[0] && r.epoch === v[1] && !r.revoked_at && r.expires_at > v[2]) };
        if (/SET revoked_at = \$3/.test(sql)) { const r = rows.find(x => x.id === v[0] && x.identity === v[1] && !x.revoked_at); if (r) r.revoked_at = v[2]; return { rows: [], rowCount: r ? 1 : 0 }; }
        if (/SET revoked_at = \$2/.test(sql)) { let n = 0; rows.forEach(r => { if (r.identity === v[0] && !r.revoked_at) { r.revoked_at = v[1]; n++; } }); return { rows: [], rowCount: n }; }
        return { rows: [], rowCount: 0 };
    } };
}
function app(pool, state) {
    const a = express();
    const mod = hubApp.create({ getPool: () => pool, now: () => state.t, epochOf: () => state.epoch,
        identityOf: async req => req.get('x-test-id') || null,
        loadAlerts: async () => ({ computedAt: state.t, alerts: [
            { triage: { state: 'human' } },
            { triage: { state: 'human', working: true } },
            { triage: { state: 'human' }, ack: { plan: 'x' } },
            { triage: { state: 'human' }, ack: {}, ask: '要不要?' },
            { triage: { state: 'auto' } }] }) });
    mod.mountApi(a);
    a.get('/touch', async (req, res) => { const d = await mod.touch(req, res); return d ? res.json({ ok: true, identity: d.identity }) : res.status(401).json({ ok: false }); });
    return a;
}
const cookieOf = res => (res.headers['set-cookie'] || []).join(';').split(';')[0];

describe('hub app 1420 B段', () => {
    test('needsHank 同算法計數', () => {
        expect(hubApp.countNeedsHank([{ triage: { state: 'human' } }, null, {}])).toBe(1);
        expect(hubApp.MANIFEST.display).toBe('standalone');
        expect(hubApp.MANIFEST.scope).toBe('/AiHankApps/hub/');
    });
    test('記住裝置：只存雜湊、清單、滑動延長、單台/全部撤銷、換碼失效', async () => {
        const pool = fakePool(), state = { t: 1000000000000, epoch: '1' }, a = app(pool, state);
        expect((await supertest(a).post('/app/devices').send({ label: '手機' })).status).toBe(401);
        const ok = await supertest(a).post('/app/devices').set('x-test-id', 'admin').send({ label: '手機' });
        expect(ok.status).toBe(200);
        const setCookie = (ok.headers['set-cookie'] || []).join(';');
        expect(setCookie).toMatch(/HttpOnly/); expect(setCookie).toMatch(/Secure/);
        expect(setCookie).toContain('Max-Age=' + Math.floor(hubApp.MAX_AGE_MS / 1000));
        const cookie = cookieOf(ok), token = cookie.split('=')[1];
        expect(JSON.stringify(pool.rows)).not.toContain(token);
        expect(pool.rows[0].token_hash).toBe(hubApp.hashToken(token));
        const list = await supertest(a).get('/app/devices').set('x-test-id', 'admin').set('Cookie', cookie);
        expect(list.body.devices).toHaveLength(1);
        expect(list.body.devices[0]).toMatchObject({ label: '手機', current: true });
        expect(JSON.stringify(list.body)).not.toContain('token_hash');
        state.t += 100 * 86400000;
        const touch = await supertest(a).get('/touch').set('Cookie', cookie);
        expect(touch.body).toMatchObject({ ok: true, identity: 'admin' });
        expect(pool.rows[0].expires_at.getTime()).toBe(state.t + hubApp.MAX_AGE_MS);
        state.epoch = '2'; // 換通行碼全部失效
        expect((await supertest(a).get('/touch').set('Cookie', cookie)).status).toBe(401);
        state.epoch = '1';
        const del = await supertest(a).delete('/app/devices/' + ok.body.device.id).set('x-test-id', 'admin');
        expect(del.body.revoked).toBe(1);
        expect((await supertest(a).get('/touch').set('Cookie', cookie)).status).toBe(401);
        await supertest(a).post('/app/devices').set('x-test-id', 'admin').send({ label: '平板' });
        const all = await supertest(a).post('/app/devices/revoke-all').set('x-test-id', 'admin');
        expect(all.body.revoked).toBe(1);
        expect((await supertest(a).delete('/app/devices/not-a-uuid').set('x-test-id', 'admin')).status).toBe(400);
        expect((await supertest(a).post('/app/devices').set('x-test-id', 'admin').set('Origin', 'https://evil.example').send({})).status).toBe(403);
    });
    test('待裁決計數：未登入401、無裁決權403、管理者同算法2件附generatedAt', async () => {
        const a = app(fakePool(), { t: 123, epoch: '1' });
        expect((await supertest(a).get('/app/badge-count')).status).toBe(401);
        expect((await supertest(a).get('/app/badge-count').set('x-test-id', 'muse-6')).status).toBe(403);
        const ok = await supertest(a).get('/app/badge-count').set('x-test-id', 'admin');
        expect(ok.body).toMatchObject({ success: true, count: 2, generatedAt: 123 });
    });
    test('manifest 專屬圖示、index 連結、sw 只快取公開殼', () => {
        expect(hubApp.MANIFEST.icons).toEqual([
            { src: 'icons/hub-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: 'icons/hub-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: 'icons/hub-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
            { src: 'icons/hub-180.png', sizes: '180x180', type: 'image/png', purpose: 'any' }]);
        const page = path.join(__dirname, '..', '..', 'aihankapps-hub');
        for (const icon of hubApp.MANIFEST.icons) {
            let body; try { body = fs.readFileSync(path.join(page, icon.src)); } catch (_) { body = Buffer.from(fs.readFileSync(path.join(page, icon.src + '.b64'), 'utf8').trim(), 'base64'); }
            expect(body.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
            expect(body.readUInt32BE(16)).toBe(Number(icon.sizes.split('x')[0]));
        }
        const index = fs.readFileSync(path.join(page, 'index.html'), 'utf8');
        expect(index).toContain('<link rel="manifest" href="manifest.webmanifest">');
        expect(index).not.toContain('apple-touch-icon'); // 圖示走 manifest，頁面版本守門只算 stylesheet/icon 連結
        const sw = fs.readFileSync(path.join(page, 'sw.js'), 'utf8');
        expect(sw).toContain("'/AiHankApps/hub/manifest.webmanifest'");
        expect(sw).toContain('PUBLIC_SHELL.includes(url.pathname)');
        expect(sw).not.toMatch(/api\/aihankapps|attachments|login/);
    });
});

describe('hub app 1420 我的裝置 UI（併入既有 hub-app.js）', () => {
    const page = path.join(__dirname, '..', '..', 'aihankapps-hub');
    const appJs = fs.readFileSync(path.join(page, 'hub-app.js'), 'utf8');
    const index = fs.readFileSync(path.join(page, 'index.html'), 'utf8');
    test('清單/記住/單台撤銷/全部撤銷接 B 段裝置 API', () => {
        expect(appJs).toContain("fetch('/api/aihankapps/hub/app/devices'");
        expect(appJs).toContain("method: 'POST'");
        expect(appJs).toContain("'/api/aihankapps/hub/app/devices/' + encodeURIComponent(v)");
        expect(appJs).toContain("method: 'DELETE'");
        expect(appJs).toContain("'/api/aihankapps/hub/app/devices/revoke-all'");
        expect(appJs).toContain("data-act=\"device-revoke\"");
        expect(appJs).toContain("data-act=\"device-revoke-all\"");
        expect(appJs).toContain("devices: ['more', '我的裝置', 'lock']");
        expect(appJs).toContain("'#devices'");
    });
    test('不新增 script 檔破壞 private page files 守門、頁面版本 meta 不動', () => {
        expect(index).not.toContain('hub-devices');
        expect(index).toContain('<meta name="hub-page-version" content="">');
        expect((index.match(/<script src=/g) || []).length).toBeGreaterThan(0);
        expect(index).not.toMatch(/<script src="[^"]*device/);
    });
});
