/* global document, window, fetch, MutationObserver, setInterval */
// 看板 #1338：每日回歸報告。只讀工作總站推來的 gap-scan 快照（/ops/gap-scan），不另外寫一套檢查。
// 最上面一句：今天幾項、過幾項、沒過幾項、沒跑幾項、正在做幾項（五數相加＝總數）。
// 沒過/沒跑/讀不到排最前面（沒跑算紅），總覽只露最多 3 件紅的，其餘收「看全部 N 件」；過的在裡面再收一層。
// 每 5 分鐘重讀、回到分頁也讀；讀失敗保留上一份並寫明是幾點的資料。資料沒變不重畫；有變保留展開與捲動。
(function () {
  'use strict';
  const h = (tag, cls, ...kids) => { const el = document.createElement(tag); if (cls) el.className = cls; el.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== '')); return el; };
  let data = null, failed = false, lastJson = '', hostEl = null, inFlight = false, checks = null;

  function summary(scan) {
    if (!scan) return null;
    if (scan.summary && scan.summary.doing !== undefined) return scan.summary;
    const sum = k => (scan['類別'] || []).reduce((n, c) => n + (c[k] || 0), 0);
    const total = sum('查了'), unread = sum('讀不到');
    const seen = new Set(), rows = (scan.rows || []).filter(r => !r.id || (seen.has(r.id) ? false : seen.add(r.id)));
    const count = st => rows.filter(r => r['狀態'] === st).length;
    // 保守列紅（同後端 gapSummary）：分類讀不到/缺但 rows 沒列、資料過期，都不推算通過
    const doing = Math.max(sum('已派工') + sum('在等'), count('正在做'));
    const redTotal = Math.max(0, sum('缺') - sum('在等'));
    let notRun = count('沒跑');
    const failedN = Math.max(redTotal - notRun, count('沒過') + count('讀不到'), unread);
    let passed = Math.max(0, total - failedN - notRun - doing);
    const warnings = [];
    if (unread > count('讀不到')) warnings.push('分類有讀不到 ' + unread + ' 項，但清單只列 ' + count('讀不到') + ' 項，差的保守列紅');
    if (redTotal > count('沒過') + count('沒跑')) warnings.push('分類有缺 ' + sum('缺') + ' 項，但清單沒列出沒過或沒跑的明細，保守列紅');
    const day = String(scan['時間'] || '').slice(0, 10);
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const stale = !/^\d{4}-\d{2}-\d{2}$/.test(day) || day !== today;
    if (stale) { warnings.push(day ? '資料是 ' + day + ' 的，不是今天的，已過期' : '資料沒有時間，保守列紅'); notRun += passed; passed = 0; }
    return { total: Math.max(total, passed + failedN + notRun + doing), passed, failed: failedN, notRun, doing, red: failedN + notRun, stale, day, warnings };
  }
  const order = { '沒跑': 0, '讀不到': 1, '沒過': 2, '正在做': 3, '過': 4 }; // 正在做（黃）排沒過後
  function split(scan) {
    const seen = new Set(), rows = ((scan && scan.rows) || []).filter(r => !r.id || (seen.has(r.id) ? false : seen.add(r.id)));
    const red = rows.filter(r => r['狀態'] !== '過').sort((a, b) => order[a['狀態']] - order[b['狀態']]);
    const green = rows.filter(r => r['狀態'] === '過');
    return { red, green };
  }
  function rowEl(r) {
    const meta = [];
    if (r['差']) meta.push('差在哪：' + r['差']);
    else if (r['應該是'] || r['實際是']) meta.push('應該是 ' + (r['應該是'] || '—') + '，實際是 ' + (r['實際是'] || '—'));
    const owner = String(r['負責人'] || '').trim(), cardOnly = !owner || /^#?\d+$/.test(owner);
    const ev = String(r['證據'] || ''), m = ev.match(/^#(?:tasks-)?(\d+)$/);
    const sameCard = m && String(r['卡號'] || '') === m[1]; // 卡號和證據同一張，只留可點的那個
    meta.push(cardOnly ? (sameCard ? '負責人：缺' : (r['卡號'] || owner ? '看板卡 ' + String(r['卡號'] || owner).replace(/^#/, '') : '缺負責人'))
      : '誰在修：' + owner + (r['卡號'] && !sameCard ? '（看板卡 ' + r['卡號'] + '）' : ''));
    meta.push(r['時間'] ? clock(r['時間']) + ' 查的' : '查的時間：缺');
    const kids = [meta.join('｜')];
    if (m) { const a = h('a', 'gap-evidence', '看板卡 ' + m[1]); a.href = '#tasks-' + m[1]; a.setAttribute('href', a.href); kids.push('｜證據：', a); }
    else kids.push('｜證據：' + (ev || '缺'));
    return h('div', 'gap-row is-' + r['狀態'],
      h('span', 'gap-tag', r['狀態']), h('b', '', r['名稱'] || r.id), h('small', '', r['類別'] || ''),
      h('div', 'gap-meta', kids));
  }
  const clock = t => { const m = String(t || '').match(/T(\d{2}:\d{2})/); return m ? m[1] : String(t || ''); };

  // 看板卡 1347：三份 invariantCheck（影片／每日回歸／社團人數）彙總成一行，點開看差在哪。
  function findCheck(body) {
    const seen = new Set();
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 5 || seen.has(o)) return null;
      seen.add(o);
      if (o.invariantCheck && Array.isArray(o.invariantCheck.rows)) return o.invariantCheck;
      for (const v of Object.values(o)) { const hit = walk(v, depth + 1); if (hit) return hit; }
      return null;
    };
    return walk(body, 0);
  }
  function invariantSummary(sources) {
    let checked = 0, unchecked = 0, bad = 0, missing = 0;
    for (const src of sources || []) {
      if (!src.check) { missing++; continue; }
      checked += src.check.checked || 0;
      unchecked += src.check.unchecked || 0;
      bad += (src.check.rows || []).filter(r => r.id !== 'summary' && !r.unchecked && !r.ok).length;
    }
    return { checked, unchecked, bad, missing };
  }
  // invariantCheck.at 是世界時間（Z），畫面換台北時間；每日回歸原本的「時間」是台北字串，不走這裡。
  const taipeiClock = t => {
    const s = String(t || '');
    if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) return clock(s);
    const d = new Date(s);
    return isNaN(d) ? clock(s) : new Date(d.getTime() + 8 * 3600000).toISOString().slice(11, 16);
  };
  // 明細一句中文，不露英文程式欄位；有 why 用 why，中文 detail 可用，其餘原始 detail 不顯示。
  function invariantRowText(src, r) {
    const unit = src.label === '影片' ? '支' : (src.label === '社團人數' ? '人' : '項');
    const owner = r.owner ? '｜負責 ' + r.owner : '';
    if (r.unchecked || r.written === null || r.written === undefined || r.computed === null || r.computed === undefined) {
      return '沒核對：沒有第二份資料可比' + owner;
    }
    const why = String(r.why || '').trim();
    // 看板卡 1613：影片對帳看 open。open＝0 寫「對得上：原因」，open 大於 0 寫還差幾支、是哪幾支（why）。
    if (r.ok && r.open === 0) return '對得上：' + (why || '沒有沒解釋的支數') + owner;
    if (!r.ok && typeof r.open === 'number' && r.open > 0) {
      const d0 = String(r.name || '').match(/(\d{4})-(\d{2})-(\d{2})/);
      return (d0 ? Number(d0[2]) + '/' + Number(d0[3]) + ' ' + src.label + '：' : '')
        + '還差 ' + r.open + ' ' + unit + (why ? '（' + why + '）' : '') + owner;
    }
    if (r.ok) return '對：' + r.written + ' ' + unit;
    const detail = String(r.detail || '');
    const zh = detail.replace(/[A-Za-z]+=[-\d.]+/g, '').trim();
    const date = String(r.name || '').match(/(\d{4})-(\d{2})-(\d{2})/);
    const head = date ? Number(date[2]) + '/' + Number(date[3]) + ' ' + src.label + '：' : '';
    const writtenLabel = /附件/.test(r.name || '') ? '卡上寫' : (src.label === '影片' ? '總表寫' : '寫');
    const computedLabel = src.label === '影片' ? '紀錄' : '算出';
    const diff = Math.abs((r.diff === null || r.diff === undefined) ? r.written - r.computed : r.diff);
    return head + writtenLabel + ' ' + r.written + ' ' + unit + '，' + computedLabel + ' ' + r.computed + ' ' + unit
      + '，差 ' + diff + ' ' + unit + (why ? '（' + why + '）' : (/[\u4e00-\u9fff]/.test(zh) && !date ? '（' + zh + '）' : '')) + owner;
  }
  function invariantEl() {
    if (!checks || !checks.some(src => src.check)) return null;
    const t = invariantSummary(checks);
    const headline = '數字核對：查了 ' + t.checked + ' 項、差 ' + t.bad + ' 項'
      + (t.unchecked ? '、沒核對 ' + t.unchecked + ' 項' : '')
      + (t.missing ? '、讀不到 ' + t.missing + ' 份' : '');
    const box = h('details', 'gap-invariant', h('summary', '', h('span', 'gap-arrow', '▸'), headline));
    for (const src of checks) {
      box.append(h('div', 'gap-invariant-source', src.label + (src.check && src.check.at ? '（' + taipeiClock(src.check.at) + ' 查的）' : '')));
      if (!src.check) { box.append(h('p', 'gap-warn', src.label + '的數字核對還沒有資料或讀不到')); continue; }
      for (const r of (src.check.rows || []).filter(r => r.id !== 'summary')) {
        const state = r.unchecked ? '沒核對' : (r.ok ? '對' : '差');
        const tag = r.ok && r.open === 0 ? '對得上' : state;
        box.append(h('div', 'gap-invariant-row is-' + state,
          h('span', 'gap-tag', tag), h('b', '', r.name || r.id),
          h('div', 'gap-meta', invariantRowText(src, r))));
      }
    }
    return box;
  }
  function paint(host) {
    if (data) host.style.minHeight = ''; // 有內容就不用佔位高度，免得收合後留空
    const json = JSON.stringify(data) + '|' + failed + '|' + JSON.stringify(checks);
    if (json === lastJson && (host.children || host.childNodes || []).length) return; // 資料沒變不重畫
    const openState = {};
    host.querySelectorAll('details').forEach(d => { openState[d.className] = d.open; });
    const scrollY = window.scrollY || 0;
    lastJson = json;
    host.replaceChildren();
    const s = summary(data);
    if (!s) {
      host.append(h('h2', 'gap-title', '每日回歸報告'),
        h('p', 'gap-empty', failed ? '報告讀不到，會自動再讀' : '還沒有每日回歸資料（工作總站推送後這裡會顯示）'));
      const inv0 = invariantEl(); if (inv0) host.append(inv0);
    } else {
      const { red, green } = split(data);
      const stamp = data['時間'] ? String(data['時間']).slice(5, 10).replace('-', '/') + ' ' + clock(data['時間']) + ' 的資料' : '';
      host.append(
        h('h2', 'gap-title', '每日回歸報告'),
        h('p', 'gap-headline', (s.stale ? '資料已過期，共 ' : '今天 ') + s.total + ' 項、過 ' + s.passed + ' 項、沒過 ' + s.failed + ' 項、沒跑 ' + s.notRun + ' 項、正在做 ' + s.doing + ' 項'));
      if (failed || stamp) host.append(h('p', 'gap-note', (failed ? '剛才讀不到，先看上一份' + (stamp ? '（' + stamp + '）' : '') : stamp)));
      (s.warnings || []).forEach(w => host.append(h('p', 'gap-warn', w)));
      const inv = invariantEl(); if (inv) host.append(inv);
      const top = red.slice(0, 3), rest = red.slice(3);
      if (top.length) host.append(h('div', 'gap-red', top.map(rowEl)));
      else if (s.red > 0) host.append(h('p', 'gap-warn', '有 ' + s.red + ' 項沒過或沒跑，但清單沒有列出明細（資料不一致，已保守列紅）'));
      else host.append(h('p', 'gap-ok', '今天沒有沒過或沒跑的項目'));
      if (rest.length || green.length) {
        const all = h('details', 'gap-all', h('summary', '', h('span', 'gap-arrow', '▸'), '看全部 ' + (red.length + green.length) + ' 件'));
        if (rest.length) all.append(h('div', 'gap-red gap-rest', rest.map(rowEl)));
        if (green.length) {
          const box = h('details', 'gap-green', h('summary', '', h('span', 'gap-arrow', '▸'), '過的 ' + green.length + ' 項（平台×動作）'));
          box.append(...green.map(rowEl));
          all.append(box);
        }
        host.append(all);
      }
    }
    host.querySelectorAll('details').forEach(d => { if (openState[d.className]) d.open = true; });
    if (host.offsetHeight) { try { window.localStorage.setItem('hub-gap-height', String(host.offsetHeight)); } catch (e) { /* 存不到就算了 */ } }
    if (scrollY && window.scrollTo) window.scrollTo(0, scrollY);
  }
  async function load(host) {
    if (inFlight) return;
    inFlight = true;
    const get = async path => {
      const res = await fetch('/api/aihankapps/hub/ops/' + path, { credentials: 'same-origin', cache: 'no-store' });
      const body = await res.json();
      if (!res.ok || body.success !== true) throw new Error(path);
      return body;
    };
    try {
      const body = await get('gap-scan');
      data = body.gap; failed = false;
    } catch (e) { failed = true; } // 保留上一份 data
    // 三份數字核對一起讀；哪份讀不到就寫讀不到，不拿舊的冒充（上一份 checks 只在三份都失敗時保留）
    const [video, social] = await Promise.all([
      get('video-line').then(b => findCheck(b)).catch(() => null),
      get('social').then(b => findCheck(b)).catch(() => null),
    ]);
    const next = [
      { label: '影片', check: video },
      { label: '每日回歸', check: data && data.invariantCheck ? data.invariantCheck : null },
      { label: '社團人數', check: social },
    ];
    if (next.some(src => src.check) || !checks) checks = next;
    inFlight = false;
    paint(host);
  }
  function mount() {
    const view = document.getElementById('view');
    if (!view) return;
    const host = h('section', 'gap-report');
    hostEl = host;
    // 報告放在 #view 外面（總覽重畫不會把它清掉），離開總覽只藏起來；返回時在 hashchange
    // capture 階段先把位置佔好（上一份內容＋記住的高度），總覽還原捲動時高度已在，返回前後差 0。
    const parent = view.parentElement || view;
    if (parent !== view && parent.prepend) parent.prepend(host); else view.prepend(host);
    try { const saved = Number(window.localStorage && window.localStorage.getItem('hub-gap-height')); if (saved > 0) host.style.minHeight = saved + 'px'; } catch (e) { /* 讀不到就不佔 */ }
    let attached = false;
    // 藏/露報告會觸發瀏覽器 scroll anchoring：報告在畫面上方，藏起來時捲動被往下推
    // 一個報告高度（正式站實測 300→874），總覽記住的位置就錯了。切換前後把捲動拉回原值。
    const setHidden = v => {
      if (host.hidden === v) return;
      const y = window.scrollY || 0;
      host.hidden = v;
      if (window.scrollTo && (window.scrollY || 0) !== y) window.scrollTo(0, y);
    };
    const place = () => {
      // 看板卡 1359：每日回歸報告改走監控｜品質與異常 → #gap 子頁（由 hub-app.js 的 viewGap 畫進 #view），
      // 這裡的自動掛載不再顯示，避免報告同時出現在總覽上方。
      setHidden(true); attached = false;
    };
    new MutationObserver(place).observe(view, { childList: true });
    window.addEventListener('hashchange', place, true);
    if (document.addEventListener) document.addEventListener('visibilitychange', () => { if (!document.hidden && attached) load(host); });
    (window.setInterval || setInterval)(() => { if (attached && !document.hidden) load(host); }, 5 * 60 * 1000);
    place();
  }
  window.HubGap = { summary, split, paint, load, invariantSummary, findCheck, set: v => { data = v; lastJson = ''; }, setChecks: v => { checks = v; lastJson = ''; } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
