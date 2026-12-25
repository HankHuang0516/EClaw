/* global window, localStorage */
/* Weesh（Wishlist.ai）的代問紀錄（Hank 2026-11-30「能把全部代問的對話紀錄放到中樞 做一個智慧表格」）。
   代問是買家在 Wishlist 對一則外部來源（FB 社團原貼文、旋轉拍賣）發問，我們用粉絲專頁在原貼文公開留言，再把賣家的回覆轉給買家。
   資料是收集工具每小時在 Wishlist 自己的容器裡唯讀讀出的事實：一間代問房一個 wlRelay…，加一個 wlRelayMeta；
   d 是這台 Mac 上代問工具的紀錄（誰核准、為什麼略過、實際留言的文字）。這裡把它們排成可搜尋、篩選、排序的表格，點一列看整段對話。
   買家的 QA 標記和帳戶智慧數據庫共用同一份（localStorage hub.ws.qa，以帳戶代號記）。版面沿用 hub.css 的 .th-*，對話串用 .rl-*。 */
(function () {
  'use strict';
  const MIN = 60000, HOUR = 3600000, DAY = 86400000;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = new Intl.NumberFormat('zh-TW');
  const int = v => (v == null ? '—' : nf.format(v));
  const pct = (a, b) => (b ? Math.round(a / b * 100) : 0);
  const span = ms => (ms < HOUR ? Math.max(1, Math.round(ms / MIN)) + ' 分鐘' : ms < DAY ? Math.round(ms / HOUR) + ' 小時' : ms < 60 * DAY ? Math.round(ms / DAY) + ' 天' : Math.round(ms / (30 * DAY)) + ' 個月');
  const ago = t => (t ? span(Math.max(0, Date.now() - t)) + '前' : '—');
  const when = t => (t ? new Date(t).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 存不了就不存 */ } }
  };
  // 代問身分：FB 的兩個粉絲專頁，或 2026-11-30 起在露天、Dcard、旋轉拍賣、蝦皮用該平台已登入的帳號
  const PAGE = { wishlist: 'Wishlist.AI', twopigs: '兩隻小豬', ruten: '露天帳號', dcard: 'Dcard 帳號', carousell: '旋轉拍賣帳號', shopee: '蝦皮帳號' };
  const ASKED = { ruten: '在商品問與答提問', dcard: '在原文留言', carousell: '用聊聊私訊賣家', shopee: '用聊聊私訊賣家' };
  const asked = key => ASKED[key] || '在原貼文留言';
  // 只開公開的原貼文或商品頁：FB 社團、旋轉拍賣、露天、Dcard、蝦皮
  const safeUrl = u => (typeof u === 'string' && /^https:\/\/(www\.facebook\.com|tw\.carousell\.com|www\.ruten\.com\.tw|www\.dcard\.tw|shopee\.tw)\/[^\s"'<>]*$/.test(u) ? u : null);
  const SOURCE = { 'tw.carousell.com': '旋轉拍賣', 'www.ruten.com.tw': '露天', 'www.dcard.tw': 'Dcard', 'shopee.tw': '蝦皮' };
  const sourceName = u => (!u ? '' : SOURCE[u.split('/')[2]] || 'FB 社團');

  // 狀態：一間代問房現在停在哪裡（同一套規則畫表格、篩選與洞察）
  const STATUSES = [
    ['review', '需要檢查', 'var(--crit)'], ['approval', '等待核准', 'var(--warn)'], ['sending', '已核准，等送出', 'var(--s4)'], ['waiting', '等賣家回覆', 'var(--s1)'],
    ['replied', '賣家已回覆', 'var(--s3)'], ['drafting', '買家還沒送出', 'var(--s7)'], ['opened', '只開了代問房', 'var(--line-2)'], ['cancelled', '買家已取消', 'var(--deemph)'],
    ['ignored', '不代問', 'var(--deemph)'], ['other', '其他', 'var(--line-2)']
  ];
  const STATUS = Object.fromEntries(STATUSES.map(s => [s[0], s]));
  const RANK = Object.fromEntries(STATUSES.map((s, i) => [s[0], i]));
  const ASKS = ['ask', 'revise', 'reopen'];
  function statusOf(r) {
    const d = r.d || {};
    if (d.status === 'IGNORED') return 'ignored';
    if (r.state === 'CANCELLED' || r.state === 'CANCEL_REQUESTED') return 'cancelled';
    if (r.state === 'DELIVERY_REQUIRES_REVIEW' || d.status === 'NEEDS_REVIEW') return 'review';
    if (r.state === 'INQUIRY') return r.questions.length ? 'drafting' : 'opened';
    if (r.state === 'TRANSFER_RESERVED') return 'sending';
    if (r.state === 'WAITING_ROUTE') return d.status === 'APPROVED' || d.status === 'RESERVED' ? 'sending' : 'approval';
    if (r.state === 'DELIVERED') return r.lastReplyAt && r.lastReplyAt >= (r.lastSentAt || 0) ? 'replied' : 'waiting';
    return 'other';
  }

  // ---- 資料整理 ----------------------------------------------------------------
  function enrich(raw, marks) {
    const r = Object.assign({}, raw), d = r.d || {};
    r.questions = r.events.filter(e => ASKS.indexOf(e[0]) >= 0);
    r.replies = r.events.filter(e => e[0] === 'reply');
    const sends = (d.sends || []).map(s => s.at).concat(r.rounds.map(x => x.sentAt)).filter(Boolean);
    r.lastSentAt = sends.length ? Math.max.apply(null, sends) : null;
    r.sentCount = Math.max((d.sends || []).length, r.rounds.filter(x => x.sentAt).length);
    r.lastReplyAt = r.replies.length ? r.replies[r.replies.length - 1][1] : null;
    r.lastQuestion = r.questions.length ? r.questions[r.questions.length - 1] : null;
    r.status = statusOf(r);
    const lastSend = (d.sends || []).filter(s => s.page).slice(-1)[0];
    r.pageKey = (lastSend && lastSend.page) || r.page || null;
    // 從哪個時間點開始等：等賣家＝最後一次留言；等核准＝買家最後一次問；等送出＝核准的時候
    r.since = r.status === 'waiting' ? r.lastSentAt : r.status === 'approval' ? (r.lastQuestion ? r.lastQuestion[1] : r.updatedAt) : r.status === 'sending' ? (d.approvedAt || r.updatedAt) : null;
    r.waitMs = r.since ? Math.max(0, Date.now() - r.since) : 0;
    r.replyMs = r.lastReplyAt && r.lastSentAt && r.lastReplyAt >= r.lastSentAt ? r.lastReplyAt - r.lastSentAt : null;
    r.unreadAge = r.unread > 0 && r.lastReplyAt ? Math.max(0, Date.now() - r.lastReplyAt) : 0;
    r.rejected = r.rounds.some(x => x.issue) || (r.held || []).length > 0 || !!d.issue || !!r.fallbackFrom;
    const b = r.buyer || {};
    r.shown = b.name || '（未命名）';
    const autoQa = window.HubWeesh && window.HubWeesh.autoQa ? window.HubWeesh.autoQa(b) : false;
    r.qa = b.ref && typeof (marks || {})[b.ref] === 'boolean' ? marks[b.ref] : !!(b.qa || d.test || autoQa);
    r.attention = r.status === 'review' || (r.status === 'waiting' && r.waitMs > 2 * DAY) || (r.status === 'approval' && r.waitMs > 3 * HOUR) || (r.status === 'sending' && r.waitMs > 3 * HOUR) || r.unreadAge > DAY;
    r.text = [r.item, r.shown, b.login, ...r.events.map(e => e[2]), ...(d.sends || []).map(s => s.comment || ''), d.note || '', d.why || ''].join(' ').toLowerCase();
    return r;
  }
  function insights(rooms, meta) {
    const out = [], n = rooms.length;
    if (!n) return [{ sev: 'info', text: meta && meta.rooms ? '目前顯示的條件下沒有代問房。' : '目前還沒有任何代問紀錄。' }];
    const q = r => '「' + (r.item || '這件商品') + '」';
    rooms.filter(r => r.status === 'review').forEach(r => out.push({ sev: 'crit', room: r.ref, text: q(r) + (r.d && r.d.issue === 'held' ? ' 的留言在社團待審核' : ' 的留言被 Facebook 拒絕或需要人工確認') + '，還沒有送到賣家。' }));
    rooms.filter(r => r.status === 'waiting' && r.waitMs > 2 * DAY).sort((a, b) => b.waitMs - a.waitMs).slice(0, 4).forEach(r => out.push({ sev: r.waitMs > 5 * DAY ? 'crit' : 'warn', room: r.ref, text: q(r) + ' 已在原貼文留言 ' + span(r.waitMs) + '，賣家還沒回覆。' }));
    rooms.filter(r => (r.status === 'approval' || r.status === 'sending') && r.waitMs > 3 * HOUR).slice(0, 4).forEach(r => out.push({ sev: 'warn', room: r.ref, text: q(r) + (r.status === 'approval' ? ' 的買家問題已等核准 ' : ' 已核准 ') + span(r.waitMs) + (r.status === 'approval' ? '。' : '，還沒送出留言。') }));
    rooms.filter(r => r.unreadAge > DAY).slice(0, 3).forEach(r => out.push({ sev: 'warn', room: r.ref, text: r.shown + ' 還沒看到賣家對' + q(r) + '的回覆（' + span(r.unreadAge) + '前回的）。' }));
    rooms.filter(r => r.fallbackFrom || (r.held || []).length).slice(0, 3).forEach(r => out.push({ sev: 'info', room: r.ref, text: q(r) + ' 用 Wishlist.AI 留言沒有成功，改用兩隻小豬問。' }));
    const sent = rooms.filter(r => r.sentCount > 0), replied = rooms.filter(r => r.replies.length > 0), times = rooms.map(r => r.replyMs).filter(v => v != null).sort((a, b) => a - b);
    out.push({ sev: 'ok', text: '共 ' + int(n) + ' 間代問房：' + int(rooms.filter(r => r.questions.length).length) + ' 間寫了問題、' + int(sent.length) + ' 間已在原貼文留言、' + int(replied.length) + ' 間收到賣家回覆' +
      (sent.length ? '（回覆率 ' + pct(rooms.filter(r => r.sentCount && r.replies.length).length, sent.length) + '%）' : '') + (times.length ? '，回覆通常在留言後 ' + span(times[Math.floor((times.length - 1) / 2)]) + '內。' : '。') });
    const opened = rooms.filter(r => r.status === 'opened').length;
    if (opened) out.push({ sev: 'info', filter: 'unsent', text: '有 ' + int(opened) + ' 間買家只開了代問房，還沒寫問題。' });
    const drafting = rooms.filter(r => r.status === 'drafting').length;
    if (drafting) out.push({ sev: 'info', filter: 'unsent', text: '有 ' + int(drafting) + ' 間買家寫了問題但還沒按送出。' });
    const pages = {}; rooms.forEach(r => ((r.d && r.d.sends) || []).forEach(s => { if (s.page) pages[s.page] = (pages[s.page] || 0) + 1; }));
    if (Object.keys(pages).length) out.push({ sev: 'info', text: '留言身分：' + Object.keys(PAGE).filter(k => pages[k]).map(k => PAGE[k] + ' ' + int(pages[k]) + ' 次').join('、') + '。' });
    const auto = rooms.filter(r => r.d && r.d.by === 'auto' && r.d.status !== 'IGNORED').length, hank = rooms.filter(r => r.d && r.d.by === 'hank' && r.d.status !== 'IGNORED').length;
    if (auto + hank) out.push({ sev: 'info', text: '核准：排程自己判斷 ' + int(auto) + ' 間、Hank 核准 ' + int(hank) + ' 間。' });
    if (meta && meta.dropped) out.push({ sev: 'warn', text: '這次略過了 ' + int(meta.dropped) + ' 間最久沒有動靜的代問房（資料量上限）。' });
    const order = { crit: 0, warn: 1, ok: 2, info: 3 };
    return out.sort((a, b) => order[a.sev] - order[b.sev]);
  }

  // ---- 畫面 --------------------------------------------------------------------
  const COLS = [
    ['item', '商品', false], ['buyer', '買家', false], ['question', '買家問題', false], ['status', '狀態・代問身分', false],
    ['reply', '賣家回覆', false], ['wait', '等候／回覆', true], ['updated', '最近更新', true]
  ];
  const SORT = {
    item: r => r.item || '', buyer: r => r.shown, question: r => r.questions.length, status: r => -RANK[r.status],
    reply: r => r.replies.length, wait: r => r.waitMs || r.replyMs || 0, updated: r => r.updatedAt || r.createdAt || 0,
    attention: r => (r.attention ? 1e15 : 0) + (r.updatedAt || r.createdAt || 0)
  };
  const FILTERS = [['all', '全部'], ['attention', '需要注意'], ['waiting', '等賣家回覆'], ['replied', '賣家已回覆'], ['pending', '等核准／送出'], ['unsent', '買家還沒送出'], ['closed', '取消／不代問']];
  const keep = (r, f) => f === 'attention' ? r.attention : f === 'waiting' ? r.status === 'waiting' : f === 'replied' ? r.status === 'replied' || r.replies.length > 0
    : f === 'pending' ? r.status === 'approval' || r.status === 'sending' || r.status === 'review' : f === 'unsent' ? r.status === 'drafting' || r.status === 'opened'
      : f === 'closed' ? r.status === 'cancelled' || r.status === 'ignored' : true;
  const QA_TAG = '<span class="th-tag th-tag-qa">QA 測試用</span>';
  const pill = s => '<span class="rl-st" style="--c:' + STATUS[s][2] + '"><i></i>' + esc(STATUS[s][1]) + '</span>';
  const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

  function mount(el, detail) {
    if (!el) return;
    if (!detail || !detail.meta) {
      el.innerHTML = '<section class="card">' + head('代問紀錄', '買家的問題、我們的留言與賣家的回覆') + '<p class="empty">還沒有代問紀錄：收集工具下一次執行後就會出現。</p></section>';
      return;
    }
    const meta = detail.meta;
    const S = { q: '', filter: store.get('hub.rl.filter', 'all'), sort: store.get('hub.rl.sort', { k: 'attention', dir: -1 }), open: store.get('hub.rl.open', null), hideQa: store.get('hub.rl.hideQa', false) === true };
    if (!FILTERS.some(f => f[0] === S.filter)) S.filter = 'all';
    if (!S.sort || !SORT[S.sort.k]) S.sort = { k: 'attention', dir: -1 };
    let all = [], rooms = [];
    const recompute = () => {
      let marks = store.get('hub.ws.qa', {});
      if (!marks || typeof marks !== 'object' || Array.isArray(marks)) marks = {};
      all = detail.rooms.map(r => enrich(r, marks));
      rooms = S.hideQa ? all.filter(r => !r.qa) : all;
      if (S.open && !rooms.some(r => r.ref === S.open)) S.open = null;
    };
    const tiles = () => {
      const c = (label, value, tip) => '<div class="dm-c"' + (tip ? ' data-tip="' + esc(tip) + '"' : '') + '><span>' + esc(label) + '</span><b>' + esc(value) + '</b></div>';
      const count = f => rooms.filter(f).length, sent = count(r => r.sentCount > 0);
      return '<div class="dm">' + c('代問房', int(rooms.length) + ' 間', S.hideQa && all.length > rooms.length ? '已隱藏 ' + int(all.length - rooms.length) + ' 間 QA 測試用帳戶的代問' : '買家開過的代問房，包含還沒寫問題的') +
        c('買家問題', int(rooms.reduce((a, r) => a + r.questions.length, 0)) + ' 則', '含修改過與重新提問的') + c('已在原貼文留言', int(sent) + ' 間') +
        c('賣家已回覆', int(count(r => r.replies.length > 0)) + ' 間', sent ? '回覆率 ' + pct(count(r => r.sentCount && r.replies.length), sent) + '%' : '') +
        c('等賣家回覆', int(count(r => r.status === 'waiting')) + ' 間') + c('等核准／送出', int(count(r => r.status === 'approval' || r.status === 'sending' || r.status === 'review')) + ' 間') + '</div>';
    };
    const insightHtml = () => '<ul class="th-ins">' + insights(rooms, meta).map(x => '<li class="th-in th-' + x.sev + '"><i class="sd sd-' + (x.sev === 'ok' ? 'ok' : x.sev === 'info' ? 'live' : x.sev) + '"></i>' +
      (x.room || x.filter ? '<button type="button" class="th-in-b" data-rl="' + (x.room ? 'focus' : 'filter') + '" data-v="' + esc(x.room || x.filter) + '">' + esc(x.text) + '</button>' : '<span>' + esc(x.text) + '</span>') + '</li>').join('') + '</ul>';
    const statusBar = () => {
      if (!rooms.length) return '';
      const parts = STATUSES.map(s => [s, rooms.filter(r => r.status === s[0]).length]).filter(p => p[1]);
      return '<div class="th-flow"><div class="th-flow-h"><b>每間代問房停在哪裡</b><span class="muted">' + esc(int(rooms.length)) + ' 間</span></div><span class="th-bar lg" tabindex="0" data-tip="' + esc(parts.map(p => p[0][1] + ' ' + p[1]).join('\n')) + '">' +
        parts.map(p => '<i style="flex:' + p[1] + ';background:' + p[0][2] + '"></i>').join('') + '</span><div class="th-legend">' + parts.map(p => '<span class="th-lg"><i style="background:' + p[0][2] + '"></i>' + esc(p[0][1]) + ' <b>' + int(p[1]) + '</b></span>').join('') + '</div></div>';
    };
    const rows = () => {
      const q = S.q.trim().toLowerCase(), key = SORT[S.sort.k];
      let list = rooms.filter(r => keep(r, S.filter) && (!q || r.text.indexOf(q) >= 0));
      list = list.slice().sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * S.sort.dir || (b.updatedAt || 0) - (a.updatedAt || 0); });
      if (!list.length) return '<tr><td colspan="' + COLS.length + '" class="empty">沒有符合條件的代問紀錄。</td></tr>';
      return list.map(r => {
        const open = S.open === r.ref, b = r.buyer || {}, lastReply = r.replies[r.replies.length - 1];
        const waitCell = r.status === 'replied' && r.replyMs != null ? '<span data-tip="留言後多久收到回覆">' + esc(span(r.replyMs)) + '</span>' : r.since ? '<span' + (r.attention ? ' class="rl-late"' : '') + ' data-tip="從 ' + esc(when(r.since)) + ' 開始等">' + esc(span(r.waitMs)) + '</span>' : '<span class="muted">—</span>';
        return '<tr class="is-click' + (open ? ' is-sel' : '') + '" tabindex="0" data-rl="open" data-v="' + r.ref + '" aria-expanded="' + open + '">' +
          '<td class="rl-item"><b>' + esc(clip(r.item || '（沒有商品名稱）', 40)) + '</b><span class="muted">' + esc([sourceName(safeUrl(r.url)), r.createdAt ? '開房 ' + ago(r.createdAt) : ''].filter(Boolean).join('・')) + '</span></td>' +
          '<td><div class="th-who"><b>' + esc(r.shown) + '</b>' + (r.qa ? QA_TAG : '') + (r.attention ? '<i class="sd sd-warn" data-tip="需要注意"></i>' : '') + '<span class="muted">' + esc(b.login || '沒有登入信箱') + '</span></div></td>' +
          '<td class="rl-text">' + (r.lastQuestion ? esc(clip(r.lastQuestion[2] || '（空白）', 48)) + (r.questions.length > 1 ? '<small class="muted"> 共 ' + int(r.questions.length) + ' 則</small>' : '') : '<span class="muted">還沒寫問題</span>') + '</td>' +
          '<td class="rl-status">' + pill(r.status) + (r.pageKey ? '<small class="muted"' + (r.fallbackFrom ? ' data-tip="Wishlist.AI 留言沒有成功，改用兩隻小豬"' : '') + '>' + (r.sentCount ? '以 ' : '路由：') + esc(PAGE[r.pageKey]) + (r.fallbackFrom ? '（改用）' : '') + '</small>' : '') + '</td>' +
          '<td class="rl-text">' + (lastReply ? esc(clip(lastReply[2] || '（空白）', 48)) + (r.unread ? '<small class="rl-late" data-tip="買家還沒讀到"> 未讀</small>' : '') : '<span class="muted">—</span>') + '</td>' +
          '<td class="num">' + waitCell + '</td><td class="num" data-tip="' + esc(when(r.updatedAt)) + '">' + esc(ago(r.updatedAt)) + '</td></tr>';
      }).join('');
    };
    const table = () => '<div class="tbl-wrap"><table class="tbl th-tbl rl-tbl"><thead><tr>' + COLS.map(c => {
      const on = S.sort.k === c[0];
      return '<th' + (c[2] ? ' class="num"' : '') + (on ? ' aria-sort="' + (S.sort.dir > 0 ? 'ascending' : 'descending') + '"' : '') + '><button type="button" class="th-sort" data-rl="sort" data-v="' + c[0] + '">' + esc(c[1]) + (on ? (S.sort.dir > 0 ? ' ▲' : ' ▼') : '') + '</button></th>';
    }).join('') + '</tr></thead><tbody>' + rows() + '</tbody></table></div>';
    const tools = () => {
      const qa = all.filter(r => r.qa).length;
      return '<div class="th-tools"><input type="search" class="field th-q" placeholder="找商品、買家、問題或回覆" aria-label="找代問紀錄" value="' + esc(S.q) + '" data-rl-in="q">' +
        '<div class="seg" role="group" aria-label="篩選">' + FILTERS.map(f => '<button type="button" data-rl="filter" data-v="' + f[0] + '" aria-pressed="' + (S.filter === f[0]) + '">' + esc(f[1]) + ' ' + rooms.filter(r => keep(r, f[0])).length + '</button>').join('') + '</div>' +
        (qa ? '<div class="seg" role="group" aria-label="QA 測試用帳戶"><button type="button" data-rl="hideqa" data-v="1" aria-pressed="' + S.hideQa + '" data-tip="' + (S.hideQa ? '現在不顯示 QA 測試用帳戶的代問，上面的數字也不含它們；再按一次顯示' : '按下後不顯示 QA 測試用帳戶的代問，上面的數字也不含它們') + '">隱藏 QA 測試用 ' + qa + '</button></div>' : '') + '</div>';
    };
    const panel = () => {
      const r = rooms.find(x => x.ref === S.open);
      if (!r) return '';
      const url = safeUrl(r.url), b = r.buyer || {};
      return '<section class="th-panel" id="rl-panel" aria-label="' + esc(r.item) + ' 的代問對話"><header class="th-panel-h"><div><h3>' + esc(r.item || '（沒有商品名稱）') + pill(r.status) + '</h3><p class="muted">' +
        esc(r.shown) + (b.login ? '（' + esc(b.login) + '）' : '') + '・開房 ' + esc(when(r.createdAt)) + '・最近更新 ' + esc(ago(r.updatedAt)) + '</p></div><div class="th-panel-acts">' +
        (url ? '<a class="btn-ghost" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">開原貼文（' + esc(sourceName(url)) + '）</a>' : '') +
        (b.ref ? '<button type="button" class="btn-ghost" data-rl="qa" data-v="' + esc(b.ref) + '" data-tip="和帳戶智慧數據庫共用，只記在這個瀏覽器">' + (r.qa ? '取消 QA 標籤' : '標成 QA 測試用') + '</button>' : '') +
        '<button type="button" class="btn-ghost" data-rl="open" data-v="' + r.ref + '" aria-label="關閉對話">關閉</button></div></header>' + thread(r) + facts(r) + '</section>';
    };
    const stamp = () => '<p class="hint">資料時間 ' + esc(meta.asOf ? when(meta.asOf) : '—') + (meta.decisionsAt ? '・核准紀錄 ' + esc(when(meta.decisionsAt)) : '・這次沒有核准紀錄') + (meta.notes && meta.notes.length ? '・' + esc(meta.notes.join('；')) : '') +
      '。每小時更新：對話來自 Wishlist 自己的資料庫（唯讀），核准、略過與留言原文來自代問工具；買家信箱只顯示遮蔽後的樣子。</p>';
    function paint(focusSel) {
      recompute();
      el.innerHTML = '<section class="card th-card">' + head('代問紀錄', '買家的問題、我們在原貼文的留言與賣家的回覆・點一列看整段對話') + tiles() + '<div class="th-top"><div class="th-top-l">' + statusBar() + '</div><div class="th-top-r"><b class="th-ins-h">智慧洞察</b>' + insightHtml() + '</div></div>' +
        tools() + table() + panel() + stamp() + '</section>';
      if (focusSel) { const f = el.querySelector(focusSel); if (f) { f.focus({ preventScroll: true }); if (f.setSelectionRange && typeof f.value === 'string') f.setSelectionRange(f.value.length, f.value.length); } }
    }
    function act(name, v) {
      if (name === 'open') {
        S.open = S.open === v ? null : v; store.set('hub.rl.open', S.open); paint('tr[data-rl="open"][data-v="' + v + '"]');
        const p = el.querySelector('#rl-panel'); if (p && p.scrollIntoView) p.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
      if (name === 'sort') { S.sort = S.sort.k === v ? { k: v, dir: -S.sort.dir } : { k: v, dir: v === 'item' || v === 'buyer' ? 1 : -1 }; store.set('hub.rl.sort', S.sort); paint('[data-rl="sort"][data-v="' + v + '"]'); return; }
      if (name === 'filter') { S.filter = FILTERS.some(f => f[0] === v) ? v : 'all'; store.set('hub.rl.filter', S.filter); paint('[data-rl="filter"][data-v="' + S.filter + '"]'); return; }
      if (name === 'hideqa') { S.hideQa = !S.hideQa; store.set('hub.rl.hideQa', S.hideQa); paint('[data-rl="hideqa"]'); store.set('hub.rl.open', S.open); return; }
      if (name === 'qa') {
        const r = all.find(x => x.buyer && x.buyer.ref === v); if (!r) return;
        let marks = store.get('hub.ws.qa', {}); if (!marks || typeof marks !== 'object' || Array.isArray(marks)) marks = {};
        marks[v] = !r.qa; store.set('hub.ws.qa', marks); paint(S.hideQa && marks[v] ? '[data-rl="hideqa"]' : '[data-rl="qa"]'); store.set('hub.rl.open', S.open); return;
      }
      if (name === 'focus') {
        if (S.hideQa && !rooms.some(x => x.ref === v)) { S.hideQa = false; store.set('hub.rl.hideQa', false); }
        S.open = v; S.filter = 'all'; S.q = ''; store.set('hub.rl.open', v); store.set('hub.rl.filter', 'all'); paint('tr[data-rl="open"][data-v="' + v + '"]');
        const p = el.querySelector('#rl-panel'); if (p && p.scrollIntoView) p.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
    }
    el.onclick = e => { const t = e.target.closest('[data-rl]'); if (t && el.contains(t)) { e.preventDefault(); act(t.dataset.rl, t.dataset.v); } };
    el.onkeydown = e => { const t = e.target.closest('tr[data-rl="open"]'); if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); act('open', t.dataset.v); } };
    el.oninput = e => { if (e.target.dataset.rlIn === 'q') { S.q = e.target.value; paint('[data-rl-in="q"]'); } };
    paint();
  }
  function head(title, sub) { return '<header class="card-h"><div class="card-t"><h2>' + esc(title) + '</h2><p class="sub">' + esc(sub) + '</p></div></header>'; }

  // ---- 一間代問房的整段對話 --------------------------------------------------------
  // 買家的話靠左、我們的留言居中、賣家的回覆靠右；核准、略過、取消等事件是中間的一行小字。
  function thread(r) {
    const d = r.d || {}, items = [];
    const say = (at, who, cls, label, body) => items.push({ at, html: '<li class="rl-msg ' + cls + '"><div class="rl-b"><span class="rl-who">' + esc(label) + '<time>' + esc(when(at)) + '</time></span><p>' + esc(body) + '</p></div></li>', who });
    const note = (at, body, cls) => items.push({ at, html: '<li class="rl-note' + (cls ? ' ' + cls : '') + '"><span>' + esc(body) + '</span><time>' + esc(when(at)) + '</time></li>' });
    const LABEL = { ask: '買家問', revise: '買家修改了問題', reopen: '買家重新提問' };
    r.events.forEach(e => {
      if (ASKS.indexOf(e[0]) >= 0) say(e[1], 'buyer', 'is-buyer', LABEL[e[0]], e[2] || '（空白）');
      else if (e[0] === 'reply') say(e[1], 'seller', 'is-seller', '賣家回覆', e[2] || '（空白）');
      else if (e[0] === 'consent') note(e[1], '買家同意把問題送給賣家');
      else if (e[0] === 'cancel') note(e[1], '買家取消了代問', 'is-dim');
    });
    if (d.approvedAt && d.status !== 'IGNORED') note(d.approvedAt, d.by === 'auto' ? '排程判斷後核准代問' + (d.note ? '：' + d.note : '') : 'Hank 核准代問');
    if (d.ignoredAt) note(d.ignoredAt, '不代問' + (d.why ? '：' + d.why : ''), 'is-dim');
    const sends = (d.sends || []).slice();
    // 代問工具沒有紀錄的輪次（例如工具更新前送出的）用伺服器的時間補一行
    r.rounds.filter(x => x.sentAt && !sends.some(s => Math.abs(s.at - x.sentAt) < 5 * MIN)).forEach(x => sends.push({ at: x.sentAt, page: null, comment: null }));
    sends.forEach(s => say(s.at, 'us', 'is-us', '以 ' + (PAGE[s.page] || '粉絲專頁') + ' ' + asked(s.page), s.comment || '（這一次的留言文字沒有紀錄）'));
    r.rounds.filter(x => x.issue).forEach(x => note(x.issue.at || x.preparedAt, (PAGE[x.issue.page] || '粉絲專頁') + (x.issue.code === 'held' ? ' 的留言在社團待審核' : ASKED[x.issue.page] ? ' 的代問被平台拒絕' : ' 的留言被 Facebook 拒絕'), 'is-bad'));
    (r.held || []).forEach(x => note(x.at, (PAGE[x.page] || 'Wishlist.AI') + (x.code === 'held' ? ' 的留言在社團待審核' : ' 的留言被拒絕') + '，這一輪改用兩隻小豬', 'is-bad'));
    if (r.cancelAt) note(r.cancelAt, '買家在送出途中要求取消', 'is-dim');
    if (!items.length) return '<p class="empty">買家開了代問房，還沒有寫任何問題。</p>';
    items.sort((a, b) => (a.at || 0) - (b.at || 0));
    const tail = r.status === 'waiting' ? '<li class="rl-note"><span>等賣家回覆中（' + esc(span(r.waitMs)) + '）</span></li>' : r.unread ? '<li class="rl-note is-bad"><span>買家還沒讀到最新的回覆</span></li>' : '';
    return '<ol class="rl-thread" aria-label="對話">' + items.map(x => x.html).join('') + tail + '</ol>' + (r.trimmed ? '<p class="hint">這間代問房的對話很長，最早的 ' + int(r.trimmed) + ' 段文字縮短或略過了。</p>' : '');
  }
  function facts(r) {
    const d = r.d || {}, cell = (label, value, tip) => '<div class="dm-c"' + (tip ? ' data-tip="' + esc(tip) + '"' : '') + '><span>' + esc(label) + '</span><b>' + esc(value) + '</b></div>';
    const approval = d.status === 'IGNORED' ? '不代問' : d.by === 'auto' ? '排程判斷' : d.by === 'hank' ? 'Hank' : '還沒核准';
    const approvalTip = d.status === 'IGNORED' ? (d.why || '') : d.approvedAt ? '核准於 ' + when(d.approvedAt) + (d.note ? '：' + d.note : '') : '';
    return '<div class="dm th-dm">' + cell('買家問題', int(r.questions.length) + ' 則') + cell('留言次數', int(r.sentCount) + ' 次') + cell('賣家回覆', int(r.replies.length) + ' 則') +
      cell('代問身分', r.pageKey ? PAGE[r.pageKey] : '還沒決定') + cell('核准', approval, approvalTip) + cell('回覆時間', r.replyMs != null ? '留言後 ' + span(r.replyMs) : '—') + '</div>';
  }

  // 從中樞的事實取出代問房
  function fromFacts(facts) {
    const f = facts || {}, num = v => (Number.isFinite(v) && v > 0 ? v : null);
    const rooms = Object.keys(f).filter(k => /^wlRelay[a-f0-9]{10}$/.test(k) && f[k] && f[k].v === 1).map(k => {
      const x = f[k];
      return {
        ref: k.slice(7), state: typeof x.state === 'string' ? x.state : 'OTHER', createdAt: num(x.createdAt), updatedAt: num(x.updatedAt), item: typeof x.item === 'string' ? x.item : '', url: x.url || null, page: PAGE[x.page] ? x.page : null,
        buyer: Object.assign({ ref: null, name: '', login: '', qa: false }, x.buyer && typeof x.buyer === 'object' ? x.buyer : {}), unread: Number.isFinite(x.unread) ? x.unread : 0,
        rounds: (Array.isArray(x.rounds) ? x.rounds : []).filter(o => o && typeof o === 'object'), held: (Array.isArray(x.held) ? x.held : []).filter(o => o && typeof o === 'object'),
        fallbackFrom: PAGE[x.fallbackFrom] ? x.fallbackFrom : null, cancelAt: num(x.cancelAt), trimmed: Number.isFinite(x.trimmed) ? x.trimmed : 0,
        events: (Array.isArray(x.events) ? x.events : []).filter(e => Array.isArray(e) && typeof e[0] === 'string' && Number.isFinite(e[1])).map(e => [e[0], e[1], typeof e[2] === 'string' ? e[2] : '']).sort((a, b) => a[1] - b[1]),
        d: x.d && typeof x.d === 'object' && !Array.isArray(x.d) ? Object.assign({}, x.d, { sends: (Array.isArray(x.d.sends) ? x.d.sends : []).filter(s => s && Number.isFinite(s.at)) }) : null
      };
    });
    return { meta: f.wlRelayMeta && f.wlRelayMeta.v === 1 ? f.wlRelayMeta : null, rooms };
  }
  window.HubRelay = { mount, fromFacts, enrich: r => enrich(r, {}), statusOf, insights: (rooms, meta) => insights(rooms.map(r => enrich(r, {})), meta) };
})();
