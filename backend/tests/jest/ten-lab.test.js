const fs = require('fs');
const path = require('path');
const { questionPool, makeRound, starsFor, validCur } = require('../../public/AiHankApps/ten-lab/ten-lab.js');
const { openTab } = require('./helpers/mini-dom');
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

  test('Mac review fixes: layout, ten-bar, voice queue, every line used', () => {
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(dir, 'ten-lab.css'), 'utf8');
    const js = fs.readFileSync(path.join(dir, 'ten-lab.js'), 'utf8');
    // home demo frame + green start, done view with ones-rest only
    expect(html).toContain('id="demoFrame"');
    expect(html).toContain('id="onesRest"');
    expect(html).toContain('id="doneFrame"');
    expect(css).toMatch(/\.primary\{[^}]*#18a862/);
    // no ellipse dots, no text selection while dragging, ten-bar has 10 segments
    expect(css).toMatch(/\.dot\{[^}]*aspect-ratio:1/);
    expect(css).toMatch(/user-select:none/);
    expect(css).toMatch(/repeating-linear-gradient\(180deg,#35c476 0 8px,#d9f5e4 8px 11px\)/);
    expect(css).toMatch(/\.bar\{[^}]*height:110px/);
    // done view fits one screen: shrunk ten-frame so 下一題 is fully visible (360x640 / 1280x800)
    expect(css).toMatch(/\.doneFrameCard \.frame\{max-width:400px/);
    expect(css).toMatch(/@media\(max-height:700px\)[\s\S]*\.doneFrameCard \.frame\{max-width:252px\}/);
    // max question 89+9: 9 ten-bars stay on one row (shrink, never wrap),
    // place columns cannot push the ones box off screen, 8 rest dots fit 4 per row
    expect(css).toMatch(/\.placeRow\{[^}]*grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)/);
    expect(css).toMatch(/\.bars\{[^}]*flex-wrap:nowrap/);
    expect(css).toMatch(/\.bar\{[^}]*flex:1 1 0;min-width:0;max-width:36px/);
    expect(css).toMatch(/\.onesRest \.dot\{[^}]*flex:0 1 calc\(25% - 6px\)/);
    // done: all beads turn green, ones box gets only the rest
    expect(js).toContain("classList.add('green')");
    expect(js).toMatch(/for\(let i=0;i<rest;i\+\+\)ones\.appendChild/);
    // voice queue: one at a time, user tap stops current line
    expect(js).toContain('voiceQueue');
    expect(js).toContain('stopVoice');
    expect(js).toMatch(/addEventListener\('pointerdown'/);
    // split at hint step 2, sum after carry
    expect(js).toContain('split-${a}-${b}');
    expect(js.indexOf("say('carry'")).toBeLessThan(js.indexOf('say(`sum-${total}`'));
    // every fixed line id is actually played somewhere
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'lines.json'), 'utf8'));
    for (const l of m.lines) {
      if (/^(q|split|sum)-/.test(l.id)) continue;
      if (/^need-\d$/.test(l.id)) { expect(js).toContain('need-${need-placed}'); continue; }
      if (/^stars\d$/.test(l.id)) { expect(js).toContain("'stars'+st"); continue; }
      expect(js).toContain(`'${l.id}'`);
    }
  });
});

describe('ten-lab 返回與進度', () => {
  const code = fs.readFileSync(path.join(dir, 'ten-lab.js'), 'utf8');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const ids = [...html.matchAll(/ id="(\w+)"/g)].map(m => m[1]);
  let clock = 1.7e12;
  const visit = tab => tab.load(code, (document, El) => {
    for (const n of [1, 2]) { const b = new El('button'); b.className = 'level'; b.dataset.level = String(n); document.append(b); }
    ['game', 'result', 'parent'].forEach(id => { document.getElementById(id).hidden = true; });
  });
  const start = () => { clock += 1e6; return visit(openTab({ ids, now: () => clock })); };
  const screen = tab => ['home', 'game', 'result', 'parent'].filter(id => !tab.get(id).hidden).join();
  const need = tab => +tab.get('needText').textContent.replace(/\D/g, '');
  const tapTray = tab => tab.get('tray').firstChild.click();
  const settle = tab => { for (let i = 0; i < 8; i++) tab.tick(); };
  const solve = tab => { for (let n = need(tab); n > 0; n--) tapTray(tab); settle(tab); };
  const seen = tab => [tab.get('equation'), tab.get('qInfo'), tab.get('needText'), tab.get('score')].map(e => e.textContent);
  /* 走到要放 2 顆以上的題目，先放一顆 */
  const midRound = tab => {
    tab.get('startBtn').click(); solve(tab); tab.get('nextBtn').click();
    while (need(tab) < 2) { solve(tab); tab.get('nextBtn').click(); }
    tapTray(tab);
  };

  test('玩到一半按瀏覽器返回：回選階、不離開網站，接著玩回到同一題同一顆', () => {
    const tab = start(); midRound(tab);
    const before = seen(tab);
    tab.back();
    expect(tab.left).toBe(false); expect(screen(tab)).toBe('home');
    expect(tab.get('resumeBtn').hidden).toBe(false);
    expect(tab.get('resumeBtn').textContent).toMatch(/^繼續玩（一年級第 \d+ 題）$/);
    tab.get('resumeBtn').click();
    expect(screen(tab)).toBe('game'); expect(seen(tab)).toEqual(before);
    expect(tab.get('frame').querySelectorAll('.placed')).toHaveLength(1);
    tab.back(); tab.back();
    expect(tab.left).toBe(true); // 在選階再按一次才離開
  });
  test('重新整理留在原題；之後返回仍先回選階', () => {
    const tab = start(); midRound(tab);
    const before = seen(tab);
    tab.emit('pagehide'); visit(tab);
    expect(screen(tab)).toBe('game'); expect(seen(tab)).toEqual(before);
    tab.back(); expect(screen(tab)).toBe('home'); expect(tab.left).toBe(false);
  });
  test('畫面上的返回跟瀏覽器返回同一條路，連點兩下也不會離開', () => {
    const tab = start(); midRound(tab);
    tab.get('backBtn').click(); tab.get('backBtn').click();
    expect(tab.left).toBe(false); expect(screen(tab)).toBe('home');
    clock += 1000;
    tab.get('parentBtn').click(); expect(screen(tab)).toBe('parent');
    tab.back(); expect(screen(tab)).toBe('home'); expect(tab.left).toBe(false);
  });
  test('玩完一輪：結果頁返回回選階，不再出現「繼續玩」，每題只算一次', () => {
    const tab = start(); tab.get('startBtn').click();
    for (let i = 0; i < 10; i++) {
      solve(tab);
      if (i === 4) { tab.back(); tab.get('resumeBtn').click(); expect(tab.get('doneView').hidden).toBe(false); }
      tab.get('nextBtn').click();
    }
    expect(screen(tab)).toBe('result');
    const saved = JSON.parse(tab.storage['ten-lab-v1']);
    expect(saved.stats.played).toBe(10); expect(saved.rounds[1]).toBe(1);
    tab.back(); expect(screen(tab)).toBe('home'); expect(tab.left).toBe(false);
    expect(tab.get('resumeBtn').hidden).toBe(true);
  });
  test('限時挑戰離開時停錶，回來接著剩下的秒數', () => {
    const tab = visit(openTab({ ids, now: () => clock, stored: { 'ten-lab-v1': JSON.stringify({ challengeOpen: true }) } }));
    tab.get('challengeBtn').click(); clock += 20000; tab.back(); clock += 600000;
    expect(tab.get('resumeBtn').textContent).toBe('繼續挑戰（還剩 40 秒）');
    tab.get('resumeBtn').click(); expect(screen(tab)).toBe('game');
    expect(JSON.parse(tab.storage['ten-lab-v1']).cur.left).toBe(40000);
  });
  test('點回自己放的圓點不是答錯：只說還差幾個，畫面字和配音一致', () => {
    const tab = start(); midRound(tab); settle(tab); tab.spoken.length = 0;
    const left = need(tab);
    tab.get('frame').querySelector('.placed').click(); settle(tab);
    expect(need(tab)).toBe(left + 1);
    expect(tab.get('bubble').textContent).toBe(`還差 ${left + 1} 個。`);
    expect(tab.spoken).toEqual([`need-${left + 1}`]);
    const lines = JSON.parse(fs.readFileSync(path.join(dir, 'lines.json'), 'utf8')).lines;
    expect(lines.find(l => l.id === `need-${left + 1}`).text.replace(/\s/g, '')).toMatch(/^還差.個。$/);
  });
  test('存檔壞掉就當作沒有，不會打不開', () => {
    const ok = { mode: 'round', level: 1, round: [{ a: 8, b: 5 }], idx: 0, correct: 0, placed: 1, hints: 0, left: 0 };
    expect(validCur(ok)).toBe(ok);
    for (const bad of [null, {}, { ...ok, idx: 1 }, { ...ok, placed: 3 }, { ...ok, round: [{ a: 1, b: 1 }] }, { ...ok, level: 3 }, { ...ok, mode: 'challenge', left: 0 }]) expect(validCur(bad)).toBeNull();
  });
  test('換了程式就要換版本字串，手機才不會留著舊檔', () => {
    expect(html).toContain('ten-lab.js?v=1224c"'); expect(html).toContain('ten-lab.css?v=1224b"');
  });
});
