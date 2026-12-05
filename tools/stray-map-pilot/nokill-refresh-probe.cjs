'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { prepareNoKill, MCP_URL } = require('./nokill-source.cjs');
const { createNoKillRefresh } = require('./nokill-refresh.cjs');
const sha = value => createHash('sha256').update(value).digest('hex');

async function main() {
    assert.equal(process.env.DATABASE_URL, 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_nokill_refresh_fixture');
    assert.equal(process.platform, 'linux'); assert.equal(process.arch, 'x64');
    const { Pool } = createRequire('/app/package.json')('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 2000, query_timeout: 4000 });
    const at = '2026-12-04T00:00:00.000Z', future = '2026-12-04T00:03:00.000Z', old = '2026-12-03T23:50:00.000Z';
    const picture = Buffer.from('synthetic picture bytes');
    const record = id => ({ id, section: 'found', species: 'dog', country: 'US', state: 'WA',
        url: `https://www.nokillnetwork.org/lostandfound/washington/seattle/dog-example-${id}`,
        photos: [`https://media.nokillnetwork.org/listings/lost_found/${id}/1-aabbccdd.webp`] });
    try {
        await pool.query(`CREATE SCHEMA stray_dot_photo_v1;
            CREATE TABLE stray_dot_photo_v1.tips(id text PRIMARY KEY,publisher text,dataset text,record_key text,
                payload jsonb,evidence jsonb,visible_until timestamptz,withdrawn_at timestamptz)`);
        for (let id = 1; id <= 6; id++) {
            const c = prepareNoKill(record(id)); assert(c);
            await pool.query('INSERT INTO stray_dot_photo_v1.tips VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
                [String(id), c.tip.source.publisherId, c.tip.source.datasetId, c.recordKey, c.tip,
                    { originalSha256: id === 3 ? sha('changed') : sha(picture), sourceEvidence:
                        { status: 'ACTIVE', caseUrl: c.caseUrl, photoUrl: c.imageUrl, checkedAt: old } },
                    id === 5 ? old : future, id === 4 ? old : null]);
        }
        const request = async (url, options) => {
            assert.equal(options.redirect, 'error');
            if (url === MCP_URL) {
                const id = JSON.parse(options.body).params.arguments.id;
                if (id === 2) return Response.json({ result: { structuredContent: { error: 'No live pet with that id. Removed.' } } });
                if (id === 6) return new Response('', { status: 503 });
                return Response.json({ result: { structuredContent: record(id) } });
            }
            assert.match(url, /^https:\/\/media\.nokillnetwork\.org\/listings\/lost_found\//);
            return new Response(picture);
        };
        const worker = createNoKillRefresh({ pool, ready: async () => {}, enabled: () => true,
            request, now: () => at, wait: async () => {} });
        assert.deepEqual(await worker.refresh(), { examined: 4, queried: 4, refreshed: 1, hidden: 1 });
        const state = async id => (await pool.query('SELECT visible_until,evidence FROM stray_dot_photo_v1.tips WHERE id=$1', [String(id)])).rows[0];
        assert.equal((await state(1)).visible_until.toISOString(), '2026-12-04T00:15:00.000Z');
        assert.equal((await state(1)).evidence.sourceEvidence.checkedAt, at);
        assert.equal((await state(2)).visible_until.toISOString(), at);
        for (const id of [3, 4, 6]) assert.equal((await state(id)).visible_until.toISOString(), future);
        assert.equal((await state(5)).visible_until.toISOString(), old);
        assert.deepEqual(await worker.refresh(), { examined: 3, queried: 3, refreshed: 1, hidden: 0 });
        console.log(JSON.stringify({ synthetic: true, refreshedMatchingLiveSource: true, removedSourceHidden: true,
            outageChangedPhotoWithdrawnAndExpiredNotExtended: true, sourceRateBounded: true }));
    } finally { await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
