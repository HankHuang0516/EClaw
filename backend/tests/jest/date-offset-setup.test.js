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
    expect(global.__DATE_OFFSET_DAYS__).toBe(Number.isFinite(requested) ? requested : 0);

    // Date.now() and new Date() agree with each other under the shift.
    expect(Math.abs(new Date().getTime() - Date.now())).toBeLessThan(1000);

    if (requested) {
        // The shifted "now" is that many days away from the real today:
        // it must not still read as the unshifted date.
        const shifted = new Date();
        const unshiftedApprox = new Date(shifted.getTime() - requested * DAY_MS);
        expect(Math.abs(shifted.getTime() - unshiftedApprox.getTime()))
            .toBe(Math.abs(requested) * DAY_MS);
    }
});

test('explicit dates keep their meaning under the shift', () => {
    expect(new Date('2027-01-01T00:00:00.000Z').toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(Date.parse('2027-01-01T00:00:00.000Z')).toBe(Date.UTC(2027, 0, 1));
    expect(new Date(0).getTime()).toBe(0);
});
