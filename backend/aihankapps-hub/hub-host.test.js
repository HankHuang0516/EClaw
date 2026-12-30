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
eq((html.match(/<tr><td>/g)||[]).length, 3, '服務表預設3列');
eq(html.indexOf('>b<') < html.indexOf('>d<') && html.indexOf('>d<') < html.indexOf('>a<'), true, '預設記憶體排序缺值最後');
eq(html.includes('展開全部 4 列'), true, '展開按鈕');
eq(html.includes('服務資料'), true, '來源時間');

const base={state:'ok',ageMs:0,updatedAt:Date.now(),files:{history:{state:'ok'}},history:{points5m:[{at:1,cpu:0},{at:2000,cpu:0}]},now:{host:{cpuPct:1,load1:1,memTotalBytes:100,memUsedBytes:80,memAvailableBytes:20,diskTotalBytes:100,diskUsedBytes:10},services:{updatedAt:Date.now()/1000-720,items:[{name:'a',memBytes:100,cpuCores:9},{name:'b',memBytes:300,cpuCores:1}]},checks:{blackboxAt:Date.now()/1000-720},events:[],errors:{events:'讀不到'}}};
eq(healthOf(base).reasons.some(x=>x.includes('記憶體')),false,'可用20%不注意');
base.now.host.memAvailableBytes=10; eq(healthOf(base).lv,'warn','可用10%注意不警戒'); base.now.host.memAvailableBytes=20;
eq(healthOf(base).reasons.some(x=>x.includes('服務資料停了')),true,'服務單停12分');
eq(stripHtml(base).includes('已知服務 2/14'),true,'已知服務數');
eq(cardHtml(base,'24h').includes('最高 0'),true,'走勢兩點0最高0');
eq(checksHtml(base).includes('中斷'),true,'黑盒子中斷');
eq(checksHtml(base).includes('事件來源讀不到'),true,'來源缺失不寫無事件');
const allNull=JSON.parse(JSON.stringify(base)); allNull.now.host={}; allNull.now.services.updatedAt=Date.now()/1000;
eq(healthOf(allNull).text,'主機指標讀不到','全讀不到不正常');
// ---- Dot 五項（先失敗後修）----
// 1) 已知服務顯示已量測數/14：14 列只有 1 列有記憶體值 → 1/14，不是 14/14
const fourteen = JSON.parse(JSON.stringify(base));
fourteen.now.services.items = Array.from({length:14}, (_,i)=>({name:'s'+i,state:'running',memBytes:i===0?100:null,cpuCores:0.1}));
eq(stripHtml(fourteen).includes('已知服務 1/14'), true, '1 已知服務已量測 1/14');
eq(stripHtml(fourteen).includes('已知服務 14/14'), false, '1 已知服務不寫 14/14');

// 2) 記憶體量表/文字色與健康判定統一嚴格邊界：可用 20% 不警示、10% 注意不警戒
const fresh = () => { const p = JSON.parse(JSON.stringify(base));
  p.now.services.updatedAt = Date.now()/1000; p.now.checks = {missingCount:0,statusAt:Date.now()/1000,blackboxAt:Date.now()/1000}; return p; };
const count = (s, sub) => s.split(sub).length - 1;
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

// 5) hub-data 失敗 ageMs 用真實現在減最後有效時間
(async () => {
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
  console.log(fail ? fail + ' FAIL' : 'ALL PASS');
  process.exit(fail ? 1 : 0);
})();
