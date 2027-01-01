'use strict';

const crypto = require('crypto');

// Owner decision 2026-12-23: hub screenshots stay in the database for 3 days, then live on Flickr
// for 90 days, then they are removed. Since 2027-01-01 a busy card does not wait 3 days: only its newest
// 80 pictures and newest 20 MB stay here, the ones behind them move once they are an hour old. A card could
// fill its 150 places within 3 days, with nothing old enough to move, and then refused every new picture. This module does the first step (database -> Flickr) and
// reads archived pictures back; the removal runs outside this server, because the Flickr grant
// held here can upload but cannot delete, and it stays that way: the same Flickr account holds
// personal photos.
//
// A picture's bytes leave the database only after the original on Flickr was downloaded again and
// is byte for byte what was sent. Some "pictures" carry files coded into 8x8 blocks, so what is
// sent must match the database copy block by block, or it is sent as lossless PNG. Every step is recorded on the row, so a restart in the middle continues later:
//   data set, archive_id empty     -> not uploaded yet
//   data set, archive_id set       -> uploaded, not yet verified
//   data NULL, archive_id set      -> on Flickr only
//   data NULL, removed_at set      -> past its 90 days, removed
// A picture can be exchanged on its card at any moment (aihankapps-hub-tasks.js replaceAttachment). That empties
// archive_id and keeps the old one in replaced_archive_ids, copies nobody links to any more. So every write below
// also checks that the row still holds what this round read; an exchanged picture is moved by the next round.
// Clips (video/mp4, 2026-12-24) are not pictures: the mover never touches them, and after the same 3 days
// expireOldVideos clears their bytes for good, keeping the row as the record of who handed in what.
const ATTACHMENT_TABLE = 'aihankapps_hub_task_attachments';
const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_IN_DB_DAYS = 3;
const KEEP_PER_CARD = 80; // newest pictures of one card that stay
const KEEP_BYTES_PER_CARD = 20 * 1024 * 1024; // and their total size
const FRESH_MS = 60 * 60 * 1000; // a picture sent within the hour never moves for being too many
const VIDEO_MIME = 'video/mp4';
const TAG = 'aihankapps-hub-attachment';
const LOCK_KEY = 888120231; // pg advisory lock: one mover at a time, also across overlapping deploys
const MAX_BLOCK_DIFF = 5; // of 255, average of any 8x8 block; screenshots at JPEG quality 90 stay below 4
const FETCH_TIMEOUT_MS = 20000;
const FETCH_MAX_BYTES = 12 * 1024 * 1024;

const ARCHIVE_SCHEMA = [
    `ALTER TABLE ${ATTACHMENT_TABLE} ADD COLUMN IF NOT EXISTS archive_id TEXT`,
    `ALTER TABLE ${ATTACHMENT_TABLE} ADD COLUMN IF NOT EXISTS archive_sha256 TEXT`,
    `ALTER TABLE ${ATTACHMENT_TABLE} ADD COLUMN IF NOT EXISTS archive_mime TEXT`,
    `ALTER TABLE ${ATTACHMENT_TABLE} ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`,
    `ALTER TABLE ${ATTACHMENT_TABLE} ADD COLUMN IF NOT EXISTS removed_at TIMESTAMPTZ`,
    `ALTER TABLE ${ATTACHMENT_TABLE} ADD COLUMN IF NOT EXISTS replaced_archive_ids TEXT[] NOT NULL DEFAULT '{}'`,
    `DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = '${ATTACHMENT_TABLE}'
            AND column_name = 'data' AND is_nullable = 'NO') THEN
            ALTER TABLE ${ATTACHMENT_TABLE} ALTER COLUMN data DROP NOT NULL;
        END IF;
    END $$`,
];

const archiveTitle = id => 'hub-att-' + Number(id);

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
// Same value as md5(data) in the database: "is this still the picture I read?"
const md5 = data => crypto.createHash('md5').update(data).digest('hex');

// Flickr accepts JPEG, PNG and GIF but not WebP ("Filetype was not recognised").
async function toFlickrImage(mime, data, sharp) {
    if (mime === 'image/jpeg') return { ext: 'jpg', data };
    if (mime === 'image/png') return { ext: 'png', data };
    const jpeg = await sharp(data).flatten({ background: '#ffffff' })
        .jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toBuffer();
    if ((await compareBlocks(data, jpeg, sharp)).same) return { ext: 'jpg', data: jpeg };
    return { ext: 'png', data: await sharp(data).png({ compressionLevel: 9 }).toBuffer() };
}

// Largest difference between the averages of matching 8x8 blocks, in any colour channel.
async function compareBlocks(a, b, sharp) {
    const raw = x => sharp(x).flatten({ background: '#ffffff' }).toColourspace('srgb').removeAlpha()
        .raw().toBuffer({ resolveWithObject: true });
    const [ra, rb] = [await raw(a), await raw(b)];
    const { width, height, channels } = ra.info;
    if (rb.info.width !== width || rb.info.height !== height || rb.info.channels !== channels) return { same: false, max: null };
    let max = 0;
    for (let y = 0; y < height; y += 8) {
        const rows = Math.min(8, height - y);
        for (let x = 0; x < width; x += 8) {
            const cols = Math.min(8, width - x);
            for (let c = 0; c < channels; c++) {
                let sum = 0;
                for (let j = 0; j < rows; j++) {
                    let k = ((y + j) * width + x) * channels + c;
                    for (let i = 0; i < cols; i++, k += channels) sum += ra.data[k] - rb.data[k];
                }
                const diff = Math.abs(sum) / (rows * cols);
                if (diff > max) max = diff;
            }
        }
    }
    return { same: max <= MAX_BLOCK_DIFF, max };
}

async function download(url, fetchImpl = fetch) {
    if (!/^https:\/\/live\.staticflickr\.com\//.test(String(url))) throw new Error('archive url not allowed');
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'error' });
    if (!res.ok) { const err = new Error('archive HTTP ' + res.status); err.status = res.status; throw err; }
    const data = Buffer.from(await res.arrayBuffer());
    if (!data.length || data.length > FETCH_MAX_BYTES) throw new Error('archive size');
    return data;
}

// What this round moves, decided once at its start: pictures past `days`, and pictures behind the newest
// KEEP_PER_CARD or KEEP_BYTES_PER_CARD of their own card. The fullest card goes first, oldest picture first.
const DUE_SQL = `SELECT id FROM (
        SELECT id, created_at, ROW_NUMBER() OVER newest AS place, SUM(size) OVER newest AS bytes_so_far,
            COUNT(*) OVER (PARTITION BY task_id) AS card_count, SUM(size) OVER (PARTITION BY task_id) AS card_bytes
        FROM ${ATTACHMENT_TABLE} WHERE data IS NOT NULL AND mime <> '${VIDEO_MIME}'
        WINDOW newest AS (PARTITION BY task_id ORDER BY id DESC)
    ) p
    WHERE created_at < $1 OR (created_at < $2 AND (place > $3 OR bytes_so_far > $4))
    ORDER BY GREATEST(card_count / $3::numeric, card_bytes / $4::numeric) DESC, id LIMIT $5`;

// Move up to `limit` pictures that are due. Stops after `maxFailures` failures in a row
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
        const due = (await client.query(DUE_SQL,
            [new Date(now - days * DAY_MS), new Date(now - FRESH_MS), KEEP_PER_CARD, KEEP_BYTES_PER_CARD, limit])).rows;
        let streak = 0;
        for (const [n, { id }] of due.entries()) {
            if (n > 0 && delayMs > 0) await sleep(delayMs);
            const row = (await client.query(
                `SELECT id, mime, size, data, archive_id, archive_sha256 FROM ${ATTACHMENT_TABLE}
                 WHERE id = $1 AND data IS NOT NULL AND mime <> '${VIDEO_MIME}'`, [id])).rows[0];
            if (!row) continue; // gone since the round started
            try {
                const original = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
                let { archive_id: photoId, archive_sha256: sent } = row;
                if (!photoId) {
                    const image = await toFlickrImage(row.mime, original, sharp);
                    const up = await flickr.uploadPrivate(image.data, image.ext, { title: archiveTitle(row.id), tags: TAG });
                    photoId = up.photoId;
                    sent = sha256(image.data);
                    // Recorded before verifying: a restart here must not upload a second copy.
                    const linked = await client.query(`UPDATE ${ATTACHMENT_TABLE} SET archive_id = $1, archive_sha256 = $2, archive_mime = $3
                        WHERE id = $4 AND md5(data) = $5`, [photoId, sent, up.mime, row.id, md5(original)]);
                    if (!linked.rowCount) {
                        await client.query(`UPDATE ${ATTACHMENT_TABLE} SET replaced_archive_ids = array_append(replaced_archive_ids, $1::text) WHERE id = $2`,
                            [photoId, row.id]);
                        throw new Error('picture changed meanwhile');
                    }
                }
                const back = await download(await flickr.originalUrl(photoId), fetchImpl);
                if (sha256(back) !== sent) {
                    // Forget the bad copy so the next run uploads again; the original stays.
                    await client.query(`UPDATE ${ATTACHMENT_TABLE} SET archive_id = NULL, archive_sha256 = NULL, archive_mime = NULL WHERE id = $1 AND archive_id = $2`, [row.id, photoId]);
                    throw new Error('copy differs');
                }
                const cleared = await client.query(`UPDATE ${ATTACHMENT_TABLE} SET data = NULL, archived_at = $1 WHERE id = $2 AND archive_id = $3`,
                    [new Date(now), row.id, photoId]);
                if (!cleared.rowCount) throw new Error('picture changed meanwhile');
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

// One statement, nothing is read back. A round every 10 minutes finds a handful of clips; 80 at once took 5 seconds.
async function expireOldVideos(pool, { now = Date.now(), days = KEEP_IN_DB_DAYS } = {}) {
    try {
        const { rows } = await pool.query(`UPDATE ${ATTACHMENT_TABLE} SET data = NULL, removed_at = $1
            WHERE mime = '${VIDEO_MIME}' AND data IS NOT NULL AND created_at < $2 RETURNING size`, [new Date(now), new Date(now - days * DAY_MS)]);
        return { cleared: rows.length, bytes: rows.reduce((sum, row) => sum + Number(row.size), 0) };
    } catch (err) {
        // Nobody has opened the task board on this database yet: no table or column, so no clips either.
        if (['42P01', '42703'].includes(err && err.code)) return { cleared: 0, bytes: 0 };
        throw err;
    }
}

// Bytes of a picture that is no longer in the database, checked against what was sent.
async function readArchived(row, { flickr = require('./flickr'), fetchImpl = fetch } = {}) {
    const data = await download(await flickr.originalUrl(row.archive_id), fetchImpl);
    if (sha256(data) !== row.archive_sha256) throw new Error('archive content');
    return data;
}

// Short rounds every few minutes instead of one long one: deploys restart this server many
// times a day, and each round continues where the last one stopped. Every round first clears clips
// past their 3 days; that part goes on when moving pictures to Flickr is switched off.
function startArchiver(pool, flickr, {
    env = process.env, firstMs = 4 * 60 * 1000, everyMs = 10 * 60 * 1000, limit = 100,
    setTimeoutImpl = setTimeout, setIntervalImpl = setInterval, run = archiveOldAttachments, log = console, ready = () => true,
    expire = expireOldVideos,
} = {}) {
    const moving = String(env.HUB_ATTACHMENT_ARCHIVE || '').toLowerCase() !== 'off';
    if (!moving) log.log('[HubArchive] off');
    let busy = false;
    const tick = async () => {
        if (busy || !ready()) return;
        busy = true;
        try {
            const old = await expire(pool);
            if (old.cleared) log.log('[HubArchive] clips past 3 days cleared', old);
        } catch (err) {
            log.error('[HubArchive] clearing clips failed:', err.message);
        }
        if (!moving) { busy = false; return; }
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

module.exports = { archiveOldAttachments, expireOldVideos, readArchived, startArchiver, compareBlocks, toFlickrImage, sha256, md5, archiveTitle,
    ARCHIVE_SCHEMA, ATTACHMENT_TABLE, KEEP_IN_DB_DAYS, KEEP_PER_CARD, KEEP_BYTES_PER_CARD, FRESH_MS, DUE_SQL, VIDEO_MIME, TAG };
