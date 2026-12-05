'use strict';

const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { parseFeed, FEED_URL } = require('./vienna-source.cjs');
const { createViennaRefresh } = require('./vienna-refresh.cjs');

const item = (id, photo = id) => `<item><title>Fixture</title><description>02_Katzen</description>
    <guid isPermaLink="false">${id}</guid><media:thumbnail url="/fundundvergabetiere/internet/Bild/Thumbnail/${photo}"/></item>`;
const feed = body => `<rss xmlns:media="https://example.invalid/media"><channel><title>Fundtiere wien.at</title>${body}</channel></rss>`;

async function main() {
    assert.equal(process.env.DATABASE_URL, 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_vienna_refresh_fixture');
    assert.equal(process.platform, 'linux');
    assert.equal(process.arch, 'x64');
    const { Pool } = createRequire('/app/package.json')('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 2000, query_timeout: 4000 });
    const checkedAt = '2026-12-05T00:00:00.000Z', old = '2026-12-04T23:50:00.000Z';
    try {
        await pool.query(`CREATE SCHEMA stray_dot_photo_v1;
            CREATE TABLE stray_dot_photo_v1.tips(id text PRIMARY KEY,publisher text,dataset text,record_key text,
                payload jsonb,evidence jsonb,visible_until timestamptz,withdrawn_at timestamptz)`);
        const add = async (id, opts = {}) => {
            const candidate = parseFeed(feed(item(id)))[0];
            await pool.query('INSERT INTO stray_dot_photo_v1.tips VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
                [id, candidate.tip.source.publisherId, candidate.tip.source.datasetId, candidate.recordKey, candidate.tip,
                    { sourceEvidence: { status: 'ACTIVE', checkedAt: old, photoUrl: opts.otherPhoto ? 'https://example.invalid/other.jpg' : candidate.imageUrl } },
                    old, opts.withdrawn ? old : null]);
        };
        await add('1'); await add('2', { otherPhoto: true }); await add('3', { withdrawn: true }); await add('4'); await add('5');
        let xml = feed(item('1') + item('2') + item('3') + item('5') + item('5'));
        let enabled = true;
        const request = async (url, options) => {
            assert.equal(url, FEED_URL); assert.equal(options.redirect, 'error');
            return new Response(xml, { headers: { 'content-type': 'application/rss+xml' } });
        };
        const worker = createViennaRefresh({ pool, ready: async () => {}, enabled: () => enabled, request, now: () => checkedAt });
        assert.deepEqual(await worker.refresh(), { checkedAt, refreshed: 1 });
        const state = async id => (await pool.query('SELECT visible_until,evidence FROM stray_dot_photo_v1.tips WHERE id=$1', [id])).rows[0];
        assert.equal((await state('1')).visible_until.toISOString(), '2026-12-05T00:15:00.000Z');
        assert.equal((await state('1')).evidence.sourceEvidence.checkedAt, checkedAt);
        for (const id of ['2', '3', '4', '5']) assert.equal((await state(id)).visible_until.toISOString(), old);
        xml = '<rss>';
        await assert.rejects(worker.refresh(), /VIENNA_FEED_INVALID/);
        assert.equal((await state('1')).visible_until.toISOString(), '2026-12-05T00:15:00.000Z');
        const broken = createViennaRefresh({ pool, ready: async () => {}, enabled: () => enabled,
            request: async () => new Response('', { status: 503 }), now: () => checkedAt });
        await assert.rejects(broken.refresh(), /VIENNA_SOURCE_UNAVAILABLE/);
        enabled = false; assert.equal(await worker.refresh(), undefined);
        console.log(JSON.stringify({ synthetic: true, matchingCaseAndPhotoRefreshed: true, changedPhotoNotExtended: true,
            withdrawnAbsentDuplicateNotExtended: true, malformedAndOutageDoNotExtend: true, disableStopsWork: true }));
    } finally { await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
