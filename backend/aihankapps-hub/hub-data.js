/* global window */
/* AiHankApps 管理中樞：資料層。
   數字只有兩個來處：管理者 API /api/aihankapps/hub/data（商店報表、作品集流量、EClaw 主站、夢話夥伴後台的每日彙總），
   以及公開的 /api/aihankapps/ops（AI worker 與 Wishlist 營運數據）。這裡不產生任何數字：
   來源不知道的日子是 null，畫面留空；即時計數器有涵蓋但沒有紀錄的日子才是 0。
   日期一律以台北時間的「日」為單位，用「自 1970-01-01 起第幾天」的整數表示。 */
(function (global) {
  'use strict';

  const MIN = 60000, HOUR = 3600000, DAY = 86400000, TZ = 8 * HOUR;
  const API = '/api/aihankapps/hub', OPS = '/api/aihankapps/ops';
  const CAT_ORDER = ['遊戲', '工具', '社交', '生活', 'AI', '金融', '公益'];
  const PLATS = [['android', 'Android'], ['ios', 'iOS']];
  // 兩款「活字戰」的名字前半段幾乎一樣，簡稱取後半段才分得出來
  const SHORT = { 'typeforge-twin-cities': '雙城烽火', 'summit-battle': '巔峰之戰' };
  const STORE_PARTS = { googleInstalls: 1, appleDownloads: 1, admobRevenue: 1, crashes: 1, anrs: 1 };
  const OPS_PARTS = { opsListed: 1, opsWork: 1 };
  const WISHLIST = 'weesh';
  // 即時的讀取或健康檢查要連續失敗多久才算數（2026-12-15）。一次失敗多半是那個伺服器換版的幾秒鐘，下一次就好了；
  // 以前一次就發嚴重警示，一天換版十幾次就誤報十幾次。
  const DOWN_AFTER = 90 * 1000;
  // 我們自己停掉的 Railway 服務（專案／服務，跟 hub-railway.js 的「已停用」同一份名單，測試會比對）。
  // 只有這張名單上的不發「沒有在跑」警示；名單外的、主機上的照發。重新打開就從這裡拿掉。
  const RAILWAY_STOPPED = ['活字戰紀與其他遊戲/leaderboard-api', '活字戰紀與其他遊戲/doomsday-score-api', '活字戰紀與其他遊戲/summit-battle-api',
    '活字戰紀與其他遊戲/elegant-rejoicing', 'REBOUND/rebound-api', '浪浪地圖/api', 'Wishlist.ai/wishlist-app'];

  // 指標定義。parts 是組成這個指標的原始數列；type：count 加總、level 取每日平均、ratio 由兩個指標相除。
  // good：1 越高越好、-1 越低越好。plat：可以依平台拆開的原始數列。
  const METRICS = {
    installs: { name: '新安裝', group: '商店', type: 'count', fmt: 'full', good: 1, src: 'store',
      parts: ['googleInstalls', 'appleDownloads'], plat: { android: 'googleInstalls', ios: 'appleDownloads' },
      note: 'Google Play 每日安裝數，加上 App Store 首次下載數' },
    revenue: { name: '廣告收入', group: '商店', type: 'count', fmt: 'money', good: 1, src: 'store', frac: true,
      parts: ['admobRevenue'], note: 'AdMob 預估收入，新台幣' },
    crashes: { name: '當機與無回應', group: '商店', type: 'count', fmt: 'full', good: -1, src: 'store',
      parts: ['crashes', 'anrs'], note: 'Google Play 回報的當機與無回應事件；用戶太少的日子 Google 不提供' },
    intro: { name: '介紹頁瀏覽', group: '作品集', type: 'count', fmt: 'full', good: 1, src: 'traffic',
      parts: ['introViews'], note: '作品集上這款 APP 的介紹被打開的次數' },
    clicks: { name: '商店點擊', group: '作品集', type: 'count', fmt: 'full', good: 1, src: 'traffic',
      parts: ['googleClicks', 'appleClicks'], plat: { android: 'googleClicks', ios: 'appleClicks' },
      note: '從作品集點去 Google Play 或 App Store 的次數' },
    // 看板卡 1613：分子分母對不齊——商店點擊包含直接在作品集卡片點去商店（不經介紹頁）
    // 與介紹頁內的點擊，分母只有點介紹連結的次數，所以比值可以超過 100、不是百分比。
    // 寫成「每 100 次介紹瀏覽點幾次」；兩期分母都小於 smallDen 時變化寫「次數太少」、不標紅。
    ctr: { name: '商店點擊（每100次介紹瀏覽）', group: '作品集', type: 'ratio', fmt: 'fix1', per100: true, smallDen: 20, good: 1, src: 'traffic',
      num: 'clicks', den: 'intro', note: '每 100 次介紹瀏覽點去商店幾次。商店點擊包含不經介紹頁、直接在作品集卡片點去商店的，所以可以超過 100 次，不是百分比' },
    active: { name: '活躍用戶', group: '使用', type: 'level', fmt: 'num', good: 1, src: 'usage',
      parts: ['eclawActiveDevices', 'dreamActiveDevices', 'x.activeUsers'],
      note: '當天有實際使用的人數：EClawbot 與夢話夥伴算有對話的裝置，遊戲算有玩的玩家，Wishlist 算有傳訊息或刊登的帳號' },
    newUsers: { name: '新用戶', group: '使用', type: 'count', fmt: 'full', good: 1, src: 'usage',
      parts: ['eclawSignups', 'x.newUsers'], note: '各後台新建立的帳號或玩家；和商店的安裝數是兩回事' },
    plays: { name: '對局與成績', group: '使用', type: 'count', fmt: 'full', good: 1, src: 'usage',
      parts: ['x.plays'], note: 'REBOUND 完成的對局、雙城烽火送出的成績、巔峰之戰的對戰場數' },
    messages: { name: '對話則數', group: '使用', type: 'count', fmt: 'full', good: 1, src: 'usage',
      parts: ['eclawMessages', 'dreamTurns', 'x.messages'], note: 'EClawbot 的訊息、夢話夥伴的對話回合、Wishlist 的買賣訊息' },
    iap: { name: '內購與訂閱收入（台幣）', group: '收入', type: 'count', fmt: 'money', good: 1, src: 'usage', frac: true,
      parts: ['eclawPaidTwd', 'x.purchaseTwd'], note: '只算正式付款的新台幣收入：EClawbot 正式刷卡、Wishlist 的付費。測試／沙盒／未確認正式者不算；商店儲值是美金，另列下一項' },
    iapUsd: { name: '內購收入（美金）', group: '收入', type: 'count', fmt: 'usd', good: 1, src: 'usage', frac: true,
      parts: ['eclawPaidUsd'], note: '只算正式付款的美金儲值（Google Play／App Store），不換算、不混入台幣收入；測試付款與未確認正式者不算' },
    purchases: { name: '內購筆數', group: '收入', type: 'count', fmt: 'full', good: 1, src: 'usage',
      parts: ['eclawPurchases', 'x.purchases'], note: '各後台驗證成功的購買筆數，不含測試與沙盒' },
    mailSent: { name: '寄出的信', group: '產出', type: 'count', fmt: 'full', good: 0, src: 'usage',
      parts: ['x.mailSent'], note: '遊戲內信箱寄出的信，節日禮包也算在裡面' },
    mailClaimed: { name: '領取的信', group: '產出', type: 'count', fmt: 'full', good: 1, src: 'usage',
      parts: ['x.mailClaimed'], note: '玩家在遊戲內信箱按下領取的次數' },
    listed: { name: 'Wishlist 上架', group: '產出', type: 'count', fmt: 'full', good: 1, src: 'ops',
      parts: ['opsListed'], note: 'Wishlist.ai 每筆紀錄第一次公開的次數' },
    aiwork: { name: 'AI 完成工作', group: '產出', type: 'count', fmt: 'full', good: 1, src: 'ops',
      parts: ['opsWork'], note: '各個 AI worker 完成的件數：照片、商品、對話回合' },
    netIn: { name: '後台傳入（上傳）', group: '後台', type: 'count', fmt: 'mb', good: 0, src: 'usage', frac: true,
      parts: ['x.netInMb'], note: '各後台伺服器每天收到的資料量：使用者上傳照片、刊登圖片、送出資料；Railway 量測' },
    netOut: { name: '後台傳出（下載）', group: '後台', type: 'count', fmt: 'mb', good: 0, src: 'usage', frac: true,
      parts: ['x.netOutMb'], note: '各後台伺服器每天送出的資料量：使用者下載照片、看刊登圖片、載入頁面；Railway 量測' }
  };
  const GROUPS = ['商店', '作品集', '使用', '收入', '產出', '後台'];

  const idxOfIso = iso => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY);
  const idxOf = t => Math.floor((t + TZ) / DAY);
  const dayT = idx => idx * DAY - TZ;
  // Which APP a monitor worker belongs to: by its id prefix, and for 浪浪地圖 also by the name the monitor gives it
  // (Hank 2026-12-14「補上歸類」: the Stray Map worker showed in the hub without an APP).
  const workerApp = (id, name) => (/^dream-buddy/.test(id) ? 'dreambuddy' : /^timehut-/.test(id) ? 'timehut' : /^wishlist-/.test(id) ? WISHLIST
    : /^stray-map/.test(id) || /浪浪地圖/.test(String(name || '')) ? 'stray-map' : null);

  const D = {
    MIN: MIN, HOUR: HOUR, DAY: DAY, TZ: TZ, METRICS: METRICS, GROUPS: GROUPS, PLATS: PLATS, WISHLIST: WISHLIST, idxOf: idxOf, idxOfIso: idxOfIso, dayT: dayT,
    T0: 0, today: 0, APPS: [], APP: {}, BYKEY: {}, CATS: [], sources: {}, latest: {}, eclaw: {},
    RAW: {}, opsDaily: {}, ALERTS: [], services: [], infra: [], accounts: [], kidsEvents: null, videoViews: null,
    // hubAt、ops.at：這個頁面讀到那一份資料的時刻。ops.missedAt：最近一次重讀沒連上伺服器的時刻（伺服器有回答就歸零）。
    // ops.failedSince、ops.failedAt：伺服器連續回錯誤的第一次與最近一次（讀到了就歸零）；ops.down：連續回錯誤滿 OPS_DOWN_AFTER，算讀不到。
    // 伺服器替 AI 算警示時只讀這一輪、沒有前面的讀數：讀不到時把這一串失敗的第一次（營運數據伺服器自己記的 failingSince，或排程腳本自己重讀得到的）
    // 先放進 ops.failedSince，一樣要滿 OPS_DOWN_AFTER 才算讀不到（aihankapps-hub.js createAlerts）。
    hubAt: 0, OPS_DOWN_AFTER: DOWN_AFTER,
    ops: { ok: false, at: 0, serverAt: 0, missedAt: 0, failedSince: 0, failedAt: 0, down: false, series: [], workers: [], status: null, listing: null, chat: null, workTotals: {}, cpuFreshness: null, updatedAt: {}, recent: null }
  };
  let ends = {};

  async function getJson(url) {
    const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!res.ok) { const e = new Error('HTTP ' + res.status); e.status = res.status; throw e; }
    return res.json();
  }
  // 營運數據的即時讀數。根本沒連上（頁面剛從背景或睡眠回來、網路還沒好）→ NO_ANSWER：那是這個頁面自己的狀況，不是來源停了，
  // 所以沿用手上那一份、記下沒連上，等下一次再讀（2026-11-27）。伺服器回了錯誤 → null：來源這一次讀不到。
  // 一次讀不到不算數（2026-12-15）：伺服器換版的那幾秒會回 503，下一次就讀得到，以前卻每次都發嚴重警示。現在沿用手上那一份、
  // 記下第一次與最近一次，連續讀不到滿 D.OPS_DOWN_AFTER 才算來源讀不到（手上那一份放久了頁面每 30～60 秒重讀一次，所以是第一次失敗後 90～120 秒）。
  // 兩次失敗隔了超過 OPS_FAIL_GAP_MAX：中間這個頁面沒有在讀（背景分頁、睡眠、暫停），那段時間不能算成來源停擺，重新起算。
  const NO_ANSWER = { noAnswer: true };
  const OPS_COPY_MAX = 90 * 1000, OPS_FAIL_GAP_MAX = 5 * MIN;
  const onLivePage = () => !global.location || /#live|#monitor/.test(global.location.hash || '');
  async function readHost() {
    if (!onLivePage()) return undefined;
    try { return await getJson(API + '/host'); }
    catch (e) {
      if (e && (e.status === 401 || e.status === 403)) { D.host = null; return null; }
      if (D.host) {
        // 沿用最後一份有效資料時，ageMs 要用真實現在減最後有效時間，不能停在上次成功時的年齡。
        const ageMs = D.host.updatedAt ? Math.max(0, Date.now() - D.host.updatedAt) : null;
        let files = D.host.files;
        if (files && files.now) files = Object.assign({}, files, { now: Object.assign({}, files.now, { ageMs }) });
        D.host = Object.assign({}, D.host, { state: 'stale', stale: true, ageMs, files });
      }
      return undefined;
    }
  }
  const readOpsLatest = () => getJson(OPS + '/latest').catch(e => (e && e.status ? null : NO_ANSWER));

  // ---- 套用伺服器的回答 -------------------------------------------------------
  function normApp(a) {
    const name = a.name || a.id, pub = (a.platforms || []).some(p => p.public);
    return {
      id: a.slug || a.id, key: a.id, name: name, short: SHORT[a.id] || name.split(/[：｜]/)[0].trim() || name, mono: a.mono || name.slice(0, 2),
      cat: a.category || '其他', desc: a.desc || '', aliases: a.aliases || '', icon: a.icon || null, iconHasWatermark: a.iconHasWatermark === true,
      platforms: a.platforms || [], links: a.links || {}, stage: pub ? 'live' : 'dev'
    };
  }
  function applyHub(hub) {
    if (!hub || !hub.success || !hub.daily) throw new Error('HUB_SHAPE');
    D.T0 = hub.generatedAt;
    D.hubAt = Date.now();
    D.today = idxOfIso(hub.today);
    D.sources = hub.sources || {};
    D.latest = hub.latest || {};
    D.eclaw = hub.eclaw || {};
    D.services = (hub.services || []).map(svc => Object.assign({ now: (D.services.find(old => old.id === svc.id) || {}).now || null }, svc));
    D.infra = Array.isArray(hub.infra) ? hub.infra : [];
    D.accounts = Array.isArray(hub.accounts) ? hub.accounts : [];
    D.kidsEvents = hub.kidsEvents || null;
    D.videoViews = hub.videoViews || null;
    D.inbox = hub.inbox && Array.isArray(hub.inbox.feedback) ? hub.inbox : { feedback: [], notes: [], mutes: [], acks: [], days: 30 };
    const start = idxOfIso(hub.daily.start);
    D.histStart = start;
    Object.keys(D.RAW).forEach(part => { if (!OPS_PARTS[part]) delete D.RAW[part]; });
    Object.keys(hub.daily.series || {}).forEach(part => {
      const byApp = hub.daily.series[part];
      D.RAW[part] = {};
      Object.keys(byApp).forEach(app => { D.RAW[part][app] = { o: start + byApp[app].o, v: byApp[app].v }; });
    });
    D.APPS = (hub.apps || []).map(normApp);
    D.APP = {}; D.BYKEY = {};
    D.APPS.forEach(a => { D.APP[a.id] = a; D.BYKEY[a.key] = a; });
    const cats = new Set(D.APPS.map(a => a.cat));
    D.CATS = CAT_ORDER.filter(c => cats.has(c)).concat(Array.from(cats).filter(c => CAT_ORDER.indexOf(c) < 0));
    ends = {};
  }
  function applyOps(catalog, latest) {
    const o = D.ops, t = Date.now();
    if (catalog && catalog.success) o.series = catalog.series || [];
    if (latest === NO_ANSWER) { o.missedAt = t; return; }
    if (latest && latest.success) {
      o.ok = true; o.at = t; o.missedAt = 0; o.failedSince = 0; o.failedAt = 0; o.down = false;
      o.serverAt = Number(latest.serverNow) || 0;   // 伺服器回答那一刻的時鐘（12/19：比「多久沒更新」用，見 computeAlerts）
      o.status = latest.status || null;
      o.listing = latest.listing || null;
      o.chat = latest.chatPending || null;
      o.workTotals = (latest.workTotals && latest.workTotals.totals) || {};
      o.cpuFreshness = latest.cpuFreshness || null;
      o.updatedAt = latest.updatedAt || {};
      o.workers = ((o.status && o.status.workers) || []).map(w => Object.assign({}, w, { app: workerApp(w.id, w.name || workerNameOf(w.id)) }));
    } else if (latest === null) {
      if (!o.failedSince || (!o.down && t - o.failedAt > OPS_FAIL_GAP_MAX)) o.failedSince = t;
      o.failedAt = t; o.missedAt = 0;
      if (t - o.failedSince >= D.OPS_DOWN_AFTER) { o.down = true; o.ok = false; }
    }
  }
  const workIds = () => D.ops.series.filter(s => s.group === 'work').map(s => s.id);
  // The monitor's name for a worker, from its status or its catalog (both carry the monitor's label).
  function workerNameOf(id) {
    const w = (((D.ops.status || {}).workers) || []).find(x => x.id === id);
    if (w && w.name) return w.name;
    const s = D.ops.series.find(x => x.worker === id && x.workerName);
    return s ? s.workerName : '';
  }

  // 把營運數據 API 的點放進固定間距的格子；count 加總，gauge 取平均
  function bucketize(points, from, step, n, kind) {
    const sum = new Array(n).fill(0), cnt = new Array(n).fill(0);
    (points || []).forEach(p => {
      const i = Math.floor((p[0] - from) / step);
      if (i < 0 || i >= n || p[1] == null) return;
      sum[i] += p[1]; cnt[i]++;
    });
    return sum.map((s, i) => (cnt[i] ? (kind === 'count' ? s : s / cnt[i]) : null));
  }
  async function opsSeries(ids, step, from, to) {
    if (!ids.length) return {};
    const res = await getJson(OPS + '/series?ids=' + ids.map(encodeURIComponent).join(',') + '&step=' + step + '&from=' + Math.floor(from) + '&to=' + Math.ceil(to));
    return res.series || {};
  }

  // 每日的上架數與 AI 完成件數：併進每日數列，績效指標才能跟其他指標用同一套算法
  async function loadOpsDaily() {
    const ids = ['wishlist.listed'].concat(workIds()).slice(0, 24);
    const series = await opsSeries(ids, 'day', dayT(D.today - 399), Date.now());
    D.opsDaily = {};
    Object.keys(series).forEach(id => {
      const pts = series[id].points || [];
      if (!pts.length) return;
      let lo = Infinity, hi = -Infinity;
      pts.forEach(p => { const i = idxOf(p[0]); if (i < lo) lo = i; if (i > hi) hi = i; });
      const v = new Array(hi - lo + 1).fill(null);
      pts.forEach(p => { if (p[1] != null) v[idxOf(p[0]) - lo] = p[1]; });
      D.opsDaily[id] = { o: lo, v: v };
    });
    D.RAW.opsListed = {};
    if (D.opsDaily['wishlist.listed']) D.RAW.opsListed[WISHLIST] = D.opsDaily['wishlist.listed'];
    D.RAW.opsWork = {};
    const byApp = {};
    Object.keys(D.opsDaily).forEach(id => {
      if (id.indexOf('work.') !== 0) return;
      const wid = id.split('.')[1], app = workerApp(wid, workerNameOf(wid));
      if (app) (byApp[app] = byApp[app] || []).push(D.opsDaily[id]);
    });
    Object.keys(byApp).forEach(app => {
      const list = byApp[app], lo = Math.min.apply(null, list.map(s => s.o)), hi = Math.max.apply(null, list.map(s => s.o + s.v.length - 1));
      const v = new Array(hi - lo + 1).fill(null);
      list.forEach(s => s.v.forEach((x, i) => { if (x != null) v[s.o - lo + i] = (v[s.o - lo + i] || 0) + x; }));
      D.RAW.opsWork[app] = { o: lo, v: v };
    });
    ends = {};
  }
  // 最近 24 小時、每小時一格：總覽「現在」那一列的小圖
  async function loadOpsRecent() {
    const to = Math.floor(Date.now() / HOUR) * HOUR + HOUR, from = to - 24 * HOUR, wids = workIds();
    const series = await opsSeries(['wishlist.listed', 'cpu.total.core'].concat(wids).slice(0, 24), 'hour', from, to);
    const pts = id => (series[id] && series[id].points) || [];
    const work = new Array(24).fill(null), perWork = {};
    wids.forEach(id => {
      const v = perWork[id] = bucketize(pts(id), from, HOUR, 24, 'count');
      v.forEach((x, i) => { if (x != null) work[i] = (work[i] || 0) + x; });
    });
    D.ops.recent = {
      from: from, x: Array.from({ length: 24 }, (_, i) => from + i * HOUR),
      listed: bucketize(pts('wishlist.listed'), from, HOUR, 24, 'count'),
      cpu: bucketize(pts('cpu.total.core'), from, HOUR, 24, 'gauge'),
      work: work, perWork: perWork
    };
  }

  // 每個後台服務最近一次健康檢查的結果
  function applyServices(answer) {
    if (!answer || !answer.success) return;
    const byId = {};
    (answer.services || []).forEach(svc => { byId[svc.id] = svc; });
    D.services.forEach(svc => { if (byId[svc.id]) svc.now = byId[svc.id]; });
  }
  D.load = async function () {
    const got = await Promise.all([getJson(API + '/data'), getJson(OPS + '/catalog').catch(() => null), readOpsLatest(), getJson(API + '/services').catch(() => null), readHost()]);
    if (got[4] !== undefined) D.host = got[4];
    applyHub(got[0]);
    applyOps(got[1], got[2]);
    applyServices(got[3]);
    await Promise.all([loadOpsDaily().catch(() => {}), loadOpsRecent().catch(() => {})]);
    computeAlerts(Date.now());
  };
  // 每分鐘：worker 狀態與 Wishlist 現況
  D.refreshLive = async function () {
    const got = await Promise.all([readOpsLatest(), getJson(API + '/services').catch(() => null), readHost()]);
    if (got[2] !== undefined) D.host = got[2];
    applyOps(null, got[0]);
    applyServices(got[1]);
    computeAlerts(Date.now());
  };
  // 每五分鐘：每日數列、最近 24 小時的小圖。fresh：使用者按了「重新讀取」，請伺服器不要拿兩分鐘內的舊答案。
  // 手上的即時讀數如果已經放了一陣子（頁面剛從背景回來），這裡一起重讀，整頁重畫時才不會新舊混在一起。
  D.refreshData = async function (fresh) {
    const ops = fresh || Date.now() - D.ops.at > OPS_COPY_MAX;
    const got = await Promise.all([getJson(API + '/data' + (fresh ? '?fresh=1' : '')), ops ? readOpsLatest() : undefined]);
    applyHub(got[0]);
    if (ops) applyOps(null, got[1]);
    await Promise.all([loadOpsDaily().catch(() => {}), loadOpsRecent().catch(() => {})]);
    computeAlerts(Date.now());
  };
  // 最近一次重讀即時讀數的結果，給右上角「自動更新」那一顆：lost 沒連上伺服器、failed 伺服器回了錯誤（兩種都沿用手上那一份）、ok 讀到了
  D.liveRead = () => (D.ops.missedAt > 0 ? 'lost' : D.ops.failedAt > 0 ? 'failed' : 'ok');
  D.opsSeries = opsSeries;
  D.bucketize = bucketize;
  D.workIds = workIds;

  // ---- 每日數列 ---------------------------------------------------------------
  function rawAt(part, appKey, idx) {
    const s = D.RAW[part] && D.RAW[part][appKey];
    if (!s) return null;
    const i = idx - s.o;
    return i < 0 || i >= s.v.length ? null : s.v[i];
  }
  // n 格、每格 step 天、從第 from 天開始；apps 加總。整格都沒有已知的值就是 null。
  // level（例如活躍裝置）每個來源先各自算「有紀錄那幾天」的日均再相加，
  // 來源開始記錄的時間不一樣時，才不會被還沒開始的那一段拉低。
  function partsSeries(def, apps, from, step, n, parts) {
    const list = parts || def.parts, out = new Array(n).fill(null), level = def.type === 'level';
    for (let a = 0; a < apps.length; a++) for (let p = 0; p < list.length; p++) {
      const s = D.RAW[list[p]] && D.RAW[list[p]][apps[a].key];
      if (!s) continue;
      for (let b = 0; b < n; b++) {
        const lo = Math.max(from + b * step, s.o), hi = Math.min(from + (b + 1) * step, s.o + s.v.length);
        let sum = 0, days = 0;
        for (let i = lo; i < hi; i++) { const v = s.v[i - s.o]; if (v != null) { sum += v; days++; } }
        if (days) out[b] = (out[b] || 0) + (level ? sum / days : sum);
      }
    }
    return out;
  }
  D.series = function (key, apps, from, step, n) {
    const def = METRICS[key];
    if (def.type === 'ratio') {
      const num = D.series(def.num, apps, from, step, n), den = D.series(def.den, apps, from, step, n);
      return num.map((v, i) => (den[i] ? (v || 0) / den[i] * 100 : null));
    }
    return partsSeries(def, apps, from, step, n);
  };
  D.appSeries = (app, key, from, step, n) => D.series(key, [app], from, step, n);
  D.platSeries = function (key, apps, plat, from, step, n) {
    const def = METRICS[key];
    return def.plat && def.plat[plat] ? partsSeries(def, apps, from, step, n, [def.plat[plat]]) : new Array(n).fill(null);
  };
  // 一段期間的總計（count）、每日平均（level）或比率（ratio）
  D.total = function (key, apps, from, to) {
    const def = METRICS[key];
    if (def.type === 'ratio') { const den = D.total(def.den, apps, from, to); return den ? (D.total(def.num, apps, from, to) || 0) / den * 100 : null; }
    return to > from ? partsSeries(def, apps, from, to - from, 1)[0] : null;
  };
  // 和前一期的變化。per100 指標（商店點擊）以「次」計；兩期分母都小於 smallDen 時
  // 一次點擊就跳很多，寫「次數太少」、dir 0（畫面不標紅也不標綠）。
  // 非 per100 指標（看板卡 1626）：前後原始數值絕對值都不到 30 時百分比跳動沒有意義，
  // 寫「數字太小」、dir 0 灰字；任一邊達 30 照舊。金額、日均一併適用，0→0 也寫數字太小。
  D.delta = function (key, cur, prev, denCur, denPrev) {
    if (cur == null || prev == null) return null;
    const def = METRICS[key];
    if (def.per100) {
      if (def.smallDen && denCur != null && denPrev != null && denCur < def.smallDen && denPrev < def.smallDen)
        return { v: 0, dir: 0, text: '次數太少' };
      const d = cur - prev;
      return { v: d, dir: Math.abs(d) < 0.05 ? 0 : d > 0 ? 1 : -1, text: Math.abs(d).toFixed(1) + ' 次' };
    }
    if (def.pct) {
      const d = cur - prev;
      return { v: d, dir: Math.abs(d) < 0.05 ? 0 : d > 0 ? 1 : -1, text: Math.abs(d).toFixed(1) + ' 百分點' };
    }
    if (Math.abs(cur) < 30 && Math.abs(prev) < 30) return { v: 0, dir: 0, text: '數字太小' };
    if (!prev) return cur ? { v: Infinity, dir: 1, text: '前期是 0' } : { v: 0, dir: 0, text: '0%' };
    const p = (cur - prev) / Math.abs(prev) * 100;
    return { v: p, dir: Math.abs(p) < 0.05 ? 0 : p > 0 ? 1 : -1, text: Math.abs(p).toFixed(1) + '%' };
  };
  // 這段期間有幾天是已知的
  D.coverage = function (key, apps, from, to) {
    const def = METRICS[key], k = def.type === 'ratio' ? def.den : key;
    const v = partsSeries(METRICS[k], apps, from, 1, Math.max(0, to - from));
    return { known: v.filter(x => x != null).length, days: Math.max(0, to - from) };
  };
  function partEnd(part) {
    const st = D.sources.store;
    if (STORE_PARTS[part] && st && st.ok && st.ends && st.ends[part]) return idxOfIso(st.ends[part]);
    const byApp = D.RAW[part];
    let end = null;
    if (byApp) Object.keys(byApp).forEach(k => { const e = byApp[k].o + byApp[k].v.length - 1; if (end == null || e > end) end = e; });
    return end;
  }
  function partStart(part) {
    const byApp = D.RAW[part];
    let start = null;
    if (byApp) Object.keys(byApp).forEach(k => { if (start == null || byApp[k].o < start) start = byApp[k].o; });
    return start;
  }
  // 這個指標「最後一個完整的日子」。商店報表每週才更新，所以每個指標的期間各自對齊到自己的最後一天；
  // 即時來源只算到昨天，今天還沒過完。
  D.metricEnd = function (key) {
    if (ends[key] != null) return ends[key];
    const def = METRICS[key];
    let end = null;
    if (def.type === 'ratio') end = Math.min(D.metricEnd(def.num), D.metricEnd(def.den));
    else {
      def.parts.forEach(p => { const e = partEnd(p); if (e != null) end = end == null ? e : Math.min(end, e); });
      end = end == null ? D.today - 1 : Math.min(end, D.today - 1);
    }
    return (ends[key] = end);
  };
  // 這個指標從哪一天起「每個來源都已經在記錄」。前一期要整段落在這一天之後才拿來比，
  // 否則會把「還沒開始記錄」誤當成 0，算出假的成長。
  D.compareStart = function (key) {
    const def = METRICS[key];
    if (def.type === 'ratio') { const a = D.compareStart(def.num), b = D.compareStart(def.den); return a == null || b == null ? null : Math.max(a, b); }
    let start = null;
    def.parts.forEach(p => { const s = partStart(p); if (s != null) start = start == null ? s : Math.max(start, s); });
    return start;
  };
  D.comparable = function (key, from) { const s = D.compareStart(key); return s != null && from >= s; };
  D.hasData = function (key, app) {
    const def = METRICS[key];
    if (def.type === 'ratio') return D.hasData(def.den, app);
    return def.parts.some(p => D.RAW[p] && D.RAW[p][app.key]);
  };
  // 側欄的 APP 順序（Hank 2026-11-30「按照註冊人數（APP安裝）的順序多寡 從上往下排」）：資料裡全部日子的安裝數
  // （Google Play 安裝加 App Store 首次下載）由多到少；一樣多的看新用戶，再一樣就照目錄順序。完全沒有安裝數據的排在安裝 0 次的後面。
  D.byInstalls = function () {
    const from = D.histStart, to = D.today + 1;
    const sum = (key, app) => (D.hasData(key, app) ? D.total(key, [app], from, to) || 0 : null);
    const rank = v => (v == null ? -1 : v);
    return D.APPS.map((app, i) => ({ app: app, i: i, installs: sum('installs', app), users: sum('newUsers', app) }))
      .sort((x, y) => rank(y.installs) - rank(x.installs) || rank(y.users) - rank(x.users) || x.i - y.i);
  };
  // APP 總表的排序（Hank 2026-11-30「APP 總表也照安裝數排」）：預設的「累計安裝」（allInstalls）就是側欄的 D.byInstalls 順序；
  // 依其他欄排時，數字一樣或都沒有數據的，也照這個順序排，不再照目錄。rows 的每一列是 { a: APP, state, 各欄的值 }。
  const STATE_ORDER = { crit: 0, warn: 1, ok: 2, live: 3, dev: 4 };
  D.sortAppRows = function (rows, key, dir) {
    const pos = {};
    D.byInstalls().forEach((r, i) => { pos[r.app.id] = i; });
    const p = r => pos[r.a.id];
    return rows.sort((x, y) => {
      if (key === 'allInstalls') return dir * (p(y) - p(x));
      let c;
      if (key === 'name') c = dir * x.a.name.localeCompare(y.a.name, 'zh-Hant');
      else if (key === 'state') c = dir * (STATE_ORDER[x.state] - STATE_ORDER[y.state]);
      else if (x[key] == null || y[key] == null) c = (x[key] == null) - (y[key] == null);
      else c = dir * (x[key] - y[key]);
      return c || p(x) - p(y);
    });
  };
  D.metricsFor = app => Object.keys(METRICS).filter(k => D.hasData(k, app));
  D.anyData = key => D.APPS.some(a => D.hasData(key, a));
  // 目前只有 Wishlist 上架有明訂的目標（每小時幾件），其他指標沒有設定
  D.target = function (key, apps, from, to) {
    const l = D.ops.listing;
    if (key !== 'listed' || !l || l.targetPerHour == null || !apps.some(a => a.key === WISHLIST)) return null;
    return l.targetPerHour * 24 * (to - from);
  };
  // 今天到目前為止（未過完的一天）
  D.todayValue = function (part, appKey) { return rawAt(part, appKey, D.today); };
  // 單一原始數列在一段期間的加總；整段都不知道就是 null
  D.rawSum = function (part, appKey, from, to) {
    let sum = null;
    for (let i = from; i < to; i++) { const v = rawAt(part, appKey, i); if (v != null) sum = (sum || 0) + v; }
    return sum;
  };
  D.siteViews = (from, to) => D.rawSum('siteViews', '__site__', from, to);

  // ---- 警示：全部由目前的數字算出來，條件解除就消失 ------------------------------
  const RULES = [
    ['資料來源讀不到', '每一個資料來源', '後端讀取失敗；營運數據的即時讀數要連續 90 秒以上讀不到才算', 'crit'],
    ['worker 沒有在執行', '每一個 AI worker', '監控回報程序不在線上', 'crit'],
    ['worker 狀態異常', '每一個 AI worker', '監控回報「異常」或「部分異常」', 'warn'],
    ['監控資料沒有更新', '營運數據', '超過 20 分鐘沒有新的讀數', 'warn'],
    ['Wishlist 上架低於目標', 'Wishlist.ai', '近 24 小時平均每小時上架數低於目標', 'warn'],
    ['買家詢問等待處理', 'Wishlist.ai', '聊聊待問大於 0', 'info'],
    ['商店報表超過一週沒更新', '商店報表', '報表產生時間距今超過 8 天', 'warn'],
    ['評分低於 4.0', '每一款 APP', 'Google Play 評分低於 4.0', 'warn'],
    ['後台服務沒有回應', '每一個後台服務', '健康檢查連續失敗 90 秒以上；每幾小時才檢查一次的後台，最近一次失敗就算', 'crit'],
    ['後台數據超過一天沒更新', '遊戲伺服器、Wishlist 後台、後台資源（新主機與 Railway）', '上一次匯入距今超過 36 小時', 'warn'],
    ['後台空間快滿', '每一個有空間的後台服務', '用量超過 80%（95% 以上算嚴重）', 'warn'],
    ['後台部署失敗', '每一個後台服務', '最新一次部署失敗、執行中當掉，或應該在跑卻不在', 'crit'],
    ['需要人為介入', 'Wishlist.ai 上架排程', '排程回報它自己解不了的問題（要重新登入、手動通過驗證、金鑰失效、需要決定）', 'crit'],
    ['新的問題回饋', '每一款 APP 的問題回饋（APP 內、LINE、作品集內測回饋、兒童 App 家長頁意見回饋）', '近 30 天收到、排程還沒結案的回報；兒童 App 家長頁意見回饋一送出就是急件（crit），值班開始處理（alert.working）後降警告、看過降資訊、結案消失；其他回報排程看過後會寫下判斷', 'warn'],
    ['排程請你處理', '警示處理排程（每 15 分鐘看一次所有警示）', '排程判斷這件事只有你能處理，會寫明要你做什麼', 'crit'],
    ['已略過的類似警告', '你按過「以後略過類似警告」的那一類警示', '同一類的警示合併成這一則、等級是資訊，不再個別提醒；可以取消略過', 'info'],
    ['拾光帳號空間快滿', '拾光AI雲端相簿的每個帳號', '已存原檔加等待中的照片超過每帳號上限的 90%（滿了算嚴重）', 'warn'],
    ['拾光上傳被伺服器拒收', '拾光AI雲端相簿的每個帳號', '近 2 小時有上傳被拒收：帳號滿了算嚴重；重送也不會過的原因算警告；伺服器忙這類暫時原因今天超過 20 次才算警告；只有手機傳到一半斷線的不發警示', 'warn'],
    ['拾光 LINE 收件卡住', '拾光AI雲端相簿每個帳號的 LINE 收件', '有照片還在下載、辨識或匯入，最久的一張超過 1 小時沒往下走（6 小時以上算嚴重）；以收集工具最後一次讀數的時間算', 'warn'],
    ['拾光 LINE 收件無法處理', '拾光AI雲端相簿每個帳號的 LINE 收件', '有照片停在「卡住」階段，不會自己往下走，例如收件相簿沒有參考對象也沒開直接上傳；每個原因一則', 'warn'],
    ['拾光 LINE 收件失敗', '拾光AI雲端相簿每個帳號的 LINE 收件', '有照片停在「失敗」階段（從 LINE 下載或匯入相簿沒成功，自動重試也沒救回），不會自己往下走、也不會進相簿；每個原因一則', 'warn'],
    // 浪浪地圖每日違規（Hank 2026-12-11；收集工具每天 06:20 唯讀讀取前 24 小時，smDaily）
    ['浪浪地圖嚴重檢舉', '浪浪地圖', '前 24 小時有不雅、騷擾／虐待、威脅、仇恨、危險位置或隱私的檢舉（1 件以上）', 'crit'],
    ['浪浪地圖檢舉', '浪浪地圖', '前 24 小時有垃圾內容、資訊不正確或其他理由的檢舉（1 件以上）', 'warn'],
    ['浪浪地圖照片沒通過審核', '浪浪地圖', '前 24 小時有照片被人工審核或自動審核判定沒通過（1 張以上；Mac 判斷是色情的另外算，發布者自己移除的不算）', 'warn'],
    ['浪浪地圖照片自動審核卡住', '浪浪地圖', '有附在紀錄上的照片超過 24 小時還沒有自動審核結果（1 張以上；疑似色情、等 Mac 判斷的不算，上傳後沒建立紀錄的照片不會上地圖，也不算）', 'warn'],
    ['浪浪地圖大量張貼', '浪浪地圖', '前 24 小時有裝置張貼超過 10 筆（通報加目擊；agent 通報工具的裝置不算）', 'warn'],
    ['浪浪地圖疑似重複標記', '浪浪地圖', '前 24 小時新建的通報在 50 公尺內有同類型的另一筆（1 組以上）', 'info'],
    // Hank 2026-12-13「好，改門檻」：自動審核只直接判很確定的，不確定的留在待審給他決定
    ['浪浪地圖照片等 Mac 判斷超過一天', '浪浪地圖', '疑似色情、交給 Mac 判斷的照片放超過一天還沒判（1 張以上），Mac 判斷可能卡住；這些照片地圖上看不到，也不會被刪', 'warn'],
    // Hank 2026-12-14「照建議改」：Mac 判沒通過的不用再看，一天超過 3 張才提醒，因為可能是 Mac 判錯
    ['浪浪地圖 Mac 可能判錯', '浪浪地圖', '前 24 小時 Mac 判斷是色情、沒通過的照片超過 3 張；3 張以下不提醒', 'warn'],
    // Hank 2026-12-23「Agent 動態 為何沒有同步最新的代理數量 必須走長期方案的修復方式」：少畫的 Muse 不能只寫在 Mac 的收集紀錄裡
    ['Agent 動態少畫了 Muse', 'Agent 動態（中樞與公開頁）', '收集工具這次有 Muse 沒送上來（超過中樞一份快照能收的 agent 數上限）；快照上限本來就跟著 agent 數量增加，正常不會發生', 'warn'],
    ['主機往外的線路不穩', '每一個不在同一台主機上的後台服務', '服務完全連不上，而且同一時間主機連大型網站也失敗（最近 3 次檢查過半）；線路正常時照舊算服務沒有回應', 'warn']
  ];
  const COLLECTORS = { rebound: ['REBOUND 遊戲伺服器', 'REBOUND'], summit: ['活字戰紀伺服器', '雙城烽火、巔峰之戰'], wishlist: ['Wishlist.ai 後台', 'Wishlist.ai'],
    'stray-map': ['浪浪地圖通報統計', '浪浪地圖', '既有地圖通報、類型、狀態與建立趨勢；外部匯入尚未接通', '只讀彙總；不含個資或位置，也不回推原生／外部或 QA 來源'],
    'stray-map-daily': ['浪浪地圖每日違規與通報', '浪浪地圖', '前 24 小時的新通報、新目擊、各理由檢舉、待審與沒通過的照片、大量張貼的裝置數、50 公尺內同類型重複標記組數；同一批數字每天也列在「中樞管理回報總整理」信', '只讀數字與類別；不含描述、座標、裝置代號或照片網址'],
    // 第四項是「沒有其他備註時」顯示的說明；帳戶明細不是只有彙總數字，要照實寫
    'wishlist-users': ['Wishlist.ai 帳戶明細', 'Wishlist.ai', '帳戶智慧數據庫：每個帳戶的願望、刊登、對話、面交、付費與近 30 天活動', '每個帳戶的數量與時間，加上顯示名稱與遮蔽過的登入信箱；不含密碼、訊息或任何內容'],
    'wishlist-relay': ['Wishlist.ai 代問紀錄', 'Wishlist.ai', '代問紀錄：每間代問房的買家問題、在原貼文的留言、賣家回覆與核准紀錄', '對話文字（買家的問題、賣家的回覆）、商品名稱與原貼文網址，加上買家顯示名稱與遮蔽過的登入信箱'],
    railway: ['後台資源', '新主機和 Railway 上的所有後台服務', '每個服務的上傳／下載流量、CPU、記憶體、空間、部署狀態'],
    timehut: ['時光相簿伺服器', '時光相簿', '帳號總數、近 7／30 天新註冊、已刪除帳號；每位用戶的 LINE 辨識各階段、相簿與照片／影片數、上傳與下載流量（伺服器 1.0.118 起）；上傳額度與被伺服器拒收的次數和原因（1.0.126 起）；每小時更新'],
    attention: ['上架警示板', 'Wishlist.ai', '上架排程回報的問題：需要人為介入的、自動處理中的'],
    'claude-usage': ['Claude 用量', '所有 Claude 排程與工作階段', 'Claude 訂閱方案的每週用量百分比與重置時間（右上角的電池）', '由 Mac 送來，約每小時更新一次'],
    agents: ['Agent 動態', '總指揮、Dot、Muse 與它們用的工具', '每個 Agent 的狀態、剩餘用量與復活進度、24 小時工作量、溝通頻率，各平台上架數與核對結果（「Agent 動態」頁）', '只有狀態、數字與短標籤；不含對話內容、金鑰或商品內容；跟著每小時收集一起送，沒變就不送'],
    'feedback-timehut-app': ['拾光 APP 內問題回饋', '拾光AI雲端相簿', 'APP 內送出的問題回報（文字、版本、有沒有附圖），由警示處理排程每 15 分鐘讀一次'],
    'feedback-timehut-line': ['拾光 LINE 問題回饋', '拾光AI雲端相簿', 'LINE 官方帳號選單「問題回饋」收到的回報，由警示處理排程每 15 分鐘讀一次'],
    'feedback-discord': ['Discord 問題回報', '每一款 APP', 'AiHank 作品集 Discord 伺服器「問題回報」論壇的新貼文，由機器人每 2 分鐘讀一次'] };
  const mbText = v => (v >= 1024 ? (v / 1024).toFixed(v >= 10240 ? 1 : 2) + ' GB' : Math.round(v) + ' MB');
  // 拾光上傳被伺服器拒收的原因（伺服器 1.0.126 起的固定代碼）→［白話, 類別］。類別：full 帳號滿了（等待也不會解除）、
  // stuck 這一筆要人看（同一筆重送也不會過）、wait 伺服器忙或暫時性（稍後再傳就會過）、net 手機傳到一半斷線、done 本來就不該再傳（照片已刪、收據已取消）
  D.UPLOAD_REFUSAL = {
    ACCOUNT_STORAGE_FULL: ['帳號雲端空間已滿', 'full'], ACCOUNT_ITEM_LIMIT: ['帳號照片數量已達上限', 'full'],
    ACCOUNT_PENDING_ITEMS: ['等 Flickr 的照片太多（每帳號上限）', 'wait'], ACCOUNT_PENDING_BYTES: ['等 Flickr 的檔案太大（每帳號上限）', 'wait'],
    SERVER_PENDING_BYTES: ['伺服器整體等待中的檔案太多', 'wait'], SERVER_DISK_LOW: ['伺服器硬碟剩餘空間不足', 'wait'], SERVER_RECONCILIATION_PENDING: ['伺服器在確認先前的收件', 'wait'],
    PROVIDER_DISCONNECTED: ['相簿服務（Flickr）沒有連線', 'wait'], RECEIPT_UNCONFIRMED: ['既有收據尚未確認', 'wait'], RECEIVE_FAILED: ['收件失敗，可以重送', 'wait'], CONTENT_MISMATCH: ['收到的內容與宣告不符，可以重送', 'wait'],
    CLIENT_ABORTED: ['手機傳到一半斷線', 'net'], PHOTO_DELETED: ['原照片已刪除', 'done'], RECEIPT_CANCELLED: ['收據已取消', 'done'],
    FILE_TOO_LARGE: ['檔案超過 500 MB', 'stuck'], FILE_SIZE_INVALID: ['檔案大小無法確認', 'stuck'], FORMAT_UNSUPPORTED: ['不支援的檔案格式', 'stuck'], ALBUM_UNAVAILABLE: ['相簿不存在或無法使用', 'stuck'],
    UPLOAD_IDENTITY_CHANGED: ['同一筆上傳換了內容', 'stuck'], UPLOAD_IDENTITY_REQUIRED: ['缺少原檔識別', 'stuck'], PREVIOUS_UPLOAD_UNCONFIRMED: ['同一筆的先前收件仍待確認', 'stuck'],
    RECEIPT_RECONCILIATION_PENDING: ['既有收據待核對', 'stuck'], RECEIVE_UNCONFIRMED: ['收件結果尚未確認', 'stuck'], STORED_SIZE_UNCONFIRMED: ['已存照片的大小待確認', 'stuck'],
    REQUEST_INVALID: ['上傳請求格式不對', 'stuck'], UPLOAD_NOT_ADMITTED: ['上傳未被受理（其他原因）', 'stuck']
  };
  D.refusalText = c => (D.UPLOAD_REFUSAL[c] || [c])[0];
  D.refusalKind = c => (D.UPLOAD_REFUSAL[c] || [c, 'stuck'])[1];
  // 拾光 LINE 收件（伺服器 1.0.118 起每帳號的 line.stages／reasons／oldestWaitingAt）。等待中的階段跟伺服器 admin-stats 的 WAITING 相同；
  // blocked 不算等待：那些照片不會自己往下走，原因看 reasons。一張照片只有一個原因，所以 blocked 的照片用「只會跟 blocked 一起出現的原因」認。
  const LINE_WAITING = { download_queued: '等待從 LINE 下載', downloading: '從 LINE 下載中', downloaded: '已收到、等待處理', recognition_queued: '排隊辨識',
    recognizing: '辨識中', recognized: '已辨識、等待匯入', uploading: '匯入相簿中' };
  // 卡住的原因 →［白話, 類別］。類別：setup 用戶可能還沒設定完（也可能是流程壞了）、review 要有人確認、media 檔案本身不處理、system 伺服器或流程沒準備好
  D.LINE_BLOCKED = {
    MATCH_NOT_CONFIGURED: ['收件相簿沒有參考對象，也沒開直接上傳', 'setup'], COLLECTION_NOT_CONFIGURED: ['收件相簿沒有設定', 'setup'], REFERENCES_NOT_READY: ['參考照片還沒設定好', 'setup'],
    RECOGNITION_UNCERTAIN: ['辨識結果不確定，等人確認', 'review'], UNSUPPORTED_MEDIA: ['不支援的檔案類型', 'media'], ITEM_NOT_ENGAGED: ['照片資訊不完整', 'system'],
    AUTOMATION_DISABLED: ['伺服器的自動辨識已關閉', 'system'], AUTOMATION_NOT_READY: ['自動辨識還沒準備好', 'system'], RELEVANCE_SOURCE_NOT_READY: ['辨識來源還沒準備好', 'system'],
    TRANSPORT_NOT_READY: ['辨識連線還沒準備好', 'system'], PROVIDER_NOT_CONNECTED: ['相簿服務（Flickr）沒有連線', 'system'], UPLOAD_ADMISSION_CLOSED: ['伺服器暫停收件', 'system'],
    PROCESSING_STATUS_UNAVAILABLE: ['處理狀態讀不到', 'system']
  };
  D.lineBlockedText = c => (D.LINE_BLOCKED[c] || ['原因中樞還不認得'])[0];
  D.lineBlockedKind = c => (D.LINE_BLOCKED[c] || [c, 'unknown'])[1];
  // 失敗的原因 →［白話, 類別］（Hank 2026-12-07「排程目前會抓中樞警示有自癒系統 有包含這次的？」→ 補上）。
  // ITEM_DOWNLOAD_RETRYING（伺服器 1.0.149 起）是下載中斷、伺服器排了自動重試，階段是等待中，不算失敗。
  D.LINE_FAILED = { ITEM_DOWNLOAD_FAILED: ['從 LINE 下載失敗', 'download'], IMPORT_FAILED: ['匯入相簿失敗', 'import'] };
  D.lineFailedText = c => (D.LINE_FAILED[c] || ['原因中樞還不認得'])[0];
  D.lineFailedKind = c => (D.LINE_FAILED[c] || [c, 'unknown'])[1];
  const LINE_FAILED_WHY = {
    download: '從 LINE 拿檔案沒成功，收件程式和伺服器的自動重試也沒救回。LINE 只保留檔案一段時間，還拿得到就救得回來：要在拾光伺服器上查這幾張的失敗原因，LINE 那邊還在就重新排下載。',
    import: '照片已經收到，但匯入相簿沒成功；要查伺服器匯入紀錄的錯誤代碼。',
    unknown: '伺服器標成失敗，但沒有中樞認得的原因；這個帳號的原因代碼在判斷依據的 reasons。'
  };
  const LINE_BLOCKED_WHY = {
    setup: '可能是用戶還沒設定完（要幫他設定），也可能是流程壞了（用戶其實設定好了）：請查這個帳號收件相簿的參考對象與直接上傳設定。',
    review: '要有人確認才會往下走；現行流程沒有確認的地方，不會自己進相簿。',
    media: '這種檔案伺服器不處理，不會進相簿。',
    system: '是伺服器的辨識或相簿連線沒準備好，跟用戶的設定無關，多半每個帳號都受影響。',
    unknown: '伺服器標成卡住，但沒有中樞認得的原因；這個帳號的原因代碼在判斷依據的 reasons。'
  };
  // 一個帳號的 LINE 收件狀態；伺服器沒有給階段（舊版）就是 null，不判斷。asOf 是這次讀數的時間
  const lineState = (u, asOf) => {
    const l = u && u.line, s = l && l.stages;
    if (!s || typeof s !== 'object') return null;
    const num = v => (Number.isFinite(v) && v > 0 ? v : 0), r = l.reasons && typeof l.reasons === 'object' ? l.reasons : {};
    const waitingStages = Object.keys(LINE_WAITING).filter(k => num(s[k])).map(k => [k, s[k]]), waiting = waitingStages.reduce((a, x) => a + x[1], 0);
    const oldest = num(l.oldestWaitingAt) || null, age = waiting && oldest ? asOf - oldest : null;
    let blocked = [];
    if (num(s.blocked)) {
      blocked = Object.keys(r).filter(c => D.LINE_BLOCKED[c] && num(r[c])).map(c => [c, r[c]]).sort((a, b) => b[1] - a[1]);
      if (!blocked.length) blocked = [['BLOCKED', s.blocked]];
    }
    let failed = [];
    if (num(s.failed)) {
      failed = Object.keys(r).filter(c => D.LINE_FAILED[c] && num(r[c])).map(c => [c, r[c]]).sort((a, b) => b[1] - a[1]);
      const known = failed.reduce((a, x) => a + x[1], 0);
      if (num(s.failed) > known) failed.push(['FAILED', num(s.failed) - known]);
    }
    return { waiting, waitingStages, oldest, age, stuck: age !== null && age >= HOUR, blocked, blockedTotal: num(s.blocked), failed, failedTotal: num(s.failed), reasons: r,
      received: num(l.received), processed: num(s.uploaded) + num(s.excluded), lastReceivedAt: num(l.lastReceivedAt) || null };
  };
  const durText = ms => (ms >= HOUR ? Math.floor(ms / HOUR) + ' 小時' + (ms % HOUR >= MIN ? ' ' + Math.floor(ms % HOUR / MIN) + ' 分' : '') : Math.floor(ms / MIN) + ' 分鐘');
  const TIMEHUT = 'timehut', gbText = v => (v >= 1024 ** 4 ? (v / 1024 ** 4).toFixed(2) + ' TB' : v >= 1024 ** 3 ? (v / 1024 ** 3).toFixed(2) + ' GB' : Math.round(v / 1024 ** 2) + ' MB');
  const SOURCE_LABEL = { catalog: 'APP 目錄', store: '商店報表', traffic: '作品集流量', community: '作品集互動', feedback: '問題回饋', eclaw: 'EClaw 帳號', eclawChat: 'EClaw 對話', dreambuddy: '夢話夥伴後台', eclawPayments: 'EClaw 付款', kidsEvents: '兒童 App 遊玩量', imports: '匯入的後台數據', services: '後台服務檢查', inbox: '問題回饋與排程判斷' };
  // 排程型 worker（例如每小時跑一輪）兩輪之間本來就沒有程式在跑；監控會把它標成 scheduled_between_rounds
  D.betweenRounds = w => w.processOnline === false && w.coverage === 'scheduled_between_rounds';
  // 監控回報的問題代碼（監控 1.7.0 起有時間）→ 白話。越前面越具體；監控只給代碼和時間，不給錯誤原文
  const at = t => { const d = new Date(t + TZ); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };
  const since = d => (d.since ? '（' + at(d.since) + ' 起）' : '');
  const ISSUES = [
    // 監控 1.12.0（Hank 2026-11-30「App出現暫時無法讀取相簿…為何Dot跟中樞都沒有任何警示」）：Mac 上的 worker 會自動繞路，
    // 所以 worker 全綠時，同一條網路的手機 App 和網站仍可能連不上。這是網路路線的檢查，不是程序。
    ['user_path_blocked', '這條網路連不上伺服器', d => '這台 Mac 所在的網路直接連伺服器被擋' + since(d) + '：接同一個網路的手機 App 和網站都打不開。Mac 上的 worker 已自動繞路，不受影響。'],
    ['route_check_stale', '路線檢查停了', d => '路線檢查超過 10 分鐘沒有更新' + (d.since ? '（上一次 ' + at(d.since) + '）' : '') + '，看不出這條網路連不連得到伺服器。'],
    ['route_check_unavailable', '讀不到路線檢查', () => '監控讀不到路線檢查的結果，看不出這條網路連不連得到伺服器。'],
    ['minimax_quota_exhausted', 'MiniMax 額度用完', d => 'MiniMax 回覆方案額度已用完' + since(d) + '。排隊的工作留在伺服器上，' + (d.nextAttemptAt ? 'worker 會在 ' + at(d.nextAttemptAt) + ' 自己再試，' : '') + '額度恢復後會自動補跑，不用重啟。'],
    ['worker_auth_problem', '金鑰或登入被拒', d => 'worker 的金鑰或登入被拒' + since(d) + '，要重新設定才會恢復。'],
    ['server_poll_failed', '伺服器回錯誤', d => '向工作伺服器取件時回了 ' + (d.httpStatus || '錯誤') + since(d) + '；伺服器恢復後會自動繼續。'],
    ['model_timeout', '模型逾時', d => '最近一次呼叫模型逾時' + since(d) + '，下一輪會自動重試。'],
    ['media_download_failed', '下載照片失敗', d => '從工作伺服器下載照片或影片失敗' + since(d) + '，下一輪會自動重試。'],
    ['model_bad_answer', '模型回應看不懂', d => '模型或上傳工具回了看不懂的內容' + since(d) + '，下一輪會自動重試。'],
    ['item_processing_failed', '處理失敗', d => '最近一次處理工作失敗' + since(d) + '，之後還沒有成功的結果；下一輪會自動重試。'],
    ['heartbeat_unavailable', '讀不到心跳', () => '監控讀不到這個 worker 的心跳檔。'],
    ['heartbeat_or_poll_not_current', '心跳沒有更新', d => '超過時限沒有新的心跳' + (d.since ? '，上一次取件是 ' + at(d.since) : '') + '；看門狗會在卡住 10 分鐘後自動重啟。'],
    ['recorded_error_without_later_result', '處理失敗後還沒成功', d => '記錄到錯誤' + since(d) + '，之後還沒有成功的結果。']
  ];
  // 使用者端直接受影響的問題用紅色（crit）：其他 worker 問題會自己重試或繞過，用 warn。
  // MiniMax 額度用完也是紅色（Hank 2026-12-04「worker因為token用完都要有負載過重的回饋警示」）：使用者按了 AI 功能卻要等額度恢復，
  // 畫面會顯示滿載說明，中樞同時要明顯提醒；額度恢復、worker 有成功的結果後，監控不再回報，這則警示就自動消失。
  const CRIT_ISSUES = ['user_path_blocked', 'minimax_quota_exhausted'];
  // 一個 worker 最具體的那個問題：{ code, label, detail, since }，沒有就是 null
  D.workerIssue = function (w) {
    const details = Array.isArray(w.issueDetails) ? w.issueDetails : [], codes = Array.isArray(w.issues) ? w.issues : [];
    for (let i = 0; i < ISSUES.length; i++) {
      const code = ISSUES[i][0];
      if (codes.indexOf(code) < 0) continue;
      const d = details.find(x => x && x.code === code) || { code: code };
      return { code: code, label: ISSUES[i][1], detail: ISSUES[i][2](d), since: d.since || null };
    }
    return null;
  };
  // 通知 ID（Hank 2026-11-11「每則通知加上複製通知 ID，讓 AI 能用這個 ID 快速查到問題」）：
  // 類型與對象（例如 worker-bad-timehut-mcode），worker 問題再加問題代碼，有固定開始時間的再加「@台北時間」。
  // 同一件事每次重新整理、換瀏覽器都是同一個 ID；同一個對象換了問題或重新發生（開始時間不同）就是新的 ID。
  // 管理者可用 GET /api/aihankapps/hub/alerts/<ID> 查這則通知的來源、判斷依據與原始數值。
  const refStamp = t => { const d = new Date(t + TZ), p = n => String(n).padStart(2, '0'); return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + '-' + p(d.getUTCHours()) + p(d.getUTCMinutes()); };
  D.alertRef = (id, code, start) => (id + (code ? '.' + code : '') + (start ? '@' + refStamp(start) : '')).replace(/[^A-Za-z0-9._@-]/g, '_');
  // 判斷依據裡的時間一律是 epoch 毫秒；workerBasis 只挑監控回報的欄位（監控不回錯誤原文）
  const WORKER_FIELDS = ['health', 'processOnline', 'coverage', 'issues', 'issueDetails', 'lastPollAt', 'lastPollStatus', 'lastErrorAt', 'lastResultAt', 'hasRecordedError', 'recordedErrorKind', 'heartbeatFresh', 'observedAt'];
  const workerBasis = w => { const b = { workerId: w.id }; WORKER_FIELDS.forEach(k => { if (w[k] !== undefined) b[k] = w[k]; }); return b; };
  // 浪浪地圖每日違規（smDaily）。通知 ID 帶讀取時間，每天的新一份是新的通知、要重新確認；超過 48 小時的舊讀數不再發，改由「數據超過一天沒更新」提醒。
  const STRAY = 'stray-map';
  D.STRAY_REASON_TEXT = { spam: '垃圾內容', obscene: '不雅內容', abuse: '騷擾／虐待', threat: '威脅', hate: '仇恨內容', unsafe_location: '危險位置', incorrect: '資訊不正確', privacy: '隱私問題', other: '其他' };
  D.STRAY_SEVERE = ['obscene', 'abuse', 'threat', 'hate', 'unsafe_location', 'privacy'];
  const STRAY_MAC_REJECTED_MAX = 3;   // Mac 判斷是色情的照片一天超過這個數才提醒（collect.js 的每日回報信用同一個數）
  D.strayDaily = () => {
    const f = ((D.latest.facts || {})[STRAY] || {}).smDaily;
    return f && f.v === 1 && f.source === 'stray-map-daily' && Number.isSafeInteger(f.asOf) && f.reports && f.photos && f.heavy && f.duplicates && f.posts ? f : null;
  };
  function strayDailyAlerts(add, hubAsOf) {
    const f = D.strayDaily();
    if (!f || hubAsOf - f.asOf > 48 * HOUR) return;
    const src = '浪浪地圖每日違規與通報（收集工具每天 06:20 唯讀讀取前 24 小時，stray-map-daily）', more = (rule, extra) => Object.assign({ rule: RULES[rule][0], app: STRAY, start: f.asOf, since: f.since, source: src }, extra);
    const list = keys => keys.filter(k => f.reports[k] > 0).map(k => D.STRAY_REASON_TEXT[k] + ' ' + f.reports[k] + ' 件').join('、');
    const severe = D.STRAY_SEVERE.reduce((n, k) => n + (f.reports[k] || 0), 0), general = ['spam', 'incorrect', 'other'].reduce((n, k) => n + (f.reports[k] || 0), 0);
    if (severe > 0) add('sm-report-severe', 'crit', '浪浪地圖有 ' + severe + ' 件嚴重檢舉', '前 24 小時：' + list(D.STRAY_SEVERE) + '。在浪浪地圖頁的「照片審核」→「檢舉」處理。',
      more(21, { basis: { severe, reports: f.reports, asOf: f.asOf, since: f.since } }));
    if (general > 0) add('sm-report', 'warn', '浪浪地圖有 ' + general + ' 件檢舉', '前 24 小時：' + list(['spam', 'incorrect', 'other']) + (f.reportsUnlisted ? '（其中 ' + f.reportsUnlisted + ' 件的理由不在 App 的九種裡，算在其他）' : '') + '。在浪浪地圖頁的「照片審核」→「檢舉」處理。',
      more(22, { basis: { general, reports: f.reports, reportsUnlisted: f.reportsUnlisted, asOf: f.asOf, since: f.since } }));
    // The Mac worker's own verdicts need no second look (2026-12-14, Hank 「照建議改」): photos it judged sexual are left
    // out of sm-photo-rejected, and only more than 3 in a day raise sm-photo-mac-rejected, since the Mac may be misjudging.
    // A reading from a collector before they were counted apart has no macRejected24h and counts them all, as before.
    const macRejected = f.photos.macRejected24h || 0, otherRejected = f.photos.rejected24h - macRejected;
    const rejectedBasis = Object.assign({ rejected24h: f.photos.rejected24h }, typeof f.photos.macRejected24h === 'number' ? { macRejected24h: macRejected } : {}, { asOf: f.asOf });
    if (otherRejected > 0) add('sm-photo-rejected', 'warn', '浪浪地圖有 ' + otherRejected + ' 張照片沒通過審核', '前 24 小時被人工審核或自動審核判定沒通過（Mac 判斷是色情的不算在這裡），7 天後刪除照片。自動審核讀不了的照片也會判沒通過，不一定有問題：在浪浪地圖頁的「照片審核」→「沒通過」查看，判錯的在刪除前改成通過。',
      more(23, { basis: rejectedBasis }));
    if (macRejected > STRAY_MAC_REJECTED_MAX) add('sm-photo-mac-rejected', 'warn', '浪浪地圖有 ' + macRejected + ' 張照片被 Mac 判斷是色情', '前 24 小時 Mac 判斷是色情、沒通過的照片有 ' + macRejected + ' 張，超過 ' + STRAY_MAC_REJECTED_MAX + ' 張，Mac 可能判錯了。在浪浪地圖頁的「照片審核」→「沒通過」看 Mac 寫的理由，判錯的在刪除前（判定 7 天後）改成通過。',
      more(28, { basis: rejectedBasis }));
    if (f.photos.pendingOver24h > 0) add('sm-photo-backlog', 'warn', '浪浪地圖有 ' + f.photos.pendingOver24h + ' 張照片超過一天沒有自動審核結果', '附在紀錄上的照片有 ' + f.photos.pendingOver24h + ' 張超過 24 小時還沒有自動審核結果，自動審核可能卡住。可以先在浪浪地圖頁的「照片審核」→「待審」人工審。',
      more(24, { basis: { pending: f.photos.pending, pendingOver24h: f.photos.pendingOver24h, asOf: f.asOf } }));
    // Possibly sexual photos wait for the Mac worker, which decides them within minutes (2026-12-13, Hank: 「疑似色情95%
    // 以上交給mac worker來判斷 不要人工審核」): one still waiting after a day means the worker is stuck.
    if (f.photos.heldOver24h > 0) add('sm-photo-held', 'warn', '浪浪地圖有 ' + f.photos.heldOver24h + ' 張照片等 Mac 判斷超過一天', '疑似色情的照片交給 Mac 判斷，平常幾分鐘內就會通過或不通過。現在等 Mac 判斷的有 ' + f.photos.held + ' 張，其中 ' + f.photos.heldOver24h + ' 張超過一天，Mac 判斷可能卡住。這些照片地圖上看不到，也不會被刪；也可以在浪浪地圖頁的「照片審核」→「待審」直接決定。',
      more(27, { basis: { held: f.photos.held, heldOver24h: f.photos.heldOver24h, pending: f.photos.pending, asOf: f.asOf } }));
    if (f.heavy.devices > 0) add('sm-heavy', 'warn', '浪浪地圖有 ' + f.heavy.devices + ' 個裝置大量張貼', '前 24 小時張貼超過 ' + f.heavy.threshold + ' 筆（通報加目擊）；agent 通報工具的裝置' + (f.heavy.agentDevices ? '（' + f.heavy.agentDevices + ' 個）' : '') + '不算。可能是洗版，也可能是熱心志工。',
      more(25, { basis: { devices: f.heavy.devices, threshold: f.heavy.threshold, agentDevices: f.heavy.agentDevices, asOf: f.asOf } }));
    if (f.duplicates.groups > 0) add('sm-duplicates', 'info', '浪浪地圖有 ' + f.duplicates.groups + ' 組疑似重複標記', '前 24 小時新建的通報裡，' + f.duplicates.records + ' 筆在 ' + f.duplicates.radiusM + ' 公尺內有同類型的另一筆' + (f.duplicates.capped ? '（配對太多，只算了前一部分）' : '') + '。',
      more(26, { basis: { groups: f.duplicates.groups, records: f.duplicates.records, radiusM: f.duplicates.radiusM, capped: f.duplicates.capped, asOf: f.asOf } }));
  }
  function computeAlerts(now) {
    const out = [], o = D.ops;
    // 「多久沒更新」一律用讀到那份資料的時刻來算，不用現在的時鐘。頁面放在背景、電腦睡眠或暫時連不上的時候，手上的資料會變舊；
    // 拿現在去比，會把頁面自己的閒置算成來源停擺（2026-11-27「監控資料沒有更新」誤報：伺服器的讀數每五分鐘都有進來）。
    // 這一行以下不可以再用 now；新的時效規則用 opsAsOf（營運數據）或 hubAsOf（其他來源）。測試會檢查。
    const opsAsOf = Math.min(now, o.at || now), hubAsOf = Math.min(now, D.hubAt || now);
    // more：rule、app／apps、since、go，以及 ref 用的 code／start、來源 source、原始數值 basis
    const add = (id, sev, title, detail, more) => {
      const m = more || {}, a = Object.assign({ id: id, sev: sev, title: title, detail: detail, app: null, apps: null, since: null, source: null, basis: null }, m);
      a.ref = D.alertRef(id, m.code, m.start);
      delete a.code; delete a.start;
      out.push(a);
    };
    Object.keys(D.sources).forEach(id => {
      if (!D.sources[id].ok) add('src-' + id, 'crit', (SOURCE_LABEL[id] || id) + '讀不到', '這個來源的數字目前是空的；其他來源不受影響。', { rule: RULES[0][0], go: 'sources',
        source: '管理中樞資料 /api/aihankapps/hub/data（' + id + '）', basis: { sourceId: id, ok: false } });
    });
    // 讀不到要連續滿 OPS_DOWN_AFTER 才發（applyOps 讀的時候記下每一次的時刻，這裡不看時鐘）；一次讀不到只在右上角提示。
    if (o.down) add('ops-down', 'crit', '營運數據讀不到', 'AI worker 與 Wishlist 的即時數字目前是空的。', { rule: RULES[0][0], go: 'sources', since: o.failedSince, source: '營運數據 /api/aihankapps/ops/latest',
      basis: { opsOk: false, firstFailedAt: o.failedSince, lastFailedAt: o.failedAt } });
    o.workers.forEach(w => {
      if (w.processOnline === false && !D.betweenRounds(w)) add('worker-off-' + w.id, 'crit', w.name + ' 沒有在執行', '監控回報這個 worker 的程序不在線上。', { rule: RULES[1][0], app: w.app, go: 'live',
        source: 'MiniMax worker 監控（營運數據 /api/aihankapps/ops/latest）', basis: workerBasis(w) });
      else if (w.health === 'unhealthy' || w.health === 'degraded') {
        const issue = D.workerIssue(w);
        add('worker-bad-' + w.id, issue && CRIT_ISSUES.indexOf(issue.code) >= 0 ? 'crit' : 'warn', w.name + (issue ? '：' + issue.label : w.health === 'unhealthy' ? ' 狀態異常' : ' 部分異常'), issue ? issue.detail : '程序還在，但監控的健康檢查沒有通過。',
          { rule: RULES[2][0], app: w.app, go: 'live', since: issue ? issue.since : null, code: issue ? issue.code : w.health,
            source: 'MiniMax worker 監控（營運數據 /api/aihankapps/ops/latest）', basis: workerBasis(w) });
      }
    });
    const seen = Date.parse(o.updatedAt.latestStatus || '') || 0;
    // 12/19 Hank 貼來 ops-stale@20261219-1157：那段時間伺服器每 5 分鐘都收到讀數、CPU 取樣沒有斷，是頁面自己算出來的。
    //   seen 是伺服器寫入的時刻，opsAsOf 是這台裝置收到回答的時刻：兩個時鐘不同，裝置睡醒後才處理到睡前的回答、或裝置時鐘快了，差就會超過 20 分鐘。
    //   → 伺服器有附它回答時的時鐘（serverNow）就用它比；舊伺服器沒附才退回 opsAsOf。
    const opsLag = seen ? (o.serverAt ? Math.max(0, o.serverAt - seen) : opsAsOf - seen) : 0;
    // dataFresh=false 只代表監控那一刻的 5 秒取樣晚了 20 秒以上；Mac 忙一下就會發生（12/06 22:07、12/13 11:27 都是一次就恢復）。
    // CPU 取樣真的停了超過 10 分鐘（或不知道最後取樣時間）才算沒更新。
    const cf = o.cpuFreshness, cpuSeen = cf && Number(cf.latestObservedAt) || 0;
    const cpuStale = !!(cf && cf.dataFresh === false && (!cpuSeen || (Number(cf.checkedAt) || opsAsOf) - cpuSeen > 10 * MIN));
    if (o.ok && ((seen && opsLag > 20 * MIN) || cpuStale)) {
      add('ops-stale', 'warn', '監控資料沒有更新', (seen && opsLag > 20 * MIN || !cpuStale
        ? '上一次收到 worker 讀數是 ' + (seen ? Math.round(opsLag / MIN) + ' 分鐘前' : '很久以前') + '。'
        : 'CPU 取樣' + (cpuSeen ? '停在 ' + Math.round(((Number(cf.checkedAt) || opsAsOf) - cpuSeen) / MIN) + ' 分鐘前' : '沒有時間紀錄') + '，worker 讀數照常進來。'), { rule: RULES[3][0], since: seen || null, go: 'live', start: seen || null,
        source: '營運數據 /api/aihankapps/ops/latest', basis: { latestStatusAt: seen || null, minutesAgo: seen ? Math.round(opsLag / MIN) : null, cpuDataFresh: o.cpuFreshness ? o.cpuFreshness.dataFresh : null } });
    }
    const l = o.listing;
    if (l && l.targetPerHour != null && l.perHour24h != null && l.perHour24h < l.targetPerHour) {
      add('listing-rate', 'warn', 'Wishlist 上架低於目標', '近 24 小時平均每小時 ' + Math.round(l.perHour24h) + ' 件，目標是每小時 ' + l.targetPerHour + ' 件。', { rule: RULES[4][0], app: WISHLIST, go: 'live',
        source: '營運數據 /api/aihankapps/ops/latest（listing）', basis: { perHour24h: l.perHour24h, targetPerHour: l.targetPerHour } });
    }
    // 需要人為介入 (Hank, 2026-11-12): the listing schedules report what only a person can clear, one alert per problem.
    // What a schedule is still expected to clear by itself (kind "healing") raises nothing here.
    const board = ((D.latest.facts || {})[WISHLIST] || {}).attention || null;
    ((board && board.items) || []).forEach(x => {
      if (!x || x.kind !== 'human') return;
      add('attention-' + x.id, 'crit', '需要人為介入：' + x.title, (x.detail || '上架排程回報這個問題它自己解不了。') + (x.count > 1 ? '（已回報 ' + x.count + ' 次）' : ''), { rule: RULES[12][0], app: WISHLIST, since: x.since || null, start: x.since || null,
        source: '上架警示板（這台 Mac 的上架排程回報，經收集工具匯入）', basis: { id: x.id, platform: x.platform || null, since: x.since || null, count: x.count || 1, boardAt: board.boardAt || null } });
    });
    strayDailyAlerts(add, hubAsOf);
    if (o.chat && o.chat.pendingCount > 0) add('chat-pending', 'info', '有 ' + o.chat.pendingCount + ' 則買家詢問等待處理', 'Wishlist.ai 的聊聊待問；這個數字最多延遲約 2 小時。', { rule: RULES[5][0], app: WISHLIST, since: o.chat.observedAt || null,
      source: '營運數據 /api/aihankapps/ops/latest（chatPending）', basis: { pendingCount: o.chat.pendingCount, observedAt: o.chat.observedAt || null } });
    const st = D.sources.store, gen = st && st.ok ? Date.parse(st.generatedAt || '') : 0;
    if (gen && hubAsOf - gen > 8 * DAY) add('store-stale', 'warn', '商店報表超過一週沒更新', '安裝、下載、收入這幾項停在上一次產生報表的時候（' + Math.floor((hubAsOf - gen) / DAY) + ' 天前）。', { rule: RULES[6][0], since: gen, go: 'sources', start: gen,
      source: '商店報表 reports/data.js', basis: { generatedAt: gen, daysAgo: Math.floor((hubAsOf - gen) / DAY) } });
    Object.keys(D.latest.rating || {}).forEach(k => {
      const r = D.latest.rating[k], a = D.BYKEY[k];
      if (a && r && r.value < 4) add('rating-' + a.id, 'warn', a.short + ' 的評分是 ' + r.value.toFixed(1), 'Google Play 評分低於 4.0。', { rule: RULES[7][0], app: k,
        source: '商店報表 reports/data.js（googleRating）', basis: { appKey: k, rating: r.value, date: r.date || null } });
    });
    const unreached = [];
    D.services.forEach(svc => {
      const c = svc.now;
      if (!c || c.ok !== false) return;
      // 一次檢查失敗不算數：這一串失敗從第一次（failingSince，伺服器記的）到最近一次滿 DOWN_AFTER 才發，表格上那一列照樣馬上顯示沒有回應。
      // 每幾小時才問一次的後台等不到下一次，一次就發；回答裡沒有 failingSince 的（排程腳本只問一輪，失敗時它自己會再問一次）也是。
      if (c.failingSince && !(c.everyMinutes > 1) && c.at - c.failingSince < DOWN_AFTER) return;
      // 同一時間主機連大型網站也連不到（line，伺服器對照過）：是主機往外的線路，不是這個服務壞了，全部併成一則。
      if (c.line) { unreached.push(svc); return; }
      add('svc-down-' + svc.id, 'crit', svc.name + ' 沒有回應', '最近一次健康檢查' + (c.status ? '回了 ' + c.status : '連不上或逾時') + '。', { rule: RULES[8][0], apps: svc.apps, since: c.failingSince || c.at, go: 'live',
        source: '後台服務檢查 /api/aihankapps/hub/services', basis: { serviceId: svc.id, ok: false, status: c.status == null ? null : c.status, ms: c.ms == null ? null : c.ms, checkedAt: c.at || null, firstFailedAt: c.failingSince || null } });
    });
    if (unreached.length) {
      const since = Math.min.apply(null, unreached.map(svc => svc.now.failingSince || svc.now.at));
      add('host-line', 'warn', '主機往外的線路不穩', unreached.map(svc => svc.name).join('、') + '：從主機連不到。同一時間主機連大型網站也失敗，所以是線路的問題，不能說是這些服務壞了。線路好了還連不到，會馬上另外發一則嚴重警示。', { rule: '主機往外的線路不穩',
        apps: Array.from(new Set([].concat.apply([], unreached.map(svc => svc.apps)))), since: since, go: 'live', source: '後台服務檢查 /api/aihankapps/hub/services', basis: { services: unreached.map(svc => svc.id).join(','), firstFailedAt: since } });
    }
    D.infra.forEach(row => {
      const v = row.volume, label = row.project + ' ' + row.name, st = row.deploy && row.deploy.status;
      if (v && v.sizeMb > 0 && v.usedMb / v.sizeMb >= 0.8) {
        const pct = v.usedMb / v.sizeMb * 100;
        add('space-' + row.id, pct >= 95 ? 'crit' : 'warn', label + ' 的空間用了 ' + Math.round(pct) + '%', '已用 ' + mbText(v.usedMb) + '，上限 ' + mbText(v.sizeMb) + '；滿了之後這個服務會寫不進去，要清理資料或在 Railway 加大空間。',
          { rule: RULES[10][0], apps: row.apps, go: 'live', source: (row.project === '主機' ? '主機' : 'Railway ') + '後台資源（railway 收集來源）', basis: { serviceId: row.id, service: label, usedMb: v.usedMb, sizeMb: v.sizeMb, percent: Math.round(pct * 10) / 10 } });
      }
      // 「不在跑」分三種說：有出錯的結束碼才叫當掉；自己結束或被停掉、原因不明的照實寫。note 是主機那邊查好的原因。
      const down = { FAILED: ' 部署失敗', CRASHED: ' 執行中當掉', EXITED: ' 停了（不是當掉）', MISSING: ' 不見了，原因不明' }[st], onHost = row.project === '主機';
      if (down && !(!onHost && RAILWAY_STOPPED.includes(row.project + '/' + row.name))) add('deploy-' + row.id, 'crit', label + down,
        row.deploy.note || (onHost ? '這個服務現在沒有在跑。原因查不到：主機沒有附上說明。' : '這個服務最新一次部署的狀態是 ' + st + '，可能沒有在提供服務；到 Railway 看部署紀錄。'), { rule: RULES[11][0], apps: row.apps, since: row.deploy.badSince || row.deploy.at, go: 'live', start: row.deploy.badSince || row.deploy.at || null,
          source: onHost ? '主機後台資源（railway 收集來源）' : 'Railway 後台資源（railway 收集來源）', basis: { serviceId: row.id, service: label, deployStatus: st, deployAt: row.deploy.at || null } });
    });
    const collectors = (D.sources.imports && D.sources.imports.collectors) || {};
    Object.keys(collectors).forEach(id => {
      const c = collectors[id], name = (COLLECTORS[id] || [id])[0];
      if (c.collectedAt && hubAsOf - c.collectedAt > 36 * HOUR) add('collector-stale-' + id, 'warn', name + '的數據超過一天沒更新', '上一次匯入是 ' + Math.floor((hubAsOf - c.collectedAt) / HOUR) + ' 小時前；收集工具在這台 Mac 上執行。', { rule: RULES[9][0], since: c.collectedAt, go: 'sources', start: c.collectedAt,
        source: '匯入的後台數據（' + id + '）', basis: { collector: id, collectedAt: c.collectedAt, hoursAgo: Math.floor((hubAsOf - c.collectedAt) / HOUR) } });
    });
    // Agent 動態少畫了 Muse（2026-12-23）：12/22 14:35 起 Muse 超過 30 個時，固定 40 個節點的快照上限讓收集工具每輪拿掉幾個
    // Muse，只寫在 Mac 的收集紀錄裡，地圖、總覽人數與總電量都少算了，直到 Hank 自己看出來。上限改成跟著 agent 數量增加後，
    // 只有超過中樞能收的最多 agent 數才會拿掉，那時快照帶 left.agents（拿掉幾個），這裡一定發警示。
    const agentsSrc = collectors.agents, agentsLeft = agentsSrc && agentsSrc.agents && agentsSrc.agents.left;
    if (agentsLeft && agentsLeft.agents > 0) add('agents-left', 'warn', 'Agent 動態少畫了 ' + agentsLeft.agents + ' 個 Muse',
      '這一份快照超過中樞能收的 agent 數上限，收集工具把這 ' + agentsLeft.agents + ' 個 Muse 拿掉才送上來；地圖、總覽人數和總電量都少算了他們。總指揮節點的「快照放不下，沒送上來的」列出是誰。',
      { rule: 'Agent 動態少畫了 Muse', go: 'agents', since: agentsSrc.collectedAt || null, source: 'Agent 動態（agents 收集來源）',
        basis: { left: agentsLeft.agents, nodes: (agentsSrc.agents.nodes || []).length, collectedAt: agentsSrc.collectedAt || null } });
    // 拾光每個帳號的上傳額度與被拒收（伺服器 1.0.126 起；收集工具每小時匯入一次）
    const th = (D.latest.facts || {})[TIMEHUT] || {}, thKeys = Object.keys(th).filter(k => /^thUser[a-f0-9]{10}$/.test(k) && th[k] && th[k].v === 1).sort();
    // LINE 收件的等待時間用這次讀數的時間（thUsersMeta.asOf）算，不用現在：收集停了，等待時間不會一直往上加而誤報
    const thAsOf = Math.min(hubAsOf, Date.parse((th.thUsersMeta && th.thUsersMeta.asOf) || '') || hubAsOf), lines = {}, blockedAccounts = {};
    thKeys.forEach(k => { const l = lineState(th[k], thAsOf); if (l) lines[k] = l; });
    const stuckAccounts = Object.keys(lines).filter(k => lines[k].stuck).length;
    Object.keys(lines).forEach(k => lines[k].blocked.forEach(b => { blockedAccounts[b[0]] = (blockedAccounts[b[0]] || 0) + 1; }));
    thKeys.forEach(k => {
      const u = th[k], ref = k.slice(6), name = u.name || '（沒有暱稱）', q = u.quota, rf = u.refusals;
      const codes = ((rf && rf.codes) || []).filter(c => Array.isArray(c) && typeof c[0] === 'string'), recent = codes.filter(c => c[3] && hubAsOf - c[3] < 2 * HOUR);
      const full = recent.filter(c => D.refusalKind(c[0]) === 'full');
      if (q && q.limit) {
        const used = (q.stored || 0) + (q.pendingBytes || 0), ratio = Math.max(used / q.limit, q.limitItems ? ((q.items || 0) + (q.pending || 0)) / q.limitItems : 0);
        if (ratio >= 0.9 || full.length) add('th-full-' + ref, ratio >= 1 || full.length ? 'crit' : 'warn', full.length ? name + ' 的拾光帳號已滿，上傳被拒收' : name + ' 的拾光雲端空間用了 ' + Math.floor(ratio * 100) + '%',
          '已用 ' + gbText(used) + '，上限 ' + gbText(q.limit) + '；照片 ' + ((q.items || 0) + (q.pending || 0)) + '／' + (q.limitItems || '—') + ' 張。滿了之後這個帳號的新照片一律不收，要放寬每帳號上限（後端 account-upload-admissions.js）或請用戶清理。',
          { rule: RULES[16][0], app: TIMEHUT, since: full.length ? Math.max(...full.map(c => c[3])) : null, source: '時光相簿伺服器 /api/internal/admin-stats（uploadQuota，收集工具每小時匯入）',
            basis: { user: ref, usedBytes: used, limitBytes: q.limit, items: (q.items || 0) + (q.pending || 0), limitItems: q.limitItems || null, ratio: Math.round(ratio * 1000) / 1000, refusedFull: full.map(c => c[0]) } });
      } else if (full.length) add('th-full-' + ref, 'crit', name + ' 的拾光帳號已滿，上傳被拒收', '伺服器拒收的原因是「' + D.refusalText(full[0][0]) + '」。', { rule: RULES[16][0], app: TIMEHUT, since: Math.max(...full.map(c => c[3])),
        source: '時光相簿伺服器 /api/internal/admin-stats（uploadRefusals）', basis: { user: ref, refusedFull: full.map(c => c[0]) } });
      const stuck = recent.filter(c => D.refusalKind(c[0]) === 'stuck'), wait = codes.filter(c => D.refusalKind(c[0]) === 'wait'), today = (rf && rf.today && rf.today.count) || 0;
      const waitRecent = recent.some(c => D.refusalKind(c[0]) === 'wait');
      if (stuck.length || (waitRecent && today > 20)) {
        const top = (stuck.length ? stuck : wait).slice().sort((a, b) => b[1] - a[1])[0];
        add('th-refused-' + ref, 'warn', name + ' 的上傳被伺服器拒收：' + D.refusalText(top[0]),
          (stuck.length ? '這類原因同一筆重送也不會過，要看是哪一筆、為什麼；' : '伺服器忙這類暫時原因，稍後再傳就會過，但現行 App 不會自己重試、會顯示「上傳沒完成」；') + '近 7 天被拒 ' + ((rf.week && rf.week.count) || 0) + ' 次，今天 ' + today + ' 次。伺服器日誌搜尋 [upload-refusal] ' + top[0] + ' account=' + ref + '。',
          { rule: RULES[17][0], app: TIMEHUT, since: top[3] || null, code: top[0], source: '時光相簿伺服器 /api/internal/admin-stats（uploadRefusals，收集工具每小時匯入）',
            basis: { user: ref, today, week: (rf.week && rf.week.count) || 0, recentCodes: recent.map(c => ({ code: c[0], kind: D.refusalKind(c[0]), count7d: c[1], lastAt: c[3] })) } });
      }
      // LINE 收件卡住（還在等，但超過 1 小時沒往下走）與無法處理（停在 blocked，不會自己往下走）
      const l = lines[k];
      if (!l) return;
      const lineSource = '時光相簿伺服器 /api/internal/admin-stats（line.stages／reasons／oldestWaitingAt，收集工具每小時匯入）';
      if (l.stuck) {
        const others = stuckAccounts - 1, stages = l.waitingStages.slice().sort((a, b) => b[1] - a[1]);
        add('th-line-stuck-' + ref, l.age >= 6 * HOUR ? 'crit' : 'warn', name + ' 的 LINE 收件卡住：' + l.waiting + ' 張等了 ' + durText(l.age),
          '有 ' + l.waiting + ' 張 LINE 照片還在收件流程裡（' + stages.map(x => LINE_WAITING[x[0]] + ' ' + x[1]).join('、') + '），最久的一張從 ' + at(l.oldest) + ' 等到讀數時間 ' + at(thAsOf) +
          '。超過 1 小時沒往下走，多半是辨識 worker 或伺服器的收件流程停了' + (others > 0 ? '；另有 ' + others + ' 個帳號也卡住，比較像是整個流程停了' : '') + '。先看即時監控的拾光人物比對 worker，再看伺服器日誌。',
          { rule: RULES[18][0], app: TIMEHUT, since: l.oldest, go: 'live', source: lineSource,
            basis: { user: ref, waiting: l.waiting, waitingStages: Object.fromEntries(l.waitingStages), oldestWaitingAt: l.oldest, readAt: thAsOf, waitedMinutes: Math.floor(l.age / MIN),
              accountsStuck: stuckAccounts, reasons: l.reasons } });
      }
      l.blocked.forEach(b => {
        const code = b[0], kind = code === 'BLOCKED' ? 'unknown' : D.lineBlockedKind(code), others = blockedAccounts[code] - 1;
        add('th-line-blocked-' + ref, 'warn', name + ' 的 LINE 照片無法處理：' + D.lineBlockedText(code),
          '有 ' + b[1] + ' 張 LINE 照片停在這裡，不會自己往下走、也不會進相簿。' + LINE_BLOCKED_WHY[kind] +
          (others > 0 ? '另有 ' + others + ' 個帳號也是同樣原因，比較像是流程壞了。' : '') + (l.processed ? '這個帳號之前有 ' + l.processed + ' 張 LINE 照片處理完。' : ''),
          { rule: RULES[19][0], app: TIMEHUT, code, source: lineSource,
            basis: { user: ref, reason: code, kind, count: b[1], blocked: l.blockedTotal, received: l.received, processedBefore: l.processed, accountsSameReason: blockedAccounts[code],
              lastReceivedAt: l.lastReceivedAt, readAt: thAsOf, reasons: l.reasons } });
      });
      l.failed.forEach(f => {
        const code = f[0], kind = code === 'FAILED' ? 'unknown' : D.lineFailedKind(code);
        add('th-line-failed-' + ref, 'warn', name + ' 的 LINE 照片處理失敗：' + D.lineFailedText(code),
          '有 ' + f[1] + ' 張 LINE 照片停在「失敗」，不會自己往下走、也不會進相簿。' + LINE_FAILED_WHY[kind] + (l.processed ? '這個帳號有 ' + l.processed + ' 張 LINE 照片處理完。' : ''),
          { rule: RULES[20][0], app: TIMEHUT, code, source: lineSource,
            basis: { user: ref, reason: code, kind, count: f[1], failed: l.failedTotal, received: l.received, processedBefore: l.processed, lastReceivedAt: l.lastReceivedAt, readAt: thAsOf, reasons: l.reasons } });
      });
    });
    applyInbox(out);
    // 警示直接掛圖（12/21 Hank #350）：每則警示帶自己的圖；連到急件 note 的待裁決警示也帶那則 note 的圖
    const images = (D.inbox && D.inbox.alertImages) || {}, videos = (D.inbox && D.inbox.alertVideos) || {};
    out.forEach(a => {
      const esc = a.decision && a.decision.meta && a.decision.meta.escalationRef;
      a.images = (images[a.ref] || []).concat(esc && esc !== a.ref ? images[esc] || [] : []);
      a.videos = videos[a.ref] || [];
    });
    D.ALERTS = foldMuted(out);
    // 確認（Hank 2026-11-13）：存在伺服器，依通知 ID；附上他寫的對策。確認過的不再算觸發中，側邊欄的點也跟著消失
    const acks = {};
    ((D.inbox && D.inbox.acks) || []).forEach(k => { if (k && k.ref) acks[k.ref] = k; });
    D.ALERTS.forEach(a => { const k = acks[a.ref]; a.ack = k ? { at: k.at || null, plan: k.plan || null, planAt: k.planAt || null, ask: k.ask || null, choice: k.choice || null } : null; });
    // 他回過、已經處理完的（近 24 小時）：處理完警示就不見了，寫一行幾點處理完，他才不用再催一次
    const active = {}, noteOf = {}; D.ALERTS.forEach(a => { active[a.ref] = true; }); ((D.inbox && D.inbox.notes) || []).forEach(n => { if (n && n.ref) noteOf[n.ref] = n; });
    D.ANSWERED = Object.keys(acks).map(ref => ({ k: acks[ref], n: noteOf[ref] })).filter(x => x.k.plan && !active[x.k.ref] && x.n && x.n.state === 'done' && D.T0 - x.n.updatedAt < 24 * HOUR)
      .map(x => ({ ref: x.k.ref, title: bareTitle(x.k.title || x.n.title || x.k.ref), plan: x.k.plan, choice: x.k.choice || null, planAt: x.k.planAt || null, doneAt: x.n.updatedAt, note: x.n.note || '' })).sort((a, b) => b.doneAt - a.doneAt);
  }
  D.ANSWERED = [];
  D.isAcked = a => !!(a && a.ack);
  // 真的在等 Hank 回的：要他處理、他還沒回、也不是值班或 Mac 在做的
  D.doing = a => !!(a && a.ack && a.triage && a.triage.state === 'human' && !D.needsHank(a));   // 他回過或看過、還沒結案：有人在做，不是在等他
  D.bareTitle = t => bareTitle(t);
  // 警示頁兩區：要他回的、其他還開著的。按過確認不算結案，照樣列；加上已略過的，一定等於開著的件數
  //   已略過的提醒沒有人在做，自己一行，不算進「Mac 在處理」
  //   「讓你知道」的（已經補好、不用回）自己一區；他寫了話就不是告知了，回到「在處理」那區，才有人接
  D.fyi = a => !!(a && a.triage && a.triage.fyi && !(a.ack && a.ack.plan));
  D.alertZones = list => ({ yours: list.filter(D.needsHank), fyi: list.filter(D.fyi), rest: list.filter(a => !D.needsHank(a) && !D.fyi(a) && !a.muted), muted: list.filter(a => !D.needsHank(a) && !!a.muted) });
  //   要他選的題目，只按「確認」沒寫答案＝還沒選，留在他那一區，不然那題就沒人追了
  D.unpicked = a => !!(a && a.ack && !a.ack.plan && ASKS_RE.test(a.ask || ''));
  D.needsHank = a => !!a && !!a.triage && a.triage.state === 'human' && !a.triage.working && (!a.ack || D.unpicked(a));
  // 以後略過類似警告（Hank 2026-11-13）：同一類（同一個 id）的警示合併成一則資訊；沒有成員時也留著，才能取消略過
  D.muteKey = a => a.id;
  D.mutable = a => !!a && !/^(human|fyi|muted|feedback-(eclaw|fraud|beta|timehut-app|timehut-line|discord|stray-map-web))$/.test(a.id);
  function foldMuted(list) {
    const mutes = (D.inbox && D.inbox.mutes) || [];
    if (!mutes.length) return list;
    const byType = {};
    mutes.forEach(m => { byType[m.type] = m; });
    const kept = [], groups = {};
    list.forEach(a => { if (byType[D.muteKey(a)] && D.mutable(a)) (groups[D.muteKey(a)] = groups[D.muteKey(a)] || []).push(a); else kept.push(a); });
    mutes.forEach(m => {
      const members = groups[m.type] || [], apps = [];
      members.forEach(a => [a.app].concat(a.apps || []).forEach(k => { if (k && apps.indexOf(k) < 0) apps.push(k); }));
      const first = members.reduce((t, a) => (a.since && (!t || a.since < t) ? a.since : t), null);
      kept.push({ id: 'muted', sev: 'info', title: '已略過：' + m.label + '（目前 ' + members.length + ' 件）',
        detail: members.length ? '這一類不再個別提醒，合併在這裡。' : '目前沒有這一類的警示；之後出現也會收在這裡。',
        rule: RULES[15][0], app: apps.length === 1 ? apps[0] : null, apps: apps.length > 1 ? apps : null, since: first || m.at || null, go: null,
        ref: 'muted-' + String(m.type).replace(/[^A-Za-z0-9._-]/g, '_'), source: '你按的「以後略過類似警告」', triage: null, quote: null, ask: null,
        muted: { type: m.type, label: m.label, at: m.at || null, members: members.map(a => ({ ref: a.ref, title: a.title, detail: a.detail, since: a.since || null, triage: a.triage || null })) },
        basis: { type: m.type, count: members.length, members: members.map(a => a.ref), mutedAt: m.at || null } });
    });
    return kept;
  }
  // 這款 APP 的警示（側邊欄的紅點／黃點就是它們）
  D.alertsFor = a => D.ALERTS.filter(x => x.app === a.key || (x.apps && x.apps.indexOf(a.key) >= 0));
  async function send(method, url, body) {
    const res = await fetch(url, { method: method, credentials: 'same-origin', cache: 'no-store', headers: Object.assign({ Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
    if (!res.ok) { const e = new Error('HTTP ' + res.status); e.status = res.status; throw e; }
    return res.json();
  }
  D.ack = (ref, title, plan) => send('POST', API + '/acks', Object.assign({ ref: ref, title: title }, plan ? { plan: plan } : {}));
  D.unack = ref => send('DELETE', API + '/acks/' + encodeURIComponent(ref));
  D.decisionReply = (id, answer) => send('POST', API + '/decisions/' + encodeURIComponent(id) + '/reply', { answer: answer });
  D.mute = (type, label, sampleRef) => send('POST', API + '/mutes', { type: type, label: label, sampleRef: sampleRef });
  D.unmute = type => send('DELETE', API + '/mutes/' + encodeURIComponent(type));
  // 畫面上的順序：要 Hank 處理的排最前面，接著是嚴重、警告、資訊；同一級維持算出來的順序
  D.byUrgency = list => {
    const rank = a => (a.triage && a.triage.state === 'human' && !a.triage.working ? 0 : a.sev === 'crit' ? 1 : a.sev === 'warn' ? 2 : 3);
    return list.map((a, i) => [a, i]).sort((x, y) => rank(x[0]) - rank(y[0]) || x[1] - y[1]).map(x => x[0]);
  };
  // ---- 問題回饋與排程判斷（Hank 2026-11-13）-------------------------------------
  // 每則近 30 天的回報都是一則警示，直到警示處理排程把它結案；排程對任何一則警示的判斷都附在那則警示上：
  // auto＝排程處理中或會自己恢復；human＝只有 Hank 能處理（升成嚴重，寫明要他做什麼）；done＝排程已結案。
  const FB_SOURCE = { eclaw: 'APP 內回報', 'eclaw-health': '被動健康檢查', fraud: 'APP 內回報', beta: '作品集內測回饋', 'timehut-app': 'APP 內回報', 'timehut-line': 'LINE 問題回饋', 'stray-map-web': '網頁回饋', discord: 'Discord 問題回報', 'parent-web': '家長頁意見回饋' };
  const FB_CATEGORY = { bug: '錯誤', feature: '建議', question: '問題', operation: '操作', rules: '規則', dialogue: '對話', art: '美術', balance: '平衡', other: '其他',
    upload: '照片／影片上傳', line: 'LINE 自動收件', person: '人物辨識', app: 'APP 操作或畫面', account: '帳號與登入', health: '實體自我修復失敗' };
  D.TRIAGE = { auto: '排程處理中', human: '需要你處理', done: '排程已結案' };
  const excerpt = (t, n) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
  // 12/21 Hank（急件 3333）：「以後任何警示正在被處理, 必須要馬上標註"正在處理中", 請 Hank 知悉即可」：
  //   處理的人在標題或說明最前面寫「正在處理中」→ 標題改「正在處理中：」、標籤「正在處理中」、降成警告，不算要 Hank 處理
  const WORKING_RE = /^\s*正在處理中/;
  const workingOf = n => !!(n && n.state !== 'done' && (WORKING_RE.test(n.title || '') || WORKING_RE.test(n.note || '')));
  // 標題自己已經寫了「需要你處理」就不再加一次（2026-12-28：警示變成「需要你處理：需要你處理：…」）
  const bareTitle = t => String(t).replace(/^(?:\s*(?:需要你處理|正在處理中|Mac 處理中)\s*[：:｜|]\s*)+/, '').replace(/^\s*正在處理中\s*/, '');
  const withNeed = t => '需要你處理：' + bareTitle(t);
  // 標題開頭寫「值班處理：」或「Mac 處理：」＝不是 Hank 的事（2026-12-28 看板 #1284）：不加「需要你處理」、降成警告、不算要 Hank 處理
  // 12/29：交 Mac 的急件標題寫「需要你處理」，Hank 在手機上回了兩則「Mac 去處理」→ 急件（human-commander-escalate-N）和
  //   「要做的事」寫「你不用做什麼」的，不管誰開的，一律「Mac 處理中：」；真的要他選的由 Mac 另開一則
  const ESC_RE = /^human-commander-escalate-/, NO_NEED_RE = /^\s*(?:你|Hank)?\s*(?:不用|不必|不需要)\s*(?:你|Hank)?\s*(?:做|處理|管|回)/, ASKS_RE = /請(?:選|回)|回「|要不要|[？?]/;
  const macOf = n => !!(n && n.state === 'human' && (ESC_RE.test(n.ref || '') || (NO_NEED_RE.test(n.ask || '') && !ASKS_RE.test(n.ask || ''))));
  // 「讓你知道」（2026-12-29 Hank #636「自己補上發警示讓我知道你有做」，看板 #1337）：標題開頭寫「已補上：」或「讓你知道：」＝事情做完了，
  //   不加「需要你處理」、等級是資訊、不算要他回、滿 24 小時自動收起。內容其實在問他（請選、要不要、？）就不算，照樣列在要他回的
  const FYI_RE = /^\s*(?:需要你處理\s*[：:｜|]\s*)?(已補上|讓你知道)\s*[：:｜|]\s*/, FYI_MS = 24 * HOUR;
  const fyiOf = n => !!(n && n.state === 'human' && FYI_RE.test(n.title || '') && !ESC_RE.test(n.ref || '') && !workingOf(n) && !ASKS_RE.test(String(n.ask || '').replace(/https?:\/\/\S+/g, '')));
  const dutyOf = n => {
    if (!n || n.state !== 'human' || fyiOf(n)) return null;
    if (ESC_RE.test(n.ref || '')) return 'Mac 處理中';
    if (workingOf(n)) return null;
    const m = /^\s*(值班|Mac)\s*處理\s*[：:｜|]/.exec(n.title || ''); if (m) return m[1] === 'Mac' ? 'Mac 處理' : '值班處理';
    return macOf(n) ? 'Mac 處理中' : /^\s*值班\s*[：:]/.test(n.ask || '') ? '值班處理' : null;
  };
  const notHank = n => workingOf(n) || fyiOf(n) || !!dutyOf(n);
  const humanTitle = (n, fallback) => { if (fyiOf(n)) return n.title.replace(FYI_RE, '$1：'); const t = n.title || fallback, duty = dutyOf(n); return duty ? (/^\s*(?:值班|Mac)\s*處理\s*[：:｜|]/.test(t) ? String(t).trim() : duty + '：' + bareTitle(t)) : workingOf(n) ? '正在處理中：' + bareTitle(t) : withNeed(t); };
  const triageOf = n => (n ? { state: n.state, label: workingOf(n) ? '正在處理中' : fyiOf(n) ? '讓你知道' : dutyOf(n) || D.TRIAGE[n.state], working: notHank(n), ...(fyiOf(n) ? { fyi: true } : {}), note: n.note, ask: n.ask || null, ...(n.options ? { options: n.options } : {}), by: n.by || null, at: n.updatedAt || null } : null);
  function applyInbox(out) {
    const inbox = D.inbox || { feedback: [], notes: [] }, notes = {};
    // 看板 #119: 待 Hank 裁決事項一律上警示，附卡號連結與等待時間；已裁決的不再觸發。
    // 看板 #120: 交 Mac 急件同一管道上警示，標題/規則寫明等 Mac，逾時升級文字由後端 present 帶入。
    (inbox.decisions || []).forEach(d => {
      if (!d || d.status !== 'open') return;
      const mac = d.kind === 'mac-escalation';
      const byMac = mac || d.kind === 'protected-pr';
      out.push({ id: 'decision-' + d.id, sev: byMac ? 'warn' : 'crit', title: byMac ? 'Mac 處理中：' + bareTitle(d.title) : '待 Hank 裁決：' + d.title,
        detail: d.question + (d.options ? ' ' + d.options : '') + (d.escalation ? ' ' + d.escalation : '') + '（看板 #' + d.taskId + '）',
        quote: null, ask: d.question, triage: { state: 'human', label: byMac ? 'Mac 處理中' : D.TRIAGE.human, working: byMac, note: mac
          ? 'Mac 狀態會同步回看板 #' + d.taskId + '；Hank 在此留言會鏈結回卡，警示等 Mac 處理完自動關閉。'
          : '在這則警示直接留言回答，回答會鏈結回看板 #' + d.taskId + '。', ask: d.question, by: d.createdBy || null, at: d.updatedAt || d.createdAt || null },
        rule: mac ? '交 Mac 急件' : '待 Hank 裁決', app: null, apps: null, since: d.createdAt || null, go: 'tasks-' + d.taskId,
        ref: 'decision-' + d.id, source: (mac ? '交 Mac 急件警示（看板 #' : '待裁決警示（看板 #') + d.taskId + '）', decision: d,
        basis: { decisionId: d.id, taskId: d.taskId, createdAt: d.createdAt || null } });
    });
    (inbox.notes || []).forEach(n => { if (n && n.ref) notes[n.ref] = n; });
    const used = {};
    // #120 一急件一警示：decision 已連結既有 human-commander-escalate note，該 note 不再另顯示一則。
    (inbox.decisions || []).forEach(d => { if (d && d.status === 'open' && d.meta && d.meta.escalationRef) used[d.meta.escalationRef] = true; });
    // 1. 排程的判斷附在已經算出來的警示上；需要 Hank 的那則升成嚴重，標題寫明
    out.forEach(a => {
      const n = notes[a.ref];
      if (!n) return;
      used[a.ref] = true;
      a.triage = triageOf(n);
      if (n.state === 'human') { a.sev = notHank(n) ? 'warn' : 'crit'; a.title = humanTitle(n, a.title); a.ask = n.ask; }
    });
    // 2. 每則回報一則警示；排程結案的不再顯示
    (inbox.feedback || []).forEach(f => {
      const n = notes[f.ref];
      if (n) used[f.ref] = true;
      if (n && n.state === 'done') return;
      const app = D.BYKEY[f.app], name = app ? app.short : f.app, cat = FB_CATEGORY[f.category] || (f.category && f.source !== 'beta' ? f.category : '');
      const what = (FB_SOURCE[f.source] || '問題回饋') + (cat ? '・' + cat : '') + (f.rating ? '・' + f.rating + ' 星' : '');
      const human = n && n.state === 'human';
      // #765 Hank #362：兒童 App 家長頁意見回饋一送出就是急件，未處理前 crit 即時跳警示通知值班，
      // 不等巡檢慢慢列 warn；值班 alert.working（正在處理中）降 warn、看過（auto）降 info、done 消失。
      // 警示含 App/分類/送出時間/回饋編號/查看位置；聯絡方式（reporter）不進警示任何欄位。
      const parentWeb = f.source === 'parent-web';
      const sev = human ? 'crit' : parentWeb && !n ? 'crit' : parentWeb && workingOf(n) ? 'warn' : n ? 'info' : 'warn';
      const atText = f.at ? new Date(f.at + TZ).toISOString().slice(0, 16).replace('T', ' ') : '';
      const parentDetail = '送出時間 ' + atText + '（Asia/Taipei）・回饋編號 ' + f.ref + '・查看位置：中樞警示頁本則（quote 為回饋原文）。' + (excerpt(f.text, 140) || '（沒有文字）');
      out.push({ id: 'feedback-' + f.source, sev: sev, title: (human ? withNeed(n.title || name + ' 的問題回饋') : parentWeb && !n ? '急件・新意見回饋：' + name + '・' + (cat || '未分類') : name + ' 問題回饋：' + what),
        detail: human ? n.ask : parentWeb ? parentDetail : excerpt(f.text, 140) || '（沒有文字）', quote: f.text || null, ask: human ? n.ask : null, triage: triageOf(n), rule: RULES[13][0], app: f.app, apps: null,
        since: f.at || null, go: null, ref: f.ref, source: '問題回饋（' + (FB_SOURCE[f.source] || f.source) + '）',
        basis: Object.assign({ source: f.source, category: f.category || null, version: f.version || null, channel: f.channel || null, rating: f.rating || null, hasImage: f.hasImage === true, receivedAt: f.at || null },
          f.entity ? { entity: f.entity, reports24h: f.count } : {}) });
    });
    // 3. 排程自己發的「需要你處理」，以及對應的警示已經消失但還沒結案的
    Object.keys(notes).forEach(ref => {
      const n = notes[ref];
      if (used[ref]) return;
      if (n.state === 'auto' && n.standalone && ref.startsWith('human-scam-report-')) {
        out.push({ id:'scam-report',sev:'info',title:'反詐紀錄：有新回報待審',detail:n.note,quote:null,ask:null,
          app:null,apps:null,since:n.createdAt||null,go:null,ref,source:'反詐紀錄',basis:{ref} });
        return;
      }
      if (n.state !== 'human') return;
      if (fyiOf(n)) {
        const said = (((D.inbox || {}).acks) || []).some(k => k && k.ref === ref && k.plan);
        if (!said && D.T0 - (n.updatedAt || n.createdAt || D.T0) >= FYI_MS) return;   // 他寫了話的留著，等人處理
        out.push({ id: 'fyi', sev: 'info', title: humanTitle(n, ref), detail: n.ask, ask: n.ask, quote: null, triage: triageOf(n), rule: '讓你知道',
          app: n.app || null, apps: null, since: n.createdAt || null, go: null, ref: ref, source: '警示處理排程',
          basis: { ref: ref, standalone: n.standalone === true, raisedAt: n.createdAt || null, updatedAt: n.updatedAt || null } });
        return;
      }
      out.push({ id: 'human', sev: notHank(n) ? 'warn' : 'crit', title: humanTitle(n, ref), detail: n.ask, ask: n.ask, quote: null, triage: triageOf(n), rule: RULES[14][0],
        app: n.app || null, apps: null, since: n.createdAt || null, go: null, ref: ref, source: '警示處理排程',
        basis: { ref: ref, standalone: n.standalone === true, raisedAt: n.createdAt || null, updatedAt: n.updatedAt || null } });
    });
  }
  D.RULES = RULES;
  D.computeAlerts = computeAlerts;
  // 發警示後讀回用（aihankapps-hub-raise.js）：這則 note 現在算不算「要你回的」，跟頁面同一套規則
  D.waitsForHank = (n, ack) => D.needsHank({ ask: n.ask, ack: ack || null, triage: triageOf(n) });
  // 側欄與列表上的狀態：有還沒確認的警示就顯示警示的等級，否則看有沒有公開上架
  D.appState = function (a) {
    let st = a.stage === 'dev' ? 'dev' : 'live';
    D.ALERTS.forEach(x => { if (!x.ack && (x.app === a.key || (x.apps && x.apps.indexOf(a.key) >= 0)) && (x.sev === 'crit' || (x.sev === 'warn' && st !== 'crit'))) st = x.sev; });
    return st;
  };
  // Claude 訂閱方案的用量（右上角的電池）：讀數由 Mac 送來，約每小時更新一次
  // Agent 動態快照（agents 來源，每小時由 Mac 送一次；共用渲染器 public/AiHankApps/shared/agents-constellation.js 畫）
  D.agents = function () {
    const c = ((D.sources.imports && D.sources.imports.collectors) || {}).agents;
    return c && c.agents ? { snapshot: c.agents, collectedAt: c.collectedAt, importedAt: c.importedAt, tasks: c.tasks || null, holder: c.holder !== undefined ? c.holder : null,
      // 總電量歷史序列（看板 #229）：/data 附帶的彙總序列，跟公開端點同一份；沒有就 null，畫面誠實標資料不足。
      batteryHistory: c.batteryHistory || null } : null;
  };
  D.quota = function () {
    const c = ((D.sources.imports && D.sources.imports.collectors) || {})['claude-usage'];
    if (!c || !c.quota || !Array.isArray(c.quota.windows) || !c.quota.windows.length) return null;
    return { plan: c.quota.plan || null, windows: c.quota.windows, at: c.collectedAt || null };
  };

  // 收集工具匯入的「目前數字」（玩家總數、近 7 天活躍…），依它給的順序
  D.facts = function (a) {
    const f = (D.latest.facts || {})[a.key] || {};
    return Object.keys(f).filter(k => k !== 'retention' && f[k] && typeof f[k].label === 'string').map(k => Object.assign({ key: k }, f[k])).sort((x, y) => (x.order || 50) - (y.order || 50));
  };
  // 每週註冊的那一批人，之後第 N 天還有多少比例回來
  D.retention = function (a) {
    const r = ((D.latest.facts || {})[a.key] || {}).retention;
    return r && Array.isArray(r.cohorts) && r.cohorts.length ? r : null;
  };
  D.serviceFor = a => D.services.filter(svc => svc.apps.indexOf(a.key) >= 0);
  D.infraFor = a => D.infra.filter(row => (row.apps || []).indexOf(a.key) >= 0);

  // ---- 資料來源一覽 --------------------------------------------------------------
  D.sourceRows = function () {
    const s = D.sources, o = D.ops, iso = i => { const d = new Date(dayT(i) + TZ); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate(); };
    const state = id => (s[id] ? (s[id].ok ? 'ok' : 'crit') : 'crit');
    const st = s.store || {}, storeEnds = st.ends ? [['Google', st.ends.googleInstalls], ['Apple', st.ends.appleDownloads], ['AdMob', st.ends.admobRevenue]].filter(e => e[1]).map(e => e[0] + ' 到 ' + iso(idxOfIso(e[1]))).join('、') : '';
    const opsSeen = Date.parse(o.updatedAt.latestStatus || '') || null, collectors = (s.imports && s.imports.collectors) || {};
    return [
      { name: '商店報表', gives: 'Google Play 安裝、App Store 首次下載、AdMob 收入、當機事件、評分', cover: '有上架的 APP', freq: '每天產生一次', last: Date.parse(st.generatedAt || '') || null, state: state('store'), note: storeEnds || '—' },
      { name: '作品集流量', gives: '作品集瀏覽、介紹頁瀏覽、商店點擊', cover: '全部 APP', freq: '即時累計', last: s.traffic && s.traffic.ok ? D.T0 : null, state: state('traffic'), note: s.traffic && s.traffic.startedAt ? '自 ' + iso(idxOfIso(s.traffic.startedAt)) + ' 起' : '—' },
      { name: '作品集互動', gives: '按讚、留言、內測回饋', cover: '全部 APP', freq: '即時累計', last: s.community && s.community.ok ? D.T0 : null, state: state('community'), note: '只統計數量，不含內容' },
      { name: 'EClaw 帳號', gives: '帳號數、每日新註冊、裝置與實體數', cover: 'EClawbot', freq: '即時', last: s.eclaw && s.eclaw.ok ? D.T0 : null, state: state('eclaw'), note: '裝置與實體數不含測試裝置' },
      { name: 'EClaw 對話', gives: '每日訊息數、活躍裝置', cover: 'EClawbot', freq: '每 10 分鐘重新統計', last: s.eclawChat && s.eclawChat.ok ? s.eclawChat.readAt : null, state: state('eclawChat'), note: s.eclawChat && s.eclawChat.since ? '自 ' + iso(idxOfIso(s.eclawChat.since)) + ' 起' : '—' },
      { name: '夢話夥伴後台', gives: '對話回合、活躍裝置、廣告獎勵次數', cover: '夢話夥伴', freq: '即時', last: s.dreambuddy && s.dreambuddy.ok ? D.T0 : null, state: state('dreambuddy'), note: s.dreambuddy && s.dreambuddy.startedAt ? '自 ' + iso(idxOfIso(s.dreambuddy.startedAt)) + ' 起' : '還沒有紀錄' },
      { name: '問題回饋', gives: 'APP 內送出的問題回饋件數', cover: '詐騙帝國', freq: '即時', last: s.feedback && s.feedback.ok ? D.T0 : null, state: state('feedback'), note: '只統計數量，不含內容' },
      { name: '問題回饋與排程判斷', gives: '近 30 天每一則問題回饋的內容（每則一個警示），以及警示處理排程對每則警示的判斷', cover: 'EClawbot、詐騙帝國、作品集內測回饋（全部 APP）、拾光AI雲端相簿（APP 內與 LINE，由排程匯入）',
        freq: '即時；拾光的回報每 15 分鐘匯入', last: s.inbox && s.inbox.ok ? D.T0 : null, state: state('inbox'),
        note: s.inbox && s.inbox.partial && s.inbox.partial.length ? '讀不到：' + s.inbox.partial.join('、') : '只有管理者看得到回報內容' },
      { name: '營運數據', gives: 'AI worker 的 CPU、記憶體、完成件數；Wishlist 上架數、公開可見數、聊聊待問', cover: 'Wishlist.ai、時光相簿、夢話夥伴', freq: '每 5 到 30 分鐘', last: opsSeen, state: o.ok ? 'ok' : 'crit', note: '與公開的「營運數據」頁同一份資料' },
      { name: 'EClaw 付款', gives: '刷卡成功與儲值付款的筆數與金額', cover: 'EClawbot', freq: '即時', last: s.eclawPayments && s.eclawPayments.ok ? D.T0 : null, state: state('eclawPayments'), note: '不含失敗與已退款' },
      { name: '兒童 App 遊玩量', gives: '國小認字寫字與ㄅㄆㄇ的遊玩量、完成量、回訪量（匿名事件 #383 的每日彙總）', cover: '國小認字寫字、ㄅㄆㄇ', freq: '即時', last: s.kidsEvents && s.kidsEvents.ok ? D.T0 : null, state: state('kidsEvents'), note: s.kidsEvents && s.kidsEvents.startedAt ? '自 ' + iso(idxOfIso(s.kidsEvents.startedAt)) + ' 起' : '還沒有紀錄' },
      { name: '後台服務檢查', gives: '每個後台有沒有回應、回應時間、可用率', cover: D.services.length + ' 個後台服務', freq: '每分鐘（會睡眠的遊戲後台每 6 小時）', last: D.services.reduce((m, svc) => Math.max(m, (svc.now && svc.now.at) || 0), 0) || null, state: state('services'), note: '由 EClaw 主站去問各後台公開的健康檢查網址' }
    ].concat(Object.keys(COLLECTORS).map(id => {
      const c = collectors[id], stale = c && D.T0 - c.collectedAt > 36 * HOUR;
      return { name: COLLECTORS[id][0], gives: COLLECTORS[id][2] || '新用戶、每日活躍、對局、內購筆數、信箱、留存', cover: COLLECTORS[id][1], freq: id === 'railway' || id === 'wishlist-users' || id === 'wishlist-relay' || id === 'claude-usage' || id === 'agents' ? '每小時' : id === 'feedback-discord' ? '每 2 分鐘' : id.indexOf('feedback-') === 0 ? '每 15 分鐘' : '每天 06:20', last: c ? c.collectedAt : null,
        state: !s.imports || !s.imports.ok ? 'crit' : !c ? 'none' : stale ? 'warn' : 'ok', note: !c ? '還沒有匯入過' : stale ? '超過一天沒更新；收集工具在這台 Mac 上執行' : ((c.notes || [])[0] || COLLECTORS[id][3] || '只匯入彙總數字，不含任何帳號或內容') };
    })).concat([
      { name: '其他 APP 的使用紀錄', gives: '活躍用戶、留存', cover: '沒有自己伺服器的 APP', freq: '—', last: null, state: 'none', note: '這些 APP 不會回報使用情況，要在 APP 裡加上回報再發新版才會有' },
      { name: '商店的內購金額', gives: 'Google Play 與 App Store 的實際銷售金額', cover: '有內購的 APP', freq: '—', last: null, state: 'none', note: '商店報表目前只收廣告收入；遊戲後台只記內購筆數' }
    ]);
  };

  global.HubData = D;
})(window);
