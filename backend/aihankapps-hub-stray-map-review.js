'use strict';
// 浪浪地圖照片審核 in the AiHankApps hub (Hank, 2026-12-13: 「去增強中樞頁面的浪浪地圖, 要有照片給人工審核的介面, 我可以直接在
// 中樞上面作業, 舊的審核頁面可以移除」). The page part is aihankapps-hub/hub-stray-map-review.js.
//
// The hub reviews through the Stray Map App API's /v1/admin routes and holds none of its keys (Hank, 2026-12-13: 「能統一
// 走中樞密鑰就走 沒必要再額外多一把金鑰」): every request carries the hub's signature, made with a key derived from this
// server's own secret, the one that signs the sign-ins (JWT_SECRET). The App API holds only the public half, which grants
// nothing, and takes each signature once, only for the method, address and body it covers, until it expires a minute
// later (tools/stray-map-rebuild/hub-photo-review.cjs). The routes are mounted behind the hub's administrator session;
// the writes are accepted only from the hub page itself (canWrite, used by sameOriginApi in aihankapps-hub.js). Without
// the secret, or with one shorter than 32 characters, every route answers 503 REVIEW_NOT_CONNECTED.
//
//   GET  /stray-map/review/photos?status=rejected|pending|approved[&offset=N]   50 at a time
//   GET  /stray-map/review/reports                                              open content reports
//   POST /stray-map/review/photos/<id>/decision   { action: approve | reject | hide | restore, note }
//   POST /stray-map/review/appeals/<id>/decision  { action: reject, note }      (accepting an appeal is restore)
//   POST /stray-map/review/reports/<id>/decision  { action: dismiss | remove | remove_and_ban, note }
//
// Waiting photos are only the ones that belong to a record: a photo uploaded for a record that was never created is
// shown on no map and is counted apart. Since 2026-12-13 (Hank: 「疑似色情95%以上交給mac worker來判斷 不要人工審核」) the
// photos the automatic check finds possibly sexual are decided by the Mac worker (tools/stray-map-photo-worker), which
// signs with the same key; its decisions come with its one-line reason (checkedBy, workerNote). Only what the review needs reaches the browser (no device ids, storage keys or
// source addresses), and images only from Flickr's photo host. A write whose answer did not arrive is reported as
// REVIEW_OUTCOME_UNKNOWN and never sent again here: the page reads the photo's state again instead.

const crypto = require('crypto');
const express = require('express');
const { UPSTREAM } = require('./aihankapps-stray-map-app');

const PREFIX = '/stray-map/review';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WRITE = /^\/stray-map\/review\/(?:photos|appeals|reports)\/([^/]+)\/decision$/;
const SECRET_MIN = 32;
const SIGNED = 'aihankapps-hub/stray-map-review/v1', SIGNATURE_SECONDS = 60;
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
const PAGE = 50, MAX_OFFSET = 5000;
const WAIT_MS = 10000, MAX_JSON_BYTES = 2 * 1024 * 1024;
const STATUSES = ['rejected', 'pending', 'approved'];
const PHOTO_ACTIONS = ['approve', 'reject', 'hide', 'restore'];
const REPORT_ACTIONS = ['dismiss', 'remove', 'remove_and_ban'];
const SCORES = ['porn', 'hentai', 'sexy', 'neutral', 'drawing'];
// What the App API says when it declines; anything else is passed on as "declined" without a reason.
const REASONS = new Set(['photo_not_found', 'photo_not_pending', 'photo_not_visible', 'photo_not_restorable', 'photo_image_deleted',
    'photo_record_removed', 'photo_review_conflict', 'storage_provider_mismatch', 'appeal_not_found', 'appeal_already_resolved',
    'appeal_review_conflict', 'target_not_found', 'validation_error', 'conflict']);

const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : null;
const time = value => typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const word = value => typeof value === 'string' && /^[a-z_]{1,40}$/.test(value) ? value : null;

// The Ed25519 key the review is signed with, the same on every start for the same secret.
function signingKey(secret) {
    if (typeof secret !== 'string' || secret.trim().length < SECRET_MIN) return null;
    const seed = Buffer.from(crypto.hkdfSync('sha256', secret, 'aihankapps-hub', 'stray-map-review/ed25519/v1', 32));
    return crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' });
}

// Its public half as the App API holds it: the 32 raw bytes in base64url.
function publicKey(secret) {
    const key = signingKey(secret);
    return key && crypto.createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
}

// X-Hub-Signature: v1.<expiry, Unix seconds>.<nonce>.<the Ed25519 signature of these lines>
function sign(key, method, target, body, now = Date.now(), nonce = crypto.randomBytes(16).toString('base64url')) {
    const expires = String(Math.floor(now / 1000) + SIGNATURE_SECONDS);
    const message = [SIGNED, method, target, expires, nonce, crypto.createHash('sha256').update(body).digest('hex')].join('\n');
    return ['v1', expires, nonce, crypto.sign(null, Buffer.from(message), key).toString('base64url')].join('.');
}

// Flickr's photo host only: the page shows nothing from anywhere else.
function image(value) {
    if (typeof value !== 'string' || value.length > 2048) return null;
    try {
        const url = new URL(value);
        if (url.origin === 'https://live.staticflickr.com' && !url.username && !url.password && !url.search && !url.hash
            && /^\/\d+\/[\w.-]+\.(?:jpe?g|png|webp)$/i.test(url.pathname)) return url.href;
    } catch (_) { /* not an address */ }
    return null;
}

function scores(value) {
    if (!plain(value)) return null;
    const out = {};
    for (const key of SCORES) if (typeof value[key] === 'number' && value[key] >= 0 && value[key] <= 1) out[key] = value[key];
    return Object.keys(out).length ? out : null;
}

function photoRow(row) {
    const appeal = plain(row.appeal) && UUID.test(String(row.appeal.id)) ? {
        id: row.appeal.id, status: word(row.appeal.status), message: text(row.appeal.message, 500),
        createdAt: time(row.appeal.createdAt), dueAt: time(row.appeal.dueAt),
    } : null;
    const full = image(row.url);
    return {
        id: row.id, status: word(row.moderationStatus), createdAt: time(row.createdAt), reviewedAt: time(row.reviewedAt),
        reviewerNote: text(row.reviewerNote, 200), hidden: !!row.hiddenAt, removedBy: word(row.removalSource),
        autoDecision: word(row.autoModerationDecision), autoReason: text(row.autoModerationReason, 80), autoScores: scores(row.autoModerationScores),
        sensitive: row.sensitiveContent === true, description: text(row.description, 200), type: word(row.type),
        city: text(row.city, 100), district: text(row.district, 100), openReports: count(row.openReports) || 0,
        attached: typeof row.animalId === 'string' && UUID.test(row.animalId), recordRemoved: row.recordRemoved === true,
        deletionAt: time(row.deletionAt), imageDeleted: row.imageDeleted === true,
        image: full, thumb: image(row.thumbnailUrl) || full, appeal,
        // Decided by the Mac worker (tools/stray-map-photo-worker), with the one-line reason it gave.
        checkedBy: typeof row.autoModerationModel === 'string' && row.autoModerationModel.startsWith('mac-worker:') ? 'mac' : null,
        workerNote: text(row.workerNote, 200),
    };
}

function reportRow(row) {
    return {
        id: row.id, targetType: word(row.targetType), reason: word(row.reason), details: text(row.details, 1000), status: word(row.status),
        createdAt: time(row.createdAt), dueAt: time(row.dueAt), overdue: row.overdue === true, summary: text(row.targetSummary, 500),
        removed: row.targetRemoved === true, authorBanned: row.targetAuthorBanned === true, image: image(row.targetImageUrl),
    };
}

function canWrite(path) {
    const matched = WRITE.exec(path);
    return !!matched && UUID.test(matched[1]);
}

class Declined extends Error {
    constructor(status, reason) {
        super('Stray Map review request declined');
        this.status = status;
        this.reason = reason;
    }
}

// body: { action, note } with nothing else; note trimmed, at most `max` characters, required for `needsNote` actions.
function choice(body, actions, max, needsNote) {
    if (!plain(body) || Object.keys(body).some(key => key !== 'action' && key !== 'note') || !actions.includes(body.action)) return null;
    if (body.note !== undefined && (typeof body.note !== 'string' || body.note.trim().length > max)) return null;
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (!note && needsNote(body.action)) return null;
    return { action: body.action, note: note || undefined };
}

function mount(router, { limited, secret, fetchImpl = globalThis.fetch, origin = UPSTREAM, log = console } = {}) {
    if (typeof limited !== 'function') throw new Error('Stray Map review requires the hub rate limit');
    const key = signingKey(secret);
    // The App API counts requests per address and device id: the review gets a bucket of its own, apart from the
    // anonymous reads the Stray Map web page makes from this server. Admin routes never record a device.
    const device = crypto.randomUUID();

    async function request(path, body) {
        const url = new URL(path, origin), method = body ? 'POST' : 'GET', payload = body ? JSON.stringify(body) : '';
        let response;
        try {
            // Signed for the address exactly as it is sent: the path and the query.
            const signature = sign(key, method, url.pathname + url.search, payload);
            response = await fetchImpl(url, {
                method, redirect: 'error', signal: AbortSignal.timeout(WAIT_MS),
                headers: { Accept: 'application/json', 'X-Hub-Signature': signature, 'X-Device-Id': device, ...(body ? { 'Content-Type': 'application/json' } : {}) },
                body: body ? payload : undefined,
            });
        } catch (_) { throw new Declined(0); }
        let answer = null;
        if (/^application\/json\b/i.test(response.headers.get('content-type') || '')) {
            const chunks = [];
            let bytes = 0;
            try {
                for await (const chunk of response.body || []) {
                    bytes += chunk.byteLength;
                    if (bytes > MAX_JSON_BYTES) throw new Error('too large');
                    chunks.push(chunk);
                }
                answer = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch (_) { answer = null; }
        } else if (response.body) await response.body.cancel().catch(() => {});
        if (!response.ok) throw new Declined(response.status, plain(answer) && REASONS.has(answer.error) ? answer.error : null);
        if (!plain(answer)) throw new Declined(0);
        return answer;
    }

    const fail = (res, status, error, reason) => res.status(status).json({ success: false, error, ...(reason ? { reason } : {}) });
    function handler(fn) {
        return async (req, res) => {
            if (!key) return fail(res, 503, 'REVIEW_NOT_CONNECTED');
            if (limited(req)) return res.set('Retry-After', '60') && fail(res, 429, 'REVIEW_BUSY');
            try {
                return await fn(req, res);
            } catch (error) {
                const status = error instanceof Declined ? error.status : 0;
                if (status === 401 || status === 403 || status === 503) {
                    log.error('[AiHankAppsHub] stray-map review: the App API refused the hub signature (' + status + ')');
                    return fail(res, 502, 'REVIEW_KEY_REFUSED');
                }
                if (status === 429) return res.set('Retry-After', '60') && fail(res, 429, 'REVIEW_BUSY');
                if (status === 400 || status === 404 || status === 409) return fail(res, status, 'REVIEW_DECLINED', error.reason);
                if (!(error instanceof Declined)) log.error('[AiHankAppsHub] stray-map review failed:', error.message);
                return fail(res, 502, req.method === 'POST' ? 'REVIEW_OUTCOME_UNKNOWN' : 'REVIEW_UNAVAILABLE');
            }
        };
    }

    router.get(PREFIX + '/photos', handler(async (req, res) => {
        const { status = 'rejected', offset = '0' } = req.query;
        if (Object.keys(req.query).some(name => name !== 'status' && name !== 'offset') || !STATUSES.includes(status)
            || typeof offset !== 'string' || !/^\d{1,4}$/.test(offset) || Number(offset) > MAX_OFFSET) return fail(res, 400, 'INVALID_REVIEW_REQUEST');
        const query = new URLSearchParams({ status, limit: String(PAGE), offset, attached: status === 'pending' ? 'yes' : 'any' });
        const answer = await request('/v1/admin/photos?' + query);
        if (!Array.isArray(answer.photos) || !answer.photos.every(row => plain(row) && UUID.test(String(row.id)))) throw new Declined(0);
        const c = plain(answer.counts) ? answer.counts : {};
        const pending = count(c.pending), unattached = count(c.pendingUnattached);
        res.json({
            success: true,
            counts: { waiting: pending === null || unattached === null ? null : Math.max(0, pending - unattached), unattached, approved: count(c.approved), rejected: count(c.rejected) },
            hasNext: answer.photos.length === PAGE && Number(offset) + PAGE <= MAX_OFFSET,
            rows: answer.photos.map(photoRow),
        });
    }));

    async function reports() {
        const answer = await request('/v1/admin/reports');
        if (!Array.isArray(answer.reports) || !answer.reports.every(row => plain(row) && UUID.test(String(row.id)))) throw new Declined(0);
        return answer;
    }
    const open = row => row.status === 'open' || row.status === 'reviewing';
    router.get(PREFIX + '/reports', handler(async (req, res) => {
        if (Object.keys(req.query).length) return fail(res, 400, 'INVALID_REVIEW_REQUEST');
        const answer = await reports();
        const c = plain(answer.counts) ? answer.counts : {};
        res.json({ success: true, counts: { open: count(c.open), reviewing: count(c.reviewing), overdue: count(c.overdue), resolved: count(c.resolved) },
            rows: answer.reports.filter(open).map(reportRow) });
    }));

    const valid = req => UUID.test(req.params.id) && !Object.keys(req.query).length && req.is('application/json');
    // A body that is not small JSON is answered like any other incomplete request, in JSON.
    const parse = express.json({ limit: '4kb' });
    const json = (req, res, next) => parse(req, res, error => (error ? fail(res, 400, 'INVALID_REVIEW_REQUEST') : next()));
    router.post(PREFIX + '/photos/:id/decision', json, handler(async (req, res) => {
        const input = choice(req.body, PHOTO_ACTIONS, 200, action => action === 'reject' || action === 'hide');
        if (!input || !valid(req)) return fail(res, 400, 'INVALID_REVIEW_REQUEST');
        const answer = await request('/v1/admin/photos/' + req.params.id + '/decision', { decision: input.action, note: input.note });
        // Anything but the status this decision leads to is no answer: the page reads the photo again.
        const leadsTo = input.action === 'approve' || input.action === 'restore' ? 'approved' : 'rejected';
        if (answer.ok !== true || answer.moderationStatus !== leadsTo) throw new Declined(0);
        log.log('[AiHankAppsHub] stray-map review: photo ' + input.action);
        res.json({ success: true, status: answer.moderationStatus });
    }));
    router.post(PREFIX + '/appeals/:id/decision', json, handler(async (req, res) => {
        const input = choice(req.body, ['reject'], 500, () => true);
        if (!input || !valid(req)) return fail(res, 400, 'INVALID_REVIEW_REQUEST');
        const answer = await request('/v1/admin/photo-appeals/' + req.params.id + '/decision', { decision: input.action, note: input.note });
        if (answer.ok !== true) throw new Declined(0);
        log.log('[AiHankAppsHub] stray-map review: appeal ' + input.action);
        res.json({ success: true });
    }));
    // The report is read again first: its target comes from the App API, not from the page, and a case someone else
    // already closed is not acted on twice.
    router.post(PREFIX + '/reports/:id/decision', json, handler(async (req, res) => {
        const input = choice(req.body, REPORT_ACTIONS, 500, action => action !== 'dismiss');
        if (!input || !valid(req)) return fail(res, 400, 'INVALID_REVIEW_REQUEST');
        const report = (await reports()).reports.find(row => row.id === req.params.id);
        if (!report || !UUID.test(String(report.targetId)) || !['animal', 'comment', 'photo'].includes(report.targetType)) return fail(res, 404, 'REVIEW_DECLINED', 'target_not_found');
        if (!open(report)) return fail(res, 409, 'REVIEW_DECLINED', 'report_closed');
        const answer = await request('/v1/admin/action', { reportId: report.id, targetId: report.targetId, targetType: report.targetType, action: input.action, notes: input.note });
        if (answer.ok !== true) throw new Declined(0);
        log.log('[AiHankAppsHub] stray-map review: report ' + input.action);
        res.json({ success: true });
    }));
}

module.exports = { mount, canWrite, signingKey, publicKey, sign, image, photoRow, reportRow, PREFIX, SIGNED };
