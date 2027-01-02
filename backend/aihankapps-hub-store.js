/**
 * AiHankApps 管理中樞 — the numbers the hub keeps itself (Hank, 2026-11-10: "接下來你全部接起來 … 完整接上").
 *
 * 1. Service probes. Once a minute this server asks each back-end's public health URL and records whether it
 *    answered and how long it took: five-minute buckets for 14 days, hourly buckets for 400 days. The URLs are
 *    hard-coded below; nothing from a request can choose a host or a path.
 *
 * 2. Imported back-end numbers. The game servers, Wishlist and other back-ends live in their own projects and
 *    databases, which this server cannot reach. An operator's collector (tools/aihankapps-hub) reads daily counts
 *    inside each back-end's own container and hands them over through the existing deployment channel
 *    (scripts/aihankapps-hub-import.js). There is no HTTP write API, and only counts cross over: no account,
 *    device or message content. The two per-account details (拾光's thUser… and Weesh's wlUser… facts) add a
 *    display name and a masked sign-in address to their counts, and Weesh's relay log (wlRelay… facts, Hank
 *    2026-11-30) carries the relay conversations themselves; AIHANKAPPS_HUB.md says exactly what.
 *
 * Everything lives in four tables of the hub's own (aihankapps_hub_*); no existing table is written.
 */

'use strict';

const DAY_MS = 86400000, HOUR_MS = 3600000, BUCKET_MS = 5 * 60000, TAIPEI_OFFSET_MS = 8 * HOUR_MS;
const RECENT_BUCKETS = 288, DAILY_DAYS = 90;                 // what the page gets: 24 hours of buckets, 90 days of days
const KEEP_BUCKET_DAYS = 14, KEEP_HOUR_DAYS = 400;
const PROBE_TIMEOUT_MS = 10000;
// A service that sleeps when idle can set everyMinutes/timeoutMs and is then asked rarely (2026-12-04);
// since 2026-12-31 none of the services below sleeps, so none sets them. A failed sleeper is retried sooner.
const SLEEPING_RETRY_MIN = 10;
const PROBE_UA = 'aihankapps-hub-probe/1.0 (+https://eclawbot.com/AiHankApps/)';
const MAX_IMPORT_BYTES = 512 * 1024, MAX_SERIES = 200, MAX_VALUES = 800, MAX_FACTS = 200, MAX_FACT_BYTES = 8192;
const { validateAgents, agentCounts, mostlyUnread, withLastRead } = require('./aihankapps-hub-agents');
const IMPORT_SOURCE = /^[a-z][a-z0-9-]{1,30}$/, FACT_KEY = /^[a-z][a-zA-Z0-9]{1,40}$/, ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
// Daily series a collector may hand over. The page knows each of these by name.
const IMPORT_METRICS = ['newUsers', 'activeUsers', 'plays', 'purchases', 'purchaseTwd', 'messages', 'listings', 'mailSent', 'mailClaimed', 'aiUses', 'netInMb', 'netOutMb'];
// Fixed enum values in the inspected Stray Map contracts, not free text from source posts.
const STRAY_TYPES = new Set(('cat dog bird rabbit hamster guinea_pig mouse rat ferret fox raccoon squirrel hedgehog bat turtle snake lizard frog deer boar goat sheep pig horse donkey cow monkey otter skunk badger bear kangaroo camel alpaca fish tropical_fish blowfish shark dolphin whale seal sea_lion octopus squid jellyfish crab lobster shrimp seahorse starfish crocodile other').split(' '));
const STRAY_STATUSES = new Set(['recently_seen', 'not_seen_recently', 'cared_for', 'adopted', 'hospitalized', 'deceased', 'unknown']);
// Per-service resources from the Railway collector (2026-11-11): traffic, CPU, memory, space, latest deployment.
const MAX_INFRA = 80, INFRA_FIELDS = ['netInMb', 'netOutMb', 'cpu', 'memMb'];
const DOWN_STATES = ['FAILED', 'CRASHED', 'EXITED', 'MISSING'];
const DEPLOY_STATES = ['SUCCESS', 'FAILED', 'CRASHED', 'BUILDING', 'DEPLOYING', 'INITIALIZING', 'QUEUED', 'WAITING', 'REMOVED', 'REMOVING', 'SLEEPING', 'SKIPPED',
    'EXITED', 'MISSING'];    // a service that should be running and is not: it ended by itself or was stopped / nothing says why
const SERVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isOk = body => !!body && body.ok === true;
const text = (value, max) => (typeof value === 'string' && value ? value.slice(0, max) : null);
// `healthy` judges the JSON the service's own health route gives; without it, answering 200 is enough.
// `sameHost`: asked without leaving the machine this server runs on, so a broken line out never explains its silence.
const SERVICES = [
    { id: 'eclaw', name: 'EClaw 主站', apps: ['eclawbot', 'dreambuddy'], url: 'https://eclawbot.com/api/health', sameHost: true, healthy: body => !!body && body.status === 'ok', info: body => text(body.build, 40) },
    { id: 'wishlist', name: 'Wishlist.ai', apps: ['weesh'], url: 'https://wishlist.eclawbot.com/', sameHost: true },
    { id: 'rebound', name: 'REBOUND 遊戲伺服器', apps: ['rebound'], url: 'https://rebound-api.eclawbot.com/health', healthy: isOk },
    { id: 'summit', name: '活字戰紀對戰伺服器', apps: ['typeforge-twin-cities', 'summit-battle'], url: 'https://summit-api.eclawbot.com/health', healthy: isOk, info: body => text(body.version, 40) },
    { id: 'leaderboard', name: '雙城烽火排行榜', apps: ['typeforge-twin-cities'], url: 'https://leaderboard-api.eclawbot.com/health', healthy: isOk },
    { id: 'timehut', name: '時光相簿後台', apps: ['timehut'], url: 'https://timehut.eclawbot.com/health', healthy: body => !!body && body.status === 'ok', info: body => text(body.version, 40) },
    // The same address twice since 2027-01-01, when the album moved: the old address only forwards now. Both IDs stay so that
    // history and alert rules keep working; they go down together.
    { id: 'timehut-public', name: '時光相簿新網址', apps: ['timehut'], url: 'https://timehut.eclawbot.com/health', healthy: body => !!body && body.status === 'ok', info: body => text(body.version, 40) },
    { id: 'monitor', name: 'AI worker 監控', apps: [], url: 'https://minimax-monitor.eclawbot.com/api/monitor/public/status', healthy: body => !!body && Array.isArray(body.workers), info: body => text(body.version, 40) },
];

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_probes (
        service TEXT NOT NULL, step CHAR(1) NOT NULL CHECK (step IN ('q', 'h')), at TIMESTAMPTZ NOT NULL,
        checks INTEGER NOT NULL, failures INTEGER NOT NULL, ms_total DOUBLE PRECISION NOT NULL, ms_peak DOUBLE PRECISION NOT NULL,
        PRIMARY KEY (service, step, at))`,
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_daily (
        app_id TEXT NOT NULL, metric TEXT NOT NULL, day DATE NOT NULL, value DOUBLE PRECISION NOT NULL CHECK (value >= 0), source TEXT NOT NULL,
        PRIMARY KEY (app_id, metric, day))`,
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_facts (
        app_id TEXT NOT NULL, key TEXT NOT NULL, value JSONB NOT NULL, source TEXT NOT NULL, observed_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (app_id, key))`,
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_sources (
        id TEXT PRIMARY KEY, collected_at TIMESTAMPTZ NOT NULL, imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), detail JSONB NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_infra (
        id TEXT PRIMARY KEY, source TEXT NOT NULL, value JSONB NOT NULL, observed_at TIMESTAMPTZ NOT NULL)`,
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

const dayIndex = iso => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY_MS);
const isoDay = index => new Date(index * DAY_MS).toISOString().slice(0, 10);
const round = (value, digits) => { const f = 10 ** digits; return Math.round(value * f) / f; };

// ---- probes -----------------------------------------------------------------------------------------------------------
async function probeOne(service, { fetchImpl = fetch, now = Date.now } = {}) {
    const at = now();
    try {
        const response = await fetchImpl(service.url, { headers: { 'User-Agent': PROBE_UA, Accept: 'application/json, text/html;q=0.5' }, redirect: 'manual', signal: AbortSignal.timeout(service.timeoutMs || PROBE_TIMEOUT_MS) });
        let ok = response.status === 200, info = null;
        if (ok && service.healthy) {
            let body = null;
            try { body = await response.json(); } catch (_) { body = null; }
            ok = !!service.healthy(body);
            if (ok && service.info) info = service.info(body);
        } else if (response.body && typeof response.body.cancel === 'function') {
            Promise.resolve(response.body.cancel()).catch(() => {});       // a page's body is not needed
        }
        return { id: service.id, ok, status: response.status, ms: Math.max(0, now() - at), at, info };
    } catch (error) {
        return { id: service.id, ok: false, status: 0, ms: Math.max(0, now() - at), at, info: null };
    }
}

// ---- is it the service, or the line out of this machine? (2026-12-31) ------------------------------------------------
// That night the line out dropped everything towards one network for thirteen minutes while others were fine; two healthy
// back-ends were reported as not answering, severe. So when a back-end gives no answer at all, two well-known sites on
// each network are asked too. Any status they give means the line works; a network on which neither answers is broken.
// A back-end that does answer, whatever its status, was reached: that is never the line. A back-end is put down to the
// line while more than half of its last LINE_ROUNDS checks saw the line broken, and never once it was already down for
// DOWN_AFTER_MS with the line working, so a real outage is not hidden by a line fault that comes later.
const LINE_CONTROLS = [['https://www.cloudflare.com/cdn-cgi/trace', 'https://one.one.one.one/cdn-cgi/trace'], ['https://www.google.com/generate_204', 'https://www.gstatic.com/generate_204']];
const LINE_ID = '_line', LINE_TIMEOUT_MS = 5000, LINE_ROUNDS = 3, DOWN_AFTER_MS = 90 * 1000;
async function lineBroken({ fetchImpl = fetch } = {}) {
    const answers = async url => {
        try {
            const response = await fetchImpl(url, { headers: { 'User-Agent': PROBE_UA }, redirect: 'manual', signal: AbortSignal.timeout(LINE_TIMEOUT_MS) });
            if (response.body && typeof response.body.cancel === 'function') Promise.resolve(response.body.cancel()).catch(() => {});
            return true;
        } catch (_) { return false; }
    };
    const networks = await Promise.all(LINE_CONTROLS.map(urls => Promise.all(urls.map(answers))));
    return networks.some(sites => sites.every(ok => !ok));
}
const mayBeLine = (service, r) => !r.ok && !r.status && !service.sameHost;
const mostlyLine = rounds => rounds.filter(Boolean).length * 2 > rounds.length;

function createProbes({ getPool, fetchImpl, now = Date.now, services = SERVICES }) {
    const latest = new Map(), runs = new Map();
    let running = false, scheduled = null, lastError = '';
    async function store(results) {
        const pool = getPool();
        await prepare(pool);
        const cols = [[], [], [], [], [], [], []];
        for (const r of results) {
            for (const [step, size] of [['q', BUCKET_MS], ['h', HOUR_MS]]) {
                [r.id, step, new Date(Math.floor(r.at / size) * size), 1, r.ok ? 0 : 1, r.ok ? r.ms : 0, r.ok ? r.ms : 0].forEach((v, i) => cols[i].push(v));
            }
        }
        await pool.query(`INSERT INTO aihankapps_hub_probes (service, step, at, checks, failures, ms_total, ms_peak)
            SELECT * FROM UNNEST($1::text[], $2::text[], $3::timestamptz[], $4::int[], $5::int[], $6::float8[], $7::float8[])
            ON CONFLICT (service, step, at) DO UPDATE SET checks = aihankapps_hub_probes.checks + EXCLUDED.checks,
                failures = aihankapps_hub_probes.failures + EXCLUDED.failures, ms_total = aihankapps_hub_probes.ms_total + EXCLUDED.ms_total,
                ms_peak = GREATEST(aihankapps_hub_probes.ms_peak, EXCLUDED.ms_peak)`, cols);
    }
    // A sleeping back-end is asked again once its last answer is older than its interval; one that failed, ten minutes on.
    const due = service => {
        const last = service.everyMinutes && latest.get(service.id);
        return !last || now() - last.at >= (last.ok ? service.everyMinutes : SLEEPING_RETRY_MIN) * 60000;
    };
    // After a start the last good answer of a sleeping back-end comes from the record (to its five minutes; the version
    // it gave is not recorded). Without one, with a failed one, or when the record cannot be read, it is asked.
    let recalled = false;
    async function recall() {
        if (recalled) return;
        recalled = true;
        const sleepers = services.filter(s => s.everyMinutes);
        if (!sleepers.length) return;
        try {
            const pool = getPool();
            await prepare(pool);
            const since = new Date(now() - Math.max(...sleepers.map(s => s.everyMinutes)) * 60000);
            const { rows } = await pool.query(`SELECT DISTINCT ON (service) service, at, checks, failures, ms_total FROM aihankapps_hub_probes
                WHERE step = 'q' AND service = ANY($1::text[]) AND at >= $2 ORDER BY service, at DESC`, [sleepers.map(s => s.id), since]);
            for (const row of rows) {
                if (row.checks > 0 && !row.failures) latest.set(row.service, { id: row.service, ok: true, status: 200, ms: Math.round(row.ms_total / row.checks), at: new Date(row.at).getTime(), info: null });
            }
        } catch (error) { console.error('[AiHankAppsHub] probe recall failed:', error.message); }
    }
    // One round: ask every service that is due at once, remember the answers, then record them. A database that is
    // not ready costs the record, not the answer the page shows.
    async function run() {
        if (running) return null;
        running = true;
        try {
            await recall();
            const results = await Promise.all(services.filter(due).map(service => probeOne(service, { fetchImpl, now })));
            if (!results.length) return results;
            // failingSince: the first failed check of the run of failures a service is in. One failed check says little
            // (usually that back-end switching to a new deployment), so the page raises 沒有回應 only once a run has lasted
            // 90 seconds (hub-data.js); the table shows every answer at once, as before.
            const byId = new Map(services.map(s => [s.id, s]));
            const broken = results.some(r => mayBeLine(byId.get(r.id), r)) && await lineBroken({ fetchImpl });
            for (const r of results) {
                const before = latest.get(r.id);
                if (r.ok) { latest.set(r.id, r); runs.delete(r.id); continue; }
                const failingSince = (before && before.failingSince) || r.at, run = runs.get(r.id) || { rounds: [], own: false };
                run.rounds = [...run.rounds, broken && mayBeLine(byId.get(r.id), r)].slice(-LINE_ROUNDS);
                const line = !run.own && mostlyLine(run.rounds);
                if (!line && r.at - failingSince >= DOWN_AFTER_MS) run.own = true;
                runs.set(r.id, run);
                latest.set(r.id, { ...r, failingSince, ...(line ? { line: true } : {}) });
            }
            // The broken line goes on record beside the checks, so that afterwards anyone can tell the two apart.
            const noted = broken ? [...results, { id: LINE_ID, ok: false, status: 0, ms: 0, at: Math.min(...results.map(r => r.at)), info: null }] : results;
            try { await store(noted); lastError = ''; } catch (error) {
                if (error.message !== lastError) console.error('[AiHankAppsHub] probe record failed:', error.message);
                lastError = error.message;
            }
            return results;
        } finally { running = false; }
    }
    async function prune() {
        try {
            const pool = getPool();
            await prepare(pool);
            await pool.query(`DELETE FROM aihankapps_hub_probes WHERE (step = 'q' AND at < NOW() - INTERVAL '${KEEP_BUCKET_DAYS} days') OR (step = 'h' AND at < NOW() - INTERVAL '${KEEP_HOUR_DAYS} days')`);
        } catch (error) { console.error('[AiHankAppsHub] probe prune failed:', error.message); }
    }
    return {
        run, prune,
        // What the page shows as "now": the last answer of each service, or ok: null before the first round.
        latest: () => services.map(s => { const r = latest.get(s.id); return { id: s.id, name: s.name, apps: s.apps, ok: r ? r.ok : null, status: r ? r.status : null, ms: r ? r.ms : null, at: r ? r.at : null, info: r ? r.info : null,
            ...(r && r.failingSince ? { failingSince: r.failingSince } : {}), ...(r && r.line ? { line: true } : {}), ...(s.everyMinutes ? { everyMinutes: s.everyMinutes } : {}) }; }),
        start(options = {}) {
            if (scheduled) return scheduled;
            const cron = options.cron || require('node-cron');
            const jobs = [cron.schedule('* * * * *', () => { run(); }), cron.schedule('23 4 * * *', () => { prune(); })];
            const timer = setTimeout(() => { run(); }, options.firstRunDelayMs === undefined ? 20000 : options.firstRunDelayMs);
            if (timer.unref) timer.unref();
            scheduled = { jobs, stop() { for (const job of jobs) job.stop(); clearTimeout(timer); scheduled = null; } };
            return scheduled;
        },
    };
}

// For the data answer: per service, 24 hours of five-minute buckets and 90 Taipei days. `query` runs inside the
// caller's read-only transaction. A bucket without a check is null (this server was not running), not "down".
async function readProbes(query, nowMs, services = SERVICES) {
    const recentFrom = Math.floor(nowMs / BUCKET_MS) * BUCKET_MS - (RECENT_BUCKETS - 1) * BUCKET_MS;
    const todayIndex = Math.floor((nowMs + TAIPEI_OFFSET_MS) / DAY_MS), firstDay = todayIndex - DAILY_DAYS + 1;
    const recent = (await query("SELECT service, at, checks, failures, ms_total FROM aihankapps_hub_probes WHERE step = 'q' AND at >= $1", [new Date(recentFrom)])).rows;
    const days = (await query(`SELECT service, (at AT TIME ZONE 'Asia/Taipei')::date::text AS day, SUM(checks)::int AS checks, SUM(failures)::int AS failures, SUM(ms_total)::float8 AS ms_total
        FROM aihankapps_hub_probes WHERE step = 'h' AND at >= $1 GROUP BY 1, 2`, [new Date(firstDay * DAY_MS - TAIPEI_OFFSET_MS)])).rows;
    const up = row => (row.checks ? round((row.checks - row.failures) / row.checks * 100, 2) : null);
    const ms = row => (row.checks > row.failures ? Math.round(row.ms_total / (row.checks - row.failures)) : null);
    return services.map(service => {
        const out = { id: service.id, name: service.name, apps: service.apps,
            recent: { from: recentFrom, step: BUCKET_MS, up: new Array(RECENT_BUCKETS).fill(null), ms: new Array(RECENT_BUCKETS).fill(null) },
            daily: { start: isoDay(firstDay), up: new Array(DAILY_DAYS).fill(null), ms: new Array(DAILY_DAYS).fill(null),
                checks: new Array(DAILY_DAYS).fill(null), failures: new Array(DAILY_DAYS).fill(null) } };
        const sum = { checks: 0, failures: 0 };
        for (const row of recent) {
            if (row.service !== service.id) continue;
            const i = Math.round((new Date(row.at).getTime() - recentFrom) / BUCKET_MS);
            if (i < 0 || i >= RECENT_BUCKETS) continue;
            out.recent.up[i] = up(row); out.recent.ms[i] = ms(row);
            sum.checks += row.checks; sum.failures += row.failures;
        }
        out.uptime24h = up(sum);
        const windows = { 7: { checks: 0, failures: 0 }, 30: { checks: 0, failures: 0 }, 90: { checks: 0, failures: 0 } };
        for (const row of days) {
            if (row.service !== service.id || !ISO_DAY.test(row.day)) continue;
            const i = dayIndex(row.day) - firstDay;
            if (i < 0 || i >= DAILY_DAYS) continue;
            out.daily.up[i] = up(row); out.daily.ms[i] = ms(row);
            out.daily.checks[i] = row.checks; out.daily.failures[i] = row.failures;
            for (const span of [7, 30, 90]) if (i >= DAILY_DAYS - span) { windows[span].checks += row.checks; windows[span].failures += row.failures; }
        }
        out.uptime7d = up(windows[7]); out.uptime30d = up(windows[30]); out.uptime90d = up(windows[90]);
        return out;
    });
}

// ---- imported back-end numbers ----------------------------------------------------------------------------------------
function fail(code) { const error = new Error(code); error.code = code; throw error; }

// { schemaVersion: 1, source, collectedAt, series: [{ app, metric, start: 'YYYY-MM-DD', values: [n | null, …] }],
//   facts: [{ app, key, value: {…} }], notes: [short strings] } → rows ready to store. Anything unexpected is refused whole.
function validateStrayMap(value, collectedAt) {
    const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
        && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
    const isCount = n => Number.isSafeInteger(n) && n >= 0 && n <= 1e12;
    if (!exact(value, ['v', 'asOf', 'native', 'types', 'statuses', 'days', 'external']) || value.v !== 1 || value.external !== null
        || !Number.isSafeInteger(value.asOf) || value.asOf < Date.UTC(2026, 0, 1) || value.asOf > collectedAt + HOUR_MS) fail('IMPORT_STRAY_MAP');
    const keys = ['total', 'notDeleted', 'deleted', 'mapVisible', 'new7d', 'new30d'], n = value.native;
    if (!exact(n, keys) || !keys.every(k => isCount(n[k])) || n.total !== n.notDeleted + n.deleted || n.mapVisible > n.notDeleted
        || n.new7d > n.new30d || n.new30d > n.notDeleted) fail('IMPORT_STRAY_MAP');
    for (const [rows, codes] of [[value.types, STRAY_TYPES], [value.statuses, STRAY_STATUSES]]) {
        if (!Array.isArray(rows) || rows.length > codes.size || rows.some(r => !Array.isArray(r) || r.length !== 2 || !codes.has(r[0]) || !isCount(r[1]))
            || new Set(rows.map(r => r[0])).size !== rows.length || rows.reduce((sum, r) => sum + r[1], 0) !== n.notDeleted) fail('IMPORT_STRAY_MAP');
    }
    const today = Math.floor((value.asOf + TAIPEI_OFFSET_MS) / DAY_MS);
    if (!Array.isArray(value.days) || value.days.length !== 30 || value.days.some((r, i) => !Array.isArray(r) || r.length !== 2
        || r[0] !== isoDay(today - 30 + i) || !isCount(r[1])) || value.days.reduce((sum, r) => sum + r[1], 0) > n.notDeleted) fail('IMPORT_STRAY_MAP');
    return value;
}

// 浪浪地圖每日違規與通報 (smDaily, Hank 2026-12-11): counts for the 24 hours before the read, fixed fields only.
const STRAY_REASONS = ['spam', 'obscene', 'abuse', 'threat', 'hate', 'unsafe_location', 'incorrect', 'privacy', 'other'];
function validateStrayMapDaily(value, collectedAt) {
    const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
        && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
    const isCount = n => Number.isSafeInteger(n) && n >= 0 && n <= 1e9;
    const counts = (obj, keys) => exact(obj, keys) && keys.every(k => isCount(obj[k]));
    if (!exact(value, ['v', 'asOf', 'since', 'posts', 'reports', 'reportsUnlisted', 'photos', 'heavy', 'duplicates']) || value.v !== 1
        || !Number.isSafeInteger(value.asOf) || value.asOf < Date.UTC(2026, 0, 1) || value.asOf > collectedAt + HOUR_MS
        || value.since !== value.asOf - DAY_MS) fail('IMPORT_STRAY_MAP_DAILY');
    const { posts, reports, photos, heavy, duplicates } = value;
    // held (2026-12-13): photos the automatic check flagged, waiting for the Mac worker to judge them; a collector from
    // before it sends the three other counts only. Held ones have their automatic result, so they are never among
    // pendingOver24h; heldOver24h are the held ones uploaded more than a day before the reading.
    // macRejected24h (2026-12-14): the ones among rejected24h the Mac worker judged sexual; only next to held, and a
    // collector from before it leaves it out.
    const photoKeys = !photos || !Object.hasOwn(photos, 'held') ? ['pending', 'pendingOver24h', 'rejected24h']
        : ['pending', 'pendingOver24h', 'held', 'heldOver24h', 'rejected24h', ...(Object.hasOwn(photos, 'macRejected24h') ? ['macRejected24h'] : [])];
    if (!counts(posts, ['animals', 'animalsDeleted', 'sightings']) || posts.animalsDeleted > posts.animals
        || !counts(reports, STRAY_REASONS) || !isCount(value.reportsUnlisted) || value.reportsUnlisted > reports.other
        || !counts(photos, photoKeys) || photos.pendingOver24h + (photos.held || 0) > photos.pending || (photos.heldOver24h || 0) > (photos.held || 0)
        || (photos.macRejected24h || 0) > photos.rejected24h
        || !exact(heavy, ['devices', 'threshold', 'agentDevices']) || !isCount(heavy.devices) || !isCount(heavy.agentDevices) || heavy.threshold !== 10
        || !exact(duplicates, ['groups', 'records', 'radiusM', 'capped']) || !isCount(duplicates.groups) || !isCount(duplicates.records)
        || duplicates.radiusM !== 50 || typeof duplicates.capped !== 'boolean' || (duplicates.groups ? duplicates.records < duplicates.groups * 2 : duplicates.records !== 0)) fail('IMPORT_STRAY_MAP_DAILY');
    return value;
}

function validateEnvelope(envelope, appIds) {
    const known = appIds instanceof Set ? appIds : new Set(appIds || []);
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) fail('IMPORT_SHAPE');
    if (Object.keys(envelope).some(key => !['schemaVersion', 'source', 'collectedAt', 'series', 'facts', 'notes', 'infra', 'quota', 'agents'].includes(key))) fail('IMPORT_SHAPE');
    if (envelope.schemaVersion !== 1 || typeof envelope.source !== 'string' || !IMPORT_SOURCE.test(envelope.source)) fail('IMPORT_SOURCE');
    const collectedAt = envelope.collectedAt;
    if (!Number.isSafeInteger(collectedAt) || collectedAt < Date.UTC(2026, 0, 1) || collectedAt > Date.now() + HOUR_MS) fail('IMPORT_TIME');
    const series = envelope.series === undefined ? [] : envelope.series, facts = envelope.facts === undefined ? [] : envelope.facts;
    if (!Array.isArray(series) || series.length > MAX_SERIES || !Array.isArray(facts) || facts.length > MAX_FACTS) fail('IMPORT_SHAPE');
    const lastDay = Math.floor((collectedAt + TAIPEI_OFFSET_MS) / DAY_MS), rows = [], seen = new Set();
    for (const item of series) {
        if (!item || typeof item !== 'object' || !known.has(item.app) || !IMPORT_METRICS.includes(item.metric)) fail('IMPORT_SERIES');
        if (typeof item.start !== 'string' || !ISO_DAY.test(item.start) || !Array.isArray(item.values) || item.values.length < 1 || item.values.length > MAX_VALUES) fail('IMPORT_SERIES');
        if (seen.has(item.app + '\n' + item.metric)) fail('IMPORT_SERIES');
        seen.add(item.app + '\n' + item.metric);
        const first = dayIndex(item.start);
        if (isoDay(first) !== item.start || first + item.values.length - 1 > lastDay) fail('IMPORT_SERIES');      // a real date, and nothing in the future
        item.values.forEach((value, i) => {
            if (value === null) return;
            if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e12) fail('IMPORT_VALUE');
            rows.push({ app: item.app, metric: item.metric, day: isoDay(first + i), value });
        });
    }
    const cleanFacts = facts.map(item => {
        if (!item || typeof item !== 'object' || !known.has(item.app) || typeof item.key !== 'string' || !FACT_KEY.test(item.key)) fail('IMPORT_FACT');
        if (!item.value || typeof item.value !== 'object' || Array.isArray(item.value) || JSON.stringify(item.value).length > MAX_FACT_BYTES) fail('IMPORT_FACT');
        if (item.key === 'smMapStats') {
            if (envelope.source !== 'stray-map' || item.app !== 'stray-map') fail('IMPORT_STRAY_MAP');
            validateStrayMap(item.value, collectedAt);
        }
        if (item.key === 'smDaily') {
            if (envelope.source !== 'stray-map-daily' || item.app !== 'stray-map') fail('IMPORT_STRAY_MAP_DAILY');
            validateStrayMapDaily(item.value, collectedAt);
        }
        return { app: item.app, key: item.key, value: item.value };
    });
    if (envelope.source === 'stray-map' && (series.length || cleanFacts.length !== 1 || cleanFacts[0].key !== 'smMapStats'
        || Object.hasOwn(envelope, 'infra') || Object.hasOwn(envelope, 'quota'))) fail('IMPORT_STRAY_MAP');
    if (envelope.source === 'stray-map-daily' && (series.length || cleanFacts.length !== 1 || cleanFacts[0].key !== 'smDaily'
        || Object.hasOwn(envelope, 'infra') || Object.hasOwn(envelope, 'quota'))) fail('IMPORT_STRAY_MAP_DAILY');
    if (new Set(cleanFacts.map(f => f.app + '\n' + f.key)).size !== cleanFacts.length) fail('IMPORT_FACT');
    const notes = envelope.notes === undefined ? [] : envelope.notes;
    if (!Array.isArray(notes) || notes.length > 20 || notes.some(note => typeof note !== 'string' || note.length > 200)) fail('IMPORT_SHAPE');
    const infra = envelope.infra === undefined ? undefined : validateInfra(envelope.infra, known, lastDay);
    const quota = envelope.quota === undefined ? undefined : validateQuota(envelope.quota);
    // Agent 動態 (aihankapps-hub-agents.js): only from its own source, and that source brings nothing else.
    if ((envelope.source === 'agents') !== Object.hasOwn(envelope, 'agents')) fail('IMPORT_AGENTS');
    if (envelope.source === 'agents' && (series.length || cleanFacts.length || infra || quota)) fail('IMPORT_AGENTS');
    const agents = envelope.source === 'agents' ? validateAgents(envelope.agents, collectedAt) : undefined;
    return { source: envelope.source, collectedAt, rows, facts: cleanFacts, notes, infra, quota, agents };
}

// A usage meter that belongs to no app (Claude's plan limits, read on the operator's Mac without a model call):
// { plan?, windows: [{ id, label, usedPct, resetsAt, resetsText? }] }. Percentages and times only.
function validateQuota(quota) {
    if (!quota || typeof quota !== 'object' || Array.isArray(quota) || Object.keys(quota).some(k => !['plan', 'windows'].includes(k))) fail('IMPORT_QUOTA');
    if (quota.plan !== undefined && (typeof quota.plan !== 'string' || !quota.plan || quota.plan.length > 40)) fail('IMPORT_QUOTA');
    if (!Array.isArray(quota.windows) || quota.windows.length < 1 || quota.windows.length > 8) fail('IMPORT_QUOTA');
    const ids = new Set();
    const windows = quota.windows.map(w => {
        if (!w || typeof w !== 'object' || Object.keys(w).some(k => !['id', 'label', 'usedPct', 'resetsAt', 'resetsText'].includes(k))) fail('IMPORT_QUOTA');
        if (typeof w.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(w.id) || ids.has(w.id)) fail('IMPORT_QUOTA');
        ids.add(w.id);
        if (typeof w.label !== 'string' || !w.label || w.label.length > 80) fail('IMPORT_QUOTA');
        if (typeof w.usedPct !== 'number' || !Number.isFinite(w.usedPct) || w.usedPct < 0 || w.usedPct > 100) fail('IMPORT_QUOTA');
        if (w.resetsAt !== null && w.resetsAt !== undefined && (!Number.isSafeInteger(w.resetsAt) || w.resetsAt < Date.UTC(2026, 0, 1))) fail('IMPORT_QUOTA');
        if (w.resetsText !== undefined && (typeof w.resetsText !== 'string' || w.resetsText.length > 80)) fail('IMPORT_QUOTA');
        return { id: w.id, label: w.label, usedPct: w.usedPct, resetsAt: w.resetsAt === undefined ? null : w.resetsAt, ...(w.resetsText ? { resetsText: w.resetsText } : {}) };
    });
    return { ...(quota.plan ? { plan: quota.plan } : {}), windows };
}

// One row per service: { id, name, project, apps, deploy, volume, hourly, daily } with numbers only.
function validateInfra(list, known, lastDay) {
    if (!Array.isArray(list) || list.length > MAX_INFRA) fail('IMPORT_INFRA');
    const numbers = (values, max) => {
        if (!Array.isArray(values) || values.length < 1 || values.length > max) fail('IMPORT_INFRA');
        return values.map(v => {
            if (v === null) return null;
            if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e9) fail('IMPORT_INFRA');
            return v;
        });
    };
    const text = (v, max) => { if (typeof v !== 'string' || !v || v.length > max) fail('IMPORT_INFRA'); return v; };
    const ids = new Set();
    return list.map(row => {
        if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !SERVICE_ID.test(row.id) || ids.has(row.id)) fail('IMPORT_INFRA');
        ids.add(row.id);
        if (!Array.isArray(row.apps) || row.apps.length > 4 || row.apps.some(app => !known.has(app))) fail('IMPORT_INFRA');
        let deploy = null;
        if (row.deploy !== null && row.deploy !== undefined) {
            if (typeof row.deploy !== 'object' || !DEPLOY_STATES.includes(row.deploy.status)) fail('IMPORT_INFRA');
            const at = row.deploy.at;
            if (at !== null && (!Number.isSafeInteger(at) || at < 0)) fail('IMPORT_INFRA');
            // Why it is not running (who started it, exit code, last lines), written and masked where it runs.
            const note = row.deploy.note === undefined ? null : text(row.deploy.note, 600);
            deploy = { status: row.deploy.status, at, ...(note ? { note } : {}) };
        }
        let volume = null;
        if (row.volume !== null && row.volume !== undefined) {
            const { usedMb, sizeMb } = row.volume || {};
            if (![usedMb, sizeMb].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e9) || sizeMb <= 0) fail('IMPORT_INFRA');
            volume = { usedMb, sizeMb };
        }
        const h = row.hourly || {}, d = row.daily || {};
        if (!Number.isSafeInteger(h.start) || h.start <= 0 || h.step !== HOUR_MS) fail('IMPORT_INFRA');
        if (typeof d.start !== 'string' || !ISO_DAY.test(d.start) || isoDay(dayIndex(d.start)) !== d.start) fail('IMPORT_INFRA');
        const hourly = { start: h.start, step: HOUR_MS }, daily = { start: d.start };
        for (const key of INFRA_FIELDS) { hourly[key] = numbers(h[key], 48); daily[key] = numbers(d[key], 62); }
        if (new Set(INFRA_FIELDS.map(k => hourly[k].length)).size !== 1 || new Set(INFRA_FIELDS.map(k => daily[k].length)).size !== 1) fail('IMPORT_INFRA');
        if (dayIndex(d.start) + daily.netInMb.length - 1 > lastDay) fail('IMPORT_INFRA');      // nothing after the collection day
        return { id: row.id, name: text(row.name, 80), project: text(row.project, 80), apps: row.apps.slice(), deploy, volume, hourly, daily };
    });
}

// All or nothing: the daily values are upserted, this source's current facts are replaced, and the source's
// receipt is updated, in one transaction.
async function importEnvelope(pool, envelope, { appIds } = {}) {
    const clean = validateEnvelope(envelope, appIds);
    await prepare(pool);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        if (clean.rows.length) {
            await client.query(`INSERT INTO aihankapps_hub_daily (app_id, metric, day, value, source)
                SELECT * FROM UNNEST($1::text[], $2::text[], $3::date[], $4::float8[], $5::text[])
                ON CONFLICT (app_id, metric, day) DO UPDATE SET value = EXCLUDED.value, source = EXCLUDED.source`,
            [clean.rows.map(r => r.app), clean.rows.map(r => r.metric), clean.rows.map(r => r.day), clean.rows.map(r => r.value), clean.rows.map(() => clean.source)]);
        }
        await client.query('DELETE FROM aihankapps_hub_facts WHERE source = $1', [clean.source]);
        for (const fact of clean.facts) {
            await client.query(`INSERT INTO aihankapps_hub_facts (app_id, key, value, source, observed_at) VALUES ($1, $2, $3::jsonb, $4, $5)
                ON CONFLICT (app_id, key) DO UPDATE SET value = EXCLUDED.value, source = EXCLUDED.source, observed_at = EXCLUDED.observed_at`,
            [fact.app, fact.key, JSON.stringify(fact.value), clean.source, new Date(clean.collectedAt)]);
        }
        if (clean.infra) {
            // When a service was first seen down. Railway only says when the deployment was made, which can be days before.
            const before = new Map((await client.query('SELECT id, value FROM aihankapps_hub_infra WHERE source = $1', [clean.source])).rows.map(r => [r.id, r.value]));
            await client.query('DELETE FROM aihankapps_hub_infra WHERE source = $1', [clean.source]);
            for (const row of clean.infra) {
                if (row.deploy && DOWN_STATES.includes(row.deploy.status)) {
                    const was = (before.get(row.id) || {}).deploy;
                    row.deploy.badSince = was && DOWN_STATES.includes(was.status) ? was.badSince || was.at || clean.collectedAt : clean.collectedAt;
                }
                await client.query(`INSERT INTO aihankapps_hub_infra (id, source, value, observed_at) VALUES ($1, $2, $3::jsonb, $4)
                    ON CONFLICT (id) DO UPDATE SET source = EXCLUDED.source, value = EXCLUDED.value, observed_at = EXCLUDED.observed_at`,
                [row.id, clean.source, JSON.stringify(row), new Date(clean.collectedAt)]);
            }
        }
        let agents = clean.agents;
        if (agents && mostlyUnread(agentCounts(agents.nodes))) {
            const previous = await client.query("SELECT detail->'agents' AS agents FROM aihankapps_hub_sources WHERE id = 'agents' FOR UPDATE");
            agents = withLastRead(agents, previous.rows[0] && previous.rows[0].agents);
        }
        await client.query(`INSERT INTO aihankapps_hub_sources (id, collected_at, detail) VALUES ($1, $2, $3::jsonb)
            ON CONFLICT (id) DO UPDATE SET collected_at = EXCLUDED.collected_at, imported_at = NOW(), detail = EXCLUDED.detail`,
        [clean.source, new Date(clean.collectedAt), JSON.stringify({ values: clean.rows.length, facts: clean.facts.length, services: clean.infra ? clean.infra.length : undefined, notes: clean.notes, quota: clean.quota, agents })]);
        await client.query('COMMIT');
        return { source: clean.source, values: clean.rows.length, facts: clean.facts.length, ...(clean.infra ? { services: clean.infra.length } : {}),
            ...(clean.quota ? { meters: clean.quota.windows.length } : {}), ...(clean.agents ? { nodes: clean.agents.nodes.length } : {}) };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

// For the data answer, inside the caller's read-only transaction.
async function readImports(query, startIso) {
    const rows = (await query('SELECT app_id, metric, day::text AS day, value FROM aihankapps_hub_daily WHERE day >= $1::date', [startIso])).rows;
    const facts = (await query('SELECT app_id, key, value, source, observed_at FROM aihankapps_hub_facts')).rows;
    const sources = (await query('SELECT id, collected_at, imported_at, detail FROM aihankapps_hub_sources')).rows;
    const infra = (await query('SELECT id, source, value, observed_at FROM aihankapps_hub_infra')).rows;
    return { rows, facts, sources, infra };
}

module.exports = { SERVICES, IMPORT_METRICS, DEPLOY_STATES, MAX_IMPORT_BYTES, PROBE_UA, prepare, probeOne, lineBroken, mayBeLine, mostlyLine, LINE_ID, LINE_CONTROLS, createProbes, readProbes, validateEnvelope, validateStrayMapDaily, STRAY_REASONS, importEnvelope, readImports };
