'use strict';
/* APP 介紹頁的多語版：引擎和作品集共用（coop-i18n.js），每一頁自己帶字典。
   頁面改了字、字典沒跟著補，這支就紅；要多翻一頁，把它加進 PAGES（aihankapps-lang-head.js）就會一起檢查。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { LOCALES, PAGES, dictDir, readDictionary } = require('../../aihankapps-lang-head');

const root = path.join(__dirname, '../../public/AiHankApps');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const GUIDES = PAGES.filter(page => page.startsWith('/guides/'));
const CODES = LOCALES.map(locale => locale.code).filter(code => code !== 'zh-Hant');
const HAN = /[\u3400-\u9fff]/;
const norm = text => text.replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim();
const decode = text => text.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&');

function engine(pathname = '/AiHankApps/') {
    const sandbox = {
        document: { readyState: 'loading', addEventListener() {}, documentElement: { classList: { add() {}, remove() {} } } },
        navigator: { languages: ['en'] },
        location: { search: '', pathname, origin: 'https://eclawbot.com', href: `https://eclawbot.com${pathname}` },
        localStorage: { getItem: () => null, setItem() {} },
        CustomEvent: class {},
        URL,
        console
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(read('coop-leaderboard/coop-i18n.js'), sandbox);
    return sandbox.CoopI18n;
}

// 頁面上看得到的中文：整塊（裡面有標籤的句子）查得到就算，查不到就往下看每一段字。
function untranslated(html, dictionary) {
    const has = text => {
        const key = norm(text);
        return key in dictionary || key.replace(/\d+(?:\.\d+)+/g, '{v}') in dictionary;
    };
    const missing = [];
    const stack = [];
    const covered = [];
    const page = html
        .replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, match => ' '.repeat(match.length));
    const tags = /<(\/?)([a-z][\w-]*)((?:\s+[^<>]*?)?)\s*\/?>/gi;
    const skipped = [];
    for (let tag; (tag = tags.exec(page));) {
        for (const attr of tag[3].matchAll(/\b(?:alt|aria-label|title|placeholder)="([^"]*)"/g)) {
            if (HAN.test(attr[1]) && !has(decode(attr[1]))) missing.push(attr[1]);
        }
        if (/^(?:br|img|meta|link|input|source|hr|wbr)$/i.test(tag[2])) continue;
        if (!tag[1]) {
            stack.push({ name: tag[2], from: tags.lastIndex, skip: /current-release-notes/.test(tag[3]) });
            continue;
        }
        const open = stack.pop();
        expect([open.name, tag.index]).toEqual([tag[2], tag.index]);
        if (open.skip) skipped.push([open.from, tag.index]);
        else if (has(decode(page.slice(open.from, tag.index)))) covered.push([open.from, tag.index]);
    }
    for (const text of page.matchAll(/>([^<>]+)</g)) {
        if (!HAN.test(text[1])) continue;
        const inside = ([from, to]) => text.index + 1 >= from && text.index < to;
        if (!covered.some(inside) && !skipped.some(inside) && !has(decode(text[1]))) missing.push(text[1].trim());
    }
    return missing;
}

test('有介紹頁開始帶多語版', () => {
    expect(GUIDES).toContain('/guides/stray-map/');
});

describe.each(GUIDES)('%s', page => {
    const html = read(`${page}index.html`);
    const title = html.match(/<title>([^<]+)<\/title>/)[1];
    const dictionaries = Object.fromEntries(CODES.map(code => [code, readDictionary(path.join(root, dictDir(page), `${code}.js`))]));

    test('頁面接上共用引擎和自己的字典，語言選項放在工具列', () => {
        expect(html).toMatch(/<script src="\.\.\/\.\.\/intro-lang-boot\.js\?v=\w+"><\/script>/);
        expect(html).toMatch(/coop-leaderboard\/coop-i18n\.js\?v=\w+" data-dict="i18n\/\{lang\}\.js\?v=\w+"/);
        const source = read('coop-leaderboard/coop-i18n.js');
        expect(source).toContain("document.querySelector('.portfolio-intro-toolbar')");
        expect(source.match(/var TRANSLATED = \/(.+)\/;/)[1]).toContain(page.split('/')[2]);
        expect(fs.readdirSync(path.join(root, dictDir(page))).sort()).toEqual(CODES.map(code => `${code}.js`).sort());
    });

    test.each(CODES)('%s：頁面上每一段中文都有譯文', code => {
        const dictionary = dictionaries[code];
        expect(Object.keys(dictionary).sort()).toEqual(Object.keys(dictionaries.en).sort());
        expect(untranslated(html, dictionary)).toEqual([]);
        for (const [zh, text] of Object.entries(dictionary)) {
            expect([zh, text.trim() !== '', text.includes('\ufffd')]).toEqual([zh, true, false]);
            // 頁面標題和大標可以在譯名後面用括號附上中文原名，其他句子不行。
            const named = [title, title.split('｜')[0], html.match(/data-app="([^"]+)"/)?.[1]].includes(zh);
            const rest = named ? text.replace(/ \(\u2068?[^()]*[\u3400-\u9fff][^()]*\u2069?\)/, '') : text;
            // 語言選單裡的語言名稱用那個語言自己的寫法。
            if (['繁體中文', '简体中文', '日本語'].includes(zh)) { expect([zh, text]).toEqual([zh, zh]); continue; }
            if (!['zh-CN', 'ja'].includes(code)) expect([zh, HAN.test(rest)]).toEqual([zh, false]);
            // 版本號、連結、換行和信箱要跟原文一樣；標題的斷行標籤是給中文用的，不比。
            for (const pattern of [/\{v\}/g, /<(?:a |br)[^>]*>/g, /[\w.]+@[\w.]+\w/g]) {
                expect([zh, text.match(pattern) || []]).toEqual([zh, zh.match(pattern) || []]);
            }
        }
    });

    test('從作品集打開會帶著目前的語言', () => {
        const { withLang } = engine();
        expect(withLang(`https://eclawbot.com/AiHankApps${page}`)).toBe(`/AiHankApps${page}?lang=zh-Hant`);
        // 還沒翻的頁面和別的網站照原網址打開。
        for (const other of ['https://eclawbot.com/AiHankApps/ops/', 'https://example.com/AiHankApps/']) expect(withLang(other)).toBe(other);
        const community = read('community-v6.js');
        expect(community).toContain('window.CoopI18n?.withLang?.(guide)');
    });
});

test('檢查器抓得到漏翻的字', () => {
    expect(untranslated('<p>有翻</p><p>沒翻</p><img alt="圖說">', { 有翻: 'yes' })).toEqual(['圖說', '沒翻']);
    expect(untranslated('<p>最新版 1.2.7</p>', { '最新版 {v}': 'Latest {v}' })).toEqual([]);
    expect(untranslated('<div><b>一</b>句</div>', { '<b>一</b>句': 'one' })).toEqual([]);
});

test('手機選單放不下時有看得到的箭頭，可以按', () => {
    const toolbar = read('intro-toolbar-v2.js');
    expect(toolbar).toContain("more.className = 'portfolio-intro-toolbar__more'");
    expect(toolbar).toContain('nav.scrollBy(');
    expect(read('intro-toolbar-v2.css')).toContain('.portfolio-intro-toolbar__nav.has-more');
});
