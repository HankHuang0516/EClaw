'use strict';

// 看板 #1284 (Hank #599／#605): the daily video line (#990) as the Mac work console keeps it — what was handed in, what
// went up and what each muse's video allowance looks like. The Mac sends the whole snapshot to
// POST /ops/ingest/video-line (console passcode only); the hub keeps the newest one and every screen reads that one.
//
// Why not count the card's attachments: videos stay on the card for 3 days only, so a 7-day figure taken from them
// shrinks by itself (12/25: 21 handed in, 0 left on 12/28) and a check against the same table can never differ.
//
// Body { at, deliveries: [{ id, filename, title, uploadedBy, createdAt, url, seconds, status, uploadedAt, youtubeUrl,
//        dropReason }], videoQuota: { generatedAt, muses: [...] } | null, reconcile: { at, days: [...] } | null }
// Times are epoch milliseconds except the ISO strings inside videoQuota (field list agreed on the card, event 35327).
// Any wrong type rejects the whole body, so a bad push never replaces a good snapshot. A missing figure stays null:
// nothing here turns "not known" into 0.

const mailbox = require('./aihankapps-hub-mailbox');
const commander = require('./aihankapps-hub-commander');

const KIND = 'video-line', TABLE = 'aihankapps_hub_ops_ingest'; // the table belongs to aihankapps-hub-ops.js
const BODY_MAX = '768kb';
const MAX_DELIVERIES = 2000;
const STATUSES = ['waiting', 'scheduled', 'uploaded', 'dropped'];
// Films that are not up yet, sorted by the Mac (#990): the hub shows these figures and never works them out again.
const FILM_KINDS = ['ready', 'part', 'judge', 'expired', 'unknown', 'old']; // old: a long film that a newer version replaced
const SOURCES = ['official', 'estimated', 'unknown'];
// exempt = not meant to be called today (on duty, busy with listings, or allowance used up); service_error = the video service gave no result (503)
const RESULTS = ['delivered', 'rejected', 'called', 'not_called', 'exempt', 'unknown'];
const REASONS = ['budget_exhausted', 'scheduled_unavailable', 'service_error', 'other'];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const YT_RE = /^https:\/\/(?:www\.|m\.)?youtube\.com\/(?:shorts\/|watch\?v=)[\w-]{6,20}$/;
const FILE_RE = /^\/api\/aihankapps\/hub\/tasks\/\d+\/attachments\/\d+$/;
const CONTROL = /[\u0000-\u001f\u007f]/g;

const bad = () => { throw Object.assign(new Error('OPS_SHAPE'), { code: 'OPS_SHAPE', status: 400 }); };
const none = v => v === null || v === undefined;
const object = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : bad());
const list = (v, max, clean) => (Array.isArray(v) && v.length <= max ? v.map(clean) : bad());
const text = (v, max) => (typeof v === 'string' ? commander.maskSecrets(v.replace(CONTROL, ' ')).trim().slice(0, max) : bad());
const count = v => (Number.isSafeInteger(v) && v >= 0 && v <= 1e6 ? v : bad());
const time = v => (Number.isSafeInteger(v) && v > 0 ? v : bad());
const seconds = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e5 ? Math.round(v * 10) / 10 : bad());
const iso = v => (typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : bad());
const oneOf = (v, all) => (all.includes(v) ? v : bad());
const match = (v, re) => (typeof v === 'string' && re.test(v) ? v : bad());
const muse = v => (mailbox.MUSE_IDS.includes(v) ? v : bad());
const maybe = (v, clean) => (none(v) ? null : clean(v));

function cleanQuota(value) {
    object(value);
    const seen = new Set();
    return { generatedAt: iso(value.generatedAt), muses: list(value.muses, 100, m => {
        object(m);
        const id = muse(m.muse);
        if (seen.has(id)) bad();
        seen.add(id);
        const today = object(m.today), remainingSource = oneOf(m.remainingSource, SOURCES), recoverSource = oneOf(m.recoverSource, SOURCES);
        // "unknown" with a number next to it would be shown as a fact somewhere: refuse the contradiction.
        if (remainingSource === 'unknown' && !(none(m.remainingSeconds) && none(m.remainingClips))) bad();
        if (recoverSource === 'unknown' && !none(m.recoverAt)) bad();
        return { muse: id, count7d: count(m.count7d), seconds7d: maybe(m.seconds7d, seconds), unmeasured7d: count(m.unmeasured7d),
            remainingSeconds: maybe(m.remainingSeconds, seconds), remainingSource, remainingClips: maybe(m.remainingClips, count),
            recoverAt: maybe(m.recoverAt, iso), recoverSource,
            today: { result: oneOf(today.result, RESULTS), delivered: count(today.delivered),
                reason: maybe(today.reason, v => oneOf(v, REASONS)), at: maybe(today.at, iso) },
            updatedAt: iso(m.updatedAt) };
    }) };
}

function cleanVideoLine(body) {
    object(body);
    const ids = new Set();
    return {
        at: time(body.at),
        // #1325: deliveries only carry the last 14 days; older films arrive as
        // totals so the overview numbers do not shrink as days fall out of the list.
        // Optional for old senders: absent means zero, wrong type rejects whole.
        olderTotals: none(body.olderTotals) ? { uploaded: 0, waiting: 0, dropped: 0 }
            : (() => { const o = object(body.olderTotals);
                return { uploaded: count(o.uploaded), waiting: count(o.waiting), dropped: count(o.dropped) }; })(),
        deliveries: list(body.deliveries, MAX_DELIVERIES, d => {
            object(d);
            const id = time(d.id);
            if (ids.has(id)) bad();
            ids.add(id);
            const status = oneOf(d.status, STATUSES), youtubeUrl = maybe(d.youtubeUrl, v => match(v, YT_RE));
            if (status === 'uploaded' && !youtubeUrl) bad(); // "上線" needs its link
            return { id, filename: text(d.filename, 160), title: maybe(d.title, v => text(v, 120)), uploadedBy: muse(d.uploadedBy),
                createdAt: time(d.createdAt), url: maybe(d.url, v => match(v, FILE_RE)), seconds: maybe(d.seconds, seconds), status,
                uploadedAt: maybe(d.uploadedAt, time), youtubeUrl, dropReason: maybe(d.dropReason, v => text(v, 200)),
                ...(none(d.kind) ? {} : { kind: oneOf(d.kind, FILM_KINDS) }) };
        }),
        ...(none(body.kinds) ? {} : { kinds: (() => { const k = object(body.kinds);
            return Object.fromEntries([...FILM_KINDS, 'stock', 'goal'].filter(name => name !== 'old' || !none(k.old)).map(name => [name, count(k[name])])); })() }),
        videoQuota: maybe(body.videoQuota, cleanQuota),
        reconcile: maybe(body.reconcile, r => ({ at: time(object(r).at), days: list(r.days, 31, day => {
            object(day);
            return { date: match(day.date, DAY_RE), recorded: count(day.recorded), onCard: maybe(day.onCard, count), reported: maybe(day.reported, count),
                uploaded: count(day.uploaded), reportedUploaded: maybe(day.reportedUploaded, count), diff: count(day.diff),
                open: maybe(day.open, count), why: maybe(day.why, v => text(v, 300)) };
        }) })),
    };
}

// query: (sql, args) => rows holder, so the read-only connection of /hub/data can use it as well.
// → { generatedAt, deliveries, videoQuota, reconcile, at, ingestedAt } or null.
async function readLine(query) {
    let row;
    try { row = (await query(`SELECT payload, at FROM ${TABLE} WHERE kind = $1 ORDER BY id DESC LIMIT 1`, [KIND])).rows[0]; }
    catch (error) {
        if (error.code === '42P01' || /relation "[^"]+" does not exist/.test(error.message)) return null; // nothing was ever pushed
        throw error;
    }
    return row ? { generatedAt: new Date(row.payload.at).toISOString(), ...row.payload, ingestedAt: new Date(row.at).getTime() } : null;
}

module.exports = { KIND, TABLE, BODY_MAX, cleanVideoLine, readLine };
