'use strict';
// 看板卡 1420 B段：中樞可安裝 App 接線（manifest 公開、記住裝置、待裁決計數）。
// 安全邊界：公開只有 manifest 與圖示；裝置憑證只存在裝置端 cookie，伺服器只存 SHA-256 雜湊；
// 換通行碼（mailbox version 變更）全部裝置失效；計數未登入/無權限不給數字。
const crypto = require('crypto');
const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');

const DEVICE_COOKIE = 'aihankapps_hub_device';
const MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000; // 瀏覽器 cookie 上限約 400 天，每次打開滑動延長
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

const SCHEMA = [`CREATE TABLE IF NOT EXISTS aihankapps_hub_devices (
    id TEXT PRIMARY KEY, identity TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL, epoch TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ)`,
'CREATE INDEX IF NOT EXISTS idx_aihankapps_hub_devices_identity ON aihankapps_hub_devices (identity, last_seen_at DESC)'];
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

// deps: getPool, now, epochOf（換通行碼版本）, identityOf（既有登入：通行碼 session 或管理者，
// 由主程式注入，回傳 identity 字串或 null；管理者回 'admin'）, loadAlerts（同一 alerts 計算）, audit（可選）
function create({ getPool, now = Date.now, epochOf = () => mailbox.versionOf(), identityOf, loadAlerts, audit } = {}) {
    if (typeof identityOf !== 'function' || typeof loadAlerts !== 'function') throw new Error('hub app requires identityOf and loadAlerts');
    const cookieHeader = (value, maxAgeSec) =>
        `${DEVICE_COOKIE}=${value}; Path=/AiHankApps/hub/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Strict`;
    const sameOrigin = req => {
        const origin = req.get('origin');
        return !origin || ['https://eclawbot.com', 'https://www.eclawbot.com'].includes(origin)
            || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    };
    async function deviceOf(req) {
        const token = parseCookies(req)[DEVICE_COOKIE];
        if (!token) return null;
        await prepare(getPool());
        const rows = (await getPool().query(
            'SELECT * FROM aihankapps_hub_devices WHERE token_hash = $1', [hashToken(token)])).rows;
        const rec = rows[0];
        if (!rec || rec.revoked_at || String(rec.epoch) !== String(epochOf()) || ms(rec.expires_at) <= now()) return null;
        return rec;
    }
    // 每次打開：驗裝置並滑動延長（上限 400 天），回新 cookie；失效回 null。
    async function touch(req, res) {
        const rec = await deviceOf(req);
        if (!rec) return null;
        const t = now(), expires = t + MAX_AGE_MS;
        await getPool().query('UPDATE aihankapps_hub_devices SET last_seen_at = $2, expires_at = $3 WHERE id = $1',
            [rec.id, new Date(t), new Date(expires)]);
        res.set('Set-Cookie', cookieHeader(parseCookies(req)[DEVICE_COOKIE], Math.floor(MAX_AGE_MS / 1000)));
        return { ...rec, last_seen_at: new Date(t), expires_at: new Date(expires) };
    }
    function mountApi(router) {
        const json = express.json({ limit: '4kb' });
        // 登入成功後記住這台裝置：需既有登入身分，發裝置憑證（只回 cookie，伺服器存雜湊）。
        router.post('/app/devices', json, async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            const id = await identityOf(req);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated' });
            try {
                await prepare(getPool());
                const token = crypto.randomBytes(32).toString('base64url');
                const t = now();
                const rec = { id: crypto.randomUUID(), identity: id, token_hash: hashToken(token),
                    label: cleanLabel(req.body && req.body.label), epoch: String(epochOf()),
                    created_at: new Date(t), last_seen_at: new Date(t), expires_at: new Date(t + MAX_AGE_MS) };
                await getPool().query(
                    'INSERT INTO aihankapps_hub_devices (id, identity, token_hash, label, epoch, created_at, last_seen_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
                    [rec.id, rec.identity, rec.token_hash, rec.label, rec.epoch, rec.created_at, rec.last_seen_at, rec.expires_at]);
                if (audit) audit(req, id, 'hub_device_remember', 'success');
                res.set('Set-Cookie', cookieHeader(token, Math.floor(MAX_AGE_MS / 1000)));
                return res.json({ success: true, device: publicDevice(rec) });
            } catch (_) { return res.status(503).json({ success: false, error: 'Device store unavailable' }); }
        });
        // 我的裝置清單：登入身分自己的裝置（管理者看 admin 身分裝置），不回雜湊。
        router.get('/app/devices', async (req, res) => {
            const id = await identityOf(req);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated' });
            try {
                await prepare(getPool());
                const rows = (await getPool().query(
                    'SELECT * FROM aihankapps_hub_devices WHERE identity = $1 AND epoch = $2 AND revoked_at IS NULL AND expires_at > $3 ORDER BY last_seen_at DESC',
                    [id, String(epochOf()), new Date(now())])).rows;
                const current = await deviceOf(req);
                return res.json({ success: true, devices: rows.map(r => ({ ...publicDevice(r), current: !!current && current.id === r.id })) });
            } catch (_) { return res.status(503).json({ success: false, error: 'Device store unavailable' }); }
        });
        // 登出單台（只限自己身分的裝置）。
        router.delete('/app/devices/:id', async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            const id = await identityOf(req);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated' });
            if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id || ''))) return res.status(400).json({ success: false, error: 'Invalid device id' });
            try {
                await prepare(getPool());
                const out = await getPool().query(
                    'UPDATE aihankapps_hub_devices SET revoked_at = $3 WHERE id = $1 AND identity = $2 AND revoked_at IS NULL',
                    [req.params.id, id, new Date(now())]);
                if (audit) audit(req, id, 'hub_device_revoke_one', out.rowCount ? 'success' : 'not_found');
                return res.json({ success: true, revoked: out.rowCount || 0 });
            } catch (_) { return res.status(503).json({ success: false, error: 'Device store unavailable' }); }
        });
        // 登出全部（自己身分全部裝置）。
        router.post('/app/devices/revoke-all', async (req, res) => {
            if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'Same-origin access required' });
            const id = await identityOf(req);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated' });
            try {
                await prepare(getPool());
                const out = await getPool().query(
                    'UPDATE aihankapps_hub_devices SET revoked_at = $2 WHERE identity = $1 AND revoked_at IS NULL',
                    [id, new Date(now())]);
                if (audit) audit(req, id, 'hub_device_revoke_all', 'success');
                res.set('Set-Cookie', cookieHeader('', 0));
                return res.json({ success: true, revoked: out.rowCount || 0 });
            } catch (_) { return res.status(503).json({ success: false, error: 'Device store unavailable' }); }
        });
        // 待裁決件數：登入且有裁決權限（管理者或 commander/console）才給；同一 needsHank 算法。
        router.get('/app/badge-count', async (req, res) => {
            const id = await identityOf(req);
            if (!id) return res.status(401).json({ success: false, error: 'Not authenticated' });
            if (!['admin', 'commander', 'console'].includes(id)) {
                return res.status(403).json({ success: false, error: 'Decision access required' });
            }
            try {
                const answer = await loadAlerts();
                return res.json({ success: true, count: countNeedsHank(answer.alerts),
                    generatedAt: answer.computedAt, version: 1 });
            } catch (_) { return res.status(503).json({ success: false, error: 'Count unavailable' }); }
        });
    }
    return { mountApi, deviceOf, touch, MANIFEST };
}
module.exports = { create, MANIFEST, needsHank, countNeedsHank, hashToken, cleanLabel, DEVICE_COOKIE, MAX_AGE_MS, SCHEMA, prepare };
