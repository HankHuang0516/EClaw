'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { prepareMuseaux, MCP_URL, GEO_URL } = require('./museaux-source.cjs');
const { createMuseauxBatchRefresh } = require('./museaux-batch-refresh.cjs');
const { createMuseauxIndividualRefresh } = require('./museaux-individual-refresh.cjs');
const sha = value => createHash('sha256').update(value).digest('hex');
const idFor = n => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const record = n => ({ id: idFor(n), statut: 'Trouvé', espece: 'Chien', commune: 'Exemple',
    url: `https://missionmuseaux.fr/fiches/${idFor(n)}/contact`,
    photo: `https://missionmuseaux.fr/storage/v1/object/public/photos/importees/${idFor(n)}.webp` });

async function main() {
    const local = 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_museaux_scale_fixture';
    const ci = 'postgresql://postgres:fixture-ci-only@stray-fixture:5432/stray_museaux_scale_fixture';
    assert.ok(process.env.DATABASE_URL === local || (process.env.DATABASE_URL === ci
        && process.env.STRAY_FACILITY_CI === '1' && process.env.STRAY_SYNTHETIC_NETWORK === 'internal-only-v1'));
    assert.equal(process.platform, 'linux'); assert.equal(process.arch, 'x64');
    const { Pool } = createRequire('/app/package.json')('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 2000, query_timeout: 4000 });
    const at = '2026-12-05T00:00:00.000Z', old = '2026-12-04T23:40:00.000Z', image = Buffer.from('synthetic image bytes');
    try {
        await pool.query(`CREATE SCHEMA stray_dot_photo_v1;
            CREATE TABLE stray_dot_photo_v1.tips(id text PRIMARY KEY,publisher text,dataset text,record_key text,
                payload jsonb,evidence jsonb,visible_until timestamptz,withdrawn_at timestamptz)`);
        for (let n = 1; n <= 153; n++) {
            const c = prepareMuseaux(record(n), 'FR-ARA'); assert(c);
            await pool.query('INSERT INTO stray_dot_photo_v1.tips VALUES($1,$2,$3,$4,$5,$6,$7,NULL)',
                [String(n), c.tip.source.publisherId, c.tip.source.datasetId, c.recordKey, c.tip,
                    { originalSha256: sha(image), sourceEvidence: { status: 'ACTIVE', caseUrl: c.caseUrl, photoUrl: c.imageUrl, checkedAt: old } }, old]);
        }
        let waits = 0, simulatedMs = 0, pages = 0, photos = 0, worstCase = false, virtualClock = false;
        const request = async (url, options) => {
            if (virtualClock) simulatedMs += 2000; // bounded network latency for each request
            if (url === MCP_URL) {
                pages++;
                const args = JSON.parse(options.body).params.arguments;
                const base = worstCase
                    ? (args.espece === 'chien' && args.decalage >= 375 ? args.decalage - 375 : 10000 + args.decalage)
                    : (args.espece === 'chien' ? args.decalage : 10000 + args.decalage);
                const listings = Array.from({ length: 25 }, (_, i) => record(base + i + 1));
                return Response.json({ result: { structuredContent: { annonces: listings } } });
            }
            if (url.startsWith(GEO_URL + '?')) return Response.json([{ nom: 'Exemple', codeRegion: '84' }]);
            photos++; return new Response(image);
        };
        const worker = createMuseauxBatchRefresh({ pool, ready: async () => {}, enabled: () => true, request,
            now: () => virtualClock ? new Date(Date.parse(at) + simulatedMs).toISOString() : at,
            wait: async ms => { assert.equal(ms, 4000); waits++; simulatedMs += ms; } });
        const result = await worker.refresh();
        assert.deepEqual(result, { examined: 153, matched: 153, verified: 150, refreshed: 150, sourceCalls: 157 });
        assert.equal(pages, 7); assert.equal(photos, 150); assert.equal(waits, 156); assert.equal(simulatedMs, 624000);
        const count = await pool.query("SELECT count(*)::int AS n FROM stray_dot_photo_v1.tips WHERE visible_until=$1", ['2026-12-05T00:15:00.000Z']);
        assert.equal(count.rows[0].n, 150);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        const nextPass = await worker.refresh();
        assert.equal(nextPass.refreshed, 150);
        const eventual = await pool.query("SELECT count(*)::int AS n FROM stray_dot_photo_v1.tips WHERE visible_until=$1", ['2026-12-05T00:15:00.000Z']);
        assert.equal(eventual.rows[0].n, 153);
        // Three tracked records are not in the provider's 500-offset search
        // window. All pages must be bounded; absence must not be treated as closure.
        await pool.query('UPDATE stray_dot_photo_v1.tips SET visible_until=$1', [old]);
        worstCase = true; waits = 0; simulatedMs = 0; pages = 0; photos = 0;
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        const worst = await worker.refresh();
        assert.deepEqual(worst, { examined: 153, matched: 150, verified: 150, refreshed: 150, sourceCalls: 192 });
        assert.equal(pages, 42); assert.equal(photos, 150); assert.equal(waits, 191); assert.equal(simulatedMs, 764000);
        // The throughput assertions above intentionally freeze time. Advance the
        // actual clock as well as request pacing here so a long pass cannot be
        // mistaken for 150 simultaneously visible cards.
        await pool.query('UPDATE stray_dot_photo_v1.tips SET visible_until=$1', [old]);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        virtualClock = true; waits = 0; simulatedMs = 0; pages = 0; photos = 0;
        const timed = await worker.refresh();
        const end = new Date(Date.parse(at) + simulatedMs).toISOString();
        const active = (await pool.query('SELECT count(*)::int AS n FROM stray_dot_photo_v1.tips WHERE visible_until>$1', [end])).rows[0].n;
        assert.equal(pages, 42); assert.ok(simulatedMs > 900000); assert.ok(timed.refreshed < 150); assert.ok(active < 150);
        const batchTiming = { passSeconds: simulatedMs / 1000, refreshed: timed.refreshed, activeAtFinish: active };
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET visible_until=$1,
            evidence=evidence #- '{sourceEvidence,lastRefreshAttemptAt}'`, [old]);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        waits = 0; simulatedMs = 0;
        const progress = [];
        const individual = createMuseauxIndividualRefresh({ pool, ready: async () => {}, enabled: () => true,
            now: () => new Date(Date.parse(at) + simulatedMs).toISOString(),
            onProgress: counts => progress.push(counts),
            wait: async ms => { assert.equal(ms, 4000); waits++; simulatedMs += ms; },
            request: async (url, options) => {
                simulatedMs += 2000;
                if (url === MCP_URL) {
                    const params = JSON.parse(options.body).params;
                    assert.equal(params.name, 'voir_annonce');
                    return Response.json({ result: { structuredContent: record(Number(params.arguments.annonce.slice(0, 8))) } });
                }
                if (url.startsWith(GEO_URL + '?')) return Response.json([{ nom: 'Exemple', codeRegion: '84' }]);
                return new Response(image);
            } });
        const firstIndividual = await individual.refresh();
        const firstEnd = new Date(Date.parse(at) + simulatedMs).toISOString();
        const firstActive = (await pool.query('SELECT count(*)::int AS n FROM stray_dot_photo_v1.tips WHERE visible_until>$1', [firstEnd])).rows[0].n;
        assert.equal(firstIndividual.refreshed, 60); assert.equal(firstActive, 60); assert.ok(simulatedMs < 900000);
        assert.deepEqual(progress.map(item => item.queried), [10, 20, 30, 40, 50, 60]);
        assert.deepEqual(Object.keys(progress[0]).sort(), ['examined', 'hidden', 'queried', 'refreshed', 'sourceCalls']);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        const secondIndividual = await individual.refresh();
        const secondEnd = new Date(Date.parse(at) + simulatedMs).toISOString();
        const secondActive = (await pool.query('SELECT count(*)::int AS n FROM stray_dot_photo_v1.tips WHERE visible_until>$1', [secondEnd])).rows[0].n;
        const attempted = (await pool.query("SELECT count(*)::int AS n FROM stray_dot_photo_v1.tips WHERE evidence#>>'{sourceEvidence,lastRefreshAttemptAt}' IS NOT NULL")).rows[0].n;
        assert.equal(secondIndividual.refreshed, 60); assert.equal(attempted, 120); assert.ok(secondActive >= 60 && secondActive < 153);
        console.log(JSON.stringify({ synthetic: true, tracked: 153, refreshed: 150, providerCalls: 157,
            simulatedPacingSecondsPerPass: 624, limitPerPass: 150, all153ReachedInTwoPasses: true,
            worstCasePages: 42, worstCasePacingSeconds: 764, frozenClockThroughputOnly: true,
            advancingClockWithTwoSecondRequestLatency: batchTiming,
            individualCandidate: { firstPassActive: firstActive, secondPassActive: secondActive, distinctAttempted: attempted } }));
    } finally { await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
