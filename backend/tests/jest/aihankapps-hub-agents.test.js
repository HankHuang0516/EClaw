/**
 * Agent 動態: the snapshot's contract (backend/aihankapps-hub-agents.js), how it rides the existing import and /data
 * answer, the Mac collector (tools/aihankapps-hub/agents.js) and the page module. Synthetic data only.
 */
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { validateAgents, MAX_NODES } = require('../../aihankapps-hub-agents');
const store = require('../../aihankapps-hub-store');
const agents = require('../../../tools/aihankapps-hub/agents');
const collect = require('../../../tools/aihankapps-hub/collect');

const NOW = Date.UTC(2026, 11, 13, 2, 0, 0);
const HOUR = 3600000;
const ATTACK = '<img src=x onerror="alert(1)">';
const SECRET = 'SYNTHETIC_SECRET_do_not_copy';

const snapshot = (extra = {}) => ({
    v: 1, asOf: NOW,
    nodes: [
        { id: 'commander', kind: 'commander', label: '總指揮', status: 'working' },
        { id: 'muse-1', kind: 'agent', label: 'muse-1', role: 'FB 主力', status: 'working', usage: { leftPct: 23, extraLeft: 7000000000, resetAt: NOW + 4 * 24 * HOUR, perHour: 1.5, lowAt: NOW + 12 * HOUR },
            revive: { pct: 40, at: NOW + 4 * 24 * HOUR }, work: { done24h: 23, active: 0, unit: '件', lastAt: NOW - HOUR }, comm: { perHour: 3 }, meta: [['方案', '免費方案']] },
        { id: 'p-fb', kind: 'platform', label: 'FB', status: 'ok', work: { done24h: 23, unit: '件' } }
    ],
    links: [{ from: 'commander', to: 'muse-1', kind: 'dispatch', perHour: 3 }, { from: 'muse-1', to: 'p-fb', kind: 'assign', label: '主力' }],
    events: [{ at: NOW - HOUR, node: 'p-fb', kind: 'listed', text: 'FB 上架 3 件' }],
    ...extra
});
const refused = fn => { try { fn(); } catch (error) { return error.code; } return 'accepted'; };

describe('snapshot contract', () => {
    test('a well-formed snapshot is kept as it is', () => {
        const clean = validateAgents(snapshot(), NOW);
        expect(clean).toEqual(snapshot());
    });

    test.each([
        ['an unknown top-level key', s => { s.extra = 1; }],
        ['an unknown node key (no free-form fields)', s => { s.nodes[1].conversation = 'hello'; }],
        ['an unknown kind', s => { s.nodes[1].kind = 'robot'; }],
        ['an unknown status', s => { s.nodes[1].status = 'dancing'; }],
        ['a bad id', s => { s.nodes[1].id = 'Muse 1'; }],
        ['a duplicate id', s => { s.nodes[2].id = 'muse-1'; }],
        ['a control character in a label', s => { s.nodes[1].label = 'muse\n1'; }],
        ['a line separator in event text', s => { s.events[0].text = 'a b'; }],
        ['an overlong event text', s => { s.events[0].text = 'x'.repeat(121); }],
        ['a link to a missing node', s => { s.links[0].to = 'muse-9'; }],
        ['a link to itself', s => { s.links[0].to = 'commander'; }],
        ['a duplicate link', s => { s.links.push({ ...s.links[0] }); }],
        ['an event for a missing node', s => { s.events[0].node = 'ghost'; }],
        ['a usage percentage over 100', s => { s.nodes[1].usage.leftPct = 101; }],
        ['a reset time far in the future', s => { s.nodes[1].usage.resetAt = NOW + 60 * 24 * HOUR; }],
        ['a meta row that is not a pair', s => { s.nodes[1].meta = [['a', 'b', 'c']]; }],
        ['too many nodes', s => { for (let i = 0; i < MAX_NODES; i++) s.nodes.push({ id: 'n' + i, kind: 'tool', label: 'n' + i, status: 'ok' }); }],
        ['another schema version', s => { s.v = 2; }],
    ])('refuses %s', (_name, change) => {
        const s = snapshot(); change(s);
        expect(refused(() => validateAgents(s, NOW))).toBe('IMPORT_AGENTS');
    });

    test('the store takes it only from the agents source, and that source brings nothing else', () => {
        const ids = new Set(['eclawbot']);
        const env = extra => ({ schemaVersion: 1, source: 'agents', collectedAt: NOW, series: [], facts: [], notes: [], ...extra });
        expect(store.validateEnvelope(env({ agents: snapshot() }), ids).agents).toEqual(snapshot());
        expect(refused(() => store.validateEnvelope(env({}), ids))).toBe('IMPORT_AGENTS');
        expect(refused(() => store.validateEnvelope({ ...env({ agents: snapshot() }), source: 'railway' }, ids))).toBe('IMPORT_AGENTS');
        expect(refused(() => store.validateEnvelope(env({ agents: snapshot(), quota: { windows: [] } }), ids))).not.toBe('accepted');
    });
});

describe('collector', () => {
    const consoleState = {
        updatedAt: new Date(NOW - 60000).toISOString(),
        tabs: [
            { label: 'muse-1', agent: 'someone_gmail_muse-1', alive: true, cards: 0, undelivered: [], stuckAllow: 0, recent: [{ role: 'muse', text: SECRET }] },
            { label: 'muse-2', agent: 'other_yahoo_muse-2', alive: true, cards: 2, undelivered: [], stuckAllow: 0, recent: [] },
            { label: 'muse-4', agent: 'x', alive: false, cards: 0, undelivered: [], stuckAllow: 0, recent: [] }
        ],
        dot: { state: 'READY', busy: true, waiting: false, needsHank: 0, selfText: SECRET, recent: [{ text: SECRET }] },
        usage: { 'muse-1': { left: 23, hasExtra: true, extraLeft: 7000000000, resetAt: new Date(NOW + 4 * 24 * HOUR).toISOString(), rate: 1.49, at3: new Date(NOW + 10 * HOUR).toISOString(), plan: '免費方案', at: new Date(NOW - HOUR).toISOString(), line: SECRET, hint: SECRET } }
    };
    const logLines = [
        { at: new Date(NOW - 5 * 60000).toISOString(), ev: 'click', muse: 'muse-1', button: SECRET },
        { at: new Date(NOW - 10 * 60000).toISOString(), ev: 'send', muse: 'muse-1', text: SECRET, delivered: false },
        { at: new Date(NOW - 20 * 60000).toISOString(), ev: 'ws-reload', muse: 'muse-2', detail: SECRET },
        { at: new Date(NOW - 30 * HOUR).toISOString(), ev: 'click', muse: 'muse-1' }
    ].map(e => JSON.stringify(e)).concat(['not json']);
    const roster = { platforms: { 'fb+threads': { primary: 'muse-1', standby: 'muse-4', standbyReady: true, stateBranch: 'wishlist/fb-threads-muse-state' }, carousell: { primary: 'muse-2', standby: null, stateBranch: 'wishlist/carousell-muse-state' } } };
    const platformWork = { 'fb+threads': { done24h: 5, rounds24h: 2, skipped24h: 0, lastAt: NOW - HOUR, parts: { FB: 3, Threads: 2 }, runs: [{ at: NOW - HOUR, n: 3, skipped: false, part: 'FB' }] },
        carousell: { done24h: 0, rounds24h: 1, skipped24h: 1, lastAt: NOW - 2 * HOUR, parts: {}, runs: [{ at: NOW - 2 * HOUR, n: 0, skipped: true, part: null }] } };
    const dot = { state: consoleState.dot, work: agents.dotWork([{ number: 356, state: 'MERGED', mergedAt: new Date(NOW - 30 * 60000).toISOString(), createdAt: new Date(NOW - HOUR).toISOString() }, { number: 357, state: 'OPEN', createdAt: new Date(NOW - 10 * 60000).toISOString() }], NOW) };
    const build = () => agents.buildSnapshot({ now: NOW, consoleState, logLines, roster, platformWork, dot, verifier: { status: 'ok', lastAt: NOW - HOUR, meta: [['上次核對', '09:00']], events: [] }, claude: { windows: [{ id: 'week-all', label: '每週', usedPct: 60, resetsAt: NOW + 3 * 24 * HOUR }] }, commanderActiveAt: NOW - 60000 });

    test('builds a snapshot the hub accepts', () => {
        const snap = build();
        expect(validateAgents(snap, NOW)).toEqual(snap);
        const by = Object.fromEntries(snap.nodes.map(n => [n.id, n]));
        expect(by.commander).toMatchObject({ status: 'working', usage: { leftPct: 40 } });
        expect(by['muse-1']).toMatchObject({ status: 'working', role: 'FB＋Threads 主力', usage: { leftPct: 23, extraLeft: 7000000000 }, work: { done24h: 5 }, comm: { perHour: 2 } });
        expect(by['muse-2'].status).toBe('waiting');
        expect(by['muse-4'].status).toBe('offline');
        expect(by.dot).toMatchObject({ status: 'working', work: { done24h: 1, active: 1, unit: '批' } });
        expect(by['p-fb-threads'].meta).toEqual(expect.arrayContaining([['FB', '3 件'], ['Threads', '2 件']]));
        expect(snap.links).toEqual(expect.arrayContaining([{ from: 'muse-4', to: 'p-fb-threads', kind: 'standby', label: '備用' }]));
        expect(snap.events.map(e => e.kind)).toEqual(expect.arrayContaining(['undelivered', 'reconnect', 'listed', 'skipped', 'merged']));
    });

    test('copies no message text, account name or console note into the snapshot', () => {
        const text = JSON.stringify(build());
        expect(text).not.toContain(SECRET);
        expect(text).not.toMatch(/gmail|yahoo|someone|other_/);
    });

    test('reads run files the way the listing verifier names them', () => {
        expect(agents.runStamp('20261212T232455Z.json')).toBe(Date.UTC(2026, 11, 12, 23, 24, 55));
        expect(agents.runStamp('2026-12-13T0124Z.json')).toBe(Date.UTC(2026, 11, 13, 1, 24));
        expect(agents.runStamp('fb-20261213-0946.json')).toBe(Date.UTC(2026, 11, 13, 1, 46));
        expect(agents.runStamp('notes.json')).toBeNull();
        expect(agents.runCount({ published: [1, 2, 3] })).toBe(3);
        expect(agents.runCount({ itemsPublished: 4 })).toBe(4);
        expect(agents.runCount({ status: 'SKIPPED_BUDGET' })).toBeNull();
    });

    test('an unchanged snapshot is skipped, so nothing is imported or mirrored', async () => {
        const read = (file, enc) => {
            if (file.endsWith('state.json')) return JSON.stringify(consoleState);
            if (file.endsWith('log.jsonl')) return '\n' + logLines.join('\n');
            return fs.readFileSync(file, enc);
        };
        const git = { ensure() {}, fetch() {}, list: () => [], show: (b, f) => (f === 'roster.json' ? JSON.stringify(roster) : null), mirror: () => 'mirrored' };
        const workDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agents-'));
        const first = await agents.collectAgents({ now: NOW, read, git, gh: () => '[]', workDir, mirror: true });
        expect(first.value.agents.nodes.length).toBeGreaterThan(3);
        expect(first.afterImport()).toBe('mirrored');
        const second = await agents.collectAgents({ now: NOW + 60000, read, git, gh: () => '[]', workDir, mirror: true });
        expect(second.skip).toBeTruthy();
        fs.rmSync(workDir, { recursive: true, force: true });
    });

    test('collect.js sends the snapshot in the agents envelope only', () => {
        const backend = collect.LOCAL.find(b => b.id === 'agents');
        expect(backend).toBeTruthy();
        const built = collect.toEnvelope(backend, { value: { agents: snapshot(), notes: ['3 個節點'] } }, { now: NOW, appIds: new Set(['eclawbot']) });
        expect(built.envelope).toMatchObject({ source: 'agents', series: [], facts: [], agents: snapshot() });
    });
});

describe('page module', () => {
    const boot = () => {
        const window = {};
        vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../aihankapps-hub/hub-agents.js'), 'utf8'), { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
        return window.HubAgents;
    };
    const fakeEl = () => {
        const el = { innerHTML: '', listeners: {}, addEventListener: (t, f) => { el.listeners[t] = f; }, removeEventListener: t => { delete el.listeners[t]; },
            querySelector: () => ({ innerHTML: '', classList: { add() {} } }), querySelectorAll: () => [], contains: () => true };
        return el;
    };

    test('draws every node, escapes labels and needs no request or timer of its own', () => {
        const api = boot(), s = snapshot();
        s.nodes[2].label = ATTACK; s.events[0].text = ATTACK;
        const el = fakeEl(), dispose = api.mount(el, { data: { snapshot: s, importedAt: NOW } });
        for (const n of s.nodes) expect(el.innerHTML).toContain('data-v="' + n.id + '"');
        expect(el.innerHTML).not.toContain('<img');
        expect(typeof el.listeners.click).toBe('function');
        dispose();
        expect(el.listeners.click).toBeUndefined();
        const src = fs.readFileSync(path.resolve(__dirname, '../../aihankapps-hub/hub-agents.js'), 'utf8');
        expect(src).not.toMatch(/\bfetch\(|setInterval\(|setTimeout\(|XMLHttpRequest/);
    });

    test('an unknown kind of node still draws (generic), and no snapshot shows the empty state', () => {
        const api = boot(), s = snapshot();
        s.nodes.push({ id: 'new-thing', kind: 'tool', label: '新工具', status: 'ok' });
        const el = fakeEl();
        api.mount(el, { data: { snapshot: { ...s, nodes: s.nodes.map(n => n.id === 'new-thing' ? { ...n, kind: 'gadget' } : n) } } });
        expect(el.innerHTML).toContain('ag-gen');
        const empty = fakeEl();
        api.mount(empty, { data: null });
        expect(empty.innerHTML).toContain('還沒有收到 Agent 動態');
    });

    test('places agents on the inner orbit and platforms outside it', () => {
        const pos = boot().layout(snapshot());
        const r = p => Math.hypot(p.x - 50, p.y - 50);
        expect(r(pos.commander)).toBe(0);
        expect(r(pos['p-fb'])).toBeGreaterThan(r(pos['muse-1']));
    });
});
