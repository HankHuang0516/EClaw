'use strict';
// The Stray Map card bridge: what it passes on, what it keeps, and how it counts reads of the source.
// Every test runs on its own clock, and the source is a function, so nothing here waits or goes online.
const express = require('express');
const localSupertest = require('./helpers/local-supertest');
const bridge = require('../../aihankapps-stray-map-web');

const PATH = '/api/aihankapps/stray-map/cards';
const id = n => `photo_${n.toString(16).padStart(32, '0')}`;
const card = n => ({ id: id(n), title: `card ${n}` });
const answer = (body, status = 200, type = 'application/json') =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });
// A source holding cards 1..total in a fixed order. A cursor names the last card of the page before, and is
// handed out only when cards follow it, as the real source does.
function listOf(total, pageSize = 3) {
    return url => {
        const cursor = url.searchParams.get('cursor'), start = cursor ? Number.parseInt(cursor.slice(6), 16) : 0;
        const cards = [];
        for (let n = start + 1; n <= Math.min(total, start + pageSize); n++) cards.push(card(n));
        return answer({ success: true, cards, nextCursor: start + pageSize < total ? id(start + pageSize) : null });
    };
}
async function setup(source, options = {}) {
    const clock = { time: 1700000000000 }, calls = [], seen = { arrived: 0, options: [] };
    const app = express();
    app.use((_req, _res, next) => { seen.arrived++; next(); });
    app.use('/api/aihankapps/stray-map', bridge.createRouter({
        fetchImpl: async (href, fetchOptions) => {
            const url = new URL(href); calls.push(url.searchParams.get('cursor') || ''); seen.options.push([href, fetchOptions]);
            return source(url, calls.length);
        },
        now: () => clock.time, visitorPerMinute: 0, ...options,
    }));
    const request = await localSupertest(app);
    return { clock, calls, seen, request, get: cursor => request.get(PATH + (cursor ? `?cursor=${cursor}` : '')) };
}
const quiet = () => jest.spyOn(console, 'warn').mockImplementation(() => {});

describe('what the bridge passes on', () => {
    test('asks only the fixed source, with a checked cursor and none of the visitor\'s credentials', async () => {
        const { seen, request } = await setup(listOf(9));
        const response = await request.get(`${PATH}?cursor=${id(3)}`).set('Cookie', 'secret=test').set('Authorization', 'Bearer test');
        expect(response.status).toBe(200);
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.body).toEqual({ success: true, cards: [card(4), card(5), card(6)], nextCursor: id(6) });
        const [href, options] = seen.options[0];
        expect(href).toBe(`${bridge.UPSTREAM}?cursor=${id(3)}&limit=200`);
        expect(options.headers).toEqual({ Accept: 'application/json' });
        expect(options.redirect).toBe('error'); expect(options.method).toBe('GET');
    });
    test('a query that is not exactly one valid cursor never reaches the source', async () => {
        const { calls, request } = await setup(listOf(9));
        for (const query of ['?cursor=https://evil.test', '?x=1', `?cursor=${id(1)}&cursor=${id(2)}`, '?cursor=', `?cursor=${id(1)}&limit=5`]) {
            const response = await request.get(PATH + query);
            expect(response.status).toBe(400); expect(response.body).toEqual({ success: false, error: 'INVALID_CURSOR' });
        }
        expect(calls).toEqual([]);
        expect((await request.post(PATH)).status).toBe(404);
        expect((await request.get('/api/aihankapps/stray-map/facility-map')).status).toBe(404);
    });
    test('a source that is down or answers wrongly is reported as unavailable, and nothing of it is kept', async () => {
        const wrong = [() => { throw Error('offline'); }, () => answer({}, 503), () => answer('{}', 200, 'text/html'),
            () => answer({ success: true, cards: [], nextCursor: 'bad' }),
            () => answer({ success: true, cards: new Array(201).fill({}), nextCursor: null }),
            () => answer(' '.repeat(2 * 1024 * 1024 + 1))];
        for (const fixture of wrong) {
            let down = true;
            const { clock, get } = await setup(url => down ? fixture() : listOf(2)(url));
            const response = await get();
            expect(response.status).toBe(503); expect(response.body).toEqual({ success: false, error: 'SOURCE_UNAVAILABLE' });
            down = false; clock.time += bridge.FAILED_MS;
            const back = await get();
            expect(back.status).toBe(200); expect(back.body.cards).toEqual([card(1), card(2)]);
        }
    });
    test('a page too large to take at once is read in smaller pages', async () => {
        const limits = [];
        const { get } = await setup(url => {
            const limit = Number(url.searchParams.get('limit')); limits.push(limit);
            return limit === 200 ? answer(' '.repeat(2 * 1024 * 1024 + 1)) : answer({ success: true, cards: [card(1)], nextCursor: id(1) });
        });
        const response = await get();
        expect(response.status).toBe(200); expect(response.body).toEqual({ success: true, cards: [card(1)], nextCursor: id(1) });
        expect(limits).toEqual([200, 100]);
    });
});

describe('what the bridge keeps', () => {
    test('a page is read from the source once and handed to everyone for thirty seconds', async () => {
        const { clock, calls, get } = await setup(listOf(5));
        const first = await get();
        expect(first.status).toBe(200);
        expect(first.headers['x-stray-map-cache']).toBe('miss'); expect(first.headers['x-stray-map-age']).toBe('0');
        expect(first.headers['cache-control']).toBe('no-store');
        expect(first.body).toEqual({ success: true, cards: [card(1), card(2), card(3)], nextCursor: id(3) });

        clock.time += bridge.FRESH_MS - 1;
        const again = await get();
        expect(again.headers['x-stray-map-cache']).toBe('hit'); expect(again.headers['x-stray-map-age']).toBe('29');
        expect(again.headers['cache-control']).toBe('no-store');
        expect(again.text).toBe(first.text); expect(again.headers.etag).toBe(first.headers.etag);
        expect(calls).toEqual(['']);

        clock.time += 1;
        const later = await get();
        expect(later.headers['x-stray-map-cache']).toBe('miss'); expect(later.headers.etag).not.toBe(first.headers.etag);
        expect(calls).toEqual(['', '']);
    });
    test('everyone who asks while a page is being read waits for that one read', async () => {
        let release; const held = new Promise(resolve => { release = resolve; });
        const { calls, seen, get } = await setup(async url => { await held; return listOf(5)(url); });
        const waiting = Array.from({ length: 25 }, () => get().then(response => response));
        for (let tries = 0; seen.arrived < 25 && tries < 400; tries++) await new Promise(resolve => setTimeout(resolve, 5));
        expect(seen.arrived).toBe(25);
        release();
        const responses = await Promise.all(waiting);
        expect(responses.map(response => response.status)).toEqual(new Array(25).fill(200));
        expect(new Set(responses.map(response => response.text)).size).toBe(1);
        expect(calls).toEqual(['']);
        const states = responses.map(response => response.headers['x-stray-map-cache']);
        expect(states.filter(state => state === 'miss')).toHaveLength(1);
        expect(states.filter(state => state === 'shared')).toHaveLength(24);
    });
    test('a walk down the list is read once; a second walk inside thirty seconds asks the source for nothing', async () => {
        const { calls, get } = await setup(listOf(8));
        const walk = async () => {
            const ids = []; let cursor = null;
            do { const response = await get(cursor); expect(response.status).toBe(200); ids.push(...response.body.cards.map(item => item.id)); cursor = response.body.nextCursor; } while (cursor);
            return ids;
        };
        const all = [1, 2, 3, 4, 5, 6, 7, 8].map(id);
        expect(await walk()).toEqual(all);
        expect(calls).toEqual(['', id(3), id(6)]);
        expect(await walk()).toEqual(all);
        expect(calls).toHaveLength(3);
    });
    test('a kept page is served until its thirty seconds are up, and not a moment longer when the source has gone down', async () => {
        let down = false;
        const { clock, get } = await setup(url => down ? answer({}, 503) : listOf(2)(url));
        expect((await get()).status).toBe(200);
        down = true; clock.time += bridge.FRESH_MS - 1;
        const kept = await get();
        expect(kept.status).toBe(200); expect(kept.headers['x-stray-map-cache']).toBe('hit');
        clock.time += 1;
        const gone = await get();
        expect(gone.status).toBe(503); expect(gone.body).toEqual({ success: false, error: 'SOURCE_UNAVAILABLE' });
    });
    test('after a failed read the source is left alone for five seconds, then asked again', async () => {
        let down = true;
        const { clock, calls, get } = await setup(url => down ? answer({}, 503) : listOf(2)(url));
        expect((await get()).status).toBe(503);
        down = false;
        const still = await get();
        expect(still.status).toBe(503); expect(still.body).toEqual({ success: false, error: 'SOURCE_UNAVAILABLE' });
        expect(calls).toHaveLength(1);
        clock.time += bridge.FAILED_MS;
        const back = await get();
        expect(back.status).toBe(200); expect(back.headers['x-stray-map-cache']).toBe('miss');
        expect(calls).toHaveLength(2);
    });
    test('kept pages are bounded in size, and the oldest are let go first', async () => {
        const size = Buffer.byteLength(JSON.stringify({ success: true, cards: [card(1), card(2), card(3)], nextCursor: id(3) }));
        const { calls, get } = await setup(listOf(9), { keepBytes: size * 2 + 20 });
        for (const cursor of [null, id(3), id(6)]) expect((await get(cursor)).status).toBe(200);
        expect(calls).toEqual(['', id(3), id(6)]);
        expect((await get(id(6))).headers['x-stray-map-cache']).toBe('hit');
        expect((await get(id(3))).headers['x-stray-map-cache']).toBe('hit');
        expect((await get()).headers['x-stray-map-cache']).toBe('miss');   // the first page was the oldest
    });
});

describe('a cursor the source no longer knows', () => {
    test('an empty page after a cursor is refused instead of passed on as the end of the list, and the list is read afresh', async () => {
        const warn = quiet();
        let forgotten = false;
        const { calls, get } = await setup(url => (forgotten && url.searchParams.get('cursor'))
            ? answer({ success: true, cards: [], nextCursor: null }) : listOf(5)(url));
        expect((await get()).body.nextCursor).toBe(id(3));
        forgotten = true;
        const refused = await get(id(3));
        expect(refused.status).toBe(409); expect(refused.body).toEqual({ success: false, error: 'CURSOR_EXPIRED' });
        expect(refused.headers['cache-control']).toBe('no-store');
        // The first page handed that cursor out, so it is read again and not served from the kept copy.
        expect((await get()).headers['x-stray-map-cache']).toBe('miss');
        expect(calls).toEqual(['', id(3), '']);
        expect(warn).toHaveBeenCalledTimes(1);
    });
    test('an empty first page is an empty list, not an error', async () => {
        const { calls, get } = await setup(() => answer({ success: true, cards: [], nextCursor: null }));
        const first = await get();
        expect(first.status).toBe(200); expect(first.body).toEqual({ success: true, cards: [], nextCursor: null });
        expect((await get()).headers['x-stray-map-cache']).toBe('hit');
        expect(calls).toHaveLength(1);
    });
});

describe('how reads of the source are counted', () => {
    test('cursors this server did not hand out share a small allowance, and the list everyone reads is not held up', async () => {
        const warn = quiet();
        const { clock, calls, get } = await setup(listOf(1000));
        for (let n = 0; n < bridge.STRANGER_BURST; n++) expect((await get(id(100 + n * 10))).status).toBe(200);
        const refused = await get(id(500));
        expect(refused.status).toBe(503); expect(refused.body).toEqual({ success: false, error: 'SOURCE_BUSY' });
        expect(refused.headers['retry-after']).toBe('5'); expect(refused.headers['cache-control']).toBe('no-store');
        expect(calls).toHaveLength(bridge.STRANGER_BURST);

        const first = await get();
        expect(first.status).toBe(200);
        expect((await get(first.body.nextCursor)).status).toBe(200);

        // The page read from a stranger's cursor does not make the next cursor this server's own.
        const next = id(103);
        expect((await get(next)).status).toBe(503);
        clock.time += 60000 / bridge.STRANGER_PER_MINUTE;
        expect((await get(next)).status).toBe(200);
        expect(warn).toHaveBeenCalledTimes(1);   // one line a minute, however many are turned away
    });
    test('a page a stranger had read first still leads a reader of the list on to the next page', async () => {
        quiet();
        const { calls, get } = await setup(listOf(1000));
        // A stranger reads what will be the second page of the list, then uses up the strangers' allowance.
        expect((await get(id(3))).status).toBe(200);
        for (let n = 1; n < bridge.STRANGER_BURST; n++) expect((await get(id(500 + n * 10))).status).toBe(200);
        expect((await get(id(900))).status).toBe(503);
        // A reader of the list gets that page from the kept copy, and is still handed the third page.
        const first = await get();
        expect(first.body.nextCursor).toBe(id(3));
        const second = await get(id(3));
        expect(second.status).toBe(200); expect(second.headers['x-stray-map-cache']).toBe('hit');
        const third = await get(second.body.nextCursor);
        expect(third.status).toBe(200); expect(third.headers['x-stray-map-cache']).toBe('miss');
        expect(calls.filter(cursor => cursor === id(3))).toHaveLength(1);
    });
    test('a cursor is this server\'s own for forty-five seconds after it was last handed out', async () => {
        quiet();
        const { clock, get } = await setup(listOf(9), { strangerBurst: 0, strangerPerMinute: 0 });   // every stranger is turned away
        expect((await get()).body.nextCursor).toBe(id(3));
        clock.time += bridge.KNOWN_MS - 1;
        const second = await get(id(3));
        expect(second.status).toBe(200); expect(second.body.nextCursor).toBe(id(6));
        clock.time += bridge.KNOWN_MS;
        const late = await get(id(6));
        expect(late.status).toBe(503); expect(late.body).toEqual({ success: false, error: 'SOURCE_BUSY' });
        // Starting again from the first page works at once.
        expect((await get()).status).toBe(200);
        expect((await get(id(3))).status).toBe(200);
        expect((await get(id(6))).status).toBe(200);
    });
    test('however many pages are asked for, one minute holds no more reads of the source than its allowance', async () => {
        quiet();
        const { clock, calls, get } = await setup(listOf(100000, 1));   // every page hands out a cursor for the next
        let cursor = null, refused = 0;
        for (let tick = 0; tick < 600; tick++) {   // one request every tenth of a second, for a minute
            const response = await get(cursor);
            if (response.status === 200) cursor = response.body.nextCursor;
            else { expect(response.body).toEqual({ success: false, error: 'SOURCE_BUSY' }); refused++; }
            clock.time += 100;
        }
        const allowed = bridge.SOURCE_BURST + bridge.SOURCE_PER_MINUTE;
        expect(allowed).toBeLessThan(120);   // the source's own limit for one caller
        expect(calls.length).toBeLessThanOrEqual(allowed);
        expect(calls.length).toBeGreaterThanOrEqual(allowed - 2);
        expect(refused).toBe(600 - calls.length);
    });
    test('every try at an oversized page counts as a read', async () => {
        quiet();
        const { calls, get } = await setup(() => answer(' '.repeat(2 * 1024 * 1024 + 1)), { sourceBurst: 3, sourcePerMinute: 0 });
        const response = await get();   // 200, 100, 50, then nothing left for 25
        expect(response.status).toBe(503); expect(response.body).toEqual({ success: false, error: 'SOURCE_BUSY' });
        expect(calls).toHaveLength(3);
    });
    test('requests from one address have their own limit', async () => {
        const { get } = await setup(listOf(2), { visitorPerMinute: 3 });
        for (let n = 0; n < 3; n++) expect((await get()).status).toBe(200);
        const limited = await get();
        expect(limited.status).toBe(429); expect(limited.body).toEqual({ success: false, error: 'TOO_MANY_REQUESTS' });
        expect(limited.headers['cache-control']).toBe('no-store');
    });
});
