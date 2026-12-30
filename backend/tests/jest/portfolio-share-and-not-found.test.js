'use strict';

// 12/24：分享到 LINE、臉書沒有圖和說明；打錯網址只看到英文「Cannot GET」；幾頁介紹有看不見的字和內部說法。
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { aihankappsNotFound, siteNotFound, redirectScamRecords, SITE_PAGE } = require('../../aihankapps-not-found');
const { noticeHtml } = require('../../fraud-empire-demo-retirement');

const backend = path.resolve(__dirname, '../..');
const root = path.join(backend, 'public/AiHankApps');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const visible = html => html.replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// JPEG 的寬高（讀檔頭，不用另外裝套件）
function jpegSize(file) {
  const data = fs.readFileSync(file);
  for (let at = 2; at < data.length;) {
    const marker = data[at + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [data.readUInt16BE(at + 7), data.readUInt16BE(at + 5)];
    at += 2 + data.readUInt16BE(at + 2);
  }
  return null;
}

describe('分享預覽：標題、說明和 1200×630 的圖', () => {
  const guides = ['anthill', 'chumen', 'doomsday', 'dreambuddy', 'eclawbot', 'paper-flick-soldiers', 'piggy-growth', 'property',
    'sleep-park', 'stray-map', 'summit-battle', 'timehut', 'typeforge', 'weesh'].map(name => `guides/${name}/`);
  const pages = ['', 'agents/', 'ops/', 'reports/', 'privacy/', 'ten-lab/', 'stray-map/', 'coop-leaderboard/', 'tools/simulator-manager/', ...guides]
    .map(page => [`https://eclawbot.com/AiHankApps/${page}`, path.join(root, page, 'index.html')]);
  pages.push(['https://eclawbot.com/scam-records/', path.join(backend, 'scam-records/index.html')]);
  // 詐騙帝國這一頁由伺服器產生；資料夾裡的 index.html 是凍結版本，不送給客人，也不可以改。
  pages.push(['https://eclawbot.com/AiHankApps/projects/fraud-empire/', null]);

  test.each(pages)('%s', (url, file) => {
    const html = file ? fs.readFileSync(file, 'utf8') : noticeHtml('zh-TW');
    const head = html.slice(0, html.indexOf('</head>'));
    const og = name => [...head.matchAll(new RegExp(`<meta property="og:${name}" content="([^"]*)">`, 'g'))].map(match => match[1]);
    expect(og('title')).toHaveLength(1);
    expect(og('title')[0].length).toBeGreaterThan(2);
    expect(og('description')).toHaveLength(1);
    expect([...og('description')[0]].length).toBeGreaterThan(8);
    expect([...og('description')[0]].length).toBeLessThanOrEqual(90);
    expect(og('url')).toEqual([url]);
    expect(og('image')).toHaveLength(1);
    expect(og('image')[0]).toMatch(/^https:\/\/eclawbot\.com\/AiHankApps\/[\w/-]+\.jpg$/);
    expect(jpegSize(path.join(root, og('image')[0].replace('https://eclawbot.com/AiHankApps/', '')))).toEqual([1200, 630]);
    expect(head).toContain('<meta name="twitter:card" content="summary_large_image">');
  });
});

// 看板卡 1391：詐騙帝國開發中未上架，有 canonical、維持 noindex；公開上架才移除 noindex 進 sitemap。
describe('詐騙帝國專案頁 canonical 與 noindex', () => {
  test.each(['zh-TW', 'zh-CN', 'en', 'ja', 'ko'])('%s', locale => {
    const html = noticeHtml(locale);
    expect(html).toContain('<link rel="canonical" href="https://eclawbot.com/AiHankApps/projects/fraud-empire/">');
    expect(html).toContain('<meta name="robots" content="noindex,nofollow">');
  });
});

describe('EClawbot 網站的分享預覽圖', () => {
  test.each(['landing', 'enterprise', 'promo', 'promo-chat-avatar'])('%s：現在的名字，1200×630', name => {
    const html = fs.readFileSync(path.join(backend, `public/${name}.html`), 'utf8');
    const images = [...html.matchAll(/<meta (?:property="og:image"|name="twitter:image") content="https:\/\/eclawbot\.com([^"]*)">/g)].map(match => match[1]);
    expect(images).toHaveLength(2);
    expect(images[0]).toBe(images[1]);
    // 舊圖全英文，右下角寫的是舊名字。
    expect(images[0]).not.toContain('vector-hero-v1');
    expect(jpegSize(path.join(backend, 'public', images[0]))).toEqual([1200, 630]);
  });

  // 公開頁都不再用舊名字的正方形圖示；寫了尺寸就要跟圖一樣。
  test('公開頁、公開介紹頁和分享聊天都換成現在的圖', () => {
    const pages = ['arena/index', 'arena/exam', 'promo-meta', 'privacy-policy', ...['about-founder', 'bot/about', 'community', 'compare', 'index', 'info',
      'invite', 'marketplace', 'petdx-browser', 'share-chat', 'stories/case', 'stories/index'].map(name => `portal/${name}`)].map(name => `public/${name}.html`);
    for (const file of [...pages, 'community-ssr.js']) {
      const text = fs.readFileSync(path.join(backend, file), 'utf8');
      const images = [...text.matchAll(/<meta (?:property="og:image"|name="twitter:image") content="https:\/\/eclawbot\.com([^"]*)"/g)].map(match => match[1]);
      expect([file, images.length > 0]).toEqual([file, true]);
      for (const image of images) expect([file, image, ...jpegSize(path.join(backend, 'public', image))]).toEqual([file, image, 1200, 630]);
      for (const [, side, size] of text.matchAll(/og:image:(width|height)" content="(\d+)"/g)) expect([file, side, size]).toEqual([file, side, side === 'width' ? '1200' : '630']);
      expect([file, text.includes('name="twitter:card" content="summary_large_image"')]).toEqual([file, true]);
    }
  });
  test('公開檔案裡沒有任何一頁還拿舊圖示當分享圖', () => {
    const files = fs.readdirSync(path.join(backend, 'public'), { recursive: true }).map(String).filter(name => name.endsWith('.html')).map(name => `public/${name}`);
    expect(files.length).toBeGreaterThan(100);
    const old = [...files, 'community-ssr.js', 'index.js'].filter(file => /<meta [^>]*(?:og:image|twitter:image)"[^>]*og-image\.png/.test(fs.readFileSync(path.join(backend, file), 'utf8')));
    expect(old).toEqual([]);
    expect(fs.readFileSync(path.join(backend, 'index.js'), 'utf8')).not.toContain('og-image.png');
  });
  test('登入頁：名字連回首頁，下面說這是什麼', () => {
    const html = fs.readFileSync(path.join(backend, 'public/portal/index.html'), 'utf8');
    expect(html).toMatch(/<h1><a href="\/" data-i18n="portal_app_title"[^>]*>EClawbot<\/a><\/h1>\s*<p data-i18n="login_tagline">/);
  });
  test('支援、隱私和遊戲資料站也有自己的圖', () => {
    for (const page of ['anthill/privacy.html', 'anthill/support.html', 'piggy-growth/privacy.html', 'piggy-growth/support.html', 'support/paper-flick-soldiers/index.html', 'guides/typeforge/database/index.html', 'stray-map-settings/index.html']) {
      const image = fs.readFileSync(path.join(root, page), 'utf8').match(/<meta property="og:image" content="https:\/\/eclawbot\.com\/AiHankApps\/([^"]+)">/);
      expect([page, ...jpegSize(path.join(root, image[1]))]).toEqual([page, 1200, 630]);
    }
  });
});

describe('打錯網址', () => {
  const app = express();
  app.use('/AiHankApps', express.static(root), aihankappsNotFound);
  const browser = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

  test('瀏覽器看到中文頁和回作品集的按鈕，狀態仍是 404', async () => {
    for (const url of ['/AiHankApps/guides/nope/', '/AiHankApps/nope.html', '/aihankapps/typo']) {
      const res = await request(app).get(url).set('Accept', browser).expect(404);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.text).toContain('找不到這一頁');
      expect(res.text).toContain('<a href="/AiHankApps/">回到我的 APP 作品集</a>');
      expect(res.text).not.toContain('Cannot GET');
    }
  });
  test('圖片、樣式、資料和程式的請求照舊，不會拿到一頁 HTML', async () => {
    for (const url of ['/AiHankApps/og/nope.jpg', '/AiHankApps/nope.css', '/AiHankApps/nope.json']) {
      expect((await request(app).get(url).set('Accept', browser).expect(404)).text).not.toContain('找不到這一頁');
    }
    expect((await request(app).get('/AiHankApps/nope').set('Accept', 'application/json').expect(404)).text).not.toContain('找不到這一頁');
    expect((await request(app).post('/AiHankApps/nope').set('Accept', browser).expect(404)).text).not.toContain('找不到這一頁');
    expect((await request(app).get('/AiHankApps/').set('Accept', browser).expect(200)).text).toContain('我的APP作品集');
  });
  test('正式的程式接在作品集靜態檔後面', () => {
    const index = fs.readFileSync(path.join(backend, 'index.js'), 'utf8');
    expect(index).toMatch(/setHeaders: setAiHankAppsCacheHeaders\n\}\)\);\napp\.use\('\/AiHankApps', aihankappsNotFound\);/);
  });
});

describe('主站打錯網址（12/26）', () => {
  const vm = require('vm');
  const app = express();
  app.get('/AiHankApps/scam-records', redirectScamRecords);
  app.use('/AiHankApps', aihankappsNotFound);
  app.get('/arena/:token', (_req, _res, next) => next());
  app.use(siteNotFound);
  const browser = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

  test('網頁給「找不到這一頁」和回首頁，狀態仍是 404；作品集底下還是回作品集', async () => {
    for (const url of ['/nosuch', '/portal/nosuch.html', '/arena/nosuch', '/a/b/c/']) {
      const res = await request(app).get(url).set('Accept', browser).expect(404);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.text).toContain('<h1>找不到這一頁</h1>');
      expect(res.text).toContain('<a href="/">回到首頁</a>');
      expect(res.text).not.toMatch(/Cannot GET|nosuch|undefined|\$\{/);
    }
    expect((await request(app).get('/AiHankApps/nosuch').set('Accept', browser).expect(404)).text).toContain('<a href="/AiHankApps/">回到我的 APP 作品集</a>');
  });
  test('/api 回 JSON；圖片、樣式、程式和非網頁的請求不會拿到一整頁', async () => {
    for (const method of ['get', 'post', 'delete']) {
      const res = await request(app)[method]('/api/nosuch').set('Accept', browser).expect(404);
      expect(res.body).toEqual({ success: false, error: 'not_found', message: 'Not found' });
    }
    for (const url of ['/nosuch.png', '/shared/nosuch.js', '/nosuch.css', '/nosuch.json']) {
      expect((await request(app).get(url).set('Accept', browser).expect(404)).text).not.toContain('找不到這一頁');
    }
    expect((await request(app).get('/nosuch').set('Accept', 'application/json').expect(404)).text).not.toContain('找不到這一頁');
    expect((await request(app).post('/nosuch').set('Accept', browser).expect(404)).text).not.toContain('找不到這一頁');
  });
  test('/AiHankApps/scam-records 帶到 /scam-records/', async () => {
    for (const url of ['/AiHankApps/scam-records', '/AiHankApps/scam-records/']) {
      expect((await request(app).get(url).set('Accept', browser).expect(302)).headers.location).toBe('/scam-records/');
    }
  });
  test('跟著裝置語言；記住的網站語言優先，沒有的語言用英文', () => {
    const script = SITE_PAGE.match(/<script>([\s\S]*?)<\/script>/)[1];
    const show = (languages, saved = null) => {
      const el = { h1: { textContent: '找不到這一頁' }, p: {}, a: { textContent: '回到首頁', setAttribute(k, v) { this[k] = v; } } };
      const document = { documentElement: {}, querySelector: q => el[q] };
      vm.runInNewContext(script, { document, location: { search: '' }, URLSearchParams, navigator: { languages },
        localStorage: { getItem: key => (key === 'eclaw-language' ? saved : null) } });
      return [el.h1.textContent, el.a.textContent, el.a.href];
    };
    expect(show(['zh-TW'])).toEqual(['找不到這一頁', '回到首頁', undefined]);
    expect(show(['en-US'])).toEqual(['Page not found', 'Back to homepage', undefined]);
    expect(show(['ja-JP'])).toEqual(['このページは見つかりません', 'ホームページに戻る', undefined]);
    expect(show(['en-US'], 'zh-CN')).toEqual(['找不到这一页', '回到首页', undefined]);
    expect(show(['nl-NL'])[0]).toBe('Page not found');
  });
  test('正式的程式：排在所有路由之後，也不再自己寫 Cannot GET', () => {
    const index = fs.readFileSync(path.join(backend, 'index.js'), 'utf8');
    const at = index.indexOf('\napp.use(siteNotFound);');
    expect(at).toBeGreaterThan(0);
    expect(index.slice(at + 25)).not.toMatch(/\bapp\.(?:use|get|post|put|patch|delete|all)\(/);
    expect(index).not.toContain('Cannot GET');
    expect(index.indexOf("app.get('/AiHankApps/scam-records', redirectScamRecords);")).toBeLessThan(index.indexOf("app.use('/AiHankApps', aihankappsNotFound);"));
  });
});

describe('介紹頁', () => {
  test('浪浪地圖：拍攝提醒在淺底是深色字，深綠區塊維持淺字；例子和畫面是台灣的', () => {
    const css = read('intro-recovery.css');
    const page = read('guides/stray-map/index.html');
    expect(css).toMatch(/\.recovery-copy \.recovery-warning p\{color:#4b3a22\}/);
    expect(css).toMatch(/\.recovery-warning p\{margin:0;color:#e4ece7;/);
    expect(page.match(/class="recovery-warning"/g)).toHaveLength(2);
    expect(page).toContain('intro-recovery.css?v=lang-20261226');
    expect(visible(page)).not.toContain('管理員那邊');
    expect(page).toContain('./screens/animal-20261225.jpg');   // 臺北市大安區的狗
    expect(page).not.toMatch(/legacy\/screens\/(?:detail|lost-dog)\.png/);
    expect(page).not.toMatch(/promo\/straymap\/(08|09|1\d)\.jpg/);
  });
  test('這樣出門：一開頭就講公車和 YouBike 只有台北市、新北市', () => {
    const page = read('guides/chumen/index.html');
    expect(visible(page.slice(page.indexOf('id="overview"'), page.indexOf('</header>')))).toContain('公車和 YouBike 目前只有台北市、新北市');
  });
  test('雙城烽火：沒有搬家和小卡的內部說法', () => {
    expect(visible(read('guides/typeforge/index.html'))).not.toMatch(/移植|作品集小卡|舊版|收錄於本頁/);
  });
  test('小字都是中文', () => {
    expect(read('intro-toolbar-v2.js')).toContain('<small>APP 介紹</small>');
    for (const name of ['anthill', 'chumen', 'doomsday', 'dreambuddy', 'eclawbot', 'paper-flick-soldiers', 'piggy-growth', 'property', 'stray-map', 'summit-battle', 'timehut', 'weesh']) {
      expect(visible(read(`guides/${name}/index.html`))).not.toMatch(/INTRODUCTION/i);
    }
  });
  test('湊十實驗室：「點一下」畫面上只寫一次，語音照念', () => {
    const page = read('ten-lab/index.html'), js = read('ten-lab/ten-lab.js');
    expect(visible(page)).not.toMatch(/點圓點|不用拖/);
    expect(js).toContain('拖 ${need} 個上去，或點一下');
    expect(js).toMatch(/if\(idx===0\)say\('drag'\);/);
  });
});
