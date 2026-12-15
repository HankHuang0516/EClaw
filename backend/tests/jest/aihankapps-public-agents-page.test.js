/**
 * 公開版 Agent 動態的頁面 /AiHankApps/agents/（Hank 2026-12-15）：只讀公開端點、一分鐘最多讀一次、分頁看不到時不讀，
 * 每個語言的字都齊、跟 /shared/i18n.js 一樣，中文句子跟伺服器寫的一字不差，星圖上 Agent 再多也不互相壓到。
 */
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const pub = require('../../aihankapps-public-agents');
const { NOW, rich } = require('./__fixtures__/public-agents-snapshot');

const DIR = path.join(__dirname, '../../public/AiHankApps/agents');
const read = name => fs.readFileSync(path.join(DIR, name), 'utf8');
const LOCALES = ['zh-TW', 'en', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'fr', 'es', 'de', 'ms', 'hi', 'ar'];
const plain = v => JSON.parse(JSON.stringify(v));

// 頁面跑在一個假的瀏覽器裡：只有頁面會用到的那幾個元素；readyState 停在 loading，由測試自己呼叫 start()。
function page({ search = '' } = {}) {
    const element = id => ({ id, innerHTML: '', textContent: '', value: '', on: {}, addEventListener(type, f) { (this.on[type] = this.on[type] || []).push(f); }, querySelector: () => null, querySelectorAll: () => [] });
    const els = {};
    ['pa-stage', 'pa-members', 'pa-feed', 'pa-asof', 'pa-language'].forEach(id => { els[id] = element(id); });
    const on = {};
    const document = { readyState: 'loading', visibilityState: 'visible', title: '', documentElement: {}, getElementById: id => els[id] || null, querySelectorAll: () => [], addEventListener: (type, f) => { (on[type] = on[type] || []).push(f); } };
    const window = { document, location: { search }, fetch: () => { throw new Error('the page must use the fetch it was given'); }, setInterval: () => 0 };
    const ctx = vm.createContext({ window, document });
    vm.runInContext(read('i18n.js'), ctx);
    vm.runInContext(read('agents.js'), ctx);
    return { window, document, els, on, PA: window.PublicAgents, I: window.AgentsI18n };
}
const answer = () => ({ success: true, ...pub.publicAgents(rich()) });
const ok = body => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });

describe('files', () => {
    test('the page is its own four files; every asset URL carries the hash of the current assets', () => {
        expect(fs.readdirSync(DIR).sort()).toEqual(['agents.css', 'agents.js', 'i18n.js', 'index.html']);
        const assets = ['agents.css', 'agents.js', 'i18n.js'];
        const hash = crypto.createHash('sha256');
        for (const name of assets) hash.update(name).update('\0').update(read(name)).update('\0');
        const version = hash.digest('hex').slice(0, 16);
        const urls = [...read('index.html').matchAll(/(?:href|src)="([^"?]+\.(?:css|js)(?:\?[^" ]*)?)"/g)].map(m => m[1]);
        expect(urls.sort()).toEqual(assets.map(name => `${name}?v=${version}`).sort());
    });

    test('reads only the public endpoint, sends no cookies, stores nothing, links no private page', () => {
        const js = read('agents.js'), html = read('index.html');
        expect(js.match(/['"]\/api\/[^'"]*['"]/g)).toEqual(["'/api/aihankapps/agents/public'"]);
        expect(js).toContain("credentials: 'omit'");
        for (const word of ['localStorage', 'sessionStorage', 'document.cookie', "'include'", 'XMLHttpRequest', 'WebSocket', 'EventSource'])
            expect([word, js.includes(word)]).toEqual([word, false]);
        for (const text of [html, js]) {
            expect(text).not.toMatch(/AiHankApps\/hub|#tasks|kanban|dot-progress/i);
            expect(text).not.toMatch(/https?:\/\//);
        }
        // 右側明細拿掉了：沒有明細面板、沒有可以點開的節點
        expect(html).not.toMatch(/detail|<button/i);
        expect(js).not.toMatch(/addEventListener\('click'/);
    });

    test('no emoji anywhere; motion stops for people who ask for less', () => {
        for (const name of fs.readdirSync(DIR)) expect([name, /\p{Extended_Pictographic}/u.test(read(name))]).toEqual([name, false]);
        expect(read('agents.css')).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\*,\*::before,\*::after\{animation:none!important;transition:none!important\}\}/);
    });
});

describe('words', () => {
    test('every language has every word, with the same {placeholders} as zh-TW', () => {
        const { I } = page();
        expect(plain(I.LOCALES)).toEqual(LOCALES);
        const keys = Object.keys(I.dictionaries['zh-TW']).sort();
        const holes = s => (s.match(/\{\w+\}/g) || []).sort().join();
        for (const locale of LOCALES) {
            expect([locale, Object.keys(I.dictionaries[locale]).sort()]).toEqual([locale, keys]);
            for (const key of keys) {
                const value = I.dictionaries[locale][key];
                expect([locale, key, typeof value === 'string' && value.trim().length > 0]).toEqual([locale, key, true]);
                expect([locale, key, holes(value)]).toEqual([locale, key, holes(I.dictionaries['zh-TW'][key])]);
            }
        }
    });

    test('the same words are in /shared/i18n.js (zh-TW is the shared zh)', () => {
        const { I } = page();
        const noop = () => {};
        const shared = { window: { location: { search: '' } }, document: { querySelectorAll: () => [], documentElement: {}, addEventListener: noop, getElementById: () => null },
            navigator: { language: 'en' }, localStorage: { getItem: noop, setItem: noop }, setTimeout: noop, console: { log: noop, warn: noop, error: noop } };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../public/shared/i18n.js'), 'utf8') + '\n_result = TRANSLATIONS;', shared);
        for (const locale of LOCALES) {
            const into = locale === 'zh-TW' ? 'zh' : locale;
            for (const [key, value] of Object.entries(I.dictionaries[locale])) expect([locale, key, shared._result[into][key]]).toEqual([locale, key, value]);
        }
    });

    test('the zh-TW sentences are the server’s templates, and the page says every public event exactly as the server does', () => {
        const { I, PA } = page();
        for (const [kind, template] of Object.entries(pub.SAY)) expect([kind, I.dictionaries['zh-TW']['agents_public_ev_' + kind]]).toEqual([kind, template]);
        const out = pub.publicAgents(rich());
        const byId = Object.fromEntries(out.nodes.map(n => [n.id, n]));
        expect(out.events.length).toBeGreaterThan(10);
        for (const e of out.events) expect(PA.sentence(e, byId)).toBe(e.text);
        // 其他語言也說得出每一則，而且只有名稱和數字
        for (const locale of LOCALES) {
            I.setLocale(locale);
            for (const e of out.events) {
                const s = PA.sentence(e, byId);
                expect([locale, e.kind, s.length > 0 && !/[{}]/.test(s)]).toEqual([locale, e.kind, true]);
            }
        }
    });

    test('?lang= picks the language; unknown languages stay zh-TW', () => {
        expect(page({ search: '?lang=ja' }).I.locale).toBe('ja');
        expect(page({ search: '?lang=xx' }).I.locale).toBe('zh-TW');
    });
});

describe('reading the endpoint', () => {
    test('at most once a minute, never while the tab is hidden, and not twice while a read is still on its way', async () => {
        const { PA, document, on, els } = page();
        let t = NOW, tick = null, every = null;
        const calls = [];
        let pending = null;
        const fetch = (url, opts) => { calls.push([url, plain(opts)]); return pending || ok(answer()); };
        const api = PA.start({ fetch, now: () => t, setInterval: (f, ms) => { tick = f; every = ms; } });
        await api.first;
        expect(calls).toEqual([['/api/aihankapps/agents/public', { credentials: 'omit', headers: { Accept: 'application/json' } }]]);
        expect(every).toBeLessThanOrEqual(60000);
        expect(els['pa-feed'].innerHTML).toContain('Muse 5 在露天上架了 10 件');
        t += 30000; tick();
        t += 29999; tick();
        expect(calls.length).toBe(1);
        t += 1; await tick();
        expect(calls.length).toBe(2);
        // 分頁看不到：多久都不讀；回到畫面才讀
        document.visibilityState = 'hidden';
        t += 10 * 60000; tick(); on.visibilitychange.forEach(f => f());
        expect(calls.length).toBe(2);
        document.visibilityState = 'visible';
        await on.visibilitychange[0]();
        expect(calls.length).toBe(3);
        // 回到畫面但離上次不到一分鐘：不讀
        document.visibilityState = 'hidden'; t += 20000; document.visibilityState = 'visible'; on.visibilitychange[0]();
        expect(calls.length).toBe(3);
        // 上一次還沒回來：不再送
        let release;
        pending = new Promise(resolve => { release = () => resolve({ ok: true, json: () => Promise.resolve(answer()) }); });
        t += 60000; const slow = tick();
        t += 60000; tick();
        await new Promise(resolve => setImmediate(resolve));
        expect(calls.length).toBe(4);
        release(); await slow;
    });

    test('a failed read says so in plain words and waits a full minute before trying again', async () => {
        const { PA, els, I } = page();
        let t = NOW, tick = null, n = 0;
        const fetch = () => { n++; return Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({ success: false }) }); };
        await PA.start({ fetch, now: () => t, setInterval: f => { tick = f; } }).first;
        expect(els['pa-asof'].textContent).toBe(I.t('agents_public_error'));
        t += 59000; tick();
        expect(n).toBe(1);
        t += 1000; await tick();
        expect(n).toBe(2);
    });

    test('an empty answer shows the empty state', async () => {
        const { PA, els, I } = page();
        await PA.start({ fetch: () => ok({ success: true, ...pub.publicAgents(null) }), now: () => NOW, setInterval: () => 0 }).first;
        expect(els['pa-asof'].textContent).toBe(I.t('agents_public_empty'));
        expect(els['pa-stage'].innerHTML).toContain(I.t('agents_public_empty'));
    });
});

describe('drawing', () => {
    test('everything the answer says is escaped', () => {
        const { PA } = page();
        const evil = '<img src=x onerror=alert(1)>';
        const snap = { nodes: [{ id: 'commander', kind: 'commander', name: '總指揮', status: 'working' }, { id: 'dot', kind: 'agent', name: evil, status: '"><script>', perHour: 3 }],
            links: [{ from: 'commander', to: 'dot', kind: '"><svg onload=x>', perHour: 2 }], events: [{ at: NOW, kind: 'merged', who: 'dot', n: 1, text: evil }] };
        const html = PA.stageHtml(snap) + PA.feedHtml(snap, NOW);
        expect(html).not.toMatch(/<img|<script|<svg onload/);
        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    });

    // 總指揮 2026-12-15 驗收：星圖上寫「離線」（紅字）但圖例沒有離線，外人分不出紅色是卡住還是離線。
    // 圖例每一格是一種色票，列出用這個色票的所有狀態：每個狀態剛好出現一次、格子的色票就是狀態在星圖上的色票、各格色票都不同。
    test('the legend names every status the map can show, in the colour the map uses, and offline is not the colour of stuck', () => {
        const { PA } = page();
        const items = [...read('index.html').matchAll(/<li><span class="pa-dot k-(\w+)"[^>]*><\/span>(.*?)<\/li>/g)].map(m => ({ tone: m[1], statuses: [...m[2].matchAll(/data-i18n="agents_public_st_(\w+)"/g)].map(x => x[1]) }));
        const listed = items.flatMap(i => i.statuses);
        expect(listed.slice().sort()).toEqual(pub.STATUSES.slice().sort());
        for (const item of items) for (const status of item.statuses) expect([status, PA.TONE[status]]).toEqual([status, item.tone]);
        expect(new Set(items.map(i => i.tone)).size).toBe(items.length);
        expect(PA.TONE.offline).not.toBe(PA.TONE.stuck);
        // 星圖上的離線節點和字用自己的色票
        const html = PA.stageHtml({ nodes: [{ id: 'commander', kind: 'commander', name: '總指揮', status: 'working' }, { id: 'muse-1', kind: 'agent', name: 'Muse 1', status: 'offline' }, { id: 'muse-2', kind: 'agent', name: 'Muse 2', status: 'stuck' }], links: [] });
        expect(html).toMatch(/pa-agent s-off/);
        expect(html).toMatch(/<i class="t-off">離線<\/i>/);
        expect(html).toMatch(/pa-agent s-bad/);
        const css = read('agents.css');
        expect(css).toMatch(/\.pa-node\.s-off\{[^}]*border-style:dashed/);
        expect(css).toMatch(/\.pa-dot\.k-off\{[^}]*dashed/);
    });

    test('relative time: minutes within the hour, hours up to six, then the clock', () => {
        const { PA, I } = page();
        expect(PA.when(NOW - 20000, NOW)).toBe(I.t('agents_public_ago_now'));
        expect(PA.when(NOW - 7 * 60000, NOW)).toBe('7 分鐘前');
        expect(PA.when(NOW - 2 * 3600000, NOW)).toBe('2 小時前');
        expect(PA.when(NOW - 8 * 3600000, NOW)).toMatch(/\d{1,2}:\d{2}/);
    });

    test.each([4, 8, 13, 15, 20, 30])('%i agents, 9 platforms and tools: nothing overlaps and everything stays inside the map', count => {
        const { PA } = page();
        const agents = Array.from({ length: count }, (_, i) => ({ id: i ? 'muse-' + i : 'dot', kind: 'agent', status: 'working' }));
        const outer = ['p-fb', 'p-threads', 'p-dcard', 'p-ruten', 'p-shopee', 'p-carousell', 'platform-1'].map(id => ({ id, kind: 'platform', status: 'ok' }))
            .concat([{ id: 't-console', kind: 'tool', status: 'ok' }, { id: 't-verifier', kind: 'tool', status: 'ok' }]);
        const nodes = [{ id: 'commander', kind: 'commander', status: 'working' }, ...agents, ...outer];
        const links = outer.slice(0, 6).map((p, i) => ({ from: agents[(i * 3) % count].id, to: p.id, kind: 'assign' }));
        const pos = plain(PA.layout({ nodes, links }));
        // 圓：總指揮、Agent；方塊：平台和工具（工具畫成圓，用方塊算比較保守）
        const circle = id => ({ x: pos[id].x, y: pos[id].y, r: pos[id].d / 2 });
        const box = id => ({ l: pos[id].x - pos[id].d / 2, t: pos[id].y - pos[id].d / 2, r: pos[id].x + pos[id].d / 2, b: pos[id].y + pos[id].d / 2 });
        // 窄的星圖上總指揮放大（dn）：用比較大的那個算
        expect(pos.commander.dn).toBeGreaterThanOrEqual(pos.commander.d);
        const circles = [{ x: 50, y: 50, r: Math.max(pos.commander.d, pos.commander.dn) / 2 }, ...agents.map(a => circle(a.id))], boxes = outer.map(o => box(o.id));
        const bounds = [...circles.map(c => ({ l: c.x - c.r, t: c.y - c.r, r: c.x + c.r, b: c.y + c.r })), ...boxes];
        for (const s of bounds) expect([s.l >= 0, s.t >= 0, s.r <= 100, s.b <= 100]).toEqual([true, true, true, true]);
        const gap = [];
        circles.forEach((a, i) => circles.slice(i + 1).forEach(b => gap.push(Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r)));
        boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => gap.push(Math.max(a.l - b.r, b.l - a.r, a.t - b.b, b.t - a.b))));
        circles.forEach(c => boxes.forEach(b => gap.push(Math.hypot(c.x - Math.max(b.l, Math.min(c.x, b.r)), c.y - Math.max(b.t, Math.min(c.y, b.b))) - c.r)));
        expect(Math.min(...gap)).toBeGreaterThanOrEqual(0);
    });

    test('labels are only kept where they fit: pickSpots keeps the first spot clear of the edge and of everything kept', () => {
        const { PA } = page();
        const S = { left: 6, top: 6, right: 94, bottom: 94 };
        const fixed = [{ x: 50, y: 50, rad: 10 }];
        const got = plain(PA.pickSpots(S, fixed, [
            [{ l: 45, t: 45, r: 55, b: 55 }, { l: 10, t: 10, r: 20, b: 20 }], // 第一個壓到圓 → 用第二個
            [{ l: 12, t: 12, r: 18, b: 18 }],                                 // 壓到剛留下的 → 收起來
            [{ l: 2, t: 70, r: 12, b: 80 }, { l: 70, t: 70, r: 80, b: 80 }],  // 第一個離邊不到 6 → 用第二個
        ], 2));
        expect(got).toEqual([1, -1, 1]);
    });
});
