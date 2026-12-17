'use strict';
const decisions = require('../../aihankapps-hub-decisions');

function fakePool() {
const rows = [], events = [];
const pool = {
rows, events,
async query(sql, params = []) {
if (/CREATE|INSERT INTO aihankapps_hub_decisions \(task_id, title, question, options, question_key, created_by\)\s+SELECT/.test(sql)) return { rows: []};
if (/SELECT id, status FROM aihankapps_hub_tasks/.test(sql)) return { rows: [15,119].includes(params[0])? [{ id: params[0], status: 'reviewing'}]: []};
if (/UPDATE aihankapps_hub_decisions SET status='decided'/.test(sql)) {
const row = rows.find(r => r.task_id === params[0] && r.question_key === params[1] && r.status === 'open');
if (!row) return { rows: []};
row.status = 'decided'; row.answer = params[2]; row.meta = JSON.parse(params[3]); row.answered_at = new Date();
return { rows: [row]};
}
if (/INSERT INTO aihankapps_hub_decisions/.test(sql)) {
const [task_id, title, question, options, question_key, created_by, meta] = params; const kind = meta ? 'protected-pr' : 'decision';
let row = rows.find(r => r.task_id === task_id && r.question_key === question_key && r.status === 'open');
if (row) { row.title = title; row.question = question; row.options = options; if (meta) row.meta = JSON.parse(meta);}
else { row = { id: rows.length + 1, task_id, title, question, options, question_key, created_by, kind: kind || 'decision', meta: meta ? JSON.parse(meta) : null, status: 'open', answer: null, created_at: new Date(), updated_at: new Date(), answered_at: null}; rows.push(row);}
return { rows: [row]};
}
if (/FROM aihankapps_hub_decisions d/.test(sql)) {
const row = rows.find(r => r.id === params[0]);
return { rows: row? [{...row, task_status: 'awaiting_acceptance'}]: []};
}
if (/UPDATE aihankapps_hub_decisions SET status = 'decided'/.test(sql)) {
const row = rows.find(r => r.id === params[0]);
row.status = 'decided'; row.answer = params[1]; row.answered_at = new Date();
return { rows: [row]};
}
if (/INSERT INTO aihankapps_hub_task_events/.test(sql)) { events.push(params); return { rows: []};}
if (/UPDATE aihankapps_hub_tasks/.test(sql)) return { rows: []};
if (/FROM aihankapps_hub_decisions/.test(sql)) return { rows};
return { rows: []};
},
};
return pool;
}

describe('hub decisions (#119)', () => {
test('create is idempotent per task+question and updates options', async () => {
const pool = fakePool();
const a = await decisions.createDecision(pool, 'commander', { taskId: 15, title: '續跑或結案', question: '要續跑嗎？', options: '續跑／結案'});
const b = await decisions.createDecision(pool, 'muse-10', { taskId: 15, title: '續跑或結案', question: '要續跑嗎？', options: '建議續跑'});
expect(b.id).toBe(a.id);
expect(pool.rows).toHaveLength(1);
expect(b.options).toBe('建議續跑');
expect(b.taskUrl).toContain('#tasks');
});
test('rejects sensitive text and unknown task', async () => {
const pool = fakePool();
await expect(decisions.createDecision(pool, 'commander', { taskId: 15, title: 'x', question: 'key sk-abcdefghijklmnop'})).rejects.toMatchObject({ code: 'DECISION_SENSITIVE'});
await expect(decisions.createDecision(pool, 'commander', { taskId: 999, title: 'x', question: 'y'})).rejects.toMatchObject({ code: 'DECISION_TASK_NOT_FOUND'});
});
test('reply closes decision and writes hank event linked to card', async () => {
const pool = fakePool();
const d = await decisions.createDecision(pool, 'commander', { taskId: 15, title: 't', question: 'q?'});
const r = await decisions.replyDecision(pool, d.id, { answer: '續跑'});
expect(r.status).toBe('decided');
expect(pool.events).toHaveLength(1);
expect(pool.events[0][0]).toBe(15);
expect(pool.events[0][2]).toContain('續跑');
expect(pool.events[0][2]).toContain('#alerts');
await expect(decisions.replyDecision(pool, d.id, { answer: '再答'})).rejects.toMatchObject({ code: 'DECISION_ALREADY_DECIDED'});
});

test('commander close (12/17「讓值班自己決定」): closes with reason on card, no double close, shape checked', async () => {
const pool = fakePool();
const d = await decisions.createDecision(pool, 'commander', { taskId: 15, title: '續跑或結案', question: '原價查價要續跑還是結案？'});
await expect(decisions.closeDecision(pool, d.id, 'commander', { note: '' })).rejects.toMatchObject({ code: 'DECISION_SHAPE'});
await expect(decisions.closeDecision(pool, d.id, 'commander', { note: 'x', extra: 1 })).rejects.toMatchObject({ code: 'DECISION_SHAPE'});
await expect(decisions.closeDecision(pool, d.id, 'commander', { note: 'key sk-abcdefghijklmnop' })).rejects.toMatchObject({ code: 'DECISION_SENSITIVE'});
const r = await decisions.closeDecision(pool, d.id, 'commander', { note: '6 輪完成條件全達，結案' });
expect(r.status).toBe('decided');
expect(r.answer).toBe('值班決定（commander）：6 輪完成條件全達，結案');
expect(pool.events).toHaveLength(1);
expect(pool.events[0][0]).toBe(15);
expect(pool.events[0][1]).toBe('commander');
expect(pool.events[0][3]).toContain('待裁決警示由值班結案：6 輪完成條件全達');
expect(pool.events[0][3]).toContain('decision #' + d.id);
await expect(decisions.closeDecision(pool, d.id, 'commander', { note: '再結一次' })).rejects.toMatchObject({ code: 'DECISION_ALREADY_DECIDED'});
await expect(decisions.replyDecision(pool, d.id, { answer: '續跑' })).rejects.toMatchObject({ code: 'DECISION_ALREADY_DECIDED'});
});
test('commander cannot close a mac-escalation decision (only Mac/Hank)', async () => {
const pool = fakePool();
const d = await decisions.createDecision(pool, 'commander', { taskId: 15, title: 't', question: '交 Mac？'});
pool.rows[0].kind = 'mac-escalation';
await expect(decisions.closeDecision(pool, d.id, 'commander', { note: '自己關掉急件' })).rejects.toMatchObject({ code: 'DECISION_FORBIDDEN', status: 403 });
expect(pool.rows[0].status).toBe('open');
const r = await decisions.closeDecision(pool, d.id, 'hank', { note: 'Hank 撤回這件急件' });
expect(r.status).toBe('decided');
});
test('list hides open decisions whose card is accepted/cancelled; #15 seed only once ever', async () => {
const seen = [];
const query = async (sql, values) => { seen.push([sql, values]); return /to_regclass/.test(sql) ? { rows: [{ t: 'x' }] } : { rows: [] }; };
await decisions.listDecisions(query);
expect(seen[1][0]).toMatch(/status = 'open' AND NOT EXISTS \(SELECT 1 FROM aihankapps_hub_tasks t\s+WHERE t\.id = aihankapps_hub_decisions\.task_id AND t\.status IN \('accepted', 'cancelled'\)\)/);
expect(seen[1][0]).toMatch(/AND NOT \(kind = 'mac-escalation' AND EXISTS \(SELECT 1 FROM aihankapps_hub_notes n\s+WHERE n\.ref = aihankapps_hub_decisions\.meta->>'escalationRef' AND n\.state = 'done'\)\)/);
const sqls = [];
const pool = { query: async (sql, values) => { sqls.push(sql); return { rows: [] }; } };
await decisions.prepare(pool);
const seed = sqls.find(x => /SELECT 15/.test(x));
expect(seed).toMatch(/AND NOT EXISTS \(SELECT 1 FROM aihankapps_hub_decisions WHERE task_id = 15 AND question_key = \$1\)/);
});

test('protected-pr: dedupe same head, head change updates, merge closes, non-protected skipped', async () => {
const pool = fakePool();
const base = { taskId: 119, pr: 5730, head: '458803ceb', protectedFiles: ['backend/aihankapps-hub.js'], reason: '執行器第6條', queue: 1 };
const a = await decisions.protectedPrAlert(pool, 'console', base);
const b = await decisions.protectedPrAlert(pool, 'console', base);
expect(b.id).toBe(a.id); expect(pool.rows).toHaveLength(1);
expect(a.question).toContain('458803ceb'); expect(a.meta.nextForMac).toBe(true);
expect(a.meta.waitingFor).toBe('mac'); expect(a.question).toContain('目前等：Mac 合併');
expect(a.question + a.options + JSON.stringify(a.meta)).not.toMatch(/D[o]t/);
const c = await decisions.protectedPrAlert(pool, 'console', { ...base, head: 'abcdef123', waitingFor: 'mac', queue: 2 });
expect(c.id).toBe(a.id); expect(pool.rows).toHaveLength(1);
expect(c.meta.head).toBe('abcdef123'); expect(c.meta.nextForMac).toBe(false);
expect(c.question).toContain('rebase、CI 綠再交 Mac');
const legacy = await decisions.protectedPrAlert(pool, 'console', { ...base, waitingFor: 'd'+'ot' });
expect(legacy.meta.waitingFor).toBe('mac'); expect(legacy.question).toContain('目前等：Mac 合併');
expect(legacy.question + legacy.options + JSON.stringify(legacy.meta)).not.toMatch(/D[o]t/);
expect(await decisions.protectedPrAlert(pool, 'console', { ...base, protectedFiles: [] })).toMatchObject({ skipped: true });
const closed = await decisions.protectedPrAlert(pool, 'console', { ...base, status: 'merged' });
expect(closed.status).toBe('decided'); expect(pool.events.length).toBeGreaterThan(0);
});

test('listDecisions is read-only: no CREATE/ALTER/INSERT/UPDATE/DELETE, missing table returns []', async () => {
const sqls = [];
const pool = { async query(sql) { sqls.push(sql); return { rows: [] }; } };
await decisions.listDecisions(pool);
expect(sqls.every(sql => /^\s*SELECT\b/i.test(sql))).toBe(true);
const missing = { async query() { const e = new Error('relation does not exist'); e.code = '42P01'; throw e; } };
await expect(decisions.listDecisions(missing)).resolves.toEqual([]);
});
});
