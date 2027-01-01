const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '../../public/AiHankApps');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const big = 'anthill/icon-360-game-h-35b35a117f85.webp';

describe('Anthill portfolio icon and card regression', () => {
  test('both catalog formats and the page name the same icon, marked as already carrying its H', () => {
    const json = JSON.parse(read('app-catalog.json'));
    const script = read('app-catalog.js');
    const js = JSON.parse(script.slice(script.indexOf('=') + 1).trim().replace(/;$/, ''));
    expect(js).toEqual(json);
    expect(json.apps.find(app => app.communityId === 'anthill')).toMatchObject({ category: '遊戲', icon: big, iconHasWatermark: true });
    const html = read('index.html');
    expect(html).toContain(`"icon": "${big}",\n    "iconHasWatermark": true,`);
    expect(html).toContain('img.src = app.icon;');
    expect(html).toContain('.app-icon--watermarked::after { content: none; }');
  });

  test('every page uses the 12/25 icon, and each file name is its own content', () => {
    // 舊檔名的圖還在：快取裡的舊頁面要用。
    const pages = ['guides/anthill/index.html', 'anthill/support.html', 'anthill/privacy.html'];
    const used = new Set([big]);
    for (const page of pages) {
      const names = [...read(page).matchAll(/icon-\d+-game-h-[0-9a-f]{12}\.(?:png|webp)/g)].map(match => 'anthill/' + match[0]);
      expect(names.length).toBeGreaterThan(1);
      names.forEach(name => used.add(name));
    }
    expect([...used].map(name => Number(/icon-(\d+)/.exec(name)[1])).sort((a, b) => a - b)).toEqual([32, 48, 64, 180, 360]);
    for (const name of used) {
      const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex');
      expect(name).toContain(hash.slice(0, 12));
    }
    expect(read('guides/anthill/index.html')).toContain(`<img class="brand-art" src="../../${big}"`);
  });

  test('card width, not a fixed right reservation, controls action placement', () => {
    const script = read('portfolio-analytics.js');
    expect(script).toContain('container-type:inline-size');
    expect(script).toContain('grid-template-columns:104px minmax(0,1fr)');
    expect(script).toContain('@container (min-width:540px)');
    expect(script).toContain('grid-column:1/-1');
    expect(script).not.toContain('padding-right:172px');
  });

  test('existing traffic behavior is retained outside the verified web-version action', () => {
    // 12/25: opening the web version is counted. Put these three places back, and the rest is what it was, byte for byte.
    // #1069: the traffic labels follow the page language; put those places back too.
    let script = read('portfolio-analytics.js').replace(/ {2}style\.textContent = `[\s\S]*?`;/, '');
    for (const [now, before] of [
      // 12/26：瀏覽次數那兩行先佔好位置，第一次回應以前不寫「暫不可用」。
      ["  let asked = false; // the first answer (or failure) is in\n", ""],
      ["      summary.querySelector('[data-note]').textContent = data\n", "      summary.querySelector('small').textContent = data\n"],
      ["        : t(asked ? '統計暫不可用，稍後重試' : '統計載入中');\n", "        : t('統計暫不可用，稍後重試');\n"],
      ["finally { fetching = false; asked = true; render(); }", "finally { fetching = false; render(); }"],
      ["<small><span data-size aria-hidden=\"true\"></span><span data-note></span></small>';\n      summary.querySelector('[data-size]').textContent = t('台灣時間 {date} · 瀏覽次數，非不重複人數'); // keeps the room for the longest note\n", "<small></small>';\n      summary.querySelector('[data-today-label]').textContent = t('今日瀏覽');\n      summary.querySelector('[data-total-label]').textContent = t('累計瀏覽');\n      summary.querySelector('small').textContent = t('統計載入中');\n"],
      ["          `<tr><th scope=\"row\" data-row-name=\"${name}\"></th><td data-metric=\"${key}\" data-period=\"today\">--</td><td data-metric=\"${key}\" data-period=\"total\">--</td></tr>`).join('') +\n        '</tbody></table><p data-panel-note></p>';\n      panel.querySelector('caption').textContent = t('點擊次數明細');\n      panel.querySelector('[data-th-entry]').textContent = t('入口');\n      panel.querySelector('[data-th-today]').textContent = t('今日');\n      panel.querySelector('[data-th-total]').textContent = t('累計');\n      panel.querySelectorAll('[data-row-name]').forEach((th) => { th.textContent = t(th.dataset.rowName); });\n      panel.querySelector('[data-panel-note]').textContent = t('包含介紹頁內的商店點擊。台灣時間每日 00:00 換日；不是下載量或不重複人數。');\n", "          `<tr><th scope=\"row\">${name}</th><td data-metric=\"${key}\" data-period=\"today\">--</td><td data-metric=\"${key}\" data-period=\"total\">--</td></tr>`).join('') +\n        '</tbody></table><p>包含介紹頁內的商店點擊。台灣時間每日 00:00 換日；不是下載量或不重複人數。</p>';\n"],
      ["      summary.innerHTML = '<span><span data-today-label></span> <strong data-today>--</strong></span><span><span data-total-label></span> <strong data-total>--</strong></span><small></small>';\n      summary.querySelector('[data-today-label]').textContent = t('今日瀏覽');\n      summary.querySelector('[data-total-label]').textContent = t('累計瀏覽');\n      summary.querySelector('small').textContent = t('統計載入中');\n", "      summary.innerHTML = '<span>今日瀏覽 <strong data-today>--</strong></span><span>累計瀏覽 <strong data-total>--</strong></span><small>統計載入中</small>';\n"],
      // #1569: 語言切換重建 summary 時保留 Discord 社群按鈕，整塊連同保留邏輯一起拿掉還原。
      ["  if (typeof document.addEventListener === 'function') {\n    document.addEventListener('coop-lang-change', () => {\n      document.querySelectorAll('.portfolio-traffic').forEach((box) => box.remove());\n      displays.clear();\n      const summary = document.getElementById('portfolio-traffic-summary');\n      const discordEntry = summary ? summary.querySelector('.portfolio-discord-entry') : null;\n      if (summary) summary.remove();\n      enhance();\n      if (discordEntry) {\n        const rebuilt = document.getElementById('portfolio-traffic-summary');\n        if (rebuilt) rebuilt.insertBefore(discordEntry, rebuilt.querySelector('small'));\n      }\n    });\n  }\n", ""],
      ["        entry.label.textContent = t('今日 {n} / 累計 {m}').replace('{n}', count(value?.today)).replace('{m}', count(value?.total));\n        entry.button.setAttribute('aria-label', t('點擊統計：{label}；展開四項明細').replace('{label}', entry.label.textContent));\n", "        entry.label.textContent = `今日 ${count(value?.today)} / 累計 ${count(value?.total)}`;\n        entry.button.setAttribute('aria-label', `點擊統計：${entry.label.textContent}；展開四項明細`);\n"],
      ["      panel.innerHTML = '<table><caption></caption><thead><tr><th data-th-entry></th><th data-th-today></th><th data-th-total></th></tr></thead><tbody>' +\n", "      panel.innerHTML = '<table><caption>點擊次數明細</caption><thead><tr><th>入口</th><th>今日</th><th>累計</th></tr></thead><tbody>' +\n"],
      ["      summary.querySelector('[data-today-label]').textContent = t('今日瀏覽');\n      summary.querySelector('[data-total-label]').textContent = t('累計瀏覽');\n", ""],
      ["        ? t('台灣時間 {date} · 瀏覽次數，非不重複人數').replace('{date}', data.day) + (production ? '' : ' · ' + t('本機預覽不計數'))\n        : t('統計暫不可用，稍後重試');\n", "        ? `台灣時間 ${data.day} · 瀏覽次數，非不重複人數${production ? '' : ' · 本機預覽不計數'}`\n        : '統計暫不可用，稍後重試';\n"],
      ["  const t = (s) => (window.CoopI18n ? window.CoopI18n.t(s) : s); // #1069 i18n\n", ""],
      [/ {4}\/\/ The web version is an action of its own;.*\n.*'official-site-link'.*\n {4}else if \(card/, "    if (card"],
      ["['web', '網頁版'], ", ''], ['展開四項明細', '展開三項明細'],
      // 12/26: numbers follow the page language instead of always zh-TW.
      ["new Intl.NumberFormat(window.CoopI18n?.locale || 'zh-TW').format(value)", 'format.format(value)'],
      ["  let catalog = window.AIHANK_APP_CATALOG", "  const format = new Intl.NumberFormat('zh-TW');\n  let catalog = window.AIHANK_APP_CATALOG"],
    ]) { expect(script.replace(now, before)).not.toBe(script); script = script.replace(now, before); }
    expect(crypto.createHash('sha256').update(script).digest('hex'))
      .toBe('54f415bce42aa24f59ebafb06ee640a983568c61ed2cc5a13309aef6fe40b3c7');
  });
});
