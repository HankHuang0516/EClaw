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

/**
 * What a bot has to do after a key change before the server can reach it again:
 * 'channel_key_changed' (it needs the new key), 'channel_restart_needed' (it sends
 * with the new key, but its callback is from the earlier one) or null.
 */
function stepAfterKeyChange(account) {
    if (!callbackUsesCurrentKey(account)) return account.key_used_at ? 'channel_restart_needed' : 'channel_key_changed';
    const stopped = !account.callback_url && !account.key_used_at && account.bot_secrets_to_renew?.length > 0;
    return stopped ? 'channel_key_changed' : null;
}

/** The bots bound through this account, as [entityId, entity]. */
function botsOf(account, entities) {
    return Object.entries(entities || {}).filter(([, entity]) => entity?.isBound && entity.channelAccountId === account.id);
}

/** Ids of the bots that still use a secret from before the last key change. */
function botsWaiting(account, entities) {
    const earlier = account.bot_secrets_to_renew || [];
    return botsOf(account, entities).filter(([, entity]) => earlier.includes(sha256(entity.botSecret))).map(([id]) => Number(id));
}

// What withLiveCallback needs from a row.
const CALLBACK_COLUMNS = 'channel_api_key, callback_url, callback_key_sha256, previous_key_sha256, previous_key_expires_at';

/** The account as the rest of the server sees it: a callback stops together with the key that registered it. */
function withLiveCallback(account) {
    if (!account || callbackUsesCurrentKey(account)
        || (previousKeyUntil(account) && account.callback_key_sha256 === account.previous_key_sha256)) return account;
    return { ...account, callback_url: null, callback_token: null, callback_username: null, callback_password: null };
}

module.exports = { PREVIOUS_KEY_MS, sha256, previousKeyUntil, callbackUsesCurrentKey, stepAfterKeyChange, botsOf, botsWaiting, CALLBACK_COLUMNS, withLiveCallback };
