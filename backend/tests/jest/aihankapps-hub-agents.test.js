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
        { at: new Date(NOW - 11 * 60000).toISOString(), ev: 'send', muse: 'muse-1', text: SECRET, delivered: 'working' },
        { at: new Date(NOW - 10 * 60000).toISOString(), ev: 'undelivered', muse: 'muse-1', detail: SECRET },
        { at: new Date(NOW - 20 * 60000).toISOString(), ev: 'ws-reload', muse: 'muse-2', detail: SECRET },
        { at: new Date(NOW - 25 * 60000).toISOString(), ev: 'tab-hung-reopen', muse: 'muse-2', detail: SECRET },
        { at: new Date(NOW - 26 * 60000).toISOString(), ev: 'session-reset', muse: 'muse-2' },
        { at: new Date(NOW - 27 * 60000).toISOString(), ev: 'disconnect', muse: 'muse-2' },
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
        // a tab fix says what happened and whether anyone acts; an idle tab reloaded or the console's own link reconnecting is not listed
        const fixes = snap.events.filter(e => e.kind === 'reconnect');
        expect(fixes.map(e => e.text)).toEqual(['muse-2 的分頁卡死，總站關掉重開；對話不會丟，不用處理']);
        expect(by['muse-2'].meta).toEqual(expect.arrayContaining([['分頁卡住被總站修好（24h）', '1 次']]));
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
            { at: iso(NOW - 30 * 60000), ev: 'send', by: 'cli', muse: 'muse-8', text: '（總站 Claude）開始：請照派工 #24 續做。' + SECRET },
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

    test('only 派工 #N names a dispatch: a pull request or thread number in a rule message does not (12/14)', () => {
        const rule = '（總站 Claude）飛輪規則更新：qa-playbook PR #11 已合併，內容是每輪先讀 roster。';
        const lines = [
            { at: iso(NOW - 60 * 60000), ev: 'send', by: 'cli', muse: 'muse-2', text: '【派工 #26】Wishlist 代問' + SECRET },
            { at: iso(NOW - 50 * 60000), ev: 'send', by: 'cli', muse: 'muse-4', text: '【派工 #25】中樞信箱' + SECRET },
            ...['muse-2', 'muse-4', 'muse-5', 'muse-6'].map(muse => ({ at: iso(NOW - 20 * 60000), ev: 'send', by: 'cli', muse, text: rule })),
            { at: iso(NOW - 10 * 60000), ev: 'send', by: 'cli', muse: 'muse-6', text: '想問派工 #16 旋轉拍賣的排程還要不要跑' },
            { at: iso(NOW - 5 * 60000), ev: 'send', by: 'cli', muse: 'muse-5', text: '回讀 Slack #13 串，請照 #24 續做' }
        ].map(e => JSON.stringify(e));
        const act = agents.consoleActivity(lines, NOW);
        expect(act.per['muse-2'].task).toEqual({ num: 26, at: NOW - 60 * 60000 });
        expect(act.per['muse-4'].task).toEqual({ num: 25, at: NOW - 50 * 60000 });
        expect(act.per['muse-5'].task).toBeNull();
        expect(act.per['muse-6'].task).toEqual({ num: 16, at: NOW - 10 * 60000 });
        expect(act.per['muse-2'].lastCommand).toBe(NOW - 20 * 60000);
        expect(act.events.filter(e => e.kind === 'dispatch').map(e => e.text)).toEqual(['總指揮派工 #26 給 muse-2', '總指揮派工 #25 給 muse-4', '總指揮補充 #16 的做法給 muse-6']);
        expect(agents.dispatchOf(rule)).toBeNull();
        expect(agents.dispatchOf('派工#27 開工')).toEqual({ num: 27, how: 'note' });
        expect(agents.dispatchOf('【派工 #22 第二階段放行】')).toEqual({ num: 22, how: 'release' });
        const snap = agents.buildSnapshot({ now: NOW, consoleState: { tabs: [{ label: 'muse-2', alive: true, cards: 0, undelivered: [], stuckAllow: 0, recent: [] }], usage: {} }, logLines: lines, roster: null, platformWork: {}, dot: null, verifier: null, claude: null, commanderActiveAt: null });
        expect(snap.nodes.find(n => n.id === 'muse-2').meta.find(m => m[0] === '手上的派工')[1]).toMatch(/^#26（/);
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
        expect(snap.events.map(e => e.text)).toEqual(expect.arrayContaining(['muse-8 回報 #24 卡住，等總指揮處理', 'muse-7 收到 #23', '總指揮派工 #24 給 muse-8']));
        expect(snap.events.map(e => e.node)).not.toContain('muse-9');
        // a later reply clears stuck; a finish of a #N the commander did not give it here is not a feed line
        expect(by['muse-6'].status).toBe('idle');
        expect(snap.events.filter(e => e.node === 'muse-6').map(e => e.text)).toEqual(['muse-6 回報卡住，等總指揮處理']);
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

describe('a hung tab, a stuck message and an undelivered one say what really happened (12/14)', () => {
    const iso = t => new Date(t).toISOString();
    const MIN = 60000;
    const feed = lines => {
        const consoleState = { updatedAt: iso(NOW), tabs: ['muse-1', 'muse-2', 'muse-3', 'muse-4', 'muse-5', 'muse-6', 'muse-7'].map(label => ({ label, agent: 'x', alive: true, cards: 0, undelivered: [], stuckAllow: 0, recent: [] })), usage: {} };
        const snap = agents.buildSnapshot({ now: NOW, consoleState, logLines: lines.map(e => JSON.stringify(e)), roster: null, platformWork: {}, dot: null, verifier: null, claude: null, commanderActiveAt: null });
        expect(validateAgents(snap, NOW)).toEqual(snap);
        expect(JSON.stringify(snap)).not.toContain(SECRET);
        return snap.events.slice().sort((a, b) => a.at - b.at).map(e => [e.node, e.kind, e.text]);
    };

    test('a hung tab says how long it hung, from the console\'s own line, or no number at all', () => {
        const events = feed([
            { at: iso(NOW - 40 * MIN), ev: 'tab-hung-reopen', muse: 'muse-4', detail: 'muse-4 的分頁卡死 7 分鐘（Runtime.evaluate 逾時），已關掉卡死的分頁，用設定檔 Profile 6 另開新視窗（一小時最多 3 次）' },
            { at: iso(NOW - 30 * MIN), ev: 'tab-hung-reopen', muse: 'muse-1', detail: SECRET }
        ]);
        expect(events).toEqual([
            ['muse-4', 'reconnect', 'muse-4 的分頁卡死 7 分鐘，總站關掉重開；對話不會丟，不用處理'],
            ['muse-1', 'reconnect', 'muse-1 的分頁卡死，總站關掉重開；對話不會丟，不用處理']
        ]);
    });

    test('a message stuck in 仍在傳送中 says whether the console really resent it', () => {
        const stall = (muse, t, text) => ({ at: iso(t), ev: 'stall-reload', muse, detail: text === null ? '叫到前面後仍「仍在傳送中」，重新整理分頁（讀不到原文，不重送）' : '叫到前面後仍「仍在傳送中」，重新整理分頁，畫面回來後重送：' + text });
        const resend = (muse, t, extra) => ({ at: iso(t), ev: 'auto-resend', muse, detail: '重新整理後重送', text: SECRET, ...extra });
        const events = feed([
            stall('muse-1', NOW - 60 * MIN, SECRET), resend('muse-1', NOW - 59 * MIN, { ok: true, delivered: 'working' }),
            stall('muse-2', NOW - 58 * MIN, null),
            // the message text itself may say 不重送; only the console's own words count
            stall('muse-3', NOW - 56 * MIN, SECRET + '不重送'), resend('muse-3', NOW - 55 * MIN, { ok: true, detail: '重新整理後那則已經在了（或超過 10 分鐘），不重送', text: undefined }),
            stall('muse-4', NOW - 54 * MIN, SECRET), resend('muse-4', NOW - 53 * MIN, { ok: false, delivered: 'unknown' }),
            stall('muse-5', NOW - 52 * MIN, SECRET), resend('muse-5', NOW - 51 * MIN, { ok: true, delivered: 'alert' }),
            // no resend came: after 10 minutes the commander has to; before that the console still will
            stall('muse-6', NOW - 30 * MIN, SECRET),
            stall('muse-7', NOW - 2 * MIN, SECRET),
            // a resend 20 minutes later is not this one's
            stall('muse-1', NOW - 45 * MIN, SECRET), resend('muse-1', NOW - 25 * MIN, { ok: true, delivered: 'working' })
        ]);
        expect(events).toEqual([
            ['muse-1', 'reconnect', '總站給 muse-1 的訊息卡在傳送中，已重新整理分頁並自動重送，不用處理'],
            ['muse-2', 'reconnect', '總站給 muse-2 的訊息卡在傳送中，已重新整理分頁，但讀不到那則原文，沒辦法重送，要總指揮重送'],
            ['muse-3', 'reconnect', '總站給 muse-3 的訊息卡在傳送中，已重新整理分頁；那則可能已經在畫面上，總站沒重送，要總指揮確認 muse-3 有收到'],
            ['muse-4', 'reconnect', '總站給 muse-4 的訊息卡在傳送中，已重新整理分頁，自動重送也沒送到，要總指揮重送'],
            ['muse-5', 'reconnect', '總站給 muse-5 的訊息卡在傳送中，已重新整理分頁，自動重送也沒送到，要總指揮重送'],
            ['muse-1', 'reconnect', '總站給 muse-1 的訊息卡在傳送中，已重新整理分頁，但沒有自動重送，要總指揮重送'],
            ['muse-6', 'reconnect', '總站給 muse-6 的訊息卡在傳送中，已重新整理分頁，但沒有自動重送，要總指揮重送'],
            ['muse-7', 'reconnect', '總站給 muse-7 的訊息卡在傳送中，已重新整理分頁，畫面回來後會自動重送，先不用處理']
        ]);
    });

    test('an undelivered message comes from the console\'s 未確認送達 line (a send line never says false), with what became of the resend', () => {
        const lost = (muse, t) => ({ at: iso(t), ev: 'undelivered', muse, detail: 'Muse 標「未確認送達」，對方沒收到：' + SECRET });
        const resend = (muse, t, extra) => ({ at: iso(t), ev: 'auto-resend', muse, text: SECRET, ...extra });
        const events = feed([
            { at: iso(NOW - 61 * MIN), ev: 'send', by: 'cli', muse: 'muse-1', text: SECRET, delivered: 'working' },
            lost('muse-1', NOW - 60 * MIN), resend('muse-1', NOW - 58 * MIN, { ok: true, delivered: 'working' }),
            lost('muse-2', NOW - 56 * MIN), resend('muse-2', NOW - 54 * MIN, { ok: false, detail: '讀不到原文' }),
            lost('muse-3', NOW - 52 * MIN), resend('muse-3', NOW - 50 * MIN, { ok: true, delivered: 'alert' }),
            lost('muse-4', NOW - 30 * MIN),
            lost('muse-5', NOW - 3 * MIN)
        ]);
        expect(events).toEqual([
            ['muse-1', 'undelivered', '總站送給 muse-1 的訊息沒送到（畫面標「未確認送達」），已自動重送，不用處理'],
            ['muse-2', 'undelivered', '總站送給 muse-2 的訊息沒送到（畫面標「未確認送達」），總站沒辦法自動重送，要總指揮重送'],
            ['muse-3', 'undelivered', '總站送給 muse-3 的訊息沒送到（畫面標「未確認送達」），自動重送也沒送到，要總指揮重送'],
            ['muse-4', 'undelivered', '總站送給 muse-4 的訊息沒送到（畫面標「未確認送達」），總站沒有自動重送，要總指揮重送'],
            ['muse-5', 'undelivered', '總站送給 muse-5 的訊息沒送到（畫面標「未確認送達」），總站約 90 秒後會自動重送，先不用處理']
        ]);
        // a resend after a reload for 仍在傳送中 is not the resend of an undelivered message, and the other way round
        expect(feed([lost('muse-1', NOW - 20 * MIN), resend('muse-1', NOW - 19 * MIN, { ok: true, delivered: 'working', detail: '重新整理後重送' })]))
            .toEqual([['muse-1', 'undelivered', '總站送給 muse-1 的訊息沒送到（畫面標「未確認送達」），總站沒有自動重送，要總指揮重送']]);
    });
});

describe('pending for the cloud Duet, mirror only (Hank 2026-12-14)', () => {
    const DAY = 24 * HOUR, MIN = 60000;
    const iso = t => new Date(t).toISOString();
    const tab = (label, extra = {}) => ({ label, agent: 'someone_gmail_' + label, alive: true, cards: 0, undelivered: [], stuckAllow: 0, state: '', recent: [], ...extra });
    const muse = text => ({ role: 'assistant', text });
    const ours = text => ({ role: 'user', text });
    const PR = 'https://github.com/example/repo/pull/5620';
    // Built at run time so no key- or phone-shaped literal sits in this public file.
    const KEY = 'gh' + 'p_' + 'x7'.repeat(18), PHONE = '09' + '12-345-678';
    const QUESTION = '派工 #16 狀況回報（只回報，未改排程或規則）：\n排程還在跑，上一輪已完成，無失敗、無卡住的執行中工作。要不要先停浪浪地圖省用量，等你指示，我先不動。';

    test('reads what a message asks of the commander, and only that', () => {
        const k = (text, task) => agents.pendingKindOf(text, task);
        expect(k(QUESTION, { num: 16 })).toBe('question');
        expect(agents.reportOf(QUESTION).kind).not.toBe('stuck');
        expect(k(`【請求 merge】派工 #25 中樞信箱 API，PR #5620 ${PR} ，測試 12 過。`)).toBe('merge-request');
        expect(k('【交接】派工 #16 每週用量剩 4%，旋轉拍賣排程已停（沒刪）。')).toBe('handover');
        expect(k('照交接包做完第一輪，上架 3 件，皆 PUBLISHED。')).toBeNull();
        expect(k('【卡住】#26 建分支推不上去：403 Resource not accessible。')).toBe('stuck');
        expect(k('GitHub 又 429 了，照規則停 10 分鐘後再試一次。')).toBe('stuck');
        // a condition or a denial is not stuck
        expect(k('派工 #25 已開工：推不上去或被檢查擋下會停下來回附原文，之後回報都在這裡。', { num: 25 })).toBeNull();
        expect(agents.reportOf('派工 #25 已開工：如果推不上去就停下來回附原文，之後回報都在這裡。').kind).toBe('progress');
        expect(k('收到。已把新規則寫進蝦皮排程：沒有候選先找新店家；被頁數額度擋住在 runs 檔寫明擋在哪。')).toBeNull();
        expect(k('收到，但【卡住】：#26 建分支回 403。')).toBe('stuck');
        expect(k('10:55 那一小時通報完成了，12 隻都建好了。 驗證：照片共 19 張，沒遇到 429 也沒遇到 422。')).toBeNull();
        expect(agents.reportOf('10:55 那一小時通報完成了，12 隻都建好了。 驗證：照片共 19 張，沒遇到 429 也沒遇到 422。').kind).toBe('done');
        expect(k('這小時又 429，沒碰到 422，照規則停 10 分鐘。')).toBe('stuck');
        // an item read the old way leaves once its message, still on screen, no longer reads as pending
        const report = '10:55 那一小時通報完成了，12 隻都建好了。 驗證：照片共 19 張，沒遇到 429 也沒遇到 422。';
        const key = require('crypto').createHash('sha256').update(`m\nmuse-4\n${report.slice(0, 60)}`).digest('hex').slice(0, 16);
        const old = { v: 1, items: { [key]: { node: 'muse-4', kind: 'stuck', text: report, at: NOW - 60000, last: NOW - 60000, src: 'muse' } } };
        expect(agents.pendingList(agents.updatePending({ consoleState: { tabs: [tab('muse-4', { recent: [muse(report)] })] }, act: { per: {} }, ledger: old, now: NOW }))).toEqual([]);
        expect(agents.pendingList(agents.updatePending({ consoleState: { tabs: [tab('muse-4')] }, act: { per: {} }, ledger: old, now: NOW }))).toHaveLength(1);
        expect(k('【完成】派工 #24，PR #10 已開、未 merge。')).toBe('done');
        expect(k('派工 #23 第一階段試做完成，只 dry-run、未寫入正式站。', { num: 23 })).toBe('done');
        expect(k('派工 #23 第一階段試做完成，只 dry-run、未寫入正式站。', { num: 5 })).toBeNull();
        expect(k('09:00 這小時通報完成 ✅ 成功 12 筆，無失敗，也沒有 429。', { num: 16 })).toBeNull();
        expect(agents.dispatchIn('【完成】派工 #24，PR #10 已開')).toBe(24);
        expect(agents.dispatchIn('PR #10 已開，請審')).toBeNull();
        expect(agents.dispatchIn('收到 #26，開工')).toBe(26);
    });

    test('keeps the first line only, masked, at most 120 characters', () => {
        const text = `卡在 ${KEY} 和 ${PHONE}，信箱 someone@example.com，帳號 someone_gmail_muse-6 與 someone-1_muse.ai_x-2，賣家 @seller_01，網址 https://x.example/a/b?token=abc#frag ，檔案 backend/tests/jest/aihankapps-hub-mailbox.test.js\n第二行 ${SECRET}`;
        const line = agents.cleanLine(text);
        for (const leak of [KEY, PHONE, '0912345678', 'someone@', 'gmail', 'muse.ai', 'seller_01', 'token=abc', 'frag', SECRET, '第二行']) expect(line).not.toContain(leak);
        expect(line).toContain('backend/tests/jest/aihankapps-hub-mailbox');
        expect(line).toContain('https://x.example/a/b');
        expect(agents.cleanLine('助理訊息：' + '長'.repeat(200))).toHaveLength(120);
        expect([agents.cleanLine(undefined), agents.cleanLine(null)]).toEqual(['', '']);
        expect(agents.maskText('+886 912 345 678')).toBe('[電話]');
        expect(agents.maskText('Bearer abcdefghijklmnopqrstuvwxyz')).toBe('Bearer [遮罩]');
        expect(agents.maskText('Ab9'.repeat(15))).toBe('[遮罩]');
    });

    test('an item stays until it is answered, its card goes or two days pass', () => {
        const card = { title: 'Shell 指令的批准要求', text: '允許 someone-1_muse.ai_x-2 與 api.example 分享資訊？', buttons: ['允許一次'] };
        const state = (over = {}) => ({
            tabs: [tab('muse-6', { recent: [muse(QUESTION)] }), tab('muse-6', { recent: [muse(QUESTION)] }),
                tab('muse-4', { recent: [muse(`【請求 merge】派工 #25 ${PR}`), ours('收到，我來審。')] }),
                tab('muse-2', { cards: 1, cardSince: NOW - MIN, cardList: [card] }), ...(over.tabs || [])],
            dot: { state: 'READY', dotAfter: ['MiniMax 波形：雲端排程仍被執行權限擋下，未取得新的數據。', '例行：這小時沒事。'], needsHank: 1, cards: [] },
            ...over.top });
        const none = { per: {} };
        const l1 = agents.updatePending({ consoleState: state(), act: none, ledger: null, now: NOW });
        const p1 = agents.pendingList(l1);
        expect(p1.map(p => [p.node, p.kind]).sort()).toEqual([['dot', 'approval'], ['dot', 'stuck'], ['muse-6', 'question']]);
        expect(p1.find(p => p.node === 'muse-6')).toEqual({ at: NOW, node: 'muse-6', kind: 'question', dispatch: 16, text: '派工 #16 狀況回報（只回報，未改排程或規則）：' });
        for (const p of p1) expect(Object.keys(p).every(k => ['at', 'node', 'kind', 'dispatch', 'text', 'pr'].includes(k))).toBe(true);

        // the card counts once it has waited two minutes, from when it appeared
        const l2 = agents.updatePending({ consoleState: state(), act: none, ledger: l1, now: NOW + agents.CARD_WAIT });
        const approval = agents.pendingList(l2).find(p => p.node === 'muse-2');
        expect(approval).toMatchObject({ at: NOW - MIN, kind: 'approval' });
        expect(approval.text).not.toMatch(/muse\.ai|hank-muse/);
        expect(agents.pendingList(l2).find(p => p.node === 'muse-6').at).toBe(NOW);

        // the commander writes to muse-6, the card is pressed, Dot gets our next message
        const after = { tabs: [], top: { tabs: [tab('muse-6', { recent: [muse(QUESTION)] }), tab('muse-2')], dot: { state: 'READY', dotAfter: [], needsHank: 0 } } };
        const l3 = agents.updatePending({ consoleState: state(after), act: { per: { 'muse-6': { lastCommand: NOW + 3 * MIN } } }, ledger: l2, now: NOW + 4 * MIN });
        expect(agents.pendingList(l3)).toEqual([]);

        // an unanswered message that scrolled off stays, for two days
        const l4 = agents.updatePending({ consoleState: { tabs: [tab('muse-6', { recent: [muse(QUESTION)] })] }, act: none, ledger: null, now: NOW });
        const l5 = agents.updatePending({ consoleState: { tabs: [tab('muse-6', { recent: [] })] }, act: none, ledger: l4, now: NOW + DAY });
        expect(agents.pendingList(l5)).toHaveLength(1);
        expect(agents.pendingList(agents.updatePending({ consoleState: { tabs: [] }, act: none, ledger: l5, now: NOW + 2 * DAY + MIN }))).toEqual([]);
    });

    test('at most 30 go out, newest first; a merge request leaves once its pull request is merged', () => {
        const items = {};
        for (let i = 0; i < 40; i += 1) items['k' + i] = { node: 'muse-1', kind: 'question', text: 'q' + i, at: NOW - i * MIN, last: NOW, src: 'muse' };
        const list = agents.pendingList({ v: 1, items });
        expect(list).toHaveLength(agents.PENDING_MAX);
        expect(list[0].text).toBe('q0');
        expect(list[29].text).toBe('q29');

        const ledger = agents.updatePending({ consoleState: { tabs: [tab('muse-4', { recent: [muse(`【請求 merge】派工 #25 PR #5620 ${PR} 測試全過`)] })] }, act: { per: {} }, ledger: null, now: NOW });
        expect(agents.pendingList(ledger)).toEqual([{ at: NOW, node: 'muse-4', kind: 'merge-request', dispatch: 25, text: `【請求 merge】派工 #25 PR #5620 ${PR} 測試全過`, pr: PR }]);
        const calls = [];
        agents.closeMergedRequests(ledger, (cmd, args) => { calls.push(args.slice(0, 3)); return 'MERGED\n'; });
        expect(calls).toEqual([['pr', 'view', PR]]);
        expect(agents.pendingList(ledger)).toEqual([]);
        // still on screen: it stays handled, round after round, and leaves the ledger once it scrolls off
        const onScreen = { tabs: [tab('muse-4', { recent: [muse(`【請求 merge】派工 #25 PR #5620 ${PR} 測試全過`)] })] };
        let next = ledger;
        for (let i = 1; i <= 3; i += 1) {
            next = agents.updatePending({ consoleState: onScreen, act: { per: {} }, ledger: next, now: NOW + i * MIN });
            expect(agents.pendingList(next)).toEqual([]);
        }
        next = agents.updatePending({ consoleState: { tabs: [tab('muse-4')] }, act: { per: {} }, ledger: next, now: NOW + 4 * MIN });
        expect(Object.keys(next.items)).toHaveLength(0);
        // the same for a question the commander has answered through the console
        const asked = { tabs: [tab('muse-6', { recent: [muse(QUESTION)] })] }, replied = { per: { 'muse-6': { lastCommand: NOW + 2 * MIN } } };
        let q = agents.updatePending({ consoleState: asked, act: { per: {} }, ledger: null, now: NOW });
        for (let i = 3; i <= 5; i += 1) {
            q = agents.updatePending({ consoleState: asked, act: replied, ledger: q, now: NOW + i * MIN });
            expect(agents.pendingList(q)).toEqual([]);
        }
    });

    test('what the console says a Muse waits on is listed once, from when it was first seen, until the console drops it', () => {
        const RELEASE = '派工 #25 停在第 1 步，需要總指揮在主對話明說放行才能繼續。';
        const MORNING = '早安，派工 #23 補正後仍在等總站核對放行第二階段。';
        const morningFull = MORNING + '我先做了本地唯讀預檢，要不要我把第二階段的清單先備好？';
        const wait = (kind, since, text, extra = {}) => ({ kind, since, text, ...extra });
        // a Muse open in two tabs reports the same wait in both; the earlier time wins
        const muse4 = since => tab('muse-4', { recent: [muse(RELEASE)], waits: [wait('permission', since, RELEASE)] });
        const muse7 = tab('muse-7', { recent: [muse(morningFull)], waits: [wait('permission', NOW - 30 * MIN, MORNING.slice(0, 119) + '…')] });
        const before = agents.updatePending({ consoleState: { tabs: [tab('muse-7', { recent: [muse(morningFull)] })] }, act: { per: {} }, ledger: null, now: NOW - 40 * MIN });
        expect(agents.pendingList(before).map(p => p.kind)).toEqual(['question']);

        const state = { tabs: [muse4(NOW - 5 * MIN), muse4(NOW - 9 * MIN), muse7, muse7,
            tab('muse-2', { cards: 1, cardSince: NOW - 10 * MIN, cardList: [{ title: '批准卡', text: '允許執行' }], waits: [wait('card', NOW - 8 * MIN, '批准卡：允許執行')] }),
            tab('muse-6', { waits: [wait('allow-stuck', NOW - 4 * MIN, `按了允許卡還是灰的，${PHONE}`)] }),
            tab('muse-8', { waits: [wait('silent', NOW - 20 * MIN, '', { dispatch: 24 })] })] };
        // an unrelated message the commander sends to muse-4 later does not close what the console still sees
        const act = { per: { 'muse-4': { lastCommand: NOW - MIN } } };
        const l1 = agents.updatePending({ consoleState: state, act, ledger: before, now: NOW });
        const list = agents.pendingList(l1);
        expect(list.map(p => [p.node, p.kind]).sort()).toEqual([['muse-2', 'approval'], ['muse-4', 'approval'], ['muse-6', 'approval'], ['muse-7', 'approval'], ['muse-8', 'stuck']]);
        const by = Object.fromEntries(list.map(p => [p.node, p]));
        expect(by['muse-4']).toEqual({ at: NOW - 9 * MIN, node: 'muse-4', kind: 'approval', dispatch: 25, text: RELEASE });
        expect(by['muse-7']).toEqual({ at: NOW - 30 * MIN, node: 'muse-7', kind: 'approval', dispatch: 23, text: MORNING + '…' });
        expect(by['muse-2']).toMatchObject({ at: NOW - 8 * MIN, text: '批准卡：允許執行' });
        expect(by['muse-6'].text).not.toContain(PHONE);
        expect(by['muse-8']).toMatchObject({ at: NOW - 20 * MIN, dispatch: 24, text: '派工 #24 送出 15 分鐘沒有回報，也沒有新推送' });

        // the snapshot counts the approvals per Muse
        const snap = agents.buildSnapshot({ now: NOW, consoleState: state, logLines: [], roster: null, platformWork: {}, dot: null, verifier: null, claude: null, commanderActiveAt: null, pending: list });
        expect(snap.nodes.find(n => n.id === 'muse-7').meta).toEqual(expect.arrayContaining([['待核准', '1 件']]));
        expect(snap.nodes.find(n => n.id === 'muse-8').meta).toEqual(expect.arrayContaining([['待核准', '0 件']]));

        // the console stops reporting muse-4's wait: it leaves; the rest stay, still from when first seen
        const later = { tabs: state.tabs.map(t => (t.label === 'muse-4' ? { ...t, waits: [] } : t)) };
        const l2 = agents.updatePending({ consoleState: later, act, ledger: l1, now: NOW + 5 * MIN });
        expect(agents.pendingList(l2).map(p => p.node).sort()).toEqual(['muse-2', 'muse-6', 'muse-7', 'muse-8']);
        expect(agents.pendingList(l2).find(p => p.node === 'muse-7').at).toBe(NOW - 30 * MIN);

        // a merge request keeps its own item (with its pull request) in place of the wait that covers it
        const mr = `【請求 merge】派工 #25 ${PR} 需要總指揮核准`;
        const l3 = agents.updatePending({ consoleState: { tabs: [tab('muse-4', { recent: [muse(mr)], waits: [wait('permission', NOW, mr)] })] }, act: { per: {} }, ledger: null, now: NOW });
        expect(agents.pendingList(l3)).toEqual([{ at: NOW, node: 'muse-4', kind: 'merge-request', dispatch: 25, text: mr, pr: PR }]);
    });

    test('the hub gets counts only, the mirror gets pending, and a change in pending alone is sent', async () => {
        const workDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agents-'));
        const MR = `【請求 merge】派工 #25 ${PR} ，${KEY}`;
        let tabs = [tab('muse-4', { recent: [muse(MR)] }), tab('muse-5')], clock = NOW;
        const read = (file, enc) => {
            if (file.endsWith(path.join('muse-console', 'state.json'))) return JSON.stringify({ updatedAt: iso(clock - 5000), tabs, usage: {}, dot: { state: 'READY', dotAfter: [] } });
            if (file.endsWith('log.jsonl')) return '\n';
            throw Object.assign(new Error('ENOENT: ' + path.basename(file) + enc), { code: 'ENOENT' }); // no real files of this machine
        };
        const roster = { platforms: { ruten: { primary: 'muse-5', standby: null, stateBranch: 'wishlist/ruten-muse-state' } } };
        const mirrored = [];
        const git = { ensure() {}, fetch() {}, list: () => [], show: (b, f) => (f === 'roster.json' ? JSON.stringify(roster) : null), mirror: (b, f, text) => { mirrored.push(JSON.parse(text)); return 'mirrored'; } };
        const gh = (cmd, args) => (args[1] === 'view' ? 'OPEN' : '[]');
        const at = min => (clock = NOW + min * MIN);
        const collectAt = min => agents.collectAgents({ now: at(min), read, git, gh, workDir, mirror: true });

        const first = await collectAt(0);
        expect(first.value.agents.pending).toBeUndefined();
        expect(validateAgents(first.value.agents, NOW)).toEqual(first.value.agents);
        expect(JSON.stringify(first.value.agents)).not.toMatch(/請求|github\.com|x7x7/);
        const m4 = first.value.agents.nodes.find(n => n.id === 'muse-4');
        expect(m4.meta).toEqual(expect.arrayContaining([['待核准', '1 件']]));
        expect(first.value.agents.nodes.find(n => n.id === 'muse-5').meta).toEqual(expect.arrayContaining([['待核准', '0 件']]));
        first.afterImport();
        expect(mirrored[0].pending).toEqual([{ at: NOW, node: 'muse-4', kind: 'merge-request', dispatch: 25, text: '【請求 merge】派工 #25 https://github.com/example/repo/pull/5620 ，[遮罩]', pr: PR }]);
        expect(JSON.stringify(mirrored[0])).not.toContain(KEY);

        // only pending changes: the commander answers muse-4 on screen
        tabs = [tab('muse-4', { recent: [muse(MR), ours('審過了，已合併。')] }), tab('muse-5')];
        expect((await agents.checkAgents({ now: at(6), read, git, workDir })).changed).toBe(true);
        const sent = await collectAt(6);
        expect(sent.value).toBeTruthy();
        sent.afterImport();
        expect(mirrored[1].pending).toEqual([]);
        expect(sent.value.agents.nodes.find(n => n.id === 'muse-4').meta).toEqual(expect.arrayContaining([['待核准', '0 件']]));
        fs.rmSync(workDir, { recursive: true, force: true });
    });
});

describe('extra tokens next to the weekly usage (Hank 2026-12-14「把額外剩餘用量資訊也標在中樞Agent 動態裡面」)', () => {
    const MIN = 60000;
    const iso = t => new Date(t).toISOString();
    const tab = label => ({ label, agent: 'someone_gmail_' + label, alive: true, cards: 0, undelivered: [], stuckAllow: 0, state: '', recent: [] });
    const byId = snap => Object.fromEntries(snap.nodes.map(n => [n.id, n]));
    // Synthetic readings only. muse-1: weekly used up, on its extra tokens; muse-2: none; muse-3: an amount read as
    // 「1.1 億」 (110000000.00000001); muse-4: has some, amount not read; muse-5: only in usage.json.
    const summary = {
        'muse-1': { at: iso(NOW - 2 * HOUR), left: 0, plan: '免費方案', hasExtra: true, extraLeft: 4250000000, extraUsed: 3, resetAt: iso(NOW + 3 * 24 * HOUR) },
        'muse-2': { at: iso(NOW - HOUR), left: 50, hasExtra: false, extraLeft: null, extraUsed: null },
        'muse-3': { at: iso(NOW - HOUR), left: 40, hasExtra: true, extraLeft: 1.1 * 1e8, extraUsed: 0 },
        'muse-4': { at: iso(NOW - HOUR), left: 2, hasExtra: true, extraLeft: null, extraUsed: null }
    };
    const saved = {
        // newer than the summary: its extra fields win, and only it says the tokens never expire
        'muse-1': { lastTry: iso(NOW), hist: [{ at: iso(NOW - 3 * HOUR), left: 1, used: 99, hasExtra: false }, { at: iso(NOW - HOUR), left: 0, used: 100, hasExtra: true, extraUsed: 4, extraLeft: 4150000000, extraNoExpiry: true }] },
        // older than the summary: the summary's extra fields stay
        'muse-3': { hist: [{ at: iso(NOW - 5 * HOUR), left: 45, hasExtra: true, extraUsed: 0, extraLeft: 900000000, extraNoExpiry: true }] },
        'muse-5': { hist: [{ at: iso(NOW - HOUR), left: 70, used: 30, plan: '免費方案', hasExtra: true, extraUsed: 0, extraLeft: 375000000, extraNoExpiry: true }] }
    };
    const consoleState = (usage = summary) => ({ updatedAt: iso(NOW - 5000), tabs: ['muse-1', 'muse-2', 'muse-3', 'muse-4', 'muse-5'].map(tab), usage });
    const build = (opts = {}) => agents.buildSnapshot({ now: NOW, consoleState: consoleState(opts.summary), logLines: [], roster: null, platformWork: {}, dot: null, verifier: null, claude: null, commanderActiveAt: null, savedUsage: opts.saved === undefined ? saved : opts.saved });

    test('a Muse with extra tokens carries what is left, how much is used and whether they expire; one without has none', () => {
        const snap = build();
        expect(validateAgents(snap, NOW)).toEqual(snap);
        const by = byId(snap);
        expect(by['muse-1'].usage).toMatchObject({ leftPct: 0, extraLeft: 4150000000, extraUsedPct: 4, extraNoExpiry: true });
        expect(by['muse-1'].status).toBe('idle'); // weekly used up but extra tokens left: not resting
        expect(Object.keys(by['muse-2'].usage).filter(k => /^extra/.test(k))).toEqual([]);
        expect(by['muse-3'].usage).toMatchObject({ extraLeft: 110000000, extraUsedPct: 0 });
        expect(by['muse-3'].usage.extraNoExpiry).toBeUndefined();
        expect(by['muse-4'].usage.extraLeft).toBeNull();
        expect(by['muse-4'].status).toBe('idle'); // the console counts an unread amount as some left
        expect(by['muse-5'].usage).toMatchObject({ leftPct: 70, extraLeft: 375000000, extraUsedPct: 0, extraNoExpiry: true });
        // without usage.json the summary alone still gives the extra tokens
        expect(byId(build({ saved: null }))['muse-1'].usage).toMatchObject({ extraLeft: 4250000000, extraUsedPct: 3 });
        expect(JSON.stringify(snap)).not.toMatch(/gmail|someone/);
    });

    test('the hub refuses extra-token fields that are not numbers in range or a plain true', () => {
        const s = snapshot();
        s.nodes[1].usage = { ...s.nodes[1].usage, extraUsedPct: 4, extraNoExpiry: true };
        expect(validateAgents(s, NOW)).toEqual(s);
        for (const bad of [{ extraUsedPct: 101 }, { extraUsedPct: '4' }, { extraNoExpiry: false }, { extraNoExpiry: 'yes' }, { extraLeft: 110000000.5 }, { extraSpent: 1 }]) {
            const t = snapshot(); t.nodes[1].usage = { ...t.nodes[1].usage, ...bad };
            expect(refused(() => validateAgents(t, NOW))).toBe('IMPORT_AGENTS');
        }
    });

    test('the state fingerprint moves only per 億 left or 5 % used, not at every reading', () => {
        const fp = (extraLeft, extraUsed, extraNoExpiry = true) => agents.stateFingerprint(build({ summary: {}, saved: { 'muse-1': { hist: [{ at: iso(NOW - HOUR), left: 0, used: 100, hasExtra: true, extraLeft, extraUsed, extraNoExpiry }] } } }));
        const base = fp(4250000000, 3);
        expect(fp(4210000000, 4)).toBe(base); // 42.1 億, 4 %: same steps
        expect(fp(4200000000, 3)).toBe(base);
        expect(fp(4190000000, 3)).not.toBe(base); // crossed 42 億
        expect(fp(4250000000, 5)).not.toBe(base); // 5 % used
        expect(fp(4250000000, 3, false)).not.toBe(base); // they expire now
        expect(fp(50000000, 3)).toBe(fp(30000000, 3)); // under 1 億: no step until they run out
        expect(fp(0, 3)).not.toBe(fp(30000000, 3));
    });

    test('the watcher sees no change for small readings, a change for a step, and the mirror carries the extra tokens', async () => {
        const workDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agents-'));
        let reading = { at: iso(NOW - HOUR), left: 0, used: 100, hasExtra: true, extraLeft: 4250000000, extraUsed: 3, extraNoExpiry: true }, clock = NOW;
        const read = (file, enc) => {
            if (file.endsWith(path.join('muse-console', 'state.json'))) return JSON.stringify({ updatedAt: iso(clock - 5000), tabs: [tab('muse-1')], usage: {} });
            if (file.endsWith(path.join('muse-console', 'usage.json'))) return JSON.stringify({ 'muse-1': { hist: [reading] } });
            if (file.endsWith('log.jsonl')) return '\n';
            throw Object.assign(new Error('ENOENT: ' + path.basename(file) + enc), { code: 'ENOENT' }); // no real files of this machine
        };
        const roster = { platforms: {} };
        const mirrored = [];
        const git = { ensure() {}, fetch() {}, list: () => [], show: (b, f) => (f === 'roster.json' ? JSON.stringify(roster) : null), mirror: (b, f, text) => { mirrored.push(JSON.parse(text)); return 'mirrored'; } };
        const at = min => (clock = NOW + min * MIN);
        const first = await agents.collectAgents({ now: at(0), read, git, gh: () => '[]', workDir, mirror: true });
        expect(validateAgents(first.value.agents, NOW)).toEqual(first.value.agents);
        first.afterImport();
        expect(mirrored[0].nodes.find(n => n.id === 'muse-1').usage).toMatchObject({ leftPct: 0, extraLeft: 4250000000, extraUsedPct: 3, extraNoExpiry: true });

        reading = { ...reading, at: iso(NOW + 5 * MIN), extraLeft: 4230000000, extraUsed: 4 };
        expect((await agents.checkAgents({ now: at(6), read, git, workDir })).changed).toBe(false);
        expect((await agents.collectAgents({ now: at(12), read, git, gh: () => '[]', workDir, mirror: true })).skip).toMatch(/整點/);
        reading = { ...reading, at: iso(NOW + 20 * MIN), extraLeft: 4190000000 };
        expect((await agents.checkAgents({ now: at(21), read, git, workDir })).changed).toBe(true);
        const sent = await agents.collectAgents({ now: at(21), read, git, gh: () => '[]', workDir, mirror: true });
        sent.afterImport();
        expect(mirrored[1].nodes.find(n => n.id === 'muse-1').usage).toMatchObject({ extraLeft: 4190000000, extraUsedPct: 4 });
        fs.rmSync(workDir, { recursive: true, force: true });
    });

    test('the page writes 億 the way the console does', () => {
        const window = {};
        vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../aihankapps-hub/hub-agents.js'), 'utf8'), { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
        const big = window.HubAgents.big;
        expect([4200000000, 4250000000, 1000000000, 110000000, 1.1 * 1e8, 99999999, 99940000, 50000000, 12345, 0].map(big))
            .toEqual(['42 億', '42.5 億', '10 億', '1.1 億', '1.1 億', '1 億', '9994 萬', '5000 萬', '1.2 萬', '0']);
    });

    test('the page puts the extra tokens under each Muse and in its detail; none for a Muse without them', () => {
        const window = {};
        vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../aihankapps-hub/hub-agents.js'), 'utf8'), { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
        const snap = build();
        const aside = { innerHTML: '' };
        const el = { innerHTML: '', listeners: {}, addEventListener: (t, f) => { el.listeners[t] = f; }, removeEventListener() {}, querySelector: s => (s === '.ag-detail' ? aside : { classList: { add() {} } }), querySelectorAll: () => [], contains: () => true };
        window.HubAgents.mount(el, { data: { snapshot: snap, importedAt: NOW } });
        const nameOf = id => { const rest = el.innerHTML.split('data-v="' + id + '"')[1] || ''; return rest.slice(rest.indexOf('<span class="ag-name')).split('</span>')[0]; };
        expect(nameOf('muse-1')).toContain('<em class="ag-x t-rev on">＋41.5億</em>'); // weekly used up: solid tag
        expect(nameOf('muse-3')).toContain('<em class="ag-x t-rev">＋1.1億</em>');
        expect(nameOf('muse-4')).toContain('<em class="ag-x t-rev on">＋額外</em>');
        expect(nameOf('muse-2')).not.toContain('ag-x');
        // a spare tag beside the ring, used only where the one under the name would cover something (measured in the browser)
        expect(el.innerHTML).toContain('<span class="ag-xt t-rev on" data-x="muse-1"');
        expect(el.innerHTML).not.toMatch(/class="ag-xt[^"]*" data-x="muse-2"/);
        // the overview lists every Muse's weekly and extra usage, the one way the narrow map shows them
        const overview = aside.innerHTML;
        expect(overview).toContain('用量：誰還能接工作');
        expect(overview).toContain('<b>muse-1</b><span class="t-rev">每週 0%</span><span class="t-rev">額外 41.5 億（已用 4%）・正在用</span>');
        expect(overview).toContain('<b>muse-2</b><span class="t-ok">每週 50%</span><span class="t-dim">額外 沒有</span>');
        expect(overview).toContain('<b>muse-4</b><span class="t-rev">每週 2%</span><span class="t-rev">額外 有（讀不到剩多少）・正在用</span>');
        expect(el.innerHTML).toContain('aria-label="muse-1，待命，每週剩 0%，額外符元 41.5 億（已用 4%）');
        const open = id => { el.listeners.click({ target: { closest: () => ({ getAttribute: k => (k === 'data-ag' ? 'node' : id) }) } }); return aside.innerHTML; };
        const d1 = open('muse-1');
        expect(d1).toContain('<span>額外符元剩餘</span><b class="t-rev">41.5 億</b>');
        expect(d1).toContain('已用 4%；不會過期；每週用完，接著用額外符元');
        expect(d1).not.toContain('另有額外用量');
        expect(open('muse-3')).toContain('<small>已用 0%</small>');
        expect(open('muse-2')).not.toContain('額外符元');
        // used up: red, and the weekly bar is red too
        const out = snapshot(); out.nodes[1].usage = { leftPct: 0, extraLeft: 0, extraUsedPct: 100 };
        const el2 = { ...el, innerHTML: '', listeners: {}, addEventListener: (t, f) => { el2.listeners[t] = f; } };
        window.HubAgents.mount(el2, { data: { snapshot: out } });
        expect(el2.innerHTML).toContain('<em class="ag-x t-bad">額外用完</em>');
        expect(window.HubAgents.extraOf({ leftPct: 50, extraLeft: 375000000 })).toMatchObject({ on: false, out: false });
        expect(window.HubAgents.extraOf({ leftPct: 50 })).toBeNull();
        // the narrow map draws no extra tags (too crowded); the overview below it has them
        const css = fs.readFileSync(path.resolve(__dirname, '../../aihankapps-hub/hub-agents.css'), 'utf8');
        expect(css).toMatch(/@container \(max-width:520px\)\{\s*[^}]*\.ag-name \.ag-x,\.ag-xt\{display:none\}/);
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

describe('zoom in and out to read the details (Hank 2026-12-15「Agent 動態加上可以在畫面放大縮小 看細節」)', () => {
    const SRC = path.resolve(__dirname, '../../aihankapps-hub/hub-agents.js');
    const CSS = path.resolve(__dirname, '../../aihankapps-hub/hub-agents.css');
    const boot = () => {
        const window = {};
        vm.runInNewContext(fs.readFileSync(SRC, 'utf8'), { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
        return window.HubAgents;
    };
    // A page with just enough of the DOM: the zoom frame (.ag-view, 600×600 on screen at 100,50), the map and the toolbar.
    const page = () => {
        const target = extra => {
            const t = { L: {}, addEventListener(type, f) { (t.L[type] = t.L[type] || []).push(f); },
                removeEventListener(type, f) { t.L[type] = (t.L[type] || []).filter(x => x !== f); },
                fire(type, ev) { (t.L[type] || []).forEach(f => f(ev)); }, ...extra };
            return t;
        };
        const button = k => ({ disabled: false, textContent: '', getAttribute: () => k, closest() { return this; } });
        const buttons = { out: button('out'), reset: button('reset'), in: button('in') };
        const bar = target({ querySelector: s => buttons[/data-agz="(\w+)"/.exec(s)[1]] });
        const css = {}, cls = new Set();
        const stage = { style: { setProperty: (k, v) => { css[k] = v; } }, getBoundingClientRect: () => ({ width: 0 }) };
        const view = target({ clientWidth: 600, clientHeight: 600, scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 100, top: 50 }), setPointerCapture() {},
            classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), add: c => cls.add(c), remove: c => cls.delete(c) } });
        const el = { innerHTML: '', L: {}, addEventListener(type, f) { el.L[type] = f; }, removeEventListener(type) { delete el.L[type]; }, querySelectorAll: () => [], contains: () => true,
            querySelector: s => (s === '.ag-view' ? view : s === '.ag-stage' ? stage : s === '.ag-zbar' ? bar : { innerHTML: '', classList: { add() {} } }) };
        const press = k => bar.fire('click', { target: buttons[k] });
        return { el, view, bar, buttons, css, cls, press };
    };
    const ev = extra => ({ preventDefault: jest.fn(), stopPropagation: jest.fn(), ...extra });

    test('zooming keeps what is under the pointer where it is, between 100% and 400%', () => {
        const { zoomAt, zoomStep } = boot();
        // at 2× scrolled to (300, 200), the pointer at (150, 90) of a 600×600 frame, zoom to 3×
        const r = zoomAt(2, 3, 300, 200, 150, 90, 600, 600);
        expect(r.z).toBe(3);
        expect((r.left + 150) / 3).toBeCloseTo((300 + 150) / 2, 9);
        expect((r.top + 90) / 3).toBeCloseTo((200 + 90) / 2, 9);
        expect(zoomAt(1, 0.5, 0, 0, 10, 10, 600, 600)).toEqual({ z: 1, left: 0, top: 0 });
        expect(zoomAt(3, 9, 0, 0, 0, 0, 600, 600).z).toBe(4);
        // never scrolled past the map's edge
        const edge = zoomAt(4, 2, 1800, 1800, 600, 600, 600, 600);
        expect(edge.left).toBeLessThanOrEqual(600 * 2 - 600);
        expect(zoomStep(1, 1)).toBe(1.5);
        expect(zoomStep(1.5, -1)).toBe(1);
        expect(zoomStep(3.375, 1)).toBe(4);
        expect(zoomStep(1, -1)).toBe(1);
    });

    test('the toolbar, Ctrl/⌘ + wheel, a two-finger pinch and dragging all work, and a drag is not a click', () => {
        const api = boot(), p = page();
        const dispose = api.mount(p.el, { data: { snapshot: snapshot(), importedAt: NOW } });
        expect(p.css['--agz']).toBe('1');
        expect(p.buttons.reset.textContent).toBe('100%');
        expect(p.buttons.out.disabled).toBe(true);
        expect(p.cls.has('is-zoomed')).toBe(false);

        p.press('in');
        expect(p.css['--agz']).toBe('1.5');
        expect(Number(p.css['--agt'])).toBeCloseTo(Math.pow(1.5, 0.75), 3);
        expect(p.buttons.reset.textContent).toBe('150%');
        expect(p.cls.has('is-zoomed')).toBe(true);
        expect(p.view.scrollLeft).toBeCloseTo(150, 9); // the middle of the map stays in the middle

        const plain = ev({ deltaY: -100, clientX: 100, clientY: 50 });
        p.view.fire('wheel', plain);
        expect(plain.preventDefault).not.toHaveBeenCalled(); // a plain wheel scrolls the page as before
        expect(api.zoomView.z).toBe(1.5);
        const before = (p.view.scrollLeft + 0) / 1.5;
        const ctrl = ev({ ctrlKey: true, deltaY: -100, deltaMode: 0, clientX: 100, clientY: 50 });
        p.view.fire('wheel', ctrl);
        expect(ctrl.preventDefault).toHaveBeenCalled();
        expect(api.zoomView.z).toBeCloseTo(1.5 * Math.exp(0.25), 9);
        expect((p.view.scrollLeft + 0) / api.zoomView.z).toBeCloseTo(before, 9);

        // drag 40px to the left with the mouse: the map moves with it, and letting go does not open a node
        const left0 = p.view.scrollLeft;
        p.view.fire('pointerdown', ev({ pointerType: 'mouse', button: 0, pointerId: 1, clientX: 400, clientY: 300 }));
        p.view.fire('pointermove', ev({ pointerId: 1, clientX: 360, clientY: 300 }));
        expect(p.view.scrollLeft).toBe(left0 + 40);
        p.view.fire('pointerup', ev({ pointerId: 1 }));
        const afterDrag = ev();
        p.view.fire('click', afterDrag);
        expect(afterDrag.stopPropagation).toHaveBeenCalled();
        const realClick = ev();
        p.view.fire('pointerdown', ev({ pointerType: 'mouse', button: 0, pointerId: 2, clientX: 400, clientY: 300 }));
        p.view.fire('pointerup', ev({ pointerId: 2 }));
        p.view.fire('click', realClick);
        expect(realClick.stopPropagation).not.toHaveBeenCalled(); // a click that did not move still opens the node

        // two fingers spread from 100px apart to 200px apart: twice the size, capped at 400%
        const z0 = api.zoomView.z, t = (x1, x2) => ({ touches: [{ clientX: x1, clientY: 300 }, { clientX: x2, clientY: 300 }] });
        p.view.fire('touchstart', ev(t(350, 450)));
        const move = ev(t(300, 500));
        p.view.fire('touchmove', move);
        expect(move.preventDefault).toHaveBeenCalled();
        expect(api.zoomView.z).toBeCloseTo(Math.min(4, z0 * 2), 9);
        p.view.fire('touchend', ev({ touches: [] }));

        // the hub redraws the whole page every 5 minutes: the zoom carries over
        dispose();
        expect((p.view.L.wheel || []).length + (p.bar.L.click || []).length).toBe(0);
        const again = page();
        api.mount(again.el, { data: { snapshot: snapshot(), importedAt: NOW } });
        expect(Number(again.css['--agz'])).toBeCloseTo(api.zoomView.z, 9);
        expect(again.cls.has('is-zoomed')).toBe(true);
        again.press('reset');
        expect(again.css['--agz']).toBe('1');
        expect(again.cls.has('is-zoomed')).toBe(false);
    });

    test('the page has the toolbar above the map, and the map\'s text grows with the zoom', () => {
        const api = boot(), el = page().el;
        api.mount(el, { data: { snapshot: snapshot(), importedAt: NOW } });
        expect(el.innerHTML).toMatch(/class="ag-ztools".*data-agz="out".*data-agz="reset".*data-agz="in".*<div class="ag-zoom"><div class="ag-view"><div class="ag-stage">/);
        const css = fs.readFileSync(CSS, 'utf8');
        expect(css).toMatch(/\.ag-stage\{[^}]*width:calc\(100% \* var\(--agz,1\)\)/);
        // every font size that follows the map's width has its upper bound times the text zoom (or zooming would not make it bigger)
        const clamps = css.match(/clamp\([^()]*cqw,[^;]*?\)\)?/g) || [];
        expect(clamps.length).toBeGreaterThan(5);
        for (const c of clamps) expect(c).toMatch(/cqw,calc\([\d.]+px \* var\(--agt,1\)\)/);
        // at 100% nothing is cut off at the frame (the bottom names hang below the map as before); zoomed, the frame scrolls
        expect(css).not.toMatch(/\.ag-view\{[^}]*overflow:hidden/);
        expect(css).toMatch(/\.ag-view\.is-zoomed\{[^}]*overflow:auto/);
        // the text grows, a little slower than the map, so crowded labels move apart
        const { zoomText } = api;
        expect(zoomText(1)).toBe(1);
        expect(zoomText(2.25)).toBeGreaterThan(1.5);
        expect(zoomText(2.25)).toBeLessThan(2.25);
    });
});
