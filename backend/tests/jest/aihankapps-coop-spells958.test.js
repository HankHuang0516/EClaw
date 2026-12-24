'use strict';
/* #958 詠唱流程：三格帶入四段、未填不產生殘缺咒語、純前端不送伺服器、
 * 標示/不用逐則先問/停手條件/強烈建議非硬性。假資料。 */
const fs = require('fs');
const path = require('path');
const { buildSpells } = require('../../public/AiHankApps/coop-leaderboard/coop-spells');
const DIR = path.join(__dirname, '../../public/AiHankApps/coop-leaderboard');
const fake = { name: '測試小豬', page: 'https://www.facebook.com/testpage', topic: '親子景點與美食' };

describe('#958 coop spells', () => {
  test('三格帶入四段，名稱/粉專/主題逐字出現', () => {
    const s = buildSpells(fake);
    expect(s).toHaveLength(4);
    expect(s[0]).toContain('我的社員名稱：測試小豬');
    expect(s[0]).toContain('我的粉專：https://www.facebook.com/testpage，主題是親子景點與美食。');
    expect(s[1]).toContain('社員名稱：測試小豬');
    expect(s[2]).toContain('社員名稱：測試小豬');
    expect(s[3]).toContain('停。現在不要再動臉書');
  });
  test('任一格未填回 null，不產生殘缺咒語', () => {
    expect(buildSpells({ name: '', page: 'x', topic: 'y' })).toBeNull();
    expect(buildSpells({ name: 'a', page: '  ', topic: 'y' })).toBeNull();
    expect(buildSpells({ name: 'a', page: 'x' })).toBeNull();
    expect(buildSpells(null)).toBeNull();
  });
  test('代發代寫標示、不用逐則先問、停手條件在四段裡', () => {
    const s = buildSpells(fake);
    expect(s[0]).toContain('先讀守則：https://eclawbot.com/AiHankApps/coop-leaderboard/rules/');
    expect(s[0]).toContain('不要跟我要密碼，也不要存密碼');
    expect(s[0]).toContain('代發、代寫的內容都要標示');
    expect(s[0]).toContain('不用每一則先問我');
    expect(s[1]).toContain('回饋者：muse 代寫');
    expect(s[1]).toContain('不用每則先問我');
    expect(s[2]).toContain('發文者：muse 代發');
    expect(s[2]).toContain('不到 10 點');
    for (const i of [0, 1, 2]) {
      expect(s[i]).toContain('金錢、帳號、退費、爭議');
      expect(s[i]).toContain('停下來問我');
    }
  });
  test('純前端：不送伺服器、不存個資', () => {
    const js = fs.readFileSync(path.join(DIR, 'coop-spells.js'), 'utf8');
    expect(js).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|document\.cookie/);
    expect(js).toMatch(/navigator\.clipboard\.writeText/);
  });
  test('公開頁區塊：三格四段複製鈕、非硬性與人工版寫明', () => {
    const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
    expect(html).toContain('叫你的 muse 幫忙');
    for (const id of ['spellName', 'spellPage', 'spellTopic']) expect(html).toContain('id="' + id + '"');
    for (let n = 1; n <= 4; n++) {
      expect(html).toContain('id="spellText' + n + '"');
      expect(html).toContain('id="spellCopy' + n + '"');
    }
    expect(html).toContain('強烈建議使用 muse，但不是硬性要求');
    expect(html).toContain('沒用 muse 一樣收、不退件、不扣點、權益相同');
    expect(html).toContain('不存個資、不送伺服器');
    expect(html).toContain('先給我看草稿，我說可以才送出');
    expect(html).toContain('coop-spells.js');
    // 總榜回歸：原區塊還在
    expect(html).toContain('點數總榜');
    expect(html).toContain('還沒有人上榜');
  });
});
