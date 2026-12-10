'use strict';

const { PUBLISHER, DATASET, FEED_URL, MAX_FEED_BYTES, parseFeed } = require('./vienna-source.cjs');

function createViennaRefresh({ pool, ready, enabled, request = fetch, now = () => new Date().toISOString() }) {
    let running = false;
    async function refresh() {
        if (running || !enabled()) return;
        running = true;
        try {
            await ready();
            if (!enabled()) return;
            const tracked = await pool.query(`SELECT record_key FROM stray_dot_photo_v1.tips
                WHERE publisher=$1 AND dataset=$2 AND withdrawn_at IS NULL
                    AND evidence#>>'{sourceEvidence,status}'='ACTIVE'`, [PUBLISHER, DATASET]);
            const keys = new Set(tracked.rows.map(row => row.record_key));
            if (!keys.size) return { checkedAt: now(), refreshed: 0 };
            const response = await request(FEED_URL, { redirect: 'error', signal: AbortSignal.timeout(30000) });
            if (!response.ok || !response.body) throw Error('VIENNA_SOURCE_UNAVAILABLE');
            const chunks = []; let size = 0;
            for await (const chunk of response.body) {
                size += chunk.length;
                if (size > MAX_FEED_BYTES) throw Error('VIENNA_FEED_TOO_LARGE');
                chunks.push(Buffer.from(chunk));
            }
            const rows = parseFeed(Buffer.concat(chunks).toString('utf8'))
                .filter(row => keys.has(row.recordKey))
                .map(row => ({ record_key: row.recordKey, photo_url: row.imageUrl }));
            if (!enabled()) return;
            const checkedAt = now();
            if (!Number.isFinite(Date.parse(checkedAt)) || new Date(checkedAt).toISOString() !== checkedAt) throw Error('INVALID_CLOCK');
            if (!enabled()) return;
            // Missing, duplicated, malformed and changed-photo records receive no
            // extension. Outages never establish closure or a reunion.
            const result = await pool.query(`UPDATE stray_dot_photo_v1.tips t
                SET visible_until=GREATEST(t.visible_until,$1::timestamptz + interval '15 minutes'),
                    evidence=jsonb_set(t.evidence,'{sourceEvidence,checkedAt}',to_jsonb($3::text))
                FROM jsonb_to_recordset($2::jsonb) AS source(record_key text, photo_url text)
                WHERE t.publisher='city-vienna' AND t.dataset='found-animals' AND t.record_key=source.record_key
                    AND t.withdrawn_at IS NULL AND t.evidence#>>'{sourceEvidence,status}'='ACTIVE'
                    AND t.evidence#>>'{sourceEvidence,photoUrl}'=source.photo_url
                    AND t.payload#>>'{location,regionCode}'='AT-9'`, [checkedAt, JSON.stringify(rows), checkedAt]);
            return { checkedAt, refreshed: result.rowCount };
        } finally { running = false; }
    }
    return { refresh };
}

module.exports = { createViennaRefresh };
