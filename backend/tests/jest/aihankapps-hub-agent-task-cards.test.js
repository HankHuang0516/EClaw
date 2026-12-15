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
const code = fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', 'hub-agents.js'), 'utf8');
const sandbox = { window: {}, Date, Intl, console};
vm.runInNewContext(code, sandbox, { filename: 'hub-agents.js'});
return sandbox.window.HubAgents;
}

const task = (extra = {}) => ({ id: 1, title: '任務', status: 'open', assigned: null, claimedBy: null, coder: null,
priority: 'P1', updatedAt: NOW, lastEventAt: NOW, events: [],...extra});

describe('backend compact tasks for /data agents', () => {
test('compactTask keeps only the fields the galaxy needs and parses 指定 muse', () => {
const row = { id: 23, title: '【指定 muse-1】中樞動畫 ' + ATTACK, status: 'claimed', claimed_by: 'muse-1',
coder: null, priority: 'P1', updated_at: new Date(NOW), requirements: 'secret-ish long text'};
const out = hubTasks.compactTask(row, [{ actor: 'muse-1', from_status: 'open', to_status: 'claimed', note: '接了', at: new Date(NOW)}]);
expect(out).toEqual({ id: 23, title: row.title, status: 'claimed', assigned: 'muse-1', claimedBy: 'muse-1',
coder: null, priority: 'P1', updatedAt: NOW, lastEventAt: NOW,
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
const css = () => fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', 'hub-agents.css'), 'utf8');

test('task flow rows do not use the galaxy node enter animation (translate -50%,-50%)', () => {
const trow = /\.ag-trow\{[^}]*\}/.exec(css());
expect(trow).not.toBeNull();
expect(trow[0]).not.toContain('ag-enter');
});

test('task cards sit outside the holder node circle', () => {
// commander r=10.5% (21% wide), agent r=6% (12%), platform r=5.25% (10.5%); card centre must clear the circle
const pos = { commander: { x: 50, y: 50, ring: 0 }, 'muse-1': { x: 76, y: 50, ring: 1 }, 'p-fb': { x: 93, y: 50, ring: 2 } };
const items = [24, 30, 32].map(id => task({ id, status: 'awaiting_acceptance', claimedBy: 'muse-7'}))
.concat([23, 27].map(id => task({ id, status: 'claimed', claimedBy: 'muse-1'})));
const placed = A.taskCardPositions(items, pos, NOW);
expect(placed).toHaveLength(5);
const radius = { commander: 10.5, 'muse-1': 6, 'p-fb': 5.25 };
placed.forEach(c => {
Object.entries(pos).forEach(([id, p]) => {
expect(Math.hypot(c.x - p.x, c.y - p.y)).toBeGreaterThan(radius[id]);
});
expect(c.x).toBeGreaterThanOrEqual(0); expect(c.x).toBeLessThanOrEqual(100);
expect(c.y).toBeGreaterThanOrEqual(0); expect(c.y).toBeLessThanOrEqual(100);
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

// 12/15 小修：同節點兩張小卡互相重疊、蓋住持有者的名稱/用量標籤（＋68億）
test('cards on one node stack vertically with click-area spacing, never side by side', () => {
const pos = { commander: { x: 50, y: 50, ring: 0 }, 'muse-1': { x: 50, y: 24, ring: 1 },
'muse-2': { x: 72.5, y: 37, ring: 1 }, 'muse-7': { x: 27.5, y: 37, ring: 1 }, 'p-fb': { x: 93, y: 50, ring: 2 } };
const items = [task({ id: 23, status: 'claimed', claimedBy: 'muse-1' }),
task({ id: 27, status: 'reviewing', claimedBy: 'muse-1' })];
const placed = A.taskCardPositions(items, pos, NOW);
expect(placed).toHaveLength(2);
// 卡寬約 90px：水平錯開必然重疊；垂直間距至少卡高+可點範圍（36px）
expect(placed[0].sx).toBe(placed[1].sx);
expect(Math.abs(placed[0].sy - placed[1].sy)).toBeGreaterThanOrEqual(38);
});

test('cards avoid the holder name/usage label zone below the node', () => {
const pos = { commander: { x: 50, y: 50, ring: 0 }, 'muse-1': { x: 76, y: 50, ring: 1 }, 'p-fb': { x: 93, y: 50, ring: 2 } };
const items = [23, 27].map(id => task({ id, status: 'claimed', claimedBy: 'muse-1' }));
const placed = A.taskCardPositions(items, pos, NOW);
placed.forEach(c => {
// 卡中心換算成 %（舞台寬上限 780px，sy px → %）；名稱+狀態+＋億標籤在節點下方約 r..r+7%
const cx = c.x + c.sx / 7.8, cy = c.y + c.sy / 7.8;
const inLabel = Math.abs(cx - 76) < 8 && cy > 55 && cy < 63;
expect(inLabel).toBe(false);
});
});
});
