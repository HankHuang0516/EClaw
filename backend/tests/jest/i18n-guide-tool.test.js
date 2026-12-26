/**
 * scripts/i18n-guide.js writes translated guide pages into i18n.js. A mistake there reaches every reader of
 * that language, so it must refuse broken texts and touch nothing but the texts it was given.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { pagesOf, untranslated, parseLines, checkText, writeTexts } = require('../../scripts/i18n-guide');

describe('which texts are left', () => {
    const html = `
        <button class="info-tab" data-info-tab="faq">FAQ</button>
        <button class="info-tab" data-info-tab="old" data-i18n="tab_old" hidden>Old</button>
        <div class="info-panel" id="panel-guide"><i data-i18n="a"></i>
          <!-- <div class="guide-panel" id="guide-closed"><i data-i18n="closed"></i></div> -->
          <div class="guide-panel" id="guide-one"><i data-i18n="b" data-i18n-title="c"></i></div></div>
        <div class="info-panel" id="panel-old"><div class="guide-panel" id="guide-under-old"><i data-i18n="d"></i></div></div>`;

    test('pages nobody can open are left out', () => {
        expect(pagesOf(html).map(p => [p.id, p.keys])).toEqual([['panel-guide', ['a']], ['guide-one', ['b', 'c']]]);
    });

    test('the real guide has its pages', () => {
        const pages = pagesOf(fs.readFileSync(path.join(__dirname, '../../public/portal/info.html'), 'utf8'));
        expect(pages.map(p => p.id)).toEqual(expect.arrayContaining(['panel-quickstart', 'guide-features', 'panel-faq', 'guide-mission-overview']));
        expect(pages.map(p => p.id)).not.toContain('panel-release-notes');
    });

    test('a short word counts when the other languages translate it', () => {
        const T = { en: { all: 'All', api: 'API', code: '<code>GET /users</code>', page: 'Open the page' }, pt: { all: 'All', api: 'API', code: '<code>GET /users</code>' } };
        for (const l of ['zh', 'ja', 'ko', 'th', 'vi', 'id', 'fr', 'es']) T[l] = { all: `${l}!`, api: 'API' };
        expect(['all', 'api', 'code', 'page'].filter(k => untranslated(T, 'pt', k))).toEqual(['all', 'page']);
    });
});

describe('what may be written', () => {
    const en = 'Open <a href="settings.html">Settings</a>, run <code>npm start</code> and wait {n} of 1,000 seconds';
    test.each([
        ['a good text', 'Abra <a href="settings.html">Configurações</a>, rode <code>npm start</code> e espere {n} de 1.000 segundos', 0, 0],
        ['a changed link', 'Abra <a href="config.html">Configurações</a>, rode <code>npm start</code> e espere {n} de 1.000 segundos', 1, 0],
        ['translated code', 'Abra <a href="settings.html">Configurações</a>, rode <code>npm iniciar</code> e espere {n} de 1.000 segundos', 1, 0],
        ['a lost placeholder', 'Abra <a href="settings.html">Configurações</a>, rode <code>npm start</code> e espere 1.000 segundos', 1, 0],
        ['another number', 'Abra <a href="settings.html">Configurações</a>, rode <code>npm start</code> e espere {n} de 100 segundos', 0, 1],
    ])('%s', (_, text, errors, warnings) => {
        const result = checkText(en, text);
        expect([result.errors.length, result.warnings.length]).toEqual([errors, warnings]);
    });
    test('an unknown key and an empty text are refused', () => {
        expect(checkText(undefined, 'x').errors).toHaveLength(1);
        expect(checkText('Hello', ' ').errors).toHaveLength(1);
    });
});

describe('writing', () => {
    const source = 'const TRANSLATIONS = {\n    en: {\n        "a": "One {n}",\n        "b": "Two",\n    },\n    "pt-BR": {\n        "a": "One {n}",\n        "a": "One {n}",\n    },\n};\nconst I18n = 1;\n';
    const read = (s) => new Function(`${s}; return TRANSLATIONS;`)();

    test('changes one language, every copy of a key, and adds missing ones', () => {
        const T = read(writeTexts(source, 'pt-BR', { a: 'Um "{n}" }', b: 'Dois' }));
        expect(T['pt-BR']).toEqual({ a: 'Um "{n}" }', b: 'Dois' });
        expect(T.en).toEqual({ a: 'One {n}', b: 'Two' });
    });
    test('an unknown language is refused', () => expect(() => writeTexts(source, 'xx', { a: 'b' })).toThrow('no such language'));
});

test('"key = text" lines keep an = in the text and skip headings', () => {
    expect(parseLines('## page\r\na = x = y\r\n\r\nb = <a href="z">z</a>')).toEqual({ a: 'x = y', b: '<a href="z">z</a>' });
});

// ── No hardcoded Chinese on the Codex Channel guide page (board #1175) ────────
// The page's Chinese must live in i18n.js behind a data-i18n key (or data-i18n-alt
// for an image alt), so switching language never shows Chinese. Code blocks and
// <code>/<pre> are never translated (see docs/i18n-guide.md) and are excluded.
describe('Codex Channel guide page has no hardcoded Chinese', () => {
    const loadI18n = require('./helpers/load-i18n');
    const LANGS = ['en', 'zh', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'fr', 'es', 'de', 'pt', 'ms', 'hi', 'ar'];
    const HAN = /[\u3400-\u9fff]/;
    const html = fs.readFileSync(path.join(__dirname, '../../public/portal/info.html'), 'utf8');
    const { TRANSLATIONS } = loadI18n();

    // Chinese text is covered when it sits inside an element carrying data-i18n*.
    // Code blocks and <code>/<pre> hold code and are excluded, not translated.
    function uncoveredChinese(panelHtml) {
        const clean = panelHtml
            .replace(/<div class="code-block">[\s\S]*?<\/div>/g, m => ' '.repeat(m.length))
            .replace(/<code\b[^>]*>[\s\S]*?<\/code>/g, m => ' '.repeat(m.length))
            .replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/g, m => ' '.repeat(m.length));
        const tokens = clean.split(/(<[^>]+>)/);
        const stack = [];
        const uncovered = [];
        for (const tok of tokens) {
            if (!tok) continue;
            if (tok.startsWith('<')) {
                if (tok.startsWith('</')) { stack.pop(); continue; }
                if (tok.startsWith('<!--') || tok.endsWith('/>')) continue;
                stack.push({ covered: /data-i18n/.test(tok) });
            } else if (HAN.test(tok) && !stack.some(el => el.covered)) {
                uncovered.push(tok.trim());
            }
        }
        return uncovered;
    }

    function panelHtml(id) {
        const start = html.indexOf(`id="${id}"`);
        const open = html.lastIndexOf('<div', start);
        let depth = 0;
        const re = /<(\/?)div\b[^>]*>/g;
        re.lastIndex = open;
        let m;
        while ((m = re.exec(html))) {
            depth += m[1] ? -1 : 1;
            if (depth === 0) return html.slice(open, re.lastIndex);
        }
        throw new Error(`panel ${id} not closed`);
    }

    test('Codex Channel page: no Chinese outside data-i18n elements and code blocks', () => {
        expect(uncoveredChinese(panelHtml('guide-codex-channel'))).toEqual([]);
    });

    // Commands are shown as they are in every language, so they must not carry Chinese either.
    test('Codex Channel page: no Chinese inside code blocks', () => {
        const blocks = panelHtml('guide-codex-channel').match(/<div class="code-block">[\s\S]*?<\/div>/g) || [];
        expect(blocks.length).toBeGreaterThan(0);
        expect(blocks.filter(b => HAN.test(b))).toEqual([]);
    });

    // Arabic reads right to left, commands do not: "-H" and "\\" would jump to the wrong side.
    test('code blocks stay left to right on Arabic pages', () => {
        const css = fs.readFileSync(path.join(__dirname, '../../public/portal/shared/style.css'), 'utf8');
        const rule = css.match(/\[dir="rtl"\] :is\(pre, \.code-block, code[^{]*\{([^}]*)\}/);
        expect(rule).not.toBeNull();
        expect(rule[1]).toMatch(/direction:\s*ltr/);
    });

    test('Codex Channel page: every key exists in all 15 languages', () => {
        const pages = pagesOf(html);
        const codex = pages.find(p => p.id === 'guide-codex-channel');
        expect(codex).toBeDefined();
        expect(codex.keys.length).toBeGreaterThan(0);
        for (const key of codex.keys) {
            for (const lang of LANGS) {
                expect(TRANSLATIONS[lang][key]).toBeDefined();
            }
        }
    });

    test('quickstart slide alt texts are wired for translation', () => {
        for (const key of ['qs_slide_quickstart_alt', 'qs_slide_performance_alt', 'qs_slide_integration_alt']) {
            expect(html).toContain(`data-i18n-alt="${key}"`);
            for (const lang of LANGS) {
                expect(TRANSLATIONS[lang][key]).toBeDefined();
            }
        }
    });
});
