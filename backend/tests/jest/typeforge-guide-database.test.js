'use strict';
/* 雙城烽火攻略資料庫：直接執行線上那支打包檔（不是抄一份來測），
   用一個很小的替身畫面和瀏覽紀錄，守住「返回只退一層」「點哪一波就開哪一波」「總覽和逐波表同一個數字」。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '../../public/AiHankApps/guides/typeforge/database');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const bundle = fs.readFileSync(path.join(root, html.match(/src="\.\/(assets\/index-[^"]+\.js)"/)[1]), 'utf8');
const css = fs.readFileSync(path.join(root, html.match(/href="\.\/(assets\/index-[^"]+\.css)"/)[1]), 'utf8');

/* 打包檔前半是 React，後半是這個網站自己的程式；只拿後半，React 換成下面的替身。 */
const own = bundle.slice(bundle.indexOf('*/', bundle.indexOf('* @license lucide-react')) + 2);
const [, dom, jsx, react, App] = own.match(/([\w$]+)\.createRoot\(document\.getElementById\("root"\)\)\.render\(([\w$]+)\.jsx\(([\w$]+)\.StrictMode,\{children:[\w$]+\.jsx\(([\w$]+),\{\}\)\}\)\)/);

function browser(hash = '') {
    const entries = [{ outside: true }, { hash, state: null }];
    let index = 1;
    const listeners = {};
    const fire = type => (listeners[type] || []).slice().forEach(listener => listener({ type }));
    const back = () => {
        index = Math.max(0, index - 1);
        if (entries[index].outside) return;
        fire('popstate');
        fire('hashchange');
    };
    const push = entry => { entries.splice(index + 1); entries.push(entry); index += 1; };
    const hashOf = url => (url == null ? entries[index].hash : url.slice(url.indexOf('#')));
    const told = [];
    const window = {
        parent: { postMessage: (message, origin) => told.push([message.guideLayer, origin]) },
        location: {
            origin: 'https://eclawbot.com',
            get hash() { return entries[index].hash; },
            set hash(value) {
                if (`#${value}` !== entries[index].hash) push({ hash: `#${value}`, state: null });
                fire('hashchange');
            }
        },
        history: {
            get state() { return entries[index].state; },
            pushState: (state, title, url) => push({ hash: hashOf(url), state }),
            replaceState: (state, title, url) => { entries[index] = { hash: hashOf(url), state }; },
            back
        },
        scrollTo() {},
        addEventListener: (type, listener) => { (listeners[type] = listeners[type] || []).push(listener); },
        removeEventListener() {}
    };

    const Fragment = Symbol('Fragment');
    const slots = new Map();
    let alive, owner, cursor, effects;
    const slot = init => {
        const id = `${owner}#${cursor++}`;
        if (!slots.has(id)) slots.set(id, init());
        alive.add(id);
        return slots.get(id);
    };
    const hooks = {
        Fragment,
        StrictMode: Fragment,
        forwardRef: render => render,
        useState: initial => {
            const cell = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }));
            return [cell.value, next => { cell.value = typeof next === 'function' ? next(cell.value) : next; }];
        },
        useRef: initial => slot(() => ({ current: initial })),
        useMemo: create => create(),
        useEffect: (effect, deps) => {
            const cell = slot(() => ({ deps: null }));
            if (!cell.deps || deps.some((value, i) => value !== cell.deps[i])) { cell.deps = deps; effects.push(effect); }
        }
    };
    const element = (type, props, key) => ({ type, props: props || {}, key });
    const sandbox = {
        window,
        document: { getElementById() {} },
        setTimeout: () => 0,
        [dom]: { createRoot: () => ({ render() {} }) },
        [react]: { ...hooks, createElement: element },
        [jsx]: { jsx: element, jsxs: element, Fragment }
    };
    vm.runInNewContext(`${own}\n;globalThis.App=${App};`, sandbox);

    const paint = (node, at) => {
        if (node == null || typeof node === 'boolean') return [];
        if (Array.isArray(node)) return node.flatMap((child, i) => paint(child, `${at}/${child && child.key != null ? child.key : i}`));
        if (typeof node !== 'object') return [String(node)];
        if (typeof node.type === 'function') {
            const id = `${at}<${node.type.name}>`;
            owner = id;
            cursor = 0;
            return paint(node.type(node.props), id);
        }
        const children = paint(node.props.children, at);
        return node.type === Fragment ? children : [{ tag: node.type, props: node.props, children }];
    };
    const render = () => {
        alive = new Set();
        effects = [];
        const tree = paint(element(sandbox.App), '');
        [...slots.keys()].forEach(id => alive.has(id) || slots.delete(id));
        effects.forEach(effect => effect());
        return tree;
    };

    const text = node => (typeof node === 'string' ? node : node.children.map(text).join(''));
    const all = (match, nodes = render()) => nodes.flatMap(node => (typeof node === 'string' ? [] : [...(match(node) ? [node] : []), ...all(match, node.children)]));
    const has = name => node => String(node.props.className || '').split(' ').includes(name);
    const button = label => node => node.tag === 'button' && text(node).trim() === label;
    const page = {
        all, text, has, button, back, told,
        one: match => {
            const [node] = all(match);
            if (!node) throw new Error('畫面上找不到');
            return node;
        },
        click: match => page.one(match).props.onClick({}),
        left: () => Boolean(entries[index].outside),
        title: () => text(page.one(node => node.tag === 'h1')),
        detail: () => {
            const [panel] = all(has('detail-panel'));
            return panel ? text(all(node => node.tag === 'h2', [panel])[0]) : null;
        }
    };
    render();
    return page;
}

const waveRows = page => page.all(node => node.tag === 'tr' && node.props.onClick)
    .map(row => ({ cells: page.all(node => node.tag === 'td', [row]).map(page.text), open: () => row.props.onClick({}) }));
const waveHead = page => page.text(page.one(page.has('wave-inspector-head')));

describe('返回只關掉最上面那一層', () => {
    const kinds = [
        ['道具', '#items', '全道具', '全道具圖鑑'],
        ['英雄', '#heroes', '英雄與專武', '英雄與專屬武器'],
        ['兵種', '#units', '全兵種', '全兵種與設施']
    ];
    const card = page => node => page.has('item-card')(node) || page.has('hero-card')(node) || (node.tag === 'tr' && node.props.onClick);

    test.each(kinds)('從總覽進來看%s：返回關明細，再返回才回總覽', (label, hash, nav, title) => {
        const page = browser();
        page.click(page.button(nav));
        page.click(card(page));
        expect(page.detail()).toBeTruthy();
        page.back();
        expect([page.detail(), page.title()]).toEqual([null, title]);
        page.back();
        expect(page.title()).toBe('遊戲資料總覽');
    });

    test.each(kinds)('直接開%s連結：返回一次不會離開網站', (label, hash, nav, title) => {
        const page = browser(hash);
        page.click(card(page));
        page.back();
        expect(page.left()).toBe(false);
        expect([page.detail(), page.title()]).toEqual([null, title]);
    });

    test.each(kinds)('%s用叉叉關掉以後，返回不用多按一次', (label, hash) => {
        const page = browser(hash);
        page.click(card(page));
        page.click(node => node.props['aria-label'] === '關閉詳情');
        expect([page.detail(), page.left()]).toEqual([null, false]);
        page.back();
        expect(page.left()).toBe(true);
    });

    test('搜尋找得到、打得開；返回一層一層退', () => {
        const page = browser();
        page.click(page.has('global-search'));
        page.one(node => node.props.placeholder === '輸入名稱、能力或效果').props.onChange({ target: { value: '烈焰壺' } });
        page.click(node => node.tag === 'button' && page.text(node).startsWith('道具烈焰壺'));
        expect(page.detail()).toBe('烈焰壺');
        page.back();
        expect([page.detail(), page.title()]).toEqual([null, '全道具圖鑑']);
        page.back();
        expect(page.title()).toBe('遊戲資料總覽');
    });

    test('搜尋和手機選單開著時，返回只關掉它們', () => {
        const page = browser('#items');
        page.click(page.has('global-search'));
        page.back();
        expect([page.left(), page.all(page.has('search-panel')).length]).toEqual([false, 0]);
        page.click(page.has('mobile-menu'));
        page.back();
        expect([page.left(), page.all(page.has('menu-backdrop')).length]).toEqual([false, 0]);
        page.click(page.has('mobile-menu'));
        page.click(page.button('全兵種'));
        expect([page.title(), page.all(page.has('menu-backdrop')).length]).toEqual(['全兵種與設施', 0]);
        page.back();
        expect(page.title()).toBe('全道具圖鑑');
    });
});

describe('波次', () => {
    test('總覽每一列點進去，就是那一波、無限模式', () => {
        const rows = waveRows(browser());
        expect(rows).toHaveLength(6);
        rows.forEach(({ cells }, i) => {
            const page = browser();
            waveRows(page)[i].open();
            expect(waveHead(page)).toContain(`第 ${cells[0]} 波 · 無限模式`);
            page.back();
            expect(page.title()).toBe('遊戲資料總覽');
        });
    });

    test('總覽每一列的數字都跟逐波表同一列一樣', () => {
        const table = waveRows(browser('#waves'));
        expect(table).toHaveLength(48);
        waveRows(browser()).forEach(({ cells }) => expect(cells).toEqual(table[Number(cells[0]) - 1].cells));
    });

    test.each([['無限模式', 0], ['競爭模式', 1], ['合作模式', 2]])('%s按「查波次」開的是同一個玩法', (name, i) => {
        const page = browser('#modes');
        page.all(page.button('查波次'))[i].props.onClick({});
        expect(waveHead(page)).toContain(`波 · ${name}`);
    });

    test('從導覽直接進波次頁，跟以前一樣是第 17 波、無限模式', () => {
        expect(waveHead(browser('#waves'))).toContain('第 17 波 · 無限模式');
    });

    test('玩法只有「競爭」一種叫法', () => {
        expect(own).not.toContain('競技');
        const page = browser('#waves');
        expect(page.all(page.button('競爭'))).toHaveLength(1);
    });
});

describe('篩選選單', () => {
    const options = select => select.children.filter(child => child.tag === 'option');
    const shown = page => page.text(page.one(page.has('result-count'))).match(/\d+/)[0];

    test.each([
        ['#heroes', ['全部陣營', '全部兵種']],
        ['#units', ['全部分類', '全部目標']],
        ['#items', ['全部類型', '全部品質']],
        ['#recipes', ['全部配方']]
    ])('%s 每個選單沒選時都寫清楚是哪一種全部，選了再選回來筆數一樣', (hash, labels) => {
        const page = browser(hash);
        const selects = () => page.all(node => node.tag === 'select');
        expect(selects().map(select => page.text(options(select)[0]))).toEqual(labels);
        const total = shown(page);
        labels.forEach((label, i) => {
            const [first, second] = options(selects()[i]);
            expect(first.props.value).toBe('全部');
            selects()[i].props.onChange({ target: { value: second.props.value || page.text(second) } });
            expect(Number(shown(page))).toBeLessThan(Number(total));
            selects()[i].props.onChange({ target: { value: first.props.value } });
            expect(shown(page)).toBe(total);
        });
    });
});

describe('圖片', () => {
    test('道具圖滑到才載、有固定大小和底色', () => {
        const page = browser('#items');
        const images = page.all(page.has('item-card')).map(card => page.all(node => node.tag === 'img', [card])[0].props);
        expect(images).toHaveLength(56);
        images.forEach(image => expect(image).toMatchObject({ loading: 'lazy', width: 100, height: 100 }));
        expect(css).toMatch(/\.item-card>img\{[^}]*background:#/);
    });

    test('道具、兵種和圖示的檔案都在，而且夠小', () => {
        const items = browser('#items');
        const units = browser('#units');
        const files = new Set([html.match(/rel="icon"[^>]*href="([^"]+)"/)[1]]);
        items.all(node => node.tag === 'img').forEach(node => files.add(node.props.src));
        units.all(units.has('unit-sprite')).forEach(node => files.add(node.props.style.backgroundImage.slice(4, -1)));
        expect(files.size).toBe(1 + 56 + 44);
        const sizes = [...files].map(file => fs.statSync(path.join(root, file)).size);
        expect(Math.max(...sizes)).toBeLessThan(100 * 1024);
        expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThan(2.5 * 1024 * 1024);
    });

    test('英雄卡片是靜態小圖，動圖點開明細才載', () => {
        const page = browser('#heroes');
        const stills = page.all(page.has('hero-card')).map(card => page.all(node => node.tag === 'img', [card])[0].props);
        expect(stills).toHaveLength(50);
        stills.forEach(image => {
            expect(image).toMatchObject({ loading: 'lazy', width: 256, height: 256 });
            expect(image.src).toMatch(/\.webp$/);
            expect(fs.statSync(path.join(root, image.src)).size).toBeLessThan(30 * 1024);
        });
        page.click(page.has('hero-card'));
        const { src } = page.one(page.has('large')).props;
        expect(src).toMatch(/\.gif$/);
        expect(fs.existsSync(path.join(root, src))).toBe(true);
    });

    test('總覽的戰場圖先留好高度，返回時不會捲錯位置', () => {
        const page = browser();
        const [image] = page.all(node => node.tag === 'img', [page.one(page.has('gameplay-visual'))]);
        expect(image.props).toMatchObject({ width: 1080, height: 1920 });
        expect(fs.statSync(path.join(root, image.props.src)).size).toBeLessThan(400 * 1024);
    });

    test('不寫對不上商店的遊戲版本', () => {
        expect(own).not.toContain('遊戲版本');
    });
});

describe('嵌在介紹頁', () => {
    const intro = fs.readFileSync(path.join(root, '../index.html'), 'utf8');
    const [, script] = intro.match(/<\/iframe>\s*<script>([\s\S]*?)<\/script>/) || [];

    test('明細打開、關掉都會告訴外頁', () => {
        const page = browser('#items');
        page.click(page.has('item-card'));
        expect(page.detail()).toBeTruthy();
        page.back();
        expect(page.detail()).toBeNull();
        expect(page.told).toEqual([false, true, false].map(open => [open, 'https://eclawbot.com']));
    });

    const outer = frameTop => {
        const start = 7000;
        let y = start, listener;
        const frame = { contentWindow: {}, getBoundingClientRect: () => ({ top: frameTop + start - y }) };
        const toolbar = { getBoundingClientRect: () => ({ bottom: 190 }) };
        vm.runInNewContext(script, {
            document: { querySelector: name => (name === '.guide-database-frame' ? frame : toolbar) },
            addEventListener: (type, fn) => { listener = fn; },
            location: { origin: 'https://eclawbot.com' },
            innerHeight: 844,
            get scrollY() { return y; },
            scrollTo: ({ top }) => { y = top; },
            scrollBy: ({ top }) => { y += top; }
        });
        return {
            send: (guideLayer, extra) => listener({ source: frame.contentWindow, origin: 'https://eclawbot.com', data: { guideLayer }, ...extra }),
            top: () => frame.getBoundingClientRect().top,
            moved: () => y - start
        };
    };

    test('叉叉被工具列蓋住時，框會捲到工具列正下方；關掉回到原位', () => {
        const page = outer(40);
        page.send(true);
        expect(page.top()).toBe(190);
        page.send(false);
        expect(page.moved()).toBe(0);
    });

    test('叉叉本來就看得到，或訊息不是這個框傳來的，外頁不動', () => {
        const page = outer(200);
        page.send(true);
        expect(page.moved()).toBe(0);
        const other = outer(40);
        other.send(true, { source: {} });
        other.send(true, { origin: 'https://example.com' });
        expect(other.moved()).toBe(0);
    });
});
