/* global navigator */
'use strict';
// 看板卡 1420：註冊中樞 service worker，scope 僅 /AiHankApps/hub/（sw.js 所在目錄）。
if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js', { scope: '/AiHankApps/hub/' }).catch(() => {});
}
