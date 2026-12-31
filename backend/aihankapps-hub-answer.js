'use strict';
// What Hank's answer on an alert means (2026-12-29). He answered「B」; only the letter was passed on, the seat could not see
// the options and guessed「其餘停用」when B said「全部留著」. Whoever passes his answer on now gets the question as he saw it
// (ask) and the option's own words (choice): 「Hank 選 B＝全部留著」. An answer that cannot be matched says so instead.
const NO_MATCH = '選項對不上，不要猜，問 Mac';
const half = s => String(s || '').replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
// Quoted words are examples of what to type (回「1A 2A」), not options.
const unquoted = s => half(s).replace(/「[^「」]*」/g, m => ' '.repeat(m.length));

const tidy = s => {
    let t = s.trim().replace(/^[)）.、:：\s]+/, '').replace(/^[（(]建議[)）]\s*[:：、]?\s*/, '');
    t = t.replace(/[\s／/|｜、，,；;。]+$/, '').replace(/(?:還是|或者|或是|或)$/, '').replace(/[\s／/、，,；;。]+$/, '').trim();
    const only = /^[（(]([^（()）]+)[)）]$/.exec(t);
    return only ? only[1].trim() : t;
};
// [labels in order] found in one question. A run counts only when every option says something, so「請選 A 或 B。」is skipped.
function options(text, labels) {
    const src = half(text), seen = unquoted(text), marks = [];
    const re = new RegExp(`(^|[\\s，,、。；;：:／/|｜（(是選])([${labels}])(?![A-Za-z0-9～~月日號%])`, 'g');
    for (let m; (m = re.exec(seen));) { marks.push({ label: m[2], from: m.index + m[1].length, to: m.index + m[0].length }); re.lastIndex = m.index + m[0].length; }
    let best = {};
    marks.forEach((first, i) => {
        if (first.label !== labels[0]) return;
        const run = [first];
        for (let j = i + 1; j < marks.length && run.length < labels.length; j++) {
            if (marks[j].label === labels[0]) break;
            if (marks[j].label === labels[run.length]) run.push(marks[j]);
        }
        const found = {};
        run.forEach((mark, k) => {
            let words = src.slice(mark.to, k + 1 < run.length ? run[k + 1].from : src.length);
            if (k + 1 === run.length) words = words.replace(/^([)）.、:：\s]*)/, '').split(/[。？?\n]/)[0];
            words = tidy(words);
            if (/[\p{L}\p{N}]/u.test(words)) found[mark.label] = words;
        });
        if (run.length >= 2 && Object.keys(found).length === run.length && run.length >= Object.keys(best).length) best = found;
    });
    return best;
}
// 「1. …A…／B…。2. …A…／B…」 → { 1: {A,B}, 2: {A,B} }; one question → null
function questions(text) {
    const seen = unquoted(text), at = [];
    for (const m of seen.matchAll(/(?:^|[\s。；;：:])([1-9])\s*[.、)）]/g)) if (Number(m[1]) === at.length + 1) at.push({ from: m.index, to: m.index + m[0].length });
    if (at.length < 2) return null;
    const out = {};
    at.forEach((q, i) => { out[i + 1] = options(half(text).slice(q.to, i + 1 < at.length ? at[i + 1].from : undefined), 'ABCDEFGH'); });
    return Object.values(out).some(o => Object.keys(o).length) ? out : null;
}
// Options each on a line of their own (「A 照這版填」⏎「B 要改」). 2026-12-31: a notice listed what would change as 1. 2. 3. and asked
// A or B underneath; the list was read as three questions, so his「A」matched nothing. The numbers of such a list are never
// options. → null unless there is exactly one block, in order from A, and no other option anywhere else.
function lineOptions(text) {
    const lines = half(text).split('\n'), rows = [];
    lines.forEach((line, at) => { const m = /^\s*([A-H])(?=[\s)）.、:：（(])(.*)$/.exec(line); if (m) rows.push({ label: m[1], at, words: tidy(m[2]) }); });
    if (rows.length < 2 || rows.some((row, i) => row.label !== 'ABCDEFGH'[i] || !/[\p{L}\p{N}]/u.test(row.words))) return null;
    const around = [lines.slice(0, rows[0].at), lines.slice(rows[rows.length - 1].at + 1)].map(part => part.join('\n'));
    if (around.some(part => Object.keys(options(part, 'ABCDEFGH')).length)) return null;
    return Object.fromEntries(rows.map(row => [row.label, row.words]));
}

// → null (he wrote words of his own) | 「Hank 選 B＝全部留著」 | NO_MATCH
function choiceOf(ask, plan) {
    const said = half(plan).trim().toUpperCase().replace(/^(?:我\s*)?(?:選|要|回)\s*/, '').replace(/[。.!！\s]+$/, '');
    const pairs = [...said.matchAll(/([1-9])\s*[.、:：]?\s*([A-H])(?![A-Z0-9])/g)];
    if (pairs.length && !said.replace(/([1-9])\s*[.、:：]?\s*([A-H])(?![A-Z0-9])/g, '').replace(/[\s，,、；;/／。]/g, '')) {
        const all = questions(ask) || {}, hit = pairs.map(p => [p[1] + p[2], (all[p[1]] || {})[p[2]]]);
        if (hit.some(h => !h[1])) return NO_MATCH;
        const left = Object.keys(all).filter(n => Object.keys(all[n]).length && !pairs.some(p => p[1] === n));
        return 'Hank 選 ' + hit.map(h => h.join('＝')).join('；') + (left.length ? `（第 ${left.join('、')} 題沒回，不要猜，問 Mac）` : '');
    }
    const whole = /^(?:[A-H]|[1-9])(?:[\s，,、/／和跟+＋]*(?:[A-H]|[1-9]))*$/.test(said);
    const lead = whole ? null : /^([A-H]|[1-9])(?=[\s，,。；;：:、（(])/.exec(said);
    if (!whole && !lead) return null;
    const picks = whole ? said.match(/[A-H]|[1-9]/g) : [lead[1]];
    const list = questions(ask) ? (/[A-H]/.test(picks[0]) && lineOptions(ask)) || {} : options(ask, /[A-H]/.test(picks[0]) ? 'ABCDEFGH' : '123456789');
    if (picks.some(p => !list[p])) return lead && /\d/.test(lead[1]) ? null : NO_MATCH;   // 「3 天後再說」is his own words
    return 'Hank 選 ' + picks.map(p => p + '＝' + list[p]).join('；') + (lead ? '（後面還有他寫的話，一起看）' : '');
}
// The question as he saw it, options included. 2026-12-31: the question said only「請選 A 或 B：…嗎？」and the options stood in the
// explanation under it (「A（建議）照這樣填」⏎「B 先不要送」), so his「A」matched nothing. Those lines are added to the question, but
// only when the question has no options itself, the explanation has exactly one block, and every letter still reads as its own line.
function withOptions(ask, note) {
    if (!ask || !note || questions(ask) || lineOptions(ask) || ['ABCDEFGH', '123456789'].some(l => Object.keys(options(ask, l)).length)) return ask;
    const found = lineOptions(note);
    if (!found) return ask;
    const full = ask + '\n' + Object.entries(found).map(([label, words]) => `${label} ${words}`).join('\n');
    return Object.entries(found).every(([label, words]) => {
        const got = choiceOf(full, label), head = `Hank 選 ${label}＝`;
        return got.startsWith(head) && got.length > head.length && words.startsWith(got.slice(head.length));
    }) ? full : ask;
}
module.exports = { choiceOf, options, questions, withOptions, NO_MATCH };
