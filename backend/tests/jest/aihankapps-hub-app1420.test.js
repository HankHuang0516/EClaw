'use strict';
/* 看板卡 1420：記住裝置（雜湊/400天滑動/清單/撤銷/換碼失效）、待裁決計數權限，
   Dot 四項必修：cookie 路徑、登出/撤銷/失權/換帳號生命週期、角標同步、worker 快取隔離。
   正式瀏覽器重開完整流程在 aihankapps-hub-app1420-lifecycle.test.js（真 server+cookie jar）。 */
const express = require('express');
const supertest = require('supertest');
const hubApp = require('../../aihankapps-hub-app1420');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function fakePool() {
    const rows = [], push = [];
    const pool = { rows, push, badgeState: null, fail: {}, query: async (sql, v) => {
        if (/FROM aihankapps_hub_badge_push_state/.test(sql)) return { rows: pool.badgeState !== null ? [{ last_count: pool.badgeState }] : [] };
        if (/INSERT INTO aihankapps_hub_badge_push_state/.test(sql)) { pool.badgeState = v[0]; return { rows: [], rowCount: 1 }; }
        if (pool.fail.revoke && /SET revoked_at/.test(sql)) throw new Error('db write failed');
        if (pool.fail.pushDelete && /DELETE FROM aihankapps_hub_push_registrations/.test(sql)) throw new Error('db write failed');
        if (/INSERT INTO aihankapps_hub_devices/.test(sql)) {
            rows.push({ id: v[0], identity: v[1], token_hash: v[2], label: v[3], epoch: v[4],
                created_at: v[5], last_seen_at: v[6], expires_at: v[7], revoked_at: null });
            return { rows: [], rowCount: 1 };
        }
        if (/INSERT INTO aihankapps_hub_push_registrations/.test(sql)) {
            const hit = push.find(r => r.endpoint_hash === v[5]);
            const rec = { id: v[0], identity: v[1], device_id: v[2], platform: v[3], endpoint: v[4],
                endpoint_hash: v[5], keys_json: v[6], epoch: v[7], created_at: v[8], last_seen_at: v[8], generation: v[9], revoked_at: null };
            if (hit) Object.assign(hit, rec, { id: hit.id, created_at: hit.created_at }); else push.push(rec);
            return { rows: [], rowCount: 1 };
        }
        if (/DELETE FROM aihankapps_hub_push_registrations WHERE device_id/.test(sql)) {
            const n = push.length; for (let i = push.length - 1; i >= 0; i--) if (push[i].device_id === v[0]) push.splice(i, 1);
            return { rows: [], rowCount: n - push.length };
        }
        if (/DELETE FROM aihankapps_hub_push_registrations WHERE identity = \$1 AND device_id IS NULL/.test(sql)) {
            const n = push.length; for (let i = push.length - 1; i >= 0; i--)
                if (push[i].identity === v[0] && !push[i].device_id) push.splice(i, 1);
            return { rows: [], rowCount: n - push.length };
        }
        if (/DELETE FROM aihankapps_hub_push_registrations WHERE identity/.test(sql)) {
            const n = push.length; for (let i = push.length - 1; i >= 0; i--) if (push[i].identity === v[0]) push.splice(i, 1);
            return { rows: [], rowCount: n - push.length };
        }
        if (/DELETE FROM aihankapps_hub_push_registrations WHERE endpoint_hash/.test(sql)) {
            const i = push.findIndex(r => r.endpoint_hash === v[0] && r.identity === v[1]);
            if (i >= 0) push.splice(i, 1);
            return { rows: [], rowCount: i >= 0 ? 1 : 0 };
        }
        if (/p\.endpoint_hash = \$1/.test(sql)) {
            return { rows: push.filter(r => r.endpoint_hash === v[0] && r.identity === v[1] && !r.revoked_at
                && r.epoch === v[2] && r.generation === v[3]
                && (!r.device_id || rows.some(d => d.id === r.device_id && !d.revoked_at
                    && d.expires_at > v[4] && d.epoch === v[2] && d.identity === r.identity))) };
        }
        if (/FROM aihankapps_hub_push_registrations p\s+LEFT JOIN/.test(sql) && /p\.id = \$3/.test(sql)) {
            return { rows: push.filter(r => r.id === v[2] && !r.revoked_at && r.epoch === v[0]
                && (!/p\.identity = \$4/.test(sql) || r.identity === v[3])
                && (!/p\.generation = \$5/.test(sql) || r.generation === v[4])
                && (!r.device_id || rows.some(d => d.id === r.device_id && !d.revoked_at
                    && d.expires_at > v[1] && d.epoch === v[0] && d.identity === r.identity))) };
        }
        if (/FROM aihankapps_hub_push_registrations p\s+LEFT JOIN/.test(sql)) {
            return { rows: push.filter(r => !r.revoked_at && r.epoch === v[0]
                && (!r.device_id || rows.some(d => d.id === r.device_id && !d.revoked_at
                    && d.expires_at > v[1] && d.epoch === v[0] && d.identity === r.identity))) };
        }
        if (/DELETE FROM aihankapps_hub_push_registrations WHERE id/.test(sql)) {
            const i = push.findIndex(r => r.id === v[0]);
            if (i >= 0) push.splice(i, 1);
            return { rows: [], rowCount: i >= 0 ? 1 : 0 };
        }
        if (/FROM aihankapps_hub_push_registrations WHERE identity/.test(sql)) {
            return { rows: push.filter(r => r.identity === v[0] && !r.revoked_at) };
        }
        if (/pg_advisory_xact_lock/.test(sql)) { if (pool.onIdentityLock) pool.onIdentityLock(v[0]); return { rows: [], rowCount: 0 }; }
        if (/FROM aihankapps_hub_devices WHERE id = \$1 FOR UPDATE/.test(sql)) return { rows: (pool.rows||pool.devices).filter(r => r.id === v[0]) };
        if (/WHERE token_hash/.test(sql)) { pool.tokenReads = (pool.tokenReads || 0) + 1;
            if (pool.fail.deviceRead) throw new Error('device store read failed');
            if (pool.onTokenRead) pool.onTokenRead(pool.tokenReads);
            return { rows: rows.filter(r => r.token_hash === v[0]) }; }
        if (/SET last_seen_at/.test(sql)) { const r = rows.find(x => x.id === v[0]); if (r) { r.last_seen_at = v[1]; r.expires_at = v[2]; } return { rows: [], rowCount: r ? 1 : 0 }; }
        if (/WHERE identity = \$1 AND epoch/.test(sql)) return { rows: rows.filter(r => r.identity === v[0] && r.epoch === v[1] && !r.revoked_at && r.expires_at > v[2]) };
        if (/SET revoked_at = \$3/.test(sql)) { const r = rows.find(x => x.id === v[0] && x.identity === v[1] && !x.revoked_at); if (r) r.revoked_at = v[2]; return { rows: [], rowCount: r ? 1 : 0 }; }
        if (/COALESCE\(revoked_at/.test(sql)) { const r = rows.find(x => x.id === v[0] && x.identity === v[1]); if (r && !r.revoked_at) r.revoked_at = v[2]; return { rows: [], rowCount: r ? 1 : 0 }; }
        if (/SET revoked_at = \$2 WHERE identity/.test(sql)) { let n = 0; rows.forEach(r => { if (r.identity === v[0] && !r.revoked_at) { r.revoked_at = v[1]; n++; } }); return { rows: [], rowCount: n }; }
        if (/SET revoked_at = \$2 WHERE id/.test(sql)) { const r = rows.find(x => x.id === v[0] && !x.revoked_at); if (r) r.revoked_at = v[1]; return { rows: [], rowCount: r ? 1 : 0 }; }
        return { rows: [], rowCount: 0 };
    } };
    // 交易 client：BEGIN 快照、ROLLBACK 還原、COMMIT 保留（照 pg pool.connect 語意）
    pool.connect = async () => {
        let snap = null;
        return { release: () => {}, query: async (sql, v) => {
            if (/^BEGIN/.test(sql)) { snap = { rows: rows.map(r => ({ ...r })), push: push.map(r => ({ ...r })) }; return { rows: [], rowCount: 0 }; }
            if (/^COMMIT/.test(sql)) { snap = null; return { rows: [], rowCount: 0 }; }
            if (/^ROLLBACK/.test(sql)) {
                if (snap) { rows.length = 0; rows.push(...snap.rows); push.length = 0; push.push(...snap.push); snap = null; }
                return { rows: [], rowCount: 0 };
            }
            return pool.query(sql, v);
        } };
    };
    return pool;
}
// identityOf＝任一登入（x-test-id），primaryIdentityOf＝正式登入（x-test-primary，預設同 x-test-id）。
function app(pool, state) {
    const a = express();
    const mod = hubApp.create({ getPool: () => pool, now: () => state.t, epochOf: () => state.epoch,
        identityOf: async req => req.get('x-test-id') || ((await mod.deviceOf(req).catch(() => null)) || {}).identity || null,
        primaryIdentityOf: async req => req.get('x-test-primary') || null,
        disabledOf: () => new Set(state.disabled || []),
        // 當前伺服器帳戶權限（模擬 user_accounts.is_admin 即時查詢）：管理者身分須仍在 admins，
        // verifyDown＝查不到/資料庫失敗（無法確認），裝置不得放行。
        verifyIdentity: async id => {
            if (state.verifyDown) throw new Error('account store unavailable');
            if (id === 'admin' || (typeof id === 'string' && id.startsWith('admin:')))
                return (state.admins || new Set(['admin:u1', 'admin:u2'])).has(id);
            return ['commander', 'console', 'dot'].includes(id) || /^muse-\d+$/.test(id || '');
        },
        ...(state.useRealSender ? {} : { sendPushNotification: async (reg, payload) => {
            if (state.sendPush) return state.sendPush(reg, payload);
            (state.sent = state.sent || []).push({ platform: reg.platform, endpoint: reg.endpoint, payload });
        } }),
        env: state.env || {},
        logPushFailure: f => { (state.pushFailures = state.pushFailures || []).push(f); },
        loadAlerts: async () => {
            if (state.alertsDown) throw new Error('down');
            return { computedAt: state.t, alerts: state.alerts || [
                { triage: { state: 'human' } },
                { triage: { state: 'human', working: true } },
                { triage: { state: 'human' }, ack: { plan: 'x' } },
                { triage: { state: 'human' }, ack: {}, ask: '要不要?' },
                { triage: { state: 'auto' } }] };
        } });
    mod.mountApi(a);
    a.get('/touch', async (req, res) => { const d = await mod.touch(req, res); return d ? res.json({ ok: true, identity: d.identity }) : res.status(401).json({ ok: false }); });
    return { a, mod };
}
const cookieOf = res => (res.headers['set-cookie'] || []).join(';').split(';')[0];
const primary = (req, id) => req.set('x-test-primary', id).set('x-test-id', id);

describe('hub app 1420 記住裝置與計數', () => {
    test('needsHank 同算法計數', () => {
        expect(hubApp.countNeedsHank([{ triage: { state: 'human' } }, null, {}])).toBe(1);
        expect(hubApp.MANIFEST.display).toBe('standalone');
        expect(hubApp.MANIFEST.scope).toBe('/AiHankApps/hub/');
    });
    test('記住裝置：cookie Path=/（頁面+API都送得到）、只存雜湊、清單、滑動延長、單台/全部撤銷、換碼失效', async () => {
        const pool = fakePool(), state = { t: 1000000000000, epoch: '1' }, { a } = app(pool, state);
        expect((await supertest(a).post('/app/devices').send({ label: '手機' })).status).toBe(401);
        const ok = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({ label: '手機' });
        expect(ok.status).toBe(200);
        const setCookies = ok.headers['set-cookie'] || [];
        const main = setCookies.find(c => c.includes('Max-Age=' + Math.floor(hubApp.MAX_AGE_MS / 1000)));
        expect(main).toMatch(/HttpOnly/); expect(main).toMatch(/Secure/); expect(main).toMatch(/SameSite=Strict/);
        expect(main).toContain('Path=/;'); // Dot 必修1：API /api/aihankapps/hub/ 也收得到
        expect(main).not.toContain('Path=/AiHankApps/hub/');
        expect(setCookies.some(c => c.includes('Path=/AiHankApps/hub/; Max-Age=0'))).toBe(true); // 清舊路徑
        const cookie = cookieOf(ok), token = cookie.split('=')[1];
        expect(JSON.stringify(pool.rows)).not.toContain(token);
        expect(pool.rows[0].token_hash).toBe(hubApp.hashToken(token));
        const list = await primary(supertest(a).get('/app/devices'), 'admin:u1').set('Cookie', cookie);
        expect(list.body.devices).toHaveLength(1);
        expect(list.body.devices[0]).toMatchObject({ label: '手機', current: true });
        expect(JSON.stringify(list.body)).not.toContain('token_hash');
        state.t += 100 * 86400000;
        const touch = await supertest(a).get('/touch').set('Cookie', cookie);
        expect(touch.body).toMatchObject({ ok: true, identity: 'admin:u1' });
        expect(pool.rows[0].expires_at.getTime()).toBe(state.t + hubApp.MAX_AGE_MS);
        state.epoch = '2'; // 換通行碼全部失效
        expect((await supertest(a).get('/touch').set('Cookie', cookie)).status).toBe(401);
        expect(pool.rows[0].revoked_at).toBeTruthy();
        state.epoch = '1';
        const ok2 = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({ label: '平板' });
        const del = await primary(supertest(a).delete('/app/devices/' + ok2.body.device.id), 'admin:u1');
        expect(del.body.revoked).toBe(1);
        expect((await supertest(a).get('/touch').set('Cookie', cookieOf(ok2))).status).toBe(401);
        await primary(supertest(a).post('/app/devices'), 'admin:u1').send({ label: '桌機' });
        const all = await primary(supertest(a).post('/app/devices/revoke-all'), 'admin:u1');
        expect(all.body.revoked).toBe(1);
        expect(all.body.badgeClear).toBe(true);
        expect((await primary(supertest(a).delete('/app/devices/not-a-uuid'), 'admin:u1')).status).toBe(400);
        expect((await primary(supertest(a).post('/app/devices'), 'admin:u1').set('Origin', 'https://evil.example').send({})).status).toBe(403);
    });
    test('裝置身分不能再記住新裝置（須正式登入），但可看清單/計數/me', async () => {
        const pool = fakePool(), state = { t: 1000, epoch: '1' }, { a } = app(pool, state);
        const ok = await primary(supertest(a).post('/app/devices'), 'commander').send({ label: '手機' });
        const cookie = cookieOf(ok);
        // 只帶裝置 cookie（無正式登入）：記住新裝置 403，清單/計數/me 200
        expect((await supertest(a).post('/app/devices').set('Cookie', cookie).send({})).status).toBe(403);
        expect((await supertest(a).get('/app/devices').set('Cookie', cookie)).body.devices).toHaveLength(1);
        const me = await supertest(a).get('/app/me').set('Cookie', cookie);
        expect(me.body).toMatchObject({ identity: 'commander', viaDevice: true, badgeEligible: true });
        const count = await supertest(a).get('/app/badge-count').set('Cookie', cookie);
        expect(count.body).toMatchObject({ count: 2, identity: 'commander', generatedAt: 1000 });
        expect(count.body.generation).toMatch(/^[0-9a-f]{32}$/);
        expect(me.body.generation).toBe(count.body.generation);
    });
    test('待裁決計數：未登入401+清角標、無裁決權403+清角標、管理者同算法2件、讀不到503不清角標', async () => {
        const state = { t: 123, epoch: '1' }, { a } = app(fakePool(), state);
        const anon = await supertest(a).get('/app/badge-count');
        expect(anon.status).toBe(401); expect(anon.body.badgeClear).toBe(true);
        const low = await supertest(a).get('/app/badge-count').set('x-test-id', 'muse-6');
        expect(low.status).toBe(403); expect(low.body.badgeClear).toBe(true);
        const ok = await supertest(a).get('/app/badge-count').set('x-test-id', 'admin:u1');
        expect(ok.body).toMatchObject({ success: true, count: 2, generatedAt: 123, identity: 'admin:u1' });
        state.alertsDown = true;
        const down = await supertest(a).get('/app/badge-count').set('x-test-id', 'admin:u1');
        expect(down.status).toBe(503); expect(down.body.badgeClear).toBeUndefined(); // 未知保留
    });
});

describe('hub app 1420 生命週期：登出/撤銷/失權/換帳號逐帳戶隔離', () => {
    test('登出同步撤銷這台裝置+推播註冊+清cookie+清角標，其他身分裝置不受影響', async () => {
        const pool = fakePool(), state = { t: 5000, epoch: '1' }, { a } = app(pool, state);
        const mine = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({ label: '我的' });
        const other = await primary(supertest(a).post('/app/devices'), 'commander').send({ label: '別人的' });
        const myCookie = cookieOf(mine);
        await supertest(a).post('/app/push-registrations').set('Cookie', myCookie)
            .send({ platform: 'android', endpoint: 'fcm-token-u1' });
        expect(pool.push).toHaveLength(1);
        expect(pool.push[0]).toMatchObject({ identity: 'admin:u1', device_id: mine.body.device.id });
        const out = await supertest(a).post('/app/logout').set('Cookie', myCookie);
        expect(out.body).toMatchObject({ success: true, revokedDevice: true, badgeClear: true });
        expect((out.headers['set-cookie'] || []).some(c => c.includes('Path=/; Max-Age=0'))).toBe(true);
        expect(pool.push).toHaveLength(0); // 推播註冊同步刪
        expect((await supertest(a).get('/app/me').set('Cookie', myCookie)).status).toBe(401);
        expect((await supertest(a).get('/app/badge-count').set('Cookie', myCookie)).status).toBe(401);
        // 其他身分裝置照常
        expect((await supertest(a).get('/touch').set('Cookie', cookieOf(other))).status).toBe(200);
    });
    test('撤銷單台/全部只動自己身分；撤到這台清cookie+角標', async () => {
        const pool = fakePool(), state = { t: 5000, epoch: '1' }, { a } = app(pool, state);
        const mine = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({});
        const other = await primary(supertest(a).post('/app/devices'), 'admin:u2').send({});
        // u2 撤 u1 的裝置：撤不到
        const cross = await primary(supertest(a).delete('/app/devices/' + mine.body.device.id), 'admin:u2');
        expect(cross.body.revoked).toBe(0);
        expect((await supertest(a).get('/touch').set('Cookie', cookieOf(mine))).status).toBe(200);
        // u1 撤自己這台
        const del = await supertest(a).delete('/app/devices/' + mine.body.device.id).set('Cookie', cookieOf(mine));
        expect(del.body).toMatchObject({ revoked: 1, badgeClear: true });
        expect((del.headers['set-cookie'] || []).some(c => c.includes('Max-Age=0'))).toBe(true);
        // u2 清單只看得到自己
        const list2 = await primary(supertest(a).get('/app/devices'), 'admin:u2');
        expect(list2.body.devices.map(d => d.id)).toEqual([other.body.device.id]);
    });
    test('身分停用（權限變化）裝置與推播註冊立即失效', async () => {
        const pool = fakePool(), state = { t: 5000, epoch: '1', disabled: [] }, { a } = app(pool, state);
        const ok = await primary(supertest(a).post('/app/devices'), 'commander').send({});
        const cookie = cookieOf(ok);
        await supertest(a).post('/app/push-registrations').set('Cookie', cookie)
            .send({ platform: 'android', endpoint: 'fcm-token-cmd' });
        expect(pool.push).toHaveLength(1);
        state.disabled = ['commander'];
        expect((await supertest(a).get('/app/badge-count').set('Cookie', cookie)).status).toBe(401);
        expect(pool.rows[0].revoked_at).toBeTruthy();
        expect(pool.push).toHaveLength(0);
    });
    test('Dot三項1：管理者被降權/帳戶查不到，裝置立即不放行（不靠舊身分續命）', async () => {
        const pool = fakePool(), state = { t: 5000, epoch: '1', admins: new Set(['admin:u1']) }, { a } = app(pool, state);
        const ok = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({});
        const cookie = cookieOf(ok);
        expect((await supertest(a).get('/touch').set('Cookie', cookie)).status).toBe(200);
        state.admins = new Set(); // 伺服器帳戶權限已撤銷（is_admin 變 false/帳戶刪除）
        expect((await supertest(a).get('/touch').set('Cookie', cookie)).status).toBe(401);
        expect((await supertest(a).get('/app/badge-count').set('Cookie', cookie)).status).toBe(401);
        expect(pool.rows[0].revoked_at).toBeTruthy(); // 降權同步撤銷裝置
        // 無法確認（帳戶資料庫失敗）不放行，但不誤殺裝置：恢復後同一裝置可用
        const pool2 = fakePool(), state2 = { t: 5000, epoch: '1', admins: new Set(['admin:u1']) }, app2 = app(pool2, state2);
        const ok2 = await primary(supertest(app2.a).post('/app/devices'), 'admin:u1').send({});
        const cookie2 = cookieOf(ok2);
        state2.verifyDown = true;
        expect((await supertest(app2.a).get('/touch').set('Cookie', cookie2)).status).toBe(401);
        expect((await supertest(app2.a).get('/app/me').set('Cookie', cookie2)).status).toBe(401);
        expect(pool2.rows[0].revoked_at).toBeFalsy();
        state2.verifyDown = false;
        expect((await supertest(app2.a).get('/touch').set('Cookie', cookie2)).status).toBe(200);
    });
    test('Dot三項1：登出/撤銷寫入失敗不得回報成功', async () => {
        const pool = fakePool(), state = { t: 5000, epoch: '1' }, { a } = app(pool, state);
        const ok = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({});
        const cookie = cookieOf(ok);
        pool.fail.revoke = true;
        const out = await supertest(a).post('/app/logout').set('Cookie', cookie);
        expect(out.status).toBe(503);
        expect(out.body.success).toBe(false);
        const del = await supertest(a).delete('/app/devices/' + ok.body.device.id).set('Cookie', cookie);
        expect(del.status).toBe(503); expect(del.body.success).toBe(false);
        const all = await supertest(a).post('/app/devices/revoke-all').set('Cookie', cookie);
        expect(all.status).toBe(503); expect(all.body.success).toBe(false);
        pool.fail.revoke = false;
        // 寫入失敗期間裝置其實還有效（不得假裝已撤銷），恢復後登出才成功
        expect((await supertest(a).get('/touch').set('Cookie', cookie)).status).toBe(200);
        const out2 = await supertest(a).post('/app/logout').set('Cookie', cookie);
        expect(out2.body).toMatchObject({ success: true, revokedDevice: true });
        expect((await supertest(a).get('/touch').set('Cookie', cookie)).status).toBe(401);
    });
    test('推播註冊：無裁決權403、換帳號同endpoint改綁新身分、清單不回endpoint', async () => {
        const pool = fakePool(), state = { t: 5000, epoch: '1' }, { a } = app(pool, state);
        expect((await supertest(a).post('/app/push-registrations').set('x-test-id', 'muse-6')
            .send({ platform: 'android', endpoint: 'tok' })).status).toBe(403);
        expect((await supertest(a).post('/app/push-registrations')
            .send({ platform: 'android', endpoint: 'tok' })).status).toBe(401);
        await primary(supertest(a).post('/app/push-registrations'), 'admin:u1')
            .send({ platform: 'web', endpoint: 'https://push.example/sub/1', keys: { p256dh: 'k1', auth: 'a1' } });
        await primary(supertest(a).post('/app/push-registrations'), 'admin:u2')
            .send({ platform: 'web', endpoint: 'https://push.example/sub/1', keys: { p256dh: 'k2', auth: 'a2' } });
        expect(pool.push).toHaveLength(1);
        expect(pool.push[0].identity).toBe('admin:u2'); // 改綁新帳號，舊帳號不再收到
        const list1 = await supertest(a).get('/app/push-registrations').set('x-test-id', 'admin:u1');
        expect(list1.body.registrations).toHaveLength(0);
        const list2 = await supertest(a).get('/app/push-registrations').set('x-test-id', 'admin:u2');
        expect(list2.body.registrations).toHaveLength(1);
        expect(JSON.stringify(list2.body)).not.toContain('push.example');
        expect((await supertest(a).post('/app/push-registrations').set('x-test-id', 'admin:u1')
            .send({ platform: 'web', endpoint: 'http://insecure.example/x', keys: { p256dh: 'k', auth: 'a' } })).status).toBe(400);
    });
});

describe('hub app 1420 Dot剩兩項1：撤銷+推播解除同一交易/可安全重試', () => {
    async function deviceWithPush(pool, state, id = 'admin:u1') {
        const { a } = app(pool, state);
        const ok = await primary(supertest(a).post('/app/devices'), id).send({ label: '手機' });
        const cookie = cookieOf(ok);
        await supertest(a).post('/app/push-registrations').set('Cookie', cookie)
            .send({ platform: 'android', endpoint: 'fcm-' + ok.body.device.id });
        expect(pool.push).toHaveLength(1);
        return { a, ok, cookie };
    }
    test('登出：推播解除失敗整筆 rollback（裝置未撤銷、cookie 不清），同請求重試兩者皆完成', async () => {
        const pool = fakePool(), state = { t: 5000, epoch: '1' };
        const { a, cookie } = await deviceWithPush(pool, state);
        pool.fail.pushDelete = true;
        const out = await supertest(a).post('/app/logout').set('Cookie', cookie);
        expect(out.status).toBe(503); expect(out.body.success).toBe(false);
        expect(pool.rows[0].revoked_at).toBeFalsy(); // 不得半套撤銷
        expect(pool.push).toHaveLength(1);
        expect((out.headers['set-cookie'] || []).some(c => c.includes('aihankapps_hub_device=;'))).toBe(false); // cookie 保留供重試
        pool.fail.pushDelete = false;
        const retry = await supertest(a).post('/app/logout').set('Cookie', cookie); // 同一請求重試
        expect(retry.body).toMatchObject({ success: true, revokedDevice: true, badgeClear: true });
        expect(pool.rows[0].revoked_at).toBeTruthy();
        expect(pool.push).toHaveLength(0);
    });
    test('單台撤銷：推播解除失敗 rollback 重試完成；舊半套（已撤銷推播還在）重試補刪不假成功', async () => {
        const pool = fakePool(), state = { t: 5000, epoch: '1' };
        const { a, ok, cookie } = await deviceWithPush(pool, state);
        pool.fail.pushDelete = true;
        const del = await supertest(a).delete('/app/devices/' + ok.body.device.id).set('Cookie', cookie);
        expect(del.status).toBe(503);
        expect(pool.rows[0].revoked_at).toBeFalsy();
        expect(pool.push).toHaveLength(1);
        pool.fail.pushDelete = false;
        const retry = await supertest(a).delete('/app/devices/' + ok.body.device.id).set('Cookie', cookie);
        expect(retry.body).toMatchObject({ success: true, revoked: 1, badgeClear: true });
        expect(pool.push).toHaveLength(0);
        // 舊版半套殘留：裝置已 revoked 但推播還在，重試同一請求須補刪推播
        const second = await deviceWithPush(pool, state);
        pool.rows[1].revoked_at = new Date(state.t);
        expect(pool.push).toHaveLength(1);
        const fix = await primary(supertest(second.a).delete('/app/devices/' + second.ok.body.device.id), 'admin:u1')
            .set('Cookie', second.cookie);
        expect(fix.body.success).toBe(true);
        expect(pool.push).toHaveLength(0); // 不得回成功卻留推播
        expect(fix.body.badgeClear).toBe(true);
    });
    test('全部撤銷與失權同步撤銷：推播解除失敗不半套，恢復後重試/下次請求完成兩者', async () => {
        const pool = fakePool(), state = { t: 5000, epoch: '1' };
        const { a, cookie } = await deviceWithPush(pool, state);
        pool.fail.pushDelete = true;
        const all = await supertest(a).post('/app/devices/revoke-all').set('Cookie', cookie);
        expect(all.status).toBe(503);
        expect(pool.rows[0].revoked_at).toBeFalsy();
        expect(pool.push).toHaveLength(1);
        pool.fail.pushDelete = false;
        const retry = await supertest(a).post('/app/devices/revoke-all').set('Cookie', cookie);
        expect(retry.body).toMatchObject({ success: true, revoked: 1, badgeClear: true });
        expect(pool.push).toHaveLength(0);
        // 失權同步撤銷（身分停用）：解除失敗不放行也不半套，下次請求補完成
        const pool2 = fakePool(), state2 = { t: 5000, epoch: '1', disabled: [] };
        const cmd = await deviceWithPush(pool2, state2, 'commander');
        state2.disabled = ['commander'];
        pool2.fail.pushDelete = true;
        expect((await supertest(cmd.a).get('/app/badge-count').set('Cookie', cmd.cookie)).status).toBe(401);
        expect(pool2.rows[0].revoked_at).toBeFalsy(); // rollback，不半套
        expect(pool2.push).toHaveLength(1);
        pool2.fail.pushDelete = false;
        expect((await supertest(cmd.a).get('/app/badge-count').set('Cookie', cmd.cookie)).status).toBe(401);
        expect(pool2.rows[0].revoked_at).toBeTruthy();
        expect(pool2.push).toHaveLength(0);
    });
});

// ---- PWA worker 實跑（vm 載入真的 sw.js）：快取隔離 + 角標 generatedAt ----
function loadWorker() {
    const page = path.join(__dirname, '..', '..', 'aihankapps-hub');
    const code = fs.readFileSync(path.join(page, 'sw.js'), 'utf8');
    const handlers = {};
    const stores = new Map(); // cacheName -> Map(url -> response-like)
    const badgeCalls = [], notifications = [];
    const makeCache = name => ({
        addAll: async urls => { const m = stores.get(name); urls.forEach(u => m.set(u, { url: u })); },
        match: async req => {
            const url = typeof req === 'string' ? req : new URL(req.url).pathname;
            const hit = stores.get(name).get(url);
            return hit && hit.clone ? hit.clone() : hit; // Cache Storage 每次回新副本
        },
        put: async (url, res) => { stores.get(name).set(url, res); },
    });
    const caches = {
        open: async name => { if (!stores.has(name)) stores.set(name, new Map()); return makeCache(name); },
        keys: async () => [...stores.keys()],
        delete: async name => stores.delete(name),
        match: async req => {
            const url = new URL(req.url).pathname;
            for (const m of stores.values()) if (m.has(url)) return m.get(url);
            return undefined;
        },
    };
    const self = {
        addEventListener: (type, fn) => { handlers[type] = fn; },
        skipWaiting: async () => {},
        clients: { claim: async () => {} },
        navigator: {
            setAppBadge: async n => { badgeCalls.push(['set', n]); },
            clearAppBadge: async () => { badgeCalls.push(['clear']); },
        },
        registration: {
            showNotification: async (title, opts) => { notifications.push({ title, ...opts }); },
            getNotifications: async () => notifications.map(n => ({ ...n, close: () => { n.closed = true; } })),
        },
    };
    // 私人角標狀態專用 IndexedDB（假實作）：db -> store -> key -> value
    const idbData = new Map();
    const idbRequest = run => { const r = {}; queueMicrotask(() => {
        try { r.result = run(); if (r.onsuccess) r.onsuccess(); }
        catch (e) { r.error = e; if (r.onerror) r.onerror(); } }); return r; };
    const indexedDB = { open: name => { const r = {};
        queueMicrotask(() => {
            if (!idbData.has(name)) { idbData.set(name, new Map());
                r.result = { createObjectStore: store => { idbData.get(name).set(store, new Map()); },
                    objectStoreNames: { contains: () => false } };
                if (r.onupgradeneeded) r.onupgradeneeded(); }
            const stores = idbData.get(name);
            r.result = { objectStoreNames: { contains: n => stores.has(n) },
                createObjectStore: n => stores.set(n, new Map()),
                transaction: store => ({ objectStore: () => { const m = stores.get(store);
                    return { get: k => idbRequest(() => m.get(k)),
                        put: (v, k) => idbRequest(() => { m.set(k, v); }),
                        delete: k => idbRequest(() => { m.delete(k); }) }; } }),
                close: () => {} };
            if (r.onsuccess) r.onsuccess(); });
        return r; } };
    const server = { me: null }; // 模擬伺服器當前登入世代（/app/me 核實）
    const sandbox = { self, caches, indexedDB, clients: { openWindow: async () => {} }, URL, Response, console,
        fetch: async url => (String(url).includes('/app/me')
            ? (server.me ? { status: 200, json: async () => server.me }
                : { status: 401, json: async () => ({ success: false }) })
            : { status: 200, url: 'https://eclawbot.com/AiHankApps/hub/' }) };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    const fire = async (type, event) => {
        let waited = Promise.resolve();
        handlers[type]({ waitUntil: p => { waited = Promise.resolve(p); },
            respondWith: p => { event._response = Promise.resolve(p); }, ...event });
        await waited;
        return event._response ? event._response : null;
    };
    return { handlers, stores, badgeCalls, notifications, fire, caches, idbData, server };
}

describe('hub app 1420 PWA worker（Dot 必修 3+4）', () => {
    test('activate 只清中樞自己前綴快取，其他 App 快取不受影響', async () => {
        const w = loadWorker();
        for (const name of ['aihankapps-hub-shell-v1', 'aihankapps-hub-shell-v2', 'aihankapps-hub-badge-v1', 'hub-shell-v1', 'other-app-cache-v3', 'kids-app-v9', 'workbox-precache']) {
            await w.caches.open(name);
        }
        await w.fire('install', {});
        await w.fire('activate', {});
        const keys = await w.caches.keys();
        expect(keys).toContain('aihankapps-hub-shell-v4');
        expect(keys).not.toContain('aihankapps-hub-shell-v1');
        expect(keys).not.toContain('aihankapps-hub-shell-v2');
        expect(keys).not.toContain('hub-shell-v1');
        expect(keys).not.toContain('aihankapps-hub-badge-v1'); // 私人角標紀錄不得留在 Cache Storage
        expect(keys).toContain('other-app-cache-v3'); // 其他 App 不受影響（回歸）
        expect(keys).toContain('kids-app-v9');
        expect(keys).toContain('workbox-precache');
    });
    test('角標隔離 0→3→2→0、晚到不覆蓋、未知保留、失權清除、換帳號重置', async () => {
        const w = loadWorker();
        await w.fire('install', {}); await w.fire('activate', {});
        const establish = (identity, generation) =>
            w.fire('message', { data: { type: 'hub-badge-establish', identity, generation } });
        const apply = (count, generatedAt, identity, generation) =>
            w.fire('message', { data: { type: 'hub-badge-apply', count, generatedAt, identity, generation } });
        // 未建立已驗證登入世代前，任何更新（含 push）一律不套用
        await apply(9, 100, 'admin:u1', 'gen-u1-a');
        expect(w.badgeCalls).toEqual([]);
        w.server.me = { identity: 'admin:u1', generation: 'gen-u1-a' };
        await establish('admin:u1', 'gen-u1-a');
        await apply(0, 100, 'admin:u1', 'gen-u1-a');
        await apply(3, 200, 'admin:u1', 'gen-u1-a');
        await apply(2, 300, 'admin:u1', 'gen-u1-a');
        await apply(3, 250, 'admin:u1', 'gen-u1-a'); // 同世代晚到，不覆蓋 2
        await apply(null, 400, 'admin:u1', 'gen-u1-a'); // 未知保留
        await apply(8, 999, 'admin:u1', 'gen-old'); // 舊世代即使時間戳更新也不套用
        await apply(8, 999, 'admin:u2', 'gen-u1-a'); // 身分不符不套用
        expect(w.badgeCalls).toEqual([['clear'], ['clear'], ['set', 3], ['set', 2]]);
        await apply(0, 500, 'admin:u1', 'gen-u1-a'); // 真 0 清除
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['clear']);
        await apply(5, 600, 'admin:u1', 'gen-u1-a');
        w.server.me = null; // 登出後伺服器無當前世代
        await w.fire('message', { data: { type: 'hub-badge-clear' } }); // 登出/失權清除
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['clear']);
        // 登出後在途/延遲更新（舊世代）一律不套用，push 也一樣
        await apply(7, 700, 'admin:u1', 'gen-u1-a');
        await w.fire('push', { data: { json: () => ({ count: 7, generatedAt: 800, identity: 'admin:u1', generation: 'gen-u1-a' }) } });
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['clear']);
        // 換帳號建立新世代：舊世代延遲更新不套用，新世代 generatedAt 較小也套用（基準重置）
        w.server.me = { identity: 'admin:u2', generation: 'gen-u2-a' };
        await establish('admin:u2', 'gen-u2-a');
        await apply(6, 900, 'admin:u1', 'gen-u1-a');
        await apply(1, 650, 'admin:u2', 'gen-u2-a');
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['set', 1]);
        // push 同一判斷：同世代晚到不覆蓋、舊世代不套用
        await w.fire('push', { data: { json: () => ({ count: 9, generatedAt: 600, identity: 'admin:u2', generation: 'gen-u2-a' }) } });
        await w.fire('push', { data: { json: () => ({ count: 9, generatedAt: 9999, identity: 'admin:u1', generation: 'gen-u1-a' }) } });
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['set', 1]);
        // 撤銷（badgeClear）後延遲更新不套用；伺服器世代已消失時延遲 push 也不套用
        w.server.me = null;
        await w.fire('push', { data: { json: () => ({ count: 4, generatedAt: 10000, identity: 'admin:u2', generation: 'gen-u2-a' }) } });
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['clear']);
        await w.fire('push', { data: { json: () => ({ badgeClear: true }) } });
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['clear']);
        await w.fire('push', { data: { json: () => ({ count: 4, generatedAt: 10000, identity: 'admin:u2', generation: 'gen-u2-a' }) } });
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['clear']);
        // 私人狀態只在 IndexedDB 專用 store，Cache Storage 只有公開殼
        const cacheNames = await w.caches.keys();
        expect(cacheNames).toEqual(['aihankapps-hub-shell-v4']);
        for (const m of w.stores.values()) for (const url of m.keys())
            expect(url).not.toContain('badge-state');
    });
    test('Dot剩兩項2：跨登入清除/舊分頁 establish 不得清掉或覆蓋新世代（隔離）', async () => {
        const w = loadWorker();
        await w.fire('install', {}); await w.fire('activate', {});
        const establish = (identity, generation) =>
            w.fire('message', { data: { type: 'hub-badge-establish', identity, generation } });
        const apply = (count, generatedAt, identity, generation) =>
            w.fire('message', { data: { type: 'hub-badge-apply', count, generatedAt, identity, generation } });
        const last = () => w.badgeCalls[w.badgeCalls.length - 1];
        // 登入世代 A 建立+套用，登出清除 A，重新登入世代 B 建立+套用
        w.server.me = { identity: 'admin:u1', generation: 'gen-a' };
        await establish('admin:u1', 'gen-a');
        await apply(3, 100, 'admin:u1', 'gen-a');
        expect(last()).toEqual(['set', 3]);
        w.server.me = null;
        await w.fire('message', { data: { type: 'hub-badge-clear', identity: 'admin:u1', generation: 'gen-a' } });
        expect(last()).toEqual(['clear']);
        w.server.me = { identity: 'admin:u1', generation: 'gen-b' }; // 新登入世代 B
        await establish('admin:u1', 'gen-b');
        await apply(5, 200, 'admin:u1', 'gen-b');
        expect(last()).toEqual(['set', 5]);
        // 舊世代 A 的清除類推播延遲到達：不得清掉 B
        await w.fire('push', { data: { json: () => ({ badgeClear: true, identity: 'admin:u1', generation: 'gen-a' }) } });
        expect(last()).toEqual(['set', 5]);
        // 無世代的清除推播：伺服器當前仍是 B，不得清
        await w.fire('push', { data: { json: () => ({ badgeClear: true }) } });
        expect(last()).toEqual(['set', 5]);
        // 舊分頁清除訊息（帶 A 世代）不得清 B
        await w.fire('message', { data: { type: 'hub-badge-clear', identity: 'admin:u1', generation: 'gen-a' } });
        expect(last()).toEqual(['set', 5]);
        // 舊分頁/在途回覆 establish A 不得覆蓋 B；A 更新不套用、B 更新照套
        await establish('admin:u1', 'gen-a');
        await apply(9, 999, 'admin:u1', 'gen-a');
        expect(last()).toEqual(['set', 5]);
        await apply(6, 300, 'admin:u1', 'gen-b');
        expect(last()).toEqual(['set', 6]);
        // 當前世代 B 的清除推播且伺服器已無登入：才清除，之後 B 延遲更新不套用
        w.server.me = null;
        await w.fire('push', { data: { json: () => ({ badgeClear: true, identity: 'admin:u1', generation: 'gen-b' }) } });
        expect(last()).toEqual(['clear']);
        await apply(6, 400, 'admin:u1', 'gen-b');
        expect(last()).toEqual(['clear']);
        // 清除後舊世代 establish（未經伺服器核實為當前）不得復活
        await establish('admin:u1', 'gen-b');
        await apply(6, 500, 'admin:u1', 'gen-b');
        expect(last()).toEqual(['clear']);
    });
    test('manifest 專屬圖示、index 連結、sw 只快取公開殼', () => {
        expect(hubApp.MANIFEST.icons).toEqual([
            { src: 'icons/hub-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: 'icons/hub-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: 'icons/hub-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
            { src: 'icons/hub-180.png', sizes: '180x180', type: 'image/png', purpose: 'any' }]);
        const page = path.join(__dirname, '..', '..', 'aihankapps-hub');
        for (const icon of hubApp.MANIFEST.icons) {
            // .b64 存在＝connector 推的新版圖示待 Mac 解碼，優先驗它；解碼後無 .b64 驗真檔。
        let body; try { body = Buffer.from(fs.readFileSync(path.join(page, icon.src + '.b64'), 'utf8').trim(), 'base64'); } catch (_) { body = fs.readFileSync(path.join(page, icon.src)); }
            expect(body.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
            expect(body.readUInt32BE(16)).toBe(Number(icon.sizes.split('x')[0]));
        }
        const index = fs.readFileSync(path.join(page, 'index.html'), 'utf8');
        expect(index).toContain('<link rel="manifest" href="manifest.webmanifest">');
        expect(index).not.toContain('apple-touch-icon');
        const sw = fs.readFileSync(path.join(page, 'sw.js'), 'utf8');
        expect(sw).toContain("CACHE_PREFIX = 'aihankapps-hub-'");
        expect(sw).toContain('PUBLIC_SHELL.includes(url.pathname)');
        expect(sw).toContain("'/api/aihankapps/hub/app/me'"); // push 套用前核實當前世代（不快取 API 回應）
        expect(sw).not.toContain('BADGE_CACHE'); // 私人角標狀態不進 Cache Storage
        expect(sw).not.toContain('BADGE_STATE_URL'); // 不再用 Cache Storage 存私人紀錄
        expect(sw).toContain('indexedDB'); // 改 IndexedDB 專用 store
        expect(sw).toContain('hub-badge-establish'); // 以已驗證登入世代為準
        const pwaSw = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'hub-app', 'pwa', 'sw.js'), 'utf8');
        expect(pwaSw).toBe(sw); // 兩份 worker 同步
    });
});

describe('hub app 1420 我的裝置 UI + 角標同步（併入既有 hub-app.js）', () => {
    const page = path.join(__dirname, '..', '..', 'aihankapps-hub');
    const appJs = fs.readFileSync(path.join(page, 'hub-app.js'), 'utf8');
    const index = fs.readFileSync(path.join(page, 'index.html'), 'utf8');
    test('清單/記住/單台撤銷/全部撤銷接裝置 API', () => {
        expect(appJs).toContain("fetch('/api/aihankapps/hub/app/devices'");
        expect(appJs).toContain("method: 'POST'");
        expect(appJs).toContain("'/api/aihankapps/hub/app/devices/' + encodeURIComponent(v)");
        expect(appJs).toContain("method: 'DELETE'");
        expect(appJs).toContain("'/api/aihankapps/hub/app/devices/revoke-all'");
        expect(appJs).toContain('data-act="device-revoke"');
        expect(appJs).toContain('data-act="device-revoke-all"');
        expect(appJs).toContain("devices: ['more', '我的裝置', 'lock']");
        expect(appJs).toContain("'#devices'");
    });
    test('登入後角標同步：badge-count+generatedAt、三路套用、失權清除、登出同步撤銷', () => {
        expect(appJs).toContain("fetch('/api/aihankapps/hub/app/badge-count'");
        expect(appJs).toContain('hub-badge-apply');
        expect(appJs).toContain('hub-badge-clear');
        expect(appJs).toContain('HubNativeBadge');
        expect(appJs).toContain("fetch('/api/aihankapps/hub/app/logout'");
        expect(appJs).toContain("fetch('/api/aihankapps/hub/app/me'");
        expect(appJs).toContain("'/api/aihankapps/hub/app/push-registrations'");
        expect(appJs).toContain('syncBadge(); registerWebPush().catch');
    });
    test('不新增 script 檔破壞 private page files 守門、頁面版本 meta 不動', () => {
        expect(index).not.toContain('hub-devices');
        expect(index).toContain('<meta name="hub-page-version" content="">');
        expect((index.match(/<script src=/g) || []).length).toBeGreaterThan(0);
        expect(index).not.toMatch(/<script src="[^"]*device/);
    });

    test('Dot event47089-1 同時註冊與撤銷：撤銷先完成註冊不寫入，註冊先完成撤銷刪掉', async () => {
        const pool = fakePool(), state = { t: 1000000000000, epoch: '1' }, { a } = app(pool, state);
        const ok = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({ label: '手機' });
        const cookie = cookieOf(ok);
        // 註冊交易拿到身分鎖前撤銷已完成（onIdentityLock 模擬同時撤銷先落 DB）：
        // 交易內再核實裝置已撤銷，不寫入推播、回 401。
        pool.onIdentityLock = () => { pool.rows[0].revoked_at = new Date(state.t); };
        const raced = await supertest(a).post('/app/push-registrations').set('Cookie', cookie)
            .send({ platform: 'android', endpoint: 'fcm-race' });
        expect(raced.status).toBe(401);
        expect(pool.push).toHaveLength(0);
        pool.onIdentityLock = null;
        // 反序：註冊先完成，隨後撤銷刪掉註冊（同一身分鎖序列化）。
        const ok2 = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({ label: '手機2' });
        const cookie2 = cookieOf(ok2);
        const reg = await supertest(a).post('/app/push-registrations').set('Cookie', cookie2)
            .send({ platform: 'android', endpoint: 'fcm-race2' });
        expect(reg.status).toBe(200);
        expect(pool.push).toHaveLength(1);
        const out = await supertest(a).post('/app/logout').set('Cookie', cookie2).send({});
        expect(out.status).toBe(200);
        expect(pool.push).toHaveLength(0);
    });
    test('Mac event47875 推播競態：撤銷落在 identityOf 與 deviceOf 兩次讀取之間，401清角標不寫未綁裝置註冊（固定重現）', async () => {
        const pool = fakePool(), state = { t: 5000, epoch: '1' }, { a } = app(pool, state);
        const ok = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({ label: '手機' });
        const cookie = cookieOf(ok);
        pool.tokenReads = 0;
        // 第1次讀（identityOf 認出裝置身分）正常；第2次讀（handler deviceOf）前撤銷已落 DB。
        pool.onTokenRead = n => { if (n === 2) pool.rows[0].revoked_at = new Date(state.t); };
        const raced = await supertest(a).post('/app/push-registrations').set('Cookie', cookie)
            .send({ platform: 'android', endpoint: 'fcm-revoked-between-reads' });
        expect(raced.status).toBe(401);
        expect(raced.body.badgeClear).toBe(true);
        expect(pool.push).toHaveLength(0); // 不得留沒綁裝置的註冊
        pool.onTokenRead = null;
        // 帶裝置 cookie 但裝置不屬於目前身分：一律 401，不改當未綁裝置寫入。
        const ok2 = await primary(supertest(a).post('/app/devices'), 'admin:u2').send({ label: '別人的' });
        const mismatch = await primary(supertest(a).post('/app/push-registrations'), 'admin:u1')
            .set('Cookie', cookieOf(ok2)).send({ platform: 'android', endpoint: 'fcm-mismatch' });
        expect(mismatch.status).toBe(401);
        expect(mismatch.body.badgeClear).toBe(true);
        expect(pool.push).toHaveLength(0);
        // deviceOf 讀取出錯回 503，不吞成 null 寫未綁裝置。
        const ok3 = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({ label: '手機3' });
        pool.fail.deviceRead = true;
        const down = await primary(supertest(a).post('/app/push-registrations'), 'admin:u1')
            .set('Cookie', cookieOf(ok3)).send({ platform: 'android', endpoint: 'fcm-read-down' });
        expect(down.status).toBe(503);
        expect(pool.push).toHaveLength(0);
        pool.fail.deviceRead = false;
        // 只有真的正式登入（無裝置 cookie）才可寫未綁裝置註冊；只有身分、非正式登入不可。
        const unbound = await primary(supertest(a).post('/app/push-registrations'), 'admin:u1')
            .send({ platform: 'android', endpoint: 'fcm-primary-unbound' });
        expect(unbound.status).toBe(200);
        expect(unbound.body.deviceBound).toBe(false);
        const notPrimary = await supertest(a).post('/app/push-registrations').set('x-test-id', 'admin:u1')
            .send({ platform: 'android', endpoint: 'fcm-not-primary' });
        expect(notPrimary.status).toBe(401);
        expect(notPrimary.body.badgeClear).toBe(true);
        expect(pool.push).toHaveLength(1);
    });
    test('Dot event47089-2/3+event47352-3 Android bridge 三方法皆 @JavascriptInterface、非同步核實延遲結果以 revision 擋', () => {
        // 此斷言只證明標註存在；真 WebView 實際呼叫與角標顯示留 Mac+Hank 實機驗證，不假驗。
        const main = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'hub-app', 'android',
            'app', 'src', 'main', 'java', 'com', 'hank', 'hub', 'MainActivity.kt'), 'utf8');
        for (const m of ['establish', 'apply', 'clear'])
            expect(main).toMatch(new RegExp('@JavascriptInterface\\s*\\n\\s*fun ' + m + '\\('));
        expect(main).toContain('真 WebView 實際呼叫與角標顯示留 Mac+Hank 實機驗證，不假驗');
        const bn = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'hub-app', 'android',
            'app', 'src', 'main', 'java', 'com', 'hank', 'hub', 'BadgeNotifier.kt'), 'utf8');
        // establish 與 clearVerified 都捕捉 startRevision，延遲結果帶 expectedRevision 套用
        expect((bn.match(/startRevision/g) || []).length).toBeGreaterThanOrEqual(5);
        expect(bn).toContain('clearFor(app, identity, generation, startRevision)');
        expect(bn).toContain('establishVerified(app, current.identity, current.generation, startRevision)');
    });
});


describe('hub app 1420 Mac event47871 伺服器送待裁決數字', () => {
    const human = n => Array.from({ length: n }, () => ({ triage: { state: 'human' } }));
    async function registered(pool, state) {
        const { a, mod } = app(pool, state);
        const reg = await primary(supertest(a).post('/app/push-registrations'), 'admin:u1')
            .send({ platform: 'web', endpoint: 'https://push.example/sub/badge',
                keys: { p256dh: 'k', auth: 'a' } });
        expect(reg.status).toBe(200);
        return { a, mod };
    }
    test('0→3→2→0 件數變才送、處理完送0、內容只件數/時間/身分/世代', async () => {
        const pool = fakePool(), state = { t: 1000, epoch: '1', alerts: human(0) };
        const { mod } = await registered(pool, state);
        expect(await mod.checkBadgePush()).toMatchObject({ sent: true, count: 0, delivered: 1 });
        expect(await mod.checkBadgePush()).toMatchObject({ sent: false, reason: 'unchanged', count: 0 });
        state.t = 2000; state.alerts = human(3);
        expect(await mod.checkBadgePush()).toMatchObject({ sent: true, count: 3, delivered: 1 });
        state.t = 3000; state.alerts = human(2);
        expect(await mod.checkBadgePush()).toMatchObject({ sent: true, count: 2, delivered: 1 });
        state.t = 4000; state.alerts = human(0);
        expect(await mod.checkBadgePush()).toMatchObject({ sent: true, count: 0, delivered: 1 });
        expect(state.sent.map(x => x.payload.count)).toEqual([0, 3, 2, 0]);
        for (const x of state.sent) {
            expect(Object.keys(x.payload).sort()).toEqual(['count', 'generatedAt', 'generation', 'identity']);
            expect(x.payload.identity).toBe('admin:u1');
            expect(x.payload.generation).toBeTruthy();
            expect(JSON.stringify(x.payload)).not.toMatch(/title|ask|triage/);
        }
        expect(state.sent.map(x => x.payload.generatedAt)).toEqual([1000, 2000, 3000, 4000]);
    });
    test('登出後不送、無裁決權限/已撤銷裝置不送', async () => {
        const pool = fakePool(), state = { t: 5000, epoch: '1', alerts: human(1) };
        const { a, mod } = app(pool, state);
        const ok = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({ label: '手機' });
        const cookie = cookieOf(ok);
        await supertest(a).post('/app/push-registrations').set('Cookie', cookie)
            .send({ platform: 'android', endpoint: 'fcm-logout' });
        expect(pool.push).toHaveLength(1);
        await supertest(a).post('/app/logout').set('Cookie', cookie);
        expect(pool.push).toHaveLength(0);
        state.alerts = human(2);
        expect(await mod.checkBadgePush()).toMatchObject({ sent: true, count: 2, delivered: 0 });
        expect(state.sent || []).toHaveLength(0);
        // 手工塞無裁決權限身分與已撤銷裝置的註冊（舊資料），送出時一律跳過。
        pool.push.push({ id: 'x1', identity: 'muse-6', device_id: null, platform: 'android',
            endpoint: 'fcm-low', endpoint_hash: 'h1', epoch: '1', generation: 'g1', revoked_at: null });
        pool.push.push({ id: 'x2', identity: 'admin:u1', device_id: ok.body.device.id, platform: 'android',
            endpoint: 'fcm-revoked-device', endpoint_hash: 'h2', epoch: '1', generation: 'g2', revoked_at: null });
        state.alerts = human(3);
        expect(await mod.checkBadgePush()).toMatchObject({ sent: true, count: 3, delivered: 0 });
        expect(state.sent || []).toHaveLength(0);
        // 正式登入未綁裝置註冊：登出同步刪，登出後不送；其他身分未綁註冊不受影響。
        const pool2 = fakePool(), state2 = { t: 5500, epoch: '1', alerts: human(1) };
        const r2 = await registered(pool2, state2);
        await primary(supertest(r2.a).post('/app/push-registrations'), 'commander')
            .send({ platform: 'android', endpoint: 'fcm-other-unbound' });
        expect(pool2.push).toHaveLength(2);
        await primary(supertest(r2.a).post('/app/logout'), 'admin:u1');
        expect(pool2.push.map(r => r.identity)).toEqual(['commander']);
        state2.alerts = human(2);
        expect(await r2.mod.checkBadgePush()).toMatchObject({ sent: true, count: 2, delivered: 1 });
        expect(state2.sent.map(x => x.payload.identity)).toEqual(['commander']);
    });
    test('Dot 複審：已排隊推播遵循當前權限（排隊中降權/撤銷裝置，後面的不再送）', async () => {
        // 降權：同身分兩筆已排隊，第一筆送出當下被降權，第二筆不得收到私人數字。
        const pool = fakePool(), state = { t: 9000, epoch: '1', alerts: human(2),
            admins: new Set(['admin:u1']) };
        const { a, mod } = app(pool, state);
        for (const ep of ['https://push.example/sub/q1', 'https://push.example/sub/q2'])
            await primary(supertest(a).post('/app/push-registrations'), 'admin:u1')
                .send({ platform: 'web', endpoint: ep, keys: { p256dh: 'k', auth: 'a' } });
        expect(pool.push).toHaveLength(2);
        const sentIds = [];
        state.sendPush = async reg => { sentIds.push(reg.id); state.admins.delete('admin:u1'); };
        expect(await mod.checkBadgePush()).toMatchObject({ sent: true, count: 2, delivered: 1, skipped: 1 });
        expect(sentIds).toHaveLength(1); // 舊版權限快取會送出第二筆（delivered 2）
        // 撤銷裝置：註冊還在但裝置在排隊期間被撤銷，送出前即時再核擋下。
        const pool2 = fakePool(), state2 = { t: 9500, epoch: '1', alerts: human(2) };
        const r2 = app(pool2, state2);
        pool2.rows.push({ id: 'dev-q1', identity: 'admin:u1', epoch: '1', revoked_at: null,
            expires_at: new Date(state2.t + 86400000) },
            { id: 'dev-q2', identity: 'admin:u1', epoch: '1', revoked_at: null,
                expires_at: new Date(state2.t + 86400000) });
        pool2.push.push({ id: 'q1', identity: 'admin:u1', device_id: 'dev-q1', platform: 'android',
            endpoint: 'fcm-q1', endpoint_hash: 'hq1', epoch: '1', generation: 'gq1', revoked_at: null },
            { id: 'q2', identity: 'admin:u1', device_id: 'dev-q2', platform: 'android',
                endpoint: 'fcm-q2', endpoint_hash: 'hq2', epoch: '1', generation: 'gq2', revoked_at: null });
        const sent2 = [];
        state2.sendPush = async reg => { sent2.push(reg.id);
            pool2.rows.find(d => d.id === 'dev-q2').revoked_at = new Date(state2.t); };
        expect(await r2.mod.checkBadgePush()).toMatchObject({ sent: true, count: 2, delivered: 1, skipped: 1 });
        expect(sent2).toEqual(['q1']); // 舊版快照清單會送出 q2（delivered 2）
    });
    test('Dot 複審剩餘項：註冊更新後舊通知不送（身分/世代與待送不一致一律擋）', async () => {
        // 同一 endpoint 重新註冊保留 id、更新身分與世代（upsert 語意）：
        // 排隊快照是舊身分/舊世代，送出前核當前註冊不一致就不得送。
        // 以新物件取代 pool 內的列，模擬 DB 列已更新、快照仍是舊值。
        for (const update of [
            r => ({ ...r, identity: 'admin:u2', generation: 'g-new' }), // 換身分+世代
            r => ({ ...r, generation: 'g-new' })]) { // 只換登入世代
            const pool = fakePool(), state = { t: 9800, epoch: '1', alerts: human(2) };
            const { mod } = app(pool, state);
            pool.push.push({ id: 'q1', identity: 'admin:u1', device_id: null, platform: 'android',
                endpoint: 'fcm-q1', endpoint_hash: 'hq1', epoch: '1', generation: 'gq1', revoked_at: null },
                { id: 'q2', identity: 'admin:u1', device_id: null, platform: 'android',
                    endpoint: 'fcm-q2', endpoint_hash: 'hq2', epoch: '1', generation: 'gq2', revoked_at: null });
            const sent = [];
            state.sendPush = async (reg, payload) => { sent.push({ id: reg.id, payload });
                if (reg.id === 'q1') pool.push[1] = update(pool.push[1]); };
            expect(await mod.checkBadgePush()).toMatchObject({ sent: true, count: 2, delivered: 1, skipped: 1 });
            // 舊版只確認註冊存在會送出 q2 舊 payload（delivered 2）
            expect(sent.map(x => x.id)).toEqual(['q1']);
            expect(sent[0].payload).toMatchObject({ identity: 'admin:u1', generation: 'gq1' });
        }
    });
    test('讀不到件數不送0、失效註冊404/410清掉、送失敗記一筆下次變動再送', async () => {
        const pool = fakePool(), state = { t: 6000, epoch: '1', alerts: human(3) };
        const { mod } = await registered(pool, state);
        state.alertsDown = true;
        expect(await mod.checkBadgePush()).toMatchObject({ sent: false, reason: 'count_unavailable' });
        expect(state.sent || []).toHaveLength(0); // 不送 0
        expect(mod.badgePushState().lastFailure).toMatchObject({ reason: 'count_unavailable' });
        state.alertsDown = false;
        // 410 失效：清註冊，不算失敗重送。
        state.sendPush = async () => { throw Object.assign(new Error('gone'), { statusCode: 410 }); };
        expect(await mod.checkBadgePush()).toMatchObject({ sent: true, count: 3, removed: 1, failed: 0 });
        expect(pool.push).toHaveLength(0);
        state.alerts = human(2);
        expect(await mod.checkBadgePush()).toMatchObject({ sent: true, count: 2, delivered: 0, removed: 0 });
        // 404 同樣清掉；一般失敗記一筆、同件數不重送、下次變動再送成功。
        const pool2 = fakePool(), state2 = { t: 7000, epoch: '1', alerts: human(1) };
        const r2 = await registered(pool2, state2);
        let attempts = 0;
        state2.sendPush = async () => { attempts++; throw Object.assign(new Error('boom'), { statusCode: 500 }); };
        expect(await r2.mod.checkBadgePush()).toMatchObject({ sent: true, count: 1, failed: 1 });
        expect(state2.pushFailures).toHaveLength(1);
        expect(state2.pushFailures[0]).toMatchObject({ count: 1, failed: 1, reason: 'send_failed' });
        expect(JSON.stringify(state2.pushFailures)).not.toContain('push.example');
        expect(await r2.mod.checkBadgePush()).toMatchObject({ sent: false, reason: 'unchanged' });
        expect(attempts).toBe(1); // 同件數不重送
        state2.sendPush = null; state2.alerts = human(0);
        expect(await r2.mod.checkBadgePush()).toMatchObject({ sent: true, count: 0, delivered: 1 });
        expect(state2.sent.map(x => x.payload.count)).toEqual([0]);
    });
    test('看板卡 1483 重開後同件數不重送、變了送1次、處理完送0；失敗不誤記已送', async () => {
        const pool = fakePool(), state = { t: 11000, epoch: '1', alerts: human(2) };
        const first = await registered(pool, state);
        expect(await first.mod.checkBadgePush()).toMatchObject({ sent: true, count: 2, delivered: 1 });
        expect(pool.badgeState).toBe(2); // 上次實際送出存資料庫，不只記憶體
        // 重開＝同 pool（資料庫）新建模組實例（記憶體基準歸零）：同件數送 0 次。
        // 舊版只記記憶體，重開同件數會再送一次（delivered 1）——此為修前反例。
        const restarted = app(pool, state);
        expect(await restarted.mod.checkBadgePush()).toMatchObject({ sent: false, reason: 'unchanged', count: 2 });
        expect(state.sent).toHaveLength(1);
        state.alerts = human(3);
        expect(await restarted.mod.checkBadgePush()).toMatchObject({ sent: true, count: 3, delivered: 1 });
        state.alerts = human(0);
        expect(await restarted.mod.checkBadgePush()).toMatchObject({ sent: true, count: 0, delivered: 1 });
        expect(state.sent.map(x => x.payload.count)).toEqual([2, 3, 0]);
        expect(pool.badgeState).toBe(0);
        // 處理完送 0 後重開、同為 0 不重送（存入的 0 是有列，不是無資料）。
        const restartedZero = app(pool, state);
        expect(await restartedZero.mod.checkBadgePush()).toMatchObject({ sent: false, reason: 'unchanged', count: 0 });
        expect(state.sent.map(x => x.payload.count)).toEqual([2, 3, 0]);
        // 送出失敗不誤記已送：失敗後重開同件數仍要送，成功才寫入資料庫。
        const pool2 = fakePool(), state2 = { t: 12000, epoch: '1', alerts: human(1) };
        const r2 = await registered(pool2, state2);
        state2.sendPush = async () => { throw Object.assign(new Error('boom'), { statusCode: 500 }); };
        expect(await r2.mod.checkBadgePush()).toMatchObject({ sent: true, count: 1, failed: 1 });
        expect(pool2.badgeState).toBeNull();
        state2.sendPush = null;
        const restarted2 = app(pool2, state2);
        expect(await restarted2.mod.checkBadgePush()).toMatchObject({ sent: true, count: 1, delivered: 1 });
        expect(pool2.badgeState).toBe(1);
    });
    test('真送出路徑設定缺失不刪註冊、不假成功（VAPID/Firebase 名稱沿用主機既有）', async () => {
        const pool = fakePool(), state = { t: 8000, epoch: '1', alerts: human(1),
            useRealSender: true, env: {} };
        const { mod } = await registered(pool, state);
        expect(await mod.checkBadgePush()).toMatchObject({ sent: true, count: 1, delivered: 0, failed: 1 });
        expect(pool.push).toHaveLength(1); // 設定缺失不是失效註冊，不清掉
        expect(state.pushFailures).toHaveLength(1);
        const src = fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub-app1420.js'), 'utf8');
        for (const name of ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT',
            'FIREBASE_SERVICE_ACCOUNT__B64', "require('web-push')", "require('firebase-admin')"])
            expect(src).toContain(name);
    });
});

describe('hub app 1420 Dot event47352-2 網頁角標單一權威（頁面不直寫、worker 唯一顯示）', () => {
    const page = path.join(__dirname, '..', '..', 'aihankapps-hub');
    const appJs = fs.readFileSync(path.join(page, 'hub-app.js'), 'utf8');
    // 抽 hub-app.js 真角標段（badgeSync～syncBadge 前）逐分頁 vm 執行，
    // postMessage 投遞給 vm 載入的真 sw.js；頁面 navigator 放直寫陷阱，
    // 任一分頁直寫角標都會被記錄（單一權威不得雙寫）。
    function makeTab(w, sw, delivered) {
        const start = appJs.indexOf('const badgeSync');
        const end = appJs.indexOf('async function syncBadge');
        expect(start).toBeGreaterThanOrEqual(0);
        expect(end).toBeGreaterThan(start);
        const directCalls = [], nativeCalls = [];
        const sandbox = {
            navigator: { serviceWorker: sw,
                setAppBadge: async n => { directCalls.push(['set', n]); },
                clearAppBadge: async () => { directCalls.push(['clear']); } },
            window: { HubNativeBadge: {
                establish: (identity, generation) => nativeCalls.push(['establish', identity, generation]),
                apply: (count, generatedAt, identity, generation) =>
                    nativeCalls.push(['apply', count, generatedAt, identity, generation]),
                clear: (identity, generation) => nativeCalls.push(['clear', identity, generation]),
            } },
            console,
        };
        vm.createContext(sandbox);
        const api = vm.runInContext(appJs.slice(start, end)
            + '\n;({ establishBadgeLocal, applyBadgeLocal, clearBadgeLocal, postBadgeWorker, badgeWorkerQueue })',
            sandbox);
        return { ...api, directCalls, nativeCalls, delivered };
    }
    function workerTarget(w, pending, delivered) {
        return { postMessage: msg => {
            delivered.push(msg.type);
            pending.push(w.fire('message', { data: msg }));
        } };
    }
    async function settle(pending) {
        for (let i = 0; i < 50; i++) {
            await new Promise(r => setImmediate(r));
            if (pending.length) await Promise.all(pending.splice(0));
            else { await new Promise(r => setImmediate(r)); if (!pending.length) return; }
        }
        throw new Error('badge messages did not settle');
    }
    const controlledSw = target => ({ controller: target, ready: Promise.resolve({ active: target }),
        addEventListener: () => {} });

    test('hub-app.js 無角標直呼；無 controller 經 ready 投遞 active/waiting/installing 或排隊，不回退直寫', () => {
        expect(appJs).not.toMatch(/setAppBadge|clearAppBadge/);
        expect(appJs).toContain('navigator.serviceWorker.ready');
        expect(appJs).toContain('registration.active || registration.waiting || registration.installing');
        expect(appJs).toContain("'controllerchange'");
        expect(appJs).toContain('HubNativeBadge'); // Android bridge 保留
        const sw = fs.readFileSync(path.join(page, 'sw.js'), 'utf8');
        expect(sw).toMatch(/setAppBadge/); // 顯示權威只在 worker
        const pwaSw = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'hub-app', 'pwa', 'sw.js'), 'utf8');
        expect(pwaSw).toBe(sw);
    });

    test('兩分頁跨分頁/換登入：延遲舊世代 apply/clear/establish 不覆寫新世代，頁面零直寫', async () => {
        const w = loadWorker();
        await w.fire('install', {}); await w.fire('activate', {});
        const pending = [], delivered = [];
        const target = workerTarget(w, pending, delivered);
        const tabA = makeTab(w, controlledSw(target), delivered);
        const tabB = makeTab(w, controlledSw(target), delivered);
        const last = () => w.badgeCalls[w.badgeCalls.length - 1];
        // 分頁 A 登入世代 gen-a 建立+套用 3；分頁 B 同世代套用 2（跨分頁同一 worker 權威）
        w.server.me = { identity: 'admin:u1', generation: 'gen-a' };
        tabA.establishBadgeLocal('admin:u1', 'gen-a');
        tabA.applyBadgeLocal(3, 100, 'admin:u1', 'gen-a');
        tabB.establishBadgeLocal('admin:u1', 'gen-a');
        tabB.applyBadgeLocal(2, 200, 'admin:u1', 'gen-a');
        await settle(pending);
        expect(last()).toEqual(['set', 2]);
        // A 的延遲舊回應（同世代 generatedAt 較舊）不倒退
        tabA.applyBadgeLocal(9, 150, 'admin:u1', 'gen-a');
        await settle(pending);
        expect(last()).toEqual(['set', 2]);
        // 換登入：B 清除 gen-a 後建立 gen-b 套用 5
        w.server.me = null;
        tabB.clearBadgeLocal();
        await settle(pending);
        expect(last()).toEqual(['clear']);
        w.server.me = { identity: 'admin:u1', generation: 'gen-b' };
        tabB.establishBadgeLocal('admin:u1', 'gen-b');
        tabB.applyBadgeLocal(5, 300, 'admin:u1', 'gen-b');
        await settle(pending);
        expect(last()).toEqual(['set', 5]);
        // 舊分頁 A 延遲的舊世代 apply/clear/establish 一律不覆寫 gen-b
        tabA.applyBadgeLocal(9, 999, 'admin:u1', 'gen-a'); // A 本頁仍以為 gen-a，訊息照送、worker 擋
        tabA.clearBadgeLocal(); // 帶 gen-a 清除
        tabA.establishBadgeLocal('admin:u1', 'gen-a'); // 舊世代 establish（伺服器當前 gen-b）
        await settle(pending);
        expect(last()).toEqual(['set', 5]);
        tabB.applyBadgeLocal(6, 400, 'admin:u1', 'gen-b'); // 新世代照常套用
        await settle(pending);
        expect(last()).toEqual(['set', 6]);
        // 登出清除 gen-b 後，延遲 gen-b apply/establish 不復活（伺服器已無登入）
        w.server.me = null;
        tabB.clearBadgeLocal();
        await settle(pending);
        expect(last()).toEqual(['clear']);
        tabB.establishBadgeLocal('admin:u1', 'gen-b');
        tabB.applyBadgeLocal(6, 500, 'admin:u1', 'gen-b');
        await settle(pending);
        expect(last()).toEqual(['clear']);
        // 全程頁面零直寫；Android bridge 照常收到建立/套用/清除
        expect(tabA.directCalls).toEqual([]);
        expect(tabB.directCalls).toEqual([]);
        expect(tabB.nativeCalls).toContainEqual(['apply', 5, 300, 'admin:u1', 'gen-b']);
        expect(tabB.nativeCalls).toContainEqual(['clear', 'admin:u1', 'gen-b']);
    });

    test('無 controller：ready 的 waiting/installing 可投遞；無可用 worker 排隊，controllerchange 後依序送達', async () => {
        for (const slot of ['waiting', 'installing']) {
            const w = loadWorker();
            await w.fire('install', {}); await w.fire('activate', {});
            const pending = [], delivered = [];
            const target = workerTarget(w, pending, delivered);
            const registration = { active: null, waiting: null, installing: null };
            registration[slot] = target;
            const tab = makeTab(w, { controller: null, ready: Promise.resolve(registration),
                addEventListener: () => {} }, delivered);
            w.server.me = { identity: 'admin:u1', generation: 'gen-' + slot };
            tab.establishBadgeLocal('admin:u1', 'gen-' + slot);
            tab.applyBadgeLocal(4, 100, 'admin:u1', 'gen-' + slot);
            await settle(pending);
            expect(delivered).toEqual(['hub-badge-establish', 'hub-badge-establish', 'hub-badge-apply']);
            expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['set', 4]);
            expect(tab.directCalls).toEqual([]);
        }
        // ready 尚無可用 worker：訊息排隊保留（不直寫、不丟棄），接管後依序送達
        const w = loadWorker();
        await w.fire('install', {}); await w.fire('activate', {});
        const pending = [], delivered = [];
        const target = workerTarget(w, pending, delivered);
        let onControllerChange = null;
        const sw = { controller: null,
            ready: Promise.resolve({ active: null, waiting: null, installing: null }),
            addEventListener: (type, fn) => { if (type === 'controllerchange') onControllerChange = fn; } };
        const tab = makeTab(w, sw, delivered);
        w.server.me = { identity: 'admin:u1', generation: 'gen-queued' };
        tab.establishBadgeLocal('admin:u1', 'gen-queued');
        tab.applyBadgeLocal(7, 100, 'admin:u1', 'gen-queued');
        await settle(pending);
        expect(delivered).toEqual([]); // 尚未投遞
        expect(tab.badgeWorkerQueue).toHaveLength(3); // establish+establish+apply 排隊中
        expect(w.badgeCalls).toEqual([]);
        expect(tab.directCalls).toEqual([]); // 不回退直寫
        sw.controller = target;
        expect(typeof onControllerChange).toBe('function');
        onControllerChange();
        await settle(pending);
        expect(delivered).toEqual(['hub-badge-establish', 'hub-badge-establish', 'hub-badge-apply']);
        expect(tab.badgeWorkerQueue).toHaveLength(0);
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['set', 7]);
        expect(tab.directCalls).toEqual([]);
    });
});


describe('看板卡 1497 我的裝置開啟通知', () => {
    const page = path.join(__dirname, '..', '..', 'aihankapps-hub');
    const appJs = fs.readFileSync(path.join(page, 'hub-app.js'), 'utf8');
    test('舊版必敗：權限 default 有開啟按鈕，開頁不自動問，按下才 requestPermission', async () => {
        // 抽真通知段執行：渲染五狀態不得呼叫 requestPermission。
        const start = appJs.indexOf('function notificationStateFor');
        const end = appJs.indexOf('function notificationEnv');
        expect(start).toBeGreaterThan(-1); expect(end).toBeGreaterThan(start);
        let asked = 0;
        const ctx = { esc: x => String(x), Notification: { permission: 'default',
            requestPermission: async () => { asked++; return 'granted'; } } };
        vm.createContext(ctx);
        vm.runInContext(appJs.slice(start, end), ctx);
        const state = ctx.notificationStateFor({ isIos: false, standalone: false, supported: true, permission: 'default', subscribed: false });
        expect(state).toBe('default');
        const html = ctx.notificationCardHtml(state);
        expect(html).toContain('這台裝置的通知');
        expect(html).toContain('data-act="notify-enable"');
        expect(html).toContain('開啟通知');
        expect(html).toContain('怎麼裝到手機');
        expect(asked).toBe(0); // 開頁/渲染不自動跳詢問
        // 按下路徑：enableNotifications 才呼叫 requestPermission（全檔僅一處）。
        expect((appJs.match(/requestPermission\(\)/g) || [])).toHaveLength(1);
        expect(appJs).toContain("'notify-enable':");
        expect(appJs.indexOf('requestPermission()')).toBeGreaterThan(appJs.indexOf('async function enableNotifications'));
        await ctx.Notification.requestPermission();
        expect(asked).toBe(1);
    });
    test('五種狀態文案與按鈕', () => {
        const start = appJs.indexOf('function notificationStateFor');
        const end = appJs.indexOf('function notificationEnv');
        const ctx = { esc: x => String(x) }; vm.createContext(ctx);
        vm.runInContext(appJs.slice(start, end), ctx);
        const cases = [
            [{ isIos: false, standalone: false, supported: true, permission: 'granted', subscribed: true }, 'granted', '已開啟', '試送一則'],
            [{ isIos: false, standalone: false, supported: true, permission: 'denied', subscribed: false }, 'denied', '設定 → 通知', 'Android'],
            [{ isIos: true, standalone: false, supported: false, permission: 'unsupported', subscribed: false }, 'ios-not-installed', '先加到主畫面', null],
            [{ isIos: false, standalone: false, supported: false, permission: 'unsupported', subscribed: false }, 'unsupported', '不支援推播通知', null],
        ];
        for (const [env, want, text, extra] of cases) {
            expect(ctx.notificationStateFor(env)).toBe(want);
            const html = ctx.notificationCardHtml(want);
            expect(html).toContain(text);
            if (extra) expect(html).toContain(extra);
            expect(html).toContain('分享 → 加入主畫面');
            expect(html).toContain('Chrome 選單 → 安裝應用程式');
        }
        expect(ctx.notificationCardHtml('ios-not-installed')).not.toContain('notify-enable');
        expect(ctx.notificationCardHtml('denied')).not.toContain('notify-enable');
        // 訂閱失敗寫原因、不靜靜沒反應
        expect(appJs).toContain('開啟通知沒有成功：');
        expect(appJs).toContain('訂閱登記失敗：');
        expect(appJs).toContain('試送沒有成功：');
    });
    test('試送只送這台：別台 endpoint 不送、登出後不送', async () => {
        const pool = fakePool(), state = { t: 1000000000000, epoch: '1', sent: [] }, { a } = app(pool, state);
        const d1 = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({ label: '手機1' });
        const c1 = cookieOf(d1);
        const d2 = await primary(supertest(a).post('/app/devices'), 'admin:u1').send({ label: '手機2' });
        const c2 = cookieOf(d2);
        const keys = { p256dh: 'k', auth: 'a' };
        expect((await supertest(a).post('/app/push-registrations').set('Cookie', c1)
            .send({ platform: 'web', endpoint: 'https://push.example/this', keys })).status).toBe(200);
        expect((await supertest(a).post('/app/push-registrations').set('Cookie', c2)
            .send({ platform: 'web', endpoint: 'https://push.example/other', keys })).status).toBe(200);
        // 用這台 cookie 試送別台 endpoint：404 且不送
        const other = await supertest(a).post('/app/push-test').set('Cookie', c1)
            .send({ endpoint: 'https://push.example/other' });
        expect(other.status).toBe(404);
        expect(state.sent).toHaveLength(0);
        // 試送這台：只送一則 test payload，不帶件數
        const ok = await supertest(a).post('/app/push-test').set('Cookie', c1)
            .send({ endpoint: 'https://push.example/this' });
        expect(ok.status).toBe(200);
        expect(state.sent).toHaveLength(1);
        expect(state.sent[0].endpoint).toBe('https://push.example/this');
        expect(state.sent[0].payload.test).toBe(true);
        expect(state.sent[0].payload.count).toBeUndefined();
        // 登出這台後推播一起停：註冊被刪，試送不送
        expect((await supertest(a).post('/app/logout').set('Cookie', c1).send({})).status).toBe(200);
        state.t += 20000;
        const after = await supertest(a).post('/app/push-test').set('Cookie', c1)
            .send({ endpoint: 'https://push.example/this' });
        expect([401, 404]).toContain(after.status);
        expect(state.sent).toHaveLength(1);
    });
    test('worker 試送顯示測試通知且不改角標件數', () => {
        const sw = fs.readFileSync(path.join(page, 'sw.js'), 'utf8');
        const pwa = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'hub-app', 'pwa', 'sw.js'), 'utf8');
        expect(sw).toBe(pwa);
        expect(sw).toContain("data.test");
        expect(sw).toContain('中樞通知測試');
        expect(sw.indexOf('data.test')).toBeLessThan(sw.indexOf('await establishBadge(current, true);', sw.indexOf("addEventListener('push'")));
    });
});
