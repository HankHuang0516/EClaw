'use strict';

const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { createPhotos } = require('./photo-intake.cjs');
const { createHandoffs } = require('./photo-handoff.cjs');
const { createFlickrPhotos } = require('./photo-flickr.cjs');
const { createFlickrSync, RELEASE_AFTER_MS, quietHour } = require('./photo-flickr-sync.cjs');
const { sha } = require('./photo-contract.cjs');

const DSN = 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_flickr_sync_fixture';
const OWNER = '12345678@N01';
const LEGACY_SCHEMA = `CREATE SCHEMA stray_dot_photo_v1;
    CREATE TABLE stray_dot_photo_v1.tips (
        id text PRIMARY KEY, publisher text NOT NULL, dataset text NOT NULL, record_key text NOT NULL,
        fingerprint text NOT NULL, payload jsonb NOT NULL, evidence jsonb NOT NULL, image bytea NOT NULL,
        image_hash text NOT NULL, submitted_at timestamptz NOT NULL, visible_until timestamptz NOT NULL,
        withdrawn_at timestamptz, UNIQUE (publisher, dataset, record_key));
    CREATE TABLE stray_dot_photo_v1.handoffs (
        id text PRIMARY KEY, run_id text NOT NULL, secret_hash text NOT NULL, content_hash text NOT NULL,
        expires_at timestamptz NOT NULL, candidate jsonb, image bytea, result jsonb);
    CREATE TABLE stray_dot_photo_v1.flickr_outbox (
        photo_id text PRIMARY KEY REFERENCES stray_dot_photo_v1.tips(id), status text NOT NULL,
        attempt uuid, storage_key text, created_at timestamptz NOT NULL DEFAULT now(),
        started_at timestamptz, completed_at timestamptz)`;

async function main() {
    assert.equal(process.env.DATABASE_URL, DSN);
    assert.equal(process.platform, 'linux');
    assert.equal(process.arch, 'x64');
    const { Pool } = createRequire('/app/package.json')('pg');
    const pool = new Pool({ connectionString: DSN, max: 2, connectionTimeoutMillis: 2000, query_timeout: 4500, statement_timeout: 3000 });
    let clock = Date.parse('2026-12-10T00:00:00.000Z');
    const now = () => new Date(clock).toISOString();
    const minutes = count => count * 60 * 1000;
    const calls = [], missing = new Set();
    let uploads = 0, failNextUpload = false;
    const storage = {
        async putImage({ bytes, mimeType, context }) {
            assert.equal(mimeType, 'image/jpeg');
            assert.equal(context, 'external-lead');
            if (failNextUpload) { failNextUpload = false; throw Error('synthetic Flickr outage'); }
            uploads++;
            const id = String(5000 + uploads);
            calls.push(['upload', id, sha(bytes)]);
            return { storageProvider: 'flickr', storageKey: id, sourceUrl: `https://www.flickr.com/photos/${OWNER}/${id}` };
        },
        async getPhotoInfo(id) { return { photo: { id, owner: { nsid: OWNER } } }; },
        async publishImage(id) { calls.push(['publish', id]); },
        // As on Flickr, making a copy private gives it a new secret, so its earlier addresses stop working.
        async hideImage(id) { calls.push(['hide', id]); secrets.set(id, (0xb000000000 + ++rotations).toString(16)); },
        async deleteImage(id) { calls.push(['delete', id]); },
    };
    const secrets = new Map();
    let rotations = 0;
    const url = (id, suffix) => `https://live.staticflickr.com/65535/${id}_${secrets.get(id) || '0a1b2c3d4e'}${suffix}.jpg`;
    const rest = async (method, params) => {
        assert.equal(method, 'flickr.photos.getSizes');
        calls.push(['sizes', params.photo_id]);
        if (missing.has(params.photo_id)) throw Object.assign(Error('synthetic missing photo'), { code: 'FLICKR_1' });
        return { stat: 'ok', sizes: { size: [
            { label: 'Large Square', width: 150, height: 150, source: url(params.photo_id, '_q'), media: 'photo' },
            { label: 'Small 320', width: 320, height: 240, source: url(params.photo_id, '_n'), media: 'photo' },
            { label: 'Medium 640', width: 640, height: 480, source: url(params.photo_id, '_z'), media: 'photo' },
            { label: 'Medium 800', width: 800, height: 600, source: url(params.photo_id, '_c'), media: 'photo' },
            { label: 'Large 1600', width: 1600, height: 1200, source: url(params.photo_id, '_h'), media: 'photo' },
            { label: 'Original', width: 2000, height: 1500, source: url(params.photo_id, '_o'), media: 'photo' },
        ] } };
    };
    const called = (kind, id) => calls.some(([k, value]) => k === kind && value === id);
    const row = async id => (await pool.query(`SELECT image IS NOT NULL AS has_image, flickr_photo_id, flickr_url,
        flickr_thumbnail_url, flickr_page_url, flickr_public, flickr_checked_at FROM stray_dot_photo_v1.tips WHERE id=$1`, [id])).rows[0];
    try {
        // Records saved by the previous version: photos kept in the database, some with private Flickr backups.
        await pool.query(LEGACY_SCHEMA);
        const image = Buffer.from('SYNTHETIC-LEGACY-IMAGE');
        const ids = {};
        async function legacy(name, { visibleMinutes = 600, withdrawn = false, outbox = null, key = null, bytes = image, hash = sha(image), age = 0 } = {}) {
            const id = 'photo_' + sha('legacy-' + name).slice(0, 32);
            ids[name] = id;
            await pool.query(`INSERT INTO stray_dot_photo_v1.tips (id,publisher,dataset,record_key,fingerprint,payload,evidence,
                image,image_hash,submitted_at,visible_until,withdrawn_at)
                VALUES ($1,'synthetic','legacy',$2,$3,'{}','{}',$4,$5,$6,$7,$8)`,
            [id, name, sha(name), bytes, hash, new Date(clock - minutes(60 - age)).toISOString(),
                new Date(clock + minutes(visibleMinutes)).toISOString(), withdrawn ? new Date(clock - minutes(5)).toISOString() : null]);
            if (outbox) {
                await pool.query(`INSERT INTO stray_dot_photo_v1.flickr_outbox (photo_id,status,storage_key) VALUES ($1,$2,$3)`,
                    [id, outbox, key]);
            }
        }
        await legacy('backed-up', { outbox: 'STORED', key: '7001', age: 6 });
        await legacy('no-backup', { age: 5 });
        await legacy('expired', { visibleMinutes: -30, outbox: 'UNCERTAIN', age: 4 });
        await legacy('withdrawn', { withdrawn: true, outbox: 'STORED', key: '7004', age: 3 });
        await legacy('backup-gone', { outbox: 'STORED', key: '7005', age: 2 });
        await legacy('damaged', { hash: sha('something else'), age: 1 });
        await legacy('expired-backed-up', { visibleMinutes: -30, outbox: 'STORED', key: '7006', age: 9 });
        missing.add('7005');

        // Opening the store upgrades the old table in place, and doing it twice is harmless.
        const photos = createPhotos(pool, false);
        await photos.ready();
        await createPhotos(pool, false).ready();
        const columns = (await pool.query(`SELECT column_name, is_nullable FROM information_schema.columns
            WHERE table_schema='stray_dot_photo_v1' AND table_name='tips'`)).rows;
        const column = name => columns.find(entry => entry.column_name === name);
        assert.equal(column('image').is_nullable, 'YES');
        for (const name of ['flickr_photo_id', 'flickr_url', 'flickr_thumbnail_url', 'flickr_page_url', 'flickr_public',
            'flickr_checked_at', 'image_released_at', 'flickr_located_at']) assert.ok(column(name), name);

        const flickr = createFlickrPhotos({ storage, rest });
        // Pacing and the pause after a failure are switched off here; the probe drives every step itself.
        const sync = createFlickrSync({ pool, ready: photos.ready, flickr, now, movePaceMs: 0, cooldownMs: 0 });
        for (let step = 0; step < 20; step++) await sync.tick();

        const backedUp = await row(ids['backed-up']);
        assert.equal(backedUp.flickr_photo_id, '7001');
        assert.equal(backedUp.flickr_url, url('7001', '_c'));
        assert.equal(backedUp.flickr_thumbnail_url, url('7001', '_n'));
        assert.equal(backedUp.flickr_page_url, `https://www.flickr.com/photos/${OWNER}/7001`);
        assert.equal(backedUp.flickr_public, true);
        assert.ok(called('publish', '7001'));
        const noBackup = await row(ids['no-backup']);
        assert.match(noBackup.flickr_photo_id, /^50\d\d$/);
        assert.equal(noBackup.flickr_public, true);
        const expired = await row(ids.expired);
        assert.match(expired.flickr_photo_id, /^50\d\d$/);
        assert.equal(expired.flickr_public, false);
        assert.ok(!called('publish', expired.flickr_photo_id));
        const withdrawn = await row(ids.withdrawn);
        assert.equal(withdrawn.flickr_photo_id, null);
        // The private backup the previous version kept of a withdrawn record is deleted, not moved.
        assert.equal(calls.filter(([kind, id]) => kind === 'delete' && id === '7004').length, 1);
        assert.ok((await pool.query('SELECT flickr_removed_at FROM stray_dot_photo_v1.tips WHERE id=$1', [ids.withdrawn])).rows[0].flickr_removed_at);
        // Whether an old backup is public is not known, so one of an expired record is made private, never shown.
        const expiredBackup = await row(ids['expired-backed-up']);
        assert.equal(expiredBackup.flickr_photo_id, '7006');
        assert.equal(expiredBackup.flickr_public, false);
        assert.ok(called('hide', '7006') && !called('publish', '7006'));
        const gone = await row(ids['backup-gone']);
        assert.match(gone.flickr_photo_id, /^50\d\d$/);
        assert.equal(gone.flickr_public, true);
        const damaged = await row(ids.damaged);
        assert.equal(damaged.flickr_photo_id, null);
        assert.ok(damaged.flickr_checked_at);
        assert.equal(uploads, 3);
        // Every old copy is still in the database during the grace period.
        assert.equal((await pool.query('SELECT count(*)::int n FROM stray_dot_photo_v1.tips WHERE image IS NOT NULL')).rows[0].n, 7);

        // Visibility follows the record: expired turns private, extended turns public again.
        clock += minutes(601);
        await sync.tick();
        await sync.tick();
        await sync.tick();
        assert.ok(called('hide', '7001') && called('hide', noBackup.flickr_photo_id) && called('hide', gone.flickr_photo_id));
        assert.equal((await row(ids['no-backup'])).flickr_public, false);
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET visible_until=$2 WHERE id=$1`,
            [ids['no-backup'], new Date(clock + minutes(60)).toISOString()]);
        const publishedBefore = calls.filter(([kind, id]) => kind === 'publish' && id === noBackup.flickr_photo_id).length;
        await sync.tick();
        assert.equal(calls.filter(([kind, id]) => kind === 'publish' && id === noBackup.flickr_photo_id).length, publishedBefore + 1);
        const republished = await row(ids['no-backup']);
        assert.equal(republished.flickr_public, true);
        // Hiding gave the copy new addresses; the ones Flickr shows now are stored, not the retired ones.
        assert.notEqual(url(noBackup.flickr_photo_id, '_c'), noBackup.flickr_url);
        assert.equal(republished.flickr_url, url(noBackup.flickr_photo_id, '_c'));
        assert.equal(republished.flickr_thumbnail_url, url(noBackup.flickr_photo_id, '_n'));

        // A copy the previous version published again after hiding it still has the retired addresses and no
        // reading time: the next pass reads them again.
        const sizes = id => calls.filter(([kind, value]) => kind === 'sizes' && value === id).length;
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_url=$2, flickr_thumbnail_url=$3, flickr_located_at=NULL
            WHERE id=$1`, [ids['no-backup'], noBackup.flickr_url, noBackup.flickr_thumbnail_url]);
        await sync.tick();
        const repaired = await row(ids['no-backup']);
        assert.equal(repaired.flickr_url, url(noBackup.flickr_photo_id, '_c'));
        assert.equal(repaired.flickr_thumbnail_url, url(noBackup.flickr_photo_id, '_n'));
        assert.equal(repaired.flickr_public, true);
        // Read again once a day, not on every pass.
        const readBefore = sizes(noBackup.flickr_photo_id);
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_located_at=$2 WHERE id=$1`,
            [ids['no-backup'], new Date(clock - minutes(23 * 60)).toISOString()]);
        await sync.tick();
        assert.equal(sizes(noBackup.flickr_photo_id), readBefore);
        secrets.set(noBackup.flickr_photo_id, 'd00d000001');   // changed on Flickr for some other reason
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_located_at=$2 WHERE id=$1`,
            [ids['no-backup'], new Date(clock - minutes(25 * 60)).toISOString()]);
        await sync.tick();
        assert.equal(sizes(noBackup.flickr_photo_id), readBefore + 1);
        assert.equal((await row(ids['no-backup'])).flickr_url, url(noBackup.flickr_photo_id, '_c'));
        // A withdrawn record's copy is deleted once; an expired one only turned private above.
        await pool.query('UPDATE stray_dot_photo_v1.tips SET withdrawn_at=$2 WHERE id=$1', [ids['no-backup'], now()]);
        await sync.tick();
        assert.ok(called('delete', noBackup.flickr_photo_id));
        const retired = (await pool.query('SELECT flickr_public, flickr_removed_at FROM stray_dot_photo_v1.tips WHERE id=$1',
            [ids['no-backup']])).rows[0];
        assert.equal(retired.flickr_public, false);
        assert.ok(retired.flickr_removed_at);
        await sync.tick();
        assert.equal(calls.filter(([kind, id]) => kind === 'delete' && id === noBackup.flickr_photo_id).length, 1);
        assert.ok(!called('delete', '7001') && !called('delete', gone.flickr_photo_id));

        // A failed upload backs off instead of hammering Flickr, then succeeds later.
        await legacy('outage', { age: 7 });
        failNextUpload = true;
        await sync.tick();
        assert.equal((await row(ids.outage)).flickr_photo_id, null);
        const afterFailure = uploads;
        await sync.tick();
        assert.equal(uploads, afterFailure);
        clock += minutes(11);
        await sync.tick();
        assert.equal(uploads, afterFailure + 1);
        assert.match((await row(ids.outage)).flickr_photo_id, /^50\d\d$/);
        // An upload whose renditions cannot be read is discarded on Flickr.
        await legacy('no-sizes', { age: 8 });
        const doomed = String(5000 + uploads + 1);
        missing.add(doomed);
        await sync.tick(); // publishes the copy moved just before
        assert.ok(!called('delete', doomed));
        await sync.tick();
        assert.ok(called('delete', doomed));
        assert.equal((await row(ids['no-sizes'])).flickr_photo_id, null);
        missing.delete(doomed);
        clock += minutes(11);
        await sync.tick();
        assert.match((await row(ids['no-sizes'])).flickr_photo_id, /^50\d\d$/);

        // After the grace period the old copies leave the database, then the table is rewritten once.
        const marker = (await pool.query('SELECT started_at FROM stray_dot_photo_v1.flickr_migration WHERE id=1')).rows[0];
        assert.ok(marker);
        clock = Date.parse(marker.started_at) + RELEASE_AFTER_MS - minutes(1);
        for (let step = 0; step < 5; step++) await sync.tick();
        assert.equal((await pool.query('SELECT count(*)::int n FROM stray_dot_photo_v1.tips WHERE image IS NOT NULL')).rows[0].n, 9);
        // Each copy is checked on Flickr right before its database copy goes; one Flickr lost moves again first.
        missing.add('7001');
        const uploadsBeforeRelease = uploads;
        // From then on the record has only its Flickr addresses, so the ones read at that moment are kept.
        const expiredId = (await row(ids.expired)).flickr_photo_id;
        secrets.set(expiredId, 'e0e0e00001');
        assert.notEqual((await row(ids.expired)).flickr_url, url(expiredId, '_c'));
        clock += minutes(2);
        for (let step = 0; step < 20; step++) await sync.tick();
        const removed = await row(ids['backed-up']);
        assert.match(removed.flickr_photo_id, /^50\d\d$/);
        assert.equal(removed.has_image, false);
        assert.equal(uploads, uploadsBeforeRelease + 1);
        const releasedExpired = await row(ids.expired);
        assert.equal(releasedExpired.has_image, false);
        assert.equal(releasedExpired.flickr_url, url(expiredId, '_c'));
        assert.equal(releasedExpired.flickr_thumbnail_url, url(expiredId, '_n'));
        // The damaged copy, which could be neither shown nor moved, goes as well.
        assert.equal((await pool.query('SELECT count(*)::int n FROM stray_dot_photo_v1.tips WHERE image IS NOT NULL')).rows[0].n, 0);
        assert.equal((await row(ids.damaged)).flickr_photo_id, null);
        // The table rewrite waits for the quiet hours, 02:00-05:00 in Taiwan, then runs once.
        const migration = async () => (await pool.query('SELECT bytes_released_at, vacuumed_at FROM stray_dot_photo_v1.flickr_migration WHERE id=1')).rows[0];
        assert.equal(quietHour(now()), false);
        assert.ok((await migration()).bytes_released_at && !(await migration()).vacuumed_at);
        clock = Date.parse(now().slice(0, 10) + 'T18:30:00.000Z');
        assert.equal(quietHour(now()), true);
        await sync.tick();
        const vacuumedAt = (await migration()).vacuumed_at;
        assert.ok(vacuumedAt);
        await sync.tick();
        assert.equal((await migration()).vacuumed_at.toISOString(), vacuumedAt.toISOString());
        assert.equal((await pool.query(`SELECT count(*)::int n FROM stray_dot_photo_v1.tips
            WHERE image IS NULL AND image_released_at IS NOT NULL`)).rows[0].n, 9);

        // Handoffs that never committed lose their Flickr copy; a copy a record uses is kept.
        const handoffs = createHandoffs(pool, photos.ready);
        const expiredAt = new Date(clock - minutes(1)).toISOString();
        const staged = (id, flickrId, expires = expiredAt) => pool.query(`INSERT INTO stray_dot_photo_v1.handoffs
            (id,run_id,secret_hash,content_hash,expires_at,candidate) VALUES ($1,'1',$2,$3,$4,$5)`,
        [id, sha('secret-' + id), sha('content-' + id), expires, { flickr: { id: flickrId } }]);
        await staged('a'.repeat(32), '8001');
        await staged('b'.repeat(32), '7006');
        await staged('c'.repeat(32), '8003', new Date(clock + minutes(3)).toISOString());
        await staged('d'.repeat(32), '8004');
        await staged('e'.repeat(32), '8005');
        // Finished handoffs: one whose request could not discard its copy keeps the id, one without a copy keeps nothing.
        const finishedRow = (id, candidate) => pool.query(`INSERT INTO stray_dot_photo_v1.handoffs
            (id,run_id,secret_hash,content_hash,expires_at,candidate,result) VALUES ($1,'1',$2,$3,$4,$5,'{"success":false}')`,
        [id, sha('secret-' + id), sha('content-' + id), expiredAt, candidate]);
        await finishedRow('1'.repeat(32), { flickr: { id: '8007' } });
        await finishedRow('2'.repeat(32), null);
        // Expired orphans neither vanish before their copy is discarded nor count against the open limit.
        const opened = await handoffs.open({ id: 'f'.repeat(32), runId: '2', secretHash: sha('secret-f'), contentHash: sha('content-f') }, now());
        assert.ok(Date.parse(opened) > clock);
        assert.equal((await pool.query('SELECT count(*)::int n FROM stray_dot_photo_v1.handoffs')).rows[0].n, 7);
        // Not at once: a commit that began just before expiry may still be saving its record.
        await handoffs.purge(now(), sync.discardIfUnreferenced);
        assert.ok(!called('delete', '8001') && !called('delete', '8004') && !called('delete', '8005') && !called('delete', '8007'));
        // A discard Flickr fails keeps its row for the next purge.
        const failingDiscard = async () => { throw Error('synthetic Flickr outage'); };
        clock += minutes(5);
        await handoffs.purge(now(), failingDiscard);
        assert.equal((await pool.query('SELECT count(*)::int n FROM stray_dot_photo_v1.handoffs WHERE id=$1', ['1'.repeat(32)])).rows[0].n, 1);
        await handoffs.purge(now(), sync.discardIfUnreferenced);
        assert.ok(called('delete', '8001') && called('delete', '8004') && called('delete', '8005') && called('delete', '8007'));
        assert.ok(!called('delete', '7006') && !called('delete', '8003'));
        const remaining = (await pool.query('SELECT id FROM stray_dot_photo_v1.handoffs ORDER BY id')).rows.map(entry => entry.id);
        // Left: the copy still within its wait. The handoff opened above has since expired with nothing staged.
        assert.deepEqual(remaining, ['c'.repeat(32)]);

        console.log(JSON.stringify({ synthetic: true, legacyTableUpgraded: true, upgradeIdempotent: true,
            existingBackupsReused: true, missingBackupReuploaded: true, expiredStayPrivate: true, withdrawnNotUploaded: true,
            withdrawnBackupDeleted: true, unknownBackupMadePrivate: true, lostCopyMovedAgainBeforeRelease: true, failedDiscardKept: true,
            damagedCopyNotMoved: true, visibilityFollowsRecord: true, republishedAtNewAddresses: true, retiredAddressesRepaired: true,
            addressesReadDaily: true, releaseKeepsCurrentAddresses: true,
            withdrawnCopyDeletedOnce: true, failedUploadBacksOff: true, unreadableUploadDiscarded: true,
            graceBeforeRelease: true, databaseCopiesReleased: 9, damagedCopyReleased: true, vacuumedOnceInQuietHours: true, orphanCopiesDiscarded: 4, usedCopyKept: true }));
    } finally { await pool.end(); }
}

main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
