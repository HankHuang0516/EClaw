'use strict';

/**
 * Device secret rotation: one transaction for every table that stores the
 * secret and for ending earlier sessions of that device and account, plus an
 * optional, time-limited grace period for the previous secret.
 *
 * Grace is off unless the operator lists the device in
 * DEVICE_SECRET_GRACE_DEVICES (comma separated device ids). While it lasts
 * (DEVICE_SECRET_GRACE_MINUTES, default 30, at most 120) the previous secret can
 * still read and send chat messages (safeEqual.orPrevious) and nothing else, so it
 * never leads to the new secret or to a longer-lived credential.
 *
 * Only SHA-256 digests are stored. Rotating again, with grace or without,
 * ends the earlier grace period at once; so does a restart after the device was
 * taken off the list.
 */

const crypto = require('crypto');
const sessionCutoff = require('./session-cutoff');

const MINUTE_MS = 60 * 1000;
const DEFAULT_GRACE_MINUTES = 30;
const MAX_GRACE_MINUTES = 120;

// sha256(current secret) -> { deviceId, previousHash, expiresAt }
const graceByCurrentHash = new Map();

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

function forgetGrace(deviceId) {
    for (const [key, entry] of graceByCurrentHash) {
        if (entry.deviceId === deviceId) graceByCurrentHash.delete(key);
    }
}

/**
 * When `provided` is the still-valid previous secret of the device whose secret is
 * `current`: the moment it stops working. Otherwise null.
 */
function graceEnd(current, provided, now = Date.now()) {
    if (graceByCurrentHash.size === 0 || !current || !provided) return null;
    const key = sha256(current);
    const entry = graceByCurrentHash.get(key);
    if (!entry) return null;
    if (now >= entry.expiresAt) {
        graceByCurrentHash.delete(key);
        return null;
    }
    const matches = crypto.timingSafeEqual(Buffer.from(entry.previousHash), Buffer.from(sha256(provided)));
    return matches ? entry.expiresAt : null;
}

const inGrace = (current, provided, now) => graceEnd(current, provided, now) !== null;

const graceDevices = (env) => String(env.DEVICE_SECRET_GRACE_DEVICES || '').split(',').map((id) => id.trim()).filter(Boolean);

/** End of the grace period for this device, or null when it gets none. */
function graceUntilFor(deviceId, now = Date.now(), env = process.env) {
    if (!graceDevices(env).includes(deviceId)) return null;
    const minutes = Number(env.DEVICE_SECRET_GRACE_MINUTES);
    const wanted = Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_GRACE_MINUTES;
    return now + Math.min(wanted, MAX_GRACE_MINUTES) * MINUTE_MS;
}

/**
 * Store the new secret everywhere, or nowhere. The caller has already checked
 * the current secret; the in-memory device must be updated only after this
 * resolves.
 */
async function rotate(pool, { deviceId, currentSecret, newSecret, rotatedAt, graceUntil = null }) {
    const client = await pool.connect();
    const validAfter = rotatedAt + sessionCutoff.MARGIN_MS;
    let deviceRows;
    let userIds;
    try {
        await client.query('BEGIN');
        // Keeps the whole transaction inside the cutoff margin.
        await client.query("SET LOCAL statement_timeout = '5s'");
        const updated = await client.query(
            'UPDATE devices SET device_secret = $1, updated_at = $2, sessions_valid_after = $3 WHERE device_id = $4',
            [newSecret, rotatedAt, validAfter, deviceId]
        );
        deviceRows = updated.rowCount;
        const accounts = await client.query(
            'UPDATE user_accounts SET device_secret = $1, sessions_valid_after = $2 WHERE device_id = $3 RETURNING id',
            [newSecret, validAfter, deviceId]
        );
        userIds = accounts.rows.map((row) => row.id);
        if (graceUntil) {
            await client.query(
                `INSERT INTO device_secret_grace (device_id, current_sha256, previous_sha256, expires_at)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (device_id)
                 DO UPDATE SET current_sha256 = $2, previous_sha256 = $3, expires_at = $4`,
                [deviceId, sha256(newSecret), sha256(currentSecret), graceUntil]
            );
        } else {
            await client.query('DELETE FROM device_secret_grace WHERE device_id = $1', [deviceId]);
        }
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
    sessionCutoff.set({ userIds, deviceId, validAfter });
    forgetGrace(deviceId);
    if (graceUntil) {
        graceByCurrentHash.set(sha256(newSecret), {
            deviceId, previousHash: sha256(currentSecret), expiresAt: graceUntil,
        });
    }
    return { deviceRows };
}

async function prepareSchema(client) {
    await client.query('ALTER TABLE devices ADD COLUMN IF NOT EXISTS sessions_valid_after BIGINT');
    await client.query(`
        CREATE TABLE IF NOT EXISTS device_secret_grace (
            device_id TEXT PRIMARY KEY,
            current_sha256 TEXT NOT NULL,
            previous_sha256 TEXT NOT NULL,
            expires_at BIGINT NOT NULL
        )
    `);
}

/**
 * Accounts linked to a device whose secret changed before both tables were updated
 * together: copy the current secret from devices and end their earlier sign-ins,
 * which could otherwise read it. Runs at every start and changes nothing once the
 * tables agree. Logs counts only.
 */
async function alignAccounts(pool, now = Date.now()) {
    await pool.query('ALTER TABLE user_accounts ADD COLUMN IF NOT EXISTS sessions_valid_after BIGINT');
    const differs = `u.device_id = d.device_id AND d.device_secret IS NOT NULL AND d.device_secret <> ''
        AND u.device_secret IS DISTINCT FROM d.device_secret`;
    const found = await pool.query(`SELECT COUNT(*) AS count FROM user_accounts u JOIN devices d ON ${differs}`);
    const count = Number(found.rows[0] && found.rows[0].count) || 0;
    console.log(`[rotate-secret] Accounts out of step with their device: ${count}`);
    if (!count) return 0;
    const updated = await pool.query(
        `WITH changed AS (
             UPDATE user_accounts u SET device_secret = d.device_secret, sessions_valid_after = $1
             FROM devices d WHERE ${differs} RETURNING u.device_id
         )
         UPDATE devices SET sessions_valid_after = $1 WHERE device_id IN (SELECT device_id FROM changed)`,
        [now]
    );
    console.log(`[rotate-secret] Devices with accounts brought in step: ${updated.rowCount}`);
    return updated.rowCount;
}

/**
 * Restore running grace periods after a restart, for devices that are still listed.
 * Without them the previous secret is simply refused.
 */
async function loadGrace(pool, now = Date.now(), env = process.env) {
    const listed = graceDevices(env);
    graceByCurrentHash.clear();
    await pool.query('DELETE FROM device_secret_grace WHERE expires_at <= $1 OR NOT (device_id = ANY($2))', [now, listed]);
    if (!listed.length) return 0;
    const result = await pool.query(
        'SELECT device_id, current_sha256, previous_sha256, expires_at FROM device_secret_grace WHERE expires_at > $1',
        [now]
    );
    for (const row of result.rows) {
        const expiresAt = Number(row.expires_at);
        if (!(expiresAt > now) || !listed.includes(row.device_id)) continue;
        graceByCurrentHash.set(row.current_sha256, {
            deviceId: row.device_id, previousHash: row.previous_sha256, expiresAt,
        });
    }
    return graceByCurrentHash.size;
}

module.exports = { inGrace, graceEnd, graceUntilFor, rotate, prepareSchema, alignAccounts, loadGrace };
