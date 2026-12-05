'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepareMuseaux, regionFromOfficial, keyFor } = require('./museaux-source.cjs');
const { validatePhotoSubmission, sha } = require('./photo-contract.cjs');
const { publicCard } = require('./photo-intake.cjs');
const id = '11111111-2222-4333-8444-555555555555';
const photoId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
function fixture() { return { id, statut: 'Trouvé', espece: 'Chien', commune: 'Exemple',
    url: `https://missionmuseaux.fr/fiches/${id}/contact`,
    photo: `https://missionmuseaux.fr/storage/v1/object/public/photos/importees/${photoId}.webp` }; }
test('uses only an unambiguous official coarse region and rejects truncated results', () => {
    assert.equal(regionFromOfficial('Exemple', [{ nom: 'Exemple', codeRegion: '84' }]), 'FR-ARA');
    assert.equal(regionFromOfficial('Exemple', [{ nom: 'Exemple', codeRegion: '84' }, { nom: 'Exemple', codeRegion: '93' }]), null);
    assert.equal(regionFromOfficial('Exemple', [{ nom: 'Autre', codeRegion: '84' }]), null);
    assert.equal(regionFromOfficial('Exemple', Array.from({ length: 100 }, () => ({ nom: 'Exemple', codeRegion: '84' }))), null);
});
test('accepts only a found report with exact safe provider case and image URLs', () => {
    const s = prepareMuseaux(fixture(), 'FR-ARA');
    assert.equal(s.recordKey, keyFor(id)); assert.equal(s.tip.display.locale, 'fr-FR');
    assert.equal(s.tip.observation.precision, 'UNKNOWN');
    for (const changes of [{ statut: 'Perdu' }, { espece: 'Oiseau' }, { id: 'bad' }, { commune: 'x'.repeat(121) },
        { url: `https://attacker.example/fiches/${id}/contact` }, { url: fixture().url + '?x=1' },
        { photo: `https://missionmuseaux.fr/storage/v1/object/public/photos/importees/${photoId}.webp?private=1` },
        { photo: `https://attacker.example/storage/v1/object/public/photos/importees/${photoId}.webp` }]) {
        assert.equal(prepareMuseaux({ ...fixture(), ...changes }, 'FR-ARA'), null);
    }
    assert.equal(prepareMuseaux(fixture(), null), null);
});
test('synthetic photo contract preserves source link and omits private key', () => {
    const s = prepareMuseaux(fixture(), 'FR-ARA'), b = Buffer.from('synthetic'), hash = sha(b), at = '2026-01-02T03:04:05.000Z';
    const body = { tip: s.tip, sourceEvidence: { status: 'ACTIVE', checkedAt: at, caseUrl: s.caseUrl, recordKey: s.recordKey, photoUrl: s.imageUrl },
        photo: { content: b.toString('base64'), mime: 'image/webp', sha256: hash, rights: null,
            verification: { recordKey: s.recordKey, originalSha256: hash, originalCapture: true, sameAnimalConfirmed: true,
                animalRecognizable: true, noFacesOrPlates: true, noPersonalData: true, noSensitiveVisualLocation: true } }, publicDetails: s.publicDetails };
    assert.equal(validatePhotoSubmission(Buffer.from(JSON.stringify(body)), { now: at, key: s.recordKey }).success, true);
    const card = publicCard({ id: 'photo_' + '2'.repeat(32), payload: s.tip, rights: null, public_details: s.publicDetails,
        case_url: s.caseUrl, case_status: 'ACTIVE', case_checked_at: at, visible_until: '2026-01-02T03:19:05.000Z' });
    assert.equal(card.source.label, 'Mission Museaux'); assert.equal(card.source.url, s.caseUrl);
    assert.equal(card.location.regionCode, 'FR-ARA');
    assert.equal(card.mapMarkerEligible, false); assert.doesNotMatch(JSON.stringify(card), new RegExp(s.recordKey));
});
