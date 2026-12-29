#!/usr/bin/env node
'use strict';

// Collects daily counts from the back-ends that keep their own databases and hands them to the admin hub.
//
//   node tools/aihankapps-hub/collect.js                 read every back-end, show what would be sent, send nothing
//   node tools/aihankapps-hub/collect.js --commit        read, then import into the hub
//   node tools/aihankapps-hub/collect.js --only rebound  one back-end (ids: rebound, summit, wishlist, stray-map, stray-map-daily, wishlist-users, wishlist-relay, railway, timehut, attention, claude-usage)
//
// `railway` is different: it runs on this Mac and reads every service's traffic, CPU, memory, space and deployment
// status from Railway's metrics API with this Mac's Railway CLI login (railway-metrics.js), read-only.
//
// `timehut` also runs on this Mac: 時光相簿 keeps its accounts in its own server's files, so the server answers the
// counts itself (GET /api/internal/account-stats, counts only) to one shared key. On this Mac the key lives only in
// ~/.config/aihankapps-hub/timehut-stats-key (mode 600, never in git, never printed); on the server it is the Railway
// variable TIMEHUT_STATS_KEY.
//
// `wishlist-users` is the per-account detail behind the Weesh page's 帳戶智慧數據庫 (Hank 2026-11-13). It runs in the
// Wishlist container like `wishlist`, read-only, and brings back one fact per account: counts and times, plus the
// account's display name and a masked sign-in address so the admin can tell accounts apart (backends.js says what
// it never reads).
//
// `wishlist-relay` is the Weesh page's 代問紀錄 (Hank 2026-11-30): one fact per relay room, read the same way. Unlike
// every other source it brings back conversation text, the buyer's questions and the seller's replies, because the
// record is what was asked for; on this Mac the relay tool's decisions (who approved, why a room was left alone, the
// exact comment) are added from a summary that tool writes (RELAY_DECISIONS_FILE).
//
// Reading runs inside each back-end's own container and is read-only. Importing runs the deployed
// backend/scripts/aihankapps-hub-import.js inside the EClaw container. Both go through `railway ssh`, so the
// operator's Railway login is the only credential involved and no secret passes through this tool.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { runRailway, shellFor } = require('../aihankapps-gifts/lib/adapters/transport');
const { BACKENDS, AGGREGATES, DETAIL, remoteScript } = require('./backends');
const railway = require('./railway-metrics');
const { collectAgents } = require('./agents');
const { validateEnvelope, MAX_IMPORT_BYTES } = require('../../backend/aihankapps-hub-store');

const HUB = { project: 'Clawdbot', projectId: '844a6139-9b8f-43d6-a698-f97db1fa05c0', environment: 'production', service: 'eclaw' };
const HUB_APP_DIRS = ['/app/backend', '/app'];
// The envelope travels as one command-line argument (twice base64-encoded); Linux caps a single argument at 128 KiB.
const MAX_SHELL_ENVELOPE_BYTES = 60 * 1024;
const taipeiToday = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString().slice(0, 10);

// 時光相簿 account counts (Hank 2026-11-11). The answer is { total, last7d, last30d, deleted, asOf }: counts only.
// total leaves out deleted accounts; last7d / last30d are null when the server cannot tell (then they are not sent).
const TIMEHUT_STATS_URL = 'https://just-healing-production.up.railway.app/api/internal/account-stats';
// 每個帳戶的明細（Hank 2026-11-13「每個用戶的辨識的詳細數據…相簿照片影片總數量／上傳or下載使用了多少流量」「要用成智慧互動UX」）：
// 時光相簿 1.0.118 起同一把金鑰可讀 /api/internal/admin-stats。舊版伺服器回 401／404 時只少了明細，帳號總數照常匯入。
const TIMEHUT_ADMIN_URL = 'https://just-healing-production.up.railway.app/api/internal/admin-stats';
const TIMEHUT_DETAIL_BUDGET = 45 * 1024; // 整包信封上限 60 KB，明細最多用這麼多，超過就先略過最不活躍的人
const TIMEHUT_KEY_FILE = path.join(os.homedir(), '.config', 'aihankapps-hub', 'timehut-stats-key');
function readTimehutKey(file = TIMEHUT_KEY_FILE) {
  let stat;
  try { stat = fs.lstatSync(file); } catch (_error) { return { error: 'key file missing (' + file + ')' }; }
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) return { error: 'key file must be a regular file only its owner can read (chmod 600)' };
  const key = fs.readFileSync(file, 'utf8').trim();
  return /^[A-Za-z0-9_-]{32,256}$/.test(key) ? { key } : { error: 'key file content is not a key' };
}
async function collectTimehut({ fetchImpl = fetch, readKey = readTimehutKey } = {}) {
  const found = readKey();
  if (found.error) return { value: null, detail: found.error };
  let res;
  try {
    res = await fetchImpl(TIMEHUT_STATS_URL, { headers: { Authorization: 'Bearer ' + found.key, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20000) });
  } catch (error) {
    // the socket's code, when there is one, tells a cut connection (ECONNRESET) from a slow server (TimeoutError)
    const code = error && error.cause && error.cause.code;
    return { value: null, detail: 'request failed (' + ((error && error.name) || 'error') + (typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,40}$/.test(code) ? ', ' + code : '') + ')' };
  }
  if (res.status !== 200) return { value: null, detail: 'HTTP ' + res.status };
  let body;
  try { body = await res.json(); } catch (_error) { return { value: null, detail: 'answer is not JSON' }; }
  const n = v => (Number.isSafeInteger(v) && v >= 0 ? v : null);
  if (!body || n(body.total) === null) return { value: null, detail: 'unexpected answer' };
  const facts = [], A = 'timehut';
  const fact = (key, label, value, order) => { if (value !== null) facts.push({ app: A, key, value: { label, value, unit: '個', order } }); };
  fact('accountsTotal', '註冊帳號總數（不含已刪除）', n(body.total), 10);
  fact('accountsNew7d', '近 7 天新註冊的帳號', n(body.last7d), 11);
  fact('accountsNew30d', '近 30 天新註冊的帳號', n(body.last30d), 12);
  fact('accountsDeleted', '已刪除的帳號（不計入總數）', n(body.deleted), 13);
  const notes = n(body.last7d) === null || n(body.last30d) === null ? ['時光相簿沒有回近 7／30 天的數字（帳號缺建立時間）'] : [];
  const detail = await collectTimehutDetail({ fetchImpl, key: found.key });
  facts.push(...detail.facts);
  notes.push(...detail.notes);
  return { value: { series: [], facts, notes } };
}
// 一位用戶一個事實（每個事實上限 8 KB）：thUser＋伺服器給的 10 碼代號；另有一個 thUsersMeta 放共同的資訊。
// 這些事實沒有 label，所以不會出現在一般的數字格裡，只給拾光頁的用戶明細用。不帶帳號 ID、照片編號、LINE 帳號或檔名。
function timehutUserFact(u) {
  const n = v => (Number.isSafeInteger(v) && v >= 0 ? v : null), t = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  const at = v => (Number.isSafeInteger(v) && v > 0 ? v : null), obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  const counts = (o, keys, max) => Object.fromEntries(Object.entries(obj(o) || {}).filter(([k, v]) => /^[A-Za-z_]{2,40}$/.test(k) && n(v) && (!keys || keys.includes(k))).sort((a, b) => b[1] - a[1]).slice(0, max));
  const line = obj(u.line), media = obj(u.media) || {}, up = obj(u.uploads), ai = obj(u.ai), tr = obj(u.traffic), hist = obj(u.history) || {};
  // 上傳額度與被伺服器拒收（伺服器 1.0.126 起）：原因只收固定的大寫代碼，次數、位元組與時間；不帶任何檔案資訊
  const q = obj(u.uploadQuota), rf = obj(u.uploadRefusals), code = v => (typeof v === 'string' && /^[A-Z_]{3,40}$/.test(v) ? v : null);
  const bucket = b => (obj(b) ? { count: n(b.count), bytes: n(b.bytes) } : { count: null, bytes: null });
  return {
    v: 1, name: t(u.name, 40), login: t(u.login, 12), owner: u.owner === true, createdAt: at(u.createdAt), lastLoginAt: at(u.lastLoginAt),
    albums: (Array.isArray(u.albums) ? u.albums : []).slice(0, 30).map(a => [t(a && a.title, 24), a && a.kind === 'family' ? 'f' : 'a', n(a && a.photos), n(a && a.videos), a && a.archived ? 1 : 0]),
    media: { albums: n(media.albums), archived: n(media.archivedAlbums), photos: n(media.photos), videos: n(media.videos), familyPhotos: n(media.familyPhotos), familyVideos: n(media.familyVideos),
      accountPhotos: n(media.accountPhotos), accountVideos: n(media.accountVideos), storedBytes: n(media.storedBytes), deleted: n(media.deleted) },
    line: line ? { received: n(line.received), videos: n(line.videos), bytes: n(line.bytes), recognized: n(line.recognized), stages: counts(line.stages, null, 13), reasons: counts(line.reasons, null, 12),
      oldestWaitingAt: at(line.oldestWaitingAt), lastReceivedAt: at(line.lastReceivedAt),
      days: (Array.isArray(line.days) ? line.days : []).filter(d => d && /^\d{4}-\d{2}-\d{2}$/.test(d.day)).slice(-30).map(d => [d.day, n(d.received) || 0, n(d.uploaded) || 0, n(d.excluded) || 0, n(d.failed) || 0, n(d.waiting) || 0]) } : null,
    uploads: up ? { total: n(up.total), completed: n(up.completed), failed: n(up.failed), waiting: n(up.waiting), cancelled: n(up.cancelled), bytes: n(up.bytes) } : null,
    ai: ai ? { analyzed: n(ai.analyzed), pending: n(ai.pending), failed: n(ai.failed), unconfirmed: n(ai.unconfirmed), retrying: n(ai.retrying), enabled: ai.enabled === true } : null,
    history: { appUploadBytes: n(hist.appUploadBytes), lineReceivedBytes: n(hist.lineReceivedBytes) },
    traffic: tr ? { since: typeof tr.since === 'string' ? tr.since.slice(0, 30) : null, inBytes: n(tr.inBytes), outBytes: n(tr.outBytes), mediaOutBytes: n(tr.mediaOutBytes), uploadInBytes: n(tr.uploadInBytes), requests: n(tr.requests),
      days: (Array.isArray(tr.days) ? tr.days : []).filter(d => d && /^\d{4}-\d{2}-\d{2}$/.test(d.day)).slice(-30).map(d => [d.day, n(d.in) || 0, n(d.out) || 0, n(d.mediaOut) || 0]) } : null,
    quota: q ? { stored: n(q.storedBytes), items: n(q.items), pending: n(q.pendingItems), pendingBytes: n(q.pendingBytes), limit: n(q.limitBytes), limitItems: n(q.limitItems), limitPending: n(q.limitPendingItems) } : null,
    refusals: rf ? { since: typeof rf.since === 'string' ? rf.since.slice(0, 30) : null, today: bucket(rf.today), week: bucket(rf.last7d), month: bucket(rf.last30d), lastAt: at(rf.lastAt), lastCode: code(rf.lastCode),
      // 近 7 天每個原因一列：[代碼, 次數, 位元組, 最後時間]，最多 12 種
      codes: Object.entries(obj(rf.last7d && rf.last7d.byCode) || {}).filter(([k, v]) => code(k) && obj(v) && n(v.count)).sort((a, b) => b[1].count - a[1].count).slice(0, 12).map(([k, v]) => [k, v.count, n(v.bytes) || 0, at(v.lastAt)]),
      days: (Array.isArray(rf.days) ? rf.days : []).filter(d => d && /^\d{4}-\d{2}-\d{2}$/.test(d.day)).slice(-30).map(d => [d.day, n(d.count) || 0, n(d.bytes) || 0]) } : null
  };
}
async function collectTimehutDetail({ fetchImpl, key }) {
  let res;
  try { res = await fetchImpl(TIMEHUT_ADMIN_URL, { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(30000) }); } catch (error) { return { facts: [], notes: ['用戶明細讀取失敗（' + ((error && error.name) || 'error') + '）'] }; }
  if (res.status === 401 || res.status === 404) return { facts: [], notes: ['時光相簿伺服器還沒有用戶明細（後端 1.0.118 起才有）'] };
  if (res.status !== 200) return { facts: [], notes: ['用戶明細讀取失敗（HTTP ' + res.status + '）'] };
  let body;
  try { body = await res.json(); } catch (_error) { return { facts: [], notes: ['用戶明細不是 JSON'] }; }
  if (!body || body.schemaVersion !== 1 || !Array.isArray(body.users)) return { facts: [], notes: ['用戶明細格式不認得'] };
  const valid = body.users.filter(u => u && typeof u.ref === 'string' && /^[a-f0-9]{10}$/.test(u.ref));
  // 最活躍的人先放：最近收到 LINE、最近登入、最近上傳被拒、流量多的排前面；超過預算的人只少了明細，畫面會標出來
  const score = u => Math.max((u.line && u.line.lastReceivedAt) || 0, u.lastLoginAt || 0, (u.uploadRefusals && u.uploadRefusals.lastAt) || 0) + ((u.traffic && u.traffic.outBytes) || 0) / 1e3;
  const facts = [], notes = [];let used = 0, dropped = 0;
  for (const u of valid.slice().sort((a, b) => score(b) - score(a))) {
    // 每個事實的上限是用字元數算的（8 KB），整包信封是用 UTF-8 位元組算的：中文一個字三個位元組，預算要用位元組
    const value = timehutUserFact(u), text = JSON.stringify(value), size = Buffer.byteLength(text);
    if (text.length > 8000 || used + size > TIMEHUT_DETAIL_BUDGET) { dropped += 1; continue; }
    used += size;facts.push({ app: 'timehut', key: 'thUser' + u.ref, value });
  }
  if (dropped) notes.push(`用戶明細太多，這次略過 ${dropped} 位最不活躍的人`);
  const n = v => (Number.isSafeInteger(v) && v >= 0 ? v : null), un = body.unattributed && typeof body.unattributed === 'object' ? body.unattributed : null;
  facts.push({ app: 'timehut', key: 'thUsersMeta', value: { v: 1, asOf: typeof body.asOf === 'string' ? body.asOf.slice(0, 30) : null, version: typeof body.version === 'string' ? body.version.slice(0, 16) : null,
    trafficSince: typeof body.trafficSince === 'string' ? body.trafficSince.slice(0, 30) : null, users: valid.length, shown: facts.length, dropped,
    refusalsSince: typeof body.refusalsSince === 'string' ? body.refusalsSince.slice(0, 30) : null,
    uploadLimits: body.uploadLimits && typeof body.uploadLimits === 'object' ? { stored: n(body.uploadLimits.maxUserStoredBytes), items: n(body.uploadLimits.maxUserItems), pending: n(body.uploadLimits.maxPendingUserItems) } : null,
    unattributed: un ? { inBytes: n(un.inBytes), outBytes: n(un.outBytes), requests: n(un.requests) } : null,
    notes: (Array.isArray(body.notes) ? body.notes : []).filter(x => typeof x === 'string').slice(0, 6).map(x => x.slice(0, 120)) } });
  return { facts, notes };
}

// 上架警示板 (Hank 2026-11-12: "如果真的有任何上架需要我來介入處理 你可以直接打嚴重需要人為介入的警示"). The listing
// schedules on this Mac keep a board of what they cannot fix by themselves; their own tool writes a summary of it to
// ATTENTION_FILE. This source only carries that summary to the hub, where every entry that needs a person becomes a
// severe alert. Titles and details are written for Hank by the schedules (their tool refuses anything that looks
// like a key or a phone number); nothing else from the Mac is read.
const ATTENTION_FILE = process.env.AIHANKAPPS_HUB_ATTENTION_FILE || path.join(os.homedir(), '.local', 'share', 'aihankapps-hub', 'attention-summary.json');
const ATTENTION_MAX_ITEMS = 12;
function collectAttention({ file = ATTENTION_FILE, now = Date.now(), read = fs.readFileSync } = {}) {
  let body;
  try { body = JSON.parse(read(file, 'utf8')); } catch (_error) { return { value: null, detail: 'no readable summary (' + file + ')' }; }
  const at = body && Date.parse(body.observedAt);
  if (!body || body.schemaVersion !== 1 || !Array.isArray(body.items) || !Number.isFinite(at) || at > now + 5 * 60000) return { value: null, detail: 'unexpected summary' };
  const text = (v, max) => String(v === null || v === undefined ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  const valid = body.items.filter(x => x && typeof x.id === 'string' && /^[a-z0-9][a-z0-9-]{2,59}$/.test(x.id) && (x.kind === 'human' || x.kind === 'healing') && Number.isFinite(Date.parse(x.since)) && text(x.title, 80));
  // People first, oldest first: when the board is longer than the hub keeps, nothing that needs Hank is dropped for a healing entry.
  const items = valid.sort((a, b) => (a.kind === b.kind ? Date.parse(a.since) - Date.parse(b.since) : a.kind === 'human' ? -1 : 1)).slice(0, ATTENTION_MAX_ITEMS)
    .map(x => ({ id: x.id, kind: x.kind, platform: text(x.platform, 20), title: text(x.title, 80), detail: text(x.detail, 200), since: Date.parse(x.since), count: Number.isSafeInteger(x.count) && x.count > 0 ? x.count : 1 }));
  const human = valid.filter(x => x.kind === 'human').length;
  const notes = valid.length > items.length ? [`警示板有 ${valid.length} 項，只送前 ${items.length} 項`] : [];
  return { value: { series: [], facts: [{ app: 'weesh', key: 'attention', value: { label: '需要人為介入', value: human, unit: '件', order: 5, boardAt: at, healing: valid.length - human, items } }], notes } };
}

// 代問紀錄（wishlist-relay，Hank 2026-11-30）。伺服器知道買家問了什麼、賣家回了什麼、留言送出了沒有；誰核准的（Hank 或排程）、
// 為什麼略過、實際留言的文字，記在這台 Mac 上代問工具的佇列裡。代問工具每次寫佇列都另存一份給中樞的摘要（RELAY_DECISIONS_FILE：
// 房間編號 → 這幾項），這裡依房間代號併進每一筆事實的 d。讀不到摘要只少了這幾欄，伺服器那邊的紀錄照常匯入。
const RELAY_DECISIONS_FILE = process.env.AIHANKAPPS_HUB_RELAY_FILE || path.join(os.homedir(), '.local', 'share', 'aihankapps-hub', 'relay-decisions.json');
const RELAY_STATUS = ['PENDING_APPROVAL', 'APPROVED', 'RESERVED', 'DELIVERED', 'REPLIED', 'NEEDS_REVIEW', 'IGNORED'];
const RELAY_ENVELOPE_BUDGET = 56 * 1024;
const relayRef = roomId => crypto.createHash('md5').update('weesh-relay:' + roomId).digest('hex').slice(0, 10);
function readRelayDecisions({ file = RELAY_DECISIONS_FILE, read = fs.readFileSync, now = Date.now() } = {}) {
  let body;
  try { body = JSON.parse(read(file, 'utf8')); } catch (_error) { return null; }
  const observedAt = body && Date.parse(body.observedAt);
  if (!body || body.schemaVersion !== 1 || !body.rooms || typeof body.rooms !== 'object' || Array.isArray(body.rooms) || !Number.isFinite(observedAt) || observedAt > now + 5 * 60000) return null;
  const text = (v, max) => String(v === null || v === undefined ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const time = v => { const t = Date.parse(v); return Number.isFinite(t) && t > 0 && t <= now + 5 * 60000 ? t : null; };
  const page = v => (['wishlist', 'twopigs', 'ruten', 'dcard', 'carousell', 'shopee'].includes(v) ? v : null);
  const rooms = new Map();
  for (const [id, x] of Object.entries(body.rooms)) {
    if (!/^[0-9a-f-]{36}$/.test(id) || !x || typeof x !== 'object' || !RELAY_STATUS.includes(x.status)) continue;
    const d = { status: x.status, by: x.approvedBy === 'SCHEDULE_AUTO' ? 'auto' : x.approvedAt ? 'hank' : null, approvedAt: time(x.approvedAt), note: text(x.note, 160) || null,
      ignoredAt: time(x.ignoredAt), why: text(x.ignoredWhy, 160) || null, test: x.testBuyer === true || null,
      sends: (Array.isArray(x.sends) ? x.sends : []).slice(-20).map(s => ({ at: time(s && s.at), page: page(s && s.page), comment: text(s && s.comment, 400) || null })).filter(s => s.at),
      fallbacks: Number.isSafeInteger(x.fallbacks) && x.fallbacks > 0 ? x.fallbacks : null, issue: x.issue === 'rejected' || x.issue === 'held' ? x.issue : null };
    for (const k of Object.keys(d)) if (d[k] === null || (Array.isArray(d[k]) && !d[k].length)) delete d[k];
    rooms.set(relayRef(id), d);
  }
  return { at: observedAt, rooms };
}
// The decisions go into the server's facts by room code; a fact that would outgrow the hub's limit keeps the server part only.
function withRelayDecisions(result, decisions = readRelayDecisions()) {
  const value = result && result.value;
  if (!value || value.error || !Array.isArray(value.facts)) return result;
  const facts = value.facts.map(f => {
    const d = decisions && /^wlRelay[a-f0-9]{10}$/.test(f.key) ? decisions.rooms.get(f.key.slice(7)) : null;
    if (!d) return f;
    const merged = { ...f, value: { ...f.value, d } };
    if (JSON.stringify(merged.value).length <= 8000) return merged;
    const lean = { ...d, sends: (d.sends || []).map(s => ({ at: s.at, page: s.page })) };
    const leaner = { ...f, value: { ...f.value, d: lean } };
    return JSON.stringify(leaner.value).length <= 8000 ? leaner : f;
  });
  // the comment texts are the first thing to go if the envelope would be too large to hand over
  const size = list => Buffer.byteLength(JSON.stringify(list));
  const fitted = size(facts) <= RELAY_ENVELOPE_BUDGET ? facts : facts.map(f => (f.value.d && f.value.d.sends ? { ...f, value: { ...f.value, d: { ...f.value.d, sends: f.value.d.sends.map(s => ({ at: s.at, page: s.page })) } } } : f));
  const metaAt = fitted.findIndex(f => f.key === 'wlRelayMeta');
  if (metaAt >= 0) fitted[metaAt] = { ...fitted[metaAt], value: { ...fitted[metaAt].value, decisionsAt: decisions ? decisions.at : null } };
  return { ...result, value: { ...value, facts: fitted, notes: (value.notes || []).concat(decisions ? [] : ['讀不到代問工具的核准紀錄，這次只有伺服器上的對話']) } };
}
const AFTER_READ = { 'wishlist-relay': result => withRelayDecisions(result) };

// Claude 訂閱方案的用量（Hank 2026-11-13「右上角用類似電池量來顯示claude剩餘周用量 用不消耗token的更新方式」）。
// `claude -p "/usage"` is one of the CLI's local commands: it prints the plan's limits without calling the model
// (the answer says num_turns 0 and no tokens). Should a CLI version ever send it to the model instead, the answer is
// refused, not parsed: this source must stay free.
const CLAUDE_BINS = [process.env.CLAUDE_BIN, path.join(os.homedir(), '.local', 'bin', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'].filter(Boolean);
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// How far a time zone is from UTC at one moment, in milliseconds (Asia/Taipei → +8 h); null for a zone Node does not know.
function zoneOffsetMs(zone, at) {
  try {
    const name = (new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(new Date(at)).find(p => p.type === 'timeZoneName') || {}).value || '';
    const m = /GMT(?:([+-])(\d{1,2})(?::?(\d{2}))?)?/.exec(name);
    return m ? (m[1] === '-' ? -1 : 1) * ((Number(m[2]) || 0) * 60 + (Number(m[3]) || 0)) * 60000 : null;
  } catch (_error) { return null; }
}
// "Nov 18 at 10pm (Asia/Taipei)", "10:30pm (Asia/Taipei)" → epoch ms of the next such moment; null when not understood.
function parseReset(text, now, zone = 'Asia/Taipei') {
  const m = /^(?:([A-Za-z]{3})[a-z]*\.? (\d{1,2})(?:,| at)? )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*\(([^)]+)\))?$/i.exec(String(text || '').trim());
  if (!m) return null;
  const tz = m[6] || zone, off0 = zoneOffsetMs(tz, now);
  if (off0 === null) return null;
  const hour = Number(m[3]) % 12 + (/pm/i.test(m[5]) ? 12 : 0), minute = Number(m[4] || 0);
  if (Number(m[3]) < 1 || Number(m[3]) > 12 || minute > 59) return null;
  const local = new Date(now + off0);
  const at = (y, mo, d) => { const guess = Date.UTC(y, mo, d, hour, minute); const off = zoneOffsetMs(tz, guess - off0); return guess - (off === null ? off0 : off); };
  if (m[1]) {
    const mo = MONTHS.indexOf(m[1].toLowerCase()), d = Number(m[2]);
    if (mo < 0 || d < 1 || d > 31) return null;
    const t = at(local.getUTCFullYear(), mo, d);
    return t < now - 86400000 ? at(local.getUTCFullYear() + 1, mo, d) : t;   // "Jan 2" read on Dec 30 is next year
  }
  const t = at(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return t < now ? t + 86400000 : t;
}
// The words of `/usage` → { windows: [{ id, label, usedPct, resetsAt, resetsText }] }, or null when no limit line is there.
function parseClaudeUsage(text, now = Date.now()) {
  const windows = [], seen = new Set();
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*Current (week|session)(?: \(([^)]{1,40})\))?: (\d{1,3}(?:\.\d+)?)% used(?: · resets (.{1,70}))?\s*$/.exec(line);
    if (!m) continue;
    const scope = (m[2] || '').trim(), all = !scope || /^all models$/i.test(scope);
    const id = m[1] === 'session' ? 'session' : all ? 'week' : 'week-' + scope.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
    const usedPct = Number(m[3]);
    if (seen.has(id) || !/^[a-z0-9][a-z0-9-]*$/.test(id) || !(usedPct >= 0 && usedPct <= 100)) continue;
    seen.add(id);
    const resetsText = (m[4] || '').trim();
    windows.push({ id, label: m[1] === 'session' ? '目前 5 小時' : all ? '本週・所有模型' : '本週・' + scope, usedPct, resetsAt: resetsText ? parseReset(resetsText, now) : null,
      ...(resetsText ? { resetsText: resetsText.slice(0, 80) } : {}) });
  }
  return windows.length ? { windows } : null;
}
// The CLI's sign-in can expire ("OAuth session expired and could not be refreshed"); `/usage` then answers without a
// plan line, and only the owner can sign in again. A session that runs inside the desktop app still sees the plan
// (its own usage tool) and leaves what it read in a small file on this machine; when the CLI has nothing, a reading
// no older than three hours is imported instead. The file holds percentages and reset times only. The state file
// next to it tells that session whether a reading is wanted.
const USAGE_READING_MAX_AGE_MS = 3 * 3600000;
const usageDir = () => process.env.AIHANKAPPS_HUB_USAGE_DIR || path.join(os.homedir(), '.local', 'share', 'aihankapps-hub');
function readUsageReading({ dir = usageDir(), now = Date.now(), read = fs.readFileSync } = {}) {
  let r;
  try { r = JSON.parse(read(path.join(dir, 'claude-usage-reading.json'), 'utf8')); } catch (_error) { return null; }
  if (!r || r.v !== 1 || !Number.isFinite(r.at) || r.at > now + 300000 || now - r.at > USAGE_READING_MAX_AGE_MS || !Array.isArray(r.windows) || r.windows.length < 1 || r.windows.length > 8) return null;
  const windows = [];
  for (const w of r.windows) {
    if (!w || typeof w !== 'object' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(String(w.id)) || typeof w.label !== 'string' || !w.label || w.label.length > 40) return null;
    if (typeof w.usedPct !== 'number' || !(w.usedPct >= 0 && w.usedPct <= 100) || (w.resetsAt !== null && !Number.isSafeInteger(w.resetsAt))) return null;
    windows.push({ id: w.id, label: w.label, usedPct: w.usedPct, resetsAt: w.resetsAt });
  }
  return { windows };
}
// { at, cli: 'ok' | 'no_plan' | 'not_found' | 'failed', since }. `since` is when the CLI last stopped answering. Never throws.
function noteUsageState(cli, { dir = usageDir(), now = Date.now() } = {}) {
  try {
    const file = path.join(dir, 'claude-usage-state.json');
    let before = null; try { before = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_error) { before = null; }
    const at = new Date(now).toISOString();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ at, cli, ...(cli === 'ok' ? {} : { since: before && before.cli && before.cli !== 'ok' && before.since ? before.since : at }) }));
  } catch (_error) { /* a note for another tool, not a condition */ }
}
function collectClaudeUsage(options = {}) {
  const { now = Date.now(), reading = readUsageReading, note = noteUsageState } = options;
  const cli = readClaudeCli(options);
  if (cli.value) { note('ok', { now }); return cli; }
  note(/no plan limit/.test(cli.detail) ? 'no_plan' : /not found/.test(cli.detail) ? 'not_found' : 'failed', { now });
  // A reading that reached the model is refused, not replaced: that one is a fault in this tool, not a signed-out CLI.
  if (/reached the model/.test(cli.detail)) return cli;
  const quota = reading({ now });
  if (quota) return { value: { series: [], facts: [], notes: ['Claude CLI 讀不到方案用量（' + String(cli.detail).slice(0, 60) + '）：這次用 App 工作階段留下的讀數'], quota }, via: 'app-session' };
  return { value: null, detail: cli.detail + '; no fresh reading from an app session either' };
}
function readClaudeCli({ spawn = spawnSync, now = Date.now(), bins = CLAUDE_BINS, exists = fs.existsSync, cwd = os.homedir() } = {}) {
  const bin = bins.find(b => exists(b));
  if (!bin) return { value: null, detail: 'Claude CLI not found (looked in ' + bins.join(', ') + ')' };
  // Not inside another Claude session's environment, and nothing saved: this is a reading, not a conversation.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE_?CODE/.test(k)));
  const run = spawn(bin, ['-p', '/usage', '--output-format', 'json', '--max-turns', '1', '--no-session-persistence'], { encoding: 'utf8', timeout: 120000, cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  if (run.error || run.status !== 0) return { value: null, detail: 'claude -p /usage failed (' + ((run.error && run.error.code) || 'exit ' + run.status) + ')' };
  let answer;
  try { answer = JSON.parse(String(run.stdout || '').trim().split('\n').pop()); } catch (_error) { return { value: null, detail: 'claude -p /usage did not answer in JSON' }; }
  const u = (answer && answer.usage) || {}, tokens = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'].reduce((n, k) => n + (Number(u[k]) || 0), 0);
  if (!answer || answer.is_error || answer.num_turns !== 0 || tokens !== 0) return { value: null, detail: '/usage was not answered locally (it reached the model); reading refused' };
  const quota = parseClaudeUsage(answer.result, now);
  if (!quota) return { value: null, detail: 'no plan limit in the answer (an API key or gateway has none)' };
  return { value: { series: [], facts: [], notes: [], quota } };
}

// Sources read on this Mac rather than inside a back-end's container.
const LOCAL = [{ id: 'railway', name: 'Railway 後台資源', apps: railway.RAILWAY_APPS,
  async collect(now) {
    const token = railway.readToken();
    if (!token) return { value: null, detail: 'Railway CLI login missing (run railway login)' };
    try { return { value: await railway.collectAll({ now, gql: railway.client(token) }) }; } catch (error) { return { value: null, detail: String(error.message || error) }; }
  } },
  { id: 'timehut', name: '時光相簿伺服器', apps: ['timehut'], collect: () => collectTimehut() },
  { id: 'attention', name: '上架警示板', apps: ['weesh'], collect: now => collectAttention({ now }) },
  { id: 'claude-usage', name: 'Claude 用量', apps: [], collect: now => collectClaudeUsage({ now }) },
  // Agent 動態 (agents.js): local status files and git only; skipped when nothing changed since the last import.
  { id: 'agents', name: 'Agent 動態', apps: [], collect: now => collectAgents({ now, claude: readUsageReading({ now }) }) }];
// 中樞管理回報總整理 (Hank 2026-12-14「把這個每日回報變成中樞管理回報總整理」; it began on 2026-12-11 as 浪浪地圖每日回報).
// After the daily full run, one short plain-text mail goes to the operator through this Mac's Mail.app (an account
// already set up there; no password or token here): what needs Hank, every active hub alert as the hub computes it
// (backend/scripts/aihankapps-hub-alerts.js, read-only, inside the EClaw container like triage.js), how this run's
// sources went, and the 浪浪地圖每日違規與通報 numbers. The recipient lives only on this Mac (HUB_REPORT_TO_FILE, or the
// older STRAY_MAIL_TO_FILE when that is missing; this repository is public). Once per Taipei day: a mail that could not
// read the alerts or the Stray Map numbers is followed by a complete one when a later run that day reads them.
// Runs with --commit and without --only (the daily LaunchAgent), or with --mail; --no-mail never sends.
const HUB_REPORT_SUBJECT = '中樞管理回報總整理';
const HUB_REPORT_TO_FILE = path.join(os.homedir(), '.config', 'aihankapps-hub', 'hub-report-mail-to');
const HUB_REPORT_STATE_FILE = path.join(os.homedir(), '.local', 'share', 'aihankapps-hub-collector', 'hub-report-mail-state.json');
const HUB_ALERTS_URL = 'https://eclawbot.com/AiHankApps/hub/#alerts';
const STRAY_MAIL_SUBJECT = '浪浪地圖每日回報';
const STRAY_MAIL_TO_FILE = path.join(os.homedir(), '.config', 'aihankapps-hub', 'stray-map-mail-to');
const STRAY_HUB_URL = 'https://eclawbot.com/AiHankApps/hub/#app-stray-map';
const STRAY_REASON_TEXT = { spam: '垃圾內容', obscene: '不雅內容', abuse: '騷擾／虐待', threat: '威脅', hate: '仇恨內容', unsafe_location: '危險位置', incorrect: '資訊不正確', privacy: '隱私問題', other: '其他' };
const STRAY_SEVERE = ['obscene', 'abuse', 'threat', 'hate', 'unsafe_location', 'privacy'];
const taipeiTime = ms => new Date(ms + 8 * 3600000).toISOString().slice(5, 16).replace('-', '/').replace('T', ' ');

// The same thresholds as the hub's alerts (hub-data.js strayDailyAlerts). Photos the Mac worker judged sexual need no
// second look (2026-12-14): they are listed only past STRAY_MAC_REJECTED_MAX a day, when the Mac may be misjudging.
const STRAY_MAC_REJECTED_MAX = 3;
function strayViolations(d) {
  const sum = keys => keys.reduce((n, k) => n + (d.reports[k] || 0), 0), out = [];
  const severe = sum(STRAY_SEVERE), general = sum(['spam', 'incorrect', 'other']);
  const macRejected = d.photos.macRejected24h || 0, otherRejected = d.photos.rejected24h - macRejected;
  if (severe) out.push(`嚴重檢舉 ${severe} 件`);
  if (general) out.push(`檢舉 ${general} 件`);
  if (otherRejected) out.push(`照片沒通過審核 ${otherRejected} 張`);
  if (macRejected > STRAY_MAC_REJECTED_MAX) out.push(`Mac 判斷是色情的照片 ${macRejected} 張（超過 ${STRAY_MAC_REJECTED_MAX} 張，Mac 可能判錯）`);
  if (d.photos.heldOver24h) out.push(`照片等 Mac 判斷超過一天 ${d.photos.heldOver24h} 張`);
  if (d.photos.pendingOver24h) out.push(`照片超過一天沒有自動審核結果 ${d.photos.pendingOver24h} 張`);
  if (d.heavy.devices) out.push(`大量張貼的裝置 ${d.heavy.devices} 個`);
  if (d.duplicates.groups) out.push(`疑似重複標記 ${d.duplicates.groups} 組（提醒）`);
  return out;
}

// The 浪浪地圖每日違規與通報 lines of the mail, without title or link.
function strayDailyLines(daily, error) {
  if (!daily) return [`今天沒有讀到浪浪地圖的數字（${error || '原因不明'}）。`, '收集工具在這台 Mac 上執行；同一天之後的收集讀到數字會再寄一封。'];
  const d = daily, total = Object.values(d.reports).reduce((a, b) => a + b, 0), found = strayViolations(d);
  return [
    `統計區間：${taipeiTime(d.since)} – ${taipeiTime(d.asOf)}（台北時間，前 24 小時）`,
    '',
    `新通報：${d.posts.animals}（其中已刪除 ${d.posts.animalsDeleted}）`,
    `新目擊：${d.posts.sightings}`,
    `檢舉：${total}` + (total ? '（' + Object.keys(STRAY_REASON_TEXT).filter(k => d.reports[k]).map(k => `${STRAY_REASON_TEXT[k]} ${d.reports[k]}`).join('、') + '）' : ''),
    `待審照片：${d.photos.pending}（超過一天沒有自動審核結果 ${d.photos.pendingOver24h}）`,
    ...(typeof d.photos.held === 'number' ? [`其中疑似色情、等 Mac 判斷：${d.photos.held}（超過一天 ${d.photos.heldOver24h}）`] : []),
    `審核沒通過的照片：${d.photos.rejected24h}` + (typeof d.photos.macRejected24h === 'number' ? `（其中 Mac 判斷是色情 ${d.photos.macRejected24h}）` : ''),
    `張貼超過 ${d.heavy.threshold} 筆的裝置：${d.heavy.devices}` + (d.heavy.agentDevices ? `（agent 通報工具的 ${d.heavy.agentDevices} 個裝置不算）` : ''),
    `${d.duplicates.radiusM} 公尺內同類型重複標記：${d.duplicates.groups} 組`,
    '',
    found.length ? '需要注意：' + found.join('、') : '沒有達到違規門檻的項目。',
  ];
}
function strayMailText(daily, error) {
  return [STRAY_MAIL_SUBJECT, ...(daily ? [] : ['']), ...strayDailyLines(daily, error), '', daily ? `管理中樞：${STRAY_HUB_URL}` : STRAY_HUB_URL].join('\n');
}

// Every active hub alert, as the hub page computes it, from inside the EClaw container (read-only; see triage.js).
function hubAlertsShell() {
  return shellFor(`
const { spawnSync } = require('child_process');
const done = spawnSync(process.execPath, ['scripts/aihankapps-hub-alerts.js'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const line = (done.stdout || '').trim().split('\\n').pop() || (done.stderr || '').trim().split('\\n').pop() || '{}';
let value; try { value = JSON.parse(line); } catch (_error) { value = { success: false, error: 'SCRIPT_OUTPUT' }; }
console.log('GIFT_RESULT ' + JSON.stringify(value));
process.exitCode = value.success ? 0 : 1;
`.trim(), HUB_APP_DIRS);
}
function readHubAlerts({ run = runRailway } = {}) {
  const result = run(HUB, hubAlertsShell(), { timeoutMs: 240000 });
  const v = result && result.value;
  if (!v) return { error: 'no_result' };
  if (!v.success || !Array.isArray(v.alerts)) return { error: /^[A-Za-z0-9_]{1,64}$/.test(v.error || '') ? v.error : 'alerts_failed' };
  return { value: v.alerts };
}

function catalogAppNames() {
  try {
    const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '../../backend/public/AiHankApps/app-catalog.json'), 'utf8'));
    return Object.fromEntries(catalog.apps.filter(app => app.communityId && typeof app.name === 'string').map(app => [app.communityId, app.name]));
  } catch (_error) { return {}; }
}

const SEV_TEXT = { crit: '嚴重', warn: '注意', info: '提醒' }, SEV_ORDER = { crit: 0, warn: 1, info: 2 };
const HUB_REPORT_LIST_MAX = 12, HUB_REPORT_TEXT_MAX = 160;
const oneLine = (value, max = HUB_REPORT_TEXT_MAX) => {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
};

// alerts: the alerts script's list, or null with alertsError. run: { ok: [name], failed: [{ name, error }], skipped: [name] }.
// strayDaily: { value, error } from this run, or undefined when this run did not read it.
function hubReportText({ now = Date.now(), alerts, alertsError, run = { ok: [], failed: [], skipped: [] }, strayDaily, appNames = catalogAppNames() } = {}) {
  const lines = [HUB_REPORT_SUBJECT, `台北時間 ${taipeiTime(now)}`, ''];
  if (!Array.isArray(alerts)) {
    lines.push('【需要你處理】', `今天沒有讀到中樞的警示（${alertsError || '原因不明'}）；同一天之後的收集讀到會再寄一封。`, '');
  } else {
    const sorted = alerts.slice().sort((a, b) => (SEV_ORDER[a.severity] ?? 3) - (SEV_ORDER[b.severity] ?? 3) || (a.since || 0) - (b.since || 0));
    const state = a => (a.triage && a.triage.state) || null;
    const human = sorted.filter(a => state(a) === 'human' && !a.triage.working);   // 值班或 Mac 在處理的不算要他處理
    const sev = a => SEV_TEXT[a.severity] || '提醒';
    lines.push(`【需要你處理】${human.length} 則`);
    if (!human.length) lines.push('目前沒有需要你處理的警示。');
    human.slice(0, HUB_REPORT_LIST_MAX).forEach((a, i) => {
      const ask = a.ask || (a.triage && a.triage.ask);
      lines.push(`${i + 1}. [${sev(a)}] ${oneLine(a.title, 80)}` + (ask ? `：${oneLine(ask)}` : ''));
    });
    if (human.length > HUB_REPORT_LIST_MAX) lines.push(`（另外 ${human.length - HUB_REPORT_LIST_MAX} 則在中樞）`);
    lines.push('');
    const count = pred => sorted.filter(pred).length;
    lines.push(`【警示總覽】共 ${sorted.length} 則` + (sorted.length ? `：嚴重 ${count(a => a.severity === 'crit')}、注意 ${count(a => a.severity === 'warn')}、提醒 ${count(a => !SEV_ORDER.hasOwnProperty(a.severity) || a.severity === 'info')}` : ''));
    if (sorted.length) {
      lines.push(`排程判斷：需要你 ${human.length}、自動處理中 ${count(a => state(a) === 'auto')}、已處理 ${count(a => state(a) === 'done')}、還沒判斷 ${count(a => !state(a))}`);
      const byApp = {};
      sorted.forEach(a => { const name = (a.app && appNames[a.app]) || oneLine(a.scope, 24) || '其他'; byApp[name] = (byApp[name] || 0) + 1; });
      lines.push('依 APP：' + Object.entries(byApp).sort((x, y) => y[1] - x[1]).map(([name, n]) => `${name} ${n}`).join('、'));
      const rest = sorted.filter(a => !human.includes(a) && a.severity !== 'info');
      if (rest.length) {
        lines.push('其他嚴重與注意：');
        rest.slice(0, HUB_REPORT_LIST_MAX).forEach(a => lines.push(`- [${sev(a)}] ${oneLine(a.title, 80)}` + (a.since ? `（自 ${taipeiTime(a.since)}）` : '') + (state(a) === 'human' ? '・Mac 或值班在處理' : state(a) === 'auto' ? '・排程自動處理中' : state(a) === 'done' ? '・排程已處理' : '')));
        if (rest.length > HUB_REPORT_LIST_MAX) lines.push(`（另外 ${rest.length - HUB_REPORT_LIST_MAX} 則在中樞）`);
      }
    }
    lines.push('');
  }
  lines.push('【今天的收集】' + `讀到 ${run.ok.length} 個來源` + (run.failed.length ? `；失敗 ${run.failed.length} 個：` + run.failed.map(f => `${f.name}（${oneLine(f.error, 60)}）`).join('、') : '；沒有失敗') +
    (run.skipped.length ? `；略過 ${run.skipped.length} 個` : ''), '');
  lines.push('【浪浪地圖每日違規與通報】');
  lines.push(...(strayDaily ? strayDailyLines(strayDaily.value, strayDaily.error) : ['這次收集沒有讀浪浪地圖的每日數字。']));
  lines.push('', `管理中樞：${HUB_ALERTS_URL}`);
  return lines.join('\n');
}

// Mail.app through AppleScript; the address, subject and text travel as arguments, never inside the script.
const MAIL_SCRIPT = [
  'on run argv',
  'set toAddr to item 1 of argv',
  'set subj to item 2 of argv',
  'set bodyText to item 3 of argv',
  'with timeout of 90 seconds',
  'tell application "Mail"',
  'set m to make new outgoing message with properties {subject:subj, content:bodyText, visible:false}',
  'tell m to make new to recipient at end of to recipients with properties {address:toAddr}',
  'send m',
  'end tell',
  'end timeout',
  'end run'];
function sendMail({ to, subject, body }, { spawn = spawnSync } = {}) {
  const args = MAIL_SCRIPT.flatMap(line => ['-e', line]).concat([to, subject, body]);
  const done = spawn('/usr/bin/osascript', args, { encoding: 'utf8', timeout: 120000 });
  return done.status === 0 ? { ok: true } : { ok: false, detail: String((done.error && done.error.message) || done.stderr || 'osascript failed').trim().slice(-200) };
}

function readMailState(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_error) { return {}; } }

function readRecipient(files) {
  for (const file of files) {
    let to = '';
    try { to = fs.readFileSync(file, 'utf8').trim(); } catch (_error) { to = ''; }
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return to;
  }
  return '';
}

// ok: the mail carries everything it should (alerts and Stray Map numbers read). Returns what happened, for the log.
function maybeSendHubReport({ body, ok }, { now = Date.now(), toFiles = [HUB_REPORT_TO_FILE, STRAY_MAIL_TO_FILE], stateFile = HUB_REPORT_STATE_FILE, send = sendMail } = {}) {
  const today = taipeiToday(now), state = readMailState(stateFile);
  if (state.day === today && (state.ok || !ok)) return { skipped: 'already_sent_today' };
  const to = readRecipient(toFiles);
  if (!to) return { skipped: 'no_recipient' };
  const sent = send({ to, subject: HUB_REPORT_SUBJECT, body });
  if (!sent.ok) return { failed: sent.detail };
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ day: today, ok: !!ok, sentAt: now }) + '\n', { mode: 0o600 });
  return { sent: true, ok: !!ok };
}

const SOURCES = BACKENDS.concat(AGGREGATES, DETAIL, LOCAL);

function catalogAppIds() {
  const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '../../backend/public/AiHankApps/app-catalog.json'), 'utf8'));
  return new Set(catalog.apps.map(app => app.communityId).filter(Boolean));
}

// What a back-end's script printed → the envelope the hub accepts, or the reason it cannot be one.
function toEnvelope(backend, result, { now = Date.now(), appIds = catalogAppIds() } = {}) {
  const value = result && result.value;
  if (!value) return { error: 'no_result', detail: result && result.detail };
  if (value.error) return { error: 'script_failed', detail: value.error };
  const envelope = { schemaVersion: 1, source: backend.id, collectedAt: now, series: value.series || [], facts: value.facts || [], notes: value.notes || [] };
  if (Array.isArray(value.infra)) envelope.infra = value.infra;
  if (value.quota) envelope.quota = value.quota;
  if (value.agents) envelope.agents = value.agents;
  const stray = envelope.series.map(s => s.app).concat(envelope.facts.map(f => f.app)).filter(app => !backend.apps.includes(app));
  if (stray.length) return { error: 'unexpected_app', detail: [...new Set(stray)].join(',') };
  try { validateEnvelope(envelope, appIds); } catch (error) { return { error: error.code || 'invalid_envelope', detail: error.message }; }
  if (Buffer.byteLength(JSON.stringify(envelope)) > Math.min(MAX_IMPORT_BYTES, MAX_SHELL_ENVELOPE_BYTES)) return { error: 'too_large' };
  return { envelope };
}

// Runs the deployed import script inside the EClaw container with the envelope as one base64 argument.
function importShell(envelope) {
  const encoded = Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64');
  return shellFor(`
const { spawnSync } = require('child_process');
const done = spawnSync(process.execPath, ['scripts/aihankapps-hub-import.js', '${encoded}'], { encoding: 'utf8' });
const line = (done.stdout || '').trim().split('\\n').pop() || (done.stderr || '').trim().split('\\n').pop() || '{}';
let value; try { value = JSON.parse(line); } catch (_error) { value = { success: false, error: 'IMPORT_OUTPUT' }; }
console.log('GIFT_RESULT ' + JSON.stringify(value));
process.exitCode = value.success ? 0 : 1;
`.trim(), HUB_APP_DIRS);
}

// Counts only: what is about to be sent, without the numbers themselves.
function describe(envelope) {
  const byApp = {};
  for (const s of envelope.series) (byApp[s.app] = byApp[s.app] || { series: [], facts: 0 }).series.push(`${s.metric}(${s.start}…${s.values.length} 天)`);
  for (const f of envelope.facts) (byApp[f.app] = byApp[f.app] || { series: [], facts: 0 }).facts += 1;
  return Object.entries(byApp).map(([app, v]) => `  ${app}: ${v.series.join(' ') || '沒有每日數列'}；${v.facts} 個目前數字`).join('\n');
}

async function main(argv, { run = runRailway, log = console.log, now = Date.now, sources = SOURCES, mail = maybeSendHubReport, readAlerts = readHubAlerts } = {}) {
  const only = argv.includes('--only') ? String(argv[argv.indexOf('--only') + 1] || '').split(',').filter(Boolean) : null;
  const commit = argv.includes('--commit');
  const unknown = (only || []).filter(id => !sources.some(b => b.id === id));
  if (unknown.length) { log(`不認得的後台：${unknown.join(', ')}（可用：${sources.map(b => b.id).join(', ')}）`); return 2; }
  const today = taipeiToday(now()), appIds = catalogAppIds();
  let failures = 0, strayDaily;
  const report = { ok: [], failed: [], skipped: [] };
  for (const backend of sources.filter(b => !only || only.includes(b.id))) {
    let result = backend.collect ? await backend.collect(now()) : run(backend.railway, remoteScript(backend, today), { timeoutMs: 240000 });
    if (result && result.skip) { report.skipped.push(backend.name); log(`- ${backend.name}：${result.skip}`); continue; }
    if (AFTER_READ[backend.id]) result = AFTER_READ[backend.id](result);
    const built = toEnvelope(backend, result, { now: now(), appIds });
    if (backend.id === 'stray-map-daily') strayDaily = built.error ? { value: null, error: built.error } : { value: built.envelope.facts[0].value };
    if (built.error) { failures += 1; report.failed.push({ name: backend.name, error: built.error }); log(`✗ ${backend.name}：讀取失敗（${built.error}${built.detail ? '：' + String(built.detail).slice(-300) : ''}）`); continue; }
    log(`✓ ${backend.name}：讀到 ${built.envelope.series.length} 條每日數列、${built.envelope.facts.length} 個目前數字` + (built.envelope.infra ? `、${built.envelope.infra.length} 個服務的資源數字` : ''));
    log(describe(built.envelope));
    if (built.envelope.quota) log('  用量讀數：' + built.envelope.quota.windows.map(w => `${w.label} 已用 ${w.usedPct}%`).join('、'));
    for (const note of built.envelope.notes) log(`  註：${note}`);
    if (!commit) { report.ok.push(backend.name); continue; }
    const sent = run(HUB, importShell(built.envelope), { timeoutMs: 120000 });
    if (sent.value && sent.value.success) {
      report.ok.push(backend.name);
      log(`  已匯入管理中樞：${sent.value.values} 個每日數值、${sent.value.facts} 個目前數字`);
      const after = result && typeof result.afterImport === 'function' ? result.afterImport() : null;
      if (after) log(`  ${after}`);
    }
    else { failures += 1; report.failed.push({ name: backend.name, error: '匯入失敗：' + ((sent.value && sent.value.error) || 'no_result') }); log(`  ✗ 匯入失敗（${(sent.value && sent.value.error) || 'no_result'}${sent.detail ? '：' + String(sent.detail).slice(-300) : ''}）`); }
  }
  if (!argv.includes('--no-mail') && ((commit && !only) || argv.includes('--mail'))) {
    const read = readAlerts({ run });
    const body = hubReportText({ now: now(), alerts: read.value || null, alertsError: read.error, run: report, strayDaily });
    const mailed = mail({ body, ok: !!read.value && !!(strayDaily && strayDaily.value) }, { now: now() });
    log(mailed.sent ? `✓ 已寄出「${HUB_REPORT_SUBJECT}」` + (mailed.ok ? '' : '（有部分沒讀到，之後讀到會再寄）') : mailed.skipped === 'already_sent_today' ? `  「${HUB_REPORT_SUBJECT}」今天已寄過`
      : mailed.skipped === 'no_recipient' ? `  ✗ 沒寄「${HUB_REPORT_SUBJECT}」：這台 Mac 沒有收件地址（${HUB_REPORT_TO_FILE}）` : `  ✗ 「${HUB_REPORT_SUBJECT}」寄送失敗（${mailed.failed}）`);
    if (!mailed.sent && !mailed.skipped) failures += 1;
  }
  if (!commit) log('\n這次只讀取、沒有匯入。加上 --commit 才會寫進管理中樞。');
  return failures ? 1 : 0;
}

if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; });

module.exports = { HUB_REPORT_SUBJECT, HUB_REPORT_TO_FILE, STRAY_MAIL_SUBJECT, STRAY_MAIL_TO_FILE, strayMailText, strayDailyLines, strayViolations, hubReportText, readHubAlerts, hubAlertsShell, sendMail, maybeSendHubReport, HUB, MAX_SHELL_ENVELOPE_BYTES, LOCAL, SOURCES, TIMEHUT_STATS_URL, TIMEHUT_ADMIN_URL, TIMEHUT_KEY_FILE, readTimehutKey, collectClaudeUsage, readClaudeCli, readUsageReading, noteUsageState, USAGE_READING_MAX_AGE_MS, parseClaudeUsage, parseReset, collectTimehut, collectTimehutDetail, timehutUserFact, toEnvelope, importShell, describe, main, taipeiToday, collectAttention, ATTENTION_FILE, RELAY_DECISIONS_FILE, readRelayDecisions, withRelayDecisions, relayRef };
