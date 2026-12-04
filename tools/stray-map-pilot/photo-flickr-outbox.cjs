'use strict';

const { randomUUID } = require('node:crypto');
const { sha } = require('./photo-contract.cjs');

// Flickr uploads start private. A lost response is uncertain and is never retried automatically.
function createFlickrOutbox({ pool, ready, storage }) {
    let running = false;
    async function processOne() {
        if (running) return;
        running = true;
        try {
            await ready();
            await pool.query(`UPDATE stray_dot_photo_v1.flickr_outbox SET status='UNCERTAIN'
                WHERE status='UPLOADING' AND started_at < now() - interval '5 minutes'`);
            await pool.query(`UPDATE stray_dot_photo_v1.flickr_outbox o SET status='WITHDRAWN'
                FROM stray_dot_photo_v1.tips t WHERE o.photo_id=t.id AND o.status='PENDING' AND t.withdrawn_at IS NOT NULL`);
            const attempt = randomUUID();
            const claim = await pool.query(`WITH next AS (
                SELECT o.photo_id,t.image,t.image_hash FROM stray_dot_photo_v1.flickr_outbox o
                JOIN stray_dot_photo_v1.tips t ON t.id=o.photo_id
                WHERE o.status='PENDING' AND t.withdrawn_at IS NULL ORDER BY o.created_at,o.photo_id
                FOR UPDATE OF o SKIP LOCKED LIMIT 1
            ) UPDATE stray_dot_photo_v1.flickr_outbox o SET status='UPLOADING',attempt=$1,started_at=now()
                FROM next WHERE o.photo_id=next.photo_id RETURNING o.photo_id,next.image,next.image_hash`, [attempt]);
            const job = claim.rows[0];
            if (!job) return;
            try {
                if (!Buffer.isBuffer(job.image) || sha(job.image) !== job.image_hash) throw Error('IMAGE_INTEGRITY');
                const result = await storage.putImage({ bytes: job.image, mimeType: 'image/jpeg', context: 'external-lead' });
                if (result?.storageProvider !== 'flickr' || !/^\d+$/.test(result.storageKey || '')) throw Error('FLICKR_RESULT');
                await pool.query(`UPDATE stray_dot_photo_v1.flickr_outbox SET status='STORED',storage_key=$3,completed_at=now()
                    WHERE photo_id=$1 AND attempt=$2 AND status IN ('UPLOADING','UNCERTAIN')`, [job.photo_id, attempt, result.storageKey]);
            } catch (_) {
                await pool.query(`UPDATE stray_dot_photo_v1.flickr_outbox SET status='UNCERTAIN'
                    WHERE photo_id=$1 AND attempt=$2 AND status='UPLOADING'`, [job.photo_id, attempt]);
            }
        } finally { running = false; }
    }
    return { processOne };
}

module.exports = { createFlickrOutbox };
