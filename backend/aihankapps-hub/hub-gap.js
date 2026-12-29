/* global document, window, fetch, MutationObserver */
// 看板 #1338：每日回歸報告。只讀工作總站推來的 gap-scan 快照（/ops/gap-scan），不另外寫一套檢查。
// 最上面一句：今天幾項、過幾項、沒過幾項、沒跑幾項。沒過/沒跑/讀不到排最前面（沒跑算紅），
// 每項看得到差在哪、誰在修、修到哪；過的收合。總數與過幾項看「類別」數字，不拿 rows 筆數當總數。
(function () {
  'use strict';
  const h = (tag, cls, ...kids) => { const el = document.createElement(tag); if (cls) el.className = cls; el.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== '')); return el; };
  let data = null, failed = false, loaded = false;

  function summary(scan) {
    if (!scan) return null;
    if (scan.summary) return scan.summary;
    const sum = k => (scan['類別'] || []).reduce((n, c) => n + (c[k] || 0), 0);
    const total = sum('查了');
    const passed = Math.max(0, total - sum('缺') - sum('讀不到') - sum('在等') - sum('已派工'));
    const rows = scan.rows || [];
    return { total, passed,
      failed: rows.filter(r => r['狀態'] === '沒過' || r['狀態'] === '讀不到').length,
      notRun: rows.filter(r => r['狀態'] === '沒跑').length };
  }
  const order = { '沒跑': 0, '讀不到': 1, '沒過': 2, '過': 3 };
  function split(scan) {
    const rows = (scan && scan.rows) || [];
    const red = rows.filter(r => r['狀態'] !== '過').sort((a, b) => order[a['狀態']] - order[b['狀態']]);
    const green = rows.filter(r => r['狀態'] === '過');
    return { red, green };
  }
  function rowEl(r) {
    const meta = [];
    if (r['差']) meta.push('差在哪：' + r['差']);
    else if (r['應該是'] || r['實際是']) meta.push('應該是 ' + (r['應該是'] || '—') + '，實際是 ' + (r['實際是'] || '—'));
    meta.push('誰在修：' + (r['負責人'] || '缺負責人') + (r['卡號'] ? '（#' + r['卡號'] + '）' : ''));
    if (r['時間']) meta.push('最近跑：' + r['時間']);
    if (r['證據']) meta.push('證據：' + r['證據']);
    return h('div', 'gap-row is-' + r['狀態'],
      h('span', 'gap-tag', r['狀態']), h('b', '', r['名稱'] || r.id), h('small', '', r['類別'] || ''),
      h('div', 'gap-meta', meta.join('｜')));
  }
  function paint(host) {
    host.replaceChildren();
    const s = summary(data);
    if (!s) {
      host.append(h('h2', 'gap-title', '每日回歸報告'),
        h('p', 'gap-empty', failed ? '報告讀不到，會自動再讀' : '還沒有每日回歸資料（工作總站推送後這裡會顯示）'));
      return;
    }
    const { red, green } = split(data);
    host.append(
      h('h2', 'gap-title', '每日回歸報告'),
      h('p', 'gap-headline', '今天 ' + s.total + ' 項、過 ' + s.passed + ' 項、沒過 ' + s.failed + ' 項、沒跑 ' + s.notRun + ' 項'),
      h('p', 'gap-note', (data['時間'] ? data['時間'] + ' 的快照｜' : '') + '沒過和沒跑排最前面，沒跑一律算紅'));
    if (red.length) host.append(h('div', 'gap-red', red.map(rowEl)));
    else host.append(h('p', 'gap-ok', '今天沒有沒過或沒跑的項目'));
    if (green.length) {
      const box = h('details', 'gap-green', h('summary', '', '過的 ' + green.length + ' 項（平台×動作，收合）'));
      box.append(...green.map(rowEl));
      host.append(box);
    }
  }
  async function load(host) {
    try {
      const res = await fetch('/api/aihankapps/hub/ops/gap-scan', { credentials: 'same-origin', cache: 'no-store' });
      const body = await res.json();
      if (!res.ok || body.success !== true) throw new Error('gap');
      data = body.gap; failed = false;
    } catch (e) { failed = true; }
    loaded = true; paint(host);
  }
  function mount() {
    const view = document.getElementById('view');
    if (!view) return;
    const host = h('section', 'gap-report');
    const place = () => {
      const hash = window.location.hash || '#overview';
      if (hash !== '#overview' && hash !== '' && hash !== '#') { host.remove(); return; }
      if (host.parentNode !== view) view.prepend(host);
      if (!loaded) load(host); else paint(host);
    };
    new MutationObserver(place).observe(view, { childList: true });
    window.addEventListener('hashchange', place);
    place();
  }
  window.HubGap = { summary, split, paint, set: v => { data = v; loaded = true; } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
