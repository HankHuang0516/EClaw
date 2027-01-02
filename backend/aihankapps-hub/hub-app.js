/* global window, document, localStorage, sessionStorage, navigator, location, MutationObserver */
/* AiHankApps 管理中樞：畫面與互動。數字全部來自 hub-data.js 讀到的實際紀錄；
   每個指標的期間各自對齊到它最新的資料（商店報表每週才更新，即時來源算到昨天），畫面上都會標出來。 */
(function () {
  'use strict';

  const D = window.HubData, V = window.Viz, M = D.METRICS;
  const MIN = D.MIN, HOUR = D.HOUR, DAY = D.DAY;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ico = (id, cls) => '<svg class="ico' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#i-' + id + '"/></svg>';
  const store = {
    get(k, d) { try { const v = localStorage.getItem('hub.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('hub.' + k, JSON.stringify(v)); } catch (e) { /* 存不了就不存 */ } }
  };
  const MOD = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '') ? '⌘' : 'Ctrl';
  const LOGIN = '/portal/?return_to=%2FAiHankApps%2Fhub%2F';

  const RANGES = [['7d', 7, '過去 7 天', '7 天'], ['30d', 30, '過去 30 天', '30 天'], ['90d', 90, '過去 90 天', '90 天'], ['1y', 364, '過去 1 年', '1 年']];
  // 看板卡 1359：五分區導覽。頂層只有五個分區；原先九個入口與新增的子頁都是「子頁」，
  // 各自歸屬一個分區（PAGES 的第一欄），深連結 hash 不變，舊 hash 全部保留可達。
  // ZONES：分區名、顯示名、代表圖示。PAGES：頁面名 → [分區, 顯示名, 圖示]。
  const ZONES = [['overview', '總覽', 'overview'], ['work', '工作', 'work'], ['monitor', '監控', 'monitor'], ['apps-zone', '應用', 'apps-plus'], ['more', '更多', 'more']];
  const PAGES = {
    overview: ['overview', '總覽', 'overview'],
    work: ['work', '工作', 'tasks'], monitor: ['monitor', '監控', 'live'], 'apps-zone': ['apps-zone', '應用', 'apps'], more: ['more', '更多', 'more'],
    live: ['monitor', '即時監控', 'live'], agents: ['monitor', 'Agent 動態', 'agents'],
    tasks: ['work', '任務看板', 'tasks'], kpi: ['apps-zone', '績效指標', 'kpi'], apps: ['apps-zone', 'APP', 'apps'],
    app: ['apps-zone', 'APP', 'apps'], alerts: ['monitor', '警示', 'alerts'],
    sources: ['more', '資料來源', 'sources'], 'coop-admin': ['apps-zone', '社群總表', 'kpi'],
    kids: ['apps-zone', '兒童產品資料', 'report'], videos: ['apps-zone', '影片資料', 'report'],
    accounts: ['apps-zone', '帳號註冊人數', 'report'], gap: ['monitor', '每日回歸／缺口掃描', 'report'],
    inbox: ['work', '收件匣', 'mail'], mac: ['work', 'Mac 排隊', 'mac'], calendar: ['work', '月曆', 'cal'], finance: ['apps-zone', '收支總覽', 'report'],
    devices: ['more', '我的裝置', 'lock']
  };
  // 總覽「卡住／待驗收」的任務清單快取（/api/aihankapps/hub/tasks，5 分鐘內不重讀）。
  // 讀不到時 tasksCache.error 為真，總覽寫「讀不到」不顯示 0。
  const TASK_TTL = 5 * 60 * 1000;
  let tasksCache = { at: 0, list: null, error: false, loading: false };
  // 看板卡 1570 每日數字：今日（台北）卡住兩種分開，讀 /desk/blocked-daily 的 blockedSplit
  // （一般登入席位可讀，只含這兩種數字）；讀不到寫讀不到不寫 0。
  let dailyCache = { at: 0, split: null, error: false, loading: false };
  const TILE_KEYS = ['installs', 'active', 'newUsers', 'revenue', 'intro', 'listed'];
  // 兒童 App 遊玩量（#431）：指標／期間的切換狀態，存在 localStorage，重畫後不跳回預設
  const KIDS_APPS = [['chinesewords', '國小認字寫字'], ['bpmf', 'ㄅㄆㄇ']];
  const KIDS_METRICS = [['plays', '遊玩量'], ['completes', '完成量'], ['returns', '回訪量']];
  const KIDS_RANGES = [['7d', '近 7 天'], ['30d', '近 30 天']];
  const KIDS_MA = { '7d': 3, '30d': 7 };
  const KIDS_COLORS = { chinesewords: 'var(--s1)', bpmf: 'var(--s3)' };
  // 單一 APP 頁的指標磚：有資料的前六項，照這個順序
  const APP_TILE_ORDER = ['installs', 'active', 'newUsers', 'plays', 'revenue', 'iap', 'purchases', 'intro', 'clicks', 'listed', 'aiwork', 'messages', 'mailClaimed', 'mailSent', 'netIn', 'netOut', 'ctr', 'crashes'];
  const KPI_KEYS = ['installs', 'newUsers', 'active', 'plays', 'messages', 'revenue', 'iap', 'purchases', 'intro', 'clicks', 'ctr', 'listed', 'aiwork', 'mailSent', 'mailClaimed', 'netIn', 'netOut', 'crashes'];
  const STATE = { ok: ['正常', 'ok'], warn: ['警告', 'warn'], crit: ['異常', 'crit'], dev: ['開發中', 'dev'], live: ['上架中', 'dot'], info: ['資訊', 'info'], none: ['還沒接', 'dot'] };
  const ATT = { ok: ['達標', 'ok'], near: ['接近', 'warn'], behind: ['落後', 'crit'] };
  const SEV = { crit: '嚴重', warn: '警告', info: '提醒' };
  const HEALTH = { healthy: ['ok', '正常'], degraded: ['warn', '部分異常'], unhealthy: ['crit', '異常'], unknown: ['info', '未知'], '': ['info', '未知'] };
  // 排程型 worker 在兩輪之間沒有程式在跑是正常的，不算停擺
  const workerState = w => {
    if (D.betweenRounds(w)) return ['info', '排程中，兩輪之間'];
    if (w.processOnline === false) return ['crit', '沒有在執行'];
    const issue = (w.health === 'degraded' || w.health === 'unhealthy') ? D.workerIssue(w) : null;
    return issue ? [w.health === 'unhealthy' ? 'crit' : 'warn', issue.label, issue.detail] : HEALTH[w.health] || HEALTH[''];
  };
  const LIVE_WIN = {
    '24h': { name: '24 小時', span: 24 * HOUR, cpuStep: 'minute', cpuBucket: 10 * MIN, cntStep: 'hour', cntBucket: HOUR },
    '7d': { name: '7 天', span: 7 * DAY, cpuStep: 'hour', cpuBucket: HOUR, cntStep: 'hour', cntBucket: HOUR },
    '30d': { name: '30 天', span: 30 * DAY, cpuStep: 'day', cpuBucket: DAY, cntStep: 'day', cntBucket: DAY }
  };
  const COLS = [
    { k: 'state', t: '狀態', sort: true, fixed: true }, { k: 'name', t: 'APP', sort: true, fixed: true }, { k: 'plat', t: '平台' },
    { k: 'allInstalls', t: '累計安裝', x: true, tip: 'Google Play 安裝加 App Store 首次下載，資料裡全部日子的合計\n預設照這一欄由多到少排，和側欄的順序一樣；一樣多的看新用戶' },
    { k: 'installs', t: '新安裝', m: true }, { k: 'revenue', t: '廣告收入', m: true }, { k: 'intro', t: '介紹頁瀏覽', m: true }, { k: 'clicks', t: '商店點擊', m: true },
    { k: 'ctr', t: '每100次點擊', m: true, off: true }, { k: 'active', t: '活躍裝置', m: true, off: true }, { k: 'crashes', t: '當機', m: true, off: true },
    { k: 'rating', t: '評分', x: true }, { k: 'likes', t: '按讚', x: true, off: true }, { k: 'trend', t: '新安裝走勢' }
  ];

  const S = {
    view: 'overview', app: null,
    range: store.get('range', '30d'), custom: null, compare: store.get('compare', true) !== false,
    apps: new Set(), metric: 'installs', breakdown: 'total', exView: 'chart', rankAll: false, smScale: 'own',
    kpi: 'installs', kpiView: 'chart', revView: 'chart',
    live: true, win: store.get('win', '24h'),
    sort: { key: 'allInstalls', dir: -1 }, q: '', cat: 'all', stage: 'all', cols: store.get('cols', {}) || {}, density: store.get('density', 'cozy'),
    // Hank #239: 警示頁默認篩選「觸發中」不是「全部」；不存 store，重新整理/重新進入都回到觸發中
    alertFilter: 'firing', plans: {}, picks: {}, theme: store.get('theme', 'auto'), retApp: null,
    kidsMetric: store.get('kidsMetric', 'plays'), kidsRange: store.get('kidsRange', '30d'), vvAll: false, vvWeekOpen: false, vvDay: null
  };
  if (!KIDS_METRICS.some(m => m[0] === S.kidsMetric)) S.kidsMetric = 'plays';
  if (!KIDS_RANGES.some(r => r[0] === S.kidsRange)) S.kidsRange = '30d';
  if (!RANGES.some(r => r[0] === S.range)) S.range = '30d';
  if (!LIVE_WIN[S.win]) S.win = '24h';
  const CH = {};          // 有名字的圖表（複製 CSV 用）
  const liveHooks = [];   // 每分鐘讀到新的營運數據之後要更新的東西
  let disposeEclaw = () => {}, disposeOperations = () => {}, disposeAgents = () => {}, disposeTasks = () => {}, disposeStrayReview = () => {}, disposeFinance = () => {}, disposeCalendar = () => {};
  const openFolds = new Set(['al-fyi']);   // 「讓你知道」預設展開：收起來就等於沒告訴他
  document.addEventListener('hub-host-rerender', () => paintHost());
  document.addEventListener('toggle', event => {
    const target = event.target;
    if (target.matches && target.matches('details[data-hub-fold]')) {
      if (target.open) openFolds.add(target.dataset.hubFold); else openFolds.delete(target.dataset.hubFold);
    }
  }, true);
  function foldHtml(key, title, sub, body, attrs = '') {
    title = window.HubWishlistText.t(title); sub = window.HubWishlistText.t(sub);
    const labels = ' data-expand="' + esc(window.HubWishlistText.t('展開')) + '" data-collapse="' + esc(window.HubWishlistText.t('收合')) + '"';
    return '<details class="card hub-fold" data-hub-fold="' + esc(key) + '"' + (openFolds.has(key) ? ' open' : '') + attrs + '><summary' + labels + '><span><b>' + esc(title) + '</b>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span></summary><div class="fold-body">' + body + '</div></details>';
  }
  let lastInput = 0, liveSeq = 0;

  // ---- 小工具 ---------------------------------------------------------------
  // 每個指標的期間對齊到它自己最後一個完整的日子
  function win(key) {
    if (S.custom) {
      const days = S.custom.to - S.custom.from, step = days > 120 ? 7 : 1, n = Math.max(2, Math.floor(days / step)), to = S.custom.to, from = to - n * step;
      return { from: from, to: to, step: step, n: n, days: n * step, custom: true, label: V.fDate(D.dayT(from)) + ' – ' + V.fDate(D.dayT(to - 1)), short: '這一段' };
    }
    const r = RANGES.find(x => x[0] === S.range), step = r[1] > 120 ? 7 : 1, to = D.metricEnd(key) + 1;
    return { from: to - r[1], to: to, step: step, n: r[1] / step, days: r[1], label: r[2], short: r[3] };
  }
  const prevOf = R => ({ from: R.from - R.days, to: R.from, step: R.step, n: R.n, days: R.days });
  // 前一期只有在整段都落在「每個來源都已經在記錄」之後才比；否則留空，不把還沒開始記錄當成 0
  const canCompare = (key, P) => D.comparable(key, P.from);
  const prevTotal = (key, apps, P) => (canCompare(key, P) ? D.total(key, apps, P.from, P.to) : null);
  const xs = R => Array.from({ length: R.n }, (_, i) => D.dayT(R.from + i * R.step));
  // 期間的起訖日；跨年的時候才寫年份
  const ymd = idx => { const d = new Date(D.dayT(idx) + D.TZ); return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]; };
  const spanText = R => { const a = ymd(R.from), b = ymd(R.to - 1), y = a[0] !== b[0]; return (y ? a[0] + '/' : '') + a[1] + '/' + a[2] + '–' + (y ? b[0] + '/' : '') + b[1] + '/' + b[2]; };
  const selApps = () => (S.apps.size ? D.APPS.filter(a => S.apps.has(a.id)) : D.APPS);
  const stepName = R => (R.step >= 7 ? '每週' : '每日');
  const fv = (key, v) => V.fmt(M[key].fmt, v);
  const fmtOf = def => v => V.fmt(def.fmt, v);
  const cmpLabel = R => (R.custom ? '對比前一段' : '對比前 ' + R.short);
  const anyKnown = arr => arr.some(v => v != null);
  // 這個指標的資料停在哪一天：即時來源寫「到昨天」，落後的寫出日期與原因
  function endNote(key, brief) {
    const end = D.metricEnd(key), lag = D.today - 1 - end;
    if (lag <= 0) return '到昨天';
    return '資料到 ' + V.fDate(D.dayT(end)) + (!brief && M[key].src === 'store' ? '・商店報表每天更新' : '');
  }

  // 變化算法在資料層（D.delta）：per100 指標兩期分母都太小時寫「次數太少」、不標紅（看板卡 1613）。
  const delta = (key, cur, prev, denCur, denPrev) => D.delta(key, cur, prev, denCur, denPrev);
  const denOf = (key, apps, R, P) => M[key].type === 'ratio'
    ? [D.total(M[key].den, apps, R.from, R.to), prevTotal(M[key].den, apps, P)] : [null, null];
  function deltaHtml(key, d) {
    if (!d) return '<span class="dl is-flat" title="前一期沒有資料可以比">—</span>';
    const good = M[key].good, tone = d.dir === 0 || good === 0 ? 'flat' : d.dir * good > 0 ? 'good' : 'bad';
    const word = d.dir > 0 ? '增加' : d.dir < 0 ? '減少' : '持平';
    return '<span class="dl is-' + tone + '">' + ico(d.dir > 0 ? 'up' : d.dir < 0 ? 'down' : 'flat') + '<span class="sr-only">' + word + ' </span>' + esc(d.text) + '</span>';
  }
  const deltaText = d => (d ? (d.dir > 0 ? '▲ ' : d.dir < 0 ? '▼ ' : '') + d.text : '');
  function attain(cur, tgt) {
    if (cur == null || tgt == null || !tgt) return null;
    const ratio = cur / tgt;
    return { ratio: ratio, state: ratio >= 1 ? 'ok' : ratio >= 0.9 ? 'near' : 'behind' };
  }
  function meterHtml(a, label) {
    const w = Math.min(a.ratio, 1.25) / 1.25 * 100;
    return '<span class="meter" style="--mc:var(--' + ATT[a.state][1] + ')" role="img" aria-label="' + esc(label + ' ' + Math.round(a.ratio * 100) + '%') + '"><i style="width:' + w.toFixed(1) + '%"></i><b></b></span>';
  }
  function pill(state, text) {
    const s = STATE[state] || STATE.live;
    return '<span class="st st-' + state + '">' + ico(s[1]) + esc(text || s[0]) + '</span>';
  }
  // Same original H layers/placement as the public portfolio. Already-baked icons must not receive a second H.
  const H_TIGHT = { weesh: ['13%', '5%', '4%'], 'stray-map': ['13%', '5%', '4%'], 'property-roi': ['13%', '5%', '4%'],
    chumen: ['11%', '4%', '3%'], 'paper-flick-soldiers': ['11%', '4%', '3%'], rebound: ['9%', '5%', '2.5%'],
    'typeforge-twin-cities': ['11%', '4%', '3%'], 'summit-battle': ['11%', '4%', '3%'], 'vibe-empire': ['11%', '4%', '3%'] };
  const appIco = (a, cls) => {
    const mark = a.icon && !a.iconHasWatermark && a.key !== 'eclawbot' ? ' app-ico-h-' + (a.cat === '遊戲' ? 'game' : 'general') : '';
    const position = H_TIGHT[a.key], style = mark && position ? ' style="--h-size:' + position[0] + ';--h-right:' + position[1] + ';--h-bottom:' + position[2] + '"' : '';
    return '<span class="app-ico' + mark + (cls ? ' ' + cls : '') + '"' + style + '>' + (a.icon ? '<img src="' + esc(a.key === 'eclawbot' ? 'eclaw-icon.png' : a.icon) + '" alt="" width="72" height="72" loading="lazy">' : '<span>' + esc(a.mono) + '</span>') + '</span>';
  };
  function seg(act, cur, items, off) {
    return '<div class="seg" role="group">' + items.map(it => '<button type="button" data-act="' + act + '" data-v="' + it[0] + '" aria-pressed="' + (cur === it[0]) + '"' + (off && off.indexOf(it[0]) >= 0 ? ' disabled' : '') + '>' + it[1] + '</button>').join('') + '</div>';
  }
  const head = (title, sub, tools) => '<header class="vh"><div><h1>' + esc(title) + '</h1>' + (sub ? '<p>' + sub + '</p>' : '') + '</div>' + (tools ? '<div class="vh-tools">' + tools + '</div>' : '') + '</header>';
  const cardHead = (title, sub, tools, subId) => '<header class="card-h"><div class="card-t"><h2>' + title + '</h2>' + (sub != null ? '<p class="sub"' + (subId ? ' id="' + subId + '"' : '') + '>' + sub + '</p>' : '') + '</div>' + (tools ? '<div class="card-tools">' + tools + '</div>' : '') + '</header>';
  const dmCell = (label, value, tip) => '<div class="dm-c"' + (tip ? ' data-tip="' + esc(tip) + '"' : '') + '><span>' + esc(label) + '</span><b>' + esc(value) + '</b></div>';
  const num = v => (v == null ? '—' : V.fmtInt(v));

  function toast(msg) {
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.classList.add('is-out'), 2600);
    setTimeout(() => t.remove(), 3000);
  }
  function copyText(text, okMsg, failMsg) {
    const fail = () => toast(failMsg || '這裡沒辦法自動複製，請切到「表格」再選取');
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0';
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (ok) toast(okMsg); else fail();
      } catch (e) { fail(); }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => toast(okMsg), fallback); else fallback();
  }

  // ---- 警示（由資料層算出來；「確認」存在伺服器，依通知 ID，排程讀得到）--------------
  // Hank 2026-11-13：確認旁邊可以寫對策；按下後側邊欄的點一起消失，排程讀得到有沒有確認與對策。
  // S.plans 是還沒送出的草稿（通知 ID → 文字），重畫時填回去
  const isAcked = D.isAcked;
  const firing = () => D.ALERTS.filter(a => !isAcked(a));
  const ACK_LABEL = text => (String(text || '').trim() ? '確認，送出對策' : '確認，我知道了');

  // ---- 外框：導覽、篩選列 -----------------------------------------------------
  // 看板卡 1359：目前所在的頁面屬於哪個分區（子頁也算進去，例如 #tasks 屬於工作）
  const zoneOf = view => (PAGES[view] || PAGES.overview)[0];
  function navHtml() {
    const n = D.ALERTS.filter(D.needsHank).length;   // 只數真的要他回的；Mac 在處理的在警示頁下面那一區
    const on = zoneOf(S.view);
    return ZONES.map(z => {
      const badge = z[0] === 'monitor' && n ? '<em class="nav-c" aria-label="' + n + ' 件要你回">' + n + '</em>' : '';
      return '<a class="nav-i' + (on === z[0] ? ' is-on' : '') + '" href="#' + z[0] + '"' + (on === z[0] ? ' aria-current="page"' : '') + '>' + ico(z[2]) + '<span>' + z[1] + '</span>' + badge + '</a>';
    }).join('') + (inPane ? '<button type="button" class="nav-i" data-act="palette" aria-label="在這一格搜尋 APP、指標、功能">' + ico('search') + '<span>搜尋</span></button>' : '');   // 右格沒有自己的頂部列，搜尋放在標籤最後
  }
  // 看板卡 1359：手機底部固定五入口（和左欄同一個分區、同一個 active 判斷）
  function bottomNavHtml() {
    const on = zoneOf(S.view);
    return ZONES.map(z => '<a class="bn-i' + (on === z[0] ? ' is-on' : '') + '" href="#' + z[0] + '"' + (on === z[0] ? ' aria-current="page"' : '') + '>' + ico(z[2]) + '<span>' + z[1] + '</span></a>').join('');
  }
  function filtersHtml() {
    const r = RANGES.find(x => x[0] === S.range);
    let h = '<button type="button" class="fbtn" id="f-range" data-act="pop-range" data-pop aria-haspopup="listbox">' + ico('cal') + '<span>' + (S.custom ? '自訂範圍' : r[2]) + '</span>' + ico('chev') + '</button>';
    if (S.custom) h += '<span class="chip">' + esc(win('intro').label) + '<button type="button" data-act="clear-custom" aria-label="取消自訂範圍">' + ico('x') + '</button></span>';
    h += '<label class="fcheck" for="f-compare"><input type="checkbox" id="f-compare" data-bind="compare"' + (S.compare ? ' checked' : '') + '><span>對比前一期</span></label>';
    if (S.view !== 'app') {
      h += '<span class="fsep"></span><button type="button" class="fbtn" id="f-apps" data-act="pop-apps" data-pop aria-haspopup="dialog">' + ico('filter') + '<span>' + (S.apps.size ? '已選 ' + S.apps.size + ' 款 APP' : '全部 APP') + '</span>' + ico('chev') + '</button>';
      if (S.apps.size && S.apps.size <= 3) S.apps.forEach(id => { h += '<span class="chip">' + esc(D.APP[id].short) + '<button type="button" data-act="remove-app" data-v="' + id + '" aria-label="移除 ' + esc(D.APP[id].short) + '">' + ico('x') + '</button></span>'; });
      if (S.apps.size) h += '<button type="button" class="btn-ghost" data-act="clear-filters">清除</button>';
    }
    return h + '<span class="f-r muted">' + (S.custom ? '所有指標都看這一段' : '每一項的期間對齊到它最新的資料') + '・讀取於 ' + V.fStamp(D.T0) + '</span>';
  }
  // 看板卡 1359：頂列警示鈴鐺的數字＝真的要 Hank 回的件數（和側欄監控的數字同一個來源）
  function syncAlertBell() {
    const b = $('#alert-btn'); if (!b) return;
    const n = D.ALERTS.filter(D.needsHank).length, dot = $('#alert-dot');
    b.setAttribute('aria-label', n ? '警示：' + n + ' 件要你回' : '警示');
    if (dot) { dot.textContent = n; dot.hidden = !n; }
  }
  function syncChrome() {
    $('#nav').innerHTML = navHtml();
    const bn = $('#bottom-nav'); if (bn) bn.innerHTML = bottomNavHtml();
    // 看板卡 1359：左欄只剩五個分區入口，APP 快捷清單改走「應用｜應用管理 → APP 清單」
    $('#side-apps').innerHTML = '';
    // 看板卡 1359：新總覽沒有指標磚，篩選列只留在績效指標／APP 頁
    const f = $('#filters'), show = S.view === 'kpi' || S.view === 'apps' || S.view === 'app';
    const wishlist = S.view === 'app' && D.APP[S.app] && D.APP[S.app].key === D.WISHLIST;
    f.hidden = !show || wishlist;
    f.innerHTML = show && !wishlist ? filtersHtml() : '';
    syncLiveUi();
    syncQuota();
    syncAlertBell();
  }
  // ---- Claude 週用量（右上角的電池）---------------------------------------------
  // Hank 2026-11-13「右上角用類似電池量來顯示claude剩餘周用量 用不消耗token的更新方式」：
  // 讀數由 Mac 送來，約每小時更新一次，匯入後這裡畫成電池：滿＝還沒用
  // 看板卡 1484：超過 2 小時電池旁直接顯示「N 小時前」；超過 24 小時（或沒有更新時間）
  // 不顯示百分比，改顯示「讀數太舊」，不要只變淡讓人以為是現在的數字
  const QUOTA_STALE = 2 * 3600000;
  const QUOTA_TOO_OLD = 24 * 3600000;
  // 看板卡 1431：resetsAt 已過（剛好等於也算）就不能再顯示重設前的舊 %，新讀數進來才恢復
  const quotaReset = (w, now) => !!(w && w.resetsAt && w.resetsAt <= now);
  const quotaResetAt = ts => {
    const d = new Date(ts + 8 * 3600000);
    return String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + String(d.getUTCDate()).padStart(2, '0') + ' ' +
      String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  };
  function quotaView() {
    const q = D.quota();
    if (!q) return null;
    const now = D.hubAt || Date.now();
    const w = q.windows.find(x => x.id === 'week') || q.windows[0];
    const left = Math.max(0, Math.min(100, Math.round(100 - w.usedPct)));
    const reset = quotaReset(w, now);
    const ageMs = q.at ? now - q.at : null;
    const tooOld = ageMs === null || ageMs > QUOTA_TOO_OLD;
    return { q: q, w: w, now: now, reset: reset, left: left, ageMs: ageMs, ageHours: ageMs === null ? null : Math.floor(ageMs / 3600000), tooOld: tooOld, lvl: reset || tooOld ? 'reset' : left <= 15 ? 'crit' : left <= 35 ? 'warn' : 'ok', stale: ageMs === null || ageMs > QUOTA_STALE };
  }
  function syncQuota() {
    const b = $('#quota'), v = quotaView();
    if (!b) return;
    b.hidden = !v;
    if (!v) return;
    b.className = 'quota is-' + v.lvl + (v.stale ? ' is-stale' : '');
    if (v.reset) {
      b.setAttribute('aria-label', 'Claude 本週額度 ' + quotaResetAt(v.w.resetsAt) + ' 已重設，等下一次讀數');
      b.title = 'Claude 本週額度：已重設，等下一次讀數';
      $('#quota-fill').setAttribute('width', '0');
      $('#quota-text').textContent = '已重設';
      return;
    }
    if (v.tooOld) {
      const age = v.ageHours === null ? '讀不到更新時間' : '讀數是 ' + v.ageHours + ' 小時前的';
      b.setAttribute('aria-label', 'Claude 本週用量讀數太舊，' + age + '，等下一次讀數');
      b.title = 'Claude 本週用量：讀數太舊（' + age + '）';
      $('#quota-fill').setAttribute('width', '0');
      $('#quota-text').textContent = '讀數太舊';
      return;
    }
    const ageNote = v.stale ? '，讀數是 ' + v.ageHours + ' 小時前的' : '';
    b.setAttribute('aria-label', 'Claude 本週用量還剩 ' + v.left + '%，已用 ' + Math.round(v.w.usedPct) + '%' + ageNote);
    b.title = 'Claude 本週用量：還剩 ' + v.left + '%' + (v.stale ? '（' + v.ageHours + ' 小時前）' : '');
    $('#quota-fill').setAttribute('width', (v.left / 100 * 19).toFixed(1));
    $('#quota-text').textContent = v.left + '%' + (v.stale ? '・' + v.ageHours + ' 小時前' : '');
  }
  function quotaPopHtml() {
    const v = quotaView();
    if (!v) return '<div class="menu"><h3>Claude 用量</h3><p>還沒有讀數。</p></div>';
    const when = w => {
      if (!w.resetsAt) return w.resetsText ? esc(w.resetsText) + ' 重置' : '';
      if (quotaReset(w, v.now)) return quotaResetAt(w.resetsAt) + ' 已重設，等下一次讀數';
      const d = new Date(w.resetsAt + 8 * 3600000), ms = w.resetsAt - v.now, days = Math.floor(ms / 86400000), hours = Math.floor(ms % 86400000 / 3600000);
      return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ' 重置' +
        (ms > 0 ? '（還有 ' + (days ? days + ' 天 ' : '') + hours + ' 小時）' : '');
    };
    const head = v.reset
      ? '<p>額度 ' + quotaResetAt(v.w.resetsAt) + ' 已重設，等下一次讀數。</p>'
      : v.tooOld
        ? '<p>讀數太舊' + (v.ageHours === null ? '（讀不到更新時間）' : '（' + v.ageHours + ' 小時前）') + '，不顯示百分比，等下一次讀數。</p>'
        : '<p>本週還剩 <b>' + v.left + '%</b>，已用 ' + Math.round(v.w.usedPct) + '%。' + (v.stale ? '這是 ' + v.ageHours + ' 小時前的讀數。' : '') + '用完之後所有 Claude 排程會停到重置為止。</p>';
    return '<div class="menu q-menu"><h3>Claude 用量' + (v.q.plan ? '・' + esc(v.q.plan) + ' 方案' : '') + '</h3>' + head + '<ul class="q-list">' +
      v.q.windows.map(w => '<li><span>' + esc(w.label) + '</span><b>' + (quotaReset(w, v.now) ? '已重設' : v.tooOld ? '讀數太舊' : '已用 ' + Math.round(w.usedPct) + '%') + '</b><em>' + when(w) + '</em></li>').join('') + '</ul><p class="muted">' +
      (v.q.at ? '讀數更新於 <span data-ago="' + v.q.at + '"></span>' + (v.stale ? '，已經 ' + v.ageHours + ' 小時沒更新' : '') + '。' : '') + '由 Mac 送來，約每小時更新一次。</p></div>';
  }
  function syncLiveUi() {
    const p = $('#live-pill');
    // 最近一次重讀沒連上伺服器（lost）：畫面是上一次讀到的數字。這是這個頁面的連線狀況，不算成來源的警示。
    // 伺服器回了錯誤（failed，多半是它換版的那幾秒）：畫面也是上一次讀到的數字；連續讀不到滿 90 秒才發「營運數據讀不到」的警示
    const read = S.live ? D.liveRead() : 'ok', lost = read === 'lost', failed = read === 'failed';
    p.classList.toggle('is-paused', !S.live || lost || failed);
    p.classList.toggle('is-lost', lost || failed);
    p.setAttribute('aria-pressed', String(S.live));
    $('#live-text').textContent = !S.live ? '已暫停' : lost ? '連不上，稍後重讀' : failed ? '伺服器回錯誤，稍後重讀' : '自動更新';
    const b = $('#live-btn');
    if (b) b.innerHTML = S.live ? ico('pause') + '暫停' : ico('play') + '繼續';
  }

  // ---- 總覽 ------------------------------------------------------------------
  const lastKnown = arr => { for (let i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return arr[i]; return null; };
  const sumKnown = arr => { let s = null; arr.forEach(v => { if (v != null) s = (s || 0) + v; }); return s; };
  function nowValues() {
    const o = D.ops, l = o.listing, rec = o.recent, ws = o.workers;
    const cpu = ws.filter(w => w.cpuCorePercent != null);
    const okN = ws.filter(w => (w.processOnline !== false || D.betweenRounds(w)) && w.health !== 'unhealthy' && w.health !== 'degraded').length;
    return {
      listed: l && l.today ? l.today.count : null,
      work: rec ? sumKnown(rec.work) : null,
      cpu: cpu.length ? cpu.reduce((s, w) => s + w.cpuCorePercent, 0) : rec ? lastKnown(rec.cpu) : null,
      msgs: D.todayValue('eclawMessages', 'eclawbot'), msgsPrev: D.RAW.eclawMessages ? D.total('messages', [D.BYKEY.eclawbot].filter(Boolean), D.today - 1, D.today) : null,
      okN: okN, total: ws.length,
      svcOk: D.services.filter(x => x.now && x.now.ok === true).length, svcKnown: D.services.filter(x => x.now && x.now.ok != null).length
    };
  }
  const svcState = x => (!x.now || x.now.ok == null ? ['live', '還沒檢查'] : x.now.ok ? ['ok', '正常・' + x.now.ms + ' ms'] : ['crit', x.now.status ? '回了 ' + x.now.status : '沒有回應']);
  function nowStripHtml() {
    const cell = (k, label, unit) => '<div class="now-c"><span class="now-l">' + label + '</span><span class="now-v"><b id="now-' + k + '">—</b>' + (unit ? '<em>' + unit + '</em>' : '') + '</span><span class="tc now-s" data-now="' + k + '" aria-hidden="true"></span></div>';
    return '<section class="now" aria-label="現在的狀況"><div class="now-h"><span class="now-t"><i class="pulse"></i>現在</span><span class="muted" id="now-clock"></span></div><div class="now-g">' +
      cell('listed', 'Wishlist 今日上架', '件') + cell('work', 'AI 完成工作・24 小時', '件') +
      '<div class="now-c"><span class="now-l">EClaw 今日訊息</span><span class="now-v"><b id="now-msgs">—</b><em>則</em></span><span class="now-x muted" id="now-msgs-x"></span></div>' +
      '<a class="now-c is-link" href="#live"><span class="now-l">後台服務</span><span class="now-v"><b id="now-svc">—</b><em id="now-svc-x"></em></span><span class="svc-dots" id="now-svc-dots"></span></a>' +
      '<a class="now-c is-link" href="#live"><span class="now-l">AI worker</span><span class="now-v"><b id="now-ok">—</b><em id="now-ok-x"></em></span><span class="svc-dots" id="now-dots"></span></a>' +
      '<a class="now-c is-link" href="#alerts"><span class="now-l">觸發中的警示</span><span class="now-v"><b id="now-al">—</b><em>件</em></span><span class="now-x" id="now-al-x"></span></a></div></section>';
  }
  function mountNow(el) {
    const charts = {}, SER = { listed: 'listed', work: 'work' };
    const paint = () => {
      const clock = $('#now-clock');
      if (!clock) return;
      const o = D.ops, n = nowValues(), rec = o.recent, seen = Date.parse(o.updatedAt.latestStatus || '') || 0;
      clock.textContent = o.ok ? '營運數據更新於 ' + (seen ? V.fAgo(Date.now() - seen) : '—') : '營運數據讀不到';
      $('#now-listed').textContent = num(n.listed);
      $('#now-work').textContent = num(n.work);
      $('#now-svc').textContent = n.svcKnown ? n.svcOk : '—';
      $('#now-svc-x').textContent = n.svcKnown ? '／' + n.svcKnown + ' 正常' : '';
      $('#now-svc-dots').innerHTML = D.services.map(x => { const st = svcState(x); return '<i class="sd sd-' + st[0] + '" data-tip="' + esc(x.name + '\n' + st[1]) + '"></i>'; }).join('');
      $('#now-msgs').textContent = num(n.msgs);
      $('#now-msgs-x').textContent = n.msgsPrev == null ? '' : '昨天 ' + V.fmtInt(n.msgsPrev) + ' 則';
      $('#now-ok').textContent = n.total ? n.okN : '—';
      $('#now-ok-x').textContent = n.total ? '／' + n.total + ' 正常' : '';
      $('#now-dots').innerHTML = o.workers.map(w => { const h = workerState(w); return '<i class="sd sd-' + (h[0] === 'info' ? 'live' : h[0]) + '" data-tip="' + esc(w.name + '\n' + h[1] + (h[2] ? '\n' + h[2] : '')) + '"></i>'; }).join('');
      const f = firing(), crit = f.filter(a => a.sev === 'crit').length, warn = f.filter(a => a.sev === 'warn').length;
      $('#now-al').textContent = f.length;
      $('#now-al-x').innerHTML = f.length ? (crit ? pill('crit', '嚴重 ' + crit) : '') + (warn ? pill('warn', '警告 ' + warn) : '') + (f.length - crit - warn ? pill('info', '提醒 ' + (f.length - crit - warn)) : '') : pill('ok', '沒有異常');
      $$('[data-now]', el).forEach(host => {
        const k = host.dataset.now, vals = rec ? rec[SER[k]] : null;
        if (!vals || !anyKnown(vals)) { if (charts[k]) { charts[k].destroy(); delete charts[k]; } host.textContent = ''; return; }
        const cfg = { compact: true, x: rec.x, step: HOUR, series: [{ key: k, name: k, color: 'var(--s1)', style: 'area', values: vals }], zero: true, fmt: String };
        if (charts[k]) charts[k].update(cfg); else charts[k] = V.timeChart(host, cfg);
      });
    };
    paint();
    liveHooks.push(paint);
  }
  function kpiCalc(key, apps) {
    const R = win(key), P = prevOf(R);
    const cur = D.total(key, apps, R.from, R.to), prev = prevTotal(key, apps, P), tgt = D.target(key, apps, R.from, R.to);
    const den = denOf(key, apps, R, P);
    return { key: key, R: R, P: P, cur: cur, prev: prev, tgt: tgt, d: delta(key, cur, prev, den[0], den[1]), a: attain(cur, tgt), cov: D.coverage(key, apps, R.from, R.to) };
  }
  function tilesHtml(keys, apps) {
    return '<section class="tiles" aria-label="績效指標">' + keys.map(k => {
      const c = kpiCalc(k, apps), def = M[k], sel = S.metric === k;
      const span = spanText(c.R) + '・' + endNote(k, true) + (c.cov.known && c.cov.known < c.cov.days ? '・' + c.cov.known + ' 天有資料' : '');
      return '<button type="button" class="tile' + (sel ? ' is-sel' : '') + '" data-act="pick-metric" data-v="' + k + '" aria-pressed="' + sel + '" title="' + esc(def.note + '。點一下，下面的走勢圖換成這一項') + '">' +
        '<span class="tile-l">' + esc(def.name) + (def.type === 'level' ? '<em>日均</em>' : '') + '</span>' +
        '<span class="tile-v">' + fv(k, c.cur) + '</span>' +
        '<span class="tile-d">' + deltaHtml(k, c.d) + '<em>' + cmpLabel(c.R) + '</em></span>' +
        '<span class="tc tile-s" data-spark="' + k + '" aria-hidden="true"></span>' +
        '<span class="tile-m">' + (c.a ? meterHtml(c.a, '達成率') + '<em>目標 ' + fv(k, c.tgt) + '・達成 ' + Math.round(c.a.ratio * 100) + '%（' + ATT[c.a.state][0] + '）</em>' : '') + '<em>' + esc(span) + '</em></span></button>';
    }).join('') + '</section>';
  }
  function mountTiles(el, apps) {
    $$('[data-spark]', el).forEach(host => {
      const k = host.dataset.spark, R = win(k), P = prevOf(R), cur = D.series(k, apps, R.from, R.step, R.n);
      if (!anyKnown(cur)) return;
      const series = [{ key: 'cur', name: '本期', color: 'var(--s1)', style: 'area', values: cur }];
      if (S.compare && canCompare(k, P)) series.push({ key: 'prev', name: '前一期', color: 'var(--deemph)', style: 'dash', values: D.series(k, apps, P.from, R.step, R.n) });
      V.timeChart(host, { compact: true, x: cur.map((_, i) => i), step: 1, series: series, zero: M[k].type === 'count', fmt: String });
    });
  }
  function metricOptions(keys) {
    return D.GROUPS.map(g => {
      const list = keys.filter(k => M[k].group === g);
      return list.length ? '<optgroup label="' + g + '">' + list.map(k => '<option value="' + k + '"' + (k === S.metric ? ' selected' : '') + '>' + esc(M[k].name) + '</option>').join('') + '</optgroup>' : '';
    }).join('');
  }
  function explorerHtml(cls, keys, appMode) {
    const def = M[S.metric], canPlat = !!def.plat;
    if (S.breakdown === 'plat' && !canPlat) S.breakdown = 'total';
    if (S.breakdown === 'cat' && appMode) S.breakdown = 'total';
    const bd = appMode ? [['total', '總計'], ['plat', '依平台']] : [['total', '總計'], ['plat', '依平台'], ['cat', '依類別']];
    return '<section class="card ' + cls + '" id="explorer">' + cardHead('走勢', '', '<label class="sr-only" for="ex-metric">指標</label><select class="sel" id="ex-metric" data-bind="metric">' + metricOptions(keys) + '</select>' +
      seg('breakdown', S.breakdown, bd, canPlat ? null : ['plat']) + seg('ex-view', S.exView, [['chart', '圖表'], ['table', '表格']]) +
      '<button type="button" class="btn-ghost" data-act="copy-csv" data-v="explorer">' + ico('copy') + '複製 CSV</button>', 'ex-sub') +
      '<div class="legend" id="ex-legend" hidden></div><div class="tc ex-chart" id="ex-chart"></div><div id="ex-table" hidden></div>' +
      '<p class="hint">' + ico('info') + '<span>在圖上拖曳一段時間可以放大，點一下釘住數值。沒有長條或線的日子，是來源沒有那一天的資料。</span></p></section>';
  }
  function explorerCfg(apps, R, P) {
    const key = S.metric, def = M[key], cnt = def.type === 'count';
    let series, stacked = false;
    if (S.breakdown === 'plat') {
      series = D.PLATS.filter(p => def.plat && def.plat[p[0]]).map((p, i) => ({ key: p[0], name: p[1], color: 'var(--s' + (i + 1) + ')', style: cnt ? 'bar' : 'line', values: D.platSeries(key, apps, p[0], R.from, R.step, R.n) })).filter(s => anyKnown(s.values));
      stacked = cnt;
    } else if (S.breakdown === 'cat') {
      series = D.CATS.map((c, i) => ({ key: c, name: c, color: 'var(--s' + (i % 8 + 1) + ')', style: cnt ? 'bar' : 'line', values: D.series(key, apps.filter(a => a.cat === c), R.from, R.step, R.n) })).filter(s => anyKnown(s.values));
      stacked = cnt;
    } else {
      series = [{ key: 'cur', name: R.custom ? '選取的範圍' : '本期', color: 'var(--s1)', style: cnt ? 'bar' : 'line', values: D.series(key, apps, R.from, R.step, R.n) }];
      if (S.compare && canCompare(key, P)) series.push({ key: 'prev', name: '前一期', color: 'var(--deemph)', style: 'dash', values: D.series(key, apps, P.from, R.step, R.n) });
    }
    const total = S.breakdown === 'total', tgt = total ? D.target(key, apps, R.from, R.from + R.step) : null;
    const denCur = def.type === 'ratio' ? D.series(def.den, apps, R.from, R.step, R.n) : null;
    const denPrev = def.type === 'ratio' ? D.series(def.den, apps, P.from, R.step, R.n) : null;
    return {
      x: xs(R), step: R.step * DAY, series: series, stacked: stacked, fmt: fmtOf(def), axisFmt: V.axisFmt(def.fmt), zero: def.type !== 'ratio', integer: def.type === 'count' && !def.frac,
      group: 'main', label: def.name + '，' + R.label + '，' + stepName(R) + '一格。用左右方向鍵逐格讀數值。',
      threshold: tgt == null ? null : { value: tgt, kind: 'target', label: '目標 ' + fv(key, tgt) + (R.step >= 7 ? '／週' : '／天') },
      tipExtra: total && series.length > 1 ? i => { const d = delta(key, series[0].values[i], series[1].values[i], denCur && denCur[i], denPrev && denPrev[i]); return d ? '對比前一期 ' + deltaText(d) : ''; } : null,
      onBrush: setCustom
    };
  }
  function mountExplorer(el, apps) {
    const host = $('#ex-chart', el);
    if (!host) return;
    const key = S.metric, def = M[key], R = win(key), P = prevOf(R), tableEl = $('#ex-table', el), cfg = explorerCfg(apps, R, P);
    $('#ex-sub', el).textContent = def.name + '・' + spanText(R) + '・' + stepName(R) + '・' + endNote(key) + (S.compare && S.breakdown === 'total' && !canCompare(key, P) ? '・前一期還沒有完整的紀錄，不比較' : '') + '・' + def.note;
    if (!cfg.series.some(s => anyKnown(s.values))) {
      host.outerHTML = '<p class="empty">' + (apps.length === D.APPS.length ? '這段期間沒有「' + esc(def.name) + '」的資料。' : '選取的 APP 在這段期間沒有「' + esc(def.name) + '」的資料。') + '</p>';
      tableEl.hidden = true;
      delete CH.explorer;
      return;
    }
    host.hidden = S.exView === 'table';
    tableEl.hidden = S.exView !== 'table';
    const chart = CH.explorer = V.timeChart(host, cfg);
    const refresh = () => { if (S.exView === 'table') tableEl.replaceChildren(V.dataTable(chart.cfg, chart.hidden)); };
    V.legend($('#ex-legend', el), chart, refresh);
    refresh();
  }
  function rankHtml(key, cls) {
    const def = M[key], R = win(key), P = prevOf(R);
    const rows = D.APPS.filter(a => D.hasData(key, a)).map(a => { const cur = D.total(key, [a], R.from, R.to), den = denOf(key, [a], R, P); return { a: a, cur: cur, d: delta(key, cur, prevTotal(key, [a], P), den[0], den[1]) }; }).filter(r => r.cur != null).sort((x, y) => y.cur - x.cur);
    const max = rows.length ? rows[0].cur : 0, sum = def.type === 'count' ? rows.reduce((s, r) => s + r.cur, 0) : 0;
    const list = S.rankAll ? rows : rows.slice(0, 9);
    return '<section class="card ' + cls + '" id="rank">' + cardHead('各 APP 排行', esc(def.name) + '・' + spanText(R) + '・點一列，整頁只看那一款') + (rows.length ? '<div class="rank">' + list.map(r => {
      const on = S.apps.has(r.a.id), share = sum ? r.cur / sum * 100 : null;
      const tip = r.a.name + '\n' + def.name + ' ' + fv(key, r.cur) + (share != null ? '，佔全部的 ' + share.toFixed(1) + '%' : '') + '\n' + (on ? '點一下：取消只看這一款' : '點一下：整頁只看這一款');
      return '<div class="rank-r' + (on ? ' is-on' : '') + (S.apps.size && !on ? ' is-dim' : '') + '" role="button" tabindex="0" aria-pressed="' + on + '" data-act="toggle-app" data-v="' + r.a.id + '" data-tip="' + esc(tip) + '">' + appIco(r.a) + '<span class="rank-n">' + esc(r.a.short) + '</span><span class="rank-b"><i style="width:' + (max > 0 ? Math.max(r.cur > 0 ? 1.5 : 0, r.cur / max * 100) : 0).toFixed(1) + '%"></i></span><b class="rank-v">' + fv(key, r.cur) + '</b>' + deltaHtml(key, r.d) + '<a class="rank-go" href="#app-' + r.a.id + '" aria-label="開啟 ' + esc(r.a.name) + '" data-stop>' + ico('next') + '</a></div>';
    }).join('') + '</div>' + (rows.length > 9 ? '<button type="button" class="btn-ghost more" data-act="rank-all">' + (S.rankAll ? '只看前 9 名' : '顯示全部 ' + rows.length + ' 款') + '</button>' : '') : '<p class="empty">這段期間沒有任何 APP 有這一項的資料。</p>') + '</section>';
  }
  function multiplesHtml(apps) {
    const key = S.metric, def = M[key], R = win(key), list = apps.filter(a => D.hasData(key, a) && anyKnown(D.appSeries(a, key, R.from, R.step, R.n))), skipped = apps.length - list.length;
    if (!list.length) return '';
    return '<section class="card" id="multiples">' + cardHead('各 APP 走勢', esc(def.name) + '・' + spanText(R) + '・游標會同步到每一格' + (skipped ? '・另有 ' + skipped + ' 款沒有這項數據' : ''), seg('sm-scale', S.smScale, [['own', '各自刻度'], ['same', '同一刻度']])) +
      '<div class="sm-g">' + list.map(a => { const st = D.appState(a); return '<div class="sm"><div class="sm-h">' + appIco(a) + '<a class="sm-n" href="#app-' + a.id + '">' + esc(a.short) + '</a>' + (st === 'crit' || st === 'warn' ? '<span class="sr-only">' + STATE[st][0] + '</span>' + ico(st, 'sa-i st-' + st) : '') + '</div><div class="sm-v"><b data-smv></b><span class="muted" data-smt></span></div><div class="tc sm-c" data-sm="' + a.id + '"></div></div>'; }).join('') + '</div></section>';
  }
  function mountMultiples(el) {
    const key = S.metric, def = M[key], R = win(key), x = xs(R), f = fmtOf(def);
    let lo = Infinity, hi = -Infinity;
    const data = {};
    $$('[data-sm]', el).forEach(host => {
      const v = data[host.dataset.sm] = D.appSeries(D.APP[host.dataset.sm], key, R.from, R.step, R.n);
      for (const y of v) if (y != null) { if (y < lo) lo = y; if (y > hi) hi = y; }
    });
    $$('[data-sm]', el).forEach(host => {
      const id = host.dataset.sm, v = data[id], card = host.parentNode, vEl = $('[data-smv]', card), tEl = $('[data-smt]', card);
      const rest = () => { vEl.textContent = fv(key, D.total(key, [D.APP[id]], R.from, R.to)); tEl.textContent = def.type === 'count' ? '合計' : def.type === 'level' ? '日均' : '整段'; };
      rest();
      V.timeChart(host, {
        compact: true, hover: true, tooltip: false, group: 'main', x: x, step: R.step * DAY, zero: def.type !== 'ratio',
        domain: S.smScale === 'same' ? [def.type === 'ratio' ? lo : 0, hi > 0 ? hi : 1] : null,
        series: [{ key: id, name: D.APP[id].short, color: 'var(--s1)', style: 'area', values: v }], fmt: f,
        onHover: i => { if (i < 0) return rest(); vEl.textContent = v[i] == null ? '—' : f(v[i]); tEl.textContent = R.step >= 7 ? V.fDate(x[i]) + ' 那一週' : V.fDate(x[i]); },
        onClick: () => { location.hash = 'app-' + id; }
      });
    });
  }
  function alertsCardHtml() {
    const list = D.byUrgency(D.ALERTS);
    return '<section class="card c-6">' + cardHead('需要注意', '由目前的數字算出來，條件解除就會消失', '<a class="btn-ghost" href="#alerts">全部警示' + ico('next') + '</a>') + '<div class="al-mini">' +
      (list.length ? list.slice(0, 6).map(a => '<a class="alm" href="#alerts">' + pill(a.sev, SEV[a.sev]) + '<span class="alm-t"><b>' + esc(a.title) + '</b><em>' + (isAcked(a) ? '已確認・' : '') + esc(a.detail) + '</em></span></a>').join('') : '<p class="empty">目前沒有需要處理的警示。</p>') + '</div></section>';
  }
  // 每一個來源多久以前更新
  function freshCardHtml(cls) {
    const rows = D.sourceRows().filter(r => r.state !== 'none');
    return '<section class="card ' + (cls || 'c-6') + '">' + cardHead('資料新鮮度', '每一個來源最後一次更新的時間', '<a class="btn-ghost" href="#sources">全部來源' + ico('next') + '</a>') + '<ol class="feed">' +
      rows.map(r => '<li><span class="feed-k' + (r.state === 'crit' ? ' fk-incident' : '') + '">' + (r.state === 'ok' ? '正常' : r.state === 'warn' ? '沒更新' : '讀不到') + '</span><span class="feed-t"><b>' + esc(r.name) + '</b>　' + esc(r.note) + '</span><time class="muted"' + (r.last ? ' data-ago="' + r.last + '"' : '') + '>' + (r.last ? '' : '—') + '</time></li>').join('') + '</ol></section>';
  }
  // 帳號註冊人數（只有數量）：有帳號的 APP 排前面；沒有帳號功能的收在最後一行，不湊數字
  function accountsCardHtml(cls) {
    const rows = D.accounts || [], has = rows.filter(r => r.status === 'connected' || r.status === 'not_connected'), none = rows.filter(r => r.status === 'none'), unknown = rows.filter(r => r.status === 'unknown');
    const short = r => { const a = D.BYKEY[r.app]; return a ? a.short : r.name; };
    const cell = (label, v, wired) => '<div><dt>' + label + '</dt><dd>' + (wired && v != null ? V.fmtInt(v) : '<span class="muted">資料來源未接</span>') + '</dd></div>';
    const body = has.length ? '<div class="acc-list">' + has.map(r => {
      const a = D.BYKEY[r.app], wired = r.status === 'connected';
      return '<div class="acc-r"><div class="acc-n">' + (a ? '<a href="#app-' + a.id + '">' + esc(short(r)) + '</a>' : esc(short(r))) + '</div><dl class="acc-v">' +
        cell('總註冊人數', r.total, wired) + cell('近 7 天新增', r.new7d, wired) + cell('近 30 天新增', r.new30d, wired) + '</dl>' +
        '<p class="acc-s">' + esc(r.source || '—') + (r.observedAt ? '・讀取於 <span data-ago="' + r.observedAt + '"></span>' : '') + (r.note ? '<br>' + esc(r.note) : '') + '</p></div>';
    }).join('') + '</div>' : '<p class="empty">還沒有帳號資料。</p>';
    const tail = (none.length ? '<p class="muted acc-none">無帳號功能：' + none.map(r => esc(short(r))).join('、') + '</p>' : '') +
      (unknown.length ? '<p class="muted acc-none">還沒確認有沒有帳號：' + unknown.map(r => esc(short(r)) + '（' + esc(r.note || '') + '）').join('、') + '</p>' : '');
    return '<section class="card ' + (cls || 'c-12') + '">' + cardHead('帳號註冊人數', '只計有帳號註冊功能的 APP；只有數量，不含任何帳號資料') + body + tail + '</section>';
  }
  // ---- 兒童 App 遊玩量（#431）----------------------------------------------------
  // 位置：總覽「績效指標」tiles 正下方，全寬卡（c-12），照「帳號註冊人數」全寬卡既有模式。
  // 數字全部來自 D.kidsEvents（後端在 hub/data 讀 kids_event_daily 彙總）；這裡不產生任何數字。
  // 口徑：遊玩量＝app_open 開啟次數；完成量＝first_complete 首次完成次數；回訪量＝return 回訪次數（D1/D7/D30 合計）。
  // 沒有唯一識別，畫面一律寫「次數」，不寫「人數」。pay_success 是家長自行申報確認，主表不顯示。
  const kidsDays = k => (k && Array.isArray(k.days) ? k.days : []);
  const kidsSlice = (values, range) => (Array.isArray(values) ? values.slice(Math.max(0, values.length - (range === '7d' ? 7 : 30))) : null);
  const kidsSeries = (k, appId, metric, range) => {
    const a = k && k.apps && k.apps[appId];
    return a && a.daily ? kidsSlice(a.daily[metric], range) : null;
  };
  // 內部缺口：前後都有資料、唯獨這天是 null 的日子（開頭尚未開始記錄的 null 段不算缺口）。
  function kidsGaps(values) {
    const gaps = [];
    for (let i = 0; i < values.length; i++) {
      if (values[i] !== null) continue;
      let before = false, after = false;
      for (let j = 0; j < i; j++) if (values[j] != null) { before = true; break; }
      for (let j = i + 1; j < values.length; j++) if (values[j] != null) { after = true; break; }
      if (before && after) gaps.push(i);
    }
    return gaps;
  }
  const kidsSeg = (act, cur, items, label) => '<div class="kids-ctl"><span class="kids-ctl-l">' + esc(label) + '</span><div class="seg" role="group" aria-label="' + esc(label) + '">' +
    items.map(it => '<button type="button" data-act="' + act + '" data-v="' + it[0] + '" aria-pressed="' + (cur === it[0]) + '">' + it[1] + '</button>').join('') + '</div></div>';
  const kidsTrendWord = t => (t.dir > 0 ? ['上升 ↗', 'kids-up'] : t.dir < 0 ? ['下降 ↘', 'kids-down'] : ['持平 →', 'kids-flat']);
  function kidsTrendSvg(k, metric, range, compact) {
    const days = kidsSlice(kidsDays(k), range), n = days.length, maWin = KIDS_MA[range];
    if (!n) return '';
    const W = compact ? 360 : 1000, H = compact ? 300 : 380;
    const m = compact ? { l: 46, r: 8, t: 18, b: 28 } : { l: 64, r: 16, t: 24, b: 32 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const data = {};
    let hi = 0;
    for (const [id] of KIDS_APPS) {
      const v = kidsSeries(k, id, metric, range);
      if (!v || !v.some(x => x != null)) continue;
      const ma = V.kidsMovingAverage(v, maWin);
      data[id] = { v: v, ma: ma };
      for (const x of v.concat(ma)) if (x != null && x > hi) hi = x;
    }
    const niceMax = v => { if (!(v > 0)) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
    const max = niceMax(hi);
    const ticks = compact ? [0, max / 2, max] : [0, max / 4, max / 2, max * 3 / 4, max];
    const X = i => m.l + (n <= 1 ? pw / 2 : i * pw / (n - 1));
    const Y = v => m.t + ph * (1 - v / max);
    const fDay = iso => iso.slice(5, 7) + '/' + iso.slice(8, 10);
    const linePath = vals => { let d = '', pen = false; for (let i = 0; i < n; i++) { const v = vals[i]; if (v == null) { pen = false; continue; } d += (pen ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1); pen = true; } return d; };
    let s = '';
    for (const t of ticks) {
      const y = Math.round(Y(t)) + 0.5;
      s += '<line x1="' + m.l + '" y1="' + y + '" x2="' + (m.l + pw) + '" y2="' + y + '" class="kids-grid"/>';
      s += '<text x="' + (m.l - 8) + '" y="' + (y + 4) + '" text-anchor="end" class="kids-tick">' + V.fmtInt(t) + '</text>';
    }
    const xPick = compact ? [0, Math.floor((n - 1) / 3), Math.floor(2 * (n - 1) / 3), n - 1] : (() => { const out = [], step = Math.max(1, Math.ceil(n / 7)); for (let i = 0; i < n; i += step) out.push(i); if (out[out.length - 1] !== n - 1) out.push(n - 1); return out; })();
    for (const i of [...new Set(xPick)]) {
      s += '<text x="' + X(i).toFixed(1) + '" y="' + (m.t + ph + 18) + '" text-anchor="' + (i === n - 1 ? 'end' : 'middle') + '" class="kids-tick">' + fDay(days[i]) + '</text>';
    }
    for (const [id] of KIDS_APPS) {
      const d = data[id];
      if (!d) continue;
      const color = KIDS_COLORS[id], lp = linePath(d.v), mp = linePath(d.ma);
      if (lp) s += '<path d="' + lp + '" fill="none" stroke="' + color + '" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>';
      if (mp) s += '<path d="' + mp + '" fill="none" stroke="' + color + '" stroke-width="2" stroke-dasharray="7 6" opacity="0.7"/>';
      for (let i = 0; i < n; i++) if (d.v[i] != null) s += '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(d.v[i]).toFixed(1) + '" r="' + (compact ? 3 : 4) + '" fill="var(--panel)" stroke="' + color + '" stroke-width="2"/>';
    }
    // 缺口標示：虛線圈＋短虛線；第一個缺口加「M/D 無資料」文字，其餘只畫圈（caption 會列出全部缺口日期）。
    let labeled = false;
    for (const [id] of KIDS_APPS) {
      const d = data[id];
      if (!d) continue;
      for (const gi of kidsGaps(d.v)) {
        let cy = d.ma[gi] != null ? Y(d.ma[gi]) : null;
        if (cy == null) {
          let a = null, b = null;
          for (let j = gi - 1; j >= 0; j--) if (d.v[j] != null) { a = d.v[j]; break; }
          for (let j = gi + 1; j < n; j++) if (d.v[j] != null) { b = d.v[j]; break; }
          cy = a != null && b != null ? Y((a + b) / 2) : a != null ? Y(a) : b != null ? Y(b) : Y(max / 2);
        }
        const cx = X(gi);
        if (!labeled) {
          const ty = Math.max(m.t + 12, cy - 32);
          s += '<text x="' + cx.toFixed(1) + '" y="' + ty.toFixed(1) + '" text-anchor="middle" class="kids-tick">' + fDay(days[gi]) + ' 無資料</text>';
          s += '<line x1="' + cx.toFixed(1) + '" y1="' + (ty + 6).toFixed(1) + '" x2="' + cx.toFixed(1) + '" y2="' + (cy - 8).toFixed(1) + '" stroke="var(--ink-3)" stroke-width="1.5" stroke-dasharray="3 3"/>';
          labeled = true;
        }
        s += '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="5" fill="none" stroke="var(--ink-3)" stroke-width="2" stroke-dasharray="3 3"/>';
      }
    }
    return s;
  }
  function kidsTrendHtml() {
    const k = D.kidsEvents;
    if (!k) return '';
    const metric = S.kidsMetric, range = S.kidsRange, maWin = KIDS_MA[range];
    const mName = KIDS_METRICS.find(x => x[0] === metric)[1], rName = KIDS_RANGES.find(x => x[0] === range)[1];
    const days = kidsSlice(kidsDays(k), range);
    const cwV = kidsSeries(k, 'chinesewords', metric, range);
    const cwMa = cwV ? V.kidsMovingAverage(cwV, maWin) : null;
    const cwTrend = cwMa ? V.kidsTrend(cwMa) : null;
    const gaps = cwV ? kidsGaps(cwV) : [];
    const gapDates = gaps.map(i => days[i].slice(5).replace('-', '/'));
    const bpmf = k.apps.bpmf, bpmfV = kidsSeries(k, 'bpmf', metric, range);
    const bpmfMa = bpmfV ? V.kidsMovingAverage(bpmfV, maWin) : null;
    const bpmfTrend = bpmfMa ? V.kidsTrend(bpmfMa) : null;
    const trendText = t => {
      const w = kidsTrendWord(t)[0];
      if (t.dir > 0) return w + '（國小' + mName + ' ' + maWin + ' 日移動平均由 ' + V.fmtInt(Math.round(t.first)) + ' 升至 ' + V.fmtInt(Math.round(t.last)) + '）';
      if (t.dir < 0) return w + '（國小' + mName + ' ' + maWin + ' 日移動平均由 ' + V.fmtInt(Math.round(t.first)) + ' 降至 ' + V.fmtInt(Math.round(t.last)) + '）';
      return w + '（國小' + mName + ' ' + maWin + ' 日移動平均維持在約 ' + V.fmtInt(Math.round(t.last)) + '）';
    };
    const trendHtml = t => { const w = kidsTrendWord(t); return '<span class="' + w[1] + '">' + w[0] + '</span>' + trendText(t).slice(w[0].length); };
    let cap = rName + '趨勢：' + (cwTrend ? trendHtml(cwTrend) : '資料不足，無法判斷趨勢');
    if (gapDates.length) cap += '。' + gapDates.join('、') + ' 無資料：當日點留空，移動平均以其餘可用日計算，不補 0';
    if (!bpmf.hasData) cap += '。ㄅㄆㄇ尚未送出事件，趨勢線留空，補齊上線後才出現';
    else if (bpmfTrend) cap += '。ㄅㄆㄇ趨勢：' + trendText(bpmfTrend).replace('國小', 'ㄅㄆㄇ');
    const aria = '國小' + mName + rName + '逐日趨勢圖：' + (cwTrend ? trendText(cwTrend) : '資料不足，無法判斷趨勢') + (bpmf.hasData ? '；ㄅㄆㄇ趨勢：' + (bpmfTrend ? trendText(bpmfTrend).replace('國小', 'ㄅㄆㄇ') : '資料不足，無法判斷趨勢') : '；ㄅㄆㄇ尚未有資料');
    const sw = (color, dash) => '<i class="kids-sw' + (dash ? ' kids-sw-dash' : '') + '" style="border-top-color:' + color + '"></i>';
    const legend = '<span class="kids-lg">' + sw(KIDS_COLORS.chinesewords) + '國小認字寫字（逐日）</span>' +
      '<span class="kids-lg">' + sw(KIDS_COLORS.chinesewords, true) + '國小 ' + maWin + ' 日移動平均（趨勢）</span>' +
      (bpmf.hasData
        ? '<span class="kids-lg">' + sw(KIDS_COLORS.bpmf) + 'ㄅㄆㄇ（逐日）</span><span class="kids-lg">' + sw(KIDS_COLORS.bpmf, true) + 'ㄅㄆㄇ ' + maWin + ' 日移動平均（趨勢）</span>'
        : '<span class="kids-lg"><i class="kids-sw kids-sw-none"></i>ㄅㄆㄇ：尚未有資料</span>');
    return '<div class="kids-ctls">' + kidsSeg('kids-metric', metric, KIDS_METRICS, '指標') + kidsSeg('kids-range', range, KIDS_RANGES, '期間') + '</div>' +
      '<div class="kids-legend">' + legend + '</div>' +
      '<svg class="kids-chart kids-chart-d" viewBox="0 0 1000 380" role="img" tabindex="0" aria-label="' + esc(aria) + '" xmlns="http://www.w3.org/2000/svg">' + kidsTrendSvg(k, metric, range, false) + '</svg>' +
      '<svg class="kids-chart kids-chart-m" viewBox="0 0 360 300" role="img" tabindex="0" aria-label="' + esc(aria) + '" xmlns="http://www.w3.org/2000/svg">' + kidsTrendSvg(k, metric, range, true) + '</svg>' +
      '<p class="kids-cap">' + cap + '</p>';
  }
  function mountKidsTrend() {
    const host = $('#kids-trend');
    if (host) host.innerHTML = kidsTrendHtml();
  }
  function kidsSwitch(act, v) {
    if (act === 'kids-metric' && KIDS_METRICS.some(m => m[0] === v)) { S.kidsMetric = v; store.set('kidsMetric', v); }
    if (act === 'kids-range' && KIDS_RANGES.some(r => r[0] === v)) { S.kidsRange = v; store.set('kidsRange', v); }
    mountKidsTrend();
    const b = $('[data-act="' + act + '"][data-v="' + v + '"]');
    if (b) b.focus({ preventScroll: true });
  }
  function kidsAppHtml(k, appId, appName, noDataNote) {
    const a = k.apps[appId];
    const lastDay = k.days[k.days.length - 1];
    const upd = a.hasData && a.updatedAt
      ? '最後更新：' + V.fStamp(a.updatedAt) + '（台北時間）' + (a.startedAt && a.startedAt > k.days[0] ? '・資料自 ' + a.startedAt.slice(5).replace('-', '/') + ' 起' : '') + (a.lastDay && a.lastDay < lastDay ? '・最新事件 ' + a.lastDay.slice(5).replace('-', '/') : '')
      : '最後更新：—';
    let body;
    if (!a.hasData) {
      body = '<div class="kids-nodata"><b>尚未有資料</b><br><span class="muted">' + esc(noDataNote) + '</span></div>';
    } else {
      const row = (label, t) => '<tr><td>' + label + '</td><td class="num">' + num(t.today) + '</td><td class="num">' + num(t.d7) + '</td><td class="num">' + num(t.d30) + '</td></tr>';
      body = '<div class="tbl-wrap"><table class="tbl kids-tbl"><thead><tr><th>指標</th><th class="num">今日</th><th class="num">近 7 天</th><th class="num">近 30 天</th></tr></thead><tbody>' +
        row('遊玩量（開啟次數）', a.totals.plays) + row('完成量（首次完成次數）', a.totals.completes) + row('回訪量（回訪次數）', a.totals.returns) + '</tbody></table></div>';
    }
    return '<div class="kids-app"><div class="kids-app-h"><b>' + esc(appName) + '</b><span class="kids-tag">' + appId + '</span><span class="kids-upd">' + esc(upd) + '</span></div>' + body + '</div>';
  }
  function kidsEventsCardHtml(cls) {
    const k = D.kidsEvents;
    const head = cardHead('兒童 App 遊玩量', '國小認字寫字與ㄅㄆㄇ的匿名使用事件（#383），每日彙總・台北時間');
    if (!k) {
      // 讀不到：不猜數字、不補 0；畫面寫「正在重新讀取…」，中樞每 5 分鐘自動重讀。
      return '<section class="card ' + (cls || 'c-12') + '" id="kids-events">' + head + '<p class="empty">正在重新讀取…<br><span class="muted">兒童 App 遊玩量的數字暫時讀不到，系統會自動重新讀取。</span></p></section>';
    }
    return '<section class="card ' + (cls || 'c-12') + '" id="kids-events">' + head +
      kidsAppHtml(k, 'chinesewords', '國小認字寫字', '國小認字寫字尚未送出事件，不是 0。事件開始送出後，這裡會出現表格。') +
      kidsAppHtml(k, 'bpmf', 'ㄅㄆㄇ', 'ㄅㄆㄇ尚未送出事件（待補齊前端事件），不是 0。補齊上線後，這裡會出現與國小相同的表格。') +
      '<div class="kids-trend"><div class="kids-trend-h"><b>智慧趨勢線圖</b><span class="tag">逐日資料點＋移動平均</span></div><div id="kids-trend"></div></div>' +
      '<p class="kids-note"><b>口徑：</b>遊玩量＝app_open 開啟次數（同一瀏覽器每日去重一次）；完成量＝first_complete 首次完成次數（一台裝置一生只計一次）；回訪量＝return 回訪次數（D1／D7／D30 分桶合計）。<br>' +
      '<b>不是人數：</b>無裝置唯一識別，數字是事件次數，不是人數；同一人在不同瀏覽器／裝置會重複計。<br>' +
      '<b>若讀不到：</b>顯示原因，不顯示假 0。pay_success 為家長自行申報確認，非驗證付款，主表不顯示。</p></section>';
  }

  // ---- 兒童爆款影片觀看數（#712，Hank #333，圖1全寬完整版）-------------------
  // 數字全部來自 D.videoViews（muse-1 每日逐日統計送入後端）；這裡不產生數字。
  // 缺日標「缺資料」不補 0、增減不算；最新一日沒統計到的影片標「待統計」。
  const vvDelta = d => (d == null ? '<span class="muted">—</span>'
    : d > 0 ? '<span class="kids-up">+' + V.fmtInt(d) + '</span>'
    : d < 0 ? '<span class="kids-down">' + V.fmtInt(d) + '</span>' : '<span class="kids-flat">0</span>');

  // #1282 近 7 天新增明細＋產出趨勢圖：趨勢以交片日算產出支數（橘），
  // 疊該天上線支數（藍，uploaded_count 逐日差），名稱分開寫；點某天篩明細。
  // 還沒上的影片分開算（看板 #990）：數字由總站算好，這裡只顯示。只有第一類能直接拿去上架。
  const VV_KIND = { ready: '可上架', part: '單段素材，不能單獨上架', judge: '長片，Dot 還沒通過', expired: '檔案已過期', unknown: '看不出來', old: '舊版長片，已有新版，不用上架' };
  function vvKindsText(k) {
    return '可上架完整片 ' + V.fmtInt(k.ready) + '、單段素材 ' + V.fmtInt(k.part) + '、長片未過 Dot ' + V.fmtInt(k.judge) +
      '、檔案已過期 ' + V.fmtInt(k.expired) + (k.old ? '、已被新版取代的舊長片 ' + V.fmtInt(k.old) + '（不算單段素材，也不用上架）' : '') + (k.unknown ? '、看不出來 ' + V.fmtInt(k.unknown) : '') +
      '。長片庫存（Dot 通過才算）' + V.fmtInt(k.stock) + '/' + V.fmtInt(k.goal) + '。';
  }
  function vvWeekPanelHtml(v) {
    if (!S.vvWeekOpen) return '';
    const detail = v.weekDetail || [];
    // #1282 退回修 1：近 7 天產出全 0 時，圖上方講清楚沒有新交片，
    // 最近交片日與支數由明細資料算出（不寫死）；點它篩到那天明細。
    const weekProduced = v.daily.reduce((t, d) => t + (d.producedCount || 0), 0);
    const producedDates = detail.map(x => x.producedDate).filter(Boolean).sort();
    const lastProducedDate = producedDates.length ? producedDates[producedDates.length - 1] : null;
    const lastProducedCount = lastProducedDate ? detail.filter(x => x.producedDate === lastProducedDate).length : 0;
    const noNewNote = (!weekProduced && lastProducedDate)
      ? '<button type="button" class="vv-no-new" data-act="vv-day" data-v="' + lastProducedDate + '" aria-pressed="' + (S.vvDay === lastProducedDate) + '">近 7 天沒有新交片，最近一次交片 ' +
        lastProducedDate.slice(5).replace('-', '/') + '（' + V.fmtInt(lastProducedCount) + ' 支）▸ 點看那天明細</button>' : '';
    const shownDetail = S.vvDay ? detail.filter(x => x.producedDate === S.vvDay) : detail;
    const detailRows = shownDetail.map(x => '<tr><td class="vv-code">' + esc(x.code) + '</td><td class="vv-title">' +
      (x.url ? '<a href="' + esc(x.url) + '" target="_blank" rel="noopener">' + esc(x.title || x.code) + '</a>' : esc(x.title || x.code)) +
      '</td><td>' + esc(x.producer || '未記錄') + '</td><td>' + esc(x.producedDate ? x.producedDate.slice(5).replace('-', '/') : '未記錄') +
      '</td><td class="num">' + vvDelta(x.weekDelta) + '</td></tr>').join('');
    const other = (!S.vvDay && v.weekDetailOther) ? '<tr><td class="vv-code">—</td><td class="vv-title">新進表內／缺統計差額（對帳）</td><td>—</td><td>—</td><td class="num">' + vvDelta(v.weekDetailOther) + '</td></tr>' : '';
    // #1284 B/C/E: #990 交片、輪替表、未上架清單 (pipeline 由後端算, 這裡只顯示)
    const p = v.pipeline || null;
    const vq = v.videoQuota || D.videoQuota || null;
    const vqBy = {};
    if (vq && Array.isArray(vq.muses)) vq.muses.forEach(m => { if (m && m.muse) vqBy[m.muse] = m; });
    const vqStale = !vq || !vq.generatedAt || (Date.now() - Date.parse(vq.generatedAt) > 24 * 3600000);
    const tpTime = iso => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? new Date(t + 8 * 3600000).toISOString().slice(5, 16).replace('T', ' ') : '未知'; };
    const reasonZh = r => r === 'budget_exhausted' ? '額度用完' : r === 'scheduled_unavailable' ? '排程不能生片' : '其他';
    const vqText = code => {
      if (code === 'muse-1') return '不生片';
      if (vqStale) return '資料沒更新';
      const m = vqBy[code];
      if (!m) return '未知';
      const sec = m.seconds7d == null ? '近 7 天生 ' + V.fmtInt(m.count7d || 0) + ' 支，秒數沒量到' : '近 7 天生 ' + V.fmtInt(m.count7d || 0) + ' 支共 ' + V.fmtInt(m.seconds7d) + ' 秒' + (m.unmeasured7d > 0 ? '（另有 ' + V.fmtInt(m.unmeasured7d) + ' 支沒量到）' : '');
      const rem = m.remainingSeconds == null || m.remainingSource === 'unknown' ? '剩餘未知'
        : (m.remainingSource === 'official' ? '剩 ' : '推估剩 ') + V.fmtInt(m.remainingSeconds) + ' 秒' + (m.remainingClips == null ? '' : '（約 ' + V.fmtInt(m.remainingClips) + ' 支）');
      const rec = m.recoverAt ? '，' + (m.recoverSource === 'estimated' ? '推估 ' : '') + tpTime(m.recoverAt).replace('-', '/') + ' 恢復' : '';
      return sec + '；' + rem + rec;
    };
    const pipelineHtml = p ? '<h4>每日生產線（看板 #990）今日交片 ' + V.fmtInt(p.deliveredToday) + ' 支・近 7 天交片 ' +
      V.fmtInt(p.deliveredWeek) + ' 支・今日有交 ' + V.fmtInt(p.rosterDeliveredToday) + '/' + V.fmtInt(p.rosterTotal) +
      ' 隻（覆蓋率 ' + Math.round((p.coverageToday || 0) * 100) + '%）</h4>' +
      '<p class="vv-missing">每天每隻都要叫到。額度未知：先生 1 支試，被拒只留紀錄。只有 3 天內因額度被拒過、又還沒到推估恢復時間的才免叫；值班、在跑上架或社群的當天也免叫。</p>' +
      (vqStale ? '<p class="vv-missing">影片額度資料沒更新（未收到 videoQuota 或超過 24 小時）。</p>' : '') +
      '<p class="vv-missing">對帳：' + (v.reconcile && Array.isArray(v.reconcile.days) && v.reconcile.days.length
        ? v.reconcile.days.map(d => esc(String(d.date).slice(5).replace('-', '/')) + ' ' + (d.open === 0 ? '對得上' : typeof d.open === 'number' ? '還差 ' + V.fmtInt(d.open) + ' 支' : '差異 ' + V.fmtInt(d.diff || 0)) + (d.why ? '（' + esc(d.why) + '）' : '')).join('・')
        : '未對帳') + '</p>' +
      '<table class="tbl vv-roster"><thead><tr><th>誰</th><th>今天</th><th>影片額度</th><th>最近交片</th></tr></thead><tbody>' +
      '<tr><td>muse-1</td><td>不生片</td><td>—</td><td>—</td></tr>' +
      p.roster.map(r => '<tr><td>' + esc(r.producer) + '</td><td>' + (() => { const m = vqBy[r.producer], t = m && m.today;
        if (m && t && t.result === 'not_called' && m.remainingSource === 'estimated' && m.remainingSeconds === 0
            && m.recoverAt && Date.parse(m.recoverAt) > Date.now()) return '免叫';
        if (t && t.result === 'exempt') return '免叫';
        if (t && t.result === 'rejected' && t.reason === 'service_error') return '叫了，服務出錯';
        if (!t) return r.todayCount > 0 ? '已交\u00a0' + r.todayCount + '\u00a0支' : '沒叫到';
        return t.result === 'delivered' ? '已交\u00a0' + V.fmtInt(t.delivered || r.todayCount) + '\u00a0支'
          : t.result === 'rejected' ? '叫了被拒（' + reasonZh(t.reason) + '）'
          : t.result === 'called' ? '叫了沒交' : t.result === 'not_called' ? '沒叫到' : '未知'; })() + '</td><td>' + esc(vqText(r.producer)) + '</td><td>' + esc(r.lastDeliveredDate ? r.lastDeliveredDate.slice(5).replace('-', '/') : '還沒交過') + '</td></tr>').join('') +
      '</tbody></table>' +
      (p.kinds ? '<h4>還沒上架的影片（可上架完整片 ' + V.fmtInt(p.kinds.ready) + ' 支）</h4><p class="vv-missing">' + vvKindsText(p.kinds) + '</p>'
        : '<h4>交片未上架清單（待上 ' + V.fmtInt(p.unuploadedWaiting) + ' 支・超過 3 天 ' + V.fmtInt(p.unuploadedOverdue) + ' 支）</h4>') + (p.unuploaded.length > 50 ? '<p class="vv-missing">只列最近 50 支。</p>' : '') +
      '<table class="tbl vv-roster is-up"><thead><tr><th>檔案</th><th>產出者</th><th>交片日</th><th>狀態</th></tr></thead><tbody>' +
      (p.unuploaded.slice(-50).map(d => '<tr><td class="vv-title">' + (d.url ? '<a href="' + esc(d.url) + '">' + esc(d.title || d.filename || '（附件已過期）') + '</a>' : esc(d.title || d.filename || '（附件已過期）')) +
        '</td><td>' + esc(d.producer || '未記錄') + '</td><td>' + esc(d.producedDate.slice(5).replace('-', '/')) + '</td><td>' +
        (d.status === 'dropped' ? '已淘汰' + (d.dropReason ? '：' + esc(d.dropReason) : '') : d.status === 'scheduled' ? '已排上傳' : d.kind ? VV_KIND[d.kind] || '看不出來' : d.ageDays > 3 ? '待上超過 3 天，請統籌排入或寫明淘汰' : '待上') + '</td></tr>').join('') ||
        '<tr><td colspan="4" class="muted">沒有待上交片。</td></tr>') + '</tbody></table>' : '';
    const range = v.daily.length ? v.daily[0].date.slice(5).replace('-', '/') + '–' + v.daily[v.daily.length - 1].date.slice(5).replace('-', '/') : '';
    return '<div class="vv-week-panel" id="vv-week-panel">' +
      '<h4>近 7 天新增明細（' + range + '）合計 ' + (v.weekDelta == null ? '—' : vvDelta(v.weekDelta)) + '</h4>' +
      noNewNote +
      '<div class="vv-week-filter"><button type="button" class="btn-ghost vv-chip" data-act="vv-day" data-v="" aria-pressed="' + (!S.vvDay) + '">全部日期</button>' +
      (S.vvDay ? '<span class="muted">只看 ' + S.vvDay.slice(5).replace('-', '/') + ' 交片</span>' : '') + '</div>' +
      '<div class="tbl-wrap"><table class="tbl vv-tbl vv-week-tbl"><thead><tr><th>編號</th><th>影片</th><th>產出者</th><th>交片日</th><th class="num">近7天新增</th></tr></thead><tbody>' +
      (detailRows || '<tr><td colspan="5" class="muted">這天沒有交片紀錄的影片新增觀看。</td></tr>') + other + '</tbody></table></div>' +
      pipelineHtml +
      (v.producerUnrecorded > 0 ? '<p class="vv-missing">產出者／交片日未記錄 ' + V.fmtInt(v.producerUnrecorded) + ' 支：交片紀錄查不到才寫未記錄，未計入產出趨勢；新片交片時自動帶入。</p>' : '') +
      '</div>';
  }
  // #1285 產出趨勢圖第一屏 (#609 Hank 範例折線圖): 標題置中、圖例在標題下、
  // 產出橘/上線藍兩條折線、圓點標記、每點旁標支數、日期軸、橫向格線。
  // 縱軸線性照最大值縮放 (尖峰壓平與否由值班看截圖判, 不自行斷軸/對數)。
  function vvTrendChartHtml(v) {
    const days = S.vvTrendDays === 7 ? 7 : 14;
    const src = (v.trend14 && v.trend14.length ? v.trend14 : v.daily).slice(-days);
    if (!src.length) return '';
    // 畫布寬度照實際寬度（1 單位＝1px）：固定 720 再縮進手機，12px 的字會剩 5px。
    const box = document.querySelector('.vv-line-chart');
    const W = Math.round(Math.max(280, Math.min(1180, (box && box.clientWidth) || window.innerWidth - 64)));
    const H = 270, L = 28, R = 14, T = 28, B = 46;
    const top = Math.max(5, ...src.map(d => Math.max(d.producedCount || 0, d.uploadedDelta || 0)));
    const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(n => top / n <= 5) || Math.ceil(top / 5);
    const max = Math.ceil(top / step) * step;
    const x = i => L + (src.length === 1 ? (W - L - R) / 2 : i * (W - L - R) / (src.length - 1));
    const y = n => T + (H - T - B) * (1 - n / max);
    const grid = Array.from({ length: max / step + 1 }, (_, i) => i * step / max).map(f => {
      const gy = y(max * f);
      return '<line x1="' + L + '" y1="' + gy + '" x2="' + (W - R) + '" y2="' + gy + '" class="vv-grid' + (f === 0 ? ' vv-base' : '') + '"/>' +
        '<text x="' + (L - 5) + '" y="' + (gy + 4) + '" class="vv-axis" text-anchor="end">' + Math.round(max * f) + '</text>';
    }).join('');
    const line = (key, cls) => {
      const pts = src.map((d, i) => d[key] == null ? null : [x(i), y(d[key])]);
      const segs = []; let cur = [];
      for (const p of pts) { if (p) cur.push(p); else { if (cur.length) segs.push(cur); cur = []; } }
      if (cur.length) segs.push(cur);
      return segs.map(seg => seg.length > 1
        ? '<polyline class="vv-line ' + cls + '" points="' + seg.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ') + '"/>' : '').join('');
    };
    // 產出的數字一律在點上面、上線一律在點下面，兩條線都是 0 也不會疊
    const dots = (key, cls, dy) => src.map((d, i) => d[key] == null ? '' :
      '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(d[key]).toFixed(1) + '" r="4" class="vv-dot ' + cls + '"/>' +
      '<text x="' + x(i).toFixed(1) + '" y="' + (y(d[key]) + dy).toFixed(1) + '" class="vv-pt ' + cls + '" text-anchor="middle">' + d[key] + '</text>').join('');
    const dates = src.map((d, i) => '<text x="' + x(i).toFixed(1) + '" y="' + (H - 12) + '" class="vv-axis" text-anchor="middle">' +
      Number(d.date.slice(8)) + '</text>').join('');
    const hits = src.map((d, i) => '<rect x="' + (x(i) - (W - L - R) / Math.max(1, src.length - 1) / 2).toFixed(1) + '" y="0" width="' +
      ((W - L - R) / Math.max(1, src.length - 1)).toFixed(1) + '" height="' + H + '" fill="transparent" data-act="vv-day" data-v="' + d.date +
      '" style="cursor:pointer"><title>' + d.date + ' 產出 ' + (d.producedCount || 0) + ' 支、上線 ' +
      (d.uploadedDelta == null ? '缺資料' : d.uploadedDelta + ' 支') + '（點看明細）</title></rect>').join('');
    const sel = src.findIndex(d => d.date === S.vvDay);
    const allZero = src.every(d => !(d.producedCount || 0));
    return '<div class="vv-trend-chart"><h4 class="vv-trend-title">產出趨勢圖</h4>' +
      '<p class="vv-trend-legend"><span class="vv-produced">● 產出（依交片日）</span>　<span class="vv-uploaded">● 上線（依上線日）</span></p>' +
      '<p class="muted vv-trend-note">近 ' + days + ' 天（' + [src[0], src[src.length - 1]].map(d => d.date.slice(5).replace('-', '/')).join('～') +
      '），每點旁數字是支數；上線缺資料那天不畫點。點某天看明細。</p>' +
      (allZero ? '<p class="vv-missing">這段期間沒有新交片，基線為 0。</p>' : '') +
      '<svg class="vv-line-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="產出趨勢圖：產出與上線兩條折線，近 ' + days + ' 天">' +
      grid + (sel >= 0 ? '<line x1="' + x(sel) + '" y1="' + T + '" x2="' + x(sel) + '" y2="' + (H - B) + '" class="vv-sel"/>' : '') +
      line('producedCount', 'is-produced') + line('uploadedDelta', 'is-uploaded') +
      dots('producedCount', 'is-produced', -10) + dots('uploadedDelta', 'is-uploaded', 18) + dates + hits + '</svg>' +
      '<div class="vv-week-filter"><button type="button" class="btn-ghost vv-chip" data-act="vv-trend" data-v="7" style="min-height:56px" aria-pressed="' + (days === 7) + '">近7天</button>' +
      '<button type="button" class="btn-ghost vv-chip" data-act="vv-trend" data-v="14" style="min-height:56px" aria-pressed="' + (days === 14) + '">近14天</button>' +
      '<button type="button" class="btn-ghost vv-chip" data-act="vv-day" data-v="" style="min-height:56px">全部日期</button>' +
      (S.vvDay ? '<span class="muted">只看 ' + S.vvDay.slice(5).replace('-', '/') + ' 交片</span>' : '') + '</div></div>';
  }
  function videoViewsCardHtml(cls) {
    const v = D.videoViews;
    const head = cardHead('兒童爆款影片觀看數', 'YouTube Shorts 逐日統計（muse-4 每日約 10:05 更新・台北時間）');
    if (!v) {
      return '<section class="card ' + (cls || 'c-12') + '" id="video-views">' + head +
        '<p class="empty">正在重新讀取…<br><span class="muted">影片觀看數暫時讀不到，系統會自動重新讀取。</span></p></section>';
    }
    if (!v.hasData) {
      return '<section class="card ' + (cls || 'c-12') + '" id="video-views">' + head +
        '<div class="kids-nodata"><b>還沒有逐日統計</b><br><span class="muted">逐日觀看數還沒送入不是 0；產出趨勢與交片清單照常顯示。</span></div>' + vvTrendChartHtml(v) + vvWeekPanelHtml(v) + '</section>';
    }
    const maxTotal = Math.max(1, ...v.daily.map(d => d.total || 0));
    const bars = v.daily.map(d => '<div class="vv-bar"><div class="vv-bar-v">' +
      (d.total == null ? '缺資料' : V.fmtInt(d.total)) + '</div><div class="vv-bar-track">' +
      (d.total == null ? '<i class="vv-bar-none"></i>' : '<i style="height:' + Math.max(3, Math.round(d.total / maxTotal * 100)) + '%"></i>') +
      '</div><div class="vv-bar-d">' + d.date.slice(5).replace('-', '/') + '</div><div class="vv-bar-x">' + vvDelta(d.delta) + '</div></div>').join('');
    const shown = S.vvAll ? v.videos : v.videos.slice(0, 10);
    const rows = shown.map(x => '<tr><td class="vv-code">' + esc(x.code) + '</td><td class="vv-title">' +
      (x.url ? '<a href="' + esc(x.url) + '" target="_blank" rel="noopener">' + esc(x.title || x.code) + '</a>' : esc(x.title || x.code)) +
      '</td><td class="num">' + V.fmtInt(x.views) + '</td><td class="num">' + vvDelta(x.delta) + '</td></tr>').join('');
    const missing = (v.missing || []).length
      ? '<p class="vv-missing">待統計（最新一日還沒統計到，不補 0）：' + v.missing.map(x => esc(x.code)).join('、') + '</p>' : '';
    const unaccounted = v.unaccountedCount > 0
      ? '<p class="vv-missing">待統計：已上線 ' + V.fmtInt(v.uploadedCount) + ' 支，表內 ' + V.fmtInt(v.videos.length) +
        ' 支，尚有 ' + V.fmtInt(v.unaccountedCount) + ' 支未送入逐日統計；最新一日總觀看未含這 ' +
        V.fmtInt(v.unaccountedCount) + ' 支，不補 0。</p>' : '';
    const stale = v.stale ? '<p class="vv-stale">資料是舊的：最新統計到 ' + esc(v.latestDate) + '，之後還沒有新的逐日統計送入。</p>' : '';
    // #1325 (Hank #622): 第一屏四個數字同一口徑 (舊兒童片 + 每日交片全算)，
    // 恆等式寫在畫面上；舊版已上線/待補傳只算舊片，與產出趨勢對不起來。
    const acc = v.accounting || null;
    const kinds = v.pipeline && v.pipeline.kinds || null;
    const accHtml = acc ? '<p class="vv-missing">產出 ' + V.fmtInt(acc.producedTotal) +
      ' 支＝已上線 ' + V.fmtInt(acc.uploadedTotal) + (kinds ? '＋還沒上 ' : '＋待上 ') + V.fmtInt(acc.waitingTotal) +
      '＋淘汰 ' + V.fmtInt(acc.droppedTotal) +
      (acc.diff ? '，差 ' + V.fmtInt(Math.abs(acc.diff)) + ' 支，處理中' : '，對得上') +
      (acc.legacyPending > 0 ? (kinds ? '。還沒上的裡面有 ' : '。待上裡有 ') + V.fmtInt(acc.legacyPending) + ' 支是舊片' : '') + '。' + (kinds ? '每日影片還沒上的：' + vvKindsText(kinds) : '') + '</p>' : '';
    return '<section class="card ' + (cls || 'c-12') + '" id="video-views">' + head +
      '<div class="vv-stats">' +
      (acc ? '<div class="vv-stat"><span>產出總數</span><b>' + V.fmtInt(acc.producedTotal) + ' 支</b></div>' : '') +
      '<div class="vv-stat"><span>已上線</span><b>' + num(acc ? acc.uploadedTotal : v.uploadedCount) + ' 支</b></div>' +
      (acc ? '<div class="vv-stat"><span>' + (kinds ? '可上架完整片' : '待上') + '</span><b>' + V.fmtInt(kinds ? kinds.ready : acc.waitingTotal) + ' 支</b></div>' +
        '<div class="vv-stat"><span>淘汰</span><b>' + V.fmtInt(acc.droppedTotal) + ' 支</b></div>'
        : (v.pendingCount != null ? '<div class="vv-stat"><span>待補傳</span><b>' + V.fmtInt(v.pendingCount) + ' 支</b></div>' : '')) +
      '<div class="vv-stat"><span>最新一日總觀看（' + esc(v.latestDate.slice(5).replace('-', '/')) + '）</span><b>' + num(v.latestTotal) + '</b><em>' + vvDelta(v.latestDelta) + (v.unaccountedCount > 0 ? '（未含待統計 ' + V.fmtInt(v.unaccountedCount) + ' 支）' : '') + '</em></div>' +
      '<button type="button" class="vv-stat vv-week-btn" data-act="vv-week" aria-expanded="' + !!S.vvWeekOpen + '"><span>近 7 天新增' + (S.vvWeekOpen ? ' ▾ 收合明細' : ' ▸ 點開明細') + '</span><b>' + (v.weekDelta == null ? '—' : vvDelta(v.weekDelta)) + '</b></button>' +
      (v.subscribers != null ? '<div class="vv-stat"><span>頻道訂閱</span><b>' + V.fmtInt(v.subscribers) + '</b></div>' : '') +
      '</div>' + accHtml + vvTrendChartHtml(v) + stale + vvWeekPanelHtml(v) +
      '<div class="vv-bars" role="img" aria-label="近 7 天逐日總觀看數">' + bars + '</div>' +
      '<div class="tbl-wrap"><table class="tbl vv-tbl"><thead><tr><th>編號</th><th>影片</th><th class="num">最新觀看</th><th class="num">與前日增減</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      (v.videos.length > 10 ? '<button type="button" class="btn-ghost more vv-more" data-act="vv-all">' + (S.vvAll ? '只看前 10 名' : '顯示全部 ' + v.videos.length + ' 支') + '</button>' : '') +
      missing + unaccounted +
      '<p class="kids-note">最後更新：' + (v.updatedAt ? V.fStamp(v.updatedAt) + '（台北時間）' : '—') +
      '・逐日統計由 muse-4 送入，缺日標缺資料、不補 0；待補傳的影片還沒上線，不計觀看。</p></section>';
  }
  // ---- 總覽：現在需要處理什麼（看板卡 1359）------------------------------------
  // 順序：三格精簡數字 → 待裁決 → 卡住 → 待驗收 → 四捷徑。待裁決只放等 Hank 決定的；
  // 紅色只給真正急件（sev crit）；0 件寫「沒有要你決定的」；讀不到寫「讀不到」，不顯示 0。
  const waitText = since => {
    if (!since) return '';
    const t = typeof since === 'number' ? since : Date.parse(since);
    if (!Number.isFinite(t) || t <= 0) return '';
    return '等 ' + V.fAgo(Date.now() - t);
  };
  // 總覽讀任務清單（卡住／待驗收）。5 分鐘快取；讀不到就寫「讀不到」。
  // 看板卡 1359：boot() 還沒跑完（started 未真）時 S.view 還是預設 overview，
  // 這時不要重畫，否則 D.load 未完成、D.ALERTS 還是空的，會先閃出待裁決 0 的總覽。
  function loadTasksForOverview() {
    const now = Date.now();
    if (tasksCache.loading) return;
    if (now - tasksCache.at < TASK_TTL && (tasksCache.list || tasksCache.error)) return;
    tasksCache.loading = true;
    fetch('/api/aihankapps/hub/tasks', { credentials: 'same-origin', cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        tasksCache.loading = false; tasksCache.at = Date.now();
        if (data && data.success === true && Array.isArray(data.tasks)) { tasksCache.list = data.tasks; tasksCache.error = false; }
        else tasksCache.error = true;
        if (started && S.view === 'overview') render();
      })
      .catch(() => { tasksCache.loading = false; tasksCache.at = Date.now(); tasksCache.error = true; if (started && S.view === 'overview') render(); });
  }
  const taskList = status => (tasksCache.list || []).filter(t => t.status === status);
  function loadDailyForOverview() {
    const now = Date.now();
    if (dailyCache.loading) return;
    if (now - dailyCache.at < TASK_TTL && (dailyCache.split || dailyCache.error)) return;
    dailyCache.loading = true;
    const day = Math.floor((now + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000;
    const span = '?from=' + encodeURIComponent(new Date(day).toISOString()) + '&to=' + encodeURIComponent(new Date(day + 86400000).toISOString());
    fetch('/api/aihankapps/hub/desk/blocked-daily' + span, { credentials: 'same-origin', cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        dailyCache.loading = false; dailyCache.at = Date.now();
        if (data && data.success === true && data.blockedSplit) { dailyCache.split = data.blockedSplit; dailyCache.error = false; }
        else dailyCache.error = true;
        if (started && S.view === 'overview') render();
      })
      .catch(() => { dailyCache.loading = false; dailyCache.at = Date.now(); dailyCache.error = true; if (started && S.view === 'overview') render(); });
  }
  const dailyWhoText = byWho => {
    const names = { mac: 'Mac', hank: 'Hank', muse: 'muse', external: '外部', unknown: '未寫' };
    const parts = Object.keys(names).filter(k => byWho && byWho[k]).map(k => '等 ' + names[k] + ' ' + byWho[k]);
    return parts.length ? '（' + parts.join('・') + '）' : '';
  };
  const dailyRow = (label, part) => '<div class="ov-row ov-daily"><span class="ov-t"><b>' + label + ' ' + part.count + ' 段' +
    dailyWhoText(part.byWho) + '</b><small>' + [part.medianMin === null ? '中位數 —' : '中位數 ' + part.medianMin + ' 分鐘',
      part.p90Min === null ? '' : 'p90 ' + part.p90Min + ' 分鐘', '還卡著 ' + part.still + ' 件' + dailyWhoText(part.stillByWho)]
      .filter(Boolean).join('・') + '</small></span></div>';
  // 收件匣未讀數：問題回饋裡還沒結案（note state 不是 done）的件數
  const inboxOpen = () => {
    const inbox = D.inbox || { feedback: [], notes: [] };
    const done = new Set((inbox.notes || []).filter(n => n && n.state === 'done').map(n => n.ref));
    return (inbox.feedback || []).filter(f => f && !done.has(f.ref)).length;
  };
  function ovRows(items, emptyText, moreHref, moreLabel) {
    if (!items.length) return '<p class="ov-empty">' + emptyText + '</p>';
    const shown = items.slice(0, 5), rest = items.length - shown.length;
    return '<div class="ov-rows">' + shown.map(it =>
      '<a class="ov-row" href="' + it.href + '"><span class="ov-ic ' + (it.cls || '') + '">' + ico(it.icon || 'next') + '</span><span class="ov-t"><b>' + esc(it.title) + '</b>' + (it.meta ? '<small>' + esc(it.meta) + '</small>' : '') + '</span>' + ico('next', 'ov-go') + '</a>').join('') + '</div>' +
      (rest > 0 ? '<a class="ov-more" href="' + moreHref + '">還有 ' + rest + ' 件 → ' + moreLabel + '</a>' : '');
  }
  // 看板卡 1570：卡住分兩種，判定在伺服器（aihankapps-hub-blocked.js），這裡只用 blockedKind。
  // 排好時間在等＝寫了哪天幾點再看還沒到、或等的卡還沒結案；到期沒動自動變真的卡住。例行卡兩種都不算。
  const isScheduledWait = t => t && t.status === 'blocked' && !t.routine && t.blockedKind === 'scheduled';
  const isTrulyStuck = t => t && t.status === 'blocked' && !t.routine && t.blockedKind !== 'scheduled';
  const byWhoText = list => {
    const names = { mac: 'Mac', hank: 'Hank', muse: 'muse', external: '外部' }, counts = {};
    for (const t of list) if (names[t.blockedWho]) counts[t.blockedWho] = (counts[t.blockedWho] || 0) + 1;
    const parts = Object.keys(names).filter(k => counts[k]).map(k => '等 ' + names[k] + ' ' + counts[k]);
    return parts.length ? '（' + parts.join('・') + '）' : '';
  };
  function viewOverview(el) {
    loadTasksForOverview();
    loadDailyForOverview();
    const need = D.ALERTS.filter(D.needsHank);
    const blocked = (tasksCache.list || []).filter(isTrulyStuck),
      scheduled = (tasksCache.list || []).filter(isScheduledWait), awaiting = taskList('awaiting_acceptance');
    const tasksOk = !!tasksCache.list;
    const cell = (label, n, unreadable) => '<div class="ov-cell"><b>' + (unreadable ? '<span class="ov-n-unread">讀不到</span>' : n) + '</b><span>' + label + '</span></div>';
    const needRows = need.map(a => ({ href: a.go ? '#' + a.go : '#alerts', icon: 'warn', cls: a.sev === 'crit' ? 'is-crit' : '', title: a.title, meta: waitText(a.since) }));
    const blockedRows = blocked.map(t => ({ href: '#tasks-' + t.id, icon: 'clock', cls: '', title: '看板卡 ' + t.id + '：' + (t.title || ''), meta: [t.blockedReason ? (String(t.blockedReason).split(/\r?\n/)[0] || '') : '', waitText(t.updatedAt || t.createdAt)].filter(Boolean).join('・') }));
    const scheduledRows = scheduled.map(t => ({ href: '#tasks-' + t.id, icon: 'clock', cls: '', title: '看板卡 ' + t.id + '：' + (t.title || ''),
      meta: ['等 ' + (t.blockedWhoName || '未寫'), t.blockedWhat || '',
        t.blockedRecheckAt ? V.fStamp(t.blockedRecheckAt) + ' 再看' : t.blockedWaitingCardId ? '等看板卡 ' + t.blockedWaitingCardId : ''].filter(Boolean).join('・') }));
    const awaitingRows = awaiting.map(t => ({ href: '#tasks-' + t.id, icon: 'checkdoc', cls: '', title: '看板卡 ' + t.id + '：' + (t.title || ''), meta: waitText(t.updatedAt || t.createdAt) }));
    const secTitle = (label, n) => '<h2 class="ov-sec-t">' + label + (n === null ? '' : ' <span>' + n + ' 件</span>') + '</h2>';
    el.innerHTML = head('現在需要處理什麼', '') +
      '<section class="ov-sum" aria-label="精簡數字">' + cell('待裁決', need.length, false) + cell('真的卡住', blocked.length, !tasksOk) + cell('排好時間在等', scheduled.length, !tasksOk) + cell('待驗收', awaiting.length, !tasksOk) + '</section>' +
      secTitle('待裁決', need.length) + '<section class="card ov-sec">' + ovRows(needRows, '沒有要你決定的', '#alerts', '警示') + '</section>' +
      secTitle('真的卡住' + (tasksOk ? byWhoText(blocked) : ''), tasksOk ? blocked.length : null) + (tasksOk ? '<section class="card ov-sec">' + ovRows(blockedRows, '沒有真的卡住的', '#board', '任務看板') + '</section>' : '<section class="card ov-sec"><p class="ov-empty">讀不到</p></section>') +
      secTitle('排好時間在等' + (tasksOk ? byWhoText(scheduled) : ''), tasksOk ? scheduled.length : null) + (tasksOk ? '<section class="card ov-sec">' + ovRows(scheduledRows, '沒有排好時間在等的', '#board', '任務看板') + '</section>' : '<section class="card ov-sec"><p class="ov-empty">讀不到</p></section>') +
      secTitle('今日卡住數字', null) + '<section class="card ov-sec">' + (dailyCache.split
        ? '<div class="ov-rows">' + dailyRow('真的卡住', dailyCache.split.stuck) + dailyRow('排好時間在等', dailyCache.split.scheduled) + '</div>'
        : '<p class="ov-empty">' + (dailyCache.error ? '讀不到' : '讀取中') + '</p>') + '</section>' +
      secTitle('待驗收', tasksOk ? awaiting.length : null) + (tasksOk ? '<section class="card ov-sec">' + ovRows(awaitingRows, '沒有等驗收的', '#board', '任務看板') + '</section>' : '<section class="card ov-sec"><p class="ov-empty">讀不到</p></section>') +
      secTitle('捷徑', null) + '<section class="ov-short" aria-label="捷徑">' +
      [['#commander', 'chat', '指揮官對話', '進獨立聊天室'], ['#board', 'tasks', '任務看板', '任務狀態、排程卡'], ['#gap', 'checkdoc', '每日回歸', '每日報告與品質檢查'], ['#mac', 'mac', 'Mac 排隊', '工作佇列與執行進度']].map(s =>
        '<a class="ov-short-i" href="' + s[0] + '">' + ico(s[1]) + '<span>' + s[2] + '</span><small>' + s[3] + '</small></a>').join('') + '</section>';
  }

  // ---- 分區頁（看板卡 1359）：純導覽，分組＋列，點列進子頁 -------------------------
  // 目標：[列名, 副標, 圖示, 目標（#hash 或 act:名稱）, 徽章]
  // 徽章：inbox＝收件匣未讀（一般深色，不用紅）、alerts＝待裁決（紅）、identity＝身分列標題帶身分、
  // logout＝只在有通行碼登入時出現、live＝目前即時更新狀態。
  const ZONE_GROUPS = {
    work: [
      ['指揮與任務', [
        ['指揮官對話', '進入既有獨立聊天室', 'chat', '#commander', null],
        ['任務看板', '任務狀態、閒置測試、排程卡', 'tasks', '#board', null],
        ['Agent 任務流', '任務進度與執行歷程', 'work', '#agents-flow', null],
        ['收件匣', '問題回饋', 'mail', '#inbox', 'inbox'],
        ['月曆', '智慧月曆＋當日 24 小時時間軸', 'cal', '#calendar', null]
      ]],
      ['排程與執行', [
        ['排程／接力', '排程與 Agent 交接', 'clock', '#agents-relay', null],
        ['Mac 排隊', '工作佇列與執行進度', 'mac', '#mac', null]
      ]]
    ],
    monitor: [
      ['系統健康', [
        ['即時監控', '服務、worker、資源', 'live', '#live', null],
        ['Agent 星圖與總覽', '星圖與 Agent 狀態', 'agents', '#agents', null]
      ]],
      ['品質與異常', [
        ['每日回歸／缺口掃描', '每日報告與品質檢查', 'report', '#gap', null],
        ['警示詳細', '待裁決與其他異常', 'alerts', '#alerts', 'alerts']
      ]]
    ],
    'apps-zone': [
      ['應用管理', [
        ['APP 清單', '搜尋、收藏、依安裝數排序', 'apps', '#apps', null],
        ['績效指標', '版本、期間、走勢與排名', 'kpi', '#kpi', null],
        ['收支總覽', '本月收支、各 App 與共用費用', 'report', '#finance', null]
      ]],
      ['產品資料', [
        ['社群總表', '社群營運資訊', 'kpi', '#coop-admin', null],
        ['影片資料', '觀看量與明細', 'report', '#videos', null],
        ['兒童產品資料', '遊玩量與明細', 'report', '#kids', null],
        ['帳號註冊人數', '各 APP 帳號數', 'report', '#accounts', null]
      ]]
    ],
    more: [
      ['帳號與顯示', [
        ['身分', '點開看權限', 'lock', 'act:admin-info', 'identity'],
        ['登出', '登出目前帳號', 'logout', 'act:logout', 'logout'],
        ['我的裝置', '記住裝置清單、登出單台或全部', 'lock', '#devices', null],
        ['深淺色', '淺色／深色切換（快速鍵 t）', 'moon', 'act:theme', null],
        ['快速鍵說明', '全部鍵盤快速鍵（?）', 'key', 'act:help', null],
        ['即時更新', '自動更新／暫停（快速鍵 p）', 'live', 'act:live-toggle', 'live']
      ]],
      ['系統管理', [
        ['資料來源', '資料新鮮度與來源狀態', 'sources', '#sources', null],
        ['設定／額度', '帳號、設定與額度', 'gear', 'act:pop-quota', null]
      ]],
      ['權限限定管理', [
        ['席位／交班', '在聊天室裡（更多操作 → 總指揮席位）', 'work', '#commander', null],
        ['指令佇列管理', '在聊天室裡（更多操作 → 指令佇列）', 'tasks', '#commander', null]
      ]]
    ]
  };
  // 每區第一組預設展開；點分組標題切換
  const zoneOpen = new Set(['work:指揮與任務', 'monitor:系統健康', 'apps-zone:應用管理', 'more:帳號與顯示']);
  function zoneRowHtml(row) {
    const name = row[0], sub = row[1], icon = row[2], target = row[3], badge = row[4];
    let title = name, badgeHtml = '';
    if (badge === 'identity') { const chip = $('#admin-chip span'); title = '身分：' + (chip ? chip.textContent : '管理者'); }
    else if (badge === 'logout') { const out = $('#passcode-logout'); if (!out || out.hidden) return ''; }
    else if (badge === 'live') badgeHtml = '<em class="z-badge">' + (S.live ? '自動更新中' : '已暫停') + '</em>';
    else if (badge === 'inbox') { const n = inboxOpen(); if (n) badgeHtml = '<em class="z-badge">' + n + '</em>'; }
    else if (badge === 'alerts') { const n = D.ALERTS.filter(D.needsHank).length; if (n) badgeHtml = '<em class="z-badge is-red">' + n + '</em>'; }
    const inner = '<span class="z-ic">' + ico(icon) + '</span><span class="z-t"><b>' + esc(title) + '</b><small>' + esc(sub) + '</small></span>' + badgeHtml + ico('next', 'z-go');
    if (target.indexOf('act:') === 0) return '<button type="button" class="zrow" data-act="' + esc(target.slice(4)) + '">' + inner + '</button>';
    return '<a class="zrow" href="' + esc(target) + '">' + inner + '</a>';
  }
  function groupHtml(zone, g) {
    const key = zone + ':' + g[0], open = zoneOpen.has(key);
    return '<section class="group' + (open ? ' open' : '') + '">' +
      '<button type="button" class="grouphead' + (open ? ' open' : '') + '" data-act="zone-fold" data-v="' + esc(key) + '" aria-expanded="' + open + '"><span>' + esc(g[0]) + '</span><em>' + g[1].length + ' 項</em>' + ico('chev', 'gh-chev') + '</button>' +
      (open ? '<div class="panel">' + g[1].map(zoneRowHtml).join('') + '</div>' : '') + '</section>';
  }
  function viewZone(zone) {
    return el => {
      const title = (PAGES[zone] || [])[1] || zone;
      el.innerHTML = head(title, '') + (ZONE_GROUPS[zone] || []).map(g => groupHtml(zone, g)).join('');
    };
  }
  // 子頁頂部：返回箭頭＋路徑（例如「工作 / 任務看板」）。分區頁與總覽不顯示；
  // 單一 APP 頁沿用它自己的麵包屑，這裡不重複。
  function crumbHtml() {
    if (S.view === 'app') return '';
    const p = PAGES[S.view];
    if (!p || S.view === p[0]) return '';
    const zone = ZONES.find(z => z[0] === p[0]);
    if (!zone) return '';
    return '<nav class="crumb" aria-label="麵包屑"><a href="#' + p[0] + '">' + ico('back') + esc(zone[1]) + '</a><span aria-hidden="true">／</span><b>' + esc(p[1]) + '</b></nav>';
  }
  // 總覽原 14 塊的新家（看板卡 1359 映射表）：兒童產品資料、影片資料、帳號註冊人數是新增子頁，
  // 內容沿用總覽原來的卡片函式，不刪功能。
  function viewKids(el) {
    el.innerHTML = head('兒童產品資料', '國小認字寫字與ㄅㄆㄇ的匿名使用事件（#383），每日彙總・台北時間') + '<div class="grid">' + kidsEventsCardHtml('c-12') + '</div>';
    mountKidsTrend();
  }
  function viewVideos(el) {
    el.innerHTML = head('影片資料', 'YouTube Shorts 逐日統計（muse-4 每日約 10:05 更新・台北時間）') + '<div class="grid">' + videoViewsCardHtml('c-12') + '</div>';
  }
  function viewAccounts(el) {
    el.innerHTML = head('帳號註冊人數', '各 APP 的註冊帳號數') + '<div class="grid">' + accountsCardHtml('c-12') + '</div>';
  }
  function viewGap(el) {
    el.innerHTML = head('每日回歸／缺口掃描', '每日報告與品質檢查') + '<div class="gap-view" id="gap-view"></div>';
    if (window.HubGap) { const host = $('#gap-view', el); window.HubGap.paint(host); window.HubGap.load(host); }
  }
  function viewInbox(el) {
    const inbox = D.inbox || { feedback: [], notes: [] };
    const noteOf = {};
    (inbox.notes || []).forEach(n => { if (n && n.ref) noteOf[n.ref] = n; });
    const stateOf = f => { const n = noteOf[f.ref]; return n ? n.state : ''; };
    const label = { human: '等你回', auto: '排程處理中', done: '已處理' };
    const rows = (inbox.feedback || []).filter(f => f).slice().sort((a, b) => (stateOf(a) === 'done') - (stateOf(b) === 'done'));
    const rowHtml = f => {
      const app = D.BYKEY[f.app], name = app ? app.short : (f.app || '—');
      const st = stateOf(f), when = f.at ? V.fStamp(f.at) : '';
      return '<a class="ov-row" href="#alerts"><span class="ov-ic' + (st === 'human' ? ' is-crit' : '') + '">' + ico(st === 'human' ? 'crit' : st === 'done' ? 'ok' : 'info') + '</span><span class="ov-t"><b>' + esc(name + ' 的問題回饋') + '</b><small>' + esc((f.text || '').slice(0, 80) || '（沒有文字）') + '</small></span><span class="ov-meta">' + esc(label[st] || '未處理') + (when ? '・' + esc(when) : '') + '</span></a>';
    };
    el.innerHTML = head('收件匣', '問題回饋：還沒處理的在上面，處理完的在下面。點一列到警示頁看完整內容。') +
      (rows.length ? '<section class="card ov-sec"><div class="ov-rows">' + rows.slice(0, 20).map(rowHtml).join('') + '</div>' + (rows.length > 20 ? '<p class="ov-more">還有 ' + (rows.length - 20) + ' 件</p>' : '') + '</section>' : '<p class="empty">沒有問題回饋。</p>');
  }

  // ---- 後台服務：有沒有回應、多快、可用率 --------------------------------------
  const pct = v => (v == null ? '—' : (v >= 99.995 || v === 0 ? v.toFixed(0) : v.toFixed(2)) + '%');
  /* daily-cell:start */
  // 一天測不到 60 次不評分（灰格加外框）；但 3 次以上全錯照舊紅色，真的壞掉不被蓋掉（看板卡 1624）
  function dailyCell(v, checks, failures) {
    if (v == null) return { cls: 'up-na', tip: '那天沒有檢查紀錄' };
    if (checks == null) return { cls: v >= 99.5 ? 'up-ok' : v >= 95 ? 'up-warn' : 'up-crit', tip: '' };   // 舊資料沒有測次，照舊門檻
    if (checks < 60 && !(checks >= 3 && failures === checks)) return { cls: 'up-few', tip: '只測 ' + checks + ' 次，錯 ' + failures + ' 次，次數太少不評分' };
    return { cls: v >= 99.5 ? 'up-ok' : v >= 95 ? 'up-warn' : 'up-crit', tip: '測 ' + checks + ' 次，錯 ' + failures + ' 次' };
  }
  /* daily-cell:end */
  function serviceRowsHtml(list) {
    return list.map(x => {
      const st = svcState(x), apps = x.apps.map(k => D.BYKEY[k]).filter(Boolean), n = Math.min(30, x.daily.up.length), off = x.daily.up.length - n, first = D.idxOfIso(x.daily.start) + off;
      const strip = x.daily.up.slice(off).map((v, i) => {
        const cell = dailyCell(v, x.daily.checks && x.daily.checks[off + i], x.daily.failures && x.daily.failures[off + i]);
        const detail = cell.cls === 'up-na' || cell.cls === 'up-few' ? cell.tip
          : '可用率 ' + pct(v) + (cell.tip ? '\n' + cell.tip : '') + (x.daily.ms[off + i] != null ? '\n平均回應 ' + x.daily.ms[off + i] + ' ms' : '');
        return '<i class="' + cell.cls + '" data-tip="' + esc(V.fDateDow(D.dayT(first + i)) + '\n' + detail) + '"></i>';
      }).join('');
      // 版本放在服務名稱下面那一行，表格才放得進 1024 寬的畫面
      const version = x.now && x.now.info ? '<span class="muted"> · ' + esc(x.now.info) + '</span>' : '';
      // 會睡眠的後台（2026-12-04）：每幾小時才問一次，近 24 小時那條大多是空的，是睡眠中，不是壞掉
      const sleeps = x.now && x.now.everyMinutes > 1 ? '<span class="muted"> · 沒人用時會睡眠，每 ' + (x.now.everyMinutes % 60 ? x.now.everyMinutes + ' 分鐘' : x.now.everyMinutes / 60 + ' 小時') + '檢查一次</span>' : '';
      return '<tr><td>' + pill(st[0] === 'live' ? 'info' : st[0], st[0] === 'ok' ? '正常' : st[0] === 'crit' ? '沒有回應' : '還沒檢查') + '</td><td><b>' + esc(x.name) + '</b><span class="sub-link">' +
        (apps.length ? apps.map(a => '<a href="#app-' + a.id + '">' + esc(a.short) + '</a>').join('、') : '共用') + version + sleeps + '</span></td><td class="num">' + (x.now && x.now.ok ? V.fmtInt(x.now.ms) + ' ms' : '—') + '</td><td>' + V.spark(x.recent.ms, { w: 96, h: 24 }) + '</td>' +
        '<td class="num">' + pct(x.uptime24h) + '</td><td><span class="up">' + strip + '</span><span class="up-n">' + pct(x.uptime30d) + '</span></td></tr>';
    }).join('');
  }
  function serviceTableHtml(list, title, sub) {
    return '<section class="card">' + cardHead(title, sub) + (list.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>狀態</th><th>服務</th><th class="num">回應時間</th><th>近 24 小時回應</th><th class="num">24 小時可用率</th><th>近 30 天可用率</th></tr></thead><tbody data-services="' + esc(list.map(x => x.id).join(',')) + '">' + serviceRowsHtml(list) + '</tbody></table></div>' +
      '<p class="hint">' + ico('info') + '<span>近 30 天那一排每一格是一天，灰色是那天還沒有檢查紀錄；有外框的灰格是那天測不到 60 次、次數太少不評分。可用率從開始檢查那天算起，不是從服務上線那天。</span></p>' : '<p class="empty">還沒有服務檢查的紀錄；伺服器啟動後一分鐘內會有第一筆。</p>') + '</section>';
  }
  // ---- 後台資源（新主機、Railway 分開列）：每個服務的上傳／下載、CPU、記憶體、空間、部署 ----------------
  const DEPLOY = { SUCCESS: ['ok', '運作中'], SLEEPING: ['info', '休眠中'], FAILED: ['crit', '部署失敗'], CRASHED: ['crit', '當掉了'], EXITED: ['crit', '停了'], MISSING: ['crit', '不見了'], REMOVED: ['info', '已移除'] };
  const infraSum = arr => (arr || []).reduce((t, v) => t + (v || 0), 0);
  const lastOf = arr => { for (let i = (arr || []).length - 1; i >= 0; i--) if (arr[i] != null) return arr[i]; return null; };
  const onHost = r => r.project === '主機';
  const railwayOf = r => (window.HubRailway || []).find(e =>
    e.service === r.name && (!e.project || e.project === r.project)) || null;
  function infraRowsHtml(rows) {
    return rows.map(r => {
      const h = r.hourly || {}, cfg = railwayOf(r);
      let st = cfg && cfg.kind === '已停用' ? ['info', '已停用']
        : r.deploy ? (DEPLOY[r.deploy.status] || ['info', '部署中']) : ['info', '—'];
      const apps = (r.apps || []).map(k => D.BYKEY[k]).filter(Boolean);
      const cpu = lastOf(h.cpu), mem = lastOf(h.memMb), v = r.volume, idle = !onHost(r) && st[0] === 'ok' && cpu == null && mem == null;
      if (idle) st = ['info', '沒在跑'];
      const pctUsed = v && v.sizeMb > 0 ? v.usedMb / v.sizeMb * 100 : null;
      const space = v ? '<span class="meter sm" style="--mc:var(--' + (pctUsed >= 95 ? 'crit' : pctUsed >= 80 ? 'warn' : 'accent') + ')"><i style="width:' + Math.min(100, pctUsed).toFixed(0) + '%"></i></span><span class="lm-n" data-tip="' +
        esc('已用 ' + V.fmt('mb', v.usedMb) + '，上限 ' + V.fmt('mb', v.sizeMb)) + '">' + pctUsed.toFixed(0) + '%</span>' : '<span class="muted">—</span>';
      return '<tr><td' + (r.deploy && r.deploy.at ? ' data-tip="' + esc('最新部署 ' + V.fStamp(r.deploy.at)) + '"' : '') + '>' + pill(st[0], st[1]) + '</td><td><b>' + esc(r.name) + '</b><span class="sub-link">' + esc(r.project) +
        (apps.length ? '・' + apps.map(a => '<a href="#app-' + a.id + '">' + esc(a.short) + '</a>').join('、') : '') + '</span></td>' +
        '<td class="num"><span class="nowrap">↑ ' + V.fmt('mb', infraSum(h.netInMb)) + '</span><br><span class="nowrap">↓ ' + V.fmt('mb', infraSum(h.netOutMb)) + '</span></td><td>' + V.spark(h.netOutMb || [], { w: 80, h: 24 }) + '</td>' +
        '<td class="num">' + (cpu == null ? '—' : cpu.toFixed(2) + ' 核') + '</td><td class="num">' + (mem == null ? '—' : V.fmt('mb', mem)) + '</td><td>' + space + '</td></tr>';
    }).join('');
  }
  function infraTableHtml(rows, title, sub, more) {
    if (!rows.length) return '';
    const sorted = rows.slice().sort((a, b) => (infraSum(b.hourly && b.hourly.netInMb) + infraSum(b.hourly && b.hourly.netOutMb)) - (infraSum(a.hourly && a.hourly.netInMb) + infraSum(a.hourly && a.hourly.netOutMb)));
    const up = rows.reduce((t, r) => t + infraSum(r.hourly && r.hourly.netInMb), 0), down = rows.reduce((t, r) => t + infraSum(r.hourly && r.hourly.netOutMb), 0);
    return '<section class="card">' + cardHead(title, sub + '・近 24 小時上傳 ' + V.fmt('mb', up) + '、下載 ' + V.fmt('mb', down)) +
      '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>狀態</th><th>服務</th><th class="num">近 24 小時<br>上傳／下載</th><th>下載走勢</th><th class="num">CPU</th><th class="num">記憶體</th><th>空間</th></tr></thead><tbody>' +
      infraRowsHtml(sorted) + '</tbody></table></div><p class="hint">' + ico('info') + '<span>上傳是服務收到的資料（使用者上傳照片、刊登圖片），下載是服務送出的資料（看照片、載入頁面）。CPU 與記憶體是最近一小時的平均；空間用到 80% 會出警示。' + (more || '') + '</span></p></section>';
  }
  function infraSplitHtml(rows, lead) {
    return infraTableHtml(rows.filter(onHost), lead + '新主機', '現在提供服務的主機，每小時更新', '服務之間互傳（例如網站讀資料庫）兩邊都會算，合計會比實際對外的流量大。') +
      infraTableHtml(rows.filter(r => !onHost(r)), lead + 'Railway', '還沒搬走的，和給舊版 App 轉接用的，每小時更新');
  }
  function railwayHtml(rows) {
    rows = rows.filter(r => !onHost(r));  // 新主機有自己的主機服務表，Railway 區塊只放 Railway、加總不算新主機
    if (!rows.length) return '';
    const live = [], stopped = [], unclassified = [];
    rows.forEach(r => { const c = railwayOf(r);
      (!c ? unclassified : c.kind === '已停用' ? stopped : live).push(r); });
    live.sort((a, b) => (railwayOf(a) ? 0 : 1) - (railwayOf(b) ? 0 : 1));
    return '<details class="card"><summary>Railway 仍在運作（' + live.length + ' 個）</summary>' +
      infraTableHtml(live, '後台資源：Railway', 'Railway 上每個服務的流量、CPU、記憶體、空間與部署狀態，每小時更新') +
      '</details>' +
      (unclassified.length ? '<details class="card"><summary>Railway 還沒分類（' + unclassified.length + ' 個）</summary>' + infraTableHtml(unclassified, '還沒分類', '不在名單上，不算仍在運作') + '</details>' : '') +
      (stopped.length ? '<details class="card"><summary>Railway 已停用，還沒刪（' +
        stopped.length + ' 個）</summary>' +
        infraTableHtml(stopped, '已停用服務', '1/1 停掉的舊網址，Hank 同意後才刪') + '</details>' : '');
  }
  function drawResponse(el) {
    const host = $('#lv-resp', el), list = D.services;
    if (!host) return;
    let x, step, pick;
    if (S.win === '24h') {
      const r = (list[0] || {}).recent;
      if (r) { x = Array.from({ length: r.up.length }, (_, i) => r.from + i * r.step); step = r.step; pick = svc => svc.recent.ms; }
    } else {
      const d = (list[0] || {}).daily, n = S.win === '7d' ? 7 : 30;
      if (d) { const first = D.idxOfIso(d.start) + d.up.length - n; x = Array.from({ length: n }, (_, i) => D.dayT(first + i)); step = DAY; pick = svc => svc.daily.ms.slice(-n); }
    }
    const series = x ? list.map((svc, i) => ({ key: svc.id, name: svc.name, color: 'var(--s' + (i % 8 + 1) + ')', style: 'line', values: pick(svc) })).filter(q => anyKnown(q.values)) : [];
    if (!series.length) { host.innerHTML = '<p class="empty">這段時間還沒有檢查紀錄。</p>'; $('#lv-lg-resp', el).hidden = true; return; }
    V.legend($('#lv-lg-resp', el), V.timeChart(host, { group: 'live', pin: false, x: x, step: step, series: series, direct: false, fmt: v => V.fmtInt(v) + ' ms', axisFmt: V.axisFmt('int'), zero: true, integer: true, label: '後台回應時間' }));
  }
  // 留存：每一列是同一週加入的人，之後第 N 天還有多少比例回來
  function retentionHtml(a, cls, tools) {
    const r = D.retention(a), N = [1, 3, 7, 14, 30];
    if (!r) return '';
    const rows = r.cohorts.map(c => ({ c: c, cells: N.map(n => (c['d' + n] == null || !c.size ? null : c['d' + n] / c.size * 100)) }));
    let max = 0;
    rows.forEach(x => x.cells.forEach(v => { if (v != null && v > max) max = v; }));
    const wk = c => V.fDate(D.dayT(D.idxOfIso(c.start)));
    return '<section class="card ' + cls + '">' + cardHead(esc(a.short) + '的留存', '每一列是同一週加入的人，往右看之後第幾天還有多少比例回來・' + esc(r.basis || ''), tools) +
      '<div class="tbl-wrap"><table class="hm"><thead><tr><th>加入的那一週</th><th class="num">人數</th>' + N.map(n => '<th>第 ' + n + ' 天</th>').join('') + '</tr></thead><tbody>' +
      rows.map(x => '<tr><th scope="row">' + wk(x.c) + ' 起</th><td class="num">' + V.fmtInt(x.c.size) + '</td>' + x.cells.map((v, i) => (v == null
        ? '<td class="hm-c is-na" data-tip="' + esc(wk(x.c) + ' 那一週\n' + (x.c.size ? '還沒全部到第 ' + N[i] + ' 天' : '沒有人加入')) + '">·</td>'
        : '<td class="hm-c hm-' + (max ? Math.min(6, Math.floor(v / max * 7)) : 0) + '" tabindex="0" data-tip="' + esc(wk(x.c) + ' 那一週加入的 ' + V.fmtInt(x.c.size) + ' 人\n第 ' + N[i] + ' 天有 ' + V.fmtInt(x.c['d' + N[i]]) + ' 人回來（' + v.toFixed(1) + '%）') + '">' + v.toFixed(0) + '%</td>')).join('') + '</tr>').join('') +
      '</tbody></table></div><div class="scale"><span>低</span>' + [0, 1, 2, 3, 4, 5, 6].map(k => '<i class="hm-' + k + '"></i>').join('') + '<span>高</span><em>灰色的點是還沒到那一天</em></div>' +
      '<p class="hint">' + ico('info') + '<span>人數少的那幾週，一兩個人就會讓比例差很多，看趨勢就好。</span></p></section>';
  }

  // ---- 即時監控 ----------------------------------------------------------------
  function workerRowsHtml(workers) {
    const rec = D.ops.recent, cpuMax = Math.max(100, Math.max.apply(null, workers.map(w => w.cpuCorePercent || 0)));
    return workers.map(w => {
      const st = workerState(w), app = w.app ? D.BYKEY[w.app] : null, defs = D.ops.series.filter(s => s.group === 'work' && s.worker === w.id);
      let done = null, last = null;
      const lines = ['近 24 小時完成的工作'];
      defs.forEach(s => {
        const v = rec && rec.perWork[s.id] ? sumKnown(rec.perWork[s.id]) : null;
        if (v != null) done = (done || 0) + v;
        lines.push(s.label + '　' + (v == null ? '—' : V.fmtInt(v) + ' 件'));
        const t = D.ops.workTotals[s.id];
        if (t && t.lastCompletedAt && (!last || t.lastCompletedAt > last)) last = t.lastCompletedAt;
      });
      const off = w.processOnline === false, cpu = off ? null : w.cpuCorePercent;
      return '<tr><td' + (st[2] ? ' tabindex="0" data-tip="' + esc(st[2]) + '"' : '') + '>' + pill(st[0], st[1]) + '</td><td><b>' + esc(w.name) + '</b>' + (app ? '<a class="sub-link" href="#app-' + app.id + '">' + esc(app.short) + '</a>' : '<span class="sub-link">共用</span>') + '</td>' +
        '<td>' + (cpu == null ? '<span class="muted">—</span>' : '<span class="meter sm" style="--mc:var(--' + (cpu >= 300 ? 'crit' : cpu >= 150 ? 'warn' : 'accent') + ')"><i style="width:' + Math.min(100, cpu / cpuMax * 100).toFixed(0) + '%"></i></span><span class="lm-n">' + (cpu / 100).toFixed(2) + ' 核心</span>') + '</td>' +
        '<td class="num">' + (off || w.memoryBytes == null ? '—' : V.fmt('mem', w.memoryBytes)) + '</td>' +
        '<td class="num"' + (defs.length ? ' tabindex="0" data-tip="' + esc(lines.join('\n')) + '"' : '') + '>' + (defs.length ? (done == null ? '—' : V.fmtInt(done) + ' 件') : '<span class="muted">不計件</span>') + '</td>' +
        '<td class="muted">' + (last ? '<span data-ago="' + last + '"></span>' : '—') + '</td></tr>';
    }).join('');
  }
  function workerTableHtml(workers, title, sub) {
    return '<section class="card">' + cardHead(title, sub) + (workers.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>狀態</th><th>Worker</th><th>CPU</th><th class="num">記憶體</th><th class="num">近 24 小時完成</th><th>最後一次完成</th></tr></thead><tbody data-workers="' + esc(workers.map(w => w.id).join(',')) + '">' + workerRowsHtml(workers) + '</tbody></table></div><p class="hint">' + ico('info') + '<span>游標移到「近 24 小時完成」的數字上，可以看每一種工作各完成幾件。</span></p>' : '<p class="empty">監控目前沒有回報任何 worker。</p>') + '</section>';
  }
  function listingCells(compact) {
    const l = D.ops.listing, c = D.ops.chat;
    if (compact) {
      const current = l || {};
      return dmCell('今日上架', num(current.today && current.today.count) + ' 件', '今天還沒過完') + dmCell(window.HubWishlistText.t('上架 · 60 分鐘'), num(current.last60Minutes) + ' 件') +
        window.HubWishlistOps.recentCells(D.ops, Date.now(), openFolds.has('ws-catalogue')) + dmCell('公開可見', num(current.publiclyVisible) + ' 件') + dmCell('待公開', num(current.waitingToPublish) + ' 件') +
        dmCell('聊聊待問', c && c.pendingCount != null ? c.pendingCount + ' 則' : '—', '買家詢問等待核准或轉達；最多延遲約 2 小時');
    }
    if (!l) return '';
    return dmCell('今日上架', num(l.today && l.today.count) + ' 件', '今天還沒過完') + dmCell('昨日上架', num(l.yesterday && l.yesterday.count) + ' 件') + dmCell('近 60 分鐘', num(l.last60Minutes) + ' 件') +
      dmCell('近 24 小時平均', l.perHour24h == null ? '—' : Math.round(l.perHour24h) + ' 件／小時', l.targetPerHour == null ? '' : '目標是每小時 ' + l.targetPerHour + ' 件') +
      dmCell('近 7 天平均', l.perHour168h == null ? '—' : Math.round(l.perHour168h) + ' 件／小時') + dmCell('累計上架', num(l.cumulative && l.cumulative.count) + ' 件', l.cumulative && l.cumulative.from ? '自 ' + V.fStamp(l.cumulative.from) + ' 起' : '') +
      dmCell('公開可見', num(l.publiclyVisible) + ' 件') + dmCell('待公開', num(l.waitingToPublish) + ' 件') + dmCell('已下架', num(l.records && l.records.withdrawn) + ' 筆') +
      dmCell('聊聊待問', c && c.pendingCount != null ? c.pendingCount + ' 則' : '—', '買家詢問等待核准或轉達；最多延遲約 2 小時');
  }
  const liveCard = (k, title, sub) => '<section class="card c-6"><header class="card-h"><div class="card-t"><h2>' + title + '</h2><p class="sub">' + sub + '</p></div><b class="card-n" id="lv-n-' + k + '">—</b></header><div class="legend" id="lv-lg-' + k + '" hidden></div><div class="tc lv-chart" id="lv-' + k + '"></div></section>';
  async function loadLive(el) {
    const seq = ++liveSeq, w = LIVE_WIN[S.win], o = D.ops, now = Date.now();
    const cpuTo = S.win === '30d' ? D.dayT(D.today + 1) : Math.ceil(now / w.cpuBucket) * w.cpuBucket, cpuFrom = cpuTo - w.span, cpuN = Math.round(w.span / w.cpuBucket);
    const cntTo = S.win === '30d' ? cpuTo : Math.ceil(now / w.cntBucket) * w.cntBucket, cntFrom = cntTo - w.span, cntN = Math.round(w.span / w.cntBucket);
    const workers = o.workers, wids = D.workIds();
    const got = await Promise.all([
      D.opsSeries(workers.map(x => 'cpu.' + x.id + '.core').slice(0, 24), w.cpuStep, cpuFrom, cpuTo).catch(() => null),
      D.opsSeries(['wishlist.listed', 'wishlist.visible'].concat(wids).slice(0, 24), w.cntStep, cntFrom, cntTo).catch(() => null)
    ]);
    if (seq !== liveSeq || !$('#lv-cpu', el)) return;
    const pts = (res, id) => (res && res[id] && res[id].points) || [];
    const xOf = (from, step, n) => Array.from({ length: n }, (_, i) => from + i * step);
    const draw = (k, cfg, legend) => {
      const host = $('#lv-' + k, el);
      if (!cfg.series.some(s => anyKnown(s.values))) { host.innerHTML = '<p class="empty">這段時間沒有讀數。</p>'; $('#lv-lg-' + k, el).hidden = true; return; }
      const chart = V.timeChart(host, Object.assign({ group: 'live', pin: false }, cfg));
      if (legend) V.legend($('#lv-lg-' + k, el), chart);
    };
    // CPU：每個 worker 一條線，單位是核心數
    const cpuSeries = workers.map((x, i) => ({ key: x.id, name: x.name, short: x.name.slice(0, 10), color: 'var(--s' + (i % 8 + 1) + ')', style: 'line', values: D.bucketize(pts(got[0], 'cpu.' + x.id + '.core'), cpuFrom, w.cpuBucket, cpuN, 'gauge').map(v => (v == null ? null : v / 100)) })).filter(s => anyKnown(s.values));
    draw('cpu', { x: xOf(cpuFrom, w.cpuBucket, cpuN), step: w.cpuBucket, series: cpuSeries, direct: false, fmt: v => v.toFixed(2) + ' 核心', axisFmt: V.axisFmt('fix2'), zero: true, label: 'AI worker CPU' }, true);
    // 完成件數：每個 worker 疊在一起
    const workSeries = workers.map((x, i) => {
      const ids = wids.filter(id => id.split('.')[1] === x.id), vals = new Array(cntN).fill(null);
      ids.forEach(id => D.bucketize(pts(got[1], id), cntFrom, w.cntBucket, cntN, 'count').forEach((v, j) => { if (v != null) vals[j] = (vals[j] || 0) + v; }));
      return { key: x.id, name: x.name, color: 'var(--s' + (i % 8 + 1) + ')', style: 'bar', values: vals };
    }).filter(s => anyKnown(s.values));
    draw('work', { x: xOf(cntFrom, w.cntBucket, cntN), step: w.cntBucket, series: workSeries, stacked: true, fmt: v => V.fmtInt(v) + ' 件', axisFmt: V.axisFmt('int'), integer: true, label: 'AI 完成工作' }, true);
    const l = o.listing, perBucket = l && l.targetPerHour != null ? l.targetPerHour * w.cntBucket / HOUR : null;
    draw('listed', { x: xOf(cntFrom, w.cntBucket, cntN), step: w.cntBucket, series: [{ key: 'listed', name: '成功上架', color: 'var(--s1)', style: 'bar', values: D.bucketize(pts(got[1], 'wishlist.listed'), cntFrom, w.cntBucket, cntN, 'count') }], fmt: v => V.fmtInt(v) + ' 件', axisFmt: V.axisFmt('int'), integer: true,
      threshold: perBucket == null ? null : { value: perBucket, kind: 'target', label: '目標 ' + V.fmtInt(perBucket) + (w.cntBucket >= DAY ? '／天' : '／小時') }, label: 'Wishlist 上架' });
    draw('visible', { x: xOf(cntFrom, w.cntBucket, cntN), step: w.cntBucket, series: [{ key: 'visible', name: '公開可見商品', color: 'var(--s1)', style: 'line', values: D.bucketize(pts(got[1], 'wishlist.visible'), cntFrom, w.cntBucket, cntN, 'gauge') }], fmt: v => V.fmtInt(v) + ' 件', axisFmt: V.axisFmt('int'), zero: false, integer: true, label: '公開可見商品' });
  }
  // 主機四塊各放原位容器（核准順序），每分鐘只換容器內容，不搬位置。
  function hostParts() {
    if (!window.HubHost) return [];
    return [
      { el: $('#host-strip-live'), html: window.HubHost.stripHtml(D.host) },
      { el: $('#host-card-live'), html: window.HubHost.cardHtml(D.host, S.win) },
      { el: $('#host-services-live'), html: window.HubHost.servicesHtml(D.host) },
      { el: $('#host-checks-live'), html: window.HubHost.checksHtml(D.host) }
    ];
  }
  // 每分鐘只換主機區塊：數值變、403 清資料、失效/恢復都即時反映，展開與焦點以穩定鍵保留。
  function paintHost() {
    if (!window.HubHost || !$('#host-card-live')) return;
    window.HubHost.repaint(hostParts());
  }
  function paintLiveNumbers() {
    paintHost();
    const n = nowValues(), l = D.ops.listing, set = (id, t) => { const e = $(id); if (e) e.textContent = t; };
    set('#lv-n-cpu', n.cpu == null ? '—' : (n.cpu / 100).toFixed(2) + ' 核心');
    set('#lv-n-work', n.work == null ? '—' : '24 小時 ' + V.fmtInt(n.work) + ' 件');
    set('#lv-n-listed', l && l.today ? '今日 ' + num(l.today.count) + ' 件' : '—');
    set('#lv-n-visible', l && l.publiclyVisible != null ? V.fmtInt(l.publiclyVisible) + ' 件' : '—');
    set('#lv-n-resp', n.svcKnown ? n.svcOk + '／' + n.svcKnown + ' 正常' : '—');
    $$('[data-services]').forEach(tb => { const ids = tb.dataset.services.split(','); tb.innerHTML = serviceRowsHtml(D.services.filter(x => ids.indexOf(x.id) >= 0)); });
    $$('[data-workers]').forEach(tb => { const ids = tb.dataset.workers.split(','); tb.innerHTML = workerRowsHtml(D.ops.workers.filter(w => ids.indexOf(w.id) >= 0)); });
    const dm = $('#lv-listing');
    if (dm) dm.innerHTML = listingCells(dm.dataset.compact === 'true');
  }
  function viewLive(el) {
    const o = D.ops, w = LIVE_WIN[S.win];
    el.innerHTML = head('即時監控', '後台服務每分鐘檢查一次；AI worker 與 Wishlist 的讀數每 5 分鐘送來一批。這一頁每分鐘更新。', seg('win', S.win, Object.keys(LIVE_WIN).map(k => [k, LIVE_WIN[k].name])) + '<button type="button" class="btn" data-act="live-toggle" id="live-btn"></button>') +
      '<div id="host-strip-live">' + (window.HubHost ? window.HubHost.stripHtml(D.host) : '') + '</div>' +
      nowStripHtml() +
      '<div id="host-card-live">' + (window.HubHost ? window.HubHost.cardHtml(D.host, S.win) : '') + '</div>' +
      (o.ok ? '' : '<p class="note">' + ico('warn') + '營運數據目前讀不到，下面的圖表與表格會是空的。其他頁面不受影響。</p>') +
      serviceTableHtml(D.services, '後台服務', 'EClaw 主站每分鐘問一次各後台的健康檢查網址，記下有沒有回應、花了多久；沒人用時會睡眠的遊戲後台每 6 小時才問一次，免得把它叫醒') +
      '<div class="grid">' + liveCard('resp', '後台回應時間', (S.win === '24h' ? '每 5 分鐘' : '每天') + '的平均回應時間，一個服務一條線') + liveCard('cpu', 'AI worker CPU', '每個 worker 用了幾顆核心・' + (w.cpuBucket >= DAY ? '每日平均' : w.cpuBucket >= HOUR ? '每小時平均' : '每 10 分鐘平均')) + liveCard('work', 'AI 完成工作', (w.cntBucket >= DAY ? '每天' : '每小時') + '完成的件數，依 worker 疊在一起') +
      liveCard('listed', 'Wishlist 上架', (w.cntBucket >= DAY ? '每天' : '每小時') + '第一次公開的紀錄數・虛線是目標') + liveCard('visible', '公開可見商品', 'Wishlist.ai 上現在看得到的商品數') + '</div>' +
      workerTableHtml(o.workers, 'AI worker', '每個 worker 現在的狀態與最近完成的工作') +
      '<div id="host-services-live">' + (window.HubHost ? window.HubHost.servicesHtml(D.host) : '') + '</div>' +
      railwayHtml(D.infra) +
      '<div id="host-checks-live">' + (window.HubHost ? window.HubHost.checksHtml(D.host) : '') + '</div>' +
      '<section class="card">' + cardHead('Wishlist.ai 現況', '上架與公開的最新數字') + (o.listing ? '<div class="dm" id="lv-listing">' + listingCells() + '</div>' : '<p class="empty">目前讀不到 Wishlist 的上架報表。</p>') + '</section>';
    mountNow(el);
    syncLiveUi();
    paintLiveNumbers();
    if (S.live) refreshLive().catch(() => {});
    drawResponse(el);
    loadLive(el);
    liveHooks.push(paintLiveNumbers);
  }

  // ---- 績效指標 ----------------------------------------------------------------
  function scorecardHtml(rows, apps) {
    return '<section class="card">' + cardHead('計分卡', '每一項和它自己的前一期比。有明訂目標的才有達成率。') + '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>指標</th><th class="num">本期</th><th class="num">前期</th><th>變化</th><th class="num">目標</th><th>達成率</th><th>走勢</th><th>期間</th></tr></thead><tbody>' +
      rows.map(r => {
        const def = M[r.key], sel = S.kpi === r.key, R = r.R, P = r.P;
        return '<tr class="is-click' + (sel ? ' is-sel' : '') + '" tabindex="0" role="button" aria-pressed="' + sel + '" data-act="pick-kpi" data-v="' + r.key + '"><td><b>' + esc(def.name) + (def.type === 'level' ? '（日均）' : '') + '</b><span class="sub-link">' + esc(def.note) + '</span></td><td class="num strong">' + fv(r.key, r.cur) + '</td><td class="num muted">' + fv(r.key, r.prev) + '</td><td>' + deltaHtml(r.key, r.d) + '</td><td class="num">' + (r.tgt == null ? '<span class="muted">沒有設定</span>' : fv(r.key, r.tgt)) + '</td><td class="att">' + (r.a ? meterHtml(r.a, '達成率') + '<em>' + Math.round(r.a.ratio * 100) + '%</em>' : '—') + '</td><td>' +
          V.spark(D.series(r.key, apps, R.from, R.step, R.n), { cmp: S.compare && canCompare(r.key, P) ? D.series(r.key, apps, P.from, R.step, R.n) : null, w: 104, h: 26 }) + '</td><td class="muted">' + spanText(R) + '<span class="sub-link">' + esc(endNote(r.key)) + '</span></td></tr>';
      }).join('') + '</tbody></table></div></section>';
  }
  function funnelHtml(apps) {
    const R = win('intro'), all = apps.length === D.APPS.length;
    const steps = [];
    if (all) steps.push({ name: '打開作品集', value: D.siteViews(R.from, R.to) });
    steps.push({ name: '打開 APP 介紹', value: D.total('intro', apps, R.from, R.to) }, { name: '點去商店', value: D.total('clicks', apps, R.from, R.to) });
    const f = steps.filter(s => s.value != null), top = f.length ? Math.max.apply(null, f.map(s => s.value)) : 0;
    const body = f.length >= 2 && top > 0 ? '<div class="fn">' + f.map((s, i) => (i ? '<div class="fn-step">' + ico('down') + '<span>' + (f[i - 1].value ? (s.name === '點去商店' ? '每 100 次介紹瀏覽點 ' + (s.value / f[i - 1].value * 100).toFixed(1) + ' 次（含直接在卡片點去商店的）' : (s.value / f[i - 1].value * 100).toFixed(1) + '% 走到下一步') : '—') + '</span></div>' : '') + '<div class="fn-r" tabindex="0" data-tip="' + esc(s.name + '\n' + V.fmtInt(s.value) + ' 次') + '"><span class="fn-n">' + esc(s.name) + '</span><span class="fn-b"><i class="ord-' + (i + 1) + '" style="width:' + Math.max(s.value ? 1.5 : 0, s.value / top * 100).toFixed(1) + '%"></i></span><b class="fn-v">' + V.fmtInt(s.value) + '</b></div>').join('') + '</div><p class="hint">' + ico('info') + '<span>這是「次數」不是「人數」：同一個人看兩次算兩次。安裝數來自商店報表，更新時間不同，所以不放在同一張圖。</span></p>' : '<p class="empty">這段期間沒有作品集的流量紀錄。</p>';
    return '<section class="card c-5">' + cardHead('作品集漏斗', spanText(R) + '・從打開作品集，到點去商店' + (all ? '' : '・只看選取的 APP')) + body + '</section>';
  }
  function moversHtml(apps) {
    const key = S.kpi, def = M[key], R = win(key), P = prevOf(R);
    const rows = apps.filter(a => D.hasData(key, a)).map(a => { const den = denOf(key, [a], R, P); return { a: a, d: delta(key, D.total(key, [a], R.from, R.to), prevTotal(key, [a], P), den[0], den[1]) }; }).filter(r => r.d && isFinite(r.d.v) && r.d.dir !== 0).sort((x, y) => y.d.v - x.d.v);
    const pick = rows.length > 8 ? rows.slice(0, 4).concat(rows.slice(-4)) : rows, max = pick.reduce((m, r) => Math.max(m, Math.abs(r.d.v)), 0) || 1;
    return '<section class="card c-5">' + cardHead('成長與下滑', esc(def.name) + '・' + cmpLabel(R) + (rows.length > 8 ? '・前 4 名與後 4 名' : '')) + (pick.length ? '<div class="dv">' + pick.map(r => '<a class="dv-r" href="#app-' + r.a.id + '" data-tip="' + esc(r.a.name + '\n' + def.name + ' ' + deltaText(r.d)) + '"><span class="dv-n">' + esc(r.a.short) + '</span><span class="dv-b"><i class="' + (r.d.v >= 0 ? 'is-pos' : 'is-neg') + '" style="width:' + (Math.abs(r.d.v) / max * 50).toFixed(1) + '%"></i></span><span class="dv-v">' + deltaHtml(key, r.d) + '</span></a>').join('') + '</div><p class="hint">' + ico('info') + '<span>長條往右是增加、往左是減少；是好是壞看右邊箭頭的顏色。</span></p>' : '<p class="empty">沒有哪一款的「' + esc(def.name) + '」和前一期不同。</p>') + '</section>';
  }
  function revenueSeries(apps, R) {
    const step = R.days > 45 ? 7 : 1, n = Math.floor(R.days / step), from = R.to - n * step;
    const rows = apps.filter(a => D.hasData('revenue', a)).map(a => ({ a: a, v: D.appSeries(a, 'revenue', from, step, n), t: D.total('revenue', [a], from, R.to) || 0 })).filter(r => r.t > 0).sort((x, y) => y.t - x.t);
    const top = rows.slice(0, 7), rest = rows.slice(7);
    const series = top.map((r, i) => ({ key: r.a.id, name: r.a.short, color: 'var(--s' + (i + 1) + ')', style: 'bar', values: r.v }));
    if (rest.length) series.push({ key: 'other', name: '其他 ' + rest.length + ' 款', color: 'var(--deemph)', style: 'bar', values: Array.from({ length: n }, (_, i) => { let s = null; rest.forEach(r => { if (r.v[i] != null) s = (s || 0) + r.v[i]; }); return s; }) });
    return { series: series, x: Array.from({ length: n }, (_, i) => D.dayT(from + i * step)), step: step };
  }
  // 績效頁的留存：有留存數據的 APP 選一款看
  function retentionPickHtml(apps) {
    const have = apps.filter(a => D.retention(a));
    if (!have.length) return '<section class="card c-7">' + cardHead('留存', '每週加入的人之後還有多少比例回來') + '<p class="empty">選取的 APP 沒有留存數據。目前有的是 REBOUND、雙城烽火與 Wishlist.ai，由收集工具從各自的後台算出來。</p></section>';
    const cur = have.find(a => a.id === S.retApp) || have[0];
    return retentionHtml(cur, 'c-7', have.length > 1 ? '<label class="sr-only" for="ret-app">看哪一款 APP 的留存</label><select class="sel" id="ret-app" data-bind="ret-app">' + have.map(a => '<option value="' + a.id + '"' + (a === cur ? ' selected' : '') + '>' + esc(a.short) + '</option>').join('') + '</select>' : '');
  }
  function viewKpi(el) {
    const apps = selApps(), keys = KPI_KEYS.filter(D.anyData);
    if (keys.indexOf(S.kpi) < 0) S.kpi = keys[0] || 'installs';
    const rows = keys.map(k => kpiCalc(k, apps)), key = S.kpi, def = M[key], R = win(key), P = prevOf(R), RR = win('revenue');
    el.innerHTML = head('績效指標', '每一項都和前一期比。點計分卡的一列，下面的圖會換成那一項。') + scorecardHtml(rows, apps) +
      '<div class="grid"><section class="card c-7">' + cardHead(esc(def.name) + '的走勢', spanText(R) + '・' + stepName(R) + '・' + endNote(key), seg('kpi-view', S.kpiView, [['chart', '圖表'], ['table', '表格']])) + '<div class="legend" id="kpi-legend" hidden></div><div class="tc ex-chart" id="kpi-chart"></div><div id="kpi-table" hidden></div></section>' + rankHtml(key, 'c-5') + '</div>' +
      '<div class="grid">' + funnelHtml(apps) + '<section class="card c-7">' + cardHead('廣告收入組成', '', seg('rev-view', S.revView, [['chart', '圖表'], ['table', '表格']]), 'rev-sub') + '<div class="legend" id="rev-legend" hidden></div><div class="tc ex-chart" id="rev-chart"></div><div id="rev-table" hidden></div></section></div>' +
      '<div class="grid">' + moversHtml(apps) + retentionPickHtml(apps) + '</div>' + feedbackCardHtml(apps, '') + multiplesHtml(apps);
    mountMultiples(el);
    // 走勢＋目標線
    const cnt = def.type === 'count', series = [{ key: 'cur', name: '本期', color: 'var(--s1)', style: cnt ? 'bar' : 'line', values: D.series(key, apps, R.from, R.step, R.n) }];
    if (S.compare && canCompare(key, P)) series.push({ key: 'prev', name: '前一期', color: 'var(--deemph)', style: 'dash', values: D.series(key, apps, P.from, R.step, R.n) });
    const per = D.target(key, apps, R.from, R.from + R.step), host = $('#kpi-chart', el), tableEl = $('#kpi-table', el);
    if (anyKnown(series[0].values)) {
      host.hidden = S.kpiView === 'table';
      tableEl.hidden = S.kpiView !== 'table';
      const chart = CH.kpi = V.timeChart(host, {
        x: xs(R), step: R.step * DAY, series: series, fmt: fmtOf(def), axisFmt: V.axisFmt(def.fmt), zero: def.type !== 'ratio', integer: cnt && !def.frac, group: 'kpi',
        threshold: per == null ? null : { value: per, kind: 'target', label: '目標 ' + fv(key, per) + (R.step >= 7 ? '／週' : '／天') },
        label: def.name + '，' + R.label, onBrush: setCustom,
        tipExtra: series.length > 1 ? i => { const d = delta(key, series[0].values[i], series[1].values[i],
          def.type === 'ratio' ? D.series(def.den, apps, R.from, R.step, R.n)[i] : null,
          def.type === 'ratio' ? D.series(def.den, apps, P.from, R.step, R.n)[i] : null); return d ? '對比前一期 ' + deltaText(d) : ''; } : null
      });
      const refresh = () => { if (S.kpiView === 'table') tableEl.replaceChildren(V.dataTable(chart.cfg, chart.hidden)); };
      V.legend($('#kpi-legend', el), chart, refresh);
      refresh();
    } else host.outerHTML = '<p class="empty">這段期間沒有「' + esc(def.name) + '」的資料。</p>';
    // 廣告收入組成
    const rev = revenueSeries(apps, RR), revHost = $('#rev-chart', el), revTable = $('#rev-table', el);
    $('#rev-sub', el).textContent = spanText(RR) + '・' + (rev.step >= 7 ? '每週' : '每日') + '一根・每款 APP 一種顏色・' + endNote('revenue');
    if (rev.series.length) {
      revHost.hidden = S.revView === 'table';
      revTable.hidden = S.revView !== 'table';
      const rc = V.timeChart(revHost, { x: rev.x, step: rev.step * DAY, stacked: true, series: rev.series, fmt: v => V.fmt('money', v), axisFmt: V.axisFmt('money'), label: '廣告收入組成，' + RR.label });
      const revRefresh = () => { if (S.revView === 'table') revTable.replaceChildren(V.dataTable(rc.cfg, rc.hidden)); };
      V.legend($('#rev-legend', el), rc, revRefresh);
      revRefresh();
    } else revHost.outerHTML = '<p class="empty">這段期間沒有廣告收入的紀錄。</p>';
  }
  // 評分與回饋：商店評分、評論數，作品集上的按讚、留言、內測回饋
  function feedbackCardHtml(apps, cls) {
    const L = D.latest, rows = apps.map(a => {
      const r = (L.rating || {})[a.key], rv = (L.reviews || {})[a.key], b = (L.betaFeedback || {})[a.key], fb = (L.feedback || {})[a.key];
      return { a: a, rating: r ? r.value : null, reviews: rv ? (rv.google || 0) + (rv.apple || 0) : null, likes: (L.likes || {})[a.key] || 0, comments: (L.comments || {})[a.key] || 0, beta: b || null, fb: fb || null };
    }).filter(r => r.rating != null || r.reviews || r.likes || r.comments || r.beta || r.fb).sort((x, y) => (y.likes + y.comments) - (x.likes + x.comments));
    return '<section class="card ' + cls + '">' + cardHead('評分與回饋', '商店評分與評論，加上作品集上的按讚、留言與內測回饋・累計到現在') + (rows.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>APP</th><th class="num">商店評分</th><th class="num">商店評論</th><th class="num">按讚</th><th class="num">留言</th><th class="num">內測回饋</th><th class="num">問題回饋</th></tr></thead><tbody>' +
      rows.slice(0, 12).map(r => '<tr class="is-click" tabindex="0" data-act="open-app" data-v="' + r.a.id + '"><td><div class="cell-app">' + appIco(r.a) + '<b>' + esc(r.a.short) + '</b></div></td><td class="num">' + (r.rating == null ? '—' : r.rating.toFixed(1)) + '</td><td class="num">' + (r.reviews == null ? '—' : V.fmtInt(r.reviews)) + '</td><td class="num">' + V.fmtInt(r.likes) + '</td><td class="num">' + V.fmtInt(r.comments) + '</td><td class="num">' + (r.beta ? V.fmtInt(r.beta.count) + (r.beta.rating != null ? '（平均 ' + r.beta.rating.toFixed(1) + '）' : '') : '—') + '</td><td class="num">' + (r.fb ? V.fmtInt(r.fb.count) : '—') + '</td></tr>').join('') + '</tbody></table></div>' : '<p class="empty">選取的 APP 還沒有評分或回饋。</p>') + '</section>';
  }

  // ---- APP 列表 ------------------------------------------------------------------
  const colOn = c => c.fixed || (S.cols[c.k] != null ? S.cols[c.k] : !c.off);
  function appsData() {
    const q = S.q.trim().toLowerCase(), L = D.latest, all = {};
    D.byInstalls().forEach(x => { all[x.app.id] = x.installs; });
    const list = selApps().filter(a => (S.cat === 'all' || a.cat === S.cat) && (S.stage === 'all' || (S.stage === 'dev') === (a.stage === 'dev')) && (!q || (a.name + ' ' + a.short + ' ' + a.aliases + ' ' + a.id).toLowerCase().indexOf(q) >= 0));
    const wins = {};
    COLS.forEach(c => { if (c.m) wins[c.k] = win(c.k); });
    const rows = list.map(a => {
      const r = { a: a, state: D.appState(a), allInstalls: all[a.id] };
      COLS.forEach(c => { if (c.m) r[c.k] = D.hasData(c.k, a) ? D.total(c.k, [a], wins[c.k].from, wins[c.k].to) : null; });
      r.rating = (L.rating || {})[a.key] ? L.rating[a.key].value : null;
      r.likes = (L.likes || {})[a.key] != null ? L.likes[a.key] : null;
      const P = prevOf(wins.installs);
      r.d = D.hasData('installs', a) ? delta('installs', r.installs, prevTotal('installs', [a], P)) : null;
      return r;
    });
    D.sortAppRows(rows, S.sort.key, S.sort.dir);
    return { rows: rows, list: list, wins: wins };
  }
  function renderAppsTable() {
    const el = $('#apps-table');
    if (!el) return;
    const d = appsData(), cols = COLS.filter(colOn), RI = d.wins.installs, PI = prevOf(RI);
    const th = c => {
      const sortable = c.sort || c.m || c.x, on = S.sort.key === c.k;
      return '<th' + (c.m || c.x ? ' class="num"' : '') + (on ? ' aria-sort="' + (S.sort.dir > 0 ? 'ascending' : 'descending') + '"' : '') + (c.m ? ' data-tip="' + esc(M[c.k].note + '\n' + spanText(d.wins[c.k]) + '・' + endNote(c.k)) + '"' : c.tip ? ' data-tip="' + esc(c.tip) + '"' : '') + '>' + (sortable ? '<button type="button" class="th-b" data-act="sort" data-v="' + c.k + '">' + c.t + ico('down') + '</button>' : c.t) + '</th>';
    };
    const td = (c, r) => {
      const a = r.a;
      if (c.k === 'state') return '<td>' + pill(r.state) + '</td>';
      if (c.k === 'name') return '<td class="cell-name"><div class="cell-app">' + appIco(a) + '<div><b>' + esc(a.name) + '</b><span class="sub-link">' + esc(a.cat) + '</span></div></div></td>';
      if (c.k === 'plat') return '<td>' + a.platforms.map(p => '<span class="pl' + (p.public ? '' : ' is-off') + '" data-tip="' + esc(p.label + '\n' + (p.status || (p.public ? '已公開' : '尚未公開')) + (p.version ? '\n版本 ' + p.version : '')) + '">' + esc(p.label) + '</span>').join('') + '</td>';
      if (c.k === 'trend') return '<td><div class="cell-app">' + (D.hasData('installs', a) ? V.spark(D.appSeries(a, 'installs', RI.from, RI.step, RI.n), { cmp: S.compare && canCompare('installs', PI) ? D.appSeries(a, 'installs', PI.from, RI.step, RI.n) : null, w: 84 }) + deltaHtml('installs', r.d) : '<span class="muted">—</span>') + '</div></td>';
      if (c.k === 'allInstalls') return '<td class="num">' + (r.allInstalls == null ? '—' : V.fmtInt(r.allInstalls)) + '</td>';
      if (c.k === 'rating') return '<td class="num">' + (r.rating == null ? '—' : r.rating.toFixed(1)) + '</td>';
      if (c.k === 'likes') return '<td class="num">' + (r.likes == null ? '—' : V.fmtInt(r.likes)) + '</td>';
      return '<td class="num">' + fv(c.k, r[c.k]) + '</td>';
    };
    const known = d.rows.filter(r => r.allInstalls != null);
    const foot = c => (c.k === 'name' ? '<td>' + d.rows.length + ' 款的合計</td>' : c.k === 'allInstalls' ? '<td class="num">' + (known.length ? V.fmtInt(known.reduce((s, r) => s + r.allInstalls, 0)) : '—') + '</td>' : c.m ? '<td class="num">' + fv(c.k, D.total(c.k, d.list, d.wins[c.k].from, d.wins[c.k].to)) + '</td>' : '<td></td>');
    el.innerHTML = d.rows.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr>' + cols.map(th).join('') + '</tr></thead><tbody>' + d.rows.map(r => '<tr class="is-click" tabindex="0" data-act="open-app" data-v="' + r.a.id + '">' + cols.map(c => td(c, r)).join('') + '</tr>').join('') + '</tbody><tfoot><tr>' + cols.map(foot).join('') + '</tr></tfoot></table></div>' : '<p class="empty">沒有符合條件的 APP。把搜尋字或篩選放寬一點試試。</p>';
    CH.apps = { csv: () => [cols.filter(c => c.k !== 'trend').map(c => c.t).join(',')].concat(d.rows.map(r => cols.filter(c => c.k !== 'trend').map(c => (c.k === 'state' ? STATE[r.state][0] : c.k === 'name' ? r.a.name : c.k === 'plat' ? r.a.platforms.map(p => p.label).join('/') : r[c.k] == null ? '' : Math.round(r[c.k] * 100) / 100)).join(','))).join('\n') };
  }
  function viewApps(el) {
    const r = RANGES.find(x => x[0] === S.range);
    el.innerHTML = head('APP', '一共 ' + D.APPS.length + ' 款，預設照累計安裝數由多到少排，和側欄一樣。點欄位名稱換排序，點一列看那一款的完整數據。') +
      '<section class="card"><div class="tb"><label class="field"><span class="sr-only">搜尋 APP</span>' + ico('search') + '<input type="search" id="apps-q" data-bind="q" placeholder="搜尋 APP 名稱" autocomplete="off" value="' + esc(S.q) + '"></label>' +
      '<label class="sr-only" for="apps-cat">類別</label><select class="sel" id="apps-cat" data-bind="cat"><option value="all">全部類別</option>' + D.CATS.map(c => '<option' + (S.cat === c ? ' selected' : '') + '>' + esc(c) + '</option>').join('') + '</select>' +
      '<label class="sr-only" for="apps-stage">階段</label><select class="sel" id="apps-stage" data-bind="stage"><option value="all">全部階段</option><option value="live"' + (S.stage === 'live' ? ' selected' : '') + '>已上架</option><option value="dev"' + (S.stage === 'dev' ? ' selected' : '') + '>開發中</option></select>' +
      '<div class="tb-r"><button type="button" class="btn" id="cols-btn" data-act="pop-cols" data-pop aria-haspopup="dialog">' + ico('cols') + '欄位</button>' + seg('density', S.density, [['cozy', '寬鬆'], ['compact', '緊湊']]) + '<button type="button" class="btn-ghost" data-act="copy-csv" data-v="apps">' + ico('copy') + '複製 CSV</button></div></div>' +
      '<p class="sub">' + (S.custom ? esc(win('intro').label) : r[2]) + '・每一欄的期間對齊到它最新的資料，游標移到欄位名稱上可以看・沒有數據的欄位留空，不補零・虛線框的平台還沒公開上架</p><div id="apps-table"></div></section>';
    renderAppsTable();
  }

  // ---- 單一 APP ------------------------------------------------------------------
  function platCardHtml(a) {
    const key = M[S.metric].plat ? S.metric : D.hasData('installs', a) ? 'installs' : 'clicks', def = M[key], R = win(key);
    const parts = D.PLATS.map((p, i) => ({ p: p, i: i, v: sumKnown(D.platSeries(key, [a], p[0], R.from, R.days, 1)) })).filter(x => x.v != null);
    const sum = parts.reduce((s, x) => s + x.v, 0);
    const body = parts.length && sum ? '<div class="segbar" role="img" aria-label="' + esc(parts.map(x => x.p[1] + ' ' + (x.v / sum * 100).toFixed(0) + '%').join('、')) + '">' + parts.map(x => '<i style="width:' + (x.v / sum * 100).toFixed(2) + '%;background:var(--s' + (x.i + 1) + ')"></i>').join('') + '</div><ul class="kv">' + parts.map(x => '<li><i class="sw" style="background:var(--s' + (x.i + 1) + ')"></i><span>' + x.p[1] + '</span><b>' + fv(key, x.v) + '</b><em>' + (x.v / sum * 100).toFixed(1) + '%</em></li>').join('') + '</ul>' : '<p class="empty">這段期間沒有可以拆平台的數字。</p>';
    return '<section class="card c-4">' + cardHead('平台分布', esc(def.name) + '・' + spanText(R)) + body + '</section>';
  }
  // 每款 APP 自己的後台回報的數字：有接上的才有
  function backendHtml(a, split) {
    const e = D.eclaw, workers = D.ops.workers.filter(w => w.app === a.key);
    let cells = '', sub = '', extra = '';
    if (a.key === 'eclawbot') {
      const u = e.users, dv = e.devices;
      sub = '帳號、裝置與今天的用量';
      cells = (u ? dmCell('帳號', num(u.total) + ' 個') + dmCell('已驗證信箱', num(u.verified) + ' 個') + dmCell('付費訂閱', num(u.premium) + ' 個') : '') +
        (dv ? dmCell('裝置', num(dv.total) + ' 台', '不含測試裝置') + dmCell('實體', num(dv.entities) + ' 個') + dmCell('已綁定的實體', num(dv.boundEntities) + ' 個') : '') +
        dmCell('今日訊息', num(D.todayValue('eclawMessages', a.key)) + ' 則', '今天還沒過完') + dmCell('今日活躍裝置', num(D.todayValue('eclawActiveDevices', a.key)) + ' 台', '今天還沒過完') + dmCell('今日新註冊', num(D.todayValue('eclawSignups', a.key)) + ' 個', '今天還沒過完');
      if (window.HubEclaw) cells = dmCell('今日活躍裝置', num(D.todayValue('eclawActiveDevices', a.key)) + ' 台', '今天還沒過完') + dmCell('今日新註冊', num(D.todayValue('eclawSignups', a.key)) + ' 個', '今天還沒過完');
    } else if (a.key === D.WISHLIST) {
      sub = window.HubWishlistText.t('上架與原價／CP 查找；查找和評估分別計件，不相加成商品總數');
      cells = listingCells(true);
    } else if (a.key === 'dreambuddy' && D.RAW.dreamTurns) {
      const R = win('messages'), t = p => D.rawSum(p, a.key, R.from, R.to);
      sub = spanText(R) + ' 的對話與廣告';
      cells = dmCell('對話回合', num(t('dreamTurns')) + ' 次') + dmCell('成功回覆', num(t('dreamCompleted')) + ' 次') + dmCell('回覆失敗', num(t('dreamFailed')) + ' 次') + dmCell('廣告獎勵', num(t('dreamAds')) + ' 次', '看完廣告換到額度的次數') + dmCell('今日對話回合', num(D.todayValue('dreamTurns', a.key)) + ' 次', '今天還沒過完');
    } else if (a.key === 'com.hankhuang.fraudempire' && (D.latest.feedback || {})[a.key]) {
      const f = D.latest.feedback[a.key];
      sub = 'APP 內送出的問題回饋';
      cells = dmCell('累計回饋', num(f.count) + ' 件') + dmCell('近 30 天', num(f.recent) + ' 件') + dmCell('最近一件', f.latestAt ? V.fAgo(Date.now() - f.latestAt) : '—');
    }
    const facts = D.facts(a);
    if (facts.length) {
      if (!sub) sub = '後台自己記錄的目前數字';
      const factCells = facts.map(f => dmCell(f.label, (typeof f.value === 'number' ? V.fmtInt(f.value) : String(f.value)) + (f.unit ? ' ' + f.unit : ''), f.observedAt ? '收集於 ' + V.fStamp(f.observedAt) : '')).join('');
      if (a.key === D.WISHLIST) extra += foldHtml('ws-facts', '後台完整彙總', '帳戶、願望、刊登與訊息的收集快照', '<div class="dm">' + factCells + '</div>');
      else cells += factCells;
    }
    // 拾光AI雲端相簿：每位用戶的辨識、相簿與流量明細（hub-timehut.js 自己畫、自己處理互動）
    if (a.key === 'timehut' && window.HubTimehut) extra += '<div id="th-users"></div>';
    if (a.key === 'stray-map' && window.HubStrayMap) extra += '<div id="sm-insights"></div>';
    if (a.key === 'eclawbot' && window.HubEclaw) extra += '<div id="ec-admin"></div>';
    // Weesh：帳戶智慧數據庫，每個帳戶的願望、刊登、對話與面交（hub-weesh.js 自己畫、自己處理互動）
    if (a.key === D.WISHLIST && window.HubWeesh) extra += foldHtml('ws-users', '帳戶智慧數據庫', '搜尋帳戶、QA 篩選與個別使用歷程', '<div id="ws-users"></div>');
    // Weesh：代問紀錄，買家的問題、我們在原貼文的留言與賣家的回覆（hub-relay.js 自己畫、自己處理互動；Hank 2026-11-30）
    if (a.key === D.WISHLIST && window.HubRelay) extra += foldHtml('ws-relay', '代問紀錄', '買家問題、原貼文留言與賣家回覆的完整對話', '<div id="ws-relay"></div>');
    const svcs = D.serviceFor(a);
    let resources = svcs.length ? serviceTableHtml(svcs, '這款 APP 的後台服務', '每分鐘檢查一次') : '';
    resources += infraSplitHtml(D.infraFor(a), '這款 APP 的後台資源：');
    if (workers.length) resources += workerTableHtml(workers, '這款 APP 的 AI worker', '每分鐘檢查一次');
    extra += a.key === D.WISHLIST ? foldHtml('ws-resources', '服務與資源', '健康狀態、部署、流量與 worker 明細', resources) : resources;
    if (!cells && !extra) return '<section class="card">' + cardHead('後台數據') + '<p class="empty">' + (a.stage === 'dev' ? '這款還沒有接上後台數據。' : '這款 APP 的後台還沒有接進管理中樞，目前只有商店與作品集的數據。可以到「資料來源」看還缺哪些。') + '</p></section>';
    const summary = cells ? '<section class="card">' + cardHead('後台數據', sub) + '<div class="dm"' + (a.key === D.WISHLIST ? ' id="lv-listing" data-compact="true"' : '') + '>' + cells + '</div></section>' : '';
    return split ? { summary, extra } : summary + extra;
  }
  function wishlistAppBody(a, keys, list) {
    const storeKeys = keys.filter(key => M[key].src !== 'ops');
    if (!storeKeys.includes(S.metric)) S.metric = storeKeys[0] || 'installs';
    const charts = window.HubWishlistOps;
    const operations = '<div class="hub-ops" id="ws-operations">' +
      charts.chartHtml('wishlist', '上架與原價／CP 趨勢', '成功上架、原價查找與 CP 評估；可切換每段件數或區間累計。') +
      foldHtml('ws-work', '其他 AI 工作量', '依工作來源查看，避免不同單位混加', charts.chartHtml('work', 'AI 工作量', '一次看一個工作來源，各種工作分開計件。'), ' data-wave-fold="work"') +
      foldHtml('ws-cpu', 'Worker CPU 波形', '近 6 小時的真實負載，可選擇各個 worker', charts.chartHtml('cpu', 'Worker CPU', '一顆核心全忙 = 100%；可用圖例切換來源。', true), ' data-wave-fold="cpu"') + '</div>';
    const l = D.ops.listing;
    const extra = l ? '<div class="dm">' + dmCell('昨日上架', num(l.yesterday && l.yesterday.count) + ' 件') + dmCell('近 24 小時平均', l.perHour24h == null ? '—' : Math.round(l.perHour24h) + ' 件／小時') +
      dmCell('近 7 天平均', l.perHour168h == null ? '—' : Math.round(l.perHour168h) + ' 件／小時') + dmCell('累計上架', num(l.cumulative && l.cumulative.count) + ' 件') + dmCell('已下架', num(l.records && l.records.withdrawn) + ' 筆') + '</div>' : '<p class="empty">上架報表暫時讀不到。</p>';
    // Keep current operations first; the historical/store tools are still available on demand.
    const backend = backendHtml(a, true);
    return backend.summary + operations + foldHtml('ws-listing', '更多上架統計', '昨日、平均速度與歷史累計', extra) + backend.extra +
      foldHtml('ws-store', '商店與作品集趨勢', '安裝、廣告收入、介紹頁瀏覽與平台分布', storeKeys.length ? '<div class="ws-store-filters">' + filtersHtml() + '</div>' + tilesHtml(APP_TILE_ORDER.filter(k => storeKeys.indexOf(k) >= 0).slice(0, 6), list) + '<div class="grid">' + explorerHtml('c-8', storeKeys, true) + platCardHtml(a) + '</div>' : '<p class="empty">' + window.HubWishlistText.t('尚無數據。') + '</p>') +
      foldHtml('ws-retention', '留存', '帳戶在註冊後是否持續回來使用', retentionHtml(a, '')) +
      foldHtml('ws-feedback', '回饋與資料來源', '問題回饋、各項數據定義與更新時間', '<div class="grid">' + feedbackCardHtml(list, 'c-7') + appFreshHtml(a, keys) + '</div>');
  }
  function appFreshHtml(a, keys) {
    const aggregate = a.key === 'stray-map' && window.HubStrayMap ? window.HubStrayMap.sourceRow((D.latest.facts || {})[a.key], D.sources.imports) : '';
    return '<section class="card c-5">' + cardHead('這款 APP 有哪些數據', '每一項資料到哪一天') + '<ol class="feed">' + keys.map(k => '<li><span class="feed-k">' + esc(M[k].group) + '</span><span class="feed-t"><b>' + esc(M[k].name) + '</b>　' + esc(M[k].note) + '</span><time class="muted">' + esc(endNote(k, true)) + '</time></li>').join('') + aggregate + (keys.length || aggregate ? '' : '<li class="empty">這款 APP 目前沒有任何數據來源。</li>') + '</ol></section>';
  }
  function viewApp(el) {
    const a = D.APP[S.app], list = [a], idx = D.APPS.indexOf(a), n = D.APPS.length, keys = D.metricsFor(a);
    const prev = D.APPS[(idx + n - 1) % n], next = D.APPS[(idx + 1) % n], L = a.links;
    if (keys.indexOf(S.metric) < 0) S.metric = keys[0] || 'installs';
    const alerts = D.byUrgency(D.alertsFor(a));
    const alertsHtml = appAlertsHtml(alerts);
    const links = [['guide', '介紹頁'], ['official', '官方網站'], ['itch', 'itch.io'], ['release', '下載頁'], ['project', '專案頁']].filter(x => L[x[0]]).map(x => '<a class="pl" href="' + esc(L[x[0]]) + '" target="_blank" rel="noopener">' + x[1] + ico('ext') + '</a>').join('');
    el.innerHTML = '<nav class="crumb" aria-label="目前位置"><a href="#apps">' + ico('back') + 'APP</a><span>／</span><b>' + esc(a.name) + '</b><span class="crumb-n"><a href="#app-' + prev.id + '" title="上一款（快速鍵 [）">' + ico('back') + esc(prev.short) + '</a><a href="#app-' + next.id + '" title="下一款（快速鍵 ]）">' + esc(next.short) + ico('next') + '</a></span></nav>' +
      '<header class="ah">' + appIco(a, 'lg') + '<div class="ah-t"><h1>' + esc(a.name) + '</h1><p>' + esc(a.cat) + (a.desc ? '・' + esc(a.desc) : '') + '</p><div class="pls">' + a.platforms.map(p => {
        const label = esc(p.label) + (p.status ? '・' + esc(p.status) : '') + (p.version ? '・' + esc(p.version) : '');
        return p.url && p.public ? '<a class="pl" href="' + esc(p.url) + '" target="_blank" rel="noopener">' + label + ico('ext') + '</a>' : '<span class="pl' + (p.public ? '' : ' is-off') + '">' + label + '</span>';
      }).join('') + links + '</div></div>' + pill(D.appState(a)) + '</header>' +
      (a.stage === 'dev' ? '<p class="note">' + ico('info') + '這款還沒有公開上架，商店相關的指標會是空的。</p>' : '') +
      (a.key === 'timehut' ? '<div id="th-app-alerts"' + (alerts.length ? '' : ' hidden') + '>' + alertsHtml + '</div><div id="th-qa"></div>' : alertsHtml) +
      // 浪浪地圖照片審核（Hank 2026-12-13「我可以直接在中樞上面作業」）：hub-stray-map-review.js 自己畫、自己處理互動
      (a.key === 'stray-map' && window.HubStrayMapReview ? '<div id="sm-review"></div>' : '') +
      (a.key === D.WISHLIST ? wishlistAppBody(a, keys, list) :
        (keys.length ? tilesHtml(APP_TILE_ORDER.filter(k => keys.indexOf(k) >= 0).slice(0, 6), list) + '<div class="grid">' + explorerHtml('c-8', keys, true) + platCardHtml(a) + '</div>' : a.key === 'stray-map' && window.HubStrayMap ? '' : '<p class="note">' + ico('info') + '這款 APP 目前沒有任何數據來源。</p>') +
        backendHtml(a) + retentionHtml(a, '') + '<div class="grid">' + feedbackCardHtml(list, 'c-7') + appFreshHtml(a, keys) + '</div>');
    if (keys.length) { mountTiles(el, list); mountExplorer(el, list); }
    const opsHost = $('#ws-operations', el);
    if (opsHost) {
      const operations = window.HubWishlistOps.mount(opsHost, D);
      disposeOperations = () => operations.destroy();
      liveHooks.push(() => operations.refresh());
    }
    const qa = $('#th-qa', el);
    if (qa && window.HubQa) {
      window.HubQa.mount(qa);
      liveHooks.push(watchAppAlerts($('#th-app-alerts', el), qa, a, alerts));
    }
    const th = $('#th-users', el);
    if (th) window.HubTimehut.mount(th, window.HubTimehut.fromFacts((D.latest.facts || {})[a.key]));
    const sm = $('#sm-insights', el);
    if (sm) window.HubStrayMap.mount(sm, window.HubStrayMap.fromFacts((D.latest.facts || {})[a.key], D.sources.imports));
    const smr = $('#sm-review', el);
    if (smr) {
      const review = window.HubStrayMapReview.mount(smr);
      disposeStrayReview = () => review.destroy();
    }
    const ws = $('#ws-users', el);
    if (ws) window.HubWeesh.mount(ws, window.HubWeesh.fromFacts((D.latest.facts || {})[a.key]));
    const rl = $('#ws-relay', el);
    if (rl) window.HubRelay.mount(rl, window.HubRelay.fromFacts((D.latest.facts || {})[a.key]));
    const ec = $('#ec-admin', el);
    if (ec) disposeEclaw = window.HubEclaw.mount(ec, { live: () => S.live });
    liveHooks.push(paintLiveNumbers);
  }

  // ---- 警示 ----------------------------------------------------------------------
  // Hank 2026-11-13「管理中樞側邊欄位有異常icon 但我點入之後 該APP頁面沒有出現任何異常的數據」：APP 頁最上面列出這款 APP 的警示
  function watchAppAlerts(host, qa, app, initial) {
    let signature = JSON.stringify(initial);
    return () => {
      if (filmPlaying()) return;
      const list = D.byUrgency(D.alertsFor(app)), next = JSON.stringify(list);
      if (signature === next) return;
      signature = next;
      const active = document.activeElement;
      const plan = host.contains(active) && active.dataset.bind === 'al-plan' ? active : null;
      window.HubQa.keepAnchor(qa, () => {
        keepFilms(host, () => { host.innerHTML = appAlertsHtml(list); });
        host.hidden = !list.length;
        if (plan) {
          const input = document.getElementById(plan.id);
          if (input?.dataset.v === plan.dataset.v) {
            input.focus({ preventScroll: true });
            input.setSelectionRange(plan.selectionStart, plan.selectionEnd, plan.selectionDirection);
          }
        }
      });
    };
  }
  function appAlertsHtml(list) {
    if (!list.length) return '';
    // 邊框顏色跟側邊欄的點一致：只看還沒確認的
    const open = list.filter(x => !isAcked(x)), acked = list.length - open.length;
    const crit = open.filter(x => x.sev === 'crit').length, warn = open.filter(x => x.sev === 'warn').length, human = open.filter(x => x.triage && x.triage.state === 'human' && !x.triage.working).length;
    const sub = [crit ? crit + ' 件嚴重' : '', warn ? warn + ' 件警告' : '', list.length - crit - warn ? (list.length - crit - warn) + ' 件資訊' : ''].filter(Boolean).join('、') + (human ? '；其中 ' + human + ' 件要你處理' : '') + (acked ? (open.length ? '；另有 ' : '') + acked + ' 件已確認' : '') + '。側邊欄的紅點／黃點是還沒確認的那些';
    return '<section class="card al-app is-' + (crit ? 'crit' : warn ? 'warn' : 'info') + '" id="app-alerts">' + cardHead('這款 APP 的警示', sub) + '<div class="al-list">' + list.map(alertHtml).join('') + '</div></section>';
  }
  // ---- 警示裡的影片（看板 #1333）----
  const FILM_NOTE = /^([\s\S]*?)(?:^|\n)貼文文字：\n([\s\S]+)$/;
  const filmOf = a => (a.videos || []).find(v => v && /^\/api\/aihankapps\/hub\/alert-videos\//.test(String(v.url || ''))) || null;
  const clock = n => Math.floor(n / 60) + ' 分 ' + (n % 60) + ' 秒';
  // 沒按播放前只抓封面。框的下緣多留一條給播放鍵和進度條，不會蓋住底部的字幕和 QR code
  function filmHtml(a, v) {
    const w = +v.width || 9, h = +v.height || 16;
    return '<figure class="al-film' + (h > w ? ' is-tall' : '') + '" style="--fw:' + w + ';--fh:' + h + '"><span class="al-film-box"><video playsinline preload="none" data-film="' + esc(v.url) + '" src="' + esc(v.url) + '"' + (v.poster ? ' poster="' + esc(v.poster) + '"' : '') +
      ' aria-label="影片：' + esc(D.bareTitle(a.title)) + '"></video><button type="button" class="al-film-go" data-act="al-film-play" aria-label="播放影片"><i aria-hidden="true"></i><span>按一下就播' + (v.seconds ? '，片長 ' + (v.seconds < 60 ? v.seconds + ' 秒' : clock(v.seconds)) : '') + '</span></button></span><p class="al-film-err" role="alert"></p></figure>';
  }
  const filmOn = (v, on) => { v.closest('.al-film').classList.toggle('is-on', on); v.controls = on; };   // 播過就收起大播放鍵，換播放器自己的（進度、暫停、音量、全螢幕）
  const PICK = 'hub-alert-pick:';
  const pickOf = ref => { try { return sessionStorage.getItem(PICK + ref) || ''; } catch (_) { return S.picks[ref] || ''; } };
  const setPick = (ref, v) => { S.picks[ref] = v; try { if (v) sessionStorage.setItem(PICK + ref, v); else sessionStorage.removeItem(PICK + ref); } catch (_) { /* 存不了就只留這一頁 */ } };
  // 送出一支就帶他到下一支還沒回的（後面沒有就從頭找），不用自己往上捲
  const nextFilm = ref => {
    const all = $$('[data-film-send]').map(b => b.dataset.v), at = all.indexOf(ref);
    return all.slice(at + 1).concat(all.slice(0, Math.max(at, 0))).find(r => r !== ref) || null;
  };
  const showFilm = ref => { const b = $$('[data-film-send]').find(x => x.dataset.v === ref); if (b && !filmPlaying()) b.closest('.al').scrollIntoView({ block: 'start' }); };
  function filmReply(a, draft) {
    const picked = pickOf(a.ref), opts = (a.triage && a.triage.options) || [];
    return '<div class="al-ack al-film-ack">' + (opts.length ? '<div class="al-opts" role="group" aria-label="選一個">' + opts.map(o =>
      '<button type="button" class="btn al-opt" data-act="al-pick" data-v="' + esc(o.key) + '" data-ref="' + esc(a.ref) + '" aria-pressed="' + (picked === o.key) + '"><b>' + esc(o.key) + '</b><span>' + esc(o.text) + '</span></button>').join('') + '</div>' : '') +
      '<label class="al-plan"><span class="al-plan-l">評論（可以只寫評論不選）</span><textarea id="al-plan-' + esc(String(a.ref).replace(/[^A-Za-z0-9_-]/g, '_')) + '" data-bind="al-plan" data-v="' + esc(a.ref) + '" rows="3" maxlength="990" placeholder="例如：12 秒的字太小" autocomplete="off">' + esc(draft) + '</textarea></label>' +
      '<button type="button" class="btn is-primary" data-act="al-ack" data-film-send="1" data-v="' + esc(a.ref) + '" data-title="' + esc(a.title) + '">送出</button></div>';
  }
  // 重畫時把原本的播放器搬回來：看到幾秒、暫停在哪，都跟重畫前一樣（播放中根本不重畫，見 isReviewingQa）
  const filmPlaying = () => $$('video[data-film]').some(v => (!v.paused && !v.ended) || v === document.fullscreenElement || v === document.pictureInPictureElement || v.webkitDisplayingFullscreen);
  const filmStarted = () => $$('video[data-film]').some(v => v.currentTime > 0 && !v.ended);
  // Safari 搬動播放器後會重讀影片、回到 0 秒：記住原來的秒數，讀好就跳回去；他自己按播放或拖到別處就不再管
  const filmAt = new WeakMap();
  const filmBack = v => { if (filmAt.has(v) && v.paused && v.readyState >= 1 && Math.abs(v.currentTime - filmAt.get(v)) > 0.2) v.currentTime = filmAt.get(v); };
  function keepFilms(root, draw) {
    const had = new Map($$('.al-film.is-on video[data-film]', root).map(v => [v.dataset.film, { v, playing: !v.paused && !v.ended, at: filmAt.has(v) ? filmAt.get(v) : v.currentTime }]));
    draw();
    if (had.size) $$('video[data-film]', root).forEach(fresh => {
      const old = had.get(fresh.dataset.film);
      if (!old) return;
      const v = old.v;
      if (!old.playing) filmAt.set(v, old.at);
      fresh.replaceWith(v);
      filmOn(v, true);
      setTimeout(() => filmBack(v));
      if (old.playing) { v.addEventListener('loadedmetadata', () => { v.currentTime = old.at; }, { once: true }); Promise.resolve(v.play()).catch(() => {}); }
    });
  }
  // 影片事件不會往上冒，用 capture 接。同時只播一支
  document.addEventListener('play', e => { if (e.target.matches && e.target.matches('video[data-film]')) { $$('video[data-film]').forEach(v => { if (v !== e.target) v.pause(); }); filmAt.delete(e.target); filmOn(e.target, true); e.target.closest('.al-film').querySelector('.al-film-err').textContent = ''; } }, true);
  document.addEventListener('loadedmetadata', e => { if (filmAt.has(e.target)) filmBack(e.target); }, true);
  document.addEventListener('seeked', e => { if (filmAt.has(e.target) && e.target.currentTime > 0.2 && Math.abs(e.target.currentTime - filmAt.get(e.target)) > 0.2) filmAt.delete(e.target); }, true);
  document.addEventListener('error', e => { if (e.target.matches && e.target.matches('video[data-film]')) e.target.closest('.al-film').querySelector('.al-film-err').textContent = '影片播不出來。可能網路斷了，重新整理這一頁再試；還是不行就在下面寫「播不出來」。'; }, true);
  function alertHtml(a) {
    const app = D.BYKEY[a.app || (a.apps || [])[0]] || null, acked = isAcked(a);
    // 問題回饋的原文、排程的判斷、要 Hank 做的事（Hank 2026-11-13「讓我看到需要我怎麼幫忙」）
    const doing = D.doing(a), unpicked = D.needsHank(a) && acked, tr = a.triage && doing && !a.triage.working ? Object.assign({}, a.triage, { label: a.ack.plan ? '還在做' : '你按過確認', working: true }) : unpicked ? Object.assign({}, a.triage, { label: '你按過確認，還沒選' }) : a.triage, quote = a.quote && a.quote !== a.detail ? '<blockquote class="al-q">' + esc(a.quote) + '</blockquote>' : '';
    const ask = a.ask ? '<p class="al-ask' + (/^你不用/.test(a.ask) || D.fyi(a) ? ' is-none' : '') + '"><b>' + (D.fyi(a) ? '做了什麼' : /^你不用/.test(a.ask) ? '不用你處理' : doing && a.ack.plan ? '當時問你的' : (tr || {}).working ? '要做的事' : '要你做的事') + '</b>' + esc(a.ask) + '</p>' : '';
    // 警示直接掛圖（12/21 Hank #350）：縮圖，點開看原圖
    const imgs = (a.images || []).filter(i => i && /^\/api\/aihankapps\/hub\/alert-images\//.test(String(i.url || '')));
    const gallery = imgs.length ? '<div class="al-imgs" aria-label="警示附圖 ' + imgs.length + ' 張">' + imgs.map(i => '<a class="al-img" href="' + esc(i.url) + '" target="_blank" rel="noopener noreferrer" title="點開看原圖：' + esc(i.filename || '附圖') + '">' +
      '<img src="' + esc(i.url) + '" alt="' + esc(i.filename || '警示附圖') + '" loading="lazy"><span>' + esc(i.filename || '附圖') + '</span></a>').join('') + '</div>' : '';
    // 警示直接播影片（12/29 Hank，看板 #1333）：影片、貼文文字、選項、評論由上往下，一則一支
    const film = filmOf(a), note = film && tr && !tr.working && tr.state === 'human' ? FILM_NOTE.exec(tr.note || '') : null;
    const filmUi = film ? filmHtml(a, film) + (note ? (note[1].trim() ? '<p class="al-film-about">' + esc(note[1].trim()) + '</p>' : '') + '<div class="al-post"><b>貼文文字</b><p>' + esc(note[2].trim()) + '</p></div>' : '') : '';
    const triage = note ? '' : tr ? '<p class="al-tr al-tr-' + esc(tr.working ? 'auto' : tr.state) + '"><b>' + esc(tr.label) + '</b><span>' + esc(tr.note) + '</span>' + (tr.at ? '<span class="muted">排程更新於 <span data-ago="' + tr.at + '"></span></span>' : '') + '</p>'
      : (a.rule === '新的問題回饋' ? '<p class="al-tr al-tr-new"><b>排程還沒看過</b><span>警示處理排程每 15 分鐘看一次新的警示。</span></p>' : '');
    const mu = a.muted, members = mu ? '<ul class="al-mu">' + mu.members.map(m => '<li><b>' + esc(m.title) + '</b><span>' + esc(m.detail || '') + '</span>' + (m.since ? '<span class="muted">開始於 <span data-ago="' + m.since + '"></span></span>' : '') + '<code>' + esc(m.ref) + '</code></li>').join('') + '</ul>' : '';
    const muteBtn = mu ? '<button type="button" class="btn" data-act="al-unmute" data-v="' + esc(mu.type) + '" title="這一類警示恢復個別提醒">取消略過</button>'
      : D.mutable(a) ? '<button type="button" class="btn-ghost" data-act="al-mute" data-v="' + esc(D.muteKey(a)) + '" data-label="' + esc(String(a.title).replace(/^(?:需要你處理|Mac 處理中)：/, '').replace(/[（(]已回報 \d+ 次[）)]$/, '')) + '" data-ref="' + esc(a.ref) + '" title="以後這一類警示合併成一則資訊，不再個別提醒">以後略過類似警告</button>' : '';
    // 確認與對策：還沒確認時是一個輸入框加按鈕（有寫字，按鈕就變成「確認，送出對策」）；確認後顯示對策與排程有沒有讀到
    const draft = S.plans[a.ref] || '', answered = acked && a.ack.plan && tr && tr.at && a.ack.planAt && tr.at >= a.ack.planAt;
    const plan = acked && a.ack.plan ? '<p class="al-pv"><b>' + (doing ? '你回' : '你的對策') + '</b><span>' + esc(a.ack.plan) + (/^Hank 選 /.test(a.ack.choice || '') ? '（' + esc(a.ack.choice.replace(/^Hank 選 /, '')) + '）' : '') + '</span><span class="muted">' + (doing ? '還在做' : answered ? '排程已讀取，回覆在上面' : '排程還沒讀到；警示處理排程每 15 分鐘看一次') + '</span></p>' : '';
    // 裁決框要有自己的 id：草稿照 id 存，沒有 id 就照提示文字存，同一張卡的兩則裁決會互相填錯字。
    const decisionUi = a.decision ? '<span class="al-ack"><label class="al-plan"><span class="sr-only">Hank 裁決回答</span><input type="text" id="al-decision-' + esc(a.decision.id) + '" data-bind="al-decision" data-v="' + esc(a.decision.id) + '" maxlength="2000" placeholder="直接留言裁決，回答會鏈結回看板 #' + esc(a.decision.taskId) + '" autocomplete="off" enterkeyhint="send" value="' + esc(S.plans[a.ref] || '') + '"></label>' +
      '<button type="button" class="btn is-primary" data-act="al-decision-reply" data-v="' + esc(a.decision.id) + '" data-ref="' + esc(a.ref) + '">送出裁決</button>' +
      '<a class="btn" href="#tasks-' + esc(a.decision.taskId) + '">看板 #' + esc(a.decision.taskId) + '</a></span>' : null;
    const undo = !decisionUi && acked && !unpicked ? '<button type="button" class="btn-ghost al-id-b al-undo" data-act="al-unack" data-v="' + esc(a.ref) + '">取消確認</button>' : '';
    const ackUi = decisionUi || (undo ? ''
      : film ? filmReply(a, draft) : '<span class="al-ack"><label class="al-plan"><span class="sr-only">對策（選填）</span><input type="text" id="al-plan-' + esc(String(a.ref).replace(/[^A-Za-z0-9_-]/g, '_')) + '" data-bind="al-plan" data-v="' + esc(a.ref) + '" maxlength="1000" placeholder="' + (D.fyi(a) ? '有話要說再寫，不用回' : '對策（選填）：要怎麼處理，排程會讀到') + '" autocomplete="off" enterkeyhint="send" value="' + esc(draft) + '"></label>' +
        '<button type="button" class="btn is-primary" data-act="al-ack" data-v="' + esc(a.ref) + '" data-title="' + esc(a.title) + '">' + ACK_LABEL(draft) + '</button></span>');
    return '<article class="al al-' + (acked ? 'acked' : 'firing') + (film ? ' has-film' : '') + '"><div class="al-m">' + pill(a.sev, SEV[a.sev]) + '<div class="al-t"><h3>' + esc(doing && !(a.triage || {}).working ? (a.ack.plan ? '還在做：' : '') + D.bareTitle(a.title) : a.title) + '</h3>' + (a.ask && a.detail === a.ask ? '' : '<p>' + esc(a.detail) + '</p>') + (film ? filmUi + ask : ask) + gallery + quote + triage + plan + members + '</div></div>' +
      '<div class="al-w"><span class="al-s as-' + (acked ? 'acked' : 'firing') + '">' + (unpicked ? '還沒選' : acked ? '已確認' : D.fyi(a) ? '不用回' : '觸發中') + '</span><span class="muted">規則：' + esc(a.rule) + '</span>' + (a.since ? '<span class="muted">開始於 <span data-ago="' + a.since + '"></span></span>' : '') +
      (acked && a.ack.at ? '<span class="muted">確認於 <span data-ago="' + a.ack.at + '"></span></span>' : '') + '</div>' +
      '<div class="al-id"><span class="al-id-l">通知 ID</span><code class="al-id-v">' + esc(a.ref) + '</code><button type="button" class="btn-ghost al-id-b" data-act="al-copy" data-v="' + esc(a.ref) + '" aria-label="複製通知 ID ' + esc(a.ref) + '" title="複製通知 ID，貼給 AI 就能查這則通知">' + ico('copy') + '複製</button>' + undo + '</div><div class="al-a">' +
      ackUi +
      (a.go ? '<a class="btn" href="#' + a.go + '">' + (a.go === 'live' ? '看即時監控' : a.go === 'agents' ? '看 Agent 動態' : /^tasks-/.test(a.go) ? '看任務卡' : '看資料來源') + '</a>' : '') + (app && !(S.view === 'app' && S.app === app.id) ? '<a class="btn" href="#app-' + app.id + '">開啟 ' + esc(app.short) + '</a>' : '') + muteBtn + '</div></article>';
  }
  function viewAlerts(el) {
    const all = D.byUrgency(D.ALERTS), cnt = { all: all.length, firing: all.filter(a => !isAcked(a)).length };
    cnt.acked = cnt.all - cnt.firing;
    const list = all.filter(a => S.alertFilter === 'all' || (S.alertFilter === 'acked') === isAcked(a));
    // 12/29 Hank 對兩則「交 Mac」的警示回了「Mac 去處理」：要他回的跟 Mac 在做的混在一起。分兩區，他只要看第一區
    // 按過「確認」不是結案：還開著的都要列，不然全部確認過就變成「Mac 在處理 0」（12/29）
    const { yours, fyi, rest, muted } = D.alertZones(all), crit = rest.filter(a => a.sev === 'crit' && !isAcked(a)).length, answered = S.alertFilter === 'acked' ? [] : D.ANSWERED || [];
    const cards = L => '<div class="al-list">' + L.map(alertHtml).join('') + '</div>';
    const zones = S.alertFilter === 'acked' ? '<section class="card">' + (list.length ? cards(list) : '<p class="empty">這個分類目前沒有警示。</p>') + '</section>' :
      '<section class="card al-yours' + (yours.length ? ' has' : '') + '" id="al-yours"><header class="al-zh"><h2>要你回的</h2><b class="al-zn">' + yours.length + '</b></header>' + (yours.length ? cards(yours) : '<p class="empty">現在沒有要你回的。</p>') + '</section>' +
      (fyi.length ? foldHtml('al-fyi', '讓你知道，不用回　' + fyi.length, '已經補好的，滿 24 小時自動收起', cards(fyi)) : '') +
      foldHtml('al-mac', 'Mac 在處理，你不用管　' + rest.length, crit ? '其中 ' + crit + ' 件嚴重' : '', rest.length ? cards(rest) : '<p class="empty">目前沒有。</p>') +
      (answered.length ? foldHtml('al-done', '你回過、已經處理完的　' + answered.length, '近 24 小時', '<ol class="al-dn">' + answered.map(x => '<li><b>' + esc(x.title) + '</b><span>你回：' + esc(x.plan) + (/^Hank 選 /.test(x.choice || '') ? '（' + esc(x.choice.replace(/^Hank 選 /, '')) + '）' : '') + '</span><span class="al-dt">這件 ' + V.fTime(x.doneAt) + ' 已處理完</span><span>' + esc(x.note) + '</span></li>').join('') + '</ol>') : '') +
      (muted.length ? foldHtml('al-muted', '已略過的提醒　' + muted.length, '', cards(muted)) : '');
    el.innerHTML = head('警示', '由目前的數字算出來：條件成立就出現，解除就消失。按「確認」代表你看過了：側邊欄的點會消失，排程也讀得到；旁邊可以寫對策，排程會照著處理。', seg('al-filter', S.alertFilter, [['all', '全部 ' + cnt.all], ['firing', '觸發中 ' + cnt.firing], ['acked', '已確認 ' + cnt.acked]])) +
      zones +
      '<section class="card">' + cardHead('檢查的規則', '這一版的規則是固定的，還不能在這裡調整') + '<div class="tbl-wrap"><table class="tbl is-wrap"><thead><tr><th>規則</th><th>範圍</th><th>條件</th><th>等級</th></tr></thead><tbody>' +
      D.RULES.map(r => '<tr><td><b>' + esc(r[0]) + '</b></td><td>' + esc(r[1]) + '</td><td>' + esc(r[2]) + '</td><td>' + pill(r[3], SEV[r[3]]) + '</td></tr>').join('') + '</tbody></table></div></section>';
  }

  // ---- 資料來源 ------------------------------------------------------------------
  function viewSources(el) {
    const READY = { ok: ['ok', '已接上'], warn: ['warn', '沒更新'], crit: ['crit', '讀不到'], none: ['none', '還沒接'] }, st = D.sources.store || {};
    el.innerHTML = head('資料來源', '畫面上每一個數字的來處。標「還沒接」的是這一版沒有的數據，畫面上不會出現猜測或補上的數字。') +
      '<section class="card"><div class="tbl-wrap"><table class="tbl is-wrap"><thead><tr><th>來源</th><th>提供的數據</th><th>涵蓋的 APP</th><th>更新頻率</th><th>最後更新</th><th>狀態</th><th>說明</th></tr></thead><tbody>' +
      D.sourceRows().map(s => '<tr><td><b>' + esc(s.name) + '</b></td><td>' + esc(s.gives) + '</td><td>' + esc(s.cover) + '</td><td>' + esc(s.freq) + '</td><td class="muted">' + (s.last ? '<span data-ago="' + s.last + '"></span>' : '—') + '</td><td>' + pill(READY[s.state][0], READY[s.state][1]) + '</td><td class="muted">' + esc(s.note) + '</td></tr>').join('') + '</tbody></table></div>' +
      '<p class="hint">' + ico('info') + '<span>商店報表和公開的「APP 趨勢」頁是同一份；營運數據和公開的「營運數據」頁是同一份。其餘的數字只有登入的管理者讀得到。' + (st.ok && st.unallocatedRevenue ? '另有 NT$' + esc(V.fmt('fix2', st.unallocatedRevenue)) + ' 的舊廣告收入對不到任何一款 APP，沒有算進各 APP 的數字。' : '') + '</span></p></section>';
  }

  // ---- 繪製 ----------------------------------------------------------------------
  // Agent 動態（共用渲染器 shared/agents-constellation.js）：資料跟著 /data 一起來，這一頁不另外讀取
  function viewAgents(el) {
    if (window.HubAgents) {
      // 看板 #1205：頂部目錄，不用一路滑到底
      const at = sel => () => el.querySelector(sel), jump = window.HubSocial ? window.HubSocial.jumpBar('Agent 動態目錄', [
        { icon: 'star', name: '星圖', find: at('.ag') }, { icon: 'sum', name: '總覽', find: at('.ag-detail') }, { icon: 'flow', name: '任務流', find: at('.ag-tflow') },
        { icon: 'relay', name: '接力', find: at('.ags-relay:not([hidden])') }, { icon: 'cal', name: '排程', find: at('.ags-host') }]) : null;
      const disposeStars = window.HubAgents.mount(el);
      // #1284 F Agent 動態影片額度 (與輪替表同讀 videoQuota)
      const vqEl = document.createElement('section'); vqEl.className = 'card';
      const vv = D.videoViews || {}, vq = vv.videoQuota || D.videoQuota || null;
      const stale = !vq || !vq.generatedAt || (Date.now() - Date.parse(vq.generatedAt) > 24 * 3600000);
      vqEl.innerHTML = '<h3>影片額度</h3>' + (stale ? '<p class="muted">資料沒更新（未收到 videoQuota 或超過 24 小時）。muse-1 不生片。</p>'
        : '<p class="muted">muse-1 不生片。</p><div class="tbl-wrap"><table class="tbl"><thead><tr><th>muse</th><th>近7天</th><th>剩餘</th><th>可再生成</th><th>最早恢復</th><th>今天</th><th>更新</th></tr></thead><tbody>' +
          (vq.muses || []).map(m => '<tr><td>' + esc(m.muse) + '</td><td>' + V.fmtInt(m.count7d || 0) + ' 支' + (m.seconds7d == null ? '・秒數未知' : '共 ' + V.fmtInt(m.seconds7d) + ' 秒') + (m.unmeasured7d > 0 ? '・還有 ' + V.fmtInt(m.unmeasured7d) + ' 支沒量' : '') + '</td><td>' +
            (m.remainingSeconds == null || m.remainingSource === 'unknown' ? '未知' : (m.remainingSource === 'official' ? '剩餘 ' : '推估 ') + V.fmtInt(m.remainingSeconds) + ' 秒') + '</td><td>' +
            (m.remainingClips == null ? '未知' : V.fmtInt(m.remainingClips) + ' 支') + '</td><td>' + (m.recoverAt ? esc(new Date(Date.parse(m.recoverAt) + 8 * 3600000).toISOString().slice(5, 16).replace('T', ' ')) : '未知') + '</td><td>' +
            esc(m.today && m.today.result === 'exempt' ? '免叫' : m.today && m.today.result === 'rejected' && m.today.reason === 'service_error' ? '服務出錯' : m.today && m.today.result === 'delivered' ? '交 ' + (m.today.delivered || 0) + ' 支' : m.today && m.today.result === 'rejected' ? '被拒（' + (m.today.reason === 'budget_exhausted' ? '額度用完' : m.today.reason === 'scheduled_unavailable' ? '排程不能生片' : '其他') + '）' : m.today && m.today.result === 'called' ? '已叫生' : m.today && m.today.result === 'not_called' ? '未叫生' : '未知') + '</td><td>' +
            esc(m.updatedAt ? new Date(Date.parse(m.updatedAt) + 8 * 3600000).toISOString().slice(5, 16).replace('T', ' ') : '未知') + '</td></tr>').join('') + '</tbody></table></div>');
      el.appendChild(vqEl);
      if (jump) el.prepend(jump.node);
      // 看板 #1151：每隻 muse 自己的社群排程，接在星圖下面（只有登入後的中樞有，共用的星圖不碰）
      const disposeSchedules = window.HubSchedules ? window.HubSchedules.mount(el, (key, n) => { if (jump) jump.count(key === 'relay' ? 3 : 4, n); }) : () => {};
      disposeAgents = () => { disposeStars(); disposeSchedules(); if (jump) jump.dispose(); };
      // 看板卡 1359 Mac 15 點：#agents-flow／#agents-relay／#agents-sched 深連結，停在對應那一段。
      if (jump) { if (S.agentsJump) { window.HubSocial.goTo = S.agentsJump; S.agentsJump = null; } jump.arrive({ relay: 3, sched: 4, flow: 2 }); }
    }
    else el.innerHTML = '<section class="card"><p class="muted">Agent 動態的畫面沒有載入，請重新整理。</p></section>';
  }
  function viewTasks(el) {
    if (window.HubTasks) disposeTasks = window.HubTasks.mount(el, location.hash === '#tasks-' + S.task ? S.task : null); // 關掉後網址已回 #tasks：重畫不再打開
    else el.innerHTML = '<section class="card"><p class="muted">目前無法顯示任務看板。</p></section>';
  }

  // 看板卡 1420：我的裝置（記住裝置清單／登出單台／登出全部）。
  // 接 B 段 API：GET/POST /api/aihankapps/hub/app/devices、
  // DELETE /api/aihankapps/hub/app/devices/<id>、POST .../app/devices/revoke-all。
  // 寫在既有 hub-app.js 裡，index.html 不新增 script（private page files 守門）；
  // 清單只顯示標籤與時間，伺服器不回憑證或雜湊，這裡也不碰 cookie。
  let devicesSeq = 0;
  function deviceRowHtml(d) {
    return '<div class="zrow" style="cursor:default"><span class="z-ic">' + ico('lock') + '</span>' +
      '<span class="z-t"><b>' + esc(d.label || '裝置') + (d.current ? '（這台）' : '') + '</b>' +
      '<small>最後使用 <span data-ago="' + esc(d.lastSeenAt) + '"></span>・記住於 ' + esc(V.fTime(d.createdAt)) +
      '・到期 ' + esc(V.fTime(d.expiresAt)) + '</small></span>' +
      '<button type="button" class="btn-ghost" data-act="device-revoke" data-v="' + esc(d.id) +
      '" data-label="' + esc(d.label || '裝置') + '">登出這台</button></div>';
  }
  async function loadDevices(el, seq) {
    const box = el.querySelector('#devices-box');
    if (!box) return;
    try {
      const r = await fetch('/api/aihankapps/hub/app/devices', { credentials: 'same-origin' });
      const body = await r.json().catch(() => null);
      if (seq !== devicesSeq || S.view !== 'devices' || !document.contains(box)) return;
      if (!r.ok || !body || !Array.isArray(body.devices)) {
        box.innerHTML = '<p class="empty">裝置清單讀不到（' + r.status + '），請重新整理再試；讀不到不代表沒有裝置。</p>';
        return;
      }
      const list = body.devices;
      const hasCurrent = list.some(d => d.current);
      box.innerHTML =
        (list.length ? '<div class="panel">' + list.map(deviceRowHtml).join('') + '</div>'
          : '<p class="empty">還沒有記住的裝置。按下面「記住這台裝置」後，下次打開不用重新登入。</p>') +
        '<p style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">' +
        (hasCurrent ? '' : '<button type="button" class="btn is-primary" data-act="device-remember">記住這台裝置</button>') +
        (list.length ? '<button type="button" class="btn-ghost" data-act="device-revoke-all">登出全部裝置</button>' : '') +
        '</p><p class="muted">登出後那台裝置下次打開要重新登入；換通行碼也會讓全部裝置失效。</p>';
      tickAgo();
    } catch (_) {
      if (seq === devicesSeq && document.contains(box)) box.innerHTML = '<p class="empty">裝置清單讀不到，請確認網路後重新整理；讀不到不代表沒有裝置。</p>';
    }
  }
  // 看板卡 1497：這台裝置的通知。開頁只讀狀態，絕不自動詢問權限；
  // 只有人按下「開啟通知」才呼叫 requestPermission（iPhone 規定）。
  function notificationStateFor(env) {
    if (env.isIos && !env.standalone) return 'ios-not-installed';
    if (!env.supported) return 'unsupported';
    if (env.permission === 'granted') return env.subscribed ? 'granted' : 'granted-unsubscribed';
    if (env.permission === 'denied') return 'denied';
    return 'default';
  }
  function notificationCardHtml(state, message) {
    const install = '<p class="muted" style="margin-top:12px">怎麼裝到手機：iPhone 用 Safari 分享 → 加入主畫面；Android 用 Chrome 選單 → 安裝應用程式。</p>';
    let body = '';
    if (state === 'default') {
      body = '<p>還沒開啟。開啟後，有待裁決事項時這台裝置會收到通知，圖示也會顯示件數。</p>' +
        '<p><button type="button" class="btn is-primary" style="min-height:44px" data-act="notify-enable">開啟通知</button></p>';
    } else if (state === 'granted') {
      body = '<p><span class="st st-ok">已開啟</span> 這台裝置會收到待裁決通知。</p>' +
        '<p><button type="button" class="btn" style="min-height:44px" data-act="notify-test">試送一則</button></p>';
    } else if (state === 'granted-unsubscribed') {
      body = '<p>通知權限已允許，但這台裝置還沒完成訂閱，所以還收不到通知。</p>' +
        '<p><button type="button" class="btn is-primary" style="min-height:44px" data-act="notify-enable">開啟通知</button></p>';
    } else if (state === 'denied') {
      body = '<p>通知已被拒絕，瀏覽器不會再跳出詢問，要到手機設定打開：</p>' +
        '<p>iPhone：設定 → 通知 → 中樞 → 允許通知。</p>' +
        '<p>Android：設定 → 應用程式 → 中樞（或 Chrome）→ 通知 → 允許。</p>' +
        '<p class="muted">打開後回到這一頁，狀態會更新。</p>';
    } else if (state === 'ios-not-installed') {
      body = '<p>先加到主畫面，再從主畫面的圖示打開，才能開啟通知。</p>' +
        '<p class="muted">在 Safari 按分享 → 加入主畫面，然後點主畫面上的「中樞」圖示。</p>';
    } else {
      body = '<p>這個瀏覽器不支援推播通知。請改用手機的 Safari（iPhone，先加到主畫面）或 Chrome（Android）打開中樞。</p>';
    }
    return '<div class="card-h"><div class="card-t"><h2>這台裝置的通知</h2></div></div>' + body +
      (message ? '<p role="status" id="notify-msg">' + esc(message) + '</p>' : '<p role="status" id="notify-msg"></p>') + install;
  }
  function notificationEnv(subscribed) {
    const ua = navigator.userAgent || '';
    const isIos = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone = !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
    const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    return { isIos, standalone, supported, permission: supported ? window.Notification.permission : 'unsupported', subscribed: !!subscribed };
  }
  async function refreshNotificationCard(el, message) {
    const box = el.querySelector('#notify-box');
    if (!box) return;
    let subscribed = false;
    try {
      if ('serviceWorker' in navigator && 'PushManager' in window) {
        const reg = await navigator.serviceWorker.ready;
        subscribed = !!(await reg.pushManager.getSubscription());
      }
    } catch (_) { subscribed = false; }
    if (!document.contains(box) || S.view !== 'devices') return;
    box.innerHTML = notificationCardHtml(notificationStateFor(notificationEnv(subscribed)), message || '');
  }
  async function enableNotifications(el) {
    const msg = text => { const n = el.querySelector('#notify-msg'); if (n) n.textContent = text; };
    try {
      if (!('Notification' in window)) { msg('這個瀏覽器不支援通知，無法開啟。'); return; }
      const permission = await window.Notification.requestPermission();
      if (permission === 'denied') { await refreshNotificationCard(el, '通知已被拒絕，請照上面的步驟到手機設定打開。'); return; }
      if (permission !== 'granted') { msg('還沒允許通知；準備好時再按「開啟通知」。'); return; }
      await registerWebPush();
      await refreshNotificationCard(el, '通知已開啟，可以按「試送一則」確認這台裝置收得到。');
      syncBadge();
    } catch (e) {
      await refreshNotificationCard(el, '開啟通知沒有成功：' + ((e && e.message) || '訂閱失敗') + '。請確認網路與通知權限後，再按「開啟通知」。');
    }
  }
  async function testNotification(el) {
    const msg = text => { const n = el.querySelector('#notify-msg'); if (n) n.textContent = text; };
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (!sub) { await refreshNotificationCard(el, '這台裝置還沒完成訂閱，請先按「開啟通知」。'); return; }
      const r = await fetch('/api/aihankapps/hub/app/push-test', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint }) });
      const body = await r.json().catch(() => null);
      if (!r.ok || !body || !body.success) {
        throw new Error((body && body.error) || ('伺服器回應 ' + r.status));
      }
      msg('已試送一則到這台裝置，請看手機通知。');
    } catch (e) {
      msg('試送沒有成功：' + ((e && e.message) || '推播送出失敗') + '。');
    }
  }
  function viewDevices(el) {
    const seq = ++devicesSeq;
    el.innerHTML = head('我的裝置', '記住的裝置不用每次重新登入（每次打開自動延長，單次上限約 400 天）。可以在這裡登出單台或全部。') +
      '<section class="card" id="devices-box" aria-busy="true"><p class="muted">正在讀取裝置清單…</p></section>' +
      '<section class="card" id="notify-box" style="margin-top:12px">' +
      notificationCardHtml(notificationStateFor(notificationEnv(false))) + '</section>';
    loadDevices(el, seq);
    refreshNotificationCard(el);
  }
  async function deviceAction(el, run, okMsg) {
    el.disabled = true;
    try {
      const r = await run();
      if (!r.ok) throw new Error(String(r.status));
      const body = await r.clone().json().catch(() => null);
      if (body && body.badgeClear) clearBadgeLocal(); else syncBadge();
      toast(okMsg);
      if (S.view === 'devices') render();
    } catch (_) { el.disabled = false; toast('沒有成功，請再試一次'); }
  }

  // 看板卡 1420 Dot 必修 3 + 三項2：角標同一登入後計數同步（PWA/原生共用），
  // 以當前已驗證登入世代（generation，/app/me 核實後建立）為準：舊世代更新
  // （登出後在途、換帳號前、撤銷後延遲）一律不套用；同世代依 generatedAt
  // 防晚到覆蓋；401/403（登出/撤銷/失權）清角標與世代，讀不到保留最後確認值。
  // Dot event47352-2：網頁角標單一權威——頁面不直寫角標，只 postMessage 給
  // service worker（worker 為唯一顯示權威，內同一世代判斷、私人狀態存
  // IndexedDB）；Android 原生 bridge 保留（只收件數/世代，不收憑證）。
  // Dot 剩兩項2：世代建立/清除同一權威狀態（worker 序列化佇列+伺服器核實
  // 為權威，本頁 retired 擋同分頁舊回覆、清除帶世代供 worker/原生核實，
  // 舊分頁清除/建立不動新登入世代）。
  const badgeSync = { count: null, generatedAt: null, identity: null, generation: null, seq: 0, retired: [] };
  function retireBadgeLocal(identity, generation) {
    if (!identity || !generation) return;
    badgeSync.retired = badgeSync.retired.filter(r => !(r.identity === identity && r.generation === generation));
    badgeSync.retired.push({ identity, generation });
    if (badgeSync.retired.length > 8) badgeSync.retired = badgeSync.retired.slice(-8);
  }
  // 頁面→worker 訊息一律排隊依序投遞（建立/套用/清除不交錯、不被後訊息超車）。
  // 無 controller（首載/更新中）時經 serviceWorker.ready 取得 registration，
  // 投遞給 active/waiting/installing；暫時無可用 worker 就留在佇列，
  // controllerchange 或下次投遞時再送——不回退頁面直寫角標（雙寫會與
  // worker 權威狀態打架，舊分頁延遲直寫能蓋掉新世代顯示）。
  const badgeWorkerQueue = [];
  let badgeWorkerDraining = false;
  async function drainBadgeWorkerQueue() {
    if (badgeWorkerDraining) return;
    badgeWorkerDraining = true;
    try {
      while (badgeWorkerQueue.length) {
        const sw = navigator.serviceWorker;
        if (!sw) break; // 無 worker 環境（原生外殼走 bridge）：訊息留佇列，不直寫
        let target = sw.controller || null;
        if (!target && sw.ready) {
          try {
            const registration = await sw.ready;
            target = registration && (registration.active || registration.waiting || registration.installing);
          } catch (_) { target = null; }
          if (sw.controller) target = sw.controller; // 等待期間已接管，改投新 controller
        }
        if (!target) break; // 尚無可用 worker：排隊等 controllerchange/下次投遞
        try { target.postMessage(badgeWorkerQueue[0]); } catch (_) { break; }
        badgeWorkerQueue.shift();
      }
    } catch (_) { /* 投遞失敗留佇列，下次再試；不直寫角標 */ }
    badgeWorkerDraining = false;
  }
  function postBadgeWorker(msg) {
    badgeWorkerQueue.push(msg);
    drainBadgeWorkerQueue();
  }
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.addEventListener) {
      navigator.serviceWorker.addEventListener('controllerchange', drainBadgeWorkerQueue);
    }
  } catch (_) {}
  // 建立已驗證登入世代：世代/身分變更重置基準並清舊顯示，等新世代計數同步。
  function establishBadgeLocal(identity, generation) {
    if (!identity || !generation) return false;
    if (badgeSync.identity === identity && badgeSync.generation === generation) return true;
    retireBadgeLocal(badgeSync.identity, badgeSync.generation);
    badgeSync.retired = badgeSync.retired.filter(r => !(r.identity === identity && r.generation === generation));
    badgeSync.count = null; badgeSync.generatedAt = null;
    badgeSync.identity = identity; badgeSync.generation = generation;
    badgeSync.seq++; // 作廢舊世代在途 syncBadge 回應
    // 清舊顯示由 worker 建立新世代時做（單一權威），頁面不直寫。
    postBadgeWorker({ type: 'hub-badge-establish', identity, generation });
    try {
      if (window.HubNativeBadge && window.HubNativeBadge.establish) {
        window.HubNativeBadge.establish(identity, generation);
      }
    } catch (_) {}
    return true;
  }
  function applyBadgeLocal(count, generatedAt, identity, generation) {
    if (!badgeSync.generation || generation !== badgeSync.generation || identity !== badgeSync.identity) return false;
    if (!Number.isFinite(count) || count < 0) return false;
    if (badgeSync.generatedAt !== null && generatedAt != null && generatedAt < badgeSync.generatedAt) return false;
    badgeSync.count = count;
    if (generatedAt != null) badgeSync.generatedAt = generatedAt;
    // 顯示只由 worker 套用（單一權威），頁面不直寫。
    postBadgeWorker({ type: 'hub-badge-establish', identity, generation });
    postBadgeWorker({ type: 'hub-badge-apply', count, generatedAt, identity, generation });
    try {
      if (window.HubNativeBadge && window.HubNativeBadge.establish) {
        window.HubNativeBadge.establish(identity, generation);
      }
      if (window.HubNativeBadge && window.HubNativeBadge.apply) {
        window.HubNativeBadge.apply(count, generatedAt == null ? 0 : generatedAt, identity || '', generation || '');
      }
    } catch (_) {}
    return true;
  }
  function clearBadgeLocal() {
    badgeSync.seq++; // 作廢登出前在途的 syncBadge，晚到回應不得重新套用
    const identity = badgeSync.identity, generation = badgeSync.generation;
    retireBadgeLocal(identity, generation);
    badgeSync.count = 0; badgeSync.generatedAt = null; badgeSync.identity = null; badgeSync.generation = null;
    // 清除帶世代：worker/原生只清該世代，新登入世代已建立時舊清除不套用；
    // 顯示清除由 worker 做（單一權威），頁面不直寫。
    postBadgeWorker({ type: 'hub-badge-clear', identity, generation });
    try {
      if (window.HubNativeBadge && window.HubNativeBadge.clear) {
        window.HubNativeBadge.clear(identity || '', generation || '');
      }
    } catch (_) {}
  }
  async function syncBadge() {
    const seq = ++badgeSync.seq;
    try {
      const r = await fetch('/api/aihankapps/hub/app/badge-count', { credentials: 'same-origin', cache: 'no-store' });
      if (seq !== badgeSync.seq) return; // 已登出/換世代：在途舊回應不套用
      if (r.status === 401 || r.status === 403) { clearBadgeLocal(); return; } // 失權/登出清除
      if (!r.ok) return; // 讀不到保留最後確認值
      const body = await r.json().catch(() => null);
      if (seq !== badgeSync.seq) return;
      if (!body || !Number.isFinite(body.count)) return; // 未知保留
      if (body.generation !== badgeSync.generation || body.identity !== badgeSync.identity) {
        // 世代變更（重新登入/記住裝置/換帳號）：這份回應是伺服器當下核實的
        // 登入世代，且 seq 未被登出/新世代建立作廢，才建立新世代後套用。
        if (!establishBadgeLocal(body.identity, body.generation)) { clearBadgeLocal(); return; }
        badgeSync.seq = seq;
      }
      applyBadgeLocal(body.count, body.generatedAt, body.identity, body.generation);
    } catch (_) { /* 斷線保留最後確認值，不跳 0 */ }
  }
  // PWA 推播註冊：通知權限已給才訂閱（不主動跳權限框），沿用既有 VAPID 公開金鑰端點，
  // 訂閱綁目前登入身分+裝置送 /app/push-registrations；登出/撤銷時伺服器同步刪註冊。
  async function registerWebPush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      throw new Error('這個瀏覽器不支援推播通知');
    }
    if (window.Notification.permission !== 'granted') throw new Error('通知權限還沒允許');
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const kr = await fetch('/api/push/vapid-public-key', { credentials: 'same-origin' });
      const kb = await kr.json().catch(() => null);
      const key = kb && (kb.publicKey || kb.key || kb.vapidPublicKey);
      if (!kr.ok || !key) throw new Error('讀不到推播設定（' + kr.status + '）');
      const raw = window.atob(String(key).replace(/-/g, '+').replace(/_/g, '/'));
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
    }
    const json = sub.toJSON();
    const r = await fetch('/api/aihankapps/hub/app/push-registrations', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: 'web', endpoint: json.endpoint, keys: json.keys }) });
    const body = await r.json().catch(() => null);
    if (!r.ok || !body || !body.success) throw new Error('訂閱登記失敗：' + ((body && body.error) || r.status));
    return sub;
  }
  async function hubLogout() {
    clearBadgeLocal(); // 先清世代：登出後在途角標更新一律不套用
    // 撤銷寫入失敗伺服器回 503：不假裝登出成功，留在頁面提示重試。
    try {
      const r = await fetch('/api/aihankapps/hub/app/logout', { method: 'POST', credentials: 'same-origin' });
      if (!r.ok) { toast('登出撤銷沒有成功，請再試一次'); return; }
    } catch (_) { toast('登出撤銷沒有成功，請再試一次'); return; }
    try {
      const r = await fetch('/api/aihankapps/hub/passcode/logout', { method: 'POST', credentials: 'same-origin' });
      if (!r.ok) { toast('登出沒有成功，請再試一次'); return; }
    } catch (_) { toast('登出沒有成功，請再試一次'); return; }
    location.href = '/AiHankApps/hub/login';
  }

  const VIEW = { overview: viewOverview, work: viewZone('work'), monitor: viewZone('monitor'), 'apps-zone': viewZone('apps-zone'), more: viewZone('more'), live: viewLive, agents: viewAgents, tasks: viewTasks, kpi: viewKpi, apps: viewApps, app: viewApp, alerts: viewAlerts, sources: viewSources, 'coop-admin': (el) => { if (window.HubCoopAdmin) disposeAgents = window.HubCoopAdmin.mountView(el) || (() => {}); }, kids: viewKids, videos: viewVideos, accounts: viewAccounts, gap: viewGap, inbox: viewInbox, mac: () => {}, devices: viewDevices, calendar: el => { if (window.HubCalendar) disposeCalendar = window.HubCalendar.mount(el) || (() => {}); }, finance: el => { if (window.HubFinance) { const k = viewKey(); disposeFinance = window.HubFinance.mount(el, { month:S.financeMonth, app:S.financeApp, restore:() => { if (viewKey()===k && pendingViewScroll!==null) settleViewScroll(viewScroll[k]||0); } }); } } };
  function focusKey() {
    const a = document.activeElement;
    if (!a || !(a.closest('#view') || a.closest('#filters'))) return null;
    if (a.id) return '#' + a.id;
    if (a.dataset && a.dataset.act) return '[data-act="' + a.dataset.act + '"]' + (a.dataset.v != null ? '[data-v="' + a.dataset.v + '"]' : '');
    if (a.getAttribute && a.getAttribute('data-host-key')) return '[data-host-key="' + a.getAttribute('data-host-key') + '"]';
    return null;
  }
  function render(soft, background) {
    const el = $('#view'), fk = focusKey();
    // #70: 重畫前記住正在打字的內容與游標，重畫後還原（草稿另存 localStorage，整頁刷新也在）。
    const active = document.activeElement;
    const typingState = fk && fk[0] === '#' && active && 'value' in active
      ? { value: active.value, start: active.selectionStart, end: active.selectionEnd } : null;
    const go = () => {
      // soft 延遲 130ms 期間可能取得新焦點/開始操作：真正重畫前重新判斷 idle，
      // 不只查 isReviewingQa；不 idle 就欠著等計時補（Dot 邊界）。
      if (background && !canRedrawInBackground()) {
        el.classList.remove('is-stale');
        redrawOwed = true;
        liveTick();
        return;
      }
      disposeEclaw();
      disposeEclaw = () => {};
      disposeOperations();
      disposeOperations = () => {};
      disposeAgents();
      disposeAgents = () => {};
      disposeTasks();
      disposeTasks = () => {};
      disposeFinance(); disposeFinance = () => {};
      disposeCalendar(); disposeCalendar = () => {};
      disposeStrayReview();
      disposeStrayReview = () => {};
      V.destroyAll();
      liveHooks.length = 0;
      liveSeq++;
      Object.keys(CH).forEach(k => delete CH[k]);
      syncChrome();
      el.classList.remove('is-stale');
      // 看板卡 1359 Mac 15 點：總覽與四分區頁內容置中、寬約 860（資料密集的子頁不縮，照舊撐滿）。
      el.classList.toggle('view-narrow', ['overview', 'work', 'monitor', 'apps-zone', 'more', 'devices'].includes(S.view));
      // 看板卡 1359：子頁頂部插返回箭頭＋路徑（分區頁與總覽不插，單一 APP 頁沿用自己的）
      keepFilms(el, () => { VIEW[S.view](el); const c = crumbHtml(); if (c) el.insertAdjacentHTML('afterbegin', c); });
      tickAgo();
      const fkNow = focusKey();
      const restoreKey = background ? fkNow : (fkNow || fk);
      if (restoreKey) { const f = $(restoreKey); if (f) { f.focus({ preventScroll: true });
        if (typingState && restoreKey === fk && 'value' in f) {
          if (f.value !== typingState.value) f.value = typingState.value;
          try { f.setSelectionRange(typingState.start, typingState.end); } catch (_) {}
        } } }
    };
    clearTimeout(render.t);
    if (soft) { el.classList.add('is-stale'); render.t = setTimeout(go, 130); } else go();
  }
  function tickAgo() {
    const t = Date.now();
    $$('[data-ago]').forEach(el => { el.textContent = V.fAgo(t - +el.dataset.ago); });
  }
  // 讀到新的營運數據：只更新會變的數字，不重畫整頁
  function liveTick() {
    $('#nav').innerHTML = navHtml();
    const bn = $('#bottom-nav'); if (bn) bn.innerHTML = bottomNavHtml();
    $('#side-apps').innerHTML = '';
    syncQuota();
    syncAlertBell();
    liveHooks.forEach(fn => fn());
    tickAgo();
  }
  const idle = () => Date.now() - lastInput > 20000 && $('#overlay').hidden && $('#pop').hidden && !$('.tc.is-pinned') && (!document.activeElement || document.activeElement === document.body);

  // ---- 狀態變更 ------------------------------------------------------------------
  function setRange(v) { S.range = v; S.custom = null; store.set('range', v); closePop(); render(true); }
  function setCustom(a, b) {
    const from = D.idxOf(a), to = D.idxOf(b - 1) + 1;
    if (to - from < 3) { toast('最少選 3 天'); return; }
    S.custom = { from: from, to: to };
    render(true);
  }
  function setCompare(v) { S.compare = v; store.set('compare', v); render(true); }
  function toggleLive() {
    if (inPane) { window.parent.postMessage({ hubPane: 'live-toggle' }, location.origin); return; }   // 右格按 p：由外面那條頂部列一起切換
    S.live = !S.live;
    syncLiveUi();
    sendPaneLive();
    toast(S.live ? '繼續自動更新' : '已暫停自動更新，畫面停在現在的數字');
    if (S.live) refreshLive();
  }
  function clearFilters() { S.apps.clear(); S.custom = null; render(true); }
  const isDark = () => { const t = document.documentElement.getAttribute('data-theme'); return t ? t === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches; };
  function applyTheme() {
    if (S.theme !== 'auto') document.documentElement.setAttribute('data-theme', S.theme);
    $('#theme-ico').setAttribute('href', isDark() ? '#i-sun' : '#i-moon');
  }
  function toggleTheme() { S.theme = isDark() ? 'light' : 'dark'; store.set('theme', S.theme); applyTheme(); }
  // ---- 雙頁模式（看板 #132）------------------------------------------------------
  // 沿用網頁板設定（portal/settings.html）的頁面模式：同一個 localStorage 鍵
  // 'eclaw-view-mode'（'single'／'split'）、僅限桌面版 ≥1200px，窄螢幕藏開關且不啟用。
  // 網頁板的雙頁是 workspace.html 兩個 iframe pane 並排；中樞頁同理在右邊加第二個
  // 中樞 pane（?hubPane=split 防遞迴），左頁不重載、不重畫，捲動／草稿／焦點／分頁原樣保留。
  const SPLIT_KEY = 'eclaw-view-mode';
  const splitEmbedded = new URLSearchParams(location.search).get('hubPane') === 'split';
  // 看板 #1331（Hank #631）：右格以前自己又帶一條頂部列，兩條疊在一起。放在雙頁裡時只留外面那一條，
  // 自動更新由外面那顆按鈕一起管兩格；單獨打開 ?hubPane=split 的網址時照常顯示頂部列。
  const inPane = splitEmbedded && window.parent !== window;
  if (inPane) document.body.classList.add('hub-in-pane');
  const paneWindow = () => { const p = $('#hub-split-pane'); return p && p.contentWindow; };
  function sendPaneLive() { const w = paneWindow(); if (w) w.postMessage({ hubPane: 'live', on: S.live }, location.origin); }
  // 看板卡 1453：右格自己選的頁要存起來。以前建右格用左格當下的 hash，
  // 重新整理（或收起再展開）右格就跳回左格那頁／默認畫面。右格每次換頁
  // 回報父頁存進瀏覽器儲存；建右格優先還原存的頁。只收形狀合法的 hash，
  // 不合法就不用（退回左格頁）；頁面已不存在時 parseHash 本來就退總覽。
  // 自動更新只重畫資料、不重建右格，所以不會重置選頁。
  const PANE_HASH_KEY = 'hub.splitPaneHash';
  const validPaneHash = h => (typeof h === 'string' && /^#[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(h) ? h : '');
  function storedPaneHash() { try { return validPaneHash(localStorage.getItem(PANE_HASH_KEY)); } catch (e) { return ''; } }
  function rememberPaneHash(h) { const v = validPaneHash(h); if (!v) return; try { localStorage.setItem(PANE_HASH_KEY, v); } catch (e) { /* 存不了就不存 */ } }
  const reportPaneHash = () => { if (inPane) window.parent.postMessage({ hubPane: 'hash', hash: location.hash }, location.origin); };
  // 註冊在捲動還原的 hashchange 之後（見下方）：右格換頁時先記捲動位置、再回報頁面。
  window.addEventListener('message', e => {
    if (e.origin !== location.origin || !e.data) return;
    if (inPane && e.source === window.parent && e.data.hubPane === 'live' && typeof e.data.on === 'boolean' && e.data.on !== S.live) {
      S.live = e.data.on; syncLiveUi(); if (S.live) refreshLive();
    }
    if (!inPane && e.source === paneWindow() && e.data.hubPane === 'live-toggle') toggleLive();
    if (!inPane && e.source === paneWindow() && e.data.hubPane === 'hash') rememberPaneHash(e.data.hash);
  });
  // 切完右格頁馬上重新整理也不能丟：離開前再直接讀一次右格當下的頁記下來。
  const rememberPaneNow = () => { const w = paneWindow(); try { if (w) rememberPaneHash(w.location.hash); } catch (e) { /* 右格還沒載入好 */ } };
  if (!inPane) { window.addEventListener('beforeunload', rememberPaneNow); window.addEventListener('pagehide', rememberPaneNow); }
  let splitWanted = false;
  try { splitWanted = localStorage.getItem(SPLIT_KEY) === 'split'; } catch (e) { /* 存不了就單頁 */ }
  const splitEligible = () => !splitEmbedded && window.innerWidth >= 1200;
  function syncSplitUi() {
    const b = $('#split-btn'); if (!b) return;
    const on = document.body.classList.contains('hub-split');
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? '回到單頁模式' : '啟用雙頁面');
    b.title = on ? '回到單頁模式（僅限桌面版 ≥1200px）' : '啟用雙頁面（僅限桌面版 ≥1200px）';
  }
  function applySplit(preserve) {
    const y = window.scrollY;
    const scrollers = preserve ? $$('.shell .side, .shell .commander-chat-list, .shell .task-board-column').map(el => [el, el.scrollTop]) : [];
    const on = splitWanted && splitEligible();
    let pane = $('#hub-split-pane');
    if (on && !pane) {
      pane = document.createElement('iframe');
      pane.id = 'hub-split-pane'; pane.className = 'hub-split-pane'; pane.title = '管理中樞第二頁';
      pane.src = location.pathname + '?hubPane=split' + (storedPaneHash() || location.hash);
      pane.addEventListener('load', () => {
        if (!S.live) sendPaneLive();   // 已經暫停時才開雙頁：右格也要停
        try { rememberPaneHash(pane.contentWindow.location.hash); } catch (e) { /* 右格還沒載入好就等它自己回報 */ }
      });
      $('.shell').after(pane);
    }
    if (!on && pane) pane.remove();
    document.body.classList.toggle('hub-split', on);
    document.body.classList.toggle('hub-embedded', splitEmbedded);
    syncSplitUi();
    if (preserve) { scrollers.forEach(([el, top]) => { el.scrollTop = top; }); window.scrollTo(0, y); }
  }
  function toggleSplit() {
    if (!splitEligible()) return;
    splitWanted = !document.body.classList.contains('hub-split');
    try { localStorage.setItem(SPLIT_KEY, splitWanted ? 'split' : 'single'); } catch (e) { /* 存不了就不存 */ }
    applySplit(true);
  }
  // 另一頁（或網頁板設定）改了模式／主題，這頁跟著換，不用重新整理
  window.addEventListener('storage', e => {
    if (e.key === SPLIT_KEY) { splitWanted = e.newValue === 'split'; applySplit(true); }
    if (e.key === 'hub.theme' && e.newValue) { try { S.theme = JSON.parse(e.newValue); } catch (err) { return; } applyTheme(); }
  });
  // 看板 #498：離開一個 view 前記住它的捲動位置，返回（瀏覽器返回或點導覽）時
  // 還原到原來的位置，不再一律跳回頂部。APP 頁以 app id 區分；沒去過的 view 從頂部開始。
  const viewScroll = {};
  const viewKey = () => S.view === 'app' ? 'app-' + S.app : S.view === 'finance' ? 'finance-'+S.financeMonth+'-'+(S.financeApp||'') : S.view;
  // 返回還原後，總覽外掛區塊（每日回歸報告／Mac 小卡）藏/露會被瀏覽器捲動
  // 錨定在下一幀推走一塊高（1280 實測 Mac 小卡 250+16=266，600 返回變 866）。
  // 一秒內多次拉回目標值；使用者自己捲（wheel/touch/鍵盤）就取消，不跟使用者搶。
  let pendingViewScroll = null;
  const settleViewScroll = y => {
    pendingViewScroll = y;
    const fix = () => { if (pendingViewScroll !== y) return; const to = typeof y === 'function' ? y() : y; if (Math.abs(window.scrollY - to) > 1) window.scrollTo(0, to); };
    if (window.requestAnimationFrame) window.requestAnimationFrame(fix);
    for (const ms of [50, 150, 300, 600, 1000]) (window.setTimeout || setTimeout)(fix, ms);
  };
  for (const ev of ['wheel', 'touchstart', 'mousedown', 'keydown']) window.addEventListener(ev, () => { pendingViewScroll = null; }, { passive: true });
  function go(name) { if (location.hash === '#' + name) { parseHash(); render(); } else location.hash = name; }
  function parseHash() {
    const h = (location.hash || '').replace(/^#/, ''), prev = S.view;
    const card = /^tasks-([1-9]\d{0,8})$/.exec(h);
    // #tasks-<卡號>：進看板並直接打開那張卡（Hank 12/26：手機警示按看板只會到看板頁）。
    S.task = card ? Number(card[1]) : null;
    // 手機底部「對話」「看板」都在任務看板頁：#commander 停在聊天室、#board 停在看板標題。
    // 以前 #commander 沒有對應的頁，按「對話」會開到總覽（Mac 12/30 實測）。
    // 看板卡 1359 五分區後舊底部導覽已藏起來，#commander／#board 深連結仍照此開看板。
    S.jump = h === 'commander' || h === 'board' ? h : null;
    // 看板卡 1359 Mac 15 點：Agent 動態深連結，停在任務流／接力／排程那一段（不用跟星圖同一個位置）。
    const AGENT_JUMP = { 'agents-flow': 'flow', 'agents-relay': 'relay', 'agents-sched': 'sched' };
    S.agentsJump = AGENT_JUMP[h] || null;
    const fin = /^finance(?:\/(20\d{2}-(?:0[1-9]|1[0-2]))(?:\/([a-z0-9-]+))?)?$/.exec(h);
    if (fin && window.HubFinanceModel) { S.view='finance'; S.app=null; S.financeMonth=window.HubFinanceModel.clampMonth(fin[1]); S.financeApp=Object.hasOwn(window.HubFinanceModel.APPS,fin[2])?fin[2]:null; if(fin[1]&&fin[1]!==S.financeMonth) window.history.replaceState(null,'','#finance/'+S.financeMonth+(S.financeApp?'/'+S.financeApp:'')); }
    else if (S.agentsJump) { S.view = 'agents'; S.app = null; }
    else if (card || S.jump) { S.view = 'tasks'; S.app = null; } else if (h.indexOf('app-') === 0 && D.APP[h.slice(4)]) { S.view = 'app'; S.app = h.slice(4); } else if (PAGES[h] && h !== 'app') { S.view = h; S.app = null; } else { S.view = 'overview'; S.app = null; }
    // Hank #239/#301: 每次由別頁進入警示頁，篩選回默認「觸發中」。只在跨頁進入時重置，
    // 警示頁內手動切換與輪詢重繪不經 parseHash，不會被跳回。
    if (S.view === 'alerts' && prev !== 'alerts') S.alertFilter = 'firing';
  }

  // ---- 浮層：選單、搜尋、說明 ---------------------------------------------------
  function openPop(anchor, html, focus) {
    const p = $('#pop');
    if (!p.hidden && p.dataset.owner === anchor.id) { closePop(); return; }
    p.innerHTML = html;
    p.dataset.owner = anchor.id;
    p.hidden = false;
    const r = anchor.getBoundingClientRect(), vw = document.documentElement.clientWidth;
    p.style.maxHeight = Math.max(180, window.innerHeight - r.bottom - 16) + 'px';
    p.style.left = Math.max(8, Math.min(r.left, vw - p.offsetWidth - 8)) + 'px';
    p.style.top = r.bottom + 6 + 'px';
    // 觸控裝置不自動聚焦：一聚焦鍵盤就彈出來，蓋住剛打開的選單（Hank 2026-11-13 手機上選單一開就收起來）
    if (focus && !coarse()) { const f = p.querySelector('input'); if (f) f.focus(); }
  }
  const coarse = () => !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  function closePop() { const p = $('#pop'); if (p.hidden) return false; p.hidden = true; p.innerHTML = ''; p.dataset.owner = ''; return true; }
  let lastFocus = null;
  function openOverlay(html) {
    const o = $('#overlay');
    lastFocus = document.activeElement;
    closePop();
    o.innerHTML = html;
    o.hidden = false;
    const f = o.querySelector('input,button');
    if (f) f.focus();
  }
  function closeOverlay() {
    const o = $('#overlay');
    if (o.hidden) return false;
    o.hidden = true;
    o.innerHTML = '';
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
    return true;
  }
  const PAL = { items: [], shown: [], idx: 0 };
  function paletteItems() {
    const items = [];
    // 看板卡 1359：五分區＋子功能，每個功能只列一次，分區寫對（例如每日回歸在監控）。
    // hint 顯示分區名；身分／登出／設定／額度在「更多」區點列才開，搜尋選這裡直接進更多。
    ZONES.forEach(z => items.push({ g: '前往', t: z[1], k: z[0] + ' ' + z[1], ic: z[2], hint: '分區', run: () => go(z[0]) }));
    const subs = [
      ['指揮官對話', '工作', 'chat', 'commander'], ['任務看板', '工作', 'tasks', 'board'],
      ['Agent 任務流', '工作', 'work', 'agents-flow'], ['收件匣', '工作', 'mail', 'inbox'],
      ['排程／接力', '工作', 'clock', 'agents-relay'], ['Mac 排隊', '工作', 'mac', 'mac'], ['月曆', '工作', 'cal', 'calendar'],
      ['即時監控', '監控', 'live', 'live'], ['Agent 星圖與總覽', '監控', 'agents', 'agents'],
      ['每日回歸／缺口掃描', '監控', 'report', 'gap'], ['警示詳細', '監控', 'alerts', 'alerts'],
      ['APP 清單', '應用', 'apps', 'apps'], ['績效指標', '應用', 'kpi', 'kpi'], ['收支總覽', '應用', 'report', 'finance'],
      ['社群總表', '應用', 'kpi', 'coop-admin'], ['影片資料', '應用', 'report', 'videos'],
      ['兒童產品資料', '應用', 'report', 'kids'], ['帳號註冊人數', '應用', 'report', 'accounts'],
      ['資料來源', '更多', 'sources', 'sources'], ['席位／交班', '更多', 'work', 'commander'],
      ['指令佇列管理', '更多', 'tasks', 'commander'],
      ['身分', '更多', 'lock', 'more'], ['登出', '更多', 'logout', 'more'], ['我的裝置', '更多', 'lock', 'devices'], ['設定／額度', '更多', 'gear', 'more']
    ];
    subs.forEach(s => { if (s[0] === '登出') { const out = $('#passcode-logout'); if (!out || out.hidden) return; } items.push({ g: '前往', t: s[0], k: s[0] + ' ' + s[1], ic: s[2], hint: s[1], run: () => go(s[3]) }); });
    D.APPS.forEach(a => items.push({ g: 'APP', t: a.name, k: a.id + ' ' + a.short + ' ' + a.aliases + ' ' + a.cat, app: a, hint: a.cat, run: () => go('app-' + a.id) }));
    Object.keys(M).filter(D.anyData).forEach(k => items.push({ g: '指標', t: '在績效指標看「' + M[k].name + '」', k: k + ' ' + M[k].note, ic: 'kpi', run: () => { S.kpi = k; go('kpi'); } }));
    RANGES.forEach((r, i) => items.push({ g: '操作', t: '時間範圍：' + r[2], k: 'range ' + r[0], ic: 'cal', hint: String(i + 1), run: () => setRange(r[0]) }));
    items.push({ g: '操作', t: isDark() ? '切換成淺色' : '切換成深色', k: 'theme dark light 主題 深色 淺色', ic: isDark() ? 'sun' : 'moon', hint: 't', run: toggleTheme });
    if (splitEligible()) items.push({ g: '操作', t: document.body.classList.contains('hub-split') ? '回到單頁模式' : '啟用雙頁面', k: 'split dual page 雙頁 單頁 頁面模式', ic: 'screen-plus', run: toggleSplit });
    items.push({ g: '操作', t: S.compare ? '關閉「對比前一期」' : '開啟「對比前一期」', k: 'compare 比較', ic: 'flat', hint: 'c', run: () => setCompare(!S.compare) });
    items.push({ g: '操作', t: S.live ? '暫停自動更新' : '繼續自動更新', k: 'pause live 即時 自動', ic: S.live ? 'pause' : 'play', hint: 'p', run: toggleLive });
    items.push({ g: '操作', t: '現在就重新讀取資料', k: 'refresh reload 重新整理 更新', ic: 'live', hint: 'r', run: refreshAll });
    items.push({ g: '操作', t: '清除所有篩選', k: 'clear reset filter 篩選', ic: 'x', run: clearFilters });
    items.push({ g: '操作', t: '顯示鍵盤快速鍵', k: 'help shortcut keyboard 快速鍵', ic: 'key', hint: '?', run: openHelp });
    items.push({ g: '操作', t: '回到公開的 APP 作品集', k: 'portfolio 作品集 首頁', ic: 'ext', run: () => { location.href = '/AiHankApps/'; } });
    items.forEach(it => { it.s = (it.t + ' ' + it.k).toLowerCase(); });
    return items;
  }
  function palRender(q) {
    const toks = q.trim().toLowerCase().split(/\s+/).filter(Boolean), el = $('#pal-list');
    let list = PAL.items.filter(it => toks.every(t => it.s.indexOf(t) >= 0));
    if (toks.length) { const rk = it => { const p = it.t.toLowerCase().indexOf(toks[0]); return p === 0 ? 0 : p > 0 ? 1 : 2; }; list = list.map((it, i) => [rk(it), i, it]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]); }
    PAL.shown = list.slice(0, 40);
    PAL.idx = 0;
    if (!PAL.shown.length) { el.innerHTML = '<p class="empty">找不到符合的項目。試試 APP 名稱，或「安裝」「收入」這類指標。</p>'; return; }
    let g = null, h = '';
    PAL.shown.forEach((it, i) => {
      if (!toks.length && it.g !== g) { g = it.g; h += '<div class="pal-g">' + g + '</div>'; }
      h += '<div class="pal-i' + (i === 0 ? ' is-on' : '') + '" role="option" aria-selected="' + (i === 0) + '" data-act="pal-run" data-v="' + i + '">' + (it.app ? appIco(it.app) : ico(it.ic || 'next')) + '<span>' + esc(it.t) + '</span><em>' + (it.hint && it.g === '操作' ? '<kbd>' + esc(it.hint) + '</kbd>' : esc(toks.length ? it.g : it.hint || '')) + '</em></div>';
    });
    el.innerHTML = h;
  }
  function palMove(d) {
    const n = PAL.shown.length;
    if (!n) return;
    PAL.idx = (PAL.idx + d + n) % n;
    $$('.pal-i').forEach((el, i) => { el.classList.toggle('is-on', i === PAL.idx); el.setAttribute('aria-selected', String(i === PAL.idx)); if (i === PAL.idx) el.scrollIntoView({ block: 'nearest' }); });
  }
  function palRun(i) { const it = PAL.shown[i]; if (!it) return; closeOverlay(); it.run(); }
  function openPalette() {
    PAL.items = paletteItems();
    openOverlay('<div class="pal" role="dialog" aria-modal="true" aria-label="搜尋與指令"><div class="pal-in">' + ico('search') + '<input type="text" id="pal-q" data-bind="pal-q" placeholder="輸入 APP 名稱、指標或功能" autocomplete="off" spellcheck="false" aria-label="搜尋 APP、指標、功能"></div><div class="pal-list" id="pal-list" role="listbox" aria-label="結果"></div><div class="pal-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> 選擇</span><span><kbd>Enter</kbd> 執行</span><span><kbd>Esc</kbd> 關閉</span></div></div>');
    palRender('');
  }
  function openHelp() {
    const rows = [
      ['<kbd>' + MOD + '</kbd> <kbd>K</kbd> 或 <kbd>/</kbd>', '搜尋 APP、指標、功能'],
      ['<kbd>g</kbd> 再按 <kbd>o</kbd> <kbd>l</kbd> <kbd>k</kbd> <kbd>a</kbd> <kbd>w</kbd> <kbd>s</kbd>', '前往總覽、即時監控、績效指標、APP、警示、資料來源'],
      ['<kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> <kbd>4</kbd>', '時間範圍：7 天、30 天、90 天、1 年'],
      ['<kbd>c</kbd>', '開關「對比前一期」'], ['<kbd>p</kbd>', '暫停或繼續自動更新'], ['<kbd>r</kbd>', '現在就重新讀取資料'], ['<kbd>t</kbd>', '切換深色與淺色'],
      ['<kbd>[</kbd> <kbd>]</kbd>', '在 APP 頁面換上一款、下一款'],
      ['<kbd>←</kbd> <kbd>→</kbd>', '圖表取得焦點後逐格移動游標；<kbd>Enter</kbd> 釘住，<kbd>Esc</kbd> 取消'],
      ['拖曳', '在走勢圖上選一段時間放大']
    ];
    openOverlay('<div class="pal help" role="dialog" aria-modal="true" aria-label="鍵盤快速鍵"><h2>鍵盤快速鍵</h2><dl>' + rows.map(r => '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>').join('') + '</dl><div><button type="button" class="btn" data-act="overlay-close">關閉</button></div></div>');
  }

  // ---- 事件 ----------------------------------------------------------------------
  const soft = fn => v => { fn(v); render(true); };
  // ---- 警示的回覆（對策、裁決）---------------------------------------------------
  // 送出去的就是框裡看得到的字。重新整理之後，草稿是另外填回框裡的（hub-drafts.js、hub-ux293.js），
  // S.plans 還是空的；只看 S.plans 會把那些字默默丟掉，伺服器只收到「已確認」。
  const replyBox = el => { const group = el.closest('.al-ack'); return group && group.querySelector('[data-bind="al-plan"], [data-bind="al-decision"]'); };
  const replyText = (el, ref) => { const box = replyBox(el); return String((box ? box.value : S.plans[ref]) || '').trim(); };
  function replyTyped(box) {
    S.plans[(box.dataset.bind === 'al-decision' ? 'decision-' : '') + box.dataset.v] = box.value;
    const group = box.closest('.al-ack'), button = group && group.querySelector('[data-act="al-ack"]');
    if (button && !button.dataset.filmSend) button.textContent = ACK_LABEL(box.value);
  }
  // 送出成功：框清空並照打字的方式通知一次，兩份草稿才會跟著清掉，不會之後又跑回來。
  function replySent(el, ref) {
    const box = replyBox(el);
    if (box) { box.value = ''; box.dispatchEvent(new window.Event('input', { bubbles: true })); }
    delete S.plans[ref];
  }
  function sendAck(ref, el) {
    let plan = replyText(el, ref), next = null;
    if (el.dataset.filmSend) {
      const pick = pickOf(ref);
      if (!pick && !plan) { toast('先選一個，或寫評論'); return Promise.resolve(); }
      plan = [pick, plan].filter(Boolean).join('，');
      next = nextFilm(ref);
      $$('video[data-film]', el.closest('.al')).forEach(v => v.pause());   // 看完這支了；播放中不重畫，停下來才會換成「已送出」的樣子
    }
    el.disabled = true;
    return D.ack(ref, el.dataset.title || '', plan).then(r => { const done = r && r.ack && r.ack.closed; replySent(el, ref); setPick(ref, ''); toast(done ? '這件 ' + V.fTime(done.at) + ' 已處理完，不用再做什麼' : plan ? '已確認，對策已送出；排程會讀到' : '已確認'); return refreshData(true).then(() => { if (next) setTimeout(() => showFilm(next), 250); }); }).catch(() => { el.disabled = false; toast('沒有存起來，請再試一次'); });
  }
  function sendDecision(id, el) {
    const ref = el.dataset.ref, answer = replyText(el, ref);
    if (!answer) { toast('先寫裁決回答'); return Promise.resolve(); }
    el.disabled = true;
    return D.decisionReply(id, answer).then(() => { replySent(el, ref); toast('裁決已送出，已鏈結回任務卡'); return refreshData(true); }).catch(() => { el.disabled = false; toast('沒有存起來，請再試一次'); });
  }
  // 還有沒送出的回覆（警示已經解除或確認過的不算）：中樞改版時先不要重新整理（hub-commander.js busy()）。
  const hasUnsentReplies = () => filmStarted() || D.ALERTS.some(a => !isAcked(a) && (String(S.plans[a.ref] || '').trim() !== '' || !!(filmOf(a) && pickOf(a.ref))));
  window.HubApp = { hasUnsentReplies };
  document.addEventListener('hub-draft-restored', e => { if (e.target.matches('[data-bind="al-plan"], [data-bind="al-decision"]')) replyTyped(e.target); });
  // ---- 警示的回覆到這裡 ----------------------------------------------------------

  const ACT = {
    'palette': openPalette, 'help': openHelp, 'theme': toggleTheme, 'split-toggle': toggleSplit, 'live-toggle': toggleLive, 'overlay-close': closeOverlay, 'pop-close': closePop, 'retry': () => boot(),
    // 看板卡 1359：分組收合（更多｜帳號與顯示的登出沿用頂列登出鈕同一支 POST）
    'zone-fold': v => { if (zoneOpen.has(v)) zoneOpen.delete(v); else zoneOpen.add(v); render(); },
    'logout': () => hubLogout(), // 同步撤銷記住裝置+清角標（Dot 必修 2）
    'device-remember': (v, el) => deviceAction(el, () => fetch('/api/aihankapps/hub/app/devices', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: (navigator.platform || '這台裝置').slice(0, 60) }) }), '已記住這台裝置，下次打開不用重新登入'),
    'device-revoke': (v, el) => { if (!window.confirm('登出「' + (el.dataset.label || '這台裝置') + '」？那台下次打開要重新登入。')) return; deviceAction(el, () => fetch('/api/aihankapps/hub/app/devices/' + encodeURIComponent(v), { method: 'DELETE', credentials: 'same-origin' }), '已登出那台裝置'); },
    'notify-enable': (v, el) => { el.disabled = true; enableNotifications(el.closest('#view') || document).finally(() => { el.disabled = false; }); },
    'notify-test': (v, el) => { el.disabled = true; testNotification(el.closest('#view') || document).finally(() => { el.disabled = false; }); },
    'device-revoke-all': (v, el) => { if (!window.confirm('登出全部裝置？每一台下次打開都要重新登入。')) return; deviceAction(el, () => fetch('/api/aihankapps/hub/app/devices/revoke-all', { method: 'POST', credentials: 'same-origin' }), '已登出全部裝置'); },
    'admin-info': (v, el) => openPop(el, '<div class="menu"><h3>只有管理者看得到</h3><p>這一頁和它讀的數字，都要用 EClaw 的管理者帳號登入才打得開；公開的作品集上，沒登入的人看不到入口。</p><p class="muted">數字是每次開啟時從後台讀出來的，不會存成檔案。</p><div class="menu-foot"><a class="btn-ghost" href="/AiHankApps/">回到作品集</a><a class="btn-ghost" href="/portal/dashboard.html">EClaw 控制台</a></div></div>'),
    'pop-range': (v, el) => openPop(el, '<div class="menu" role="listbox" aria-label="時間範圍">' + RANGES.map((r, i) => '<button type="button" class="menu-row" role="option" aria-selected="' + (!S.custom && S.range === r[0]) + '" data-act="set-range" data-v="' + r[0] + '">' + ico('check', 'ck') + '<span>' + r[2] + '</span><em><kbd>' + (i + 1) + '</kbd></em></button>').join('') + '<div class="menu-foot">自訂範圍：在任何一張走勢圖上拖曳選取</div></div>'),
    'pop-apps': (v, el) => openPop(el, '<div class="menu"><label class="field"><span class="sr-only">搜尋 APP</span>' + ico('search') + '<input type="search" id="f-apps-q" data-bind="apps-q" placeholder="搜尋 APP" autocomplete="off"></label><div class="menu-cats">' + D.CATS.map(c => '<button type="button" data-act="cat-pick" data-v="' + esc(c) + '">' + esc(c) + '</button>').join('') + '</div><div class="menu-list">' +
      D.APPS.map(a => '<label class="menu-row" data-k="' + esc((a.name + ' ' + a.short + ' ' + a.aliases + ' ' + a.cat).toLowerCase()) + '"><input type="checkbox" id="fa-' + a.id + '" data-bind="app-check" value="' + a.id + '"' + (S.apps.has(a.id) ? ' checked' : '') + '>' + appIco(a) + '<span>' + esc(a.short) + '</span><em>' + esc(a.cat) + '</em></label>').join('') + '</div><div class="menu-foot"><button type="button" class="btn-ghost" data-act="apps-all">改回全部 APP</button><button type="button" class="btn is-primary" data-act="pop-close">完成</button></div></div>', true),
    'pop-cols': (v, el) => openPop(el, '<div class="menu"><h3>顯示的欄位</h3>' + COLS.filter(c => !c.fixed).map(c => '<label class="menu-row"><input type="checkbox" id="col-' + c.k + '" data-bind="col" value="' + c.k + '"' + (colOn(c) ? ' checked' : '') + '><span>' + c.t + '</span></label>').join('') + '</div>'),
    'set-range': setRange,
    'clear-custom': soft(() => { S.custom = null; }),
    'clear-filters': clearFilters,
    'remove-app': soft(v => { S.apps.delete(v); }),
    'toggle-app': soft(v => { if (S.apps.has(v)) S.apps.delete(v); else S.apps.add(v); V.tipHide(); }),
    'apps-all': () => { S.apps.clear(); $$('#pop [data-bind="app-check"]').forEach(c => { c.checked = false; }); render(true); },
    'cat-pick': v => { S.apps = new Set(D.APPS.filter(a => a.cat === v).map(a => a.id)); $$('#pop [data-bind="app-check"]').forEach(c => { c.checked = S.apps.has(c.value); }); render(true); },
    'pick-metric': soft(v => { S.metric = v; }),
    'breakdown': soft(v => { S.breakdown = v; }),
    'ex-view': soft(v => { S.exView = v; }),
    'rank-all': soft(() => { S.rankAll = !S.rankAll; }),
    'vv-all': soft(() => { S.vvAll = !S.vvAll; }),
    'vv-week': soft(() => { S.vvWeekOpen = !S.vvWeekOpen; if (!S.vvWeekOpen) S.vvDay = null; }),
    'vv-day': soft(v => { S.vvDay = v || null; if (v) S.vvWeekOpen = true; }),
    'vv-trend': soft(v => { S.vvTrendDays = Number(v) === 7 ? 7 : 14; }),
    'sm-scale': soft(v => { S.smScale = v; }),
    'copy-csv': v => { const c = CH[v]; if (c) copyText(c.csv ? c.csv() : V.csv(c.cfg), '已複製 CSV，可以直接貼到試算表'); else toast('這張圖目前沒有資料可以複製'); },
    'win': v => { S.win = v; store.set('win', v); render(); },
    'pick-kpi': soft(v => { S.kpi = v; }),
    'kpi-view': soft(v => { S.kpiView = v; }),
    'rev-view': soft(v => { S.revView = v; }),
    'sort': v => { const c = COLS.find(x => x.k === v); S.sort = S.sort.key === v ? { key: v, dir: -S.sort.dir } : { key: v, dir: c.m || c.x ? -1 : 1 }; renderAppsTable(); const b = $('[data-act="sort"][data-v="' + v + '"]'); if (b) b.focus(); },
    'kids-metric': v => kidsSwitch('kids-metric', v),
    'kids-range': v => kidsSwitch('kids-range', v),
    'density': v => { S.density = v; store.set('density', v); document.documentElement.setAttribute('data-density', v); $$('[data-act="density"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === v))); },
    'open-app': v => go('app-' + v),
    'al-filter': v => { S.alertFilter = v; render(); },
    'al-ack': sendAck,
    'al-film-play': (_v, el) => { const v = el.parentNode.querySelector('video'); Promise.resolve(v.play()).catch(() => { if (v.paused) filmOn(v, false); }); v.focus({ preventScroll: true }); },
    'al-pick': (v, el) => {   // 再按一次＝不選；不重畫，影片和評論都不動
      const ref = el.dataset.ref, next = pickOf(ref) === v ? '' : v;
      setPick(ref, next);
      $$('[data-act="al-pick"]', el.closest('.al-opts')).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === next)));
    },
    'al-decision-reply': sendDecision,
    'al-unack': (v, el) => {
      el.disabled = true;
      D.unack(v).then(() => { toast('已取消確認'); return refreshData(true); }).catch(() => { el.disabled = false; toast('沒有存起來，請再試一次'); });
    },
    'pop-quota': (v, el) => { openPop(el, quotaPopHtml()); tickAgo(); },
    'al-copy': v => copyText(v, '已複製通知 ID：' + v, '沒辦法自動複製，請直接選取通知 ID'),
    'al-mute': (v, el) => {
      const label = el.dataset.label || v;
      if (!window.confirm('以後「' + label + '」這一類的警示會合併成一則資訊，不再個別提醒。\n之後可以在那一則按「取消略過」恢復。確定嗎？')) return;
      el.disabled = true;
      D.mute(v, label, el.dataset.ref).then(() => { toast('已略過這一類警示，合併成一則資訊'); return refreshData(true); }).catch(() => { el.disabled = false; toast('沒有存起來，請再試一次'); });
    },
    'al-unmute': (v, el) => {
      el.disabled = true;
      D.unmute(v).then(() => { toast('這一類警示恢復個別提醒'); return refreshData(true); }).catch(() => { el.disabled = false; toast('沒有存起來，請再試一次'); });
    },
    'pal-run': v => palRun(+v)
  };
  document.addEventListener('click', e => {
    if (e.target.closest('[data-stop]')) return;
    const el = e.target.closest('[data-act]');
    if (el && ACT[el.dataset.act]) ACT[el.dataset.act](el.dataset.v, el, e);
  });
  document.addEventListener('pointerdown', e => {
    lastInput = Date.now();
    if (!e.target.closest('#pop') && !e.target.closest('[data-pop]')) closePop();
    if (e.target.id === 'overlay') closeOverlay();
  });
  const BIND = {
    'metric': el => { S.metric = el.value; render(true); },
    'ret-app': el => { S.retApp = el.value; render(true); },
    'compare': el => setCompare(el.checked),
    'q': el => { S.q = el.value; renderAppsTable(); },
    'cat': el => { S.cat = el.value; renderAppsTable(); },
    'stage': el => { S.stage = el.value; renderAppsTable(); },
    'col': el => { S.cols[el.value] = el.checked; store.set('cols', S.cols); renderAppsTable(); },
    'app-check': el => { if (el.checked) S.apps.add(el.value); else S.apps.delete(el.value); render(true); },
    'al-decision': replyTyped,
    'al-plan': replyTyped,
    'apps-q': el => { const q = el.value.trim().toLowerCase(); $$('#pop .menu-row[data-k]').forEach(r => { r.hidden = !!q && r.dataset.k.indexOf(q) < 0; }); },
    'pal-q': el => palRender(el.value)
  };
  const onBind = e => { const el = e.target.closest('[data-bind]'); if (!el) return; const fn = BIND[el.dataset.bind]; if (!fn) return; const text = el.type === 'search' || el.type === 'text'; if ((e.type === 'input') === text) fn(el); };
  document.addEventListener('input', onBind);
  document.addEventListener('change', onBind);

  let tipOwner = null;
  const showTipFor = t => { tipOwner = t; V.tipLines(t.dataset.tip.split('\n'), t.getBoundingClientRect()); };
  document.addEventListener('pointerover', e => { const t = e.target.closest && e.target.closest('[data-tip]'); if (t && t !== tipOwner) showTipFor(t); });
  document.addEventListener('pointerout', e => { if (tipOwner && !(e.relatedTarget && tipOwner.contains(e.relatedTarget))) { V.tipHide(); tipOwner = null; } });
  document.addEventListener('focusin', e => { const t = e.target.closest && e.target.closest('[data-tip]'); if (t && t.matches(':focus-visible')) showTipFor(t); });
  document.addEventListener('focusout', () => { if (tipOwner) { V.tipHide(); tipOwner = null; } });

  let gWait = 0, started = false;
  document.addEventListener('keydown', e => {
    lastInput = Date.now();
    if (!started) return;
    const t = e.target, tag = (t.tagName || '').toLowerCase(), typing = tag === 'input' || tag === 'select' || tag === 'textarea';
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!closeOverlay()) openPalette(); return; }
    // 對策輸入框按 Enter 就送出；注音／拼音選字時的 Enter 不算
    if (e.key === 'Enter' && tag !== 'textarea' && t.dataset && t.dataset.bind === 'al-plan') { if (e.isComposing || e.keyCode === 229) return; e.preventDefault(); const b = t.closest('.al-ack') && t.closest('.al-ack').querySelector('[data-act="al-ack"]'); if (b && !b.disabled) b.click(); return; }
    if (e.key === 'Escape') { if (closeOverlay() || closePop()) return; V.unpinAll(); return; }
    if (t.id === 'pal-q') {
      if (e.key === 'ArrowDown') { e.preventDefault(); palMove(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); palMove(-1); } else if (e.key === 'Enter') { e.preventDefault(); palRun(PAL.idx); }
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && t.dataset && t.dataset.act && tag !== 'button' && tag !== 'a' && !typing) { e.preventDefault(); t.click(); return; }
    if (typing || e.metaKey || e.ctrlKey || e.altKey || !$('#overlay').hidden) return;
    if (Date.now() < gWait) {
      gWait = 0;
      const to = { o: 'overview', l: 'live', k: 'kpi', a: 'apps', w: 'alerts', s: 'sources' }[e.key];
      if (to) { e.preventDefault(); go(to); }
      return;
    }
    switch (e.key) {
      case '/': e.preventDefault(); openPalette(); break;
      case 'g': gWait = Date.now() + 1200; break;
      case '?': openHelp(); break;
      case 't': toggleTheme(); break;
      case 'c': setCompare(!S.compare); break;
      case 'p': toggleLive(); break;
      case 'r': refreshAll(); break;
      case '1': case '2': case '3': case '4': setRange(RANGES[+e.key - 1][0]); break;
      case '[': case ']':
        if (S.view === 'app') { const n = D.APPS.length, i = D.APPS.indexOf(D.APP[S.app]); go('app-' + D.APPS[(i + (e.key === ']' ? 1 : n - 1)) % n].id); }
        break;
    }
  });
  window.addEventListener('hashchange', () => {
    if (!started) return;
    viewScroll[viewKey()] = window.scrollY;
    parseHash(); closePop(); closeOverlay();
    const aj = S.agentsJump; // 看板卡 1359：parseHash 剛設的深連結，render() 裡 viewAgents 會用掉並清掉，先記下來
    render();
    const y = S.jump ? jumpY : viewScroll[viewKey()] || 0;
    window.scrollTo(0, S.jump ? jumpY() : y);
    settleViewScroll(y);
    // 看板卡 1359 Mac 15 點：Agent 動態深連結（#agents-flow／#agents-relay／#agents-sched），
    // 改捲到任務流／接力／排程那一段；後面的 settle 蓋掉上面那個，不跟使用者搶；arrive() 也會重試。
    if (aj) { const ay = () => agentsJumpYFor(aj); window.scrollTo(0, ay()); settleViewScroll(ay); }
  });
  // 看板卡 1453：右格換頁回報父頁存起來（定義在分割畫面那段），載入時也先回報一次。
  if (inPane) { window.addEventListener('hashchange', reportPaneHash); reportPaneHash(); }
  // 看板標題要等清單掛上去才有位置，所以給函式，還原時再算
  const jumpY = () => {
    const head = S.jump === 'board' ? document.querySelector('.task-board-summary') : null;
    return head ? Math.max(0, Math.round(head.getBoundingClientRect().top + window.scrollY - (parseFloat(window.getComputedStyle(document.documentElement).getPropertyValue('--top-h')) || 52) - 8)) : 0;
  };
  // 看板卡 1359 Mac 15 點：Agent 動態深連結（#agents-flow／#agents-relay／#agents-sched），
  // 停在任務流／接力／排程那一段；內容掛載後才有位置，給函式、還原時再算；還沒出現先回 0，arrive() 會重試捲過去。
  const agentsJumpYFor = key => {
    const sel = { flow: '.ag-tflow', relay: '.ags-relay:not([hidden])', sched: '.ags-host' }[key] || null;
    const n = sel ? document.querySelector(sel) : null;
    if (!n) return 0;
    const bar = document.querySelector('.so-jump');
    const off = (bar ? bar.getBoundingClientRect().height : 40) + 8;
    return Math.max(0, Math.round(n.getBoundingClientRect().top + window.scrollY - off));
  };
  // 已經在同一個網址再按一次：網址沒變不會有 hashchange，直接捲過去
  document.addEventListener('click', e => {
    const a = e.target && e.target.closest && e.target.closest('#hub293-nav a');
    if (a && S.jump && a.getAttribute('href') === location.hash) settleViewScroll(jumpY);
  });
  // 只有寬度變了才關選單：手機鍵盤彈出只改高度，以前會把剛打開的選單關掉（選單裡有搜尋框時變成開了就關）
  let lastWidth = window.innerWidth;
  let lastSplitEligible = splitEligible();
  window.addEventListener('resize', () => {
    if (window.innerWidth === lastWidth) { const p = $('#pop'); if (!p.hidden) p.style.maxHeight = Math.max(180, window.innerHeight - p.getBoundingClientRect().top - 16) + 'px'; return; }
    lastWidth = window.innerWidth;
    closePop();
    // 跨過 1200px 斷點才套用／收起雙頁：縮小不啟用（偏好保留），放大回來自動恢復
    if (splitEligible() !== lastSplitEligible) { lastSplitEligible = splitEligible(); applySplit(true); }
  });
  window.addEventListener('scroll', () => { lastInput = Date.now(); }, { passive: true });
  if (window.matchMedia) { const mq = window.matchMedia('(prefers-color-scheme: dark)'); if (mq.addEventListener) mq.addEventListener('change', applyTheme); }
  if (window.MutationObserver) new MutationObserver(() => { $('#theme-ico').setAttribute('href', isDark() ? '#i-sun' : '#i-moon'); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  // ---- 讀取與自動更新 --------------------------------------------------------------
  // 登入過期或權限被收回：不留著舊數字，直接說明並給登入的連結
  function stop(error) {
    started = false;
    // 登入過期／權限被收回（身分失效）：草稿全清（含已開的輸入框），不留給下一位。
    // 一般動作的 403 不走 stop()，不會誤清（#70）。
    if (error && (error.status === 401 || error.status === 403) && window.HubDrafts) window.HubDrafts.clear();
    V.destroyAll();
    $('#filters').hidden = true;
    $('#nav').innerHTML = '';
    $('#side-apps').innerHTML = '';
    const st = error && error.status;
    $('#view').innerHTML = '<section class="card boot">' + (st === 401 ? '<h1>登入已經過期</h1><p>請重新登入 EClaw 的管理者帳號，登入後會回到這一頁。</p><p><a class="btn is-primary" href="' + LOGIN + '">重新登入</a></p>'
      : st === 403 ? '<h1>這個帳號沒有管理者權限</h1><p>管理中樞只開放給 EClaw 管理者。</p><p><a class="btn" href="/AiHankApps/">回到 APP 作品集</a></p>'
        : '<h1>資料暫時讀不到</h1><p>後台沒有回應，可能正在重新啟動。稍等一下再試。</p><p><button type="button" class="btn is-primary" data-act="retry">再試一次</button></p>') + '</section>';
  }
  // 保留正在審查的 GIF 和已展開的歷史批次。審查期間，Timehut 警示與即時數字仍原地更新。
  // 浪浪地圖照片審核：放大看照片、勾選、送出中、選原因，或 10 分鐘內動過，背景都不重畫（hub-stray-map-review.js reviewing()）。
  // #70: 正在任何輸入框打字（對話欄／看板留言／搜尋）時，背景刷新不重畫整頁，
  // 不吃掉未送出內容、不搶焦點；重畫欠著，等離開輸入框後 30 秒計時再補。
  const isTyping = () => { const a = document.activeElement;
    return !!(a && a.closest && a.closest('#view') &&
      (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable ||
       (a.tagName === 'INPUT' && !['checkbox', 'radio', 'file', 'button'].includes(a.type)))); };
  // Hank #309 (看板 #445): reading chat history scrolled up is also a
  // do-not-redraw state — a background redraw remounts the chat and used
  // to throw the reader back to the latest message. The redraw stays owed
  // and the 30s timer retries once the reader is back near the bottom;
  // chat polling itself still runs and only flags new arrivals.
  const chatScrolledUp = () => { const el = $('.commander-chat-list');
    return !!el && el.scrollHeight - el.scrollTop - el.clientHeight > 80; };
  // 對話選好的照片、正在引用或修改、送出中：重畫會重新掛上對話，這些就不見了（hub-commander.js holding()）。
  const chatHolding = () => !!(window.HubCommander && window.HubCommander.holding && window.HubCommander.holding());
  const isReviewingQa = () => isTyping() || filmPlaying() || chatHolding() || chatScrolledUp() || !!$('.task-drawer[open]') || !!$('#th-qa .qa-active, #th-qa .qa-completed[open]') || !!(window.HubStrayMapReview && window.HubStrayMapReview.reviewing());
  // 醒來/強制刷新也不例外：已有焦點或剛操作（idle=false）就延後整頁重畫，
  // 重畫欠著等 30 秒計時在 idle 時補，不丟展開與焦點（看板卡 1398 Dot 反例）。
  const canRedrawInBackground = now => !isReviewingQa() && idle();
  const alertSig = () => D.ALERTS.map(a => a.ref).join('\n');
  let liveRun = null, redrawOwed = false;
  function settle(now) {
    syncLiveUi();
    if (redrawOwed && canRedrawInBackground(now)) { redrawOwed = false; render(true, true); } else liveTick();
  }
  function refreshLive(now) {
    if (!started) return Promise.resolve();
    if (!liveRun) {
      const before = alertSig();
      liveRun = D.refreshLive().then(() => { if (alertSig() !== before) redrawOwed = true; }).finally(() => { liveRun = null; });
    }
    return liveRun.then(() => settle(now));
  }
  let refreshing = false;
  async function refreshData(force, now) {
    if (!started || refreshing) return;
    refreshing = true;
    try {
      await D.refreshData(!!force);
      syncLiveUi();
      const qa = $('#th-qa');
      if (canRedrawInBackground(force || now)) {
        redrawOwed = false;
        render(true, true);
      } else {
        redrawOwed = true;
        liveTick();
        if (qa && window.HubQa) await window.HubQa.refresh(qa);
      }
    } catch (error) {
      if (error.status === 401 || error.status === 403) stop(error); else if (force) toast('重新讀取失敗，畫面上是上一次的數字');
    } finally { refreshing = false; }
  }
  function refreshAll() { toast('重新讀取資料…'); refreshData(true); }
  // 回到這一頁（切回分頁、電腦睡醒、網路恢復）：手上的資料如果已經放了一陣子，先重讀再畫。背景分頁與睡眠會停掉計時器，
  // 有些情況不會有 visibilitychange，所以每 30 秒的計時也檢查一次。
  const COPY_MAX = { ops: 90000, hub: 6 * 60000 };
  function catchUp() {
    if (!document.hidden) syncBadge();
    if (document.hidden || !started || !S.live) return;
    const t = Date.now();
    if (t - D.hubAt > COPY_MAX.hub) refreshData(false, true);
    else if (t - D.ops.at > COPY_MAX.ops) refreshLive(true).catch(() => {});
  }
  setInterval(() => { if (S.live && !document.hidden) refreshLive().catch(() => {}); }, 60000);
  setInterval(() => { if (S.live && !document.hidden) refreshData(false); }, 5 * 60000);
  setInterval(() => { tickAgo(); catchUp(); if (redrawOwed && started && canRedrawInBackground()) { redrawOwed = false; render(true, true); } }, 30000);
  document.addEventListener('visibilitychange', catchUp);
  window.addEventListener('pageshow', catchUp);
  window.addEventListener('online', catchUp);
  window.addEventListener('focus', catchUp);

  async function boot() {
    $('#view').innerHTML = '<section class="card boot" aria-busy="true"><h1>正在讀取各個後台的數字…</h1><p>商店報表、作品集流量、EClaw 主站與營運數據。</p></section>';
    loadTasksForOverview();   // 看板卡 1359：總覽的卡住／待驗收和營運數據並行讀，不用等
    try {
      await D.load();
    } catch (error) { stop(error); return; }
    started = true;
    parseHash();
    render();
  }
  // 看板 #121: show who is signed in when it is a passcode session (identity only, never the passcode).
  fetch('/api/aihankapps/hub/app/me', { credentials: 'same-origin' })
    .then(r => (r.ok ? r.json() : null))
    .then(me => {
      if (!me || !me.identity) { syncBadge(); return; } // 未登入/失權時 syncBadge 會清角標
      establishBadgeLocal(me.identity, me.generation); // 以已驗證登入世代為準
      const chip = $('#admin-chip span'); if (chip) chip.textContent = me.identity;
      const out = $('#passcode-logout');
      if (out) {
        out.hidden = false;
        out.addEventListener('click', () => hubLogout());
      }
      syncBadge(); registerWebPush().catch(() => {}); // 已允許才訂閱；失敗原因在我的裝置頁顯示
      // 看板卡 1359：身分／登出列在「更多」區，通行碼讀完要重畫才看得到
      if (S.view === 'more') render();
    })
    .catch(() => {});
  document.documentElement.setAttribute('data-density', S.density);
  $('#kbd-hint').textContent = MOD === '⌘' ? '⌘K' : 'Ctrl K';
  applyTheme();
  applySplit(false);
  boot();
})();

/* #293 ux helpers: loaded dynamically so index.html script/style lists stay stable */
(function () {
  var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'hub-ux293.css'; document.head.appendChild(l);
  var s = document.createElement('script'); s.src = 'hub-ux293.js'; document.body.appendChild(s);
})();


/* 看板卡 1420：註冊中樞 service worker，scope 僅 /AiHankApps/hub/（sw.js 所在目錄）。
   寫在既有檔裡，index.html script 清單不新增（private page files 守門）。 */
(function () {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js', { scope: '/AiHankApps/hub/' }).catch(function () {});
  }
})();
