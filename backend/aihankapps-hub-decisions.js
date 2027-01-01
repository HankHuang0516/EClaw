'use strict';
/* 看板 #119 (Hank #94): 待 Hank 裁決事項上中樞警示，Hank 在警示留言的回答鏈結回任務卡。
建立：值班/執行者用中樞通行碼 POST /decisions（同卡同問題冪等去重，更新同步）。
回答：只有管理者 session（Hank）POST /decisions/:id/reply，muse 通行碼一律 403，不能偽造。
回答同交易寫入任務卡事件（actor=hank，原文+時間+警示連結）並關閉警示。
看板 #120 (Hank #100): 交 Mac 急件同步上 #alerts。POST /decisions/mac-escalation 只冪等更新既有急件警示（human-commander-escalate-<commandId>），
找不到既有急件明確錯誤、不得另建第二則；受保護 PR 與急件同卡同 PR 同 head 只留一則；Mac 狀態 received/processing/done/returned 只有 console（Mac 工作總站）
通行碼能寫，muse 不能偽造 Mac，done 自動關閉；每次狀態同步寫回任務卡事件，建/更新失敗在卡上
留痕並回明確錯誤、不當已送出。警示不放寬受保護路徑、不授權 pr.merge/付款/刪除/對外發文。 */
const { choiceOf } = require('./aihankapps-hub-answer');
const express = require('express');
const crypto = require('crypto');
const mailbox = require('./aihankapps-hub-mailbox');
const { collapseRuns } = require('./aihankapps-hub-inbox');

const TABLE = 'aihankapps_hub_decisions';
const SCHEMA = [
`CREATE TABLE IF NOT EXISTS ${TABLE} (
id BIGSERIAL PRIMARY KEY, task_id BIGINT NOT NULL REFERENCES aihankapps_hub_tasks(id),
title TEXT NOT NULL, question TEXT NOT NULL, options TEXT,
question_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','decided')),
created_by TEXT NOT NULL, answer TEXT, answered_at TIMESTAMPTZ,
created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
`CREATE UNIQUE INDEX IF NOT EXISTS ${TABLE}_open_unique ON ${TABLE} (task_id, question_key) WHERE status = 'open'`,
`ALTER TABLE ${TABLE} ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'decision'`,
`ALTER TABLE ${TABLE} ADD COLUMN IF NOT EXISTS meta JSONB`,
];
const preparations = new WeakMap();
const schemaPreparations = new WeakMap();
// 建表只在寫入路徑（prepare 經此）；唯讀路徑完全不呼叫。
function prepareSchema(pool) {
if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
if (!schemaPreparations.has(pool)) {
const promise = (async () => { for (const sql of SCHEMA) await pool.query(sql); })()
.catch(error => { schemaPreparations.delete(pool); throw error; });
schemaPreparations.set(pool, promise);
}
return schemaPreparations.get(pool);
}
// 寫入路徑（POST 建立/回答/受保護警示）才補種 #15 待裁決。
function prepare(pool) {
if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
if (!preparations.has(pool)) {
const promise = (async () => {
await prepareSchema(pool);
// #119 驗收 3: 現有待裁決先補上 #15（原價查價 3/6 未達標，續跑或結案）。
// 12/17：只補一次；結案過（Hank 回答或值班結案）就不再補，不然每次重新部署又冒出一則一樣的。
await pool.query(`INSERT INTO ${TABLE} (task_id, title, question, options, question_key, created_by)
SELECT 15, '原價查價續跑或結案', '原價查價 3/6 未達標，要續跑還是結案？',
'選項：續跑／結案。建議：由 Hank 裁決後值班照辦。', $1, 'commander'
WHERE EXISTS (SELECT 1 FROM aihankapps_hub_tasks WHERE id = 15)
AND NOT EXISTS (SELECT 1 FROM ${TABLE} WHERE task_id = 15 AND question_key = $1)
ON CONFLICT (task_id, question_key) WHERE status = 'open' DO NOTHING`,
[questionKey('原價查價 3/6 未達標，要續跑還是結案？')]);
})().catch(error => { preparations.delete(pool); throw error;});
preparations.set(pool, promise);
}
return preparations.get(pool);
}
function fail(code, status) { const e = new Error(code); e.code = code; e.status = status; throw e;}
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const clean = (v, max) => (typeof v === 'string'? v.replace(CONTROL, ' ').trim().slice(0, max): '');
const SENSITIVE = [/[A-Za-z0-9_\-+/]{40,}={0,2}/, /\b09\d{2}[-]?\d{3}[-]?\d{3}\b/, /\b(?:sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9]{12,}/i, /BEGIN [A-Z]*PRIVATE KEY/];
const sensitive = t => { const plain = collapseRuns(t); return SENSITIVE.some(re => re.test(plain)); };   // 分隔線不算金鑰
function questionKey(question) {
return crypto.createHash('sha256').update(String(question).replace(/\s+/g, ' ').trim()).digest('hex');
}
function validateCreate(input) {
if (!input || typeof input!== 'object' || Array.isArray(input)) fail('DECISION_SHAPE', 400);
if (Object.keys(input).some(k => !['taskId', 'title', 'question', 'options'].includes(k))) fail('DECISION_SHAPE', 400);
const taskId = Number(input.taskId);
const title = clean(input.title, 200), question = clean(input.question, 1000), options = clean(input.options, 1000) || null;
if (!Number.isSafeInteger(taskId) || taskId < 1 ||!title ||!question) fail('DECISION_SHAPE', 400);
if (sensitive(title + ' ' + question + ' ' + (options || ''))) fail('DECISION_SENSITIVE', 400);
return { taskId, title, question, options};
}
const present = r => {
const meta = r.meta || null;
const overdue = !!(r.status === 'open' && r.created_at && Date.now() - new Date(r.created_at).getTime() > 3600000);
const mac = (r.kind || 'decision') === 'mac-escalation';
// #120 逾時升級：逾 1 小時未處理完，警示本身寫明提醒誰、下一手是誰，不靠值班另外追。
const escalation = mac && overdue ? '逾時升級：已等逾 1 小時，提醒值班與 Mac；下一手：' +
(meta && meta.macStatus === 'returned' ? '值班接回處理或重送急件' : 'Mac 回報 received/processing/done/returned，值班追蹤') : null;
return { id: Number(r.id), taskId: Number(r.task_id), title: r.title, question: r.question,
options: r.options || null, status: r.status,
// 看板卡 1425：智慧卡作答的版本＝最後更新時間；state 給畫面分辨待回答／已回答。
version: r.updated_at ? new Date(r.updated_at).getTime() : null,
state: r.status === 'open' ? 'pending' : 'answered',
createdBy: r.created_by, answer: r.answer || null,
createdAt: r.created_at? new Date(r.created_at).getTime(): null,
updatedAt: r.updated_at? new Date(r.updated_at).getTime(): null,
answeredAt: r.answered_at? new Date(r.answered_at).getTime(): null,
taskUrl: '/AiHankApps/hub/#tasks-' + Number(r.task_id), alertUrl: '/AiHankApps/hub/#alerts', kind: r.kind || 'decision', meta,
waitingSince: r.created_at? new Date(r.created_at).getTime(): null, overdue, escalation,
macStatus: mac && meta ? meta.macStatus || null : null,
escalationId: mac && meta ? meta.escalationId || null : null,
waitingFor: meta && meta.waitingFor !== undefined ? meta.waitingFor : null };
};

async function createDecision(pool, actor, input) {
const d = validateCreate(input);
await prepare(pool);
const task = (await pool.query('SELECT id, status FROM aihankapps_hub_tasks WHERE id = $1', [d.taskId])).rows[0];
if (!task) fail('DECISION_TASK_NOT_FOUND', 404);
const row = (await pool.query(`INSERT INTO ${TABLE} (task_id, title, question, options, question_key, created_by)
VALUES ($1,$2,$3,$4,$5,$6)
ON CONFLICT (task_id, question_key) WHERE status = 'open'
DO UPDATE SET title = EXCLUDED.title, options = EXCLUDED.options, updated_at = NOW()
RETURNING *`, [d.taskId, d.title, d.question, d.options, questionKey(d.question), actor])).rows[0];
return present(row);
}
async function listDecisions(poolOrQuery) {
// 唯讀：不建表、不寫入；表尚未由寫入路徑建立時回空清單。
// 12/17：卡已結案或取消，還開著的待裁決就不用再問（decision-1：值班照完成條件結案 #15 後，警示還一直掛著）。
// 交 Mac 急件：Mac 用 triage 結案只會把急件那則（human-commander-escalate-N）標成 done，這裡跟著不列，不會一直掛著。
// /data 路徑傳入唯讀交易的 query，與 inbox 同一交易讀，不另開連線、不走 pool.query。
const query = typeof poolOrQuery === 'function' ? poolOrQuery : (sql, values) => poolOrQuery.query(sql, values);
try {
const reg = (await query('SELECT to_regclass($1) AS t', [TABLE])).rows[0];
if (!reg || !reg.t) return [];
const rows = (await query(`SELECT id, task_id, title, question, options, status, created_by, answer, answered_at, created_at, updated_at, kind, meta FROM ${TABLE}
WHERE (status = 'open' AND NOT EXISTS (SELECT 1 FROM aihankapps_hub_tasks t
WHERE t.id = ${TABLE}.task_id AND t.status IN ('accepted', 'cancelled'))
AND NOT (kind = 'mac-escalation' AND EXISTS (SELECT 1 FROM aihankapps_hub_notes n
WHERE n.ref = ${TABLE}.meta->>'escalationRef' AND n.state = 'done')))
OR answered_at >= NOW() - INTERVAL '30 days'
ORDER BY (status = 'open') DESC, created_at ASC LIMIT 200`)).rows;
return rows.map(present);
} catch (error) {
if (error && (error.code === '42P01' || error.code === '42703')) return [];
throw error;
}
}
// 12/17 Hank：「讓值班自己決定」：值班（commander 通行碼，經執行器 alert.resolve）可以自己結案待裁決警示，
// 理由寫進任務卡事件；Hank 已回答的不能改（409）。錢、金鑰、拾光這類由執行器先擋，不走到這裡。
async function closeDecision(pool, id, actor, input) {
const note = clean(input && input.note, 1000);
if (!note || Object.keys(input || {}).some(k => k !== 'note')) fail('DECISION_SHAPE', 400);
if (sensitive(note)) fail('DECISION_SENSITIVE', 400);
await prepare(pool);
const client = typeof pool.connect === 'function' ? await pool.connect() : pool;
try {
if (client !== pool) await client.query('BEGIN');
const row = (await client.query(`SELECT d.*, t.status AS task_status FROM ${TABLE} d
JOIN aihankapps_hub_tasks t ON t.id = d.task_id WHERE d.id = $1 FOR UPDATE OF d`, [id])).rows[0];
if (!row) fail('DECISION_NOT_FOUND', 404);
if (row.status !== 'open') fail('DECISION_ALREADY_DECIDED', 409);
// 交 Mac 急件只有 Mac（console 通行碼回報 done）或 Hank 能關，值班不能自己關（#120：muse 不能偽造 Mac 處理完）
if (row.kind === 'mac-escalation' && actor !== 'hank') fail('DECISION_FORBIDDEN', 403);
const answer = '值班決定（' + actor + '）：' + note;
const updated = (await client.query(`UPDATE ${TABLE} SET status = 'decided', answer = $2,
answered_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *`, [id, answer])).rows[0];
await client.query(`INSERT INTO aihankapps_hub_task_events (task_id, actor, from_status, to_status, note)
VALUES ($1, $2, $3, $3, $4)`, [row.task_id, actor, row.task_status,
'待裁決警示由值班結案：' + note + '\n（警示 /AiHankApps/hub/#alerts，decision #' + id + '；問題：' + row.question + '）']);
await client.query('UPDATE aihankapps_hub_tasks SET updated_at = NOW() WHERE id = $1', [row.task_id]);
if (client !== pool) await client.query('COMMIT');
return present(updated);
} catch (error) {
if (client !== pool) { try { await client.query('ROLLBACK'); } catch (_) { /* keep original */ } }
throw error;
} finally {
if (client !== pool && client.release) client.release();
}
}
// 看板卡 1425：智慧卡開啟／衝突時讀最新一版（問題、選項、版本、狀態、已答內容），
// 已撤回（查無此列）明確 404，不拿回報快照假裝最新。
async function getDecision(pool, id) {
const row = (await pool.query(`SELECT * FROM ${TABLE} WHERE id = $1`, [id])).rows[0];
if (!row) fail('DECISION_NOT_FOUND', 404);
return present(row);
}
async function replyDecision(pool, id, input) {
const answer = clean(input && input.answer, 2000);
const expectedVersion = input && input.expectedVersion !== undefined ? input.expectedVersion : null;
if (!answer || Object.keys(input || {}).some(k => !['answer', 'expectedVersion'].includes(k))
|| (expectedVersion !== null && !Number.isSafeInteger(expectedVersion))) fail('DECISION_SHAPE', 400);
if (sensitive(answer)) fail('DECISION_SENSITIVE', 400);
await prepare(pool);
const client = typeof pool.connect === 'function'? await pool.connect(): pool;
try {
if (client!== pool) await client.query('BEGIN');
const row = (await client.query(`SELECT d.*, t.status AS task_status FROM ${TABLE} d
JOIN aihankapps_hub_tasks t ON t.id = d.task_id WHERE d.id = $1 FOR UPDATE OF d`, [id])).rows[0];
if (!row) fail('DECISION_NOT_FOUND', 404);
const mac = row.kind === 'mac-escalation';
if (row.status!== 'open') {
// 防重複提交：同一答案重送回同一張回執，不再寫一則事件；不同答案不覆寫。
if (!mac && row.answer === answer) {
if (client!== pool) await client.query('COMMIT');
return { ...present(row), duplicate: true };
}
const e = new Error('DECISION_ALREADY_DECIDED');
e.code = 'DECISION_ALREADY_DECIDED'; e.status = 409; e.decision = present(row); throw e;
}
// 版本守門：卡上看到的版本與現在不同（問題已更新）不誤裁決，回最新一版讓畫面顯示。
if (expectedVersion !== null && row.updated_at
&& new Date(row.updated_at).getTime() !== expectedVersion) {
const e = new Error('DECISION_VERSION_CONFLICT');
e.code = 'DECISION_VERSION_CONFLICT'; e.status = 409; e.decision = present(row); throw e;
}
const updated = mac
? (await client.query(`UPDATE ${TABLE} SET meta = $2::jsonb, updated_at = NOW() WHERE id = $1 RETURNING *`,
[id, JSON.stringify({ ...(row.meta || {}), hankReply: answer, hankReplyAt: new Date().toISOString() })])).rows[0]
: (await client.query(`UPDATE ${TABLE} SET status = 'decided', answer = $2,
answered_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *`, [id, answer])).rows[0];
const choice = choiceOf(row.options || row.question, answer);
const note = '' + answer + (choice ? '\n' + choice : '') + '\n（警示 /AiHankApps/hub/#alerts，decision #' + id + '；問題：' + row.question + (row.options ? '；選項：' + row.options : '') +
(mac ? '；Hank 留言，交 Mac 急件警示不關閉，等 Mac 處理完自動關閉' : '') + '）';
await client.query(`INSERT INTO aihankapps_hub_task_events (task_id, actor, from_status, to_status, note)
VALUES ($1, 'hank', $2, $2, $3)`, [row.task_id, row.task_status, note]);
await client.query('UPDATE aihankapps_hub_tasks SET updated_at = NOW() WHERE id = $1', [row.task_id]);
if (client!== pool) await client.query('COMMIT');
return present(updated);
} catch (error) {
if (client!== pool) { try { await client.query('ROLLBACK');} catch (_) { /* keep original */}}
throw error;
} finally {
if (client!== pool && client.release) client.release();
}
}

// Hank #96: 受保護檔 PR 被擋（執行器第6條／須交 Mac）當下建 #alerts 警示，不空轉。
// 觸發點：執行器/值班判定被擋時 POST /decisions/protected-pr（同卡同 PR 一則，head 變更新同一則）。
const WAITING = ['mac', 'coder'];
function validateProtected(input) {
if (!input || typeof input !== 'object' || Array.isArray(input)) fail('DECISION_SHAPE', 400);
if (Object.keys(input).some(k => !['taskId','pr','head','protectedFiles','reason','waitingFor','queue','status','escalationId','commandId'].includes(k))) fail('DECISION_SHAPE', 400);
const taskId = Number(input.taskId), pr = Number(input.pr);
const head = clean(input.head, 40).toLowerCase();
const files = Array.isArray(input.protectedFiles) ? input.protectedFiles.map(f => clean(f, 200)).filter(Boolean).slice(0, 20) : [];
const reason = clean(input.reason, 500), waitingFor = WAITING.includes(input.waitingFor) ? input.waitingFor : 'mac';
const queue = Number.isSafeInteger(Number(input.queue)) && Number(input.queue) >= 1 ? Number(input.queue) : 1;
const status = ['blocked','merged','cancelled'].includes(input.status) ? input.status : 'blocked';
if (!Number.isSafeInteger(taskId) || taskId < 1 || !Number.isSafeInteger(pr) || pr < 1 || !/^[0-9a-f]{9,40}$/.test(head) || !reason) fail('DECISION_SHAPE', 400);
if (sensitive(reason + ' ' + files.join(' '))) fail('DECISION_SENSITIVE', 400);
const rawEsc = input.escalationId !== undefined ? input.escalationId : input.commandId;
const escalationId = rawEsc === undefined ? null : String(rawEsc);
if (escalationId !== null && !/^\d+$/.test(escalationId)) fail('DECISION_SHAPE', 400);
return { taskId, pr, head, files, reason, waitingFor, queue, status, escalationId };
}
async function protectedPrAlert(pool, actor, input) {
const d = validateProtected(input);
// 非受保護 PR 綠燈直合不誤發。
if (!d.files.length) return { skipped: true, reason: 'not-protected' };
await prepare(pool);
const task = (await pool.query('SELECT id, status FROM aihankapps_hub_tasks WHERE id = $1', [d.taskId])).rows[0];
if (!task) fail('DECISION_TASK_NOT_FOUND', 404);
const key = questionKey('protected-pr-' + d.pr);
const waitingLabel = { mac: 'Mac 合併', coder: '寫的人修必修' }[d.waitingFor];
const title = '請 Mac 合併：看板 #' + d.taskId + ' EClaw#' + d.pr;
const question = '看板 #' + d.taskId + ' PR #' + d.pr + ' head ' + d.head.slice(0, 9) +
' 受保護檔 ' + d.files.join('、') + '；被擋原因：' + d.reason + '；目前等：' + waitingLabel +
'；佇列第 ' + d.queue + '（同檔照順序合併，後面的等前面合併後 rebase、CI 綠再交 Mac）；等待起算見建立時間。警示不放寬受保護路徑、不授權 pr.merge。';
const meta = { pr: d.pr, head: d.head, protectedFiles: d.files, reason: d.reason, waitingFor: d.waitingFor, queue: d.queue, nextForMac: d.queue === 1, escalationId: d.escalationId, escalationRef: d.escalationId ? 'human-commander-escalate-' + d.escalationId : null };
if (d.status !== 'blocked') {
const row = (await pool.query(`UPDATE ${TABLE} SET status='decided', answer=$3, answered_at=NOW(), updated_at=NOW(), meta=$4::jsonb
WHERE task_id=$1 AND question_key=$2 AND status='open' RETURNING *`,
[d.taskId, key, d.status === 'merged' ? 'PR 已合併，警示關閉' : '卡已取消，警示關閉', JSON.stringify(meta)])).rows[0];
if (row) await pool.query(`INSERT INTO aihankapps_hub_task_events (task_id, actor, from_status, to_status, note) VALUES ($1,$2,$3,$3,$4)`,
[d.taskId, actor, task.status, '受保護 PR #' + d.pr + ' 警示關閉（' + d.status + '）：/AiHankApps/hub/#alerts decision #' + row.id]);
return row ? present(row) : { skipped: true, reason: 'no-open-alert' };
}
// #120 去重：同卡同 PR 同 head 已有急件警示列，只更新同一則，不另建受保護警示。
const linked = (await pool.query(`SELECT * FROM ${TABLE} WHERE task_id = $1 AND status = 'open' AND meta->>'pr' = $2 AND meta->>'head' = $3 ORDER BY id ASC LIMIT 1`, [d.taskId, String(d.pr), d.head])).rows[0];
if (linked) {
const mergedMeta = { ...(linked.meta || {}), ...meta, escalationId: meta.escalationId || (linked.meta || {}).escalationId || null, escalationRef: meta.escalationRef || (linked.meta || {}).escalationRef || null, macStatus: (linked.meta || {}).macStatus || null };
const row = (await pool.query(`UPDATE ${TABLE} SET title = $2, question = $3, options = $4, meta = $5::jsonb, updated_at = NOW() WHERE id = $1 RETURNING *`,
[linked.id, title, question, '下一手：' + waitingLabel + '；逾 1 小時未推進升級提醒值班。', JSON.stringify(mergedMeta)])).rows[0];
return present(row);
}
const row = (await pool.query(`INSERT INTO ${TABLE} (task_id, title, question, options, question_key, created_by, kind, meta)
VALUES ($1,$2,$3,$4,$5,$6,'protected-pr',$7::jsonb)
ON CONFLICT (task_id, question_key) WHERE status = 'open'
DO UPDATE SET title=EXCLUDED.title, question=EXCLUDED.question, options=EXCLUDED.options, meta=EXCLUDED.meta, updated_at=NOW()
RETURNING *`, [d.taskId, title, question, '下一手：' + waitingLabel + '；逾 1 小時未推進升級提醒值班。', key, actor, JSON.stringify(meta)])).rows[0];
return present(row);
}

// 看板 #120 (Hank #100): 交 Mac 急件上 #alerts，Hank 與工作總站 Claude 都看得到，不再只靠指令佇列。
// 建立/內容更新：值班或執行者通行碼（status 省略或 sent）。Mac 狀態 received/processing/done/returned
// 只有 console（Mac 工作總站執行器）通行碼能寫，muse/commander 一律 403，不能偽造 Mac 已收到/處理完。
const MAC_STATUSES = ['received', 'processing', 'done', 'returned'];
const MAC_LABEL = { sent: '已送出，等 Mac', received: 'Mac 已收到', processing: 'Mac 處理中',
done: 'Mac 處理完', returned: 'Mac 退回值班' };
const MAC_WAITING = { sent: 'mac', received: 'mac', processing: 'mac', returned: 'duty', done: null };
const MAC_WAITING_LABEL = { mac: 'Mac（工作總站）', duty: '值班' };
function validateMac(input) {
if (!input || typeof input !== 'object' || Array.isArray(input)) fail('DECISION_SHAPE', 400);
if (Object.keys(input).some(k => !['taskId','escalationId','commandId','title','reason','action','waitingFor','status','note','pr','head'].includes(k))) fail('DECISION_SHAPE', 400);
const taskId = Number(input.taskId);
const rawId = input.escalationId !== undefined ? input.escalationId : input.commandId;
const escalationId = Number.isSafeInteger(rawId) && rawId >= 1 ? String(rawId)
: typeof rawId === 'string' ? rawId.trim() : '';
const status = input.status === undefined ? 'sent' : input.status;
const title = clean(input.title, 200), reason = clean(input.reason, 1000), action = clean(input.action, 1000);
const note = clean(input.note, 1000) || null;
if (!Number.isSafeInteger(taskId) || taskId < 1 || !/^\d+$/.test(escalationId) ||
!['sent', ...MAC_STATUSES].includes(status) || (input.waitingFor !== undefined && input.waitingFor !== 'mac')) fail('DECISION_SHAPE', 400);
if (sensitive(title + ' ' + reason + ' ' + action + ' ' + (note || ''))) fail('DECISION_SENSITIVE', 400);
const pr = input.pr === undefined ? null : Number(input.pr);
const head = input.head === undefined ? null : clean(input.head, 40).toLowerCase();
if ((pr !== null && (!Number.isSafeInteger(pr) || pr < 1)) || (head !== null && !/^[0-9a-f]{9,40}$/.test(head))) fail('DECISION_SHAPE', 400);
return { taskId, escalationId, status, title, reason, action, note, pr, head };
}
async function macEscalationInner(pool, actor, input) {
if (!actor || actor === 'duet-ro') fail('DECISION_FORBIDDEN', 403);
const d = validateMac(input);
if (MAC_STATUSES.includes(d.status) && actor !== 'console') fail('DECISION_FORBIDDEN', 403);
await prepare(pool);
const client = typeof pool.connect === 'function' ? await pool.connect() : pool;
try {
if (client !== pool) await client.query('BEGIN');
const task = (await client.query('SELECT id, status FROM aihankapps_hub_tasks WHERE id = $1', [d.taskId])).rows[0];
if (!task) fail('DECISION_TASK_NOT_FOUND', 404);
const key = questionKey('mac-escalation-' + d.escalationId);
const escalationRef = 'human-commander-escalate-' + d.escalationId;
// #120 改範圍：急件本來就有一則 human-commander-escalate 警示；找不到就明確錯誤，不得偷建第二則。
let noteRow = null;
try { noteRow = (await client.query('SELECT ref, state, title, note, ask, by_who, created_at FROM aihankapps_hub_notes WHERE ref = $1', [escalationRef])).rows[0]; }
catch (error) { if (!error || error.code !== '42P01') throw error; }
if (!noteRow) fail('DECISION_MAC_ESCALATION_NOT_FOUND', 404);
let existing = (await client.query(`SELECT * FROM ${TABLE} WHERE task_id = $1 AND question_key = $2 AND status = 'open'`, [d.taskId, key])).rows[0];
if (!existing && d.pr && d.head) {
// 受保護 PR 警示先建、同卡同 PR 同 head：更新同一則，不新增。
existing = (await client.query(`SELECT * FROM ${TABLE} WHERE task_id = $1 AND status = 'open' AND meta->>'pr' = $2 AND meta->>'head' = $3 ORDER BY id ASC LIMIT 1`, [d.taskId, String(d.pr), d.head])).rows[0] || null;
}
if (!existing && MAC_STATUSES.includes(d.status)) {
// 已處理完的急件：done 重送冪等回同一則已關警示；其他 Mac 狀態不得把已關警示重開。
const closed = (await client.query(`SELECT * FROM ${TABLE} WHERE task_id = $1 AND question_key = $2 AND status = 'decided' ORDER BY id DESC LIMIT 1`, [d.taskId, key])).rows[0];
if (closed && closed.kind === 'mac-escalation') {
if (d.status === 'done') { if (client !== pool) await client.query('COMMIT'); return present(closed); }
fail('DECISION_MAC_ESCALATION_CLOSED', 409);
}
if (!(d.title && d.reason && d.action)) fail('DECISION_MAC_ESCALATION_NOT_FOUND', 404);
}
if ((!existing || !(existing.meta && existing.meta.macStatus)) && d.status === 'sent' && !(d.reason && d.action)) fail('DECISION_SHAPE', 400);
const oldMeta = (existing && existing.meta) || {};
const title = d.title || (existing && existing.meta && existing.meta.macStatus ? existing.title : null) || (d.pr ? '請 Mac 合併：看板 #' + d.taskId + ' EClaw#' + d.pr : '請 Mac 處理：看板 #' + d.taskId + ' 急件 #' + d.escalationId), reason = d.reason || oldMeta.reason || '', action = d.action || oldMeta.action || '';
const note = d.note || oldMeta.note || null;
const changed = !existing || oldMeta.macStatus !== d.status || title !== existing.title ||
reason !== (oldMeta.reason || '') || action !== (oldMeta.action || '') || (d.note && d.note !== (oldMeta.note || null));
if (!changed) {
if (client !== pool) await client.query('COMMIT');
return present(existing);
}
const waitingFor = MAC_WAITING[d.status];
const meta = { ...(oldMeta || {}), escalationId: d.escalationId, escalationRef, pr: d.pr || oldMeta.pr || null, head: d.head || oldMeta.head || null, reason, action, macStatus: d.status, waitingFor, note,
sentBy: oldMeta.sentBy || actor, statusBy: MAC_STATUSES.includes(d.status) ? actor : oldMeta.statusBy || null,
statusAt: new Date().toISOString(), hankReply: oldMeta.hankReply || null, hankReplyAt: oldMeta.hankReplyAt || null };
const question = '看板 #' + d.taskId + '（/AiHankApps/hub/#tasks-' + d.taskId + '）交 Mac 急件 #' + d.escalationId +
(meta.pr ? '；PR EClaw#' + meta.pr + (meta.head ? ' head ' + String(meta.head).slice(0, 9) : '') : '') + '；為什麼值班不能自己做：' + reason + '；要 Mac 做什麼：' + action + '；目前狀態：' + MAC_LABEL[d.status] +
(note ? '；備註/結論：' + note : '') + '；目前等：' + (waitingFor ? MAC_WAITING_LABEL[waitingFor] : '無（已處理完）') +
'；送出時間/等待起算見建立時間，逾 1 小時未處理完升級提醒值班與 Mac。' +
'警示不放寬受保護路徑、不授權 pr.merge、不授權付款/刪除/對外發文。';
const options = d.status === 'done' ? 'Mac 已處理完，警示自動關閉；結論保留在任務卡。'
: d.status === 'returned' ? '下一手：值班接回處理或重送急件；逾 1 小時未推進升級提醒值班與 Mac。'
: '下一手：Mac 回報 received/processing/done/returned；逾 1 小時未處理完升級提醒值班與 Mac。';
const done = d.status === 'done';
const answer = done ? note || 'Mac 已處理完，警示關閉' : null;
let row;
if (existing) {
row = (await client.query(`UPDATE ${TABLE} SET title = $2, question = $3, options = $4, meta = $5::jsonb,
status = $6, answer = $7, answered_at = CASE WHEN $6 = 'decided' THEN NOW() ELSE answered_at END, updated_at = NOW()
WHERE id = $1 RETURNING *`, [existing.id, title, question, options, JSON.stringify(meta), done ? 'decided' : 'open', answer])).rows[0];
} else {
row = (await client.query(`INSERT INTO ${TABLE} (task_id, title, question, options, question_key, created_by, kind, meta, status, answer, answered_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10, CASE WHEN $9 = 'decided' THEN NOW() ELSE NULL END)
ON CONFLICT (task_id, question_key) WHERE status = 'open'
DO UPDATE SET title = EXCLUDED.title, question = EXCLUDED.question, options = EXCLUDED.options,
meta = EXCLUDED.meta, status = EXCLUDED.status, answer = EXCLUDED.answer,
answered_at = EXCLUDED.answered_at, updated_at = NOW()
RETURNING *`, [d.taskId, title, question, options, key, actor, 'mac-escalation', JSON.stringify(meta), done ? 'decided' : 'open', answer])).rows[0];
}
// 同步既有急件警示本身（同一則）：標題直接寫要做什麼；done 關閉、returned 等值班。
await client.query(`UPDATE aihankapps_hub_notes SET title = $2, note = $3, ask = $3, state = $4, updated_at = NOW() WHERE ref = $1`,
[escalationRef, title.slice(0, 120), question.slice(0, 1000), done ? 'done' : 'human']);
const eventNote = (!existing && d.status === 'sent'
? '交 Mac 急件 #' + d.escalationId + ' 警示已連結既有急件警示（' + MAC_LABEL[d.status] + '）：' + title
: '交 Mac 急件 #' + d.escalationId + ' 狀態同步：' + MAC_LABEL[d.status] + (note ? '；備註/結論：' + note : '') +
(done ? '；警示自動關閉，卡上保留警示連結與結論' : '')) +
'（警示 /AiHankApps/hub/#alerts，decision #' + row.id + '；看板 #' + d.taskId + '）';
await client.query(`INSERT INTO aihankapps_hub_task_events (task_id, actor, from_status, to_status, note)
VALUES ($1,$2,$3,$3,$4)`, [d.taskId, actor, task.status, eventNote]);
await client.query('UPDATE aihankapps_hub_tasks SET updated_at = NOW() WHERE id = $1', [d.taskId]);
if (client !== pool) await client.query('COMMIT');
return present(row);
} catch (error) {
if (client !== pool) { try { await client.query('ROLLBACK'); } catch (_) { /* keep original */ } }
throw error;
} finally {
if (client !== pool && client.release) client.release();
}
}
async function macEscalationAlert(pool, actor, input) {
try {
return await macEscalationInner(pool, actor, input);
} catch (error) {
// 建/更新失敗不得靜默、不得當已送出：能在卡上留痕就留痕（只寫錯誤碼，不寫原文），再回明確錯誤。
const taskId = Number(input && input.taskId);
const code = error && error.code ? error.code : 'DECISION_MAC_ESCALATION_FAILED';
if (actor && actor !== 'duet-ro' && Number.isSafeInteger(taskId) && taskId >= 1 && code !== 'DECISION_TASK_NOT_FOUND') {
try {
const task = (await pool.query('SELECT id, status FROM aihankapps_hub_tasks WHERE id = $1', [taskId])).rows[0];
if (task) {
const rawId = input.escalationId !== undefined ? input.escalationId : input.commandId;
const escId = typeof rawId === 'string' || Number.isSafeInteger(rawId) ? String(rawId).slice(0, 64) : '未知';
await pool.query(`INSERT INTO aihankapps_hub_task_events (task_id, actor, from_status, to_status, note)
VALUES ($1,$2,$3,$3,$4)`, [taskId, actor, task.status,
'交 Mac 急件 #' + escId + ' 警示建立/更新失敗（' + code + '）：未當已送出，請值班修正後重試（警示 /AiHankApps/hub/#alerts）']);
}
} catch (_) { /* 留痕本身失敗不遮住原錯誤 */ }
}
if (error && error.code && error.status) throw error;
const wrapped = new Error('DECISION_MAC_ESCALATION_FAILED');
wrapped.code = 'DECISION_MAC_ESCALATION_FAILED'; wrapped.status = 503;
throw wrapped;
}
}

function mount(router, { getPool, secret, isAdmin, isReady = () => true, version, disabled, log = console} = {}) {
const api = express.Router();
const reply = (res, status, error) => res.status(status).json({ success: false, error});
const guard = work => async (req, res) => {
try { return await work(req, res);}
catch (error) {
if (error.code && error.status) return res.status(error.status).json({ success: false, error: error.code, ...(error.decision ? { decision: error.decision } : {}) });
log.error('[AiHankAppsHub] decision request failed');
return reply(res, 503, 'DECISION_UNAVAILABLE');
}
};
const actorOf = req => {
const header = req.get('authorization');
const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
return match? mailbox.identify(secret, match[1], { version, disabled}): null;
};
api.use(express.json({ limit: '16kb'}));
// 12/17：值班（commander 通行碼）或 Hank 結案待裁決警示；muse 通行碼一律 403。
api.post('/:id/close', guard(async (req, res) => {
const actor = actorOf(req);
const admin = actor ? false : !!(await isAdmin?.(req));
if (actor !== 'commander' && !admin) return reply(res, 403, 'DECISION_FORBIDDEN');
if (!isReady()) return reply(res, 503, 'DECISION_UNAVAILABLE');
const id = Number(req.params.id);
if (!Number.isSafeInteger(id) || id < 1) return reply(res, 400, 'DECISION_SHAPE');
return res.json({ success: true, decision: await closeDecision(getPool(), id, admin ? 'hank' : 'commander', req.body) });
}));
api.post('/', guard(async (req, res) => {
const actor = actorOf(req);
if (!actor || actor === 'duet-ro') return reply(res, 403, 'DECISION_FORBIDDEN');
if (!isReady()) return reply(res, 503, 'DECISION_UNAVAILABLE');
return res.status(201).json({ success: true, decision: await createDecision(getPool(), actor, req.body)});
}));
api.get('/', guard(async (req, res) => {
const actor = actorOf(req);
if (!actor &&!(await isAdmin?.(req))) return reply(res, 401, 'DECISION_UNAUTHORIZED');
return res.json({ success: true, decisions: await listDecisions(getPool())});
}));
api.post('/protected-pr', guard(async (req, res) => {
const actor = actorOf(req);
if (!actor || actor === 'duet-ro') return reply(res, 403, 'DECISION_FORBIDDEN');
if (!isReady()) return reply(res, 503, 'DECISION_UNAVAILABLE');
try { return res.status(201).json({ success: true, decision: await protectedPrAlert(getPool(), actor, req.body) }); }
catch (error) { if (!error.code) log.error('[AiHankAppsHub] protected-pr alert failed, notify duty'); throw error; }
}));
api.post('/mac-escalation', guard(async (req, res) => {
const actor = actorOf(req);
if (!actor || actor === 'duet-ro') return reply(res, 403, 'DECISION_FORBIDDEN');
if (!isReady()) return reply(res, 503, 'DECISION_UNAVAILABLE');
try { return res.status(201).json({ success: true, decision: await macEscalationAlert(getPool(), actor, req.body) }); }
catch (error) { log.error('[AiHankAppsHub] mac-escalation alert failed, notify duty'); throw error; }
}));
api.get('/:id', guard(async (req, res) => {
const actor = actorOf(req);
if (!actor && !(await isAdmin?.(req))) return reply(res, 401, 'DECISION_UNAUTHORIZED');
const id = Number(req.params.id);
if (!Number.isSafeInteger(id) || id < 1) return reply(res, 400, 'DECISION_SHAPE');
return res.json({ success: true, decision: await getDecision(getPool(), id) });
}));
api.post('/:id/reply', guard(async (req, res) => {
// Hank 本人（管理者 session）才能裁決；muse 通行碼一律拒絕，不能偽造 Hank 回答。
if (!(await isAdmin?.(req))) return reply(res, 403, 'DECISION_FORBIDDEN');
const id = Number(req.params.id);
if (!Number.isSafeInteger(id) || id < 1) return reply(res, 400, 'DECISION_SHAPE');
return res.json({ success: true, decision: await replyDecision(getPool(), id, req.body)});
}));
router.use('/decisions', api);
}

module.exports = { SCHEMA, prepare, prepareSchema, validateCreate, validateProtected, questionKey, createDecision, listDecisions, getDecision, replyDecision, closeDecision, protectedPrAlert, validateMac, macEscalationAlert, mount};
