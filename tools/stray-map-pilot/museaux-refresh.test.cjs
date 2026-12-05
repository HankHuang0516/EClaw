'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createMuseauxRefresh } = require('./museaux-refresh.cjs');
const { prepareMuseaux, MCP_URL, GEO_URL } = require('./museaux-source.cjs');
const id = '11111111-2222-4333-8444-555555555555', photoId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const record = { id, statut: 'Trouvé', espece: 'Chien', commune: 'Exemple',
    url: `https://missionmuseaux.fr/fiches/${id}/contact`,
    photo: `https://missionmuseaux.fr/storage/v1/object/public/photos/importees/${photoId}.webp` };
const source = prepareMuseaux(record, 'FR-ARA'), picture = Buffer.from('synthetic image');
const row = { record_key: source.recordKey, case_url: source.caseUrl, photo_url: source.imageUrl,
    original_sha: createHash('sha256').update(picture).digest('hex'), region: 'FR-ARA' };
const at = '2026-01-02T03:04:05.000Z';
function harness(result, options = {}) {
    const updates = [], pauses = [];
    const pool = { query: async (sql, values) => {
        if (/^SELECT/.test(sql.trim())) return { rows: options.rows || [row] };
        updates.push({ sql, values }); return { rowCount: 1 };
    } };
    const request = async (url, config) => {
        assert.equal(config.redirect, 'error');
        if (url === MCP_URL) {
            if (options.status) return new Response('', { status: options.status });
            if (options.offline) throw Error('offline');
            return Response.json({ result });
        }
        if (url.startsWith(GEO_URL + '?')) return Response.json(options.geo || [{ nom: 'Exemple', codeRegion: '84' }]);
        assert.equal(url, source.imageUrl);
        return new Response(options.image || picture);
    };
    return { updates, pauses, worker: createMuseauxRefresh({ pool, ready: async () => {}, enabled: () => true,
        request, now: () => at, wait: async ms => pauses.push(ms) }) };
}
test('refreshes only a live matching case, official region and original picture', async () => {
    const h = harness({ structuredContent: record }), stats = await h.worker.refresh();
    assert.equal(stats.refreshed, 1); assert.match(h.updates[0].sql, /GREATEST/); assert.equal(h.updates[0].values[8], at);
});
test('explicit removed case immediately hides its image and card', async () => {
    const h = harness({ content: [{ type: 'text', text: "Cette annonce n'existe pas ou n'est plus publique. Consultez la recherche." }] });
    assert.equal((await h.worker.refresh()).hidden, 1); assert.match(h.updates[0].sql, /LEAST/);
});
test('outage, source throttling, ambiguous geography and changed evidence fail closed', async () => {
    for (const h of [harness({}, { offline: true }), harness({}, { status: 429 }),
        harness({ structuredContent: record }, { image: Buffer.from('other') }),
        harness({ structuredContent: record }, { geo: [{ nom: 'Exemple', codeRegion: '93' }] }),
        harness({ structuredContent: { ...record, statut: 'Perdu' } })]) {
        assert.equal((await h.worker.refresh()).refreshed, 0); assert.equal(h.updates.length, 0);
    }
});
test('bounded serial requests reject forged keys', async () => {
    const h = harness({ structuredContent: record }, { rows: [row, row, { ...row, record_key: '0'.repeat(64) }] });
    assert.equal((await h.worker.refresh()).queried, 2); assert.deepEqual(h.pauses, [4000]);
});
