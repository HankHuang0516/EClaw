'use strict';
/* 從介紹頁回作品集，要停在剛才那款 APP 的卡片；按瀏覽器的上一頁也停在原位置。
   真的瀏覽器裡的位置差另外量；這裡守住連結、代號和 card-return.js 的算法。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '../../public/AiHankApps');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const apps = JSON.parse(read('app-catalog.json')).apps;
const guides = fs.readdirSync(path.join(root, 'guides')).filter(name => fs.existsSync(path.join(root, 'guides', name, 'index.html')));
const community = read('community-v6.js');

test('每款 APP 的卡片都有固定、不重複的代號', () => {
    const ids = apps.map(app => app.communityId);
    expect(ids.filter(id => !/^[\w.-]+$/.test(id || ''))).toEqual([]);
    expect(new Set(ids).size).toBe(ids.length);
    const home = read('index.html');
    expect(home).toContain('card.id = `app-${app.communityId}`;');
    expect(home).toMatch(/<script src="card-return\.js\?v=\w+"><\/script>/);
});

test.each(guides)('%s 的返回連結帶著自己那張卡的代號', guide => {
    const html = read(`guides/${guide}/index.html`);
    const back = [...html.matchAll(/<a\b[^>]*href="\.\.\/\.\.\/([^"]*)"[^>]*>([^<]*)/g)].filter(([, , text]) => text.includes('作品集'));
    expect(back).toHaveLength(1);
    const id = back[0][1].replace('#app-', '');
    expect(back[0][1]).toBe(`#app-${id}`);
    expect(apps.map(app => app.communityId)).toContain(id);
    // 那張卡的「查看 APP 介紹」打開的就是這一頁。
    const config = community.split('\n').find(line => line.includes(`id: '${id}'`)) || '';
    const catalog = apps.find(app => app.communityId === id).guide || '';
    expect([config, catalog].some(text => text.includes(`guides/${guide}/`))).toBe(true);
});

// 一個夠用的假頁面：三張卡，每張 500 高，上面有一段會長高的內容。
function page({ hash = '', state = null, width = 390, stored = {}, above = 600 } = {}) {
    const listeners = {};
    const on = (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); };
    const off = (type, fn) => { listeners[type] = (listeners[type] || []).filter(item => item !== fn); };
    const emit = (type, event = {}) => (listeners[type] || []).slice().forEach(fn => fn(event));
    const world = { above, y: 0 };
    const cards = ['app-one', 'app-two', 'app-three'].map((id, index) => ({
        id, offsetHeight: 500, isConnected: true,
        getBoundingClientRect() { const top = world.above + index * 500 - world.y; return { top, bottom: top + 500 }; }
    }));
    const window = {
        innerHeight: 800, innerWidth: width,
        get scrollY() { return world.y; },
        scrollTo({ top }) { world.y = Math.max(0, top); },
        addEventListener: on, removeEventListener: off
    };
    const history = { state, scrollRestoration: 'auto', replaceState(next) { this.state = next; } };
    const sandbox = {
        window, history, location: { hash },
        document: {
            readyState: 'loading', body: {}, addEventListener: on, removeEventListener: off,
            getElementById: id => cards.find(card => card.id === id) || null,
            querySelectorAll: () => cards
        },
        localStorage: { getItem: key => stored[key] || null, setItem: (key, value) => { stored[key] = value; } },
        setTimeout: () => 0, clearTimeout() {},
        activeCategory: '遊戲', searchInput: { value: '紙' }, sortSelect: { value: 'name' }
    };
    vm.runInNewContext(read('card-return.js'), sandbox);
    const top = id => cards.find(card => card.id === id).getBoundingClientRect().top;
    const click = (id, href) => {
        const card = cards.find(item => item.id === id);
        emit('click', { target: { closest: () => ({ href, closest: () => card }) } });
    };
    return { world, history, stored, emit, top, click };
}
const LINK = 'https://eclawbot.com/AiHankApps/guides/x/';

test('點介紹頁再按返回連結，卡片停在離開時的高度；上面的內容後來長高也一樣', () => {
    const before = page();
    before.world.y = 1000;
    before.click('app-two', LINK);
    const height = before.top('app-two');
    const after = page({ hash: '#app-two', stored: before.stored });
    expect(after.top('app-two')).toBe(height);
    after.world.above += 350; // 禮包欄、換語言
    after.emit('aihankapps:rendered');
    expect(after.top('app-two')).toBe(height);
});

test('從別處直接進介紹頁再按返回，那張卡完整停在畫面中間；不認得的代號不捲', () => {
    expect(page({ hash: '#app-three' }).top('app-three')).toBe(150);
    const other = page({ hash: '#christmas-2026' });
    expect(other.world.y).toBe(0);
    expect(other.history.scrollRestoration).toBe('auto');
    // 換過視窗寬度，記住的高度就不算數。
    const stored = { 'aihankapps-card': JSON.stringify({ id: 'app-three', top: 5, width: 1280, at: Date.now() }) };
    expect(page({ hash: '#app-three', stored }).top('app-three')).toBe(150);
});

test('按瀏覽器的上一頁停在原位置，比網址上的代號優先；分類、搜尋和排序也記著', () => {
    const before = page({ hash: '#app-one' });
    before.world.y = 1230;
    before.emit('pagehide');
    const height = before.top('app-two');
    expect(before.history.state.portfolio).toMatchObject({ category: '遊戲', query: '紙', sort: 'name' });
    const after = page({ hash: '#app-one', state: before.history.state, above: 900 });
    expect(after.top('app-two')).toBe(height);
    expect(read('index.html')).toContain('if (categories.includes(kept.category)) activeCategory = kept.category;');
});

test('網址壞掉（#app-%）當成沒有指定卡片，記位置的功能照常', () => {
    const now = page({ hash: '#app-%' });
    expect(now.world.y).toBe(0);
    now.world.y = 700;
    now.emit('pagehide');
    expect(now.history.state.portfolio).toMatchObject({ y: 700 });
});

test('訪客一動手就不再幫他捲', () => {
    const now = page({ hash: '#app-two' });
    now.emit('wheel');
    now.world.y = 40;
    now.world.above += 200;
    now.emit('aihankapps:rendered');
    expect(now.world.y).toBe(40);
    expect(now.history.scrollRestoration).toBe('auto');
});
