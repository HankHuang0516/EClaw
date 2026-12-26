'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { chromium } = require('playwright');
const dir = path.resolve(__dirname, '../../public/AiHankApps/stray-map-i18n');
const catalog = require(path.join(dir, 'catalog.json'));
const i18n = require(path.join(dir, 'i18n.js'));
const languages = ['zh-Hant', 'zh-Hans', 'en', 'ja', 'ko', 'th', 'vi', 'id'];
const placeholders = text => [...text.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(m => m[1]).sort();
const keys = Object.keys(catalog['zh-Hant']).sort();

test('eight languages have identical keys, nonempty values and interpolation contracts', () => {
    assert.deepEqual(Object.keys(catalog).sort(), [...languages].sort());
    assert.equal(keys.length, 368);
    for (const lang of languages) {
        assert.deepEqual(Object.keys(catalog[lang]).sort(), keys, lang);
        for (const key of keys) {
            const value = catalog[lang][key];
            assert.equal(typeof value, 'string'); assert(value.trim(), `${lang}.${key}`);
            assert.deepEqual(placeholders(value), placeholders(catalog['zh-Hant'][key]), `${lang}.${key}`);
            assert(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value), `${lang}.${key}`);
            assert(!/<\/?[a-zA-Z][^>]*>/.test(value), `markup in ${lang}.${key}`);
        }
    }
});

// The pages never ask a visitor to try again: anything that can be asked again is asked again by the page itself.
test('no text in any language asks the visitor to try again', () => {
    const tryAgain = [/重試|稍後再試|再試一次|重试|稍后再试|再试一次/, /try again|retry/i, /再試行|もう一度お試し/, /다시 시도/, /ลองอีกครั้ง|ลองใหม่/, /thử lại/i, /coba lagi/i];
    for (const lang of languages) for (const key of keys) for (const pattern of tryAgain) assert(!pattern.test(catalog[lang][key]), `${lang}.${key}: ${catalog[lang][key]}`);
});

test('bundled browser data exactly matches the maintained JSON catalog', () => {
    const sandbox = {window:{}};
    vm.runInNewContext(fs.readFileSync(path.join(dir,'catalog-data.js'),'utf8'), sandbox);
    assert.deepEqual(JSON.parse(JSON.stringify(sandbox.window.StrayMapCatalog)), catalog);
});

test('settings keys cover every currently rendered label and dynamic state', () => {
    const expected = ['back','settings','settingsPageTitle','languageLabel','feedback','intro','category','bug','feature','other','message','hint','submit','sending','saved','invalid','waiting','unavailable','leavePrompt',
        'myAnimals','myAnimalsNote','myAnimalsNone','myAnimalsUnavailable','showOnMap','deleteMyAnimal','deleting','deleteConfirmTitle','deleteConfirmBody','deleted','deleteNotDone','limitUntil','termsUpdatedOnMap','reconnecting'];
    for (const lang of languages) for (const key of expected) assert(catalog[lang][key], `${lang}.${key}`);
    // Current settings.js uses "title" for the heading; the integration mapping intentionally uses "settings".
    const source = fs.readFileSync(path.resolve(__dirname, '../../public/AiHankApps/stray-map-settings/settings.js'), 'utf8');
    for (const key of expected.filter(k => k !== 'settings' && k !== 'settingsPageTitle')) assert(new RegExp('\\b' + key + '\\b').test(source), `source: ${key}`);
});

test('every text key the pages use exists, and the catalog carries no key that nothing uses', () => {
    const root = path.resolve(__dirname, '../../public/AiHankApps');
    const used = new Set();
    // Animal kinds and report types reach the pages through these two tables, not as literal keys in a call.
    const app = fs.readFileSync(path.join(root, 'stray-map/app.js'), 'utf8');
    const kinds = app.match(/const KINDS = \{([^}]+)\}/), types = app.match(/const TYPES = \{([^}]+)\}/);
    assert(kinds && types, 'the kind and type tables are where this check expects them');
    for (const match of kinds[1].matchAll(/\[\s*'([A-Za-z]+)'/g)) used.add(match[1]);
    for (const match of types[1].matchAll(/:\s*'([A-Za-z]+)'/g)) used.add(match[1]);
    assert.equal(used.size, 8, [...used].join());
    // Marking an animal names its animal types, statuses, conditions, answers, report reasons and photo address
    // problems in tables too; each table maps a value the App API uses to a key.
    const table = (file, name) => {
        const match = fs.readFileSync(path.join(root, file), 'utf8').match(new RegExp(`const ${name} = \\{([^}]+)\\}`));
        assert(match, `${name} is where this check expects it, in ${file}`);
        return match[1];
    };
    const before = used.size;
    for (const match of table('stray-map/animals.js', 'ANIMALS').matchAll(/\[\s*'([A-Za-z]+)'\s*,/g)) used.add(match[1]);
    for (const [file, name] of [['stray-map/app.js','CONTINENTS'],['stray-map/marks.js','NOTICES'],['stray-map/animals.js','STATUSES'],['stray-map/animals.js','CONDITIONS'],['stray-map/animals.js','ANSWERS'],['stray-map/marks.js','REASONS'],['stray-map/report.js','URL_ERRORS']]) {
        for (const match of table(file, name).matchAll(/:\s*'([A-Za-z]+)'/g)) used.add(match[1]);
    }
    assert(used.size - before >= 70, 'the marking tables were read');
    for (const file of ['stray-map/index.html','stray-map/app.js','stray-map/region-map.js','stray-map/animals.js','stray-map/marks.js','stray-map/report.js','stray-map/list.js','stray-map-settings/settings.js','stray-map-settings/index.html']) {
        const source = fs.readFileSync(path.join(root, file), 'utf8');
        for (const pattern of [/\bT\.t\(\s*'([A-Za-z]+)'/g, /\bt\(\s*'([A-Za-z]+)'/g, /setStatus\(\s*'([A-Za-z]+)'/g, /data-stray-i18n(?:-placeholder|-aria)?="([A-Za-z]+)"/g, /'data-stray-i18n(?:-placeholder|-aria)?'\s*:\s*'([A-Za-z]+)'/g, /node\(\s*'[a-z0-9]+'\s*,\s*'([A-Za-z]+)'/g]) {
            for (const match of source.matchAll(pattern)) used.add(match[1]);
        }
        // T.t(condition ? 'one' : 'other', …): both are keys.
        for (const match of source.matchAll(/\bT\.t\([^?'"]*\?\s*'([A-Za-z]+)'\s*:\s*'([A-Za-z]+)'/g)) { used.add(match[1]); used.add(match[2]); }
        // Status lines that follow the language: say(node, 'key'), say(node, condition ? 'one' : 'other'), note('key'),
        // and a photo's problem kept as a key.
        for (const pattern of [/\bsay\(\s*[\w.]+\s*,\s*'([A-Za-z]+)'/g, /\bnote\(\s*'([A-Za-z]+)'/g]) for (const match of source.matchAll(pattern)) used.add(match[1]);
        for (const match of source.matchAll(/\bsay\(\s*[\w.]+\s*,\s*(?:[^?'"()]|'[^']*')*\?\s*(?:'([A-Za-z]+)'|null)\s*:\s*'([A-Za-z]+)'/g)) { if (match[1]) used.add(match[1]); used.add(match[2]); }
        for (const match of source.matchAll(/\bproblem\s*[:=][^?;]*\?\s*'([A-Za-z]*)'\s*:\s*'([A-Za-z]+)'/g)) { if (match[1]) used.add(match[1]); used.add(match[2]); }
        // Keys listed in an array and looped over, as the settings page does for options and notes.
        for (const list of source.matchAll(/\[((?:'[A-Za-z]+'\s*,\s*)+'[A-Za-z]+')\]\.forEach\(/g)) for (const key of list[1].matchAll(/'([A-Za-z]+)'/g)) used.add(key[1]);
    }
    assert.deepEqual([...used].filter(key => !keys.includes(key)).sort(), [], 'used by a page but missing from the catalog');
    assert.deepEqual(keys.filter(key => !used.has(key)).sort(), [], 'in the catalog but used by no page');
});

test('locale negotiation and interpolation fail closed, preserve source text and do not recursively interpolate', () => {
    for (const [input, expected] of [['zh-TW','zh-Hant'],['zh-HK','zh-Hant'],['zh-CN','zh-Hans'],['zh-Hans-CN','zh-Hans'],['zh-SG','zh-Hans'],['en-US','en'],['ja-JP','ja'],['ko-KR','ko'],['th-TH','th'],['vi-VN','vi'],['id-ID','id'],['fr-FR','zh-Hant']]) assert.equal(i18n.localeOf(input), expected);
    for (const lang of languages) {
        const { t } = i18n.create(catalog, lang);
        assert(t('source', {value:'原文 / titre français {time}'}).includes('原文 / titre français {time}'));
        assert(t('count', {count:5}).includes('5'));
        assert.throws(() => t('source'), /I18N_PARAM_MISSING/);
        assert.throws(() => t('source', {value:{}}), /I18N_PARAM_INVALID/);
        assert.throws(() => t('not-a-key'), /I18N_KEY_MISSING/);
        assert.throws(() => t('constructor'), /I18N_KEY_MISSING/);
    }
});

test('nothing promises exact places or a sponsorship, and the numbers say which days they count', () => {
    for (const lang of languages) {
        for (const key of ['support', 'promise', 'funds']) assert.equal(Object.hasOwn(catalog[lang], key), false, `${lang}.${key}`);
        for (const key of ['marksLegend', 'marksLegendPlain', 'marksLegendPartial']) assert(!/精確|精确|exact|正確な場所|정확한|แน่นอน|chính xác|tepat/i.test(catalog[lang][key]), `${lang}.${key}: ${catalog[lang][key]}`);
        assert(/90/.test(catalog[lang].recentOnly) && /90/.test(catalog[lang].listQuiet), lang);
    }
    const settings = fs.readFileSync(path.resolve(__dirname, '../../public/AiHankApps/stray-map-settings/settings.js'), 'utf8');
    assert(!/sponsor|funds|贊助/i.test(settings));
});

test('safe text rendering and long values at mobile and desktop widths', async () => {
    const browser = await chromium.launch({headless:true, executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
    try {
        const attack = '<img src=x onerror="globalThis.pwned=1"> {time} ' + '長'.repeat(4000);
        for (const width of [320, 1280]) {
            const page = await browser.newPage({viewport:{width,height:800}});
            await page.setContent('<!doctype html><meta charset="utf-8"><style>body{margin:0;font:16px sans-serif}main{max-width:640px;margin:auto;padding:16px;box-sizing:border-box}p{white-space:pre-wrap;overflow-wrap:anywhere}</style><main></main>');
            await page.addScriptTag({path:path.join(dir,'i18n.js')});
            for (const lang of languages) {
                const got = await page.evaluate(({catalog,lang,attack}) => {
                    const x = window.StrayMapI18n.create(catalog,lang); const main=document.querySelector('main'); main.replaceChildren();
                    for (const key of Object.keys(catalog[lang])) {
                        const p=document.createElement('p');
                        p.textContent=x.t(key,{value:attack,region:attack,country:attack,date:attack,time:attack,count:10000,total:10000,current:10000,completed:10000,regions:10000,name:attack,kind:attack}); main.append(p);
                    }
                    return { count:main.children.length, html:main.querySelectorAll('img,script').length, pwned:!!window.pwned,
                        overflow:document.documentElement.scrollWidth > window.innerWidth, source:main.children[Object.keys(catalog[lang]).indexOf('source')].textContent };
                }, {catalog,lang,attack});
                assert.equal(got.count,keys.length); assert.equal(got.html,0); assert.equal(got.pwned,false); assert.equal(got.overflow,false, `${lang} ${width}px`); assert(got.source.includes(attack));
            }
            await page.close();
        }
    } finally { await browser.close(); }
});
