'use strict';
// 看板 #121: hub passcode login for the hub page + management API.
// Session cookie is HMAC-signed (key derived from the same server secret as passcodes), HttpOnly/Secure/SameSite=Strict,
// short-lived, fresh jti per login (no fixation), logout revokes the jti in memory until expiry.
// Audit rows record time/identity/action/result/source-hash only — never a passcode, key or token.
const crypto = require('crypto');
const { visitorOf, visitorTimes } = require('./lib/visitor-address');
const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');

const COOKIE = 'aihankapps_hub_passcode_session';
const TTL_MS = 8 * 3600000;
const FAIL_MAX = 10, FAIL_WINDOW_MS = 15 * 60000;
const SCHEMA = [`CREATE TABLE IF NOT EXISTS aihankapps_hub_audit_log (
    id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT NOW(), identity TEXT,
    action TEXT NOT NULL, result TEXT NOT NULL, source_hash TEXT)`,
'CREATE INDEX IF NOT EXISTS idx_aihankapps_hub_audit_at ON aihankapps_hub_audit_log (at DESC)'];
const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
    if (!preparations.has(pool)) {
        const p = (async () => { for (const sql of SCHEMA) await pool.query(sql); })()
            .catch(e => { preparations.delete(pool); throw e; });
        preparations.set(pool, p);
    }
    return preparations.get(pool);
}
const sourceHash = req => crypto.createHash('sha256')
    .update(String((req && (req.ip || (req.socket && req.socket.remoteAddress))) || 'unknown')).digest('hex').slice(0, 32);
async function audit(pool, req, identity, action, result) {
    try {
        await prepare(pool);
        await pool.query('INSERT INTO aihankapps_hub_audit_log (identity, action, result, source_hash) VALUES ($1,$2,$3,$4)',
            [identity || null, action, result, sourceHash(req)]);
    } catch (_) { /* audit storage down must not leak or block auth decisions; no secrets are logged */ }
}
function signingKey(secret) {
    if (typeof secret !== 'string' || secret.trim().length < 32) return null;
    return Buffer.from(crypto.hkdfSync('sha256', secret, 'aihankapps-hub', 'passcode-session/v1', 32));
}
const b64 = buf => Buffer.from(buf).toString('base64url');
function issueSession(secret, id, now = Date.now) {
    const key = signingKey(secret); if (!key) return null;
    const payload = { id, exp: now() + TTL_MS, jti: crypto.randomBytes(16).toString('base64url') };
    const body = b64(JSON.stringify(payload));
    const sig = crypto.createHmac('sha256', key).update(body).digest('base64url');
    return { value: body + '.' + sig, payload };
}
function parseCookies(req) {
    const out = {};
    for (const part of String((req.get && req.get('cookie')) || '').split(';')) {
        const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    return out;
}
// Paths a passcode session must never use, even though the page/API otherwise open (看板 #121 boundary).
const FORBIDDEN = [
    /^\/mailbox\/enroll-codes\/?$/,          // issue/revoke passcodes
    /^\/seat(\/|$)/,                          // seat + master switch (/seat/switch)
    /^\/passcode\/(permissions|role|identity)(\/|$)/, // change own permissions (no such route; stay closed)
];
// Writes that are Hank's own answers or reach outside the hub stay with the administrator session (Mac review of 看板 #121):
// alert confirmations and countermeasures (/acks) are shown and read by the tools as Hank's word; mutes hide alerts from him;
// 拾光 (Timehut) review comments are his batch review; stray-map photo/appeal/report decisions change the public map.
// Reading them stays open.
const HANK_ONLY_WRITES = [
    /^\/acks(\/|$)/,
    /^\/mutes(\/|$)/,
    /^\/qa\/timehut(\/|$)/,
    /^\/stray-map\/review(\/|$)/,
];
const READ_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const isForbiddenForPasscode = (path, method = 'GET') => FORBIDDEN.some(re => re.test(path || ''))
    || (!READ_METHODS.includes(String(method).toUpperCase()) && HANK_ONLY_WRITES.some(re => re.test(path || '')));

function create({ getPool, secret, now = Date.now, version, disabled } = {}) {
    const revoked = new Map(); // jti -> exp
    const failures = visitorTimes(FAIL_WINDOW_MS, now); // visitor -> [times]
    function sessionOf(req) {
        const key = signingKey(secret); if (!key) return null;
        const raw = parseCookies(req)[COOKIE]; if (!raw) return null;
        const [body, sig] = raw.split('.'); if (!body || !sig) return null;
        const expect = crypto.createHmac('sha256', key).update(body).digest();
        let given; try { given = Buffer.from(sig, 'base64url'); } catch (_) { return null; }
        if (given.length !== expect.length || !crypto.timingSafeEqual(given, expect)) return null;
        let payload; try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (_) { return null; }
        if (!payload || !mailbox.IDENTITIES.includes(payload.id)) return null;
        if ((disabled || mailbox.disabledOf()).has(payload.id)) return null;
        if (!Number.isFinite(payload.exp) || payload.exp <= now()) return { expired: true, id: payload.id };
        if (revoked.has(payload.jti)) return null;
        return payload;
    }
    const identityOf = req => { const s = sessionOf(req); return s && !s.expired ? s.id : null; };
    const cookieHeader = (value, maxAgeSec) =>
        `${COOKIE}=${value}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Strict`;
    const sameOrigin = req => {
        const origin = req.get('origin');
        return !origin || ['https://eclawbot.com', 'https://www.eclawbot.com'].includes(origin)
            || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    };
    function mount(router) {
        const json = express.json({ limit: '4kb' });
        router.post('/passcode/login', json, async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            const key = visitorOf(req), at = now();
            const recent = (failures.get(key) || []).filter(t => at - t < FAIL_WINDOW_MS);
            if (recent.length >= FAIL_MAX) {
                await audit(getPool(), req, null, 'passcode_login', 'rate_limited');
                return res.set('Retry-After', '900').status(429).json({ success: false, error: 'Too many attempts' });
            }
            const given = req.body && (req.body.passcode || req.body.code);
            const id = typeof given === 'string' ? mailbox.identify(secret, given.trim(), { version, disabled }) : null;
            if (!id) {
                recent.push(at); failures.set(key, recent);
                await audit(getPool(), req, null, 'passcode_login', 'failure');
                return res.status(401).json({ success: false, error: 'Invalid passcode' }); // same for wrong/revoked/unknown
            }
            failures.delete(key);
            const issued = issueSession(secret, id, now);
            if (!issued) return res.status(503).json({ success: false, error: 'Passcode login unavailable' });
            await audit(getPool(), req, id, 'passcode_login', 'success');
            res.set('Set-Cookie', cookieHeader(issued.value, Math.floor(TTL_MS / 1000)));
            return res.json({ success: true, identity: id, expiresAt: issued.payload.exp });
        });
        router.post('/passcode/logout', async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            const s = sessionOf(req);
            if (s && s.jti) { revoked.set(s.jti, s.exp); }
            for (const [jti, exp] of revoked) if (exp <= now()) revoked.delete(jti);
            await audit(getPool(), req, s ? s.id : null, 'passcode_logout', s ? 'success' : 'no_session');
            res.set('Set-Cookie', cookieHeader('', 0));
            return res.json({ success: true });
        });
        router.get('/passcode/me', async (req, res) => {
            const s = sessionOf(req);
            if (s && s.expired) await audit(getPool(), req, s.id, 'passcode_session', 'expired');
            const id = identityOf(req);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated' });
            return res.json({ success: true, identity: id, expiresAt: s.exp });
        });
        // Audit read: passcode session or Bearer passcode; rows contain no secrets by construction.
        router.get('/passcode/audit', async (req, res) => {
            const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.get('authorization') || '').trim());
            const id = identityOf(req) || (bearer && mailbox.identify(secret, bearer[1], { version, disabled }));
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated' });
            try {
                await prepare(getPool());
                const rows = (await getPool().query(
                    'SELECT at, identity, action, result FROM aihankapps_hub_audit_log ORDER BY id DESC LIMIT 100')).rows;
                return res.json({ success: true, identity: id, audit: rows.map(r => ({
                    at: r.at instanceof Date ? r.at.getTime() : Date.parse(r.at),
                    identity: r.identity, action: r.action, result: r.result })) });
            } catch (_) { return res.status(503).json({ success: false, error: 'Audit unavailable' }); }
        });
    }
    return { mount, identityOf, sessionOf, audit: (req, id, action, result) => audit(getPool(), req, id, action, result) };
}
module.exports = { create, issueSession, isForbiddenForPasscode, COOKIE, TTL_MS, FAIL_MAX, SCHEMA, prepare, audit };
