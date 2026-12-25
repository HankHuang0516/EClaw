/**
 * 看板 #197（更正 #131）: the public page /AiHankApps/agents/ and the hub's Agent 動態 show the same overview and
 * the same duty holder, from the same stored snapshot + seat row, through the same shared renderer. The hub's
 * private overview rows (24 小時上架, the usage table) stay hub-only; the task flow is on both pages, with the
 * public side's card info masked at the server before it leaves the backend.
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
const HOUR = 3600000;
const SECRET = 'SECRET_TASK_TITLE_do_not_copy';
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
});
function tasks() {
    return [
        { id: 197, title: SECRET + ' Agent 動態兩處 100% 同圖', status: 'coding', assigned: 'muse-2', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10', priority: 'P1',
            updatedAt: NOW - 60000, lastEventAt: NOW - 60000,
            events: [{ actor: 'muse-2', from: 'claimed', to: 'coding', note: '收到，開始做。PR https://github.com/HankHuang0516/EClaw/pull/999', at: NOW - 60000 }] },
    ];
}
const plain = v => JSON.parse(JSON.stringify(v));

// The shared renderer (one copy, loaded by both the hub and the public page).
function hub() {
    const window = {};
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../public/AiHankApps/shared/agents-constellation.js'), 'utf8'),
        { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
    return window.HubAgents;
}
// The public page: the same shared renderer plus its thin loader.
function page() {
    const element = id => ({ id, innerHTML: '', textContent: '', value: '', on: {},
        addEventListener(type, f) { (this.on[type] = this.on[type] || []).push(f); },
        removeEventListener() {}, setAttribute() {}, focus() {},
        querySelector: () => null, querySelectorAll: () => [] });
    const els = { 'pa-agents': element('pa-agents'), 'pa-status': element('pa-status') };
    els['pa-detail'] = element('pa-detail');
    els['pa-agents'].querySelector = sel => (sel === '.ag-detail' ? els['pa-detail'] : null);
    const document = { readyState: 'loading', visibilityState: 'visible', title: '', documentElement: {}, getElementById: id => els[id] || null, querySelectorAll: () => [], addEventListener: () => {} };
    const window = { document, location: { search: '' }, fetch: () => { throw new Error('no fetch in test'); }, setInterval: () => 0, addEventListener: () => {} };
    const ctx = vm.createContext({ window, document });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/AiHankApps/shared/agents-constellation.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/AiHankApps/agents/agents.js'), 'utf8'), ctx);
    return { PA: window.PublicAgents, H: window.HubAgents, els };
}

describe('#197 overview sync', () => {
    test('the same four overview numbers on the hub, in the public answer and on the public page', () => {
        const s = snap(), out = pub.publicAgents(s, undefined, 'muse-2', tasks());
        const c = hub().counts(s);
        expect(out.overview).toEqual({ agents: 5, working: 1, waiting: 1, stuck: 2 }); // stuck + offline
        expect({ working: c.working, waiting: c.waiting, stuck: c.stuck })
            .toEqual({ working: out.overview.working, waiting: out.overview.waiting, stuck: out.overview.stuck });
        const hubOverview = hub().overviewDetail(s, 'muse-2');
        expect(hubOverview).toContain('5 個 Agent');
        expect(hubOverview).toContain('<span>工作中</span><b>1</b>');
        expect(hubOverview).toContain('<span>等批准</span><b>1</b>');
        expect(hubOverview).toContain('<span>Agent 卡住／離線</span><b>2</b>');
        expect(hubOverview).toContain('muse-2 總指揮/值班');
        expect(hubOverview).toContain('24 小時上架');
        // The public page renders the same overview through the same function, in public mode.
        const { PA, H } = page();
        const pubOverview = H.overviewDetail(PA.adapt(plain(out)).snapshot, 'muse-2', 'public');
        for (const row of ['5 個 Agent', '<span>工作中</span><b>1</b>', '<span>等批准</span><b>1</b>', '<span>Agent 卡住／離線</span><b>2</b>'])
            expect(pubOverview).toContain(row);
        expect(pubOverview).toContain('Muse 2 總指揮/值班');
        expect(pubOverview).not.toContain('24 小時上架');
        expect(pubOverview).not.toContain('用量表');
    });

    test('one merged centre circle for the holder in both places (#130), commander not drawn twice', () => {
        const s = snap(), out = plain(pub.publicAgents(s, undefined, 'muse-2', tasks()));
        expect(out.holder).toBe('muse-2');
        const hubPos = hub().layout(s, 'muse-2');
        expect(hubPos.centerHolder).toBe('muse-2');
        expect(hubPos['muse-2']).toMatchObject({ x: 50, y: 50, holder: true, merged: true });
        expect(hubPos.commander.mergedInto).toBe('muse-2');
        const { PA, H } = page();
        const pos = H.layout(PA.adapt(out).snapshot, 'muse-2');
        expect(pos.centerHolder).toBe('muse-2');
        expect(pos['muse-2']).toMatchObject({ x: 50, y: 50, holder: true, merged: true });
        expect(pos.commander.mergedInto).toBe('muse-2');
        const hubStage = H.pageHtml(s, '', { visible: true, items: tasks() }, 'muse-2');
        const pubStage = H.pageHtml(PA.adapt(out).snapshot, '', out.tasks, 'muse-2', 'public');
for (const stage of [hubStage, pubStage]) expect((stage.match(/ag-node ag-agent [^"]*is-holder/g) || []).length).toBe(1);
expect(hubStage).toContain('muse-2 總指揮/值班');
expect(pubStage).toContain('Muse 2 總指揮/值班');
    });

    test('empty seat, holder not on the map and free-text holder all fall back the same way', () => {
        const s = snap(), { PA, H } = page();
        for (const holder of [null, undefined, '', 'muse-99', 'someone_gmail_muse-2', '總指揮', 42]) {
            const out = plain(pub.publicAgents(s, undefined, holder, tasks()));
            expect([holder, out.holder]).toEqual([holder, null]);
            expect(H.layout(PA.adapt(out).snapshot, null).centerHolder).toBeUndefined();
            const stage = H.pageHtml(PA.adapt(out).snapshot, '', out.tasks, null, 'public');
expect((stage.match(/ag-node ag-cmd/g) || []).length).toBe(1);
expect(stage).toContain('<b class="ag-cmd-t">總指揮</b>');
        }
        expect(hub().overviewDetail(s, null)).toContain('<span>值班</span><b>空席</b>');
        expect(hub().overviewDetail(s, 'muse-99')).toContain('<span>值班</span><b>空席</b>');
        // No commander node: no merged circle anywhere, holder is not shown half-merged.
        const noCmd = snap(); noCmd.nodes = noCmd.nodes.filter(n => n.kind !== 'commander'); noCmd.links = [];
        expect(pub.publicAgents(noCmd, undefined, 'muse-2', tasks()).holder).toBeNull();
        expect(hub().layout(noCmd, 'muse-2').centerHolder).toBeUndefined();
    });

    test('the task flow crosses to the public side masked only: no real title, note, PR or card number anywhere', () => {
        const out = pub.publicAgents(snap(), undefined, 'muse-2', tasks());
        const text = JSON.stringify(out);
for (const word of ['usage', 'leftPct', 'extraLeft', 'done24h', SECRET, 'group', 'label', 'github.com', 'pull/999'])
            expect([word, text.includes(word)]).toEqual([word, false]);
        expect(Object.keys(out).sort()).toEqual(['asOf', 'battery', 'events', 'holder', 'links', 'nodes', 'overview', 'tasks', 'v']);
        expect(out.tasks.visible).toBe(true);
        expect(out.tasks.items).toHaveLength(1);
        expect(out.tasks.items[0].id).not.toBe(197);
        expect(out.tasks.items[0].id.length).toBe(3); // same length, so the layout does not shift
        expect(out.tasks.items[0].title).not.toContain('Agent 動態');
        expect(out.tasks.items[0].title.length).toBe(tasks()[0].title.length);
        // Masked ids are unique within one answer (the renderer uses them as placement keys).
        const many = pub.publicAgents(snap(), undefined, 'muse-2', [1, 2, 3, 10, 11, 100].map(id => ({ id, title: 't' + id, status: 'open', events: [] })));
        const ids = many.tasks.items.map(t => t.id);
        expect(new Set(ids).size).toBe(ids.length);
        // The public page shows the flow with masked cards; the hub shows the same flow with real cards.
        const { PA, H } = page();
        const pubHtml = H.pageHtml(PA.adapt(plain(out)).snapshot, '', out.tasks, 'muse-2', 'public');
        expect(pubHtml).toContain('ag-tflow');
        expect(pubHtml).toContain('任務流');
        expect(pubHtml).not.toContain(SECRET);
        expect(pubHtml).not.toContain('github.com');
        const hubHtml = H.pageHtml(snap(), '', { visible: true, items: tasks() }, 'muse-2');
        expect(hubHtml).toContain('ag-tflow');
        expect(hubHtml).toContain(SECRET);
        expect(hubHtml).toContain('#197');
        expect(hub().overviewDetail(snap(), 'muse-2')).toContain('24 小時上架');
    });

test('empty and usage-less snapshots do not crash and count zero the same way', async () => {
        expect(pub.publicAgents(null, undefined, 'muse-2'))
            .toEqual({ v: 1, asOf: null, holder: null, overview: { agents: 0, working: 0, waiting: 0, stuck: 0 },
                battery: { pct: null, muses: 0, counted: 0, missing: 0, extraMissing: 0, history: null },
nodes: [], links: [], events: [], tasks: { visible: true, items: [] } });
        const { PA, H } = page();
const { PA: PA2, els } = page();
await PA2.start({ fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true, ...pub.publicAgents(null) }) }), now: () => NOW, setInterval: () => 0 }).first;
const empty = els['pa-agents'].innerHTML;
expect(empty).toContain('還沒有收到 Agent 動態');
        expect(H.overviewDetail({ v: 1, asOf: NOW, nodes: [], links: [], events: [] }, null, 'public')).toContain('<b>0</b>');
    });

    test('endpoint: holder rides the same SELECT; a missing seat table falls back to holder null', async () => {
const pools = [];
const appWith = answer => {
const pool = { taskReads: 0, connect: async () => ({ query: async sql => (/^SELECT/i.test(sql) ? answer(sql) : { rows: [] }), release() {} }),
query: async sql => { if (/FROM aihankapps_hub_tasks/i.test(sql)) pool.taskReads += 1; return { rows: [] }; } };
pools.push(pool);
const app = express();
app.use('/api/aihankapps/agents', pub.createRouter({ getPool: () => pool, log: { error() {} } }));
return app;
};
        const withSeat = await request(appWith(() => ({ rows: [{ agents: snap(), holder: 'muse-2' }] }))).get('/api/aihankapps/agents/public');
        expect(withSeat.status).toBe(200);
        expect(withSeat.body.holder).toBe('muse-2');
        expect(withSeat.body.overview).toEqual({ agents: 5, working: 1, waiting: 1, stuck: 2 });
expect(withSeat.body.tasks).toEqual({ visible: true, items: [] }); // the fake pool has no task rows

        let selects = 0;
        const noSeat = await request(appWith(sql => {
            selects++;
            if (/commander_seat/.test(sql)) { const e = new Error('relation does not exist'); e.code = '42P01'; throw e; }
            return { rows: [{ agents: snap() }] };
        })).get('/api/aihankapps/agents/public');
        expect(noSeat.status).toBe(200);
        expect(noSeat.body.holder).toBeNull();
        expect(noSeat.body.nodes.length).toBeGreaterThan(0); // the map survives; only the merged circle is off
        expect(noSeat.body.tasks).toEqual({ visible: true, items: [] });
expect(selects).toBe(4); // snapshot (42P01) + fallback snapshot + battery history + loadCompact's prepare advisory lock
expect(pools[1].taskReads).toBe(1); // the task list rides its own pool.query read
    });
});

describe('#199 battery sync', () => {
    test('the same battery % on the hub, in the public answer and on the public page', () => {
        const H = hub();
        const s = snap(); // muse-1 weekly 23% + extra 7e9 (no used%), muse-2 unread, muse-3 0%, muse-4 40%
        const hubBatt = H.batteryOf(s.nodes);
        const answer = pub.publicAgents(s, undefined, 'muse-2', tasks());
        expect(answer.battery.pct).toBe(hubBatt.pct);
        expect(answer.battery).toEqual({ pct: hubBatt.pct, muses: 4, counted: 3, missing: 1, extraMissing: 0, history: null });
        // by hand: only muse-1 has a known pool (7e9, cap = left), so weeklyUnit = 7e9;
        // pct = 100*((0.23+0+0.4)*7e9 + 7e9) / (3*7e9 + 7e9) = 100*1.63/4 = 40.8 (40.75 rounds to 40.8)
        expect(hubBatt.pct).toBe(40.8);
        const shown = Math.round(hubBatt.pct) + '%';
        const hubHtml = H.pageHtml(s, '', { visible: true, items: [] }, 'muse-2', 'hub');
        const pubHtml = H.pageHtml({ v: 1, asOf: NOW, nodes: answer.nodes.map(n => ({ ...n, label: n.name })),
            links: answer.links, events: [] }, '', answer.tasks, answer.holder, 'public', answer.battery);
        for (const html of [hubHtml, pubHtml]) {
            expect(html).toContain('class="ag-batt');
            expect(html).toContain('<b>' + shown + '</b>');
        }
        // the public answer and page carry no individual usage
        expect(JSON.stringify(answer)).not.toContain('7000000000');
        expect(pubHtml).not.toContain('23%');
    });

    test('battery detail: hub lists every muse, public only the aggregate', () => {
        const H = hub();
        const s = snap();
        const hubDetail = H.batteryDetail(s, H.batteryOf(s.nodes), 'hub');
        expect(hubDetail).toContain('muse-1');
        expect(hubDetail).toContain('每週 23%');
        expect(hubDetail).toContain('每位 muse 有每週額度');
        const answer = pub.publicAgents(s, undefined, null, tasks());
        const pubDetail = H.batteryDetail(s, answer.battery, 'public');
        expect(pubDetail).toContain('總電量');
        expect(pubDetail).toContain('每位 muse 有每週額度');
        expect(pubDetail).not.toContain('muse-1');
        expect(pubDetail).not.toContain('23%');
        expect(pubDetail).not.toContain('70 億');
    });

    test('nothing read: both places say 讀不到, never an invented %', () => {
        const H = hub();
        const s = snap();
        s.nodes.forEach(n => { delete n.usage; });
        expect(H.batteryOf(s.nodes).pct).toBeNull();
        expect(pub.publicAgents(s).battery.pct).toBeNull();
        expect(H.batteryHtml(H.batteryOf(s.nodes))).toContain('讀不到');
        expect(H.batteryHtml(null)).toContain('讀不到');
    });
});

describe('#229 battery trend sync', () => {
    const history = { firstAt: NOW - 6 * 24 * HOUR,
        points24h: [[NOW - 20 * HOUR, 42], [NOW - 10 * HOUR, 38], [NOW - HOUR, 41]],
        points7d: [[NOW - 6 * 24 * HOUR, 55], [NOW - 20 * HOUR, 42], [NOW - 10 * HOUR, 38], [NOW - HOUR, 41]] };

    test('the 24h/7d trend is the same chart and numbers on the hub and the public page', () => {
        const H = hub();
        const s = snap(); // hub snapshot: real per-muse usage in, trend out
        const answer = pub.publicAgents(s, undefined, 'muse-2', tasks(), history);
        expect(answer.battery.history).toEqual(history);
        expect(answer.battery.pct).toBe(H.batteryOf(s.nodes).pct);
        const hubDetail = H.batteryDetail(s, H.batteryOf(s.nodes), 'hub', history);
        const { PA } = page();
        const pubSnap = PA.adapt(answer).snapshot;
        const pubDetail = H.batteryDetail(pubSnap, answer.battery, 'public', answer.battery.history);
        // the trend section is byte-identical on both sides (same series, same renderer, same asOf)
        const grab = html => { const start = html.indexOf('<h4>趨勢'); const end = html.indexOf('<h4>各 muse 明細</h4>', start); return end < 0 ? html.slice(start) : html.slice(start, end); };
        expect(grab(pubDetail)).toBe(grab(hubDetail));
        expect(grab(hubDetail)).toContain('<polyline class="ag-trend-line"');
        // the chart's numbers are the series' numbers: min 38, max 55, latest 41
        expect(grab(hubDetail)).toContain('最低 38%');
        expect(grab(hubDetail)).toContain('最高 55%');
        expect(grab(hubDetail)).toContain('最新 41%');
        // the public side still carries no individual usage anywhere
        expect(JSON.stringify(answer.battery.history)).not.toContain('7000000000');
        expect(pubDetail).not.toContain('muse-1');
        expect(pubDetail).not.toContain('每週 23%');
    });

    test('no history yet: both places say so with the same words, never a chart', () => {
        const H = hub();
        const s = snap();
        const answer = pub.publicAgents(s, undefined, 'muse-2', tasks());
        expect(answer.battery.history).toBeNull();
        expect(H.batteryDetail(s, H.batteryOf(s.nodes), 'hub', answer.battery.history))
            .toContain('讀不到以前的紀錄，先不畫圖。');
        const { PA } = page();
        expect(H.batteryDetail(PA.adapt(answer).snapshot, answer.battery, 'public', answer.battery.history))
            .toContain('讀不到以前的紀錄，先不畫圖。');
    });
});
