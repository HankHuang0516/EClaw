/* global window */
/* Agent 動態（Hank 2026-12-13 選方向 A「指揮星系」）：總指揮在中心，Agent 在內環，平台與工具在外環。
   外環弧＝每週剩餘用量、紫色內弧＝復活進度（這週過了多少）、光條流速＝溝通頻率、衛星＝24 小時工作量；
   每個節點與連線都可以點，右側列出詳情、相關連線與最近動態。
   資料是 /api/aihankapps/hub/data 裡 agents 來源附帶的快照（Mac 有變動才送，幾分鐘內到；沒變動每小時送一次）：
   這一頁不另外讀任何 API，也不自己計時重讀，跟著中樞整頁每 5 分鐘重讀（Hank：「以最低成本走被動更新」「中樞都要走被動式智慧更新」）。
   畫面只認節點的 kind：新的 Agent、平台、工具只是資料多一筆；新的 kind 沒有專屬畫法時用通用圓點。 */
(function () {
  'use strict';

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => (v == null || !isFinite(v) ? '—' : new Intl.NumberFormat('zh-TW').format(v));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const HOUR = 3600000;
  const hhmm = t => (t ? new Date(t + 8 * HOUR).toISOString().slice(11, 16) : '—');
  const day = t => (t ? new Date(t + 8 * HOUR).toISOString().slice(5, 10).replace('-', '/') : '');
  const ago = t => {
    if (!t) return '—';
    const m = Math.round((Date.now() - t) / 60000);
    return m < 1 ? '剛剛' : m < 60 ? m + ' 分鐘前' : m < 1440 ? Math.round(m / 60) + ' 小時前' : Math.round(m / 1440) + ' 天前';
  };
  // 大數字：億、萬到小數一位（6900000000 → 「69 億」）；差一點到 1 億、四捨五入會變成「10000 萬」的，寫成「1 億」
  const big = v => {
    if (v == null || !isFinite(v)) return '—';
    if (v >= 1e8) return Math.round(v / 1e7) / 10 + ' 億';
    if (v >= 1e4) { const w = Math.round(v / 1e3) / 10; return w >= 1e4 ? '1 億' : w + ' 萬'; }
    return num(v);
  };

  // 狀態 → [文字, 色票]；色票對應 hub-agents.css 的 --ag-* 變數
  const STATUS = {
    working: ['工作中', 'ok'], idle: ['待命', 'dim'], waiting: ['等批准', 'warn'], stuck: ['卡住', 'bad'], offline: ['離線', 'bad'],
    standby: ['備用待命', 'rev'], resting: ['用量用完・充電中', 'rev'], ok: ['正常', 'ok'], warn: ['要留意', 'warn'], crit: ['異常', 'bad'], unknown: ['讀不到', 'dim']
  };
  const LINK = {
    dispatch: ['派工', 'ok'], assign: ['主力', 'gold'], standby: ['備用', 'rev'], verify: ['核對', 'ok'], approve: ['代按批准卡', 'dim'], report: ['回報', 'gold']
  };
  const EVENT = { listed: '上架', skipped: '跳過一輪', verified: '核對通過', failed: '核對沒過', approval: '等批准', reconnect: '分頁修復', undelivered: '可能沒送到', merged: '合併', handover: '交接', status: '狀態', note: '備註', dispatch: '派工', report: '回報' };
  const st = s => STATUS[s] || STATUS.unknown;
  // 額外符元（12/14 Hank「把額外剩餘用量資訊也標在中樞Agent 動態裡面」）：有才顯示（沒有額外符元的 Muse 不列這一項）。
  // left 是剩幾個符元，null＝有但讀不到剩多少；每週剩 3% 以下（交接線）還有額外符元時，就是接著用額外符元（同工作總站的判斷）。
  const extraOf = u => (!u || u.extraLeft === undefined ? null
    : { left: u.extraLeft, used: u.extraUsedPct == null ? null : u.extraUsedPct, noExpiry: u.extraNoExpiry === true, out: u.extraLeft === 0, on: u.leftPct <= 3 && u.extraLeft !== 0 });
  const extraShort = x => (x.out ? '額外用完' : '＋' + (x.left == null ? '額外' : big(x.left).replace(' ', '')));
  const extraLine = x => '額外符元 ' + (x.out ? '用完' : x.left == null ? '有（讀不到剩多少）' : big(x.left)) + (x.used ? '（已用 ' + x.used + '%）' : '');
  const usageTone = u => { const x = extraOf(u); return !u ? 'dim' : u.leftPct > 30 ? 'ok' : u.leftPct > 10 ? 'warn' : x && !x.out ? 'rev' : 'bad'; };

  // ---- 版面：從資料算位置（百分比座標，0–100） ----------------------------------------
  function layout(snap) {
    const pos = {}, nodes = snap.nodes;
    const core = nodes.filter(n => n.kind === 'commander');
    const inner = nodes.filter(n => n.kind === 'agent');
    const outer = nodes.filter(n => n.kind !== 'commander' && n.kind !== 'agent');
    core.forEach((n, i) => { pos[n.id] = { x: 50 + (i ? (i % 2 ? 9 : -9) : 0), y: 50, a: 0, ring: 0 }; });
    const R1 = inner.length > 8 ? 30 : 26, R2 = 43;
    inner.forEach((n, i) => { const a = -90 + (360 / Math.max(1, inner.length)) * i; pos[n.id] = at(a, R1, 1); });
    // 外環：每個平台排在它主力 Agent 的方向附近，其餘（工具、沒主力的平台）補進空隙
    const owner = {};
    snap.links.forEach(l => { if (l.kind === 'assign' && pos[l.from] && owner[l.to] == null) owner[l.to] = pos[l.from].a; });
    const placed = [], free = [];
    outer.forEach(n => (owner[n.id] != null ? placed : free).push(n));
    const slots = Math.max(outer.length, 8), step = 360 / slots, taken = new Set();
    const near = a => { let best = 0, d = 1e9; for (let s = 0; s < slots; s++) { if (taken.has(s)) continue; const sa = -90 + step * s, dd = Math.abs(((a - sa + 540) % 360) - 180); if (dd < d) { d = dd; best = s; } } taken.add(best); return -90 + step * best; };
    placed.forEach(n => { pos[n.id] = at(near(owner[n.id]), R2, 2); });
    free.forEach(n => { pos[n.id] = at(near(90 + 30 * free.indexOf(n)), R2, 2); });
    return pos;
  }
  function at(a, r, ring) { const rad = a * Math.PI / 180; return { x: 50 + r * Math.cos(rad), y: 50 + r * Math.sin(rad), a, ring }; }

  // ---- 節點畫法（照 kind 註冊；沒註冊的用 generic） ----------------------------------------
  function ring(n) {
    const u = n.usage, rv = n.revive, C1 = 2 * Math.PI * 54, C2 = 2 * Math.PI * 45;
    const uPct = u ? clamp(u.leftPct, 0, 100) : 0, rPct = rv ? clamp(rv.pct, 0, 100) : 0;
    const line = 3, la = (-90 + 360 * line / 100) * Math.PI / 180;
    return '<svg viewBox="0 0 120 120" class="ag-ring" aria-hidden="true">' +
      '<circle cx="60" cy="60" r="54" class="ag-track"/>' +
      (u ? '<circle cx="60" cy="60" r="54" class="ag-arc t-' + usageTone(u) + '" stroke-dasharray="' + (C1 * uPct / 100).toFixed(1) + ' ' + C1.toFixed(1) + '" transform="rotate(-90 60 60)"/>' +
        '<circle cx="' + (60 + 54 * Math.cos(la)).toFixed(1) + '" cy="' + (60 + 54 * Math.sin(la)).toFixed(1) + '" r="3.2" class="ag-tick"/>' : '') +
      '<circle cx="60" cy="60" r="45" class="ag-track thin"/>' +
      (rv ? '<circle cx="60" cy="60" r="45" class="ag-rev" stroke-dasharray="' + (C2 * rPct / 100).toFixed(1) + ' ' + C2.toFixed(1) + '" transform="rotate(-90 60 60)"/>' : '') +
      '<circle cx="60" cy="60" r="37" class="ag-core t-' + st(n.status)[1] + '"/>' +
      '<text x="60" y="56" class="ag-t1">' + esc(short(n.label)) + '</text>' +
      '<text x="60" y="76" class="ag-t2 t-' + usageTone(u) + '">' + (u ? u.leftPct + '%' : esc(n.work && n.work.done24h != null ? num(n.work.done24h) : '')) + '</text></svg>';
  }
  const short = label => { const m = /^muse-(\d+)$/i.exec(label); return m ? 'M' + m[1] : label.length > 6 ? label.slice(0, 6) : label; };
  function sats(n) {
    const w = n.work || {}, k = w.done24h ? clamp(Math.ceil(w.done24h / 8), 1, 6) : 0;
    let h = '';
    for (let i = 0; i < k; i++) { const a = (360 / k) * i * Math.PI / 180; h += '<i style="left:' + (50 + 58 * Math.cos(a)).toFixed(1) + '%;top:' + (50 + 58 * Math.sin(a)).toFixed(1) + '%"></i>'; }
    return k ? '<span class="ag-sats" aria-hidden="true">' + h + '</span>' : '';
  }
  const RENDER = {
    commander(n, snap) {
      const c = counts(snap);
      return '<span class="ag-radar" aria-hidden="true"></span><span class="ag-cmd-ring a" aria-hidden="true"></span><span class="ag-cmd-ring b" aria-hidden="true"></span>' +
        '<b class="ag-cmd-t">' + esc(n.label) + '</b><span class="ag-cmd-s">' + c.working + ' 工作・' + c.waiting + ' 等待・' + c.stuck + ' 卡住</span>' +
        (n.usage ? '<span class="ag-cmd-u t-' + usageTone(n.usage) + '">剩 ' + n.usage.leftPct + '%</span>' : '');
    },
    agent(n) { return '<span class="ag-ping t-' + st(n.status)[1] + (n.status === 'working' ? ' on' : '') + '" aria-hidden="true"></span>' + sats(n) + ring(n); },
    platform(n) {
      const w = n.work || {};
      return '<b>' + esc(n.label) + '</b><span class="ag-cnt">' + num(w.done24h) + '</span><span class="ag-unit">' + esc(w.unit || '') + '／24h</span>';
    },
    tool(n) {
      const w = n.work || {};
      return '<span class="ag-scan" aria-hidden="true"></span><b>' + esc(n.label) + '</b>' + (w.done24h != null ? '<span class="ag-cnt sm">' + big(w.done24h) + '</span>' : '<span class="ag-unit">' + esc(hhmm(w.lastAt)) + '</span>');
    },
    generic(n) { return '<b>' + esc(n.label) + '</b>'; }
  };
  const SHAPE = { commander: 'ag-cmd', agent: 'ag-agent', platform: 'ag-plat', tool: 'ag-tool' };
  function counts(snap) {
    const c = { working: 0, waiting: 0, stuck: 0 };
    snap.nodes.forEach(n => { if (n.kind !== 'agent') return; if (n.status === 'working') c.working++; else if (n.status === 'waiting') c.waiting++; else if (n.status === 'stuck' || n.status === 'offline') c.stuck++; });
    return c;
  }
  const aria = n => n.label + '，' + st(n.status)[0] + (n.usage ? '，每週剩 ' + n.usage.leftPct + '%' : '') + (extraOf(n.usage) ? '，' + extraLine(extraOf(n.usage)) : '') + (n.work && n.work.done24h != null ? '，24 小時 ' + n.work.done24h + ' ' + (n.work.unit || '') : '') + '，點看詳情';

  // ---- 連線：SVG 線＋可點的標籤 --------------------------------------------------------------------
  // 流速：每小時 0 次不流動；越多越快（1 次約 4 秒一圈，60 次約 0.7 秒）
  const flowDur = ph => (ph > 0 ? clamp(4 / (1 + Math.log2(1 + ph)), 0.5, 4).toFixed(2) + 's' : null);
  function linkSvg(snap, pos) {
    return snap.links.map((l, i) => {
      const a = pos[l.from], b = pos[l.to];
      if (!a || !b) return '';
      const tone = (LINK[l.kind] || ['', 'dim'])[1], dur = flowDur(l.perHour || 0);
      return '<g class="ag-link k-' + esc(l.kind) + ' t-' + tone + '" data-link="' + i + '">' +
        '<line x1="' + a.x.toFixed(2) + '" y1="' + a.y.toFixed(2) + '" x2="' + b.x.toFixed(2) + '" y2="' + b.y.toFixed(2) + '" class="ag-ln' + (dur ? ' flow' : '') + '"' + (dur ? ' style="animation-duration:' + dur + '"' : '') + '/>' +
        '<line x1="' + a.x.toFixed(2) + '" y1="' + a.y.toFixed(2) + '" x2="' + b.x.toFixed(2) + '" y2="' + b.y.toFixed(2) + '" class="ag-hit" data-ag="link" data-v="' + i + '"/></g>';
    }).join('');
  }
  function linkChips(snap, pos) {
    return snap.links.map((l, i) => {
      if (l.kind !== 'dispatch' && l.kind !== 'assign' && l.kind !== 'standby') return '';
      const a = pos[l.from], b = pos[l.to];
      if (!a || !b) return '';
      const f = l.kind === 'dispatch' ? 0.45 : 0.5, x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f;
      const text = l.kind === 'dispatch' ? (l.perHour ? l.perHour + '/時' : '') : (l.label || LINK[l.kind][0]);
      if (!text) return '';
      return '<button type="button" class="ag-chip t-' + LINK[l.kind][1] + '" data-ag="link" data-v="' + i + '" style="left:' + x.toFixed(2) + '%;top:' + y.toFixed(2) + '%" aria-label="' + esc(linkName(snap, l)) + '，點看詳情">' + esc(text) + '</button>';
    }).join('');
  }
  const byId = snap => { const m = {}; snap.nodes.forEach(n => { m[n.id] = n; }); return m; };
  const linkName = (snap, l) => { const m = byId(snap); return (m[l.from] || {}).label + ' → ' + (m[l.to] || {}).label + '：' + (LINK[l.kind] || [l.kind])[0]; };

  // ---- 詳情 ----------------------------------------------------------------------------------------
  function bar(label, pct, tone, note, shown) {
    return '<div class="ag-bar"><div class="ag-bar-h"><span>' + esc(label) + '</span><b class="t-' + tone + '">' + esc(shown != null ? shown : pct == null ? '—' : Math.round(pct) + '%') + '</b></div>' +
      '<div class="ag-bar-t"><i class="b-' + tone + '" style="width:' + clamp(pct || 0, 0, 100) + '%"></i></div>' + (note ? '<small>' + esc(note) + '</small>' : '') + '</div>';
  }
  const stat = (k, v) => '<div class="ag-stat"><span>' + esc(k) + '</span><b>' + esc(v) + '</b></div>';
  function feed(events, filter) {
    const list = events.filter(filter).slice(0, 12);
    if (!list.length) return '<p class="ag-empty">最近 24 小時沒有相關動態</p>';
    return '<ol class="ag-feed">' + list.map(e => '<li><time>' + esc(day(e.at) === day(Date.now()) ? hhmm(e.at) : day(e.at) + ' ' + hhmm(e.at)) + '</time><span class="ag-ev k-' + esc(e.kind) + '">' + esc(EVENT[e.kind] || e.kind) + '</span><span>' + esc(e.text) + '</span></li>').join('') + '</ol>';
  }
  function relations(snap, id) {
    const m = byId(snap), rows = [];
    snap.links.forEach((l, i) => {
      if (l.from !== id && l.to !== id) return;
      const other = m[l.from === id ? l.to : l.from];
      rows.push('<button type="button" class="ag-rel" data-ag="link" data-v="' + i + '"><span class="ag-dot t-' + (LINK[l.kind] || ['', 'dim'])[1] + '"></span>' + esc((LINK[l.kind] || [l.kind])[0]) + '・' + esc(other ? other.label : '') + (l.perHour ? '<em>' + l.perHour + '/時</em>' : '') + '</button>');
    });
    return rows.length ? '<div class="ag-rels">' + rows.join('') + '</div>' : '';
  }
  function nodeDetail(snap, n) {
    const s = st(n.status), u = n.usage, rv = n.revive, w = n.work, bars = [], stats = [];
    if (u) bars.push(bar('每週剩餘用量', u.leftPct, usageTone(u), [u.perHour != null ? '最近每小時用 ' + u.perHour + '%' : '', u.lowAt ? '照這速度約 ' + day(u.lowAt) + ' ' + hhmm(u.lowAt) + ' 到 3%' : ''].filter(Boolean).join('；')));
    const x = extraOf(u);
    if (x) {
      bars.push(bar('額外符元剩餘', x.out ? 0 : x.used != null ? 100 - x.used : 100, x.out ? 'bad' : 'rev',
        [x.used != null ? '已用 ' + x.used + '%' : '', x.noExpiry ? '不會過期' : '', x.on ? (u.leftPct <= 0 ? '每週用完' : '每週剩 ' + u.leftPct + '%') + '，接著用額外符元' : '', x.out ? '額外符元也用完了' : ''].filter(Boolean).join('；'),
        x.out ? '用完' : x.left == null ? '有' : big(x.left)));
    }
    if (rv) bars.push(bar('復活進度（這週過了多少）', rv.pct, 'rev', rv.at ? '重設時間 ' + day(rv.at) + ' ' + hhmm(rv.at) : ''));
    if (w) {
      if (w.done24h != null) stats.push(stat('24 小時工作量', num(w.done24h) + ' ' + (w.unit || '')));
      if (w.active != null) stats.push(stat(n.kind === 'agent' && n.id !== 'dot' ? '待按的卡' : '進行中', num(w.active)));
      if (w.lastAt) stats.push(stat('最近一次', day(w.lastAt) + ' ' + hhmm(w.lastAt)));
    }
    if (n.comm) stats.push(stat('溝通頻率', n.comm.perHour + ' 次／時'));
    (n.meta || []).forEach(r => stats.push(stat(r[0], r[1])));
    return head(n.label, n.role || '', s[0], s[1]) + bars.join('') + (stats.length ? '<div class="ag-stats">' + stats.join('') + '</div>' : '') +
      relations(snap, n.id) + '<h4>相關動態</h4>' + feed(snap.events, e => e.node === n.id);
  }
  function linkDetail(snap, l) {
    const m = byId(snap), a = m[l.from] || {}, b = m[l.to] || {}, k = LINK[l.kind] || [l.kind, 'dim'];
    const what = { dispatch: '總指揮在 Slack 派工、核對回報；數字是最近一小時這條線上的往來（工作總站代按的卡＋送出的訊息）。', assign: '這個 Agent 是這個平台的主力，每輪上架都由它做。', standby: '主力用量到交接線時，由這個 Agent 接手（飛輪規則 v2：每週 ≤5% 而且額外用量 <1 億）。', verify: '有新上架時，核對工具讀回正式站核對價格、標題與照片雜湊。', approve: '工作總站在 Muse 的分頁裡替它按批准卡；數字是最近一小時按了幾張。', report: 'Dot 的每一批測試都開 PR，由總指揮在 Mac 跑過、看過截圖再合併。' }[l.kind] || '';
    return head(a.label + ' → ' + b.label, what, k[0], k[1]) +
      '<div class="ag-stats">' + stat('種類', k[0]) + (l.perHour != null ? stat('最近一小時', l.perHour + ' 次') : '') + (l.label ? stat('標記', l.label) : '') + '</div>' +
      '<div class="ag-rels"><button type="button" class="ag-rel" data-ag="node" data-v="' + esc(a.id) + '">' + esc(a.label) + '</button><button type="button" class="ag-rel" data-ag="node" data-v="' + esc(b.id) + '">' + esc(b.label) + '</button></div>' +
      '<h4>相關動態</h4>' + feed(snap.events, e => e.node === a.id || e.node === b.id);
  }
  function flywheelDetail(snap) {
    const m = byId(snap), rows = snap.nodes.filter(n => n.kind === 'platform').map(p => {
      const main = snap.links.find(l => l.to === p.id && l.kind === 'assign'), back = snap.links.find(l => l.to === p.id && l.kind === 'standby');
      const a = main && m[main.from], b = back && m[back.from];
      return '<div class="ag-fly"><b>' + esc(p.label) + '</b><span>' + esc(a ? a.label : '—') + (a && a.usage ? '（' + a.usage.leftPct + '%' + (a.usage.extraLeft ? '＋' + big(a.usage.extraLeft) : '') + '）' : '') + '</span><i>⟳</i><span>' + esc(b ? b.label + (back.label && /準備/.test(back.label) ? '（準備中）' : '') : '沒有備用') + '</span></div>';
    });
    return head('飛輪：主力與備用輪替', '每個平台一個主力、一個備用。主力每週用量到 5% 而且額外用量剩不到 1 億時，備用進場接手；沒有備用的平台改成省用量跳輪。', '規則 v2', 'gold') + rows.join('');
  }
  // 誰還能接工作：每個有用量的 Agent 一列，每週剩多少、額外符元剩多少（沒有就寫「沒有」）；點一列看那個 Agent
  function usageTable(agents) {
    const rows = agents.filter(n => n.usage).map(n => {
      const u = n.usage, x = extraOf(u);
      return '<button type="button" class="ag-use" data-ag="node" data-v="' + esc(n.id) + '"><b>' + esc(n.label) + '</b><span class="t-' + usageTone(u) + '">每週 ' + u.leftPct + '%</span>' +
        '<span class="' + (x ? (x.out ? 't-bad' : 't-rev') : 't-dim') + '">' + (x ? esc(extraLine(x).replace('額外符元 ', '額外 ')) + (x.on ? '・正在用' : '') : '額外 沒有') + '</span></button>';
    });
    return rows.length ? '<h4>用量：誰還能接工作</h4><div class="ag-uses">' + rows.join('') + '</div>' : '';
  }
  function overviewDetail(snap) {
    const c = counts(snap), agents = snap.nodes.filter(n => n.kind === 'agent'), plats = snap.nodes.filter(n => n.kind === 'platform');
    const listed = plats.reduce((s, p) => s + ((p.work && p.work.done24h) || 0), 0);
    return head('總覽', '點任何節點、連線或「⟳ 飛輪」看詳情。外環＝每週剩餘用量，紫色內弧＝復活進度，光條流速＝溝通頻率，衛星＝24 小時工作量，Muse 旁的「＋億」＝額外符元剩餘（實心＝每週用完、正在用；每個 Muse 的用量也列在下面的用量表）。', agents.length + ' 個 Agent', 'ok') +
      '<div class="ag-stats">' + stat('工作中', c.working) + stat('等批准', c.waiting) + stat('卡住／離線', c.stuck) + stat('24 小時上架', num(listed) + ' 件') + '</div>' +
      usageTable(agents) + '<h4>最近動態</h4>' + feed(snap.events, () => true);
  }
  const head = (title, sub, tag, tone) => '<div class="ag-dh"><span class="ag-dot big t-' + tone + '"></span><h3>' + esc(title) + '</h3></div>' + (sub ? '<p class="ag-sub">' + esc(sub) + '</p>' : '') + '<span class="ag-tag t-' + tone + '">' + esc(tag) + '</span>';

  // ---- 掛載 ------------------------------------------------------------------------------------------
  function html(snap, meta) {
    const pos = layout(snap);
    const nodes = snap.nodes.map((n, i) => {
      const p = pos[n.id], draw = RENDER[n.kind] || RENDER.generic;
      return '<button type="button" class="ag-node ' + (SHAPE[n.kind] || 'ag-gen') + ' s-' + st(n.status)[1] + '" data-ag="node" data-v="' + esc(n.id) + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%;--d:' + (0.08 * i).toFixed(2) + 's" aria-label="' + esc(aria(n)) + '">' + draw(n, snap) + '</button>' +
        (n.kind !== 'commander' ? '<span class="ag-name nk-' + (n.kind === 'agent' ? 'agent' : 'box') + '" data-x="' + esc(n.id) + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%"><b>' + esc(n.label) + '</b><i class="t-' + st(n.status)[1] + '">' + esc(st(n.status)[0]) + '</i>' + extraTag(n) + '</span>' + extraSpare(n, p) : '');
    }).join('');
    return '<section class="ag" aria-label="Agent 動態">' +
      '<header class="ag-h"><div><p class="ag-kicker">AGENT CONSTELLATION</p><h2>Agent 動態</h2><p class="ag-legend">外環＝每週剩餘用量・紫弧＝復活進度・光條流速＝溝通頻率・衛星＝24 小時工作量・＋億＝額外符元</p></div>' +
      '<p class="ag-asof">資料時間 <b>' + esc(day(snap.asOf) + ' ' + hhmm(snap.asOf)) + '</b>（' + esc(ago(snap.asOf)) + '）<br><small>有變動時 Mac 幾分鐘內送上來，沒變動每小時送一次；畫面每 5 分鐘跟著整頁重讀</small></p></header>' +
      '<div class="ag-body"><div class="ag-stage-wrap">' + zoomBar() + '<div class="ag-zoom"><div class="ag-view"><div class="ag-stage">' +
      '<span class="ag-orbit o2" aria-hidden="true"></span><span class="ag-sweep" aria-hidden="true"></span><span class="ag-orbit fly" aria-hidden="true"></span>' +
      '<svg class="ag-links" viewBox="0 0 100 100" preserveAspectRatio="none">' + linkSvg(snap, pos) + '</svg>' +
      linkChips(snap, pos) + nodes +
      flyChip(snap, pos) +
      '</div></div></div></div><aside class="ag-detail" aria-live="polite"></aside></div>' +
      (meta ? '<p class="ag-foot">' + meta + '</p>' : '') + '</section>';
  }
  // 名稱下方的額外符元：「＋69億」；接著用額外符元時（每週到交接線）改成實心的標籤，用完是紅字
  const extraCls = x => (x.out ? 't-bad' : 't-rev') + (x.on ? ' on' : '');
  function extraTag(n) {
    const x = n.kind === 'agent' ? extraOf(n.usage) : null;
    return x ? '<em class="ag-x ' + extraCls(x) + '">' + esc(extraShort(x)) + '</em>' : '';
  }
  // 同一個標籤的備用位置（圓環的左、右、上），名稱下方會壓到外圈節點或別的標籤時才用（見 settle）
  function extraSpare(n, p) {
    const x = n.kind === 'agent' ? extraOf(n.usage) : null;
    return x ? '<span class="ag-xt ' + extraCls(x) + '" data-x="' + esc(n.id) + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%" aria-hidden="true" hidden>' + esc(extraShort(x)) + '</span>' : '';
  }
  // 額外符元的標籤擺在不壓到東西的地方（12/14）：先放名稱下方；那裡壓到節點、連線標籤或別的名稱時，依序試圓環朝中心的那側、
  // 上方、外側，用第一個空的；都不空就不畫在星圖上（總覽的用量表一定有）。窄畫面（≤520px）星圖不畫這些標籤。
  // 字的大小固定、畫面按比例縮放，所以掛載和視窗寬度改變時各量一次。
  // 節點掛載時還在放大的動畫裡，它們的範圍用位置和大小算，不用畫面上量到的。
  function settle(root) {
    const stage = root.querySelector('.ag-stage');
    if (!stage || typeof stage.getBoundingClientRect !== 'function') return;
    const S = stage.getBoundingClientRect();
    if (!S.width) return;
    const rect = (e, own) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, own }; };
    const nodeBox = n => { const w = n.offsetWidth, h = n.offsetHeight, x = S.left + n.offsetLeft, y = S.top + n.offsetTop; return { l: x - w / 2, t: y - h / 2, r: x + w / 2, b: y + h / 2, w }; };
    const owner = e => { const l = e.closest('.ag-name'); return l ? l.getAttribute('data-x') : null; };
    const taken = [...root.querySelectorAll('.ag-node')].map(n => nodeBox(n))
      .concat([...root.querySelectorAll('.ag-chip, .ag-flychip, .ag-name b, .ag-name i')].map(e => rect(e, owner(e)))).filter(r => r.w > 0);
    // a tag may touch its own name and status, nothing else; it stays inside the map
    const free = (r, id) => r.w > 0 && r.l >= S.left && r.r <= S.right && r.t >= S.top && r.b <= S.bottom
      && !taken.some(o => o.own !== id && r.l < o.r + 2 && o.l < r.r + 2 && r.t < o.b + 2 && o.t < r.b + 2);
    root.querySelectorAll('.ag-xt').forEach(t => {
      const id = t.getAttribute('data-x'), label = root.querySelector('.ag-name[data-x="' + id + '"]'), em = label && label.querySelector('.ag-x');
      if (!em) return;
      label.classList.remove('x-out'); t.hidden = true; t.classList.remove('s-l', 's-r', 's-u');
      let at = rect(em, id);
      if (!free(at, id)) {
        const inward = parseFloat(t.style.left) > 50 ? 's-l' : 's-r';
        const sides = [inward, 's-u', inward === 's-l' ? 's-r' : 's-l'];
        t.hidden = false;
        const side = sides.find(c => { t.classList.remove('s-l', 's-r', 's-u'); t.classList.add(c); return free(rect(t), id); });
        // nowhere free (or a narrow map, where these tags are not drawn): not on the map; the overview lists it
        if (side) { label.classList.add('x-out'); at = rect(t, id); } else { t.hidden = true; t.classList.remove('s-l', 's-r', 's-u'); label.classList.add('x-out'); return; }
      }
      taken.push(at);
    });
  }
  // 飛輪標籤放在金色軌道上、頭兩個 Agent 中間，不壓到節點
  function flyChip(snap, pos) {
    const ring = snap.nodes.filter(n => n.kind === 'agent').map(n => pos[n.id]);
    const a = ring.length > 1 ? (ring[0].a + ring[1].a) / 2 : ring.length ? ring[0].a + 30 : -60, p = at(a, 26, 1);
    return '<button type="button" class="ag-flychip" data-ag="fly" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%" aria-label="飛輪：主力和備用輪替，點看詳情">⟳ 飛輪</button>';
  }
  // ---- 放大縮小（12/15 Hank「Agent 動態加上可以在畫面放大縮小 看細節」） ------------------------------------
  // 放大是把星圖重新畫大，不是把截圖拉大：舞台變成框的 z 倍寬（hub-agents.css 的 --agz），節點、連線拉開，字的上限也跟著放大
  // （--agt，比星圖慢一點），所以字變大、還是清楚的，擠在一起的標籤也分開；窄畫面放大到夠寬時，原本收起來的連線標籤、狀態字也會出現。
  // 外框大小不變，放大後在框裡拖曳（觸控用一指滑）移動。方法：星圖上方的 －／100%／＋、Ctrl 或 ⌘＋滾輪、觸控板或兩指捏合。
  // 倍數和看的位置記在這一頁，中樞每 5 分鐘整頁重讀時接著用；不另外計時。
  const Z_MIN = 1, Z_MAX = 4, Z_STEP = 1.5;
  const zoomView = { z: 1, fx: 0.5, fy: 0.5 }; // fx, fy：框中心對到星圖的哪裡（0–1）
  // 以框裡 (px, py) 那一點為中心換倍數，回傳新倍數和捲動位置：那一點畫的東西留在原地
  function zoomAt(z, next, left, top, px, py, w, h) {
    const z2 = clamp(next, Z_MIN, Z_MAX), k = z2 / z;
    return { z: z2, left: clamp((left + px) * k - px, 0, w * z2 - w), top: clamp((top + py) * k - py, 0, h * z2 - h) };
  }
  // 字的上限放大得比星圖慢一點（225% 時字約 184%）：字變大，原本擠在一起的標籤也會分開
  const zoomText = z => Math.round(Math.pow(z, 0.75) * 1000) / 1000;
  const zoomStep = (z, dir) => {
    const next = dir > 0 ? z * Z_STEP : z / Z_STEP;
    return clamp(Math.abs(next - 1) < 0.05 ? 1 : next, Z_MIN, Z_MAX);
  };
  function zoomBar() {
    return '<div class="ag-ztools"><span class="ag-zhint">也可以 Ctrl／⌘＋滾輪、兩指捏合；放大後拖曳移動</span><div class="ag-zbar" role="group" aria-label="星圖放大縮小">' +
      '<button type="button" data-agz="out" aria-label="縮小">－</button><button type="button" data-agz="reset" class="ag-zpct" aria-label="回到原本大小">100%</button>' +
      '<button type="button" data-agz="in" aria-label="放大">＋</button></div></div>';
  }
  function zoomable(el) {
    const view = el.querySelector('.ag-view'), stage = el.querySelector('.ag-stage'), bar = el.querySelector('.ag-zbar');
    const none = { dispose() {}, refit() {} };
    if (!view || !stage || !bar || typeof view.addEventListener !== 'function') return none;
    const box = () => ({ w: view.clientWidth, h: view.clientHeight });
    const paint = () => {
      const z = zoomView.z;
      stage.style.setProperty('--agz', String(z));
      stage.style.setProperty('--agt', String(zoomText(z)));
      view.classList.toggle('is-zoomed', z > 1);
      bar.querySelector('[data-agz="reset"]').textContent = Math.round(z * 100) + '%';
      bar.querySelector('[data-agz="out"]').disabled = z <= Z_MIN;
      bar.querySelector('[data-agz="in"]').disabled = z >= Z_MAX;
    };
    const remember = () => {
      const { w, h } = box();
      if (!w || !h) return;
      zoomView.fx = (view.scrollLeft + w / 2) / (w * zoomView.z);
      zoomView.fy = (view.scrollTop + h / 2) / (h * zoomView.z);
    };
    const go = (next, px, py) => {
      const { w, h } = box();
      if (!w || !h) return;
      const r = zoomAt(zoomView.z, next, view.scrollLeft, view.scrollTop, px == null ? w / 2 : px, py == null ? h / 2 : py, w, h);
      zoomView.z = r.z; paint();
      view.scrollLeft = r.left; view.scrollTop = r.top;
      remember();
    };
    // 掛載與視窗大小改變時：照記下的倍數畫，框中心對回原本看的地方
    const refit = () => {
      const { w, h } = box();
      paint();
      if (!w || !h) return;
      view.scrollLeft = zoomView.fx * w * zoomView.z - w / 2;
      view.scrollTop = zoomView.fy * h * zoomView.z - h / 2;
    };
    const at = e => { const r = view.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const onBar = e => {
      const b = e.target && e.target.closest ? e.target.closest('[data-agz]') : null;
      if (!b || b.disabled) return;
      const k = b.getAttribute('data-agz');
      go(k === 'reset' ? 1 : zoomStep(zoomView.z, k === 'in' ? 1 : -1));
      settle(el);
    };
    // Ctrl／⌘＋滾輪（Chrome 的觸控板捏合也是這個）：以游標為中心；沒按 Ctrl／⌘ 的滾輪照常捲動
    const onWheel = e => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const [px, py] = at(e), dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      go(zoomView.z * Math.exp(-clamp(dy, -100, 100) * 0.0025), px, py);
      settle(el);
    };
    // 兩指捏合（手機、平板）：兩指中點下的東西跟著手指走
    let pinch = null;
    const two = e => { const r = view.getBoundingClientRect(), a = e.touches[0], b = e.touches[1];
      return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2 - r.left, y: (a.clientY + b.clientY) / 2 - r.top }; };
    const onTouchStart = e => {
      if (e.touches.length !== 2) return;
      const t = two(e), { w, h } = box();
      if (!t.d || !w) return;
      pinch = { d: t.d, z: zoomView.z, fx: (view.scrollLeft + t.x) / (w * zoomView.z), fy: (view.scrollTop + t.y) / (h * zoomView.z) };
    };
    const onTouchMove = e => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const t = two(e), { w, h } = box();
      zoomView.z = clamp(pinch.z * t.d / pinch.d, Z_MIN, Z_MAX); paint();
      view.scrollLeft = pinch.fx * w * zoomView.z - t.x; view.scrollTop = pinch.fy * h * zoomView.z - t.y;
    };
    const onTouchEnd = e => { if (pinch && e.touches.length < 2) { pinch = null; remember(); settle(el); } };
    // Safari 的觸控板捏合
    let g0 = null;
    const onGesture = e => {
      if (pinch) return;
      e.preventDefault();
      if (e.type === 'gesturestart') g0 = zoomView.z;
      else if (e.type === 'gesturechange' && g0 != null) { const [px, py] = at(e); go(g0 * e.scale, px, py); }
      else { g0 = null; settle(el); }
    };
    // 滑鼠拖曳移動：移動超過 5px 才算拖曳，放開後那一下不算點擊（不會開到節點詳情）
    let drag = null, swallow = false;
    const onDown = e => {
      swallow = false;
      if (e.pointerType !== 'mouse' || e.button !== 0 || zoomView.z <= 1) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: view.scrollLeft, top: view.scrollTop, moved: false };
    };
    const onMove = e => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 5) return;
        drag.moved = true; view.classList.add('is-drag');
        if (view.setPointerCapture) view.setPointerCapture(drag.id);
      }
      view.scrollLeft = drag.left - dx; view.scrollTop = drag.top - dy;
    };
    const onUp = () => { if (drag && drag.moved) { swallow = true; view.classList.remove('is-drag'); remember(); } drag = null; };
    const onClickCapture = e => { if (swallow) { swallow = false; e.stopPropagation(); e.preventDefault(); } };
    const on = [[bar, 'click', onBar], [view, 'wheel', onWheel, { passive: false }], [view, 'touchstart', onTouchStart, { passive: true }],
      [view, 'touchmove', onTouchMove, { passive: false }], [view, 'touchend', onTouchEnd], [view, 'touchcancel', onTouchEnd],
      [view, 'gesturestart', onGesture], [view, 'gesturechange', onGesture], [view, 'gestureend', onGesture],
      [view, 'pointerdown', onDown], [view, 'pointermove', onMove], [view, 'pointerup', onUp], [view, 'pointercancel', onUp],
      [view, 'click', onClickCapture, true], [view, 'scroll', () => { if (!pinch && g0 == null) remember(); }, { passive: true }]];
    on.forEach(([t, type, f, o]) => t.addEventListener(type, f, o));
    refit();
    return { refit, dispose() { on.forEach(([t, type, f, o]) => t.removeEventListener(type, f, o)); } };
  }

  function emptyHtml() {
    return '<section class="ag ag-none"><h2>Agent 動態</h2><p>還沒有收到 Agent 動態。Mac 上的收集工具每小時送一次；送到之後這裡會顯示總指揮、Dot、各個 Muse、上架平台與工具的即時狀態。</p></section>';
  }

  function mount(el, opts) {
    const data = (opts && opts.data) || (window.HubData && window.HubData.agents ? window.HubData.agents() : null);
    const snap = data && data.snapshot;
    if (!snap || !Array.isArray(snap.nodes) || !snap.nodes.length) { el.innerHTML = emptyHtml(); return () => {}; }
    el.innerHTML = html(snap, data.importedAt ? '中樞收到：' + esc(day(data.importedAt) + ' ' + hhmm(data.importedAt)) : '');
    const aside = el.querySelector('.ag-detail'), m = byId(snap);
    let sel = null;
    const show = (kind, v) => {
      el.querySelectorAll('.is-sel').forEach(x => x.classList.remove('is-sel'));
      if (kind === 'node' && m[v]) { aside.innerHTML = nodeDetail(snap, m[v]); mark('.ag-node[data-v="' + v + '"]'); }
      else if (kind === 'link' && snap.links[+v]) { aside.innerHTML = linkDetail(snap, snap.links[+v]); mark('.ag-link[data-link="' + (+v) + '"]'); }
      else if (kind === 'fly') { aside.innerHTML = flywheelDetail(snap); mark('.ag-flychip'); }
      else aside.innerHTML = overviewDetail(snap);
      sel = [kind, v];
    };
    const mark = s => { const x = el.querySelector(s); if (x) x.classList.add('is-sel'); };
    const onClick = e => {
      const t = e.target && e.target.closest ? e.target.closest('[data-ag]') : null;
      if (!t || !el.contains(t)) return;
      const kind = t.getAttribute('data-ag'), v = t.getAttribute('data-v');
      if (sel && sel[0] === kind && sel[1] === v) show('overview'); else show(kind, v);
    };
    el.addEventListener('click', onClick);
    show('overview');
    const zoom = zoomable(el);
    settle(el);
    const onResize = () => { zoom.refit(); settle(el); };
    if (typeof window.addEventListener === 'function') window.addEventListener('resize', onResize);
    return () => { el.removeEventListener('click', onClick); zoom.dispose(); if (typeof window.removeEventListener === 'function') window.removeEventListener('resize', onResize); };
  }

  window.HubAgents = { mount, layout, RENDER, STATUS, LINK, flowDur, big, extraOf, zoomAt, zoomStep, zoomText, zoomView };
})();
