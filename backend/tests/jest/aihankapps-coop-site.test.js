'use strict';
// 12/24 共好圈入口改版（需求方：「入口網站看起來不像正規網頁 去改善它」）：兩頁同一套外觀、圖都在、分享預覽有圖
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, '../../public/AiHankApps/coop-leaderboard');
const read = f => fs.readFileSync(path.join(DIR, f), 'utf8');

describe('Muse 共好圈網站外觀', () => {
  const home = read('index.html');
  const rules = read('rules/index.html');
  test('首頁和規章共用外觀、導覽列和頁尾', () => {
    for (const html of [home, rules]) {
      expect(html).toContain('coop-site.css');
      expect(html).toContain('class="topbar"');
      expect(html).toContain('class="foot"');
      expect(html).toContain('非官方社群，與 Meta 和 Muse 官方無關。');
      expect(html).toMatch(/property="og:image" content="https:\/\/eclawbot\.com\/AiHankApps\/coop-leaderboard\/img\/share-\d+\.jpg"/);
    }
  });
  test('頁面用到的圖和檔案都存在', () => {
    for (const [html, base] of [[home, DIR], [rules, path.join(DIR, 'rules')]]) {
      const refs = [...html.matchAll(/(?:src|href)="(\.{1,2}\/[^"#?]+\.(?:webp|png|jpg|css|js))/g)].map(m => m[1]);
      expect(refs.length).toBeGreaterThan(5);
      for (const r of refs) expect([r, fs.existsSync(path.join(base, r))]).toEqual([r, true]);
    }
  });
  test('選單的每個站內連結都有對應段落', () => {
    for (const m of (home + rules).matchAll(/href="(?:\.\.\/)?#([a-z]+)"/g)) expect([m[1], home.includes(`id="${m[1]}"`)]).toEqual([m[1], true]);
    expect(rules).toContain('id="privacy"');
  });
});
