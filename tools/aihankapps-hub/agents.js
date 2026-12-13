'use strict';

// Agent 動態 (Hank 2026-12-13): builds the hub's agent snapshot (see backend/aihankapps-hub-agents.js for its shape)
// from status that the operator's own tools already keep on this Mac. Nothing here asks a model, a Muse, Dot or a
// production server anything:
//   - the Agent 工作總站 (muse console) state and log files: each Muse's tab state, weekly usage reading, approval clicks
//   - the listing verifier's result files
//   - the Muse flywheel roster and each platform's `*-muse-state` branch (one `git fetch` of a private repo)
//   - Dot's pull requests into its QA base (one `gh pr list`)
//   - the Claude usage reading the `claude-usage` source already keeps (passed in by collect.js)
// Only labels, states and numbers leave: no message text, no account names, no listing titles, no keys. Event lines
// are written here from fixed templates; nothing read from a file is copied into them.
//
// Cost (Hank 2026-12-13: 「不要把成本轉嫁到後端」「以最低成本走被動更新」): this runs inside the hourly collection
// that already exists, and an unchanged snapshot is neither imported nor mirrored. The mirror (a branch of the same
// private repo, written with this Mac's own git login) lets the Muses read the same map without any new key.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const HOME = os.homedir();
const DIRS = {
  console: process.env.AIHANKAPPS_AGENTS_CONSOLE_DIR || path.join(HOME, '.local', 'share', 'muse-console'),
  verifier: process.env.AIHANKAPPS_AGENTS_VERIFIER_DIR || path.join(HOME, 'Library', 'Application Support', 'WishlistListingVerifier'),
  work: process.env.AIHANKAPPS_AGENTS_WORK_DIR || path.join(HOME, '.local', 'share', 'aihankapps-hub-collector', 'agents'),
  // A folder the commander touches as it works (its handover notes); optional.
  commander: process.env.AIHANKAPPS_AGENTS_COMMANDER_DIR || null,
};
const STATE_REPO = 'HankHuang0516/qa-playbook';
const FLYWHEEL_BRANCH = 'wishlist/muse-flywheel';
const MIRROR_BRANCH = 'agents/hub-snapshot';
// Dot's work queues: pull requests into these bases are its batches. Add a line for a new queue.
const DOT_QUEUES = [{ repo: 'HankHuang0516/wishlist-app', base: 'qa/dispatch18-base-21d122cc', label: 'WishlistAI 測試覆蓋率' }];
// Platform labels by flywheel roster key; a key not listed here shows as itself.
const PLATFORM_LABELS = { 'fb+threads': 'FB＋Threads', ruten: '露天', dcard: 'Dcard', carousell: '旋轉拍賣', shopee: '蝦皮' };
// A run file whose name starts with one of these is counted under that label inside its platform.
const RUN_SPLITS = { 'fb+threads': [['threads-', 'Threads'], ['', 'FB']] };

const HOUR = 3600000, DAY = 24 * HOUR, WEEK = 7 * DAY;
const ACTIVE_MS = 15 * 60000;
const RECONNECT = new Set(['ws-reload', 'session-reset', 'tab-hung-reopen', 'tab-reopen', 'stall-reload', 'reload', 'disconnect']);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const ms = v => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? Math.round(t) : null; };
const nodeId = label => String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^(?![a-z])/, 'n-').slice(0, 32);
const museOrder = (a, b) => (Number((a.match(/\d+/) || [0])[0]) - Number((b.match(/\d+/) || [0])[0])) || a.localeCompare(b);
const taipeiTime = t => new Date(t + 8 * HOUR).toISOString().slice(11, 16);

function readJson(file, read = fs.readFileSync) { try { return JSON.parse(read(file, 'utf8')); } catch (_error) { return null; } }
function readTail(file, bytes, read = fs.readFileSync) {
  try { const all = read(file, 'utf8'); return all.length > bytes ? all.slice(all.length - bytes) : all; } catch (_error) { return ''; }
}

// ── Sources ────────────────────────────────────────────────────────────────────────────────────────────────────

// The console's own log: what it did for each Muse (approval clicks, sends, reconnects). Counts and kinds only.
function consoleActivity(lines, now) {
  const per = {}, events = [];
  const of = muse => per[muse] || (per[muse] = { clicks1h: 0, clicks24h: 0, sends1h: 0, reconnects24h: 0, undelivered24h: 0, lastAt: null });
  for (const raw of lines) {
    let e; try { e = JSON.parse(raw); } catch (_error) { continue; }
    const at = ms(e && e.at), muse = e && typeof e.muse === 'string' && /^[a-z]+-\d{1,2}$/.test(e.muse) ? e.muse : null;
    if (!at || at > now + 60000 || now - at > DAY || !muse) continue;
    const p = of(muse);
    if (e.ev === 'click') { p.clicks24h += 1; if (now - at <= HOUR) p.clicks1h += 1; p.lastAt = Math.max(p.lastAt || 0, at); }
    else if (e.ev === 'send') { if (now - at <= HOUR) p.sends1h += 1; p.lastAt = Math.max(p.lastAt || 0, at); if (e.delivered === false) { p.undelivered24h += 1; events.push({ at, node: nodeId(muse), kind: 'undelivered', text: `${muse} 有一則訊息沒確認送達` }); } }
    else if (RECONNECT.has(e.ev)) { p.reconnects24h += 1; events.push({ at, node: nodeId(muse), kind: 'reconnect', text: `${muse} 的分頁重新連線` }); }
  }
  return { per, events };
}

function museStatus(tab, usage, act, now, standbyOnly) {
  if (!tab) return 'unknown';
  if (!tab.alive) return 'offline';
  if ((tab.undelivered || []).length || tab.stuckAllow > 0) return 'stuck';
  if (tab.cards > 0) return 'waiting';
  if (act && act.lastAt && now - act.lastAt <= ACTIVE_MS) return 'working';
  if (usage && usage.left <= 3 && !(usage.hasExtra && usage.extraLeft > 0)) return 'resting';
  return standbyOnly ? 'standby' : 'idle';
}

function dotStatus(dot) {
  if (!dot) return 'unknown';
  if (/CHROME_DOWN|NO_TAB/.test(dot.state)) return 'offline';
  if (/NEEDS_LOGIN|CHALLENGE/.test(dot.state) || dot.refused) return 'stuck';
  if (dot.needsHank > 0 || dot.waiting) return 'waiting';
  if (dot.busy || dot.generating) return 'working';
  return 'idle';
}

// Weekly usage → the node's usage block and how far the week has come back (the revive ring).
function museUsage(u, now) {
  if (!u || typeof u.left !== 'number') return {};
  const resetAt = ms(u.resetAt), lowAt = ms(u.at3);
  const usage = { leftPct: clamp(round(u.left, 0), 0, 100), resetAt: resetAt && resetAt > now - DAY && resetAt < now + 8 * DAY ? resetAt : null,
    perHour: typeof u.rate === 'number' && Number.isFinite(u.rate) ? clamp(round(u.rate, 2), 0, 100) : null,
    lowAt: lowAt && lowAt > now - DAY && lowAt < now + 8 * DAY ? lowAt : null };
  if (u.hasExtra && Number.isSafeInteger(u.extraLeft) && u.extraLeft >= 0) usage.extraLeft = u.extraLeft;
  const revive = usage.resetAt ? { pct: clamp(round((now - (usage.resetAt - WEEK)) / WEEK * 100, 1), 0, 100), at: usage.resetAt } : undefined;
  return { usage, revive };
}

function claudeUsage(reading, now) {
  if (!reading || !Array.isArray(reading.windows) || !reading.windows.length) return {};
  const w = reading.windows.find(x => /week/i.test(x.id)) || reading.windows[0];
  const resetAt = Number.isSafeInteger(w.resetsAt) && w.resetsAt > now - DAY && w.resetsAt < now + 8 * DAY ? w.resetsAt : null;
  return { usage: { leftPct: clamp(round(100 - w.usedPct, 0), 0, 100), resetAt }, revive: resetAt ? { pct: clamp(round((now - (resetAt - WEEK)) / WEEK * 100, 1), 0, 100), at: resetAt } : undefined };
}

// A run file's time: the name (UTC stamps, or Taipei for fb-/threads- files), as the listing verifier reads it.
function runStamp(name) {
  const stem = name.replace(/\.json$/, '');
  let m = stem.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (m) return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  m = stem.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})?Z$/);
  if (m) return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  m = stem.match(/^(?:fb|threads)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/);
  if (m) return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) - 8 * HOUR;
  return null;
}
// How many items a run put up, the way the listing verifier counts them; null when the file does not say.
function runCount(doc) {
  if (!doc || typeof doc !== 'object') return null;
  for (const k of ['published', 'items']) if (Array.isArray(doc[k])) return doc[k].length;
  for (const k of ['itemsPublished', 'published']) if (Number.isSafeInteger(doc[k]) && doc[k] >= 0) return doc[k];
  return null;
}
const runSkipped = doc => !!doc && typeof doc.status === 'string' && /^SKIPPED/.test(doc.status);

// ── Git (one fetch of the private repo, read with plumbing; the mirror is written the same way) ─────────────────

function makeGit({ dir = path.join(DIRS.work, 'state.git'), exec = execFileSync } = {}) {
  const git = (args, input) => exec('git', ['-C', dir, ...args], { encoding: 'utf8', input, timeout: 120000, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
  return {
    ensure() {
      if (!fs.existsSync(path.join(dir, 'HEAD'))) {
        fs.mkdirSync(dir, { recursive: true });
        exec('git', ['init', '-q', '--bare', dir], { timeout: 60000 });
        git(['remote', 'add', 'origin', `https://github.com/${STATE_REPO}.git`]);
      }
    },
    fetch(branches) {
      if (!branches.length) return;
      git(['fetch', '-q', '--depth=300', '--no-tags', 'origin', ...branches.map(b => `+refs/heads/${b}:refs/remotes/origin/${b}`)]);
    },
    list(branch, folder) { try { return git(['ls-tree', '--name-only', `origin/${branch}:${folder}`]).split('\n').filter(Boolean); } catch (_error) { return []; } },
    show(branch, file) { try { return git(['show', `origin/${branch}:${file}`]); } catch (_error) { return null; } },
    // One commit on top of the branch's current tip (if any) holding just this file; pushed with this Mac's login.
    mirror(branch, file, text, message) {
      try { git(['fetch', '-q', '--depth=1', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]); } catch (_error) { /* first time: no branch yet */ }
      let parent = null; try { parent = git(['rev-parse', '-q', '--verify', `refs/remotes/origin/${branch}`]).trim(); } catch (_error) { parent = null; }
      const blob = git(['hash-object', '-w', '--stdin'], text).trim();
      const tree = git(['mktree'], `100644 blob ${blob}\t${file}\n`).trim();
      const commit = git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message]).trim();
      git(['push', '-q', 'origin', `${commit}:refs/heads/${branch}`]);
      return commit;
    },
  };
}

function platformRuns(git, branch, key, now) {
  const splits = RUN_SPLITS[key] || [['', null]];
  const files = git.list(branch, 'runs').filter(n => n.endsWith('.json') && !n.endsWith('-manifest.json'));
  const out = { done24h: 0, rounds24h: 0, skipped24h: 0, lastAt: null, parts: {}, runs: [] };
  for (const name of files) {
    const at = runStamp(name);
    if (!at || at > now + HOUR || now - at > DAY) continue;
    const doc = (() => { try { return JSON.parse(git.show(branch, `runs/${name}`) || 'null'); } catch (_error) { return null; } })();
    const n = runCount(doc) || 0, skipped = runSkipped(doc);
    const part = (splits.find(([prefix]) => name.startsWith(prefix)) || ['', null])[1];
    out.rounds24h += 1; out.done24h += n; if (skipped) out.skipped24h += 1;
    if (part) out.parts[part] = (out.parts[part] || 0) + n;
    out.lastAt = Math.max(out.lastAt || 0, at);
    out.runs.push({ at, n, skipped, part });
  }
  return out;
}

function dotWork(prList, now) {
  const merged = prList.filter(p => p.state === 'MERGED' && ms(p.mergedAt) && now - ms(p.mergedAt) <= DAY);
  const open = prList.filter(p => p.state === 'OPEN');
  const lastAt = Math.max(0, ...merged.map(p => ms(p.mergedAt)), ...open.map(p => ms(p.createdAt) || 0)) || null;
  return { merged, open, lastAt };
}

function verifierState(dir, now, read = fs.readFileSync) {
  const latest = readJson(path.join(dir, 'latest.json'), read);
  const exit = (() => { try { return read(path.join(dir, 'last-exit.txt'), 'utf8').trim(); } catch (_error) { return null; } })();
  const ranAt = (() => { try { const s = Number(read(path.join(dir, 'last-run-at.txt'), 'utf8').trim()); return Number.isFinite(s) && s > 0 ? s * 1000 : null; } catch (_error) { return null; } })();
  const events = [];
  for (const line of readTail(path.join(dir, 'gate.log'), 16384, read).split('\n')) {
    const m = line.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) 跑了.*?結束碼 (\d+)；新核 (\d+) 件：(\d+) 通過、(\d+) 不通過/);
    if (!m) continue;
    const at = Date.parse(`${m[1]}T${m[2]}+08:00`);
    if (!Number.isFinite(at) || now - at > DAY || at > now + 60000) continue;
    const [items, passed, failed] = [+m[4], +m[5], +m[6]];
    if (!items) continue;
    events.push({ at, node: 'verifier', kind: failed ? 'failed' : 'verified', text: failed ? `上架核對：新核 ${items} 件，${failed} 件不通過` : `上架核對：新核 ${items} 件全部通過` });
  }
  if (!latest && !ranAt) return { status: 'unknown', events };
  const old = latest && Array.isArray(latest.previousFailures) ? latest.previousFailures.length : 0;
  const c = (latest && latest.counts) || {};
  const status = exit && exit !== '0' && exit !== '1' ? 'crit' : (c.failed > 0 || old > 0) ? 'warn' : 'ok';
  const meta = [['上次核對', ranAt ? taipeiTime(ranAt) : '—'], ['這次新核', `${c.items || 0} 件（${c.passed || 0} 通過、${c.failed || 0} 不通過）`], ['之前沒過、待人工看', `${old} 件`]];
  return { status, lastAt: ranAt, failedOld: old, meta, events };
}

// ── Snapshot ───────────────────────────────────────────────────────────────────────────────────────────────────

function buildSnapshot({ now, consoleState, logLines, roster, platformWork, dot, verifier, claude, commanderActiveAt }) {
  const nodes = [], links = [], events = [];
  const tabs = new Map(((consoleState && consoleState.tabs) || []).filter(t => /^muse-\d{1,2}$/.test(t.label)).map(t => [t.label, t]));
  const usageBy = (consoleState && consoleState.usage) || {};
  const platforms = (roster && roster.platforms) || {};
  const muses = new Set([...tabs.keys(), ...Object.keys(usageBy).filter(k => /^muse-\d{1,2}$/.test(k))]);
  for (const p of Object.values(platforms)) for (const k of ['primary', 'standby']) if (typeof p[k] === 'string' && /^muse-\d{1,2}$/.test(p[k])) muses.add(p[k]);
  const act = consoleActivity(logLines, now);
  events.push(...act.events);

  // Commander (the Claude session that dispatches and verifies).
  const cu = claudeUsage(claude, now);
  const commanderWorking = commanderActiveAt && now - commanderActiveAt <= 30 * 60000;
  nodes.push({ id: 'commander', kind: 'commander', label: '總指揮', role: 'Claude：派工、核對、merge', status: cu.usage && cu.usage.leftPct <= 0 ? 'resting' : commanderWorking ? 'working' : 'idle',
    ...(cu.usage ? { usage: cu.usage } : {}), ...(cu.revive ? { revive: cu.revive } : {}),
    meta: [['派工頻道', 'Slack #整個-hank的ai-agent工作區'], ['最後動作', commanderActiveAt ? taipeiTime(commanderActiveAt) : '—']] });

  // Platforms first, so agents can point at them.
  const platformIds = {};
  for (const [key, p] of Object.entries(platforms)) {
    const id = nodeId('p-' + key), label = PLATFORM_LABELS[key] || key, w = platformWork[key] || { done24h: 0, rounds24h: 0, skipped24h: 0, parts: {}, runs: [], lastAt: null };
    platformIds[key] = id;
    const status = !w.rounds24h ? 'warn' : w.done24h ? 'ok' : 'idle';
    nodes.push({ id, kind: 'platform', label, role: `主力 ${p.primary || '—'}${p.standby ? `，備用 ${p.standby}${p.standbyReady ? '' : '（準備中）'}` : '，沒有備用'}`, status, group: '上架平台',
      work: { done24h: w.done24h, active: null, unit: '件', lastAt: w.lastAt },
      meta: [...Object.entries(w.parts).map(([k, n]) => [k, `${n} 件`]), ['24 小時輪次', `${w.rounds24h} 輪（省用量跳過 ${w.skipped24h}）`]].slice(0, 10) });
    for (const r of w.runs) events.push({ at: r.at, node: id, kind: r.skipped ? 'skipped' : 'listed', text: r.skipped ? `${label} 省用量跳過一輪` : `${r.part || label} 上架 ${r.n} 件` });
  }

  for (const label of [...muses].sort(museOrder)) {
    const id = nodeId(label), tab = tabs.get(label), u = usageBy[label], a = act.per[label];
    const primaryOf = Object.entries(platforms).filter(([, p]) => p.primary === label).map(([k]) => k);
    const standbyOf = Object.entries(platforms).filter(([, p]) => p.standby === label).map(([k]) => k);
    const role = [...primaryOf.map(k => `${PLATFORM_LABELS[k] || k} 主力`), ...standbyOf.map(k => `${PLATFORM_LABELS[k] || k} 備用`)].join('、') || '待命';
    const { usage, revive } = museUsage(u, now);
    const done = primaryOf.reduce((s, k) => s + ((platformWork[k] || {}).done24h || 0), 0);
    const last = Math.max(0, ...primaryOf.map(k => (platformWork[k] || {}).lastAt || 0)) || null;
    const perHour = a ? a.clicks1h + a.sends1h : 0;
    nodes.push({ id, kind: 'agent', label, role, status: museStatus(tab, u, a, now, !primaryOf.length && standbyOf.length > 0), group: 'Muse',
      ...(usage ? { usage } : {}), ...(revive ? { revive } : {}), work: { done24h: done, active: tab ? tab.cards || 0 : null, unit: '件', lastAt: last }, comm: { perHour },
      meta: [['方案', u && typeof u.plan === 'string' && u.plan.length <= 20 ? u.plan : '—'],
        ['總站代按（24h）', `${a ? a.clicks24h : 0} 張卡`], ['重新連線（24h）', `${a ? a.reconnects24h : 0} 次`], ['用量讀於', u && ms(u.at) ? taipeiTime(ms(u.at)) : '—']] });
    links.push({ from: 'commander', to: id, kind: 'dispatch', perHour });
    for (const k of primaryOf) links.push({ from: id, to: platformIds[k], kind: 'assign', label: '主力' });
    for (const k of standbyOf) links.push({ from: id, to: platformIds[k], kind: 'standby', label: platforms[k].standbyReady ? '備用' : '備用（準備中）' });
  }

  // Dot: unlimited usage, works through pull requests.
  if (dot) {
    const queue = DOT_QUEUES[0];
    nodes.push({ id: 'dot', kind: 'agent', label: 'Dot', role: `${queue.label}（PR 進 QA 分支）`, status: dotStatus(dot.state), group: 'Dot',
      work: { done24h: dot.work.merged.length, active: dot.work.open.length, unit: '批', lastAt: dot.work.lastAt }, comm: { perHour: dot.work.merged.filter(p => now - ms(p.mergedAt) <= HOUR).length },
      meta: [['用量', '沒有上限'], ['待審 PR', `${dot.work.open.length} 個`], ['24 小時合併', `${dot.work.merged.length} 批`]] });
    links.push({ from: 'commander', to: 'dot', kind: 'dispatch', perHour: dot.work.merged.filter(p => now - ms(p.mergedAt) <= HOUR).length });
    links.push({ from: 'dot', to: 'commander', kind: 'report', label: 'PR' });
    for (const p of dot.work.merged.slice(0, 12)) events.push({ at: ms(p.mergedAt), node: 'dot', kind: 'merged', text: `Dot PR #${p.number} 合併進 QA 分支` });
  }

  // Tools.
  const consoleAt = consoleState && ms(consoleState.updatedAt);
  if (consoleState) {
    const clicks1h = Object.values(act.per).reduce((s, p) => s + p.clicks1h, 0), clicks24h = Object.values(act.per).reduce((s, p) => s + p.clicks24h, 0);
    nodes.push({ id: 'console', kind: 'tool', label: 'Agent 工作總站', role: '替 Muse 按批准卡、看分頁、讀用量', status: consoleAt && now - consoleAt <= 10 * 60000 ? 'ok' : 'crit', group: '工具',
      work: { done24h: clicks24h, unit: '張', lastAt: consoleAt }, comm: { perHour: clicks1h },
      meta: [['常駐程式', consoleAt && now - consoleAt <= 10 * 60000 ? '運作中' : '沒有回應'], ['看著的分頁', `${tabs.size} 個`]] });
    for (const label of muses) links.push({ from: 'console', to: nodeId(label), kind: 'approve', perHour: (act.per[label] || {}).clicks1h || 0 });
  }
  if (verifier && verifier.status !== 'unknown') {
    nodes.push({ id: 'verifier', kind: 'tool', label: '上架核對', role: '每 5 分鐘看 state 分支，有新上架才讀回核對', status: verifier.status, group: '工具',
      work: { lastAt: verifier.lastAt }, meta: verifier.meta });
    for (const id of Object.values(platformIds)) links.push({ from: 'verifier', to: id, kind: 'verify' });
    events.push(...verifier.events);
  }

  const ids = new Set(nodes.map(n => n.id));
  const cleanEvents = events.filter(e => e.at && ids.has(e.node) && e.at <= now + HOUR).sort((a, b) => b.at - a.at).slice(0, 40);
  return { v: 1, asOf: now, nodes: nodes.map(strip), links: links.filter(l => ids.has(l.from) && ids.has(l.to)), events: cleanEvents };
}
function strip(n) {
  const out = {};
  for (const [k, v] of Object.entries(n)) {
    if (v === undefined) continue;
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) : v;
  }
  return out;
}

// The part of the snapshot that matters for "has anything changed" (the time it was read does not).
const fingerprint = snap => crypto.createHash('sha256').update(JSON.stringify({ ...snap, asOf: 0 })).digest('hex');

async function collectAgents({ now = Date.now(), claude = null, read = fs.readFileSync, git = makeGit(), gh = execFileSync, workDir = DIRS.work, mirror = process.env.AIHANKAPPS_AGENTS_MIRROR === '1' } = {}) {
  const consoleState = readJson(path.join(DIRS.console, 'state.json'), read);
  const logLines = readTail(path.join(DIRS.console, 'log.jsonl'), 2 * 1024 * 1024, read).split('\n').slice(1);
  let roster = null;
  const platformWork = {};
  try {
    git.ensure();
    git.fetch([FLYWHEEL_BRANCH]);
    roster = JSON.parse(git.show(FLYWHEEL_BRANCH, 'roster.json') || 'null');
    git.fetch(Object.values((roster && roster.platforms) || {}).map(p => p.stateBranch).filter(b => typeof b === 'string' && /^[\w./-]{1,100}$/.test(b)));
    for (const [key, p] of Object.entries((roster && roster.platforms) || {})) if (p.stateBranch) platformWork[key] = platformRuns(git, p.stateBranch, key, now);
  } catch (error) {
    if (!roster) return { value: null, detail: 'qa-playbook 讀不到：' + String(error.message || error).slice(0, 200) };
  }
  let dot = null;
  if (consoleState && consoleState.dot) {
    let prs = [];
    try {
      const q = DOT_QUEUES[0];
      prs = JSON.parse(gh('gh', ['pr', 'list', '-R', q.repo, '--base', q.base, '--state', 'all', '--limit', '60', '--json', 'number,state,mergedAt,createdAt'], { encoding: 'utf8', timeout: 60000 }));
    } catch (_error) { prs = []; }
    dot = { state: consoleState.dot, work: dotWork(Array.isArray(prs) ? prs : [], now) };
  }
  let commanderActiveAt = null;
  if (DIRS.commander) { try { commanderActiveAt = Math.max(...fs.readdirSync(DIRS.commander).map(f => fs.statSync(path.join(DIRS.commander, f)).mtimeMs)); } catch (_error) { commanderActiveAt = null; } }
  const snapshot = buildSnapshot({ now, consoleState, logLines, roster, platformWork, dot, verifier: verifierState(DIRS.verifier, now, read), claude, commanderActiveAt });

  const print = fingerprint(snapshot), lastFile = path.join(workDir, 'last-sent.sha256');
  const last = (() => { try { return fs.readFileSync(lastFile, 'utf8').trim(); } catch (_error) { return null; } })();
  if (last === print) return { skip: '跟上次送的一樣，這次不匯入' };
  const notes = [`${snapshot.nodes.length} 個節點、${snapshot.links.length} 條連線、${snapshot.events.length} 則事件`];
  return { value: { agents: snapshot, notes }, afterImport() {
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(lastFile, print + '\n');
    if (!mirror) return null;
    try { return git.mirror(MIRROR_BRANCH, 'hub-snapshot.json', JSON.stringify(snapshot, null, 1) + '\n', `hub snapshot ${new Date(now).toISOString()}`); } catch (error) { return 'mirror failed: ' + String(error.message || error).slice(0, 120); }
  } };
}

module.exports = { DOT_QUEUES, PLATFORM_LABELS, RUN_SPLITS, MIRROR_BRANCH, consoleActivity, museStatus, dotStatus, museUsage, claudeUsage, runStamp, runCount, platformRuns, dotWork, verifierState, buildSnapshot, fingerprint, makeGit, collectAgents };
