'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { prepareMuseaux, MCP_URL, GEO_URL } = require('./museaux-source.cjs');
const { createMuseauxRefresh } = require('./museaux-refresh.cjs');
const sha = value => createHash('sha256').update(value).digest('hex');

async function main() {
    assert.equal(process.env.DATABASE_URL, 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_museaux_refresh_fixture');
    assert.equal(process.platform, 'linux'); assert.equal(process.arch, 'x64');
    const { Pool } = createRequire('/app/package.json')('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 2000, query_timeout: 4000 });
    const at = '2026-12-04T00:00:00.000Z', future = '2026-12-04T00:03:00.000Z', old = '2026-12-03T23:50:00.000Z';
    const picture = Buffer.from('synthetic picture bytes');
    const idFor = n => `${String(n).padStart(8, '0')}-2222-4333-8444-555555555555`;
    const record = n => ({ id: idFor(n), statut: 'Trouvé', espece: 'Chien', commune: 'Exemple',
        url: `https://missionmuseaux.fr/fiches/${idFor(n)}/contact`,
        photo: `https://missionmuseaux.fr/storage/v1/object/public/photos/importees/${idFor(n)}.webp` });
    try {
        await pool.query(`CREATE SCHEMA stray_dot_photo_v1;
            CREATE TABLE stray_dot_photo_v1.tips(id text PRIMARY KEY,publisher text,dataset text,record_key text,
                payload jsonb,evidence jsonb,visible_until timestamptz,withdrawn_at timestamptz)`);
        for (let n = 1; n <= 6; n++) {
            const c = prepareMuseaux(record(n), 'FR-ARA'); assert(c);
            await pool.query('INSERT INTO stray_dot_photo_v1.tips VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
                [String(n), c.tip.source.publisherId, c.tip.source.datasetId, c.recordKey, c.tip,
                    { originalSha256: n === 3 ? sha('changed') : sha(picture), sourceEvidence:
                        { status: 'ACTIVE', caseUrl: c.caseUrl, photoUrl: c.imageUrl, checkedAt: old } },
                    n === 5 ? old : future, n === 4 ? old : null]);
        }
        const request = async (url, options) => {
            assert.equal(options.redirect, 'error');
            if (url === MCP_URL) {
                const n = Number(JSON.parse(options.body).params.arguments.annonce.slice(0, 8));
                if (n === 2) return Response.json({ result: { content: [{ type: 'text', text: "Cette annonce n'existe pas ou n'est plus publique." }] } });
                if (n === 6) return new Response('', { status: 503 });
                return Response.json({ result: { structuredContent: record(n) } });
            }
            if (url.startsWith(GEO_URL + '?')) return Response.json([{ nom: 'Exemple', codeRegion: '84' }]);
            assert.match(url, /^https:\/\/missionmuseaux\.fr\/storage\/v1\/object\/public\/photos\/importees\//);
            return new Response(picture);
        };
        const worker = createMuseauxRefresh({ pool, ready: async () => {}, enabled: () => true,
            request, now: () => at, wait: async () => {} });
        assert.deepEqual(await worker.refresh(), { examined: 4, queried: 4, refreshed: 1, hidden: 1 });
        const state = async n => (await pool.query('SELECT visible_until,evidence FROM stray_dot_photo_v1.tips WHERE id=$1', [String(n)])).rows[0];
        assert.equal((await state(1)).visible_until.toISOString(), '2026-12-04T00:15:00.000Z');
        assert.equal((await state(1)).evidence.sourceEvidence.checkedAt, at);
        assert.equal((await state(2)).visible_until.toISOString(), at);
        for (const n of [3, 4, 6]) assert.equal((await state(n)).visible_until.toISOString(), future);
        assert.equal((await state(5)).visible_until.toISOString(), old);
        assert.deepEqual(await worker.refresh(), { examined: 3, queried: 3, refreshed: 1, hidden: 0 });
        console.log(JSON.stringify({ synthetic: true, liveSourceAndOfficialRegionRefreshed: true, removedSourceHidden: true,
            outageChangedPhotoWithdrawnAndExpiredNotExtended: true }));
    } finally { await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
