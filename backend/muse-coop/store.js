// Muse 共好圈 (unofficial) ledger persistence — one action = one DB transaction.
// No shared mutable coop in memory. env explicitly test|prod.
const { createCoop } = require('./points');
const accounts = require('./accounts');
const SCHEMA = `
CREATE TABLE IF NOT EXISTS muse_coop_state(env text PRIMARY KEY, state jsonb NOT NULL, version bigint NOT NULL, updated_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS muse_coop_entries(env text NOT NULL, entry_id bigint NOT NULL, member_id text NOT NULL, type text NOT NULL, delta int NOT NULL, idempotency_key text NOT NULL, payload jsonb NOT NULL, PRIMARY KEY(env,entry_id), UNIQUE(env,idempotency_key));
CREATE TABLE IF NOT EXISTS muse_coop_audit(id bigserial PRIMARY KEY, env text NOT NULL, action text NOT NULL, actor text, reason text, source_id text, at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS muse_coop_meta(env text PRIMARY KEY, data jsonb NOT NULL);${accounts.SCHEMA}`;
function idempotencyKey(e){
  if(e.type==='grant'&&e.reason==='join')return `join:${e.memberId}`;
  if(e.type==='grant'&&e.reason==='monthly')return `monthly:${e.memberId}:${e.period}`;
  if(e.type==='reserve')return `reserve:${e.workId}:${e.memberId}`;
  if(e.type==='spend')return `spend:${e.workId}`;
  if(e.type==='feedback')return `feedback:${e.commentId}`;
  if(['reversal','refund','release'].includes(e.type)&&e.reverses!=null)return `reverse:${e.reverses}`;
  return `entry:${e.id}`;
}
async function createStore(a,b){const{pool,env,config,policy}=a&&a.query?{pool:a,...b}:a;
  if(!['test','prod'].includes(env))throw new Error('env must be explicitly test or prod');
  await pool.query(SCHEMA);
  const canon=o=>JSON.stringify(o,Object.keys(o).sort());
  async function assertMirror(client,coop){
    const{rows:er}=await client.query('SELECT entry_id,member_id,type,delta,idempotency_key,payload FROM muse_coop_entries WHERE env=$1 ORDER BY entry_id',[env]);
    const byId=new Map(er.map(r=>[Number(r.entry_id),r]));const mism=[];
    const ids=new Set(coop.ledger().map(e=>e.id));
    for(const e of coop.ledger()){const s=byId.get(e.id);
      if(!s){mism.push({entryId:e.id,kind:'missing_mirror'});continue;}
      if(canon(s.payload)!==canon(e)||Number(s.delta)!==e.delta||s.member_id!==e.memberId||s.type!==e.type||s.idempotency_key!==idempotencyKey(e))
        mism.push({entryId:e.id});}
    for(const r of er)if(!ids.has(Number(r.entry_id)))mism.push({entryId:Number(r.entry_id),kind:'extra_mirror'});
    if(mism.length)throw new Error('halted: state_entries_mismatch '+JSON.stringify(mism));
  }
  const emptyWorld=()=>({memberMeta:{},assignments:{},diffReports:[],internalReview:{}});
  async function loadWorld(client){
    const{rows}=await client.query('SELECT data FROM muse_coop_meta WHERE env=$1',[env]);
    const w=rows[0]?rows[0].data:emptyWorld();
    return{memberMeta:w.memberMeta||{},assignments:w.assignments||{},diffReports:w.diffReports||[],internalReview:w.internalReview||{}};
  }
  // load／persist（規章 v13 帳號登記）：同一把鎖、同一筆交易裡，先讀這次要用的列給 fn，fn 過了再寫；任何一步失敗整筆退回。
  async function withCoop(actor,action,fn,{reason=null,sourceId=null,load=null,persist=null}={}){
    const client=await pool.connect();let released=false;let coopRef=null;
    try{
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['muse-coop:'+env]);
      const cur=await client.query('SELECT state,version FROM muse_coop_state WHERE env=$1',[env]);
      const coop=createCoop(cur.rows[0]?JSON.stringify(cur.rows[0].state):undefined,config);coopRef=coop;
      await assertMirror(client,coop);
      await client.query('SAVEPOINT before_fn');
      const world=await loadWorld(client);const loaded=load?await load(client,env):null;
      let result;try{result=fn(coop,world,loaded);}catch(fnErr){
        if(/insufficient balance to reverse/.test(fnErr.message)&&cur.rows[0]){
          await client.query('ROLLBACK TO SAVEPOINT before_fn');
          const st=cur.rows[0].state;const cand=JSON.parse(coop.serialize());
          const committedIds=new Set((st.entries||[]).map(e=>e.id));
          const fresh=(cand.unresolvedReversals||[]).filter(u=>committedIds.has(u.entryId)&&!(st.unresolvedReversals||[]).some(x=>x.entryId===u.entryId&&!x.cancelled));
          if(!fresh.length)throw fnErr;
          st.approvalsHalted=true;st.unresolvedReversals=[...(st.unresolvedReversals||[]),...fresh];
          await client.query('UPDATE muse_coop_state SET state=$2,version=version+1,updated_at=now() WHERE env=$1',[env,JSON.stringify(st)]);
          await client.query('INSERT INTO muse_coop_audit(env,action,actor,reason,source_id) VALUES($1,$2,$3,$4,$5)',[env,'halt_persisted',actor,fnErr.message,sourceId]);
          await client.query('COMMIT');throw fnErr;
        }throw fnErr;}
      if(result&&typeof result.then==='function')throw new Error('fn must be sync');
      const frozen=coop.serialize();const snap=createCoop(frozen,config);
      for(const e of snap.ledger())
        await client.query(`INSERT INTO muse_coop_entries(env,entry_id,member_id,type,delta,idempotency_key,payload) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(env,idempotency_key) DO NOTHING`,
          [env,e.id,e.memberId,e.type,e.delta,idempotencyKey(e),JSON.stringify(e)]);
      const ver=(cur.rows[0]?Number(cur.rows[0].version):0)+1;
      await client.query(`INSERT INTO muse_coop_state(env,state,version,updated_at) VALUES($1,$2,$3,now()) ON CONFLICT(env) DO UPDATE SET state=EXCLUDED.state,version=EXCLUDED.version,updated_at=now()`,
        [env,frozen,ver]);
      await client.query('INSERT INTO muse_coop_meta(env,data) VALUES($1,$2) ON CONFLICT(env) DO UPDATE SET data=EXCLUDED.data',[env,JSON.stringify(world)]);
      await client.query('INSERT INTO muse_coop_audit(env,action,actor,reason,source_id) VALUES($1,$2,$3,$4,$5)',[env,action,actor,reason,sourceId]);
      if(persist)await persist(client,env,result);
      await client.query('COMMIT');
      return result;
    }catch(e){
      try{await client.query('ROLLBACK');}catch(_){}
      released=true;client.release();
      if(/halted/.test(e.message)){
        await pool.query('INSERT INTO muse_coop_audit(env,action,actor,reason,source_id) VALUES($1,$2,$3,$4,$5)',[env,'reconcile_halt',actor,e.message,sourceId]);
      }
      throw e;
    }finally{if(!released)client.release();}
  }
  async function verifiedRead(source){
    const client=await pool.connect();let released=false;let coopRef=null;
    try{
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['muse-coop:'+env]);
      const{rows}=await client.query('SELECT state,version FROM muse_coop_state WHERE env=$1',[env]);
      const coop=createCoop(rows[0]?JSON.stringify(rows[0].state):undefined,config);
      await assertMirror(client,coop);
      const world=await loadWorld(client);
      await client.query('COMMIT');
      return{coop,version:rows[0]?Number(rows[0].version):0,halted:false,world};
    }catch(e){
      try{await client.query('ROLLBACK');}catch(_){}
      released=true;client.release();
      if(/halted/.test(e.message))
        await pool.query('INSERT INTO muse_coop_audit(env,action,actor,reason,source_id) VALUES($1,$2,$3,$4,$5)',[env,'reconcile_halt_'+source,'system',e.message,env]);
      if(source==='startup'&&/halted/.test(e.message))return{halted:true};
      throw e;
    }finally{if(!released)client.release();}
  }
  await verifiedRead('startup');
  async function readCoop(){return verifiedRead('read');}
  async function _readCoopOld(){
    const{rows}=await pool.query('SELECT state,version FROM muse_coop_state WHERE env=$1',[env]);
    return{coop:createCoop(rows[0]?JSON.stringify(rows[0].state):undefined,config),version:rows[0]?Number(rows[0].version):0};
  }
  async function readonlyView(){
    let coop,version,halted=false;
    try{({coop,version}=await verifiedRead('read'));}
    catch(e){if(!/halted/.test(e.message))throw e;halted=true;coop=createCoop(undefined,config);version=0;}
    return Object.freeze({env,version,halted:halted||!!JSON.parse(coop.serialize()).approvalsHalted,members:JSON.parse(coop.serialize()).members.map(([id,m])=>({id,left:m.left,...coop.balance(id)}))});
  }
  async function runMonthly(now=new Date(),actor='scheduler'){
    if(env==='prod'&&(!policy||typeof policy.accumulate!=='boolean'||typeof policy.stackJoinMonth!=='boolean'))
      throw new Error('monthly policy undecided; refusing prod run');
    const t=new Date(now.getTime()+8*3600*1000);
    const period=`${t.getUTCFullYear()}-${String(t.getUTCMonth()+1).padStart(2,'0')}`;
    try{return await withCoop(actor,'monthly_grant',coop=>{
      const state=JSON.parse(coop.serialize());let granted=0,skipped=0;const joinPeriod={};
      for(const e of coop.ledger())if(e.type==='grant'&&e.reason==='join'){
        const jt=new Date(new Date(e.at).getTime()+8*3600*1000);
        joinPeriod[e.memberId]=`${jt.getUTCFullYear()}-${String(jt.getUTCMonth()+1).padStart(2,'0')}`;}
      const periods=[];let[y,mo]=period.split('-').map(Number);
      for(let i=0;i<1200;i++){periods.unshift(`${y}-${String(mo).padStart(2,'0')}`);mo--;if(!mo){mo=12;y--;}}
      for(const[memberId,m]of state.members){
        if(m.left){skipped++;continue;}
        for(const per of periods){
          if(joinPeriod[memberId]&&per<=joinPeriod[memberId])continue;
          if(coop.grantMonthly(memberId,per).ok)granted++;
        }}
      return{period,granted,skipped};
    },{reason:period,sourceId:period});}
    catch(e){await pool.query('INSERT INTO muse_coop_audit(env,action,actor,reason,source_id) VALUES($1,$2,$3,$4,$5)',[env,'monthly_grant_failed',actor,e.message,period]);throw e;}
  }
  return{withCoop,readCoop,readonlyView,runMonthly,env,
    listAccounts:f=>accounts.listAccounts(pool,env,f),listFeedbackChecks:f=>accounts.listChecks(pool,env,f)};
}
module.exports={createStore,SCHEMA,idempotencyKey};
