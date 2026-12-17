'use strict';
/* 看板 #119 (Hank #94): 待 Hank 裁決事項上中樞警示，Hank 在警示留言的回答鏈結回任務卡。
建立：值班/執行者用中樞通行碼 POST /decisions（同卡同問題冪等去重，更新同步）。
回答：只有管理者 session（Hank）POST /decisions/:id/reply，muse 通行碼一律 403，不能偽造。
回答同交易寫入任務卡事件（actor=hank，原文+時間+警示連結）並關閉警示。 */
const express = require('express');
const crypto = require('crypto');
const mailbox = require('./aihankapps-hub-mailbox');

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
const sensitive = t => SENSITIVE.some(re => re.test(t));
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
const present = r => ({ id: Number(r.id), taskId: Number(r.task_id), title: r.title, question: r.question,
options: r.options || null, status: r.status, createdBy: r.created_by, answer: r.answer || null,
createdAt: r.created_at? new Date(r.created_at).getTime(): null,
updatedAt: r.updated_at? new Date(r.updated_at).getTime(): null,
answeredAt: r.answered_at? new Date(r.answered_at).getTime(): null,
taskUrl: '/AiHankApps/hub/#tasks', alertUrl: '/AiHankApps/hub/#alerts', kind: r.kind || 'decision', meta: r.meta || null,
waitingSince: r.created_at? new Date(r.created_at).getTime(): null,
overdue: r.status === 'open' && r.created_at && Date.now() - new Date(r.created_at).getTime() > 3600000});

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
async function replyDecision(pool, id, input) {
const answer = clean(input && input.answer, 2000);
if (!answer || Object.keys(input || {}).some(k => k!== 'answer')) fail('DECISION_SHAPE', 400);
if (sensitive(answer)) fail('DECISION_SENSITIVE', 400);
await prepare(pool);
const client = typeof pool.connect === 'function'? await pool.connect(): pool;
try {
if (client!== pool) await client.query('BEGIN');
const row = (await client.query(`SELECT d.*, t.status AS task_status FROM ${TABLE} d
JOIN aihankapps_hub_tasks t ON t.id = d.task_id WHERE d.id = $1 FOR UPDATE OF d`, [id])).rows[0];
if (!row) fail('DECISION_NOT_FOUND', 404);
if (row.status!== 'open') fail('DECISION_ALREADY_DECIDED', 409);
const updated = (await client.query(`UPDATE ${TABLE} SET status = 'decided', answer = $2,
answered_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *`, [id, answer])).rows[0];
const note = '' + answer + '\n（警示 /AiHankApps/hub/#alerts，decision #' + id + '；問題：' + row.question + '）';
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

// Hank #96: 受保護檔 PR 被擋（執行器第6條／須 Mac 合併）當下建 #alerts 警示，不空轉。
// 看板 #134: 舊安全審已撤除，預設等 Mac 合併；舊呼叫端傳的舊等待值一律正規化為 'mac'，
// 既有 open 警示在下次同卡同 PR 更新時 meta/question 一併換新，不另做資料遷移、不偽造留言。
// 觸發點：執行器/值班判定被擋時 POST /decisions/protected-pr（同卡同 PR 一則，head 變更新同一則）。
const WAITING = ['mac', 'coder'];
function validateProtected(input) {
if (!input || typeof input !== 'object' || Array.isArray(input)) fail('DECISION_SHAPE', 400);
if (Object.keys(input).some(k => !['taskId','pr','head','protectedFiles','reason','waitingFor','queue','status'].includes(k))) fail('DECISION_SHAPE', 400);
const taskId = Number(input.taskId), pr = Number(input.pr);
const head = clean(input.head, 40).toLowerCase();
const files = Array.isArray(input.protectedFiles) ? input.protectedFiles.map(f => clean(f, 200)).filter(Boolean).slice(0, 20) : [];
const reason = clean(input.reason, 500), waitingFor = WAITING.includes(input.waitingFor) ? input.waitingFor : 'mac';
const queue = Number.isSafeInteger(Number(input.queue)) && Number(input.queue) >= 1 ? Number(input.queue) : 1;
const status = ['blocked','merged','cancelled'].includes(input.status) ? input.status : 'blocked';
if (!Number.isSafeInteger(taskId) || taskId < 1 || !Number.isSafeInteger(pr) || pr < 1 || !/^[0-9a-f]{9,40}$/.test(head) || !reason) fail('DECISION_SHAPE', 400);
if (sensitive(reason + ' ' + files.join(' '))) fail('DECISION_SENSITIVE', 400);
return { taskId, pr, head, files, reason, waitingFor, queue, status };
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
const title = '受保護檔 PR 被擋：#' + d.pr;
const question = '看板 #' + d.taskId + ' PR #' + d.pr + ' head ' + d.head.slice(0, 9) +
' 受保護檔 ' + d.files.join('、') + '；被擋原因：' + d.reason + '；目前等：' + waitingLabel +
'；佇列第 ' + d.queue + '（同檔照順序合併，後面的等前面合併後 rebase、CI 綠再交 Mac）；等待起算見建立時間。警示不放寬受保護路徑、不授權 pr.merge。';
const meta = { pr: d.pr, head: d.head, protectedFiles: d.files, reason: d.reason, waitingFor: d.waitingFor, queue: d.queue, nextForMac: d.queue === 1 };
if (d.status !== 'blocked') {
const row = (await pool.query(`UPDATE ${TABLE} SET status='decided', answer=$3, answered_at=NOW(), updated_at=NOW(), meta=$4::jsonb
WHERE task_id=$1 AND question_key=$2 AND status='open' RETURNING *`,
[d.taskId, key, d.status === 'merged' ? 'PR 已合併，警示關閉' : '卡已取消，警示關閉', JSON.stringify(meta)])).rows[0];
if (row) await pool.query(`INSERT INTO aihankapps_hub_task_events (task_id, actor, from_status, to_status, note) VALUES ($1,$2,$3,$3,$4)`,
[d.taskId, actor, task.status, '受保護 PR #' + d.pr + ' 警示關閉（' + d.status + '）：/AiHankApps/hub/#alerts decision #' + row.id]);
return row ? present(row) : { skipped: true, reason: 'no-open-alert' };
}
const row = (await pool.query(`INSERT INTO ${TABLE} (task_id, title, question, options, question_key, created_by, kind, meta)
VALUES ($1,$2,$3,$4,$5,$6,'protected-pr',$7::jsonb)
ON CONFLICT (task_id, question_key) WHERE status = 'open'
DO UPDATE SET title=EXCLUDED.title, question=EXCLUDED.question, options=EXCLUDED.options, meta=EXCLUDED.meta, updated_at=NOW()
RETURNING *`, [d.taskId, title, question, '下一手：' + waitingLabel + '；逾 1 小時未推進升級提醒值班。', key, actor, JSON.stringify(meta)])).rows[0];
return present(row);
}

function mount(router, { getPool, secret, isAdmin, isReady = () => true, version, disabled, log = console} = {}) {
const api = express.Router();
const reply = (res, status, error) => res.status(status).json({ success: false, error});
const guard = work => async (req, res) => {
try { return await work(req, res);}
catch (error) {
if (error.code && error.status) return reply(res, error.status, error.code);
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
api.post('/:id/reply', guard(async (req, res) => {
// Hank 本人（管理者 session）才能裁決；muse 通行碼一律拒絕，不能偽造 Hank 回答。
if (!(await isAdmin?.(req))) return reply(res, 403, 'DECISION_FORBIDDEN');
const id = Number(req.params.id);
if (!Number.isSafeInteger(id) || id < 1) return reply(res, 400, 'DECISION_SHAPE');
return res.json({ success: true, decision: await replyDecision(getPool(), id, req.body)});
}));
router.use('/decisions', api);
}

module.exports = { SCHEMA, prepare, prepareSchema, validateCreate, validateProtected, questionKey, createDecision, listDecisions, replyDecision, closeDecision, protectedPrAlert, mount};
