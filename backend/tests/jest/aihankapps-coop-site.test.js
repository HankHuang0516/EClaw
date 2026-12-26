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
    const has = (page, id) => expect([id, page.includes(`id="${id}"`)]).toEqual([id, true]);
    for (const m of home.matchAll(/href="#([a-z]+)"/g)) has(home, m[1]);
    for (const m of rules.matchAll(/href="\.\.\/#([a-z]+)"/g)) has(home, m[1]);
    for (const m of rules.matchAll(/href="#([a-z]+)"/g)) has(rules, m[1]);
    for (const m of home.matchAll(/href="\.\/rules\/#([a-z]+)"/g)) has(rules, m[1]);
    expect(rules).toContain('id="privacy"');
  });
  // 看板 #954（12/24 走一遍加入流程）：兩頁都要找得到人、寫明臉書會分享電子郵件
  test('兩頁都有私訊粉專的連結，新分頁打開', () => {
    const link = '<a href="https://www.facebook.com/twopiggyhavefun/" target="_blank" rel="noopener">';
    for (const html of [home, rules]) {
      expect(html.split(link).length - 1).toBeGreaterThanOrEqual(3);
      expect(html.slice(html.indexOf('class="foot"'))).toContain(link + '私訊主辦粉專</a>');
    }
  });
  // 12/25 需求方：「受邀的永久免費」→ 創始期不用訂閱，就沒有「訂閱時臉書分享電子郵件、核對訂閱」這件事
  test('創始期不用訂閱：兩頁不再寫訂閱時分享電子郵件、核對訂閱', () => {
    const part = (html, from, to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)));
    for (const html of [home, rules]) {
      expect(html).not.toMatch(/主要電子郵件|核對訂閱|訂閱兩隻小豬|去訂閱/);
      expect(html).toContain('前 50 位加入的都是創始成員，永久免費');
      expect(html).not.toContain('訂閱');
    }
    expect(part(home, '資料公開得很少', '</li>')).toContain('不收你的臉書密碼。總榜只放名稱和點數，不放任何平台的連結。</p>');
    expect(part(rules, 'id="privacy"', '</section>')).toContain('我們不收卡號、收據這類付款資料。');
  });
  test('兩頁讀同一版規章設定檔，頁面版本和設定檔一致（舊快取不會蓋回舊版本號）', () => {
    const v = html => /rules-config\.js\?v=(\w+)/.exec(html)[1];
    expect(v(home)).toBe(v(rules));
    const version = /version: '(v\d+)'/.exec(read('rules/rules-config.js'))[1];
    expect(rules).toContain(`<span data-rule="version">${version}</span>`);
    expect(Number(version.slice(1))).toBeGreaterThanOrEqual(15);
  });
});
