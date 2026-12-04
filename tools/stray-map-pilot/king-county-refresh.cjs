'use strict';
const { createHash } = require('node:crypto');
const { CASE_PREFIX, CASE_ID, shelterEvidence } = require('./king-county-source.cjs');
const SNAPSHOT_URL = 'https://data.kingcounty.gov/resource/azpa-gwmk.json?%24select=*%2C+%3Aid&%24where=record_type%3D%27FOUND%27+AND+starts_with%28current_location%2C%27King+County+Pet+Adoption+Center%27%29&%24limit=2000';
const sha = input => createHash('sha256').update(input).digest('hex');
async function readBounded(response, limit) {
    if (!response.ok || !response.body) throw Error('SOURCE_UNAVAILABLE');
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > limit) throw Error('SOURCE_RESPONSE_TOO_LARGE');
        chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}
function createKingRefresh({ pool, ready, enabled, request = fetch, now = () => new Date().toISOString() }) {
    let running = false;
    async function refresh() {
        if (running || !enabled()) return;
        running = true;
        try {
            await ready();
            const rows = (await pool.query(`SELECT record_key, evidence#>>'{sourceEvidence,caseUrl}' AS case_url,
                    evidence->>'originalSha256' AS original_sha, payload#>>'{report,custody,asOf,value}' AS care_date
                FROM stray_dot_photo_v1.tips WHERE publisher='king-county-ras' AND dataset='found-animals-azpa-gwmk'
                    AND withdrawn_at IS NULL AND evidence#>>'{sourceEvidence,status}'='ACTIVE'
                    AND payload#>>'{report,custody,status}'='IN_CARE'
                ORDER BY (visible_until>NOW()) DESC, visible_until ASC LIMIT 100`)).rows;
            if (!rows.length) return { examined: 0, refreshed: 0 };
            const snapshot = JSON.parse((await readBounded(await request(SNAPSHOT_URL,
                { redirect: 'error', signal: AbortSignal.timeout(30000) }), 5 * 1024 * 1024)).toString('utf8'));
            if (!Array.isArray(snapshot) || snapshot.length >= 2000) throw Error('KING_SNAPSHOT_INCOMPLETE');
            const candidates = new Map(), duplicates = new Set();
            for (const record of snapshot) {
                const caseUrl = CASE_PREFIX + record?.[':id'] + '.json';
                const candidate = shelterEvidence(record, caseUrl);
                if (!candidate) continue;
                if (candidates.has(candidate.key)) duplicates.add(candidate.key);
                candidates.set(candidate.key, { ...candidate, caseUrl });
            }
            for (const key of duplicates) candidates.delete(key);
            let refreshed = 0;
            for (const row of rows) {
                if (!enabled()) break;
                try {
                    if (!/^[a-f\d]{64}$/.test(row.original_sha || '') || typeof row.case_url !== 'string'
                        || !row.case_url.startsWith(CASE_PREFIX) || !CASE_ID.test(row.case_url.slice(CASE_PREFIX.length))) continue;
                    const candidate = candidates.get(row.record_key);
                    if (!candidate || candidate.key !== row.record_key || candidate.date !== row.care_date) continue;
                    const photo = await readBounded(await request(candidate.imageUrl,
                        { redirect: 'error', signal: AbortSignal.timeout(20000) }), 5 * 1024 * 1024);
                    if (sha(photo) !== row.original_sha) continue;
                    const checkedAt = now();
                    if (!Number.isFinite(Date.parse(checkedAt)) || new Date(checkedAt).toISOString() !== checkedAt || !enabled()) continue;
                    const changed = await pool.query(`UPDATE stray_dot_photo_v1.tips
                        SET visible_until=GREATEST(visible_until,$1::timestamptz + interval '15 minutes'),
                            evidence=jsonb_set(jsonb_set(evidence,'{sourceEvidence,checkedAt}',to_jsonb($5::text)),
                                '{sourceEvidence,verifiedCaseUrl}',to_jsonb($7::text))
                        WHERE publisher='king-county-ras' AND dataset='found-animals-azpa-gwmk' AND record_key=$2
                            AND withdrawn_at IS NULL AND evidence->>'originalSha256'=$3
                            AND evidence#>>'{sourceEvidence,status}'='ACTIVE' AND evidence#>>'{sourceEvidence,caseUrl}'=$4
                            AND payload#>>'{report,custody,status}'='IN_CARE'
                            AND payload#>>'{report,custody,asOf,value}'=$6 AND payload#>>'{location,regionCode}'='US-WA'`,
                    [checkedAt, row.record_key, row.original_sha, row.case_url, checkedAt, row.care_date, candidate.caseUrl]);
                    refreshed += changed.rowCount;
                } catch (_) { /* Missing, unavailable, changed or unsafe sources do not extend visibility. */ }
            }
            return { examined: rows.length, refreshed };
        } finally { running = false; }
    }
    return { refresh };
}
module.exports = { SNAPSHOT_URL, createKingRefresh };
