/* global window */
'use strict';
/* 看板卡 1398：Railway 名單設定檔。用「專案＋服務」辨認；專案留空表示只用服務名比對。
   類別：運作中／已停用（停了、還沒刪）。不在名單上的服務由畫面列「還沒分類」，不隱藏。已經刪掉的不列。
   已停用的同時寫在 hub-data.js 的 RAILWAY_STOPPED（不發「沒有在跑」警示），測試會比對兩份一樣。 */
window.HubRailway = [
  { project: '時光相簿', service: 'Timehunt', name: '拾光後台', kind: '運作中' },
  { project: '活字戰紀與其他遊戲', service: 'elegant-rejoicing', name: '這樣出門舊網址', kind: '已停用', stoppedAt: '2027-01-01' },
  { project: 'REBOUND', service: 'rebound-api', name: 'REBOUND 舊網址', kind: '已停用', stoppedAt: '2027-01-01' },
  { project: '活字戰紀與其他遊戲', service: 'leaderboard-api', name: '雙城排行榜舊網址', kind: '已停用', stoppedAt: '2027-01-01' },
  { project: '活字戰紀與其他遊戲', service: 'doomsday-score-api', name: '末日分數舊網址', kind: '已停用', stoppedAt: '2027-01-01' },
  { project: '活字戰紀與其他遊戲', service: 'summit-battle-api', name: '巔峰之戰、雙城舊網址', kind: '已停用', stoppedAt: '2027-01-01' },
  { project: '浪浪地圖', service: 'api', name: '浪浪地圖舊網址', kind: '已停用', stoppedAt: '2027-01-01' },
  { project: 'Wishlist.ai', service: 'wishlist-app', name: 'Wishlist.ai 舊網址', kind: '已停用', stoppedAt: '2027-01-01' }
];
