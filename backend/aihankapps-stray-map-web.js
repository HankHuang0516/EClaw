'use strict';

// Public, read-only bridge for the fixed Stray Map endpoint. Never forward
// cookies, authorization, arbitrary URLs or redirects to the upstream.
//
// Every visitor reaches the source through this one server, and the source allows one caller 120 reads a
// minute. So a page of cards is read from the source once and handed to everyone who asks for it during the
// next FRESH_MS, and everyone who asks while it is being read waits for that one read. Reads of the source are
// also counted here, so this server stays inside the source's allowance however many people are looking.
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const UPSTREAM = 'https://api-production-8bc1.up.railway.app/external-intake/v1/photo-cards';
const ID = /^photo_[a-f0-9]{32}$/;
const MAX_BYTES = 2 * 1024 * 1024;
const PAGE_LIMIT = 200;

const FRESH_MS = 30000;                    // one read of a page serves everyone for this long
const FAILED_MS = 5000;                    // after a failed read of a page, the source is not asked for it again for this long
// Pages older than FRESH_MS are let go as new ones arrive, and reads of the source are counted, so only a few
// dozen pages are ever kept. This bounds their size as well, should the pages turn out to be very large.
const MAX_KEPT_BYTES = 64 * 1024 * 1024;
// Any one minute holds at most burst + per-minute reads of the source: 30 + 80 = 110, under the source's 120.
const SOURCE_PER_MINUTE = 80, SOURCE_BURST = 30;
// A reader follows the list from the first page, and each page hands out the cursor for the next. A cursor is
// this server's own for KNOWN_MS after it was last handed out that way; a reader asks for the next page within
// seconds. Any other cursor is a stranger's: a reader caught mid-list by a restart, or someone trying ids.
// Strangers get a small share of the reads, so they cannot use up the ones that everyone's pages depend on.
const KNOWN_MS = 45000;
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
        left = Math.min(burst, left + Math.max(0, time - at) * perMinute / 60000); at = time;
        if (left < 1) return false;
        left -= 1; return true;
    };
}

// The numbers can be set by the caller so that tests can run on their own clock, or switch the keeping off.
function createRouter({ fetchImpl = globalThis.fetch, now = Date.now, visitorPerMinute = VISITOR_PER_MINUTE,
    freshMs = FRESH_MS, failedMs = FAILED_MS, keepBytes = MAX_KEPT_BYTES,
    sourcePerMinute = SOURCE_PER_MINUTE, sourceBurst = SOURCE_BURST, strangerPerMinute = STRANGER_PER_MINUTE, strangerBurst = STRANGER_BURST } = {}) {
    const router = express.Router();
    const pages = new Map();     // cursor ('' for the first page) -> { at, text, bytes, next, etag }, oldest first
    const failed = new Map();    // cursor -> { at, kind }, oldest first
    const pending = new Map();   // cursor -> the read in progress, shared by everyone who asks meanwhile
    const issued = new Map();    // this server's own cursors -> { at: last handed out, from: the page it came with }, oldest first
    const source = allowance(sourcePerMinute, sourceBurst, now), strangers = allowance(strangerPerMinute, strangerBurst, now);
    const noticed = new Map();   // what was last written to the log, and when
    let kept = 0;

    function drop(key) { const page = pages.get(key); if (page) { kept -= page.bytes; pages.delete(key); } }
    function tidy(time) {
        for (const [key, page] of pages) { if (time - page.at < freshMs && kept <= keepBytes) break; drop(key); }
        for (const [key, failure] of failed) { if (time - failure.at < failedMs) break; failed.delete(key); }
        for (const [cursor, record] of issued) { if (time - record.at < KNOWN_MS) break; issued.delete(cursor); }
    }
    // One line a minute at most for each kind of trouble, with how often it happened in between.
    function notice(kind, text) {
        const time = now(), record = noticed.get(kind) || { at: -Infinity, count: 0 };
        record.count++; noticed.set(kind, record);
        if (time - record.at < 60000) return;
        console.warn(`[stray-map] ${text} (${record.count} since the last notice)`);
        record.at = time; record.count = 0;
    }
    const busy = () => notice('busy', 'reads of the source are at their limit; requests are being turned away');
    const isOwn = (key, time) => !key || (issued.has(key) && time - issued.get(key).at < KNOWN_MS);
    // Whoever kept the page, what counts is who is being answered: a reader following the list makes the next
    // cursor this server's own, and a stranger does not, however far down the list the stranger goes.
    function handOut(key, page, time) {
        if (!page.next) return;
        issued.delete(page.next); issued.set(page.next, { at: time, from: key });
    }

    async function readSource(cursor) {
        for (let limit = PAGE_LIMIT; limit >= 1; limit = Math.floor(limit / 2)) {
            if (!source()) throw problem('busy');
            const url = new URL(UPSTREAM);
            if (cursor) url.searchParams.set('cursor', cursor);
            url.searchParams.set('limit', String(limit));
            const upstream = await fetchImpl(url.href, {
                method: 'GET', headers: { Accept: 'application/json' }, redirect: 'error',
                signal: AbortSignal.timeout(8000),
            });
            if (!upstream.ok || !/^application\/json\b/i.test(upstream.headers.get('content-type') || '')) throw problem('unavailable');
            const chunks = []; let size = 0; let tooLarge = false;
            for await (const chunk of upstream.body) {
                size += chunk.length;
                if (size > MAX_BYTES) { tooLarge = true; break; }
                chunks.push(Buffer.from(chunk));
            }
            // A single valid card that exceeds the bound is an error, not an empty page.
            if (tooLarge) { if (limit === 1) throw problem('unavailable'); continue; }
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
    function read(key) {
        const job = (async () => {
            try {
                const body = await readSource(key), time = now();
                const text = JSON.stringify({ success: true, cards: body.cards, nextCursor: body.nextCursor });
                const page = { at: time, text, bytes: Buffer.byteLength(text), next: body.nextCursor, etag: '' };
                page.etag = `W/"${page.bytes.toString(16)}-${time.toString(36)}"`;
                drop(key); failed.delete(key); pages.set(key, page); kept += page.bytes;
                tidy(time);
                return page;
            } catch (error) {
                const kind = Object.hasOwn(REFUSALS, error?.kind) ? error.kind : 'unavailable', time = now();
                if (kind === 'busy') busy();
                else { failed.delete(key); failed.set(key, { at: time, kind }); }
                const record = kind === 'expired' ? issued.get(key) : null;
                if (record) {
                    // One of this server's own cursors. The page that handed it out is read again next time, so
                    // the reader's next try starts from a fresh list.
                    if (pages.get(record.from)?.next === key) drop(record.from);
                    issued.delete(key);
                    notice('expired', 'the source no longer knows a cursor it handed out');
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
        windowMs: 60000, max: visitorPerMinute, standardHeaders: true, legacyHeaders: false,
        handler: (_req, res) => res.status(429).set('Cache-Control', 'no-store').json({ success: false, error: 'TOO_MANY_REQUESTS' }),
    }));
    router.get('/cards', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const keys = Object.keys(req.query);
        if (keys.some(key => key !== 'cursor') || (req.query.cursor !== undefined &&
            (typeof req.query.cursor !== 'string' || !ID.test(req.query.cursor)))) {
            return res.status(400).json({ success: false, error: 'INVALID_CURSOR' });
        }
        const key = req.query.cursor || '', time = now(), own = isOwn(key, time);
        const held = pages.get(key);
        if (held && time - held.at < freshMs) { if (own) handOut(key, held, time); return send(res, held, 'hit'); }
        const failure = failed.get(key);
        if (failure && time - failure.at < failedMs) return refuse(res, failure.kind);
        let job = pending.get(key), state = 'shared';
        if (!job) {
            if (!own && !strangers()) { busy(); return refuse(res, 'busy'); }
            job = read(key); state = 'miss';
        }
        try {
            const page = await job;
            if (own) handOut(key, page, now());
            return send(res, page, state);
        } catch (error) { return refuse(res, error?.kind); }
    });
    return router;
}
module.exports = { createRouter, UPSTREAM, FRESH_MS, FAILED_MS, KNOWN_MS, SOURCE_PER_MINUTE, SOURCE_BURST, STRANGER_PER_MINUTE, STRANGER_BURST, VISITOR_PER_MINUTE };
