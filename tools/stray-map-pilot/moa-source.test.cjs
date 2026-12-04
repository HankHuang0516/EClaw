'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepareMoa } = require('./moa-source.cjs');
const { validateTip } = require('../stray-map-intake/contract');

test('adapts an open synthetic shelter record without inventing a time or exposing the address', () => {
    const row = { animal_id: '12345', animal_kind: '狗', animal_status: 'OPEN',
        animal_foundplace: '臺北市合成路一號', album_file: 'https://www.pet.gov.tw/synthetic.jpg',
        animal_subid: 'PRIVATE-SYNTHETIC', shelter_tel: '0912345678' };
    const candidate = prepareMoa(row);
    assert.equal(candidate.tip.location.regionCode, 'TW-TPE');
    assert.equal(candidate.tip.observation.precision, 'UNKNOWN');
    assert.equal(candidate.tip.report.type, 'FOUND');
    assert.equal(candidate.tip.display.locale, 'zh-TW');
    assert.equal(candidate.sourceEvidence.photoUrl, row.album_file);
    assert.equal(candidate.publicDetails.claimMethod, 'TAIWAN_SHELTER_SEARCH');
    assert.equal(candidate.publicDetails.caseReference, row.animal_subid);
    assert.doesNotMatch(JSON.stringify(candidate.tip), /合成路|PRIVATE-SYNTHETIC|0912345678/);
    assert.equal(prepareMoa({ ...row, animal_foundplace: '台北市另一地' }).recordKey, candidate.recordKey);
    const policy = { verified: true, publisherId: 'tw-moa', datasetId: 'animal-shelter',
        origin: 'https://data.gov.tw', pathPrefix: '/source/', allowedRegions: ['TW-TPE'] };
    assert.equal(validateTip(Buffer.from(JSON.stringify(candidate.tip)), { submittedAt: '2026-12-04T00:00:00.000Z', sourcePolicy: policy }).success, true);
    for (const overrides of [{ animal_status: 'CLOSED' }, { animal_foundplace: '未知' },
        { animal_foundplace: '臺北市新北市' }, { album_file: 'http://www.pet.gov.tw/a.jpg' },
        { album_file: 'https://other.example.org/a.jpg' }, { animal_id: 'bad-id' }]) {
        assert.equal(prepareMoa({ ...row, ...overrides }), null);
    }
});

test('uses only a uniquely named official district at the start of a found place', () => {
    const row = { animal_id: '12345', animal_kind: '狗', animal_status: 'OPEN',
        animal_foundplace: '松山區合成路一號', album_file: 'https://www.pet.gov.tw/synthetic.jpg' };
    const candidate = prepareMoa(row);
    assert.equal(candidate.tip.location.regionCode, 'TW-TPE');
    assert.doesNotMatch(JSON.stringify(candidate.tip), /松山區|合成路/);
    assert.equal(prepareMoa({ ...row, animal_foundplace: '中正區測試路' }), null);
    assert.equal(prepareMoa({ ...row, animal_foundplace: '未知松山區' }), null);
});
