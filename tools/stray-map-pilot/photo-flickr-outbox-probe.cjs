'use strict';

const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { createFlickrOutbox } = require('./photo-flickr-outbox.cjs');
const { sha } = require('./photo-contract.cjs');

async function main() {
    assert.equal(process.env.DATABASE_URL, 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_flickr_outbox_fixture');
    assert.equal(process.platform, 'linux');
    assert.equal(process.arch, 'x64');
    const { Pool } = createRequire('/app/package.json')('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 2000, query_timeout: 4000 });
    const image = Buffer.from('SYNTHETIC-FLICKR-TEST');
    try {
        await pool.query(`CREATE SCHEMA stray_dot_photo_v1;
            CREATE TABLE stray_dot_photo_v1.tips(id text PRIMARY KEY,image bytea NOT NULL,image_hash text NOT NULL,withdrawn_at timestamptz);
            CREATE TABLE stray_dot_photo_v1.flickr_outbox(photo_id text PRIMARY KEY REFERENCES stray_dot_photo_v1.tips(id),
                status text NOT NULL,attempt uuid,storage_key text,created_at timestamptz NOT NULL DEFAULT now(),
                started_at timestamptz,completed_at timestamptz)`);
        let calls = 0;
        const storage = { async putImage(input) {
            calls++;
            assert.equal(input.mimeType, 'image/jpeg');
            assert.equal(input.context, 'external-lead');
            assert.deepEqual(input.bytes, image);
            return { storageProvider: 'flickr', storageKey: '1001' };
        } };
        const ready = async () => {};
        const first = createFlickrOutbox({ pool, ready, storage });
        const second = createFlickrOutbox({ pool, ready, storage });
        const add = async (id, withdrawn = false, hash = sha(image)) => {
            await pool.query('INSERT INTO stray_dot_photo_v1.tips VALUES($1,$2,$3,$4)', [id, image, hash, withdrawn ? new Date() : null]);
            await pool.query("INSERT INTO stray_dot_photo_v1.flickr_outbox(photo_id,status) VALUES($1,'PENDING')", [id]);
        };
        const state = async id => (await pool.query('SELECT status,storage_key FROM stray_dot_photo_v1.flickr_outbox WHERE photo_id=$1', [id])).rows[0];
        await add('first');
        await Promise.all([first.processOne(), second.processOne()]);
        assert.deepEqual(await state('first'), { status: 'STORED', storage_key: '1001' });
        assert.equal(calls, 1);
        await first.processOne();
        assert.equal(calls, 1);
        await add('withdrawn', true);
        await first.processOne();
        assert.equal((await state('withdrawn')).status, 'WITHDRAWN');
        assert.equal(calls, 1);
        await add('bad-hash', false, '0'.repeat(64));
        await first.processOne();
        assert.equal((await state('bad-hash')).status, 'UNCERTAIN');
        assert.equal(calls, 1);
        await add('lost-response');
        let failedCalls = 0;
        const failed = createFlickrOutbox({ pool, ready, storage: { async putImage() { failedCalls++; throw Error('synthetic timeout'); } } });
        await failed.processOne();
        await failed.processOne();
        assert.equal((await state('lost-response')).status, 'UNCERTAIN');
        assert.equal(failedCalls, 1);
        const restarted = createFlickrOutbox({ pool, ready, storage });
        await restarted.processOne();
        assert.equal((await state('lost-response')).status, 'UNCERTAIN');
        assert.equal(calls, 1);
        console.log(JSON.stringify({ synthetic: true, concurrentSingleUpload: true, replayNoUpload: true,
            withdrawnSkipped: true, badHashRejected: true, lostResponseNotRetried: true, restartPreservesUncertainty: true }));
    } finally { await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
