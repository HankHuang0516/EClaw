/**
 * #1065 guard: the cancel-subscription card + confirmation dialog on the
 * settings page must follow the interface language in all 15 languages
 * (Mac 2026-12-25, #1049 follow-up). Before this, the card was English-only
 * ("Subscription / Cancel Subscription / Renews on ...") even in a Chinese
 * interface, and the renewal date used the browser default format.
 *
 * The copy lives in the shared dictionary (backend/public/shared/i18n.js) like
 * every other string, so the i18n syntax check sees it.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..', '..');
const settings = fs.readFileSync(
    path.join(ROOT, 'backend/public/portal/settings.html'), 'utf8');

const LANGS = ['en', 'zh', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'ms',
    'es', 'fr', 'de', 'pt', 'hi', 'ar'];
const KEYS = ['settings_sub_title', 'settings_sub_cancel', 'settings_sub_keep',
    'settings_sub_cancel_desc', 'settings_sub_renews',
    'settings_sub_cancelling', 'settings_sub_cancel_failed'];

function loadDict() {
    const src = fs.readFileSync(path.join(ROOT, 'backend/public/shared/i18n.js'), 'utf8');
    const start = src.indexOf('{', src.indexOf('TRANSLATIONS'));
    const end = src.indexOf('\n};', start) + 2;
    const all = vm.runInNewContext('(' + src.slice(start, end) + ')');
    return Object.fromEntries(LANGS.map((l) => [l, Object.fromEntries(KEYS.map((k) => [k, all[l][k]]))]));
}

describe('#1065 cancel-subscription i18n guard', () => {
    const dict = loadDict();

    test('all 15 languages present', () => {
        expect(Object.keys(dict).sort()).toEqual([...LANGS].sort());
    });

    test.each(LANGS)('%s has every cancel-subscription string', (lang) => {
        for (const key of KEYS) {
            expect({ lang, key, value: dict[lang][key] })
                .toEqual({ lang, key, value: expect.any(String) });
            expect(dict[lang][key].trim().length).toBeGreaterThan(0);
        }
        expect(dict[lang].settings_sub_renews).toContain('{date}');
        expect(dict[lang].settings_sub_cancel_failed).toContain('{error}');
    });

    test('no non-English language falls back to the English copy', () => {
        for (const lang of LANGS.filter((l) => l !== 'en')) {
            for (const key of KEYS) {
                expect({ lang, key, same: dict[lang][key] === dict.en[key] })
                    .toEqual({ lang, key, same: false });
            }
        }
    });

    test('card and dialog markup is wired through data-i18n', () => {
        for (const key of ['settings_sub_title', 'settings_sub_cancel',
            'settings_sub_keep', 'settings_sub_cancel_desc']) {
            expect(settings).toContain(`data-i18n="${key}"`);
        }
    });

    test('no hard-coded English left in the cancel flow JS', () => {
        for (const banned of ["'Renews on '", "textContent = 'Cancelling...'", "'Cancel failed: ' +",
            "btn.textContent = 'Cancel Subscription'"]) {
            expect({ banned, hit: settings.includes(banned) })
                .toEqual({ banned, hit: false });
        }
        expect(settings).toContain("i18n.t('settings_sub_renews'");
        expect(settings).toContain("i18n.t('settings_sub_cancelling')");
        expect(settings).toContain("i18n.t('settings_sub_cancel_failed'");
    });

    test('renewal date is formatted in the interface language', () => {
        expect(settings).toMatch(/toLocaleDateString\(locale,/);
        expect(settings).toContain("i18n.lang === 'zh') ? 'zh-TW'");
        expect(settings).toContain('i18n.onLanguageChange(renderSubscriptionExpiry)');
    });
});
