'use strict';
// 交件暫存 (2026-12-28): a short-lived place for pictures one hub agent hands to the Mac side.
//   Card attachments are the wrong place for them: they are recompressed, kept for days, count against the card's
//   limit and can only be replaced, not removed. Files here keep their original bytes and go away once collected.
//   POST   /api/aihankapps/hub/drops/<batch>?filename=x.jpg   raw image bytes (Content-Type image/jpeg|png|webp)
//   GET    /api/aihankapps/hub/drops/<batch>                  the files of a batch (id, name, size, sha256)
//   GET    /api/aihankapps/hub/drops/<batch>/<id>             one file, exactly as sent
//   DELETE /api/aihankapps/hub/drops/<batch>                  { "files": [{ "id", "sha256" }] }: remove what was collected
// A file that arrived or was replaced after the list was read does not match that list, so it stays.
// Who: SENDERS may only send. READERS (the Mac identities) may only read and remove. Nobody else, the administrator's
// browser session included, sees anything here: the passcode is the only credential.
// The same sender sending the same name again replaces that file, so a broken upload is simply repeated.
// Anything not collected is removed 24 hours after it arrived: never listed or served past that, and swept every hour.
const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const { attachmentInput } = require('./aihankapps-hub-tasks');
const crypto = require('crypto');

const TABLE = 'aihankapps_hub_drops';
const SENDERS = new Set(['muse-1', 'muse-7']);
const READERS = new Set(['commander', 'console']);
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_BATCH_FILES = 150;
const MAX_BATCH_BYTES = 80 * 1024 * 1024;
const MAX_TOTAL_BYTES = 300 * 1024 * 1024;     // everything waiting, all batches together
const KEEP = "INTERVAL '24 hours'";
const SWEEP_MS = 60 * 60 * 1000;
const FIRST_SWEEP_MS = 60 * 1000;               // soon after a start as well: a server restarted every half hour still sweeps
const MAX_WAITING = 60;                         // uploads waiting for their turn
const UPLOAD_MS = 60 * 1000;                    // one upload may hold its turn this long
const BATCH = /^[a-z0-9][a-z0-9-]{2,63}$/;

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
        id BIGSERIAL PRIMARY KEY, batch TEXT NOT NULL, sender TEXT NOT NULL, filename TEXT NOT NULL,
        mime TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
        size INT NOT NULL CHECK (size > 0 AND size <= ${MAX_FILE_BYTES}), sha256 TEXT NOT NULL,
        data BYTEA NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (batch, sender, filename)
    )`,
    `CREATE INDEX IF NOT EXISTS ${TABLE}_created ON ${TABLE} (created_at)`,
];
const ERRORS = {
    DROP_UNAUTHORIZED: 401, DROP_FORBIDDEN: 403, DROP_NOT_FOUND: 404, DROP_METHOD: 405,
    DROP_BATCH: 400, DROP_FILES: 400, DROP_LIMIT: 409, DROP_BUSY: 503, DROP_UNAVAILABLE: 503,
    // thrown by the shared picture check (attachmentInput)
    TASK_SHAPE: 400, TASK_ATTACHMENT_TYPE: 400, TASK_ATTACHMENT_SIZE: 413,
};
function fail(code, detail) { throw Object.assign(new Error(code), { code, status: ERRORS[code], detail }); }

const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(Object.assign(new Error('DROP_UNAVAILABLE'), { code: 'DROP_UNAVAILABLE', status: 503 }));
    if (!preparations.has(pool)) {
        const promise = (async () => { for (const sql of SCHEMA) await pool.query(sql); })().catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}
function batchOf(value) {
    const batch = String(value || '');
    if (!BATCH.test(batch)) fail('DROP_BATCH', { pattern: BATCH.source });
    return batch;
}
const present = row => ({ id: Number(row.id), batch: row.batch, sender: row.sender, filename: row.filename, mime: row.mime,
    size: Number(row.size), sha256: row.sha256,
    createdAt: row.created_at instanceof Date ? row.created_at.getTime() : Date.parse(row.created_at) || null });

async function sweep(pool) {
    await prepare(pool);
    return (await pool.query(`DELETE FROM ${TABLE} WHERE created_at <= NOW() - ${KEEP}`)).rowCount || 0;
}
async function addFile(pool, batch, sender, upload) {
    if (!SENDERS.has(sender)) fail('DROP_FORBIDDEN');
    const input = attachmentInput(upload.filename, upload.mime, upload.data);
    if (input.data.length > MAX_FILE_BYTES) fail('TASK_ATTACHMENT_SIZE', { limit: MAX_FILE_BYTES, current: input.data.length });
    await sweep(pool);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // one upload at a time, so two uploads together cannot both pass the limits below. This process already lets
        // one through at a time (see turns); the lock covers a second server during a deployment, and gives up early.
        await client.query("SET LOCAL lock_timeout = '3s'");
        await client.query("SET LOCAL statement_timeout = '20s'");
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [TABLE]);
        const used = (await client.query(`SELECT COALESCE(SUM(size), 0)::bigint AS total,
                COUNT(*) FILTER (WHERE batch = $1)::int AS n, COALESCE(SUM(size) FILTER (WHERE batch = $1), 0)::bigint AS batch_total
            FROM ${TABLE} WHERE NOT (batch = $1 AND sender = $2 AND filename = $3)`, [batch, sender, input.filename])).rows[0];
        const limits = [['batch_files', MAX_BATCH_FILES, used.n, 1], ['batch_bytes', MAX_BATCH_BYTES, used.batch_total, input.data.length],
            ['total_bytes', MAX_TOTAL_BYTES, used.total, input.data.length]];
        for (const [reason, limit, current, more] of limits) if (Number(current) + more > limit) fail('DROP_LIMIT', { reason, limit, current: Number(current) });
        const row = (await client.query(`INSERT INTO ${TABLE} (batch, sender, filename, mime, size, sha256, data) VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (batch, sender, filename) DO UPDATE SET mime = EXCLUDED.mime, size = EXCLUDED.size, sha256 = EXCLUDED.sha256,
                data = EXCLUDED.data, created_at = NOW()
            RETURNING id, batch, sender, filename, mime, size, sha256, created_at`,
        [batch, sender, input.filename, input.mime, input.data.length, crypto.createHash('sha256').update(input.data).digest('hex'), input.data])).rows[0];
        await client.query('COMMIT');
        return present(row);
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (_) { /* the original error is what matters */ }
        throw error;
    } finally { client.release(); }
}
async function listFiles(pool, batch) {
    await prepare(pool);
    return (await pool.query(`SELECT id, batch, sender, filename, mime, size, sha256, created_at FROM ${TABLE}
        WHERE batch = $1 AND created_at > NOW() - ${KEEP} ORDER BY id`, [batch])).rows.map(present);
}
async function getFile(pool, batch, id) {
    await prepare(pool);
    const row = (await pool.query(`SELECT mime, data FROM ${TABLE} WHERE batch = $1 AND id = $2 AND created_at > NOW() - ${KEEP}`, [batch, id])).rows[0];
    if (!row) fail('DROP_NOT_FOUND');
    return row;
}
async function removeFiles(pool, batch, files) {
    const ok = Array.isArray(files) && files.length > 0 && files.length <= MAX_BATCH_FILES
        && files.every(f => f && Number.isSafeInteger(f.id) && f.id > 0 && /^[0-9a-f]{64}$/.test(f.sha256));
    if (!ok) fail('DROP_FILES', { example: { files: [{ id: 1, sha256: '64 hex characters from the list' }] } });
    await prepare(pool);
    return (await pool.query(`DELETE FROM ${TABLE} t USING unnest($2::bigint[], $3::text[]) AS c(id, sha256)
        WHERE t.batch = $1 AND t.id = c.id AND t.sha256 = c.sha256`, [batch, files.map(f => f.id), files.map(f => f.sha256)])).rowCount || 0;
}

// Uploads take turns before their body is read and before they ask for a database connection: many at once would
// otherwise hold every connection of the pool the rest of the server shares, and up to 8 MB of memory each.
function turns({ waiting = MAX_WAITING, holdMs = UPLOAD_MS } = {}) {
    const queue = []; let busy = false;
    const next = () => { const job = queue.shift(); if (job) job(); else busy = false; };
    return (req, res, go, full) => {
        if (busy && queue.length >= waiting) return full();
        const start = () => {
            if (res.destroyed || res.writableEnded) return next();
            // free only when the connection is closed and the work for it is over: a sender that hangs up right after
            // its last byte leaves the database write running
            let done = false, closed = false, working = 0;
            const release = () => { if (!done && closed && !working) { done = true; clearTimeout(timer); next(); } };
            const timer = setTimeout(() => req.destroy(), holdMs); timer.unref();
            req.dropWork = async work => { working += 1; try { return await work(); } finally { working -= 1; release(); } };
            res.once('close', () => { closed = true; release(); });
            return go();
        };
        if (busy) return queue.push(start);
        busy = true; return start();
    };
}

function mount(router, { getPool, secret, isReady = () => true, version, disabled, log = console, sweepMs = process.env.NODE_ENV === 'test' ? 0 : SWEEP_MS, turn = turns() } = {}) {
    const api = express.Router();
    const json = express.json({ limit: '64kb' });
    const raw = express.raw({ type: TYPES, limit: MAX_FILE_BYTES });
    const reply = (res, status, error, detail) => res.status(status).json({ success: false, error, ...(detail ? { detail } : {}) });
    const guard = work => async (req, res, next) => {
        try { return await work(req, res, next); }
        catch (error) {
            if (error && ERRORS[error.code] && error.status === ERRORS[error.code]) return reply(res, error.status, error.code, error.detail);
            log.error('[AiHankAppsHub] drop request failed');
            return reply(res, 503, 'DROP_UNAVAILABLE');
        }
    };
    api.use(guard(async (req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        const match = /^Bearer\s+(\S+)$/i.exec(String(req.get('authorization') || '').trim());
        const actor = match && mailbox.identify(secret, match[1], { version, disabled });
        if (!actor) fail('DROP_UNAUTHORIZED');
        if (!(req.method === 'POST' ? SENDERS : READERS).has(actor)) fail('DROP_FORBIDDEN');
        req.dropActor = actor;
        if (!isReady()) fail('DROP_UNAVAILABLE');
        return next();
    }));
    api.post('/:batch', (req, res, next) => turn(req, res, next, () => { res.set('Retry-After', '5'); reply(res, 503, 'DROP_BUSY'); }), (req, res, next) => raw(req, res, error => {
        if (!error) return next();
        const big = error.type === 'entity.too.large';
        return reply(res, big ? 413 : 400, big ? 'TASK_ATTACHMENT_SIZE' : 'TASK_SHAPE', big ? { limit: MAX_FILE_BYTES } : undefined);
    }), guard(async (req, res) => res.status(201).json({ success: true, file: await req.dropWork(() => addFile(getPool(), batchOf(req.params.batch), req.dropActor, {
        filename: req.query.filename, mime: String(req.get('content-type') || '').split(';')[0].trim().toLowerCase(), data: req.body })) })));
    api.get('/:batch', guard(async (req, res) => res.json({ success: true, files: await listFiles(getPool(), batchOf(req.params.batch)) })));
    api.get('/:batch/:id', guard(async (req, res) => {
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id < 1) fail('DROP_NOT_FOUND');
        const file = await getFile(getPool(), batchOf(req.params.batch), id);
        res.set({ 'Content-Type': file.mime, 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'attachment', 'Content-Length': file.data.length });
        return res.send(file.data);
    }));
    api.delete('/:batch', (req, res, next) => json(req, res, error => (error ? reply(res, 400, 'DROP_FILES') : next())), guard(async (req, res) => res.json({ success: true, removed: await removeFiles(getPool(), batchOf(req.params.batch), req.body && req.body.files) })));
    api.use((_req, res) => reply(res, 405, 'DROP_METHOD'));
    router.use('/drops', api);
    if (sweepMs > 0) {
        const run = () => { const pool = isReady() && getPool(); if (pool) sweep(pool).catch(() => log.error('[AiHankAppsHub] drop sweep failed')); return !!pool; };
        const first = () => setTimeout(() => { if (!run()) first(); }, Math.min(FIRST_SWEEP_MS, sweepMs)).unref();   // again a minute later while the database is not ready
        first();
        setInterval(run, sweepMs).unref();
    }
}

module.exports = { SCHEMA, TABLE, SENDERS, READERS, MAX_FILE_BYTES, MAX_BATCH_FILES, MAX_BATCH_BYTES, MAX_TOTAL_BYTES, prepare, sweep, addFile, listFiles, getFile, removeFiles, turns, mount };
