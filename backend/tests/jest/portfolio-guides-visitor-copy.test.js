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
