/**
 * Signed-out visitors (2026-12-24): the menu offers "Log in" instead of "Log out", a page that needs
 * a login says why on the login page, and login brings the visitor back.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PORTAL = path.join(__dirname, '../../public/portal');
const read = p => fs.readFileSync(path.join(PORTAL, p), 'utf8');
const loadI18n = require('./helpers/load-i18n');
const tick = () => new Promise(done => setImmediate(done));

const pages = fs.readdirSync(PORTAL).filter(f => f.endsWith('.html'));
const scriptsOf = html => [...html.matchAll(/<script\b[^>]*\bsrc="([^"?]+)/g)].map(m => m[1].split('/').pop());

/** Runs renderNavBySession() against a fake page; returns the menus that were drawn. */
async function drawMenu(session, { search = '', framed = false } = {}) {
    const drawn = [];
    const body = { firstChild: null, insertBefore: el => drawn.push(el) };
    const makeEl = () => {
        const el = { className: '', innerHTML: '', querySelectorAll: () => [], setAttribute() {}, addEventListener() {} };
        el.remove = () => drawn.splice(drawn.indexOf(el), 1);
        return el;
    };
    const window = { location: { origin: 'https://eclawbot.com', pathname: '/portal/community.html', search, hash: '' } };
    window.self = window;
    window.top = framed ? {} : window;
    const ctx = {
        window, URLSearchParams, setTimeout() {}, console,
        i18n: { t: (key, fallback) => fallback },
        document: { body, readyState: 'complete', createElement: makeEl, addEventListener() {}, getElementById: () => null, querySelector: () => null },
        fetch: async () => {
            if (session instanceof Error) throw session;
            return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => session };
        },
    };
    vm.createContext(ctx);
    for (const f of ['shared/api.js', 'shared/nav.js', 'shared/public-nav.js']) vm.runInContext(read(f), ctx);
    const user = await vm.runInContext("renderNavBySession('community')", ctx);
    await tick();
    return { html: drawn.map(el => el.innerHTML).join(''), count: drawn.length, user, window };
}

describe('menu on pages that need no login', () => {
    const member = { success: true, authenticated: true, user: { id: 'u1', email: 'a@example.test' } };

    test('visitor: "Log in" that comes back to this page; no "Log out", no member pages', async () => {
        const { html, count, user } = await drawMenu({ success: true, authenticated: false, user: null }, { search: '?bot=abc123&deviceSecret=zzz' });
        expect([count, user]).toEqual([1, null]);
        expect(html).toContain('data-i18n="nav_login"');
        expect(html).toContain('/portal/index.html?return_to=' + encodeURIComponent('/portal/community.html?bot=abc123') + '"');
        expect(html).not.toMatch(/doLogout|dashboard\.html|chat\.html|mission\.html|settings\.html|zzz/);
    });
    test('member: the full menu with "Log out"', async () => {
        const { html, count, window } = await drawMenu(member);
        expect(count).toBe(1);
        expect(html).toContain('doLogout()');
        expect(html).not.toContain('nav_login');
        expect(window.currentUser.id).toBe('u1');
    });
    test('the session cannot be read: the visitor menu, never "Log out"', async () => {
        const { html } = await drawMenu(new TypeError('offline'));
        expect(html).toContain('nav_login');
        expect(html).not.toContain('doLogout');
    });
    test.each([[{ search: '?embed=1' }], [{ framed: true }]])('inside the app or the split view %j: no menu, the user is still known', async options => {
        const { count, user } = await drawMenu(member, options);
        expect([count, user.id]).toEqual([0, 'u1']);
    });

    test('a page draws the member menu itself only if it checks the login first or right after', () => {
        const code = f => [...read(f).matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
        const wrong = pages.filter(f => /\brenderNav\('/.test(code(f)) && !/await checkAuth\(\)/.test(code(f)));
        expect(wrong).toEqual([]);
        for (const f of pages.filter(f => read(f).includes('renderNavBySession('))) {
            expect([f, scriptsOf(read(f)).filter(s => ['api.js', 'nav.js', 'public-nav.js'].includes(s))]).toEqual([f, ['api.js', 'nav.js', 'public-nav.js']]);
        }
        for (const f of ['community.html', 'compare.html', 'marketplace.html', 'invite-qr-generator.html', 'roadmap.html']) {
            expect(read(f)).toMatch(/renderNavBySession\('/);
        }
    });
    test('phones: "Log in" stays in the top right corner and the open menu goes below the logo', () => {
        expect(read('shared/style.css')).toMatch(/\.nav-links \{\s*display: none;\s*flex: 0 0 100%;/);
        expect(read('shared/style.css')).toMatch(/@media \(max-width: 768px\) \{[\s\S]*?\.nav-visitor \.nav-user \{\s*display: flex;/);
    });
});

describe('login page', () => {
    const html = read('index.html');
    const script = html.slice(html.indexOf('let termsAccepted = false;'), html.indexOf('// Check URL params'));
    const run = (search, language = 'zh-TW') => {
        const banner = { textContent: '', style: { display: 'none' } };
        const window = { location: { search, replace: to => { window.wentTo = to; } } };
        const { i18n } = loadI18n({ language });
        vm.runInNewContext(script + '\nshowLoginReason(); redirectAfterAuth();', {
            window, i18n, URLSearchParams, localStorage: { getItem: () => null }, document: { getElementById: () => banner },
        });
        return [banner.style.display === 'none' ? null : banner.textContent, window.wentTo];
    };
    const from = (reason, address) => `?authReason=${reason}&return_to=${encodeURIComponent(address)}`;

    test.each([
        [from('no_token', '/portal/chat.html?contact=abc'), 'zh-TW', '先登入才能打開「聊天」', '/portal/chat.html?contact=abc'],
        [from('no_token', '/portal/my-rentals.html'), 'zh-CN', '先登录才能打开“我的租赁”', '/portal/my-rentals.html'],
        [from('no_token', '/portal/settings.html#x'), 'en-US', 'Log in first to open Settings', '/portal/settings.html#x'],
        [from('no_token', '/portal/feedback.html'), 'zh-TW', '請登入後繼續', '/portal/feedback.html'],
        [from('no_token', '/portal/invite.html?redeem=ABCD23'), 'zh-TW', '朋友邀請你來 EClawbot，註冊後你會拿到 100 e幣', '/portal/invite.html?redeem=ABCD23'],
        [from('comment', '/portal/community.html?bot=abc'), 'zh-TW', '先登入才能留言', '/portal/community.html?bot=abc'],
        [from('token_expired', '/portal/kanban.html'), 'zh-TW', '登入已過期，請重新登入', '/portal/kanban.html'],
        ['?return_to=' + encodeURIComponent('/portal/info.html'), 'zh-TW', null, 'dashboard.html'],
        ['', 'zh-TW', null, 'dashboard.html'],
    ])('%s (%s)', (search, language, says, goesTo) => {
        expect(run(search, language)).toEqual([says, goesTo]);
    });
    test.each(['https://evil.test/portal/chat.html', '//evil.test/portal/chat.html', '/portal/chat.html.evil.test', '/portal/index.html', '/portal/../x', 'javascript:alert(1)'])('never goes to %s', address => {
        expect(run(from('no_token', address))[1]).toBe('dashboard.html');
    });
    test('every page that sends visitors to log in is on the list, with a name that exists', () => {
        const { TRANSLATIONS } = loadI18n();
        const list = vm.runInNewContext(script.slice(script.indexOf('const RETURN_PAGES = {'), script.indexOf('// \'/portal/chat')) + '; RETURN_PAGES');
        const senders = pages.filter(f => /await checkAuth\(\)/.test(read(f))).map(f => f.replace('.html', ''));
        expect(senders.length).toBeGreaterThan(15);
        expect(senders.filter(name => !(name in list))).toEqual([]);
        for (const key of Object.values(list).filter(Boolean)) expect([key, typeof TRANSLATIONS.zh[key]]).toEqual([key, 'string']);
        for (const lang of Object.keys(TRANSLATIONS).filter(l => l !== 'zh-TW')) {
            for (const key of ['login_reason_page', 'login_reason_comment', 'session_invalid_relogin', 'session_expired_relogin', 'nav_login']) {
                expect([lang, key, typeof TRANSLATIONS[lang][key]]).toEqual([lang, key, 'string']);
            }
            expect(TRANSLATIONS[lang].login_reason_page).toContain('{page}');
        }
        expect([TRANSLATIONS.de.nav_login, TRANSLATIONS.de.nav_logout]).toEqual(['Anmelden', 'Abmelden']);
    });
    test('the address a page hands over never carries the credentials of the app shell', () => {
        const location = { origin: 'https://eclawbot.com', pathname: '/portal/chat.html', search: '?deviceId=d&contact=x&deviceSecret=s&authToken=t', hash: '#m' };
        const ctx = { window: { location }, console };
        vm.createContext(ctx);
        vm.runInContext(read('shared/api.js'), ctx);
        expect(vm.runInContext("loginPageUrl('no_token')", ctx)).toBe('index.html?authReason=no_token&return_to=' + encodeURIComponent('/portal/chat.html?contact=x#m'));
    });
});

describe('plaza comments', () => {
    const html = read('community.html');
    const src = html.slice(html.indexOf('function commentAccount()'), html.indexOf('async function sendComment()'));
    const box = (currentUser, stored = {}) => vm.runInNewContext(src + "\ncommentBox('abc123')", {
        window: { currentUser }, localStorage: { getItem: k => stored[k] || null }, i18n: { t: key => key }, encodeURIComponent,
    });
    test('a visitor gets a login link that returns to this bot, not a field that loses the text', () => {
        expect(box(null)).toContain('href="/portal/index.html?authReason=comment&return_to=' + encodeURIComponent('/portal/community.html?bot=abc123') + '"');
        expect(box(null)).not.toContain('<input');
    });
    test('a member can write', () => {
        expect(box({ deviceId: 'd', deviceSecret: 's' })).toContain('onclick="sendComment()"');
        expect(box(null, { deviceId: 'd', deviceSecret: 's' })).toContain('onclick="sendComment()"');
    });
});

describe('marketplace subtitle', () => {
    const html = read('marketplace.html');
    const src = html.slice(html.indexOf('function renderSubtitle('), html.indexOf('function filterLocal()'));
    const subtitle = (listings, known, filtered = false) => {
        const { i18n } = loadI18n({ language: 'zh-TW' });
        const el = { textContent: '', setAttribute(name, value) { this.key = value; } };
        vm.runInNewContext(src + '\nrenderSubtitle(known);', {
            known, state: { listings }, tt: key => i18n.t(key), hasActiveMarketplaceFilters: () => filtered, document: { getElementById: () => el },
        });
        return [el.key, el.textContent];
    };
    test('nothing to rent: says so; something to rent: the normal text comes back by itself', () => {
        expect(subtitle([], true)).toEqual(['mp_desc_empty', '別人公開的 AI 助手會放在這裡，現在還沒有可以租的。']);
        expect(subtitle([{}], true)[0]).toBe('mp_desc');
        expect(subtitle([], true, true)[0]).toBe('mp_desc'); // a filter without a match is not an empty marketplace
        expect(subtitle([], false)).toEqual(['mp_desc_lead', '別人公開的 AI 助手會放在這裡。']); // could not read: do not say "none"
    });
    test('both outcomes of loading set it, and the page itself does not promise a rental', () => {
        const load = html.slice(html.indexOf('async function loadMarketplace()'), html.indexOf('function renderSubtitle('));
        expect(load).toMatch(/renderSubtitle\(true\);[\s\S]*catch \(err\) \{\s*renderSubtitle\(false\);/);
        expect(html).not.toMatch(/data-i18n="mp_desc"|Pay per token/);
    });
    test('every language has the new texts', () => {
        const { TRANSLATIONS } = loadI18n();
        for (const lang of Object.keys(TRANSLATIONS).filter(l => l !== 'zh-TW')) {
            const { mp_desc_empty: empty, mp_desc_lead: lead } = TRANSLATIONS[lang];
            expect([lang, typeof empty, typeof lead]).toEqual([lang, 'string', 'string']);
            if (lang !== 'en') expect([lang, empty === TRANSLATIONS.en.mp_desc_empty]).toEqual([lang, false]);
            expect([lang, /token|トークン|토큰|رمز/i.test(empty)]).toEqual([lang, false]);
        }
    });
});

describe('info page', () => {
    const html = read('info.html').replace(/<!--[\s\S]*?-->/g, '').replace(/<template\b[\s\S]*?<\/template>/g, '');
    const { TRANSLATIONS } = loadI18n();
    test('tab names and the phone heading are in the visitor\'s language', () => {
        const js = read('shared/info.js');
        expect(js).not.toMatch(/'(Info|Guide) section/);
        for (const key of ['info_section_label', 'guide_section_label']) expect(js).toContain(`i18n.t('${key}')`);
        for (const lang of ['zh', 'zh-CN']) {
            for (const key of ['info_section_label', 'guide_section_label', 'info_tab_channel_plugins', 'info_tab_boundaries']) {
                expect([lang, key, TRANSLATIONS[lang][key].replace(/[^A-Za-z一-鿿]/g, '')]).toEqual([lang, key, expect.stringMatching(/^[一-鿿]+$/)]);
            }
        }
    });
    test('"pick a scenario" stays away while there is only one card, and that card is laid out as a row', () => {
        const cards = html.match(/class="qs-intent-card"/g).length;
        expect(html.includes('data-i18n="qs_hero_desc"')).toBe(cards > 1);
        expect(html.match(/<h1[^>]*data-i18n="qs_demo_title"/)).toBeTruthy();
        expect(read('shared/info.css')).toMatch(/\.qs-intent-card:only-child \{\s*display: grid;/);
    });
});
