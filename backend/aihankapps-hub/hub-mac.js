/* global document, window, fetch, MutationObserver, setInterval, setTimeout */
// 看板卡 1344：Mac 工作排隊。只讀工作總站推來的快照（/ops/mac-queue）。
// 總覽小卡「Mac 正在做什麼」三組各一行，點進 #mac 看正在做／排隊／最近做完；不加分頁列。
// 超過 10 分鐘沒新資料寫「幾點之後沒有更新」，不顯示閒著；沒預計完成寫「還估不出來」。
(function () {
  'use strict';
  const h = (tag, cls, ...kids) => { const el = document.createElement(tag); if (cls) el.className = cls; el.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== '')); return el; };
  let data = null, githubRec = null, failed = false, lastJson = '', macScroll = 0, overviewScroll = 0, prevHash = '', pendingScroll = null, clickScrollAt = 0;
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
  // 看板卡 1479：錄音分來源。GitHub 讀不到寫讀取失敗、不假裝 0；沒有正在錄的明寫無。
  function githubLine() {
    if (!githubRec) return 'GitHub：讀取失敗';
    if (githubRec.status !== 'ok') return 'GitHub：讀取失敗';
    const items = githubRec.items || [];
    return items.length ? 'GitHub：正在做 ' + items.length + ' 件' : 'GitHub：無正在錄的';
  }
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
    for (const g of data['組'] || []) { host.append(h('p', 'mac-line', line(g, isStale))); if (g['名稱'] === '錄音') host.append(h('p', 'mac-line', '錄音（' + githubLine() + '）')); }
    const go = h('a', 'mac-go', '看全部排隊 ›'); go.href = '#mac'; host.append(go);
  }
  function paintPage(host) {
    host.replaceChildren();
    const back = h('a', 'mac-go', '‹ 工作／Mac 排隊'); back.href = '#work';
    host.append(back, h('h2', 'mac-title', 'Mac 工作排隊'));
    if (!data) { host.append(h('p', 'mac-note', failed ? '讀不到，會自動再讀' : '還沒有資料')); return; }
    const isStale = stale(data);
    if (isStale) host.append(h('p', 'mac-stale', (clock(data['時間']) || '剛才') + ' 之後沒有更新，下面是最後一份資料'));
    else if (data['電腦']) host.append(h('p', 'mac-note', '電腦：' + data['電腦']['忙不忙'] +
      (data['電腦']['記憶體可用'] ? '｜記憶體可用 ' + data['電腦']['記憶體可用'] : '') +
      (data['電腦']['硬碟可用'] ? '｜硬碟可用 ' + data['電腦']['硬碟可用'] : '')));
    for (const g of data['組'] || []) {
      const sec = h('section', 'mac-group', h('h3', '', g['名稱'] + '（' + (isStale ? '沒有新資料' : g['狀態']) + '）'));
      sec.append(h('h4', '', '正在做（Mac） ' + (g['正在做'] || []).length + ' 件'), ...(g['正在做'] || []).map(r => itemRow(r, 'doing')));
      if (g['名稱'] === '錄音') {
        const items = (githubRec && githubRec.status === 'ok' && githubRec.items) || [];
        sec.append(h('h4', '', '正在做（' + githubLine() + '）'));
        if (githubRec && githubRec.status === 'ok' && !items.length) sec.append(h('p', 'mac-note', 'GitHub 目前無正在錄的（0 件）'));
        for (const r of items) {
          const meta = [r.state || '正在做'];
          if (r.repo) meta.push(r.repo);
          if (r.startedAt) meta.push('開始 ' + (clock(r.startedAt) || r.startedAt));
          meta.push(r.totalLines ? '清單共 ' + r.totalLines + ' 句' : '清單共幾句：讀不到');
          meta.push('錄到第幾句：' + (r.progress || '讀不到'));
          const row = h('div', 'mac-row', h('b', '', r.name || '錄音工作'), h('div', 'mac-meta', meta.join('｜')));
          sec.append(row);
        }
      }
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
      data = body.mac; githubRec = body.githubRecording || null; failed = false;
    } catch (e) { failed = true; }
    paint();
  }
  function mount() {
    const view = document.getElementById('view'); if (!view) return;
    const filters = document.getElementById('filters');
    const card = h('section', 'mac-card'), page = h('section', 'mac-page');
    page.hidden = true; card.hidden = true;
    // 小卡與 #mac 頁都放在 #view 外面只藏不拆：總覽重畫不會清掉，返回時高度已在、不跑位。
    const host = view.parentNode || view.parentElement;
    if (host && host.insertBefore) { host.insertBefore(page, view); host.insertBefore(card, view); }
    else if (host) { host.prepend(page); host.prepend(card); } else view.append(page, card);
    const paint = () => {
      const json = JSON.stringify(data) + '|' + JSON.stringify(githubRec) + '|' + failed + '|' + stale(data);
      if (json === lastJson && (card.childNodes || card.children).length) return;
      lastJson = json; paintCard(card); paintPage(page);
    };
    const goScroll = y => { if (window.scrollTo) window.scrollTo(0, y); };
    // 主程式在 hashchange 後還會重畫並還原它記的位置，篩選列藏/露也會被
    // 瀏覽器捲動錨定推走一列高（實測差 52）；一秒內多次拉回目標值，
    // 使用者自己捲（wheel/touch/鍵盤）就取消，不跟使用者搶。
    const settleScroll = y => {
      pendingScroll = y;
      const fix = () => { if (pendingScroll === y && (window.scrollY || 0) !== y) goScroll(y); };
      const raf = window.requestAnimationFrame || (fn => fn());
      raf(fix);
      for (const ms of [50, 150, 300, 600, 1000]) (window.setTimeout || setTimeout)(fix, ms);
    };
    for (const ev of ['wheel', 'touchstart', 'keydown']) window.addEventListener(ev, () => { pendingScroll = null; }, { passive: true });
    // 點連結當下先記位置：hashchange 觸發前瀏覽器已先捲到新頁最上面，
    // 那時才讀 scrollY 會記到 0／被錨定推走的值，返回就差一列高。
    window.addEventListener('click', e => {
      let el = e && e.target;
      while (el && !(el.href && /#(mac|overview)$/.test(el.href))) el = el.parentElement;
      if (!el) return;
      clickScrollAt = Date.now();
      if (/#mac$/.test(el.href)) { overviewScroll = window.scrollY || 0; macScroll = 0; }
      else if ((window.location.hash || '') === '#mac') macScroll = window.scrollY || 0;
    }, true);
    const place = () => {
      const hash = window.location.hash || '#overview';
      const from = prevHash; prevHash = hash;
      if (hash === '#mac') {
        // 點擊時已記過就不要被瀏覽器先捲到頂的 0 蓋掉
        if ((from === '#overview' || from === '' || from === '#') && window.scrollY && Date.now() - clickScrollAt > 2000) { overviewScroll = window.scrollY; macScroll = 0; }
        card.hidden = true; view.hidden = true; page.hidden = false;
        if (filters) filters.hidden = true; // 「過去 30 天」那列跟這頁無關
        load(paint);
        // 從總覽進來從最上面開始；從看板卡返回才回原位
        if (/^#tasks-/.test(from)) settleScroll(macScroll); else { goScroll(0); settleScroll(0); }
      } else {
        if (from === '#mac' && window.scrollY) macScroll = window.scrollY;
        page.hidden = true; view.hidden = false;
        if (filters) filters.hidden = filters.innerHTML === ''; // 主程式把內容清空的頁（看板、動態…）不打開，不然多一條 52 高的空白
        // 看板卡 1359：新總覽是「現在需要處理什麼」，Mac 正在做什麼改走工作｜排程與執行 → #mac，卡片不再出現在總覽
        card.hidden = true;
        // 瀏覽器返回與「回總覽」都回進 #mac 前的位置，差 0
        if ((hash === '#overview' || hash === '' || hash === '#') && from === '#mac') { goScroll(overviewScroll); settleScroll(overviewScroll); }
      }
    };
    // 主程式以為 #mac 是總覽、重畫時會把篩選列打開；這頁就再藏回去
    if (filters) new MutationObserver(() => {
      if ((window.location.hash || '') === '#mac' && !filters.hidden) filters.hidden = true;
    }).observe(filters, { attributes: true, childList: true });
    window.addEventListener('hashchange', place, true);
    if (document.addEventListener) document.addEventListener('visibilitychange', () => { if (!document.hidden) load(paint); });
    (window.setInterval || setInterval)(() => { if (!document.hidden) load(paint); }, 60 * 1000);
    prevHash = window.location.hash || '#overview';
    place();
  }
  window.HubMac = { line, stale, eta, paintCard, paintPage, set: (v, g) => { data = v; if (g !== undefined) githubRec = g; lastJson = ''; }, githubLine };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
