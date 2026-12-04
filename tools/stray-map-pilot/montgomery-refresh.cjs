'use strict';

const { createHash } = require('node:crypto');
const CASE_PREFIX = 'https://data.montgomerycountymd.gov/resource/e54u-qx42/';
const CASE_ID = /^row-[a-z\d]{4}-[a-z\d]{4}\.[a-z\d]{4}\.json$/;
const REGION = /(?:,\s*|\b)(?:MONTGOMERY|ROCKVILLE|BETHESDA|SILVER SPRING|GAITHERSBURG|GERMANTOWN|WHEATON|TAKOMA PARK|POTOMAC|KENSINGTON|DAMASCUS|DERWOOD|OLNEY|CLARKSBURG|MARYLAND)(?:,?\s+MD)?(?:\s+\d{5})?\s*$/i;
const sha = input => createHash('sha256').update(input).digest('hex');

function imageForCase(record, caseUrl) {
    if (typeof caseUrl !== 'string' || !caseUrl.startsWith(CASE_PREFIX) || !CASE_ID.test(caseUrl.slice(CASE_PREFIX.length))
        || !record || record.intype !== 'STRAY' || !['DOG', 'CAT'].includes(record.animaltype)
        || !/^A\d{1,12}$/.test(record.animalid || '') || !REGION.test(record.crossing || '')) return null;
    let original;
    try { original = new URL(record.url?.url); } catch { return null; }
    const params = original.searchParams;
    if (original.protocol !== 'http:' || original.hostname !== 'www.petharbor.com' || original.port
        || original.username || original.password || original.hash || original.pathname.toLowerCase() !== '/get_image.asp'
        || [...params.keys()].length !== 3 || params.getAll('id').length !== 1 || params.get('id') !== record.animalid
        || params.getAll('res').length !== 1 || params.get('res') !== 'DETAIL'
        || params.getAll('location').length !== 1 || params.get('location') !== 'MONT') return null;
    const image = new URL('https://petharbor.com/get_image.asp');
    image.searchParams.set('res', 'DETAIL'); image.searchParams.set('id', record.animalid); image.searchParams.set('location', 'MONT');
    return { imageUrl: image.href, recordKey: sha(JSON.stringify(['montgomery-md', 'adoptable-strays', record.animalid])) };
}

async function readBounded(response, maxBytes) {
    if (!response.ok || !response.body) throw Error('SOURCE_UNAVAILABLE');
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxBytes) throw Error('SOURCE_RESPONSE_TOO_LARGE');
        chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}

function createMontgomeryRefresh({ pool, ready, enabled, request = fetch, now = () => new Date().toISOString() }) {
    let running = false;
    async function refresh() {
        if (running || !enabled()) return;
        running = true;
        try {
            await ready();
            const rows = (await pool.query(`SELECT record_key, evidence#>>'{sourceEvidence,caseUrl}' AS case_url,
                    evidence->>'originalSha256' AS original_sha
                FROM stray_dot_photo_v1.tips WHERE publisher='montgomery-md' AND dataset='adoptable-strays'
                    AND withdrawn_at IS NULL AND evidence#>>'{sourceEvidence,status}'='ACTIVE'
                ORDER BY visible_until ASC LIMIT 100`)).rows;
            let refreshed = 0;
            for (const row of rows) {
                if (!enabled()) break;
                try {
                    if (!/^([a-f\d]{64})$/.test(row.original_sha || '') || typeof row.case_url !== 'string'
                        || !row.case_url.startsWith(CASE_PREFIX) || !CASE_ID.test(row.case_url.slice(CASE_PREFIX.length))) continue;
                    const options = { redirect: 'error', signal: AbortSignal.timeout(20000) };
                    const caseData = await readBounded(await request(row.case_url, options), 256 * 1024);
                    const candidate = imageForCase(JSON.parse(caseData.toString('utf8')), row.case_url);
                    if (!candidate || candidate.recordKey !== row.record_key) continue;
                    const photo = await readBounded(await request(candidate.imageUrl,
                        { redirect: 'error', signal: AbortSignal.timeout(20000) }), 5 * 1024 * 1024);
                    if (sha(photo) !== row.original_sha) continue;
                    const checkedAt = now();
                    if (!Number.isFinite(Date.parse(checkedAt)) || new Date(checkedAt).toISOString() !== checkedAt || !enabled()) continue;
                    const changed = await pool.query(`UPDATE stray_dot_photo_v1.tips
                        SET visible_until=GREATEST(visible_until,$1::timestamptz + interval '15 minutes'),
                            evidence=jsonb_set(evidence,'{sourceEvidence,checkedAt}',to_jsonb($5::text))
                        WHERE publisher='montgomery-md' AND dataset='adoptable-strays' AND record_key=$2
                            AND withdrawn_at IS NULL AND evidence->>'originalSha256'=$3
                            AND evidence#>>'{sourceEvidence,status}'='ACTIVE'
                            AND evidence#>>'{sourceEvidence,caseUrl}'=$4
                            AND payload#>>'{location,regionCode}'='US-MD'`, [checkedAt, row.record_key, row.original_sha, row.case_url, checkedAt]);
                    refreshed += changed.rowCount;
                } catch (_) { /* Outage, invalid or changed record: do not extend. */ }
            }
            return { examined: rows.length, refreshed };
        } finally { running = false; }
    }
    return { refresh };
}
module.exports = { CASE_PREFIX, imageForCase, createMontgomeryRefresh };
