'use strict';
// Operator-only: prints the admin hub's active alerts, exactly as the page computes them, from inside the EClaw
// container (`railway ssh`). It exists so that the schedules on the operator's Mac can clear the alerts a tool can
// clear and leave the rest for a person (Hank, 2026-11-12: "讓現成的排程來處理…自癒的警示 讓警示越來越少").
//
// Read-only. No HTTP API is added and no session is created: the script loads the same data the hub's own answer is
// built from (this service's database, read-only queries), asks each back-end's public health address (again, for up to
// 90 seconds, while it keeps failing), and reads the public ops answers over loopback from the running server. Two things
// live only in the running server's memory and are not reproduced: the EClaw device count (no alert depends on it) and
// the minute-by-minute service checks (replaced by the fresh checks made here). Back-ends that sleep when unused
// (2026-12-04) are not asked: this script runs every 15 minutes, and each ask would wake them; their last scheduled check
// is read from the probe table.
//
//   node backend/scripts/aihankapps-hub-alerts.js          every active alert
//   node backend/scripts/aihankapps-hub-alerts.js --brief  id, type, severity, title and since only
// Both print `acks`: what the operator confirmed on the page and the countermeasures he wrote beside it.
const hub = require('../aihankapps-hub');
const store = require('../aihankapps-hub-store');

function fault(code) { const error = new Error(code); error.code = code; return error; }

// Five-minute buckets in which the running server saw the line out of its machine broken (2026-12-31, aihankapps-hub-store.js).
async function lineBuckets(pool, from) {
    try {
        const { rows } = await pool.query("SELECT at FROM aihankapps_hub_probes WHERE service = $1 AND step = 'q' AND at >= $2", [store.LINE_ID, new Date(from)]);
        return new Set(rows.map(r => new Date(r.at).getTime()));
    } catch (_) { return new Set(); }
}
// A recorded run with a bucket in which the line was fine began as the back-end's own failure: a line fault that came
// later does not excuse it.
async function ownFailure(pool, first, at) {
    if (at - first < hub.DOWN_AFTER_MS) return false;
    const seen = await lineBuckets(pool, first);
    for (let t = Math.floor(first / BUCKET_MS) * BUCKET_MS; t < Math.floor(at / BUCKET_MS) * BUCKET_MS; t += BUCKET_MS) if (!seen.has(t)) return true;
    return false;
}

// The last five-minute bucket with a check, read-only. No row (or no table yet) is "not checked", which raises nothing.
async function lastRecorded(pool, service) {
    const base = { id: service.id, name: service.name, apps: service.apps, status: null, info: null };
    let row = null;
    try {
        row = (await pool.query("SELECT at, checks, failures, ms_total FROM aihankapps_hub_probes WHERE service = $1 AND step = 'q' AND checks > 0 ORDER BY at DESC LIMIT 1", [service.id])).rows[0] || null;
    } catch (_) { row = null; }
    if (!row) return { ...base, ok: null, ms: null, at: null };
    const checks = Number(row.checks), failures = Number(row.failures), ok = failures === 0;
    const line = !ok && !service.sameHost && (await lineBuckets(pool, new Date(row.at).getTime())).has(new Date(row.at).getTime());
    return { ...base, ...(line ? { line: true } : {}), ok, ms: ok ? Math.round(Number(row.ms_total) / Math.max(1, checks)) : null, at: new Date(row.at).getTime() };
}

// 2026-12-22: a photo back-end was down from 17:55 to 18:30, and every run of this script waited its 90 seconds before it
// answered, so the readers on the operator's Mac gave up and nobody saw the outage. The running server had been checking
// that back-end every minute all along: when its recorded checks already show an unbroken run of failures of at least
// 90 seconds, the first failed check here joins that run and there is nothing to wait for. Read-only; anything unclear
// (no table, a stale or partly good record, a gap) returns 0 and the waiting below decides as before.
const BUCKET_MS = 5 * 60000;
async function recordedRun(pool, service, at) {
    let rows;
    try {
        ({ rows } = await pool.query("SELECT at, checks, failures FROM aihankapps_hub_probes WHERE service = $1 AND step = 'q' AND checks > 0 ORDER BY at DESC LIMIT 48", [service.id]));
    } catch (_) { return 0; }
    let since = 0, failed = 0, edge = at;
    for (const row of rows || []) {
        const from = new Date(row.at).getTime(), checks = Number(row.checks), failures = Number(row.failures);
        if (!Number.isFinite(from) || edge - from > 2 * BUCKET_MS || !(checks > 0) || failures < checks) break;
        since = from; edge = from; failed += failures;
    }
    return failed >= 2 && at - since >= hub.DOWN_AFTER_MS ? since : 0;
}

// One failed check says little: usually that back-end is switching to a new deployment and answers again seconds later.
// The page raises 沒有回應 only once a run of failed checks has lasted 90 seconds (hub-data.js, 2026-12-15). This script
// has no earlier checks to count with, so a back-end whose check fails is asked again every WATCH_EVERY_MS until it answers
// or the run has lasted that long; the answer carries the run (failingSince, at) and hub-data's rule decides. Two checks a
// few seconds apart (2026-12-15's first fix) were shorter than a deploy. The live numbers are read the same way
// (createAlerts with watch), side by side with the checks, so the script waits at most about 90 seconds in all.
async function check(service, { pool, probe, fetchImpl, now, wait, lineBroken = store.lineBroken }) {
    if (service.everyMinutes) return lastRecorded(pool, service);
    let r, first = 0;
    const rounds = [];
    for (let reads = 1; reads <= hub.WATCH_READS; reads++) {
        if (reads > 1) await wait(hub.nextReadIn({ first, reads: reads - 1, until: first + hub.DOWN_AFTER_MS, t: now() }));
        r = await probe(service, { fetchImpl, now });
        if (r.ok) break;
        first = first || (await recordedRun(pool, service, r.at)) || r.at;
        rounds.push(store.mayBeLine(service, r) && await lineBroken({ fetchImpl }));
        if (r.at - first >= hub.DOWN_AFTER_MS) break;
    }
    const line = !r.ok && store.mostlyLine(rounds) && !(await ownFailure(pool, first, r.at));
    return { id: service.id, name: service.name, apps: service.apps, ok: r.ok, status: r.status, ms: r.ms, at: r.at, info: r.info === undefined ? null : r.info,
        ...(r.ok ? {} : { failingSince: first }), ...(line ? { line: true } : {}) };
}

async function compute({ pool, now = Date.now, fetchImpl = fetch, fetchOps, services = store.SERVICES, probe = store.probeOne, portfolioDir, wait = hub.pause } = {}) {
    const data = hub.createData({ getPool: () => pool, getAuthPool: () => pool, now, ...(portfolioDir ? { portfolioDir } : {}) });
    const latestServices = async () => {
        const checked = await Promise.all(services.map(service => check(service, { pool, probe, fetchImpl, now, wait })));
        return { success: true, checkedAt: now(), services: checked };
    };
    const alerts = hub.createAlerts({ loadHub: () => data.load(), latestServices, now, wait, watch: true, ...(fetchOps ? { fetchOps } : {}) });
    return alerts.load({ fresh: true });
}

async function main(argv = process.argv.slice(2)) {
    if (!process.env.DATABASE_URL) throw fault('DATABASE_CONFIG_MISSING');
    const { Pool } = require('pg');
    // The service's own URL and TLS parameters; never printed or exported.
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 15000, query_timeout: 30000 });
    try {
        const answer = await compute({ pool });
        const brief = argv.includes('--brief');
        const alerts = brief ? answer.alerts.map(a => ({ id: a.id, type: a.type, severity: a.severity, title: a.title, since: a.since })) : answer.alerts;
        process.stdout.write(JSON.stringify({ success: true, computedAt: answer.computedAt, computedAtTaipei: answer.computedAtTaipei, count: alerts.length, alerts,
            // What Hank confirmed on the page and the countermeasures he wrote (see createAlerts): in both forms, so that
            // every schedule reading this answer can see them.
            acks: answer.acks || [] }) + '\n');
    } finally {
        await pool.end();
    }
}

if (require.main === module) {
    main().catch(error => {
        const code = /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'ALERTS_FAILED';
        process.stderr.write(JSON.stringify({ success: false, error: code }) + '\n');
        process.exitCode = 1;
    });
}

module.exports = { compute, check, recordedRun };
