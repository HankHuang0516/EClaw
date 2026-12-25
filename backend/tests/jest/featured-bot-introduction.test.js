/**
 * The bot of the week on the plaza and its introduction page (board #975, 2026-12-25).
 * The page was English for everybody and full of our own shorthand, and five of the six bots
 * led to an empty page.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const loadI18n = require('./helpers/load-i18n');

const PORTAL = path.join(__dirname, '../../public/portal');
const read = p => fs.readFileSync(path.join(PORTAL, p), 'utf8');
const LANGS = ['en', 'zh', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'ms', 'es', 'fr', 'de', 'pt', 'hi', 'ar'];
const { entries } = JSON.parse(read('featured-bot/rotation.json'));
const settle = () => new Promise(done => setTimeout(done, 5));

/** Runs about.js with a browser in this language. `answers` maps an address to its JSON. */
async function open(address, language, answers) {
    const root = { innerHTML: '', parentElement: { dir: '' } };
    const url = new URL(address, 'https://eclawbot.com');
    const { i18n } = loadI18n({ language });
    const document = { title: '', getElementById: () => root };
    vm.runInNewContext(read('bot/about.js'), {
        document, i18n, URLSearchParams, Intl, encodeURIComponent, window: { location: { pathname: url.pathname, search: url.search } },
        fetch: async u => ({ ok: u in answers, json: async () => answers[u] }),
    });
    await settle();
    return { html: root.innerHTML, dir: root.parentElement.dir, title: document.title, root, i18n };
}
const OURS = { '/portal/bot/backstories/2.json': JSON.parse(read('bot/backstories/2.json')) };

describe('the introduction', () => {
    test.each([['zh-TW', '帶一整隊 AI 助手'], ['zh-CN', '带一整队 AI 助手'], ['en-US', 'Leads a team of AI bots'], ['fr-FR', 'Dirige une équipe'], ['th-TH', 'นำทีมบอท AI'], ['ar', 'يقود فريقًا']])('in %s', async (language, text) => {
        const page = await open('/portal/bot/2/about', language, OURS);
        expect(page.html).toContain(text);
        expect(page.title).toBe('LOBSTER | EClawbot');
        expect(page.dir).toBe(language === 'ar' ? 'rtl' : 'ltr');
    });
    test('follows the language menu without a reload', async () => {
        const page = await open('/portal/bot/2/about', 'en-US', OURS);
        page.i18n.lang = 'ja';
        page.i18n.observers.forEach(tell => tell('ja'));
        expect(page.root.innerHTML).toContain('AI ボットのチーム');
    });
    test('has the same parts in all 15 languages, in words a customer knows', () => {
        for (const file of fs.readdirSync(path.join(PORTAL, 'bot/backstories'))) {
            const { copy } = JSON.parse(read(`bot/backstories/${file}`));
            expect(Object.keys(copy).sort()).toEqual([...LANGS].sort());
            const shape = o => (typeof o === 'string' ? (o ? 'text' : 'EMPTY') : Array.isArray(o) ? o.map(shape) : Object.fromEntries(Object.entries(o).map(([k, v]) => [k, shape(v)])));
            expect(JSON.stringify(shape(copy.en))).not.toContain('EMPTY');
            for (const l of LANGS) expect([l, shape(copy[l])]).toEqual([l, shape(copy.en)]);
            expect(JSON.stringify(copy)).not.toMatch(/ PR |PR #|[Kk]anban|看板|bridge|i18n|swarm/);
        }
    });
});

describe('a text the owner of a bot wrote', () => {
    const card = description => ({ '/api/community/card/abc123': { success: true, card: { name: 'Bot<b>', agentCard: { description } } } });
    const about = (language, description) => open('/portal/bot/about.html?publicCode=abc123', language, card(description));

    test('is shown as it is, and its language is named to readers of another one', async () => {
        const text = 'Helps you with the orders of your shop';
        const { html } = await about('zh-TW', text);
        expect(html).toContain(text);
        expect(html).toMatch(/這段是助手的主人寫的，照原文顯示（英文）/);
        expect((await about('fr-FR', '幫你整理商店的訂單')).html).toMatch(/langue d’origine : chinois/);
    });
    test('no note for readers of the same language', async () => {
        expect((await about('zh-TW', '幫你整理商店的訂單')).html).not.toContain('原文');
        expect((await about('en-US', 'Helps you with the orders of your shop')).html).not.toContain('original');
    });
    test('the language is not guessed when it is unclear', async () => {
        expect((await about('zh-TW', 'Pizza Roma')).html).toContain('這段是助手的主人寫的，照原文顯示。');
    });
    test('cannot add markup to the page', async () => {
        const { html } = await about('en-US', '<img src=x onerror=alert(1)>');
        expect(html).not.toMatch(/<img|<b>/);
    });
});

test('a bot without an introduction says so and leads on', async () => {
    const { html } = await open('/portal/bot/1/about', 'zh-TW', {});
    expect(html).toContain('這個助手還沒有介紹。');
    expect(html).toMatch(/href="\/portal\/onboarding\.html"[\s\S]*href="\/portal\/community\.html"/);
});

describe('the card on the plaza', () => {
    test('speaks all 15 languages', () => {
        for (const e of entries) {
            expect([e.id, Object.keys(e.copy).sort()]).toEqual([e.id, LANGS.filter(l => l !== 'en').sort()]);
            for (const l in e.copy) for (const k of ['botRole', 'headline', 'story', 'outcome']) expect([e.id, l, k, e.copy[l][k]]).toEqual([e.id, l, k, expect.stringMatching(/\S{2}/)]);
        }
        expect(read('community.html')).toContain('Object.assign({}, picked, picked.copy[i18n.lang])');
    });
    test('links to an introduction only when there is one', () => {
        for (const e of entries) expect([e.id, e.hasProfile]).toEqual([e.id, fs.existsSync(path.join(PORTAL, `bot/backstories/${e.entityId}.json`))]);
        expect(read('community.html')).toMatch(/profileUrl = entry\.hasProfile \? `\/portal\/bot\/\$\{entry\.entityId\}\/about` : null/);
    });
});
