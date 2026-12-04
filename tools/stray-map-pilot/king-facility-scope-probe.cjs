'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const ciFixture = process.env.STRAY_FACILITY_CI === '1';
if (ciFixture) {
    assert.equal(process.env.STRAY_SYNTHETIC_NETWORK, 'internal-only-v1');
    assert.ok(fs.existsSync('/app/package.json'), 'CI fixture package must be mounted at /app');
    globalThis.fetch = async () => { throw Error('SYNTHETIC_NETWORK_DISABLED'); };
}
const packagePath = fs.existsSync('/app/package.json') ? '/app/package.json'
    : '/Volumes/ProjectsData/portfolio-private-staging/20261126-stray-map-isolated-rebuild/workspace/apps/api/package.json';
const deps = createRequire(packagePath), Fastify = deps('fastify'), rateLimit = deps('@fastify/rate-limit');
const { SOURCE } = require('./dot-identity.cjs');
const intake = require('./photo-intake.cjs');
const BASE = '/external-intake/v1/facility-map';
const BOX = '?west=-123&south=47&east=-122&north=48';
const pool = { async query() { throw Error('synthetic database unavailable'); },
    async connect() { throw Error('synthetic database unavailable'); } };
const verifyRead = async request => request.headers.authorization === 'fixture-read' ? { ...SOURCE, photoRole:'read' } : null;
const verifyWrite = async request => request.headers.authorization === 'fixture-write'
    ? { ...SOURCE, photoRole:'write', handoff:{id:'a'.repeat(32)} } : null;
async function make(options = {}) {
    const app = Fastify(), state = { enabled:false };
    app.setErrorHandler((error, _request, reply) => reply.code(error.statusCode ?? 500)
        .send({ error:error.statusCode ? error.message : 'internal_error' }));
    await app.register(rateLimit, { max:1000, timeWindow:'1 minute' });
    await intake.install(app, { pool, verifyRead, verifyWrite, enabled:() => state.enabled,
        nokillRefresh:false, museauxRefresh:false, ...options });
    await app.ready(); state.enabled = true;
    return {app,state};
}
test('facility map stays disabled by default and invalid configurations fail before registration', async () => {
    const {app} = await make();
    try { assert.equal((await app.inject({method:'GET',url:BASE+BOX})).statusCode,404); }
    finally { await app.close(); }
    for (const options of [
        {facilityMap:true}, {facilityMap:true,kingRefresh:true}, {facilityMap:true,kingFacilityProof:true},
        {facilityMap:true,kingRefresh:'true',kingFacilityProof:true}, {facilityMap:'true',kingRefresh:true,kingFacilityProof:true},
        {facilityMap:null}, {facilityMap:1},
    ]) {
        const rejected=Fastify();
        try {
            await assert.rejects(intake.install(rejected,{pool,verifyRead,verifyWrite,enabled:()=>false,
                nokillRefresh:false,museauxRefresh:false,...options}),/INVALID_FACILITY_MAP_CONFIGURATION/);
            await rejected.ready();
            assert.equal((await rejected.inject({method:'GET',url:BASE+BOX})).statusCode,404);
        } finally { await rejected.close(); }
    }
});
test('map scope preserves 400, 404, 503 and 429 while intake retains 413 and 415', async () => {
    const {app,state}=await make({facilityMap:true,kingRefresh:true,kingFacilityProof:true});
    try {
        assert.equal((await app.inject({method:'GET',url:BASE+BOX})).statusCode,503);
        assert.equal((await app.inject({method:'GET',url:BASE})).statusCode,400);
        assert.equal((await app.inject({method:'GET',url:BASE+'/photo/invalid'})).statusCode,404);
        for(let i=0;i<28;i++) assert.equal((await app.inject({method:'GET',url:BASE})).statusCode,400);
        assert.equal((await app.inject({method:'GET',url:BASE})).statusCode,429);
        const unsupported=await app.inject({method:'POST',url:'/external-intake/v1/photo-tips',
            headers:{authorization:'fixture-write','content-type':'application/x-synthetic'},payload:'x'});
        assert.equal(unsupported.statusCode,415);
        const large=await app.inject({method:'POST',url:'/external-intake/v1/photo-tips',
            headers:{authorization:'fixture-write','content-type':'application/json'},payload:'x'.repeat(257)});
        assert.equal(large.statusCode,413);
        state.enabled=false;
        assert.equal((await app.inject({method:'GET',url:BASE+'/photo/invalid'})).statusCode,404);
    } finally { await app.close(); }
});
