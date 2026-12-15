'use strict';
// 中樞缺口 G3（看板 #51, 2026-12-15）：原價查價 Mac 與 muse 共用。
// Mac（console 身份）與現任查價 muse 並行查價時，兩邊先向中樞拿領件鎖，同一件同時只有一人；
// Mac 的四塊查價記憶（查過沒有/覆核退回）推到中樞，muse 領件前先跳過未到期的；
// 寫入紀錄歷史經閘道唯讀查 Wishlist，不用 Wishlist 金鑰（金鑰只在本機 env）。
//   POST   /retail/claims            {productKey, by, ttlMin<=90}  領件（競態只有一個成功，409 附持有者）
//   DELETE /retail/claims/:key       釋放（只有持有者或 console/commander）
//   GET    /retail/claims/:key       查持有者（過期視同無人）
//   POST   /retail/memory            {productKey, source, result, expiresAt}  只限 console 與現任查價 muse
//   GET    /retail/memory            未到期清單（查價 muse/commander/console）
//   寫入紀錄歷史走閘道白名單 GET /gateway/wishlist/api/retail-price-admin/observations?productKey=（限流+稽核）
const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const { safeUpdatedAtToISO } = require('./safe-date');

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_retail_claims (
        product_key TEXT PRIMARY KEY, by_id TEXT NOT NULL,
        claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_retail_memory (
        product_key TEXT NOT NULL, source TEXT NOT NULL, result TEXT NOT NULL,
        by_id TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (product_key, source, result))`,
    'CREATE INDEX IF NOT EXISTS idx_aihankapps_hub_retail_memory_exp ON aihankapps_hub_retail_memory (expires_at)',
];
const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
    if (!preparations.has(pool)) {
        const promise = (async () => { for (const sql of SCHEMA) await pool.query(sql); })()
            .catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}
const retailMuse = env => String((env && env.AIHANKAPPS_RETAIL_MUSE) || 'muse-2');
const isMuse = id => mailbox.MUSE_IDS.includes(id);
const keyOk = k => typeof k === 'string' && k.length >= 1 && k.length <= 200 && !/[\s\x00-\x1f]/.test(k);

function mount(router, { getPool, secret, version, disabled, env = process.env, now = Date.now, log = console, getHolder } = {}) {
    const fail = (res, status, error, extra) => res.status(status).json({ success: false, error, ...(extra || {}) });
    const who = req => {
        const m = /^Bearer\s+(\S+)$/i.exec(String(req.get('authorization') || '').trim());
        return m ? mailbox.identify(secret, m[1], { version, disabled }) : null;
    };
    const guard = (res, id, allowed) => {
        if (!id) { fail(res, 401, 'RETAIL_UNAUTHORIZED'); return false; }
        if (!allowed(id)) { fail(res, 403, 'RETAIL_FORBIDDEN'); return false; }
        return true;
    };
    const claimants = id => isMuse(id) || id === 'dot' || id === 'console' || id === 'commander';
    // 讀記憶/紀錄限現任查價 muse、commander、console、值班席位現任（審查修2）
    const readers = async id => id === retailMuse(env) || id === 'commander' || id === 'console' ||
        (getHolder && id === await getHolder().catch(() => null));
    const json = express.json({ limit: '64kb' });

    router.post('/retail/claims', json, async (req, res) => {
        const id = who(req);
        if (!guard(res, id, claimants)) return;
        const { productKey, by, ttlMin } = req.body || {};
        if (!keyOk(productKey)) return fail(res, 400, 'RETAIL_KEY_SHAPE');
        const holder = by || id;
        // by 只能是自己；console（Mac）可用 'mac'
        if (holder !== id && !(id === 'console' && holder === 'mac')) return fail(res, 403, 'RETAIL_BY_FORBIDDEN');
        const ttl = Math.min(Math.max(Number(ttlMin) || 30, 1), 90);
        const expires = new Date(now() + ttl * 60000);
        try {
            await prepare(getPool());
            // 原子領件：不存在或已過期才寫入，競態只有一個 RETURNING
            const r = await getPool().query(
                `INSERT INTO aihankapps_hub_retail_claims (product_key, by_id, expires_at) VALUES ($1,$2,$3)
                 ON CONFLICT (product_key) DO UPDATE SET by_id=EXCLUDED.by_id, claimed_at=NOW(), expires_at=EXCLUDED.expires_at
                 WHERE aihankapps_hub_retail_claims.expires_at <= NOW() OR aihankapps_hub_retail_claims.by_id = EXCLUDED.by_id
                 RETURNING product_key, by_id, expires_at`, [productKey, holder, expires]);
            if (r.rows.length) return res.json({ success: true, productKey, by: holder, expiresAt: r.rows[0].expires_at });
            const cur = await getPool().query(
                'SELECT by_id, expires_at FROM aihankapps_hub_retail_claims WHERE product_key=$1', [productKey]);
            return fail(res, 409, 'RETAIL_CLAIMED', { heldBy: cur.rows[0] && cur.rows[0].by_id,
                expiresAt: cur.rows[0] && cur.rows[0].expires_at });
        } catch (e) { log.error('[AiHankAppsHub] retail claim failed:', e.message); return fail(res, 500, 'RETAIL_FAILED'); }
    });

    router.get('/retail/claims/:key', async (req, res) => {
        const id = who(req);
        if (!guard(res, id, claimants)) return;
        if (!keyOk(req.params.key)) return fail(res, 400, 'RETAIL_KEY_SHAPE');
        try {
            await prepare(getPool());
            const r = await getPool().query(
                'SELECT by_id, expires_at FROM aihankapps_hub_retail_claims WHERE product_key=$1 AND expires_at > NOW()',
                [req.params.key]);
            return res.json({ success: true, productKey: req.params.key,
                heldBy: r.rows[0] ? r.rows[0].by_id : null, expiresAt: r.rows[0] ? r.rows[0].expires_at : null });
        } catch (e) { log.error('[AiHankAppsHub] retail claim read failed:', e.message); return fail(res, 500, 'RETAIL_FAILED'); }
    });

    router.delete('/retail/claims/:key', async (req, res) => {
        const id = who(req);
        if (!guard(res, id, claimants)) return;
        if (!keyOk(req.params.key)) return fail(res, 400, 'RETAIL_KEY_SHAPE');
        try {
            await prepare(getPool());
            const holders = id === 'console' ? ['console', 'mac'] : [id];
            const r = (id === 'commander')
                ? await getPool().query('DELETE FROM aihankapps_hub_retail_claims WHERE product_key=$1 RETURNING product_key', [req.params.key])
                : await getPool().query('DELETE FROM aihankapps_hub_retail_claims WHERE product_key=$1 AND by_id = ANY($2) RETURNING product_key',
                    [req.params.key, holders]);
            return res.json({ success: true, released: r.rows.length > 0 });
        } catch (e) { log.error('[AiHankAppsHub] retail release failed:', e.message); return fail(res, 500, 'RETAIL_FAILED'); }
    });

    router.post('/retail/memory', json, async (req, res) => {
        const id = who(req);
        if (!guard(res, id, x => x === 'console' || x === retailMuse(env))) return;
        const items = Array.isArray(req.body && req.body.items) ? req.body.items : [req.body || {}];
        if (!items.length || items.length > 500) return fail(res, 400, 'RETAIL_MEMORY_SHAPE');
        for (const it of items) {
            if (!keyOk(it.productKey) || !keyOk(it.source) || !keyOk(it.result) ||
                !(Date.parse(it.expiresAt) > now())) return fail(res, 400, 'RETAIL_MEMORY_SHAPE');
        }
        try {
            await prepare(getPool());
            for (const it of items) {
                await getPool().query(
                    `INSERT INTO aihankapps_hub_retail_memory (product_key, source, result, by_id, expires_at)
                     VALUES ($1,$2,$3,$4,$5)
                     ON CONFLICT (product_key, source, result) DO UPDATE
                     SET by_id=EXCLUDED.by_id, expires_at=EXCLUDED.expires_at, updated_at=NOW()`,
                    [it.productKey, it.source, it.result, id, new Date(it.expiresAt)]);
            }
            return res.json({ success: true, saved: items.length });
        } catch (e) { log.error('[AiHankAppsHub] retail memory failed:', e.message); return fail(res, 500, 'RETAIL_FAILED'); }
    });

    router.get('/retail/memory', async (req, res) => {
        const id = who(req);
        if (!id) return fail(res, 401, 'RETAIL_UNAUTHORIZED');
        if (!(await readers(id))) return fail(res, 403, 'RETAIL_FORBIDDEN');
        const limit = Math.min(Math.max(Number(req.query.limit) || 2000, 1), 5000);
        // 複合游標（第二次審查）：同時間戳跨頁不漏。updatedAfter 接受舊 ISO 或游標字串。
        let cur = null;
        if (req.query.updatedAfter) {
            try { cur = JSON.parse(Buffer.from(String(req.query.updatedAfter), 'base64url').toString()); }
            catch { const d = new Date(req.query.updatedAfter);
                if (!isNaN(d)) cur = [d.toISOString(), '', '', '']; }
            if (!Array.isArray(cur) || cur.length !== 4 || isNaN(new Date(cur[0])))
                return fail(res, 400, 'RETAIL_MEMORY_SHAPE');
        }
        try {
            await prepare(getPool());
            const r = await getPool().query(
                `SELECT product_key, source, result, by_id, expires_at, updated_at, updated_at::text AS cursor_ts FROM aihankapps_hub_retail_memory
                 WHERE expires_at > NOW() AND ($1::timestamptz IS NULL OR
                   (updated_at, product_key, source, result) > ($1, $2, $3, $4))
                 ORDER BY updated_at, product_key, source, result LIMIT $5`,
                cur ? [cur[0], cur[1], cur[2], cur[3], limit + 1] : [null, '', '', '', limit + 1]);
            const rows = r.rows.slice(0, limit);
            const last = rows[rows.length - 1];
            return res.json({ success: true, items: rows.map(x => ({ productKey: x.product_key,
                source: x.source, result: x.result, by: x.by_id, expiresAt: x.expires_at, updatedAt: safeUpdatedAtToISO(x) })),
                nextCursor: r.rows.length > limit && last ? Buffer.from(JSON.stringify(
                    [last.cursor_ts, last.product_key, last.source, last.result]))
                    .toString('base64url') : null });
        } catch (e) { log.error('[AiHankAppsHub] retail memory read failed:', e.message); return fail(res, 500, 'RETAIL_FAILED'); }
    });

}
module.exports = { mount, SCHEMA, prepare, retailMuse };
