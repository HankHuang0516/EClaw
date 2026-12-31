'use strict';
/* 看板卡 1420 Dot 必修 1+2：正式瀏覽器重新開啟完整流程。
   真 server（http listen）+ cookie jar（照瀏覽器規則依 Path 決定送不送 cookie，
   Max-Age=0 刪除；不手動帶 cookie 模擬身分）。重開＝新 jar 只保留記住裝置的
   persistent cookie、丟掉正式登入（管理者 session header／通行碼 session 已過期），
   只靠有效裝置 session 進中樞頁面並讀原有 API（access/services/alerts/tasks/badge-count）。
   另驗登出同步撤銷、換帳號、權限變化（非管理者帳號）後前後台都擋下。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const hub = require('../../aihankapps-hub');
const mailbox = require('../../aihankapps-hub-mailbox');

const NOW = Date.UTC(2026, 11, 31, 2, 0);
const TEST_SECRET = 'board1420-lifecycle-test-secret-0123456789';

function fakePool() {
    const devices = [], push = [];
    const pool = { devices, push, admins: new Set(['u1', 'u2']), authDown: false, failRevoke: false, failPushDelete: false };
    const query = async (sql, v = []) => {
        // 當前伺服器帳戶權限（user_accounts.is_admin）：降權/刪除即時反映，authDown 模擬查不到
        if (/FROM user_accounts/.test(sql)) {
            if (pool.authDown) throw new Error('account store unavailable');
            return { rows: pool.admins.has(v[0]) ? [{ is_admin: true }] : [{ is_admin: false }] };
        }
        if (pool.failRevoke && /SET revoked_at/.test(sql)) throw new Error('db write failed');
        if (pool.failPushDelete && /DELETE FROM aihankapps_hub_push_registrations/.test(sql)) throw new Error('db write failed');
        if (/INSERT INTO aihankapps_hub_devices/.test(sql)) {
            devices.push({ id: v[0], identity: v[1], token_hash: v[2], label: v[3], epoch: v[4],
                created_at: v[5], last_seen_at: v[6], expires_at: v[7], revoked_at: null });
            return { rows: [], rowCount: 1 };
        }
        if (/INSERT INTO aihankapps_hub_push_registrations/.test(sql)) {
            push.push({ id: v[0], identity: v[1], device_id: v[2], platform: v[3], endpoint: v[4],
                endpoint_hash: v[5], keys_json: v[6], epoch: v[7], created_at: v[8], last_seen_at: v[8], generation: v[9], revoked_at: null });
            return { rows: [], rowCount: 1 };
        }
        if (/DELETE FROM aihankapps_hub_push_registrations WHERE device_id/.test(sql)) {
            for (let i = push.length - 1; i >= 0; i--) if (push[i].device_id === v[0]) push.splice(i, 1);
            return { rows: [], rowCount: 1 };
        }
        if (/DELETE FROM aihankapps_hub_push_registrations WHERE identity/.test(sql)) {
            for (let i = push.length - 1; i >= 0; i--) if (push[i].identity === v[0]) push.splice(i, 1);
            return { rows: [], rowCount: 1 };
        }
        if (/DELETE FROM aihankapps_hub_push_registrations WHERE endpoint_hash/.test(sql)) {
            const i = push.findIndex(r => r.endpoint_hash === v[0] && r.identity === v[1]);
            if (i >= 0) push.splice(i, 1);
            return { rows: [], rowCount: i >= 0 ? 1 : 0 };
        }
        if (/FROM aihankapps_hub_push_registrations WHERE identity/.test(sql)) {
            return { rows: push.filter(r => r.identity === v[0] && !r.revoked_at) };
        }
        if (/pg_advisory_xact_lock/.test(sql)) { if (pool.onIdentityLock) pool.onIdentityLock(v[0]); return { rows: [], rowCount: 0 }; }
        if (/FROM aihankapps_hub_devices WHERE id = \$1 FOR UPDATE/.test(sql)) return { rows: (pool.rows||pool.devices).filter(r => r.id === v[0]) };
        if (/WHERE token_hash/.test(sql)) return { rows: devices.filter(r => r.token_hash === v[0]) };
        if (/SET last_seen_at/.test(sql)) {
            const r = devices.find(x => x.id === v[0]);
            if (r) { r.last_seen_at = v[1]; r.expires_at = v[2]; }
            return { rows: [], rowCount: r ? 1 : 0 };
        }
        if (/WHERE identity = \$1 AND epoch/.test(sql)) {
            return { rows: devices.filter(r => r.identity === v[0] && r.epoch === v[1] && !r.revoked_at && r.expires_at > v[2]) };
        }
        if (/COALESCE\(revoked_at/.test(sql)) {
            const r = devices.find(x => x.id === v[0] && x.identity === v[1]);
            if (r && !r.revoked_at) r.revoked_at = v[2];
            return { rows: [], rowCount: r ? 1 : 0 };
        }
        if (/SET revoked_at = \$3/.test(sql)) {
            const r = devices.find(x => x.id === v[0] && x.identity === v[1] && !x.revoked_at);
            if (r) r.revoked_at = v[2];
            return { rows: [], rowCount: r ? 1 : 0 };
        }
        if (/SET revoked_at = \$2 WHERE identity/.test(sql)) {
            let n = 0; devices.forEach(r => { if (r.identity === v[0] && !r.revoked_at) { r.revoked_at = v[1]; n++; } });
            return { rows: [], rowCount: n };
        }
        if (/SET revoked_at = \$2 WHERE id/.test(sql)) {
            const r = devices.find(x => x.id === v[0] && !x.revoked_at);
            if (r) r.revoked_at = v[1];
            return { rows: [], rowCount: r ? 1 : 0 };
        }
        return { rows: [], rowCount: 0 };
    };
    pool.query = query;
    // 交易 client：BEGIN 快照、ROLLBACK 還原、COMMIT 保留（照 pg pool.connect 語意）；
    // 其他模組借 client 的查詢照常走同一 query。
    pool.connect = async () => {
        let snap = null;
        return { release: () => {}, query: async (sql, v) => {
            if (/^BEGIN/.test(sql)) { snap = { devices: devices.map(r => ({ ...r })), push: push.map(r => ({ ...r })) }; return { rows: [], rowCount: 0 }; }
            if (/^COMMIT/.test(sql)) { snap = null; return { rows: [], rowCount: 0 }; }
            if (/^ROLLBACK/.test(sql)) {
                if (snap) { devices.length = 0; devices.push(...snap.devices); push.length = 0; push.push(...snap.push); snap = null; }
                return { rows: [], rowCount: 0 };
            }
            return query(sql, v);
        } };
    };
    return pool;
}

// 瀏覽器 cookie jar：依 Path 前綴決定送出（舊 Path=/AiHankApps/hub/ 的 cookie
// 不會送到 /api/...，這正是 Dot 必修 1 的回歸點）；Max-Age=0 刪除。
class CookieJar {
    constructor() { this.cookies = new Map(); } // name|path -> {name,value,path}
    store(setCookies) {
        for (const header of setCookies || []) {
            const parts = header.split(';').map(s => s.trim());
            const eq = parts[0].indexOf('=');
            const name = parts[0].slice(0, eq), value = parts[0].slice(eq + 1);
            const attrs = {};
            for (const part of parts.slice(1)) {
                const i = part.indexOf('=');
                attrs[(i > 0 ? part.slice(0, i) : part).toLowerCase()] = i > 0 ? part.slice(i + 1) : true;
            }
            const cookiePath = attrs.path || '/';
            const key = name + '|' + cookiePath;
            if (attrs['max-age'] === '0' || value === '') this.cookies.delete(key);
            else this.cookies.set(key, { name, value, path: cookiePath });
        }
    }
    headerFor(requestPath) {
        return [...this.cookies.values()]
            .filter(c => requestPath.startsWith(c.path))
            .map(c => c.name + '=' + c.value).join('; ');
    }
    // 模擬關閉重開+正式登入過期：新 jar 只留記住裝置 cookie。
    reopened() {
        const jar = new CookieJar();
        for (const c of this.cookies.values()) {
            if (c.name === 'aihankapps_hub_device') jar.cookies.set(c.name + '|' + c.path, { ...c });
        }
        return jar;
    }
    async request(base, requestPath, { method = 'GET', headers = {}, body } = {}) {
        const cookie = this.headerFor(requestPath);
        const res = await fetch(base + requestPath, { method, redirect: 'manual',
            headers: { ...(cookie ? { Cookie: cookie } : {}),
                ...(method !== 'GET' ? { Origin: 'https://eclawbot.com', 'Content-Type': 'application/json' } : {}),
                ...headers },
            body: body === undefined ? undefined : JSON.stringify(body) });
        this.store(res.headers.getSetCookie ? res.headers.getSetCookie() : []);
        const text = await res.text();
        let json = null; try { json = JSON.parse(text); } catch (_) {}
        return { status: res.status, headers: res.headers, text, json };
    }
}

function portfolioFixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub1420-'));
    fs.mkdirSync(path.join(dir, 'reports'));
    fs.writeFileSync(path.join(dir, 'app-catalog.json'),
        JSON.stringify({ schemaVersion: 1, checkedAt: '2026-12-31T00:00:00Z', apps: [] }));
    fs.writeFileSync(path.join(dir, 'reports', 'data.js'),
        'window.AIHANK_REPORT = ' + JSON.stringify({ schemaVersion: 2, mode: 'real',
            generatedAt: '2026-12-31T00:00:00Z', currency: 'TWD', apps: [], reviews: { apps: [] },
            totals: { googleInstalls: {}, appleDownloads: {}, admobRevenue: {}, crashes: {}, anrs: {} } }) + ';\n');
    return dir;
}

describe('hub app 1420 正式瀏覽器重開完整流程（真 server + cookie jar）', () => {
    let server, base, pool;
    beforeAll(async () => {
        pool = fakePool();
        const authMiddleware = (req, res, next) => {
            const who = req.get('x-test-user');
            if (!['u1', 'u2', 'member'].includes(who)) {
                return res.status(401).json({ success: false, error: 'Not authenticated' });
            }
            req.user = { userId: who };
            next();
        };
        const adminMiddleware = (req, res, next) => setImmediate(() =>
            (pool.admins.has(req.user.userId) ? next()
                : res.status(403).json({ success: false, error: 'Admin access required' })));
        const routers = hub.createRouters({ authMiddleware, adminMiddleware,
            getPool: () => pool, getAuthPool: () => pool, isReady: () => true,
            getDeviceStats: () => ({ devices: 0, entities: 0, boundEntities: 0 }),
            now: () => NOW, wait: async () => {}, portfolioDir: portfolioFixture(),
            mailboxSecret: TEST_SECRET, strayMapSigningSecret: TEST_SECRET });
        const app = express();
        app.use('/AiHankApps/hub', hub.privateHeaders, (req, res) => routers.page(req, res, error => {
            if (!res.headersSent) res.status(error ? 503 : 404).json({ success: false });
        }));
        app.use('/api/aihankapps/hub', routers.api);
        await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
        base = 'http://127.0.0.1:' + server.address().port;
    });
    afterAll(async () => { await new Promise(resolve => server.close(resolve)); });

    test('管理者記住裝置→重開只靠裝置 session 進中樞讀原有功能→登出同步撤銷', async () => {
        const jar = new CookieJar();
        const asAdmin = { 'x-test-user': 'u1', Accept: 'text/html' };
        const page = await jar.request(base, '/AiHankApps/hub/', { headers: asAdmin });
        expect(page.status).toBe(200);
        const remember = await jar.request(base, '/api/aihankapps/hub/app/devices',
            { method: 'POST', headers: asAdmin, body: { label: '手機' } });
        expect(remember.status).toBe(200);
        // jar 依 Path 規則：裝置 cookie 頁面與 API 都送得到
        expect(jar.headerFor('/AiHankApps/hub/')).toContain('aihankapps_hub_device=');
        expect(jar.headerFor('/api/aihankapps/hub/app/badge-count')).toContain('aihankapps_hub_device=');

        const reopened = jar.reopened(); // 無管理者 session，只剩裝置 cookie
        const page2 = await reopened.request(base, '/AiHankApps/hub/', { headers: { Accept: 'text/html' } });
        expect(page2.status).toBe(200);
        expect(page2.text).toContain('manifest.webmanifest');
        const access = await reopened.request(base, '/api/aihankapps/hub/access');
        expect(access.json).toMatchObject({ success: true, admin: true });
        const me = await reopened.request(base, '/api/aihankapps/hub/app/me');
        expect(me.json).toMatchObject({ identity: 'admin:u1', viaDevice: true, badgeEligible: true });
        const services = await reopened.request(base, '/api/aihankapps/hub/services');
        expect(services.status).toBe(200); // 原有管理 API 認裝置身分
        const alerts = await reopened.request(base, '/api/aihankapps/hub/alerts');
        expect(alerts.status).toBe(200);
        const badge = await reopened.request(base, '/api/aihankapps/hub/app/badge-count');
        expect(badge.status).toBe(200);
        expect(Number.isFinite(badge.json.count)).toBe(true);
        expect(badge.json.identity).toBe('admin:u1');
        expect(badge.json.generation).toMatch(/^[0-9a-f]{32}$/);
        expect(me.json.generation).toBe(badge.json.generation);
        const devices = await reopened.request(base, '/api/aihankapps/hub/app/devices');
        expect(devices.json.devices).toHaveLength(1);
        expect(devices.json.devices[0].current).toBe(true);

        // 推播註冊綁裝置，登出同步撤銷裝置+註冊+角標指示
        const reg = await reopened.request(base, '/api/aihankapps/hub/app/push-registrations',
            { method: 'POST', body: { platform: 'android', endpoint: 'fcm-u1' } });
        expect(reg.json).toMatchObject({ success: true, deviceBound: true });
        expect(pool.push).toHaveLength(1);
        const logout = await reopened.request(base, '/api/aihankapps/hub/passcode/logout', { method: 'POST', body: {} });
        expect(logout.status).toBe(200);
        expect(pool.push).toHaveLength(0);
        expect(pool.devices.every(d => d.revoked_at)).toBe(true);
        const page3 = await reopened.request(base, '/AiHankApps/hub/', { headers: { Accept: 'text/html' } });
        expect(page3.status).toBe(302);
        expect(page3.headers.get('location')).toContain('/login');
        const badge2 = await reopened.request(base, '/api/aihankapps/hub/app/badge-count');
        expect(badge2.status).toBe(401);
        expect(badge2.json.badgeClear).toBe(true);
        expect((await reopened.request(base, '/api/aihankapps/hub/services')).status).toBe(401);
    });

    test('通行碼 commander 記住裝置→重開讀 tasks/services，禁止路徑同通行碼邊界', async () => {
        const jar = new CookieJar();
        const login = await jar.request(base, '/api/aihankapps/hub/passcode/login',
            { method: 'POST', body: { passcode: mailbox.passcode(TEST_SECRET, 'commander') } });
        expect(login.status).toBe(200);
        expect(login.json.identity).toBe('commander');
        const remember = await jar.request(base, '/api/aihankapps/hub/app/devices',
            { method: 'POST', body: { label: '平板' } });
        expect(remember.status).toBe(200);

        const reopened = jar.reopened(); // 通行碼 session 過期，只剩裝置
        expect((await reopened.request(base, '/AiHankApps/hub/', { headers: { Accept: 'text/html' } })).status).toBe(200);
        const me = await reopened.request(base, '/api/aihankapps/hub/app/me');
        expect(me.json).toMatchObject({ identity: 'commander', viaDevice: true });
        expect((await reopened.request(base, '/api/aihankapps/hub/tasks')).status).toBe(200);
        expect((await reopened.request(base, '/api/aihankapps/hub/services')).status).toBe(200);
        expect((await reopened.request(base, '/api/aihankapps/hub/app/badge-count')).status).toBe(200);
        // Hank 本人寫入（acks）裝置身分同通行碼 session 被擋，不因自動登入放寬
        const ack = await reopened.request(base, '/api/aihankapps/hub/acks',
            { method: 'POST', body: { ref: 'x' } });
        expect(ack.status).toBe(403);
        // 裝置身分不能再記住新裝置
        expect((await reopened.request(base, '/api/aihankapps/hub/app/devices',
            { method: 'POST', body: {} })).status).toBe(403);
        // 登出全部後重開進不去
        const all = await reopened.request(base, '/api/aihankapps/hub/app/devices/revoke-all',
            { method: 'POST', body: {} });
        expect(all.json.badgeClear).toBe(true);
        expect((await reopened.request(base, '/api/aihankapps/hub/app/me')).status).toBe(401);
    });

    test('換帳號與權限變化：舊裝置同步撤銷，逐帳戶隔離', async () => {
        const jar = new CookieJar();
        await jar.request(base, '/api/aihankapps/hub/app/devices',
            { method: 'POST', headers: { 'x-test-user': 'u1' }, body: { label: 'u1手機' } });
        // 同瀏覽器換成另一個管理者帳號 u2：u1 裝置被撤銷，u2 清單看不到 u1 裝置
        const listU2 = await jar.request(base, '/api/aihankapps/hub/app/devices',
            { headers: { 'x-test-user': 'u2' } });
        expect(listU2.json.identity).toBe('admin:u2');
        expect(listU2.json.devices).toHaveLength(0);
        expect(jar.reopened().headerFor('/api/aihankapps/hub/app/me')).not.toContain('aihankapps_hub_device=');
        expect((await jar.reopened().request(base, '/api/aihankapps/hub/app/me')).status).toBe(401);

        // 權限變化：管理者裝置遇到非管理者帳號 session，裝置撤銷、頁面 403
        const jar2 = new CookieJar();
        await jar2.request(base, '/api/aihankapps/hub/app/devices',
            { method: 'POST', headers: { 'x-test-user': 'u1' }, body: { label: 'u1平板' } });
        const memberPage = await jar2.request(base, '/AiHankApps/hub/',
            { headers: { 'x-test-user': 'member', Accept: 'text/html' } });
        expect(memberPage.status).toBe(403);
        expect((await jar2.reopened().request(base, '/api/aihankapps/hub/app/me')).status).toBe(401);
        expect((await jar2.reopened().request(base, '/api/aihankapps/hub/app/badge-count')).status).toBe(401);
    });

    test('Dot三項1：管理者降權後裝置不放行；帳戶查不到不放行不誤殺；登出寫入失敗不報成功', async () => {
        const jar = new CookieJar();
        await jar.request(base, '/api/aihankapps/hub/app/devices',
            { method: 'POST', headers: { 'x-test-user': 'u1' }, body: { label: '降權測試' } });
        const reopened = jar.reopened();
        expect((await reopened.request(base, '/api/aihankapps/hub/app/me')).status).toBe(200);
        // 帳戶資料庫失敗（無法確認）：不放行，但裝置不撤銷、cookie 不清，恢復後可用
        pool.authDown = true;
        expect((await reopened.request(base, '/api/aihankapps/hub/app/me')).status).toBe(401);
        expect((await reopened.request(base, '/api/aihankapps/hub/app/badge-count')).status).toBe(401);
        expect(reopened.headerFor('/api/aihankapps/hub/app/me')).toContain('aihankapps_hub_device=');
        pool.authDown = false;
        expect((await reopened.request(base, '/api/aihankapps/hub/app/me')).status).toBe(200);
        // 登出撤銷寫入失敗：503 不報成功，裝置仍有效（保留一份 cookie 副本證明）
        const copy = reopened.reopened();
        pool.failRevoke = true;
        const failed = await reopened.request(base, '/api/aihankapps/hub/passcode/logout', { method: 'POST', body: {} });
        expect(failed.status).toBe(503);
        expect(failed.json.success).toBe(false);
        const copy2 = copy.reopened();
        const failed2 = await copy.request(base, '/api/aihankapps/hub/app/logout', { method: 'POST', body: {} });
        expect(failed2.status).toBe(503);
        expect(failed2.json.success).toBe(false);
        pool.failRevoke = false;
        expect((await copy2.reopened().request(base, '/api/aihankapps/hub/app/me')).status).toBe(200);
        // 伺服器帳戶降權（is_admin 變 false）：裝置同步撤銷，前後台都擋
        pool.admins.delete('u1');
        try {
            expect((await copy2.reopened().request(base, '/api/aihankapps/hub/app/me')).status).toBe(401);
            expect((await copy2.reopened().request(base, '/api/aihankapps/hub/app/badge-count')).status).toBe(401);
            expect((await copy2.reopened().request(base, '/AiHankApps/hub/', { headers: { Accept: 'text/html' } })).status).toBe(302);
        } finally { pool.admins.add('u1'); }
        // 已撤銷裝置降權恢復後也不復活，須重新登入記住
        expect((await copy2.reopened().request(base, '/api/aihankapps/hub/app/me')).status).toBe(401);
    });

    test('Dot剩兩項1：通行碼登出推播解除失敗不半套，同請求重試兩者皆完成', async () => {
        const jar = new CookieJar();
        await jar.request(base, '/api/aihankapps/hub/app/devices',
            { method: 'POST', headers: { 'x-test-user': 'u1' }, body: { label: '交易測試' } });
        const reopened = jar.reopened();
        await reopened.request(base, '/api/aihankapps/hub/app/push-registrations',
            { method: 'POST', body: { platform: 'android', endpoint: 'fcm-tx-u1' } });
        const pushBefore = pool.push.length;
        expect(pushBefore).toBeGreaterThan(0);
        pool.failPushDelete = true;
        const failed = await reopened.request(base, '/api/aihankapps/hub/passcode/logout', { method: 'POST', body: {} });
        expect(failed.status).toBe(503);
        expect(failed.json.success).toBe(false);
        expect(pool.push).toHaveLength(pushBefore); // rollback：推播未刪、裝置未撤銷
        expect(reopened.headerFor('/api/aihankapps/hub/app/me')).toContain('aihankapps_hub_device=');
        expect((await reopened.request(base, '/api/aihankapps/hub/app/me')).status).toBe(200); // 裝置仍有效，不假成功
        pool.failPushDelete = false;
        const retry = await reopened.request(base, '/api/aihankapps/hub/passcode/logout', { method: 'POST', body: {} });
        expect(retry.status).toBe(200);
        expect(pool.push).toHaveLength(pushBefore - 1);
        expect((await reopened.request(base, '/api/aihankapps/hub/app/me')).status).toBe(401);
    });

    test('Dot三項2：登入世代登出後重登不同，舊世代不沿用', async () => {
        const jar = new CookieJar();
        await jar.request(base, '/api/aihankapps/hub/passcode/login',
            { method: 'POST', body: { passcode: mailbox.passcode(TEST_SECRET, 'commander') } });
        const me1 = await jar.request(base, '/api/aihankapps/hub/app/me');
        expect(me1.json.generation).toMatch(/^[0-9a-f]{32}$/);
        await jar.request(base, '/api/aihankapps/hub/passcode/logout', { method: 'POST', body: {} });
        expect((await jar.request(base, '/api/aihankapps/hub/app/me')).status).toBe(401);
        await jar.request(base, '/api/aihankapps/hub/passcode/login',
            { method: 'POST', body: { passcode: mailbox.passcode(TEST_SECRET, 'commander') } });
        const me2 = await jar.request(base, '/api/aihankapps/hub/app/me');
        expect(me2.json.generation).toMatch(/^[0-9a-f]{32}$/);
        expect(me2.json.generation).not.toBe(me1.json.generation);
        const badge = await jar.request(base, '/api/aihankapps/hub/app/badge-count');
        expect(badge.json.generation).toBe(me2.json.generation);
    });
});
