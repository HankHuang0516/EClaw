'use strict';
// 看板卡 1398 第一段：GET /api/aihankapps/hub/host（Dot 複審 5 點版）
// now/history 各自判定，整體 state 跟 now 走；回傳只挑列出欄位，不認得的不送。
const fs = require('fs');
const path = require('path');
const railway = require('./aihankapps-hub-railway'); // 看板卡 1534

const STALE_MS = 5 * 60 * 1000;
const FUTURE_MS = 30 * 1000;

const HOST_FIELDS = ['updatedAt', 'cpuPct', 'cpuPeak10mPct', 'cpus', 'load1', 'load5', 'load15',
  'memTotalBytes', 'memUsedBytes', 'memAvailableBytes', 'swapUsedPct', 'swapTotalBytes',
  'diskTotalBytes', 'diskUsedBytes', 'diskFreeBytes', 'inodeUsedPct', 'diskBusyPct',
  'diskReadBps', 'diskWriteBps', 'netRxBps', 'netTxBps',
  'pressureCpuPct', 'pressureMemPct', 'pressureIoPct',
  'failedUnitCount', 'oomKills24h', 'oomKillsTotal', 'uptimeSec', 'rebootRequired'];
const SERVICE_FIELDS = ['name', 'state', 'cpuCores', 'memBytes', 'memLimitBytes',
  'rx24hBytes', 'tx24hBytes', 'diskRead24hBytes', 'diskWrite24hBytes',
  'restarts24h', 'restarts', 'cpuPct', 'oomKilled', 'startedAt', 'dbSizeBytes', 'dbConns', 'dbConnLimit', 'dbAt'];
const CHECK_FIELDS = ['statusAt', 'missing', 'missingCount', 'blackboxAt'];
const BACKUP_FIELDS = ['name', 'at', 'size', 'restoreAt'];
const REGRESS_FIELDS = ['name', 'ok', 'at', 'passed'];
const MAIN_FIELDS = ['name', 'why', 'sha', 'at'];
const IMAGE_FIELDS = ['updatedAt', 'imagesBytes', 'imagesReclaimableBytes', 'volumesBytes', 'buildCacheBytes'];
const EVENT_FIELDS = ['at', 'service', 'text'];
const POINT_FIELDS = ['at', 'cpu', 'cpuPeak', 'load1', 'memAvailPct', 'swapPct', 'diskPct', 'inodePct',
  'diskReadBps', 'diskWriteBps', 'diskBusyPct', 'netRxBps', 'netTxBps',
  'pressureCpuPct', 'pressureMemPct', 'pressureIoPct', 'failedUnits', 'oom',
  'lineLossCht', 'lineLossCloudflare', 'lineLossGoogle'];
const APPROVED_ERROR_KEYS = new Set(['monitor',
  ...HOST_FIELDS.map(f => 'host.' + f), ...SERVICE_FIELDS.map(f => 'services.' + f),
  'services', 'services.net24h', 'services.otherMemBytes', 'host.failedUnits',
  'checks', 'images', 'events', 'history', 'host.line',
  ...['cht','cloudflare','google'].flatMap(k=>['host.line.lossPct.'+k,'host.line.avgMs.'+k,'host.line.badSince.'+k])]);
const ERROR_REASONS = ['第一次跑，還沒有上一分鐘', '讀不到', '還沒有資料', '逾時'];

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const scalar = v => (v === null || ['number', 'string', 'boolean'].includes(typeof v)) ? v : undefined;
const TEXT_FIELDS = new Set(['name', 'state', 'startedAt', 'summary', 'why', 'sha', 'service', 'text']);
const BOOL_FIELDS = new Set(['rebootRequired', 'oomKilled', 'ok']);
function cleanText(v) {
  if (typeof v !== 'string') return null;
  const t = v.slice(0, 120);
  // 端點清理：網域名稱、IP、疑似金鑰/密碼字樣整段不送
  if (/[a-z0-9-]+(\.[a-z0-9-]+){2,}/i.test(t) || /\b\d{1,3}(\.\d{1,3}){3}\b/.test(t) ||
      /secret|token|password|passwd|api[_-]?key/i.test(t)) return null;
  return t;
}
function pick(obj, fields) {
  const out = {};
  if (!isObj(obj)) return out;
  for (const f of fields) {
    if (!(f in obj)) continue;
    const v = obj[f];
    if (TEXT_FIELDS.has(f)) out[f] = cleanText(v);
    else if (BOOL_FIELDS.has(f)) out[f] = typeof v === 'boolean' ? v : null;
    else out[f] = (typeof v === 'number' && Number.isFinite(v)) ? v : null;
  }
  return out;
}
const pickRows = (rows, fields) => Array.isArray(rows) ? rows.filter(isObj).map(r => pick(r, fields)) : [];
function cleanErrors(errors, serviceNames) {
  const out = {};
  if (!isObj(errors)) return out;
  const approved = new Set(APPROVED_ERROR_KEYS);
  for (const n of serviceNames || []) {
    approved.add('services.' + n);
    for (const f of [...SERVICE_FIELDS, 'db', 'diskIo']) approved.add('services.' + n + '.' + f);
  }
  for (const f of CHECK_FIELDS) approved.add('checks.' + f);
  for (const f of IMAGE_FIELDS) approved.add('images.' + f);
  for (const [k, v] of Object.entries(errors)) {
    if (!approved.has(k)) continue;
    out[k] = cleanReason(v);
  }
  return out;
}
function cleanReason(v) {
  if (typeof v !== 'string') return '讀不到';
  if (v.includes('這個服務沒有設記憶體上限')) return '這個服務沒有設記憶體上限';
  const m = v.match(/已累積\s*(\d+(?:\.\d+)?)\s*小時/);
  if (m && v.includes('滿 23 小時才算近 24 小時'))
    return '已累積 ' + m[1] + ' 小時，滿 23 小時才算近 24 小時';
  return ERROR_REASONS.find(r => v.includes(r.slice(0, 4))) || '讀不到';
}
const EVENT_SUFFIXES = [' 因記憶體不足被關掉', ' 停下來了', ' 回來了', ' 換了新版',
  ' 重啟了', ' 備份完成', ' 備份沒有做成'];
function cleanEvents(events, known) {
  if (!Array.isArray(events)) return [];
  return events.filter(isObj).filter(e => known.has(e.service) &&
    EVENT_SUFFIXES.some(sfx => e.text === e.service + sfx))
    .map(e => ({ at: (typeof e.at === 'number' && Number.isFinite(e.at)) ? e.at : null,
                 service: e.service, text: e.text }));
}
const numOrNull = v => (typeof v === 'number' && Number.isFinite(v)) ? v : null;
const LINE_KEYS = ['cht', 'cloudflare', 'google'];
function cleanLine(line) {
  if (!isObj(line)) return null;
  const group = (g, max) => {
    const out = {};
    for (const k of LINE_KEYS) {
      const v = isObj(g) ? g[k] : null;
      out[k] = (typeof v === 'number' && Number.isFinite(v) && v >= 0 && (max == null || v <= max)) ? v : null;
    }
    return out;
  };
  return { updatedAt: numOrNull(line.updatedAt),
           lossPct: group(line.lossPct, 100), avgMs: group(line.avgMs, null),
           badSince: group(line.badSince, null) };
}
function cleanNow(d) {
  const items = pickRows(d.services && d.services.items, SERVICE_FIELDS);
  const backups = pickRows((Array.isArray(d.checks && d.checks.backups) ? d.checks.backups : []).map(b => isObj(b)
    ? { ...b, size: b.size != null ? b.size : b.bytes,
        restoreAt: b.restoreAt != null ? b.restoreAt : b.drilled_at } : b), BACKUP_FIELDS);
  const known = new Set([...items.map(i => i.name), ...backups.map(b => b.name)].filter(Boolean));
  const missing = Array.isArray(d.checks && d.checks.missing)
    ? d.checks.missing.filter(n => known.has(n)) : null;
  return {
    at: d.at,
    host: { ...pick(d.host, HOST_FIELDS), line: cleanLine(d.host && d.host.line) },
    services: { updatedAt: numOrNull(d.services && d.services.updatedAt), items,
                otherMemBytes: numOrNull(d.services && d.services.otherMemBytes) },
    checks: { ...pick(d.checks, CHECK_FIELDS), missing,
              backups,
              regress: (Array.isArray(d.checks && d.checks.regress) ? d.checks.regress : [])
                .filter(isObj).map(r => {
                  const row = pick(r, REGRESS_FIELDS);
                  row.passed = (Number.isInteger(r.passed) && r.passed >= 0) ? r.passed : null;
                  row.summary = r.ok === true
                    ? (row.passed != null ? '通過 ' + row.passed + ' 項' : '通過')
                    : r.ok === false ? '沒過，原因看主機紀錄' : null;
                  return row;
                }),
              main: pickRows(d.checks && d.checks.main, MAIN_FIELDS) },
    images: pick(d.images, IMAGE_FIELDS),
    events: cleanEvents(d.events, known),
    errors: cleanErrors(d.errors, items.map(i => i.name)),
  };
}
function cleanHistory(d) {
  return { at: d.at, points5m: pickRows(d.points5m, POINT_FIELDS),
           points1h: pickRows(d.points1h, POINT_FIELDS),
           events: [] };
}

function readOne(dir, name, nowMs, kind) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(dir, name), 'utf8');
  } catch (e) {
    return { state: 'missing', updatedAt: null, ageMs: null, data: null,
             error: e.code === 'ENOENT' ? '檔案還沒有' : '檔案讀不到' };
  }
  let data;
  try { data = JSON.parse(raw); } catch {
    return { state: 'corrupt', updatedAt: null, ageMs: null, data: null, error: '檔案壞掉，讀不出來' };
  }
  const bad = msg => ({ state: 'corrupt', updatedAt: null, ageMs: null, data: null, error: msg });
  if (!isObj(data)) return bad('檔案內容不對');
  if (typeof data.at !== 'number' || !Number.isFinite(data.at) || data.at < 0) return bad('檔案裡的時間不對');
  const updatedAt = data.at * 1000;
  if (updatedAt - nowMs > FUTURE_MS) return bad('檔案時間在未來');
  if (kind === 'now' && (!isObj(data.host) ||
      !HOST_FIELDS.some(f => f in data.host))) return bad('檔案裡沒有主機數值');
  if (kind === 'history' && (!Array.isArray(data.points5m) ||
      !Array.isArray(data.points1h))) return bad('檔案裡沒有走勢結構');
  const ageMs = Math.max(0, nowMs - updatedAt);
  return { state: ageMs > STALE_MS ? 'stale' : 'ok', updatedAt, ageMs,
           data: kind === 'now' ? cleanNow(data) : cleanHistory(data), error: null };
}

function hostPayload(dir, nowMs) {
  const now = readOne(dir, 'now.json', nowMs, 'now');
  const history = readOne(dir, 'history.json', nowMs, 'history');
  return {
    success: true,
    state: now.state,
    stale: now.state === 'stale',
    checkedAt: nowMs,
    updatedAt: now.updatedAt,
    ageMs: now.ageMs,
    now: now.data,
    history: history.data,
    files: {
      now: { state: now.state, updatedAt: now.updatedAt, ageMs: now.ageMs, error: now.error },
      history: { state: history.state, updatedAt: history.updatedAt, ageMs: history.ageMs, error: history.error },
    },
  };
}

function mount(api, options = {}) {
  const dir = options.dir || process.env.VPS_MONITOR_DIR || '/var/lib/vps-monitor';
  const now = options.now || Date.now;
  api.get('/host', async (_req, res) => {
    const payload = hostPayload(dir, now());
    // 看板卡 1534：Railway 還剩什麼搭同一份回應，不多一次請求；讀不到寫還沒有追蹤資料，不拖垮主機數值。
    try {
      payload.railway = options.getPool
        ? await railway.load(options.getPool(), now())
        : { state: 'no-card', rows: [], remaining: [], deleted: [], remainingCount: 0, deletedCount: 0, unknownDates: 0, allDoneDate: null };
    } catch (_) {
      payload.railway = { state: 'none', rows: [], remaining: [], deleted: [], remainingCount: 0, deletedCount: 0, unknownDates: 0, allDoneDate: null };
    }
    res.json(payload);
  });
}

module.exports = { mount, hostPayload, readOne, STALE_MS };
