const m = require('../../aihankapps-hub/hub-ux293.js');
describe('hub ux293 link helpers', () => {
  test('types', () => {
    expect(m.linkType('https://github.com/a/b/pull/3')).toBe('PR');
    expect(m.linkType('https://x.test/a.pdf')).toBe('PDF');
    expect(m.linkType('https://x.test/a.mp4')).toBe('影片');
  });
  test('shorten keeps bound', () => { expect(m.shorten('x'.repeat(80)).length).toBe(48); });
  test('broken', () => {
    expect(m.brokenReason({ getAttribute: () => '#', dataset: {} })).toBeTruthy();
    expect(m.brokenReason({ getAttribute: () => '/ok', dataset: {}, href: 'https://x.test/ok' })).toBe('');
  });
});
