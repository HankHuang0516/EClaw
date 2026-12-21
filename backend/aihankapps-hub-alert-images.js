'use strict';
// 警示直接掛圖（12/21 Hank #350：「把「警示本身直接掛圖」做進去, 這樣可以擴展更多功能 就這樣」；背景 #346／#348／#349：
//   agent 發現 UI/UX 問題先貼警示＋before/after 紅圈圖，Hank 選警示直接掛圖、不借卡附件）。
// 圖存在警示自己名下（這張表），跟看板卡的附件無關；收的格式、轉 WebP、單張 2 MB 上限沿用看板附件（#476）。
//   POST /api/aihankapps/hub/alert-images/<警示 ID>?filename=x.png   原始圖檔 bytes（Content-Type image/png|jpeg|webp）
//   GET  /api/aihankapps/hub/alert-images/<警示 ID>                  這則警示的圖（編號、檔名、大小、網址）
//   GET  /api/aihankapps/hub/alert-images/<警示 ID>/<圖編號>          原圖（agent 抓來分析、警示頁點開看大圖）
// 誰能掛：muse-N、dot、commander、console（工作總站）、Hank（管理者）；duet-ro 只能看。警示要是中樞上有的（排程／值班建的
//   那則 note），而且還沒結案。誰都能讀（同一組通行碼或 Hank 登入）。
const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const { attachmentInput, compressAttachment, ATTACHMENT_MAX_BYTES, ATTACHMENT_UPLOAD_MAX_BYTES } = require('./aihankapps-hub-tasks');

const TABLE = 'aihankapps_hub_alert_images';
const NOTES = 'aihankapps_hub_notes';
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_COUNT = 12;                          // 一則警示最多 12 張（before／after 好幾組也夠）
const MAX_TOTAL_BYTES = 24 * 1024 * 1024;      // 一則警示合計（存下來的大小）
const REF = /^[A-Za-z0-9._@:-]{1,200}$/;       // 跟警示 note 的編號規則一樣
const WRITERS = new Set([...mailbox.MUSE_IDS, 'dot', 'commander', 'console', 'admin']);
const PATH = '/api/aihankapps/hub/alert-images/';

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
        id BIGSERIAL PRIMARY KEY, ref TEXT NOT NULL,
        filename TEXT NOT NULL, mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
        size INT NOT NULL CHECK (size > 0 AND size <= ${ATTACHMENT_MAX_BYTES}),
        data BYTEA NOT NULL, uploaded_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS ${TABLE}_ref ON ${TABLE} (ref, id)`,
];
const ERRORS = {
    ALERT_UNAUTHORIZED: 401, ALERT_FORBIDDEN: 403, ALERT_NOT_FOUND: 404, ALERT_METHOD: 405,
    ALERT_REF: 400, ALERT_CLOSED: 409, ALERT_IMAGE_LIMIT: 409, ALERT_UNAVAILABLE: 503,
    // 沿用看板附件的檢查（attachmentInput／compressAttachment 丟的錯）
    TASK_SHAPE: 400, TASK_ATTACHMENT_TYPE: 400, TASK_ATTACHMENT_SIZE: 413,
};
function fail(code, detail) { throw Object.assign(new Error(code), { code, status: ERRORS[code], detail }); }

const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(Object.assign(new Error('ALERT_UNAVAILABLE'), { code: 'ALERT_UNAVAILABLE', status: 503 }));
    if (!preparations.has(pool)) {
        const promise = (async () => { for (const sql of SCHEMA) await pool.query(sql); })().catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}
function refOf(value) {
    const ref = String(value || '');
    if (!REF.test(ref)) fail('ALERT_REF', { pattern: REF.source, example: 'human-card748-uiux' });
    return ref;
}
function present(row) {
    const ref = String(row.ref), id = Number(row.id);
    return { id, ref, filename: row.filename, mime: row.mime, size: Number(row.size), uploadedBy: row.uploaded_by,
        createdAt: row.created_at instanceof Date ? row.created_at.getTime() : Date.parse(row.created_at) || null,
        url: PATH + encodeURIComponent(ref) + '/' + id };
}

async function addImage(pool, ref, actor, upload) {
    if (!WRITERS.has(actor)) fail('ALERT_FORBIDDEN');
    await prepare(pool);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const note = (await client.query(`SELECT ref, state FROM ${NOTES} WHERE ref = $1 FOR UPDATE`, [ref])).rows[0];
        if (!note) fail('ALERT_NOT_FOUND', { hint: '先建警示（alert.raise／escalate），中樞上有這則才能掛圖' });
        if (note.state === 'done') fail('ALERT_CLOSED', { hint: '這則警示已經結案，不能再掛圖' });
        const input = await compressAttachment(attachmentInput(upload.filename, upload.mime, upload.data));
        const usage = (await client.query(`SELECT COUNT(*)::int AS n, COALESCE(SUM(size), 0)::bigint AS total FROM ${TABLE} WHERE ref = $1`, [ref])).rows[0];
        if (usage.n >= MAX_COUNT) fail('ALERT_IMAGE_LIMIT', { reason: 'count', limit: MAX_COUNT, current: usage.n });
        if (Number(usage.total) + input.data.length > MAX_TOTAL_BYTES) fail('ALERT_IMAGE_LIMIT', { reason: 'total_bytes', limit: MAX_TOTAL_BYTES, current: Number(usage.total) });
        const row = (await client.query(`INSERT INTO ${TABLE} (ref, filename, mime, size, data, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id, ref, filename, mime, size, uploaded_by, created_at`, [ref, input.filename, input.mime, input.data.length, input.data, actor])).rows[0];
        await client.query('COMMIT');
        return present(row);
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (_) { /* the original error is what matters */ }
        throw error;
    } finally { client.release(); }
}
async function listImages(pool, ref) {
    await prepare(pool);
    return (await pool.query(`SELECT id, ref, filename, mime, size, uploaded_by, created_at FROM ${TABLE} WHERE ref = $1 ORDER BY id`, [ref])).rows.map(present);
}
async function getImage(pool, ref, id) {
    await prepare(pool);
    const row = (await pool.query(`SELECT id, ref, filename, mime, size, data FROM ${TABLE} WHERE ref = $1 AND id = $2`, [ref, id])).rows[0];
    if (!row) fail('ALERT_NOT_FOUND');
    return row;
}
// 給 /hub/data（readInbox）用：這些警示各有哪些圖（不含圖本身）。表還沒建（還沒人掛過圖）就是都沒有。
async function imagesByRef(query, refs) {
    const list = [...new Set((refs || []).filter(r => typeof r === 'string' && REF.test(r)))];
    if (!list.length) return {};
    const table = (await query('SELECT to_regclass($1) AS t', ['public.' + TABLE])).rows[0];
    if (!table || !table.t) return {};
    const out = {};
    for (const row of (await query(`SELECT id, ref, filename, mime, size, uploaded_by, created_at FROM ${TABLE}
        WHERE ref = ANY($1::text[]) ORDER BY id LIMIT 2000`, [list])).rows) (out[row.ref] = out[row.ref] || []).push(present(row));
    return out;
}

function mount(router, { getPool, secret, isAdmin, sessionIdentity, isReady = () => true, version, disabled, log = console } = {}) {
    const api = express.Router();
    const raw = express.raw({ type: IMAGE_TYPES, limit: ATTACHMENT_UPLOAD_MAX_BYTES });
    const reply = (res, status, error, detail) => res.status(status).json({ success: false, error, ...(detail ? { detail } : {}) });
    const guard = work => async (req, res, next) => {
        try { return await work(req, res, next); }
        catch (error) {
            if (error && ERRORS[error.code] && error.status === ERRORS[error.code]) return reply(res, error.status, error.code, error.detail);
            log.error('[AiHankAppsHub] alert image request failed');
            return reply(res, 503, 'ALERT_UNAVAILABLE');
        }
    };
    api.use(guard(async (req, res, next) => {
        const header = req.get('authorization');
        const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
        const actor = (match && mailbox.identify(secret, match[1], { version, disabled }))
            || (typeof sessionIdentity === 'function' ? sessionIdentity(req) : null);
        if (actor) req.alertActor = actor;
        else if (await isAdmin?.(req)) req.alertActor = 'admin';
        else fail('ALERT_UNAUTHORIZED');
        if (!isReady()) return reply(res, 503, 'ALERT_UNAVAILABLE');
        return next();
    }));
    api.post('/:ref', (req, res, next) => raw(req, res, error => {
        if (error) return reply(res, error.type === 'entity.too.large' ? 413 : 400, error.type === 'entity.too.large' ? 'TASK_ATTACHMENT_SIZE' : 'TASK_SHAPE');
        return next();
    }), guard(async (req, res) => res.status(201).json({ success: true, image: await addImage(getPool(), refOf(req.params.ref), req.alertActor, {
        filename: req.query.filename, mime: String(req.get('content-type') || '').split(';')[0].trim().toLowerCase(), data: req.body }) })));
    api.get('/:ref', guard(async (req, res) => res.json({ success: true, images: await listImages(getPool(), refOf(req.params.ref)) })));
    api.get('/:ref/:id', guard(async (req, res) => {
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id < 1) fail('ALERT_NOT_FOUND');
        const image = await getImage(getPool(), refOf(req.params.ref), id);
        // 固定成檢查過的圖片型別，不讓瀏覽器猜、不會被當 HTML 跑
        res.set({ 'Content-Type': image.mime, 'X-Content-Type-Options': 'nosniff',
            'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(image.filename),
            'Cache-Control': 'private, no-store', 'Content-Length': image.data.length });
        return res.send(image.data);
    }));
    api.use((_req, res) => reply(res, 405, 'ALERT_METHOD'));
    router.use('/alert-images', api);
}

module.exports = { SCHEMA, TABLE, MAX_COUNT, MAX_TOTAL_BYTES, prepare, addImage, listImages, getImage, imagesByRef, mount };
