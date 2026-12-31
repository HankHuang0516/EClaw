'use strict';
const decisions = require('../../aihankapps-hub-decisions');

function fakePool() {
const rows = [], events = [], notes = [{ ref: 'human-commander-escalate-4242', state: 'human', title: '總指揮急件', note: '急件', ask: '急件', by_who: 'muse-10', created_at: new Date() }];
const pool = {
rows, events, notes,
async query(sql, params = []) {
if (/to_regclass/.test(sql)) return { rows: [{ t: 'aihankapps_hub_decisions'}]};
if (/CREATE|INSERT INTO aihankapps_hub_decisions \(task_id, title, question, options, question_key, created_by\)\s+SELECT/.test(sql)) return { rows: []};
if (/SELECT id, status FROM aihankapps_hub_tasks/.test(sql)) return { rows: [15,119,120].includes(params[0])? [{ id: params[0], status: 'coding'}]: []};
if (/FROM aihankapps_hub_notes WHERE ref/.test(sql)) return { rows: notes.filter(n => n.ref === params[0]) };
if (/UPDATE aihankapps_hub_notes SET/.test(sql)) { const n = notes.find(x => x.ref === params[0]); if (n) { n.title = params[1]; n.note = params[2]; n.ask = params[2]; n.state = params[3]; } return { rows: n ? [n] : [] }; }
if (/meta->>'pr'/.test(sql)) return { rows: rows.filter(r => r.task_id === params[0] && r.status === 'open' && r.meta && String(r.meta.pr) === params[1] && r.meta.head === params[2]).slice(0, 1) };
if (/FROM aihankapps_hub_decisions WHERE task_id/.test(sql)) {
const want = /status = 'decided'/.test(sql) ? 'decided' : 'open';
const found = rows.filter(r => r.task_id === params[0] && r.question_key === params[1] && r.status === want);
return { rows: found.length ? [found[found.length - 1]] : []};
}
if (/UPDATE aihankapps_hub_decisions SET title =/.test(sql)) {
const row = rows.find(r => r.id === params[0]);
row.title = params[1]; row.question = params[2]; row.options = params[3]; row.meta = JSON.parse(params[4]);
if (params.length > 5) { row.status = params[5]; row.answer = params[6]; if (params[5] === 'decided') row.answered_at = new Date(); }
row.updated_at = new Date(); return { rows: [row]};
}
if (/UPDATE aihankapps_hub_decisions SET meta =/.test(sql)) {
const row = rows.find(r => r.id === params[0]); row.meta = JSON.parse(params[1]); row.updated_at = new Date();
return { rows: [row]};
}
if (/UPDATE aihankapps_hub_decisions SET status='decided'/.test(sql)) {
const row = rows.find(r => r.task_id === params[0] && r.question_key === params[1] && r.status === 'open');
if (!row) return { rows: []};
row.status = 'decided'; row.answer = params[2]; row.meta = JSON.parse(params[3]); row.answered_at = new Date();
return { rows: [row]};
}
if (/INSERT INTO aihankapps_hub_decisions/.test(sql)) {
if (params[6] === 'mac-escalation') {
const [task_id, title, question, options, question_key, created_by, kind, meta, status, answer] = params;
let row = rows.find(r => r.task_id === task_id && r.question_key === question_key && r.status === 'open');
if (row) { row.title = title; row.question = question; row.options = options; row.meta = JSON.parse(meta); row.status = status; row.answer = answer; }
else { row = { id: rows.length + 1, task_id, title, question, options, question_key, created_by, kind, meta: JSON.parse(meta), status, answer, created_at: new Date(), updated_at: new Date(), answered_at: status === 'decided' ? new Date() : null}; rows.push(row);}
return { rows: [row]};
}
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
if (/FROM aihankapps_hub_decisions WHERE id/.test(sql)) return { rows: rows.filter(r => r.id === params[0]) };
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
expect(b.taskUrl).toBe('/AiHankApps/hub/#tasks-15');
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
expect(a.question).toContain('458803ceb'); expect(a.meta.nextForMac).toBe(true); expect(a.meta.waitingFor).toBe('mac'); expect(a.title).toBe('請 Mac 合併：看板 #119 EClaw#5730');
const c = await decisions.protectedPrAlert(pool, 'console', { ...base, head: 'abcdef123', waitingFor: 'mac', queue: 2 });
expect(c.id).toBe(a.id); expect(pool.rows).toHaveLength(1);
expect(c.meta.head).toBe('abcdef123'); expect(c.meta.nextForMac).toBe(false); expect(c.question).toContain('rebase、CI 綠再交 Mac');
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

const macBase = { taskId: 120, escalationId: 4242, pr: 5756, head: 'dbfa9a4b3', reason: '值班不能自己合併受保護路徑', action: 'Mac 合併 PR 並帶卡號' };

test('mac-escalation: updates existing escalate alert only, direct title, dedupe same task+escalation, content update same row', async () => {
const pool0 = fakePool(); pool0.notes.length = 0;
await expect(decisions.macEscalationAlert(pool0, 'muse-10', macBase)).rejects.toMatchObject({ code: 'DECISION_MAC_ESCALATION_NOT_FOUND' });
expect(pool0.rows).toHaveLength(0);
const poolX = fakePool();
const prot = await decisions.protectedPrAlert(poolX, 'console', { taskId: 120, pr: 5756, head: 'dbfa9a4b3', protectedFiles: ['backend/aihankapps-hub-decisions.js'], reason: '範圍外', queue: 1 });
const linkedMac = await decisions.macEscalationAlert(poolX, 'muse-10', macBase);
expect(linkedMac.id).toBe(prot.id); expect(poolX.rows).toHaveLength(1);
expect(linkedMac.title).toBe('請 Mac 合併：看板 #120 EClaw#5756');
expect(poolX.notes).toHaveLength(1); expect(poolX.notes[0].title).toBe(linkedMac.title);
const protAgain = await decisions.protectedPrAlert(poolX, 'console', { taskId: 120, pr: 5756, head: 'dbfa9a4b3', protectedFiles: ['backend/aihankapps-hub-decisions.js'], reason: '範圍外', queue: 1, escalationId: 4242 });
expect(protAgain.id).toBe(prot.id); expect(poolX.rows).toHaveLength(1); expect(protAgain.meta.escalationRef).toBe('human-commander-escalate-4242');
});
test('mac-escalation: create shows all fields, dedupe same task+escalation, content update same row', async () => {
const pool = fakePool();
const a = await decisions.macEscalationAlert(pool, 'muse-10', macBase);
expect(a.kind).toBe('mac-escalation'); expect(a.status).toBe('open');
expect(a.macStatus).toBe('sent'); expect(a.escalationId).toBe('4242'); expect(a.waitingFor).toBe('mac');
expect(a.question).toContain('看板 #120'); expect(a.question).toContain('急件 #4242');
expect(a.question).toContain('為什麼值班不能自己做'); expect(a.question).toContain('要 Mac 做什麼');
expect(a.question).toContain('目前等：Mac'); expect(a.alertUrl).toContain('#alerts');
expect(pool.events).toHaveLength(1); expect(pool.events[0][1]).toBe('muse-10');
const b = await decisions.macEscalationAlert(pool, 'muse-10', macBase);
expect(b.id).toBe(a.id); expect(pool.rows).toHaveLength(1); expect(pool.events).toHaveLength(1);
const c = await decisions.macEscalationAlert(pool, 'commander', { ...macBase, action: 'Mac 合併 PR 並回報 mergeSha' });
expect(c.id).toBe(a.id); expect(pool.rows).toHaveLength(1);
expect(c.question).toContain('mergeSha'); expect(pool.events).toHaveLength(2);
});

test('mac-escalation: muse/commander cannot forge Mac status, attempt traced on card', async () => {
const pool = fakePool();
const a = await decisions.macEscalationAlert(pool, 'muse-10', macBase);
await expect(decisions.macEscalationAlert(pool, 'muse-4', { taskId: 120, escalationId: 4242, status: 'done', note: '假裝完成' }))
.rejects.toMatchObject({ code: 'DECISION_FORBIDDEN', status: 403 });
await expect(decisions.macEscalationAlert(pool, 'commander', { taskId: 120, escalationId: 4242, status: 'received' }))
.rejects.toMatchObject({ code: 'DECISION_FORBIDDEN' });
await expect(decisions.macEscalationAlert(pool, 'duet-ro', macBase)).rejects.toMatchObject({ code: 'DECISION_FORBIDDEN' });
expect(pool.rows[0].status).toBe('open'); expect(pool.rows[0].meta.macStatus).toBe('sent');
const traces = pool.events.filter(e => String(e[3]).includes('DECISION_FORBIDDEN'));
expect(traces).toHaveLength(2); expect(traces[0][1]).toBe('muse-4');
expect(a.id).toBe(pool.rows[0].id);
});

test('mac-escalation: console received/processing/returned sync to card, done auto-closes with conclusion', async () => {
const pool = fakePool();
const a = await decisions.macEscalationAlert(pool, 'muse-10', macBase);
const r = await decisions.macEscalationAlert(pool, 'console', { taskId: 120, escalationId: '4242', status: 'received' });
expect(r.id).toBe(a.id); expect(r.macStatus).toBe('received'); expect(r.waitingFor).toBe('mac');
const again = await decisions.macEscalationAlert(pool, 'console', { taskId: 120, escalationId: 4242, status: 'received' });
expect(again.id).toBe(a.id);
const eventsAfterDup = pool.events.length;
const proc = await decisions.macEscalationAlert(pool, 'console', { taskId: 120, escalationId: 4242, status: 'processing' });
expect(proc.macStatus).toBe('processing'); expect(pool.events.length).toBe(eventsAfterDup + 1);
const ret = await decisions.macEscalationAlert(pool, 'console', { taskId: 120, escalationId: 4242, status: 'returned', note: '缺 CI 證據' });
expect(ret.status).toBe('open'); expect(ret.waitingFor).toBe('duty'); expect(ret.question).toContain('缺 CI 證據');
const resent = await decisions.macEscalationAlert(pool, 'muse-10', macBase);
expect(resent.id).toBe(a.id); expect(resent.macStatus).toBe('sent'); expect(resent.waitingFor).toBe('mac');
const done = await decisions.macEscalationAlert(pool, 'console', { taskId: 120, escalationId: 4242, status: 'done', note: '已合併 abc1234' });
expect(done.status).toBe('decided'); expect(done.answer).toContain('已合併');
expect(pool.rows).toHaveLength(1);
const last = pool.events[pool.events.length - 1];
expect(last[1]).toBe('console'); expect(String(last[3])).toContain('警示自動關閉'); expect(String(last[3])).toContain('#alerts');
const doneAgain = await decisions.macEscalationAlert(pool, 'console', { taskId: 120, escalationId: 4242, status: 'done' });
expect(doneAgain.id).toBe(a.id); expect(doneAgain.status).toBe('decided'); expect(pool.rows).toHaveLength(1);
await expect(decisions.macEscalationAlert(pool, 'console', { taskId: 120, escalationId: 4242, status: 'received' }))
.rejects.toMatchObject({ code: 'DECISION_MAC_ESCALATION_CLOSED', status: 409 });
expect(pool.rows[0].status).toBe('decided');
});

test('mac-escalation: Hank reply syncs to card but does not close; only Mac done closes', async () => {
const pool = fakePool();
const a = await decisions.macEscalationAlert(pool, 'muse-10', macBase);
const r = await decisions.replyDecision(pool, a.id, { answer: '先合併這張' });
expect(r.status).toBe('open'); expect(r.meta.hankReply).toBe('先合併這張');
const hankEvent = pool.events.find(e => String(e[2]).includes('先合併這張')); // reply 事件 actor 在 SQL 寫死 hank，params 為 [taskId, status, note]
expect(hankEvent).toBeTruthy(); expect(String(hankEvent[2])).toContain('先合併這張');
const done = await decisions.macEscalationAlert(pool, 'console', { taskId: 120, escalationId: 4242, status: 'done', note: '完成' });
expect(done.status).toBe('decided'); expect(done.meta.hankReply).toBe('先合併這張');
});

test('mac-escalation: failures are explicit and traced, never silently sent', async () => {
const pool = fakePool();
await expect(decisions.macEscalationAlert(pool, 'muse-10', { ...macBase, reason: 'key sk-abcdefghijklmnop' }))
.rejects.toMatchObject({ code: 'DECISION_SENSITIVE' });
expect(pool.rows).toHaveLength(0);
expect(pool.events).toHaveLength(1);
expect(String(pool.events[0][3])).toContain('未當已送出');
expect(String(pool.events[0][3])).not.toContain('sk-abcdefghijklmnop');
await expect(decisions.macEscalationAlert(pool, 'console', { taskId: 120, escalationId: 9999, status: 'received' }))
.rejects.toMatchObject({ code: 'DECISION_MAC_ESCALATION_NOT_FOUND', status: 404 });
await expect(decisions.macEscalationAlert(pool, 'muse-10', { ...macBase, taskId: 999 }))
.rejects.toMatchObject({ code: 'DECISION_TASK_NOT_FOUND' });
await expect(decisions.macEscalationAlert(pool, 'muse-10', { ...macBase, waitingFor: 'hank' }))
.rejects.toMatchObject({ code: 'DECISION_SHAPE' });
await expect(decisions.macEscalationAlert(pool, 'muse-10', { ...macBase, escalationId: 'bad id!' }))
.rejects.toMatchObject({ code: 'DECISION_SHAPE' });
const broken = fakePool();
const orig = broken.query.bind(broken);
broken.query = async (sql, params) => {
if (/INSERT INTO aihankapps_hub_decisions/.test(sql)) throw new Error('db down');
return orig(sql, params);
};
await expect(decisions.macEscalationAlert(broken, 'muse-10', macBase))
.rejects.toMatchObject({ code: 'DECISION_MAC_ESCALATION_FAILED', status: 503 });
expect(broken.rows).toHaveLength(0);
expect(broken.events.some(e => String(e[3]).includes('DECISION_MAC_ESCALATION_FAILED'))).toBe(true);
});

test('mac-escalation: overdue alert carries escalation reminder and next step', async () => {
const pool = fakePool();
await decisions.macEscalationAlert(pool, 'muse-10', macBase);
pool.rows[0].created_at = new Date(Date.now() - 2 * 3600000);
const listed = await decisions.listDecisions(pool);
const mac = listed.find(d => d.kind === 'mac-escalation');
expect(mac.overdue).toBe(true); expect(mac.waitingFor).toBe('mac');
expect(mac.escalation).toContain('逾時升級'); expect(mac.escalation).toContain('下一手');
expect(mac.escalation).toContain('值班與 Mac');
});
});

describe('hub decisions smart-card answer (看板卡 1425)', () => {
test('version guard: stale version conflicts with latest, no overwrite; current version replies', async () => {
const pool = fakePool();
const d = await decisions.createDecision(pool, 'commander', { taskId: 15, title: 't', question: 'q?', options: 'A／B' });
expect(d.version).toBe(pool.rows[0].updated_at.getTime());
expect(d.state).toBe('pending');
await expect(decisions.replyDecision(pool, d.id, { answer: 'A', expectedVersion: d.version - 1 }))
  .rejects.toMatchObject({ code: 'DECISION_VERSION_CONFLICT', status: 409,
    decision: { id: d.id, status: 'open', version: d.version } });
expect(pool.rows[0].status).toBe('open');
expect(pool.events).toHaveLength(0);
const r = await decisions.replyDecision(pool, d.id, { answer: 'A\n補充：照 A 做', expectedVersion: d.version });
expect(r.status).toBe('decided');
expect(r.state).toBe('answered');
expect(pool.events).toHaveLength(1);
});
test('duplicate resend of same answer is idempotent receipt, different answer never overwrites', async () => {
const pool = fakePool();
const d = await decisions.createDecision(pool, 'commander', { taskId: 15, title: 't', question: 'q?' });
await decisions.replyDecision(pool, d.id, { answer: 'B', expectedVersion: d.version });
const again = await decisions.replyDecision(pool, d.id, { answer: 'B', expectedVersion: d.version });
expect(again.duplicate).toBe(true);
expect(again.answer).toBe('B');
expect(pool.events).toHaveLength(1);
await expect(decisions.replyDecision(pool, d.id, { answer: 'A' }))
  .rejects.toMatchObject({ code: 'DECISION_ALREADY_DECIDED',
    decision: { id: d.id, status: 'decided', answer: 'B' } });
expect(pool.rows[0].answer).toBe('B');
expect(pool.events).toHaveLength(1);
});
test('getDecision returns latest; withdrawn (missing) is explicit 404; bad version shape rejected', async () => {
const pool = fakePool();
const d = await decisions.createDecision(pool, 'commander', { taskId: 15, title: 't', question: 'q?' });
const latest = await decisions.getDecision(pool, d.id);
expect(latest).toMatchObject({ id: d.id, status: 'open', state: 'pending', version: d.version });
await expect(decisions.getDecision(pool, 9999)).rejects.toMatchObject({ code: 'DECISION_NOT_FOUND', status: 404 });
await expect(decisions.replyDecision(pool, 9999, { answer: 'A' })).rejects.toMatchObject({ code: 'DECISION_NOT_FOUND' });
await expect(decisions.replyDecision(pool, d.id, { answer: 'A', expectedVersion: 'x' }))
  .rejects.toMatchObject({ code: 'DECISION_SHAPE' });
expect(pool.rows[0].status).toBe('open');
});
});
