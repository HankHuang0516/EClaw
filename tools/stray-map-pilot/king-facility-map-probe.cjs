'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const { createKingRefresh, FACILITY_SNAPSHOT_URL, FACILITY_COUNT_URL } = require('./king-county-refresh.cjs');
const { CASE_PREFIX, FACILITY_EXACT_LOCATION } = require('./king-county-source.cjs');
const { prepare } = require('./dot-submit.cjs');
const photoIntake = require('./photo-intake.cjs');
const facilityMap = require('./king-facility-map.cjs');
const DSN='postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_king_facility_fixture';
const BASE='/external-intake/v1/facility-map';
const BOX='?west=-123&south=47&east=-122&north=48';
const sha = x => createHash('sha256').update(x).digest('hex');
async function main() {
    assert.equal(process.env.DATABASE_URL,DSN); assert.equal(process.platform,'linux'); assert.equal(process.arch,'x64');
    const deps=createRequire('/app/package.json'), { Pool }=deps('pg'), sharp=deps('sharp');
    const pool=new Pool({connectionString:DSN,max:4,connectionTimeoutMillis:10000,query_timeout:15000});
    const app=deps('fastify')();
    let clock=Date.parse('2026-12-04T00:00:00.000Z'), enabled=true, sourceMode='normal', hold=null;
    const now=()=>new Date(clock).toISOString(), tick=()=>{clock+=1000;};
    const image=await sharp({create:{width:24,height:24,channels:3,background:'#547960'}}).jpeg().toBuffer();
    const ids=['photo_'+'1'.repeat(32),'photo_'+'2'.repeat(32)];
    const row = i => ({ impound_no:'SYNTH-'+i, data_source:'Regional Animal Services of King County',
        record_type:'FOUND', animal_type:i===1?'Dog':'Cat', state:'WA', date_type:'Received on',
        date:'2026-11-25T00:00:00.000', current_location:FACILITY_EXACT_LOCATION,
        image:{url:`https://petharbor.com/get_image.asp?RES=Detail&LOCATION=KING&ID=A00000${i}`},
        link:{url:`https://petharbor.com/pet.asp?uaid=KING.A00000${i}`}, ':id':`row-${i}000_wxyz~ijkl` });
    let records=[row(1),row(2)];
    const req=async (url,opts) => {
        assert.equal(opts.redirect,'error');
        if(url===FACILITY_COUNT_URL){
            if(sourceMode==='outage') return new Response('',{status:503});
            return Response.json([{n:sourceMode==='truncated'?'2000':String(records.length+(sourceMode==='count-mismatch'?1:0))}]);
        }
        if(url===FACILITY_SNAPSHOT_URL){
            if (hold) await hold;
            if(sourceMode==='outage') return new Response('',{status:503});
            if(sourceMode==='truncated') return Response.json(Array.from({length:2000},()=>({})));
            return Response.json(records);
        }
        assert.match(url,/^https:\/\/petharbor\.com\/get_image\.asp\?/);
        if(sourceMode==='photo-outage') return new Response('',{status:503});
        return new Response(sourceMode==='changed-photo'?Buffer.from('wrong synthetic image'):image);
    };
    assert.throws(() => createKingRefresh({pool,ready:async()=>{},enabled:()=>enabled,request:req,now,facilityProof:'false'}),
        /INVALID_FACILITY_PROOF_CONFIGURATION/);
    const worker=createKingRefresh({pool,ready:async()=>{},enabled:()=>enabled,request:req,now,facilityProof:true});
    const get=path=>app.inject({method:'GET',url:path});
    const list=async()=>{const r=await get(BASE+BOX);assert.equal(r.statusCode,200,r.body);return r.json();};
    const photo=async id => get(BASE+'/photo/'+id);
    const state=async id => (await pool.query('SELECT id,evidence,visible_until,withdrawn_at FROM stray_dot_photo_v1.tips WHERE id=$1',[id])).rows[0];
    const diagnosticPool = { async connect() {
        const client = await pool.connect();
        return { async query(...args) {
            try { return await client.query(...args); }
            catch (error) { console.error('synthetic SQL error:',error.code,error.message); throw error; }
        }, release: client.release.bind(client) };
    } };
    try {
        await pool.query('CREATE EXTENSION IF NOT EXISTS postgis');
        assert.match((await pool.query('SELECT PostGIS_Version() AS v')).rows[0].v,/^3\./);
        await photoIntake.install(app,{pool,verifyRead:async()=>({}),verifyWrite:async()=>({}),enabled:()=>enabled,
            now,nokillRefresh:false,museauxRefresh:false});
        await facilityMap.install(app,{pool:diagnosticPool,enabled:()=>enabled,now}); await app.ready();
        assert.equal((await get('/external-intake/v1/photo-cards')).statusCode,200);
        await pool.query(fs.readFileSync('/repo/tools/stray-map-pilot/king-facility-map-migration.sql','utf8'));
        // Reapplication is safe and does not change any receipt row.
        await pool.query(fs.readFileSync('/repo/tools/stray-map-pilot/king-facility-map-migration.sql','utf8'));
        for(let i=1;i<=2;i++) {
            const r=row(i), prepared=prepare(r);assert(prepared);
            const oldUrl=CASE_PREFIX+`row-${i}000_abcd~efgh.json`;
            await pool.query(`INSERT INTO stray_dot_photo_v1.tips
                (id,publisher,dataset,record_key,fingerprint,payload,evidence,image,image_hash,submitted_at,visible_until)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [ids[i-1],prepared.payload.source.publisherId,prepared.payload.source.datasetId,prepared.key,sha('fingerprint-'+i),prepared.payload,
                {originalSha256:sha(image),sourceEvidence:{status:'ACTIVE',caseUrl:oldUrl,checkedAt:now()}},image,sha(image),
                new Date(clock-i*1000).toISOString(),new Date(clock+15*60000).toISOString()]);
        }
        assert.equal((await get(BASE+BOX)).statusCode,503);
        assert.equal((await get('/external-intake/v1/photo-cards')).json().cards.length,2);
        tick(); assert.deepEqual(await worker.refresh(),{examined:2,refreshed:2});
        let first=await list(); assert.equal(first.coverage,'CHECKED_SUBSET'); assert.equal(first.reports.length,2);
        assert.equal(first.facility.location.latitude,47.4084); assert.equal(first.facility.location.longitude,-122.2548);
        assert.equal(first.facility.location.precision,'APPROXIMATE_FACILITY');
        assert.equal(first.facility.semantics,'CURRENT_PUBLIC_FACILITY_NOT_SIGHTING_OR_FOUND_LOCATION');
        assert.match(first.facility.label['zh-TW'],/不是拾獲或目擊地點/);
        assert.deepEqual(new Set(first.reports.map(x=>x.id)),new Set(ids));
        assert.ok(first.reports.every(x => Date.parse(x.facilityValidUntil)>clock
            && Date.parse(x.facilityValidUntil)<=Date.parse(x.visibleUntil)));
        assert.doesNotMatch(JSON.stringify(first),/SYNTH-|recordKey|impound|originalSha|verifiedCaseUrl/);
        const original=await state(ids[0]);
        assert.equal(original.evidence.facilityMap.locationExact,true);
        assert.equal(original.evidence.facilityMap.recordType,'FOUND');
        assert.equal(original.evidence.facilityMap.dateType,'Received on');
        assert.equal(original.evidence.facilityMap.photoSha256,sha(image));
        assert.equal(original.evidence.sourceEvidence.caseUrl,CASE_PREFIX+'row-1000_abcd~efgh.json');
        const otherId='photo_'+'3'.repeat(32);
        await pool.query(`INSERT INTO stray_dot_photo_v1.tips
            (id,publisher,dataset,record_key,fingerprint,payload,evidence,image,image_hash,submitted_at,visible_until)
            SELECT $1,'other-publisher','other-dataset','other-key',fingerprint,
                jsonb_set(jsonb_set(jsonb_set(payload,'{source,publisherId}','"other-publisher"'),
                    '{source,datasetId}','"other-dataset"'),'{source,recordKey}','"other-key"'),
                evidence,image,image_hash,submitted_at,visible_until FROM stray_dot_photo_v1.tips WHERE id=$2`,[otherId,ids[0]]);
        assert.deepEqual(new Set((await list()).reports.map(x=>x.id)),new Set(ids));
        assert.equal((await photo(otherId)).statusCode,404);
        await pool.query('DELETE FROM stray_dot_photo_v1.tips WHERE id=$1',[otherId]);
        await pool.query(`UPDATE stray_dot_photo_v1.tips SET evidence=jsonb_set(evidence,'{sourceEvidence,checkedAt}',to_jsonb($2::text)) WHERE id=$1`,
            [ids[0],new Date(clock-5000).toISOString()]);
        assert.deepEqual((await list()).reports.map(x=>x.id),[ids[1]]); assert.equal((await photo(ids[0])).statusCode,404);
        await pool.query('UPDATE stray_dot_photo_v1.tips SET evidence=$2 WHERE id=$1',[ids[0],original.evidence]);
        assert.equal((await photo(ids[0])).statusCode,200);
        assert.deepEqual((await photo(ids[0])).rawPayload,image);
        const p1=(await get(BASE+BOX+'&limit=1')).json();
        const p2=(await get(BASE+BOX+'&limit=1&cursor='+p1.nextCursor)).json();
        assert.equal(p1.reports.length,1); assert.equal(p2.reports.length,1); assert.notEqual(p1.reports[0].id,p2.reports[0].id);
        assert.equal(p2.nextCursor,null);
        assert.equal((await get(BASE+'?west=0&south=0&east=1&north=1')).json().coverage,'OUTSIDE_FACILITY');
        for(const q of ['?west=-123&south=47&east=-122&north=48&limit=101',
            '?west=-123&south=47&east=-122&north=48&limit=1&limit=2',
            '?west=-123&south=47&east=-122&north=48&cursor=bad',
            '?west=-123&south=47&east=-122&north=48&q=cat',
            '?west=-179&south=0&east=179&north=48']) assert.equal((await get(BASE+q)).statusCode,400,q);
        assert.equal((await get(BASE+'/photo/'+ids[0]+'?url=https://example.invalid')).statusCode,404);
        tick(); await worker.refresh(); assert.equal((await list()).reports.length,2);
        assert.equal((await pool.query('SELECT count(*)::int AS n FROM stray_dot_photo_v1.tips')).rows[0].n,2);
        assert.equal((await state(ids[0])).id,ids[0]);
        // Both cases are made invisible as soon as a new source check starts.
        let release; hold=new Promise(resolve=>{release=resolve});tick(); const checking=worker.refresh();
        for(let n=0;n<200;n++) { const s=(await pool.query('SELECT state FROM stray_dot_photo_v1.facility_refresh')).rows[0]; if(s?.state==='CHECKING')break; await new Promise(r=>setTimeout(r,10)); }
        assert.equal((await get(BASE+BOX)).statusCode,503); assert.equal((await photo(ids[0])).statusCode,404);
        records=[{...row(1),current_location:'Private home'},row(2)]; hold=null; release(); await checking;
        assert.deepEqual((await list()).reports.map(x=>x.id),[ids[1]]); assert.equal((await photo(ids[0])).statusCode,404);
        for(const location of ['King County Pet Adoption Center', 'King County Pet Adoption Center 21615 64TH AVE S']) {
            records=[{...row(1),current_location:location},row(2)]; tick(); await worker.refresh();
            assert.deepEqual((await list()).reports.map(x=>x.id),[ids[1]]); assert.equal((await photo(ids[0])).statusCode,404);
        }
        for (const change of [{date_type:'Date Found'}, {record_type:'LOST'}, {animal_type:'Fox'}]) {
            records=[{...row(1),...change},row(2)]; tick(); await worker.refresh();
            assert.deepEqual((await list()).reports.map(x=>x.id),[ids[1]]); assert.equal((await photo(ids[0])).statusCode,404);
        }
        records=[row(2)];tick();await worker.refresh();assert.deepEqual((await list()).reports.map(x=>x.id),[ids[1]]);
        records=[row(1),row(2),{...row(2),current_location:'Private home'}];tick();await worker.refresh();
        assert.deepEqual((await list()).reports.map(x=>x.id),[ids[0]]);assert.equal((await photo(ids[1])).statusCode,404);
        records=[row(1),row(2)]; sourceMode='changed-photo';tick();await worker.refresh();
        assert.equal((await list()).reports.length,0);assert.equal((await photo(ids[0])).statusCode,404);
        sourceMode='normal';tick();await worker.refresh();assert.equal((await list()).reports.length,2);
        sourceMode='photo-outage';tick();await worker.refresh();assert.equal((await list()).reports.length,0);assert.equal((await photo(ids[0])).statusCode,404);
        sourceMode='outage';tick();await assert.rejects(worker.refresh());
        assert.equal((await get(BASE+BOX)).statusCode,503);assert.equal((await photo(ids[0])).statusCode,404);
        sourceMode='truncated';tick();await assert.rejects(worker.refresh(),/KING_SNAPSHOT_INCOMPLETE/);
        assert.equal((await get(BASE+BOX)).statusCode,503);assert.equal((await photo(ids[0])).statusCode,404);
        sourceMode='count-mismatch';tick();await assert.rejects(worker.refresh(),/KING_SNAPSHOT_INCOMPLETE/);
        assert.equal((await get(BASE+BOX)).statusCode,503);assert.equal((await photo(ids[0])).statusCode,404);
        sourceMode='normal';tick();await worker.refresh();assert.equal((await list()).reports.length,2);
        // An older concurrent worker must not revive a case after a newer snapshot moves it home.
        const staleSnapshot=[row(1),row(2)];
        let enteredSlow, releaseSlow;
        const slowEntered=new Promise(resolve=>{enteredSlow=resolve;});
        const slowGate=new Promise(resolve=>{releaseSlow=resolve;});
        const slowReq=async (url,opts) => {
            if(url===FACILITY_SNAPSHOT_URL){enteredSlow();await slowGate;return Response.json(staleSnapshot);}
            return req(url,opts);
        };
        const older=createKingRefresh({pool,ready:async()=>{},enabled:()=>enabled,request:slowReq,now,facilityProof:true});
        tick(); const oldRun=older.refresh(); await slowEntered;
        records=[{...row(1),current_location:'Private home'},row(2)];tick();await worker.refresh();
        assert.deepEqual((await list()).reports.map(x=>x.id),[ids[1]]);
        releaseSlow(); await oldRun;
        assert.deepEqual((await list()).reports.map(x=>x.id),[ids[1]]); assert.equal((await photo(ids[0])).statusCode,404);
        records=[row(1),row(2)];tick();await worker.refresh();assert.equal((await list()).reports.length,2);
        await pool.query("UPDATE stray_dot_photo_v1.tips SET image_hash=$1 WHERE id=$2",['0'.repeat(64),ids[0]]);
        assert.equal((await photo(ids[0])).statusCode,404);
        await pool.query('UPDATE stray_dot_photo_v1.tips SET image_hash=$1 WHERE id=$2',[sha(image),ids[0]]);
        clock+=16*60000;assert.equal((await get(BASE+BOX)).statusCode,503);assert.equal((await photo(ids[0])).statusCode,404);
        tick();await worker.refresh();assert.equal((await list()).reports.length,2);
        await pool.query('UPDATE stray_dot_photo_v1.tips SET withdrawn_at=$1 WHERE id=$2',[now(),ids[0]]);
        assert.deepEqual((await list()).reports.map(x=>x.id),[ids[1]]);assert.equal((await photo(ids[0])).statusCode,404);
        assert.equal((await app.inject({method:'HEAD',url:BASE+'/photo/'+ids[0]})).statusCode,404);
        assert.equal((await pool.query('SELECT count(*)::int AS n FROM stray_dot_photo_v1.tips')).rows[0].n,2);
        // The pre-existing cards API is a separate contract; only the facility media is gated by facility evidence.
        assert.equal((await get('/external-intake/v1/photo-cards')).json().cards.length,1);
        enabled=false;assert.equal((await get(BASE+BOX)).statusCode,404);assert.equal((await photo(ids[1])).statusCode,404);
        console.log(JSON.stringify({synthetic:true,postgis:true,strictFlag:true,receiptsDistinctPreserved:2,exactFacilityAndPhotoVerified:true,
            generationCheckImmediatelyHides:true,homeAmbiguousMissingAndDuplicateHide:true,photoMismatchAndOutageHide:true,
            staleConcurrentRunCannotRevive:true,photoHashMismatchRejected:true,otherSourceAndTamperedEvidenceExcluded:true,validUntilExposed:true,
            sourceOutageAndIncompleteSnapshotHide:true,expiryAndWithdrawalHide:true,bboxPaginationAndSemantics:true,
            migrationReapplied:true,legacyCardsSeparate:true,privacyAndSourceKeyHidden:true,productionDeployed:false}));
    } finally {await app.close();await pool.end();}
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
