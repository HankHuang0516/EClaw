'use strict';
const M=require('../../aihankapps-hub/hub-finance-model');
const at='2026-12-31T09:37:00+08:00';
const sources=[['sample-ad','假廣告','income'],['sample-store','假商店','income'],['sample-other','假其他收入','income'],['sample-host','假主機','expense'],['sample-ai','假 AI','expense'],['sample-domain','假網域','expense'],['sample-dev','假年費','expense'],['sample-cost','假其他支出','expense'],['sample-unread','假未取得來源','income']].map(([id,name,kind])=>({id,name,kind,readable:'auto',lagDays:1,lastReadAt:id==='sample-unread'?null:at,error:id==='sample-unread'?'還沒有資料':null}));
function fixture({manyMissing=false}={}){
 const entries=[],coverage=[],allocations=[];
 const add=(month,source,category,app,amount,usd=false)=>{
   const kind=sources.find(s=>s.id===source).kind;
   const twd=String(amount)+'.00';
   entries.push({id:[month,source,app||'shared'].join(':'),month,periodStart:month+'-01',periodEnd:month+'-28',source,kind,scope:app?'app':'shared',app,category,amount:usd?'15.00':twd,currency:usd?'USD':'TWD',fx:usd?{rate:'30',date:'2026-12-28',source:'假匯率'}:null,amountTwd:twd,status:'final',basis:'假資料測試',paid:kind==='expense'?'yes':'unknown',readAt:at});
 };
 for(let i=0;i<12;i++){
  const month=M.shiftMonth('2026-12',i-11); const current=i===11;
  if(i===3)continue; // true missing month
  for(const s of sources)coverage.push({source:s.id,month,state:s.id==='sample-unread'?'unread':current&&s.id==='sample-store'?'partial':i===2&&s.id==='sample-dev'?'no-report':'ok',reason:'假資料覆蓋測試'});
  add(month,'sample-ad','ads','wishlist',current?50:40);
  add(month,'sample-store','iap','wishlist',60);
  add(month,'sample-store','iap','eclawbot',50);
  add(month,'sample-store','iap','dreambuddy',current?30:0);
  add(month,'sample-other','other','dreambuddy',10);
  add(month,'sample-cost','other','wishlist',60);
  add(month,'sample-cost','other','eclawbot',30);
  add(month,'sample-cost','other','dreambuddy',60);
  add(month,'sample-host','hosting',null,current?850:800);
  add(month,'sample-ai','ai',null,450,current);
  add(month,'sample-domain','domain',null,50);
  add(month,'sample-dev','developer-fee',null,0);
  for(const app of Object.keys(M.APPS).filter(a=>!['wishlist','eclawbot','dreambuddy','fraud-empire'].includes(a))){
   add(month,'sample-ad','ads',app,0);add(month,'sample-cost','other',app,0);
  }
 }
 if(manyMissing){
   const absentApps=new Set(['sleep-park','doomsday','chumen','element-fighter','timehut']);
   // For the new visual proof, two months have at least 6 completely unknown
   // apps while earlier confirmed months supply real solid dots for comparison.
   for(let i=entries.length-1;i>=0;i--)if(['2026-11','2026-12'].includes(entries[i].month)&&absentApps.has(entries[i].app))entries.splice(i,1);
   for(let i=0;i<10;i++){if(i===3)continue;const month=M.shiftMonth('2026-12',i-11);add(month,'sample-ad','ads','fraud-empire',0);add(month,'sample-cost','other','fraud-empire',0);}
   for(const c of coverage)if(c.source==='sample-unread'&&!['2026-11','2026-12'].includes(c.month))c.state='ok';
 }
 allocations.push({month:'2026-12',source:'sample-host',app:'wishlist',amount:'40.00',currency:'TWD',status:'estimate',basis:'假分攤不計入總支出'});
 return {schema:1,fake:true,generatedAt:at,displayCurrency:'TWD',sources:structuredClone(sources),entries,coverage,allocations};
}
module.exports={fixture};
