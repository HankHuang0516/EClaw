'use strict';

// 12/24 逐頁當客人看，抓到的說法：照實寫、拿掉後台資料、英文改中文。這裡擋住它們寫回來。
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '../../public/AiHankApps');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const guide = name => read(`guides/${name}/index.html`);
const visible = html => html.replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('手機和平板直放的作品集：四個入口在標題下面一行，不再浮動', () => {
  const html = read('index.html');
  const phone = html.slice(html.indexOf('@media (max-width: 979px)'), html.indexOf('@media (max-width: 620px)'));
  const links = part => [...part.matchAll(/<a\s+[^>]*?href="([^"]+)"/g)].map(match => match[1]);
  const quick = html.slice(html.indexOf('<nav class="quick-links"'), html.indexOf('</nav>', html.indexOf('<nav class="quick-links"')));
  const foot = html.slice(html.indexOf('<div class="portfolio-shortcuts">'), html.indexOf('</div>', html.indexOf('<div class="portfolio-shortcuts">')));

  test('標題下和頁尾是同樣四個入口，名稱和順序一樣', () => {
    expect(visible(quick).replace(/\s/g, '')).toBe('Agent動態APP趨勢營運數據管理中樞');
    expect(visible(foot).replace(/[\s↗]/g, '')).toBe('Agent動態APP趨勢營運數據管理中樞');
    expect(links(quick)).toEqual(['agents/', 'reports/', 'ops/', 'hub/']);
    expect(links(foot)).toEqual(links(quick));
    expect(html).toMatch(/<h1>我的APP作品集<\/h1>\s*(?:<!--[^>]*-->\s*)?<nav class="quick-links"/);
  });
  test('小於 980：一行、可點高度 44px、頁尾那組不浮動；電腦版照舊浮在右下角', () => {
    expect(phone).toMatch(/\.quick-links \{[^}]*display: flex;[^}]*white-space: nowrap;/);
    expect(phone).toMatch(/\.quick-links a \{[^}]*min-height: 44px;/);
    expect(phone).toMatch(/\.portfolio-shortcuts \{ position: static;/);
    expect(html).toMatch(/\.quick-links \{ display: none; \}/);
    expect(html).toMatch(/\.portfolio-shortcuts \{\s*position: fixed;/);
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
  test('雙城烽火：八張圖的圖說和 alt 就是圖上的標題', () => {
    const html = guide('typeforge');
    const shown = [...html.matchAll(/promo\/(\d\d)\.jpg" alt="([^"]*)"><figcaption>(\S+) /g)].map(match => match.slice(1));
    expect(shown).toEqual([['01', '雙城開戰'], ['02', '召喚英雄'], ['03', '活字成軍'], ['04', '合印升階'], ['05', '道具逆轉'], ['06', '佈陣守線'], ['07', '合作共禦'], ['08', '文明圖鑑']]
      .map(([file, title]) => [file, title, title]));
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
      for (const [, version] of guide(page).matchAll(/intro-page\.css\?v=([\w-]+)/g)) expect([page, version]).toEqual([page, '20261225']); // 舊版本號會拿到舊樣式
    }
  });
});
