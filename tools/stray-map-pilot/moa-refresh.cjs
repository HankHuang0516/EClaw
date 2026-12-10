'use strict';

const { API_URL, prepareMoa } = require('./moa-source.cjs');

const MAX_SNAPSHOT_BYTES = 30 * 1024 * 1024;

function createMoaRefresh({ pool, ready, enabled, request = fetch, now = () => new Date().toISOString() }) {
    let running = false;
    async function refresh() {
        if (running || !enabled()) return;
        running = true;
        try {
            await ready();
            if (!enabled()) return;
            const tracked = await pool.query(`SELECT record_key FROM stray_dot_photo_v1.tips
                WHERE publisher='tw-moa' AND dataset='animal-shelter' AND withdrawn_at IS NULL
                    AND evidence#>>'{sourceEvidence,status}'='ACTIVE'`);
            const trackedKeys = new Set(tracked.rows.map(row => row.record_key));
            if (!trackedKeys.size) return { checkedAt: now(), refreshed: 0 };
            const response = await request(API_URL, { redirect: 'error', signal: AbortSignal.timeout(30000) });
            if (!response.ok || !response.body) throw Error('MOA_SOURCE_UNAVAILABLE');
            const chunks = [];
            let size = 0;
            for await (const chunk of response.body) {
                size += chunk.length;
                if (size > MAX_SNAPSHOT_BYTES) throw Error('MOA_SNAPSHOT_TOO_LARGE');
                chunks.push(Buffer.from(chunk));
            }
            const rows = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (!Array.isArray(rows) || rows.length === 0) throw Error('MOA_SNAPSHOT_INCOMPLETE');
            const found = new Map(), duplicates = new Set();
            for (const row of rows) {
                const candidate = prepareMoa(row);
                if (!candidate || !trackedKeys.has(candidate.recordKey)) continue;
                if (found.has(candidate.recordKey)) duplicates.add(candidate.recordKey);
                found.set(candidate.recordKey, { record_key: candidate.recordKey,
                    region: candidate.tip.location.regionCode, photo_url: candidate.imageUrl });
            }
            for (const key of duplicates) found.delete(key);
            if (!enabled()) return;
            const checkedAt = now();
            if (!Number.isFinite(Date.parse(checkedAt)) || new Date(checkedAt).toISOString() !== checkedAt) throw Error('INVALID_CLOCK');
            if (!enabled()) return;
            const result = await pool.query(`UPDATE stray_dot_photo_v1.tips t
                SET visible_until=GREATEST(t.visible_until,$1::timestamptz + interval '15 minutes'),
                    evidence=jsonb_set(t.evidence,'{sourceEvidence,checkedAt}',to_jsonb($3::text))
                FROM jsonb_to_recordset($2::jsonb) AS source(record_key text, region text, photo_url text)
                WHERE t.publisher='tw-moa' AND t.dataset='animal-shelter' AND t.record_key=source.record_key
                    AND t.withdrawn_at IS NULL AND t.evidence#>>'{sourceEvidence,status}'='ACTIVE'
                    AND t.evidence#>>'{sourceEvidence,photoUrl}'=source.photo_url
                    AND t.payload#>>'{location,regionCode}'=source.region`, [checkedAt, JSON.stringify([...found.values()]), checkedAt]);
            return { checkedAt, refreshed: result.rowCount };
        } finally { running = false; }
    }
    return { refresh };
}

module.exports = { createMoaRefresh };
