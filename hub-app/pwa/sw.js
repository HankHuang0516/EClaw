/* global self caches clients fetch URL indexedDB */
// 中樞 service worker（看板卡 1420）
// 快取只限公開靜態殼：manifest 與圖示。登入、API、附件、裁決、私人資料一律不快取。
// Dot 必修 4：啟用時只清中樞自己前綴（aihankapps-hub-）的舊快取，同來源其他 App 的快取不碰。
// Dot 三項（2026-12-31 複審）：
// 2) 角標以當前已驗證登入世代（generation）為準：頁面以 /app/me 核實後
//    hub-badge-establish 建立世代；更新（頁面/push）世代或身分不符一律不套用，
//    登出/換帳號/撤銷清除世代後，延遲的舊世代更新也不套用。同世代內依
//    generatedAt 防晚到覆蓋；未知保留最後確認值，真 0 清除。
// 3) 私人角標狀態（身分/世代/待裁決數）存 IndexedDB 專用 store（登出清除），
//    不進 Cache Storage；Cache Storage 只留公開靜態殼。舊版 badge 快取啟用時刪除。
const CACHE_PREFIX = 'aihankapps-hub-';
const CACHE = CACHE_PREFIX + 'shell-v2';
const LEGACY_CACHES = ['hub-shell-v1', CACHE_PREFIX + 'badge-v1']; // 本 worker 舊版快取名（自己的），一併清掉
const PUBLIC_SHELL = [
  '/AiHankApps/hub/manifest.webmanifest',
  '/AiHankApps/hub/icons/hub-192.png',
  '/AiHankApps/hub/icons/hub-512.png',
  '/AiHankApps/hub/icons/hub-maskable-512.png',
  '/AiHankApps/hub/icons/hub-180.png',
];
const IDB_NAME = 'aihankapps-hub-private';
const IDB_STORE = 'badge-state';
const IDB_KEY = 'current';
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PUBLIC_SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks
      .filter((k) => (k.startsWith(CACHE_PREFIX) || LEGACY_CACHES.includes(k)) && k !== CACHE)
      .map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// ---- 私人角標狀態：IndexedDB 專用 store（無 IDB 時僅記憶體，伺服器為準）----
let memoryState = null;
function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbOp(mode, run) {
  const db = await idbOpen();
  try {
    return await new Promise((resolve, reject) => {
      const req = run(db.transaction(IDB_STORE, mode).objectStore(IDB_STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally { if (db.close) db.close(); }
}
const emptyState = () => ({ count: null, generatedAt: null, identity: null, generation: null });
async function readBadgeState() {
  if (memoryState) return memoryState;
  try {
    const s = await idbOp('readonly', (store) => store.get(IDB_KEY));
    memoryState = s && typeof s === 'object' ? {
      count: Number.isFinite(s.count) ? s.count : null,
      generatedAt: Number.isFinite(s.generatedAt) ? s.generatedAt : null,
      identity: typeof s.identity === 'string' ? s.identity : null,
      generation: typeof s.generation === 'string' ? s.generation : null,
    } : emptyState();
  } catch (_) { memoryState = emptyState(); }
  return memoryState;
}
async function writeBadgeState(state) {
  memoryState = state;
  try { await idbOp('readwrite', (store) => store.put(state, IDB_KEY)); } catch (_) { /* 僅記憶體 */ }
}
async function deleteBadgeState() {
  memoryState = emptyState();
  try { await idbOp('readwrite', (store) => store.delete(IDB_KEY)); } catch (_) { /* 僅記憶體 */ }
}
// 序列化角標操作，避免登出清除與在途更新交錯套用。
let badgeQueue = Promise.resolve();
const enqueueBadge = (fn) => { badgeQueue = badgeQueue.then(fn, fn); return badgeQueue; };
async function showBadge(count) {
  if (self.navigator && 'setAppBadge' in self.navigator) {
    if (count > 0) await self.navigator.setAppBadge(count);
    else if ('clearAppBadge' in self.navigator) await self.navigator.clearAppBadge();
  }
  if (count > 0) {
    await self.registration.showNotification('中樞', {
      body: `有 ${count} 件待裁決`, tag: 'hub-needs-hank', renotify: false,
      data: { url: '/AiHankApps/hub/#alerts' },
    });
  } else {
    const ns = await self.registration.getNotifications({ tag: 'hub-needs-hank' });
    ns.forEach((n) => n.close());
  }
}
// 建立當前已驗證登入世代（頁面核實 /app/me 後呼叫）。世代/身分變更即重置基準
// 並清除舊帳號角標顯示，等新世代計數同步；同世代重複建立不動現值。
async function establishBadge({ identity, generation }) {
  if (typeof identity !== 'string' || !identity || typeof generation !== 'string' || !generation) return readBadgeState();
  const prev = await readBadgeState();
  if (prev.identity === identity && prev.generation === generation) return prev;
  const next = { count: null, generatedAt: null, identity, generation };
  await writeBadgeState(next);
  await showBadge(0);
  return next;
}
// 角標更新入口：頁面 fetch badge-count 後 postMessage、push payload 也走這裡。
// 世代或身分與當前已驗證世代不符（舊世代/登出後延遲/換帳號前在途）一律不套用；
// 同世代晚到（generatedAt 較舊）不覆蓋，未知（count 非數字）保留。
async function applyBadge({ count, generatedAt, identity, generation }) {
  const prev = await readBadgeState();
  if (!prev.generation || generation !== prev.generation || identity !== prev.identity) return prev;
  if (!Number.isFinite(count) || count < 0) return prev; // 未知保留，不跳 0
  const gen = Number.isFinite(generatedAt) ? generatedAt : null;
  if (prev.generatedAt !== null && gen !== null && gen < prev.generatedAt) return prev; // 晚到不倒退
  const next = { count, generatedAt: gen !== null ? gen : prev.generatedAt,
    identity: prev.identity, generation: prev.generation };
  await writeBadgeState(next);
  await showBadge(count);
  return next;
}
async function clearBadge() {
  await deleteBadgeState(); // 登出清除私人狀態與世代，舊世代延遲更新不再套用
  await showBadge(0);
}
self.addEventListener('message', (e) => {
  const data = e.data || {};
  if (data.type === 'hub-badge-establish') e.waitUntil(enqueueBadge(() => establishBadge(data)));
  else if (data.type === 'hub-badge-apply') e.waitUntil(enqueueBadge(() => applyBadge(data)));
  else if (data.type === 'hub-badge-clear') e.waitUntil(enqueueBadge(() => clearBadge()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (PUBLIC_SHELL.includes(url.pathname)) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
    return;
  }
  // 中樞頁面導航走網路不快取；被導去登入頁或 401/403＝登出/撤銷/失權，同步清角標。
  if (e.request.mode === 'navigate' && url.pathname.startsWith('/AiHankApps/hub/')) {
    e.respondWith(fetch(e.request).then(async (res) => {
      const finalPath = (() => { try { return new URL(res.url || e.request.url).pathname; } catch (_) { return ''; } })();
      if (res.status === 401 || res.status === 403 || finalPath.endsWith('/AiHankApps/hub/login')) {
        await enqueueBadge(() => clearBadge()).catch(() => {});
      }
      return res;
    }));
  }
  // 其餘（API/附件/私人資料）一律走網路、不快取、不攔截
});
self.addEventListener('push', (e) => {
  // 推播只帶件數+generatedAt+identity+generation，不帶私人內容；
  // 世代不符（舊世代延遲推播）不套用，未知保留（applyBadge）。
  // 套用前先向伺服器核實當前登入世代（/app/me）：裝置已被撤銷/登出/換帳號
  // 時延遲推播不套用並清除；核實不到（斷線）不套用、保留最後確認值。
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (_) {}
  if (data.badgeClear) { e.waitUntil(enqueueBadge(() => clearBadge())); return; }
  e.waitUntil(enqueueBadge(async () => {
    let me = null;
    try {
      const r = await fetch('/api/aihankapps/hub/app/me', { credentials: 'same-origin', cache: 'no-store' });
      if (r.status === 401 || r.status === 403) { await clearBadge(); return; }
      if (!r.ok) return;
      me = await r.json().catch(() => null);
    } catch (_) { return; }
    if (!me || me.identity !== data.identity || me.generation !== data.generation) return;
    await establishBadge({ identity: me.identity, generation: me.generation });
    await applyBadge({ count: data.count, generatedAt: data.generatedAt,
      identity: data.identity, generation: data.generation });
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(clients.openWindow('/AiHankApps/hub/#alerts'));
});
