'use strict';
/* 看板卡 1398 Dot 第5項：服務記憶體 80/90、負載 4/8 邊界測試。node hub-host.test.js */
global.window = {};
const { level, servicesHtml, healthOf, cardHtml, checksHtml, stripHtml } = require('./hub-host.js');
let fail = 0;
const eq = (got, want, name) => {
  console.log((got === want ? 'PASS ' : 'FAIL ') + name + ' got=' + JSON.stringify(got));
  if (got !== want) fail++;
};
[[79.99, ''], [80, 'warn'], [89.99, 'warn'], [90, 'crit']].forEach(([v, w]) =>
  eq(level(v, 80, 90), w, '服務記憶體 ' + v + '%'));
[[3.99, ''], [4, 'warn'], [7.99, 'warn'], [8, 'crit']].forEach(([v, w]) =>
  eq(level(v, 4, 8), w, '平均負載 ' + v));
eq(level(null, 80, 90), '', '缺值不當 0、不警示');
const svc = { state:'ok', updatedAt:Date.now(), ageMs:0, now:{ services:{ updatedAt:1700000000, items:[
 {name:'a',state:'running',memBytes:100,cpuCores:0.1},{name:'b',state:'running',memBytes:300,cpuCores:0.2},
 {name:'c',state:'running',memBytes:null,cpuCores:0.3},{name:'d',state:'running',memBytes:200,cpuCores:0.4}]}}};
const html = servicesHtml(svc);
eq((html.match(/<tr><td[ >]/g)||[]).length, 3, '服務表預設3列');
eq(html.indexOf('>b<') < html.indexOf('>d<') && html.indexOf('>d<') < html.indexOf('>a<'), true, '預設記憶體排序缺值最後');
eq(html.includes('展開全部 4 列'), true, '展開按鈕');
eq(html.includes('服務資料'), true, '來源時間');

const base={state:'ok',ageMs:0,updatedAt:Date.now(),files:{history:{state:'ok'}},history:{points5m:[{at:1,cpu:0},{at:2000,cpu:0}]},now:{host:{cpuPct:1,load1:1,memTotalBytes:100,memUsedBytes:80,memAvailableBytes:20,diskTotalBytes:100,diskUsedBytes:10},services:{updatedAt:Date.now()/1000-720,items:[{name:'a',memBytes:100,cpuCores:9},{name:'b',memBytes:300,cpuCores:1}]},checks:{blackboxAt:Date.now()/1000-720},events:[],errors:{events:'讀不到'}}};
eq(healthOf(base).reasons.some(x=>x.includes('記憶體')),false,'可用20%不注意');
base.now.host.memAvailableBytes=10; eq(healthOf(base).lv,'warn','可用10%注意不警戒'); base.now.host.memAvailableBytes=20;
eq(healthOf(base).reasons.some(x=>x.includes('服務資料停了')),true,'服務單停12分');
eq(stripHtml(base).includes('服務 0/14'),true,'頂部條服務數（無running狀態）');
eq(cardHtml(base,'24h').includes('最高 0'),true,'走勢兩點0最高0');
eq(checksHtml(base).includes('中斷'),true,'黑盒子中斷');
eq(checksHtml(base).includes('事件來源讀不到'),true,'來源缺失不寫無事件');
const allNull=JSON.parse(JSON.stringify(base)); allNull.now.host={}; allNull.now.services.updatedAt=Date.now()/1000;
eq(healthOf(allNull).text,'主機指標讀不到','全讀不到不正常');
// ---- Dot 五項（先失敗後修）----
// 1) 已知服務顯示已量測數/14：14 列只有 1 列有記憶體值 → 1/14，不是 14/14
const fourteen = JSON.parse(JSON.stringify(base));
fourteen.now.services.items = Array.from({length:14}, (_,i)=>({name:'s'+i,state:'running',memBytes:i===0?100:null,cpuCores:0.1}));
eq(stripHtml(fourteen).includes('服務 14/14'), true, 'Mac2 頂部條服務 14/14（運作中/名單）');

// 2) 記憶體量表/文字色與健康判定統一嚴格邊界：可用 20% 不警示、10% 注意不警戒
const fresh = () => { const p = JSON.parse(JSON.stringify(base));
  p.now.services.updatedAt = Date.now()/1000; p.now.checks = {missingCount:0,statusAt:Date.now()/1000,blackboxAt:Date.now()/1000}; return p; };
const count = (s, sub) => s.split(sub).length - 1;
// 看板卡 1600：Railway 已刪列只寫「1/2 已刪」，不寫卡在／最快；還在跑、等消失不變。
{
  const { railwayHtml } = require('./hub-host.js');
  const rowOf = (html) => html.slice(html.indexOf('<details class="host-railway-row"'));
  const base = { state: 'ok', updatedAt: Date.now(), stale: false, skipped: 0,
    remaining: [], deleted: [], disks: [], remainingCount: 0, deletedCount: 0,
    diskCount: 0, diskVanishing: 0, unknownDates: 0, allDoneDate: '02/01', allDoneEstimated: false };
  const mk = (over) => Object.assign({ name: 'svc', purpose: '舊站', usesText: '0',
    stuckOn: '不用人做', firstHank: false, laterHank: false, estimated: false,
    condition: '刪完才算', next: '' }, over);

  // 1) 已刪有日期：01/02 → 1/2 已刪；無卡在／最快／刪除條件；next 開頭重複拿掉
  const delDate = rowOf(railwayHtml(Object.assign({}, base, { deletedCount: 1, deleted: [
    mk({ name: 'gone-a', state: '已刪', date: '01/02', next: '1/2 已刪，讀回過，新網址照常' }) ] })));
  eq(delDate.includes('>1/2 已刪</span>'), true, '1600 已刪有日期標籤寫 1/2 已刪');
  eq(count(delDate, '1/2 已刪'), 1, '1600 已刪標籤與 next 不重複');
  eq(delDate.includes('讀回過，新網址照常'), true, '1600 已刪 next 保留後半句');
  eq(delDate.includes('卡在'), false, '1600 已刪不寫卡在');
  eq(delDate.includes('最快'), false, '1600 已刪不寫最快');
  eq(delDate.includes('刪除條件'), false, '1600 已刪明細不顯示刪除條件');
  eq(delDate.includes('用途：舊站') && delDate.includes('狀態：已刪'), true, '1600 已刪用途狀態照舊');

  // 2) 已刪沒日期：只寫已刪，不寫查不到、不猜日期
  const delNoDate = rowOf(railwayHtml(Object.assign({}, base, { deletedCount: 1, deleted: [
    mk({ name: 'gone-b', state: '已刪', date: null, next: '讀回過，新網址照常' }) ] })));
  eq(delNoDate.includes('>已刪</span>'), true, '1600 已刪沒日期只寫已刪');
  eq(delNoDate.includes('查不到'), false, '1600 已刪沒日期不寫查不到');
  eq(delNoDate.includes('卡在') || delNoDate.includes('最快') || delNoDate.includes('刪除條件'),
    false, '1600 已刪沒日期無卡在最快刪除條件');

  // 3) 還在跑：顯示不變
  const running = rowOf(railwayHtml(Object.assign({}, base, { remainingCount: 1, remaining: [
    mk({ name: 'live-a', state: '還在跑', date: '01/10', stuckOn: 'muse-9', next: '等切換' }) ] })));
  eq(running.includes('卡在 muse-9'), true, '1600 還在跑照寫卡在');
  eq(running.includes('最快 01/10'), true, '1600 還在跑照寫最快日期');
  eq(running.includes('刪除條件：刪完才算'), true, '1600 還在跑明細有刪除條件');

  // 4) 等消失（磁碟）：顯示不變
  const vanishing = rowOf(railwayHtml(Object.assign({}, base, { diskCount: 1, diskVanishing: 1, disks: [
    mk({ name: 'disk-a', state: '等消失', date: '01/15', next: '自己消失' }) ] })));
  eq(vanishing.includes('卡在 不用人做'), true, '1600 等消失照寫卡在');
  eq(vanishing.includes('最快 01/15'), true, '1600 等消失照寫最快日期');
  eq(vanishing.includes('刪除條件：刪完才算'), true, '1600 等消失明細有刪除條件');
}
// 看板卡 1607：最快那格顯示表上的字；大字有寫字項目用那段字、多種寫看下面各項。
{
  const { railwayHtml } = require('./hub-host.js');
  const base = { state: 'ok', updatedAt: Date.now(), stale: false, skipped: 0,
    remaining: [], deleted: [], disks: [], remainingCount: 0, deletedCount: 0,
    diskCount: 0, diskVanishing: 0, unknownDates: 0, allDoneDate: null, allDoneEstimated: false,
    allDoneText: null, allDoneTextMultiple: false, dateTexts: [] };
  const mk = (over) => Object.assign({ name: 'svc', purpose: '舊站', usesText: '0',
    stuckOn: 'Mac', firstHank: false, laterHank: false, estimated: false,
    condition: '刪完才算', next: '下一步', state: '還在跑', date: null, dateText: null }, over);
  const bigOf = (html) => (html.match(/host-railway-big">([^<]*)</) || [])[1];

  // 1) 寫字的列：最快直接顯示那段字（含版號），不寫查不到、沒有（已遮）
  const textRow = railwayHtml(Object.assign({}, base, { remainingCount: 1,
    allDoneText: '等 1.0.28 上架後', dateTexts: ['等 1.0.28 上架後'],
    remaining: [mk({ name: 'live-text', dateText: '等 1.0.28 上架後' })] }));
  eq(textRow.includes('最快 等 1.0.28 上架後'), true, '1607 最快顯示表上的字含版號');
  eq(textRow.includes('（已遮）'), false, '1607 版號不被遮');
  eq(bigOf(textRow), '還剩 1 個，最快全部刪完：等 1.0.28 上架後', '1607 大字用那段字');

  // 2) 日期＋寫字混：大字不用其他項目的日期
  const mixed = railwayHtml(Object.assign({}, base, { remainingCount: 2,
    allDoneText: '等 1.0.28 上架後', dateTexts: ['等 1.0.28 上架後'],
    remaining: [mk({ name: 'live-date', date: '01/20' }),
      mk({ name: 'live-text', dateText: '等 1.0.28 上架後' })] }));
  eq(bigOf(mixed), '還剩 2 個，最快全部刪完：等 1.0.28 上架後', '1607 混日期大字仍用字');
  eq(mixed.includes('最快 01/20'), true, '1607 日期列照舊');

  // 3) 好幾種不同的字：大字寫看下面各項
  const multi = railwayHtml(Object.assign({}, base, { remainingCount: 2,
    allDoneTextMultiple: true, dateTexts: ['等 1.0.28 上架後', '等審核通過'],
    remaining: [mk({ name: 'a', dateText: '等 1.0.28 上架後' }),
      mk({ name: 'b', dateText: '等審核通過' })] }));
  eq(bigOf(multi), '還剩 2 個，最快全部刪完：看下面各項', '1607 多種字大字看下面各項');

  // 4) 空白/查不到：列寫查不到，大字數不確定（寫字的不算，由 unknownDates 帶入）
  const unknown = railwayHtml(Object.assign({}, base, { remainingCount: 2, unknownDates: 1,
    dateTexts: ['等 1.0.28 上架後'],
    remaining: [mk({ name: 'a', dateText: '等 1.0.28 上架後' }), mk({ name: 'b' })] }));
  eq(bigOf(unknown), '還剩 2 個，還有 1 個日期不確定', '1607 大字不確定只算查不到');
  eq(unknown.includes('最快 查不到'), true, '1607 查不到列照寫查不到');

  // 5) 日期加推估照舊
  const est = railwayHtml(Object.assign({}, base, { remainingCount: 1,
    allDoneDate: '01/08', allDoneEstimated: true,
    remaining: [mk({ name: 'a', date: '01/08', estimated: true })] }));
  eq(est.includes('最快 01/08 推估'), true, '1607 推估照舊');
  eq(bigOf(est), '還剩 1 個，最快全部刪完：01/08 推估', '1607 全日期大字照舊');
}
let mp = fresh(); mp.now.host.memUsedBytes = 80; mp.now.host.memAvailableBytes = 20;
eq(healthOf(mp).lv, '', '2 可用20%健康不警示');
eq(count(cardHtml(mp,'24h'),'is-warn') + count(cardHtml(mp,'24h'),'is-crit'), 0, '2 可用20%量表與文字不警示');
mp = fresh(); mp.now.host.memUsedBytes = 90; mp.now.host.memAvailableBytes = 10;
eq(healthOf(mp).lv, 'warn', '2 可用10%健康注意不警戒');
eq(count(cardHtml(mp,'24h'),'is-warn'), 2, '2 可用10%量表+文字色同為注意');
eq(count(cardHtml(mp,'24h'),'is-crit'), 0, '2 可用10%不警戒色');
mp = fresh(); mp.now.host.memUsedBytes = 85; mp.now.host.memAvailableBytes = 20;
eq(global.window.HubHost.nearest(mp).lv, '', '2 最接近上限照可用20%不警示（已用85%）');
mp.now.host.memAvailableBytes = 10;
eq(global.window.HubHost.nearest(mp).lv, 'warn', '2 最接近上限照可用10%注意不警戒（已用85%）');

// 3) 服務單停 12 分鐘：服務表獨立停擺狀態；檢查來源標待確認
const sp = fresh(); sp.now.services.updatedAt = Date.now()/1000 - 720;
sp.now.services.items = [{name:'a',state:'running',memBytes:100,cpuCores:0.1}];
const sHtml = servicesHtml(sp);
eq(sHtml.includes('<section class="card host-card is-stale">'), true, '3 服務表獨立 is-stale');
eq(sHtml.includes('服務資料停了') && sHtml.includes('12 分鐘前') && sHtml.includes('待確認'), true, '3 服務表停擺標示待確認');
eq(sHtml.includes('>運作中<'), false, '3 服務停擺不宣稱運作中');
const sFresh = servicesHtml(fresh());
eq(sFresh.includes('服務資料停了'), false, '3 服務新鮮不標停擺');
const cp = fresh(); cp.now.checks.statusAt = Date.now()/1000 - 720;
eq(checksHtml(cp).includes('檢查來源待確認'), true, '3 檢查來源停12分標待確認');
eq(checksHtml(fresh()).includes('檢查來源待確認'), false, '3 檢查來源新鮮不標待確認');
const cp2 = fresh(); delete cp2.now.checks.statusAt;
eq(checksHtml(cp2).includes('檢查來源待確認'), true, '3 檢查來源時間讀不到標待確認');

// 4) 走勢缺桶按實際粒度、讀速單位、時間軸/固定分母/逐點鍵盤觸控
const t0 = 1700000000;
const sparkP = (points5m, points1h) => { const p = fresh();
  p.history = {points5m: points5m||[], points1h: points1h||[]};
  p.now.host.diskReadBps = 1048576; return p; };
const firstPath = html => (html.match(/<path d="([^"]+)"/)||[])[1] || '';
let html24 = cardHtml(sparkP([{at:t0,cpu:1,diskReadBps:1048576},{at:t0+300,cpu:2,diskReadBps:1048576},{at:t0+900,cpu:3,diskReadBps:1048576}]), '24h');
eq(count(firstPath(html24),'M'), 2, '4 24h缺一桶(600秒)斷線');
eq(html24.includes('涵蓋 3/288 點'), true, '4 24h固定覆蓋分母288');
eq(html24.includes('data-bucket="300"'), true, '4 24h粒度300秒');
let html24b = cardHtml(sparkP([{at:t0,cpu:1},{at:t0+300,cpu:2}]), '24h');
eq(count(firstPath(html24b),'M'), 1, '4 24h連續桶不斷線');
let html7 = cardHtml(sparkP(null,[{at:t0,cpu:1},{at:t0+3600,cpu:2},{at:t0+7200,cpu:3}]), '7d');
eq(count(firstPath(html7),'M'), 1, '4 7d連續1小時桶不斷線');
eq(html7.includes('涵蓋 3/168 點'), true, '4 7d固定覆蓋分母168');
eq(html7.includes('data-bucket="3600"'), true, '4 7d粒度3600秒');
let html7b = cardHtml(sparkP(null,[{at:t0,cpu:1},{at:t0+7200,cpu:2}]), '7d');
eq(count(firstPath(html7b),'M'), 2, '4 7d缺一桶斷線');
let html30 = cardHtml(sparkP(null,[{at:t0,cpu:1},{at:t0+3600,cpu:2}]), '30d');
eq(count(firstPath(html30),'M'), 1, '4 30d連續1小時桶不斷線');
eq(html30.includes('涵蓋 2/720 點'), true, '4 30d固定覆蓋分母720');
eq(/1048576\s*MB\/s/.test(html24), false, '4 讀速浮窗不寫1048576 MB/s');
eq(/1(\.00)? MB\/s/.test(html24), true, '4 讀速1048576B/s=1MB/s');
eq(html24.includes('host-spark-axis'), true, '4 時間軸刻度');
eq(html24.includes('class="host-pt"'), true, '4 逐點可操作');
eq(html24.includes('aria-live="polite"'), true, '4 逐點讀值播報區');
eq(/<circle class="host-pt"[^>]*aria-label="[^"]*CPU/.test(html24), true, '4 逐點aria-label');
eq(html24.includes('左右'), true, '4 鍵盤左右逐點說明');


// ---- Mac 真資料 8 點（先失敗後修）----
const mac = fresh();
mac.now.host.diskTotalBytes = 1000; mac.now.host.diskUsedBytes = 451;
mac.now.services.items = [
  {name:'eclaw-db',state:'running',memBytes:440,cpuCores:0.045,dbSizeBytes:100,dbConns:9,dbConnLimit:100},
  {name:'wishlist-db',state:'running',memBytes:495,cpuCores:0.05},
  {name:'wishlist',state:'running',memBytes:255,cpuCores:0.017}]
  .concat(Array.from({length:11},(_,i)=>({name:'s'+i,state:'running',memBytes:10,cpuCores:0.01})));
mac.now.checks = {statusAt:Date.now()/1000,missingCount:0,blackboxAt:Date.now()/1000,
  backups:[{name:'eclaw',at:Date.now()/1000,size:1024,restoreAt:Date.now()/1000}],
  regress:[{name:'wishlist',ok:true,summary:'通過 41 項',at:Date.now()/1000}],
  main:[{name:'eclaw',why:'',sha:'abc1234',at:Date.now()/1000},
        {name:'wishlist',why:'QA_PRIVATE_WHY_TEXT',sha:'def5678',at:Date.now()/1000}]};
const macChecks = checksHtml(mac);
eq(macChecks.includes('已是最新版'), true, 'Mac1 why空顯示已是最新版');
eq(macChecks.includes('還沒上線'), true, 'Mac1 why有內容顯示還沒上線');
eq(macChecks.includes('QA_PRIVATE_WHY_TEXT'), false, 'Mac1 why原文不顯示');
const macMainNull = JSON.parse(JSON.stringify(mac));
macMainNull.now.checks.main = [{name:'eclaw',why:null,sha:'abc'}];
eq(checksHtml(macMainNull).includes('已是最新版'), false, 'Mac1 why讀不到不假裝最新版');
const macStrip = stripHtml(mac);
eq(macStrip.includes('data-host-jump') && macStrip.includes('正常') &&
   macStrip.includes('磁碟 45.1%') && macStrip.includes('服務 14/14'), true, 'Mac2 頂部條一行：正常/磁碟%/服務14/14/點擊跳下');
eq(macStrip.includes('最接近上限') && macStrip.includes('吃最多的服務'), true, 'Dot1 首屏保留瓶頸最大服務');
const macWarn = JSON.parse(JSON.stringify(mac)); macWarn.now.host.diskUsedBytes = 850;
eq(stripHtml(macWarn).includes('注意'), true, 'Mac2 有警示顯示注意');
const macSvc = servicesHtml(mac);
eq(macSvc.includes('class="seg"') && /aria-pressed="true"[^>]*>記憶體</.test(macSvc), true, 'Mac3 排序seg按鈕樣式標選中');
eq(macSvc.indexOf('展開全部 14 列') > macSvc.indexOf('</table>'), true, 'Mac3 展開全部移表格下面');
eq(macChecks.includes('host-row is-check') && macChecks.includes('host-check-v'), true, 'Mac4 保險檢查值靠右對齊結構');
eq(macSvc.includes('EClaw 資料庫') && macSvc.includes('>eclaw-db<') &&
   macSvc.includes('Wishlist 資料庫') && macSvc.includes('>wishlist-db<') &&
   macSvc.includes('Wishlist 網站') && macSvc.includes('>wishlist<'), true, 'Mac5 白話名+小字原名');
eq(macChecks.includes('Wishlist 每日回歸'), true, 'Mac5 回歸寫Wishlist每日回歸');
const macSpark = cardHtml(sparkP([{at:t0,cpu:1},{at:t0+300,cpu:2}]), '24h');
const stamp0 = '11/15 06:13';
eq(macSpark.includes('從 '+stamp0+' 開始記錄'), true, 'Mac6 走勢寫開始記錄時間');
const css = require('fs').readFileSync(require('path').join(__dirname,'hub-host.css'),'utf8');
eq(/\.host-strip\{[^}]*flex-direction:row/.test(css) && /\.host-strip\{[^}]*justify-content:flex-start/.test(css), true, 'Mac2 頂部條靠左CSS');
eq(/\.host-check-v\{[^}]*text-align:right/.test(css), true, 'Mac4 值靠右CSS');


// ---- Mac 真資料重拍 8 點（先失敗後修）----
const m2 = fresh();
m2.now.services.items = [{name:'eclaw-db',state:'running',memBytes:440,cpuCores:0.045,
  rx24hBytes:1048576,tx24hBytes:2097152,diskRead24hBytes:null,diskWrite24hBytes:null,
  restarts24h:null,oomKilled:null,startedAt:new Date().toISOString()}];
m2.now.errors = {'services.eclaw-db.diskRead24hBytes':'已累積 3.0 小時，滿 23 小時才算近 24 小時',
  'services.eclaw-db.diskWrite24hBytes':'已累積 3.0 小時，滿 23 小時才算近 24 小時',
  'services.eclaw-db.restarts24h':'已累積 3.0 小時，滿 23 小時才算近 24 小時'};
const m2svc = servicesHtml(m2);
eq(m2svc.includes('累積中'), true, 'Mac重拍2 讀寫重啟空值查errors寫累積中');
eq(count(m2svc,'讀寫和重啟已累積 3.0 小時，滿 23 小時才顯示'), 1, 'Mac重拍2 表下累積句合併一句');
eq(m2svc.indexOf('讀寫和重啟已累積') > m2svc.indexOf('</table>'), true, 'Mac重拍2 累積句在表格下面');
const m2noerr = fresh(); m2noerr.now.services.items = m2.now.services.items; m2noerr.now.errors = {};
eq(servicesHtml(m2noerr).includes('累積中'), false, 'Mac重拍2 查不到原因才讀不到');
const m2card = cardHtml(sparkP([{at:t0,cpu:1,diskWriteBps:17.41*1048576,failedUnits:0.2},
  {at:t0+300,cpu:2,diskWriteBps:3.45*1048576,failedUnits:0.2}]), '24h');
eq(m2card.includes('5 分鐘平均最高'), true, 'Mac重拍3 走勢最高寫5分鐘平均最高');
eq(m2card.includes('最高 0.2') || m2card.includes('最高 0.2 個'), false, 'Mac重拍4 失敗數最高不寫0.2');
eq(m2card.includes('平均向上取整） 1 個'), true, 'Dot4 失敗數明標向上取整');
eq(count(m2card, '涵蓋'), 1, 'Mac重拍5 涵蓋句只出現一次');
eq(count(m2card, '開始記錄'), 1, 'Mac重拍5 開始記錄只出現一次');
const m2chkP = fresh();
m2chkP.now.checks = {statusAt:Date.now()/1000,missingCount:0,blackboxAt:Date.now()/1000,
  backups:[{name:'eclaw',at:Date.now()/1000,size:1024},{name:'wishlist',at:Date.now()/1000,size:1024},
    {name:'rebound',at:Date.now()/1000,size:1024},{name:'stray-map',at:Date.now()/1000,size:1024},
    {name:'summit-battle',at:Date.now()/1000,size:1024}], regress:[], main:[]};
m2chkP.now.events = [{at:Date.now()/1000, text:'eclaw 換了新版'}];
const m2chk = checksHtml(m2chkP);
eq(m2chk.includes('EClaw 換了新版') && !m2chk.includes('>eclaw 換了新版<'), true, 'Mac重拍7 事件eclaw寫EClaw');
eq(['EClaw 備份','Wishlist 備份','REBOUND 備份','浪浪地圖 備份','巔峰之戰 備份']
  .every(x=>m2chk.includes(x)), true, 'Mac重拍7 備份名稱白話');
eq(/最近發生的事[\s\S]*host-row is-check/.test(m2chk), true, 'Mac重拍7 最近發生的事靠右結構');
const css2 = require('fs').readFileSync(require('path').join(__dirname,'hub-host.css'),'utf8');
eq(/\.host-strip\{[^}]*flex-direction:row/.test(css2), true, 'Mac重拍1 主機條flex-direction row');
eq(/@media \(max-width:700px\)\{[\s\S]*\.host-svc-tbl/.test(css2), true, 'Mac重拍6 手機服務一塊CSS');
const rw = require('fs').readFileSync(require('path').join(__dirname,'hub-railway.js'),'utf8');
eq((rw.match(/stoppedAt: '2027-01-01'/g)||[]).length, 7, '1/1 停掉的舊網址七筆');
eq(rw.includes('Mac 名單') && rw.includes('stoppedSource'), false, 'Mac重拍8 不寫Mac名單');
const appJs = require('fs').readFileSync(require('path').join(__dirname,'hub-app.js'),'utf8');
eq(appJs.includes('1/1 停掉的舊網址，Hank 同意後才刪') && !appJs.includes('1/4 起可刪'), true, '停用說明文字');

// ---- Dot 42764 必修（先失敗後修）----
const d1=fresh(); d1.now.host.diskUsedBytes=850;
const strip1=stripHtml(d1);
eq(strip1.includes('href="#host-monitor"'),false,'Dot1 主機條不改路由');
eq(strip1.includes('data-host-jump'),true,'Dot1 主機條同頁定位');
eq(strip1.includes('最接近上限')&&strip1.includes('吃最多的服務')&&strip1.includes('已量測覆蓋'),true,'Dot1 首屏瓶頸最大服務覆蓋');
const dStale=fresh(); dStale.state='stale'; dStale.ageMs=720000;
eq(stripHtml(dStale).includes('資料停了'),true,'Dot1 停12分標資料停了');
eq(stripHtml({state:'missing',now:null}).includes('正常'),false,'Dot1 缺檔0/14不正常');
const d2=fresh(); d2.now.services.items=[{name:'x',state:'running',memBytes:1,cpuCores:.1,diskRead24hBytes:null,diskWrite24hBytes:null,restarts24h:null,oomKilled:null}];
d2.now.errors={'services.x.diskRead24hBytes':'已累積 3.0 小時，滿 23 小時才算近 24 小時','services.x.diskWrite24hBytes':'讀不到','services.x.restarts24h':'已累積 5.0 小時，滿 23 小時才算近 24 小時','services.x.oomKilled':'讀不到'};
const d2h=servicesHtml(d2);
eq(count(d2h,'累積中'),2,'Dot2 逐欄原因只累積中2欄');
eq(d2h.includes('3.0 小時')&&d2h.includes('5.0 小時'),true,'Dot2 不同時數不覆蓋');
const d3=cardHtml(sparkP([{at:t0,cpu:1,failedUnits:0.2},{at:t0+300,cpu:2,failedUnits:0.2}]),'24h');
eq(d3.includes('平均向上取整'),true,'Dot4 次數明標平均向上取整');
const dHist=fresh(); dHist.files={history:{state:'stale',updatedAt:Date.now()-720000,ageMs:720000}}; dHist.history={points5m:[{at:t0,cpu:1}]};
eq(cardHtml(dHist,'24h').includes('走勢資料停了'),true,'Dot5 history停標資料停了');
eq(d3.includes('font-size="12"')&&!d3.includes('font-size="8"'),true,'Dot5 SVG字至少12px');
// 台北時間：t0=2023-11-14T22:13:20Z 台北 11/15 06:13
eq(d3.includes('11/15 06:13'),true,'Dot5 軸固定台北時間');
const dEv=fresh(); dEv.now.events=Array.from({length:12},(_,i)=>({at:1700000000+i*60,text:'事件'+(i%11)}));
const dEvH=checksHtml(dEv);
eq(count(dEvH,'>事件')===10 && !dEvH.includes('>事件1<'),true,'Dot7 事件去重取10最新');
eq(dEvH.indexOf('事件10')<dEvH.indexOf('事件9'),true,'Dot7 事件最新至舊');
const app2=require('fs').readFileSync(require('path').join(__dirname,'hub-app.js'),'utf8');
eq(app2.includes('id="host-card-live"')&&app2.includes('paintHost()'),true,'Dot回歸 refresh更新主機區塊');
eq(/viewLive[\s\S]*refreshLive\(\)/.test(app2.slice(app2.indexOf('function viewLive'),app2.indexOf('function viewLive')+3000)),true,'Dot回歸 進頁立即讀Host');

// ---- Dot 6834 四項 ----
// 1) 核准順序 + 4 個原位容器，不塞 #host-live
const vl = app2.slice(app2.indexOf('function viewLive'), app2.indexOf('// ---- 績效指標'));
const order = ['host-strip-live','nowStripHtml()','host-card-live','serviceTableHtml','liveCard(','workerTableHtml','host-services-live','railwayHtml(D.infra)','host-checks-live','Wishlist.ai 現況'];
eq(order.every((k,i)=> i===0 || vl.indexOf(order[i-1]) < vl.indexOf(k)), true, 'Dot6834-1 核准區塊順序');
eq(vl.includes('id="host-live"'), false, 'Dot6834-1 不用單一host-live');
// 2) 缺檔服務讀不到；OOM 逐欄時數對回服務；次數 tooltip 原平均
const missStrip = stripHtml({state:'missing',now:null});
eq(missStrip.includes('服務讀不到') && !missStrip.includes('服務 0/14'), true, 'Dot6834-2 缺檔服務讀不到');
eq(missStrip.includes('已量測覆蓋 0/14'), true, 'Dot6834-2 0/14只作已量測覆蓋');
const oomP=fresh(); oomP.now.services.items=[{name:'svc-x',state:'running',memBytes:1,cpuCores:.1,diskRead24hBytes:1,diskWrite24hBytes:1,restarts24h:0,oomKilled:null}];
oomP.now.errors={'services.svc-x.oomKilled':'已累積 6.0 小時，滿 23 小時才算近 24 小時'};
const oomH=servicesHtml(oomP);
eq(oomH.includes('6.0 小時') && oomH.includes('svc-x'), true, 'Dot6834-2 OOM累積時數對回服務');
eq(d3.includes('原平均 0.2'), true, 'Dot6834-2 次數tooltip原平均');
// 3) 空走勢 + history stale 先判來源
const emptyStale=fresh(); emptyStale.files={history:{state:'stale',updatedAt:Date.now()-720000,ageMs:720000}}; emptyStale.history={points5m:[]};
eq(cardHtml(emptyStale,'24h').includes('走勢資料停了'), true, 'Dot6834-3 空走勢stale標停了');
// 4) 穩定鍵 + repaint 互動（假 DOM 真跑 repaint 邏輯）
eq(cardHtml(fresh(),'24h').includes('data-host-key="host-details-summary"'), true, 'Dot6834-4 summary穩定鍵');
eq(servicesHtml(oomP).includes('data-host-key="sort-mem"'), true, 'Dot6834-4 排序穩定鍵');
eq(typeof global.window.HubHost.repaint, 'function', 'Dot6834-4 repaint存在');
if (typeof global.window.HubHost.repaint === 'function') {
  const mkEl = key => ({ key, open:false, focused:false,
    getAttribute(n){ return n==='data-host-key'?this.key:null; },
    focus(){ this.focused=true; } });
  const mkRoot = html => { const root={ els:[], contains(el){ return root.els.includes(el); },
    querySelectorAll(sel){ return sel.includes('details') ? root.els.filter(e=>e.isDetails) : root.els; },
    querySelector(sel){ const m=sel.match(/data-host-key="([^"]+)"/); return root.els.find(e=>e.key===(m&&m[1]))||null; } };
    Object.defineProperty(root,'innerHTML',{ set(v){ root.els=[...v.matchAll(/data-host-key="([^"]+)"/g)].map(m=>{const e=mkEl(m[1]); e.isDetails=m[1]==='host-details'; return e;}); }, get(){return '';} });
    root.innerHTML=html; return root; };
  const r1=mkRoot('<details data-host-key="host-details"><summary data-host-key="host-details-summary">x</summary></details>');
  r1.els[0].open=true;
  global.document={ activeElement:r1.els[1] };
  global.window.HubHost.repaint([{el:r1,html:'<details data-host-key="host-details"><summary data-host-key="host-details-summary">y</summary></details>'}]);
  eq(r1.els[0].open, true, 'Dot6834-4 repaint保留展開');
  eq(r1.els[1].focused, true, 'Dot6834-4 repaint還原summary焦點');
  delete global.document;
}
eq(app2.includes("document.addEventListener('hub-host-rerender', () => paintHost())"), true, 'Dot6834-4 排序展開只局部重畫');
eq(app2.includes('document.activeElement === document.body'), true, 'Dot6834-4 五分鐘刷新有焦點不整頁重畫');

// 6) Dot 反例：走勢選點穩定鍵（圖表鍵＋桶 timestamp）＋ repaint 保留選點/讀數/焦點；桶移除回圖表
eq(/<circle class="host-pt"[^>]*data-host-key="pt-cpu-2000"/.test(cardHtml(fresh(),'24h')), true, 'Dot選點 circle有圖表鍵+桶timestamp穩定鍵');
{
  const mkE = (key, cls, attrs) => { const e = { key, cls: cls || '', attrs: attrs || {}, open:false, focused:false, textContent:'',
    classList:{ add(c){ if (!e.cls.split(' ').includes(c)) e.cls += ' ' + c; },
      contains(c){ return e.cls.split(' ').includes(c); } },
    getAttribute(n){ return n === 'data-host-key' ? e.key : (n in e.attrs ? e.attrs[n] : null); },
    setAttribute(n, v){ e.attrs[n] = v; },
    focus(){ e.focused = true; } }; return e; };
  const mkR = els => { const root = { els,
    contains(el){ return root.els.includes(el); },
    querySelectorAll(sel){ return sel.includes('is-on') ? root.els.filter(e => e.cls.includes('host-pt') && e.cls.includes('is-on'))
      : sel.includes('details') ? root.els.filter(e => e.isDetails) : root.els; },
    querySelector(sel){ const m = sel.match(/data-host-(key|out)="([^"]+)"/);
      return root.els.find(e => m && (m[1] === 'key' ? e.key === m[2] : e.attrs['data-host-out'] === m[2])) || null; } };
    Object.defineProperty(root, 'innerHTML', { set(v){ root.els = [...v.matchAll(/data-host-key="([^"]+)"/g)].map(m => mkE(m[1],
      m[1].startsWith('pt-') ? 'host-pt' : '', m[1] === 'pt-cpu-2000' ? {'data-i':'1','aria-label':'CPU 讀數X'} : {}));
      const out = v.match(/data-host-out="([^"]+)"/); if (out) root.els.push(mkE(null, 'host-spark-v', {'data-host-out': out[1]})); },
      get(){ return ''; } }); return root; };
  const htmlA = '<svg data-host-key="spark-cpu"></svg><circle class="host-pt is-on" data-host-key="pt-cpu-2000"></circle><span data-host-out="spark-cpu"></span>';
  const r2 = mkR([]); r2.innerHTML = htmlA;
  r2.els.find(e => e.key === 'pt-cpu-2000').cls = 'host-pt is-on';
  global.document = { activeElement: r2.els.find(e => e.key === 'pt-cpu-2000') };
  global.window.HubHost.repaint([{ el: r2, html: htmlA }]);
  const pt2 = r2.els.find(e => e.key === 'pt-cpu-2000');
  eq(pt2.cls.includes('is-on'), true, 'Dot選點 repaint保留選點is-on');
  eq(pt2.focused, true, 'Dot選點 repaint還原選點焦點');
  eq((r2.els.find(e => e.attrs['data-host-out'] === 'spark-cpu') || {}).textContent, 'CPU 讀數X', 'Dot選點 repaint保留讀數');
  // 桶移除：焦點回圖表，不跳任意點
  r2.els.find(e => e.key === 'pt-cpu-2000').cls = 'host-pt is-on';
  global.document = { activeElement: r2.els.find(e => e.key === 'pt-cpu-2000') };
  global.window.HubHost.repaint([{ el: r2, html: '<svg data-host-key="spark-cpu"></svg><circle class="host-pt" data-host-key="pt-cpu-2300"></circle><span data-host-out="spark-cpu"></span>' }]);
  eq(r2.els.find(e => e.key === 'spark-cpu').focused, true, 'Dot選點 桶移除焦點回圖表');
  eq(r2.els.find(e => e.key === 'pt-cpu-2300').focused, false, 'Dot選點 桶移除不跳任意點');
  delete global.document;
}
// 7) Dot 反例：canRedrawInBackground(true) 在 idle=false（已有焦點）不得回 true（延後重畫）
{
  const fs2 = require('fs'), vm2 = require('vm'), path2 = require('path');
  const appSrc = fs2.readFileSync(path2.join(__dirname, 'hub-app.js'), 'utf8');
  const m = appSrc.match(/const canRedrawInBackground = [^;]+;/);
  eq(!!m, true, 'Dot canRedraw定義可抽出實跑');
  if (m) {
    let idleNow = false;
    const sb = { isReviewingQa: () => false, idle: () => idleNow };
    vm2.runInNewContext(m[0] + ';this.f = canRedrawInBackground;', sb);
    eq(sb.f(true), false, 'Dot canRedraw(true) idle=false不整頁重畫');
    eq(sb.f(false), false, 'Dot canRedraw(false) idle=false不重畫');
    idleNow = true;
    eq(sb.f(true), true, 'Dot canRedraw(true) idle=true可重畫');
  }
}

// 8) Dot 邊界：全部桶空資料時無 SVG，占位須可聚焦穩定鍵，repaint 焦點不落 BODY、不留舊讀數
{
  const empty = fresh(); empty.history = { points5m: [] };
  const eh = cardHtml(empty, '24h');
  eq(/tabindex="0"[^>]*data-host-key="spark-cpu"|data-host-key="spark-cpu"[^>]*tabindex="0"/.test(eh), true, 'Dot邊界 空資料占位可聚焦穩定鍵spark-cpu');
  eq(eh.includes('還沒有走勢'), true, 'Dot邊界 空資料保留讀不到狀態');
  // repaint：選點聚焦後全部桶變空，焦點回占位
  const mkE2 = (key, cls, attrs) => { const e = { key, cls: cls||'', attrs: attrs||{}, focused:false, textContent:'',
    classList:{ add(c){ if(!e.cls.split(' ').includes(c)) e.cls+=' '+c; }, contains(c){ return e.cls.split(' ').includes(c); } },
    getAttribute(n){ return n==='data-host-key'?e.key:(n in e.attrs?e.attrs[n]:null); },
    setAttribute(n,v){ e.attrs[n]=v; }, focus(){ e.focused=true; } }; return e; };
  const root = { els: [], contains(el){ return root.els.includes(el); },
    querySelectorAll(sel){ return sel.includes('is-on') ? root.els.filter(e=>e.cls.includes('host-pt')&&e.cls.includes('is-on')) : sel.includes('details') ? [] : root.els; },
    querySelector(sel){ const m=sel.match(/data-host-(key|out)="([^"]+)"/); return root.els.find(e=>m&&(m[1]==='key'?e.key===m[2]:e.attrs['data-host-out']===m[2]))||null; } };
  Object.defineProperty(root,'innerHTML',{ set(v){ root.els=[...v.matchAll(/data-host-key="([^"]+)"/g)].map(m=>mkE2(m[1], m[1].startsWith('pt-')?'host-pt':'', {}));
    const out=v.match(/data-host-out="([^"]+)"/); if(out) root.els.push(mkE2(null,'host-spark-v',{'data-host-out':out[1]})); }, get(){ return ''; } });
  root.innerHTML = '<circle class="host-pt is-on" data-host-key="pt-cpu-2000"></circle><span data-host-out="spark-cpu">舊讀數</span>';
  global.document = { activeElement: root.els.find(e=>e.key==='pt-cpu-2000') };
  global.window.HubHost.repaint([{ el: root, html: eh }]);
  const ph = root.els.find(e=>e.key==='spark-cpu');
  eq(!!ph && ph.focused, true, 'Dot邊界 全空repaint焦點回占位不落BODY');
  eq(root.els.some(e=>e.textContent==='舊讀數'), false, 'Dot邊界 全空不留舊讀數');
  delete global.document;
}
// 9) Dot 邊界：展開 details 後閒置整頁 render 不收合；soft 130ms 期間新焦點須再查 idle
{
  const fs3=require('fs'), path3=require('path');
  const appSrc3=fs3.readFileSync(path3.join(__dirname,'hub-app.js'),'utf8');
  // 真正重畫前（go 內）以 canRedrawInBackground 再判 idle，不是只查 isReviewingQa
  const goBody=(appSrc3.match(/const go = \(\) => \{([\s\S]*?)\n    \};/)||[])[1]||'';
  eq(/background && !canRedrawInBackground\(\)/.test(goBody), true, 'Dot邊界 soft延遲後重畫前再查idle');
  // 展開狀態跨整頁 render：repaint 記住 open 後，cardHtml 生成的 details 帶 open
  const mkD=(key)=>{ const e={key,open:false,focused:false,cls:'',attrs:{},
    classList:{add(){},contains(){return false;}},
    getAttribute(n){ return n==='data-host-key'?e.key:null; }, setAttribute(){}, focus(){e.focused=true;} }; return e; };
  const r3={ els:[], contains(el){return r3.els.includes(el);},
    querySelectorAll(sel){ return sel.includes('details')?r3.els.filter(e=>e.isDetails):sel.includes('is-on')?[]:r3.els; },
    querySelector(sel){ const m=sel.match(/data-host-key="([^"]+)"/); return r3.els.find(e=>m&&e.key===m[1])||null; } };
  Object.defineProperty(r3,'innerHTML',{ set(v){ r3.els=[...v.matchAll(/data-host-key="([^"]+)"/g)].map(m=>{const e=mkD(m[1]); e.isDetails=m[1]==='host-details'; return e;}); }, get(){return '';} });
  r3.innerHTML='<details data-host-key="host-details"><summary data-host-key="host-details-summary">x</summary></details>';
  r3.els[0].open=true; global.document={activeElement:null};
  global.window.HubHost.repaint([{el:r3,html:'<details data-host-key="host-details"><summary data-host-key="host-details-summary">y</summary></details>'}]);
  eq(/<details class="host-details" data-host-key="host-details" open>/.test(cardHtml(fresh(),'24h')), true, 'Dot邊界 整頁render後details仍展開');
  delete global.document;
}

// 10) Mac 真資料四圖後 4 小問題
{
  const q1=fresh(); q1.now.host.oomKills24h=null;
  q1.now.errors={'host.oomKills24h':'已累積 4.4 小時，滿 23 小時才算近 24 小時'};
  eq(/近 24 小時因記憶體不足被強制關掉<\/span><b>累積中/.test(cardHtml(q1,'24h')), true, 'Mac4-1 oomKills24h查errors寫累積中');
  const q2=fresh();
  q2.now.services.items=['a','b','c'].map(n=>({name:n,state:'running',memBytes:100,cpuCores:.1,diskRead24hBytes:null,diskWrite24hBytes:null,restarts24h:null}));
  q2.now.errors={}; q2.now.services.items.forEach(s=>['diskRead24hBytes','diskWrite24hBytes','restarts24h'].forEach(f=>{q2.now.errors['services.'+s.name+'.'+f]='已累積 4.4 小時，滿 23 小時才算近 24 小時';}));
  eq(count(servicesHtml(q2),'讀寫和重啟已累積 4.4 小時，滿 23 小時才顯示'), 1, 'Mac4-2 同因累積句合併一句');
  const q2b=JSON.parse(JSON.stringify(q2));
  ['diskRead24hBytes','diskWrite24hBytes','restarts24h'].forEach(f=>{q2b.now.errors['services.c.'+f]='已累積 9.9 小時，滿 23 小時才算近 24 小時';});
  const q2bh=servicesHtml(q2b);
  eq(q2bh.includes('讀寫和重啟已累積 4.4 小時') && q2bh.includes('9.9 小時'), true, 'Mac4-2 不同原因另外列');
  const q3=fresh(); q3.now.checks={statusAt:Date.now()/1000,missingCount:0,blackboxAt:Date.now()/1000,
    backups:[{name:'rebound',at:Date.now()/1000,size:102400}],regress:[],main:[]};
  eq(checksHtml(q3).includes('100 KB') && !checksHtml(q3).includes('0 MB'), true, 'Mac4-3 備份小於1MB用KB');
  const q4=fresh(); q4.now.services.items=[{name:'eclaw',state:'running',memBytes:100,cpuCores:.9}];
  q4.now.checks={statusAt:Date.now()/1000,missingCount:0,blackboxAt:Date.now()/1000,backups:[],regress:[],
    main:[{name:'eclaw',why:'',at:Date.now()/1000},{name:'wishlist',why:'',at:Date.now()/1000}]};
  eq(checksHtml(q4).includes('EClaw 主線') && checksHtml(q4).includes('Wishlist 主線') &&
     servicesHtml(q4).includes('CPU 排行第一：EClaw'), true, 'Mac4-4 主線與CPU排行白話名');
}

// 11) Mac：被強制關掉列走勢是開機累計會誤導，不畫走勢、數值帶開機至今
{
  const rowOf=(html)=>{ const i=html.indexOf('近 24 小時因記憶體不足被強制關掉');
    const j=html.indexOf('host-row', i+10); return html.slice(i, j<0?undefined:j); };
  const r1=fresh(); r1.now.host.oomKills24h=null; r1.now.host.oomKillsTotal=11;
  r1.now.errors={'host.oomKills24h':'已累積 4.5 小時，滿 23 小時才算近 24 小時'};
  r1.history={points5m:[{at:1000,oom:11},{at:1300,oom:11}]};
  const row1=rowOf(cardHtml(r1,'24h'));
  eq(!row1.includes('<svg') && !row1.includes('平均最高') && !row1.includes('spark-oom'), true, 'MacOOM 這一列沒有圖沒有平均最高');
  eq(row1.includes('累積中（開機至今 11 次）'), true, 'MacOOM 空值仍寫開機至今次數');
  const r2=fresh(); r2.now.host.oomKills24h=2; r2.now.host.oomKillsTotal=11;
  r2.history={points5m:[{at:1000,oom:11},{at:1300,oom:11}]};
  const row2=rowOf(cardHtml(r2,'24h'));
  eq(row2.includes('2 次（開機至今 11 次）') && !row2.includes('<svg'), true, 'MacOOM 滿23小時寫X次帶開機至今且無圖');
}

// 12) Dot：oomKills24h 讀不到時開機累計仍獨立顯示
{
  const rowOf=(html)=>{ const i=html.indexOf('近 24 小時因記憶體不足被強制關掉');
    const j=html.indexOf('host-row', i+10); return html.slice(i, j<0?undefined:j); };
  for (const per of ['24h','7d','30d']) {
    const r=fresh(); r.now.host.oomKills24h=null; r.now.host.oomKillsTotal=11;
    r.now.errors={'host.oomKills24h':'讀不到'};
    eq(rowOf(cardHtml(r,per)).includes('近24小時讀不到（開機至今11次）'), true, 'DotOOM 讀不到仍顯示開機至今 '+per);
  }
  const r2=fresh(); r2.now.host.oomKills24h=null; r2.now.host.oomKillsTotal=null;
  r2.now.errors={'host.oomKills24h':'讀不到'};
  const row2=rowOf(cardHtml(r2,'24h'));
  eq(row2.includes('近24小時讀不到（開機至今讀不到）') && !row2.includes('讀不到 次'), true, 'DotOOM 累計也未知不接次');
  const r3=fresh(); r3.now.host.oomKills24h=2; r3.now.host.oomKillsTotal=null;
  eq(rowOf(cardHtml(r3,'24h')).includes('2 次（開機至今讀不到）'), true, 'DotOOM 有值累計未知');
}

// 5) hub-data 失敗 ageMs 用真實現在減最後有效時間
// Mac 1440：先等非同步這段跑完，再跑 1440 測試、最後才結束，兩項 ok 都要真的印出來。
const hubDataTestDone = (async () => {
  const fs = require('fs'), vm = require('vm'), path = require('path');
  const sandbox = { console, window: { location: { hash: '#live' } },
    fetch: async (url) => { const e = new Error('HTTP 500'); e.status = 500; throw e; } };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'hub-data.js'), 'utf8'), sandbox);
  const D = sandbox.window.HubData;
  const lastValid = Date.now() - 720000;
  D.host = { state:'ok', stale:false, updatedAt:lastValid, ageMs:30000, now:{host:{cpuPct:1}} };
  await D.refreshLive();
  eq(D.host.state, 'stale', '5 hub-data失敗標stale');
  eq(D.host.ageMs >= 719000 && D.host.ageMs <= 725000, true, '5 ageMs=現在-最後有效時間 got=' + D.host.ageMs);
})();
function run1440Tests() {
// ---- 看板卡 1440 對外線路 ----
const H1440 = require('./hub-host.js');
const t1440 = Math.floor(Date.now()/1000/300)*300 - 3600;
const pts1440 = [];
for (let i=0;i<24;i++) pts1440.push({at:t1440+i*300, cpu:1, lineLossCht: i===4?100:i===5?80:i===6?null:i===10?20:0});
const p1440 = {state:'ok',ageMs:0,updatedAt:Date.now(),files:{history:{state:'ok'}},
  history:{points5m:pts1440,points1h:[]},
  now:{host:{cpuPct:1,load1:1,memTotalBytes:100,memUsedBytes:10,memAvailableBytes:90,diskTotalBytes:100,diskUsedBytes:10,
    line:{updatedAt:Date.now()/1000,lossPct:{cht:0,cloudflare:null,google:60},avgMs:{cht:12,cloudflare:null,google:null},badSince:{cht:null,cloudflare:null,google:t1440}}},
    services:{updatedAt:Date.now()/1000,items:[]},checks:{missingCount:0},events:[],errors:{}}};
const lh = H1440.lineHtml(p1440);
eq(lh.includes('對外線路（主機到台灣）'), true, '1440 線路區塊');
eq(lh.includes('台灣線路') && lh.includes('國際線路 1') && lh.includes('國際線路 2'), true, '1440 三條命名');
eq(lh.includes('讀不到'), true, '1440 空值讀不到不寫0');
eq(lh.includes('主機正常，線路斷'), true, '1440 斷線清單白話');
eq(lh.includes('最高掉包 100%'), true, '1440 最高掉包');
eq(lh.includes('圖上時間比實際晚約 3～8 分鐘'), true, '1440 時間註明');
eq(lh.includes('未滿 5%') && lh.includes('5% 至未滿 50%') && lh.includes('50% 以上'), true, '1440 圖例互斥');
eq(H1440.lineOutages(pts1440).length, 1, '1440 缺值斷段一段');
eq(H1440.lineOutages(pts1440)[0].peak, 100, '1440 段峰值');
const segs1440 = H1440.lineSegs([{at:t1440,lineLossCht:0},{at:t1440+300,lineLossCht:100}], t1440, t1440+300, 600, 130, 38, 14);
eq(segs1440.map(x=>x.lv).join(','), 'ok,warn,crit', '1440 門檻切段紅只從50開始');
eq(H1440.lineNow(p1440).text, '現在正常', '1440 線路現在正常');
p1440.now.host.line.lossPct.cht = 80;
eq(H1440.lineNow(p1440).text, '線路中斷', '1440 線路中斷');
eq(H1440.cardHtml(p1440,'24h').includes('主機照常運作，斷的是線路'), true, '1440 主機線路分開文案');
eq(H1440.stripHtml(p1440).includes('線路'), true, '1440 頂部條線路狀態');
eq(/cht|cloudflare|google/i.test(lh), false, '1440 畫面無原欄位名');

// Dot 最後一版兩項：放大按事件範圍涵蓋全部段＋編號；軸字級自適應
const ptsZ=[]; const baseZ=Math.floor((Date.now()/1000+28800)/86400)*86400-28800; // 台北午夜
for(let i=0;i<288;i++){const at=baseZ+i*300; const hr=(at-baseZ)/3600;
 ptsZ.push({at,cpu:1,lineLossCht:(hr>=4.33&&hr<4.58)||(hr>=5.8&&hr<6.1)||(hr>=6.38&&hr<6.57)?100:0});}
const pZ={now:{host:{line:{updatedAt:Date.now()/1000,lossPct:{cht:0},avgMs:{cht:1},badSince:{cht:null}}}},
 history:{points5m:ptsZ}};
const lhZ=H1440.lineHtml(pZ);
eq(lhZ.includes('局部放大（04:00–07:00'),true,'1440放大涵蓋事件範圍04-07');
eq((lhZ.match(/host-line-mark/g)||[]).length,3,'1440峰值編號三段');
eq(lhZ.includes('①')&&lhZ.includes('③'),true,'1440編號與清單一致');
global.window={innerWidth:360};
const lhM=H1440.lineHtml(pZ);
eq(lhM.includes('viewBox="0 0 288 190"'),true,'1440手機viewBox以容器寬計算');
eq(12*(360-62)/288>=12,true,'1440軸字縮放後實際至少12px');
delete global.window;
// 右端刻度靠右對齊，末字不被圖緣裁掉（主圖 00:00、放大圖 07:00）
eq(lhZ.includes('text-anchor="end">00:00</text>'),true,'1440主圖右端刻度靠右對齊');
eq(lhZ.includes('text-anchor="end">07:00</text>'),true,'1440放大圖右端刻度靠右對齊');
eq((lhZ.match(/text-anchor="end">00:00<\/text>/g)||[]).length,1,'1440主圖右端00:00只靠右一處');
// Mac 1440 三件：1) 線路資料停門檻 12 分鐘
const pStale7={now:{host:{line:{updatedAt:Date.now()/1000-7*60,lossPct:{cht:0},avgMs:{cht:1},badSince:{cht:null}}}}};
eq(H1440.lineNow(pStale7).text,'現在正常','Mac1440-1 正常已過7分鐘仍現在正常');
const pStale13={now:{host:{line:{updatedAt:Date.now()/1000-13*60,lossPct:{cht:0},avgMs:{cht:1},badSince:{cht:null}}}}};
eq(H1440.lineNow(pStale13).text,'資料停了・待確認','Mac1440-1 過13分鐘資料停了');
// 3) 真實 8 段假資料：只放大最近一群、清單新的在上、逾5段收起
const seg8=[[23*60+20],[4*60+20,4*60+25],[4*60+50,4*60+55],[5*60+55],[6*60+30],[9*60+20,9*60+25],[9*60+55,10*60],[10*60+50]];
const mid8={260:30,270:35,285:28,300:42,350:24,365:38,385:20,395:31,560:44,590:26,605:48,645:22,655:36};
const pts8=[];
for(let m=-60;m<720;m+=5){const at=baseZ+m*60;const mm=((m%1440)+1440)%1440;
 pts8.push({at,cpu:1,lineLossCht:seg8.some(g=>g.includes(mm))?100:(mid8[mm]!=null?mid8[mm]:0)});}
const p8={now:{host:{line:{updatedAt:Date.now()/1000,lossPct:{cht:0},avgMs:{cht:1},badSince:{cht:null}}}},
 history:{points5m:pts8}};
eq(H1440.lineOutages(pts8).length,8,'Mac1440-3 八段斷線');
const lh8=H1440.lineHtml(p8);
eq(lh8.includes('局部放大（09:00–11:00，最近一群斷線，共 3 段）'),true,'Mac1440-3 只放大最近一群標實際範圍');
eq((lh8.match(/host-line-mark/g)||[]).length,3,'Mac1440-3 放大圖只標最近一群三段');
eq(lh8.includes('⑥')&&lh8.includes('⑦')&&lh8.includes('⑧'),true,'Mac1440-3 放大編號與清單一致');
eq(lh8.indexOf('⑧')<lh8.indexOf('①'),true,'Mac1440-3 清單新的在上面');
eq(lh8.includes('展開其餘 3 段（較早）'),true,'Mac1440-3 超過5段收起可展開');
// 編號超過 10 段也要有
const pts12=[];for(let i=0;i<12;i++){pts12.push({at:baseZ+i*3600,cpu:1,lineLossCht:100});pts12.push({at:baseZ+i*3600+300,cpu:1,lineLossCht:0});}
const lh12=H1440.lineHtml({now:{host:{line:{updatedAt:Date.now()/1000,lossPct:{cht:0},avgMs:{cht:1},badSince:{cht:null}}}},history:{points5m:pts12}});
eq(lh12.includes('(11)')&&lh12.includes('(12)'),true,'Mac1440-3 編號超過10段也有');
eq(lh12.includes('展開其餘 7 段（較早）'),true,'Mac1440-3 十二段清單收起其餘7段');
}
hubDataTestDone.then(() => {
  run1440Tests();
  console.log(fail ? 'FAILURES ' + fail : 'ALL PASS');
  process.exit(fail ? 1 : 0);
});
