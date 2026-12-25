/* global describe, test, expect, jest */
'use strict';
/**
 * 中樞通行碼讀聊聊代問 (GET /api/aihankapps/hub/relay, aihankapps-hub-relay.js): who may read, what the pending part says
 * when the count is current, stale or was never observed, what a room does and does not carry, the limit, and that the
 * read writes nothing and leaves one log line. Everything here is synthetic: the secret is a fake, and every item,
 * question, reply, name and number was made up for the test.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const request = require('./helpers/local-supertest');
const relay = require('../../aihankapps-hub-relay');
const mailbox = require('../../aihankapps-hub-mailbox');
const hub = require('../../aihankapps-hub');
const ops = require('../../aihankapps-ops');

const backendDir = path.resolve(__dirname, '../..');
const pageDir = path.join(backendDir, 'aihankapps-hub');
const SECRET = 'fake-only-jwt-secret-for-relay-read-in-tests';
const API = '/api/aihankapps/hub/relay';
const MIN = 60000, HOUR = 3600000, DAY = 86400000;
const NOW = Date.UTC(2026, 11, 15, 7, 0);                 // 2026-12-15 15:00 in Taipei
const bearer = id => ({ Authorization: 'Bearer ' + mailbox.passcode(SECRET, id, '1') });

// What the ops collector stores for the pending count (aihankapps_ops_meta, key chatPending).
const pendingRow = (extra = {}) => ({ observedAt: NOW - 10 * MIN, pendingCount: 3, needApproval: 2, approvedWaitingSend: 1, fetchedAt: NOW - 9 * MIN, ...extra });
// One relay room as the collector imports it (tools/aihankapps-hub/backends.js wishlistRelayBody); by default a buyer's
// question that waits for approval. Every excluded field holds a value a test can look for in the answer.
const fact = (extra = {}) => ({ v: 1, state: 'WAITING_ROUTE', createdAt: NOW - 3 * HOUR, updatedAt: NOW - 40 * MIN, item: '假商品 積木一盒',
    url: 'https://www.facebook.com/groups/424242/posts/777777', page: 'wishlist', buyer: { ref: 'feedfacefe', name: '假買家甲', login: '***000', qa: false },
    unread: 0, rounds: [], held: [], fallbackFrom: null, review: false, cancelAt: null,
    events: [['ask', NOW - 42 * MIN, '請問台北可以面交嗎'], ['consent', NOW - 41 * MIN, '']], trimmed: 0, ...extra });
const row = (ref, value, extra = {}) => ({ app_id: 'weesh', key: 'wlRelay' + ref, value, source: 'wishlist-relay', observed_at: new Date(NOW - 20 * MIN), ...extra });
const metaRow = (extra = {}) => ({ app_id: 'weesh', key: 'wlRelayMeta', source: 'wishlist-relay', observed_at: new Date(NOW - 20 * MIN),
    value: { v: 1, asOf: NOW - 21 * MIN, rooms: 1, shown: 1, dropped: 0, totals: { rooms: 1 }, notes: [], decisionsAt: NOW - 30 * MIN, ...extra } });
const ref = n => n.toString(16).padStart(10, '0');

// A stand-in pg pool that knows exactly the statements the module may send, inside a transaction, and nothing else.
function fakePool({ pending, facts = [], tables = { ops: true, facts: true }, fail = null } = {}) {
    const pool = { statements: [], direct: [], connected: 0, released: 0 };
    const answer = (sql, values = []) => {
        if (fail && fail.test(sql)) throw Object.assign(new Error('synthetic failure that quotes 不可外流的文字'), { code: '57014' });
        if (['BEGIN READ ONLY', 'COMMIT', 'ROLLBACK'].includes(sql) || sql.startsWith('SET LOCAL statement_timeout = ')) return { rows: [] };
        if (sql === 'SELECT to_regclass($1) AS t') {
            const present = values[0] === 'public.aihankapps_ops_meta' ? tables.ops : values[0] === 'public.aihankapps_hub_facts' ? tables.facts : false;
            return { rows: [{ t: present ? values[0].slice('public.'.length) : null }] };
        }
        if (sql === 'SELECT value FROM aihankapps_ops_meta WHERE key = $1') {
            if (!tables.ops) throw new Error('relation "aihankapps_ops_meta" does not exist');
            return { rows: values[0] === 'chatPending' && pending !== undefined ? [{ value: pending }] : [] };
        }
        if (sql === 'SELECT key, value, observed_at FROM aihankapps_hub_facts WHERE source = $1 AND app_id = $2') {
            if (!tables.facts) throw new Error('relation "aihankapps_hub_facts" does not exist');
            return { rows: facts.filter(f => f.source === values[0] && f.app_id === values[1]).map(f => ({ key: f.key, value: structuredClone(f.value), observed_at: f.observed_at })) };
        }
        throw new Error('unexpected SQL: ' + sql);
    };
    pool.connect = async () => {
        pool.connected += 1;
        return { query: async (sql, values) => { pool.statements.push(sql); return answer(sql, values); }, release: () => { pool.released += 1; } };
    };
    pool.query = async sql => { pool.direct.push(sql); throw new Error('outside the read-only transaction: ' + sql); };
    return pool;
}

async function setup(options = {}) {
    const pool = options.pool || fakePool({ pending: pendingRow(), facts: [row(ref(1), fact()), metaRow()], ...options.data });
    const state = { now: options.now || NOW, ready: options.ready !== false };
    const log = { log: jest.fn(), error: jest.fn() };
    const app = express(), router = express.Router();
    relay.mount(router, { getPool: () => (options.noPool ? null : pool), readOnly: hub.readOnly, secret: 'secret' in options ? options.secret : SECRET, version: '1',
        disabled: options.disabled || new Set(), isAdmin: async req => req.get('x-test-admin') === '1', isReady: () => state.ready, now: () => state.now, log });
    app.use('/api/aihankapps/hub', router);
    return { client: await request(app), pool, log, state };
}
const read = async (options, query = '') => (await (await setup(options)).client.get(API + query).set(bearer('dot')).expect(200)).body;

describe('hub relay read: who may read', () => {
    test('every hub agent passcode reads the pending count and the rooms', async () => {
        const { client } = await setup();
        for (const id of ['dot', 'muse-1', 'muse-30', 'commander', 'console', 'duet-ro']) {
            const res = await client.get(API).set(bearer(id)).expect(200);
            expect(res.body).toMatchObject({ success: true, as: id, generatedAt: NOW, generatedAtTaipei: '2026-12-15 15:00 (Asia/Taipei)' });
            expect(res.body.pending).toMatchObject({ pendingCount: 3, hasPending: true, stale: false });
            expect(res.body.rooms).toHaveLength(1);
            expect(res.body.rooms[0]).toMatchObject({ ref: ref(1), item: '假商品 積木一盒', status: 'approval', statusLabel: '等待核准' });
        }
    });

    test('no credential, a wrong, partial, outdated or disabled passcode: 401, and the database is not asked', async () => {
        const { client, pool, log } = await setup({ disabled: new Set(['muse-2']) });
        const good = mailbox.passcode(SECRET, 'dot', '1');
        const refused = [
            {},
            { Authorization: 'Bearer wrong-passcode' },
            { Authorization: 'Bearer ' + good.slice(0, -1) },
            { Authorization: 'Bearer ' + good + 'x' },
            { Authorization: good },
            { Authorization: 'Basic ' + good },
            { Authorization: 'Bearer ' + mailbox.passcode(SECRET, 'dot', '2') },
            { Authorization: 'Bearer ' + mailbox.passcode('another-fake-secret-of-the-same-length-000000', 'dot', '1') },
            bearer('muse-2'),
            { 'x-test-admin': '0' },
        ];
        for (const headers of refused) {
            const res = await client.get(API).set(headers).expect(401);
            expect(res.body).toEqual({ success: false, error: 'RELAY_UNAUTHORIZED' });
        }
        await client.post(API).send({}).expect(401);
        await client.get(API + '/anything').expect(401);
        expect(pool.connected).toBe(0);
        expect(log.log).not.toHaveBeenCalled();
    });

    test('the administrator session reads the same answer', async () => {
        const { client } = await setup();
        const res = await client.get(API).set('x-test-admin', '1').expect(200);
        expect(res.body.as).toBe('admin');
        expect(res.body.rooms).toHaveLength(1);
    });

    test('without a usable server secret no passcode is accepted; the administrator still reads', async () => {
        const { client } = await setup({ secret: 'too-short' });
        await client.get(API).set(bearer('dot')).expect(401);
        await client.get(API).set({ Authorization: 'Bearer ' + mailbox.passcode('too-short', 'dot', '1') }).expect(401);
        await client.get(API).set('x-test-admin', '1').expect(200);
    });

    test('while the server is starting a valid passcode gets 503, an invalid one still 401', async () => {
        const { client, pool } = await setup({ ready: false });
        expect((await client.get(API).set(bearer('dot')).expect(503)).body).toEqual({ success: false, error: 'RELAY_UNAVAILABLE' });
        await client.get(API).expect(401);
        expect(pool.connected).toBe(0);
    });
});

describe('hub relay read: inside the live hub router', () => {
    function live(pool = fakePool({ pending: pendingRow(), facts: [row(ref(1), fact()), metaRow()] })) {
        const app = express();
        const authMiddleware = (req, res, next) => (req.get('x-test-admin') || req.get('x-test-member') ? next() : res.status(401).json({ success: false, error: 'Not authenticated' }));
        const adminMiddleware = (req, res, next) => (req.get('x-test-admin') ? next() : res.status(403).json({ success: false, error: 'Admin access required' }));
        const routers = hub.createRouters({ authMiddleware, adminMiddleware, getPool: () => pool, getAuthPool: () => pool, isReady: () => true, mailboxSecret: SECRET, now: () => NOW });
        app.use('/api/aihankapps/hub', routers.api);
        app.use('/AiHankApps/hub', routers.page);
        return { app, pool };
    }

    test('a passcode is admitted before the same-origin gate and the administrator-only router; the answer is private', async () => {
        const { app } = live();
        const client = await request(app);
        // As wired in the server the record of a read goes to the server log.
        const logged = jest.spyOn(console, 'log').mockImplementation(() => {});
        try {
            const res = await client.get(API).set(bearer('muse-3')).expect(200);
            expect(res.body).toMatchObject({ success: true, as: 'muse-3' });
            expect(res.body.rooms[0].ref).toBe(ref(1));
            expect(res.headers['cache-control']).toContain('no-store');
            expect(res.headers['cache-control']).toContain('private');
            // The passcode is the credential, so where the request says it comes from does not matter.
            await client.get(API).set({ ...bearer('dot'), Origin: 'https://example.invalid' }).expect(200);
            await client.head(API).set(bearer('dot')).expect(200);
            expect(logged.mock.calls).toEqual([['[AiHankAppsHub] relay read: muse-3 GET 200 2026-12-15T07:00:00.000Z'], ['[AiHankAppsHub] relay read: dot GET 200 2026-12-15T07:00:00.000Z'],
                ['[AiHankAppsHub] relay read: dot HEAD 200 2026-12-15T07:00:00.000Z']]);
        } finally {
            logged.mockRestore();
        }
    });

    test('what revokes a passcode for the mailbox revokes it here: a disabled identity, and a new passcode version', async () => {
        const { app } = live();
        const client = await request(app);
        const logged = jest.spyOn(console, 'log').mockImplementation(() => {});
        const names = ['AIHANKAPPS_HUB_MAILBOX_DISABLED', 'AIHANKAPPS_HUB_MAILBOX_VERSION'];
        const before = names.map(name => process.env[name]);
        try {
            names.forEach(name => { delete process.env[name]; });
            await client.get(API).set(bearer('dot')).expect(200);
            process.env.AIHANKAPPS_HUB_MAILBOX_DISABLED = 'muse-2, dot';
            expect((await client.get(API).set(bearer('dot')).expect(401)).body).toEqual({ success: false, error: 'RELAY_UNAUTHORIZED' });
            await client.get(API).set(bearer('muse-2')).expect(401);
            await client.get(API).set(bearer('muse-3')).expect(200);
            delete process.env.AIHANKAPPS_HUB_MAILBOX_DISABLED;
            process.env.AIHANKAPPS_HUB_MAILBOX_VERSION = '2';
            await client.get(API).set(bearer('muse-3')).expect(401);                         // derived for version 1
            await client.get(API).set({ Authorization: 'Bearer ' + mailbox.passcode(SECRET, 'muse-3', '2') }).expect(200);
        } finally {
            names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; });
            logged.mockRestore();
        }
    });

    test('the administrator session counts from the hub itself only; a member and a stranger get 401', async () => {
        const { app } = live();
        const client = await request(app);
        expect((await client.get(API).set('x-test-admin', '1').expect(200)).body.as).toBe('admin');
        await client.get(API).set({ 'x-test-admin': '1', Origin: 'https://eclawbot.com' }).expect(200);
        await client.get(API).set({ 'x-test-admin': '1', Origin: 'https://example.invalid' }).expect(401);
        await client.get(API).set('x-test-member', '1').expect(401);
        await client.get(API).expect(401);
    });

    test('the passcode opens nothing else: the administrator-only answers still refuse it', async () => {
        const { app, pool } = live();
        const client = await request(app);
        for (const other of ['/data', '/services', '/accounts', '/alerts', '/qa/timehut', '/relay-other', '/']) {
            await client.get('/api/aihankapps/hub' + other).set(bearer('dot')).expect(401);
        }
        // Nor the page: a script gets the status, a browser is sent to the passcode login page (board #121).
        await client.get('/AiHankApps/hub/hub-relay.js').set(bearer('dot')).expect(401);
        const navigation = await client.get('/AiHankApps/hub/').set({ ...bearer('dot'), Accept: 'text/html' }).redirects(0).expect(302);
        expect(navigation.headers.location).toBe('/AiHankApps/hub/login');
        expect(navigation.text).not.toContain('hub-app.js');
        expect(pool.connected).toBe(0);
    });

    test('the relay answer is mounted before the same-origin gate, and listed for bots in /api/help', () => {
        const source = fs.readFileSync(path.join(backendDir, 'aihankapps-hub.js'), 'utf8');
        expect(source.indexOf('hubRelay.mount(api')).toBeGreaterThan(source.indexOf('hubTasks.mount(api'));
        expect(source.indexOf('hubRelay.mount(api')).toBeLessThan(source.indexOf('api.use(sameOriginApi)'));
        // Booleans, so a failure does not print the whole server file.
        const index = fs.readFileSync(path.join(backendDir, 'index.js'), 'utf8');
        expect(index.includes('curl -s "${apiBase}/api/aihankapps/hub/relay" -H "Authorization: Bearer $HUB_PASSCODE"')).toBe(true);
        expect(/aihankapps_hub: \[[^\]]*'wishlist relay', '聊聊代問'/.test(index)).toBe(true);
    });
});

describe('hub relay read: the pending count', () => {
    test('a current observation: the numbers the ops API stores, stale false, hasPending true', async () => {
        // The stored row is built by the ops collector's own parser, so this is the shape /ops/latest answers as chatPending.
        const stored = { ...ops.chatPendingPoint({ status: 'ok', observedAt: new Date(NOW - 10 * MIN).toISOString(), pendingCount: 3, needApproval: 2, approvedWaitingSend: 1 }).summary, fetchedAt: NOW - 9 * MIN };
        const body = await read({ data: { pending: stored } });
        expect(body.pending).toEqual({ pendingCount: 3, needApproval: 2, approvedWaitingSend: 1, observedAt: NOW - 10 * MIN, observedAtTaipei: '2026-12-15 14:50 (Asia/Taipei)',
            fetchedAt: NOW - 9 * MIN, stale: false, hasPending: true });
    });

    test('a current observation that counted nothing is the only way to hasPending false', async () => {
        const body = await read({ data: { pending: pendingRow({ pendingCount: 0, needApproval: 0, approvedWaitingSend: 0 }) } });
        expect(body.pending).toMatchObject({ pendingCount: 0, stale: false, hasPending: false });
        // Any of the three counts above zero means there is something waiting.
        expect(relay.pendingOf(pendingRow({ pendingCount: 0, needApproval: 1, approvedWaitingSend: 0 }), NOW).hasPending).toBe(true);
        expect(relay.pendingOf(pendingRow({ pendingCount: 0, needApproval: null, approvedWaitingSend: null }), NOW).hasPending).toBe(false);
    });

    test('observed more than 2.5 hours ago: stale, hasPending null, the last count still given', async () => {
        const old = NOW - relay.STALE_MS - 1;
        for (const counts of [{ pendingCount: 4, needApproval: 4, approvedWaitingSend: 0 }, { pendingCount: 0, needApproval: 0, approvedWaitingSend: 0 }]) {
            const body = await read({ data: { pending: pendingRow({ observedAt: old, fetchedAt: old + MIN, ...counts }) } });
            expect(body.pending).toMatchObject({ ...counts, observedAt: old, stale: true });
            expect(body.pending.hasPending).toBeNull();
        }
        // Exactly 2.5 hours is still current; one millisecond more is not.
        expect(relay.STALE_MS).toBe(2.5 * HOUR);
        expect(relay.pendingOf(pendingRow({ observedAt: NOW - relay.STALE_MS }), NOW)).toMatchObject({ stale: false, hasPending: true });
        expect(relay.pendingOf(pendingRow({ observedAt: NOW - relay.STALE_MS - 1 }), NOW)).toMatchObject({ stale: true, hasPending: null });
    });

    test('never observed: every field null, and hasPending is null, never false or 0', async () => {
        const none = { pendingCount: null, needApproval: null, approvedWaitingSend: null, observedAt: null, observedAtTaipei: null, fetchedAt: null, stale: null, hasPending: null };
        const cases = [
            { pending: undefined },                                              // no row yet
            { pending: null },
            { pending: undefined, tables: { ops: false, facts: true } },         // the ops table does not exist yet
            { pending: { fetchedAt: NOW } },                                     // a row without an observation
            { pending: pendingRow({ observedAt: null }) },
            { pending: pendingRow({ pendingCount: null }) },
            { pending: pendingRow({ pendingCount: '3' }) },
            { pending: pendingRow({ pendingCount: -1 }) },
            { pending: [3] },
            { pending: 'ok' },
        ];
        for (const data of cases) {
            const body = await read({ data });
            expect(body.pending).toEqual(none);
            expect(body.pending.hasPending).not.toBe(false);
            expect(body.pending.pendingCount).not.toBe(0);
        }
    });

    test('an observation dated later than this server\'s clock is not taken as current', () => {
        expect(relay.pendingOf(pendingRow({ observedAt: NOW + relay.CLOCK_SKEW_MS }), NOW)).toMatchObject({ stale: false, hasPending: true });
        expect(relay.pendingOf(pendingRow({ observedAt: NOW + relay.CLOCK_SKEW_MS + 1, pendingCount: 0, needApproval: 0, approvedWaitingSend: 0 }), NOW)).toMatchObject({ stale: true, hasPending: null });
    });
});

describe('hub relay read: what a room carries', () => {
    const lifecycle = () => fact({ state: 'DELIVERED', createdAt: NOW - 3 * DAY, updatedAt: NOW - 2 * HOUR, unread: 1,
        rounds: [{ n: 1, asked: 1, preparedAt: NOW - 3 * DAY + 2 * HOUR, sentAt: NOW - 3 * DAY + 3 * HOUR, issue: null }],
        events: [['ask', NOW - 3 * DAY, '請問還有貨嗎'], ['revise', NOW - 3 * DAY + 10 * MIN, '請問還有貨嗎，可以面交嗎'], ['consent', NOW - 3 * DAY + 11 * MIN, ''], ['reply', NOW - 2 * HOUR, '還有，可以面交']],
        d: { status: 'REPLIED', by: 'hank', approvedAt: NOW - 3 * DAY + HOUR, note: '核准備註文字', why: '略過原因文字',
            sends: [{ at: NOW - 3 * DAY + 3 * HOUR, page: 'wishlist', comment: '我方留言原文' }], fallbacks: 1 } });

    test('the room\'s code, the item, the status, every step\'s time, the questions and the replies', async () => {
        const body = await read({ data: { pending: pendingRow(), facts: [row(ref(7), lifecycle()), metaRow()] } });
        expect(body.rooms).toEqual([{
            ref: ref(7), item: '假商品 積木一盒', platform: 'facebook', status: 'replied', statusLabel: '賣家已回覆', attention: false, testBuyer: false, issue: null,
            waitingSince: null, waitingMinutes: null, unreadReplies: 1,
            times: { openedAt: NOW - 3 * DAY, askedAt: NOW - 3 * DAY + 10 * MIN, consentAt: NOW - 3 * DAY + 11 * MIN, approvedAt: NOW - 3 * DAY + HOUR, sentAt: NOW - 3 * DAY + 3 * HOUR,
                repliedAt: NOW - 2 * HOUR, cancelledAt: null, ignoredAt: null, updatedAt: NOW - 2 * HOUR },
            questions: [{ at: NOW - 3 * DAY, kind: 'ask', text: '請問還有貨嗎' }, { at: NOW - 3 * DAY + 10 * MIN, kind: 'revise', text: '請問還有貨嗎，可以面交嗎' }],
            replies: [{ at: NOW - 2 * HOUR, text: '還有，可以面交' }],
            trimmed: 0,
        }]);
    });

    test('no account code, name, sign-in address, post link, posted comment or approval note leaves, under any key', async () => {
        const body = await read({ data: { pending: pendingRow(), facts: [row(ref(7), lifecycle()), row(ref(8), fact({ held: [{ code: 'held', at: NOW - HOUR, page: 'wishlist' }], fallbackFrom: 'wishlist' })), metaRow({ notes: ['收集工具的說明文字'] })] } });
        expect(body.rooms).toHaveLength(2);
        const text = JSON.stringify(body);
        for (const hidden of ['feedfacefe', '假買家甲', '***000', '424242', '777777', 'facebook.com', 'http', '我方留言原文', '核准備註文字', '略過原因文字', 'hank', '收集工具的說明文字', 'twopigs', '@']) {
            expect(text).not.toContain(hidden);
        }
        const keys = new Set();
        (function walk(value) {
            if (Array.isArray(value)) return value.forEach(walk);
            if (value && typeof value === 'object') Object.entries(value).forEach(([key, inner]) => { keys.add(key); walk(inner); });
        })(body);
        expect([...keys].sort()).toEqual(['approval', 'approvedAt', 'approvedWaitingSend', 'as', 'askedAt', 'asOf', 'asOfTaipei', 'at', 'attention', 'byStatus', 'cancelled', 'cancelledAt',
            'consentAt', 'decisionsAt', 'drafting', 'dropped', 'fetchedAt', 'generatedAt', 'generatedAtTaipei', 'hasPending', 'ignored', 'ignoredAt', 'issue', 'item', 'kind', 'limit',
            'needApproval', 'observedAt', 'observedAtTaipei', 'opened', 'openedAt', 'other', 'pending', 'pendingCount', 'platform', 'questions', 'ref', 'replied', 'repliedAt', 'replies',
            'returned', 'review', 'rooms', 'roomsMeta', 'sending', 'sentAt', 'stale', 'status', 'statusLabel', 'success', 'testBuyer', 'text', 'times', 'total', 'trimmed', 'unreadReplies',
            'updatedAt', 'waiting', 'waitingMinutes', 'waitingSince'].sort());
        for (const room of body.rooms) {
            expect(Object.keys(room).sort()).toEqual(['attention', 'issue', 'item', 'platform', 'questions', 'ref', 'replies', 'status', 'statusLabel', 'testBuyer', 'times', 'trimmed',
                'unreadReplies', 'waitingMinutes', 'waitingSince']);
        }
    });

    test('phone numbers, email addresses and link tokens inside people\'s own words are masked', async () => {
        const body = await read({ data: { pending: pendingRow(), facts: [row(ref(9), fact({ state: 'DELIVERED', item: '假商品 洽 0911-222-333',
            rounds: [{ n: 1, asked: 1, preparedAt: NOW - HOUR, sentAt: NOW - HOUR, issue: null }],
            events: [['ask', NOW - 2 * HOUR, '可以打 0911222333 或寄 fake.buyer+1@example.com 嗎'], ['reply', NOW - 30 * MIN, '看這裡 https://shopee.tw/product/11/22?token=abcdef 或撥 (02)2345-6789']] })), metaRow()] } });
        const room = body.rooms[0];
        expect(room.item).toBe('假商品 洽 [已遮蔽電話]');
        expect(room.questions[0].text).toBe('可以打 [已遮蔽電話] 或寄 [已遮蔽信箱] 嗎');
        expect(room.replies[0].text).toBe('看這裡 https://shopee.tw/product/11/22?[已遮蔽參數] 或撥 [已遮蔽電話]');
        expect(JSON.stringify(body)).not.toMatch(/0911|222333|example\.com|token=|2345-6789/);
    });

    test('scrub: what is masked and what is left alone', () => {
        const { phone, email, token, query } = relay.MASK;
        const masked = [
            ['手機 0911-222-333', '手機 ' + phone], ['手機0911222333謝謝', '手機' + phone + '謝謝'], ['0911 222 333、0911.222.333', phone + '、' + phone], ['全形０９１１２２２３３３', '全形' + phone],
            ['+886 911 222 333 / 886911222333 / 00886911222333', phone + ' / ' + phone + ' / ' + phone], ['國外 +1 415 555 0100', '國外 ' + phone],
            ['市話 (02)2345-6789 或 02-23456789 或 04 2345 6789 或 037-123456', '市話 ' + phone + ' 或 ' + phone + ' 或 ' + phone + ' 或 ' + phone],
            ['寄 fake.buyer+tag@example.com 也可以', '寄 ' + email + ' 也可以'], ['全形 someone＠example.org', '全形 ' + email],
            ['https://shopee.tw/product/11/22?sp=abc&x=1 還有嗎', 'https://shopee.tw/product/11/22?' + query + ' 還有嗎'],
            ['https://user:secret@example.com/path/a#frag', 'https://example.com/path/a?' + query],
            ['https://example.com/reset/' + 'a1B2c3D4'.repeat(5), 'https://example.com/reset/' + token],
            ['金鑰 sk-' + 'abcd1234'.repeat(2) + ' 與 Bearer ' + 'abcd1234'.repeat(2), '金鑰 ' + token + ' 與 ' + token],
            ['x'.repeat(40) + ' 長字串', token + ' 長字串'],
        ];
        for (const [before, after] of masked) expect(relay.scrub(before)).toBe(after);
        const kept = ['請問台北可以面交嗎', 'ISBN 9789570000000 這本還有嗎', '日期 2026-12-15 下午 3:30 可以嗎，預算 1500 元', '訂單 20261215001234', '型號 RX-78-2，尺寸 02 號，重量 0800 公克',
            '連結https://www.facebook.com/groups/1234567890/posts/9876543210987654/謝謝', '09 號出口見，12/15 15:00', '郵遞區號 10617 門牌 123 號 4 樓', ''];
        for (const same of kept) expect(relay.scrub(same)).toBe(same);
        expect(relay.scrub(undefined)).toBe('');
        expect(relay.scrub(null)).toBe('');
        expect(relay.scrub(42)).toBe('');
    });

    test('every step of a room has its time; a cancelled or ignored room says when', async () => {
        const body = await read({ data: { pending: pendingRow(), facts: [
            row(ref(1), fact({ state: 'CANCELLED', updatedAt: NOW - 5 * MIN, events: [['ask', NOW - 42 * MIN, '問題一'], ['cancel', NOW - 5 * MIN, '']] })),
            row(ref(2), fact({ state: 'CANCEL_REQUESTED', updatedAt: NOW - 6 * MIN, cancelAt: NOW - 6 * MIN })),
            row(ref(3), fact({ updatedAt: NOW - 7 * MIN, d: { status: 'IGNORED', by: 'auto', approvedAt: NOW - 30 * MIN, ignoredAt: NOW - 7 * MIN, why: '略過原因文字' } })),
            row(ref(4), fact({ state: 'INQUIRY', updatedAt: NOW - 8 * MIN, events: [] })),
            row(ref(5), fact({ state: 'TRANSFER_RESERVED', updatedAt: NOW - 9 * MIN, d: { status: 'APPROVED', by: 'auto', approvedAt: NOW - 20 * MIN } })),
            metaRow()] } });
        const by = Object.fromEntries(body.rooms.map(room => [room.ref, room]));
        expect(by[ref(1)]).toMatchObject({ status: 'cancelled', statusLabel: '買家已取消', times: { cancelledAt: NOW - 5 * MIN }, waitingSince: null, waitingMinutes: null });
        expect(by[ref(2)]).toMatchObject({ status: 'cancelled', times: { cancelledAt: NOW - 6 * MIN } });
        // An ignored room was not approved, whatever the tool noted before it was set aside.
        expect(by[ref(3)]).toMatchObject({ status: 'ignored', statusLabel: '不代問', times: { ignoredAt: NOW - 7 * MIN, approvedAt: null } });
        expect(by[ref(4)]).toMatchObject({ status: 'opened', statusLabel: '只開了代問房', questions: [], replies: [], times: { askedAt: null, consentAt: null, sentAt: null, repliedAt: null } });
        expect(by[ref(5)]).toMatchObject({ status: 'sending', statusLabel: '已核准，等送出', waitingSince: NOW - 20 * MIN, waitingMinutes: 20, times: { approvedAt: NOW - 20 * MIN } });
    });

    test('platform, the test-buyer flag, a held or refused comment, and shortened conversations', async () => {
        const body = await read({ data: { pending: pendingRow(), facts: [
            row(ref(1), fact({ url: 'https://tw.carousell.com/p/1', page: 'carousell' })),
            row(ref(2), fact({ url: null, page: 'ruten' })),
            row(ref(3), fact({ url: null, page: 'twopigs' })),
            row(ref(4), fact({ url: null, page: null, buyer: { ref: 'feedfacefe', name: '假買家甲', login: '***000', qa: true } })),
            row(ref(5), fact({ url: 'https://constructor/x', page: 'constructor', d: { status: 'PENDING_APPROVAL', test: true } })),
            row(ref(6), fact({ buyer: { ref: 'feedfacefe', name: 'QA 驗收', login: '***000', qa: false } })),
            row(ref(7), fact({ state: 'DELIVERY_REQUIRES_REVIEW', d: { status: 'NEEDS_REVIEW', issue: 'held' } })),
            row(ref(8), fact({ state: 'DELIVERY_REQUIRES_REVIEW', rounds: [{ n: 1, asked: 1, preparedAt: NOW - HOUR, sentAt: null, issue: { code: 'rejected', at: NOW - HOUR, page: 'wishlist' } }], trimmed: 3 })),
            metaRow()] } });
        const by = Object.fromEntries(body.rooms.map(room => [room.ref, room]));
        expect([1, 2, 3, 4, 5].map(n => by[ref(n)].platform)).toEqual(['carousell', 'ruten', 'facebook', null, null]);
        expect([1, 4, 5, 6].map(n => by[ref(n)].testBuyer)).toEqual([false, true, true, true]);
        expect(by[ref(7)]).toMatchObject({ status: 'review', statusLabel: '需要檢查', issue: 'held', attention: true });
        expect(by[ref(8)]).toMatchObject({ status: 'review', issue: 'rejected', attention: true, trimmed: 3 });
        expect(by[ref(1)]).toMatchObject({ issue: null, trimmed: 0 });
    });

    test('only this collector\'s Wishlist rooms are read; rows of another shape are skipped', async () => {
        const body = await read({ data: { pending: pendingRow(), facts: [
            row(ref(1), fact()),
            row(ref(2), fact(), { source: 'another-collector' }),
            row(ref(3), fact(), { app_id: 'another-app' }),
            row(ref(4), { ...fact(), v: 2 }),
            row(ref(5), null),
            row(ref(6), [fact()]),
            row('', fact(), { key: 'wlRelayNOTAHEXREF' }),
            row('', fact(), { key: 'wlUser' + ref(7) }),
            row('', fact(), { key: 'attention' }),
            metaRow()] } });
        expect(body.rooms.map(room => room.ref)).toEqual([ref(1)]);
        expect(body.roomsMeta.total).toBe(1);
    });
});

describe('hub relay read: the same reading as the administrator\'s page', () => {
    // The page's own scripts, with the clock held at NOW, as the page would run them.
    const page = (() => {
        const sandbox = { window: {}, localStorage: { getItem: () => null, setItem: () => {} }, Intl, Math, JSON, Object, Array, Number, String, Set,
            Date: class extends Date { static now() { return NOW; } } };
        vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-weesh.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-relay.js'), 'utf8'), sandbox);
        return sandbox.window;
    })();
    const onPage = value => page.HubRelay.enrich(page.HubRelay.fromFacts({ ['wlRelay' + ref(1)]: structuredClone(value) }).rooms[0]);

    test('status, waiting time, 需要注意 and the QA flag match the page for every state, decision and conversation', () => {
        const states = ['INQUIRY', 'WAITING_ROUTE', 'TRANSFER_RESERVED', 'CANCEL_REQUESTED', 'CANCELLED', 'DELIVERED', 'DELIVERY_REQUIRES_REVIEW', 'OTHER', 'NOT_KNOWN_YET', undefined];
        const decisions = [null, {}, { status: 'PENDING_APPROVAL' }, { status: 'APPROVED', by: 'auto', approvedAt: NOW - 4 * HOUR }, { status: 'APPROVED', by: 'hank', approvedAt: NOW - HOUR },
            { status: 'RESERVED', approvedAt: NOW - 2 * DAY }, { status: 'DELIVERED', approvedAt: NOW - 2 * DAY, sends: [{ at: NOW - 3 * DAY, page: 'wishlist', comment: '留言' }] },
            { status: 'DELIVERED', sends: [{ at: NOW - HOUR, page: 'twopigs', comment: '留言' }, { at: 'not a time' }, null] }, { status: 'REPLIED', approvedAt: NOW - DAY },
            { status: 'NEEDS_REVIEW', issue: 'rejected' }, { status: 'IGNORED', ignoredAt: NOW - HOUR, why: '原因' }, { status: 'APPROVED', test: true }];
        const conversations = [
            [],
            [['ask', NOW - 5 * HOUR, '問題一']],
            [['ask', NOW - 2 * HOUR, '問題一'], ['consent', NOW - 2 * HOUR + MIN, '']],
            [['consent', NOW - 2 * HOUR, ''], ['revise', NOW - 10 * MIN, '問題改'], ['ask', NOW - 3 * HOUR - MIN, '問題一']],          // out of order on purpose
            [['ask', NOW - 4 * DAY, '問題一'], ['reply', NOW - 2 * DAY, '回覆一']],
            [['ask', NOW - 4 * DAY, '問題一'], ['reply', NOW - 3 * DAY - HOUR, '回覆一'], ['reopen', NOW - 2 * DAY, '問題二']],
            [['ask', NOW - 4 * DAY, '問題一'], ['cancel', NOW - DAY, ''], ['bogus', NOW, 'x'], ['reply', 'no time', 'y'], 'not an event'],
        ];
        const roundSets = [[], [{ n: 1, asked: 1, preparedAt: NOW - 3 * DAY - HOUR, sentAt: NOW - 3 * DAY, issue: null }], [{ n: 1, asked: 1, preparedAt: NOW - 2 * HOUR, sentAt: NOW - 90 * MIN, issue: null }],
            [{ n: 1, asked: 1, preparedAt: NOW - 3 * DAY, sentAt: null, issue: { code: 'held', at: NOW - 3 * DAY, page: 'wishlist' } }, { n: 2, asked: 1, preparedAt: NOW - 2 * DAY, sentAt: NOW - 2 * DAY, issue: null }]];
        const buyers = [{ ref: 'feedfacefe', name: '假買家甲', login: '***000', qa: false }, { ref: 'feedfacefe', name: 'demo 帳號', login: '***000', qa: false },
            { ref: 'feedfacefe', name: '假買家乙', login: 'ab***@mail.test', qa: false }, { ref: null, name: '', login: '', qa: true }];
        let compared = 0;
        const seen = new Set();
        for (const state of states) for (const d of decisions) for (const events of conversations) for (const rounds of roundSets) for (const unread of [0, 2]) {
            const value = fact({ state, events, rounds, unread, buyer: buyers[compared % buyers.length], updatedAt: NOW - (compared % 7) * HOUR - MIN });
            if (d) value.d = d;
            const mine = relay.roomOf(ref(1), structuredClone(value), NOW), theirs = onPage(value);
            expect({ status: mine.status, since: mine.waitingSince, minutes: mine.waitingMinutes, attention: mine.attention, sentAt: mine.times.sentAt, repliedAt: mine.times.repliedAt,
                qa: mine.testBuyer, unread: mine.unreadReplies, questions: mine.questions.map(q => [q.kind, q.at, q.text]), replies: mine.replies.map(r => [r.at, r.text]) })
                .toEqual({ status: theirs.status, since: theirs.since || null, minutes: theirs.since ? Math.floor(theirs.waitMs / MIN) : null, attention: theirs.attention, sentAt: theirs.lastSentAt,
                    repliedAt: theirs.lastReplyAt, qa: theirs.qa, unread: theirs.unread, questions: theirs.questions.map(e => [e[0], e[1], e[2]]), replies: theirs.replies.map(e => [e[1], e[2]]) });
            seen.add(mine.status);
            compared += 1;
        }
        expect(compared).toBe(states.length * decisions.length * conversations.length * roundSets.length * 2);
        // The matrix reaches every status the page knows.
        expect([...seen].sort()).toEqual([...relay.STATUSES.keys()].sort());
    });

    test('the status keys and their wording are the page\'s', () => {
        const source = fs.readFileSync(path.join(pageDir, 'hub-relay.js'), 'utf8');
        const listed = [...source.slice(source.indexOf('const STATUSES = ['), source.indexOf('const STATUS = ')).matchAll(/\['([a-z]+)', '([^']+)'/g)].map(hit => [hit[1], hit[2]]);
        expect(listed).toEqual([...relay.STATUSES.entries()]);
        expect(relay.WAITING_ON_US).toEqual(['review', 'approval', 'sending']);
    });
});

describe('hub relay read: order, limit and freshness of the room list', () => {
    const many = (n, make = i => fact({ state: 'DELIVERED', updatedAt: NOW - i * MIN, rounds: [{ n: 1, asked: 1, preparedAt: NOW - i * MIN, sentAt: NOW - i * MIN, issue: null }] })) =>
        Array.from({ length: n }, (_, i) => row(ref(i + 1), make(i + 1)));

    test('rooms that wait on us come first, then the most recently updated', async () => {
        const body = await read({ data: { pending: pendingRow(), facts: [
            row(ref(1), fact({ state: 'DELIVERED', updatedAt: NOW - MIN, rounds: [{ n: 1, asked: 1, preparedAt: NOW - MIN, sentAt: NOW - MIN, issue: null }] })),      // waiting for the seller, newest
            row(ref(2), fact({ state: 'CANCELLED', updatedAt: NOW - 2 * MIN })),
            row(ref(3), fact({ updatedAt: NOW - 3 * DAY, events: [['ask', NOW - 3 * DAY, '問題']] })),                                                                    // approval, old
            row(ref(4), fact({ state: 'DELIVERY_REQUIRES_REVIEW', updatedAt: NOW - HOUR })),                                                                              // review
            row(ref(5), fact({ state: 'TRANSFER_RESERVED', updatedAt: NOW - 2 * HOUR })),                                                                                // sending
            row(ref(6), fact({ state: 'INQUIRY', updatedAt: null, createdAt: NOW - 30 * MIN, events: [] })),                                                              // opened, no update time
            metaRow()] } });
        expect(body.rooms.map(room => [room.ref, room.status])).toEqual([[ref(4), 'review'], [ref(5), 'sending'], [ref(3), 'approval'], [ref(1), 'waiting'], [ref(2), 'cancelled'], [ref(6), 'opened']]);
        expect(body.roomsMeta.byStatus).toEqual({ review: 1, approval: 1, sending: 1, waiting: 1, replied: 0, drafting: 0, opened: 1, cancelled: 1, ignored: 0, other: 0 });
        expect(body.rooms.find(room => room.ref === ref(3))).toMatchObject({ attention: true, waitingSince: NOW - 3 * DAY, waitingMinutes: 3 * 24 * 60 });
    });

    test('limit: 50 by default, 1 to 200 accepted, the counts always cover every room', async () => {
        const { client } = await setup({ data: { pending: pendingRow(), facts: [...many(60), row(ref(999), fact()), metaRow({ rooms: 70, shown: 61, dropped: 9 })] } });
        const get = async query => (await client.get(API + query).set(bearer('dot')).expect(200)).body;
        const byDefault = await get('');
        expect(byDefault.rooms).toHaveLength(50);
        expect(byDefault.roomsMeta).toMatchObject({ total: 61, dropped: 9, returned: 50, limit: 50, byStatus: { approval: 1, waiting: 60 } });
        expect(byDefault.rooms[0].ref).toBe(ref(999));                       // the one that waits on us is never cut off
        const one = await get('?limit=1');
        expect(one.rooms.map(room => room.ref)).toEqual([ref(999)]);
        expect(one.roomsMeta).toMatchObject({ total: 61, returned: 1, limit: 1, byStatus: { approval: 1, waiting: 60 } });
        expect((await get('?limit=50')).rooms).toHaveLength(50);
        expect((await get('?limit=51')).rooms).toHaveLength(51);
        const all = await get('?limit=200');
        expect(all.rooms).toHaveLength(61);
        expect(all.roomsMeta).toMatchObject({ total: 61, returned: 61, limit: 200 });
        expect(relay.LIMIT_DEFAULT).toBe(50);
        expect(relay.LIMIT_MAX).toBe(200);
    });

    test('a limit outside 1 to 200, or not a whole number, is refused; so is any other parameter', async () => {
        const { client, pool } = await setup();
        for (const bad of ['0', '201', '1000', '-1', '1.5', '1e2', 'abc', '', ' 5', '0x10', '５']) {
            const res = await client.get(API).query({ limit: bad }).set(bearer('dot')).expect(400);
            expect(res.body).toEqual({ success: false, error: 'RELAY_LIMIT' });
        }
        expect((await client.get(API + '?limit=1&limit=2').set(bearer('dot')).expect(400)).body.error).toBe('RELAY_LIMIT');
        expect((await client.get(API + '?limit[a]=1').set(bearer('dot')).expect(400)).body.error).toBe('RELAY_LIMIT');
        for (const other of ['?status=approval', '?limit=5&offset=5', '?fresh=1']) {
            expect((await client.get(API + other).set(bearer('dot')).expect(400)).body).toEqual({ success: false, error: 'RELAY_QUERY' });
        }
        expect(pool.connected).toBe(0);
        expect([relay.limitOf(undefined), relay.limitOf('1'), relay.limitOf('200'), relay.limitOf('050'), relay.limitOf('201'), relay.limitOf('0'), relay.limitOf(5)]).toEqual([50, 1, 200, 50, null, null, null]);
    });

    test('how fresh the list is: the collector\'s time, the decisions\' time, stale after 2.5 hours', async () => {
        const fresh = await read({ data: { pending: pendingRow(), facts: [row(ref(1), fact()), metaRow()] } });
        expect(fresh.roomsMeta).toMatchObject({ asOf: NOW - 21 * MIN, asOfTaipei: '2026-12-15 14:39 (Asia/Taipei)', decisionsAt: NOW - 30 * MIN, stale: false, total: 1, dropped: 0 });
        const old = await read({ data: { pending: pendingRow(), facts: [row(ref(1), fact()), metaRow({ asOf: NOW - relay.STALE_MS - 1, decisionsAt: null })] } });
        expect(old.roomsMeta).toMatchObject({ asOf: NOW - relay.STALE_MS - 1, decisionsAt: null, stale: true });
        expect(old.rooms).toHaveLength(1);
        // Without the collector's summary row, the time the rows were imported stands in.
        const bare = await read({ data: { pending: pendingRow(), facts: [row(ref(1), fact())] } });
        expect(bare.roomsMeta).toMatchObject({ asOf: NOW - 20 * MIN, decisionsAt: null, stale: false, total: 1, dropped: null });
    });

    test('no relay record was ever imported: an empty list whose freshness is unknown, not "no rooms"', async () => {
        const none = { asOf: null, asOfTaipei: null, decisionsAt: null, stale: null, total: 0, dropped: null, returned: 0, limit: 50,
            byStatus: { review: 0, approval: 0, sending: 0, waiting: 0, replied: 0, drafting: 0, opened: 0, cancelled: 0, ignored: 0, other: 0 } };
        for (const data of [{ pending: pendingRow(), facts: [] }, { pending: pendingRow(), facts: [row(ref(1), fact())], tables: { ops: true, facts: false } }]) {
            const body = await read({ data });
            expect(body.rooms).toEqual([]);
            expect(body.roomsMeta).toEqual(none);
            expect(body.pending.hasPending).toBe(true);       // the two parts do not depend on each other
        }
    });
});

describe('hub relay read: read-only, logged, and quiet about failures', () => {
    test('one read-only transaction of SELECTs and nothing else', async () => {
        const { client, pool } = await setup();
        await client.get(API).set(bearer('dot')).expect(200);
        expect(pool.statements).toEqual(['BEGIN READ ONLY', expect.stringMatching(/^SET LOCAL statement_timeout = \d+$/), 'SELECT to_regclass($1) AS t',
            'SELECT value FROM aihankapps_ops_meta WHERE key = $1', 'SELECT to_regclass($1) AS t',
            'SELECT key, value, observed_at FROM aihankapps_hub_facts WHERE source = $1 AND app_id = $2', 'COMMIT']);
        expect(pool.statements.join('\n')).not.toMatch(/INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE/i);
        expect(pool.direct).toEqual([]);
        expect([pool.connected, pool.released]).toEqual([1, 1]);
    });

    test('each passcode read leaves one line: who, method, status, time, and nothing of the answer', async () => {
        const { client, log } = await setup({ data: { pending: pendingRow(), facts: [row(ref(1), fact({ item: '不該出現在紀錄的商品名' })), metaRow()] } });
        await client.get(API).set(bearer('dot')).expect(200);
        await client.head(API).set(bearer('muse-4')).expect(200);
        await client.get(API + '?limit=0').set(bearer('duet-ro')).expect(400);
        await client.post(API).set(bearer('console')).send({}).expect(405);
        expect(log.log.mock.calls).toEqual([
            ['[AiHankAppsHub] relay read: dot GET 200 2026-12-15T07:00:00.000Z'],
            ['[AiHankAppsHub] relay read: muse-4 HEAD 200 2026-12-15T07:00:00.000Z'],
            ['[AiHankAppsHub] relay read: duet-ro GET 400 2026-12-15T07:00:00.000Z'],
            ['[AiHankAppsHub] relay read: console POST 405 2026-12-15T07:00:00.000Z'],
        ]);
        const lines = JSON.stringify(log.log.mock.calls);
        for (const hidden of ['不該出現在紀錄的商品名', '請問台北可以面交嗎', 'limit', mailbox.passcode(SECRET, 'dot', '1')]) expect(lines).not.toContain(hidden);
        // The administrator's read and a refused request have no identity to record.
        log.log.mockClear();
        await client.get(API).set('x-test-admin', '1').expect(200);
        await client.get(API).set({ Authorization: 'Bearer wrong-passcode' }).expect(401);
        expect(log.log).not.toHaveBeenCalled();
        expect(log.error).not.toHaveBeenCalled();
    });

    test('HEAD answers like GET without a body; every other method is 405', async () => {
        const { client, pool } = await setup();
        const head = await client.head(API).set(bearer('dot')).expect(200);
        expect(head.text || '').toBe('');
        expect(head.headers['content-type']).toMatch(/application\/json/);
        const before = pool.connected;
        for (const method of ['post', 'put', 'patch', 'delete']) {
            const res = await client[method](API).set(bearer('dot')).send({ limit: 1 }).expect(405);
            expect(res.body).toEqual({ success: false, error: 'RELAY_METHOD' });
            expect(res.headers.allow).toBe('GET, HEAD');
        }
        expect((await client.get(API + '/' + ref(1)).set(bearer('dot')).expect(404)).body).toEqual({ success: false, error: 'RELAY_NOT_FOUND' });
        expect(pool.connected).toBe(before);
    });

    test('a database that cannot be read is 503, and the error\'s own words go nowhere', async () => {
        for (const options of [{ pool: fakePool({ pending: pendingRow(), facts: [row(ref(1), fact())], fail: /aihankapps_hub_facts/ }) }, { noPool: true }]) {
            const { client, pool, log } = await setup(options);
            const res = await client.get(API).set(bearer('dot')).expect(503);
            expect(res.body).toEqual({ success: false, error: 'RELAY_UNAVAILABLE' });
            expect(JSON.stringify(log.error.mock.calls)).not.toContain('不可外流的文字');
            expect(log.error).toHaveBeenCalledTimes(1);
            expect(log.error.mock.calls[0][0]).toMatch(/^\[AiHankAppsHub\] relay read: the rows could not be read( \(57014\))?$/);
            expect(log.log.mock.calls).toEqual([['[AiHankAppsHub] relay read: dot GET 503 2026-12-15T07:00:00.000Z']]);
            if (!options.noPool) {
                expect(pool.statements.slice(-1)).toEqual(['ROLLBACK']);
                expect(pool.released).toBe(1);
            }
        }
    });

    test('the documented example has exactly the fields of a real answer, and nothing an answer may not carry', () => {
        const doc = fs.readFileSync(path.join(backendDir, 'AIHANKAPPS_HUB.md'), 'utf8');
        const example = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(doc.slice(doc.indexOf('## 聊聊代問給 agent 讀')))[1]);
        const real = relay.answer({ pending: pendingRow(), facts: [row(ref(1), fact({ events: [['ask', NOW - HOUR, '問題'], ['reply', NOW - MIN, '回覆']] })), metaRow()] }, { now: NOW, limit: 50, as: 'dot' });
        const shape = value => (Array.isArray(value) ? (value.length ? [shape(value[0])] : []) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shape(inner)])) : null);
        expect(shape({ ...example, rooms: [example.rooms.find(room => room.replies.length)] })).toEqual(shape(real));
        for (const room of example.rooms) expect(Object.keys(room)).toEqual(Object.keys(real.rooms[0]));
        expect(JSON.stringify(example)).not.toMatch(/https?:|@|\d{4}-\d{3}-\d{3}/);
        expect(example.rooms.map(room => room.statusLabel)).toEqual(example.rooms.map(room => relay.STATUSES.get(room.status)));
    });

    test('the module needs the hub\'s read-only transaction to be mounted at all', () => {
        expect(() => relay.mount(express.Router(), { getPool: () => null })).toThrow('Hub relay read requires getPool and readOnly');
        expect(() => relay.mount(express.Router(), { readOnly: hub.readOnly })).toThrow('Hub relay read requires getPool and readOnly');
    });
});
