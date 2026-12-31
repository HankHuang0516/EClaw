// 看板 #963 Muse 共好圈規章正本公開頁回歸測試。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const pub = path.join(__dirname, '..', '..', 'public', 'AiHankApps');
const rulesDir = path.join(pub, 'coop-leaderboard', 'rules');
const html = fs.readFileSync(path.join(rulesDir, 'index.html'), 'utf8');
const configSrc = fs.readFileSync(path.join(rulesDir, 'rules-config.js'), 'utf8');
const board = fs.readFileSync(path.join(pub, 'coop-leaderboard', 'index.html'), 'utf8');
const portfolio = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const catalog = fs.readFileSync(path.join(pub, 'app-catalog.json'), 'utf8');
const rulesJs = fs.readFileSync(path.join(rulesDir, 'rules.js'), 'utf8');

// 規章每次改內容都要升版本。最後一列是現在這一版：版本、更新日期、內容指紋。
// 指紋對不上時：升 rules-config.js 的 version 和 updatedAt、同步 rules/index.html 和 14 份字典的版本那一行，再在這裡加一列；不要改舊的那一列。
// 只改錯字、規則沒變：版本不用升，直接換掉最後一列的指紋。
const EDITIONS = [
  ['v19', '2026-12-26', '1d8197fb17e47938'],
  ['v20', '2026-12-26', '83e3425074f0c3fb'],
  ['v21', '2026-12-26', '5ce7c1ef24c331af'],
  ['v22', '2026-12-26', '4e501367c14d67fc'],
  ['v23', '2026-12-26', 'c2f6f4be33f73a57'],
  ['v24', '2026-12-30', 'b66a28ca389b1b18'],
  ['v25', '2026-12-30', '471d4fa26ae7e62e'],
  ['v26', '2026-12-31', '6c8084b65ad3fdd0'],
  ['v27', '2027-01-01', '82b6ba1c7fed8b72']
];
// 規章頁看得到的字加上設定值；版本那一行、排版和樣式不算。
function fingerprint(page, cfg) {
  const { version, updatedAt, ...numbers } = cfg;
  const words = page.slice(page.indexOf('<main'), page.indexOf('</main>')).replace(/<p class="version">.*?<\/p>/s, '')
    .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha256').update(words + JSON.stringify(numbers)).digest('hex').slice(0, 16);
}

function loadConfig(src) {
  const sandbox = {};
  // eslint-disable-next-line no-new-func
  new Function('globalThis', src)(sandbox);
  return sandbox.COOP_RULES_CONFIG;
}

describe('coop rules 963', () => {
  test('規章內容改了就要升版本；每種語言寫的版本和日期都跟設定一樣', () => {
    const cfg = loadConfig(configSrc);
    expect([cfg.version, cfg.updatedAt, fingerprint(html, cfg)]).toEqual(EDITIONS[EDITIONS.length - 1]);
    expect(new Set(EDITIONS.map(([version]) => version)).size).toBe(EDITIONS.length);
    // 量法本身：改一個字、改一個數字會變；只改版本那一行、只換排版不會變
    expect(fingerprint(html.replace('不上排行榜', '會上排行榜'), cfg)).not.toBe(fingerprint(html, cfg));
    expect(fingerprint(html, { ...cfg, postCost: 11 })).not.toBe(fingerprint(html, cfg));
    expect(fingerprint(html.replace(`>${cfg.version}<`, '>v99<').replace(/\n +/g, '\n'), { ...cfg, version: 'v99' })).toBe(fingerprint(html, cfg));

    const line = html.match(/<p class="version">(.*?)<\/p>/)[1];
    const dir = path.join(pub, 'coop-leaderboard', 'i18n'), files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
    expect(files).toHaveLength(14);
    for (const file of files) {
      const sandbox = {};
      // eslint-disable-next-line no-new-func
      new Function('window', fs.readFileSync(path.join(dir, file), 'utf8'))(sandbox);
      const [dict] = Object.values(sandbox.COOP_I18N_DICT), text = dict[line];
      expect([file, typeof text]).toEqual([file, 'string']);
      expect([file, text.includes(`>${cfg.version}<`), text.includes(`>${cfg.updatedAt}<`)]).toEqual([file, true, true]);
    }
  });


  // 看板卡 1502（Hank 12/31「第二篇只能是投稿」）：有連結沒寫【投稿】先不刊出，問過才算投稿
  test('v27: 舊句不再出現，每種語言都有新句翻譯', () => {
    const NEW_A = '有連結、但沒寫【投稿】：先不刊出。管理員會私訊或在審核時問你要不要當成投稿，你說要才刊出、扣點。等你回覆或退回，都不扣點，也不算違規。';
    const NEW_B = '這版改了什麼：有附連結、但沒寫【投稿】的貼文，先不刊出，問過你要當成投稿才刊出、扣點。已經入社的人不用重新同意。';
    expect(html).toContain(NEW_A);
    expect(html).toContain(NEW_B);
    expect(html).not.toContain('先當一般文章刊出');
    const dir = path.join(pub, 'coop-leaderboard', 'i18n'), files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
    expect(files).toHaveLength(14);
    for (const file of files) {
      const src = fs.readFileSync(path.join(dir, file), 'utf8');
      expect([file, src.includes('先當一般文章刊出')]).toEqual([file, false]);
      const sandbox = {};
      // eslint-disable-next-line no-new-func
      new Function('window', src)(sandbox);
      const [dict] = Object.values(sandbox.COOP_I18N_DICT);
      for (const key of [NEW_A, NEW_B]) {
        expect([file, typeof dict[key], (dict[key] || '').includes('【投稿】')]).toEqual([file, 'string', true]);
        expect([file, dict[key].trim().length > 0]).toEqual([file, true]);
      }
    }
  });

  // 看板卡 1374（12/30 Hank 定案 A）：放行先給 30 點、三題一週補、逾期凍結補齊恢復
  test('放行先給點、三題一週補、凍結恢復：兩頁和每種語言說法一致', () => {
    const listed = board.match(/<p id="faqCountListed" hidden>(.*?)<\/p>/)[1];
    const join = board.match(/<b class="plus">\+<span data-rule="joinPoints">30<\/span><\/b><strong>.*?<\/strong>/)[0];
    const step = html.match(/<li>(到<a href="\.\.\/#board">公開總榜<\/a>用社員名稱查本人點數。.*?)<\/li>/)[1];
    const plain = (s) => s.replace(/<[^>]+>/g, '');
    expect(plain(listed)).toContain('放行');
    expect(plain(join)).toContain('放行就先給');
    expect(plain(step)).toContain('放行就先給');
    for (const text of [board, html]) {
      expect(text).toContain('一週內補完');
      expect(text).toContain('點數先凍結');
      expect(text).toContain('不踢人');
      expect(text).not.toMatch(/補齊才有點數|補齊後才有|先補齊 3 個問題，再投稿/);
    }
    const dir = path.join(pub, 'coop-leaderboard', 'i18n');
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
      const sandbox = {};
      // eslint-disable-next-line no-new-func
      new Function('window', fs.readFileSync(path.join(dir, file), 'utf8'))(sandbox);
      const [dict] = Object.values(sandbox.COOP_I18N_DICT);
      for (const text of [listed, Object.keys(dict).find((key) => key.startsWith(join)), step]) {
        expect([file, typeof dict[text]]).toEqual([file, 'string']);
        expect([file, /30|٣٠/.test(plain(dict[text])) || text === listed]).toEqual([file, true]);
      }
    }
  });

  // 看板卡 1395（12/30）：規章補「三題去哪裡補」一句，各語言同步
  test('三題去哪裡補：規章頁與每種語言都有，意思一致', () => {
    const key = '補 3 個問題去哪裡補：在社團置頂第一篇底下留言就可以，寫你的作品連結、想用的社員名稱，並寫同意規章而且已滿 18 歲。';
    expect(html).toContain('<li>' + key + '</li>');
    const dir = path.join(pub, 'coop-leaderboard', 'i18n');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
    expect(files).toHaveLength(14);
    for (const file of files) {
      const sandbox = {};
      // eslint-disable-next-line no-new-func
      new Function('window', fs.readFileSync(path.join(dir, file), 'utf8'))(sandbox);
      const [dict] = Object.values(sandbox.COOP_I18N_DICT);
      expect([file, typeof dict[key]]).toEqual([file, 'string']);
      expect([file, /18|١٨/.test(dict[key])]).toEqual([file, true]);
      expect([file, dict[key].length > 20]).toEqual([file, true]);
    }
  });


  // 看板卡 1467（12/31）：置頂第一篇＋移除非官方標示，各語言守門
  test('1467: 舊句與非官方標示在兩頁和每種語言都不再出現', () => {
    const banned = /非官方|公告那篇底下|新朋友報到|官方無關|unofficial|inoffiziell|no oficial|non officielle|não oficial|nonresmi|tidak rasmi|ไม่เป็นทางการ|không chính thức|非公式|비공식|غير رسمي|गैर-आधिकारिक|لا علاقة لها بـ Meta|Meta के आधिकारिक पक्ष|ไม่เกี่ยวข้องกับ Meta|share-1\.jpg|share-2\.jpg/i;
    expect(html).not.toMatch(banned);
    expect(board).not.toMatch(banned);
    // 分享預覽圖換 share-3.jpg（舊圖印著非官方社群），兩頁 og/twitter 都指新圖
    expect(html).toContain('property="og:image" content="https://eclawbot.com/AiHankApps/coop-leaderboard/img/share-3.jpg"');
    expect(html).toContain('name="twitter:image" content="https://eclawbot.com/AiHankApps/coop-leaderboard/img/share-3.jpg"');
    expect(board).toContain('property="og:image" content="https://eclawbot.com/AiHankApps/coop-leaderboard/img/share-3.jpg"');
    expect(board).toContain('name="twitter:image" content="https://eclawbot.com/AiHankApps/coop-leaderboard/img/share-3.jpg"');
    expect(board).toContain('沒有附連結的自我介紹、心得請到置頂第一篇底下留言。社團第二篇起只放投稿。');
    const dir = path.join(pub, 'coop-leaderboard', 'i18n');
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
      const src = fs.readFileSync(path.join(dir, file), 'utf8');
      expect([file, banned.test(src)]).toEqual([file, false]);
      const sandbox = {};
      // eslint-disable-next-line no-new-func
      new Function('window', src)(sandbox);
      const [dict] = Object.values(sandbox.COOP_I18N_DICT);
      for (const key of ['沒有連結的文章：請到置頂第一篇底下留言', '社團第二篇起只放投稿。自我介紹、心得、提示詞、教學、問問題，都到置頂第一篇底下留言。', '直接發成貼文的不會刊出，管理員會請你改貼到第一篇底下；不扣點，也不算違規。之前已經刊出的不動。']) {
        expect([file, typeof dict[key]]).toEqual([file, 'string']);
      }
    }
  });

  test('five numbers and points are config values', () => {
    const cfg = loadConfig(configSrc);
    expect(cfg).toMatchObject({
      joinPoints: 30, monthlyPoints: 30, stackJoinMonth: false,
      postCost: 10, feedbackPoints: 3,
      pointsCarryOver: true, starterFollowerThreshold: null,
      firstPauseDays: 7, appealDays: 7,
      exitPointsVoid: true, leaderboardRemoveSameDay: false, ledgerKeepMonths: 6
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
    expect(html.indexOf('先看這 6 點')).toBeLessThan(html.indexOf('帳號與 muse'));
    const changed = loadConfig(configSrc.replace('firstPauseDays: 7', 'firstPauseDays: 9'));
    expect(changed.firstPauseDays).toBe(9);
  });

  test('member-readable sections present, internal judging wording absent', () => {
    for (const phrase of ['可以做什麼', '不可以做什麼', '點數怎麼算', '投稿格式', '回饋格式',
      '發文格式與給 muse 的步驟', '被退回怎麼辦', '怎麼申訴', '怎麼退出、退出後怎麼處理', '個資怎麼用',
      '帳號一律是真人的', '強烈建議使用 muse', '不是硬性要求', '不退件、不扣點、權益相同',
      '同一套格式', '代發、代寫要照實標示', '不用每一則先問本人',
      '點數沒用完可以累積', '不設追蹤數門檻', '入會當月不疊加',
      '前 50 位加入的都是創始成員，永久免費，不用留信用卡', '想退出，在臉書社團按「退出社團」就可以',
      '退出後點數作廢', '退出後想回來，會恢復原本的社員編號，點數從 0 開始，不會再送一次加入的 <span data-rule="joinPoints">30</span> 點。', '退出後我們會把你在總榜上的名字拿掉', '先看這 6 點', '代操作須符合平台允許方式', '符合平台規定', '給剛起步的創作者和粉專經營者']) {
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
    for (const block of [part('<h2>怎麼申訴</h2>', '</section>'), part('想退出，在臉書社團按「退出社團」就可以', '</p>'), part('id="contact"', '</section>')]) {
      expect(block).toContain('私訊');
      expect(block).toContain(fb);
    }
    expect(part('<h2>怎麼申訴</h2>', '</section>')).toContain('私訊裡寫明：社員名稱、處置日期、理由、相關連結');
  });

  // 規章 v24（12/30 看板卡 1374）：回饋貼連結不用截圖，看不到留言不算
  test('一則合格回饋：兩個地方都留言、新格式、核對 3 件事、補件、看不到留言、帳號登記', () => {
    const at = html.indexOf('id="feedback"');
    const block = html.slice(at, html.indexOf('</section>', at)).replace(/<[^>]+>/g, '');
    for (const phrase of ['兩個地方都要留言，才給點。只在社團留言，是 0 點。',
      '不用截圖', '看不到就不給點', '點進作品連結，找得到同一個帳號、同一段文字的留言。空格、換行、表情符號不一樣沒關係。',
      '那個帳號是你登記的帳號。', '不是你自己的作品。同一個人同一篇只算一次，一天最多 10 則。', '寫得好不好不影響點數',
      '不用另外填表。第一次回報寫的帳號，核對過就登記成你的。', '一個平台帳號只能登記給一位社員', '「舊帳號 → 新帳號」',
      '24 小時內補上就給點，不算違規。', '直接回在同一則回報底下，不用重發。', '只在社團留言的也可以補',
      '留言被平台藏起來', '作品不能留言', '名字和內容都是假的']) expect(block).toContain(phrase);
    const f = html.slice(html.indexOf('<h2>回饋格式'));
    const format = f.slice(f.indexOf('<pre>') + 5, f.indexOf('</pre>'));
    expect(format).toBe(['【回饋】', '我在作品底下的帳號：（平台＋帳號名稱）', '我的留言（原文照貼）：',
      '作品連結：（把你留言的那篇作品連結貼在這裡，不用截圖）',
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
      '0.9', '美金', '月費', '扣款', '先付費才入社', '第一批先收 20 位', '為什麼要收費', '怎麼取消付費',
      // 完整改版（規章 v15）：兩頁不寫訂閱、福利社，也不寫會催人的話
      '訂閱', '福利社', '退費', '付費', '第一批', '20 位', '限時免費', '限時優惠', '最後機會', '名額有限', '恢復收費', '原價']) {
      expect(all).not.toContain(phrase);
    }
  });

  test('leaderboard and portfolio link to rules page', () => {
    expect(board).toContain('href="./rules/"');
    // 12/24 Hank：「沒圖又介紹的好爛」——介紹給人看，不放網址；規章用按鈕連過去（下面 rulesLink 那條）
    const card = JSON.parse(catalog).apps.find((a) => a.communityId === 'coop-leaderboard');
    expect(card.desc).not.toMatch(/https?:/);
    // 12/25：作品集卡片跟入口頁說同一件事（前 50 位加入永久免費；不寫舊的收費字）
    expect(card.desc).toContain('前 50 位加入永久免費');
    expect([...card.desc].length).toBeLessThanOrEqual(100);
    for (const text of [catalog, portfolio]) expect(text).not.toMatch(/每月 0\.9 美金|第一批收 20 位/);
    expect(portfolio).toContain(card.desc);
    expect(card.icon).toBeTruthy();
    expect(card.promo).toBeTruthy();
    expect(catalog).toContain('coop-leaderboard');
    expect(html).toContain('href="../"');
  });

  // 12/26 需求方：公開頁不說明主辦人的訊息是誰寫、誰送的；入口、規章和 14 份翻譯都不可以再出現
  test('no page or translation says who writes the organizer\'s messages', () => {
    const dir = path.join(__dirname, '../../public/AiHankApps/coop-leaderboard');
    const files = ['index.html', 'rules/index.html', ...fs.readdirSync(path.join(dir, 'i18n')).filter((f) => f.endsWith('.js')).map((f) => `i18n/${f}`)];
    expect(files).toHaveLength(16);
    const banned = ['主辦人的 AI 助理', '代寫代發', '主辦人不會每一則先看', '是 AI 寫的嗎', '主办人的 AI 助理', '代写代发', '是 AI 写的吗',
      "organizer's AI assistant", 'written and sent by muse', 'message written by AI', '主催者のAIアシスタント', '代筆・代送', '주최자의 AI 비서', '대신 쓰고 대신 보낸다',
      'ผู้ช่วย AI muse ของผู้จัด', 'เขียนแทนและโพสต์แทน', 'trợ lý AI muse của người tổ chức', 'viết thay đăng thay', 'asisten AI penyelenggara', 'pembantu AI penganjur',
      'el asistente de IA del organizador', "l'assistant IA de l'organisateur", 'KI-Assistent muse des Organisators', 'o assistente de IA do organizador', 'आयोजक का AI सहायक', 'مساعد الذكاء الاصطناعي للمنظّم'];
    for (const file of files) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      expect([file, banned.filter((phrase) => text.includes(phrase))]).toEqual([file, []]);
    }
  });

  // 12/25 需求方：擴到 IG、可以私訊邀請 → 規章要寫清楚我們怎麼邀請人、邀請名冊記什麼
  test('v15: how we invite, and what the invite list keeps', () => {
    const part = (from, to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)));
    const invite = part('<h2>我們怎麼邀請人</h2>', '</section>');
    for (const phrase of ['先留言或直接私訊都可以', '同一個帳號只邀請一次', '你說不要，我們就不再聯絡', '我們不會要你的密碼、驗證碼或付款']) {
      expect(invite).toContain(phrase);
    }
    // 12/26 需求方：公開頁不說明主辦人的訊息是誰寫、誰送的（兩種說法都不寫）；保證不了的也不寫
    expect(invite).not.toMatch(/muse|AI|代寫|代發|本人寫|親自|一個人只邀請一次|幫我打的|照我的意思/);
    const privacy = part('id="privacy"', '</section>');
    expect(privacy).toContain('邀請名冊：我們主動邀請過的公開帳號，會記下平台、帳號名稱、作品類型、大約的追蹤數、邀請日期、我們傳給你的訊息和你的回覆');
    expect(privacy).toContain('不公開，也不會拿去推銷別的東西');
    // 名冊還不能刪單筆之前，規章不先答應「會刪」
    expect(html).not.toMatch(/我們會刪|其他內容刪掉/);
    for (const phrase of ['哪些作品可以投稿', '這幾種不收：限時動態、私人帳號的貼文、直播、要花錢才看得到的內容、不是你自己做的東西',
      '各平台去哪裡留', '這些不算作品底下的留言：私訊給作者、回覆限時動態、直播聊天室、只按讚或只轉發',
      '同意規章而且已滿 18 歲', '要滿 18 歲', '不私訊其他社員推銷、拉人去別的群組，或要求互相追蹤',
      '有人要你付錢、給密碼或驗證碼（我們不會跟你要這些，遇到就不是我們）', 
      // v20（12/26）需求方：「直接放行」→ 不分誰找來的，前 50 位都是創始成員
      '前 50 位加入的都是創始成員，永久免費，不用留信用卡，以後也不會跟創始成員收費。我們邀請的、自己來申請的都一樣：放行後就是創始成員。', '3 個問題沒填也可以申請，放行就先給 30 點、上總榜，3 個問題一週內補完；一週還沒補，點數先凍結，補了就恢復，不踢人。']) {
      expect(html).toContain(phrase);
    }
    // 後台還沒有「退出」的動作，不寫當天；主辦人是誰要寫清楚，但不放帳號
    for (const text of [html, board]) {
      expect(text).not.toMatch(/當天拿掉|共好圈(不|沒有)收費/);
      expect(text).toMatch(/主辦人(是)? Hank/);
    }
    // 滿 50 位以後收不收費還沒決定，兩頁都不寫；「自己來申請的也算」沒有需求方原話，也不寫
    for (const text of [html, board]) expect(text).not.toMatch(/滿 50 位(以後|之後)|自己看到來申請的都算|不收錢 以後也不收/);
    for (const text of [html, board]) {
      expect(text).toContain('前 50 位加入的都是創始成員，永久免費，不用留信用卡，以後也不會跟創始成員收費。我們邀請的、自己來申請的都一樣：放行後就是創始成員。');
      // 主動私訊邀請照舊：只從主辦人自己的帳號傳
      expect(text).toContain('邀請都只會從主辦人 Hank 自己的帳號傳出來：IG、Threads 是他的帳號，臉書是他的個人帳號，會傳給粉專。別的帳號傳來的邀請，都不是我們。');
      // 沒做的事不先答應；不同意公開名稱的人可以留在社團
      expect(text).not.toMatch(/留個名|不入會/);
      // 申請就放行：沒有「先私訊才放行」這一步，免費也不看是不是受邀
      expect(text).not.toMatch(/受邀|先用自己的帳號|也會傳給自己申請的人|對得上會比較快/);
      expect(text).toContain('我們不會要你的密碼、驗證碼或付款');
      expect(text).not.toMatch(/管理的人會(先)?私訊|只會由[^。]*傳給粉專。|先在作品底下留言，再私訊/);
    }
  });

  // v18（12/25）需求方：「我們的目的是互相幫自己的文章留言衝人氣」「清楚明確定義 muse遇到這種文章分享文的核准條件是甚麼」
  test('v18: 開頭先講目的；什麼叫投稿、沒有連結的文章到置頂第一篇、投稿範例', () => {
    const hero = html.slice(html.indexOf('<h1>'), html.indexOf('<h2>'));
    expect(hero).toContain('把你自己那篇貼文的連結丟進來，社員會去你那篇留言；你也去別人那篇看完、留言，互相把人氣衝起來。');
    expect(html).not.toContain('先給別人回饋，再分享自己的作品');
    const at = html.indexOf('id="posts"');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(html.indexOf('id="format"'));
    const block = html.slice(at, html.indexOf('</section>', at));
    const text = block.replace(/<[^>]+>/g, '');
    for (const phrase of ['寫了【投稿】，也附上你自己那一篇貼文的公開連結，才是投稿。', '單獨一篇公開的貼文或影片，點進去能按讚、能留言，而且是你自己的作品。主頁、商店、社團邀請、限時動態、私人帳號、直播、要花錢才看得到的內容都不算',
      '點數夠 10 點就刊出，扣 10 點，每個人一天最多 2 篇', '少寫一欄不會退件', '沒寫【投稿】：先不刊出。管理員會私訊或在審核時問你要不要當成投稿，你說要才刊出、扣點。等你回覆或退回，都不扣點，也不算違規。',
      '沒有連結的文章：請到置頂第一篇底下留言', '社團第二篇起只放投稿。自我介紹、心得、提示詞、教學、問問題，都到置頂第一篇底下留言。',
      '直接發成貼文的不會刊出，管理員會請你改貼到第一篇底下；不扣點，也不算違規。之前已經刊出的不動。', '有沒有連結都一樣']) expect(text).toContain(phrase);
    expect(text).not.toContain('3 條都符合就會刊出');
    // 有連結、格式沒寫齊也收：別的段落不可以再寫「缺一欄退回」
    expect(html).not.toMatch(/缺一欄退回|含格式不符/);
    // 範例要有【投稿】、網址、想請大家看、發文者四行
    const sample = html.slice(html.indexOf('照著抄就能用的範例'));
    const lines = sample.slice(sample.indexOf('<pre>') + 5, sample.indexOf('</pre>')).split('\n');
    expect(lines).toHaveLength(4);
    [/^【投稿】/, /^https:\/\//, /^想請大家看：/, /^發文者：/].forEach((re, i) => expect(lines[i]).toMatch(re));
    // 按讚照舊只建議；不寫成買賣互讚
    expect(hero).toContain('建議順手按個讚');
    expect(html).not.toMatch(/互讚|按讚(給|有|換)點/);
  });

  // Hank 12/26：「個人臉書的公開貼文能不能投稿 可以吧 只要能留言按讚的」。同一天有社員投了社團裡的貼文被退
  test('v24: 能按讚能留言的公開貼文就能投；社團裡的不行；三題一週補、逾期凍結：兩頁和每種語言都有', () => {
    const cfg = loadConfig(configSrc);
    const plain = (s) => s.replace(/<[^>]+>/g, '');
    const li = (page, start) => (page.match(new RegExp(`<(li|p)>(${start}.*?)</\\1>`)) || [])[2];
    const [group, order] = ['私密社團裡的貼文（包括這個社團）', '3 個問題一週內補完就可以；'].map((start) => {
      expect([start, li(html, start)]).toEqual([start, li(board, start)]);
      return li(html, start);
    });
    expect(group).toContain('只給朋友看的貼文、關掉留言的貼文，都不能投稿。請先在自己的臉書、IG 或 Threads 公開發一篇');
    const own = li(html, '要是你自己的公開貼文'), check = li(html, '投稿前先打開那個連結看'), again = li(html, '同一篇貼文，滿 ');
    // 後台擋幾天，規章就要寫幾天：沒寫出來的規則不可以拿來退人
    expect(plain(again)).toContain(`滿 ${cfg.sameLinkDays} 天才能再投一次`);
    expect(fs.readFileSync(path.join(__dirname, '../../aihankapps-coop-admin949.js'), 'utf8')).toContain(`< ${cfg.sameLinkDays} * 24 * 3600 * 1000`);
    expect(own).toContain('社員點進去，能按讚、能留言，就可以投稿');
    expect(check).toContain('跳出登入框不代表不公開');
    expect(plain(html)).toContain('臉書的貼文和影片（個人臉書、粉專都可以）');
    expect(plain(html + board)).not.toMatch(/沒登入也打得開|沒登入的瀏覽器|臉書粉專的貼文/);
    const dir = path.join(pub, 'coop-leaderboard', 'i18n');
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
      const sandbox = {};
      // eslint-disable-next-line no-new-func
      new Function('window', fs.readFileSync(path.join(dir, file), 'utf8'))(sandbox);
      const [dict] = Object.values(sandbox.COOP_I18N_DICT);
      for (const text of [group, order, own, check, again]) expect([file, typeof dict[text]]).toEqual([file, 'string']);
      expect([file, Object.keys(dict).filter((k) => /沒登入也打得開|沒登入的瀏覽器|臉書粉專的貼文/.test(k))]).toEqual([file, []]);
    }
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
    for (const phrase of ['名次、社員名稱、累積回饋點數、本月回饋則數、目前點數', '本月回饋則數是回饋的則數，不是點數', '同意規章，就是同意公開這五個欄位', '沒填同意公開名稱、或不同意公開名稱的人，用代號顯示，一樣記點、上總榜，不公開他的名字。', '同意規章，就是同意公開名次、社員名稱、累積回饋點數、本月回饋則數與目前點數五個欄位']) {
      expect(html).toContain(phrase);
    }
    // 作品集規章直接可點入口
    expect(portfolio).toContain("rulesLink.href = (typeof withCurrentLang");
    expect(portfolio).toContain("'coop-leaderboard/rules/'");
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
