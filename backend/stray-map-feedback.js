'use strict';
// Dedicated anonymous write-only intake. The existing Hub is the only reader.
const express = require('express');
const { visitorOf } = require('./lib/visitor-address');
const { rateLimit } = require('express-rate-limit');
const inbox = require('./aihankapps-hub-inbox');
const SOURCE = 'stray-map-web';
const APP = 'stray-map';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRIVATE = /(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+?\d[\d ().-]{7,}\d)|https?:\/\/|www\.|(?:sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9]{12,}|BEGIN [A-Z ]*PRIVATE KEY)/i;
function valid(body) {
    if (!body || Object.getPrototypeOf(body) !== Object.prototype || Object.keys(body).sort().join(',') !== 'category,id,message' ||
        typeof body.id !== 'string' || !UUID.test(body.id) || !['bug', 'feature', 'other'].includes(body.category) ||
        typeof body.message !== 'string' || body.message !== body.message.trim() || [...body.message].length < 5 ||
        [...body.message].length > 1200 || Buffer.byteLength(body.message, 'utf8') > 4800 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body.message) || PRIVATE.test(body.message) || inbox.sensitive(body.message)) return false;
    return true;
}
function failure(status, code) { return Object.assign(new Error(code), { status, code }); }
async function save(pool, body) {
    if (!valid(body)) throw failure(400, 'invalid_report');
    if (!pool || typeof pool.query !== 'function') throw failure(503, 'unavailable');
    // Same idempotent schema setup already used by the Hub; no new table or role.
    await inbox.prepare(pool);
    const args = [SOURCE, body.id, APP, 'web', body.category, body.message];
    const result = await pool.query(`INSERT INTO aihankapps_hub_feedback
        (source, ext_id, app_id, channel, category, message, version, reporter, has_image, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,NULL,NULL,FALSE,NOW()) ON CONFLICT (source, ext_id) DO NOTHING
        RETURNING created_at`, args);
    let row = result.rows[0]; const duplicate = !row;
    if (duplicate) {
        const prior = await pool.query('SELECT category, message, created_at FROM aihankapps_hub_feedback WHERE source = $1 AND ext_id = $2', args.slice(0, 2));
        row = prior.rows[0];
        if (!row) throw failure(503, 'unavailable');
        if (row.category !== body.category || row.message !== body.message) throw failure(409, 'report_id_conflict');
    }
    const date = new Date(row.created_at);
    if (!Number.isFinite(date.getTime())) throw failure(503, 'unavailable');
    return { success: true, saved: true, id: body.id, createdAt: date.toISOString(), duplicate };
}
function createRouter({ getPool, isReady }) {
    if (typeof getPool !== 'function' || typeof isReady !== 'function') throw new TypeError('Existing storage and readiness required');
    const router = express.Router();
    router.use((_req, res, next) => { res.set({ 'Cache-Control': 'private, no-store, max-age=0', 'CDN-Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }); next(); });
    router.use((req, res, next) => {
        if (req.method !== 'POST' || req.path !== '/') return res.status(404).json({ success: false, saved: false, error: 'not_found' });
        const origin = req.get('origin');
        if (origin && !['https://eclawbot.com', 'https://www.eclawbot.com'].includes(origin)) return res.status(403).json({ success: false, saved: false, error: 'origin_not_allowed' });
        next();
    });
    router.use(rateLimit({ keyGenerator: visitorOf, windowMs: 10 * 60 * 1000, max: 8, standardHeaders: true, legacyHeaders: false, message: { success: false, saved: false, error: 'rate_limited' } }));
    router.use((_req, res, next) => isReady() ? next() : res.status(503).json({ success: false, saved: false, error: 'unavailable' }));
    router.use(express.json({ limit: '6kb', strict: true }));
    router.post('/', async (req, res) => {
        try { const receipt = await save(getPool(), req.body); res.status(receipt.duplicate ? 200 : 201).json(receipt); }
        catch (err) { const status = [400, 409].includes(err.status) ? err.status : 503; res.status(status).json({ success: false, saved: false, error: status === 400 ? 'invalid_report' : status === 409 ? 'report_id_conflict' : 'unavailable' }); }
    });
    router.use((err, _req, res, _next) => { if (!res.headersSent) res.status(err.status === 400 || err.status === 413 || err.status === 415 ? 400 : 503).json({ success: false, saved: false, error: err.status === 400 || err.status === 413 || err.status === 415 ? 'invalid_report' : 'unavailable' }); });
    return router;
}
module.exports = { SOURCE, APP, valid, save, createRouter };
