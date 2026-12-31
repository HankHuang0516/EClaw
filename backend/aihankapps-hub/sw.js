/* global self caches clients */
// 中樞 service worker（看板卡 1420 不撞檔實物，接線等換版）
// 快取只限公開靜態殼：manifest 與圖示。登入、API、附件、裁決、私人資料一律不快取。
const CACHE = 'hub-shell-v1';
const PUBLIC_SHELL = [
  '/AiHankApps/hub/manifest.webmanifest',
  '/AiHankApps/hub/icons/hub-192.png',
  '/AiHankApps/hub/icons/hub-512.png',
  '/AiHankApps/hub/icons/hub-maskable-512.png',
  '/AiHankApps/hub/icons/hub-180.png',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PUBLIC_SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || !PUBLIC_SHELL.includes(url.pathname)) return; // 其餘一律走網路、不快取
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});
self.addEventListener('push', (e) => {
  // 推播只帶件數，不帶私人內容；未知/晚到不倒退由 generatedAt 判斷（接線時與計數 API 同口徑）。
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (_) {}
  const count = Number.isFinite(data.count) ? data.count : null;
  e.waitUntil((async () => {
    if (count !== null && self.navigator && 'setAppBadge' in self.navigator) {
      if (count > 0) await self.navigator.setAppBadge(count); else await self.navigator.clearAppBadge();
    }
    if (count !== null && count > 0) {
      await self.registration.showNotification('中樞', {
        body: `有 ${count} 件待裁決`, tag: 'hub-needs-hank', renotify: false,
        data: { url: '/AiHankApps/hub/#alerts' },
      });
    } else if (count === 0) {
      const ns = await self.registration.getNotifications({ tag: 'hub-needs-hank' });
      ns.forEach((n) => n.close());
    }
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(clients.openWindow('/AiHankApps/hub/#alerts'));
});
