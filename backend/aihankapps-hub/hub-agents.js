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

  // ---- 看板任務卡（看板 #23）：小卡貼持有者節點旁，任務流清單在星系下方 ------------------------------
  // 資料跟著 /data 的 agents 份一起來（後端附帶，管理者才讀得到 /data）；沒有任務資料就只顯示登入提示，
  // 不另外打 /tasks、不新增輪詢。標題與事件一律 esc() 當文字。
  const TASK_LABEL = { open: '待接', claimed: '已接手', coding: '寫程式中', reviewing: '審查中', verifying: '驗證中',
    awaiting_acceptance: '等驗收', accepted: '已結案', blocked: '卡住', cancelled: '已取消' };
  const TASK_STEPS = ['open', 'claimed', 'coding', 'reviewing', 'verifying', 'awaiting_acceptance', 'accepted'];
  const taskItems = data => (!data ? null : Array.isArray(data) ? data : data.visible ? (data.items || []) : null);
  const isOpenTask = t => t && !['accepted', 'cancelled'].includes(t.status);
  function taskHolder(t, status) {
    const s = status || t.status;
    if (s === 'open') return t.assigned || 'commander';
    if (s === 'coding') return t.coder || 'dot';
    if (s === 'awaiting_acceptance' || s === 'accepted' || s === 'cancelled') return 'commander';
    return t.claimedBy || t.assigned || 'commander';
  }
  function taskTone(t, now) {
    const at = t.lastEventAt || t.updatedAt || now;
    if (t.status === 'awaiting_acceptance') return 'awaiting';
    if (t.status === 'blocked') return 'blocked';
    if (t.status === 'open' && now - at > 30 * 60000) return 'amber';
    if (['reviewing', 'verifying'].includes(t.status) && now - at > HOUR) return 'amber';
    return t.status;
  }
  function groupTaskCards(items) {
    const groups = {};
    (items || []).filter(isOpenTask).forEach(t => {
      const h = taskHolder(t);
      (groups[h] || (groups[h] = { shown: [], more: 0, all: [] })).all.push(t);
    });
    Object.values(groups).forEach(g => { g.shown = g.all.slice(0, 3); g.more = Math.max(0, g.all.length - 3); });
    return groups;
  }
  function sortTaskFlow(items, now) {
    const rank = t => (!isOpenTask(t) ? 3 : t.status === 'awaiting_acceptance' ? 0 : taskTone(t, now) === 'amber' ? 1 : 2);
    return [...(items || [])].sort((a, b) => rank(a) - rank(b) || (b.lastEventAt || b.updatedAt || 0) - (a.lastEventAt || a.updatedAt || 0));
  }
  // 最近 60 分鐘的任務事件依時間序重播：每一步小卡從上一個持有者飛到新持有者（只有派工從總指揮出發）。
  function replaySteps(items, now) {
    const steps = [];
    (items || []).forEach(t => (t.events || []).forEach(e => {
      if (e.at && now - e.at <= HOUR && e.at <= now) steps.push({ id: t.id, at: e.at, from: e.from, to: e.to,
        fromHolder: e.from ? taskHolder(t, e.from) : 'commander', holder: taskHolder(t, e.to) });
    }));
    return steps.sort((a, b) => a.at - b.at);
  }
  // 小卡排位（12/15 第二次驗收）：純函式，輸入舞台寬（px，正方形）、節點幾何（中心/半徑/名稱框，px）、
  // 任務與每張小卡實際寬高，輸出每張小卡中心（px）或 +N。規則：
  // 貼著持有者圓圈外緣（間距固定 5px）、離持有者比離任何其他節點都近、不蓋任何節點圓或名稱框、
  // 小卡之間不重疊（連可點範圍算）；找不到位置就少顯示、算進 +N，不排到別的節點旁邊。
  // 每節點上限：舞台 ≤520px 最多 2 張，較寬 3 張（其餘 +N）。
  const CARD_GAP = 5;
  // obstacles：連線標籤（.ag-chip）與飛輪標籤（.ag-flychip）的實際框（px）。小卡不可以疊在標籤上；
  // 總指揮周圍一圈都是「N/時」真的避不開時小卡優先，被蓋到的標籤索引放進回傳的 hiddenObstacles，
  // 前端把那個標籤收起來（display:none），不要兩個疊著畫。
  // +N 不另外找位置：併進持有者最後一張顯示的小卡當尾巴（「#25 +2」，sizeOf(t, more) 給含尾巴寬度），
  // 一張都放不下時在持有者自己圓環外緣放小數字徽章（badge）。每張未結案卡不是顯示、就是算進看得到的 +N。
  // 可點範圍至少 44×44（CSS ::after 置中撐開），排位用含撐開部分的框互不相交；名稱間距至少 6px，
  // 3px 光圈算在卡框內（所以卡邊離名稱框留 9px）。
  function placeTaskCards(items, nodes, W, sizeOf, obstacles) {
    const obs = obstacles || [];
    const byNode = {}; nodes.forEach(n => { byNode[n.id] = n; });
    const holderOf = t => (byNode[taskHolder(t)] ? taskHolder(t) : 'commander');
    const groups = {};
    (items || []).filter(isOpenTask).forEach(t => { const h = holderOf(t); (groups[h] || (groups[h] = [])).push(t); });
    Object.values(groups).forEach(list => list.sort((a, b) =>
      (b.status === 'awaiting_acceptance') - (a.status === 'awaiting_acceptance')));
    const limit = W <= 520 ? 2 : 3, placed = [], out = [], hiddenObstacles = new Set();
    const rectHit = (a, b, ex, ey) => a.l < b.r + ex && b.l < a.r + ex && a.t < b.b + ey && b.t < a.b + ey;
    const clickRect = (x, y, w, h) => { const cw = Math.max(w, 44), ch = Math.max(h, 44);
      return { l: x - cw / 2, r: x + cw / 2, t: y - ch / 2, b: y + ch / 2 }; };
    function tryPlace(holder, w, h, gap, badge) {
      let best = null;
      for (let k = 0; k < 144; k++) for (let extra = 0; extra <= 18; extra += 6) {
        const a = k * Math.PI / 72, dx = Math.cos(a), dy = Math.sin(a);
        // 中心沿圓外緣切線方向也可以偏一點，卡邊仍貼著圓（下面檢查最近距離）
        const d = holder.r + (gap == null ? CARD_GAP : gap) + Math.abs(dx) * w / 2 + Math.abs(dy) * h / 2 + extra;
        const x = holder.x + dx * d, y = holder.y + dy * d;
        const rect = { l: x - w / 2, r: x + w / 2, t: y - h / 2, b: y + h / 2 };
        if (rect.l < 1 || rect.r > W - 1 || rect.t < 1 || rect.b > W - 1) continue;
        let ok = true, clearance = 60;
        for (const n of nodes) {
          if (!badge && n.id !== holder.id && Math.hypot(x - n.x, y - n.y) <= d + 1) { ok = false; break; }
          const nx = Math.max(rect.l, Math.min(n.x, rect.r)), ny = Math.max(rect.t, Math.min(n.y, rect.b));
          const cd = Math.hypot(nx - n.x, ny - n.y);
          if (cd < n.r + (n.id === holder.id && gap === 0 ? -0.5 : 2)) { ok = false; break; }
          if (n.id === holder.id && cd > n.r + 14) { ok = false; break; }
          if (n.id !== holder.id) clearance = Math.min(clearance, cd - n.r);
          if (n.name && rectHit(rect, n.name, 9, 9)) { ok = false; break; }
        }
        if (!ok) continue;
        const click = clickRect(x, y, w, h);
        // 徽章不可點，只要求看得見的框不疊到別的小卡；小卡的可點範圍（44×44）互不相交
        if (badge ? placed.some(p => rectHit(rect, p.rect, 2, 2)) : placed.some(p => rectHit(click, p.click, 0, 0))) continue;
        const hidden = [];
        obs.forEach((o, i) => { if (rectHit(rect, o, 3, 3)) hidden.push(i); });
        const ox = holder.x - W / 2, oy = holder.y - W / 2, om = Math.hypot(ox, oy);
        const outward = om > 1 ? (dx * ox + dy * oy) / om : 1 - Math.abs(Math.abs(dx) - Math.abs(dy));
        const score = Math.min(clearance, 20) + outward * 25 - extra * 0.6 - hidden.length * 1000;
        if (!best || score > best.score) best = { x, y, rect, click, score, hidden };
      }
      return best;
    }
    // 等驗收的持有者先排完整組（總指揮的等驗收卡優先顯示），其餘照節點順序
    const queues = nodes.map(holder => ({ holder, list: groups[holder.id] || [], shown: [], more: 0 }))
      .sort((a, b) => (b.list.some(t => t.status === 'awaiting_acceptance')) - (a.list.some(t => t.status === 'awaiting_acceptance')));
    const targetOf = q => Math.min(limit, q.list.length);
    queues.forEach(q => {
      for (let round = 0; round < limit; round++) {
        const t = q.list[round];
        if (!t) continue;
        // 最後一張要帶 +N 尾巴時，用含尾巴的寬度排位
        const tail = round === targetOf(q) - 1 ? Math.max(0, q.list.length - targetOf(q)) : 0;
        const size = sizeOf(t, tail), spot = tryPlace(q.holder, size.w, size.h);
        if (!spot) { q.more++; continue; }
        const entry = { id: t.id, holder: q.holder.id, x: spot.x, y: spot.y, w: size.w, h: size.h, more: tail, task: t };
        spot.hidden.forEach(i => hiddenObstacles.add(i));
        q.shown.push(entry); placed.push({ click: spot.click, rect: spot.rect, entry }); out.push(entry);
      }
      q.more += Math.max(0, q.list.length - limit);
      // 尾巴數字可能比預估多（有卡放不下）：最後一張用正確尾巴寬度重排；重排不下就把那張也算進 +N，
      // 換前一張帶尾巴，直到放得下或一張都不剩（改徽章）。+N 不可以被丟掉。
      while (q.more > 0 && q.shown.length) {
        const last = q.shown[q.shown.length - 1];
        if (last.more === q.more) break;
        const size = sizeOf(last.task, q.more);
        if (size.w === last.w && size.h === last.h) { last.more = q.more; break; }
        placed.splice(placed.findIndex(p => p.entry === last), 1);
        out.splice(out.indexOf(last), 1);
        const spot = tryPlace(q.holder, size.w, size.h);
        if (!spot) { q.shown.pop(); q.more++; continue; }
        last.x = spot.x; last.y = spot.y; last.w = size.w; last.h = size.h; last.more = q.more;
        spot.hidden.forEach(i => hiddenObstacles.add(i));
        placed.push({ click: spot.click, rect: spot.rect, entry: last }); out.push(last);
        break;
      }
      if (q.more > 0 && !q.shown.length) {
        // 一張都放不下：持有者自己圓環外緣的小數字徽章（只碰自己圓環邊）
        const spot = tryPlace(q.holder, 26, 18, 0, true) || tryPlace(q.holder, 26, 18, CARD_GAP, true);
        if (spot) {
          spot.hidden.forEach(i => hiddenObstacles.add(i));
          const entry = { id: null, holder: q.holder.id, x: spot.x, y: spot.y, w: 26, h: 18, more: q.more, badge: true };
          placed.push({ click: spot.click, rect: spot.rect, entry }); out.push(entry);
        }
      }
    });
    out.hiddenObstacles = [...hiddenObstacles];
    return out;
  }
  // 舞台幾何：節點中心/半徑照 CSS（總指揮 21%、Agent 12%、平台工具 10.5% 寬，窄版平台 12.5%）；
  // 名稱框有量到就用量到的（mount 傳入），沒量到用名稱＋狀態＋額外符元的約略大小（圓下方）。
  function stageNodes(snap, W, nameBoxes) {
    const pos = layout(snap);
    return snap.nodes.map(n => {
      const p = pos[n.id], x = p.x / 100 * W, y = p.y / 100 * W;
      const r = (n.kind === 'commander' ? 0.105 : n.kind === 'agent' ? 0.06 : W <= 520 ? 0.0625 : 0.0525) * W;
      // 窄版名稱下方只有名稱一行（狀態/額外符元 CSS 收起），寬版名稱＋狀態＋額外符元
      const name = n.kind === 'commander' ? null
        : (nameBoxes && nameBoxes[n.id]) || { l: x - (n.kind === 'agent' ? 24 : 20), r: x + (n.kind === 'agent' ? 24 : 20),
            t: y + r + 4, b: y + r + 4 + (W <= 520 ? 16 : n.kind === 'agent' ? 44 : 32) };
      return { id: n.id, kind: n.kind, x, y, r, name };
    });
  }
  const holderName = id => (id === 'commander' ? '總指揮' : id === 'dot' ? 'Dot' : id || '—');
  function taskCardHtml(t, holder, pos, i, now) {
    const p = pos[holder] || pos.commander || { x: 50, y: 50 }, tone = taskTone(t, now);
    return '<button type="button" class="ag-tcard tone-' + esc(tone) + '" data-ag="task" data-v="' + esc(t.id) +
      '" data-holder="' + esc(holder) + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) +
      '%;--i:' + i + ';visibility:hidden" aria-label="任務 #' + esc(t.id) + ' ' +
      esc(TASK_LABEL[t.status] || t.status) + '，點看詳情"><b>#' + esc(t.id) + '</b><span>' + esc(TASK_LABEL[t.status] || t.status) + '</span><em class="ag-ttail" hidden></em></button>';
  }
  // 先把未結案小卡和每位持有者的 +N 都渲染出來（藏起來），mount 量到舞台寬與小卡實際大小後
  // 用 placeTaskCards 排位：顯示的定位、放不下的藏起來算進 +N。
  function taskCardsHtml(data, pos, now) {
    const items = taskItems(data);
    if (!items) return '';
    const holders = [...new Set(items.filter(isOpenTask).map(t => (pos[taskHolder(t)] ? taskHolder(t) : 'commander')))];
    return items.filter(isOpenTask).map((t, i) =>
      taskCardHtml(t, pos[taskHolder(t)] ? taskHolder(t) : 'commander', pos, i, now)).join('') +
      holders.map(h => '<span class="ag-tmore" data-holder="' + esc(h) + '" style="visibility:hidden"></span>').join('');
  }
  function placeCards(el, snap, tasks) {
    const stage = el.querySelector('.ag-stage');
    if (!stage || typeof stage.getBoundingClientRect !== 'function') return [];
    const S = stage.getBoundingClientRect(), W = S.width;
    const cards = [...el.querySelectorAll('.ag-tcard')], mores = [...el.querySelectorAll('.ag-tmore')];
    if (!W) { cards.forEach(c => { c.style.visibility = ''; }); return []; }
    const nameBoxes = {};
    el.querySelectorAll('.ag-name').forEach(e => {
      const r = e.getBoundingClientRect();
      if (r.width) nameBoxes[e.getAttribute('data-x')] = { l: r.left - S.left, r: r.right - S.left, t: r.top - S.top, b: r.bottom - S.top };
    });
    // 連線/飛輪標籤是障礙：先把上次收起來的還原、量實際框（窄版 CSS 收起的不算），
    // 排位避不開的標籤這次收起來（hiddenObstacles），小卡優先、不疊畫。
    const chips = [...el.querySelectorAll('.ag-chip, .ag-flychip')];
    chips.forEach(c => { c.style.display = ''; });
    const chipEls = [], obstacles = [];
    chips.forEach(c => {
      const r = c.getBoundingClientRect();
      if (r.width) { chipEls.push(c); obstacles.push({ l: r.left - S.left, r: r.right - S.left, t: r.top - S.top, b: r.bottom - S.top }); }
    });
    const cardById = {};
    cards.forEach(c => { c.style.display = ''; cardById[c.getAttribute('data-v')] = c; });
    const sizeCache = {};
    const sizeOf = (t, more) => {
      const key = t.id + ':' + (more || 0);
      if (sizeCache[key]) return sizeCache[key];
      const c = cardById[String(t.id)];
      let size = { w: 60, h: 20 };
      if (c) {
        const tail = c.querySelector('.ag-ttail');
        if (tail) { tail.textContent = more ? '+' + more : ''; tail.hidden = !more; }
        size = { w: c.offsetWidth || 60, h: c.offsetHeight || 20 };
        if (tail) { tail.textContent = ''; tail.hidden = true; }
      }
      return sizeCache[key] = size;
    };
    const placed = placeTaskCards(taskItems(tasks) || [], stageNodes(snap, W, nameBoxes), W, sizeOf, obstacles);
    (placed.hiddenObstacles || []).forEach(i => { if (chipEls[i]) chipEls[i].style.display = 'none'; });
    cards.forEach(c => {
      const spot = placed.find(p => p.id != null && String(p.id) === c.getAttribute('data-v'));
      if (spot) {
        c.style.left = (spot.x / W * 100).toFixed(2) + '%'; c.style.top = (spot.y / W * 100).toFixed(2) + '%';
        const tail = c.querySelector('.ag-ttail');
        if (tail) { tail.textContent = spot.more ? '+' + spot.more : ''; tail.hidden = !spot.more; }
        c.style.visibility = '';
      } else c.style.display = 'none';
    });
    mores.forEach(m => {
      const spot = placed.find(p => p.badge && p.holder === m.getAttribute('data-holder'));
      if (spot) {
        m.textContent = '+' + spot.more;
        m.style.left = (spot.x / W * 100).toFixed(2) + '%'; m.style.top = (spot.y / W * 100).toFixed(2) + '%';
        m.style.visibility = '';
      } else m.style.visibility = 'hidden';
    });
    return placed;
  }
  function taskRowHtml(t, now) {
    const tone = taskTone(t, now), step = TASK_STEPS.indexOf(t.status === 'blocked' ? 'claimed' : t.status);
    const rail = TASK_STEPS.map((s, i) => '<i class="' + (i < step ? 'done' : i === step ? 'now' : '') + '" title="' + esc(TASK_LABEL[s]) + '"></i>').join('');
    return '<button type="button" class="ag-trow tone-' + esc(tone) + '" data-ag="task" data-v="' + esc(t.id) + '">' +
      '<b class="ag-tid">#' + esc(t.id) + '</b><span class="ag-ttitle">' + esc(t.title) + '</span>' +
      '<span class="ag-tholder">' + esc(holderName(taskHolder(t))) + '</span>' +
      '<span class="ag-tstatus">' + esc(TASK_LABEL[t.status] || t.status) + '</span>' +
      '<span class="ag-trail" aria-hidden="true">' + rail + '</span></button>';
  }
  function taskFlowHtml(data, now) {
    const items = taskItems(data);
    if (!items) return '<section class="ag-tflow"><h3>任務流</h3><p class="ag-empty">登入後可看任務</p></section>';
    const sorted = sortTaskFlow(items, now);
    const open = sorted.filter(isOpenTask), closed = sorted.filter(t => !isOpenTask(t));
    return '<section class="ag-tflow"><div class="ag-tflow-h"><h3>任務流</h3></div>' +
      (open.length ? open.map(t => taskRowHtml(t, now)).join('') : '<p class="ag-empty">目前沒有未結案任務</p>') +
      (closed.length ? '<details class="ag-tclosed"><summary>近 24 小時結案（' + closed.length + '）</summary>' +
        closed.map(t => taskRowHtml(t, now)).join('') + '</details>' : '') + '</section>';
  }
  function taskDetailHtml(t, now) {
    const tone = taskTone(t, now);
    const events = [...(t.events || [])].slice(-5).reverse();
    return head('#' + t.id + ' ' + t.title, '接手：' + holderName(t.claimedBy) + (t.coder ? '・寫程式：' + holderName(t.coder) : '') +
      (t.assigned ? '・指定：' + holderName(t.assigned) : '') + '・優先 ' + (t.priority || 'P2'),
      TASK_LABEL[t.status] || t.status, tone === 'awaiting' ? 'gold' : tone === 'amber' || tone === 'blocked' ? 'warn' : 'ok') +
      '<h4>最近事件</h4>' + (events.length ? '<ol class="ag-feed">' + events.map(e => '<li><time>' + esc(hhmm(e.at)) + '</time>' +
        '<span class="ag-ev">' + esc(TASK_LABEL[e.to] || e.to || '') + '</span><span>' + esc(holderName(e.actor)) +
        (e.note ? '：' + esc(String(e.note).split('\n')[0].slice(0, 120)) : '') + '</span></li>').join('') + '</ol>'
        : '<p class="ag-empty">還沒有事件</p>') +
      '<div class="ag-rels"><a class="ag-rel" href="#tasks">到任務看板看這張卡</a>' +
      '<button type="button" class="ag-rel" data-ag="back">返回</button></div>';
  }

  // ---- 掛載 ------------------------------------------------------------------------------------------
  function html(snap, meta, tasks) {
    const pos = layout(snap);
    const nodes = snap.nodes.map((n, i) => {
      const p = pos[n.id], draw = RENDER[n.kind] || RENDER.generic;
      return '<button type="button" class="ag-node ' + (SHAPE[n.kind] || 'ag-gen') + ' s-' + st(n.status)[1] + '" data-ag="node" data-v="' + esc(n.id) + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%;--d:' + (0.08 * i).toFixed(2) + 's" aria-label="' + esc(aria(n)) + '">' + draw(n, snap) + '</button>' +
        (n.kind !== 'commander' ? '<span class="ag-name nk-' + (n.kind === 'agent' ? 'agent' : 'box') + '" data-x="' + esc(n.id) + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%"><b>' + esc(n.label) + '</b><i class="t-' + st(n.status)[1] + '">' + esc(st(n.status)[0]) + '</i>' + extraTag(n) + '</span>' + extraSpare(n, p) : '');
    }).join('');
    return '<section class="ag" aria-label="Agent 動態">' +
      '<header class="ag-h"><div><p class="ag-kicker">AGENT CONSTELLATION</p><h2>Agent 動態</h2><p class="ag-legend">外環＝每週剩餘用量・紫弧＝復活進度・光條流速＝溝通頻率・衛星＝24 小時工作量・＋億＝額外符元</p></div>' +
      '<p class="ag-asof">資料時間 <b>' + esc(day(snap.asOf) + ' ' + hhmm(snap.asOf)) + '</b>（' + esc(ago(snap.asOf)) + '）<br><small>有變動時 Mac 幾分鐘內送上來，沒變動每小時送一次；畫面每 5 分鐘跟著整頁重讀</small></p></header>' +
      '<div class="ag-body"><div class="ag-stage-wrap"><div class="ag-stage">' +
      '<span class="ag-orbit o2" aria-hidden="true"></span><span class="ag-sweep" aria-hidden="true"></span><span class="ag-orbit fly" aria-hidden="true"></span>' +
      '<svg class="ag-links" viewBox="0 0 100 100" preserveAspectRatio="none">' + linkSvg(snap, pos) + '</svg>' +
      linkChips(snap, pos) + nodes + taskCardsHtml(tasks, pos, Date.now()) +
      flyChip(snap, pos) +
      (taskItems(tasks) ? '<button type="button" class="ag-replay" data-ag="replay">重播</button>' : '') +
      '</div></div><aside class="ag-detail" aria-live="polite"></aside></div>' + taskFlowHtml(tasks, Date.now()) +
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
      .concat([...root.querySelectorAll('.ag-chip, .ag-flychip, .ag-name b, .ag-name i, .ag-tcard, .ag-tmore')].map(e => rect(e, owner(e)))).filter(r => r.w > 0);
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
  function emptyHtml() {
    return '<section class="ag ag-none"><h2>Agent 動態</h2><p>還沒有收到 Agent 動態。Mac 上的收集工具每小時送一次；送到之後這裡會顯示總指揮、Dot、各個 Muse、上架平台與工具的即時狀態。</p></section>';
  }

  // 同一個再點一次＝回總覽；重播例外，每按一次都要播
  const clickAction = (sel, kind, v) => (kind !== 'replay' && sel && sel[0] === kind && sel[1] === v ? 'overview' : 'show');
  // 重播計畫（純函式）：終點＝小卡實際顯示位置（沒顯示就飛到持有者的 +N 尾巴/徽章），
  // 起點＝上一個持有者圓環朝目的地那一側的邊；輪到之前看不見（fill:'both'）。
  function replayPlan(steps, placed, nodes) {
    const byNode = {}; nodes.forEach(n => { byNode[n.id] = n; });
    return (steps || []).map((step, i) => {
      const spot = placed.find(c => c.id === step.id) ||
        placed.find(c => c.holder === step.holder && c.more) ||
        placed.find(c => c.holder === step.holder);
      const holderNode = byNode[step.holder] || nodes[0];
      const to = spot ? { x: spot.x, y: spot.y } : { x: holderNode.x, y: holderNode.y - holderNode.r - 16 };
      const fromNode = byNode[step.fromHolder] || nodes[0];
      const dx = to.x - fromNode.x, dy = to.y - fromNode.y, m = Math.hypot(dx, dy) || 1;
      return { id: step.id, to: step.to, delay: i * 450, duration: 900, fill: 'both',
        from: { x: fromNode.x + dx / m * fromNode.r, y: fromNode.y + dy / m * fromNode.r }, target: to };
    });
  }

  function mount(el, opts) {
    const data = (opts && opts.data) || (window.HubData && window.HubData.agents ? window.HubData.agents() : null);
    const snap = data && data.snapshot;
    if (!snap || !Array.isArray(snap.nodes) || !snap.nodes.length) { el.innerHTML = emptyHtml(); return () => {}; }
    el.innerHTML = html(snap, data.importedAt ? '中樞收到：' + esc(day(data.importedAt) + ' ' + hhmm(data.importedAt)) : '', data.tasks || null);
    const aside = el.querySelector('.ag-detail'), m = byId(snap);
    let sel = null;
    const show = (kind, v) => {
      el.querySelectorAll('.is-sel').forEach(x => x.classList.remove('is-sel'));
      if (kind === 'node' && m[v]) { aside.innerHTML = nodeDetail(snap, m[v]); mark('.ag-node[data-v="' + v + '"]'); }
      else if (kind === 'link' && snap.links[+v]) { aside.innerHTML = linkDetail(snap, snap.links[+v]); mark('.ag-link[data-link="' + (+v) + '"]'); }
      else if (kind === 'fly') { aside.innerHTML = flywheelDetail(snap); mark('.ag-flychip'); }
      else if (kind === 'task') { const t = (taskItems(data.tasks) || []).find(x => String(x.id) === String(v));
        if (t) { aside.innerHTML = taskDetailHtml(t, Date.now()); mark('.ag-tcard[data-v="' + v + '"]'); } else aside.innerHTML = overviewDetail(snap); }
      else if (kind === 'back' || kind === 'replay') { aside.innerHTML = overviewDetail(snap); if (kind === 'replay') replay(); }
      else aside.innerHTML = overviewDetail(snap);
      sel = [kind, v];
    };
    const mark = s => { const x = el.querySelector(s); if (x) x.classList.add('is-sel'); };
    const onClick = e => {
      const t = e.target && e.target.closest ? e.target.closest('[data-ag]') : null;
      if (!t || !el.contains(t)) return;
      const kind = t.getAttribute('data-ag'), v = t.getAttribute('data-v');
      if (clickAction(sel, kind, v) === 'overview') show('overview'); else show(kind, v);
    };
    el.addEventListener('click', onClick);
    show('overview');
    let cardSpots = placeCards(el, snap, data.tasks);
    settle(el);
    // 流動動畫：進頁重播最近 60 分鐘任務事件（小卡沿節點位置飛）；reduced-motion 直接停在終點不飛。
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    function replay() {
      if (reduced) return;
      const stage = el.querySelector('.ag-stage');
      if (!stage || typeof stage.appendChild !== 'function') return;
      const W = stage.clientWidth || 780, nodes = stageNodes(snap, W);
      const steps = replaySteps(taskItems(data.tasks) || [], Date.now()).slice(-24);
      replayPlan(steps, cardSpots, nodes).forEach(step => {
        const card = el.querySelector('.ag-tcard[data-v="' + step.id + '"]');
        const fly = window.document.createElement('span');
        fly.className = 'ag-tfly'; fly.textContent = '#' + step.id;
        fly.style.left = (step.from.x / W * 100).toFixed(2) + '%'; fly.style.top = (step.from.y / W * 100).toFixed(2) + '%';
        fly.style.opacity = '0';
        stage.appendChild(fly);
        const dx = step.target.x - step.from.x, dy = step.target.y - step.from.y;
        if (typeof fly.animate === 'function') {
          fly.animate([{ transform: 'translate(-50%,-50%)', opacity: 0 },
            { transform: 'translate(calc(-50% + ' + dx * 0.6 + 'px), calc(-50% + ' + dy * 0.6 + 'px))', opacity: 1, offset: 0.6 },
            { transform: 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))', opacity: step.to === 'accepted' ? 0 : 1 }],
            { duration: step.duration, delay: step.delay, easing: 'cubic-bezier(.2,.8,.2,1)', fill: step.fill })
            .finished.then(() => fly.remove()).catch(() => fly.remove());
        } else fly.remove();
        if (card) card.classList.add('is-moved');
      });
    }
    replay();
    const onResize = () => { cardSpots = placeCards(el, snap, data.tasks); settle(el); };
    if (typeof window.addEventListener === 'function') window.addEventListener('resize', onResize);
    return () => { el.removeEventListener('click', onClick); if (typeof window.removeEventListener === 'function') window.removeEventListener('resize', onResize); };
  }

  window.HubAgents = { mount, layout, RENDER, STATUS, LINK, flowDur, big, extraOf, taskHolder, taskTone, groupTaskCards, sortTaskFlow, replaySteps, placeTaskCards, stageNodes, taskCardsHtml, taskFlowHtml, taskDetailHtml, pageHtml: html, clickAction, replayPlan };
})();
