'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validPublicDetails } = require('./photo-contract.cjs');
const { publicCard } = require('./photo-intake.cjs');

test('official Montgomery claim guidance exposes a public animal number, not source address or private key', () => {
    const url = 'https://data.montgomerycountymd.gov/resource/e54u-qx42/row-abcd-efgh.ijkl.json';
    const details = { features: [], publishCaseLink: false, claimMethod: 'MONTGOMERY_LOST_PET', caseReference: 'A123456' };
    assert.equal(validPublicDetails(details, url, true), true);
    for (const changed of [
        { ...details, caseReference: 'Jane Smith' }, { ...details, caseReference: 'A1234567890123' },
        { ...details, claimMethod: 'https://evil.example/' },
    ]) assert.equal(validPublicDetails(changed, url, true), false);
    assert.equal(validPublicDetails(details, 'https://evil.example/row-abcd-efgh.ijkl.json', true), false);
    assert.equal(validPublicDetails(details, url + '?private=1', true), false);
    const card = publicCard({ id: 'photo_' + '1'.repeat(32), payload: {
        source: { publisherId: 'montgomery-md', datasetId: 'adoptable-strays', recordKey: 'private-key' },
        report: { type: 'FOUND' }, animal: { kind: 'DOG' }, display: { title: 'Stray dog', description: 'County shelter', locale: 'en-US' },
        observation: { precision: 'UNKNOWN', value: null, timeZone: null }, location: { countryCode: 'US', regionCode: 'US-MD' },
    }, rights: null, public_details: details, case_url: url, case_status: 'ACTIVE',
    case_checked_at: '2026-12-04T00:00:00.000Z', visible_until: '2026-12-04T00:15:00.000Z' });
    assert.equal(card.source.url, null);
    assert.equal(card.source.reference, 'A123456');
    assert.equal(card.claim.url, 'https://www3.montgomerycountymd.gov/311/Solutions.aspx?SolutionId=1-ITHFA');
    assert.equal(card.location.regionCode, 'US-MD');
    assert.doesNotMatch(JSON.stringify(card), /private-key|row-abcd/);
});

test('observed Socrata row separators stay within the exact King County dataset', () => {
    const details = { features: [], publishCaseLink: true, claimMethod: 'KING_COUNTY_LOST_PET' };
    for (const row of ['row-abcd-efgh.ijkl', 'row-abcd.efgh.ijkl', 'row-abcd_efgh~ijkl', 'row-abcd-efgh-ijkl']) {
        assert.equal(validPublicDetails(details, `https://data.kingcounty.gov/resource/azpa-gwmk/${row}.json`, false), true);
    }
    for (const url of ['https://data.kingcounty.gov/resource/other/row-abcd-efgh.ijkl.json',
        'https://other.example/resource/azpa-gwmk/row-abcd-efgh.ijkl.json',
        'https://data.kingcounty.gov/resource/azpa-gwmk/row-abcd-efgh.ijkl.json?private=1']) {
        assert.equal(validPublicDetails(details, url, false), false);
    }
});
