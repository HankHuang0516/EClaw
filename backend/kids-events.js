// Anonymous kids-app event measurement + src attribution (#383, pilot: chinesewords).
//
// Follows the backend/app-portfolio-analytics.js pattern exactly:
// Origin whitelist + per-IP hashed rate limit + UUID dedupe table +
// daily aggregate table + one atomic upsert, Asia/Taipei day.
//
// Duty rulings applied (2026-12-20 04:11):
//  (1) The event name keeps the Hank spec `pay_success`, but its meaning is
//      self-reported confirmation only, NOT verified payment: the parent
//      taps "我已加入，解鎖" after visiting the external Facebook subscription
//      page; there is no payment callback. The daily table carries a `plan`
//      dimension so the self-reported plan is separable, and the comment on
//      the table says so in plain language.
//  (4) Dedupe UUIDs are kept 7 days, then deleted (see pruneDedupe()).
//  (6) The read-back endpoint is passcode-gated (Bearer read key, same
//      timing-safe pattern as the hub reader key AIHANKAPPS_HUB_READ_KEY in
//      aihankapps-hub.js); funnel numbers are never public. No raw request
//      is ever returned or stored.
//  (7) `src` is format-validated only (no registry); anything not matching
//      the pattern is rejected with 400.
//  (8) `app_open` once-a-day dedupe is the frontend's job; the backend just
//      accepts the event and aggregates it correctly.
//
// Privacy: strict field whitelist — any unknown field (e.g. email, deviceId,
// name) is a 400. No IP, no User-Agent, no raw body is stored; the IP is
// only sha256-hashed in memory for rate limiting. The dedupe table stores
// only a random UUID + timestamp.
const crypto = require('crypto');
const { visitorOf } = require('./lib/visitor-address');
const express = require('express');

const ORIGINS = new Set([
    'https://eclawbot.com',
    'https://www.eclawbot.com',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SRC = /^[A-Za-z0-9_-]{1,64}$/;
const PLAN = /^[A-Za-z0-9_-]{1,64}$/;
const APPS = new Set(['chinesewords', 'bpmf']);
const EVENTS = new Set(['app_open', 'first_complete', 'return', 'paywall_view', 'pay_click', 'pay_success']);
const BUCKETS = new Set(['D1', 'D7', 'D30']);
// Only these fields may appear in a POST body. Anything else -> 400.
const ALLOWED_FIELDS = new Set(['eventId', 'app', 'event', 'src', 'grade', 'bucket', 'plan']);

// Dedupe window (ruling 4): a UUID is kept 7 days, then deleted.
const DEDUPE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const RATE_LIMIT_PER_MINUTE = 120;

const preparations = new WeakMap();
const rates = new Map();

function prepare(pool) {
    if (!pool) return Promise.reject(new Error('Database unavailable'));
    if (!preparations.has(pool)) {
        const promise = (async () => {
            await pool.query(`CREATE TABLE IF NOT EXISTS kids_event_dedupe (
                event_id UUID PRIMARY KEY,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )`);
            await pool.query(`CREATE INDEX IF NOT EXISTS kids_event_dedupe_created_at_idx
                ON kids_event_dedupe (created_at)`);
            // pay_success is a SELF-REPORTED confirmation ("我已加入，解鎖"), NOT a
            // verified payment: the app has no payment callback (Facebook external
            // subscription). `plan` only distinguishes which self-reported plan
            // was claimed (e.g. fb30 = NT$30/month Facebook subscription).
            await pool.query(`CREATE TABLE IF NOT EXISTS kids_event_daily (
                day DATE NOT NULL,
                app TEXT NOT NULL,
                event TEXT NOT NULL,
                src TEXT NOT NULL,
                grade SMALLINT NOT NULL DEFAULT 0,
                bucket TEXT NOT NULL DEFAULT '',
                plan TEXT NOT NULL DEFAULT '',
                count BIGINT NOT NULL DEFAULT 0 CHECK (count >= 0),
                PRIMARY KEY (day, app, event, src, grade, bucket, plan)
            )`);
        })().catch(error => {
            preparations.delete(pool);
            throw error;
        });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}

// Delete dedupe UUIDs older than 7 days (ruling 4). Best effort: a failure
// here must never block accepting an event; the next POST retries it.
async function pruneDedupe(pool) {
    try {
        const cutoff = new Date(Date.now() - DEDUPE_RETENTION_MS).toISOString();
        await pool.query('DELETE FROM kids_event_dedupe WHERE created_at < $1', [cutoff]);
    } catch (error) {
        console.error('[KidsEvents] dedupe prune failed:', error.message);
    }
}

function limited(req) {
    const now = Date.now();
    if (rates.size >= 5000) {
        for (const [key, value] of rates) if (value.until <= now) rates.delete(key);
    }
    const key = crypto.createHash('sha256').update(visitorOf(req)).digest('hex');
    let rate = rates.get(key);
    if (!rate || rate.until <= now) {
        if (rates.size >= 5000 && !rate) return true;
        rate = { count: 0, until: now + 60000 };
        rates.set(key, rate);
    }
    return ++rate.count > RATE_LIMIT_PER_MINUTE;
}

// Pure validation, exported for unit tests. Returns { ok: true, row } with
// the normalized daily-table row, or { ok: false, error } with a short code.
function validateEvent(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { ok: false, error: 'body_must_be_object' };
    }
    const extra = Object.keys(body).filter(key => !ALLOWED_FIELDS.has(key));
    if (extra.length) return { ok: false, error: 'unknown_field', extra };
    const { eventId, app, event, src, grade, bucket, plan } = body;
    if (typeof eventId !== 'string' || !UUID.test(eventId)) {
        return { ok: false, error: 'eventId_must_be_uuid_v4' };
    }
    if (typeof app !== 'string' || !APPS.has(app)) {
        return { ok: false, error: 'app_must_be_chinesewords_or_bpmf' };
    }
    if (typeof event !== 'string' || !EVENTS.has(event)) {
        return { ok: false, error: 'event_not_allowed' };
    }
    if (typeof src !== 'string' || !SRC.test(src)) {
        return { ok: false, error: 'src_format' };
    }
    // grade: required on first_complete (integer 1-6), forbidden elsewhere.
    if (event === 'first_complete') {
        if (!Number.isInteger(grade) || grade < 1 || grade > 6) {
            return { ok: false, error: 'grade_must_be_1_to_6' };
        }
    } else if (grade !== undefined) {
        return { ok: false, error: 'grade_only_on_first_complete' };
    }
    // bucket: required on return (D1/D7/D30), forbidden elsewhere.
    if (event === 'return') {
        if (typeof bucket !== 'string' || !BUCKETS.has(bucket)) {
            return { ok: false, error: 'bucket_must_be_D1_D7_or_D30' };
        }
    } else if (bucket !== undefined) {
        return { ok: false, error: 'bucket_only_on_return' };
    }
    // plan: only on pay_success, optional; when present it is a short code
    // string (e.g. fb30). It records which plan the parent CLAIMED, not a
    // verified purchase (ruling 1).
    if (event === 'pay_success') {
        if (plan !== undefined && (typeof plan !== 'string' || !PLAN.test(plan))) {
            return { ok: false, error: 'plan_format' };
        }
    } else if (plan !== undefined) {
        return { ok: false, error: 'plan_only_on_pay_success' };
    }
    return {
        ok: true,
        row: {
            app, event, src,
            grade: event === 'first_complete' ? grade : 0,
            bucket: event === 'return' ? bucket : '',
            plan: event === 'pay_success' ? (plan || '') : '',
        },
    };
}

// Read key (ruling 6): same pattern as the hub reader key in
// aihankapps-hub.js — one long random key from the Railway variable
// AIHANKAPPS_KIDS_EVENTS_READ_KEY, sent as `Authorization: Bearer <key>`.
// Unset, or shorter than 32 characters: there is no key and every read is 401.
const READ_KEY_MIN = 32;
function readKey(value) {
    const key = typeof value === 'string' ? value.trim() : '';
    return key.length >= READ_KEY_MIN && !/\s/.test(key) ? key : null;
}
function readKeyMatches(req, key) {
    if (!key) return false;
    const header = req.get('authorization');
    const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
    if (!match) return false;
    const digest = value => crypto.createHash('sha256').update(value).digest();
    return crypto.timingSafeEqual(digest(match[1]), digest(key));
}

function createRouter(getPool, options = {}) {
    const router = express.Router();
    const key = readKey(options.readKey || process.env.AIHANKAPPS_KIDS_EVENTS_READ_KEY);
    router.use((req, res, next) => {
        const origin = req.get('origin');
        if (ORIGINS.has(origin) || (req.method === 'GET' && origin === 'null')) {
            res.set('Access-Control-Allow-Origin', origin);
            res.vary('Origin');
        }
        res.set('Cache-Control', 'no-store');
        next();
    });
    router.use(express.text({ type: 'text/plain', limit: '2kb' }));

    // Daily aggregates only (today + per-day rows). Never returns raw
    // requests, UUIDs, IPs or user agents — none of those are stored beyond
    // the 7-day dedupe UUIDs, which are never exposed here.
    router.get('/', async (req, res) => {
        if (!readKeyMatches(req, key)) return res.status(401).json({ success: false });
        try {
            const pool = getPool();
            await prepare(pool);
            const day = typeof req.query.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.day)
                ? req.query.day : null;
            const result = await pool.query(`
                SELECT day::text AS day, app, event, src, grade, bucket, plan, count::text AS count
                FROM kids_event_daily
                ${day ? 'WHERE day = $1::date' : ''}
                ORDER BY day DESC, app, event, src, grade, bucket, plan
                LIMIT 5000
            `, day ? [day] : []);
            const clock = await pool.query(`SELECT
                TO_CHAR(NOW() AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD') AS day,
                (SELECT MIN(day)::text FROM kids_event_daily) AS "startedAt"`);
            res.json({
                success: true, schemaVersion: 1, timeZone: 'Asia/Taipei',
                ...clock.rows[0],
                // pay_success counts are self-reported confirmations, not
                // verified payments (ruling 1).
                paySuccessMeaning: 'self_reported_confirmation_not_verified_payment',
                rows: result.rows.map(row => ({
                    day: row.day, app: row.app, event: row.event, src: row.src,
                    grade: Number(row.grade), bucket: row.bucket, plan: row.plan,
                    count: Number(row.count),
                })),
            });
        } catch (error) {
            console.error('[KidsEvents] read failed:', error.message);
            res.status(503).json({ success: false, error: 'Statistics temporarily unavailable' });
        }
    });

    router.post('/events', async (req, res) => {
        if (!ORIGINS.has(req.get('origin'))) return res.status(403).json({ success: false });
        if (limited(req)) return res.status(429).set('Retry-After', '60').json({ success: false });
        let body = req.body;
        if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch { return res.status(400).json({ success: false }); }
        }
        const checked = validateEvent(body);
        if (!checked.ok) return res.status(400).json({ success: false, error: checked.error });
        try {
            const pool = getPool();
            await prepare(pool);
            await pruneDedupe(pool);
            // One atomic statement: concurrent retries cannot increment twice.
            const result = await pool.query(`
                WITH accepted AS (
                    INSERT INTO kids_event_dedupe (event_id) VALUES ($1::uuid)
                    ON CONFLICT DO NOTHING RETURNING event_id
                )
                INSERT INTO kids_event_daily (day, app, event, src, grade, bucket, plan, count)
                SELECT (NOW() AT TIME ZONE 'Asia/Taipei')::date, $2, $3, $4, $5, $6, $7, 1 FROM accepted WHERE TRUE
                ON CONFLICT (day, app, event, src, grade, bucket, plan) DO UPDATE
                    SET count = kids_event_daily.count + 1
                RETURNING count
            `, [body.eventId, checked.row.app, checked.row.event, checked.row.src,
                checked.row.grade, checked.row.bucket, checked.row.plan]);
            res.json({ success: true, accepted: result.rowCount > 0 });
        } catch (error) {
            console.error('[KidsEvents] write failed:', error.message);
            res.status(503).json({ success: false });
        }
    });
    return router;
}

module.exports = { createRouter, validateEvent, readKey, DEDUPE_RETENTION_MS };
