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
    vm.runInContext(read('hub-linkify.js'), sandbox);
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

    // 補件（Mac 2026-12-29）：給 Hank 的文字寫「看板卡 N」沒有 #，兩支辨識都要認。
    test('看板卡 N／看板卡N／看板 N 三種寫法兩支都認，文字照原樣不加 #', () => {
        const { taskRefs } = commanderRefs();
        for (const text of ['看板卡 1338', '看板卡1338', '看板 1338']) {
            expect(taskRefs(text).map(r => text.slice(r.index, r.index + r.length))).toEqual([text]);
            expect(tokenize(text).filter(t => t.type === 'link'))
                .toEqual([expect.objectContaining({ text, href: '#tasks-1338' })]);
        }
    });
    test('連續寫兩個都可點，後接張/件/句/%/小數不算', () => {
        const { taskRefs } = commanderRefs();
        for (const text of ['看板卡 1338、1344', '看板卡 1338/1344', '看板卡 1306／1309 轉等驗收']) {
            expect(taskRefs(text)).toHaveLength(2);
            expect(tokenize(text).filter(t => t.type === 'link')).toHaveLength(2);
        }
        expect(taskRefs('看板卡 1338、1344').map(r => r.id)).toEqual([1338, 1344]);
        expect(tokenize('看板卡 1338/1344').filter(t => t.type === 'link').map(t => t.href))
            .toEqual(['#tasks-1338', '#tasks-1344']);
        for (const text of ['看板卡 24 張', '看板卡 24件', '看板卡 3 句', '看板卡 50%', '看板卡 1.5']) {
            expect(taskRefs(text)).toEqual([]);
            expect(tokenize(text).filter(t => t.type === 'link')).toEqual([]);
        }
    });
    test('今天真實句子：警示標題、值班留言、對話各 5 句兩支都認', () => {
        const { taskRefs } = commanderRefs();
        const cases = [
            // 警示標題（2026-12-29 總站推進／交件通知）
            ['看板卡 1341 改派你寫（muse-9 審、Mac 最後審並合併）', [1341]],
            ['看板卡 990 今天還沒叫到我，備用梗已備', [990]],
            ['看板卡 1340 每日反省交件，22:00 前留言交件', [1340]],
            ['看板卡 564 這輪上架 1 件、待處理 137', [564]],
            ['每日回歸報告返回捲動差0、負責人寫看板卡 N（看板卡 1338）', [1338]],
            // 值班留言（2026-12-29 看板卡 1341 處置留言）
            ['看板卡 1341 由 muse-40 寫、muse-9 審，Mac 最後審並合併', [1341]],
            ['給 Hank 的文字不寫內部指令編號、直接講做了什麼，看板卡寫「看板卡 1341」', [1341]],
            ['細節在看板卡 1337（已結案、留言回 409 terminal_task，故記在本卡）', [1337]],
            ['手上進行中只有本卡（reviewing）、看板卡 564 例行、看板卡 1283 核對', [564, 1283]],
            ['巡檢認得「看板卡 1337」新寫法與看板連結', [1337]],
            // 對話（2026-12-29 看板卡 1340 反省留言）
            ['看板卡 1306／1309 轉等驗收後，我以為判讀通知會送到', [1306, 1309]],
            ['我把第一步說明貼到看板卡 1321，值班在看板卡 1215 看不到', [1321, 1215]],
            ['看板卡 1277 示範影片多次交件自查寫通過、實際被退回', [1277]],
            ['看板卡 1215 第5項改派我時，我回每週用量剩 % 讀不到就停手', [1215]],
            ['引用 muse-20 今日第1項（看板卡 1340），套用在我第1項', [1340]],
        ];
        for (const [text, ids] of cases) {
            expect(taskRefs(text).map(r => r.id)).toEqual(ids);
            expect(tokenize(text).filter(t => t.type === 'link').map(t => t.href))
                .toEqual(ids.map(id => '#tasks-' + id));
        }
    });
    test('Mac 退回兩點：帶 # 不管空格、沒 # 不誤認日期天數，兩支同結果', () => {
        const { taskRefs } = commanderRefs();
        const cases = [
            ['看板#1338', [1338]], ['看板 12/29 更新', []], ['看板 3 天沒動', []],
            ['看板 2026 年', []], ['看板卡 5 個都好了', []], ['看板卡 1338、12:30 交件', [1338]],
            ['看板 #1338', [1338]], ['任務卡 #83', [83]],
        ];
        for (const [text, ids] of cases) {
            expect(taskRefs(text).map(r => r.id)).toEqual(ids);
            expect(tokenize(text).filter(t => t.type === 'link').map(t => t.href))
                .toEqual(ids.map(id => '#tasks-' + id));
        }
        // 兩支共用同一份規則：規則只定義在 hub-linkify.js，兩支都引用 HubBoardRef。
        expect(read('hub-linkify.js')).toContain('window.HubBoardRef = boardRef');
        expect(read('hub-commander.js')).toContain('window.HubBoardRef');
        expect(read('hub-linkify-all.js')).toContain('HubBoardRef');
        expect(read('hub-commander.js')).not.toContain('張件句個天年月日');
        expect(read('hub-linkify-all.js')).not.toContain('張件句個天年月日');
    });
    test('手機可點範圍 44 以上不撐高整行，返回回到原位置', () => {
        expect(read('hub-commander.css')).toMatch(/\.commander-task-ref::after \{[^}]*height: 44px/);
        expect(read('hub-commander.css')).not.toMatch(/\.commander-task-ref \{[^}]*min-height/);
        expect(read('hub.css')).toMatch(/\.hub-link-all\.hub-board-ref::after\{[^}]*height:44px/);
        expect(read('hub.css')).not.toMatch(/\.hub-link-all\.hub-board-ref\{[^}]*min-height/);
        const tasks = read('hub-tasks.js');
        expect(tasks).toContain('openerScroll.scroller.scrollTop=openerScroll.top');
        expect(tasks).toContain('opener.focus({preventScroll:true})');
    });

    // Mac 2026-12-29 退回：連結後面跟著來源字和兩顆複製，一句話被切成好幾行。
    test('看板卡 1338 後面接點、分、日等字也能點；張件句%小數仍不算', () => {
        const { taskRefs } = commanderRefs();
        const cases = [
            ['看板卡 1338 點不開', [1338]], ['看板卡 1338 分兩支', [1338]], ['看板卡 1338 日報', [1338]],
            ['看板卡1338日報', [1338]], ['看板 #1338 點不開', [1338]], ['看板卡 1338、1344 分兩支', [1338, 1344]],
            ['看板卡 1338 張', []], ['看板卡 1338 件', []], ['看板卡 1338句', []], ['看板卡 1338%', []], ['看板卡 1338.5', []],
            ['看板 1338 點', []], ['看板 1338 日', []], ['看板 1338、1344 分', [1338]], ['看板卡 12:30', []], ['看板卡 24 日', []],
            ['看板卡 1338、2026 年', [1338]],
        ];
        for (const [text, ids] of cases) {
            expect([text, taskRefs(text).map(r => r.id)]).toEqual([text, ids]);
            expect([text, tokenize(text).filter(t => t.type === 'link').map(t => t.href)])
                .toEqual([text, ids.map(id => '#tasks-' + id)]);
        }
    });

    // 兩支真的一起跑：任務卡留言裡的連結，各留幾顆複製鈕、有沒有來源字。
    function renderNote(order) {
        class Node2 extends El {
            get parentNode() { return this.parentElement; }
            get nodeValue() { return this.own; }
            get nextSibling() { const c = this.parentElement.children; return c[c.indexOf(this) + 1] || null; }
            getAttribute(k) { return this.attrs[k] ?? this[k] ?? null; }
            hasAttribute(k) { return k in this.attrs; }
            closest() { return null; }
            get textContent() { return super.textContent; }
            set textContent(v) { super.textContent = v; }
            appendChild(x) { return this.insertBefore(x, null); }
            insertBefore(x, ref) {
                const items = x.tagName === '#FRAG' ? [...x.children] : [x];
                items.forEach(i => { i.remove(); i.parentElement = this; });
                const at = ref ? this.children.indexOf(ref) : this.children.length;
                this.children.splice(at, 0, ...items); return x;
            }
            after(x) { this.parentElement.insertBefore(x, this.nextSibling); }
            replaceChild(x, old) { this.insertBefore(x, old); old.remove(); }
            querySelectorAll(sel) {
                return sel.includes('a[href]') ? this.all().filter(e => e.tagName === 'A'
                    && !(sel.includes(':not([data-hub293])') && e.dataset.hub293)) : [];
            }
        }
        const body = new Node2('body');
        const document = { body, documentElement: body, readyState: 'loading', addEventListener() {},
            createElement: t => new Node2(t), createTextNode: t => new Node2('#text', t), createDocumentFragment: () => new Node2('#frag'),
            getElementById: () => null, querySelectorAll: s => body.querySelectorAll(s), querySelector: () => null,
            createTreeWalker: root => { const list = root.all().filter(e => e.tagName === '#TEXT' && !['A', 'BUTTON'].includes(e.parentElement.tagName));
                let i = -1; return { currentNode: null, nextNode() { this.currentNode = list[++i]; return !!this.currentNode; } }; } };
        const store = { getItem: () => null, setItem() {}, removeItem() {} };
        const ready = [];
        document.addEventListener = (type, fn) => { if (type === 'DOMContentLoaded') ready.push(fn); };
        const sandbox = { document, URL, navigator: {}, location: { href: 'https://hub.test/AiHankApps/hub/' }, localStorage: store, sessionStorage: store,
            setTimeout() {}, clearTimeout() {}, MutationObserver: class { observe() {} }, addEventListener() {}, fetch: async () => ({}) };
        sandbox.window = sandbox;
        vm.createContext(sandbox);
        for (const f of ['hub-linkify.js', 'hub-linkify-all.js', 'hub-ux293.js']) vm.runInContext(read(f), sandbox);
        const p = new Node2('p'); body.appendChild(p);
        sandbox.HubLinkify.linkify(p, '見看板卡 1338、1344 分兩支，看板 1306 也是；舊寫法看板 #1277；網址 https://example.com/a 照舊');
        const all = () => ready[0](), ux = () => sandbox.Hub293.enhanceLinks(document);
        if (order === 'all先') { all(); ux(); } else { ux(); all(); ux(); }
        const after = {};
        let current = null;
        for (const e of p.children) {
            if (e.tagName === 'A') { current = e.textContent; after[current] = { copy: 0, meta: 0 }; }
            else if (e.tagName === 'BUTTON') after[current].copy++;
            else if (e.classList.contains('hub293-linkmeta')) after[current].meta++;
        }
        return after;
    }
    test.each(['all先', 'ux先'])('任務卡留言：看板卡 N 只有連結；看板 #N 與網址只有一顆複製（%s）', order => {
        const seen = renderNote(order);
        for (const plain of ['看板卡 1338', '1344', '看板 1306']) expect([plain, seen[plain]]).toEqual([plain, { copy: 0, meta: 0 }]);
        for (const kept of ['看板 #1277', 'https://example.com/a']) expect([kept, seen[kept]]).toEqual([kept, { copy: 1, meta: 1 }]);
    });
    test('看板卡 N 一律看得出能點；回歸報告只認文字、不多出複製鈕', () => {
        expect(read('hub.css')).toMatch(/\.hub-board-plain\{[^}]*white-space:nowrap[^}]*text-decoration:underline/);
        const all = read('hub-linkify-all.js');
        expect(all).toContain('if (gap) scan(gap, true);');
        expect(all).toContain('if (!textOnly) addNativeCopy(root);');
    });
});
