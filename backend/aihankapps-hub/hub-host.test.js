'use strict';
/* 看板卡 1398 Dot 第5項：服務記憶體 80/90、負載 4/8 邊界測試。node hub-host.test.js */
global.window = {};
const { level, servicesHtml } = require('./hub-host.js');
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
console.log(fail ? fail + ' FAIL' : 'ALL PASS');
process.exit(fail ? 1 : 0);
