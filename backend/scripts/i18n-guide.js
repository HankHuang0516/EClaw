#!/usr/bin/env node
/**
 * Translate the User Guide (public/portal/info.html) one batch at a time. How to: docs/i18n-guide.md
 *
 *   node backend/scripts/i18n-guide.js list <lang>                       what is left, per page
 *   node backend/scripts/i18n-guide.js todo <lang> <page> [page…]        "key = English text", ready to translate
 *   node backend/scripts/i18n-guide.js terms <lang> <English word>       how this language already says it
 *   node backend/scripts/i18n-guide.js apply <lang> <file>               check a translated "key = text" file, then write it
 */
'use strict';

const fs = require('fs');
const path = require('path');
const loadI18n = require('../tests/jest/helpers/load-i18n');

const PAGE_FILE = path.join(__dirname, '../public/portal/info.html');
const I18N_FILE = path.join(__dirname, '../public/shared/i18n.js');

/**
 * Pages of the guide in reading order: [{ id: 'guide-features', keys: [...] }].
 * Pages that are switched off (in a comment, or under a hidden tab) are left out: nobody can open them.
 */
function pagesOf(source) {
    const html = source.replace(/<!--[\s\S]*?-->/g, '');
    const off = new Set([...html.matchAll(/<button\b[^>]*data-info-tab="([^"]+)"[^>]*\shidden\b[^>]*>/g)].map(m => `panel-${m[1]}`));
    const starts = [...html.matchAll(/<(?:div|section)\b[^>]*>/g)]
        .map(m => ({ index: m.index, id: (m[0].match(/\bid="((?:panel|guide)-[^"]+)"/) || [])[1], cls: (m[0].match(/\bclass="([^"]*)"/) || [])[1] || '' }))
        .filter(m => m.id && /section|page|tab|panel/.test(m.cls));
    let tab = '';
    return starts.map((s, i) => {
        if (s.id.startsWith('panel-')) tab = s.id;
        const part = html.slice(s.index, starts[i + 1] ? starts[i + 1].index : undefined);
        return { id: s.id, tab, keys: [...new Set([...part.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)].map(m => m[1]))] };
    }).filter(p => !off.has(p.tab));
}

/** Still English, and has a word outside of code to translate. */
function untranslated(T, lang, key) {
    const en = T.en[key];
    if (typeof en !== 'string') return false;
    if (T[lang][key] !== undefined && T[lang][key] !== en) return false;
    const words = en.replace(/<(code|pre)\b[\s\S]*?<\/\1>/g, '').replace(/<[^>]*>|&#?\w+;/g, '');
    if (/\p{L}{4,}/u.test(words)) return true;
    // "All" is a word, "API" is not: the other languages tell.
    return /\p{L}{2,}/u.test(words) && Object.keys(T).filter(l => T[l][key] !== undefined && T[l][key] !== en).length >= 8;
}

const parseLines = (text) => Object.fromEntries(text.split(/\r?\n/).filter(l => / = /.test(l) && !l.startsWith('#'))
    .map(l => [l.slice(0, l.indexOf(' = ')).trim(), l.slice(l.indexOf(' = ') + 3)]));

const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const fixedParts = (s) => (s.match(/<code\b[\s\S]*?<\/code>|<[^>]+>|&#?\w+;|\{\w+\}|https?:\/\/[^\s<"]+/g) || []).sort();
const digits = (s) => (s.replace(/<[^>]*>|&#?\w+;/g, '').replace(/(\d)[.,\u00a0\u202f ](?=\d{3})/g, '$1').match(/\d+/g) || []).sort();

/** { errors, warnings } for one translated text. Errors stop the write; warnings are for a person to look at. */
function checkText(english, text) {
    const errors = [], warnings = [];
    if (typeof english !== 'string') return { errors: ['this key does not exist in English'], warnings };
    if (!text.trim()) errors.push('empty');
    if (!sameList(fixedParts(english), fixedParts(text))) errors.push('a tag, link, code or {placeholder} differs from the English');
    if (!sameList(digits(english), digits(text))) warnings.push(`numbers differ: ${digits(english)} → ${digits(text)}`);
    if (text === english) warnings.push('same as the English');
    return { errors, warnings };
}

/** Returns the source of i18n.js with the texts of one language replaced or added. */
function writeTexts(source, lang, texts) {
    const espree = require('espree');
    const nameOf = (p) => (p.key.type === 'Identifier' ? p.key.name : String(p.key.value));
    const dictionaries = espree.parse(source, { ecmaVersion: 'latest', range: true }).body
        .flatMap(s => (s.type === 'VariableDeclaration' ? s.declarations : [])).find(d => d.id.name === 'TRANSLATIONS').init;
    const block = dictionaries.properties.find(p => p.type === 'Property' && nameOf(p) === lang);
    if (!block) throw new Error(`no such language: ${lang}`);
    const edits = [];
    const seen = new Set();
    for (const p of block.value.properties) {
        const key = p.type === 'Property' ? nameOf(p) : null;
        if (key === null || !Object.prototype.hasOwnProperty.call(texts, key)) continue;
        seen.add(key); // a key written twice: the last one counts, so change them all
        edits.push([...p.value.range, JSON.stringify(texts[key])]);
    }
    const added = Object.keys(texts).filter(k => !seen.has(k));
    if (added.length) {
        const nl = source.includes('\r\n') ? '\r\n' : '\n';
        const first = block.value.properties[0].range[0];
        edits.push([first, first, added.map(k => `${JSON.stringify(k)}: ${JSON.stringify(texts[k])},${nl}        `).join('')]);
    }
    return edits.sort((a, b) => b[0] - a[0]).reduce((s, [from, to, text]) => s.slice(0, from) + text + s.slice(to), source);
}

function main([command, lang, ...rest]) {
    const T = loadI18n().TRANSLATIONS;
    const languages = Object.keys(T).filter(l => l !== 'en' && l !== 'zh-TW');
    if (!['list', 'todo', 'terms', 'apply'].includes(command) || !languages.includes(lang) || (command !== 'list' && !rest.length)) {
        console.error(`usage: i18n-guide.js list <lang> | todo <lang> <page…> | terms <lang> <word> | apply <lang> <file>\nlanguages: ${languages.join(' ')}`);
        return 2;
    }
    const pages = pagesOf(fs.readFileSync(PAGE_FILE, 'utf8'));
    if (command === 'list') {
        const all = new Set();
        for (const { id, keys } of pages) {
            const left = keys.filter(k => untranslated(T, lang, k));
            left.forEach(k => all.add(k));
            if (left.length) console.log(`${String(left.length).padStart(4)} texts ${String(left.reduce((n, k) => n + T.en[k].length, 0)).padStart(6)} characters  ${id}`);
        }
        console.log(`${all.size} texts of the guide are still English in ${lang}`);
        return 0;
    }
    if (command === 'todo') {
        const unknown = rest.filter(id => !pages.some(p => p.id === id));
        if (unknown.length) { console.error(`no such page: ${unknown.join(', ')}`); return 2; }
        const done = new Set();
        for (const { id, keys } of pages.filter(p => rest.includes(p.id))) {
            console.log(`## ${id}`);
            for (const k of keys.filter(x => !done.has(x) && untranslated(T, lang, x))) { done.add(k); console.log(`${k} = ${T.en[k]}`); }
        }
        return 0;
    }
    if (command === 'terms') {
        const word = rest.join(' ').toLowerCase();
        Object.keys(T.en).filter(k => typeof T.en[k] === 'string' && T.en[k].length < 110 && T.en[k].toLowerCase().includes(word) && T[lang][k] && T[lang][k] !== T.en[k])
            .slice(0, 20).forEach(k => console.log(`${k} | ${T.en[k]} | ${T[lang][k]}`));
        return 0;
    }
    const texts = parseLines(fs.readFileSync(rest[0], 'utf8'));
    let failed = 0;
    for (const [key, text] of Object.entries(texts)) {
        const { errors, warnings } = checkText(T.en[key], text);
        errors.forEach(e => console.error(`❌ ${key}: ${e}`));
        warnings.forEach(w => console.log(`⚠️  ${key}: ${w}`));
        failed += errors.length;
    }
    if (failed || !Object.keys(texts).length) { console.error('Nothing was written.'); return 1; }
    fs.writeFileSync(I18N_FILE, writeTexts(fs.readFileSync(I18N_FILE, 'utf8'), lang, texts));
    console.log(`✅ ${Object.keys(texts).length} texts written to ${lang}`);
    return 0;
}

module.exports = { pagesOf, untranslated, parseLines, checkText, writeTexts };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
