/**
 * 看板 #1151 社群排程: the work console pushes what it read from each muse's own schedule list; the signed-in hub
 * shows it under the Agent 動態 star map. Nobody signed out can read it and no public page or answer carries it.
 * Synthetic data only.
 */
/* global describe, test, expect, jest, beforeEach */
'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('./helpers/local-supertest');
const { openTab } = require('./helpers/mini-dom');
const ops = require('../../aihankapps-hub-ops');
const mailbox = require('../../aihankapps-hub-mailbox');
const pub = require('../../aihankapps-public-agents');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const SECRET = 'fake-only-jwt-secret-for-schedule-tests';
const API = '/api/aihankapps/hub';
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-26T12:00:00Z'); // 20:00 in Taipei
const bearer = actor => ({ Authorization: 'Bearer ' + mailbox.passcode(SECRET, actor, '1') });

const item = extra => ({ name: '假排程', what: '假工作', platforms: ['Threads'], social: true, kind: '巡檢', card: 101, rule: '每2小時',
    once: false, on: true, nextAt: NOW + HOUR, lastAt: NOW - HOUR, last: '成功', ...extra });
const body = (items = [item()], extra = {}) => ({ at: NOW, muses: { 'muse-1': { readAt: NOW - MIN, why: null, items }, ...extra } });

function setup() {
    const data = [];
    const pool = { data, query: async (sql, args = []) => {
        sql = sql.replace(/\s+/g, ' ').trim();
        if (/^(CREATE|ALTER)/.test(sql)) return { rows: [] };
        if (sql.startsWith('INSERT INTO aihankapps_hub_ops_ingest')) {
            const row = { id: data.length ? data[data.length - 1].id + 1 : 1, kind: args[0], payload: JSON.parse(args[1]), at: args[2] };
            data.push(row); return { rows: [row] };
        }
        if (sql === 'DELETE FROM aihankapps_hub_ops_ingest WHERE kind = $1 AND id < $2') {
            for (let i = data.length - 1; i >= 0; i--) if (data[i].kind === args[0] && data[i].id < args[1]) data.splice(i, 1);
            return { rows: [] };
        }
        if (sql.startsWith('SELECT payload, at FROM aihankapps_hub_ops_ingest')) return { rows: data.filter(r => r.kind === args[0]).slice(-1) };
        throw new Error('unmocked SQL: ' + sql);
    } };
    const app = express(), router = express.Router();
    ops.mount(router, { getPool: () => pool, secret: SECRET, version: '1', isAdmin: async req => req.get('x-test-admin') === '1',
        disabled: new Set(), now: () => NOW, log: { error: jest.fn() } });
    app.use(API, router);
    return request(app).then(client => ({ pool,
        put: (payload, actor = 'console') => client.post(API + '/ops/ingest/muse-schedules').set(bearer(actor)).send(payload),
        get: headers => client.get(API + '/ops/muse-schedules').set(headers || {}) }));
}

describe('#1151 server', () => {
    test('signed out is 401; hub identities and the administrator read; console alone writes', async () => {
        const { put, get } = await setup();
        await get().expect(401);
        await get({ Authorization: 'Bearer nope' }).expect(401);
        expect((await get(bearer('muse-3')).expect(200)).body.schedules).toBeNull();
        for (const actor of ['muse-1', 'commander', 'dot']) await put(body(), actor).expect(403);
        await put(body()).expect(201);
        for (const headers of [bearer('muse-3'), bearer('commander'), { 'x-test-admin': '1' }]) {
            const res = await get(headers).expect(200);
            expect(res.headers['cache-control']).toBe('no-store');
            expect(res.body.schedules).toMatchObject({ at: NOW, ingestedAt: NOW, muses: { 'muse-1': { items: [item()] } } });
        }
    });

    test('a bad body never replaces the stored one, and only the latest row is kept', async () => {
        const { put, get, pool } = await setup();
        await put(body([item({ what: '第一份' })])).expect(201);
        const bad = [{}, [], { at: NOW, muses: {} }, { at: null, muses: body().muses }, { at: NOW, muses: { 'user-1': { readAt: NOW, items: [] } } },
            { at: NOW, muses: { 'muse-1': null } }, body('x'), body([null]), body([item({ on: 'yes' })]), body([item({ nextAt: '20:00' })]),
            body([item({ card: '101' })]), body([item({ platforms: 'Threads' })]), body([item({ name: { a: 1 } })]), body(Array(121).fill(item()))];
        for (const payload of bad) await put(payload).expect(400);
        await put(body([item({ what: 'x'.repeat(140000) })])).expect(413);
        expect((await get(bearer('commander'))).body.schedules.muses['muse-1'].items[0].what).toBe('第一份');
        await put(body([item({ what: '第二份' })])).expect(201);
        expect(pool.data).toHaveLength(1);
        expect(pool.data[0].payload.muses['muse-1'].items[0].what).toBe('第二份');
    });

    test('text is clipped and masked, unknown fields are dropped, and 64KB or more still fits', async () => {
        const { put, get } = await setup();
        await put(body([item({ name: '長'.repeat(300), what: 'token=abc123456789', runs: ['x'], account: 'x' })])).expect(201);
        const saved = (await get(bearer('commander'))).body.schedules.muses['muse-1'].items[0];
        expect(saved.name).toHaveLength(120);
        expect(saved.what).not.toContain('abc123456789');
        expect(Object.keys(saved).sort()).toEqual(Object.keys(item()).sort());
        const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['muse-' + (i + 1), { readAt: NOW, why: null, items: Array(8).fill(item({ name: '假'.repeat(20) })) }]));
        expect(Buffer.byteLength(JSON.stringify({ at: NOW, muses: many }))).toBeGreaterThan(65536);
        await put({ at: NOW, muses: many }).expect(201);
    });

    test('the public page, its shared renderer and the public answer carry none of it', () => {
        const out = JSON.stringify(pub.publicAgents({ v: 1, asOf: NOW, nodes: [{ id: 'muse-1', kind: 'agent', label: 'muse-1', status: 'working' }], links: [], events: [],
            'muse-schedules': body(), schedules: body(), muses: body().muses }, undefined, 'muse-1', []));
        expect(out).not.toMatch(/muse-schedules|假排程|假工作/);
        for (const dir of ['public/AiHankApps/agents', 'public/AiHankApps/shared']) {
            for (const name of fs.readdirSync(path.join(root, dir))) if (/\.(js|css|html)$/.test(name)) expect(read(dir + '/' + name)).not.toMatch(/muse-schedules|hub-schedules|HubSchedules/);
        }
        expect(read('aihankapps-public-agents.js')).not.toMatch(/muse-schedules/);
    });
});

const plain = v => JSON.parse(JSON.stringify(v)); // the page runs in its own realm
describe('#1151 page', () => {
    let tab, S, answer;
    beforeEach(() => {
        answer = body();
        tab = openTab({ ids: ['view'], now: () => NOW, globals: { scrollBy: () => {} },
            fetch: jest.fn(async () => (answer ? { ok: true, json: async () => ({ success: true, schedules: answer }) } : { ok: false, status: 500 })) });
        tab.load(read('aihankapps-hub/hub-schedules.js'), (_, El) => { El.prototype.getBoundingClientRect = () => ({ top: 0 }); });
        S = tab.window.HubSchedules;
    });
    const settled = () => new Promise(resolve => setImmediate(resolve));
    const show = async () => { const el = tab.get('view'); el.replaceChildren(); S.mount(el); await settled(); return el; };
    const key = (el, k) => el.querySelectorAll('button').find(b => b.dataset.key === k);

    test('one job at several times is one row; run-once jobs more than 7 days away and other jobs fold away', () => {
        const at = h => item({ name: '假海巡 ' + h, what: '假海巡', rule: '每天 ' + h + ':00', nextAt: NOW + h * MIN, last: h === 10 ? '失敗' : '成功', lastAt: NOW - h * HOUR });
        const once = days => item({ name: '假短片 ' + days, what: '假短片', rule: '只跑一次', once: true, nextAt: NOW + days * DAY, lastAt: null, last: '尚未執行' });
        const m = S.model(body([at(9), at(10), at(21), once(1), once(8), item({ social: false, name: '內部' }), item({ on: false, name: '停用' })]), NOW).social[0];
        expect(plain(m.rows.map(r => [r.title, S.ruleText(r)]))).toEqual([['假海巡', '每天 09:00、10:00、21:00'], ['假短片', '只跑一次：12/27 20:00']]);
        expect(plain(m.rows[0].bad)).toEqual([{ at: NOW - 10 * HOUR, last: '失敗' }]);
        expect(plain(m.more.map(x => x.label))).toEqual(['之後要跑的 1 個', '其他排程 1 個', '停用的 1 個']);
        expect(S.ruleText(m.more[0].rows[0])).toBe('只跑一次：1/3 20:00');
    });

    test('an unread muse is never listed as having no social schedule; old readings say so', () => {
        const m = S.model(body([item()], { 'muse-2': { readAt: null, why: '有等批准的卡片', items: [] }, 'muse-3': { readAt: NOW - 4 * HOUR, why: null, items: [] },
            'muse-10': { readAt: NOW - 2 * DAY, why: null, items: [item()] } }), NOW);
        expect(plain(m.unread)).toEqual([{ id: 'muse-2', why: '有等批准的卡片' }]);
        expect(plain(m.none)).toEqual([{ id: 'muse-3', read: '16:00 讀到，可能不是最新', stale: true, readAt: NOW - 4 * HOUR }]);
        expect(plain(m.social.map(x => [x.id, x.read, x.stale]))).toEqual([['muse-1', '19:59 讀到', false], ['muse-10', '12/24 20:00 讀到，可能不是最新', true]]);
        expect(m.old).toBe(false);
        expect(S.model({ ...body(), at: NOW - DAY - 1 }, NOW).old).toBe(true);
    });

    test('a next time that already passed is not shown as if it were still ahead', () => {
        const next = (extra, at = NOW) => S.nextText(S.groupItems([item(extra)])[0], at);
        expect(next({ nextAt: NOW + 10 * MIN }).text).toBe('今天 20:10');
        expect(next({ rule: '每30分鐘', nextAt: NOW - 40 * MIN }).text).toBe('約 今天 20:20');
        expect(next({ rule: '只跑一次', once: true, nextAt: NOW - HOUR })).toMatchObject({ text: '今天 19:00', note: '時間已過，等下次讀取' });
        const clocks = S.groupItems([9, 21].map((h, i) => item({ rule: '每天 ' + h + ':00', nextAt: NOW + [13, 1][i] * HOUR })))[0];
        expect(S.nextText(clocks, NOW + 2 * HOUR)).toMatchObject({ text: '明天 09:00' });
        expect(S.nextText(clocks, NOW + 14 * HOUR).text).toBe('約 今天 21:00');
        expect(next({ nextAt: null }).text).toBe('讀不到');
        expect(next({ on: false }).text).toBe('不會跑');
    });

    test('names are shown as text, cards link to the board, folds open and close and survive a redraw', async () => {
        const evil = '<img src=x onerror=alert(1)>';
        answer = body([item({ what: evil }), item({ name: 'b', what: 'b' }), item({ name: 'c', what: 'c' }), item({ name: 'd', what: 'd' }), item({ name: 'e', what: 'e', on: false, card: null })]);
        let el = await show();
        expect(el.querySelector('img')).toBeNull();
        expect(el.textContent).toContain(evil);
        expect(el.querySelector('a').href).toBe('#tasks-101');
        expect(el.querySelectorAll('.is-rest')).toHaveLength(1);
        expect(key(el, 'muse-1:all').textContent).toBe('看全部 4 件');
        key(el, 'muse-1:all').click(); key(el, 'muse-1:off').click();
        for (let i = 0; i < 2; i++) {
            expect(el.querySelector('.ags-m').classList.contains('is-all')).toBe(true);
            expect(key(el, 'muse-1:all').attrs['aria-expanded']).toBe('true');
            expect(el.querySelector('.ags-panel').hidden).toBe(false);
            el = await show();
        }
        key(el, 'muse-1:all').click(); key(el, 'muse-1:off').click();
        expect(el.querySelector('.ags-m').classList.contains('is-all')).toBe(false);
        expect(el.querySelector('.ags-panel').hidden).toBe(true);
    });

    test('muses with no social schedule are named once with one time range; old ones keep their own time', async () => {
        const none = ago => ({ readAt: NOW - ago, why: null, items: [] });
        answer = body([item()], { 'muse-2': none(30 * MIN), 'muse-3': none(10 * MIN), 'muse-4': none(5 * HOUR), 'muse-5': { readAt: null, why: '還沒讀過', items: [] } });
        expect((await show()).querySelector('.ags-foot').querySelectorAll('p').map(p => p.textContent))
            .toEqual(['還沒讀到：muse-5（還沒讀過）', '沒有社群排程：muse-2、muse-3（19:30～19:50 讀到）', '上次讀到時沒有社群排程：muse-4（15:00 讀到，可能不是最新）']);
    });

    test('no data yet and a failed read each say what happened', async () => {
        answer = null;
        expect((await show()).textContent).toContain('排程暫時讀不到。');
        answer = body();
        tab.get('view').querySelector('.ags-retry').click();
        await settled();
        expect(tab.get('view').querySelectorAll('.ags-m')).toHaveLength(1);
    });

    test('the page loads the section before hub-app.js, and phone buttons are at least 44px', () => {
        const html = read('aihankapps-hub/index.html');
        expect(html.indexOf('hub-schedules.js')).toBeGreaterThan(0);
        expect(html.indexOf('hub-schedules.js')).toBeLessThan(html.indexOf('"hub-app.js'));
        expect(html).toContain('hub-schedules.css');
        expect(read('aihankapps-hub/hub-schedules.css')).toMatch(/\.ags button\{min-height:44px/);
        // the split view halves the section while the window stays wide: the layout follows the section's own width
        expect(read('aihankapps-hub/hub-schedules.css')).toMatch(/\.ags-host\{container-type:inline-size\}\s*@container \(max-width:860px\)/);
        expect(read('aihankapps-hub/hub-schedules.js')).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
    });
});
