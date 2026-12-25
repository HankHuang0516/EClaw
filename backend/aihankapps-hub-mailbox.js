'use strict';
// 中樞信箱 (hub mailbox, 派工 #25, 2026-12-14): dispatch, reports and handovers between the muse workers, dot, the
// commander and the work console, kept in the hub's own append-only table instead of Slack threads. First version:
// send, read your own mail, mark it read. No hub page tab, no wake-up, no passcode issuing yet.
//
// Identity is a passcode derived from this server's own secret, the one that signs the sign-ins (JWT_SECRET), the
// same way the stray-map review derives its signing key (aihankapps-hub-stray-map-review.js): no new key variable.
//   passcode(id) = HKDF-SHA256(JWT_SECRET, salt 'aihankapps-hub', info 'mailbox/<id>/v<version>'), base64url
// sent as `Authorization: Bearer <passcode>`. The version is AIHANKAPPS_HUB_MAILBOX_VERSION (default 1); bumping it
// reissues every passcode at once. AIHANKAPPS_HUB_MAILBOX_DISABLED is a comma list of ids refused even with the
// right passcode. scripts/aihankapps-hub-mailbox-pass.js prints one id's passcode inside `railway ssh`.
// Identities: muse-1…muse-50 (MUSE_MAX), dot, commander, console (工作總站), duet-ro (雲端 Duet, read-only: GET sees every
// message, cannot send, cannot mark read). The administrator session reads everything and is the only writer of
// `authorization` messages, stored verbatim from `hank`.
//
//   POST /mailbox              { to, type, re?, urgent?, body }   send (from is the passcode's id, never the body's)
//   GET  /mailbox?since=<id|ISO time>                             your mail (duet-ro and the administrator: all)
//   POST /mailbox/<id>/read                                       mark your own message read
//
// Unified issuing (派工 #28 P1, 2026-12-14): the work console issues passcodes so Hank never pastes one into a chat.
//   POST /mailbox/enroll-codes { id }   console passcode or administrator session only → one-time code, 10 minutes,
//                                       single use, only its hash is stored
//   POST /mailbox/enroll { code }       no passcode; the code redeems that id's passcode, returned this once only
// The console types the code into a muse's main chat (the code itself is not a key and expires); the muse redeems
// it and keeps the passcode in a 600-permission file in its own workspace, never in chat, commits or logs.
//
// Mounted in aihankapps-hub.js before sameOriginApi and adminOnly: the passcode is the only credential, so agents
// outside the browser can use it. Messages are append-only; read_at is the one field that ever changes.
//
// Digest mail (派工 #25 補充, Hank 2026-12-14): new messages are summarised to Hank by email, subject starting
// 【中樞信箱】, at most one mail an hour, except urgent messages go at once. Passive only: sending a message checks
// when the last digest went and whether anything is waiting, and so does reading mail — no timer, no schedule. The daily hub report
// （中樞管理回報總整理） is sent from Hank's Mac by tools/aihankapps-hub/collect.js through Mail.app, which this
// server cannot use, so the digest goes through the backend's existing mail program (Resend, RESEND_API_KEY, the
// same sender feedback-email.js uses) to the administrator account's verified email, looked up by the already
// configured ADMIN_DEVICE_IDS — no address written in code, no new key or variable. A failed digest never fails
// the message send; the watermark in aihankapps_hub_mailbox_digests only advances after a digest actually went,
// so the next message retries it and nothing is mailed twice.

const crypto = require('crypto');
const { visitorOf, visitorTimes } = require('./lib/visitor-address');
const express = require('express');
const { sensitive } = require('./aihankapps-hub-inbox');

// 12/15 muse-11 onboarding hit MAILBOX_ENROLL_ID: the muse roster grows (cpm opens new ones), so keep headroom.
const MUSE_MAX = 50;
const MUSE_IDS = Array.from({ length: MUSE_MAX }, (_, i) => 'muse-' + (i + 1));
const IDENTITIES = [...MUSE_IDS, 'dot', 'commander', 'console', 'duet-ro'];
const READ_ONLY = 'duet-ro';
const TYPES = ['dispatch', 'report', 'ack', 'done', 'stuck', 'handover', 'info', 'question', 'merge-request', 'review', 'authorization'];
// muse to muse is a handover channel, not a dispatch channel.
const MUSE_TO_MUSE = ['handover', 'ack', 'stuck', 'info', 'question'];
const BODY_MAX = 4000, RE_MAX = 200, PER_HOUR = 60, PAGE = 200;
const SECRET_MIN = 32;
const isMuse = id => /^muse-\d+$/.test(id || '');

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_messages (
        id BIGSERIAL PRIMARY KEY, from_id TEXT NOT NULL, to_id TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN (${TYPES.map(t => `'${t}'`).join(', ')})),
        re TEXT, urgent BOOLEAN NOT NULL DEFAULT FALSE, body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), read_at TIMESTAMPTZ)`,
    'CREATE INDEX IF NOT EXISTS idx_aihankapps_hub_messages_to ON aihankapps_hub_messages (to_id, id)',
    'CREATE INDEX IF NOT EXISTS idx_aihankapps_hub_messages_from ON aihankapps_hub_messages (from_id, created_at DESC)',
    // One row per digest mail actually sent: the newest message it covered, and when. Append-only, like the messages.
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_mailbox_digests (
        id BIGSERIAL PRIMARY KEY, last_message_id BIGINT NOT NULL,
        sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    // One-time enroll codes (派工 #28): only the hash is stored; used_at is set when redeemed, like read_at.
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_mailbox_enroll_codes (
        id BIGSERIAL PRIMARY KEY, identity TEXT NOT NULL, code_hash TEXT NOT NULL UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ)`,
];
const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
    if (!preparations.has(pool)) {
        const promise = (async () => { for (const sql of SCHEMA) await pool.query(sql); })().catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}

function fail(code, detail) {
    const error = new Error(code);
    error.code = code;
    error.detail = detail;
    throw error;
}
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const clean = (value, max) => (typeof value === 'string' ? value.replace(CONTROL, ' ').trim().slice(0, max) : '');
const ms = value => { const t = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value); return Number.isFinite(t) ? t : null; };

// ---- identity ---------------------------------------------------------------------------------------------------------
function versionOf(env = process.env) {
    const v = String(env.AIHANKAPPS_HUB_MAILBOX_VERSION || '1').trim();
    return /^\d{1,6}$/.test(v) ? v : '1';
}
function disabledOf(env = process.env) {
    return new Set(String(env.AIHANKAPPS_HUB_MAILBOX_DISABLED || '').split(',').map(s => s.trim()).filter(Boolean));
}
function passcode(secret, id, version = versionOf()) {
    if (typeof secret !== 'string' || secret.trim().length < SECRET_MIN || !IDENTITIES.includes(id)) return null;
    return Buffer.from(crypto.hkdfSync('sha256', secret, 'aihankapps-hub', 'mailbox/' + id + '/v' + version, 32)).toString('base64url');
}
// The id a Bearer passcode belongs to, or null. Every identity is compared, in constant time per comparison, and a
// disabled id answers like a wrong passcode.
function identify(secret, token, { version = versionOf(), disabled = disabledOf() } = {}) {
    if (typeof token !== 'string' || !token || typeof secret !== 'string' || secret.trim().length < SECRET_MIN) return null;
    const digest = value => crypto.createHash('sha256').update(value).digest();
    const given = digest(token);
    let found = null;
    for (const id of IDENTITIES) {
        if (crypto.timingSafeEqual(given, digest(passcode(secret, id, version))) && !disabled.has(id)) found = id;
    }
    return found;
}
function bearer(req) {
    const header = req.get('authorization');
    const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
    return match ? match[1] : null;
}

// ---- messages ---------------------------------------------------------------------------------------------------------
// { to, type, re?, urgent?, body } from `from` ('hank' only for the administrator's authorization). The body is kept
// verbatim (an authorization is Hank's own words); keys and phone numbers are refused by the inbox's SENSITIVE rules.
function validateMessage(from, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        fail('MAILBOX_SHAPE', { reason: 'body_must_be_object',
            actualType: Array.isArray(input) ? 'array' : typeof input,
            allowedFields: ['to', 'type', 're', 'urgent', 'body'],
            example: { to: 'muse-1', type: 'info', body: '…' } });
    }
    const extraFields = Object.keys(input).filter(k => !['to', 'type', 're', 'urgent', 'body'].includes(k));
    if (extraFields.length) {
        fail('MAILBOX_SHAPE', { reason: 'extra_fields', extraFields,
            allowedFields: ['to', 'type', 're', 'urgent', 'body'],
            example: { to: 'muse-1', type: 'info', body: '…' } });
    }
    if (![...IDENTITIES, 'hank'].includes(input.to)) fail('MAILBOX_TO');
    if (!TYPES.includes(input.type)) fail('MAILBOX_TYPE');
    if (input.type === 'dispatch' && from !== 'commander') fail('MAILBOX_TYPE_FORBIDDEN');
    if (input.type === 'authorization' && from !== 'hank') fail('MAILBOX_TYPE_FORBIDDEN');
    if (isMuse(from) && isMuse(input.to) && !MUSE_TO_MUSE.includes(input.type)) fail('MAILBOX_TYPE_FORBIDDEN');
    if (input.urgent !== undefined && typeof input.urgent !== 'boolean') fail('MAILBOX_SHAPE');
    if (input.re !== undefined && input.re !== null && typeof input.re !== 'string') fail('MAILBOX_SHAPE');
    if (typeof input.body !== 'string' || !input.body.trim()) {
        fail('MAILBOX_BODY', { field: 'body', reason: input.body == null ? 'missing_field' : 'wrong_type',
            actualType: input.body === null ? 'null' : typeof input.body, maxLength: BODY_MAX,
            example: { body: '…' } });
    }
    if (input.body.length > BODY_MAX) {
        fail('MAILBOX_BODY', { field: 'body', reason: 'text_too_long',
            length: input.body.length, maxLength: BODY_MAX });
    }
    if (sensitive(input.body)) fail('MAILBOX_SENSITIVE');
    return { from, to: input.to, type: input.type, re: clean(input.re, RE_MAX) || null, urgent: input.urgent === true, body: input.body };
}

async function sendMessage(pool, from, input, { now = Date.now, alreadyPrepared = false } = {}) {
    const m = validateMessage(from, input);
    // Task-board writes prepare on the pool and pass the already-open transaction client here.
    if (!alreadyPrepared) await prepare(pool);
    const sent = (await pool.query(`SELECT COUNT(*)::int AS n, MIN(created_at) AS oldest
        FROM aihankapps_hub_messages WHERE from_id = $1 AND created_at >= $2`,
    [from, new Date(now() - 3600000)])).rows[0];
    if (sent && sent.n >= PER_HOUR) {
        // #103: 429 carries remaining + when the oldest message leaves the hourly window.
        const oldestMs = ms(sent.oldest);
        const nextAvailableAt = oldestMs === null ? null : oldestMs + 3600000;
        fail('MAILBOX_RATE_LIMIT', { reason: 'rate_limit', scope: 'mailbox:' + from, limit: PER_HOUR,
            used: sent.n, remaining: 0, nextAvailableAt,
            retryAfterSeconds: nextAvailableAt === null ? 3600
                : Math.max(0, Math.ceil((nextAvailableAt - now()) / 1000)) });
    }
    const row = (await pool.query(`INSERT INTO aihankapps_hub_messages (from_id, to_id, type, re, urgent, body)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at`, [m.from, m.to, m.type, m.re, m.urgent, m.body])).rows[0];
    return { id: Number(row.id), from: m.from, to: m.to, type: m.type, re: m.re, urgent: m.urgent, createdAt: ms(row.created_at) };
}

// since: a message id (only newer) or an ISO time. `to` null reads everything (duet-ro, the administrator).
async function listMessages(pool, { to = null, since = null } = {}) {
    await prepare(pool);
    let sinceId = 0, sinceAt = new Date(0);
    if (since !== null && since !== undefined && since !== '') {
        if (/^\d+$/.test(String(since))) sinceId = Number(since);
        else if (Number.isFinite(Date.parse(since))) sinceAt = new Date(since);
        else fail('MAILBOX_SINCE');
    }
    const rows = (await pool.query(`SELECT id, from_id, to_id, type, re, urgent, body, created_at, read_at FROM aihankapps_hub_messages
        WHERE ($1::text IS NULL OR to_id = $1) AND id > $2 AND created_at > $3 ORDER BY id ASC LIMIT $4`,
    [to, sinceId, sinceAt, PAGE])).rows;
    return rows.map(r => ({ id: Number(r.id), from: r.from_id, to: r.to_id, type: r.type, re: r.re || null, urgent: r.urgent === true,
        body: r.body, createdAt: ms(r.created_at), readAt: ms(r.read_at) }));
}

// Only the recipient marks a message read; someone else's message answers like a missing one.
async function markRead(pool, id, to) {
    if (!Number.isSafeInteger(id) || id <= 0) fail('MAILBOX_ID');
    await prepare(pool);
    const row = (await pool.query(`UPDATE aihankapps_hub_messages SET read_at = COALESCE(read_at, NOW())
        WHERE id = $1 AND to_id = $2 RETURNING id, read_at`, [id, to])).rows[0];
    if (!row) fail('MAILBOX_NOT_FOUND');
    return { id: Number(row.id), readAt: ms(row.read_at) };
}

// ---- unified issuing (派工 #28) ---------------------------------------------------------------------------------------
// The console (or the administrator) issues a one-time code for one identity; whoever holds the code redeems that
// identity's passcode, once. Only the code's hash is stored, so the table never holds a usable credential.
const ENROLL_TTL_MS = 10 * 60000;
const enrollHash = code => crypto.createHash('sha256').update(String(code)).digest('hex');

async function issueEnrollCode(pool, id, { now = Date.now } = {}) {
    if (!IDENTITIES.includes(id)) fail('MAILBOX_ENROLL_ID');
    await prepare(pool);
    const code = crypto.randomBytes(24).toString('base64url');
    const expiresAt = new Date(now() + ENROLL_TTL_MS);
    await pool.query('INSERT INTO aihankapps_hub_mailbox_enroll_codes (identity, code_hash, expires_at) VALUES ($1, $2, $3)',
        [id, enrollHash(code), expiresAt]);
    return { id, code, expiresAt: expiresAt.getTime() };
}

// Wrong, expired and already-used codes all answer the same way. The UPDATE claims the code atomically, so two
// redeems of one code cannot both succeed.
async function redeemEnrollCode(pool, secret, code, { now = Date.now, version = versionOf(), disabled = disabledOf() } = {}) {
    if (typeof code !== 'string' || !code.trim() || code.length > 200) fail('MAILBOX_ENROLL_CODE');
    await prepare(pool);
    const row = (await pool.query(`UPDATE aihankapps_hub_mailbox_enroll_codes SET used_at = $2
        WHERE code_hash = $1 AND used_at IS NULL AND expires_at > $2 RETURNING identity`,
    [enrollHash(code.trim()), new Date(now())])).rows[0];
    if (!row || disabled.has(row.identity)) fail('MAILBOX_ENROLL_CODE');
    const issued = passcode(secret, row.identity, version);
    if (!issued) fail('MAILBOX_ENROLL_CODE');
    return { id: row.identity, passcode: issued };
}

// ---- digest mail --------------------------------------------------------------------------------------------------------
// At most one digest an hour; a waiting urgent message goes at once. Checked passively when a message is sent.
const DIGEST_INTERVAL_MS = 3600000, DIGEST_PREVIEW = 80;
function digestText(messages) {
    const urgent = messages.filter(m => m.urgent).length;
    const subject = '【中樞信箱】' + messages.length + ' 則新信' + (urgent ? '（' + urgent + ' 則急件）' : '');
    const lines = messages.map(m => {
        const flat = String(m.body || '').replace(/\s+/g, ' ').trim();
        const preview = flat.length > DIGEST_PREVIEW ? flat.slice(0, DIGEST_PREVIEW) + '…' : flat;
        return '- #' + m.id + ' ' + m.from + ' → ' + m.to + ' ' + m.type + (m.urgent ? '（急件）' : '') + '：' + preview;
    });
    return { subject, body: subject + '\n\n' + lines.join('\n') + '\n' };
}

// Send one digest covering every message past the watermark, if the hour is up or any of them is urgent. Never
// throws: a digest failure must not fail the message send that triggered the check, and the watermark only moves
// after a digest actually went, so nothing is mailed twice and a failure is retried on the next message.
async function maybeSendDigest(pool, { now = Date.now, sendMail, log = console } = {}) {
    try {
        if (typeof sendMail !== 'function') return { skipped: 'no_sender' };
        await prepare(pool);
        const last = (await pool.query('SELECT last_message_id, sent_at FROM aihankapps_hub_mailbox_digests ORDER BY id DESC LIMIT 1')).rows[0];
        const watermark = last ? Number(last.last_message_id) : 0;
        const rows = (await pool.query(`SELECT id, from_id, to_id, type, urgent, body FROM aihankapps_hub_messages
            WHERE id > $1 ORDER BY id ASC LIMIT $2`, [watermark, PAGE])).rows;
        if (!rows.length) return { skipped: 'no_new' };
        const messages = rows.map(r => ({ id: Number(r.id), from: r.from_id, to: r.to_id, type: r.type, urgent: r.urgent === true, body: r.body }));
        const lastAt = last ? ms(last.sent_at) : null;
        if (!messages.some(m => m.urgent) && lastAt !== null && now() - lastAt < DIGEST_INTERVAL_MS) return { skipped: 'within_hour' };
        await sendMail(digestText(messages));
        await pool.query('INSERT INTO aihankapps_hub_mailbox_digests (last_message_id, sent_at) VALUES ($1, $2)',
            [messages[messages.length - 1].id, new Date(now())]);
        log.log('[AiHankAppsHub] mailbox digest: ' + messages.length + ' message(s) up to #' + messages[messages.length - 1].id);
        return { sent: messages.length };
    } catch (error) {
        log.error('[AiHankAppsHub] mailbox digest failed:', error.message);
        return { failed: error.message };
    }
}

// The backend's existing mail program: Resend with the already configured RESEND_API_KEY and the same sender as
// feedback-email.js. The recipient is the administrator account's verified email, found through the already
// configured ADMIN_DEVICE_IDS — no address in code, no new key or variable. Null when mail is not configured.
const DIGEST_FROM = 'EClawbot <noreply@twopiggyhavefun.uk>';
function defaultDigestMail(getPool, env = process.env) {
    if (!env.RESEND_API_KEY) return null;
    return async ({ subject, body }) => {
        const deviceIds = String(env.ADMIN_DEVICE_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
        if (!deviceIds.length) throw new Error('MAILBOX_DIGEST_NO_RECIPIENT');
        const row = (await getPool().query(`SELECT email FROM user_accounts
            WHERE device_id = ANY($1) AND email_verified = TRUE AND email IS NOT NULL ORDER BY created_at ASC LIMIT 1`,
        [deviceIds])).rows[0];
        if (!row || !row.email) throw new Error('MAILBOX_DIGEST_NO_RECIPIENT');
        const { Resend } = require('resend');
        const result = await new Resend(env.RESEND_API_KEY).emails.send({ from: DIGEST_FROM, to: row.email, subject, text: body });
        if (result && result.error) throw new Error('MAILBOX_DIGEST_SEND_FAILED');
    };
}

// ---- routes -------------------------------------------------------------------------------------------------------------
// isAdmin(req) answers whether the request carries the administrator session (the hub's own who()).
// sendDigestMail({ subject, body }) sends one digest; undefined uses the default Resend sender, null disables it.
function mount(router, { getPool, secret, isAdmin, version, disabled, now = Date.now, log = console, sendDigestMail } = {}) {
    let digestMail = sendDigestMail;
    const digestSender = () => {
        if (digestMail === undefined) digestMail = defaultDigestMail(getPool);
        return digestMail;
    };
    const connected = typeof secret === 'string' && secret.trim().length >= SECRET_MIN;
    const failWith = (res, status, error, detail) => res.status(status).json(
        { success: false, error, ...(detail ? { detail } : {}) });
    const parse = express.json({ limit: '32kb' });
    const json = (req, res, next) => parse(req, res, error => (error ? failWith(res, 400, 'MAILBOX_SHAPE') : next()));

    // → { id } for a passcode, { admin: true } for the administrator session, null for neither.
    async function who(req) {
        const id = identify(secret, bearer(req), { version, disabled });
        if (id) return { id };
        if (typeof isAdmin === 'function' && await isAdmin(req)) return { admin: true };
        return null;
    }
    function handler(fn) {
        return async (req, res) => {
            if (!connected) return failWith(res, 503, 'MAILBOX_NOT_CONNECTED');
            try {
                return await fn(req, res);
            } catch (error) {
                const code = error.code || '';
                if (code === 'MAILBOX_NOT_FOUND') return failWith(res, 404, code);
                if (code === 'MAILBOX_RATE_LIMIT') {
                    const retry = error.detail && error.detail.retryAfterSeconds;
                    return res.set('Retry-After', String(retry == null ? 3600 : retry)) &&
                        failWith(res, 429, code, error.detail);
                }
                if (code === 'MAILBOX_TYPE_FORBIDDEN') return failWith(res, 403, code, error.detail);
                if (/^MAILBOX_/.test(code)) return failWith(res, 400, code, error.detail);
                log.error('[AiHankAppsHub] mailbox failed:', error.message);
                return failWith(res, 503, 'MAILBOX_UNAVAILABLE');
            }
        };
    }

    router.post('/mailbox', json, handler(async (req, res) => {
        const caller = await who(req);
        if (!caller) return failWith(res, 401, 'MAILBOX_UNAUTHORIZED');
        if (caller.id === READ_ONLY) return failWith(res, 403, 'MAILBOX_READ_ONLY');
        // The administrator writes authorization only, stored verbatim from hank; everyone else sends as themselves.
        const from = caller.admin ? 'hank' : caller.id;
        if (caller.admin && (!req.body || req.body.type !== 'authorization')) return failWith(res, 403, 'MAILBOX_TYPE_FORBIDDEN');
        const sent = await sendMessage(getPool(), from, req.body, { now });
        log.log('[AiHankAppsHub] mailbox: ' + sent.from + ' → ' + sent.to + ' ' + sent.type + ' #' + sent.id);
        // Passive digest check: at most one mail an hour, urgent at once. Never fails the send itself.
        await maybeSendDigest(getPool(), { now, sendMail: digestSender(), log });
        res.json({ success: true, message: sent });
    }));

    router.get('/mailbox', handler(async (req, res) => {
        const caller = await who(req);
        if (!caller) return failWith(res, 401, 'MAILBOX_UNAUTHORIZED');
        if (Object.keys(req.query).some(name => name !== 'since')) return failWith(res, 400, 'MAILBOX_SINCE');
        const all = caller.admin || caller.id === READ_ONLY;
        const messages = await listMessages(getPool(), { to: all ? null : caller.id, since: req.query.since });
        // The same passive digest check on a read: a lone message sent within the hour still goes out once anyone
        // reads their mail after the hour is up (the console reads every round), without a timer of its own.
        await maybeSendDigest(getPool(), { now, sendMail: digestSender(), log });
        res.json({ success: true, as: caller.admin ? 'hank' : caller.id, messages });
    }));

    router.post('/mailbox/:id/read', handler(async (req, res) => {
        const caller = await who(req);
        if (!caller) return failWith(res, 401, 'MAILBOX_UNAUTHORIZED');
        if (caller.id === READ_ONLY) return failWith(res, 403, 'MAILBOX_READ_ONLY');
        if (!caller.id) return failWith(res, 403, 'MAILBOX_TYPE_FORBIDDEN');
        const read = await markRead(getPool(), Number(req.params.id), caller.id);
        res.json({ success: true, ...read });
    }));

    // Unified issuing (派工 #28): only the console passcode or the administrator session issues a code.
    router.post('/mailbox/enroll-codes', json, handler(async (req, res) => {
        const caller = await who(req);
        if (!caller) return failWith(res, 401, 'MAILBOX_UNAUTHORIZED');
        if (!caller.admin && caller.id !== 'console') return failWith(res, 403, 'MAILBOX_ENROLL_FORBIDDEN');
        const issued = await issueEnrollCode(getPool(), req.body && req.body.id, { now });
        log.log('[AiHankAppsHub] mailbox enroll code issued for ' + issued.id + ' by ' + (caller.admin ? 'hank' : caller.id));
        res.json({ success: true, ...issued });
    }));

    // Redeeming needs no passcode — the one-time code is the credential. Attempts are capped per address so the
    // endpoint cannot be used to guess codes; the cap is generous next to a 10-minute, single-use code.
    const enrollAttempts = visitorTimes(15 * 60000, now);
    router.post('/mailbox/enroll', json, handler(async (req, res) => {
        const at = now(), key = visitorOf(req);
        const recent = (enrollAttempts.get(key) || []).filter(t => at - t < 15 * 60000);
        if (recent.length >= 60) {
            const nextAvailableAt = Math.min(...recent) + 15 * 60000;
            return res.set('Retry-After', String(Math.max(0, Math.ceil((nextAvailableAt - at) / 1000)))) &&
                failWith(res, 429, 'MAILBOX_ENROLL_RATE_LIMIT',
                    { reason: 'rate_limit', scope: 'mailbox-enroll', limit: 60, used: recent.length,
                        remaining: 0, nextAvailableAt,
                        retryAfterSeconds: Math.max(0, Math.ceil((nextAvailableAt - at) / 1000)) });
        }
        recent.push(at); enrollAttempts.set(key, recent);
        try {
            const redeemed = await redeemEnrollCode(getPool(), secret, req.body && req.body.code, { now, version, disabled });
            log.log('[AiHankAppsHub] mailbox passcode redeemed by ' + redeemed.id);
            return res.json({ success: true, ...redeemed });
        } catch (error) {
            if (error.code === 'MAILBOX_ENROLL_CODE') return failWith(res, 401, error.code);
            throw error;
        }
    }));
}

module.exports = { SCHEMA, IDENTITIES, MUSE_MAX, MUSE_IDS, TYPES, MUSE_TO_MUSE, READ_ONLY, BODY_MAX, PER_HOUR, DIGEST_INTERVAL_MS, ENROLL_TTL_MS,
    prepare, passcode, identify, versionOf, disabledOf, validateMessage, sendMessage, listMessages, markRead,
    issueEnrollCode, redeemEnrollCode, digestText, maybeSendDigest, defaultDigestMail, mount };
