'use strict';

const { randomUUID } = require('node:crypto');
const { LIMITS, KINDS, REPORT_TYPES, parseBody } = require('../stray-map-intake/contract');
const { SOURCE } = require('./dot-identity.cjs');
const { BODY_LIMIT, IDENTIFYING_FEATURES, OFFICIAL_CLAIM_METHOD, TAIWAN_CLAIM_METHOD, MONTGOMERY_CLAIM_METHOD, validPublicDetails, validatePhotoSubmission, sha } = require('./photo-contract.cjs');
const { PilotError } = require('./store.cjs');
const { HANDOFF_ID, SECRET, proofMatches, contentMatches, matchesWorker, createHandoffs } = require('./photo-handoff.cjs');
const { createFlickrPhotos, validLocation, isStaticUrlOf } = require('./photo-flickr.cjs');
const { createFlickrSync } = require('./photo-flickr-sync.cjs');
const { createMoaRefresh } = require('./moa-refresh.cjs');
const { createMontgomeryRefresh } = require('./montgomery-refresh.cjs');
const { createKingRefresh } = require('./king-county-refresh.cjs');
const { createNoKillRefresh } = require('./nokill-refresh.cjs');
const { createMuseauxRefresh } = require('./museaux-refresh.cjs');

const PREFIX = '/external-intake/v1';
const ID = /^photo_[a-f0-9]{32}$/;
const CARD_QUERY_KEYS = new Set(['cursor', 'limit', 'country', 'region', 'kind', 'type']);
function cardQuery(query) {
    if (Object.keys(query).some(key => !CARD_QUERY_KEYS.has(key) || typeof query[key] !== 'string')) throw new PilotError('INVALID_QUERY', 400);
    const { cursor, limit, country, region, kind, type } = query;
    if ((cursor !== undefined && !ID.test(cursor))
        || (limit !== undefined && (!/^[1-9][0-9]{0,2}$/.test(limit) || Number(limit) > 200))
        || (country !== undefined && !/^[A-Z]{2}$/.test(country))
        || (region !== undefined && !/^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(region))
        || (country !== undefined && region !== undefined && !region.startsWith(country + '-'))
        || (kind !== undefined && !KINDS.includes(kind)) || (type !== undefined && !REPORT_TYPES.includes(type))) {
        throw new PilotError('INVALID_QUERY', 400);
    }
    return { cursor: cursor ?? null, limit: limit === undefined ? 10 : Number(limit), country: country ?? null,
        region: region ?? null, kind: kind ?? null, type: type ?? null };
}
const LICENSE_URLS = {
    CC_BY_4_0: 'https://creativecommons.org/licenses/by/4.0/',
    CC0_1_0: 'https://creativecommons.org/publicdomain/zero/1.0/',
};
const PUBLIC_CASE_CREDIT = 'data provided by permission of King County';
const CLAIM_URL = 'https://kingcounty.gov/LostAPet';
const TAIWAN_CLAIM_URL = 'https://www.pet.gov.tw/AnimalApp/AnnounceMent_Announce.aspx';
const MONTGOMERY_CLAIM_URL = 'https://www3.montgomerycountymd.gov/311/Solutions.aspx?SolutionId=1-ITHFA';

function createPhotos(pool, kingFacilityProof) {
    let initialization, facilityInitialization;
    // `image` only holds copies saved before photos moved to Flickr; new records never write it.
    const baseReady = () => initialization ||= pool.query(`CREATE SCHEMA IF NOT EXISTS stray_dot_photo_v1;
        CREATE TABLE IF NOT EXISTS stray_dot_photo_v1.tips (
            id text PRIMARY KEY, publisher text NOT NULL, dataset text NOT NULL, record_key text NOT NULL,
            fingerprint text NOT NULL, payload jsonb NOT NULL, evidence jsonb NOT NULL, image bytea,
            image_hash text NOT NULL, submitted_at timestamptz NOT NULL, visible_until timestamptz NOT NULL,
            withdrawn_at timestamptz, flickr_photo_id text, flickr_url text, flickr_thumbnail_url text,
            flickr_page_url text, flickr_public boolean DEFAULT false, flickr_checked_at timestamptz,
            image_released_at timestamptz, flickr_removed_at timestamptz, flickr_located_at timestamptz,
            UNIQUE (publisher, dataset, record_key)
        );
        CREATE TABLE IF NOT EXISTS stray_dot_photo_v1.handoffs (
            id text PRIMARY KEY, run_id text NOT NULL, secret_hash text NOT NULL, content_hash text NOT NULL,
            expires_at timestamptz NOT NULL, candidate jsonb, image bytea, result jsonb
        );
        CREATE TABLE IF NOT EXISTS stray_dot_photo_v1.flickr_outbox (
            photo_id text PRIMARY KEY REFERENCES stray_dot_photo_v1.tips(id), status text NOT NULL,
            attempt uuid, storage_key text, created_at timestamptz NOT NULL DEFAULT now(),
            started_at timestamptz, completed_at timestamptz
        );
        CREATE TABLE IF NOT EXISTS stray_dot_photo_v1.flickr_migration (
            id integer PRIMARY KEY CHECK (id = 1), started_at timestamptz NOT NULL,
            bytes_released_at timestamptz, vacuumed_at timestamptz
        );
        DO $flickr$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='stray_dot_photo_v1'
                AND table_name='tips' AND column_name='flickr_removed_at') THEN
                -- Metadata-only changes; give up instead of queueing every reader behind a long lock wait.
                PERFORM set_config('lock_timeout', '5s', true);
                ALTER TABLE stray_dot_photo_v1.tips ALTER COLUMN image DROP NOT NULL,
                    ADD COLUMN IF NOT EXISTS flickr_photo_id text, ADD COLUMN IF NOT EXISTS flickr_url text,
                    ADD COLUMN IF NOT EXISTS flickr_thumbnail_url text, ADD COLUMN IF NOT EXISTS flickr_page_url text,
                    ADD COLUMN IF NOT EXISTS flickr_public boolean DEFAULT false,
                    ADD COLUMN IF NOT EXISTS flickr_checked_at timestamptz, ADD COLUMN IF NOT EXISTS image_released_at timestamptz,
                    ADD COLUMN IF NOT EXISTS flickr_removed_at timestamptz;
            END IF;
        END $flickr$;
        -- When the stored addresses were last read from Flickr; NULL once they may have changed, because making a
        -- copy private gives it new ones.
        DO $located$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='stray_dot_photo_v1'
                AND table_name='tips' AND column_name='flickr_located_at') THEN
                PERFORM set_config('lock_timeout', '5s', true);
                ALTER TABLE stray_dot_photo_v1.tips ADD COLUMN IF NOT EXISTS flickr_located_at timestamptz;
            END IF;
        END $located$`).catch(error => { initialization = null; throw error; });
    async function migrateFacility() {
        const client = await pool.connect(); let broken;
        try {
            await client.query('BEGIN');
            await client.query("SET LOCAL lock_timeout='500ms'; SET LOCAL statement_timeout='2000ms'");
            await client.query(`CREATE TABLE IF NOT EXISTS stray_dot_photo_v1.facility_refresh (
                facility_id text PRIMARY KEY CHECK (facility_id = 'KING_COUNTY_PET_ADOPTION_CENTER'),
                run_id uuid NOT NULL,
                state text NOT NULL CHECK (state IN ('CHECKING','COMPLETE','UNAVAILABLE')),
                started_at timestamptz NOT NULL
            )`);
            const columns = (await client.query(`SELECT a.attname,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull
                FROM pg_catalog.pg_attribute a WHERE a.attrelid='stray_dot_photo_v1.facility_refresh'::regclass
                AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`)).rows;
            const expectedColumns = [
                { attname:'facility_id',type:'text',attnotnull:true }, { attname:'run_id',type:'uuid',attnotnull:true },
                { attname:'state',type:'text',attnotnull:true }, { attname:'started_at',type:'timestamp with time zone',attnotnull:true },
            ];
            const relation = (await client.query(`SELECT relkind FROM pg_catalog.pg_class
                WHERE oid='stray_dot_photo_v1.facility_refresh'::regclass`)).rows[0];
            const constraints = (await client.query(`SELECT pg_catalog.pg_get_constraintdef(c.oid) AS definition,c.convalidated
                FROM pg_catalog.pg_constraint c WHERE c.conrelid='stray_dot_photo_v1.facility_refresh'::regclass`)).rows;
            const expectedConstraints = ["PRIMARY KEY (facility_id)",
                "CHECK ((facility_id = 'KING_COUNTY_PET_ADOPTION_CENTER'::text))",
                "CHECK ((state = ANY (ARRAY['CHECKING'::text, 'COMPLETE'::text, 'UNAVAILABLE'::text])))"];
            if (relation?.relkind !== 'r' || JSON.stringify(columns) !== JSON.stringify(expectedColumns)
                || constraints.length !== expectedConstraints.length || constraints.some(row => !row.convalidated)
                || !expectedConstraints.every(x => constraints.some(row => row.definition === x))) {
                throw Error('FACILITY_SCHEMA_MISMATCH');
            }
            await client.query('COMMIT');
        } catch (error) {
            try { await client.query('ROLLBACK'); } catch (_) { broken = error; }
            throw error;
        } finally { client.release(broken); }
    }
    function facilityReady() {
        if (!facilityInitialization) facilityInitialization = (async () => {
            try { await migrateFacility(); }
            catch (error) {
                // Two instances can race on the same CREATE IF NOT EXISTS. The
                // winner has committed by the time PostgreSQL reports a duplicate.
                if (!['23505','42P07','42710'].includes(error.code)) throw error;
                await migrateFacility();
            }
        })().catch(error => { facilityInitialization = null; throw error; });
        return facilityInitialization;
    }
    // Ordinary reads and intake never retry optional DDL after a failure.
    const ready = baseReady;
    async function kingReady() { await baseReady(); if (kingFacilityProof) await facilityReady(); }

    const scopeOf = tip => [tip.source.publisherId, tip.source.datasetId, tip.source.recordKey];
    async function hasRecord(tip) {
        await ready();
        return (await pool.query(`SELECT 1 FROM stray_dot_photo_v1.tips WHERE publisher=$1 AND dataset=$2 AND record_key=$3`,
            scopeOf(tip))).rowCount > 0;
    }
    // A new record is admitted only with the Flickr copy uploaded while it was staged.
    async function admit(candidate, at, assertWritable) {
        await ready();
        const client = await pool.connect();
        let broken;
        try {
            await client.query('BEGIN');
            await client.query("SET LOCAL lock_timeout='1000ms'; SET LOCAL statement_timeout='3000ms'");
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['stray-dot-photo-v1']);
            const scope = scopeOf(candidate.tip);
            const prior = (await client.query(`SELECT id, fingerprint, submitted_at, withdrawn_at, flickr_photo_id FROM stray_dot_photo_v1.tips
                WHERE publisher=$1 AND dataset=$2 AND record_key=$3`, scope)).rows[0];
            if (prior && prior.fingerprint !== candidate.fingerprint) throw new PilotError('PHOTO_RECORD_CONFLICT', 409);
            if (prior?.withdrawn_at) throw new PilotError('PHOTO_RECORD_WITHDRAWN', 409);
            if (!prior && (!validLocation(candidate.flickr) || !/^[a-f0-9]{64}$/.test(candidate.imageHash || ''))) {
                throw new PilotError('PHOTO_HANDOFF_CHANGED', 409);
            }
            assertWritable(candidate.visibleUntil);
            let row;
            if (prior) {
                row = (await client.query(`UPDATE stray_dot_photo_v1.tips
                    SET visible_until=GREATEST(visible_until,$2), evidence=CASE WHEN visible_until<$2 THEN $3 ELSE evidence END
                    WHERE id=$1 RETURNING id, submitted_at, visible_until, withdrawn_at`,
                [prior.id, candidate.visibleUntil, candidate.picture])).rows[0];
            } else {
                const flickr = candidate.flickr;
                row = (await client.query(`INSERT INTO stray_dot_photo_v1.tips
                    (id,publisher,dataset,record_key,fingerprint,payload,evidence,image_hash,submitted_at,visible_until,
                        flickr_photo_id,flickr_url,flickr_thumbnail_url,flickr_page_url)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id, submitted_at, visible_until, withdrawn_at`,
                [`photo_${randomUUID().replaceAll('-', '')}`, ...scope, candidate.fingerprint, candidate.tip, candidate.picture,
                    candidate.imageHash, at, candidate.visibleUntil, flickr.id, flickr.url, flickr.thumbnailUrl, flickr.pageUrl])).rows[0];
            }
            assertWritable(candidate.visibleUntil);
            await client.query('COMMIT');
            return { row, replay: !!prior, flickrId: prior ? prior.flickr_photo_id : candidate.flickr.id };
        } catch (error) {
            try { await client.query('ROLLBACK'); } catch (_) { broken = error; }
            throw error;
        } finally { client.release(broken); }
    }
    // Before asking Flickr to show a copy: unknown until Flickr answers, so a lost answer is settled by the sync job.
    async function markPublishing(id, flickrId) {
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_public=NULL
            WHERE id=$1 AND flickr_photo_id=$2 AND flickr_public IS NOT TRUE`, [id, flickrId]);
    }
    // Records what Flickr now shows, at the addresses Flickr gave once the copy was public. Should the record have
    // been withdrawn or expired meanwhile, the sync job sees a public copy of a hidden record and takes it down.
    async function markPublic(id, flickrId, location, at) {
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET flickr_public=true, flickr_url=$3, flickr_thumbnail_url=$4,
            flickr_page_url=$5, flickr_located_at=$6, flickr_checked_at=NULL WHERE id=$1 AND flickr_photo_id=$2`,
        [id, flickrId, location.url, location.thumbnailUrl, location.pageUrl, at]);
    }

    async function receipt(id) {
        await ready();
        return (await pool.query(`SELECT t.id,t.submitted_at,t.visible_until,t.withdrawn_at,
            CASE WHEN t.flickr_removed_at IS NOT NULL THEN 'WITHDRAWN' WHEN t.flickr_photo_id IS NOT NULL THEN 'STORED'
                ELSE o.status END AS flickr_status
            FROM stray_dot_photo_v1.tips t LEFT JOIN stray_dot_photo_v1.flickr_outbox o ON o.photo_id=t.id
            WHERE t.id=$1`, [id])).rows[0];
    }
    async function withdraw(id, at) {
        await ready();
        return (await pool.query(`UPDATE stray_dot_photo_v1.tips SET withdrawn_at=COALESCE(withdrawn_at,$2)
            WHERE id=$1 RETURNING id,submitted_at,visible_until,withdrawn_at`, [id, at])).rows[0];
    }
    async function cards(at, query) {
        await ready();
        const client = await pool.connect();
        let broken;
        try {
            await client.query('BEGIN');
            await client.query("SET LOCAL statement_timeout='1500ms'; SET LOCAL lock_timeout='1000ms'");
            const rows = (await client.query(`SELECT id, payload, evidence->'rights' AS rights,
            evidence->'publicDetails' AS public_details, evidence#>>'{sourceEvidence,caseUrl}' AS case_url,
            evidence#>>'{sourceEvidence,status}' AS case_status, evidence#>>'{sourceEvidence,checkedAt}' AS case_checked_at,
            visible_until, flickr_public, flickr_photo_id, flickr_url, flickr_thumbnail_url, flickr_page_url FROM stray_dot_photo_v1.tips
            WHERE withdrawn_at IS NULL AND visible_until>$1
            AND ((flickr_public AND flickr_url IS NOT NULL) OR image IS NOT NULL)
            AND ($2::text IS NULL OR (submitted_at, id) <
                (SELECT submitted_at, id FROM stray_dot_photo_v1.tips WHERE id=$2))
            AND ($4::text IS NULL OR payload#>>'{location,countryCode}'=$4)
            AND ($5::text IS NULL OR payload#>>'{location,regionCode}'=$5)
            AND ($6::text IS NULL OR payload#>>'{animal,kind}'=$6)
            AND ($7::text IS NULL OR payload#>>'{report,type}'=$7)
            ORDER BY submitted_at DESC, id DESC LIMIT $3`,
            [at, query.cursor, query.limit + 1, query.country, query.region, query.kind, query.type])).rows;
            await client.query('COMMIT');
            return rows;
        } catch (error) {
            try { await client.query('ROLLBACK'); } catch (_) { broken = error; }
            throw error;
        } finally { client.release(broken); }
    }
    async function media(id, at) {
        await ready();
        return (await pool.query(`SELECT CASE WHEN flickr_public THEN NULL ELSE image END AS image, image_hash, visible_until,
            flickr_public, flickr_photo_id, flickr_url FROM stray_dot_photo_v1.tips
            WHERE id=$1 AND withdrawn_at IS NULL AND visible_until>$2`, [id, at])).rows[0];
    }
    async function stats(at) {
        await ready();
        return (await pool.query(`SELECT count(*)::int AS received,
            count(*) FILTER (WHERE t.flickr_photo_id IS NOT NULL OR o.status='STORED')::int AS flickr_stored,
            count(*) FILTER (WHERE t.flickr_photo_id IS NULL AND o.status IN ('PENDING','UPLOADING'))::int AS flickr_pending,
            count(*) FILTER (WHERE t.flickr_photo_id IS NULL AND o.status='UNCERTAIN')::int AS flickr_uncertain,
            count(*) FILTER (WHERE t.flickr_photo_id IS NULL AND o.status IS NULL)::int AS flickr_untracked,
            count(*) FILTER (WHERE t.flickr_public)::int AS flickr_public,
            count(*) FILTER (WHERE t.image IS NOT NULL)::int AS database_images,
            count(*) FILTER (WHERE t.withdrawn_at IS NULL AND t.visible_until>$1)::int AS visible,
            count(*) FILTER (WHERE t.withdrawn_at IS NOT NULL)::int AS withdrawn
            FROM stray_dot_photo_v1.tips t LEFT JOIN stray_dot_photo_v1.flickr_outbox o ON o.photo_id=t.id`, [at])).rows[0];
    }
    return { ready, kingReady, hasRecord, admit, markPublishing, markPublic, receipt, withdraw, cards, media, stats };
}

function flickrRenditions(row) {
    const location = { id: row.flickr_photo_id, url: row.flickr_url, thumbnailUrl: row.flickr_thumbnail_url, pageUrl: row.flickr_page_url };
    return row.flickr_public === true && validLocation(location)
        ? { url: location.url, thumbnailUrl: location.thumbnailUrl, pageUrl: location.pageUrl } : null;
}

function formatReceipt(row, at) {
    const visible = !row.withdrawn_at && Date.parse(row.visible_until) > Date.parse(at);
    return {
        id: row.id, submittedAt: new Date(row.submitted_at).toISOString(),
        status: row.withdrawn_at ? 'WITHDRAWN' : visible ? 'PUBLISHED' : 'EXPIRED',
        publicVisible: visible, visibleUntil: new Date(row.visible_until).toISOString(),
        ...(row.flickr_status && { photoStorage: { provider: 'flickr', status: row.flickr_status } }),
    };
}

function publicCard(row) {
    const { payload, rights } = row;
    const legacy = payload.source.publisherId === SOURCE.publisherId && payload.source.datasetId === SOURCE.datasetId;
    const details = validPublicDetails(row.public_details, row.case_url, !legacy) ? row.public_details : null;
    const checkedAt = Date.parse(row.case_checked_at);
    const active = row.case_status === 'ACTIVE' && Number.isFinite(checkedAt);
    return { id: row.id, origin: 'EXTERNAL_PUBLIC_LEAD', type: payload.report.type, animalKind: payload.animal.kind,
        title: payload.display.title, description: legacy ? 'A public King County record reports this animal found in Washington.' : payload.display.description,
        locale: payload.display.locale, observation: payload.observation, custody: payload.report.custody,
        location: { countryCode: payload.location.countryCode, regionCode: payload.location.regionCode, coordinates: null },
        identifyingFeatures: details?.features.map(code => ({ code, label: IDENTIFYING_FEATURES[code] })) ?? [],
        caseStatus: active ? { status: 'ACTIVE', checkedAt: new Date(checkedAt).toISOString() } : null,
        source: { label: legacy ? 'Regional Animal Services of King County'
            : payload.source.publisherId === 'nokill-network' && new URL(row.case_url).hostname === 'www.nokillnetwork.org'
                ? 'The nØkill Network'
                : payload.source.publisherId === 'mission-museaux' && new URL(row.case_url).hostname === 'missionmuseaux.fr'
                    ? 'Mission Museaux' : new URL(row.case_url).hostname,
            credit: legacy ? PUBLIC_CASE_CREDIT : null,
            url: details?.publishCaseLink ? row.case_url : null,
            ...(details?.caseReference && { reference: details.caseReference }) },
        claim: details?.claimMethod === OFFICIAL_CLAIM_METHOD ? { label: 'How to reclaim a lost pet', url: CLAIM_URL }
            : details?.claimMethod === TAIWAN_CLAIM_METHOD ? { label: '查詢收容公告', url: TAIWAN_CLAIM_URL }
                : details?.claimMethod === MONTGOMERY_CLAIM_METHOD ? { label: 'Report or find a lost pet', url: MONTGOMERY_CLAIM_URL } : null,
        mapMarkerEligible: false, photo: { url: `${PREFIX}/photo-media/${row.id}`, flickr: flickrRenditions(row), credit: rights?.credit ?? null,
            creditUrl: rights?.creditUrl ?? null, license: rights?.license ?? null, licenseUrl: LICENSE_URLS[rights?.license] || null, changes: 'Metadata removed' },
        visibleUntil: new Date(row.visible_until).toISOString() };
}

async function install(app, { pool, verifyRead, verifyWrite, sharp, inspectImage, inspectSafety, photoStorage = null, moaRefresh = false, viennaRefresh = false, montgomeryRefresh = false, kingRefresh = false, kingFacilityProof = false, facilityMap = false, nokillRefresh = true, museauxRefresh = true, museauxBatchRefresh = false, museauxIndividualRefresh = false, enabled = () => false,
    flickrRest = null, flickrSync = true, now = () => new Date().toISOString() }) {
    if (typeof verifyRead !== 'function' || typeof verifyWrite !== 'function' || verifyRead === verifyWrite) {
        throw Error('SEPARATE_PHOTO_IDENTITIES_REQUIRED');
    }
    if (photoStorage !== null && typeof photoStorage.putImage !== 'function') throw Error('PHOTO_STORAGE_REQUIRED');
    if (typeof kingFacilityProof !== 'boolean') throw Error('INVALID_FACILITY_PROOF_CONFIGURATION');
    if (typeof museauxBatchRefresh !== 'boolean' || typeof museauxIndividualRefresh !== 'boolean'
        || (museauxBatchRefresh && museauxRefresh) || (museauxIndividualRefresh && (museauxRefresh || museauxBatchRefresh))) {
        throw Error('INVALID_MUSEAUX_REFRESH_CONFIGURATION');
    }
    if (typeof facilityMap !== 'boolean' || (facilityMap && (kingRefresh !== true || kingFacilityProof !== true))) {
        throw Error('INVALID_FACILITY_MAP_CONFIGURATION');
    }
    const installFacilityMap = facilityMap ? require('./king-facility-map.cjs').install : null;
    const persistence = createPhotos(pool, kingFacilityProof);
    const handoffs = createHandoffs(pool, persistence.ready);
    // Photos are stored on Flickr only; without Flickr no new photo record is accepted.
    const flickrPhotos = createFlickrPhotos({ storage: photoStorage, rest: flickrRest || undefined });
    const sync = flickrPhotos && createFlickrSync({ pool, ready: persistence.ready, flickr: flickrPhotos, now,
        log: (level, data, message) => app.log?.[level]?.(data, message) });
    // Requests discard right away and resolve true once the copy is gone or a record uses it. A failure leaves the
    // id on the handoff, where purge() tries again after expiry.
    const discardNow = id => sync ? sync.discardIfUnreferenced(id).then(() => true, () => false) : Promise.resolve(false);
    async function publishNew(id, flickrId, pageUrl) {
        try {
            await persistence.markPublishing(id, flickrId);
            const location = await flickrPhotos.publish(flickrId, pageUrl);
            if (!validLocation(location) || location.id !== flickrId) throw Error('FLICKR_RENDITIONS_UNAVAILABLE');
            await persistence.markPublic(id, flickrId, location, now());
        } catch (_) { /* the sync step settles it on its next pass */ }
    }
    let flickrAccount = { state: flickrPhotos ? 'STARTING' : 'DISABLED' };
    async function checkFlickrAccount() {
        try {
            const account = await flickrPhotos.account();
            flickrAccount = { state: 'OK', pro: account.pro, photos: account.photos, perms: account.perms, checkedAt: now() };
            app.log?.info({ flickrPro: account.pro, flickrPhotos: account.photos, flickrPerms: account.perms }, 'flickr account checked');
        } catch (error) {
            const code = error.code || error.message;
            flickrAccount = { state: 'ERROR', code: typeof code === 'string' && /^[A-Z0-9_]{1,60}$/.test(code) ? code : 'FLICKR_UNAVAILABLE' };
            app.log?.warn({ code: flickrAccount.code }, 'flickr account check failed');
        }
    }
    const refresher = moaRefresh && createMoaRefresh({ pool, ready: persistence.ready, enabled });
    let moaRefreshState = { state: refresher ? 'STARTING' : 'DISABLED' };
    async function runMoaRefresh() {
        try {
            const result = await refresher.refresh();
            if (result) moaRefreshState = { state: 'OK', checkedAt: result.checkedAt, refreshed: result.refreshed };
        } catch (error) {
            const code = error.cause?.code || error.code || error.message;
            moaRefreshState = { state: 'ERROR', code: typeof code === 'string' && /^[A-Z0-9_]{1,50}$/.test(code) ? code : 'SOURCE_UNAVAILABLE' };
        }
    }
    const refreshTimer = refresher ? setInterval(() => { void runMoaRefresh(); }, 5 * 60 * 1000) : null;
    refreshTimer?.unref();
    if (refresher) void runMoaRefresh();
    const vienna = viennaRefresh && require('./vienna-refresh.cjs').createViennaRefresh({ pool, ready: persistence.ready, enabled });
    let viennaRefreshState = { state: vienna ? 'STARTING' : 'DISABLED' };
    async function runViennaRefresh() {
        try {
            const result = await vienna.refresh();
            if (result) viennaRefreshState = { state: 'OK', checkedAt: result.checkedAt, refreshed: result.refreshed };
        } catch (error) {
            const code = error.cause?.code || error.code || error.message;
            viennaRefreshState = { state: 'ERROR', code: typeof code === 'string' && /^[A-Z0-9_]{1,50}$/.test(code) ? code : 'SOURCE_UNAVAILABLE' };
        }
    }
    const viennaTimer = vienna ? setInterval(() => { void runViennaRefresh(); }, 5 * 60 * 1000) : null;
    viennaTimer?.unref();
    if (vienna) void runViennaRefresh();
    const montgomery = montgomeryRefresh && createMontgomeryRefresh({ pool, ready: persistence.ready, enabled });
    const montgomeryTimer = montgomery ? setInterval(() => { void montgomery.refresh().catch(() => {}); }, 5 * 60 * 1000) : null;
    montgomeryTimer?.unref();
    if (montgomery) void montgomery.refresh().catch(() => {});
    const king = kingRefresh && createKingRefresh({ pool, ready: persistence.kingReady, enabled, facilityProof: kingFacilityProof });
    let kingRefreshState = { state:king ? 'STARTING' : 'DISABLED', facilityProof:kingFacilityProof };
    async function runKingRefresh() {
        try {
            const result = await king.refresh();
            if (result) kingRefreshState = { state:'OK', facilityProof:kingFacilityProof, checkedAt:now(),
                examined:result.examined, refreshed:result.refreshed };
        } catch (error) {
            const code = error.cause?.code || error.code || error.message;
            kingRefreshState = { state:'ERROR', facilityProof:kingFacilityProof,
                code:typeof code === 'string' && /^[A-Z0-9_]{1,50}$/.test(code) ? code : 'SOURCE_UNAVAILABLE' };
        }
    }
    const kingTimer = king ? setInterval(() => { void runKingRefresh(); }, 5 * 60 * 1000) : null;
    kingTimer?.unref();
    if (king) void runKingRefresh();
    const nokill = nokillRefresh && createNoKillRefresh({ pool, ready: persistence.ready, enabled });
    const nokillTimer = nokill ? setInterval(() => { void nokill.refresh().catch(() => {}); }, 5 * 60 * 1000) : null;
    nokillTimer?.unref();
    if (nokill) void nokill.refresh().catch(() => {});
    const museaux = museauxRefresh && createMuseauxRefresh({ pool, ready: persistence.ready, enabled });
    const museauxTimer = museaux ? setInterval(() => { void museaux.refresh().catch(() => {}); }, 5 * 60 * 1000) : null;
    museauxTimer?.unref();
    if (museaux) void museaux.refresh().catch(() => {});
    const museauxBatch = museauxBatchRefresh && require('./museaux-batch-refresh.cjs')
        .createMuseauxBatchRefresh({ pool, ready: persistence.ready, enabled });
    let museauxBatchState = { state: museauxBatch ? 'STARTING' : 'DISABLED' };
    async function runMuseauxBatch() {
        try {
            const result = await museauxBatch.refresh();
            if (result) {
                museauxBatchState = { state: 'OK', checkedAt: now(), ...result };
                app.log?.info({ ...result }, 'museaux batch refresh completed');
            }
        } catch (error) {
            const code = error.cause?.code || error.code || error.message;
            museauxBatchState = { state: 'ERROR', code: typeof code === 'string' && /^[A-Z0-9_]{1,50}$/.test(code) ? code : 'SOURCE_UNAVAILABLE' };
            app.log?.warn({ code: museauxBatchState.code }, 'museaux batch refresh failed');
        }
    }
    // A running batch and the cross-process database lease prevent overlapping
    // polls; the shorter timer lets the next bounded pass begin promptly.
    const museauxBatchTimer = museauxBatch ? setInterval(() => { void runMuseauxBatch(); }, 60 * 1000) : null;
    museauxBatchTimer?.unref();
    if (museauxBatch) void runMuseauxBatch();
    const museauxIndividual = museauxIndividualRefresh && require('./museaux-individual-refresh.cjs')
        .createMuseauxIndividualRefresh({ pool, ready: persistence.ready, enabled,
            onProgress: counts => app.log?.info({ ...counts }, 'museaux individual refresh progress') });
    let museauxIndividualState = { state: museauxIndividual ? 'STARTING' : 'DISABLED' };
    async function runMuseauxIndividual() {
        try {
            const result = await museauxIndividual.refresh();
            if (result) {
                museauxIndividualState = { state: 'OK', checkedAt: now(), ...result };
                app.log?.info({ ...result }, 'museaux individual refresh completed');
            }
        } catch (error) {
            const code = error.cause?.code || error.code || error.message;
            museauxIndividualState = { state: 'ERROR', code: typeof code === 'string' && /^[A-Z0-9_]{1,50}$/.test(code) ? code : 'SOURCE_UNAVAILABLE' };
            app.log?.warn({ code: museauxIndividualState.code }, 'museaux individual refresh failed');
        }
    }
    const museauxIndividualTimer = museauxIndividual ? setInterval(() => { void runMuseauxIndividual(); }, 60 * 1000) : null;
    museauxIndividualTimer?.unref();
    if (museauxIndividual) void runMuseauxIndividual();
    const syncTimer = sync && flickrSync ? setInterval(() => { if (enabled()) void sync.tick(); }, 5000) : null;
    syncTimer?.unref();
    const accountTimer = sync && flickrSync ? setInterval(() => { void checkFlickrAccount(); }, 6 * 60 * 60 * 1000) : null;
    accountTimer?.unref();
    if (accountTimer) void checkFlickrAccount();
    // A purge still waiting on Flickr is not joined by the next one.
    let purging = false;
    const cleanup = setInterval(() => {
        if (!enabled() || purging) return;
        purging = true;
        void handoffs.purge(now(), sync ? id => sync.discardIfUnreferenced(id) : null).catch(() => {})
            .finally(() => { purging = false; });
    }, 60000);
    cleanup.unref();
    app.addHook('onClose', async () => {
        clearInterval(cleanup);
        if (syncTimer) clearInterval(syncTimer);
        if (accountTimer) clearInterval(accountTimer);
        if (refreshTimer) clearInterval(refreshTimer);
        if (viennaTimer) clearInterval(viennaTimer);
        if (montgomeryTimer) clearInterval(montgomeryTimer);
        if (kingTimer) clearInterval(kingTimer);
        if (nokillTimer) clearInterval(nokillTimer);
        if (museauxTimer) clearInterval(museauxTimer);
        if (museauxBatchTimer) clearInterval(museauxBatchTimer);
        if (museauxIndividualTimer) clearInterval(museauxIndividualTimer);
    });
    let processing = false;
    await app.register(async scope => {
        const authorized = new WeakMap();
        function assertOpen() { if (!enabled()) throw new PilotError('PHOTO_INTAKE_CLOSED'); }
        function assertWritable(until) {
            assertOpen();
            if (Date.parse(until) <= Date.parse(now())) throw new PilotError('SOURCE_ACTIVE_PROOF_EXPIRED', 403);
        }
        async function auth(request, role) {
            if (role === 'proof') {
                const proof = request.headers['x-photo-handoff-proof'], id = request.params.id;
                if (!HANDOFF_ID.test(id) || typeof proof !== 'string' || !SECRET.test(proof)) throw new PilotError('NOT_FOUND', 404);
                const row = await handoffs.find(id, now());
                if (!row || !proofMatches(row, proof)) throw new PilotError('NOT_FOUND', 404);
                return { row, proof };
            }
            const actor = await (role === 'read' ? verifyRead : verifyWrite)(request);
            if (actor?.publisherId !== SOURCE.publisherId || actor?.datasetId !== SOURCE.datasetId || actor.photoRole !== role
                || (role === 'write' && (!actor.handoff || (request.params?.id && actor.handoff.id !== request.params.id)))) {
                throw new PilotError('SOURCE_NOT_AUTHORIZED', 403);
            }
            return actor;
        }
        function respond(fn) {
            return async (request, reply) => {
                reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');
                try { return await fn(request, reply); }
                catch (error) {
                    const known = error instanceof PilotError;
                    return reply.code(known ? error.status : 503).send({ success: false, error: known ? error.code : 'PHOTO_INTAKE_UNAVAILABLE' });
                }
            };
        }
        scope.setErrorHandler((error, _request, reply) => reply.header('Cache-Control', 'no-store')
            .code(error.statusCode === 413 ? 413 : 415).send({ success: false, error: 'PHOTO_REQUEST_REJECTED' }));
        scope.removeContentTypeParser('application/json');
        scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, value, done) => done(null, value));
        function route(method, path, role, handler, bodyLimit = 256) {
            scope.route({ method, url: PREFIX + path, bodyLimit,
                onRequest: respond(async request => {
                    assertOpen();
                    const query = request.query || {};
                    const keys = Object.keys(query);
                    if (method === 'GET' && path === '/photo-cards') cardQuery(query);
                    else if (keys.length) {
                        throw new PilotError('INVALID_QUERY', 400);
                    }
                    if (role) authorized.set(request, await auth(request, role));
                }), handler: respond(handler) });
        }
        route('GET', '/photo-status', 'read', async () => ({ success: true, profile: 'DOT_PHOTO_V1',
            publication: 'AUTOMATIC_IF_VERIFIED', handoff: 'PRIVATE_UPLOAD_V1',
            scope: { sources: 'GLOBAL', regions: 'GLOBAL' }, flickrStorageEnabled: Boolean(flickrPhotos),
            photoStorage: flickrPhotos ? 'FLICKR_ONLY' : 'UNAVAILABLE', flickrAccount,
            flickrSyncState: sync ? sync.state() : { state: 'DISABLED' },
            moaAutoRefreshEnabled: Boolean(refresher), moaRefreshState, viennaAutoRefreshEnabled: Boolean(vienna), viennaRefreshState,
            montgomeryAutoRefreshEnabled: Boolean(montgomery),
            kingCountyAutoRefreshEnabled: Boolean(king), kingRefreshState, noKillAutoRefreshEnabled: Boolean(nokill),
            museauxAutoRefreshEnabled: Boolean(museaux || museauxBatch || museauxIndividual), museauxBatchRefreshEnabled: Boolean(museauxBatch),
            museauxBatchState, museauxIndividualRefreshEnabled: Boolean(museauxIndividual), museauxIndividualState,
            maxOriginalBytes: LIMITS.imageBytes }));
        route('POST', '/photo-tips', 'write', async () => { throw new PilotError('PHOTO_HANDOFF_REQUIRED', 409); });
        route('POST', '/photo-handoffs/:id/open', 'write', async (request, reply) => {
            if (request.body !== undefined) throw new PilotError('INVALID_HANDOFF_REQUEST', 400);
            if (request.params.id === '0'.repeat(32)) throw new PilotError('RESERVED_HANDOFF_ID', 400);
            const expiresAt = await handoffs.open(authorized.get(request).handoff, now());
            return reply.code(201).send({ success: true, status: 'OPEN', expiresAt: new Date(expiresAt).toISOString() });
        });
        route('GET', '/photo-handoffs/:id', 'proof', async request => {
            const { row } = authorized.get(request);
            if (row.result) return refreshResult(row.result);
            return { success: true, status: row.staged ? 'CHECKED_PRIVATE' : 'OPEN', expiresAt: new Date(row.expires_at).toISOString() };
        });
        route('PUT', '/photo-handoffs/:id/content', 'proof', async (request, reply) => {
            const { row, proof } = authorized.get(request);
            if (!contentMatches(row, proof, request.body)) throw new PilotError('PHOTO_HANDOFF_CONTENT_MISMATCH', 409);
            if (row.result) return refreshResult(row.result);
            if (row.staged) return reply.code(202).send({ success: true, status: 'CHECKED_PRIVATE' });
            if (request.body.length < 1024) {
                const parsed = parseBody(request.body, request.headers['content-type'] || '', request.headers['content-encoding'] || 'identity');
                const withdrawal = parsed.success && parsed.value;
                if (withdrawal && typeof withdrawal === 'object' && Object.keys(withdrawal).length === 1 && ID.test(withdrawal.withdrawId || '')) {
                    assertOpen();
                    if (!await handoffs.stage(row, now(), { withdrawId: withdrawal.withdrawId })) throw new PilotError('PHOTO_HANDOFF_CHANGED', 409);
                    return reply.code(202).send({ success: true, status: 'CHECKED_PRIVATE' });
                }
            }
            const candidate = validatePhotoSubmission(request.body, { now: now(), key: request.headers['idempotency-key'],
                type: request.headers['content-type'] || '', encoding: request.headers['content-encoding'] || 'identity' });
            if (!candidate.success) throw new PilotError(candidate.error, candidate.status);
            if (processing) throw new PilotError('PHOTO_CODEC_BUSY', 429);
            processing = true;
            try {
                let image;
                try {
                    await inspectImage(candidate.original, candidate.mime);
                    image = await sharp(candidate.original, { limitInputPixels: LIMITS.imagePixels, failOn: 'warning' })
                        .rotate().flatten({ background: '#fff' }).jpeg({ quality: 88 }).toBuffer();
                    const metadata = await sharp(image).metadata();
                    if (metadata.exif || metadata.xmp || metadata.iptc || metadata.icc || metadata.orientation || image.length > LIMITS.imageBytes) throw Error();
                } catch (_) { throw new PilotError('PHOTO_IMAGE_REJECTED', 422); }
                if ((await inspectSafety(image))?.decision !== 'approve') throw new PilotError('PHOTO_SAFETY_REJECTED', 422);
                assertWritable(candidate.visibleUntil);
                const { fingerprint, picture, tip, visibleUntil } = candidate;
                // A known record keeps its first photo; only a new record uploads, and only to Flickr.
                let flickr = null;
                try {
                    if (!await persistence.hasRecord(tip)) {
                        if (!flickrPhotos) throw new PilotError('PHOTO_STORAGE_UNAVAILABLE', 503);
                        try { flickr = await flickrPhotos.upload(image); }
                        catch (_) { throw new PilotError('PHOTO_STORAGE_UNAVAILABLE', 503); }
                    }
                    assertWritable(visibleUntil);
                    if (!await handoffs.stage(row, now(), { fingerprint, picture, tip, visibleUntil, imageHash: sha(image), flickr })) {
                        throw new PilotError('PHOTO_HANDOFF_CHANGED', 409);
                    }
                } catch (error) {
                    if (flickr) await discardNow(flickr.id);
                    throw error;
                }
                return reply.code(202).send({ success: true, status: 'CHECKED_PRIVATE' });
            } finally { processing = false; }
        }, BODY_LIMIT);
        route('POST', '/photo-handoffs/:id/commit', 'write', async (request, reply) => {
            if (request.body !== undefined) throw new PilotError('INVALID_HANDOFF_REQUEST', 400);
            const worker = authorized.get(request).handoff;
            const row = await handoffs.find(worker.id, now(), true);
            if (!row || !matchesWorker(row, worker)) throw new PilotError('NOT_FOUND', 404);
            if (row.result) return refreshResult(row.result);
            if (!row.staged) throw new PilotError('PHOTO_HANDOFF_NOT_READY', 409);
            let receipt, replay = false, unsettled = false;
            try {
                if (row.candidate.withdrawId) {
                    assertOpen();
                    receipt = await persistence.withdraw(row.candidate.withdrawId, now());
                    if (!receipt) throw new PilotError('NOT_FOUND', 404);
                } else {
                    const result = await persistence.admit(row.candidate, now(), until => {
                        assertWritable(until);
                        if (Date.parse(row.expires_at) <= Date.parse(now())) throw new PilotError('PHOTO_HANDOFF_EXPIRED', 409);
                    });
                    receipt = result.row;
                    replay = result.replay;
                    const uploaded = row.candidate.flickr?.id;
                    if (replay && uploaded && uploaded !== result.flickrId) unsettled = !await discardNow(uploaded);
                    if (!replay) await publishNew(receipt.id, result.flickrId, row.candidate.flickr?.pageUrl ?? null);
                }
            } catch (error) {
                if (error instanceof PilotError && ['PHOTO_RECORD_CONFLICT',
                    'PHOTO_RECORD_WITHDRAWN', 'SOURCE_ACTIVE_PROOF_EXPIRED', 'NOT_FOUND'].includes(error.code)) {
                    const leftover = row.candidate?.flickr?.id && !await discardNow(row.candidate.flickr.id);
                    const saved = await handoffs.finish(row, { success: false, error: error.code, status: error.status }, leftover);
                    return reply.code(saved.status || 200).send(await refreshResult(saved));
                }
                throw error;
            }
            const result = await handoffs.finish(row, { success: true, replay, receipt: formatReceipt(receipt, now()) }, unsettled);
            return reply.code(replay || row.candidate.withdrawId ? 200 : 201).send(await refreshResult(result));
        });
        async function refreshResult(result) {
            if (result.success === false) return result;
            const row = await persistence.receipt(result.receipt.id);
            if (!row) throw new PilotError('NOT_FOUND', 404);
            assertOpen();
            return { ...result, receipt: formatReceipt(row, now()) };
        }
        route('GET', '/photo-receipts/:id', 'read', async request => {
            if (!ID.test(request.params.id)) throw new PilotError('NOT_FOUND', 404);
            const row = await persistence.receipt(request.params.id);
            if (!row) throw new PilotError('NOT_FOUND', 404);
            assertOpen();
            return { success: true, receipt: formatReceipt(row, now()) };
        });
        route('GET', '/photo-stats', 'read', async () => {
            const row = await persistence.stats(now());
            assertOpen();
            return { success: true, received: row.received, flickrStored: row.flickr_stored,
                flickrPending: row.flickr_pending, flickrUncertain: row.flickr_uncertain,
                flickrUntracked: row.flickr_untracked, flickrPublic: row.flickr_public, databaseImages: row.database_images,
                visible: row.visible, withdrawn: row.withdrawn };
        });
        route('GET', '/photo-cards', false, async request => {
            const query = cardQuery(request.query || {});
            const rows = await persistence.cards(now(), query);
            assertOpen();
            const at = Date.parse(now());
            return { success: true, cards: rows.slice(0, query.limit).filter(row => Date.parse(row.visible_until) > at).map(publicCard),
                nextCursor: rows.length > query.limit ? rows[query.limit - 1].id : null };
        });
        route('GET', '/photo-media/:id', false, async (request, reply) => {
            if (!ID.test(request.params.id)) throw new PilotError('NOT_FOUND', 404);
            const row = await persistence.media(request.params.id, now());
            if (!row || Date.parse(row.visible_until) <= Date.parse(now())) throw new PilotError('NOT_FOUND', 404);
            assertOpen();
            if (row.flickr_public === true && isStaticUrlOf(row.flickr_url, row.flickr_photo_id)) {
                // Not cached here, so a withdrawn or expired photo stops being pointed at as soon as the record changes.
                return reply.code(302).header('Cache-Control', 'no-store').header('Location', row.flickr_url).send();
            }
            // A record saved before the move answers from its old copy until Flickr has one.
            if (!Buffer.isBuffer(row.image) || sha(row.image) !== row.image_hash) throw new PilotError('NOT_FOUND', 404);
            return reply.type('image/jpeg').send(row.image);
        });
    });
    // The intake scope maps parser errors to 413/415; keep public-map 429 and
    // other HTTP errors under the parent server's existing error handler.
    if (installFacilityMap) await installFacilityMap(app, { pool, enabled, now });
}

module.exports = { install, publicCard, createPhotos };
