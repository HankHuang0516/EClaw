/* global describe, test, expect */
'use strict';
// Hank 2026-12-26：「手機的警示按看板後打不開該任務卡 只會傳到看板頁面」。
// 「看板 #N」連結是 #tasks-N：進看板並直接開那張卡；關掉後網址回到 #tasks，重新整理不會再跳出來。
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { openTab, El } = require('./helpers/mini-dom');

const read = name => fs.readFileSync(path.join(__dirname, '../../aihankapps-hub', name), 'utf8');
const app = read('hub-app.js');
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };

function parse(hash) {
    const block = app.slice(app.indexOf('  function parseHash() {'), app.indexOf('  // ---- 浮層：選單、搜尋、說明'));
    const S = { view: 'alerts', app: null };
    // 看板 #1359：parseHash 改用 PAGES（五分區＋子頁對照表）判斷已知分頁，不再用 VIEWS；測試的 stub 跟著改。
    vm.runInNewContext(block + '\nparseHash();', { S, location: { hash }, PAGES: { overview: ['overview', '總覽', 'overview'], tasks: ['work', '任務看板', 'tasks'], alerts: ['monitor', '警示', 'alerts'] }, D: { APP: { wishlist: {} } } });
    return [S.view, S.app, S.task];
}

async function board(linkedId, hash) {
    const asked = [], replaced = [], task = { id: 12, title: '假任務', status: 'claimed', kind: 'ops', claimedBy: 'muse-1', prUrls: [], updatedAt: 1, lastEventAt: 1 };
    const location = { hash };
    const tab = openTab({ ids: ['board'],
        fetch: async address => { asked.push(address.replace('/api/aihankapps/hub', '')); const one = /tasks\/\d+$/.test(address);
            return { ok: true, status: 200, json: async () => (one ? { success: true, task, events: [], attachments: [] } : { success: true, me: 'hank', tasks: [task] }) }; },
        globals: { AbortController, navigator: {}, location, history: { state: null, replaceState: (_s, _t, url) => { replaced.push(url); location.hash = url; } },
            HubDrafts: { bind() {}, set() {}, clear() {}, forbidden() {}, verify() {} },
            HubPhoto: { create: () => ({ el: new El('div'), bindPaste() {}, ready: () => [], processing: () => false, consume() {}, clear() {} }) },
            HubLinkify: { linkify: (el, text) => { el.textContent = text; }, paragraph: (_c, text) => new El('p', text) } } }).load(read('hub-tasks.js'));
    const dispose = tab.window.HubTasks.mount(tab.get('board'), linkedId);
    await settle();
    return { asked, replaced, location, dispose, api: tab.window.HubTasks, dialog: tab.document.querySelector('.task-drawer') };
}

describe('看板 #N 連結直接開那張卡', () => {
    test('網址：#tasks-12 是看板的第 12 張；其他照舊', () => {
        expect(parse('#tasks-12')).toEqual(['tasks', null, 12]);
        expect(parse('#tasks')).toEqual(['tasks', null, null]);
        expect(parse('#app-wishlist')).toEqual(['app', 'wishlist', null]);
        for (const bad of ['#tasks-0', '#tasks-1x', '#tasks-', '#tasks--1']) expect(parse(bad)).toEqual(['overview', null, null]);
    });
    test('從連結進來就讀那張卡並打開；沒帶卡號不開', async () => {
        const linked = await board(12, '#tasks-12');
        expect(linked.asked).toContain('/tasks/12');
        expect(linked.dialog.textContent).toContain('假任務');
        const plain = await board(null, '#tasks');
        expect(plain.asked).toEqual(['/tasks']);
    });
    test('關掉卡片後網址回到 #tasks，畫面重畫不會再打開；離開看板不動網址', async () => {
        const t = await board(12, '#tasks-12');
        t.dialog.close();
        expect([t.replaced, t.location.hash]).toEqual([['#tasks'], '#tasks']);
        const left = await board(12, '#tasks-12');
        left.location.hash = '#alerts'; left.dispose(); left.dialog.close();
        expect(left.replaced).toEqual([]);
        const view = app.slice(app.indexOf('  function viewTasks(el) {'), app.indexOf('  const VIEW = {'));
        const mounts = [], redraw = hash => vm.runInNewContext('let disposeTasks;' + view + 'viewTasks({});', { S: { task: 12 }, location: { hash },
            window: { HubTasks: { mount: (_el, id) => mounts.push(id) } } });
        redraw('#tasks-12'); redraw('#tasks');
        expect(mounts).toEqual([12, null]);
    });
    test('讀不到對話（403）只關從對話開的卡；從連結開的留著，登入失效才全關', async () => {
        const t = await board(12, '#tasks-12');
        t.api.closeChatTask();
        expect([t.dialog.open, t.location.hash]).toEqual([true, '#tasks-12']);
        t.api.openTask(12); await settle();
        t.api.closeChatTask();
        expect(t.dialog.open).toBe(false);
        const all = await board(12, '#tasks-12');
        all.api.closeTask();
        expect(all.dialog.open).toBe(false);
        const poll = read('hub-commander.js');
        expect(poll).toContain("(chatOnly && tasks.closeChatTask) || tasks.closeTask");
    });
    test('警示卡上的看板按鈕帶卡號', () => {
        expect(app).toContain('href="#tasks-\' + esc(a.decision.taskId)');
        expect(read('hub-data.js')).toContain("go: 'tasks-' + d.taskId");
    });
});
