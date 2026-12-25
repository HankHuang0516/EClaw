// 看板 #963 Muse 共好圈規章正本公開頁回歸測試。
const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, '..', '..', 'public', 'AiHankApps');
const rulesDir = path.join(pub, 'coop-leaderboard', 'rules');
const html = fs.readFileSync(path.join(rulesDir, 'index.html'), 'utf8');
const configSrc = fs.readFileSync(path.join(rulesDir, 'rules-config.js'), 'utf8');
const board = fs.readFileSync(path.join(pub, 'coop-leaderboard', 'index.html'), 'utf8');
const portfolio = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const catalog = fs.readFileSync(path.join(pub, 'app-catalog.json'), 'utf8');
const rulesJs = fs.readFileSync(path.join(rulesDir, 'rules.js'), 'utf8');

function loadConfig(src) {
  const sandbox = {};
  // eslint-disable-next-line no-new-func
  new Function('globalThis', src)(sandbox);
  return sandbox.COOP_RULES_CONFIG;
}

describe('coop rules 963', () => {
  test('five numbers and points are config values', () => {
    const cfg = loadConfig(configSrc);
    expect(cfg).toMatchObject({
      joinPoints: 30, monthlyPoints: 30, stackJoinMonth: false,
      postCost: 10, feedbackPoints: 3,
      pointsCarryOver: true, starterFollowerThreshold: null,
      firstPauseDays: 7, appealDays: 7,
      exitPointsVoid: true, leaderboardRemoveSameDay: true, ledgerKeepMonths: 6
    });
    // 頁面數字由設定填入：data-rule 欄位齊，改設定值渲染值跟著變
    for (const key of ['version', 'updatedAt', 'joinPoints', 'monthlyPoints', 'postCost',
      'feedbackPoints', 'firstPauseDays', 'appealDays', 'ledgerKeepMonths']) {
      expect(html).toContain(`data-rule="${key}"`);
    }
    expect(cfg).not.toHaveProperty('monthlyFeeUsdApprox'); // 12/25「受邀的永久免費」：創始期不用訂閱，設定檔不再有月費
    expect(rulesJs).not.toContain('monthlyFeeUsdApprox');
    expect(html.split('權益相同').length - 1).toBe(1);
    expect(html.split('代操作須符合平台允許方式').length - 1).toBe(1);
    expect(html.indexOf('先看這 5 點')).toBeLessThan(html.indexOf('帳號與 muse'));
    const changed = loadConfig(configSrc.replace('firstPauseDays: 7', 'firstPauseDays: 9'));
    expect(changed.firstPauseDays).toBe(9);
  });

  test('member-readable sections present, internal judging wording absent', () => {
    for (const phrase of ['可以做什麼', '不可以做什麼', '點數怎麼算', '投稿格式', '回饋格式',
      '發文格式與給 muse 的步驟', '被退回怎麼辦', '怎麼申訴', '怎麼退出、退出後怎麼處理', '個資怎麼用',
      '帳號一律是真人的', '強烈建議使用 muse', '不是硬性要求', '不退件、不扣點、權益相同',
      '同一套格式', '代發、代寫要照實標示', '不用每一則先問本人',
      '點數沒用完可以累積', '不設追蹤數門檻', '入會當月不疊加',
      '現在是創始期，受邀加入的創始成員永久免費，不用訂閱', '目標先找 50 位創始成員', '想退出，自己退出臉書社團就可以',
      '退出後點數作廢', '總榜上的名字當天拿掉', '非官方', '先看這 5 點', '兩隻小豬福利社', '拿滿 40 顆星', '共好圈不是福利社改名', '內容不互放', '代操作須符合平台允許方式', '符合平台規定', '加入共好圈不用訂閱；福利社是兒童 App 的社團，兩個社團要分開加入', '粉專、IG 等平台剛起步的創作者']) {
      expect(html).toContain(phrase);
    }
    // 看板 #954：內部說法改白話，意思留著
    for (const phrase of ['買發文權', '改規章只改這裡', 'SOP', '批次掃', '日常執行人', '去識別', '書面寫明', '金流憑證', '監督查核', '程式庫', '繞審', '程式碼', '咒語', '本輪', '作業前']) {
      expect(html).not.toContain(phrase);
    }
    for (const phrase of ['會員和 muse 都以這一頁為準', '加入不等於可以直接發文', '不要一次大量讀取社團內容', '由管理員私下告訴本人', '拿掉名字等看得出是誰的資料',
      '不收卡號、收據這類付款資料', '抽查點數和回饋有沒有記對', '也不會放到外人看得到的地方', '照首頁「給 muse 的話」寫出來的', '繞過審核、買點',
      '看到〔〕還沒換成本人的內容，先問本人，不要送出']) {
      expect(html).toContain(phrase);
    }
    expect(html).not.toContain('判：');
    expect(html).not.toContain('證據：');
  });

  test('appeal, leaving and contact all say to message the page', () => {
    const part = (from, to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)));
    const fb = 'href="https://www.facebook.com/twopiggyhavefun/"';
    for (const block of [part('<h2>怎麼申訴</h2>', '</section>'), part('想退出，自己退出臉書社團就可以', '</p>'), part('id="contact"', '</section>')]) {
      expect(block).toContain('私訊');
      expect(block).toContain(fb);
    }
    expect(part('<h2>怎麼申訴</h2>', '</section>')).toContain('私訊裡寫明：社員名稱、處置日期、理由、相關連結');
  });

  // 規章 v13（12/25）：「社員有進入連結留言回復, 並且也有在該貼文留言回復」「留言截圖：(不接受連結)」
  test('一則合格回饋：兩個地方都留言、新格式、核對 4 件事、補件、特殊情況、帳號登記', () => {
    const at = html.indexOf('id="feedback"');
    const block = html.slice(at, html.indexOf('</section>', at)).replace(/<[^>]+>/g, '');
    for (const phrase of ['兩個地方都要留言，才給點。只在社團留言，是 0 點。',
      '截圖看得到作品、你的帳號、你的留言。', '點進作品連結，找得到同一個帳號、同一段文字的留言。空格、換行、表情符號不一樣沒關係。',
      '那個帳號是你登記的帳號。', '不是你自己的作品。同一個人同一篇只算一次，一天最多 5 則。', '寫得好不好不影響點數',
      '不用另外填表。第一次回報寫的帳號，核對過就登記成你的。', '一個平台帳號只能登記給一位社員', '「舊帳號 → 新帳號」',
      '24 小時內補上就給點，不算違規。', '直接回在同一則回報底下，不用重發。', '只在社團留言的也可以補',
      '留言被平台藏起來', '截圖要拍到作品，和「不能留言」的地方', '名字和內容都是假的']) expect(block).toContain(phrase);
    const f = html.slice(html.indexOf('<h2>回饋格式'));
    const format = f.slice(f.indexOf('<pre>') + 5, f.indexOf('</pre>'));
    expect(format).toBe(['【回饋】', '我在作品底下的帳號：（平台＋帳號名稱）', '我的留言（原文照貼）：',
      '留言截圖：（貼圖在這則留言裡，一張要同時看得到作品、我的帳號、我的留言；只收截圖，不收連結）',
      '回饋者：本人寫／muse 協助寫／muse 代寫（照實填）'].join('\n'));
    // 範例裡兩邊的帳號、文字真的一樣
    const demo = html.slice(html.indexOf('class="demo"'), html.indexOf('class="demo-key"'));
    const same = cls => new Set([...demo.matchAll(new RegExp(`class="${cls}">([^<]+)<`, 'g'))].map(m => m[1]));
    expect([...same('demo-id')]).toHaveLength(1);
    expect([...same('demo-text')]).toHaveLength(1);
    const privacy = html.slice(html.indexOf('id="privacy"'));
    expect(privacy).toContain('只用來核對點數、避免別人冒用，不公開');
    expect(html).toContain('href="#feedback"'); expect(board).toContain('href="./rules/#feedback"');
  });

  test('舊的回饋格式、跟新規則打架的說法，哪裡都沒有', () => {
    const spells = fs.readFileSync(path.join(pub, 'coop-leaderboard', 'coop-spells.js'), 'utf8');
    for (const text of [html, board, spells]) {
      for (const phrase of ['看到的優點', '可以改的地方', '指出哪一段', '罐頭', '具體回饋', '寫出你看到的具體內容', '回饋連結']) expect(text).not.toContain(phrase);
    }
    expect(portfolio).not.toContain('留具體的回饋'); expect(catalog).not.toContain('留具體的回饋');
  });

  test('old wording residue is zero', () => {
    const all = html + board;
    for (const phrase of ['約 1 美元', '美元', 'NT$', '30 元', '台幣', '會員各有 Muse', '會員本身可以是 muse', '背後是真人或 muse',
      '硬性要用 muse', '必須使用 muse', '我們不負責退費', '能否累積【待定】', '累積待定',
      // 12/25 創始期受邀永久免費、不用訂閱、先找 50 位
      '0.9', '美金', '月費', '扣款', '先付費才入社', '第一批先收 20 位', '為什麼要收費', '怎麼取消付費']) {
      expect(all).not.toContain(phrase);
    }
  });

  test('leaderboard and portfolio link to rules page', () => {
    expect(board).toContain('href="./rules/"');
    // 12/24 Hank：「沒圖又介紹的好爛」——介紹給人看，不放網址；規章用按鈕連過去（下面 rulesLink 那條）
    const card = JSON.parse(catalog).apps.find((a) => a.communityId === 'coop-leaderboard');
    expect(card.desc).not.toMatch(/https?:/);
    // 12/25：作品集卡片跟入口頁說同一件事（創始期受邀永久免費、不用訂閱、先找 50 位）
    expect(card.desc).toContain('創始期受邀加入永久免費、不用訂閱');
    expect(card.desc).toContain('先找 50 位');
    expect([...card.desc].length).toBeLessThanOrEqual(100);
    for (const text of [catalog, portfolio]) expect(text).not.toMatch(/每月 0\.9 美金|第一批收 20 位/);
    expect(portfolio).toContain(card.desc);
    expect(card.icon).toBeTruthy();
    expect(card.promo).toBeTruthy();
    expect(catalog).toContain('coop-leaderboard');
    expect(html).toContain('href="../"');
  });

  test('six config values generate wording, labels unified, five public fields', () => {
    for (const key of ['stackJoinMonth', 'pointsCarryOver', 'starterFollowerThreshold', 'exitPointsVoid', 'leaderboardRemoveSameDay']) {
      expect(html).toContain(`data-rule-text="${key}"`);
      expect(rulesJs).toContain(key);
    }
    // Hank 12/24 15:01「3位不同會員的合格回饋真實完成 -> 只要 muse-1看過就可以」：管理員看過就刊出，不再等三位
    expect(html).not.toMatch(/reviewersNeeded|3 ?位不同會員|湊不滿/);
    expect(html).toContain('管理員看過、核准刊出時才正式扣');
    // Hank 12/24 15:03「拿點數換按讚明文禁止 -> 但建議幫忙按讚」：建議按、不計點、不是條件
    expect(html).toContain('建議順手幫忙按個讚支持作者。按讚不算點數，也不是條件');
    expect(html).toContain('按讚、分享、追蹤不給點，也不能互相約定');
    // 總榜點數同來源、不寫死
    expect(board).toContain('rules/rules-config.js');
    for (const key of ['joinPoints', 'monthlyPoints', 'postCost', 'feedbackPoints']) {
      expect(board).toContain(`data-rule="${key}"`);
    }
    expect(board).not.toMatch(/給 30 點|扣 10 點|\+3 點/);
    // 標示兩種均接受（與 #958 代發/代寫對照）
    for (const phrase of ['muse 協助發／muse 代發', 'muse 協助寫／muse 代寫', '兩種都接受', '不會因格式被退件']) {
      expect(html).toContain(phrase);
    }
    // 五公開欄位含本月回饋則數（則數不是點數），入會同意同步
    for (const phrase of ['名次、社員名稱、累積回饋點數、本月回饋則數、目前點數', '本月回饋則數是回饋的則數，不是點數', '入會即同意公開這五個欄位', '入會即同意公開名次、社員名稱、累積回饋點數、本月回饋則數與目前點數五個欄位']) {
      expect(html).toContain(phrase);
    }
    // 作品集規章直接可點入口
    expect(portfolio).toContain("rulesLink.href = 'coop-leaderboard/rules/'");
    expect(portfolio).toContain('coop-rules-link');
  });

  test('missing config refuses rendering and static text is correct (Dot round 2)', () => {
    const cfg = loadConfig(configSrc);
    // no-JS: every data-rule span has static text matching config
    const spans = [...html.matchAll(/<span data-rule="([^"]+)">([^<]*)<\/span>/g)];
    expect(spans.length).toBeGreaterThan(15);
    for (const [, key, text] of spans) {
      expect(text.trim()).not.toBe('');
      expect(text).toBe(String(cfg[key]));
    }
    // missing config: banner shown, policy text not reversed
    function runMissing(pageHtml) {
      const els = [...pageHtml.matchAll(/<span data-rule(-text)?="([^"]+)">([^<]*)<\/span>/g)]
        .map((m) => ({ isText: !!m[1], key: m[2], textContent: m[3],
          getAttribute(n) { return (n === 'data-rule-text') === this.isText ? this.key : null; } }));
      let banner = null;
      const main = { firstChild: null, insertBefore(b) { banner = b; } };
      const document = {
        querySelectorAll: (sel) => els.filter((e) => sel.includes('-text') ? e.isText : !e.isText),
        querySelector: () => main,
        createElement: () => ({ textContent: '', className: '', setAttribute() {} }),
        body: main
      };
      // eslint-disable-next-line no-new-func
      new Function('window', 'document', rulesJs)({}, document);
      return { els, banner };
    }
    for (const page of [html, board]) {
      const { els, banner } = runMissing(page);
      expect(banner && banner.textContent).toContain('規章暫不可用，勿代操作');
      const carry = els.find((e) => e.key === 'pointsCarryOver');
      expect(carry.textContent).toContain('可以累積');
      expect(carry.textContent).not.toContain('月底歸零');
    }
    expect(rulesJs).not.toContain('COOP_RULES_CONFIG || {}');
  });
});
