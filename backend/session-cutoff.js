'use strict';

/**
 * "Sessions signed before this moment no longer count", per account and per device.
 *
 * Empty for everyone by default. Rotating a device secret sets it for that device
 * and its linked account; every place that accepts the eclaw_session token goes
 * through verifySession(). Kept in memory because the check runs on each request,
 * and stored in user_accounts / devices (sessions_valid_after) for restarts.
 */

const jwt = require('jsonwebtoken');

// Covers a sign-in that was already in progress while the rotation committed: its
// token still falls before the cutoff. Tokens signed afterwards start just past it.
const MARGIN_MS = 30 * 1000;
const RETRY_MS = 30 * 1000;
const MISSING_COLUMN_OR_TABLE = new Set(['42703', '42P01']);

const byUser = new Map();   // user id -> cutoff in seconds
const byDevice = new Map(); // device id -> cutoff in seconds

const toSeconds = (ms) => Math.floor(Number(ms) / 1000);

function cutoffFor(userId, deviceId) {
    return Math.max(byUser.get(String(userId)) || 0, byDevice.get(String(deviceId)) || 0);
}

function set({ userIds = [], deviceId, validAfter }) {
    const seconds = toSeconds(validAfter);
    if (deviceId) byDevice.set(String(deviceId), seconds);
    userIds.forEach((id) => byUser.set(String(id), seconds));
}

/** jwt.verify for session tokens; an ended session fails like an expired one. */
function verifySession(token, secret, options) {
    const decoded = jwt.verify(token, secret, options);
    const cutoff = decoded ? cutoffFor(decoded.userId, decoded.deviceId) : 0;
    if (cutoff && !(decoded.iat > cutoff)) {
        const error = new Error('session ended');
        error.name = 'TokenExpiredError';
        throw error;
    }
    return decoded;
}

/** `iat` claim for a new session, always past the cutoff. */
function issuedAt(userId, deviceId, now = Date.now()) {
    return Math.max(toSeconds(now), cutoffFor(userId, deviceId) + 1);
}

/**
 * Read stored cutoffs. A column that does not exist yet means nobody has one, so
 * sign-in keeps working. Any other failure is retried in the background.
 */
async function load(pool) {
    let complete = true;
    for (const [table, key, target] of [['user_accounts', 'id', byUser], ['devices', 'device_id', byDevice]]) {
        try {
            const result = await pool.query(
                `SELECT ${key} AS key, sessions_valid_after FROM ${table} WHERE sessions_valid_after IS NOT NULL`
            );
            for (const row of result.rows) {
                const seconds = toSeconds(row.sessions_valid_after);
                if (seconds > (target.get(String(row.key)) || 0)) target.set(String(row.key), seconds);
            }
        } catch (err) {
            if (MISSING_COLUMN_OR_TABLE.has(err.code)) continue;
            complete = false;
            console.error(`[Auth] Could not load session cutoffs from ${table}:`, err.message);
        }
    }
    if (!complete) {
        const timer = setTimeout(() => { load(pool).catch(() => {}); }, RETRY_MS);
        if (timer.unref) timer.unref();
    }
    return complete;
}

module.exports = { verifySession, issuedAt, set, load, MARGIN_MS };
