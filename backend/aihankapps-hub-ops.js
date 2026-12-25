'use strict';

// 營運摘要 (看板 #50, G2): what the duty muse can see without asking the Mac — every muse's usage from
// the snapshot the hub already keeps, plus listing pace / verifier / Dot / schedules pushed in by the
// Mac work console (console passcode only). Readers: administrator session, commander, console and the
// current seat holder; other muse, a former holder and dot get 403. No new keys: passcodes and the
// administrator session as elsewhere, holder from the commander seat.
//
// Ingest bodies (Mac console, POST /ops/ingest/<kind>, console passcode only, ≤64KB):
//   listing-pace { platforms: [{ platform, last1h, last6h, last24h, lastRunAt }] }
//   verifier     { at, passed, failed, reasons: [string] }
//   dot          { jobs: [{ title, status, at, reply }] }        (latest 3 kept, reply clipped 300)
//   schedules    { schedules: [{ muse, name, enabled, lastRunAt }] }
// Times are epoch milliseconds. Only the latest payload per kind is shown; rows older than 24h are
// deleted on write. Every string is control-stripped and secret-masked before it is stored.

const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const commander = require('./aihankapps-hub-commander');

const OPS_TABLE = 'aihankapps_hub_ops_ingest';
const KINDS = ['listing-pace', 'verifier', 'dot', 'schedules'];
const BODY_MAX = '64kb';
const KEEP_MS = 24 * 3600000;
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${OPS_TABLE} (
        id BIGSERIAL PRIMARY KEY, kind TEXT NOT NULL, payload JSONB NOT NULL,
        at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_ops_ingest_kind ON ${OPS_TABLE} (kind, id DESC)`,
];

const errors = new Map(Object.entries({
    OPS_UNAUTHORIZED: 401, OPS_FORBIDDEN: 403, OPS_NOT_FOUND: 404, OPS_SHAPE: 400,
}));
function fail(code) { throw Object.assign(new Error(code), { code, status: errors.get(code) }); }

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
function cleanString(value, max) {
    if (typeof value !== 'string') fail('OPS_SHAPE');
    return commander.maskSecrets(value.replace(CONTROL, ' ')).trim().slice(0, max);
}
function cleanCount(value) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 1000000) fail('OPS_SHAPE');
    return value;
}
function cleanTime(value) {
    if (value === null || value === undefined) return null;
    if (!Number.isSafeInteger(value) || value < 0) fail('OPS_SHAPE');
    return value;
}
function shape(body, names) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !names.includes(k))) fail('OPS_SHAPE');
}
function cleanList(value, max, clean) {
    if (!Array.isArray(value) || value.length > max) fail('OPS_SHAPE');
    return value.map(clean);
}

const CLEANERS = Object.assign(Object.create(null), {
    'listing-pace': body => {
        shape(body, ['platforms']);
        return { platforms: cleanList(body.platforms, 20, row => {
            shape(row, ['platform', 'last1h', 'last6h', 'last24h', 'lastRunAt']);
            return { platform: cleanString(row.platform, 40), last1h: cleanCount(row.last1h),
                last6h: cleanCount(row.last6h), last24h: cleanCount(row.last24h), lastRunAt: cleanTime(row.lastRunAt) };
        }) };
    },
    verifier: body => {
        shape(body, ['at', 'passed', 'failed', 'reasons']);
        return { at: cleanTime(body.at), passed: cleanCount(body.passed), failed: cleanCount(body.failed),
            reasons: cleanList(body.reasons ?? [], 20, reason => cleanString(reason, 200)) };
    },
    dot: body => {
        shape(body, ['jobs']);
        return { jobs: cleanList(body.jobs, 3, row => {
            shape(row, ['title', 'status', 'at', 'reply']);
            return { title: cleanString(row.title, 200), status: cleanString(row.status, 40),
                at: cleanTime(row.at), reply: cleanString(row.reply ?? '', 300) };
        }) };
    },
    schedules: body => {
        shape(body, ['schedules']);
        return { schedules: cleanList(body.schedules, 100, row => {
            shape(row, ['muse', 'name', 'enabled', 'lastRunAt']);
            if (!mailbox.MUSE_IDS.includes(row.muse) || typeof row.enabled !== 'boolean') fail('OPS_SHAPE');
            return { muse: row.muse, name: cleanString(row.name, 120), enabled: row.enabled,
                lastRunAt: cleanTime(row.lastRunAt) };
        }) };
    },
});

// ---- storage ----------------------------------------------------------------------------------------------------
const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
    if (!preparations.has(pool)) {
        const promise = (async () => { for (const sql of SCHEMA) await pool.query(sql); })()
            .catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}
const isoMs = date => (date == null ? null : new Date(date).getTime());

async function ingest(pool, actor, kind, body, { now = Date.now } = {}) {
    if (actor !== 'console') fail('OPS_FORBIDDEN');
    if (!Object.hasOwn(CLEANERS, kind)) fail('OPS_NOT_FOUND');
    const payload = CLEANERS[kind](body);
    await prepare(pool);
    const row = (await pool.query(`INSERT INTO ${OPS_TABLE} (kind, payload, at) VALUES ($1, $2::jsonb, $3) RETURNING *`,
        [kind, JSON.stringify(payload), new Date(now())])).rows[0];
    // Keep the latest per kind plus the last 24 hours; older rows go on every write.
    await pool.query(`DELETE FROM ${OPS_TABLE} WHERE at < $1 AND id NOT IN (SELECT MAX(id) FROM ${OPS_TABLE} GROUP BY kind)`, [new Date(now() - KEEP_MS)]);
    return { kind, at: isoMs(row.at) };
}

// Usage for every muse from the agents snapshot the hub already stores (same source as the seat
// eligibility check); reset/extra fields pass through only when the snapshot carries them.
async function usageSummary(pool) {
    try {
        const row = (await pool.query("SELECT detail, collected_at FROM aihankapps_hub_sources WHERE id = 'agents'")).rows[0];
        const nodes = row && row.detail && row.detail.agents && row.detail.agents.nodes;
        if (!Array.isArray(nodes)) return { collectedAt: null, muses: [] };
        const muses = [];
        for (const id of mailbox.MUSE_IDS) {
            const node = nodes.find(n => n && (n.label === id || n.id === id));
            if (!node || !node.usage || typeof node.usage.leftPct !== 'number') continue;
            const reset = node.usage.resetAt ?? node.usage.resetDate ?? null;
            muses.push({ id, leftPct: node.usage.leftPct,
                resetAt: typeof reset === 'number' ? reset : (reset ? isoMs(reset) : null),
                extraLeft: typeof node.usage.extraLeft === 'number' ? node.usage.extraLeft : null });
        }
        return { collectedAt: isoMs(row.collected_at), muses };
    } catch (_) { return { collectedAt: null, muses: [] }; }
}

async function summary(pool, actor, { now = Date.now } = {}) {
    const holder = await commander.currentHolder(pool);
    if (!['admin', 'commander', 'console'].includes(actor) && actor !== holder) fail('OPS_FORBIDDEN');
    await prepare(pool);
    const latest = {};
    for (const kind of KINDS) {
        const row = (await pool.query(`SELECT payload, at FROM ${OPS_TABLE} WHERE kind = $1 ORDER BY id DESC LIMIT 1`,
            [kind])).rows[0];
        latest[kind] = row ? { ...row.payload, ingestedAt: isoMs(row.at) } : null;
    }
    return {
        holder, at: now(), usage: await usageSummary(pool),
        listingPace: latest['listing-pace'], verifier: latest.verifier,
        dot: latest.dot, schedules: latest.schedules,
    };
}

// ---- routes -----------------------------------------------------------------------------------------------------
function mount(router, { getPool, secret, isAdmin, sessionIdentity, isReady = () => true, version = mailbox.versionOf(), disabled = mailbox.disabledOf(), now = Date.now, log = console } = {}) {
    const api = express.Router();
    const parseJson = express.json({ limit: BODY_MAX });
    const reply = (res, status, error) => res.status(status).json({ success: false, error });
    const guard = work => async (req, res, next) => {
        try { return await work(req, res, next); }
        catch (error) {
            if (errors.has(error.code) && error.status === errors.get(error.code)) {
                return res.status(error.status).json({ success: false, error: error.code });
            }
            log.error('[AiHankAppsHub] ops request failed');
            return reply(res, 503, 'OPS_UNAVAILABLE');
        }
    };
    const auth = guard(async (req, res, next) => {
        const header = req.get('authorization');
        const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
        const actor = (match && mailbox.identify(secret, match[1], { version, disabled }))
            || (typeof sessionIdentity === 'function' ? sessionIdentity(req) : null);
        if (actor) req.opsActor = actor;
        else if (await isAdmin?.(req)) req.opsActor = 'admin';
        else fail('OPS_UNAUTHORIZED');
        if (!isReady()) return reply(res, 503, 'OPS_UNAVAILABLE');
        return next();
    });
    const json = (req, res, next) => parseJson(req, res, error => {
        if (error) return reply(res, error.type === 'entity.too.large' ? 413 : 400, 'OPS_SHAPE');
        return next();
    });
    api.use('/ops', auth, json);
    api.get('/ops/summary', guard(async (req, res) => res.json({ success: true,
        summary: await summary(getPool(), req.opsActor, { now }) })));
    api.post('/ops/ingest/:kind', guard(async (req, res) => res.status(201).json({ success: true,
        ...(await ingest(getPool(), req.opsActor, req.params.kind, req.body, { now })) })));
    router.use('/', api);
}

module.exports = { SCHEMA, KINDS, BODY_MAX, prepare, ingest, summary, mount };
