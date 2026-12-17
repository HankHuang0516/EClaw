/**
 * 公開版 Agent 動態 (Hank 2026-12-15「把APP作品集內的dot專案進度移除 然後把Agent動態移到APP作品集的層級並公開展示，不洩漏任何私密信息」
 * 「公開版 Agent 動態上，平台名稱要照實寫」): the public answer is rebuilt from a whitelist, never the hub's snapshot with
 * fields taken out. Synthetic data only; every private-looking value here is made up.
 */
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const request = require('supertest');
const pub = require('../../aihankapps-public-agents');
const { validateAgents, MAX_NODES, MAX_LINKS, MAX_EVENTS } = require('../../aihankapps-hub-agents');
const collector = require('../../../tools/aihankapps-hub/agents');

const { NOW, MIN, HOUR, SECRET, ACCOUNTS, rich } = require('./__fixtures__/public-agents-snapshot');

// Every string in a value, with the key it sits under.
function strings(value, key = '', out = []) {
    if (typeof value === 'string') out.push([key, value]);
    else if (Array.isArray(value)) value.forEach(v => strings(v, key, out));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) strings(v, k, out);
    return out;
}
const PUBLIC_ID = /^(?:commander|dot|muse-[1-9]\d?|agent-[1-9]\d?|p-(?:fb|threads|fb-threads|dcard|ruten|shopee|carousell)|platform-[1-9]\d?|t-(?:console|verifier)|tool-[1-9]\d?)$/;
const NAMES = new Set(['總指揮', 'Dot', 'Agent', 'FB', 'Threads', 'FB＋Threads', 'Dcard', '露天', '蝦皮', '旋轉拍賣', '上架平台', '工作總站', '上架核對', '工具']);
const NAME = '(?:總指揮|Dot|Agent|Muse [1-9]\\d?|FB|Threads|FB＋Threads|Dcard|露天|蝦皮|旋轉拍賣|上架平台|工作總站|上架核對|工具)';
// The only sentences an event may say (zh-TW, with a space between Chinese and Latin letters or digits).
const SENTENCES = [
    `${NAME} 在 ?${NAME} ?上架了 \\d+ 件`, `${NAME} ?上架了 \\d+ 件`, `${NAME} ?這輪跳過`, `${NAME} ?檢查了 \\d+ 件，全部通過`,
    `${NAME} ?檢查了 \\d+ 件，\\d+ 件待複查`, `${NAME} ?合併了 \\d+ 個 PR`, `${NAME} ?派工給 ?${NAME}`, `${NAME} ?回報完成`,
    `${NAME} ?回報卡住`, `${NAME} ?收到派工`, `${NAME} ?開始入職`, `${NAME} ?的分頁已自動修復`,
].map(s => new RegExp('^' + s + '$'));
const ENUMS = new Set([...pub.KINDS, ...pub.STATUSES, ...pub.LINK_KINDS, ...pub.EVENT_KINDS]);

// Every string the public answer holds is one of: a fixed word, a public id, a fixed name, a fixed sentence.
function freeText(out) {
    return strings(out).filter(([key, s]) => {
        if (key === 'kind' || key === 'status') return !ENUMS.has(s);
        if (key === 'id' || key === 'from' || key === 'to' || key === 'who' || key === 'holder') return !PUBLIC_ID.test(s);
        if (key === 'name') return !NAMES.has(s) && !/^Muse [1-9]\d?$/.test(s);
        if (key === 'text') return !SENTENCES.some(re => re.test(s));
        return true;
    });
}

describe('public answer is rebuilt from a whitelist', () => {
    test('only kind, name, status, links and per-hour counts; nothing else of the snapshot', () => {
        const snap = rich();
        expect(validateAgents(snap, NOW)).toEqual(snap); // the hub would take this snapshot as it is
        const out = pub.publicAgents(snap);
        expect(Object.keys(out).sort()).toEqual(['asOf', 'events', 'holder', 'links', 'nodes', 'overview', 'v']);
        expect(Object.keys(out.overview).sort()).toEqual(['agents', 'stuck', 'waiting', 'working']);
        for (const n of out.nodes) expect(['id', 'kind', 'name', 'status', 'perHour']).toEqual(expect.arrayContaining(Object.keys(n)));
        for (const l of out.links) expect(['from', 'to', 'kind', 'perHour']).toEqual(expect.arrayContaining(Object.keys(l)));
        for (const e of out.events) expect(['at', 'kind', 'who', 'to', 'n', 'm', 'text']).toEqual(expect.arrayContaining(Object.keys(e)));
        const text = JSON.stringify(out);
        for (const word of ['usage', 'leftPct', 'extra', 'revive', 'meta', 'role', 'label', 'group', 'work', 'done24h', 'comm', 'lastAt', 'resetAt'])
            expect([word, text.includes('"' + word + '"')]).toEqual([word, false]);
    });

    test('no free text from the snapshot reaches it: every string is a fixed word, a public id, a fixed name or a fixed sentence', () => {
        const out = pub.publicAgents(rich());
        expect(freeText(out)).toEqual([]);
        const text = JSON.stringify(out);
        expect(text).not.toContain(SECRET);
        for (const leak of ['#', '免費方案', '19:2', 'QA 分支', 'example.test', 'fake-host', '備用（準備中）', '主力', '沒有上限', '"console"', '"verifier"', 'relay-watch', 'p-new-market'])
            expect([leak, text.includes(leak)]).toEqual([leak, false]);
    });

    test('no Muse account, mail address, handle or profile name, in any form', () => {
        const text = JSON.stringify(pub.publicAgents(rich()));
        for (const account of ACCOUNTS) expect([account, text.includes(account)]).toEqual([account, false]);
        expect(text).not.toMatch(/@/);
        expect(text).not.toMatch(/[A-Za-z0-9]_[A-Za-z0-9]/);
        expect(text).not.toMatch(/gmail|yahoo|outlook|hotmail|icloud|proton|muse\.ai|Profile/i);
        // a Muse is its number only, whatever its label says
        const m3 = pub.publicAgents(rich()).nodes.find(n => n.id === 'muse-3');
        expect(m3).toEqual({ id: 'muse-3', kind: 'agent', name: 'Muse 3', status: 'waiting', perHour: 2 });
    });

    test('names: 總指揮, Dot, Muse N; platforms as they are; tools from the table, anything else 工具 / 上架平台', () => {
        const by = Object.fromEntries(pub.publicAgents(rich()).nodes.map(n => [n.id, n.name]));
        expect(by).toMatchObject({ commander: '總指揮', dot: 'Dot', 'muse-1': 'Muse 1', 'muse-14': 'Muse 14',
            'p-fb': 'FB', 'p-threads': 'Threads', 'p-dcard': 'Dcard', 'p-ruten': '露天', 'p-shopee': '蝦皮', 'p-carousell': '旋轉拍賣',
            'platform-1': '上架平台', 't-console': '工作總站', 't-verifier': '上架核對', 'tool-1': '工具' });
        expect(pub.PLATFORMS).toEqual({ 'p-fb': 'FB', 'p-threads': 'Threads', 'p-fb-threads': 'FB＋Threads', 'p-dcard': 'Dcard', 'p-ruten': '露天', 'p-shopee': '蝦皮', 'p-carousell': '旋轉拍賣' });
        expect(pub.TOOLS).toEqual({ console: { id: 't-console', name: '工作總站' }, verifier: { id: 't-verifier', name: '上架核對' } });
        // an agent that is neither Dot nor a numbered Muse is 「Agent」; a second commander is not shown
        const odd = rich();
        odd.nodes.push({ id: 'muse-x', kind: 'agent', label: ACCOUNTS[1], status: 'ok' }, { id: 'cmd-2', kind: 'commander', label: SECRET, status: 'ok' }, { id: 'muse-05', kind: 'agent', label: 'muse-05', status: 'idle' });
        const out = pub.publicAgents(odd);
        expect(out.nodes.filter(n => n.kind === 'commander')).toHaveLength(1);
        expect(out.nodes.find(n => n.id === 'agent-1')).toEqual({ id: 'agent-1', kind: 'agent', name: 'Agent', status: 'ok' });
        expect(out.nodes.filter(n => n.id === 'muse-5')).toHaveLength(1); // muse-05 is the same Muse 5: shown once
        expect(freeText(out)).toEqual([]);
    });

    test('statuses, link kinds and counts come from fixed lists and numbers only', () => {
        const s = rich();
        s.nodes[9].status = 'secret-status';
        s.links[0].perHour = 2.6;
        s.links[1].perHour = 'many';
        const out = pub.publicAgents(s);
        expect(out.nodes.find(n => n.id === 'muse-1').status).toBe('unknown');
        expect(out.links[0]).toEqual({ from: 'commander', to: 'muse-1', kind: 'dispatch', perHour: 3 });
        expect(out.links[1]).toEqual({ from: 'commander', to: 'muse-2', kind: 'dispatch' });
        expect(out.links.find(l => l.kind === 'report')).toEqual({ from: 'dot', to: 'commander', kind: 'report' });
        expect(out.links.filter(l => l.from === 'tool-1' || l.to === 'tool-1')).toEqual([]);
    });
});

describe('events are fixed sentences: numbers and the names above only', () => {
    test('each kind of event the collector writes becomes its sentence; anything else is dropped', () => {
        const out = pub.publicAgents(rich());
        expect(out.events.map(e => [e.kind, e.text])).toEqual([
            ['listed', 'Muse 5 在露天上架了 10 件'],
            ['listed', 'Muse 1 在 FB 上架了 18 件'],
            ['skipped', '旋轉拍賣這輪跳過'],
            ['verified', '上架核對檢查了 12 件，全部通過'],
            ['failed', '上架核對檢查了 9 件，2 件待複查'],
            ['merged', 'Dot 合併了 1 個 PR'],
            ['dispatch', '總指揮派工給 Muse 7'],
            ['stuck', 'Muse 5 回報卡住'],
            ['done', 'Muse 5 回報完成'],
            ['ack', 'Muse 6 收到派工'],
            ['joined', 'Muse 12 開始入職'],
            ['repaired', 'Muse 2 的分頁已自動修復'],
            ['listed', '上架平台上架了 4 件'],
        ]);
        // the numbers are in fields too, so a page can say them in another language; who and to are public ids
        expect(out.events[0]).toEqual({ at: NOW - NOW % MIN - MIN, kind: 'listed', who: 'muse-5', to: 'p-ruten', n: 10, text: 'Muse 5 在露天上架了 10 件' });
        expect(out.events[4]).toMatchObject({ kind: 'failed', who: 't-verifier', n: 9, m: 2 });
        expect(out.events[6]).toMatchObject({ kind: 'dispatch', who: 'commander', to: 'muse-7' });
        for (const e of out.events) expect(SENTENCES.some(re => re.test(e.text))).toBe(true);
    });

    test('a sentence never takes words from the event text, even when the text is shaped like one', () => {
        const s = rich();
        s.events = [
            { at: NOW, node: 'p-ruten', kind: 'listed', text: ACCOUNTS[1] + ' 上架 3 件 ' + SECRET },
            { at: NOW, node: 'muse-5', kind: 'report', text: 'muse-5 完成 ' + ACCOUNTS[0] },
            { at: NOW, node: 'dot', kind: 'merged', text: 'Dot PR #9999 合併進 ' + SECRET },
            { at: NOW, node: 'p-ruten', kind: 'listed', text: '露天 上架 1234567 件' },
            { at: NOW, node: 'muse-7', kind: 'dispatch', text: '總指揮派工 #23 給 ' + ACCOUNTS[2] },
        ];
        const out = pub.publicAgents(s);
        expect(out.events.map(e => e.text)).toEqual(['Muse 5 在露天上架了 3 件', 'Muse 5 回報完成', 'Dot 合併了 1 個 PR', '總指揮派工給 Muse 7']);
        expect(freeText(out)).toEqual([]);
    });

    test('a real collector snapshot maps the same way and copies nothing private', () => {
        const NOW2 = Date.UTC(2026, 11, 13, 2, 0, 0);
        const consoleState = {
            updatedAt: new Date(NOW2 - MIN).toISOString(),
            tabs: [{ label: 'muse-1', agent: 'someone_gmail_muse-1', alive: true, cards: 0, undelivered: [], stuckAllow: 0, recent: [{ role: 'muse', text: SECRET }] },
                { label: 'muse-2', agent: 'other_yahoo_muse-2', alive: true, cards: 2, undelivered: [], stuckAllow: 0, recent: [] }],
            dot: { state: 'READY', busy: true, waiting: false, needsHank: 0, selfText: SECRET },
            usage: { 'muse-1': { left: 23, hasExtra: true, extraLeft: 7000000000, plan: '免費方案', at: new Date(NOW2 - HOUR).toISOString() } },
        };
        const lines = [{ at: new Date(NOW2 - 7 * MIN).toISOString(), ev: 'send', by: 'cli', muse: 'muse-2', text: '【派工 #23】' + SECRET },
            { at: new Date(NOW2 - 25 * MIN).toISOString(), ev: 'tab-hung-reopen', muse: 'muse-2', detail: '分頁卡死 4 分鐘 ' + SECRET }].map(e => JSON.stringify(e));
        const roster = { platforms: { 'fb+threads': { primary: 'muse-1', standby: null }, ruten: { primary: 'muse-2', standby: null } } };
        const platformWork = { 'fb+threads': { done24h: 5, rounds24h: 2, skipped24h: 0, lastAt: NOW2 - HOUR, parts: { FB: 3, Threads: 2 }, runs: [{ at: NOW2 - HOUR, n: 3, skipped: false, part: 'Threads' }] },
            ruten: { done24h: 0, rounds24h: 1, skipped24h: 1, lastAt: NOW2 - 2 * HOUR, parts: {}, runs: [{ at: NOW2 - 2 * HOUR, n: 0, skipped: true, part: null }] } };
        const dot = { state: consoleState.dot, work: collector.dotWork([{ number: 356, state: 'MERGED', mergedAt: new Date(NOW2 - 30 * MIN).toISOString(), createdAt: new Date(NOW2 - HOUR).toISOString() }], NOW2) };
        const snap = collector.buildSnapshot({ now: NOW2, consoleState, logLines: lines, roster, platformWork, dot,
            verifier: { status: 'ok', lastAt: NOW2 - HOUR, meta: [], events: [{ at: NOW2 - 40 * MIN, node: 'verifier', kind: 'verified', text: '上架核對：新檢查 3 件，全部通過' }] }, claude: null, commanderActiveAt: NOW2 - MIN });
        expect(validateAgents(snap, NOW2)).toEqual(snap);
        const out = pub.publicAgents(snap);
        expect(out.events.map(e => e.text)).toEqual(['總指揮派工給 Muse 2', 'Muse 2 的分頁已自動修復', 'Dot 合併了 1 個 PR', '上架核對檢查了 3 件，全部通過', 'Muse 1 在 FB＋Threads 上架了 3 件', '露天這輪跳過']);
        expect(out.nodes.map(n => n.name)).toEqual(['總指揮', 'FB＋Threads', '露天', 'Muse 1', 'Muse 2', 'Dot', '工作總站', '上架核對']);
        expect(freeText(out)).toEqual([]);
        expect(JSON.stringify(out)).not.toMatch(/SYNTHETIC|gmail|yahoo|免費方案|#/);
    });

    test('times are to the minute, newest first, and not later than an hour after the snapshot', () => {
        const s = rich();
        s.events.push({ at: NOW + 2 * HOUR, node: 'p-ruten', kind: 'listed', text: '露天 上架 5 件' });
        const out = pub.publicAgents(s);
        expect(out.asOf % MIN).toBe(0);
        expect(out.asOf).toBe(NOW - NOW % MIN);
        for (const e of out.events) { expect(e.at % MIN).toBe(0); expect(e.at).toBeLessThanOrEqual(out.asOf + HOUR); }
        expect(out.events.map(e => e.at)).toEqual([...out.events.map(e => e.at)].sort((a, b) => b - a));
    });
});

describe('size', () => {
    // The largest snapshot the hub takes: 40 nodes, 80 links, 40 events, the longest numbers.
    function largest() {
        const nodes = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' }, { id: 'dot', kind: 'agent', label: 'Dot', status: 'working', comm: { perHour: 9999 } },
            ...Object.keys(pub.PLATFORMS).map(id => ({ id, kind: 'platform', label: id, status: 'warn' })),
            { id: 'console', kind: 'tool', label: 'c', status: 'ok', comm: { perHour: 9999 } }, { id: 'verifier', kind: 'tool', label: 'v', status: 'ok' }];
        for (let i = 1; nodes.length < MAX_NODES; i++) nodes.push({ id: 'muse-' + (i + 9), kind: 'agent', label: 'muse-' + (i + 9), status: 'standby', comm: { perHour: 9999 } });
        const muses = nodes.filter(n => /^muse-/.test(n.id)), plats = Object.keys(pub.PLATFORMS);
        const links = [...muses.map(n => ({ from: 'commander', to: n.id, kind: 'dispatch', perHour: 9999 })), ...muses.map(n => ({ from: 'console', to: n.id, kind: 'approve', perHour: 9999 })),
            ...plats.map(p => ({ from: 'verifier', to: p, kind: 'verify' })), ...plats.map((p, i) => ({ from: muses[i].id, to: p, kind: 'assign', label: '主力' })),
            ...plats.map((p, i) => ({ from: muses[i + 7].id, to: p, kind: 'standby', label: '備用' })), { from: 'commander', to: 'dot', kind: 'dispatch', perHour: 9999 }];
        expect(links).toHaveLength(MAX_LINKS);
        const events = Array.from({ length: MAX_EVENTS }, (_, i) => ({ at: NOW - i * MIN, node: 'p-carousell', kind: 'failed', text: '上架核對：新檢查 999999 件，999999 件沒通過' }))
            .map((e, i) => (i % 2 ? { ...e, node: 'verifier' } : { ...e, kind: 'listed', text: '旋轉拍賣 上架 999999 件' }));
        return { v: 1, asOf: NOW, nodes, links: links.slice(0, MAX_LINKS), events };
    }

    test('the largest snapshot the hub accepts fits in the public limit as it is', () => {
        const snap = largest();
        expect(validateAgents(snap, NOW)).toEqual(snap);
        const out = pub.publicAgents(snap);
        expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(pub.LIMITS.bytes);
        expect(out.nodes).toHaveLength(MAX_NODES);
        expect(out.links).toHaveLength(MAX_LINKS);
        expect(out.events).toHaveLength(pub.LIMITS.events);
        expect(pub.LIMITS).toEqual({ nodes: 40, links: 80, events: 20, bytes: 16 * 1024 });
    });

    test('over its own limit it drops old events, then idle links, then the last nodes, and still says nothing free', () => {
        const limits = { nodes: 30, links: 50, events: 10, bytes: 3000 };
        const out = pub.publicAgents(largest(), limits);
        expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(3000);
        expect(out.nodes.length).toBeLessThanOrEqual(30);
        expect(out.nodes[0].id).toBe('commander');
        const ids = new Set(out.nodes.map(n => n.id));
        for (const l of out.links) { expect(ids.has(l.from)).toBe(true); expect(ids.has(l.to)).toBe(true); }
        for (const e of out.events) { if (e.who) expect(ids.has(e.who)).toBe(true); if (e.to) expect(ids.has(e.to)).toBe(true); }
        expect(freeText(out)).toEqual([]);
        // a huge stored value cannot make it bigger: anything beyond the hub's own counts is not read
        const huge = largest();
        huge.nodes = huge.nodes.concat(Array.from({ length: 500 }, (_, i) => ({ id: 'muse-' + (i % 99 + 1), kind: 'agent', label: 'x', status: 'ok' })));
        huge.events = Array.from({ length: 5000 }, () => huge.events[0]);
        expect(Buffer.byteLength(JSON.stringify(pub.publicAgents(huge)))).toBeLessThanOrEqual(pub.LIMITS.bytes);
    });
});

describe('endpoint', () => {
    // A pool the hub's read-only helper can use: BEGIN READ ONLY, SET LOCAL, the SELECT, COMMIT.
    function fakePool(answer) {
        const pool = { reads: 0, sql: [] };
        pool.connect = async () => ({
            query: async (sql, values) => {
                pool.sql.push(sql);
                if (/^SELECT/i.test(sql)) { pool.reads += 1; return answer(sql, values); }
                return { rows: [] };
            },
            release() {},
        });
        return pool;
    }
    const appWith = (pool, opts = {}) => { const app = express(); app.use('/api/aihankapps/agents', pub.createRouter({ getPool: () => pool, log: { error() {} }, ...opts })); return app; };

    test('answers without sign-in, from the one stored row, with a public one-minute cache header', async () => {
        const pool = fakePool(() => ({ rows: [{ agents: rich() }] }));
        const res = await request(appWith(pool)).get('/api/aihankapps/agents/public');
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('public, max-age=60');
        expect(res.body).toEqual({ success: true, ...pub.publicAgents(rich()) });
        expect(pool.sql.find(s => /^SELECT/i.test(s))).toMatch(/FROM aihankapps_hub_sources WHERE id = 'agents'/);
        expect(pool.sql[0]).toBe('BEGIN READ ONLY');
        expect(freeText(res.body).filter(([k]) => k !== 'success')).toEqual([]);
    });

    test('no snapshot yet (no row, an empty row, or no table yet) is an empty but valid answer', async () => {
        const empty = { success: true, v: 1, asOf: null, holder: null, overview: { agents: 0, working: 0, waiting: 0, stuck: 0 }, nodes: [], links: [], events: [] };
        for (const answer of [() => ({ rows: [] }), () => ({ rows: [{ agents: null }] }), () => { const e = new Error('relation does not exist'); e.code = '42P01'; throw e; }]) {
            const res = await request(appWith(fakePool(answer))).get('/api/aihankapps/agents/public');
            expect(res.status).toBe(200);
            expect(res.body).toEqual(empty);
        }
        expect(pub.publicAgents({ v: 1, nodes: 'nope' })).toEqual({ v: 1, asOf: null, holder: null, overview: { agents: 0, working: 0, waiting: 0, stuck: 0 }, nodes: [], links: [], events: [] });
        expect(pub.publicAgents(undefined)).toEqual({ v: 1, asOf: null, holder: null, overview: { agents: 0, working: 0, waiting: 0, stuck: 0 }, nodes: [], links: [], events: [] });
    });

    test('keeps the answer in memory for 60 seconds; readers at the same moment share one read', async () => {
        let t = NOW;
        const pool = fakePool(() => ({ rows: [{ agents: rich() }] }));
        const app = appWith(pool, { now: () => t });
        await Promise.all(Array.from({ length: 5 }, () => request(app).get('/api/aihankapps/agents/public')));
        expect(pool.reads).toBe(1);
        t += 59 * 1000;
        await request(app).get('/api/aihankapps/agents/public');
        expect(pool.reads).toBe(1);
        t += 2 * 1000;
        await request(app).get('/api/aihankapps/agents/public');
        expect(pool.reads).toBe(2);
        expect(pub.TTL_MS).toBe(60000);
    });

    test('a failed read says unavailable without detail, keeps the last good answer, and is not retried for a minute', async () => {
        let t = NOW, fail = true;
        const pool = fakePool(() => { if (fail) throw new Error('connect ECONNREFUSED fake-db.example.test ' + SECRET); return { rows: [{ agents: rich() }] }; });
        const app = appWith(pool, { now: () => t });
        let res = await request(app).get('/api/aihankapps/agents/public');
        expect(res.status).toBe(503);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toEqual({ success: false, errorCode: 'AGENTS_UNAVAILABLE' });
        await request(app).get('/api/aihankapps/agents/public');
        expect(pool.reads).toBe(1);
        fail = false; t += 61 * 1000;
        res = await request(app).get('/api/aihankapps/agents/public');
        expect(res.status).toBe(200);
        fail = true; t += 61 * 1000;
        res = await request(app).get('/api/aihankapps/agents/public');
        expect(res.status).toBe(200);
        expect(res.body.nodes.length).toBeGreaterThan(0);
    });

    test('read-only: other methods are not answered', async () => {
        const app = appWith(fakePool(() => ({ rows: [] })));
        expect((await request(app).post('/api/aihankapps/agents/public').send({})).status).toBe(404);
        expect((await request(app).get('/api/aihankapps/agents/private')).status).toBe(404);
    });
});

describe('portfolio: Dot 專案進度 is gone, Agent 動態 takes its place', () => {
    const backend = path.join(__dirname, '../..');
    const read = file => fs.readFileSync(path.join(backend, file), 'utf8');
    const redirectApp = () => { const app = express(); app.use(pub.redirectDotProgress); app.use((_req, res) => res.json({ untouched: true })); return app; };

    test.each(['/AiHankApps/dot-progress', '/AiHankApps/dot-progress/', '/AiHankApps/dot-progress/index.html', '/AiHankApps/dot-progress/?lang=en',
        '/AiHankApps/Dot-Progress/', '/AiHankApps/dot%2Dprogress/', '/AiHankApps/x/../dot-progress/', '/AiHankApps//dot-progress/'])('the old page %s goes back to the portfolio home', async url => {
        for (const method of ['get', 'head']) {
            const res = await request(redirectApp())[method](url);
            expect(res.status).toBe(302);
            expect(res.headers.location).toBe('/AiHankApps/');
            expect(res.headers['cache-control']).toBe('no-store');
        }
    });

    test.each(['/api/dot-progress/public', '/api/dot-progress/session', '/AiHankApps/', '/AiHankApps/agents/', '/AiHankApps/dot-progress-other/'])('%s is untouched', async url => {
        expect((await request(redirectApp()).get(url)).body).toEqual({ untouched: true });
    });

    test('the redirect and the public endpoint are mounted, the redirect before the portfolio\'s static files', () => {
        const s = read('index.js');
        const redirect = s.indexOf('app.use(aihankappsPublicAgents.redirectDotProgress)');
        expect(redirect).toBeGreaterThan(0);
        expect(redirect).toBeLessThan(s.indexOf("app.use('/AiHankApps', express.static"));
        expect(s).toMatch(/app\.use\('\/api\/aihankapps\/agents', aihankappsPublicAgents\.createRouter\(\{ getPool: \(\) => chatPool \}\)\)/);
        expect(s).toMatch(/app\.use\('\/api\/dot-progress', require\('\.\/dot-progress'\)/);
    });

    test('the portfolio home links Agent 動態 where Dot 專案進度 was, and no longer links the old page', () => {
        const html = read('public/AiHankApps/index.html');
        expect(html).not.toMatch(/href="dot-progress\/"/);
        expect(html).not.toContain('dot_progress_entry');
        expect(html).toMatch(/<a href="agents\/" data-i18n="agents_public_entry"[^>]*>Agent 動態<\/a>/);
    });

    test('the entry\'s words are in every language the old entry had', () => {
        const noop = () => {};
        const scope = { localStorage: { getItem: noop, setItem: noop }, navigator: { language: 'en' }, window: { location: { search: '' } }, setTimeout: noop,
            document: { querySelectorAll: () => [], documentElement: { lang: 'en' }, addEventListener: noop, getElementById: () => null }, console: { log: noop, warn: noop, error: noop } };
        vm.runInNewContext(read('public/shared/i18n.js') + '\n;this._t = TRANSLATIONS;', scope);
        const withOld = Object.keys(scope._t).filter(lang => scope._t[lang].dot_progress_entry);
        expect(withOld.sort()).toEqual(['ar', 'de', 'en', 'es', 'fr', 'hi', 'id', 'ja', 'ko', 'ms', 'th', 'vi', 'zh', 'zh-CN']);
        for (const lang of withOld) expect([lang, typeof scope._t[lang].agents_public_entry]).toEqual([lang, 'string']);
    });
});
