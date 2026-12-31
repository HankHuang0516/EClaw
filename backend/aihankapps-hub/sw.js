/* global self caches clients fetch URL Response */
// 中樞 service worker（看板卡 1420）
// 快取只限公開靜態殼：manifest 與圖示。登入、API、附件、裁決、私人資料一律不快取。
// Dot 必修 4：啟用時只清中樞自己前綴（aihankapps-hub-）的舊快取，同來源其他 App 的快取不碰。
// Dot 必修 3：角標依 generatedAt 防晚到覆蓋（狀態存中樞自己快取，worker 重啟不丟）；
// 未知/讀不到保留最後確認值，真 0/失權/登出才清除；換帳號（identity 不同）重置基準。
const CACHE_PREFIX = 'aihankapps-hub-';
const CACHE = CACHE_PREFIX + 'shell-v2';
const BADGE_CACHE = CACHE_PREFIX + 'badge-v1';
const LEGACY_CACHES = ['hub-shell-v1']; // 本 worker 舊版快取名（自己的），一併清掉
const PUBLIC_SHELL = [
  '/AiHankApps/hub/manifest.webmanifest',
  '/AiHankApps/hub/icons/hub-192.png',
  '/AiHankApps/hub/icons/hub-512.png',
  '/AiHankApps/hub/icons/hub-maskable-512.png',
  '/AiHankApps/hub/icons/hub-180.png',
];
const BADGE_STATE_URL = '/AiHankApps/hub/badge-state'; // 只存在 Cache Storage，不走網路
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PUBLIC_SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks
      .filter((k) => (k.startsWith(CACHE_PREFIX) || LEGACY_CACHES.includes(k)) && k !== CACHE && k !== BADGE_CACHE)
      .map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
async function readBadgeState() {
  try {
    const cache = await caches.open(BADGE_CACHE);
    const hit = await cache.match(BADGE_STATE_URL);
    if (!hit) return { count: null, generatedAt: null, identity: null };
    const s = await hit.json();
    return { count: Number.isFinite(s.count) ? s.count : null,
      generatedAt: Number.isFinite(s.generatedAt) ? s.generatedAt : null,
      identity: typeof s.identity === 'string' ? s.identity : null };
  } catch (_) { return { count: null, generatedAt: null, identity: null }; }
}
async function writeBadgeState(state) {
  const cache = await caches.open(BADGE_CACHE);
  await cache.put(BADGE_STATE_URL, new Response(JSON.stringify(state),
    { headers: { 'Content-Type': 'application/json' } }));
}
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
// 同一登入後計數同步入口：頁面 fetch badge-count 後 postMessage、push payload 也走這裡。
// 回傳套用後的狀態；晚到（generatedAt 較舊）不覆蓋，未知（count 非數字）保留。
async function applyBadge({ count, generatedAt, identity }) {
  const prev = await readBadgeState();
  const switched = identity != null && prev.identity != null && identity !== prev.identity;
  if (!Number.isFinite(count) || count < 0) return prev; // 未知保留，不跳 0
  const gen = Number.isFinite(generatedAt) ? generatedAt : null;
  if (!switched && prev.generatedAt !== null && gen !== null && gen < prev.generatedAt) return prev; // 晚到不倒退
  const next = { count, generatedAt: gen !== null ? gen : (switched ? null : prev.generatedAt),
    identity: identity != null ? identity : prev.identity };
  await writeBadgeState(next);
  await showBadge(count);
  return next;
}
async function clearBadge() {
  await writeBadgeState({ count: 0, generatedAt: null, identity: null });
  await showBadge(0);
}
self.addEventListener('message', (e) => {
  const data = e.data || {};
  if (data.type === 'hub-badge-apply') e.waitUntil(applyBadge(data));
  else if (data.type === 'hub-badge-clear') e.waitUntil(clearBadge());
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
        await clearBadge().catch(() => {});
      }
      return res;
    }));
  }
  // 其餘（API/附件/私人資料）一律走網路、不快取、不攔截
});
self.addEventListener('push', (e) => {
  // 推播只帶件數+generatedAt+identity，不帶私人內容；晚到不倒退、未知保留（applyBadge）。
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (_) {}
  if (data.badgeClear) { e.waitUntil(clearBadge()); return; }
  e.waitUntil(applyBadge({ count: data.count, generatedAt: data.generatedAt, identity: data.identity }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(clients.openWindow('/AiHankApps/hub/#alerts'));
});
