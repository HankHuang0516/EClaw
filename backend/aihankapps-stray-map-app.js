'use strict';

// Same-origin bridge between the Stray Map web page and the Stray Map App API, for marking an animal from the web
// the way the App does. The App API answers only the App (it sends no CORS headers), so the page reaches it here.
//
// Only fixed paths are forwarded, each with a fixed body shape, and only one header comes from the visitor: their
// anonymous device id, which is how the App API knows who may delete a record. Cookies, authorization, arbitrary
// URLs and redirects never reach it.
//
// A photo given by its address is downloaded by this server: the address must be a public http(s) address, it is
// checked again at the moment of connecting (so a name cannot be pointed at a private network after the check),
// redirects are followed only to addresses that pass the same check, and the download is limited in time and size.
// The photo is then turned into a plain JPEG and sent to the App API exactly as the App sends a photo, so it is
// stored privately on Flickr and shown publicly only after it has been reviewed.
const express = require('express');
const { visitorOf } = require('./lib/visitor-address');
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { rateLimit } = require('express-rate-limit');
const multer = require('multer');
const { createIndex, KIND_ORDER, REGION_KEYS, regionOf } = require('./aihankapps-stray-map-index');
const { honest, inTaiwan, isOld, mask, postAddress } = require('./aihankapps-stray-map-text');

const { strayMapApi } = require('./lib/stray-map-api');
const UPSTREAM = strayMapApi();
const USER_AGENT = 'aihankapps-stray-map-web/1 (+https://eclawbot.com/AiHankApps/stray-map/)';
const DEVICE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADMIN_KEY = /^[A-Za-z0-9_-]{32,128}$/;   // the report admin key's shape; the App API checks the key itself
const ANIMAL_TYPE = /^[a-z_]{2,32}$/;
const MAX_PHOTO_BYTES = 12 * 1024 * 1024;   // the App API's own limit for one photo
const MAX_JSON_BYTES = 2 * 1024 * 1024;     // an answer from the App API larger than this is not passed on
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const JSON_WAIT_MS = 15000, UPLOAD_WAIT_MS = 90000, DOWNLOAD_WAIT_MS = 20000, RECEIVE_WAIT_MS = 60000;
const FRESH_MS = 30000, LIST_FRESH_MS = 60000;   // a detail, or the list of an area, read for everyone serves everyone for this long
const SOURCE_PER_MINUTE = 60, SOURCE_BURST = 20;   // reads made for everyone; the App API allows one caller 120 a minute
const LIST_LIMIT = 1000;           // the App API answers at most this many animals for one area
const MAX_UPLOADS = 4;             // photos being received, downloaded or passed on to the App API at the same time
const PHOTO_MEMORY_MS = 10 * 60 * 1000, PHOTO_MEMORY_ITEMS = 1000;   // photos already stored, by the key the page sent
const ORIGINS = new Set(['https://eclawbot.com', 'https://www.eclawbot.com']);
const REPORT_TARGETS = new Set(['animal', 'photo', 'comment']);
const REPORT_REASONS = new Set(['spam', 'obscene', 'abuse', 'threat', 'hate', 'unsafe_location', 'incorrect', 'privacy', 'other']);

// Addresses a downloaded photo may never come from: this host, private networks, link-local and metadata
// addresses, carrier NAT, documentation, multicast and reserved ranges, and the IPv6 forms that embed them.
const BLOCKED = new net.BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
    ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) BLOCKED.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23],
    ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) BLOCKED.addSubnet(address, prefix, 'ipv6');

function publicAddress(address) {
    const value = String(address || '').toLowerCase();
    const family = net.isIP(value);
    if (family === 4) return !BLOCKED.check(value, 'ipv4');
    if (family !== 6) return false;
    const dotted = value.match(/^::ffff:(?:0:)?(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (dotted) return publicAddress(dotted[1]);
    const hex = value.match(/^::ffff:(?:0:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) {
        const number = parseInt(hex[1], 16) * 65536 + parseInt(hex[2], 16);
        return publicAddress([number >>> 24, (number >>> 16) & 255, (number >>> 8) & 255, number & 255].join('.'));
    }
    if (value.startsWith('::ffff:')) return false;
    return !BLOCKED.check(value, 'ipv6');
}

function failure(code, extra = {}) { return Object.assign(new Error(code), { code, ...extra }); }

// Resolves a name for a connection and refuses it if any of its addresses is not public. Used as the connection's
// own lookup, so the address that is checked is the address that is connected to.
function guardedLookup(hostname, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
        if (error) return callback(error);
        const list = Array.isArray(addresses) ? addresses : [];
        if (!list.length || list.some(item => !publicAddress(item.address))) return callback(failure('URL_NOT_ALLOWED'));
        if (options && options.all) return callback(null, list);
        return callback(null, list[0].address, list[0].family);
    });
}

const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home\.arpa|localdomain)$/i;
function allowedUrl(raw) {
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) throw failure('URL_INVALID');
    let url;
    try { url = new URL(raw.trim()); } catch (_) { throw failure('URL_INVALID'); }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw failure('URL_INVALID');
    if (url.username || url.password) throw failure('URL_NOT_ALLOWED');
    if (url.port && !['80', '443'].includes(url.port)) throw failure('URL_NOT_ALLOWED');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!host || LOCAL_NAMES.test(host)) throw failure('URL_NOT_ALLOWED');
    if (net.isIP(host) && !publicAddress(host)) throw failure('URL_NOT_ALLOWED');
    // A bare number such as http://2130706433/ is an address too; the URL parser has already turned it into one.
    url.hash = '';
    return url;
}

// Downloads one photo address. Resolves with { bytes, type } or rejects with an error whose code says why.
function downloadPhoto(raw, { maxBytes = MAX_PHOTO_BYTES, waitMs = DOWNLOAD_WAIT_MS, maxRedirects = 3, lookup = guardedLookup, check = allowedUrl } = {}) {
    const deadline = Date.now() + waitMs;
    return new Promise((resolve, reject) => {
        let settled = false, current = null;
        const finish = (error, value) => {
            if (settled) return;
            settled = true; clearTimeout(timer);
            if (current) current.destroy();
            if (error) reject(error); else resolve(value);
        };
        const timer = setTimeout(() => finish(failure('URL_TIMEOUT')), waitMs);
        const visit = (url, hop) => {
            const library = url.protocol === 'https:' ? https : http;
            let request;
            try {
                request = library.request(url, {
                    method: 'GET', agent: false, lookup,
                    headers: { 'user-agent': USER_AGENT, accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8', 'accept-encoding': 'identity' },
                    timeout: Math.max(1000, deadline - Date.now()),
                });
            } catch (_) { finish(failure('URL_INVALID')); return; }
            current = request;
            request.on('timeout', () => finish(failure('URL_TIMEOUT')));
            request.on('error', error => finish(error && error.code === 'URL_NOT_ALLOWED' ? error : failure('URL_UNREACHABLE')));
            request.on('response', response => {
                const status = response.statusCode || 0;
                if ([301, 302, 303, 307, 308].includes(status)) {
                    response.resume();
                    const location = response.headers.location;
                    if (!location || hop >= maxRedirects) { finish(failure('URL_UNREACHABLE')); return; }
                    let next;
                    try { next = check(new URL(location, url).href); } catch (error) { finish(error); return; }
                    request.destroy();
                    visit(next, hop + 1);
                    return;
                }
                if (status !== 200) { response.resume(); finish(failure('URL_HTTP_ERROR', { status })); return; }
                const type = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
                if (type && !type.startsWith('image/') && type !== 'application/octet-stream' && type !== 'binary/octet-stream') {
                    response.resume(); finish(failure('URL_NOT_IMAGE')); return;
                }
                if (type === 'image/svg+xml') { response.resume(); finish(failure('URL_NOT_IMAGE')); return; }
                const declared = Number(response.headers['content-length']);
                if (Number.isFinite(declared) && declared > maxBytes) { response.resume(); finish(failure('URL_TOO_LARGE')); return; }
                const chunks = []; let size = 0;
                response.on('data', chunk => {
                    size += chunk.length;
                    if (size > maxBytes) { finish(failure('URL_TOO_LARGE')); return; }
                    chunks.push(chunk);
                });
                response.on('end', () => finish(null, { bytes: Buffer.concat(chunks, size), type }));
                response.on('error', () => finish(failure('URL_UNREACHABLE')));
            });
            request.end();
        };
        try { visit(check(raw), 0); } catch (error) { finish(error); }
    });
}

// Any picture the address gave is turned into a plain JPEG no larger than the App needs: animated pictures keep
// their first frame, transparency is laid on white, and metadata (including location) is dropped. Vector
// graphics are not photos and are refused.
async function normalisePhoto(sharp, bytes) {
    const options = { limitInputPixels: 40000000, failOn: 'error', animated: false };
    let metadata;
    try { metadata = await sharp(bytes, options).metadata(); } catch (_) { throw failure('URL_NOT_IMAGE'); }
    if (!['jpeg', 'png', 'webp', 'gif', 'avif', 'heif', 'tiff'].includes(metadata.format)) throw failure('URL_NOT_IMAGE');
    if ((metadata.width || 0) < 96 || (metadata.height || 0) < 96) throw failure('IMAGE_TOO_SMALL');
    try {
        return await sharp(bytes, options).rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
            .flatten({ background: '#ffffff' }).jpeg({ quality: 86, mozjpeg: true }).toBuffer();
    } catch (_) { throw failure('URL_NOT_IMAGE'); }
}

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

// A number from an address (text) or from a body (a number). Anything else, blank text included, is no number at
// all, so it never turns into 0 or 1 and puts a record somewhere else on the map.
const finite = (value, min, max) => {
    if (typeof value === 'string' ? !value.trim() : typeof value !== 'number') return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
};
function point(value) {
    if (!value || typeof value !== 'object' || typeof value.latitude !== 'number' || typeof value.longitude !== 'number') return null;
    const latitude = finite(value.latitude, -90, 90), longitude = finite(value.longitude, -180, 180);
    return latitude === null || longitude === null ? null : { latitude, longitude };
}
const text = (value, max) => (typeof value === 'string' && value.length <= max ? value : undefined);

// The create body the App sends, and nothing else. The App API checks every field again.
function animalBody(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const location = point(input.location);
    const description = text(input.description, 400);
    if (!location || !description || !ANIMAL_TYPE.test(String(input.type || ''))) return null;
    if (input.photoUploadIds !== undefined && !Array.isArray(input.photoUploadIds)) return null;
    const ids = input.photoUploadIds || [];
    if (ids.length > 10 || ids.some(id => typeof id !== 'string' || !DEVICE.test(id)) || new Set(ids.map(id => id.toLowerCase())).size !== ids.length) return null;
    const body = { type: input.type, description, location, photoUploadIds: ids.map(String) };
    // A field that is there has to be right: it is refused rather than left out, so a record never goes out without it.
    for (const [key, max] of [['reporterName', 120], ['status', 40], ['condition', 40], ['sterilizationStatus', 20], ['city', 200], ['district', 200], ['sourceUrl', 2048]]) {
        if (input[key] === undefined) continue;
        if (input[key] === null && (key === 'city' || key === 'district' || key === 'sourceUrl')) { body[key] = null; continue; }
        const value = text(input[key], max); if (value === undefined) return null;
        body[key] = value;
    }
    if (input.earTipped !== undefined) {
        if (input.earTipped !== true && input.earTipped !== false && input.earTipped !== null) return null;
        body.earTipped = input.earTipped;
    }
    return body;
}

function createRouter({ upstream = UPSTREAM, fetchImpl = globalThis.fetch, download = downloadPhoto, sharp = null,
    now = () => Date.now(), visitorPerMinute = 120, freshMs = FRESH_MS, listFreshMs = LIST_FRESH_MS, sourcePerMinute = SOURCE_PER_MINUTE,
    sourceBurst = SOURCE_BURST, viewerDevice = randomUUID(), maxUploads = MAX_UPLOADS, origins = ORIGINS,
    indexOptions = {}, snapshotStore = null, jsonWaitMs = JSON_WAIT_MS, uploadWaitMs = UPLOAD_WAIT_MS, receiveWaitMs = RECEIVE_WAIT_MS } = {}) {
    const router = express.Router();
    const forEveryone = allowance(sourcePerMinute, sourceBurst, now);
    const lists = new Map();     // area key -> { at, animals, full, promise }
    const sharedDetails = new Map();   // animal id -> { at, status, body, promise }
    let uploading = 0;
    const loadSharp = () => sharp || (sharp = require('sharp'));
    const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PHOTO_BYTES, files: 1, fields: 0, parts: 2 } });

    router.use((req, res, next) => { res.set('Cache-Control', 'private, no-store, max-age=0'); next(); });
    // Writes come only from the page itself. Browsers send Origin with every cross-site write; a page elsewhere
    // cannot set the device header without asking first, and this server never says yes to that.
    router.use((req, res, next) => {
        if (req.method === 'GET' || req.method === 'HEAD') return next();
        const origin = req.get('origin');
        if (origin && origins && !origins.has(origin)) return res.status(403).json({ error: 'origin_not_allowed' });
        return next();
    });
    if (visitorPerMinute > 0) {
        const key = req => (DEVICE.test(req.get('x-device-id') || '') ? `d:${req.get('x-device-id').toLowerCase()}` : `i:${visitorOf(req)}`);
        const limit = (perMinute, name) => rateLimit({ windowMs: 60000, limit: perMinute, keyGenerator: key, standardHeaders: 'draft-7', legacyHeaders: false,
            validate: false, handler: (_req, res) => res.status(429).json({ error: 'too_many_requests', retryAfterSeconds: 60, limit: name }) });
        const reads = limit(visitorPerMinute * 2, 'read'), writes = limit(visitorPerMinute, 'write');
        const photos = limit(Math.max(1, Math.round(visitorPerMinute / 4)), 'photo');
        router.use((req, res, next) => {
            // A question whose words must not be in an address is still a question.
            if (req.method === 'GET' || req.method === 'HEAD' || ['/animals/view', '/animals/list'].includes(req.path)) return reads(req, res, next);
            if (req.path.startsWith('/uploads')) return photos(req, res, next);
            return writes(req, res, next);
        });
    }

    const deviceOf = req => { const value = req.get('x-device-id') || ''; return DEVICE.test(value) ? value.toLowerCase() : null; };
    // The report admin key (Hank, 2026-12-11) is the App API's to check. It is passed on with the requests a report is
    // made of (a record, a sighting, a photo), so a key holder's reports are not counted by the App API's hourly
    // limits; this page's own per-minute limits stay. Only a value shaped like a key is passed on, and it is not kept.
    const adminKeyOf = req => { const value = req.get('x-report-admin-key') || ''; return ADMIN_KEY.test(value) ? value : null; };
    function needDevice(req, res) {
        const device = deviceOf(req);
        if (!device) res.status(400).json({ error: 'missing_device_id' });
        return device;
    }

    // One call to the App API with a JSON answer. The wait is limited here, with its own timer: a body that stalls
    // after its headers is not reliably ended by the request's abort signal on every Node version.
    async function call(method, path, { device = null, adminKey = null, json, form, waitMs = jsonWaitMs } = {}) {
        const headers = { accept: 'application/json', 'user-agent': USER_AGENT };
        if (device) headers['x-device-id'] = device;
        if (adminKey) headers['x-report-admin-key'] = adminKey;
        let body;
        if (json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
        else if (form) body = form;
        const controller = new AbortController();
        let timer, reader = null;
        const gaveUp = new Promise((_resolve, reject) => {
            timer = setTimeout(() => { controller.abort(); if (reader) reader.cancel().catch(() => {}); reject(failure('UPSTREAM_TIMEOUT')); }, waitMs);
        });
        const work = (async () => {
            let response;
            try { response = await fetchImpl(`${upstream}${path}`, { method, headers, body, redirect: 'manual', signal: controller.signal }); }
            catch (error) { if (error && error.code === 'UPSTREAM_TIMEOUT') throw error; throw failure('UPSTREAM_UNAVAILABLE'); }
            const retryAfter = Number(response.headers.get('retry-after'));
            if (response.status === 204) return { status: 204, body: null, retryAfter };
            if (response.status >= 300 && response.status < 400) throw failure('UPSTREAM_UNAVAILABLE');
            const chunks = []; let size = 0;
            if (response.body) {
                reader = response.body.getReader();
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    size += value.length;
                    if (size > MAX_JSON_BYTES) { reader.cancel().catch(() => {}); throw failure('UPSTREAM_UNAVAILABLE'); }
                    chunks.push(value);
                }
            }
            let parsed = null;
            if (size) { try { parsed = JSON.parse(Buffer.concat(chunks.map(chunk => Buffer.from(chunk)), size).toString('utf8')); } catch (_) { parsed = null; } }
            return { status: response.status, body: parsed, retryAfter };
        })();
        try { return await Promise.race([work, gaveUp]); } finally { clearTimeout(timer); work.catch(() => {}); }
    }

    // Passes an answer on. The App API's own error codes are kept so the page can explain them; its server errors
    // and anything unreadable become one "unavailable" answer that the page waits out and asks again.
    // What a route passes on must be what the page reads: a list of records, or one record.
    const SHAPES = {
        list: body => Array.isArray(body) && body.every(item => Boolean(item) && typeof item === 'object' && typeof item.id === 'string'),
        record: body => Boolean(body) && typeof body === 'object' && !Array.isArray(body) && typeof body.id === 'string',
    };
    function reply(res, result, shape = null) {
        if (result.status === 204) return res.status(204).end();
        const unreadable = !result.body || typeof result.body !== 'object';
        if (result.status >= 500 || (result.status >= 400 && unreadable)) {
            return res.status(result.status === 503 && result.body && result.body.error ? 503 : 502)
                .json(result.body && result.body.error ? { error: String(result.body.error) } : { error: 'upstream_unavailable' });
        }
        // An answer that cannot be read is never passed on as an empty one: the page asks again, and a write whose
        // answer it did not get is looked up before anything is sent again.
        if (unreadable || (shape && result.status >= 200 && result.status < 300 && !SHAPES[shape](result.body))) {
            return res.status(502).json({ error: 'upstream_unavailable' });
        }
        const body = result.body && typeof result.body === 'object' ? result.body : {};
        if (result.status === 429 && Array.isArray(body) === false) {
            const wait = Number(body.retryAfterSeconds) || (Number.isFinite(result.retryAfter) && result.retryAfter > 0 ? result.retryAfter : null);
            return res.status(429).json({ ...body, error: body.error || body.message || 'too_many_requests', ...(wait ? { retryAfterSeconds: Math.ceil(wait) } : {}) });
        }
        return res.status(result.status).json(body);
    }
    function trouble(res, error) {
        const code = error && error.code;
        if (code === 'UPSTREAM_TIMEOUT') return res.status(504).json({ error: 'upstream_timeout' });
        if (code === 'SOURCE_BUSY') return res.status(503).json({ error: 'source_busy', retryAfterSeconds: 5 });
        return res.status(502).json({ error: 'upstream_unavailable' });
    }

    // ---- terms -------------------------------------------------------------------------------------------------
    let terms = null;
    router.get('/terms', async (_req, res) => {
        try {
            if (!terms || now() - terms.at >= 5 * 60000) {
                const result = await call('GET', '/v1/terms');
                if (result.status !== 200 || !result.body) return reply(res, result);
                terms = { at: now(), body: result.body };
            }
            return res.json(terms.body);
        } catch (error) { return trouble(res, error); }
    });
    router.get('/me/terms', async (req, res) => {
        const device = needDevice(req, res); if (!device) return undefined;
        try { return reply(res, await call('GET', '/v1/me/terms', { device })); } catch (error) { return trouble(res, error); }
    });
    router.post('/terms/accept', async (req, res) => {
        const device = needDevice(req, res); if (!device) return undefined;
        const input = req.body || {};
        const termsVersion = text(input.termsVersion, 32), guidelinesVersion = text(input.guidelinesVersion, 32);
        if (!termsVersion || !guidelinesVersion || input.ageConfirmed !== true) return res.status(400).json({ error: 'validation_error' });
        try {
            const result = await call('POST', '/v1/terms/accept', { device, json: { termsVersion, guidelinesVersion, ageConfirmed: true, userAgent: 'aihankapps-web' } });
            if (result.status === 409) terms = null;   // the terms changed: the next visitor reads the new ones at once
            return reply(res, result);
        } catch (error) { return trouble(res, error); }
    });

    // ---- reading animals for the map -----------------------------------------------------------------------------
    // Everyone reads the same list: the whole world, once every listFreshMs, then cut to the area each visitor looks
    // at. The App API answers at most LIST_LIMIT animals for one area; when the world holds more than that, a small
    // area is read on its own (snapped to half a degree, so neighbours share the read) as long as reads remain.
    function shared(table, key, load) {
        const time = now(), kept = table.get(key);
        if (kept && kept.value && time - kept.at < (table === lists ? listFreshMs : freshMs)) return Promise.resolve(kept.value);
        if (kept && kept.promise) return kept.promise;
        if (!forEveryone()) {
            if (kept && kept.value) return Promise.resolve(kept.value);
            return Promise.reject(failure('SOURCE_BUSY'));
        }
        const entry = kept || {};
        entry.promise = load().then(value => { entry.value = value; entry.at = now(); entry.promise = null; return value; },
            error => { entry.promise = null; throw error; });
        table.set(key, entry);
        if (table.size > 400) table.delete(table.keys().next().value);
        return entry.promise;
    }
    async function area(west, south, east, north, extra = {}) {
        const query = new URLSearchParams(Object.entries({ west, south, east, north, ...extra }).map(([key, value]) => [key, String(value)]));
        const result = await call('GET', `/v1/animals?${query}`, { device: viewerDevice });
        if (result.status !== 200 || !Array.isArray(result.body)) throw failure('UPSTREAM_UNAVAILABLE');
        return { animals: result.body, full: result.body.length >= LIST_LIMIT };
    }
    const listsChanged = () => { lists.clear(); index.changed(); };
    const inside = (animal, west, south, east, north) => animal.latitude >= south && animal.latitude <= north
        && (west <= east ? animal.longitude >= west && animal.longitude <= east : animal.longitude >= west || animal.longitude <= east);
    function areaOf(req) {
        const west = finite(req.query.west, -180, 180), south = finite(req.query.south, -90, 90);
        const east = finite(req.query.east, -180, 180), north = finite(req.query.north, -90, 90);
        return west === null || south === null || east === null || north === null || south >= north ? null : { west, south, east, north };
    }
    // The newest animals of an area: all of them for a small one, those among the world's newest 1000 for a large one.
    async function newest({ west, south, east, north }) {
        const world = await shared(lists, 'world', () => index.inTurn(async () => {
            const at = now(), answer = await area(-180, -90, 180, 90);
            index.learn(answer.animals, at);   // so a list or a search has something to answer with from the first moment
            return answer;
        }));
        let source = world, partial = false;
        if (world.full) {
            const span = east >= west ? east - west : east + 360 - west;
            if (north - south <= 3 && span <= 3) {
                const snap = value => Math.floor(value * 2) / 2;
                const box = [snap(west), snap(south), Math.min(180, snap(east) + 0.5), Math.min(90, snap(north) + 0.5)];
                try { source = await shared(lists, box.join(','), () => index.inTurn(() => area(...box))); partial = source.full; }
                catch (_) { partial = true; }
            } else partial = true;
        }
        return { animals: source.animals.filter(animal => inside(animal, west, south, east, north)).map(asShown), partial };
    }
    // Everything this page is given about an animal goes through here: no house numbers, no phone numbers, the place to
    // about 100 metres, and how long ago the animal was really lost (aihankapps-stray-map-text.js).
    function asShown(animal) {
        if (!Number.isFinite(animal?.latitude) || !Number.isFinite(animal?.longitude)) return animal;
        const { record, time } = honest(animal, now());
        return { ...record, old: isOld(time, now()) };
    }
    // One record. The visitor's own keeps its words and its exact place: they wrote it, and the page compares it with
    // what they sent. What others wrote below it is shown without ways to reach a person.
    function detailShown(result) {
        if (result.status !== 200 || !SHAPES.record(result.body)) return result;
        const { body } = result;
        // A copied record: the original it was copied from, when its address was kept, and otherwise whom to tell.
        const origin = body.collected === true ? { sourceUrl: postAddress(body.sourceUrl), inTaiwan: inTaiwan(body) } : body.sourceUrl ? { sourceUrl: null } : {};
        const shown = { ...asShown(body), ...origin };
        const comments = Array.isArray(body.comments) ? body.comments.map(comment => (comment && !comment.isMine ? { ...comment, body: mask(comment.body) } : comment)) : body.comments;
        return { ...result, body: { ...shown, ...(body.isMine ? { description: body.description, district: body.district, latitude: body.latitude, longitude: body.longitude } : {}), ...(comments ? { comments } : {}) } };
    }
    router.get('/animals', async (req, res) => {
        const box = areaOf(req);
        if (!box) return res.status(400).json({ error: 'validation_error' });
        try { return res.json(await newest(box)); } catch (error) { return trouble(res, error); }
    });
    // The same for the map of a whole country or the world, with the real numbers: aihankapps-stray-map-index.js keeps
    // every animal and answers with counts where there are too many to send. While it is still reading, or cannot, this
    // answers what /animals does, and says how soon to ask again.
    const index = createIndex({ now, store: snapshotStore, ...indexOptions, read: async (box, extra) => (await area(box.west, box.south, box.east, box.north, extra)).animals });
    const KIND = ['', 'CAT', 'DOG', 'BIRD', 'RABBIT', 'OTHER'];
    // The words of a search come in the body of a request, never in its address, which is what logs keep; nothing here
    // writes them down. Each comes with the types of animal it is a name for.
    function wordsOf(value) {
        if (value === undefined) return [];
        if (!Array.isArray(value) || value.length > 8) return null;
        const words = value.map(word => ({ text: text(word && word.text, 60), types: Array.isArray(word && word.types) ? word.types : [] }));
        return words.every(word => word.text && word.types.length <= 80 && word.types.every(type => ANIMAL_TYPE.test(String(type)))) ? words : null;
    }
    async function answerView(res, source) {
        const box = areaOf({ query: source }), zoom = finite(source.zoom, 0, 22), kind = source.kind === undefined ? '' : source.kind, words = wordsOf(source.words), region = source.region === undefined ? '' : source.region;
        if (!box || zoom === null || !KIND.includes(kind) || words === null || !(region === '' || REGION_KEYS.has(region))) return res.status(400).json({ error: 'validation_error' });
        let whole = null;
        try {
            if (words.length && !index.size()) await newest(box);
            whole = await index.view({ ...box, zoom, kind, words, region });
        } catch (_) { /* as before the index existed */ }
        if (whole) return res.json({ ...whole, refreshSeconds: whole.complete && !(whole.world === null && index.warming()) ? 60 : index.warming() ? (whole.complete ? 20 : 4) : 60 });
        try {
            const some = await newest(box);
            return res.json({ complete: false, ...some, animals: some.animals.filter(animal => !region || regionOf(animal) === region), cells: [], total: null, older: null, world: null, worldOlder: null, kinds: KIND_ORDER, refreshSeconds: index.warming() ? 4 : 60 });
        } catch (error) { return trouble(res, error); }
    }
    router.get('/animals/view', (req, res) => answerView(res, { ...req.query, words: undefined }));
    router.post('/animals/view', (req, res) => answerView(res, req.body && typeof req.body === 'object' ? req.body : {}));
    // A page of the list: the animals of an area, or of the world without one, those with a photo first and then newest first.
    router.post('/animals/list', async (req, res) => {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const box = body.west === undefined ? null : areaOf({ query: body }), kind = body.kind === undefined ? '' : body.kind, words = wordsOf(body.words), region = body.region === undefined ? '' : body.region;
        const offset = body.offset === undefined ? 0 : finite(body.offset, 0, 100000), limit = body.limit === undefined ? 30 : finite(body.limit, 1, 300);
        if ((body.west !== undefined && !box) || !KIND.includes(kind) || words === null || !(region === '' || REGION_KEYS.has(region)) || !Number.isInteger(offset) || !Number.isInteger(limit)) return res.status(400).json({ error: 'validation_error' });
        try {
            if (!index.size()) await newest(box || { west: -180, south: -90, east: 180, north: 90 });
            const page = await index.list({ box, kind, words, region, old: body.old === true, offset, limit });
            return res.json({ ...page, refreshSeconds: page.complete ? 60 : index.warming() ? 4 : 60 });
        } catch (error) { return trouble(res, error); }
    });
    router.get('/animals/nearby', async (req, res) => {
        const device = needDevice(req, res); if (!device) return undefined;
        const latitude = finite(req.query.latitude, -90, 90), longitude = finite(req.query.longitude, -180, 180);
        const type = String(req.query.type || '');
        if (latitude === null || longitude === null || !ANIMAL_TYPE.test(type)) return res.status(400).json({ error: 'validation_error' });
        const query = new URLSearchParams({ latitude: String(latitude), longitude: String(longitude), type, radiusMeters: '50' });
        try {
            const result = await call('GET', `/v1/animals/nearby?${query}`, { device });
            return reply(res, result.status === 200 && SHAPES.list(result.body) ? { ...result, body: result.body.map(asShown) } : result, 'list');
        } catch (error) { return trouble(res, error); }
    });
    // One record as anybody sees it, read once for all who ask at the same time.
    async function forAnybody(key) {
        const result = await shared(sharedDetails, key, () => call('GET', `/v1/animals/${key}`, { device: viewerDevice }));
        // Only a record, or the word that it is gone, is kept for everyone; a busy, failed or unreadable read is asked again.
        if (result.status !== 404 && !(result.status === 200 && SHAPES.record(result.body))) sharedDetails.delete(key);
        return detailShown(result);
    }
    // For the preview of a shared address (aihankapps-stray-map-share.js): the record, or null.
    router.animal = async id => { const { status, body } = await forAnybody(id); return status === 200 && SHAPES.record(body) ? body : null; };
    router.get('/animals/:id', async (req, res) => {
        const id = String(req.params.id || '');
        if (!DEVICE.test(id)) return res.status(404).json({ error: 'not_found' });
        const device = deviceOf(req);
        try {
            // A visitor with their own device id sees their own photos that are still waiting for review.
            if (device) return reply(res, detailShown(await call('GET', `/v1/animals/${id.toLowerCase()}`, { device })), 'record');
            return reply(res, await forAnybody(id.toLowerCase()), 'record');
        } catch (error) { return trouble(res, error); }
    });
    router.get('/me/animals', async (req, res) => {
        const device = needDevice(req, res); if (!device) return undefined;
        try { return reply(res, await call('GET', '/v1/me/animals', { device }), 'list'); } catch (error) { return trouble(res, error); }
    });

    // ---- writing -------------------------------------------------------------------------------------------------
    router.post('/animals', async (req, res) => {
        const device = needDevice(req, res); if (!device) return undefined;
        const body = animalBody(req.body);
        if (!body) return res.status(400).json({ error: 'validation_error' });
        try {
            const result = await call('POST', '/v1/animals', { device, adminKey: adminKeyOf(req), json: body });
            if (result.status === 201) listsChanged();   // the new animal shows at once
            return reply(res, result, 'record');
        } catch (error) { return trouble(res, error); }
    });
    router.delete('/animals/:id', async (req, res) => {
        const device = needDevice(req, res); if (!device) return undefined;
        const id = String(req.params.id || '');
        if (!DEVICE.test(id)) return res.status(404).json({ error: 'not_found' });
        try {
            const result = await call('DELETE', `/v1/animals/${id.toLowerCase()}`, { device });
            if (result.status === 204) { sharedDetails.delete(id.toLowerCase()); index.remove(id.toLowerCase()); listsChanged(); }
            return reply(res, result);
        } catch (error) { return trouble(res, error); }
    });
    router.post('/animals/:id/sightings', async (req, res) => {
        const device = needDevice(req, res); if (!device) return undefined;
        const id = String(req.params.id || '');
        if (!DEVICE.test(id)) return res.status(404).json({ error: 'not_found' });
        const location = point(req.body && req.body.location);
        if (!location) return res.status(400).json({ error: 'validation_error' });
        try {
            const result = await call('POST', `/v1/animals/${id.toLowerCase()}/sightings`, { device, adminKey: adminKeyOf(req), json: { location, photoUploadIds: [] } });
            if (result.status === 201) { sharedDetails.delete(id.toLowerCase()); listsChanged(); }
            return reply(res, result);
        } catch (error) { return trouble(res, error); }
    });

    // Reporting a record, a photo or a comment, as the App does. The App API hides what was reported from the
    // reporter's own device id; the shared map read is not affected, so a report cannot hide anything from others.
    router.post('/reports', async (req, res) => {
        const device = needDevice(req, res); if (!device) return undefined;
        const input = req.body && typeof req.body === 'object' ? req.body : {};
        const targetType = String(input.targetType || ''), targetId = String(input.targetId || ''), reason = String(input.reason || '');
        const details = input.details === undefined || input.details === null ? '' : text(input.details, 500);
        if (!REPORT_TARGETS.has(targetType) || !DEVICE.test(targetId) || !REPORT_REASONS.has(reason) || details === undefined) {
            return res.status(400).json({ error: 'validation_error' });
        }
        const json = { targetType, targetId: targetId.toLowerCase(), reason };
        if (details.trim()) json.details = details.trim();
        try { return reply(res, await call('POST', '/v1/reports', { device, json })); } catch (error) { return trouble(res, error); }
    });

    // ---- photos --------------------------------------------------------------------------------------------------
    // Photos are few at a time from the moment one arrives until the App API has answered for it: the file is held in
    // memory, downloaded or redrawn here, then passed on.
    // The page sends one random key per photo. A photo sent again with the same key, because the answer was lost on
    // the way to the browser, gets the App API's first answer instead of being stored a second time; a repeat that
    // comes while the first is still on its way waits for it. Only answers that stored a photo are kept.
    const storedPhotos = new Map();
    const photoKey = (req, device) => (DEVICE.test(String(req.query.key || '')) ? `${device}:${String(req.query.key).toLowerCase()}` : null);
    const refusal = (status, error) => ({ status, body: { error }, here: true });
    const answerPhoto = (res, result) => (result.trouble ? trouble(res, result.trouble) : result.here ? res.status(result.status).json(result.body) : reply(res, result, 'record'));
    async function onePhoto(req, res, device, work) {
        const key = photoKey(req, device);
        const now = Date.now();
        for (const [name, item] of storedPhotos) { if (now - item.at <= PHOTO_MEMORY_MS) break; if (item.settled) storedPhotos.delete(name); }
        // A repeat waits for the photo on its way under the same key. When that one was not stored, the first repeat
        // to wake sends it again (it takes the key before anything else can run) and the others wait for that one.
        let earlier = key && storedPhotos.get(key);
        while (earlier) {
            const first = await earlier.done;
            if (first) return answerPhoto(res, first);
            const next = storedPhotos.get(key);
            earlier = next !== earlier ? next : null;
        }
        if (uploading >= maxUploads) return res.status(503).json({ error: 'source_busy', retryAfterSeconds: 5 });
        uploading++;
        let entry = null, settle = () => {};
        if (key) {
            entry = { at: now, settled: false, done: new Promise(resolve => { settle = resolve; }) };
            storedPhotos.delete(key); storedPhotos.set(key, entry);
            // Over the limit, the oldest answer already given goes; a photo still on its way is never dropped.
            if (storedPhotos.size > PHOTO_MEMORY_ITEMS) for (const [name, item] of storedPhotos) { if (item.settled) { storedPhotos.delete(name); break; } }
        }
        let result;
        try { result = await work(); } catch (error) { result = { trouble: error }; } finally { uploading--; }
        const stored = !result.trouble && !result.here && result.status >= 200 && result.status < 300 && SHAPES.record(result.body);
        if (entry) entry.settled = true;
        settle(stored ? result : null);
        if (!stored && entry && storedPhotos.get(key) === entry) storedPhotos.delete(key);
        return answerPhoto(res, result);
    }
    function sendPhoto(device, bytes, type, adminKey) {
        const form = new FormData();
        const name = type === 'image/png' ? 'photo.png' : type === 'image/webp' ? 'photo.webp' : type.startsWith('image/hei') ? 'photo.heic' : 'photo.jpg';
        form.append('file', new Blob([bytes], { type }), name);
        return call('POST', '/v1/uploads', { device, adminKey, form, waitMs: uploadWaitMs });
    }
    // Receiving the file. A sending that stops halfway, or that takes longer than receiveWaitMs, gives its place back:
    // the upload library notices neither by itself, and would hold the place for good.
    function receivePhoto(req, res) {
        return new Promise(resolve => {
            let finished = false, timer = null;
            const end = result => {
                if (finished) return;
                finished = true; clearTimeout(timer); req.off('close', cut); resolve(result);
            };
            const cut = () => { if (!req.complete) { req.unpipe(); end(refusal(400, 'photo_missing')); } };
            timer = setTimeout(() => { req.unpipe(); req.destroy(); end(refusal(504, 'upload_timeout')); }, receiveWaitMs);
            req.on('close', cut);
            upload.single('file')(req, res, error => {
                if (error) return end(error.code === 'LIMIT_FILE_SIZE' ? refusal(413, 'photo_too_large') : refusal(400, 'photo_missing'));
                if (!req.file || !req.file.buffer || !req.file.buffer.length) return end(refusal(400, 'photo_missing'));
                const type = String(req.file.mimetype || '').toLowerCase();
                if (!PHOTO_TYPES.has(type)) return end(refusal(415, 'unsupported_image'));
                return end({ bytes: req.file.buffer, type });
            });
        });
    }
    router.post('/uploads', (req, res) => {
        const device = needDevice(req, res); if (!device) return undefined;
        return onePhoto(req, res, device, async () => {
            const received = await receivePhoto(req, res);
            return received.bytes ? sendPhoto(device, received.bytes, received.type, adminKeyOf(req)) : received;
        });
    });
    router.post('/uploads/from-url', (req, res) => {
        const device = needDevice(req, res); if (!device) return undefined;
        const address = req.body && req.body.url;
        if (typeof address !== 'string' || !address.trim() || address.length > 2048) return res.status(400).json({ error: 'url_invalid' });
        return onePhoto(req, res, device, async () => {
            let photo;
            try {
                const fetched = await download(address);
                photo = await normalisePhoto(loadSharp(), fetched.bytes);
            } catch (error) {
                const code = error && error.code;
                const answers = {
                    URL_INVALID: [400, 'url_invalid'], URL_NOT_ALLOWED: [400, 'url_not_allowed'], URL_TIMEOUT: [504, 'url_timeout'],
                    URL_TOO_LARGE: [413, 'url_too_large'], URL_NOT_IMAGE: [415, 'url_not_image'], IMAGE_TOO_SMALL: [422, 'image_too_small'],
                    URL_HTTP_ERROR: [502, 'url_unreachable'], URL_UNREACHABLE: [502, 'url_unreachable'],
                };
                return refusal(...(answers[code] || [502, 'url_unreachable']));
            }
            return sendPhoto(device, photo, 'image/jpeg', adminKeyOf(req));
        });
    });

    router.use((_req, res) => res.status(404).json({ error: 'not_found' }));
    return router;
}

module.exports = { createRouter, downloadPhoto, normalisePhoto, publicAddress, allowedUrl, guardedLookup, animalBody, UPSTREAM };
