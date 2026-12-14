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
//   - the state the page shows (statuses, roles, who works where, the newest events, usage in 5 % steps) and what is
//     pending: when it changes,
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
// Every line in the feed says what happened, why, and whether anyone has to act (Hank 2026-12-14: 「Agent 動態頁是給人
// 看的，不清楚的說法都要改成白話（含原因、要不要處理）」). All of that wording is in EVENT_TEXT / describeEvent below.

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
// Of those, the ones that reload or reopen the Muse's page (the rest only touch the console's own watching connection).
const RELOADS = new Set(['ws-reload', 'stall-reload', 'reload', 'tab-hung-reopen', 'tab-reopen']);
// How long after a reload its result line (ws-reload-result, logged 20–80 seconds after the page is back) still belongs
// to it: a Muse with two tabs logs two reloads and two results, and after a console restart a reload gets none, so a
// result goes to the oldest reload of that Muse still waiting, if it is this recent. An undelivered message's resend
// (auto-resend) comes within FOLLOW_UP; after RESEND_WAIT without one, the commander has to resend.
const RESULT_WINDOW = 5 * 60000, FOLLOW_UP = 15 * 60000, RESEND_WAIT = 10 * 60000;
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

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const ms = v => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? Math.round(t) : null; };
const nodeId = label => String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^(?![a-z])/, 'n-').slice(0, 32);
const museOrder = (a, b) => (Number((a.match(/\d+/) || [0])[0]) - Number((b.match(/\d+/) || [0])[0])) || a.localeCompare(b);
const taipeiTime = t => new Date(t + 8 * HOUR).toISOString().slice(11, 16);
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

// ── What the feed says (Hank 2026-12-14: 「Agent 動態頁是給人看的，不清楚的說法都要改成白話（含原因、要不要處理）」) ──
// Every event line has three parts: text (what happened), why, and act (whether anyone has to do anything). act is one
// of four, worded by the page: none 不用處理 (routine, or a false alarm), auto 總站已自動處理 (something went wrong and the
// console already put it right), commander 總指揮處理中 (someone has to follow it up and the commander does: check,
// answer, resend), hank 要 Hank (only Hank can: a password, his own confirmation, a payment).
// The sentences are fixed; the only things filled in are agent names, numbers and words from fixed lists (the console's
// log is read for a number or a yes/no, never copied). This table is the one place to change the wording.
const ACTS = ['none', 'auto', 'commander', 'hank'];
// After an undelivered message or a reload that should resend it: what became of the console's own resend.
function resendNote(f) {
  if (f.resend === 'sent') return ['已自動重送', 'auto'];
  if (f.resend === 'failed') return ['自動重送也沒送到，要總指揮重送', 'commander'];
  if (f.resend === 'unsure') return ['沒有重送（可能已經在畫面上），要總指揮確認', 'commander'];
  return (f.age || 0) > RESEND_WAIT ? ['沒有自動重送，要總指揮重送', 'commander'] : [null, 'auto'];
}
const EVENT_TEXT = {
  // The commander, through the console.
  'dispatch-assign': { kind: 'dispatch', say: f => [`總指揮派工 #${f.num} 給 ${f.muse}`, '總指揮經工作總站交給它一份新工作', 'none'] },
  'dispatch-release': { kind: 'dispatch', say: f => [`總指揮放行 #${f.num}，${f.muse} 可以往下做`, '它在等總指揮同意才能往下做', 'none'] },
  'dispatch-note': { kind: 'dispatch', say: f => [`總指揮補充 #${f.num} 的做法給 ${f.muse}`, '派工後再補充做法、更正或回答它的問題', 'none'] },
  // A Muse's reply in its main chat.
  'report-stuck': { kind: 'report', say: f => [f.num ? `${f.muse} 回報 #${f.num} 卡住` : `${f.muse} 回報卡住`, '它在回覆裡說卡住、被擋下或被限流，停下來等指示', 'commander'] },
  'report-done': { kind: 'report', say: f => [`${f.muse} 回報 #${f.num} 完成`, '派給它的工作做完了，等總指揮核對結果', 'commander'] },
  'report-ack': { kind: 'report', say: f => [`${f.muse} 收到 #${f.num}`, '它回覆確認收到這份派工', 'none'] },
  // A message that did not reach the Muse.
  'undelivered': { kind: 'undelivered', say: f => { const [note, act] = resendNote(f); return [`${f.muse} 有一則訊息沒送到`, `Muse 畫面標「未確認送達」，它沒收到這則；${note ? '總站' + note : '總站約 90 秒後會自動重送一次'}`, act]; } },
  // The console looking after a Muse's page (12/14 10:41 「muse-8 的分頁重新連線」 was a ws-reload of a page that was only idle).
  'ws-reload': { kind: 'reconnect', say: f => {
    const text = `總站自動重新整理了 ${f.muse} 的分頁`;
    if (f.mode === 'fails') return [text, `總站連續 ${f.n} 次連不上 ${f.muse} 的即時連線，新訊息和批准卡會出不來，重新整理讓它重連${f.result === 'changed' ? '；重新整理後收到新訊息，已接回' : ''}`, 'auto'];
    if (f.mode === 'stuck') return [text, `${f.muse} 按了允許後灰著${f.min ? ` ${f.min} 分鐘` : '好一陣子'}沒反應（回應沒傳回來），重新整理讓它接回`, 'auto'];
    if (f.mode !== 'quiet') return [text, `總站覺得 ${f.muse} 的即時連線斷了，重新整理讓它重連`, 'auto'];
    const head = `${f.muse} 已經${f.min ? ` ${f.min} 分鐘` : '好一陣子'}沒有任何動靜，總站以為斷線；`;
    if (f.result === 'same') return [text, head + '重新整理後畫面一樣，它其實只是閒著', 'none'];
    if (f.result === 'changed') return [text, head + '重新整理後出現新訊息，原本真的斷線，現在接回了', 'auto'];
    return [text, head + ((f.age || 0) > RESULT_WINDOW ? '重新整理後沒有比對結果，不知道是不是誤判' : '還沒比對出是不是誤判'), 'auto'];
  } },
  'stall-reload': { kind: 'reconnect', say: f => {
    const [note, act] = f.planned ? resendNote(f) : ['讀不到那則原文，沒辦法重送，要總指揮重送', 'commander'];
    return [`總站重新整理了 ${f.muse} 的分頁`, `送給它的訊息一直停在「仍在傳送中」，它沒收到；${note ? (f.planned ? '重新整理後' : '') + note : '畫面回來後會自動重送'}`, act];
  } },
  'reload': { kind: 'reconnect', say: f => [`總指揮手動重新整理了 ${f.muse} 的分頁`, `總指揮在處理這個分頁的問題（重新整理前它${f.busy ? '在工作' : '閒著'}）`, 'commander'] },
  'tab-hung-reopen': { kind: 'reconnect', say: f => [`總站替 ${f.muse} 重開了分頁`, `原本的分頁卡住${f.min ? ` ${f.min} 分鐘` : ''}沒有回應；對話存在 Muse 上，重開不會不見`, 'auto'] },
  'tab-reopen': { kind: 'reconnect', say: f => [`總站替 ${f.muse} 重開了分頁`, '它的分頁不見超過 1 分鐘；對話存在 Muse 上，重開不會不見', 'auto'] },
  'session-reset': { kind: 'reconnect', say: f => [`總站重接 ${f.muse} 分頁的監看連線`, '總站連續幾次讀不到這個分頁（分頁忙或卡住），先斷開再接；這是總站自己的連線，Muse 照常工作', 'auto'] },
  'disconnect': { kind: 'reconnect', say: f => [`總站和 ${f.muse} 分頁的監看連線斷了一下`, '這是總站自己用來看分頁的連線，5 秒內自動接回；Muse 照常工作', 'auto'] },
  // A platform's listing round (its run file on the state branch).
  'run-listed': { kind: 'listed', say: f => [`${f.label} 上架 ${f.n} 件`, f.primary ? `${f.primary} 跑完這一輪上架排程` : '飛輪排程跑完這一輪', 'none'] },
  'run-empty': { kind: 'skipped', say: f => [`${f.label} 這輪沒有上架`, '這一輪跑完了，但紀錄裡沒有上架任何商品', 'none'] },
  'run-budget': { kind: 'skipped', say: f => [`${f.label} 這輪跳過，沒上架`, `${f.primary || '主力 Muse'} 這週用量照進度不夠用，飛輪規則先跳過這輪省用量`, 'none'] },
  'run-skip': { kind: 'skipped', say: f => [`${f.label} 這輪跳過，沒上架`, '照飛輪規則跳過這一輪', 'none'] },
  'run-none': { kind: 'skipped', say: f => [`${f.label} 這輪沒有上架`, '找不到可以上架的新商品', 'none'] },
  'run-login': { kind: 'skipped', say: f => [`${f.label} 這輪沒有上架`, '平台顯示沒登入，上架不了；要重新登入（需要密碼時才找 Hank）', 'commander'] },
  'run-blocked': { kind: 'skipped', say: f => [`${f.label} 這輪沒有上架`, '這一輪被擋下，上架不了', 'commander'] },
  // Dot and the listing verifier.
  'dot-merged': { kind: 'merged', say: f => [`Dot 的 PR #${f.num} 合併進 QA 分支`, `Dot 交來的一批「${f.queue}」做完並合併`, 'none'] },
  'verify-passed': { kind: 'verified', say: f => [`上架核對：新核 ${f.items} 件全部通過`, '有新上架，核對工具讀回正式站比對價格、標題和照片，都對得上', 'none'] },
  'verify-failed': { kind: 'failed', say: f => [`上架核對：新核 ${f.items} 件，${f.failed} 件沒通過`, '讀回正式站比對，有商品的價格、標題或照片跟上架紀錄對不上', 'commander'] },
};
const fit = s => (s.length > 120 ? s.slice(0, 119) + '…' : s);
// One feed line's words: { kind, text, why, act }. `f` holds the names and numbers the sentence needs.
function describeEvent(key, f = {}) {
  const entry = EVENT_TEXT[key];
  if (!entry) return { kind: 'note', text: fit(String(key)), why: '收集程式還沒有這種動態的說明', act: 'none' };
  const [text, why, act] = entry.say(f);
  return { kind: entry.kind, text: fit(text), why: fit(why), act: ACTS.includes(act) ? act : 'none' };
}
const eventOf = (at, node, key, f) => ({ at, node, ...describeEvent(key, f) });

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
// What a console line about a Muse's page says, as numbers and yes/no only (its detail text is never copied).
function pageFacts(e) {
  const detail = typeof e.detail === 'string' ? e.detail : '';
  const num = re => { const m = detail.match(re); return m ? Number(m[1]) : null; };
  if (e.ev === 'ws-reload') {
    // 「跟 Muse 的即時連線連續 3 次連不上…」「15 分鐘沒收到 Muse 的即時訊框…」「按了允許，但卡 4 分鐘一直灰著…」
    if (/連不上/.test(detail)) return { mode: 'fails', n: num(/連續\s*(\d+)\s*次/) || 3 };
    if (/按了允許/.test(detail)) return { mode: 'stuck', min: num(/卡\s*(\d+)\s*分鐘/) };
    if (/沒收到.*即時訊框/.test(detail)) return { mode: 'quiet', min: num(/^(\d+)\s*分鐘/) };
    return { mode: 'other' };
  }
  if (e.ev === 'stall-reload') return { planned: /重送/.test(detail) && !/不重送/.test(detail) };
  if (e.ev === 'tab-hung-reopen') return { min: num(/卡死\s*(\d+)\s*分鐘/) };
  if (e.ev === 'reload') { const state = (detail.split('：')[1] || '').trim(); return { busy: state !== '' && !/閒置|idle|沒反應/i.test(state) }; }
  return {};
}
// What became of the console's own resend (an auto-resend line).
const resendOf = e => (e.ok === false || e.delivered === 'alert' ? 'failed' : /不重送/.test(String(e.detail || '')) ? 'unsure' : 'sent');

// The console's own log: what it did for each Muse (approval clicks, sends, page reloads) and what the commander sent
// through it. Counts, kinds and dispatch numbers only. A reload is read together with the line that tells how it went
// (ws-reload-result: the page only was idle, or it really had stopped), and an undelivered message with the console's
// resend (auto-resend), so a line says whether anyone still has to act.
function consoleActivity(lines, now) {
  const per = {}, facts = [], open = {};
  let commanderAt = null;
  const of = muse => per[muse] || (per[muse] = { clicks1h: 0, clicks24h: 0, sends1h: 0, reloads24h: 0, idleReloads24h: 0, undelivered24h: 0, lastAt: null, lastCommand: null, task: null, dispatches24h: 0 });
  for (const raw of lines) {
    let e; try { e = JSON.parse(raw); } catch (_error) { continue; }
    const at = ms(e && e.at), muse = e && typeof e.muse === 'string' && /^[a-z]+-\d{1,2}$/.test(e.muse) ? e.muse : null;
    if (!at || at > now + 60000 || now - at > TASK_WINDOW || !muse) continue;
    const p = of(muse), byCommander = e.ev === 'send' && e.by === 'cli', o = open[muse] || (open[muse] = {});
    const d = byCommander ? dispatchOf(e.text) : null;
    if (d && (!p.task || at >= p.task.at)) p.task = { num: d.num, at };
    if (now - at > DAY) continue;
    const add = (key, f = {}) => { const x = { at, muse, key, f: { muse, ...f } }; facts.push(x); return x; };
    const followUp = x => (x && at >= x.at && at - x.at <= FOLLOW_UP ? x : null);
    if (e.ev === 'click') { p.clicks24h += 1; if (now - at <= HOUR) p.clicks1h += 1; p.lastAt = Math.max(p.lastAt || 0, at); }
    else if (e.ev === 'send') {
      if (now - at <= HOUR) p.sends1h += 1;
      p.lastAt = Math.max(p.lastAt || 0, at);
      if (byCommander) {
        commanderAt = Math.max(commanderAt || 0, at);
        p.lastCommand = Math.max(p.lastCommand || 0, at);
        if (d) { p.dispatches24h += 1; add('dispatch-' + d.how, { num: d.num }); }
      }
    }
    // The page marks a message 「未確認送達」 (the console logs each one once; a send itself never says false).
    else if (e.ev === 'undelivered') { p.undelivered24h += 1; o.resend = add('undelivered'); }
    else if (e.ev === 'auto-resend') { const x = followUp(o.resend); if (x && !x.f.resend) x.f.resend = resendOf(e); }
    else if (e.ev === 'ws-reload-result') {
      o.reloads = (o.reloads || []).filter(x => at >= x.at && at - x.at <= RESULT_WINDOW);
      const x = o.reloads.shift();
      if (x) x.f.result = /訊息變了/.test(String(e.detail || '')) ? 'changed' : 'same';
    }
    else if (RECONNECT.has(e.ev)) {
      const x = add(e.ev, pageFacts(e));
      if (e.ev === 'ws-reload') (o.reloads || (o.reloads = [])).push(x);
      if (e.ev === 'stall-reload' && x.f.planned) o.resend = x;
    }
  }
  for (const x of facts) {
    if (!RELOADS.has(x.key)) continue;
    per[x.muse].reloads24h += 1;
    if (x.key === 'ws-reload' && x.f.mode === 'quiet' && x.f.result === 'same') per[x.muse].idleReloads24h += 1;
  }
  const events = facts.map(x => eventOf(x.at, nodeId(x.muse), x.key, { ...x.f, age: now - x.at }));
  return { per, events, commanderAt };
}

// A Muse's reply in its main chat: stuck, done or acknowledged, and the #N it names. Fixed words only.
// Stuck is read sentence by sentence: 「無卡住」「推不上去會停下來」 (a condition or a denial) is not a stuck report, and
// neither is a rule repeated back in an acknowledgement (「收到…被頁數額度擋住在 runs 檔寫明擋在哪」) unless it says 【卡住】.
const STUCK_WORDS = /【卡住】|卡住|被.{0,12}擋|擋下|停下來|限流|(?:碰到|遇到|回|又)\s*429/;
const NOT_STUCK = /如果|若|萬一|的話|會停|就停|才停|會回|就回|寫明|[無沒未]有?卡住|不(?:是|會)卡住|[沒未]有?被|不會被/;
const stuckIn = head => (/^\s*(?:【收到】|收到)/.test(head) ? /【卡住】/.test(head)
  : head.split(/[。！!；;\n]/).some(x => STUCK_WORDS.test(x) && (/【卡住】/.test(x) || !NOT_STUCK.test(x))));
const REPORT_WORDS = [['done', /【完成】|完成|做完|做好了/], ['ack', /【收到】|收到/]];
const stripRole = text => String(text).replace(/^\s*(?:助理訊息|用戶訊息|你|Muse)\s*[：:]\s*/, '');
function reportOf(text) {
  if (typeof text !== 'string' || text.trim().length < 20) return null;
  const head = stripRole(text).trim().slice(0, 120), m = head.match(/#(\d{1,4})(?!\d)/);
  return { kind: stuckIn(head) ? 'stuck' : (REPORT_WORDS.find(([, re]) => re.test(head)) || ['progress'])[0], num: m ? Number(m[1]) : null };
}
// The console keeps only each Muse's last few messages, without times. The ledger remembers when each reply was first
// seen here (to the minute, since the watcher looks every minute); what was already on screen the first time is
// remembered without a time, so it never shows as new. Only a hash of the reply's first words, its kind and #N are kept.
function updateReports(tabs, ledger, now) {
  const first = !ledger || !ledger.seen, seen = first ? {} : { ...ledger.seen };
  for (const t of tabs) {
    if (!t || !/^muse-\d{1,2}$/.test(t.label)) continue;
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
//   - a Muse's message: until a message of ours follows it on screen, or the commander sends that Muse anything later
//   - an approval card (only from a console that does not report waits): while it is on screen, once it has waited CARD_WAIT
//   - Dot: what Dot said after our last message (dotAfter), while it is there; its confirmation cards while any wait
//   - a merge request: also until its pull request is merged or closed (looked up by the full collection only)
//   - anything: at most two days
function updatePending({ consoleState, act, ledger, now }) {
  const items = { ...((ledger && ledger.items) || {}) }, visible = new Set(), answered = new Set();
  const put = (key, base) => { visible.add(key); items[key] = items[key] ? { ...items[key], kind: base.kind, text: base.text, last: now } : { ...base, at: base.at || now, last: now }; };
  const museTabs = ((consoleState && consoleState.tabs) || []).filter(x => x && /^muse-\d{1,2}$/.test(x.label));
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
  const replaced = new Set(), covered = new Set();
  for (const t of museTabs) {
    const recent = Array.isArray(t.recent) ? t.recent : [], task = ((act.per || {})[t.label] || {}).task;
    recent.forEach((m, i) => {
      if (!m || m.role === 'user') return;
      const kind = pendingKindOf(m.text, task);
      if (!kind) return;
      const key = sha(`m\n${t.label}\n${stripRole(m.text).trim().slice(0, 60)}`).slice(0, 16), wait = coveredBy(t.label, m.text);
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
      || (it.src !== 'muse' && !visible.has(key))) delete items[key];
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

function museStatus(tab, usage, act, now, standbyOnly, stuckReport) {
  if (!tab) return 'unknown';
  if (!tab.alive) return 'offline';
  if ((tab.undelivered || []).length || tab.stuckAllow > 0 || stuckReport) return 'stuck';
  if (tab.cards > 0) return 'waiting';
  if ((act && act.lastAt && now - act.lastAt <= ACTIVE_MS) || tabBusy(tab)) return 'working';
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
// Why a round put nothing up, as one word from a fixed list (null: it ran as usual): SKIPPED_BUDGET, another SKIPPED_*,
// NO_CANDIDATES, BLOCKED_LOGIN_* or another BLOCKED_* (the statuses the Muses write, 12/13–14).
function runState(doc) {
  const s = doc && typeof doc.status === 'string' ? doc.status : '';
  if (/^SKIPPED_BUDGET/.test(s)) return 'budget';
  if (/^SKIPPED/.test(s)) return 'skip';
  if (/^NO_CANDIDATES/.test(s)) return 'none';
  if (/^BLOCKED/.test(s)) return /LOGIN/.test(s) ? 'login' : 'blocked';
  return null;
}
// Which sentence a round gets (EVENT_TEXT run-*).
const runKey = r => (r.state ? 'run-' + r.state : r.skipped ? 'run-skip' : r.n > 0 ? 'run-listed' : 'run-empty');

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
    const n = runCount(doc) || 0, skipped = runSkipped(doc), state = runState(doc);
    const part = (splits.find(([prefix]) => name.startsWith(prefix)) || ['', null])[1];
    out.rounds24h += 1; out.done24h += n; if (skipped) out.skipped24h += 1;
    if (part) out.parts[part] = (out.parts[part] || 0) + n;
    out.lastAt = Math.max(out.lastAt || 0, at);
    out.runs.push({ at, n, skipped, part, state });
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
    events.push(eventOf(at, 'verifier', failed ? 'verify-failed' : 'verify-passed', { items, failed }));
  }
  if (!latest && !ranAt) return { status: 'unknown', events };
  const old = latest && Array.isArray(latest.previousFailures) ? latest.previousFailures.length : 0;
  const c = (latest && latest.counts) || {};
  const status = exit && exit !== '0' && exit !== '1' ? 'crit' : (c.failed > 0 || old > 0) ? 'warn' : 'ok';
  const meta = [['上次核對', ranAt ? taipeiTime(ranAt) : '—'], ['這次新核', `${c.items || 0} 件（${c.passed || 0} 通過、${c.failed || 0} 不通過）`], ['之前沒過、待人工看', `${old} 件`]];
  return { status, lastAt: ranAt, failedOld: old, meta, events };
}

// ── Snapshot ───────────────────────────────────────────────────────────────────────────────────────────────────

function buildSnapshot({ now, consoleState, logLines, roster, platformWork, dot, verifier, claude, commanderActiveAt, reports = [], pending = [] }) {
  const nodes = [], links = [], events = [];
  // A Muse can have two tabs open on the same chat; either one being busy counts.
  const tabs = new Map();
  for (const t of ((consoleState && consoleState.tabs) || []).filter(x => x && /^muse-\d{1,2}$/.test(x.label))) {
    const had = tabs.get(t.label);
    tabs.set(t.label, !had ? t : { ...had, alive: had.alive || t.alive, cards: Math.max(had.cards || 0, t.cards || 0), stuckAllow: Math.max(had.stuckAllow || 0, t.stuckAllow || 0),
      undelivered: [...(had.undelivered || []), ...(t.undelivered || [])], state: tabBusy(had) ? had.state : t.state });
  }
  const usageBy = (consoleState && consoleState.usage) || {};
  const platforms = (roster && roster.platforms) || {};
  const muses = new Set([...tabs.keys(), ...Object.keys(usageBy).filter(k => /^muse-\d{1,2}$/.test(k))]);
  for (const p of Object.values(platforms)) for (const k of ['primary', 'standby']) if (typeof p[k] === 'string' && /^muse-\d{1,2}$/.test(p[k])) muses.add(p[k]);
  const act = consoleActivity(logLines, now);
  events.push(...act.events);
  // A line in the feed for every stuck reply, and for one that acknowledges or finishes the dispatch the commander gave
  // that Muse through the console (routine round reports are already there as listings).
  const replies = reports.filter(r => r && r.at && now - r.at <= DAY && r.at <= now + 60000 && muses.has(r.muse));
  for (const r of replies) {
    const task = (act.per[r.muse] || {}).task;
    if (r.kind === 'stuck' || ((r.kind === 'done' || r.kind === 'ack') && r.num && task && task.num === r.num)) events.push(eventOf(r.at, nodeId(r.muse), 'report-' + r.kind, { muse: r.muse, num: r.num }));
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
    for (const r of w.runs) events.push(eventOf(r.at, id, runKey(r), { label: r.part || label, n: r.n, primary: p.primary || null }));
  }

  for (const label of [...muses].sort(museOrder)) {
    const id = nodeId(label), tab = tabs.get(label), u = usageBy[label], a = act.per[label];
    const primaryOf = Object.entries(platforms).filter(([, p]) => p.primary === label).map(([k]) => k);
    const standbyOf = Object.entries(platforms).filter(([, p]) => p.standby === label).map(([k]) => k);
    const task = a && a.task;
    const role = [...primaryOf.map(k => `${PLATFORM_LABELS[k] || k} 主力`), ...standbyOf.map(k => `${PLATFORM_LABELS[k] || k} 備用`), ...(task ? [`派工 #${task.num}`] : [])].join('、') || '待命';
    const { usage, revive } = museUsage(u, now);
    const done = primaryOf.reduce((s, k) => s + ((platformWork[k] || {}).done24h || 0), 0);
    const last = Math.max(0, ...primaryOf.map(k => (platformWork[k] || {}).lastAt || 0)) || null;
    const perHour = a ? a.clicks1h + a.sends1h : 0;
    // Stuck while its newest reply says so and the commander has not answered since.
    const lastReply = replies.filter(r => r.muse === label).sort((x, y) => y.at - x.at)[0];
    const stuckReport = !!lastReply && lastReply.kind === 'stuck' && now - lastReply.at <= STUCK_MS && lastReply.at > ((a && a.lastCommand) || 0);
    nodes.push({ id, kind: 'agent', label, role, status: museStatus(tab, u, a, now, !primaryOf.length && standbyOf.length > 0 && !task, stuckReport), group: 'Muse',
      ...(usage ? { usage } : {}), ...(revive ? { revive } : {}), work: { done24h: done, active: tab ? tab.cards || 0 : null, unit: '件', lastAt: last }, comm: { perHour },
      meta: [['方案', u && typeof u.plan === 'string' && u.plan.length <= 20 ? u.plan : '—'],
        ...(task ? [['手上的派工', `#${task.num}（最後指示 ${taipeiStamp(task.at, now)}）`]] : []),
        ['待核准', `${awaitingApproval(pending, label)} 件`],
        ['總站替它按的批准卡（24h）', `${a ? a.clicks24h : 0} 張`],
        ['分頁被重新整理或重開（24h）', `${a ? a.reloads24h : 0} 次${a && a.idleReloads24h ? `，其中 ${a.idleReloads24h} 次只是閒著被誤判` : ''}`],
        ['用量讀取時間', u && ms(u.at) ? taipeiTime(ms(u.at)) : '—']] });
    links.push({ from: 'commander', to: id, kind: 'dispatch', perHour });
    for (const k of primaryOf) links.push({ from: id, to: platformIds[k], kind: 'assign', label: '主力' });
    for (const k of standbyOf) links.push({ from: id, to: platformIds[k], kind: 'standby', label: platforms[k].standbyReady ? '備用' : '備用（準備中）' });
  }

  // Dot: unlimited usage, works through pull requests.
  if (dot) {
    const queue = DOT_QUEUES[0];
    nodes.push({ id: 'dot', kind: 'agent', label: 'Dot', role: `${queue.label}（PR 進 QA 分支）`, status: dotStatus(dot.state), group: 'Dot',
      work: { done24h: dot.work.merged.length, active: dot.work.open.length, unit: '批', lastAt: dot.work.lastAt }, comm: { perHour: dot.work.merged.filter(p => now - ms(p.mergedAt) <= HOUR).length },
      meta: [['用量', '沒有上限'], ['待核准', `${awaitingApproval(pending, 'dot')} 件`], ['待審 PR', `${dot.work.open.length} 個`], ['24 小時合併', `${dot.work.merged.length} 批`]] });
    links.push({ from: 'commander', to: 'dot', kind: 'dispatch', perHour: dot.work.merged.filter(p => now - ms(p.mergedAt) <= HOUR).length });
    links.push({ from: 'dot', to: 'commander', kind: 'report', label: 'PR' });
    for (const p of dot.work.merged.slice(0, 12)) events.push(eventOf(ms(p.mergedAt), 'dot', 'dot-merged', { num: p.number, queue: queue.label }));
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

// Everything but the time it was read: any difference at all (the mirror's pending included).
const fingerprint = (snap, pending = []) => sha(JSON.stringify({ ...snap, asOf: 0, pending }));
// Only what the page shows as state: statuses, roles, who works where, the newest events, usage in 5 % steps, what the
// agents and platforms got done. Counters (a tool's clicks), rates, meta rows, the revive ring and tab reconnects (they
// come every few minutes and change nothing anyone acts on) are left out. What is pending counts: a new question, card
// or merge request goes out within minutes, and so does one being answered.
function stateFingerprint(snap, pending = []) {
  return sha(JSON.stringify({
    pending: pending.map(p => [p.at, p.node, p.kind, p.dispatch || null]),
    nodes: snap.nodes.map(n => [n.id, n.kind, n.label, n.role || '', n.status, n.group || '', n.usage ? Math.floor(n.usage.leftPct / 5) : null, n.work && n.kind !== 'tool' ? [n.work.done24h, n.work.active] : null]),
    links: snap.links.map(l => [l.from, l.to, l.kind, l.label || '']),
    events: snap.events.filter(e => e.kind !== 'reconnect').slice(0, 12).map(e => [e.at, e.node, e.kind]),
  }));
}

// Reads everything and builds the snapshot. `offline`: local files and the git refs already fetched only (no fetch,
// no gh), with Dot's pull requests and the Claude usage reading from what the last full run kept. Both ways read the
// same inputs when nothing changed, so they build the same state fingerprint.
async function readSnapshot({ now, claude, read, git, gh, workDir, offline }) {
  const consoleState = readJson(path.join(DIRS.console, 'state.json'), read);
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
  const snapshot = buildSnapshot({ now, consoleState, logLines, roster, platformWork, dot, verifier: verifierState(DIRS.verifier, now, read), claude, commanderActiveAt, reports: datedReports(ledger), pending });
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

module.exports = { DOT_QUEUES, PLATFORM_LABELS, RUN_SPLITS, MIRROR_BRANCH, MIN_GAP, HEARTBEAT, PENDING_MAX, CARD_WAIT, ACTS, EVENT_TEXT, describeEvent, consoleActivity, dispatchOf, reportOf, updateReports, datedReports,
  maskText, cleanLine, pendingKindOf, dispatchIn, updatePending, closeMergedRequests, pendingList, museStatus, dotStatus, museUsage, claudeUsage, runStamp, runCount, platformRuns, dotWork, verifierState, buildSnapshot, fingerprint, stateFingerprint, makeGit, collectAgents, checkAgents };

// `node agents.js --check`: prints CHANGED when the watcher should start a collection; prints nothing otherwise.
if (require.main === module && process.argv[2] === '--check') {
  checkAgents().then(r => { if (r.changed) process.stdout.write('CHANGED\n'); }, error => { process.stderr.write(`agents check failed: ${String(error && error.message || error).slice(0, 200)}\n`); process.exitCode = 2; });
}
