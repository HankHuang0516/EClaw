'use strict';

const { createHash } = require('node:crypto');
const { XMLParser, XMLValidator } = require('fast-xml-parser');

const PUBLISHER = 'city-vienna';
const DATASET = 'found-animals';
const FEED_URL = 'https://www.wien.gv.at/fundundvergabetiere/internet/rssfeed.xml';
const CREDIT_URL = 'https://www.data.gv.at/katalog/datasets/dcb4ba1d-94c6-48b9-82c9-e315bd0e8f31';
const LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';
const MAX_FEED_BYTES = 2 * 1024 * 1024;
const UNKNOWN = Object.freeze({ precision: 'UNKNOWN', value: null, timeZone: null });
const keyFor = id => createHash('sha256').update(JSON.stringify([PUBLISHER, DATASET, String(id)])).digest('hex');

// The city publishes current found-animal entries as RSS. Do not copy addresses,
// contact details or descriptive free text from this feed into a public card.
function parseFeed(xml) {
    if (typeof xml !== 'string' || Buffer.byteLength(xml) > MAX_FEED_BYTES
        || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml) || XMLValidator.validate(xml) !== true) {
        throw Error('VIENNA_FEED_INVALID');
    }
    const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false, processEntities: false });
    const channel = parser.parse(xml)?.rss?.channel;
    if (!channel || channel.title !== 'Fundtiere wien.at' || !channel.item) throw Error('VIENNA_FEED_INCOMPLETE');
    const rows = Array.isArray(channel.item) ? channel.item : [channel.item];
    if (rows.length > 10000) throw Error('VIENNA_FEED_TOO_LARGE');
    const found = new Map(), seen = new Set();
    for (const row of rows) {
        const id = typeof row?.guid === 'string' ? row.guid : row?.guid?.['#text'];
        if (typeof id !== 'string' || !/^\d{1,12}$/.test(id)) continue;
        if (seen.has(id)) { found.delete(id); continue; }
        seen.add(id);
        const kind = row.description === '01_Hunde' ? 'DOG' : row.description === '02_Katzen' ? 'CAT' : null;
        const path = row['media:thumbnail']?.['@_url'];
        if (!kind || typeof path !== 'string'
            || !/^\/fundundvergabetiere\/internet\/Bild\/Thumbnail\/\d{1,12}$/.test(path)) continue;
        const recordKey = keyFor(id), imageUrl = `https://www.wien.gv.at${path}`;
        const title = kind === 'DOG' ? 'Gefundener Hund' : 'Gefundene Katze';
        found.set(id, { id, recordKey, imageUrl, tip: {
            schemaVersion: 3, thirdParty: true, selfWitness: false,
            source: { publisherId: PUBLISHER, datasetId: DATASET, recordKey, url: null, publishedAt: UNKNOWN },
            observation: UNKNOWN, animal: { kind, count: null, condition: 'UNKNOWN' },
            location: { countryCode: 'AT', regionCode: 'AT-9', sensitivity: 'NONE' },
            display: { locale: 'de-AT', title,
                description: 'Die Stadt Wien führt dieses Tier aktuell als gefunden auf.' },
            photos: [], report: { type: 'FOUND', locationMeaning: 'FOUND_AT', custody: { status: 'UNKNOWN', asOf: UNKNOWN } },
        }, sourceEvidence: { caseUrl: FEED_URL, recordKey, photoUrl: imageUrl },
        rights: { license: 'CC_BY_4_0', credit: 'Stadt Wien MA 60', permissionUrl: LICENSE_URL,
            creditUrl: CREDIT_URL, permitsRedaction: true, creditApprovedForPublic: true },
        publicDetails: { features: [], publishCaseLink: false, claimMethod: null } });
    }
    return [...found.values()];
}

module.exports = { PUBLISHER, DATASET, FEED_URL, CREDIT_URL, LICENSE_URL, MAX_FEED_BYTES, keyFor, parseFeed };
