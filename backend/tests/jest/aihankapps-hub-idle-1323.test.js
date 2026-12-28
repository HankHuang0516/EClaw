/* global describe, test, expect, jest */
'use strict';
// 看板 #1323：超過 6 小時沒動的卡分清楚在等什麼。大數字只算「真的沒人管」，其餘各有數字，加起來一定等於沒動的張數。全部假資料。
const fs = require('fs'), path = require('path'), express = require('express');
const request = require('./helpers/local-supertest');
const { openTab, El } = require('./helpers/mini-dom');
const ops = require('../../aihankapps-hub-ops'), mailbox = require('../../aihankapps-hub-mailbox');
const read = f => fs.readFileSync(path.join(__dirname, '../../aihankapps-hub', f), 'utf8');
const NOW = Date.parse('2026-12-29T07:23:00+08:00'), HOUR = 3600000;
const row = (id, cat, extra) => ({ id, cat, why: '假原因' + id, ...extra });
const task = (id, extra) => ({ id, title: '假卡' + id, status: 'claimed', kind: 'ops', priority: 'P2', claimedBy: 'muse-1', prUrls: [], updatedAt: NOW - 9 * HOUR, lastEventAt: NOW - 9 * HOUR, stale: true, ...extra });
const DATA = { at: NOW - 60000, rows: [row(1, 'none', { todo: '叫 muse-1 建排程' }), row(2, 'mac', { loud: true }), row(3, 'sched', { next: NOW + HOUR }), row(4, 'date'), row(5, 'carrier'), row(9, 'none')], beats: [{ id: 3, every: '每天上午9:10', next: NOW + HOUR, runner: 'muse-7' }] };
const TASKS = [1, 2, 3, 4, 5, 6].map(id => task(id, id === 3 ? { routine: true } : {})).concat(task(7, { stale: false }));

describe('#1323 server', () => {
    async function setup() {
        const data = [], secret = 'fake-only-jwt-secret-for-idle-tests', pool = { query: async (sql, args = []) => {
            sql = sql.replace(/\s+/g, ' ').trim();
            if (/^INSERT/.test(sql)) { const r = { id: data.length + 1, kind: args[0], payload: JSON.parse(args[1]), at: args[2] }; data.push(r); return { rows: [r] }; }
            return { rows: /^SELECT/.test(sql) ? data.filter(r => r.kind === args[0]).slice(-1) : [] };
        } };
        const app = express(), router = express.Router();
        ops.mount(router, { getPool: () => pool, secret, version: '1', isAdmin: async () => false, disabled: new Set(), now: () => NOW, log: { error: jest.fn() } });
        app.use('/h', router); const client = await request(app), as = a => ({ Authorization: 'Bearer ' + mailbox.passcode(secret, a, '1') });
        return { put: (b, a = 'console') => client.post('/h/ops/ingest/idle-cards').set(as(a)).send(b), get: h => client.get('/h/ops/idle-cards').set(h || as('muse-3')) };
    }
    test('only the console writes, signed out reads nothing, a bad body keeps the stored one', async () => {
        const { put, get } = await setup();
        await get({ Authorization: 'x' }).expect(401); expect((await get().expect(200)).body.idle).toBeNull();
        await put(DATA, 'muse-3').expect(403); await put(DATA).expect(201);
        await put({ ...DATA, rows: [row(1, 'other')] }).expect(400); await put({ ...DATA, rows: [row(0, 'none')] }).expect(400);
        const { idle } = (await get().expect(200)).body;
        expect(idle.rows).toHaveLength(6); expect(idle.rows[1]).toMatchObject({ id: 2, cat: 'mac', loud: true, next: null }); expect(idle.beats[0].runner).toBe('muse-7');
    });
});

describe('#1323 board', () => {
    async function board(idle, tasks = TASKS) {
        const answer = url => (/idle-cards$/.test(url) ? { success: true, idle } : { success: true, me: 'hank', tasks });
        const tab = openTab({ ids: ['board'], now: () => NOW, fetch: async url => ({ ok: true, status: 200, json: async () => answer(url) }),
            globals: { AbortController, navigator: {}, Intl, HubDrafts: { bind() {}, set() {}, clear() {}, forbidden() {}, verify() {} }, HubPhoto: { create: () => ({ el: new El('div'), bindPaste() {}, ready: () => [], processing: () => false, consume() {}, clear() {} }) },
                HubLinkify: { linkify: (el, text) => { el.textContent = text; }, paragraph: (_c, text) => new El('p', text) } } })
            .load(read('hub-idle.js') + '\n' + read('hub-tasks.js'), document => { document.createDocumentFragment = () => new El('fragment'); });
        tab.window.HubTasks.mount(tab.get('board'));
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        return { tab, root: tab.get('board') };
    }
    test('the big number counts only cards nobody is on; the groups add up to every idle card', async () => {
        const { tab, root } = await board(DATA), box = root.querySelector('.task-idle');
        expect(box.querySelector('.idle-head').querySelector('strong').textContent).toBe('1');
        const { groups, total } = tab.window.HubIdle.split(TASKS, DATA, NOW);
        expect(total).toBe(6); expect(Object.values(groups).reduce((n, g) => n + g.length, 0)).toBe(total);
        expect(groups.unsorted.map(x => x.t.id)).toEqual([6]); // 剛滿 6 小時、總站還沒分到的，不能默默不見
        expect(box.querySelectorAll('.idle-row')).toHaveLength(1); expect(box.textContent).toContain('要做：叫 muse-1 建排程');
        expect(box.querySelectorAll('.idle-chip').map(c => c.textContent)).toEqual(['等 Mac 11 張超過 1 小時', '等排程 1', '等日期或等人 1', '還沒分類 1', '放附件的卡 1']);
    });
    test('tapping a kind lists its cards, tapping again closes; more than one unattended card folds into one chip', async () => {
        const { root } = await board({ ...DATA, rows: DATA.rows.map(r => (r.id === 4 ? row(4, 'none') : r)) }), box = root.querySelector('.task-idle'), chip = k => box.querySelector('.is-' + k);
        expect(box.querySelectorAll('.idle-row')).toHaveLength(1); expect(chip('more').textContent).toBe('還有 1 張');
        chip('more').fire('click'); expect(box.querySelectorAll('.idle-row')).toHaveLength(2);
        chip('sched').fire('click'); expect(box.querySelector('.idle-rows').textContent).toContain('假卡3'); chip('sched').fire('click'); expect(box.querySelectorAll('.idle-row')).toHaveLength(1);
    });
    test('a routine card shows how often and when next, and is not called stalled while it waits for its run', async () => {
        const { root } = await board(DATA), card = root.querySelector('.task-schedule-card');
        expect(card.textContent).toContain('每天上午9:10'); expect(card.textContent).toContain('今天 08:23'); expect(card.querySelector('.task-schedule-pill').textContent).toBe('已接手');
    });
    test('no data, or data too old, never reads as zero', async () => {
        for (const idle of [null, { ...DATA, at: NOW - 4 * HOUR }]) {
            const box = (await board(idle)).root.querySelector('.task-idle');
            expect(box.querySelector('strong').textContent).toBe('－'); expect(box.textContent).toContain('還沒分類 6');
        }
    });
    test('names are text, never HTML', () => { expect(read('hub-idle.js')).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/); });
});
