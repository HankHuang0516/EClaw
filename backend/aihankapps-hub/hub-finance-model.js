/* global window */
'use strict';
// #1464: pure, shared accounting calculations. Monetary values are strings;
// all totals and currency multiplication use bigint integer cents.
(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else window.HubFinanceModel = factory();
})(function () {
  const APPS = Object.freeze({
    wishlist: 'Wishlist', eclawbot: 'EClawbot', 'piggy-mobile': '錢錢長大了',
    'element-fighter': '元素戰機', 'twin-cities': '雙城烽火', 'stray-map': '浪浪地圖',
    dreambuddy: '夢話夥伴', timehut: '拾光', chinesewords: '國小認字寫字',
    bpmf: '幼稚園ㄅㄆㄇ', 'fraud-empire': '詐騙帝國', 'muse-coop': '共好圈',
    'sleep-park': '睡公園', doomsday: '世界末日了沒', chumen: '這樣出門'
  });
  const CATEGORIES = { income: { ads: '廣告', iap: 'App 內購買與訂閱', other: '其他' },
    expense: { hosting: '主機', ai: 'AI 服務', domain: '網域', 'developer-fee': '開發者年費', other: '其他' } };
  const STATES = { ok: '已確認', partial: '還沒過完', 'no-report': '沒有報表', unread: '還沒有資料' };
  function cents(v) {
    if (typeof v !== 'string' || !/^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(v)) return null;
    const negative = v[0] === '-';
    const [whole, fraction = ''] = (negative ? v.slice(1) : v).split('.');
    const magnitude = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0,2));
    return negative ? -magnitude : magnitude;
  }
  function decimal(v) {
    if (v === null || v === undefined) return null;
    const abs = v < 0n ? -v : v;
    return (v < 0n ? '-' : '') + (abs / 100n).toString() + '.' + (abs % 100n).toString().padStart(2, '0');
  }
  function format(v, signed = false) {
    if (v === null || v === undefined) return '—';
    const abs = v < 0n ? -v : v;
    return (v < 0n ? '−' : signed && v > 0n ? '+' : '') + (abs / 100n).toLocaleString('en-US')
      + (abs % 100n ? '.' + (abs % 100n).toString().padStart(2, '0') : '');
  }
  const monthOk = m => typeof m === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(m);
  const monthOf = (now = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit' }).format(new Date(now)).replace(/^(\d{4})\D(\d{2})$/, '$1-$2');
  function shiftMonth(m, by) {
    if (!monthOk(m)) return null;
    const [y,n] = m.split('-').map(Number), d = new Date(Date.UTC(y,n-1+by,1));
    return d.toISOString().slice(0,7);
  }
  const clampMonth = (month, current=monthOf()) => monthOk(month)&&month<=current?month:current;
  const stateLabel=(state,month,current=monthOf())=>state==='partial'&&month<current?'預估':(STATES[state]||STATES.unread);
  const canNextMonth = (month, current=monthOf()) => monthOk(month)&&month<current&&monthOk(shiftMonth(month,1));
  // Integer-dollar 1/2/5 × 10^n ticks, including zero and negative totals.
  function chartAxis(values) {
    let lo=0n, hi=0n;
    for (const v of values) if(v!==null){if(v<lo)lo=v;if(v>hi)hi=v;}
    const desired=(hi-lo+3n)/4n;
    let scale=100n;while(scale*10n<desired)scale*=10n;
    const tick=[scale,2n*scale,5n*scale,10n*scale].find(v=>v>=desired)||10n*scale;
    const floor=(v,d)=>v>=0n?v/d:(v-d+1n)/d;
    const min=floor(lo,tick)*tick;let max=hi===lo?min+tick*4n:-floor(-hi,tick)*tick;
    if(hi>0n&&max===hi)max+=tick;
    const ticks=[];for(let v=min;v<=max;v+=tick)ticks.push(v);
    return {min,max,tick,ticks};
  }
  const known = e => cents(e.amountTwd) !== null;
  function sum(entries) {
    const a = entries.filter(known);
    if (!a.length) return null;
    return a.reduce((s,e) => s + cents(e.amountTwd), 0n);
  }
  function summary(data, month) {
    const sources = Array.isArray(data.sources) ? data.sources : [];
    const rows = (data.entries || []).filter(e => e.month === month);
    const coverage = new Map((data.coverage || []).filter(c => c.month === month).map(c => [c.source,c]));
    const status = new Map(sources.map(s => [s.id, coverage.get(s.id)?.state || (rows.some(e => e.source === s.id) ? (rows.some(e => e.source===s.id && e.status==='estimate') ? 'partial':'ok') : 'unread')]));
    const available = rows.filter(e => !['unread','no-report'].includes(status.get(e.source)));
    const absent = sources.filter(s => status.get(s.id)==='unread');
    const noReport = sources.filter(s => status.get(s.id)==='no-report');
    const unconverted = available.filter(e => !known(e));
    const incomplete = absent.length + unconverted.length;
    const estimated = available.some(e=>e.status==='estimate') || [...status.values()].includes('partial');
    const partial = noReport.length>0 || estimated;
    const scoped = (kind, app) => available.filter(e => e.kind===kind && (app===undefined || (app===null ? e.scope==='shared' : e.scope==='app' && e.app===app)));
    const totalIncome=sum(scoped('income')), totalExpense=sum(scoped('expense')), shared=sum(scoped('expense',null));
    const appIncome=sum(scoped('income').filter(e=>e.scope==='app')), appExpense=sum(scoped('expense').filter(e=>e.scope==='app'));
    const appNet=diff(appIncome,appExpense);
    const balance = totalIncome===null || totalExpense===null ? null : totalIncome-totalExpense;
    const apps=Object.entries(APPS).map(([id,name])=>{
      const a=scoped('income',id), b=scoped('expense',id), inc=sum(a), exp=sum(b);
      const relevant=rows.filter(e=>e.scope==='app'&&e.app===id);
      const noReportRow=relevant.some(e=>status.get(e.source)==='no-report');
      const incompleteRow=relevant.some(e=>!known(e)||['unread','no-report'].includes(status.get(e.source)));
      return { id,name,inc,exp,net:inc===null||exp===null?null:inc-exp, entries:relevant,
        state:noReportRow&&!relevant.some(e=>status.get(e.source)==='unread'||!known(e))?'no-report':inc===null||exp===null||incompleteRow?'unread':(a.concat(b).some(e=>e.status==='estimate'||status.get(e.source)==='partial')?'partial':'ok'),
        zero:inc===0n&&exp===0n&&!incompleteRow&&a.concat(b).every(e=>e.status==='final'&&status.get(e.source)==='ok') };
    });
    const categories=Object.fromEntries(Object.entries(CATEGORIES).map(([kind,labels])=>[kind,Object.entries(labels).map(([id,name])=>{
      const entries=scoped(kind).filter(e=>e.category===id); return {id,name,entries,total:sum(entries)};
    })]));
    const sharedCategories=Object.entries(CATEGORIES.expense).map(([id,name])=>{const entries=scoped('expense',null).filter(e=>e.category===id);return {id,name,entries,total:sum(entries)};});
    return {month,sources,rows,available,coverage,status,absent,noReport,unconverted,incomplete,partial,estimated,totalIncome,totalExpense,shared,balance,apps,appCount:apps.length,appIncome,appExpense,appNet,categories,sharedCategories,
      hasData:rows.length>0||coverage.size>0};
  }
  const hasMissing = s => s.incomplete>0||s.noReport.length>0||s.apps.some(a=>a.state==='unread'||a.state==='no-report');
  const allUnknown = a => a.inc===null&&a.exp===null&&a.net===null;
  const groupApps = apps => ({zero:apps.filter(a=>a.zero),unknown:apps.filter(allUnknown),individual:apps.filter(a=>!a.zero&&!allUnknown(a))});
  const sharedRatio = s => s.shared!==null&&s.shared>=0n&&s.appExpense!==null&&s.appExpense>=0n&&s.totalExpense!==null&&s.totalExpense>0n?Number(s.shared*100n/s.totalExpense):null;
  function comparable(a,b) {
    // Compare only like-for-like available sources. If the same sources are
    // unavailable in both months, label the comparison as a known subtotal.
    const unavailable=(s,id)=>['unread','no-report'].includes(s.status.get(id));
    return a.hasData&&b.hasData&&!a.unconverted.length&&!b.unconverted.length
      &&a.sources.length===b.sources.length&&a.sources.every(s=>b.status.has(s.id)&&unavailable(a,s.id)===unavailable(b,s.id));
  }
  function diff(a,b) {return a===null||b===null?null:a-b;}
  return { APPS,CATEGORIES,STATES,cents,decimal,format,monthOk,monthOf,shiftMonth,clampMonth,stateLabel,canNextMonth,chartAxis,sum,summary,hasMissing,allUnknown,groupApps,sharedRatio,comparable,diff };
});
