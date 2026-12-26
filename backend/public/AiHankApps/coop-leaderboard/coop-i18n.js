/* Muse 共好圈 i18n engine (#1069).
   Source language is Traditional Chinese (zh-Hant) written directly in the
   pages; every other language comes from coop-i18n-dict.js, keyed by the
   normalized zh source string. First visit follows the device/browser
   language (anything outside the 15 supported languages falls back to
   English); a manual choice in the top-right switcher is remembered.
   ?lang=<code> forces a language for that visit. */
(function () {
  'use strict';

  var LOCALES = [
    { code: 'en', label: 'English', short: 'EN', htmlLang: 'en' },
    { code: 'zh-Hant', label: '繁體中文', short: '繁體', htmlLang: 'zh-Hant' },
    { code: 'zh-CN', label: '简体中文', short: '简体', htmlLang: 'zh-CN' },
    { code: 'ja', label: '日本語', short: '日本語', htmlLang: 'ja' },
    { code: 'ko', label: '한국어', short: '한국어', htmlLang: 'ko' },
    { code: 'th', label: 'ไทย', short: 'ไทย', htmlLang: 'th' },
    { code: 'vi', label: 'Tiếng Việt', short: 'VI', htmlLang: 'vi' },
    { code: 'id', label: 'Bahasa Indonesia', short: 'ID', htmlLang: 'id' },
    { code: 'ms', label: 'Bahasa Melayu', short: 'MS', htmlLang: 'ms' },
    { code: 'es', label: 'Español', short: 'ES', htmlLang: 'es' },
    { code: 'fr', label: 'Français', short: 'FR', htmlLang: 'fr' },
    { code: 'de', label: 'Deutsch', short: 'DE', htmlLang: 'de' },
    { code: 'pt', label: 'Português', short: 'PT', htmlLang: 'pt' },
    { code: 'hi', label: 'हिन्दी', short: 'हिन्दी', htmlLang: 'hi' },
    { code: 'ar', label: 'العربية', short: 'العربية', htmlLang: 'ar', rtl: true }
  ];
  var SOURCE = 'zh-Hant';
  var STORE_KEY = 'coop-lang';
  /* Dictionaries are one file per language (i18n/<code>.js), loaded on
     demand only; zh-Hant readers download none. */
  var SCRIPT_SRC = (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) || '';
  var DICT_BASE = SCRIPT_SRC.replace(/coop-i18n\.js(\?.*)?$/, 'i18n/');
  /* A page with its own texts (the app introductions) names its dictionary:
     <script src="…/coop-i18n.js" data-dict="i18n/{lang}.js?v=1">, relative to the page. */
  var PAGE_DICT = (typeof document !== 'undefined' && document.currentScript && document.currentScript.dataset &&
    document.currentScript.dataset.dict) || '';
  /* Pages under /AiHankApps/ that follow the reader's language. */
  var TRANSLATED = /^\/AiHankApps\/(coop-leaderboard\/(rules\/)?|guides\/(stray-map|eclawbot|weesh|dreambuddy|chumen|doomsday|paper-flick-soldiers|sleep-park|typeforge|piggy-growth|timehut|property|anthill|summit-battle)\/)?$/;
  function dicts() { return window.COOP_I18N_DICT || (window.COOP_I18N_DICT = {}); }
  function spellDicts() { return window.COOP_I18N_SPELLS || (window.COOP_I18N_SPELLS = {}); }

  function isAvailable(code) {
    return LOCALES.some(function (l) { return l.code === code; });
  }

  var loadWaiters = {};
  function loadDict(code, done) {
    if (code === SOURCE || dicts()[code]) { done(true); return; }
    if (loadWaiters[code]) { loadWaiters[code].push(done); return; }
    loadWaiters[code] = [done];
    var finished = false;
    function finish(ok) {
      if (finished) return;
      finished = true;
      var waiters = loadWaiters[code] || [];
      delete loadWaiters[code];
      waiters.forEach(function (fn) { fn(ok && !!dicts()[code]); });
    }
    var script = document.createElement('script');
    script.src = PAGE_DICT ? PAGE_DICT.replace('{lang}', code) : DICT_BASE + code + '.js?v=1227a';
    script.onload = function () { finish(true); };
    script.onerror = function () { finish(false); };
    setTimeout(function () { finish(false); }, 6000);
    document.head.appendChild(script);
  }

  /* Map one BCP-47 tag to a supported code, or null. Script/region
     subtags decide Chinese variants even with extensions attached,
     e.g. zh-CN-u-nu-hanidec is Simplified, zh-TW-u-... Traditional. */
  function mapTag(tag) {
    if (!tag) return null;
    var t = String(tag).toLowerCase().replace(/_/g, '-');
    var parts = t.split('-');
    if (parts[0] === 'zh') {
      if (parts.indexOf('hans') !== -1) return 'zh-CN';
      if (parts.indexOf('hant') !== -1) return 'zh-Hant';
      if (parts.indexOf('cn') !== -1 || parts.indexOf('sg') !== -1) return 'zh-CN';
      return 'zh-Hant';
    }
    var primary = t.split('-')[0];
    if (primary === 'in') primary = 'id';
    for (var i = 0; i < LOCALES.length; i++) {
      if (LOCALES[i].code === primary) return primary;
    }
    return null;
  }

  function detect(queryLang, storedLang, navLangs) {
    var fromQuery = mapTag(queryLang) || (isAvailable(queryLang) ? queryLang : null);
    if (queryLang && (fromQuery === queryLang || mapTag(queryLang))) {
      var q = isAvailable(queryLang) ? queryLang : mapTag(queryLang);
      if (q && isAvailable(q)) return q;
      if (q) return 'en';
    }
    if (storedLang && isAvailable(storedLang)) return storedLang;
    var list = navLangs || [];
    for (var i = 0; i < list.length; i++) {
      var mapped = mapTag(list[i]);
      if (mapped) return isAvailable(mapped) ? mapped : 'en';
    }
    return 'en';
  }

  function norm(s) {
    return String(s).replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim();
  }

  var current = SOURCE;
  var listeners = [];
  var originals = []; /* {el, html} snapshots of zh source */
  var attrOriginals = []; /* {el, attr, value} */
  var titleOriginal = null;
  var applied = false;

  function dict() { return dicts()[current] || null; }

  /* Version numbers change with every release, so a sentence that carries them is
     kept once with {v} in their place and gets the numbers from the page. */
  function find(d, zh) {
    var key = norm(zh);
    if (typeof d[key] === 'string') return d[key];
    var versions = key.match(/\d+(?:\.\d+)+/g);
    if (!versions) return null;
    var hit = d[key.replace(/\d+(?:\.\d+)+/g, '{v}')];
    return typeof hit === 'string' ? hit.replace(/\{v\}/g, function () { return versions.shift(); }) : null;
  }

  function t(zh) {
    var d = dict();
    var hit = d && find(d, zh);
    return hit === null || !d ? zh : hit;
  }

  function spells() {
    return current === SOURCE ? null : (spellDicts()[current] || null);
  }

  var ATTRS = ['placeholder', 'aria-label', 'alt', 'title'];

  function snapshot(root) {
    var all = root.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.children.length === 0 && el.textContent && el.textContent.trim()) {
        originals.push({ el: el, html: el.innerHTML });
      }
      for (var a = 0; a < ATTRS.length; a++) {
        if (el.hasAttribute && el.hasAttribute(ATTRS[a])) {
          attrOriginals.push({ el: el, attr: ATTRS[a], value: el.getAttribute(ATTRS[a]) });
        }
      }
    }
    /* Elements whose innerHTML is a known string even with child markup
       (links/spans inside a sentence) are matched top-down in apply(). */
    var metas = document.querySelectorAll('meta[name="description"], meta[property^="og:"], meta[name^="twitter:"]');
    for (var m = 0; m < metas.length; m++) {
      if (metas[m].hasAttribute('content')) {
        attrOriginals.push({ el: metas[m], attr: 'content', value: metas[m].getAttribute('content') });
      }
    }
    titleOriginal = document.title;
  }

  function applyTo(root) {
    var d = dict();
    /* Restore zh first so switching languages always starts from source. */
    for (var i = 0; i < originals.length; i++) {
      if (originals[i].node) {
        if (originals[i].node.nodeValue !== originals[i].text) originals[i].node.nodeValue = originals[i].text;
      } else if (originals[i].el.innerHTML !== originals[i].html) {
        originals[i].el.innerHTML = originals[i].html;
      }
    }
    for (var a = 0; a < attrOriginals.length; a++) {
      attrOriginals[a].el.setAttribute(attrOriginals[a].attr, attrOriginals[a].value);
    }
    document.title = titleOriginal;
    if (!d) return;

    /* Top-down: an element whose whole innerHTML is a known string is
       replaced as a unit (keeps inner links/spans); otherwise descend. */
    (function walk(el) {
      if (el.nodeType !== 1) return;
      var tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA') return;
      if (el.hasAttribute && el.hasAttribute('data-i18n-skip')) return;
      var whole = find(d, el.innerHTML);
      if (whole !== null) {
        if (!el.__coopOrig) { el.__coopOrig = el.innerHTML; originals.push({ el: el, html: el.__coopOrig }); }
        el.innerHTML = whole;
        return;
      }
      var nodes = el.childNodes;
      for (var k = 0; k < nodes.length; k++) {
        var node = nodes[k];
        if (node.nodeType === 3) {
          var text = find(d, node.nodeValue);
          if (text !== null) {
            if (!node.__coopOrig) { node.__coopOrig = node.nodeValue; originals.push({ node: node, text: node.__coopOrig }); }
            node.nodeValue = node.nodeValue.replace(/^(\s*)[\s\S]*?(\s*)$/, function (_all, before, after) { return before + text + after; });
          }
        } else {
          walk(node);
        }
      }
    })(root);

    /* The narrow bar on guide pages only has room for the translated name. */
    var barName = document.querySelector('.portfolio-intro-toolbar__brand strong');
    if (barName && barName.firstChild && barName.firstChild.nodeType === 3 && current.indexOf('zh') !== 0) {
      barName.setAttribute('dir', 'auto');
      barName.firstChild.nodeValue = barName.firstChild.nodeValue.replace(/[\u2066-\u2069]/g, '').replace(/\s*[(（][^()（）]*[\u4e00-\u9fff][^()（）]*[)）]\s*$/, '');
    }

    for (var j = 0; j < attrOriginals.length; j++) {
      var rec = attrOriginals[j];
      var hit = find(d, rec.value);
      if (hit !== null) rec.el.setAttribute(rec.attr, hit);
    }
    var titleHit = find(d, titleOriginal);
    if (titleHit !== null) document.title = titleHit;
  }

  function localeOf(code) {
    for (var i = 0; i < LOCALES.length; i++) if (LOCALES[i].code === code) return LOCALES[i];
    return LOCALES[0];
  }

  function injectChrome() {
    if (document.getElementById('coop-lang-switch')) return;
    var style = document.createElement('style');
    style.textContent =
      '.brand{white-space:normal;min-width:min-content}' +
      /* 中文字型（PingFang TC 等）的越南文聲調符號會跑位，越南文改用系統字型。 */
      'html[lang=vi] :not(code):not(pre){font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif!important}' +
      'html[dir=rtl] .skip{left:auto;right:-9999px}html[dir=rtl] .skip:focus{right:12px}' +
      'html[dir=rtl] .menu-list{right:auto;left:0}' +
      'h1,h2,h3,p,li,a,button{overflow-wrap:break-word}' +
      '.coop-lang-switch{display:inline-flex;align-items:center;gap:4px;flex:none;' +
      'background:rgba(255,255,255,.94);border:1px solid #d8cfc4;border-radius:999px;padding:2px 8px;font-size:13px;line-height:1}' +
      '.coop-lang-switch select{border:0;background:transparent;font:inherit;color:#3a2e22;max-width:92px;min-height:44px;cursor:pointer;padding:0}' +
      /* #1080: language is a low-frequency setting that already follows the
         device, so it lives inside the top-right menu instead of taking a
         whole topbar row of its own on phones. */
      '.menu-list .coop-lang-switch{display:flex;width:100%;box-sizing:border-box;margin-top:6px;' +
      'padding:2px 14px;border:0;border-radius:0;background:transparent;font-size:16px}' +
      /* Divider only where nav links sit above it (phones); on desktop the
         menu holds just this row. */
      '@media (max-width:860px){.menu-list .coop-lang-switch{border-top:1px solid #e6dccd}}' +
      '.menu-list .coop-lang-switch select{flex:1;max-width:none;min-width:0;font-weight:600}' +
      /* #1087: pages without a menu (the portfolio home) put the switcher
         at the top corner of the hero, on the title row, instead of a
         whole row of its own between the title and the category chips. */
      '.hero.coop-lang-hero{position:relative}' +
      '.hero.coop-lang-hero h1{padding-inline-end:110px}' +
      '.coop-lang-row{display:contents}' +
      '.coop-lang-row .coop-lang-switch{position:absolute;top:0;inset-inline-end:0;z-index:5}' +
      '@media (max-width:600px){.coop-lang-row .coop-lang-switch{top:-2px}}' +
      /* Wide layout puts the stats card on the right, its top edge under
         the switcher; lift the switcher clear of it by 12px or more. */
      '@media (min-width:900px){.coop-lang-row .coop-lang-switch{top:-22px}}' +
      /* Tablet single column: translated titles wrap and the first chip
         row rises under the switcher, so lift it there too. */
      '@media (min-width:601px) and (max-width:899px){.coop-lang-row .coop-lang-switch{top:-12px}}' +
      'html.coop-i18n-pending body{visibility:hidden}' +
      '.coop-i18n-note{margin:12px auto;max-width:760px;padding:10px 14px;border:1px solid #e3d5bd;border-radius:10px;' +
      'background:#fff8ec;color:#5c4a2f;font-size:14px;line-height:1.6}';
    document.head.appendChild(style);

    var wrap = document.createElement('div');
    wrap.className = 'coop-lang-switch';
    wrap.id = 'coop-lang-switch';
    wrap.setAttribute('data-i18n-skip', '');
    var globe = document.createElement('span');
    globe.setAttribute('aria-hidden', 'true');
    globe.textContent = '🌐';
    var select = document.createElement('select');
    select.setAttribute('aria-label', 'Language');
    LOCALES.forEach(function (loc) {
      if (!isAvailable(loc.code)) return;
      var opt = document.createElement('option');
      opt.value = loc.code;
      opt.textContent = loc.short || loc.label;
      opt.title = loc.label;
      select.appendChild(opt);
    });
    select.value = current;
    select.addEventListener('change', function () { setLang(select.value, true); });
    wrap.appendChild(globe);
    wrap.appendChild(select);
    var menuList = document.querySelector('.menu-list');
    var topbar = document.querySelector('.topbar-in');
    var introBar = document.querySelector('.portfolio-intro-toolbar');
    var heroTitle = document.querySelector('.hero h1');
    if (menuList) {
      menuList.appendChild(wrap);
    } else if (topbar) {
      topbar.appendChild(wrap);
    } else if (introBar) {
      introBar.appendChild(wrap);
    } else if (heroTitle && heroTitle.parentNode) {
      var hero = document.querySelector('.hero');
      if (hero && hero.classList) hero.classList.add('coop-lang-hero');
      var row = document.createElement('div');
      row.className = 'coop-lang-row';
      row.appendChild(wrap);
      heroTitle.parentNode.insertBefore(row, heroTitle.nextSibling);
    } else {
      document.body.insertBefore(wrap, document.body.firstChild);
    }

    /* hreflang alternates for search engines / share previews. */
    LOCALES.forEach(function (loc) {
      if (!isAvailable(loc.code)) return;
      var link = document.createElement('link');
      link.rel = 'alternate';
      link.hreflang = loc.htmlLang;
      link.href = location.origin + location.pathname + '?lang=' + loc.code;
      document.head.appendChild(link);
    });
  }

  var RULES_NOTE = {
    en: 'This translation is for reference only; the Traditional Chinese version of the rules prevails.',
    'zh-CN': '本译文仅供参考，规章以繁体中文版为准。',
    ja: 'この翻訳は参考用です。ルールは繁体字中国語版が正本です。',
    ko: '이 번역은 참고용입니다. 규칙은 번체 중국어판이 기준입니다.',
    th: 'คำแปลนี้เพื่อการอ้างอิงเท่านั้น กฎฉบับภาษาจีนตัวเต็มเป็นฉบับหลัก',
    vi: 'Bản dịch này chỉ để tham khảo; bản quy tắc tiếng Trung phồn thể là bản chính thức.',
    id: 'Terjemahan ini hanya untuk referensi; versi aturan bahasa Tionghoa Tradisional yang berlaku.',
    ms: 'Terjemahan ini untuk rujukan sahaja; versi peraturan bahasa Cina Tradisional adalah yang rasmi.',
    es: 'Esta traducción es solo de referencia; prevalece la versión de las reglas en chino tradicional.',
    fr: 'Cette traduction est fournie à titre indicatif ; la version des règles en chinois traditionnel fait foi.',
    de: 'Diese Übersetzung dient nur zur Orientierung; maßgeblich ist die Fassung der Regeln in traditionellem Chinesisch.',
    pt: 'Esta tradução é apenas para referência; prevalece a versão das regras em chinês tradicional.',
    hi: 'यह अनुवाद केवल संदर्भ के लिए है; नियमों का पारंपरिक चीनी संस्करण ही मान्य है।',
    ar: 'هذه الترجمة للمرجع فقط؛ النسخة الصينية التقليدية من القواعد هي المعتمدة.'
  };

  function updateRulesNote() {
    var existing = document.getElementById('coop-i18n-rules-note');
    var isRules = /\/rules\/?$/.test(location.pathname);
    if (!isRules || current === SOURCE || !RULES_NOTE[current]) {
      if (existing) existing.remove();
      return;
    }
    if (!existing) {
      existing = document.createElement('p');
      existing.id = 'coop-i18n-rules-note';
      existing.className = 'coop-i18n-note';
      existing.setAttribute('data-i18n-skip', '');
      var main = document.querySelector('main') || document.body;
      main.insertBefore(existing, main.firstChild);
    }
    existing.textContent = RULES_NOTE[current];
  }

  /* Last choice wins: every setLang takes a ticket; a dictionary load
     that finishes after a newer choice is stale and dropped, so it can
     neither switch the page back nor overwrite the remembered language. */
  var requestSeq = 0;
  function setLang(code, remember) {
    if (!isAvailable(code)) code = 'en';
    var seq = ++requestSeq;
    loadDict(code, function (ok) {
      if (seq !== requestSeq) return;
      /* Dictionary unreachable: show the zh source instead of hanging. */
      applyLang(ok ? code : SOURCE, remember);
    });
  }

  /* Carry the current language across the coop pages and the portfolio
     home, so ?lang= visits and manual choices survive page changes. */
  function syncLinks() {
    var anchors = document.querySelectorAll('a[href]');
    for (var i = 0; i < anchors.length; i++) {
      var raw = anchors[i].getAttribute('href');
      if (!raw || raw.charAt(0) === '#') continue;
      var next = withLang(raw);
      if (next !== raw) anchors[i].setAttribute('href', next);
    }
  }

  function withLang(raw) {
    var url;
    try { url = new URL(raw, location.href); } catch (e) { return raw; }
    if (url.origin !== location.origin || !TRANSLATED.test(url.pathname)) return raw;
    url.searchParams.set('lang', current);
    return url.pathname + url.search + url.hash;
  }

  function applyLang(code, remember) {
    current = code;
    var loc = localeOf(code);
    document.documentElement.lang = loc.htmlLang;
    document.documentElement.dir = loc.rtl ? 'rtl' : 'ltr';
    if (remember) {
      try { localStorage.setItem(STORE_KEY, code); } catch (e) { /* private mode */ }
      /* A manual choice also rewrites ?lang= in place, so a refresh keeps
         it instead of falling back to the language the page opened with. */
      try {
        var url = new URL(location.href);
        url.searchParams.set('lang', code);
        history.replaceState(null, '', url.pathname + url.search + url.hash);
      } catch (e) { /* file:// or older browser */ }
    }
    if (!applied) { snapshot(document.body); applied = true; }
    applyTo(document.body);
    injectChrome();
    syncLinks();
    var select = document.querySelector('#coop-lang-switch select');
    if (select) select.value = current;
    updateRulesNote();
    document.documentElement.classList.remove('coop-i18n-pending');
    listeners.forEach(function (fn) { try { fn(current); } catch (e) { /* listener error */ } });
    try {
      document.dispatchEvent(new CustomEvent('coop-lang-change', { detail: { lang: current } }));
    } catch (e) { /* older browser */ }
  }

  function init() {
    var query = null;
    try { query = new URLSearchParams(location.search).get('lang'); } catch (e) { /* ignore */ }
    var stored = null;
    try { stored = localStorage.getItem(STORE_KEY); } catch (e) { /* ignore */ }
    var navs = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language];
    setLang(detect(query, stored, navs), false);
  }

  window.CoopI18n = {
    get lang() { return current; },
    /* For Intl date and number formats. Western calendar and digits in every
       language, like the dates written on the pages (th and ar differ by default). */
    get locale() { return (current === SOURCE ? 'zh-TW' : current) + '-u-ca-gregory-nu-latn'; },
    locales: LOCALES,
    isAvailable: isAvailable,
    detect: detect,
    mapTag: mapTag,
    norm: norm,
    t: t,
    spells: spells,
    /* The same address with the reader's language, for links scripts add later. */
    withLang: withLang,
    setLang: function (code) { setLang(code, true); },
    onChange: function (fn) { listeners.push(fn); }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
