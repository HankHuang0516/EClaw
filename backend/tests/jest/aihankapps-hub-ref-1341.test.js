/* global describe, test, expect */
'use strict';
// 看板 #1341: 編號撞號。舊訊息裸編號點下去先當任務卡，卡不存在改查 /ref 分辨種類。
// 全部假資料：編號照卡面六種，內容是編的，不含正式站資料。
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const commander = require('../../aihankapps-hub-commander');
const { tokenize } = require('../../aihankapps-hub/hub-linkify-all.js');
const { openTab, El } = require('./helpers/mini-dom');

const read = name => fs.readFileSync(path.join(__dirname, '../../aihankapps-hub', name), 'utf8');
const at = new Date('2026-01-01T00:00:00Z');
const fakePool = () => {
    const tasks = [{ id: 1340, title: '假卡', status: 'claimed', claimed_by: 'muse-1', coder: null,
        reviewer: 'muse-2', created_at: at, updated_at: at }];
    const commands = [
        { id: 7053, verb: 'escalate', args: { card: 1340, text: '假的指令全文不可外流' },
            state: 'done', requested_by: 'muse-1', created_at: at, completed_at: at },
        { id: 7054, verb: 'review.add', args: { to: 'muse-2', text: '假的指令全文不可外流' },
            state: 'queued', requested_by: 'muse-1', created_at: at, completed_at: null },
    ];
    const chat = [{ id: 651, author: 'hank', created_at: at, seen_by: 'muse-1', seen_at: at }];
    return { query: async (sql, [id]) => {
        const rows = sql.includes('aihankapps_hub_tasks') ? tasks
            : sql.includes('aihankapps_hub_commands') ? commands : chat;
        return { rows: rows.filter(r => r.id === id) };
    } };
};

function commanderRefs() {
    const sandbox = { window: { HubDrafts: {}, addEventListener() {} },
        document: { createElement: () => ({}), addEventListener() {}, querySelector: () => null },
        navigator: {}, fetch: async () => ({}), sessionStorage: { getItem: () => null, setItem() {} } };
    vm.createContext(sandbox);
    vm.runInContext(read('hub-commander.js'), sandbox);
    return sandbox.window.HubCommander;
}

describe('看板 #1341 編號分辨', () => {
    test('7053 是 escalate 指令：回種類/狀態/關聯卡，不回全文', async () => {
        const r = await commander.lookupRef(fakePool(), 7053);
        expect(r.found).toBe(true);
        expect(r.ref).toMatchObject({ kind: 'command', verb: 'escalate', status: 'done', relatedCard: 1340 });
        expect(JSON.stringify(r)).not.toContain('假的指令全文');
    });
    test('7054 是 review.add 指令：回送給誰，不回全文', async () => {
        const r = await commander.lookupRef(fakePool(), 7054);
        expect(r.ref).toMatchObject({ kind: 'command', verb: 'review.add', status: 'queued', to: 'muse-2' });
        expect(JSON.stringify(r)).not.toContain('假的指令全文');
    });
    test('651 是 Hank 訊息', async () => {
        const r = await commander.lookupRef(fakePool(), 651);
        expect(r.ref).toMatchObject({ kind: 'message', author: 'hank', status: 'seen' });
    });
    test('1340 是看板卡，優先回卡', async () => {
        const r = await commander.lookupRef(fakePool(), 1340);
        expect(r.ref).toMatchObject({ kind: 'task', title: '假卡', status: 'claimed', relatedCard: 1340 });
    });
    test('不存在的編號 found=false', async () => {
        expect(await commander.lookupRef(fakePool(), 999999))
            .toEqual({ id: 999999, found: false, ref: null, also: [] });
    });
    test('EClaw#6760 連 GitHub，不當看板卡；前綴編號不做卡連結', () => {
        const { taskRefs, repoRefs } = commanderRefs();
        expect(taskRefs('看 EClaw#6760')).toEqual([]);
        expect(repoRefs('看 EClaw#6760')).toEqual([expect.objectContaining({
            id: 6760, href: 'https://github.com/HankHuang0516/EClaw/issues/6760' })]);
        for (const text of ['指令 #7053', 'escalate #7053', 'review.add #7054',
            '你的訊息 #651', '訊息 #651', 'event #123', 'PR #6760'])
            expect(taskRefs(text)).toEqual([]);
        expect(taskRefs('看板 #1340 與裸 #1340').map(r => r.id)).toEqual([1340, 1340]);
        const links = tokenize('看 EClaw#6760 與看板 #1340').filter(t => t.type === 'link');
        expect(links.map(t => t.href)).toEqual([
            'https://github.com/HankHuang0516/EClaw/issues/6760', '#tasks-1340']);
    });
    test('點不到卡顯示指令說明與相關卡，返回關閉抽屜', async () => {
        const asked = [];
        const tab = openTab({ ids: ['board'],
            fetch: async address => { asked.push(address);
                if (address.includes('/ref/7053')) return { ok: true, status: 200, json: async () => ({
                    success: true, id: 7053, found: true, also: [],
                    ref: { kind: 'command', id: 7053, summary: '請 Mac 處理（escalate）',
                        status: 'done', relatedCard: 1340, createdAt: at.getTime() } }) };
                if (/tasks\/7053$/.test(address)) return { ok: false, status: 404,
                    json: async () => ({ success: false, error: 'TASK_NOT_FOUND' }) };
                return { ok: true, status: 200, json: async () => ({ success: true, me: 'hank', tasks: [] }) }; },
            globals: { AbortController, navigator: {},
                HubDrafts: { bind() {}, set() {}, clear() {}, forbidden() {}, verify() {} },
                HubPhoto: { create: () => ({ el: new El('div'), bindPaste() {}, ready: () => [],
                    processing: () => false, consume() {}, clear() {} }) },
                HubLinkify: { linkify: (el, text) => { el.textContent = text; },
                    paragraph: (_c, text) => new El('p', text) } } }).load(read('hub-tasks.js'));
        tab.window.HubTasks.mount(tab.get('board'), null);
        const opener = new El('button', '#7053');
        tab.document.body.append(opener);
        tab.window.HubTasks.openTask(7053, opener);
        const dialog = tab.document.querySelector('.task-drawer');
        for (let i = 0; i < 50 && !dialog.textContent.includes('內部指令'); i++)
            await new Promise(resolve => setImmediate(resolve));
        expect(asked.some(a => a.includes('/ref/7053'))).toBe(true);
        expect(dialog.textContent).toContain('7053 是內部指令，不是任務卡');
        expect(dialog.textContent).toContain('已處理完');
        expect(dialog.textContent).toContain('相關：看板卡 1340');
        const back = dialog.querySelectorAll('button').find(b => b.textContent === '返回原訊息');
        expect(back).toBeTruthy();
        back.click();
        expect(dialog.open).toBe(false);
    });
});
