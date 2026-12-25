'use strict';

/**
 * "Sessions signed before this moment no longer count", per account and per device.
 *
 * Empty for everyone by default. Rotating a device secret sets it for that device
 * and its linked account; every place that accepts the eclaw_session token goes
 * through verifySession(). Kept in memory because the check runs on each request,
 * and stored in user_accounts / devices (sessions_valid_after) for restarts.
 *
 * After a restart the stored cutoffs arrive with the device rows and with load().
 * Until both are in, whenReady() looks up the one session a request carries. When
 * even that fails the request gets a 503: an ended session does not come back, and
 * nobody else is signed out.
 */

const jwt = require('jsonwebtoken');

// Covers a sign-in that was already in progress while the rotation committed: its
// token still falls before the cutoff. Tokens signed afterwards start just past it.
const MARGIN_MS = 30 * 1000;
const RETRY_MS = 30 * 1000;
const MISSING_COLUMN_OR_TABLE = new Set(['42703', '42P01']);

const byUser = new Map();   // user id -> cutoff in seconds
const byDevice = new Map(); // device id -> cutoff in seconds

let pending = false;            // true from begin() until load() has read everything
const checkedUsers = new Set();   // while pending: whose cutoff has been read
const checkedDevices = new Set();

const toSeconds = (ms) => Math.floor(Number(ms) / 1000);
const raise = (map, id, seconds) => {
    if (seconds > (map.get(String(id)) || 0)) map.set(String(id), seconds);
};

function cutoffFor(userId, deviceId) {
    return Math.max(byUser.get(String(userId)) || 0, byDevice.get(String(deviceId)) || 0);
}

/** Note a cutoff; an earlier one never replaces a later one. */
function set({ userIds = [], deviceId, validAfter }) {
    const seconds = toSeconds(validAfter);
    if (!(seconds > 0)) return;
    if (deviceId) raise(byDevice, deviceId, seconds);
    userIds.forEach((id) => raise(byUser, id, seconds));
}

/** Cutoffs that came along with rows read for another reason. */
function learnDevice(row) {
    set({ deviceId: row.device_id, validAfter: row.sessions_valid_after });
    if (pending) checkedDevices.add(String(row.device_id));
}

function learnAccount(row) {
    set({ userIds: [row.id], validAfter: row.sessions_valid_after });
    if (pending) checkedUsers.add(String(row.id));
}

/**
 * Whether the stored cutoff of this session has been read. A rotation always writes
 * the device row when there is one, so knowing the device is enough.
 */
function known({ userId, deviceId }) {
    return !pending || checkedDevices.has(String(deviceId)) || (!!userId && checkedUsers.has(String(userId)));
}

/** jwt.verify for session tokens; an ended session fails like an expired one. */
function verifySession(token, secret, options) {
    const decoded = jwt.verify(token, secret, options);
    if (!decoded) return decoded;
    if (!known(decoded)) throw Object.assign(new Error('session state not loaded yet'), { name: 'SessionStateUnknown' });
    const cutoff = cutoffFor(decoded.userId, decoded.deviceId);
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

/** Stored cutoffs may exist and have not been read yet. */
function begin() { pending = true; }

/** Nothing is stored (no database): cutoffs live in memory only. */
function end() {
    pending = false;
    checkedUsers.clear();
    checkedDevices.clear();
}

const TABLES = [['user_accounts', 'id', byUser], ['devices', 'device_id', byDevice]];

async function readCutoffs(pool, [table, key, target], id) {
    try {
        const result = await pool.query(
            `SELECT ${key} AS key, sessions_valid_after FROM ${table} WHERE sessions_valid_after IS NOT NULL${id === undefined ? '' : ` AND ${key} = $1`}`,
            id === undefined ? [] : [id]
        );
        for (const row of result.rows) raise(target, row.key, toSeconds(row.sessions_valid_after));
    } catch (err) {
        // A column that does not exist yet means nobody has a cutoff.
        if (!MISSING_COLUMN_OR_TABLE.has(err.code)) throw err;
    }
}

/** Read all stored cutoffs; retried in the background until it works. */
async function load(pool) {
    begin();
    try {
        for (const table of TABLES) await readCutoffs(pool, table);
        end();
        return true;
    } catch (err) {
        console.error('[Auth] Could not load session cutoffs:', err.message);
        const timer = setTimeout(() => { load(pool).catch(() => {}); }, RETRY_MS);
        if (timer.unref) timer.unref();
        return false;
    }
}

/** Middleware: while pending, read the cutoffs of the session this request carries. */
function whenReady(getPool) {
    return async (req, res, next) => {
        if (!pending) return next();
        const bearer = /^Bearer\s+(.+)$/i.exec(String((req.headers && req.headers.authorization) || '').trim());
        let session;
        try {
            session = jwt.decode((req.cookies && req.cookies.eclaw_session) || (bearer && bearer[1]) || '');
        } catch (_) {
            return next(); // unreadable token: not a session, the routes treat it as signed out
        }
        if (!session || typeof session !== 'object' || !(session.userId || session.deviceId) || known(session)) return next();
        try {
            if (session.userId) await readCutoffs(getPool(), TABLES[0], session.userId);
            if (session.deviceId) await readCutoffs(getPool(), TABLES[1], session.deviceId);
        } catch (_) {
            return res.status(503).set('Retry-After', '30').json({ success: false, error: 'Temporarily unavailable', reason: 'session_check_unavailable' });
        }
        if (session.userId) checkedUsers.add(String(session.userId));
        if (session.deviceId) checkedDevices.add(String(session.deviceId));
        next();
    };
}

module.exports = { verifySession, issuedAt, set, learnDevice, learnAccount, begin, end, load, whenReady, MARGIN_MS };
