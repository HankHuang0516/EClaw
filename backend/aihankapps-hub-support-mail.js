'use strict';
// 客服信箱進中樞 (2026-12-25). Mail to the public support address is handled by a small mail program outside this server
// (workers/support-mailbox): it forwards the message to the owner first, then sends the start of the same message here.
//
//   POST /api/aihankapps/hub/support-mail        application/octet-stream, signed with HUB_SUPPORT_MAIL_SECRET
//
// Two kinds of request, named in x-support-mail-kind:
//   message     the raw message (its first 256 KB)
//   heartbeat   {"missed":n,"missedAt":ms|null}, once an hour: the mail program is alive, and how many messages it could
//               not hand over. Without it, a broken mailbox would look like 「沒有人寫信」.
//
// What is kept: the masked subject and the masked words newly written in this letter (aihankapps-hub-feedback-mask.js; older
// letters quoted under them and the signature are dropped first, aihankapps-hub-support-mail-new-words.js), when it arrived, which app it seems to be
// about, whether there is an address to reply to, and how many attachments of which type. The raw message lives only in
// memory while it is read (aihankapps-hub-support-mail-parse.js). Never kept or logged: the sender, any address, a file name,
// a file, the message's own ID. The unmasked copy is the one forwarded to the owner.
//
// Reading: GET /feedback-inbox (aihankapps-hub-feedback-inbox.js), source `supportMail`. Nothing here reads a message as
// an instruction; it is text to mask and store.

const crypto = require('crypto');
const express = require('express');
const { parse } = require('./aihankapps-hub-support-mail-parse');
const { newWords } = require('./aihankapps-hub-support-mail-new-words');
const { mask } = require('./aihankapps-hub-feedback-mask');

const TABLE = 'aihankapps_hub_support_mail', STATE_TABLE = 'aihankapps_hub_support_mail_state';
const BODY_MAX = 256 * 1024;
const CLOCK_MS = 5 * 60000;                               // how old a signed request may be
const STALE_MS = 3 * 3600000;                             // three heartbeats missed
const KEEP_DAYS = 90, DAY = 86400000;
const DAILY_MAX = 300;                                    // more than this in a day is a flood: refused, and counted as missed
const LIST_MAX = 60;
const MISSED_WINDOW_MS = 60000;                           // a timeout after the hub stored the mail is reported missed just after it arrived
const SECRET_MIN = 32;
const SUBJECT_MAX = 300;
const KNOWN_MAX = 30;                                     // names and addresses to look for, the sender's first
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
        id TEXT PRIMARY KEY, received_at TIMESTAMPTZ NOT NULL, app TEXT, automatic BOOLEAN NOT NULL DEFAULT FALSE, has_contact BOOLEAN NOT NULL,
        state TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', attachments JSONB NOT NULL DEFAULT '[]'::jsonb, partial BOOLEAN NOT NULL DEFAULT FALSE,
        trimmed BOOLEAN NOT NULL DEFAULT FALSE)`,
    `CREATE INDEX IF NOT EXISTS ${TABLE}_received ON ${TABLE} (received_at DESC)`,
    `CREATE TABLE IF NOT EXISTS ${STATE_TABLE} (
        id TEXT PRIMARY KEY, seen_at TIMESTAMPTZ NOT NULL, missed INTEGER NOT NULL DEFAULT 0, missed_at TIMESTAMPTZ)`,
];
// 拾光 mail is about a family's album: it is listed so it is not lost, but its words stay out of the hub.
const PRIVATE_APP = '拾光', PRIVATE_WORDS = /拾光|[時时]光相[簿冊册]|timehut/i;
const APPS = [
    ['Wishlist.ai', /wishlist|weesh|願望清單/i], ['浪浪地圖', /浪浪|stray\s?map/i], ['錢錢長大了', /錢錢長大|piggy/i],
    ['螞蟻王國', /螞蟻|anthill/i], ['詐騙帝國', /詐騙帝國|fraud empire/i], ['紙上彈兵', /紙上彈兵|paper flick/i], ['夢話夥伴', /夢話夥伴|dream\s?buddy/i],
    ['睡公園', /睡公園|sleep\s?park/i], ['雙城烽火', /雙城烽火|typeforge/i], ['REBOUND', /rebound/i], ['房東投報快算', /房東投報/], ['兒童 App', /國小認字|認字寫字|ㄅㄆㄇ|湊十/],
    ['EClawbot', /eclaw/i],
];

// Names are looked for in plain characters: ｔｉｍｅｈｕｔ, and one with invisible characters in it, are the same name.
// (Arabic ligatures become up to 18 characters each, and no app's name has one.)
const plainly = text => text.replace(/[\ufb50-\ufdff\ufe70-\ufefc]+/g, ' ').normalize('NFKC').replace(/[\p{Cf}\p{Mn}]+/gu, '');
// The name can be cut by the end of a line or by marks, or be inside a link as %E6%8B%BE…, also encoded twice.
const unescaped = text => (text.includes('%') ? text.replace(/(?:%[0-9a-f]{2})+/gi, s => Buffer.from(s.replace(/%/g, ''), 'hex').toString('utf8')) : text);
const isPrivateText = plainText => PRIVATE_WORDS.test(unescaped(unescaped(plainText)).replace(/[\s\p{P}\p{S}]+/gu, ''));
// Our own address is on every letter; its words are not somebody's name.
const OWN_DOMAIN = '@eclawbot.com';

const fault = (code, status) => Object.assign(new Error(code), { code, status });
const secretOf = env => (typeof env.HUB_SUPPORT_MAIL_SECRET === 'string' && env.HUB_SUPPORT_MAIL_SECRET.length >= SECRET_MIN ? env.HUB_SUPPORT_MAIL_SECRET : null);
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
const sign = (secret, { kind, time, size, body }) => crypto.createHmac('sha256', secret).update(['support-mail', 'v1', kind, time, size, sha256(body)].join('\n')).digest('hex');
function sameHex(a, b) {
    const x = Buffer.from(String(a || ''), 'utf8'), y = Buffer.from(b, 'utf8');
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---- reading a message ------------------------------------------------------------------------------------------------
const typeOf = mime => {
    const type = mime.slice(0, 100);
    return (/^(image|video|audio|text)\//.exec(type) || [])[1] || (type === 'application/pdf' ? 'pdf' : type === 'message/rfc822' ? 'mail' : /zip|rar|7z|tar/.test(type) ? 'archive' : 'other');
};

// raw: Buffer; size: how long the whole message was. Answers only what may be kept.
function readMessage(raw, { size = raw.length, key } = {}) {
    const cutShort = size > raw.length;
    const idOf = parts => crypto.createHmac('sha256', key).update(parts.join('\n')).digest('hex').slice(0, 24);
    const mail = parse(raw, { cut: cutShort });
    if (!mail) return { id: idOf(['unreadable', sha256(raw)]), app: null, automatic: false, hasContact: false, state: 'unreadable', subject: '', body: '', attachments: [], partial: true, trimmed: false };
    const { subject, text } = mail, header = name => mail.headers.get(name) || '', senders = [...mail.from, ...mail.replyTo];
    // A retry sends the same message again: its ID, date and sender are the same, the lines servers add on the way are not.
    const own = header('message-id');
    const id = idOf([own ? 'id' : 'text', own || sha256(subject + '\n' + text), header('date'), header('from')]);
    const written = newWords(text), about = [subject, written.text, mail.about].map(plainly);
    // Of the people named in the headers, those with a word in what is kept. The others would only cost time.
    const squeezed = text => plainly(text).toUpperCase().replace(/\s+/g, ''), kept = squeezed(subject + written.text);
    const isMet = value => [value, ...value.split(/[\s@]+/)].map(squeezed).some(word => word.length > 1 && kept.includes(word));
    const known = [...senders, ...mail.others].filter(p => !p.address.toLowerCase().endsWith(OWN_DOMAIN)).flatMap(p => [p.name, p.address]).filter(isMet).slice(0, KNOWN_MAX);
    const appIn = words => (APPS.find(([, pattern]) => pattern.test(words)) || [null])[0];
    const isPrivate = isPrivateText(about.join('\n'));       // what would be kept, and also the quoted letter, links and file names
    const counts = new Map();
    for (const type of mail.files.map(typeOf)) counts.set(type, (counts.get(type) || 0) + 1);
    return {
        id, app: isPrivate ? PRIVATE_APP : about.reduce((found, words) => found || appIn(words), null),
        automatic: !/^(?:no\b|$)/i.test(header('auto-submitted')) || /^(?:bulk|list|junk)/i.test(header('precedence')) || Boolean(header('list-unsubscribe') || header('list-id')),
        hasContact: senders.some(p => p.address.includes('@')), state: isPrivate ? 'private' : 'ok',
        subject: isPrivate ? '' : mask(subject.slice(0, SUBJECT_MAX), known, { cut: subject.length > SUBJECT_MAX }),
        // If the message was cut inside these words, the last of them can be half a number.
        body: isPrivate ? '' : mask(written.text, known, { cut: mail.open && !written.ended }),
        attachments: [...counts].map(([type, count]) => ({ type, count })).sort((a, b) => (a.type < b.type ? -1 : 1)), partial: cutShort || mail.unread, trimmed: !isPrivate && written.trimmed,
    };
}

// ---- storage ----------------------------------------------------------------------------------------------------------
const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
    if (!preparations.has(pool)) {
        const promise = (async () => { for (const sql of SCHEMA) await pool.query(sql); })().catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}
async function store(pool, message, at) {
    await prepare(pool);
    const seen = await pool.query(`SELECT 1 FROM ${TABLE} WHERE id = $1`, [message.id]);
    if (seen.rows.length) return false;
    const day = await pool.query(`SELECT COUNT(*)::int AS n FROM ${TABLE} WHERE received_at > $1`, [new Date(at - DAY)]);
    if (day.rows[0].n >= DAILY_MAX) throw fault('SUPPORT_MAIL_DAILY_LIMIT', 429);
    const added = await pool.query(`INSERT INTO ${TABLE} (id, received_at, app, automatic, has_contact, state, subject, body, attachments, partial, trimmed)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11) ON CONFLICT (id) DO NOTHING RETURNING id`,
    [message.id, new Date(at), message.app, message.automatic, message.hasContact, message.state, message.subject, message.body, JSON.stringify(message.attachments), message.partial, message.trimmed]);
    return added.rows.length === 1;
}
async function heartbeat(pool, body, at) {
    let said;
    try { said = JSON.parse(body.toString('utf8')); } catch (_) { throw fault('SUPPORT_MAIL_HEARTBEAT', 400); }
    const { missed, missedAt = null } = said || {};
    if (!Number.isSafeInteger(missed) || missed < 0 || missed > 100000 || !(missedAt === null || (Number.isSafeInteger(missedAt) && missedAt > 0 && missedAt < 4e12))) throw fault('SUPPORT_MAIL_HEARTBEAT', 400);
    await prepare(pool);
    await pool.query(`INSERT INTO ${STATE_TABLE} (id, seen_at, missed, missed_at) VALUES ('mail', $1, $2, $3)
        ON CONFLICT (id) DO UPDATE SET seen_at = EXCLUDED.seen_at, missed = EXCLUDED.missed, missed_at = EXCLUDED.missed_at`, [new Date(at), missed, missedAt === null ? null : new Date(missedAt)]);
    await pool.query(`DELETE FROM ${TABLE} WHERE received_at < $1`, [new Date(at - KEEP_DAYS * DAY)]);
}

const isConnected = env => secretOf(env) !== null;        // until then 「還沒接上」, which is not a failure
// query: the inbox's read-only transaction.
async function readMail(query, { since, now }) {
    const tables = (await query("SELECT to_regclass('public.' || $1)::text AS t", [STATE_TABLE])).rows[0];
    const state = tables && tables.t ? (await query(`SELECT seen_at, missed, missed_at FROM ${STATE_TABLE} WHERE id = 'mail'`)).rows[0] : null;
    if (!state) throw fault('SUPPORT_MAIL_NEVER_SEEN');
    const rows = (await query(`SELECT id, received_at, app, automatic, has_contact, state, subject, body, attachments, partial, trimmed FROM ${TABLE}
        WHERE received_at >= $1 ORDER BY received_at DESC LIMIT ${LIST_MAX + 1}`, [new Date(since)])).rows;
    const seenAt = new Date(state.seen_at).getTime(), stale = now - seenAt > STALE_MS;
    const missedAt = state.missed_at ? new Date(state.missed_at).getTime() : null;
    // The mail program can time out waiting for the hub's answer after the hub stored the message, and then report it
    // missed. Exactly as many messages received in the minute before that report are those messages, so nothing is
    // missing; any other count (none, fewer, or more) is a real gap and stays incomplete.
    let missedCovered = state.missed === 0;
    if (!missedCovered && missedAt !== null) {
        const received = (await query(`SELECT COUNT(*)::int AS n FROM ${TABLE} WHERE received_at >= $1 AND received_at <= $2`,
            [new Date(missedAt - MISSED_WINDOW_MS), new Date(missedAt)])).rows[0];
        missedCovered = Boolean(received) && received.n === state.missed;
    }
    return {
        connected: true, complete: !stale && missedCovered && rows.length <= LIST_MAX,
        extra: { lastSeenAt: seenAt, stale, missed: state.missed, lastMissedAt: missedAt },
        items: rows.slice(0, LIST_MAX).map(r => ({
            id: 'mail-' + r.id, app: r.app, category: r.automatic ? 'mail-auto' : 'mail', at: new Date(r.received_at).getTime(), hasContact: r.has_contact,
            attachments: r.attachments, attachmentsComplete: !r.partial, trimmed: r.trimmed, state: r.state,
            text: r.state === 'ok' ? '主旨：' + (r.subject || '（沒有主旨）') + '\n\n' + (r.body || (r.trimmed ? '（沒有新寫的文字）' : '（信裡沒有文字）')) + (r.trimmed ? '\n（引用的舊信或簽名沒有放進來，可能也包含新寫的字）' : '') + (r.partial ? '\n（這封信沒有讀完）' : '') : null,
        })),
    };
}

// ---- route ------------------------------------------------------------------------------------------------------------
function mount(router, { getPool, isReady = () => true, env = process.env, now = Date.now, log = console } = {}) {
    if (typeof getPool !== 'function') throw new Error('Hub support mail requires getPool');
    const api = express.Router();
    const say = (res, status, error) => res.status(status).json({ success: false, error });
    api.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
    // What the headers alone can refuse is refused before a body is read.
    const check = (req, res, next) => {
        const secret = secretOf(env);
        if (!secret || !isReady()) return say(res, 503, 'SUPPORT_MAIL_UNAVAILABLE');
        const kind = req.get('x-support-mail-kind'), time = req.get('x-support-mail-time'), size = req.get('x-support-mail-size'), signature = req.get('x-support-mail-signature');
        if (!['message', 'heartbeat'].includes(kind) || !/^\d{13}$/.test(time || '') || !/^\d{1,9}$/.test(size || '') || !/^[0-9a-f]{64}$/.test(signature || '')
            || Math.abs(now() - Number(time)) > CLOCK_MS) return say(res, 401, 'SUPPORT_MAIL_UNAUTHORIZED');
        if (!req.is('application/octet-stream')) return say(res, 415, 'SUPPORT_MAIL_TYPE');
        req.supportMail = { secret, kind, time, size, signature };
        return next();
    };
    api.post('/', check, express.raw({ type: 'application/octet-stream', limit: BODY_MAX, inflate: false }), async (req, res) => {
        const { secret, signature, ...signed } = req.supportMail, body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), at = now();
        if (!sameHex(signature, sign(secret, { ...signed, body }))) return say(res, 401, 'SUPPORT_MAIL_UNAUTHORIZED');
        if (!body.length || Number(signed.size) < body.length) return say(res, 400, 'SUPPORT_MAIL_BODY');
        try {
            if (signed.kind === 'heartbeat') { await heartbeat(getPool(), body, at); return res.json({ success: true }); }
            const stored = await store(getPool(), readMessage(body, { size: Number(signed.size), key: secret }), at);
            log.log('[AiHankAppsHub] support mail: ' + (stored ? 'stored' : 'already here'));
            return res.json({ success: true, stored });
        } catch (error) {
            if (error.status) return say(res, error.status, error.code);
            // An error can quote what it was handling, so only its code is logged.
            log.error('[AiHankAppsHub] support mail: not stored (' + (/^[0-9A-Za-z_]{1,40}$/.test(String(error.code || '')) ? error.code : 'ERROR') + ')');
            return say(res, 503, 'SUPPORT_MAIL_UNAVAILABLE');
        }
    });
    api.all('/', (_req, res) => say(res.set('Allow', 'POST'), 405, 'SUPPORT_MAIL_METHOD'));
    api.use((_req, res) => say(res, 404, 'SUPPORT_MAIL_NOT_FOUND'));
    api.use((error, _req, res, _next) => say(res, error.status === 413 ? 413 : 400, error.status === 413 ? 'SUPPORT_MAIL_TOO_LARGE' : 'SUPPORT_MAIL_BODY'));
    router.use('/support-mail', api);
}

module.exports = { TABLE, STATE_TABLE, BODY_MAX, CLOCK_MS, STALE_MS, DAILY_MAX, LIST_MAX, MISSED_WINDOW_MS, KEEP_DAYS, sign, readMessage, store, heartbeat, isConnected, readMail, mount };
