'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { CASE_PREFIX, SNAPSHOT_URL, imageForCase, createMontgomeryRefresh } = require('./montgomery-refresh.cjs');
const sha = input => createHash('sha256').update(input).digest('hex');
async function main() {
    assert.equal(process.env.DATABASE_URL, 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_montgomery_refresh_fixture');
    assert.equal(process.platform, 'linux'); assert.equal(process.arch, 'x64');
    const { Pool } = createRequire('/app/package.json')('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 2000, query_timeout: 4000 });
    const checkedAt = '2026-12-04T00:00:00.000Z', old = '2026-12-03T23:50:00.000Z';
    const photo = Buffer.from('synthetic image bytes');
    const url = id => `${CASE_PREFIX}row-${id}000-abcd.efgh.json`;
    const record = id => ({ animalid: `A00000${id}`, animaltype: 'DOG', intype: 'STRAY',
        crossing: 'Synthetic road, ROCKVILLE MD', url: { url: `http://www.petharbor.com/get_image.asp?res=DETAIL&id=A00000${id}&location=MONT` } });
    try {
        await pool.query(`CREATE SCHEMA stray_dot_photo_v1;
            CREATE TABLE stray_dot_photo_v1.tips(id text PRIMARY KEY,publisher text,dataset text,record_key text,
                payload jsonb,evidence jsonb,visible_until timestamptz,withdrawn_at timestamptz)`);
        const add = async (id, opts = {}) => {
            const candidate = imageForCase(record(id), url(id)); assert(candidate);
            await pool.query('INSERT INTO stray_dot_photo_v1.tips VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
                [id, 'montgomery-md', 'adoptable-strays', candidate.recordKey,
                    { location: { regionCode: opts.region || 'US-MD' } },
                    { originalSha256: opts.different ? sha('different') : sha(photo),
                        sourceEvidence: { status: 'ACTIVE', caseUrl: url(id), checkedAt: old } }, old, opts.withdrawn ? old : null]);
        };
        await add('1'); await add('2', { different: true }); await add('3', { withdrawn: true });
        await add('4', { region: 'US-WA' }); await add('5'); await add('6'); await add('7');
        let enabled = true;
        const request = async (target, options) => {
            assert.equal(options.redirect, 'error');
            if (target === SNAPSHOT_URL) {
                const entry = id => ({ ...record(id), ':id': `row-${id}000.wxyz~ijkl` });
                return Response.json([entry('1'), entry('2'), entry('3'), entry('4'),
                    { ...entry('6'), intype: 'RETURN' }, entry('7'), entry('7')]);
            }
            assert(target.startsWith('https://petharbor.com/get_image.asp?'));
            return new Response(photo);
        };
        const worker = createMontgomeryRefresh({ pool, ready: async () => {}, enabled: () => enabled, request, now: () => checkedAt });
        assert.deepEqual(await worker.refresh(), { examined: 6, refreshed: 1 });
        const state = async id => (await pool.query('SELECT visible_until,evidence FROM stray_dot_photo_v1.tips WHERE id=$1', [id])).rows[0];
        assert.equal((await state('1')).visible_until.toISOString(), '2026-12-04T00:15:00.000Z');
        assert.equal((await state('1')).evidence.sourceEvidence.checkedAt, checkedAt);
        assert.equal((await state('1')).evidence.sourceEvidence.caseUrl, url('1'));
        assert.equal((await state('1')).evidence.sourceEvidence.verifiedCaseUrl, `${CASE_PREFIX}row-1000.wxyz~ijkl.json`);
        for (const id of ['2', '3', '4', '5', '6', '7']) assert.equal((await state(id)).visible_until.toISOString(), old);
        const unavailable = createMontgomeryRefresh({ pool, ready: async () => {}, enabled: () => true,
            request: async () => new Response('', { status: 503 }), now: () => checkedAt });
        await assert.rejects(unavailable.refresh());
        for (const changed of [
            { ...record('1'), intype: 'OWNER SUR' }, { ...record('1'), crossing: 'unknown' },
            { ...record('1'), url: { url: 'http://evil.example/get_image.asp?res=DETAIL&id=A000001&location=MONT' } },
            { ...record('1'), url: { url: 'http://www.petharbor.com/get_image.asp?res=DETAIL&id=A000001&location=MONT&id=A000002' } },
        ]) assert.equal(imageForCase(changed, url('1')), null);
        assert.equal(imageForCase(record('1'), 'https://evil.example/row-1000-abcd.efgh.json'), null);
        enabled = false; assert.equal(await worker.refresh(), undefined);
        console.log(JSON.stringify({ synthetic: true, changedRowIdSameCaseAndPhotoRefreshed: true, originalCaseUrlRetained: true,
            changedImageClosedOutageDuplicateWithdrawnOrWrongRegionNotRefreshed: true, arbitraryUrlsRejected: true, disabledStopsWork: true }));
    } finally { await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
