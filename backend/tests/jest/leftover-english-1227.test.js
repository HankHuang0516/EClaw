'use strict';
/* Texts that stayed in English (or Chinese) for everyone: the 85-second clip in the guide, the buttons on My AI and in
   the chat, "My Display Name" in the settings, and the report of the AI skill test (2026-12-27). Then the rest of the
   settings page and the "let your AI find things" part of the guide (same day). */
const fs = require('fs');
const path = require('path');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const { TRANSLATIONS } = require('./helpers/load-i18n')();
const LANGS = Object.keys(TRANSLATIONS).filter(lang => lang !== 'en' && lang !== 'zh-TW');

const KEYS = [
    'info_celebrate_video_title', 'info_celebrate_video_desc', 'info_open_on_youtube',
    'org_tab_entities', 'org_tab_chart', 'dash_pr_count_label',
    'chat_sendto_button_label_all', 'chat_sendto_button_label_single', 'chat_sendto_button_label_multi',
    'chat_sendto_picker_title', 'chat_sendto_picker_select_all',
    ...Object.keys(TRANSLATIONS.en).filter(key => /^(settings_user_display_name|arena_(status|item|report|share|dim))_/.test(key))
];

test('every language has them', () => {
    expect(KEYS.length).toBeGreaterThan(45);
    const left = LANGS.flatMap(lang => KEYS.filter(key => {
        const text = TRANSLATIONS[lang][key];
        return !text || text === TRANSLATIONS.en[key];
    }).map(key => `${lang}.${key}`));
    expect(left).toEqual([]);
});

test('"Send to" keeps the name where the language puts it', () => {
    for (const lang of LANGS) expect([lang, TRANSLATIONS[lang].chat_sendto_button_label_single]).toEqual([lang, expect.stringContaining('{target}')]);
    expect(read('portal/chat.html')).not.toContain('PREFIX_ZH');
});

test('the exam page writes its stages and buttons from the dictionary', () => {
    const script = read('arena/exam.html');
    expect(script).not.toMatch(/textContent = '[A-Z][a-z]|\b(Grade|Model|Score|Speed|Status|Reference): |includes\('Waiting'\)/);
    const used = [...script.matchAll(/'(arena_[a-z_0-9]+)'/g)].map(m => m[1]).filter(key => !/_$/.test(key));
    expect(used.filter(key => !TRANSLATIONS.en[key])).toEqual([]);
});

test('the clip in the guide is not written in Chinese for everyone', () => {
    expect(read('portal/info.html')).not.toMatch(/85 秒看新功能|在 YouTube 開啟/);
});

describe('the settings page and the wishlist part of the guide', () => {
    const settings = read('portal/settings.html');
    const keysIn = src => new Set([...src.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"|\b(?:i18n\.t|rosterT)\('([a-z_0-9]+)'|\bi18n: '([a-z_0-9]+)'/g)].map(m => m[1] || m[2] || m[3]));
    const NAMES = ['settings_device_id', 'settings_device_secret']; // "Device ID" is what the guides call it, too

    test('every text of the settings page exists in every language', () => {
        const keys = [...keysIn(settings)].filter(key => !NAMES.includes(key));
        expect(keys.length).toBeGreaterThan(200);
        const all = Object.keys(TRANSLATIONS).filter(lang => lang !== 'zh-TW');
        expect(all.flatMap(lang => keys.filter(key => !TRANSLATIONS[lang][key]).map(key => `${lang}.${key}`))).toEqual([]);
    });

    test('the Portuguese page is not half English', () => {
        const SAME = ['kanban_nudge_interval_hour', 'action_request_ratify_grace_hours', 'settings_feedback_title', 'settings_roster_col_bot'];
        const pt = TRANSLATIONS.pt;
        expect([...keysIn(settings)].filter(key => !SAME.includes(key) && pt[key] === TRANSLATIONS.en[key])).toEqual([]);
    });

    test('so does the wishlist part of the guide', () => {
        const keys = [...keysIn(read('portal/info.html'))].filter(key => key.startsWith('info_wishlist_promo_'));
        expect(keys).toHaveLength(7);
        expect(LANGS.flatMap(lang => keys.filter(key => !TRANSLATIONS[lang][key]).map(key => `${lang}.${key}`))).toEqual([]);
    });

    test('names read aloud and messages from the script are translated too', () => {
        const spoken = [...settings.matchAll(/<[^>]*\baria-label="[^"$]*[A-Za-z][^"$]*"[^>]*>/g)].map(m => m[0]);
        expect(spoken.length).toBeGreaterThan(50);
        expect(spoken.filter(tag => !tag.includes('data-i18n-aria-label'))).toEqual([]);
        expect(settings).not.toMatch(/(textContent = |alert\(|showToast\(|PolicyStatus\()['`][A-Z][a-z]/);
    });
});
