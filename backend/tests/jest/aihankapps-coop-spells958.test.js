'use strict';
/* #958 詠唱流程：社員名稱帶入四段（12/25 起不用先填粉專資料）、未填不產生殘缺咒語、純前端不送伺服器、
 * 標示/不用逐則先問/停手條件/強烈建議非硬性。假資料。 */
const fs = require('fs');
const path = require('path');
const { buildSpells, GROUP_URL } = require('../../public/AiHankApps/coop-leaderboard/coop-spells');
const DIR = path.join(__dirname, '../../public/AiHankApps/coop-leaderboard');
const fake = { name: '測試小豬' };

describe('#958 coop spells', () => {
  // 12/25 需求方：「然後muse咒語有一段要貼上粉絲團的名稱 那邊可能不是必要的」→ 只填社員名稱；muse 需要知道帳號時在對話裡問
  test('社員名稱帶入四段；不用先填粉專資料，需要帳號時在對話裡問', () => {
    const s = buildSpells(fake);
    expect(s).toHaveLength(4);
    expect(s[0]).toContain('我的社員名稱：測試小豬');
    expect(s[1]).toContain('社員名稱：測試小豬');
    expect(s[2]).toContain('社員名稱：測試小豬');
    expect(s[3]).toContain('停。現在不要再動臉書');
    for (const i of [0, 1, 2]) expect(s[i]).toContain('需要知道我的帳號時，在對話裡問我一次就好，不要自己猜。');
    // 以前要填的粉專連結、主題就算傳進來也不再帶入
    expect(buildSpells({ name: '測試小豬', page: 'https://www.facebook.com/testpage', topic: '親子景點與美食' })).toEqual(s);
    for (const t of s) expect(t).not.toMatch(/我的粉專|主題是|粉絲團名稱|粉專連結|粉專主題|testpage/);
  });
  test('社員名稱沒填回 null，不產生殘缺咒語；只填社員名稱就可以', () => {
    expect(buildSpells({ name: '' })).toBeNull();
    expect(buildSpells({ name: '   ' })).toBeNull();
    expect(buildSpells({})).toBeNull();
    expect(buildSpells(null)).toBeNull();
    expect(buildSpells({ name: 'a' })).toHaveLength(4);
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
      expect(s[i]).toContain('有人要我付錢、帳號出問題、爭議');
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
    // 完整改版：加入共好圈碰不到別的社團，咒語不再提；停手那句不再講退費
    for (const t of s) expect(t).not.toMatch(/福利社|弄混|退費|粉專/);
    for (const i of [0, 1, 2]) expect(s[i]).toContain('遇到有人要我付錢、帳號出問題、爭議，或需要我本人決定的事，停下來問我，不要自己決定。');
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
  // 12/25 需求方：「我們的目的是互相幫自己的文章留言衝人氣」→ 只貼其中一段也看得懂目的；沒有連結不當投稿
  test('前三段第一句先講衝人氣；第一件事是跟主人要貼文連結；沒有連結不是投稿', () => {
    const s = buildSpells(fake);
    const lines = s.map(t => t.split('\n'));
    for (const i of [0, 1, 2]) expect([i + 1, /人氣/.test(lines[i][0])]).toEqual([i + 1, true]);
    expect(lines[0][0]).toMatch(/^把我自己的貼文連結丟進「Muse 共好圈」，社員會去我那篇留言/);
    expect(lines[0][1]).toMatch(/^第一件事：問我最想衝人氣的是哪一篇貼文/);
    for (const i of [0, 2]) expect(s[i]).toContain('（沒登入也打得開，主頁不算），才是投稿。沒有連結的心得文、自我介紹不是投稿，不要拿來代替；沒有連結就先跟我要。');
    const at = lines[0].indexOf('【投稿】第一次拍早餐短片');
    expect(lines[0].slice(at + 1, at + 4)).toEqual(['（這一行放我那篇貼文的公開網址）', '想請大家看：開頭三秒會不會太慢', '發文者：muse 代發']);
    expect(s[1]).toContain('開頭是【投稿】、有附貼文連結的');
    expect(s.join('')).not.toMatch(/互讚|給回饋換點數/);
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
    expect(post).toContain('總榜查不到我的名字時，先問我：「你可能剛入會，3 個問題補齊後才有 ' + w.COOP_RULES_CONFIG.joinPoints + ' 點；補齊了嗎？要不要直接投？」我說好就投。');
    expect(post).toContain('今天也還沒投滿 ' + w.COOP_RULES_CONFIG.maxPostsPerDay + ' 篇');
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
  test('公開頁區塊：社員名稱一格、四段複製鈕、非硬性與人工版寫明', () => {
    const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
    expect(html).toContain('叫你的 muse 幫忙');
    expect(html).toContain('id="spellName"');
    for (const id of ['spellPage', 'spellTopic']) expect(html).not.toContain(id);
    expect(html).toContain('你的 muse 需要知道你的帳號時，會在對話裡問你。');
    for (let n = 1; n <= 4; n++) {
      expect(html).toContain('id="spellText' + n + '"');
      expect(html).toContain('id="spellCopy' + n + '"');
    }
    // 12/25 需求方：「我們的目的是互相幫自己的文章留言衝人氣」→ 大標、副標第一句就講把貼文連結丟進來、社員去那篇留言
    expect(html).toContain('<span class="h1-line">貼上你的貼文連結</span><span class="h1-line">社員去你那篇留言</span>');
    expect(html).toContain('<p class="lead">把你自己那篇貼文的連結丟進來，社員會去你那篇底下留言；你也去別人那篇留言，互相把人氣衝起來。看完喜歡的話，順手按個讚更好。</p>');
    expect(html).not.toMatch(/互相回饋作品|互相看作品|互讚/);
    expect(html).toContain('帳號都是真人的，可以自己做，也可以請你的 muse 幫忙，權益一樣。');
    expect(html).not.toContain('強烈建議使用 muse，但不是硬性要求');
    expect(html).toContain('三步加入');
    // 12/25 需求方：「受邀的永久免費」→ 創始期不用訂閱：三步是 規章 → 申請加入社團 → 回答入社問題，沒有去訂閱的按鈕
    const steps = [...html.matchAll(/<li class="join-step">[\s\S]*?<\/li>/g)].map(m => m[0]);
    expect(steps.map(x => /<strong>([^<]+)<\/strong>/.exec(x)[1])).toEqual(['先看規章', '申請加入社團', '放行後，先貼你那篇貼文的連結']);
    expect(steps.map(x => /aria-hidden="true">(\d)<\/span>/.exec(x)[1])).toEqual(['1', '2', '3']);
    expect(html.match(/<a class="join-btn[^"]*" href="[^"]+"/g).map(x => /href="([^"]+)"/.exec(x)[1])).toEqual([
      './rules/', 'https://www.facebook.com/groups/1147946308037610/', './rules/#format']);
    expect(fs.readFileSync(path.join(DIR, 'rules/index.html'), 'utf8')).toContain('id="format"');
    expect(html).not.toContain('twopiggyhavefun/subscribe');
    expect(html).not.toContain('還沒開放');
    // 第 2 步按鈕前先講免費、要先登入臉書；第 3 步寫要等多久；申請了沒放行找得到人
    for (const t of ['回答 3 個問題：同意規章而且已滿 18 歲、貼一個你的作品連結、填社員名稱和你是怎麼知道共好圈的。', '請先登入臉書再按', '社團開在臉書，要用臉書帳號申請。', '>申請加入<']) expect(steps[1]).toContain(t);
    const wait = '早上 8 點到晚上 10 點，通常 2 小時內放行；晚上 10 點以後申請的，隔天早上處理。';
    expect(steps[2]).toContain(wait);
    // 先貼連結，報到可去可不去；兩者順序不能倒過來
    expect(steps[2].indexOf('把連結用【投稿】貼進社團')).toBeGreaterThan(0);
    expect(steps[2].indexOf('把連結用【投稿】貼進社團')).toBeLessThan(steps[2].indexOf('「新朋友報到」想去再去，不去也可以'));
    expect(html).toContain('申請了多久會放行？');
    const qa = html.slice(html.indexOf('申請了多久會放行？'));
    expect(qa.slice(0, qa.indexOf('</details>'))).toContain(wait);
    expect(qa.slice(0, qa.indexOf('</details>'))).toContain('href="https://www.facebook.com/twopiggyhavefun/"');
    // 剛開張照實寫，不寫目前有幾位；創始成員先找 50 位
    expect(html).toContain('創始成員招募 50 位');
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
    ['spellName', 'spellHint', ...[1, 2, 3, 4].flatMap(n => ['spellText' + n, 'spellCopy' + n])].forEach(mk);
    const document = { getElementById: id => el[id], createElement: () => ({ style: {}, setAttribute() {}, select() {} }), body: { appendChild() {}, removeChild() {} }, execCommand: () => false };
    new Function('document', 'navigator', 'module', 'setTimeout', 'clearTimeout', fs.readFileSync(path.join(DIR, 'coop-spells.js'), 'utf8'))(document, { clipboard: { writeText: write } }, undefined, () => 1, () => {});
    el.spellName.value = '測試'; el.spellName.on.input();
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
    el.spellCopy1.on.click(); el.spellName.value = '測試二'; el.spellName.on.input(); done(); await new Promise(r => setImmediate(r));
    expect(el.spellCopy1.textContent).toBe('複製');
  });
  // 12/25 需求方：「私訊邀請免費入群直到社群擁有50人穩定運行」「受邀的永久免費」
  // → 入口頁、規章頁、設定檔、按「複製」拿到的四段話，都不可以再有舊說法
  test('舊說法不見了：0.9 美金、要先訂閱、前 20 位、先填粉專資料', () => {
    const home = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
    const rules = fs.readFileSync(path.join(DIR, 'rules/index.html'), 'utf8');
    const config = fs.readFileSync(path.join(DIR, 'rules/rules-config.js'), 'utf8');
    const el = page(() => Promise.resolve());
    const copied = [1, 2, 3, 4].map(n => el['spellText' + n].textContent); // 按「複製」送進剪貼簿的就是這四段
    expect(copied).toEqual(buildSpells({ name: '測試' }));
    const banned = ['0.9', '美金', '月費', '扣款', '付了錢', '先付費', '付費狀態', '取消付費', '收費是為了', '為什麼要收費', '為什麼收費',
      '前 20 位', '20 位', '粉絲團名稱', '粉專連結', '粉專主題', '我的粉專', '主要電子郵件', '核對訂閱', '訂閱兩隻小豬', '去訂閱', 'twopiggyhavefun/subscribe', 'monthlyFee'];
    for (const [name, text] of [['入口頁', home], ['規章頁', rules], ['複製的四段話', copied.join('\n')], ['設定檔', config]]) {
      for (const phrase of banned) expect([name, phrase, text.includes(phrase)]).toEqual([name, phrase, false]);
    }
    // 完整改版（規章 v15）：兩頁、設定檔、複製的四段話都不寫訂閱、福利社，也不寫會催人的話
    const banned2 = ['訂閱', '福利社', '退費', '付費', '第一批', '限時免費', '限時優惠', '最後機會', '名額有限', '恢復收費', '原價', '一起把粉專做起來'];
    for (const [name, text] of [['入口頁', home], ['規章頁', rules], ['複製的四段話', copied.join('\n')], ['設定檔', config]]) {
      for (const phrase of banned2) expect([name, phrase, text.includes(phrase)]).toEqual([name, phrase, false]);
    }
    for (const text of [home, rules]) {
      expect(text).toContain('前 50 位加入的都是創始成員，永久免費，不用留信用卡');
      expect(text).toContain('50 位');
      // 適用對象不只粉專
      expect(text).toContain('給剛起步的創作者和粉專經營者');
    }
  });
  // 12/25 需求方：擴到 IG、私訊邀請免費入群 → 入口頁要讓收到私訊的人對得出真假，也看得到自己的平台行不行
  test('入口頁完整改版：收到邀請的人、常見問題、六格、現有入口都在', () => {
    const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
    expect(html).toContain('<title>Muse 共好圈｜貼上你的貼文連結，社員去你那篇留言</title>');
    expect(html).toContain('收到我們的私訊？直接看三步加入。');
    expect(html).toContain('非官方社群｜主辦人 Hank｜前 50 位加入永久免費｜社團開在臉書');
    const qs = [...html.matchAll(/<details class="qa"><summary>([^<]+)<\/summary>/g)].map(m => m[1]);
    expect(qs.slice(0, 11)).toEqual(['要錢嗎？以後會收嗎？', '我收到私訊邀請，是真的嗎？', '邀請訊息是 AI 寫的嗎？', '我的作品在 IG（或 Threads、YouTube、TikTok），可以嗎？',
      '社團用什麼語言？', '沒有臉書帳號可以加入嗎？', '追蹤數很少可以嗎？', '申請了多久會放行？', '現在裡面有多少人？', '我的作品在 TikTok，可是別人沒有 TikTok 帳號怎麼辦？', '怎麼退出？']);
    for (const q of ['為什麼要收費？', '怎麼取消？', '訂閱後臉書帶我進了另一個社團？', '付了錢還沒被放行怎麼辦？', '福利社跟共好圈是同一個社團嗎']) expect(qs).not.toContain(q);
    for (const q of ['muse 是什麼？', '怎樣才算一則合格回饋？', '回報少了東西怎麼辦？', '作品不能留言，或我的留言不見了？', '一定要有 muse 嗎？', '加入後會漲粉嗎？', '會公開我的哪些資料？']) expect(qs).toContain(q);
    expect(new Set(qs).size).toBe(qs.length);
    const answer = q => { const a = html.slice(html.indexOf('<summary>' + q + '</summary>')); return a.slice(0, a.indexOf('</details>')); };
    // 邀請是 muse 找人、寫、送的：照實寫「代寫代發」，不只寫「代發」
    for (const q of ['我收到私訊邀請，是真的嗎？', '邀請訊息是 AI 寫的嗎？']) {
      expect(answer(q)).toContain('訊息裡會寫明是 muse 代寫代發');
      expect(answer(q)).not.toMatch(/muse 代發|一個人只邀請一次/);
    }
    expect(answer('邀請訊息是 AI 寫的嗎？')).toContain('主辦人不會每一則先看');
    expect(answer('我收到私訊邀請，是真的嗎？')).toContain('同一個帳號只邀請一次，你回一句「不用」就不再聯絡');
    // 12/26 需求方：「直接放行」→ 申請就放行，前 50 位不分誰找來的都永久免費；滿 50 位以後的事不寫
    expect(answer('要錢嗎？以後會收嗎？')).toContain('前 50 位加入的都是創始成員，永久免費，不用留信用卡，以後也不會跟創始成員收費。我們邀請的、自己來申請的都一樣：放行後就是創始成員。');
    expect(answer('申請了多久會放行？')).toContain('3 個問題沒填也可以申請，進社團後再補；補齊才有點數、上總榜。');
    expect(answer('要錢嗎？以後會收嗎？')).not.toContain('<p>不用。');
    // 公開 repo：頁面不放主辦人的帳號名稱
    expect(html).not.toMatch(/instagram\.com\/|threads\.(net|com)\/@|〔帳號〕|〔名稱〕/);
    for (const t of ['<strong>創始成員永久免費</strong>', '<strong>想走就走</strong>', '<strong>規章先看再決定</strong>', '<strong>每篇都有人看過</strong>', '<strong>不保證漲粉</strong>', '<strong>資料公開得很少</strong>']) expect(html).toContain(t);
    // 現有入口不可以不見：選單、三步下面的三條、頁尾
    for (const t of ['href="#spells">複製給 muse 的話</a>', 'href="#board">查我的點數</a>', '私訊「兩隻小豬」粉專</a>', '私訊主辦粉專</a>', '<a href="../">作品集</a>',
      'href="#join">看三步加入</a>', 'href="./rules/">先看規章</a>', '<a href="#faq">常見問題</a>']) expect(html).toContain(t);
  });
  test('作品集那張卡跟頁面同一種說法：前 50 位永久免費，沒有舊的收費字', () => {
    const catalog = JSON.parse(fs.readFileSync(path.join(DIR, '../app-catalog.json'), 'utf8'));
    const find = o => (Array.isArray(o) ? o : Object.values(o)).reduce((hit, v) => hit || (v && typeof v === 'object' ? (v.communityId === 'coop-leaderboard' ? v : find(v)) : null), null);
    const { desc } = find(catalog);
    expect(desc).toContain('前 50 位加入永久免費');
    for (const phrase of ['0.9', '美金', '月費', '訂閱', '扣款', '20 位']) expect([phrase, desc.includes(phrase)]).toEqual([phrase, false]);
    for (const f of ['../app-catalog.js', '../index.html']) expect(fs.readFileSync(path.join(DIR, f), 'utf8')).toContain(desc);
  });
  test('靜態檔有 7 天快取：改到的檔都換了版本字串', () => {
    const home = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
    const rules = fs.readFileSync(path.join(DIR, 'rules/index.html'), 'utf8');
    // 不寫死版本字串（寫死的話，每次改檔換版本都會誤紅）：同一個檔在每一頁都要帶版本、而且一致
    const top = fs.readFileSync(path.join(DIR, '../index.html'), 'utf8');
    const versions = (file, pages) => pages.map((html) => (html.match(new RegExp('/' + file.replace(/\./g, '\\.') + '\\?v=(\\w+)"')) || [])[1]);
    const same = (file, pages) => {
      const v = versions(file, pages);
      expect({ file, missing: v.includes(undefined), kinds: new Set(v).size }).toEqual({ file, missing: false, kinds: 1 });
      return v[0];
    };
    for (const f of ['rules-config.js', 'rules.js']) same(f, [home, rules]);
    for (const f of ['coop-spells.js', 'coop-leaderboard.css', 'coop-leaderboard.js']) same(f, [home]);
    // 規章版本寫在各語言字典裡：字典也要帶版本字串，來過的人才不會拿舊字典、整行變回中文。
    // 1226b 以前的版本已經在訪客的瀏覽器裡，不可以再用
    const dict = fs.readFileSync(path.join(DIR, 'coop-i18n.js'), 'utf8').match(/DICT_BASE \+ code \+ '\.js\?v=(\w+)'/);
    for (const v of [same('coop-i18n.js', [home, rules, top]), dict && dict[1]]) {
      expect(v).toBeTruthy();
      expect(['1225a', '1225b', '1225c', '1225d', '1226a']).not.toContain(v);
    }
  });
});
