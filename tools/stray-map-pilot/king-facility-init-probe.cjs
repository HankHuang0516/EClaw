'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const dockerFixture = process.env.STRAY_INIT_SYNTHETIC === 'docker';
const dockerDSN = 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_king_init_fixture';
const deps = createRequire(dockerFixture ? '/app/package.json'
    : '/Volumes/ProjectsData/portfolio-private-staging/20261126-stray-map-isolated-rebuild/workspace/apps/api/package.json');
const { Pool } = deps('pg'), Fastify=deps('fastify'), sharp=deps('sharp');
const { SOURCE } = require('./dot-identity.cjs');
const { prepare } = require('./dot-submit.cjs');
const { CASE_PREFIX, FACILITY_EXACT_LOCATION } = require('./king-county-source.cjs');
const king = require('./king-county-refresh.cjs');
const createKing = king.createKingRefresh;
const sha = value => createHash('sha256').update(value).digest('hex');
const id = 'photo_'+'1'.repeat(32), at = '2026-12-04T00:00:00.000Z';
let capture, requests=0;
let originalImage;
const record = { impound_no:'SYNTH-1', data_source:'Regional Animal Services of King County',
    record_type:'FOUND', animal_type:'Dog', state:'WA', date_type:'Received on', date:'2026-11-25T00:00:00.000',
    current_location:FACILITY_EXACT_LOCATION, image:{url:'https://petharbor.com/get_image.asp?RES=Detail&LOCATION=KING&ID=A000001'},
    link:{url:'https://petharbor.com/pet.asp?uaid=KING.A000001'}, ':id':'row-1000_wxyz~ijkl' };
const request=async (url,options)=>{
    requests++; assert.equal(options.redirect,'error');
    if(url===king.FACILITY_COUNT_URL) return Response.json([{n:'1'}]);
    if(url===king.FACILITY_SNAPSHOT_URL || url===king.SNAPSHOT_URL) return Response.json([record]);
    assert.match(url,/^https:\/\/petharbor\.com\/get_image\.asp\?/);
    return new Response(originalImage);
};
king.createKingRefresh=opts=>{
    const worker=createKing({...opts,request,now:()=>at});
    capture={opts,worker}; return worker;
};
const intake = require('./photo-intake.cjs');
king.createKingRefresh=createKing;
function instrument(pool) {
    const counts={base:0,ddl:0};
    return {counts, query(...args){if(typeof args[0]==='string'&&args[0].includes('CREATE SCHEMA IF NOT EXISTS'))counts.base++;return pool.query(...args);},
        async connect(){const client=await pool.connect();return {async query(...args){
            if(typeof args[0]==='string'&&args[0].includes('CREATE TABLE IF NOT EXISTS stray_dot_photo_v1.facility_refresh'))counts.ddl++;
            return client.query(...args);
        },release:client.release.bind(client)};}};
}
async function main(){
    let pool;
    if (dockerFixture) {
        assert.equal(process.platform,'linux'); assert.equal(process.arch,'x64');
        assert.equal(process.env.DATABASE_URL,dockerDSN); assert.equal(process.env.STRAY_INIT_DATA,'/var/lib/postgresql/data/pgdata');
        pool=new Pool({connectionString:dockerDSN,max:2,connectionTimeoutMillis:10000});
    } else {
        assert.equal(process.env.STRAY_INIT_SYNTHETIC,'1');
        assert.equal(process.env.PGDATABASE,'stray_king_init_fixture'); assert.equal(process.env.PGUSER,'fixture_user');
        assert.match(process.env.PGHOST,/^\/tmp\/stray-init\.[A-Za-z0-9]+$/);
        assert.match(process.env.STRAY_INIT_DATA,/^\/Volumes\/ProjectsData\/portfolio-private-staging\/stray-facility-init\.[A-Za-z0-9]+\/pg$/);
        assert.equal(process.env.DATABASE_URL,undefined);
        pool=new Pool({host:process.env.PGHOST,port:Number(process.env.PGPORT),user:'fixture_user',
            database:'stray_king_init_fixture',max:2,connectionTimeoutMillis:5000});
    }
    const apps=[]; let blocker;
    try {
        const info=(await pool.query("SELECT current_database() AS db,current_user AS usr,current_setting('data_directory') AS data,inet_server_addr() AS addr")).rows[0];
        assert.equal(info.db,'stray_king_init_fixture');assert.equal(info.usr,dockerFixture?'postgres':'fixture_user');
        if (dockerFixture) assert.equal(info.data,process.env.STRAY_INIT_DATA);
        else { assert.equal(fs.realpathSync(info.data),fs.realpathSync(process.env.STRAY_INIT_DATA)); assert.equal(info.addr,null); }
        const settings=(await pool.query("SELECT current_setting('listen_addresses') AS listen,version() AS version")).rows[0];
        assert.equal(settings.listen,dockerFixture?'*':'');
        originalImage=await sharp({create:{width:16,height:16,channels:3,background:'#689275'}}).jpeg().toBuffer();
        async function appFor(option, wrapped=instrument(pool), initiallyEnabled=false){
            const app=Fastify();const state={enabled:initiallyEnabled};apps.push(app);
            const opts={pool:wrapped,verifyRead:async()=>({...SOURCE,photoRole:'read'}),verifyWrite:async()=>({...SOURCE,photoRole:'write'}),
                kingRefresh:true,nokillRefresh:false,museauxRefresh:false,enabled:()=>state.enabled,now:()=>at};
            if(option!==undefined)opts.kingFacilityProof=option;
            await intake.install(app,opts);await app.ready(); const local=capture;state.enabled=true;
            const get=url=>app.inject({method:'GET',url});
            return {app,state,local,get,counts:wrapped.counts};
        }
        const defaults=await appFor(undefined);
        assert.equal(defaults.local.opts.facilityProof,false);await defaults.local.opts.ready();
        assert.equal((await pool.query("SELECT to_regclass('stray_dot_photo_v1.facility_refresh') AS relation")).rows[0].relation,null);
        const prepared=prepare(record);assert(prepared);
        await pool.query(`INSERT INTO stray_dot_photo_v1.tips
            (id,publisher,dataset,record_key,fingerprint,payload,evidence,image,image_hash,submitted_at,visible_until)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id,prepared.payload.source.publisherId,prepared.payload.source.datasetId,prepared.key,sha('fixture'),prepared.payload,
            {originalSha256:sha(originalImage),sourceEvidence:{status:'ACTIVE',caseUrl:CASE_PREFIX+'row-1000_abcd~efgh.json',checkedAt:at}},
            originalImage,sha(originalImage),at,'2026-12-04T00:15:00.000Z']);
        assert.equal((await defaults.get('/external-intake/v1/photo-cards')).json().cards[0].id,id);
        assert.equal((await defaults.get('/external-intake/v1/photo-media/'+id)).statusCode,200);
        assert.equal((await defaults.local.worker.refresh()).refreshed,1);
        assert.equal((await pool.query("SELECT to_regclass('stray_dot_photo_v1.facility_refresh') AS relation")).rows[0].relation,null);
        await defaults.app.close();apps.pop();
        // Ordinary base ready must not start optional DDL, even if configured.
        const passivePool=instrument(pool),passive=Fastify();apps.push(passive);
        await intake.install(passive,{pool:passivePool,verifyRead:async()=>({...SOURCE,photoRole:'read'}),
            verifyWrite:async()=>({...SOURCE,photoRole:'write'}),kingRefresh:false,kingFacilityProof:true,
            nokillRefresh:false,museauxRefresh:false,enabled:()=>true,now:()=>at});
        await passive.ready();
        assert.equal((await passive.inject({method:'GET',url:'/external-intake/v1/photo-cards'})).statusCode,200);
        assert.equal((await pool.query("SELECT to_regclass('stray_dot_photo_v1.facility_refresh') AS relation")).rows[0].relation,null);
        assert.equal(passivePool.counts.ddl,0);
        await passive.close();apps.pop();
        const invalid=Fastify();
        await assert.rejects(intake.install(invalid,{pool,verifyRead:async()=>({}),verifyWrite:async()=>({}),kingFacilityProof:'false'}),
            /INVALID_FACILITY_PROOF_CONFIGURATION/);await invalid.close();
        const on=await appFor(true);
        assert.equal(on.local.opts.facilityProof,true);
        await Promise.all(Array.from({length:30},()=>on.local.opts.ready()));
        assert.equal(on.counts.base,1);assert.equal(on.counts.ddl,1);
        assert.ok((await pool.query("SELECT to_regclass('stray_dot_photo_v1.facility_refresh') AS relation")).rows[0].relation);
        assert.equal((await on.local.worker.refresh()).refreshed,1);
        let stored=(await pool.query('SELECT id,evidence FROM stray_dot_photo_v1.tips WHERE id=$1',[id])).rows[0];
        assert.equal(stored.id,id);assert.equal(stored.evidence.facilityMap.locationExact,true);
        assert.equal((await on.get('/external-intake/v1/photo-cards')).json().cards[0].id,id);
        assert.equal((await on.get('/external-intake/v1/photo-media/'+id)).statusCode,200);
        assert.equal((await on.get('/external-intake/v1/facility-map?west=-123&south=47&east=-122&north=48')).statusCode,404);
        await on.app.close();apps.pop();
        await pool.query('DROP TABLE stray_dot_photo_v1.facility_refresh');
        await pool.query("UPDATE stray_dot_photo_v1.tips SET evidence=evidence-'facilityMap' WHERE id=$1",[id]);
        const automatic=await appFor(true,instrument(pool),true);
        let autoProof=false;
        for(let n=0;n<200&&!autoProof;n++){
            const value=(await pool.query("SELECT evidence ? 'facilityMap' AS proof FROM stray_dot_photo_v1.tips WHERE id=$1",[id])).rows[0].proof;
            const relation=(await pool.query("SELECT to_regclass('stray_dot_photo_v1.facility_refresh') AS relation")).rows[0].relation;
            if(value&&relation){const f=(await pool.query('SELECT state FROM stray_dot_photo_v1.facility_refresh')).rows[0];autoProof=f?.state==='COMPLETE';}
            if(!autoProof)await new Promise(resolve=>setTimeout(resolve,20));
        }
        assert.ok(autoProof);assert.equal(automatic.counts.ddl,1);
        let autoStatus;
        for(let n=0;n<100;n++) {
            autoStatus=(await automatic.get('/external-intake/v1/photo-status')).json().kingRefreshState;
            if(autoStatus.state==='OK') break;
            await new Promise(resolve=>setTimeout(resolve,20));
        }
        assert.deepEqual(autoStatus,{state:'OK',facilityProof:true,checkedAt:at,examined:1,refreshed:1});
        await automatic.app.close();apps.pop();
        // Only this freshly-created synthetic database is modified in these failure cases.
        await pool.query('DROP TABLE stray_dot_photo_v1.facility_refresh');
        blocker=await pool.connect();await blocker.query('BEGIN');
        await blocker.query(`CREATE TABLE stray_dot_photo_v1.facility_refresh (
            facility_id text PRIMARY KEY CHECK (facility_id='KING_COUNTY_PET_ADOPTION_CENTER'),run_id uuid NOT NULL,
            state text NOT NULL CHECK(state IN ('CHECKING','COMPLETE','UNAVAILABLE')),started_at timestamptz NOT NULL)`);
        const autoLocked=await appFor(true,instrument(pool),true);
        let failedStatus;
        for(let n=0;n<150;n++) {
            failedStatus=(await autoLocked.get('/external-intake/v1/photo-status')).json().kingRefreshState;
            if(failedStatus.state==='ERROR') break;
            await new Promise(resolve=>setTimeout(resolve,20));
        }
        assert.deepEqual(failedStatus,{state:'ERROR',facilityProof:true,code:'55P03'});
        await autoLocked.app.close();apps.pop();
        const locked=await appFor(true);
        const failed=assert.rejects(locked.local.opts.ready(),error=>error.code==='55P03');
        const ordinaryReads=await Promise.all(Array.from({length:8},(_,i)=>locked.get(
            i%2 ? '/external-intake/v1/photo-media/'+id : '/external-intake/v1/photo-cards')));
        assert.ok(ordinaryReads.every(response=>response.statusCode===200));
        assert.equal(ordinaryReads[0].json().cards[0].id,id);
        await failed;
        assert.equal((await locked.get('/external-intake/v1/photo-media/'+id)).statusCode,200);
        const ddlAfterFailure=locked.counts.ddl;
        for(let n=0;n<10;n++){
            const batch=await Promise.all(Array.from({length:10},()=>locked.get('/external-intake/v1/photo-cards')));
            assert.ok(batch.every(response=>response.statusCode===200&&response.json().cards[0].id===id));
        }
        assert.equal(locked.counts.ddl,ddlAfterFailure);
        const beforeRequests=requests, beforeEvidence=(await pool.query('SELECT evidence FROM stray_dot_photo_v1.tips WHERE id=$1',[id])).rows[0].evidence;
        await assert.rejects(locked.local.worker.refresh(),error=>error.code==='55P03');
        assert.equal(requests,beforeRequests);
        assert.deepEqual((await pool.query('SELECT evidence FROM stray_dot_photo_v1.tips WHERE id=$1',[id])).rows[0].evidence,beforeEvidence);
        await blocker.query('ROLLBACK');blocker.release();blocker=null;
        await locked.local.opts.ready();
        assert.equal((await locked.local.worker.refresh()).refreshed,1);
        assert.equal((await locked.get('/external-intake/v1/photo-cards')).json().cards[0].id,id);
        await locked.app.close();apps.pop();
        await pool.query('DROP TABLE stray_dot_photo_v1.facility_refresh');
        await pool.query('CREATE TABLE stray_dot_photo_v1.facility_refresh (facility_id text PRIMARY KEY,run_id uuid NOT NULL,state text NOT NULL,started_at timestamptz NOT NULL)');
        const wrong=await appFor(true);
        const badReady=assert.rejects(wrong.local.opts.ready(),/FACILITY_SCHEMA_MISMATCH/);
        assert.equal((await wrong.get('/external-intake/v1/photo-cards')).json().cards[0].id,id);
        await badReady;
        await pool.query('DROP TABLE stray_dot_photo_v1.facility_refresh');
        await wrong.local.opts.ready();
        assert.equal((await wrong.local.worker.refresh()).refreshed,1);
        await wrong.app.close();apps.pop();
        await pool.query("ALTER TABLE stray_dot_photo_v1.facility_refresh ADD CONSTRAINT synthetic_unvalidated CHECK (state <> 'SYNTHETIC_IMPOSSIBLE') NOT VALID");
        const extra=await appFor(true);
        await assert.rejects(extra.local.opts.ready(),/FACILITY_SCHEMA_MISMATCH/);
        assert.equal((await extra.get('/external-intake/v1/photo-cards')).json().cards[0].id,id);
        await pool.query('ALTER TABLE stray_dot_photo_v1.facility_refresh DROP CONSTRAINT synthetic_unvalidated');
        await extra.local.opts.ready(); await extra.app.close();apps.pop();
        await pool.query('DROP TABLE stray_dot_photo_v1.facility_refresh');
        await pool.query(fs.readFileSync(path.join(__dirname,'king-facility-map-migration.sql'),'utf8'));
        const existing=await appFor(true); await existing.local.opts.ready();
        assert.equal((await existing.local.worker.refresh()).refreshed,1);
        await existing.app.close();apps.pop();
        await pool.query('DROP TABLE stray_dot_photo_v1.facility_refresh');
        const a=await appFor(true),b=await appFor(true);
        await Promise.all([a.local.opts.ready(),b.local.opts.ready()]);
        assert.ok((await pool.query("SELECT to_regclass('stray_dot_photo_v1.facility_refresh') AS relation")).rows[0].relation);
        assert.equal((await a.get('/external-intake/v1/photo-media/'+id)).statusCode,200);
        await a.app.close();await b.app.close();apps.length=0;
        stored=(await pool.query('SELECT id,evidence FROM stray_dot_photo_v1.tips WHERE id=$1',[id])).rows[0];
        assert.equal(stored.id,id);
        console.log(JSON.stringify({synthetic:true,platform:process.platform,node:process.versions.node,postgres:settings.version.split(' ').slice(0,2).join(' '),
            isolation:dockerFixture?'private_docker_network':'unix_socket_only',defaultNoMigration:true,baseReadyDoesNotMigrate:true,
            startupWorkerStartsMigration:true,anonymousReads100NoDdlRetry:true,strictFlag:true,concurrent30SingleDdl:true,twoInstancesReady:true,
            enabledWorkerCreatesProof:true,lockTimeoutFailsClosed:true,legacyConcurrentReadsWithTwoConnections:true,legacyReadsAndReceiptUnaffected:true,
            lockReleaseRetrySucceeds:true,incompatibleSchemaFailsClosed:true,unvalidatedConstraintRejected:true,schemaRepairRetrySucceeds:true,existingMigrationCompatible:true,
            noFacilityMapRoute:true,sourceRequestsMocked:true,productionWrites:false}));
    } finally {
        if(blocker){try{await blocker.query('ROLLBACK');}catch{}blocker.release();}
        for(const app of apps) await app.close();
        await pool.end();
    }
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
