#!/usr/bin/env node
'use strict';
// 警示處理排程的工具（Hank 2026-11-13：「確保排程可以自主處理判斷所有的警示問題 如果需要人為介入就讓排程發一個警示把詳情打上去
// 讓我看到需要我怎麼幫忙 我全程只盯管理中樞 不會盯排程的每次結果 所以不要pending在排程的每個session中」）。
//
// Runs on the operator's Mac. Every subcommand goes through the existing deployment channel (`railway ssh` into the EClaw
// container, the same as the hub collector); the only other request is the 拾光AI雲端相簿 feedback read, with the hub's own
// key file. The alert schedule (a Claude run started by ~/.local/bin/aihankapps-hub-triage) may only use this tool to act,
// so everything it can do is listed here:
//
//   node triage.js pending            alerts the schedule has not judged yet, or whose judgement is due again (JSON)
//   node triage.js show <ID>          one alert in full (JSON)
//   node triage.js note <ID> --state auto|done --note "…"                 what the schedule decided
//   node triage.js note <ID> --state human --note "…" --ask "…" [--title "…"]   only Hank can clear it: say what he must do
//   node triage.js raise <slug> --title "…" --ask "…" --note "…" [--app <id>]   a problem no rule shows (ID human-<slug>)
//        [--owner hank|mac] whose job it is. Left out: a question or a request to Hank is his, anything else is the Mac's.
//        He already confirmed that ID and the ask or title differs: refused with ALREADY_ANSWERED and his answer; use a new
//        slug. --recur (automatic watchers): moves to <slug>-v2, -v3… by itself. --check: only asks whether the slug is free.
//   node triage.js resolve <ID> --note "…" [--recur]                     close a note (e.g. the problem is gone); --recur: its -v2, -v3… too
//   node triage.js notes [--all] [--full]   the schedule's notes: open and closed in the last 7 days (--all: every one; --full: with history)
//   node triage.js notes --refs        every note ever written, only its ID and state (was this ID used before?)
//   node triage.js acks               what Hank confirmed on the page, and the countermeasures (對策) he wrote
//   node triage.js kick <job>          restart one of this Mac's own hub jobs (collector, collector-hourly, report-watchdog)
//   node triage.js pull                read 拾光AI雲端相簿's App and LINE problem reports and import them (no model needed)
//   node triage.js decide              judge every due alert the mechanical rules can judge, without a model (2026-12-15)
//   node triage.js card                open board cards for EClaw/詐騙帝國/作品集內測 bug & feature reports (alert-cards.js)
//   node triage.js sync                write board card states back into the alerts' notes (only while a card is open)
//
// Output is one JSON line. Nothing here deletes data, deploys, pushes, sends messages or changes settings.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { runRailway, shellFor } = require('../aihankapps-gifts/lib/adapters/transport');
// The old runner on the Mac downloads only triage.js/TRIAGE.md/transport.js: a missing alert-cards.js must not
// break the old subcommands (退回第 1 點). decide/card/sync then report { skipped: 'no-alert-cards' }.
let cards = null;
try { cards = require('./alert-cards'); } catch (_error) { cards = null; }

const HUB = { project: 'Clawdbot', projectId: '844a6139-9b8f-43d6-a698-f97db1fa05c0', environment: 'production', service: 'eclaw' };
const HUB_APP_DIRS = ['/app/backend', '/app'];
const MAX_ARG_BYTES = 60 * 1024;
const HOUR = 3600000;
// When a judgement is looked at again: "auto" after 6 hours (is it still clearing by itself?), "human" after 12 hours
// (did Hank fix it? then the schedule closes it).
const RECHECK = { auto: 6 * HOUR, human: 12 * HOUR };
// The Wishlist listing schedules' own board already says what Hank must do; it is managed by those schedules.
// A fold of alerts Hank chose to stop being reminded of (以後略過類似警告) needs no judgement either.
// 「讓你知道」的是已經補好的事，滿 24 小時自己收起，不用再判斷（看板 #1337）。
const SKIP_TYPES = [/^attention-/, /^muted$/, /^fyi$/];
// Hank 2026-11-13: 「排程可以讀取我是否按了該狀態以及讀取對策」. A countermeasure he wrote beside 確認 is an instruction: it is
// pending, whatever the alert's type, until the schedule has written a note on that ID after it. One that nobody answered
// in two weeks is left alone.
const PLAN_DAYS = 14;
const TIMEHUT_FEEDBACK_URL = 'https://timehut.eclawbot.com/api/internal/feedback';
const TIMEHUT_KEY_FILE = path.join(os.homedir(), '.config', 'aihankapps-hub', 'timehut-stats-key');
// Worker restarts and image mounts stay with hub-heal.cjs (the Wishlist tools' hourly job), which already does them safely.
const JOBS = { collector: 'tw.aihankapps.hub-collector', 'collector-hourly': 'tw.aihankapps.hub-collector-hourly', 'report-watchdog': 'tw.aihankapps.report-watchdog' };

function out(value) { process.stdout.write(JSON.stringify(value) + '\n'); }
function fail(code, detail) { const error = new Error(code); error.code = code; if (detail) error.detail = detail; throw error; }
function flag(argv, name) { const i = argv.indexOf('--' + name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined; }

// Runs one of the hub's operator scripts inside the EClaw container; the request travels as one base64 argument.
function containerScript(script, request) {
    const arg = request === undefined ? '' : Buffer.from(JSON.stringify(request), 'utf8').toString('base64');
    if (arg.length > MAX_ARG_BYTES) fail('REQUEST_TOO_LARGE');
    const args = JSON.stringify(['scripts/' + script].concat(arg ? [arg] : []));
    return shellFor(`
const { spawnSync } = require('child_process');
const done = spawnSync(process.execPath, ${args}, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const line = (done.stdout || '').trim().split('\\n').pop() || (done.stderr || '').trim().split('\\n').pop() || '{}';
let value; try { value = JSON.parse(line); } catch (_error) { value = { success: false, error: 'SCRIPT_OUTPUT' }; }
console.log('GIFT_RESULT ' + JSON.stringify(value));
process.exitCode = value.success ? 0 : 1;
`.trim(), HUB_APP_DIRS);
}
function remote(script, request, { run = runRailway } = {}) {
    const result = run(HUB, containerScript(script, request), { timeoutMs: 240000 });
    // OUTPUT_TOO_LONG is ours to fix; HUB_NO_RESULT is the line or the server. Neither means "there is nothing".
    if (!result.value) fail(result.problem === 'OUTPUT_TOO_LONG' ? 'OUTPUT_TOO_LONG' : 'HUB_NO_RESULT', result.detail);
    if (!result.value.success) fail(result.value.error || 'SCRIPT_FAILED', result.value.detail);
    return result.value;
}

// The alerts as the hub shows them. Report text is cut so the answer stays small; `show` gives the whole alert.
function alerts(options) { return remote('aihankapps-hub-alerts.js', undefined, options); }

const planDue = (ack, triage) => !!(ack && ack.plan && !(triage && triage.at && ack.planAt && triage.at >= ack.planAt));
function due(alert, now) {
    // The hourly Timehut E2E owner handles these reviews and their comments.
    // General health triage must not close or overwrite that owner's ask.
    if (/^human-timehut-qa-review-/.test(alert.id || '')) return null;
    if (planDue(alert.ack, alert.triage)) return 'plan';
    if (SKIP_TYPES.some(re => re.test(alert.type))) return null;
    const t = alert.triage;
    if (!t) return 'new';
    if (t.state === 'done') return null;
    const wait = RECHECK[t.state];
    return wait && t.at && now - t.at > wait ? 'recheck-' + t.state : null;
}
function brief(alert, reason) {
    const cut = (s, n) => (typeof s === 'string' && s.length > n ? s.slice(0, n) + '…' : s || null);
    return { id: alert.id, reason, type: alert.type, severity: alert.severity, title: alert.title, detail: cut(alert.detail, 400), quote: cut(alert.quote, 800),
        app: alert.app || (alert.apps || [])[0] || null, since: alert.sinceTaipei || null, rule: alert.rule, condition: alert.condition, source: alert.source,
        basis: alert.basis, triage: alert.triage || null,
        // null = Hank has not pressed 確認; otherwise when he did, and the countermeasure he wrote with it (plan), if any
        ack: alert.ack ? { at: alert.ack.atTaipei || null, plan: alert.ack.plan || null, ...answered(alert.ack) } : null };
}
// He may answer with one letter: the question he saw and what the letter means travel with it (2026-12-29).
function answered(ack) { return ack.plan ? { ask: ack.ask || null, choice: ack.choice || null } : {}; }
function pending(answer, now = Date.now()) {
    const list = [];
    for (const a of answer.alerts) { const reason = due(a, now); if (reason) list.push(brief(a, reason)); }
    // A countermeasure whose alert has cleared since is still an instruction waiting for an answer.
    for (const k of answer.acks || []) {
        if (/^human-timehut-qa-review-/.test(k.id || '')) continue;
        if (!k.plan || k.active || k.answered || !(now - (k.planAt || 0) < PLAN_DAYS * 24 * HOUR)) continue;
        list.push({ id: k.id, reason: 'plan', cleared: true, type: String(k.id).split(/[.@]/)[0], title: k.title || null, detail: '這則警示已經解除，但 Hank 留了對策。',
            triage: k.triage || null, ack: { at: k.atTaipei || null, plan: k.plan, ...answered(k) } });
    }
    list.sort((a, b) => (b.reason === 'plan') - (a.reason === 'plan'));   // his instructions first
    return { computedAt: answer.computedAtTaipei, total: answer.alerts.length, pending: list.length, alerts: list };
}

function noteRequest(ref, argv, state) {
    const request = { action: 'set', ref, state: state || flag(argv, 'state'), note: flag(argv, 'note'), by: 'alert-schedule' };
    for (const key of ['ask', 'title', 'app']) if (flag(argv, key) !== undefined) request[key] = flag(argv, key);
    return request;
}

function readKey(file = TIMEHUT_KEY_FILE) {
    let stat;
    try { stat = fs.lstatSync(file); } catch (_error) { return null; }
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) return null;
    const key = fs.readFileSync(file, 'utf8').trim();
    return /^[A-Za-z0-9_-]{32,256}$/.test(key) ? key : null;
}
// A request that never got an answer: the error's class and, when the runtime gives one, the socket's code (ECONNRESET:
// the connection was cut on the way; ENOTFOUND: the name did not resolve). Nothing the server or the key could have
// written ends up in it. Read by the schedule's model, which once took "request failed (TypeError)" for a hub outage.
function wireFailure(error) {
    const code = error && error.cause && error.cause.code;
    return 'request failed (' + ((error && error.name) || 'error') + (typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,40}$/.test(code) ? ', ' + code : '') + ')';
}
// 拾光AI雲端相簿 1.0.119+: GET /api/internal/feedback (Bearer, the hub's key) → { schema: 1, app: [...], line: [...] }.
// An older server (404) simply has nothing to give yet.
async function pull({ fetchImpl = fetch, key = readKey(), now = Date.now(), options } = {}) {
    if (!key) return { pulled: false, reason: 'timehut key file missing or not chmod 600' };
    let res;
    try {
        res = await fetchImpl(TIMEHUT_FEEDBACK_URL + '?days=30', { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20000) });
    } catch (error) { return { pulled: false, reason: wireFailure(error), unreachable: 'timehut-server' }; }
    if (res.status === 404) return { pulled: false, reason: 'server has no feedback endpoint yet' };
    if (res.status !== 200) return { pulled: false, reason: 'HTTP ' + res.status };
    let body;
    try { body = await res.json(); } catch (_error) { return { pulled: false, reason: 'answer is not JSON' }; }
    if (!body || body.schema !== 1 || !Array.isArray(body.app) || !Array.isArray(body.line)) return { pulled: false, reason: 'unexpected answer' };
    const receipts = [];
    for (const [source, items] of [['timehut-app', body.app], ['timehut-line', body.line]]) {
        const feedback = items.slice(0, 200).map(i => ({ id: String(i.id), message: String(i.message || '').slice(0, 4000), createdAt: i.createdAt,
            ...(i.category ? { category: String(i.category) } : {}), ...(i.version ? { version: String(i.version) } : {}), ...(i.channel ? { channel: String(i.channel) } : {}),
            ...(i.reporter ? { reporter: String(i.reporter) } : {}), ...(typeof i.hasImage === 'boolean' ? { hasImage: i.hasImage } : {}) })).filter(i => i.message.trim());
        receipts.push(remote('aihankapps-hub-import.js', { schemaVersion: 1, source, collectedAt: now, feedback }, options));
    }
    return { pulled: true, receipts: receipts.map(r => ({ source: r.source, received: r.received, added: r.added })) };
}

function kick(name, { spawn = spawnSync } = {}) {
    if (!Object.prototype.hasOwnProperty.call(JOBS, name)) fail('UNKNOWN_JOB', Object.keys(JOBS).join(', '));
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    const r = spawn('launchctl', ['kickstart', 'gui/' + uid + '/' + JOBS[name]], { encoding: 'utf8', timeout: 20000 });
    if (r.status !== 0) fail('KICK_FAILED', String(r.stderr || '').trim().slice(-200));
    return { kicked: JOBS[name] };
}


// ---- decide: the mechanical rules, in code (評估 3.1 A 類) --------------------------------------------------------
// What TRIAGE.md can judge without reading a log or understanding a sentence is judged here, so the model is only
// woken for the rest. Returns null when the rule needs a model (or a board card), else the note to write.
function taipeiClock(now) {
    const d = new Date(now + 8 * 3600000), p = n => String(n).padStart(2, '0');
    return p(d.getUTCMonth() + 1) + '/' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
}
// Whose job an alert is. Hank, 2027-01-01, on 「worker 還沒恢復」: 「這個給Mac自己看」. A title that starts with 「Mac 處理：」 is
// not Hank's to answer (hub-data.js dutyOf): no 「需要你處理」, no phone push; the Mac's own watcher picks it up.
// Anything that does not say who owns it, and does not ask Hank something, belongs to the Mac.
const MAC_TITLE = 'Mac 處理：';
const OWNED_RE = /^\s*(?:需要你|正在處理中|(?:Mac|值班)\s*處理|已補上|讓你知道)/;
const ASKS_HANK_RE = /[？?]|要不要|可以嗎|回「|(?:^|[：:；;。\s／/])[A-DＡ-Ｄ][\s（(：:、.]|請\s*(?:你|選|回|確認|登入|重新登入|按|點|到|在|看|打開|開啟|挑|告訴|填|繳|申請|付|自己|刪|決定)|要你|由你|你(?:本人|決定|登入|按)/;
// Things only he can do, even when written as a plain statement (money, codes and keys, his approval, what cannot be undone).
const HANK_ONLY_RE = /驗證碼|簡訊碼|信用卡|付款|扣款|繳費|續訂|漲價|退款|(?:同意|核准|批准|決定|選好|確定)(?:了|以)?(?:之?後|才)|無法復原|不能復原|金鑰(?:被拒|過期|失效)|換[^。；]{0,6}金鑰|身分證|自拍|通行密鑰|passkey/i;
const NOT_HANK_RE = /^\s*(?:通常)?\s*(?:你|Hank)?\s*(?:不用|不必|不需要)|^\s*(?:請\s*)?Mac(?:\s|[：:])/;   // 只看開頭：題目中間提到「不用」還是在問他
function withOwner(request, owner) {
    if (request.state !== 'human' || !request.title) return request;
    if (owner !== undefined && owner !== 'hank' && owner !== 'mac') fail('OWNER', 'hank | mac');
    if (!owner && OWNED_RE.test(request.title)) return request;
    const ask = String(request.ask || ''), hank = owner ? owner === 'hank' : [ASKS_HANK_RE, HANK_ONLY_RE].some(re => re.test(ask + '\n' + request.title)) && !NOT_HANK_RE.test(ask);
    const title = owner || !hank ? request.title.replace(/^\s*(?:需要你處理|正在處理中|(?:Mac|值班)\s*處理中?|已補上|讓你知道)\s*[：:｜|]\s*/, '') : request.title;   // an explicit owner replaces whoever the title named
    return { ...request, title: (hank ? '' : MAC_TITLE) + title };
}
// 2027-01-01 搬家後：舊站只負責轉接，沒有新資料。改 DNS 直連舊站會讓人看到舊資料、把新資料寫錯地方。
const TIMEHUT_CHECK = '先看主機上的拾光和 Tunnel，再看舊站的轉接。不要改 DNS。';
const WORKER_AUTO_CODES = ['minimax_quota_exhausted', 'model_timeout', 'media_download_failed', 'model_bad_answer', 'heartbeat_or_poll_not_current', 'server_poll_failed'];
function decideRule(alert, reason, all = [], now = Date.now(), context = {}) {
    const type = String(alert.type || ''), id = String(alert.id || ''), basis = alert.basis || {};
    const at = taipeiClock(now);
    const auto = note => ({ state: 'auto', note });
    const done = note => ({ state: 'done', note });
    const human = (title, ask, note) => ({ state: 'human', title, ask, note });
    const mac = (title, ask, note) => human(MAC_TITLE + title, ask, note);   // 2027-01-01：維運的事歸 Mac，不推給 Hank
    // Hank's countermeasure on the listing board: the platform muse does it now, not the listing schedule.
    if (reason === 'plan') {
        if (/^attention-/.test(type)) {
            const plan = String((alert.ack && alert.ack.plan) || '').replace(/\s+/g, ' ').slice(0, 120);
            return auto('已讀到對策：' + plan + '。這是上架排程的警示，對策由總指揮轉給負責那個平台的 muse。');
        }
        return null;
    }
    // An unchanged human item due again: the alert is still here, so rewrite the same judgement to refresh the
    // recheck time instead of waking a model to say the same thing (評估 4.4 第 2 點).
    if (reason === 'recheck-human' && type === 'human') return null;   // confirm it is really still there: the model
    if (reason === 'recheck-human' && alert.triage && alert.triage.ask && alert.triage.note) {
        return human(String(alert.title || '').replace(/^(?:(?:需要你處理|正在處理中|Mac 處理中)\s*[：:｜|]\s*)+/, '') || '需要你處理', alert.triage.ask, alert.triage.note);
    }
    if (type.startsWith('feedback-')) {
        if (!cards) return null;
        if (type === 'feedback-eclaw-health') {
            // Real shape: fb-eclaw-health-e<N>@<YYYYMMDD>, a new ID every Taipei day, since = latest report in
            // 24h. "Still there tomorrow" can only be seen in yesterday's note for the same entity (退回第 9 點).
            const m = id.match(/^fb-eclaw-health-(e\d+)@(\d{4})(\d{2})(\d{2})$/);
            if (!m || !Array.isArray(context.notes)) return null;   // cannot check yesterday: the model judges
            const prev = new Date(Date.UTC(+m[2], +m[3] - 1, +m[4]) - 24 * HOUR);
            const prevId = 'fb-eclaw-health-' + m[1] + '@' + prev.getUTCFullYear()
                + String(prev.getUTCMonth() + 1).padStart(2, '0') + String(prev.getUTCDate()).padStart(2, '0');
            const yesterday = context.notes.some(n => n && (n.ref === prevId || n.id === prevId))
                || all.some(other => other.id === prevId);
            return yesterday
                ? mac('EClaw 被動健康檢查連續失敗', '實體 #' + m[1].slice(1) + ' 的 bot 通道已經連續兩天自我修復失敗，查是哪個 bridge 掛掉（callback 失效），或把這個實體停用。', '被動健康檢查昨天（' + prevId + '）和今天都有，自我修復沒有成功。')
                : auto('EClaw 被動健康檢查會繼續自我修復，明天還在的話交 Mac 處理。（' + at + '）');
        }
        const kind = cards.classifyFeedback(alert);
        if (kind === 'empty') return done('空白、亂碼或明顯測試的回報，沒有可以處理的內容。（' + at + ' 規則判斷）');
        if (kind === 'low-rating') return done('沒有文字的低分評價，沒有可以處理的內容。（' + at + ' 規則判斷）');
        // Might be account/payment/personal-data in other words: no card, no duplicate closing, the model
        // reads it — the original route (三審第 1 點). Before the dup check on purpose.
        if (kind === 'maybe-sensitive') return null;
        // Only an earlier report of the same type and app counts as the original, so a pair never closes
        // each other and one of the group always stays (退回第 3 點; 內測共用 type，看 app，三審第 5 點).
        const sinceOf = a => a.since || (a.basis && a.basis.receivedAt) || 0;
        const dup = all.find(other => other.id !== id && other.type === type
            && String(other.app || '') === String(alert.app || '') && other.quote && alert.quote
            && other.quote.trim() === alert.quote.trim() && !(other.triage && other.triage.state === 'done')
            && (sinceOf(other) < sinceOf(alert) || (sinceOf(other) === sinceOf(alert) && String(other.id) < id)));
        // Only the ID's last 8 characters: a full 詐騙帝國 UUID trips the hub's NOTE_SENSITIVE check.
        if (dup && kind !== 'sensitive') return done('跟另一則還沒結案的回報重複（…' + String(dup.id).slice(-8) + '），在那一則處理就好。');
        if (kind === 'sensitive') {
            return human('問題回饋：帳號／付款／個資類', '這是帳號、付款、個資或刪除資料類的回報，要由你決定怎麼處理，排程不回覆使用者。', '收到一則帳號／付款／個資類回報（' + at + '），照規則直接交給你，不開看板卡。');
        }
        if (kind === 'bug' || kind === 'feature') {
            if (cards.cardEligible(alert) && reason === 'new') return null;   // the card step takes it
            // A card is already open for this alert: refresh the same auto note, do not re-judge it human
            // at the 6-hour recheck (退回第 8 點). No cache record, or cards-off: the original route.
            const entry = context.cardsCache && context.cardsCache[cards.dedupeKey(id)];
            if (reason !== 'new' && entry && entry.taskId && !cards.TERMINAL_STATUSES.includes(entry.status) && !context.cardsOff) {
                const note = alert.triage && String(alert.triage.note || '').includes('看板 #' + entry.taskId)
                    ? alert.triage.note : '已開看板 #' + entry.taskId + ' 交給 muse 調查，結果會寫回這裡。';
                return auto(note);
            }
            const what = kind === 'bug' ? 'APP 的錯誤' : '功能建議';
            return (kind === 'bug' ? mac : human)('問題回饋：' + what, kind === 'bug' ? '這是 APP 的錯誤，開看板卡派人修正、發新版。' : '使用者建議新功能，要不要做由你決定。',
                '規則判為「' + what + '」' + (cards.safeField(basis.version, 32) ? '，回報版本 ' + cards.safeField(basis.version, 32) : '') + '（' + at + '）。');
        }
        return null;
    }
    if (/^worker-(off|bad)-/.test(type)) {
        const code = (id.split('.')[1] || '').split('@')[0];
        if (code === 'worker_auth_problem') return human('worker 金鑰或登入被拒', '這個 worker 的金鑰或登入被拒，要重新設定。', type + ' 從 ' + taipeiClock(alert.since || now) + ' 起是 worker_auth_problem。');
        if (WORKER_AUTO_CODES.includes(code)) {
            return reason === 'recheck-auto' ? null   // still there after 6 hours: the model reads it
                : auto('這個 worker 會自己重試（' + code + '），不用處理。（' + at + '）');
        }
        if (/^worker-off-/.test(type)) {
            return reason === 'recheck-auto'
                ? mac('worker 還沒恢復', '這個 worker 從 ' + taipeiClock(alert.since || now) + ' 起停著，hub-heal 重啟後還沒恢復，查是哪裡卡住。', '重看時 ' + type + ' 還在（' + at + '）。')
                : auto('hub-heal 會在下一個整點後重啟這個 worker。（' + at + '）');
        }
        return null;
    }
    if (/^collector-stale-feedback-/.test(type)) return null;   // read the triage log first: the model (TRIAGE.md)
    if (type === 'collector-stale-railway' || /^collector-stale-/.test(type) || type === 'store-stale') {
        if (reason === 'recheck-auto') return null;   // read the log first: that is the model's job
        const job = type === 'collector-stale-railway' ? 'collector-hourly' : type === 'store-stale' ? 'report-watchdog' : 'collector';
        return { state: 'auto', kick: job, note: '已重新執行 ' + job + '，下次檢查會確認。（' + at + '）' };
    }
    if (type === 'ops-stale' || type === 'ops-down' || /^src-/.test(type)) {
        return reason === 'recheck-auto'
            ? mac('營運數據來源還沒恢復', type + ' 從 ' + taipeiClock(alert.since || now) + ' 起還沒恢復，查是哪個來源壞了。', '重看時 ' + type + ' 還在（' + at + '）。')
            : auto('多半是暫時性的，下次檢查再確認。（' + at + '）');
    }
    if (type === 'host-line') return auto('主機往外的線路問題，不是服務壞了；線路好了會自動消失，超過 30 分鐘 Mac 會另外發警示。（' + at + '）');
    if (/^svc-down-/.test(type)) {
        // since is the latest check, not when it went down, so the 30-minute test alone never escalates:
        // a recheck means it has already waited 6 hours (退回第 4 點).
        const since = alert.since || now;
        if (type === 'svc-down-timehut-public') {
            // Both down is the same incident at any recheck (TRIAGE.md 明寫可以一直 auto): the server alert
            // itself escalates to human, so this one must not claim the server is fine (三審第 4 點).
            const serverDown = all.some(other => other.type === 'svc-down-timehut');
            if (serverDown) return auto('和 svc-down-timehut 同一件事，伺服器恢復後會一起解除。');
            if (reason !== 'recheck-auto' && now - since < 30 * 60000) return auto('這個服務剛沒有回應（' + taipeiClock(since) + ' 起），先等下次檢查。（' + at + '）');
            return mac('拾光新網址沒有回應', '拾光新網址從 ' + taipeiClock(since) + ' 起沒有回應：App 和網站會打不開。' + TIMEHUT_CHECK, '新網址沒有回應（' + at + '）。');
        }
        if (reason !== 'recheck-auto' && now - since < 30 * 60000) return auto('這個服務剛沒有回應（' + taipeiClock(since) + ' 起），先等下次檢查。（' + at + '）');
        return mac('後台服務沒有回應', type.replace(/^svc-down-/, '') + ' 從 ' + taipeiClock(since) + ' 起沒有回應，' + (type === 'svc-down-timehut' ? TIMEHUT_CHECK : '查那段時間的紀錄並恢復。'), type + ' 超過 30 分鐘沒有回應（' + at + '）。');
    }
    if (/^deploy-/.test(type)) {
        const title = String(alert.title || '').slice(0, 80), why = String(alert.detail || '').slice(0, 600);
        return mac('服務沒有在跑', (title || '有服務沒有在跑') + '。' + (why || '查不到：這則警示沒有附原因。'), type + '（' + at + '）' + (title ? '：' + title : '') + '。');
    }
    if (/^space-/.test(type)) {
        const pct = typeof basis.percent === 'number' ? basis.percent
            : typeof basis.ratio === 'number' ? basis.ratio * 100
            : Number((String(alert.detail || '').match(/(\d+(?:\.\d+)?)\s*%/) || [])[1]);
        if (!Number.isFinite(pct)) return null;
        return pct >= 90
            ? mac('空間快用完', '空間已用 ' + Math.round(pct) + '%。先清掉可以重做的檔；清不出來，再另外問 Hank 要不要加空間，寫清楚加多少、每月多少錢。', type + ' 已用 ' + Math.round(pct) + '%（' + at + '）。')
            : auto('還有空間（已用 ' + Math.round(pct) + '%）；到 90% 交 Mac 處理。（' + at + '）');
    }
    if (type === 'listing-rate' || type === 'chat-pending') {
        return reason === 'new' ? auto('由各自的排程處理，不用另外處理。（' + at + '）') : null;
    }
    if (/^th-refused-/.test(type) && id.includes('.FILE_TOO_LARGE')) {
        // Real basis: today/week counts and recentCodes [{code, kind, count7d, lastAt}] (last 2 hours).
        // Another stuck code in the same alert is not this rule's to judge (退回第 9 點).
        const recentCodes = Array.isArray(basis.recentCodes) ? basis.recentCodes : [];
        if (recentCodes.some(c => c && c.kind === 'stuck' && c.code !== 'FILE_TOO_LARGE')) return null;
        const ftl = recentCodes.find(c => c && c.code === 'FILE_TOO_LARGE');
        // count7d is a 7-day count, not 2 hours: only today's count trips the threshold (三審第 6 點).
        if ((basis.today || 0) >= 10) {
            const week = ftl && typeof ftl.count7d === 'number' ? ftl.count7d : basis.week;
            return mac('拾光上傳一直被拒', '同一位用戶今天被拒 ' + basis.today + ' 次' + (typeof week === 'number' ? '（7 天內 ' + week + ' 次）' : '') + '，App 可能一直重送，查原因。', '檔案超過上限被拒的次數異常多（' + at + '）。');
        }
        return auto('檔案超過上限（影片 1 GB、照片 200 MB），依 Hank 12/01 的決定不放寬；新版 App 選檔時就會提示。');
    }
    if (type === 'sm-report-severe') {
        return human('浪浪地圖：嚴重檢舉', '請到中樞浪浪地圖頁的「照片審核」→「檢舉」看這幾件，決定移除內容或停權；這類檢舉 App Store 要求要及時處理。', '浪浪地圖有嚴重檢舉待處理（' + at + '）。');
    }
    if (['sm-report', 'sm-photo-rejected', 'sm-heavy', 'sm-duplicates'].includes(type)) {
        const extra = type === 'sm-report' ? '在中樞浪浪地圖頁的「照片審核」→「檢舉」處理。'
            : type === 'sm-photo-rejected' ? '自動審核讀不了的照片不一定有問題，在中樞浪浪地圖頁的「照片審核」→「沒通過」查看，判錯的在刪除前（判定 7 天後）改成通過。' : '';
        return done('已列在今天的中樞管理回報總整理信；排程不能審核內容。明天的新讀數會是新的通知。' + extra);
    }
    if (type === 'sm-photo-backlog') {
        return reason === 'recheck-auto'
            ? mac('浪浪地圖照片沒有審核結果', '浪浪地圖有照片超過一天沒有自動審核結果，自動審核可能卡住；可以先在中樞浪浪地圖頁的「照片審核」→「待審」人工審，同時查審核 worker。', '重看時照片審核積壓還在（' + at + '）。')
            : auto('自動照片審核會繼續處理，明天的讀數還有就交 Mac 查。（' + at + '）');
    }
    if (/^rating-/.test(type)) {
        return auto('評分是累積結果，排程沒辦法改變；有新的一星評論時會再提出。（' + at + '）');
    }
    return null;
}

function writeNote(ref, decision, options) {
    const request = { action: 'set', ref, state: decision.state, note: decision.note, by: 'alert-schedule' };
    if (decision.ask) request.ask = decision.ask;
    if (decision.title) request.title = decision.title;
    return remote('aihankapps-hub-note.js', request, options);
}

function decide(answer, now = Date.now(), options = {}) {
    if (!cards) return { decided: 0, left: 0, decisions: [], remaining: [], skipped: 'no-alert-cards' };
    if (decideOff(options)) return { decided: 0, left: 0, decisions: [], remaining: [], skipped: 'decide-off' };
    const context = { cardsCache: readCardsCache(options), cardsOff: cardsOff(options), notes: options.notes };
    // The health rule needs yesterday's notes; fetch them once, only when such an alert is due.
    if (!Array.isArray(context.notes) && answer.alerts.some(a => a.type === 'feedback-eclaw-health' && due(a, now))) {
        try { context.notes = remote('aihankapps-hub-note.js', { action: 'list', all: true }, options).notes || []; }
        catch (_error) { context.notes = undefined; }   // cannot check: health returns null for the model
    }
    const decided = [], left = [];
    for (const alert of answer.alerts) {
        const reason = due(alert, now);
        if (!reason) continue;
        const decision = decideRule(alert, reason, answer.alerts, now, context);
        if (!decision) { left.push({ id: alert.id, reason }); continue; }
        try {
            if (decision.kick) kick(decision.kick, options);
            writeNote(alert.id, decision, options);
            decided.push({ id: alert.id, state: decision.state });
        } catch (error) {
            left.push({ id: alert.id, reason, error: error.code || 'DECIDE_FAILED' });
        }
    }
    return { decided: decided.length, left: left.length, decisions: decided, remaining: left };
}

// ---- card + sync: the board side ---------------------------------------------------------------------------------
const BOARD_TASKS_URL = 'https://eclawbot.com/api/aihankapps/hub/tasks';
function stateDir(options = {}) {
    return options.stateDir || process.env.AIHANKAPPS_TRIAGE_STATE_DIR
        || path.join(os.homedir(), '.local', 'share', 'aihankapps-hub-triage', 'state');
}
function cardsOff(options = {}) {
    try { return fs.existsSync(path.join(stateDir(options), 'cards-off')); } catch (_error) { return false; }
}
// Emergency stop for the rules alone (退回第 14 點): cards-off stops card+sync, decide-off stops decide.
function decideOff(options = {}) {
    try { return fs.existsSync(path.join(stateDir(options), 'decide-off')); } catch (_error) { return false; }
}
function readCardsCache(options = {}) {
    try {
        const value = JSON.parse(fs.readFileSync(path.join(stateDir(options), 'cards.json'), 'utf8'));
        return value && typeof value === 'object' ? value : {};
    } catch (_error) { return {}; }
}
function writeCardsCache(cache, options = {}) {
    const dir = stateDir(options);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'cards.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify(cache, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
}
// The console passcode lives in this Mac's keychain (tw.aihankapps.hub.console); a chmod-600 file is the fallback.
// It is never printed, logged or put in a card.
function readConsolePasscode({ spawn = spawnSync, file } = {}) {
    try {
        const r = spawn('/usr/bin/security', ['find-generic-password', '-a', 'console', '-s', 'tw.aihankapps.hub.console', '-w'], { encoding: 'utf8', timeout: 20000 });
        const value = String((r && r.stdout) || '').trim();
        if (r && r.status === 0 && value && !/\s/.test(value)) return value;
    } catch (_error) { /* fall through to the file */ }
    const passcodeFile = file || process.env.AIHANKAPPS_HUB_CONSOLE_PASSCODE_FILE
        || path.join(os.homedir(), '.config', 'aihankapps-hub', 'console-passcode');
    let stat;
    try { stat = fs.lstatSync(passcodeFile); } catch (_error) { return null; }
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) return null;
    const value = fs.readFileSync(passcodeFile, 'utf8').trim();
    return value && !/\s/.test(value) && value.length <= 256 ? value : null;
}
async function boardFetch(method, suffix, body, { fetchImpl = fetch, passcode, boardBase = BOARD_TASKS_URL } = {}) {
    const res = await fetchImpl(boardBase + suffix, {
        method, headers: { Authorization: 'Bearer ' + passcode, 'Content-Type': 'application/json', Accept: 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error', signal: AbortSignal.timeout(30000),
    });
    let json = null;
    try { json = await res.json(); } catch (_error) { json = null; }
    return { status: res.status, json };
}

async function card(answer, now = Date.now(), options = {}) {
    if (!cards) return { cards: 0, skipped: 'no-alert-cards', created: [], remaining: [] };
    if (cardsOff(options)) return { cards: 0, skipped: 'cards-off', created: [], remaining: [] };
    const eligible = answer.alerts.filter(a => due(a, now) === 'new' && cards.cardEligible(a));
    if (!eligible.length) return { cards: 0, created: [], remaining: [] };
    const passcode = options.passcode || readConsolePasscode(options);
    if (!passcode) return { cards: 0, reason: 'no-console-passcode', created: [], remaining: eligible.map(a => a.id) };
    let list;
    try { list = await boardFetch('GET', '', undefined, { ...options, passcode }); }
    catch (_error) { return { cards: 0, reason: 'board-unreadable', created: [], remaining: eligible.map(a => a.id) }; }
    if (list.status !== 200 || !list.json || !Array.isArray(list.json.tasks)) {
        return { cards: 0, reason: 'board-unreadable', created: [], remaining: eligible.map(a => a.id) };
    }
    const plan = cards.planCards(eligible, list.json.tasks, now);
    const cache = readCardsCache(options);
    const created = [], remaining = [];
    const fallbackHuman = (alert, why) => writeNote(alert.id, {
        state: 'human', title: cards.classifyFeedback(alert) === 'feature' ? '問題回饋：功能建議' : MAC_TITLE + '問題回饋：APP 錯誤',
        ask: why, note: '規則判為問題回饋（' + taipeiClock(now) + '），這次沒有開看板卡。',
    }, options);
    for (const skip of plan.skipped) {
        const alert = eligible.find(a => a.id === skip.id);
        try {
            if (skip.reason === 'duplicate' && skip.taskId) {
                // The card exists but its create response may have been lost: record it so sync reads it back.
                if (!cache[cards.dedupeKey(alert.id)]) {
                    cache[cards.dedupeKey(alert.id)] = { taskId: skip.taskId, alertId: alert.id, createdAt: now, status: 'open' };
                    try { writeCardsCache(cache, options); } catch (_error) { /* sync can still adopt it from the board */ }
                }
                if (!(alert.triage && String(alert.triage.note || '').includes('看板 #' + skip.taskId))) {
                    writeNote(alert.id, { state: 'auto', note: '已開看板 #' + skip.taskId + ' 交給 muse 調查，結果會寫回這裡。' }, options);
                }
            } else if (skip.reason === 'open-cap' || skip.reason === 'daily-cap') {
                fallbackHuman(alert, '警示卡已達上限（同時 2 張、每天 4 張），請把這則通知 ID 貼給 Claude 開工，或等卡片結案。');
            } else remaining.push(skip.id);
        } catch (_error) { remaining.push(skip.id); }
    }
    for (const { alert, card: body } of plan.create) {
        let res;
        try { res = await boardFetch('POST', '', body, { ...options, passcode }); }
        catch (_error) { remaining.push(alert.id); continue; }   // one network error must not lose the rest
        if ((res.status === 200 || res.status === 201) && res.json && res.json.task && res.json.task.id) {
            const taskId = res.json.task.id;
            cache[cards.dedupeKey(alert.id)] = { taskId, alertId: alert.id, createdAt: now, status: 'open' };
            // Persist before the note: if the note write fails, sync still knows this card (退回第 11 點).
            try { writeCardsCache(cache, options); } catch (_error) { /* the note below still names the card */ }
            created.push({ id: alert.id, taskId });
            try { writeNote(alert.id, { state: 'auto', note: '已開看板 #' + taskId + ' 交給 muse 調查，結果會寫回這裡。' }, options); }
            catch (_error) { remaining.push(alert.id); }
        } else if (res.status === 400 && res.json && res.json.error === 'TASK_SECRET') {
            // The board refused the text: do not open a card, go the original route.
            try { fallbackHuman(alert, '這則回饋的內容過不了看板的安全檢查，沒有開卡，請把通知 ID 貼給 Claude 開工。'); }
            catch (_error) { remaining.push(alert.id); }
        } else remaining.push(alert.id);
    }
    return { cards: created.length, created, remaining };
}

async function sync(now = Date.now(), options = {}) {
    if (!cards) return { synced: 0, skipped: 'no-alert-cards', actions: [] };
    if (cardsOff(options)) return { synced: 0, skipped: 'cards-off', actions: [] };
    const cache = readCardsCache(options);
    const openEntries = Object.entries(cache).filter(([, v]) => v && !cards.TERMINAL_STATUSES.includes(v.status));
    if (!openEntries.length) return { synced: 0, reason: 'no-open-cards', actions: [] };   // the board is only read while a card is open
    const passcode = options.passcode || readConsolePasscode(options);
    if (!passcode) return { synced: 0, reason: 'no-console-passcode', actions: [] };
    let list;   // full=1: a finished card's result is read from its evidence, which the plain list leaves out
    try { list = await boardFetch('GET', '?full=1', undefined, { ...options, passcode }); }
    catch (_error) { return { synced: 0, reason: 'board-unreadable', actions: [] }; }
    if (list.status !== 200 || !list.json || !Array.isArray(list.json.tasks)) return { synced: 0, reason: 'board-unreadable', actions: [] };
    const answer = alerts(options);
    const byId = new Map(answer.alerts.map(a => [a.id, a]));
    const actions = [];
    const seenKeys = new Set();
    // The card's own words can trip the hub's NOTE_SENSITIVE check (a file path over 40 characters does):
    // retry once in the same round with a fixed sentence that carries no card text (三審第 3 點).
    const fixedDecision = (task, decision) => {
        const n = task.id;
        if (task.status === 'blocked' && decision.state === 'human') {
            return { ...decision, ask: 'muse 在看板 #' + n + ' 卡住，需要你處理，原因在看板 #' + n + '。' };
        }
        if (decision.state === 'done') return { ...decision, note: '對策：看板 #' + n + ' 調查完成，結論在看板 #' + n + ' 的證據欄。' };
        if (decision.state === 'human') {
            return { ...decision, ask: '看板 #' + n + ' 調查後建議由你處理，內容在看板 #' + n + ' 的證據欄。', note: '看板 #' + n + ' 調查完成，建議由你處理。' };
        }
        return { ...decision, note: '看板 #' + n + ' 調查完成，會自己恢復或已在處理；內容在看板 #' + n + ' 的證據欄。' };
    };
    for (const task of list.json.tasks.filter(cards.isAlertCard)) {
        const key = cards.cardKeyOf(task);
        let entry = cache[key];
        // With a cache record, only that card counts; a second card with the same key must not overwrite it.
        if (entry && entry.taskId && entry.taskId !== task.id) continue;
        if (!entry && seenKeys.has(key)) continue;
        seenKeys.add(key);
        const alert = (entry && byId.get(entry.alertId)) || answer.alerts.find(a => cards.dedupeKey(a.id) === key) || null;
        // Adopt a card the cache lost, as non-terminal until its write-back is settled (三審第 3 點).
        if (!entry && alert) entry = cache[key] = { taskId: task.id, alertId: alert.id, status: 'open' };
        // The alert is gone from the current list (someone closed it): never write it back (退回第 7 點).
        if (!alert) { if (entry) entry.status = task.status; continue; }
        const decision = cards.syncDecision(task, alert, now);
        // entry.status only becomes the board's status once the write-back succeeded, or this round
        // plainly needs no write. A failed terminal write keeps the old status, so the next round
        // reads the board and tries again instead of stopping forever (三審第 3 點).
        if (decision.action === 'none') { if (entry) entry.status = task.status; continue; }
        // The same card state is written back once, however many rounds sync runs.
        const signature = task.status + '|' + decision.state + '|' + decision.note;
        if (entry && entry.synced === signature) { entry.status = task.status; continue; }
        if (alert.triage && alert.triage.state === decision.state && alert.triage.note === decision.note) {
            if (entry) { entry.synced = signature; entry.status = task.status; }
            continue;
        }
        try {
            try {
                writeNote(alert.id, decision, options);
            } catch (error) {
                if (!error || error.code !== 'NOTE_SENSITIVE') throw error;
                writeNote(alert.id, fixedDecision(task, decision), options);
            }
            if (entry) { entry.synced = signature; entry.status = task.status; entry.taskId = task.id; }
            actions.push({ taskId: task.id, alertId: alert.id, action: decision.action, state: decision.state });
        } catch (error) {
            actions.push({ taskId: task.id, alertId: alert.id, action: 'error', error: error.code || 'SYNC_FAILED' });
        }
    }
    writeCardsCache(cache, options);
    return { synced: actions.filter(a => a.action !== 'error').length, actions };
}

// The server checks, writes and reads back in one go (backend/aihankapps-hub-raise.js, 2026-12-31): this file reaches the Mac
// minutes before a deploy finishes, so a server that does not know the action yet is asked the old way.
function withOld(ask, old) {
    try { return ask(); } catch (error) { if (error.code !== 'NOTE_ACTION') throw error; return old(); }
}
function raise(slug, argv, options) {
    const request = withOwner(noteRequest('human-' + slug, argv, 'human'), flag(argv, 'owner')), check = argv.includes('--check');
    return withOld(
        () => remote('aihankapps-hub-note.js', { ...request, action: 'raise', ...(argv.includes('--recur') ? { recur: true } : {}), ...(check ? { check: true } : {}) }, options),
        () => (check ? { ref: request.ref, ok: true, unchecked: true } : { ...remote('aihankapps-hub-note.js', request, options), unchecked: true }));
}

async function main(argv = process.argv.slice(2), options = {}) {
    const [command, target] = argv;
    switch (command) {
        case 'pending': return pending(alerts(options));
        case 'show': {
            const answer = alerts(options), a = answer.alerts.find(x => x.id === target) || answer.alerts.find(x => x.type === String(target || '').split(/[.@]/)[0]);
            if (!a) fail('NO_SUCH_ALERT');
            return { alert: a };
        }
        case 'note': {
            if (!target) fail('ID_REQUIRED');
            // 用 note 問 Hank 跟 raise 一樣，也要檢查
            if (target.startsWith('human-') && flag(argv, 'state') === 'human') return raise(target.slice('human-'.length), argv, options);
            return remote('aihankapps-hub-note.js', withOwner(noteRequest(target, argv), flag(argv, 'owner')), options);
        }
        case 'raise': {
            if (!target || !/^[a-z0-9][a-z0-9-]{1,60}$/.test(target)) fail('SLUG_REQUIRED');
            return raise(target, argv, options);
        }
        case 'resolve': {
            if (!target) fail('ID_REQUIRED');
            const request = noteRequest(target, argv, 'done');
            if (!argv.includes('--recur')) return remote('aihankapps-hub-note.js', request, options);
            return withOld(() => remote('aihankapps-hub-note.js', { ...request, action: 'resolve' }, options), () => remote('aihankapps-hub-note.js', request, options));
        }
        case 'acks': return { acks: alerts(options).acks || [] };
        case 'notes': return remote('aihankapps-hub-note.js', { action: 'list', ...Object.fromEntries(['all', 'full', 'refs'].filter(name => argv.includes('--' + name)).map(name => [name, true])) }, options);
        case 'kick': return kick(target, options);
        case 'pull': return pull(options);
        case 'decide': return decide(alerts(options), Date.now(), options);
        case 'card': return card(alerts(options), Date.now(), options);
        case 'sync': return sync(Date.now(), options);
        default: fail('USAGE', 'pending | show <ID> | note <ID> --state … --note … [--ask …] | raise <slug> … | resolve <ID> --note … | notes | acks | kick <job> | pull | decide | card | sync');
    }
}

if (require.main === module) {
    main().then(value => out({ success: true, ...value })).catch(error => {
        out({ success: false, error: /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'TRIAGE_FAILED', ...(error.detail ? { detail: String(error.detail).slice(-400) } : {}) });
        process.exitCode = 1;
    });
}

module.exports = { HUB, JOBS, RECHECK, PLAN_DAYS, TIMEHUT_FEEDBACK_URL, BOARD_TASKS_URL, containerScript, due, brief, pending, noteRequest, RAISE_CHECK: true, wireFailure, pull, kick, decideRule, withOwner, decide, card, sync, cardsOff, decideOff, readConsolePasscode, main };
