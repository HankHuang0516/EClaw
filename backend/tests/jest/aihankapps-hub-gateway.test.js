/* global describe, test, expect, jest */
'use strict';
/**
 * 中樞代寫 Wishlist + 統一發放 (派工 #28 P1): gateway identity, whitelist, rate limits, kill switch, key hygiene,
 * raw photo forwarding, and one-time enroll codes. Everything here is synthetic; the secret and the Wishlist key
 * are fakes and forwarding is always a mock — production is never contacted.
 */
const express = require('express');
const request = require('./helpers/local-supertest');
const mailbox = require('../../aihankapps-hub-mailbox');
const gateway = require('../../aihankapps-hub-gateway');

const SECRET = 'fake-jwt-secret-for-gateway-tests-0123456789';
const ADMIN_KEY = 'fake-wishlist-admin-key-for-tests';
const API = '/api/aihankapps/hub';
const GW = API + '/gateway/wishlist';
const RECORD = '123e4567-e89b-42d3-a456-426614174000';
const pass = id => mailbox.passcode(SECRET, id, '1');
const auth = id => ({ Authorization: 'Bearer ' + pass(id) });

// An in-memory stand-in for the audit and enroll-code tables.
function fakePool() {
    const audit = [];
    const codes = [];
    const pool = { audit, codes };
    pool.query = async (sql, values = []) => {
        if (/^CREATE/.test(sql.trim())) return { rows: [] };
        if (sql.includes('INSERT INTO aihankapps_hub_gateway_audit')) {
            audit.push({ identity: values[0], method: values[1], path: values[2], status: values[3] });
            return { rows: [] };
        }
        if (sql.includes('INSERT INTO aihankapps_hub_mailbox_enroll_codes')) {
            codes.push({ identity: values[0], code_hash: values[1], expires_at: values[2], used_at: null });
            return { rows: [] };
        }
        if (sql.includes('UPDATE aihankapps_hub_mailbox_enroll_codes')) {
            const [hash, at] = values;
            const row = codes.find(c => c.code_hash === hash && !c.used_at && c.expires_at > at);
            if (!row) return { rows: [] };
            row.used_at = at;
            return { rows: [{ identity: row.identity }] };
        }
        throw new Error('unexpected SQL: ' + sql);
    };
    return pool;
}

function upstream(status = 200, body = { success: true }, type = 'application/json') {
    return {
        status,
        headers: { get: name => (name.toLowerCase() === 'content-type' ? type : null) },
        arrayBuffer: async () => Buffer.from(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)),
    };
}

async function appWith(options = {}) {
    const pool = options.pool || fakePool();
    const calls = [];
    const fetchImpl = options.fetchImpl || (async (url, init) => { calls.push({ url, init }); return upstream(); });
    const env = options.env || { WISHLIST_ADMIN_API_KEY: ADMIN_KEY };
    const log = { log: jest.fn(), error: jest.fn() };
    const app = express();
    const router = express.Router();
    mailbox.mount(router, { getPool: () => pool, secret: SECRET, isAdmin: async req => req.get('x-test-admin') === '1',
        version: '1', disabled: new Set(), now: options.now, sendDigestMail: null, log });
    const gatewayStats = gateway.mount(router, { getPool: () => pool, secret: SECRET, version: '1', disabled: new Set(),
        env, fetchImpl, now: options.now, log, limits: options.limits });
    if (options.globalJsonParser) app.use(express.json());
    app.use(API, router);
    return { client: await request(app), pool, calls, env, log, gatewayStats };
}

describe('gateway identity', () => {
    test('a muse passcode forwards a whitelisted call with the server-side key', async () => {
        const { client, calls, pool } = await appWith();
        const res = await client.post(GW + '/api/source-lead-admin/records/save')
            .set(auth('muse-4')).set('x-admin-key', 'caller-supplied-key-must-be-dropped')
            .send({ operationId: 'op-1', items: [] });
        expect(res.status).toBe(200);
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe('https://wishlist-app-production.up.railway.app/api/source-lead-admin/records/save');
        expect(calls[0].init.method).toBe('POST');
        expect(calls[0].init.headers['x-admin-key']).toBe(ADMIN_KEY);
        expect(calls[0].init.headers.authorization).toBeUndefined();
        expect(JSON.parse(calls[0].init.body)).toEqual({ operationId: 'op-1', items: [] });
        expect(pool.audit).toEqual([{ identity: 'muse-4', method: 'POST', path: '/api/source-lead-admin/records/save', status: 200 }]);
    });

    test('dot may use the gateway; query strings ride along', async () => {
        const { client, calls } = await appWith();
        const res = await client.get(GW + '/api/source-lead-admin/records?archiveItemId=SP1-2').set(auth('dot'));
        expect(res.status).toBe(200);
        expect(calls[0].url).toContain('/api/source-lead-admin/records?archiveItemId=SP1-2');
    });

    test('missing or wrong passcode is refused, counted in memory, and not audited', async () => {
        const { client, calls, pool, gatewayStats } = await appWith();
        expect((await client.get(GW + '/api/source-lead-admin/records')).status).toBe(401);
        const wrong = await client.get(GW + '/api/source-lead-admin/records').set({ Authorization: 'Bearer not-a-passcode' });
        expect(wrong.status).toBe(401);
        expect(wrong.body.error).toBe('GATEWAY_UNAUTHORIZED');
        expect(calls).toHaveLength(0);
        expect(pool.audit).toEqual([]);
        expect(gatewayStats.unauthorizedCount()).toBe(2);
    });

    test('duet-ro, console and commander cannot use the gateway', async () => {
        const { client, calls } = await appWith();
        for (const id of ['duet-ro', 'console', 'commander']) {
            const res = await client.post(GW + '/api/source-lead-admin/records/save').set(auth(id)).send({});
            expect(res.status).toBe(403);
            expect(res.body.error).toBe('GATEWAY_IDENTITY_FORBIDDEN');
        }
        expect(calls).toHaveLength(0);
    });
});

describe('gateway whitelist', () => {
    test('non-whitelisted paths and methods are refused', async () => {
        const { client, calls } = await appWith();
        const cases = [
            ['get', '/api/source-leads/' + RECORD],
            ['post', '/api/source-lead-admin/records/delete'],
            ['delete', '/api/source-lead-admin/records/save'],
            ['get', '/api/admin/users'],
            ['post', '/api/source-lead-admin/records/' + RECORD + '/photos/extra'],
            ['delete', '/api/retail-price-admin/observations'],
        ];
        for (const [method, path] of cases) {
            const res = await client[method](GW + path).set(auth('muse-1')).send({});
            expect(res.status).toBe(403);
            expect(res.body.error).toBe('GATEWAY_PATH_FORBIDDEN');
        }
        expect(calls).toHaveLength(0);
    });

    test('every inventoried kit call is whitelisted', () => {
        const inventoried = [
            ['GET', '/api/source-lead-admin/records'],
            ['POST', '/api/source-lead-admin/records/save'],
            ['POST', '/api/source-lead-admin/records/publish'],
            ['POST', '/api/source-lead-admin/records/reopen'],
            ['POST', '/api/source-lead-admin/records/' + RECORD + '/photo-uploads'],
            ['GET', '/api/source-lead-admin/records/' + RECORD + '/photo-uploads/operations/' + RECORD],
            ['POST', '/api/source-lead-admin/records/' + RECORD + '/photos'],
            ['GET', '/api/source-lead-admin/records/' + RECORD + '/history'],
            ['GET', '/api/retail-price-admin/candidates'],
            ['GET', '/api/retail-price-admin/pending-evaluations'],
            ['GET', '/api/retail-price-admin/evaluations'],
            ['GET', '/api/retail-price-admin/coverage'],
            ['GET', '/api/retail-price-admin/capacity'],
            ['GET', '/api/retail-price-admin/msrp-table'],
            ['GET', '/api/retail-price-admin/observations'],
            ['POST', '/api/retail-price-admin/observations'],
            ['POST', '/api/retail-price-admin/evaluate'],
            ['POST', '/api/retail-price-admin/observations/' + RECORD + '/expire'],
        ];
        for (const [method, path] of inventoried) expect(gateway.whitelisted(method, path)).toBe(true);
    });

    test('raw photo bytes are forwarded untouched', async () => {
        const { client, calls } = await appWith();
        const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]);
        const res = await client.post(GW + '/api/source-lead-admin/records/' + RECORD + '/photo-uploads?sourcePhotoId=abc')
            .set(auth('muse-2')).set('Content-Type', 'image/jpeg').send(bytes);
        expect(res.status).toBe(200);
        expect(Buffer.compare(calls[0].init.body, bytes)).toBe(0);
        expect(calls[0].init.headers['content-type']).toBe('image/jpeg');
        expect(calls[0].url).toContain('?sourcePhotoId=abc');
    });

    test('empty JSON object and array bodies are forwarded after the global parser', async () => {
        const { client, calls } = await appWith({ globalJsonParser: true });
        for (const sent of [{}, []]) {
            const res = await client.post(GW + '/api/source-lead-admin/records/save').set(auth('muse-4')).send(sent);
            expect(res.status).toBe(200);
        }
        expect(calls.map(call => call.init.body)).toEqual(['{}', '[]']);
    });
});

describe('gateway guards', () => {
    test('without WISHLIST_ADMIN_API_KEY the gateway answers 503 and forwards nothing', async () => {
        const { client, calls } = await appWith({ env: {} });
        const res = await client.get(GW + '/api/source-lead-admin/records').set(auth('muse-1'));
        expect(res.status).toBe(503);
        expect(res.body.error).toBe('GATEWAY_NOT_CONFIGURED');
        expect(calls).toHaveLength(0);
    });

    test('kill switch refuses one identity, or all', async () => {
        const one = await appWith({ env: { WISHLIST_ADMIN_API_KEY: ADMIN_KEY, AIHANKAPPS_HUB_GATEWAY_DISABLED: 'muse-3, dot' } });
        expect((await one.client.get(GW + '/api/source-lead-admin/records').set(auth('muse-3'))).body.error).toBe('GATEWAY_DISABLED');
        expect((await one.client.get(GW + '/api/source-lead-admin/records').set(auth('muse-4'))).status).toBe(200);
        const all = await appWith({ env: { WISHLIST_ADMIN_API_KEY: ADMIN_KEY, AIHANKAPPS_HUB_GATEWAY_DISABLED: 'all' } });
        const res = await all.client.get(GW + '/api/source-lead-admin/records').set(auth('muse-4'));
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('GATEWAY_DISABLED');
        expect(all.calls).toHaveLength(0);
    });

    test('per-identity and total rate limits', async () => {
        const { client, calls } = await appWith({ limits: { perIdentity: 2, total: 3 } });
        const get = id => client.get(GW + '/api/source-lead-admin/records').set(auth(id));
        expect((await get('muse-1')).status).toBe(200);
        expect((await get('muse-1')).status).toBe(200);
        const third = await get('muse-1');
        expect(third.status).toBe(429);
        expect(third.body.error).toBe('GATEWAY_RATE_LIMIT');
        expect((await get('muse-2')).status).toBe(200);
        expect((await get('muse-3')).status).toBe(429); // total ceiling
        expect(calls).toHaveLength(3);
    });

    test('the admin key appears in no response and no log', async () => {
        const { client, log } = await appWith({
            fetchImpl: async () => { throw new Error('upstream down'); },
        });
        const failed = await client.post(GW + '/api/source-lead-admin/records/save').set(auth('muse-1')).send({ items: [] });
        expect(failed.status).toBe(502);
        expect(JSON.stringify(failed.body)).not.toContain(ADMIN_KEY);
        const ok = await appWith();
        const res = await ok.client.get(GW + '/api/source-lead-admin/records').set(auth('muse-1'));
        expect(JSON.stringify(res.body)).not.toContain(ADMIN_KEY);
        const logged = [...log.log.mock.calls, ...log.error.mock.calls, ...ok.log.log.mock.calls, ...ok.log.error.mock.calls]
            .map(args => args.join(' ')).join('\n');
        expect(logged).not.toContain(ADMIN_KEY);
    });

    test('upstream status and body pass through', async () => {
        const { client, pool } = await appWith({ fetchImpl: async () => upstream(409, { errorCode: 'REVISION_CONFLICT' }) });
        const res = await client.post(GW + '/api/source-lead-admin/records/save').set(auth('muse-5')).send({ items: [] });
        expect(res.status).toBe(409);
        expect(res.body.errorCode).toBe('REVISION_CONFLICT');
        expect(pool.audit[0].status).toBe(409);
    });
});

describe('unified issuing (enroll)', () => {
    test('console issues a code; redeeming returns the passcode once', async () => {
        const { client, pool } = await appWith();
        const issued = await client.post(API + '/mailbox/enroll-codes').set(auth('console')).send({ id: 'muse-4' });
        expect(issued.status).toBe(200);
        expect(issued.body.id).toBe('muse-4');
        expect(typeof issued.body.code).toBe('string');
        // Only the hash is stored.
        expect(pool.codes).toHaveLength(1);
        expect(pool.codes[0].code_hash).not.toContain(issued.body.code);
        expect(pool.codes[0].code_hash).toMatch(/^[a-f0-9]{64}$/);

        const redeemed = await client.post(API + '/mailbox/enroll').send({ code: issued.body.code });
        expect(redeemed.status).toBe(200);
        expect(redeemed.body).toEqual({ success: true, id: 'muse-4', passcode: pass('muse-4') });

        // The same code never works twice.
        const again = await client.post(API + '/mailbox/enroll').send({ code: issued.body.code });
        expect(again.status).toBe(401);
        expect(again.body.error).toBe('MAILBOX_ENROLL_CODE');
    });

    test('only console or the administrator can issue codes', async () => {
        const { client } = await appWith();
        for (const id of ['muse-1', 'dot', 'commander', 'duet-ro']) {
            const res = await client.post(API + '/mailbox/enroll-codes').set(auth(id)).send({ id: 'muse-2' });
            expect(res.status).toBe(403);
        }
        expect((await client.post(API + '/mailbox/enroll-codes').send({ id: 'muse-2' })).status).toBe(401);
        const byAdmin = await client.post(API + '/mailbox/enroll-codes').set('x-test-admin', '1').send({ id: 'dot' });
        expect(byAdmin.status).toBe(200);
        const badId = await client.post(API + '/mailbox/enroll-codes').set(auth('console')).send({ id: 'nobody' });
        expect(badId.status).toBe(400);
    });

    test('muses past 10 can be issued codes and redeem them (12/15 muse-11 got MAILBOX_ENROLL_ID)', async () => {
        const { client } = await appWith();
        for (const id of ['muse-11', 'muse-30', 'muse-50']) {
            const issued = await client.post(API + '/mailbox/enroll-codes').set(auth('console')).send({ id });
            expect(issued.status).toBe(200);
            const redeemed = await client.post(API + '/mailbox/enroll').send({ code: issued.body.code });
            expect(redeemed.body).toEqual({ success: true, id, passcode: pass(id) });
        }
        const tooHigh = await client.post(API + '/mailbox/enroll-codes').set(auth('console')).send({ id: 'muse-' + (mailbox.MUSE_MAX + 1) });
        expect(tooHigh.status).toBe(400);
        expect(tooHigh.body.error).toBe('MAILBOX_ENROLL_ID');
        expect(gateway.ALLOWED).toContain('muse-11');
    });

    test('expired and wrong codes are refused the same way', async () => {
        let clock = Date.now();
        const { client } = await appWith({ now: () => clock });
        const issued = await client.post(API + '/mailbox/enroll-codes').set(auth('console')).send({ id: 'muse-7' });
        clock += mailbox.ENROLL_TTL_MS + 1000;
        const expired = await client.post(API + '/mailbox/enroll').send({ code: issued.body.code });
        expect(expired.status).toBe(401);
        const wrong = await client.post(API + '/mailbox/enroll').send({ code: 'not-a-real-code' });
        expect(wrong.status).toBe(401);
        expect(wrong.body.error).toBe(expired.body.error);
    });
});

describe('gateway default limits (12/16 GATEWAY_RATE_LIMIT stopped every muse listing run)', () => {
    // The gateway forwards with x-admin-key, which Wishlist meters in its admin budget (6000 per 15 minutes,
    // server/src/middleware/websiteRateLimits.ts ADMIN_REQUEST_LIMIT), not the public 500/IP bucket. The old
    // 450 total was sized for the public bucket and starved twelve muses listing through the gateway at once.
    const WISHLIST_ADMIN_BUDGET = 6000;
    test('total leaves half the Wishlist admin budget to the Mac tools and still carries the whole team', () => {
        expect(gateway.WINDOW_MS).toBe(15 * 60000);
        expect(gateway.TOTAL).toBeLessThanOrEqual(WISHLIST_ADMIN_BUDGET / 2);
        expect(gateway.TOTAL).toBeGreaterThanOrEqual(3000);
    });
    test('one muse cannot take the whole team allowance, but one listing round fits easily', () => {
        expect(gateway.PER_IDENTITY).toBeGreaterThanOrEqual(400);
        expect(gateway.PER_IDENTITY).toBeLessThanOrEqual(gateway.TOTAL / 4);
    });
    test('the default limiter lets 1000 calls from nine muses through inside one window (the old 450 total refused them)', () => {
        let clock = 0;
        const limiter = gateway.createLimiter({ now: () => clock });
        let ok = 0;
        for (let i = 0; i < 1000; i += 1) if (limiter.take('muse-' + ((i % 9) + 1))) ok += 1;
        expect(ok).toBe(1000);
    });
});
