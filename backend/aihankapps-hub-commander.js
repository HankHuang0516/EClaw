'use strict';

// 總指揮席位 (看板 #38, 2026-12-15): any eligible muse can sit in the commander seat. Spec: qa-playbook
// commander/seat docs/commander/SPEC.md v1 (+v1.1, v1.2 executor alignment). This module is the hub side only (§2): the seat row,
// the command queue the Mac executor drains, and the review records its merge checks read. Endpoint names,
// fields and status codes follow the spec; the executor and handbook live elsewhere.
//
// Safety shape: the switch starts OFF (rollout §7: switch off first, rehearse with a fake holder), verbs are
// a fixed whitelist with per-verb argument checks (no arbitrary command), hourly caps bound a runaway holder,
// and result output is length-capped and secret-masked on the server before it is stored. The seat holder
// gains the commander's board powers (see aihankapps-hub-tasks.js) but cannot change anyone's permissions
// or flip the switch — only the administrator session flips it.

const crypto = require('crypto');
const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const inbox = require('./aihankapps-hub-inbox');

const SEAT_TABLE = 'aihankapps_hub_commander_seat';
const COMMAND_TABLE = 'aihankapps_hub_commands';
const REVIEW_TABLE = 'aihankapps_hub_reviews';
const READ_TABLE = 'aihankapps_hub_commander_handbook_reads';
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${SEAT_TABLE} (
        id INT PRIMARY KEY CHECK (id = 1), holder TEXT, since TIMESTAMPTZ, by TEXT,
        handbook_version INT, version INT NOT NULL DEFAULT 0,
        commands_enabled BOOLEAN NOT NULL DEFAULT FALSE)`,
    `INSERT INTO ${SEAT_TABLE} (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
    `CREATE TABLE IF NOT EXISTS ${COMMAND_TABLE} (
        id BIGSERIAL PRIMARY KEY, verb TEXT NOT NULL, args JSONB NOT NULL,
        state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'done', 'refused', 'failed')),
        requested_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        output TEXT, completed_at TIMESTAMPTZ)`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_commands_state ON ${COMMAND_TABLE} (state, id)`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_commands_created ON ${COMMAND_TABLE} (created_at DESC)`,
    `CREATE TABLE IF NOT EXISTS ${REVIEW_TABLE} (
        id BIGSERIAL PRIMARY KEY, repo TEXT NOT NULL, pr INT NOT NULL, head TEXT NOT NULL,
        verdict TEXT NOT NULL CHECK (verdict IN ('ship', 'fix')), note TEXT,
        reviewer TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_reviews_pr ON ${REVIEW_TABLE} (repo, pr, id DESC)`,
    `CREATE TABLE IF NOT EXISTS ${READ_TABLE} (
        muse TEXT PRIMARY KEY, version INT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
];

// §1 eligibility: muse-1…30, not disabled, weekly left ≥30% or extra tokens ≥1e9, from the usage snapshot
// the hub already keeps (agents source detail). Unreadable usage refuses — never guess someone eligible.
const MIN_LEFT_PCT = 30;
const MIN_EXTRA_LEFT = 1_000_000_000;
const HOUR_MS = 3600000;
const LIMITS = { total: 30, deploy: 4, merge: 6, paceKick: 2 };
const OUTPUT_MAX = 4000;
const MERGE_REPOS = ['HankHuang0516/EClaw', 'HankHuang0516/chinesewords-web', 'HankHuang0516/qa-playbook'];

const errors = new Map(Object.entries({
    COMMANDER_UNAUTHORIZED: 401, COMMANDER_FORBIDDEN: 403, COMMANDER_NOT_FOUND: 404,
    COMMANDER_SHAPE: 400, COMMANDER_SECRET: 400, COMMANDER_INELIGIBLE: 409,
    COMMANDER_CONFLICT: 409, COMMANDER_RATE_LIMIT: 429, COMMANDS_DISABLED: 423,
}));
function fail(code) { throw Object.assign(new Error(code), { code, status: errors.get(code) }); }

const isMuse = actor => mailbox.MUSE_IDS.includes(actor);
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const secretPattern = /(?:\bsk-|\bghp_|\bgithub_pat_|\bwmcp_)[A-Za-z0-9_-]+|\bBearer\s+[A-Za-z0-9._~+\/-]{12,}/i;
function shape(body, names) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !names.includes(k))) fail('COMMANDER_SHAPE');
}
function text(value, { required = false, max }) {
    if ((value === undefined || value === null) && !required) return null;
    if (typeof value !== 'string' || CONTROL.test(value) || value.length > max) fail('COMMANDER_SHAPE');
    if (secretPattern.test(value)) fail('COMMANDER_SECRET');
    const trimmed = value.trim();
    if (required && !trimmed) fail('COMMANDER_SHAPE');
    return trimmed || null;
}
// Result output comes from the executor; mask key-shaped strings before storing or showing them.
function maskSecrets(value) {
    return String(value)
        .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]{8,}/gi, 'Bearer [遮罩]')
        .replace(/\b(?:sk-|ghp_|github_pat_|wmcp_)[A-Za-z0-9_-]+/g, '[遮罩]')
        .replace(/\b[A-Za-z0-9_-]{40,}\b/g, token => (/^[a-f0-9]{40}$/i.test(token) ? token : '[遮罩]'));
}

// ---- command verbs (§3 + v1.1 console.pending / escalate; board.list is deliberately not a verb) ----
const museArg = args => {
    shape(args, ['to']);
    if (!isMuse(args.to)) fail('COMMANDER_SHAPE');
    return { to: args.to };
};
const noArgs = args => { shape(args ?? {}, []); return {}; };
const VERBS = {
    'muse.send': args => {
        shape(args, ['to', 'text']);
        if (!isMuse(args.to)) fail('COMMANDER_SHAPE');
        return { to: args.to, text: text(args.text, { required: true, max: 2000 }) };
    },
    'muse.wake': museArg,
    'muse.status': museArg,
    'dot.send': args => {
        shape(args, ['title', 'text']);
        return { title: text(args.title, { required: true, max: 80 }), text: text(args.text, { required: true, max: 4000 }) };
    },
    'dot.result': args => {
        shape(args, ['run']);
        if (typeof args.run !== 'string' || !/^[A-Za-z0-9._-]{1,100}$/.test(args.run)) fail('COMMANDER_SHAPE');
        return { run: args.run };
    },
    'pace.report': noArgs,
    'pace.kick': noArgs,
    'verifier.latest': noArgs,
    'console.pending': noArgs,
    'kids.deploy': args => {
        shape(args, ['app', 'branch']);
        if (!['chinesewords', 'bpmf'].includes(args.app)) fail('COMMANDER_SHAPE');
        if (typeof args.branch !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(args.branch) || args.branch.includes('..')) fail('COMMANDER_SHAPE');
        return { app: args.app, branch: args.branch };
    },
    'pr.merge': args => {
        shape(args, ['repo', 'number', 'head']);
        if (!MERGE_REPOS.includes(args.repo)) fail('COMMANDER_SHAPE');
        if (!Number.isSafeInteger(args.number) || args.number < 1) fail('COMMANDER_SHAPE');
        if (typeof args.head !== 'string' || !/^[0-9a-f]{9}$/i.test(args.head)) fail('COMMANDER_SHAPE');
        return { repo: args.repo, number: args.number, head: args.head.toLowerCase() };
    },
    escalate: args => {
        shape(args, ['text']);
        return { text: text(args.text, { required: true, max: 500 }) };
    },
};
function validateCommand(body) {
    shape(body, ['verb', 'args']);
    const check = VERBS[body.verb];
    if (!check) fail('COMMANDER_SHAPE');
    return { verb: body.verb, args: check(body.args ?? {}) };
}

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

async function seatRow(pool) {
    await prepare(pool);
    return (await pool.query(`SELECT * FROM ${SEAT_TABLE} WHERE id = 1`)).rows[0] ||
        { holder: null, since: null, by: null, handbook_version: null, version: 0, commands_enabled: false };
}
async function currentHolder(pool) {
    try { return (await seatRow(pool)).holder || null; } catch (_) { return null; }
}
// Usage for one muse from the agents snapshot the hub already stores; null when it cannot be read.
async function usageOf(pool, muse) {
    try {
        const row = (await pool.query("SELECT detail FROM aihankapps_hub_sources WHERE id = 'agents'")).rows[0];
        const nodes = row && row.detail && row.detail.agents && row.detail.agents.nodes;
        if (!Array.isArray(nodes)) return null;
        const node = nodes.find(n => n && (n.label === muse || n.id === muse));
        if (!node || !node.usage || typeof node.usage.leftPct !== 'number') return null;
        return { leftPct: node.usage.leftPct, extraLeft: typeof node.usage.extraLeft === 'number' ? node.usage.extraLeft : null };
    } catch (_) { return null; }
}
function eligible(usage) {
    return !!usage && (usage.leftPct >= MIN_LEFT_PCT || (usage.extraLeft !== null && usage.extraLeft >= MIN_EXTRA_LEFT));
}
async function presentSeat(pool, row) {
    const usage = row.holder ? await usageOf(pool, row.holder) : null;
    return {
        holder: row.holder || null, since: isoMs(row.since), by: row.by || null,
        handbookVersion: row.handbook_version ?? null, version: row.version,
        commandsEnabled: row.commands_enabled === true,
        eligible: row.holder ? eligible(usage) : null, usage,
    };
}

async function setSeat(pool, actor, body, { now = Date.now, disabled = new Set() } = {}) {
    shape(body, ['to', 'note']);
    text(body.note, { max: 500 });
    const row = await seatRow(pool);
    if (!['admin', 'commander'].includes(actor) && actor !== row.holder) fail('COMMANDER_FORBIDDEN');
    const to = body.to ?? null;
    let handbookVersion = null;
    if (to !== null) {
        if (!isMuse(to) || disabled.has(to)) fail('COMMANDER_INELIGIBLE');
        if (!eligible(await usageOf(pool, to))) fail('COMMANDER_INELIGIBLE');
        const read = (await pool.query(`SELECT version FROM ${READ_TABLE} WHERE muse = $1`, [to])).rows[0];
        handbookVersion = read ? read.version : null;
    }
    const updated = (await pool.query(`UPDATE ${SEAT_TABLE} SET holder = $1, since = $2, by = $3,
        handbook_version = $4, version = version + 1 WHERE id = 1 RETURNING *`,
    [to, to ? new Date(now()) : null, actor, handbookVersion])).rows[0];
    return presentSeat(pool, updated);
}

async function markHandbook(pool, actor, body) {
    if (!isMuse(actor)) fail('COMMANDER_FORBIDDEN');
    shape(body, ['version']);
    if (!Number.isSafeInteger(body.version) || body.version < 1 || body.version > 999) fail('COMMANDER_SHAPE');
    await prepare(pool);
    const read = (await pool.query(`INSERT INTO ${READ_TABLE} (muse, version) VALUES ($1, $2)
        ON CONFLICT (muse) DO UPDATE SET version = GREATEST(${READ_TABLE}.version, EXCLUDED.version), at = NOW()
        RETURNING muse, version`, [actor, body.version])).rows[0];
    await pool.query(`UPDATE ${SEAT_TABLE} SET handbook_version = GREATEST(COALESCE(handbook_version, 0), $2)
        WHERE id = 1 AND holder = $1 RETURNING *`, [actor, read.version]);
    return { muse: actor, version: read.version };
}

async function setSwitch(pool, actor, body) {
    if (actor !== 'admin') fail('COMMANDER_FORBIDDEN');
    shape(body, ['enabled']);
    if (typeof body.enabled !== 'boolean') fail('COMMANDER_SHAPE');
    await prepare(pool);
    const row = (await pool.query(`UPDATE ${SEAT_TABLE} SET commands_enabled = $1 WHERE id = 1 RETURNING *`,
        [body.enabled])).rows[0];
    return presentSeat(pool, row);
}

// v1.2 executor fields, exactly: { id, verb, args, by, createdAt, state, output }.
function presentCommand(row) {
    return {
        id: Number(row.id), verb: row.verb, args: row.args, by: row.requested_by,
        createdAt: isoMs(row.created_at), state: row.state, output: row.output ?? null,
    };
}
// Only an explicit true opens the queue; an unreadable seat row counts as off (v1.2).
async function commandsEnabled(pool) {
    try { return (await seatRow(pool)).commands_enabled === true; } catch (_) { return false; }
}

async function createCommand(pool, actor, body, { now = Date.now } = {}) {
    const input = validateCommand(body);
    const row = await seatRow(pool);
    if (actor !== 'commander' && actor !== row.holder) fail('COMMANDER_FORBIDDEN');
    if (!(await commandsEnabled(pool))) fail('COMMANDS_DISABLED');
    const counts = (await pool.query(`SELECT verb, COUNT(*)::int AS n FROM ${COMMAND_TABLE}
        WHERE created_at >= $1 GROUP BY verb`, [new Date(now() - HOUR_MS)])).rows;
    const byVerb = Object.fromEntries(counts.map(r => [r.verb, r.n]));
    const total = counts.reduce((sum, r) => sum + r.n, 0);
    if (total >= LIMITS.total ||
        (input.verb === 'kids.deploy' && (byVerb['kids.deploy'] || 0) >= LIMITS.deploy) ||
        (input.verb === 'pr.merge' && (byVerb['pr.merge'] || 0) >= LIMITS.merge) ||
        (input.verb === 'pace.kick' && (byVerb['pace.kick'] || 0) >= LIMITS.paceKick)) fail('COMMANDER_RATE_LIMIT');
    const created = (await pool.query(`INSERT INTO ${COMMAND_TABLE} (verb, args, requested_by, created_at)
        VALUES ($1, $2::jsonb, $3, $4) RETURNING *`,
    [input.verb, JSON.stringify(input.args), actor, new Date(now())])).rows[0];
    return presentCommand(created);
}

async function listCommands(pool, actor, query) {
    await prepare(pool);
    const keys = Object.keys(query);
    if (keys.length === 1 && query.state === 'queued') {
        if (actor !== 'console') fail('COMMANDER_FORBIDDEN');
        const rows = (await pool.query(`SELECT * FROM ${COMMAND_TABLE} WHERE state = $1 ORDER BY id ASC LIMIT 50`,
            ['queued'])).rows;
        return { commands: rows.map(presentCommand), commandsEnabled: await commandsEnabled(pool) };
    }
    if (keys.length === 1 && query.mine === '1') {
        const row = await seatRow(pool);
        if (actor !== 'commander' && actor !== row.holder) fail('COMMANDER_FORBIDDEN');
        const rows = (await pool.query(`SELECT * FROM ${COMMAND_TABLE} WHERE requested_by = $1
            ORDER BY id DESC LIMIT 50`, [actor])).rows;
        return { commands: rows.map(presentCommand), commandsEnabled: row.commands_enabled === true };
    }
    if (keys.length === 1 && query.recent === '50') {
        if (actor !== 'admin') fail('COMMANDER_FORBIDDEN');
        const rows = (await pool.query(`SELECT * FROM ${COMMAND_TABLE} ORDER BY id DESC LIMIT 50`)).rows;
        return { commands: rows.map(presentCommand), commandsEnabled: await commandsEnabled(pool) };
    }
    fail('COMMANDER_SHAPE');
}

async function commandResult(pool, actor, id, body, { now = Date.now } = {}) {
    if (actor !== 'console') fail('COMMANDER_FORBIDDEN');
    shape(body, ['state', 'output']);
    if (!['done', 'refused', 'failed'].includes(body.state)) fail('COMMANDER_SHAPE');
    if (typeof body.output !== 'string' || body.output.length > OUTPUT_MAX || CONTROL.test(body.output)) fail('COMMANDER_SHAPE');
    await prepare(pool);
    const updated = (await pool.query(`UPDATE ${COMMAND_TABLE} SET state = $2, output = $3, completed_at = $4
        WHERE id = $1 AND state = 'queued' RETURNING *`,
    [id, body.state, maskSecrets(body.output), new Date(now())])).rows[0];
    if (!updated) {
        const exists = (await pool.query(`SELECT 1 FROM ${COMMAND_TABLE} WHERE id = $1`, [id])).rows[0];
        fail(exists ? 'COMMANDER_CONFLICT' : 'COMMANDER_NOT_FOUND');
    }
    return presentCommand(updated);
}

function presentReview(row) {
    return {
        id: Number(row.id), repo: row.repo, pr: row.pr, head: row.head, verdict: row.verdict,
        note: row.note ?? null, by: row.reviewer, createdAt: isoMs(row.created_at),
    };
}
async function createReview(pool, actor, body, { now = Date.now } = {}) {
    if (!isMuse(actor) && actor !== 'commander') fail('COMMANDER_FORBIDDEN');
    shape(body, ['repo', 'pr', 'head', 'verdict', 'note']);
    if (typeof body.repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(body.repo)) fail('COMMANDER_SHAPE');
    if (!Number.isSafeInteger(body.pr) || body.pr < 1) fail('COMMANDER_SHAPE');
    if (typeof body.head !== 'string' || !/^[0-9a-f]{40}$/i.test(body.head)) fail('COMMANDER_SHAPE'); // full SHA (v1.2); executor compares
    if (!['ship', 'fix'].includes(body.verdict)) fail('COMMANDER_SHAPE');
    const note = text(body.note, { max: 2000 });
    await prepare(pool);
    const created = (await pool.query(`INSERT INTO ${REVIEW_TABLE} (repo, pr, head, verdict, note, reviewer, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [body.repo, body.pr, body.head.toLowerCase(), body.verdict, note, actor, new Date(now())])).rows[0];
    return presentReview(created);
}
async function listReviews(pool, actor, query) {
    const row = await seatRow(pool);
    if (!['console', 'commander', 'admin'].includes(actor) && actor !== row.holder) fail('COMMANDER_FORBIDDEN');
    const pr = Number(query.pr);
    if (typeof query.repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(query.repo) ||
        !Number.isSafeInteger(pr) || pr < 1 || Object.keys(query).some(k => !['repo', 'pr'].includes(k))) fail('COMMANDER_SHAPE');
    const rows = (await pool.query(`SELECT * FROM ${REVIEW_TABLE} WHERE repo = $1 AND pr = $2
        ORDER BY id DESC`, [query.repo, pr])).rows; // every record for the PR; the executor matches head
    return rows.map(presentReview);
}

// v1.2 escalate sink: POST /alerts (kind commander-escalate). Holder, commander or console write; the text is
// secret-masked on the server and lands as a standalone "human" hub alert (aihankapps_hub_notes), the same
// severe-alert channel the alert schedule uses, so Hank and the patrol both see it.
async function createEscalation(pool, actor, body, { now = Date.now } = {}) {
    const row = await seatRow(pool);
    if (!['commander', 'console'].includes(actor) && actor !== row.holder) fail('COMMANDER_FORBIDDEN');
    shape(body, ['text', 'kind', 'type']);
    const kind = body.kind ?? body.type ?? 'commander-escalate';
    if (kind !== 'commander-escalate') fail('COMMANDER_SHAPE');
    if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 500 || CONTROL.test(body.text)) fail('COMMANDER_SHAPE');
    const masked = maskSecrets(body.text.trim()).replace(/\b09\d{2}[- ]?\d{3}[- ]?\d{3}\b/g, '[遮罩]');
    const ref = 'human-commander-escalate-' + now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
    await inbox.setNote(pool, { ref, state: 'human', title: '總指揮急件（commander-escalate）',
        note: masked, ask: masked, by: actor, standalone: true });
    return { kind, ref, text: masked, by: actor, createdAt: now() };
}

// ---- routes -----------------------------------------------------------------------------------------------------
function mount(router, { getPool, secret, isAdmin, isReady = () => true, version, disabled, now = Date.now, log = console } = {}) {
    const api = express.Router();
    const parseJson = express.json({ limit: '32kb' });
    const reply = (res, status, error) => res.status(status).json({ success: false, error });
    const guard = work => async (req, res, next) => {
        try { return await work(req, res, next); }
        catch (error) {
            if (errors.has(error.code) && error.status === errors.get(error.code)) return reply(res, error.status, error.code);
            log.error('[AiHankAppsHub] commander seat request failed');
            return reply(res, 503, 'COMMANDER_UNAVAILABLE');
        }
    };
    // Only the commander paths are guarded here; this router shares /api/aihankapps/hub with the rest.
    const auth = guard(async (req, res, next) => {
        const header = req.get('authorization');
        const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
        const actor = match && mailbox.identify(secret, match[1], { version, disabled });
        if (actor) req.commanderActor = actor;
        else if (await isAdmin?.(req)) req.commanderActor = 'admin';
        else fail('COMMANDER_UNAUTHORIZED');
        if (!isReady()) return reply(res, 503, 'COMMANDER_UNAVAILABLE');
        return next();
    });
    const json = (req, res, next) => parseJson(req, res, error => {
        if (error) return reply(res, error.type === 'entity.too.large' ? 413 : 400, 'COMMANDER_SHAPE');
        return next();
    });
    api.use(['/seat', '/commands', '/reviews'], auth, json);
    const idOf = value => {
        const id = Number(value);
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) fail('COMMANDER_NOT_FOUND');
        return id;
    };
    api.get('/seat', guard(async (req, res) => res.json({ success: true, seat: await presentSeat(getPool(), await seatRow(getPool())) })));
    api.post('/seat', guard(async (req, res) => res.json({ success: true,
        seat: await setSeat(getPool(), req.commanderActor, req.body, { now, disabled }) })));
    api.post('/seat/handbook', guard(async (req, res) => res.json({ success: true,
        handbook: await markHandbook(getPool(), req.commanderActor, req.body) })));
    api.post('/seat/switch', guard(async (req, res) => res.json({ success: true,
        seat: await setSwitch(getPool(), req.commanderActor, req.body) })));
    api.post('/commands', guard(async (req, res) => res.status(201).json({ success: true,
        command: await createCommand(getPool(), req.commanderActor, req.body, { now }) })));
    api.get('/commands', guard(async (req, res) => res.json({ success: true,
        ...await listCommands(getPool(), req.commanderActor, req.query) })));
    // POST only: GET /alerts stays the administrator/reader alert list mounted later in aihankapps-hub.js.
    api.post('/alerts', auth, json, guard(async (req, res) => res.status(201).json({ success: true,
        alert: await createEscalation(getPool(), req.commanderActor, req.body, { now }) })));
    api.post('/commands/:id/result', guard(async (req, res) => res.json({ success: true,
        command: await commandResult(getPool(), req.commanderActor, idOf(req.params.id), req.body, { now }) })));
    api.post('/reviews', guard(async (req, res) => res.status(201).json({ success: true,
        review: await createReview(getPool(), req.commanderActor, req.body, { now }) })));
    api.get('/reviews', guard(async (req, res) => res.json({ success: true,
        reviews: await listReviews(getPool(), req.commanderActor, req.query) })));
    router.use('/', api);
}

module.exports = {
    SCHEMA, VERBS, MERGE_REPOS, LIMITS, OUTPUT_MAX, prepare, currentHolder, usageOf, eligible,
    validateCommand, maskSecrets, createEscalation, mount,
};
