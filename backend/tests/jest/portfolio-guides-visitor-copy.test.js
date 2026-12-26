'use strict';

// 12/24 逐頁當客人看，抓到的說法：照實寫、拿掉後台資料、英文改中文。這裡擋住它們寫回來。
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '../../public/AiHankApps');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const guide = name => read(`guides/${name}/index.html`);
const visible = html => html.replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('作品集右下角四個入口：任何寬度都一直浮著，滑到哪都按得到', () => {
  // 12/24 為了不蓋到作品名稱，手機改放頁尾；結果每次都要滑到最下面才按得到，12/25 改回浮動。這裡擋住再被移走。
  const html = read('index.html');
  const css = read('gift-sidebar.css');
  const foot = html.slice(html.indexOf('<div class="portfolio-shortcuts">'), html.indexOf('</div>', html.indexOf('<div class="portfolio-shortcuts">')));
  test('四個入口名稱、順序、連結都在', () => {
    expect(visible(foot).replace(/[\s↗]/g, '')).toBe('Agent動態APP趨勢營運數據管理中樞');
    expect([...foot.matchAll(/<a\s+[^>]*?href="([^"]+)"/g)].map(match => match[1])).toEqual(['agents/', 'reports/', 'ops/', 'hub/']);
  });
  test('只有一條規則：fixed 在右下角；沒有任何寬度或禮包展開時把它改掉、藏起來', () => {
    const rules = [...(html + css).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/[^{}]*\.portfolio-shortcuts\b[^{}]*\{([^}]*)\}/g)].map(match => match[1]);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatch(/position: fixed;/);
    expect(rules[0]).toMatch(/bottom: 22px;/);
    expect(rules[0]).not.toMatch(/display: none|static/);
  });
  test('手機和平板最下面留空間，最後一張卡片的按鈕不會被蓋住', () => {
    expect(css).toMatch(/@media \(max-width: 979px\) \{ \.wrap \{ padding-bottom: 128px; \} \}/);
    expect(css).toMatch(/\.wrap \{ padding: 16px 12px 128px; \}/);
  });
});

describe('夢話夥伴：回覆是 MiniMax 的模型給的，Mac 只負責轉送', () => {
  test('營運數據、介紹頁和隱私說明都不說成本機模型', () => {
    for (const page of ['ops/index.html', 'ops/ops-view.js', 'guides/dreambuddy/index.html', 'privacy/index.html']) {
      expect(read(page)).not.toMatch(/本機模型|本地模型|地端模型|跑在 Mac 上的 MiniMax/);
    }
    expect(visible(read('ops/index.html'))).toContain('夢話夥伴 用 MiniMax 的 AI 模型回覆');
    expect(visible(guide('dreambuddy'))).toContain('用 MiniMax 的 AI 模型回覆');
    expect(visible(guide('dreambuddy'))).toContain('你說的內容會送到 MiniMax');
  });
});

describe('介紹頁只寫客人需要的', () => {
  test('房東投報快算：輸入欄位和 App 截圖一樣，沒有的費用明講沒算', () => {
    const text = visible(guide('property'));
    expect(text).toContain('房價、頭期款、貸款利率、房貸年限、通貨膨脹率、每月租金、建築物的生命週期、買的時候屋齡幾年');
    expect(text).toContain('稅、管理費、修繕、仲介費和空租期都沒有算進去');
    expect(text).not.toMatch(/其他持有費用|成本納入評估|必要成本/);
  });
  test('巔峰之戰：沒有核對紀錄和版本代碼，有一張對戰畫面', () => {
    const html = guide('summit-battle');
    expect(visible(html)).not.toMatch(/核對|等待審查|待發布|0\.3\.65/);
    expect(html).toContain('src="assets/battle-1v1.jpg"');
  });
  test('紙上彈兵：審查資料收在折疊區，舊網址和影片都還在', () => {
    const html = guide('paper-flick-soldiers');
    const fold = html.slice(html.indexOf('<details class="support-more" id="store-review">'));
    const box = fold.slice(0, fold.indexOf('</details>'));
    const rest = html.replace(box, '');
    for (const inside of ['id="review"', 'id="review-video"', 'com.hankhuang.paperflicksoldiers</code>', '<video controls', 'App Review 操作指南']) {
      expect(box).toContain(inside);
      expect(rest).not.toContain(inside);
    }
    expect(visible(rest)).not.toMatch(/審查展示影片|App identifier/);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
  });
  test('紙上彈兵：從 #review、#review-video 進來會自動打開折疊區，其他網址不動', () => {
    const html = guide('paper-flick-soldiers');
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]).find(text => text.includes('store-review'));
    for (const [hash, opened] of [['#review', true], ['#review-video', true], ['#support', false], ['', false]]) {
      const box = { open: false }, scrolled = [];
      vm.runInNewContext(script, { location: { hash }, addEventListener() {}, document: {
        getElementById: id => (id === 'store-review' ? box : null),
        querySelector: selector => ({ scrollIntoView: () => scrolled.push(selector) }) } });
      expect([hash, box.open, scrolled]).toEqual([hash, opened, opened ? [hash] : []]);
    }
  });
  test('錢錢長大了：有三張 App 畫面，英文標語改中文', () => {
    const html = guide('piggy-growth');
    for (const name of ['home', 'future', 'wish']) expect(html).toContain(`src="assets/${name}.jpg"`);
    expect(visible(html)).not.toMatch(/READY WHEN YOU ARE|INTRODUCTION|iOS 5\.3\.0|Web App|均已提供正式版下載/i);
  });
  test('睡公園：沒有英文標語和 API，不用「載入中」的圖', () => {
    const html = guide('sleep-park');
    expect(visible(html)).not.toMatch(/Field Manual|Step 0|Local Market Mood|API/i);
    expect(html).not.toMatch(/01-nearby-parks|02-public-resources|03-search-this-area/);
    for (const [, name] of html.matchAll(/src="(assets\/[^"]+)"/g)) expect(fs.existsSync(path.join(root, 'guides/sleep-park', name))).toBe(true);
  });
  test('平台狀態一句話講完，不重複「已提供正式版下載」', () => {
    const run = app => {
      const node = { dataset: { portfolioPlatformStatus: 'x' }, textContent: '' };
      vm.runInNewContext(read('intro-platform-status.js'), { window: { AIHANK_APP_CATALOG: { apps: [{ communityId: 'x', ...app }] } }, document: { querySelectorAll: () => [node] } });
      return node.textContent;
    };
    expect(run({ publicGoogle: true, publicApple: true })).toBe('Google Play 和 App Store 都可以下載。');
    expect(run({ publicGoogle: true, publicApple: false })).toBe('Google Play 可以下載；App Store 還沒上架。');
    expect(run({ publicGoogle: false, publicApple: true })).toBe('App Store 可以下載；Google Play 還沒上架。');
    expect(run({})).toBe('Google Play 和 App Store 都還沒上架。');
  });
});

describe('介紹頁的圖說', () => {
  const pages = fs.readdirSync(path.join(root, 'guides')).filter(name => fs.existsSync(path.join(root, 'guides', name, 'index.html')));
  const captions = html => [...html.matchAll(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/g)].map(match => visible(match[1]).trim());
  const alts = html => [...html.matchAll(/<img\b[^>]*?\balt="([^"]*)"/g)].map(match => match[1]);

  test('每張圖都說明在做什麼：圖說不是只有編號，alt 不是「宣傳圖 3」，同一頁不重複', () => {
    expect(pages.length).toBeGreaterThan(10);
    for (const page of pages) {
      const html = guide(page);
      const app = html.match(/<title>([^<｜|]+)/)[1].trim();
      for (const text of captions(html)) {
        const says = text.replace(/[\d\s·・/—-]+$/, ''); // 「浪浪地圖 · 01」拿掉編號只剩 App 名字，等於沒說
        expect([page, text, says !== app && says.replace(/[^一-鿿]/g, '').length >= 4]).toEqual([page, text, true]);
      }
      for (const text of alts(html)) expect([page, text]).toEqual([page, expect.not.stringMatching(/^$|宣傳圖 ?\d|現行 App icon/)]);
      expect([page, new Set(alts(html)).size]).toEqual([page, alts(html).length]);
    }
  });
  test('浪浪地圖後三張的檔名和圖上的編號相反：照圖上的 05、06、07 排，圖說對到圖', () => {
    const shown = [...guide('stray-map').matchAll(/promo\/straymap\/(\d\d)\.jpg"[^>]*><figcaption>([^<]*)/g)].map(match => [match[1], match[2]]);
    expect(shown.map(([file]) => file)).toEqual(['01', '02', '03', '04', '07', '06', '05']);
    expect(shown[4][1]).toContain('關鍵字');
    expect(shown[5][1]).toContain('種類');
    expect(shown[6][1]).toContain('我也看到牠');
  });
  test('不寫哪天查的、哪天改介紹', () => {
    for (const page of pages) expect([page, visible(guide(page)).match(/介紹更新|\d{4}-\d{2}-\d{2} 查看/)]).toEqual([page, null]);
  });
  test('拾光：只說「家長」、不提後台帳戶、空間照實寫 1 TB', () => {
    const html = guide('timehut'), text = visible(html);
    expect(text).not.toMatch(/成人|大人|中央|管理者|無限|核對原工作|依實際畫面/);
    expect(html).not.toContain('promo/timehut/03.jpg'); // 圖上寫「無限相簿空間」
    expect(text).toContain('每個帳戶有 1 TB 空間');
    expect(text).toContain('存放照片和影片的地方由我們準備');
  });
});

describe('介紹頁的版面', () => {
  test('雙城烽火：八張圖的圖說和 alt 是一句話說明', () => {
    const html = guide('typeforge');
    const shown = [...html.matchAll(/promo\/(\d\d)\.jpg" alt="([^"]*)"><figcaption>([^<]*) <span>/g)].map(match => match.slice(1));
    expect(shown).toEqual([["01","雙城地圖上活字塔防即時交鋒，火焰與冰霜法術在戰場上爆發。"],["02","從中國神話的羿與希臘神話的阿耳忒彌斯中選一位英雄出戰。"],["03","用組字召出不同兵種，在城鎮與戰場地圖上部署迎敵。"],["04","兩路合印升成工事，巨大弩炮在發光法陣中成形，下方是可用字庫。"],["05","烈焰、霜封與戰鼓道具在戰場上同時發動，扭轉戰局。"],["06","三位英雄佈陣守住關口，攔截沿路進犯的敵軍。"],["07","四位將領協防兩城戰線，在河道與城牆之間共同迎敵。"],["08","文明圖鑑列出單位與設施，可查看聚落、村邑與城邑的數值。"]].map(([file, caption]) => [file, caption, caption]));
  });
  test('雙城烽火：大標題照手動斷句，標題欄不會比字窄', () => {
    const html = guide('typeforge');
    expect(html).toMatch(/\.section h2 \{[^}]*white-space: nowrap;/);
    expect(html).toMatch(/\.section-head \{[^}]*grid-template-columns: minmax\(min-content,/);
    expect(html).toMatch(/\.gameplay \{[^}]*grid-template-columns: minmax\(min-content,/);
  });
  test('「值得知道」最後一排少一格或兩格時，最後一格撐滿，不留灰塊', () => {
    const css = read('intro-page.css');
    expect(css).toContain('@media(min-width:901px){.note-band article:last-child:nth-child(3n+1){grid-column:1/-1;min-height:0}.note-band article:last-child:nth-child(3n+2){grid-column:span 2}}');
    for (const page of fs.readdirSync(path.join(root, 'guides'))) {
      if (!fs.existsSync(path.join(root, 'guides', page, 'index.html'))) continue;
      for (const [, version] of guide(page).matchAll(/intro-page\.css\?v=([\w-]+)/g)) expect([page, version]).toEqual([page, 'fonts-20261226']); // 舊版本號會拿到舊樣式
    }
  });
});

describe('介紹頁的標題和跑馬燈', () => {
  const pages = fs.readdirSync(path.join(root, 'guides')).filter(name => fs.existsSync(path.join(root, 'guides', name, 'index.html')));
  test('標題不拆開詞、最後一行不會只剩一兩個字：只在標點或 <wbr> 換行，各行平均，分句不用 <br>', () => {
    const css = read('intro-toolbar-v2.css');
    expect(css).toMatch(/^h1, h2, h3 \{ word-break: keep-all; overflow-wrap: anywhere; text-wrap: balance; \}/m);
    expect(css).toMatch(/^\.title-line \{ display: block; \}/m);
    // 標題欄要放得下「之後就是你的行程。」這種九個字的一句（1280 是 51px 的字、欄寬 547px）
    expect(read('intro-recovery.css')).toMatch(/^\.recovery-heading\{display:grid;grid-template-columns:\.96fr 1\.04fr;/m);
    for (const page of pages) {
      const html = guide(page);
      // 標點之間超過八個字的一句要有 <wbr>，窄手機才不會從詞的中間斷
      const long = [...html.matchAll(/<h2[^>]*>(.*?)<\/h2>/gs)].flatMap(m => m[1].replace(/<wbr>|<\/span>/g, '、').replace(/<[^>]+>/g, '').match(/[\u4e00-\u9fff]{9,}/g) || []);
      expect([page, long]).toEqual([page, []]);
      // 有多語版的介紹頁（帶 data-dict）用加了語言選項版位的那一版
      expect([page, html.match(/intro-toolbar-v2\.css\?v=([\w-]+)/)[1]]).toEqual([page, html.includes('data-dict=') ? 'lang3-20261226' : 'heading-wrap-20261226']);
      // 標題裡有 <br> 時瀏覽器不會平均各行；後面接的字另有樣式（em、span）、本來就很短的不算
      expect([page, html.match(/<h[1-3][^>]*>[^<]*<br ?\/?>[^<]+/g)]).toEqual([page, null]);
    }
  });
  test.each([['typeforge', 13], ['sleep-park', 16]])('%s 跑馬燈：任何螢幕寬度都填滿，接回開頭時也不會跳', (page, size) => {
    const html = guide(page);
    const text = html.match(/<div class="ticker"[^>]*><div>([^<]*)<\/div>/)[1];
    const half = text.slice(0, text.length / 2);
    expect(half + half).toBe(text); // 動畫走一半就接回開頭
    // 估寬：中文字和全形空格算一個字寬，圖案、英數字算半個，不算字距
    const width = [...half].reduce((sum, c) => sum + (/[\u3000-\u9fff]/.test(c) ? size : size / 2), 0);
    expect(width).toBeGreaterThan(5120);
    expect(html).toContain('to { transform: translateX(-50%); }');
  });
  test('有跑馬燈的介紹頁都在上面那條檢查裡', () => {
    const pages = fs.readdirSync(path.join(root, 'guides'), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
    expect(pages.filter(page => /class="ticker"|@keyframes (?:marquee|ticker)/.test(guide(page)))).toEqual(['sleep-park', 'typeforge']);
  });
  test('睡公園的語言選單寫明是示意', () => {
    expect(guide('sleep-park')).toMatch(/id="demo-language"[\s\S]*?<p>這個選單只是示意，選了網頁不會變。/);
  });
  // 12/26 螞蟻王國最大的按鈕是「遊戲支援」，下載要自己到頂端找；每一頁最上面第一顆實心按鈕都要能下載或打開。
  test('最上面的主按鈕是下載或打開，不是支援、玩法或看圖', () => {
    const pages = fs.readdirSync(path.join(root, 'guides'), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
    const main = {};
    for (const page of pages) {
      const hero = guide(page).match(/<header class="(?:intro-)?hero"[\s\S]*?<\/header>/)?.[0] || '';
      const first = hero.match(/<a [^>]*class="[^"]*\bprimary\b[^"]*"[^>]*>([^<]+)</) || hero.match(/<a [^>]*class="primary-action[^"]*"[^>]*>([^<]+)</);
      if (first) main[page] = first[1].trim();
    }
    expect(Object.keys(main)).toEqual(expect.arrayContaining(['anthill', 'paper-flick-soldiers', 'sleep-park', 'summit-battle', 'timehut', 'typeforge', 'weesh']));
    for (const [page, label] of Object.entries(main)) expect([page, label]).toEqual([page, expect.stringMatching(/下載|前往|開啟|打開/)]);
  });
  test('螞蟻王國：下載在前、支援還在旁邊，有三張看得到螞蟻的遊戲畫面', () => {
    const html = guide('anthill');
    const hero = html.match(/<header class="intro-hero"[\s\S]*?<\/header>/)[0];
    expect([...hero.matchAll(/<a [^>]*href="([^"]+)"/g)].map(m => m[1])).toEqual([
      'https://play.google.com/store/apps/details?id=com.hankhuang.anthill', 'https://eclawbot.com/AiHankApps/anthill/support.html']);
    expect(visible(html)).toContain('iPhone 版還在開發中');
    const shots = [...html.matchAll(/src="\.\.\/\.\.\/(promo\/anthill\/[^"]+-([0-9a-f]{12})\.jpg)"/g)];
    expect(shots).toHaveLength(3);
    for (const [, file, hash] of shots) {
      expect(require('crypto').createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex').slice(0, 12)).toBe(hash);
    }
  });
  test('介紹頁沒有像內部備註的說法', () => {
    const pages = fs.readdirSync(path.join(root, 'guides'), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
    for (const page of pages) expect([page, guide(page).match(/現行功能|以上方狀態為準|目前公開版本的基本體驗|以各平台目前介面為準|回到頁首查看下載連結/)]).toEqual([page, null]);
  });
  test('Wishlist.ai 介紹頁最上面放 App 畫面，不放圖示', () => {
    const hero = guide('weesh').match(/<header class="intro-hero"[\s\S]*?<\/header>/)[0];
    expect(hero.match(/<img[^>]*src="([^"]+)"/)[1]).toBe('../../promo/wishlist-current/ios-01.jpg');
  });
});
