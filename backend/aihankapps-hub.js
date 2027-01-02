/**
 * AiHankApps 管理中樞 (admin hub) — the page /AiHankApps/hub/ and its read API /api/aihankapps/hub/*.
 *
 * Hank, 2026-11-10: "在作品集再製作一頁 但只有登入eclaw管理者才能看到的額外頁面 / 這是所有作品後台的管理中樞 /
 * 我要監控後台每一款APP所有數據", then after seeing the mock-up: "可以，接真資料".
 *
 * Access: every byte of the page (HTML, scripts, styles) and every API answer except /access goes through the existing
 * authModule.authMiddleware + authModule.adminMiddleware (user_accounts.is_admin), unchanged. The page files live in
 * backend/aihankapps-hub/, outside public/, so the public static mount can never serve them. Two exceptions: GET of
 * /alerts and /alerts/<ID> also accepts the hub reader key (AIHANKAPPS_HUB_READ_KEY, see READER_PATH), and the hub
 * mailbox /mailbox accepts a passcode derived from JWT_SECRET (派工 #25, see aihankapps-hub-mailbox.js). The Wishlist
 * gateway /gateway/wishlist/* accepts the same passcode from muse-1…muse-50 and dot only and forwards whitelisted
 * Wishlist admin calls with a key only this server holds (派工 #28, see aihankapps-hub-gateway.js). The task board /tasks
 * and the read-only Wishlist relay answer /relay (聊聊代問, 2026-12-15, see aihankapps-hub-relay.js) accept that passcode
 * or the administrator session. The path is reserved in
 * index.js before anonymous pageview tracking and public static serving, like /AiHankApps/admin-demos.
 *
 * The repository is public: the page's code is visible there, its numbers are not. Nothing this module reads from the
 * database is written to a file, and the API answers are private/no-store.
 *
 * Data (read-only, aggregates only — no account, device or message content leaves the database):
 *   - files shipped with the deployment: public/AiHankApps/app-catalog.json and reports/data.js (store installs,
 *     downloads, AdMob revenue, crash events, rating — the same numbers the public APP 趨勢 page shows);
 *   - app_portfolio_traffic_daily (portfolio views, introduction views, store clicks per app and day);
 *   - app_portfolio_likes / _comments / _beta_feedback, fraud_app_feedback_reports (counts);
 *   - user_accounts and chat_messages (EClawbot sign-ups, messages and active devices per Taipei day);
 *   - dream_buddy_inference_jobs / dream_buddy_ad_transactions (夢話夥伴 conversations, devices, rewarded ads);
 *   - tappay_transactions and topup_orders (EClawbot payments: count and amount per Taipei day);
 *   - kids_event_daily (#431): the anonymous kids-app events #383 collects
 *     (app_open / first_complete / return per app and Taipei day) — counts
 *     only, read server-side so no read key ever reaches the browser;
 *   - the hub's own tables, see aihankapps-hub-store.js: service probes (is each back-end answering, how fast) and
 *     daily counts an operator's collector imports from the game servers and other back-ends;
 *   - problem reports and the alert schedule's notes, see aihankapps-hub-inbox.js: the text of each recent report
 *     (EClawbot feedback, 詐騙帝國 feedback, portfolio beta feedback, 拾光AI雲端相簿 reports imported by the collector)
 *     and what the schedule decided about each alert. This is the one place where message text is read: Hank asked to
 *     see every report as an alert (2026-11-13); the answer stays admin-only and private/no-store.
 * Worker and Wishlist operations data are read by the page from the public /api/aihankapps/ops API.
 * 浪浪地圖照片審核 (Hank, 2026-12-13) reads and decides the Stray Map photos and content reports through the Stray Map App
 * API, with a key only this server holds: see aihankapps-hub-stray-map-review.js.
 *
 * A source that cannot be read is reported as { ok: false } and the rest of the answer still arrives. A day the
 * source does not know stays null; days a live counter covers but has no row for are zero.
 */

'use strict';

const crypto = require('crypto');
const { visitorOf, visitorCounts } = require('./lib/visitor-address');
const express = require('express');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const hubStore = require('./aihankapps-hub-store');
const hubInbox = require('./aihankapps-hub-inbox');
const hubQa = require('./aihankapps-hub-qa');
const hubMailbox = require('./aihankapps-hub-mailbox');
const hubGateway = require('./aihankapps-hub-gateway');
const hubRetail = require('./aihankapps-hub-retail');
const hubOps = require('./aihankapps-hub-ops');
const hubTasks = require('./aihankapps-hub-tasks');
const hubAlertImages = require('./aihankapps-hub-alert-images');
const hubAlertVideos = require('./aihankapps-hub-alert-videos');
const hubDrops = require('./aihankapps-hub-drops');
const hubPrefs = require('./aihankapps-hub-prefs');
const coopAdmin949 = require('./aihankapps-coop-admin949');
const hubVideoViews = require('./aihankapps-hub-video-views');
const publicAgents = require('./aihankapps-public-agents');
const hubDecisions = require('./aihankapps-hub-decisions');
const hubCommander = require('./aihankapps-hub-commander');
const hubDeputy = require('./aihankapps-hub-deputy');
const hubRelay = require('./aihankapps-hub-relay');
const hubMcp = require('./aihankapps-hub-mcp');
const hubFeedbackInbox = require('./aihankapps-hub-feedback-inbox');
const hubSupportMail = require('./aihankapps-hub-support-mail');
const hubSecrets = require('./aihankapps-hub-secrets');
const hubHost = require('./aihankapps-hub-host');
const hubFinance = require('./aihankapps-hub-finance');
const hubCalendar = require('./aihankapps-hub-calendar'); // 看板卡 1619
const hubPasscodeLogin = require('./aihankapps-hub-passcode-login');
const hubApp1420 = require('./aihankapps-hub-app1420');
const strayMapReview = require('./aihankapps-hub-stray-map-review');
const { TAPPAY_FORMAL_SQL, TOPUP_FORMAL_SQL } = require('./payment-formality');

const PAGE_DIR = path.join(__dirname, 'aihankapps-hub');
const PORTFOLIO_DIR = path.join(__dirname, 'public', 'AiHankApps');
const LOGIN_URL = '/portal/?return_to=%2FAiHankApps%2Fhub%2F';
const TIME_ZONE = 'Asia/Taipei';
const DAY_MS = 86400000, TAIPEI_OFFSET_MS = 8 * 3600000;
const HISTORY_DAYS = 400;            // daily history sent to the page: a year plus room to compare
const CHAT_DAYS = 190;               // chat_messages has no index on created_at alone: keep the scan window modest
const CACHE_MS = 2 * 60 * 1000, CHAT_CACHE_MS = 10 * 60 * 1000;
const QUERY_TIMEOUT_MS = 8000;
const ECLAW_APP = 'eclawbot', DREAM_APP = 'dreambuddy', FRAUD_APP = 'com.hankhuang.fraudempire', SITE = '__site__';
const STORE_METRICS = ['googleInstalls', 'appleDownloads', 'admobRevenue', 'crashes', 'anrs'];
const TRAFFIC_METRICS = { view: 'siteViews', intro: 'introViews', google: 'googleClicks', apple: 'appleClicks' };
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const PAGE_FILES = {
    'index.html': 'text/html; charset=utf-8',
    'hub.css': 'text/css; charset=utf-8',
    'hub-charts.js': 'text/javascript; charset=utf-8',
    'hub-data.js': 'text/javascript; charset=utf-8',
    'hub-app.js': 'text/javascript; charset=utf-8',
    'hub-qa.js': 'text/javascript; charset=utf-8',
    'hub-qa-i18n.js': 'text/javascript; charset=utf-8',
    'hub-qa.css': 'text/css; charset=utf-8',
    'hub-timehut.js': 'text/javascript; charset=utf-8',
    'hub-weesh.js': 'text/javascript; charset=utf-8',
    'hub-relay.js': 'text/javascript; charset=utf-8',
    'hub-stray-map.js': 'text/javascript; charset=utf-8',
    'hub-stray-map.css': 'text/css; charset=utf-8',
    'hub-stray-map-review.js': 'text/javascript; charset=utf-8',
    'hub-stray-map-review.css': 'text/css; charset=utf-8',
    'hub-wishlist-i18n.js': 'text/javascript; charset=utf-8',
    'hub-wishlist-ops.js': 'text/javascript; charset=utf-8',
    'hub-wishlist-ops.css': 'text/css; charset=utf-8',
    'hub-eclaw.js': 'text/javascript; charset=utf-8',
    'hub-eclaw-i18n.js': 'text/javascript; charset=utf-8',
    'hub-eclaw.css': 'text/css; charset=utf-8',
    'hub-idle.js': 'text/javascript; charset=utf-8',
    'hub-gap.js': 'text/javascript; charset=utf-8',
    'hub-gap.css': 'text/css; charset=utf-8',
    'hub-mac.js': 'text/javascript; charset=utf-8',
    'hub-mac.css': 'text/css; charset=utf-8',
    'hub-drafts.js': 'text/javascript; charset=utf-8',
    'hub-tasks.js': 'text/javascript; charset=utf-8',
    'hub-tasks.css': 'text/css; charset=utf-8',
    'hub-commander.js': 'text/javascript; charset=utf-8',
    'hub-commander.css': 'text/css; charset=utf-8',
    'hub-photo.js': 'text/javascript; charset=utf-8',
    'hub-linkify.js': 'text/javascript; charset=utf-8',
    'hub-photo.css': 'text/css; charset=utf-8',
    'hub-ux293.js': 'text/javascript; charset=utf-8',
    'hub-ux293.css': 'text/css; charset=utf-8',
    'hub-passcode-login.js': 'text/javascript; charset=utf-8',
    'hub-linkify-all.js': 'text/javascript; charset=utf-8',
    'eclaw-icon.png': 'image/png',
};
// 12/19 巡檢：每加一個中樞前端檔，都要在上面登記一行；這個檔（中樞主程式）不在執行器第 8 條「直接上線範圍」，
//   前端 PR 只因為這一行就轉 Mac 合併——24 小時內 3 張（EClaw#5871、#5880、#5878）。
//   → 資料夾裡的 hub-*.js／hub-*.css 載入時自動登記，型別照副檔名；一樣要登入才拿得到（頁面路由前的驗證照舊），
//   檔名只收小寫英數和連字號，備份檔（.bak）、測試檔（.test.js）不會被登記。
const PAGE_ASSET_RE = /^hub-[a-z0-9-]+\.(js|css)$/;
const PAGE_ASSET_TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };
function registerPageAssets(files, names) {
    for (const name of [...names].sort()) {
        const m = PAGE_ASSET_RE.exec(name);
        if (m && !Object.prototype.hasOwnProperty.call(files, name)) files[name] = PAGE_ASSET_TYPES[m[1]];
    }
    return files;
}
try { registerPageAssets(PAGE_FILES, fs.readdirSync(PAGE_DIR)); } catch (error) {
    console.error('[AiHankAppsHub] page dir unreadable, serving the listed files only:', error.message);
}
// Scripts and styles only from this path; inline style attributes are needed for bar widths the page computes.
const CONTENT_SECURITY_POLICY = [
    "default-src 'none'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'self'", "frame-src 'self'", "form-action 'none'",
    "worker-src 'self'", "manifest-src 'self'", "script-src 'self'", "script-src-attr 'none'", "style-src 'self' https://fonts.googleapis.com",
    "style-src-attr 'unsafe-inline'", 'font-src https://fonts.gstatic.com', "img-src 'self' data: https:", "media-src 'self'", "connect-src 'self'",
].join('; ');
const PASSCODE_LOGIN_PAGE = '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta name="robots" content="noindex"><title>管理中樞登入 · AiHankApps</title></head><body><main><h1>管理中樞</h1>'
    + '<p>用中樞通行碼登入，或用 EClaw 管理者帳號登入。</p>'
    + '<form id="passcode-login"><label>中樞通行碼 <input id="passcode-input" type="password" autocomplete="current-password" required></label>'
    + '<button type="submit">登入</button><p id="passcode-msg" role="status"></p></form>'
    + '<p><a href="' + LOGIN_URL + '">用管理者帳號登入</a></p></main>'
    + '<script src="hub-passcode-login.js"></script></body></html>';
const FORBIDDEN_PAGE = '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta name="robots" content="noindex"><title>管理中樞 · AiHankApps</title></head><body><main><h1>這個帳號沒有管理者權限</h1>'
    + '<p>管理中樞只開放給 EClaw 管理者。</p><p><a href="/AiHankApps/">回到 APP 作品集</a></p></main></body></html>';

// ---- account sign-ups per app ---------------------------------------------------------------------------------------
// Hank, 2026-11-11: "所有 App 的帳號註冊人數" — only apps that have accounts; counts only, never who.
//   connected:     numbers are read (this server's database, or facts the collector imports read-only)
//   not_connected: the app has accounts, but there is no read-only count for the hub yet (note says what is missing)
//   none:          the app has no account sign-up (note says what it uses instead)
//   unknown:       not confirmed yet (note says why); shown separately, never counted as "no accounts"
// Inventory 2026-11-11 (read-only: source code, privacy pages, store privacy labels).
// facts: [total, new in 7 days, new in 30 days] keys imported by tools/aihankapps-hub (backends.js; 時光相簿 from collect.js).
const ACCOUNT_APPS = [
    { app: ECLAW_APP, status: 'connected', from: 'eclaw', source: 'EClaw 主站 user_accounts（唯讀 COUNT）' },
    { app: 'weesh', status: 'connected', facts: ['usersTotal', 'accountsNew7d', 'accountsNew30d'], source: 'Wishlist.ai 後台 User 表（收集工具唯讀匯入，每天 06:20）' },
    { app: 'typeforge-twin-cities', status: 'connected', facts: ['accountsTotal', 'accountsNew7d', 'accountsNew30d'], source: '活字戰紀伺服器 summit_accounts＋summit_device_bindings（綁定雙城烽火的帳號；收集工具唯讀匯入，每天 06:20）' },
    { app: 'summit-battle', status: 'connected', facts: ['accountsTotal', 'accountsNew7d', 'accountsNew30d'], source: '活字戰紀伺服器 summit_accounts＋summit_device_bindings（綁定巔峰之戰的帳號；收集工具唯讀匯入，每天 06:20）' },
    { app: 'timehut', status: 'connected', facts: ['accountsTotal', 'accountsNew7d', 'accountsNew30d'], source: '時光相簿伺服器帳號資料（伺服器只回數字的統計端點，收集工具用金鑰唯讀匯入，每小時一次；不含已刪除帳號）' },
    { app: 'rebound', status: 'none', note: '沒有註冊或登入；伺服器只為每份安裝建立訪客帳號（玩家總數見 APP 頁）。' },
    { app: DREAM_APP, status: 'none', note: '沒有帳號註冊；以 EClaw 裝置識別。' },
    { app: 'vibe-empire', status: 'unknown', note: '尚未確認：遊戲原始碼所在的資料區沒有掛載，只知道它用 EClaw 裝置綁定。' },
];

// ---- days -------------------------------------------------------------------------------------------------------------
const dayIndex = iso => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY_MS);
const isoDay = index => new Date(index * DAY_MS).toISOString().slice(0, 10);
const taipeiDay = ms => new Date(ms + TAIPEI_OFFSET_MS).toISOString().slice(0, 10);
const taipeiMidnight = iso => new Date(dayIndex(iso) * DAY_MS - TAIPEI_OFFSET_MS);
const laterDay = (a, b) => (a > b ? a : b);
const count = value => { const n = Number(value); return Number.isFinite(n) && n >= 0 ? n : null; };

// One slot per day for each (metric, app). null = the source does not know that day.
function createDaily(startIndex, days) {
    const series = {};
    const slot = (metric, app) => {
        const byApp = series[metric] || (series[metric] = {});
        return byApp[app] || (byApp[app] = new Array(days).fill(null));
    };
    return {
        add(metric, app, iso, value) {
            if (typeof iso !== 'string' || !ISO_DAY.test(iso) || typeof value !== 'number' || !Number.isFinite(value)) return;
            const i = dayIndex(iso) - startIndex;
            if (i < 0 || i >= days) return;
            const values = slot(metric, app);
            values[i] = (values[i] || 0) + value;
        },
        // A live counter that was running from `fromIso` to `toIso`: days without a row are zero, not unknown.
        fill(metric, app, fromIso, toIso) {
            const a = Math.max(0, dayIndex(fromIso) - startIndex), b = Math.min(days - 1, dayIndex(toIso) - startIndex);
            if (b < a) return;
            const values = slot(metric, app);
            for (let i = a; i <= b; i++) if (values[i] === null) values[i] = 0;
        },
        toJSON() {
            const out = {};
            for (const [metric, byApp] of Object.entries(series)) {
                for (const [app, values] of Object.entries(byApp)) {
                    let a = 0, b = values.length;
                    while (a < b && values[a] === null) a++;
                    while (b > a && values[b - 1] === null) b--;
                    if (b <= a) continue;
                    (out[metric] || (out[metric] = {}))[app] = { o: a, v: values.slice(a, b).map(v => (v === null ? null : Math.round(v * 1e4) / 1e4)) };
                }
            }
            return out;
        },
    };
}

// ---- files shipped with the deployment --------------------------------------------------------------------------------
// reports/data.js is `window.AIHANK_REPORT = {...};` with plain JSON inside.
function parseReport(text) {
    const a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('REPORT_SHAPE');
    const report = JSON.parse(text.slice(a, b + 1));
    if (!report || !Array.isArray(report.apps)) throw new Error('REPORT_SHAPE');
    return report;
}

function appsFromCatalog(catalog) {
    if (!catalog || !Array.isArray(catalog.apps)) throw new Error('CATALOG_SHAPE');
    const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
    const link = value => (typeof value === 'string' && /^https:\/\//.test(value) ? value : null);
    return catalog.apps.filter(app => app && typeof app.communityId === 'string' && typeof app.name === 'string').map(app => {
        const platforms = [];
        if (app.googlePackage) platforms.push({ key: 'android', label: 'Android', status: text(app.googleStatus, 40), public: app.publicGoogle === true, url: link(app.googleUrl), version: null });
        if (app.iosStatus || app.iosId) platforms.push({ key: 'ios', label: 'iOS', status: text(app.iosStatus, 40), public: app.publicApple === true, url: link(app.iosUrl), version: text(app.iosVersion, 24) || null });
        if (app.webUrl || app.webStatus) platforms.push({ key: 'web', label: 'Web', status: text(app.webStatus, 40), public: app.publicWeb === true, url: link(app.webUrl), version: null });
        if (!platforms.length) platforms.push({ key: 'other', label: text(app.source, 40) || '其他', status: '', public: true, url: link(app.releaseUrl) || link(app.guide), version: null });
        const icon = text(app.icon, 400);
        return {
            id: app.communityId,
            slug: text(app.projectId || app.communityId, 80).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
            name: text(app.name, 80), mono: text(app.iconText, 8) || text(app.name, 2), category: text(app.category, 20), desc: text(app.desc, 200),
            aliases: Array.isArray(app.aliases) ? app.aliases.filter(a => typeof a === 'string').join(' ').slice(0, 200) : text(app.aliases, 200),
            // Local icons are files of the public portfolio; remote ones are the same URLs the portfolio page loads.
            icon: /^https:\/\//.test(icon) ? icon : /^[a-zA-Z0-9][a-zA-Z0-9/_.-]*$/.test(icon) && !icon.includes('..') ? '/AiHankApps/' + icon : null,
            iconHasWatermark: app.iconHasWatermark === true || (app.communityId === 'anthill' && icon === 'icons/anthill.png'),
            platforms,
            links: { guide: link(app.guide), official: link(app.officialUrl), itch: link(app.itchUrl), release: link(app.releaseUrl), project: link(app.projectUrl) },
            checkedAt: text(app.checkedAt, 32) || null,
        };
    });
}

// ---- database ---------------------------------------------------------------------------------------------------------
// Every read runs in its own read-only transaction with a server-side time limit, so a slow table can neither be
// written to nor hold a connection for long. SET LOCAL ends with the transaction; nothing leaks into the pool.
async function readOnly(pool, run) {
    if (!pool) throw new Error('POOL_UNAVAILABLE');
    const client = await pool.connect();
    try {
        await client.query('BEGIN READ ONLY');
        await client.query('SET LOCAL statement_timeout = ' + QUERY_TIMEOUT_MS);
        const result = await run((sql, values) => client.query(sql, values));
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

// One row per catalog app: { app, name, status, total, new7d, new30d, source, observedAt, note }. Unknown numbers stay null.
function accountRows(apps, eclaw, facts, sources) {
    const byApp = new Map(ACCOUNT_APPS.map(row => [row.app, row]));
    return apps.map(app => {
        const def = byApp.get(app.id) || { status: 'none', note: '這款 APP 沒有帳號註冊功能。' };
        if (def.status === 'none' && !def.note) def.note = '這款 APP 沒有帳號註冊功能。';
        const row = { app: app.id, name: app.name, status: def.status, total: null, new7d: null, new30d: null, source: def.source || null, observedAt: null, note: def.note || null };
        if (def.from === 'eclaw') {
            const u = eclaw.users;
            if (u && sources.eclaw && sources.eclaw.ok) Object.assign(row, { total: count(u.total), new7d: count(u.new7d), new30d: count(u.new30d), observedAt: u.readAt || null });
        } else if (def.facts) {
            const f = facts[app.id] || {}, value = key => (f[key] && typeof f[key].value === 'number' ? count(f[key].value) : null);
            [row.total, row.new7d, row.new30d] = def.facts.map(value);
            const seen = def.facts.map(key => f[key] && f[key].observedAt).filter(Boolean);
            row.observedAt = seen.length ? Math.min(...seen) : null;
        }
        return row;
    });
}

// ---- 兒童 App 遊玩量 (#431) -----------------------------------------------------------------------------------------
// 國小認字寫字與ㄅㄆㄇ的匿名事件（#383 收進 kids_event_daily），由中樞後端
// 直接讀彙總：不經讀回金鑰、不進瀏覽器、不收個資。一個 App 還沒有任何
// 事件的那天是「還沒開始記錄」(null)，不是 0；開始記錄之後沒有事件列的
// 那天是 0。表還不存在（從來沒有事件進來過）也不是錯誤：兩個 App 都是
// 「尚未有資料」。
const KIDS_EVENTS_DAYS = 30;
const KIDS_APPS = ['chinesewords', 'bpmf'];
const KIDS_EVENTS = { plays: 'app_open', completes: 'first_complete', returns: 'return' };
// rows: { day, app, event, n } 已經按 (day, app, event) 加總；firsts: { app, first } 每個 App 第一次有事件的那天。
// 回傳 { generatedAt, startedAt, days, apps: { <app>: { hasData, startedAt, updatedAt, lastDay, totals, daily } } }。
// totals 是 { plays, completes, returns } × { today, d7, d30 }；daily 是三個指標各 30 個逐日值（null = 那天還沒開始記錄）。
function buildKidsEvents({ rows, firsts, since, generatedAt }) {
    const days = [];
    for (let i = 0; i < KIDS_EVENTS_DAYS; i++) days.push(isoDay(dayIndex(since) + i));
    const started = {};
    for (const row of firsts || []) if (typeof row.app === 'string' && ISO_DAY.test(row.first || '')) started[row.app] = row.first;
    const apps = {};
    for (const app of KIDS_APPS) {
        const first = started[app] || null, hasData = first !== null;
        const daily = {};
        for (const metric of Object.keys(KIDS_EVENTS)) {
            const values = new Array(KIDS_EVENTS_DAYS).fill(null);
            // 開始記錄之後，沒有列的那天是 0（那天沒有事件進來）；開始記錄之前是未知，留 null。
            if (hasData) for (let i = 0; i < KIDS_EVENTS_DAYS; i++) if (days[i] >= first) values[i] = 0;
            daily[metric] = values;
        }
        apps[app] = { hasData, startedAt: first, updatedAt: hasData ? generatedAt : null, lastDay: null,
            totals: { plays: { today: null, d7: null, d30: null }, completes: { today: null, d7: null, d30: null }, returns: { today: null, d7: null, d30: null } }, daily };
    }
    const byEvent = Object.fromEntries(Object.entries(KIDS_EVENTS).map(([metric, event]) => [event, metric]));
    for (const row of rows || []) {
        const metric = byEvent[row.event], app = apps[row.app];
        if (!metric || !app) continue;
        const i = dayIndex(row.day) - dayIndex(since);
        if (!ISO_DAY.test(row.day || '') || i < 0 || i >= KIDS_EVENTS_DAYS) continue;
        const n = Number(row.n);
        if (!Number.isFinite(n) || n < 0) continue;
        app.daily[metric][i] = (app.daily[metric][i] || 0) + n;
        if (!app.lastDay || row.day > app.lastDay) app.lastDay = row.day;
    }
    const sumKnown = (values, from) => { let sum = 0, known = false; for (let i = from; i < KIDS_EVENTS_DAYS; i++) if (values[i] != null) { sum += values[i]; known = true; } return known ? sum : null; };
    for (const app of Object.values(apps)) for (const metric of Object.keys(KIDS_EVENTS)) {
        const values = app.daily[metric];
        app.totals[metric] = { today: sumKnown(values, KIDS_EVENTS_DAYS - 1), d7: sumKnown(values, KIDS_EVENTS_DAYS - 7), d30: sumKnown(values, 0) };
    }
    const startedAt = Object.values(started).sort()[0] || null;
    return { generatedAt, startedAt, days, apps };
}

function createData({ getPool, getAuthPool, getDeviceStats, now = Date.now, portfolioDir = PORTFOLIO_DIR }) {
    let cache = null, pending = null, chatCache = null;

    async function build() {
        const generatedAt = now();
        const today = taipeiDay(generatedAt), startIndex = dayIndex(today) - HISTORY_DAYS + 1, start = isoDay(startIndex);
        const daily = createDaily(startIndex, HISTORY_DAYS);
        const sources = {}, latest = { rating: {}, reviews: {}, likes: {}, comments: {}, betaFeedback: {}, feedback: {}, facts: {} };
        let services = [], infra = [];
        let kidsEvents = null;
        let videoViews = null;
        const eclaw = { users: null, devices: null };
        let apps = [];
        const section = async (id, run) => {
            try { sources[id] = { ok: true, ...(await run()) }; } catch (error) {
                console.error('[AiHankAppsHub] ' + id + ' unavailable:', error.message);
                sources[id] = { ok: false };
            }
        };

        await section('catalog', async () => {
            const catalog = JSON.parse(await fs.promises.readFile(path.join(portfolioDir, 'app-catalog.json'), 'utf8'));
            apps = appsFromCatalog(catalog);
            return { checkedAt: typeof catalog.checkedAt === 'string' ? catalog.checkedAt : null, apps: apps.length };
        });

        await section('store', async () => {
            const report = parseReport(await fs.promises.readFile(path.join(portfolioDir, 'reports', 'data.js'), 'utf8'));
            const starts = {}, ends = {};
            for (const metric of STORE_METRICS) {
                const total = (report.totals && report.totals[metric]) || {};
                starts[metric] = ISO_DAY.test(total.historyStart || '') ? total.historyStart : null;
                ends[metric] = ISO_DAY.test(total.historyEnd || '') ? total.historyEnd : null;
            }
            for (const app of report.apps) {
                if (!app || typeof app.id !== 'string') continue;
                for (const metric of STORE_METRICS) for (const p of (app[metric] && app[metric].points) || []) if (p) daily.add(metric, app.id, p.date, p.value);
                const rating = app.googleRating;
                if (rating && typeof rating.value === 'number') latest.rating[app.id] = { value: rating.value, date: ISO_DAY.test(rating.date || '') ? rating.date : null };
            }
            for (const row of (report.reviews && report.reviews.apps) || []) {
                if (row && typeof row.id === 'string') latest.reviews[row.id] = { google: count(row.google && row.google.count), apple: count(row.apple && row.apple.count) };
            }
            const unallocated = report.totals && report.totals.unallocatedRevenue;
            return { generatedAt: typeof report.generatedAt === 'string' ? report.generatedAt : null, currency: typeof report.currency === 'string' ? report.currency : null,
                starts, ends, unallocatedRevenue: unallocated ? count(unallocated.historyTotal) : null };
        });

        await section('traffic', () => readOnly(getPool(), async query => {
            const first = (await query('SELECT MIN(day)::text AS first FROM app_portfolio_traffic_daily')).rows[0].first;
            const rows = (await query('SELECT day::text AS day, app_id, action, count::text AS count FROM app_portfolio_traffic_daily WHERE day >= $1::date', [start])).rows;
            for (const row of rows) if (TRAFFIC_METRICS[row.action]) daily.add(TRAFFIC_METRICS[row.action], row.app_id, row.day, Number(row.count));
            if (first) {
                const from = laterDay(first, start);
                daily.fill('siteViews', SITE, from, today);
                for (const app of apps) for (const metric of ['introViews', 'googleClicks', 'appleClicks']) daily.fill(metric, app.id, from, today);
            }
            return { startedAt: first || null };
        }));

        await section('community', () => readOnly(getPool(), async query => {
            for (const row of (await query('SELECT app_id, COUNT(*)::int AS n FROM app_portfolio_likes GROUP BY app_id')).rows) latest.likes[row.app_id] = row.n;
            for (const row of (await query('SELECT app_id, COUNT(*)::int AS n FROM app_portfolio_comments GROUP BY app_id')).rows) latest.comments[row.app_id] = row.n;
            for (const row of (await query('SELECT app_id, COUNT(*)::int AS n, AVG(rating)::float8 AS rating FROM app_portfolio_beta_feedback GROUP BY app_id')).rows) {
                latest.betaFeedback[row.app_id] = { count: row.n, rating: row.rating === null ? null : Math.round(row.rating * 100) / 100 };
            }
            return {};
        }));

        await section('feedback', () => readOnly(getPool(), async query => {
            const row = (await query("SELECT COUNT(*)::int AS n, (COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days'))::int AS recent, MAX(created_at) AS latest FROM fraud_app_feedback_reports")).rows[0];
            latest.feedback[FRAUD_APP] = { count: row.n, recent: row.recent, latestAt: row.latest ? new Date(row.latest).getTime() : null };
            return {};
        }));

        await section('eclaw', () => readOnly(getAuthPool(), async query => {
            const users = (await query("SELECT COUNT(*)::int AS total, (COUNT(*) FILTER (WHERE email_verified))::int AS verified, (COUNT(*) FILTER (WHERE subscription_status = 'premium'))::int AS premium, (COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days'))::int AS new7d, (COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days'))::int AS new30d FROM user_accounts")).rows[0];
            eclaw.users = { total: users.total, verified: users.verified, premium: users.premium, new7d: count(users.new7d), new30d: count(users.new30d), readAt: generatedAt };
            const rows = (await query("SELECT (created_at AT TIME ZONE 'Asia/Taipei')::date::text AS day, COUNT(*)::int AS n FROM user_accounts WHERE created_at >= $1 GROUP BY 1", [taipeiMidnight(start)])).rows;
            for (const row of rows) daily.add('eclawSignups', ECLAW_APP, row.day, row.n);
            daily.fill('eclawSignups', ECLAW_APP, start, today);
            return {};
        }));

        // One scan of chat_messages, kept for ten minutes: the table is the largest one this module touches.
        await section('eclawChat', async () => {
            const since = isoDay(dayIndex(today) - CHAT_DAYS + 1);
            if (!chatCache || chatCache.since !== since || generatedAt - chatCache.at > CHAT_CACHE_MS) {
                const rows = await readOnly(getAuthPool(), async query => (await query(
                    "SELECT (created_at AT TIME ZONE 'Asia/Taipei')::date::text AS day, COUNT(*)::int AS messages, COUNT(DISTINCT device_id)::int AS devices FROM chat_messages WHERE created_at >= $1 GROUP BY 1",
                    [taipeiMidnight(since)])).rows);
                chatCache = { at: generatedAt, since, rows };
            }
            for (const row of chatCache.rows) {
                daily.add('eclawMessages', ECLAW_APP, row.day, row.messages);
                daily.add('eclawActiveDevices', ECLAW_APP, row.day, row.devices);
            }
            daily.fill('eclawMessages', ECLAW_APP, since, today);
            daily.fill('eclawActiveDevices', ECLAW_APP, since, today);
            return { since, readAt: chatCache.at };
        });

        await section('dreambuddy', () => readOnly(getPool(), async query => {
            const first = (await query('SELECT MIN(quota_date)::text AS first FROM dream_buddy_inference_jobs')).rows[0].first;
            const jobs = (await query("SELECT quota_date::text AS day, COUNT(*)::int AS jobs, (COUNT(*) FILTER (WHERE status = 'completed'))::int AS completed, (COUNT(*) FILTER (WHERE status = 'failed'))::int AS failed, COUNT(DISTINCT device_id)::int AS devices FROM dream_buddy_inference_jobs WHERE quota_date >= $1::date GROUP BY 1", [start])).rows;
            for (const row of jobs) {
                daily.add('dreamTurns', DREAM_APP, row.day, row.jobs);
                daily.add('dreamCompleted', DREAM_APP, row.day, row.completed);
                daily.add('dreamFailed', DREAM_APP, row.day, row.failed);
                daily.add('dreamActiveDevices', DREAM_APP, row.day, row.devices);
            }
            const ads = (await query('SELECT quota_date::text AS day, COUNT(*)::int AS n FROM dream_buddy_ad_transactions WHERE quota_date >= $1::date GROUP BY 1', [start])).rows;
            for (const row of ads) daily.add('dreamAds', DREAM_APP, row.day, row.n);
            // These tables hold the whole history: before the first row there simply was no usage, so those days are zero.
            if (first) for (const metric of ['dreamTurns', 'dreamCompleted', 'dreamFailed', 'dreamActiveDevices', 'dreamAds']) daily.fill(metric, DREAM_APP, start, today);
            return { startedAt: first || null };
        }));

        // EClawbot payments: formal payments only (#452). Sandbox/test/promo/
        // unverified and historical rows without a formal record never count.
        // TapPay amounts are TWD; topup_orders.amount_twd is misnamed USD
        // (wallet tiers price in USD), so top-ups feed a separate USD series.
        await section('eclawPayments', () => readOnly(getAuthPool(), async query => {
            const since = [taipeiMidnight(start)];
            const card = (await query(`SELECT (created_at AT TIME ZONE 'Asia/Taipei')::date::text AS day, COUNT(*)::int AS n, COALESCE(SUM(amount), 0)::float8 AS twd FROM tappay_transactions WHERE status = 'success' AND currency = 'TWD' AND ${TAPPAY_FORMAL_SQL} AND created_at >= $1 GROUP BY 1`, since)).rows;
            const topups = (await query(`SELECT (paid_at AT TIME ZONE 'Asia/Taipei')::date::text AS day, COUNT(*)::int AS n, COALESCE(SUM(amount_twd), 0)::float8 AS usd FROM topup_orders WHERE status = 'paid' AND refunded_at IS NULL AND amount_twd > 0 AND ${TOPUP_FORMAL_SQL} AND paid_at >= $1 GROUP BY 1`, since)).rows;
            for (const row of card) {
                daily.add('eclawPurchases', ECLAW_APP, row.day, row.n);
                daily.add('eclawPaidTwd', ECLAW_APP, row.day, row.twd);
            }
            for (const row of topups) {
                daily.add('eclawPurchases', ECLAW_APP, row.day, row.n);
                daily.add('eclawPaidUsd', ECLAW_APP, row.day, row.usd);
            }
            daily.fill('eclawPurchases', ECLAW_APP, start, today);
            daily.fill('eclawPaidTwd', ECLAW_APP, start, today);
            daily.fill('eclawPaidUsd', ECLAW_APP, start, today);
            return {};
        }));

        // 兒童 App 遊玩量 (#431)：國小認字寫字與ㄅㄆㄇ的匿名事件（#383 收進
        // kids_event_daily），由中樞後端直接讀彙總，不經讀回金鑰、不進瀏覽器。
        // 讀不到只讓這個 section 缺失，不拖垮整個 hub/data。
        await section('kidsEvents', () => readOnly(getPool(), async query => {
            const since = isoDay(dayIndex(today) - KIDS_EVENTS_DAYS + 1);
            let rows, firsts;
            try {
                rows = (await query(`SELECT day::text AS day, app, event, SUM(count)::bigint AS n FROM kids_event_daily WHERE day >= $1::date AND event IN ('app_open', 'first_complete', 'return') GROUP BY day, app, event ORDER BY day`, [since])).rows;
                firsts = (await query('SELECT app, MIN(day)::text AS first FROM kids_event_daily GROUP BY app')).rows;
            } catch (error) {
                // The table is created by the kids-events receiver on its
                // first event; before that there is simply no data yet, not a
                // failure: both apps read as "尚未有資料".
                if (/relation "kids_event_daily" does not exist/.test(error.message)) { rows = []; firsts = []; }
                else throw error;
            }
            kidsEvents = buildKidsEvents({ rows, firsts, since, generatedAt });
            return { generatedAt: kidsEvents.generatedAt, startedAt: kidsEvents.startedAt };
        }));

        // 兒童爆款影片逐日觀看數 (#712, Hank #333): muse-1 每日送入的逐日
        // 統計 (POST /video-views)，總覽顯示。讀不到只缺這個 section；
        // 表還沒建 (還沒第一筆) 是空狀態，不是錯誤，不補假 0。
        await section('videoViews', () => readOnly(getPool(), async query => {
            const since = isoDay(dayIndex(today) - 13);
            const { rows, meta, producers, deliveries, olderTotals, videoQuota, reconcile, kinds } = await hubVideoViews.readRows(query, since);
            videoViews = hubVideoViews.buildVideoViews({ rows, meta, producers, deliveries, olderTotals, videoQuota, reconcile, kinds, today, generatedAt });
            return { generatedAt, latestDate: videoViews.latestDate };
        }));

        // The hub's own tables are created on first use, so a server that has not recorded a probe yet still answers.
        const ownTables = hubStore.prepare(getPool()).catch(() => null);

        // Daily counts and current totals handed over by the operator's collector (game servers, Wishlist…).
        await section('imports', () => ownTables.then(() => readOnly(getPool(), async query => {
            const known = new Set(apps.map(app => app.id)), imported = await hubStore.readImports(query, start);
            for (const row of imported.rows) if (known.has(row.app_id) && hubStore.IMPORT_METRICS.includes(row.metric)) daily.add('x.' + row.metric, row.app_id, row.day, Number(row.value));
            for (const row of imported.facts) {
                if (!known.has(row.app_id)) continue;
                (latest.facts[row.app_id] || (latest.facts[row.app_id] = {}))[row.key] = { ...row.value, source: row.source, observedAt: new Date(row.observed_at).getTime() };
            }
            // Per-service resources (Railway): traffic, CPU, memory, space and the latest deployment.
            infra = (imported.infra || []).filter(row => row.value && typeof row.value === 'object').map(row => ({ ...row.value,
                apps: (row.value.apps || []).filter(app => known.has(app)), source: row.source, observedAt: new Date(row.observed_at).getTime() }))
                .sort((a, b) => String(a.project).localeCompare(String(b.project)) || String(a.name).localeCompare(String(b.name)));
            return { collectors: Object.fromEntries(imported.sources.map(row => [row.id, { collectedAt: new Date(row.collected_at).getTime(), importedAt: new Date(row.imported_at).getTime(),
                values: row.detail && row.detail.values, notes: (row.detail && row.detail.notes) || [],
                // A usage meter the source carries instead of app numbers (Claude's weekly limit).
                ...(row.detail && row.detail.quota ? { quota: row.detail.quota } : {}),
                // Agent 動態 rides this answer instead of a route of its own (no extra query, no extra request).
                ...(row.id === 'agents' && row.detail && row.detail.agents ? { agents: row.detail.agents } : {}) }])) };
        })));

        await section('services', () => ownTables.then(() => readOnly(getPool(), async query => { services = await hubStore.readProbes(query, generatedAt); return {}; })));

        // Problem reports from every app, and the alert schedule's notes (Hank, 2026-11-13).
        let inbox = { feedback: [], notes: [], mutes: [], acks: [], days: hubInbox.FEEDBACK_DAYS };
        await section('inbox', async () => {
            await hubInbox.prepare(getPool());
            const read = await readOnly(getPool(), async query => {
                const inboxRead = await hubInbox.readInbox(query, { now: generatedAt, appIds: new Set(apps.map(app => app.id)) });
                // 待裁決警示與 inbox 同一唯讀交易讀（不建表、不另開連線）。
                inboxRead.decisions = await hubDecisions.listDecisions(query).catch(() => []);
                return inboxRead;
            });
            // 12/21 Hank #350：警示自己的圖也要帶出去（漏帶的話警示頁、alert.list 都看不到圖）
            inbox = { feedback: read.feedback, notes: read.notes, mutes: read.mutes, acks: read.acks || [], days: read.days,
                decisions: read.decisions || [], alertImages: read.alertImages || {}, alertVideos: read.alertVideos || {} };
            return { partial: read.partial };
        });

        try {
            const stats = typeof getDeviceStats === 'function' ? getDeviceStats() : null;
            if (stats) eclaw.devices = { total: count(stats.devices), entities: count(stats.entities), boundEntities: count(stats.boundEntities) };
        } catch (error) {
            console.error('[AiHankAppsHub] device stats unavailable:', error.message);
        }

        const accounts = accountRows(apps, eclaw, latest.facts, sources);
        return { success: true, schemaVersion: 1, generatedAt, timeZone: TIME_ZONE, today, apps,
            daily: { start, days: HISTORY_DAYS, series: daily.toJSON() }, latest, eclaw, services, infra, accounts, inbox, kidsEvents, videoViews, sources };
    }

    return {
        // Concurrent requests share one build; the answer is reused for two minutes.
        load({ fresh = false } = {}) {
            if (!fresh && cache && now() - cache.at < CACHE_MS) return Promise.resolve(cache.payload);
            if (!pending) {
                pending = build().then(payload => { cache = { at: now(), payload }; return payload; }).finally(() => { pending = null; });
            }
            return pending;
        },
        // After the page's own write (a mute, a confirmation), the next answer is built fresh.
        invalidate() { cache = null; },
    };
}

// ---- alerts by notification ID ---------------------------------------------------------------------------------------
// Hank, 2026-11-11: every alert on the page carries a notification ID an AI can use to look the problem up. The alerts
// are computed by the page's own data layer (hub-data.js) from the hub answer and the public operations API; to give
// exactly the same alerts, IDs and reasons, the server runs that same file in a sandbox with a stand-in fetch.
// Only the hub answer, the latest service checks and the two public ops reads (catalog, latest) are reachable from it.
const OPS_CATALOG = '/api/aihankapps/ops/catalog', OPS_LATEST = '/api/aihankapps/ops/latest';
const ALERTS_CACHE_MS = 20 * 1000;
const taipeiTime = ms => (Number.isFinite(ms) && ms > 0 ? new Date(ms + TAIPEI_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ') + ' (Asia/Taipei)' : null);
function defaultFetchOps(url) {
    return fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + url, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(8000) });
}
// How long reads must keep failing before it counts as 營運數據讀不到 or 沒有回應: the page's own rule (hub-data.js
// DOWN_AFTER, 2026-12-15; a test keeps the two equal). One failed read says little: a server switching to a new deployment
// answers 503 on every /api route until its data is loaded (several seconds), and a read after that is fine.
const DOWN_AFTER_MS = 90 * 1000;
// A computation that is allowed to wait (the operator script) reads again this often after a failure, until a read works
// or the run has lasted DOWN_AFTER_MS: the last read is made when the run reaches that length. Reads keep to that schedule
// however long each one takes, so the whole wait is about DOWN_AFTER_MS. WATCH_READS bounds the loop even if the clock
// does not move.
const WATCH_EVERY_MS = 15 * 1000;
const WATCH_READS = Math.ceil(DOWN_AFTER_MS / WATCH_EVERY_MS) + 2;
const nextReadIn = ({ first, reads, until, t }) => Math.max(0, Math.min(first + reads * WATCH_EVERY_MS, until) - t);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const dropBody = res => { try { if (res && res.body && typeof res.body.cancel === 'function') Promise.resolve(res.body.cancel()).catch(() => {}); } catch (_) { /* nothing to free */ } };
// This computation runs once and has no earlier reads of its own, unlike the page. A failed read of ops/latest is judged by
// the run of failures it belongs to: the run the ops server itself remembers (failingSince in its failing answer, kept per
// route across every reader, aihankapps-ops.js), or, when the answer carries none (a server still starting answers its own
// 503, a loopback read can get no answer at all), a run that begins with this read. With `watch` (the operator script, which
// can afford to wait) it then reads again every WATCH_EVERY_MS until a read works or the run has lasted DOWN_AFTER_MS; without
// it (the /alerts answer, which must not hold a request for 90 seconds) the first answer stands. Either way hub-data's own
// rule decides, with the run handed to it as the page's memory would be (ops.failedSince).
function createAlerts({ loadHub, latestServices, fetchOps = defaultFetchOps, now = Date.now, pageDir = PAGE_DIR, wait = pause, watch = false }) {
    let cache = null, pending = null;
    // A read that throws (nothing answered on loopback) counts as a failed answer. The page would call that its own
    // connection and keep its copy until its next read; this computation has neither a copy nor a next read.
    const askOps = async url => { try { return await fetchOps(url); } catch (_) { return { ok: false, status: 502, json: async () => ({}) }; } };
    async function readLatest() {
        let first = 0;
        for (let reads = 1; ; reads++) {
            const t = now(), res = await askOps(OPS_LATEST);
            if (res.ok) return { res };
            let body = null;
            try { body = await res.json(); } catch (_) { body = null; }
            first = first || t;
            const after = now(), told = Number(body && body.failingSince);
            const since = Number.isFinite(told) && told > 0 && told <= after ? Math.min(told, first) : first;
            if (!watch || after - since >= DOWN_AFTER_MS || reads >= WATCH_READS) return { res: { ok: false, status: res.status, json: async () => body || {} }, since };
            await wait(nextReadIn({ first, reads, until: since + DOWN_AFTER_MS, t: after }));
        }
    }
    async function compute() {
        const code = await fs.promises.readFile(path.join(pageDir, 'hub-data.js'), 'utf8');
        // Everything hub-data asks for, read first and side by side; then the computation's clock is set to the end of it.
        const [hubAnswer, services, firstCatalog, latest] = await Promise.all([loadHub(), latestServices(), askOps(OPS_CATALOG), readLatest()]);
        let catalog = firstCatalog;
        // A catalog read that failed in the same seconds as a failed latest read this computation waited out is read once more.
        if (!catalog.ok && watch && latest.res.ok) { dropBody(catalog); catalog = await askOps(OPS_CATALOG); }
        if (!catalog.ok) dropBody(catalog);
        const at = now();
        const reply = body => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) });
        const stub = async url => {
            if (url === '/api/aihankapps/hub/data') return reply(hubAnswer);
            if (url === '/api/aihankapps/hub/services') return reply(services);
            if (url === OPS_CATALOG) return { ok: catalog.ok, status: catalog.status, json: () => catalog.json() };
            if (url === OPS_LATEST) return { ok: latest.res.ok, status: latest.res.status, json: () => latest.res.json() };
            return { ok: false, status: 404, json: async () => ({}) };     // series etc. are not needed for alerts
        };
        const sandbox = { window: {}, fetch: stub, encodeURIComponent, Date: class extends Date { static now() { return at; } } };
        vm.runInNewContext(code, sandbox, { timeout: 2000, filename: 'hub-data.js' });
        const D = sandbox.window.HubData;
        // The run this failed read belongs to, as the page would remember it (hub-data.js applyOps): it is down only once the
        // run has lasted D.OPS_DOWN_AFTER, and its `since` is the run's first failure.
        if (!latest.res.ok) { D.ops.failedSince = latest.since; D.ops.failedAt = at; }
        await D.load();
        const rules = {};
        D.RULES.forEach(r => { rules[r[0]] = { scope: r[1], condition: r[2] }; });
        const alerts = JSON.parse(JSON.stringify(D.ALERTS)).map(a => {
            const basisTaipei = {};
            Object.keys(a.basis || {}).forEach(k => { if (/At$/.test(k) && typeof a.basis[k] === 'number') basisTaipei[k] = taipeiTime(a.basis[k]); });
            return { id: a.ref, type: a.id, severity: a.sev, title: a.title, detail: a.detail, rule: a.rule, condition: (rules[a.rule] || {}).condition || null,
                scope: (rules[a.rule] || {}).scope || null, source: a.source, app: a.app, apps: a.apps, since: a.since, sinceTaipei: taipeiTime(a.since),
                basis: a.basis, basisTaipei, view: a.go ? '/AiHankApps/hub/#' + a.go : '/AiHankApps/hub/#alerts',
                // What the alert schedule decided (null = not looked at yet); a problem report's own words; what Hank is asked to do.
                triage: a.triage || null, quote: a.quote || null, ask: a.ask || null,
                // Hank pressed 確認 on the page (null = he has not): when, and the countermeasure he wrote with it, if any.
                ack: a.ack ? { at: a.ack.at, atTaipei: taipeiTime(a.ack.at), plan: a.ack.plan || null, planAt: a.ack.planAt || null, ask: a.ack.ask || null, choice: a.ack.choice || null } : null,
                // 警示直接掛圖 (12/21 Hank #350): the images on this alert, each fetchable as the original at its url.
                images: (a.images || []).map(i => ({ id: i.id, filename: i.filename, size: i.size, url: i.url })),
                videos: (a.videos || []).map(v => ({ id: v.id, filename: v.filename, size: v.size, seconds: v.seconds, url: v.url })) };
        });
        // Every recent confirmation, including those whose alert has cleared since: a countermeasure is an instruction to
        // the schedule, and it is `answered` once the schedule has written a note on that ID after it.
        const inbox = JSON.parse(JSON.stringify(D.inbox || {})), noteOf = {}, active = new Set(alerts.map(a => a.id));
        (inbox.notes || []).forEach(n => { if (n && n.ref) noteOf[n.ref] = n; });
        const acks = (inbox.acks || []).map(k => {
            const n = noteOf[k.ref];
            return { id: k.ref, title: k.title || null, at: k.at, atTaipei: taipeiTime(k.at), plan: k.plan || null, planAt: k.planAt || null, ask: k.ask || null, choice: k.choice || null, active: active.has(k.ref),
                answered: !!(k.plan && n && n.updatedAt >= k.planAt), triage: n ? { state: n.state, note: n.note, at: n.updatedAt } : null };
        });
        return { computedAt: at, computedAtTaipei: taipeiTime(at), alerts, acks };
    }
    return {
        load({ fresh = false } = {}) {
            if (!fresh && cache && now() - cache.at < ALERTS_CACHE_MS) return Promise.resolve(cache.answer);
            if (!pending) pending = compute().then(answer => { cache = { at: now(), answer }; return answer; }).finally(() => { pending = null; });
            return pending;
        },
        invalidate() { cache = null; },
        // Exact notification ID first; otherwise the same alert type (the ID changes when the problem or its start changes).
        find(answer, id) {
            const exact = answer.alerts.find(a => a.id === id);
            if (exact) return { alert: exact, matchedBy: 'id' };
            const type = String(id).split(/[.@]/)[0];
            const same = answer.alerts.find(a => a.type === type);
            return same ? { alert: same, matchedBy: 'type' } : null;
        },
    };
}

// ---- access -----------------------------------------------------------------------------------------------------------
// 12/19 (cost): `no-transform` makes compression() skip the response, so every hub API reply went out uncompressed: the
// board list is ~1 MB per call and the Mac tools read it about twice a minute (eclaw sent 7.45 GB/day, ~$11/month on
// Railway). API JSON keeps private + no-store (never cached anywhere) but drops no-transform so gzip applies; pages keep it.
function apiHeaders(req, res, next) {
    privateHeaders(req, res, () => {
        res.set('Cache-Control', 'private, no-store, max-age=0');
        next();
    });
}
function privateHeaders(_req, res, next) {
    res.set({
        'Cache-Control': 'private, no-store, no-transform, max-age=0',
        'CDN-Cache-Control': 'no-store',
        'Cloudflare-CDN-Cache-Control': 'no-store',
        Pragma: 'no-cache',
        Expires: '0',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow',
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Frame-Options': 'SAMEORIGIN',
        'Content-Security-Policy': CONTENT_SECURITY_POLICY,
    });
    res.vary('Cookie');
    res.vary('Authorization');
    res.vary('Origin');
    next();
}

// Ask an existing auth middleware for its decision without letting it answer the browser: it gets a stand-in response
// that only records the status. The middleware itself is not changed or re-implemented. Whatever it calls on the
// stand-in is accepted (headers, cookies…), so a later change to the middleware cannot make this throw; anything
// that ends a response counts as a refusal, and a redirect counts as "not signed in".
const ENDS_RESPONSE = new Set(['json', 'jsonp', 'send', 'end', 'render', 'sendFile', 'download']);
function decide(middleware, req) {
    return new Promise(resolve => {
        let settled = false, status = 200;
        const settle = value => { if (!settled) { settled = true; resolve(value); } };
        const refuse = code => settle({ pass: false, status: code });
        const probe = new Proxy({}, {
            get(_target, name) {
                if (typeof name !== 'string' || name === 'then') return undefined;
                if (name === 'statusCode') return status;
                if (name === 'headersSent') return false;
                if (name === 'status') return code => { status = code; return probe; };
                if (name === 'sendStatus') return code => { refuse(code); return probe; };
                if (name === 'redirect') return () => { refuse(401); return probe; };
                if (ENDS_RESPONSE.has(name)) return () => { refuse(status); return probe; };
                return () => probe;
            },
        });
        try { middleware(req, probe, error => settle(error ? { pass: false, status: 500 } : { pass: true })); } catch (_) { refuse(500); }
    });
}

// Hub reader key (Hank, 2026-12-10: 「我要你自己找問題就是不要人為介入」): a Claude Code session looks up the alerts and the
// problem reports behind them by itself, without an administrator's browser session (which expires after 7 days). One long
// random key, the Railway variable AIHANKAPPS_HUB_READ_KEY, sent as `Authorization: Bearer <key>`. It opens GET/HEAD of
// /alerts and /alerts/<ID> only, with the same answers an administrator gets there; every other path and every write still
// needs the administrator session. Unset, or shorter than READ_KEY_MIN characters: there is no key.
const READ_KEY_MIN = 32;
const READER_PATH = /^\/alerts(?:\/[^/]+)?\/?$/;
function readerKey(value) {
    const key = typeof value === 'string' ? value.trim() : '';
    return key.length >= READ_KEY_MIN && !/\s/.test(key) ? key : null;
}
function readerKeyMatches(req, key) {
    if (!key) return false;
    const header = req.get('authorization');
    const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
    if (!match) return false;
    const digest = value => crypto.createHash('sha256').update(value).digest();
    return crypto.timingSafeEqual(digest(match[1]), digest(key));
}

const rates = new Map();
function limited(req) {
    const now = Date.now();
    if (rates.size >= 5000) for (const [key, value] of rates) if (value.until <= now) rates.delete(key);
    const key = crypto.createHash('sha256').update(visitorOf(req)).digest('hex');
    let rate = rates.get(key);
    if (!rate || rate.until <= now) {
        if (rates.size >= 5000 && !rate) return true;
        rate = { count: 0, until: now + 60000 };
        rates.set(key, rate);
    }
    return ++rate.count > 120;
}

function createRouters(options) {
    const { authMiddleware, adminMiddleware, getPool, getAuthPool, isReady, pageDir = PAGE_DIR } = options || {};
    if ([authMiddleware, adminMiddleware, getPool, getAuthPool, isReady].some(fn => typeof fn !== 'function')) throw new Error('Admin hub requires existing auth, admin and readiness middleware');
    const data = createData(options);
    const probes = hubStore.createProbes({ getPool, fetchImpl: options.fetchImpl, now: options.now });
    const unavailable = res => res.status(503).json({ success: false, error: 'Admin hub unavailable' });
    const clock = options.now || Date.now;
    const alerts = createAlerts({ loadHub: () => data.load(), latestServices: () => ({ success: true, checkedAt: clock(), services: probes.latest() }),
        fetchOps: options.fetchOps, wait: options.wait, now: clock, pageDir });

    const passcodeLogin = hubPasscodeLogin.create({ getPool,
        secret: options.mailboxSecret || options.strayMapSigningSecret, now: clock });
    // 'admin' | 'member' (signed in, not an administrator) | 'anonymous' | 'error'
    async function who(req) {
        const auth = await decide(authMiddleware, req);
        if (!auth.pass) return auth.status === 401 ? 'anonymous' : 'error';
        const admin = await decide(adminMiddleware, req);
        return admin.pass ? 'admin' : admin.status === 403 ? 'member' : 'error';
    }
    // 看板卡 1420：記住裝置 + 待裁決計數 + 推播註冊。Dot 四項必修接通：
    // 裝置身分統一接入既有 API 授權（sessionIdentity/isAdmin/adminOnly 閘門都認裝置身分，
    // 與通行碼 session 同權限邊界、管理者裝置同管理者），不再只有頁面與計數認裝置。
    // 逐帳戶隔離：裝置綁單一身分（管理者有帳號 id 時綁 admin:<id>）；同瀏覽器出現不同
    // 正式登入（換帳號）或非管理者帳號（權限變化）時，舊裝置與其推播註冊同步撤銷。
    const adminKeyOf = req => {
        const u = req.user || {};
        const id = u.userId || u.id;
        // 沒有帳戶 id 就無法以當前伺服器帳戶權限核實裝置身分：不發裸 'admin' 裝置。
        return id ? 'admin:' + String(id).slice(0, 120) : null;
    };
    // Dot 三項1：裝置身分每次使用都以當前伺服器帳戶權限核實。管理者查
    // user_accounts.is_admin（同 adminMiddleware 的權限來源）；帳戶被降權/刪除
    // 回 false 同步撤銷裝置，查詢失敗 throw（無法確認不放行、不誤殺）。
    // 通行碼身分以身分清單+停用清單為當前權限；裸 'admin' 無法核實回 false。
    async function verifyDeviceIdentity(id) {
        if (hubApp1420.isAdminIdentity(id)) {
            if (id === 'admin') return false;
            const rows = (await getAuthPool().query(
                'SELECT is_admin FROM user_accounts WHERE id = $1', [id.slice('admin:'.length)])).rows;
            return !!(rows[0] && rows[0].is_admin === true);
        }
        return hubMailbox.IDENTITIES.includes(id) && !hubMailbox.disabledOf().has(id);
    }
    // Dot 三項2：登入世代綁裝置（記住裝置）或正式 session（通行碼 jti／管理者
    // session cookie 雜湊）+身分+通行碼版本；登出/撤銷/換帳號/重新登入後世代
    // 不同，舊世代角標更新一律不套用。只回雜湊，不外露 session 值。
    function generationOf(req, id, device) {
        let material = 'primary';
        if (device) material = 'device:' + device.id;
        else {
            const session = passcodeLogin.sessionOf ? passcodeLogin.sessionOf(req) : null;
            if (session && session.jti && !session.expired) material = 'passcode:' + session.jti;
            else {
                const cookies = String(req.get('cookie') || '').split(';')
                    .map(c => c.trim()).filter(c => c && !c.startsWith(hubApp1420.DEVICE_COOKIE + '=')).join(';');
                if (cookies) material = 'session:' + crypto.createHash('sha256').update(cookies).digest('hex');
            }
        }
        return crypto.createHash('sha256')
            .update([id, material, hubMailbox.versionOf()].join('|')).digest('hex').slice(0, 32);
    }
    async function primaryIdentityOf(req) {
        const passcode = passcodeLogin.identityOf(req);
        if (passcode) return passcode;
        return await who(req) === 'admin' ? adminKeyOf(req) : null;
    }
    let hubApp;
    // 解析裝置身分（每請求一次，結果放 req 供同步 sessionIdentity 讀）：
    // 無裝置 cookie 直接跳過（不增加既有請求成本）；失效/換帳號/失權時撤銷並清 cookie。
    async function resolveDevice(req, res) {
        if (req._hubDeviceResolved) return req._hubDevice || null;
        req._hubDeviceResolved = true;
        req._hubDevice = null;
        if (!String(req.get('cookie') || '').includes(hubApp1420.DEVICE_COOKIE + '=')) return null;
        let device;
        try {
            device = await hubApp.deviceOf(req);
        } catch (_) { return null; } // 無法確認當前權限：不放行、不清 cookie、不誤殺裝置
        if (!device) { // 撤銷/過期/換通行碼/停用/降權：清 cookie，之後照未登入走、角標由客戶端清除
            if (res) hubApp.clearDeviceCookie(res);
            return null;
        }
        const visitor = await who(req);
        if (visitor === 'error') return null; // 伺服器帳戶狀態無法確認：裝置不放行（不撤銷）
        const primary = passcodeLogin.identityOf(req) || (visitor === 'admin' ? adminKeyOf(req) : null);
        if (visitor === 'member' || (primary && !hubApp1420.sameIdentity(device.identity, primary))) {
            // 撤銷交易失敗不放行、不清 cookie（revokeIfMismatch 成功才清），
            // 下次請求同路徑重試到裝置+推播兩者皆完成，不把半套當完成。
            await hubApp.revokeIfMismatch(req, res, primary || 'member').catch(() => {});
            return null;
        }
        req._hubDevice = device;
        return device;
    }
    const deviceIdentityOf = req => (req._hubDevice ? req._hubDevice.identity : null);
    // 既有模組的 sessionIdentity 是同步讀的：通行碼 session 或非管理者裝置身分（同權限邊界）；
    // 管理者裝置走 isAdmin（同管理者 session，sessionIdentity 本來就是 null）。
    const sessionIdentitySync = req => passcodeLogin.identityOf(req)
        || (deviceIdentityOf(req) && !hubApp1420.isAdminIdentity(deviceIdentityOf(req)) ? deviceIdentityOf(req) : null);
    const isAdminDevice = async req => hubApp1420.isAdminIdentity((await resolveDevice(req).catch(() => null) || {}).identity);
    // 看板卡1476: 已核實裝置綁的帳號編號,交同一個本人判斷(名單只在伺服器設定)。
    // _hubDevice 只在 resolveDevice 核實通過後才有(當前管理者權限、未撤銷、
    // 未換通行碼 epoch、與正式登入不衝突);通行碼裝置身分非 admin:<id> 回 null。
    const verifiedOwnerUserIdOf = req => {
        const id = deviceIdentityOf(req);
        return id && hubApp1420.isAdminIdentity(id) && id !== 'admin'
            ? id.slice('admin:'.length) : null;
    };
    hubApp = hubApp1420.create({ getPool, now: clock,
        primaryIdentityOf, verifyIdentity: verifyDeviceIdentity, generationOf,
        identityOf: async req => await primaryIdentityOf(req)
            || ((await resolveDevice(req).catch(() => null)) || {}).identity || null,
        loadAlerts: () => alerts.load({}),
        audit: (req, id, action, result) => passcodeLogin.audit(req, id, action, result) });
    // 看板卡 1420 Mac event47871：待裁決件數變動背景送推播（不 await、不拖慢
    // 裁決）；watcher 每分鐘核一次件數（新警示/外部處理也送），件數沒變不送。
    const scheduleBadgePush = () => { void hubApp.checkBadgePush().catch(() => {}); };
    if (process.env.NODE_ENV !== 'test') hubApp.startBadgePushWatcher();
    function readOnlySameOrigin(req, res, next) {
        const origin = req.get('origin');
        if (origin && !['https://eclawbot.com', 'https://www.eclawbot.com'].includes(origin)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
        if (!['GET', 'HEAD'].includes(req.method)) return res.status(405).set('Allow', 'GET, HEAD').json({ success: false, error: 'Read-only resource' });
        next();
    }
    const ready = (_req, res, next) => (isReady() ? next() : unavailable(res));
    // The API's only writes (Hank 2026-11-13): 「以後略過類似警告」 POST /mutes and DELETE /mutes/<type>, and 「確認」with an
    // optional countermeasure, POST /acks and DELETE /acks/<notification ID>; the 拾光 QA comments; and the 浪浪地圖 photo
    // review decisions, POST /stray-map/review/{photos,appeals,reports}/<id>/decision (Hank 2026-12-13). Only from the hub
    // page itself (the browser always sends Origin on these; a missing or foreign Origin is refused), and only for an
    // administrator.
    const MUTES = /^\/mutes(\/[A-Za-z0-9._:-]{1,120})?$/;
    const ACKS = /^\/acks\/[^/]{1,600}$/;
    function sameOriginApi(req, res, next) {
        if (['GET', 'HEAD'].includes(req.method)) return readOnlySameOrigin(req, res, next);
        const write = (req.method === 'POST' && (req.path === '/mutes' || req.path === '/acks' || req.path === '/qa/timehut/comments' || strayMapReview.canWrite(req.path)))
            || (req.method === 'DELETE' && ((MUTES.test(req.path) && req.path !== '/mutes') || ACKS.test(req.path)));
        if (!write) return res.status(405).set('Allow', 'GET, HEAD').json({ success: false, error: 'Read-only resource' });
        if (!['https://eclawbot.com', 'https://www.eclawbot.com'].includes(req.get('origin') || '')) return res.status(403).json({ success: false, error: 'Same-origin access required' });
        next();
    }

    // ---- the page: /AiHankApps/hub/ ----
    // A file is read again only when its time changes, and carries a fingerprint of its *content* (a weak ETag). Not of its
    // time: every release rewrites the times, so a time-based validator would change on each release even for identical files.
    // index.html is sent with the page version written in (hub-commander.js compares it with the one the chat poll answers,
    // which is the same constant), and with the version on the addresses of the files it shares with the portfolio: those may
    // be kept by the browser without asking, so after a reload the page could otherwise run an old copy as the new version.
    const files = new Map();
    function versionedIndex(body) {
        const version = encodeURIComponent(hubCommander.APP_VERSION);
        return Buffer.from(body.toString('utf8')
            .replace('<meta name="hub-page-version" content="">', '<meta name="hub-page-version" content="' + version + '">')
            .replace(/((?:src|href)=")((?:\.\.\/shared|\/AiHankApps\/ops)\/[^"?]+\.(?:js|css))(\?[^"]*)?"/g,
                (_all, attribute, file, query) => attribute + file + (query ? query + '&amp;' : '?') + 'hub=' + version + '"'));
    }
    function pageFile(name) {
        const file = path.join(pageDir, name), stat = fs.statSync(file), hit = files.get(name);
        if (hit && hit.mtimeMs === stat.mtimeMs) return hit;
        const source = fs.readFileSync(file), body = name === 'index.html' ? versionedIndex(source) : source;
        const read = { mtimeMs: stat.mtimeMs, body, etag: 'W/"' + crypto.createHash('sha256').update(body).digest('hex').slice(0, 32) + '"' };
        files.set(name, read);
        return read;
    }
    const page = express.Router();
    page.use(privateHeaders, ready, readOnlySameOrigin);
    page.use(async (req, res, next) => {
        // 看板卡 1420：manifest 與圖示公開可抓（Hank 核准），只放安裝資訊，中樞內容照舊登入。
        if (req.method === 'GET' && req.path === '/manifest.webmanifest') {
            res.set({ 'Cache-Control': 'public, max-age=3600', 'Content-Type': 'application/manifest+json; charset=utf-8' });
            res.removeHeader('Pragma'); res.removeHeader('Expires');
            return res.send(JSON.stringify(hubApp1420.MANIFEST));
        }
        // 公開圖示與 sw.js 走專屬路徑，不放寬既有頁面檔的登入檢查（eclaw-icon.png 照舊要登入）。
        // sw.js scope 僅 hub（本路由掛在 hub 路徑下），快取只限公開靜態殼，見 sw.js。
        const publicShell = { '/app-icon.png': ['icons/hub-512.png', 'image/png'],
            '/icons/hub-192.png': ['icons/hub-192.png', 'image/png'],
            '/icons/hub-512.png': ['icons/hub-512.png', 'image/png'],
            '/icons/hub-maskable-512.png': ['icons/hub-maskable-512.png', 'image/png'],
            '/icons/hub-180.png': ['icons/hub-180.png', 'image/png'],
            '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'] }[req.path];
        if (req.method === 'GET' && publicShell) {
            try {
                let body; try { body = fs.readFileSync(path.join(pageDir, publicShell[0])); }
                catch (_) { body = Buffer.from(fs.readFileSync(path.join(pageDir, publicShell[0] + '.b64'), 'utf8').trim(), 'base64'); }
                res.set({ 'Cache-Control': 'public, max-age=86400', 'Content-Type': publicShell[1], 'Content-Length': String(body.length) });
                res.removeHeader('Pragma'); res.removeHeader('Expires');
                return res.end(body);
            } catch (_) { return unavailable(res); }
        }
        const visitor = await who(req);
        // 裝置身分進頁面：驗證+滑動延長（400 天）；換帳號/非管理者帳號時 resolveDevice 已撤銷舊裝置。
        const resolved = await resolveDevice(req, res).catch(() => null);
        // touch 失敗（無法確認權限/延長寫入失敗）不放行裝置，不退回未延長的舊紀錄。
        const device = resolved ? await hubApp.touch(req, res).catch(() => null) : null;
        if (visitor === 'admin' || passcodeLogin.identityOf(req) || device) {
            if (req.method === 'GET' && req.path === '/login') return res.redirect(302, req.baseUrl + '/');
            return next();
        }
        // Passcode login page (看板 #121): the form and its script are the only public page files.
        if (req.method === 'GET' && req.path === '/login') return res.status(200).type('html').send(PASSCODE_LOGIN_PAGE);
        if (req.method === 'GET' && req.path === '/hub-passcode-login.js') return next();
        // Someone opening the page in a browser is sent to sign in, or told plainly; scripts and styles just get the status.
        const navigating = req.method === 'GET' && (req.path === '/' || req.path === '/index.html') && /text\/html/.test(req.get('accept') || '');
        if (visitor === 'anonymous') return navigating ? res.redirect(302, req.baseUrl + '/login') : res.status(401).json({ success: false, error: 'Not authenticated' });
        if (visitor === 'member') return navigating ? res.status(403).type('html').send(FORBIDDEN_PAGE) : res.status(403).json({ success: false, error: 'Admin access required' });
        return unavailable(res);
    });
    page.get(['/', '/index.html'], (req, res, next) => {
        // Relative script and style URLs need the trailing slash.
        if (req.path === '/' && !req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(308, req.baseUrl + '/');
        req.url = '/index.html';
        next();
    });
    // 12/26 急件 5795: a signed-in muse that is not on duty may not read the seat, commands or duty chat; the page used to ask
    // anyway and got a 403 every 10 seconds. Tell it up front. Everyone else gets index.html exactly as before.
    async function outsideChat(req) {
        const id = sessionIdentitySync(req);
        return !!id && !['commander', 'console'].includes(id) && id !== await hubCommander.currentHolder(getPool());
    }
    page.get('/:name', async (req, res) => {
        const type = Object.prototype.hasOwnProperty.call(PAGE_FILES, req.params.name) ? PAGE_FILES[req.params.name] : null;
        if (!type) return res.status(404).json({ success: false, error: 'Admin hub page not found' });
        let file;
        try { file = pageFile(req.params.name); } catch (error) {
            console.error('[AiHankAppsHub] page file unavailable:', error.message);
            return unavailable(res);
        }
        // 12/25: the scripts, styles and icon (every page file but index.html) were sent whole and uncompressed on every
        // visit. Now the browser may keep its copy but must ask each time (`no-cache`): unchanged content is answered 304
        // with no body, and without `no-transform` compression() applies. Who gets in was decided above and comes first, so
        // a visitor or a non-administrator holding an old fingerprint still gets 401/403, never 304. Deliberately no
        // max-age or immutable: releases are frequent, and an old script stuck in a phone is worse than a slow one. These
        // files are in the public repository; index.html, the login page, refusals and the API keep their headers.
        if (req.params.name !== 'index.html') {
            res.set({ 'Cache-Control': 'private, no-cache', ETag: file.etag, Vary: 'Accept-Encoding' });
            res.removeHeader('Pragma');
            res.removeHeader('Expires');
            if (req.fresh) return res.status(304).end();
        }
        let body = file.body;
        if (req.params.name === 'index.html' && await outsideChat(req)) {
            body = Buffer.from(body.toString('utf8')
                .replace('<meta name="hub-page-version"', '<meta name="hub-commander-reader" content="no">\n<meta name="hub-page-version"'));
        }
        res.set('Content-Type', type).set('Content-Length', String(body.length));
        return req.method === 'HEAD' ? res.end() : res.end(body);
    });
    page.use((_req, res) => res.status(404).json({ success: false, error: 'Admin hub page not found' }));

    // ---- the API: /api/aihankapps/hub/ ----
    const api = express.Router();
    api.use(apiHeaders);
    // 看板卡 1420：先解析裝置身分（有 cookie 才查），之後所有既有 API 授權統一認裝置身分。
    api.use(async (req, res, next) => {
        // Set-Cookie 一律合併不覆蓋（裝置 cookie 清除/延長與登入 session cookie 同回應送出）。
        hubApp1420.mergeSetCookie(res);
        await resolveDevice(req, res).catch(() => null);
        next();
    });
    // #1464 收支總覽(看板卡1476 移到裝置解析後):本人裝置同本人正式登入;
    // sessionIdentitySync 擋通行碼 session/裝置,管理者裝置為 null 照常進本人判斷。
    hubFinance.mount(api, { getPool, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret,
        who: async req => verifiedOwnerUserIdOf(req) ? 'admin' : who(req),
        ownerUserIds: options.ownerUserIds !== undefined ? options.ownerUserIds
            : (options.hubOwnerUserIds !== undefined ? options.hubOwnerUserIds : undefined),
        sessionIdentity: sessionIdentitySync, verifiedOwnerUserId: verifiedOwnerUserIdOf, now: clock });
    // 登出同步撤銷記住裝置（Dot 必修 2）：既有通行碼登出前先撤銷這台裝置+推播註冊+清 cookie，
    // 並讓後面 handler 的 Set-Cookie 與裝置清除 cookie 合併送出，不互相覆蓋。
    api.post('/passcode/logout', async (req, res, next) => {
        try {
            await hubApp.revokeCurrent(req, res);
        } catch (_) { // 撤銷寫入失敗不得回報登出成功
            return res.status(503).json({ success: false, error: 'Logout revocation failed', badgeClear: true });
        }
        req._hubDevice = null;
        next();
    });
    // 看板 #121: passcode login/logout/me/audit, before adminOnly. A passcode session may then use the
    // management API below, except the forbidden paths (enroll-codes, seat/switch, own permissions).
    passcodeLogin.mount(api);
    api.use(async (req, res, next) => {
        // 裝置 cookie 授權的寫入與通行碼 session 同規則：同源（CSRF）+稽核；禁止路徑只擋非管理者身分。
        const id = sessionIdentitySync(req) || deviceIdentityOf(req);
        if (id && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.path.startsWith('/passcode/')) {
            // Cookie-authenticated writes: same-origin only (CSRF), and audited like other management writes.
            const origin = req.get('origin');
            if (origin && !['https://eclawbot.com', 'https://www.eclawbot.com'].includes(origin)
                && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
                return res.status(403).json({ success: false, error: 'Same-origin access required' });
            }
            passcodeLogin.audit(req, id, 'management_api', req.method + ' ' + req.path);
        }
        if (id && !hubApp1420.isAdminIdentity(id) && hubPasscodeLogin.isForbiddenForPasscode(req.path, req.method)) {
            await passcodeLogin.audit(req, id, 'passcode_forbidden', req.method + ' ' + req.path);
            return res.status(403).json({ success: false, error: 'Passcode session cannot use this route', identity: id });
        }
        return next();
    });
    // 看板卡 1420 B段 API（裝置清單/撤銷/待裁決計數）：掛在 sameOriginApi 之前，
    // 模組內自做同源與登入/權限檢查，未登入不給私人資料與件數。
    hubApp.mountApi(api);
    // 中樞信箱 (派工 #25): mounted before sameOriginApi and adminOnly — a passcode derived from JWT_SECRET is the
    // only credential (the administrator session reads all and writes authorization); see aihankapps-hub-mailbox.js.
    // The administrator's session counts for a write only from the hub page itself (same rule as sameOriginApi), so
    // another site cannot post an authorization in Hank's name with his cookie.
    hubMailbox.mount(api, { getPool, secret: options.mailboxSecret || options.strayMapSigningSecret,
        isAdmin: async req => (['GET', 'HEAD'].includes(req.method) || ['https://eclawbot.com', 'https://www.eclawbot.com'].includes(req.get('origin') || ''))
            && (await who(req) === 'admin' || await isAdminDevice(req)) });
    // 中樞代寫 Wishlist (派工 #28 P1): a muse's hub passcode forwards whitelisted Wishlist admin calls, the admin
    // key added from this server's environment only; see aihankapps-hub-gateway.js. Mounted with the mailbox,
    // before sameOriginApi and adminOnly — the passcode is the only credential.
    hubMcp.mount(api, { getPool, secret: options.mailboxSecret || options.strayMapSigningSecret, now: options.now });
    hubGateway.mount(api, { getPool, secret: options.mailboxSecret || options.strayMapSigningSecret,
        env: options.gatewayEnv, fetchImpl: options.fetchWishlistGateway, now: options.now });
    // 原價查價共用（看板 #51）：領件鎖、查價記憶、寫入紀錄歷史；同通行碼，見 aihankapps-hub-retail.js。
    hubRetail.mount(api, { getPool, secret: options.mailboxSecret || options.strayMapSigningSecret,
        env: options.gatewayEnv, now: options.now,
        getHolder: () => hubCommander.currentHolder(getPool()) });
    // 總指揮席位 (看板 #38): seat, command queue and review records; same passcode/admin-session rule as the board.
    const hubAdmin = async req => {
        const origin = req.get('origin');
        const hubOrigin = ['https://eclawbot.com', 'https://www.eclawbot.com'].includes(origin);
        return (hubOrigin || (!origin && ['GET', 'HEAD'].includes(req.method)))
            && (await who(req) === 'admin' || await isAdminDevice(req));
    };
    hubCommander.mount(api, { getPool, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret,
        isAdmin: hubAdmin, sessionIdentity: sessionIdentitySync, verifiedOwnerUserId: verifiedOwnerUserIdOf, now: options.now,
        // Hank 本人接線（看板卡 1422，Mac 身分判定）：伺服器設定
        // HUB_OWNER_USER_IDS（帳號編號逗號分隔）由 Mac 設定，值不
        // 寫進程式／紀錄／回應；未設定時 commander 照非 Hank 處理。
        ownerUserIds: options.hubOwnerUserIds !== undefined
            ? options.hubOwnerUserIds : process.env.HUB_OWNER_USER_IDS });
    // 營運摘要 (看板 #50, G2): usage for every muse plus console-ingested pace/verifier/Dot/schedules;
    // administrator, commander, console and the current seat holder read, console alone writes.
    hubOps.mount(api, { getPool, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret,
        isAdmin: hubAdmin, sessionIdentity: sessionIdentitySync, now: options.now,
        onVideoLine: () => { data.invalidate(); alerts.invalidate(); } });
    // 任務看板 (派工 #29): agent passcode or the same-origin administrator session. The seat holder
    // additionally holds the commander's board powers (create/assign/accept/reopen/cancel/note).
    hubTasks.mount(api, { getPool, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret,
        isAdmin: hubAdmin, sessionIdentity: sessionIdentitySync, getHolder: () => hubCommander.currentHolder(getPool()),
        getDesk: holder => hubDeputy.current(getPool(), holder, options.now, hubCommander.usageOf), now: options.now });
    // 副指揮試行 (2026-12-28): deputies for the seat, one lock per card, the work list and the per-card timeline.
    hubDeputy.mount(api, { getPool, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret,
        isAdmin: hubAdmin, sessionIdentity: sessionIdentitySync, getHolder: () => hubCommander.currentHolder(getPool()),
        handbook: hubCommander.unreadHandbook, usageOf: hubCommander.usageOf, now: options.now });
    // 警示直接掛圖 (12/21 Hank #350): agents attach before/after images to the alert itself; same login as the board.
    hubAlertImages.mount(api, { getPool, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret,
        isAdmin: hubAdmin, sessionIdentity: sessionIdentitySync });
    // 警示直接播影片（看板 #1333）：一則一支，登入規則跟警示圖一樣。
    hubAlertVideos.mount(api, { getPool, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret,
        isAdmin: hubAdmin, sessionIdentity: sessionIdentitySync, onChange: () => { data.invalidate(); alerts.invalidate(); } });
    // 交件暫存 (2026-12-28): pictures an agent hands to the Mac side; listed agents send, the Mac identities read and
    // remove, 24 hours at most. The passcode is the only credential; see aihankapps-hub-drops.js.
    hubDrops.mount(api, { getPool, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret });
    // 待 Hank 裁決警示 (看板 #119, Hank #94): passcode creates, admin (Hank) alone replies.
    hubDecisions.mount(api, { getPool, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret,
        isAdmin: hubAdmin });
    // 看板 #293 item 6 backend batch: recent/pins cross-device sync, per identity.
    hubPrefs.mount(api, { getPool, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret,
        isAdmin: hubAdmin, sessionIdentity: sessionIdentitySync });
    // Muse 共好圈 Hank 管理總表＋公開總榜 (看板 #949)：同一本 #953 帳本 withCoop，
    // hank 全權、席位上的值班監督、commander/console Mac 查核、muse-1 執行；代班和核對人由值班指定。
    coopAdmin949.mount(api, { getPool, isReady, getHolder: () => hubCommander.currentHolder(getPool()), eagerScheduler: process.env.NODE_ENV !== 'test', secret: options.mailboxSecret || options.strayMapSigningSecret,
        isAdmin: hubAdmin, sessionIdentity: sessionIdentitySync });
    // 兒童爆款影片逐日觀看數 (看板 #712): muse-1 用通行碼每日送一筆逐日
    // 統計進總覽；寫入後讓 hub/data 快取失效，下一次讀就是新數字。
    hubVideoViews.mount(api, { getPool, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret,
        isAdmin: hubAdmin, sessionIdentity: sessionIdentitySync,
        todayOf: () => taipeiDay(clock()), onWrite: () => { data.invalidate(); alerts.invalidate(); } });
    // 聊聊代問 (2026-12-15, Hank: 「中樞密鑰應該要也可以讀到聊聊代問的資訊才對」): GET/HEAD /relay answers the pending count
    // and the relay rooms, reduced for an agent, to a hub passcode or the same-origin administrator session, like the
    // task board. Read-only: one read-only transaction, nothing written; see aihankapps-hub-relay.js.
    hubRelay.mount(api, { getPool, readOnly, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret,
        sessionIdentity: sessionIdentitySync,
        isAdmin: async req => {
            const origin = req.get('origin');
            const hubOrigin = ['https://eclawbot.com', 'https://www.eclawbot.com'].includes(origin);
            return (hubOrigin || (!origin && ['GET', 'HEAD'].includes(req.method)))
                && (await who(req) === 'admin' || await isAdminDevice(req));
        },
        now: options.now });
    // 意見回饋收件匣 (看板 #1038): GET/HEAD /feedback-inbox answers the feedback forms and Wishlist's partner form, masked, to
    // muse-15, muse-24, the commander, the current seat holder and the administrator session. Read-only; the Wishlist key
    // stays on this server; see aihankapps-hub-feedback-inbox.js.
    hubFeedbackInbox.mount(api, { getPool, readOnly, isReady, secret: options.mailboxSecret || options.strayMapSigningSecret,
        sessionIdentity: sessionIdentitySync, isAdmin: hubAdmin, getHolder: () => hubCommander.currentHolder(getPool()),
        env: options.gatewayEnv, fetchImpl: options.fetchWishlistGateway, now: options.now });
    // 客服信箱: POST /support-mail takes the mail program's signed copy of a message, keeps the masked text only, and the
    // inbox above lists it as `supportMail`. The signature is the only credential; see aihankapps-hub-support-mail.js.
    hubSupportMail.mount(api, { getPool, isReady, env: options.gatewayEnv, now: options.now });
    // Hank 存在後台的值 (2026-12-24): GET/HEAD /secrets[/<name>] answers this service's `hank_muse_*` variables to a hub
    // passcode (not duet-ro, not the browser session). Read-only, nothing else in the environment is reachable; see
    // aihankapps-hub-secrets.js.
    hubSecrets.mount(api, { secret: options.mailboxSecret || options.strayMapSigningSecret, env: options.secretsEnv, now: options.now });
    // 看板 #384：兩款兒童 App 家長頁意見回饋公開收件（免登入；同源 Origin、頻率限制、
    // 長度/分類白名單/蜜罐/去重在 hubInbox.submitParentFeedback）。掛在 sameOriginApi/adminOnly 之前。
    const feedbackRates = visitorCounts((rate, at) => rate.until <= at);
    api.post('/feedback', express.json({ limit: '8kb' }), async (req, res) => {
        if (!['https://eclawbot.com', 'https://www.eclawbot.com'].includes(req.get('origin') || '')
            && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.get('origin') || '')) {
            return res.status(403).json({ success: false, error: 'Same-origin access required' });
        }
        const now = Date.now();
        const key = crypto.createHash('sha256').update(visitorOf(req)).digest('hex');
        const rate = feedbackRates.get(key);
        if (!rate || rate.until <= now) feedbackRates.set(key, { count: 1, until: now + 60000 });
        else if (++rate.count > 5) return res.status(429).set('Retry-After', '60').json({ success: false, error: 'FEEDBACK_RATE' });
        try {
            const result = await hubInbox.submitParentFeedback(getPool(), req.body);
            data.invalidate(); alerts.invalidate();
            res.json({ success: true, ...result });
        } catch (error) {
            if (/^FEEDBACK_/.test(error.code || '')) return res.status(400).json({ success: false, error: error.code });
            console.error('[AiHankAppsHub] parent feedback failed:', error.message);
            return unavailable(res);
        }
    });
    api.use(sameOriginApi);
    // The public portfolio asks this to decide whether to show the entry. It answers everyone, and says nothing else.
    api.get('/access', async (req, res) => {
        if (limited(req)) return res.status(429).set('Retry-After', '60').json({ success: false, admin: false });
        const admin = isReady() && (await who(req) === 'admin' || await isAdminDevice(req));
        const identity = admin ? null : sessionIdentitySync(req);
        res.json(identity ? { success: true, admin, identity } : { success: true, admin });
    });
    // Everything below needs the administrator session, except that the hub reader key may read the alerts (see READER_PATH).
    const readKey = readerKey(options.readKey);
    const adminOnly = express.Router();
    adminOnly.use(ready, authMiddleware, adminMiddleware);
    api.use((req, res, next) => {
        if (['GET', 'HEAD'].includes(req.method) && READER_PATH.test(req.path) && readerKeyMatches(req, readKey)) {
            console.log(`[AiHankAppsHub] reader key: ${req.method} ${req.path}`);
            return ready(req, res, next);
        }
        const passcodeId = passcodeLogin.identityOf(req);
        if (passcodeId) {
            req.hubIdentity = passcodeId;
            if (!['GET', 'HEAD'].includes(req.method)) {
                passcodeLogin.audit(req, passcodeId, 'management_api', req.method + ' ' + req.path);
            }
            return ready(req, res, next);
        }
        // 裝置身分（自動登入）同既有登入進管理 API：非管理者裝置同通行碼 session 邊界
        // （禁止路徑已在前面擋），管理者裝置同管理者 session。
        const deviceId = deviceIdentityOf(req);
        if (deviceId) {
            req.hubIdentity = hubApp1420.isAdminIdentity(deviceId) ? 'admin' : deviceId;
            if (!['GET', 'HEAD'].includes(req.method)) {
                passcodeLogin.audit(req, deviceId, 'management_api', req.method + ' ' + req.path);
            }
            return ready(req, res, next);
        }
        return adminOnly(req, res, next);
    });
    hubQa.mount(api, { getPool, limited });
    strayMapReview.mount(api, { limited, secret: options.strayMapSigningSecret, fetchImpl: options.fetchStrayMapReview });
    // The last answer of each back-end's health check, from memory: cheap enough to ask every minute.
    api.get('/services', (_req, res) => res.json({ success: true, checkedAt: (options.now || Date.now)(), services: probes.latest() }));
    // 看板卡 1398: 主機（VPS）全部數值，讀 vps-monitor 寫的 now/history 兩檔；頁面打開才讀，不加定時抓取。
    hubHost.mount(api, { dir: options.hostMonitorDir, now: options.now, getPool }); // 看板卡 1534
    hubCalendar.mount(api, { getPool }); // 看板卡 1619 月曆（唯讀，登入後）
    api.get('/data', async (req, res) => {
        try {
            // 看板 #23: task cards ride the agents share of this answer (no extra request, no new polling).
            // This route is administrator-only and the administrator session can read /tasks, so attaching
            // here cannot leak tasks to anyone who may not see them (see hubTasks.attachTasks).
            const payload = JSON.parse(JSON.stringify(await data.load({ fresh: req.query.fresh === '1' })));
            await hubTasks.attachTasks(payload, { canReadTasks: true,
                load: () => hubTasks.loadCompact(getPool(), clock) });
            // 看板 #102: seat holder rides the same answer so Agent 動態 can center the holder
            // node (presentation only; no extra request, no new polling). Failure = no holder.
            // 看板 #229: the battery history series rides the same answer (one aggregate % per point,
            // no per-muse usage — the same series the public endpoint serves, so both pages draw the
            // same trend chart with the same numbers). Failure = no history; the page says 資料不足.
            try {
                const agentsShare = payload.sources && payload.sources.imports
                    && payload.sources.imports.collectors && payload.sources.imports.collectors.agents;
                if (agentsShare) {
                    agentsShare.holder = await hubCommander.currentHolder(getPool());
                    const batteryHistory = await publicAgents.readBatteryHistory(getPool(), clock);
                    if (batteryHistory) agentsShare.batteryHistory = batteryHistory;
                }
            } catch (_) { /* holder/history unknown: page keeps the normal layout */ }
            res.json(payload);
        } catch (error) {
            console.error('[AiHankAppsHub] data failed:', error.message);
            unavailable(res);
        }
    });
    // Account sign-ups per app (counts only): the same rows the page shows.
    api.get('/accounts', async (req, res) => {
        try {
            const payload = await data.load({ fresh: req.query.fresh === '1' });
            res.json({ success: true, generatedAt: payload.generatedAt, generatedAtTaipei: taipeiTime(payload.generatedAt), timeZone: TIME_ZONE,
                note: 'status: connected = counted; not_connected = the app has accounts but no read-only count is wired yet; none = the app has no account sign-up; unknown = not confirmed yet. new7d/new30d count accounts created in the last 7/30 days.',
                accounts: payload.accounts || [] });
        } catch (error) {
            console.error('[AiHankAppsHub] accounts failed:', error.message);
            unavailable(res);
        }
    });
    // Alerts as the page shows them, each with its notification ID, source, rule, raw values and times.
    const ALERTS_NOTE = 'Alerts are computed from the current numbers and disappear when the condition clears; an ID that is no longer listed has cleared.';
    api.get('/alerts', async (req, res) => {
        try {
            const answer = await alerts.load({ fresh: req.query.fresh === '1' });
            res.json({ success: true, ...answer, count: answer.alerts.length, note: ALERTS_NOTE });
        } catch (error) {
            console.error('[AiHankAppsHub] alerts failed:', error.message);
            unavailable(res);
        }
    });
    api.get('/alerts/:id', async (req, res) => {
        const id = String(req.params.id || '');
        if (!/^[A-Za-z0-9._@-]{1,200}$/.test(id)) return res.status(400).json({ success: false, error: 'Invalid notification ID' });
        let answer;
        try { answer = await alerts.load({ fresh: req.query.fresh === '1' }); } catch (error) {
            console.error('[AiHankAppsHub] alerts failed:', error.message);
            return unavailable(res);
        }
        const hit = alerts.find(answer, id);
        if (!hit) return res.status(404).json({ success: false, error: 'No active alert with this notification ID (it may have cleared)', id,
            computedAt: answer.computedAt, computedAtTaipei: answer.computedAtTaipei, activeIds: answer.alerts.map(a => a.id) });
        res.json({ success: true, id, matchedBy: hit.matchedBy, computedAt: answer.computedAt, computedAtTaipei: answer.computedAtTaipei, alert: hit.alert, note: ALERTS_NOTE });
    });
    // 以後略過類似警告 (Hank, 2026-11-13): fold every alert of this kind into one information item; DELETE undoes it.
    const muteFailed = (res, error) => {
        if (/^MUTE_/.test(error.code || '')) return res.status(400).json({ success: false, error: error.code });
        console.error('[AiHankAppsHub] mute failed:', error.message);
        return unavailable(res);
    };
    api.post('/mutes', express.json({ limit: '2kb' }), async (req, res) => {
        try {
            const mute = await hubInbox.setMute(getPool(), req.body);
            data.invalidate(); alerts.invalidate(); scheduleBadgePush();
            res.json({ success: true, mute });
        } catch (error) { muteFailed(res, error); }
    });
    api.delete('/mutes/:type', async (req, res) => {
        try {
            const result = await hubInbox.removeMute(getPool(), String(req.params.type || ''));
            data.invalidate(); alerts.invalidate(); scheduleBadgePush();
            res.json({ success: true, ...result });
        } catch (error) { muteFailed(res, error); }
    });
    // 確認，我知道了／確認，送出對策 (Hank, 2026-11-13): stored here so the sidebar dot clears on every device and the alert
    // schedule can read that he confirmed and what he wants done; DELETE takes the confirmation back.
    const ackFailed = (res, error) => {
        if (/^ACK_/.test(error.code || '')) return res.status(400).json({ success: false, error: error.code });
        console.error('[AiHankAppsHub] confirmation failed:', error.message);
        return unavailable(res);
    };
    api.post('/acks', express.json({ limit: '8kb' }), async (req, res) => {
        try {
            const ack = await hubInbox.setAck(getPool(), req.body);
            data.invalidate(); alerts.invalidate(); scheduleBadgePush();
            res.json({ success: true, ack });
        } catch (error) { ackFailed(res, error); }
    });
    api.delete('/acks/:ref', async (req, res) => {
        try {
            const result = await hubInbox.removeAck(getPool(), String(req.params.ref || ''));
            data.invalidate(); alerts.invalidate(); scheduleBadgePush();
            res.json({ success: true, ...result });
        } catch (error) { ackFailed(res, error); }
    });
    api.use((_req, res) => res.status(404).json({ success: false, error: 'Admin hub resource not found' }));

    return { page, api, data, probes, alerts };
}

module.exports = { createRouters, createData, createAlerts, pause, DOWN_AFTER_MS, WATCH_EVERY_MS, WATCH_READS, nextReadIn, ACCOUNT_APPS, privateHeaders, apiHeaders, appsFromCatalog, parseReport, createDaily, readOnly, decide,
    dayIndex, isoDay, taipeiDay, PAGE_FILES, registerPageAssets, LOGIN_URL, HISTORY_DAYS, CHAT_DAYS, CONTENT_SECURITY_POLICY, buildKidsEvents, KIDS_EVENTS_DAYS };
