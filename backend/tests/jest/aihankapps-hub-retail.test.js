/* global describe, test, expect, jest */
'use strict';
/** 看板 #51：原價查價共用領件鎖、查價記憶、紀錄歷史。假 pool 模擬 SQL 語意，不連正式站。 */
const express = require('express');
const request = require('./helpers/local-supertest');
const mailbox = require('../../aihankapps-hub-mailbox');
const retail = require('../../aihankapps-hub-retail');
const SECRET = 'fake-jwt-secret-for-retail-tests-0123456789';
const API = '/api/aihankapps/hub';
const pass = id => mailbox.passcode(SECRET, id, '1');
const auth = id => ({ Authorization: 'Bearer ' + pass(id) });

function fakePool(nowFn) {
    const claims = new Map(), memory = [];
    const pool = { claims, memory };
    pool.query = async (sql, v = []) => {
        const s = sql.trim();
        if (/^CREATE/.test(s)) return { rows: [] };
        if (s.startsWith('INSERT INTO aihankapps_hub_retail_claims')) {
            const [key, by, exp] = v, cur = claims.get(key), now = new Date(nowFn());
            if (!cur || cur.expires_at <= now || cur.by_id === by) {
                claims.set(key, { by_id: by, expires_at: exp });
                return { rows: [{ product_key: key, by_id: by, expires_at: exp }] };
            }
            return { rows: [] };
        }
        if (s.startsWith('SELECT by_id, expires_at FROM aihankapps_hub_retail_claims')) {
            const cur = claims.get(v[0]);
            const live = cur && (!s.includes('expires_at > NOW()') || cur.expires_at > new Date(nowFn()));
            return { rows: live ? [cur] : [] };
        }
        if (s.startsWith('DELETE FROM aihankapps_hub_retail_claims')) {
            const cur = claims.get(v[0]);
            const ok = cur && (v.length < 2 || v[1].includes(cur.by_id));
            if (ok) claims.delete(v[0]);
            return { rows: ok ? [{ product_key: v[0] }] : [] };
        }
        if (s.startsWith('INSERT INTO aihankapps_hub_retail_memory')) {
            const [product_key, source, result, by_id, expires_at] = v;
            const i = memory.findIndex(m => m.product_key === product_key && m.source === source && m.result === result);
            const row = { product_key, source, result, by_id, expires_at, updated_at: new Date(nowFn()),
            cursor_ts: '2026-12-15 07:00:00.123456+00' };
            if (i >= 0) memory[i] = row; else memory.push(row);
            return { rows: [] };
        }
        if (s.includes('FROM aihankapps_hub_retail_memory')) {
            const [after, pk, src, res, lim] = v;
            const key = m => [m.cursor_ts, m.product_key, m.source, m.result].join('|');
            const curKey = after ? [after, pk, src, res].join('|') : null;
            return { rows: memory.filter(m => m.expires_at > new Date(nowFn()) &&
                (!curKey || key(m) > curKey)).sort((a, b) => key(a) < key(b) ? -1 : 1).slice(0, lim) };
        }
        throw new Error('unexpected SQL: ' + s);
    };
    return pool;
}
async function appWith(options = {}) {
    let t = options.t || Date.parse('2026-12-15T15:00:00Z');
    const now = () => t;
    const pool = fakePool(now);
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push({ url, init }); return {
        status: 200, headers: { get: () => 'application/json' },
        arrayBuffer: async () => Buffer.from(JSON.stringify({ records: [{ id: 'r1', status: 'expired' }] })) }; };
    const app = express(), router = express.Router();
    retail.mount(router, { getPool: () => pool, secret: SECRET, version: '1', disabled: new Set(),
        env: { AIHANKAPPS_RETAIL_MUSE: 'muse-2' }, now, getHolder: async () => 'muse-9', log: { error: jest.fn() } });
    app.use(API, router);
    return { client: await request(app), pool, calls, advance: ms => { t += ms; } };
}

describe('retail claims', () => {
    test('race: two claimants, only one wins; loser sees holder', async () => {
        const { client } = await appWith();
        const [a, b] = await Promise.all([
            client.post(API + '/retail/claims').set(auth('console')).send({ productKey: 'P1', by: 'mac', ttlMin: 60 }),
            client.post(API + '/retail/claims').set(auth('muse-2')).send({ productKey: 'P1', ttlMin: 60 })]);
        expect([a.status, b.status].sort()).toEqual([200, 409]);
        const loser = a.status === 409 ? a : b;
        expect(loser.body.error).toBe('RETAIL_CLAIMED');
        expect(['mac', 'muse-2']).toContain(loser.body.heldBy);
    });
    test('expired claim auto-releases; ttl capped at 90', async () => {
        const { client, advance } = await appWith();
        const r = await client.post(API + '/retail/claims').set(auth('muse-2'))
            .send({ productKey: 'P2', ttlMin: 999 });
        expect(r.status).toBe(200);
        expect(Date.parse(r.body.expiresAt) - Date.parse('2026-12-15T15:00:00Z')).toBe(90 * 60000);
        advance(91 * 60000);
        const got = await client.get(API + '/retail/claims/P2').set(auth('commander'));
        expect(got.body.heldBy).toBeNull();
        const again = await client.post(API + '/retail/claims').set(auth('console'))
            .send({ productKey: 'P2', by: 'mac' });
        expect(again.status).toBe(200);
    });
    test('release only by holder; by cannot impersonate', async () => {
        const { client } = await appWith();
        await client.post(API + '/retail/claims').set(auth('muse-2')).send({ productKey: 'P3' });
        const no = await client.delete(API + '/retail/claims/P3').set(auth('muse-3'));
        expect(no.body.released).toBe(false);
        const yes = await client.delete(API + '/retail/claims/P3').set(auth('muse-2'));
        expect(yes.body.released).toBe(true);
        const imp = await client.post(API + '/retail/claims').set(auth('muse-3'))
            .send({ productKey: 'P4', by: 'mac' });
        expect(imp.status).toBe(403);
        expect((await client.post(API + '/retail/claims').send({ productKey: 'P4' })).status).toBe(401);
        expect((await client.post(API + '/retail/claims').set(auth('duet-ro'))
            .send({ productKey: 'P4' })).status).toBe(403);
    });
});

describe('retail memory', () => {
    test('console and current retail muse write; others cannot; unexpired listed for skipping', async () => {
        const { client, advance } = await appWith();
        const exp = new Date(Date.parse('2026-12-15T15:00:00Z') + 30 * 86400000).toISOString();
        const ok = await client.post(API + '/retail/memory').set(auth('console')).send({ items: [
            { productKey: 'P1', source: 'momo', result: 'not-found', expiresAt: exp },
            { productKey: 'P2', source: 'catalog', result: 'not-found', expiresAt: exp }] });
        expect(ok.body.saved).toBe(2);
        expect((await client.post(API + '/retail/memory').set(auth('muse-3'))
            .send({ productKey: 'P3', source: 'momo', result: 'not-found', expiresAt: exp })).status).toBe(403);
        expect((await client.post(API + '/retail/memory').set(auth('muse-2'))
            .send({ productKey: 'P3', source: 'review', result: 'returned', expiresAt: exp })).status).toBe(200);
        const list = await client.get(API + '/retail/memory').set(auth('muse-2'));
        expect(list.body.items.map(i => i.productKey)).toEqual(['P1', 'P2', 'P3']);
        advance(31 * 86400000);
        const after = await client.get(API + '/retail/memory').set(auth('commander'));
        expect(after.body.items).toEqual([]);
    });
});

describe('retail readers and pagination (review fixes)', () => {
    test('memory read limited to retail muse/commander/console/seat holder', async () => {
        const { client } = await appWith();
        const exp = new Date(Date.parse('2026-12-15T15:00:00Z') + 86400000).toISOString();
        await client.post(API + '/retail/memory').set(auth('console'))
            .send({ productKey: 'P1', source: 'momo', result: 'not-found', expiresAt: exp });
        for (const id of ['muse-2', 'commander', 'console', 'muse-9'])
            expect((await client.get(API + '/retail/memory').set(auth(id))).status).toBe(200);
        for (const id of ['muse-3', 'dot', 'duet-ro'])
            expect((await client.get(API + '/retail/memory').set(auth(id))).status).toBe(403);
    });
    test('memory limit + updatedAfter + nextCursor', async () => {
        const { client, advance } = await appWith();
        const exp = new Date(Date.parse('2026-12-15T15:00:00Z') + 86400000).toISOString();
        for (const k of ['P1', 'P2', 'P3']) {
            await client.post(API + '/retail/memory').set(auth('console'))
                .send({ productKey: k, source: 'momo', result: 'not-found', expiresAt: exp });
            advance(1000);
        }
        const page1 = await client.get(API + '/retail/memory?limit=2').set(auth('muse-2'));
        expect(page1.body.items).toHaveLength(2);
        expect(page1.body.nextCursor).toBeTruthy();
        const page2 = await client.get(API + '/retail/memory?limit=2&updatedAfter=' +
            encodeURIComponent(page1.body.nextCursor)).set(auth('muse-2'));
        expect(page2.body.items.map(i => i.productKey)).toEqual(['P3']);
        expect(page2.body.nextCursor).toBeNull();
    });
    test('same-timestamp rows paginate without loss or duplicates', async () => {
        const { client } = await appWith();
        const exp = new Date(Date.parse('2026-12-15T15:00:00Z') + 86400000).toISOString();
        await client.post(API + '/retail/memory').set(auth('console')).send({ items:
            ['P1', 'P2', 'P3', 'P4', 'P5'].map(k => ({ productKey: k, source: 'momo',
                result: 'not-found', expiresAt: exp })) });
        const seen = []; let cursor = null;
        for (let page = 0; page < 3; page++) {
            const q = API + '/retail/memory?limit=2' + (cursor ? '&updatedAfter=' + cursor : '');
            const r = await client.get(q).set(auth('muse-2'));
            seen.push(...r.body.items.map(i => i.productKey));
            cursor = r.body.nextCursor;
        }
        expect(seen.sort()).toEqual(['P1', 'P2', 'P3', 'P4', 'P5']);
        expect(cursor).toBeNull();
    });
    test('GET/DELETE key shape checked', async () => {
        const { client } = await appWith();
        expect((await client.get(API + '/retail/claims/bad%20key').set(auth('muse-2'))).status).toBe(400);
        expect((await client.delete(API + '/retail/claims/bad%20key').set(auth('muse-2'))).status).toBe(400);
    });
});
