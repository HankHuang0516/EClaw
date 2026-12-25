'use strict';

const safeEqual = require('./safe-equal');
const { isSystemIdentity } = require('./system-accounts');

// `devices` holds only the devices that are currently loaded. An account, or
// content someone made on the device, can outlive that entry, so a device id
// that is not loaded is not necessarily free.
const CONTENT_TABLES = [
    'device_vars', 'channel_accounts', 'oauth_tokens',
    'chat_messages', 'chat_uploads', 'bot_files', 'r2_files', 'note_pages',
    'kanban_cards', 'mission_items', 'mission_notes', 'mindmap_nodes',
    'scheduled_messages', 'companions', 'feedback',
];
// Every device gets a mission_dashboard row, so only a filled one counts.
const DASHBOARD_LISTS = ['todo_list', 'mission_list', 'done_list', 'notes', 'rules'];

const ownerSql = (tables) => `
    SELECT (SELECT device_secret FROM user_accounts WHERE device_id = $1) AS account_secret,
           EXISTS (SELECT 1 FROM user_accounts WHERE device_id = $1) AS has_account,
           (${tables.map(t => `EXISTS (SELECT 1 FROM ${t} WHERE device_id = $1${t === 'mission_dashboard'
        ? ` AND (${DASHBOARD_LISTS.map(c => `jsonb_path_exists(${c}, '$[*]')`).join(' OR ')})` : ''})`)
        .concat('FALSE').join('\n            OR ')}) AS has_data`;
const OWNER_SQL = ownerSql([...CONTENT_TABLES, 'mission_dashboard']);

async function queryOwner(pool, deviceId) {
    try {
        return await pool.query(OWNER_SQL, [deviceId]);
    } catch (err) {
        if (err.code !== '42P01') throw err;
        // A table that is not there (yet, on a first start) holds no content: leave it out.
        console.warn('[DeviceClaim] Content table missing, looking at the others:', err.message);
        const present = await pool.query(
            'SELECT name FROM unnest($1::text[]) AS name WHERE to_regclass(name) IS NOT NULL',
            [[...CONTENT_TABLES, 'mission_dashboard']]
        );
        return pool.query(ownerSql(present.rows.map(r => r.name)), [deviceId]);
    }
}

/**
 * @param {object} deps
 * @param {object} deps.devices             loaded devices by id
 * @param {Function} deps.getOrCreateDevice (deviceId, deviceSecret, opts) => device, no checks of its own
 * @param {Function} deps.getPool           () => pg pool, or null when the server runs without a database
 */
module.exports = function createDeviceClaims({ devices, getOrCreateDevice, getPool }) {
    async function findOwner(deviceId) {
        const pool = getPool();
        if (!pool) return null;
        const row = (await queryOwner(pool, deviceId)).rows[0];
        return row.has_account || row.has_data ? row : null;
    }

    /**
     * Device for a caller that sent `deviceId` + `deviceSecret`, created when the id is free.
     * Returns { device }, or { status } when the caller may not use that id.
     * `accepts` compares the secret of a loaded device (default: the current secret only).
     */
    async function claimDevice(deviceId, deviceSecret, { accepts = safeEqual, ...opts } = {}) {
        if (typeof deviceId !== 'string' || typeof deviceSecret !== 'string' || !deviceId || !deviceSecret
            || isSystemIdentity(deviceId)) {
            return { status: 403 };
        }
        if (!devices[deviceId]) {
            let owner;
            try {
                owner = await findOwner(deviceId);
            } catch (err) {
                console.error('[DeviceClaim] Owner lookup failed:', err.message);
                return { status: 503 };
            }
            // The app that belongs to the account still holds the account's secret.
            // Everyone else signs in, which loads the device again.
            if (owner && !safeEqual(owner.account_secret, deviceSecret)) return { status: 403 };
        }
        // Loaded before, or by another request during the lookup.
        if (devices[deviceId] && !accepts(devices[deviceId].deviceSecret, deviceSecret)) return { status: 403 };
        return { device: getOrCreateDevice(deviceId, deviceSecret, opts) };
    }

    /**
     * Load a device for a caller that holds its account's secret. Never creates a new one.
     * Returns true when it is loaded, false when not, null when the lookup failed.
     */
    async function loadOwned(deviceId, deviceSecret) {
        try {
            const owner = isSystemIdentity(deviceId) ? null : await findOwner(deviceId);
            if (!owner || !safeEqual(owner.account_secret, deviceSecret)) return false;
            getOrCreateDevice(deviceId, deviceSecret);
            return true;
        } catch (err) {
            console.error('[DeviceClaim] Owner lookup failed:', err.message);
            return null;
        }
    }

    /** Load a device the server itself needs, with the secret its account holds. */
    async function restoreDevice(deviceId) {
        if (!devices[deviceId]) {
            const owner = await findOwner(deviceId);
            getOrCreateDevice(deviceId, owner ? owner.account_secret : null);
        }
        return devices[deviceId];
    }

    /** For cleanup: a device someone still owns is kept, also when the lookup fails. */
    async function isOwned(deviceId) {
        try {
            return !!(await findOwner(deviceId));
        } catch (err) {
            console.error('[DeviceClaim] Owner lookup failed:', err.message);
            return true;
        }
    }

    return { claimDevice, loadOwned, restoreDevice, isOwned };
};
