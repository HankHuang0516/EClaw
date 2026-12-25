'use strict';
// How many /api requests a caller may make in a minute. One address can stand for a whole home or office, so a caller
// that proves who it is (device secret, signed-in session, an agent's hub passcode) is counted on its own there, and
// only everybody else shares the address. A device id without its secret proves nothing and changes nothing.
const net = require('net');
const rateLimit = require('express-rate-limit');
const safeEqual = require('../safe-equal');
const { extractCreds } = require('../extract-creds');
const { REFUSED, known, langOf, say } = require('../ai-support-say');

const PER_MINUTE = 100, PER_ADDRESS = 3000;
const ASSISTANT = /^\/ai-support\/chat(?:\/|$)/;
// Counted apart from everything else the same caller does: a person asking, and the agent fetching and answering questions.
const APART = [['chat|', ASSISTANT], ['answers|', /^\/ai-helper\/muse\//]];

/**
 * The visitor's address. Railway hands it on as X-Forwarded-For: visitor, edge, and replaces whatever the client wrote
 * there. req.ip is the last of the two, an edge that many visitors share. Anything further left is never read, and the
 * CDN's own headers are not either: a client that comes in beside the CDN can write those itself.
 */
function visitorOf(req) {
    const steps = String(req.headers['x-forwarded-for'] || '').split(',').map(step => step.trim());
    const visitor = steps[steps.length - 2];
    return rateLimit.ipKeyGenerator(net.isIP(visitor || '') ? visitor : req.ip);
}

/**
 * @param devices    () → the devices of this server
 * @param sessionOf  (req) → the signed-in user, or nothing
 * @param agentOf    (req) → the hub agent whose passcode this is, or nothing
 * @param skip       (req) → true for a request that is not counted
 */
module.exports = function createAllowance({ devices, sessionOf, agentOf = () => null, skip }) {
    function callerOf(req) {
        const { deviceId, deviceSecret } = extractCreds(req);
        if (typeof deviceId === 'string' && typeof deviceSecret === 'string' && Object.hasOwn(devices(), deviceId) &&
            safeEqual(devices()[deviceId].deviceSecret, deviceSecret)) return 'device:' + deviceId;
        const user = sessionOf(req);
        if (user?.deviceId) return 'device:' + user.deviceId;
        if (user?.userId) return 'user:' + user.userId;
        const agent = agentOf(req);
        return agent ? 'agent:' + agent : null;
    }
    const keep = new WeakMap(); // looked up once per request
    const caller = req => {
        if (!keep.has(req)) {
            keep.set(req, null);
            // Who it is only decides which count is used; it must never be what fails a request.
            try { keep.set(req, callerOf(req)); } catch (error) { console.error('[Allowance]', error.message); }
        }
        return keep.get(req);
    };

    function handler(req, res) {
        const left = Math.max(1000, (req.rateLimit?.resetTime?.getTime() || Date.now() + 60_000) - Date.now());
        // The installed apps have no other way to show this sentence; see ai-support-say.js.
        const asking = req.method === 'POST' && ASSISTANT.test(req.path);
        const message = say(asking ? langOf(req) : known(req.headers['accept-language']) || 'en', 'fast', left);
        res.set('Retry-After', String(Math.ceil(left / 1000)));
        res.status(asking ? REFUSED : 429).json({ success: false, error: asking ? 'rate_limited' : message, message, retry_after_ms: left });
    }
    const each = rateLimit({
        windowMs: 60_000, limit: PER_MINUTE, standardHeaders: true, legacyHeaders: false, skip, handler,
        keyGenerator: req => {
            const apart = APART.find(([, path]) => path.test(req.path))?.[0] || '';
            return (caller(req) ? `${caller(req)}|${apart}` : '') + visitorOf(req);
        },
    });
    // Many proven callers from one place still have an end.
    const together = rateLimit({
        windowMs: 60_000, limit: PER_ADDRESS, standardHeaders: false, legacyHeaders: false, handler,
        skip: req => skip(req) || !caller(req), keyGenerator: visitorOf,
    });
    return [each, together];
};
Object.assign(module.exports, { PER_MINUTE, PER_ADDRESS, visitorOf });
