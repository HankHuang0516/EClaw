'use strict';
// The Stray Map card bridge: what it passes on, what it keeps, and how it counts reads of the source.
// Every test runs on its own clock, and the source is a function, so nothing here goes online.
const express = require('express');
const localSupertest = require('./helpers/local-supertest');
const bridge = require('../../aihankapps-stray-map-web');

const PATH = '/api/aihankapps/stray-map/cards';
const id = n => `photo_${n.toString(16).padStart(32, '0')}`;
const number = cursor => Number.parseInt(cursor.slice(6), 16);
const card = n => ({ id: id(n), title: `card ${n}` });
const answer = (body, status = 200, type = 'application/json') =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });
// A source holding the given cards in order, as the real one behaves: a cursor names the last card of the page
// before and is handed out only when cards follow it, and a cursor it does not know is answered with an empty page.
// The cards can be changed while a test runs.
function listOf(cards, pageSize = 3) {
    const list = { cards: Array.isArray(cards) ? [...cards] : Array.from({ length: cards }, (_unused, index) => index + 1) };
    list.source = url => {
        const cursor = url.searchParams.get('cursor');
        let start = 0;
        if (cursor) { const at = list.cards.indexOf(number(cursor)); if (at < 0) return answer({ success: true, cards: [], nextCursor: null }); start = at + 1; }
        const slice = list.cards.slice(start, start + pageSize);
        return answer({ success: true, cards: slice.map(card), nextCursor: start + pageSize < list.cards.length ? id(slice[slice.length - 1]) : null });
    };
    return list;
}
async function setup(source, options = {}, { trustProxy = false } = {}) {
    const clock = { time: 1700000000000 }, calls = [], seen = { arrived: 0, options: [] };
    const app = express();
    if (trustProxy) app.set('trust proxy', 1);
    app.use((_req, _res, next) => { seen.arrived++; next(); });
    const router = bridge.createRouter({
        fetchImpl: async (href, fetchOptions) => {
            const url = new URL(href); calls.push(url.searchParams.get('cursor') || ''); seen.options.push([href, fetchOptions]);
            return source(url, calls.length);
        },
        now: () => clock.time, visitorPerMinute: 0, ...options,
    });
    app.use('/api/aihankapps/stray-map', router);
    const request = await localSupertest(app);
    return { clock, calls, seen, request, router, get: cursor => request.get(PATH + (cursor ? `?cursor=${cursor}` : '')) };
}
const quiet = () => jest.spyOn(console, 'warn').mockImplementation(() => {});
const NO_STRANGERS = { strangerBurst: 0, strangerPerMinute: 0 };   // every cursor that is not this server's own is turned away
// Reads the list from the first page to its end, as the page does.
async function walk(get) {
    const ids = []; let cursor = null;
    do {
        const response = await get(cursor);
        if (response.status !== 200) return { ok: false, status: response.status, error: response.body.error, ids };
        ids.push(...response.body.cards.map(item => item.id)); cursor = response.body.nextCursor;
    } while (cursor);
    return { ok: true, ids };
}

describe('what the bridge passes on', () => {
    test('asks only the fixed source, with a checked cursor and none of the visitor\'s credentials', async () => {
        const { seen, request } = await setup(listOf(9).source);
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
        const { calls, request } = await setup(listOf(9).source);
        const hex = 'a'.repeat(32);
        const wrong = ['?cursor=https://evil.test', '?x=1', `?cursor=${id(1)}&cursor=${id(2)}`, '?cursor=', `?cursor=${id(1)}&limit=5`,
            `?cursor=photo_${hex.slice(1)}`, `?cursor=photo_${hex}a`, `?cursor=photo_${hex.toUpperCase()}`, `?cursor=photo_${'g'.repeat(32)}`,
            `?cursor=xphoto_${hex}`, `?cursor=photo_${hex}x`, `?cursor=photo_${hex}%0A`, `?cursor=%20photo_${hex}`, `?cursor[]=photo_${hex}`];
        for (const query of wrong) {
            const response = await request.get(PATH + query);
            expect([query, response.status]).toEqual([query, 400]); expect(response.body).toEqual({ success: false, error: 'INVALID_CURSOR' });
        }
        expect(calls).toEqual([]);
        expect((await request.post(PATH)).status).toBe(404);
        expect((await request.get('/api/aihankapps/stray-map/facility-map')).status).toBe(404);
    });
    test('a source that is down or answers wrongly is reported as unavailable, and nothing of it is kept', async () => {
        const wrong = [() => { throw Error('offline'); }, () => answer({}, 503), () => answer('{}', 200, 'text/html'),
            () => answer({ success: true, cards: [], nextCursor: 'bad' }),
            () => answer({ success: true, cards: new Array(201).fill({}), nextCursor: null }),
            () => answer(' '.repeat(2 * 1024 * 1024 + 1)), () => answer('{"success":true,"cards":['),
            () => new Response(null, { status: 200, headers: { 'content-type': 'application/json' } }),
            () => answer({ success: true, cards: [card(1)], nextCursor: null }, 200, 'text/html'),   // a good body of the wrong type
            () => answer({ success: false, cards: [card(1)], nextCursor: null })];                    // a good shape that says it failed
        for (const fixture of wrong) {
            let down = true;
            const { clock, router, get } = await setup(url => down ? fixture() : listOf(2).source(url));
            const response = await get();
            expect(response.status).toBe(503); expect(response.body).toEqual({ success: false, error: 'SOURCE_UNAVAILABLE' });
            expect(router.stats()).toMatchObject({ pages: 0, bytes: 0, pending: 0 });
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

describe('a source that stops answering', () => {
    // The answer starts and then nothing more comes; the request's abort signal is ignored, as it is in practice
    // once the headers have arrived and a garbage collection has run.
    function stalling(record) {
        return new Response(new ReadableStream({
            start(controller) { controller.enqueue(new TextEncoder().encode('{"success":true,"cards":[')); },
            cancel() { record.cancelled++; },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    test('an answer that stalls halfway is given up on, everyone waiting is told, and the page can be read again', async () => {
        const record = { cancelled: 0 };
        const { clock, calls, router, get } = await setup((url, nth) => nth === 1 ? stalling(record) : listOf(2).source(url), { sourceWaitMs: 80 });
        const began = Date.now();
        const waiting = [get().then(response => response), get().then(response => response), get().then(response => response)];
        const responses = await Promise.all(waiting);
        expect(Date.now() - began).toBeLessThan(3000);
        for (const response of responses) { expect(response.status).toBe(503); expect(response.body).toEqual({ success: false, error: 'SOURCE_UNAVAILABLE' }); }
        expect(calls).toHaveLength(1);
        expect(record.cancelled).toBe(1);                 // the read was ended, not just abandoned
        expect(router.stats().pending).toBe(0);           // nobody can end up waiting behind it
        clock.time += bridge.FAILED_MS;
        const back = await get();
        expect(back.status).toBe(200); expect(back.body.cards).toEqual([card(1), card(2)]);
    });
    test('a source that never answers at all is given up on as well, and the request to it is called off', async () => {
        const { clock, router, seen, get } = await setup((url, nth) => nth === 1 ? new Promise(() => {}) : listOf(2).source(url), { sourceWaitMs: 80 });
        const response = await get();
        expect(response.status).toBe(503); expect(response.body).toEqual({ success: false, error: 'SOURCE_UNAVAILABLE' });
        expect(router.stats().pending).toBe(0);
        expect(seen.options[0][1].signal.aborted).toBe(true);
        clock.time += bridge.FAILED_MS;
        expect((await get()).status).toBe(200);
    });
    test('an answer that only starts to arrive after the limit is ended as soon as it does', async () => {
        const record = { cancelled: 0 }; let arrive;
        const late = new Promise(resolve => { arrive = () => resolve(stalling(record)); });   // the request's abort signal is ignored
        const { router, get } = await setup((url, nth) => nth === 1 ? late : listOf(2).source(url), { sourceWaitMs: 80 });
        expect((await get()).status).toBe(503);
        expect(router.stats().pending).toBe(0);
        arrive();
        for (let tries = 0; !record.cancelled && tries < 200; tries++) await new Promise(resolve => setTimeout(resolve, 5));
        expect(record.cancelled).toBe(1);
    });
    test('the numbers are the ones the notes for the page state', () => {
        expect({ fresh: bridge.FRESH_MS, copy: bridge.CHAIN_MS, failed: bridge.FAILED_MS, wait: bridge.SOURCE_WAIT_MS,
            source: [bridge.SOURCE_BURST, bridge.SOURCE_PER_MINUTE], strangers: [bridge.STRANGER_BURST, bridge.STRANGER_PER_MINUTE], visitor: bridge.VISITOR_PER_MINUTE })
            .toEqual({ fresh: 30000, copy: 120000, failed: 5000, wait: 12000, source: [30, 80], strangers: [4, 12], visitor: 300 });
    });
    test('the body of an answer that is refused, or that turns out too large, is ended and not left to run', async () => {
        quiet();
        const record = { cancelled: 0 };
        // Neither of these answers ever ends by itself.
        const open = (bytes, status) => new Response(new ReadableStream({ start(controller) { controller.enqueue(bytes); }, cancel() { record.cancelled++; } }),
            { status, headers: { 'content-type': 'application/json' } });
        const { get } = await setup((_url, nth) => nth === 1 ? open(new TextEncoder().encode('{}'), 500) : open(new TextEncoder().encode(' '.repeat(2 * 1024 * 1024 + 1)), 200),
            { sourceWaitMs: 5000 });
        expect((await get()).status).toBe(503);          // refused for its status
        expect(record.cancelled).toBe(1);
        expect((await get(id(7))).status).toBe(503);     // too large
        expect(record.cancelled).toBe(2);
    });
    test('the limit covers all the tries at one page together', async () => {
        const record = { cancelled: 0 };
        // The first try is too large, so a smaller page is asked for, and that one stalls.
        const { calls, get } = await setup((_url, nth) => nth === 1 ? answer(' '.repeat(2 * 1024 * 1024 + 1)) : stalling(record), { sourceWaitMs: 600 });
        const response = await get();
        expect(response.status).toBe(503); expect(calls).toHaveLength(2); expect(record.cancelled).toBe(1);
    });
});

describe('what the bridge keeps', () => {
    test('a first page is read from the source once and handed to everyone for thirty seconds', async () => {
        const { clock, calls, get } = await setup(listOf(5).source);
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
        const { calls, seen, router, get } = await setup(async url => { await held; return listOf(5).source(url); });
        const waiting = Array.from({ length: 25 }, () => get().then(response => response));
        for (let tries = 0; seen.arrived < 25 && tries < 400; tries++) await new Promise(resolve => setTimeout(resolve, 5));
        expect(seen.arrived).toBe(25); expect(router.stats().pending).toBe(1);
        release();
        const responses = await Promise.all(waiting);
        expect(responses.map(response => response.status)).toEqual(new Array(25).fill(200));
        expect(new Set(responses.map(response => response.text)).size).toBe(1);
        expect(calls).toEqual(['']);
        const states = responses.map(response => response.headers['x-stray-map-cache']);
        expect(states.filter(state => state === 'miss')).toHaveLength(1);
        expect(states.filter(state => state === 'shared')).toHaveLength(24);
        expect(router.stats().pending).toBe(0);
    });
    test('a reader who waited for a read someone else started is handed the next page like any other reader', async () => {
        quiet();
        let release; const held = new Promise(resolve => { release = resolve; });
        const list = listOf(9);
        // Only the second page is slow. One stranger may read; after that every stranger is turned away.
        const { seen, get } = await setup(async url => { if (url.searchParams.get('cursor') === id(3)) await held; return list.source(url); },
            { strangerBurst: 1, strangerPerMinute: 0 });
        const stranger = get(id(3)).then(response => response);            // nobody has been handed this cursor yet
        for (let tries = 0; seen.arrived < 1 && tries < 400; tries++) await new Promise(resolve => setTimeout(resolve, 5));
        expect((await get()).body.nextCursor).toBe(id(3));                 // now a reader of the list has
        const reader = get(id(3)).then(response => response);              // and waits for the stranger's read
        for (let tries = 0; seen.arrived < 3 && tries < 400; tries++) await new Promise(resolve => setTimeout(resolve, 5));
        release();
        const [first, second] = await Promise.all([stranger, reader]);
        expect([first.headers['x-stray-map-cache'], second.headers['x-stray-map-cache']]).toEqual(['miss', 'shared']);
        expect(second.body.nextCursor).toBe(id(6));
        expect((await get(id(6))).status).toBe(200);                       // the reader goes on; a stranger would be turned away
    });
    test('a stranger who joins a read already in progress does not use up the strangers\' allowance', async () => {
        quiet();
        let release; const held = new Promise(resolve => { release = resolve; });
        const { calls, seen, get } = await setup(async url => { await held; return listOf(9).source(url); }, { strangerBurst: 1, strangerPerMinute: 0 });
        const first = get(id(3)).then(response => response);
        for (let tries = 0; seen.arrived < 1 && tries < 400; tries++) await new Promise(resolve => setTimeout(resolve, 5));
        const second = get(id(3)).then(response => response);
        for (let tries = 0; seen.arrived < 2 && tries < 400; tries++) await new Promise(resolve => setTimeout(resolve, 5));
        release();
        expect((await Promise.all([first, second])).map(response => response.status)).toEqual([200, 200]);
        expect(calls).toEqual([id(3)]);
    });
    test('page tags from one run of the server never match another run\'s', async () => {
        const one = await setup(listOf(5).source), two = await setup(listOf(5).source);
        const first = await one.get(), other = await two.get();
        expect(first.text).toBe(other.text);
        expect(first.headers.etag).toBeTruthy(); expect(first.headers.etag).not.toBe(other.headers.etag);
    });
    test('a walk down the list is read once; a second walk inside thirty seconds asks the source for nothing', async () => {
        const { calls, get } = await setup(listOf(8).source);
        const all = [1, 2, 3, 4, 5, 6, 7, 8].map(id);
        expect(await walk(get)).toEqual({ ok: true, ids: all });
        expect(calls).toEqual(['', id(3), id(6)]);
        expect(await walk(get)).toEqual({ ok: true, ids: all });
        expect(calls).toHaveLength(3);
    });
    test('a reader finishes the list on the copy it started with, for two minutes after that copy\'s first page was read', async () => {
        quiet();
        const list = listOf(9);
        const { clock, calls, get } = await setup(list.source, NO_STRANGERS);
        const began = clock.time;
        expect((await get()).body.nextCursor).toBe(id(3));                 // the reader's copy of the list starts now
        clock.time += bridge.FRESH_MS - 1;
        expect((await get()).headers['x-stray-map-cache']).toBe('hit');    // handed out again 29 s later; that does not make the copy last longer
        clock.time += 2;                                                   // 31 s: the first page is due again
        list.cards.unshift(100);                                           // and the list has a new card at its front
        const fresh = await get();
        expect(fresh.headers['x-stray-map-cache']).toBe('miss'); expect(fresh.body.nextCursor).toBe(id(2));
        // The first reader goes on with its own copy. Its second page has not been read yet, so it is read now.
        const second = await get(id(3));
        expect(second.status).toBe(200); expect(second.body).toEqual({ success: true, cards: [card(4), card(5), card(6)], nextCursor: id(6) });
        expect(calls).toEqual(['', '', id(3)]);
        // 84 s later that page is far older than thirty seconds, but it is this reader's copy, so the source is not asked again.
        clock.time += 84000;                                               // 115 s after the copy's first page
        const kept = await get(id(3));
        expect(kept.headers['x-stray-map-cache']).toBe('hit'); expect(kept.headers['x-stray-map-age']).toBe('84');
        expect((await get(id(6))).status).toBe(200);
        expect(calls).toEqual(['', '', id(3), id(6)]);
        clock.time = began + bridge.CHAIN_MS;                              // two minutes: the copy is over
        const late = await get(id(3));                                     // its second page is 89 s old, and the cursor is nobody's now
        expect(late.status).toBe(503); expect(late.body).toEqual({ success: false, error: 'SOURCE_BUSY' });
        expect((await walk(get)).ok).toBe(true);                           // starting again from the first page works at once
    });
    test('a cursor that two copies hand out stays with the newer one, so a slow reader of the old copy does not cut its readers short', async () => {
        quiet();
        const list = listOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
        const { clock, calls, get } = await setup(list.source, NO_STRANGERS);
        const began = clock.time;
        // The old copy is 1 2 3 | 4 5 6 | 7 8 9 | 10 11. One reader walks it, and a slow one gets its first page at 29 s.
        expect((await walk(get)).ok).toBe(true);
        clock.time = began + 29000;
        expect((await get()).headers['x-stray-map-cache']).toBe('hit');
        // A card arrives at the front and card 5 leaves. The new copy is 100 1 2 | 3 4 6 | 7 8 9 | 10 11.
        list.cards.unshift(100); list.cards.splice(list.cards.indexOf(5), 1);
        clock.time = began + 31000;
        expect((await get()).body.nextCursor).toBe(id(2));
        clock.time = began + 61000;
        expect((await get(id(2))).body.nextCursor).toBe(id(6));            // a reader of the new copy is handed cursor 6
        // The slow reader of the old copy asks for its second page, which ends at card 6 as well.
        clock.time = began + 118000;
        const slow = await get(id(3));
        expect(slow.status).toBe(200); expect(slow.headers['x-stray-map-cache']).toBe('hit'); expect(slow.body.nextCursor).toBe(id(6));
        // The old copy is over at two minutes. The new one lasts thirty seconds more, and its reader goes on.
        clock.time = began + 121000;
        const third = await get(id(6));
        expect(third.status).toBe(200); expect(third.body.cards).toEqual([card(7), card(8), card(9)]);
        expect(calls).toEqual(['', id(3), id(6), id(9), '', id(2), id(6)]);
    });
    test('a kept first page is served until its thirty seconds are up, and not a moment longer when the source has gone down', async () => {
        let down = false;
        const { clock, get } = await setup(url => down ? answer({}, 503) : listOf(2).source(url));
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
        const { clock, calls, router, get } = await setup(url => down ? answer({}, 503) : listOf(2).source(url));
        expect((await get()).status).toBe(503);
        down = false;
        clock.time += bridge.FAILED_MS - 1;
        const still = await get();
        expect(still.status).toBe(503); expect(still.body).toEqual({ success: false, error: 'SOURCE_UNAVAILABLE' });
        expect(calls).toHaveLength(1);
        clock.time += 1;
        const back = await get();
        expect(back.status).toBe(200); expect(back.headers['x-stray-map-cache']).toBe('miss');
        expect(calls).toHaveLength(2);
        expect(router.stats().failed).toBe(0);   // the failure is forgotten, not piled up
    });
    test('a failed read of one of a copy\'s pages does not end the copy, and what is kept stays', async () => {
        quiet();
        let down = false;
        const list = listOf(9);
        const { clock, router, get } = await setup(url => down && url.searchParams.get('cursor') === id(6) ? answer({}, 503) : list.source(url), NO_STRANGERS);
        expect((await get()).status).toBe(200);
        expect((await get(id(3))).status).toBe(200);
        down = true;
        const failed = await get(id(6));
        expect(failed.status).toBe(503); expect(failed.body).toEqual({ success: false, error: 'SOURCE_UNAVAILABLE' });
        expect(router.stats()).toMatchObject({ pages: 2, failed: 1 });
        clock.time += bridge.FRESH_MS;                                      // the second page is past thirty seconds, and still this copy's
        expect((await get(id(3))).headers['x-stray-map-cache']).toBe('hit');
        down = false;
        const back = await get(id(6));
        expect(back.status).toBe(200); expect(back.body.cards).toEqual([card(7), card(8), card(9)]);   // still this server's own cursor
    });
    test('kept pages are bounded in size, the oldest are let go first, and the count of what is kept stays true', async () => {
        const size = Buffer.byteLength(JSON.stringify({ success: true, cards: [card(1), card(2), card(3)], nextCursor: id(3) }));
        const { clock, calls, router, get } = await setup(listOf(9).source, { keepBytes: size * 2 + 20 });
        for (const cursor of [null, id(3), id(6)]) expect((await get(cursor)).status).toBe(200);
        expect(calls).toEqual(['', id(3), id(6)]);
        expect(router.stats()).toMatchObject({ pages: 2, heldBytes: router.stats().bytes });
        expect((await get(id(6))).headers['x-stray-map-cache']).toBe('hit');
        expect((await get(id(3))).headers['x-stray-map-cache']).toBe('hit');
        expect((await get()).headers['x-stray-map-cache']).toBe('miss');   // the first page was the oldest
        // Reading the same pages over and over for an hour neither loses count nor piles anything up.
        for (let round = 0; round < 120; round++) {
            clock.time += bridge.FRESH_MS;
            await walk(get);
            const stats = router.stats();
            expect(stats.bytes).toBe(stats.heldBytes); expect(stats.bytes).toBeLessThanOrEqual(size * 2 + 20);
        }
        expect(router.stats().pages).toBeLessThanOrEqual(2);
    });
    test('what is kept is let go once its copy of the list is over', async () => {
        const { clock, router, get } = await setup(listOf(9).source);
        expect((await walk(get)).ok).toBe(true);
        expect(router.stats()).toMatchObject({ pages: 3, issued: 2 });
        clock.time += bridge.CHAIN_MS;
        expect((await get()).status).toBe(200);                            // one read later, only that read's page is kept
        expect(router.stats()).toMatchObject({ pages: 1, issued: 1, failed: 0, pending: 0 });
    });
});

describe('a cursor the source no longer knows', () => {
    test('an empty page after a cursor is refused instead of passed on as the end of the list, and one more try reads the list right', async () => {
        const warn = quiet();
        const list = listOf(9);
        const { calls, router, get } = await setup(list.source, NO_STRANGERS);
        expect((await get()).body.nextCursor).toBe(id(3));
        expect((await get(id(3))).body.nextCursor).toBe(id(6));
        list.cards.splice(6);                                              // the cards after the sixth leave the list
        const refused = await get(id(6));
        expect(refused.status).toBe(409); expect(refused.body).toEqual({ success: false, error: 'CURSOR_EXPIRED' });
        expect(refused.headers['cache-control']).toBe('no-store');
        // Both kept pages said more was to come, so every kept page is let go.
        expect(router.stats()).toMatchObject({ pages: 0, bytes: 0 });
        // Another reader of the same copy, still at its second page, is told to start again as well, and the source is not asked.
        const other = await get(id(3));
        expect(other.status).toBe(409); expect(other.body).toEqual({ success: false, error: 'CURSOR_EXPIRED' });
        expect(calls).toEqual(['', id(3), id(6)]);
        // One more walk reads the whole list afresh and ends where the list now ends.
        expect(await walk(get)).toEqual({ ok: true, ids: [1, 2, 3, 4, 5, 6].map(id) });
        expect(calls).toEqual(['', id(3), id(6), '', id(3)]);
        expect(warn).toHaveBeenCalledTimes(1);
    });
    test('a reader on another copy of the list is not sent back to the start when one copy loses a cursor', async () => {
        quiet();
        const list = listOf(9);
        const { clock, calls, get } = await setup(list.source, NO_STRANGERS);
        expect((await get()).body.nextCursor).toBe(id(3));                 // an early reader, on the first copy
        clock.time += bridge.FRESH_MS; list.cards.unshift(100);
        expect((await get()).body.nextCursor).toBe(id(2));                 // a later reader, on the second copy: 100 1 2 | 3 4 5 | 6 7 8 | 9
        expect((await get(id(2))).body.nextCursor).toBe(id(5));
        expect((await get(id(5))).body.nextCursor).toBe(id(8));
        list.cards.splice(9);                                              // the last card leaves
        expect((await get(id(8))).status).toBe(409);                       // the second copy is over
        // The early reader goes on: its pages are read again from the source, and its list ends properly.
        const second = await get(id(3));
        expect(second.status).toBe(200); expect(second.headers['x-stray-map-cache']).toBe('miss');
        expect(second.body).toEqual({ success: true, cards: [card(4), card(5), card(6)], nextCursor: id(6) });
        expect((await get(id(6))).body).toEqual({ success: true, cards: [card(7), card(8)], nextCursor: null });
        expect(calls).toEqual(['', '', id(2), id(5), id(8), id(3), id(6)]);
    });
    test('a page that was still being read when the kept pages were let go is not kept, and its copy\'s readers are told to start again', async () => {
        quiet();
        let release; const held = new Promise(resolve => { release = resolve; });
        const list = listOf(12);                                           // 1 2 3 | 4 5 6 | 7 8 9 | 10 11 12
        const size = Buffer.byteLength(JSON.stringify({ success: true, cards: [card(1), card(2), card(3)], nextCursor: id(3) }));
        let slow = false;
        // Room for one page only, so that an earlier page has to be read again.
        const { calls, seen, router, get } = await setup(async url => { if (slow && url.searchParams.get('cursor') === id(3)) await held; return list.source(url); },
            { ...NO_STRANGERS, keepBytes: size + 20 });
        for (const cursor of [null, id(3), id(6)]) expect((await get(cursor)).status).toBe(200);
        slow = true;
        const second = get(id(3)).then(response => response);              // one reader has its second page read again; the source is slow
        for (let tries = 0; router.stats().pending < 1 && tries < 400; tries++) await new Promise(resolve => setTimeout(resolve, 5));
        list.cards.splice(9);                                              // meanwhile the cards after the ninth leave
        expect((await get(id(9))).status).toBe(409);                       // and another reader of the same copy finds its cursor lost
        release();
        const late = await second;
        expect(late.status).toBe(200); expect(late.body.nextCursor).toBe(id(6));
        expect(router.stats()).toMatchObject({ pages: 0, bytes: 0, pending: 0 });   // what arrived late is not kept
        const before = calls.length;
        const next = await get(id(6));                                     // and the reader who got it is told to start again, without asking the source
        expect(next.status).toBe(409); expect(next.body).toEqual({ success: false, error: 'CURSOR_EXPIRED' });
        expect(calls).toHaveLength(before);
        expect(seen.arrived).toBeGreaterThan(0);
    });
    test('an empty first page is an empty list, not an error', async () => {
        const { calls, get } = await setup(() => answer({ success: true, cards: [], nextCursor: null }));
        const first = await get();
        expect(first.status).toBe(200); expect(first.body).toEqual({ success: true, cards: [], nextCursor: null });
        expect((await get()).headers['x-stray-map-cache']).toBe('hit');
        expect(calls).toHaveLength(1);
    });
    test('a stranger\'s cursor that the source does not know is refused too, and nothing that is kept is disturbed', async () => {
        const { clock, calls, router, get } = await setup(listOf(9).source);
        expect((await walk(get)).ok).toBe(true);
        const before = router.stats();
        const refused = await get(id(5000));
        expect(refused.status).toBe(409); expect(refused.body).toEqual({ success: false, error: 'CURSOR_EXPIRED' });
        expect(router.stats()).toMatchObject({ pages: before.pages, issued: before.issued });
        // Asked again at once, the same answer is given without asking the source.
        const again = await get(id(5000));
        expect(again.status).toBe(409); expect(again.body).toEqual({ success: false, error: 'CURSOR_EXPIRED' });
        expect(calls.filter(cursor => cursor === id(5000))).toHaveLength(1);
        // The refusal is remembered for five seconds and then forgotten; such records do not pile up.
        expect(router.stats().failed).toBe(1);
        clock.time += bridge.FRESH_MS;
        expect((await get()).headers['x-stray-map-cache']).toBe('miss');
        expect(router.stats().failed).toBe(0);
    });
});

describe('how reads of the source are counted', () => {
    test('cursors this server did not hand out share a small allowance, and the list everyone reads is not held up', async () => {
        const warn = quiet();
        const { clock, calls, get } = await setup(listOf(1000).source);
        for (let n = 0; n < bridge.STRANGER_BURST; n++) expect((await get(id(100 + n * 10))).status).toBe(200);
        const refused = await get(id(500));
        expect(refused.status).toBe(503); expect(refused.body).toEqual({ success: false, error: 'SOURCE_BUSY' });
        expect(refused.headers['retry-after']).toBe('5'); expect(refused.headers['cache-control']).toBe('no-store');
        expect(calls).toHaveLength(bridge.STRANGER_BURST);

        const first = await get();
        expect(first.status).toBe(200);
        expect((await get(first.body.nextCursor)).status).toBe(200);

        // Neither a page just read for a stranger nor the same page from the kept copy makes its next cursor this server's own.
        expect((await get(id(100))).headers['x-stray-map-cache']).toBe('hit');
        expect((await get(id(103))).status).toBe(503);
        // After that, one more is let through every five seconds: twelve a minute.
        for (let step = 1; step <= bridge.STRANGER_PER_MINUTE; step++) {
            clock.time += 60000 / bridge.STRANGER_PER_MINUTE;
            expect((await get(id(200 + step * 10))).status).toBe(200);
            expect((await get(id(600 + step * 10))).status).toBe(503);
        }
        expect(calls).toHaveLength(bridge.STRANGER_BURST + 2 + bridge.STRANGER_PER_MINUTE);
        expect(warn).toHaveBeenCalledTimes(2);   // one line a minute, however many are turned away
    });
    test('a page a stranger had read first still leads a reader of the list on to the next page', async () => {
        quiet();
        const { calls, get } = await setup(listOf(1000).source);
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
    test('asking again and again for every cursor ever handed out costs the source nothing, while the list keeps changing', async () => {
        quiet();
        const list = listOf(24);   // eight pages of three
        const { clock, calls, get } = await setup(list.source);
        const handed = new Set(); let walks = 0, failures = 0, next = 100;
        const note = response => { if (response.status === 200 && response.body.nextCursor) handed.add(response.body.nextCursor); return response; };
        for (let second = 0; second < 180; second++) {
            if (second % 30 === 0 && second) list.cards.unshift(next++);   // a new card at the front every thirty seconds
            if (second % 10 === 0) {                                       // an ordinary reader walks the list every ten seconds
                const result = await walk(cursor => get(cursor).then(note)); walks++;
                if (!result.ok || result.ids.length !== list.cards.length) failures++;
            }
            if (second % 5 === 4) for (const cursor of [...handed]) note(await get(cursor));   // and every five seconds someone asks for everything ever handed out
            clock.time += 1000;
        }
        expect(walks).toBe(18); expect(failures).toBe(0);
        // Six copies of the list were read, of eight to ten pages each. Everything beyond that is the strangers'
        // share, spent on cursors of copies that were over.
        const copies = calls.filter(cursor => cursor === '').length;
        expect(copies).toBe(6);
        expect(calls.length).toBeLessThanOrEqual(8 + 9 + 9 + 9 + 10 + 10 + bridge.STRANGER_BURST + bridge.STRANGER_PER_MINUTE * 3);
    }, 60000);
    test('one minute holds no more reads of the source than its allowance, from a standing start and after an idle hour', async () => {
        quiet();
        const { clock, calls, get } = await setup(listOf(100000, 1).source);   // every page hands out a cursor for the next
        const allowed = bridge.SOURCE_BURST + bridge.SOURCE_PER_MINUTE;
        expect(allowed).toBeLessThan(120);   // the source's own limit for one caller
        let cursor = null;
        const minute = async () => {
            const before = calls.length; let refused = 0;
            for (let tick = 0; tick < 600; tick++) {   // one request every tenth of a second
                const response = await get(cursor);
                if (response.status === 200) cursor = response.body.nextCursor;
                else { expect(response.body).toEqual({ success: false, error: 'SOURCE_BUSY' }); refused++; }
                clock.time += 100;
            }
            return { reads: calls.length - before, refused };
        };
        const first = await minute();
        expect(first.reads).toBeLessThanOrEqual(allowed); expect(first.reads).toBeGreaterThanOrEqual(allowed - 2);
        expect(first.refused).toBe(600 - first.reads);
        clock.time += 3600000; cursor = null;   // an hour with nobody asking saves up no more than the burst
        const second = await minute();
        expect(second.reads).toBeLessThanOrEqual(allowed); expect(second.reads).toBeGreaterThanOrEqual(allowed - 2);
    });
    test('a stranger gets one try at a page that is too large', async () => {
        quiet();
        const { calls, get } = await setup(() => answer(' '.repeat(2 * 1024 * 1024 + 1)));
        const response = await get(id(7));
        expect(response.status).toBe(503); expect(response.body).toEqual({ success: false, error: 'SOURCE_UNAVAILABLE' });
        expect(calls).toHaveLength(1);
    });
    test('every try at an oversized page counts as a read', async () => {
        quiet();
        const { calls, get } = await setup(() => answer(' '.repeat(2 * 1024 * 1024 + 1)), { sourceBurst: 3, sourcePerMinute: 0 });
        const response = await get();   // 200, 100, 50, then nothing left for 25
        expect(response.status).toBe(503); expect(response.body).toEqual({ success: false, error: 'SOURCE_BUSY' });
        expect(calls).toHaveLength(3);
    });
    test('each connecting address has its own limit on requests', async () => {
        const { request } = await setup(listOf(2).source, { visitorPerMinute: 3 }, { trustProxy: true });
        const from = address => request.get(PATH).set('X-Forwarded-For', address);
        for (let n = 0; n < 3; n++) expect((await from('203.0.113.7')).status).toBe(200);
        const limited = await from('203.0.113.7');
        expect(limited.status).toBe(429); expect(limited.body).toEqual({ success: false, error: 'TOO_MANY_REQUESTS' });
        expect(limited.headers['cache-control']).toBe('no-store');
        expect((await from('203.0.113.8')).status).toBe(200);   // another address is not affected
    });
});
