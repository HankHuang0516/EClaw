/**
 * The first steps of a newcomer (2026-12-25): every way on leads to a page with something on it.
 * The free bot card used to open the rental list ("0 bots"), the preview showed its result before it
 * was run, "look around" ended at the login form and the Claude track asked for a key nobody used.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PORTAL = path.join(__dirname, '../../public/portal');
const read = p => fs.readFileSync(path.join(PORTAL, p), 'utf8');
const visible = html => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<template\b[\s\S]*?<\/template>/g, '');
const loadI18n = require('./helpers/load-i18n');
const settle = () => new Promise(done => setImmediate(() => setImmediate(() => setImmediate(done))));

const USER = { success: true, authenticated: true, user: { deviceId: 'd1' } };
const VISITOR = { success: true, authenticated: false, user: null };
const FREE = { success: true, bots: [{ botId: 'a', retiring: false }] };

/** onboarding.js with a server that gives these answers (undefined = it cannot be reached). */
function loadModule(answers, extra = {}) {
    const fetch = async url => {
        const body = answers[url.split('?')[0]];
        if (body === undefined) throw new TypeError('offline');
        return { ok: true, json: async () => body };
    };
    const module = { exports: {} };
    vm.runInNewContext(read('onboarding/onboarding.js'), { module, fetch, encodeURIComponent, console, ...extra });
    return module.exports;
}

describe('what a newcomer can use', () => {
    test.each([
        ['one is available', FREE, true],
        ['none is left', { success: true, bots: [] }, false],
        ['the only one is about to lose its host', { success: true, bots: [{ botId: 'a', retiring: true }] }, false],
        ['the list cannot be read', undefined, false],
    ])('free bot: %s', async (_name, bots, ready) => {
        expect(await loadModule({ '/api/official-borrow/free-bots': bots }).freeBotReady()).toBe(ready);
    });
    test('the free bot card comes out of its template only while a free bot is available', async () => {
        for (const [bots, shown] of [[FREE, true], [{ success: true, bots: [] }, false]]) {
            const template = { content: 'card', replaceWith: jest.fn() };
            const module = loadModule({ '/api/official-borrow/free-bots': bots }, { document: { getElementById: () => template } });
            expect(await module.showFreeBotTrack()).toBe(shown);
            expect(template.replaceWith.mock.calls).toEqual(shown ? [['card']] : []);
        }
    });
    test('has a bot: only a member with a bound entity', async () => {
        const entities = isBound => ({ '/api/entities': { entities: [{ entityId: 0, isBound }] } });
        expect(await loadModule(entities(true)).hasBot({ deviceId: 'd1' })).toBe(true);
        expect(await loadModule(entities(false)).hasBot({ deviceId: 'd1' })).toBe(false);
        expect(await loadModule(entities(true)).hasBot(null)).toBe(false);
    });
    test('both pages keep the free bot choice in the template and load the module', () => {
        for (const [page, mark] of [['onboarding.html', 'data-track="1"'], ['onboarding/wizard.html', 'value="try_free"']]) {
            const html = read(page);
            expect(html.match(/<template id="free-bot-track">([\s\S]*?)<\/template>/)[1]).toContain(mark);
            expect(visible(html)).not.toContain(mark);
            expect(html).toContain('<script src="/portal/onboarding/onboarding.js"></script>');
            expect(html).toContain('window.Onboarding.showFreeBotTrack()');
            expect(html).not.toMatch(/plaza\.html\?tour=track1|env-vars\.html\?tour=track4/);
        }
    });
    test('the server marks a free bot whose host is about to close', () => {
        const index = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
        const route = index.slice(index.indexOf("app.get('/api/official-borrow/free-bots'"));
        expect(route.slice(0, route.indexOf('res.json'))).toContain('retiring: Boolean(bot.retirement_reason)');
    });
});

/** Runs the page script of onboarding.html on a small stand-in for the page. */
async function openGuide(answers, { language = 'zh-TW', referrer = '' } = {}) {
    const html = read('onboarding.html');
    const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
    const { i18n } = loadI18n({ language });
    const els = {};
    const make = id => {
        const names = new Set(), attrs = {}, on = {};
        return { id, attrs, on, hidden: false, disabled: false, textContent: '',
            classList: { toggle: (n, yes) => (yes ? names.add(n) : names.delete(n)), contains: n => names.has(n) },
            setAttribute: (n, v) => { attrs[n] = v; }, getAttribute: n => attrs[n],
            dispatchEvent() {}, addEventListener: (type, fn) => { on[type] = fn; } };
    };
    const el = id => (els[id] = els[id] || make(id));
    el('ob-demo-result').hidden = /id="ob-demo-result"[^>]* hidden>/.test(html);
    const nodes = [0, 1, 2, 3].map(i => make('node' + i));
    const templates = ['content', 'code', 'translate'].map(id => { const t = make(id); t.attrs['data-ob-template'] = id; return t; });
    const store = new Map(), location = { href: '/portal/onboarding.html', origin: 'https://eclawbot.com' };
    const window = {}, timers = [];
    let ready;
    window.Onboarding = loadModule(answers, { document: { getElementById: () => null, dispatchEvent() {} }, CustomEvent: class {}, localStorage: { getItem: () => null, setItem() {} } });
    vm.runInNewContext(script, {
        window, location, i18n, console, Date, JSON, fetch: async () => ({}),
        setTimeout: fn => timers.push(fn),
        localStorage: { getItem: k => store.get(k) || null, setItem: (k, v) => store.set(k, v) },
        document: { referrer, getElementById: el, addEventListener: (_t, fn) => { ready = fn; },
            querySelectorAll: sel => (sel === '.ob-demo-node' ? nodes : sel === '[data-ob-template]' ? templates : []) },
    });
    ready();
    await settle();
    const finish = async () => { while (timers.length) { timers.shift()(); await settle(); } };
    return { el, nodes, templates, location, finish };
}

describe('the 30-second preview', () => {
    test('the result and the next step only appear once it has run', async () => {
        const { el, nodes, finish } = await openGuide({ '/api/auth/session': VISITOR });
        expect([el('ob-demo-result').hidden, el('ob-next').hidden]).toEqual([true, true]);
        el('ob-run-demo').on.click();
        expect([el('ob-demo-result').hidden, el('ob-run-demo').disabled, el('ob-demo-status').textContent]).toEqual([true, true, '範例進行中…']);
        expect(nodes.map(n => n.classList.contains('active'))).toEqual([true, false, false, false]);
        await finish();
        expect([el('ob-demo-result').hidden, el('ob-next').hidden, el('ob-run-demo').disabled]).toEqual([false, false, false]);
        expect(el('ob-demo-status').textContent).toContain('事先寫好的範例');
    });
    test('picking another example puts the result away again, and not while one is playing', async () => {
        const { el, templates, finish } = await openGuide({ '/api/auth/session': VISITOR });
        el('ob-run-demo').on.click();
        templates[1].on.click();
        expect(el('ob-demo-user').textContent).toBe('幫我寫一篇新品發布文');
        await finish();
        templates[1].on.click();
        expect([el('ob-demo-result').hidden, el('ob-demo-user').textContent]).toEqual([true, '幫我看這段程式有沒有問題']);
    });
    test('without a bot the next step is to connect one; with a bot it is the chat', async () => {
        const visitor = await openGuide({ '/api/auth/session': VISITOR });
        expect(visitor.el('ob-next').href).toBeUndefined(); // stays "#ob-intent" from the page
        expect(read('onboarding.html')).toMatch(/id="ob-next" href="#ob-intent" data-i18n="onboarding_quickwin_setup" hidden/);
        const member = await openGuide({ '/api/auth/session': USER, '/api/entities': { entities: [{ isBound: true }] } });
        expect([member.el('ob-next').href, member.el('ob-next').textContent]).toEqual(['/portal/chat.html', '帶到聊天繼續']);
    });
    test('"look around": a visitor gets the home page, a member the page they came from', async () => {
        const go = async (answers, referrer) => { const g = await openGuide(answers, { referrer }); g.el('ob-skip-btn').on.click(); await settle(); return g.location.href; };
        expect(await go({ '/api/auth/session': VISITOR }, 'https://eclawbot.com/portal/compare.html')).toBe('/');
        expect(await go({}, '')).toBe('/');
        expect(await go({ '/api/auth/session': USER }, '')).toBe('/portal/dashboard.html');
    });
    test('nothing promises a switch or a Settings entry that does not exist', () => {
        expect(read('onboarding.html')).not.toMatch(/dont_show_again|dismiss_hint/);
    });
    test('every language has its own words for all of it', () => {
        const { TRANSLATIONS: T } = loadI18n();
        const keys = ['onboarding_demo_ask_content', 'onboarding_demo_ask_code', 'onboarding_demo_ask_translate', 'onboarding_demo_status_ready',
            'onboarding_demo_status_running', 'onboarding_demo_status_done', 'onboarding_quickwin_setup', 'onboarding_progress_step4', 'onboarding_track4_desc',
            'dash_empty_free_btn', 'dash_empty_guide_btn', 'chat_no_bot_title', 'chat_no_bot_hint', 'wizard_target_track1_desc', 'wizard_target_track4_desc', 'wizard_btn_skip'];
        for (const lang of Object.keys(T).filter(l => l !== 'zh-TW')) {
            for (const key of keys) expect([lang, key, typeof T[lang][key], lang !== 'en' && T[lang][key] === T.en[key]]).toEqual([lang, key, 'string', false]);
        }
    });
});

describe('the wizard', () => {
    const html = read('onboarding/wizard.html');
    const src = html.slice(html.indexOf('function resolveTrack('), html.indexOf('function loadAnswers()')) + html.slice(html.indexOf('async function finish('), html.indexOf('// ── wire UI ──'));
    const routes = html.slice(html.indexOf('const TRACK_ROUTES = {'), html.indexOf('};', html.indexOf('const TRACK_ROUTES = {')) + 2);
    const finish = async (answers, dismissed, user) => {
        const location = {};
        await vm.runInNewContext(`${routes}\n${src}\nfinish(dismissed)`, { answers, dismissed, location, markComplete() {}, window: { Onboarding: { currentUser: async () => user } } });
        return location.href;
    };
    test('"look around" and "skip" show a visitor the home page, never the login form', async () => {
        expect(await finish({ intent: 'just_explore' }, false, null)).toBe('/');
        expect(await finish({ intent: 'just_explore' }, false, { deviceId: 'd' })).toBe('/portal/dashboard.html');
        expect(await finish({ intent: 'try_free' }, true, null)).toBe('/'); // skipped: the earlier answer does not count
        expect(await finish({ intent: 'try_free' }, false, null)).toBe('/portal/dashboard.html#borrowCard');
        expect(await finish({ intent: 'byoc', channel: 'claude' }, false, null)).toBe('/portal/info.html#channel-plugins/claude-code-channel');
    });
    test('the guide it opens for Claude exists', () => {
        expect(read('info.html')).toContain('id="guide-claude-code-channel"');
    });
});

test('Hermes page: "look around" is the home page unless the reader is signed in', () => {
    const html = read('onboarding/hermes-coming-soon.html');
    expect(html).toMatch(/id="hcs-explore" href="\/"/);
    expect(html).toMatch(/currentUser\(\)\.then\(function \(user\) \{\s*if \(user\) document\.getElementById\('hcs-explore'\)\.href = '\/portal\/dashboard\.html';/);
});

describe('a member without a bot', () => {
    test('the empty dashboard offers the free bot while there is one, and the guide', () => {
        const html = read('dashboard.html');
        expect(html).toMatch(/id="emptyFreeBtn"[^>]*onclick="openBorrowCard\(\)"[^>]* hidden>/);
        expect(html).toMatch(/\.empty-actions \[hidden\] \{\s*display: none;/); // .btn would show it anyway
        expect(html).toMatch(/getElementById\('emptyFreeBtn'\)\.hidden = !freeBotsList\.some\(bot => !bot\.retiring\)/);
        expect(html).toMatch(/location\.hash === '#borrowCard'\) openBorrowCard\(\)/);
        expect(html).toMatch(/class="empty-actions">[\s\S]{0,400}href="onboarding\.html"/);
        expect(html).toMatch(/querySelector\('\.empty-actions a'\)\.hidden = inApp/); // the apps have their own menu
    });
    test('the empty chat says there is nobody to talk to and leads to the guide', () => {
        const html = read('chat.html');
        expect(html).toMatch(/hasNoBot = boundEntities\.length === 0;\s*if \(boundEntities\.length === 0\) boundEntities = allEntities;/);
        expect(html).toMatch(/noBot \? i18n\.t\('chat_no_bot_title'\)/);
        expect(html).toMatch(/\$\{noBot && !document\.body\.classList\.contains\('embed-mode'\) \? `<a [^`]*href="\/portal\/onboarding\.html"/);
        expect(html).toMatch(/@media \(max-width: 768px\) \{\s*\.ai-chat-fab \{ bottom: 172px; \}/); // not on top of "Send"
    });
});

test('the Chinese dictionaries hold no Korean, Thai or Arabic sentences', () => {
    const { TRANSLATIONS: T } = loadI18n(); // the Claude Code guide opened with a Korean warning
    const wrong = ['zh', 'zh-CN'].flatMap(lang => Object.entries(T[lang]).filter(([key, value]) => !key.startsWith('rn_') && /[\uac00-\ud7a3\u0e00-\u0e7f\u0600-\u06ff]{2}/.test(value)).map(([key]) => `${lang}.${key}`));
    expect(wrong).toEqual([]);
});

describe('plaza filters', () => {
    const html = read('community.html');
    const src = html.slice(html.indexOf('function hideEmptyFilters()'), html.indexOf('async function loadBots()'));
    const run = (allBots, state = {}) => {
        const chips = ['all', 'chat', 'rental'].map(filter => ({ dataset: { filter }, hidden: false }));
        const rows = { filterBar: {}, capFilterRow: {}, rateSliderRow: {} };
        vm.runInNewContext(src + '\nhideEmptyFilters();', { allBots, currentFilter: 'all', searchQuery: '', selectedCaps: new Set(), rateMin: 1, rateMax: 50, ...state,
            document: { querySelectorAll: () => chips, getElementById: id => rows[id] } });
        return [chips.filter(c => !c.hidden).map(c => c.dataset.filter).join(), !rows.filterBar.hidden, !rows.rateSliderRow.hidden];
    };
    test('a filter shows only while something is behind it', () => {
        expect(run([{ isRental: false, tags: ['x'] }])).toEqual(['all', false, false]);
        expect(run([{ isRental: false, tags: ['chat'] }])).toEqual(['all,chat', true, false]);
        expect(run([{ isRental: true, tags: [] }])).toEqual(['all,rental', true, true]);
        expect(run([], { searchQuery: 'x' })[0]).toBe('all,chat,rental'); // a search without a match says nothing about the filters
    });
    test('old rental links fall back to the full list while there is nothing to rent', () => {
        expect(html).toMatch(/if \(_wantsRental && hasRental\) setFilter\('rental'/);
        expect(html.match(/_firstLoad\.then\(hasRental => \{ if \(hasRental\) ProductTour\.goTo\('track[12]'/g)).toHaveLength(2);
    });
});

test('a tour step further down the page is brought into view', () => {
    expect(read('shared/product-tour.js')).toMatch(/place\.top > window\.innerHeight \* 0\.6\) targetEl\.scrollIntoView\(/);
});
