'use strict';

const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { VIDEO_MIME, KEEP_IN_DB_DAYS, ATTACHMENT_TABLE } = require('./hub-attachment-archive');

// Finished clips handed in on routine cards (2026-12-24): up to 80 a day, about 3 MB each. They stay in the
// database for 3 days and are then cleared (hub-attachment-archive.js expireOldVideos); they never go to Flickr.
// 80 x 3 days = 240 clips / 720 MB, so the per-card limits below leave room for a busy day.
const VIDEO_MAX_BYTES = 6 * 1024 * 1024;
const VIDEO_MAX_COUNT = 300;
const VIDEO_MAX_TOTAL_BYTES = 900 * 1024 * 1024;
const VIDEO_CHUNK_BYTES = 512 * 1024;
// Everybody hands in to the same card, and each upload waits for that card's row lock while holding one of
// the server's few database connections and the whole clip in memory. So only 3 are read at a time; the rest
// wait with their body still unread.
const VIDEO_UPLOADS_AT_ONCE = 3;
const VIDEO_UPLOAD_WAIT_MS = 60 * 1000;

const VIDEO_SCHEMA = imageRule => [
    `ALTER TABLE ${ATTACHMENT_TABLE} ADD COLUMN IF NOT EXISTS sha256 TEXT`,
    // The table was created for pictures only; its two checks become one that also knows clips.
    `DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${ATTACHMENT_TABLE}_media_check'
            AND conrelid = '${ATTACHMENT_TABLE}'::regclass) THEN
            ALTER TABLE ${ATTACHMENT_TABLE}
                DROP CONSTRAINT IF EXISTS ${ATTACHMENT_TABLE}_mime_check,
                DROP CONSTRAINT IF EXISTS ${ATTACHMENT_TABLE}_size_check,
                ADD CONSTRAINT ${ATTACHMENT_TABLE}_media_check CHECK (size > 0 AND
                    ((${imageRule}) OR (mime = '${VIDEO_MIME}' AND size <= ${VIDEO_MAX_BYTES})));
        END IF;
    END $$`,
    // One file of a clip per card, counted only while the file is here: a cleared one may be sent again (#990).
    // The new index is made before the old one (which counted cleared clips too) goes away.
    `CREATE UNIQUE INDEX IF NOT EXISTS ${ATTACHMENT_TABLE}_video_here ON ${ATTACHMENT_TABLE} (task_id, sha256)
        WHERE mime = '${VIDEO_MIME}' AND data IS NOT NULL`,
    `DROP INDEX IF EXISTS ${ATTACHMENT_TABLE}_video_once`,
];

const mb = bytes => (bytes / 1024 / 1024).toFixed(1) + ' MB';
const HINTS = {
    routine: id => `看板 #${id} 不是例行卡，影片只能傳到例行卡。先確認卡號有沒有打錯；真的要傳到這張，請值班把卡標成例行再傳。`,
    name: '影片檔名要以 .mp4 結尾，例如 ?filename=clip.mp4。',
    not_mp4: '這個檔案不是 mp4（改副檔名沒有用）。重新輸出再傳：ffmpeg -i 原檔 -c:v libx264 -pix_fmt yuv420p -c:a aac -movflags +faststart clip.mp4',
    incomplete_mp4: 'mp4 不完整，傳到一半斷掉或內容被改過。用 curl 要寫 --data-binary @clip.mp4（寫 -d 會弄壞檔案）；先確認這個檔自己播得出來再傳。',
    too_large: size => `影片單檔最多 ${VIDEO_MAX_BYTES / 1024 / 1024} MB${size ? `，這支是 ${mb(size)}` : ''}。壓小再傳：ffmpeg -i clip.mp4 -c:v libx264 -crf 28 -pix_fmt yuv420p -c:a aac -b:a 96k -movflags +faststart small.mp4`,
    duplicate: id => `這支影片已經交過了，是附件 #${id}，不用再傳。要交新的，請傳內容不同的檔案。`,
    count: `這張卡上還在的影片已經有 ${VIDEO_MAX_COUNT} 支，滿了。滿 ${KEEP_IN_DB_DAYS} 天的會自動清掉，晚點再傳；急件請告訴值班。`,
    total: `這張卡上還在的影片總量到 ${VIDEO_MAX_TOTAL_BYTES / 1024 / 1024} MB 上限了。滿 ${KEEP_IN_DB_DAYS} 天的會自動清掉，晚點再傳；急件請告訴值班。`,
    busy: '現在同時上傳影片的人太多，等 1 分鐘再傳同一支就好，檔案不用改。',
    expired: `這支影片已經滿 ${KEEP_IN_DB_DAYS} 天，內容清掉了，看不到了，只留下交件紀錄。`,
    unsupported: '圖片收 png、jpg、webp；例行卡另外收 .mp4 影片。Content-Type 要跟檔案一致，例如影片寫 Content-Type: video/mp4。',
};

// ftyp also starts QuickTime, HEIC/AVIF pictures and audio-only files.
const OTHER_BRANDS = ['qt  ', 'heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'avif', 'avis', 'M4A ', 'M4B ', 'M4P ', 'crx '];
// null when the bytes are a whole MP4: ftyp first, every top-level box inside the file, and the index (moov) there.
function mp4Problem(data) {
    if (data.subarray(0, 12).lastIndexOf('ftyp') > -1 && data.indexOf('ftyp') !== 4) return 'incomplete_mp4'; // curl -d drops bytes
    if (data.length < 16 || data.toString('latin1', 4, 8) !== 'ftyp' || OTHER_BRANDS.includes(data.toString('latin1', 8, 12))) return 'not_mp4';
    let moov = false;
    for (let at = 0; at + 8 <= data.length;) {
        let size = data.readUInt32BE(at);
        if (size === 0) size = data.length - at; // runs to the end of the file
        else if (size === 1) size = at + 16 <= data.length ? Number(data.readBigUInt64BE(at + 8)) : 0;
        if (size < 8 || at + size > data.length) return 'incomplete_mp4';
        if (data.toString('latin1', at + 4, at + 8) === 'moov') moov = true;
        at += size;
    }
    return moov ? null : 'incomplete_mp4';
}

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

// Resolves true once this response may use a slot (given back when the response is over), false when it
// waited too long or the sender left.
function uploadGate(max = VIDEO_UPLOADS_AT_ONCE, waitMs = VIDEO_UPLOAD_WAIT_MS) {
    let active = 0;
    const waiting = [];
    const leave = () => { active--; const next = waiting.shift(); if (next) next(); };
    return res => new Promise(resolve => {
        if (res.destroyed) return resolve(false);
        const enter = () => { active++; res.once('close', leave); resolve(true); };
        if (active < max) return enter();
        const giveUp = () => { clearTimeout(timer); const i = waiting.indexOf(admit); if (i >= 0) waiting.splice(i, 1); resolve(false); };
        const admit = () => { clearTimeout(timer); res.off('close', giveUp); enter(); };
        const timer = setTimeout(giveUp, waitMs);
        res.once('close', giveUp);
        waiting.push(admit);
    });
}

async function findVideo(pool, taskId, id) {
    return (await pool.query(`SELECT id, task_id, filename, mime, size, uploaded_by, created_at, data IS NOT NULL AS stored
        FROM ${ATTACHMENT_TABLE} WHERE task_id = $1 AND id = $2 AND mime = '${VIDEO_MIME}'`, [taskId, id])).rows[0] || null;
}

// Phones ask for a clip in ranges. Each piece is its own short query, so a slow viewer holds neither a
// database connection nor the whole clip in memory. Resolves false when the clip was cleared.
// table: where the clip lives (cards' attachments, or alerts' own clips)
async function sendVideo(pool, req, res, row, table = ATTACHMENT_TABLE) {
    const size = Number(row.size);
    const piece = async (at, end) => {
        const got = (await pool.query(`SELECT substring(data FROM $2::int FOR $3::int) AS part FROM ${table} WHERE id = $1`,
            [row.id, at + 1, Math.min(VIDEO_CHUNK_BYTES, end - at + 1)])).rows[0];
        if (!got || !got.part || !got.part.length) return null;
        return Buffer.isBuffer(got.part) ? got.part : Buffer.from(got.part);
    };
    if (!row.stored) return false;
    const wanted = req.range(size); // undefined: none, -1: outside the clip, -2: malformed (ignored, as is a list of ranges)
    const one = Array.isArray(wanted) && wanted.type === 'bytes' && wanted.length === 1 ? wanted[0] : null;
    const { start, end } = one || { start: 0, end: size - 1 };
    const headersOnly = wanted === -1 || req.method === 'HEAD';
    const first = headersOnly ? null : await piece(start, end);
    if (!first && !headersOnly) return false;
    res.set({
        'Content-Type': VIDEO_MIME,
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(row.filename),
        'Cache-Control': 'private, no-store',
        'Accept-Ranges': 'bytes',
    });
    if (wanted === -1) { res.status(416).set('Content-Range', 'bytes */' + size).end(); return true; }
    if (one) res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`);
    res.set('Content-Length', String(end - start + 1));
    if (req.method === 'HEAD') { res.end(); return true; }
    // The viewer leaving, or the clip being cleared halfway, just ends the connection.
    await pipeline(async function* () {
        for (let at = start, part = first; ;) {
            yield part;
            at += part.length;
            if (at > end) return;
            part = await piece(at, end);
            if (!part) throw new Error('clip cleared while sending');
        }
    }, res).catch(() => {});
    return true;
}

module.exports = { VIDEO_MIME, VIDEO_MAX_BYTES, VIDEO_MAX_COUNT, VIDEO_MAX_TOTAL_BYTES, VIDEO_CHUNK_BYTES, VIDEO_UPLOADS_AT_ONCE,
    VIDEO_SCHEMA, HINTS, mp4Problem, sha256, uploadGate, findVideo, sendVideo };
