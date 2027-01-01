/**
 * Opt-in clock shift for time-bomb test runs (board 1584).
 *
 * Usage:
 *   DATE_OFFSET_DAYS=45 npm test    # run the whole suite as if 45 days later
 *   DATE_OFFSET_DAYS=400 npm test   # ... or 400 days later
 *
 * Without the variable (CI, normal runs) this file does nothing.
 *
 * Why a setup file: Jest workers do not inherit NODE_OPTIONS preloads, so
 * `NODE_OPTIONS=--require ...` silently leaves every worker on today's date
 * and a "+400 days" run proves nothing. setupFiles run inside each worker,
 * before the test file and the modules it requires.
 *
 * Only the JS clock is shifted: `new Date()` and `Date.now()`. Explicit dates
 * (`new Date('2027-01-01')`, Date.parse, Date.UTC) keep their meaning, and
 * timers, performance.now, file mtimes and Intl formatting of "now" are not
 * shifted.
 */
'use strict';

const days = Number(process.env.DATE_OFFSET_DAYS || 0);
global.__DATE_OFFSET_DAYS__ = Number.isFinite(days) ? days : 0;

if (global.__DATE_OFFSET_DAYS__) {
    const RealDate = Date;
    const offsetMs = global.__DATE_OFFSET_DAYS__ * 24 * 60 * 60 * 1000;
    class ShiftedDate extends RealDate {
        constructor(...args) {
            if (args.length === 0) super(RealDate.now() + offsetMs);
            else super(...args);
        }
        static now() { return RealDate.now() + offsetMs; }
    }
    global.Date = ShiftedDate;
}
