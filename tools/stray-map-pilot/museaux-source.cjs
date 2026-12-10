'use strict';

const { createHash } = require('node:crypto');
const PUBLISHER = 'mission-museaux';
const DATASET = 'public-found';
const MCP_URL = 'https://missionmuseaux.fr/mcp';
const GEO_URL = 'https://geo.api.gouv.fr/communes';
const REGIONS = Object.freeze({ '11': 'IDF', '24': 'CVL', '27': 'BFC', '28': 'NOR', '32': 'HDF', '44': 'GES',
    '52': 'PDL', '53': 'BRE', '75': 'NAQ', '76': 'OCC', '84': 'ARA', '93': 'PAC', '94': 'COR',
    '01': 'GP', '02': 'MQ', '03': 'GF', '04': 'RE', '06': 'YT' });
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const UNKNOWN = Object.freeze({ precision: 'UNKNOWN', value: null, timeZone: null });
const keyFor = id => createHash('sha256').update(JSON.stringify([PUBLISHER, DATASET, id])).digest('hex');
const normalName = value => typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('fr-FR') : '';

function regionFromOfficial(commune, results) {
    const name = normalName(commune);
    // A full page may be truncated; do not infer a unique region from incomplete results.
    if (!name || name.length > 120 || !Array.isArray(results) || results.length >= 100) return null;
    const matching = results.filter(item => normalName(item?.nom) === name);
    const regions = new Set(matching.map(item => REGIONS[item.codeRegion] || null));
    return matching.length && regions.size === 1 && !regions.has(null) ? `FR-${[...regions][0]}` : null;
}

function prepareMuseaux(row, region) {
    if (!row || typeof row.id !== 'string' || !UUID.test(row.id) || row.statut !== 'Trouvé'
        || !['Chien', 'Chat'].includes(row.espece) || typeof row.commune !== 'string' || !normalName(row.commune)
        || normalName(row.commune).length > 120 || /[\u0000-\u001f\u007f]/.test(row.commune)
        || typeof region !== 'string' || !Object.values(REGIONS).some(code => region === `FR-${code}`)
        || typeof row.url !== 'string' || typeof row.photo !== 'string') return null;
    let page, photo;
    try { page = new URL(row.url); photo = new URL(row.photo); } catch { return null; }
    const clean = u => u.protocol === 'https:' && u.hostname === 'missionmuseaux.fr'
        && !u.username && !u.password && !u.port && !u.search && !u.hash;
    const photoPattern = /^\/storage\/v1\/object\/public\/photos\/importees\/[a-f0-9-]{36}\.webp$/;
    if (!clean(page) || page.href !== row.url || page.pathname !== `/fiches/${row.id}/contact`
        || !clean(photo) || photo.href !== row.photo || !photoPattern.test(photo.pathname)
        || !UUID.test(photo.pathname.split('/').pop().slice(0, -5))) return null;
    const recordKey = keyFor(row.id), kind = row.espece === 'Chien' ? 'DOG' : 'CAT';
    const animal = kind === 'DOG' ? 'chien' : 'chat';
    return { id: row.id, recordKey, imageUrl: photo.href, caseUrl: page.href, commune: normalName(row.commune),
        tip: { schemaVersion: 3, thirdParty: true, selfWitness: false,
            source: { publisherId: PUBLISHER, datasetId: DATASET, recordKey, url: null, publishedAt: UNKNOWN },
            observation: UNKNOWN, animal: { kind, count: null, condition: 'UNKNOWN' },
            location: { countryCode: 'FR', regionCode: region, sensitivity: 'NONE' },
            display: { locale: 'fr-FR', title: `Signalement de ${animal} trouvé`,
                description: 'Mission Museaux publie ce signalement. Consultez le lien source pour les détails actuels.' },
            photos: [], report: { type: 'FOUND', locationMeaning: 'FOUND_AT', custody: { status: 'UNKNOWN', asOf: UNKNOWN } } },
        publicDetails: { features: [], publishCaseLink: true, claimMethod: null } };
}
module.exports = { PUBLISHER, DATASET, MCP_URL, GEO_URL, REGIONS, UUID, keyFor, regionFromOfficial, prepareMuseaux };
