'use strict';

const { sha } = require('./photo-contract.cjs');
const { validLocation } = require('./photo-flickr.cjs');

// One bounded step per tick keeps Flickr calls well inside the shared API key's
// hourly allowance while the old database copies move out.
const BACKOFF = "interval '10 minutes'";
// A public copy's addresses are read again this often, so ones Flickr changed for any reason are replaced.
const RELOCATE_EVERY = "interval '1 day'";
const RELEASE_AFTER_MS = 24 * 60 * 60 * 1000;
const RELEASE_BATCH = 50;
// Moving a copy can take several Flickr calls, so moves are spaced out; after a failure every step waits a minute.
const MOVE_PACE_MS = 15000, COOLDOWN_MS = 60000;

// VACUUM FULL locks the table while it rewrites it, so it waits for 02:00-05:00 in Taiwan, when readers are fewest.
const quietHour = at => { const hour = new Date(at).getUTCHours(); return hour >= 18 && hour < 21; };

// flickr_public: true when Flickr shows the copy, false when it is known to be private, NULL while a call that
// may have changed it has not been confirmed. Publishing settles NULL for visible records, hiding for the rest.
function createFlickrSync({ pool, ready, flickr, now = () => new Date().toISOString(), log = () => {}, releaseAfterMs = RELEASE_AFTER_MS,
    vacuumWindow = quietHour, movePaceMs = MOVE_PACE_MS, cooldownMs = COOLDOWN_MS }) {
    let running = false, vacuumBlockedUntil = 0, pausedUntil = 0, nextMoveAt = 0;
    const clock = () => Date.parse(now());
    const state = { state: 'STARTING', lastStep: null, lastError: null, at: null };
    const note = (step, error) => {
        state.state = error ? 'ERROR' : 'OK';
        state.lastStep = step;
        state.at = now();
        if (error) {
            const code = error.code || error.message;
            state.lastError = typeof code === 'string' && /^[A-Z0-9_]{1,60}$/.test(code) ? code : 'FLICKR_UNAVAILABLE';
            log('warn', { step, code: state.lastError }, 'flickr photo sync step failed');
            // A damaged database copy is not Flickr's trouble, so it does not hold up the other steps.
            if (state.lastError !== 'IMAGE_INTEGRITY') pausedUntil = clock() + cooldownMs;
        }
    };
    const backoff = (id, at) => pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_checked_at=$2 WHERE id=$1`, [id, at]);
    const dueOf = column => `(${column} IS NULL OR ${column} < $1::timestamptz - ${BACKOFF})`;
    const due = dueOf('flickr_checked_at');

    async function referenced(flickrId) {
        return (await pool.query('SELECT 1 FROM stray_dot_photo_v1.tips WHERE flickr_photo_id=$1 LIMIT 1', [flickrId])).rowCount > 0;
    }
    // Discards an uploaded copy only while no record points at it. Resolves false when a record uses it.
    async function discardIfUnreferenced(flickrId) {
        if (!flickrId || await referenced(flickrId)) return false;
        await flickr.discard(flickrId);
        return true;
    }

    // Addresses Flickr reported for this very photo, or an error; a mix-up is never stored.
    async function located(row, read) {
        const location = await read();
        if (!validLocation(location) || location.id !== row.flickr_photo_id) throw Error('FLICKR_RENDITIONS_UNAVAILABLE');
        return location;
    }
    const storeLocation = (row, location, at, { set = '', where = '' } = {}) => pool.query(`UPDATE stray_dot_photo_v1.tips
        SET flickr_url=$3, flickr_thumbnail_url=$4, flickr_page_url=$5, flickr_located_at=$6, flickr_checked_at=NULL${set}
        WHERE id=$1 AND flickr_photo_id=$2${where}`, [row.id, row.flickr_photo_id, location.url, location.thumbnailUrl, location.pageUrl, at]);
    // Flickr no longer has the copy: the record moves again from its database copy if it still has one, and
    // otherwise has no photo to show.
    const forget = row => pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_photo_id=NULL, flickr_url=NULL,
        flickr_thumbnail_url=NULL, flickr_page_url=NULL, flickr_public=false, flickr_checked_at=NULL, flickr_located_at=NULL
        WHERE id=$1 AND flickr_photo_id=$2`, [row.id, row.flickr_photo_id]);

    // A record's Flickr copy is public exactly while the record is visible, at the addresses Flickr gave it then.
    async function publishOne(at) {
        const row = (await pool.query(`SELECT id, flickr_photo_id, flickr_page_url FROM stray_dot_photo_v1.tips
            WHERE flickr_photo_id IS NOT NULL AND flickr_public IS NOT TRUE AND withdrawn_at IS NULL AND visible_until>$1 AND ${due}
            ORDER BY submitted_at DESC, id DESC LIMIT 1`, [at])).rows[0];
        if (!row) return false;
        try {
            await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_public=NULL
                WHERE id=$1 AND flickr_photo_id=$2 AND flickr_public IS NOT TRUE`, [row.id, row.flickr_photo_id]);
            const location = await located(row, () => flickr.publish(row.flickr_photo_id, row.flickr_page_url));
            await storeLocation(row, location, at, { set: ', flickr_public=true' });
            note('publish');
        } catch (error) { await backoff(row.id, at); note('publish', error); }
        return true;
    }
    // A copy published before its addresses were read again after publishing (the previous version) still points at
    // addresses Flickr retired when it was last made private. Every public copy is read again daily as well.
    async function relocateOne(at) {
        const row = (await pool.query(`SELECT id, flickr_photo_id, flickr_page_url FROM stray_dot_photo_v1.tips
            WHERE flickr_photo_id IS NOT NULL AND flickr_public AND withdrawn_at IS NULL AND visible_until>$1 AND ${due}
                AND (flickr_located_at IS NULL OR flickr_located_at < $1::timestamptz - ${RELOCATE_EVERY})
            ORDER BY flickr_located_at NULLS FIRST, submitted_at DESC, id DESC LIMIT 1`, [at])).rows[0];
        if (!row) return false;
        try {
            const location = await located(row, () => flickr.locate(row.flickr_photo_id, row.flickr_page_url));
            await storeLocation(row, location, at, { where: ' AND flickr_public' });
            note('relocate');
        } catch (error) {
            if (error.code === 'FLICKR_1') await forget(row);
            else await backoff(row.id, at);
            note('relocate', error);
        }
        return true;
    }
    // A withdrawn record never returns, so its copy is deleted, including a private backup the previous version
    // made; the storage makes it private instead when the Flickr token may not delete.
    async function retireOne(at) {
        const row = (await pool.query(`SELECT t.id, COALESCE(t.flickr_photo_id, o.storage_key) AS flickr_id
            FROM stray_dot_photo_v1.tips t LEFT JOIN stray_dot_photo_v1.flickr_outbox o ON o.photo_id=t.id AND o.status='STORED'
            WHERE t.withdrawn_at IS NOT NULL AND t.flickr_removed_at IS NULL
                AND COALESCE(t.flickr_photo_id, o.storage_key) IS NOT NULL AND ${dueOf('t.flickr_checked_at')}
            ORDER BY t.withdrawn_at DESC, t.id DESC LIMIT 1`, [at])).rows[0];
        if (!row) return false;
        try {
            await flickr.discard(row.flickr_id);
            await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_public=false, flickr_removed_at=$2, flickr_checked_at=NULL
                WHERE id=$1 AND flickr_removed_at IS NULL`, [row.id, at]);
            note('retire');
        } catch (error) { await backoff(row.id, at); note('retire', error); }
        return true;
    }
    // An expired record may be confirmed again later, so its copy only turns private.
    async function hideOne(at) {
        const row = (await pool.query(`SELECT id, flickr_photo_id FROM stray_dot_photo_v1.tips
            WHERE flickr_photo_id IS NOT NULL AND flickr_public IS NOT FALSE AND withdrawn_at IS NULL AND visible_until<=$1 AND ${due}
            ORDER BY visible_until DESC, id DESC LIMIT 1`, [at])).rows[0];
        if (!row) return false;
        try {
            await flickr.hide(row.flickr_photo_id);
            // Hiding gives the copy new addresses, so the stored ones are read again when it is published.
            await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_public=false, flickr_checked_at=NULL, flickr_located_at=NULL
                WHERE id=$1 AND flickr_photo_id=$2`, [row.id, row.flickr_photo_id]);
            note('hide');
        } catch (error) { await backoff(row.id, at); note('hide', error); }
        return true;
    }
    // Records saved before the move keep their database copy until Flickr has one.
    async function moveOne(at) {
        const row = (await pool.query(`SELECT t.id, t.image, t.image_hash, o.status AS outbox_status, o.storage_key
            FROM stray_dot_photo_v1.tips t LEFT JOIN stray_dot_photo_v1.flickr_outbox o ON o.photo_id=t.id
            WHERE t.image IS NOT NULL AND t.flickr_photo_id IS NULL AND t.withdrawn_at IS NULL AND ${dueOf('t.flickr_checked_at')}
            ORDER BY (t.visible_until>$1) DESC, t.submitted_at DESC, t.id DESC LIMIT 1`, [at])).rows[0];
        if (!row) return false;
        let location = null, uploaded = false;
        try {
            if (row.outbox_status === 'STORED' && row.storage_key) {
                try { location = await flickr.locate(row.storage_key); }
                catch (error) {
                    // Only a backup Flickr no longer has, or cannot show, is replaced; anything else is tried again later.
                    if (error.code !== 'FLICKR_1' && error.message !== 'FLICKR_RENDITIONS_UNAVAILABLE') throw error;
                    if (error.code !== 'FLICKR_1') await flickr.discard(row.storage_key);
                }
            }
            if (!location) {
                if (!Buffer.isBuffer(row.image) || sha(row.image) !== row.image_hash) throw Error('IMAGE_INTEGRITY');
                location = await flickr.upload(row.image);
                uploaded = true;
            }
            if (!validLocation(location)) throw Error('FLICKR_RENDITIONS_UNAVAILABLE');
            // A fresh upload is private; whether an old backup is public is not known until a step settles it.
            const saved = await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_photo_id=$2, flickr_url=$3,
                flickr_thumbnail_url=$4, flickr_page_url=$5, flickr_public=$6, flickr_checked_at=NULL
                WHERE id=$1 AND flickr_photo_id IS NULL`,
            [row.id, location.id, location.url, location.thumbnailUrl, location.pageUrl, uploaded ? false : null]);
            if (!saved.rowCount && uploaded) await discardIfUnreferenced(location.id);
            note('move');
        } catch (error) {
            if (uploaded && location) await discardIfUnreferenced(location.id).catch(() => {});
            await backoff(row.id, at);
            note('move', error);
        }
        return true;
    }
    async function movePaced(at) {
        if (clock() < nextMoveAt) return false;
        const moved = await moveOne(at);
        if (moved) nextMoveAt = clock() + movePaceMs;
        return moved;
    }
    // After the grace period (a rollback window) the database copies are dropped.
    async function releaseBytes(at) {
        const marker = (await pool.query('SELECT started_at, bytes_released_at FROM stray_dot_photo_v1.flickr_migration WHERE id=1')).rows[0];
        if (!marker || Date.parse(marker.started_at) + releaseAfterMs > Date.parse(at)) return false;
        // A withdrawn record never returns, so its copy goes without asking Flickr.
        const withdrawn = await pool.query(`UPDATE stray_dot_photo_v1.tips SET image=NULL, image_released_at=$1
            WHERE id IN (SELECT id FROM stray_dot_photo_v1.tips WHERE image IS NOT NULL AND withdrawn_at IS NOT NULL LIMIT ${RELEASE_BATCH})`, [at]);
        await pool.query('UPDATE stray_dot_photo_v1.handoffs SET image=NULL WHERE image IS NOT NULL AND expires_at<=$1', [at]);
        if (withdrawn.rowCount) { note('release'); return true; }
        // Any other copy goes one at a time, right after Flickr confirms it still has that photo.
        const moved = (await pool.query(`SELECT id, flickr_photo_id, flickr_page_url FROM stray_dot_photo_v1.tips
            WHERE image IS NOT NULL AND flickr_photo_id IS NOT NULL AND withdrawn_at IS NULL AND ${due}
            ORDER BY submitted_at, id LIMIT 1`, [at])).rows[0];
        if (moved) {
            try {
                // The addresses read here are the ones the record keeps from now on.
                const location = await located(moved, () => flickr.locate(moved.flickr_photo_id, moved.flickr_page_url));
                await storeLocation(moved, location, at, { set: ', image=NULL, image_released_at=$6' });
                note('release');
            } catch (error) {
                // Flickr no longer has it, so the record moves again from the copy still here.
                if (error.code === 'FLICKR_1') await forget(moved);
                else await backoff(moved.id, at);
                note('release', error);
            }
            return true;
        }
        // A damaged copy can be neither shown (the media route checks the same hash) nor moved, so it goes too.
        // Only copies that already failed to move are hashed, which keeps this inside the pool's statement time limit.
        const damaged = await pool.query(`UPDATE stray_dot_photo_v1.tips SET image=NULL, image_released_at=$1
            WHERE id IN (SELECT id FROM stray_dot_photo_v1.tips
                WHERE image IS NOT NULL AND flickr_photo_id IS NULL AND flickr_checked_at IS NOT NULL
                    AND encode(sha256(image), 'hex') IS DISTINCT FROM image_hash
                LIMIT ${RELEASE_BATCH})`, [at]);
        if (damaged.rowCount) { note('release'); return true; }
        // A copy Flickr has not taken yet stays until it moves, and photo-stats counts it.
        if (!marker.bytes_released_at) {
            await pool.query('UPDATE stray_dot_photo_v1.flickr_migration SET bytes_released_at=$1 WHERE id=1', [at]);
        }
        return false;
    }
    // The grace period starts the first time this version finds old database copies.
    let marked = false;
    async function markStart(at) {
        if (marked) return;
        await pool.query(`INSERT INTO stray_dot_photo_v1.flickr_migration (id, started_at)
            SELECT 1, $1 WHERE EXISTS (SELECT 1 FROM stray_dot_photo_v1.tips WHERE image IS NOT NULL)
            ON CONFLICT (id) DO NOTHING`, [at]);
        marked = true;
    }
    // Rewrites the tables once, after the last database copy is gone, so the freed space returns to the volume.
    async function vacuumOnce(at) {
        if (clock() < vacuumBlockedUntil || !vacuumWindow(at)) return false;
        const marker = (await pool.query(`SELECT bytes_released_at, vacuumed_at,
            EXISTS (SELECT 1 FROM stray_dot_photo_v1.tips WHERE image IS NOT NULL) AS images_left
            FROM stray_dot_photo_v1.flickr_migration WHERE id=1`)).rows[0];
        if (!marker?.bytes_released_at || marker.vacuumed_at || marker.images_left) return false;
        const client = await pool.connect();
        let broken;
        try {
            await client.query("SET statement_timeout='120s'; SET lock_timeout='5s'");
            await client.query({ text: 'VACUUM FULL stray_dot_photo_v1.tips', query_timeout: 150000 });
            await client.query({ text: 'VACUUM FULL stray_dot_photo_v1.handoffs', query_timeout: 150000 });
            await client.query("RESET statement_timeout; RESET lock_timeout");
            await client.query('UPDATE stray_dot_photo_v1.flickr_migration SET vacuumed_at=$1 WHERE id=1', [at]);
            note('vacuum');
        } catch (error) {
            broken = error;
            vacuumBlockedUntil = clock() + 60 * 60 * 1000;
            note('vacuum', error);
        } finally { client.release(broken); }
        return true;
    }

    async function tick() {
        if (running) return;
        running = true;
        try {
            await ready();
            const at = now();
            if (clock() < pausedUntil) return;
            await markStart(at);
            // Privacy first: withdrawn, then expired, then new publications and the move of old copies.
            for (const step of [retireOne, hideOne, publishOne, relocateOne, movePaced, releaseBytes, vacuumOnce]) {
                if (await step(at)) return;
            }
            if (state.state === 'STARTING') note('idle');
        } catch (error) { note('tick', error); }
        finally { running = false; }
    }
    return { tick, discardIfUnreferenced, state: () => ({ ...state }) };
}

module.exports = { createFlickrSync, RELEASE_AFTER_MS, quietHour };
