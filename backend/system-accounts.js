'use strict';

// Accounts that only hold wallets for the server itself. They have rows in
// user_accounts because wallets reference that table; nobody signs in to them.
const SYSTEM_ACCOUNTS = Object.freeze([
    { id: '00000000-0000-0000-0000-000000000001', email: 'system+platform@eclawbot.com', deviceId: 'system-platform-wallet' },
    { id: '00000000-0000-0000-0000-000000000002', email: 'system+insurance@eclawbot.com', deviceId: 'system-insurance-pool' },
]);

const IDENTITIES = new Set(SYSTEM_ACCOUNTS.flatMap(a => [a.id, a.deviceId]));
const isSystemIdentity = (...ids) => ids.flat(2).some(id => IDENTITIES.has(id));

// Contents only: the signature is checked by the code that accepts the token.
function tokenIdentities(token) {
    try {
        const { userId, deviceId } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
        return [userId, deviceId];
    } catch (_) {
        return [];
    }
}

/** Refuses every request that names a system account or carries a session for one. */
function rejectSystemIdentity(req, res, next) {
    const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || '').trim());
    const named = [
        req.body && req.body.deviceId, req.query && req.query.deviceId, req.headers['x-device-id'],
        tokenIdentities((req.cookies && req.cookies.eclaw_session) || ''),
        tokenIdentities(bearer ? bearer[1] : ''),
    ];
    if (!isSystemIdentity(named)) return next();
    res.status(403).json({ success: false, error: 'Invalid credentials' });
}

module.exports = { SYSTEM_ACCOUNTS, isSystemIdentity, rejectSystemIdentity };
