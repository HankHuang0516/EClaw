/* global describe, test, expect, jest, afterEach */
'use strict';
// 浪浪地圖照片審核 in the AiHankApps hub (Hank, 2026-12-13): the server part that signs the requests to the Stray Map App
// API (aihankapps-hub-stray-map-review.js) and the page part (aihankapps-hub/hub-stray-map-review.js).
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const express = require('express');
const request = require('./helpers/local-supertest');
const hub = require('../../aihankapps-hub');
const review = require('../../aihankapps-hub-stray-map-review');

const SECRET = 'secret-of-the-hub-for-tests-only-0123456789';
const ORIGIN = 'https://stray-map-api.test';
const API = '/api/aihankapps/hub/stray-map/review';
const ID = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const FLICKR = n => 'https://live.staticflickr.com/65535/' + n + '_abc_b.jpg';

afterEach(() => jest.restoreAllMocks());

// ---- the server part ------------------------------------------------------------------------------------------------
function upstream(status, body, type = 'application/json') {
    const bytes = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    return { ok: status >= 200 && status < 300, status, headers: { get: name => (name.toLowerCase() === 'content-type' ? type : null) },
        body: { async *[Symbol.asyncIterator]() { yield new Uint8Array(bytes); }, cancel: jest.fn(async () => {}) } };
}
function apiPhoto(n, extra = {}) {
    return { id: ID(n), url: FLICKR(n), thumbnailUrl: FLICKR(n).replace('_b.jpg', '_n.jpg'), sourceUrl: 'https://example.test/private-source/' + n,
        storageProvider: 'flickr', storageKey: 'flickr:secret-key-' + n, mimeType: 'image/jpeg', byteSize: 1234, createdAt: '2026-12-12T01:00:00.000Z',
        moderationStatus: 'rejected', reviewedAt: '2026-12-12T01:05:00.000Z', reviewerNote: 'auto:adult_or_sexual_content', hiddenAt: '2026-12-12T01:05:00.000Z',
        removalSource: 'automatic', sensitiveContent: false, sensitiveReason: null, autoModerationModel: 'nsfw', autoModerationScores: { porn: 0.91, sexy: 0.05, neutral: 0.02, other: 5 },
        autoModerationDecision: 'reject', autoModerationReason: 'adult_or_sexual_content', autoModerationAttempts: 1, autoModerationCompletedAt: '2026-12-12T01:05:00.000Z',
        autoModerationLastError: 'stack trace with internals', deletionAt: '2026-12-19T01:05:00.000Z', imageDeleted: false, recordRemoved: false,
        ownerDeviceId: 'device-of-the-poster', animalId: ID(900 + n), type: 'cat', animalStatus: 'stray', condition: 'healthy', description: 'Orange cat',
        city: '台北市', district: '大安區', openReports: 0, appeal: null, ...extra };
}
function directApp(options = {}) {
    const { fetchImpl, limited = () => false, log } = options;
    const secret = Object.hasOwn(options, 'secret') ? options.secret : SECRET;
    const app = express();
    const router = express.Router();
    const logger = log || { log: jest.fn(), error: jest.fn() };
    review.mount(router, { limited, secret, fetchImpl, origin: ORIGIN, log: logger });
    app.use('/api/aihankapps/hub', router);
    return { app, log: logger };
}

// What the App API checks, holding only the public half (the guard in tools/stray-map-rebuild/hub-photo-review.cjs).
function apiAccepts(publicKey, { header, method, target, body = '', now = Date.now() }) {
    const signed = /^v1\.(\d{10})\.([\w-]{22})\.([\w-]{86})$/.exec(String(header));
    const seconds = Math.floor(now / 1000);
    if (!signed || Number(signed[1]) < seconds || Number(signed[1]) > seconds + 120) return false;
    const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKey, 'base64url')]), format: 'der', type: 'spki' });
    const message = ['aihankapps-hub/stray-map-review/v1', method, target, signed[1], signed[2], crypto.createHash('sha256').update(body).digest('hex')].join('\n');
    return crypto.verify(null, Buffer.from(message), key, Buffer.from(signed[3], 'base64url'));
}

describe('stray-map review: the server signs for the hub', () => {
    test('without the secret every route says it is not connected and nothing is sent', async () => {
        for (const secret of [undefined, '', 'short', ' '.repeat(40), 5]) {
            const fetchImpl = jest.fn();
            const { app } = directApp({ secret, fetchImpl });
            const client = await request(app);
            for (const res of [await client.get(API + '/photos'), await client.get(API + '/reports'),
                await client.post(API + '/photos/' + ID(1) + '/decision').send({ action: 'restore' })]) {
                expect(res.status).toBe(503);
                expect(res.body).toEqual({ success: false, error: 'REVIEW_NOT_CONNECTED' });
            }
            expect(fetchImpl).not.toHaveBeenCalled();
            expect(review.publicKey(secret)).toBeNull();
        }
        // the same secret gives the same key on every start, another secret another key
        expect(review.publicKey(SECRET)).toMatch(/^[\w-]{43}$/);
        expect(review.publicKey(SECRET)).toBe(review.publicKey(SECRET));
        expect(review.publicKey(SECRET + 'x')).not.toBe(review.publicKey(SECRET));
    });

    test('the signature is made the one way the App API checks it (the same example is in hub-photo-review.test.cjs)', () => {
        const secret = 'test-vector-secret-for-the-aihankapps-hub-review', now = Date.UTC(2026, 11, 13, 6, 0, 0);
        const key = review.signingKey(secret);
        expect(review.publicKey(secret)).toBe('uoq2NZW97t_7KnzT8MQ9pxxsSdRctr3rwDtKy8QsFUA');
        expect(review.sign(key, 'GET', '/v1/admin/photos?status=rejected&limit=50&offset=0&attached=any', '', now, 'A'.repeat(22)))
            .toBe('v1.1797141660.AAAAAAAAAAAAAAAAAAAAAA.q2fkcnBklGXHIisMtORLMvs2eCVHmbKy2-jF_QVWNspAqxwgWaD6wXWBdU52pmtaCbPp7B8wMjRrksSPC3r2Aw');
        expect(review.sign(key, 'POST', '/v1/admin/photos/' + ID(1) + '/decision', JSON.stringify({ decision: 'restore', note: '是貓' }), now, 'B'.repeat(22)))
            .toBe('v1.1797141660.BBBBBBBBBBBBBBBBBBBBBB.vDPCyvcZKUVKwQEpei1CTqZPUjjDnjBfEZzjpiyob8JXGUma6RGZxumO0rXqNrODHAFhGmyyqzBRTjeTQoW9AA');
    });

    test('a signature holds only for its method, address and body, for a minute, and every request gets a new one', async () => {
        const fetchImpl = jest.fn(async () => upstream(200, { ok: true, moderationStatus: 'approved' }));
        const { app } = directApp({ fetchImpl });
        const client = await request(app);
        for (let i = 0; i < 2; i++) await client.post(API + '/photos/' + ID(1) + '/decision').send({ action: 'restore', note: '是貓' });
        const [[url, init], [, again]] = fetchImpl.mock.calls;
        const key = review.publicKey(SECRET), target = new URL(String(url)).pathname, header = init.headers['X-Hub-Signature'];
        const signed = { header, method: 'POST', target, body: init.body };
        expect(init.body).toBe('{"decision":"restore","note":"是貓"}');
        expect(apiAccepts(key, signed)).toBe(true);
        const [version, expires, nonce, signature] = header.split('.');
        const changed = c => (c === 'A' ? 'B' : 'A');
        for (const other of [{ method: 'GET' }, { target: target.replace(ID(1), ID(2)) }, { body: '{"decision":"approve"}' }, { now: Date.now() + 61000 },
            { header: [version, String(Number(expires) + 1), nonce, signature].join('.') }, { header: [version, expires, changed(nonce[0]) + nonce.slice(1), signature].join('.') },
            { header: [version, expires, nonce, changed(signature[0]) + signature.slice(1)].join('.') }]) {
            expect(apiAccepts(key, { ...signed, ...other })).toBe(false);
        }
        expect(apiAccepts(review.publicKey(SECRET + 'x'), signed)).toBe(false);
        expect(again.headers['X-Hub-Signature'].split('.')[2]).not.toBe(nonce);
    });

    test('a list is read with the hub signature, a device id of its own and no redirects; only what the review needs comes back', async () => {
        const fetchImpl = jest.fn(async () => upstream(200, {
            counts: { pending: 14, pendingUnattached: 9, approved: 1234, rejected: 31 },
            photos: [apiPhoto(1), apiPhoto(2, { url: 'https://evil.test/x.jpg', thumbnailUrl: 'javascript:alert(1)', animalId: null }),
                apiPhoto(3, { appeal: { id: ID(77), status: 'open', message: 'It is my cat', createdAt: '2026-12-12T02:00:00.000Z', dueAt: '2026-12-15T02:00:00.000Z', alertStatus: 'sent', alertLastError: null } })],
        }));
        const { app } = directApp({ fetchImpl });
        const res = await (await request(app)).get(API + '/photos?status=pending&offset=50');
        expect(res.status).toBe(200);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const [url, init] = fetchImpl.mock.calls[0];
        expect(String(url)).toBe(ORIGIN + '/v1/admin/photos?status=pending&limit=50&offset=50&attached=yes');
        expect(init.method).toBe('GET');
        expect(init.redirect).toBe('error');
        expect(apiAccepts(review.publicKey(SECRET), { header: init.headers['X-Hub-Signature'], method: 'GET', target: '/v1/admin/photos?status=pending&limit=50&offset=50&attached=yes' })).toBe(true);
        expect(Object.keys(init.headers).filter(name => /token|key|auth/i.test(name))).toEqual([]);
        expect(init.headers['X-Device-Id']).toMatch(/^[0-9a-f-]{36}$/);
        expect(init.body).toBeUndefined();
        // waiting counts only the photos on a record; the others are counted apart
        expect(res.body.counts).toEqual({ waiting: 5, unattached: 9, approved: 1234, rejected: 31 });
        expect(res.body.hasNext).toBe(false);
        const [first, second, third] = res.body.rows;
        expect(first).toEqual({ id: ID(1), status: 'rejected', createdAt: '2026-12-12T01:00:00.000Z', reviewedAt: '2026-12-12T01:05:00.000Z',
            reviewerNote: 'auto:adult_or_sexual_content', hidden: true, removedBy: 'automatic', autoDecision: 'reject', autoReason: 'adult_or_sexual_content',
            autoScores: { porn: 0.91, sexy: 0.05, neutral: 0.02 }, sensitive: false, description: 'Orange cat', type: 'cat', city: '台北市', district: '大安區',
            openReports: 0, attached: true, recordRemoved: false, deletionAt: '2026-12-19T01:05:00.000Z', imageDeleted: false,
            image: FLICKR(1), thumb: FLICKR(1).replace('_b.jpg', '_n.jpg'), appeal: null, checkedBy: null, workerNote: null });
        expect(second.image).toBeNull();
        expect(second.thumb).toBeNull();
        expect(second.attached).toBe(false);
        expect(third.appeal).toEqual({ id: ID(77), status: 'open', message: 'It is my cat', createdAt: '2026-12-12T02:00:00.000Z', dueAt: '2026-12-15T02:00:00.000Z' });
        const text = JSON.stringify(res.body);
        for (const secret of [SECRET, init.headers['X-Hub-Signature'], 'device-of-the-poster', 'secret-key', 'private-source', 'stack trace', 'flickr:']) expect(text).not.toContain(secret);
        // the other tabs read every photo of their status
        await (await request(app)).get(API + '/photos?status=rejected');
        expect(String(fetchImpl.mock.calls[1][0])).toBe(ORIGIN + '/v1/admin/photos?status=rejected&limit=50&offset=0&attached=any');
    });

    test('a photo the Mac worker decided is marked so, with its one-line reason and nothing else of the audit log', () => {
        const decided = review.photoRow(apiPhoto(5, { autoModerationModel: 'mac-worker:minimax-vision', workerNote: '一隻橘貓，只有動物' + 'x'.repeat(300) }));
        expect(decided.checkedBy).toBe('mac');
        expect(decided.workerNote).toBe(('一隻橘貓，只有動物' + 'x'.repeat(300)).slice(0, 200));
        for (const extra of [{ autoModerationModel: 'mac-worker-like', workerNote: 5 }, { autoModerationModel: null }, { autoModerationModel: 'nsfwjs-mobilenet-v2-4.4.0' }]) {
            const other = review.photoRow(apiPhoto(6, extra));
            expect([other.checkedBy, other.workerNote]).toEqual([null, null]);
        }
    });

    test('only Flickr photo addresses reach the page', () => {
        expect(review.image(FLICKR(1))).toBe(FLICKR(1));
        for (const bad of ['http://live.staticflickr.com/65535/1_a_b.jpg', 'https://live.staticflickr.com.evil.test/65535/1_a_b.jpg', 'https://user:pw@live.staticflickr.com/65535/1_a_b.jpg',
            FLICKR(1) + '?x=1', FLICKR(1) + '#x', 'https://live.staticflickr.com/65535/1_a_b.svg', 'https://live.staticflickr.com/a/../1.jpg', 'javascript:alert(1)', null, 5]) {
            expect(review.image(bad)).toBeNull();
        }
    });

    test('a full page says there may be more; requests the page did not make are refused before anything is sent', async () => {
        const fetchImpl = jest.fn(async () => upstream(200, { counts: {}, photos: Array.from({ length: 50 }, (_, i) => apiPhoto(i + 1)) }));
        const { app } = directApp({ fetchImpl });
        const client = await request(app);
        const res = await client.get(API + '/photos?status=approved');
        expect(res.body.hasNext).toBe(true);
        expect(res.body.counts).toEqual({ waiting: null, unattached: null, approved: null, rejected: null });
        fetchImpl.mockClear();
        for (const url of ['/photos?status=hidden', '/photos?offset=abc', '/photos?offset=5001', '/photos?status=pending&attached=no', '/photos?status=pending&status=approved', '/reports?x=1']) {
            const bad = await client.get(API + url);
            expect([url, bad.status, bad.body.error]).toEqual([url, 400, 'INVALID_REVIEW_REQUEST']);
        }
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    test('what the App API answers becomes a plain outcome; the secret is never part of it', async () => {
        const cases = [
            [upstream(401, { error: 'admin_unauthorized' }), 502, 'REVIEW_KEY_REFUSED'],
            [upstream(503, { error: 'admin_disabled' }), 502, 'REVIEW_KEY_REFUSED'],
            [upstream(429, { error: 'rate_limited' }), 429, 'REVIEW_BUSY'],
            [upstream(500, { error: 'internal_error' }), 502, 'REVIEW_UNAVAILABLE'],
            [upstream(200, '<html>maintenance</html>', 'text/html'), 502, 'REVIEW_UNAVAILABLE'],
            [upstream(200, '{"photos": [', 'application/json'), 502, 'REVIEW_UNAVAILABLE'],
            [upstream(200, { photos: [{ id: 'not-a-uuid' }] }), 502, 'REVIEW_UNAVAILABLE'],
            [upstream(200, 'x'.repeat(2 * 1024 * 1024 + 10), 'application/json'), 502, 'REVIEW_UNAVAILABLE'],
        ];
        for (const [answer, status, error] of cases) {
            const { app, log } = directApp({ fetchImpl: async () => answer });
            const res = await (await request(app)).get(API + '/photos');
            expect([res.status, res.body.error]).toEqual([status, error]);
            if (status === 429) expect(res.headers['retry-after']).toBe('60');
            expect(JSON.stringify(res.body) + JSON.stringify(res.headers) + JSON.stringify(log.error.mock.calls)).not.toContain(SECRET);
        }
        const { app } = directApp({ fetchImpl: async () => { throw new Error('socket hang up'); } });
        const res = await (await request(app)).get(API + '/photos');
        expect([res.status, res.body.error]).toEqual([502, 'REVIEW_UNAVAILABLE']);
    });

    test('a decision is checked here, sent once, and its outcome is never guessed', async () => {
        const fetchImpl = jest.fn(async () => upstream(200, { ok: true, moderationStatus: 'approved' }));
        const { app } = directApp({ fetchImpl });
        const client = await request(app);
        const ok = await client.post(API + '/photos/' + ID(1) + '/decision').send({ action: 'restore' });
        expect(ok.status).toBe(200);
        expect(ok.body).toEqual({ success: true, status: 'approved' });
        const [url, init] = fetchImpl.mock.calls[0];
        expect(String(url)).toBe(ORIGIN + '/v1/admin/photos/' + ID(1) + '/decision');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body)).toEqual({ decision: 'restore' });
        await client.post(API + '/photos/' + ID(1) + '/decision').send({ action: 'reject', note: '  不是動物照片  ' });
        expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ decision: 'reject', note: '不是動物照片' });
        fetchImpl.mockClear();
        const refused = [
            [ID(1), { action: 'reject' }], [ID(1), { action: 'hide', note: '   ' }], [ID(1), { action: 'restore', note: 'x'.repeat(201) }],
            [ID(1), { action: 'delete' }], [ID(1), { action: 'approve', targetId: ID(2) }], [ID(1), ['restore']], ['not-a-uuid', { action: 'approve' }],
        ];
        for (const [id, body] of refused) {
            const res = await client.post(API + '/photos/' + id + '/decision').send(body);
            expect([res.status, res.body.error]).toEqual([400, 'INVALID_REVIEW_REQUEST']);
        }
        for (const res of [await client.post(API + '/photos/' + ID(1) + '/decision').set('Content-Type', 'application/json').send('{"action":'),
            await client.post(API + '/photos/' + ID(1) + '/decision').set('Content-Type', 'text/plain').send('{"action":"approve"}'),
            await client.post(API + '/photos/' + ID(1) + '/decision?x=1').send({ action: 'approve' }),
            await client.post(API + '/photos/' + ID(1) + '/decision').send({ action: 'approve', note: 'y'.repeat(5000) })]) {
            expect([res.status, res.body.error]).toEqual([400, 'INVALID_REVIEW_REQUEST']);
        }
        expect(fetchImpl).not.toHaveBeenCalled();
        // the App API declines: the reason it gives is passed on
        fetchImpl.mockImplementation(async () => upstream(409, { error: 'photo_image_deleted' }));
        const declined = await client.post(API + '/photos/' + ID(1) + '/decision').send({ action: 'restore' });
        expect([declined.status, declined.body]).toEqual([409, { success: false, error: 'REVIEW_DECLINED', reason: 'photo_image_deleted' }]);
        fetchImpl.mockImplementation(async () => upstream(409, { error: 'something_new' }));
        expect((await client.post(API + '/photos/' + ID(1) + '/decision').send({ action: 'restore' })).body).toEqual({ success: false, error: 'REVIEW_DECLINED' });
        // no answer: the page has to look, nothing is sent again here
        fetchImpl.mockClear();
        fetchImpl.mockImplementation(async () => { throw new Error('timeout'); });
        const unknown = await client.post(API + '/photos/' + ID(1) + '/decision').send({ action: 'restore' });
        expect([unknown.status, unknown.body.error]).toEqual([502, 'REVIEW_OUTCOME_UNKNOWN']);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        fetchImpl.mockImplementation(async () => upstream(200, { ok: true, moderationStatus: 'pending' }));
        expect((await client.post(API + '/photos/' + ID(1) + '/decision').send({ action: 'restore' })).body.error).toBe('REVIEW_OUTCOME_UNKNOWN');
    });

    test('keeping an appeal turned down needs a reason; accepting one is a restore', async () => {
        const fetchImpl = jest.fn(async () => upstream(200, { ok: true, status: 'rejected' }));
        const { app } = directApp({ fetchImpl });
        const client = await request(app);
        expect((await client.post(API + '/appeals/' + ID(77) + '/decision').send({ action: 'reject' })).status).toBe(400);
        expect((await client.post(API + '/appeals/' + ID(77) + '/decision').send({ action: 'approve', note: 'ok' })).status).toBe(400);
        expect(fetchImpl).not.toHaveBeenCalled();
        const res = await client.post(API + '/appeals/' + ID(77) + '/decision').send({ action: 'reject', note: '照片看不清楚' });
        expect(res.body).toEqual({ success: true });
        expect(String(fetchImpl.mock.calls[0][0])).toBe(ORIGIN + '/v1/admin/photo-appeals/' + ID(77) + '/decision');
        expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ decision: 'reject', note: '照片看不清楚' });
    });

    test('reports: only the open ones are listed; a decision reads the report again and takes its target from the App API', async () => {
        const report = (n, extra = {}) => ({ id: ID(n), targetType: 'photo', targetId: ID(500 + n), targetDeviceId: 'device-x', reason: 'obscene', details: 'bad', status: 'open',
            createdAt: '2026-12-12T01:00:00.000Z', dueAt: '2026-12-13T01:00:00.000Z', overdue: false, targetSummary: 'A cat', targetImageUrl: FLICKR(n),
            targetRemoved: false, targetAuthorBanned: false, alertStatus: 'sent', moderatorNote: 'internal', ...extra });
        const reports = [report(1), report(2, { status: 'resolved' }), report(3, { status: 'reviewing', targetImageUrl: 'https://evil.test/x.png' })];
        const fetchImpl = jest.fn(async url => (String(url).endsWith('/v1/admin/reports')
            ? upstream(200, { counts: { open: 1, reviewing: 1, overdue: 0, resolved: 1 }, reports })
            : upstream(200, { ok: true })));
        const { app } = directApp({ fetchImpl });
        const client = await request(app);
        const list = await client.get(API + '/reports');
        expect(list.body.counts).toEqual({ open: 1, reviewing: 1, overdue: 0, resolved: 1 });
        expect(list.body.rows.map(r => r.id)).toEqual([ID(1), ID(3)]);
        expect(list.body.rows[1].image).toBeNull();
        expect(JSON.stringify(list.body)).not.toMatch(/device-x|internal|targetId/);
        fetchImpl.mockClear();
        expect((await client.post(API + '/reports/' + ID(1) + '/decision').send({ action: 'remove' })).status).toBe(400);
        expect(fetchImpl).not.toHaveBeenCalled();
        const done = await client.post(API + '/reports/' + ID(1) + '/decision').send({ action: 'remove_and_ban', note: '不雅或暴力內容' });
        expect(done.body).toEqual({ success: true });
        expect(String(fetchImpl.mock.calls[1][0])).toBe(ORIGIN + '/v1/admin/action');
        expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ reportId: ID(1), targetId: ID(501), targetType: 'photo', action: 'remove_and_ban', notes: '不雅或暴力內容' });
        fetchImpl.mockClear();
        const closed = await client.post(API + '/reports/' + ID(2) + '/decision').send({ action: 'dismiss' });
        expect([closed.status, closed.body.reason]).toEqual([409, 'report_closed']);
        const gone = await client.post(API + '/reports/' + ID(9) + '/decision').send({ action: 'dismiss' });
        expect([gone.status, gone.body.reason]).toEqual([404, 'target_not_found']);
        expect(fetchImpl.mock.calls.every(([url]) => String(url).endsWith('/v1/admin/reports'))).toBe(true);
    });

    test('the hub rate limit is asked first; a busy hub sends nothing', async () => {
        const fetchImpl = jest.fn();
        const { app } = directApp({ fetchImpl, limited: () => true });
        const res = await (await request(app)).post(API + '/photos/' + ID(1) + '/decision').send({ action: 'restore' });
        expect([res.status, res.body.error, res.headers['retry-after']]).toEqual([429, 'REVIEW_BUSY', '60']);
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(() => review.mount(express.Router(), { secret: SECRET })).toThrow('rate limit');
    });

    test('only the three decision addresses count as writes', () => {
        for (const kind of ['photos', 'appeals', 'reports']) expect(review.canWrite('/stray-map/review/' + kind + '/' + ID(1) + '/decision')).toBe(true);
        for (const p of ['/stray-map/review/photos', '/stray-map/review/photos/' + ID(1), '/stray-map/review/photos/x/decision', '/stray-map/review/users/' + ID(1) + '/decision',
            '/stray-map/review/photos/' + ID(1) + '/decision/', '/mutes', '/x/stray-map/review/photos/' + ID(1) + '/decision']) expect(review.canWrite(p)).toBe(false);
    });
});

describe('stray-map review: inside the hub', () => {
    function hubApp(fetchImpl, secret = SECRET) {
        const app = express();
        const authMiddleware = (req, res, next) => {
            const who = req.get('x-test-user');
            if (!['admin', 'member'].includes(who)) return res.status(401).json({ success: false, error: 'Not authenticated' });
            req.user = { userId: who };
            next();
        };
        const adminMiddleware = (req, res, next) => (req.user.userId === 'admin' ? next() : res.status(403).json({ success: false, error: 'Admin access required' }));
        const routers = hub.createRouters({ authMiddleware, adminMiddleware, getPool: () => null, getAuthPool: () => null, isReady: () => true,
            portfolioDir: fs.mkdtempSync(path.join(os.tmpdir(), 'hub-review-')), strayMapSigningSecret: secret, fetchStrayMapReview: fetchImpl });
        app.use('/AiHankApps/hub', hub.privateHeaders, (req, res) => routers.page(req, res, () => res.status(404).end()));
        app.use('/api/aihankapps/hub', routers.api);
        return app;
    }

    test('only an administrator reads, and only the hub page itself decides', async () => {
        const fetchImpl = jest.fn(async url => (String(url).includes('/decision') ? upstream(200, { ok: true, moderationStatus: 'approved' }) : upstream(200, { counts: {}, photos: [] })));
        const client = await request(hubApp(fetchImpl));
        expect((await client.get(API + '/photos')).status).toBe(401);
        expect((await client.get(API + '/photos').set('x-test-user', 'member')).status).toBe(403);
        expect((await client.get(API + '/photos').set('x-test-user', 'admin').set('Origin', 'https://evil.test')).status).toBe(403);
        const read = await client.get(API + '/photos').set('x-test-user', 'admin');
        expect(read.status).toBe(200);
        expect(read.headers['cache-control']).toContain('no-store');
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const decide = (origin, who = 'admin', url = API + '/photos/' + ID(1) + '/decision') => {
            const req = client.post(url).set('x-test-user', who);
            return (origin ? req.set('Origin', origin) : req).send({ action: 'restore' });
        };
        expect((await decide(null)).status).toBe(403);
        expect((await decide('https://evil.test')).status).toBe(403);
        expect((await decide('https://eclawbot.com', 'member')).status).toBe(403);
        expect((await decide('https://eclawbot.com', 'admin', API + '/photos/' + ID(1))).status).toBe(405);
        expect((await decide('https://eclawbot.com', 'admin', API + '/photos/not-a-uuid/decision')).status).toBe(405);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const ok = await decide('https://www.eclawbot.com');
        expect([ok.status, ok.body]).toEqual([200, { success: true, status: 'approved' }]);
        expect(JSON.stringify(ok.headers) + JSON.stringify(ok.body)).not.toContain(SECRET);
        expect(fetchImpl.mock.calls[1][1].headers['X-Hub-Signature']).toMatch(/^v1\.\d{10}\.[\w-]{22}\.[\w-]{86}$/);
    });

    test('the page files are served to an administrator, and the page holds no key and no outside address', async () => {
        const client = await request(hubApp(jest.fn()));
        for (const [file, type] of [['hub-stray-map-review.js', 'text/javascript'], ['hub-stray-map-review.css', 'text/css']]) {
            expect((await client.get('/AiHankApps/hub/' + file)).status).toBe(401);
            const res = await client.get('/AiHankApps/hub/' + file).set('x-test-user', 'admin');
            expect(res.status).toBe(200);
            expect(res.headers['content-type']).toContain(type);
        }
        const page = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-stray-map-review.js'), 'utf8');
        expect(page).not.toMatch(/https?:\/\//);
        expect(page).not.toMatch(/admin-token|X-Admin|X-Hub|localStorage|sessionStorage|innerHTML\s*\+=/i);
        expect(page).toContain("const API = '/api/aihankapps/hub/stray-map/review';");
    });

    test('the hub page shows the review on the Stray Map page and holds its background redraw while a review is going on', () => {
        const app = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-app.js'), 'utf8');
        const index = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
        expect(app).toContain("(a.key === 'stray-map' && window.HubStrayMapReview ? '<div id=\"sm-review\"></div>' : '')");
        expect(app).toMatch(/const review = window\.HubStrayMapReview\.mount\(smr\);\s+disposeStrayReview = \(\) => review\.destroy\(\);/);
        expect(app).toMatch(/disposeStrayReview\(\);\s+disposeStrayReview = \(\) => \{\};\s+V\.destroyAll\(\);/);
        expect(app).toContain('window.HubStrayMapReview && window.HubStrayMapReview.reviewing()');
        expect(index).toContain('strayMapSigningSecret: process.env.JWT_SECRET,');
        expect(index).not.toContain('STRAY_MAP_ADMIN_TOKEN');
    });
});

// ---- the page part --------------------------------------------------------------------------------------------------
const source = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-stray-map-review.js'), 'utf8');
const decode = s => s.replace(/&(?:amp|lt|gt|quot|#39);/g, e => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }[e]));

// Only the DOM the page part uses: parsed markup, compound and descendant selectors, :not(:disabled), bubbling events.
function fakeDom(lang) {
    const document = { activeElement: null };
    const VOID = new Set(['input', 'img', 'br', 'hr', 'meta', 'link']);
    function compound(sel) {
        const out = { tag: null, classes: [], id: null, attrs: [], enabled: false };
        let s = sel, m;
        if ((m = /^[a-z][\w-]*/i.exec(s))) { out.tag = m[0].toUpperCase(); s = s.slice(m[0].length); }
        while (s) {
            if ((m = /^\.([\w-]+)/.exec(s))) out.classes.push(m[1]);
            else if ((m = /^#([\w-]+)/.exec(s))) out.id = m[1];
            else if ((m = /^\[([^=\]]+)(?:="([^"]*)")?\]/.exec(s))) out.attrs.push([m[1], m[2]]);
            else if ((m = /^:not\(:disabled\)/.exec(s))) out.enabled = true;
            else throw new Error('Unsupported selector in the fake DOM: ' + sel);
            s = s.slice(m[0].length);
        }
        return out;
    }
    class ClassList {
        constructor(el) { this.el = el; }
        get list() { return (this.el.attrs.class || '').split(/\s+/).filter(Boolean); }
        add(c) { if (!this.contains(c)) this.el.attrs.class = this.list.concat(c).join(' '); }
        remove(c) { this.el.attrs.class = this.list.filter(x => x !== c).join(' '); }
        contains(c) { return this.list.includes(c); }
    }
    class Element {
        constructor(tag, opening) {
            this.tag = tag.toLowerCase();
            this.parts = [];
            this.attrs = {};
            this.parentElement = null;
            this.listeners = new Map();
            this.classList = new ClassList(this);
            for (const m of (opening || '').replace(/^<[^\s>]+/, '').matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
                this.attrs[m[1]] = decode(m[2] ?? m[3] ?? m[4] ?? '');
            }
        }
        get tagName() { return this.tag.toUpperCase(); }
        get dataset() {
            return Object.fromEntries(Object.entries(this.attrs).filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()), v]));
        }
        flag(name, on) { if (on) this.attrs[name] = ''; else delete this.attrs[name]; }
        get disabled() { return Object.hasOwn(this.attrs, 'disabled'); }
        set disabled(v) { this.flag('disabled', v); }
        get hidden() { return Object.hasOwn(this.attrs, 'hidden'); }
        set hidden(v) { this.flag('hidden', v); }
        get checked() { return this.checkedValue ?? Object.hasOwn(this.attrs, 'checked'); }
        set checked(v) { this.checkedValue = v; }
        // Jest sends a failure's values to its parent process as JSON (workerIdleMemoryLimit keeps workers on).
        toJSON() { return this.opening; }
        get className() { return this.attrs.class || ''; }
        set className(v) { this.attrs.class = String(v); }
        get title() { return this.attrs.title || ''; }
        set title(v) { this.attrs.title = String(v); }
        get src() { return this.attrs.src || ''; }
        get id() { return this.attrs.id || ''; }
        setAttribute(k, v) { this.attrs[k] = String(v); }
        getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
        hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
        removeAttribute(k) { delete this.attrs[k]; }
        get isConnected() { return this.parentElement ? this.parentElement.isConnected : this.connected === true; }
        get children() { return this.parts.filter(p => p instanceof Element); }
        get opening() { return '<' + this.tag + Object.entries(this.attrs).map(([k, v]) => ' ' + k + '="' + String(v).replace(/"/g, '&quot;') + '"').join('') + '>'; }
        get innerHTML() { return this.parts.map(p => (typeof p === 'string' ? p : p.outerHTML)).join(''); }
        get outerHTML() { return this.opening + (VOID.has(this.tag) ? '' : this.innerHTML + '</' + this.tag + '>'); }
        set outerHTML(html) {
            const holder = new Element('div'); holder.innerHTML = html;
            const parent = this.parentElement, at = parent.parts.indexOf(this);
            holder.children.forEach(c => { c.parentElement = parent; });
            parent.parts.splice(at, 1, ...holder.parts);
            this.parentElement = null;
        }
        get textContent() { return this.parts.map(p => (typeof p === 'string' ? decode(p) : p.textContent)).join(''); }
        appendChild(child) { child.remove(); child.parentElement = this; this.parts.push(child); return child; }
        remove() { if (this.parentElement) this.parentElement.parts = this.parentElement.parts.filter(p => p !== this); this.parentElement = null; }
        replaceWith(other) {
            other.remove();
            const parent = this.parentElement;
            parent.parts.splice(parent.parts.indexOf(this), 1, other);
            other.parentElement = parent;
            this.parentElement = null;
        }
        set innerHTML(html) {
            this.children.forEach(c => { c.parentElement = null; });
            this.parts = [];
            const stack = [this];
            for (const token of String(html).match(/<\/?[a-z][^>]*>|[^<]+|</gi) || []) {
                if (token.startsWith('</')) { if (stack.length > 1) stack.pop(); continue; }
                const start = /^<([a-z][\w-]*)/i.exec(token);
                if (!start) { stack.at(-1).parts.push(token); continue; }
                const child = new Element(start[1], token);
                child.parentElement = stack.at(-1);
                child.parentElement.parts.push(child);
                if (!VOID.has(child.tag)) stack.push(child);
            }
        }
        matchesCompound(c) {
            if (c.tag && this.tagName !== c.tag) return false;
            if (c.id && this.attrs.id !== c.id) return false;
            if (c.classes.some(x => !this.classList.contains(x))) return false;
            if (c.attrs.some(([k, v]) => !Object.hasOwn(this.attrs, k) || (v !== undefined && this.attrs[k] !== v))) return false;
            return !(c.enabled && this.disabled);
        }
        matches(selector) { return this.matchesCompound(compound(selector)); }
        querySelectorAll(selector) {
            const groups = selector.split(',').map(s => s.trim().split(/\s+/).map(compound));
            const all = [];
            const visit = node => node.children.forEach(child => {
                if (groups.some(parts => {
                    if (!child.matchesCompound(parts.at(-1))) return false;
                    let up = child.parentElement;
                    for (let i = parts.length - 2; i >= 0; i--) {
                        while (up && up !== this && !up.matchesCompound(parts[i])) up = up.parentElement;
                        if (!up || up === this) return false;
                        up = up.parentElement;
                    }
                    return true;
                })) all.push(child);
                visit(child);
            });
            visit(this);
            return all;
        }
        querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
        closest(selector) { const c = compound(selector); let at = this; while (at && !at.matchesCompound(c)) at = at.parentElement; return at || null; }
        contains(node) { while (node) { if (node === this) return true; node = node.parentElement; } return false; }
        addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); }
        removeEventListener(type, fn) { if (this.listeners.has(type)) this.listeners.get(type).delete(fn); }
        focus() { document.activeElement = this; }
    }
    // Bubbles from the target up, like the browser, until a listener stops it.
    function dispatch(target, type, init = {}) {
        let stopped = false;
        const event = { type, target, preventDefault: jest.fn(), stopPropagation: () => { stopped = true; }, ...init };
        for (let at = target; at && !stopped; at = at.parentElement) for (const fn of at.listeners.get(type) || []) fn(event);
        return event;
    }
    const root = new Element('html'); root.connected = true;
    const body = new Element('body'); root.appendChild(body);
    document.documentElement = { lang, classList: new ClassList({ attrs: {} }) };
    document.body = body;
    document.createElement = tag => new Element(tag);
    const popListeners = new Set();
    const history = {
        entries: [null], get state() { return this.entries.at(-1); },
        pushState: jest.fn(function (state) { this.entries.push(state); }),
        back: jest.fn(function () { setImmediate(() => { if (this.entries.length > 1) this.entries.pop(); popListeners.forEach(fn => fn({ state: this.state })); }); }),
    };
    const window = {
        addEventListener: (type, fn) => { if (type === 'popstate') popListeners.add(fn); },
        removeEventListener: (type, fn) => { if (type === 'popstate') popListeners.delete(fn); },
    };
    return { document, body, history, window, dispatch, popListeners, Element };
}

// A DOM element as plain text, so a failure can be reported (the fake elements point at each other).
const who = el => (el ? el.opening : null);
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };
const reply = (body, status = 200) => ({ status, json: async () => body });
function row(n, extra = {}) {
    return { id: ID(n), status: 'rejected', createdAt: '2026-12-12T01:00:00.000Z', reviewedAt: '2026-12-12T01:05:00.000Z', reviewerNote: 'auto:adult_or_sexual_content',
        hidden: true, removedBy: 'automatic', autoDecision: 'reject', autoReason: 'adult_or_sexual_content', autoScores: { porn: 0.93, sexy: 0.04, neutral: 0.01 },
        sensitive: false, description: '橘貓 ' + n, type: 'cat', city: '台北市', district: '大安區', openReports: 0, attached: true, recordRemoved: false,
        deletionAt: '2099-12-19T01:05:00.000Z', imageDeleted: false, image: FLICKR(n), thumb: FLICKR(n), appeal: null, ...extra };
}
// A stand-in for the hub's review API: lists, decisions, and one-off answers a test puts in front.
function fakeApi(init = {}) {
    const s = { rejected: [], pending: [], approved: [], unattached: 0, reports: [], resolved: 0, posts: [], gets: [], once: [], ...init };
    const list = status => s[status];
    s.answer = async (url, options = {}) => {
        if (!url.startsWith('/api/aihankapps/hub/stray-map/review/')) throw new Error('Unexpected address ' + url);
        const u = new URL(url, 'https://eclawbot.com'), route = u.pathname.slice(API.length);
        const body = options.body ? JSON.parse(options.body) : null;
        if (options.method === 'POST') s.posts.push({ route, body }); else s.gets.push(route + u.search);
        const i = s.once.findIndex(o => o.method === (options.method || 'GET') && o.route.test(route));
        if (i >= 0) { const o = s.once.splice(i, 1)[0]; if (o.apply) o.apply(); if (o.reply) return o.reply; }
        if (route === '/photos') {
            const status = u.searchParams.get('status'), offset = Number(u.searchParams.get('offset') || 0), rows = list(status).slice(offset, offset + 50);
            return reply({ success: true, counts: { waiting: s.pending.length, unattached: s.unattached, approved: s.approved.length, rejected: s.rejected.length }, hasNext: rows.length === 50, rows });
        }
        if (route === '/reports') {
            return reply({ success: true, counts: { open: s.reports.filter(r => r.status === 'open').length, reviewing: s.reports.filter(r => r.status === 'reviewing').length,
                overdue: s.reports.filter(r => r.overdue).length, resolved: s.resolved }, rows: s.reports });
        }
        let m;
        if ((m = /^\/photos\/([^/]+)\/decision$/.exec(route))) {
            const moves = { restore: ['rejected', 'approved'], approve: ['pending', 'approved'], reject: ['pending', 'rejected'], hide: ['approved', 'rejected'] }[body.action];
            const from = list(moves[0]), at = from.findIndex(p => p.id === m[1]);
            if (at < 0) return reply({ success: false, error: 'REVIEW_DECLINED', reason: 'photo_review_conflict' }, 409);
            list(moves[1]).push(from.splice(at, 1)[0]);
            return reply({ success: true, status: moves[1] });
        }
        if ((m = /^\/appeals\/([^/]+)\/decision$/.exec(route))) {
            const photo = s.rejected.find(p => p.appeal && p.appeal.id === m[1]);
            photo.appeal = { ...photo.appeal, status: 'rejected' };
            return reply({ success: true });
        }
        if ((m = /^\/reports\/([^/]+)\/decision$/.exec(route))) {
            s.reports = s.reports.filter(r => r.id !== m[1]); s.resolved++;
            return reply({ success: true });
        }
        throw new Error('Unexpected route ' + route);
    };
    return s;
}
function boot(api, lang = 'zh-Hant') {
    const dom = fakeDom(lang);
    const waits = [];
    const fetch = jest.fn((url, options) => api.answer(url, options));
    const context = { window: dom.window, document: dom.document, history: dom.history, fetch,
        setTimeout: (fn, ms) => { waits.push(ms); return setImmediate(fn); }, clearTimeout: handle => clearImmediate(handle) };
    vm.runInNewContext(source, context);
    const host = dom.document.createElement('div');
    dom.body.appendChild(host);
    const panel = dom.window.HubStrayMapReview.mount(host);
    const r = { ...dom, host, panel, fetch, waits, api, Review: dom.window.HubStrayMapReview };
    r.text = () => r.host.textContent.replace(/\s+/g, ' ');
    r.$ = sel => r.host.querySelector(sel);
    r.$$ = sel => r.host.querySelectorAll(sel);
    // Like Chrome, a pressed button takes the focus first.
    r.click = el => { if (!el) throw new Error('nothing to click'); if (el.tagName === 'BUTTON') el.focus(); return dom.dispatch(el, 'click'); };
    r.button = (action, id) => r.host.querySelector('[data-smr="act"][data-action="' + action + '"]' + (id ? '[data-id="' + id + '"]' : ''));
    r.tab = name => r.host.querySelector('[data-smr="tab"][data-tab="' + name + '"]');
    r.load = (id, ok = true) => {
        const img = r.host.querySelector('img[data-smr-img][data-id="' + id + '"]');
        img.naturalWidth = ok ? 800 : 0;
        dom.dispatch(img, ok ? 'load' : 'error');
    };
    r.loadAll = () => r.$$('img[data-smr-img]').forEach(img => r.load(img.dataset.id));
    return r;
}

describe('stray-map review page: what it shows', () => {
    test('nothing waiting and no reports: it opens on the turned-down photos, with counts that match the lists', async () => {
        const api = fakeApi({ rejected: [row(1), row(2, { removedBy: 'moderator', reviewerNote: '照片看不清楚', autoReason: null }), row(3, { autoReason: 'processing_failed' })],
            approved: [row(4, { status: 'approved' })], unattached: 7 });
        const r = boot(api);
        await flush();
        expect(r.tab('rejected').attrs['aria-pressed']).toBe('true');
        expect(r.tab('rejected').textContent).toBe('沒通過3');
        expect(r.tab('pending').textContent).toBe('待審0');
        expect(r.tab('approved').textContent).toBe('已通過1');
        expect(r.tab('reports').textContent).toBe('檢舉0');
        expect(r.text()).toContain('目前沒有待審的照片或檢舉。沒通過的照片在刪除前都能到「沒通過」改成通過。');
        expect(r.text()).toContain('沒通過的照片在判定 7 天後刪除，刪除前都能改成通過；自動判定可能誤判。');
        expect(r.$$('.smr-item').length).toBe(3);
        expect(r.text()).toContain('自動判定疑似色情（色情 93%）');
        expect(r.text()).toContain('人工判定沒通過');
        expect(r.text()).toContain('原因：照片看不清楚');
        expect(r.text()).toContain('自動檢查讀不到這張照片');
        expect(r.text()).toContain('貓・台北市大安區');
        expect(r.text()).not.toMatch(/重試|稍後再試|再試一次/);
        expect(api.gets).toEqual(['/photos?status=pending&offset=0', '/reports', '/photos?status=rejected&offset=0']);
        // the next visit opens where it was left
        r.Review.mount(r.host);
        await flush();
        expect(r.tab('rejected').attrs['aria-pressed']).toBe('true');
        expect(api.gets.slice(3).sort()).toEqual(['/photos?status=rejected&offset=0', '/reports']);
    });

    test('waiting photos come first, the ones without a record are explained, and text from posters is shown as text', async () => {
        const api = fakeApi({ pending: [row(1, { status: 'pending', removedBy: null, description: '<img src=x onerror=alert(1)>' })], unattached: 7,
            reports: [{ id: ID(50), targetType: 'animal', reason: 'threat', details: '<b>x</b>', status: 'open', createdAt: '2026-12-12T01:00:00.000Z', dueAt: '2026-12-12T02:00:00.000Z', overdue: true, summary: 'A cat', removed: false, authorBanned: false, image: null }] });
        const r = boot(api);
        await flush();
        expect(r.tab('pending').attrs['aria-pressed']).toBe('true');
        expect(r.text()).toContain('有 1 張照片在等自動審核，不用處理。');
        expect(r.text()).toContain('有 1 件檢舉待處理。其中 1 件已超過期限。');
        expect(r.text()).toContain('另有 7 張照片上傳後沒有建立紀錄，不會出現在地圖上，不用審。');
        // Sentences follow each other with no space in Chinese.
        expect(r.$('.smr-next').textContent).toBe('有 1 張照片在等自動審核，不用處理。有 1 件檢舉待處理。其中 1 件已超過期限。');
        expect(r.$$('.smr-desc')[0].textContent).toBe('<img src=x onerror=alert(1)>');
        expect(r.host.querySelectorAll('img').filter(img => !img.hasAttribute('data-smr-img')).length).toBe(0);
        r.click(r.tab('reports'));
        await flush();
        expect(r.text()).toContain('檢舉「威脅」・紀錄');
        expect(r.text()).toContain('已超過期限');
        expect(r.host.querySelectorAll('b').filter(b => b.textContent === 'x').length).toBe(0);
    });

    test('a photo the automatic check was unsure about says so while it waits, with the score that held it', async () => {
        const held = { status: 'pending', removedBy: null, hidden: false, reviewerNote: null, reviewedAt: null, deletionAt: null, autoReason: 'adult_content_uncertain' };
        const api = fakeApi({ pending: [row(1, { ...held, autoScores: { porn: 0.81, sexy: 0.12, neutral: 0.07 } }),
            row(2, { ...held, autoReason: 'safe_image', autoDecision: 'approve' }), row(3, { ...held, autoScores: null })],
        rejected: [row(4, { autoReason: 'adult_content_uncertain', autoScores: { porn: 0.84, neutral: 0.16 } })] });
        const r = boot(api);
        await flush();
        expect(r.tab('pending').attrs['aria-pressed']).toBe('true');
        const lines = r.$$('.smr-verdict').map(p => p.textContent);
        expect(lines[0]).toMatch(/^疑似色情，等 Mac 判斷（色情 81%）・上傳於 \S/);
        expect(lines[1]).toMatch(/^等待審核・上傳於 \S/);          // nothing held it: the plain waiting line
        expect(lines[2]).toMatch(/^等待審核・上傳於 \S/);          // held, but no score came with it: nothing made up
        expect(r.text()).not.toMatch(/重試|稍後再試|再試一次/);
        // An older queue turns these down instead; they read as the automatic check's suspicion like any other.
        r.click(r.tab('rejected'));
        await flush();
        expect(r.text()).toContain('自動判定疑似色情（色情 84%）');
    });

    test('a photo the Mac worker decided says so, with the reason it gave', async () => {
        const mac = { checkedBy: 'mac', autoReason: 'adult_or_sexual_content', reviewerNote: 'auto:adult_or_sexual_content' };
        const api = fakeApi({
            approved: [row(1, { status: 'approved', hidden: false, removedBy: null, reviewerNote: 'auto:safe_image', autoReason: 'safe_image', deletionAt: null,
                checkedBy: 'mac', workerNote: '一隻橘貓，只有動物，沒有人' }), row(2, { status: 'approved', hidden: false, removedBy: null, deletionAt: null })],
            rejected: [row(3, { ...mac, workerNote: '裸露的人，有裸露的私密部位' }), row(4, { ...mac, workerNote: null }), row(5)],
            pending: [row(6, { status: 'pending', removedBy: null, hidden: false, reviewerNote: null, reviewedAt: null, deletionAt: null,
                autoReason: 'adult_content_uncertain', checkedBy: 'mac', workerNote: '舊的判斷' })],
        });
        const r = boot(api);
        await flush();
        expect(r.$$('.smr-verdict').map(p => p.textContent)[0]).toMatch(/^疑似色情，等 Mac 判斷（色情 93%）・上傳於 \S/);
        expect(r.text()).not.toContain('Mac：');
        r.click(r.tab('approved'));
        await flush();
        let lines = r.$$('.smr-verdict').map(p => p.textContent);
        expect(lines[0]).toMatch(/^Mac 判斷沒有色情・\S/);
        expect(lines[1]).toMatch(/^已通過・\S/);
        expect(r.$$('.smr-line').map(p => p.textContent)).toContain('Mac：一隻橘貓，只有動物，沒有人');
        r.click(r.tab('rejected'));
        await flush();
        lines = r.$$('.smr-verdict').map(p => p.textContent);
        expect(lines).toEqual(['Mac 判斷是色情', 'Mac 判斷是色情', '自動判定疑似色情（色情 93%）']);
        expect(r.$$('.smr-line').map(p => p.textContent).filter(text => text.startsWith('Mac'))).toEqual(['Mac：裸露的人，有裸露的私密部位']);
        expect(r.text()).not.toMatch(/重試|稍後再試|再試一次|等你/);
    });

    test('the states that stop the review say what is going on and what to do', async () => {
        for (const [answer, words] of [[reply({ success: false, error: 'REVIEW_NOT_CONNECTED' }, 503), '中樞還沒接上浪浪地圖的審核，'],
            [reply({ success: false, error: 'REVIEW_KEY_REFUSED' }, 502), '要更新浪浪地圖 API 裡中樞的公鑰'],
            [reply({ success: false, error: 'Admin access required' }, 403), '要用 EClaw 管理者帳號'],
            [reply({ success: false, error: 'Not authenticated' }, 401), '登入已經過期。']]) {
            const api = fakeApi();
            api.answer = jest.fn(async () => answer);
            const r = boot(api);
            await flush();
            expect(r.text()).toContain(words);
            expect(r.$$('.smr-grid').length).toBe(0);
            if (answer.status === 401) expect(r.$('a.btn').attrs.href).toBe('/portal/?return_to=%2FAiHankApps%2Fhub%2F%23app-stray-map');
        }
    });

    test('a list that cannot be read is read again by itself, waiting longer each time', async () => {
        const api = fakeApi({ rejected: [row(1)] });
        let failures = 3;
        const answer = api.answer;
        api.answer = async (url, options) => (url.includes('/photos') && failures-- > 0 ? reply({ success: false, error: 'REVIEW_UNAVAILABLE' }, 502) : answer(url, options));
        const r = boot(api);
        await flush();
        expect(r.tab('rejected').attrs['aria-pressed']).toBe('true');
        expect(r.$$('.smr-item').length).toBe(1);
        expect(r.waits.filter(ms => ms >= 2000).slice(0, 3)).toEqual([2000, 4000, 8000]);
        expect(r.text()).not.toContain('正在重新讀取');
    });
});

describe('stray-map review page: deciding', () => {
    test('改成通過 waits until the photo has been seen, sends once, and the photo leaves the list', async () => {
        const api = fakeApi({ rejected: [row(1), row(2)] });
        const r = boot(api);
        await flush();
        const restore = r.button('restore', ID(1));
        expect(restore.disabled).toBe(true);
        expect(restore.title).toBe('照片讀不到，看到照片之後才能通過。');
        r.load(ID(1));
        expect(r.button('restore', ID(1)).disabled).toBe(false);
        r.load(ID(2), false);
        expect(r.button('restore', ID(2)).disabled).toBe(true);
        expect(r.$('[data-id="' + ID(2) + '"] .smr-broken').textContent).toBe('照片讀不到');
        r.click(r.button('restore', ID(1)));
        await flush();
        expect(api.posts).toEqual([{ route: '/photos/' + ID(1) + '/decision', body: { action: 'restore' } }]);
        expect(r.$$('.smr-item').map(li => li.attrs['data-id'])).toEqual([ID(2)]);
        expect(r.tab('rejected').textContent).toBe('沒通過1');
        expect(r.tab('approved').textContent).toBe('已通過1');
        expect(r.$('.smr-notice').textContent).toBe('已改成通過，地圖上會再顯示這張照片。');
        expect(r.Review.reviewing()).toBe(true);
    });

    test('a photo whose image or record is gone cannot be restored, and says why', async () => {
        const api = fakeApi({ rejected: [row(1, { imageDeleted: true, deletionAt: null }), row(2, { recordRemoved: true }), row(3)] });
        const r = boot(api);
        await flush();
        r.loadAll();
        expect(r.button('restore', ID(1)).disabled).toBe(true);
        expect(r.button('restore', ID(1)).title).toBe('照片已刪除，不能改成通過。');
        expect(r.button('restore', ID(2)).title).toBe('紀錄已刪除，不能改成通過。');
        expect(r.text()).toContain('照片已刪除');
        expect(r.text()).toContain('紀錄已刪除');
        // the App API finds out first: the card stays with the reason
        api.once.push({ method: 'POST', route: /decision$/, reply: reply({ success: false, error: 'REVIEW_DECLINED', reason: 'photo_image_deleted' }, 409) });
        r.click(r.button('restore', ID(3)));
        await flush();
        expect(r.$$('.smr-item').length).toBe(3);
        expect(r.$('[data-id="' + ID(3) + '"] .smr-msg').textContent).toBe('照片已刪除，不能改成通過。');
        expect(r.button('restore', ID(3)).disabled).toBe(true);
        // someone else already decided: the card leaves with a note
        api.once.push({ method: 'POST', route: /decision$/, reply: reply({ success: false, error: 'REVIEW_DECLINED', reason: 'photo_not_restorable' }, 409) });
        api.rejected.push(row(4));
        r.click(r.tab('approved')); await flush(); r.click(r.tab('rejected')); await flush();
        r.loadAll();
        r.click(r.button('restore', ID(4)));
        await flush();
        expect(r.$$('.smr-item').map(li => li.attrs['data-id'])).not.toContain(ID(4));
        expect(r.$('.smr-notice').textContent).toBe('這筆已經處理過了，已從清單拿掉。');
    });

    test('an answer that did not arrive is checked by reading the list again, never by sending again', async () => {
        const api = fakeApi({ rejected: [row(1), row(2)] });
        const r = boot(api);
        await flush();
        r.loadAll();
        // went through, but the answer was lost
        api.once.push({ method: 'POST', route: /decision$/, apply: () => api.approved.push(api.rejected.splice(0, 1)[0]), reply: reply({ success: false, error: 'REVIEW_OUTCOME_UNKNOWN' }, 502) });
        r.click(r.button('restore', ID(1)));
        await flush();
        expect(api.posts).toHaveLength(1);
        expect(r.$$('.smr-item').map(li => li.attrs['data-id'])).toEqual([ID(2)]);
        expect(r.$('.smr-notice').textContent).toBe('已改成通過，地圖上會再顯示這張照片。');
        // did not go through: it says so and leaves the choice to Hank
        api.once.push({ method: 'POST', route: /decision$/, reply: reply({ success: false, error: 'REVIEW_OUTCOME_UNKNOWN' }, 502) });
        r.click(r.button('restore', ID(2)));
        await flush();
        expect(api.posts).toHaveLength(2);
        expect(r.$('[data-id="' + ID(2) + '"] .smr-msg').textContent).toBe('沒有完成，這張還在這裡。');
        expect(r.button('restore', ID(2)).disabled).toBe(false);
    });

    test('sent too fast: it waits and goes out by itself, because nothing was done', async () => {
        const api = fakeApi({ rejected: [row(1)] });
        const r = boot(api);
        await flush();
        r.loadAll();
        api.once.push({ method: 'POST', route: /decision$/, reply: reply({ success: false, error: 'REVIEW_BUSY' }, 429) });
        r.click(r.button('restore', ID(1)));
        await flush();
        expect(api.posts).toHaveLength(2);
        expect(r.waits).toContain(20000);
        expect(r.$$('.smr-item').length).toBe(0);
    });

    test('不通過 and 隱藏 ask for a reason first; the reason chosen is what is sent', async () => {
        const api = fakeApi({ pending: [row(1, { status: 'pending', removedBy: null })], approved: [row(2, { status: 'approved', removedBy: null })] });
        const r = boot(api);
        await flush();
        r.click(r.button('reject', ID(1)));
        expect(api.posts).toHaveLength(0);
        const chips = r.$$('[data-smr="why"]');
        expect(chips.map(c => c.textContent)).toEqual(['不是動物照片', '照片看不清楚', '重複的照片', '有個人資料', '不雅或暴力內容', '廣告或無關內容']);
        r.click(r.$('[data-smr="cancel"]'));
        expect(r.$$('[data-smr="why"]').length).toBe(0);
        r.click(r.button('reject', ID(1)));
        r.click(r.$$('[data-smr="why"]')[2]);
        await flush();
        expect(api.posts).toEqual([{ route: '/photos/' + ID(1) + '/decision', body: { action: 'reject', note: '重複的照片' } }]);
        expect(r.$('.smr-notice').textContent).toBe('已設為不通過，7 天後刪除照片。');
        r.click(r.tab('approved'));
        await flush();
        r.click(r.button('hide', ID(2)));
        r.click(r.$$('[data-smr="why"]')[3]);
        await flush();
        expect(api.posts[1]).toEqual({ route: '/photos/' + ID(2) + '/decision', body: { action: 'hide', note: '有個人資料' } });
        expect(r.$('.smr-notice').textContent).toBe('已隱藏，7 天後刪除照片。');
    });

    test('an appeal: accepting it restores the photo with a note, keeping it turned down needs a reason', async () => {
        const appeal = n => ({ id: ID(70 + n), status: 'open', message: '這是我家的貓', createdAt: '2026-12-12T02:00:00.000Z', dueAt: '2026-12-15T02:00:00.000Z' });
        const api = fakeApi({ rejected: [row(1, { appeal: appeal(1) }), row(2, { appeal: appeal(2) })] });
        const r = boot(api);
        await flush();
        r.loadAll();
        expect(r.text()).toContain('發布者申訴：「這是我家的貓」');
        expect(r.button('restore', ID(1)).textContent).toBe('接受申訴');
        r.click(r.button('restore', ID(1)));
        await flush();
        expect(api.posts[0]).toEqual({ route: '/photos/' + ID(1) + '/decision', body: { action: 'restore', note: '接受申訴' } });
        r.click(r.button('appealReject', ID(2)));
        r.click(r.$$('[data-smr="why"]')[0]);
        await flush();
        expect(api.posts[1]).toEqual({ route: '/appeals/' + ID(72) + '/decision', body: { action: 'reject', note: '不是動物照片' } });
        expect(r.$('[data-id="' + ID(2) + '"] .smr-msg').textContent).toBe('已維持不通過。');
        expect(r.button('restore', ID(2)).textContent).toBe('改成通過');
        expect(r.button('appealReject', ID(2)) === null).toBe(true);
    });

    test('several at once: only photos that were seen can be picked, they go one at a time, and the result is counted', async () => {
        const api = fakeApi({ rejected: [row(1), row(2), row(3), row(4, { imageDeleted: true })] });
        const r = boot(api);
        await flush();
        r.load(ID(1)); r.load(ID(2)); r.load(ID(4));
        r.click(r.$('[data-smr="all"]'));
        expect(r.text()).toContain('已選 2 張');
        expect(r.$('[data-smr="pick"][data-id="' + ID(3) + '"]').disabled).toBe(true);
        expect(r.Review.reviewing()).toBe(true);
        // The bar sits under the photos (kept in sight at the bottom), so picking one moves no photo; clearing is in the bar.
        const parts = r.$('.smr').children;
        expect(parts.indexOf(r.$('.smr-bulk')) > parts.indexOf(r.$('.smr-grid'))).toBe(true);
        expect(r.$$('.smr-tools button').length).toBe(1);
        r.click(r.$('.smr-bulk [data-smr="none"]'));
        expect(r.$$('.smr-bulk').length).toBe(0);
        expect(r.document.activeElement === r.$('[data-smr="all"]')).toBe(true);
        r.click(r.$('[data-smr="all"]'));
        api.once.push({ method: 'POST', route: new RegExp(ID(2)), reply: reply({ success: false, error: 'REVIEW_DECLINED', reason: 'photo_record_removed' }, 409) });
        // Every place the focus goes from here on.
        const went = [];
        let focused = r.document.activeElement;
        Object.defineProperty(r.document, 'activeElement', { configurable: true, get: () => focused, set: el => { focused = el; went.push(el.dataset.smr || el.id); } });
        r.click(r.$('[data-smr="bulk"]'));
        await flush(80);
        expect(went).toEqual(['bulk', 'all']);
        expect(api.posts.map(p => p.route)).toEqual(['/photos/' + ID(1) + '/decision', '/photos/' + ID(2) + '/decision']);
        expect(r.waits.filter(ms => ms === 600)).toHaveLength(2);
        expect(r.$('.smr-notice').textContent).toBe('完成 1 張，1 張沒有完成（原因寫在各張照片上）。');
        expect(r.$('[data-id="' + ID(2) + '"] .smr-msg').textContent).toBe('紀錄已刪除，不能改成通過。');
        expect(r.$$('.smr-bulk').length).toBe(0);
        // The bar it was started from is gone: the focus is under the line that says how it went, not on some photo.
        expect(r.document.activeElement === r.$('[data-smr="all"]')).toBe(true);
    });

    test('an answer that comes after the focus left the panel leaves the focus where it went', async () => {
        const api = fakeApi({ rejected: [row(1), row(2)] });
        const r = boot(api);
        await flush();
        r.loadAll();
        r.click(r.button('restore', ID(1)));
        const elsewhere = r.document.createElement('input');
        r.body.appendChild(elsewhere);
        elsewhere.focus();
        await flush();
        expect(api.posts).toHaveLength(1);
        expect(r.$$('.smr-item').length).toBe(1);
        expect(r.document.activeElement === elsewhere).toBe(true);
    });

    test('reports: closing one is one press, removing needs a reason, removing and banning asks once more', async () => {
        const report = (n, reason) => ({ id: ID(60 + n), targetType: 'photo', reason, details: null, status: 'open', createdAt: '2026-12-12T01:00:00.000Z',
            dueAt: '2026-12-13T01:00:00.000Z', overdue: false, summary: null, removed: false, authorBanned: false, image: FLICKR(60 + n) });
        const api = fakeApi({ reports: [report(1, 'spam'), report(2, 'privacy'), report(3, 'hate')] });
        const r = boot(api);
        await flush();
        expect(r.tab('reports').attrs['aria-pressed']).toBe('true');
        r.click(r.button('dismiss', ID(61)));
        await flush();
        expect(api.posts[0]).toEqual({ route: '/reports/' + ID(61) + '/decision', body: { action: 'dismiss' } });
        expect(r.$('.smr-notice').textContent).toBe('已結案。');
        r.click(r.button('remove', ID(62)));
        expect(r.$$('[data-smr="why"]')[0].textContent).toBe('隱私問題');
        r.click(r.$$('[data-smr="why"]')[0]);
        await flush();
        expect(api.posts[1]).toEqual({ route: '/reports/' + ID(62) + '/decision', body: { action: 'remove', note: '隱私問題' } });
        r.click(r.button('remove_and_ban', ID(63)));
        r.click(r.$$('[data-smr="why"]')[0]);
        expect(api.posts).toHaveLength(2);
        expect(r.$('[data-smr="ban"]').textContent).toBe('確定移除並停權');
        // the focus waits on 取消, so Enter pressed twice bans no one
        expect(who(r.document.activeElement)).toBe(who(r.$('[data-smr="cancel"][data-id="' + ID(63) + '"]')));
        r.click(r.$('[data-smr="ban"]'));
        await flush();
        expect(api.posts[2]).toEqual({ route: '/reports/' + ID(63) + '/decision', body: { action: 'remove_and_ban', note: '仇恨內容' } });
        expect(r.text()).toContain('目前沒有待處理的檢舉。');
        expect(r.tab('reports').textContent).toBe('檢舉0');
    });

    test('a double click\'s second press and a held key decide nothing; the line about a decision moves no button', async () => {
        const report = n => ({ id: ID(60 + n), targetType: 'photo', reason: 'spam', details: null, status: 'open', createdAt: '2026-12-12T01:00:00.000Z',
            dueAt: '2026-12-13T01:00:00.000Z', overdue: false, summary: null, removed: false, authorBanned: false, image: null });
        const api = fakeApi({ reports: [report(1), report(2), report(3)] });
        const r = boot(api);
        await flush();
        // 移除內容 pressed twice: the reasons open where the button was, and the second press lands on one of them
        r.click(r.button('remove', ID(61)));
        r.dispatch(r.$$('[data-smr="why"]')[0], 'click', { detail: 2 });
        await flush();
        expect(api.posts).toHaveLength(0);
        expect(r.$$('[data-smr="why"]').length).toBe(9);
        r.click(r.$('[data-smr="cancel"]'));
        // a closed report's place is taken by the next one, under the same pointer
        r.click(r.button('dismiss', ID(61)));
        await flush();
        expect(api.posts).toHaveLength(1);
        expect(r.$('.smr-notice').textContent).toBe('已結案。');
        r.dispatch(r.button('dismiss', ID(62)), 'click', { detail: 2 });
        await flush();
        expect(api.posts).toHaveLength(1);
        // Enter held down presses once: its repeats do nothing
        expect(r.dispatch(r.button('dismiss', ID(62)), 'keydown', { key: 'Enter', repeat: true }).preventDefault).toHaveBeenCalled();
        expect(r.dispatch(r.button('dismiss', ID(62)), 'keydown', { key: 'Enter', repeat: false }).preventDefault).not.toHaveBeenCalled();
        // the next decision takes the last one's line away
        r.click(r.button('remove', ID(62)));
        expect(r.$('.smr-notice').textContent).toBe('');
        // the line is there before anything is said in it, so what it says moves nothing below it
        const css = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-stray-map-review.css'), 'utf8');
        expect(css).toMatch(/\.smr-notice\{[^}]*min-height:1\.5em/);
        expect(css).not.toMatch(/\.smr-notice:empty/);
    });
});

describe('stray-map review page: the larger view', () => {
    test('opens over the page, the back button closes it, keys stay inside, and the focus comes back to the photo', async () => {
        const api = fakeApi({ rejected: [row(1), row(2), row(3)] });
        const r = boot(api);
        await flush();
        r.loadAll();
        r.click(r.$('[data-smr="open"][data-id="' + ID(2) + '"]'));
        const box = r.body.querySelector('.smr-box');
        expect(box.hidden).toBe(false);
        expect(r.history.pushState).toHaveBeenCalledTimes(1);
        expect(r.Review.reviewing()).toBe(true);
        expect(box.textContent).toContain('第 2／3 張');
        expect(box.querySelector('.smr-box-ph img').attrs.src).toBe(FLICKR(2));
        const key = (k, extra) => r.dispatch(r.document.activeElement || box, 'keydown', { key: k, ...extra });
        expect(key('ArrowRight').preventDefault).toHaveBeenCalled();
        expect(box.textContent).toContain('第 3／3 張');
        key('ArrowLeft'); key('ArrowLeft');
        expect(box.textContent).toContain('第 1／3 張');
        // Tab goes round the dialog's own buttons
        const buttons = box.querySelectorAll('button:not(:disabled)');
        buttons.at(-1).focus();
        key('Tab');
        expect(who(r.document.activeElement)).toBe(who(buttons[0]));
        // deciding from the larger view moves on to the next photo, and no key decides it by itself
        r.click(box.querySelector('[data-smr="act"][data-action="restore"]'));
        await flush();
        expect(api.posts).toHaveLength(1);
        expect(box.textContent).toContain('第 1／2 張');
        expect(r.document.activeElement === box).toBe(true);
        // the browser's back button
        r.history.back();
        await flush();
        expect(box.hidden).toBe(true);
        expect(who(r.document.activeElement)).toBe(who(r.$('[data-smr="open"][data-id="' + ID(2) + '"]')));
        // 關閉 takes its history entry back
        r.click(r.$('[data-smr="open"][data-id="' + ID(3) + '"]'));
        r.click(box.querySelector('[data-smr="close"]'));
        expect(box.hidden).toBe(true);
        expect(r.history.back).toHaveBeenCalledTimes(2);
        await flush();
        expect(r.history.entries).toEqual([null]);
        // Escape, and a press on the dark backdrop
        r.click(r.$('[data-smr="open"][data-id="' + ID(3) + '"]'));
        key('Escape');
        expect(box.hidden).toBe(true);
        await flush();
        r.click(r.$('[data-smr="open"][data-id="' + ID(3) + '"]'));
        r.dispatch(box, 'click');
        expect(box.hidden).toBe(true);
        await flush();
        expect(r.history.entries).toEqual([null]);
    });

    test('it counts the whole tab, reads the next batch past the last photo read, and says what became of the photo just decided', async () => {
        const api = fakeApi({ rejected: Array.from({ length: 52 }, (_, i) => row(i + 1)) });
        const r = boot(api);
        await flush();
        expect(r.$$('.smr-item').length).toBe(50);
        r.loadAll();
        r.click(r.$('[data-smr="open"][data-id="' + ID(50) + '"]'));
        const box = r.body.querySelector('.smr-box');
        expect(box.textContent).toContain('第 50／52 張');
        expect(box.querySelector('[data-smr="next"]').disabled).toBe(false);
        r.click(box.querySelector('[data-smr="next"]'));
        await flush();
        expect(api.gets.at(-1)).toBe('/photos?status=rejected&offset=50');
        expect(box.textContent).toContain('第 51／52 張');
        expect(box.querySelector('.smr-box-ph img').attrs.src).toBe(FLICKR(51));
        r.loadAll();
        r.click(box.querySelector('[data-smr="act"][data-action="restore"]'));
        await flush();
        expect(box.textContent).toContain('第 51／51 張');
        expect(box.querySelector('.smr-box-ph img').attrs.src).toBe(FLICKR(52));
        expect(box.querySelector('.smr-box-note').textContent).toBe('上一張已改成通過。');
        expect(box.querySelector('[data-smr="next"]').disabled).toBe(true);
        // moving on takes the line away
        r.click(box.querySelector('[data-smr="prev"]'));
        expect(box.querySelector('.smr-box-note') === null).toBe(true);
    });

    test('an answer that comes after the view moved on leaves the view on the photo it shows', async () => {
        const api = fakeApi({ rejected: [row(1), row(2), row(3)] });
        let release;
        api.once.push({ method: 'POST', route: /^\/photos\/.*\/decision$/, apply: () => api.approved.push(api.rejected.shift()),
            reply: new Promise(resolve => { release = () => resolve(reply({ success: true, status: 'approved' })); }) });
        const r = boot(api);
        await flush();
        r.loadAll();
        r.click(r.$('[data-smr="open"][data-id="' + ID(1) + '"]'));
        const box = r.body.querySelector('.smr-box');
        r.click(box.querySelector('[data-smr="act"][data-action="restore"]'));
        await flush();
        r.click(box.querySelector('[data-smr="next"]'));
        expect(box.querySelector('.smr-box-ph img').attrs.src).toBe(FLICKR(2));
        release();
        await flush();
        expect(r.$$('.smr-item').length).toBe(2);
        expect(box.textContent).toContain('第 1／2 張');
        expect(box.querySelector('.smr-box-ph img').attrs.src).toBe(FLICKR(2));
        expect(box.querySelector('.smr-box-note') === null).toBe(true);
    });

    test('the panel lets go of everything when it is replaced or its page is left', async () => {
        const api = fakeApi({ rejected: [row(1)] });
        const r = boot(api);
        await flush();
        expect(r.popListeners.size).toBe(1);
        r.Review.mount(r.host);
        expect(r.popListeners.size).toBe(1);
        expect(r.body.querySelectorAll('.smr-box').length).toBe(1);
        await flush();
        r.host.remove();
        expect(r.Review.reviewing()).toBe(false);
        expect(r.popListeners.size).toBe(0);
        expect(r.body.querySelectorAll('.smr-box').length).toBe(0);
    });
});

describe('stray-map review page: wording', () => {
    test('every message is there in all five languages, and none asks Hank to try again', () => {
        const dom = fakeDom('en');
        vm.runInNewContext(source, { window: dom.window, document: dom.document, history: dom.history, fetch: () => {}, setTimeout, clearTimeout });
        const { messages } = dom.window.HubStrayMapReview;
        const keys = Object.keys(messages.en);
        for (const locale of ['zh-TW', 'en', 'zh-CN', 'ja', 'ko']) {
            expect(Object.keys(messages[locale])).toEqual(keys);
            for (const key of keys) expect([locale, key, typeof messages[locale][key] === 'string' && messages[locale][key].trim().length > 0]).toEqual([locale, key, true]);
        }
        for (const locale of ['zh-TW', 'zh-CN']) {
            const all = Object.values(messages[locale]).join('\n');
            expect(all).not.toMatch(/重試|重试|稍後再試|稍后再试|再試一次|再试一次|請重新|请重新/);
        }
        expect(Object.values(messages.en).join('\n')).not.toMatch(/try again|retry/i);
    });

    test('sentences in a row are spaced in English and Korean, and not in Chinese or Japanese', async () => {
        for (const [lang, expected] of [['en', 'nothing to do. 1 reports are open. 1 of them are past due.'], ['ko', '처리할 필요는 없습니다. 처리할 신고가 1건 있습니다. 그중 1건은 기한이 지났습니다.'],
            ['ja', '対応は不要です。未処理の通報が 1 件あります。うち 1 件は期限を過ぎています。'], ['zh-Hans', '不用处理。有 1 件举报待处理。其中 1 件已超过期限。']]) {
            const api = fakeApi({ pending: [row(1, { status: 'pending', removedBy: null })],
                reports: [{ id: ID(50), targetType: 'animal', reason: 'threat', details: null, status: 'open', createdAt: '2026-12-12T01:00:00.000Z',
                    dueAt: '2026-12-12T02:00:00.000Z', overdue: true, summary: null, removed: false, authorBanned: false, image: null }] });
            const r = boot(api, lang);
            await flush();
            expect([lang, r.$('.smr-next').textContent.endsWith(expected)]).toEqual([lang, true]);
        }
    });
});
