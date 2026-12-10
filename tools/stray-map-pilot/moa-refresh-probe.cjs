'use strict';

const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { prepareMoa, API_URL } = require('./moa-source.cjs');
const { createMoaRefresh } = require('./moa-refresh.cjs');

async function main() {
    assert.equal(process.env.DATABASE_URL, 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_moa_refresh_fixture');
    assert.equal(process.platform, 'linux');
    assert.equal(process.arch, 'x64');
    const { Pool } = createRequire('/app/package.json')('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 2000, query_timeout: 4000 });
    const checkedAt = '2026-12-04T00:00:00.000Z';
    const old = '2026-12-03T23:50:00.000Z';
    const row = id => ({ animal_id: String(id), animal_kind: '狗', animal_status: 'OPEN',
        animal_foundplace: '臺北市測試路', album_file: `https://www.pet.gov.tw/synthetic-${id}.jpg` });
    try {
        await pool.query(`CREATE SCHEMA stray_dot_photo_v1;
            CREATE TABLE stray_dot_photo_v1.tips(id text PRIMARY KEY,publisher text,dataset text,record_key text,
                payload jsonb,evidence jsonb,visible_until timestamptz,withdrawn_at timestamptz)`);
        const add = async (id, opts = {}) => {
            const candidate = prepareMoa(opts.district ? { ...row(id), animal_foundplace: '松山區測試路' } : row(id));
            const photoUrl = opts.otherPhoto ? 'https://www.pet.gov.tw/other.jpg' : candidate.imageUrl;
            await pool.query('INSERT INTO stray_dot_photo_v1.tips VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
                [id, candidate.tip.source.publisherId, candidate.tip.source.datasetId, candidate.recordKey, candidate.tip,
                    { sourceEvidence: { status: 'ACTIVE', checkedAt: old, photoUrl } }, old, opts.withdrawn ? old : null]);
        };
        await add('1'); await add('2', { otherPhoto: true }); await add('3', { withdrawn: true }); await add('4'); await add('7', { district: true });
        let enabled = true;
        let rows = [row(1), row(2), row(3), { ...row(7), animal_foundplace: '松山區測試路' }];
        const request = async (url, options) => {
            assert.equal(url, API_URL);
            assert.equal(options.redirect, 'error');
            return Response.json(rows);
        };
        const refresh = createMoaRefresh({ pool, ready: async () => {}, enabled: () => enabled, request, now: () => checkedAt });
        assert.deepEqual(await refresh.refresh(), { checkedAt, refreshed: 2 });
        const fetchState = async id => (await pool.query('SELECT visible_until,evidence FROM stray_dot_photo_v1.tips WHERE id=$1', [id])).rows[0];
        assert.equal((await fetchState('1')).visible_until.toISOString(), '2026-12-04T00:15:00.000Z');
        assert.equal((await fetchState('1')).evidence.sourceEvidence.checkedAt, checkedAt);
        assert.equal((await fetchState('7')).visible_until.toISOString(), '2026-12-04T00:15:00.000Z');
        for (const id of ['2', '3', '4']) assert.equal((await fetchState(id)).visible_until.toISOString(), old);
        rows = [row(4), row(4)];
        assert.equal((await refresh.refresh()).refreshed, 0);
        assert.equal((await fetchState('4')).visible_until.toISOString(), old);
        rows = [...Array.from({ length: 2000 }, (_, index) => row(100000 + index)), row(4)];
        let sentCandidates = 0;
        const boundedPool = { query: async (sql, params) => {
            if (sql.includes('jsonb_to_recordset')) sentCandidates = JSON.parse(params[1]).length;
            return pool.query(sql, params);
        } };
        const bounded = createMoaRefresh({ pool: boundedPool, ready: async () => {}, enabled: () => enabled, request, now: () => checkedAt });
        assert.equal((await bounded.refresh()).refreshed, 1);
        assert.equal(sentCandidates, 1);
        assert.equal((await fetchState('4')).visible_until.toISOString(), '2026-12-04T00:15:00.000Z');
        const broken = createMoaRefresh({ pool, ready: async () => {}, enabled: () => enabled,
            request: async () => new Response('', { status: 503 }), now: () => checkedAt });
        await assert.rejects(broken.refresh(), /MOA_SOURCE_UNAVAILABLE/);
        assert.equal((await fetchState('1')).visible_until.toISOString(), '2026-12-04T00:15:00.000Z');
        enabled = false;
        assert.equal(await refresh.refresh(), undefined);
        console.log(JSON.stringify({ synthetic: true, sameCaseAndPhotoRefreshed: true, changedPhotoNotRefreshed: true,
            absentAndWithdrawnNotRefreshed: true, duplicateSourceKeysSkipped: true, boundedToTrackedCases: true,
            outagePreservesState: true, disableStopsWork: true }));
    } finally { await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
