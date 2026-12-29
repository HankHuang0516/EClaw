/* global document, window, fetch, MutationObserver, setInterval */
// 看板卡 1344：Mac 工作排隊。只讀工作總站推來的快照（/ops/mac-queue）。
// 總覽小卡「Mac 正在做什麼」三組各一行，點進 #mac 看正在做／排隊／最近做完；不加分頁列。
// 超過 10 分鐘沒新資料寫「幾點之後沒有更新」，不顯示閒著；沒預計完成寫「還估不出來」。
(function () {
  'use strict';
  const h = (tag, cls, ...kids) => { const el = document.createElement(tag); if (cls) el.className = cls; el.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== '')); return el; };
  let data = null, failed = false, lastJson = '', macScroll = 0;
  const clock = t => { const m = String(t || '').match(/T(\d{2}:\d{2})/) || String(t || '').match(/(\d{1,2}:\d{2})/); return m ? m[1] : ''; };
  // 預計完成不是今天要寫日期，不然「11:44」看起來像今天已經過了
  const eta = (t, now) => {
    const m = String(t || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/);
    if (!m) return clock(t);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now || Date.now());
    const [y, mo, d] = today.split('-').map(Number);
    const diff = Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(y, mo - 1, d)) / 86400000);
    if (diff === 0) return m[4];
    if (diff === 1) return '明天 ' + m[4];
    return (+m[2]) + '/' + (+m[3]) + ' ' + m[4];
  };
  const stampMs = d => { const t = d && (d.ingestedAt || Date.parse(d['時間'] || '')); return Number.isFinite(t) ? t : null; };
  const stale = (d, now) => { const t = stampMs(d); return t === null || (now || Date.now()) - t > 10 * 60 * 1000; };
  function line(g, isStale) {
    if (isStale) return g['名稱'] + '：沒有新資料';
    const doing = g['正在做'] || [], queue = g['排隊'] || [];
    if (g['狀態'] === '停了') return g['名稱'] + '：停了';
    if (g['狀態'] === '讀不到') return g['名稱'] + '：讀不到';
    if (!doing.length) return g['名稱'] + '：' + (queue.length ? '排隊中，後面排 ' + queue.length + ' 件' : '閒著');
    const first = doing[0];
    const prog = first['共'] ? '（' + (first['做到'] || 0) + '／' + first['共'] + (first['單位'] ? ' ' + first['單位'] : '') + '）' : '';
    return g['名稱'] + '：正在做「' + first['名稱'] + '」' + prog + '，後面還排 ' + queue.length + ' 件' + (first['預計完成'] ? '，預計完成 ' + eta(first['預計完成']) : '');
  }
  function cardLink(n) { const a = h('a', 'mac-card-link', '看板卡 ' + n); a.href = '#tasks-' + n; return a; }
  function itemRow(r, kind) {
    const meta = [];
    if (kind === 'doing') {
      if (r['共']) meta.push((r['做到'] || 0) + '／' + r['共'] + (r['單位'] ? ' ' + r['單位'] : ''));
      meta.push('預計完成：' + (r['預計完成'] ? eta(r['預計完成']) || r['預計完成'] : '還估不出來'));
      if (r['說明']) meta.push(r['說明']);
    } else if (kind === 'queue') {
      if (r['數量']) meta.push(typeof r['數量'] === 'number' ? r['數量'] + ' 件' : r['數量']);
      if (r['為什麼在等']) meta.push('為什麼在等：' + r['為什麼在等']);
    } else { if (r['時間']) meta.push(clock(r['時間'])); if (r['結果']) meta.push(r['結果']); }
    if (r['誰']) meta.push(r['誰']);
    const row = h('div', 'mac-row', h('b', '', (kind === 'queue' && r['順位'] ? r['順位'] + '. ' : '') + r['名稱']),
      r['卡號'] ? cardLink(r['卡號']) : null, h('div', 'mac-meta', meta.join('｜')));
    return row;
  }
  function paintCard(host) {
    host.replaceChildren();
    const isStale = data && stale(data);
    host.append(h('h2', 'mac-title', 'Mac 正在做什麼'));
    if (!data) { host.append(h('p', 'mac-note', failed ? '讀不到，會自動再讀' : '還沒有資料（工作總站推送後這裡會顯示）')); return; }
    if (isStale) host.append(h('p', 'mac-stale', (clock(data['時間']) || '剛才') + ' 之後沒有更新'));
    else if (data['電腦']) host.append(h('p', 'mac-note', '電腦：' + data['電腦']['忙不忙']));
    for (const g of data['組'] || []) host.append(h('p', 'mac-line', line(g, isStale)));
    const go = h('a', 'mac-go', '看全部排隊 ›'); go.href = '#mac'; host.append(go);
  }
  function paintPage(host) {
    host.replaceChildren();
    const back = h('a', 'mac-go', '‹ 回總覽'); back.href = '#overview';
    host.append(back, h('h2', 'mac-title', 'Mac 工作排隊'));
    if (!data) { host.append(h('p', 'mac-note', failed ? '讀不到，會自動再讀' : '還沒有資料')); return; }
    const isStale = stale(data);
    if (isStale) host.append(h('p', 'mac-stale', (clock(data['時間']) || '剛才') + ' 之後沒有更新，下面是最後一份資料'));
    else if (data['電腦']) host.append(h('p', 'mac-note', '電腦：' + data['電腦']['忙不忙'] +
      (data['電腦']['記憶體可用'] ? '｜記憶體可用 ' + data['電腦']['記憶體可用'] : '') +
      (data['電腦']['硬碟可用'] ? '｜硬碟可用 ' + data['電腦']['硬碟可用'] : '')));
    for (const g of data['組'] || []) {
      const sec = h('section', 'mac-group', h('h3', '', g['名稱'] + '（' + (isStale ? '沒有新資料' : g['狀態']) + '）'));
      sec.append(h('h4', '', '正在做 ' + (g['正在做'] || []).length + ' 件'), ...(g['正在做'] || []).map(r => itemRow(r, 'doing')));
      sec.append(h('h4', '', '排隊 ' + (g['排隊'] || []).length + ' 件'), ...(g['排隊'] || []).map(r => itemRow(r, 'queue')));
      sec.append(h('h4', '', '最近做完'), ...(g['最近'] || []).map(r => itemRow(r, 'recent')));
      host.append(sec);
    }
  }
  async function load(paint) {
    try {
      const res = await fetch('/api/aihankapps/hub/ops/mac-queue', { credentials: 'same-origin', cache: 'no-store' });
      const body = await res.json();
      if (!res.ok || body.success !== true) throw new Error('mac');
      data = body.mac; failed = false;
    } catch (e) { failed = true; }
    paint();
  }
  function mount() {
    const view = document.getElementById('view'); if (!view) return;
    const card = h('section', 'mac-card'), page = h('section', 'mac-page');
    page.hidden = true; const host = view.parentNode || view.parentElement; if (host && host.insertBefore) host.insertBefore(page, view); else if (host) host.prepend(page); else view.append(page);
    const paint = () => {
      const json = JSON.stringify(data) + '|' + failed + '|' + stale(data);
      if (json === lastJson && (card.childNodes || card.children).length) return;
      lastJson = json; paintCard(card); paintPage(page);
    };
    const place = () => {
      const hash = window.location.hash || '#overview';
      if (hash === '#mac') {
        if (card.parentNode || card.parentElement) card.remove();
        view.hidden = true; page.hidden = false; load(paint);
        if (macScroll && window.scrollTo) window.scrollTo(0, macScroll);
      } else {
        if (!page.hidden) macScroll = window.scrollY || 0;
        page.hidden = true; view.hidden = false;
        if (hash === '#overview' || hash === '' || hash === '#') { if ((card.parentNode || card.parentElement) !== view) view.prepend(card); load(paint); }
        else if (card.parentNode || card.parentElement) card.remove();
      }
    };
    new MutationObserver(() => { const hash = window.location.hash || '#overview'; if ((hash === '#overview' || hash === '' || hash === '#') && (card.parentNode || card.parentElement) !== view) view.prepend(card); }).observe(view, { childList: true });
    window.addEventListener('hashchange', place);
    if (document.addEventListener) document.addEventListener('visibilitychange', () => { if (!document.hidden) load(paint); });
    (window.setInterval || setInterval)(() => { if (!document.hidden) load(paint); }, 60 * 1000);
    place();
  }
  window.HubMac = { line, stale, eta, paintCard, paintPage, set: v => { data = v; lastJson = ''; } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
