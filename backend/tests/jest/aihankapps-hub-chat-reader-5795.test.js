/* global describe, test, expect */
'use strict';
// 12/26 急件 5795：不是值班的 muse 打開任務看板，頁面照樣去問席位、指令和值班對話，每 10 秒被拒絕一次（403）。
// 現在伺服器送頁面時就說「這個身分看不到」，頁面不問；接了班一分鐘內開始問，交了班就停。
// Hank、總指揮、現任值班：收到的頁面和發出的請求都跟以前一樣。
const express = require('express');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const supertest = require('supertest');
const hub = require('../../aihankapps-hub');
const login = require('../../aihankapps-hub-passcode-login');
const mini = require('./helpers/mini-dom');

const HUB_DIR = path.join(__dirname, '../../aihankapps-hub');
const SECRET = 'test-secret-for-chat-reader-0123456789';
const MARK = '<meta name="hub-commander-reader" content="no">';

describe('伺服器送出的頁面', () => {
    const seat = { id: 1, holder: 'muse-5', since: null, by: null, handbook_version: null, version: 1, commands_enabled: true };
    const pool = { query: async sql => ({ rows: /FROM aihankapps_hub_commander_seat/.test(sql) ? [seat] : [] }),
        connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) };
    const routers = hub.createRouters({ getPool: () => pool, getAuthPool: () => pool, isReady: () => true, mailboxSecret: SECRET,
        authMiddleware: (req, res, next) => {
            if (req.get('x-test-user') !== 'admin') return res.status(401).json({ success: false, error: 'Not authenticated', reason: 'no_token' });
            req.user = { userId: 'admin' };
            return next();
        }, adminMiddleware: (_req, _res, next) => next() });
    const site = express();
    site.use('/AiHankApps/hub', routers.page);
    const open = async id => {
        const get = supertest(site).get('/AiHankApps/hub/');
        const res = await (id === 'admin' ? get.set('x-test-user', 'admin') : get.set('Cookie', login.COOKIE + '=' + login.issueSession(SECRET, id).value));
        expect([id, res.status]).toEqual([id, 200]);
        return res;
    };

    test('不是值班的 muse 和 Dot：頁面寫明看不到，其他內容不變', async () => {
        const admin = (await open('admin')).text;
        for (const id of ['muse-9', 'dot']) {
            const res = await open(id);
            expect(res.text.split(MARK)).toHaveLength(2);
            expect(res.text.replace(MARK + '\n', '')).toBe(admin);
            expect(Number(res.headers['content-length'])).toBe(Buffer.byteLength(res.text));
        }
    });
    test('Hank、總指揮、現任值班：收到的頁面一個字都沒變', async () => {
        const admin = (await open('admin')).text;
        expect(admin).not.toContain('hub-commander-reader');
        for (const id of ['commander', 'muse-5']) expect((await open(id)).text).toBe(admin);
    });
});

class El extends mini.El {
    getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
}
// 載入真正的頁面程式。who.me／who.holder 可以中途改，伺服器照身分回 200 或 403。
async function board(who, marked) {
    const asked = [], clock = { now: 1798290000000 };
    let poll = null;
    class FakeDate extends Date {
        constructor(...args) { if (args.length) super(...args); else super(clock.now); }
        static now() { return clock.now; }
    }
    const reader = () => ['hank', 'commander', 'console'].includes(who.me) || who.me === who.holder;
    const message = { id: 1, seq: 1, author: 'muse-5', body: '值班對話內容', createdAt: 1798280000000, edited: false, editedAt: null, versions: 1, seen: false };
    const fetch = async url => {
        const name = url.replace('/api/aihankapps/hub', '').split('?')[0];
        asked.push(name);
        const ok = body => ({ ok: true, status: 200, json: async () => ({ success: true, ...body }) });
        if (name === '/commander/hourly') return ok({ me: who.me, holder: who.holder, report: null });
        if (!reader()) return { ok: false, status: 403, json: async () => ({ success: false, error: 'COMMANDER_FORBIDDEN' }) };
        if (name === '/commander/chat') return ok({ me: who.me, holder: who.holder, seq: 1, messages: [message] });
        return name === '/seat' ? ok({ seat: { holder: who.holder, since: 1798280000000, by: 'commander', usage: null, commandsEnabled: true, history: [], staleQueued: 0 } })
            : ok({ commands: [] });
    };
    const store = new Map(), meta = new El('meta');
    meta.setAttribute('content', 'no');
    const sandbox = { fetch, console, Intl, Date: FakeDate, setInterval: () => 1, clearInterval() {},
        document: { createElement: tag => new El(tag), visibilityState: 'visible', addEventListener() {}, removeEventListener() {},
            querySelector: selector => (marked && selector === 'meta[name="hub-commander-reader"]' ? meta : null) },
        window: { innerWidth: 390, confirm: () => true, location: { reload() {} }, setInterval: fn => { poll = fn; return 1; }, clearInterval() {} },
        sessionStorage: { getItem: k => store.get(k) ?? null, get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
            setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) } };
    for (const file of ['hub-drafts.js', 'hub-photo.js', 'hub-linkify.js', 'hub-commander.js']) vm.runInNewContext(fs.readFileSync(path.join(HUB_DIR, file), 'utf8'), sandbox);
    const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };
    const root = new El('div');
    const unmount = sandbox.window.HubCommander.mount(root);
    await flush();
    const page = { root, asked, unmount, drafts: sandbox.window.HubDrafts, window: sandbox.window, store,
        count: name => asked.filter(x => x === name).length,
        tick: async times => { for (let i = 0; i < times; i++) { clock.now += 10000; poll(); await flush(); } },
        remount: async () => { unmount(); sandbox.window.HubCommander.mount(root); await flush(); } };
    return page;
}
const PRIVATE = ['/seat', '/commands', '/commander/chat'];

describe('任務看板頁問了什麼', () => {
    test('不是值班的 muse：席位、指令、對話一次都不問，背景重畫也不問；每小時回報照舊', async () => {
        const page = await board({ me: 'muse-9', holder: 'muse-5' }, true);
        await page.tick(12);
        await page.remount();
        expect(PRIVATE.map(page.count)).toEqual([0, 0, 0]);
        expect(page.count('/commander/hourly')).toBeGreaterThanOrEqual(3);
        expect(page.root.textContent).toContain('席位、指令和對話只有值班總指揮和管理者看得到。');
        expect(page.root.textContent).toContain('這個身分看不到值班對話。');
        expect(page.root.textContent).not.toMatch(/讀取失敗|正在讀取席位|還沒有訊息/);
    });
    test('Hank：掛上去就問，次數和內容跟以前一樣', async () => {
        const page = await board({ me: 'hank', holder: 'muse-5' }, false);
        expect(page.asked).toEqual(['/seat', '/commands', '/commander/hourly', '/commander/chat']);
        await page.tick(6);
        expect(PRIVATE.map(page.count)).toEqual([1, 1, 7]);
        expect(page.root.textContent).toContain('值班對話內容');
        expect(page.root.textContent).toContain('現任：總指揮');
    });
    test('開著頁面時接了班：一分鐘內開始問，看得到對話', async () => {
        const who = { me: 'muse-9', holder: 'muse-5' }, page = await board(who, true);
        who.holder = 'muse-9';
        await page.tick(6);
        expect(page.count('/commander/chat')).toBeGreaterThanOrEqual(1);
        expect(page.root.textContent).toContain('值班對話內容');
    });
    test('開著頁面時交了班：舊對話和草稿馬上清掉，最多被拒絕一次就不再問', async () => {
        const who = { me: 'muse-9', holder: 'muse-9' }, page = await board(who, false);
        page.drafts.verify('muse-9', 'tasks');
        page.drafts.set('commander-chat', '沒送出的對話');
        page.drafts.set('task-note-7', '看板草稿');
        who.holder = 'muse-5';
        await page.tick(1);
        expect(page.root.textContent).not.toContain('值班對話內容');
        expect([...page.store.values()].join()).not.toContain('沒送出的對話');
        expect(page.drafts.get('task-note-7')).toBe('看板草稿');
        const asked = page.count('/commander/chat');
        await page.tick(12);
        expect(page.count('/commander/chat')).toBe(asked);
    });
});
