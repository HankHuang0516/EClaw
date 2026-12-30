'use strict';
// 看板卡 1398 第一段：GET /api/aihankapps/hub/host
// 讀主機上 vps-monitor 每分鐘寫的 now.json / history.json（唯讀掛進來的資料夾），
// 只有頁面打開來問才讀，不加定時抓取。登入由 hub 主路由的 admin/passcode 閘門把關（沒登入 401）。
// 檔案沒有、壞掉、超過 5 分鐘沒更新，都在回應標明 state（ok/stale/missing/corrupt）與最後時間。
// 路徑可用環境變數 VPS_MONITOR_DIR 改（測試用）。公開 repo 不放主機位址、商家名、正式數字。
const fs = require('fs');
const path = require('path');

const STALE_MS = 5 * 60 * 1000;

function readOne(dir, name, nowMs) {
  const file = path.join(dir, name);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { state: 'missing', updatedAt: null, ageMs: null, data: null,
             error: e.code === 'ENOENT' ? '檔案還沒有' : String(e.code || e.message) };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { state: 'corrupt', updatedAt: null, ageMs: null, data: null, error: '檔案壞掉，讀不出來' };
  }
  const atSec = typeof data.at === 'number' ? data.at : null;
  const updatedAt = atSec ? atSec * 1000 : null;
  const ageMs = updatedAt ? Math.max(0, nowMs - updatedAt) : null;
  const state = ageMs === null ? 'corrupt' : ageMs > STALE_MS ? 'stale' : 'ok';
  return { state, updatedAt, ageMs, data, error: state === 'corrupt' ? '檔案裡沒有時間' : null };
}

function hostPayload(dir, nowMs) {
  const now = readOne(dir, 'now.json', nowMs);
  const history = readOne(dir, 'history.json', nowMs);
  // 整體狀態以 now 為準；now 好但 history 壞也要看得出來
  const state = now.state !== 'ok' ? now.state : history.state;
  return {
    success: true,
    state,
    stale: state === 'stale',
    checkedAt: nowMs,
    updatedAt: now.updatedAt,
    ageMs: now.ageMs,
    now: now.data,
    history: history.data ? Object.assign({}, history.data, { prev: undefined, svcDaily: undefined }) : null,
    files: {
      now: { state: now.state, updatedAt: now.updatedAt, ageMs: now.ageMs, error: now.error },
      history: { state: history.state, updatedAt: history.updatedAt, ageMs: history.ageMs, error: history.error },
    },
  };
}

function mount(api, options = {}) {
  const dir = options.dir || process.env.VPS_MONITOR_DIR || '/var/lib/vps-monitor';
  const now = options.now || Date.now;
  api.get('/host', (_req, res) => {
    res.json(hostPayload(dir, now()));
  });
}

module.exports = { mount, hostPayload, readOne, STALE_MS };
