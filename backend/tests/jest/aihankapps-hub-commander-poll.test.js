/**
 * 「在職總指揮每小時任務回報」多久問一次伺服器、暫時讀不到時畫面怎麼顯示。
 *
 * 這一塊在任務看板上方，內容一小時才換一次，以前卻跟對話一樣每 10 秒問一次；
 * 剛好碰到伺服器換版或限流那幾秒，畫面就整塊換成「讀取失敗」。這裡守住：
 *   1. 對話照舊每 10 秒問一次；每小時回報掛上去問一次、之後大約每 60 秒一次。
 *      還沒讀到過之前（例如第一次問卡住不回）跟以前一樣每 10 秒再問。
 *   2. 暫時性的失敗（沒連上、429、502、503、504）：已經有上一份回報就繼續顯示，
 *      下一個 10 秒再問，連續讀不到滿 3 分鐘才寫「讀取失敗」；
 *      手上一份都沒有、連續 3 次都失敗就寫「讀取失敗」。
 *   3. 其他失敗（例如 403）跟以前一樣馬上寫「讀取失敗」。
 *   4. 從背景回到畫面：離上次問超過 60 秒才問每小時回報。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const HUB_DIR = path.join(__dirname, '..', '..', 'aihankapps-hub');
const EPOCH = 1797687600000;
const MINUTE = 60 * 1000;
const FAILED = '每小時回報讀取失敗';
const failedLine = reason => '每小時回報讀取失敗（' + reason + '），請重新整理；不是尚無回報';

class El {
    constructor(tag) {
        this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
        this.className = ''; this._text = ''; this.hidden = false; this.value = ''; this.style = {};
    }
    set textContent(value) { this._text = value; this.children = []; }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    append(...kids) { this.children.push(...kids); }
    prepend(kid) { this.children.unshift(kid); }
    replaceChildren(...kids) { this.children = kids; }
    setAttribute(name, value) { this.attrs[name] = value; }
    getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    remove() {}
    focus() {}
    find(cls) {
        if (this.className.split(' ').includes(cls)) return this;
        for (const kid of this.children) { const hit = kid.find && kid.find(cls); if (hit) return hit; }
        return null;
    }
}

const report = (at, line) => ({ id: 7, author: 'muse-5', seq: 7, createdAt: at, updatedAt: at,
    body: '【每小時回報】｜在職總指揮：muse-5\nHank 交代事項：\n- ' + line + '\n要問 Hank：無' });

// 載入真正的頁面程式；時間是假的（每按一次 tick 往前 10 秒），10 秒那個定時動作抓出來自己呼叫。
// hourly 是「下一次問每小時回報時伺服器怎麼回」：{ report }＝200、{ status }＝那個狀態碼、'offline'＝沒連上、'stuck'＝一直不回。
function start(firstHourly) {
    const clock = { now: EPOCH };
    class FakeDate extends Date {
        constructor(...args) { if (args.length) super(...args); else super(clock.now); }
        static now() { return clock.now; }
    }
    const h = { hourly: firstHourly, asked: { hourly: 0, chat: 0 }, pollMs: null };
    let pollFn = null;
    const docListeners = {};
    const fetch = async url => {
        if (url.includes('/commander/hourly')) {
            h.asked.hourly++;
            const reply = h.hourly;
            if (reply === 'offline') throw new TypeError('Failed to fetch');
            if (reply === 'stuck') return new Promise(() => {});
            if (reply.status) {
                // 換版、限流時回來的通常不是 JSON
                return { ok: false, status: reply.status, json: async () => { throw new SyntaxError('not json'); } };
            }
            return { ok: true, status: 200,
                json: async () => ({ success: true, holder: 'muse-5', me: 'hank', report: reply.report || null }) };
        }
        if (url.includes('/commander/chat')) {
            h.asked.chat++;
            return { ok: true, status: 200,
                json: async () => ({ success: true, holder: 'muse-5', me: 'hank', seq: 1, messages: [] }) };
        }
        return { ok: true, status: 200, json: async () => (url.endsWith('/seat')
            ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                commandsEnabled: false, history: [], staleQueued: 0 } }
            : { success: true, commands: [] }) };
    };
    const store = new Map();
    const document = { createElement: tag => new El(tag), visibilityState: 'visible',
        addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); }, removeEventListener() {} };
    const sandbox = { document,
        window: { innerWidth: 390, confirm: () => true, location: { reload() {} },
            setInterval: (fn, ms) => { pollFn = fn; h.pollMs = ms; return 1; }, clearInterval: () => {} },
        sessionStorage: { getItem: k => store.get(k) ?? null, get length() { return store.size; },
            key: i => [...store.keys()][i] ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
        fetch, console, Intl, Date: FakeDate, setInterval: () => 1, clearInterval: () => {} };
    for (const file of ['hub-drafts.js', 'hub-photo.js', 'hub-linkify.js', 'hub-commander.js']) {
        vm.runInNewContext(fs.readFileSync(path.join(HUB_DIR, file), 'utf8'), sandbox);
    }
    const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };
    const root = new El('div');
    h.mount = async () => { sandbox.window.HubCommander.mount(root); await flush(); };
    // 10 秒過去、定時動作跑一次
    h.tick = async (times = 1) => {
        for (let i = 0; i < times; i++) { clock.now += 10 * 1000; pollFn(); await flush(); }
    };
    h.hide = () => { document.visibilityState = 'hidden'; };
    h.show = async () => {
        document.visibilityState = 'visible';
        (docListeners.visibilitychange || []).forEach(fn => fn());
        await flush();
    };
    h.text = () => root.find('commander-hourly').textContent;
    return h;
}

describe('每小時回報：多久問一次', () => {
    test('開著 5 分鐘：對話照舊問 31 次，每小時回報最多 6 次（以前 31 次）', async () => {
        const h = start({ report: report(EPOCH - 5 * MINUTE, '事項甲進行中。') });
        await h.mount();
        expect(h.asked).toEqual({ hourly: 1, chat: 1 }); // 掛上去各問一次
        expect(h.pollMs).toBe(10000); // 對話的 10 秒不變
        expect(h.text()).toContain('事項甲進行中');
        await h.tick(30);
        expect(h.asked.chat).toBe(31);
        expect(h.asked.hourly).toBeLessThanOrEqual(6);
        expect(h.asked.hourly).toBeGreaterThanOrEqual(5); // 不是乾脆不問
    });

    test('值班寫了新的一份：一分鐘內畫面換成新的', async () => {
        const h = start({ report: report(EPOCH - 5 * MINUTE, '事項甲進行中。') });
        await h.mount();
        h.hourly = { report: report(EPOCH + 5 * 1000, '事項乙已完成。') };
        await h.tick(6);
        expect(h.text()).toContain('事項乙已完成');
        expect(h.text()).not.toContain('事項甲進行中');
    });

    test('第一次問卡住不回：不用等一分鐘，10 秒後再問，讀到之後才回到一分鐘一次', async () => {
        const h = start('stuck');
        await h.mount();
        expect(h.asked.hourly).toBe(1);
        expect(h.text()).toContain('正在讀取每小時回報…');
        await h.tick(); // 還是卡住
        expect(h.asked.hourly).toBe(2);
        h.hourly = { report: report(EPOCH - 5 * MINUTE, '事項甲進行中。') };
        await h.tick();
        expect(h.asked.hourly).toBe(3);
        expect(h.text()).toContain('事項甲進行中');
        await h.tick(5);
        expect(h.asked.hourly).toBe(3);
        await h.tick();
        expect(h.asked.hourly).toBe(4);
    });

    test('「已超過 1 小時」的標示照舊跟著時間走，不用重新問伺服器', async () => {
        const h = start({ report: report(EPOCH - 59 * MINUTE - 30 * 1000, '事項甲進行中。') });
        await h.mount();
        expect(h.text()).not.toContain('已超過 1 小時');
        await h.tick(4); // 40 秒後滿一小時
        expect(h.asked.hourly).toBe(1);
        expect(h.text()).toContain('已超過 1 小時未更新');
        expect(h.text()).toContain('事項甲進行中');
    });

    test('畫面在背景時不問；回到畫面時離上次超過 60 秒才問每小時回報', async () => {
        const h = start({ report: report(EPOCH - 5 * MINUTE, '事項甲進行中。') });
        await h.mount();
        h.hide();
        await h.tick(3); // 背景 30 秒：什麼都不問
        expect(h.asked).toEqual({ hourly: 1, chat: 1 });
        await h.show(); // 離上次才 30 秒：只問對話
        expect(h.asked).toEqual({ hourly: 1, chat: 2 });
        h.hide();
        await h.tick(4); // 再 40 秒，離上次問每小時回報 70 秒
        expect(h.asked).toEqual({ hourly: 1, chat: 2 });
        await h.show();
        expect(h.asked).toEqual({ hourly: 2, chat: 3 });
    });
});

describe('每小時回報：暫時讀不到', () => {
    test.each([
        ['伺服器換版 503', { status: 503 }],
        ['被限流 429', { status: 429 }],
        ['502', { status: 502 }],
        ['504', { status: 504 }],
        ['沒連上', 'offline'],
    ])('已經有一份回報，%s：繼續顯示上一份，下一個 10 秒再問，回來就換新的', async (_name, failure) => {
        const h = start({ report: report(EPOCH - 5 * MINUTE, '事項甲進行中。') });
        await h.mount();
        expect(h.text()).toContain('事項甲進行中');
        h.hourly = failure;
        await h.tick(6); // 一分鐘後輪到每小時回報，這次失敗
        expect(h.text()).not.toContain(FAILED);
        expect(h.text()).toContain('事項甲進行中');
        expect(h.text()).toContain('在職總指揮：muse-5');
        expect(h.asked.hourly).toBe(2);
        h.hourly = { report: report(EPOCH + 30 * 1000, '事項乙已完成。') };
        await h.tick(); // 不等一分鐘，下一個 10 秒就再問
        expect(h.asked.hourly).toBe(3);
        expect(h.text()).toContain('事項乙已完成');
        expect(h.text()).not.toContain('事項甲進行中');
        expect(h.text()).not.toContain(FAILED);
        await h.tick(5); // 恢復之後回到一分鐘一次
        expect(h.asked.hourly).toBe(3);
        await h.tick();
        expect(h.asked.hourly).toBe(4);
    });

    test('已經有一份回報，讀不到還不滿 3 分鐘：繼續顯示上一份，不寫讀取失敗', async () => {
        const h = start({ report: report(EPOCH - 5 * MINUTE, '事項甲進行中。') });
        await h.mount();
        h.hourly = { status: 503 };
        await h.tick(12);
        expect(h.asked.hourly).toBe(8); // 第 6 次起每 10 秒再問一次
        expect(h.text()).toContain('事項甲進行中');
        expect(h.text()).not.toContain(FAILED);
    });

    test('已經有一份回報，連續讀不到滿 3 分鐘：寫原本那句；讀到就恢復，下次重新算', async () => {
        const h = start({ report: report(EPOCH - 5 * MINUTE, '事項甲進行中。') });
        await h.mount();
        h.hourly = { status: 503 };
        await h.tick(6); // 第一次讀不到
        await h.tick(17); // 之後 170 秒都讀不到
        expect(h.text()).toContain('事項甲進行中');
        expect(h.text()).not.toContain(FAILED);
        await h.tick(); // 滿 3 分鐘
        expect(h.text()).toContain(failedLine('HTTP 503'));
        expect(h.text()).not.toContain('事項甲進行中');
        h.hourly = { report: report(EPOCH + 4 * MINUTE, '事項乙已完成。') };
        await h.tick(); // 10 秒後就再問
        expect(h.text()).toContain('事項乙已完成');
        expect(h.text()).not.toContain(FAILED);
        h.hourly = { status: 503 };
        await h.tick(6); // 又碰到換版：從頭算，不會馬上寫讀取失敗
        expect(h.text()).toContain('事項乙已完成');
        expect(h.text()).not.toContain(FAILED);
    });

    test('讀不到之後切到背景很久才回來：背景的時間不算，回來第一次讀不到不寫讀取失敗', async () => {
        const h = start({ report: report(EPOCH - 5 * MINUTE, '事項甲進行中。') });
        await h.mount();
        h.hourly = { status: 503 };
        await h.tick(6);
        h.hide();
        await h.tick(30); // 背景 5 分鐘
        h.hourly = 'offline'; // 手機剛醒來，網路還沒接上
        await h.show();
        expect(h.asked.hourly).toBe(3);
        expect(h.text()).toContain('事項甲進行中');
        expect(h.text()).not.toContain(FAILED);
    });

    test('一份都沒有、連續三次 503：前兩次還在「正在讀取」，第三次才寫讀取失敗；讀到就恢復', async () => {
        const h = start({ status: 503 });
        await h.mount();
        expect(h.asked.hourly).toBe(1);
        expect(h.text()).toContain('正在讀取每小時回報…');
        expect(h.text()).not.toContain(FAILED);
        await h.tick(); // 第二次：10 秒後就再問
        expect(h.asked.hourly).toBe(2);
        expect(h.text()).toContain('正在讀取每小時回報…');
        expect(h.text()).not.toContain(FAILED);
        expect(h.text()).not.toContain('尚無每小時回報'); // 沒讀到不能說成沒有
        await h.tick(); // 第三次
        expect(h.asked.hourly).toBe(3);
        expect(h.text()).toContain(failedLine('HTTP 503'));
        expect(h.text()).not.toContain('尚無每小時回報');
        h.hourly = { report: report(EPOCH + 20 * 1000, '事項甲進行中。') };
        await h.tick();
        expect(h.asked.hourly).toBe(4);
        expect(h.text()).toContain('事項甲進行中');
        expect(h.text()).not.toContain(FAILED);
    });

    test('一份都沒有、連續三次沒連上：寫原本那句（連線失敗）', async () => {
        const h = start('offline');
        await h.mount();
        await h.tick();
        expect(h.text()).not.toContain(FAILED);
        await h.tick();
        expect(h.text()).toContain(failedLine('連線失敗'));
    });

    test('讀到「還沒有回報」之後暫時讀不到：照舊寫尚無每小時回報，連續三次才寫讀取失敗', async () => {
        const h = start({ report: null });
        await h.mount();
        expect(h.text()).toContain('尚無每小時回報');
        h.hourly = { status: 503 };
        await h.tick(7); // 一分鐘後失敗一次、10 秒後再失敗一次
        expect(h.asked.hourly).toBe(3);
        expect(h.text()).toContain('尚無每小時回報');
        expect(h.text()).not.toContain(FAILED);
        await h.tick();
        expect(h.text()).toContain(failedLine('HTTP 503'));
    });
});

describe('每小時回報：其他失敗跟以前一樣馬上顯示', () => {
    test('一掛上去就 403：馬上寫原本那句', async () => {
        const h = start({ status: 403 });
        await h.mount();
        expect(h.asked.hourly).toBe(1);
        expect(h.text()).toContain(failedLine('HTTP 403'));
        expect(h.text()).not.toContain('尚無每小時回報');
    });

    test.each([403, 500])('已經有一份回報，之後回 %i：馬上寫原本那句、上一份不再顯示', async status => {
        const h = start({ report: report(EPOCH - 5 * MINUTE, '事項甲進行中。') });
        await h.mount();
        h.hourly = { status };
        await h.tick(6);
        expect(h.text()).toContain(failedLine('HTTP ' + status));
        expect(h.text()).not.toContain('事項甲進行中');
        // 畫面上寫著讀取失敗的時候，跟以前一樣每 10 秒再問，讀到就恢復
        h.hourly = { report: report(EPOCH + 30 * 1000, '事項乙已完成。') };
        await h.tick();
        expect(h.text()).toContain('事項乙已完成');
        expect(h.text()).not.toContain(FAILED);
    });

    test('已經寫著讀取失敗，接著碰到 503：原因跟著換，不會把舊的回報放回來', async () => {
        const h = start({ report: report(EPOCH - 5 * MINUTE, '事項甲進行中。') });
        await h.mount();
        h.hourly = { status: 403 };
        await h.tick(6);
        expect(h.text()).toContain(failedLine('HTTP 403'));
        h.hourly = { status: 503 };
        await h.tick();
        expect(h.text()).toContain(failedLine('HTTP 503'));
        expect(h.text()).not.toContain('事項甲進行中');
    });
});
