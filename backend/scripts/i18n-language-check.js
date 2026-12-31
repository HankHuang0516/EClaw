#!/usr/bin/env node
/**
 * Is every translation written in the language of its dictionary? (board #975, 2026-12-25:
 * the French, Vietnamese and Thai pages showed about 30 Arabic sentences each.)
 *
 *   script   letters that this language does not use (Arabic in French, Chinese in Thai…)
 *   copy     the same sentence as in another language that is not English
 *   cut      the sentence stops half way ("¿Te gustaría...", or in the middle of a tag or quotation)
 *   key      the name of the entry instead of its text ("arena fb caps q")
 *   escape   \" where the reader should see "
 *   english  the sentence is still English. What was already there is listed in
 *            i18n-english-baseline.json and may only shrink; the other kinds always fail.
 *
 * Checked: backend/public/shared/i18n.js, the plaza and bot introductions, the kanban notifications,
 * and the Android and iOS app strings.
 *
 * Run:  node backend/scripts/i18n-language-check.js            (CI)
 *       node backend/scripts/i18n-language-check.js --update   (after translating: shrink the baseline)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');
const BASELINE_FILE = path.join(__dirname, 'i18n-english-baseline.json');

const SCRIPTS = {
    Han: /\p{Script=Han}/u, Kana: /[\p{Script=Hiragana}\p{Script=Katakana}]/u, Hangul: /\p{Script=Hangul}/u, Thai: /\p{Script=Thai}/u,
    Devanagari: /\p{Script=Devanagari}/u, Arabic: /\p{Script=Arabic}/u, Cyrillic: /\p{Script=Cyrillic}/u, Hebrew: /\p{Script=Hebrew}/u,
};
// The scripts each language is written in, besides Latin letters (names, code, English words).
const OWN = { zh: ['Han'], ja: ['Han', 'Kana'], ko: ['Hangul'], th: ['Thai'], hi: ['Devanagari'], ar: ['Arabic'], ru: ['Cyrillic'] };
const base = (lang) => lang.split('-')[0];
// Close enough to share whole sentences.
const RELATED = [['id', 'ms']];

// Values that are right although they look wrong. Say why.
const ALLOWED = {
    'web.*.rn_190_1': 'lists the languages by their own names',
    'web.*.dialog_ok': 'OK is the word there too',
    // The word is the same in these languages.
    ...Object.fromEntries(['id', 'de', 'pt', 'ms'].flatMap(lang => ['kb_label_status', 'kb_auto_filter_status'].map(key => [`web.${lang}.${key}`, 'the word is "Status" there too']))),
    'web.*.settings_device_id': 'the guides and the sign-in form call it Device ID too', 'web.*.settings_device_secret': 'the guides and the sign-in form call it Device Secret too',
    'web.de.kb_tab_screenshots': 'the German word', 'web.fr.guide_mission_overview_notes_h': 'the French word',
    'web.fr.guide_hermes_comment_or': 'the word for "or" is "ou" in both', 'web.pt.guide_hermes_comment_or': 'the word for "or" is "ou" in both',
    'web.ar.info_guide_passive_income_solution_li2': 'price wording', 'web.ar.info_guide_why_eclaw_b5_desc': 'price wording',
};

// Price, rental and payment wording is the owner's to change, mistakes included (board #975).
const OWNERS_WORDING = /^(borrow_|mr_|wallet_|billing_|maintenance_payment_|settings_(sub|price|cancel_|btn_(subscribe|pay|cancel|keep))|admin_(stat_premium|col_sub))/;
const isAllowed = (dict, lang, key) => OWNERS_WORDING.test(key) || [`${dict}.${lang}.${key}`, `${dict}.*.${key}`].some(id => id in ALLOWED);

/** The words a reader sees: no tags, code, links, placeholders or paths. */
function visibleText(value) {
    return value
        .replace(/<(code|pre)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/\{[^}]*\}|%(\d+\$)?[-+ 0-9.]*[a-z]|&#?\w+;|\\[nrt]/gi, ' ')
        .replace(/[\w.~-]*\/[\w./~-]+/g, ' ');
}
/** Lower-case Latin words: names like "Claude Code" and "Bot Plaza" do not make a sentence. */
const plainWords = (text) => (text.match(/(?<![\p{L}\d_.-])\p{Ll}{2,}(?![\w-]*[_\d])/gu) || []);
/** The English text, or an older version of it: at least 4 of 5 words are in the English one. */
function isEnglish(words, english) {
    const inEnglish = new Set(plainWords(visibleText(english)));
    return words.length >= 3 && words.filter(w => inEnglish.has(w)).length / words.length >= 0.8;
}
/** "arena lb tajuk" for arena_lb_title: the entry's name was translated, not its text. */
function showsKeyName(key, value, english) {
    const inEnglish = english.toLowerCase().split(/[^a-z]+/);
    const words = value.split(/\s+/);
    const parts = key.split('_');
    return words.length > 1 && words.length <= parts.length + 2 && ((words[0] === parts[0] && !inEnglish.includes(parts[0]))
        || words.some(w => /^(lb|fb|ph|btn|nav|desc)$/.test(w) && parts.includes(w) && !inEnglish.includes(w)));
}
/** Long enough to be a sentence and not a shared word like "Plugins" or 未分類. */
const isSentence = (text, words) => words.length >= 4 || (text.match(/\p{Script=Han}/gu) || []).length >= 6;

function check(dict, translations) {
    const problems = [];
    const add = (kind, lang, key, value, why) => problems.push({ kind, dict, lang, key, why, value, id: `${dict}.${lang}.${key}` });
    const langs = Object.keys(translations).filter(l => translations[l] && typeof translations[l] === 'object');
    const owners = new Map(); // text → languages that have it under the same key
    for (const lang of langs) {
        for (const [key, value] of Object.entries(translations[lang])) {
            const id = `${key}\u0000${value}`;
            if (!owners.has(id)) owners.set(id, []);
            owners.get(id).push(lang);
        }
    }

    for (const lang of langs) {
        const own = OWN[base(lang)] || [];
        for (const [key, value] of Object.entries(translations[lang])) {
            if (typeof value !== 'string' || isAllowed(dict, lang, key)) continue;
            const english = translations.en && translations.en[key];
            const foreign = Object.keys(SCRIPTS).filter(s => !own.includes(s) && SCRIPTS[s].test(value));
            if (foreign.length) { add('script', lang, key, value, foreign.join(', ')); continue; }
            if (lang === 'en') continue;

            const text = visibleText(value);
            const words = plainWords(text);
            if (typeof english === 'string') {
                if (showsKeyName(key, value, english)) { add('key', lang, key, value, 'shows its own name'); continue; }
                if (/\\["']/.test(value) && !/\\["']/.test(english)) { add('escape', lang, key, value, 'shows a backslash'); continue; }
                const openQuote = value.endsWith('"') && !value.includes('„') && value.split('"').length % 2 === 0;
                const dots = /(\.{2,}|…)$/;
                const cut = dots.test(value.trim()) && !dots.test(english.trim());
                if (cut || openQuote || /<\/?[a-z][^>]*$|\\$/i.test(value)) { add('cut', lang, key, value, 'stops half way'); continue; }
                const native = own.some(s => SCRIPTS[s].test(text));
                // One or two words ("Login") may be the same in both languages, unless most others translate them.
                const label = value === english && /\p{L}{2}/u.test(text)
                    && langs.filter(l => l !== 'en' && translations[l][key] !== undefined && translations[l][key] !== english).length >= 8;
                if (label || (own.length ? !native && words.length >= 2 : isEnglish(words, english))) { add('english', lang, key, value, 'still English'); continue; }
            }
            const same = owners.get(`${key}\u0000${value}`).filter(other => other !== lang && base(other) !== base(lang) && value !== english
                && !RELATED.some(pair => pair.includes(base(lang)) && pair.includes(base(other))));
            if (!same.length || !isSentence(text, words)) continue;
            // The same words in three unrelated languages: nobody translated it.
            if (same.length >= 3) add('english', lang, key, value, 'still English');
            else add('copy', lang, key, value, `same as ${same.join(', ')}`);
        }
    }
    return problems;
}

// ── Where the dictionaries are ──────────────────────────────────────────────
const file = (rel) => path.join(ROOT, rel);
const readJson = (rel) => JSON.parse(fs.readFileSync(file(rel), 'utf8'));

/** { a: { b: ['x'] } } → { 'a.b.0': 'x' } */
function flatten(value, prefix = '', out = {}) {
    if (typeof value === 'string') out[prefix] = value;
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
    return out;
}
const flattenAll = (byLang) => Object.fromEntries(Object.entries(byLang).map(([l, d]) => [l, flatten(d)]));

function loadWeb() {
    const stub = { localStorage: { getItem: () => null, setItem() {} }, navigator: { language: 'en' }, console: { warn() {}, log() {} }, URLSearchParams, location: { search: '' },
        document: { addEventListener() {}, querySelectorAll: () => [], documentElement: {} }, fetch: () => Promise.resolve(), out: {} };
    vm.runInNewContext(`${fs.readFileSync(file('backend/public/shared/i18n.js'), 'utf8')}\nout.T = TRANSLATIONS;`, stub);
    return Object.fromEntries(Object.entries(stub.out.T).filter(([, d]) => d && typeof d === 'object'));
}
function loadKanban() {
    const src = fs.readFileSync(file('backend/i18n/kanban-notifications.js'), 'utf8');
    const box = { module: { exports: {} }, exports: {}, require: () => ({}), console, out: {} };
    vm.runInNewContext(`${src}\nout.T = TRANSLATIONS;`, box);
    return flattenAll(box.out.T);
}
function loadBots() {
    const dir = 'backend/public/portal/bot/backstories';
    const out = {};
    const merge = (id, copy) => { for (const [l, d] of Object.entries(copy)) out[l] = { ...out[l], ...flatten(d, id) }; };
    for (const f of fs.readdirSync(file(dir))) merge(`about-${path.basename(f, '.json')}`, readJson(`${dir}/${f}`).copy);
    for (const { id, botRole, headline, story, outcome, copy } of readJson('backend/public/portal/featured-bot/rotation.json').entries) {
        merge(id, { en: { botRole, headline, story, outcome }, ...copy });
    }
    return out;
}
function loadIos() {
    const dir = 'ios-app/i18n';
    return flattenAll(Object.fromEntries(fs.readdirSync(file(dir)).filter(f => f.endsWith('.json')).map(f => [path.basename(f, '.json'), readJson(`${dir}/${f}`)])));
}
function loadAndroid() {
    const dir = 'app/src/main/res';
    const out = {};
    for (const folder of fs.readdirSync(file(dir))) {
        const xml = file(`${dir}/${folder}/strings.xml`);
        if (!/^values/.test(folder) || !fs.existsSync(xml)) continue;
        // values-in is Indonesian, values-pt-rBR is pt-BR
        const lang = folder === 'values' ? 'en' : folder.replace('values-', '').replace('-r', '-').replace(/^in$/, 'id-old');
        out[lang] = {};
        for (const [, name, value] of fs.readFileSync(xml, 'utf8').matchAll(/<string name="([^"]+)"[^>]*>([\s\S]*?)<\/string>/g)) {
            if (!/^language_/.test(name)) out[lang][name] = value.replace(/\\(['"@?])/g, '$1').replace(/\\u2026/g, '…'); // the language menu; Android's own escapes
        }
    }
    return out;
}

const DICTIONARIES = { web: loadWeb, kanban: loadKanban, bots: loadBots, ios: loadIos, android: loadAndroid };

function run() {
    const problems = Object.entries(DICTIONARIES).flatMap(([name, load]) => check(name, load()));
    const baseline = fs.existsSync(BASELINE_FILE) ? JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')) : {};
    const known = new Set(Object.entries(baseline).flatMap(([dict, keys]) =>
        Object.entries(keys).flatMap(([key, langs]) => langs.split(' ').map(lang => `${dict}.${lang}.${key}`))));
    const english = problems.filter(p => p.kind === 'english');
    const ids = new Set(english.map(p => p.id));
    return {
        problems,
        wrong: problems.filter(p => p.kind !== 'english'),
        newEnglish: english.filter(p => !known.has(p.id)),
        translated: [...known].filter(id => !ids.has(id)),
        english,
    };
}

function main() {
    const result = run();
    if (process.argv.includes('--update')) {
        // { web: { some_key: 'de pt' } }: which languages still have the English text
        const grouped = {};
        for (const { dict, key, lang } of [...result.english].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
            grouped[dict] = grouped[dict] || {};
            grouped[dict][key] = grouped[dict][key] ? `${grouped[dict][key]} ${lang}` : lang;
        }
        fs.writeFileSync(BASELINE_FILE, `${JSON.stringify(grouped, null, 1)}\n`);
        console.log(`Baseline written: ${result.english.length} sentences are still English.`);
        return;
    }
    const show = (title, list) => {
        if (!list.length) return;
        console.error(`\n❌ ${list.length} ${title}`);
        for (const p of list) console.error(`  • ${p.id} [${p.kind}: ${p.why}] ${JSON.stringify(p.value.slice(0, 90))}`);
    };
    show('text(s) in the wrong language:', result.wrong);
    show('new text(s) left in English:', result.newEnglish);
    if (result.wrong.length || result.newEnglish.length) {
        console.error('\nTranslate them. If a text is right as it is, add it to ALLOWED in scripts/i18n-language-check.js and say why.');
        process.exit(1);
    }
    if (result.translated.length) console.log(`${result.translated.length} text(s) are translated now. Shrink the list: node backend/scripts/i18n-language-check.js --update`);
    console.log(`✅ [i18n-language-check] every text is in its own language; ${result.english.length} older ones are still English.`);
}

if (require.main === module) main();

module.exports = { check, run, visibleText, plainWords, DICTIONARIES, ALLOWED };
