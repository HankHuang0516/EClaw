/**
 * 警示頁的回覆（對策、裁決）：送出去的就是框裡看得到的字。
 * 重新整理之後，草稿由 hub-drafts.js／hub-ux293.js 填回框裡，hub-app.js 自己記的 S.plans 是空的；
 * 以前只看 S.plans，按送出伺服器只收到「已確認」，字被默默丟掉。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = name => fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', name), 'utf8');
const app = read('hub-app.js');

// 一組「輸入框＋按鈕」：事件會往上傳到 document
function page() {
    const listeners = {};
    const document = { addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); }, createElement: () => ({}) };
    class FakeEvent { constructor(type) { this.type = type; } }
    function group(kind, id, ref) {
        const own = {};
        const box = { value: '', dataset: { bind: kind, v: id }, matches: selector => selector.includes('"' + kind + '"'), closest: () => wrap, isConnected: true,
            addEventListener: (type, fn) => { (own[type] ||= []).push(fn); },
            dispatchEvent(event) { event.target = box; for (const fn of [...(own[event.type] || []), ...(listeners[event.type] || [])]) fn(event); } };
        const button = { dataset: { ref, title: '標題' }, textContent: '確認，我知道了', disabled: false, closest: () => wrap };
        const wrap = { querySelector: selector => (selector.includes('data-bind') ? box : selector.includes('"al-ack"') && kind === 'al-plan' ? button : null) };
        return { box, button, type(text) { box.value = text; box.dispatchEvent(new FakeEvent('input')); } };
    }
    const sent = [], S = { plans: {} };
    const D = { ALERTS: [{ ref: 'svc-1' }, { ref: 'decision-7' }], fail: false,
        ack: (ref, title, plan) => { sent.push(['ack', ref, plan]); return D.fail ? Promise.reject(new Error('503')) : Promise.resolve(); },
        decisionReply: (id, answer) => { sent.push(['decision', id, answer]); return D.fail ? Promise.reject(new Error('503')) : Promise.resolve(); } };
    const window = { Event: FakeEvent, CustomEvent: FakeEvent };
    const block = app.slice(app.indexOf('  // ---- 警示的回覆（對策、裁決）'), app.indexOf('  // ---- 警示的回覆到這裡'));
    const label = app.slice(app.indexOf('  const ACK_LABEL = '), app.indexOf('\n', app.indexOf('  const ACK_LABEL = ')));
    const api = vm.runInNewContext(`(() => { ${label}\n${block}\n return { sendAck, sendDecision, replyTyped, hasUnsentReplies }; })()`,
        { S, D, window, document, isAcked: a => !!a.acked, filmStarted: () => !!D.watching, filmOf: () => null, pickOf: () => '', setPick: () => {}, toast: () => {}, refreshData: () => Promise.resolve() });
    document.addEventListener('input', event => api.replyTyped(event.target)); // hub-app.js 的 onBind
    const storage = new Map();
    vm.runInNewContext(read('hub-drafts.js'), { window, sessionStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k),
        key: i => [...storage.keys()][i] ?? null, get length() { return storage.size; } } });
    return { S, D, sent, api, drafts: window.HubDrafts, storage, app: window.HubApp,
        plan: group('al-plan', 'svc-1', undefined), decision: group('al-decision', '7', 'decision-7') };
}

describe('警示的回覆：重新整理後按送出，伺服器收到完整的字', () => {
    test('草稿填回來：按鈕文字跟著換，對策和裁決都送出框裡的字', async () => {
        const p = page();
        p.storage.set('hub-draft:hank:plan', '先重開，再觀察一天');
        p.storage.set('hub-draft:hank:decision', '照第二案做');
        p.drafts.bind(p.plan.box, 'plan'); p.drafts.bind(p.decision.box, 'decision');
        p.drafts.verify('hank', 'tasks');
        expect(p.plan.box.value).toBe('先重開，再觀察一天');
        expect(p.plan.button.textContent).toBe('確認，送出對策');
        await p.api.sendAck('svc-1', p.plan.button);
        await p.api.sendDecision('7', p.decision.button);
        expect(p.sent).toEqual([['ack', 'svc-1', '先重開，再觀察一天'], ['decision', '7', '照第二案做']]);
        // 送出之後草稿清掉，不會之後又跑回來
        expect(p.plan.box.value).toBe('');
        expect([...p.storage.values()]).toEqual([]);
        expect(p.S.plans).toEqual({});
    });

    test('就算沒人通知頁面（框裡有字、S.plans 是空的），送出的還是框裡的字', async () => {
        const p = page();
        p.plan.box.value = '先重開'; p.decision.box.value = '照第二案做';
        await p.api.sendAck('svc-1', p.plan.button);
        await p.api.sendDecision('7', p.decision.button);
        expect(p.sent).toEqual([['ack', 'svc-1', '先重開'], ['decision', '7', '照第二案做']]);
    });

    test('框裡把字刪光：不會送出之前記的舊字；裁決空白不送', async () => {
        const p = page();
        p.S.plans = { 'svc-1': '舊的', 'decision-7': '舊的' };
        await p.api.sendAck('svc-1', p.plan.button);
        await p.api.sendDecision('7', p.decision.button);
        expect(p.sent).toEqual([['ack', 'svc-1', '']]);
    });

    test('送出失敗：字和草稿都還在，按鈕可以再按', async () => {
        const p = page();
        p.drafts.bind(p.plan.box, 'plan'); p.drafts.verify('hank', 'tasks');
        p.plan.type('先重開');
        p.D.fail = true;
        await p.api.sendAck('svc-1', p.plan.button);
        expect(p.plan.box.value).toBe('先重開');
        expect(p.plan.button.disabled).toBe(false);
        expect([...p.storage.values()]).toEqual(['先重開']);
    });

    test('還有沒送出的回覆時要說有（中樞改版先不重新整理）；警示解除、確認過或送出後就沒有', async () => {
        const p = page();
        expect(p.app.hasUnsentReplies()).toBe(false);
        p.decision.type('照第二案做');
        expect(p.app.hasUnsentReplies()).toBe(true);
        p.D.ALERTS = [{ ref: 'svc-1' }];
        expect(p.app.hasUnsentReplies()).toBe(false);
        p.plan.type('先重開');
        expect(p.app.hasUnsentReplies()).toBe(true);
        await p.api.sendAck('svc-1', p.plan.button);
        expect(p.app.hasUnsentReplies()).toBe(false);
        p.D.watching = true;   // 警示裡的影片看到一半（看板 #1333）
        expect(p.app.hasUnsentReplies()).toBe(true);
    });

    test('同一張卡有兩則裁決：草稿各存各的，不會把甲的回答填進乙的框', () => {
        const { draftKeyFor } = require('../../aihankapps-hub/hub-ux293.js');
        const line = app.slice(app.indexOf('    const decisionUi = '), app.indexOf('    const ackUi = '));
        const box = id => vm.runInNewContext(`${line}; decisionUi`, { a: { ref: 'decision-' + id, decision: { id, taskId: 12 } }, S: { plans: {} }, esc: String });
        const key = html => draftKeyFor((/<input[^>]* id="([^"]*)"/.exec(html) || [])[1], '', /placeholder="([^"]*)"/.exec(html)[1], '/hub/');
        expect(key(box(7))).not.toBe(key(box(8)));
    });

    test('兩個按鈕、兩個輸入框和另一份草稿（hub-ux293.js）都接到這裡', () => {
        expect(app).toContain("'al-ack': sendAck,");
        expect(app).toContain("'al-decision-reply': sendDecision,");
        expect(app).toContain("'al-plan': replyTyped,");
        expect(app).toContain("'al-decision': replyTyped,");
        expect(read('hub-ux293.js')).toMatch(/entry\.field\.value = v;[^\n]*HubDrafts\.restored\(entry\.field\)/);
    });
});
