'use strict';

const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { generateKeyPairSync, sign } = require('node:crypto');
const { install } = require('./photo-intake.cjs');
const { createFlickrPhotos } = require('./photo-flickr.cjs');
const { createFlickrSync } = require('./photo-flickr-sync.cjs');
const { sha } = require('./photo-contract.cjs');
const { prepare } = require('./dot-submit.cjs');
const { prepareMoa } = require('./moa-source.cjs');
const { makeHandoff, deliver } = require('./dot-photo-client.cjs');
const { PHOTO_AUDIENCE, PHOTO_READ_AUDIENCE, ISSUER, REPOSITORY, createSourceVerifier } = require('./dot-identity.cjs');

const DSN = 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_photo_publish_fixture';
const PIN = 'a'.repeat(40), BASE = '/external-intake/v1';
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const plus = (value, key, updated) => ({ ...value, [key]: updated });

async function main() {
    assert.equal(process.env.DATABASE_URL, DSN);
    assert.equal(process.platform, 'linux');
    assert.equal(process.arch, 'x64');
    const dependencies = createRequire('/app/package.json');
    const { Pool } = dependencies('pg'), sharp = dependencies('sharp');
    const { inspectImageUpload } = await import('/app/apps/api/dist/moderation.js');
    const { inspectPhotoSafety } = await import('/app/apps/api/dist/photoSafety.js');
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const keys = async () => [{ ...publicKey.export({ format: 'jwk' }), kid: 'test-only', alg: 'RS256', use: 'sig' }];
    let clock = Date.parse('2026-11-27T00:00:00.000Z'), enabled = true;
    const now = () => new Date(clock).toISOString();
    const pool = new Pool({ connectionString: DSN, max: 2, connectionTimeoutMillis: 2000, query_timeout: 4000, statement_timeout: 3000 });
    const app = dependencies('fastify')();
    const settings = { workflowSha: PIN, now: () => clock, loadKeys: keys };
    const verifyRead = createSourceVerifier({ ...settings, audience: PHOTO_READ_AUDIENCE, photoRole: 'read' });
    const verifyWrite = createSourceVerifier({ ...settings, audience: PHOTO_AUDIENCE, photoRole: 'write' });
    // Synthetic Flickr: records every call; image bytes never come back to the database.
    const OWNER = '12345678@N01';
    let flickrUploads = 0;
    const flickrCalls = [];
    const photoStorage = {
        async putImage({ bytes, mimeType, context }) {
            assert.equal(mimeType, 'image/jpeg');
            assert.equal(context, 'external-lead');
            const metadata = await sharp(bytes).metadata();
            assert.equal(metadata.format, 'jpeg');
            assert.ok(!metadata.exif && !metadata.xmp && !metadata.iptc && !metadata.icc);
            flickrUploads++;
            const id = String(9000 + flickrUploads);
            flickrCalls.push(['upload', id]);
            return { storageProvider: 'flickr', storageKey: id, sourceUrl: `https://www.flickr.com/photos/${OWNER}/${id}` };
        },
        async getPhotoInfo(id) { return { photo: { id, owner: { nsid: OWNER } } }; },
        // A privacy change may give the copy new addresses (Flickr changes the secret); here publishing does, so the
        // card can only show working addresses if they were read again after publishing.
        async publishImage(id) { flickrCalls.push(['publish', id]); secrets.set(id, 'c0ffee' + id.padStart(4, '0')); },
        async hideImage(id) { flickrCalls.push(['hide', id]); },
        async deleteImage(id) { flickrCalls.push(['delete', id]); },
    };
    const secrets = new Map();
    const flickrUrl = (id, suffix) => `https://live.staticflickr.com/65535/${id}_${secrets.get(id) || '0a1b2c3d4e'}${suffix}.jpg`;
    const flickrRest = async (method, params) => {
        assert.equal(method, 'flickr.photos.getSizes');
        return { stat: 'ok', sizes: { size: [
            { label: 'Square', width: 75, height: 75, source: flickrUrl(params.photo_id, '_s'), media: 'photo' },
            { label: 'Thumbnail', width: 100, height: 100, source: flickrUrl(params.photo_id, '_t'), media: 'photo' },
            { label: 'Original', width: 128, height: 128, source: flickrUrl(params.photo_id, '_o'), media: 'photo' },
        ] } };
    };
    const called = (kind, id) => flickrCalls.some(([k, value]) => k === kind && value === id);
    const databaseImages = async () => (await pool.query(`SELECT
        (SELECT count(*) FROM stray_dot_photo_v1.tips WHERE image IS NOT NULL)::int AS tips,
        (SELECT count(*) FROM stray_dot_photo_v1.handoffs WHERE image IS NOT NULL)::int AS handoffs`)).rows[0];
    let runCount = 1000;
    function auth(role, branch = 'dot-photo-read/v1/' + 'a'.repeat(32), attempt = '1', audience = role === 'read' ? PHOTO_READ_AUDIENCE : PHOTO_AUDIENCE) {
        const seconds = Math.floor(clock / 1000);
        const ref = 'refs/heads/' + branch;
        const workflow = role === 'read' ? 'stray-map-dot-photo-read.yml' : 'stray-map-dot-photo-submit.yml';
        const value = encode({ alg: 'RS256', kid: 'test-only' }) + '.' + encode({
            iss: ISSUER, aud: audience, sub: `repo:${REPOSITORY}:ref:${ref}`, repository: REPOSITORY,
            repository_id: '1150444936', repository_owner_id: '96640428', actor_id: '96640428', ref,
            event_name: 'create', runner_environment: 'github-hosted', workflow_ref: `${REPOSITORY}/.github/workflows/${workflow}@${ref}`, workflow_sha: PIN,
            run_id: String(runCount), run_attempt: attempt, iat: seconds - 5, nbf: seconds - 5, exp: seconds + 295,
        });
        return 'Bearer ' + value + '.' + sign('RSA-SHA256', Buffer.from(value), privateKey).toString('base64url');
    }
    try {
        await install(app, { pool, verifyRead, verifyWrite, sharp, inspectImage: inspectImageUpload,
            inspectSafety: inspectPhotoSafety, photoStorage, flickrRest, flickrSync: false, enabled: () => enabled, now });
        await app.ready();
        const sync = createFlickrSync({ pool, ready: async () => {}, now, movePaceMs: 0, cooldownMs: 0,
            flickr: createFlickrPhotos({ storage: photoStorage, rest: flickrRest }) });
        const hit = (method, path, headers, payload) => app.inject({ method, url: BASE + path, headers, payload });
        const get = (path, authorization) => hit('GET', path, authorization ? { authorization } : {});
        async function begin(value) {
            const raw = Buffer.from(JSON.stringify(value)), handoff = makeHandoff(raw);
            const path = '/photo-handoffs/' + handoff.id;
            runCount++;
            const authorization = auth('write', handoff.branch);
            const opened = await hit('POST', path + '/open', { authorization });
            assert.equal(opened.statusCode, 201, opened.body);
            const headers = { 'x-photo-handoff-proof': handoff.proof, 'content-type': 'application/json',
                ...(value.tip && { 'idempotency-key': value.tip.source.recordKey }) };
            return { path, raw, headers, commit: () => hit('POST', path + '/commit', { authorization }),
                stage: () => hit('PUT', path + '/content', headers, raw) };
        }
        async function post(value) {
            const transaction = await begin(value);
            const staged = await transaction.stage();
            return staged.statusCode === 202 ? transaction.commit() : staged;
        }
        const caseBase = 'https://data.kingcounty.gov/resource/azpa-gwmk/';
        const systemRowID = 'row-abcd-efgh.ijkl.json';
        async function fixture(id, color, caseId = id) {
            const lead = prepare({ impound_no: id, data_source: 'Regional Animal Services of King County', state: 'WA',
                record_type: 'FOUND', animal_type: 'Dog', date_type: 'Date Found', date: '2026-11-25T00:00:00.000' });
            const original = await sharp({ create: { width: 128, height: 128, channels: 3, background: color } })
                .withExif({ IFD0: { Artist: 'SYNTHETIC_ONLY' }, IFD3: { GPSLatitudeRef:'N', GPSLatitude:'0/1 0/1 0/1',
                    GPSLongitudeRef:'E', GPSLongitude:'0/1 0/1 0/1' } }).png().toBuffer();
            assert.ok((await sharp(original).metadata()).exif);
            return { tip: lead.payload, sourceEvidence: { status: 'ACTIVE', checkedAt: now(), recordKey: lead.key,
                caseUrl: caseBase + caseId }, photo: {
                content: original.toString('base64'), mime: 'image/png', sha256: sha(original),
                verification: { recordKey: lead.key, originalSha256: sha(original), originalCapture: true,
                    sameAnimalConfirmed: true, animalRecognizable: true, noFacesOrPlates: true, noPersonalData: true, noSensitiveVisualLocation: true },
                rights: { license: 'CC_BY_4_0', credit: 'Synthetic photo author', permissionUrl: 'https://example.invalid/qa-private-proof',
                    creditUrl: 'https://example.invalid/qa-credit', permitsRedaction: true, creditApprovedForPublic: true },
            }};
        }
        const a = await fixture('qa-local-a', '#2C6E4A', systemRowID), b = await fixture('qa-local-b', '#4970A5');
        const c = await fixture('qa-local-c', '#447A58');
        const global = prepareMoa({ animal_id: '12345', animal_subid: 'TEST-12345', animal_kind: '狗', animal_status: 'OPEN',
            animal_foundplace: '臺北市合成地址', album_file: 'https://www.pet.gov.tw/synthetic.jpg' });
        c.tip = global.tip;
        c.sourceEvidence = { status: 'ACTIVE', checkedAt: now(), ...global.sourceEvidence };
        c.photo.verification.recordKey = global.recordKey;
        c.photo.rights = null;
        c.publicDetails = global.publicDetails;
        a.publicDetails = { features: ['BLACK_COAT', 'WHITE_CHEST'], publishCaseLink: true, claimMethod: 'KING_COUNTY_LOST_PET' };
        const invalid = makeHandoff(Buffer.from('{}'));
        const reserved = '/photo-handoffs/' + invalid.id + '/open';
        assert.equal((await get('/photo-status')).statusCode, 403);
        assert.equal((await get('/photo-status', auth('write', invalid.branch))).statusCode, 403);
        assert.equal((await get('/photo-status', auth('read'))).json().publication, 'AUTOMATIC_IF_VERIFIED');
        assert.equal((await hit('POST', reserved, { authorization: auth('read', undefined, '1', PHOTO_AUDIENCE) })).statusCode, 403);
        assert.equal((await hit('POST', reserved, { authorization: auth('write', invalid.branch, '2') })).statusCode, 403);
        assert.equal((await hit('PUT', '/photo-handoffs/' + invalid.id + '/content', {
            'x-photo-handoff-proof': invalid.proof, 'content-type': 'application/json',
        }, '{}')).statusCode, 404);
        for (const [override, reason] of [
            [nowValue => ({ ...a, sourceEvidence: { ...a.sourceEvidence, checkedAt: nowValue }, photo: null }), 'ORIGINAL_IMAGE_BYTES_REQUIRED'],
            [nowValue => ({ ...a, sourceEvidence: { ...a.sourceEvidence, checkedAt: nowValue, status: 'UNKNOWN' } }), 'SOURCE_ACTIVE_PROOF_REQUIRED'],
            [() => plus(a, 'sourceEvidence', plus(a.sourceEvidence, 'checkedAt', new Date(clock - 900000).toISOString())), 'SOURCE_ACTIVE_PROOF_EXPIRED'],
            [nowValue => ({ ...a, sourceEvidence: { ...a.sourceEvidence, checkedAt: nowValue },
                photo: plus(a.photo, 'verification', plus(a.photo.verification, 'sameAnimalConfirmed', false)) }), 'PHOTO_VERIFICATION_REQUIRED'],
            [nowValue => ({ ...a, sourceEvidence: { ...a.sourceEvidence, checkedAt: nowValue },
                photo: plus(a.photo, 'rights', plus(a.photo.rights, 'permitsRedaction', false)) }), 'PHOTO_REPUBLICATION_RIGHTS_REQUIRED'],
        ]) {
            assert.equal((await post(override(now()))).json().error, reason);
            clock += 240001;
        }
        const invalidCaseURLs = [
            a.sourceEvidence.caseUrl.replace('https:', 'http:'),
            a.sourceEvidence.caseUrl.replace('data.kingcounty.gov', 'other.example.org'),
            a.sourceEvidence.caseUrl.replace('data.kingcounty.gov', 'data.kingcounty.gov:8443'),
            a.sourceEvidence.caseUrl.replace('azpa-gwmk', 'other-data'),
            a.sourceEvidence.caseUrl.replace('/resource/', '/RESOURCE/'),
            `${caseBase}nested/${systemRowID}`,
            `${caseBase}row-abcd-efgh.ijk.json`,
            `${caseBase}row-abcd-efgh.ijkl`,
            `${caseBase}row-abcd-efgh%2eijkl.json`,
            `${a.sourceEvidence.caseUrl}?utm_source=qa`,
            `${a.sourceEvidence.caseUrl}?select=id`,
            `${a.sourceEvidence.caseUrl}#qa`,
        ];
        for (const caseUrl of invalidCaseURLs) {
            const rejected = await post({ ...a, sourceEvidence: { ...a.sourceEvidence, caseUrl, checkedAt: now() } });
            assert.equal(rejected.statusCode, 403, caseUrl);
            assert.equal(rejected.json().error, 'SOURCE_ACTIVE_PROOF_REQUIRED', caseUrl);
            clock += 240001;
        }
        const unsafeDetails = [
            { features: ['Call 206-555-0100'] },
            { features: ['BLACK_COAT', 'BLACK_COAT'] },
            { features: ['BLACK_COAT', 'WHITE_COAT', 'BROWN_COAT', 'TAN_COAT', 'GRAY_COAT', 'WHITE_CHEST'] },
            { features: ['__proto__'] },
            { claimMethod: 'https://example.invalid/claim' },
            { publishCaseLink: 'https://example.invalid/case' },
            { description: 'Private messages, addresses and links are excluded' },
            { sourceUrl: 'https://example.invalid/case' },
        ];
        for (const fields of unsafeDetails) {
            const candidate = { ...a, sourceEvidence: { ...a.sourceEvidence, checkedAt: now() },
                publicDetails: { ...a.publicDetails, ...fields } };
            const rejected = await post(candidate);
            assert.equal(rejected.statusCode, 422);
            assert.equal(rejected.json().error, 'INVALID_PHOTO_PUBLIC_DETAILS');
            clock += 240001;
        }
        const unsafeLegacyLink = await post({ ...b, sourceEvidence: { ...b.sourceEvidence, checkedAt: now() }, publicDetails: a.publicDetails });
        assert.equal(unsafeLegacyLink.json().error, 'INVALID_PHOTO_PUBLIC_DETAILS');
        clock += 240001;
        assert.deepEqual((await get('/photo-cards')).json().cards, []);
        a.sourceEvidence.checkedAt = now();
        const aStart = clock;
        let worker;
        const first = await deliver(Buffer.from(JSON.stringify(a)), PIN, {
            clock: () => clock, wait: async () => {},
            createBranch: async (branch, shaToRun) => {
                assert.equal(shaToRun, PIN);
                assert.match(branch, /^dot-photo-submit\/v1\/[a-f0-9]{32}\.[a-f0-9]{64}\.[a-f0-9]{64}$/);
                const id = branch.split('/').at(-1).split('.')[0];
                runCount++;
                const authorization = auth('write', branch);
                worker = { path: '/photo-handoffs/' + id, authorization };
                assert.equal((await hit('POST', worker.path + '/open', { authorization })).statusCode, 201);
                assert.equal((await hit('POST', worker.path + '/commit', { authorization })).statusCode, 409);
            },
            request: async (url, options) => {
                const relative = new URL(url).pathname.slice(BASE.length);
                if (options.method === 'PUT') {
                    const rejected = await hit('PUT', relative, options.headers, Buffer.from('{}'));
                    assert.equal(rejected.json().error, 'PHOTO_HANDOFF_CONTENT_MISMATCH');
                }
                const response = await hit(options.method || 'GET', relative, options.headers, options.body);
                if (options.method === 'PUT' && response.statusCode === 202) {
                    assert.deepEqual((await get('/photo-cards')).json().cards, []);
                    assert.equal(response.json().status, 'CHECKED_PRIVATE');
                    // The private Flickr copy exists before commit; nothing is public yet.
                    assert.ok(called('upload', '9001') && !called('publish', '9001'));
                    assert.deepEqual(await databaseImages(), { tips: 0, handoffs: 0 });
                    const committed = await hit('POST', worker.path + '/commit', { authorization: worker.authorization });
                    assert.equal(committed.statusCode, 201, committed.body);
                    assert.ok(called('publish', '9001'));
                }
                return new Response(response.body, { status: response.statusCode });
            },
        });
        const receipt = first.receipt;
        assert.match(receipt.id, /^photo_[a-f0-9]{32}$/);
        assert.equal(receipt.status, 'PUBLISHED');
        let storedReceipt;
        for (let attempt = 0; attempt < 20; attempt++) {
            storedReceipt = (await get('/photo-receipts/' + receipt.id, auth('read'))).json().receipt;
            if (storedReceipt.photoStorage?.status === 'STORED') break;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.deepEqual(storedReceipt.photoStorage, { provider: 'flickr', status: 'STORED' });
        assert.equal((await get('/photo-stats')).statusCode, 403);
        assert.equal((await get('/photo-stats', auth('write', invalid.branch))).statusCode, 403);
        const firstStats = (await get('/photo-stats', auth('read'))).json();
        assert.equal(firstStats.received, 1);
        assert.equal(firstStats.flickrStored, 1);
        assert.equal((await get('/photo-receipts/' + receipt.id, auth('read'))).json().receipt.id, receipt.id);
        const same = await post(a);
        assert.equal(same.statusCode, 200);
        assert.equal(same.json().receipt.id, receipt.id);
        assert.equal(same.json().receipt.submittedAt, receipt.submittedAt);
        // A replay keeps the first photo and uploads nothing.
        assert.equal(flickrUploads, 1);
        assert.equal(firstStats.flickrPublic, 1);
        assert.equal(firstStats.databaseImages, 0);
        const listing = await get('/photo-cards');
        const card = listing.json().cards[0];
        assert.equal(card.id, receipt.id);
        // The addresses Flickr gave after publishing, not the ones read while the copy was private.
        assert.equal(secrets.get('9001'), 'c0ffee9001');
        assert.deepEqual(card.photo.flickr, { url: flickrUrl('9001', '_t'), thumbnailUrl: flickrUrl('9001', '_t'),
            pageUrl: `https://www.flickr.com/photos/${OWNER}/9001` });
        assert.equal(card.photo.url, `${BASE}/photo-media/${receipt.id}`);
        assert.equal(card.observation.value, '2026-11-25');
        assert.equal(card.observation.precision, 'DATE');
        assert.equal(card.observation.timeZone, 'America/Los_Angeles');
        assert.equal(card.photo.credit, 'Synthetic photo author');
        assert.equal(card.photo.creditUrl, 'https://example.invalid/qa-credit');
        assert.match(card.description, /reported|reports this animal found/);
        assert.doesNotMatch(card.description, /human review/i);
        assert.deepEqual(card.identifyingFeatures, [{ code: 'BLACK_COAT', label: 'Black coat' }, { code: 'WHITE_CHEST', label: 'White chest' }]);
        assert.deepEqual(card.caseStatus, { status: 'ACTIVE', checkedAt: a.sourceEvidence.checkedAt });
        assert.deepEqual(card.source, { label: 'Regional Animal Services of King County',
            credit: 'data provided by permission of King County', url: caseBase + systemRowID });
        assert.deepEqual(card.claim, { label: 'How to reclaim a lost pet', url: 'https://kingcounty.gov/LostAPet' });
        assert.equal(card.location.regionCode, 'US-WA');
        assert.equal(card.location.coordinates, null);
        assert.equal(card.mapMarkerEligible, false);
        assert.ok(!listing.body.includes(a.tip.source.recordKey) && !listing.body.includes('qa-private-proof')
            && !listing.body.includes('qa-local-a'));
        // The old photo address now hands the browser to Flickr instead of sending bytes.
        const media = await get('/photo-media/' + receipt.id);
        assert.equal(media.statusCode, 302);
        assert.equal(media.headers.location, card.photo.flickr.url);
        // Not cached, so a withdrawn or expired photo stops being pointed at once the record changes.
        assert.equal(media.headers['cache-control'], 'no-store');
        assert.equal(media.rawPayload.length, 0);
        clock++;
        const refreshed = await post({ ...a, sourceEvidence: { ...a.sourceEvidence, checkedAt: now() },
            publicDetails: { features: ['BLACK_COAT'], publishCaseLink: false, claimMethod: null } });
        assert.equal(refreshed.statusCode, 200);
        assert.equal(refreshed.json().receipt.id, receipt.id);
        const refreshedCard = (await get('/photo-cards')).json().cards[0];
        assert.deepEqual(refreshedCard.identifyingFeatures, [{ code: 'BLACK_COAT', label: 'Black coat' }]);
        assert.equal(refreshedCard.source.url, null);
        assert.equal(refreshedCard.claim, null);
        clock += 240001;
        b.sourceEvidence.checkedAt = now();
        const second = await post(b);
        assert.equal(second.statusCode, 201, second.body);
        assert.ok(clock - aStart < 3600000);
        const other = second.json().receipt;
        assert.notEqual(receipt.id, other.id);
        const legacyCard = (await get('/photo-cards')).json().cards[0];
        assert.equal(legacyCard.id, other.id);
        assert.equal(legacyCard.source.url, null);
        assert.equal(legacyCard.claim, null);
        assert.deepEqual(legacyCard.identifyingFeatures, []);
        const withdrawn = await post({ withdrawId: other.id });
        assert.equal(withdrawn.json().receipt.status, 'WITHDRAWN');
        assert.equal((await get('/photo-media/' + other.id)).statusCode, 404);
        // The withdrawn record's Flickr copy is deleted on the next sync step, once.
        assert.ok(called('publish', '9002') && !called('delete', '9002'));
        await sync.tick();
        assert.ok(called('delete', '9002'));
        await sync.tick();
        assert.equal(flickrCalls.filter(([kind, value]) => kind === 'delete' && value === '9002').length, 1);
        const retired = (await get('/photo-receipts/' + other.id, auth('read'))).json().receipt;
        assert.deepEqual(retired.photoStorage, { provider: 'flickr', status: 'WITHDRAWN' });
        assert.equal((await post(b)).statusCode, 409);
        assert.equal(flickrUploads, 2);
        clock += 240001;
        // Seed independent synthetic rows in the isolated database to exercise the old capacity boundary.
        await pool.query(`INSERT INTO stray_dot_photo_v1.tips
            (id,publisher,dataset,record_key,fingerprint,payload,evidence,image,image_hash,submitted_at,visible_until,
                flickr_photo_id,flickr_url,flickr_thumbnail_url,flickr_page_url,flickr_public)
            SELECT 'photo_' || md5('fixture-' || g), publisher, dataset, md5('key-' || g) || md5('key2-' || g),
                fingerprint, payload, evidence, image, image_hash, submitted_at, visible_until,
                flickr_photo_id, flickr_url, flickr_thumbnail_url, flickr_page_url, flickr_public
            FROM stray_dot_photo_v1.tips CROSS JOIN generate_series(1,10) AS g WHERE id=$1`, [receipt.id]);
        c.sourceEvidence.checkedAt = now();
        const third = await post(c);
        assert.equal(third.statusCode, 201, third.body);
        assert.equal((await post(c)).json().receipt.id, third.json().receipt.id);
        assert.equal((await get('/photo-receipts/' + third.json().receipt.id, auth('read'))).json().receipt.id, third.json().receipt.id);
        assert.equal((await pool.query('SELECT count(*)::int n FROM stray_dot_photo_v1.tips')).rows[0].n, 13);
        const finalStats = (await get('/photo-stats', auth('read'))).json();
        assert.equal(finalStats.received, 13);
        assert.equal(finalStats.withdrawn, 1);
        const page1 = (await get('/photo-cards')).json();
        assert.equal(page1.cards.length, 10);
        assert.match(page1.nextCursor, /^photo_[a-f0-9]{32}$/);
        const page2 = (await get('/photo-cards?cursor=' + page1.nextCursor)).json();
        assert.equal(page2.cards.length, 2);
        assert.equal(page2.nextCursor, null);
        assert.equal(new Set([...page1.cards, ...page2.cards].map(card => card.id)).size, 12);
        const globalCard = [...page1.cards, ...page2.cards].find(card => card.id === third.json().receipt.id);
        assert.equal(globalCard.locale, 'zh-TW');
        assert.equal(globalCard.location.countryCode, 'TW');
        assert.equal(globalCard.observation.precision, 'UNKNOWN');
        assert.equal(globalCard.source.url, 'https://data.gov.tw/dataset/85903');
        assert.equal(globalCard.source.reference, 'TEST-12345');
        assert.equal(globalCard.claim.url, 'https://www.pet.gov.tw/AnimalApp/AnnounceMent_Announce.aspx');
        assert.ok(!JSON.stringify(globalCard).includes('合成地址'));
        assert.equal(globalCard.photo.license, null);
        assert.equal((await get('/photo-media/' + globalCard.id)).statusCode, 302);
        const globalWithdrawal = await post({ withdrawId: globalCard.id });
        assert.equal(globalWithdrawal.json().receipt.status, 'WITHDRAWN');
        assert.equal((await get('/photo-media/' + globalCard.id)).statusCode, 404);
        assert.equal((await get('/photo-receipts/' + globalCard.id, auth('read'))).json().receipt.status, 'WITHDRAWN');
        assert.equal((await get('/photo-stats', auth('read'))).json().withdrawn, 2);
        assert.equal((await get('/photo-cards?cursor=invalid')).statusCode, 400);
        assert.equal((await get('/photo-cards?offset=10')).statusCode, 400);
        clock = aStart + 3600000;
        assert.equal((await get('/photo-media/' + receipt.id)).statusCode, 404);
        assert.equal((await pool.query('SELECT count(*)::int n FROM stray_dot_photo_v1.tips')).rows[0].n, 13);
        assert.deepEqual((await get('/photo-cards')).json().cards, []);
        const montgomery = structuredClone(c);
        const montgomeryKey = sha('synthetic-montgomery-case');
        montgomery.tip.source = { ...montgomery.tip.source, publisherId: 'montgomery-md', datasetId: 'adoptable-strays', recordKey: montgomeryKey };
        montgomery.tip.location = { countryCode: 'US', regionCode: 'US-MD', sensitivity: 'NONE' };
        montgomery.tip.display = { locale: 'en-US', title: 'Stray dog', description: 'County shelter case.' };
        montgomery.sourceEvidence = { status: 'ACTIVE', checkedAt: now(), recordKey: montgomeryKey,
            caseUrl: 'https://data.montgomerycountymd.gov/resource/e54u-qx42/row-abcd-efgh.ijkl.json' };
        montgomery.photo.verification.recordKey = montgomeryKey;
        montgomery.publicDetails = { features: [], publishCaseLink: false, claimMethod: 'MONTGOMERY_LOST_PET', caseReference: 'A123456' };
        const us = await post(montgomery);
        assert.equal(us.statusCode, 201, us.body);
        const usCard = (await get('/photo-cards')).json().cards[0];
        assert.equal(usCard.source.reference, 'A123456');
        assert.equal(usCard.source.url, null);
        assert.equal(usCard.claim.url, 'https://www3.montgomerycountymd.gov/311/Solutions.aspx?SolutionId=1-ITHFA');
        assert.ok(!JSON.stringify(usCard).includes(montgomeryKey));
        assert.equal((await post({ withdrawId: usCard.id })).json().receipt.status, 'WITHDRAWN');
        const king = await fixture('qa-king-shelter', '#355A73');
        const kingLead = prepare({ impound_no: 'qa-king-shelter', data_source: 'Regional Animal Services of King County',
            record_type: 'FOUND', animal_type: 'Cat', state: 'WA', date_type: 'Received on', date: '2026-11-25T00:00:00.000',
            current_location: 'King County Pet Adoption Center synthetic private location' });
        king.tip = kingLead.payload;
        king.sourceEvidence = { status: 'ACTIVE', checkedAt: now(), recordKey: kingLead.key,
            caseUrl: 'https://data.kingcounty.gov/resource/azpa-gwmk/row-abcd_efgh~ijkl.json' };
        king.photo.verification.recordKey = kingLead.key;
        king.photo.rights = null;
        king.publicDetails = { features: [], publishCaseLink: false, claimMethod: 'KING_COUNTY_LOST_PET' };
        const kingResult = await post(king);
        assert.equal(kingResult.statusCode, 201, kingResult.body);
        const kingCard = (await get('/photo-cards')).json().cards[0];
        assert.equal(kingCard.observation.precision, 'UNKNOWN');
        assert.equal(kingCard.custody.status, 'IN_CARE');
        assert.equal(kingCard.custody.asOf.value, '2026-11-25');
        assert.equal(kingCard.claim.url, 'https://kingcounty.gov/LostAPet');
        assert.ok(!JSON.stringify(kingCard).includes('synthetic private location'));
        assert.equal((await post({ withdrawId: kingCard.id })).json().receipt.status, 'WITHDRAWN');
        assert.equal(flickrUploads, 5);
        assert.deepEqual(await databaseImages(), { tips: 0, handoffs: 0 });
        // Without Flickr a new photo is refused instead of being kept in the database.
        const bare = dependencies('fastify')();
        await install(bare, { pool, verifyRead, verifyWrite, sharp, inspectImage: inspectImageUpload,
            inspectSafety: inspectPhotoSafety, photoStorage: null, enabled: () => enabled, now });
        await bare.ready();
        try {
            const lone = await fixture('qa-no-flickr', '#5A4A3A');
            lone.sourceEvidence.checkedAt = now();
            const raw = Buffer.from(JSON.stringify(lone)), handoff = makeHandoff(raw);
            runCount++;
            const authorization = auth('write', handoff.branch);
            const path = BASE + '/photo-handoffs/' + handoff.id;
            assert.equal((await bare.inject({ method: 'POST', url: path + '/open', headers: { authorization } })).statusCode, 201);
            const refused = await bare.inject({ method: 'PUT', url: path + '/content', payload: raw, headers: {
                'x-photo-handoff-proof': handoff.proof, 'content-type': 'application/json', 'idempotency-key': lone.tip.source.recordKey } });
            assert.equal(refused.statusCode, 503, refused.body);
            assert.equal(refused.json().error, 'PHOTO_STORAGE_UNAVAILABLE');
            assert.equal((await bare.inject({ method: 'GET', url: BASE + '/photo-status', headers: { authorization: auth('read') } }))
                .json().photoStorage, 'UNAVAILABLE');
        } finally { await bare.close(); }
        assert.equal(flickrUploads, 5);
        assert.deepEqual(await databaseImages(), { tips: 0, handoffs: 0 });
        assert.equal((await get('/photo-status', auth('read'))).json().photoStorage, 'FLICKR_ONLY');
        enabled = false;
        assert.equal((await get('/photo-cards')).statusCode, 503);
        console.log(JSON.stringify({ synthetic: true, receipts: [receipt, other].map(row => 'masked-' + sha(row.id).slice(0, 12)),
            cases: 2, autoPublished: true, noHumanReview: true, sameReceipt: true, expiryHidden: true,
            withdrawnHidden: true, unauthorizedDenied: true, metadataRemoved: true, bundledSafetyModelRan: true,
            readCannotWrite: true, restartedJobDenied: true, privateStagingBeforeCommit: true, exactBodyBinding: true,
            socrataSystemRowIdAccepted: true, legacyCaseUrlAccepted: true, invalidCaseURLsRejected: invalidCaseURLs.length,
            enrichedSingleCard: true, updatedDetailsKeptReceipt: true, unsafePublicDetailsRejected: unsafeDetails.length + 1,
            twoDifferentCasesWithinHour: true, acceptsBeyondTen: true, paginatedVisibleCards: 12,
            globalCaseAccepted: true, globalReplaySameReceipt: true, globalLocalePreserved: true, globalWithdrawalHidden: true,
            flickrOnlyStorage: true, noDatabaseImages: true, mediaRedirectsToFlickr: true, replayDidNotUpload: true,
            withdrawnDeletedOnFlickr: true, refusedWithoutFlickr: true, scopedAggregateCounts: true,
            montgomeryClaimCard: true, kingShelterCustodyCard: true }));
    } finally { await app.close(); await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
