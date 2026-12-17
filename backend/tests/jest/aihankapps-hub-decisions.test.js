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
