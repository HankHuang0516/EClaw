/** What visitors read: no engineering terms in the game's support section, how to start the AI test, whole labels on the star map. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pub = (...p) => fs.readFileSync(path.join(__dirname, '../../public', ...p), 'utf8');
const GUIDE = 'AiHankApps/guides/paper-flick-soldiers';
const LANGS = ['en', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'ms', 'es', 'fr', 'de', 'pt', 'hi', 'ar'];

describe('Paper Flick Soldiers support section', () => {
    const page = pub(GUIDE, 'index.html');
    const dictionary = (lang) => {
        const window = {};
        vm.runInNewContext(pub(GUIDE, 'i18n', `${lang}.js`), { window });
        return window.COOP_I18N_DICT[lang];
    };

    test.each(['zh', ...LANGS])('%s: no engineering terms', (lang) => {
        const text = lang === 'zh' ? page : JSON.stringify(dictionary(lang));
        expect(text.match(/Crashlytics|\bNDK\b|HTTPS|授權管理者|授权管理者/g)).toBeNull();
    });

    test('still says what is sent, to whom and that it is optional, in every language', () => {
        const items = page.slice(page.indexOf('id="privacy"')).match(/<ul>([\s\S]*?)<\/ul>/)[1].match(/<li>[^<]+/g).map(t => t.slice(4));
        expect(items[1]).toMatch(/安裝代號.*Google/);
        expect(items[2]).toMatch(/自己決定.*加密/);
        for (const lang of LANGS) for (const item of items) {
            expect([lang, item, Boolean(dictionary(lang)[item.replace(/1\.0\.\d/, '{v}')])]).toEqual([lang, item, true]);
        }
    });
});

test('the AI test page names the button to press, in every language', () => {
    const src = pub('shared/i18n.js');
    const all = (key) => [...src.matchAll(new RegExp(`"${key}":\\s*"([^"]*(?:\\\\"[^"]*)*)"`, 'g'))].map(m => m[1]);
    const intro = all('arena_subtitle'), button = all('arena_generate');
    expect(intro).toHaveLength(LANGS.length + 1);
    intro.forEach((text, i) => expect(text).toContain(button[i].replace('🎯 ', '')));
});

test('star map: every place a label can take is inside the picture', () => {
    const src = pub('AiHankApps/shared/agents-universe.js');
    const line = src.match(/const keepIn = (.*?);\s+\/\//)[1];
    const keepIn = vm.runInNewContext(`(W, H) => ${line}`)(334, 666);
    expect([...keepIn(-18, 340, 105, 20)]).toEqual([4, 340]);
    expect([...keepIn(300, 700, 105, 20)]).toEqual([225, 642]);
    expect([...keepIn(50, 60, 105, 20)]).toEqual([50, 60]);
    expect(src).toMatch(/const sunCand = .*\.map\(\(\[x, y\]\) => keepIn\(x, y, sw, sh\)\);/);
    expect(src).toContain('|| keepIn(...cand[0], w, h)');
});
