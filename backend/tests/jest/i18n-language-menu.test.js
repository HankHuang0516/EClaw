/**
 * The language menu always shows a language (2026-12-24: it was blank for zh-TW and fr browsers,
 * because the detected code was not one of the menu's values).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const loadI18n = require('./helpers/load-i18n');

const PUB = path.join(__dirname, '../../public');
const read = p => fs.readFileSync(path.join(PUB, p), 'utf8');

const BROWSERS = [
    ['zh-TW', 'zh'], ['zh-HK', 'zh'], ['zh-Hant', 'zh'], ['zh-Hant-TW', 'zh'], ['zh-Hant-HK', 'zh'], ['zh-MO', 'zh'], ['zh', 'zh'],
    ['zh-CN', 'zh-CN'], ['zh-SG', 'zh-CN'], ['zh-Hans', 'zh-CN'], ['zh-Hans-CN', 'zh-CN'], ['zh-Hans-HK', 'zh-CN'],
    ['en-US', 'en'], ['ja-JP', 'ja'], ['ko', 'ko'], ['fr', 'fr'], ['fr-CA', 'fr'], ['de-AT', 'de'], ['es-419', 'es'],
    ['pt-BR', 'pt'], ['in', 'id'], ['id-ID', 'id'], ['ms-MY', 'ms'], ['hi-IN', 'hi'], ['ar-EG', 'ar'], ['th', 'th'], ['vi-VN', 'vi'],
    // not on the site: English
    ['it-IT', 'en'], ['ru', 'en'], ['my', 'en'], ['fil-PH', 'en'], ['', 'en'],
];

function fakeSelect() {
    return {
        options: [],
        listeners: {},
        chosen: '',
        replaceChildren(...options) { this.options = options; },
        addEventListener(type, fn) { this.listeners[type] = fn; },
        // like a browser: a value without an option leaves the menu blank
        set value(v) { this.chosen = this.options.some(o => o.value === v) ? v : ''; },
        get value() { return this.chosen; },
    };
}

describe('language of a new visitor', () => {
    test.each(BROWSERS)('browser %s -> %s, and the menu shows it', (language, expected) => {
        const { i18n, TRANSLATIONS } = loadI18n({ language });
        expect(i18n.lang).toBe(expected);
        expect(TRANSLATIONS[expected]).toBeDefined();
        const select = fakeSelect();
        i18n.bindLanguageSelect(select);
        expect(select.value).toBe(expected);
        expect(select.options.find(o => o.value === expected).textContent).toBeTruthy();
    });

    test.each([['zh-TW', 'zh'], ['zh-Hant-HK', 'zh'], ['fr', 'fr'], ['it', 'ja']])('saved choice %s -> %s', (saved, expected) => {
        expect(loadI18n({ language: 'ja', saved }).i18n.lang).toBe(expected);
    });

    test('?lang=zh-TW is understood and saved under our own code', () => {
        const { i18n, storage } = loadI18n({ search: '?lang=zh-TW' });
        expect(i18n.lang).toBe('zh');
        expect(storage.get('eclaw-language')).toBe('zh');
    });
});

describe('language menu', () => {
    test('offers every dictionary once (zh-TW is part of zh)', () => {
        const { I18n, TRANSLATIONS } = loadI18n();
        const codes = I18n.languages.map(([code]) => code);
        expect([...codes].sort()).toEqual(Object.keys(TRANSLATIONS).filter(l => l !== 'zh-TW').sort());
        expect(I18n.languages.find(([code]) => code === 'en')[1]).toBe('English');
    });

    test('choosing a language switches, saves and follows later changes', () => {
        const { i18n, storage, document } = loadI18n({ language: 'zh-TW' });
        const select = fakeSelect();
        i18n.bindLanguageSelect(select);
        select.value = 'fr';
        select.listeners.change();
        expect(i18n.lang).toBe('fr');
        expect(storage.get('eclaw-language')).toBe('fr');
        expect(document.documentElement.lang).toBe('fr');
        i18n.setLanguage('zh-HK');
        expect(select.value).toBe('zh');
        expect(document.documentElement.lang).toBe('zh-TW');
        i18n.setLanguage('it');
        expect(i18n.lang).toBe('zh');
    });

    test('login and settings use the shared list and matcher, not their own', () => {
        const login = read('portal/index.html');
        expect(login).toContain("i18n.bindLanguageSelect(document.getElementById('languageSelect'))");
        expect(login).not.toMatch(/<option value="(zh|ja|en)"/);
        const settings = read('portal/settings.html');
        const src = settings.match(/function renderLanguageChips\(lang\) \{[\s\S]*?\n {8}\}/)[0];
        const { I18n } = loadI18n();
        for (const [language, expected] of BROWSERS) {
            const box = {};
            vm.runInNewContext(`${src}; renderLanguageChips(lang)`, { I18n, lang: language, document: { getElementById: () => box } });
            expect(box.innerHTML.match(/class="chip active" onclick="setLanguage\('([^']+)'\)"/g)).toHaveLength(1);
            expect(box.innerHTML).toContain(`class="chip active" onclick="setLanguage('${expected}')"`);
        }
    });

    test('privacy policy: same rules, limited to the languages it has', () => {
        const html = read('privacy-policy.html');
        const src = html.match(/function matchLang\(raw\) \{[\s\S]*?\n {8}\}/)[0];
        const has = new Set([...html.matchAll(/<div data-lang="([^"]+)"/g)].map(m => m[1]));
        const options = [...html.matchAll(/<option value="([^"]+)"/g)].map(m => m[1]);
        expect([...has].sort()).toEqual([...options].sort());
        const { I18n } = loadI18n();
        const match = raw => vm.runInNewContext(`${src}; matchLang(raw)`, {
            raw, CSS: { escape: v => v }, document: { querySelector: q => has.has(q.match(/"([^"]*)"/)[1]) || null },
        });
        for (const [language] of BROWSERS) {
            const code = I18n.matchLanguage(language);
            const here = code === 'zh' ? 'zh-TW' : code;
            expect([language, match(language)]).toEqual([language, has.has(here) ? here : null]);
        }
    });

    test('no other page keeps its own copy of the browser-language rules', () => {
        const pages = fs.readdirSync(path.join(PUB, 'portal')).filter(f => f.endsWith('.html')).map(f => `portal/${f}`)
            .concat('landing.html', 'enterprise.html', 'promo.html', 'arena/index.html', 'arena/exam.html');
        const own = pages.filter(p => /<option value="zh(-TW)?"/.test(read(p)) || /i18n\.setLanguage\(this\.value\)/.test(read(p)));
        expect(own).toEqual([]);
    });
});
