'use strict';
/* Board card 1347 old-error replay: every invariant must go red on the
 * shape of a past unreconciled-numbers failure and green on reconciled
 * numbers. Synthetic numbers only. */
const { CHECKS, runAll } = require('../../aihankapps-invariant-checks');

const cases = [
  ['I1', false, { produced: 10, published: 6, pending: 2, discarded: 1 }],
  ['I1', true, { produced: 10, published: 6, pending: 3, discarded: 1 }],
  ['I2', false, { total: 21, parts: { selling: 10, sold: 2, deleted: 9, unknown: 1 } }],
  ['I2', true, { total: 21, parts: { selling: 10, sold: 2, deleted: 9, unknown: 0 } }],
  ['I3', false, { recorded: 50, breakdown: [30, 18], external: 48, explainedDiff: 0 }],
  ['I3', true, { recorded: 48, breakdown: [30, 18], external: 50, explainedDiff: 2 }],
  ['I5', false, { text: 'see #7172', urls: ['https://example.com/tasks/1/attachments/42.webp'] }],
  ['I5', true, { text: 'see board card 1347', urls: ['https://example.com/tasks/1/attachments/42?filename=a.webp'] }],
  ['I6', false, { lines: [{ name: 'a', expected: 12, actual: 10 }] }],
  ['I6', true, { lines: [{ name: 'a', expected: 12, actual: 10, owner: 'muse-x' }, { name: 'b', expected: 1, actual: 1 }] }],
  ['I7', false, { checked: 35, items: Array.from({ length: 35 }, () => ({ owner: 'x', schedule: 'x', faces: 'x' })), reported: { owner: 22, schedule: 5, faces: 29 } }],
  ['I7', true, { checked: 2, items: [{ owner: 'x', schedule: 'x', faces: 'x' }, { owner: '缺', schedule: 'x', faces: '缺' }], reported: { owner: 1, schedule: 0, faces: 1 } }],
];

describe('invariant checks (board card 1347)', () => {
  test.each(cases)('%s ok=%s', (id, expectedOk, input) => {
    const r = CHECKS[id](input);
    expect(r.id).toBe(id);
    expect(r.ok).toBe(expectedOk);
    expect(typeof r.detail).toBe('string');
  });
  test('I5 only text / only urls / urls as string', () => {
    expect(CHECKS.I5({ text: 'see board card 1347' }).ok).toBe(true);
    expect(CHECKS.I5({ urls: ['https://example.com/tasks/1/attachments/42'] }).ok).toBe(true);
    expect(CHECKS.I5({ text: 'ok', urls: 'https://example.com/' }).ok).toBe(false);
  });
  test('malformed input fails instead of throwing', () => {
    for (const fn of Object.values(CHECKS)) expect(fn().ok).toBe(false);
    expect(runAll().ok).toBe(false);
  });
});
