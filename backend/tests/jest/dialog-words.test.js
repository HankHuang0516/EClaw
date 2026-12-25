/**
 * The windows that ask before something happens: their title, text and buttons are in all 15 languages.
 */
const fs = require('fs');
const path = require('path');
const { TRANSLATIONS } = require('./helpers/load-i18n')();

const PUBLIC = path.join(__dirname, '../../public');
const files = ['portal', 'portal/shared', 'shared'].flatMap(dir => fs.readdirSync(path.join(PUBLIC, dir))
    .filter(name => /\.(js|html)$/.test(name) && name !== 'i18n.js').map(name => path.join(PUBLIC, dir, name)));
const LANGUAGES = Object.keys(TRANSLATIONS).filter(lang => !['en', 'zh-TW'].includes(lang));   // zh-TW falls back to zh
const BUTTON = /data-i18n="([\w.]+)"[^>]*>\s*(?:Cancel|OK|Confirm|Delete|Archive|Close|Save|Continue)\s*</g;

/** What is between the brackets of each showConfirm(…), showPrompt(…) and showAlert(…). */
function calls(source) {
    return [...source.matchAll(/\bshow(?:Confirm|Prompt|Alert)\(/g)].map(match => {
        let end = match.index + match[0].length, open = 1;
        while (open && end < source.length) { if (source[end] === '(') open++; if (source[end] === ')') open--; end++; }
        return source.slice(match.index, end);
    });
}

test('every word of a window that asks is translated', () => {
    const keys = new Set();
    for (const file of files) {
        const source = fs.readFileSync(file, 'utf8');
        for (const [key] of source.matchAll(/\bdialog_\w+/g)) keys.add(key);
        for (const [, key] of source.matchAll(BUTTON)) keys.add(key);
        for (const call of calls(source)) for (const [, key] of call.matchAll(/\w*t\(\s*['"](\w+)['"]/gi)) keys.add(key);
    }
    expect(keys.size).toBeGreaterThan(60);
    const left = [];
    for (const key of keys) for (const lang of LANGUAGES) {
        const text = TRANSLATIONS[lang][key];
        if (!text || (text === TRANSLATIONS.en[key] && text !== 'OK')) left.push(`${lang} ${key}`);
    }
    expect(left).toEqual([]);
});
