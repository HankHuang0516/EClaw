'use strict';

const { createHash } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');
const { PUBLISHER, DATASET, MCP_URL, keyFor, prepareNoKill } = require('./nokill-source.cjs');
const sha = value => createHash('sha256').update(value).digest('hex');

async function readBounded(response, max) {
    if (!response.ok || !response.body) throw Error('SOURCE_UNAVAILABLE');
    const chunks = []; let total = 0;
    for await (const chunk of response.body) {
        total += chunk.length;
        if (total > max) throw Error('SOURCE_RESPONSE_TOO_LARGE');
        chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}

function createNoKillRefresh({ pool, ready, enabled, request = fetch, now = () => new Date().toISOString(), wait = pause }) {
    let running = false;
    async function refresh() {
        if (running || !enabled()) return;
        running = true;
        try {
            await ready();
            const rows = (await pool.query(`SELECT record_key, evidence#>>'{sourceEvidence,caseUrl}' AS case_url,
                evidence#>>'{sourceEvidence,photoUrl}' AS photo_url, evidence->>'originalSha256' AS original_sha,
                payload#>>'{location,regionCode}' AS region
                FROM stray_dot_photo_v1.tips WHERE publisher=$1 AND dataset=$2 AND withdrawn_at IS NULL
                    AND evidence#>>'{sourceEvidence,status}'='ACTIVE' AND visible_until>$3::timestamptz
                    ORDER BY visible_until ASC LIMIT 45`, [PUBLISHER, DATASET, now()])).rows;
            let queried = 0, refreshed = 0, hidden = 0;
            for (const row of rows) {
                if (!enabled()) break;
                const match = typeof row.case_url === 'string' && /-(\d{1,12})$/.exec(row.case_url);
                const id = match ? Number(match[1]) : NaN;
                if (!Number.isSafeInteger(id) || id < 1 || keyFor(id) !== row.record_key
                    || !/^[a-f\d]{64}$/.test(row.original_sha || '')) continue;
                if (queried++) await wait(4000); // at most 15/minute, leaving headroom under the published 30/minute limit
                if (!enabled()) break;
                try {
                    const response = await request(MCP_URL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
                        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
                        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_pet', arguments: { id } } }) });
                    if (response.status === 429) break;
                    const message = JSON.parse((await readBounded(response, 128 * 1024)).toString('utf8'));
                    const record = message?.result?.structuredContent;
                    const checkedAt = now();
                    if (!Number.isFinite(Date.parse(checkedAt)) || new Date(checkedAt).toISOString() !== checkedAt || !enabled()) continue;
                    if (typeof record?.error === 'string' && /^No live pet with that id\./.test(record.error)) {
                        const result = await pool.query(`UPDATE stray_dot_photo_v1.tips SET visible_until=LEAST(visible_until,$1::timestamptz)
                            WHERE publisher=$2 AND dataset=$3 AND record_key=$4 AND withdrawn_at IS NULL
                                AND evidence#>>'{sourceEvidence,caseUrl}'=$5`, [checkedAt, PUBLISHER, DATASET, row.record_key, row.case_url]);
                        hidden += result.rowCount;
                        continue;
                    }
                    const source = prepareNoKill(record);
                    if (!source || source.id !== id || source.recordKey !== row.record_key || source.caseUrl !== row.case_url
                        || source.imageUrl !== row.photo_url || source.tip.location.regionCode !== row.region) continue;
                    const image = await readBounded(await request(source.imageUrl,
                        { redirect: 'error', signal: AbortSignal.timeout(15000) }), 5 * 1024 * 1024);
                    if (sha(image) !== row.original_sha || !enabled()) continue;
                    const result = await pool.query(`UPDATE stray_dot_photo_v1.tips
                        SET visible_until=GREATEST(visible_until,$1::timestamptz + interval '15 minutes'),
                            evidence=jsonb_set(evidence,'{sourceEvidence,checkedAt}',to_jsonb($9::text))
                        WHERE publisher=$2 AND dataset=$3 AND record_key=$4 AND withdrawn_at IS NULL
                            AND evidence->>'originalSha256'=$5 AND evidence#>>'{sourceEvidence,caseUrl}'=$6
                            AND evidence#>>'{sourceEvidence,photoUrl}'=$7 AND evidence#>>'{sourceEvidence,status}'='ACTIVE'
                            AND payload#>>'{location,regionCode}'=$8`,
                    [checkedAt, PUBLISHER, DATASET, row.record_key, row.original_sha, row.case_url, row.photo_url, row.region, checkedAt]);
                    refreshed += result.rowCount;
                } catch (_) { /* Outages or changed evidence never extend visibility. */ }
            }
            return { examined: rows.length, queried, refreshed, hidden };
        } finally { running = false; }
    }
    return { refresh };
}
module.exports = { createNoKillRefresh };
