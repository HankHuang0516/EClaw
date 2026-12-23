'use strict';

// Agent 動態 (Hank 2026-12-13): builds the hub's agent snapshot (see backend/aihankapps-hub-agents.js for its shape)
// from status that the operator's own tools already keep on this Mac. Nothing here asks a model, a Muse, Dot or a
// production server anything:
//   - the Agent 工作總站 (muse console) state and log files: each Muse's tab state, weekly usage reading, approval clicks
//   - the listing verifier's result files
//   - the Muse flywheel roster and each platform's `*-muse-state` branch (one `git fetch` of a private repo)
//   - Dot's pull requests into its QA base (one `gh pr list`)
//   - the Claude usage reading the `claude-usage` source already keeps (passed in by collect.js)
// Only labels, states and numbers go to the hub: no message text, no account names, no listing titles, no keys. Event
// lines are written here from fixed templates; nothing read from a file is copied into them.
//
// The mirror also carries `pending` (Hank 2026-12-14: the cloud Duet reads what waits on the commander straight from
// GitHub; the keys stay on this Mac): Muse questions, approval cards left unpressed, merge requests, stuck reports,
// handovers and finished dispatches, at most 30, newest first, until they are answered or done. Each keeps only its
// time, node, kind, dispatch number, the first line of the message (at most 120 characters, keys, tokens, phone
// numbers, mail addresses, account names and URL queries masked) and, for a merge request, the pull request's address.
// The hub gets none of that text, only how many wait on each node (待核准: approval cards plus merge requests).
//
// Cost (Hank 2026-12-13: 「不要把成本轉嫁到後端」「以最低成本走被動更新」「中樞都要走被動式智慧更新 不要手動去部署浪費token」):
// nothing here asks the hub for anything and nothing polls it. Two fingerprints decide what is sent:
//   - the state the page shows (statuses, roles, who works where, the newest events, usage in 5 % steps, extra tokens
//     per 億 left or 5 % used) and what is pending: when it changes,
//     it is sent within minutes. `node agents.js --check` (run every minute by a LaunchAgent, local files only, no
//     network) prints CHANGED, and only then does the collection run (`aihankapps-hub-collect --only agents`), at most
//     every 5 minutes (the page reads its data every 5 minutes).
//   - everything else (counters, rates, the revive ring, tab reconnects): rides along with the next state change, or
//     once an hour.
// An unchanged snapshot is neither imported nor mirrored. The mirror (a branch of the same private repo, written with
// this Mac's own git login) lets the Muses read the same map without any new key.
//
// Dispatch records: the commander's messages through the console that name a dispatch (#N) become 派工 events, and a
// Muse's reply in its main chat that is stuck, or that acknowledges or finishes a #N, becomes a 回報 event. Only the
// number and a word from a fixed list are taken from the text; the text itself is never copied.
//
// Who is on the map (2026-12-15「Agent 動態沒有 11 以上的 muse，把類似問題都一併修復」): every Muse the console knows,
// not only the ones whose tab it can read this minute. A Muse being signed up (cpm) is in the console's onboarding.json
// and the console lets go of its tab until that is done, so it used to be missing from the map for as long as it took;
// so was a Muse whose tab was closed before its usage was ever read. Now a Muse in onboarding.json is a node that says
// 入職中, and one in profiles.json (every Muse the console ever opened a window for) with no tab says 分頁沒開. Only the
// keys (muse-N) and the time the signing up began are read; the profile folder names in those files stay on this Mac.
// The hub refuses a snapshot over its limits whole. Those limits grow with the agents on it (2026-12-23, Hank:
// 「Agent 動態 為何沒有同步最新的代理數量 必須走長期方案的修復方式」): they used to be a fixed 40 nodes and 80 links that
// counted the Muses, and from 12/22 14:35, with more than 30 Muses, Muses were left out of every snapshot (8 of 40 on
// 12/23) with only a line in the collection log to say so. The limits are read from the hub's own validator
// (limitsFor), so the two can never differ; fitSnapshot cuts what else can go, and a Muse goes only past the most
// agents the hub keeps at all, which raises an alert on the hub.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
// The hub's own limits (the Mac copy of the collector downloads this file with it, at the same path).
const HUB = require('../../backend/aihankapps-hub-agents');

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
// Tab fixes the console made, in words a person reads on the page: what happened, and whether anyone has to act (12/14:
// 「10:41 重新連線 muse-8 的分頁重新連線」 said neither why nor whether it mattered). Only these are listed and counted.
// ws-reload (no live frame for a while; 361 of 384 in a day turned out to be an idle tab), session-reset and disconnect
// (the console's own debug link reconnecting in seconds) change nothing for the Muse, so they are not shown at all.
// The console's own line is read for a number or a fixed phrase only, never copied: how long a tab hung comes from its
// 「…的分頁卡死 N 分鐘…」 (no number when there is none, never a guessed one). A stall-reload is said by LOST below.
const TAB_FIX = {
  'tab-hung-reopen': (muse, detail) => { const m = detail.match(/卡死\s*(\d{1,4})\s*分鐘/); return `${muse} 的分頁卡死${m ? ` ${Number(m[1])} 分鐘` : ''}，總站關掉重開；對話不會丟，不用處理`; },
  'tab-reopen': muse => `${muse} 的分頁不見了，總站重新打開；對話不會丟，不用處理`,
  reload: muse => `有人用指令手動重新整理 ${muse} 的分頁，不用處理`,
};
// A message the Muse did not get: the page marked it 「未確認送達」 (the console logs each one once as undelivered; a send
// line never says false), or it stayed in 仍在傳送中 and the console reloaded the tab (stall-reload; the stuck message is
// gone after that). Either way the console resends it by itself, minutes later (auto-resend: 「重新整理後…」 for a reload,
// no such words for an undelivered one), and the line says what became of that resend, which tells whether the commander
// still has to resend. A resend comes within FOLLOW_UP; after RESEND_WAIT without one, it is not coming.
const FOLLOW_UP = 15 * 60000, RESEND_WAIT = 10 * 60000;
const resendOf = e => {
  const detail = String(e.detail || '');
  if (e.ok === false) return /不重送|讀不到/.test(detail) ? 'skipped' : 'failed';
  return e.delivered === 'alert' ? 'failed' : /不重送/.test(detail) ? 'unsure' : 'sent';
};
const LOST = {
  undelivered: ({ muse, resend, waited }) => `總站送給 ${muse} 的訊息沒送到（畫面標「未確認送達」），` + (
    resend === 'sent' ? '已自動重送，不用處理'
      : resend === 'failed' ? '自動重送也沒送到，要總指揮重送'
        : resend === 'skipped' ? '總站沒辦法自動重送，要總指揮重送'
          : resend === 'unsure' ? `總站沒重送，要總指揮確認 ${muse} 有收到`
            : waited ? '總站沒有自動重送，要總指揮重送' : '總站約 90 秒後會自動重送，先不用處理'),
  'stall-reload': ({ muse, planned, resend, waited }) => `總站給 ${muse} 的訊息卡在傳送中，已重新整理分頁` + (
    !planned ? '，但讀不到那則原文，沒辦法重送，要總指揮重送'
      : resend === 'sent' ? '並自動重送，不用處理'
        : resend === 'failed' ? '，自動重送也沒送到，要總指揮重送'
          : resend === 'skipped' ? '，但沒辦法自動重送，要總指揮重送'
            : resend === 'unsure' ? `；那則可能已經在畫面上，總站沒重送，要總指揮確認 ${muse} 有收到`
              : waited ? '，但沒有自動重送，要總指揮重送' : '，畫面回來後會自動重送，先不用處理'),
};
// A Muse's current dispatch is the last #N the commander sent it within this window.
const TASK_WINDOW = 3 * DAY;
// A Muse that reported being stuck shows as stuck until the commander answers it, for at most this long.
const STUCK_MS = 6 * HOUR;
// The watcher starts a collection at most this often (the hub page reads its data every 5 minutes, so sending more often
// shows nothing sooner; 12/13 with 2 minutes it sent every 2 minutes while Dot merged and Muses reconnected); without a
// state change, a collection sends at most this often.
const MIN_GAP = 5 * 60000, HEARTBEAT = 55 * 60000;
// Pending (mirror only): at most 30 out, 100 remembered, dropped after two days unanswered. An approval card counts only
// once it has waited 2 minutes (the console presses most within seconds, and a card that comes and goes would make the
// mirror flap). At most 10 pull requests are looked up per collection.
const PENDING_MAX = 30, PENDING_LEDGER_MAX = 100, PENDING_KEEP = 2 * DAY, CARD_WAIT = 2 * 60000, PR_CHECKS = 10;
const PENDING_KINDS = ['question', 'approval', 'merge-request', 'stuck', 'handover', 'done'];
// The most the hub takes (backend/aihankapps-hub-agents.js): links, bytes and the number of agents from limitsFor, which
// grow with the agents on the snapshot, and a role of 80 characters. A snapshot over any of them is refused whole and the
// page keeps the last one it took, so fitSnapshot cuts one down before it is sent. LIMITS are the ones that do not depend
// on how many agents there are, for the role and the events here and for tests; fitSnapshot reads limitsFor itself.
// The limits used to be written here by hand. They are read from the validator now, so adding Muses changes nothing in
// either file; should limitsFor itself ever change, the hourly collection takes the new copy from main, and a collection
// that runs before that is deployed is refused once and sent again with the next change (the page keeps the last one).
const LIMITS = Object.freeze({ ...HUB.limitsFor(0), role: 80 });
// A Muse with no tab is said to have its tab closed only when the console has looked: its state file is this fresh, and
// it has been running this long (a console that only just started has not found its tabs yet; said too early, every Muse
// would show as 離線 for the minutes until the next state change is sent).
const CONSOLE_FRESH = 10 * 60000, CONSOLE_WARMUP = 2 * 60000;
// Detail rows fitSnapshot reads back: the one a Muse being signed up has, the one a Muse with a dispatch has, and the one
// it writes on the commander's node to say what it left out.
const JOIN_ROW = '入職開始', TASK_ROW = '手上的派工', CUT_ROW = '快照放不下，沒送上來的';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const ms = v => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? Math.round(t) : null; };
const nodeId = label => String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^(?![a-z])/, 'n-').slice(0, 32);
// A Muse's console label: muse-N with up to four digits (it used to stop at two, so muse-100 would have been dropped).
const isMuse = label => typeof label === 'string' && /^muse-\d{1,4}$/.test(label);
const clip = (text, max) => (text.length > max ? text.slice(0, max - 1) + '…' : text);
const museOrder = (a, b) => (Number((a.match(/\d+/) || [0])[0]) - Number((b.match(/\d+/) || [0])[0])) || a.localeCompare(b);
const taipeiTime = t => new Date(t + 8 * HOUR).toISOString().slice(11, 16);
const taipeiDay = t => new Date(t + 8 * HOUR).toISOString().slice(5, 16).replace('-', '/').replace('T', ' ');
const taipeiStamp = (t, now) => { const d = new Date(t + 8 * HOUR).toISOString(); return (d.slice(0, 10) === new Date(now + 8 * HOUR).toISOString().slice(0, 10) ? '' : d.slice(5, 10).replace('-', '/') + ' ') + d.slice(11, 16); };
const sha = text => crypto.createHash('sha256').update(text).digest('hex');

function readJson(file, read = fs.readFileSync) { try { return JSON.parse(read(file, 'utf8')); } catch (_error) { return null; } }
// Work files are written whole (a reader never sees half of one).
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value) + '\n');
  fs.renameSync(tmp, file);
}
function readTail(file, bytes, read = fs.readFileSync) {
  try { const all = read(file, 'utf8'); return all.length > bytes ? all.slice(all.length - bytes) : all; } catch (_error) { return ''; }
}

// ── Sources ────────────────────────────────────────────────────────────────────────────────────────────────────

// A commander message that names a dispatch: its number and what it was, from fixed words only (never its text).
// Only 「【派工 #N】」 or 「派工 #N」 names a dispatch (12/14): 「qa-playbook PR #11」「Slack #13 串」「請照 #24」 are not read
// as one, so a rule message that mentions a pull request does not change the dispatch a Muse is shown working on.
function dispatchOf(text) {
  if (typeof text !== 'string') return null;
  const head = text.slice(0, 120), m = head.match(/(【)?派工\s*#(\d{1,4})(?!\d)/);
  if (!m) return null;
  return { num: Number(m[2]), how: /放行|同意/.test(head) ? 'release' : m[1] ? 'assign' : 'note' };
}
const DISPATCH_TEXT = {
  assign: (n, muse) => `總指揮派工 #${n} 給 ${muse}`,
  release: (n, muse) => `總指揮放行 #${n}（${muse}）`,
  note: (n, muse) => `總指揮補充 #${n} 的做法給 ${muse}`,
};

// The console's own log: what it did for each Muse (approval clicks, sends, reconnects) and what the commander sent
// through it. Counts, kinds and dispatch numbers only.
function consoleActivity(lines, now) {
  const per = {}, events = [], waiting = {}, lost = [];
  let commanderAt = null;
  const of = muse => per[muse] || (per[muse] = { clicks1h: 0, clicks24h: 0, sends1h: 0, reconnects24h: 0, undelivered24h: 0, lastAt: null, lastCommand: null, task: null, dispatches24h: 0 });
  for (const raw of lines) {
    let e; try { e = JSON.parse(raw); } catch (_error) { continue; }
    const at = ms(e && e.at), muse = e && typeof e.muse === 'string' && /^[a-z]+-\d{1,4}$/.test(e.muse) ? e.muse : null;
    if (!at || at > now + 60000 || now - at > TASK_WINDOW || !muse) continue;
    const p = of(muse), byCommander = e.ev === 'send' && e.by === 'cli';
    const d = byCommander ? dispatchOf(e.text) : null;
    if (d && (!p.task || at >= p.task.at)) p.task = { num: d.num, at };
    if (now - at > DAY) continue;
    if (e.ev === 'click') { p.clicks24h += 1; if (now - at <= HOUR) p.clicks1h += 1; p.lastAt = Math.max(p.lastAt || 0, at); }
    else if (e.ev === 'send') {
      if (now - at <= HOUR) p.sends1h += 1;
      p.lastAt = Math.max(p.lastAt || 0, at);
      if (byCommander) {
        commanderAt = Math.max(commanderAt || 0, at);
        p.lastCommand = Math.max(p.lastCommand || 0, at);
        if (d) { p.dispatches24h += 1; events.push({ at, node: nodeId(muse), kind: 'dispatch', text: DISPATCH_TEXT[d.how](d.num, muse) }); }
      }
    }
    else if (e.ev === 'undelivered' || e.ev === 'stall-reload') {
      const detail = typeof e.detail === 'string' ? e.detail : '';
      // 「…重新整理分頁，畫面回來後重送：<the message>」 or 「…重新整理分頁（讀不到原文，不重送）」: only the words before the message count
      const x = { at, ev: e.ev, kind: e.ev === 'undelivered' ? 'undelivered' : 'reconnect', muse, planned: /畫面回來後重送$/.test(detail.split('：')[0]), resend: null };
      if (e.ev === 'undelivered') p.undelivered24h += 1; else p.reconnects24h += 1;
      lost.push(x);
      if (e.ev === 'undelivered' || x.planned) { const q = waiting[muse] || (waiting[muse] = { undelivered: [], 'stall-reload': [] }); q[e.ev].push(x); }
    }
    else if (e.ev === 'auto-resend') {
      // the oldest message of this Muse still waiting for its resend, of the same kind, if it is this recent
      const q = waiting[muse] && waiting[muse][/^重新整理後/.test(String(e.detail || '')) ? 'stall-reload' : 'undelivered'];
      while (q && q.length && at - q[0].at > FOLLOW_UP) q.shift();
      const x = q && q.length && at >= q[0].at ? q.shift() : null;
      if (x) x.resend = resendOf(e);
    }
    else if (TAB_FIX[e.ev]) { p.reconnects24h += 1; events.push({ at, node: nodeId(muse), kind: 'reconnect', text: TAB_FIX[e.ev](muse, typeof e.detail === 'string' ? e.detail : '') }); }
  }
  for (const x of lost) events.push({ at: x.at, node: nodeId(x.muse), kind: x.kind, text: LOST[x.ev]({ ...x, waited: now - x.at > RESEND_WAIT }) });
  return { per, events, commanderAt };
}

// A Muse's reply in its main chat: stuck, done or acknowledged, and the #N it names. Fixed words only.
// Stuck is read sentence by sentence. A denial (「無卡住」「沒遇到 429」「沒被擋」) is taken out before looking, a condition
// (「推不上去會停下來」「如果被擋就停」) makes the sentence not a stuck report, and neither is a rule repeated back in an
// acknowledgement (「收到…被頁數額度擋住在 runs 檔寫明擋在哪」) unless it says 【卡住】.
const STUCK_WORDS = /【卡住】|卡住|被.{0,12}擋|擋下|停下來|限流|(?:碰到|遇到|回|又)\s*429/;
const DENIED = /[無沒未]有?(?:遇到|碰到)\s*4\d\d|沒有\s*4\d\d|[無沒未]有?卡住|不(?:是|會)卡住|(?:[沒未]有?|不會)被.{0,12}擋/g;
const CONDITION = /如果|若|萬一|的話|會停|就停|才停|會回|就回|寫明/;
const stuckIn = head => (/^\s*(?:【收到】|收到)/.test(head) ? /【卡住】/.test(head)
  : head.split(/[。！!；;\n]/).some(x => /【卡住】/.test(x) || (!CONDITION.test(x) && STUCK_WORDS.test(x.replace(DENIED, '')))));
const REPORT_WORDS = [['done', /【完成】|完成|做完|做好了/], ['ack', /【收到】|收到/]];
const stripRole = text => String(text).replace(/^\s*(?:助理訊息|用戶訊息|你|Muse)\s*[：:]\s*/, '');
function reportOf(text) {
  if (typeof text !== 'string' || text.trim().length < 20) return null;
  const head = stripRole(text).trim().slice(0, 120), m = head.match(/#(\d{1,4})(?!\d)/);
  return { kind: stuckIn(head) ? 'stuck' : (REPORT_WORDS.find(([, re]) => re.test(head)) || ['progress'])[0], num: m ? Number(m[1]) : null };
}
const REPORT_TEXT = {
  stuck: (muse, n) => (n ? `${muse} 回報 #${n} 卡住，等總指揮處理` : `${muse} 回報卡住，等總指揮處理`),
  done: (muse, n) => `${muse} 回報 #${n} 完成`,
  ack: (muse, n) => `${muse} 收到 #${n}`,
};
// The console keeps only each Muse's last few messages, without times. The ledger remembers when each reply was first
// seen here (to the minute, since the watcher looks every minute); what was already on screen the first time is
// remembered without a time, so it never shows as new. Only a hash of the reply's first words, its kind and #N are kept.
function updateReports(tabs, ledger, now) {
  const first = !ledger || !ledger.seen, seen = first ? {} : { ...ledger.seen };
  for (const t of tabs) {
    if (!t || !isMuse(t.label)) continue;
    for (const m of t.recent || []) {
      if (!m || m.role === 'user') continue;
      const r = reportOf(m.text);
      if (!r) continue;
      const key = sha(t.label + '\n' + m.text.trim().slice(0, 40)).slice(0, 16);
      seen[key] = seen[key] ? { ...seen[key], last: now } : { muse: t.label, at: first ? null : now, kind: r.kind, num: r.num, last: now };
    }
  }
  for (const [key, v] of Object.entries(seen)) if (!v || now - (v.last || 0) > DAY) delete seen[key];
  return { v: 1, seen };
}
// The replies first seen after the ledger started (the ones with a time).
const datedReports = ledger => Object.values((ledger && ledger.seen) || {}).filter(r => r && r.at);

// ── Pending (what waits on the commander; mirror only) ─────────────────────────────────────────────────────────

// The console's masking (keys, tokens, long random runs; a plain lowercase path is not a key), then phone numbers,
// mail addresses, account names, @handles and URL queries.
const isPlainPath = m => m.includes('/') && /^[a-z0-9_/-]+$/.test(m) && m.split('/').every(p => p.length < 40 && !/[0-9]{10,}/.test(p) && !/^[0-9a-f]{16,}$/.test(p) && (p.match(/[a-z][0-9]|[0-9][a-z]/g) || []).length < 6);
function maskText(text) {
  return String(text ?? '')
    .replace(/\bhttps?:\/\/[^\s?#]+[?#]\S*/g, m => m.replace(/[?#].*$/, ''))
    .replace(/BEGIN [A-Z ]*PRIVATE KEY/g, '[遮罩]')
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, '[遮罩]')
    .replace(/\bxox[abpr]-[A-Za-z0-9-]{10,}/g, '[遮罩]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[遮罩]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [遮罩]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '[遮罩]')
    .replace(/\b(cookie|set-cookie|x-admin-key|api[_-]?key|token|secret|password|passwd)\b\s*[:=]\s*\S+/gi, '$1=[遮罩]')
    .replace(/(?<![A-Za-z0-9])[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9])/g, m => (isPlainPath(m) ? m : '[遮罩]'))
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[信箱]')
    .replace(/[A-Za-z0-9._-]*_(?:gmail|yahoo|outlook|hotmail|icloud|proton|muse\.ai)(?:_[A-Za-z0-9._-]*)?/gi, '[帳號]')
    .replace(/(?<![A-Za-z0-9])@[A-Za-z0-9._]{2,30}/g, '@[帳號]')
    .replace(/(?:\+?886[-\s]?|(?<!\d)0)9\d{2}[-\s]?\d{3}[-\s]?\d{3}(?!\d)/g, '[電話]');
}
// The first line of a message, masked, at most 120 characters.
function cleanLine(text) {
  if (text == null) return '';
  const first = stripRole(text).split('\n').map(x => x.trim()).find(Boolean) || '';
  const line = maskText(first).replace(/\s+/g, ' ').trim();
  return line.length > 120 ? line.slice(0, 119) + '…' : line;
}

const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;
const QUESTION = /【問題】|【請示】|要不要|是否(?:要|需要|可以|同意)|請(?:你|總站|總指揮|Claude)?(?:決定|指示|確認|回覆|核准)|等(?:你|總站|總指揮|Hank)(?:的)?(?:指示|決定|回覆|確認|核准)|[？?]\s*$/;
// What a Muse's (or Dot's) message asks of the commander, or null. `task`: the dispatch the commander last gave it.
function pendingKindOf(text, task) {
  if (typeof text !== 'string') return null;
  const t = stripRole(text).trim();
  if (t.length < 4) return null;
  const head = t.slice(0, 160), r = reportOf(t);
  if (/【請求\s*merge】|請求\s*merge/i.test(t)) return 'merge-request';
  if (/【交接】/.test(head)) return 'handover';
  if (/【卡住】/.test(head) || (r && r.kind === 'stuck')) return 'stuck';
  if (/【完成】/.test(head)) return 'done';
  if (QUESTION.test(t)) return 'question';
  if (r && r.kind === 'done' && r.num && task && task.num === r.num) return 'done';
  return null;
}
// The dispatch a message names: 「派工 #N」 first, else a #N that is not a pull request's or an issue's number.
function dispatchIn(text) {
  const head = stripRole(text).slice(0, 160);
  const m = head.match(/派工\s*#(\d{1,4})(?!\d)/) || head.match(/(?<!PR\s?|pull\/|issues?\/|Issue\s?)#(\d{1,4})(?!\d)/i);
  return m ? Number(m[1]) : null;
}
function pendingItem(node, kind, text, src) {
  const dispatch = dispatchIn(text), pr = kind === 'merge-request' ? (stripRole(text).match(PR_URL) || [])[0] : null;
  return { node, kind, ...(dispatch ? { dispatch } : {}), text: cleanLine(text) || '（沒有文字）', ...(pr ? { pr } : {}), src };
}

// What the console itself sees a Muse waiting on (each tab's `waits`, 12/14): its latest message waits for the commander
// to release, allow or approve, or says a check stopped it (permission); a card unpressed for 2 minutes (card); a card
// still grey 3 minutes after 允許 (allow-stuck); a dispatch sent 15 minutes ago with no reply and no new push (silent).
const WAIT_KINDS = { permission: 'approval', card: 'approval', 'allow-stuck': 'approval', silent: 'stuck' };
// Two texts are the same message when their openings agree (the console keeps only the first 120 characters).
const opening = text => stripRole(text).replace(/[\s…]+/g, '').slice(0, 40);
const sameOpening = (a, b) => a.length >= 8 && b.length >= 8 && (a.startsWith(b) || b.startsWith(a));

// The pending ledger (work file pending.json): every item remembers when it was first seen. Both the watcher's offline
// check and the full collection update the same ledger, so they agree on what is pending.
//   - what the console says a Muse waits on: while it says so (from when it first saw it). A message of the Muse's that
//     such a wait already covers is not listed again from the Muse's messages (a merge request keeps its own item, with
//     its pull request, in place of the wait).
//   - a Muse's message: until a message of ours follows it on screen, or the commander sends that Muse anything later,
//     or it is still on screen but no longer reads as pending (the reading was corrected)
//   - an approval card (only from a console that does not report waits): while it is on screen, once it has waited CARD_WAIT
//   - Dot: what Dot said after our last message (dotAfter), while it is there; its confirmation cards while any wait
//   - a merge request: also until its pull request is merged or closed (looked up by the full collection only)
//   - anything: at most two days
function updatePending({ consoleState, act, ledger, now }) {
  const items = { ...((ledger && ledger.items) || {}) }, visible = new Set(), answered = new Set();
  const put = (key, base) => { visible.add(key); items[key] = items[key] ? { ...items[key], kind: base.kind, text: base.text, last: now } : { ...base, at: base.at || now, last: now }; };
  const museTabs = ((consoleState && consoleState.tabs) || []).filter(x => x && isMuse(x.label));
  // The console's waits, one per Muse, kind and opening (a Muse open in two tabs reports the same wait twice): the
  // earliest time either tab first saw it.
  const waits = new Map(), withWaits = new Set();
  for (const t of museTabs) {
    if (!Array.isArray(t.waits)) continue;
    withWaits.add(t.label);
    for (const w of t.waits) {
      if (!w || !WAIT_KINDS[w.kind]) continue;
      const text = String(w.text || '').trim(), key = sha(`w\n${t.label}\n${w.kind}\n${text.slice(0, 60)}`).slice(0, 16);
      const since = ms(w.since) || now, seen = waits.get(key);
      if (!seen || since < seen.since) waits.set(key, { node: t.label, w, text, since, opening: opening(text) });
    }
  }
  const coveredBy = (node, text) => { const o = opening(text); return [...waits.values()].find(v => v.node === node && sameOpening(v.opening, o)); };
  const replaced = new Set(), covered = new Set(), onScreen = new Set();
  for (const t of museTabs) {
    const recent = Array.isArray(t.recent) ? t.recent : [], task = ((act.per || {})[t.label] || {}).task;
    recent.forEach((m, i) => {
      if (!m || m.role === 'user') return;
      const key = sha(`m\n${t.label}\n${stripRole(m.text).trim().slice(0, 60)}`).slice(0, 16);
      onScreen.add(key);
      const kind = pendingKindOf(m.text, task);
      if (!kind) return;
      const wait = coveredBy(t.label, m.text);
      if (recent.slice(i + 1).some(x => x && x.role === 'user')) answered.add(key);
      else if (wait && kind !== 'merge-request') covered.add(key);
      else { if (wait) replaced.add(wait); put(key, pendingItem(t.label, kind, m.text, 'muse')); }
    });
    if (withWaits.has(t.label)) continue; // the console reports its cards among the waits
    const since = ms(t.cardSince);
    if (t.cards > 0 && since && now - since >= CARD_WAIT) {
      for (const c of Array.isArray(t.cardList) ? t.cardList : []) {
        const title = String((c && c.title) || '').trim(), body = String((c && c.text) || '').trim();
        put(sha(`c\n${t.label}\n${title}\n${body}`).slice(0, 16), { node: t.label, kind: 'approval', text: cleanLine(title && body ? `${title}：${body}` : title || body) || '批准卡', at: since, src: 'card' });
      }
    }
  }
  for (const [key, v] of waits) {
    if (replaced.has(v)) continue;
    const d = Number.isInteger(Number(v.w.dispatch)) && Number(v.w.dispatch) > 0 && Number(v.w.dispatch) < 10000 ? Number(v.w.dispatch) : dispatchIn(v.text);
    const text = cleanLine(v.text) || cleanLine(v.w.note) || (v.w.kind === 'silent' ? `派工${d ? ` #${d} ` : ''}送出 15 分鐘沒有回報，也沒有新推送` : '等總指揮處理');
    put(key, { node: v.node, kind: WAIT_KINDS[v.w.kind], ...(d ? { dispatch: d } : {}), text, at: v.since, src: 'wait' });
    items[key].at = Math.min(items[key].at, v.since);
  }
  const dot = consoleState && consoleState.dot;
  if (dot) {
    for (const text of Array.isArray(dot.dotAfter) ? dot.dotAfter : []) {
      const kind = pendingKindOf(text, null);
      if (kind) put(sha(`d\n${stripRole(text).trim().slice(0, 60)}`).slice(0, 16), pendingItem('dot', kind, text, 'dot'));
    }
    const cards = Math.max(Number(dot.needsHank) || 0, Array.isArray(dot.cards) ? dot.cards.length : 0);
    if (cards > 0) put('dot-cards', { node: 'dot', kind: 'approval', text: `Dot 有 ${cards} 張確認卡等著按`, src: 'dot' });
  }
  // A handled item that is still on screen stays in the ledger as closed, so it is not taken for a new one next time.
  for (const [key, it] of Object.entries(items)) {
    const lastCommand = it.src === 'muse' ? (((act.per || {})[it.node] || {}).lastCommand || 0) : 0;
    if (!it || answered.has(key) || covered.has(key) || !PENDING_KINDS.includes(it.kind) || now - (it.last || it.at || 0) > PENDING_KEEP
      || (it.src !== 'muse' && !visible.has(key)) || (it.src === 'muse' && onScreen.has(key) && !visible.has(key))) delete items[key];
    else if (it.closed || lastCommand > it.at) {
      if (visible.has(key)) items[key] = { ...it, closed: true };
      else delete items[key];
    }
  }
  return { v: 1, items: Object.fromEntries(Object.entries(items).sort((a, b) => b[1].at - a[1].at).slice(0, PENDING_LEDGER_MAX)) };
}
// Merge requests whose pull request is merged or closed are marked closed (and leave with the next update).
function closeMergedRequests(ledger, gh) {
  let looked = 0;
  for (const it of Object.values(ledger.items)) {
    if (it.kind !== 'merge-request' || !it.pr || it.closed || looked >= PR_CHECKS) continue;
    looked += 1;
    try {
      const state = String(gh('gh', ['pr', 'view', it.pr, '--json', 'state', '-q', '.state'], { encoding: 'utf8', timeout: 30000 })).trim();
      if (state === 'MERGED' || state === 'CLOSED') it.closed = true;
    } catch (_error) { /* looked up again next time */ }
  }
  return ledger;
}
// What the mirror carries: newest first, at most PENDING_MAX, only the agreed fields.
const pendingList = ledger => Object.values((ledger && ledger.items) || {}).filter(it => it && !it.closed && PENDING_KINDS.includes(it.kind))
  .sort((a, b) => b.at - a.at).slice(0, PENDING_MAX)
  .map(it => ({ at: it.at, node: it.node, kind: it.kind, ...(it.dispatch ? { dispatch: it.dispatch } : {}), text: it.text, ...(it.kind === 'merge-request' && it.pr ? { pr: it.pr } : {}) }));
const awaitingApproval = (pending, node) => pending.filter(p => p.node === node && (p.kind === 'approval' || p.kind === 'merge-request')).length;

// The Muse page's own status line: empty or 閒置 when it is idle, the step it is on while it works.
const tabBusy = tab => typeof tab.state === 'string' && tab.state.trim() !== '' && !/閒置|idle|沒反應/i.test(tab.state);

// Extra tokens it can go on with: the console's own rule (an amount it could not read counts as some left).
const extraAvailable = u => !!u && u.hasExtra === true && (u.extraLeft == null || u.extraLeft > 0);

function museStatus(tab, usage, act, now, standbyOnly, stuckReport) {
  if (!tab) return 'unknown';
  if (!tab.alive) return 'offline';
  if ((tab.undelivered || []).length || tab.stuckAllow > 0 || stuckReport) return 'stuck';
  if (tab.cards > 0) return 'waiting';
  if ((act && act.lastAt && now - act.lastAt <= ACTIVE_MS) || tabBusy(tab)) return 'working';
  if (usage && usage.left <= 3 && !extraAvailable(usage)) return 'resting';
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

// A Muse's newest usage reading. The console keeps two: its summary in state.json (rate, reset time, when it reaches 3 %)
// and the readings it saved from the Muse's settings page in usage.json (hist; the last one is the newest, and only it
// says whether the extra tokens expire). The extra-token fields come from whichever is newer; with no summary at all,
// the saved reading alone.
const lastSaved = entry => { const h = entry && Array.isArray(entry.hist) ? entry.hist : []; const r = h[h.length - 1]; return r && typeof r === 'object' ? r : null; };
function usageReading(summary, saved) {
  const last = lastSaved(saved);
  if (!last) return summary || null;
  if (!summary) return typeof last.left === 'number' ? last : null;
  if ((ms(last.at) || 0) < (ms(summary.at) || 0)) return summary;
  return { ...summary, hasExtra: last.hasExtra, extraLeft: last.extraLeft, extraUsed: last.extraUsed, extraNoExpiry: last.extraNoExpiry };
}

// Weekly usage → the node's usage block and how far the week has come back (the revive ring).
// Extra tokens (Hank 2026-12-14「把額外剩餘用量資訊也標在中樞Agent 動態裡面」), only when the Muse has some:
// extraLeft (tokens left, rounded to a whole token, since 「1.1 億」 read from the page is 110000000.00000001; null when
// the page says there are some but not how many), extraUsedPct (how much of them is used) and extraNoExpiry.
function museUsage(u, now) {
  if (!u || typeof u.left !== 'number') return {};
  const resetAt = ms(u.resetAt), lowAt = ms(u.at3);
  const usage = { leftPct: clamp(round(u.left, 0), 0, 100), resetAt: resetAt && resetAt > now - DAY && resetAt < now + 8 * DAY ? resetAt : null,
    perHour: typeof u.rate === 'number' && Number.isFinite(u.rate) ? clamp(round(u.rate, 2), 0, 100) : null,
    lowAt: lowAt && lowAt > now - DAY && lowAt < now + 8 * DAY ? lowAt : null };
  if (u.hasExtra === true) {
    usage.extraLeft = typeof u.extraLeft === 'number' && Number.isFinite(u.extraLeft) && u.extraLeft >= 0 && u.extraLeft <= 1e13 ? Math.round(u.extraLeft) : null;
    if (typeof u.extraUsed === 'number' && Number.isFinite(u.extraUsed)) usage.extraUsedPct = clamp(round(u.extraUsed, 0), 0, 100);
    if (u.extraNoExpiry === true) usage.extraNoExpiry = true;
  }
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
    events.push({ at, node: 'verifier', kind: failed ? 'failed' : 'verified', text: failed ? `上架核對：新檢查 ${items} 件，${failed} 件沒通過，要人工看` : `上架核對：新檢查 ${items} 件，全部通過` });
  }
  if (!latest && !ranAt) return { status: 'unknown', events };
  const old = latest && Array.isArray(latest.previousFailures) ? latest.previousFailures.length : 0;
  const c = (latest && latest.counts) || {};
  const status = exit && exit !== '0' && exit !== '1' ? 'crit' : (c.failed > 0 || old > 0) ? 'warn' : 'ok';
  const meta = [['上次核對', ranAt ? taipeiTime(ranAt) : '—'], ['這次新檢查', `${c.items || 0} 件（${c.passed || 0} 通過、${c.failed || 0} 不通過）`], ['之前沒過、待人工看', `${old} 件`]];
  return { status, lastAt: ranAt, failedOld: old, meta, events };
}

// ── Snapshot ───────────────────────────────────────────────────────────────────────────────────────────────────

// `joining`: the Muses being signed up, label → when that began; `known`: the labels of every Muse the console ever opened
// a window for (see consoleRoster).
function buildSnapshot({ now, consoleState, logLines, roster, platformWork, dot, verifier, claude, commanderActiveAt, reports = [], pending = [], savedUsage = null, joining = {}, known = [] }) {
  const nodes = [], links = [], events = [];
  // A Muse can have two tabs open on the same chat; either one being busy counts.
  const tabs = new Map();
  for (const t of ((consoleState && consoleState.tabs) || []).filter(x => x && isMuse(x.label))) {
    const had = tabs.get(t.label);
    tabs.set(t.label, !had ? t : { ...had, alive: had.alive || t.alive, cards: Math.max(had.cards || 0, t.cards || 0), stuckAllow: Math.max(had.stuckAllow || 0, t.stuckAllow || 0),
      undelivered: [...(had.undelivered || []), ...(t.undelivered || [])], state: tabBusy(had) ? had.state : t.state });
  }
  const usageBy = (consoleState && consoleState.usage) || {};
  const platforms = (roster && roster.platforms) || {};
  const muses = new Set([...tabs.keys(), ...Object.keys(usageBy).filter(isMuse)]);
  for (const p of Object.values(platforms)) for (const k of ['primary', 'standby']) if (isMuse(p[k])) muses.add(p[k]);
  // And every Muse the console knows without a tab it can read: the ones being signed up and the ones it opened before.
  const signing = new Map(Object.entries(joining || {}).filter(([label]) => isMuse(label)));
  for (const label of [...signing.keys(), ...(known || [])]) if (isMuse(label)) muses.add(label);
  // What the console can say about a Muse it has no tab for. It has looked when its state file is fresh and it has run
  // long enough to find its tabs. A tab it has not put a name to yet (still loading, or stopped at the sign-in page) may
  // be that Muse's, so with one of those around the Muse is not called closed.
  const consoleAt = consoleState && ms(consoleState.updatedAt), consoleSince = consoleState && ms(consoleState.startedAt);
  const looked = !!consoleAt && now - consoleAt <= CONSOLE_FRESH && (!consoleSince || now - consoleSince >= CONSOLE_WARMUP);
  const unnamed = ((consoleState && consoleState.tabs) || []).filter(x => x && typeof x.label === 'string' && x.label.startsWith('muse-?')).length;
  const act = consoleActivity(logLines, now);
  events.push(...act.events);
  // A line in the feed for every stuck reply, and for one that acknowledges or finishes the dispatch the commander gave
  // that Muse through the console (routine round reports are already there as listings).
  const replies = reports.filter(r => r && r.at && now - r.at <= DAY && r.at <= now + 60000 && muses.has(r.muse));
  for (const r of replies) {
    const task = (act.per[r.muse] || {}).task;
    if (r.kind === 'stuck' || ((r.kind === 'done' || r.kind === 'ack') && r.num && task && task.num === r.num)) events.push({ at: r.at, node: nodeId(r.muse), kind: 'report', text: REPORT_TEXT[r.kind](r.muse, r.num) });
  }

  // Commander (the Claude session that dispatches and verifies).
  const cu = claudeUsage(claude, now);
  const lastMove = Math.max(0, commanderActiveAt || 0, act.commanderAt || 0) || null;
  const commanderWorking = lastMove && now - lastMove <= 30 * 60000;
  const dispatches24h = Object.values(act.per).reduce((s, p) => s + p.dispatches24h, 0);
  nodes.push({ id: 'commander', kind: 'commander', label: '總指揮', role: 'Claude：派工、核對、merge', status: cu.usage && cu.usage.leftPct <= 0 ? 'resting' : commanderWorking ? 'working' : 'idle',
    ...(cu.usage ? { usage: cu.usage } : {}), ...(cu.revive ? { revive: cu.revive } : {}),
    meta: [['派工', '工作總站（12/14 起不用 Slack）'], ['24 小時派工指示', `${dispatches24h} 則`], ['最後動作', lastMove ? taipeiTime(lastMove) : '—']] });

  // Platforms first, so agents can point at them.
  const platformIds = {};
  for (const [key, p] of Object.entries(platforms)) {
    const id = nodeId('p-' + key), label = PLATFORM_LABELS[key] || key, w = platformWork[key] || { done24h: 0, rounds24h: 0, skipped24h: 0, parts: {}, runs: [], lastAt: null };
    platformIds[key] = id;
    const status = !w.rounds24h ? 'warn' : w.done24h ? 'ok' : 'idle';
    nodes.push({ id, kind: 'platform', label, role: `主力 ${p.primary || '—'}${p.standby ? `，備用 ${p.standby}${p.standbyReady ? '' : '（準備中）'}` : '，沒有備用'}`, status, group: '上架平台',
      work: { done24h: w.done24h, active: null, unit: '件', lastAt: w.lastAt },
      meta: [...Object.entries(w.parts).map(([k, n]) => [k, `${n} 件`]), ['24 小時輪次', `${w.rounds24h} 輪（省用量跳過 ${w.skipped24h}）`]].slice(0, 10) });
    for (const r of w.runs) events.push({ at: r.at, node: id, kind: r.skipped ? 'skipped' : 'listed', text: r.skipped ? `${label} 這輪為了省用量跳過，沒有上架，不用處理` : `${r.part || label} 上架 ${r.n} 件` });
  }

  for (const label of [...muses].sort(museOrder)) {
    const id = nodeId(label), tab = tabs.get(label), u = usageReading(usageBy[label], savedUsage && savedUsage[label]), a = act.per[label];
    const primaryOf = Object.entries(platforms).filter(([, p]) => p.primary === label).map(([k]) => k);
    const standbyOf = Object.entries(platforms).filter(([, p]) => p.standby === label).map(([k]) => k);
    const task = a && a.task;
    const duties = [...primaryOf.map(k => `${PLATFORM_LABELS[k] || k} 主力`), ...standbyOf.map(k => `${PLATFORM_LABELS[k] || k} 備用`), ...(task ? [`派工 #${task.num}`] : [])].join('、');
    // Being signed up (the console leaves its tab alone until that is done), or no tab though the console has looked.
    // The hub knows no status for either, so each takes the nearest one it has and says which in its role: 讀不到 for a
    // Muse being signed up or one whose tab may be among the unnamed ones, 離線 for one whose tab is not open.
    const isJoining = signing.has(label), joinedAt = isJoining ? ms(signing.get(label)) : null;
    const since = joinedAt && joinedAt <= now + 60000 ? taipeiDay(joinedAt) : null;
    const closed = !tab && !isJoining && looked;
    const absent = isJoining ? `入職中${since ? `（${since} 開始）` : ''}` : closed ? (unnamed ? '分頁沒開，或還在載入、停在登入頁' : '分頁沒開') : '';
    const role = clip(absent ? absent + (duties ? '；' + duties : '') : duties || '待命', LIMITS.role);
    const { usage, revive } = museUsage(u, now);
    const done = primaryOf.reduce((s, k) => s + ((platformWork[k] || {}).done24h || 0), 0);
    const last = Math.max(0, ...primaryOf.map(k => (platformWork[k] || {}).lastAt || 0)) || null;
    const perHour = a ? a.clicks1h + a.sends1h : 0;
    // Stuck while its newest reply says so and the commander has not answered since.
    const lastReply = replies.filter(r => r.muse === label).sort((x, y) => y.at - x.at)[0];
    const stuckReport = !!lastReply && lastReply.kind === 'stuck' && now - lastReply.at <= STUCK_MS && lastReply.at > ((a && a.lastCommand) || 0);
    const status = isJoining || (closed && unnamed) ? 'unknown' : closed ? 'offline' : museStatus(tab, u, a, now, !primaryOf.length && standbyOf.length > 0 && !task, stuckReport);
    const taskRow = task ? [[TASK_ROW, `#${task.num}（最後指示 ${taipeiStamp(task.at, now)}）`]] : [];
    nodes.push({ id, kind: 'agent', label, role, status, group: 'Muse',
      ...(usage ? { usage } : {}), ...(revive ? { revive } : {}), work: { done24h: done, donePerHour: Math.round(done / 24 * 10) / 10, active: tab ? tab.cards || 0 : null, unit: '件', lastAt: last }, comm: { perHour },
      meta: isJoining ? [[JOIN_ROW, since || '—'], ['工作總站', '入職完成前不碰它的分頁'], ...taskRow]
        : [...(closed ? [['分頁', unnamed ? `總站沒看到；有 ${unnamed} 個分頁還認不出是誰的` : '總站沒看到這個 Muse 的分頁']] : []),
          ['方案', u && typeof u.plan === 'string' && u.plan.length <= 20 ? u.plan : '—'], ...taskRow,
          ['待核准', `${awaitingApproval(pending, label)} 件`],
          ['總站代按（24h）', `${a ? a.clicks24h : 0} 張卡`], ['分頁卡住被總站修好（24h）', `${a ? a.reconnects24h : 0} 次`], ['用量讀於', u && ms(u.at) ? taipeiTime(ms(u.at)) : '—']] });
    if (isJoining && joinedAt && joinedAt <= now + 60000 && now - joinedAt <= DAY) events.push({ at: joinedAt, node: id, kind: 'status', text: `${label} 開始入職（註冊、綁定中），完成前工作總站不碰它的分頁` });
    links.push({ from: 'commander', to: id, kind: 'dispatch', perHour });
    for (const k of primaryOf) links.push({ from: id, to: platformIds[k], kind: 'assign', label: '主力' });
    for (const k of standbyOf) links.push({ from: id, to: platformIds[k], kind: 'standby', label: platforms[k].standbyReady ? '備用' : '備用（準備中）' });
  }

  // Dot: unlimited usage, works through pull requests.
  if (dot) {
    const queue = DOT_QUEUES[0];
    nodes.push({ id: 'dot', kind: 'agent', label: 'Dot', role: `${queue.label}（PR 進 QA 分支）`, status: dotStatus(dot.state), group: 'Dot',
      work: { done24h: dot.work.merged.length, donePerHour: Math.round(dot.work.merged.length / 24 * 10) / 10, active: dot.work.open.length, unit: '批', lastAt: dot.work.lastAt }, comm: { perHour: dot.work.merged.filter(p => now - ms(p.mergedAt) <= HOUR).length },
      meta: [['用量', '沒有上限'], ['待核准', `${awaitingApproval(pending, 'dot')} 件`], ['待審 PR', `${dot.work.open.length} 個`], ['24 小時合併', `${dot.work.merged.length} 批`]] });
    links.push({ from: 'commander', to: 'dot', kind: 'dispatch', perHour: dot.work.merged.filter(p => now - ms(p.mergedAt) <= HOUR).length });
    links.push({ from: 'dot', to: 'commander', kind: 'report', label: 'PR' });
    for (const p of dot.work.merged.slice(0, 12)) events.push({ at: ms(p.mergedAt), node: 'dot', kind: 'merged', text: `Dot PR #${p.number} 合併進 QA 分支` });
  }

  // Tools.
  if (consoleState) {
    const clicks1h = Object.values(act.per).reduce((s, p) => s + p.clicks1h, 0), clicks24h = Object.values(act.per).reduce((s, p) => s + p.clicks24h, 0);
    nodes.push({ id: 'console', kind: 'tool', label: 'Agent 工作總站', role: '替 Muse 按批准卡、看分頁、讀用量', status: consoleAt && now - consoleAt <= 10 * 60000 ? 'ok' : 'crit', group: '工具',
      work: { done24h: clicks24h, unit: '張', lastAt: consoleAt }, comm: { perHour: clicks1h },
      meta: [['常駐程式', consoleAt && now - consoleAt <= 10 * 60000 ? '運作中' : '沒有回應'], ['看著的分頁', `${tabs.size} 個`]] });
    for (const label of muses) if (!signing.has(label)) links.push({ from: 'console', to: nodeId(label), kind: 'approve', perHour: (act.per[label] || {}).clicks1h || 0 });
  }
  if (verifier && verifier.status !== 'unknown') {
    nodes.push({ id: 'verifier', kind: 'tool', label: '上架核對', role: '每 5 分鐘看 state 分支，有新上架才讀回核對', status: verifier.status, group: '工具',
      work: { lastAt: verifier.lastAt }, meta: verifier.meta });
    for (const id of Object.values(platformIds)) links.push({ from: 'verifier', to: id, kind: 'verify' });
    events.push(...verifier.events);
  }

  const ids = new Set(nodes.map(n => n.id));
  const cleanEvents = events.filter(e => e.at && ids.has(e.node) && e.at <= now + HOUR).sort((a, b) => b.at - a.at).slice(0, LIMITS.events);
  return fitSnapshot({ v: 1, asOf: now, nodes: nodes.map(strip), links: links.filter(l => ids.has(l.from) && ids.has(l.to)), events: cleanEvents });
}
function strip(n) {
  const out = {};
  for (const [k, v] of Object.entries(n)) {
    if (v === undefined) continue;
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) : v;
  }
  return out;
}

// The hub refuses a snapshot over its limits whole, and its page then keeps showing the last one it took. The limits
// grow with the agents on it (limitsFor in backend/aihankapps-hub-agents.js, read here so the two can never differ),
// and each agent brings more room than it takes, so no agent is ever left out to make room for anything else. What can
// be over is the rest, and it is cut here, the parts the page loses least by going first; the commander's node says
// what was left out (the collection's notes repeat it):
//   links  — 代按批准卡 lines nothing went over this hour, then the other 代按 lines, then 核對 lines
//   events — the oldest, down to the 12 the page lists at a time
//   bytes  — links nothing went over, the older events, every node's detail rows (the Muses' first, then the other
//            nodes' from the last one back) and the events still left
//   agents — only past the most agents the hub keeps at all (MAX_AGENTS, far above any roster) does a Muse go, the one
//            the page loses least by first: unreadable (the console cannot say), out of usage, idle, being signed up,
//            then the rest (working, waiting, stuck, tab not open), and last the ones with a platform or a dispatch;
//            among equals the highest number first. The snapshot then says how many (`left.agents`), and the hub raises
//            an alert for it: a Muse missing from the map is never only a line in a log again.
// No node but a Muse is ever left out, so a snapshot whose other nodes alone are over a limit comes back still over it.
// `limits`: limitsFor (the default, the limits for the agents still on the snapshot), or a fixed set (tests).
function fitSnapshot(snap, limits = HUB.limitsFor) {
  let nodes = snap.nodes, links = snap.links, events = snap.events;
  const out = { muses: [], links: 0, events: 0, rows: 0, others: 0 };
  const agentCount = () => nodes.filter(n => n.kind === 'agent').length;
  const limitsNow = () => (typeof limits === 'function' ? limits(agentCount()) : limits);
  const onDuty = new Set(links.filter(l => l.kind === 'assign' || l.kind === 'standby').map(l => l.from));
  const hasRow = (n, name) => (n.meta || []).some(r => r[0] === name);
  const keep = n => (onDuty.has(n.id) || hasRow(n, TASK_ROW) ? 9 : hasRow(n, JOIN_ROW) ? 4 : { unknown: 1, resting: 2, idle: 3, standby: 3 }[n.status] || 5);
  // the Muses in the order they would go
  const order = nodes.filter(n => n.kind === 'agent' && n.group === 'Muse').sort((a, b) => keep(a) - keep(b) || museOrder(b.label, a.label)).map(n => n.id);
  const turn = new Map(order.map((id, i) => [id, i]));
  const said = () => [
    out.muses.length ? `Muse：${[...out.muses].sort(museOrder).slice(0, 6).join('、')}${out.muses.length > 6 ? ` 等 ${out.muses.length} 個` : ''}` : '',
    out.links ? `${out.links} 條連線` : '', out.events ? `較舊的 ${out.events} 則事件` : '', out.rows ? `${out.rows} 個 Muse 的細項` : '',
    out.others ? `其他 ${out.others} 個節點的細項` : '',
  ].filter(Boolean).join('；');
  const built = () => {
    const text = clip(said(), 120);
    return { ...snap, nodes: text ? nodes.map(n => (n.id === 'commander' ? { ...n, meta: [...(n.meta || []).slice(0, limitsNow().meta - 1), [CUT_ROW, text]] } : n)) : nodes, links, events,
      ...(out.muses.length ? { left: { agents: out.muses.length } } : {}) };
  };
  const dropLink = (kind, idle) => {
    const at = links.reduce((best, l, i) => (l.kind !== kind || (idle && l.perHour) || (best >= 0 && (turn.get(links[best].to) ?? 99) <= (turn.get(l.to) ?? 99)) ? best : i), -1);
    if (at < 0) return false;
    links = links.filter((_, i) => i !== at); out.links += 1;
    return true;
  };
  const dropEvent = floor => { if (events.length <= floor) return false; events = events.slice(0, -1); out.events += 1; return true; };
  const dropRows = () => {
    const muse = order.find(x => (nodes.find(n => n.id === x) || {}).meta);
    const other = muse ? null : [...nodes].reverse().find(n => n.meta && n.meta.length);
    const id = muse || (other && other.id);
    if (!id) return false;
    nodes = nodes.map(n => (n.id === id ? Object.fromEntries(Object.entries(n).filter(([k]) => k !== 'meta')) : n));
    if (muse) out.rows += 1; else out.others += 1;
    return true;
  };
  const dropMuse = () => {
    const id = order.shift();
    if (!id) return false;
    out.muses.push(nodes.find(n => n.id === id).label);
    nodes = nodes.filter(n => n.id !== id); links = links.filter(l => l.from !== id && l.to !== id); events = events.filter(e => e.node !== id);
    return true;
  };
  for (;;) {
    const lim = limitsNow();
    const done = agentCount() > lim.agents ? !dropMuse()
      : links.length > lim.links ? !(dropLink('approve', true) || dropLink('approve') || dropLink('verify'))
        : events.length > lim.events ? !dropEvent(lim.events)
          : Buffer.byteLength(JSON.stringify(built())) > lim.bytes ? !(dropLink('approve', true) || dropEvent(12) || dropRows() || dropEvent(0))
            : true;
    if (done) return built();
  }
}

// Everything but the time it was read: any difference at all (the mirror's pending included).
const fingerprint = (snap, pending = []) => sha(JSON.stringify({ ...snap, asOf: 0, pending }));
// Extra tokens in coarse steps (12/14): a whole 億 (100 million) left, every 5 % used, whether any are left, whether
// they expire. A Muse working on its extra tokens changes the exact number at every reading; only a step is a change.
const EXTRA_STEP = 1e8;
const extraStep = u => (!u || u.extraLeft === undefined ? null
  : [u.extraLeft === null ? -1 : Math.floor(u.extraLeft / EXTRA_STEP), u.extraLeft !== 0, Math.floor((u.extraUsedPct || 0) / 5), u.extraNoExpiry === true]);
// Only what the page shows as state: statuses, roles, who works where, the newest events, usage in 5 % steps (extra
// tokens in the steps above), what the agents and platforms got done. Counters (a tool's clicks), rates, meta rows, the
// revive ring and tab reconnects (they come every few minutes and change nothing anyone acts on) are left out. What is
// pending counts: a new question, card or merge request goes out within minutes, and so does one being answered.
function stateFingerprint(snap, pending = []) {
  return sha(JSON.stringify({
    pending: pending.map(p => [p.at, p.node, p.kind, p.dispatch || null]),
    nodes: snap.nodes.map(n => [n.id, n.kind, n.label, n.role || '', n.status, n.group || '', n.usage ? [Math.floor(n.usage.leftPct / 5), extraStep(n.usage)] : null, n.work && n.kind !== 'tool' ? [n.work.done24h, n.work.active] : null]),
    links: snap.links.map(l => [l.from, l.to, l.kind, l.label || '']),
    events: snap.events.filter(e => e.kind !== 'reconnect').slice(0, 12).map(e => [e.at, e.node, e.kind]),
  }));
}

// Who the console knows besides the tabs it reads: the Muses being signed up (its onboarding.json, written by cpm and
// emptied when the signing up is done: label → when it began) and every Muse it ever opened a window for (the keys of
// its profiles.json). Only the labels and that one time leave this function: the profile folder names and browser
// context ids those files also hold stay on this Mac.
function consoleRoster(read = fs.readFileSync) {
  const file = name => { const doc = readJson(path.join(DIRS.console, name), read); return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {}; };
  const joining = {};
  for (const [label, entry] of Object.entries(file('onboarding.json'))) if (isMuse(label)) joining[label] = ms(entry && entry.since);
  return { joining, known: Object.keys(file('profiles.json')).filter(isMuse) };
}

// Reads everything and builds the snapshot. `offline`: local files and the git refs already fetched only (no fetch,
// no gh), with Dot's pull requests and the Claude usage reading from what the last full run kept. Both ways read the
// same inputs when nothing changed, so they build the same state fingerprint.
async function readSnapshot({ now, claude, read, git, gh, workDir, offline }) {
  const consoleState = readJson(path.join(DIRS.console, 'state.json'), read);
  const savedUsage = readJson(path.join(DIRS.console, 'usage.json'), read);
  const logLines = readTail(path.join(DIRS.console, 'log.jsonl'), 2 * 1024 * 1024, read).split('\n').slice(1);
  // A failed fetch falls back to the refs already here (the offline check reads those too, so the two still agree).
  let roster = null, fetchError = null;
  const platformWork = {};
  if (!offline) { try { git.ensure(); git.fetch([FLYWHEEL_BRANCH]); } catch (error) { fetchError = error; } }
  try { roster = JSON.parse(git.show(FLYWHEEL_BRANCH, 'roster.json') || 'null'); } catch (_error) { roster = null; }
  if (!roster || typeof roster !== 'object') return { error: 'qa-playbook 讀不到：' + (fetchError ? String(fetchError.message || fetchError).slice(0, 200) : '沒有 roster.json') };
  if (!offline) { try { git.fetch(Object.values(roster.platforms || {}).map(p => p.stateBranch).filter(b => typeof b === 'string' && /^[\w./-]{1,100}$/.test(b))); } catch (_error) { /* the refs already here */ } }
  for (const [key, p] of Object.entries(roster.platforms || {})) if (p.stateBranch) platformWork[key] = platformRuns(git, p.stateBranch, key, now);
  let dot = null;
  if (consoleState && consoleState.dot) {
    const cache = path.join(workDir, 'dot-prs.json');
    let prs = null;
    if (!offline) {
      try {
        const q = DOT_QUEUES[0];
        prs = JSON.parse(gh('gh', ['pr', 'list', '-R', q.repo, '--base', q.base, '--state', 'all', '--limit', '60', '--json', 'number,state,mergedAt,createdAt'], { encoding: 'utf8', timeout: 60000 }));
        if (Array.isArray(prs)) writeJson(cache, prs); else prs = null;
      } catch (_error) { prs = null; }
    }
    if (!prs) prs = readJson(cache);
    dot = { state: consoleState.dot, work: dotWork(Array.isArray(prs) ? prs : [], now) };
  }
  const claudeFile = path.join(workDir, 'claude-reading.json');
  if (offline) claude = (readJson(claudeFile) || {}).reading || null;
  else writeJson(claudeFile, { reading: claude || null });
  let commanderActiveAt = null;
  if (DIRS.commander) {
    try {
      const times = fs.readdirSync(DIRS.commander).map(f => fs.statSync(path.join(DIRS.commander, f)).mtimeMs).filter(Number.isFinite);
      commanderActiveAt = times.length ? Math.round(Math.max(...times)) : null;
    } catch (_error) { commanderActiveAt = null; }
  }
  const ledgerFile = path.join(workDir, 'reports.json');
  const ledger = updateReports((consoleState && consoleState.tabs) || [], readJson(ledgerFile), now);
  writeJson(ledgerFile, ledger);
  const pendingFile = path.join(workDir, 'pending.json');
  const waiting = updatePending({ consoleState, act: consoleActivity(logLines, now), ledger: readJson(pendingFile), now });
  if (!offline && gh) closeMergedRequests(waiting, gh);
  writeJson(pendingFile, waiting);
  const pending = pendingList(waiting);
  const snapshot = buildSnapshot({ now, consoleState, logLines, roster, platformWork, dot, verifier: verifierState(DIRS.verifier, now, read), claude, commanderActiveAt, reports: datedReports(ledger), pending, savedUsage, ...consoleRoster(read) });
  return { snapshot, pending, state: stateFingerprint(snapshot, pending), all: fingerprint(snapshot, pending) };
}

const stateFile = workDir => path.join(workDir, 'agents-state.json');

async function collectAgents({ now = Date.now(), claude = null, read = fs.readFileSync, git = makeGit(), gh = execFileSync, workDir = DIRS.work, mirror = process.env.AIHANKAPPS_AGENTS_MIRROR === '1' } = {}) {
  const got = await readSnapshot({ now, claude, read, git, gh, workDir, offline: false });
  if (got.error) return { value: null, detail: got.error };
  const { snapshot, pending, state, all } = got;
  const saved = readJson(stateFile(workDir)) || {};
  writeJson(stateFile(workDir), { ...saved, seen: { state, at: now } });
  const sent = saved.sent || null;
  if (sent && sent.all === all) return { skip: '跟上次送的一樣，這次不匯入' };
  if (sent && sent.state === state && now - sent.at < HEARTBEAT) return { skip: '畫面上的狀態沒變（只有計數和時間），整點再一起送' };
  const notes = [`${snapshot.nodes.length} 個節點、${snapshot.links.length} 條連線、${snapshot.events.length} 則事件、${pending.length} 件待處理（只進鏡像）`];
  const cut = ((snapshot.nodes.find(n => n.id === 'commander') || {}).meta || []).find(r => r[0] === CUT_ROW);
  if (cut) notes.push(`超過中樞快照上限，沒送上去的：${cut[1]}`);
  return { value: { agents: snapshot, notes }, afterImport() {
    writeJson(stateFile(workDir), { ...(readJson(stateFile(workDir)) || {}), sent: { state, all, at: now } });
    if (!mirror) return null;
    try { return git.mirror(MIRROR_BRANCH, 'hub-snapshot.json', JSON.stringify({ ...snapshot, pending }, null, 1) + '\n', `hub snapshot ${new Date(now).toISOString()}`); } catch (error) { return 'mirror failed: ' + String(error.message || error).slice(0, 120); }
  } };
}

// The watcher's question, answered from local files only: has what the page shows changed since the last collection?
// At most once per MIN_GAP, so a burst of activity becomes one collection.
async function checkAgents({ now = Date.now(), read = fs.readFileSync, git = makeGit(), workDir = DIRS.work } = {}) {
  const seen = (readJson(stateFile(workDir)) || {}).seen;
  if (seen && now - seen.at < MIN_GAP) return { changed: false, why: 'gap' };
  const got = await readSnapshot({ now, read, git, gh: null, workDir, offline: true });
  if (got.error) return { changed: false, why: got.error };
  return { changed: !seen || seen.state !== got.state };
}

module.exports = { DOT_QUEUES, PLATFORM_LABELS, RUN_SPLITS, MIRROR_BRANCH, MIN_GAP, HEARTBEAT, PENDING_MAX, CARD_WAIT, LIMITS, CONSOLE_FRESH, CONSOLE_WARMUP, CUT_ROW, consoleRoster, fitSnapshot, consoleActivity, dispatchOf, reportOf, updateReports, datedReports,
  maskText, cleanLine, pendingKindOf, dispatchIn, updatePending, closeMergedRequests, pendingList, museStatus, dotStatus, usageReading, museUsage, claudeUsage, runStamp, runCount, platformRuns, dotWork, verifierState, buildSnapshot, fingerprint, stateFingerprint, makeGit, collectAgents, checkAgents };

// `node agents.js --check`: prints CHANGED when the watcher should start a collection; prints nothing otherwise.
if (require.main === module && process.argv[2] === '--check') {
  checkAgents().then(r => { if (r.changed) process.stdout.write('CHANGED\n'); }, error => { process.stderr.write(`agents check failed: ${String(error && error.message || error).slice(0, 200)}\n`); process.exitCode = 2; });
}
