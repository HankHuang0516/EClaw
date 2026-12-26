'use strict';
// What a link or a share button fills in for the visitor is in the visitor's language:
// the letter behind 「寫信給我們」 was written in English for everyone (2026-12-26).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUBLIC = path.join(__dirname, '../../public');
const read = (file) => fs.readFileSync(path.join(PUBLIC, file), 'utf8');

// The dictionary with one link on the page, given as its HTML tag.
const start = (tag = '') => {
    const attributes = Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value.replace(/&amp;/g, '&')]));
    const a = { getAttribute: name => attributes[name], setAttribute(name, value) { attributes[name] = value; } };
    const document = { documentElement: {}, addEventListener() {}, querySelectorAll: query => (tag && query === '[data-i18n-query]' ? [a] : []) };
    const sandbox = { document, console, URLSearchParams, localStorage: { getItem: () => null, setItem() {} }, navigator: { language: 'en' }, location: { search: '' }, fetch: () => Promise.resolve({}) };
    vm.runInNewContext(`${read('shared/i18n.js')}\n;globalThis.out = { i18n, I18n };`, sandbox);
    return { ...sandbox.out, a };
};
const link = (file, pattern) => read(file).match(/<a [^>]*>/g).filter(tag => pattern.test(tag));

describe('text filled in for the visitor', () => {
    const LINKS = [
        ['portal/stories/index.html', /mailto:[^"]*\?/, 1, ['subject', 'body']],
        ['portal/delete-account.html', /mailto:[^"]*\?/, 2, ['subject']],
        ['portal/about-founder.html', /intent\/tweet/, 1, ['text']],
    ];

    test.each(LINKS)('%s follows the page language', (file, pattern, count, names) => {
        const tags = link(file, pattern);
        expect(tags).toHaveLength(count);
        for (const tag of tags) {
            const { i18n, I18n, a } = start(tag);
            const inHtml = a.getAttribute('href');
            const values = () => names.map(name => new URL(a.getAttribute('href')).searchParams.get(name));
            const english = (i18n.setLanguage('en'), values());
            expect(a.getAttribute('href')).toBe(inHtml); // the HTML itself holds the English text
            for (const [code] of I18n.languages.filter(([c]) => c !== 'en')) {
                i18n.setLanguage(code);
                const now = values();
                now.forEach((value, i) => {
                    expect(value).toBeTruthy();
                    expect(value).not.toBe(english[i]);
                });
                expect(new URL(a.getAttribute('href')).searchParams.get('url')).toBe(new URL(inHtml).searchParams.get('url'));
            }
            i18n.setLanguage('en');
            expect(a.getAttribute('href')).toBe(inHtml);
        }
    });

    test('every link that fills in text is translated', () => {
        const pages = fs.readdirSync(PUBLIC, { recursive: true }).map(String)
            .filter(file => file.endsWith('.html') && !/node_modules|admin/.test(file));
        const bare = pages.flatMap(file => (read(file).match(/<a [^>]*>/g) || [])
            .filter(tag => /href="(mailto:[^"]*\?|https:\/\/(twitter|x)\.com\/intent)/.test(tag) && !/data-i18n-query/.test(tag))
            .map(tag => `${file}: ${tag}`));
        expect(bare).toEqual([]);
    });

    test('share buttons take their text from the dictionary', () => {
        expect(read('portal/community.html')).toMatch(/title: i18n\.t\('invite_share_title'\),\s*text: i18n\.t\('invite_share_text'\)/);
        expect(read('arena/exam.html')).toContain("i18n.t('arena_share_text', { total, grade })");
        const files = read('portal/files.html');
        expect(files).not.toMatch(/'Photo' : 'Voice'|📷 照片/);
    });
});

test('the chat page names who runs it', () => {
    const { i18n } = start();
    i18n.setLanguage('zh');
    expect(i18n.t('sc_powered_by')).toBe('服務提供：');
    expect(i18n.t('sc_cta_create_bot')).toBe('想要自己的 AI 助手嗎？註冊免費，接上你自己的機器人就能開始聊天。');
    i18n.setLanguage('zh-CN');
    expect(i18n.t('sc_powered_by')).toBe('服务提供：');
});
