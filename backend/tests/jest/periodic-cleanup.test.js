'use strict';

// Board 1557: long-interval cleanups must run once shortly after startup,
// ask readiness at each attempt (retrying while the database connects),
// and never overlap. The legacy patterns (plain setInterval, or registering
// behind a listen-time readiness check) fail these tests: the guard scan
// below flags the legacy snippet, and the fake-timer tests only pass with
// schedulePeriodicCleanup.

const fs = require('fs');
const path = require('path');
const { schedulePeriodicCleanup, FIRST_RUN_DELAY_MS, NOT_READY_RETRY_MS } = require('../../periodic-cleanup');

jest.mock('pg', () => ({ Pool: class {} }));

function fakeTimers() {
    const queue = [];
    let now = 0;
    const setTimeoutImpl = (fn, delay) => {
        const t = { fn, at: now + delay, cleared: false, unref() {} };
        queue.push(t);
        return t;
    };
    const clearTimeoutImpl = (t) => { if (t) t.cleared = true; };
    async function advance(ms) {
        const target = now + ms;
        for (;;) {
            const due = queue.filter(t => !t.cleared && t.at <= target).sort((a, b) => a.at - b.at)[0];
            if (!due) break;
            queue.splice(queue.indexOf(due), 1);
            now = due.at;
            await due.fn();
        }
        now = Math.max(now, target);
    }
    return { setTimeoutImpl, clearTimeoutImpl, advance, queue };
}

describe('schedulePeriodicCleanup', () => {
    test('first run about 5 minutes after startup, then on the interval', async () => {
        const timers = fakeTimers();
        const run = jest.fn(async () => {});
        schedulePeriodicCleanup({ intervalMs: 6 * 3600 * 1000, run, ...timers });
        await timers.advance(FIRST_RUN_DELAY_MS - 1);
        expect(run).not.toHaveBeenCalled();
        await timers.advance(1);
        expect(run).toHaveBeenCalledTimes(1);
        await timers.advance(6 * 3600 * 1000);
        expect(run).toHaveBeenCalledTimes(2);
    });

    test('database ready late: retries every minute until ready, then runs', async () => {
        const timers = fakeTimers();
        let ready = false;
        const run = jest.fn(async () => {});
        schedulePeriodicCleanup({ intervalMs: 3600 * 1000, ready: () => ready, run, ...timers });
        await timers.advance(FIRST_RUN_DELAY_MS + 3 * NOT_READY_RETRY_MS);
        expect(run).not.toHaveBeenCalled();
        ready = true;
        await timers.advance(NOT_READY_RETRY_MS);
        expect(run).toHaveBeenCalledTimes(1);
    });

    test('a slow run never overlaps the next one', async () => {
        const timers = fakeTimers();
        let release;
        let calls = 0;
        const run = jest.fn(() => (++calls === 1 ? new Promise(r => { release = r; }) : Promise.resolve()));
        const handle = schedulePeriodicCleanup({ intervalMs: 1000, firstDelayMs: 10, run, ...timers });
        const advancing = timers.advance(10);
        await Promise.resolve();
        expect(run).toHaveBeenCalledTimes(1);
        expect(handle.running).toBe(true);
        await timers.advance(10 * 1000);
        expect(run).toHaveBeenCalledTimes(1);
        release();
        await advancing;
        await timers.advance(1000);
        expect(run).toHaveBeenCalledTimes(2);
        handle.stop();
    });

    test('a failing run is reported and the schedule continues', async () => {
        const timers = fakeTimers();
        const onError = jest.fn();
        const run = jest.fn(async () => { throw new Error('boom'); });
        schedulePeriodicCleanup({ intervalMs: 1000, firstDelayMs: 10, run, onError, ...timers });
        await timers.advance(10);
        expect(onError).toHaveBeenCalledTimes(1);
        await timers.advance(1000);
        expect(run).toHaveBeenCalledTimes(2);
    });
});

describe('entity trash batch cleanup', () => {
    test('deletes expired rows in batches of 500 and keeps every unexpired row', async () => {
        const db = require('../../db');
        const rows = [];
        for (let i = 0; i < 1200; i++) rows.push({ id: i, expired: true });
        for (let i = 1200; i < 1210; i++) rows.push({ id: i, expired: false });
        const batchSizes = [];
        const fakePool = {
            async query(sql, params) {
                expect(sql).toMatch(/expires_at <= NOW\(\)/);
                expect(sql).toMatch(/LIMIT \$1/);
                const limit = params[0];
                const victims = rows.filter(r => r.expired).slice(0, limit);
                batchSizes.push(victims.length);
                for (const v of victims) rows.splice(rows.indexOf(v), 1);
                return { rowCount: victims.length };
            },
        };
        db._setPoolForTest(fakePool);
        try {
            const total = await db.cleanupExpiredTrash();
            expect(total).toBe(1200);
            expect(batchSizes).toEqual([500, 500, 200]);
            expect(rows).toHaveLength(10);
            expect(rows.every(r => !r.expired)).toBe(true);
            // Second run (old+new process during redeploy) deletes nothing.
            expect(await db.cleanupExpiredTrash()).toBe(0);
            expect(rows).toHaveLength(10);
        } finally {
            db._setPoolForTest(null);
        }
    });
});

// Guard: a new raw setInterval of 1 hour or more in backend/*.js must not
// ship without a startup first run. Use schedulePeriodicCleanup instead.
// Pre-existing jobs that already run once at startup (or are out of scope
// for board 1557) are allowlisted with the reason.
const ALLOWLIST = new Map([
    ['subscription.js:24 * 60 * 60 * 1000', 'runs 60s after startup; do not touch (board 1557)'],
    ['ai-helper-muse.js:HOUR_MS', 'drains at start and after 2 minutes'],
    ['ack-retry-sweep.js:intervalMs', 'initialDelayMs 5 minutes before the hourly interval'],
    ['retention-cleanup.js:intervalMs', 'scheduleDailyCleanup runs once shortly after startup'],
    ['hub-attachment-archive.js:everyMs', 'first tick after 4 minutes; interval is 10 minutes'],
    ['passive-health.js:ms', 'pre-existing hourly scheduler, out of scope for board 1557'],
    ['index.js:ACK_SWEEP_INTERVAL_MS', 'pending-ack sweeper, 60s default'],
    ['api_refs.js:SCAN_INTERVAL_MS', '5 minute default, initial scan at start'],
    ['entity-status.js:ms', 'sweeper clamped to at most 60s default'],
    ['idempotency-keys.js:ms', 'sweeper clamped to 5 minute default'],
    ['aihankapps-hub-drops.js:sweepMs', 'first sweep 1 minute after startup, retries each minute until DB ready'],
    ['aihankapps-coop-admin949.js:intervalMs', 'tick() runs at startup before the 6h interval'],
    ['aihankapps-hub-app1420.js:intervalMs', 'tick() runs at startup; interval defaults to 60s'],
]);

function evalNumeric(expr, consts) {
    const e = expr.trim();
    if (/^[A-Za-z_$][\w$]*$/.test(e)) {
        return Object.prototype.hasOwnProperty.call(consts, e) ? consts[e] : null;
    }
    if (!/^[0-9_+\-*/() ]+$/.test(e)) return null;
    try { return Function('"use strict"; return (' + e.replace(/_/g, '') + ')')(); } catch (_) { return null; }
}

function scanSource(file, src) {
    const consts = {};
    for (const m of src.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([0-9_][0-9_+\-*/() ]*?)(?:;|,|\n)/g)) {
        const v = evalNumeric(m[2], consts);
        if (v != null) consts[m[1]] = v;
    }
    const violations = [];
    let idx = 0;
    while ((idx = src.indexOf('setInterval(', idx)) !== -1) {
        let depth = 0, end = idx + 'setInterval'.length, lastComma = -1;
        for (; end < src.length; end++) {
            const c = src[end];
            if (c === '(') depth++;
            else if (c === ')') { depth--; if (depth === 0) break; }
            else if (c === ',' && depth === 1) lastComma = end;
        }
        idx = end + 1;
        if (lastComma === -1) continue;
        const delayExpr = src.slice(lastComma + 1, end).trim();
        const delay = evalNumeric(delayExpr, consts);
        const key = file + ':' + delayExpr;
        if (ALLOWLIST.has(key)) continue;
        if (delay == null || delay >= 3600 * 1000) {
            violations.push(key + (delay == null ? ' (unresolved delay)' : ' (' + delay + 'ms)'));
        }
    }
    return violations;
}

describe('guard: no new >=1h raw setInterval without a startup first run', () => {
    test('legacy pattern is flagged (old writing fails this test)', () => {
        const legacy = 'if (usePostgreSQL) { setInterval(async () => { await cleanup(); }, 6 * 60 * 60 * 1000); }';
        expect(scanSource('index.js', legacy)).toHaveLength(1);
        const legacyHourly = 'setInterval(tick, CLEANUP_INTERVAL); const CLEANUP_INTERVAL = 60 * 60 * 1000;';
        expect(scanSource('index.js', legacyHourly)).toHaveLength(1);
    });

    test('backend top-level files have no unallowlisted >=1h setInterval', () => {
        const backendDir = path.join(__dirname, '..', '..');
        const violations = [];
        for (const file of fs.readdirSync(backendDir)) {
            if (!file.endsWith('.js')) continue;
            violations.push(...scanSource(file, fs.readFileSync(path.join(backendDir, file), 'utf8')));
        }
        expect(violations).toEqual([]);
    });

    test('the five board-1557 jobs use schedulePeriodicCleanup', () => {
        const backendDir = path.join(__dirname, '..', '..');
        const index = fs.readFileSync(path.join(backendDir, 'index.js'), 'utf8');
        const redirect = fs.readFileSync(path.join(backendDir, 'redirect-router.js'), 'utf8');
        // device cleanup, borrow cleanup, trash, pending messages
        expect(index.match(/schedulePeriodicCleanup\(\{/g)).toHaveLength(4);
        // redirect event purge
        expect(redirect.match(/schedulePeriodicCleanup\(\{/g)).toHaveLength(1);
    });
});
