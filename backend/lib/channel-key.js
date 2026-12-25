'use strict';

// After a key change the previous key can still send messages this long, and nothing
// else: it cannot bind, or register a callback, so it never leads to anything that
// outlives it.
const PREVIOUS_KEY_MS = 30 * 60 * 1000;

/** When the previous key of this account stops working (ms), or null when none works. */
function previousKeyUntil(account, now = Date.now()) {
    const until = Number(account.previous_key_expires_at) || 0;
    return until > now ? until : null;
}

module.exports = { PREVIOUS_KEY_MS, previousKeyUntil };
