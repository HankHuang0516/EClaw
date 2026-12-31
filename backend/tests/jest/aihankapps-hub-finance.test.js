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
  if(sql.startsWith('INSERT')){const table=sql.split(' ')[2].split('(')[0];const value=JSON.parse(args.at(-1));staging.set(table+':'+(value.id||[value.source,value.month,value.app].join(':')),value);return {rows:[]};}
  if(sql.startsWith('SELECT')){const table=sql.split('FROM ')[1].split(' ')[0];return {rows:[...saved].filter(([k,v])=>k.startsWith(table+':')&&(!args||v.month>=args[0]&&v.month<=args[1])).map(([,data])=>({data}))};}
  throw Error('unexpected SQL');
 } } ))};
 return pool;
}
function app(pool,ownerUserIds='fake-owner'){
 const a=express();const r=express.Router();
 F.mount(r,{getPool:()=>pool,isReady:()=>true,secret,ownerUserIds,who:async req=>{
  const actor=req.get('x-test-actor');if(!actor)return 'anonymous';
  req.user={userId:actor};return actor==='fake-member'?'member':'admin';
 },sessionIdentity:req=>req.get('x-test-muse')||null});
 a.use(r);return a;
}
test('exact cents, shared deducted once, eight explicit zeros, unknown excluded',()=>{
 const f=fixture(),s=M.summary(f,'2026-12');
 expect(F.validate(f,{allowFake:true}).entries.length).toBeGreaterThan(0);
 expect(M.decimal(s.totalIncome)).toBe('200.00');
 expect(M.decimal(s.totalExpense)).toBe('1500.00');
 expect(M.decimal(s.balance)).toBe('-1300.00');
 expect(M.decimal(s.shared)).toBe('1350.00');
 expect(s.apps.filter(x=>x.zero)).toHaveLength(8);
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
