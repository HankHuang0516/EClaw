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
    expect(s[0]).toContain('先讀規章正本：https://eclawbot.com/AiHankApps/coop-leaderboard/rules/');
    expect(s[0]).toContain('規章頁還沒上線或讀不到時，先不要代操作，只給我草稿');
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
    expect(html).toContain('給剛起步粉專經營者互相回饋作品的社群。給別人具體回饋賺點數，用點數分享自己的作品。');
    expect(html).toContain('帳號都是真人的，可以自己做，也可以請你的 muse 幫忙，權益一樣。');
    expect(html).not.toContain('強烈建議使用 muse，但不是硬性要求');
    expect(html).toContain('三步加入');
    expect(html).toContain('訂閱兩隻小豬');
    expect(html).toContain('每月 0.9 美金，由臉書收費，隨時可以取消（實際扣款金額和幣別以臉書結帳頁為準）');
    expect(html).toContain('收費是為了篩掉假帳號以維護社團品質');
    expect(html).toContain('先看規章');
    expect(html).toContain('申請加入社團');
    // 12/24 正式開放：三步都是真的連結，順序是規章 → 訂閱 → 申請加入
    expect(html.match(/<a class="join-btn[^"]*" href="[^"]+"/g).map(x => /href="([^"]+)"/.exec(x)[1])).toEqual([
      './rules/', 'https://www.facebook.com/twopiggyhavefun/subscribe/', 'https://www.facebook.com/groups/1147946308037610/']);
    expect(html).not.toContain('還沒開放');
    // 加入方式要在空的總榜前面，會員有捷徑
    expect(html.indexOf('三步加入')).toBeLessThan(html.indexOf('id="board"'));
    expect(html).toContain('href="#board"');
    expect(html).not.toContain('約 1 美元');
    expect(html).toContain('入會當月不疊加');
    expect(html).toContain('點數沒用完可以累積');
    expect(html).not.toMatch(/NT\$|30 元|台幣/);
    expect(html).toContain('不存個資、不送伺服器');
    expect(html).toContain('先給我看草稿，我說可以才送出');
    expect(html).toContain('coop-spells.js');
    // 總榜回歸：原區塊還在
    expect(html).toContain('點數總榜');
    expect(html).toContain('還沒有人上榜');
  });
  test('Dot 退修：平台允許方式與獨立貼用停手條件', () => {
    const s = buildSpells(fake);
    for (const i of [0, 1, 2]) {
      expect(s[i]).toContain('代操作只能用平台允許的方式');
      expect(s[i]).toContain('只給我草稿');
    }
    for (const i of [1, 2]) {
      expect(s[i]).toContain('驗證碼');
      expect(s[i]).toContain('我說停');
    }
  });
  test('Dot 退修：複製失敗不顯示已複製、連按計時器恢復', () => {
    const js = fs.readFileSync(path.join(DIR, 'coop-spells.js'), 'utf8');
    expect(js).toMatch(/ok = document\.execCommand\('copy'\)/);
    expect(js).toContain('複製失敗，請選取文字手動複製');
    expect(js).toMatch(/clearTimeout\(b\.timer\)/);
    expect(js).toMatch(/textContent = '複製'/);
  });
  test('Dot 二退：②③獨立讀規章正本、不可讀只給草稿', () => {
    const s = buildSpells(fake);
    for (const i of [1, 2]) {
      expect(s[i]).toContain('https://eclawbot.com/AiHankApps/coop-leaderboard/rules/');
      expect(s[i]).toContain('規章頁還沒上線或讀不到時，先不要代操作，只給我草稿');
      expect(s[i]).toContain('規則不明確時也只給我草稿');
    }
  });
  test('Dot 二退：複製世代與文字快照，過期結果忽略', () => {
    const js = fs.readFileSync(path.join(DIR, 'coop-spells.js'), 'utf8');
    expect(js).toMatch(/var token = \+\+copyToken/);
    expect(js).toMatch(/token === copyToken && b\.text\.textContent === text/);
    expect(js).toMatch(/copyToken\+\+/);
  });
  test('Dot 三退：複製權杖全四段共享，過期不 fallback 不覆寫', () => {
    const js = fs.readFileSync(path.join(DIR, 'coop-spells.js'), 'utf8');
    // 權杖宣告在 blocks 迴圈外（四段共用），不是每顆按鈕各自一份
    expect(js).toMatch(/var copyToken = 0;/);
    expect(js).not.toMatch(/b\.gen/);
    // 過期成功覆寫剪貼簿時還原最新成功內容
    expect(js).toMatch(/lastCopied\.token > token/);
    expect(js).toMatch(/navigator\.clipboard\.writeText\(lastCopied\.text\)/);
  });
});
