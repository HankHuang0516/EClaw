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
  // 星圖上貼在圓旁邊的狀態字：太長的用短的（詳情和朗讀仍是完整的字）
  const CAPTION = { resting: '充電中' };
  // 字要收起來時誰先留：卡住、離線 → 等批准 → 工作中 → 其他
  const TONE_RANK = { bad: 0, warn: 1, ok: 2, rev: 3, gold: 3, dim: 4 };
  // 額外符元（12/14 Hank「把額外剩餘用量資訊也標在中樞Agent 動態裡面」）：有才顯示（沒有額外符元的 Muse 不列這一項）。
  // left 是剩幾個符元，null＝有但讀不到剩多少；每週剩 3% 以下（交接線）還有額外符元時，就是接著用額外符元（同工作總站的判斷）。
  const extraOf = u => (!u || u.extraLeft === undefined ? null
    : { left: u.extraLeft, used: u.extraUsedPct == null ? null : u.extraUsedPct, noExpiry: u.extraNoExpiry === true, out: u.extraLeft === 0, on: u.leftPct <= 3 && u.extraLeft !== 0 });
  const extraShort = x => (x.out ? '額外用完' : '＋' + (x.left == null ? '額外' : big(x.left).replace(' ', '')));
  const extraLine = x => '額外符元 ' + (x.out ? '用完' : x.left == null ? '有（讀不到剩多少）' : big(x.left)) + (x.used ? '（已用 ' + x.used + '%）' : '');
  const usageTone = u => { const x = extraOf(u); return !u ? 'dim' : u.leftPct > 30 ? 'ok' : u.leftPct > 10 ? 'warn' : x && !x.out ? 'rev' : 'bad'; };

  // ---- 版面：從資料算位置與大小（單位都是星圖邊長的百分比，0–100；不看畫面寬度） ----------------
  // Agent 再多也不互相壓到（2026-12-15 回報「Agent 動態沒有 11 以上的 muse」，Muse 會開到 30 個）：
  //   8 個以內一圈、半徑 26，9–13 個一圈、半徑 30（都照舊）；14–20 個還是一圈，圓隨數量縮小到剛好排得下；
  //   21 個以上分內外兩圈（外圈從正上方順時針排前面的，內圈接著排），圓的大小取兩圈都排得下的最大值（最大 10）。
  // Agent 的圓最外只到外圈方塊最靠內的角（R2 − 邊長×√2/2）之內，所以不會碰到平台和工具。
  // 名稱和狀態的位置也在這裡定：8 個以內在圓的正下方（照舊）；9 個以上放在圓朝中心的那一側，
  // 貼著圓（正上下左右的貼邊、斜角的貼角），才不會壓到同一圈的下一個圓。外圈方塊的字在方塊下方，
  // 太靠星圖下緣的改放上方。字會不會壓到東西要量過才知道，那一步在 arrange。
  const GEO = { cmd: 21, agent: 12, two: 10, box: 10.5, r2: 44, gap: 1, clear: 0.5, hub: 1.2, cap: 0.6 };
  function agentRings(n) {
    const edge = GEO.r2 - GEO.box * Math.SQRT1_2 - GEO.clear;
    if (n <= 8) return [{ n, r: 26, d: GEO.agent }];
    if (n <= 13) return [{ n, r: 30, d: GEO.agent }];
    if (n <= 20) { const k = Math.sin(Math.PI / n), d = Math.min(GEO.agent, (2 * edge * k - GEO.gap) / (1 + k)); return [{ n, r: edge - d / 2, d }]; }
    const fits = (r, d) => Math.floor(Math.PI / Math.asin(Math.min(1, (d + GEO.gap) / (2 * r))));
    for (let t = GEO.two * 10; t >= 20; t--) {
      const d = t / 10, rb = edge - d / 2, ra = rb - d - GEO.gap;
      if (ra - d / 2 < GEO.cmd / 2 + GEO.hub) continue;
      const nb = fits(rb, d), na = fits(ra, d);
      if (na + nb < n) continue;
      const outer = Math.max(n - na, Math.min(nb, Math.round(n * rb / (ra + rb))));
      return [{ n: outer, r: rb, d }, { n: n - outer, r: ra, d, turn: 180 / Math.max(1, n - outer) }];
    }
    return [{ n, r: edge - 1, d: 2 }];
  }
  const CAP_SIDES = ['r', 'br', 'b', 'bl', 'l', 'tl', 't', 'tr'];
  // 字貼在圓的哪一側：k 是貼的位置（t＝字在圓下方、b＝上方、l／r＝字的左／右邊貼著圓、tl 等＝字的那個角貼著圓），
  // ox、oy 是斜角時從圓心到那個角的位移
  function capOf(a, d, inward) {
    if (!inward) return { k: 't', ox: 0, oy: 0 };
    const rad = a * Math.PI / 180, reach = d / 2 + GEO.cap;
    return { k: CAP_SIDES[((Math.round(a / 45) % 8) + 8) % 8], ox: -reach * Math.cos(rad), oy: -reach * Math.sin(rad) };
  }
  const stageOf = new WeakMap();
  function layout(snap) {
    const pos = {}, nodes = snap.nodes;
    const core = nodes.filter(n => n.kind === 'commander');
    const inner = nodes.filter(n => n.kind === 'agent');
    const outer = nodes.filter(n => n.kind !== 'commander' && n.kind !== 'agent');
    core.forEach((n, i) => { pos[n.id] = { x: 50 + (i ? (i % 2 ? 9 : -9) : 0), y: 50, a: 0, ring: 0, d: GEO.cmd }; });
    const rings = agentRings(inner.length), R2 = GEO.r2;
    let done = 0;
    rings.forEach(g => {
      inner.slice(done, done + g.n).forEach((n, i) => { const a = -90 + (g.turn || 0) + (360 / Math.max(1, g.n)) * i; pos[n.id] = { ...at(a, g.r, 1), d: g.d, cap: capOf(a, g.d, inner.length > 8) }; });
      done += g.n;
    });
    // 外環：每個平台排在它主力 Agent 的方向附近，其餘（工具、沒主力的平台）補進空隙
    const owner = {};
    snap.links.forEach(l => { if (l.kind === 'assign' && pos[l.from] && owner[l.to] == null) owner[l.to] = pos[l.from].a; });
    const placed = [], free = [];
    outer.forEach(n => (owner[n.id] != null ? placed : free).push(n));
    const slots = Math.max(outer.length, 8), step = 360 / slots, taken = new Set();
    const box = Math.min(GEO.box, (2 * R2 * Math.sin(Math.PI / slots) - GEO.gap) / Math.SQRT2);
    const near = a => { let best = 0, d = 1e9; for (let s = 0; s < slots; s++) { if (taken.has(s)) continue; const sa = -90 + step * s, dd = Math.abs(((a - sa + 540) % 360) - 180); if (dd < d) { d = dd; best = s; } } taken.add(best); return -90 + step * best; };
    const put = (n, a) => { const p = at(a, R2, 2); pos[n.id] = { ...p, d: box, cap: { k: p.y + box / 2 + 3.5 > 100 ? 'b' : 't', ox: 0, oy: 0 } }; };
    placed.forEach(n => put(n, near(owner[n.id])));
    free.forEach(n => put(n, near(90 + 30 * free.indexOf(n))));
    // 星圖要帶的記號（見 hub-agents.css）：9 個以上 is-many、14 個以上 is-tight、兩圈 is-rings2
    stageOf.set(pos, (inner.length > 8 ? ' is-many' : '') + (inner.length > 13 ? ' is-tight' : '') + (rings.length > 1 ? ' is-rings2' : ''));
    return pos;
  }
  function at(a, r, ring) { const rad = a * Math.PI / 180; return { x: 50 + r * Math.cos(rad), y: 50 + r * Math.sin(rad), a, ring }; }
  // 純計算的兩個部分掛在 layout 上，測試直接呼叫（不多佔一個全域名稱）
  layout.rings = agentRings; layout.pick = pickSpots;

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
      '<circle cx="60" cy="60" r="37" class="ag-core t-' + st(n.status)[1] + '"/></svg>' +
      // 圓裡的兩行字（簡稱、每週剩餘）用一般文字疊在圓上：圓縮小時字不跟著縮到看不見（窄畫面只留簡稱）
      '<span class="ag-nt" aria-hidden="true"><b>' + esc(short(n.label)) + '</b><i class="t-' + usageTone(u) + '">' + (u ? u.leftPct + '%' : esc(n.work && n.work.done24h != null ? num(n.work.done24h) : '')) + '</i></span>';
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
      return '<button type="button" class="ag-chip t-' + LINK[l.kind][1] + '" data-ag="link" data-v="' + i + '" data-p="' + (l.kind === 'dispatch' ? 1e6 - Math.min(l.perHour || 0, 9e5) : l.kind === 'assign' ? 1e6 + 1 : 1e6 + 2) + '" style="left:' + x.toFixed(2) + '%;top:' + y.toFixed(2) + '%" aria-label="' + esc(linkName(snap, l)) + '，點看詳情">' + esc(text) + '</button>';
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
  // 誰還能接工作：每個有用量的 Agent 一列，每週剩多少、額外符元剩多少（沒有就寫「沒有」）；點一列看那個 Agent。
  // 還沒讀到用量的 Muse（入職中、分頁還沒開過）也有一列，寫「還沒讀到用量」，這張表才是每個 Muse 都在（12/15）
  function usageTable(agents) {
    const rows = agents.filter(n => n.usage || n.group === 'Muse').map(n => {
      const u = n.usage, x = extraOf(u);
      return '<button type="button" class="ag-use" data-ag="node" data-v="' + esc(n.id) + '"><b>' + esc(n.label) + '</b>' + (u ? '<span class="t-' + usageTone(u) + '">每週 ' + u.leftPct + '%</span>' +
        '<span class="' + (x ? (x.out ? 't-bad' : 't-rev') : 't-dim') + '">' + (x ? esc(extraLine(x).replace('額外符元 ', '額外 ')) + (x.on ? '・正在用' : '') : '額外 沒有') + '</span>'
        : '<span class="t-dim">每週 —</span><span class="t-dim">還沒讀到用量</span>') + '</button>';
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
      // --ag-d：這個節點的直徑（星圖邊長的百分比）；進場動畫一個接一個（--d），節點多的時候縮短間隔，整輪不超過 1.7 秒
      return '<button type="button" class="ag-node ' + (SHAPE[n.kind] || 'ag-gen') + ' s-' + st(n.status)[1] + '" data-ag="node" data-v="' + esc(n.id) + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%;--ag-d:' + p.d.toFixed(2) + ';--d:' + (Math.min(0.08, 1.7 / snap.nodes.length) * i).toFixed(2) + 's" aria-label="' + esc(aria(n)) + '">' + draw(n, snap) + '</button>' +
        (n.kind !== 'commander' ? '<span class="ag-name nk-' + (n.kind === 'agent' ? 'agent' : 'box') + ' c-' + p.cap.k + '" data-x="' + esc(n.id) + '" data-c="' + p.cap.k + '" data-k="' + TONE_RANK[st(n.status)[1]] + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%;--ag-r:' + (p.d / 2).toFixed(2) + 'cqw;--ox:' + p.cap.ox.toFixed(2) + 'cqw;--oy:' + p.cap.oy.toFixed(2) + 'cqw"><b>' + esc(n.label) + '</b><i class="t-' + st(n.status)[1] + '">' + esc(CAPTION[n.status] || st(n.status)[0]) + '</i>' + extraTag(n) + '</span>' + extraSpare(n, p) : '');
    }).join('');
    return '<section class="ag" aria-label="Agent 動態">' +
      '<header class="ag-h"><div><p class="ag-kicker">AGENT CONSTELLATION</p><h2>Agent 動態</h2><p class="ag-legend">外環＝每週剩餘用量・紫弧＝復活進度・光條流速＝溝通頻率・衛星＝24 小時工作量・＋億＝額外符元</p></div>' +
      '<p class="ag-asof">資料時間 <b>' + esc(day(snap.asOf) + ' ' + hhmm(snap.asOf)) + '</b>（' + esc(ago(snap.asOf)) + '）<br><small>有變動時 Mac 幾分鐘內送上來，沒變動每小時送一次；畫面每 5 分鐘跟著整頁重讀</small></p></header>' +
      '<div class="ag-body"><div class="ag-stage-wrap"><div class="ag-stage' + (stageOf.get(pos) || '') + '">' +
      '<span class="ag-orbit o2" aria-hidden="true"></span><span class="ag-sweep" aria-hidden="true"></span><span class="ag-orbit fly" aria-hidden="true"></span>' +
      '<svg class="ag-links" viewBox="0 0 100 100" preserveAspectRatio="none">' + linkSvg(snap, pos) + '</svg>' +
      linkChips(snap, pos) + nodes +
      flyChip(snap, pos) +
      '</div></div><aside class="ag-detail" aria-live="polite"></aside></div>' +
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
    return x ? '<span class="ag-xt ' + extraCls(x) + '" data-x="' + esc(n.id) + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%;--ag-r:' + (p.d / 2).toFixed(2) + 'cqw" aria-hidden="true" hidden>' + esc(extraShort(x)) + '</span>' : '';
  }
  // 星圖上的字量過才留（12/15）：名稱與狀態、連線上的小標籤、「⟳ 飛輪」，會壓到節點、壓到已經留下的字或超出星圖的，
  // 先試別的擺法，都不行就收起來（詳情和總覽裡都還看得到），所以不管有幾個 Agent、畫面多寬，星圖上的東西不會互相蓋住。
  //   Agent 的名稱＋狀態：卡住、等批准的先挑位置；放不下先收名稱（圓裡已經有簡稱），再不行整個收
  //   平台、工具的字：方塊下方 → 上方 → 右邊 → 左邊，用第一個空的
  //   「⟳ 飛輪」：原位（金色軌道上）放不下就移到星圖的角落（左上 → 左下 → 右下，用第一個空的）；它是看飛輪詳情的唯一入口，不收
  //   連線上的小標籤：往來最多的先留
  // 額外符元的標籤接著由 settle 放。節點的位置和大小不在這裡決定（layout 算好的，本來就不相疊）。
  //
  // pickSpots 是其中純計算的部分（不碰畫面）：照順序替每個項目挑第一個放得下的擺法。放得下＝整個在星圖裡，而且離每個不能壓的
  // 東西、每個已經留下的框至少 pad。S：星圖的框（left、top、right、bottom）；fixed：不能壓的東西，圓 {x,y,rad} 或框 {l,t,r,b}；
  // items：每個項目可用的擺法（框，喜歡的排前面；null＝那個擺法沒有東西）。回傳每個項目用第幾個擺法，-1＝都放不下（它不佔位置）。
  function pickSpots(S, fixed, items, pad) {
    const kept = fixed.slice();
    const hits = (a, o) => (o.rad ? Math.hypot(Math.max(a.l, Math.min(o.x, a.r)) - o.x, Math.max(a.t, Math.min(o.y, a.b)) - o.y) < o.rad + pad
      : a.l < o.r + pad && o.l < a.r + pad && a.t < o.b + pad && o.t < a.b + pad);
    const free = a => !!a && a.l >= S.left && a.r <= S.right && a.t >= S.top && a.b <= S.bottom && !kept.some(o => hits(a, o));
    return items.map(spots => { const k = spots.findIndex(free); if (k >= 0) kept.push(spots[k]); return k; });
  }
  const BOX_SIDES = ['t', 'b', 'l', 'r'], FLY_SPOTS = ['', 'at-tl', 'at-bl', 'at-br'];
  function arrange(root, S) {
    const PAD = 1;
    const all = sel => [...root.querySelectorAll(sel)];
    const box = els => {
      const rs = els.map(e => e.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0);
      return rs.length ? { l: Math.min(...rs.map(r => r.left)), t: Math.min(...rs.map(r => r.top)), r: Math.max(...rs.map(r => r.right)), b: Math.max(...rs.map(r => r.bottom)) } : null;
    };
    const words = e => [...e.querySelectorAll('b, i')];
    const sorted = (list, attr) => list.map((e, i) => [Number(e.getAttribute(attr)) || 0, i, e]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
    const agents = sorted(all('.ag-name.nk-agent'), 'data-k'), boxes = all('.ag-name.nk-box'), chips = sorted(all('.ag-chip'), 'data-p'), fly = root.querySelector('.ag-flychip');
    const sideOf = (e, k) => { BOX_SIDES.forEach(c => e.classList.remove('c-' + c)); e.classList.add('c-' + k); };
    const flyTo = k => { FLY_SPOTS.forEach(c => c && fly.classList.remove(c)); if (k) fly.classList.add(k); };
    // 1. 全部回到原樣，再每種擺法整批換、整批量（一個東西的擺法不影響別的東西的位置，所以可以先量完再挑）
    agents.concat(chips).forEach(e => e.classList.remove('is-off', 'no-nm'));
    boxes.forEach(e => e.classList.remove('is-off'));
    // 節點：圓用圓心和半徑，方塊用整個框（進場動畫中的節點還在放大，大小用版面上的，不用畫面上量到的）
    const nodes = all('.ag-node').map(n => {
      const r = n.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2, h = n.offsetWidth / 2;
      return n.classList.contains('ag-plat') ? { l: x - h, t: y - h, r: x + h, b: y + h } : { x, y, rad: h };
    }).filter(o => (o.rad || o.r - o.l) > 0);
    const full = agents.map(e => box(words(e))), chipAt = chips.map(e => box([e]));
    agents.forEach(e => e.classList.add('no-nm'));
    const less = agents.map((e, i) => { const a = box(words(e)); return a && full[i] && a.b - a.t < full[i].b - full[i].t ? a : null; });
    agents.forEach(e => e.classList.remove('no-nm'));
    const sides = boxes.map(e => { const first = e.getAttribute('data-c') || 't'; return [first].concat(BOX_SIDES.filter(k => k !== first)); });
    const boxAt = boxes.map(() => []);
    BOX_SIDES.forEach((_, k) => { boxes.forEach((e, i) => sideOf(e, sides[i][k])); boxes.forEach((e, i) => boxAt[i].push(box(words(e)))); });
    const flyAt = fly ? FLY_SPOTS.map(k => { flyTo(k); return box([fly]); }) : [];
    // 2. 挑：Agent 的字 → 平台與工具的字 → 飛輪；它們都定了之後才輪到連線上的小標籤
    const items = full.map((a, i) => [a, less[i]]).concat(boxAt, fly ? [flyAt] : []);
    const got = pickSpots(S, nodes, items, PAD);
    // 飛輪都放不下時留在左上角（不收），那個位置一樣算佔用
    const flyGot = fly && got[got.length - 1] < 0 ? 1 : fly ? got[got.length - 1] : 0;
    const kept = nodes.concat(items.map((spots, i) => (fly && i === items.length - 1 ? flyAt[flyGot] : spots[got[i]])).filter(Boolean));
    const chipGot = pickSpots(S, kept, chipAt.map(a => [a]), PAD);
    // 3. 照挑的結果擺
    agents.forEach((e, i) => { if (full[i] && got[i]) e.classList.add(got[i] === 1 ? 'no-nm' : 'is-off'); });
    boxes.forEach((e, i) => { const k = got[agents.length + i]; sideOf(e, sides[i][Math.max(k, 0)]); if (k < 0 && boxAt[i].some(Boolean)) e.classList.add('is-off'); });
    if (fly) flyTo(FLY_SPOTS[flyGot]);
    chips.forEach((e, i) => { if (chipAt[i] && chipGot[i] < 0) e.classList.add('is-off'); });
  }
  // 星圖的寬度變了（視窗縮放、捲軸出現）或字型載完（字寬會變）就重排一次；每個掛載點只留一個觀察器
  const watching = new WeakMap();
  let fontsHooked = false, lastRoot = null;
  function watch(root, stage) {
    lastRoot = root;
    const fonts = window.document && window.document.fonts;
    if (!fontsHooked && fonts && typeof fonts.addEventListener === 'function') { fontsHooked = true; fonts.addEventListener('loadingdone', () => { if (lastRoot) settle(lastRoot); }); }
    const had = watching.get(root);
    if (had && had.stage === stage) return;
    if (had) had.observer.disconnect();
    if (typeof window.ResizeObserver !== 'function') { watching.delete(root); return; }
    let width = stage.getBoundingClientRect().width;
    const observer = new window.ResizeObserver(() => {
      if (stage.isConnected === false) { observer.disconnect(); if ((watching.get(root) || {}).stage === stage) watching.delete(root); return; }
      const w = stage.getBoundingClientRect().width;
      if (Math.abs(w - width) < 0.5) return;
      width = w; settle(root);
    });
    observer.observe(stage);
    watching.set(root, { stage, observer });
  }
  // 額外符元的標籤擺在不壓到東西的地方（12/14）：先放名稱下方；那裡壓到節點、連線標籤或別的名稱時，依序試圓環朝中心的那側、
  // 上方、外側，用第一個空的；都不空就不畫在星圖上（總覽的用量表一定有）。窄畫面（≤520px）星圖不畫這些標籤。
  // 字的大小固定、畫面按比例縮放，所以掛載和視窗寬度改變時各量一次。
  // 節點掛載時還在放大的動畫裡，它們的範圍用位置和大小算，不用畫面上量到的。
  function settle(root) {
    const stage = root.querySelector('.ag-stage');
    if (!stage || typeof stage.getBoundingClientRect !== 'function') return;
    const S = stage.getBoundingClientRect();
    watch(root, stage);
    if (!S.width) return;
    arrange(root, S);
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
        // beside the ring it may not sit on its own name either (the name is on the ring's inner side when there are many)
        const side = sides.find(c => { t.classList.remove('s-l', 's-r', 's-u'); t.classList.add(c); return free(rect(t), ''); });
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
    settle(el);
    const onResize = () => settle(el);
    if (typeof window.addEventListener === 'function') window.addEventListener('resize', onResize);
    return () => { el.removeEventListener('click', onClick); if (typeof window.removeEventListener === 'function') window.removeEventListener('resize', onResize); };
  }

  window.HubAgents = { mount, layout, RENDER, STATUS, LINK, flowDur, big, extraOf };
})();
