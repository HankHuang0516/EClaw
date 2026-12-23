'use strict';

// Owner decision 2026-12-23: hub screenshots stay in the database for 3 days, then live on Flickr
// for 90 days, then they are removed. This module does the first step (database -> Flickr) and
// reads archived pictures back; the removal runs outside this server, because the Flickr grant
// held here can upload but cannot delete, and it stays that way: the same Flickr account holds
// personal photos.
//
// A picture's bytes leave the database only after the copy on Flickr was downloaded again and
// compared. Every step is recorded on the row, so a restart in the middle continues later:
//   data set, archive_id empty     -> not uploaded yet
//   data set, archive_id set       -> uploaded, not yet verified
//   data NULL, archive_id set      -> on Flickr only
//   data NULL, removed_at set      -> past its 90 days, removed
const ATTACHMENT_TABLE = 'aihankapps_hub_task_attachments';
const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_IN_DB_DAYS = 3;
const TAG = 'aihankapps-hub-attachment';
const LOCK_KEY = 888120231; // pg advisory lock: one mover at a time, also across overlapping deploys
const MAX_MEAN_DIFF = 6; // of 255; JPEG quality 90 stays far below, a wrong picture far above
const FETCH_TIMEOUT_MS = 20000;
const FETCH_MAX_BYTES = 12 * 1024 * 1024;

const ARCHIVE_SCHEMA = [
    `ALTER TABLE ${ATTACHMENT_TABLE} ADD COLUMN IF NOT EXISTS archive_id TEXT`,
    `ALTER TABLE ${ATTACHMENT_TABLE} ADD COLUMN IF NOT EXISTS archive_url TEXT`,
    `ALTER TABLE ${ATTACHMENT_TABLE} ADD COLUMN IF NOT EXISTS archive_mime TEXT`,
    `ALTER TABLE ${ATTACHMENT_TABLE} ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`,
    `ALTER TABLE ${ATTACHMENT_TABLE} ADD COLUMN IF NOT EXISTS removed_at TIMESTAMPTZ`,
    `DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = '${ATTACHMENT_TABLE}'
            AND column_name = 'data' AND is_nullable = 'NO') THEN
            ALTER TABLE ${ATTACHMENT_TABLE} ALTER COLUMN data DROP NOT NULL;
        END IF;
    END $$`,
];

const archiveTitle = id => 'hub-att-' + Number(id);

// Flickr accepts JPEG, PNG and GIF but not WebP ("Filetype was not recognised").
async function toFlickrImage(mime, data, sharp) {
    if (mime === 'image/jpeg') return { ext: 'jpg', data };
    if (mime === 'image/png') return { ext: 'png', data };
    const jpeg = await sharp(data).flatten({ background: '#ffffff' })
        .jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toBuffer();
    return { ext: 'jpg', data: jpeg };
}

// Same picture? Same dimensions, and close to the same pixels.
async function samePicture(a, b, sharp) {
    const [ma, mb] = [await sharp(a).metadata(), await sharp(b).metadata()];
    if (ma.width !== mb.width || ma.height !== mb.height) return { same: false, why: 'dimensions' };
    const raw = x => sharp(x).flatten({ background: '#ffffff' }).toColourspace('srgb').removeAlpha()
        .resize({ width: Math.min(400, ma.width) }).raw().toBuffer();
    const [ra, rb] = [await raw(a), await raw(b)];
    if (ra.length !== rb.length || !ra.length) return { same: false, why: 'channels' };
    let sum = 0;
    for (let i = 0; i < ra.length; i++) sum += Math.abs(ra[i] - rb[i]);
    const diff = sum / ra.length;
    return { same: diff <= MAX_MEAN_DIFF, why: diff <= MAX_MEAN_DIFF ? null : 'pixels', diff };
}

async function download(url, fetchImpl = fetch) {
    if (!/^https:\/\/live\.staticflickr\.com\//.test(String(url))) throw new Error('archive url not allowed');
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'error' });
    if (!res.ok) { const err = new Error('archive HTTP ' + res.status); err.status = res.status; throw err; }
    const data = Buffer.from(await res.arrayBuffer());
    if (!data.length || data.length > FETCH_MAX_BYTES) throw new Error('archive size');
    return data;
}

// Move up to `limit` pictures older than `days`. Stops after `maxFailures` failures in a row
// (Flickr down, grant revoked), leaving the bytes where they are.
async function archiveOldAttachments(pool, {
    flickr, sharp = require('sharp'), fetchImpl = fetch, now = Date.now(), days = KEEP_IN_DB_DAYS,
    limit = 100, delayMs = 2500, maxFailures = 5,
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
    const result = { moved: 0, failed: 0, bytes: 0, stopped: null, errors: [] };
    if (!flickr || !flickr.isAvailable()) return { ...result, stopped: 'flickr_unavailable' };
    const client = await pool.connect();
    let locked = false;
    try {
        locked = (await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY])).rows[0].ok === true;
        if (!locked) return { ...result, stopped: 'already_running' };
        for (const sql of ARCHIVE_SCHEMA) await client.query(sql);
        const cutoff = new Date(now - days * DAY_MS);
        let afterId = 0, streak = 0;
        for (let n = 0; n < limit; n++) {
            const row = (await client.query(
                `SELECT id, mime, size, data, archive_id, archive_url, archive_mime FROM ${ATTACHMENT_TABLE}
                 WHERE data IS NOT NULL AND created_at < $1 AND id > $2 ORDER BY id LIMIT 1`, [cutoff, afterId])).rows[0];
            if (!row) break;
            afterId = Number(row.id);
            if (n > 0 && delayMs > 0) await sleep(delayMs);
            try {
                const original = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
                let url = row.archive_url;
                if (!row.archive_id) {
                    const image = await toFlickrImage(row.mime, original, sharp);
                    const up = await flickr.uploadPrivate(image.data, image.ext, { title: archiveTitle(row.id), tags: TAG });
                    // Recorded before verifying: a restart here must not upload a second copy.
                    await client.query(`UPDATE ${ATTACHMENT_TABLE} SET archive_id = $1, archive_url = $2, archive_mime = $3 WHERE id = $4`,
                        [up.photoId, up.url, up.mime, row.id]);
                    url = up.url;
                }
                const check = await samePicture(original, await download(url, fetchImpl), sharp);
                if (!check.same) {
                    // Forget the bad copy so the next run uploads again; the original stays.
                    await client.query(`UPDATE ${ATTACHMENT_TABLE} SET archive_id = NULL, archive_url = NULL, archive_mime = NULL WHERE id = $1`, [row.id]);
                    throw new Error('copy differs: ' + check.why);
                }
                await client.query(`UPDATE ${ATTACHMENT_TABLE} SET data = NULL, archived_at = $1 WHERE id = $2 AND archive_id IS NOT NULL`,
                    [new Date(now), row.id]);
                result.moved++;
                result.bytes += Number(row.size);
                streak = 0;
            } catch (err) {
                result.failed++;
                streak++;
                if (result.errors.length < 5) result.errors.push(Number(row.id) + ': ' + String(err && err.message).slice(0, 120));
                if (streak >= maxFailures) { result.stopped = 'too_many_failures'; break; }
            }
        }
        return result;
    } finally {
        if (locked) { try { await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]); } catch { /* released with the session */ } }
        client.release();
    }
}

// Bytes of a picture that is no longer in the database.
async function readArchived(row, fetchImpl = fetch) {
    return download(row.archive_url, fetchImpl);
}

// Short rounds every few minutes instead of one long one: deploys restart this server many
// times a day, and each round continues where the last one stopped.
function startArchiver(pool, flickr, {
    env = process.env, firstMs = 4 * 60 * 1000, everyMs = 10 * 60 * 1000, limit = 100,
    setTimeoutImpl = setTimeout, setIntervalImpl = setInterval, run = archiveOldAttachments, log = console,
} = {}) {
    if (String(env.HUB_ATTACHMENT_ARCHIVE || '').toLowerCase() === 'off') { log.log('[HubArchive] off'); return null; }
    let busy = false;
    const tick = async () => {
        if (busy) return;
        busy = true;
        try {
            const r = await run(pool, { flickr, limit });
            if (r.moved || r.failed || (r.stopped && r.stopped !== 'already_running')) {
                log.log('[HubArchive] moved to Flickr', { moved: r.moved, bytes: r.bytes, failed: r.failed, stopped: r.stopped, errors: r.errors });
            }
        } catch (err) {
            log.error('[HubArchive] failed:', err.message);
        } finally { busy = false; }
    };
    const timers = [setTimeoutImpl(tick, firstMs), setIntervalImpl(tick, everyMs)];
    for (const t of timers) if (t && typeof t.unref === 'function') t.unref();
    return { tick, timers };
}

module.exports = { archiveOldAttachments, readArchived, startArchiver, samePicture, toFlickrImage, archiveTitle,
    ARCHIVE_SCHEMA, ATTACHMENT_TABLE, KEEP_IN_DB_DAYS, TAG };
