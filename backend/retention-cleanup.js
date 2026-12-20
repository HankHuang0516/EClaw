'use strict';

// #476: daily retention cleanup. server_logs keep 90 days, usage_snapshots keep 30 days;
// older rows are deleted in batches so one run never locks the table with a huge DELETE.
// #484: cleanups also run ~10 minutes after startup (a 24h-only interval may never fire
// when the server restarts more often than daily), and when the database exceeds 80% of
// its configured capacity the oldest 20% of these same regenerable tables is pruned.
const RETENTION = [
    { table: 'server_logs', column: 'created_at', days: 90 },
    { table: 'usage_snapshots', column: 'captured_at', days: 30 },
];
const DAY_MS = 24 * 60 * 60 * 1000;
const INITIAL_DELAY_MS = 10 * 60 * 1000;
const CAPACITY_THRESHOLD = 0.8;
const CAPACITY_PRUNE_FRACTION = 0.2;
// #491: built-in default capacity 5000 MB (decimal MB, not GiB) so the 80% rule
// works without ops setting DB_CAPACITY_BYTES; the env var only overrides it.
const DEFAULT_DB_CAPACITY_BYTES = 5000 * 1000 * 1000;

// Resolve the capacity denominator. Unset/empty env -> built-in default;
// a positive number overrides; 0/negative/non-numeric is invalid and must
// never delete (caller logs a warning and skips).
function resolveDbCapacity(raw = process.env.DB_CAPACITY_BYTES) {
    if (raw === undefined || raw === null || String(raw).trim() === '') {
        return { capacityBytes: DEFAULT_DB_CAPACITY_BYTES, capacitySource: 'default' };
    }
    const capacityBytes = Number(raw);
    if (!Number.isFinite(capacityBytes) || capacityBytes <= 0) {
        return { capacityBytes: null, capacitySource: 'invalid' };
    }
    return { capacityBytes, capacitySource: 'env' };
}

// Run once shortly after startup, then every intervalMs. Exactly one timeout and one
// interval per call; timers are injectable for tests and unref'd so they never keep
// the process alive on their own.
function scheduleDailyCleanup(run, {
    initialDelayMs = INITIAL_DELAY_MS,
    intervalMs = DAY_MS,
    setTimeoutImpl = setTimeout,
    setIntervalImpl = setInterval,
} = {}) {
    const timeout = setTimeoutImpl(run, initialDelayMs);
    const interval = setIntervalImpl(run, intervalMs);
    if (timeout && typeof timeout.unref === 'function') timeout.unref();
    if (interval && typeof interval.unref === 'function') interval.unref();
    return { timeout, interval };
}

async function pruneTable(pool, { table, column, days }, { now = Date.now(), batchSize = 5000, maxBatches = 200 } = {}) {
    const cutoff = new Date(now - days * DAY_MS);
    let deleted = 0;
    for (let batch = 0; batch < maxBatches; batch++) {
        const result = await pool.query(
            `DELETE FROM ${table} WHERE id IN (SELECT id FROM ${table} WHERE ${column} < $1 ORDER BY id LIMIT $2)`,
            [cutoff, batchSize]);
        deleted += result.rowCount || 0;
        if (!result.rowCount || result.rowCount < batchSize) break;
    }
    return deleted;
}

async function pruneOldRows(pool, options = {}) {
    const counts = {};
    for (const rule of RETENTION) counts[rule.table] = await pruneTable(pool, rule, options);
    return counts;
}

async function databaseSizeBytes(pool) {
    const result = await pool.query('SELECT pg_database_size(current_database())::bigint AS bytes');
    return Number(result.rows[0].bytes);
}

// Delete the oldest `target` rows of one table, in batches.
async function pruneOldest(pool, { table, column }, target, { batchSize = 5000 } = {}) {
    let deleted = 0;
    while (deleted < target) {
        const limit = Math.min(batchSize, target - deleted);
        const result = await pool.query(
            `DELETE FROM ${table} WHERE id IN (SELECT id FROM ${table} ORDER BY ${column} ASC, id ASC LIMIT $1)`,
            [limit]);
        if (!result.rowCount) break;
        deleted += result.rowCount;
    }
    return deleted;
}

// Hank 2026-12-20: database over 80% -> clean the oldest 20%.
// Denominator (#491): DB_CAPACITY_BYTES env overrides the built-in 5000 MB
// default when set to a positive number; unset uses the default so the rule
// is active out of the box; 0/negative/non-numeric warns and skips, deleting
// nothing. capacitySource ('default' | 'env') is reported for the log.
// Scope: only the regenerable RETENTION tables above, oldest ceil(20% of rows) each.
// Tasks, attachments, accounts and other formal data are never touched here.
async function pruneIfOverCapacity(pool, {
    capacityBytes,
    capacityEnv,
    threshold = CAPACITY_THRESHOLD,
    fraction = CAPACITY_PRUNE_FRACTION,
    batchSize = 5000,
} = {}) {
    let capacitySource;
    if (capacityBytes !== undefined) {
        capacitySource = 'env';
        if (!Number.isFinite(capacityBytes) || capacityBytes <= 0) capacitySource = 'invalid';
    } else {
        ({ capacityBytes, capacitySource } = resolveDbCapacity(capacityEnv));
    }
    if (capacitySource === 'invalid') {
        console.warn('[Retention] DB_CAPACITY_BYTES invalid (must be a positive number); capacity prune skipped, no rows deleted');
        return { skipped: 'capacity_invalid', capacitySource, deleted: {} };
    }
    const beforeBytes = await databaseSizeBytes(pool);
    const usageBefore = beforeBytes / capacityBytes;
    if (usageBefore <= threshold) {
        return { skipped: 'under_threshold', beforeBytes, capacityBytes, capacitySource, usageBefore, deleted: {} };
    }
    const deleted = {};
    for (const rule of RETENTION) {
        const counted = await pool.query(`SELECT COUNT(*)::bigint AS n FROM ${rule.table}`);
        const target = Math.ceil(Number(counted.rows[0].n) * fraction);
        deleted[rule.table] = target > 0 ? await pruneOldest(pool, rule, target, { batchSize }) : 0;
    }
    // Postgres reuses freed pages before shrinking the file, so afterBytes may not drop
    // immediately; report both sizes as measured instead of claiming a shrink.
    const afterBytes = await databaseSizeBytes(pool);
    return {
        beforeBytes, afterBytes, capacityBytes, capacitySource,
        usageBefore, usageAfter: afterBytes / capacityBytes, deleted,
    };
}

module.exports = {
    RETENTION, DAY_MS, INITIAL_DELAY_MS, CAPACITY_THRESHOLD, CAPACITY_PRUNE_FRACTION,
    DEFAULT_DB_CAPACITY_BYTES, resolveDbCapacity,
    scheduleDailyCleanup, pruneTable, pruneOldRows, pruneOldest, pruneIfOverCapacity,
};
