'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { install } = require('./photo-intake.cjs');

test('batch and legacy source workers cannot both be enabled', async () => {
    const base = { verifyRead: async () => null, verifyWrite: async () => null };
    await assert.rejects(install({}, { ...base, museauxRefresh: true, museauxBatchRefresh: true }), /INVALID_MUSEAUX_REFRESH_CONFIGURATION/);
    await assert.rejects(install({}, { ...base, museauxRefresh: false, museauxBatchRefresh: 'true' }), /INVALID_MUSEAUX_REFRESH_CONFIGURATION/);
    await assert.rejects(install({}, { ...base, museauxRefresh: true, museauxIndividualRefresh: true }), /INVALID_MUSEAUX_REFRESH_CONFIGURATION/);
    await assert.rejects(install({}, { ...base, museauxRefresh: false, museauxBatchRefresh: true, museauxIndividualRefresh: true }), /INVALID_MUSEAUX_REFRESH_CONFIGURATION/);
    await assert.rejects(install({}, { ...base, museauxRefresh: false, museauxIndividualRefresh: 'true' }), /INVALID_MUSEAUX_REFRESH_CONFIGURATION/);
});
