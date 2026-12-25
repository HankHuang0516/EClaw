/**
 * Agent 動態: the snapshot's contract (backend/aihankapps-hub-agents.js), how it rides the existing import and /data
 * Page renderer moved by 看板 #197: backend/aihankapps-hub/hub-agents.js -> backend/public/AiHankApps/shared/agents-constellation.js
 * (shared by the hub page and the public page; same window.HubAgents API, same classes and strings).
 * answer, the Mac collector (tools/aihankapps-hub/agents.js) and the page module. Synthetic data only.
 */
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { validateAgents, MAX_OTHERS, MAX_AGENTS, MAX_EVENTS, LARGEST, limitsFor } = require('../../aihankapps-hub-agents');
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

    test('work.donePerHour is the one-decimal 24-hour average; anything else in work is refused (#289)', () => {
        const ok = snapshot(); ok.nodes[1].work.donePerHour = 1.5;
        expect(validateAgents(ok, NOW)).toEqual(ok);
        const nul = snapshot(); nul.nodes[1].work.donePerHour = null;
        expect(validateAgents(nul, NOW)).toEqual(nul);
        for (const bad of ['1.5', -0.1, 1000001, NaN]) {
            const s = snapshot(); s.nodes[1].work.donePerHour = bad;
            expect(refused(() => validateAgents(s, NOW))).toBe('IMPORT_AGENTS');
        }
        const extra = snapshot(); extra.nodes[1].work.unlisted = 1;
        expect(refused(() => validateAgents(extra, NOW))).toBe('IMPORT_AGENTS');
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
        ['more nodes that are not agents than the hub keeps', s => { for (let i = 0; i < MAX_OTHERS; i++) s.nodes.push({ id: 'n' + i, kind: 'tool', label: 'n' + i, status: 'ok' }); }],
        ['more agents than the hub keeps at all', s => { for (let i = 0; i < MAX_AGENTS; i++) s.nodes.push({ id: 'a' + i, kind: 'agent', label: 'a' + i, status: 'idle' }); }],
        ['more links than its agents bring room for', s => {
            for (let i = 0; i < 20; i++) {
                s.nodes.push({ id: 't' + i, kind: 'tool', label: 't' + i, status: 'ok' });
                for (const kind of ['dispatch', 'verify', 'approve', 'report', 'assign']) s.links.push({ from: 'commander', to: 't' + i, kind });
            }
        }],
        ['a left-out count that is not a whole number', s => { s.left = { agents: 1.5 }; }],
        ['a left-out count with names in it', s => { s.left = { agents: 1, names: ['muse-9'] }; }],
        ['another schema version', s => { s.v = 2; }],
    ])('refuses %s', (_name, change) => {
        const s = snapshot(); change(s);
        expect(refused(() => validateAgents(s, NOW))).toBe('IMPORT_AGENTS');
    });

    // 2026-12-23 (Hank「Agent 動態 為何沒有同步最新的代理數量 必須走長期方案的修復方式」): the fixed 40 nodes counted the Muses,
    // and from 12/22 the collector had to leave Muses out. The limits grow with the agents now.
    test('what a snapshot may carry grows with its agents, so adding Muses never needs a new limit', () => {
        // the nodes that are not agents keep the old fixed allowance; each agent brings 4 links and 1.5 KB
        expect(limitsFor(0)).toEqual({ agents: MAX_AGENTS, others: MAX_OTHERS, links: 80, events: 40, meta: 10, bytes: 48 * 1024 });
        expect(limitsFor(41)).toMatchObject({ links: 80 + 4 * 41, bytes: 48 * 1024 + 1536 * 41 });
        expect(limitsFor(MAX_AGENTS + 50)).toEqual(limitsFor(MAX_AGENTS));
        expect(LARGEST).toMatchObject({ nodes: MAX_OTHERS + MAX_AGENTS, links: limitsFor(MAX_AGENTS).links, bytes: limitsFor(MAX_AGENTS).bytes });
        for (const count of [40, 41, 120, MAX_AGENTS]) {
            const s = snapshot();
            for (let i = 2; i <= count; i++) {
                s.nodes.push({ id: 'muse-' + i, kind: 'agent', label: 'muse-' + i, role: '待命', status: 'idle', group: 'Muse', usage: { leftPct: 50 }, work: { done24h: 0, unit: '件' },
                    comm: { perHour: 0 }, meta: [['方案', '免費方案'], ['待核准', '0 件'], ['用量讀於', '09:58']] });
                s.links.push({ from: 'commander', to: 'muse-' + i, kind: 'dispatch', perHour: 0 });
            }
            expect(s.nodes.filter(n => n.kind === 'agent')).toHaveLength(count);
            expect(validateAgents(s, NOW)).toEqual(s);
        }
        // and what the collector had to leave out, when it ever has to, is kept for the hub's alert
        const left = snapshot({ left: { agents: 3 } });
        expect(validateAgents(left, NOW)).toEqual(left);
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

    test('work.donePerHour is the 24-hour average to one decimal: muse 48 → 2.0, Dot 3 merges → 0.1, none → 0.0 (#289)', () => {
        const platformWork48 = { 'fb+threads': { done24h: 48, rounds24h: 24, skipped24h: 0, lastAt: NOW - HOUR, parts: {}, runs: [] } };
        const dot3 = { state: consoleState.dot, work: agents.dotWork([
            { number: 1, state: 'MERGED', mergedAt: new Date(NOW - HOUR).toISOString(), createdAt: new Date(NOW - 2 * HOUR).toISOString() },
            { number: 2, state: 'MERGED', mergedAt: new Date(NOW - 2 * HOUR).toISOString(), createdAt: new Date(NOW - 3 * HOUR).toISOString() },
            { number: 3, state: 'MERGED', mergedAt: new Date(NOW - 3 * HOUR).toISOString(), createdAt: new Date(NOW - 4 * HOUR).toISOString() },
        ], NOW) };
        const snap = agents.buildSnapshot({ now: NOW, consoleState, logLines, roster, platformWork: platformWork48, dot: dot3,
            verifier: { status: 'ok', lastAt: NOW - HOUR, meta: [], events: [] }, claude: null, commanderActiveAt: null });
        expect(validateAgents(snap, NOW)).toEqual(snap);
        const by = Object.fromEntries(snap.nodes.map(n => [n.id, n]));
        expect(by['muse-1'].work).toMatchObject({ done24h: 48, donePerHour: 2 });
        expect(by.dot.work).toMatchObject({ done24h: 3, donePerHour: 0.1 });
        // muse-2's platform has no runs in this snapshot: 0 done, 0.0 per hour — still present, never invented
        expect(by['muse-2'].work).toMatchObject({ done24h: 0, donePerHour: 0 });
        // platforms and tools carry no donePerHour: the satellites only read agent nodes
        expect(by['p-fb-threads'].work.donePerHour).toBeUndefined();
        expect(by.console.work.donePerHour).toBeUndefined();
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
            throw Object.assign(new Error('ENOENT: ' + path.basename(file) + enc), { code: 'ENOENT' }); // no real files of this machine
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
        vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../public/AiHankApps/shared/agents-constellation.js'), 'utf8'), { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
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
        vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../public/AiHankApps/shared/agents-constellation.js'), 'utf8'), { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
        const big = window.HubAgents.big;
        expect([4200000000, 4250000000, 1000000000, 110000000, 1.1 * 1e8, 99999999, 99940000, 50000000, 12345, 0].map(big))
            .toEqual(['42 億', '42.5 億', '10 億', '1.1 億', '1.1 億', '1 億', '9994 萬', '5000 萬', '1.2 萬', '0']);
    });

    test('the page puts the extra tokens under each Muse and in its detail; none for a Muse without them', () => {
        const window = {};
        vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../public/AiHankApps/shared/agents-constellation.js'), 'utf8'), { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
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
        const css = fs.readFileSync(path.resolve(__dirname, '../../public/AiHankApps/shared/agents-constellation.css'), 'utf8');
        expect(css).toMatch(/@container \(max-width:520px\)\{\s*[^}]*\.ag-name \.ag-x,\.ag-xt\{display:none\}/);
    });
});
describe('every Muse the console knows is on the map (2026-12-15「Agent 動態沒有 11 以上的 muse，把類似問題都一併修復」)', () => {
    const MIN = 60000;
    const iso = t => new Date(t).toISOString();
    const tab = (label, extra = {}) => ({ label, agent: 'someone_gmail_' + label, alive: true, cards: 0, undelivered: [], stuckAllow: 0, state: '', recent: [], ...extra });
    const byId = snap => Object.fromEntries(snap.nodes.map(n => [n.id, n]));
    const muses = snap => snap.nodes.filter(n => n.group === 'Muse').map(n => n.label);
    // The console has run for an hour and wrote its state five seconds ago: what it does not list is not open.
    const looking = (tabs, extra = {}) => ({ updatedAt: iso(NOW - 5000), startedAt: iso(NOW - HOUR), tabs, usage: {}, ...extra });
    const build = (consoleState, more = {}) => agents.buildSnapshot({ now: NOW, consoleState, logLines: [], roster: null, platformWork: {}, dot: null, verifier: null, claude: null, commanderActiveAt: null, ...more });
    const ruten = { platforms: { ruten: { primary: 'muse-13', standby: 'muse-11', standbyReady: true, stateBranch: 'wishlist/ruten-muse-state' } } };
    const noFile = (file, enc) => { throw Object.assign(new Error('ENOENT: ' + path.basename(file) + enc), { code: 'ENOENT' }); };

    test('a Muse being signed up is on the map as 入職中 with when it began, and the console draws no line to it', () => {
        const snap = build(looking([tab('muse-1')]), { joining: { 'muse-13': NOW - 20 * MIN }, known: ['muse-1', 'muse-13'] });
        expect(validateAgents(snap, NOW)).toEqual(snap);
        const by = byId(snap);
        expect(by['muse-13']).toMatchObject({ kind: 'agent', label: 'muse-13', group: 'Muse', status: 'unknown', role: '入職中（12/13 09:40 開始）' });
        expect(by['muse-13'].meta).toEqual([['入職開始', '12/13 09:40'], ['工作總站', '入職完成前不碰它的分頁']]);
        expect(by['muse-13'].usage).toBeUndefined();
        expect(snap.events).toEqual(expect.arrayContaining([{ at: NOW - 20 * MIN, node: 'muse-13', kind: 'status', text: 'muse-13 開始入職（註冊、綁定中），完成前工作總站不碰它的分頁' }]));
        expect(snap.links).toEqual(expect.arrayContaining([{ from: 'commander', to: 'muse-13', kind: 'dispatch', perHour: 0 }, { from: 'console', to: 'muse-1', kind: 'approve', perHour: 0 }]));
        expect(snap.links.filter(l => l.from === 'console' && l.to === 'muse-13')).toEqual([]);
        expect(by['muse-1']).toMatchObject({ status: 'idle', role: '待命' });
        // what it already has to do is said after 入職中; the sign-up wins over a tab the console still lists
        const busy = byId(build(looking([tab('muse-1'), tab('muse-13')]), { joining: { 'muse-13': NOW - 20 * MIN }, roster: ruten }));
        expect(busy['muse-13']).toMatchObject({ status: 'unknown', role: '入職中（12/13 09:40 開始）；露天 主力' });
        // a start time that cannot be read (or lies in the future) is left out, and so is the feed line; one from days ago has no feed line
        const undated = build(looking([]), { joining: { 'muse-13': null, 'muse-14': NOW + HOUR, 'muse-15': NOW - 3 * 24 * HOUR } });
        expect(validateAgents(undated, NOW)).toEqual(undated);
        expect(byId(undated)['muse-13']).toMatchObject({ status: 'unknown', role: '入職中', meta: [['入職開始', '—'], ['工作總站', '入職完成前不碰它的分頁']] });
        expect(byId(undated)['muse-14'].role).toBe('入職中');
        expect(byId(undated)['muse-15'].role).toBe('入職中（12/10 10:00 開始）');
        expect(undated.events).toEqual([]);
        // only muse-N names count, N up to four digits (2026-12-23: two digits used to be the end, so muse-100 would have been left off)
        expect(muses(build(looking([]), { joining: { 'muse-?ab12': NOW, dot: NOW, 'muse-100': NOW, 'muse-10000': NOW, 'Muse-3': NOW, 'muse-7': NOW } }))).toEqual(['muse-7', 'muse-100']);
    });

    test('a Muse the console opened before and has no tab for now is on the map as 分頁沒開', () => {
        const known = ['muse-1', 'muse-2', 'muse-11'];
        const snap = build(looking([tab('muse-1')]), { known, roster: ruten });
        expect(validateAgents(snap, NOW)).toEqual(snap);
        const by = byId(snap);
        expect(by['muse-2']).toMatchObject({ status: 'offline', role: '分頁沒開' });
        expect(by['muse-2'].meta[0]).toEqual(['分頁', '總站沒看到這個 Muse 的分頁']);
        expect(by['muse-11']).toMatchObject({ status: 'offline', role: '分頁沒開；露天 備用' });
        expect(by['muse-1']).toMatchObject({ status: 'idle', role: '待命' });
        expect(by['muse-1'].meta.map(m => m[0])).not.toContain('分頁');
        // the roster names muse-13: it is drawn too, though the console never opened it
        expect(by['muse-13']).toMatchObject({ status: 'offline', role: '分頁沒開；露天 主力' });
        // a tab the console cannot put a name to yet may be that Muse's: not called closed
        const maybe = byId(build(looking([tab('muse-1'), tab('muse-?a1b2'), tab('muse-?c3d4')]), { known }));
        expect(maybe['muse-2']).toMatchObject({ status: 'unknown', role: '分頁沒開，或還在載入、停在登入頁' });
        expect(maybe['muse-2'].meta[0]).toEqual(['分頁', '總站沒看到；有 2 個分頁還認不出是誰的']);
        expect(Object.keys(maybe).filter(id => id.includes('?'))).toEqual([]);
        // the console just started, or stopped writing its state: it cannot say, so the Muse is unreadable and nothing more
        for (const state of [looking([tab('muse-1')], { startedAt: iso(NOW - 30000) }), looking([tab('muse-1')], { updatedAt: iso(NOW - agents.CONSOLE_FRESH - MIN) }), null]) {
            const unsure = byId(build(state, { known }));
            expect(unsure['muse-2']).toMatchObject({ status: 'unknown', role: '待命' });
            expect(unsure['muse-2'].meta.map(m => m[0])).not.toContain('分頁');
        }
    });

    test('Muses are in number order, two digits after one', () => {
        const snap = build(looking([tab('muse-10'), tab('muse-2'), tab('muse-1')], { usage: { 'muse-21': { left: 40, at: iso(NOW - HOUR) } } }), { known: ['muse-11', 'muse-9', 'muse-30', 'muse-3'], joining: { 'muse-12': NOW - HOUR } });
        expect(validateAgents(snap, NOW)).toEqual(snap);
        expect(muses(snap)).toEqual(['muse-1', 'muse-2', 'muse-3', 'muse-9', 'muse-10', 'muse-11', 'muse-12', 'muse-21', 'muse-30']);
    });

    test('only names and the start of a sign-up leave the console files; profile folders and browser ids stay on the Mac', () => {
        const read = (file, enc) => {
            if (file.endsWith(path.join('muse-console', 'onboarding.json'))) return JSON.stringify({ 'muse-13': { dir: '/Users/someone/' + SECRET + '/Folder 91', ctx: SECRET, since: iso(NOW - MIN) }, 'muse-14': {}, 'muse-?ab12': { since: iso(NOW) }, dot: { since: iso(NOW) } });
            if (file.endsWith(path.join('muse-console', 'profiles.json'))) return JSON.stringify({ 'muse-1': 'Folder 92', 'muse-12': 'Folder 93 ' + SECRET, 'someone@example.com': 'Default', 'muse-100': 'Folder 99', 'muse-10000': 'Folder 98' });
            return noFile(file, enc);
        };
        const got = agents.consoleRoster(read);
        expect(got).toEqual({ joining: { 'muse-13': NOW - MIN, 'muse-14': null }, known: ['muse-1', 'muse-12', 'muse-100'] });
        expect(JSON.stringify(got)).not.toMatch(/SYNTHETIC|Folder|Default|someone/);
        // no files, or files that are not what they should be: nobody
        expect(agents.consoleRoster(noFile)).toEqual({ joining: {}, known: [] });
        expect(agents.consoleRoster(() => '[1,2]')).toEqual({ joining: {}, known: [] });
        expect(agents.consoleRoster(() => 'not json')).toEqual({ joining: {}, known: [] });
    });

    test('a sign-up starting or ending is a state change: the watcher sees it and the collection sends it', async () => {
        const workDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agents-'));
        let onboarding = {}, profiles = { 'muse-5': 'Folder 94' }, tabs = [tab('muse-5')], clock = NOW;
        const read = (file, enc) => {
            if (file.endsWith(path.join('muse-console', 'state.json'))) return JSON.stringify({ updatedAt: iso(clock - 5000), startedAt: iso(NOW - HOUR), tabs, usage: {}, dot: { state: 'READY' } });
            if (file.endsWith(path.join('muse-console', 'onboarding.json'))) return JSON.stringify(onboarding);
            if (file.endsWith(path.join('muse-console', 'profiles.json'))) return JSON.stringify(profiles);
            return noFile(file, enc);
        };
        const roster = { platforms: { ruten: { primary: 'muse-5', standby: null, stateBranch: 'wishlist/ruten-muse-state' } } };
        const git = { ensure() {}, fetch() {}, list: () => [], show: (b, f) => (f === 'roster.json' ? JSON.stringify(roster) : null), mirror: () => 'mirrored' };
        const at = min => (clock = NOW + min * MIN);
        const check = min => agents.checkAgents({ now: at(min), read, git, workDir });
        const collect = min => agents.collectAgents({ now: at(min), read, git, gh: () => '[]', workDir, mirror: false });

        const first = await collect(0);
        expect(muses(first.value.agents)).toEqual(['muse-5']);
        first.afterImport();
        expect((await check(6)).changed).toBe(false);

        // cpm begins signing muse-13 up: the console notes it and lets go of its tab
        onboarding = { 'muse-13': { dir: '/Users/someone/' + SECRET + '/Folder 91', ctx: SECRET, since: iso(NOW + 7 * MIN) } };
        profiles = { ...profiles, 'muse-13': 'Folder 91' };
        expect((await check(12)).changed).toBe(true);
        const sent = await collect(12);
        expect(validateAgents(sent.value.agents, at(12))).toEqual(sent.value.agents);
        expect(muses(sent.value.agents)).toEqual(['muse-5', 'muse-13']);
        expect(byId(sent.value.agents)['muse-13']).toMatchObject({ status: 'unknown', role: '入職中（12/13 10:07 開始）' });
        expect(JSON.stringify(sent.value)).not.toMatch(/SYNTHETIC|Folder|someone/);
        sent.afterImport();
        // nothing new while it goes on: the start time is written as a clock time, so the minutes passing change nothing
        expect((await check(18)).changed).toBe(false);
        expect((await collect(40)).skip).toBeTruthy();

        // done: the note is gone and its tab is read like any other
        onboarding = {};
        tabs = [tab('muse-5'), tab('muse-13')];
        expect((await check(46)).changed).toBe(true);
        const after = await collect(46);
        expect(byId(after.value.agents)['muse-13']).toMatchObject({ status: 'idle', role: '待命' });
        after.afterImport();
        // and a tab that goes away later is a change as well
        tabs = [tab('muse-5')];
        expect((await check(52)).changed).toBe(true);
        expect(byId((await collect(52)).value.agents)['muse-13']).toMatchObject({ status: 'offline', role: '分頁沒開' });
        fs.rmSync(workDir, { recursive: true, force: true });
    });

    // A full house as the hub's sign-in list allows it (muse-1…muse-30): every Muse with a tab, a usage reading with extra
    // tokens and a dispatch, five platforms each with a primary and a standby, Dot, both tools, and a full feed.
    const fullHouse = (count, more = {}) => {
        const labels = Array.from({ length: count }, (_, i) => 'muse-' + (i + 1));
        const keys = Object.keys(agents.PLATFORM_LABELS);
        const roster = { platforms: Object.fromEntries(keys.map((k, i) => [k, { primary: labels[i], standby: labels[i + keys.length], standbyReady: i % 2 === 0, stateBranch: 'wishlist/' + k + '-muse-state' }])) };
        const usage = Object.fromEntries(labels.map((l, i) => [l, { at: iso(NOW - HOUR), left: (i * 7) % 101, plan: '免費方案', hasExtra: true, extraLeft: 4150000000 + i, extraUsed: (i * 3) % 101, extraNoExpiry: true,
            resetAt: iso(NOW + 3 * 24 * HOUR + i * MIN), rate: 1.25, at3: iso(NOW + 10 * HOUR + i * MIN) }]));
        const logLines = labels.flatMap((l, i) => [
            { at: iso(NOW - (50 - i) * MIN), ev: 'send', by: 'cli', muse: l, text: '【派工 #' + (40 + i) + '】' + SECRET },
            { at: iso(NOW - 3 * MIN), ev: 'click', muse: l, button: SECRET }
        ]).map(e => JSON.stringify(e));
        const platformWork = Object.fromEntries(keys.map((k, i) => [k, { done24h: 120 + i, rounds24h: 24, skipped24h: 2, lastAt: NOW - 20 * MIN, parts: { FB: 100, Threads: 20 + i },
            runs: Array.from({ length: 12 }, (_, r) => ({ at: NOW - (r * 15 + i) * MIN, n: 3 + r, skipped: r % 5 === 4, part: null })) }]));
        const prs = Array.from({ length: 12 }, (_, i) => ({ number: 400 + i, state: 'MERGED', mergedAt: iso(NOW - (i * 20 + 5) * MIN), createdAt: iso(NOW - (i * 20 + 30) * MIN) }));
        return agents.buildSnapshot({ now: NOW, consoleState: looking(labels.map(l => tab(l)), { usage, dot: { state: 'READY', busy: true } }), logLines, roster, platformWork,
            dot: { state: { state: 'READY', busy: true }, work: agents.dotWork(prs, NOW) }, verifier: { status: 'warn', lastAt: NOW - 4 * MIN, meta: [['上次核對', '09:56'], ['這次新檢查', '3 件（3 通過、0 不通過）'], ['之前沒過、待人工看', '2 件']], events: [] },
            claude: { windows: [{ id: 'week-all', label: '每週', usedPct: 60, resetsAt: NOW + 3 * 24 * HOUR }] }, commanderActiveAt: NOW - MIN, ...more });
    };
    const bytes = snap => Buffer.byteLength(JSON.stringify(snap));
    const cutRow = snap => (byId(snap).commander.meta.find(m => m[0] === agents.CUT_ROW) || [])[1];

    test('the collector cuts to the same limits the hub refuses at', () => {
        // the collector's limits are the hub's own (limitsFor), so the two can never differ
        expect(agents.LIMITS).toEqual({ ...limitsFor(0), role: 80 });
        const s = snapshot();
        s.nodes[1].role = '字'.repeat(agents.LIMITS.role);
        s.nodes[1].meta = Array.from({ length: agents.LIMITS.meta }, (_, i) => ['第' + i + '列', '值']);
        expect(validateAgents(s, NOW)).toEqual(s);
        const longer = snapshot(); longer.nodes[1].role = '字'.repeat(agents.LIMITS.role + 1);
        expect(refused(() => validateAgents(longer, NOW))).toBe('IMPORT_AGENTS');
        const more = snapshot(); more.nodes[1].meta = Array.from({ length: agents.LIMITS.meta + 1 }, (_, i) => ['第' + i + '列', '值']);
        expect(refused(() => validateAgents(more, NOW))).toBe('IMPORT_AGENTS');
        // a role too long for the hub (many platforms and a dispatch after 入職中) is cut to fit, with an ellipsis
        const platforms = Object.fromEntries(Object.keys(agents.PLATFORM_LABELS).flatMap(k => [[k, { primary: 'muse-13', standby: null, stateBranch: 'x/' + k }], [k + '-two', { primary: null, standby: 'muse-13', standbyReady: true, stateBranch: 'x/' + k + '2' }]]));
        const crowded = build(looking([]), { joining: { 'muse-13': NOW - 20 * MIN }, roster: { platforms } });
        expect(validateAgents(crowded, NOW)).toEqual(crowded);
        const role = byId(crowded)['muse-13'].role;
        expect(role).toHaveLength(agents.LIMITS.role);
        expect(role).toMatch(/^入職中（12\/13 09:40 開始）；FB＋Threads 主力.*…$/);
    });

    test('thirty Muses with Dot, five platforms and two tools fit: 39 nodes, 77 links, nothing left out', () => {
        const snap = fullHouse(30);
        expect(validateAgents(snap, NOW)).toEqual(snap);
        expect(muses(snap)).toEqual(Array.from({ length: 30 }, (_, i) => 'muse-' + (i + 1)));
        expect(snap.nodes).toHaveLength(39);
        // 30 派工 + 30 代按 + 5 主力 + 5 備用 + 5 核對 + Dot 的 2 條
        expect(snap.links).toHaveLength(77);
        expect(snap.events).toHaveLength(MAX_EVENTS);
        expect(cutRow(snap)).toBeUndefined();
        // well under what the hub takes for 31 agents, with every Muse carrying usage, extra tokens, a dispatch and six detail rows
        expect(bytes(snap)).toBeGreaterThan(20 * 1024);
        expect(bytes(snap)).toBeLessThan(36 * 1024);
        // and with ten of them not readable (signing up, tab closed) it is smaller still
        const mixed = fullHouse(20, { joining: Object.fromEntries([21, 22, 23, 24, 25].map(n => ['muse-' + n, NOW - n * MIN])), known: [26, 27, 28, 29, 30].map(n => 'muse-' + n) });
        expect(validateAgents(mixed, NOW)).toEqual(mixed);
        expect(muses(mixed)).toHaveLength(30);
        expect(mixed.nodes).toHaveLength(39);
        expect(byId(mixed)['muse-22'].status).toBe('unknown');
        expect(byId(mixed)['muse-28'].status).toBe('offline');
        expect(bytes(mixed)).toBeLessThan(bytes(snap));
    });

    test('forty Muses and far more are all on the map, past the 40 nodes that used to be the end (2026-12-23)', () => {
        for (const count of [40, 41, 150]) {
            const snap = fullHouse(count);
            expect(validateAgents(snap, NOW)).toEqual(snap);
            expect(muses(snap)).toEqual(Array.from({ length: count }, (_, i) => 'muse-' + (i + 1)));
            expect(snap.nodes).toHaveLength(count + 9);
            expect(cutRow(snap)).toBeUndefined();
            expect(snap.left).toBeUndefined();
            expect(bytes(snap)).toBeLessThanOrEqual(limitsFor(count + 1).bytes);
        }
    });

    test('over a limit, the snapshot is cut so the hub still takes it, and it says what was left out', () => {
        // 33 Muses make 42 nodes, which the old fixed 40 could not take: all of them go out now
        const quiet = Array.from({ length: 33 }, (_, i) => tab('muse-' + (i + 1)));
        const roster = { platforms: Object.fromEntries(Object.keys(agents.PLATFORM_LABELS).map((k, i) => [k, { primary: 'muse-' + (33 - i), standby: null, stateBranch: 'x/' + k }])) };
        const all33 = build(looking(quiet, { dot: { state: 'READY' } }), { roster, dot: { state: { state: 'READY' }, work: agents.dotWork([], NOW) }, verifier: { status: 'ok', lastAt: NOW, meta: [], events: [] },
            joining: { 'muse-27': NOW - 20 * MIN }, logLines: [JSON.stringify({ at: iso(NOW - 2 * HOUR), ev: 'send', by: 'cli', muse: 'muse-28', text: '【派工 #41】' })] });
        expect(validateAgents(all33, NOW)).toEqual(all33);
        expect(all33.nodes).toHaveLength(42);
        expect(muses(all33)).toHaveLength(33);
        expect(cutRow(all33)).toBeUndefined();
        expect(all33.left).toBeUndefined();
        // only past the most agents the hub keeps at all (here 32 of the 34 with Dot) do Muses go: the two with the least to
        // show (idle, no platform, no dispatch; the highest numbers first). The snapshot says how many, for the hub's alert.
        const over = agents.fitSnapshot(all33, { ...limitsFor(34), agents: 32 });
        expect(validateAgents(over, NOW)).toEqual(over);
        expect(over.nodes).toHaveLength(40);
        expect(over.left).toEqual({ agents: 2 });
        // muse-29…33 have a platform, muse-28 a dispatch, muse-27 is being signed up: muse-26 and muse-25 are the ones to go
        expect(muses(over)).toEqual([...Array.from({ length: 24 }, (_, i) => 'muse-' + (i + 1)), 'muse-27', 'muse-28', 'muse-29', 'muse-30', 'muse-31', 'muse-32', 'muse-33']);
        expect(cutRow(over)).toBe('Muse：muse-25、muse-26');
        expect(over.links.some(l => l.to === 'muse-26' || l.from === 'muse-26')).toBe(false);

        const full = fullHouse(30);
        // nothing over: nothing touched
        expect(agents.fitSnapshot(full)).toEqual(full);
        // too many links: the console's 代按 lines nothing went over this hour go first, then the other 代按 lines; no Muse goes
        const idle = { ...full, links: full.links.map((l, i) => (l.kind === 'approve' && i % 2 ? { ...l, perHour: 0 } : l)) };
        const fewer = agents.fitSnapshot(idle, { ...agents.LIMITS, links: 60 });
        expect(validateAgents(fewer, NOW)).toEqual(fewer);
        expect(fewer.links).toHaveLength(60);
        expect(fewer.nodes).toHaveLength(39);
        expect(fewer.links.filter(l => l.kind === 'approve').every(l => l.perHour > 0)).toBe(true);
        expect(fewer.links.filter(l => l.kind !== 'approve')).toEqual(full.links.filter(l => l.kind !== 'approve'));
        expect(cutRow(fewer)).toBe('17 條連線');
        // too many bytes: links nothing went over, the older events (down to the 12 the page lists at a time) and the Muses' detail rows go before any Muse does
        const small = agents.fitSnapshot(full, { ...agents.LIMITS, bytes: 22 * 1024 });
        expect(validateAgents(small, NOW)).toEqual(small);
        expect(bytes(small)).toBeLessThanOrEqual(22 * 1024);
        expect(muses(small)).toHaveLength(30);
        expect(small.events).toHaveLength(12);
        expect(small.events).toEqual(full.events.slice(0, 12));
        expect(cutRow(small)).toMatch(/^較舊的 28 則事件；\d+ 個 Muse 的細項$/);
        // the other nodes' detail rows go next, and then the events still left: no Muse goes while there is anything else to take
        const fat = { ...full, nodes: full.nodes.map(n => (n.kind === 'platform' || n.kind === 'tool' ? { ...n, meta: Array.from({ length: agents.LIMITS.meta }, (_, i) => ['第 ' + i + ' 列', '很長的細項'.repeat(24)]) } : n)) };
        // (the 31 agents bring room for it: what used to be over the fixed 48 KB is taken as it is now)
        expect(bytes(fat)).toBeGreaterThan(48 * 1024);
        expect(bytes(fat)).toBeLessThanOrEqual(limitsFor(31).bytes);
        const whole = agents.fitSnapshot(fat);
        expect(whole).toEqual(fat);
        expect(validateAgents(whole, NOW)).toEqual(whole);
        expect(muses(whole)).toHaveLength(30);
        const noRows = { ...fat, events: fat.events.slice(0, 12), nodes: fat.nodes.map(n => (n.group === 'Muse' ? Object.fromEntries(Object.entries(n).filter(([k]) => k !== 'meta')) : n)) };
        const tight = bytes(noRows) - 1024;
        const slim = agents.fitSnapshot(fat, { ...agents.LIMITS, bytes: tight });
        expect(validateAgents(slim, NOW)).toEqual(slim);
        expect(bytes(slim)).toBeLessThanOrEqual(tight);
        expect(muses(slim)).toHaveLength(30);
        expect(slim.nodes).toHaveLength(39);
        expect(slim.events).toHaveLength(12);
        expect(cutRow(slim)).toBe('較舊的 28 則事件；30 個 Muse 的細項；其他 1 個節點的細項');
        expect(slim.nodes.filter(n => n.kind === 'platform' || n.kind === 'tool').filter(n => n.meta)).toHaveLength(6);
        const rowless = { ...full, events: full.events.slice(0, 12), nodes: full.nodes.map(n => Object.fromEntries(Object.entries(n).filter(([k]) => k !== 'meta'))) };
        const bare = agents.fitSnapshot(full, { ...agents.LIMITS, bytes: bytes(rowless) - 300 });
        expect(validateAgents(bare, NOW)).toEqual(bare);
        expect(bytes(bare)).toBeLessThanOrEqual(bytes(rowless) - 300);
        expect(muses(bare)).toHaveLength(30);
        expect(bare.events.length).toBeLessThan(12);
        expect(bare.events).toEqual(full.events.slice(0, bare.events.length));
        expect(bare.nodes.filter(n => n.id !== 'commander').some(n => n.meta)).toBe(false);
        expect(cutRow(bare)).toMatch(/^較舊的 (29|3\d|40) 則事件；30 個 Muse 的細項；其他 \d 個節點的細項$/);
        // smaller still: no Muse goes for size (each brings more room than it takes, so leaving one out could only make it
        // worse); it comes back as small as it got, with every Muse on it
        const least = bytes({ ...rowless, events: [] });
        const tiny = agents.fitSnapshot(full, { ...agents.LIMITS, bytes: least - 6 * 1024 });
        expect(muses(tiny)).toHaveLength(30);
        expect(tiny.events).toEqual([]);
        expect(tiny.left).toBeUndefined();
        // past the most agents the hub keeps, Muses go, the ones with a platform or a dispatch last (here every one has a
        // dispatch, so the highest numbers first), and the row names them
        const capped = agents.fitSnapshot(full, { ...agents.LIMITS, agents: 10 });
        expect(validateAgents(capped, NOW)).toEqual(capped);
        expect(muses(capped)).toEqual(Array.from({ length: 9 }, (_, i) => 'muse-' + (i + 1)));
        expect(capped.left).toEqual({ agents: 21 });
        expect(cutRow(capped)).toBe('Muse：muse-10、muse-11、muse-12、muse-13、muse-14、muse-15 等 21 個');
        // every other kind of node stays whatever the limit: a snapshot it cannot get under comes back as far as it got
        const stuck = agents.fitSnapshot(full, { ...agents.LIMITS, agents: 0, others: 5 });
        expect(muses(stuck)).toEqual([]);
        expect(stuck.nodes).toHaveLength(9);
    });

    test('the collection\'s notes repeat what was left out', async () => {
        const workDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agents-'));
        // more Muses than the hub keeps at all (MAX_AGENTS, with Dot): the two with the least to show, the highest numbers
        const profiles = Object.fromEntries(Array.from({ length: MAX_AGENTS + 1 }, (_, i) => ['muse-' + (i + 1), 'Folder ' + (i + 60)]));
        const read = (file, enc) => {
            if (file.endsWith(path.join('muse-console', 'state.json'))) return JSON.stringify(looking([tab('muse-1')], { dot: { state: 'READY' } }));
            if (file.endsWith(path.join('muse-console', 'profiles.json'))) return JSON.stringify(profiles);
            return noFile(file, enc);
        };
        const roster = { platforms: Object.fromEntries(Object.keys(agents.PLATFORM_LABELS).map(k => [k, { primary: 'muse-1', standby: null, stateBranch: 'x/' + k }])) };
        const git = { ensure() {}, fetch() {}, list: () => [], show: (b, f) => (f === 'roster.json' ? JSON.stringify(roster) : null), mirror: () => 'mirrored' };
        const got = await agents.collectAgents({ now: NOW, read, git, gh: () => '[]', workDir, mirror: false });
        expect(validateAgents(got.value.agents, NOW)).toEqual(got.value.agents);
        expect(got.value.agents.nodes.filter(n => n.kind === 'agent')).toHaveLength(MAX_AGENTS);
        expect(got.value.agents.left).toEqual({ agents: 2 });
        expect(got.value.notes).toHaveLength(2);
        expect(got.value.notes[1]).toBe('超過中樞快照上限，沒送上去的：Muse：muse-500、muse-501');
        fs.rmSync(workDir, { recursive: true, force: true });
    });
});
describe('page module', () => {
    const boot = () => {
        const window = {};
        vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../public/AiHankApps/shared/agents-constellation.js'), 'utf8'), { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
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
        const src = fs.readFileSync(path.resolve(__dirname, '../../public/AiHankApps/shared/agents-constellation.js'), 'utf8');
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

    // However many agents (2026-12-15, Muses go up to 30): `count` agents (count − 1 Muses and Dot), five platforms
    // and two tools. The statuses go round, one in seven being signed up.
    const crowd = (count, outer = 7) => {
        const labels = Array.from({ length: Math.max(0, count - 1) }, (_, i) => 'muse-' + (i + 1));
        const nodes = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' },
            ...labels.map((l, i) => ({ id: l, kind: 'agent', label: l, group: 'Muse', status: ['working', 'idle', 'waiting', 'resting', 'stuck', 'offline', 'unknown'][i % 7],
                ...(i % 7 === 6 ? { role: '入職中（12/13 09:40 開始）' } : { usage: { leftPct: (i * 13) % 101 } }) })),
            ...(count ? [{ id: 'dot', kind: 'agent', label: 'Dot', status: 'working', work: { done24h: 14, unit: '批' } }] : []),
            ...Array.from({ length: outer }, (_, i) => ({ id: 'o-' + i, kind: i < outer - 2 ? 'platform' : 'tool', label: '外環' + i, status: 'ok' }))];
        const links = labels.map(l => ({ from: 'commander', to: l, kind: 'dispatch', perHour: 2 }))
            .concat(labels.slice(0, Math.max(0, outer - 2)).map((l, i) => ({ from: l, to: 'o-' + i, kind: 'assign', label: '主力' })));
        return { v: 1, asOf: NOW, nodes, links, events: [] };
    };
    const agentsOf = (s, pos) => s.nodes.filter(n => n.kind === 'agent').map(n => pos[n.id]);
    const radius = p => Math.round(Math.hypot(p.x - 50, p.y - 50) * 100) / 100;

    test('however many agents there are, no two nodes overlap and none leaves the map', () => {
        const api = boot();
        // free space between two nodes, in % of the map's side: circles by centre and radius, platforms as whole squares
        const gap = (a, b) => {
            if (a.square && b.square) return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) - (a.d + b.d) / 2;
            if (!a.square && !b.square) return Math.hypot(a.x - b.x, a.y - b.y) - (a.d + b.d) / 2;
            const [c, q] = a.square ? [b, a] : [a, b];
            return Math.hypot(Math.max(Math.abs(c.x - q.x) - q.d / 2, 0), Math.max(Math.abs(c.y - q.y) - q.d / 2, 0)) - c.d / 2;
        };
        // 41: the 40 Muses and Dot of 2026-12-23, all on the map now that the snapshot takes every agent; 50 to 100: more than
        // that (the circles get smaller, but no two touch and none leaves the map)
        for (const [count, outer] of [[0, 7], [1, 7], [2, 7], [5, 7], [8, 7], [9, 7], [12, 7], [13, 7], [14, 7], [15, 6], [16, 7], [20, 7], [21, 7], [22, 7], [26, 7], [31, 7], [32, 7], [31, 8], [20, 12], [41, 7], [42, 7], [50, 7], [80, 7], [100, 7]]) {
            const s = crowd(count, outer), pos = api.layout(s);
            expect(validateAgents(s, NOW)).toEqual(s);
            const shapes = s.nodes.map(n => ({ id: n.id, ...pos[n.id], square: n.kind === 'platform' }));
            let least = Infinity;
            shapes.forEach((a, i) => {
                if (count <= 32) expect(a.d).toBeGreaterThan(7.5);
                expect(Math.min(a.x - a.d / 2, a.y - a.d / 2)).toBeGreaterThanOrEqual(0);
                expect(Math.max(a.x + a.d / 2, a.y + a.d / 2)).toBeLessThanOrEqual(100);
                shapes.slice(i + 1).forEach(b => { least = Math.min(least, gap(a, b)); });
            });
            // at least half a percent of the map between any two (3 px on a 600 px map)
            expect([count, outer, least >= 0.45]).toEqual([count, outer, true]);
            expect(radius(pos.commander)).toBe(0);
        }
    });

    test('up to 13 agents the ring is as it was; from 14 the circles shrink to fit one ring, from 21 there are two rings', () => {
        const api = boot();
        // 多軌道（看板 #289）：每顆 Agent 有自己的軌道（傾角／朝向／半徑係數 rf），半徑只在自己的軌道面上才均匀——
        // 直接用 pos.orad（環半徑 × rf）比，不再用單一 TILT 把畫面 y 解壓。直徑還按遠近（中檔 12 × 0.9–1.1）與每顆最緊的關係縮。
        const ringsOf = count => { const s = crowd(count), ag = agentsOf(s, api.layout(s)); return { ag, radii: [...new Set(ag.map(p => Math.round(p.orad * 100) / 100))].sort((a, b) => a - b), sizes: ag.map(p => Math.round(p.d * 100) / 100) }; };
        // 13 顆以下：單環半徑 30（中心太陽 36 的下限：r·0.89 ≥ 18＋大檔半徑＋間隙），rf 讓同一環有 30／30.6 兩種軌道半徑；
        // 直徑只差在遠近（中檔 12 × 0.9–1.1）；環頂那顆保持完整的遠側尺寸 10.8，環底那顆接近完整的近側尺寸 13.2
        for (const count of [1, 5, 8]) {
            const r = ringsOf(count);
            expect(r.radii).toEqual(count === 1 ? [30] : [30, 30.6]);
            expect(r.sizes.every(d => d >= 10.8 && d <= 13.2)).toBe(true);
            expect(Math.min(...r.sizes)).toBe(10.8);
            if (count > 1) expect(Math.max(...r.sizes)).toBeGreaterThanOrEqual(13.1);
        }
        for (const count of [9, 11, 13]) {
            const r = ringsOf(count);
            expect(r.radii).toEqual([30, 30.6]);
            expect(r.sizes.every(d => d >= 10.8 && d <= 13.2)).toBe(true);
            expect(Math.min(...r.sizes)).toBe(10.8);
            expect(Math.max(...r.sizes)).toBeGreaterThanOrEqual(13.1);
        }
        // 14–20 一環：顆數愈多，最大與最小直徑都愈小；20 顆仍在 8.5% 以上。軌道半徑最多兩種（環半徑 × rf 1.00／1.02）
        let lastMax = 13.21, lastMin = 10.81;
        for (const count of [14, 15, 16, 18, 20]) {
            const r = ringsOf(count), R = api.layout.rings(count)[0].r;
            expect(r.radii.length).toBeLessThanOrEqual(2);
            expect(Math.min(...r.radii)).toBeCloseTo(R, 2);
            expect(Math.max(...r.radii)).toBeLessThanOrEqual(R * 1.02 + 0.01);
            const mx = Math.max(...r.sizes), mn = Math.min(...r.sizes);
            expect(mx).toBeLessThan(lastMax);
            expect(mn).toBeLessThan(lastMin);
            lastMax = mx; lastMin = mn;
        }
        expect(lastMax).toBeGreaterThan(8.5); // twenty on one ring are still over 8.5 % of the map across
        for (const count of [21, 25, 31, 32]) {
            const r = ringsOf(count);
            // 兩圈：外環 33.35／34.02、內環 24.55／24.80（環半徑 × rf）；直徑在可讀範圍內（7.5% 下限見上一個測試）
            expect(r.radii).toEqual([24.55, 24.8, 33.35, 34.02]);
            expect(Math.min(...r.sizes)).toBeGreaterThan(7.5);
            expect(Math.max(...r.sizes)).toBeLessThanOrEqual(13.2);
            // the first ones (muse-1…) go round the outer ring in order, the rest round the inner one; the inner ring clears the commander
            const isOuter = p => p.orad >= 33;
            const out = r.ag.filter(isOuter).length;
            expect(r.ag.slice(0, out).every(isOuter)).toBe(true);
            expect(r.ag.slice(out).every(p => !isOuter(p))).toBe(true);
            expect(out).toBeGreaterThan(count - out);
            // 內環每顆離中心太陽（直徑 36）至少留 1% 間隙——收縮迴圈的保證，逐顆驗
            for (const p of r.ag.filter(p => !isOuter(p))) {
                expect(Math.hypot(p.x - 50, p.y - 50) - 36 / 2 - p.d / 2).toBeGreaterThanOrEqual(1 - 0.01);
            }
        }
        // the rings the layout is built from hold everyone, whatever the count
        for (let count = 0; count <= 45; count++) expect(api.layout.rings(count).reduce((sum, g) => sum + g.n, 0)).toBe(count);
    });

    test('names sit under the node up to 8 agents and on the side facing the commander from 9', () => {
        const api = boot();
        const few = crowd(8);
        for (const p of agentsOf(few, api.layout(few))) expect(p.cap).toEqual({ k: 't', ox: 0, oy: 0 });
        const many = crowd(13), pos = api.layout(many), ring = agentsOf(many, pos);
        for (const p of ring) {
            // the anchor is just off the circle, straight towards the centre of the map
            const reach = p.d / 2 + 0.6, toCentre = Math.hypot(50 - p.x, 50 - p.y);
            expect(Math.hypot(p.cap.ox, p.cap.oy)).toBeCloseTo(reach, 5);
            expect((p.cap.ox * (50 - p.x) + p.cap.oy * (50 - p.y)) / toCentre).toBeCloseTo(reach, 5);
        }
        const at = angle => ring.reduce((best, p) => (Math.abs(((p.a - angle + 540) % 360) - 180) < Math.abs(((best.a - angle + 540) % 360) - 180) ? p : best));
        // top of the ring: under the node; right: to its left; bottom: above it; left: to its right; the diagonals by a corner
        expect([-90, 0, 90, 180].map(a => at(a).cap.k)).toEqual(['t', 'r', 'b', 'l']);
        expect([-45, 45, 135, -135].map(a => at(a).cap.k)).toEqual(['tr', 'br', 'bl', 'tl']);
        // platforms and tools: under the box, or above it where under would leave the map
        // （字在下方的條件是 y＋半邊＋3.5 ≤ 100；方塊格錯半格＋外推後本輪沒有貼底的方塊，全是 't'）
        const outer = many.nodes.filter(n => n.kind === 'platform' || n.kind === 'tool').map(n => pos[n.id]);
        for (const p of outer) expect(p.cap).toEqual({ k: p.y + p.d / 2 + 3.5 > 100 ? 'b' : 't', ox: 0, oy: 0 });
        // 外環 12 個方塊時有貼底的（格子密、y > 90），那顆的字在上方
        const many12 = crowd(13, 12), pos12 = api.layout(many12);
        const outer12 = many12.nodes.filter(n => n.kind === 'platform' || n.kind === 'tool').map(n => pos12[n.id]);
        expect(outer12.some(p => p.y > 90)).toBe(true);
        expect(outer12.some(p => p.cap.k === 'b')).toBe(true);
    });

    test('thirty Muses and Dot are all drawn, each with its short name in its ring, and the map says how crowded it is', () => {
        const api = boot(), s = crowd(31), el = fakeEl();
        expect(validateAgents(s, NOW)).toEqual(s);
        api.mount(el, { data: { snapshot: s, importedAt: NOW } });
        for (const n of s.nodes) expect(el.innerHTML).toContain('data-v="' + n.id + '"');
        for (let i = 1; i <= 30; i++) expect(el.innerHTML).toContain('<span class="ag-nt" aria-hidden="true"><b>M' + i + '</b>');
        expect(el.innerHTML).toContain('<span class="ag-nt" aria-hidden="true"><b>Dot</b><i class="nt-u t-dim"></i><i class="nt-c t-dim">14件</i><i class="nt-s t-ok">工作中</i></span>');
        expect(el.innerHTML).not.toContain('<text');
        expect(el.innerHTML).toContain('<div class="ag-stage is-many is-tight is-rings2" tabindex="0" aria-label="Agent 動態星圖">');
        // each node carries its size and each name the side it sits on and how soon it gets a place (stuck and offline first)
        const pos = api.layout(s);
        expect(el.innerHTML).toContain('data-v="muse-1" style="left:50.00%;top:' + pos['muse-1'].y.toFixed(2) + '%;--ag-d:' + pos['muse-1'].d.toFixed(2) + ';--d:0.04s;z-index:2;--lx:');
        // 太陽系透視（看板 #289）：按鈕 style 在 --d 之後還帶 z-index（前後排序）與 --lx／--ly（球體高光朝中心）
        expect(el.innerHTML).toContain('<span class="ag-name nk-agent c-t" data-x="muse-1" data-c="t" data-k="2" style="left:50.00%;');
        expect(el.innerHTML).toContain('data-x="muse-5" data-c="' + pos['muse-5'].cap.k + '" data-k="0"');
        expect(el.innerHTML).toMatch(/data-x="o-0" data-c="[tb]" data-k="2"/);
        const stage = count => { const e = fakeEl(); api.mount(e, { data: { snapshot: crowd(count) } }); return /<div class="ag-stage(?: [^"]*)?"[^>]*>/.exec(e.innerHTML)[0]; };
        expect([8, 9, 13, 14, 20, 21].map(stage)).toEqual(['<div class="ag-stage" tabindex="0" aria-label="Agent 動態星圖">', '<div class="ag-stage is-many" tabindex="0" aria-label="Agent 動態星圖">', '<div class="ag-stage is-many" tabindex="0" aria-label="Agent 動態星圖">',
            '<div class="ag-stage is-many is-tight" tabindex="0" aria-label="Agent 動態星圖">', '<div class="ag-stage is-many is-tight" tabindex="0" aria-label="Agent 動態星圖">', '<div class="ag-stage is-many is-tight is-rings2" tabindex="0" aria-label="Agent 動態星圖">']);
        // the stylesheet has what those marks stand for
        const css = fs.readFileSync(path.resolve(__dirname, '../../public/AiHankApps/shared/agents-constellation.css'), 'utf8');
        expect(css).toContain('.ag-agent{width:calc(var(--ag-d,12) * 1%)');
        for (const k of ['b', 'l', 'r', 'tl', 'tr', 'bl', 'br']) expect(css).toContain('.ag-name.c-' + k + '{');
        for (const k of ['at-tl', 'at-bl', 'at-br']) expect(css).toContain('.ag-flychip.' + k + '{');
        expect(css).toContain('.ag-name.is-off,.ag-chip.is-off,.ag-name.no-nm b{display:none}');
        expect(css).toContain('.is-rings2 .ag-name.nk-agent,.is-rings2 .ag-xt{display:none}');
        expect(css).toMatch(/\.ag-stage-wrap\{[^}]*overflow-x:clip/);
    });

    test('看板 #197：公開模式節點圓內標籤「Muse 10」–「Muse 16」是 M10–M16，不是全截成「Muse 1」', () => {
        const api = boot(), s = snapshot();
        s.nodes = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' },
            ...[10, 11, 12, 13, 14, 15, 16].map(i => ({ id: 'muse-' + i, kind: 'agent', label: 'Muse ' + i, status: 'working' }))];
        s.links = [];
        const el = fakeEl();
        api.mount(el, { data: { snapshot: s, importedAt: NOW }, mode: 'public' });
        for (let i = 10; i <= 16; i++) expect(el.innerHTML).toContain('<b>M' + i + '</b>');
        expect(el.innerHTML).not.toContain('<b>Muse 1</b>');
        // 中樞形式不變：muse-10 仍是 M10
        const hub = fakeEl();
        api.mount(hub, { data: { snapshot: { ...s, nodes: s.nodes.map(n => (n.kind === 'agent' ? { ...n, label: n.id } : n)) }, importedAt: NOW } });
        for (let i = 10; i <= 16; i++) expect(hub.innerHTML).toContain('<b>M' + i + '</b>');
    });

    test('看板 #197：任務流「近 24 小時結案」用公開端點的 closedTotal，不只算畫面上的已結案卡', () => {
        const api = boot();
        const open = { id: '••1', title: '未結', status: 'coding', assigned: null, claimedBy: null, coder: null, reviewer: null, priority: 'P2', updatedAt: NOW, lastEventAt: NOW, events: [] };
        const closed = { ...open, id: '••2', title: '已結', status: 'accepted' };
        const html = api.taskFlowHtml({ visible: true, items: [open, closed], closedTotal: 62 }, NOW);
        expect(html).toContain('近 24 小時結案（62）');
        expect(api.taskFlowHtml({ visible: true, items: [open, closed] }, NOW)).toContain('近 24 小時結案（1）');
    });

    test('a Muse being signed up or with its tab closed is drawn like any other, and its detail says which', () => {
        const api = boot(), s = snapshot();
        s.nodes.push({ id: 'muse-13', kind: 'agent', label: 'muse-13', role: '入職中（12/13 09:40 開始）', status: 'unknown', group: 'Muse', meta: [['入職開始', '12/13 09:40'], ['工作總站', '入職完成前不碰它的分頁']] },
            { id: 'muse-11', kind: 'agent', label: 'muse-11', role: '分頁沒開；露天 備用', status: 'offline', group: 'Muse', usage: { leftPct: 40 }, meta: [['分頁', '總站沒看到這個 Muse 的分頁']] },
            { id: 'muse-12', kind: 'agent', label: 'muse-12', role: '待命', status: 'resting', group: 'Muse', usage: { leftPct: 0 } });
        expect(validateAgents(s, NOW)).toEqual(s);
        const aside = { innerHTML: '' };
        const el = { ...fakeEl(), querySelector: q => (q === '.ag-detail' ? aside : { classList: { add() {} } }) };
        el.addEventListener = (t, f) => { el.listeners[t] = f; };
        api.mount(el, { data: { snapshot: s, importedAt: NOW } });
        const nameOf = id => { const rest = el.innerHTML.split('data-v="' + id + '"')[1] || ''; return rest.slice(rest.indexOf('<span class="ag-name')).split('</span>')[0]; };
        const open = id => { el.listeners.click({ target: { closest: () => ({ getAttribute: k => (k === 'data-ag' ? 'node' : id) }) } }); return aside.innerHTML; };
        expect(el.innerHTML).toContain('aria-label="muse-13，讀不到，點看詳情"');
        expect(nameOf('muse-13')).toContain('<b>muse-13</b><i class="t-dim">讀不到</i>');
        const signing = open('muse-13');
        expect(signing).toContain('<h3>muse-13</h3></div><p class="ag-sub">入職中（12/13 09:40 開始）</p><span class="ag-tag t-dim">讀不到</span>');
        expect(signing).toContain('入職完成前不碰它的分頁');
        expect(nameOf('muse-11')).toContain('<b>muse-11</b><i class="t-bad">離線</i>');
        expect(open('muse-11')).toContain('<p class="ag-sub">分頁沒開；露天 備用</p><span class="ag-tag t-bad">離線</span>');
        // the open node clicked again goes back to the overview: it counts the closed one with Agent 卡住／離線, and its usage list
        // has every Muse, the one whose usage was never read too (a Muse missing from that list looks like a Muse missing)
        const overview = open('muse-11');
        expect(overview).toContain('<h3>總覽</h3>');
        expect(overview).toContain('<div class="ag-stat"><span>Agent 卡住／離線</span><b>1</b></div>');
        expect(overview).toContain('<b>muse-11</b><span class="t-ok">每週 40%</span>');
        expect(overview).toContain('data-v="muse-13"><b>muse-13</b><span class="t-dim">每週 —</span><span class="t-dim">還沒讀到用量</span></button>');
        expect((overview.match(/class="ag-use"/g) || []).length).toBe(4);
        expect(overview).not.toContain('<b>FB</b><span class="t-dim">每週');
        // the longest status is short beside the ring and whole where there is room and for screen readers
        expect(nameOf('muse-12')).toContain('<i class="t-rev">充電中</i>');
        expect(el.innerHTML).toContain('aria-label="muse-12，用量用完・充電中，每週剩 0%');
        expect(open('muse-12')).toContain('<span class="ag-tag t-rev">用量用完・充電中</span>');
    });

    test('labels are kept only where they cover nothing: the first free place wins and later ones keep clear of earlier ones', () => {
        const pick = boot().layout.pick;
        const S = { left: 0, top: 0, right: 200, bottom: 200 };
        const rect = (l, t, w, h) => ({ l, t, r: l + w, b: t + h });
        const node = { x: 100, y: 100, rad: 20 }, plat = rect(150, 150, 30, 30);
        expect(pick(S, [node, plat], [[rect(10, 10, 40, 12)]], 1)).toEqual([0]);
        // on the circle: the second place is taken; on a node whichever place: nowhere (-1)
        expect(pick(S, [node, plat], [[rect(90, 90, 40, 12), rect(10, 30, 40, 12)], [rect(95, 95, 10, 10), rect(155, 155, 10, 10)]], 1)).toEqual([1, -1]);
        // a label may pass a circle its box does not reach: the corner at (121,121) is 29.7 from the centre, the one at (110,110) 14.1
        expect(pick(S, [node], [[rect(121, 121, 30, 12)]], 1)).toEqual([0]);
        expect(pick(S, [node], [[rect(110, 110, 30, 12)]], 1)).toEqual([-1]);
        // nearer than the padding counts as covering: radius 20 and 1 of padding make 21 the nearest it may come
        expect(pick(S, [node], [[rect(120.5, 94, 30, 12)], [rect(121, 94, 30, 12)]], 1)).toEqual([-1, 0]);
        // nothing leaves the map
        expect(pick(S, [], [[rect(-1, 10, 40, 12)], [rect(170, 10, 40, 12)], [rect(10, 195, 40, 12)], [rect(0, 0, 200, 200)]], 1)).toEqual([-1, -1, -1, 0]);
        // what is kept stays; a later one that would touch it takes its next place; one with nowhere to go takes no room
        expect(pick(S, [], [[rect(10, 10, 40, 12)], [rect(30, 15, 40, 12), rect(10, 22.5, 40, 12), rect(10, 40, 40, 12)], [rect(60, 10, 40, 12)], [rect(200, 0, 10, 10)], [rect(150, 0, 10, 10)]], 1)).toEqual([0, 2, 0, -1, 0]);
        // a place with nothing in it (a label that is not shown) is passed over
        expect(pick(S, [node], [[null, rect(10, 10, 40, 12)], [null]], 1)).toEqual([1, -1]);
    });
});
