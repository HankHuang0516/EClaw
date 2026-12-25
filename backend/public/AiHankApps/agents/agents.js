/* 公開版 Agent 動態（看板 #197）：跟中樞同一張圖、同一份渲染框架。
   這一頁只是一個載入器：讀公開端點（遮蔽過的任務流在內），把答案轉成共用渲染器要的形狀，
   交給 backend/public/AiHankApps/shared/agents-constellation.js（window.HubAgents）畫。
   中樞頁載入的是同一份檔案：版面、節點／連線／總覽／任務流區塊與位置由同一套程式算。
   讀取：/api/aihankapps/agents/public，一分鐘最多一次；分頁看不到時不讀，回到畫面、離上次超過一分鐘才讀。 */
(function (window, document) {
  'use strict';

  const API = '/api/aihankapps/agents/public';
  const GAP = 60000, TICK = 15000;

  // 公開答案 → 共用渲染器要的形狀（跟 HubData.agents() 回的一樣）：
  // 節點 label＝公開名稱，comm.perHour＝公開 perHour；work.donePerHour＝公開的整數每小時完成數（小衛星顆數），
  // tier＝球體大小檔（頂層欄位；沒有時渲染器預設中檔）；事件 node＝who 或 to（誰的動態就掛誰身上）；
  // 任務流照端點給的遮蔽版原樣過（不拆、不改，卡號是亂碼 key）。
  function adapt(body) {
    const b = body || {};
    const nodes = (b.nodes || []).map(n => {
      const node = { id: n.id, kind: n.kind, label: n.name, status: n.status };
      if (n.perHour != null) node.comm = { perHour: n.perHour };
      if (n.donePerHour != null) node.work = { donePerHour: n.donePerHour };
      if (n.tier != null) node.tier = n.tier;
      return node;
    });
    const links = (b.links || []).map(l => ({ from: l.from, to: l.to, kind: l.kind, perHour: l.perHour }));
    const events = (b.events || []).map(e => ({ at: e.at, node: e.who || e.to || null, kind: e.kind, text: e.text }));
    // 過半讀不到時，端點給的是上一份讀得到的數字和它的時間：照中樞快照的形狀交給共用渲染器。
    const o = b.overview || {}, lastRead = o.asOf ? { asOf: o.asOf, working: o.working, waiting: o.waiting, stuck: o.stuck } : undefined;
    return { snapshot: { v: 1, asOf: b.asOf, nodes, links, events, ...(lastRead ? { lastRead } : {}) },
      tasks: b.tasks || { visible: true, items: [] }, holder: b.holder || null,
      // 總電量（看板 #199）：後端彙總的總%與計數原樣過（個別用量不在公開答案裡）。
      battery: b.battery || null, importedAt: null };
  }

  // ---- 讀取與更新 ---------------------------------------------------------------------------------------------
  function start(opts) {
    const o = opts || {};
    const fetchImpl = o.fetch || window.fetch.bind(window), now = o.now || Date.now, every = o.setInterval || window.setInterval.bind(window);
    const $ = id => document.getElementById(id);
    const els = { mount: $('pa-agents'), status: $('pa-status') };
    let data = null, last = -Infinity, busy = false, failed = false, dispose = null;
    const hidden = () => document.visibilityState === 'hidden';
    function showStatus() {
      if (!els.status) return;
      els.status.textContent = failed && !data ? '讀不到 Agent 動態，稍後重讀'
        : !data ? '讀取中…' : failed ? '連不上，稍後重讀（顯示的是上一次讀到的）' : '';
    }
    function render() {
      showStatus();
      if (!data || !els.mount) return;
      if (!window.HubAgents || typeof window.HubAgents.mount !== 'function') {
        els.status.textContent = '畫面沒有載入，請重新整理。';
        return;
      }
      if (dispose) { try { dispose(); } catch (_e) { /* 舊的掛載已不在 */ } dispose = null; }
      dispose = window.HubAgents.mount(els.mount, { data: adapt(data), mode: 'public' });
    }
    function load() {
      busy = true; last = now();
      return Promise.resolve().then(() => fetchImpl(API, { credentials: 'omit', headers: { Accept: 'application/json' } }))
        .then(r => (r && r.ok ? r.json() : Promise.reject(new Error('HTTP ' + (r && r.status)))))
        .then(body => { if (!body || body.success !== true || !Array.isArray(body.nodes)) throw new Error('BAD_BODY'); data = body; failed = false; render(); })
        .catch(() => { failed = true; showStatus(); })
        .then(() => { busy = false; });
    }
    // 每 15 秒看一次：看得到、離上次讀超過一分鐘才讀
    function tick() {
      if (hidden()) return null;
      if (!busy && now() - last >= GAP) return load();
      if (data) showStatus();
      return null;
    }
    document.addEventListener('visibilitychange', tick);
    every(tick, TICK);
    return { tick, first: tick() };
  }

  window.PublicAgents = { API, GAP, adapt, start };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => start()); else start();
})(window, document);
