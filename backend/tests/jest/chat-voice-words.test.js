/** A voice message is kept as "[Voice 3s]"; the page shows it in the reader's language, old messages too. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const loadI18n = require('./helpers/load-i18n');
const html = fs.readFileSync(path.join(__dirname, '../../public/portal/chat.html'), 'utf8').replace(/\r\n/g, '\n');
const part = name => new RegExp(`\\n {8}function ${name}\\([\\s\\S]*?\\n {8}}\\n`).exec(html)[0];

test('shown and found in the reader\'s language, stored text unchanged', () => {
    const page = { i18n: { t: (key, { s }) => `${key} ${s}` }, messageSearchTokens: [] };
    vm.runInNewContext(part('shownMessageText') + part('messageMatchesSearch'), page);
    const voice = { media_type: 'voice', text: '[Voice 30s]' };
    expect(page.shownMessageText(voice)).toBe('chat_voice_label 30');
    for (const other of [{ media_type: 'voice', text: 'hello' }, { media_type: null, text: '[Voice 30s]' }]) expect(page.shownMessageText(other)).toBe(other.text);
    expect(page.shownMessageText({})).toBe('');
    for (const [word, found] of [['[voice', true], ['chat_voice_label', true], ['nothing', false]]) {
        page.messageSearchTokens = [word];
        expect(page.messageMatchesSearch(voice)).toBe(found);
    }
    expect(html).toMatch(/const rawText = shownMessageText\(msg\);/);
});

test('the line above a message names the reader in their language', () => {
    expect(html).not.toMatch(/`You |'You',|&rarr; You`|label: 'You'/);
});

test('every language has its own words for both sentences', () => {
    const all = loadI18n().TRANSLATIONS;
    const langs = Object.keys(all).filter(l => all[l].chat_voice_too_long);
    expect(langs.length).toBeGreaterThanOrEqual(15);
    for (const key of ['chat_voice_label', 'chat_contacts_offline_send']) expect(new Set(langs.map(l => all[l][key])).size).toBe(new Set(langs.map(l => all[l].chat_voice_too_long)).size);
    for (const l of langs) expect(all[l].chat_voice_label).toContain('{s}');
    expect(all.zh.chat_contacts_offline_send).toBe('對方的 Agent 已離線，無法傳送');
});
