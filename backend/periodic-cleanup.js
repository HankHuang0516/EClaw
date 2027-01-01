'use strict';

// Periodic cleanup scheduling (board 1557).
//
// Long-interval jobs used to be plain setInterval: with frequent redeploys
// the first tick could be postponed for days, and jobs registered behind a
// "database ready?" check at listen time never started at all. This helper
// runs the job once shortly after startup, asks readiness at every attempt
// (retrying a minute later while not ready), then repeats on the original
// interval. Attempts are chained with setTimeout, so a slow run can never
// overlap the next one.

const FIRST_RUN_DELAY_MS = 5 * 60 * 1000;
const NOT_READY_RETRY_MS = 60 * 1000;

function schedulePeriodicCleanup({
    intervalMs,
    firstDelayMs = FIRST_RUN_DELAY_MS,
    retryMs = NOT_READY_RETRY_MS,
    ready = () => true,
    run,
    onError = () => {},
    setTimeoutImpl = setTimeout,
    clearTimeoutImpl = clearTimeout,
} = {}) {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new TypeError('intervalMs must be a positive number');
    if (typeof run !== 'function') throw new TypeError('run must be a function');

    let stopped = false;
    let running = false;
    let timer = null;

    function schedule(delayMs) {
        if (stopped) return;
        timer = setTimeoutImpl(attempt, delayMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
    }

    async function attempt() {
        if (stopped || running) return;
        let isReady = false;
        try { isReady = !!ready(); } catch (_) { isReady = false; }
        if (!isReady) { schedule(retryMs); return; }
        running = true;
        try {
            await run();
        } catch (err) {
            try { onError(err); } catch (_) { /* reporting must not kill the schedule */ }
        } finally {
            running = false;
            schedule(intervalMs);
        }
    }

    schedule(firstDelayMs);
    return {
        stop() {
            stopped = true;
            if (timer) clearTimeoutImpl(timer);
            timer = null;
        },
        get running() { return running; },
    };
}

module.exports = { schedulePeriodicCleanup, FIRST_RUN_DELAY_MS, NOT_READY_RETRY_MS };
