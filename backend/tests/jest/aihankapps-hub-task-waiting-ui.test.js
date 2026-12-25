/* global describe, test, expect */
'use strict';
// 12/25 急件 5076／5077, on the hub page: a stuck card says it waits on the Mac or Hank, and a refused assignee says who can.
const fs = require('fs');
const path = require('path');
const { openTab, El } = require('./helpers/mini-dom');

const source = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-tasks.js'), 'utf8');
const AT = Date.UTC(2026, 11, 25, 14, 17);
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };
const stuck = extra => ({ id: 809, title: '配音', status: 'blocked', blockedFrom: 'claimed', kind: 'ops', priority: 'P1', claimedBy: 'muse-21', blockedBy: 'muse-21',
    waitingFor: 'muse-21', waitingLabel: null, waitingOn: null, blockedReason: '錄音等下一批', prUrls: [], updatedAt: AT, lastEventAt: AT, ...extra });
const MAC = { waitingFor: 'mac', waitingLabel: 'Mac', waitingOn: 'mac' };

async function board(task) {
    const answer = { '/tasks': { success: true, me: 'hank', tasks: [task] }, ['/tasks/' + task.id]: { success: true, task, events: [], attachments: [] } };
    const photo = () => ({ el: new El('div'), bindPaste() {}, ready: () => [], processing: () => false, consume() {}, clear() {} });
    const tab = openTab({ ids: ['board'],
        fetch: async address => ({ ok: true, status: 200, json: async () => answer[address.replace('/api/aihankapps/hub', '')] }),
        globals: { AbortController, navigator: {}, HubDrafts: { bind() {}, set() {}, clear() {}, forbidden() {}, verify() {} }, HubPhoto: { create: photo },
            HubLinkify: { linkify: (el, text) => { el.textContent = text; }, paragraph: (_c, text) => new El('p', text) } } })
        .load(source, document => { document.createDocumentFragment = () => new El('fragment'); });
    tab.window.HubTasks.mount(tab.get('board'));
    await settle();
    return { tab, root: tab.get('board') };
}

describe('a stuck card shows who it waits on', () => {
    test('waiting on the Mac: the card and its detail both say so, not the person who holds it', async () => {
        const { tab, root } = await board(stuck(MAC));
        const card = root.querySelector('.task-board-card');
        expect(card.querySelector('.task-reason').textContent).toBe('卡住，在等 Mac：錄音等下一批');
        expect(card.querySelector('.task-wait').textContent).toBe('等 Mac');
        tab.window.HubTasks.openTask(809);
        await settle();
        expect(tab.document.querySelector('.task-detail-meta').textContent).toContain('｜等：Mac');
    });

    test('nobody else named: same words as before', async () => {
        const { root } = await board(stuck());
        expect(root.querySelector('.task-reason').textContent).toBe('卡住：錄音等下一批');
        expect(root.querySelector('.task-wait').textContent).toBe('等 Muse 21 號');
    });

    test('a routine card says it in the schedule list', async () => {
        const { root } = await board(stuck({ ...MAC, waitingFor: 'hank', waitingLabel: 'Hank', waitingOn: 'hank', routine: true }));
        expect(root.querySelector('.task-schedule-pill').textContent).toBe('卡住，在等 Hank');
    });
});
