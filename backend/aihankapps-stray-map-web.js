'use strict';

// Public, read-only bridge for the fixed Stray Map endpoint. Never forward
// cookies, authorization, arbitrary URLs or redirects to the upstream.
//
// Every visitor reaches the source through this one server, and the source allows one caller 120 reads a
// minute. So the list is read from the source once and that copy is handed to everyone: a first page serves
// all readers for FRESH_MS, each further page is read once for that copy of the list, and everyone who asks
// for a page while it is being read waits for that one read. Reads of the source are also counted here, so
// this server stays inside the source's allowance however many people are looking.
const express = require('express');
const { visitorOf } = require('./lib/visitor-address');
const { rateLimit } = require('express-rate-limit');
const { performance } = require('node:perf_hooks');
const { randomBytes } = require('node:crypto');
const { strayMapApi } = require('./lib/stray-map-api');
const UPSTREAM = `${strayMapApi()}/external-intake/v1/photo-cards`;
const ID = /^photo_[a-f0-9]{32}$/;
const MAX_BYTES = 2 * 1024 * 1024;
const PAGE_LIMIT = 200;

const FRESH_MS = 30000;                    // a page read from the source serves everyone for this long
// A reader follows the list from the first page, and each page hands out the cursor for the next. Those cursors
// belong to the copy of the list that the first page started. A reader may finish the list on that copy for
// CHAIN_MS after its first page was read: the first page is handed out for 30 seconds, and the last reader to
// get it then has 90 more to walk the rest, however slow its connection. Pages of the copy are kept that long
// and read once, so walking a copy again, or asking for an old one over and over, costs the source nothing.
// A cursor that two copies both hand out belongs to the newer of them.
const CHAIN_MS = 120000;
const FAILED_MS = 5000;                    // after a failed read of a page, the source is not asked for it again for this long
const SOURCE_WAIT_MS = 12000;              // one read of a page, with all its tries, is given up after this long; the page itself waits 15 s
// Pages are let go when their copy of the list is over, and reads of the source are counted, so only a few
// copies of the list are ever kept. This bounds their size as well, should the pages turn out to be very large.
const MAX_KEPT_BYTES = 64 * 1024 * 1024;
// Any one minute holds at most burst + per-minute reads of the source: 30 + 80 = 110, under the source's 120.
const SOURCE_PER_MINUTE = 80, SOURCE_BURST = 30;
// A cursor that no copy of the list still being read handed out is a stranger's: a reader caught mid-list by a
// restart, a reader slower than CHAIN_MS, or someone trying ids. Strangers get a small share of the reads, one
// try at each page, and what they are answered with makes no cursor this server's own.
const STRANGER_PER_MINUTE = 12, STRANGER_BURST = 4;
// Requests from one connecting address. Behind the CDN that address is shared by many visitors, each asking for
// a few pages a minute. Answers from the kept copy are cheap, so this is generous.
const VISITOR_PER_MINUTE = 300;
const REFUSALS = { unavailable: [503, 'SOURCE_UNAVAILABLE'], busy: [503, 'SOURCE_BUSY'], expired: [409, 'CURSOR_EXPIRED'] };

function problem(kind) { return Object.assign(new Error(kind), { kind }); }
// Allows `burst` at once and `perMinute` over time.
function allowance(perMinute, burst, now) {
    let left = burst, at = now();
    return () => {
        const time = now();
        left = Math.min(burst, left + (time - at) * perMinute / 60000); at = time;
        if (left < 1) return false;
        left -= 1; return true;
    };
}

// The numbers can be set by the caller so that tests can run on their own clock, or switch the keeping off.
// The clock only measures how long ago something happened, so by default it is one that never steps back.
function createRouter({ fetchImpl = globalThis.fetch, now = () => performance.now(), visitorPerMinute = VISITOR_PER_MINUTE,
    freshMs = FRESH_MS, chainMs = CHAIN_MS, failedMs = FAILED_MS, sourceWaitMs = SOURCE_WAIT_MS, keepBytes = MAX_KEPT_BYTES,
    sourcePerMinute = SOURCE_PER_MINUTE, sourceBurst = SOURCE_BURST, strangerPerMinute = STRANGER_PER_MINUTE, strangerBurst = STRANGER_BURST } = {}) {
    const router = express.Router();
    const pages = new Map();     // cursor ('' for the first page) -> { at, text, bytes, next, etag, copy }, in the order they were read
    const failed = new Map();    // cursor -> { at, kind }, oldest first
    const pending = new Map();   // cursor -> the read in progress, shared by everyone who asks meanwhile
    const issued = new Map();    // cursor -> the copy of the list that last handed it out
    const source = allowance(sourcePerMinute, sourceBurst, now), strangers = allowance(strangerPerMinute, strangerBurst, now);
    const noticed = new Map();   // what was last written to the log, and when
    const boot = randomBytes(4).toString('hex');   // keeps one run's page tags apart from another's
    let kept = 0, reads = 0, letGo = 0;

    // A copy of the list is the first page as read at one moment, { born }, and every page read for its cursors.
    // It lasts chainMs. If the source stops following one of its cursors it is marked broken, and from then on
    // every cursor of it is answered with "start again".
    const alive = (copy, time) => Boolean(copy) && time - copy.born < chainMs;
    function drop(key) { const page = pages.get(key); if (page) { kept -= page.bytes; pages.delete(key); } }
    function tidy(time) {
        for (const [key, page] of pages) if (!(time - page.at < freshMs || alive(page.copy, time))) drop(key);
        for (const key of pages.keys()) { if (kept <= keepBytes) break; drop(key); }
        for (const [key, failure] of failed) { if (time - failure.at < failedMs) break; failed.delete(key); }
        for (const [cursor, copy] of issued) if (!alive(copy, time)) issued.delete(cursor);
    }
    // One line a minute at most for each kind of trouble, with how often it happened in between.
    function notice(kind, text) {
        const time = now(), record = noticed.get(kind) || { at: -Infinity, count: 0 };
        record.count++; noticed.set(kind, record);
        if (time - record.at < 60000) return;
        console.warn(`[stray-map] ${text} (${record.count} since the last notice)`);
        record.at = time; record.count = 0;
    }
    // Whoever caused a page to be read, what counts is who is being answered: a reader on a copy of the list makes
    // the next cursor part of that copy, and a stranger makes it nothing. A cursor that a newer copy has handed out
    // stays with the newer one, so a slow reader of an old copy cannot cut the newer copy's readers short.
    function handOut(page, copy, time) {
        if (!page.next || !alive(copy, time)) return;
        const has = issued.get(page.next);
        if (alive(has, time) && (copy.broken || has.born > copy.born)) return;
        issued.set(page.next, copy);
    }

    // Everyone who wants a page waits for one read of it, so that read must end. The limit is kept here, with its
    // own timer, and the wait ends when the timer does whether or not the source lets go. Left to the runtime, a
    // body that stalls after its headers is not ended by the request's abort signal once a garbage collection
    // has run (seen on Node 20 and 25), and every reader of that page would wait for minutes. Cancelling the
    // reader ends the body and closes the connection.
    async function readSource(cursor, smaller) {
        const wait = { over: false, end: null };
        let timer;
        const gaveUp = new Promise((_resolve, reject) => {
            timer = setTimeout(() => { wait.over = true; if (wait.end) wait.end(); reject(problem('unavailable')); }, sourceWaitMs);
        });
        try { return await Promise.race([readTries(cursor, wait, smaller), gaveUp]); } finally { clearTimeout(timer); }
    }
    async function readTries(cursor, wait, smaller) {
        for (let limit = PAGE_LIMIT; limit >= 1; limit = Math.floor(limit / 2)) {
            if (!source()) throw problem('busy');
            const url = new URL(UPSTREAM);
            if (cursor) url.searchParams.set('cursor', cursor);
            url.searchParams.set('limit', String(limit));
            const controller = new AbortController();
            wait.end = () => controller.abort();
            const upstream = await fetchImpl(url.href, {
                method: 'GET', headers: { Accept: 'application/json' }, redirect: 'error', signal: controller.signal,
            });
            if (!upstream.ok || !/^application\/json\b/i.test(upstream.headers.get('content-type') || '') || !upstream.body) {
                if (upstream.body) upstream.body.cancel().catch(() => {});
                throw problem('unavailable');
            }
            const reader = upstream.body.getReader();
            wait.end = () => { controller.abort(); reader.cancel().catch(() => {}); };
            if (wait.over) wait.end();   // the answer only began to arrive after the limit: end it at once
            const chunks = []; let size = 0; let tooLarge = false;
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.length;
                if (size > MAX_BYTES) { tooLarge = true; reader.cancel().catch(() => {}); break; }
                chunks.push(Buffer.from(value));
            }
            // A single valid card that exceeds the bound is an error, not an empty page. Only a reader of the list
            // has a page that is too large asked for again in smaller pages.
            if (tooLarge) { if (limit === 1 || !smaller) throw problem('unavailable'); continue; }
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (body?.success !== true || !Array.isArray(body.cards) || body.cards.length > limit ||
                !(body.nextCursor === null || (typeof body.nextCursor === 'string' && ID.test(body.nextCursor)))) throw problem('unavailable');
            // The source hands out a cursor only when cards follow it, and answers a cursor it does not know with
            // an empty page. Passing that on would tell the reader that the list ends here.
            if (cursor && !body.cards.length) throw problem('expired');
            return body;
        }
        throw problem('unavailable');
    }
    // One read of the source per page at a time. Its result, good or bad, goes to everyone waiting for that page.
    // `copy` is the copy of the list the page is read for: none for a stranger, and a new one for a first page.
    function read(key, copy) {
        const job = (async () => {
            const began = letGo;
            try {
                const body = await readSource(key, !key || copy !== null), time = now();
                const text = JSON.stringify({ success: true, cards: body.cards, nextCursor: body.nextCursor });
                const page = { at: time, text, bytes: Buffer.byteLength(text), next: body.nextCursor, etag: '', copy: key ? copy : { born: time } };
                page.etag = `W/"${page.bytes.toString(16)}-${boot}-${(++reads).toString(36)}"`;
                failed.delete(key);
                // A page that was being read while the kept pages were let go may come from before the list changed:
                // it answers those who waited for it and is not kept.
                if (began === letGo) { drop(key); pages.set(key, page); kept += page.bytes; }
                tidy(time);
                return page;
            } catch (error) {
                const kind = Object.hasOwn(REFUSALS, error?.kind) ? error.kind : 'unavailable', time = now();
                if (kind === 'busy') notice('busy', 'reads of the source are at their limit; requests are being turned away');
                else { failed.delete(key); failed.set(key, { at: time, kind }); }
                const lost = kind === 'expired' ? issued.get(key) : null;
                if (alive(lost, time) && !lost.broken) {
                    // The source no longer follows a cursor of a copy of the list that is still being read. That
                    // copy is over: its other readers are told to start again too, without asking the source.
                    // And every kept page is let go, because any of them may say that more follows where nothing
                    // does now; readers on other copies have theirs read again as they reach them.
                    lost.broken = true;
                    pages.clear(); kept = 0; letGo++;
                    notice('expired', 'the source no longer knows a cursor it handed out; the kept pages were let go');
                }
                tidy(time);
                throw problem(kind);
            } finally { pending.delete(key); }
        })();
        pending.set(key, job);
        return job;
    }
    function send(res, page, state) {
        res.set({ 'Content-Type': 'application/json; charset=utf-8', ETag: page.etag, 'X-Stray-Map-Cache': state,
            'X-Stray-Map-Age': String(Math.max(0, Math.floor((now() - page.at) / 1000))) });
        return res.send(page.text);
    }
    function refuse(res, kind) {
        const [status, error] = Object.hasOwn(REFUSALS, kind) ? REFUSALS[kind] : REFUSALS.unavailable;
        if (kind === 'busy') res.set('Retry-After', '5');
        return res.status(status).json({ success: false, error });
    }

    if (visitorPerMinute) router.use(rateLimit({
        keyGenerator: visitorOf, windowMs: 60000, max: visitorPerMinute, standardHeaders: true, legacyHeaders: false,
        handler: (_req, res) => res.status(429).set('Cache-Control', 'no-store').json({ success: false, error: 'TOO_MANY_REQUESTS' }),
    }));
    router.get('/cards', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const keys = Object.keys(req.query);
        if (keys.some(key => key !== 'cursor') || (req.query.cursor !== undefined &&
            (typeof req.query.cursor !== 'string' || !ID.test(req.query.cursor)))) {
            return res.status(400).json({ success: false, error: 'INVALID_CURSOR' });
        }
        const key = req.query.cursor || '', time = now();
        // The copy of the list this reader is on: the one that handed the cursor out, while it may still be finished.
        const handed = key ? issued.get(key) : null;
        if (handed && handed.broken) return refuse(res, 'expired');
        const copy = alive(handed, time) ? handed : null;
        const own = !key || copy !== null;
        const held = pages.get(key);
        // A first page and a stranger's page must be fresh. A page of the reader's own copy of the list is that copy.
        if (held && (time - held.at < freshMs || (copy !== null && held.copy === copy))) {
            if (own) handOut(held, key ? copy : held.copy, time);
            return send(res, held, 'hit');
        }
        const failure = failed.get(key);
        if (failure && time - failure.at < failedMs) return refuse(res, failure.kind);
        let job = pending.get(key), state = 'shared';
        if (!job) {
            if (!own && !strangers()) {
                notice('strangers', 'cursors this server did not hand out are over their share; requests are being turned away');
                return refuse(res, 'busy');
            }
            job = read(key, copy); state = 'miss';
        }
        try {
            const page = await job;
            if (own) handOut(page, key ? copy : page.copy, now());
            return send(res, page, state);
        } catch (error) { return refuse(res, error?.kind); }
    });
    // For tests and for looking at a running server: how much is being kept. `bytes` must equal `heldBytes`.
    router.stats = () => ({ pages: pages.size, bytes: kept, heldBytes: [...pages.values()].reduce((sum, page) => sum + page.bytes, 0),
        failed: failed.size, issued: issued.size, pending: pending.size });
    return router;
}
module.exports = { createRouter, UPSTREAM, FRESH_MS, CHAIN_MS, FAILED_MS, SOURCE_WAIT_MS, SOURCE_PER_MINUTE, SOURCE_BURST, STRANGER_PER_MINUTE, STRANGER_BURST, VISITOR_PER_MINUTE };
