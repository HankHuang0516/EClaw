'use strict';
// 警示直接播影片（12/29 Hank，看板 #1333：「把警示介面優化到能直接撥放示範影片我再逐一看+給評論」）。
// 一則警示一支影片，存在警示自己名下；誰能掛、誰能看，跟警示直接掛圖（aihankapps-hub-alert-images.js）一樣。
//   POST /api/aihankapps/hub/alert-videos/<警示 ID>?filename=x.mp4&width=&height=&seconds=[&replace=1]   mp4 原檔（Content-Type video/mp4）
//   POST /api/aihankapps/hub/alert-videos/<警示 ID>/<影片編號>/poster                                     封面圖（png／jpg／webp）
//   GET  /api/aihankapps/hub/alert-videos/<警示 ID>                                                      這則警示的影片
//   GET  /api/aihankapps/hub/alert-videos/<警示 ID>/<影片編號>[/poster]                                    影片（支援分段讀取）、封面
// 保留：警示還開著就一直留（他還沒看完）；結案滿 7 天清掉。全部合計到上限時，先清已結案最久的，還是放不下才拒收。
const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const video = require('./hub-task-video');
const { attachmentInput, compressAttachment, ATTACHMENT_UPLOAD_MAX_BYTES } = require('./aihankapps-hub-tasks');

const TABLE = 'aihankapps_hub_alert_videos';
const NOTES = 'aihankapps_hub_notes';
const POSTER_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const POSTER_MAX_BYTES = 400 * 1024;
const TOTAL_MAX_BYTES = 200 * 1024 * 1024;     // 全部警示合計，約 60 支
const KEEP_CLOSED_DAYS = 7;
const SWEEP_EVERY_MS = 6 * 3600 * 1000;
const REF = /^[A-Za-z0-9._@:-]{1,200}$/;
const WRITERS = new Set([...mailbox.MUSE_IDS, 'dot', 'commander', 'console', 'admin']);
const PATH = '/api/aihankapps/hub/alert-videos/';

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
        id BIGSERIAL PRIMARY KEY, ref TEXT NOT NULL UNIQUE,
        filename TEXT NOT NULL, mime TEXT NOT NULL DEFAULT '${video.VIDEO_MIME}' CHECK (mime = '${video.VIDEO_MIME}'),
        size INT NOT NULL CHECK (size > 0 AND size <= ${video.VIDEO_MAX_BYTES}),
        data BYTEA NOT NULL, width INT NOT NULL, height INT NOT NULL, seconds INT NOT NULL,
        poster BYTEA, poster_mime TEXT CHECK (poster_mime IS NULL OR poster_mime IN ('image/png', 'image/jpeg', 'image/webp')),
        uploaded_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    // mp4 本來就壓過；不再壓一次，手機一段一段要的時候資料庫才能直接取那一段
    `ALTER TABLE ${TABLE} ALTER COLUMN data SET STORAGE EXTERNAL`,
];
const ERRORS = {
    ALERT_UNAUTHORIZED: 401, ALERT_FORBIDDEN: 403, ALERT_NOT_FOUND: 404, ALERT_METHOD: 405,
    ALERT_REF: 400, ALERT_CLOSED: 409, ALERT_VIDEO_EXISTS: 409, ALERT_VIDEO_FULL: 409, ALERT_VIDEO_SHAPE: 400, ALERT_UNAVAILABLE: 503,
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
    if (!REF.test(ref)) fail('ALERT_REF', { pattern: REF.source, example: 'human-exam-film-3' });
    return ref;
}
function idOf(value) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1) fail('ALERT_NOT_FOUND');
    return id;
}
const COLUMNS = 'id, ref, filename, size, width, height, seconds, poster IS NOT NULL AS has_poster, uploaded_by, created_at';
function present(row) {
    const url = PATH + encodeURIComponent(String(row.ref)) + '/' + Number(row.id);
    return { id: Number(row.id), ref: String(row.ref), filename: row.filename, size: Number(row.size), width: Number(row.width), height: Number(row.height), seconds: Number(row.seconds),
        uploadedBy: row.uploaded_by, createdAt: row.created_at instanceof Date ? row.created_at.getTime() : Date.parse(row.created_at) || null,
        url, poster: row.has_poster ? url + '/poster' : null };
}
function whole(value, name, max) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > max) fail('ALERT_VIDEO_SHAPE', { field: name, hint: '用 alert-video.mjs 上傳，寬、高、秒數會自己帶' });
    return n;
}
function videoInput(upload) {
    const filename = String(upload.filename || '').trim();
    if (!filename || filename.length > 200 || /[\\/\u0000-\u001f\u007f]/.test(filename) || !/\.mp4$/i.test(filename)) fail('TASK_ATTACHMENT_TYPE', { reason: 'video_filename', hint: video.HINTS.name });
    const data = Buffer.isBuffer(upload.data) ? upload.data : Buffer.alloc(0);
    if (data.length > video.VIDEO_MAX_BYTES) fail('TASK_ATTACHMENT_SIZE', { limit: video.VIDEO_MAX_BYTES, hint: video.HINTS.too_large(data.length) });
    const problem = video.mp4Problem(data);
    if (problem) fail('TASK_ATTACHMENT_TYPE', { reason: problem, hint: video.HINTS[problem] });
    return { filename, data, width: whole(upload.width, 'width', 4096), height: whole(upload.height, 'height', 4096), seconds: whole(upload.seconds, 'seconds', 3600) };
}
// 結案滿 7 天、或警示紀錄已經不在的，清掉。開著的不碰。
async function sweep(query) {
    return (await query(`DELETE FROM ${TABLE} v WHERE
        EXISTS (SELECT 1 FROM ${NOTES} n WHERE n.ref = v.ref AND n.state = 'done' AND n.updated_at < NOW() - INTERVAL '${KEEP_CLOSED_DAYS} days')
        OR (v.created_at < NOW() - INTERVAL '30 days' AND NOT EXISTS (SELECT 1 FROM ${NOTES} n WHERE n.ref = v.ref))`)).rowCount || 0;
}
async function addVideo(pool, ref, actor, upload, { replace = false, totalMax = TOTAL_MAX_BYTES } = {}) {
    if (!WRITERS.has(actor)) fail('ALERT_FORBIDDEN');
    const input = videoInput(upload);
    await prepare(pool);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [TABLE]);   // 合計上限要一支一支算
        const note = (await client.query(`SELECT ref, state FROM ${NOTES} WHERE ref = $1 FOR UPDATE`, [ref])).rows[0];
        if (!note) fail('ALERT_NOT_FOUND', { hint: '先建警示，中樞上有這則才能掛影片' });
        if (note.state === 'done') fail('ALERT_CLOSED', { hint: '這則警示已經結案，不能再掛影片' });
        await sweep((sql, values) => client.query(sql, values));
        const had = (await client.query(`SELECT id FROM ${TABLE} WHERE ref = $1`, [ref])).rows[0];
        if (had && !replace) fail('ALERT_VIDEO_EXISTS', { hint: '一則警示一支影片。要換成新版加 --replace；另一支請另外開一則警示' });
        if (had) await client.query(`DELETE FROM ${TABLE} WHERE ref = $1`, [ref]);
        const total = async () => Number((await client.query(`SELECT COALESCE(SUM(size), 0)::bigint AS total FROM ${TABLE}`)).rows[0].total);
        while (await total() + input.data.length > totalMax) {
            const gone = await client.query(`DELETE FROM ${TABLE} WHERE id = (SELECT v.id FROM ${TABLE} v JOIN ${NOTES} n ON n.ref = v.ref WHERE n.state = 'done' ORDER BY n.updated_at LIMIT 1)`);
            if (!gone.rowCount) fail('ALERT_VIDEO_FULL', { limit: totalMax, hint: '還沒看完的影片已經放滿了。先把看完的警示結案再掛' });
        }
        const row = (await client.query(`INSERT INTO ${TABLE} (ref, filename, size, data, width, height, seconds, uploaded_by)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
        [ref, input.filename, input.data.length, input.data, input.width, input.height, input.seconds, actor])).rows[0];
        await client.query('COMMIT');
        return present(row);
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (_) { /* the original error is what matters */ }
        throw error;
    } finally { client.release(); }
}
async function setPoster(pool, ref, id, actor, upload) {
    if (!WRITERS.has(actor)) fail('ALERT_FORBIDDEN');
    await prepare(pool);
    const image = await compressAttachment(attachmentInput(upload.filename || 'poster.jpg', upload.mime, upload.data));
    if (image.data.length > POSTER_MAX_BYTES) fail('TASK_ATTACHMENT_SIZE', { limit: POSTER_MAX_BYTES });
    const row = (await pool.query(`UPDATE ${TABLE} SET poster = $3, poster_mime = $4 WHERE ref = $1 AND id = $2 RETURNING ${COLUMNS}`, [ref, id, image.data, image.mime])).rows[0];
    if (!row) fail('ALERT_NOT_FOUND');
    return present(row);
}
async function listVideos(pool, ref) {
    await prepare(pool);
    return (await pool.query(`SELECT ${COLUMNS} FROM ${TABLE} WHERE ref = $1`, [ref])).rows.map(present);
}
// 給 /hub/data（readInbox）用：這些警示各有哪支影片（不含影片本身）。表還沒建就是都沒有。
async function videosByRef(query, refs) {
    const list = [...new Set((refs || []).filter(r => typeof r === 'string' && REF.test(r)))];
    if (!list.length) return {};
    const table = (await query('SELECT to_regclass($1) AS t', ['public.' + TABLE])).rows[0];
    if (!table || !table.t) return {};
    const out = {};
    for (const row of (await query(`SELECT ${COLUMNS} FROM ${TABLE} WHERE ref = ANY($1::text[]) LIMIT 500`, [list])).rows) out[row.ref] = [present(row)];
    return out;
}

function mount(router, { getPool, secret, isAdmin, sessionIdentity, isReady = () => true, version, disabled, onChange = () => {}, now = Date.now, log = console } = {}) {
    const api = express.Router();
    const rawVideo = express.raw({ type: video.VIDEO_MIME, limit: video.VIDEO_MAX_BYTES });
    const rawPoster = express.raw({ type: POSTER_TYPES, limit: ATTACHMENT_UPLOAD_MAX_BYTES });
    const gate = video.uploadGate(2);
    let swept = 0;
    const reply = (res, status, error, detail) => res.status(status).json({ success: false, error, ...(detail ? { detail } : {}) });
    const guard = work => async (req, res, next) => {
        try { return await work(req, res, next); }
        catch (error) {
            if (res.headersSent) return res.destroy();
            if (error && ERRORS[error.code] && error.status === ERRORS[error.code]) return reply(res, error.status, error.code, error.detail);
            log.error('[AiHankAppsHub] alert video request failed');
            return reply(res, 503, 'ALERT_UNAVAILABLE');
        }
    };
    const body = reader => (req, res, next) => reader(req, res, error => {
        if (!error) return next();
        const big = error.type === 'entity.too.large';
        return reply(res, big ? 413 : 400, big ? 'TASK_ATTACHMENT_SIZE' : 'TASK_SHAPE', big ? { hint: video.HINTS.too_large(Number(req.get('content-length')) || 0) } : undefined);
    });
    const typeOf = req => String(req.get('content-type') || '').split(';')[0].trim().toLowerCase();
    api.use(guard(async (req, res, next) => {
        const header = req.get('authorization');
        const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
        const actor = (match && mailbox.identify(secret, match[1], { version, disabled }))
            || (typeof sessionIdentity === 'function' ? sessionIdentity(req) : null);
        if (actor) req.alertActor = actor;
        else if (await isAdmin?.(req)) req.alertActor = 'admin';
        else fail('ALERT_UNAUTHORIZED');
        if (!isReady()) return reply(res, 503, 'ALERT_UNAVAILABLE');
        if (now() - swept > SWEEP_EVERY_MS) {   // 沒有新上傳時也會清
            swept = now();
            prepare(getPool()).then(() => sweep((sql, values) => getPool().query(sql, values))).catch(() => { swept = 0; });
        }
        return next();
    }));
    // 不能掛的人先擋掉，不用收完整支檔
    const writer = guard(async (req, _res, next) => { if (!WRITERS.has(req.alertActor)) fail('ALERT_FORBIDDEN'); return next(); });
    api.post('/:ref', writer, guard(async (req, res, next) => (await gate(res) ? next() : res.destroyed ? undefined : reply(res, 503, 'ALERT_UNAVAILABLE', { hint: video.HINTS.busy }))), body(rawVideo),
        guard(async (req, res) => {
            const saved = await addVideo(getPool(), refOf(req.params.ref), req.alertActor, { filename: req.query.filename, data: typeOf(req) === video.VIDEO_MIME ? req.body : null,
                width: req.query.width, height: req.query.height, seconds: req.query.seconds }, { replace: req.query.replace === '1' });
            onChange();
            return res.status(201).json({ success: true, video: saved });
        }));
    api.post('/:ref/:id/poster', writer, body(rawPoster), guard(async (req, res) => {
        const saved = await setPoster(getPool(), refOf(req.params.ref), idOf(req.params.id), req.alertActor, { filename: req.query.filename, mime: typeOf(req), data: req.body });
        onChange();
        return res.status(201).json({ success: true, video: saved });
    }));
    api.get('/:ref', guard(async (req, res) => res.json({ success: true, videos: await listVideos(getPool(), refOf(req.params.ref)) })));
    api.get('/:ref/:id', guard(async (req, res) => {
        const ref = refOf(req.params.ref), id = idOf(req.params.id);
        await prepare(getPool());
        const row = (await getPool().query(`SELECT id, filename, size, TRUE AS stored FROM ${TABLE} WHERE ref = $1 AND id = $2`, [ref, id])).rows[0];
        if (!row || !await video.sendVideo(getPool(), req, res, row, TABLE)) fail('ALERT_NOT_FOUND');
    }));
    api.get('/:ref/:id/poster', guard(async (req, res) => {
        const ref = refOf(req.params.ref), id = idOf(req.params.id);
        await prepare(getPool());
        const row = (await getPool().query(`SELECT poster, poster_mime FROM ${TABLE} WHERE ref = $1 AND id = $2`, [ref, id])).rows[0];
        if (!row || !row.poster) fail('ALERT_NOT_FOUND');
        res.set({ 'Content-Type': row.poster_mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Length': row.poster.length });
        return res.send(row.poster);
    }));
    api.use((_req, res) => reply(res, 405, 'ALERT_METHOD'));
    router.use('/alert-videos', api);
}

module.exports = { SCHEMA, TABLE, TOTAL_MAX_BYTES, KEEP_CLOSED_DAYS, prepare, addVideo, setPoster, listVideos, videosByRef, sweep, mount };
