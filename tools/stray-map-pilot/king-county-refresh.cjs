'use strict';
const { createHash, randomUUID } = require('node:crypto');
const { CASE_PREFIX, CASE_ID, FACILITY_ID, FACILITY_EXACT_LOCATION, candidateRecordKey, shelterEvidence } = require('./king-county-source.cjs');
const SNAPSHOT_URL = 'https://data.kingcounty.gov/resource/azpa-gwmk.json?%24select=*%2C+%3Aid&%24where=record_type%3D%27FOUND%27+AND+starts_with%28current_location%2C%27King+County+Pet+Adoption+Center%27%29&%24limit=2000';
const FACILITY_SNAPSHOT_URL = 'https://data.kingcounty.gov/resource/azpa-gwmk.json?%24select=*%2C+%3Aid&%24limit=2000';
const FACILITY_COUNT_URL = 'https://data.kingcounty.gov/resource/azpa-gwmk.json?%24select=count%28*%29+AS+n';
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
function createKingRefresh({ pool, ready, enabled, request = fetch, now = () => new Date().toISOString(), facilityProof = false }) {
    if (typeof facilityProof !== 'boolean') throw Error('INVALID_FACILITY_PROOF_CONFIGURATION');
    let running = false;
    async function refresh() {
        if (running || !enabled()) return;
        running = true;
        let facilityRun;
        try {
            await ready();
            if (facilityProof) {
                const startedAt = now();
                if (!Number.isFinite(Date.parse(startedAt)) || new Date(startedAt).toISOString() !== startedAt) throw Error('INVALID_FACILITY_TIME');
                facilityRun = randomUUID();
                // New generation hides every older proof before any source I/O.
                await pool.query(`INSERT INTO stray_dot_photo_v1.facility_refresh (facility_id,run_id,state,started_at)
                    VALUES ($1,$2,'CHECKING',$3) ON CONFLICT (facility_id) DO UPDATE
                    SET run_id=EXCLUDED.run_id,state=EXCLUDED.state,started_at=EXCLUDED.started_at`,
                [FACILITY_ID, facilityRun, startedAt]);
            }
            const rows = (await pool.query(`SELECT record_key, evidence#>>'{sourceEvidence,caseUrl}' AS case_url,
                    evidence->>'originalSha256' AS original_sha, payload#>>'{report,custody,asOf,value}' AS care_date
                FROM stray_dot_photo_v1.tips WHERE publisher='king-county-ras' AND dataset='found-animals-azpa-gwmk'
                    AND withdrawn_at IS NULL AND evidence#>>'{sourceEvidence,status}'='ACTIVE'
                    AND payload#>>'{report,custody,status}'='IN_CARE'
                ORDER BY (visible_until>NOW()) DESC, visible_until ASC LIMIT 100`)).rows;
            if (!rows.length) {
                if (facilityRun && enabled()) await pool.query(`UPDATE stray_dot_photo_v1.facility_refresh SET state='COMPLETE'
                    WHERE facility_id=$1 AND run_id=$2 AND state='CHECKING'`, [FACILITY_ID, facilityRun]);
                return { examined: 0, refreshed: 0 };
            }
            async function sourceCount() {
                const result = JSON.parse((await readBounded(await request(FACILITY_COUNT_URL,
                    { redirect: 'error', signal: AbortSignal.timeout(30000) }), 1024)).toString('utf8'));
                const n = result?.[0]?.n;
                if (!Array.isArray(result) || result.length !== 1 || typeof n !== 'string' || !/^(0|[1-9]\d{0,3})$/.test(n)
                    || Number(n) >= 2000) throw Error('KING_SNAPSHOT_INCOMPLETE');
                return Number(n);
            }
            const before = facilityRun ? await sourceCount() : null;
            const snapshot = JSON.parse((await readBounded(await request(facilityRun ? FACILITY_SNAPSHOT_URL : SNAPSHOT_URL,
                { redirect: 'error', signal: AbortSignal.timeout(30000) }), 5 * 1024 * 1024)).toString('utf8'));
            if (!Array.isArray(snapshot) || snapshot.length >= 2000) throw Error('KING_SNAPSHOT_INCOMPLETE');
            if (facilityRun && (snapshot.length !== before || await sourceCount() !== before)) throw Error('KING_SNAPSHOT_INCOMPLETE');
            const candidates = new Map(), duplicates = new Set(), seen = new Set();
            for (const record of snapshot) {
                // For the facility view, even a conflicting home/unknown/type row
                // with the same source identity makes the source ambiguous.
                const identity = facilityRun && candidateRecordKey(record);
                if (identity) { if (seen.has(identity)) duplicates.add(identity); seen.add(identity); }
                const caseUrl = CASE_PREFIX + record?.[':id'] + '.json';
                const candidate = shelterEvidence(record, caseUrl);
                if (!candidate) continue;
                if (!facilityRun && candidates.has(candidate.key)) duplicates.add(candidate.key);
                candidates.set(candidate.key, { ...candidate, caseUrl, animalKind: record.animal_type.toUpperCase(),
                    facilityExact: record.current_location === FACILITY_EXACT_LOCATION });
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
                            AND payload#>>'{report,custody,asOf,value}'=$6 AND payload#>>'{location,regionCode}'='US-WA'
                            ${facilityRun ? `AND EXISTS (SELECT 1 FROM stray_dot_photo_v1.facility_refresh f
                                WHERE f.facility_id=$8 AND f.run_id=$9 AND f.state='CHECKING')` : ''}`,
                    [checkedAt, row.record_key, row.original_sha, row.case_url, checkedAt, row.care_date, candidate.caseUrl,
                        ...(facilityRun ? [FACILITY_ID, facilityRun] : [])]);
                    refreshed += changed.rowCount;
                    if (facilityRun && changed.rowCount && candidate.facilityExact && enabled()) {
                        const proof = { version: 1, runId: facilityRun, checkedAt, facilityId: FACILITY_ID,
                            recordType: 'FOUND', dateType: 'Received on', locationExact: true,
                            animalKind: candidate.animalKind, careDate: candidate.date, photoSha256: row.original_sha,
                            sourceCaseUrl: row.case_url, verifiedCaseUrl: candidate.caseUrl };
                        await pool.query(`UPDATE stray_dot_photo_v1.tips t SET evidence=jsonb_set(t.evidence,'{facilityMap}',$1::jsonb,true)
                            WHERE t.publisher='king-county-ras' AND t.dataset='found-animals-azpa-gwmk' AND t.record_key=$2
                              AND t.withdrawn_at IS NULL AND t.evidence->>'originalSha256'=$3
                              AND t.evidence#>>'{sourceEvidence,status}'='ACTIVE' AND t.evidence#>>'{sourceEvidence,checkedAt}'=$4
                              AND t.payload#>>'{report,type}'='FOUND' AND t.payload#>>'{report,custody,status}'='IN_CARE'
                              AND t.payload#>>'{report,custody,asOf,value}'=$5 AND t.payload#>>'{animal,kind}'=$6
                              AND t.payload#>>'{location,countryCode}'='US' AND t.payload#>>'{location,regionCode}'='US-WA'
                              AND t.payload#>>'{location,sensitivity}'='NONE'
                              AND EXISTS (SELECT 1 FROM stray_dot_photo_v1.facility_refresh f
                                  WHERE f.facility_id=$7 AND f.run_id=$8 AND f.state='CHECKING')`,
                        [JSON.stringify(proof), row.record_key, row.original_sha, checkedAt, row.care_date,
                            candidate.animalKind, FACILITY_ID, facilityRun]);
                    }
                } catch (_) { /* Missing, unavailable, changed or unsafe sources do not extend visibility. */ }
            }
            if (facilityRun) {
                if (!enabled()) throw Error('FACILITY_REFRESH_DISABLED');
                await pool.query(`UPDATE stray_dot_photo_v1.facility_refresh SET state='COMPLETE'
                    WHERE facility_id=$1 AND run_id=$2 AND state='CHECKING'`, [FACILITY_ID, facilityRun]);
            }
            return { examined: rows.length, refreshed };
        } catch (error) {
            if (facilityRun) {
                try { await pool.query(`UPDATE stray_dot_photo_v1.facility_refresh SET state='UNAVAILABLE'
                    WHERE facility_id=$1 AND run_id=$2 AND state='CHECKING'`, [FACILITY_ID, facilityRun]); } catch (_) {}
            }
            throw error;
        } finally { running = false; }
    }
    return { refresh };
}
module.exports = { SNAPSHOT_URL, FACILITY_SNAPSHOT_URL, FACILITY_COUNT_URL, createKingRefresh };
