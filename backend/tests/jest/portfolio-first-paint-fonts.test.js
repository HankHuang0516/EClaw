'use strict';

// 12/26：慢網路（1.6 Mbps）約 2 秒才出現第一個字，因為要等字型清單（276 KB）下載完；/api/docs 在手機縮成電腦版。
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const express = require('express');
const request = require('supertest');

const root = path.resolve(__dirname, '../../public/AiHankApps');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

describe.each(['index.html', 'ops/index.html', 'reports/index.html'])('先用系統字，網路字型載好再換：%s', name => {
  const html = read(name);
  const outside = html.replace(/<noscript>[\s\S]*?<\/noscript>/g, '');
  const links = outside.match(/<link\b[^>]*fonts\.googleapis\.com\/css2[^>]*>/g);

  test('字型清單不擋第一次顯示；關掉 JavaScript 照樣有字型', () => {
    expect(links).toHaveLength(1);
    expect(links[0]).toContain('rel="stylesheet"');
    expect(links[0]).toContain('media="print" onload="this.media=\'all\'"');
    const href = /href="([^"]+)"/.exec(links[0])[1];
    expect(html).toContain(`<noscript><link rel="stylesheet" href="${href}"></noscript>`);
    expect(href).toContain('display=swap');
    expect(href).not.toContain(';'); // 粗細寫一段範圍：清單只有一份，不是每種粗細各一份
  });
  test('系統字的行高、英數寬度調成跟網路字型差不多，每個用到 Noto 的地方都接得上', () => {
    for (const family of ['AH Sans', 'AH Serif']) {
      const faces = html.match(new RegExp(`@font-face\\{font-family:"${family}"[^}]+\\}`, 'g'));
      expect(faces).toHaveLength(4); // 中文兩種粗細＋英數兩種粗細
      const tall = family === 'AH Sans' ? [116, 28.8] : [115.1, 28.6];
      for (const face of faces) {
        const pct = key => Number((new RegExp(`${key}:([\\d.]+)%`).exec(face) || [0, 100])[1]);
        const k = pct('size-adjust') / 100;
        expect(face).toMatch(/src:local\(.*line-gap-override:0%/);
        expect(pct('ascent-override') * k).toBeCloseTo(tall[0], 0);
        expect(pct('descent-override') * k).toBeCloseTo(tall[1], 0);
      }
      expect(faces.filter(face => /size-adjust:1\d\d%.*unicode-range:U\+20-7E/.test(face))).toHaveLength(2);
    }
    const uses = html.match(/["']Noto (?:Sans|Serif) TC["'],? ?["']?[\w ]*/g);
    expect(uses.length).toBeGreaterThan(1);
    for (const use of uses) expect(use).toMatch(/Noto Sans TC["'], ?["']AH Sans|Noto Serif TC["'], ?["']AH Serif/);
  });
});

test('APP 趨勢的發布清單對得上這一份頁面', () => {
  const { files } = JSON.parse(read('reports/release.json'));
  expect(createHash('sha256').update(fs.readFileSync(path.join(root, 'reports/index.html'))).digest('hex')).toBe(files['index.html']);
});

test('/api/docs：手機照手機寬度排，名稱是 EClawbot', async () => {
  const app = express();
  app.use('/api/docs', require('../../api-docs')().router);
  const page = (await request(app).get('/api/docs/').expect(200)).text;
  expect(page.match(/<meta name="viewport" content="width=device-width, initial-scale=1">/g)).toHaveLength(1);
  expect(page).toContain('<title>EClawbot API Documentation</title>');
  expect(page).toContain('id="swagger-ui"');
  const { info } = (await request(app).get('/api/docs/openapi.json').expect(200)).body;
  expect([info.title, info.contact.name]).toEqual(['EClawbot Platform API', 'EClawbot Support']);
  expect(info.description).not.toMatch(/\bEClaw\b/);
  expect((await request(app).get('/api/docs/swagger-ui-init.js').expect(200)).text).toContain('EClawbot Platform API');
});

describe('推廣頁按鈕寫「打開 EClawbot」、評測頁的分數寫「15 分」：15 種語言都有', () => {
  const pub = path.resolve(root, '..');
  const dict = fs.readFileSync(path.join(pub, 'shared/i18n.js'), 'utf8');
  const all = key => [...dict.matchAll(new RegExp(`"${key}": "([^"]*)"`, 'g'))].map(m => m[1]);

  test.each([['promo.html', 'promo_video_primary_cta'], ['promo-meta.html', 'promo_meta_primary_cta']])('%s', (file, key) => {
    const words = all(key);
    expect(words).toHaveLength(15);
    expect(words).toContain('打開 EClawbot');
    expect(words).toContain('打开 EClawbot');
    expect(words.filter(w => !w.includes('EClawbot') || /portal|cổng|포털|พอร์ทัล|بوابة/i.test(w))).toEqual([]);
    expect(fs.readFileSync(path.join(pub, file), 'utf8')).toContain(`data-i18n="${key}">Open EClawbot</a>`);
  });
  test('/arena', () => {
    const words = all('arena_points');
    expect(words).toHaveLength(15);
    expect(words).toContain('{n} 分');
    expect(words.filter(w => !w.includes('{n}'))).toEqual([]);
    const page = fs.readFileSync(path.join(pub, 'arena/index.html'), 'utf8');
    expect(page).toContain("i18n.t('arena_points', { n: t.pts }");
    expect(page).not.toMatch(/\}pt</);
  });
});

describe('介紹頁、隱私權政策、詐騙帝國企劃：第一次顯示不等 Google 字型', () => {
  const own = ['privacy/index.html', 'projects/fraud-empire/index.html', 'guides/sleep-park/index.html', 'guides/typeforge/index.html'];
  const shared = fs.readdirSync(path.join(root, 'guides')).map(name => `guides/${name}/index.html`)
    .filter(name => fs.existsSync(path.join(root, name)) && read(name).includes('intro-page.css'));

  test('作品集裡沒有任何一頁的網路字型會擋住第一個字', () => {
    expect(shared).toHaveLength(8);
    for (const name of [...own, ...shared]) {
      const links = read(name).replace(/<noscript>[\s\S]*?<\/noscript>/g, '').match(/<link\b[^>]*fonts\.googleapis\.com\/css2[^>]*>/g);
      expect([name, links.length]).toEqual([name, 1]);
      expect(links[0]).toContain('media="print" onload="this.media=\'all\'"');
      expect(read(name)).toContain(`<noscript><link rel="stylesheet" href="${/href="([^"]+)"/.exec(links[0])[1]}"></noscript>`);
    }
    for (const css of fs.readdirSync(root).filter(name => name.endsWith('.css'))) expect([css, /@import[^;]*fonts\./.test(read(css))]).toEqual([css, false]);
  });
  test('換字時用同一組調過行高的系統字；不跟 Google 要它沒有的字型', () => {
    const css = read('intro-page.css');
    for (const text of [css, ...own.map(read)]) {
      expect(text.match(/@font-face\{font-family:"AH Serif"/g)).toHaveLength(4);
      expect(text).toMatch(/"Noto Serif TC", ?"AH Serif"/);
    }
    expect(css).toContain('--sans:"Noto Sans TC","AH Sans"');
    expect(read('guides/typeforge/index.html')).not.toContain('family=IBM+Plex+Sans+TC');
  });
});

describe('首頁的瀏覽次數先佔好位置，讀到、讀不到、很慢都不推動下面', () => {
  const note = '台灣時間 {date} · 瀏覽次數，非不重複人數';
  test('一開始就在頁面上，高度照最長那句', () => {
    const html = read('index.html');
    expect(html).toMatch(/id="categoryChips"><\/div>\s*<!--[^>]*-->\s*<div class="portfolio-traffic-summary" id="portfolio-traffic-summary">/);
    expect(html).toContain(`<small><span data-size aria-hidden="true">${note}</span><span data-note>統計載入中</span></small>`);
    expect(html).toMatch(/\.portfolio-traffic-summary \[data-size\] \{ visibility: hidden;/);
    expect(html).toMatch(/\.portfolio-traffic-summary small > span \{ grid-area: 1 \/ 1; \}/);
    // 外語版在顯示以前就換成那個語言，佔的高度才會對；所以這兩句要剛好是翻譯表裡的字
    for (const file of fs.readdirSync(path.join(root, 'coop-leaderboard/i18n')).filter(name => name.endsWith('.js'))) {
      const dict = read(`coop-leaderboard/i18n/${file}`);
      expect([file, dict.includes(`"${note}":`), dict.includes('"統計載入中":')]).toEqual([file, true, true]);
    }
    expect(read('portfolio-analytics.js')).not.toContain('.portfolio-traffic-summary{'); // 樣式晚到就會跳
  });
  test('每種狀態只換字，佔位的那句不變；第一次回應以前不寫讀不到', () => {
    const js = read('portfolio-analytics.js');
    const body = /function render\(\) \{[\s\S]*?\n {4}\}\n/.exec(js)[0].replace('function render() {', '');
    const show = (data, asked) => {
      const el = {};
      const summary = { querySelector: key => (el[key] = el[key] || {}) };
      new Function('document', 'data', 'asked', 'production', 't', 'count', body)({ getElementById: () => summary }, data, asked, true, s => s, n => n ?? '--');
      return [el['[data-note]'].textContent, el['[data-size]'], el['[data-today]'].textContent];
    };
    expect(show(null, false)).toEqual(['統計載入中', undefined, '--']);
    expect(show(null, true)).toEqual(['統計暫不可用，稍後重試', undefined, '--']);
    expect(show({ day: '2027-01-03', site: { today: 7, total: 9 } }, true)).toEqual([note.replace('{date}', '2027-01-03'), undefined, 7]);
  });
});

describe('晚到的東西不把內容往下推', () => {
  const guides = fs.readdirSync(path.join(root, 'guides')).map(name => `guides/${name}/index.html`)
    .filter(name => fs.existsSync(path.join(root, name)) && read(name).includes('intro-toolbar-v2.js'));

  test('介紹頁：工具列在內文最前面就放好，不等整頁讀完', () => {
    expect(guides.length).toBeGreaterThanOrEqual(14);
    for (const name of guides) {
      const html = read(name);
      const tags = html.match(/<script\b[^>]*intro-toolbar-v2\.js[^>]*>/g);
      expect([name, tags.length, /\b(defer|async)\b/.test(tags[0].replace(/"[^"]*"/g, ''))]).toEqual([name, 1, false]);
      expect([name, /^<body\b[^>]*>\s*(<!--[^>]*-->\s*)?<script src="\.\.\/\.\.\/intro-toolbar-v2\.js/.test(html.slice(html.indexOf('<body')))]).toEqual([name, true]);
      // 工具列要讀 APP 清單，也要看得到有沒有外語版，這兩個標籤都得在它前面
      expect([name, html.indexOf('app-catalog.js') < html.indexOf('intro-toolbar-v2.js')]).toEqual([name, true]);
      if (html.includes('data-dict=')) expect([name, html.indexOf('data-dict=') < html.indexOf('<body')]).toEqual([name, true]);
    }
  });
  test('語言選單還沒來時先留位置，來了就收掉；沒有外語版的頁不留', () => {
    const js = read('intro-toolbar-v2.js');
    expect(js).toMatch(/if \(document\.querySelector\('script\[data-dict\]'\)\) \{\s*const room[\s\S]*?'coop-lang-switch coop-lang-room'[\s\S]*?toolbar\.appendChild\(room\);/);
    const css = read('intro-toolbar-v2.css');
    expect(css).toMatch(/\.coop-lang-room \{ visibility: hidden; width: \d+px; height: 46px; \}/);
    expect(css).toContain('.portfolio-intro-toolbar:has(#coop-lang-switch) .coop-lang-room { display: none; }');
  });
  test('雙城烽火開頭兩張宣傳圖寫了尺寸，載到時不會撐開', () => {
    expect(read('guides/typeforge/index.html').match(/<div class="poster"><img src="[^"]+" width="221" height="480"/g)).toHaveLength(2);
  });
  test('首頁卡片：按鈕和禮包公告都加好才一起出現；程式沒來也最多等 2.5 秒', () => {
    const html = read('index.html');
    expect(html).toContain('.cards-pending .portfolio-layout { visibility: hidden; }');
    const render = html.indexOf('      renderChips();\n      renderGrid();\n');
    expect(html.lastIndexOf("classList.add('cards-pending')", render)).toBeGreaterThan(0);
    expect(html.lastIndexOf('setTimeout(showCards, 2500)', render)).toBeGreaterThan(0);
    // 加按鈕的兩支都在 DOMContentLoaded 做事，照先後登記：喜歡與介紹 → 點擊統計 → 顯示
    const order = ['src="gift-sidebar.js', 'src="community-v6.js', 'src="portfolio-analytics.js', "addEventListener('DOMContentLoaded', showCards)"].map(text => html.indexOf(text));
    expect(order.every((at, index) => at > (order[index - 1] ?? 0))).toBe(true);
    expect(html).toMatch(/portfolio-analytics\.js\?v=[\w-]+" data-portfolio-traffic-loader><\/script>/); // community-v6.js 看到這個標籤就不會再載一次
    const version = text => /portfolio-analytics\.js\?v=([\w-]+)/.exec(text)[1];
    expect(version(html)).toBe(version(read('community-v6.js')));
  });
  test('外語首頁：瀏覽次數那塊行高固定，換字型不變高', () => {
    expect(read('index.html')).toMatch(/html:not\(\[lang\^="zh"\]\) \.portfolio-traffic-summary \{ font-family: system-ui[^}]*line-height: 1\.45; \}/);
  });
});
