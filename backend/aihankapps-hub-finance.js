'use strict';
// #1464 finance. Only the existing console collector may write; only the
// explicitly configured, authenticated owner may read. No amounts in errors.
const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const M = require('./aihankapps-hub/hub-finance-model');
const SCHEMA = [
    'CREATE TABLE IF NOT EXISTS aihankapps_finance_sources (id TEXT PRIMARY KEY, data JSONB NOT NULL)',
    'CREATE TABLE IF NOT EXISTS aihankapps_finance_entries (id TEXT PRIMARY KEY, month TEXT NOT NULL, data JSONB NOT NULL)',
    'CREATE INDEX IF NOT EXISTS aihankapps_finance_month_idx ON aihankapps_finance_entries (month)',
    'CREATE TABLE IF NOT EXISTS aihankapps_finance_coverage (source TEXT NOT NULL, month TEXT NOT NULL, data JSONB NOT NULL, PRIMARY KEY(source,month))',
    'CREATE TABLE IF NOT EXISTS aihankapps_finance_allocations (source TEXT NOT NULL, month TEXT NOT NULL, app TEXT NOT NULL, data JSONB NOT NULL, PRIMARY KEY(source,month,app))'
];
const prepared = new WeakMap();
function prepare(pool) {
    if (!prepared.has(pool)) prepared.set(pool,(async()=>{for(const sql of SCHEMA) await pool.query(sql);})().catch(e=>{prepared.delete(pool);throw e;}));
    return prepared.get(pool);
}
const obj = x => x && typeof x==='object'&&!Array.isArray(x);
const keys = (x,required,optional=[])=>obj(x)&&required.every(k=>Object.hasOwn(x,k))&&Object.keys(x).every(k=>required.includes(k)||optional.includes(k));
const id = x => typeof x==='string'&&/^[a-z0-9][a-z0-9._:-]{0,159}$/.test(x);
const text = (x,max=200)=>typeof x==='string'&&x.length>0&&x.length<=max&&!/[\u0000-\u001f\u007f]/.test(x);
const kind = x => x==='income'||x==='expense';
const status = x => ['estimate','final'].includes(x);
const currency = x=>typeof x==='string'&&/^[A-Z]{3}$/.test(x);
const date = x=>typeof x==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(x)&&!Number.isNaN(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const time = x=>typeof x==='string'&&/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(x)&&date(x.slice(0,10))&&!Number.isNaN(Date.parse(x));
const nullableTime = x=>x===null||time(x);
const amount = x=>M.cents(x)!==null;
function rateParts(rate) {
    if(typeof rate!=='string'||!/^(?:0|[1-9]\d{0,5})(?:\.\d{1,8})?$/.test(rate))return null;
    const [a,b='']=rate.split('.'), scale=10n**BigInt(b.length), n=BigInt(a+b);
    return n>0n?{n,scale}:null;
}
function converted(value,rate) {
    const a=M.cents(value),r=rateParts(rate);
    if(a===null||!r)return null;
    const magnitude=a<0n?-a:a;
    const rounded=(magnitude*r.n+r.scale/2n)/r.scale;
    return a<0n?-rounded:rounded;
}
function invalid(section,index,field) {
    const e=new Error('FINANCE_SHAPE'); e.finance={section,index,field};throw e;
}
function validate(input,{allowFake=false}={}) {
    if(!keys(input,['schema','generatedAt','displayCurrency','sources','entries','coverage','allocations'],['fake','note','rules'])
        ||input.schema!==1||input.displayCurrency!=='TWD'||!time(input.generatedAt)|| (input.fake!==undefined&&typeof input.fake!=='boolean') || (input.fake===true&&!allowFake)) invalid('envelope',null,'schema');
    if(input.note!==undefined&&!text(input.note,500))invalid('envelope',null,'note');
    if(input.rules!==undefined&&(!Array.isArray(input.rules)||input.rules.length>30||input.rules.some(x=>!text(x,500))))invalid('envelope',null,'rules');
    for(const [name,max] of [['sources',100],['entries',5000],['coverage',2000],['allocations',2000]]) if(!Array.isArray(input[name])||input[name].length>max)invalid(name,null,'length');
    const sources=new Map(), seen=new Set();
    input.sources.forEach((s,i)=>{
        if(!keys(s,['id','name','kind','readable','lagDays','lastReadAt','error'])||!id(s.id)||sources.has(s.id)||!text(s.name,80)||!kind(s.kind)||!['auto','manual'].includes(s.readable)
            ||!(s.lagDays===null||Number.isInteger(s.lagDays)&&s.lagDays>=0&&s.lagDays<=365)||!nullableTime(s.lastReadAt)||!(s.error===null||text(s.error))) invalid('sources',i,'source');
        sources.set(s.id,s);
    });
    input.entries.forEach((e,i)=>{
        if(!keys(e,['id','month','periodStart','periodEnd','source','kind','scope','app','category','amount','currency','fx','amountTwd','status','basis','paid','readAt'])
            ||!id(e.id)||seen.has(e.id)||!M.monthOk(e.month)||!date(e.periodStart)||!date(e.periodEnd)||e.periodStart>e.periodEnd
            ||!sources.has(e.source)||sources.get(e.source).kind!==e.kind||!kind(e.kind)||!Object.hasOwn(M.CATEGORIES[e.kind],e.category)
            ||!['app','shared'].includes(e.scope)||(e.scope==='app'?!(Object.hasOwn(M.APPS,e.app)||(allowFake&&/^demo-[a-z]$/.test(e.app))):e.app!==null||e.kind!=='expense')
            ||!amount(e.amount)||!currency(e.currency)||!status(e.status)||!text(e.basis,500)||!['yes','no','unknown'].includes(e.paid)||!time(e.readAt))invalid('entries',i,'entry');
        seen.add(e.id);
        if(e.currency==='TWD'){
            if(e.fx!==null||!amount(e.amountTwd)||M.cents(e.amount)!==M.cents(e.amountTwd))invalid('entries',i,'amountTwd');
        } else if(e.fx===null) {
            if(e.amountTwd!==null)invalid('entries',i,'fx');
        } else if(!keys(e.fx,['rate','date','source'])||!rateParts(e.fx.rate)||!date(e.fx.date)||!text(e.fx.source,80)||!amount(e.amountTwd)||converted(e.amount,e.fx.rate)!==M.cents(e.amountTwd))invalid('entries',i,'amountTwd');
    });
    const coverageKeys=new Set();
    input.coverage.forEach((c,i)=>{
        if(!keys(c,['source','month','state','reason'])||!sources.has(c.source)||!M.monthOk(c.month)||!Object.hasOwn(M.STATES,c.state)||!text(c.reason,500))invalid('coverage',i,'coverage');
        const k=c.source+'|'+c.month;if(coverageKeys.has(k))invalid('coverage',i,'duplicate');coverageKeys.add(k);
    });
    // A submitted entry must belong to the batch's explicit authoritative scope.
    // Reject, rather than silently modifying a source/month the collector did not cover.
    input.entries.forEach((e,i)=>{if(!coverageKeys.has(e.source+'|'+e.month))invalid('entries',i,'coverage');});
    const allocationKeys=new Set();
    input.allocations.forEach((a,i)=>{
        if(!keys(a,['month','source','app','amount','currency','status','basis'])||!M.monthOk(a.month)||sources.get(a.source)?.kind!=='expense'||!(Object.hasOwn(M.APPS,a.app)||(allowFake&&/^demo-[a-z]$/.test(a.app)))
          ||!amount(a.amount)||!currency(a.currency)||!status(a.status)||!text(a.basis,500))invalid('allocations',i,'allocation');
        if(!coverageKeys.has(a.source+'|'+a.month))invalid('allocations',i,'coverage');
        const k=[a.source,a.month,a.app].join('|');if(allocationKeys.has(k))invalid('allocations',i,'duplicate');allocationKeys.add(k);
    });
    return {sources:input.sources,entries:input.entries,coverage:input.coverage,allocations:input.allocations};
}
async function ingest(pool,input,options) {
    const data=validate(input,options); // complete validation before touching data
    await prepare(pool);
    const client=await pool.connect();
    try {
        await client.query('BEGIN');
        // Serialize replacement batches so overlapping coverage cannot leave a mixed snapshot.
        await client.query('LOCK TABLE aihankapps_finance_entries, aihankapps_finance_allocations IN SHARE ROW EXCLUSIVE MODE');
        const entryIds=new Map(), allocationApps=new Map();
        for(const e of data.entries){const k=e.source+'|'+e.month;if(!entryIds.has(k))entryIds.set(k,[]);entryIds.get(k).push(e.id);}
        for(const a of data.allocations){const k=a.source+'|'+a.month;if(!allocationApps.has(k))allocationApps.set(k,[]);allocationApps.get(k).push(a.app);}
        const covered=new Set(data.coverage.map(c=>c.source+'|'+c.month));
        const positions=new Map(data.entries.map((e,i)=>[e.id,i]));
        // A reused id must not move an existing record out of an unlisted month/source.
        if(data.entries.length){
            const existing=(await client.query("SELECT id,month,data->>'source' AS source FROM aihankapps_finance_entries WHERE id=ANY($1::text[])",[data.entries.map(e=>e.id)])).rows;
            for(const e of existing)if(!covered.has(e.source+'|'+e.month))invalid('entries',positions.get(e.id),'existingCoverage');
        }
        // Coverage is the authoritative snapshot boundary. Never touch a source/month
        // absent from coverage, including an existing id from an unlisted scope.
        for(const c of data.coverage){
            const k=c.source+'|'+c.month;
            await client.query("DELETE FROM aihankapps_finance_entries WHERE month=$1 AND data->>'source'=$2 AND NOT (id=ANY($3::text[]))",[c.month,c.source,entryIds.get(k)||[]]);
            await client.query("DELETE FROM aihankapps_finance_allocations WHERE month=$1 AND source=$2 AND NOT (app=ANY($3::text[]))",[c.month,c.source,allocationApps.get(k)||[]]);
        }
        for(const s of data.sources)await client.query('INSERT INTO aihankapps_finance_sources(id,data) VALUES($1,$2::jsonb) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data',[s.id,JSON.stringify(s)]);
        for(const e of data.entries)await client.query('INSERT INTO aihankapps_finance_entries(id,month,data) VALUES($1,$2,$3::jsonb) ON CONFLICT(id) DO UPDATE SET month=EXCLUDED.month,data=EXCLUDED.data',[e.id,e.month,JSON.stringify(e)]);
        for(const c of data.coverage)await client.query('INSERT INTO aihankapps_finance_coverage(source,month,data) VALUES($1,$2,$3::jsonb) ON CONFLICT(source,month) DO UPDATE SET data=EXCLUDED.data',[c.source,c.month,JSON.stringify(c)]);
        for(const a of data.allocations)await client.query('INSERT INTO aihankapps_finance_allocations(source,month,app,data) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(source,month,app) DO UPDATE SET data=EXCLUDED.data',[a.source,a.month,a.app,JSON.stringify(a)]);
        await client.query('COMMIT');
        return {entries:data.entries.length,sources:data.sources.length,coverage:data.coverage.length,allocations:data.allocations.length};
    } catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
}
async function read(pool,month) {
    await prepare(pool);
    const client=await pool.connect();
    try{
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const out={month,displayCurrency:'TWD'};
        out.sources=(await client.query('SELECT data FROM aihankapps_finance_sources ORDER BY id')).rows.map(r=>r.data);
        for(const [key,table] of [['entries','aihankapps_finance_entries'],['coverage','aihankapps_finance_coverage'],['allocations','aihankapps_finance_allocations']]){
            out[key]=(await client.query('SELECT data FROM '+table+' WHERE month BETWEEN $1 AND $2 ORDER BY month',[M.shiftMonth(month,-12),month])).rows.map(r=>r.data);
        }
        await client.query('COMMIT');return out;
    }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
}
function isOwner(req,ownerUserIds,verifiedUserId) {
    const raw=typeof ownerUserIds==='function'?ownerUserIds():ownerUserIds;
    if(typeof raw!=='string'||!raw.trim())return false;
    const allow=raw.split(',').map(s=>s.trim());
    if(allow.some(s=>!s||!/^[A-Za-z0-9_-]{1,120}$/.test(s)))return false;
    // 看板卡1476: verifiedUserId 只由主程式傳入已核實的記住裝置帳號編號
    // (admin:<id> 裝置,每次以當前權限核實);通行碼裝置傳 null,不算本人。
    const id=typeof req.user?.userId==='string'?req.user.userId
        :(typeof verifiedUserId==='string'?verifiedUserId:null);
    return !!id&&allow.includes(id);
}
function mount(router,{getPool,isReady,secret,who,ownerUserIds=()=>process.env.HUB_OWNER_USER_IDS, sessionIdentity,verifiedOwnerUserId,now=Date.now}){
    const fail=(res,n,error,detail)=>res.status(n).json({success:false,error,...(detail?{detail}:{})});
    const privateOnly=(req,res,next)=>{res.set('Cache-Control','private, no-store');next();};
    const guard=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){if(e.finance)return fail(res,400,'FINANCE_SHAPE',e.finance);return fail(res,503,'FINANCE_UNAVAILABLE');}};
    const collector=(req,res,next)=>{
        const match=/^Bearer\s+(\S+)$/i.exec(req.get('authorization')||'');
        const actor=match&&mailbox.identify(secret,match[1],{version:mailbox.versionOf(),disabled:mailbox.disabledOf()});
        if(!actor)return fail(res,401,'FINANCE_UNAUTHORIZED');
        if(actor!=='console')return fail(res,403,'FINANCE_FORBIDDEN');
        if(!isReady())return fail(res,503,'FINANCE_UNAVAILABLE');
        next();
    };
    const parse=express.json({limit:'2mb'});
    router.post('/finance/ingest',privateOnly,collector,(req,res,next)=>parse(req,res,e=>e?fail(res,e.type==='entity.too.large'?413:400,'FINANCE_SHAPE',{section:'envelope',index:null,field:'json'}):next()),guard(async(req,res)=>{
        res.status(201).json({success:true,...await ingest(getPool(),req.body)});
    }));
    router.get('/finance',privateOnly,guard(async(req,res)=>{
        const origin=req.get('origin');
        if(origin&&!['https://eclawbot.com','https://www.eclawbot.com'].includes(origin))return fail(res,403,'FINANCE_FORBIDDEN');
        if(sessionIdentity?.(req))return fail(res,403,'FINANCE_FORBIDDEN');
        const visitor=await who(req);
        if(visitor==='anonymous')return fail(res,401,'FINANCE_UNAUTHORIZED');
        if(visitor!=='admin'||!isOwner(req,ownerUserIds,verifiedOwnerUserId?.(req)))return fail(res,403,'FINANCE_FORBIDDEN');
        if(!isReady())return fail(res,503,'FINANCE_UNAVAILABLE');
        const month=req.query.month===undefined?M.monthOf(now()):req.query.month;
        if(!M.monthOk(month)||month>M.monthOf(now()))return fail(res,400,'FINANCE_SHAPE',{section:'query',index:null,field:'month'});
        res.json({success:true,...await read(getPool(),month)});
    }));
}
module.exports={SCHEMA,prepare,validate,converted,ingest,read,isOwner,mount};
