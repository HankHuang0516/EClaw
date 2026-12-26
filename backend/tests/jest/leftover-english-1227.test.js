'use strict';
/* Texts that stayed in English (or Chinese) for everyone: the 85-second clip in the guide, the buttons on My AI and in
   the chat, "My Display Name" in the settings, and the report of the AI skill test (2026-12-27). */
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
