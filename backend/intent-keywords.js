/**
 * Keywords that make the server add API instructions to a message for a bot.
 * They live in the owner's Mission Control note "⚙️ api-intent-keywords":
 *   { category: { keywords: [...], intent: "name" }, ... }
 *
 * Remembered per device for five minutes, "has none" included, so that not every
 * message costs a query.
 */
'use strict';

const TTL_MS = 5 * 60 * 1000;
const MAX_DEVICES = 500;

function keywordsFrom(notes) {
    const note = Array.isArray(notes) ? notes.find(n => n.title && n.title.includes('api-intent-keywords')) : null;
    if (!note) return null;
    try {
        return JSON.parse(note.content);
    } catch (_) {
        return null; // the owner's own typo: only this device goes without
    }
}

function createIntentKeywordLoader({ getPool, now = Date.now }) {
    const byDevice = new Map(); // deviceId -> { keywords, at }, oldest first

    return async function loadIntentKeywords(deviceId) {
        const known = byDevice.get(deviceId);
        if (known && now() - known.at < TTL_MS) return known.keywords;

        const pool = getPool();
        if (!pool) return null;
        let row;
        try {
            row = (await pool.query('SELECT notes FROM mission_dashboard WHERE device_id = $1', [deviceId])).rows[0];
        } catch (_) {
            return null; // not remembered: the next message asks again
        }

        const keywords = keywordsFrom(row && row.notes);
        byDevice.delete(deviceId);
        byDevice.set(deviceId, { keywords, at: now() });
        if (byDevice.size > MAX_DEVICES) byDevice.delete(byDevice.keys().next().value);
        return keywords;
    };
}

module.exports = { createIntentKeywordLoader, MAX_DEVICES, TTL_MS };
