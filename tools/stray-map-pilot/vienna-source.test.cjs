'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { parseFeed, keyFor, FEED_URL } = require('./vienna-source.cjs');
const { validatePhotoSubmission } = require('./photo-contract.cjs');

const item = (id, kind = '02_Katzen', photo = '100') => `<item><title>Example</title><description>${kind}</description>
  <guid isPermaLink="false">${id}</guid><dc:date>2026-11-25</dc:date>
  <cal:location>Private street must not be projected</cal:location>
  <media:thumbnail url="/fundundvergabetiere/internet/Bild/Thumbnail/${photo}"/></item>`;
const feed = body => `<?xml version="1.0"?><rss xmlns:dc="https://example.invalid/dc" xmlns:cal="https://example.invalid/cal" xmlns:media="https://example.invalid/media"><channel><title>Fundtiere wien.at</title>${body}</channel></rss>`;

test('official feed projection uses country, coarse region, local language and city attribution', () => {
    const [cat, dog] = parseFeed(feed(item('11') + item('12', '01_Hunde')));
    assert.equal(cat.tip.location.regionCode, 'AT-9');
    assert.equal(cat.tip.display.locale, 'de-AT');
    assert.equal(cat.tip.report.type, 'FOUND');
    assert.equal(cat.tip.report.locationMeaning, 'FOUND_AT');
    assert.equal(cat.tip.observation.precision, 'UNKNOWN');
    assert.equal(cat.tip.animal.kind, 'CAT');
    assert.equal(dog.tip.animal.kind, 'DOG');
    assert.equal(cat.rights.license, 'CC_BY_4_0');
    assert.equal(cat.sourceEvidence.caseUrl, FEED_URL);
    assert.equal(cat.recordKey, keyFor('11'));
    assert.doesNotMatch(JSON.stringify(cat), /Private street/);
});

test('existing photo contract accepts the synthetic source envelope', () => {
    const c = parseFeed(feed(item('11')))[0];
    const bytes = Buffer.alloc(2048, 65), sha = createHash('sha256').update(bytes).digest('hex');
    const photo = { content: bytes.toString('base64'), mime: 'image/jpeg', sha256: sha, rights: c.rights,
        verification: { recordKey: c.recordKey, originalSha256: sha, originalCapture: true, sameAnimalConfirmed: true,
            animalRecognizable: true, noFacesOrPlates: true, noPersonalData: true, noSensitiveVisualLocation: true } };
    const now = '2026-12-05T12:00:00.000Z';
    const raw = Buffer.from(JSON.stringify({ tip: c.tip, sourceEvidence: { status: 'ACTIVE', checkedAt: now,
        ...c.sourceEvidence }, photo, publicDetails: c.publicDetails }));
    assert.equal(validatePhotoSubmission(raw, { now, key: c.recordKey }).success, true);
});

test('duplicate identifiers and invalid species or photo path do not produce candidates', () => {
    assert.deepEqual(parseFeed(feed(item('11') + item('11') + item('12', '03_Andere Tiere')
        + item('13', '02_Katzen', '../unsafe') + item('14', '01_Hunde'))).map(x => x.id), ['14']);
    assert.deepEqual(parseFeed(feed(item('11', '03_Andere Tiere') + item('11'))), []);
});

test('malformed, non-city or entity-bearing feeds fail closed', () => {
    for (const xml of ['', '<rss>', '<!DOCTYPE rss [<!ENTITY a "x">]><rss/>',
        '<rss><channel><title>Other source</title><item/></channel></rss>']) {
        assert.throws(() => parseFeed(xml), /VIENNA_FEED_/);
    }
});
