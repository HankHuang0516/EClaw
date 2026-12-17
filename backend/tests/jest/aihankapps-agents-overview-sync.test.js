/**
 * 看板 #131: the public page /AiHankApps/agents/ and the hub's Agent 動態 show the same overview and the
 * same duty holder, from the same stored snapshot + seat row. The hub's private overview rows (24 小時上架,
 * the usage table) and the task flow stay hub-only: nothing of them reaches the public answer or page.
 * Synthetic data only.
 */
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const request = require('supertest');
const pub = require('../../aihankapps-public-agents');

const NOW = Date.UTC(2026, 11, 17, 5, 0, 0);
const snap = () => ({
    v: 1, asOf: NOW,
    nodes: [
        { id: 'commander', kind: 'commander', label: '總指揮', status: 'working' },
        { id: 'muse-1', kind: 'agent', label: 'muse-1', status: 'working', group: 'Muse', usage: { leftPct: 23, extraLeft: 7000000000 }, work: { done24h: 9, unit: '件' } },
        { id: 'muse-2', kind: 'agent', label: 'muse-2', status: 'waiting', group: 'Muse' }, // no usage read yet
        { id: 'muse-3', kind: 'agent', label: 'muse-3', status: 'stuck', group: 'Muse', usage: { leftPct: 0 } },
        { id: 'muse-4', kind: 'agent', label: 'muse-4', status: 'offline', group: 'Muse', usage: { leftPct: 40 } },
        { id: 'dot', kind: 'agent', label: 'Dot', status: 'idle' },
        { id: 'p-fb', kind: 'platform', label: 'FB', status: 'ok', work: { done24h: 12, unit: '件' } },
    ],
    links: [{ from: 'commander', to: 'muse-2', kind: 'dispatch', perHour: 3 }, { from: 'muse-1', to: 'p-fb', kind: 'assign' }],
    events: [{ at: NOW - 60000, node: 'p-fb', kind: 'listed', text: 'FB 上架 3 件' }],
    // Task-flow shaped baggage on the stored side must never cross to the public answer.
    tasks: [{ id: 131, title: 'SECRET_TASK_TITLE', status: 'coding', claimedBy: 'muse-2' }],
});

function hub() {
    const window = {};
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../aihankapps-hub/hub-agents.js'), 'utf8'),
        { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
    return window.HubAgents;
}
function page() {
    const document = { readyState: 'loading', visibilityState: 'visible', title: '', documentElement: {}, getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {} };
    const window = { document, location: { search: '' }, fetch: () => { throw new Error('no fetch in test'); }, setInterval: () => 0 };
    const ctx = vm.createContext({ window, document });
    const dir = path.join(__dirname, '../../public/AiHankApps/agents');
    vm.runInContext(fs.readFileSync(path.join(dir, 'i18n.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(dir, 'agents.js'), 'utf8'), ctx);
    return window.PublicAgents;
}
const plain = v => JSON.parse(JSON.stringify(v));

describe('#131 overview sync', () => {
    test('the same four overview numbers on the hub, in the public answer and on the public page', () => {
        const s = snap(), out = pub.publicAgents(s, undefined, 'muse-2');
        const c = hub().counts(s);
        expect(out.overview).toEqual({ agents: 5, working: 1, waiting: 1, stuck: 2 }); // stuck + offline
        expect({ working: c.working, waiting: c.waiting, stuck: c.stuck })
            .toEqual({ working: out.overview.working, waiting: out.overview.waiting, stuck: out.overview.stuck });
        const hubOverview = hub().overviewDetail(s, 'muse-2');
        expect(hubOverview).toContain('5 個 Agent');
        expect(hubOverview).toContain('<span>工作中</span><b>1</b>');
        expect(hubOverview).toContain('<span>等批准</span><b>1</b>');
        expect(hubOverview).toContain('<span>卡住／離線</span><b>2</b>');
        expect(hubOverview).toContain('muse-2 總指揮/值班');
        const PA = page();
        const html = PA.overviewHtml(plain(out));
        for (const n of [5, 1, 1, 2]) expect(html).toContain('<b>' + n + '</b>');
        // A page handed an older answer without overview counts the same way itself, never fake numbers.
        const { overview, ...older } = plain(out);
        expect(plain(PA.overviewOf(older))).toEqual(out.overview);
    });

    test('one merged centre circle for the holder in both places (#130), commander not drawn twice', () => {
        const s = snap(), out = plain(pub.publicAgents(s, undefined, 'muse-2'));
        expect(out.holder).toBe('muse-2');
        const hubPos = hub().layout(s, 'muse-2');
        expect(hubPos.centerHolder).toBe('muse-2');
        expect(hubPos['muse-2']).toMatchObject({ x: 50, y: 50, holder: true, merged: true });
        expect(hubPos.commander.mergedInto).toBe('muse-2');
        const PA = page();
        const pos = PA.layout(out);
        expect(pos.centerHolder).toBe('muse-2');
        expect(pos['muse-2']).toMatchObject({ x: 50, y: 50, holder: true, merged: true });
        expect(pos.commander.mergedInto).toBe('muse-2');
        const stage = PA.stageHtml(out);
        expect((stage.match(/pa-node pa-cmd/g) || []).length).toBe(1);
        expect(stage).toContain('Muse 2・總指揮');
    });

    test('empty seat, holder not on the map and free-text holder all fall back the same way', () => {
        const s = snap(), PA = page();
        for (const holder of [null, undefined, '', 'muse-99', 'someone_gmail_muse-2', '總指揮', 42]) {
            const out = plain(pub.publicAgents(s, undefined, holder));
            expect([holder, out.holder]).toEqual([holder, null]);
            expect(PA.layout(out).centerHolder).toBeUndefined();
            expect((PA.stageHtml(out).match(/pa-node pa-cmd/g) || []).length).toBe(1);
            expect(PA.stageHtml(out)).toContain('<b>總指揮</b>');
        }
        expect(hub().overviewDetail(s, null)).toContain('<span>值班</span><b>空席</b>');
        expect(hub().overviewDetail(s, 'muse-99')).toContain('<span>值班</span><b>空席</b>');
        // No commander node: no merged circle anywhere, holder is not shown half-merged.
        const noCmd = snap(); noCmd.nodes = noCmd.nodes.filter(n => n.kind !== 'commander'); noCmd.links = [];
        expect(pub.publicAgents(noCmd, undefined, 'muse-2').holder).toBeNull();
        expect(hub().layout(noCmd, 'muse-2').centerHolder).toBeUndefined();
    });

    test('counterexamples: no usage, work counts or task flow in the public answer or page', () => {
        const out = pub.publicAgents(snap(), undefined, 'muse-2');
        const text = JSON.stringify(out);
        for (const word of ['usage', 'leftPct', 'extraLeft', 'done24h', 'tasks', 'SECRET_TASK_TITLE', 'claimedBy', 'coding', 'group', 'label'])
            expect([word, text.includes(word)]).toEqual([word, false]);
        expect(Object.keys(out).sort()).toEqual(['asOf', 'events', 'holder', 'links', 'nodes', 'overview', 'v']);
        const dir = path.join(__dirname, '../../public/AiHankApps/agents');
        for (const name of ['agents.js', 'index.html']) {
            const file = fs.readFileSync(path.join(dir, name), 'utf8');
            expect(file).not.toMatch(/任務流|ag-tflow|taskFlow|#tasks/);
        }
        // The hub keeps its task flow and private overview rows; #131 did not move or copy them.
        const hubJs = fs.readFileSync(path.resolve(__dirname, '../../aihankapps-hub/hub-agents.js'), 'utf8');
        expect(hubJs).toContain('function taskFlowHtml');
        expect(hub().overviewDetail(snap(), 'muse-2')).toContain('24 小時上架');
    });

    test('empty and usage-less snapshots do not crash and count zero the same way', () => {
        expect(pub.publicAgents(null, undefined, 'muse-2'))
            .toEqual({ v: 1, asOf: null, holder: null, overview: { agents: 0, working: 0, waiting: 0, stuck: 0 }, nodes: [], links: [], events: [] });
        const PA = page();
        expect(PA.overviewHtml({ nodes: [] })).toContain('<b>0</b>');
        expect(PA.stageHtml({ nodes: [], links: [], holder: 'muse-2' })).not.toContain('pa-cmd');
    });

    test('endpoint: holder rides the same SELECT; a missing seat table falls back to holder null', async () => {
        const appWith = answer => {
            const pool = { connect: async () => ({ query: async sql => (/^SELECT/i.test(sql) ? answer(sql) : { rows: [] }), release() {} }) };
            const app = express();
            app.use('/api/aihankapps/agents', pub.createRouter({ getPool: () => pool, log: { error() {} } }));
            return app;
        };
        const withSeat = await request(appWith(() => ({ rows: [{ agents: snap(), holder: 'muse-2' }] }))).get('/api/aihankapps/agents/public');
        expect(withSeat.status).toBe(200);
        expect(withSeat.body.holder).toBe('muse-2');
        expect(withSeat.body.overview).toEqual({ agents: 5, working: 1, waiting: 1, stuck: 2 });

        let selects = 0;
        const noSeat = await request(appWith(sql => {
            selects++;
            if (/commander_seat/.test(sql)) { const e = new Error('relation does not exist'); e.code = '42P01'; throw e; }
            return { rows: [{ agents: snap() }] };
        })).get('/api/aihankapps/agents/public');
        expect(noSeat.status).toBe(200);
        expect(noSeat.body.holder).toBeNull();
        expect(noSeat.body.nodes.length).toBeGreaterThan(0); // the map survives; only the merged circle is off
        expect(selects).toBe(2);
    });
});
