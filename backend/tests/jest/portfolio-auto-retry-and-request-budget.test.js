/**
 * 作品集首頁與營運數據頁：伺服器回「太多請求」時自己再試、不要訪客重整；首頁開一次不可以每張卡各要一次。
 * 正式的兩支腳本放進最小的假 DOM 裡整支跑，時間用假時鐘。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '../../public/AiHankApps');
const catalog = require('../../public/AiHankApps/app-catalog.json');

function page() {
    const written = [], listeners = {};
    const listen = (type, run) => { (listeners[type] = listeners[type] || new Set()).add(run); };
    const unlisten = (type, run) => { if (listeners[type]) listeners[type].delete(run); };
    function element(tag = 'div') {
        const found = new Map(), own = {}, node = {
            tagName: tag.toUpperCase(), children: [], dataset: {}, style: { setProperty() {} }, value: '', disabled: false,
            classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
            setAttribute() {}, addEventListener(type, run) { own[type] = run; }, removeEventListener() {},
            appendChild(child) { node.children.push(child); return child; }, append(...all) { node.children.push(...all); },
            replaceChildren(...all) { node.children = all; }, insertAdjacentElement() {}, remove() {},
            querySelector(selector) { if (!found.has(selector)) found.set(selector, element()); return found.get(selector); },
            querySelectorAll: () => [], closest: () => null, focus() {},
            getBoundingClientRect: () => ({ width: 600, height: 280, left: 0, top: 0 }), fire: type => own[type]({ preventDefault() {} }),
        };
        node.parentElement = tag === 'parent' ? null : element('parent');
        Object.defineProperty(node, 'childNodes', { get: () => node.children });
        let text = '';
        Object.defineProperty(node, 'textContent', { get: () => text, set(value) { text = String(value); written.push(text); } });
        return node;
    }
    const document = Object.assign(element(), {
        readyState: 'complete', hidden: false, head: element(), body: Object.assign(element(), { hasAttribute: () => true }),
        createElement: element, createElementNS: (_ns, tag) => element(tag), createTextNode: value => value,
        addEventListener: listen, removeEventListener: unlisten, currentScript: null,
    });
    return { document, written, element, fire: type => [...(listeners[type] || [])].forEach(run => run()), listen, unlisten };
}

function run(file, stage, fetch, i18n) {
    const window = { CoopI18n: i18n, document: stage.document, addEventListener: stage.listen, removeEventListener: stage.unlisten, innerWidth: 1280, matchMedia: () => ({ matches: false }) };
    vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), {
        window, document: stage.document, fetch, URL, Map, Set, Date, Intl, Number, Math, JSON, Promise, console, encodeURIComponent, navigator: {},
        setTimeout, clearTimeout, setInterval, clearInterval, AbortSignal: {}, ResizeObserver: class { observe() {} disconnect() {} },
        location: { hostname: 'eclawbot.com', protocol: 'https:' }, crypto: { randomUUID: () => 'test-visitor-0001' },
        localStorage: { getItem: () => 'test-visitor-0001', setItem() {} }, appList: catalog.apps,
    });
}

const busy = { ok: false, status: 429, json: async () => ({ success: false, error: 'Too many requests — try again shortly' }) };
const good = body => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('作品集首頁的喜歡數與留言數', () => {
    function home(answer, i18n) {
        const stage = page(), calls = [];
        const cards = catalog.apps.map(app => {
            const card = stage.element('article'), heading = stage.element('h3');
            heading.textContent = app.name; heading.closest = () => card;
            return { app, card, heading };
        });
        stage.document.querySelectorAll = selector => (selector === 'h3' ? cards.map(card => card.heading) : []);
        run('community-v6.js', stage, async (url, options = {}) => { calls.push((options.method || 'GET') + ' ' + url); return answer(url); }, i18n);
        const section = id => cards.find(card => card.app.communityId === id).card.children.at(-1);
        return { stage, calls, comments: id => section(id).children[1].children[1].children, toggle: id => section(id).children[0].children[1], likes: id => section(id).children[0].children[0].querySelector('.like-count') };
    }
    const apps = Object.fromEntries(catalog.apps.map((app, index) => [app.communityId, { likeCount: index, liked: false, commentCount: index + 1 }]));
    const single = { success: true, likeCount: 9, liked: true, commentCount: 1, comments: [{ nickname: 'A', content: 'hi', createdAt: '2026-12-25T00:00:00Z' }], nextCursor: null };

    test('二十幾張卡只送一個請求；打開哪一張的討論才讀那一張', async () => {
        const { calls, toggle, likes } = home(url => good(url.includes('/apps/') ? single : { success: true, apps }));
        await jest.advanceTimersByTimeAsync(0);
        expect(catalog.apps.length).toBeGreaterThan(20);
        expect(calls).toEqual(['GET /api/app-portfolio/community/counts?visitorId=test-visitor-0001']);
        for (const app of catalog.apps) {
            expect(likes(app.communityId).textContent).toBe(String(apps[app.communityId].likeCount));
            expect(toggle(app.communityId).textContent).toBe('留言討論 ' + apps[app.communityId].commentCount);
        }
        toggle('stray-map').fire('click');
        await jest.advanceTimersByTimeAsync(0);
        expect(calls.slice(1)).toEqual(['GET /api/app-portfolio/apps/stray-map/community?visitorId=test-visitor-0001']);
        expect(likes('stray-map').textContent).toBe('9');
    });

    test('留言時間照頁面語言寫；已經打開的留言，換語言時跟著變', async () => {
        const i18n = { t: text => text, locale: 'en-u-ca-gregory-nu-latn' };
        const { stage, comments, toggle } = home(url => good(url.includes('/apps/') ? single : { success: true, apps }), i18n);
        toggle('stray-map').fire('click');
        await jest.advanceTimersByTimeAsync(0);
        const time = comments('stray-map')[0].children[0].children[1];
        expect(time.textContent).toMatch(/^Dec \d+, 2026/);
        const cards = stage.document.querySelectorAll;
        stage.document.querySelectorAll = selector => (selector === '.comment-meta time' ? [time] : cards(selector));
        i18n.locale = 'de-u-ca-gregory-nu-latn';
        stage.fire('coop-lang-change');
        expect(time.textContent).toMatch(/^\d+\.12\.2026/);
        delete i18n.locale; // 舊的語言檔還在快取裡：照原本的繁體中文
        stage.fire('coop-lang-change');
        expect(time.textContent).toMatch(/^2026年12月/);
    });

    test('擋 30 秒再放行：不重整也會出現數字，擋著的時候不寫成 0，也不會變成二十幾個請求', async () => {
        const start = Date.now();
        const { calls, likes, stage } = home(() => (Date.now() - start < 30000 ? busy : good({ success: true, apps })));
        await jest.advanceTimersByTimeAsync(29000);
        expect(likes('stray-map').textContent).not.toBe('0');
        expect(calls.length).toBe(2);
        await jest.advanceTimersByTimeAsync(17000);
        expect(calls.length).toBe(3);
        expect(likes('stray-map').textContent).toBe(String(apps['stray-map'].likeCount));
        expect(stage.written.join('\n')).not.toMatch(/HTTP|429|Too many/);
        await jest.advanceTimersByTimeAsync(300000);
        expect(calls.length).toBe(3);
    });

    test('分頁在背景時不送，回到分頁馬上再試', async () => {
        let blocked = true;
        const { calls, likes, stage } = home(() => (blocked ? busy : good({ success: true, apps })));
        await jest.advanceTimersByTimeAsync(0);
        stage.document.hidden = true;
        await jest.advanceTimersByTimeAsync(600000);
        expect(calls.length).toBe(1);
        blocked = false; stage.document.hidden = false; stage.fire('visibilitychange');
        await jest.advanceTimersByTimeAsync(0);
        expect(calls.length).toBe(2);
        expect(likes('stray-map').textContent).toBe(String(apps['stray-map'].likeCount));
    });
});

describe('營運數據頁', () => {
    const series = [
        { id: 'cpu.total.core', group: 'cpu', kind: 'gauge', unit: '%', label: 'CPU' },
        { id: 'wishlist.listed', group: 'wishlist', kind: 'count', unit: 'product', label: '上架' },
        { id: 'work.timehut-shiguang.photos_tagged', group: 'work', kind: 'count', unit: 'photo', worker: 'timehut-shiguang', metric: 'photos_tagged', label: '照片' },
    ];
    const latest = { listing: { cumulative: { count: 4321, from: '2026-10-12T00:00:00Z' }, today: { count: 12 }, yesterday: { count: 9 }, records: { published: 8 }, publiclyVisible: 7, waitingToPublish: 1, perHour24h: null, latestFirstPublishAt: null } };
    const answer = url => good(url.endsWith('/catalog') ? { series } : url.endsWith('/latest') ? latest
        : { series: Object.fromEntries(series.map(item => [item.id, { kind: item.kind, points: [[Date.now() - 3600000, 5]] }])) });

    test('一開始就被擋 30 秒：不重整，放行後數字和三張圖都會出現，畫面沒有 HTTP 代碼', async () => {
        const stage = page(), calls = [], start = Date.now();
        run('ops/ops-view.js', stage, async url => { calls.push(url); return Date.now() - start < 30000 ? busy : answer(url); });
        await jest.advanceTimersByTimeAsync(1000);
        expect(calls).toEqual(['/api/aihankapps/ops/catalog']);
        expect(stage.document.querySelector('#data-mode').textContent).toBe('資料暫時讀不到，會自動再試');
        await jest.advanceTimersByTimeAsync(45000);
        expect(stage.document.querySelector('#m-total').textContent).toBe('4,321');
        expect(calls.filter(url => url.includes('/series?')).length).toBe(3);
        for (const id of ['wishlist', 'work', 'cpu']) expect(stage.document.querySelector(`[data-chart=${id}]`).querySelector('[data-role=empty]').hidden).toBe(true);
        expect(stage.written.join('\n')).not.toMatch(/HTTP|429/);
    });

    test('目錄讀到了、後面的數字和圖才被擋：各自再試，回到分頁馬上再試', async () => {
        const stage = page(), calls = [];
        let blocked = true;
        run('ops/ops-view.js', stage, async url => { calls.push(url); return blocked && !url.endsWith('/catalog') ? busy : answer(url); });
        await jest.advanceTimersByTimeAsync(1000);
        expect(calls.length).toBe(5);
        expect(stage.document.querySelector('[data-chart=cpu]').querySelector('[data-role=empty]').textContent).toBe('資料暫時讀不到，會自動再試');
        blocked = false; stage.fire('visibilitychange');
        await jest.advanceTimersByTimeAsync(1000);
        expect(calls.length).toBe(9);
        expect(stage.document.querySelector('#m-total').textContent).toBe('4,321');
        expect(stage.document.querySelector('[data-chart=cpu]').querySelector('[data-role=empty]').hidden).toBe(true);
        expect(stage.written.join('\n')).not.toMatch(/HTTP|429/);
    });

    test('「AI 工作量」一打開選最近 7 天做最多的那個；讀不到就先選第一個，選單都在', async () => {
        const work = (worker, metric, unit = 'product') => ({ id: `work.${worker}.${metric}`, group: 'work', kind: 'count', unit, worker, metric, label: metric });
        const many = [work('timehut-shiguang', 'photos_tagged', 'photo'), work('dream-buddy', 'chat_turns_inferred', 'conversation_turn'),
            work('wishlist-retail', 'retail_lookups_completed'), work('wishlist-retail', 'catalog_lookups_attempted', 'lookup_attempt')];
        const week = { [many[0].id]: 5, [many[1].id]: 14, [many[2].id]: 210 };
        for (const readable of [true, false]) {
            const stage = page(), calls = [];
            run('ops/ops-view.js', stage, async url => {
                calls.push(url);
                if (url.endsWith('/catalog')) return good({ series: many });
                if (!url.includes('/series?') || !url.includes('step=day')) return answer(url);
                if (!readable) throw new TypeError('offline');
                return good({ series: Object.fromEntries(many.map(s => [s.id, { kind: 'count', points: [[Date.now() - 86400000, week[s.id] || 0]] }])) });
            });
            await jest.advanceTimersByTimeAsync(1000);
            const sel = stage.document.querySelector('#work-metric');
            expect(sel.value).toBe(readable ? 'wishlist-retail' : 'timehut-shiguang');
            expect(sel.children.length).toBe(3);
            expect(calls.filter(url => url.includes('step=day')).length).toBeGreaterThan(0);
            expect(calls.some(url => url.includes('step=day') && url.includes('catalog_lookups_attempted') && url.includes('photos_tagged'))).toBe(false);
        }
    });

    test('五分鐘一次的更新失敗時，已經畫出來的圖留著', async () => {
        const stage = page();
        let blocked = false;
        run('ops/ops-view.js', stage, async url => (blocked ? busy : answer(url)));
        await jest.advanceTimersByTimeAsync(1000);
        blocked = true;
        await jest.advanceTimersByTimeAsync(301000);
        expect(stage.document.querySelector('[data-chart=cpu]').querySelector('[data-role=empty]').hidden).toBe(true);
        expect(stage.document.querySelector('#m-total').textContent).toBe('4,321');
    });
});
