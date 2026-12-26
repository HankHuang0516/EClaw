'use strict';
/* 看板 #1069 共好圈國際化：15 種語言（繁中為原文，其餘 14 種在字典）、
   裝置語言自動切換、可手動切換並記住、咒語多語言。
   新增文字沒翻齊（任一語言缺 key）這支測試就紅。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUB = path.join(__dirname, '..', '..', 'public', 'AiHankApps');
const COOP = path.join(PUB, 'coop-leaderboard');
const read = (p) => fs.readFileSync(p, 'utf8');

/* One dictionary file per language (i18n/<code>.js), loaded on demand. */
const DICT = {};
const SPELLS = {};
for (const file of fs.readdirSync(path.join(COOP, 'i18n'))) {
  if (!file.endsWith('.js')) continue;
  const code = file.replace(/\.js$/, '');
  const src = read(path.join(COOP, 'i18n', file));
  const m = src.match(/window\.COOP_I18N_DICT\["[^"]+"\] = (\{.*\});\nwindow\.COOP_I18N_SPELLS\["[^"]+"\] = (\[.*\]);/s);
  DICT[code] = JSON.parse(m[1]);
  SPELLS[code] = JSON.parse(m[2]);
}

const EXPECTED = ['en', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'ms', 'es', 'fr', 'de', 'pt', 'hi', 'ar'];

function loadEngine() {
  const sandbox = {
    window: {},
    document: {
      readyState: 'loading',
      addEventListener() {},
      documentElement: { classList: { add() {}, remove() {} } },
    },
    navigator: { languages: ['en'] },
    location: { search: '', pathname: '/', origin: 'https://eclawbot.com' },
    localStorage: { getItem: () => null, setItem() {} },
    CustomEvent: class {},
    console,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read(path.join(COOP, 'coop-i18n.js')), sandbox);
  return sandbox.window.CoopI18n;
}

/* Full-DOM harness for the Dot #1069 fixes: race, remembered choice,
   cross-page lang links. Scripts are completed by hand, out of order. */
function loadEngineFull(opts = {}) {
  const scripts = [];
  const byId = {};
  let selectEl = null;
  let domReady = null;
  const store = new Map(Object.entries(opts.stored || {}));
  const replaced = [];
  function makeEl(tag) {
    const el = {
      tagName: String(tag).toUpperCase(), children: [], childNodes: [], attrs: {},
      classList: { add() {}, remove() {} }, textContent: '', innerHTML: '', value: '',
      appendChild(c) { this.children.push(c); if (c && c.id) byId[c.id] = c; return c; },
      insertBefore(c) { this.children.push(c); if (c && c.id) byId[c.id] = c; return c; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
      hasAttribute(k) { return k in this.attrs; },
      addEventListener() {}, remove() {}, querySelectorAll() { return []; },
    };
    return el;
  }
  const anchors = (opts.anchors || []).map((href) => {
    const a = makeEl('a'); a.setAttribute('href', href); return a;
  });
  const topbar = makeEl('div');
  const menuList = opts.withMenu ? makeEl('div') : null;
  const head = makeEl('head');
  const origHeadAppend = head.appendChild.bind(head);
  head.appendChild = (c) => { if (c.tagName === 'SCRIPT') scripts.push(c); return origHeadAppend(c); };
  const location = {
    href: opts.href || 'https://eclawbot.com/AiHankApps/coop-leaderboard/?lang=ja',
    pathname: '/AiHankApps/coop-leaderboard/', origin: 'https://eclawbot.com',
  };
  location.search = new URL(location.href).search;
  const sandbox = {
    document: {
      readyState: 'loading', title: 'Muse 共好圈',
      currentScript: { src: 'https://eclawbot.com/AiHankApps/coop-leaderboard/coop-i18n.js' },
      documentElement: { classList: { add() {}, remove() {} }, lang: '', dir: '' },
      head, body: makeEl('body'),
      addEventListener(ev, fn) { if (ev === 'DOMContentLoaded') domReady = fn; },
      createElement(tag) { const el = makeEl(tag); if (tag === 'select') selectEl = el; return el; },
      getElementById(id) { return byId[id] || null; },
      querySelector(sel) {
        if (sel === '.menu-list') return menuList;
        if (sel === '.topbar-in') return topbar;
        if (sel === '#coop-lang-switch select') return selectEl;
        return null;
      },
      querySelectorAll(sel) { return sel === 'a[href]' ? anchors : []; },
      dispatchEvent() { return true; },
    },
    navigator: { languages: opts.navs || ['en-US'], language: (opts.navs || ['en-US'])[0] },
    location,
    history: {
      replaceState(_s, _t, url) {
        replaced.push(String(url));
        const u = new URL(url, location.href);
        location.href = u.href; location.search = u.search; location.pathname = u.pathname;
      },
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o && o.detail; } },
    URL, URLSearchParams, console, setTimeout: () => 0,
    COOP_I18N_DICT: {}, COOP_I18N_SPELLS: {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read(path.join(COOP, 'coop-i18n.js')), sandbox);
  return {
    i18n: sandbox.window.CoopI18n, sandbox, store, replaced, anchors, location, topbar, menuList,
    get select() { return selectEl; },
    init() { domReady(); },
    complete(code) {
      const script = scripts.find((s) => String(s.src).includes('/i18n/' + code + '.js'));
      expect(script).toBeDefined();
      sandbox.COOP_I18N_DICT[code] = {};
      sandbox.COOP_I18N_SPELLS[code] = [];
      script.onload();
    },
  };
}

describe('#1069 i18n dictionaries', () => {
  test('14 translated languages + zh-Hant source = 15', () => {
    expect(Object.keys(DICT).sort()).toEqual([...EXPECTED].sort());
    expect(Object.keys(SPELLS).sort()).toEqual([...EXPECTED].sort());
  });

  test('every language has exactly the same keys, none empty', () => {
    const ref = Object.keys(DICT.en).sort();
    expect(ref.length).toBeGreaterThanOrEqual(451);
    for (const lang of EXPECTED) {
      expect(Object.keys(DICT[lang]).sort()).toEqual(ref);
      for (const [k, v] of Object.entries(DICT[lang])) {
        expect(typeof v).toBe('string');
        expect(v.trim().length).toBeGreaterThan(0);
        expect(k.trim().length).toBeGreaterThan(0);
      }
    }
  });

  test('key strings present (join steps, points, leaderboard, FAQ, buttons, errors)', () => {
    for (const key of ['怎麼加入', '點數總榜', '常見問題', '複製', '已複製',
      '複製失敗，請選取文字手動複製', '正在讀取總榜…', '規章暫不可用，勿代操作',
      'Muse 共好圈', '先看規章', '主辦人投稿會標明，不扣點，也不上排行榜；給主辦人投稿的回饋，跟給其他社員的一樣計點。', '今日瀏覽', '查看 APP 介紹']) {
      expect(DICT.en).toHaveProperty(key);
    }
  });

  test('no subscription wording, no amounts promised, in any language', () => {
    for (const lang of EXPECTED) {
      const blob = Object.values(DICT[lang]).join('\n') + SPELLS[lang].join('\n');
      expect(blob).not.toContain('訂閱');
      expect(blob.toLowerCase()).not.toContain('subscription');
      expect(blob).not.toContain('サブスクリプション');
      expect(blob).not.toContain('保證漲粉');
    }
  });

  test('spells: 4 per language, format literals and URLs preserved', () => {
    for (const lang of EXPECTED) {
      expect(SPELLS[lang]).toHaveLength(4);
      const joined = SPELLS[lang].join('\n');
      expect(joined).toContain('【投稿】');
      expect(joined).toContain('【回饋】');
      expect(joined).toContain('發文者：');
      expect(joined).toContain('回饋者：');
      expect(joined).toContain('https://www.facebook.com/groups/1147946308037610/');
      expect(joined).toContain('https://eclawbot.com/AiHankApps/coop-leaderboard/rules/');
      expect(SPELLS[lang][2].split('〔').length - 1).toBeGreaterThanOrEqual(3);
      for (let i = 0; i < 3; i++) expect(SPELLS[lang][i]).toContain('{name}');
    }
  });
});

describe('阿拉伯文由右到左：日期、比數、加減點數不可以倒過來', () => {
  // 瀏覽器會把 2026-12-26 排成 26-12-2026、+3 排成 3+；用 \u2066…\u2069 隔開才照原樣。斜線日期和 10:00 本來就不會倒。
  const flips = (text) => (text
    .replace(/<span data-rule="(?:version|updatedAt)">[^<]*<\/span>/g, '') // 規章頁首那一行由 rules.css 隔開，見下一條
    .replace(/<[^>]*>/g, '').replace(/\u2066[^\u2066\u2069]*\u2069/g, '')
    .match(/\{date\}|\d+(?:-\d+)+|\d+ \/ \d+|[+\-−]\d+/g) || []);
  test('量法本身抓得到', () => {
    expect(flips('التحديث: {date}')).toEqual(['{date}']);
    expect(flips('نقاط +<span data-rule="feedbackPoints">3</span>، 3 / 50، 2026-12-26')).toEqual(['+3', '3 / 50', '2026-12-26']);
    expect(flips('التحديث: \u2066{date}\u2069، 2026/12/26 10:00')).toEqual([]);
  });
  test('入口頁、規章頁、作品集的譯文和禮包公告都隔開了', () => {
    const bad = Object.values(DICT.ar).flatMap(flips);
    const campaigns = read(path.join(PUB, 'gift-campaigns.js')) + read(path.join(PUB, 'gift-sidebar.js'));
    const arabic = [...campaigns.matchAll(/"((?:[^"\\]|\\.)*[\u0621-\u064a](?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
    expect(arabic.length).toBeGreaterThan(20);
    expect([...bad, ...arabic.flatMap(flips)]).toEqual([]);
  });
  test('規章頁首的日期不斷行、方向隔開（每種語言）', () => {
    const rule = read(path.join(COOP, 'rules', 'rules.css')).match(/^\.version \[data-rule\] \{([^}]*)\}/m);
    for (const css of ['white-space: nowrap', 'direction: ltr', 'unicode-bidi: isolate']) expect(rule && rule[1]).toContain(css);
    expect(read(path.join(COOP, 'rules', 'index.html'))).toContain('rules.css?v=1226a');
  });
});

describe('兩頁寫的要跟實際一樣', () => {
  const every = (zh) => [['zh-Hant', zh], ...EXPECTED.map((code) => [code, DICT[code][zh]])];
  test('「先看這 N 點」的數字等於下面清單的項數，每種語言都一樣', () => {
    const page = read(path.join(COOP, 'rules', 'index.html'));
    const [, title, list] = page.match(/<h2>(先看這[^<]*)<\/h2>\s*<ol>(.*?)<\/ol>/s);
    const count = list.match(/<li>/g).length;
    const arabic = { الثلاث: 3, الأربع: 4, الخمس: 5, الست: 6, السبع: 7, الثماني: 8 }; // 阿拉伯文把數字寫成字
    for (const [code, text] of every(title)) {
      const word = Object.keys(arabic).find((w) => text.split(' ').includes(w));
      expect([code, Number((text.match(/\d+/) || [arabic[word]])[0])]).toEqual([code, count]);
    }
  });
  test('入口頁第 2 步和規章都寫要滿 18 歲，每種語言都有', () => {
    const step = read(path.join(COOP, 'index.html')).match(/<p>(回答 3 個問題：[^<]*)<\/p>/)[1];
    const join = read(path.join(COOP, 'rules', 'index.html')).match(/<li>(<strong>怎麼加入<\/strong>.*?)<\/li>/)[1];
    for (const zh of [step, join]) {
      expect(zh).toContain('同意規章而且已滿 18 歲');
      for (const [code, text] of every(zh)) expect([code, /(^|\D)18(\D|$)/.test(text)]).toEqual([code, true]);
    }
  });
});

describe('日期和數字照頁面語言寫', () => {
  test('每種語言都有自己的寫法，一律西曆和 0-9', () => {
    const engine = loadEngine();
    expect(engine.locale).toMatch(/^zh-TW-/);
    const src = read(path.join(COOP, 'coop-i18n.js')).match(/get locale\(\) \{ return (.*); \}/)[1];
    const seen = new Set();
    for (const code of ['zh-Hant', ...EXPECTED]) {
      const locale = vm.runInNewContext(src, { current: code, SOURCE: 'zh-Hant' });
      const text = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei' }).format(new Date('2026-12-25T07:04:00Z'));
      expect([code, text]).toEqual([code, expect.stringMatching(/2026/)]);
      expect([code, text.replace(/[^\p{Nd}]/gu, '')]).toEqual([code, expect.stringMatching(/^[0-9]+$/)]);
      seen.add(text);
    }
    expect(seen.size).toBeGreaterThan(10);
  });
  test('作品集和共好圈的程式沒有把日期、數字寫死成中文格式', () => {
    const files = ['index.html', 'community-v6.js', 'portfolio-analytics.js', 'gift-sidebar.js', 'coop-leaderboard/index.html', 'coop-leaderboard/coop-leaderboard.js',
      'coop-leaderboard/coop-site.js', 'coop-leaderboard/coop-spells.js', 'coop-leaderboard/rules/index.html', 'coop-leaderboard/rules/rules.js'];
    const fixed = files.flatMap((f) => (read(path.join(PUB, f)).match(/(?:Intl\.\w+|toLocale\w*String)\(\s*['"]zh[^)]*\)/g) || []).map((m) => `${f}: ${m}`));
    expect(fixed).toEqual([]);
  });
});

describe('#1069 language detection', () => {
  const i18n = loadEngine();
  test('device language mapping', () => {
    expect(i18n.detect(null, null, ['zh-TW'])).toBe('zh-Hant');
    expect(i18n.detect(null, null, ['zh-HK'])).toBe('zh-Hant');
    expect(i18n.detect(null, null, ['zh-CN'])).toBe('zh-CN');
    expect(i18n.detect(null, null, ['zh-SG'])).toBe('zh-CN');
    expect(i18n.detect(null, null, ['ja-JP'])).toBe('ja');
    expect(i18n.detect(null, null, ['ar-EG'])).toBe('ar');
    expect(i18n.detect(null, null, ['de-DE'])).toBe('de');
    expect(i18n.detect(null, null, ['in-ID'])).toBe('id');
    expect(i18n.detect(null, null, ['zh-CN-u-nu-hanidec'])).toBe('zh-CN');
    expect(i18n.detect(null, null, ['zh-SG-u-nu-hanidec'])).toBe('zh-CN');
    expect(i18n.detect(null, null, ['zh-Hans-CN-u-nu-hanidec'])).toBe('zh-CN');
    expect(i18n.detect(null, null, ['zh-TW-u-nu-hanidec'])).toBe('zh-Hant');
    expect(i18n.detect(null, null, ['zh-Hant-TW-u-nu-hanidec'])).toBe('zh-Hant');
    expect(i18n.detect(null, null, ['ru-RU'])).toBe('en');
    expect(i18n.detect(null, null, [])).toBe('en');
  });
  test('?lang= wins, then remembered choice', () => {
    expect(i18n.detect('ja', 'de', ['en-US'])).toBe('ja');
    expect(i18n.detect(null, 'de', ['en-US'])).toBe('de');
    expect(i18n.detect('zh-Hant', null, ['en-US'])).toBe('zh-Hant');
  });
  test('15 locales registered, ar is rtl', () => {
    expect(i18n.locales).toHaveLength(15);
    expect(i18n.locales.find((l) => l.code === 'ar').rtl).toBe(true);
  });
});

describe('#1069 pages wired', () => {
  test('entry, rules and portfolio load dict + engine with boot script', () => {
    const entry = read(path.join(COOP, 'index.html'));
    const rules = read(path.join(COOP, 'rules', 'index.html'));
    const portfolio = read(path.join(PUB, 'index.html'));
    for (const html of [entry, rules, portfolio]) {
      expect(html).not.toContain('coop-i18n-dict.js');
      expect(html).toContain('coop-i18n.js');
      expect(html).toContain('coop-i18n-pending');
      expect(html).toContain('6000');
    }
    /* Switcher lives in the layout flow (topbar / hero row), never floats
       over the join button or menu; dictionaries load per language. */
    const engine = read(path.join(COOP, 'coop-i18n.js'));
    expect(engine).not.toContain('position:fixed');
    expect(engine).toContain("querySelector('.topbar-in')");
    expect(engine).toContain("querySelector('.hero h1')");
    expect(engine).toContain("'i18n/'");
    expect(fs.existsSync(path.join(COOP, 'coop-i18n-dict.js'))).toBe(false);
    // 繁中原文保留（預設/對照），按鈕入口不移走
    expect(entry).toContain('Muse 共好圈');
    expect(rules).toContain('規章');
  });
});

describe('#1069 404 page and gift disclosure RTL', () => {
  test('404 page carries all 14 translations and follows device language', () => {
    const { PAGE } = require('../../aihankapps-not-found');
    expect(PAGE).toContain('找不到這一頁'); // zh-Hant source stays the default
    for (const lang of EXPECTED) expect(PAGE).toContain('"' + lang + '":');
    expect(PAGE).toContain('Page not found');
    expect(PAGE).toContain('لم يتم العثور على هذه الصفحة');
    expect(PAGE).toContain("localStorage.getItem('coop-lang')");
    expect(PAGE).toContain("lang === 'ar' ? 'rtl' : 'ltr'");
  });
  test('gift disclosure triangle room uses logical padding (ar flips side)', () => {
    const css = read(path.join(PUB, 'gift-sidebar.css'));
    expect(css).toContain('padding-inline-start: 38px');
    expect(css).not.toContain('padding: 16px 16px 16px 38px');
  });
});

describe('#1069 Dot fixes: race, remembered choice, touch height', () => {
  test('last choice wins: stale dictionary load cannot overwrite lang or storage', () => {
    const h = loadEngineFull({ href: 'https://eclawbot.com/AiHankApps/coop-leaderboard/?lang=zh-Hant' });
    h.init();
    expect(h.i18n.lang).toBe('zh-Hant');
    h.i18n.setLang('ja');
    h.i18n.setLang('ar');
    h.complete('ar'); // newer choice returns first
    expect(h.i18n.lang).toBe('ar');
    h.complete('ja'); // stale load returns later: must be dropped
    expect(h.i18n.lang).toBe('ar');
    expect(h.store.get('coop-lang')).toBe('ar');
    expect(h.location.search).toContain('lang=ar');
  });

  test('manual choice survives refresh (?lang= updated) and cross-page links carry it', () => {
    const h = loadEngineFull({
      href: 'https://eclawbot.com/AiHankApps/coop-leaderboard/?lang=ja',
      anchors: ['./rules/', './rules/#feedback', '../', '#faq', 'https://www.facebook.com/groups/1147946308037610/'],
    });
    h.init();
    h.complete('ja');
    expect(h.i18n.lang).toBe('ja');
    /* ?lang= visit: entry links to rules and portfolio carry the language. */
    expect(h.anchors[0].getAttribute('href')).toContain('lang=ja');
    expect(h.anchors[1].getAttribute('href')).toContain('lang=ja');
    expect(h.anchors[1].getAttribute('href')).toContain('#feedback');
    expect(h.anchors[2].getAttribute('href')).toContain('lang=ja');
    expect(h.anchors[3].getAttribute('href')).toBe('#faq');
    expect(h.anchors[4].getAttribute('href')).not.toContain('lang=');
    /* Manual switch: refresh must not fall back to the old ?lang=ja. */
    h.i18n.setLang('ar');
    h.complete('ar');
    expect(h.i18n.lang).toBe('ar');
    expect(h.store.get('coop-lang')).toBe('ar');
    expect(h.location.search).toContain('lang=ar');
    expect(h.anchors[0].getAttribute('href')).toContain('lang=ar');
    expect(h.anchors[2].getAttribute('href')).toContain('lang=ar');
  });

  test('language switcher touch height is at least 44px', () => {
    const engine = read(path.join(COOP, 'coop-i18n.js'));
    const m = engine.match(/\.coop-lang-switch select\{[^}]*min-height:(\d+)px/);
    expect(m).not.toBeNull();
    expect(Number(m[1])).toBeGreaterThanOrEqual(44);
  });
});

describe('#1069 Dot round 2: dynamic card links and 404 language', () => {
  /* Extract the portfolio helpers and run them with a stubbed current
     language, the way renderGrid rebuilds cards on search/filter. */
  function loadCardLinkHelpers(lang) {
    const portfolio = read(path.join(PUB, 'index.html'));
    const grab = (name) => {
      const m = portfolio.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n      }'));
      expect(m).not.toBeNull();
      return m[0];
    };
    const sandbox = {
      window: { CoopI18n: { get lang() { return sandbox.__lang; } } },
      location: { href: 'https://eclawbot.com/AiHankApps/?lang=' + lang, search: '?lang=' + lang, origin: 'https://eclawbot.com' },
      localStorage: { getItem: () => null },
      URL, URLSearchParams, console, __lang: lang,
    };
    sandbox.window.window = sandbox.window;
    vm.createContext(sandbox);
    vm.runInContext(grab('currentLang1069') + '\n' + grab('withCurrentLang') +
      '\nthis.__with = withCurrentLang;', sandbox);
    return sandbox;
  }

  test('dynamic cards carry current lang at creation (ja/ar/de), incl. re-filter rebuild', () => {
    const portfolio = read(path.join(PUB, 'index.html'));
    /* Wiring: both dynamic links go through the helper when created,
       not syncLinks() afterwards (renderGrid would replace them). */
    expect(portfolio).toContain('withCurrentLang : (u) => u)(url.href)');
    expect(portfolio).toContain("withCurrentLang : (u) => u)('coop-leaderboard/rules/')");
    for (const lang of ['ja', 'ar', 'de']) {
      const s = loadCardLinkHelpers(lang);
      expect(s.__with('https://eclawbot.com/AiHankApps/coop-leaderboard/')).toContain('lang=' + lang);
      expect(s.__with('coop-leaderboard/rules/')).toContain('lang=' + lang);
      /* Search/filter rebuild after a manual switch uses the new lang. */
      s.__lang = 'fr';
      expect(s.__with('https://eclawbot.com/AiHankApps/coop-leaderboard/')).toContain('lang=fr');
      expect(s.__with('coop-leaderboard/rules/')).toContain('lang=fr');
      /* Other apps and external links stay untouched. */
      expect(s.__with('https://eclawbot.com/AiHankApps/bpmf/')).toBe('https://eclawbot.com/AiHankApps/bpmf/');
      expect(s.__with('https://www.facebook.com/groups/1147946308037610/')).not.toContain('lang=');
    }
  });

  function run404(opts) {
    const { PAGE } = require('../../aihankapps-not-found');
    const script = PAGE.match(/<script>([\s\S]*?)<\/script>/)[1];
    const els = {
      h1: { textContent: '找不到這一頁' },
      p: { textContent: '' },
      a: { textContent: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); },
           getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; } },
    };
    els.a.attrs.href = '/AiHankApps/';
    const sandbox = {
      document: {
        documentElement: { lang: 'zh-Hant', dir: '' }, title: '',
        querySelector: (sel) => els[sel],
      },
      location: { search: opts.search || '' },
      navigator: { languages: opts.navs || ['en-US'], language: (opts.navs || ['en-US'])[0] },
      localStorage: { getItem: () => opts.stored || null },
      URLSearchParams, console,
    };
    vm.createContext(sandbox);
    vm.runInContext(script, sandbox);
    return { els, doc: sandbox.document };
  }

  test('404: zh-CN-u-nu-hanidec is Simplified, back link carries lang', () => {
    const zh = run404({ navs: ['zh-CN-u-nu-hanidec'] });
    expect(zh.doc.documentElement.lang).toBe('zh-CN');
    expect(zh.els.h1.textContent).toBe('找不到这一页');
    expect(zh.els.a.getAttribute('href')).toContain('lang=zh-CN');
    for (const lang of ['ja', 'ar']) {
      const r = run404({ search: '?lang=' + lang });
      expect(r.doc.documentElement.lang).toBe(lang);
      expect(r.els.a.getAttribute('href')).toContain('lang=' + lang);
    }
    const tw = run404({ navs: ['zh-TW-u-nu-hanidec'] });
    expect(tw.els.h1.textContent).toBe('找不到這一頁');
    expect(tw.els.a.getAttribute('href')).toContain('lang=zh-Hant');
  });
});

describe('#1069 Mac gift card: foreign game name and Taipei time', () => {
  const sidebar = require(path.join(PUB, 'gift-sidebar.js'));
  const TAIPEI = {
    th: 'เวลาไทเป', vi: 'giờ Đài Bắc', id: 'waktu Taipei', ms: 'waktu Taipei',
    es: 'hora de Taipéi', fr: 'heure de Taipei', de: 'Taipeh-Zeit',
    pt: 'horário de Taipei', hi: 'ताइपे समय', ar: 'توقيت تايبيه',
  };
  test('the 10 added languages state Taipei time like en/ja/ko', () => {
    for (const [lang, marker] of Object.entries(TAIPEI)) {
      for (const state of ['upcoming', 'active', 'eligibilityEnded']) {
        expect(sidebar.UI[lang].when[state]).toContain(marker);
        expect(sidebar.UI[lang].when[state]).toContain('{time}');
      }
    }
  });
  test('game name below the gift card is Typeforge outside Chinese', () => {
    const campaign = {
      id: 'christmas-2026', announceAt: '2026-12-20T02:00:00Z',
      startsAt: '2026-12-25T02:00:00Z', deliveryEndsAt: '2027-01-01T02:00:00Z',
      claimEndsAt: '2027-01-25T02:00:00Z', apps: ['typeforge-twin-cities'],
      copy: { en: { title: 'Christmas gift', active: ['line'], ended: 'ended' } },
    };
    const fakeDoc = {
      createElement(tag) {
        return { tagName: tag, children: [], textContent: '', className: '', id: '',
          setAttribute() {}, appendChild(c) { this.children.push(c); return c; },
          get text() { return [this.textContent, ...this.children.map((c) => c.text)].filter(Boolean).join('\n'); } };
      },
    };
    for (const lang of ['en', 'ja', 'ar', 'de', 'fr']) {
      const view = sidebar.model([campaign], Date.parse('2026-12-26T02:00:00Z'), lang, 'web');
      const text = sidebar.build(fakeDoc, view, true, {}).text;
      expect(text).toContain('Typeforge: Twin Cities');
      expect(text).not.toContain('活字戰紀：雙城烽火');
    }
    const zh = sidebar.model([campaign], Date.parse('2026-12-26T02:00:00Z'), 'zh-Hant', 'web');
    expect(sidebar.build(fakeDoc, zh, true, {}).text).toContain('活字戰紀：雙城烽火');
  });
});

describe('#1080 language switcher lives in the top-right menu', () => {
  test('switcher is appended into .menu-list, not the topbar row', () => {
    const h = loadEngineFull({ withMenu: true, href: 'https://eclawbot.com/AiHankApps/coop-leaderboard/?lang=ja' });
    h.init();
    h.complete('ja');
    expect(h.i18n.lang).toBe('ja');
    expect(h.menuList.children.map((c) => c.id)).toContain('coop-lang-switch');
    expect(h.topbar.children.map((c) => c.id)).not.toContain('coop-lang-switch');
    /* Manual switch still works from inside the menu and is remembered. */
    h.i18n.setLang('ar');
    h.complete('ar');
    expect(h.i18n.lang).toBe('ar');
    expect(h.store.get('coop-lang')).toBe('ar');
    expect(h.location.search).toContain('lang=ar');
  });

  test('no whole-row rule left: no flex-wrap/order pushing it onto its own row', () => {
    const engine = read(path.join(COOP, 'coop-i18n.js'));
    expect(engine).toContain("querySelector('.menu-list')");
    expect(engine).not.toContain('order:10');
    expect(engine).not.toContain('.topbar-in{flex-wrap:wrap}');
    expect(engine).toContain('.menu-list .coop-lang-switch{');
  });

  test('menu button is visible on desktop too, links not duplicated there', () => {
    const css = read(path.join(COOP, 'coop-site.css'));
    expect(css).toMatch(/(^|\n)\.menu \{ display: block;/);
    expect(css).not.toMatch(/(^|\n)\.menu \{ display: none;/);
    expect(css).toContain('@media (min-width: 861px)');
    expect(css).toMatch(/\.menu-list a \{ display: none; \}/);
    /* Entry and rules both carry the menu the switcher moves into. */
    for (const html of [read(path.join(COOP, 'index.html')), read(path.join(COOP, 'rules', 'index.html'))]) {
      expect(html).toContain('class="menu"');
      expect(html).toContain('class="menu-list"');
    }
  });
});

describe('#1080 cache-busting versions and desktop divider', () => {
  test('越南文用系統字型，聲調符號不跑位', () => {
    const engine = read(path.join(COOP, 'coop-i18n.js'));
    expect(engine).toMatch(/html\[lang=vi\] :not\(code\):not\(pre\)\{font-family:system-ui,/);
  });

  test('手機把字放大時，頂欄的「加入」和品牌名不拆成一字一行', () => {
    const css = read(path.join(COOP, 'coop-site.css'));
    expect(css).toMatch(/\.topbar \.btn \{[^}]*flex: none; white-space: nowrap;/);
    expect(css).toMatch(/\.brand b \{[^}]*white-space: nowrap;/);
    const engine = read(path.join(COOP, 'coop-i18n.js'));
    expect(engine).toContain('.brand{white-space:normal;min-width:min-content}');
    expect(engine).not.toContain('.brand span{overflow-wrap:anywhere}');
  });

  test('coop-site.css / coop-i18n.js ?v= bumped and consistent across pages', () => {
    const entry = read(path.join(COOP, 'index.html'));
    const rules = read(path.join(COOP, 'rules', 'index.html'));
    const portfolio = read(path.join(PUB, 'index.html'));
    const versionOf = (html, file) => {
      const m = html.match(new RegExp(file.replace('.', '\\.') + '\\?v=([A-Za-z0-9]+)'));
      expect(m).not.toBeNull();
      return m[1];
    };
    /* Both coop pages must agree, and neither may keep the pre-#1080
       version: a stale cached stylesheet hides the desktop menu button
       while the new script moves the switcher inside it. */
    expect(versionOf(entry, 'coop-site.css')).toBe(versionOf(rules, 'coop-site.css'));
    expect(versionOf(entry, 'coop-site.css')).not.toBe('1224a');
    expect(versionOf(entry, 'coop-site.css')).not.toBe('1224b');
    const jsVersions = [entry, rules, portfolio].map((h) => versionOf(h, 'coop-i18n.js'));
    expect(new Set(jsVersions).size).toBe(1);
    expect(jsVersions[0]).not.toBe('1069d');
  });

  test('menu divider only on phones, where links sit above the language row', () => {
    const engine = read(path.join(COOP, 'coop-i18n.js'));
    expect(engine).toContain('@media (max-width:860px){.menu-list .coop-lang-switch{border-top:');
    const base = engine.match(/\.menu-list \.coop-lang-switch\{[^}]*\}/);
    expect(base).not.toBeNull();
    expect(base[0]).not.toContain('border-top');
  });
});


describe('#1087 portfolio language switcher sits on the title row', () => {
  test('hero fallback is corner-positioned, not a whole row of its own', () => {
    const engine = read(path.join(COOP, 'coop-i18n.js'));
    expect(engine).toContain('.coop-lang-row{display:contents}');
    expect(engine).toContain('.coop-lang-row .coop-lang-switch{position:absolute;top:0;inset-inline-end:0;z-index:5}');
    expect(engine).toContain('.hero.coop-lang-hero{position:relative}');
    expect(engine).toContain("classList.add('coop-lang-hero')");
    /* The pre-#1087 whole-row rule must be gone. */
    expect(engine).not.toContain('.coop-lang-row{display:flex;margin:10px 0 2px}');
    /* Title keeps clear of the corner switcher in every language. */
    expect(engine).toContain('.hero.coop-lang-hero h1{padding-inline-end:110px}');
    /* Wide layout: switcher lifted clear of the right-hand stats card. */
    expect(engine).toContain('@media (min-width:900px){.coop-lang-row .coop-lang-switch{top:-22px}}');
    expect(engine).toContain('@media (min-width:601px) and (max-width:899px){.coop-lang-row .coop-lang-switch{top:-12px}}');
  });

  test('coop-i18n.js ?v= bumped past the pre-#1087 version on all pages', () => {
    const versionOf = (html) => html.match(/coop-i18n\.js\?v=([A-Za-z0-9]+)/)[1];
    const versions = [
      read(path.join(COOP, 'index.html')),
      read(path.join(COOP, 'rules', 'index.html')),
      read(path.join(PUB, 'index.html')),
    ].map(versionOf);
    expect(new Set(versions).size).toBe(1);
    expect(versions[0]).not.toBe('1226b');
  });
});

/* 要在臉書上找的名稱，每種外語都要附中文原名，不然找不到。 */
describe('names people look for on Facebook keep the original', () => {
  const prose = (key) => !/^【(投稿|回饋)】/.test(key.replace(/<[^>]+>/g, ''));
  test.each(EXPECTED)('%s shows the original name and explains the tags', (code) => {
    for (const [zh, text] of Object.entries(DICT[code])) {
      for (const name of ['兩隻小豬', '新朋友報到']) {
        if (zh.includes(name)) expect({ zh, ok: text.includes(name) }).toEqual({ zh, ok: true });
      }
      for (const tag of ['【投稿】', '【回饋】']) {
        if (zh.includes(tag) && prose(zh)) expect({ zh, ok: text.includes(tag) }).toEqual({ zh, ok: true });
      }
    }
    const join = Object.keys(DICT[code]).find((zh) => zh.includes('把連結用【投稿】貼進社團'));
    if (code === 'en') expect(DICT.en[join]).toContain('【投稿】, which means “submission”');
    else if (!['ja', 'zh-CN'].includes(code)) expect(DICT[code][join]).toMatch(/【投稿】 ?\(/);
    if (code !== 'zh-CN') {
      const pigs = Object.entries(DICT[code]).filter(([zh]) => zh.includes('兩隻小豬')).map(([, text]) => text.replace(/<[^>]+>/g, ''));
      for (const text of pigs) expect(text).toMatch(/兩隻小豬.{0,3}[)(]/);
    }
  });

  test('the FAQ says which language the group uses, in every language', () => {
    const page = read(path.join(COOP, 'index.html'));
    const [, answer] = page.match(/<summary>社團用什麼語言？<\/summary><p>(.*?)<\/p>/);
    expect(answer).toContain('不限語言');
    for (const code of EXPECTED) {
      expect(DICT[code]['社團用什麼語言？']).toBeTruthy();
      expect(DICT[code][answer]).toContain('【投稿】');
      expect(DICT[code][answer]).toContain('【回饋】');
    }
  });
});

/* 作品集首頁：外語版的作品名稱和件數。 */
describe('portfolio names and counts follow the page language', () => {
  const html = read(path.join(PUB, 'index.html'));
  const apps = JSON.parse(read(path.join(PUB, 'app-catalog.json'))).apps;
  const cjk = /[\u3400-\u9fff\u3100-\u312f]/;
  const grab = (name) => {
    const start = html.indexOf(`function ${name}(`);
    let depth = 0;
    for (let i = html.indexOf('{', start); i < html.length; i++) {
      if (html[i] === '{') depth++;
      if (html[i] === '}' && --depth === 0) return html.slice(start, i + 1);
    }
    throw new Error(name);
  };
  const count = (lang, n) => vm.runInNewContext(`${grab('worksCount')}; worksCount(${n})`, {
    Intl, currentLang1069: () => lang, T1069: (s) => (DICT[lang] && DICT[lang][s]) || s,
  });

  test.each(EXPECTED)('%s has a name for every work', (code) => {
    for (const app of apps) {
      const shown = DICT[code][app.name];
      expect({ name: app.name, ok: Boolean(shown) }).toEqual({ name: app.name, ok: true });
      /* Outside Chinese and Japanese the name never starts with Chinese; a name with no
         official foreign version keeps the original in brackets so it can be found. */
      if (!['ja', 'zh-CN'].includes(code) && app.communityId !== 'coop-leaderboard') {
        expect({ shown, ok: !cjk.test(shown.split(/ ?[(（]/)[0]) }).toEqual({ shown, ok: true });
      }
      expect(DICT[code][app.desc]).toBeTruthy();
    }
  });

  test('one work is singular', () => {
    expect([1, 2, 8].map((n) => count('en', n))).toEqual(['1 work', '2 works', '8 works']);
    expect([1, 2].map((n) => count('de', n))).toEqual(['1 Werk', '2 Werke']);
    expect([1, 2, 5, 11].map((n) => count('ar', n))).toEqual(['عمل واحد', 'عملان', '5 أعمال', '11 عملًا']);
    expect([1, 8].map((n) => count('zh-Hant', n))).toEqual(['1 個作品', '8 個作品']);
    expect(count('ja', 1)).toBe('1件の作品');
  });

  test('scripts look cards up by the original name, not by the translated heading', () => {
    expect(html).toContain('title.dataset.appName = app.name;');
    const community = read(path.join(PUB, 'community-v6.js'));
    expect(community).toContain('heading.dataset?.appName || heading.textContent.trim()');
  });
});
