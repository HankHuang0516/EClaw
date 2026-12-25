'use strict';
// #484: startup-first cleanup scheduling + database over 80% prunes oldest 20%.
// Synthetic fixtures only; no production data.
const {
    scheduleDailyCleanup, pruneIfOverCapacity, resolveDbCapacity,
    DEFAULT_DB_CAPACITY_BYTES, INITIAL_DELAY_MS, DAY_MS,
} = require('../../retention-cleanup');

describe('scheduleDailyCleanup (#484)', () => {
    test('runs ~10 minutes after startup, then every 24h, one timer each', () => {
        const timeouts = [], intervals = [];
        const run = jest.fn();
        const timers = scheduleDailyCleanup(run, {
            setTimeoutImpl: (fn, ms) => { timeouts.push({ fn, ms }); return { unref: jest.fn() }; },
            setIntervalImpl: (fn, ms) => { intervals.push({ fn, ms }); return { unref: jest.fn() }; },
        });
        expect(INITIAL_DELAY_MS).toBe(10 * 60 * 1000);
        expect(timeouts).toHaveLength(1);
        expect(timeouts[0].ms).toBe(INITIAL_DELAY_MS);
        expect(intervals).toHaveLength(1);
        expect(intervals[0].ms).toBe(DAY_MS);
        expect(timers.timeout.unref).toHaveBeenCalled();
        expect(timers.interval.unref).toHaveBeenCalled();
        timeouts[0].fn(); // startup run
        intervals[0].fn(); // daily run
        expect(run).toHaveBeenCalledTimes(2);
    });
});

describe('pruneIfOverCapacity (#484)', () => {
    // rows: server_logs ids 0..49 oldest first, usage_snapshots ids 0..9.
    function fakePool(sizeBytes) {
        const rows = {
            server_logs: Array.from({ length: 50 }, (_, i) => ({ id: i, created_at: i })),
            usage_snapshots: Array.from({ length: 10 }, (_, i) => ({ id: i, captured_at: i })),
        };
        const deletes = [];
        return {
            rows, deletes,
            async query(sql, params = []) {
                if (sql.includes('pg_database_size')) return { rows: [{ bytes: String(sizeBytes) }] };
                // #888: attachment capacity prune + reusable-space accounting.
                if (sql.includes('pg_total_relation_size')) return { rows: [{ relation_bytes: '0', live_bytes: '0' }] };
                if (sql.includes('COUNT(*)') && sql.includes('aihankapps_hub_task_attachments')) return { rows: [{ n: '0' }] };
                if (sql.includes('aihankapps_hub_cleanup_runs')) return { rows: [] };
                if (sql.includes('aihankapps_hub_task_events')) return { rows: [] };
                const count = /SELECT COUNT\(\*\)::bigint AS n FROM (\w+)/.exec(sql);
                if (count) return { rows: [{ n: String(rows[count[1]].length) }] };
                const del = /DELETE FROM (\w+) WHERE id IN \(SELECT id FROM \1 ORDER BY (\w+) ASC, id ASC LIMIT \$1\)/.exec(sql);
                if (del) {
                    const [, table, column] = del;
                    const victims = [...rows[table]]
                        .sort((a, b) => a[column] - b[column] || a.id - b.id)
                        .slice(0, params[0]);
                    rows[table] = rows[table].filter(r => !victims.includes(r));
                    deletes.push({ table, limit: params[0], ids: victims.map(r => r.id) });
                    return { rowCount: victims.length };
                }
                throw new Error('unexpected SQL: ' + sql);
            },
        };
    }

    test('over 80% deletes only the oldest 20% of each retention table, batched', async () => {
        const pool = fakePool(810);
        const result = await pruneIfOverCapacity(pool, { capacityBytes: 1000, batchSize: 4 });
        expect(result.usageBefore).toBeCloseTo(0.81);
        expect(result.deleted).toEqual({ server_logs: 10, usage_snapshots: 2 });
        expect(pool.rows.server_logs.map(r => r.id)).toEqual(Array.from({ length: 40 }, (_, i) => i + 10));
        expect(pool.rows.usage_snapshots.map(r => r.id)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
        // batched: 10 rows at batchSize 4 -> limits 4,4,2, never one unbounded delete
        expect(pool.deletes.filter(d => d.table === 'server_logs').map(d => d.limit)).toEqual([4, 4, 2]);
    });

    test('exactly 80% does not trigger', async () => {
        const pool = fakePool(800);
        const result = await pruneIfOverCapacity(pool, { capacityBytes: 1000 });
        expect(result.skipped).toBe('under_threshold');
        expect(pool.deletes).toHaveLength(0);
        expect(pool.rows.server_logs).toHaveLength(50);
    });

    test('under 80% does not delete', async () => {
        const pool = fakePool(500);
        const result = await pruneIfOverCapacity(pool, { capacityBytes: 1000 });
        expect(result.skipped).toBe('under_threshold');
        expect(pool.deletes).toHaveLength(0);
    });

    // #491: unset env falls back to the built-in 5000 MB default.
    test('default capacity is 5000 MB in decimal bytes, not GiB', () => {
        expect(DEFAULT_DB_CAPACITY_BYTES).toBe(5000 * 1000 * 1000);
        expect(resolveDbCapacity(undefined)).toEqual({
            capacityBytes: 5000000000, capacitySource: 'default',
        });
        expect(resolveDbCapacity('')).toEqual({
            capacityBytes: 5000000000, capacitySource: 'default',
        });
        expect(resolveDbCapacity('1000')).toEqual({ capacityBytes: 1000, capacitySource: 'env' });
        for (const bad of ['0', '-1', 'abc']) {
            expect(resolveDbCapacity(bad)).toEqual({ capacityBytes: null, capacitySource: 'invalid' });
        }
    });

    test('unset env over 80% of default prunes oldest 20%', async () => {
        const pool = fakePool(Math.floor(DEFAULT_DB_CAPACITY_BYTES * 0.81));
        const result = await pruneIfOverCapacity(pool, { capacityEnv: undefined });
        expect(result.capacitySource).toBe('default');
        expect(result.capacityBytes).toBe(5000000000);
        expect(result.usageBefore).toBeCloseTo(0.81);
        expect(result.deleted).toEqual({ server_logs: 10, usage_snapshots: 2 });
        expect(pool.rows.server_logs).toHaveLength(40);
        expect(pool.rows.usage_snapshots).toHaveLength(8);
    });

    test('unset env at exactly 80% and under 80% of default does not delete', async () => {
        for (const frac of [0.8, 0.5]) {
            const pool = fakePool(Math.floor(DEFAULT_DB_CAPACITY_BYTES * frac));
            const result = await pruneIfOverCapacity(pool, { capacityEnv: undefined });
            expect(result.skipped).toBe('under_threshold');
            expect(result.capacitySource).toBe('default');
            expect(pool.deletes).toHaveLength(0);
            expect(pool.rows.server_logs).toHaveLength(50);
        }
    });

    test('env override changes the denominator', async () => {
        // 810 bytes is 81% of an env capacity of 1000, far under the default.
        const pool = fakePool(810);
        const result = await pruneIfOverCapacity(pool, { capacityEnv: '1000' });
        expect(result.capacitySource).toBe('env');
        expect(result.capacityBytes).toBe(1000);
        expect(result.deleted).toEqual({ server_logs: 10, usage_snapshots: 2 });
        // Same size with a larger env capacity stays under threshold.
        const pool2 = fakePool(810);
        const result2 = await pruneIfOverCapacity(pool2, { capacityEnv: '100000' });
        expect(result2.skipped).toBe('under_threshold');
        expect(result2.capacitySource).toBe('env');
        expect(pool2.deletes).toHaveLength(0);
    });

    test('invalid env warns and never deletes', async () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const pool = fakePool(9999999999);
            for (const capacityEnv of ['0', '-1', 'abc']) {
                const result = await pruneIfOverCapacity(pool, { capacityEnv });
                expect(result.skipped).toBe('capacity_invalid');
                expect(result.capacitySource).toBe('invalid');
            }
            expect(warn).toHaveBeenCalledTimes(3);
            expect(warn.mock.calls[0][0]).toContain('DB_CAPACITY_BYTES invalid');
            expect(pool.deletes).toHaveLength(0);
            expect(pool.rows.server_logs).toHaveLength(50);
        } finally {
            warn.mockRestore();
        }
    });
});
