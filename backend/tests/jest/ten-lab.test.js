const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const { questionPool, makeRound, starsFor, validCur, makeChoices, answerOf, targetOf, eqText, subFormula, subFormulaNote } = require('../../public/AiHankApps/ten-lab/ten-lab.js');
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
  test('三個選項：只有一個對，另外兩個是常見錯法，正解不固定在同一格', () => {
    for (const level of [1, 2]) {
      const place = [0, 0, 0], rank = new Set();
      for (const { a, b } of questionPool(level)) for (let k = 0; k < 6; k++) {
        const total = a + b, c = makeChoices(a, b);
        expect(c).toHaveLength(3); expect(new Set(c).size).toBe(3);
        expect(c.filter(n => n === total)).toHaveLength(1);
        const wrong = c.filter(n => n !== total), taken = 10 - a % 10;
        for (const n of wrong) { expect(n).toBeGreaterThan(0); expect(n).toBeLessThan(100); }
        expect(wrong.filter(n => Math.abs(n - total) === 1)).toHaveLength(1); // 差 1
        expect(wrong.filter(n => [10, taken].includes(Math.abs(n - total)))).not.toHaveLength(0); // 少進位、差 10、忘了扣掉拿去湊的
        place[c.indexOf(total)]++; rank.add([...c].sort((x, y) => x - y).indexOf(total));
      }
      const all = place[0] + place[1] + place[2];
      for (const n of place) expect(n / all).toBeGreaterThan(0.2);
      expect(rank.size).toBe(3); // 不會每次都是中間那個數
    }
  });
  test('每一句配音都有檔案，內容就是清單上那一個', () => {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'lines.json'), 'utf8'));
    const bad = m.lines.filter(l => { try { return createHash('sha256').update(fs.readFileSync(path.join(dir, l.file))).digest('hex').slice(0, 16) !== l.sha256; } catch (_) { return true; } });
    expect(bad.map(l => l.id)).toEqual([]);
  });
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
    expect(js).not.toMatch(/記得進位喔|飛到十位囉/);
  });
  test('portfolio catalog has ten-lab entry', () => {
    const cat = JSON.parse(fs.readFileSync(path.join(dir, '../app-catalog.json'), 'utf8'));
    const app = cat.apps.find(a => a.communityId === 'ten-lab');
    expect(app).toBeTruthy();
    expect(app.webUrl).toBe('https://eclawbot.com/AiHankApps/ten-lab/');
    // 遊戲已經有減法：介紹要寫到，首頁搜「減法」才找得到；三處同一句，每種語言都有翻譯
    expect(app.desc).toMatch(/加減法/);
    expect(app.desc).toContain('減法');
    for (const file of ['../index.html', '../app-catalog.js']) expect(fs.readFileSync(path.join(dir, file), 'utf8')).toContain(app.desc);
    const i18n = path.join(dir, '../coop-leaderboard/i18n');
    const files = fs.readdirSync(i18n).filter(f => f.endsWith('.js'));
    expect(files.length).toBeGreaterThanOrEqual(14);
    for (const file of files) expect(fs.readFileSync(path.join(i18n, file), 'utf8')).toContain(JSON.stringify(app.desc) + ':');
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
    expect(css).toMatch(/repeating-linear-gradient\(180deg,#35c476 0 7\.3%,#d9f5e4 7\.3% 10%\)/);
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
    expect(js.indexOf("say('carry'")).toBeLessThan(js.indexOf('sumId(total)'));
    // every fixed line id is actually played somewhere
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'lines.json'), 'utf8'));
    for (const l of m.lines) {
      if (/^(sub-)?(q|split|sum)-/.test(l.id)) continue;
      if (/^sub-need-\d$/.test(l.id)) { expect(js).toContain('sub-need-${need-placed}'); continue; }
      if (/^sub-done-\d$/.test(l.id)) { expect(js).toContain('sub-done-${b}'); continue; }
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
    for (const o of ['add', 'sub']) { const b = new El('button'); b.className = 'op'; b.dataset.op = o; document.append(b); }
    ['game', 'result', 'parent'].forEach(id => { document.getElementById(id).hidden = true; });
  });
  const start = () => { clock += 1e6; return visit(openTab({ ids, now: () => clock })); };
  const screen = tab => ['home', 'game', 'result', 'parent'].filter(id => !tab.get(id).hidden).join();
  const need = tab => +tab.get('needText').textContent.replace(/\D/g, '');
  const tapTray = tab => tab.get('tray').firstChild.click();
  const settle = tab => { for (let i = 0; i < 8; i++) tab.tick(); };
  const fill = tab => { for (let n = need(tab); n > 0; n--) tapTray(tab); settle(tab); clock += 1000; };
  const total = tab => tab.get('equation').textContent.match(/\d+/g).reduce((x, y) => +x + +y);
  const choice = (tab, ok) => tab.get('choices').children.find(b => !b.disabled && (+b.textContent === total(tab)) === ok);
  const pick = (tab, ok) => { choice(tab, ok).click(); settle(tab); clock += 1000; };
  const next = tab => { tab.get('nextBtn').click(); clock += 1000; };
  const solve = tab => { if (!tab.get('playView').hidden) fill(tab); pick(tab, true); };
  const seen = tab => [tab.get('equation'), tab.get('qInfo'), tab.get('needText'), tab.get('score')].map(e => e.textContent);
  /* 走到要放 2 顆以上的題目，先放一顆 */
  const midRound = tab => {
    tab.get('startBtn').click(); solve(tab); next(tab);
    while (need(tab) < 2) { solve(tab); next(tab); }
    tapTray(tab);
  };

  test('首頁的紀錄一個年級一行，不會只剩「0 星」掉到下一行', () => {
    expect(text(start(), 'homeProgress').split('\n')).toEqual(['一年級完成 0 輪・最佳 0 星', '二年級完成 0 輪・最佳 0 星']);
  });
  test('玩到一半按瀏覽器返回：回選階、不離開網站，接著玩回到同一題同一顆', () => {
    const tab = start(); midRound(tab);
    const before = seen(tab);
    tab.back();
    expect(tab.left).toBe(false); expect(screen(tab)).toBe('home');
    expect(tab.get('resumeBtn').hidden).toBe(false);
    expect(tab.get('resumeBtn').textContent).toMatch(/^繼續玩（加法一年級第 \d+ 題）$/);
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
      if (i === 4) { tab.back(); tab.get('resumeBtn').click(); expect(tab.get('doneView').hidden).toBe(false); expect(tab.get('nextBtn').hidden).toBe(false); clock += 1000; }
      next(tab);
    }
    expect(screen(tab)).toBe('result');
    const saved = JSON.parse(tab.storage['ten-lab-v1']);
    expect(saved.answers.played).toBe(10); expect(saved.answers.right).toBe(10); expect(saved.rounds[1]).toBe(1);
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
  const hint = (tab, times) => { for (let i = 0; i < times; i++) tab.get('hintBtn').click(); };
  const text = (tab, id) => tab.get(id).textContent.replace(/\u00a0/g, ' '); // 不斷行空格當一般空格比

  test('湊滿十之後答案不會自己出現：等孩子從三個裡選，選對才有下一題', () => {
    for (const level of [1, 2]) {
      const tab = start(); tab.document.querySelectorAll('.level')[level - 1].click(); tab.get('startBtn').click(); settle(tab);
      const eq = text(tab, 'equation'); fill(tab);
      expect(text(tab, 'doneEq')).toBe(eq); expect(eq).toMatch(/= \?$/);
      expect(tab.get('choices').hidden).toBe(false); expect(tab.get('choices').children).toHaveLength(3);
      expect(tab.get('nextBtn').hidden).toBe(true);
      expect(tab.spoken.slice(-1)).toEqual(['ask']); expect(tab.spoken.join()).not.toMatch(/sum-|right/);
      expect(text(tab, 'askText')).toBe('合起來是多少？選一個答案。');
      const n = total(tab); pick(tab, true);
      expect(text(tab, 'doneEq')).toMatch(new RegExp(`^\\d+ \\+ \\d = \\d+ \\+ \\d = ${n}$`));
      expect(tab.get('choices').hidden).toBe(true); expect(tab.get('nextBtn').hidden).toBe(false);
      expect(tab.spoken.slice(-2)).toEqual(['right', `sum-${n}`]); expect(text(tab, 'askText')).toBe('答對了，你真棒！');
    }
  });
  test('選錯：那一個不能再選、十位個位閃一下、留在同一題；再選對也不算答對', () => {
    const tab = start(); tab.get('startBtn').click(); fill(tab);
    const wrong = choice(tab, false); wrong.click(); settle(tab); clock += 1000;
    expect(wrong.disabled).toBe(true); expect(wrong.classList.contains('miss')).toBe(true);
    expect(tab.spoken.slice(-1)).toEqual(['wrong']); expect(text(tab, 'askText')).toBe('差一點，看看十位和個位，再選一次。');
    for (const id of ['tensBox', 'onesBox']) expect(tab.get(id).classList.contains('blink')).toBe(true);
    expect(text(tab, 'doneEq')).toMatch(/= \?$/); expect(tab.get('nextBtn').hidden).toBe(true);
    pick(tab, false); // 兩個都選錯，剩下對的那個
    expect(tab.get('choices').children.filter(b => !b.disabled)).toHaveLength(1);
    solve(tab); next(tab);
    const { answers } = JSON.parse(tab.storage['ten-lab-v1']);
    expect(answers).toMatchObject({ played: 1, right: 0, retry: 1 });
  });
  test('只亂點不會全部答對：每題都按第一個，結算寫真的答對幾題', () => {
    let right = 0;
    for (let k = 0; k < 6; k++) {
      const tab = start(); tab.get('startBtn').click(); let mine = 0;
      for (let i = 0; i < 10; i++) {
        fill(tab);
        for (let c = 0; c < 3 && !tab.get('choices').hidden; c++) { if (+tab.get('choices').children[c].textContent === total(tab) && c === 0) mine++; tab.get('choices').children[c].click(); settle(tab); clock += 1000; }
        next(tab);
      }
      expect(text(tab, 'resultText')).toContain(`答對 ${mine} / 10 題`); expect(text(tab, 'resultText')).toContain(`多試才對 ${10 - mine} 題`);
      right += mine;
    }
    expect(right).toBeLessThan(45);
  });
  test('答對＝第一次就選對而且老師沒陪做；星星：多試或陪做 1 題以內 3 顆、3 題以內 2 顆、其他 1 顆', () => {
    for (const [retry, helped, stars] of [[0, 0, 3], [1, 0, 3], [0, 1, 3], [1, 1, 2], [3, 0, 2], [2, 2, 1], [10, 0, 1]]) {
      const tab = start(); tab.get('startBtn').click(); let most = 0;
      for (let i = 0; i < 10; i++) {
        if (i < helped) { hint(tab, 3); settle(tab); }
        if (!tab.get('playView').hidden) fill(tab); else clock += 1000;
        if (i >= helped && i < helped + retry) pick(tab, false);
        pick(tab, true);
        const lit = text(tab, 'score').split('★').length - 1; expect(lit).toBeGreaterThanOrEqual(most); most = lit;
        next(tab);
      }
      expect(text(tab, 'resultText')).toContain(`答對 ${10 - retry - helped} / 10 題，拿到 ${stars} 顆星`);
      expect(text(tab, 'resultText')).toContain(`多試才對 ${retry} 題、按提示 ${helped * 3} 次`);
      if (helped) expect(text(tab, 'resultText')).toContain(`老師陪做 ${helped} 題`); else expect(text(tab, 'resultText')).not.toContain('陪做');
      expect(text(tab, 'stars')).toBe('★'.repeat(stars) + '☆'.repeat(3 - stars));
      expect(most).toBeLessThanOrEqual(stars); // 過程中亮的星星不會比最後拿到的多
    }
  });
  test('限時挑戰也要選答案，數的是答對幾題；時間到還沒選的不算', () => {
    let everyTick; // 倒數計時
    const tab = visit(openTab({ ids, now: () => clock, stored: { 'ten-lab-v1': JSON.stringify({ challengeOpen: true }) }, globals: { setInterval: fn => { everyTick = fn; return 1; } } }));
    tab.get('challengeBtn').click(); settle(tab);
    for (let i = 0; i < 12; i++) { // 超過 10 題會重新出題，題數要接著算
      fill(tab); if (i === 3) pick(tab, false); pick(tab, true); next(tab);
    }
    fill(tab); clock += 61000; everyTick();
    expect(screen(tab)).toBe('result');
    expect(text(tab, 'resultText')).toBe('60 秒答對 11 題。\n多試才對 1 題、按提示 0 次。\n玩完挑戰就有 1 顆星。');
    expect(text(tab, 'stars')).toBe('★');
  });
  test('手機橫放蓋上「請把手機轉直」：同一題還在、挑戰的秒數停住，轉直接著算', () => {
    let everyTick, turned; const lying = { matches: false, addEventListener: (_type, fn) => { turned = fn; } }, asked = [];
    const tab = visit(openTab({ ids, now: () => clock, stored: { 'ten-lab-v1': JSON.stringify({ challengeOpen: true }) },
      globals: { setInterval: fn => { everyTick = fn; return 1; }, matchMedia: q => { asked.push(q); return lying; } } }));
    tab.get('challengeBtn').click(); settle(tab); fill(tab); clock += 10000; everyTick();
    const question = text(tab, 'equation'), seconds = text(tab, 'timer');
    expect(seconds).toMatch(/ (49|50) 秒$/);
    lying.matches = true; turned(); everyTick(); clock += 90000; everyTick();
    expect([screen(tab), text(tab, 'equation'), text(tab, 'timer')]).toEqual(['game', question, seconds]);
    lying.matches = false; turned(); everyTick();
    expect(text(tab, 'timer')).toBe(seconds);
    clock += 51000; everyTick(); expect(screen(tab)).toBe('result');
    // 蓋住的條件：只有觸控的矮螢幕橫放；程式和樣式同一句，平板和電腦不會出現
    const when = '(orientation:landscape) and (max-height:499px) and (pointer:coarse)', css = fs.readFileSync(path.join(dir, 'ten-lab.css'), 'utf8');
    expect(asked).toEqual([when]); expect(css).toContain(`@media${when}{`); expect(css).toContain('.rotate{display:none}');
    expect(fs.readFileSync(path.join(dir, 'index.html'), 'utf8')).toContain('<h2 id="rotateTitle">請把手機轉直</h2>');
  });
  test('手機橫放念一次「請把手機轉直」，按「點我聽」再念；橫著時不念別的，轉直後照常', () => {
    let turned; const lying = { matches: false, addEventListener: (_type, fn) => { turned = fn; } };
    const tab = visit(openTab({ ids, now: () => clock, globals: { matchMedia: () => lying } }));
    tab.get('startBtn').click(); settle(tab); tab.spoken.length = 0;
    lying.matches = true; turned(); settle(tab); expect(tab.spoken).toEqual(['turn-phone']);
    tab.get('rotateSay').click(); settle(tab); expect(tab.spoken).toEqual(['turn-phone', 'turn-phone']);
    tab.get('hintBtn').click(); settle(tab); expect(tab.spoken).toHaveLength(2);
    lying.matches = false; turned(); settle(tab); expect(tab.spoken).toHaveLength(2);
    tab.get('listenBtn').click(); settle(tab); expect(tab.spoken[2]).toBe('listen');
    const flat = { matches: true, addEventListener() {} }; // 一打開就是橫的：先念這句，歡迎詞等轉直後第一次點
    const opened = visit(openTab({ ids, now: () => clock, globals: { matchMedia: () => flat } })); settle(opened);
    expect(opened.spoken).toEqual(['turn-phone']);
  });
  test('平板直放：內容放寬到 760，圓點和按鈕一起放大', () => {
    const css = fs.readFileSync(path.join(dir, 'ten-lab.css'), 'utf8');
    const tablet = css.slice(css.indexOf('@media(min-width:700px) and (min-height:900px) and (orientation:portrait){'));
    expect(tablet).toMatch(/^@media[^{]+\{\s*\.app\{max-width:760px;/); expect(tablet).toContain('.tray .dot{width:68px;height:68px;'); expect(tablet).toContain('.actions button{min-height:78px;');
  });
  test('停在選答案那一步離開或重新整理：回來還是同三個選項，選錯過的還是不能選', () => {
    for (const leave of [tab => { tab.back(); tab.get('resumeBtn').click(); }, tab => { tab.emit('pagehide'); visit(tab); }]) {
      const tab = start(); tab.get('startBtn').click(); fill(tab); pick(tab, false);
      const look = () => tab.get('choices').children.map(b => b.textContent + b.disabled).join(), before = look();
      leave(tab); clock += 1000;
      expect(screen(tab)).toBe('game'); expect(tab.get('doneView').hidden).toBe(false); expect(look()).toBe(before);
      expect(text(tab, 'doneEq')).toMatch(/= \?$/); expect(tab.get('nextBtn').hidden).toBe(true);
      pick(tab, true); leave(tab); clock += 1000; // 選對之後再離開，不會再問一次、也不會多算
      expect(tab.get('nextBtn').hidden).toBe(false); expect(tab.get('choices').hidden).toBe(true);
      expect(JSON.parse(tab.storage['ten-lab-v1']).answers).toMatchObject({ played: 1, right: 0, retry: 1 });
    }
  });
  test('答案按鈕一出現就能按，不用等配音念完', () => {
    const tab = start(); tab.get('startBtn').click();
    tab.document.fire('pointerdown'); for (let n = need(tab); n > 0; n--) tapTray(tab);
    clock += 950; while (tab.get('doneView').hidden) tab.tick();
    choice(tab, true).click(); expect(tab.get('nextBtn').hidden).toBe(false);
  });
  test('連點不會誤選、也不會跳過慶祝畫面', () => {
    const tab = start(); tab.get('startBtn').click(); tab.document.fire('pointerdown'); fill(tab); clock -= 1000; // 手還在連點，剛換畫面的那一下不算
    choice(tab, false).click(); expect(choice(tab, false).disabled).toBe(false); expect(tab.get('choices').children.some(b => b.disabled)).toBe(false);
    clock += 1000; choice(tab, true).click(); tab.get('nextBtn').click();
    expect(tab.get('doneView').hidden).toBe(false); clock += 1000; tab.get('nextBtn').click(); expect(tab.get('doneView').hidden).toBe(true);
  });
  test('家長紀錄：答對、多試、提示分開寫；以前沒問答案的題數另外寫，不算成答對', () => {
    const stats = { played: 30, correct: 28, byLevel: { 1: { p: 20, c: 19 }, 2: { p: 10, c: 9 } }, errors: { need: 0, split: 7, rest: 0, carry: 0 }, days: {} };
    const oldCur = { mode: 'round', level: 1, round: [{ a: 8, b: 5 }, { a: 9, b: 4 }], idx: 1, correct: 1, solved: 1, used: 2, placed: 0, hints: 2, left: 0 };
    const tab = visit(openTab({ ids, now: () => clock, stored: { 'ten-lab-v1': JSON.stringify({ stats, cur: oldCur, rounds: { 1: 2, 2: 1 }, best: { 1: 3, 2: 3 } }) } }));
    expect(tab.get('resumeBtn').hidden).toBe(true); // 舊的半輪前面幾題沒問答案，接著玩會算不準，請孩子重開一輪
    tab.get('parentBtn').click();
    expect(text(tab, 'parentStats')).toMatch(/答對 0 \/ 0 題/); expect(text(tab, 'parentStats')).toMatch(/以前完成的 30 題沒有問答案，不算在上面/);
    clock += 1000; tab.back(); tab.document.querySelectorAll('.level')[1].click(); tab.get('startBtn').click();
    hint(tab, 1); fill(tab); pick(tab, false); pick(tab, true); next(tab); solve(tab);
    tab.back(); tab.get('parentBtn').click();
    const t = text(tab, 'parentStats');
    expect(t).toMatch(/答對 1 \/ 2 題/); expect(t).toMatch(/一年級 0 \/ 0 題、二年級 1 \/ 2 題/); expect(t).toMatch(/多試才對 1 題、老師陪做 0 題<br>按提示 1 次/); expect(t).toMatch(/以前完成的 30 題/);
    const saved = JSON.parse(tab.storage['ten-lab-v1']);
    expect({ ...saved.stats, days: {} }).toEqual(stats); expect(saved.best).toEqual({ 1: 3, 2: 3 }); // 舊紀錄不刪、不改
    const fresh = start(); fresh.get('parentBtn').click(); expect(text(fresh, 'parentStats')).not.toMatch(/以前/);
    expect(html).not.toMatch(/看不出/); expect(html).toContain('答對＝第一次就選對，而且老師沒有陪做');
  });
  test('二年級一開始就看得到幾個十：49 + 9 有 4 根十棒、9 顆圓點；一年級沒有十棒', () => {
    const open = (level, a, b) => {
      const tab = start(); tab.document.querySelectorAll('.level')[level - 1].click(); tab.get('startBtn').click(); tab.back();
      const saved = JSON.parse(tab.storage['ten-lab-v1']); saved.cur.round = [{ a, b }]; tab.storage['ten-lab-v1'] = JSON.stringify(saved);
      const again = visit(openTab({ ids, now: () => clock, stored: tab.storage })); again.get('resumeBtn').click();
      expect(again.get('playView').hidden).toBe(false);
      return again;
    };
    for (const [a, b, tens] of [[49, 9, 4], [16, 5, 1], [89, 9, 8]]) {
      const tab = open(2, a, b);
      expect(tab.get('tensNow').hidden).toBe(false);
      expect(tab.get('tensNow').querySelectorAll('.bar')).toHaveLength(tens);
      expect(text(tab, 'tensLabel')).toBe(`${tens} 個十`);
      expect(tab.get('frame').querySelectorAll('.blue')).toHaveLength(a % 10);
      expect(text(tab, 'onesLabel')).toBe(`${a % 10} 個一`);
      fill(tab); // 湊滿多一根新的，答案還沒出現
      expect(tab.get('tensBars').querySelectorAll('.bar')).toHaveLength(tens + 1);
      expect(text(tab, 'doneEq')).toBe(`${a} + ${b} = ?`);
      pick(tab, true); expect(text(tab, 'doneEq')).toBe(`${a} + ${b} = ${(tens + 1) * 10} + ${(a + b) % 10} = ${a + b}`);
    }
    const one = open(1, 8, 5);
    expect(['tensNow', 'tensLabel', 'onesLabel'].map(id => one.get(id).hidden)).toEqual([true, true, true]);
    expect(one.get('tensNow').querySelectorAll('.bar')).toHaveLength(0);
  });
  test('練習日期照裝置當地時間：台灣早上 7:30 算當天，以前的紀錄不動', () => {
    /* 時區要在行程開始前設定，所以另開一個 node 來玩 */
    const page = path.join(dir, 'ten-lab.js'), helper = path.join(__dirname, 'helpers/mini-dom.js');
    const stats = { played: 5, correct: 5, byLevel: { 1: { p: 5, c: 5 }, 2: { p: 0, c: 0 } }, errors: {}, days: { '2026-12-18': 3, '2026-12-19': 2 } };
    const script = `let now=Date.parse('2026-12-25T07:30:00+08:00');const tab=require(${JSON.stringify(helper)}).openTab({ids:${JSON.stringify(ids)},now:()=>now,stored:{'ten-lab-v1':${JSON.stringify(JSON.stringify({ stats }))}}});
      tab.load(require('fs').readFileSync(${JSON.stringify(page)},'utf8'));tab.get('startBtn').click();
      for(let i=+tab.get('needText').textContent.replace(/\\D/g,'');i>0;i--)tab.get('tray').firstChild.click();
      for(let i=0;i<8;i++)tab.tick();for(const b of tab.get('choices').children){now+=1000;b.click();}
      tab.back();tab.get('parentBtn').click();
      console.log(JSON.stringify({days:JSON.parse(tab.storage['ten-lab-v1']).stats.days,text:tab.get('parentStats').textContent}));`;
    const { days, text } = JSON.parse(execFileSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: 'Asia/Taipei' }, encoding: 'utf8' }));
    expect(days).toEqual({ '2026-12-18': 3, '2026-12-19': 2, '2026-12-25': 1 });
    expect(text).toContain('最近 7 天練習 2 天'); // 12/19～12/25
  });
  test('用拖的放進去的圓點，點一下就拿得回來', () => {
    const tab = start(); tab.get('startBtn').click();
    while (need(tab) < 2) { solve(tab); next(tab); }
    const left = need(tab), dot = tab.get('tray').firstChild;
    Object.assign(dot, { setPointerCapture() {}, removeEventListener() {} });
    tab.get('frame').getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 100 });
    dot.fire('pointerdown', { clientX: 50, clientY: 300, pointerId: 1 });
    dot.fire('pointermove', { clientX: 50, clientY: 50 }); dot.fire('pointerup', { clientX: 50, clientY: 50 });
    expect(need(tab)).toBe(left - 1);
    dot.fire('pointerdown', { clientX: 50, clientY: 50, pointerId: 2 }); dot.click();
    expect(need(tab)).toBe(left);
  });
  test('存檔壞掉就當作沒有，不會打不開', () => {
    const ok = { mode: 'round', level: 1, round: [{ a: 8, b: 5 }], idx: 0, placed: 1, hints: 0, solved: 0, right: 0, retry: 0, coach: 0, used: 0, choices: [], wrong: [], answered: false, left: 0 };
    expect(validCur(ok)).toBe(ok);
    const asking = { ...ok, placed: 2, choices: [15, 13, 12], wrong: [12] };
    expect(validCur(asking)).toBe(asking);
    for (const bad of [null, {}, { ...ok, idx: 1 }, { ...ok, placed: 3 }, { ...ok, round: [{ a: 1, b: 1 }] }, { ...ok, level: 3 }, { ...ok, mode: 'challenge', left: 0 }, { ...ok, right: -1 }, { ...ok, solved: undefined },
      { ...ok, answered: true }, { ...asking, choices: [15, 14, 12] }, { ...asking, choices: [13, 13, 12] }, { ...asking, choices: [] }, { ...asking, wrong: [13] }, { ...asking, wrong: [99] }, { ...asking, wrong: null }]) expect(validCur(bad)).toBeNull();
  });
  test('#1072 減法流程：切換列選減法、點走圓點、三選一、下一題；回加法照舊', () => {
    const tab = start();
    tab.document.querySelectorAll('.op')[1].click(); settle(tab);
    expect(text(tab, 'homeSub')).toContain('拆出');
    expect(text(tab, 'demoEq')).toBe('13 − 5 = 10 − 5 + 3 = 8');
    expect(text(tab, 'lv1Ex')).toBe('13−5'); expect(text(tab, 'lv2Ex')).toBe('32−5');
    tab.get('startBtn').click(); settle(tab);
    const m = text(tab, 'equation').match(/^(\d+) − (\d+) = \?$/); expect(m).toBeTruthy();
    const a = +m[1], b = +m[2];
    expect(tab.get('frame').querySelectorAll('.blue')).toHaveLength(10);
    expect(tab.get('tray').children).toHaveLength(a % 10);
    expect(text(tab, 'bubble')).toBe(`先拆出 10，點走 ${b} 個圓點！`);
    const dots = tab.get('frame').querySelectorAll('.blue');
    dots[0].click(); settle(tab);
    expect(dots[0].classList.contains('removed')).toBe(true);
    dots[0].click(); settle(tab); // 點回來取消拿走
    expect(dots[0].classList.contains('removed')).toBe(false);
    for (let i = 0; i < b; i++) dots[i].click();
    settle(tab); clock += 1000;
    expect(tab.get('doneView').hidden).toBe(false);
    expect(text(tab, 'doneTitle')).toBe('破十成功！');
    expect(text(tab, 'doneEq')).toBe(`${a} − ${b} = ?`);
    expect(text(tab, 'askText')).toBe('剩下多少？選一個答案。');
    const wrongBtn = tab.get('choices').children.find(x => +x.textContent !== a - b);
    wrongBtn.click(); settle(tab); clock += 1000;
    expect(wrongBtn.disabled).toBe(true);
    tab.get('choices').children.find(x => +x.textContent === a - b).click(); settle(tab); clock += 1000;
    expect(text(tab, 'doneEq')).toContain(`= ${a - b}`);
    expect(tab.get('nextBtn').hidden).toBe(false);
    tab.get('nextBtn').click(); clock += 1000;
    expect(text(tab, 'equation')).toMatch(/−/);
    tab.back(); expect(screen(tab)).toBe('home');
    expect(tab.get('resumeBtn').textContent).toMatch(/^繼續玩（減法一年級第 2 題）$/);
    tab.document.querySelectorAll('.op')[0].click(); settle(tab);
    expect(text(tab, 'demoEq')).toBe('8 + 5 = 10 + 3 = 13');
  });
  test('#1072 Mac: 324 題逐題「10−b＋畫面上寫的再加幾」＝答案（公式卡＋提示泡泡＋配音清單）', () => {
    const cn = n => n < 10 ? '一二三四五六七八九'[n - 1] : (n < 20 ? '十' : '一二三四五六七八九'[Math.floor(n / 10) - 1] + '十') + (n % 10 ? '一二三四五六七八九'[n % 10 - 1] : '');
    const voice = new Map(['voice-missing-subtraction.json', 'lines.json'].flatMap(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).lines.map(l => [l.id, l.text])));
    let checked = 0;
    for (const level of [1, 2]) for (const { a, b } of questionPool(level, 'sub')) {
      const cur = { mode: 'round', level, op: 'sub', round: [{ a, b }], idx: 0, placed: 0, hints: 0, solved: 0, right: 0, retry: 0, coach: 0, used: 0, choices: [], wrong: [], answered: false, left: 0 };
      const tab = visit(openTab({ ids, now: () => clock, stored: { 'ten-lab-v1': JSON.stringify({ cur }) } }));
      tab.get('resumeBtn').click(); settle(tab);
      /* 小字的拆法跟圖一樣：十格框剩下的＋個位幾個＋幾個十 */
      const note = text(tab, 'formulaSub'), num = re => +(note.match(re) || [0, 0])[1];
      expect(note).toMatch(level === 1 ? /^從 10 裡拿走 \d，剩下 \d，再加個位 \d$/ : /^從 10 裡拿走 \d，剩下 \d，加個位 \d，再加 \d 個十$/);
      expect([num(/個位 (\d)/), num(/再加 (\d) 個十/)]).toEqual([tab.get('tray').children.length, tab.get('tensNow').querySelectorAll('.bar').length]);
      expect(num(/剩下 (\d)/) + num(/個位 (\d)/) + num(/再加 (\d) 個十/) * 10).toBe(a - b);
      hint(tab, 2); settle(tab);
      expect(text(tab, 'bubble')).toBe(`${a} 減 ${b}，先拆出 10，從 10 裡拿走 ${b}，再加 ${a - 10}。`);
      expect(voice.get(`sub-split-${a}-${b}`)).toContain(`再加${cn(a - 10)}。`);
      checked++;
    }
    expect(checked).toBe(324);
    for (let b = 2; b <= 9; b++) expect(voice.get(`sub-done-${b}`)).toMatch(/^拿完了！/);
    expect(code).not.toContain('拿走完了');
  });
  /* 從存檔直接開到某一題 */
  const openAt = (op, level, a, b, more = {}) => {
    const cur = { mode: 'round', level, op, round: [{ a, b }], idx: 0, placed: 0, hints: 0, solved: 0, right: 0, retry: 0, coach: 0, used: 0, choices: [], wrong: [], answered: false, left: 0, ...more };
    const tab = visit(openTab({ ids, now: () => clock, stored: { 'ten-lab-v1': JSON.stringify({ cur }) } }));
    tab.get('resumeBtn').click(); settle(tab); clock += 1000;
    return tab;
  };
  test('算式不會斷在 + − = 後面：每一題的題目、拆法、答對後的等式，符號都和後面的數字黏在一起', () => {
    let checked = 0;
    const glued = (tab, id) => { const t = tab.get(id).textContent; expect(t).toMatch(/[+−]/); expect([id, t]).toEqual([id, expect.not.stringMatching(/[+−=](?!\u00a0)/)]); checked++; };
    for (const op of ['sub', 'add']) for (const level of [1, 2]) for (const { a, b } of questionPool(level, op)) {
      const tab = openAt(op, level, a, b); glued(tab, 'equation'); glued(tab, 'formulaMain');
      const ans = answerOf(a, b, op), done = openAt(op, level, a, b, { placed: targetOf(a, b, op), choices: makeChoices(a, b, undefined, op) });
      glued(done, 'doneEq'); done.get('choices').children.find(c => +c.textContent === ans).click(); glued(done, 'doneEq');
      if (op === 'sub') { // 手機上第一行是題目，第二行從「=」開始
        expect(text(tab, 'formulaMain').split('\n')).toEqual([`${a} − ${b}`, expect.stringMatching(/^= [^=]+$/)]);
        expect(text(done, 'doneEq').split('\n')).toEqual([`${a} − ${b}`, expect.stringMatching(new RegExp(`^= .+ = ${ans}$`))]);
      }
    }
    expect(checked).toBe(4 * [1, 2].reduce((n, l) => n + questionPool(l, 'sub').length + questionPool(l, 'add').length, 0));
    const tab = start(); for (const i of [0, 1]) { tab.document.querySelectorAll('.op')[i].click(); glued(tab, 'demoEq'); }
    const css = fs.readFileSync(path.join(dir, 'ten-lab.css'), 'utf8');
    expect(css).toContain('@media(max-width:599px){.formulaMain,.doneEq{white-space:pre-line}');
    expect(css).not.toMatch(/\.(formulaMain|doneEq|equation|demoEq)[^{}]*\{[^}]*(word-break|overflow-wrap)/);
  });
  test('拆法的小字：整十、個位 0、十幾都念得通', () => {
    const note = (a, b) => subFormulaNote(a, b).replace(/\u00a0/g, ' ');
    expect(note(63, 4)).toBe('從 10 裡拿走 4，剩下 6，加個位 3，再加 5 個十');
    expect(note(13, 5)).toBe('從 10 裡拿走 5，剩下 5，再加個位 3');
    expect(note(40, 7)).toBe('從 10 裡拿走 7，剩下 3，再加 3 個十');
    expect(note(10, 3)).toBe('從 10 裡拿走 3，剩下 7');
    expect(eqText(subFormula(40, 7)).replace(/\u00a0/g, ' ')).toBe('40 − 7\n= 30 + 10 − 7');
  });
  test('減法答完沒有「十個一飛到十位」的箭頭，加法照舊', () => {
    const at = (op, a, b) => openAt(op, 1, a, b, { placed: targetOf(a, b, op), choices: makeChoices(a, b, undefined, op) }).get('arrowRow').hidden;
    expect([at('sub', 13, 5), at('add', 8, 5)]).toEqual([true, false]);
    expect(fs.readFileSync(path.join(dir, 'ten-lab.css'), 'utf8')).toContain('.arrowRow[hidden]{display:none}');
  });
  const lit = tab => tab.get('frame').children.map((c, i) => (c.classList.contains('flash') ? i : -1)).filter(i => i >= 0);
  /* 只跑亮的那幾個計時器，配音的先不動 */
  const run = (tab, ms) => { const due = tab.timers.filter(t => t.ms === ms); tab.timers = tab.timers.filter(t => t.ms !== ms); due.forEach(t => t.fn()); };
  test('減法第一次提示：問題留在畫面上，還要拿走的那幾格一格一格亮；孩子一動手就停', () => {
    const tab = openAt('sub', 2, 63, 4); const dots = tab.get('frame').querySelectorAll('.blue');
    dots[0].click(); settle(tab); tab.spoken.length = 0;
    hint(tab, 1);
    const seenCells = []; for (let i = 0; i < 4; i++) { run(tab, i * 450); seenCells.push(...lit(tab)); run(tab, 520); }
    expect(seenCells).toEqual([7, 8, 9]); expect(lit(tab)).toEqual([]);
    settle(tab);
    expect(text(tab, 'bubble')).toBe('看看十格框，還要拿走幾個？'); expect(text(tab, 'needText')).toBe('還要拿走 3 個');
    expect(tab.spoken).toEqual(['sub-hint', 'sub-need-3']);
    const again = openAt('sub', 2, 63, 4); hint(again, 1); run(again, 0); expect(lit(again)).toEqual([6]);
    again.get('frame').children[9].firstChild.click(); expect(lit(again)).toEqual([]);
    settle(again); expect(lit(again)).toEqual([]);
    const second = openAt('sub', 2, 63, 4); hint(second, 2); settle(second); // 第二次提示整框亮，不會被第一次的收掉
    expect(lit(second)).toHaveLength(10);
  });
  test('加法第一次提示：問題留在畫面上，空格一格一格亮；孩子一動手就停；三句配音照舊', () => {
    const tab = openAt('add', 1, 6, 7); const tray = t => t.get('tray').children[0];
    tray(tab).click(); settle(tab); tab.spoken.length = 0;
    hint(tab, 1);
    const seenCells = []; for (let i = 0; i < 4; i++) { run(tab, i * 450); seenCells.push(...lit(tab)); run(tab, 520); }
    expect(seenCells).toEqual([7, 8, 9]); expect(lit(tab)).toEqual([]);
    settle(tab);
    expect(text(tab, 'bubble')).toBe('先把十格框湊滿，還差幾個？'); expect(text(tab, 'needText')).toBe('還差 3 個');
    expect(tab.spoken).toEqual(['hint', 'need', 'need-3']);
    const again = openAt('add', 2, 28, 5); hint(again, 1); run(again, 0); expect(lit(again)).toEqual([8]);
    tray(again).click(); expect(lit(again)).toEqual([]);
    settle(again); expect(lit(again)).toEqual([]);
    const second = openAt('add', 1, 8, 5); hint(second, 2); settle(second); // 第二次提示空格一起亮，不會被第一次的收掉
    expect(lit(second)).toEqual([8, 9]);
  });
  test('減法個位分成「剩下的藍色」和「原本的橘色」兩堆、中間空一點；選答案前後都一樣', () => {
    const piles = (op, level, a, b, answered = false) => openAt(op, level, a, b, { placed: targetOf(a, b, op), choices: makeChoices(a, b, undefined, op), answered }).get('onesRest').children;
    const colors = pile => pile.children.map(d => ['blue', 'orange'].find(c => d.classList.contains(c)));
    for (const answered of [false, true]) for (const level of [1, 2]) for (const { a, b } of questionPool(level, 'sub')) {
      const [left, own, ...more] = piles('sub', level, a, b, answered);
      expect([a, b, colors(left), colors(own), more.length]).toEqual([a, b, Array(10 - b).fill('blue'), Array(a % 10).fill('orange'), 0]);
      if (a > 40) break; // 二年級個位的分法跟一年級相同，看幾題就好
    }
    expect(piles('add', 1, 8, 5).map(d => d.classList.contains('orange'))).toEqual([true, true, true]); // 加法的藍色已經合成十棒，個位只有一種
    const css = fs.readFileSync(path.join(dir, 'ten-lab.css'), 'utf8');
    expect(css).toMatch(/\.onesRest \.pile\{display:flex;flex-wrap:wrap;gap:6px;[^}]*flex:0 0 100%[^}]*\}\n\.onesRest \.pile\+\.pile\{margin-top:10px\}/);
  });
  test('「限時挑戰打開了」只在剛打開的那一輪說；第二輪、重新整理後都不再說', () => {
    const play = tab => { for (let i = 0; i < 10; i++) { solve(tab); next(tab); } expect(screen(tab)).toBe('result'); return text(tab, 'resultText').includes('限時挑戰打開了'); };
    const tab = start(); tab.get('startBtn').click(); expect(play(tab)).toBe(true);
    tab.get('againBtn').click(); expect(play(tab)).toBe(false);
    clock += 1e6; const reopened = visit(openTab({ ids, now: () => clock, stored: tab.storage }));
    expect(reopened.get('challengeBtn').disabled).toBe(false);
    reopened.get('startBtn').click(); expect(play(reopened)).toBe(false);
  });
  test('一輪玩完的按鈕寫「回首頁」，畫面上沒有「選階」', () => {
    expect(html).toMatch(/<button id="homeBtn" class="secondary big">回首頁<\/button>/);
    expect(html).not.toContain('選階');
  });
  test('換了程式就要換版本字串，手機才不會留著舊檔', () => {
    expect(html).toContain('ten-lab.js?v=1226i"'); expect(html).toContain('ten-lab.css?v=1226f"');
  });
});

describe('ten-lab #1072 減法破十', () => {
  test('題庫：一年級十幾減一位退位 36 題、二年級兩位數減一位退位 288 題，答案不為負', () => {
    expect(questionPool(1, 'sub')).toHaveLength(36);
    expect(questionPool(2, 'sub')).toHaveLength(288);
    for (const level of [1, 2]) for (const { a, b } of questionPool(level, 'sub')) {
      expect(a % 10).toBeGreaterThanOrEqual(1); expect(a % 10).toBeLessThan(b); // 個位不夠減才拆十
      expect(answerOf(a, b, 'sub')).toBeGreaterThan(0);
      expect(targetOf(a, b, 'sub')).toBe(b);
      if (level === 1) { expect(a).toBeGreaterThanOrEqual(11); expect(a).toBeLessThanOrEqual(18); }
      else { expect(a).toBeGreaterThanOrEqual(21); expect(a).toBeLessThanOrEqual(98); }
    }
    expect(questionPool(1, 'sub')).toContainEqual({ a: 13, b: 5 });
    expect(questionPool(2, 'sub')).toContainEqual({ a: 32, b: 5 });
  });
  test('減法一輪 10 題不重複、相鄰要拿走的顆數不同；三選項只有一個對', () => {
    let seed = 7; const rng = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (const level of [1, 2]) {
      const r = makeRound(level, rng, 'sub');
      expect(r).toHaveLength(10);
      expect(new Set(r.map(q => q.a + '-' + q.b)).size).toBe(10);
      for (let i = 1; i < r.length; i++) expect(r[i].b).not.toBe(r[i - 1].b);
      for (const { a, b } of questionPool(level, 'sub')) for (let k = 0; k < 4; k++) {
        const c = makeChoices(a, b, undefined, 'sub');
        expect(new Set(c).size).toBe(3);
        expect(c.filter(n => n === a - b)).toHaveLength(1);
        for (const n of c) { expect(n).toBeGreaterThan(0); expect(n).toBeLessThan(100); }
      }
    }
  });
  test('減法每一句不是已經錄好、就是在缺錄音清單裡，不用裝置語音', () => {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'voice-missing-subtraction.json'), 'utf8'));
    const missing = new Set(m.lines.map(l => l.id));
    const done = new Set(JSON.parse(fs.readFileSync(path.join(dir, 'lines.json'), 'utf8')).lines.map(l => l.id));
    expect([...missing].filter(id => done.has(id))).toEqual([]);
    const ids = new Set([...missing, ...done]);
    expect(m.count).toBe(m.lines.length); expect(missing.size).toBe(m.lines.length);
    for (const id of ['op-add', 'op-sub', 'sub-level1', 'sub-level2', 'sub-ask', 'sub-wrong', 'sub-hint']) expect(ids.has(id)).toBe(true);
    for (let n = 1; n <= 9; n++) expect(ids.has(`sub-need-${n}`)).toBe(true); // 一顆都還沒拿就按提示，減 9 的題會念「還要拿走九個」
    for (let b = 2; b <= 9; b++) expect(ids.has(`sub-done-${b}`)).toBe(true);
    for (const level of [1, 2]) for (const { a, b } of questionPool(level, 'sub')) {
      expect(ids.has(`sub-q-${a}-${b}`)).toBe(true);
      expect(ids.has(`sub-split-${a}-${b}`)).toBe(true);
      const ans = a - b;
      if (!(ans >= 11 && ans % 10 >= 1 && ans % 10 <= 8)) expect(ids.has(`sub-sum-${ans}`)).toBe(true);
    }
    for (const l of m.lines) expect(fs.existsSync(path.join(dir, l.file))).toBe(false);
    const js = fs.readFileSync(path.join(dir, 'ten-lab.js'), 'utf8');
    expect(js).not.toMatch(/speechSynthesis/);
    expect(js).toContain('先拆出 10，點走');
  });
  test('減法老師念的每一句，數字算得回答案', () => {
    const V = '一二三四五六七八九', val = t => { t = t.replace('兩', '二'); const k = t.indexOf('十'); return k < 0 ? V.indexOf(t) + 1 : (k ? V.indexOf(t[0]) + 1 : 1) * 10 + (t.length > k + 1 ? V.indexOf(t[k + 1]) + 1 : 0); };
    const lines = JSON.parse(fs.readFileSync(path.join(dir, 'lines.json'), 'utf8')).lines.filter(l => l.id.startsWith('sub-'));
    for (const { id, text } of lines) {
      const [, kind, a, b] = id.match(/^sub-([a-z]+)-?(\d+)?-?(\d+)?$/), n = (text.match(/[一二兩三四五六七八九十]+/g) || []).map(val);
      if (kind === 'q') expect([id, ...n]).toEqual([id, +a, +b]);
      if (kind === 'split') { expect([id, ...n.slice(0, 5)]).toEqual([id, +a, +b, 10, 10, +b]); expect([id, 10 - b + n[5]]).toEqual([id, a - b]); }
      if (kind === 'sum') expect([id, ...n]).toEqual([id, +a]);
      if (kind === 'need') expect(text).toBe(`還要拿走${'一兩三四五六七八九'[a - 1]}個。`);
      if (kind === 'done') expect([id, ...n]).toEqual([id, 10, +a, 10 - a]);
    }
  });
  test('存檔：減法半輪可接、舊加法存檔照舊、壞的 op 不接', () => {
    const ok = { mode: 'round', level: 1, op: 'sub', round: [{ a: 13, b: 5 }], idx: 0, placed: 2, hints: 0, solved: 0, right: 0, retry: 0, coach: 0, used: 0, choices: [], wrong: [], answered: false, left: 0 };
    expect(validCur(ok)).toBe(ok);
    expect(validCur({ ...ok, placed: 5, choices: [8, 7, 18], wrong: [18] })).toBeTruthy();
    expect(validCur({ ...ok, placed: 6 })).toBeNull();
    expect(validCur({ ...ok, op: 'mul' })).toBeNull();
    const { op, ...old } = { ...ok, round: [{ a: 8, b: 5 }], placed: 1 };
    expect(validCur(old)).toBe(old);
  });
});
