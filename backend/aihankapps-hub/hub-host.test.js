'use strict';
/* 看板卡 1398 Dot 第5項：服務記憶體 80/90、負載 4/8 邊界測試。node hub-host.test.js */
global.window = {};
const { level } = require('./hub-host.js');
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
console.log(fail ? fail + ' FAIL' : 'ALL PASS');
process.exit(fail ? 1 : 0);
