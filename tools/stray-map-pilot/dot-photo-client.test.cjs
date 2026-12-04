'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepare } = require('./dot-submit.cjs');
const { sha } = require('./photo-contract.cjs');
const { deliver } = require('./dot-photo-client.cjs');

test('waits for Flickr storage and returns the same receipt', async () => {
    const now = '2026-11-27T00:00:00.000Z';
    const { key, payload } = prepare({ impound_no: 'synthetic-client', data_source: 'Regional Animal Services of King County',
        state: 'WA', record_type: 'FOUND', animal_type: 'Dog', date_type: 'Date Found', date: '2026-11-25T00:00:00.000' });
    const image = Buffer.from('synthetic-photo');
    const body = Buffer.from(JSON.stringify({ tip: payload,
        sourceEvidence: { status: 'ACTIVE', checkedAt: now, caseUrl: 'https://data.kingcounty.gov/resource/azpa-gwmk/synthetic-client', recordKey: key },
        photo: { content: image.toString('base64'), mime: 'image/jpeg', sha256: sha(image), rights: null,
            verification: { recordKey: key, originalSha256: sha(image), originalCapture: true, sameAnimalConfirmed: true,
                animalRecognizable: true, noFacesOrPlates: true, noPersonalData: true, noSensitiveVisualLocation: true } } }));
    const id = 'photo_' + '1'.repeat(32);
    let reads = 0, creates = 0;
    const request = async (_url, options) => {
        if (options.method === 'PUT') return new Response('{}', { status: 202 });
        reads++;
        if (reads === 1) return Response.json({ status: 'OPEN', expiresAt: '2026-11-27T00:04:00.000Z' });
        return Response.json({ success: true, receipt: { id, photoStorage: { provider: 'flickr', status: reads === 2 ? 'PENDING' : 'STORED' } } });
    };
    const result = await deliver(body, 'a'.repeat(40), { request, clock: () => Date.parse(now), wait: async () => {},
        createBranch: async () => { creates++; } });
    assert.equal(creates, 1);
    assert.equal(reads, 3);
    assert.equal(result.receipt.id, id);
    assert.equal(result.receipt.photoStorage.status, 'STORED');
});
