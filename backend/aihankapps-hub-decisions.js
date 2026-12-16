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
];
const preparations = new WeakMap();
function prepare(pool) {
if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
if (!preparations.has(pool)) {
const promise = (async () => {
for (const sql of SCHEMA) await pool.query(sql);
// #119 驗收 3: 現有待裁決先補上 #15（原價查價 3/6 未達標，續跑或結案）。
await pool.query(`INSERT INTO ${TABLE} (task_id, title, question, options, question_key, created_by)
SELECT 15, '原價查價續跑或結案', '原價查價 3/6 未達標，要續跑還是結案？',
'選項：續跑／結案。建議：由 Hank 裁決後值班照辦。', $1, 'commander'
WHERE EXISTS (SELECT 1 FROM aihankapps_hub_tasks WHERE id = 15)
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
taskUrl: '/AiHankApps/hub/#tasks', alertUrl: '/AiHankApps/hub/#alerts'});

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
async function listDecisions(pool) {
await prepare(pool);
const rows = (await pool.query(`SELECT * FROM ${TABLE}
WHERE status = 'open' OR answered_at >= NOW() - INTERVAL '30 days'
ORDER BY (status = 'open') DESC, created_at ASC LIMIT 200`)).rows;
return rows.map(present);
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
api.post('/:id/reply', guard(async (req, res) => {
// Hank 本人（管理者 session）才能裁決；muse 通行碼一律拒絕，不能偽造 Hank 回答。
if (!(await isAdmin?.(req))) return reply(res, 403, 'DECISION_FORBIDDEN');
const id = Number(req.params.id);
if (!Number.isSafeInteger(id) || id < 1) return reply(res, 400, 'DECISION_SHAPE');
return res.json({ success: true, decision: await replyDecision(getPool(), id, req.body)});
}));
router.use('/decisions', api);
}

module.exports = { SCHEMA, prepare, validateCreate, questionKey, createDecision, listDecisions, replyDecision, mount};
