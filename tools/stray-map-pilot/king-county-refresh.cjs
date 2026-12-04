'use strict';
const { createHash } = require('node:crypto');
const { CASE_PREFIX, CASE_ID, shelterEvidence } = require('./king-county-source.cjs');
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
                ORDER BY visible_until ASC LIMIT 100`)).rows;
            let refreshed = 0;
            for (const row of rows) {
                if (!enabled()) break;
                try {
                    if (!/^[a-f\d]{64}$/.test(row.original_sha || '') || typeof row.case_url !== 'string'
                        || !row.case_url.startsWith(CASE_PREFIX) || !CASE_ID.test(row.case_url.slice(CASE_PREFIX.length))) continue;
                    const record = JSON.parse((await readBounded(await request(row.case_url,
                        { redirect: 'error', signal: AbortSignal.timeout(20000) }), 256 * 1024)).toString('utf8'));
                    const candidate = shelterEvidence(record, row.case_url);
                    if (!candidate || candidate.key !== row.record_key || candidate.date !== row.care_date) continue;
                    const photo = await readBounded(await request(candidate.imageUrl,
                        { redirect: 'error', signal: AbortSignal.timeout(20000) }), 5 * 1024 * 1024);
                    if (sha(photo) !== row.original_sha) continue;
                    const checkedAt = now();
                    if (!Number.isFinite(Date.parse(checkedAt)) || new Date(checkedAt).toISOString() !== checkedAt || !enabled()) continue;
                    const changed = await pool.query(`UPDATE stray_dot_photo_v1.tips
                        SET visible_until=GREATEST(visible_until,$1::timestamptz + interval '15 minutes'),
                            evidence=jsonb_set(evidence,'{sourceEvidence,checkedAt}',to_jsonb($5::text))
                        WHERE publisher='king-county-ras' AND dataset='found-animals-azpa-gwmk' AND record_key=$2
                            AND withdrawn_at IS NULL AND evidence->>'originalSha256'=$3
                            AND evidence#>>'{sourceEvidence,status}'='ACTIVE' AND evidence#>>'{sourceEvidence,caseUrl}'=$4
                            AND payload#>>'{report,custody,status}'='IN_CARE'
                            AND payload#>>'{report,custody,asOf,value}'=$6 AND payload#>>'{location,regionCode}'='US-WA'`,
                    [checkedAt, row.record_key, row.original_sha, row.case_url, checkedAt, row.care_date]);
                    refreshed += changed.rowCount;
                } catch (_) { /* Missing, unavailable, changed or unsafe sources do not extend visibility. */ }
            }
            return { examined: rows.length, refreshed };
        } finally { running = false; }
    }
    return { refresh };
}
module.exports = { createKingRefresh };
