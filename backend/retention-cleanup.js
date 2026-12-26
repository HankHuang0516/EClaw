'use strict';

const { md5 } = require('./hub-attachment-archive');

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

// #888: deleted/converted attachment bytes stay in the table file as reusable
// space; pg_database_size does not drop. Effective usage deducts that
// reusable part (attachment relation size minus live size sum) so the 80%
// rule measures what is actually in use and drops after a prune.
async function effectiveDatabaseBytes(pool) {
    const totalBytes = await databaseSizeBytes(pool);
    let reusableBytes = 0;
    try {
        const row = (await pool.query(
            `SELECT pg_total_relation_size($1)::bigint AS relation_bytes,
                    COALESCE((SELECT SUM(size) FROM ${ATTACHMENT_TABLE} WHERE data IS NOT NULL), 0)::bigint AS live_bytes`,
            [ATTACHMENT_TABLE])).rows[0];
        reusableBytes = Math.max(0, Number(row.relation_bytes) - Number(row.live_bytes));
    } catch (err) {
        if (!/does not exist|relation/i.test(String(err && err.message))) throw err;
    }
    return { totalBytes, reusableBytes, effectiveBytes: Math.max(0, totalBytes - reusableBytes) };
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
// Scope: the regenerable RETENTION tables above, oldest ceil(20% of rows) each, plus
// (#888) hub task attachments of cards closed 14+ days ago, oldest
// ceil(20% of eligible attachments). Open cards and recently closed cards are
// never touched; each affected card gets a note before its attachments go.
// #888: hub task attachments. A card counts as closed when its status is
// terminal (accepted/cancelled); closed_at is the latest terminal event,
// falling back to the task row's updated_at for cards closed before events
// were recorded that way.
const ATTACHMENT_TABLE = 'aihankapps_hub_task_attachments';
const TASK_TABLE = 'aihankapps_hub_tasks';
const EVENT_TABLE = 'aihankapps_hub_task_events';
const CLOSED_STATUSES = ['accepted', 'cancelled'];
const ATTACHMENT_CAPACITY_MIN_CLOSED_DAYS = 14;
const ATTACHMENT_CAPACITY_NOTE = '附件已照容量規則清理';
// Only status-changing events count as closing: a note on a closed card is
// recorded accepted->accepted and must not push closed_at later.
const closedAtSql = `COALESCE((SELECT MAX(e.at) FROM ${EVENT_TABLE} e
    WHERE e.task_id = t.id AND e.to_status IN ('accepted', 'cancelled')
      AND e.from_status IS DISTINCT FROM e.to_status), t.updated_at)`;

// #888: cleanup also runs ~10 minutes after every startup, and deploys
// restart the server many times a day. Each attachment job therefore runs at
// most once per 24h, recorded in a marker table so restarts remember.
const CLEANUP_RUNS_TABLE = 'aihankapps_hub_cleanup_runs';
const RUN_GUARD_MS = DAY_MS;
// New name on purpose: the first release recorded the start of a round under
// 'attachment_webp_conversion', which says nothing about it having finished.
const CONVERSION_FINISHED_KIND = 'attachment_webp_conversion_finished';
async function ranWithinGuard(pool, kind, now) {
    await pool.query(`CREATE TABLE IF NOT EXISTS ${CLEANUP_RUNS_TABLE} (
        kind TEXT PRIMARY KEY, ran_at TIMESTAMPTZ NOT NULL)`);
    const row = (await pool.query(
        `SELECT ran_at FROM ${CLEANUP_RUNS_TABLE} WHERE kind = $1`, [kind])).rows[0];
    return !!(row && new Date(row.ran_at).getTime() > now - RUN_GUARD_MS);
}
async function markRan(pool, kind, now) {
    await pool.query(
        `INSERT INTO ${CLEANUP_RUNS_TABLE} (kind, ran_at) VALUES ($1, $2)
         ON CONFLICT (kind) DO UPDATE SET ran_at = EXCLUDED.ran_at`,
        [kind, new Date(now)]);
}

// #888 做法一: batch-convert old PNG/JPEG attachments of closed cards to WebP
// with the existing compressAttachment (injected by the caller so this module
// stays free of the hub router's dependencies). 50 per batch with a pause
// between batches; the converted bytes replace the original only when they
// are actually smaller WebP — larger results and conversion failures keep
// the original row untouched. Attachment id (and therefore its URL, which
// carries no filename) never changes. A cursor on id walks the whole
// candidate set once per run, so kept originals are retried next run, not
// looped on within this one.
async function convertClosedTaskAttachments(pool, {
    compressAttachment,
    batchSize = 50,
    pauseMs = 1000,
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    now = Date.now(),
} = {}) {
    if (typeof compressAttachment !== 'function') {
        throw new Error('convertClosedTaskAttachments requires compressAttachment');
    }
    const result = { converted: 0, kept: 0, failed: 0, savedBytes: 0, batches: 0, items: [] };
    // Kept-original images would otherwise be re-read and re-compressed on
    // every restart; one conversion round per 24h is enough.
    if (await ranWithinGuard(pool, CONVERSION_FINISHED_KIND, now)) {
        return { ...result, skipped: 'ran_within_24h' };
    }
    let afterId = 0;
    for (;;) {
        const rows = (await pool.query(
            `SELECT a.id, a.task_id, a.filename, a.mime, a.size, a.data
             FROM ${ATTACHMENT_TABLE} a JOIN ${TASK_TABLE} t ON t.id = a.task_id
             WHERE t.status IN ('accepted', 'cancelled')
               AND a.data IS NOT NULL AND a.mime IN ('image/png', 'image/jpeg') AND a.id > $1
             ORDER BY a.id LIMIT $2`, [afterId, batchSize])).rows;
        if (!rows.length) break;
        if (result.batches > 0 && pauseMs > 0) await sleep(pauseMs);
        result.batches++;
        for (const row of rows) {
            afterId = Number(row.id);
            const oldSize = Number(row.size);
            const data = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
            try {
                const stored = await compressAttachment(
                    { filename: row.filename, mime: row.mime, data });
                if (stored.mime === 'image/webp' && stored.data.length < oldSize) {
                    // A picture exchanged on its card while this batch was running must not be put back.
                    const written = await pool.query(
                        `UPDATE ${ATTACHMENT_TABLE} SET filename = $1, mime = $2, size = $3, data = $4
                         WHERE id = $5 AND md5(data) = $6`,
                        [stored.filename, stored.mime, stored.data.length, stored.data, row.id, md5(data)]);
                    if (!written.rowCount) throw new Error('picture changed meanwhile');
                    result.converted++;
                    result.savedBytes += oldSize - stored.data.length;
                    result.items.push({ id: Number(row.id), taskId: Number(row.task_id),
                        action: 'converted', oldSize, newSize: stored.data.length });
                } else {
                    result.kept++;
                    result.items.push({ id: Number(row.id), taskId: Number(row.task_id),
                        action: 'kept', oldSize, newSize: oldSize });
                }
            } catch {
                result.failed++;
                result.items.push({ id: Number(row.id), taskId: Number(row.task_id),
                    action: 'failed', oldSize, newSize: oldSize });
            }
        }
        if (rows.length < batchSize) break;
    }
    // Marked only when the whole candidate set was walked. Deploys restart the
    // server many times a day; a round cut short by a restart must continue
    // after the next startup instead of waiting 24h (converted rows are WebP
    // by then, so it picks up where it stopped).
    await markRan(pool, CONVERSION_FINISHED_KIND, now);
    return result;
}

// #888 做法二: capacity prune for attachments. Eligible = attachments whose
// card is terminal and closed at least 14 days ago (boundary inclusive).
// Target = ceil(fraction of eligible), oldest by attachment created_at.
// Before deleting a card's attachments, leave the capacity note on that
// card; if the note cannot be written, that card's attachments stay.
async function pruneAttachmentsOverCapacity(pool, {
    now = Date.now(),
    fraction = CAPACITY_PRUNE_FRACTION,
    minClosedDays = ATTACHMENT_CAPACITY_MIN_CLOSED_DAYS,
} = {}) {
    const result0 = { eligible: 0, target: 0, deleted: 0, deletedBytes: 0, failed: 0, items: [] };
    // One capacity attachment prune per 24h: pg_database_size does not shrink
    // after deletion, so without this every restart would delete another 20%.
    if (await ranWithinGuard(pool, 'attachment_capacity_prune', now)) {
        return { ...result0, skipped: 'ran_within_24h' };
    }
    const recentNote = (await pool.query(
        `SELECT 1 AS one FROM ${EVENT_TABLE} WHERE note = $1 AND at > $2 LIMIT 1`,
        [ATTACHMENT_CAPACITY_NOTE, new Date(now - RUN_GUARD_MS)])).rows[0];
    if (recentNote) return { ...result0, skipped: 'ran_within_24h' };
    await markRan(pool, 'attachment_capacity_prune', now);
    const cutoff = new Date(now - minClosedDays * DAY_MS);
    const counted = await pool.query(
        `SELECT COUNT(*)::bigint AS n FROM ${ATTACHMENT_TABLE} a
         JOIN ${TASK_TABLE} t ON t.id = a.task_id
         WHERE t.status IN ('accepted', 'cancelled') AND a.data IS NOT NULL AND ${closedAtSql} <= $1`, [cutoff]);
    const eligible = Number(counted.rows[0].n);
    const target = Math.ceil(eligible * fraction);
    const result = { eligible, target, deleted: 0, deletedBytes: 0, failed: 0, items: [] };
    if (!target) return result;
    const rows = (await pool.query(
        `SELECT a.id, a.task_id, a.size, t.status AS task_status
         FROM ${ATTACHMENT_TABLE} a JOIN ${TASK_TABLE} t ON t.id = a.task_id
         WHERE t.status IN ('accepted', 'cancelled') AND a.data IS NOT NULL AND ${closedAtSql} <= $1
         ORDER BY a.created_at ASC, a.id ASC LIMIT $2`, [cutoff, target])).rows;
    const byTask = new Map();
    for (const row of rows) {
        const taskId = Number(row.task_id);
        if (!byTask.has(taskId)) byTask.set(taskId, { status: row.task_status, rows: [] });
        byTask.get(taskId).rows.push(row);
    }
    for (const [taskId, group] of byTask) {
        try {
            await pool.query(
                `INSERT INTO ${EVENT_TABLE} (task_id, actor, from_status, to_status, note)
                 VALUES ($1, 'console', $2, $2, $3)`,
                [taskId, group.status, ATTACHMENT_CAPACITY_NOTE]);
        } catch {
            result.failed += group.rows.length;
            for (const row of group.rows) {
                result.items.push({ id: Number(row.id), taskId, action: 'failed', size: Number(row.size) });
            }
            continue;
        }
        const ids = group.rows.map(row => Number(row.id));
        const deleted = await pool.query(
            `DELETE FROM ${ATTACHMENT_TABLE} WHERE id = ANY($1::bigint[])`, [ids]);
        const count = deleted.rowCount || 0;
        result.deleted += count;
        if (count === ids.length) {
            result.deletedBytes += group.rows.reduce((sum, row) => sum + Number(row.size), 0);
        }
        for (const row of group.rows) {
            result.items.push({ id: Number(row.id), taskId, action: 'deleted', size: Number(row.size) });
        }
    }
    return result;
}

async function pruneIfOverCapacity(pool, {
    capacityBytes,
    capacityEnv,
    threshold = CAPACITY_THRESHOLD,
    fraction = CAPACITY_PRUNE_FRACTION,
    batchSize = 5000,
    now = Date.now(),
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
    const before = await effectiveDatabaseBytes(pool);
    const beforeBytes = before.effectiveBytes;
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
    // #888: attachments join the same over-80% rule (closed 14+ days only).
    // A missing hub schema (fresh install) must not break the log prune.
    let attachments = { eligible: 0, target: 0, deleted: 0, deletedBytes: 0, failed: 0, items: [] };
    try {
        attachments = await pruneAttachmentsOverCapacity(pool, { now, fraction });
    } catch (err) {
        if (!/does not exist|relation/i.test(String(err && err.message))) throw err;
        attachments.skipped = 'hub_schema_missing';
    }

    // Postgres reuses freed pages before shrinking the file, so afterBytes may not drop
    // immediately; report both sizes as measured instead of claiming a shrink.
    const after = await effectiveDatabaseBytes(pool);
    const afterBytes = after.effectiveBytes;
    return {
        beforeBytes, afterBytes, capacityBytes, capacitySource,
        totalBytesBefore: before.totalBytes, totalBytesAfter: after.totalBytes,
        reusableBytesBefore: before.reusableBytes, reusableBytesAfter: after.reusableBytes,
        usageBefore, usageAfter: afterBytes / capacityBytes, deleted, attachments,
    };
}

module.exports = {
    RETENTION, DAY_MS, INITIAL_DELAY_MS, CAPACITY_THRESHOLD, CAPACITY_PRUNE_FRACTION,
    DEFAULT_DB_CAPACITY_BYTES, resolveDbCapacity,
    scheduleDailyCleanup, pruneTable, pruneOldRows, pruneOldest, pruneIfOverCapacity,
    convertClosedTaskAttachments, pruneAttachmentsOverCapacity,
    ATTACHMENT_CAPACITY_MIN_CLOSED_DAYS, ATTACHMENT_CAPACITY_NOTE,
};
