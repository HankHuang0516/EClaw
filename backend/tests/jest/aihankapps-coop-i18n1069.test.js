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
