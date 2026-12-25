/**
 * 從星圖點開詳情後，瀏覽器返回先回到星圖原本的位置，再返回才離開（12/25 1280 寬實測：以前直接離開這頁）。
 * 公開頁和管理中樞載入同一份元件；整支腳本放進最小的假 DOM 和假瀏覽紀錄裡跑。
 */
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '../../public/AiHankApps/shared/agents-constellation.js'), 'utf8');
const snapshot = { v: 1, asOf: Date.UTC(2026, 11, 25), links: [], events: [], nodes: [
    { id: 'commander', kind: 'commander', label: '總指揮', status: 'ok' },
    { id: 'muse-1', kind: 'agent', label: 'muse-1', status: 'working' }, { id: 'muse-2', kind: 'agent', label: 'muse-2', status: 'idle' }] };

function element() {
    const found = new Map(), on = {}, attrs = {};
    const node = { on, innerHTML: '', style: { setProperty() {} }, dataset: {}, children: [],
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        addEventListener(type, run) { (on[type] = on[type] || new Set()).add(run); }, removeEventListener(type, run) { if (on[type]) on[type].delete(run); },
        setAttribute(k, v) { attrs[k] = v; }, getAttribute: k => attrs[k], insertBefore() {}, appendChild() {}, remove() {}, focus() {}, contains: () => true, closest: () => null,
        querySelector(s) { if (!found.has(s)) found.set(s, element()); return found.get(s); }, querySelectorAll: () => [],
        insertAdjacentHTML(_where, html) { node.innerHTML += html; }, getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0, bottom: 0 }), scrollIntoView() {} };
    return node;
}

// 一個分頁：瀏覽紀錄（state＋網址）、捲動位置、掛在 window 上的事件
function tab(href = 'https://x.test/hub#agents') {
    const entries = [{ state: null, href }], on = {};
    let at = 0;
    const fire = type => [...(on[type] || [])].forEach(run => run({}));
    const window = { scrollY: 0, innerHeight: 900, scrollTo(_x, y) { window.scrollY = y; }, matchMedia: () => ({ matches: true }), CanvasRenderingContext2D: function () {},
        document: Object.assign(element(), { createElement: element }), sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        addEventListener(type, run) { (on[type] = on[type] || new Set()).add(run); }, removeEventListener(type, run) { on[type].delete(run); },
        location: { get href() { return entries[at].href; } },
        history: { get state() { return entries[at].state; },
            pushState(state) { entries.splice(++at, Infinity, { state: JSON.parse(JSON.stringify(state)), href: entries[at - 1].href }); },
            replaceState(state) { entries[at].state = JSON.parse(JSON.stringify(state)); }, back: () => go(-1) } };
    const go = step => { if (at + step < 0) return 'left'; at += step; fire('popstate'); return undefined; };
    // 點換頁的 # 連結：Chrome 先發 popstate
    const link = next => { entries.splice(++at, Infinity, { state: null, href: next }); fire('popstate'); };
    let star;
    window.HubUniverse = { legendHtml: () => '', mount: (_canvas, opts) => { star = opts; return () => {}; } };
    vm.runInNewContext(src, { window });
    function mount(el = element()) {
        const aside = el.querySelector('.ag-detail');
        aside.getBoundingClientRect = () => ({ top: 1100 - window.scrollY });
        aside.scrollIntoView = () => { window.scrollY = 1024; };
        aside.querySelector = s => (s === '.ag-dh' ? aside : null);
        el.querySelector('.ag-uni').scrollIntoView = () => { window.scrollY = 100; };
        const dispose = window.HubAgents.mount(el, { data: { snapshot, tasks: { visible: true, items: [] }, holder: null } });
        const press = kind => { const button = { getAttribute: k => (k === 'data-ag' ? kind : ''), classList: { contains: () => false } };
            el.on.click.forEach(run => run({ target: { closest: s => (s === '[data-ag]' ? button : null) } })); };
        return { el, aside, dispose, press };
    }
    return { window, entries, go, link, mount, pick: id => star.onPick(id), battery: () => star.onBattery(), listeners: () => (on.popstate || new Set()).size };
}

describe('從星圖點開的詳情', () => {
    test('返回先回到星圖原本的位置、詳情收起來；再返回才離開', () => {
        const t = tab(), { aside } = t.mount();
        t.window.scrollY = 240;
        t.pick('muse-1');
        expect(t.entries).toHaveLength(2);
        expect([t.window.scrollY, aside.innerHTML.includes('muse-1'), aside.innerHTML.includes('回星圖')]).toEqual([1024, true, true]);
        expect(t.go(-1)).toBeUndefined();
        expect([t.window.scrollY, aside.innerHTML.includes('總覽'), aside.innerHTML.includes('回星圖')]).toEqual([240, true, false]);
        expect(t.go(-1)).toBe('left');
    });

    test('「回星圖」等於返回；看了好幾顆也只佔一筆紀錄，回到最後一次點的位置', () => {
        const t = tab(), { press } = t.mount();
        t.pick('muse-1'); t.window.scrollY = 80; t.pick('muse-2'); t.window.scrollY = 60; t.battery();
        expect(t.entries).toHaveLength(2);
        press('star');
        expect(t.window.scrollY).toBe(60);
        expect(t.go(-1)).toBe('left');
    });

    test('每分鐘重畫一次：詳情還開著，返回照樣回到星圖；舊的監聽不留', () => {
        const t = tab(), first = t.mount();
        t.window.scrollY = 200; t.pick('muse-2');
        first.dispose();
        const { aside } = t.mount(first.el);
        expect(t.listeners()).toBe(1);
        expect(aside.innerHTML).toContain('muse-2');
        t.go(-1);
        expect([t.window.scrollY, aside.innerHTML.includes('總覽')]).toEqual([200, true]);
    });

    test('中樞換到別頁再返回：先回到詳情，再返回回星圖，不搶別頁的返回', () => {
        const t = tab(), first = t.mount();
        t.window.scrollY = 200; t.pick('muse-1');
        t.link('https://x.test/hub#tasks');
        expect(t.window.scrollY).toBe(1024); // 換頁時不把這頁捲回星圖，中樞才記得對的位置
        first.dispose();
        t.go(-1);
        const { aside } = t.mount();
        expect(aside.innerHTML).toContain('muse-1');
        t.go(-1);
        expect([t.window.scrollY, aside.innerHTML.includes('總覽')]).toEqual([200, true]);
    });

    test('往前一頁：詳情再打開', () => {
        const t = tab(), { aside } = t.mount();
        t.pick('muse-1'); t.go(-1); t.go(1);
        expect([t.window.scrollY, aside.innerHTML.includes('muse-1')]).toEqual([1024, true]);
    });
});
