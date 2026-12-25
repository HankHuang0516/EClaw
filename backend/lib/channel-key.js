'use strict';

const crypto = require('crypto');

// After a key change the previous key can still send messages this long, and nothing
// else: it cannot bind, or register a callback, so it never leads to anything that
// outlives it.
const PREVIOUS_KEY_MS = 30 * 60 * 1000;

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

/** When the previous key of this account stops working (ms), or null when none works. */
function previousKeyUntil(account, now = Date.now()) {
    const until = Number(account.previous_key_expires_at) || 0;
    return until > now ? until : null;
}

/**
 * Whether the callback was registered with the key the account has now. The new
 * key and new bot secrets are only ever sent there. Empty on rows whose key has
 * not changed since the column was added.
 */
function callbackUsesCurrentKey(account) {
    return !account.callback_key_sha256 || account.callback_key_sha256 === sha256(account.channel_api_key);
}

/** The key was changed and the bot has not connected with the new one yet. */
function waitsForNewKey(account) {
    return !callbackUsesCurrentKey(account) || (!account.callback_url && !!account.bot_secrets_pending);
}

/** The bots bound through this account, as [entityId, entity]. */
function botsOf(account, entities) {
    return Object.entries(entities || {}).filter(([, entity]) => entity?.isBound && entity.channelAccountId === account.id);
}

/** How many of them still use the secret from before the last key change. */
function botsWaiting(account, entities) {
    return account.bot_secrets_pending ? botsOf(account, entities).length : 0;
}

/** The account as the rest of the server sees it: a callback stops together with the key that registered it. */
function withLiveCallback(account) {
    if (!account || callbackUsesCurrentKey(account)
        || (previousKeyUntil(account) && account.callback_key_sha256 === account.previous_key_sha256)) return account;
    return { ...account, callback_url: null, callback_token: null, callback_username: null, callback_password: null };
}

module.exports = { PREVIOUS_KEY_MS, sha256, previousKeyUntil, callbackUsesCurrentKey, waitsForNewKey, botsOf, botsWaiting, withLiveCallback };
