'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { keyFor, prepareNoKill } = require('./nokill-source.cjs');
const { validatePhotoSubmission, sha } = require('./photo-contract.cjs');
const { publicCard } = require('./photo-intake.cjs');

function fixture() { return { id: 987654, section: 'found', species: 'dog', country: 'US', state: 'WA',
    url: 'https://www.nokillnetwork.org/lostandfound/washington/seattle/dog-unknown-987654',
    photos: ['https://media.nokillnetwork.org/listings/lost_found/987654/1-aabbccdd.webp'] }; }
test('a live found report preserves source link, coarse state and unknown event time', () => {
    const value = prepareNoKill(fixture());
    assert.equal(value.recordKey, keyFor(987654));
    assert.equal(value.tip.location.regionCode, 'US-WA');
    assert.equal(value.tip.observation.precision, 'UNKNOWN');
    assert.equal(value.tip.report.custody.status, 'UNKNOWN');
    assert.equal(value.publicDetails.publishCaseLink, true);
    assert.equal(value.tip.source.url, null);
});
test('refuses lost, unlocated, mismatched or redirected image and page shapes', () => {
    const cases = [
        { section: 'lost' }, { state: 'ZZ' }, { id: 987655 }, { country: 'CA' }, { photos: [] },
        { url: 'https://attacker.example/lostandfound/washington/seattle/dog-unknown-987654' },
        { url: fixture().url + '?next=x' },
        { photos: ['https://media.nokillnetwork.org/listings/lost_found/987655/1-aabbccdd.webp'] },
        { photos: ['https://attacker.example/listings/lost_found/987654/1-aabbccdd.webp'] },
    ];
    for (const changes of cases) assert.equal(prepareNoKill({ ...fixture(), ...changes }), null);
});
test('synthetic intake and public card retain required attribution without a private record key', () => {
    const source = prepareNoKill(fixture()), bytes = Buffer.from('synthetic'), hash = sha(bytes);
    const at = '2026-01-02T03:04:05.000Z';
    const body = { tip: source.tip, sourceEvidence: { status: 'ACTIVE', checkedAt: at, caseUrl: source.caseUrl,
        recordKey: source.recordKey, photoUrl: source.imageUrl },
    photo: { content: bytes.toString('base64'), mime: 'image/webp', sha256: hash, rights: null,
        verification: { recordKey: source.recordKey, originalSha256: hash, originalCapture: true,
            sameAnimalConfirmed: true, animalRecognizable: true, noFacesOrPlates: true, noPersonalData: true,
            noSensitiveVisualLocation: true } }, publicDetails: source.publicDetails };
    assert.equal(validatePhotoSubmission(Buffer.from(JSON.stringify(body)), { now: at, key: source.recordKey }).success, true);
    const card = publicCard({ id: 'photo_' + '1'.repeat(32), payload: source.tip, rights: null,
        public_details: source.publicDetails, case_url: source.caseUrl, case_status: 'ACTIVE',
        case_checked_at: at, visible_until: '2026-01-02T03:19:05.000Z' });
    assert.equal(card.source.label, 'The nØkill Network');
    assert.equal(card.source.url, source.caseUrl);
    assert.equal(card.location.regionCode, 'US-WA');
    assert.equal(card.mapMarkerEligible, false);
    assert.doesNotMatch(JSON.stringify(card), new RegExp(source.recordKey));
});
