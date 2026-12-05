'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { prepareMuseaux, MCP_URL, GEO_URL } = require('./museaux-source.cjs');
const { createMuseauxBatchRefresh } = require('./museaux-batch-refresh.cjs');
const { createMuseauxIndividualRefresh } = require('./museaux-individual-refresh.cjs');
const sha = value => createHash('sha256').update(value).digest('hex');
const idFor = n => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const record = (n, overrides = {}) => ({ id: idFor(n), statut: 'Trouvé', espece: 'Chien', commune: 'Exemple',
    url: `https://missionmuseaux.fr/fiches/${idFor(n)}/contact`,
    photo: `https://missionmuseaux.fr/storage/v1/object/public/photos/importees/${idFor(n)}.webp`, ...overrides });

async function main() {
    const local = 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_museaux_batch_fixture';
    const ci = 'postgresql://postgres:fixture-ci-only@stray-fixture:5432/stray_museaux_batch_fixture';
    assert.ok(process.env.DATABASE_URL === local || (process.env.DATABASE_URL === ci
        && process.env.STRAY_FACILITY_CI === '1' && process.env.STRAY_SYNTHETIC_NETWORK === 'internal-only-v1'));
    assert.equal(process.platform, 'linux'); assert.equal(process.arch, 'x64');
    const { Pool } = createRequire('/app/package.json')('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 2000, query_timeout: 4000 });
    const at = '2026-12-05T00:00:00.000Z', old = '2026-12-04T23:40:00.000Z';
    const image = Buffer.from('synthetic image bytes');
    try {
        await pool.query(`CREATE SCHEMA stray_dot_photo_v1;
            CREATE TABLE stray_dot_photo_v1.tips(id text PRIMARY KEY,publisher text,dataset text,record_key text,
                payload jsonb,evidence jsonb,visible_until timestamptz,withdrawn_at timestamptz)`);
        for (let n = 1; n <= 8; n++) {
            const c = prepareMuseaux(record(n), 'FR-ARA'); assert(c);
            await pool.query('INSERT INTO stray_dot_photo_v1.tips VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
                [String(n), c.tip.source.publisherId, c.tip.source.datasetId, c.recordKey, c.tip,
                    { originalSha256: sha(image), sourceEvidence: { status: 'ACTIVE', caseUrl: c.caseUrl, photoUrl: c.imageUrl, checkedAt: old } },
                    old, n === 4 ? old : null]);
        }
        let calls = 0, waits = [], enabled = true;
        const request = async (url, options) => {
            assert.equal(options.redirect, 'error');
            if (url === MCP_URL) {
                calls++;
                const args = JSON.parse(options.body).params.arguments;
                assert.equal(args.statut, 'trouve'); assert.equal(args.limite, 25); assert.equal(args.decalage, 0);
                const listings = args.espece === 'chien' ? [record(1), record(2, { photo: record(4).photo }),
                    record(3), record(4), record(6, { commune: 'Doubleville' }), record(7, { statut: 'Perdu' }), record(8), record(8)] : [];
                return Response.json({ result: { structuredContent: { annonces: listings } } });
            }
            if (url.startsWith(GEO_URL + '?')) {
                return Response.json(url.includes('Doubleville') ? [{ nom: 'Doubleville', codeRegion: '84' }, { nom: 'Doubleville', codeRegion: '11' }]
                    : [{ nom: 'Exemple', codeRegion: '84' }]);
            }
            calls++;
            assert.match(url, /^https:\/\/missionmuseaux\.fr\/storage\/v1\/object\/public\/photos\/importees\//);
            return new Response(url.includes(idFor(3)) ? 'changed image bytes' : image);
        };
        const worker = createMuseauxBatchRefresh({ pool, ready: async () => {}, enabled: () => enabled,
            request, now: () => at, wait: async ms => { waits.push(ms); } });
        const result = await worker.refresh();
        assert.deepEqual(result, { examined: 7, matched: 5, verified: 2, refreshed: 1, sourceCalls: 4 });
        assert.equal(calls, 4); assert.deepEqual(waits, [4000, 4000, 4000]);
        const state = async n => (await pool.query('SELECT visible_until,evidence FROM stray_dot_photo_v1.tips WHERE id=$1', [String(n)])).rows[0];
        assert.equal((await state(1)).visible_until.toISOString(), '2026-12-05T00:15:00.000Z');
        assert.equal((await state(1)).evidence.sourceEvidence.checkedAt, at);
        for (const n of [2, 3, 4, 5, 6, 7, 8]) assert.equal((await state(n)).visible_until.toISOString(), old);
        const coolCalls = calls; assert.equal(await worker.refresh(), undefined); assert.equal(calls, coolCalls);
        await pool.query('DELETE FROM stray_dot_photo_v1.museaux_batch_lease');
        const otherOwner = '11111111-1111-4111-8111-111111111111';
        await pool.query(`INSERT INTO stray_dot_photo_v1.museaux_batch_lease VALUES ('MUSEAUX_BATCH_V1',$1,clock_timestamp() + interval '1 minute')`, [otherOwner]);
        const before = calls; assert.equal(await worker.refresh(), undefined); assert.equal(calls, before);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        assert.equal((await worker.refresh()).refreshed, 1);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        let hijacked = false;
        const lostLease = createMuseauxBatchRefresh({ pool, ready: async () => {}, enabled: () => true, now: () => at, wait: async () => {},
            request: async () => {
                if (!hijacked) {
                    hijacked = true;
                    await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET owner=$1", [otherOwner]);
                }
                return Response.json({ result: { structuredContent: { annonces: [record(1)] } } });
            } });
        await assert.rejects(lostLease.refresh(), /SOURCE_LEASE_LOST/);
        assert.equal((await pool.query('SELECT owner FROM stray_dot_photo_v1.museaux_batch_lease')).rows[0].owner, otherOwner);
        await pool.query('DELETE FROM stray_dot_photo_v1.museaux_batch_lease');
        const limited = createMuseauxBatchRefresh({ pool, ready: async () => {}, enabled: () => true,
            request: async () => new Response('', { status: 429 }), now: () => at, wait: async () => {} });
        await assert.rejects(limited.refresh(), /SOURCE_RATE_LIMITED/);
        assert.equal((await state(1)).visible_until.toISOString(), '2026-12-05T00:15:00.000Z');
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        let limitedPhotoCalls = 0;
        const limitedPhoto = createMuseauxBatchRefresh({ pool, ready: async () => {}, enabled: () => true, now: () => at, wait: async () => {},
            request: async (url, options) => {
                if (url === MCP_URL) {
                    const args = JSON.parse(options.body).params.arguments;
                    return Response.json({ result: { structuredContent: { annonces: args.espece === 'chien' ? [record(1), record(3)] : [] } } });
                }
                if (url.startsWith(GEO_URL + '?')) return Response.json([{ nom: 'Exemple', codeRegion: '84' }]);
                limitedPhotoCalls++; return new Response('', { status: 429 });
            } });
        await assert.rejects(limitedPhoto.refresh(), /SOURCE_RATE_LIMITED/);
        assert.equal(limitedPhotoCalls, 1);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        let clock = at, imageAt = '2026-12-05T00:10:00.000Z';
        const aged = createMuseauxBatchRefresh({ pool, ready: async () => {}, enabled: () => true, now: () => clock, wait: async () => {},
            request: async (url, options) => {
                if (url === MCP_URL) {
                    const args = JSON.parse(options.body).params.arguments;
                    return Response.json({ result: { structuredContent: { annonces: args.espece === 'chien' ? [record(1)] : [] } } });
                }
                if (url.startsWith(GEO_URL + '?')) return Response.json([{ nom: 'Exemple', codeRegion: '84' }]);
                clock = imageAt; return new Response(image);
            } });
        await pool.query('UPDATE stray_dot_photo_v1.tips SET visible_until=$1 WHERE id=$2', [old, '1']);
        assert.equal((await aged.refresh()).refreshed, 1);
        assert.equal((await state(1)).visible_until.toISOString(), '2026-12-05T00:15:00.000Z');
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        await pool.query('UPDATE stray_dot_photo_v1.tips SET visible_until=$1 WHERE id=$2', [old, '1']);
        clock = at; imageAt = '2026-12-05T00:15:00.000Z';
        assert.equal((await aged.refresh()).refreshed, 0);
        assert.equal((await state(1)).visible_until.toISOString(), old);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET visible_until=$1,
            evidence=evidence #- '{sourceEvidence,lastRefreshAttemptAt}'`, [old]);
        await pool.query('UPDATE stray_dot_photo_v1.tips SET visible_until=$1 WHERE id=$2', ['2026-12-05T00:02:00.000Z', '5']);
        let individualWaits = 0;
        const individual = createMuseauxIndividualRefresh({ pool, ready: async () => {}, enabled: () => true, now: () => at,
            wait: async ms => { assert.equal(ms, 4000); individualWaits++; },
            request: async (url, options) => {
                if (url === MCP_URL) {
                    const args = JSON.parse(options.body).params.arguments, n = Number(args.annonce.slice(0, 8));
                    if (n === 5) return Response.json({ result: { content: [{ type: 'text', text: "Cette annonce n'existe pas ou n'est plus publique." }] } });
                    return Response.json({ result: { structuredContent: record(n, n === 6 ? { commune: 'Doubleville' } : n === 7 ? { statut: 'Perdu' } : {}) } });
                }
                if (url.startsWith(GEO_URL + '?')) return Response.json(url.includes('Doubleville')
                    ? [{ nom: 'Doubleville', codeRegion: '84' }, { nom: 'Doubleville', codeRegion: '11' }]
                    : [{ nom: 'Exemple', codeRegion: '84' }]);
                return new Response(url.includes(idFor(3)) ? 'changed image bytes' : image);
            } });
        const individualResult = await individual.refresh();
        assert.deepEqual(individualResult, { examined: 7, queried: 7, refreshed: 3, hidden: 1, sourceCalls: 11 });
        assert.equal(individualWaits, 10);
        for (const n of [1, 2, 8]) assert.equal((await state(n)).visible_until.toISOString(), '2026-12-05T00:15:00.000Z');
        for (const n of [3, 4, 6, 7]) assert.equal((await state(n)).visible_until.toISOString(), old);
        assert.equal((await state(5)).visible_until.toISOString(), at);
        assert.equal((await state(5)).evidence.sourceEvidence.lastRefreshAttemptAt, at);
        // The shared cooldown also protects a different implementation.
        const beforeCrossWorker = calls; assert.equal(await worker.refresh(), undefined); assert.equal(calls, beforeCrossWorker);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        let individualLimitedCalls = 0;
        const individualLimited = createMuseauxIndividualRefresh({ pool, ready: async () => {}, enabled: () => true, now: () => at,
            wait: async () => {}, request: async () => { individualLimitedCalls++; return new Response('', { status: 429 }); } });
        await assert.rejects(individualLimited.refresh(), /SOURCE_RATE_LIMITED/);
        assert.equal(individualLimitedCalls, 1);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET visible_until=$1,
            evidence=evidence #- '{sourceEvidence,lastRefreshAttemptAt}'`, [old]);
        const withdrawalRace = createMuseauxIndividualRefresh({ pool, ready: async () => {}, enabled: () => true, now: () => at,
            wait: async () => {}, request: async (url, options) => {
                if (url === MCP_URL) {
                    const n = Number(JSON.parse(options.body).params.arguments.annonce.slice(0, 8));
                    return Response.json({ result: { structuredContent: record(n) } });
                }
                if (url.startsWith(GEO_URL + '?')) return Response.json([{ nom: 'Exemple', codeRegion: '84' }]);
                if (url.includes(idFor(1))) await pool.query('UPDATE stray_dot_photo_v1.tips SET withdrawn_at=$1 WHERE id=$2', [at, '1']);
                return new Response(image);
            } });
        await withdrawalRace.refresh();
        assert.equal((await state(1)).visible_until.toISOString(), old);
        assert.ok((await pool.query('SELECT withdrawn_at FROM stray_dot_photo_v1.tips WHERE id=$1', ['1'])).rows[0].withdrawn_at);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        await pool.query('UPDATE stray_dot_photo_v1.tips SET withdrawn_at=NULL,visible_until=$1 WHERE id=$2', [old, '1']);
        const newer = '2026-12-05T00:10:00.000Z', newerExpiry = '2026-12-05T00:25:00.000Z';
        async function storeNewerEvidence() {
            await pool.query(`UPDATE stray_dot_photo_v1.tips SET visible_until=$1,
                evidence=jsonb_set(evidence,'{sourceEvidence,checkedAt}',to_jsonb($2::text)) WHERE id=$3`, [newerExpiry, newer, '1']);
        }
        const newerReplayRace = createMuseauxIndividualRefresh({ pool, ready: async () => {}, enabled: () => true, now: () => at,
            wait: async () => {}, request: async (url, options) => {
                if (url === MCP_URL) {
                    const n = Number(JSON.parse(options.body).params.arguments.annonce.slice(0, 8));
                    if (n === 1) await storeNewerEvidence();
                    return Response.json({ result: { structuredContent: record(n) } });
                }
                if (url.startsWith(GEO_URL + '?')) return Response.json([{ nom: 'Exemple', codeRegion: '84' }]);
                return new Response(image);
            } });
        await newerReplayRace.refresh();
        assert.equal((await state(1)).evidence.sourceEvidence.checkedAt, newer);
        assert.equal((await state(1)).visible_until.toISOString(), newerExpiry);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        const staleMissingRace = createMuseauxIndividualRefresh({ pool, ready: async () => {}, enabled: () => true, now: () => at,
            wait: async () => {}, request: async (url, options) => {
                if (url === MCP_URL) {
                    const n = Number(JSON.parse(options.body).params.arguments.annonce.slice(0, 8));
                    if (n === 1) {
                        await storeNewerEvidence();
                        return Response.json({ result: { content: [{ type: 'text', text: "Cette annonce n'existe pas ou n'est plus publique." }] } });
                    }
                    return Response.json({ result: { structuredContent: record(n) } });
                }
                if (url.startsWith(GEO_URL + '?')) return Response.json([{ nom: 'Exemple', codeRegion: '84' }]);
                return new Response(image);
            } });
        await staleMissingRace.refresh();
        assert.equal((await state(1)).evidence.sourceEvidence.checkedAt, newer);
        assert.equal((await state(1)).visible_until.toISOString(), newerExpiry);
        await pool.query("UPDATE stray_dot_photo_v1.museaux_batch_lease SET expires_at=clock_timestamp()-interval '1 second'");
        let releaseWait, enteredWait;
        const waitEntered = new Promise(resolve => { enteredWait = resolve; });
        const waitGate = new Promise(resolve => { releaseWait = resolve; });
        let runningEnabled = true;
        const nonblocking = createMuseauxBatchRefresh({ pool, ready: async () => {}, enabled: () => runningEnabled, now: () => at,
            wait: async () => { enteredWait(); await waitGate; },
            request: async () => Response.json({ result: { structuredContent: { annonces: [record(1)] } } }) });
        const runningPass = nonblocking.refresh();
        await waitEntered;
        const backends = await Promise.all([pool.query('SELECT pg_backend_pid() AS id, pg_sleep(0.1)'),
            pool.query('SELECT pg_backend_pid() AS id, pg_sleep(0.1)')]);
        assert.equal(new Set(backends.map(result => result.rows[0].id)).size, 2);
        runningEnabled = false; releaseWait();
        await assert.rejects(runningPass, /SOURCE_DISABLED/);
        enabled = false; assert.equal(await worker.refresh(), undefined);
        console.log(JSON.stringify({ synthetic: true, batchPositiveMatchOnly: true, expiredPositiveRestored: true,
            changedPhotoBytesRegionOrStatusNotExtended: true, absentDuplicateWithdrawnNotExtended: true,
            pacedEverySourceRequest: true, sharedCooldownBetweenPasses: true, leasePreventsOverlap: true, expiredLeaseCanRecover: true,
            stolenLeaseStopsWork: true, rateLimitStopsWork: true, freshnessBoundToSearch: true, individualRecoverySafety: true,
            individualRateLimitAndWithdrawalRace: true, newerReplayWinsOverStaleLookup: true,
            twoPoolConnectionsAvailableDuringWait: true, disabledStopsWork: true }));
    } finally { await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
