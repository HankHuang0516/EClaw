'use strict';

const { createHash } = require('node:crypto');
const PUBLISHER = 'nokill-network';
const DATASET = 'lost-found';
const MCP_URL = 'https://www.nokillnetwork.org/mcp';
const STATES = new Set('AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' '));
const UNKNOWN = Object.freeze({ precision: 'UNKNOWN', value: null, timeZone: null });
const keyFor = id => createHash('sha256').update(JSON.stringify([PUBLISHER, DATASET, String(id)])).digest('hex');

// Only the provider's live found listing and its own image namespace are accepted.
function prepareNoKill(row) {
    if (!row || !Number.isSafeInteger(row.id) || row.id < 1 || row.section !== 'found'
        || !['dog', 'cat'].includes(row.species) || row.country !== 'US' || !STATES.has(row.state)
        || !Array.isArray(row.photos) || typeof row.photos[0] !== 'string' || typeof row.url !== 'string') return null;
    let page, photo;
    try { page = new URL(row.url); photo = new URL(row.photos[0]); } catch { return null; }
    const clean = u => u.protocol === 'https:' && !u.username && !u.password && !u.port && !u.search && !u.hash;
    const pagePattern = new RegExp(`^/lostandfound/[a-z-]+/[a-z0-9-]+/${row.species}-[a-z0-9-]*-${row.id}$`);
    const photoPattern = new RegExp(`^/listings/lost_found/${row.id}/[0-9]+-[a-f0-9]{8}\\.(?:webp|jpe?g|png)$`);
    if (!clean(page) || page.hostname !== 'www.nokillnetwork.org' || page.href !== row.url || !pagePattern.test(page.pathname)
        || !clean(photo) || photo.hostname !== 'media.nokillnetwork.org' || photo.href !== row.photos[0]
        || !photoPattern.test(photo.pathname)) return null;
    const recordKey = keyFor(row.id), kind = row.species === 'dog' ? 'DOG' : 'CAT';
    return { id: row.id, recordKey, imageUrl: photo.href, caseUrl: page.href,
        tip: { schemaVersion: 3, thirdParty: true, selfWitness: false,
            source: { publisherId: PUBLISHER, datasetId: DATASET, recordKey, url: null, publishedAt: UNKNOWN },
            observation: UNKNOWN, animal: { kind, count: null, condition: 'UNKNOWN' },
            location: { countryCode: 'US', regionCode: `US-${row.state}`, sensitivity: 'NONE' },
            display: { locale: 'en-US', title: `Found ${row.species} report`,
                description: 'The nØkill Network lists this animal as found. Follow the source link for current details.' },
            photos: [], report: { type: 'FOUND', locationMeaning: 'FOUND_AT', custody: { status: 'UNKNOWN', asOf: UNKNOWN } } },
        publicDetails: { features: [], publishCaseLink: true, claimMethod: null } };
}
module.exports = { PUBLISHER, DATASET, MCP_URL, keyFor, prepareNoKill };
