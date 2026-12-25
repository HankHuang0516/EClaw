'use strict';
// 2026-12-22: while one back-end was down every read of the alerts took about 100 seconds, and its readers gave up.
const { check, recordedRun } = require('../../scripts/aihankapps-hub-alerts');

const NOW = Date.parse('2026-12-22T10:14:30Z'), MIN = 60000;
const service = { id: 'timehut', name: 'Photo back-end', apps: ['timehut'], url: 'https://example.invalid/health' };
const bucket = (minutesAgo, checks, failures) => ({ at: new Date(Math.floor((NOW - minutesAgo * MIN) / (5 * MIN)) * 5 * MIN), checks, failures });
const poolOf = rows => ({ query: async () => { if (rows instanceof Error) throw rows; return { rows }; } });
function run(rows, answers) {
    let t = NOW, i = 0; const waits = [];
    return check(service, { pool: poolOf(rows), now: () => t, wait: async ms => { waits.push(ms); t += ms; },
        probe: async () => ({ id: service.id, ok: answers[Math.min(i++, answers.length - 1)], status: 502, ms: 5, at: t, info: null }) }).then(r => ({ r, waits, asked: i }));
}

test('the running server already recorded nineteen minutes of failures: one check, no waiting, and the run starts where the record does', async () => {
    const { r, waits, asked } = await run([bucket(0, 4, 4), bucket(5, 5, 5), bucket(10, 5, 5), bucket(15, 5, 5), bucket(20, 5, 1)], [false]);
    expect([asked, waits]).toEqual([1, []]);
    expect(r).toMatchObject({ ok: false, failingSince: bucket(15).at.getTime() });
});

test('a back-end that answers now is up, whatever the record says', async () => {
    const { r, waits } = await run([bucket(0, 4, 4), bucket(5, 5, 5)], [true]);
    expect([r.ok, 'failingSince' in r, waits]).toEqual([true, false, []]);
});

test.each([
    ['no record', []],
    ['the newest record has a good check', [bucket(0, 4, 3), bucket(5, 5, 5)]],
    ['the record stopped fifteen minutes ago', [bucket(16, 5, 5), bucket(21, 5, 5)]],
    ['only one failed check so far', [bucket(0, 1, 1), bucket(5, 5, 0)]],
    ['the table cannot be read', new Error('no table')],
])('%s: it is asked again for ninety seconds as before', async (_name, rows) => {
    const { r, waits } = await run(rows, [false]);
    expect(waits.reduce((a, b) => a + b, 0)).toBe(90000);
    expect(r).toMatchObject({ ok: false, failingSince: NOW });
});

test('a gap in the record ends the run', async () => {
    expect(await recordedRun(poolOf([bucket(0, 4, 4), bucket(5, 5, 5), bucket(40, 5, 5)]), service, NOW)).toBe(bucket(5).at.getTime());
});
