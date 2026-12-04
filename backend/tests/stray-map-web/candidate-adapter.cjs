'use strict';
// Isolated contract specimen only: no production wiring or default network client.
const CANDIDATE_COMMIT = 'dded55cf15c9b1dbe9ea6d7c8cc054e14c78b382';
const ID = /^photo_[a-f0-9]{32}$/;
const kinds = ['DOG','CAT','OTHER_STRAY','WILDLIFE'];
const types = ['LOST','FOUND','SIGHTING'];
async function readPage({fetchPage, enabled=false, verifiedDeploymentCommit=null, cursor=null, limit=200, filters={}}) {
    if (typeof fetchPage !== 'function') throw Error('FIXTURE_FETCH_REQUIRED');
    if (cursor !== null && (typeof cursor !== 'string' || !ID.test(cursor))) throw Error('INVALID_CURSOR');
    const params = new URLSearchParams(); if (cursor) params.set('cursor',cursor);
    if (enabled) {
        // The caller must independently verify deployed immutable provenance; a
        // passed string or mock is not evidence that production is compatible.
        if (verifiedDeploymentCommit !== CANDIDATE_COMMIT) throw Error('VERSION_UNVERIFIED');
        if (!Number.isInteger(limit) || limit<1 || limit>200) throw Error('INVALID_LIMIT');
        if (!filters || typeof filters!=='object' || Array.isArray(filters) || Object.keys(filters).some(x=>!['country','region','kind','type'].includes(x))) throw Error('INVALID_FILTER');
        if ((filters.country!==undefined && (typeof filters.country!=='string'||!/^[A-Z]{2}$/.test(filters.country))) ||
            (filters.region!==undefined && (typeof filters.region!=='string'||!/^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(filters.region))) ||
            (filters.country && filters.region && !filters.region.startsWith(filters.country+'-')) ||
            (filters.kind!==undefined && !kinds.includes(filters.kind)) || (filters.type!==undefined && !types.includes(filters.type))) throw Error('INVALID_FILTER');
        params.set('limit',String(limit)); for (const [key,value] of Object.entries(filters)) params.set(key,value);
    }
    const response = await fetchPage(params.toString());
    if (!response.ok) throw Error(`UPSTREAM_${response.status}`); // Never retry another profile here.
    const body = await response.json();
    if (!body || body.success!==true || !Array.isArray(body.cards) || body.cards.length>(enabled?limit:10) ||
        !(body.nextCursor===null || typeof body.nextCursor==='string' && ID.test(body.nextCursor))) throw Error('INVALID_RESPONSE');
    if (enabled && body.cards.some(c=>!c || (filters.country && c.location?.countryCode!==filters.country) ||
        (filters.region && c.location?.regionCode!==filters.region) || (filters.kind && c.animalKind!==filters.kind) ||
        (filters.type && c.type!==filters.type))) throw Error('FILTER_CONTRACT_MISMATCH');
    return {cards:body.cards,nextCursor:body.nextCursor,profile:enabled?'candidate':'legacy',serverFiltersApplied:enabled};
}
module.exports={readPage,CANDIDATE_COMMIT};
