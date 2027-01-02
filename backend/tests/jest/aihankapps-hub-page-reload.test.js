/**
 * 中樞改版之後，開著的頁面什麼時候自己重新整理。
 *   1. 頁面自己是哪一版：伺服器送 index.html 時寫在 <meta name="hub-page-version">，不是「第一次問到的伺服器版本」。
 *      所以改版時停在別的分頁、之後才點「任務看板」，也看得出自己是舊的。
 *   2. 同一個目標版本 10 分鐘內只重新整理一次：新舊伺服器交替時不會連續重來。
 *   3. 重新整理會弄丟東西的時候先等著，下一輪再試；背景重畫也一樣要等照片、引用、修改和送出中。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const HUB_DIR = path.join(__dirname, '..', '..', 'aihankapps-hub');
const EPOCH = 1797687600000;

class El {
    constructor(tag) {
        this.tagName = tag.toUpperCase(); this.children = []; this.listeners = {}; this.attrs = {};
        this.className = ''; this._text = ''; this.hidden = false; this.value = ''; this.style = {}; this.isContentEditable = false;
        this.classList = { add() {}, remove() {} };
    }
    set textContent(value) { this._text = value; this.children = []; }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    append(...kids) { this.children.push(...kids); }
    prepend(kid) { this.children.unshift(kid); }
    replaceChildren(...kids) { this.children = kids; }
    setAttribute(name, value) { this.attrs[name] = value; }
    getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    click() { return Promise.all((this.listeners.click || []).map(fn => fn({}))); }
    remove() {}
    focus() {}
    findText(text) {
        if (this.textContent === text) return this;
        for (const kid of this.children) { const hit = kid.findText && kid.findText(text); if (hit) return hit; }
        return null;
    }
    find(cls) {
        if (this.className.split(' ').includes(cls)) return this;
        for (const kid of this.children) { const hit = kid.find && kid.find(cls); if (hit) return hit; }
        return null;
    }
}

// 一個瀏覽器分頁。重新整理之後 sessionStorage 還在，頁面程式和畫面全部重來。
function browserTab() {
    const tab = { server: 'v1', store: new Map(), reloads: 0, clock: EPOCH };
    // pageVersion＝這次拿到的 index.html 是哪一版寫的；null＝沒有寫（伺服器沒填）。
    tab.load = (pageVersion, options = {}) => {
        const page = { dialog: null, active: null, frame: null, sendChat: null, listeners: {} };
        const meta = new El('meta');
        meta.setAttribute('content', pageVersion || '');
        let pollFn = null;
        class FakeDate extends Date {
            constructor(...args) { if (args.length) super(...args); else super(tab.clock); }
            static now() { return tab.clock; }
        }
        const quoted = { id: 1, seq: 1, author: 'muse-5', body: '一則訊息', createdAt: EPOCH, edited: false, editedAt: null, versions: 1, seen: false, image: null, quote: null };
        const fetch = async (url, init) => {
            const ok = body => ({ ok: true, status: 200, json: async () => ({ success: true, ...body }) });
            if (url.includes('/commander/chat') && init && init.method === 'POST') return page.sendChat();
            if (url.includes('/commander/chat')) return ok({ holder: 'muse-5', me: 'hank', seq: 1, messages: [quoted], appVersion: tab.server });
            if (url.includes('/commander/app-version')) { if (tab.versionFail) throw new Error('offline'); return ok({ appVersion: tab.server }); }
            if (url.includes('/commander/hourly')) return ok({ holder: 'muse-5', me: 'hank', report: null });
            if (url.endsWith('/seat')) return ok({ seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null, commandsEnabled: false, history: [], staleQueued: 0 } });
            return ok({ commands: [] });
        };
        const sandbox = {
            document: { createElement: tag => new El(tag), visibilityState: 'visible', removeEventListener() {},
                addEventListener: (type, fn) => { (page.listeners[type] ||= []).push(fn); },
                get activeElement() { return page.active; },
                querySelector: selector => (selector === 'meta[name="hub-page-version"]' ? meta
                    : selector === 'dialog[open]' ? page.dialog : selector === '#hub-split-pane' ? page.frame : null) },
            window: { addEventListener: (type, fn) => { (page.winListeners ||= {})[type] = [...((page.winListeners || {})[type] || []), fn]; }, innerWidth: 390, confirm: () => true, location: { search: options.search || '', reload: () => { tab.reloads++; } },
                setInterval: fn => { pollFn = fn; return 1; }, clearInterval: () => {},
                // 照片一直停在「處理中」，除非測試給了解圖的結果
                createImageBitmap: () => options.photo === 'broken' ? Promise.reject(new Error('bad')) : new Promise(() => {}),
                FileReader: class { readAsDataURL() { this.onerror(); } } },
            sessionStorage: { getItem: k => tab.store.get(k) ?? null, get length() { return tab.store.size; }, key: i => [...tab.store.keys()][i] ?? null,
                setItem: (k, v) => { if (options.noStorage) throw new Error('blocked'); tab.store.set(k, v); }, removeItem: k => tab.store.delete(k) },
            fetch, console, Intl, Date: FakeDate, Blob, URLSearchParams, setInterval: () => 1, clearInterval: () => {},
        };
        for (const file of ['hub-drafts.js', 'hub-photo.js', 'hub-linkify.js', 'hub-commander.js']) {
            vm.runInNewContext(fs.readFileSync(path.join(HUB_DIR, file), 'utf8'), sandbox);
        }
        page.window = sandbox.window;
        page.use = type => page.listeners[type].forEach(fn => fn({}));
        page.flush = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };
        // 點「任務看板」／切到別的分頁
        page.openBoard = async () => { page.root = new El('div'); page.leave = sandbox.window.HubCommander.mount(page.root); await page.flush(); };
        page.tick = async (times = 1) => { for (let i = 0; i < times; i++) { tab.clock += 10000; pollFn(); await page.flush(); } };
        page.input = () => page.root.find('commander-chat-form').children.find(c => c.tagName === 'TEXTAREA') || page.root.find('commander-chat-input');
        return page;
    };
    return tab;
}

describe('頁面知道自己是哪一版', () => {
    test('停在別的分頁時中樞改版，之後才點任務看板：看得出自己是舊的，重新整理一次', async () => {
        const tab = browserTab();
        const page = tab.load('v1'); // 停在總覽，任務看板還沒掛上去
        tab.server = 'v2';
        await page.openBoard();
        expect(tab.reloads).toBe(1);
        const fresh = tab.load('v2');
        await fresh.openBoard();
        await fresh.tick(30);
        expect(tab.reloads).toBe(1);
    });

    test('看板開過、切走，改版後再切回來：一樣會重新整理', async () => {
        const tab = browserTab();
        const page = tab.load('v1');
        await page.openBoard();
        page.leave();
        tab.server = 'v2';
        await page.openBoard();
        expect(tab.reloads).toBe(1);
    });

    test('index.html 沒寫版本：照舊用第一次問到的，而且切走再切回來不會忘記', async () => {
        const tab = browserTab();
        const page = tab.load(null);
        await page.openBoard();
        await page.tick();
        expect(tab.reloads).toBe(0);
        page.leave();
        tab.server = 'v2';
        await page.openBoard();
        expect(tab.reloads).toBe(1);
    });
});

describe('同一個目標版本不會連續重新整理', () => {
    test('新舊伺服器交替：頁面一直拿到舊版、一直問到新版，10 分鐘內只重來一次，之後再試', async () => {
        const tab = browserTab();
        tab.server = 'v2';
        await tab.load('v1').openBoard();
        expect(tab.reloads).toBe(1);
        const again = tab.load('v1'); // 重新整理剛好又落在舊伺服器
        await again.openBoard();
        await again.tick(30); // 5 分鐘
        expect(tab.reloads).toBe(1);
        await again.tick(31); // 滿 10 分鐘：不會永遠停在舊版
        expect(tab.reloads).toBeGreaterThanOrEqual(2);
    });

    test('新版頁面問到還沒關掉的舊伺服器：兩邊來回也各只重來一次', async () => {
        const tab = browserTab();
        for (let i = 0; i < 10; i++) {
            tab.server = i % 2 ? 'v1' : 'v2';
            const page = tab.load(i % 2 ? 'v2' : 'v1');
            await page.openBoard();
        }
        expect(tab.reloads).toBe(2); // v2 一次、v1 一次
    });

    test('左頁和雙頁面的右頁各算各的；分頁不給存東西時不自己重新整理，免得停不下來', async () => {
        const tab = browserTab();
        tab.server = 'v2';
        await tab.load('v1', { search: '?hubPane=split' }).openBoard();
        expect(tab.reloads).toBe(1);
        await tab.load('v1').openBoard();
        expect(tab.reloads).toBe(2);
        const blocked = browserTab();
        blocked.server = 'v2';
        await blocked.load('v1', { noStorage: true }).openBoard();
        expect(blocked.reloads).toBe(0);
    });
});

describe('重新整理會弄丟東西的時候先等著，好了再重新整理', () => {
    async function stalePage(options) {
        const tab = browserTab();
        const page = tab.load('v1', options);
        await page.openBoard();
        return { tab, page };
    }

    test.each([['處理中', {}], ['處理失敗', { photo: 'broken' }]])('對話選了照片（%s）、沒打字', async (_name, options) => {
        const { tab, page } = await stalePage(options);
        const picker = page.root.find('hub-photo-input');
        picker.files = [{ name: 'a.jpg', type: 'image/jpeg' }];
        picker.listeners.change.forEach(fn => fn());
        await page.flush();
        tab.server = 'v2';
        await page.tick(3);
        expect(tab.reloads).toBe(0);
        expect(page.root.find('hub-photo-item')).not.toBeNull();
        await page.root.find('hub-photo-remove').click();
        await page.tick();
        expect(tab.reloads).toBe(1);
    });

    test('新增任務的視窗關掉了、裡面選的照片還留著', async () => {
        const { tab, page } = await stalePage();
        let photos = true;
        page.window.HubTasks = { hasPhotos: () => photos };
        tab.server = 'v2';
        await page.tick(3);
        expect(tab.reloads).toBe(0);
        photos = false;
        await page.tick();
        expect(tab.reloads).toBe(1);
    });

    test('正在引用一則訊息', async () => {
        const { tab, page } = await stalePage();
        await page.root.find('commander-chat-menubtn').click();
        await page.root.findText('引用訊息').click();
        tab.server = 'v2';
        await page.tick(3);
        expect(tab.reloads).toBe(0);
        await page.root.find('commander-chat-quote-cancel').click();
        await page.tick();
        expect(tab.reloads).toBe(1);
    });

    test('訊息送出中', async () => {
        const { tab, page } = await stalePage();
        let answer;
        page.sendChat = () => new Promise(resolve => { answer = resolve; });
        page.input().value = '送出去';
        const sending = page.root.find('commander-chat-send').click();
        page.input().value = ''; // 就算對話框是空的，也要等這一則有結果
        tab.server = 'v2';
        await page.tick(3);
        expect(tab.reloads).toBe(0);
        answer({ ok: true, status: 200, json: async () => ({ success: true, message: { id: 2, seq: 2, author: 'hank', body: '送出去', createdAt: EPOCH } }) });
        await sending;
        await page.tick();
        expect(tab.reloads).toBe(1);
    });

    test('有視窗開著（新增任務、任務卡）', async () => {
        const { tab, page } = await stalePage();
        page.dialog = new El('dialog');
        tab.server = 'v2';
        await page.tick(3);
        expect(tab.reloads).toBe(0);
        page.dialog = null;
        await page.tick();
        expect(tab.reloads).toBe(1);
    });

    const field = tag => { const el = new El(tag); if (tag === 'div') el.isContentEditable = true; return el; };

    test.each([['input', 'keydown'], ['textarea', 'input'], ['select', 'pointerdown'], ['div', 'keydown']])('游標在空的輸入框或選單（%s）：5 分鐘內用過就等，之後不再等', async (tag, use) => {
        const { tab, page } = await stalePage();
        page.active = field(tag);
        if (tag === 'select') page.active.value = 'all'; // 選單一定有值，不算打了字
        page.use(use);
        tab.server = 'v2';
        await page.tick(29);
        expect(tab.reloads).toBe(0);
        await page.tick();
        expect(tab.reloads).toBe(1);
    });

    test.each(['input', 'textarea', 'div'])('游標在有字的輸入框（%s）：一直等，離開才重新整理', async tag => {
        const { tab, page } = await stalePage();
        page.active = field(tag);
        if (tag === 'div') page.active.textContent = '打到一半'; else page.active.value = '打到一半';
        tab.server = 'v2';
        await page.tick(60);
        expect(tab.reloads).toBe(0);
        page.active = new El('button'); // 停在按鈕上不算
        await page.tick();
        expect(tab.reloads).toBe(1);
    });

    test('警示頁有還沒送出的回覆', async () => {
        const { tab, page } = await stalePage();
        let unsent = true;
        page.window.HubApp = { hasUnsentReplies: () => unsent };
        tab.server = 'v2';
        await page.tick(60);
        expect(tab.reloads).toBe(0);
        unsent = false;
        await page.tick();
        expect(tab.reloads).toBe(1);
    });

    test('雙頁面：右頁正在填東西，左頁也先等', async () => {
        const { tab, page } = await stalePage();
        let busy = true;
        page.frame = { contentWindow: { HubCommander: { busy: () => busy } } };
        tab.server = 'v2';
        await page.tick(3);
        expect(tab.reloads).toBe(0);
        busy = false;
        await page.tick();
        expect(tab.reloads).toBe(1);
    });
});

describe('沒改版的時候，背景重畫也不可以弄丟照片', () => {
    const app = fs.readFileSync(path.join(HUB_DIR, 'hub-app.js'), 'utf8');
    // hub-app.js 判斷「現在可不可以在背景重畫」的那幾行，接上真的對話區
    function mayRedraw(page) {
        const lines = app.slice(app.indexOf('  const isTyping = () =>'), app.indexOf('  const alertSig = '));
        return vm.runInNewContext(`(() => { ${lines}\n return canRedrawInBackground(false); })()`,
            { window: page.window, document: { activeElement: null }, $: () => null, idle: () => true, filmPlaying: () => film.playing });
    }

    const film = { playing: false };
    test('警示裡的影片播放中：不重畫；停下來恢復重畫（看板 #1333）', () => {
        const page = browserTab().load('v1');
        film.playing = true;
        expect(mayRedraw(page)).toBe(false);
        film.playing = false;
        expect(mayRedraw(page)).toBe(true);
    });

    test('選好照片放著：不重畫；移除後恢復重畫', async () => {
        const page = browserTab().load('v1');
        await page.openBoard();
        expect(mayRedraw(page)).toBe(true);
        const picker = page.root.find('hub-photo-input');
        picker.files = [{ name: 'a.jpg', type: 'image/jpeg' }];
        picker.listeners.change.forEach(fn => fn());
        await page.flush();
        expect(mayRedraw(page)).toBe(false);
        await page.root.find('hub-photo-remove').click();
        expect(mayRedraw(page)).toBe(true);
    });

    test('正在引用：不重畫。只是對話框有字：照舊重畫（字會自己填回去）', async () => {
        const page = browserTab().load('v1');
        await page.openBoard();
        await page.root.find('commander-chat-menubtn').click();
        await page.root.findText('引用訊息').click();
        expect(mayRedraw(page)).toBe(false);
        await page.root.find('commander-chat-quote-cancel').click();
        page.input().value = '打到一半';
        expect(mayRedraw(page)).toBe(true);
    });
});

describe('看板卡 1636：不在看板頁也會自己更新', () => {
    test('停在總覽（對話沒掛上）改版：回前景 pageshow 就重新整理，不用點看板', async () => {
        const tab = browserTab();
        const page = tab.load('v1');
        await page.flush();
        expect(tab.reloads).toBe(0);
        tab.server = 'v2';
        (page.winListeners.pageshow || []).forEach(fn => fn({}));
        await page.flush();
        expect(tab.reloads).toBe(1);
    });
    test('同版號不重載；檢查失敗不重載、照常可用', async () => {
        const tab = browserTab();
        const page = tab.load('v1');
        await page.flush();
        (page.winListeners.pageshow || []).forEach(fn => fn({}));
        await page.flush();
        expect(tab.reloads).toBe(0);
        tab.server = 'v2'; tab.versionFail = true;
        (page.winListeners.pageshow || []).forEach(fn => fn({}));
        await page.flush();
        expect(tab.reloads).toBe(0);
    });
    test('有未送出輸入（游標在有字的框）先不重載，好了下一輪再重載', async () => {
        const tab = browserTab();
        const page = tab.load('v1');
        await page.flush();
        tab.server = 'v2';
        page.active = { tagName: 'TEXTAREA', value: '打到一半', isContentEditable: false };
        (page.winListeners.pageshow || []).forEach(fn => fn({}));
        await page.flush();
        expect(tab.reloads).toBe(0);
        page.active = null;
        (page.winListeners.pageshow || []).forEach(fn => fn({}));
        await page.flush();
        expect(tab.reloads).toBe(1);
    });
});
