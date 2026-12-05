'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');
const { PUBLISHER, DATASET, MCP_URL, GEO_URL, UUID, keyFor, regionFromOfficial, prepareMuseaux } = require('./museaux-source.cjs');
const sha = value => createHash('sha256').update(value).digest('hex');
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

// Only positive, current search results can extend a card. A missing result
// cannot establish closure: pagination and source failures may be incomplete.
function createMuseauxBatchRefresh({ pool, ready, enabled, request = fetch, now = () => new Date().toISOString(), wait = pause }) {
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
        let leaseOwner, leased = false;
        try {
            await ready();
            if (!enabled()) return;
            // A short-lived database lease avoids holding one of the small API
            // connection pool's sessions throughout a many-minute source pass.
            await leaseReady();
            leaseOwner = randomUUID();
            const claim = await pool.query(`INSERT INTO stray_dot_photo_v1.museaux_batch_lease(lease_name,owner,expires_at)
                VALUES ($1,$2,clock_timestamp() + interval '75 seconds')
                ON CONFLICT (lease_name) DO UPDATE SET owner=EXCLUDED.owner,expires_at=EXCLUDED.expires_at
                WHERE stray_dot_photo_v1.museaux_batch_lease.expires_at <= clock_timestamp() RETURNING owner`, [LEASE_NAME, leaseOwner]);
            leased = claim.rows.length === 1;
            if (!leased) return;
            async function renewLease() {
                if (!enabled()) throw Error('SOURCE_DISABLED');
                const renewed = await pool.query(`UPDATE stray_dot_photo_v1.museaux_batch_lease
                    SET expires_at=clock_timestamp() + interval '75 seconds'
                    WHERE lease_name=$1 AND owner=$2 AND expires_at>clock_timestamp() RETURNING owner`, [LEASE_NAME, leaseOwner]);
                if (renewed.rows.length !== 1) throw Error('SOURCE_LEASE_LOST');
            }
            const rows = (await pool.query(`SELECT record_key, evidence#>>'{sourceEvidence,caseUrl}' AS case_url,
                evidence#>>'{sourceEvidence,photoUrl}' AS photo_url, evidence->>'originalSha256' AS original_sha,
                payload#>>'{location,regionCode}' AS region, payload#>>'{animal,kind}' AS kind, visible_until
                FROM stray_dot_photo_v1.tips WHERE publisher=$1 AND dataset=$2 AND withdrawn_at IS NULL
                    AND evidence#>>'{sourceEvidence,status}'='ACTIVE'
                ORDER BY visible_until ASC LIMIT 500`, [PUBLISHER, DATASET])).rows;
            const targets = new Map();
            for (const row of rows) {
                const match = typeof row.case_url === 'string'
                    && /^https:\/\/missionmuseaux\.fr\/fiches\/([a-f0-9-]{36})\/contact$/.exec(row.case_url);
                const id = match?.[1];
                if (id && UUID.test(id) && keyFor(id) === row.record_key && /^[a-f\d]{64}$/.test(row.original_sha || '')) targets.set(id, row);
            }
            if (!targets.size) return { examined: rows.length, matched: 0, refreshed: 0, sourceCalls: 0 };
            let sourceCalls = 0;
            async function sourceRequest(url, options) {
                if (sourceCalls++) await wait(4000); // one request per four seconds, including photo reads
                await renewLease();
                const response = await request(url, options);
                if (response.status === 429) throw Error('SOURCE_RATE_LIMITED');
                return response;
            }
            const matches = new Map(), duplicates = new Set();
            for (const species of ['chien', 'chat']) {
                for (let offset = 0; offset <= 500; offset += 25) {
                    const response = await sourceRequest(MCP_URL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
                        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
                        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'chercher_annonces',
                            arguments: { statut: 'trouve', espece: species, jours: 365, limite: 25, decalage: offset } } }) });
                    const message = JSON.parse((await readBounded(response, 512 * 1024)).toString('utf8'));
                    const page = message?.result?.structuredContent?.annonces;
                    if (!Array.isArray(page) || page.length > 25) throw Error('SOURCE_PAGE_INVALID');
                    for (const entry of page) {
                        if (!targets.has(entry?.id)) continue;
                        if (matches.has(entry.id)) { matches.delete(entry.id); duplicates.add(entry.id); continue; }
                        if (!duplicates.has(entry.id)) matches.set(entry.id, { entry, seenAt: now() });
                    }
                    if (page.length < 25 || matches.size + duplicates.size === targets.size) break;
                }
                if (matches.size + duplicates.size === targets.size) break;
            }
            const regions = new Map(); let refreshed = 0, verified = 0;
            // Oldest expiry first; lookup order must not starve older live cards.
            for (const [id, row] of targets) {
                if (!enabled() || verified >= 150) break;
                const match = matches.get(id), record = match?.entry, source = prepareMuseaux(record, row.region);
                if (!source || source.id !== id || source.recordKey !== row.record_key || source.caseUrl !== row.case_url
                    || source.imageUrl !== row.photo_url || source.tip.animal.kind !== row.kind) continue;
                try {
                    if (!regions.has(source.commune)) {
                        const geo = new URL(GEO_URL);
                        geo.search = new URLSearchParams({ nom: record.commune, fields: 'nom,codeRegion', format: 'json', limit: '100' });
                        const response = await request(geo.href, { redirect: 'error', signal: AbortSignal.timeout(15000) });
                        const found = JSON.parse((await readBounded(response, 512 * 1024)).toString('utf8'));
                        regions.set(source.commune, regionFromOfficial(record.commune, found));
                    }
                    if (regions.get(source.commune) !== row.region) continue;
                    verified++;
                    const image = await readBounded(await sourceRequest(source.imageUrl,
                        { redirect: 'error', signal: AbortSignal.timeout(15000) }), 5 * 1024 * 1024);
                    if (sha(image) !== row.original_sha || !enabled()) continue;
                    const checkedAt = match.seenAt, finishedAt = now();
                    if (!Number.isFinite(Date.parse(checkedAt)) || new Date(checkedAt).toISOString() !== checkedAt
                        || !Number.isFinite(Date.parse(finishedAt)) || new Date(finishedAt).toISOString() !== finishedAt
                        || Date.parse(finishedAt) < Date.parse(checkedAt) || Date.parse(finishedAt) - Date.parse(checkedAt) >= 15 * 60 * 1000
                        || !enabled()) continue;
                    await renewLease();
                    const changed = await pool.query(`UPDATE stray_dot_photo_v1.tips
                        SET visible_until=GREATEST(visible_until,$1::timestamptz + interval '15 minutes'),
                            evidence=jsonb_set(evidence,'{sourceEvidence,checkedAt}',to_jsonb($9::text))
                        WHERE publisher=$2 AND dataset=$3 AND record_key=$4 AND withdrawn_at IS NULL
                            AND evidence->>'originalSha256'=$5 AND evidence#>>'{sourceEvidence,caseUrl}'=$6
                            AND evidence#>>'{sourceEvidence,photoUrl}'=$7 AND evidence#>>'{sourceEvidence,status}'='ACTIVE'
                            AND payload#>>'{location,regionCode}'=$8 AND payload#>>'{animal,kind}'=$10
                            AND payload#>>'{report,type}'='FOUND'`,
                    [checkedAt, PUBLISHER, DATASET, row.record_key, row.original_sha, row.case_url, row.photo_url, row.region, checkedAt, row.kind]);
                    refreshed += changed.rowCount;
                } catch (error) {
                    if (['SOURCE_DISABLED', 'SOURCE_RATE_LIMITED', 'SOURCE_LEASE_LOST'].includes(error?.message)) throw error;
                    // Changed image, ambiguous region and source outage fail closed.
                }
            }
            return { examined: rows.length, matched: matches.size, verified, refreshed, sourceCalls };
        } finally {
            try {
                // Keep a shared cooldown after the pass, including failures, so
                // another process cannot immediately issue a source request.
                if (leased) await pool.query(`UPDATE stray_dot_photo_v1.museaux_batch_lease
                    SET expires_at=clock_timestamp() + interval '4 seconds' WHERE lease_name=$1 AND owner=$2`, [LEASE_NAME, leaseOwner]);
            } finally { running = false; }
        }
    }
    return { refresh };
}

module.exports = { createMuseauxBatchRefresh };
