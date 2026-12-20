'use strict';

// #476: daily retention cleanup. server_logs keep 90 days, usage_snapshots keep 30 days;
// older rows are deleted in batches so one run never locks the table with a huge DELETE.
const RETENTION = [
    { table: 'server_logs', column: 'created_at', days: 90 },
    { table: 'usage_snapshots', column: 'captured_at', days: 30 },
];
const DAY_MS = 24 * 60 * 60 * 1000;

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

module.exports = { RETENTION, pruneTable, pruneOldRows };
