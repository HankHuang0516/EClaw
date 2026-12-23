const fs = require('fs');
const path = require('path');
const { questionPool, makeRound, starsFor } = require('../../public/AiHankApps/ten-lab/ten-lab.js');
const dir = path.join(__dirname, '../../public/AiHankApps/ten-lab');

describe('ten-lab #912', () => {
  test('level1 pool: ones make ten, sums 11-18', () => {
    for (const { a, b } of questionPool(1)) {
      expect(a).toBeGreaterThanOrEqual(6); expect(a + b).toBeGreaterThanOrEqual(11); expect(a + b).toBeLessThanOrEqual(18);
    }
    expect(questionPool(1).length).toBeGreaterThan(10);
  });
  test('level2 pool: two-digit plus one-digit with carry, total <=99', () => {
    for (const { a, b } of questionPool(2)) {
      expect(a).toBeGreaterThanOrEqual(16); expect(a % 10).toBeGreaterThanOrEqual(6);
      expect(a % 10 + b).toBeGreaterThanOrEqual(11); expect(a + b).toBeLessThanOrEqual(99);
    }
  });
  test('round: 10 unique, adjacent need differs', () => {
    let seed = 42; const rng = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (const level of [1, 2]) {
      const r = makeRound(level, rng);
      expect(r).toHaveLength(10);
      expect(new Set(r.map(q => q.a + '+' + q.b)).size).toBe(10);
      for (let i = 1; i < r.length; i++) expect(10 - r[i].a % 10).not.toBe(10 - r[i - 1].a % 10);
    }
  });
  test('stars thresholds', () => { expect(starsFor(9, 10)).toBe(3); expect(starsFor(7, 10)).toBe(2); expect(starsFor(3, 10)).toBe(1); });
  test('no zhuyin marks, no links to chinesewords/bpmf, buttons >=56px', () => {
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(dir, 'ten-lab.css'), 'utf8');
    expect(html).not.toMatch(/[ㄅ-ㄩ]/);
    expect(html).not.toMatch(/chinesewords|bpmf/);
    expect(css).toMatch(/min-height:56px/);
  });
  test('voice lines manifest covers every question, no TTS fallback', () => {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'lines.json'), 'utf8'));
    const ids = new Set(m.lines.map(l => l.id));
    expect(m.count).toBe(m.lines.length);
    for (const level of [1, 2]) for (const { a, b } of questionPool(level)) {
      expect(ids.has(`q-${a}-${b}`)).toBe(true);
      expect(ids.has(`split-${a}-${b}`)).toBe(true);
      expect(ids.has(`sum-${a + b}`)).toBe(true);
    }
    const js = fs.readFileSync(path.join(dir, 'ten-lab.js'), 'utf8');
    expect(js).not.toMatch(/speechSynthesis/);
  });
  test('screen wording matches teacher voice lines (Mac #912)', () => {
    const js = fs.readFileSync(path.join(dir, 'ten-lab.js'), 'utf8');
    expect(js).toContain('二年級，兩位數加一位數，滿十要進位。');
    expect(js).toContain('先把十格框湊滿，還差');
    expect(js).toContain('十棒飛到十位。');
    expect(js).toContain('分成');
    expect(js).not.toMatch(/記得進位喔|飛到十位囉|拆/);
  });
  test('portfolio catalog has ten-lab entry', () => {
    const cat = JSON.parse(fs.readFileSync(path.join(dir, '../app-catalog.json'), 'utf8'));
    const app = cat.apps.find(a => a.communityId === 'ten-lab');
    expect(app).toBeTruthy();
    expect(app.webUrl).toBe('https://eclawbot.com/AiHankApps/ten-lab/');
  });
});
