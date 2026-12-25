/**
* 看板 #23: Agent 動態加上看板任務卡 — 後端附帶精簡任務（權限）、狀態→節點、+N、排序、重播順序、escape。
* Synthetic data only.
*/
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const hubTasks = require('../../aihankapps-hub-tasks');

const NOW = Date.UTC(2026, 11, 15, 5, 0, 0);
const MIN = 60000, HOUR = 3600000;
const ATTACK = '<img src=x onerror="alert(1)">';

function page() {
const code = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'AiHankApps', 'shared', 'agents-constellation.js'), 'utf8');
const sandbox = { window: {}, Date, Intl, console};
vm.runInNewContext(code, sandbox, { filename: 'agents-constellation.js'});
return sandbox.window.HubAgents;
}

const task = (extra = {}) => ({ id: 1, title: '任務', status: 'open', assigned: null, claimedBy: null, coder: null, reviewer: null,
priority: 'P1', updatedAt: NOW, lastEventAt: NOW, events: [],...extra});

describe('backend compact tasks for /data agents', () => {
test('compactTask keeps only the fields the galaxy needs and parses 指定 muse', () => {
const row = { id: 23, title: '【指定 muse-1】中樞動畫 ' + ATTACK, status: 'claimed', claimed_by: 'muse-1',
coder: null, priority: 'P1', updated_at: new Date(NOW), requirements: 'secret-ish long text'};
const out = hubTasks.compactTask(row, [{ actor: 'muse-1', from_status: 'open', to_status: 'claimed', note: '接了', at: new Date(NOW)}]);
expect(out).toEqual({ id: 23, title: row.title, status: 'claimed', assigned: 'muse-1', claimedBy: 'muse-1',
coder: null, reviewer: null, priority: 'P1', updatedAt: NOW, lastEventAt: NOW,
events: [{ actor: 'muse-1', from: 'open', to: 'claimed', note: '接了', at: NOW}]});
expect(JSON.stringify(out)).not.toContain('requirements');
});

test('attachTasks only attaches for a task reader; otherwise visible=false and no titles', async () => {
const items = [task({ title: '不可外流的標題'})];
const payload = () => ({ sources: { imports: { collectors: { agents: { agents: { v: 1}}}}}});
const denied = payload();
await hubTasks.attachTasks(denied, { canReadTasks: false, load: async () => items});
expect(denied.sources.imports.collectors.agents.tasks).toEqual({ visible: false, items: []});
expect(JSON.stringify(denied)).not.toContain('不可外流的標題');
const allowed = payload();
await hubTasks.attachTasks(allowed, { canReadTasks: true, load: async () => items});
expect(allowed.sources.imports.collectors.agents.tasks.visible).toBe(true);
expect(allowed.sources.imports.collectors.agents.tasks.items).toHaveLength(1);
});
});

describe('galaxy task cards', () => {
const A = page();
test('status → holder node', () => {
expect(A.taskHolder(task({ status: 'open', assigned: 'muse-3'}))).toBe('muse-3');
expect(A.taskHolder(task({ status: 'open'}))).toBe('commander');
expect(A.taskHolder(task({ status: 'claimed', claimedBy: 'muse-1'}))).toBe('muse-1');
expect(A.taskHolder(task({ status: 'reviewing', claimedBy: 'muse-2'}))).toBe('muse-2');
expect(A.taskHolder(task({ status: 'verifying', claimedBy: 'muse-2'}))).toBe('muse-2');
expect(A.taskHolder(task({ status: 'coding', claimedBy: 'muse-1', coder: 'dot'}))).toBe('dot');
expect(A.taskHolder(task({ status: 'awaiting_acceptance', claimedBy: 'muse-1'}))).toBe('commander');
expect(A.taskHolder(task({ status: 'blocked', claimedBy: 'muse-4'}))).toBe('muse-4');
});

test('more than 3 cards on a node collapse to +N', () => {
const items = [1, 2, 3, 4, 5].map(id => task({ id, status: 'claimed', claimedBy: 'muse-1'}));
const grouped = A.groupTaskCards(items);
expect(grouped['muse-1'].shown).toHaveLength(3);
expect(grouped['muse-1'].more).toBe(2);
});

test('amber: open >30m, reviewing/verifying >1h without a new event', () => {
expect(A.taskTone(task({ status: 'open', lastEventAt: NOW - 31 * MIN}), NOW)).toBe('amber');
expect(A.taskTone(task({ status: 'open', lastEventAt: NOW - 29 * MIN}), NOW)).toBe('open');
expect(A.taskTone(task({ status: 'reviewing', claimedBy: 'muse-1', lastEventAt: NOW - 61 * MIN}), NOW)).toBe('amber');
expect(A.taskTone(task({ status: 'awaiting_acceptance', claimedBy: 'muse-1', lastEventAt: NOW}), NOW)).toBe('awaiting');
});

test('task flow order: awaiting first, amber next, then last updated; closed last', () => {
const items = [
task({ id: 1, status: 'claimed', claimedBy: 'muse-1', lastEventAt: NOW}),
task({ id: 2, status: 'awaiting_acceptance', claimedBy: 'muse-1', lastEventAt: NOW - HOUR}),
task({ id: 3, status: 'open', lastEventAt: NOW - 40 * MIN}),
task({ id: 4, status: 'accepted', claimedBy: 'muse-1', lastEventAt: NOW}),
];
expect(A.sortTaskFlow(items, NOW).map(t => t.id)).toEqual([2, 3, 1, 4]);
});

test('replay: last 60 minutes of events in time order, holder before → after', () => {
const items = [task({ id: 9, status: 'awaiting_acceptance', claimedBy: 'muse-1', events: [
{ actor: 'commander', from: null, to: 'open', at: NOW - 50 * MIN},
{ actor: 'muse-1', from: 'open', to: 'claimed', at: NOW - 40 * MIN},
{ actor: 'muse-1', from: 'claimed', to: 'coding', at: NOW - 30 * MIN},
{ actor: 'dot', from: 'coding', to: 'reviewing', at: NOW - 20 * MIN},
{ actor: 'muse-1', from: 'reviewing', to: 'awaiting_acceptance', at: NOW - 10 * MIN},
{ actor: 'commander', from: 'awaiting_acceptance', to: 'accepted', at: NOW - 90 * MIN},
]})];
const steps = A.replaySteps(items, NOW);
expect(steps.map(s => s.to)).toEqual(['open', 'claimed', 'coding', 'reviewing', 'awaiting_acceptance']);
expect(steps.map(s => s.holder)).toEqual(['commander', 'muse-1', 'dot', 'muse-1', 'commander']);
});

test('titles and event notes are escaped as text', () => {
const html = A.taskFlowHtml([task({ id: 5, title: ATTACK, status: 'claimed', claimedBy: 'muse-1'})], NOW);
expect(html).not.toContain('<img');
expect(html).toContain('&lt;img');
const detail = A.taskDetailHtml(task({ id: 5, title: ATTACK, status: 'claimed', claimedBy: 'muse-1',
events: [{ actor: 'muse-1', from: 'open', to: 'claimed', note: ATTACK, at: NOW}]}), NOW);
expect(detail).not.toContain('<img');
expect(detail).toContain('&lt;img');
});

test('no task data → login hint, no cards', () => {
expect(A.taskFlowHtml(null, NOW)).toContain('登入後可看任務');
expect(A.taskCardsHtml(null, {}, NOW)).toBe('');
});

// 驗收退回修（12/15）：列跑位、小卡蓋節點、重播路線
const css = () => fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'AiHankApps', 'shared', 'agents-constellation.css'), 'utf8');

test('task flow rows do not use the galaxy node enter animation (translate -50%,-50%)', () => {
const trow = /\.ag-trow\{[^}]*\}/.exec(css());
expect(trow).not.toBeNull();
expect(trow[0]).not.toContain('ag-enter');
});

test('task cards sit outside the holder node circle', () => {
const W = 780;
const nodes = [
{ id: 'commander', kind: 'commander', x: 390, y: 390, r: 82, name: null },
{ id: 'muse-1', kind: 'agent', x: 593, y: 390, r: 47, name: { l: 569, r: 617, t: 441, b: 485 } },
{ id: 'p-fb', kind: 'platform', x: 725, y: 390, r: 41, name: { l: 705, r: 745, t: 435, b: 467 } },
];
const items = [24, 30, 32].map(id => task({ id, status: 'awaiting_acceptance', claimedBy: 'muse-7' }))
.concat([23, 27].map(id => task({ id, status: 'claimed', claimedBy: 'muse-1' })));
const placed = A.placeTaskCards(items, nodes, W, () => ({ w: 91, h: 21 }));
expect(placed.filter(c => c.id != null)).toHaveLength(5);
placed.forEach(c => {
nodes.forEach(n => {
const nx = Math.max(c.x - c.w / 2, Math.min(n.x, c.x + c.w / 2));
const ny = Math.max(c.y - c.h / 2, Math.min(n.y, c.y + c.h / 2));
expect(Math.hypot(nx - n.x, ny - n.y)).toBeGreaterThanOrEqual(n.r - 0.5);
});
});
});

test('replay steps start from the previous holder, only dispatch starts at commander', () => {
const items = [task({ id: 9, status: 'awaiting_acceptance', claimedBy: 'muse-1', coder: 'dot', events: [
{ actor: 'commander', from: null, to: 'open', at: NOW - 50 * MIN},
{ actor: 'muse-1', from: 'open', to: 'claimed', at: NOW - 40 * MIN},
{ actor: 'muse-1', from: 'claimed', to: 'coding', at: NOW - 30 * MIN},
{ actor: 'dot', from: 'coding', to: 'reviewing', at: NOW - 20 * MIN},
{ actor: 'muse-1', from: 'reviewing', to: 'awaiting_acceptance', at: NOW - 10 * MIN},
]})];
const steps = A.replaySteps(items, NOW);
expect(steps.map(s => s.fromHolder)).toEqual(['commander', 'commander', 'muse-1', 'dot', 'muse-1']);
expect(steps.map(s => s.holder)).toEqual(['commander', 'muse-1', 'dot', 'muse-1', 'commander']);
});

// 12/15 小修：同節點兩張寬版小卡（帶狀態文字約 91px）互相重疊、蓋住持有者的名稱/用量標籤（＋68億）
test('two wide cards on one node do not overlap, click area included', () => {
const W = 768;
const nodes = [
{ id: 'commander', kind: 'commander', x: 384, y: 384, r: 81, name: null },
{ id: 'muse-1', kind: 'agent', x: 584, y: 384, r: 46, name: { l: 560, r: 608, t: 434, b: 478 } },
{ id: 'p-fb', kind: 'platform', x: 714, y: 384, r: 40, name: { l: 694, r: 734, t: 428, b: 460 } },
];
const items = [task({ id: 23, status: 'claimed', claimedBy: 'muse-1' }),
task({ id: 27, status: 'reviewing', claimedBy: 'muse-1' })];
const placed = A.placeTaskCards(items, nodes, W, () => ({ w: 91, h: 21 }));
expect(placed).toHaveLength(2);
const [a, b] = placed;
// 框不相交，連可點範圍（至少 44×44，置中撐開）也分開
const hit = Math.abs(a.x - b.x) < (Math.max(a.w, 44) + Math.max(b.w, 44)) / 2 &&
Math.abs(a.y - b.y) < (Math.max(a.h, 44) + Math.max(b.h, 44)) / 2;
expect(hit).toBe(false);
});

test('cards avoid the holder name/usage label zone below the node', () => {
const W = 768;
const nodes = [
{ id: 'commander', kind: 'commander', x: 384, y: 384, r: 81, name: null },
{ id: 'muse-1', kind: 'agent', x: 584, y: 384, r: 46, name: { l: 560, r: 608, t: 434, b: 478 } },
{ id: 'p-fb', kind: 'platform', x: 714, y: 384, r: 40, name: { l: 694, r: 734, t: 428, b: 460 } },
];
const items = [23, 27].map(id => task({ id, status: 'claimed', claimedBy: 'muse-1' }));
const placed = A.placeTaskCards(items, nodes, W, () => ({ w: 91, h: 21 }));
placed.forEach(c => {
const hit = c.x - c.w / 2 < 608 && 560 < c.x + c.w / 2 && c.y - c.h / 2 < 478 && 434 < c.y + c.h / 2;
expect(hit).toBe(false);
});
});

// 第二次驗收退回（12/15）：小卡貼持有者圓外緣、離持有者最近、不蓋節點圓/名稱、互不重疊；
// 390 每節點最多 2 張＋+N，768 以上 3 張。假資料 10 張（同 docs/pr-assets/hub-task23 假資料頁）在三種舞台寬各算一次。
const FAKE_NODES = [
{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' },
{ id: 'dot', kind: 'agent', label: 'dot', status: 'working' },
{ id: 'muse-1', kind: 'agent', label: 'muse-1', status: 'working' },
{ id: 'muse-4', kind: 'agent', label: 'muse-4', status: 'idle' },
{ id: 'muse-7', kind: 'agent', label: 'muse-7', status: 'working' },
{ id: 'p-fb', kind: 'platform', label: 'FB', status: 'ok' },
];
const FAKE_TASKS = [
task({ id: 23, status: 'claimed', assigned: 'muse-1', claimedBy: 'muse-1' }),
task({ id: 24, status: 'awaiting_acceptance', claimedBy: 'muse-7' }),
task({ id: 25, status: 'open', assigned: 'muse-4' }),
task({ id: 26, status: 'coding', claimedBy: 'muse-1', coder: 'dot' }),
task({ id: 27, status: 'reviewing', claimedBy: 'muse-1', coder: 'dot' }),
task({ id: 28, status: 'verifying', claimedBy: 'muse-7' }),
task({ id: 29, status: 'blocked', claimedBy: 'muse-4' }),
task({ id: 30, status: 'open' }),
task({ id: 31, status: 'accepted', claimedBy: 'muse-1' }),
task({ id: 32, status: 'awaiting_acceptance', claimedBy: 'muse-4' }),
];
// 舞台幾何（px）：節點位置照 layout 百分比，半徑照 CSS（總指揮 21%、Agent 12%、平台 10.5% 寬，窄版平台 12.5%），
// 名稱框在圓下方（.ag-name：名稱＋狀態＋額外符元約 48×44，平台約 40×32；總指揮名稱在圓內、無名稱框）
function fakeStage(W) {
const pos = A.layout({ nodes: FAKE_NODES, links: [{ from: 'muse-1', to: 'p-fb', kind: 'assign' }] });
return FAKE_NODES.map(n => {
const p = pos[n.id], x = p.x / 100 * W, y = p.y / 100 * W;
const r = (n.kind === 'commander' ? 0.105 : n.kind === 'agent' ? 0.06 : W <= 520 ? 0.0625 : 0.0525) * W;
const name = n.kind === 'commander' ? null
: { l: x - (n.kind === 'agent' ? 24 : 20), r: x + (n.kind === 'agent' ? 24 : 20),
t: y + r + 4, b: y + r + 4 + (W <= 520 ? 16 : n.kind === 'agent' ? 44 : 32) };
return { id: n.id, kind: n.kind, x, y, r, name };
});
}
// 小卡實際大小：寬版帶狀態文字（#27 審查中約 91px），窄版只剩 #編號約 36px
const fakeCardSize = (t, W) => W <= 520 ? { w: 36, h: 19 }
: { w: 58 + ({ open: 2, claimed: 3, coding: 4, reviewing: 3, verifying: 3, awaiting_acceptance: 3, blocked: 2 }[t.status] || 3) * 11, h: 21 };
const rectOf = c => ({ l: c.x - c.w / 2, r: c.x + c.w / 2, t: c.y - c.h / 2, b: c.y + c.h / 2 });
const rectsHit = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;

[366, 731, 780].forEach(W => {
test('card placement at stage ' + W + ': no overlap, no node/name cover, nearest holder', () => {
const nodes = fakeStage(W);
const placed = A.placeTaskCards(FAKE_TASKS, nodes, W, t => fakeCardSize(t, W));
const cards = placed.filter(c => c.id != null), mores = placed.filter(c => c.more);
// 每張未結案都有交代：顯示出來，或算進持有者的 +N
const open = FAKE_TASKS.filter(t => t.status !== 'accepted');
expect(cards.length + mores.reduce((s, c) => s + c.more, 0)).toBe(open.length);
// 每節點上限：390 最多 2 張，768 以上 3 張
const limit = W <= 520 ? 2 : 3; // 366 窄版 2 張，731/780 寬版 3 張
nodes.forEach(n => expect(cards.filter(c => c.holder === n.id).length).toBeLessThanOrEqual(limit));
// (a) 任兩張小卡（含 +N）的框不相交
placed.forEach((a, i) => placed.slice(i + 1).forEach(b => expect(rectsHit(rectOf(a), rectOf(b))).toBe(false)));
placed.filter(c => !c.overflow).forEach(c => { // overflow 按鈕實際渲染在星系外總數列，零重疊（瀏覽器驗）
const rect = rectOf(c);
// 不超出舞台
expect(rect.l).toBeGreaterThanOrEqual(-0.5); expect(rect.r).toBeLessThanOrEqual(W + 0.5);
expect(rect.t).toBeGreaterThanOrEqual(-0.5); expect(rect.b).toBeLessThanOrEqual(W + 0.5);
nodes.forEach(n => {
// (b) 不與任何節點的圓相交（框上離圓心最近的點在圓外）
const nx = Math.max(rect.l, Math.min(n.x, rect.r)), ny = Math.max(rect.t, Math.min(n.y, rect.b));
expect(Math.hypot(nx - n.x, ny - n.y)).toBeGreaterThanOrEqual(n.r - 0.5);
// (b) 不與名稱框相交
if (n.name) expect(rectsHit(rect, n.name)).toBe(false);
});
// (c) 離持有者圓邊比離任何其他節點圓邊都近（第四次驗收：圓邊到圓邊比）
const holder = nodes.find(n => n.id === c.holder);
const gapOf = n => Math.hypot(Math.max(rect.l, Math.min(n.x, rect.r)) - n.x,
Math.max(rect.t, Math.min(n.y, rect.b)) - n.y) - n.r;
if (!c.corner) nodes.forEach(n => { if (n.id !== c.holder) expect(gapOf(holder)).toBeLessThan(gapOf(n)); });
});
});
});


// 第三次驗收退回（12/15）：障礙標籤、+N 尾巴不丟、WebKit 切名稱、重播、可點 44、名稱間距 6px
test('stage does not clip names on WebKit; only .ag clips horizontally', () => {
const stage = /\.ag-stage\{[^}]*\}/.exec(css());
expect(stage).not.toBeNull();
expect(stage[0]).not.toContain('overflow:clip');
expect(stage[0]).not.toContain('overflow-clip-margin');
expect(/\.ag\{[^}]*overflow-x:clip/.test(css())).toBe(true);
});

test('task card click area is at least 44x44', () => {
const after = /\.ag-tcard::after\{[^}]*\}/.exec(css());
expect(after).not.toBeNull();
expect(after[0]).toContain('max(100%,44px)');
});

test('replay button sits in the header row, not on the stage or in the task flow header (fifth review C/D)', () => {
expect(A.taskFlowHtml([task({ id: 5, status: 'claimed', claimedBy: 'muse-1' })], NOW)).not.toContain('ag-replay');
const snap = { v: 1, asOf: NOW, nodes: FAKE_NODES, links: [], events: [] };
const html = A.pageHtml(snap, '', { visible: true, items: [task({ id: 5, status: 'claimed', claimedBy: 'muse-1' })] });
const stageAt = html.indexOf('ag-stage'), replayAt = html.indexOf('ag-replay'), flowAt = html.indexOf('ag-tflow');
expect(replayAt).toBeLessThan(stageAt);
expect(replayAt).toBeLessThan(flowAt);
});

test('replay click always plays (never toggles back to overview)', () => {
expect(A.clickAction(['replay', null], 'replay', null)).toBe('show');
expect(A.clickAction(['node', 'muse-1'], 'node', 'muse-1')).toBe('overview');
expect(A.clickAction(null, 'replay', null)).toBe('show');
});

test('replay plan: invisible until its turn, ends on the real card spot, starts on previous holder rim', () => {
const nodes = fakeStage(366);
const placed = A.placeTaskCards(FAKE_TASKS, nodes, 366, t => fakeCardSize(t, 366));
const steps = [{ id: 23, at: NOW, from: 'open', to: 'claimed', fromHolder: 'commander', holder: 'muse-1' },
{ id: 24, at: NOW, from: 'reviewing', to: 'awaiting_acceptance', fromHolder: 'muse-7', holder: 'commander' }];
const plan = A.replayPlan(steps, placed, nodes);
expect(plan).toHaveLength(2);
plan.forEach((p, i) => {
expect(p.fill).toBe('both');
const spot = placed.find(c => c.id === steps[i].id) || placed.find(c => c.holder === steps[i].holder && c.more);
expect(p.target.x).toBe(spot.x); expect(p.target.y).toBe(spot.y);
const from = nodes.find(n => n.id === steps[i].fromHolder);
expect(Math.abs(Math.hypot(p.from.x - from.x, p.from.y - from.y) - from.r)).toBeLessThan(0.6);
});
});

test('+N becomes a tail on the last shown card and is never dropped (33x19 and 34x20)', () => {
[366, 731, 780].forEach(W => {
const nodes = fakeStage(W);
[{ w: 33, h: 19 }, { w: 34, h: 20 }].forEach(size => {
// 總指揮 3 張等驗收（366 只顯示 2 張，尾巴 +1）；muse-1 5 張（寬版 3 張＋尾巴 +2）
const items = [23, 24, 25].map(id => task({ id, status: 'awaiting_acceptance', claimedBy: 'muse-7' }))
.concat([31, 32, 33, 34, 35].map(id => task({ id, status: 'claimed', claimedBy: 'muse-1' })));
const sizeOf = (t, more) => ({ w: size.w + (more ? 22 : 0), h: size.h });
const placed = A.placeTaskCards(items, nodes, W, sizeOf, []);
const shown = placed.filter(c => c.id != null);
expect(shown.length + placed.reduce((s, c) => s + (c.more || 0), 0)).toBe(items.length);
['commander', 'muse-1'].forEach(h => {
const mine = shown.filter(c => c.holder === h);
const tail = mine.filter(c => c.more);
const badge = placed.filter(c => c.badge && c.holder === h);
const total = h === 'commander' ? 3 : 5;
if (mine.length === total) { expect(tail).toHaveLength(0); expect(badge).toHaveLength(0); }
else if (mine.length) { expect(tail).toHaveLength(1); expect(badge).toHaveLength(0); }
else expect(badge).toHaveLength(1);
});
});
});
});

// 真實版面：總指揮＋內環 11 Agent＋外環 6；dispatch 11（8 條 perHour>0）、assign 4、standby 2；
// 任務＝總指揮 3 張等驗收、7 個 Agent 各 1 張。障礙＝連線標籤（.ag-chip）與飛輪標籤（.ag-flychip）實際框。
const REAL_NODES = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' }]
.concat(['muse-1', 'muse-2', 'muse-3', 'muse-4', 'muse-5', 'muse-6', 'muse-7', 'muse-8', 'muse-9', 'muse-10', 'dot']
.map(id => ({ id, kind: 'agent', label: id, status: 'working' })))
.concat([{ id: 'p-fb', kind: 'platform', label: 'FB＋Threads' }, { id: 'p-ruten', kind: 'platform', label: '露天' },
{ id: 'p-dcard', kind: 'platform', label: 'Dcard' }, { id: 'p-rot', kind: 'platform', label: '旋轉拍賣' },
{ id: 't-hub', kind: 'tool', label: 'Agent 工作總站' }, { id: 't-check', kind: 'tool', label: '上架核對' }]
.map(n => ({ ...n, status: 'ok' })));
const REAL_LINKS = REAL_NODES.filter(n => n.kind === 'agent')
.map((n, i) => ({ from: 'commander', to: n.id, kind: 'dispatch', perHour: i < 8 ? 8 : 0 }))
.concat([{ from: 'muse-1', to: 'p-fb', kind: 'assign', label: '主力' }, { from: 'muse-5', to: 'p-ruten', kind: 'assign', label: '主力' },
{ from: 'muse-6', to: 'p-dcard', kind: 'assign', label: '主力' }, { from: 'muse-7', to: 'p-rot', kind: 'assign', label: '主力' },
{ from: 'muse-4', to: 'p-fb', kind: 'standby', label: '備用' }, { from: 'muse-8', to: 'p-ruten', kind: 'standby', label: '備用' }]);
const REAL_TASKS = [23, 24, 25].map(id => task({ id, status: 'awaiting_acceptance', claimedBy: 'muse-1' }))
.concat(['muse-1', 'muse-2', 'muse-3', 'muse-4', 'muse-5', 'muse-6', 'muse-7']
.map((h, i) => task({ id: 31 + i, status: i % 2 ? 'reviewing' : 'claimed', claimedBy: h })));
function realStage(W) {
const snap = { nodes: REAL_NODES, links: REAL_LINKS };
const pos = A.layout(snap), nodes = A.stageNodes(snap, W);
const obstacles = [];
REAL_LINKS.forEach(l => {
if (l.kind === 'dispatch' && !l.perHour) return;
const a = pos[l.from], b = pos[l.to], f = l.kind === 'dispatch' ? 0.45 : 0.5;
const x = (a.x + (b.x - a.x) * f) / 100 * W, y = (a.y + (b.y - a.y) * f) / 100 * W;
obstacles.push({ l: x - 17, r: x + 17, t: y - 9, b: y + 9 });
});
// 飛輪標籤：頭兩個 Agent 中間、半徑 26%
const agents = REAL_NODES.filter(n => n.kind === 'agent').map(n => pos[n.id]);
const fa = (agents[0].a + agents[1].a) / 2 * Math.PI / 180;
const fx = (50 + 26 * Math.cos(fa)) / 100 * W, fy = (50 + 26 * Math.sin(fa)) / 100 * W;
obstacles.push({ l: fx - 28, r: fx + 28, t: fy - 11, b: fy + 11 });
return { nodes, obstacles };
}
[366, 731, 780].forEach(W => {
[{ w: 33, h: 19 }, { w: 34, h: 20 }].forEach(size => {
test('real layout stage ' + W + ' card ' + size.w + 'x' + size.h + ': no circle/name6/chip/flychip cover, +N accounted', () => {
const { nodes, obstacles } = realStage(W);
const sizeOf = (t, more) => ({ w: size.w + (more ? 22 : 0), h: size.h });
const placed = A.placeTaskCards(REAL_TASKS, nodes, W, sizeOf, obstacles);
const shown = placed.filter(c => c.id != null);
// 每張未結案：顯示，或算進看得到的 +N（尾巴/徽章）
expect(shown.length + placed.reduce((s, c) => s + (c.more || 0), 0)).toBe(REAL_TASKS.length);
const hidden = new Set(placed.hiddenObstacles || []);
placed.filter(c => !c.overflow).forEach(c => { // overflow 按鈕實際渲染在星系外總數列，零重疊（瀏覽器驗）
const rect = rectOf(c);
nodes.forEach(n => {
const nx = Math.max(rect.l, Math.min(n.x, rect.r)), ny = Math.max(rect.t, Math.min(n.y, rect.b));
if (!(c.overflow && n.id === c.holder)) expect(Math.hypot(nx - n.x, ny - n.y)).toBeGreaterThanOrEqual(n.r - 0.5);
if (n.name) { // 名稱至少 6px（光圈算進卡框，實作留更多）
const gapX = Math.max(n.name.l - rect.r, rect.l - n.name.r);
const gapY = Math.max(n.name.t - rect.b, rect.t - n.name.b);
expect(Math.max(gapX, gapY)).toBeGreaterThanOrEqual(6 - 0.5);
}
});
// 連線/飛輪標籤：不重疊，或那個標籤被收起來（hiddenObstacles）
obstacles.forEach((o, i) => { if (rectsHit(rect, o)) expect(hidden.has(i)).toBe(true); });
// 離持有者最近；徽章例外（只碰自己圓環邊、不碰別的節點/名稱/標籤）
const holder = nodes.find(n => n.id === c.holder);
const dh = Math.hypot(c.x - holder.x, c.y - holder.y);
if (c.badge) {
const nx = Math.max(rect.l, Math.min(holder.x, rect.r)), ny = Math.max(rect.t, Math.min(holder.y, rect.b));
expect(Math.hypot(nx - holder.x, ny - holder.y)).toBeLessThanOrEqual(holder.r + 14);
} else if (!c.corner) nodes.forEach(n => { if (n.id !== c.holder) {
const g = m => Math.hypot(Math.max(rect.l, Math.min(m.x, rect.r)) - m.x,
Math.max(rect.t, Math.min(m.y, rect.b)) - m.y) - m.r;
expect(g(holder)).toBeLessThan(g(n)); } });
});
// 可點範圍（44×44）互不相交
shown.forEach((a, i) => shown.slice(i + 1).forEach(b => {
const hit = Math.abs(a.x - b.x) < (Math.max(a.w, 44) + Math.max(b.w, 44)) / 2 - 0.5 &&
Math.abs(a.y - b.y) < (Math.max(a.h, 44) + Math.max(b.h, 44)) / 2 - 0.5;
expect(hit).toBe(false);
}));
});
});
});

// 第四次驗收退回（12/15，看板 #39）：9 點。名稱框用瀏覽器量到的寬度，尾巴用實際寬（+16）。
const NAME_W = { 'p-fb': 57.6, 't-hub': 68.4, 'p-rot': 44, 't-check': 44, 'p-ruten': 22, 'p-dcard': 36 };
function realStage2(W) {
const snap = { nodes: REAL_NODES, links: REAL_LINKS };
const pos = A.layout(snap);
const nameBoxes = {};
REAL_NODES.forEach(n => {
const p = pos[n.id], x = p.x / 100 * W, y = p.y / 100 * W, r = p.d / 2 / 100 * W;
const w = NAME_W[n.id] || (n.kind === 'agent' ? 48 : 40);
nameBoxes[n.id] = { l: x - w / 2, r: x + w / 2, t: y + r + 4, b: y + r + 4 + (W <= 520 ? 16 : 44) };
});
const nodes = A.stageNodes(snap, W, nameBoxes);
const obstacles = [];
if (W > 520) REAL_LINKS.forEach(l => {
if (l.kind === 'dispatch' && !l.perHour) return;
const a = pos[l.from], b = pos[l.to], f = l.kind === 'dispatch' ? 0.45 : 0.5;
const x = (a.x + (b.x - a.x) * f) / 100 * W, y = (a.y + (b.y - a.y) * f) / 100 * W;
obstacles.push({ l: x - 17, r: x + 17, t: y - 9, b: y + 9 });
});
const agents = REAL_NODES.filter(n => n.kind === 'agent').map(n => pos[n.id]);
const fa = (agents[0].a + agents[1].a) / 2 * Math.PI / 180;
const fx = (50 + 26 * Math.cos(fa)) / 100 * W, fy = (50 + 26 * Math.sin(fa)) / 100 * W;
obstacles.push({ l: fx - 28, r: fx + 28, t: fy - 11, b: fy + 11, keep: true });
return { nodes, obstacles };
}
const accountedIds = placed => placed.flatMap(c => (c.id != null ? [c.id] : []).concat(c.ids || []));
const size2 = W => (t, more) => W <= 520 ? { w: 34 + (more ? 16 : 0), h: 20 } : { w: 72 + (more ? 16 : 0), h: 21 };
const DIST = {
real: REAL_TASKS,
muse1one: [task({ id: 31, status: 'claimed', claimedBy: 'muse-1' })],
cmd4: [23, 24, 25].map(id => task({ id, status: 'awaiting_acceptance', claimedBy: 'muse-1' }))
.concat([task({ id: 26, status: 'open' })]),
six: [41, 42, 43, 44, 45, 46].map(id => task({ id, status: 'claimed', claimedBy: 'muse-5' })),
};
[304, 334, 366, 406, 646, 699, 731, 780].forEach(W => {
Object.entries(DIST).forEach(([name, items]) => {
test('fourth review accounting ' + name + ' stage ' + W + ': every open task shown or in a visible +N', () => {
const { nodes, obstacles } = realStage2(W);
const placed = A.placeTaskCards(items, nodes, W, size2(W), obstacles);
expect(accountedIds(placed).sort((a, b) => a - b)).toEqual(items.map(t => t.id).sort((a, b) => a - b));
// 每位持有者：顯示＋尾巴/徽章 N ＝手上未結案（放不下的進總指揮旁「還有 N 張」，以 accountedIds 總帳為準）
expect(placed.reduce((s2, c) => s2 + (c.id != null ? 1 : 0) + (c.more || 0), 0)).toBe(items.length);
// 徽章離主人圓邊比離任何別的節點近（圓邊到圓邊），且不落在別張小卡可點範圍
placed.filter(c => c.badge && !c.overflow).forEach(c => {
const rect = rectOf(c), holder = nodes.find(n => n.id === c.holder);
const gap = n => Math.hypot(Math.max(rect.l, Math.min(n.x, rect.r)) - n.x,
Math.max(rect.t, Math.min(n.y, rect.b)) - n.y) - n.r;
nodes.forEach(n => { if (n.id !== c.holder) expect(gap(holder)).toBeLessThan(gap(n)); });
placed.filter(o => o !== c && o.id != null).forEach(o => {
const hit = Math.abs(c.x - o.x) < (44 + Math.max(o.w, 44)) / 2 - 0.5 &&
Math.abs(c.y - o.y) < (44 + Math.max(o.h, 44)) / 2 - 0.5;
expect(hit).toBe(false);
});
});
if (name === 'cmd4' && W <= 406) {
// 手機寬總指揮有等驗收時，至少 1 張有編號的等驗收卡看得到
expect(placed.some(c => c.holder === 'commander' && c.id != null)).toBe(true);
}
});
});
});

test('fourth review: placement is deterministic at the same stage width', () => {
const { nodes, obstacles } = realStage2(646);
const a = A.placeTaskCards(REAL_TASKS, nodes, 646, size2(646), obstacles);
const b = A.placeTaskCards(REAL_TASKS, nodes, 646, size2(646), obstacles);
expect(b).toEqual(a);
});

test('fourth review: stageNodes radii come from layout (many agents shrink)', () => {
const many = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' }]
.concat(Array.from({ length: 16 }, (_, i) => ({ id: 'muse-' + (i + 1), kind: 'agent', label: 'muse-' + (i + 1), status: 'working' })));
const snap = { nodes: many, links: [] };
const pos = A.layout(snap), nodes = A.stageNodes(snap, 646);
nodes.forEach(n => expect(Math.abs(n.r - pos[n.id].d / 2 / 100 * 646)).toBeLessThan(0.01));
});

test('fourth review: multi-step replay flies to each step holder, last lands on card, accepted checks at center', () => {
// 桌面寬 646：總指揮的等驗收卡放得下（#289 太陽中心球 36 後，366／406 寬放不下、卡 42 進 overflow，
// 那一路徑由第六次驗收「overflow 飛持有者節點邊」覆蓋；這裡驗「最後一步落在卡上」）。
const { nodes, obstacles } = realStage2(646);
const items = [task({ id: 42, status: 'awaiting_acceptance', claimedBy: 'muse-5', coder: 'dot', events: [
{ actor: 'muse-5', from: 'open', to: 'claimed', at: NOW - 50 * MIN },
{ actor: 'muse-5', from: 'claimed', to: 'coding', at: NOW - 40 * MIN },
{ actor: 'dot', from: 'coding', to: 'reviewing', at: NOW - 30 * MIN },
{ actor: 'muse-5', from: 'reviewing', to: 'awaiting_acceptance', at: NOW - 20 * MIN },
{ actor: 'muse-5', from: 'reviewing', to: 'reviewing', at: NOW - 15 * MIN, note: '留言不是換狀態' },
]}), task({ id: 40, status: 'accepted', claimedBy: 'muse-2', events: [
{ actor: 'commander', from: 'awaiting_acceptance', to: 'accepted', at: NOW - 10 * MIN },
]})];
const steps = A.replaySteps(items, NOW);
expect(steps).toHaveLength(5); // 留言（from=to）不重播
const placed = A.placeTaskCards(items, nodes, 646, size2(646), obstacles);
const plan = A.replayPlan(steps, placed, nodes);
const near = (p, id) => { const n = nodes.find(x => x.id === id);
return Math.hypot(p.target.x - n.x, p.target.y - n.y); };
expect(near(plan[0], 'muse-5')).toBeLessThan(nodes.find(n => n.id === 'muse-5').r + 30);
expect(near(plan[1], 'dot')).toBeLessThan(nodes.find(n => n.id === 'dot').r + 30);
expect(near(plan[2], 'muse-5')).toBeLessThan(nodes.find(n => n.id === 'muse-5').r + 30);
const spot = placed.find(c => c.id === 42) || placed.find(c => c.holder === 'commander' && c.more);
expect(plan[3].target).toEqual({ x: spot.x, y: spot.y });
const cmd = nodes.find(n => n.id === 'commander');
expect(plan[4].target).toEqual({ x: cmd.x, y: cmd.y });
expect(plan[4].check).toBe(true);
});

test('fourth review: task flow row classes are ag- prefixed, 指定 prefix stripped, short holder shown', () => {
const html = A.taskFlowHtml([task({ id: 39, title: '【指定 muse-12】接手看板任務卡動畫修第四次驗收九點', status: 'claimed', claimedBy: 'muse-12' })], NOW);
expect(html).toContain('ag-now');
expect(html).toContain('ag-done');
expect(html).not.toContain('class="now"');
expect(html).not.toContain('class="done"');
expect(html).toContain('接手看板任務卡動畫');
expect(html).not.toContain('【指定 muse-12】接手');
expect(html).toContain('>M12<');
});

test('fourth review: task read failure is visible, not "no open tasks"', () => {
const html = A.taskFlowHtml({ visible: true, error: true, items: [] }, NOW);
expect(html).toContain('讀不到');
expect(html).not.toContain('目前沒有未結案任務');
});

test('fourth review: assignedOf recognises any muse number', () => {
expect(hubTasks.assignedOf('【指定 muse-11】x')).toBe('muse-11');
expect(hubTasks.assignedOf('【指定 muse-14】x')).toBe('muse-14');
expect(hubTasks.assignedOf('【指定 muse-30】x')).toBe('muse-30');
});

test('fourth review: loadCompact events are old→new and detail shows newest first', async () => {
const evs = [1, 2, 3].map(i => ({ id: i, actor: 'muse-1', from_status: 'open', to_status: 'claimed',
note: 'e' + i, at: new Date(NOW - (4 - i) * MIN) }));
const pool = { connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
query: async () => ({ rows: [{ id: 23, title: 't', status: 'claimed', claimed_by: 'muse-1', coder: null,
priority: 'P1', updated_at: new Date(NOW), last_event_at: new Date(NOW), events: evs }] }) };
const out = await hubTasks.loadCompact(pool, () => NOW);
expect(out[0].events.map(e => e.note)).toEqual(['e1', 'e2', 'e3']);
const detail = A.taskDetailHtml(out[0], NOW);
expect(detail.indexOf('e3')).toBeLessThan(detail.indexOf('e1'));
});

test('fourth review: attachTasks load failure marks error instead of empty', async () => {
const payload = { sources: { imports: { collectors: { agents: { agents: {} } } } } };
await hubTasks.attachTasks(payload, { canReadTasks: true, load: async () => { throw new Error('db down'); } });
expect(payload.sources.imports.collectors.agents.tasks).toEqual({ visible: true, error: true, items: [] });
});

test('fourth review: second mount with same data does not replay again', () => {
const steps = [{ id: 1, at: NOW, from: 'open', to: 'claimed', fromHolder: 'commander', holder: 'muse-1' }];
expect(A.freshReplaySteps(steps)).toHaveLength(1);
A.markReplayed(steps);
expect(A.freshReplaySteps(steps)).toHaveLength(0);
expect(A.freshReplaySteps([{ ...steps[0], at: NOW + MIN }])).toHaveLength(1);
});

test('fourth review css: breathing is halo only, replay button 44px, mobile holder visible, reduced-motion hides replay', () => {
const c = css();
expect(/\.ag-tcard\.tone-awaiting\{[^}]*ag-breathe/.test(c)).toBe(false);
expect(/\.ag-trow\.tone-awaiting\{[^}]*ag-breathe/.test(c)).toBe(false);
expect(/\.ag-replay\{[^}]*min-height:44px/.test(c)).toBe(true);
expect(/@media \(max-width:520px\)\{[^}]*\.ag-tholder\{display:none\}/.test(c)).toBe(false);
expect(/prefers-reduced-motion:reduce\)\{[\s\S]*?\.ag-replay\{display:none\}/.test(c)).toBe(true);
});

test('fourth review: badge is a clickable button; card click area does not eat chips', () => {
const snap = { v: 1, asOf: NOW, nodes: FAKE_NODES, links: [], events: [] };
const pos = A.layout(snap);
const html = A.taskCardsHtml({ visible: true, items: FAKE_TASKS }, pos, NOW);
expect(html).toContain('<button type="button" class="ag-tmore"');
expect(html).toContain('data-ag="taskmore"');
// 障礙標籤只被小卡可點範圍（44）蓋到、沒被卡框蓋到時：要嘛卡避開，要嘛標籤被收起來
const { nodes } = realStage2(731);
const chip = { l: 380, r: 414, t: 200, b: 218 };
const placed = A.placeTaskCards([task({ id: 31, status: 'claimed', claimedBy: 'muse-1' })], nodes, 731, size2(731), [chip]);
const card = placed.find(x => x.id === 31);
const clickHit = card && Math.abs(card.x - 397) < (Math.max(card.w, 44) + 34) / 2 &&
Math.abs(card.y - 209) < (Math.max(card.h, 44) + 18) / 2;
if (clickHit) expect(placed.hiddenObstacles).toContain(0);
});

// 第五次驗收退回（12/15，看板 #39）：3 結案飛入、7 返回還原、2 例外、A–E 手機寬新問題
const REAL15_NODES = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' }]
.concat(Array.from({ length: 14 }, (_, i) => 'muse-' + (i + 1)).concat(['dot'])
.map(id => ({ id, kind: 'agent', label: id, status: 'working' })))
.concat(REAL_NODES.filter(n => n.kind !== 'commander' && n.kind !== 'agent'));
const REAL15_LINKS = REAL15_NODES.filter(n => n.kind === 'agent')
.map((n, i) => ({ from: 'commander', to: n.id, kind: 'dispatch', perHour: i < 8 ? 8 : 0 }))
.concat(REAL_LINKS.filter(l => l.kind !== 'dispatch'));
function real15Stage(W) {
const snap = { nodes: REAL15_NODES, links: REAL15_LINKS };
const pos = A.layout(snap), nameBoxes = {};
REAL15_NODES.forEach(n => {
const p = pos[n.id], x = p.x / 100 * W, y = p.y / 100 * W, r = p.d / 2 / 100 * W;
const w = NAME_W[n.id] || 48;
nameBoxes[n.id] = { l: x - w / 2, r: x + w / 2, t: y + r + 4, b: y + r + 4 + (W <= 520 ? 16 : 44) };
});
const nodes = A.stageNodes(snap, W, nameBoxes), obstacles = [];
if (W > 520) REAL15_LINKS.forEach(l => {
if (l.kind === 'dispatch' && !l.perHour) return;
const a = pos[l.from], b = pos[l.to], f = l.kind === 'dispatch' ? 0.45 : 0.5;
const x = (a.x + (b.x - a.x) * f) / 100 * W, y = (a.y + (b.y - a.y) * f) / 100 * W;
obstacles.push({ l: x - 17, r: x + 17, t: y - 9, b: y + 9 });
});
return { nodes, obstacles };
}
const REAL15_TASKS = [23, 24, 25].map(id => task({ id, status: 'awaiting_acceptance', claimedBy: 'muse-1' }))
.concat(REAL15_NODES.filter(n => n.kind === 'agent').map((n, i) =>
task({ id: 31 + i, status: i % 3 === 2 ? 'reviewing' : 'claimed', claimedBy: n.id })));
// 點擊面積被吃掉比例：節點圓內被小卡/徽章可點範圍蓋住的取樣比例
function eatenRatio(placed, node) {
let inside = 0, eaten = 0;
for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) {
const x = node.x - node.r + 2 * node.r * i / 20, y = node.y - node.r + 2 * node.r * j / 20;
if (Math.hypot(x - node.x, y - node.y) > node.r) continue;
inside++;
if (placed.some(c => c.holder !== node.id &&
Math.abs(x - c.x) <= Math.max(c.w, 44) / 2 && Math.abs(y - c.y) <= Math.max(c.h, 44) / 2)) eaten++;
}
return inside ? eaten / inside : 0;
}
[304, 319, 334, 356, 374, 699, 646].forEach(W => {
test('fifth review A/B stage ' + W + ' (15 agents): no badge on others, click eaten <=8%, all accounted', () => {
const { nodes, obstacles } = real15Stage(W);
const placed = A.placeTaskCards(REAL15_TASKS, nodes, W, size2(W), obstacles);
expect(accountedIds(placed).sort((a, b) => a - b)).toEqual(REAL15_TASKS.map(t => t.id).sort((a, b) => a - b));
expect(placed.some(c => c.corner)).toBe(false); // 不再硬塞圓環角徽章
placed.filter(c => !c.overflow).forEach(c => { // overflow 按鈕實際渲染在星系外總數列，零重疊（瀏覽器驗）
const rect = rectOf(c);
nodes.forEach(n => {
if (n.id === c.holder) return;
const nx = Math.max(rect.l, Math.min(n.x, rect.r)), ny = Math.max(rect.t, Math.min(n.y, rect.b));
expect(Math.hypot(nx - n.x, ny - n.y)).toBeGreaterThanOrEqual(n.r - 0.5);
if (n.name) expect(rectsHit(rect, n.name)).toBe(false);
});
});
nodes.forEach(n => expect(eatenRatio(placed.filter(c => !c.overflow), n)).toBeLessThanOrEqual(0.08));
// 總指揮等驗收任何寬度至少第一張有編號
expect(placed.some(c => c.id === 23)).toBe(true);
});
});

test('fifth review 3: accepted step flies in from previous holder rim to commander center', () => {
const { nodes, obstacles } = realStage2(334);
const items = [task({ id: 42, status: 'accepted', claimedBy: 'muse-5', coder: 'dot', events: [
{ actor: 'muse-5', from: 'claimed', to: 'coding', at: NOW - 40 * MIN },
{ actor: 'dot', from: 'coding', to: 'reviewing', at: NOW - 30 * MIN },
{ actor: 'muse-5', from: 'reviewing', to: 'awaiting_acceptance', at: NOW - 20 * MIN },
{ actor: 'commander', from: 'awaiting_acceptance', to: 'accepted', at: NOW - 10 * MIN },
]})];
const steps = A.replaySteps(items, NOW);
const plan = A.replayPlan(steps, [], nodes);
const cmd = nodes.find(n => n.id === 'commander'), m5 = nodes.find(n => n.id === 'muse-5');
const last = plan[plan.length - 1];
expect(last.target).toEqual({ x: cmd.x, y: cmd.y });
expect(last.check).toBe(true);
expect(Math.hypot(last.from.x - cmd.x, last.from.y - cmd.y)).toBeGreaterThan(cmd.r);
expect(Math.abs(Math.hypot(last.from.x - m5.x, last.from.y - m5.y) - m5.r)).toBeLessThan(30);
// 中間落點在目標圓環邊，且離目標比離任何其他節點近至少 20px（圓邊比）
plan.slice(0, -1).forEach((p, i) => {
const holder = nodes.find(n => n.id === steps[i].holder);
const gap = n => Math.hypot(p.target.x - n.x, p.target.y - n.y) - n.r;
nodes.forEach(n => { if (n.id !== holder.id) expect(gap(n) - gap(holder)).toBeGreaterThanOrEqual(20 - 0.5); });
});
});

test('fifth review 7: return restore waits a frame and clears storage only after restoring', () => {
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'AiHankApps', 'shared', 'agents-constellation.js'), 'utf8');
expect(src).toContain('requestAnimationFrame');
const rafAt = src.indexOf('requestAnimationFrame');
expect(src.indexOf("removeItem('agents-constellation-return')")).toBeGreaterThan(rafAt);
});

test('fifth review C/D/E: replay in header row, summary counts, status marks', () => {
const snap = { v: 1, asOf: NOW, nodes: FAKE_NODES, links: [], events: [] };
const items = [task({ id: 23, status: 'awaiting_acceptance', claimedBy: 'muse-7' }),
task({ id: 24, status: 'awaiting_acceptance', claimedBy: 'muse-7' }),
task({ id: 29, status: 'blocked', claimedBy: 'muse-4' }),
task({ id: 25, status: 'open', assigned: 'muse-4', lastEventAt: NOW - 45 * MIN })];
const html = A.pageHtml(snap, '', { visible: true, items });
const stageAt = html.indexOf('ag-stage'), replayAt = html.indexOf('ag-replay');
expect(replayAt).toBeGreaterThan(-1);
expect(replayAt).toBeLessThan(stageAt); // 標題列，不在星系裡
expect(html).toContain('任務 4 張');
expect(html).toContain('等驗收 2');
expect(html).toContain('卡住 1');
expect(html).toContain('data-ag="tflow"');
// 狀態形狀/字：等驗收「驗」、超時「超」、卡住「卡」，小卡和列都有
expect(html).toContain('ag-tmark');
const flow = A.taskFlowHtml(items, NOW);
expect(flow).toContain('>驗<');
expect(flow).toContain('>超<');
expect(flow).toContain('>卡<');
const c = css();
expect(/\.ag-tcard\.tone-amber\{[^}]*dashed/.test(c)).toBe(true);
expect(/\.ag-replay\{[^}]*position:absolute/.test(c)).toBe(false);
});

// 第六次驗收退回（12/15，看板 #39）：A/B 含自己、落點 margin 硬條件、overflow 重播、scroll-margin
[304, 319, 334, 356, 374, 699, 646].forEach(W => {
test('sixth review 1 stage ' + W + ' (15 agents): no node eaten >8% incl own card/badge, badge click touches no other circle', () => {
const { nodes, obstacles } = real15Stage(W);
const placed = A.placeTaskCards(REAL15_TASKS, nodes, W, size2(W), obstacles)
.filter(c => !c.overflow);
expect(accountedIds(A.placeTaskCards(REAL15_TASKS, nodes, W, size2(W), obstacles))
.sort((a, b) => a - b)).toEqual(REAL15_TASKS.map(t => t.id).sort((a, b) => a - b));
nodes.forEach(n => {
let inside = 0, eaten = 0;
for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) {
const x = n.x - n.r + 2 * n.r * i / 20, y = n.y - n.r + 2 * n.r * j / 20;
if (Math.hypot(x - n.x, y - n.y) > n.r) continue;
inside++;
if (placed.some(c => Math.abs(x - c.x) <= Math.max(c.w, 44) / 2 &&
Math.abs(y - c.y) <= Math.max(c.h, 44) / 2)) eaten++;
}
expect(inside ? eaten / inside : 0).toBeLessThanOrEqual(0.08);
});
placed.filter(c => c.badge).forEach(c => {
const click = { l: c.x - Math.max(c.w, 44) / 2, r: c.x + Math.max(c.w, 44) / 2,
t: c.y - Math.max(c.h, 44) / 2, b: c.y + Math.max(c.h, 44) / 2 };
nodes.forEach(n => {
if (n.id === c.holder) return;
const nx = Math.max(click.l, Math.min(n.x, click.r)), ny = Math.max(click.t, Math.min(n.y, click.b));
expect(Math.hypot(nx - n.x, ny - n.y)).toBeGreaterThanOrEqual(n.r - 0.5);
});
});
});
});

test('sixth review 2/4: replay landing margin hard filter; overflow task flies to holder rim', () => {
[334, 646].forEach(W => {
const { nodes } = real15Stage(W);
const items = [task({ id: 42, status: 'reviewing', claimedBy: 'muse-5', coder: 'dot', events: [
{ actor: 'muse-5', from: 'claimed', to: 'coding', at: NOW - 30 * MIN },
{ actor: 'dot', from: 'coding', to: 'reviewing', at: NOW - 20 * MIN }] })];
const steps = A.replaySteps(items, NOW);
const plan = A.replayPlan(steps, [{ id: null, holder: 'commander', x: 10, y: 10, w: 64, h: 20,
more: 1, ids: [42], overflow: true, badge: true }], nodes, W);
plan.forEach((p, i) => {
const holder = nodes.find(n => n.id === steps[i].holder);
const gap = n => Math.hypot(p.target.x - n.x, p.target.y - n.y) - n.r;
nodes.forEach(n => { if (n.id !== holder.id)
expect(gap(n) - gap(holder)).toBeGreaterThanOrEqual(20 - 0.5); });
// overflow 不飛舊按鈕位置，飛持有者節點邊
expect(Math.hypot(p.target.x - 10, p.target.y - 10)).toBeGreaterThan(50);
});
});
const { nodes } = real15Stage(304);
const items = [task({ id: 42, status: 'reviewing', claimedBy: 'muse-5', coder: 'dot', events: [
{ actor: 'dot', from: 'coding', to: 'reviewing', at: NOW - 20 * MIN }] })];
const steps = A.replaySteps(items, NOW);
const plan = A.replayPlan(steps, [], nodes, 304);
const holder = nodes.find(n => n.id === 'muse-5');
const gap = n => Math.hypot(plan[0].target.x - n.x, plan[0].target.y - n.y) - n.r;
nodes.forEach(n => { if (n.id !== holder.id)
expect(gap(n) - gap(holder)).toBeGreaterThanOrEqual(12 - 0.5); });
});

test('sixth review 5: task flow scroll-margin clears fixed top bar', () => {
expect(/\.ag-tflow\{[^}]*scroll-margin-top:\s*60px/.test(css())).toBe(true);
});

// 第七次驗收退回（12/15，看板 #39）：A 落點邊距、B 還有N張捲動
[334, 356, 374, 646, 699].forEach(W => {
test('seventh review A stage ' + W + ' (15 agents): every replay landing margin >=20', () => {
const { nodes } = real15Stage(W);
REAL15_NODES.filter(n => n.kind === 'agent').forEach((holder, i) => {
const items = [task({ id: 60 + i, status: 'reviewing', claimedBy: holder.id, coder: 'dot', events: [
{ actor: 'dot', from: 'coding', to: 'reviewing', at: NOW - 20 * MIN }] })];
const steps = A.replaySteps(items, NOW);
const plan = A.replayPlan(steps, [], nodes, W);
const h = nodes.find(n => n.id === holder.id);
const gap = n => Math.hypot(plan[0].target.x - n.x, plan[0].target.y - n.y) - n.r;
nodes.forEach(n => { if (n.id !== h.id)
expect(gap(n) - gap(h)).toBeGreaterThanOrEqual(20 - 0.5); });
});
});
});
[304, 319].forEach(W => {
test('seventh review A stage ' + W + ': landing is max-margin candidate, at least 12', () => {
const { nodes } = real15Stage(W);
REAL15_NODES.filter(n => n.kind === 'agent').forEach((holder, i) => {
const items = [task({ id: 60 + i, status: 'reviewing', claimedBy: holder.id, coder: 'dot', events: [
{ actor: 'dot', from: 'coding', to: 'reviewing', at: NOW - 20 * MIN }] })];
const plan = A.replayPlan(A.replaySteps(items, NOW), [], nodes, W);
const h = nodes.find(n => n.id === holder.id);
const gap = n => Math.hypot(plan[0].target.x - n.x, plan[0].target.y - n.y) - n.r;
let margin = Infinity;
nodes.forEach(n => { if (n.id !== h.id) margin = Math.min(margin, gap(n) - gap(h)); });
expect(margin).toBeGreaterThanOrEqual(12 - 0.5);
});
});
});
test('seventh review B: revealDetail scrolls when first row bottom beyond viewport-8', () => {
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'AiHankApps', 'shared', 'agents-constellation.js'), 'utf8');
expect(src).toContain("querySelector('.ag-trow')");
expect(/vh - 8/.test(src)).toBe(true);
});

});
