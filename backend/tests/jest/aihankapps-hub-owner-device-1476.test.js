'use strict';
/* 看板卡 1476：自動登入認本人。假帳號 u1=本人名單內、u2=其他管理者；
   名單只經 createRouters 選項注入（伺服器設定），不寫真實名單。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const hub = require('../../aihankapps-hub');
const mailbox = require('../../aihankapps-hub-mailbox');
const cards = require('../../aihankapps-hub-smart-cards');
const SECRET_MARK = '本人專屬標記1476';
function hourlyFixture() {
    const card = { cardId: 'r1476', type: 'task', keyword: SECRET_MARK,
        entity: { kind: 'board-task', sourceId: 1476, verified: true },
        snapshot: { at: '2026-12-31T16:00:00+08:00', version: 'v1' },
        owner: 'muse-6', reviewer: 'muse-36', doneThisHour: 'x',
        judgement: { reason: 'y' }, remaining: 'z', nextStep: 'w',
        needsHankDecision: false, evidence: [{ kind: 'attachment', id: 1, version: 'v1', sha256: 'aa' }],
        permission: { scope: 'hank-only', state: 'ok' }, payload: { status: 'coding' } };
    const report = cards.buildReport({ reportId: 'hourly-1476',
        generatedAt: '2026-12-31T16:00:00+08:00', authorSeat: 'muse-11',
        body: SECRET_MARK + '。',
        matters: [{ matterId: 'm0', keyword: SECRET_MARK, bodyText: SECRET_MARK, card }] });
    return { holder: 'muse-11', body: report.body, updated_at: NOW,
        report_id: 'hourly-1476', smart_cards: report, smart_cards_sha: cards.stampOf(report) };
}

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
        if (/aihankapps_finance_/.test(sql)) return { rows: [] };
        if (/FROM aihankapps_hub_commander_seat/.test(sql)) return { rows: [{ id: 1, holder: 'muse-11' }] };
        if (/FROM aihankapps_hub_commander_hourly/.test(sql)) return { rows: [pool.hourly] };
        if (/FROM aihankapps_hub_tasks/.test(sql)) return { rows: [{ id: 1476, status: 'coding' }] };
        if (/FROM aihankapps_hub_task_attachments/.test(sql)) return { rows: [{ id: 1, task_id: 1476, mime: 'image/png', sha256: 'aa' }] };
        if (/FROM aihankapps_hub_notes/.test(sql)) return { rows: [] };
        if (/FROM aihankapps_hub_decisions/.test(sql)) return { rows: [] };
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


describe('看板卡 1476 自動登入認本人（真 server + cookie jar）', () => {
    let server, base, pool;
    beforeAll(async () => {
        pool = fakePool(); pool.hourly = hourlyFixture();
        const authMiddleware = (req, res, next) => {
            const who = req.get('x-test-user');
            if (!['u1', 'u2', 'member'].includes(who)) return res.status(401).json({ success: false });
            req.user = { userId: who }; next();
        };
        const adminMiddleware = (req, res, next) => setImmediate(() =>
            (pool.admins.has(req.user.userId) ? next() : res.status(403).json({ success: false })));
        const routers = hub.createRouters({ authMiddleware, adminMiddleware,
            getPool: () => pool, getAuthPool: () => pool, isReady: () => true,
            getDeviceStats: () => ({ devices: 0, entities: 0, boundEntities: 0 }),
            now: () => NOW, wait: async () => {}, portfolioDir: portfolioFixture(),
            mailboxSecret: TEST_SECRET, strayMapSigningSecret: TEST_SECRET,
            ownerUserIds: 'u1', hubOwnerUserIds: 'u1' });
        const app = express();
        app.use('/AiHankApps/hub', hub.privateHeaders, (req, res) => routers.page(req, res, e => {
            if (!res.headersSent) res.status(e ? 503 : 404).json({ success: false }); }));
        app.use('/api/aihankapps/hub', routers.api);
        await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
        base = 'http://127.0.0.1:' + server.address().port;
    });
    afterAll(async () => { await new Promise(r => server.close(r)); });
    async function deviceJar(user) {
        const jar = new CookieJar();
        const r = await jar.request(base, '/api/aihankapps/hub/app/devices',
            { method: 'POST', headers: { 'x-test-user': user }, body: { label: 't' } });
        expect(r.status).toBe(200);
        return jar.reopened(); // 正式登入過期，只剩裝置
    }
    const finance = jar => jar.request(base, '/api/aihankapps/hub/finance');
    const hourly = jar => jar.request(base, '/api/aihankapps/hub/commander/hourly');

    test('1 本人裝置：收支總覽與本人智慧卡看得到', async () => {
        const jar = await deviceJar('u1');
        expect((await finance(jar)).status).toBe(200);
        const h = await hourly(jar);
        expect(h.status).toBe(200);
        expect(h.text).toContain(SECRET_MARK);
    });
    test('2 其他管理者裝置與通行碼裝置：照擋', async () => {
        const jar2 = await deviceJar('u2');
        expect((await finance(jar2)).status).toBe(403);
        const h2 = await hourly(jar2);
        expect(h2.text).not.toContain(SECRET_MARK);
        const jar = new CookieJar();
        await jar.request(base, '/api/aihankapps/hub/passcode/login',
            { method: 'POST', body: { passcode: mailbox.passcode(TEST_SECRET, 'commander') } });
        await jar.request(base, '/api/aihankapps/hub/app/devices', { method: 'POST', body: { label: 't' } });
        const reopened = jar.reopened();
        expect((await finance(reopened)).status).toBe(403);
        const h = await hourly(reopened);
        expect(h.text).not.toContain(SECRET_MARK);
    });
    test('3 撤銷、降權、換通行碼：立刻擋', async () => {
        const jar = await deviceJar('u1');
        expect((await finance(jar)).status).toBe(200);
        await jar.request(base, '/api/aihankapps/hub/app/devices/revoke-all', { method: 'POST', body: {} });
        expect((await finance(jar)).status).not.toBe(200);
        expect((await hourly(jar)).text).not.toContain(SECRET_MARK);

        const jarD = await deviceJar('u1');
        pool.admins.delete('u1');
        try {
            expect((await finance(jarD)).status).not.toBe(200);
            expect((await hourly(jarD)).text).not.toContain(SECRET_MARK);
        } finally { pool.admins.add('u1'); }

        const jarE = await deviceJar('u1');
        expect((await finance(jarE)).status).toBe(200);
        process.env.AIHANKAPPS_HUB_MAILBOX_VERSION = '2';
        try {
            expect((await finance(jarE)).status).not.toBe(200);
            expect((await hourly(jarE)).text).not.toContain(SECRET_MARK);
        } finally { delete process.env.AIHANKAPPS_HUB_MAILBOX_VERSION; }
    });
});
