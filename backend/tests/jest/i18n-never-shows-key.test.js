/**
 * A missing translation must never put its key on the page. On 2026-12-24 /arena showed
 * "arena_comments_empty": the browser had yesterday's i18n.js and t() returned the key.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUB = path.join(__dirname, '../../public');
const SRC = fs.readFileSync(path.join(PUB, 'shared/i18n.js'), 'utf8');

function boot(lang, els = {}) {
    const warned = [];
    const ctx = {
        localStorage: { getItem: () => null, setItem() {} },
        navigator: { language: lang },
        document: { addEventListener() {}, querySelectorAll: sel => els[sel] || [], documentElement: {} },
        fetch: () => Promise.resolve(),
        console: { warn: m => warned.push(m) },
    };
    vm.createContext(ctx);
    vm.runInContext(SRC, ctx);
    return { i18n: ctx.i18n, warned };
}
const el = (attrs, extra = {}) => ({
    tagName: 'P', innerHTML: '原本的字', placeholder: '', title: '',
    getAttribute: a => (a in attrs ? attrs[a] : null), hasAttribute: a => a in attrs,
    setAttribute(a, v) { attrs[a] = v; }, ...extra,
});

describe.each(['en', 'zh-TW', 'zh-CN', 'ja', 'de'])('%s', lang => {
    test('t() gives the fallback or nothing, never the key', () => {
        const { i18n, warned } = boot(lang);
        expect(i18n.t('no_such_key')).toBe('');
        expect(i18n.t('no_such_key', '備用的字')).toBe('備用的字');
        expect(i18n.t('no_such_key', { name: 'A' }, 'Hi {name}')).toBe('Hi A');
        expect(i18n.t('no_such_key', undefined)).toBe('');
        expect(warned).toEqual(['[i18n] missing key: no_such_key']);
    });

    test('a key that exists is unaffected', () => {
        const { i18n } = boot(lang);
        expect(i18n.t('arena_comments_empty')).not.toBe('');
        expect(i18n.t('arena_comments_empty')).not.toContain('_');
        expect(i18n.t('arena_comments_empty', '備用')).not.toBe('備用');
    });

    test('apply() keeps the text already in the page', () => {
        const text = el({ 'data-i18n': 'no_such_key' });
        const input = el({ 'data-i18n-placeholder': 'no_such_key' }, { tagName: 'INPUT', placeholder: '原本的提示' });
        const titled = el({ 'data-i18n-title': 'no_such_key' }, { title: '原本的標題' });
        const labelled = el({ 'data-i18n-aria-label': 'no_such_key', 'aria-label': '原本的說明' });
        boot(lang, {
            '[data-i18n]': [text], '[data-i18n-placeholder]': [input], '[data-i18n-title]': [titled], '[data-i18n-aria-label]': [labelled],
        }).i18n.apply();
        expect(text.innerHTML).toBe('原本的字');
        expect(input.placeholder).toBe('原本的提示');
        expect(titled.title).toBe('原本的標題');
        expect(labelled.getAttribute('aria-label')).toBe('原本的說明');
    });
});

test('page helpers do not fall back to the key either', () => {
    const bad = [];
    (function walk(dir) {
        for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, f.name);
            if (f.isDirectory()) { if (!/^(AiHankApps|assets|companions)$/.test(f.name)) walk(p); continue; }
            if (!/\.(html|js)$/.test(f.name) || p.endsWith('shared/i18n.js')) continue;
            fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
                // "fallback || key", "i18n.t(k) : k", "=== key ? fallback" without an empty check
                if (/\b(fallback|fb) \|\| k(ey)?\b|i18n\.t\(k(ey)?\) : k(ey)?\b|i18n\.t\(k(ey)?\) : (fallback|fb)\b/.test(line)) {
                    bad.push(`${path.relative(PUB, p)}:${i + 1}`);
                }
            });
        }
    })(PUB);
    expect(bad).toEqual([]);
});
