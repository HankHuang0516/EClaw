/* global describe, test, expect, jest */
'use strict';

const express = require('express');
const request = require('./helpers/local-supertest');
const ops = require('../../aihankapps-hub-ops');
const commander = require('../../aihankapps-hub-commander');
const mailbox = require('../../aihankapps-hub-mailbox');
const scam = require('../../scam-records');

const SECRET = 'fake-only-jwt-secret-for-ops-tests';
const API = '/api/aihankapps/hub';
const ORIGIN = 'https://eclawbot.com';
const EPOCH = Date.parse('2026-12-15T12:00:00Z');
const bearer = actor => ({ Authorization: 'Bearer ' + mailbox.passcode(SECRET, actor, '1') });
const auth = actor => actor === 'admin' ? { 'x-test-admin': '1', Origin: ORIGIN } : bearer(actor);
const CASE_ID = '11111111-1111-4111-8111-111111111111';
const IMAGE_ID = '22222222-2222-4222-8222-222222222222';

// In-memory pool emulating only the statement shapes ops + commander seat + scam delete use.
function fakePool() {
    const data = {
        seat: { id: 1, holder: 'muse-5', since: null, by: null, handbook_version: null,
            handbook_current: null, version: 1, commands_enabled: false },
        ops: [], scamCases: new Map(), scamImages: [], scamEvents: [],
    };
    const rows = values => ({ rows: structuredClone(values) });
    const query = async (sql, args = []) => {
        sql = sql.replace(/\s+/g, ' ').trim();
        if (/^(CREATE|ALTER TABLE|DO \$\$|INSERT INTO aihankapps_hub_commander_seat \(id\)|SELECT pg_advisory|BEGIN|COMMIT|ROLLBACK|DROP TRIGGER)/.test(sql)) return rows([]);
        if (sql.startsWith('SELECT * FROM aihankapps_hub_commander_seat WHERE')) return rows([data.seat]);
        if (sql.startsWith('SELECT detail, collected_at FROM aihankapps_hub_sources')) {
            return rows([{ collected_at: new Date(EPOCH), detail: { agents: { nodes: [
                { id: 'muse-5', label: 'muse-5', usage: { leftPct: 80, extraLeft: 0, resetAt: EPOCH + 86400000 } },
                { id: 'muse-6', label: 'muse-6', usage: { leftPct: 10, extraLeft: 2000000000 } },
            ] } } }]);
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_ops_ingest')) {
            const row = { id: data.ops.length + 1, kind: args[0], payload: JSON.parse(args[1]), at: args[2] };
            data.ops.push(row); return rows([row]);
        }
        if (sql.startsWith('DELETE FROM aihankapps_hub_ops_ingest')) {
            // Emulate: DELETE ... WHERE at < $1 AND id NOT IN (SELECT MAX(id) ... GROUP BY kind)
            const latest = new Map();
            for (const r of data.ops) latest.set(r.kind, Math.max(latest.get(r.kind) || 0, r.id));
            data.ops = data.ops.filter(r => r.at.getTime() >= args[0].getTime() || latest.get(r.kind) === r.id);
            return rows([]);
        }
        if (sql.startsWith('SELECT payload, at FROM aihankapps_hub_ops_ingest')) {
            const found = data.ops.filter(r => r.kind === args[0]).slice(-1);
            return rows(found.map(r => ({ payload: r.payload, at: r.at })));
        }
        // scam-records shapes (find + delete image + event)
        if (sql.includes('FROM scam_record_cases') && sql.startsWith('SELECT')) {
            const row = data.scamCases.get(args[0]);
            return rows(row ? [row] : []);
        }
        if (sql.startsWith('DELETE FROM scam_record_images')) {
            const index = data.scamImages.findIndex(i => i.case_id === args[0] && i.id === args[1]);
            if (index < 0) return rows([]);
            return rows([data.scamImages.splice(index, 1)[0]]);
        }
        if (sql.startsWith('INSERT INTO scam_record_events')) {
            data.scamEvents.push({ case_id: args[0], actor: args[1], action: args[2], changed: args[3], reason: args[4] });
            return rows([]);
        }
        throw new Error('unmocked SQL: ' + sql);
    };
    return { data, query, connect: async () => ({ query, release: () => {} }) };
}

async function setup() {
    const pool = fakePool();
    const app = express();
    const router = express.Router();
    const isAdmin = async req => req.get('x-test-admin') === '1' &&
        (['GET', 'HEAD'].includes(req.method) || req.get('origin') === ORIGIN);
    commander.mount(router, { getPool: () => pool, secret: SECRET, version: '1', isAdmin,
        disabled: new Set(), now: () => EPOCH, log: { error: jest.fn(), log: jest.fn() } });
    ops.mount(router, { getPool: () => pool, secret: SECRET, version: '1', isAdmin,
        disabled: new Set(), now: () => EPOCH, log: { error: jest.fn() } });
    app.use(API, router);
    // Production wiring: no getHolder passed — createRouter defaults to commander.currentHolder.
    app.use('/scam-records', scam.createRouter({ getPool: () => pool, isReady: () => true,
        isAdmin: async req => req.get('x-test-admin') === '1', secret: SECRET,
        log: { error: jest.fn() } }));
    return { client: await request(app), pool };
}
const ingest = (client, actor, kind, body) =>
    client.post(API + '/ops/ingest/' + kind).set(auth(actor)).send(body);

describe('ops summary', () => {
    test('holder, commander, console and admin read; other muse, former holder and dot get 403', async () => {
        const { client, pool } = await setup();
        for (const actor of ['muse-5', 'commander', 'console', 'admin']) {
            const res = await client.get(API + '/ops/summary').set(auth(actor)).expect(200);
            expect(res.body.summary.holder).toBe('muse-5');
            expect(res.body.summary.usage.muses).toEqual([
                { id: 'muse-5', leftPct: 80, resetAt: EPOCH + 86400000, extraLeft: 0 },
                { id: 'muse-6', leftPct: 10, resetAt: null, extraLeft: 2000000000 },
            ]);
            expect(res.body.summary.listingPace).toBeNull();
            expect(res.body.summary.dot).toBeNull();
        }
        await client.get(API + '/ops/summary').set(auth('muse-6')).expect(403);
        await client.get(API + '/ops/summary').set(auth('dot')).expect(403);
        await client.get(API + '/ops/summary').expect(401);
        pool.data.seat.holder = 'muse-6'; // muse-5 is now the former holder
        await client.get(API + '/ops/summary').set(auth('muse-5')).expect(403);
        await client.get(API + '/ops/summary').set(auth('muse-6')).expect(200);
    });

    test('only console ingests; summary shows the latest of each kind, masked', async () => {
        const { client } = await setup();
        const pace = { platforms: [{ platform: '蝦皮', last1h: 2, last6h: 9, last24h: 30, lastRunAt: EPOCH }] };
        await ingest(client, 'muse-5', 'listing-pace', pace).expect(403);
        await ingest(client, 'commander', 'listing-pace', pace).expect(403);
        await ingest(client, 'admin', 'listing-pace', pace).expect(403);
        await ingest(client, 'console', 'listing-pace', pace).expect(201);
        await ingest(client, 'console', 'verifier',
            { at: EPOCH, passed: 40, failed: 2, reasons: ['token=abc123456789 照片不符'] }).expect(201);
        await ingest(client, 'console', 'dot',
            { jobs: [{ title: '查上架', status: 'done', at: EPOCH, reply: 'Bearer abcdefgh12345678 完成' }] }).expect(201);
        await ingest(client, 'console', 'schedules',
            { schedules: [{ muse: 'muse-4', name: '蝦皮每小時', enabled: true, lastRunAt: EPOCH }] }).expect(201);
        await ingest(client, 'console', 'nope', {}).expect(404);
        await ingest(client, 'console', 'verifier', { at: EPOCH, passed: -1, failed: 0 }).expect(400);

        const res = await client.get(API + '/ops/summary').set(auth('muse-5')).expect(200);
        expect(res.body.summary.listingPace.platforms[0]).toMatchObject({ platform: '蝦皮', last24h: 30 });
        expect(res.body.summary.verifier).toMatchObject({ passed: 40, failed: 2 });
        expect(res.body.summary.verifier.reasons[0]).not.toContain('abc123456789');
        expect(res.body.summary.dot.jobs[0].reply).not.toContain('abcdefgh12345678');
        expect(res.body.summary.schedules.schedules[0]).toMatchObject({ muse: 'muse-4', enabled: true });
    });

    test('oversize ingest body is 413 and old rows are pruned on write', async () => {
        const { client, pool } = await setup();
        pool.data.ops.push({ id: 1, kind: 'dot', payload: { jobs: [] }, at: new Date(EPOCH - 25 * 3600000) });
        pool.data.ops.push({ id: 2, kind: 'dot', payload: { jobs: [] }, at: new Date(EPOCH) });
        await ingest(client, 'console', 'dot', { jobs: [{ title: 'x'.repeat(70000), status: 'done', at: EPOCH, reply: '' }] })
            .expect(413);
        await ingest(client, 'console', 'dot', { jobs: [] }).expect(201);
        expect(pool.data.ops.some(r => r.id === 1)).toBe(false);
        expect(pool.data.ops.some(r => r.id === 2)).toBe(true);
    });

    test('pruning keeps the latest row of each kind even past 24 hours', async () => {
        const { client, pool } = await setup();
        await ingest(client, 'console', 'schedules',
            { schedules: [{ muse: 'muse-4', name: '蝦皮每小時', enabled: true, lastRunAt: EPOCH }] }).expect(201);
        // 30 hours pass with schedules unchanged (console does not resend); another kind is written.
        for (const r of pool.data.ops) r.at = new Date(EPOCH - 30 * 3600000);
        await ingest(client, 'console', 'verifier', { at: EPOCH, passed: 1, failed: 0, reasons: [] }).expect(201);
        const res = await client.get(API + '/ops/summary').set(auth('muse-5')).expect(200);
        expect(res.body.summary.schedules.schedules[0]).toMatchObject({ muse: 'muse-4', enabled: true });
        expect(res.body.summary.verifier).toMatchObject({ passed: 1, failed: 0 });
    });
});

describe('scam draft evidence image delete', () => {
    const seed = (pool, state) => {
        pool.data.scamCases.set(CASE_ID, { id: CASE_ID, state, details: {} });
        pool.data.scamImages.push({ id: IMAGE_ID, case_id: CASE_ID });
    };
    const del = (client, actor) => client.delete(`/scam-records/api/manage/${CASE_ID}/images/${IMAGE_ID}`).set(auth(actor));

    test('current holder deletes a draft image and the event records who', async () => {
        const { client, pool } = await setup();
        seed(pool, 'draft');
        await del(client, 'muse-5').expect(200);
        expect(pool.data.scamImages).toHaveLength(0);
        expect(pool.data.scamEvents).toEqual([expect.objectContaining(
            { actor: 'muse-5', action: 'image-deleted' })]);
    });

    test('non-holder muse and dot cannot delete; published cannot be deleted even by holder', async () => {
        const { client, pool } = await setup();
        seed(pool, 'draft');
        await del(client, 'muse-6').expect(403);
        await del(client, 'dot').expect(403);
        pool.data.scamCases.get(CASE_ID).state = 'public';
        await del(client, 'muse-5').expect(409);
        await del(client, 'commander').expect(409);
        expect(pool.data.scamImages).toHaveLength(1);
    });
});
