'use strict';
const express=require('express');
const request=require('supertest');
const F=require('../../aihankapps-hub-finance');
const M=require('../../aihankapps-hub/hub-finance-model');
const mailbox=require('../../aihankapps-hub-mailbox');
const {fixture}=require('../fixtures/finance-1464.cjs');
const secret='synthetic-only-test-secret-0123456789-abcdef';
function mockPool(){
 const saved=new Map();let staging=null;
 const pool={saved,query:jest.fn(async()=>({rows:[]})),connect:jest.fn(async()=>({release(){},query:async(sql,args)=>{
  if(sql.startsWith('BEGIN')){staging=new Map(saved);return {rows:[]};}
  if(sql==='COMMIT'){saved.clear();for(const [k,v] of staging)saved.set(k,v);return {rows:[]};}
  if(sql==='ROLLBACK'){staging=null;return {rows:[]};}
  if(sql.startsWith('LOCK TABLE'))return {rows:[]};
  if(pool.failOn&&sql.includes(pool.failOn))throw Error('synthetic transaction failure');
  if(sql.startsWith('DELETE')){
   const table=sql.split(' ')[2], [month,source,keep]=args;
   const key=table==='aihankapps_finance_entries'?'id':'app';
   for(const [k,v] of staging)if(k.startsWith(table+':')&&v.month===month&&v.source===source&&!keep.includes(v[key]))staging.delete(k);
   return {rows:[]};
  }
  if(sql.startsWith('INSERT')){const table=sql.split(' ')[2].split('(')[0];const value=JSON.parse(args.at(-1));staging.set(table+':'+(value.id||[value.source,value.month,value.app].join(':')),value);return {rows:[]};}
  if(sql.startsWith("SELECT id,month,data->>"))return {rows:[...staging].filter(([k,v])=>k.startsWith('aihankapps_finance_entries:')&&args[0].includes(v.id)).map(([,v])=>({id:v.id,month:v.month,source:v.source}))};
  if(sql.startsWith('SELECT')){const table=sql.split('FROM ')[1].split(' ')[0];return {rows:[...saved].filter(([k,v])=>k.startsWith(table+':')&&(!args||v.month>=args[0]&&v.month<=args[1])).map(([,data])=>({data}))};}
  throw Error('unexpected SQL');
 } } ))};
 return pool;
}
function app(pool,ownerUserIds='fake-owner'){
 const a=express();const r=express.Router();
 F.mount(r,{getPool:()=>pool,isReady:()=>true,secret,ownerUserIds,now:()=>Date.parse('2026-12-31T12:00:00+08:00'),who:async req=>{
  const actor=req.get('x-test-actor');if(!actor)return 'anonymous';
  req.user={userId:actor};return actor==='fake-member'?'member':'admin';
 },sessionIdentity:req=>req.get('x-test-muse')||null});
 a.use(r);return a;
}
test('exact cents, shared deducted once, eleven explicit zeros, unknown excluded',()=>{
 const f=fixture(),s=M.summary(f,'2026-12');
 expect(F.validate(f,{allowFake:true}).entries.length).toBeGreaterThan(0);
 expect(M.decimal(s.totalIncome)).toBe('200.00');
 expect(M.decimal(s.totalExpense)).toBe('1500.00');
 expect(M.decimal(s.balance)).toBe('-1300.00');
 expect(M.decimal(s.shared)).toBe('1350.00');
 expect(s.apps.filter(x=>x.zero)).toHaveLength(11);
 expect(s.apps.find(x=>x.id==='fraud-empire').net).toBeNull();
 expect(s.incomplete).toBe(1);
 expect(M.comparable(s,M.summary(f,'2026-11'))).toBe(true);
 expect(M.diff(s.balance,M.summary(f,'2026-11').balance)).toBe(-1000n);
 expect(M.summary(f,'2026-04').totalIncome).toBeNull();
 expect(F.converted('0.10','30.12345678')).toBe(301n);
});
test('four states remain distinct; no-report/unread are not zeros',()=>{
 const s=M.summary(fixture(),'2026-03');
 expect(s.status.get('sample-dev')).toBe('no-report');
 expect(s.status.get('sample-unread')).toBe('unread');
 expect(s.status.get('sample-host')).toBe('ok');
 expect(M.summary(fixture(),'2026-12').status.get('sample-store')).toBe('partial');
 expect(s.categories.expense.find(x=>x.id==='developer-fee').total).toBeNull();
});
test('invalid conversion / row rejects entire batch before write',async()=>{
 const pool=mockPool(),f=fixture();f.entries[1].amountTwd='999.00';
 await expect(F.ingest(pool,f,{allowFake:true})).rejects.toMatchObject({finance:{section:'entries',index:1,field:'amountTwd'}});
 expect(pool.query).not.toHaveBeenCalled();expect(pool.connect).not.toHaveBeenCalled();
});
test('same id overwrite, no repeated amount, older rows remain',async()=>{
 const pool=mockPool(),f=fixture();await F.ingest(pool,f,{allowFake:true});
 const count=pool.saved.size;f.entries.at(-1).basis='假資料修訂';
 await F.ingest(pool,f,{allowFake:true});expect(pool.saved.size).toBe(count);
 const r=await F.read(pool,'2026-12');expect(M.summary(r,'2026-12').totalExpense).toBe(150000n);
});
test('read only verified owner; no-store; muse, member and unknown admin denied',async()=>{
 const pool=mockPool(),a=app(pool);
 for(const [headers,status] of [[{},401],[{'x-test-actor':'fake-member'},403],[{'x-test-actor':'fake-admin'},403],[{'x-test-actor':'fake-owner','x-test-muse':'muse-1'},403]]){
  const r=await request(a).get('/finance').set(headers);expect(r.status).toBe(status);expect(r.headers['cache-control']).toContain('no-store');
 }
 expect(pool.connect).not.toHaveBeenCalled();
 const r=await request(a).get('/finance?month=2026-12').set('x-test-actor','fake-owner');expect(r.status).toBe(200);expect(r.body.entries).toEqual([]);
 expect((await request(app(pool,'')).get('/finance').set('x-test-actor','fake-owner')).status).toBe(403);
});
test('only existing collector can write; invalid batch rejected without amount in error',async()=>{
 const pool=mockPool(),a=app(pool),f=fixture();delete f.fake;
 expect((await request(a).post('/finance/ingest').send(f)).status).toBe(401);
 expect((await request(a).post('/finance/ingest').set('Authorization','Bearer '+mailbox.passcode(secret,'muse-1')).send(f)).status).toBe(403);
 f.entries[1].amountTwd='999.00';
 const r=await request(a).post('/finance/ingest').set('Authorization','Bearer '+mailbox.passcode(secret,'console')).send(f);
 expect(r.status).toBe(400);expect(JSON.stringify(r.body)).not.toContain('999');expect(pool.connect).not.toHaveBeenCalled();
 f.entries[1].amountTwd=f.entries[1].amount;
 expect((await request(a).post('/finance/ingest').set('Authorization','Bearer '+mailbox.passcode(secret,'console')).send(f)).status).toBe(201);
});

test('all uppercase three-letter currencies, negative income and expense, exact signed FX',()=>{
 const f=fixture(),income=f.entries.find(e=>e.month==='2026-12'&&e.source==='sample-ad'&&e.app==='wishlist'),expense=f.entries.find(e=>e.month==='2026-12'&&e.source==='sample-ai');
 Object.assign(income,{currency:'HKD',amount:'-10.25',fx:{rate:'4',date:'2026-12-28',source:'假匯率'},amountTwd:'-41.00'});
 Object.assign(expense,{currency:'JPY',amount:'-200.00',fx:{rate:'0.25',date:'2026-12-28',source:'假匯率'},amountTwd:'-50.00'});
 expect(()=>F.validate(f,{allowFake:true})).not.toThrow();
 expect(M.cents('-0.25')).toBe(-25n);expect(F.converted('-0.01','0.5')).toBe(-1n);
 expect(M.summary(f,'2026-12').totalIncome).toBe(10900n);
 expect(M.summary(f,'2026-12').totalExpense).toBe(100000n);
 expect(M.summary(f,'2026-12').balance).toBe(-89100n);
 Object.assign(income,{currency:'EUR',fx:null,amountTwd:null});
 expect(()=>F.validate(f,{allowFake:true})).not.toThrow();expect(M.summary(f,'2026-12').unconverted).toHaveLength(1);
 income.currency='hkd';expect(()=>F.validate(f,{allowFake:true})).toThrow();
});
test('coverage replacement removes absent record, absent months untouched and failed transaction rolls back',async()=>{
 const pool=mockPool(), f=fixture();await F.ingest(pool,f,{allowFake:true});
 const before=await F.read(pool,'2026-12'),beforeKeys=new Map(pool.saved);
 const newBatch={...f,coverage:f.coverage.filter(c=>c.month==='2026-12'&&c.source==='sample-store'),entries:f.entries.filter(e=>e.month==='2026-12'&&e.source==='sample-store'&&e.app!=='eclawbot'),allocations:[]};
 // A later insert failure must undo the earlier deletion.
 pool.failOn='INSERT INTO aihankapps_finance_entries';
 await expect(F.ingest(pool,newBatch,{allowFake:true})).rejects.toThrow('synthetic transaction failure');
 expect(pool.saved).toEqual(beforeKeys);delete pool.failOn;
 await F.ingest(pool,newBatch,{allowFake:true});
 const after=await F.read(pool,'2026-12');
 expect(M.summary(after,'2026-12').totalIncome).toBe(15000n);
 expect(M.summary(after,'2026-11')).toEqual(M.summary(before,'2026-11'));
 expect(after.entries.find(e=>e.month==='2026-12'&&e.source==='sample-store'&&e.app==='eclawbot')).toBeUndefined();
 expect(after.allocations).toEqual(before.allocations);
 // Explicit empty authoritative group also removes its obsolete reference allocations.
 await F.ingest(pool,{...f,coverage:f.coverage.filter(c=>c.month==='2026-12'&&c.source==='sample-host'),entries:[],allocations:[]},{allowFake:true});
 const empty=await F.read(pool,'2026-12');expect(empty.allocations).toEqual([]);
 expect(empty.entries.some(e=>e.month==='2026-12'&&e.source==='sample-host')).toBe(false);
 expect(empty.entries.some(e=>e.month==='2026-11'&&e.source==='sample-host')).toBe(true);
});
test('nice integer ticks cover signed amounts; unread alone is not estimated',()=>{
 const a=M.chartAxis([150000n,20000n]);expect(a.ticks).toEqual([0n,50000n,100000n,150000n,200000n]);
 const b=M.chartAxis([-25000n,150000n]);expect(b.min).toBeLessThanOrEqual(-25000n);expect(b.max).toBeGreaterThanOrEqual(150000n);expect(b.ticks).toContain(0n);
 const f=fixture();expect(M.summary(f,'2026-11').incomplete).toBe(1);expect(M.summary(f,'2026-11').estimated).toBe(false);
 expect(M.summary(f,'2026-12').estimated).toBe(true);expect(M.summary(f,'2026-03').estimated).toBe(false);
});
test('current month can never advance, future URL rejected on server',async()=>{
 expect(M.canNextMonth('2026-12','2026-12')).toBe(false);
 expect(M.canNextMonth('2026-11','2026-12')).toBe(true);
 expect(M.clampMonth('2027-01','2026-12')).toBe('2026-12');
 const r=await request(app(mockPool())).get('/finance?month=2027-01').set('x-test-actor','fake-owner');expect(r.status).toBe(400);
});

test('unlisted source/month cannot be edited explicitly or via moved id',async()=>{
 const pool=mockPool(),f=fixture();await F.ingest(pool,f,{allowFake:true});
 const previous=new Map(pool.saved);
 const row=f.entries.find(e=>e.month==='2026-11'&&e.source==='sample-store');
 const batch={...f,coverage:f.coverage.filter(c=>c.month==='2026-12'&&c.source==='sample-store'),entries:[row],allocations:[]};
 await expect(F.ingest(pool,batch,{allowFake:true})).rejects.toMatchObject({finance:{section:'entries',index:0,field:'coverage'}});
 batch.entries=[{...row,month:'2026-12'}];
 await expect(F.ingest(pool,batch,{allowFake:true})).rejects.toMatchObject({finance:{section:'entries',index:0,field:'existingCoverage'}});
 expect(pool.saved).toEqual(previous);
});

test('new collector app ids are accepted with exact display labels',()=>{
 const f=fixture();expect(M.APPS['sleep-park']).toBe('睡公園');expect(M.APPS.doomsday).toBe('世界末日了沒');expect(M.APPS.chumen).toBe('這樣出門');
 expect(F.validate(f,{allowFake:true}).entries.filter(e=>['sleep-park','doomsday','chumen'].includes(e.app)).length).toBeGreaterThan(0);
});
test('app denominator is derived from current catalogue length',()=>{
 const s=M.summary(fixture(),'2026-12');expect(s.appCount).toBe(Object.keys(M.APPS).length);expect(s.appCount).toBe(15);
});
test('no direct expense is unknown, only explicit zero is zero',()=>{
 const f=fixture();f.entries=f.entries.filter(e=>!(e.month==='2026-12'&&e.kind==='expense'&&e.scope==='app'));
 expect(M.summary(f,'2026-12').appExpense).toBeNull();
 const e=fixture().entries.find(e=>e.month==='2026-12'&&e.kind==='expense'&&e.scope==='app'&&e.amountTwd==='0.00');f.entries.push(e);
 expect(M.summary(f,'2026-12').appExpense).toBe(0n);
});
test('past partial amount is estimated, current partial is not finished',()=>{
 expect(M.stateLabel('partial','2026-11','2026-12')).toBe('預估');
 expect(M.stateLabel('partial','2026-12','2026-12')).toBe('還沒過完');
 expect(M.stateLabel('no-report','2026-11','2026-12')).toBe('沒有報表');
});

test('missing months have hollow existing values, complete months are not missing',()=>{
 const f=fixture({manyMissing:true});
 expect(M.hasMissing(M.summary(f,'2026-12'))).toBe(true);
 expect(M.hasMissing(M.summary(f,'2026-10'))).toBe(false);
 expect(M.summary(f,'2026-04').totalIncome).toBeNull();
});
test('all-three-unknown apps group while a single known number stays visible',()=>{
 const f=fixture({manyMissing:true}), s=M.summary(f,'2026-12');
 expect(M.groupApps(s.apps).unknown).toHaveLength(6);expect(M.groupApps(s.apps).zero).toHaveLength(6);
 const e=fixture().entries.find(e=>e.month==='2026-12'&&e.app==='sleep-park'&&e.kind==='income');f.entries.push(e);
 const g=M.groupApps(M.summary(f,'2026-12').apps);expect(g.unknown).toHaveLength(5);
 expect(g.individual.find(a=>a.id==='sleep-park').inc).toBe(0n);
});
test('a missing share ratio is null rather than an invented percentage',()=>{
 const f=fixture();f.entries=f.entries.filter(e=>!(e.month==='2026-12'&&e.kind==='expense'&&e.scope==='app'));
 const s=M.summary(f,'2026-12');expect(s.appExpense).toBeNull();expect(M.sharedRatio(s)).toBeNull();
 expect(M.sharedRatio(M.summary(fixture(),'2026-12'))).toBe(90);
});
