'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createNoKillRefresh } = require('./nokill-refresh.cjs');
const { prepareNoKill, MCP_URL } = require('./nokill-source.cjs');

const picture = Buffer.from('synthetic image bytes for matching only');
const record = { id: 987654, section: 'found', species: 'dog', country: 'US', state: 'WA',
    url: 'https://www.nokillnetwork.org/lostandfound/washington/seattle/dog-unknown-987654',
    photos: ['https://media.nokillnetwork.org/listings/lost_found/987654/1-aabbccdd.webp'] };
const source = prepareNoKill(record);
const row = { record_key: source.recordKey, case_url: source.caseUrl, photo_url: source.imageUrl,
    original_sha: createHash('sha256').update(picture).digest('hex'), region: 'US-WA' };
const at = '2026-01-02T03:04:05.000Z';
function harness(result, options = {}) {
    const updates = [], pauses = [];
    const pool = { query: async (sql, values) => {
        if (/^SELECT/.test(sql.trim())) return { rows: options.rows || [row] };
        updates.push({ sql, values }); return { rowCount: 1 };
    } };
    const request = async url => {
        if (url === MCP_URL) {
            if (options.status) return new Response('', { status: options.status });
            if (options.offline) throw Error('offline');
            return Response.json({ result: { structuredContent: result } });
        }
        assert.equal(url, source.imageUrl);
        return new Response(options.image || picture);
    };
    return { updates, pauses, worker: createNoKillRefresh({ pool, ready: async () => {}, enabled: () => true,
        request, now: () => at, wait: async ms => pauses.push(ms) }) };
}
test('refreshes only the same live report and original bytes', async () => {
    const h = harness(record), stats = await h.worker.refresh();
    assert.equal(stats.refreshed, 1); assert.equal(h.updates.length, 1);
    assert.match(h.updates[0].sql, /GREATEST/);
    assert.equal(h.updates[0].values[0], at);
});
test('explicit source removal hides the public card', async () => {
    const h = harness({ error: 'No live pet with that id. It may have been adopted, reunited or removed.' });
    const stats = await h.worker.refresh();
    assert.equal(stats.hidden, 1); assert.match(h.updates[0].sql, /LEAST/);
});
test('outage, changed image, another state and source throttling never extend visibility', async () => {
    for (const h of [harness(record, { offline: true }), harness(record, { image: Buffer.from('changed') }),
        harness({ ...record, state: 'CA' }), harness(record, { status: 429 })]) {
        const stats = await h.worker.refresh();
        assert.equal(stats.refreshed, 0); assert.equal(h.updates.length, 0);
    }
});
test('throttles source requests and never queries a forged identity', async () => {
    const h = harness(record, { rows: [row, row, { ...row, record_key: '0'.repeat(64) }] });
    const stats = await h.worker.refresh();
    assert.equal(stats.queried, 2); assert.deepEqual(h.pauses, [4000]);
});
