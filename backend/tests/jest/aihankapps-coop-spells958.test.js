'use strict';
/* #958 詠唱流程：三格帶入四段、未填不產生殘缺咒語、純前端不送伺服器、
 * 標示/不用逐則先問/停手條件/強烈建議非硬性。假資料。 */
const fs = require('fs');
const path = require('path');
const { buildSpells, GROUP_URL } = require('../../public/AiHankApps/coop-leaderboard/coop-spells');
const DIR = path.join(__dirname, '../../public/AiHankApps/coop-leaderboard');
const fake = { name: '測試小豬', page: 'https://www.facebook.com/testpage', topic: '親子景點與美食' };

describe('#958 coop spells', () => {
  test('三格帶入四段，名稱/粉專/主題逐字出現', () => {
    const s = buildSpells(fake);
    expect(s).toHaveLength(4);
    expect(s[0]).toContain('我的社員名稱：測試小豬');
    expect(s[0]).toContain('我的粉專：https://www.facebook.com/testpage ，主題是親子景點與美食。');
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
    expect(s[0]).toContain('規章讀不到時，先不要代操作，只給我草稿');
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
  // 看板 #954（12/24）：會員只會貼其中一段 → 每段自己要講清楚去哪個社團、做什麼、回報什麼
  test('每一段都寫明共好圈社團網址，跟加入按鈕、規章同一個；少了就失敗', () => {
    const s = buildSpells(fake);
    expect(GROUP_URL).toBe('https://www.facebook.com/groups/1147946308037610/');
    s.forEach((t, i) => expect([i + 1, t.includes('社團：' + GROUP_URL)]).toEqual([i + 1, true]));
    for (const t of s) for (const u of t.match(/facebook\.com\/groups\/\d+/g)) expect(GROUP_URL).toContain(u);
    for (const f of ['index.html', 'rules/index.html']) expect(fs.readFileSync(path.join(DIR, f), 'utf8')).toContain('href="' + GROUP_URL + '"');
    for (const i of [0, 1, 2]) expect(s[i]).toContain('「兩隻小豬福利社」是另一個社團，不要弄混');
  });
  // 規章 v13（12/25）：兩個地方都留言才有點數；muse 每天要先補上次缺的，再照新格式回報
  test('回饋那段寫明：作品底下留言、截圖、回社團照新格式回報、少了怎麼補', () => {
    const s = buildSpells(fake);
    expect(s[0]).toContain('回饋要兩個地方都留言才有點數：先在作品底下留言，再回社團附截圖回報。只在社團留言是 0 點。');
    const daily = s[1];
    const order = ['先看上次的回報', '24 小時內要補完', '點進那一篇的作品連結', '留言留在作品底下', '截一張圖', '回到社團', '我在作品底下的帳號、我的留言（原文照貼）、留言截圖、回饋者', '不要貼連結', '作品不能留言的']
      .map(t => daily.indexOf(t));
    expect(order.every(i => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(s.join('')).not.toMatch(/看到的優點|可以改的地方/);
    for (const i of [0, 1, 2]) expect(s[i]).toContain('臉書或作品所在的平台要求登入');
  });
  test('網址後面隔一個空白，不會把標點黏進網址', () => {
    for (const t of buildSpells(fake)) expect(t).not.toMatch(/https?:\/\/[^\s]*[，。（）「」]/);
  });
  test('規章早就上線，不再寫「還沒上線」', () => {
    for (const t of buildSpells(fake)) expect(t).not.toContain('還沒上線');
  });
  test('要換的地方只用〔〕，有〔〕的段落一定交代沒換就先問、不要送出', () => {
    const s = buildSpells(fake);
    expect(s[2].match(/〔[^〕]+〕/g)).toHaveLength(3);
    s.forEach((t, i) => {
      if (/〔/.test(t)) expect(t).toContain('看到〔〕還沒換成我的內容，先問我，不要送出。');
      expect([i + 1, /[［\[{＿]|XX|○○|__/.test(t)]).toEqual([i + 1, false]);
    });
    expect(s.filter(t => /〔/.test(t))).toHaveLength(1);
  });
  test('哪些可以自動、哪些要先給本人看：咒語、規章、公開頁說法一致', () => {
    const s = buildSpells(fake);
    for (const i of [0, 1, 2]) expect(s[i]).toContain('其他要用我的名義對外說的話（回覆別人、私訊、在別的地方發文），先把你要送出的內容給我看，我說好再送。');
    expect(s[0]).toContain('給回饋（包含到作品底下留言）、投稿我交給你的作品、幫喜歡的作品按讚，你直接做完');
    const rules = fs.readFileSync(path.join(DIR, 'rules/index.html'), 'utf8');
    expect(rules).toContain('在共好圈投稿、回饋（包含到作品底下留言）、幫喜歡的作品按讚，muse 直接代替真人做完，不用每一則先問本人；其他用你的名義對外說的話（回覆別人、私訊、在別的地方發文），muse 要先給你看，你說好才送出。');
    expect(fs.readFileSync(path.join(DIR, 'index.html'), 'utf8')).toContain('其他用你的名義對外說的話，它要先給你看，你說好才送出');
  });
  // 12/25：規章前面寫「不用每一則先問本人」，步驟又寫「確認本人同意這次要做的事」，muse 照步驟會每次停下來問
  test('規章的步驟跟前面說的一樣：社團裡直接做，社團以外才問，隨時可以喊停', () => {
    const rules = fs.readFileSync(path.join(DIR, 'rules/index.html'), 'utf8');
    const before = rules.slice(rules.indexOf('<h3>開始前</h3>'), rules.indexOf('<h3>進行中</h3>'));
    expect(before).toContain('入社時本人已經同意 muse 幫忙回饋（包含到作品底下留言）、投稿、按讚，照規章直接做，不用每一則再問（只有上一步查不到名字時，投稿前先問一次）。');
    expect(before).toContain('要回覆別人、私訊，或到別的地方發文，才先問本人，說好才做。本人隨時可以喊停，說停就停。');
    for (const text of [rules, fs.readFileSync(path.join(DIR, 'index.html'), 'utf8'), ...buildSpells(fake)]) {
      expect(text).not.toMatch(/同意這次|(?<!不用)每(次|一?則)都?要?先問/);
    }
  });
  test('每一段都交代做完要告訴本人什麼；停的那段連每天自動也取消', () => {
    const s = buildSpells(fake);
    expect(s[0]).toContain('再用三句話告訴我');
    expect(s[1]).toContain('做完告訴我：回饋了哪幾則、每一則的連結、我現在的點數');
    expect(s[2]).toContain('做完告訴我：你送出的全文、貼文連結');
    expect(s[3]).toContain('每天上午 10 點的自動回饋也取消');
    expect(s[3]).toContain('告訴我三件事：做到哪裡');
    for (const i of [0, 1, 2]) expect(s[i]).toContain('https://eclawbot.com/AiHankApps/coop-leaderboard/#board');
  });
  // 看板 #954（12/24）：剛入會有點數但總榜還沒名字，不可以直接不投；點數跟規章設定同一個數字
  test('總榜查不到名字：先問本人要不要直接投，說好就投；點數不足才不投', () => {
    const post = buildSpells(fake)[2];
    const w = {}; new Function('window', fs.readFileSync(path.join(DIR, 'rules/rules-config.js'), 'utf8'))(w);
    expect(post).toContain('總榜查不到我的名字時，先問我：「你可能剛入會，規章寫入會有 ' + w.COOP_RULES_CONFIG.joinPoints + ' 點；要不要直接投？」我說好就投。');
    expect(post).toContain('不到 ' + w.COOP_RULES_CONFIG.postCost + ' 點就告訴我還差多少，先不要投。');
    expect(post).toContain('點數夠（或我剛才說好）');
    expect(post).not.toMatch(/查不到也告訴我/);
    expect(fs.readFileSync(path.join(DIR, 'rules/index.html'), 'utf8').replace(/<[^>]+>/g, '')).toContain('查不到名字可能是剛入會（入會有 ' + w.COOP_RULES_CONFIG.joinPoints + ' 點），要投稿就先問本人要不要直接投，說好就投。');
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
    expect(html).toContain('給剛起步粉專經營者互相回饋作品的社群。到別人的作品底下留言回饋賺點數，用點數分享自己的作品。');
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
    // 看板 #954：沒登入臉書會停在粉專首頁 → 第 2 步按鈕前先講；第 3 步寫要等多久；付了錢沒放行找得到人
    const step2 = html.slice(html.indexOf('訂閱兩隻小豬'), html.indexOf('去訂閱'));
    for (const t of ['請先登入臉書再按', '會打開主辦粉專「兩隻小豬」（分享美食和生活的粉專），沒有走錯', '沒看到訂閱畫面，登入後回這頁再按一次']) expect(step2).toContain(t);
    const wait = '早上 8 點到晚上 10 點，通常 2 小時內核對放行；晚上 10 點以後申請的，隔天早上處理。';
    expect(html.slice(html.indexOf('申請加入社團'), html.indexOf('>申請加入<'))).toContain(wait);
    const qa = html.slice(html.indexOf('付了錢還沒被放行怎麼辦？'));
    expect(qa.slice(0, qa.indexOf('</details>'))).toContain(wait);
    expect(qa.slice(0, qa.indexOf('</details>'))).toContain('href="https://www.facebook.com/twopiggyhavefun/"');
    // 剛開張照實寫，不寫目前有幾位
    expect(html).toContain('剛開張，你會是最早的一批');
    expect(html).not.toMatch(/(目前|已經?)有? ?\d+ ?位/);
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
    expect(html).not.toMatch(/接資料|殘缺/);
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
      expect(s[i]).toContain('規章讀不到時，先不要代操作，只給我草稿');
      expect(s[i]).toContain('規則不明確時也只給我草稿');
    }
  });
  // 12/24 Dot：四段一次只做一個複製，不再背景補寫剪貼簿 → 真的跑一遍可控制先後的剪貼簿
  function page(write) {
    const el = {};
    const mk = id => (el[id] = { id, value: '', textContent: '', disabled: false, hidden: false, on: {}, addEventListener(k, f) { this.on[k] = f; } });
    ['spellName', 'spellPage', 'spellTopic', 'spellHint', ...[1, 2, 3, 4].flatMap(n => ['spellText' + n, 'spellCopy' + n])].forEach(mk);
    const document = { getElementById: id => el[id], createElement: () => ({ style: {}, setAttribute() {}, select() {} }), body: { appendChild() {}, removeChild() {} }, execCommand: () => false };
    new Function('document', 'navigator', 'module', 'setTimeout', 'clearTimeout', fs.readFileSync(path.join(DIR, 'coop-spells.js'), 'utf8'))(document, { clipboard: { writeText: write } }, undefined, () => 1, () => {});
    el.spellName.value = '測試'; el.spellPage.value = 'https://www.facebook.com/x'; el.spellTopic.value = '親子'; el.spellName.on.input();
    return el;
  }
  test('複製途中四顆按鈕都不接受新的複製，「叫它停」不會被蓋掉', async () => {
    const calls = []; let done;
    const el = page(text => { calls.push(text); return new Promise(r => { done = r; }); });
    el.spellCopy3.on.click(); el.spellCopy4.on.click();
    expect(calls).toHaveLength(1);
    for (const n of [1, 2, 3, 4]) expect(el['spellCopy' + n].disabled).toBe(true);
    done(); await new Promise(r => setImmediate(r));
    expect(el.spellCopy3.textContent).toBe('已複製');
    el.spellCopy4.on.click(); expect(calls[1]).toBe(el.spellText4.textContent);
    done(); await new Promise(r => setImmediate(r));
    expect(calls).toHaveLength(2); // 沒有任何背景補寫
    expect(el.spellCopy4.textContent).toBe('已複製'); expect(el.spellCopy3.textContent).toBe('複製');
  });
  test('被瀏覽器拒絕、備用也失敗：顯示失敗；途中改欄位不顯示舊結果', async () => {
    let el = page(() => Promise.reject(new Error('x')));
    el.spellCopy1.on.click(); await new Promise(r => setImmediate(r));
    expect(el.spellCopy1.textContent).toBe('複製失敗，請選取文字手動複製'); expect(el.spellCopy1.disabled).toBe(false);
    let done; el = page(() => new Promise(r => { done = r; }));
    el.spellCopy1.on.click(); el.spellTopic.value = '美食'; el.spellTopic.on.input(); done(); await new Promise(r => setImmediate(r));
    expect(el.spellCopy1.textContent).toBe('複製');
  });
});
