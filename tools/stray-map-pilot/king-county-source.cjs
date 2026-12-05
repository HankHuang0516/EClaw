'use strict';
const { createHash } = require('node:crypto');
const { SOURCE } = require('./dot-identity.cjs');
const sha = value => createHash('sha256').update(value).digest('hex');
const CASE_PREFIX = 'https://data.kingcounty.gov/resource/azpa-gwmk/';
const CASE_ID = /^row-[a-z\d]{4}[-._~][a-z\d]{4}[-._~][a-z\d]{4}\.json$/;
const FACILITY_ID = 'KING_COUNTY_PET_ADOPTION_CENTER';
const FACILITY_EXACT_LOCATION = 'King County Pet Adoption Center 21615 64TH AVE S KENT, WA 98032';
function candidateRecordKey(row, scope = SOURCE) {
    if (typeof row?.impound_no !== 'string' || !/^[a-zA-Z0-9-]{1,32}$/.test(row.impound_no)) return null;
    return sha(JSON.stringify([scope.publisherId, scope.datasetId, row.impound_no]));
}
function sourceRecordKey(row, scope = SOURCE) {
    if (row?.data_source !== 'Regional Animal Services of King County' || row.record_type !== 'FOUND') return null;
    return candidateRecordKey(row, scope);
}
function shelterEvidence(row, caseUrl) {
    const key = sourceRecordKey(row);
    if (!key || typeof caseUrl !== 'string' || !caseUrl.startsWith(CASE_PREFIX) || !CASE_ID.test(caseUrl.slice(CASE_PREFIX.length))
        || row.state !== 'WA' || !['Cat', 'Dog'].includes(row.animal_type) || row.date_type !== 'Received on'
        || typeof row.current_location !== 'string' || !row.current_location.startsWith('King County Pet Adoption Center ')) return null;
    const date = typeof row.date === 'string' && /^(\d{4}-\d{2}-\d{2})T00:00:00\.000$/.exec(row.date)?.[1];
    if (!date || !Number.isFinite(+new Date(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return null;
    let photo, link;
    try { photo = new URL(row.image?.url); link = new URL(row.link?.url); } catch { return null; }
    if (photo.protocol !== 'https:' || photo.hostname !== 'petharbor.com' || photo.port || photo.username || photo.password || photo.hash
        || photo.pathname.toLowerCase() !== '/get_image.asp' || [...photo.searchParams.keys()].length !== 3
        || photo.searchParams.getAll('RES').length !== 1 || photo.searchParams.get('RES') !== 'Detail'
        || photo.searchParams.getAll('LOCATION').length !== 1 || photo.searchParams.get('LOCATION') !== 'KING'
        || photo.searchParams.getAll('ID').length !== 1 || !/^A\d{1,12}$/.test(photo.searchParams.get('ID') || '')) return null;
    const animalId = photo.searchParams.get('ID');
    if (link.protocol !== 'https:' || link.hostname !== 'petharbor.com' || link.port || link.username || link.password || link.hash
        || link.pathname.toLowerCase() !== '/pet.asp' || [...link.searchParams.keys()].length !== 1
        || link.searchParams.get('uaid') !== `KING.${animalId}`) return null;
    const image = new URL('https://petharbor.com/get_image.asp');
    image.searchParams.set('RES', 'Detail'); image.searchParams.set('LOCATION', 'KING'); image.searchParams.set('ID', animalId);
    return { key, date, imageUrl: image.href };
}
module.exports = { CASE_PREFIX, CASE_ID, FACILITY_ID, FACILITY_EXACT_LOCATION, candidateRecordKey, sourceRecordKey, shelterEvidence };
