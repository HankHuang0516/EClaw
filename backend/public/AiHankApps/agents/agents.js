/* 公開版 Agent 動態（Hank 2026-12-15「把Agent動態移到APP作品集的層級並公開展示，不洩漏任何私密信息」）。
   畫風沿用中樞的「指揮星系」：總指揮在中心，Agent 在內環，上架平台與工具在外環，光條流速＝每小時往來次數。
   這一頁是自己的一份（中樞的 hub-agents.js 不動），拿掉了右側明細和看板連結：只畫公開端點給的代號、狀態、連線和次數；
   總攬四個數字和值班 holder 跟中樞同一份（看板 #131：端點的 overview/holder，中樞總覽同一套算法，holder 合併成
   正中間一個圓，同 #130；用量和 24 小時上架不進這一頁），
   最近動態是固定句型（名稱和數字），每種語言都由 kind、who、to、n、m 自己組。
   讀取：/api/aihankapps/agents/public，一分鐘最多一次；分頁看不到時不讀，回到畫面、離上次超過一分鐘才讀。 */
(function (window, document) {
  'use strict';

  const API = '/api/aihankapps/agents/public';
  const GAP = 60000, TICK = 15000, MINUTE = 60000;
  const I = window.AgentsI18n;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // 狀態 → 色票（agents.css 的 --pa-*）。圖例（index.html 的 .pa-legend）每一格就是一種色票，列出用這個色票的所有狀態；
  // 離線（off）跟卡住分開：灰藍虛線框，不是紅色（總指揮 2026-12-15 驗收：外人分不出紅色是卡住還是離線）。
  // 字要收起來時誰先留：卡住、異常 → 等核准、離線 → 工作中 → 其他
  const TONE = { working: 'ok', idle: 'dim', waiting: 'warn', stuck: 'bad', offline: 'off', standby: 'rev', resting: 'rev', ok: 'ok', warn: 'warn', crit: 'bad', unknown: 'dim' };
  const RANK = { bad: 0, warn: 1, off: 1, ok: 2, rev: 3, dim: 4 };
  const LINK_TONE = { dispatch: 'ok', assign: 'gold', standby: 'rev', verify: 'ok', approve: 'dim', report: 'gold' };
  const EVENT_TONE = { listed: 'ok', verified: 'ok', merged: 'ok', done: 'ok', failed: 'warn', skipped: 'dim', stuck: 'bad', dispatch: 'rev', ack: 'rev', joined: 'rev', repaired: 'dim' };
  const tone = s => TONE[s] || 'dim';
  const status = s => I.t('agents_public_st_' + (TONE[s] ? s : 'unknown'));

  // 名稱：總指揮、平台（露天、蝦皮、旋轉拍賣）和工具照語言；Dot、Muse N、FB、Threads、Dcard 照原樣
  const LOCAL = { commander: 'name_commander', 'p-ruten': 'name_ruten', 'p-shopee': 'name_shopee', 'p-carousell': 'name_carousell', 't-console': 'name_tool_console', 't-verifier': 'name_tool_verifier' };
  function nameOf(node) {
    if (!node) return '';
    const key = LOCAL[node.id] || (/^platform-\d+$/.test(node.id) ? 'name_platform' : /^tool-\d+$/.test(node.id) ? 'name_tool' : /^agent-\d+$/.test(node.id) ? 'name_agent' : null);
    return key ? I.t('agents_public_' + key) : node.name;
  }
  const shortOf = node => (node.id === 'dot' ? 'Dot' : /^muse-\d+$/.test(node.id) ? 'M' + node.id.slice(5) : nameOf(node).slice(0, 3));

  // 一則動態 → 這個語言的句子（只用 kind、名稱和數字；對不上句型的不顯示）
  const SAY = { listed: 'ev_listed', skipped: 'ev_skipped', verified: 'ev_verified', failed: 'ev_failed', merged: 'ev_merged', dispatch: 'ev_dispatch', done: 'ev_done', stuck: 'ev_stuck', ack: 'ev_ack', joined: 'ev_joined', repaired: 'ev_repaired' };
  function sentence(e, byId) {
    if (!e || !SAY[e.kind]) return '';
    const key = e.kind === 'listed' && !e.who ? 'ev_listed_plain' : SAY[e.kind];
    // 阿拉伯文由右往左：拉丁字母的名稱（Muse 5、FB）隔離起來，才不會跟旁邊的數字黏在一起
    const own = I.locale === 'ar' ? s => (s ? '\u2068' + s + '\u2069' : s) : s => s;
    return I.sentence('agents_public_' + key, { who: own(nameOf(byId[e.who])), to: own(nameOf(byId[e.to])), n: e.n, m: e.m });
  }

  // 時間：一小時內寫「幾分鐘前」，再早的寫到分鐘（看的人自己的時區）
  function when(t, now) {
    if (!t) return '—';
    const m = Math.floor((now - t) / MINUTE);
    if (m < 1) return I.t('agents_public_ago_now');
    if (m < 60) return I.t('agents_public_ago_min', { n: m });
    if (m < 6 * 60) return I.t('agents_public_ago_hour', { n: Math.floor(m / 60) });
    const lang = I.locale === 'zh-TW' ? 'zh-Hant-TW' : I.locale;
    try { return new Intl.DateTimeFormat(lang, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(t)); } catch (_e) { return new Date(t).toISOString().slice(5, 16).replace('T', ' '); }
  }

  // ---- 版面（星圖邊長的百分比，0–100；跟中樞同一套算法，Agent 再多也不互相壓到） ---------------------------------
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
  function capOf(a, d, inward) {
    if (!inward) return { k: 't', ox: 0, oy: 0 };
    const rad = a * Math.PI / 180, reach = d / 2 + GEO.cap;
    return { k: CAP_SIDES[((Math.round(a / 45) % 8) + 8) % 8], ox: -reach * Math.cos(rad), oy: -reach * Math.sin(rad) };
  }
  const at = (a, r) => { const rad = a * Math.PI / 180; return { x: 50 + r * Math.cos(rad), y: 50 + r * Math.sin(rad), a }; };
  function layout(snap) {
    const pos = {}, nodes = snap.nodes;
    const inner = nodes.filter(n => n.kind === 'agent'), outer = nodes.filter(n => n.kind === 'platform' || n.kind === 'tool');
    const rings = agentRings(inner.length);
    // 窄的星圖上總指揮的圓放大（字才放得下），大到離最內圈的 Agent 還有 2% 為止，最多 30%
    const inside = Math.min(...rings.map(g => g.r - g.d / 2));
    const roomy = clamp(2 * (inside - 2), GEO.cmd, 30);
    nodes.filter(n => n.kind === 'commander').forEach(n => { pos[n.id] = { x: 50, y: 50, a: 0, d: GEO.cmd, dn: inner.length ? roomy : 30 }; });
    let done = 0;
    rings.forEach(g => {
      inner.slice(done, done + g.n).forEach((n, i) => { const a = -90 + (g.turn || 0) + (360 / Math.max(1, g.n)) * i; pos[n.id] = { ...at(a, g.r), d: g.d, cap: capOf(a, g.d, inner.length > 8) }; });
      done += g.n;
    });
    // 外環：平台排在它主力 Agent 的方向附近，工具和沒有主力的平台補進空位
    const owner = {};
    snap.links.forEach(l => { if (l.kind === 'assign' && pos[l.from] && owner[l.to] == null) owner[l.to] = pos[l.from].a; });
    const slots = Math.max(outer.length, 8), step = 360 / slots, taken = new Set();
    const box = Math.min(GEO.box, (2 * GEO.r2 * Math.sin(Math.PI / slots) - GEO.gap) / Math.SQRT2);
    const near = a => { let best = 0, dd = 1e9; for (let s = 0; s < slots; s++) { if (taken.has(s)) continue; const sa = -90 + step * s, x = Math.abs(((a - sa + 540) % 360) - 180); if (x < dd) { dd = x; best = s; } } taken.add(best); return -90 + step * best; };
    const put = (n, a) => { const p = at(a, GEO.r2); pos[n.id] = { ...p, d: box, cap: { k: p.y + box / 2 + 3.5 > 100 ? 'b' : 't', ox: 0, oy: 0 } }; };
    const free = [];
    outer.forEach(n => (owner[n.id] != null ? put(n, near(owner[n.id])) : free.push(n)));
    free.forEach((n, i) => put(n, near(90 + 30 * i)));
    // 值班 holder 與總指揮合併成正中間一個圓（#130，中樞同一畫法）：holder 移到中心、總指揮併入不另畫；
    // holder 空席/不在清單/沒有總指揮節點：維持原版面（總指揮在中心）。
    const hn = snap.holder && nodes.find(n => n.id === snap.holder && n.kind === 'agent');
    const cn = nodes.find(n => n.kind === 'commander');
    if (hn && cn && pos[hn.id] && pos[cn.id]) {
      pos[hn.id] = { x: 50, y: 50, a: 0, d: GEO.cmd, dn: inner.length ? roomy : 30, holder: true, merged: true };
      pos[cn.id] = { x: 50, y: 50, a: 0, d: GEO.cmd, mergedInto: hn.id };
      pos.centerHolder = hn.id;
    }
    pos.__stage = (inner.length > 8 ? ' is-many' : '') + (inner.length > 13 ? ' is-tight' : '') + (rings.length > 1 ? ' is-rings2' : '');
    return pos;
  }

  // ---- 畫 -----------------------------------------------------------------------------------------------------
  const flowDur = ph => (ph > 0 ? clamp(4 / (1 + Math.log2(1 + ph)), 0.5, 4).toFixed(2) + 's' : null);
  const GLYPH = {
    platform: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5 5.6 4h12.8L20 9.5M4 9.5h16M4 9.5v10h16v-10M9.5 19.5v-5h5v5"/></svg>',
    tool: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/></svg>'
  };
  function stageHtml(snap) {
    const pos = layout(snap), byId = {};
    snap.nodes.forEach(n => { byId[n.id] = n; });
    const working = snap.nodes.filter(n => n.kind === 'agent' && n.status === 'working').length;
    const lines = snap.links.map(l => {
      const a = pos[l.from], b = pos[l.to];
      if (!a || !b) return '';
      const dur = flowDur(l.perHour || 0);
      return '<line x1="' + a.x.toFixed(2) + '" y1="' + a.y.toFixed(2) + '" x2="' + b.x.toFixed(2) + '" y2="' + b.y.toFixed(2) + '" class="pa-ln k-' + esc(l.kind) + ' t-' + (LINK_TONE[l.kind] || 'dim') + (dur ? ' flow" style="animation-duration:' + dur : '') + '"/>';
    }).join('');
    const chips = snap.links.map(l => {
      const a = pos[l.from], b = pos[l.to];
      if (!a || !b || l.kind !== 'dispatch' || !(l.perHour > 0)) return '';
      const x = a.x + (b.x - a.x) * 0.45, y = a.y + (b.y - a.y) * 0.45;
      return '<span class="pa-chip" data-p="' + l.perHour + '" style="left:' + x.toFixed(2) + '%;top:' + y.toFixed(2) + '%">' + esc(I.t('agents_public_per_hour', { n: l.perHour })) + '</span>';
    }).join('');
    const nodes = snap.nodes.map((n, i) => {
      const p = pos[n.id];
      if (!p || p.mergedInto) return '';
      const t = tone(n.status), style = 'left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%;--pa-d:' + p.d.toFixed(2) + (p.dn ? ';--pa-dn:' + p.dn.toFixed(2) : '') + ';--i:' + (Math.min(0.08, 1.6 / snap.nodes.length) * i).toFixed(2) + 's';
      if (n.kind === 'commander' || p.holder) {
        // 合併圓（#130）：holder 的代號＋總指揮，一個圓；沒有 holder 時就是總指揮自己的圓
        const title = p.holder ? nameOf(n) + '・' + I.t('agents_public_name_commander') : nameOf(n);
        return '<div class="pa-node pa-cmd' + (p.holder ? ' is-holder' : '') + '" style="' + style + '"><span class="pa-radar"></span><b>' + esc(title) + '</b><span class="pa-cmd-s">' + esc(I.t('agents_public_commander_sub', { n: working })) + '</span></div>';
      }
      const shape = n.kind === 'agent' ? 'pa-agent' : n.kind === 'platform' ? 'pa-plat' : 'pa-tool';
      const inside = n.kind === 'agent' ? '<span class="pa-ping' + (n.status === 'working' ? ' on' : '') + '"></span><b class="pa-short">' + esc(shortOf(n)) + '</b>' : (GLYPH[n.kind] || '');
      // 平台、工具的狀態只在要留意或異常時寫出來（正常的不多一行字）
      const cap = n.kind === 'agent' ? 'agent' : 'box', said = n.kind === 'agent' || t === 'warn' || t === 'bad';
      return '<div class="pa-node ' + shape + ' s-' + t + '" style="' + style + '">' + inside + '</div>' +
        '<span class="pa-name nk-' + cap + ' c-' + p.cap.k + '" data-c="' + p.cap.k + '" data-k="' + RANK[t] + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%;--pa-r:' + (p.d / 2).toFixed(2) + 'cqw;--ox:' + p.cap.ox.toFixed(2) + 'cqw;--oy:' + p.cap.oy.toFixed(2) + 'cqw"><b>' + esc(nameOf(n)) + '</b>' + (said ? '<i class="t-' + t + '">' + esc(status(n.status)) + '</i>' : '') + '</span>';
    }).join('');
    return '<div class="pa-stage' + pos.__stage + '" aria-hidden="true"><span class="pa-orbit o2"></span><span class="pa-sweep"></span>' +
      '<svg class="pa-links" viewBox="0 0 100 100" preserveAspectRatio="none">' + lines + '</svg>' + chips + nodes + '</div>';
  }
  function membersHtml(snap) {
    return snap.nodes.map(n => '<li>' + esc(nameOf(n)) + (snap.holder === n.id ? '・' + esc(I.t('agents_public_name_commander')) : '') + '：' + esc(status(n.status)) + (n.perHour != null ? '，' + esc(I.t('agents_public_per_hour', { n: n.perHour })) : '') + '</li>').join('');
  }
  // 總攬（#131）：跟中樞總覽同一組四個數字——Agent 總數、工作中、等核准、卡住／離線。數字以端點算好的
  // overview 為準（同一份資料、同一套算法）；端點還沒給（舊快取）時照同一規則自己數，不顯示假數字。
  function overviewOf(snap) {
    const o = snap.overview;
    if (o && ['agents', 'working', 'waiting', 'stuck'].every(k => typeof o[k] === 'number')) return o;
    const c = { agents: 0, working: 0, waiting: 0, stuck: 0 };
    (snap.nodes || []).forEach(n => {
      if (n.kind !== 'agent') return;
      c.agents++;
      if (n.status === 'working') c.working++;
      else if (n.status === 'waiting') c.waiting++;
      else if (n.status === 'stuck' || n.status === 'offline') c.stuck++;
    });
    return c;
  }
  function overviewHtml(snap) {
    const o = overviewOf(snap);
    const stat = (label, n) => '<span class="pa-stat"><b>' + esc(n) + '</b><span>' + esc(label) + '</span></span>';
    return stat(I.t('agents_public_name_agent'), o.agents) + stat(I.t('agents_public_st_working'), o.working) +
      stat(I.t('agents_public_st_waiting'), o.waiting) +
      stat(I.t('agents_public_st_stuck') + '／' + I.t('agents_public_st_offline'), o.stuck);
  }
  function feedHtml(snap, now) {
    const byId = {};
    snap.nodes.forEach(n => { byId[n.id] = n; });
    const rows = (snap.events || []).map(e => ({ e, s: sentence(e, byId) })).filter(x => x.s);
    if (!rows.length) return '<li class="pa-feed-empty">' + esc(I.t('agents_public_feed_empty')) + '</li>';
    return rows.map(({ e, s }) => '<li><span class="pa-ev t-' + (EVENT_TONE[e.kind] || 'dim') + '" aria-hidden="true"></span><span class="pa-ev-text">' + esc(s) + '</span><time datetime="' + new Date(e.at).toISOString() + '">' + esc(when(e.at, now)) + '</time></li>').join('');
  }

  // ---- 星圖上的字量過才留：會壓到節點、壓到別的字或離星圖邊不到 6px 的，先換擺法，都不行就收起來 -----------------------
  // pickSpots：照順序替每個項目挑第一個放得下的擺法（整個在框裡，離每個不能壓的東西、已經留下的框至少 pad）；-1＝都放不下。
  function pickSpots(S, fixed, items, pad) {
    const kept = fixed.slice();
    const hits = (a, o) => (o.rad ? Math.hypot(Math.max(a.l, Math.min(o.x, a.r)) - o.x, Math.max(a.t, Math.min(o.y, a.b)) - o.y) < o.rad + pad
      : a.l < o.r + pad && o.l < a.r + pad && a.t < o.b + pad && o.t < a.b + pad);
    const free = a => !!a && a.l >= S.left && a.r <= S.right && a.t >= S.top && a.b <= S.bottom && !kept.some(o => hits(a, o));
    return items.map(spots => { const k = spots.findIndex(free); if (k >= 0) kept.push(spots[k]); return k; });
  }
  // 圓裡的字離圓框至少 6px（進場動畫還在縮放時，用實際寬度和版面寬度的比例換算）
  function fitsCircle(node, texts) {
    const box = node.getBoundingClientRect(), k = box.width / node.offsetWidth, x = (box.left + box.right) / 2, y = (box.top + box.bottom) / 2;
    const room = (node.clientWidth / 2 - 6) * k;
    return Array.prototype.every.call(texts, e => Array.prototype.every.call(e.childNodes, n => {
      if (n.nodeType !== 3) return true;
      const range = document.createRange(); range.selectNodeContents(n);
      return Array.prototype.every.call(range.getClientRects(), q => !q.width || Math.max(Math.hypot(q.left - x, q.top - y), Math.hypot(q.right - x, q.top - y), Math.hypot(q.left - x, q.bottom - y), Math.hypot(q.right - x, q.bottom - y)) <= room);
    }));
  }
  // 放不下就一次縮 1px：總指揮的名字最小 9px，還放不下就收起第二行；Agent 圓裡的簡稱一起縮（大小一致），最小 7px，還放不下就不寫
  function fitText(stage) {
    const cmd = stage.querySelector('.pa-cmd'), name = cmd && cmd.querySelector('b');
    if (name && cmd.offsetWidth) {
      const texts = cmd.querySelectorAll('b, .pa-cmd-s');
      name.style.fontSize = ''; name.style.letterSpacing = ''; cmd.classList.remove('no-sub');
      if (!fitsCircle(cmd, texts)) {
        name.style.letterSpacing = '0';
        for (let size = Math.floor(parseFloat(window.getComputedStyle(name).fontSize)); !fitsCircle(cmd, texts) && size >= 9; size--) name.style.fontSize = size + 'px';
        if (!fitsCircle(cmd, texts)) cmd.classList.add('no-sub');
      }
    }
    const agents = Array.prototype.slice.call(stage.querySelectorAll('.pa-agent')).filter(a => a.offsetWidth);
    const first = stage.querySelector('.pa-short');
    stage.style.removeProperty('--pa-sfs'); stage.classList.remove('no-short');
    const ok = () => agents.every(a => fitsCircle(a, a.querySelectorAll('.pa-short')));
    if (!first || ok()) return;
    for (let size = Math.floor(parseFloat(window.getComputedStyle(first).fontSize)) - 1; size >= 7; size--) { stage.style.setProperty('--pa-sfs', size + 'px'); if (ok()) return; }
    stage.classList.add('no-short');
  }
  // 平台、工具的名稱：下、上、右、左，再來是靠邊的節點用的「下方靠左／靠右、上方靠左／靠右」
  const BOX_SIDES = ['t', 'b', 'l', 'r', 'ts', 'te', 'bs', 'be'];
  function arrange(stage) {
    if (!stage || typeof stage.getBoundingClientRect !== 'function') return;
    const R = stage.getBoundingClientRect();
    if (!R.width) return;
    fitText(stage);
    // 字可以超出星圖、伸進深色卡的內距，但離深色卡的邊至少 6px
    const F = (stage.closest && stage.closest('.pa-dark') || stage).getBoundingClientRect();
    const EDGE = 6, PAD = 2, S = { left: F.left + EDGE, top: F.top + EDGE, right: F.right - EDGE, bottom: F.bottom - EDGE };
    const all = sel => Array.prototype.slice.call(stage.querySelectorAll(sel));
    const box = els => {
      const rs = els.map(e => e.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0);
      return rs.length ? { l: Math.min.apply(null, rs.map(r => r.left)), t: Math.min.apply(null, rs.map(r => r.top)), r: Math.max.apply(null, rs.map(r => r.right)), b: Math.max.apply(null, rs.map(r => r.bottom)) } : null;
    };
    const words = e => Array.prototype.slice.call(e.querySelectorAll('b, i'));
    const agents = all('.pa-name.nk-agent').map((e, i) => [Number(e.getAttribute('data-k')) || 0, i, e]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
    const boxes = all('.pa-name.nk-box');
    const chips = all('.pa-chip').sort((a, b) => Number(b.getAttribute('data-p')) - Number(a.getAttribute('data-p')));
    const sideOf = (e, k) => { BOX_SIDES.forEach(c => e.classList.remove('c-' + c)); e.classList.add('c-' + k); };
    agents.concat(chips).forEach(e => e.classList.remove('is-off', 'no-nm'));
    boxes.forEach(e => e.classList.remove('is-off', 'no-st'));
    // 節點：圓用圓心和半徑，方塊用整個框（進場動畫還在放大，大小用版面上的寬度）
    const fixed = all('.pa-node').map(n => {
      const r = n.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2, h = n.offsetWidth / 2;
      return n.classList.contains('pa-plat') ? { l: x - h, t: y - h, r: x + h, b: y + h } : { x, y, rad: h };
    }).filter(o => (o.rad || o.r - o.l) > 0);
    // Agent：名稱＋狀態 → 只有狀態（圓裡有簡稱）；平台、工具：八種擺法 × 名稱＋狀態 → 只有名稱
    const full = agents.map(e => box(words(e)));
    agents.forEach(e => e.classList.add('no-nm'));
    const less = agents.map(e => box(words(e)));
    agents.forEach(e => e.classList.remove('no-nm'));
    const sides = boxes.map(e => { const first = e.getAttribute('data-c') || 't'; return [first].concat(BOX_SIDES.filter(k => k !== first)); });
    const boxAt = boxes.map(() => []);
    [false, true].forEach(short => {
      boxes.forEach(e => e.classList.toggle('no-st', short));
      BOX_SIDES.forEach((_, k) => { boxes.forEach((e, i) => sideOf(e, sides[i][k])); boxes.forEach((e, i) => boxAt[i].push(box(words(e)))); });
    });
    boxes.forEach(e => e.classList.remove('no-st'));
    const items = full.map((a, i) => [a, less[i]]).concat(boxAt);
    const got = pickSpots(S, fixed, items, PAD);
    const kept = fixed.concat(items.map((spots, i) => spots[got[i]]).filter(Boolean));
    const chipGot = pickSpots(S, kept, chips.map(e => [box([e])]), PAD);
    agents.forEach((e, i) => { if (got[i] === 1) e.classList.add('no-nm'); else if (got[i] < 0) e.classList.add('is-off'); });
    boxes.forEach((e, i) => {
      const k = got[agents.length + i];
      if (k < 0) { e.classList.add('is-off'); sideOf(e, sides[i][0]); return; }
      sideOf(e, sides[i][k % BOX_SIDES.length]);
      if (k >= BOX_SIDES.length) e.classList.add('no-st');
    });
    chips.forEach((e, i) => { if (chipGot[i] < 0) e.classList.add('is-off'); });
  }

  // ---- 讀取與更新 ---------------------------------------------------------------------------------------------
  function start(opts) {
    const o = opts || {};
    const fetchImpl = o.fetch || window.fetch.bind(window), now = o.now || Date.now, every = o.setInterval || window.setInterval.bind(window);
    const $ = id => document.getElementById(id);
    const els = { stage: $('pa-stage'), members: $('pa-members'), feed: $('pa-feed'), asof: $('pa-asof'), language: $('pa-language'), overview: $('pa-overview') };
    let data = null, last = -Infinity, busy = false, failed = false, observed = null;
    const hidden = () => document.visibilityState === 'hidden';
    function showStatus() {
      if (!els.asof) return;
      els.asof.textContent = failed && !data ? I.t('agents_public_error') : !data ? I.t('agents_public_loading')
        : !data.asOf ? I.t('agents_public_empty') : I.t('agents_public_asof', { time: when(data.asOf, now()) }) + (failed ? '・' + I.t('agents_public_error') : '');
    }
    function render() {
      I.apply();
      showStatus();
      if (!data) return;
      const snap = { nodes: data.nodes || [], links: data.links || [], events: data.events || [], holder: data.holder || null, overview: data.overview || null };
      if (els.stage) {
        els.stage.innerHTML = snap.nodes.length ? stageHtml(snap) : '<p class="pa-none">' + esc(I.t('agents_public_empty')) + '</p>';
        const stage = els.stage.querySelector ? els.stage.querySelector('.pa-stage') : null;
        arrange(stage);
        if (stage && typeof window.ResizeObserver === 'function') {
          if (observed) observed.disconnect();
          let width = stage.getBoundingClientRect().width;
          observed = new window.ResizeObserver(() => { const w = stage.getBoundingClientRect().width; if (Math.abs(w - width) >= 0.5) { width = w; arrange(stage); } });
          observed.observe(stage);
        }
      }
      if (els.overview) els.overview.innerHTML = snap.nodes.length ? overviewHtml(snap) : '';
      if (els.members) els.members.innerHTML = membersHtml(snap);
      if (els.feed) els.feed.innerHTML = feedHtml(snap, now());
    }
    function load() {
      busy = true; last = now();
      return Promise.resolve().then(() => fetchImpl(API, { credentials: 'omit', headers: { Accept: 'application/json' } }))
        .then(r => (r && r.ok ? r.json() : Promise.reject(new Error('HTTP ' + (r && r.status)))))
        .then(body => { if (!body || body.success !== true || !Array.isArray(body.nodes)) throw new Error('BAD_BODY'); data = body; failed = false; render(); })
        .catch(() => { failed = true; showStatus(); })
        .then(() => { busy = false; });
    }
    // 每 15 秒看一次：看得到、離上次讀超過一分鐘才讀；沒讀的時候只更新「幾分鐘前」
    function tick() {
      if (hidden()) return null;
      if (!busy && now() - last >= GAP) return load();
      if (data) { showStatus(); if (els.feed) els.feed.innerHTML = feedHtml({ nodes: data.nodes || [], events: data.events || [] }, now()); }
      return null;
    }
    if (els.language) {
      els.language.value = I.locale;
      els.language.addEventListener('change', () => { I.setLocale(els.language.value); render(); });
    }
    I.apply();
    showStatus();
    document.addEventListener('visibilitychange', tick);
    if (document.fonts && typeof document.fonts.addEventListener === 'function') document.fonts.addEventListener('loadingdone', () => arrange(els.stage && els.stage.querySelector ? els.stage.querySelector('.pa-stage') : null));
    every(tick, TICK);
    return { tick, first: tick() };
  }

  window.PublicAgents = { API, GAP, TONE, layout, agentRings, pickSpots, sentence, nameOf, when, stageHtml, overviewOf, overviewHtml, feedHtml, start };
  // ?lang=en 這類網址直接用那個語言（給分享連結和截圖）
  const wanted = /[?&]lang=([A-Za-z-]{2,5})/.exec(window.location && window.location.search || '');
  if (wanted) I.setLocale(wanted[1]);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => start()); else start();
})(window, document);
