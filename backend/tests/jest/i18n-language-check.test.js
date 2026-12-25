/**
 * scripts/i18n-language-check.js (board #975, 2026-12-25).
 *
 * French, Vietnamese and Thai visitors got about 30 Arabic sentences each, every Spanish label ended
 * in "...", and Malay, Hindi and Arabic visitors read "arena lb tajuk". Nothing in CI looked at the
 * language of a text, only at its letters and only for new entries.
 */
'use strict';

const { check, run } = require('../../scripts/i18n-language-check');

const kinds = (translations) => check('test', translations).map(p => `${p.kind} ${p.lang}.${p.key}`);
const EN = {
    proxy: 'Setup guide: <a href="#guide/proxy">Proxy Window full tutorial</a>',
    ask: 'What do you want to do?',
    empty: 'No friend requests yet, share your card first',
    exam_lb_title: 'Leaderboard',
    brand: 'Claude Code Channel',
    cmd: 'openclaw gateway status',
};

describe('wrong texts are found', () => {
    test.each([
        ['Arabic in French', { fr: { proxy: 'إعداد Proxy' } }, 'script fr.proxy'],
        ['Chinese in Thai', { th: { proxy: '← 返回功能介紹' } }, 'script th.proxy'],
        ['a Russian word in Malay', { ms: { proxy: 'Panduan внимание' } }, 'script ms.proxy'],
        ['Chinese characters inside Korean', { ko: { proxy: '봇绑定 안내서입니다' } }, 'script ko.proxy'],
        ['an Indonesian sentence in Portuguese', { id: { empty: 'Belum ada permintaan teman, bagikan kartumu dulu' }, pt: { empty: 'Belum ada permintaan teman, bagikan kartumu dulu' } }, 'copy pt.empty'],
        ['a Spanish text with stray dots', { es: { ask: '¿Qué quieres hacer?...' } }, 'cut es.ask'],
        ['a text that stops inside a tag', { de: { proxy: 'Anleitung: <a href=' } }, 'cut de.proxy'],
        ['a text that stops inside a quotation', { ar: { ask: 'اسأل "' } }, 'cut ar.ask'],
        ['the entry name instead of the text', { ms: { exam_lb_title: 'exam lb tajuk' } }, 'key ms.exam_lb_title'],
        ['a visible backslash', { fr: { ask: 'Cliquez sur \\"Ajouter\\" pour commencer' } }, 'escape fr.ask'],
        ['English left in German', { de: { empty: EN.empty } }, 'english de.empty'],
        ['an older English wording left in German', { de: { empty: 'No friend requests, share your card' } }, 'english de.empty'],
        ['English left in Japanese', { ja: { empty: 'Share your card' } }, 'english ja.empty'],
    ])('%s', (_, translations, expected) => {
        expect(kinds({ en: EN, ...translations })).toContain(expected);
    });
});

describe('right texts are left alone', () => {
    test.each([
        ['a real translation', { fr: { proxy: 'Guide : <a href="#guide/proxy">tutoriel complet de la fenêtre proxy</a>', ask: 'Que voulez-vous faire ?' } }],
        ['a product name and a command', { ja: { brand: EN.brand }, de: { brand: EN.brand, cmd: `<code>${EN.cmd}</code>` } }],
        ['a word that two languages share', { es: { brand: 'Plugins de canal' }, pt: { brand: 'Plugins de canal' } }],
        ['Indonesian and Malay, which share whole sentences', { id: { empty: 'Kongsi kad anda dahulu dengan rakan' }, ms: { empty: 'Kongsi kad anda dahulu dengan rakan' } }],
        ['kanji in Japanese and a German quotation', { ja: { ask: '何をしますか？' }, de: { ask: 'Was möchtest du „tun"' } }],
        ['price wording, which only the owner changes', { es: { borrow_btn_pay: 'Pagar...' } }],
    ])('%s', (_, translations) => {
        expect(kinds({ en: { ...EN, borrow_btn_pay: 'Pay' }, ...translations })).toEqual([]);
    });
});

describe('the dictionaries we ship', () => {
    const result = run();
    const list = (problems) => problems.map(p => `${p.id} [${p.kind}: ${p.why}] ${p.value.slice(0, 80)}`);

    test('all of them were read', () => {
        const dicts = new Set(result.problems.map(p => p.dict));
        expect([...dicts]).toEqual(expect.arrayContaining(['web']));
        expect(result.english.length).toBeGreaterThan(0);
    });
    test('no text is in the wrong language, cut off or an entry name', () => expect(list(result.wrong)).toEqual([]));
    test('no new text is left in English', () => expect(list(result.newEnglish)).toEqual([]));
    test('translated texts are off the list (node backend/scripts/i18n-language-check.js --update)', () => expect(result.translated).toEqual([]));
});
