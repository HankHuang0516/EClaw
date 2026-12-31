'use strict';
// 看板卡 1420：中樞可安裝 App 接線（manifest 公開、記住裝置、待裁決計數、推播註冊）。
// 安全邊界：公開只有 manifest 與圖示；裝置憑證只存在裝置端 cookie，伺服器只存 SHA-256 雜湊；
// 換通行碼（mailbox version 變更）全部裝置失效；計數未登入/無權限不給數字。
// Dot 四項必修（2026-12-31）：
// 1) 裝置 cookie Path=/，頁面 /AiHankApps/hub/ 與 API /api/aihankapps/hub/ 都送得到
//    （舊 Path=/AiHankApps/hub/ 只送頁面、API 永遠收不到，自動登入接不通）；
//    既有 API 授權由主程式統一接入裝置身分（見 aihankapps-hub.js resolveDevice）。
// 2) 登出/撤銷/權限變化/換帳號同步撤銷記住裝置與推播註冊，逐身分隔離（見 revoke* 與主程式 mismatch 檢查）。
// 3) 角標同一登入後計數同步：GET /app/badge-count（附 generatedAt+identity），
//    PWA worker 與 Android 原生都依 generatedAt 防晚到覆蓋；推播註冊綁身分+裝置。
// 4) PWA worker 只清中樞自己前綴的快取（sw.js CACHE_PREFIX），不碰其他 App。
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
// 兩個身分是否同一帳戶：完全相同，或管理者裸 'admin' 與 'admin:<id>'（其中一邊拿不到帳號 id 時不誤殺）。
function sameIdentity(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    return isAdminIdentity(a) && isAdminIdentity(b) && (a === 'admin' || b === 'admin');
}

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
    keys_json TEXT, epoch TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at TIMESTAMPTZ)`,
'CREATE INDEX IF NOT EXISTS idx_aihankapps_hub_push_identity ON aihankapps_hub_push_registrations (identity, last_seen_at DESC)'];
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
// loadAlerts（同一 alerts 計算）, audit（可選）, disabledOf（通行碼身分停用清單，權限變化即失效）
function create({ getPool, now = Date.now, epochOf = () => mailbox.versionOf(), identityOf, primaryIdentityOf, loadAlerts, audit,
    disabledOf = () => mailbox.disabledOf() } = {}) {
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
    async function deletePushWhere(where, values) {
        await getPool().query(`DELETE FROM aihankapps_hub_push_registrations WHERE ${where}`, values);
    }
    async function revokeRow(rec) {
        if (!rec || rec.revoked_at) return 0;
        const out = await getPool().query(
            'UPDATE aihankapps_hub_devices SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL',
            [rec.id, new Date(now())]);
        await deletePushWhere('device_id = $1', [rec.id]);
        return out.rowCount || 0;
    }
    async function deviceOf(req) {
        const token = parseCookies(req)[DEVICE_COOKIE];
        if (!token) return null;
        await prepare(getPool());
        const rows = (await getPool().query(
            'SELECT * FROM aihankapps_hub_devices WHERE token_hash = $1', [hashToken(token)])).rows;
        const rec = rows[0];
        if (!rec || rec.revoked_at || ms(rec.expires_at) <= now()) return null;
        // 換通行碼或身分被停用（權限變化）：裝置與其推播註冊一併撤銷，不等下次登入才清。
        if (String(rec.epoch) !== String(epochOf()) || disabled(rec.identity)) {
            await revokeRow(rec).catch(() => {});
            return null;
        }
        return rec;
    }
    // 每次打開：驗裝置並滑動延長（上限 400 天），回新 cookie（Path=/，舊路徑一併清）；失效回 null。
    async function touch(req, res) {
        const rec = await deviceOf(req);
        if (!rec) return null;
        const t = now(), expires = t + MAX_AGE_MS;
        await getPool().query('UPDATE aihankapps_hub_devices SET last_seen_at = $2, expires_at = $3 WHERE id = $1',
            [rec.id, new Date(t), new Date(expires)]);
        setDeviceCookie(res, parseCookies(req)[DEVICE_COOKIE]);
        return { ...rec, last_seen_at: new Date(t), expires_at: new Date(expires) };
    }
    // 登出同步撤銷：撤銷這台瀏覽器帶的裝置（不論目前登入身分）+ 刪其推播註冊 + 清 cookie。
    // 回被撤銷的裝置紀錄或 null；呼叫端據此清角標。
    async function revokeCurrent(req, res) {
        let rec = null;
        try { rec = await deviceOf(req); } catch (_) { rec = null; }
        if (rec) await revokeRow(rec).catch(() => {});
        if (res) clearDeviceCookie(res);
        return rec;
    }
    // 換帳號/權限變化時主程式呼叫：裝置身分與目前正式登入不符即撤銷（逐帳戶隔離）。
    async function revokeIfMismatch(req, res, primaryIdentity) {
        const rec = await deviceOf(req).catch(() => null);
        if (!rec) return null;
        if (primaryIdentity && sameIdentity(rec.identity, primaryIdentity)) return rec;
        if (!primaryIdentity) return rec; // 沒有正式登入時裝置就是登入本身
        await revokeRow(rec).catch(() => {});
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
            const device = await deviceOf(req).catch(() => null);
            const id = primary || (device && device.identity) || await identityOf(req).catch(() => null);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated', badgeClear: true });
            return res.json({ success: true, identity: id, viaDevice: !primary && !!device,
                badgeEligible: badgeEligible(id), deviceId: device ? device.id : null });
        });
        // 登出（裝置/管理者/通行碼共用）：同步撤銷記住裝置與推播註冊、清 cookie、指示清角標。
        // 通行碼 session 的撤銷由既有 /passcode/logout 做，主程式在該路由前先呼叫 revokeCurrent。
        router.post('/app/logout', async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            const id = await identityOf(req).catch(() => null);
            const rec = await revokeCurrent(req, res);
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
                const current = await deviceOf(req).catch(() => null);
                const out = await getPool().query(
                    'UPDATE aihankapps_hub_devices SET revoked_at = $3 WHERE id = $1 AND identity = $2 AND revoked_at IS NULL',
                    [req.params.id, id, new Date(now())]);
                if (out.rowCount) await deletePushWhere('device_id = $1', [req.params.id]);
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
                const out = await getPool().query(
                    'UPDATE aihankapps_hub_devices SET revoked_at = $2 WHERE identity = $1 AND revoked_at IS NULL',
                    [id, new Date(now())]);
                await deletePushWhere('identity = $1', [id]);
                if (audit) audit(req, id, 'hub_device_revoke_all', 'success');
                clearDeviceCookie(res);
                return res.json({ success: true, revoked: out.rowCount || 0, badgeClear: true });
            } catch (_) { return res.status(503).json({ success: false, error: 'Device store unavailable' }); }
        });
        // 推播註冊（PWA Web Push / Android FCM 同一流程）：登入且有裁決權限才收，綁身分+這台裝置。
        // 同一 endpoint 換帳號重新註冊時改綁新身分，舊身分不再收到（逐帳戶隔離）。
        router.post('/app/push-registrations', jsonPush, async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            const id = await identityOf(req);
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
                const device = await deviceOf(req).catch(() => null);
                const deviceId = device && sameIdentity(device.identity, id) ? device.id : null;
                const t = new Date(now());
                await getPool().query(
                    `INSERT INTO aihankapps_hub_push_registrations
                        (id, identity, device_id, platform, endpoint, endpoint_hash, keys_json, epoch, created_at, last_seen_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
                     ON CONFLICT (endpoint_hash) DO UPDATE SET identity = EXCLUDED.identity,
                        device_id = EXCLUDED.device_id, platform = EXCLUDED.platform, endpoint = EXCLUDED.endpoint,
                        keys_json = EXCLUDED.keys_json, epoch = EXCLUDED.epoch,
                        last_seen_at = EXCLUDED.last_seen_at, revoked_at = NULL`,
                    [crypto.randomUUID(), id, deviceId, platform, endpoint, hashToken(endpoint), keysJson,
                        String(epochOf()), t]);
                if (audit) audit(req, id, 'hub_push_register', platform);
                return res.json({ success: true, platform, identity: id, deviceBound: !!deviceId });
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
                return res.json({ success: true, count: countNeedsHank(answer.alerts),
                    generatedAt: answer.computedAt, identity: id, version: 1 });
            } catch (_) { return res.status(503).json({ success: false, error: 'Count unavailable' }); }
        });
    }
    return { mountApi, deviceOf, touch, revokeCurrent, revokeIfMismatch, MANIFEST };
}
module.exports = { create, MANIFEST, needsHank, countNeedsHank, hashToken, cleanLabel, DEVICE_COOKIE,
    DEVICE_COOKIE_PATH, LEGACY_COOKIE_PATH, MAX_AGE_MS, SCHEMA, prepare, isAdminIdentity, badgeEligible, sameIdentity };
