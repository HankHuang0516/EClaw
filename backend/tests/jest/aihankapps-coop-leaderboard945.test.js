'use strict';
/* #945 Dot 必修1-6 regression：伺服器彙總契約(#937數字欄位)/沖銷/壞資料/
 * 正式頁無假榜/公開白名單/sessionStorage拋錯。假資料。 */
const fs=require('fs');const path=require('path');
const srv=require('../../aihankapps-coop-leaderboard945');
const NOW=new Date('2026-12-24T12:00:00+08:00');
const M=[{id:1,displayName:'小葵（假名）'},{id:2,displayName:'阿哲（假名）'}];
const E=(id,memberId,type,delta,at,extra={})=>({id,memberId,type,delta,at,...extra});
const base=[E(1,1,'grant',30,'2026-12-01T09:00:00+08:00'),E(2,1,'feedback',3,'2026-12-20T09:00:00+08:00'),E(3,2,'grant',30,'2026-12-01T09:00:00+08:00')];
const agg=(m,e,o={})=>srv.aggregatePublic(m,e,{now:NOW,trustedSource:'muse-coop-points937',...o});
describe('#945 Dot regression',()=>{
 test('1 #937數字id/memberId/type join30+feedback3=33',()=>{const r=agg(M,base);expect(r.rows[0]).toMatchObject({balance:33,feedbackPoints:3,monthlyFeedbackCount:1})});
 test('2 排名看回饋不看剩餘',()=>{const r=agg(M,[...base,E(4,2,'grant',30,'2026-12-01T09:00:00+08:00')]);expect(r.rows.map(x=>x.displayName)).toEqual(['小葵（假名）','阿哲（假名）'])});
 test('3 搜尋保留名次',()=>{expect(srv.searchPublic(agg(M,base).rows,'阿哲')[0].rank).toBe(2)});
 test('4 台北月份跨界',()=>{expect(agg(M,[E(1,1,'feedback',3,'2026-11-30T16:30:00Z')]).rows[0].monthlyFeedbackCount).toBe(1)});
 test('5 同ID完全重複只算一次',()=>{const r=agg(M,[...base,base[1]]);expect(r.rows[0].feedbackPoints).toBe(3);expect(r.inconsistencies).toEqual([])});
 test('6 明確pending不計',()=>{expect(agg(M,[E(1,1,'feedback',3,'2026-12-20T09:00:00+08:00',{status:'pending'})]).rows[0].feedbackPoints).toBe(0)});
 test('7 沖銷+3後-3歸0/0 balance30',()=>{const r=agg(M,[...base,E(4,1,'reversal',-3,'2026-12-21T09:00:00+08:00',{reverses:2})]);const row=r.rows.find(x=>x.displayName.startsWith('小葵'));expect([row.feedbackPoints,row.monthlyFeedbackCount,row.balance]).toEqual([0,0,30])});
 test('8 同ID金額衝突全不計並回報',()=>{const r=agg(M,[E(1,1,'grant',30,'2026-12-01T09:00:00+08:00'),E(1,1,'grant',90,'2026-12-01T09:00:00+08:00')]);expect(r.rows[0].balance).toBe(0);expect(r.inconsistencies.length).toBeGreaterThan(0)});
 test('9 未帶status非可信來源不默認合格',()=>{const r=srv.aggregatePublic(M,base,{now:NOW});expect(r.rows[0].balance).toBe(0);expect(r.inconsistencies.length).toBeGreaterThan(0)});
 test('10 格式錯誤不計並回報',()=>{const r=agg(M,[E('x',1,'feedback',3,'bad'),E(2,1,'feedback','3','2026-12-20T09:00:00+08:00')]);expect(r.rows[0].feedbackPoints).toBe(0);expect(r.inconsistencies.length).toBeGreaterThanOrEqual(2)});
 test('11 正式公開JS無demo假榜/原始流水/代號',()=>{const js=fs.readFileSync(path.join(__dirname,'../../public/AiHankApps/coop-leaderboard/coop-leaderboard.js'),'utf8');expect(js).not.toMatch(/demo|DEMO|memberCode|COOP_LEADERBOARD_DATA|ledger/);const html=fs.readFileSync(path.join(__dirname,'../../public/AiHankApps/coop-leaderboard/index.html'),'utf8');expect(html).toContain('還沒有人上榜');expect(html).not.toContain('demoBanner')});
 test('12 公開列只含名次/名稱/三數字',()=>{expect(Object.keys(agg(M,base).rows[0]).sort()).toEqual(['balance','displayName','feedbackPoints','monthlyFeedbackCount','rank'])});
 test('13 sessionStorage存取有try/catch保護',()=>{const js=fs.readFileSync(path.join(__dirname,'../../public/AiHankApps/coop-leaderboard/coop-leaderboard.js'),'utf8');expect(js).toMatch(/try\s*\{[^}]*sessionStorage/)});
 test('14 逐會員對帳比對後端餘額函式',()=>{expect(srv.reconcilePublic(M,base,(id)=>id===1?33:30,{now:NOW,trustedSource:'muse-coop-points937'}).ok).toBe(true);expect(srv.reconcilePublic(M,base,()=>0,{now:NOW,trustedSource:'muse-coop-points937'}).ok).toBe(false)});
 // Dot 複審 5 失敗反例（必修1-4）
 test('15 字串ID兩會員三流水不空榜',()=>{const m=[{id:'m1',displayName:'甲（假名）'},{id:'m2',displayName:'乙（假名）'}];const e=[E('e1','m1','grant',30,'2026-12-01T09:00:00+08:00'),E('e2','m1','feedback',3,'2026-12-20T09:00:00+08:00'),E('e3','m2','grant',30,'2026-12-01T09:00:00+08:00')];const r=agg(m,e);expect(r.rows.map(x=>x.balance)).toEqual([33,30]);expect(r.inconsistencies).toEqual([]);expect(srv.reconcilePublic(m,e,(id)=>id==='m1'?33:30,{now:NOW,trustedSource:'muse-coop-points937'}).ok).toBe(true)});
 test('16 同名會員按穩定ID對帳不串帳30/60',()=>{const m=[{id:'a1',displayName:'同名（假名）'},{id:'a2',displayName:'同名（假名）'}];const e=[E('e1','a1','grant',30,'2026-12-01T09:00:00+08:00'),E('e2','a2','grant',60,'2026-12-01T09:00:00+08:00')];expect(agg(m,e).rows.map(x=>x.balance).sort((x,y)=>x-y)).toEqual([30,60]);expect(srv.reconcilePublic(m,e,(id)=>id==='a1'?30:60,{now:NOW,trustedSource:'muse-coop-points937'}).ok).toBe(true)});
 test('17 沖銷缺reverses不計並回報',()=>{const r=agg(M,[...base,E(4,1,'reversal',-3,'2026-12-21T09:00:00+08:00')]);const row=r.rows.find(x=>x.displayName.startsWith('小葵'));expect([row.feedbackPoints,row.balance]).toEqual([3,33]);expect(r.inconsistencies.length).toBeGreaterThan(0)});
 test('18 跨會員沖銷不計並回報',()=>{const r=agg(M,[...base,E(4,2,'reversal',-3,'2026-12-21T09:00:00+08:00',{reverses:2})]);expect(r.rows.find(x=>x.displayName.startsWith('小葵')).feedbackPoints).toBe(3);expect(r.rows.find(x=>x.displayName.startsWith('阿哲')).balance).toBe(30);expect(r.inconsistencies.length).toBeGreaterThan(0)});
 test('19 同ID一合格一pending全不計',()=>{const r=agg(M,[E(1,1,'feedback',3,'2026-12-20T09:00:00+08:00',{status:'approved'}),E(1,1,'feedback',3,'2026-12-20T09:00:00+08:00',{status:'pending'})]);expect(r.rows[0].feedbackPoints).toBe(0);expect(r.inconsistencies.length).toBeGreaterThan(0)});
 test('20 沖銷原筆不存在/金額不符/重複沖銷不計',()=>{const noOrig=agg(M,[...base,E(4,1,'reversal',-3,'2026-12-21T09:00:00+08:00',{reverses:99})]);expect(noOrig.rows[0].balance).toBe(33);expect(noOrig.inconsistencies.length).toBeGreaterThan(0);const wrongAmt=agg(M,[...base,E(4,1,'reversal',-30,'2026-12-21T09:00:00+08:00',{reverses:2})]);expect(wrongAmt.rows[0].balance).toBe(33);const dup=agg(M,[...base,E(4,1,'reversal',-3,'2026-12-21T09:00:00+08:00',{reverses:2}),E(5,1,'reversal',-3,'2026-12-22T09:00:00+08:00',{reverses:2})]);expect(dup.rows.find(x=>x.displayName.startsWith('小葵')).balance).toBe(30);expect(dup.inconsistencies.length).toBeGreaterThan(0)});
 test('21 搜尋標記原榜列並跳列',()=>{const js=fs.readFileSync(path.join(__dirname,'../../public/AiHankApps/coop-leaderboard/coop-leaderboard.js'),'utf8');expect(js).toMatch(/matched/);expect(js).toMatch(/scrollIntoView/);const css=fs.readFileSync(path.join(__dirname,'../../public/AiHankApps/coop-leaderboard/coop-leaderboard.css'),'utf8');expect(css).toMatch(/\.row\.matched/)});
 // Dot probe3 兩反例
 test('22 同ID缺status與status:null衝突全排除正反排列',()=>{const a=E(1,1,'feedback',3,'2026-12-20T09:00:00+08:00');const b=E(1,1,'feedback',3,'2026-12-20T09:00:00+08:00',{status:null});for(const e of [[a,b],[b,a]]){const r=agg(M,e);expect(r.rows[0].feedbackPoints).toBe(0);expect(r.inconsistencies.length).toBeGreaterThan(0)}});
 test('23 refund不得接受reserve餘額維持30',()=>{const r=agg(M,[E(1,1,'grant',30,'2026-12-01T09:00:00+08:00'),E(2,1,'reserve',10,'2026-12-02T09:00:00+08:00'),E(3,1,'refund',10,'2026-12-03T09:00:00+08:00',{reverses:2})]);expect(r.rows.find(x=>x.displayName.startsWith('小葵')).balance).toBe(30);expect(r.inconsistencies.length).toBeGreaterThan(0);const ok=agg(M,[E(1,1,'grant',30,'2026-12-01T09:00:00+08:00'),E(2,1,'spend',10,'2026-12-02T09:00:00+08:00'),E(3,1,'refund',10,'2026-12-03T09:00:00+08:00',{reverses:2})]);expect(ok.rows.find(x=>x.displayName.startsWith('小葵')).balance).toBe(30);expect(ok.inconsistencies).toEqual([])});
 // #937 已合併（9b44ab006）：同一本帳本串接，假資料逐會員對帳
 const {createCoop}=require('../../muse-coop/points');
 const fakeCoop=()=>{const c=createCoop();c.addMember('m1');c.addMember('m2');c.registerWork('w1','m2');c.submitFeedback({memberId:'m1',workId:'w1',commentId:'c1',text:'這篇的結構很清楚，例子也對得上主題'});c.approveFeedback('c1','rev');c.submit({memberId:'m1',workId:'w2'});c.grantMonthly('m2','2026-12');return c};
 const NAMES=[{id:'m1',displayName:'小葵（假名）'},{id:'m2',displayName:'阿哲（假名）'}];
 test('24 讀#937同一coop帳本逐會員對帳',()=>{const c=fakeCoop();expect(c.balance('m1')).toEqual({available:23,reserved:10});expect(c.balance('m2')).toEqual({available:60,reserved:0});const r=srv.publicRowsFromCoop(c,NAMES,{now:new Date()});expect(r.ok).toBe(true);expect(r.mismatches).toEqual([]);expect(r.inconsistencies).toEqual([]);expect(r.rows).toEqual([{rank:1,displayName:'小葵（假名）',feedbackPoints:3,monthlyFeedbackCount:1,balance:33},{rank:2,displayName:'阿哲（假名）',feedbackPoints:0,monthlyFeedbackCount:0,balance:60}])});
 test('25 帳本與餘額不一致不發布錯帳',()=>{const c=fakeCoop();const tampered={ledger:()=>[...c.ledger(),{id:999,memberId:'m2',type:'grant',delta:30,at:new Date().toISOString()}],balance:(id)=>c.balance(id)};const r=srv.publicRowsFromCoop(tampered,NAMES,{now:new Date()});expect(r.ok).toBe(false);expect(r.rows).toEqual([]);expect(r.mismatches.length).toBeGreaterThan(0)});
 test('26 串接公開列不露ID/流水欄位',()=>{const r=srv.publicRowsFromCoop(fakeCoop(),NAMES,{now:new Date()});for(const row of r.rows)expect(Object.keys(row).sort()).toEqual(['balance','displayName','feedbackPoints','monthlyFeedbackCount','rank']);expect(JSON.stringify(r.rows)).not.toMatch(/m1|m2|commentId|workId|memberId/)});
 // 12/25：總榜是空的時候，常見問題不可以叫人去數總榜；有人上榜就自動換回來
 test('27 「現在裡面有多少人？」跟著總榜有沒有人切換',async()=>{
  const js=fs.readFileSync(path.join(__dirname,'../../public/AiHankApps/coop-leaderboard/coop-leaderboard.js'),'utf8');
  const html=fs.readFileSync(path.join(__dirname,'../../public/AiHankApps/coop-leaderboard/index.html'),'utf8');
  expect(html).toContain('<p id="faqCountEmpty">剛開張，人還不多，你會是最早的一批。</p>');
  expect(html).toContain('<p id="faqCountListed" hidden><a href="#board">點數總榜</a>列出所有社員，一行就是一位，看榜就知道現在有多少人。</p>');
  const run=async(fetchImpl)=>{
   const el=()=>({textContent:'',value:'',hidden:false,querySelector:()=>el(),setAttribute(){},appendChild(){},addEventListener(){}});
   const els={faqCountListed:Object.assign(el(),{hidden:true})};
   const document={getElementById:id=>els[id]||(els[id]=el()),createElement:el};
   const window={addEventListener(){},scrollTo(){},scrollY:0};
   // eslint-disable-next-line no-new-func
   new Function('document','window','sessionStorage','fetch','setTimeout','module',js)(document,window,{getItem:()=>null,setItem(){}},fetchImpl,()=>{},undefined);
   await new Promise(r=>setImmediate(r));
   return [els.faqCountEmpty.hidden,els.faqCountListed.hidden];
  };
  const reply=rows=>()=>Promise.resolve({ok:true,json:()=>Promise.resolve({success:true,rows})});
  expect(await run(reply([]))).toEqual([false,true]);
  expect(await run(()=>Promise.reject(new Error('offline')))).toEqual([false,true]);
  expect(await run(reply(agg(M,base).rows))).toEqual([true,false]);
 });
});
