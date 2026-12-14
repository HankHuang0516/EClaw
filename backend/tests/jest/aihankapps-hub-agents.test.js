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
        { at: new Date(NOW - 12 * 60000).toISOString(), ev: 'send', muse: 'muse-1', text: SECRET, delivered: 'working' },
        { at: new Date(NOW - 10 * 60000).toISOString(), ev: 'undelivered', muse: 'muse-1', detail: 'Muse 標「未確認送達」，對方沒收到：' + SECRET },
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
            { at: iso(NOW - 30 * 60000), ev: 'send', by: 'cli', muse: 'muse-8', text: '（總站 Claude）開始：請照派工 #24 續做。' + SECRET },
            { at: iso(NOW - 20 * 60000), ev: 'send', by: 'cli', muse: 'muse-8', text: '（總站 Claude）收到，' + SECRET },
            { at: iso(NOW - 10 * 60000), ev: 'send', muse: 'muse-8', text: '#99 not from the commander' },
            { at: iso(NOW - 2 * DAY), ev: 'send', by: 'cli', muse: 'muse-5', text: '【派工 #16】' }
        ].map(e => JSON.stringify(e));
        const act = agents.consoleActivity(lines, NOW);
        expect(act.events.filter(e => e.kind === 'dispatch').map(e => e.text)).toEqual(['總指揮派工 #23 給 muse-7', '總指揮放行 #22，muse-4 可以往下做', '總指揮補充 #24 的做法給 muse-8']);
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

describe('plain-language events: what happened, why, and whether anyone has to act (Hank 2026-12-14)', () => {
    // Hank 12/14：「Agent 動態頁是給人看的，不清楚的說法都要改成白話（含原因、要不要處理）」 — 10:41 「muse-8 的分頁重新連線」 看不懂。
    const MIN = 60000, DAY = 24 * HOUR;
    const iso = t => new Date(t).toISOString();
    const at = (min, o) => JSON.stringify({ at: iso(NOW - min * MIN), ...o });
    const ACTS = ['none', 'auto', 'commander', 'hank'];
    const QUIET = n => `${n} 分鐘沒收到 Muse 的即時訊框，另開連線聽 30 秒也是 0 則，新訊息和背景排程的核准卡不會出現 → 重新整理分頁（20 分鐘最多一次）`;
    const SAME = '重新整理後最後一則訊息一樣 → 原本可能只是閒置（quiet，可能誤判）';
    const CHANGED = '重新整理後最後一則訊息變了 → 原本確實沒在更新（quiet）：' + SECRET;
    const tab = (label, extra = {}) => ({ label, agent: 'someone_gmail_' + label, alive: true, cards: 0, undelivered: [], stuckAllow: 0, state: '', recent: [], ...extra });

    test('10:41 muse-8: a reload of a tab that was only idle says so, and that nobody has to do anything', () => {
        const lines = [
            at(30, { ev: 'ws-reload', muse: 'muse-8', detail: QUIET(15) }),
            at(29, { ev: 'ws-reload-result', muse: 'muse-8', detail: SAME }),
            at(20, { ev: 'ws-reload', muse: 'muse-7', detail: QUIET(12) }),
            at(19, { ev: 'ws-reload-result', muse: 'muse-7', detail: CHANGED }),
            at(10, { ev: 'ws-reload', muse: 'muse-6', detail: '跟 Muse 的即時連線連續 3 次連不上（Error during WebSocket handshake: Unexpected response code: 502），新訊息和背景排程的核准卡不會出現 → 重新整理分頁（20 分鐘最多一次）' }),
            at(8, { ev: 'ws-reload', muse: 'muse-4', detail: '按了允許，但卡 4 分鐘一直灰著，新訊息和背景排程的核准卡不會出現 → 重新整理分頁（20 分鐘最多一次）' }),
            at(2, { ev: 'ws-reload', muse: 'muse-5', detail: QUIET(20) })
        ];
        const { events, per } = agents.consoleActivity(lines, NOW);
        const of = muse => events.find(e => e.node === muse);
        expect(of('muse-8')).toEqual({ at: NOW - 30 * MIN, node: 'muse-8', kind: 'reconnect', text: '總站自動重新整理了 muse-8 的分頁',
            why: 'muse-8 已經 15 分鐘沒有任何動靜，總站以為斷線；重新整理後畫面一樣，它其實只是閒著', act: 'none' });
        expect(of('muse-7')).toMatchObject({ act: 'auto', why: 'muse-7 已經 12 分鐘沒有任何動靜，總站以為斷線；重新整理後出現新訊息，原本真的斷線，現在接回了' });
        expect(of('muse-6')).toMatchObject({ act: 'auto', why: '總站連續 3 次連不上 muse-6 的即時連線，新訊息和批准卡會出不來，重新整理讓它重連' });
        expect(of('muse-4')).toMatchObject({ act: 'auto', why: 'muse-4 按了允許後灰著 4 分鐘沒反應（回應沒傳回來），重新整理讓它接回' });
        expect(of('muse-5')).toMatchObject({ act: 'auto', why: 'muse-5 已經 20 分鐘沒有任何動靜，總站以為斷線；還沒比對出是不是誤判' });
        // the result line is folded into its reload, not a line of its own; nothing from the log's text is copied
        expect(events).toHaveLength(5);
        expect(JSON.stringify(events)).not.toContain(SECRET);
        expect(per['muse-8']).toMatchObject({ reloads24h: 1, idleReloads24h: 1 });
        expect(per['muse-7']).toMatchObject({ reloads24h: 1, idleReloads24h: 0 });
    });

    test('a Muse with two tabs gets each reload answered; a result never goes to a reload minutes older (12/14 muse-7, console restarts)', () => {
        const seconds = (s, o) => JSON.stringify({ at: iso(NOW - 60 * MIN + s * 1000), ...o });
        const lines = [
            // 02:07:49 a reload whose result never came (the console restarted), then two tabs reloaded at once at 02:14:51
            seconds(0, { ev: 'ws-reload', muse: 'muse-7', detail: QUIET(5) }),
            seconds(422, { ev: 'ws-reload', muse: 'muse-7', detail: QUIET(5) }),
            seconds(422, { ev: 'ws-reload', muse: 'muse-7', detail: QUIET(5) }),
            seconds(442, { ev: 'ws-reload-result', muse: 'muse-7', detail: SAME }),
            seconds(490, { ev: 'ws-reload-result', muse: 'muse-7', detail: SAME })
        ];
        const { events, per } = agents.consoleActivity(lines, NOW);
        expect(events.map(e => [e.why, e.act])).toEqual([
            ['muse-7 已經 5 分鐘沒有任何動靜，總站以為斷線；重新整理後沒有比對結果，不知道是不是誤判', 'auto'],
            ['muse-7 已經 5 分鐘沒有任何動靜，總站以為斷線；重新整理後畫面一樣，它其實只是閒著', 'none'],
            ['muse-7 已經 5 分鐘沒有任何動靜，總站以為斷線；重新整理後畫面一樣，它其實只是閒著', 'none']]);
        expect(per['muse-7']).toMatchObject({ reloads24h: 3, idleReloads24h: 2 });
    });

    test('every kind of line in the feed comes in three parts, and the hub keeps them', () => {
        const lines = [
            at(200, { ev: 'send', by: 'cli', muse: 'muse-1', text: '【派工 #30】' + SECRET }),
            at(190, { ev: 'send', by: 'cli', muse: 'muse-1', text: '派工 #30 第二階段放行' }),
            at(180, { ev: 'send', by: 'cli', muse: 'muse-1', text: '派工 #30 補充：' + SECRET }),
            at(170, { ev: 'undelivered', muse: 'muse-2', detail: 'Muse 標「未確認送達」，對方沒收到：' + SECRET }),
            at(168, { ev: 'auto-resend', muse: 'muse-2', ok: true, delivered: 'working', text: SECRET }),
            at(160, { ev: 'undelivered', muse: 'muse-3', detail: 'Muse 標「未確認送達」，對方沒收到：' + SECRET }),
            at(150, { ev: 'stall-reload', muse: 'muse-4', detail: '叫到前面後仍「仍在傳送中」，重新整理分頁，畫面回來後重送：' + SECRET }),
            at(149, { ev: 'auto-resend', muse: 'muse-4', ok: true, delivered: 'working', detail: '重新整理後重送', text: SECRET }),
            at(140, { ev: 'stall-reload', muse: 'muse-5', detail: '叫到前面後仍「仍在傳送中」，重新整理分頁（讀不到原文，不重送）' }),
            at(130, { ev: 'reload', by: 'cli', muse: 'muse-6', detail: '重新整理前狀態：閒置' }),
            at(120, { ev: 'tab-hung-reopen', muse: 'muse-7', detail: 'muse-7 的分頁卡死 4 分鐘（Runtime.evaluate 逾時），已關掉卡死的分頁，用設定檔 Profile 7 另開新視窗（一小時最多 3 次）' }),
            at(110, { ev: 'tab-reopen', muse: 'muse-8', detail: 'muse-8 的分頁不見超過 1 分鐘，重開設定檔 Profile 8（一小時最多 3 次）' }),
            at(100, { ev: 'session-reset', muse: 'muse-1', detail: 'Runtime.evaluate 逾時' }),
            at(90, { ev: 'disconnect', muse: 'muse-2', detail: '除錯連線斷了，5 秒內重連' }),
            at(80, { ev: 'ws-reload', muse: 'muse-3', detail: QUIET(15) }),
            at(79, { ev: 'ws-reload-result', muse: 'muse-3', detail: SAME })
        ];
        const files = { 'runs/20261213T010000Z.json': { status: 'PUBLISHED', items: [1, 2, 3] }, 'runs/20261213T003000Z.json': { status: 'SKIPPED_BUDGET: 9% / 30h > budget' },
            'runs/20261212T233000Z.json': { status: 'NO_CANDIDATES' }, 'runs/20261212T223000Z.json': { status: 'BLOCKED_LOGIN_OUT', loginNote: SECRET }, 'runs/20261212T213000Z.json': { status: 'PUBLISHED', published: 0 } };
        const git = { list: () => Object.keys(files).map(f => f.slice(5)), show: (b, f) => JSON.stringify(files[f]) };
        const dcard = agents.platformRuns(git, 'wishlist/dcard-muse-state', 'dcard', NOW);
        expect(dcard.runs.map(r => r.state)).toEqual([null, 'budget', 'none', 'login', null]);
        const gate = ['2026-12-13 09:30:00 跑了核對，結束碼 0；新核 5 件：5 通過、0 不通過', '2026-12-13 09:40:00 跑了核對，結束碼 1；新核 4 件：2 通過、2 不通過'].join('\n');
        const verifier = agents.verifierState('/nowhere', NOW, file => { if (file.endsWith('gate.log')) return gate; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); });
        const dot = { state: { state: 'READY' }, work: agents.dotWork([{ number: 401, state: 'MERGED', mergedAt: iso(NOW - 30 * MIN), createdAt: iso(NOW - HOUR) }], NOW) };
        const reports = [{ muse: 'muse-1', at: NOW - 60 * MIN, kind: 'stuck', num: 30 }, { muse: 'muse-1', at: NOW - 50 * MIN, kind: 'done', num: 30 }, { muse: 'muse-1', at: NOW - 40 * MIN, kind: 'ack', num: 30 }];
        const consoleState = { updatedAt: iso(NOW), tabs: ['muse-1', 'muse-2', 'muse-3', 'muse-4', 'muse-5', 'muse-6', 'muse-7', 'muse-8'].map(l => tab(l)), usage: {} };
        const snap = agents.buildSnapshot({ now: NOW, consoleState, logLines: lines, roster: { platforms: { dcard: { primary: 'muse-3', standby: null, stateBranch: 'wishlist/dcard-muse-state' } } },
            platformWork: { dcard }, dot, verifier: { ...verifier, status: 'warn' }, claude: null, commanderActiveAt: null, reports });
        expect(validateAgents(snap, NOW)).toEqual(snap);
        const kinds = new Set(snap.events.map(e => e.kind));
        for (const k of ['dispatch', 'report', 'undelivered', 'reconnect', 'listed', 'skipped', 'merged', 'verified', 'failed']) expect(kinds).toContain(k);
        for (const e of snap.events) {
            expect(typeof e.text).toBe('string');
            expect(typeof e.why).toBe('string');
            expect(e.why.length).toBeGreaterThan(4);
            expect(e.why.length).toBeLessThanOrEqual(120);
            expect(ACTS).toContain(e.act);
            expect(e.text).not.toMatch(/重新連線|有一則訊息沒確認送達/);
        }
        expect(JSON.stringify(snap)).not.toMatch(/SYNTHETIC|gmail|Runtime\.evaluate|Profile 7/);
        const say = text => snap.events.find(e => e.text === text);
        expect(say('muse-2 有一則訊息沒送到')).toMatchObject({ kind: 'undelivered', why: 'Muse 畫面標「未確認送達」，它沒收到這則；總站已自動重送', act: 'auto' });
        expect(say('muse-3 有一則訊息沒送到')).toMatchObject({ why: 'Muse 畫面標「未確認送達」，它沒收到這則；總站沒有自動重送，要總指揮重送', act: 'commander' });
        expect(say('總站重新整理了 muse-4 的分頁')).toMatchObject({ why: '送給它的訊息一直停在「仍在傳送中」，它沒收到；重新整理後已自動重送', act: 'auto' });
        expect(say('總站重新整理了 muse-5 的分頁')).toMatchObject({ why: '送給它的訊息一直停在「仍在傳送中」，它沒收到；讀不到那則原文，沒辦法重送，要總指揮重送', act: 'commander' });
        expect(say('總指揮手動重新整理了 muse-6 的分頁')).toMatchObject({ why: '總指揮在處理這個分頁的問題（重新整理前它閒著）', act: 'commander' });
        expect(say('總站替 muse-7 重開了分頁')).toMatchObject({ why: '原本的分頁卡住 4 分鐘沒有回應；對話存在 Muse 上，重開不會不見', act: 'auto' });
        expect(say('總站替 muse-8 重開了分頁')).toMatchObject({ why: '它的分頁不見超過 1 分鐘；對話存在 Muse 上，重開不會不見', act: 'auto' });
        expect(say('總站重接 muse-1 分頁的監看連線')).toMatchObject({ act: 'auto' });
        expect(say('總站和 muse-2 分頁的監看連線斷了一下')).toMatchObject({ why: '這是總站自己用來看分頁的連線，5 秒內自動接回；Muse 照常工作', act: 'auto' });
        expect(say('總指揮派工 #30 給 muse-1')).toMatchObject({ why: '總指揮經工作總站交給它一份新工作', act: 'none' });
        expect(say('muse-1 回報 #30 卡住')).toMatchObject({ why: '它在回覆裡說卡住、被擋下或被限流，停下來等指示', act: 'commander' });
        expect(say('muse-1 回報 #30 完成')).toMatchObject({ why: '派給它的工作做完了，等總指揮核對結果', act: 'commander' });
        expect(say('Dcard 上架 3 件')).toMatchObject({ kind: 'listed', why: 'muse-3 跑完這一輪上架排程', act: 'none' });
        expect(snap.events.filter(e => e.node === 'p-dcard' && e.kind === 'skipped').map(e => [e.why, e.act])).toEqual([
            ['muse-3 這週用量照進度不夠用，飛輪規則先跳過這輪省用量', 'none'],
            ['找不到可以上架的新商品', 'none'],
            ['平台顯示沒登入，上架不了；要重新登入（需要密碼時才找 Hank）', 'commander'],
            ['這一輪跑完了，但紀錄裡沒有上架任何商品', 'none']]);
        expect(say('上架核對：新核 4 件，2 件沒通過')).toMatchObject({ kind: 'failed', act: 'commander' });
        expect(say('上架核對：新核 5 件全部通過')).toMatchObject({ kind: 'verified', act: 'none' });
        expect(say('Dot 的 PR #401 合併進 QA 分支')).toMatchObject({ act: 'none' });
        // the Muse's own detail rows, worded for a person
        const m3 = snap.nodes.find(n => n.id === 'muse-3').meta;
        expect(m3).toEqual(expect.arrayContaining([['分頁被重新整理或重開（24h）', '1 次，其中 1 次只是閒著被誤判'], ['總站替它按的批准卡（24h）', '0 張']]));
        expect(m3.map(r => r[0])).not.toContain('重新連線（24h）');
    });

    test('an undelivered message waits for the console\'s own resend, then turns to the commander', () => {
        const line = at(1, { ev: 'undelivered', muse: 'muse-2', detail: 'x' });
        expect(agents.consoleActivity([line], NOW).events[0]).toMatchObject({ why: 'Muse 畫面標「未確認送達」，它沒收到這則；總站約 90 秒後會自動重送一次', act: 'auto' });
        expect(agents.consoleActivity([line], NOW + 15 * MIN).events[0]).toMatchObject({ act: 'commander' });
        const failed = agents.consoleActivity([line, at(0, { ev: 'auto-resend', muse: 'muse-2', ok: true, delivered: 'alert' })], NOW).events[0];
        expect(failed).toMatchObject({ why: 'Muse 畫面標「未確認送達」，它沒收到這則；總站自動重送也沒送到，要總指揮重送', act: 'commander' });
    });

    test('the hub takes the reason and one of four answers, and nothing else', () => {
        const ok = snapshot({ events: [{ at: NOW - HOUR, node: 'muse-1', kind: 'reconnect', text: '總站自動重新整理了 muse-1 的分頁', why: '它其實只是閒著', act: 'none' }] });
        expect(validateAgents(ok, NOW)).toEqual(ok);
        for (const act of ACTS) expect(validateAgents(snapshot({ events: [{ ...ok.events[0], act }] }), NOW).events[0].act).toBe(act);
        expect(validateAgents(snapshot(), NOW).events[0]).toEqual({ at: NOW - HOUR, node: 'p-fb', kind: 'listed', text: 'FB 上架 3 件' }); // older snapshots still pass
        for (const bad of [{ act: 'maybe' }, { act: 'Hank' }, { why: 'x'.repeat(121) }, { why: 'a\nb' }, { why: '' }, { who: 'Hank' }]) {
            expect(refused(() => validateAgents(snapshot({ events: [{ ...ok.events[0], ...bad }] }), NOW))).toBe('IMPORT_AGENTS');
        }
    });

    test('the page shows what happened, why, and a badge for whether anyone has to act', () => {
        const window = {};
        vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../aihankapps-hub/hub-agents.js'), 'utf8'), { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
        const aside = { innerHTML: '', classList: { add() {} } };
        const el = { innerHTML: '', listeners: {}, addEventListener: (t, f) => { el.listeners[t] = f; }, removeEventListener() {}, querySelector: () => aside, querySelectorAll: () => [], contains: () => true };
        const s = snapshot({ events: [
            { at: NOW - 3 * MIN, node: 'muse-1', kind: 'reconnect', text: '總站自動重新整理了 muse-1 的分頁', why: 'muse-1 已經 15 分鐘沒有任何動靜，總站以為斷線；重新整理後畫面一樣，它其實只是閒著', act: 'none' },
            { at: NOW - 2 * MIN, node: 'muse-1', kind: 'undelivered', text: 'muse-1 有一則訊息沒送到', why: ATTACK, act: 'commander' },
            { at: NOW - MIN, node: 'muse-1', kind: 'report', text: 'muse-1 回報 #30 完成', why: '派給它的工作做完了', act: 'hank' },
            { at: NOW - 30 * MIN, node: 'p-fb', kind: 'listed', text: 'FB 上架 3 件' }] });
        window.HubAgents.mount(el, { data: { snapshot: s, importedAt: NOW } });
        const feed = aside.innerHTML;
        expect(feed).toContain('它其實只是閒著');
        for (const word of ['不用處理', '總指揮處理中', '要 Hank']) expect(feed).toContain(word);
        expect(feed).toContain('FB 上架 3 件'); // an older line without a reason still shows
        expect(feed).not.toContain('<img');
        expect(feed).not.toContain('重新連線');
        expect(window.HubAgents.ACT).toEqual({ none: ['不用處理', 'dim'], auto: ['總站已自動處理', 'ok'], commander: ['總指揮處理中', 'gold'], hank: ['要 Hank', 'bad'] });
        // the commander's line no longer says Slack (12/14 起派工走工作總站)
        el.listeners.click({ target: { closest: () => ({ getAttribute: k => (k === 'data-ag' ? 'link' : '0') }) } });
        expect(aside.innerHTML).toContain('工作總站');
        expect(aside.innerHTML).not.toContain('Slack');
    });
});
