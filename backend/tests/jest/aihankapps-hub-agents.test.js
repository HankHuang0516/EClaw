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

describe('passive updates and dispatch records (Hank 2026-12-13 「中樞都要走被動式智慧更新」)', () => {
    const DAY = 24 * HOUR;
    const iso = t => new Date(t).toISOString();
    const tab = (label, extra = {}) => ({ label, agent: 'someone_gmail_' + label, alive: true, cards: 0, undelivered: [], stuckAllow: 0, state: '', recent: [], ...extra });
    const byId = snap => Object.fromEntries(snap.nodes.map(n => [n.id, n]));
    const roster = { platforms: { ruten: { primary: 'muse-5', standby: null, stateBranch: 'wishlist/ruten-muse-state' } } };
    const makeGitFake = () => { const g = { fetches: 0, ensure() {}, fetch() { g.fetches += 1; }, list: () => [], show: (b, f) => (f === 'roster.json' ? JSON.stringify(roster) : null), mirror: () => 'mirrored' }; return g; };

    test('the commander\'s messages that name a dispatch become 派工 events, with the number only', () => {
        const lines = [
            { at: iso(NOW - 50 * 60000), ev: 'send', by: 'cli', muse: 'muse-7', text: '（總站 Claude）【派工 #23】' + SECRET },
            { at: iso(NOW - 40 * 60000), ev: 'send', by: 'cli', muse: 'muse-4', text: '【派工 #22 第二階段放行｜總指揮】' + SECRET },
            { at: iso(NOW - 30 * 60000), ev: 'send', by: 'cli', muse: 'muse-8', text: '（總站 Claude）開始：請照 #24 續做。' + SECRET },
            { at: iso(NOW - 20 * 60000), ev: 'send', by: 'cli', muse: 'muse-8', text: '（總站 Claude）收到，' + SECRET },
            { at: iso(NOW - 10 * 60000), ev: 'send', muse: 'muse-8', text: '#99 not from the commander' },
            { at: iso(NOW - 2 * DAY), ev: 'send', by: 'cli', muse: 'muse-5', text: '【派工 #16】' }
        ].map(e => JSON.stringify(e));
        const act = agents.consoleActivity(lines, NOW);
        expect(act.events.filter(e => e.kind === 'dispatch').map(e => e.text)).toEqual(['總指揮派工 #23 給 muse-7', '總指揮放行 #22（muse-4）', '總指揮補充 #24 的做法給 muse-8']);
        expect(act.per['muse-8'].task).toEqual({ num: 24, at: NOW - 30 * 60000 });
        expect(act.per['muse-8'].lastCommand).toBe(NOW - 20 * 60000);
        expect(act.per['muse-5'].task.num).toBe(16);
        expect(act.commanderAt).toBe(NOW - 20 * 60000);
        expect(JSON.stringify(act)).not.toContain(SECRET);
    });

    test('a Muse shows its dispatch, and a stuck reply shows as stuck until the commander answers it', () => {
        const consoleState = { updatedAt: iso(NOW), tabs: [tab('muse-8', { state: 'working on step 2' }), tab('muse-7'), tab('muse-7', { state: '擷取串文' }), tab('muse-6', { state: '閒置' })], usage: {} };
        const logLines = [{ at: iso(NOW - 3 * HOUR), ev: 'send', by: 'cli', muse: 'muse-8', text: '【派工 #24】' + SECRET }, { at: iso(NOW - 4 * HOUR), ev: 'send', by: 'cli', muse: 'muse-7', text: '【派工 #23】' }].map(e => JSON.stringify(e));
        const reports = [{ muse: 'muse-8', at: NOW - HOUR, kind: 'stuck', num: 24 }, { muse: 'muse-7', at: NOW - 2 * HOUR, kind: 'ack', num: 23 }, { muse: 'muse-9', at: NOW - HOUR, kind: 'stuck', num: null },
            { muse: 'muse-6', at: NOW - HOUR, kind: 'done', num: 16 }, { muse: 'muse-6', at: NOW - 2 * HOUR, kind: 'stuck', num: null }];
        const build = lines => agents.buildSnapshot({ now: NOW, consoleState, logLines: lines, roster: null, platformWork: {}, dot: null, verifier: null, claude: null, commanderActiveAt: null, reports });
        const snap = build(logLines);
        expect(validateAgents(snap, NOW)).toEqual(snap);
        const by = byId(snap);
        expect(by['muse-8']).toMatchObject({ status: 'stuck', role: '派工 #24' });
        expect(by['muse-8'].meta).toEqual(expect.arrayContaining([['手上的派工', '#24（最後指示 07:00）']]));
        expect(by['muse-7'].status).toBe('working');
        expect(by['muse-6'].status).toBe('idle');
        expect(snap.events.map(e => e.text)).toEqual(expect.arrayContaining(['muse-8 回報 #24 卡住', 'muse-7 收到 #23', '總指揮派工 #24 給 muse-8']));
        expect(snap.events.map(e => e.node)).not.toContain('muse-9');
        // a later reply clears stuck; a finish of a #N the commander did not give it here is not a feed line
        expect(by['muse-6'].status).toBe('idle');
        expect(snap.events.filter(e => e.node === 'muse-6').map(e => e.text)).toEqual(['muse-6 回報卡住']);
        expect(snap.nodes.filter(n => n.id === 'muse-7')).toHaveLength(1);
        const answered = byId(build([...logLines, JSON.stringify({ at: iso(NOW - 30 * 60000), ev: 'send', by: 'cli', muse: 'muse-8', text: '同意你執行這些指令' })]));
        expect(answered['muse-8'].status).toBe('working');
        expect(answered.commander.status).toBe('working');
        expect(JSON.stringify(snap)).not.toMatch(/SYNTHETIC|gmail|擷取串文|working on step/);
    });

    test('a reply already on screen the first time has no time; a new one is dated when first seen; no text is kept', () => {
        const stuck = 'EClaw clone 已完成，但下一步被執行風險檢查擋下，未繞過。' + SECRET;
        const l1 = agents.updateReports([tab('muse-8', { recent: [{ role: 'assistant', text: stuck }] })], null, NOW);
        expect(agents.datedReports(l1)).toEqual([]);
        const recent = [{ role: 'assistant', text: stuck }, { role: 'assistant', text: '收到，照新抓法續做 #24，進度回在這裡。' }, { role: 'user', text: '【派工 #25】請你開始。' + SECRET }];
        const l2 = agents.updateReports([tab('muse-8', { recent }), tab('muse-8', { recent })], l1, NOW + 60000);
        expect(agents.datedReports(l2)).toEqual([{ muse: 'muse-8', at: NOW + 60000, kind: 'ack', num: 24, last: NOW + 60000 }]);
        expect(JSON.stringify(l2)).not.toMatch(/SYNTHETIC|EClaw|照新抓法/);
        const routine = '露天上架 21:59 這輪完成 ✅ 上架 10 件、失敗 0 件，皆 PUBLISHED。';
        const l3 = agents.updateReports([tab('muse-5', { recent: [{ role: 'assistant', text: routine }] })], l2, NOW + 120000);
        expect(agents.datedReports(l3).map(r => [r.muse, r.kind])).toEqual([['muse-8', 'ack'], ['muse-5', 'done']]);
        expect(agents.reportOf(stuck).kind).toBe('stuck');
        expect(agents.reportOf(routine).kind).toBe('done');
        expect(agents.reportOf('22:00 這小時通報完成，驗證數量 429 → 441 筆，下一輪 23:00。').kind).toBe('done');
        expect(agents.reportOf('GitHub 又 429 了，照規則停 10 分鐘後再試一次。').kind).toBe('stuck');
        expect(agents.reportOf('短')).toBeNull();
        expect(Object.keys(agents.updateReports([], l3, NOW + 120000 + DAY + 1).seen)).toHaveLength(0);
    });

    test('a state change is sent at once, counters wait for the hourly beat, and the watcher\'s check reads no network', async () => {
        const workDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agents-'));
        let tabs = [tab('muse-5')], clock = NOW;
        const log = [];
        // The console rewrites its state every few seconds; only the state of the Muses changes here.
        const read = (file, enc) => {
            if (file.endsWith(path.join('muse-console', 'state.json'))) return JSON.stringify({ updatedAt: iso(clock - 5000), tabs, usage: {}, dot: { state: 'READY' } });
            if (file.endsWith('log.jsonl')) return '\n' + log.join('\n');
            throw Object.assign(new Error('ENOENT: ' + path.basename(file) + enc), { code: 'ENOENT' }); // no real files of this machine
        };
        let ghCalls = 0;
        const gh = () => { ghCalls += 1; return '[]'; };
        const git = makeGitFake();
        const at = min => (clock = NOW + min * 60000);
        const check = min => agents.checkAgents({ now: at(min), read, git, workDir });
        const collect = min => agents.collectAgents({ now: at(min), read, git, gh, workDir });

        const first = await collect(0);
        expect(first.value.agents.nodes.length).toBeGreaterThan(2);
        first.afterImport();

        log.push(JSON.stringify({ at: iso(NOW - 30 * 60000), ev: 'click', muse: 'muse-5' }));
        expect((await check(5)).changed).toBe(false);
        expect((await collect(5)).skip).toMatch(/整點/);

        // within the gap the check does not look; a tab reconnecting is not a state change either
        log.push(JSON.stringify({ at: iso(NOW + 4 * 60000), ev: 'ws-reload', muse: 'muse-5' }));
        expect(agents.MIN_GAP).toBe(5 * 60000);
        expect(await check(8)).toEqual({ changed: false, why: 'gap' });
        expect((await check(10)).changed).toBe(false);

        tabs = [tab('muse-5', { cards: 1 })];
        const fetches = git.fetches, ghs = ghCalls;
        expect((await check(12)).changed).toBe(true);
        expect([git.fetches, ghCalls]).toEqual([fetches, ghs]);
        const sent = await collect(12);
        expect(byId(sent.value.agents)['muse-5'].status).toBe('waiting');
        expect(sent.afterImport()).toBeNull();
        expect(await check(14)).toEqual({ changed: false, why: 'gap' });
        expect((await check(18)).changed).toBe(false);

        log.push(JSON.stringify({ at: iso(NOW - 25 * 60000), ev: 'click', muse: 'muse-5' }));
        expect((await collect(30)).skip).toMatch(/整點/);
        const beat = await collect(72);
        expect(beat.value).toBeTruthy();
        beat.afterImport();
        expect((await collect(73)).skip).toMatch(/整點/);
        fs.rmSync(workDir, { recursive: true, force: true });
    });

    test('the hub keeps 派工 and 回報 events and the page labels them', () => {
        const s = snapshot({ events: [{ at: NOW - 60000, node: 'muse-1', kind: 'dispatch', text: '總指揮派工 #23 給 muse-1' }, { at: NOW - 30000, node: 'muse-1', kind: 'report', text: 'muse-1 回報 #23 卡住' }] });
        expect(validateAgents(s, NOW)).toEqual(s);
        const window = {};
        vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../aihankapps-hub/hub-agents.js'), 'utf8'), { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
        const el = { innerHTML: '', addEventListener() {}, removeEventListener() {}, querySelector: () => ({ innerHTML: '', classList: { add() {} } }), querySelectorAll: () => [], contains: () => true };
        window.HubAgents.mount(el, { data: { snapshot: s, importedAt: NOW } });
        expect(el.innerHTML).toContain('有變動時 Mac 幾分鐘內送上來');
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
