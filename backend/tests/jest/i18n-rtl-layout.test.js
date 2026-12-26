'use strict';
/* Arabic reads from right to left: the whole page has to turn, and turn back in the next language.
   Spacing and alignment must follow the direction (margin-inline-start, text-align: start …),
   otherwise a page that looks right in English falls apart in Arabic. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUBLIC = path.join(__dirname, '../../public');
const read = file => fs.readFileSync(path.join(PUBLIC, file), 'utf8');

function loadI18n() {
    const documentElement = {};
    const document = { documentElement, addEventListener() {}, dispatchEvent() {}, querySelectorAll: () => [], querySelector: () => null, getElementById: () => null, readyState: 'loading' };
    const localStorage = { getItem: () => null, setItem() {} };
    const sandbox = { document, localStorage, navigator: { language: 'en', languages: ['en'] }, console, CustomEvent: class {}, setTimeout, URL, URLSearchParams, location: { search: '', pathname: '/', href: 'https://eclawbot.com/' } };
    sandbox.window = sandbox;
    sandbox.addEventListener = () => {};
    sandbox.dispatchEvent = () => {};
    vm.runInNewContext(`${read('shared/i18n.js')}\n;globalThis.__i18n = i18n;`, sandbox);
    return { i18n: sandbox.__i18n, documentElement };
}

test('Arabic turns the page to right-to-left; every other language turns it back', () => {
    const { i18n, documentElement } = loadI18n();
    for (const lang of ['zh', 'zh-CN', 'en', 'ja', 'ko', 'th', 'vi', 'id', 'ms', 'es', 'fr', 'de', 'pt', 'hi']) {
        i18n.lang = 'ar';
        i18n.apply();
        expect(documentElement.dir).toBe('rtl');
        i18n.lang = lang;
        i18n.apply();
        expect([lang, documentElement.dir]).toEqual([lang, 'ltr']);
    }
});

const PAGES = [
    'landing.html', 'enterprise.html', 'arena/index.html', 'arena/exam.html',
    ...['index', 'dashboard', 'chat', 'kanban', 'settings', 'card-holder', 'info', 'community', 'invite', 'mission', 'files', 'wallet', 'feedback', 'about-founder', 'stories/case', 'onboarding', 'env-vars', 'share-chat', 'roadmap'].map(name => `portal/${name}.html`),
    'portal/shared/style.css', 'portal/shared/info.css'
];
const styles = file => {
    const text = read(file);
    if (file.endsWith('.css')) return text;
    return [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), ...text.matchAll(/\sstyle="([^"]*)"/g)].map(m => m[1]).join('\n');
};

test.each(PAGES)('%s：間距、邊線、靠邊都跟著文字方向走', file => {
    const css = styles(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\[dir="rtl"\][^{]*\{[^}]*\}/g, '');
    expect(css.match(/(?<![\w-])(?:margin|padding|border)-(?:left|right)(?:-(?:color|width|style))?\s*:|text-align\s*:\s*(?:left|right)\b/g) || []).toEqual([]);
});

test('阿拉伯文的返回箭頭朝右、往前的箭頭朝左', () => {
    const text = read('shared/i18n.js');
    const arabic = text.slice(text.search(/^\s*["']?ar["']?\s*:\s*\{/m));
    const value = key => JSON.parse(arabic.match(new RegExp(`"${key}": ("(?:[^"\\\\]|\\\\.)*")`))[1]);
    for (const key of ['stories_back_home', 'stories_back_list', 'about_founder_nav_back', 'compare_back', 'arena_return', 'ba_back', 'guide_msg_note_back']) expect([key, value(key)[0]]).toEqual([key, '→']);
    for (const key of ['guide_features_learn_more', 'faq_compare_link', 'info_hero_rent_to_use_cta', 'dash_channel_card_codex_guide_link', 'featured_week_profile_link', 'guide_arena_intro_cta_start']) expect([key, value(key).slice(-1)]).toEqual([key, '←']);
});

test('a text still in English keeps its own direction on an Arabic page, and only there', () => {
    const { i18n } = loadI18n();
    const flags = {};
    const element = key => ({ tagName: 'P', getAttribute: () => key, toggleAttribute: (name, on) => { flags[key] = on; } });
    const shown = ['chat_sendto_button_label_all', 'only_english'].map(element);
    i18n.lookup = key => (key === 'only_english' ? 'Still in English.' : 'إرسال إلى الجميع');
    // document lives in the sandbox: hand the elements over through its own query
    i18n.constructor.constructor('els', 'document.querySelectorAll = q => (q === "[data-i18n]" ? els : [])')(shown);
    i18n.lang = 'ar';
    i18n.apply();
    expect(flags).toEqual({ chat_sendto_button_label_all: false, only_english: true });
    i18n.lang = 'en';
    i18n.apply();
    expect(flags).toEqual({ chat_sendto_button_label_all: false, only_english: false });
});
