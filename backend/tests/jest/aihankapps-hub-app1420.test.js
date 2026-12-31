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
    return { rows, push, query: async (sql, v) => {
        if (/INSERT INTO aihankapps_hub_devices/.test(sql)) {
            rows.push({ id: v[0], identity: v[1], token_hash: v[2], label: v[3], epoch: v[4],
                created_at: v[5], last_seen_at: v[6], expires_at: v[7], revoked_at: null });
            return { rows: [], rowCount: 1 };
        }
        if (/INSERT INTO aihankapps_hub_push_registrations/.test(sql)) {
            const hit = push.find(r => r.endpoint_hash === v[5]);
            const rec = { id: v[0], identity: v[1], device_id: v[2], platform: v[3], endpoint: v[4],
                endpoint_hash: v[5], keys_json: v[6], epoch: v[7], created_at: v[8], last_seen_at: v[8], revoked_at: null };
            if (hit) Object.assign(hit, rec, { id: hit.id, created_at: hit.created_at }); else push.push(rec);
            return { rows: [], rowCount: 1 };
        }
        if (/DELETE FROM aihankapps_hub_push_registrations WHERE device_id/.test(sql)) {
            const n = push.length; for (let i = push.length - 1; i >= 0; i--) if (push[i].device_id === v[0]) push.splice(i, 1);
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
        if (/FROM aihankapps_hub_push_registrations WHERE identity/.test(sql)) {
            return { rows: push.filter(r => r.identity === v[0] && !r.revoked_at) };
        }
        if (/WHERE token_hash/.test(sql)) return { rows: rows.filter(r => r.token_hash === v[0]) };
        if (/SET last_seen_at/.test(sql)) { const r = rows.find(x => x.id === v[0]); if (r) { r.last_seen_at = v[1]; r.expires_at = v[2]; } return { rows: [], rowCount: r ? 1 : 0 }; }
        if (/WHERE identity = \$1 AND epoch/.test(sql)) return { rows: rows.filter(r => r.identity === v[0] && r.epoch === v[1] && !r.revoked_at && r.expires_at > v[2]) };
        if (/SET revoked_at = \$3/.test(sql)) { const r = rows.find(x => x.id === v[0] && x.identity === v[1] && !x.revoked_at); if (r) r.revoked_at = v[2]; return { rows: [], rowCount: r ? 1 : 0 }; }
        if (/SET revoked_at = \$2 WHERE identity/.test(sql)) { let n = 0; rows.forEach(r => { if (r.identity === v[0] && !r.revoked_at) { r.revoked_at = v[1]; n++; } }); return { rows: [], rowCount: n }; }
        if (/SET revoked_at = \$2 WHERE id/.test(sql)) { const r = rows.find(x => x.id === v[0] && !x.revoked_at); if (r) r.revoked_at = v[1]; return { rows: [], rowCount: r ? 1 : 0 }; }
        return { rows: [], rowCount: 0 };
    } };
}
// identityOf＝任一登入（x-test-id），primaryIdentityOf＝正式登入（x-test-primary，預設同 x-test-id）。
function app(pool, state) {
    const a = express();
    const mod = hubApp.create({ getPool: () => pool, now: () => state.t, epochOf: () => state.epoch,
        identityOf: async req => req.get('x-test-id') || ((await mod.deviceOf(req).catch(() => null)) || {}).identity || null,
        primaryIdentityOf: async req => req.get('x-test-primary') || null,
        disabledOf: () => new Set(state.disabled || []),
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
        const ok = await primary(supertest(a).post('/app/devices'), 'admin').send({ label: '手機' });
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
        const list = await primary(supertest(a).get('/app/devices'), 'admin').set('Cookie', cookie);
        expect(list.body.devices).toHaveLength(1);
        expect(list.body.devices[0]).toMatchObject({ label: '手機', current: true });
        expect(JSON.stringify(list.body)).not.toContain('token_hash');
        state.t += 100 * 86400000;
        const touch = await supertest(a).get('/touch').set('Cookie', cookie);
        expect(touch.body).toMatchObject({ ok: true, identity: 'admin' });
        expect(pool.rows[0].expires_at.getTime()).toBe(state.t + hubApp.MAX_AGE_MS);
        state.epoch = '2'; // 換通行碼全部失效
        expect((await supertest(a).get('/touch').set('Cookie', cookie)).status).toBe(401);
        expect(pool.rows[0].revoked_at).toBeTruthy();
        state.epoch = '1';
        const ok2 = await primary(supertest(a).post('/app/devices'), 'admin').send({ label: '平板' });
        const del = await primary(supertest(a).delete('/app/devices/' + ok2.body.device.id), 'admin');
        expect(del.body.revoked).toBe(1);
        expect((await supertest(a).get('/touch').set('Cookie', cookieOf(ok2))).status).toBe(401);
        await primary(supertest(a).post('/app/devices'), 'admin').send({ label: '桌機' });
        const all = await primary(supertest(a).post('/app/devices/revoke-all'), 'admin');
        expect(all.body.revoked).toBe(1);
        expect(all.body.badgeClear).toBe(true);
        expect((await primary(supertest(a).delete('/app/devices/not-a-uuid'), 'admin')).status).toBe(400);
        expect((await primary(supertest(a).post('/app/devices'), 'admin').set('Origin', 'https://evil.example').send({})).status).toBe(403);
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
        const down = await supertest(a).get('/app/badge-count').set('x-test-id', 'admin');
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
    test('推播註冊：無裁決權403、換帳號同endpoint改綁新身分、清單不回endpoint', async () => {
        const pool = fakePool(), state = { t: 5000, epoch: '1' }, { a } = app(pool, state);
        expect((await supertest(a).post('/app/push-registrations').set('x-test-id', 'muse-6')
            .send({ platform: 'android', endpoint: 'tok' })).status).toBe(403);
        expect((await supertest(a).post('/app/push-registrations')
            .send({ platform: 'android', endpoint: 'tok' })).status).toBe(401);
        await supertest(a).post('/app/push-registrations').set('x-test-id', 'admin:u1')
            .send({ platform: 'web', endpoint: 'https://push.example/sub/1', keys: { p256dh: 'k1', auth: 'a1' } });
        await supertest(a).post('/app/push-registrations').set('x-test-id', 'admin:u2')
            .send({ platform: 'web', endpoint: 'https://push.example/sub/1', keys: { p256dh: 'k2', auth: 'a2' } });
        expect(pool.push).toHaveLength(1);
        expect(pool.push[0].identity).toBe('admin:u2'); // 改綁新帳號，舊帳號不再收到
        const list1 = await supertest(a).get('/app/push-registrations').set('x-test-id', 'admin:u1');
        expect(list1.body.registrations).toHaveLength(0);
        const list2 = await supertest(a).get('/app/push-registrations').set('x-test-id', 'admin:u2');
        expect(list2.body.registrations).toHaveLength(1);
        expect(JSON.stringify(list2.body)).not.toContain('push.example');
        expect((await supertest(a).post('/app/push-registrations').set('x-test-id', 'admin')
            .send({ platform: 'web', endpoint: 'http://insecure.example/x', keys: { p256dh: 'k', auth: 'a' } })).status).toBe(400);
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
    const sandbox = { self, caches, clients: { openWindow: async () => {} }, URL, Response, console,
        fetch: async () => ({ status: 200, url: 'https://eclawbot.com/AiHankApps/hub/' }) };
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
    return { handlers, stores, badgeCalls, notifications, fire, caches };
}

describe('hub app 1420 PWA worker（Dot 必修 3+4）', () => {
    test('activate 只清中樞自己前綴快取，其他 App 快取不受影響', async () => {
        const w = loadWorker();
        for (const name of ['aihankapps-hub-shell-v1', 'hub-shell-v1', 'other-app-cache-v3', 'kids-app-v9', 'workbox-precache']) {
            await w.caches.open(name);
        }
        await w.fire('install', {});
        await w.fire('activate', {});
        const keys = await w.caches.keys();
        expect(keys).toContain('aihankapps-hub-shell-v2');
        expect(keys).not.toContain('aihankapps-hub-shell-v1');
        expect(keys).not.toContain('hub-shell-v1');
        expect(keys).toContain('other-app-cache-v3'); // 其他 App 不受影響（回歸）
        expect(keys).toContain('kids-app-v9');
        expect(keys).toContain('workbox-precache');
    });
    test('角標隔離 0→3→2→0、晚到不覆蓋、未知保留、失權清除、換帳號重置', async () => {
        const w = loadWorker();
        await w.fire('install', {}); await w.fire('activate', {});
        const apply = (count, generatedAt, identity) =>
            w.fire('message', { data: { type: 'hub-badge-apply', count, generatedAt, identity } });
        await apply(0, 100, 'admin:u1');
        await apply(3, 200, 'admin:u1');
        await apply(2, 300, 'admin:u1');
        await apply(3, 250, 'admin:u1'); // 晚到，不覆蓋 2
        await apply(null, 400, 'admin:u1'); // 未知保留
        expect(w.badgeCalls).toEqual([['clear'], ['set', 3], ['set', 2]]);
        await apply(0, 500, 'admin:u1'); // 真 0 清除
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['clear']);
        await apply(5, 600, 'admin:u1');
        await w.fire('message', { data: { type: 'hub-badge-clear' } }); // 登出/失權清除
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['clear']);
        // 換帳號：generatedAt 比舊小也套用（基準已重置）
        await apply(4, 700, 'admin:u1');
        await apply(1, 650, 'admin:u2');
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['set', 1]);
        // push payload 同一判斷：晚到不覆蓋
        await w.fire('push', { data: { json: () => ({ count: 9, generatedAt: 600, identity: 'admin:u2' }) } });
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['set', 1]);
        await w.fire('push', { data: { json: () => ({ badgeClear: true }) } });
        expect(w.badgeCalls[w.badgeCalls.length - 1]).toEqual(['clear']);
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
        expect(index).not.toContain('apple-touch-icon');
        const sw = fs.readFileSync(path.join(page, 'sw.js'), 'utf8');
        expect(sw).toContain("CACHE_PREFIX = 'aihankapps-hub-'");
        expect(sw).toContain('PUBLIC_SHELL.includes(url.pathname)');
        expect(sw).not.toContain('/api/aihankapps'); // API 不快取、不攔截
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
        expect(appJs).toContain('syncBadge(); registerWebPush();');
    });
    test('不新增 script 檔破壞 private page files 守門、頁面版本 meta 不動', () => {
        expect(index).not.toContain('hub-devices');
        expect(index).toContain('<meta name="hub-page-version" content="">');
        expect((index.match(/<script src=/g) || []).length).toBeGreaterThan(0);
        expect(index).not.toMatch(/<script src="[^"]*device/);
    });
});
