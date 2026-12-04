'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {readPage,CANDIDATE_COMMIT}=require('./candidate-adapter.cjs');
const card={location:{countryCode:'TW',regionCode:'TW-TPE'},animalKind:'DOG',type:'FOUND'};
function mock(body,status=200){const calls=[];return {calls,fetchPage:async q=>{calls.push(q);return {ok:status===200,status,json:async()=>body};}};}
test('default profile requests only legacy cursor, without claiming server filters',async()=>{
 const m=mock({success:true,cards:[card],nextCursor:null});const r=await readPage({...m,filters:{country:'TW'}});
 assert.deepEqual(m.calls,['']);assert.equal(r.profile,'legacy');assert.equal(r.serverFiltersApplied,false);
});
test('explicit attested candidate sends exact supported parameters',async()=>{
 const m=mock({success:true,cards:[card],nextCursor:null});const r=await readPage({...m,enabled:true,verifiedDeploymentCommit:CANDIDATE_COMMIT,filters:{country:'TW',region:'TW-TPE',kind:'DOG',type:'FOUND'}});
 const p=new URLSearchParams(m.calls[0]);assert.equal(p.get('limit'),'200');assert.equal(p.get('country'),'TW');assert.equal(p.get('region'),'TW-TPE');assert.equal(p.get('kind'),'DOG');assert.equal(p.get('type'),'FOUND');assert.equal(r.serverFiltersApplied,true);
});
test('unknown version fails before network; disabled configuration rolls back to legacy',async()=>{
 const m=mock({success:true,cards:[],nextCursor:null});await assert.rejects(readPage({...m,enabled:true,verifiedDeploymentCommit:'unknown'}),/VERSION_UNVERIFIED/);assert.equal(m.calls.length,0);
 const r=await readPage({...m,enabled:false,verifiedDeploymentCommit:'unknown'});assert.equal(r.profile,'legacy');assert.deepEqual(m.calls,['']);
});
test('ignored filters and invalid response fail closed without fallback',async()=>{
 const m=mock({success:true,cards:[card],nextCursor:null});await assert.rejects(readPage({...m,enabled:true,verifiedDeploymentCommit:CANDIDATE_COMMIT,filters:{country:'US'}}),/FILTER_CONTRACT_MISMATCH/);assert.equal(m.calls.length,1);
 const bad=mock({success:true,cards:Array(11).fill(card),nextCursor:null});await assert.rejects(readPage(bad),/INVALID_RESPONSE/);
});
test('429 and 500 remain errors with one request and no fallback',async()=>{
 for(const status of [429,500]){const m=mock({},status);await assert.rejects(readPage({...m,enabled:true,verifiedDeploymentCommit:CANDIDATE_COMMIT}),new RegExp(`UPSTREAM_${status}`));assert.equal(m.calls.length,1);}
});
test('invalid limits, region mismatches and arbitrary keys never request',async()=>{
 const m=mock({});for(const opts of [{limit:201},{filters:{country:'US',region:'TW-TPE'}},{filters:{any:'x'}}]) await assert.rejects(readPage({...m,...opts,enabled:true,verifiedDeploymentCommit:CANDIDATE_COMMIT}));assert.equal(m.calls.length,0);
});
