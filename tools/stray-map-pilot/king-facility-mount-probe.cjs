'use strict';
// Synthetic-only: test the real photo-intake.install entry with a mocked source transport.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const dns = require('node:dns/promises');
const net = require('node:net');
const ciFixture = process.env.STRAY_FACILITY_CI === '1';
if (ciFixture) globalThis.fetch = async () => { throw Error('SYNTHETIC_NETWORK_DISABLED'); };
const { SOURCE } = require('./dot-identity.cjs');
const { CASE_PREFIX, FACILITY_EXACT_LOCATION } = require('./king-county-source.cjs');
const { prepare } = require('./dot-submit.cjs');
const king = require('./king-county-refresh.cjs');
const createKing = king.createKingRefresh;
let fixture, factoryCalls = 0;
king.createKingRefresh = options => {
    factoryCalls++;
    const worker = createKing({ ...options, request: (...args) => fixture.request(...args), now: () => fixture.now() });
    fixture.worker = worker;
    return worker;
};
const intake = require('./photo-intake.cjs');
king.createKingRefresh = createKing;
const DSN = ciFixture ? 'postgresql://postgres:fixture-ci-only@stray-fixture:5432/stray_facility_mount_fixture'
    : 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_facility_mount_fixture';
const BASE = '/external-intake/v1/facility-map';
const BOX = '?west=-123&south=47&east=-122&north=48';
const sha = value => createHash('sha256').update(value).digest('hex');
async function main() {
    assert.equal(process.env.DATABASE_URL, DSN); assert.equal(process.platform, 'linux'); assert.equal(process.arch, 'x64');
    if (ciFixture) {
        assert.equal(process.env.STRAY_SYNTHETIC_NETWORK, 'internal-only-v1');
        assert.ok(require('node:fs').existsSync('/app/package.json'), 'CI fixture package must be mounted at /app');
        for (const key of ['PGHOST','PGHOSTADDR','PGPORT','PGUSER','PGDATABASE','PGSERVICE','PGSERVICEFILE','PGOPTIONS','PGPASSWORD','PGSSLMODE']) assert.equal(process.env[key],undefined);
    }
    const deps = createRequire('/app/package.json');
    const { Pool } = deps('pg'), sharp = deps('sharp');
    const pool = new Pool({ connectionString: DSN, max: 4, connectionTimeoutMillis: 10000, query_timeout: 15000 });
    const apps = [];
    let clock = Date.parse('2026-12-04T00:00:00.000Z'), sourceMode = 'normal';
    const now = () => new Date(clock).toISOString(), tick = () => { clock += 1000; };
    const image = await sharp({ create: { width: 24, height: 24, channels: 3, background: '#557960' } }).jpeg().toBuffer();
    const id = 'photo_' + '1'.repeat(32);
    const row = () => ({ impound_no: 'SYNTH-1', data_source: 'Regional Animal Services of King County',
        record_type: 'FOUND', animal_type: 'Dog', state: 'WA', date_type: 'Received on', date: '2026-11-25T00:00:00.000',
        current_location: FACILITY_EXACT_LOCATION, image: { url: 'https://petharbor.com/get_image.asp?RES=Detail&LOCATION=KING&ID=A000001' },
        link: { url: 'https://petharbor.com/pet.asp?uaid=KING.A000001' }, ':id': 'row-1000_wxyz~ijkl' });
    let records = [row()];
    fixture = { now, request: async (url, options) => {
        assert.equal(options.redirect, 'error');
        if (sourceMode === 'outage') return new Response('', { status: 503 });
        if (url === king.FACILITY_COUNT_URL) return Response.json([{ n: String(records.length) }]);
        if (url === king.FACILITY_SNAPSHOT_URL) return Response.json(records);
        assert.match(url, /^https:\/\/petharbor\.com\/get_image\.asp\?/);
        return new Response(sourceMode === 'changed-photo' ? Buffer.from('synthetic-mismatch') : image);
    }};
    const verifyRead = async request => request.headers.authorization === 'fixture-read'
        ? { ...SOURCE, photoRole: 'read' } : null;
    const verifyWrite = async request => request.headers.authorization === 'fixture-write'
        ? { ...SOURCE, photoRole: 'write', handoff: { id: 'a'.repeat(32) } } : null;
    async function appFor(extra = {}, withRateLimit = false) {
        const app = deps('fastify')(), state = { enabled: false }; apps.push(app);
        if (withRateLimit) {
            app.setErrorHandler((error, _request, reply) => reply.code(error.statusCode ?? 500)
                .send({ error: error.statusCode ? error.message : 'internal_error' }));
            await app.register(deps('@fastify/rate-limit'), { max: 1000, timeWindow: '1 minute' });
        }
        await intake.install(app, { pool, verifyRead, verifyWrite, enabled: () => state.enabled,
            now, nokillRefresh: false, museauxRefresh: false, ...extra });
        await app.ready(); state.enabled = true;
        return { app, state, get: (url, headers) => app.inject({ method: 'GET', url, headers }) };
    }
    try {
        if (ciFixture) {
            const addresses = await dns.lookup('stray-fixture',{all:true});
            const privateIPv4 = value => {
                if (net.isIP(value) !== 4) return false;
                const [a,b] = value.split('.').map(Number);
                return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
            };
            assert.ok(addresses.length > 0 && addresses.every(item => privateIPv4(item.address)));
            const target = (await pool.query(`SELECT current_database() AS db,current_user AS usr,
                current_setting('server_version_num')::int AS version,
                inet_server_addr()::text AS server,inet_client_addr()::text AS client`)).rows[0];
            assert.equal(target.db,'stray_facility_mount_fixture'); assert.equal(target.usr,'postgres');
            assert.ok(target.version >= 170000 && target.version < 180000);
            assert.ok(target.server && addresses.some(item => item.address === target.server.split('/')[0]));
            assert.ok(target.client && privateIPv4(target.client.split('/')[0]));
        }
        await pool.query('CREATE EXTENSION IF NOT EXISTS postgis');
        assert.match((await pool.query('SELECT PostGIS_Version() AS v')).rows[0].v, /^3\./);
        for (const extra of [{}, { facilityMap: false }, { facilityMap: false, kingRefresh: true, kingFacilityProof: false }]) {
            const a = await appFor(extra);
            assert.equal((await a.get(BASE + BOX)).statusCode, 404);
            await a.app.close(); apps.pop();
        }
        for (const extra of [
            { facilityMap: true }, { facilityMap: true, kingRefresh: true },
            { facilityMap: true, kingFacilityProof: true }, { facilityMap: true, kingRefresh: 'true', kingFacilityProof: true },
            { facilityMap: 'true', kingRefresh: true, kingFacilityProof: true }, { facilityMap: null },
            { facilityMap: 1 }, { facilityMap: true, kingRefresh: true, kingFacilityProof: 'true' },
        ]) {
            const app = deps('fastify')(), before = factoryCalls;
            await assert.rejects(intake.install(app, { pool, verifyRead, verifyWrite, enabled: () => false,
                nokillRefresh: false, museauxRefresh: false, ...extra }), /INVALID_FACILITY_(?:MAP|PROOF)_CONFIGURATION/);
            assert.equal(factoryCalls, before); await app.ready();
            assert.equal((await app.inject({ method: 'GET', url: BASE + BOX })).statusCode, 404);
            await app.close();
        }
        const active = await appFor({ facilityMap: true, kingRefresh: true, kingFacilityProof: true });
        assert.ok(fixture.worker);
        assert.equal((await active.get('/external-intake/v1/photo-cards')).statusCode, 200);
        assert.equal((await active.get(BASE + BOX)).statusCode, 503);
        assert.equal((await active.get('/external-intake/v1/photo-status')).statusCode, 403);
        assert.equal((await active.get('/external-intake/v1/photo-status', { authorization: 'fixture-read' })).statusCode, 200);
        assert.equal((await active.get('/external-intake/v1/photo-status', { authorization: 'fixture-write' })).statusCode, 403);
        const readCannotWrite = await active.app.inject({ method: 'POST', url: '/external-intake/v1/photo-tips',
            headers: { authorization: 'fixture-read' } });
        assert.equal(readCannotWrite.statusCode, 403);
        const prepared = prepare(row()); assert(prepared);
        await pool.query(`INSERT INTO stray_dot_photo_v1.tips
            (id,publisher,dataset,record_key,fingerprint,payload,evidence,image,image_hash,submitted_at,visible_until)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, prepared.payload.source.publisherId, prepared.payload.source.datasetId, prepared.key, sha('synthetic'), prepared.payload,
            { originalSha256: sha(image), sourceEvidence: { status: 'ACTIVE', caseUrl: CASE_PREFIX + 'row-1000_abcd~efgh.json', checkedAt: now() } },
            image, sha(image), now(), new Date(clock + 15 * 60000).toISOString()]);
        tick(); assert.deepEqual(await fixture.worker.refresh(), { examined: 1, refreshed: 1 });
        let response = await active.get(BASE + BOX); assert.equal(response.statusCode, 200, response.body);
        assert.equal(response.json().reports[0].id, id);
        assert.equal(response.json().facility.location.precision, 'APPROXIMATE_FACILITY');
        assert.equal(response.json().facility.semantics, 'CURRENT_PUBLIC_FACILITY_NOT_SIGHTING_OR_FOUND_LOCATION');
        assert.doesNotMatch(JSON.stringify(response.json()), /SYNTH-|recordKey|originalSha|verifiedCaseUrl/);
        response = await active.get(BASE + '/photo/' + id); assert.equal(response.statusCode, 200);
        assert.deepEqual(response.rawPayload, image);
        // Once its photo is on Flickr the route hands the browser there, after the same eligibility checks.
        const flickrUrl = 'https://live.staticflickr.com/65535/9001_0a1b2c3d4e_b.jpg';
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_photo_id='9001', flickr_url=$2, flickr_public=true, image=NULL
            WHERE id=$1`, [id, flickrUrl]);
        response = await active.get(BASE + '/photo/' + id); assert.equal(response.statusCode, 302);
        assert.equal(response.headers.location, flickrUrl);
        assert.equal(response.rawPayload.length, 0);
        // An address of another Flickr photo, or a copy whose state is unconfirmed, is not followed either.
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_url='https://live.staticflickr.com/65535/9002_0a1b2c3d4e_b.jpg' WHERE id=$1`, [id]);
        assert.equal((await active.get(BASE + '/photo/' + id)).statusCode, 404, 'another photo\'s address is refused');
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_url=$2, flickr_public=NULL WHERE id=$1`, [id, flickrUrl]);
        assert.equal((await active.get(BASE + '/photo/' + id)).statusCode, 404, 'an unconfirmed copy is not followed');
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_public=false, flickr_url='https://evil.example/x.jpg' WHERE id=$1`, [id]);
        assert.equal((await active.get(BASE + '/photo/' + id)).statusCode, 404, 'a private or unrecognised copy is never sent');
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_photo_id=NULL, flickr_url=NULL, flickr_public=false, image=$2
            WHERE id=$1`, [id, image]);
        assert.equal((await active.get(BASE + '?west=-123&south=47&east=-122&north=48&limit=101')).statusCode, 400);
        assert.equal((await active.get(BASE + '/photo/' + id + '?url=https://example.invalid')).statusCode, 404);
        for (const change of [{ current_location: 'Private home' }, { current_location: 'King County Pet Adoption Center' },
            { date_type: 'Date Found' }, { record_type: 'LOST' }]) {
            records = [{ ...row(), ...change }]; tick(); await fixture.worker.refresh();
            assert.equal((await active.get(BASE + BOX)).json().reports.length, 0);
            assert.equal((await active.get(BASE + '/photo/' + id)).statusCode, 404);
        }
        records = [row()]; sourceMode = 'changed-photo'; tick(); await fixture.worker.refresh();
        assert.equal((await active.get(BASE + BOX)).json().reports.length, 0);
        assert.equal((await active.get(BASE + '/photo/' + id)).statusCode, 404);
        sourceMode = 'outage'; tick(); await assert.rejects(fixture.worker.refresh());
        assert.equal((await active.get(BASE + BOX)).statusCode, 503);
        assert.equal((await active.get(BASE + '/photo/' + id)).statusCode, 404);
        sourceMode = 'normal'; tick(); await fixture.worker.refresh();
        assert.equal((await active.get(BASE + BOX)).json().reports[0].id, id);
        active.state.enabled = false;
        assert.equal((await active.get(BASE + BOX)).statusCode, 404);
        assert.equal((await active.get(BASE + '/photo/' + id)).statusCode, 404);
        active.state.enabled = true;
        await active.app.close(); apps.pop();
        const rollback = await appFor({ facilityMap: false, kingRefresh: false, kingFacilityProof: false });
        assert.equal((await rollback.get(BASE + BOX)).statusCode, 404);
        assert.equal((await rollback.get('/external-intake/v1/photo-cards')).json().cards[0].id, id);
        assert.equal((await rollback.get('/external-intake/v1/photo-media/' + id)).statusCode, 200);
        await rollback.app.close(); apps.pop();
        const withdrawn = await appFor({ facilityMap: true, kingRefresh: true, kingFacilityProof: true });
        await pool.query('UPDATE stray_dot_photo_v1.tips SET withdrawn_at=$1 WHERE id=$2', [now(), id]);
        assert.equal((await withdrawn.get(BASE + BOX)).json().reports.length, 0);
        assert.equal((await withdrawn.get(BASE + '/photo/' + id)).statusCode, 404);
        const receipt = await withdrawn.get('/external-intake/v1/photo-receipts/' + id, { authorization: 'fixture-read' });
        assert.equal(receipt.statusCode, 200); assert.equal(receipt.json().receipt.id, id);
        assert.equal(receipt.json().receipt.status, 'WITHDRAWN');
        await withdrawn.app.close(); apps.pop();
        // Parent error handler and real rate-limit plugin must preserve map HTTP semantics.
        const limited = await appFor({ facilityMap: true, kingRefresh: true, kingFacilityProof: true }, true);
        for (let i = 0; i < 30; i++) assert.equal((await limited.get(BASE)).statusCode, 400);
        assert.equal((await limited.get(BASE)).statusCode, 429);
        await limited.app.close(); apps.pop();
        // Intake remains in its own existing parser-error scope.
        const legacy = await appFor({ facilityMap: false }, true);
        const unsupported = await legacy.app.inject({ method: 'POST', url: '/external-intake/v1/photo-tips',
            headers: { authorization: 'fixture-write', 'content-type': 'application/x-synthetic' }, payload: 'x' });
        assert.equal(unsupported.statusCode, 415);
        const large = await legacy.app.inject({ method: 'POST', url: '/external-intake/v1/photo-tips',
            headers: { authorization: 'fixture-write', 'content-type': 'application/json' }, payload: 'x'.repeat(257) });
        assert.equal(large.statusCode, 413);
        await legacy.app.close(); apps.pop();
        console.log(JSON.stringify({ synthetic: true, realInstallEntry: true, defaultAndExplicitFalse404: true,
            invalidSettingsRejectedBeforeWorkers: true, validFacilityAndPhoto: true, exactSourceChecks: true,
            outageAndWithdrawalHidden: true, disabledAndRollback404: true, legacyReceiptAndMediaPreserved: true, facilityPhotoRedirectsToFlickr: true,
            separateReadWriteBoundary: true, mapBadInput400: true, mapOutage503: true, mapRateLimit429: true,
            legacyParser415And413: true, productionWrites: false }));
    } finally { for (const app of apps) await app.close(); await pool.end(); }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
