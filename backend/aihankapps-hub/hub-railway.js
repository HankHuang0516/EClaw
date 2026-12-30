'use strict';
/* 看板卡 1398：Railway 名單設定檔（Mac 2026-12-30 貼卡）。
   用「專案＋服務」辨認；專案留空表示 Mac 名單未給專案、只用服務名比對。
   類別：運作中／轉接／已停用。不在名單上的服務由畫面列「還沒分類」，不隱藏。 */
window.HubRailway = [
  { project: '時光相簿', service: 'Timehunt', name: '拾光後台', kind: '運作中' },
  { project: '', service: 'wishlist-app', name: 'Wishlist.ai 舊版 App 轉接', kind: '轉接' },
  { project: '', service: 'eclaw', name: 'EClawbot 舊版 App 轉接', kind: '轉接' },
  { project: '', service: 'rebound-api', name: 'REBOUND 舊版 App 轉接', kind: '轉接' },
  { project: '', service: 'summit-battle-api', name: '巔峰之戰、雙城舊版 App 轉接', kind: '轉接' },
  { project: '', service: 'leaderboard-api', name: '雙城排行榜舊版 App 轉接', kind: '轉接' },
  { project: '', service: 'doomsday-score-api', name: '末日分數舊版 App 轉接', kind: '轉接' },
  { project: '', service: 'elegant-rejoicing', name: '這樣出門舊版 App 轉接', kind: '轉接' },
  { project: '浪浪地圖', service: 'api', name: '浪浪地圖舊版 App 轉接', kind: '轉接' },
  { project: '', service: 'claude-cli-proxy', name: '舊 AI 代理（準備停用）', kind: '運作中' },
  { project: 'EClaw', service: 'postgres-pgvector', name: 'EClaw 舊資料庫（只留資料）', kind: '已停用', stoppedAt: '2026-12-30', stoppedSource: 'Mac 名單' },
  { project: 'REBOUND', service: 'Postgres', name: 'REBOUND 舊資料庫（只留資料）', kind: '已停用', stoppedAt: '2026-12-30', stoppedSource: 'Mac 名單' },
  { project: 'Wishlist.ai', service: 'Postgres', name: 'Wishlist.ai 舊資料庫（只留資料）', kind: '已停用', stoppedAt: '2026-12-30', stoppedSource: 'Mac 名單' },
  { project: '活字戰紀與其他遊戲', service: 'Postgres-v4gL', name: '活字戰紀與其他遊戲舊資料庫（只留資料）', kind: '已停用', stoppedAt: '2026-12-30', stoppedSource: 'Mac 名單' },
  { project: '浪浪地圖', service: 'PostGIS', name: '浪浪地圖舊資料庫（只留資料）', kind: '已停用', stoppedAt: '2026-12-30', stoppedSource: 'Mac 名單' }
];
