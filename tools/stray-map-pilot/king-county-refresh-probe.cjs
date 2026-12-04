'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { CASE_PREFIX, shelterEvidence } = require('./king-county-source.cjs');
const { prepare } = require('./dot-submit.cjs');
const { SNAPSHOT_URL, createKingRefresh } = require('./king-county-refresh.cjs');
const sha = value => createHash('sha256').update(value).digest('hex');
async function main() {
    assert.equal(process.env.DATABASE_URL, 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_king_refresh_fixture');
    assert.equal(process.platform, 'linux'); assert.equal(process.arch, 'x64');
    const { Pool } = createRequire('/app/package.json')('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 2000, query_timeout: 4000 });
    const at = '2026-12-04T00:00:00.000Z', old = '2026-12-03T23:50:00.000Z', photo = Buffer.from('synthetic image bytes');
    const url = id => `${CASE_PREFIX}row-${id}000_abcd~efgh.json`;
    const record = id => ({ impound_no: `SYNTH-${id}`, data_source: 'Regional Animal Services of King County',
        record_type: 'FOUND', animal_type: 'Cat', state: 'WA', date_type: 'Received on', date: '2026-11-25T00:00:00.000',
        current_location: 'King County Pet Adoption Center synthetic private location',
        image: { url: `https://petharbor.com/get_image.asp?RES=Detail&LOCATION=KING&ID=A00000${id}` },
        link: { url: `https://petharbor.com/pet.asp?uaid=KING.A00000${id}` } });
    try {
        await pool.query(`CREATE SCHEMA stray_dot_photo_v1;
            CREATE TABLE stray_dot_photo_v1.tips(id text PRIMARY KEY,publisher text,dataset text,record_key text,
                payload jsonb,evidence jsonb,visible_until timestamptz,withdrawn_at timestamptz)`);
        const add = async (id, opts = {}) => {
            const candidate = prepare(record(id)); assert(candidate);
            assert.equal(shelterEvidence(record(id), url(id)).key, candidate.key);
            if (opts.region) candidate.payload.location.regionCode = opts.region;
            await pool.query('INSERT INTO stray_dot_photo_v1.tips VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
                [id, candidate.payload.source.publisherId, candidate.payload.source.datasetId, candidate.key, candidate.payload,
                    { originalSha256: opts.different ? sha('different') : sha(photo),
                        sourceEvidence: { status: 'ACTIVE', caseUrl: url(id), checkedAt: old } }, old, opts.withdrawn ? old : null]);
        };
        await add('1'); await add('2', { different: true }); await add('3', { withdrawn: true });
        await add('4', { region: 'US-MD' }); await add('5'); await add('6'); await add('7'); await add('8');
        let enabled = true;
        const request = async (target, options) => {
            assert.equal(options.redirect, 'error');
            if (target === SNAPSHOT_URL) {
                const entry = id => ({ ...record(id), ':id': `row-${id}000_wxyz~ijkl` });
                return Response.json([entry('1'), entry('2'), entry('3'), entry('4'),
                    { ...entry('6'), current_location: 'In Public Home' },
                    { ...entry('7'), date: '2026-11-26T00:00:00.000' }, entry('8'), entry('8')]);
            }
            assert(target.startsWith('https://petharbor.com/get_image.asp?'));
            return new Response(photo);
        };
        const worker = createKingRefresh({ pool, ready: async () => {}, enabled: () => enabled, request, now: () => at });
        assert.deepEqual(await worker.refresh(), { examined: 7, refreshed: 1 });
        const state = async id => (await pool.query('SELECT visible_until,evidence FROM stray_dot_photo_v1.tips WHERE id=$1', [id])).rows[0];
        assert.equal((await state('1')).visible_until.toISOString(), '2026-12-04T00:15:00.000Z');
        assert.equal((await state('1')).evidence.sourceEvidence.checkedAt, at);
        assert.equal((await state('1')).evidence.sourceEvidence.caseUrl, url('1'));
        assert.equal((await state('1')).evidence.sourceEvidence.verifiedCaseUrl, `${CASE_PREFIX}row-1000_wxyz~ijkl.json`);
        for (const id of ['2', '3', '4', '5', '6', '7', '8']) assert.equal((await state(id)).visible_until.toISOString(), old);
        const unavailable = createKingRefresh({ pool, ready: async () => {}, enabled: () => true,
            request: async () => new Response('', { status: 503 }), now: () => at });
        await assert.rejects(unavailable.refresh());
        for (const altered of [
            { ...record('1'), state: 'OR' }, { ...record('1'), date_type: 'Date Found' },
            { ...record('1'), image: { url: 'https://evil.example/get_image.asp?RES=Detail&LOCATION=KING&ID=A000001' } },
            { ...record('1'), link: { url: 'https://petharbor.com/pet.asp?uaid=KING.A000002' } },
        ]) assert.equal(shelterEvidence(altered, url('1')), null);
        assert.equal(shelterEvidence(record('1'), 'https://evil.example/row-1000_abcd~efgh.json'), null);
        enabled = false; assert.equal(await worker.refresh(), undefined);
        console.log(JSON.stringify({ synthetic: true, changedRowIdSameCaseAndPhotoRefreshed: true, originalCaseUrlRetained: true,
            changedPhotoStatusDateOutageDuplicateWithdrawnOrWrongRegionNotRefreshed: true, arbitraryUrlsRejected: true, disabledStopsWork: true }));
    } finally { await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
