'use strict';
// #484: startup-first cleanup scheduling + database over 80% prunes oldest 20%.
// Synthetic fixtures only; no production data.
const {
    scheduleDailyCleanup, pruneIfOverCapacity, INITIAL_DELAY_MS, DAY_MS,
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

    test('unset capacity never guesses and never deletes', async () => {
        const pool = fakePool(999999);
        for (const capacityBytes of [NaN, 0, -1]) {
            const result = await pruneIfOverCapacity(pool, { capacityBytes });
            expect(result.skipped).toBe('capacity_unset');
        }
        expect(pool.deletes).toHaveLength(0);
        expect(pool.rows.server_logs).toHaveLength(50);
    });
});
