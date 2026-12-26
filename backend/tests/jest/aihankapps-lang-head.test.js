'use strict';

// 看板 #1069：作品集首頁、共好圈入口、共好圈規章帶 ?lang=xx 時，沒有執行 JS 的分享預覽和搜尋引擎
// 也要拿到那種語言的標題、說明、og、canonical 和 hreflang。這裡看的是正式程式回的原始 HTML。
require('./helpers/mock-setup');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const request = require('supertest');
const { LOCALES, PAGES, dictDir, normalizeLang, readDictionary, localizeHead } = require('../../aihankapps-lang-head');
const SHARE_TEXT = require('../../aihankapps-share-text');

const root = path.join(__dirname, '../../public/AiHankApps');
const source = page => fs.readFileSync(path.join(root, page, 'index.html'), 'utf8');
const CODES = ['en', 'zh-Hant', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'ms', 'es', 'fr', 'de', 'pt', 'hi', 'ar'];
const dictionary = (code, page) => (code === 'zh-Hant' ? null : readDictionary(path.join(root, dictDir(page), `${code}.js`)));
const plain = value => value.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function head(html) {
    const text = html.slice(0, html.indexOf('</head>'));
    const all = pattern => [...text.matchAll(pattern)].map(match => match[1]);
    const one = pattern => {
        const found = all(pattern);
        expect([pattern.source, found.length]).toEqual([pattern.source, 1]);
        return plain(found[0]);
    };
    const meta = name => one(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`, 'g'));
    return { text, all, one, meta };
}

let app;
beforeAll(() => { app = require('../../index'); });
const get = url => request(app).get(url);

test('15 種語言和前端的語言選單一致', () => {
    expect(LOCALES.map(locale => locale.code)).toEqual(CODES);
    const engine = fs.readFileSync(path.join(root, 'coop-leaderboard/coop-i18n.js'), 'utf8');
    const list = engine.slice(engine.indexOf('var LOCALES = ['), engine.indexOf('];'));
    expect([...list.matchAll(/code: '([\w-]+)'/g)].map(match => match[1])).toEqual(CODES);
    expect(new Set(LOCALES.map(locale => locale.ogLocale)).size).toBe(15);
});

// 頁面的標題或說明改了、字典沒跟著補，這裡就紅。
test.each(PAGES)('%s 的標題和說明 14 種譯文都在字典裡，沒有留著中文原句', page => {
    const seen = new Set();
    localizeHead(source(page), page, 'en', zh => { seen.add(zh); return zh; });
    seen.delete('AiHankApps'); // 網站名稱不翻
    expect(seen.size).toBeGreaterThanOrEqual(2);
    for (const code of CODES.filter(item => item !== 'zh-Hant')) {
        const all = dictionary(code, page);
        for (const zh of seen) {
            expect([code, zh, typeof all[zh]]).toEqual([code, zh, 'string']);
            if (code !== 'zh-CN') expect(all[zh].replace(/Muse ?共好圈/g, '')).not.toBe(zh.replace(/Muse ?共好圈/g, ''));
            expect(all[zh]).not.toMatch(/(?:NT|US)?\$\s*\d|€|£|¥/);
        }
    }
});

describe.each(PAGES)('%s', page => {
    test.each(CODES)('?lang=%s 的原始 HTML 就是那種語言', async code => {
        const res = await get(`/AiHankApps${page}?lang=${code}`).expect(200);
        const translated = zh => (code === 'zh-Hant' ? zh : dictionary(code, page)[zh] || zh);
        const shared = zh => (SHARE_TEXT[zh] && SHARE_TEXT[zh][code]) || translated(zh);
        const zh = head(source(page));
        const zhTitle = zh.one(/<title>([^<]*)<\/title>/g);
        const zhDescription = zh.meta('description');
        const zhOgDescription = zh.text.includes('"og:description"') ? zh.meta('og:description') : zhDescription;
        const url = `https://eclawbot.com/AiHankApps${page}`;
        const now = head(res.text);

        expect(now.one(/<html lang="([^"]+)"/g)).toBe(code);
        expect(now.one(/<html [^>]*dir="([^"]+)"/g)).toBe(code === 'ar' ? 'rtl' : 'ltr');
        expect(now.one(/<title[^>]*>([^<]*)<\/title>/g)).toBe(translated(zhTitle));
        expect(now.meta('description')).toBe(translated(zhDescription));
        expect(now.meta('og:title')).toBe(shared(zh.meta('og:title')));
        expect(now.meta('og:description')).toBe(shared(zhOgDescription));
        expect(now.meta('og:url')).toBe(`${url}?lang=${code}`);
        expect(now.meta('og:locale')).toBe(LOCALES.find(locale => locale.code === code).ogLocale);
        expect(now.all(/<meta property="og:locale:alternate" content="([^"]+)"/g)).toHaveLength(14);
        expect(now.meta('og:image')).toBe(zh.meta('og:image'));
        expect(now.one(/<link rel="canonical" href="([^"]+)"/g)).toBe(`${url}?lang=${code}`);
        expect([...now.text.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(match => [match[1], match[2]]))
            .toEqual([...CODES.map(item => [item, `${url}?lang=${item}`]), ['x-default', url]]);

        // 頁面本身每次都重新要，跟沒帶語言時一樣；內文一個字都沒動。
        expect(res.headers['cache-control']).toBe('no-store, no-cache, max-age=0, must-revalidate');
        expect(res.headers['cloudflare-cdn-cache-control']).toBe('no-store');
        expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
        const plainPage = await get(`/AiHankApps${page}`).expect(200);
        expect(res.text.slice(res.text.indexOf('</head>'))).toBe(plainPage.text.slice(plainPage.text.indexOf('</head>')));
    });

    test('沒帶 ?lang 或不在白名單裡：和原本的繁中頁一字不差，也不看裝置語言', async () => {
        const res = await get(`/AiHankApps${page}`).set('Accept-Language', 'ja').expect(200);
        expect(res.text).toContain('<html lang="zh-Hant">');
        expect(res.text).not.toMatch(/data-zh|og:locale|<link rel="alternate"/);
        expect(res.headers['cache-control']).toBe('no-store, no-cache, max-age=0, must-revalidate');
        expect(String(res.headers.vary || '')).not.toMatch(/accept-language/i);
        for (const query of ['?lang=', '?lang=xx', '?lang[a]=ja', '?lang=../../etc/passwd', '?lang=' + encodeURIComponent('"><script>alert(1)</script>'),
            '?lang=' + encodeURIComponent('__proto__'), '?lang=constructor']) {
            const other = await get(`/AiHankApps${page}${query}`).expect(200);
            expect([query, other.text === res.text]).toEqual([query, true]);
        }
    });
});

// 半形字寬：中日韓全形字算 2，疊在前一個字上的符號不算。
const width = text => [...text.replace(/\p{M}/gu, '')].reduce((sum, ch) => sum + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1), 0);
const UNOFFICIAL = { en: 'unofficial', 'zh-Hant': '非官方', 'zh-CN': '非官方', ja: '非公式', ko: '비공식', th: 'ไม่เป็นทางการ', vi: 'không chính thức', id: 'nonresmi',
    ms: 'tidak rasmi', es: 'no oficial', fr: 'non officielle', de: 'inoffizielle', pt: 'não oficial', hi: 'गैर-आधिकारिक', ar: 'غير رسمي' };

test.each(CODES)('分享卡 %s：標題不超過 60 個半形字寬，說明寫明非官方', async code => {
    for (const page of PAGES) {
        const now = head((await get(`/AiHankApps${page}?lang=${code}`).expect(200)).text);
        const title = now.meta('og:title');
        expect([page, title, width(title) <= 60]).toEqual([page, title, true]);
        if (!page.startsWith('/coop-leaderboard/')) continue; // 非官方聲明是共好圈的事
        const description = now.meta('og:description');
        expect([page, description.toLowerCase().includes(UNOFFICIAL[code])]).toEqual([page, true]);
        // 譯文版放在最前面，說明被截短也看得到。
        if (code !== 'zh-Hant' && page === '/coop-leaderboard/') expect(description.toLowerCase().indexOf(UNOFFICIAL[code])).toBeLessThan(30);
        expect(title + description).not.toMatch(/(?:NT|US)?\$\s*\d|€|£|¥/);
    }
});

test('短版譯文的鍵就是頁面現在的原文，14 種語言都有', () => {
    const coop = head(source('/coop-leaderboard/')), rules = head(source('/coop-leaderboard/rules/'));
    expect(Object.keys(SHARE_TEXT)).toEqual([coop.meta('og:title'), coop.meta('og:description'), rules.meta('og:title')]);
    for (const translations of Object.values(SHARE_TEXT)) expect(Object.keys(translations)).toEqual(CODES.filter(code => code !== 'zh-Hant'));
});

test('網址上的值不會出現在回應裡，常見寫法對到同一種語言', async () => {
    const res = await get('/AiHankApps/coop-leaderboard/?lang=' + encodeURIComponent('ja-"><img src=x onerror=1>')).expect(200);
    expect(res.text).not.toContain('onerror=1');
    for (const [value, code] of [['ja', 'ja'], ['JA', 'ja'], ['ja-JP', 'ja'], ['pt_BR', 'pt'], ['in', 'id'], ['zh', 'zh-Hant'], ['zh-TW', 'zh-Hant'],
        ['zh-HK', 'zh-Hant'], ['zh-cn', 'zh-CN'], ['zh-Hans-TW', 'zh-CN'], ['zh-CN-u-nu-hanidec', 'zh-CN'], [['ko', 'ja'], 'ko'],
        ['xx', null], ['', null], [undefined, null], [{ a: 'ja' }, null], ['ja' + '-a'.repeat(40), null]]) {
        expect([value, normalizeLang(value)]).toEqual([value, code]);
    }
});

test('少了最後一條斜線的網址，轉址後語言還在', async () => {
    expect((await get('/AiHankApps?lang=ja').expect(308)).headers.location).toBe('/AiHankApps/?lang=ja');
    expect((await get('/AiHankApps').expect(308)).headers.location).toBe('/AiHankApps/');
    expect((await get('/AiHankApps?lang=//evil.example').expect(308)).headers.location).toBe('/AiHankApps/');
    expect((await get('/AiHankApps/coop-leaderboard?lang=ja').expect(301)).headers.location).toBe('/AiHankApps/coop-leaderboard/?lang=ja');
});

test('譯文裡的特殊字元會跳脫，原文裡的 $& 也不會被當成取代樣式', () => {
    const html = '<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n<title>原文</title>\n<meta name="description" content="說明">\n</head>\n<body></body>\n</html>';
    const out = localizeHead(html, '/', 'en', zh => `${zh}"><script>x</script> $& A&B`);
    expect(out).toContain('content="說明&quot;&gt;&lt;script&gt;x&lt;/script&gt; $&amp; A&amp;B"');
    expect(out).toContain('原文"&gt;&lt;script&gt;x&lt;/script&gt; $&amp; A&amp;B</title>'.replace('"', '&quot;'));
    expect(out).not.toContain('<script>x');
});

test('用日文網址打開後在頁面上改選英文，標題和說明會跟著換，不會停在日文', async () => {
    const res = await get('/AiHankApps/coop-leaderboard/?lang=ja').expect(200);
    const now = head(res.text);
    const script = now.all(/<script>(document\.addEventListener\("coop-lang-change"[\s\S]*?)<\/script>/g);
    expect(script).toHaveLength(1);
    const elements = [...now.text.matchAll(/<(title|meta)\b([^>]*) ?data-zh="([^"]*)"/g)].map(match => {
        const attributes = { 'data-zh': plain(match[3]) };
        return { tagName: match[1].toUpperCase(), attributes, getAttribute: name => attributes[name], setAttribute: (name, value) => { attributes[name] = value; } };
    });
    expect(elements).toHaveLength(5); // title、description、og:title、og:description、og:site_name
    let change;
    const english = dictionary('en', '/coop-leaderboard/');
    const document = { title: 'ja', addEventListener: (name, listener) => { expect(name).toBe('coop-lang-change'); change = listener; }, querySelectorAll: () => elements };
    vm.runInNewContext(script[0], { document, window: { CoopI18n: { t: zh => english[zh] } } });
    change();
    const zh = head(source('/coop-leaderboard/'));
    expect(document.title).toBe(english[zh.one(/<title>([^<]*)<\/title>/g)]);
    expect(elements.filter(item => item.tagName === 'META').map(item => item.attributes.content)).toEqual(expect.arrayContaining([
        english[zh.meta('description')], english[zh.meta('og:title')], english[zh.meta('og:description')]
    ]));
});
