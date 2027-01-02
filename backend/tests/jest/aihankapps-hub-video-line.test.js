/* global describe, test, expect */
'use strict';

const express = require('express');
const request = require('./helpers/local-supertest');
const ops = require('../../aihankapps-hub-ops');
const line = require('../../aihankapps-hub-video-line');
const mailbox = require('../../aihankapps-hub-mailbox');

const SECRET = 'fake-only-jwt-secret-for-video-line-tests', API = '/api/aihankapps/hub';
const EPOCH = Date.parse('2026-12-28T10:00:00Z');
const auth = actor => ({ Authorization: 'Bearer ' + mailbox.passcode(SECRET, actor, '1') });

async function setup() {
    const data = { ops: [] }, seen = [];
    const pool = { query: async (sql, args = []) => {
        sql = sql.replace(/\s+/g, ' ').trim();
        if (sql.startsWith('INSERT INTO aihankapps_hub_ops_ingest')) {
            const row = { id: (data.ops.at(-1)?.id || 0) + 1, kind: args[0], payload: JSON.parse(args[1]), at: args[2] };
            data.ops.push(row); return { rows: [row] };
        }
        if (sql.startsWith('DELETE FROM aihankapps_hub_ops_ingest WHERE kind')) data.ops = data.ops.filter(r => !(r.kind === args[0] && r.id < args[1]));
        if (sql.startsWith('SELECT payload, at FROM aihankapps_hub_ops_ingest')) return { rows: data.ops.filter(r => r.kind === args[0]).slice(-1) };
        return { rows: [] };
    } };
    const app = express(), router = express.Router();
    ops.mount(router, { getPool: () => pool, secret: SECRET, version: '1', disabled: new Set(), now: () => EPOCH, log: { error() {} }, onVideoLine: () => seen.push(1) });
    app.use(API, router);
    return { client: await request(app), data, seen };
}
const delivery = (extra = {}) => ({ id: 13238, filename: '20261226-muse-33-1.mp4', title: '裁判被自己嚇到', uploadedBy: 'muse-33', createdAt: EPOCH - 2 * 86400000,
    url: '/api/aihankapps/hub/tasks/990/attachments/13238', seconds: 10, status: 'uploaded', uploadedAt: EPOCH - 86400000,
    youtubeUrl: 'https://youtube.com/shorts/rlRNMH_NTFc', dropReason: null, ...extra });
const quota = (extra = {}) => ({ generatedAt: '2026-12-28T10:00:00Z', muses: [{ muse: 'muse-13', count7d: 7, seconds7d: 118, unmeasured7d: 0,
    remainingSeconds: 0, remainingSource: 'estimated', remainingClips: 0, recoverAt: '2026-12-28T12:00:00+08:00', recoverSource: 'estimated',
    today: { result: 'rejected', delivered: 0, reason: 'budget_exhausted', at: '2026-12-28T00:47:00Z' }, updatedAt: '2026-12-28T10:00:00Z', ...extra }] });
const body = (extra = {}) => ({ at: EPOCH, deliveries: [delivery()], videoQuota: quota(), reconcile: { at: EPOCH, days: [
    { date: '2026-12-25', recorded: 21, onCard: null, reported: 21, uploaded: 5, reportedUploaded: 5, diff: 0, why: null }] }, ...extra });

describe('video line snapshot (#1284)', () => {
    test('console writes, every hub identity reads the newest one, and the overview is refreshed', async () => {
        const { client, data, seen } = await setup();
        await client.get(API + '/ops/video-line').expect(401);
        expect((await client.get(API + '/ops/video-line').set(auth('muse-6')).expect(200)).body.videoLine).toBe(null);
        await client.post(API + '/ops/ingest/video-line').set(auth('muse-6')).send(body()).expect(403);
        await client.post(API + '/ops/ingest/video-line').set(auth('console')).send(body()).expect(201);
        await client.post(API + '/ops/ingest/video-line').set(auth('console')).send(body({ deliveries: [delivery({ title: '新片名' })] })).expect(201);
        expect(data.ops).toHaveLength(1);
        expect(seen).toHaveLength(2);
        const got = (await client.get(API + '/ops/video-line').set(auth('muse-6')).expect(200)).body.videoLine;
        expect(got.deliveries[0]).toEqual(delivery({ title: '新片名' }));
        expect(got.videoQuota.muses[0]).toMatchObject({ muse: 'muse-13', remainingSource: 'estimated', today: { reason: 'budget_exhausted' } });
        expect(got.ingestedAt).toBe(EPOCH);
        expect(got.generatedAt).toBe('2026-12-28T10:00:00.000Z');
    });

    test('a bad body is refused whole and the good snapshot stays', async () => {
        const { client } = await setup();
        await client.post(API + '/ops/ingest/video-line').set(auth('console')).send(body()).expect(201);
        for (const wrong of [
            { deliveries: [delivery(), delivery()] },                                       // same id twice
            { deliveries: [delivery({ youtubeUrl: null })] },                               // "up" without its link
            { deliveries: [delivery({ youtubeUrl: 'https://evil.example/shorts/abcdefgh' })] },
            { deliveries: [delivery({ url: 'javascript:alert(1)' })] },
            { deliveries: [delivery({ uploadedBy: 'someone' })] },
            { videoQuota: quota({ remainingSource: 'unknown' }) },                          // "unknown" carrying a number
            { videoQuota: quota({ recoverSource: 'unknown' }) },
            { videoQuota: quota({ today: { result: 'rejected', delivered: 0, reason: 'because', at: null } }) },
            { at: null },
        ]) await client.post(API + '/ops/ingest/video-line').set(auth('console')).send(body(wrong)).expect(400);
        expect((await client.get(API + '/ops/video-line').set(auth('dot')).expect(200)).body.videoLine.deliveries).toEqual([delivery()]);
    });

    test('"not meant to be called" and "service error" are their own values, and both screens name them', async () => {
        const { client } = await setup();
        for (const today of [{ result: 'exempt', delivered: 0, reason: null, at: null }, { result: 'rejected', delivered: 0, reason: 'service_error', at: '2026-12-28T11:19:00.000Z' }]) {
            await client.post(API + '/ops/ingest/video-line').set(auth('console')).send(body({ videoQuota: quota({ today }) })).expect(201);
            expect((await client.get(API + '/ops/video-line').set(auth('muse-6')).expect(200)).body.videoLine.videoQuota.muses[0].today).toEqual(today);
        }
        const page = require('fs').readFileSync(require('path').join(__dirname, '../../aihankapps-hub/hub-app.js'), 'utf8');
        expect(page.match(/result === 'exempt'\)? (?:return|\?) '免叫'/g)).toHaveLength(2);
        expect(page.match(/'service_error'\)? (?:return|\?) '(?:叫了，)?服務出錯'/g)).toHaveLength(2);
    });

    test('not known stays null, never 0', () => {
        const q = quota({ seconds7d: null, unmeasured7d: 2, remainingSeconds: null, remainingClips: null, remainingSource: 'unknown', recoverAt: null, recoverSource: 'unknown' });
        const out = line.cleanVideoLine(body({ deliveries: [delivery({ seconds: null, url: null, status: 'waiting', uploadedAt: null, youtubeUrl: null })], videoQuota: q, reconcile: null }));
        expect(out.deliveries[0]).toMatchObject({ seconds: null, url: null, youtubeUrl: null });
        expect(out.videoQuota.muses[0]).toMatchObject({ seconds7d: null, remainingSeconds: null, remainingClips: null, recoverAt: null });
        expect(out.reconcile).toBe(null);
    });

    test('before the first push there is simply nothing yet', async () => {
        const missing = async () => { throw Object.assign(new Error('relation "aihankapps_hub_ops_ingest" does not exist'), { code: '42P01' }); };
        expect(line.TABLE).toBe(ops.OPS_TABLE);
        expect(await line.readLine(missing)).toBe(null);
        await expect(line.readLine(async () => { throw new Error('connection lost'); })).rejects.toThrow('connection lost');
    });
});

describe('#1325 olderTotals 選填欄位', () => {
    test('沒帶當 0，帶了照收，錯型整批擋', () => {
        expect(line.cleanVideoLine(body()).olderTotals).toEqual({ uploaded: 0, waiting: 0, dropped: 0 });
        expect(line.cleanVideoLine(body({ olderTotals: { uploaded: 3, waiting: 2, dropped: 1 } })).olderTotals)
            .toEqual({ uploaded: 3, waiting: 2, dropped: 1 });
        expect(() => line.cleanVideoLine(body({ olderTotals: { uploaded: -1, waiting: 0, dropped: 0 } }))).toThrow('OPS_SHAPE');
        expect(() => line.cleanVideoLine(body({ olderTotals: { uploaded: 1.5, waiting: 0, dropped: 0 } }))).toThrow('OPS_SHAPE');
    });
    test('看板卡 1613：reconcile 每日的 open 要留下來，沒帶是 null、錯型整批擋', () => {
        const withOpen = body({ reconcile: { at: EPOCH, days: [{ date: '2026-12-25', recorded: 21, onCard: null,
            reported: 18, uploaded: 5, reportedUploaded: 5, diff: 3, open: 0, why: '晚交 3 支' }] } });
        expect(line.cleanVideoLine(withOpen).reconcile.days[0].open).toBe(0);
        expect(line.cleanVideoLine(body()).reconcile.days[0].open).toBe(null);
        const badOpen = body({ reconcile: { at: EPOCH, days: [{ date: '2026-12-25', recorded: 21, onCard: null,
            reported: 18, uploaded: 5, reportedUploaded: 5, diff: 3, open: -1, why: null }] } });
        expect(() => line.cleanVideoLine(badOpen)).toThrow('OPS_SHAPE');
    });
    test('GET /ops/video-line 回傳帶 accounting 欄位', async () => {
        const { client } = await setup();
        await client.post(API + '/ops/ingest/video-line').set(auth('console'))
            .send(body({ olderTotals: { uploaded: 3, waiting: 2, dropped: 1 } })).expect(201);
        const got = (await client.get(API + '/ops/video-line').set(auth('muse-6')).expect(200)).body;
        expect(got.videoLine.olderTotals).toEqual({ uploaded: 3, waiting: 2, dropped: 1 });
        expect(got).toHaveProperty('accounting');
        expect(got.videoLine).toHaveProperty('accounting');
    });

    test('#990: the Mac sends how films that are not up yet are sorted; absent stays absent, a wrong one is refused', () => {
        const kinds = { ready: 42, part: 20, judge: 2, expired: 53, unknown: 2, stock: 0, goal: 35 };
        const out = line.cleanVideoLine(body({ kinds: { ...kinds, extra: 1 }, deliveries: [delivery({ kind: 'part' })] }));
        expect(out.kinds).toEqual(kinds);
        expect(out.deliveries[0].kind).toBe('part');
        expect(line.cleanVideoLine(body())).not.toHaveProperty('kinds');
        // a long film that a newer version replaced is its own kind, not a single segment; an older Mac leaves it out
        const old = line.cleanVideoLine(body({ kinds: { ...kinds, old: 1 }, deliveries: [delivery({ kind: 'old' })] }));
        expect(old.kinds).toEqual({ ...kinds, old: 1 });
        expect(old.deliveries[0].kind).toBe('old');
        expect(() => line.cleanVideoLine(body({ kinds: { ...kinds, old: 'x' } }))).toThrow('OPS_SHAPE');
        for (const extra of [{ kinds: { ...kinds, ready: '42' } }, { kinds: { ready: 1 } }, { deliveries: [delivery({ kind: 'other' })] }]) {
            expect(() => line.cleanVideoLine(body(extra))).toThrow('OPS_SHAPE');
        }
        const views = require('../../aihankapps-hub-video-views');
        const base = { rows: [], meta: [], producers: [], today: '2026-12-28', generatedAt: EPOCH, deliveries: out.deliveries };
        expect(views.buildVideoViews({ ...base, kinds }).pipeline.kinds).toEqual(kinds);
        expect(views.buildVideoViews(base).pipeline).not.toHaveProperty('kinds');
    });
});
