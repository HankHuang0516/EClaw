'use strict';

// Server-side idempotency-key dedupe for /api/transform.
// Card: card_47ed9a0c (OODA-R Phase 2 #5 offline delivery queue).
// Spec: docs/offline-delivery-queue-spec.md.
//
// Express middleware that caches the (status, response body) of the FIRST
// call for a given (deviceId, Idempotency-Key) pair, then short-circuits
// subsequent calls within 24h to return the cached response.
//
// Design rules:
// - Raw client key never lands in the DB — only sha256(deviceId|key|route).
// - Missing header → no-op (legacy clients keep working).
// - A stored answer is only for a caller the route itself would accept
//   (`mayReplay`). Anyone else goes to the handler, which refuses them, and
//   their answer is not stored. The secret is not part of the key, so a retry
//   sent after a secret change is still recognised.
// - DB lookup error → fall through to handler (availability > perfect dedupe).
// - First-write insert is async + ON CONFLICT DO NOTHING (race-safe).

const crypto = require('crypto');

const TTL_HOURS = 24;
const MIN_KEY_LEN = 8;
const MAX_KEY_LEN = 128;

// Inline DDL matches the outbound_msg_pending pattern in entity-status.js.
// The migrations/20260609_idempotency_keys.up.sql file mirrors this shape
// for the historical record + the explicit down sibling.
async function ensureTable(pool) {
    if (!pool || typeof pool.query !== 'function') return;
    await pool.query(`
        CREATE TABLE IF NOT EXISTS idempotency_keys (
            id BIGSERIAL PRIMARY KEY,
            hash CHAR(64) NOT NULL UNIQUE,
            response_blob JSONB NOT NULL,
            status_code SMALLINT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_idem_expires_at
            ON idempotency_keys(expires_at);
    `);
}

async function sweepExpired(pool) {
    if (!pool || typeof pool.query !== 'function') return { deleted: 0 };
    try {
        const result = await pool.query(
            'DELETE FROM idempotency_keys WHERE expires_at < NOW() RETURNING id'
        );
        return { deleted: result.rowCount || result.rows.length || 0 };
    } catch (err) {
        console.error('[idem] sweepExpired error:', err && err.message);
        return { deleted: 0, error: err && err.message };
    }
}

function startSweeper(pool, intervalMs) {
    const ms = Math.max(60_000, parseInt(intervalMs) || 5 * 60_000);
    return setInterval(() => {
        sweepExpired(pool).then((res) => {
            if (res.deleted > 0) {
                console.log(`[idem] swept ${res.deleted} expired rows`);
            }
        }).catch((err) => {
            console.error('[idem] sweep tick error:', err && err.message);
        });
    }, ms);
}

// A key is only known to the route it was sent to.
function hashKey(deviceId, key, route = '') {
    return crypto.createHash('sha256').update(`${deviceId}|${key}${route && `|${route}`}`).digest('hex');
}

function isValidClientKey(key) {
    if (typeof key !== 'string') return false;
    if (key.length < MIN_KEY_LEN || key.length > MAX_KEY_LEN) return false;
    return /^[\w.\-]+$/.test(key);
}

function makeMiddleware(pool, { ttlHours = TTL_HOURS, mayReplay = () => true } = {}) {
    return async function idempotencyMiddleware(req, res, next) {
        const clientKey = req.get('Idempotency-Key') || req.get('idempotency-key');
        const deviceId = req.body && req.body.deviceId;
        if (!clientKey || !deviceId || !isValidClientKey(clientKey)) {
            return next();
        }
        if (!await mayReplay(req)) return next();
        const hash = hashKey(deviceId, clientKey, req.path);

        try {
            const cached = await pool.query(
                'SELECT response_blob, status_code FROM idempotency_keys WHERE hash = $1 AND expires_at > NOW()',
                [hash]
            );
            if (cached.rows.length > 0) {
                res.set('X-Idempotent-Hit', '1');
                return res.status(cached.rows[0].status_code).json(cached.rows[0].response_blob);
            }
        } catch (err) {
            console.warn('[idem] cache lookup failed:', err && err.message);
            return next();
        }

        const origJson = res.json.bind(res);
        res.json = (body) => {
            const status = res.statusCode || 200;
            // A retry with refreshed credentials must be judged again.
            if (status === 401 || status === 403) return origJson(body);
            pool.query(
                `INSERT INTO idempotency_keys (hash, response_blob, status_code, expires_at)
                 VALUES ($1, $2::jsonb, $3, NOW() + ($4 || ' hours')::interval)
                 ON CONFLICT (hash) DO NOTHING`,
                [hash, JSON.stringify(body), status, String(ttlHours)]
            ).catch((err) => {
                console.warn('[idem] insert failed:', err && err.message);
            });
            return origJson(body);
        };

        next();
    };
}

module.exports = {
    makeMiddleware,
    ensureTable,
    sweepExpired,
    startSweeper,
    hashKey,
    isValidClientKey,
    TTL_HOURS,
    MIN_KEY_LEN,
    MAX_KEY_LEN,
};
