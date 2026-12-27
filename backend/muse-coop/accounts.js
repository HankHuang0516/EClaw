'use strict';
// Muse 共好圈：社員 ↔ 平台帳號 對照，和每一則回饋給點前的核對紀錄（規章 v13，2026-12-25）。
//
// 一則合格回饋 +3 點＝作品底下留言，加上回社團附截圖回報。給點前要核對：
//   1. 截圖看得到作品、帳號、留言。
//   2. 點進作品連結，找得到同一個帳號、同一段文字的留言（空格、換行、表情符號不算不同）。
//      留言被平台藏起來、或作品不能留言時，改看截圖（method=screenshot，要寫是哪一種）。
//   3. 帳號是這位社員登記的。第一次用就登記；已經登記給別人的不給點。
//   4. 不是自己的作品、同一人同一篇一次、一天最多 10 則、同一張截圖只能用一次。
// 留言寫得好不好不是給點條件。
//
// 帳號、留言原文、截圖指紋只放這兩張表，不進 muse_coop_state / world，所以公開總榜拿不到。
// 舊名改名後那一列留著（status=renamed），主鍵還在，別人登記不了。

const PLATFORMS = Object.freeze({ threads: 'Threads', ig: 'Instagram', fb: 'Facebook', youtube: 'YouTube', tiktok: 'TikTok', other: '其他' });
const PLATFORM_ALIAS = Object.freeze({ instagram: 'ig', facebook: 'fb', '臉書': 'fb', yt: 'youtube', '抖音': 'tiktok', '其他': 'other', '脆': 'threads' });
const STATUS_TEXT = Object.freeze({ active: '使用中', disabled: '停用', renamed: '已改名' });
const METHODS = Object.freeze({ link: '點進連結看到', screenshot: '看截圖替代' });
const EXCEPTIONS = Object.freeze({ comment_hidden: '留言被平台藏起來', comments_closed: '作品不能留言' });
const DAILY_LIMIT = 10;
const DAILY_SUBMISSIONS = 2; // 每位社員一天最多幾篇投稿（主辦人投稿不算）

const SCHEMA = `
CREATE TABLE IF NOT EXISTS muse_coop_accounts(env text NOT NULL, platform text NOT NULL CHECK(platform IN ('threads','ig','fb','youtube','tiktok','other')), account text NOT NULL CHECK(account<>''), member_id text NOT NULL, status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled','renamed')), renamed_to text, first_registered_at timestamptz NOT NULL DEFAULT now(), basis text NOT NULL, registered_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by text NOT NULL, CONSTRAINT muse_coop_accounts_one_member PRIMARY KEY(env,platform,account));
CREATE INDEX IF NOT EXISTS muse_coop_accounts_member ON muse_coop_accounts(env,member_id);
CREATE TABLE IF NOT EXISTS muse_coop_feedback_checks(env text NOT NULL, comment_id text NOT NULL, work_id text NOT NULL, member_id text NOT NULL, platform text NOT NULL, account text NOT NULL, comment_text text NOT NULL, screenshot_sha256 text NOT NULL CHECK(screenshot_sha256 ~ '^[0-9a-f]{64}$'), method text NOT NULL CHECK(method IN ('link','screenshot')), exception text CHECK(exception IN ('comment_hidden','comments_closed')), source_url text NOT NULL, occurred_at timestamptz NOT NULL, checked_by text NOT NULL, checked_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(env,comment_id), CONSTRAINT muse_coop_checks_once_per_work UNIQUE(env,member_id,work_id), CONSTRAINT muse_coop_checks_screenshot_once UNIQUE(env,screenshot_sha256), CONSTRAINT muse_coop_checks_account FOREIGN KEY(env,platform,account) REFERENCES muse_coop_accounts(env,platform,account), CHECK((method='screenshot')=(exception IS NOT NULL)));`;

const MESSAGES = Object.freeze({
  evidence_incomplete: '還不能給點，少了東西。只在社團留言是 0 點。',
  platform_invalid: '平台只能填 threads、ig、fb、youtube、tiktok、other。',
  account_invalid: '帳號只填名稱，不要貼連結。',
  screenshot_invalid: '截圖指紋要是 64 個字的 sha256。',
  method_invalid: '核對方式只能填 link（點進連結看到）或 screenshot（看截圖替代）。',
  exception_required: '看截圖替代時，要寫是留言被平台藏起來（comment_hidden），還是作品不能留言（comments_closed）。',
  account_mismatch: '作品底下留言的帳號，跟回報寫的帳號不一樣，先不給點。',
  text_mismatch: '作品底下的留言，跟回報貼的文字不一樣，先不給點。',
  account_belongs_to_other: '這個帳號已經登記給別的社員，先不給點，先問清楚。',
  account_renamed: '這個帳號已經改過名，請用新的帳號名稱。',
  account_disabled: '這個帳號停用中，先問清楚再給點。',
  old_account_not_registered: '舊帳號沒有登記過，或不是這位社員的，不能改名。',
  account_not_found: '這個帳號還沒登記過。',
  screenshot_reused: '這張截圖用過了，請社員重新截一張。',
  already_reviewed: '這位社員在這一篇已經算過一次，不再給點。',
  self_review: '這是他自己的作品，不給點。',
  daily_limit: `今天已經有 ${DAILY_LIMIT} 則回饋給過點了，明天再回報。`,
  daily_submission_limit: `今天已經投 ${DAILY_SUBMISSIONS} 篇了，明天再投。`,
  source_conflict: '這一則已經記過，這次送的內容跟上次不一樣。',
  event_before_join: '回報時間比入會時間早，先查清楚。',
  event_before_publication: '帳本裡這篇投稿還沒刊出，或回報時間比刊出早。',
  work_not_published: '帳本裡這篇投稿還沒刊出。',
  not_active_member: '帳本裡沒有這位社員，或已經退出。',
  unknown_work: '帳本裡沒有這篇投稿，先登記投稿。',
  reconcile_halt: '帳本對不起來，暫停給點，先通知值班。',
  reason_required: '要寫理由。',
  ids_required: '要填社員編號、投稿編號、回報那則留言的編號。',
  member_required: '要填社員編號。',
  source_url_and_occurred_at_required: '要填社團那則回報的連結，和回報的時間。',
  occurred_at_untrusted_format: '時間要寫成 2026-12-25T10:00:00+08:00 這種格式。',
  future_event_not_allowed: '時間不可以在未來。',
  member_not_found: '找不到這位社員，先確認社員編號。',
  display_name_required: '要填社員名稱。',
  display_name_too_long: '社員名稱最多 60 個字。',
  display_name_has_url: '社員名稱不可以放網址。',
  display_name_taken: '這個名稱已經有別的社員在用，請換一個。',
  display_name_unchanged: '新名稱跟現在的一樣，沒有要改的。',
  display_name_changed: '名稱剛剛被改過，請重新整理再改一次。',
  display_name_is_account: '這是他的平台帳號，總榜不放帳號。請用對方自己取的名稱；沒有就用創始成員加編號。',
  member_id_reserved: '這個編號是主辦人投稿在用的，社員請換一個編號。',
  member_left: '這位社員退出過，不要重新記入會。用 POST /members/rejoin 恢復原本的編號。',
  removed_needs_mac: '這位是被移出的，要 Mac 或 Hank 才能恢復，先寫給 Mac。',
  entry_forfeited: '這筆點數在他退出時已經作廢，不用再扣回。',
  leave_kind_invalid: '只能填 left（自己退出）或 removed（被移出）。',
  insufficient_points: '點數不夠，這篇沒有記進帳本，也沒有扣點。',
  submission_closed: '這個投稿編號已經退回或取消，請換一個新的編號再送。',
  work_url_invalid: '作品連結要填 http 或 https 開頭的完整網址。',
  work_url_in_group: '這個連結是社團裡的貼文，不能投稿。請他先在自己的臉書、IG 或 Threads 公開發一篇，再貼那一篇的連結。',
  source_url_not_group_post: '要填共好圈社團裡那一篇貼文的完整網址（網址裡有 /posts/ 或 /permalink/）。',
  source_url_used: '這個社團連結已經記在另一篇投稿上，先看是不是填錯。',
  not_host_submission: '只能更正已經刊出的主辦人投稿，這一篇不是。',
  same_link_recent: '這個連結 7 天內投過了，這次先沒有記。',
  insufficient_balance_halted: '他的點數不夠扣，所有給點和核可先停下來。先取消這筆扣回，或等他點數夠了再扣一次，然後恢復核可。',
  unresolved_reversal: '還有扣不下去的那幾筆沒處理，先扣回或取消，再恢復核可。',
  still_mismatched: '帳本還有對不起來的地方，不能恢復核可，先查清楚。',
  unresolved_reversal_not_found: '找不到這一筆扣不下去的紀錄，可能已經處理過了。',
  staff_invalid: '只能填一位 muse 的編號，例如 muse-7；不可以是 muse-1、現在的值班，代班和核對也不可以是同一位。要收回就填 null。',
  status_invalid: '狀態只能填 active（使用中）或 disabled（停用）。',
});

const isStr = (v) => typeof v === 'string' && v.trim().length > 0;

function normalizePlatform(v) {
  const key = String(v == null ? '' : v).normalize('NFKC').trim().toLowerCase();
  const id = PLATFORM_ALIAS[key] || key;
  return Object.prototype.hasOwnProperty.call(PLATFORMS, id) ? id : null;
}
// 去 @、小寫、去空白（含看不見的字元）。貼連結不收，免得同一個帳號變成兩筆。
function normalizeAccount(v) {
  const s = String(v == null ? '' : v).normalize('NFKC').replace(/[\s\u200B-\u200F\u2060\uFEFF]/g, '').replace(/^@+/, '').toLowerCase();
  return !s || s.length > 100 || /[/\\]/.test(s) ? null : s;
}
// 社員名稱會公開在總榜上：去頭尾空白、1～60 字、不可以放網址。回 { error } 或 { value }。
const URL_LIKE = /:\/\/|www\.|\.(com|net|org|tw|me|io|app|co|cc|tv|link|page|site|shop|xyz|gg|ly|ai|jp|hk)(?![a-z])/i;
function parseDisplayName(v) {
  const s = typeof v === 'string' ? v.normalize('NFC').replace(/[\u200B\u200E\u200F\u2060\uFEFF]/g, '').replace(/\s+/g, ' ').trim() : '';
  if (!s) return { error: 'display_name_required' };
  if ([...s].length > 60) return { error: 'display_name_too_long' };
  return URL_LIKE.test(s.normalize('NFKC')) ? { error: 'display_name_has_url' } : { value: s };
}
// 比對兩個名稱一不一樣：不分大小寫、全形半形、空白和開頭的 @。
const nameKey = (v) => String(v == null ? '' : v).normalize('NFKC').replace(/[\s\u200B-\u200F\u2060\uFEFF]/g, '').replace(/^@+/, '').toLowerCase();
const sameName = (a, b) => !!nameKey(a) && nameKey(a) === nameKey(b);
// 空格、換行、表情符號不算不同。
function normalizeText(v) {
  return String(v == null ? '' : v).normalize('NFC')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u{FE00}-\u{FE0F}\u{20E3}\u{200D}\u{E0020}-\u{E007F}]/gu, '')
    .replace(/[\s\u200B-\u200F\u2060\uFEFF]/g, '');
}

// 先看欄位齊不齊、兩邊對不對得上；不碰資料庫。回 { error, status, detail } 或 { value }。
function parseEvidence(b = {}) {
  const missing = [];
  if (!isStr(b.platform)) missing.push('平台');
  if (!isStr(b.account)) missing.push('在作品底下的帳號');
  if (!isStr(b.commentText)) missing.push('我的留言（原文）');
  if (!isStr(b.screenshotSha256)) missing.push('留言截圖');
  if (!isStr(b.method)) missing.push('核對方式');
  if (missing.length) return { error: 'evidence_incomplete', detail: `還差：${missing.join('、')}。` };
  const platform = normalizePlatform(b.platform);
  if (!platform) return { error: 'platform_invalid' };
  const account = normalizeAccount(b.account);
  if (!account) return { error: 'account_invalid' };
  const previousAccount = isStr(b.previousAccount) ? normalizeAccount(b.previousAccount) : null;
  if (isStr(b.previousAccount) && !previousAccount) return { error: 'account_invalid' };
  const screenshot = b.screenshotSha256.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(screenshot)) return { error: 'screenshot_invalid' };
  if (!Object.prototype.hasOwnProperty.call(METHODS, b.method)) return { error: 'method_invalid' };
  let exception = null;
  if (b.method === 'screenshot') {
    if (!Object.prototype.hasOwnProperty.call(EXCEPTIONS, b.exception)) return { error: 'exception_required' };
    exception = b.exception;
  }
  // 作品不能留言時，作品底下本來就沒有留言可以比；其他情況都要填親眼看到的帳號和文字。
  if (exception !== 'comments_closed') {
    const unseen = [];
    if (!isStr(b.seenAccount)) unseen.push(b.method === 'link' ? '點進作品看到的帳號' : '截圖上看到的帳號');
    if (!isStr(b.seenText)) unseen.push(b.method === 'link' ? '點進作品看到的留言' : '截圖上看到的留言');
    if (unseen.length) return { error: 'evidence_incomplete', detail: `還差：${unseen.join('、')}。` };
    if (normalizeAccount(b.seenAccount) !== account) return { error: 'account_mismatch', status: 409 };
    if (normalizeText(b.seenText) !== normalizeText(b.commentText)) return { error: 'text_mismatch', status: 409 };
  }
  return { value: { platform, account, previousAccount: previousAccount === account ? null : previousAccount,
    text: b.commentText.trim().slice(0, 3000), screenshot, method: b.method, exception } };
}

const taipeiDay = (v) => new Date(new Date(v).getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
function countOnDay(coop, memberId, occurredAt) {
  const ledger = coop.ledger();
  const reversed = new Set(ledger.filter(e => e.type === 'reversal').map(e => e.reverses));
  const day = taipeiDay(occurredAt);
  return ledger.filter(e => e.type === 'feedback' && e.memberId === memberId
    && !reversed.has(e.id) && taipeiDay(e.at) === day).length;
}

// 那一天（台北時間）投了幾篇：等著看的和已刊出的都算；被退回、取消、扣點又還回去的不算。
function submissionsOnDay(coop, memberId, occurredAt) {
  const ledger = coop.ledger(), day = taipeiDay(occurredAt);
  const undone = new Set(ledger.filter(e => e.type === 'refund').map(e => e.reverses));
  const refunded = new Set(ledger.filter(e => e.type === 'spend' && undone.has(e.id)).map(e => e.workId));
  const live = new Set(((coop.memberView(memberId) || {}).queue || [])
    .filter(s => ['queued', 'approved'].includes(s.status) && !refunded.has(s.workId)).map(s => s.workId));
  return ledger.filter(e => e.type === 'reserve' && e.memberId === memberId && live.has(e.workId) && taipeiDay(e.at) === day).length;
}

// 登記／改名要動哪幾列。rows＝這次用到的帳號目前在資料庫的樣子。
function planAccount(rows, { memberId, platform, account, previousAccount }) {
  const find = (name) => rows.find(r => r.platform === platform && r.account === name) || null;
  const target = find(account);
  if (target && target.member_id !== memberId) return { error: 'account_belongs_to_other' };
  if (target && target.status === 'disabled') return { error: 'account_disabled' };
  const plan = { insert: !target, activate: false, renameFrom: null };
  if (previousAccount) {
    const old = find(previousAccount);
    if (!old || old.member_id !== memberId) return { error: 'old_account_not_registered' };
    if (old.status === 'disabled') return { error: 'account_disabled' };
    if (old.status === 'renamed' && old.renamed_to !== account) return { error: 'account_renamed' };
    if (old.status === 'active') plan.renameFrom = previousAccount;
    if (target && target.status === 'renamed') plan.activate = true; // 改回以前用過的名字
  } else if (target && target.status === 'renamed') return { error: 'account_renamed' };
  return { plan };
}
async function applyAccount(client, env, plan, { memberId, platform, account, by, basis }) {
  if (plan.insert) await client.query('INSERT INTO muse_coop_accounts(env,platform,account,member_id,basis,registered_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$6)', [env, platform, account, memberId, basis, by]);
  if (plan.activate) await client.query("UPDATE muse_coop_accounts SET status='active',renamed_to=NULL,updated_at=now(),updated_by=$4 WHERE env=$1 AND platform=$2 AND account=$3", [env, platform, account, by]);
  if (plan.renameFrom) await client.query("UPDATE muse_coop_accounts SET status='renamed',renamed_to=$4,updated_at=now(),updated_by=$5 WHERE env=$1 AND platform=$2 AND account=$3", [env, platform, plan.renameFrom, account, by]);
}

const loadAccounts = async (client, env, platform, names) => (await client.query(
  'SELECT platform,account,member_id,status,renamed_to FROM muse_coop_accounts WHERE env=$1 AND platform=$2 AND account=ANY($3)',
  [env, platform, names.filter(Boolean)])).rows;
const loadMemberAccounts = async (client, env, memberId) => (await client.query(
  'SELECT account FROM muse_coop_accounts WHERE env=$1 AND member_id=$2', [env, memberId])).rows.map(r => r.account);
const loadChecks = async (client, env, { commentId, memberId, workId, screenshot }) => (await client.query(
  'SELECT comment_id,work_id,member_id,platform,account,comment_text,screenshot_sha256 FROM muse_coop_feedback_checks WHERE env=$1 AND (comment_id=$2 OR screenshot_sha256=$3 OR (member_id=$4 AND work_id=$5))',
  [env, commentId, screenshot, memberId, workId])).rows;

// 帳本交易裡的核對。回 { error } 或 { duplicate } 或 { plan }。
function checkFeedback(coop, loaded, { commentId, memberId, workId, occurredAt, evidence }) {
  const same = loaded.checks.find(c => c.comment_id === commentId);
  if (same) {
    return same.member_id === memberId && same.work_id === workId && same.platform === evidence.platform
      && same.account === evidence.account && same.screenshot_sha256 === evidence.screenshot
      && normalizeText(same.comment_text) === normalizeText(evidence.text) ? { duplicate: true } : { error: 'source_conflict' };
  }
  if (loaded.checks.some(c => c.member_id === memberId && c.work_id === workId)) return { error: 'already_reviewed' };
  if (loaded.checks.some(c => c.screenshot_sha256 === evidence.screenshot)) return { error: 'screenshot_reused' };
  const acc = planAccount(loaded.accounts, { memberId, ...evidence });
  if (acc.error) return acc;
  if (countOnDay(coop, memberId, occurredAt) >= DAILY_LIMIT) return { error: 'daily_limit' };
  return acc;
}
async function saveCheck(client, env, { commentId, memberId, workId, occurredAt, sourceUrl, evidence: e, by }) {
  await client.query('INSERT INTO muse_coop_feedback_checks(env,comment_id,work_id,member_id,platform,account,comment_text,screenshot_sha256,method,exception,source_url,occurred_at,checked_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
    [env, commentId, workId, memberId, e.platform, e.account, e.text, e.screenshot, e.method, e.exception, sourceUrl, occurredAt, by]);
}

// 資料庫自己擋下來的（唯一限制）也要講得出原因。
function codeOfDbError(e) {
  if (!e || e.code !== '23505') return null;
  return { muse_coop_accounts_one_member: 'account_belongs_to_other', muse_coop_checks_screenshot_once: 'screenshot_reused',
    muse_coop_checks_once_per_work: 'already_reviewed', muse_coop_feedback_checks_pkey: 'source_conflict' }[e.constraint] || null;
}

async function listAccounts(q, env, { memberId = null, platform = null, account = null } = {}) {
  const { rows } = await q.query('SELECT member_id,platform,account,status,renamed_to,first_registered_at,basis,registered_by,updated_at,updated_by FROM muse_coop_accounts WHERE env=$1 AND ($2::text IS NULL OR member_id=$2) AND ($3::text IS NULL OR platform=$3) AND ($4::text IS NULL OR account=$4) ORDER BY member_id,platform,first_registered_at LIMIT 1000',
    [env, memberId, platform, account]);
  return rows.map(r => ({ memberId: r.member_id, platform: r.platform, platformName: PLATFORMS[r.platform], account: r.account,
    status: r.status, statusText: STATUS_TEXT[r.status], renamedTo: r.renamed_to, firstRegisteredAt: r.first_registered_at,
    basis: r.basis, registeredBy: r.registered_by, updatedAt: r.updated_at, updatedBy: r.updated_by }));
}
async function listChecks(q, env, { memberId = null, workId = null } = {}) {
  const { rows } = await q.query('SELECT comment_id,work_id,member_id,platform,account,comment_text,screenshot_sha256,method,exception,source_url,occurred_at,checked_by,checked_at FROM muse_coop_feedback_checks WHERE env=$1 AND ($2::text IS NULL OR member_id=$2) AND ($3::text IS NULL OR work_id=$3) ORDER BY checked_at DESC LIMIT 500',
    [env, memberId, workId]);
  return rows.map(r => ({ commentId: r.comment_id, workId: r.work_id, memberId: r.member_id, platform: r.platform, account: r.account,
    commentText: r.comment_text, screenshotSha256: r.screenshot_sha256, method: r.method, methodText: METHODS[r.method],
    exception: r.exception, exceptionText: r.exception ? EXCEPTIONS[r.exception] : null, sourceUrl: r.source_url,
    occurredAt: r.occurred_at, checkedBy: r.checked_by, checkedAt: r.checked_at }));
}

module.exports = { SCHEMA, MESSAGES, PLATFORMS, STATUS_TEXT, DAILY_LIMIT, normalizePlatform, normalizeAccount, normalizeText,
  parseEvidence, parseDisplayName, sameName, planAccount, applyAccount, loadAccounts, loadMemberAccounts, loadChecks, checkFeedback, submissionsOnDay, DAILY_SUBMISSIONS, saveCheck, codeOfDbError, listAccounts, listChecks };
