/* global self */
'use strict';
const { posix } = require('node:path');
const RETIREMENT_ID = 'fraud-empire-demo-retired-20261019-r1';
const ROOTS = ['/AiHankApps/projects/fraud-empire/', '/mission/AiHankApps/projects/fraud-empire/'];
const SCOPES = ROOTS.flatMap(root => [root, root + 'private-host-r15/']);
// 2026-12-24：這一頁是作品集「查看開發狀態」打開的頁面，以前整頁都在講下架。改成先介紹這款遊戲，下架縮成最後一句。
// 圖和本來就公開的 player-icon-512.png 是同一張，用無 H 原圖重做：H 的位置和大小不變，只是縮小時改用平滑縮圖（原本是鋸齒）。
// 舊資料夾的檔被 release.json 釘住雜湊，所以新圖放在作品集的 icons/；資料夾裡其他圖和舊試玩檔照舊回 410，不重新公開。
const ART = '/AiHankApps/icons/fraud-empire-art-4066a917c92a.webp';
const ICON = '/AiHankApps/icons/fraud-empire-favicon-4ab956fbad84.png';
const COPY = {
    'zh-TW': { lang: 'zh-Hant', name: '詐騙帝國', status: 'Android 與 iOS 開發中', art: '遊戲畫面：園區裡的辦公室',
        lead: '你被假的海外工作騙進一座園區。要往上爬，還是想辦法逃出去？',
        playTitle: '怎麼玩', play: [['白天', '照主管派的工作做事，每件事怎麼處理由你選。'], ['晚上', '跟同事往來、打聽消息，想好下一步。'], ['結局', '一路升上去，或逃離園區，看你一路上的選擇。']],
        nowTitle: '現在能玩嗎？', now: '還不能。Android 和 iOS 版正在做，還沒有公開下載。',
        about: '園區和人物都是虛構的，角色全部成年；劇情取材自新聞裡的詐騙手法，不是在講哪一件真實案件。', retired: '以前的網頁試玩版已經收起來了。', back: '返回 APP 作品集' },
    'zh-CN': { lang: 'zh-Hans', name: '诈骗帝国', status: 'Android 与 iOS 开发中', art: '游戏画面：园区里的办公室',
        lead: '你被假的海外工作骗进一座园区。要往上爬，还是想办法逃出去？',
        playTitle: '怎么玩', play: [['白天', '照主管派的工作做事，每件事怎么处理由你选。'], ['晚上', '跟同事往来、打听消息，想好下一步。'], ['结局', '一路升上去，或逃离园区，看你一路上的选择。']],
        nowTitle: '现在能玩吗？', now: '还不能。Android 和 iOS 版正在做，还没有公开下载。',
        about: '园区和人物都是虚构的，角色全部成年；剧情取材自新闻里的诈骗手法，不是在讲哪一件真实案件。', retired: '以前的网页试玩版已经收起来了。', back: '返回 APP 作品集' },
    en: { lang: 'en', name: 'Fraud Empire', status: 'Android and iOS apps in development', art: 'Game scene: an office inside the compound',
        lead: 'A fake overseas job lands you inside a scam compound. Climb the ranks, or find a way out?',
        playTitle: 'How it plays', play: [['By day', 'Take the jobs your boss hands out and choose how to handle each one.'], ['By night', 'Talk with coworkers, gather information and plan your next move.'], ['Endings', 'Rise to the top or escape the compound, depending on the choices you make.']],
        nowTitle: 'Can I play it now?', now: 'Not yet. The Android and iOS apps are being made and there is no public download.',
        about: 'The compound and everyone in it are fictional, and all characters are adults. The story draws on scam methods seen in the news and does not depict any real case.', retired: 'The earlier web demo has been taken down.', back: 'Back to the app portfolio' },
    ja: { lang: 'ja', name: '詐欺帝国', status: 'Android・iOS アプリを開発中', art: 'ゲーム画面：拠点の中のオフィス',
        lead: '海外の仕事だとだまされ、詐欺拠点に連れて来られたあなた。のし上がるか、逃げ出すか。',
        playTitle: '遊び方', play: [['昼', '上司に割り当てられた仕事をこなし、どう対応するかを選びます。'], ['夜', '同僚と話して情報を集め、次の一手を考えます。'], ['結末', '上り詰めるか、拠点から逃げ出すか。選択によって変わります。']],
        nowTitle: '今すぐ遊べますか？', now: 'まだ遊べません。Android 版と iOS 版を開発中で、公開ダウンロードはありません。',
        about: '拠点と登場人物はすべて架空で、全員が成人です。物語は報道された詐欺の手口を参考にしたもので、実際の事件を描いたものではありません。', retired: '以前の Web 体験版は公開を終了しました。', back: 'アプリ作品集に戻る' },
    ko: { lang: 'ko', name: '사기 제국', status: 'Android 및 iOS 앱 개발 중', art: '게임 화면: 단지 안의 사무실',
        lead: '가짜 해외 일자리에 속아 사기 단지로 끌려온 당신. 위로 올라갈까요, 아니면 탈출할까요?',
        playTitle: '플레이 방법', play: [['낮', '상사가 맡긴 일을 하며, 어떻게 처리할지 직접 고릅니다.'], ['밤', '동료와 어울리며 정보를 모으고 다음 행동을 정합니다.'], ['결말', '끝까지 올라가거나 단지를 탈출합니다. 선택에 따라 달라집니다.']],
        nowTitle: '지금 할 수 있나요?', now: '아직은 할 수 없습니다. Android 및 iOS 앱을 만들고 있으며 공개 다운로드는 없습니다.',
        about: '단지와 등장인물은 모두 허구이며 전원 성인입니다. 이야기는 뉴스에 나온 사기 수법을 참고했으며 실제 사건을 다루지 않습니다.', retired: '이전 웹 체험판은 공개가 종료되었습니다.', back: '앱 포트폴리오로 돌아가기' },
};
function selectLocale(value = '') {
    for (const item of String(value).split(',')) {
        const code = item.split(';')[0].trim().toLowerCase();
        if (/^zh(?:-|$)/.test(code)) return /^zh-(cn|hans|sg)(?:-|$)/.test(code) ? 'zh-CN' : 'zh-TW';
        if (/^ja(?:-|$)/.test(code)) return 'ja';
        if (/^ko(?:-|$)/.test(code)) return 'ko';
        if (/^en(?:-|$)/.test(code)) return 'en';
    }
    return 'zh-TW';
}
// 分享到 LINE、臉書的預覽。資料夾裡的 index.html 是凍結的舊版本（release.json 釘住雜湊）、也不會送到客人面前，所以加在這裡。
function shareTags(c) {
    const page = 'https://eclawbot.com' + ROOTS[0];
    return '<meta property="og:type" content="website"><meta property="og:site_name" content="AiHankApps"><meta property="og:title" content="' + c.name + '"><meta property="og:description" content="' + c.lead + '">'
        + '<meta property="og:url" content="' + page + '"><meta property="og:image" content="https://eclawbot.com/AiHankApps/og/fraud-empire.jpg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">';
}
// 看板卡 1391：開發中未上架，維持 noindex 且不進 sitemap；公開上架（公開下載）時才移除 noindex 並加入 sitemap。
function noticeHtml(locale = 'zh-TW') {
    const c = COPY[locale] || COPY['zh-TW'];
    const update = '(' + function updateExistingDemoWorkers(scopes, browser) {
        const { navigator, location } = browser;
        if (!('serviceWorker' in navigator)) return;
        navigator.serviceWorker.getRegistrations().then(async registrations => {
            for (const registration of registrations) {
                const u = new URL(registration.scope);
                if (u.origin === location.origin && scopes.includes(u.pathname)) {
                    try { await registration.update(); } catch { /* Offline copies are not remotely revocable. */ }
                }
            }
        }).catch(() => {});
    }.toString() + ')(' + JSON.stringify(SCOPES) + ',window);';
    const css = '*{box-sizing:border-box}body{margin:0;min-height:100svh;color:#253c33;background:#f6f3ea;font-family:"Noto Sans TC","PingFang TC","Hiragino Sans",system-ui,sans-serif;padding:24px}'
        + 'main{width:min(100%,760px);margin:0 auto;padding:clamp(22px,5vw,48px);border:1px solid #d6ddcf;border-radius:24px;background:#fffefa}'
        + 'h1,h2{font-family:"Noto Serif TC","Songti TC",Georgia,serif;line-height:1.3}h1{font-size:clamp(30px,6vw,44px);margin:4px 0 12px}h2{font-size:22px;margin:32px 0 12px}'
        + '.status{margin:0;font-size:14px;font-weight:600;color:#4b6650}.lead{font-size:19px;line-height:1.75;margin:0 0 24px}p{line-height:1.8;overflow-wrap:anywhere}'
        + '.art{display:block;width:min(100%,512px);height:auto;margin:0 auto;border-radius:18px}ul{list-style:none;margin:0;padding:0;display:grid;gap:12px}'
        + 'li{display:grid;grid-template-columns:6em minmax(0,1fr);gap:12px;line-height:1.7;padding:12px 16px;border:1px solid #e1e6da;border-radius:14px}li b{color:#284b39}'
        + '.note{font-size:14px;color:#5d6b5d;margin:28px 0 0}.back{display:inline-block;min-height:48px;color:#284b39;border:1px solid #9eb19e;border-radius:999px;padding:12px 24px;text-decoration:none;margin-top:24px}'
        + 'a:focus-visible{outline:3px solid #8a572f;outline-offset:4px}@media(max-width:480px){body{padding:12px}.lead{font-size:17px}li{grid-template-columns:minmax(0,1fr);gap:2px}}';
    return '<!doctype html><html lang="' + c.lang + '" data-demo-retired="' + RETIREMENT_ID + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><link rel="canonical" href="https://eclawbot.com' + ROOTS[0] + '">'
        + '<title>' + c.name + ' | ' + c.status + '</title><meta name="description" content="' + c.lead + '">' + shareTags(c) + '<link rel="icon" href="' + ICON + '"><style>' + css + '</style></head><body><main>'
        + '<p class="status">' + c.status + '</p><h1>' + c.name + '</h1><p class="lead">' + c.lead + '</p>'
        + '<img class="art" src="' + ART + '" width="512" height="512" alt="' + c.art + '">'
        + '<h2>' + c.playTitle + '</h2><ul>' + c.play.map(([when, what]) => '<li><b>' + when + '</b><span>' + what + '</span></li>').join('') + '</ul>'
        + '<h2>' + c.nowTitle + '</h2><p>' + c.now + '</p>'
        + '<p class="note">' + c.about + '</p><p class="note">' + c.retired + '</p><a class="back" href="/AiHankApps/">' + c.back + '</a></main><script>' + update + '</script></body></html>';
}
function retirementWorker(config) {
    const origin = new self.URL(self.registration.scope).origin;
    const scope = new self.URL(self.registration.scope).pathname;
    if (!config.scopes.includes(scope)) throw new Error('unexpected-demo-retirement-scope');
    const owned = value => {
        try { const u = new self.URL(value); return u.origin === origin && config.roots.some(root => u.pathname.startsWith(root)); }
        catch { return false; }
    };
    const icon = value => {
        const u = new self.URL(value);
        return u.origin === origin && config.roots.some(root => /^player-icon-(180|192|512)\.png$/.test(u.pathname.slice(root.length)) && u.pathname.startsWith(root));
    };
    const cachePrefixes = config.scopes.flatMap(s => ['fraud-player-static:' + s + ':', 'fraud-player-meta:' + s + ':']);
    const destination = new self.URL(config.roots[scope.startsWith('/mission/') ? 1 : 0], origin).href;
    self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
    self.addEventListener('activate', event => event.waitUntil((async () => {
        let cacheCleanupComplete = true;
        try { await self.clients.claim(); } catch { /* Still retire owned clients and registration. */ }
        try {
            for (const key of await self.caches.keys()) {
                if (cachePrefixes.some(prefix => key.startsWith(prefix))) {
                    try { if (!await self.caches.delete(key)) cacheCleanupComplete = false; }
                    catch { cacheCleanupComplete = false; }
                }
            }
        } catch { cacheCleanupComplete = false; }
        try {
            const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
            for (const client of clients) {
                if (!owned(client.url)) continue;
                try { client.postMessage({ type: 'FRAUD_DEMO_RETIRED', retirementId: config.id, cacheCleanupComplete }); } catch { /* Navigation still retires the page. */ }
                try { await client.navigate(destination); } catch { /* Offline / closing clients cannot be recalled. */ }
            }
        } finally { await self.registration.unregister(); }
    })()));
    self.addEventListener('fetch', event => {
        if (event.request.method !== 'GET' || !owned(event.request.url)) return;
        const url = new self.URL(event.request.url);
        if (icon(url.href) || config.scopes.some(s => url.pathname === s + 'player-service-worker.js')) {
            event.respondWith(self.fetch(event.request));
            return;
        }
        const root = config.roots.find(r => url.pathname.startsWith(r));
        const status = url.pathname === root || url.pathname === root + 'index.html' ? 200 : 410;
        const locale = config.selectLocale(event.request.headers.get('accept-language') || self.navigator?.language || '');
        event.respondWith(Promise.resolve(new self.Response(config.notices[locale], { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Fraud-Empire-Demo': config.id } })));
    });
}
const workerConfig = { id: RETIREMENT_ID, roots: ROOTS, scopes: SCOPES, notices: Object.fromEntries(Object.keys(COPY).map(key => [key, noticeHtml(key)])) };
const workerSource = "'use strict';\n(" + retirementWorker.toString() + ')(Object.assign(' + JSON.stringify(workerConfig) + ',{selectLocale:' + selectLocale.toString() + '}));\n';
function normalizedPath(value) {
    try { return posix.normalize(decodeURIComponent(new URL(value, 'http://local.invalid').pathname).replace(/\\/g, '/')); }
    catch { return null; }
}
function retireFraudEmpireDemo(req, res, next) {
    const pathname = normalizedPath(req.originalUrl || req.url);
    if (!pathname) return next();
    const root = ROOTS.find(base => pathname.toLowerCase() === base.slice(0, -1).toLowerCase() || pathname.toLowerCase().startsWith(base.toLowerCase()));
    if (!root) return next();
    const relative = pathname.slice(root.length - 1).toLowerCase();
    if (/^\/player-icon-(180|192|512)\.png$/.test(relative) && ['GET', 'HEAD'].includes(req.method)) return next();
    res.set({ 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store', 'Cloudflare-CDN-Cache-Control': 'no-store', 'X-Fraud-Empire-Demo': RETIREMENT_ID });
    if (req.method === 'GET' && ['/player-service-worker.js', '/private-host-r15/player-service-worker.js'].includes(relative)) {
        res.set('Service-Worker-Allowed', root + (relative.startsWith('/private-host-r15/') ? 'private-host-r15/' : ''));
        return res.type('application/javascript').send(workerSource);
    }
    const introduction = ['', '/', '/index.html'].includes(relative) && ['GET', 'HEAD'].includes(req.method);
    return res.status(introduction ? 200 : 410).type('html').send(noticeHtml(selectLocale(req.get('accept-language'))));
}
module.exports = { RETIREMENT_ID, ART, ICON, ROOTS, SCOPES, COPY, selectLocale, noticeHtml, workerSource, normalizedPath, retireFraudEmpireDemo };
