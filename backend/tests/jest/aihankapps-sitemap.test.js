'use strict';

// 12/26 巡檢：網站清單只有兩款兒童 App，Google 找不到作品集、浪浪地圖、共好圈、湊十和介紹頁；湊十、浪浪地圖加到主畫面沒有圖示。
const fs = require('fs');
const path = require('path');

const publicDir = path.resolve(__dirname, '../../public');
const root = path.join(publicDir, 'AiHankApps');
const SITE = 'https://eclawbot.com/AiHankApps/';
const entries = file => [...fs.readFileSync(file, 'utf8').matchAll(/<url>([\s\S]*?)<\/url>/g)].map(match => ({
  loc: match[1].match(/<loc>([^<]+)<\/loc>/)[1],
  lastmod: (match[1].match(/<lastmod>([^<]+)<\/lastmod>/) || [])[1]
}));

// 介紹頁資料夾底下每一個 index.html 都是介紹頁
function guidePages(dir = path.join(root, 'guides'), prefix = 'guides/') {
  return fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(entry => [
    ...(fs.existsSync(path.join(dir, entry.name, 'index.html')) ? [`${prefix}${entry.name}/`] : []),
    ...guidePages(path.join(dir, entry.name), `${prefix}${entry.name}/`)
  ]);
}

describe('給 Google 的網站清單', () => {
  const list = entries(path.join(publicDir, 'sitemap.xml'));
  const locs = list.map(entry => entry.loc);

  test('收了作品集首頁、浪浪地圖、共好圈、湊十、兩款兒童 App 和每一個介紹頁', () => {
    const pages = ['', 'stray-map/', 'coop-leaderboard/', 'coop-leaderboard/rules/', 'ten-lab/', 'chinesewords/', 'bpmf/',
      'tools/simulator-manager/', ...guidePages()];
    expect(pages.filter(page => !locs.includes(SITE + page))).toEqual([]);
  });

  test('網址不重複、頁面存在、沒有收設定成不要被搜尋的頁', () => {
    expect(new Set(locs).size).toBe(locs.length);
    for (const loc of locs.filter(item => item.startsWith(SITE))) {
      const html = fs.readFileSync(path.join(root, loc.slice(SITE.length), 'index.html'), 'utf8');
      expect([loc, /<meta[^>]+name="robots"[^>]+noindex/i.test(html)]).toEqual([loc, false]);
      const canonical = (html.match(/<link rel="canonical" href="([^"]+)"/) || [])[1];
      if (canonical) expect(canonical).toBe(loc);
    }
    expect(locs.some(loc => loc.includes('scam-records'))).toBe(false);
  });

  test('更新日期是真的日期，不是未來', () => {
    const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
    for (const { loc, lastmod } of list.filter(entry => entry.loc.startsWith(SITE))) {
      expect([loc, /^\d{4}-\d\d-\d\d$/.test(lastmod) && lastmod <= tomorrow]).toEqual([loc, true]);
    }
  });

  test('國小的網站清單裡每一課的頁都在', () => {
    const base = `${SITE}chinesewords/`;
    const lessons = entries(path.join(root, 'chinesewords/sitemap.xml')).map(entry => entry.loc).filter(loc => loc !== base);
    expect(lessons.length).toBeGreaterThan(200);
    expect(lessons.filter(loc => !fs.existsSync(path.join(root, 'chinesewords', loc.slice(base.length))))).toEqual([]);
  });
});

describe('加到手機主畫面', () => {
  test.each(['ten-lab', 'stray-map'])('%s 有圖示，打開是固定網址', app => {
    const html = fs.readFileSync(path.join(root, app, 'index.html'), 'utf8');
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head).toContain('<link rel="manifest" href="./manifest.json">');
    const touch = head.match(/<link rel="apple-touch-icon" href="([^"]+)">/)[1];
    expect(fs.existsSync(path.join(root, app, touch))).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(path.join(root, app, 'manifest.json'), 'utf8'));
    expect(manifest.name).toBeTruthy();
    expect(manifest.start_url).toBe(`/AiHankApps/${app}/`);
    expect(manifest.scope).toBe(`/AiHankApps/${app}/`);
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      // Chrome 的主畫面圖示只收 PNG、SVG、WebP，JPG 會被當成沒有圖示
      expect(icon.type).toBe('image/png');
      expect(fs.existsSync(path.join(root, app, icon.src))).toBe(true);
    }
  });
});
