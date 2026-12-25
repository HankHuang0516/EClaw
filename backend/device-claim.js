'use strict';

const safeEqual = require('./safe-equal');
const { isSystemIdentity } = require('./system-accounts');

// `devices` holds only the devices that are currently loaded. An account (or
// stored settings, channel keys, app authorizations) can outlive that entry, so
// a device id that is not loaded is not necessarily free.
const OWNER_SQL = `
    SELECT (SELECT device_secret FROM user_accounts WHERE device_id = $1) AS account_secret,
           EXISTS (SELECT 1 FROM user_accounts WHERE device_id = $1) AS has_account,
           (EXISTS (SELECT 1 FROM device_vars WHERE device_id = $1)
            OR EXISTS (SELECT 1 FROM channel_accounts WHERE device_id = $1)
            OR EXISTS (SELECT 1 FROM oauth_tokens WHERE device_id = $1)) AS has_data`;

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
        const row = (await pool.query(OWNER_SQL, [deviceId])).rows[0];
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
