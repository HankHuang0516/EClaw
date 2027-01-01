/**
 * The +45/+400-day runs (board 1584) are only evidence if the shifted clock
 * really reaches the Jest worker. NODE_OPTIONS preloads do not, which is why
 * the shift lives in a setupFile; this test pins that wiring.
 *
 * Run it shifted to see it bite:
 *   DATE_OFFSET_DAYS=400 npx jest tests/jest/date-offset-setup.test.js
 */
'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;

test('the worker clock carries the requested DATE_OFFSET_DAYS shift', () => {
    const requested = Number(process.env.DATE_OFFSET_DAYS || 0);
    const expectedDays = Number.isFinite(requested) ? requested : 0;

    // Compare against a clock the setup file does not shift:
    // performance.timeOrigin + performance.now() is the real (unshifted) now.
    // Deriving "unshifted" from the shifted Date instead would pass even if
    // the shift never reached this worker.
    const unshiftedNow = performance.timeOrigin + performance.now();
    expect(Math.abs((Date.now() - unshiftedNow) - expectedDays * DAY_MS))
        .toBeLessThan(5000);

    expect(global.__DATE_OFFSET_DAYS__).toBe(expectedDays);

    // Date.now() and new Date() agree with each other under the shift.
    expect(Math.abs(new Date().getTime() - Date.now())).toBeLessThan(1000);
});

test('explicit dates keep their meaning under the shift', () => {
    expect(new Date('2027-01-01T00:00:00.000Z').toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(Date.parse('2027-01-01T00:00:00.000Z')).toBe(Date.UTC(2027, 0, 1));
    expect(new Date(0).getTime()).toBe(0);
});
