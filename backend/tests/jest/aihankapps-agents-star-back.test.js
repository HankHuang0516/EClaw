/**
 * 從星圖、右上角電池、任務點開詳情後，瀏覽器返回先回到原本點的地方，再返回才離開（12/25 1280 寬實測：以前直接離開這頁）。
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
    let star, tasks = [];
    window.HubUniverse = { legendHtml: () => '', mount: (_canvas, opts) => { star = opts; return () => {}; } };
    vm.runInNewContext(src, { window });
    function mount(el = element()) {
        const aside = el.querySelector('.ag-detail');
        aside.getBoundingClientRect = () => ({ top: 1100 - window.scrollY });
        aside.scrollIntoView = () => { window.scrollY = 1024; };
        aside.querySelector = s => (s === '.ag-dh' ? aside : null);
        el.querySelector('.ag-uni').scrollIntoView = () => { window.scrollY = 100; };
        const dispose = window.HubAgents.mount(el, { data: { snapshot, tasks: { visible: true, items: tasks }, holder: null } });
        const press = kind => { const button = { getAttribute: k => (k === 'data-ag' ? kind : ''), classList: { contains: () => false } };
            el.on.click.forEach(run => run({ target: { closest: s => (s === '[data-ag]' ? button : null) } })); };
        // 真的按畫面上的一個東西：哪一種、在明細裡還是下面任務流、現在離畫面上緣多遠
        const tap = (cls, kind, v, at, inside) => { aside.contains = () => !!inside;
            const button = { getAttribute: k => (k === 'data-ag' ? kind : v), classList: { contains: c => c === cls }, getBoundingClientRect: () => ({ top: at - window.scrollY }) };
            el.on.click.forEach(run => run({ target: { closest: s => (s === '[data-ag]' ? button : null) } })); };
        const put = (selector, at) => { el.querySelector(selector).getBoundingClientRect = () => ({ top: at - window.scrollY, width: 300, height: 90 }); };
        return { el, aside, dispose, press, tap, put };
    }
    return { window, entries, go, link, mount, pick: id => star.onPick(id), battery: () => star.onBattery(), give: list => { tasks = list; }, listeners: () => (on.popstate || new Set()).size };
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

describe('任務和右上角電池點開的詳情', () => {
    const list = ['11', '12', '13'].map(id => ({ id, title: '題目' + id, status: 'claimed', claimedBy: 'muse-1', updatedAt: Date.UTC(2026, 11, 25), events: [] }));
    const FLOW = '.ag-tflow .ag-trow[data-v="12"]', OVERVIEW = '.ag-detail .ag-trow[data-v="12"]';

    test('總覽和任務流列著同一張任務：點哪一邊的，返回就回到哪一邊那一列', () => {
        const t = tab(); t.give(list);
        const { aside, tap, put } = t.mount();
        put('.ag-trow[data-v="12"]', 1300); put(OVERVIEW, 1300); put(FLOW, 3000);
        t.window.scrollY = 2700; tap('ag-trow', 'task', '12', 3000);
        expect([aside.innerHTML.includes('題目12'), t.window.scrollY < 1200]).toEqual([true, true]);
        t.go(-1);
        expect([t.window.scrollY, aside.innerHTML.includes('總覽')]).toEqual([2700, true]);
        t.window.scrollY = 1000; tap('ag-trow', 'task', '12', 1300, true); t.window.scrollY = 1050; t.go(-1);
        expect(t.window.scrollY).toBe(1000);
        expect(t.go(-1)).toBe('left');
    });

    test('明細裡的「返回」等於返回鍵；中途整頁重讀、上面多了幾列，還是回到那一列', () => {
        const t = tab(); t.give(list);
        const first = t.mount();
        first.put(FLOW, 3000); t.window.scrollY = 2700; first.tap('ag-trow', 'task', '12', 3000);
        first.dispose();
        const { aside, tap, put } = t.mount(first.el);
        expect(aside.innerHTML).toContain('題目12');
        put(FLOW, 3200);
        tap('ag-rel', 'back', null, 1400, true);
        expect([t.window.scrollY, aside.innerHTML.includes('總覽')]).toEqual([2900, true]);
        expect(t.go(-1)).toBe('left');
    });

    test('從一個人手上的清單點進任務：返回先回清單，再返回才回到原本的地方', () => {
        const t = tab(); t.give(list);
        const { aside, tap, put } = t.mount();
        put('.ag-tmore[data-v="muse-1"]', 500); put(OVERVIEW, 1500);
        t.window.scrollY = 90; tap('ag-tmore', 'taskmore', 'muse-1', 500);
        expect(aside.innerHTML).toContain('手上的任務');
        t.window.scrollY = 1100; tap('ag-trow', 'task', '12', 1500, true);
        t.go(-1);
        expect([t.window.scrollY, aside.innerHTML.includes('手上的任務')]).toEqual([1100, true]);
        t.go(-1);
        expect([t.window.scrollY, aside.innerHTML.includes('總覽')]).toEqual([90, true]);
        expect(t.go(-1)).toBe('left');
    });

    test('放不下的清單開著時整頁重讀：清單列數不變', () => {
        const t = tab(); t.give(Array.from({ length: 30 }, (_, i) => ({ ...list[0], id: String(100 + i) })));
        // 星圖小到每張都放不下，全部收進「還有 N 張」；每次重讀都是全新的畫面
        const crowded = () => { const el = element(), over = el.querySelector('.ag-toverflow');
            el.querySelector('.ag-stage').getBoundingClientRect = () => ({ top: 0, left: 0, width: 40, height: 40, right: 40, bottom: 40 });
            over.classList.contains = c => c === 'ag-tmore' || c === 'ag-toverflow'; el.querySelectorAll = s => (s === '.ag-tmore' ? [over] : []);
            return t.mount(el); };
        const rows = aside => (aside.innerHTML.match(/class="ag-trow /g) || []).length;
        const first = crowded(); first.tap('ag-tmore', 'taskmore', 'overflow', 300);
        const before = rows(first.aside);
        expect(before).toBeGreaterThan(5);
        first.dispose();
        const { aside } = crowded();
        expect([aside.innerHTML.includes('還有這些任務'), rows(aside)]).toEqual([true, before]);
    });

    test('放不下的徽章：公開頁編號是遮掉的，只寫「還有 N 張」，張數跟點開的清單一樣；中樞照舊寫編號', () => {
        const badge = ids => {
            const t = tab(); t.give(ids.map((id, i) => ({ ...list[0], id, status: i ? 'claimed' : 'awaiting_acceptance' })));
            const el = element(), over = el.querySelector('.ag-toverflow');
            el.querySelector('.ag-stage').getBoundingClientRect = () => ({ top: 0, left: 0, width: 40, height: 40, right: 40, bottom: 40 });
            over.classList.contains = c => c === 'ag-tmore' || c === 'ag-toverflow'; el.querySelectorAll = s => (s === '.ag-tmore' ? [over] : []);
            const { aside, tap } = t.mount(el); tap('ag-tmore', 'taskmore', 'overflow', 300);
            return [over.textContent, (aside.innerHTML.match(/class="ag-trow /g) || []).length];
        };
        expect(badge(['•••', '••◦', '••·', '••∙'])).toEqual(['還有 4 張', 4]);
        expect(badge(['101', '102', '103', '104'])).toEqual(['#101 +3', 4]);
    });
    test('「還有 N 張」換行時靠左，跟下一行留 8px', () => {
        const css = require('fs').readFileSync(require('path').join(__dirname, '../../public/AiHankApps/shared/agents-constellation.css'), 'utf8');
        expect(css).toMatch(/\.ag-tsummary\{display:inline-block;margin:0 8px 8px 0;/);
        expect(css).toMatch(/\.ag-toverflow\.is-out\{[^}]*margin:0 0 8px;/);
    });

    test('「返回」連按兩下只退一步，不會多退到別頁', () => {
        const t = tab(); t.give(list);
        const { tap, put } = t.mount(), waiting = [];
        put(FLOW, 3000); t.window.scrollY = 2700; tap('ag-trow', 'task', '12', 3000);
        t.window.history.back = () => waiting.push(1); // 真的瀏覽器過一下才退
        tap('ag-rel', 'back', null, 1400, true); tap('ag-rel', 'back', null, 1400, true);
        expect(waiting).toHaveLength(1);
        t.go(-1);
        expect(t.window.scrollY).toBe(2700);
    });

    test('右上角電池：明細在畫面外就捲過去，返回回到原處；再按一次照樣看得到', () => {
        const t = tab(), { aside, tap, put } = t.mount();
        put('.ag-batt', 200);
        tap('ag-batt', 'battery', null, 200);
        expect([t.window.scrollY, aside.innerHTML.includes('總電量')]).toEqual([1036, true]);
        t.window.scrollY = 0; tap('ag-batt', 'battery', null, 200);
        expect([t.window.scrollY, aside.innerHTML.includes('總電量'), t.entries.length]).toEqual([1036, true, 2]);
        t.go(-1);
        expect([t.window.scrollY, aside.innerHTML.includes('總覽')]).toEqual([0, true]);
    });
});
