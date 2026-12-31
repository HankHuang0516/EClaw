'use strict';
// 看板卡 1420：中樞可安裝 App 接線（manifest 公開、記住裝置、待裁決計數、推播註冊）。
// 安全邊界：公開只有 manifest 與圖示；裝置憑證只存在裝置端 cookie，伺服器只存 SHA-256 雜湊；
// 換通行碼（mailbox version 變更）全部裝置失效；計數未登入/無權限不給數字。
// Dot 四項必修（2026-12-31）：
// 1) 裝置 cookie Path=/，頁面 /AiHankApps/hub/ 與 API /api/aihankapps/hub/ 都送得到
//    （舊 Path=/AiHankApps/hub/ 只送頁面、API 永遠收不到，自動登入接不通）；
//    既有 API 授權由主程式統一接入裝置身分（見 aihankapps-hub.js resolveDevice）。
// 2) 登出/撤銷/權限變化/換帳號同步撤銷記住裝置與推播註冊，逐身分隔離（見 revoke* 與主程式 mismatch 檢查）。
// 3) 角標同一登入後計數同步：GET /app/badge-count（附 generatedAt+identity+generation），
//    以當前已驗證登入世代（generation）為準，舊世代更新一律不套用（見 sw.js/badge-state）。
// 4) PWA worker 只清中樞自己前綴的快取（sw.js CACHE_PREFIX），不碰其他 App；
//    私人角標狀態存 IndexedDB 專用 store，Cache Storage 只留公開靜態殼。
// Dot 剩兩項（2026-12-31 複審）：
// 1) 裝置撤銷與推播註冊解除同一 DB 交易（pool client BEGIN/COMMIT/ROLLBACK），
//    任一步失敗整筆 rollback 回 503、不半套；cookie 成功才清，同請求可安全
//    重試到兩者皆完成。舊半套（裝置已撤銷、推播還在）重試/下次請求補刪推播，
//    不假成功。登出/單台/全部/失權同步撤銷/換帳號所有路徑一致。
// 2) 清除類推播與普通更新同樣核實當前世代，世代建立/清除同一權威狀態
//    （見 sw.js/badge-state：序列化佇列+伺服器核實+退休世代）。
// Dot 三項（2026-12-31 複審）：
// 1) 裝置身分每次使用都以當前伺服器帳戶權限核實（verifyIdentity，主程式查
//    user_accounts.is_admin／通行碼身分清單）；權限已撤銷同步撤銷裝置，
//    無法確認（查詢失敗）不放行也不誤殺；登出/撤銷寫入失敗回 503 不報成功。
// 2) 角標 generation 綁登入世代（裝置/正式 session），登出/換帳號/撤銷後舊世代不套用。
// 3) 私人狀態不進 Cache Storage（sw.js IndexedDB）。
// Mac event47871/47875（2026-12-31）：伺服器送待裁決數字（件數變才送、處理完送 0、
// 內容只件數/產生時間/身分/世代、404/410 刪註冊、不拖慢裁決）；推播註冊競態修法
// （帶裝置 cookie 但裝置已撤銷/不屬於身分回 401 清角標、讀錯回 503，見 push-registrations）。
const crypto = require('crypto');
const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');

const DEVICE_COOKIE = 'aihankapps_hub_device';
const DEVICE_COOKIE_PATH = '/'; // 頁面與 API 的共同前綴只有 /；SameSite=Strict+HttpOnly+Secure 照舊
const LEGACY_COOKIE_PATH = '/AiHankApps/hub/'; // 舊版路徑，發新 cookie/登出時一併清除避免同名遮蔽
const MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000; // 瀏覽器 cookie 上限約 400 天，每次打開滑動延長（Hank 核准保留）
const MANIFEST = {
    name: '中樞', short_name: '中樞', description: 'AiHankApps 管理中樞',
    id: '/AiHankApps/hub/', start_url: '/AiHankApps/hub/', scope: '/AiHankApps/hub/',
    display: 'standalone', orientation: 'portrait', lang: 'zh-Hant',
    background_color: '#f7f3ea', theme_color: '#1f6350',
    icons: [
        { src: 'icons/hub-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: 'icons/hub-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: 'icons/hub-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        { src: 'icons/hub-180.png', sizes: '180x180', type: 'image/png', purpose: 'any' },
    ],
};
// 與 hub-data.js 同一算法：triage.state=human 且非 working 且（未 ack 或 ack 未選方案且 ask 在問）。
const ASKS_RE = /請(?:選|回)|回「|要不要|[？?]/;
const unpicked = a => !!(a && a.ack && !a.ack.plan && ASKS_RE.test(a.ask || ''));
const needsHank = a => !!a && !!a.triage && a.triage.state === 'human' && !a.triage.working && (!a.ack || unpicked(a));
const countNeedsHank = list => (Array.isArray(list) ? list : []).filter(needsHank).length;
// 管理者身分：'admin' 或逐帳戶 'admin:<userId>'（主程式有帳號 id 時綁帳戶，換帳號即不符）。
const isAdminIdentity = id => id === 'admin' || (typeof id === 'string' && id.startsWith('admin:'));
const badgeEligible = id => isAdminIdentity(id) || id === 'commander' || id === 'console';
// 兩個身分是否同一帳戶：必須完全相同。裸 'admin' 無法核實是哪個伺服器帳戶，
// 不與任何 'admin:<id>' 視為同一帳戶（無法確認不放行）。
function sameIdentity(a, b) { return !!a && !!b && a === b; }

const SCHEMA = [`CREATE TABLE IF NOT EXISTS aihankapps_hub_devices (
    id TEXT PRIMARY KEY, identity TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL, epoch TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ)`,
'CREATE INDEX IF NOT EXISTS idx_aihankapps_hub_devices_identity ON aihankapps_hub_devices (identity, last_seen_at DESC)',
// 推播註冊：綁身分+裝置，登出/撤銷/失權即刪；endpoint/token 是送推播必須的裝置位址
// （比照既有 push_subscriptions 存法），不寫 log、不回給其他身分，清單只回平台與時間。
`CREATE TABLE IF NOT EXISTS aihankapps_hub_push_registrations (
    id TEXT PRIMARY KEY, identity TEXT NOT NULL, device_id TEXT,
    platform TEXT NOT NULL, endpoint TEXT NOT NULL, endpoint_hash TEXT NOT NULL UNIQUE,
    keys_json TEXT, epoch TEXT NOT NULL, generation TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at TIMESTAMPTZ)`,
'CREATE INDEX IF NOT EXISTS idx_aihankapps_hub_push_identity ON aihankapps_hub_push_registrations (identity, last_seen_at DESC)',
// 既有表補 generation 欄（推播 payload 帶登入世代，舊世代延遲推播不套用）
'ALTER TABLE aihankapps_hub_push_registrations ADD COLUMN IF NOT EXISTS generation TEXT',
// 看板卡 1483：上次實際送出的待裁決件數存資料庫（單列），換版重開同數字不重送。
`CREATE TABLE IF NOT EXISTS aihankapps_hub_badge_push_state (
    id INTEGER PRIMARY KEY, last_count INTEGER NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`];
const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
    if (!preparations.has(pool)) {
        const p = (async () => { for (const sql of SCHEMA) await pool.query(sql); })()
            .catch(e => { preparations.delete(pool); throw e; });
        preparations.set(pool, p);
    }
    return preparations.get(pool);
}
const hashToken = token => crypto.createHash('sha256').update(String(token || '')).digest('hex');
function parseCookies(req) {
    const out = {};
    for (const part of String((req.get && req.get('cookie')) || '').split(';')) {
        const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    return out;
}
const cleanLabel = v => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) : '') || '裝置';
const ms = v => (v instanceof Date ? v.getTime() : Date.parse(v));
const publicDevice = r => ({ id: r.id, label: r.label, createdAt: ms(r.created_at), lastSeenAt: ms(r.last_seen_at), expiresAt: ms(r.expires_at) });

// deps: getPool, now, epochOf（換通行碼版本）, identityOf（任一有效登入：既有登入或裝置身分，由主程式注入），
// primaryIdentityOf（既有正式登入：通行碼 session 或管理者，不含裝置；記住新裝置必須用它），
// loadAlerts（同一 alerts 計算）, audit（可選）, disabledOf（通行碼身分停用清單，權限變化即失效），
// verifyIdentity（以當前伺服器帳戶權限核實裝置身分：回 true 才放行、false 權限已撤銷、
//   throw 無法確認不放行；未注入時管理者裝置一律無法確認不放行，通行碼身分查身分清單），
// generationOf（登入世代，由主程式依裝置/正式 session 產生；未注入時以身分+裝置+epoch 雜湊）
function create({ getPool, now = Date.now, epochOf = () => mailbox.versionOf(), identityOf, primaryIdentityOf, loadAlerts, audit,
    disabledOf = () => mailbox.disabledOf(), verifyIdentity, generationOf,
    sendPushNotification, env = process.env, logPushFailure } = {}) {
    if (typeof identityOf !== 'function' || typeof loadAlerts !== 'function') throw new Error('hub app requires identityOf and loadAlerts');
    const primaryOf = typeof primaryIdentityOf === 'function' ? primaryIdentityOf : identityOf;
    const cookieHeader = (value, maxAgeSec, path = DEVICE_COOKIE_PATH) =>
        `${DEVICE_COOKIE}=${value}; Path=${path}; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Strict`;
    // 不覆蓋其他 handler 已設的 Set-Cookie（登出時通行碼 session 與裝置 cookie 要同時清）。
    function appendCookie(res, header) {
        if (typeof res.append === 'function') { res.append('Set-Cookie', header); return; }
        const prev = res.get ? res.get('Set-Cookie') : null;
        const list = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
        res.set('Set-Cookie', [...list, header]);
    }
    const setDeviceCookie = (res, token) => {
        appendCookie(res, cookieHeader(token, Math.floor(MAX_AGE_MS / 1000)));
        appendCookie(res, cookieHeader('', 0, LEGACY_COOKIE_PATH)); // 清舊路徑同名 cookie，避免遮蔽
    };
    const clearDeviceCookie = res => {
        appendCookie(res, cookieHeader('', 0));
        appendCookie(res, cookieHeader('', 0, LEGACY_COOKIE_PATH));
    };
    const sameOrigin = req => {
        const origin = req.get('origin');
        return !origin || ['https://eclawbot.com', 'https://www.eclawbot.com'].includes(origin)
            || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    };
    const disabled = id => !isAdminIdentity(id) && disabledOf && disabledOf().has(id);
    // 當前伺服器帳戶權限核實：管理者必須由主程式查帳戶（is_admin）；沒有查核函式
    // 就無法確認，不放行。通行碼身分以身分清單+停用清單為當前權限。
    async function verifyCurrentPermission(id) {
        if (typeof verifyIdentity === 'function') return await verifyIdentity(id);
        if (isAdminIdentity(id)) return false;
        return mailbox.IDENTITIES.includes(id) && !disabled(id);
    }
    // 登入世代：綁身分+裝置（或正式 session，由主程式 generationOf 提供）+epoch。
    // 登出撤銷裝置、換帳號、重新登入後世代不同，舊世代角標更新一律不套用。
    async function generationFor(req, id, device) {
        if (typeof generationOf === 'function') {
            const g = await generationOf(req, id, device || null);
            if (typeof g === 'string' && g) return g;
        }
        return crypto.createHash('sha256')
            .update([id, device ? device.id : 'primary', String(epochOf())].join('|'))
            .digest('hex').slice(0, 32);
    }
    // Dot 剩兩項1：撤銷+推播解除同一交易。pool 必須能開 client 交易，
    // 不能交易就失敗回 503（不退回兩步分開寫入的半套路徑）。
    async function withTransaction(fn) {
        const pool = getPool();
        if (!pool || typeof pool.connect !== 'function') throw new Error('POOL_TRANSACTION_UNAVAILABLE');
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const out = await fn(client);
            await client.query('COMMIT');
            return out;
        } catch (e) {
            try { await client.query('ROLLBACK'); } catch (_) {}
            throw e;
        } finally {
            if (client.release) client.release();
        }
    }
    // 同時註冊與撤銷一致性（Dot event47089）：推播註冊與所有撤銷路徑共用
    // 同一身分 advisory 交易鎖序列化——註冊交易內再核實裝置仍有效才寫入，
    // 撤銷交易先完成時註冊看到已撤銷不寫入；註冊先完成時撤銷隨後刪掉它。
    // 不存在「撤銷已刪推播、註冊隨後又寫回」的半套。
    const lockIdentity = (client, id) =>
        client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['hub1420:' + id]);
    const deletePushWhere = (client, where, values) =>
        client.query(`DELETE FROM aihankapps_hub_push_registrations WHERE ${where}`, values);

    // ---- 伺服器送待裁決數字（Mac event47871）----
    // 件數有變才送（同一 needsHank 算法），處理完送 0 清角標；內容只放
    // count/generatedAt/identity/generation，不放警示標題或內文。只送有裁決
    // 權限（badgeEligible＋當前伺服器權限核實）且已註冊、裝置仍有效的裝置；
    // 對方回 404/410（或 FCM token 失效）刪註冊。送出在背景跑（watcher/裁決
    // 後 schedule 都不 await），不拖慢裁決本身；送失敗記一筆（不含 endpoint/
    // 身分），同一件數不重送，下次件數變動再送。讀不到件數不送、不當 0，
    // 也不更新基準，恢復後照當時件數送。看板卡 1483：上次實際送出件數存
    // 資料庫（aihankapps_hub_badge_push_state 單列），換版重開第一次檢查同
    // 數字不重送；記憶體 lastBadgeCount 只擋本程序內失敗/無收件者每分鐘重試，
    // 送出失敗（delivered=0）不寫資料庫、不誤記已送，重開後仍會再送。
    // 設定沿用主機既有名稱（值不進 repo/log）：web 用 web-push＋VAPID_*，
    // android 用 firebase-admin＋FIREBASE_SERVICE_ACCOUNT__B64（base64 服務帳號）。
    let vapidConfiguredFor = null, firebaseApp = null;
    const pushNotConfigured = () => Object.assign(new Error('Push not configured'), { code: 'PUSH_NOT_CONFIGURED' });
    async function defaultSendPush(reg, payload) {
        if (reg.platform === 'web') {
            const pub = env.VAPID_PUBLIC_KEY, priv = env.VAPID_PRIVATE_KEY, subject = env.VAPID_SUBJECT;
            if (!pub || !priv || !subject) throw pushNotConfigured();
            const webpush = require('web-push');
            const key = hashToken([subject, pub].join('|'));
            if (vapidConfiguredFor !== key) { webpush.setVapidDetails(subject, pub, priv); vapidConfiguredFor = key; }
            let keys = null;
            try { keys = JSON.parse(reg.keys_json || 'null'); } catch (_) { keys = null; }
            if (!keys || !keys.p256dh || !keys.auth) throw Object.assign(new Error('Invalid push keys'), { statusCode: 410 });
            return webpush.sendNotification({ endpoint: reg.endpoint, keys }, JSON.stringify(payload),
                { TTL: 86400, urgency: 'high', topic: payload.test ? 'hub-test' : 'hub-badge' });
        }
        if (reg.platform === 'android') {
            const b64 = env.FIREBASE_SERVICE_ACCOUNT__B64;
            if (!b64) throw pushNotConfigured();
            if (!firebaseApp) {
                const admin = require('firebase-admin');
                let cred = null;
                try { cred = JSON.parse(Buffer.from(String(b64), 'base64').toString('utf8')); } catch (_) { cred = null; }
                if (!cred) throw pushNotConfigured();
                // 具名 app，不碰既有 EClawbot 推播的預設 Firebase app。
                try { firebaseApp = admin.app('hub1420-badge'); }
                catch (_) { firebaseApp = admin.initializeApp({ credential: admin.credential.cert(cred) }, 'hub1420-badge'); }
            }
            return firebaseApp.messaging().send({ token: reg.endpoint,
                data: { count: String(payload.count == null ? '' : payload.count), test: payload.test ? '1' : '', generatedAt: String(payload.generatedAt),
                    identity: payload.identity, generation: payload.generation },
                android: { priority: 'high', ttl: 86400000, collapseKey: 'hub-badge' } });
        }
        throw Object.assign(new Error('Unsupported push platform'), { statusCode: 410 });
    }
    const sendPush = typeof sendPushNotification === 'function' ? sendPushNotification : defaultSendPush;
    const isGonePushError = e => {
        const status = e && (e.statusCode || e.status);
        if (status === 404 || status === 410) return true;
        return !!e && (e.code === 'messaging/registration-token-not-registered'
            || e.code === 'messaging/invalid-registration-token');
    };
    let lastBadgeCount = null, badgePushInFlight = null, badgePushRecheck = false, lastBadgePushFailure = null;
    function recordBadgePushFailure(count, failed, reason) {
        lastBadgePushFailure = { at: now(), count, failed, reason };
        try {
            if (typeof logPushFailure === 'function') logPushFailure({ ...lastBadgePushFailure });
            else console.error('[hub1420] badge push failed', { count, failed, reason });
        } catch (_) { /* 記錄失敗不影響送出流程 */ }
    }
    async function runBadgePush() {
        let answer;
        try { answer = await loadAlerts(); } catch (_) { answer = null; }
        if (!answer || !Array.isArray(answer.alerts)) {
            recordBadgePushFailure(null, 0, 'count_unavailable'); // 讀不到不送 0、不更新基準
            return { sent: false, reason: 'count_unavailable', count: null };
        }
        const count = countNeedsHank(answer.alerts);
        const generatedAt = Number.isFinite(answer.computedAt) ? answer.computedAt : now();
        if (count === lastBadgeCount) return { sent: false, reason: 'unchanged', count };
        let rows, persistedCount = null;
        try {
            await prepare(getPool());
            const stateRows = (await getPool().query(
                'SELECT last_count FROM aihankapps_hub_badge_push_state WHERE id = 1')).rows;
            if (stateRows && stateRows[0]) persistedCount = Number(stateRows[0].last_count);
            if (count === persistedCount) {
                lastBadgeCount = count;
                return { sent: false, reason: 'unchanged', count };
            }
            lastBadgeCount = count; // 本程序已嘗試：失敗記一筆，下次變動再送
            rows = (await getPool().query(
                `SELECT p.* FROM aihankapps_hub_push_registrations p
                 LEFT JOIN aihankapps_hub_devices d ON d.id = p.device_id
                 WHERE p.revoked_at IS NULL AND p.epoch = $1
                   AND (p.device_id IS NULL OR (d.revoked_at IS NULL AND d.expires_at > $2
                        AND d.epoch = $1 AND d.identity = p.identity))`,
                [String(epochOf()), new Date(now())])).rows;
        } catch (_) {
            lastBadgeCount = null; // 註冊清單讀不到：不算已送，watcher 下一輪重試
            recordBadgePushFailure(count, 1, 'push_store_unavailable');
            return { sent: false, reason: 'push_store_unavailable', count, failed: 1 };
        }
        let delivered = 0, removed = 0, failed = 0, skipped = 0;
        for (const reg of rows) {
            if (!badgeEligible(reg.identity) || !reg.generation) { skipped++; continue; }
            // Dot 複審（2026-12-31）：已排隊推播遵循當前權限。註冊清單只是
            // 快照、權限不得快取——每筆送出前即時再核註冊仍在、裝置未撤銷/
            // 未過期/epoch/身分相符、當前伺服器權限仍在；排隊期間撤銷或降權
            // 的裝置不再收到私人待裁決數字。核查讀不到＝無法確認，不送（記失敗）。
            // Dot 複審剩餘項：只確認註冊存在不夠——同一 endpoint 重新註冊會
            // 保留 id 並更新身分/登入世代，舊通知不得送到已更新的註冊。送出前
            // 以當前有效註冊為準：查詢帶待送身分+世代條件，再逐欄比對當前註冊
            // 與待送資料（身分/世代/epoch/裝置/endpoint/platform），不一致或
            // 核實失敗一律不送；權限核當前身分，payload 與送出用當前註冊。
            let still = null;
            try {
                still = (await getPool().query(
                    `SELECT p.* FROM aihankapps_hub_push_registrations p
                     LEFT JOIN aihankapps_hub_devices d ON d.id = p.device_id
                     WHERE p.revoked_at IS NULL AND p.epoch = $1 AND p.id = $3
                       AND p.identity = $4 AND p.generation = $5
                       AND (p.device_id IS NULL OR (d.revoked_at IS NULL AND d.expires_at > $2
                            AND d.epoch = $1 AND d.identity = p.identity))`,
                    [String(epochOf()), new Date(now()), reg.id, reg.identity, reg.generation])).rows;
            } catch (_) { failed++; continue; }
            const current = still && still[0];
            if (!current || current.identity !== reg.identity || current.generation !== reg.generation
                || String(current.epoch) !== String(epochOf())
                || (current.device_id || null) !== (reg.device_id || null)
                || current.endpoint !== reg.endpoint || current.platform !== reg.platform) {
                skipped++; continue;
            }
            let ok = false;
            try { ok = (await verifyCurrentPermission(current.identity)) === true && !disabled(current.identity); }
            catch (_) { ok = false; } // 無法確認權限不送
            if (!ok) { skipped++; continue; }
            const payload = { count, generatedAt, identity: current.identity, generation: current.generation };
            try { await sendPush(current, payload); delivered++; }
            catch (e) {
                if (isGonePushError(e)) {
                    try {
                        await getPool().query(
                            'DELETE FROM aihankapps_hub_push_registrations WHERE id = $1', [current.id]);
                        removed++;
                    } catch (_) { failed++; }
                } else failed++;
            }
        }
        if (delivered > 0) {
            // 實際送出才寫資料庫；寫入失敗記一筆，本程序記憶體基準仍擋重送，
            // 重開後可能再送一次（無法避免，如實記失敗不假裝已存）。
            try {
                await getPool().query(
                    `INSERT INTO aihankapps_hub_badge_push_state (id, last_count, updated_at)
                     VALUES (1, $1, $2) ON CONFLICT (id) DO UPDATE
                     SET last_count = EXCLUDED.last_count, updated_at = EXCLUDED.updated_at`,
                    [count, new Date(now())]);
            } catch (_) { failed++; recordBadgePushFailure(count, 1, 'push_state_unavailable'); }
        }
        if (failed) recordBadgePushFailure(count, failed, 'send_failed');
        return { sent: true, count, generatedAt, delivered, removed, failed, skipped };
    }
    // 背景送出入口：不 await 就不拖慢裁決；送出中又有變動只標 recheck，
    // 本輪送完立刻以最新件數再核一次，不漏最後一次變動。
    function checkBadgePush() {
        if (badgePushInFlight) { badgePushRecheck = true; return badgePushInFlight; }
        badgePushInFlight = (async () => {
            let out;
            do { badgePushRecheck = false; out = await runBadgePush(); } while (badgePushRecheck);
            return out;
        })().catch(() => {
            recordBadgePushFailure(lastBadgeCount, 1, 'push_failed');
            return { sent: false, reason: 'push_failed', count: lastBadgeCount };
        }).finally(() => { badgePushInFlight = null; });
        return badgePushInFlight;
    }
    function startBadgePushWatcher(intervalMs = 60000) {
        const tick = () => { void checkBadgePush(); };
        tick();
        const timer = setInterval(tick, intervalMs);
        if (timer.unref) timer.unref();
        return () => clearInterval(timer);
    }
    // 冪等：裝置已撤銷（舊半套）仍刪其推播註冊，重試可完成剩餘步驟。
    async function revokeRow(rec) {
        if (!rec) return 0;
        return withTransaction(async client => {
            await lockIdentity(client, rec.identity);
            const out = await client.query(
                'UPDATE aihankapps_hub_devices SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL',
                [rec.id, new Date(now())]);
            await deletePushWhere(client, 'device_id = $1', [rec.id]);
            return out.rowCount || 0;
        });
    }
    // 不論撤銷狀態讀這台瀏覽器帶的裝置（單台撤銷判斷是否撤到這台/舊半套補完成用）。
    async function rawDeviceOf(req) {
        const token = parseCookies(req)[DEVICE_COOKIE];
        if (!token) return null;
        await prepare(getPool());
        const rows = (await getPool().query(
            'SELECT * FROM aihankapps_hub_devices WHERE token_hash = $1', [hashToken(token)])).rows;
        return rows[0] || null;
    }
    async function deviceOf(req) {
        const token = parseCookies(req)[DEVICE_COOKIE];
        if (!token) return null;
        await prepare(getPool());
        const rows = (await getPool().query(
            'SELECT * FROM aihankapps_hub_devices WHERE token_hash = $1', [hashToken(token)])).rows;
        const rec = rows[0];
        if (!rec) return null;
        if (rec.revoked_at || ms(rec.expires_at) <= now()) {
            // 已撤銷/過期：補完成推播解除（舊半套重試路徑），失敗往外拋不放行、
            // cookie 不清，下次請求再試到兩者皆完成，不把半套當完成。
            await revokeRow(rec);
            return null;
        }
        // 換通行碼或身分被停用（權限變化）：裝置與其推播註冊一併撤銷，不等下次登入才清。
        // 撤銷寫入失敗往外拋（不放行、下次再試），不假裝已撤銷。
        if (String(rec.epoch) !== String(epochOf()) || disabled(rec.identity)) {
            await revokeRow(rec);
            return null;
        }
        // 以當前伺服器帳戶權限持續核實：權限已撤銷（false）同步撤銷裝置；
        // 無法確認（throw）不放行且不誤殺裝置，呼叫端一律當未登入處理。
        const permitted = await verifyCurrentPermission(rec.identity);
        if (permitted !== true) {
            await revokeRow(rec);
            return null;
        }
        return rec;
    }
    // 每次打開：驗裝置並滑動延長（上限 400 天），回新 cookie（Path=/，舊路徑一併清）；失效回 null。
    async function touch(req, res) {
        // 無法確認權限/寫入失敗一律不放行（回 null），不回新 cookie、不誤殺裝置。
        let rec;
        try { rec = await deviceOf(req); } catch (_) { return null; }
        if (!rec) return null;
        const t = now(), expires = t + MAX_AGE_MS;
        let out;
        try {
            out = await getPool().query(
                'UPDATE aihankapps_hub_devices SET last_seen_at = $2, expires_at = $3 WHERE id = $1 AND revoked_at IS NULL',
                [rec.id, new Date(t), new Date(expires)]);
        } catch (_) { return null; } // 延長寫入失敗不放行
        if (!out.rowCount) return null; // 同時已被撤銷：不放行、不回新 cookie
        setDeviceCookie(res, parseCookies(req)[DEVICE_COOKIE]);
        return { ...rec, last_seen_at: new Date(t), expires_at: new Date(expires) };
    }
    // 登出同步撤銷：撤銷這台瀏覽器帶的裝置（不論目前登入身分）+ 刪其推播註冊 + 清 cookie。
    // 回被撤銷的裝置紀錄或 null；呼叫端據此清角標。
    // 寫入失敗往外拋，呼叫端回 503 不報成功；交易 rollback 後裝置仍有效，
    // cookie 成功才清，同一請求帶原 cookie 重試可完成撤銷+推播解除兩者。
    async function revokeCurrent(req, res, identityHint) {
        const rec = await deviceOf(req);
        // 登出後不送：這台裝置的註冊＋同身分未綁裝置註冊（正式登入註冊）一併刪，
        // 與裝置撤銷同一交易；其他身分、其他已綁裝置不受影響（下次開頁會重註冊）。
        const identity = identityHint || (rec && rec.identity)
            || await identityOf(req).catch(() => null);
        if (rec || identity) {
            await withTransaction(async client => {
                if (identity) await lockIdentity(client, identity);
                if (rec) {
                    await client.query(
                        'UPDATE aihankapps_hub_devices SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL',
                        [rec.id, new Date(now())]);
                    await deletePushWhere(client, 'device_id = $1', [rec.id]);
                }
                if (identity) await deletePushWhere(client, 'identity = $1 AND device_id IS NULL', [identity]);
            });
        }
        if (res) clearDeviceCookie(res);
        return rec;
    }
    // 換帳號/權限變化時主程式呼叫：裝置身分與目前正式登入不符即撤銷（逐帳戶隔離）。
    async function revokeIfMismatch(req, res, primaryIdentity) {
        const rec = await deviceOf(req); // 無法確認往外拋：呼叫端不放行、不誤殺
        if (!rec) return null;
        if (primaryIdentity && sameIdentity(rec.identity, primaryIdentity)) return rec;
        if (!primaryIdentity) return rec; // 沒有正式登入時裝置就是登入本身
        await revokeRow(rec); // 寫入失敗往外拋、不清 cookie，下次請求重試完成
        if (res) clearDeviceCookie(res);
        if (audit) audit(req, primaryIdentity, 'hub_device_revoke_mismatch', 'success');
        return null;
    }
    function mountApi(router) {
        const json = express.json({ limit: '4kb' });
        const jsonPush = express.json({ limit: '8kb' });
        // 登入成功後記住這台裝置：必須是既有正式登入（裝置身分不能再發新裝置，避免失權後自我續命）。
        router.post('/app/devices', json, async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            const id = await primaryOf(req);
            if (!id) {
                const any = await identityOf(req).catch(() => null);
                return res.status(any ? 403 : 401).json({ success: false,
                    error: any ? 'Fresh login required to remember a device' : 'Not authenticated' });
            }
            try {
                await prepare(getPool());
                // 換帳號記住新身分前，先撤銷這台瀏覽器舊身分的裝置（逐帳戶隔離，不留舊 session）。
                await revokeIfMismatch(req, null, id);
                const token = crypto.randomBytes(32).toString('base64url');
                const t = now();
                const rec = { id: crypto.randomUUID(), identity: id, token_hash: hashToken(token),
                    label: cleanLabel(req.body && req.body.label), epoch: String(epochOf()),
                    created_at: new Date(t), last_seen_at: new Date(t), expires_at: new Date(t + MAX_AGE_MS) };
                await getPool().query(
                    'INSERT INTO aihankapps_hub_devices (id, identity, token_hash, label, epoch, created_at, last_seen_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
                    [rec.id, rec.identity, rec.token_hash, rec.label, rec.epoch, rec.created_at, rec.last_seen_at, rec.expires_at]);
                if (audit) audit(req, id, 'hub_device_remember', 'success');
                setDeviceCookie(res, token);
                return res.json({ success: true, device: publicDevice(rec), identity: id });
            } catch (_) { return res.status(503).json({ success: false, error: 'Device store unavailable' }); }
        });
        // 我的裝置清單：只看自己身分的裝置，不回雜湊；裝置身分登入也可看（current 標這台）。
        router.get('/app/devices', async (req, res) => {
            const id = await identityOf(req);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated' });
            try {
                await prepare(getPool());
                const rows = (await getPool().query(
                    'SELECT * FROM aihankapps_hub_devices WHERE identity = $1 AND epoch = $2 AND revoked_at IS NULL AND expires_at > $3 ORDER BY last_seen_at DESC',
                    [id, String(epochOf()), new Date(now())])).rows;
                const current = await deviceOf(req);
                return res.json({ success: true, identity: id,
                    devices: rows.map(r => ({ ...publicDevice(r), current: !!current && current.id === r.id })) });
            } catch (_) { return res.status(503).json({ success: false, error: 'Device store unavailable' }); }
        });
        // 目前身分（頁面顯示登出鈕/角標資格用）：裝置身分登入也算，viaDevice 明示來源。
        router.get('/app/me', async (req, res) => {
            const primary = await primaryOf(req).catch(() => null);
            // 身分一律走 identityOf 統一解析（主程式含帳戶狀態無法確認時不放行），
            // 不直接以裝置紀錄放行；deviceOf 只供世代/deviceId 且須同身分。
            const id = await identityOf(req).catch(() => null);
            const device = id ? await deviceOf(req).catch(() => null) : null;
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated', badgeClear: true });
            const ownDevice = device && sameIdentity(device.identity, id) ? device : null;
            return res.json({ success: true, identity: id, viaDevice: !primary && !!ownDevice,
                badgeEligible: badgeEligible(id), deviceId: ownDevice ? ownDevice.id : null,
                generation: await generationFor(req, id, ownDevice) });
        });
        // 登出（裝置/管理者/通行碼共用）：同步撤銷記住裝置與推播註冊、清 cookie、指示清角標。
        // 通行碼 session 的撤銷由既有 /passcode/logout 做，主程式在該路由前先呼叫 revokeCurrent。
        router.post('/app/logout', async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            const id = await identityOf(req).catch(() => null);
            let rec;
            try {
                rec = await revokeCurrent(req, res, id);
            } catch (_) { // 撤銷寫入失敗不得回報成功（cookie 已清，伺服器紀錄待重試）
                if (audit) audit(req, id, 'hub_app_logout', 'revoke_failed');
                return res.status(503).json({ success: false, error: 'Logout revocation failed', badgeClear: true });
            }
            if (audit) audit(req, id || (rec && rec.identity), 'hub_app_logout', rec ? 'device_revoked' : 'no_device');
            return res.json({ success: true, revokedDevice: !!rec, badgeClear: true });
        });
        // 登出單台（只限自己身分的裝置）；撤到這台時清 cookie 並指示清角標。
        router.delete('/app/devices/:id', async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            const id = await identityOf(req);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated' });
            if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id || ''))) return res.status(400).json({ success: false, error: 'Invalid device id' });
            try {
                await prepare(getPool());
                const current = await rawDeviceOf(req).catch(() => null);
                // 同一交易撤銷+刪推播；已撤銷的自己裝置（舊半套）重試仍刪推播補完成。
                const revoked = await withTransaction(async client => {
                    await lockIdentity(client, id);
                    const out = await client.query(
                        'UPDATE aihankapps_hub_devices SET revoked_at = COALESCE(revoked_at, $3) WHERE id = $1 AND identity = $2',
                        [req.params.id, id, new Date(now())]);
                    if (out.rowCount) await deletePushWhere(client, 'device_id = $1', [req.params.id]);
                    return out.rowCount || 0;
                });
                const out = { rowCount: revoked };
                const isCurrent = !!(current && current.id === req.params.id && out.rowCount);
                if (isCurrent) clearDeviceCookie(res);
                if (audit) audit(req, id, 'hub_device_revoke_one', out.rowCount ? 'success' : 'not_found');
                return res.json({ success: true, revoked: out.rowCount || 0, badgeClear: isCurrent });
            } catch (_) { return res.status(503).json({ success: false, error: 'Device store unavailable' }); }
        });
        // 登出全部（自己身分全部裝置與推播註冊；其他身分不受影響）。
        router.post('/app/devices/revoke-all', async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            const id = await identityOf(req);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated' });
            try {
                await prepare(getPool());
                const out = await withTransaction(async client => {
                    await lockIdentity(client, id);
                    const updated = await client.query(
                        'UPDATE aihankapps_hub_devices SET revoked_at = $2 WHERE identity = $1 AND revoked_at IS NULL',
                        [id, new Date(now())]);
                    await deletePushWhere(client, 'identity = $1', [id]);
                    return updated;
                });
                if (audit) audit(req, id, 'hub_device_revoke_all', 'success');
                clearDeviceCookie(res);
                return res.json({ success: true, revoked: out.rowCount || 0, badgeClear: true });
            } catch (_) { return res.status(503).json({ success: false, error: 'Device store unavailable' }); }
        });
        // 推播註冊（PWA Web Push / Android FCM 同一流程）：登入且有裁決權限才收，綁身分+這台裝置。
        // 同一 endpoint 換帳號重新註冊時改綁新身分，舊身分不再收到（逐帳戶隔離）。
        router.post('/app/push-registrations', jsonPush, async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            let id;
            try { id = await identityOf(req); }
            catch (_) { return res.status(503).json({ success: false, error: 'Identity unavailable' }); }
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated', badgeClear: true });
            if (!badgeEligible(id)) return res.status(403).json({ success: false, error: 'Decision access required', badgeClear: true });
            const platform = req.body && req.body.platform;
            const endpoint = req.body && typeof req.body.endpoint === 'string' ? req.body.endpoint.trim() : '';
            if (!['web', 'android'].includes(platform) || !endpoint || endpoint.length > 2048
                || /[\u0000-\u001f\u007f\s]/.test(endpoint)
                || (platform === 'web' && !/^https:\/\//.test(endpoint))) {
                return res.status(400).json({ success: false, error: 'Invalid push registration' });
            }
            let keysJson = null;
            if (platform === 'web') {
                const keys = req.body.keys || {};
                if (typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string'
                    || keys.p256dh.length > 256 || keys.auth.length > 128) {
                    return res.status(400).json({ success: false, error: 'Invalid push keys' });
                }
                keysJson = JSON.stringify({ p256dh: keys.p256dh, auth: keys.auth });
            }
            try {
                await prepare(getPool());
                // Mac event47875 競態修法：帶裝置 cookie 的請求，裝置必須仍有效且
                // 屬於目前身分，否則 401 清角標，絕不改當沒綁裝置寫入（撤銷落在
                // identityOf 與 deviceOf 兩次讀取之間時，舊版會漏一筆未綁註冊）。
                // deviceOf/primaryOf 讀取出錯回 503，不吞成 null。只有真的正式
                // 登入（primary 同身分）且沒帶裝置 cookie，才可寫未綁裝置註冊。
                const hasDeviceCookie = !!parseCookies(req)[DEVICE_COOKIE];
                let device = null, primary = null;
                try { device = await deviceOf(req); }
                catch (_) { return res.status(503).json({ success: false, error: 'Device store unavailable' }); }
                try { primary = await primaryOf(req); }
                catch (_) { return res.status(503).json({ success: false, error: 'Identity unavailable' }); }
                if (hasDeviceCookie) {
                    if (!device || !sameIdentity(device.identity, id)
                        || (primary && !sameIdentity(primary, id))) {
                        return res.status(401).json({ success: false, error: 'Device revoked', badgeClear: true });
                    }
                } else if (!primary || !sameIdentity(primary, id)) {
                    return res.status(401).json({ success: false, error: 'Not authenticated', badgeClear: true });
                }
                const ownDevice = hasDeviceCookie ? device : null;
                const deviceId = ownDevice ? ownDevice.id : null;
                const generation = await generationFor(req, id, ownDevice);
                const t = new Date(now());
                // 與撤銷同一身分鎖序列化，交易內再核實裝置（同時撤銷先完成
                // 就不寫入、回 401 指示清角標，不留已撤銷裝置的推播註冊）。
                const registered = await withTransaction(async client => {
                    await lockIdentity(client, id);
                    if (deviceId) {
                        const rows = (await client.query(
                            'SELECT * FROM aihankapps_hub_devices WHERE id = $1 FOR UPDATE', [deviceId])).rows;
                        const rec = rows[0];
                        if (!rec || rec.revoked_at || !sameIdentity(rec.identity, id)
                            || String(rec.epoch) !== String(epochOf()) || ms(rec.expires_at) <= now()) return false;
                    }
                    await client.query(
                    `INSERT INTO aihankapps_hub_push_registrations
                        (id, identity, device_id, platform, endpoint, endpoint_hash, keys_json, epoch, created_at, last_seen_at, generation)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10)
                     ON CONFLICT (endpoint_hash) DO UPDATE SET identity = EXCLUDED.identity,
                        device_id = EXCLUDED.device_id, platform = EXCLUDED.platform, endpoint = EXCLUDED.endpoint,
                        keys_json = EXCLUDED.keys_json, epoch = EXCLUDED.epoch, generation = EXCLUDED.generation,
                        last_seen_at = EXCLUDED.last_seen_at, revoked_at = NULL`,
                    [crypto.randomUUID(), id, deviceId, platform, endpoint, hashToken(endpoint), keysJson,
                        String(epochOf()), t, generation]);
                    return true;
                });
                if (!registered) return res.status(401).json({ success: false, error: 'Device revoked', badgeClear: true });
                if (audit) audit(req, id, 'hub_push_register', platform);
                return res.json({ success: true, platform, identity: id, deviceBound: !!deviceId, generation });
            } catch (_) { return res.status(503).json({ success: false, error: 'Push store unavailable' }); }
        });
        router.get('/app/push-registrations', async (req, res) => {
            const id = await identityOf(req);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated' });
            try {
                await prepare(getPool());
                const rows = (await getPool().query(
                    'SELECT * FROM aihankapps_hub_push_registrations WHERE identity = $1 AND revoked_at IS NULL ORDER BY last_seen_at DESC',
                    [id])).rows;
                return res.json({ success: true, registrations: rows.map(r => ({
                    platform: r.platform, deviceBound: !!r.device_id,
                    createdAt: ms(r.created_at), lastSeenAt: ms(r.last_seen_at) })) });
            } catch (_) { return res.status(503).json({ success: false, error: 'Push store unavailable' }); }
        });
        router.delete('/app/push-registrations', jsonPush, async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            const id = await identityOf(req);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated' });
            const endpoint = req.body && typeof req.body.endpoint === 'string' ? req.body.endpoint.trim() : '';
            if (!endpoint) return res.status(400).json({ success: false, error: 'Invalid push registration' });
            try {
                await prepare(getPool());
                const out = await getPool().query(
                    'DELETE FROM aihankapps_hub_push_registrations WHERE endpoint_hash = $1 AND identity = $2',
                    [hashToken(endpoint), id]);
                return res.json({ success: true, removed: out.rowCount || 0 });
            } catch (_) { return res.status(503).json({ success: false, error: 'Push store unavailable' }); }
        });
        // 看板卡 1497 試送一則：只送請求帶的這一台 endpoint，且必須綁目前
        // 身分/裝置/世代/epoch；別台、舊世代、已撤銷一律不送。內容只帶 test
        // 標記+generatedAt+identity+generation，不帶待裁決件數或私人內容。
        const lastPushTestAt = new Map();
        router.post('/app/push-test', jsonPush, async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            let id;
            try { id = await identityOf(req); }
            catch (_) { return res.status(503).json({ success: false, error: 'Identity unavailable' }); }
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated', badgeClear: true });
            if (!badgeEligible(id)) return res.status(403).json({ success: false, error: 'Decision access required', badgeClear: true });
            const endpoint = req.body && typeof req.body.endpoint === 'string' ? req.body.endpoint.trim() : '';
            if (!endpoint || endpoint.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(endpoint)) {
                return res.status(400).json({ success: false, error: 'Invalid push registration' });
            }
            try {
                await prepare(getPool());
                const hasDeviceCookie = !!parseCookies(req)[DEVICE_COOKIE];
                let device = null, primary = null;
                try { device = await deviceOf(req); }
                catch (_) { return res.status(503).json({ success: false, error: 'Device store unavailable' }); }
                try { primary = await primaryOf(req); }
                catch (_) { return res.status(503).json({ success: false, error: 'Identity unavailable' }); }
                if (hasDeviceCookie) {
                    if (!device || !sameIdentity(device.identity, id)
                        || (primary && !sameIdentity(primary, id))) {
                        return res.status(401).json({ success: false, error: 'Device revoked', badgeClear: true });
                    }
                } else if (!primary || !sameIdentity(primary, id)) {
                    return res.status(401).json({ success: false, error: 'Not authenticated', badgeClear: true });
                }
                const ownDevice = hasDeviceCookie ? device : null;
                const generation = await generationFor(req, id, ownDevice);
                const rows = (await getPool().query(
                    `SELECT p.* FROM aihankapps_hub_push_registrations p
                     LEFT JOIN aihankapps_hub_devices d ON d.id = p.device_id
                     WHERE p.endpoint_hash = $1 AND p.identity = $2 AND p.revoked_at IS NULL
                       AND p.epoch = $3 AND p.generation = $4
                       AND (p.device_id IS NULL OR (d.revoked_at IS NULL AND d.expires_at > $5
                            AND d.epoch = $3 AND d.identity = p.identity))`,
                    [hashToken(endpoint), id, String(epochOf()), generation, new Date(now())])).rows;
                const reg = rows && rows[0];
                if (!reg || reg.endpoint !== endpoint
                    || (reg.device_id || null) !== (ownDevice ? ownDevice.id : null)) {
                    return res.status(404).json({ success: false, error: 'This device is not subscribed' });
                }
                let ok = false;
                try { ok = (await verifyCurrentPermission(id)) === true && !disabled(id); }
                catch (_) { ok = false; }
                if (!ok) return res.status(403).json({ success: false, error: 'Decision access required', badgeClear: true });
                const rateKey = reg.id;
                if (now() - (lastPushTestAt.get(rateKey) || 0) < 10000) {
                    return res.status(429).json({ success: false, error: 'Please wait before testing again' });
                }
                lastPushTestAt.set(rateKey, now());
                try {
                    await sendPush(reg, { test: true, generatedAt: now(), identity: id, generation });
                } catch (e) {
                    if (isGonePushError(e)) {
                        try { await getPool().query('DELETE FROM aihankapps_hub_push_registrations WHERE id = $1', [reg.id]); } catch (_) {}
                        return res.status(410).json({ success: false, error: 'Subscription expired; open notifications again' });
                    }
                    if (e && e.code === 'PUSH_NOT_CONFIGURED') {
                        return res.status(503).json({ success: false, error: 'Push is not configured on the server' });
                    }
                    return res.status(502).json({ success: false, error: 'Push delivery failed' });
                }
                if (audit) audit(req, id, 'hub_push_test', reg.platform);
                return res.json({ success: true, platform: reg.platform });
            } catch (_) { return res.status(503).json({ success: false, error: 'Push store unavailable' }); }
        });
        // 待裁決件數：登入且有裁決權限才給；同一 needsHank 算法，附 generatedAt 與 identity
        // 供 PWA/原生依 generatedAt 防晚到覆蓋、換帳號時重置基準。失權回 badgeClear 指示清角標，
        // 讀不到（503）不帶 badgeClear，客戶端保留最後確認值不跳 0。
        router.get('/app/badge-count', async (req, res) => {
            const id = await identityOf(req);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated', badgeClear: true });
            if (!badgeEligible(id)) {
                return res.status(403).json({ success: false, error: 'Decision access required', badgeClear: true });
            }
            try {
                const answer = await loadAlerts();
                const device = await deviceOf(req).catch(() => null);
                const ownDevice = device && sameIdentity(device.identity, id) ? device : null;
                return res.json({ success: true, count: countNeedsHank(answer.alerts),
                    generatedAt: answer.computedAt, identity: id, version: 1,
                    generation: await generationFor(req, id, ownDevice) });
            } catch (_) { return res.status(503).json({ success: false, error: 'Count unavailable' }); }
        });
    }
    return { mountApi, deviceOf, touch, revokeCurrent, revokeIfMismatch, clearDeviceCookie, generationFor, MANIFEST,
        checkBadgePush, startBadgePushWatcher,
        badgePushState: () => ({ lastCount: lastBadgeCount, lastFailure: lastBadgePushFailure }) };
}
// Set-Cookie 合併不覆蓋。res.set 有兩種用法：set(名稱, 值) 與 set({一整組})；
// 物件寫法要逐項設定，不能帶著 undefined 往下傳，否則 Express 會把物件當標頭名稱而丟錯
//（警示圖片、影片、任務附件都用物件寫法）。
function mergeSetCookie(res) {
    const origSet = res.set.bind(res);
    res.set = function setMerged(field, value) {
        if (field && typeof field === 'object') {
            for (const key of Object.keys(field)) res.set(key, field[key]);
            return res;
        }
        if (String(field).toLowerCase() === 'set-cookie') {
            const prev = res.get('Set-Cookie');
            const list = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
            return origSet(field, [...list, ...(Array.isArray(value) ? value : [value])]);
        }
        return origSet(field, value);
    };
    return res;
}

module.exports = {
    mergeSetCookie, create, MANIFEST, needsHank, countNeedsHank, hashToken, cleanLabel, DEVICE_COOKIE,
    DEVICE_COOKIE_PATH, LEGACY_COOKIE_PATH, MAX_AGE_MS, SCHEMA, prepare, isAdminIdentity, badgeEligible, sameIdentity };
