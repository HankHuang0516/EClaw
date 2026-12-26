'use strict';

// 作品集首頁、共好圈入口、共好圈規章帶 ?lang=xx 打開時，伺服器先把 <head> 換成那種語言（看板 #1069）。
// LINE、臉書、搜尋引擎抓分享預覽時不執行網頁的程式，只看原始 HTML，所以標題、說明、og、canonical、
// hreflang 要在這裡就是對的語言；內文照舊由 coop-i18n.js 在瀏覽器裡換。
//
// - 沒帶 ?lang（或不在 15 種裡）完全不處理，交給後面原本的靜態檔，內容和快取不變。
//   不看 Accept-Language：同一個網址永遠是同一份內容，中間的快取才不會混到別人的語言。
// - 譯文用前端的字典（coop-leaderboard/i18n/、介紹頁自己的 i18n/），以頁面上的繁中原文當鍵；
//   只有分享卡放不下的 og:title、og:description 用 aihankapps-share-text.js 的短版。
// - 網址上的值只拿來查白名單，回應裡只會出現白名單自己的代碼。

const fs = require('node:fs');
const path = require('node:path');
const SHARE_TEXT = require('./aihankapps-share-text');

const ORIGIN = 'https://eclawbot.com';
const SOURCE = 'zh-Hant';
// 代碼與順序同 coop-i18n.js 的 LOCALES；ogLocale 是臉書認得的寫法。
const LOCALES = [
    { code: 'en', ogLocale: 'en_US' },
    { code: 'zh-Hant', ogLocale: 'zh_TW' },
    { code: 'zh-CN', ogLocale: 'zh_CN' },
    { code: 'ja', ogLocale: 'ja_JP' },
    { code: 'ko', ogLocale: 'ko_KR' },
    { code: 'th', ogLocale: 'th_TH' },
    { code: 'vi', ogLocale: 'vi_VN' },
    { code: 'id', ogLocale: 'id_ID' },
    { code: 'ms', ogLocale: 'ms_MY' },
    { code: 'es', ogLocale: 'es_ES' },
    { code: 'fr', ogLocale: 'fr_FR' },
    { code: 'de', ogLocale: 'de_DE' },
    { code: 'pt', ogLocale: 'pt_BR' },
    { code: 'hi', ogLocale: 'hi_IN' },
    { code: 'ar', ogLocale: 'ar_AR', dir: 'rtl' }
];
const GUIDES = ['stray-map', 'eclawbot', 'weesh', 'dreambuddy', 'chumen', 'doomsday',
  'paper-flick-soldiers', 'sleep-park', 'typeforge', 'piggy-growth', 'timehut',
  'property', 'anthill', 'summit-battle'];
const PAGES = ['/', '/coop-leaderboard/', '/coop-leaderboard/rules/', ...GUIDES.map(name => `/guides/${name}/`)];
// APP 介紹頁的字典跟著那一頁放（guides/<名稱>/i18n/），其他頁共用一份。
const dictDir = page => (page.startsWith('/guides/') ? path.join(page, 'i18n') : 'coop-leaderboard/i18n');

// 使用者在網頁上換語言時，coop-i18n.js 以為 <head> 是繁中原文，查不到就會停在打開時的語言；
// 原文留在 data-zh，換語言後照原文再翻一次。
const RELANG = '<script>document.addEventListener("coop-lang-change",function(){var c=window.CoopI18n;if(!c)return;' +
    'document.querySelectorAll("head [data-zh]").forEach(function(e){var s=c.t(e.getAttribute("data-zh"));' +
    'if(e.tagName==="TITLE")document.title=s;else e.setAttribute("content",s);});});</script>';

const escapeHtml = value => String(value).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const unescapeHtml = value => value.replace(/&(amp|lt|gt|quot|#39);/g, (_all, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[name]));

/** ?lang= 的值 -> 15 種代碼之一；其他一律 null。規則同 coop-i18n.js 的 mapTag（ja-JP 是 ja、zh-HK 是繁體）。 */
function normalizeLang(value) {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first !== 'string' || first.length > 35) return null;
    const parts = first.toLowerCase().replace(/_/g, '-').split('-');
    if (parts[0] === 'zh') {
        if (parts.includes('hans')) return 'zh-CN';
        if (parts.includes('hant')) return SOURCE;
        return parts.includes('cn') || parts.includes('sg') ? 'zh-CN' : SOURCE;
    }
    const primary = parts[0] === 'in' ? 'id' : parts[0];
    const hit = LOCALES.find(locale => locale.code === primary);
    return hit ? hit.code : null;
}

/** 讀前端字典檔：window.COOP_I18N_DICT["ja"] = {…}; 這一行就是 JSON。 */
function readDictionary(file) {
    const match = fs.readFileSync(file, 'utf8').match(/^window\.COOP_I18N_DICT\["[\w-]+"\] = (\{.*\});$/m);
    if (!match) throw new Error(`unreadable_dictionary:${path.basename(file)}`);
    return JSON.parse(match[1]);
}

const pageUrl = (page, code) => `${ORIGIN}/AiHankApps${page}${code ? `?lang=${code}` : ''}`;
const metaPattern = name => new RegExp(`<meta\\s+(?:name|property)="${name}"\\s+content="([^"]*)"\\s*/?>`);

/** 把一頁的 <head> 換成 code 這種語言。translate(繁中原文) -> 譯文。 */
function localizeHead(html, page, code, translate) {
    const end = html.indexOf('</head>');
    if (end < 0) return html;
    const locale = LOCALES.find(item => item.code === code);
    let head = html.slice(0, end);
    const added = [];

    const setMeta = (attribute, name, zh, content) => {
        const source = zh === null ? '' : ` data-zh="${escapeHtml(zh)}"`;
        const tag = `<meta ${attribute}="${name}" content="${escapeHtml(content)}"${source}>`;
        if (metaPattern(name).test(head)) head = head.replace(metaPattern(name), () => tag);
        else added.push(tag);
    };
    const metaText = name => {
        const match = head.match(metaPattern(name));
        return match ? unescapeHtml(match[1]) : null;
    };

    const title = unescapeHtml((head.match(/<title>([^<]*)<\/title>/) || ['', ''])[1]);
    const description = metaText('description') || '';
    const siteName = metaText('og:site_name');
    // 規章頁原本沒有 og:description，用頁面說明補。
    const texts = [
        ['name', 'description', description],
        ['property', 'og:title', metaText('og:title') || title],
        ['property', 'og:description', metaText('og:description') || description]
    ];
    if (siteName) texts.push(['property', 'og:site_name', siteName]);

    head = head.replace(/<html\b[^>]*>/, () => `<html lang="${locale.code}" dir="${locale.dir || 'ltr'}">`);
    head = head.replace(/<title>[^<]*<\/title>/, () => `<title data-zh="${escapeHtml(title)}">${escapeHtml(translate(title))}</title>`);
    for (const [attribute, name, zh] of texts) {
        const short = name.startsWith('og:') && SHARE_TEXT[zh] && SHARE_TEXT[zh][code];
        setMeta(attribute, name, zh, short || translate(zh));
    }

    // og:url 也要帶語言：臉書會回頭抓 og:url，寫成沒帶語言的網址，預覽就變回中文。
    setMeta('property', 'og:url', null, pageUrl(page, code));
    setMeta('property', 'og:type', null, 'website');
    setMeta('property', 'og:locale', null, locale.ogLocale);
    for (const other of LOCALES) {
        if (other !== locale) added.push(`<meta property="og:locale:alternate" content="${other.ogLocale}">`);
    }
    head = head.replace(/<link rel="canonical"[^>]*>\n?/, '');
    added.push(`<link rel="canonical" href="${pageUrl(page, code)}">`);
    for (const other of LOCALES) {
        added.push(`<link rel="alternate" hreflang="${other.code}" href="${pageUrl(page, other.code)}">`);
    }
    added.push(`<link rel="alternate" hreflang="x-default" href="${pageUrl(page)}">`, RELANG);
    return `${head}${added.join('\n')}\n${html.slice(end)}`;
}

/**
 * 接在 /AiHankApps 靜態檔前面的 middleware。
 * @param {object} options dir：public/AiHankApps；stamp：asset-version.js 的 stamp；setHeaders：作品集的快取標頭
 */
function createLangHead({ dir, stamp = html => html, setHeaders }) {
    const dictionaries = new Map(); // 只留用得到的幾句，不把整份字典留在記憶體

    function translator(code) {
        if (code === SOURCE) return zh => zh;
        if (!dictionaries.has(code)) {
            const used = new Map();
            for (const page of PAGES) {
                const all = readDictionary(path.join(dir, dictDir(page), `${code}.js`));
                const html = fs.readFileSync(path.join(dir, page, 'index.html'), 'utf8');
                localizeHead(html, page, code, zh => { used.set(zh, all[zh]); return zh; });
            }
            dictionaries.set(code, used);
        }
        const used = dictionaries.get(code);
        return zh => used.get(zh) || zh;
    }

    return function langHead(req, res, next) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        const page = req.path.replace(/index\.html$/, '');
        const code = PAGES.includes(page) ? normalizeLang(req.query.lang) : null;
        if (!code) return next();
        const file = path.join(dir, page, 'index.html');
        fs.readFile(file, 'utf8', (err, html) => {
            if (err) return next();
            let out;
            try {
                out = localizeHead(html, page, code, translator(code));
            } catch (error) {
                // 字典讀不到就給原本的繁中頁，不可以因為預覽文字讓頁面打不開。
                console.error('[aihankapps-lang-head]', error.message);
                return next();
            }
            if (setHeaders) setHeaders(res, file);
            res.type('html').send(stamp(out, req.baseUrl + req.path));
        });
    };
}

module.exports = { LOCALES, PAGES, dictDir, normalizeLang, readDictionary, localizeHead, createLangHead };
