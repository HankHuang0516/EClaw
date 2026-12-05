'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');
const { PUBLISHER, DATASET, MCP_URL, GEO_URL, UUID, keyFor, regionFromOfficial, prepareMuseaux } = require('./museaux-source.cjs');
const sha = value => createHash('sha256').update(value).digest('hex');
// The same lease as the batch worker prevents both implementations from running together.
const LEASE_NAME = 'MUSEAUX_BATCH_V1';

async function readBounded(response, limit) {
    if (!response.ok || !response.body) throw Error('SOURCE_UNAVAILABLE');
    const chunks = []; let length = 0;
    for await (const chunk of response.body) {
        length += chunk.length;
        if (length > limit) throw Error('SOURCE_RESPONSE_TOO_LARGE');
        chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

// Each listing is checked immediately before its own image. A recovery may make an
// expired card visible only after a fresh positive lookup and exact-image check.
function createMuseauxIndividualRefresh({ pool, ready, enabled, request = fetch, now = () => new Date().toISOString(), wait = pause, onProgress = () => {} }) {
    let running = false, leaseInitialization;
    function leaseReady() {
        return leaseInitialization ||= (async () => {
            await pool.query(`CREATE TABLE IF NOT EXISTS stray_dot_photo_v1.museaux_batch_lease (
                lease_name text PRIMARY KEY CHECK (lease_name='MUSEAUX_BATCH_V1'),
                owner uuid NOT NULL, expires_at timestamptz NOT NULL)`);
            const columns = (await pool.query(`SELECT a.attname,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull
                FROM pg_catalog.pg_attribute a WHERE a.attrelid='stray_dot_photo_v1.museaux_batch_lease'::regclass
                AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`)).rows;
            const expected = [
                { attname: 'lease_name', type: 'text', attnotnull: true },
                { attname: 'owner', type: 'uuid', attnotnull: true },
                { attname: 'expires_at', type: 'timestamp with time zone', attnotnull: true },
            ];
            const constraints = (await pool.query(`SELECT pg_catalog.pg_get_constraintdef(c.oid) AS definition,c.convalidated
                FROM pg_catalog.pg_constraint c WHERE c.conrelid='stray_dot_photo_v1.museaux_batch_lease'::regclass`)).rows;
            const definitions = ['PRIMARY KEY (lease_name)', "CHECK ((lease_name = 'MUSEAUX_BATCH_V1'::text))"];
            if (JSON.stringify(columns) !== JSON.stringify(expected) || constraints.length !== definitions.length
                || constraints.some(row => !row.convalidated) || !definitions.every(definition => constraints.some(row => row.definition === definition))) {
                throw Error('MUSEAUX_LEASE_SCHEMA_MISMATCH');
            }
        })().catch(error => { leaseInitialization = undefined; throw error; });
    }
    async function refresh() {
        if (running || !enabled()) return;
        running = true;
        let owner, leased = false;
        try {
            await ready();
            if (!enabled()) return;
            await leaseReady();
            owner = randomUUID();
            const claim = await pool.query(`INSERT INTO stray_dot_photo_v1.museaux_batch_lease(lease_name,owner,expires_at)
                VALUES ($1,$2,clock_timestamp() + interval '75 seconds')
                ON CONFLICT (lease_name) DO UPDATE SET owner=EXCLUDED.owner,expires_at=EXCLUDED.expires_at
                WHERE stray_dot_photo_v1.museaux_batch_lease.expires_at <= clock_timestamp() RETURNING owner`, [LEASE_NAME, owner]);
            leased = claim.rows.length === 1;
            if (!leased) return;
            async function renewLease() {
                if (!enabled()) throw Error('SOURCE_DISABLED');
                const result = await pool.query(`UPDATE stray_dot_photo_v1.museaux_batch_lease
                    SET expires_at=clock_timestamp() + interval '75 seconds'
                    WHERE lease_name=$1 AND owner=$2 AND expires_at>clock_timestamp() RETURNING owner`, [LEASE_NAME, owner]);
                if (result.rows.length !== 1) throw Error('SOURCE_LEASE_LOST');
            }
            // Attempt time is independent of visibility: missing or unavailable
            // records must not starve the remaining records on the next pass.
            const rows = (await pool.query(`SELECT record_key, evidence#>>'{sourceEvidence,caseUrl}' AS case_url,
                evidence#>>'{sourceEvidence,photoUrl}' AS photo_url, evidence->>'originalSha256' AS original_sha,
                payload#>>'{location,regionCode}' AS region, payload#>>'{animal,kind}' AS kind
                FROM stray_dot_photo_v1.tips WHERE publisher=$1 AND dataset=$2 AND withdrawn_at IS NULL
                    AND evidence#>>'{sourceEvidence,status}'='ACTIVE'
                ORDER BY COALESCE((evidence#>>'{sourceEvidence,lastRefreshAttemptAt}')::timestamptz, '-infinity'::timestamptz), visible_until ASC
                LIMIT 60`, [PUBLISHER, DATASET])).rows;
            let sourceCalls = 0, queried = 0, refreshed = 0, hidden = 0, lastProgress = 0;
            async function sourceRequest(url, options) {
                if (sourceCalls++) await wait(4000);
                await renewLease();
                const response = await request(url, options);
                if (response.status === 429) throw Error('SOURCE_RATE_LIMITED');
                return response;
            }
            const regions = new Map();
            for (const row of rows) {
                if (!enabled()) throw Error('SOURCE_DISABLED');
                const match = typeof row.case_url === 'string'
                    && /^https:\/\/missionmuseaux\.fr\/fiches\/([a-f0-9-]{36})\/contact$/.exec(row.case_url);
                const id = match?.[1], attemptedAt = now();
                if (!id || !UUID.test(id) || keyFor(id) !== row.record_key || !/^[a-f\d]{64}$/.test(row.original_sha || '') || !validTime(attemptedAt)) continue;
                await renewLease();
                const attempt = await pool.query(`UPDATE stray_dot_photo_v1.tips SET evidence=jsonb_set(evidence,'{sourceEvidence,lastRefreshAttemptAt}',to_jsonb($1::text),true)
                    WHERE publisher=$2 AND dataset=$3 AND record_key=$4 AND withdrawn_at IS NULL
                        AND evidence->>'originalSha256'=$5 AND evidence#>>'{sourceEvidence,caseUrl}'=$6
                        AND evidence#>>'{sourceEvidence,photoUrl}'=$7 AND evidence#>>'{sourceEvidence,status}'='ACTIVE'
                        AND payload#>>'{location,regionCode}'=$8 AND payload#>>'{animal,kind}'=$9
                        AND payload#>>'{report,type}'='FOUND' RETURNING record_key`,
                [attemptedAt, PUBLISHER, DATASET, row.record_key, row.original_sha, row.case_url, row.photo_url, row.region, row.kind]);
                if (!attempt.rowCount) continue;
                try {
                    const response = await sourceRequest(MCP_URL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
                        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
                        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'voir_annonce', arguments: { annonce: id } } }) });
                    queried++;
                    const message = JSON.parse((await readBounded(response, 128 * 1024)).toString('utf8'));
                    const result = message?.result, checkedAt = now();
                    if (!validTime(checkedAt) || !enabled()) continue;
                    const missing = result?.content?.some(item => item?.type === 'text' && typeof item.text === 'string'
                        && item.text.startsWith("Cette annonce n'existe pas ou n'est plus publique."));
                    if (missing) {
                        await renewLease();
                        const changed = await pool.query(`UPDATE stray_dot_photo_v1.tips SET visible_until=LEAST(visible_until,$1::timestamptz)
                            WHERE publisher=$2 AND dataset=$3 AND record_key=$4 AND withdrawn_at IS NULL
                                AND evidence#>>'{sourceEvidence,caseUrl}'=$5 AND evidence#>>'{sourceEvidence,photoUrl}'=$6
                                AND evidence->>'originalSha256'=$7 AND evidence#>>'{sourceEvidence,status}'='ACTIVE'
                                AND payload#>>'{location,regionCode}'=$8 AND payload#>>'{animal,kind}'=$9
                                AND payload#>>'{report,type}'='FOUND'
                                AND (evidence#>>'{sourceEvidence,checkedAt}')::timestamptz <= $1::timestamptz`,
                        [checkedAt, PUBLISHER, DATASET, row.record_key, row.case_url, row.photo_url, row.original_sha, row.region, row.kind]);
                        hidden += changed.rowCount;
                        continue;
                    }
                    const record = result?.structuredContent, source = prepareMuseaux(record, row.region);
                    if (!source || source.id !== id || source.recordKey !== row.record_key || source.caseUrl !== row.case_url
                        || source.imageUrl !== row.photo_url || source.tip.animal.kind !== row.kind) continue;
                    if (!regions.has(source.commune)) {
                        const geo = new URL(GEO_URL);
                        geo.search = new URLSearchParams({ nom: record.commune, fields: 'nom,codeRegion', format: 'json', limit: '100' });
                        const found = JSON.parse((await readBounded(await request(geo.href,
                            { redirect: 'error', signal: AbortSignal.timeout(15000) }), 512 * 1024)).toString('utf8'));
                        regions.set(source.commune, regionFromOfficial(record.commune, found));
                    }
                    if (regions.get(source.commune) !== row.region) continue;
                    const image = await readBounded(await sourceRequest(source.imageUrl,
                        { redirect: 'error', signal: AbortSignal.timeout(15000) }), 5 * 1024 * 1024);
                    const finishedAt = now();
                    if (sha(image) !== row.original_sha || !validTime(finishedAt) || !enabled()
                        || Date.parse(finishedAt) < Date.parse(checkedAt) || Date.parse(finishedAt) - Date.parse(checkedAt) >= 15 * 60 * 1000) continue;
                    await renewLease();
                    const changed = await pool.query(`UPDATE stray_dot_photo_v1.tips
                        SET visible_until=GREATEST(visible_until,$1::timestamptz + interval '15 minutes'),
                            evidence=CASE WHEN (evidence#>>'{sourceEvidence,checkedAt}')::timestamptz <= $9::timestamptz
                                THEN jsonb_set(evidence,'{sourceEvidence,checkedAt}',to_jsonb($9::text)) ELSE evidence END
                        WHERE publisher=$2 AND dataset=$3 AND record_key=$4 AND withdrawn_at IS NULL
                            AND evidence->>'originalSha256'=$5 AND evidence#>>'{sourceEvidence,caseUrl}'=$6
                            AND evidence#>>'{sourceEvidence,photoUrl}'=$7 AND evidence#>>'{sourceEvidence,status}'='ACTIVE'
                            AND payload#>>'{location,regionCode}'=$8 AND payload#>>'{animal,kind}'=$10
                            AND payload#>>'{report,type}'='FOUND'`,
                    [checkedAt, PUBLISHER, DATASET, row.record_key, row.original_sha, row.case_url, row.photo_url, row.region, checkedAt, row.kind]);
                    refreshed += changed.rowCount;
                } catch (error) {
                    if (['SOURCE_DISABLED', 'SOURCE_RATE_LIMITED', 'SOURCE_LEASE_LOST'].includes(error?.message)) throw error;
                    // Outages, changed bytes and uncertain locations never extend visibility.
                } finally {
                    if (queried > lastProgress && queried % 10 === 0) {
                        lastProgress = queried;
                        try { onProgress({ examined: rows.length, queried, refreshed, hidden, sourceCalls }); } catch (_) { /* Telemetry cannot alter source decisions. */ }
                    }
                }
            }
            return { examined: rows.length, queried, refreshed, hidden, sourceCalls };
        } finally {
            try {
                if (leased) await pool.query(`UPDATE stray_dot_photo_v1.museaux_batch_lease
                    SET expires_at=clock_timestamp() + interval '4 seconds' WHERE lease_name=$1 AND owner=$2`, [LEASE_NAME, owner]);
            } finally { running = false; }
        }
    }
    return { refresh };
}
module.exports = { createMuseauxIndividualRefresh };
