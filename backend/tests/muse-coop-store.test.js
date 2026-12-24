const assert=require('assert');const{createStore,idempotencyKey}=require('../muse-coop/store');
function fakePool(){const db={state:null,version:0,entries:[],audit:[]};
 const q=async(sql,params=[])=>{
  if(/CREATE TABLE|BEGIN|COMMIT|ROLLBACK|advisory/.test(sql))return{rows:[]};
  if(/FROM muse_coop_state/.test(sql))return{rows:db.state?[{state:db.state,version:db.version}]:[]};
  if(/FROM muse_coop_entries/.test(sql))return{rows:db.entries};
  if(/INSERT INTO muse_coop_entries/.test(sql)){if(!db.entries.some(e=>e.idempotency_key===params[5]))db.entries.push({entry_id:params[1],member_id:params[2],type:params[3],delta:params[4],idempotency_key:params[5],payload:JSON.parse(params[6])});return{rows:[]};}
  if(/INSERT INTO muse_coop_state/.test(sql)){db.state=JSON.parse(params[1]);db.version=params[2];return{rows:[]};}
  if(/INSERT INTO muse_coop_audit/.test(sql)){db.audit.push(params);return{rows:[]};}
  return{rows:[]};};
 return{db,query:q,connect:async()=>({query:q,release(){}})};}
(async()=>{let pass=0;const t=async(n,f)=>{try{await f();console.log('PASS',n);pass++;}catch(e){console.log('FAIL',n,e.message);process.exitCode=1;}};
 await t('withCoop persist+reload',async()=>{const p=fakePool();const s=await createStore({pool:p,env:'test'});
   await s.withCoop('a','join',c=>{c.addMember('a');c.submit({memberId:'a',workId:'w1'});});
   const{coop}=await s.readCoop();assert.deepStrictEqual(coop.balance('a'),{available:20,reserved:10});});
 await t('monthly once, stackJoinMonth=false',async()=>{const p=fakePool();const s=await createStore({pool:p,env:'test',policy:{accumulate:true,stackJoinMonth:false}});
   await s.withCoop('a','join',c=>{c.addMember('a');});
   await s.runMonthly(new Date());const{coop}=await s.readCoop();assert.strictEqual(coop.balance('a').available,30);});
 await t('failed callback discards',async()=>{const p=fakePool();const s=await createStore({pool:p,env:'test'});
   await assert.rejects(s.withCoop('a','x',c=>{c.addMember('a');throw new Error('boom');}));
   await s.withCoop('b','join',c=>c.addMember('b'));
   const v=await s.readonlyView();assert.deepStrictEqual(v.members.map(m=>m.id),['b']);});
 await t('async fn rejected',async()=>{const p=fakePool();const s=await createStore({pool:p,env:'test'});
   await assert.rejects(s.withCoop('a','x',async c=>c.addMember('a')));});
 await t('invalid env',async()=>{await assert.rejects(createStore({pool:fakePool(),env:'x'}));});
 await t('prod policy gate',async()=>{const s=await createStore({pool:fakePool(),env:'prod'});
   await assert.rejects(s.runMonthly(new Date()));});
 await t('mismatch halts + audit',async()=>{const p=fakePool();const s=await createStore({pool:p,env:'test'});
   await s.withCoop('a','join',c=>c.addMember('a'));p.db.entries=[];
   await assert.rejects(s.withCoop('a','x',c=>c.addMember('b')));
   assert.ok(p.db.audit.some(a=>a[1]==='reconcile_halt'));});
 await t('readonly view',async()=>{const p=fakePool();const s=await createStore({pool:p,env:'test'});
   await s.withCoop('a','join',c=>c.addMember('a'));const v=await s.readonlyView();
   assert.strictEqual(v.members[0].available,30);assert.ok(Object.isFrozen(v));});
 console.log(`\n${pass} passed, ${8-pass} failed (final)`);})();
