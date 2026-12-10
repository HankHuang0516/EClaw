'use strict';
// Independent candidate; not mounted by the production entry. Default closed.
const { createHash } = require('node:crypto');
const { FACILITY_ID } = require('./king-county-source.cjs');
const { isStaticUrlOf } = require('./photo-flickr.cjs');
const ID = /^photo_[a-f0-9]{32}$/;
const decimal = /^-?(?:0|[1-9][0-9]{0,2})(?:\.[0-9]{1,8})?$/;
const LAT = 47.4084, LNG = -122.2548;
const PREFIX = '/external-intake/v1/facility-map';
const FACILITY = Object.freeze({
    id: FACILITY_ID, name: 'King County Pet Adoption Center',
    address: '21615 64th Ave S, Kent, WA 98032, USA',
    location: { latitude: LAT, longitude: LNG, precision: 'APPROXIMATE_FACILITY' },
    semantics: 'CURRENT_PUBLIC_FACILITY_NOT_SIGHTING_OR_FOUND_LOCATION',
    label: { en: 'Reported at this public facility; approximate facility location, not where found or last seen.',
        'zh-TW': '目前通報位於此公開收容機構；座標為機構約略位置，不是拾獲或目擊地點。' },
    officialURL: 'https://kingcounty.gov/en/dept/executive-services/animals-pets-pests/regional-animal-services',
    geocodingURL: 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=21615+64TH+AVE+S+KENT%2C+WA+98032&benchmark=Public_AR_Current&format=json',
});
function queryParams(query) {
    const allowed = new Set(['west','south','east','north','limit','cursor']);
    if (Object.keys(query).some(k => !allowed.has(k) || typeof query[k] !== 'string')) return null;
    if (!['west','south','east','north'].every(k => typeof query[k] === 'string' && decimal.test(query[k]))) return null;
    if (query.cursor !== undefined && !ID.test(query.cursor)) return null;
    if (query.limit !== undefined && (!/^[1-9][0-9]{0,2}$/.test(query.limit) || Number(query.limit)>100)) return null;
    const [west,south,east,north] = ['west','south','east','north'].map(k => Number(query[k]));
    if (west < -180 || east > 180 || south < -90 || north > 90 || west >= east || south >= north
        || east-west > 4 || north-south > 4) return null;
    return { contains: west <= LNG && LNG <= east && south <= LAT && LAT <= north,
        limit: query.limit === undefined ? 50 : Number(query.limit), cursor: query.cursor ?? null };
}
function windowAt(now) {
    const value = now();
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw Error('INVALID_CLOCK');
    return [value,new Date(Date.parse(value)-15*60*1000).toISOString()];
}
const eligibility = `
    FROM stray_dot_photo_v1.tips t
    JOIN stray_dot_photo_v1.facility_refresh f ON f.facility_id=$1 AND f.state='COMPLETE'
    WHERE t.publisher='king-county-ras' AND t.dataset='found-animals-azpa-gwmk'
      AND f.started_at>$3::timestamptz AND f.started_at<=$2::timestamptz
      AND t.withdrawn_at IS NULL AND t.visible_until>$2::timestamptz
      AND t.payload#>>'{report,type}'='FOUND' AND t.payload#>>'{report,custody,status}'='IN_CARE'
      AND t.payload#>>'{source,publisherId}'=t.publisher AND t.payload#>>'{source,datasetId}'=t.dataset
      AND t.payload#>>'{source,recordKey}'=t.record_key
      AND t.payload#>>'{location,countryCode}'='US' AND t.payload#>>'{location,regionCode}'='US-WA'
      AND t.payload#>>'{location,sensitivity}'='NONE' AND t.payload#>>'{animal,kind}' IN ('DOG','CAT')
      AND t.evidence#>>'{sourceEvidence,status}'='ACTIVE'
      AND t.evidence#>>'{facilityMap,version}'='1'
      AND t.evidence#>>'{facilityMap,runId}'=f.run_id::text
      AND t.evidence#>>'{facilityMap,facilityId}'=$1
      AND t.evidence#>>'{facilityMap,locationExact}'='true'
      AND t.evidence#>>'{facilityMap,recordType}'='FOUND'
      AND t.evidence#>>'{facilityMap,dateType}'='Received on'
      AND t.evidence#>>'{facilityMap,animalKind}'=t.payload#>>'{animal,kind}'
      AND t.evidence#>>'{facilityMap,careDate}'=t.payload#>>'{report,custody,asOf,value}'
      AND t.evidence#>>'{facilityMap,checkedAt}' ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$'
      AND (t.evidence#>>'{facilityMap,checkedAt}')::timestamptz >= $3::timestamptz
      AND (t.evidence#>>'{facilityMap,checkedAt}')::timestamptz <= $2::timestamptz
      AND t.evidence#>>'{sourceEvidence,checkedAt}'=t.evidence#>>'{facilityMap,checkedAt}'
      AND t.evidence#>>'{sourceEvidence,caseUrl}'=t.evidence#>>'{facilityMap,sourceCaseUrl}'
      AND t.evidence#>>'{sourceEvidence,verifiedCaseUrl}'=t.evidence#>>'{facilityMap,verifiedCaseUrl}'
      AND t.evidence->>'originalSha256' ~ '^[a-f0-9]{64}$'
      AND t.evidence->>'originalSha256'=t.evidence#>>'{facilityMap,photoSha256}'`;
async function timed(pool, sql, params) {
    const client = await pool.connect(); let broken;
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL statement_timeout='1500ms'; SET LOCAL lock_timeout='1000ms'");
        const rows = (await client.query(sql,params)).rows;
        await client.query('COMMIT'); return rows;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (_) { broken = error; }
        throw error;
    } finally { client.release(broken); }
}
async function install(app, { pool, enabled = () => false, now = () => new Date().toISOString() }) {
    const headers = reply => reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff')
        .header('Referrer-Policy','no-referrer');
    const options = { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: request => request.ip } } };
    async function media(id, withImage) {
        const [at,after] = windowAt(now);
        return (await timed(pool, `SELECT t.image_hash,t.flickr_public,t.flickr_photo_id,t.flickr_url${withImage ? ',t.image' : ''} ${eligibility} AND t.id=$4`,
            [FACILITY_ID,at,after,id]))[0];
    }
    app.get(PREFIX, options, async (request,reply) => {
        headers(reply);
        if (!enabled()) return reply.code(404).send({error:'not_found'});
        const q = queryParams(request.query || {});
        if (!q) return reply.code(400).send({error:'invalid_query'});
        if (!q.contains) return {coverage:'OUTSIDE_FACILITY',facility:null,reports:[],nextCursor:null};
        try {
            const [at,after] = windowAt(now);
            const prior = await timed(pool, `SELECT run_id::text AS run_id,started_at FROM stray_dot_photo_v1.facility_refresh
                WHERE facility_id=$1 AND state='COMPLETE' AND started_at>$2::timestamptz AND started_at<=$3::timestamptz`,
            [FACILITY_ID,after,at]);
            if (!prior[0]) return reply.code(503).send({error:'facility_refresh_unavailable'});
            const rows = await timed(pool, `SELECT t.id,t.payload#>>'{animal,kind}' AS kind,t.visible_until,f.run_id::text AS run_id,
                    t.evidence#>>'{facilityMap,checkedAt}' AS checked_at ${eligibility}
                    AND ($4::text IS NULL OR (t.submitted_at,t.id) <
                        (SELECT submitted_at,id FROM stray_dot_photo_v1.tips WHERE id=$4))
                    ORDER BY t.submitted_at DESC,t.id DESC LIMIT $5`, [FACILITY_ID,at,after,q.cursor,q.limit+1]);
            if (!enabled()) return reply.code(404).send({error:'not_found'});
            const generation = await timed(pool, `SELECT run_id::text AS run_id FROM stray_dot_photo_v1.facility_refresh
                WHERE facility_id=$1 AND state='COMPLETE'`, [FACILITY_ID]);
            if (!enabled()) return reply.code(404).send({error:'not_found'});
            if (!generation[0] || generation[0].run_id !== prior[0].run_id || (rows.length && rows[0].run_id !== prior[0].run_id)) {
                return reply.code(503).send({error:'facility_refresh_unavailable'});
            }
            const [current,minimum] = windowAt(now);
            const startedAt = new Date(prior[0].started_at).toISOString();
            if (startedAt <= minimum || startedAt > current) return reply.code(503).send({error:'facility_refresh_unavailable'});
            const visible = rows.slice(0,q.limit).filter(row => Date.parse(row.visible_until)>Date.parse(current)
                && row.checked_at > minimum && row.checked_at <= current);
            return { coverage:'CHECKED_SUBSET', facility: visible.length ? FACILITY : null, reports: visible.map(row => ({ id:row.id,animalKind:row.kind,
                latestFacilityCheckAt:row.checked_at, visibleUntil:new Date(row.visible_until).toISOString(),
                facilityValidUntil:new Date(Math.min(Date.parse(row.visible_until), Date.parse(row.checked_at)+15*60*1000,
                    Date.parse(startedAt)+15*60*1000)).toISOString(),
                photo: { url:`${PREFIX}/photo/${row.id}` } })), nextCursor: rows.length>q.limit ? rows[q.limit-1].id : null };
        } catch (_) { return reply.code(503).send({error:'unavailable'}); }
    });
    app.get(PREFIX+'/photo/:id', options, async (request,reply) => {
        headers(reply);
        if (!enabled() || !ID.test(request.params.id) || Object.keys(request.query || {}).length) return reply.code(404).send({error:'not_found'});
        try {
            // Photos live on Flickr; a record saved before the move keeps its database copy until it has moved.
            const flickr = await media(request.params.id,false);
            if (flickr?.flickr_public === true && isStaticUrlOf(flickr.flickr_url, flickr.flickr_photo_id)) {
                if (!enabled()) return reply.code(404).send({error:'not_found'});
                return reply.code(302).header('Location', flickr.flickr_url).send();
            }
            const row = await media(request.params.id,true);
            if (!row || !Buffer.isBuffer(row.image) || !row.image.length || row.image.length>5*1024*1024
                || createHash('sha256').update(row.image).digest('hex') !== row.image_hash) return reply.code(404).send({error:'not_found'});
            const current = await media(request.params.id,false);
            if (!enabled() || !current || current.image_hash !== row.image_hash) return reply.code(404).send({error:'not_found'});
            return reply.type('image/jpeg').send(row.image);
        } catch (_) { return reply.code(503).send({error:'unavailable'}); }
    });
}
module.exports = { install, queryParams, FACILITY };
