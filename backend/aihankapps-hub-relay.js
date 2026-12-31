'use strict';
// 中樞通行碼讀聊聊代問 (hub relay read, 2026-12-15). Hank: 「中樞密鑰應該要也可以讀到聊聊代問的資訊才對」.
// An agent's hub passcode (the one for the mailbox, the task board and the Wishlist gateway) had no way to the Wishlist
// relay (聊聊代問) information: the pending count was public on /api/aihankapps/ops/latest, and the rooms themselves only
// reached the administrator's page through /data. An hourly check therefore read another host's monitor directly,
// could not resolve its name, and reported 「無法確認」. This is one read-only answer for the passcode the agent already holds.
//
//   GET|HEAD /api/aihankapps/hub/relay[?limit=1…200]        (default 50)
//
// Credential, the same as the task board: a hub agent passcode (`Authorization: Bearer <passcode>`; every identity may
// read, duet-ro included, since nothing here can be written), or the administrator session from the hub's own origin.
// Anything else, a wrong or disabled passcode included, is 401 RELAY_UNAUTHORIZED, like the mailbox. Mounted in
// aihankapps-hub.js before sameOriginApi and adminOnly.
//
// Two parts, both from rows this server already holds; nothing is fetched from another host for a request:
//   pending  the observation /api/aihankapps/ops/latest answers as chatPending (table aihankapps_ops_meta), plus `stale`
//            (observed more than 2.5 hours ago) and `hasPending`. hasPending is null whenever the count cannot be
//            vouched for (stale, or never observed) and false only for a current observation that counted nothing.
//            An agent that reads null says 「無法確認」, never 「沒有待問」.
//   rooms    the hub's 「Wishlist.ai 代問紀錄」 facts (collector source `wishlist-relay`, see AIHANKAPPS_HUB.md), the same
//            rows the administrator's page draws, reduced to what an agent needs to decide whether a room needs work:
//            the room's code, the item, where it stands (the page's own status rule and wording), the time of every
//            step, the buyer's questions and the seller's replies.
//
// Never answered: the buyer's account code, display name or masked sign-in address (they only decide the `testBuyer`
// flag here), the original post's link (only which platform it is on), the comment we posted, the approval notes, who
// approved. The questions, the replies and the item name are people's own words, so phone numbers, email addresses, a
// link's query string and sign-in part, and long key-like strings in them are masked before they leave (see scrub;
// best effort: a contact detail written in words or as a chat handle is not recognised).
//
// Read-only in the strict sense: one `BEGIN READ ONLY` transaction of SELECTs, no table is created (a table that does not
// exist yet reads as no data), nothing is inserted. So the record of each passcode read is one log line (who, method,
// status code, time; never the query or the answer), like the reader key's, and not a row in an audit table like the
// gateway's. Requests without a valid credential are not logged: they have no identity to record.

const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');

const SOURCE = 'wishlist-relay', APP = 'weesh';
const MIN = 60000, HOUR = 3600000, DAY = 86400000;
const TAIPEI_OFFSET_MS = 8 * HOUR;
// The pending count is collected twice an hour and the rooms once an hour. 2.5 hours without a new observation means the
// source stopped; an observation dated later than this server's clock (beyond a small skew) is not a current one either.
const STALE_MS = 2.5 * HOUR;
const CLOCK_SKEW_MS = 5 * MIN;
const LIMIT_DEFAULT = 50, LIMIT_MAX = 200;

const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const time = value => (Number.isFinite(value) && value > 0 ? Math.round(value) : null);
const taipei = ms => (ms === null ? null : new Date(ms + TAIPEI_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ') + ' (Asia/Taipei)');
const outdated = (at, now) => !(now - at <= STALE_MS && now - at >= -CLOCK_SKEW_MS);

// ---- pending ----------------------------------------------------------------------------------------------------------
// `value` is the chatPending row of aihankapps_ops_meta: { observedAt, pendingCount, needApproval, approvedWaitingSend,
// fetchedAt }, or nothing when this server has never observed the count.
function pendingOf(value, now) {
    const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const observedAt = time(v.observedAt), pendingCount = count(v.pendingCount);
    if (observedAt === null || pendingCount === null) {
        return { pendingCount: null, needApproval: null, approvedWaitingSend: null, observedAt: null, observedAtTaipei: null, fetchedAt: null, stale: null, hasPending: null };
    }
    const needApproval = count(v.needApproval), approvedWaitingSend = count(v.approvedWaitingSend), stale = outdated(observedAt, now);
    return { pendingCount, needApproval, approvedWaitingSend, observedAt, observedAtTaipei: taipei(observedAt), fetchedAt: time(v.fetchedAt), stale,
        // A stale count is still given, as the last one known, but it answers nothing about now.
        hasPending: stale ? null : pendingCount > 0 || needApproval > 0 || approvedWaitingSend > 0 };
}

// ---- people's own words -----------------------------------------------------------------------------------------------
const MASK = { phone: '[已遮蔽電話]', email: '[已遮蔽信箱]', token: '[已遮蔽字串]', query: '[已遮蔽參數]' };
const DIGIT = '[0-9０-９]', GAP = '[-\\s.－‐-―]?', NOT_AFTER_WORD = '(?<![0-9０-９A-Za-z])', NOT_BEFORE_DIGIT = '(?![0-9０-９])';
const PHONES = [
    // a Taiwan mobile number written from abroad: +886 912 345 678, 886-912-345-678, 00886912345678
    new RegExp(NOT_AFTER_WORD + '(?:\\+|＋|00)?886' + GAP + '0?9' + DIGIT + '{2}' + GAP + DIGIT + '{3}' + GAP + DIGIT + '{3}' + NOT_BEFORE_DIGIT, 'g'),
    // any other number written with a leading +
    new RegExp('(?<![0-9A-Za-z])[+＋]' + DIGIT + '(?:[-\\s.]?' + DIGIT + '){7,14}' + NOT_BEFORE_DIGIT, 'g'),
    // 0912-345-678, full-width digits included
    new RegExp(NOT_AFTER_WORD + '[0０][9９]' + DIGIT + '{2}' + GAP + DIGIT + '{3}' + GAP + DIGIT + '{3}' + NOT_BEFORE_DIGIT, 'g'),
    // an area code and a local number: (02)2712-3456, 04-2345-6789, 037-123456
    new RegExp(NOT_AFTER_WORD + '[(（]?[0０][2-8２-８]' + DIGIT + '{0,2}[)）]?' + GAP + DIGIT + '{3,4}' + GAP + DIGIT + '{3,4}' + NOT_BEFORE_DIGIT, 'g'),
];
const EMAIL = /[A-Za-z0-9._%+-]{1,64}[@＠][A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+/g;
const KEYS = /\b(?:sk|pk|rk|ghp|gho|github_pat|xox[abp]|wmcp)[-_][A-Za-z0-9_-]{12,}|\bBearer\s+[A-Za-z0-9._~+/-]{12,}/gi;
const LONG = /[A-Za-z0-9_+/=-]{40,}/g;
const LINK = /https?:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+/gi;
const { collapseRuns } = require('./aihankapps-hub-inbox');
const maskLong = run => (collapseRuns(run).length < 40 ? run : MASK.token);   // 分隔線不是金鑰
const words = text => PHONES.reduce((out, pattern) => out.replace(pattern, MASK.phone), text.replace(EMAIL, MASK.email).replace(KEYS, MASK.token).replace(LONG, maskLong));
// A link keeps its host and path, which say what is being asked about. Its sign-in part, query string and fragment can
// carry a token, and so can one long path segment.
function link(raw) {
    const cut = raw.search(/[?#]/);
    const parts = (cut < 0 ? raw : raw.slice(0, cut)).replace(/^(https?:\/\/)[^/]*@/i, '$1').split('/');
    return parts.map((part, i) => (i > 2 && /[A-Za-z0-9_+=-]{32,}/.test(part) ? MASK.token : part)).join('/') + (cut < 0 ? '' : '?' + MASK.query);
}
function scrub(value) {
    const text = typeof value === 'string' ? value : '';
    let out = '', last = 0;
    for (const hit of text.matchAll(LINK)) {
        out += words(text.slice(last, hit.index)) + link(hit[0]);
        last = hit.index + hit[0].length;
    }
    return out + words(text.slice(last));
}

// ---- rooms ------------------------------------------------------------------------------------------------------------
// Where a room stands. Keys, wording and rule are the page's own (aihankapps-hub/hub-relay.js: STATUSES, statusOf,
// enrich), so an agent and the administrator's page always name the same room the same way; a test runs the page's
// script next to this module and compares them room by room.
const STATUSES = new Map([['review', '需要檢查'], ['approval', '等待核准'], ['sending', '已核准，等送出'], ['waiting', '等賣家回覆'], ['replied', '賣家已回覆'],
    ['drafting', '買家還沒送出'], ['opened', '只開了代問房'], ['cancelled', '買家已取消'], ['ignored', '不代問'], ['other', '其他']]);
// The three that wait on us (the page's 等核准／送出 filter); they are listed first.
const WAITING_ON_US = ['review', 'approval', 'sending'];
const ASKS = ['ask', 'revise', 'reopen'];
const ISSUES = ['held', 'rejected'];
function statusOf({ state, decision, asked, sentAt, repliedAt }) {
    if (decision === 'IGNORED') return 'ignored';
    if (state === 'CANCELLED' || state === 'CANCEL_REQUESTED') return 'cancelled';
    if (state === 'DELIVERY_REQUIRES_REVIEW' || decision === 'NEEDS_REVIEW') return 'review';
    if (state === 'INQUIRY') return asked ? 'drafting' : 'opened';
    if (state === 'TRANSFER_RESERVED') return 'sending';
    if (state === 'WAITING_ROUTE') return decision === 'APPROVED' || decision === 'RESERVED' ? 'sending' : 'approval';
    if (state === 'DELIVERED') return repliedAt && repliedAt >= (sentAt || 0) ? 'replied' : 'waiting';
    return 'other';
}
// The page's rule for a QA account (aihankapps-hub/hub-weesh.js autoQa). The page can also mark an account by hand; that
// mark stays in the administrator's browser and is not known here.
const QA_NAME = /(^|[^a-z])(qa|e2e|test|demo)([^a-z]|$)|驗收|示範|測試|審查/i;
const QA_LOGIN = /^qa|@(?:[\w.-]+\.)?example\.(?:com|org|net)$|\.(?:invalid|test|example|localhost)$/i;
const autoQa = buyer => QA_NAME.test(typeof buyer.name === 'string' ? buyer.name : '') || QA_LOGIN.test(typeof buyer.login === 'string' ? buyer.login : '');
// Which platform the original post is on: from its link's host, else from the identity that asks there. Never the link.
const HOSTS = new Map([['www.facebook.com', 'facebook'], ['tw.carousell.com', 'carousell'], ['www.ruten.com.tw', 'ruten'], ['www.dcard.tw', 'dcard'], ['shopee.tw', 'shopee']]);
const IDENTITIES = new Map([['wishlist', 'facebook'], ['twopigs', 'facebook'], ['ruten', 'ruten'], ['dcard', 'dcard'], ['carousell', 'carousell'], ['shopee', 'shopee']]);
const platformOf = (url, page) => HOSTS.get(typeof url === 'string' ? (/^https:\/\/([^/]+)\//.exec(url) || [])[1] : null) || IDENTITIES.get(page) || null;
const things = list => (Array.isArray(list) ? list : []).filter(item => item && typeof item === 'object');

// One stored fact (the value under wlRelay<ref>) → what an agent is given. Only the fields named here leave.
function roomOf(ref, fact, now) {
    const x = fact && typeof fact === 'object' ? fact : {};
    const d = x.d && typeof x.d === 'object' && !Array.isArray(x.d) ? x.d : {};
    const buyer = x.buyer && typeof x.buyer === 'object' ? x.buyer : {};
    const events = (Array.isArray(x.events) ? x.events : []).filter(e => Array.isArray(e) && typeof e[0] === 'string' && Number.isFinite(e[1]))
        .map(e => [e[0], e[1], typeof e[2] === 'string' ? e[2] : '']).sort((a, b) => a[1] - b[1]);
    const lastOf = kind => { const hits = events.filter(e => e[0] === kind); return hits.length ? hits[hits.length - 1][1] : null; };
    const asks = events.filter(e => ASKS.includes(e[0])), replies = events.filter(e => e[0] === 'reply');
    const rounds = things(x.rounds);
    const sent = things(d.sends).map(s => s.at).concat(rounds.map(r => r.sentAt)).filter(t => Number.isFinite(t) && t > 0);
    const sentAt = sent.length ? Math.max(...sent) : null;
    const askedAt = asks.length ? asks[asks.length - 1][1] : null, repliedAt = replies.length ? replies[replies.length - 1][1] : null;
    const openedAt = time(x.createdAt), updatedAt = time(x.updatedAt), approvedAt = time(d.approvedAt);
    const status = statusOf({ state: x.state, decision: d.status, asked: asks.length > 0, sentAt, repliedAt });
    // From when it has been waiting: for the seller, since our last comment; for approval, since the buyer's last
    // question; to be sent, since the approval.
    const since = status === 'waiting' ? sentAt : status === 'approval' ? (asks.length ? askedAt : updatedAt) : status === 'sending' ? (approvedAt || updatedAt) : null;
    const waitMs = since ? Math.max(0, now - since) : 0;
    const unread = Number.isFinite(x.unread) && x.unread > 0 ? x.unread : 0;
    const unreadAge = unread && repliedAt ? Math.max(0, now - repliedAt) : 0;
    const round = rounds[rounds.length - 1];
    return {
        ref, item: scrub(x.item), platform: platformOf(x.url, x.page), status, statusLabel: STATUSES.get(status),
        // 需要注意, as the page marks it: needs review, the seller silent for two days, an approval or a send late by three
        // hours, or a reply the buyer has not read for a day.
        attention: status === 'review' || (status === 'waiting' && waitMs > 2 * DAY) || ((status === 'approval' || status === 'sending') && waitMs > 3 * HOUR) || unreadAge > DAY,
        testBuyer: !!(buyer.qa || d.test || autoQa(buyer)),
        // The comment is held for a group's review, or was refused: the relay tool's word, else the current round's.
        issue: ISSUES.includes(d.issue) ? d.issue : round && round.issue && ISSUES.includes(round.issue.code) ? round.issue.code : null,
        waitingSince: since || null, waitingMinutes: since ? Math.floor(waitMs / MIN) : null, unreadReplies: unread,
        times: { openedAt, askedAt, consentAt: lastOf('consent'), approvedAt: d.status === 'IGNORED' ? null : approvedAt, sentAt, repliedAt,
            cancelledAt: lastOf('cancel') || time(x.cancelAt), ignoredAt: time(d.ignoredAt), updatedAt },
        questions: asks.map(e => ({ at: e[1], kind: e[0], text: scrub(e[2]) })),
        replies: replies.map(e => ({ at: e[1], text: scrub(e[2]) })),
        trimmed: Number.isFinite(x.trimmed) && x.trimmed > 0 ? x.trimmed : 0,
    };
}

// ---- the answer -------------------------------------------------------------------------------------------------------
// Inside the caller's read-only transaction. Neither table is created here: one that is not there yet reads as no data.
async function read(query) {
    const present = async table => !!((await query('SELECT to_regclass($1) AS t', ['public.' + table])).rows[0] || {}).t;
    const found = { pending: null, facts: [] };
    if (await present('aihankapps_ops_meta')) {
        const row = (await query('SELECT value FROM aihankapps_ops_meta WHERE key = $1', ['chatPending'])).rows[0];
        found.pending = row ? row.value : null;
    }
    if (await present('aihankapps_hub_facts')) {
        found.facts = (await query('SELECT key, value, observed_at FROM aihankapps_hub_facts WHERE source = $1 AND app_id = $2', [SOURCE, APP])).rows;
    }
    return found;
}

function answer(found, { now, limit = LIMIT_DEFAULT, as = null } = {}) {
    const rooms = [];
    let meta = null, imported = null;
    for (const row of (found && found.facts) || []) {
        const value = row && row.value;
        if (!value || typeof value !== 'object' || Array.isArray(value) || value.v !== 1) continue;
        const hit = /^wlRelay([a-f0-9]{10})$/.exec(row.key);
        if (hit) rooms.push(roomOf(hit[1], value, now));
        else if (row.key === 'wlRelayMeta') meta = value;
        else continue;
        const at = time(new Date(row.observed_at).getTime());
        if (at !== null && (imported === null || at > imported)) imported = at;
    }
    const recent = room => room.times.updatedAt || room.times.openedAt || 0;
    const first = room => (WAITING_ON_US.includes(room.status) ? 0 : 1);
    rooms.sort((a, b) => first(a) - first(b) || recent(b) - recent(a) || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
    const byStatus = Object.fromEntries([...STATUSES.keys()].map(key => [key, 0]));
    for (const room of rooms) byStatus[room.status] += 1;
    // When the collector read Wishlist; without its summary row, when the rows were imported.
    const asOf = (meta && time(meta.asOf)) || imported;
    const shown = rooms.slice(0, limit);
    return {
        success: true, as, generatedAt: now, generatedAtTaipei: taipei(now),
        pending: pendingOf(found && found.pending, now),
        roomsMeta: { asOf, asOfTaipei: taipei(asOf), decisionsAt: meta ? time(meta.decisionsAt) : null,
            // null: no relay record has ever been imported, so an empty list says nothing about Wishlist.
            stale: asOf === null ? null : outdated(asOf, now),
            total: rooms.length, dropped: meta ? count(meta.dropped) : null, returned: shown.length, limit, byStatus },
        rooms: shown,
    };
}

function limitOf(value) {
    if (value === undefined) return LIMIT_DEFAULT;
    if (typeof value !== 'string' || !/^\d{1,3}$/.test(value)) return null;
    const limit = Number(value);
    return limit >= 1 && limit <= LIMIT_MAX ? limit : null;
}

// ---- route ------------------------------------------------------------------------------------------------------------
// mount(router, { getPool, readOnly, secret, isAdmin, isReady, version, disabled, now, log })
//   readOnly(pool, run): the hub's read-only transaction (aihankapps-hub.js). secret: the JWT_SECRET the mailbox
//   passcodes derive from. isAdmin(req): whether the request carries the administrator session.
function mount(router, { getPool, readOnly, secret, isAdmin, sessionIdentity, isReady = () => true, version, disabled, now = Date.now, log = console } = {}) {
    if (typeof getPool !== 'function' || typeof readOnly !== 'function') throw new Error('Hub relay read requires getPool and readOnly');
    const api = express.Router();
    // Every answer leaves through here. A passcode read is recorded as it is answered, so a caller that hangs up early is
    // recorded too: who, method, status code and time. Never the query or the answer.
    const send = (req, res, status, body) => {
        if (req.relayAgent) log.log('[AiHankAppsHub] relay read: ' + req.relayAgent + ' ' + req.method + ' ' + status + ' ' + new Date(now()).toISOString());
        return res.status(status).json(body);
    };
    const reply = (req, res, status, error) => send(req, res, status, { success: false, error });
    // A database or session error can quote what it was reading, so only its code is logged, never its message.
    const failed = (req, res, what, error) => {
        log.error('[AiHankAppsHub] relay read: ' + what + (error && /^[0-9A-Za-z_]{1,32}$/.test(String(error.code || '')) ? ' (' + error.code + ')' : ''));
        return reply(req, res, 503, 'RELAY_UNAVAILABLE');
    };
    api.use(async (req, res, next) => {
        let actor;
        try {
            const header = req.get('authorization');
            const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
            actor = (match ? mailbox.identify(secret, match[1], { version, disabled }) : null)
                || (typeof sessionIdentity === 'function' ? sessionIdentity(req) : null);
            if (!actor && !(typeof isAdmin === 'function' && await isAdmin(req))) return reply(req, res, 401, 'RELAY_UNAUTHORIZED');
        } catch (error) {
            return failed(req, res, 'the credential could not be checked', error);
        }
        req.relayAgent = actor;                 // whose passcode it is; null for the administrator session
        req.relayActor = actor || 'admin';
        if (!isReady()) return reply(req, res, 503, 'RELAY_UNAVAILABLE');
        return next();
    });
    api.get('/', async (req, res) => {
        if (Object.keys(req.query).some(name => name !== 'limit')) return reply(req, res, 400, 'RELAY_QUERY');
        const limit = limitOf(req.query.limit);
        if (limit === null) return reply(req, res, 400, 'RELAY_LIMIT');
        let body;
        try {
            body = answer(await readOnly(getPool(), read), { now: now(), limit, as: req.relayActor });
        } catch (error) {
            return failed(req, res, 'the rows could not be read', error);
        }
        return send(req, res, 200, body);
    });
    api.all('/', (req, res) => reply(req, res.set('Allow', 'GET, HEAD'), 405, 'RELAY_METHOD'));
    api.use((req, res) => reply(req, res, 404, 'RELAY_NOT_FOUND'));
    router.use('/relay', api);
}

module.exports = { SOURCE, APP, STALE_MS, CLOCK_SKEW_MS, LIMIT_DEFAULT, LIMIT_MAX, STATUSES, WAITING_ON_US, MASK,
    pendingOf, scrub, statusOf, roomOf, read, answer, limitOf, mount };
