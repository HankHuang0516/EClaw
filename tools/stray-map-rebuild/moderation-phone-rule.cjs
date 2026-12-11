'use strict';
// Phone number rule of the Stray Map App API content check (2026-12-11).
//
// The content check refuses any text with a phone number in it. It finds one with a pattern that takes every run of
// nine or more digits, spaces and hyphens that starts and ends with a digit, so it also took dates (2026-12-10, and
// 115-12-10 in Taiwan's ROC years) and shelter case numbers (GAAAG1151210003): a shelter announcement copied into a
// report was refused as spam (422 content_rejected:description:spam), and searching for a case number found nothing.
//
// applyPhoneRule() keeps that pattern, and lets a run it takes through only when every digit in the run belongs to
//  - a date: year-month-day with a four-digit year (19xx, 20xx) or a three-digit ROC year (1xx), or day-month-year /
//    month-day-year with a four-digit year, the same separator twice: -, / or . (spaces around it allowed) or a space;
//  - a time of day (14:30);
//  - a shelter case number: ROC year, month, day and a three-digit count (1151210003), right after two or more letters
//    (GAAAG1151210003) or on its own.
// A run with one digit that belongs to none of them (09 12-25-2026, 2026-12-10 0912345678) is refused as before. So
// the rule never refuses a text the old rule accepted, and a phone number next to a date or a case number, or joined
// to one, is still refused.
//
// The App API is deployed as a package whose compiled apps/api/dist/moderation.js is carried from release to release;
// applyPhoneRule() turns the compiled module without the rule into one with it, and refuses a module it does not
// recognise rather than leave the check half changed. linux-build.cjs also checks the module is the one this was
// written against (COMPILED_MODERATION_SHA256).

const MARK = 'containsPhoneNumber';
const COMPILED_MODERATION_SHA256 = 'b976d29d4ea2e18c5288ffa62c5ce313b5f8b57acc226218f4d6007757b5b0a7';
const PATTERN_LINE = String.raw`const PHONE_NUMBER_RE = /\+?\d[\d\s\-]{7,}\d/;`;
const CHECK_LINE = '    if (PHONE_NUMBER_RE.test(collapsed)) {';
const NEW_CHECK_LINE = `    if (${MARK}(collapsed)) {`;
const COMMENT_LINE = '// Dates, times and shelter case numbers are not phone numbers (2026-12-11, tools/stray-map-rebuild/moderation-phone-rule.cjs).';
const BLOCK = String.raw`
${COMMENT_LINE}
const PHONE_EXPLAINED_RES = [
    /(?=((?<![\d+])(?:(?:19|20)\d{2}|1\d{2})(?<ymd>\s?[-\/.]\s?|\s)(?:0?[1-9]|1[0-2])\k<ymd>(?:0?[1-9]|[12]\d|3[01])(?!\d)))/g,
    /(?=((?<![\d+])(?:0?[1-9]|[12]\d|3[01])(?<dmy>\s?[-\/.]\s?|\s)(?:0?[1-9]|[12]\d|3[01])\k<dmy>(?:19|20)\d{2}(?!\d)))/g,
    /(?=((?<!\d)(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?!\d)))/g,
    /(?=((?<![A-Za-z0-9])(?:[A-Za-z]{2,})?1\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}(?![A-Za-z0-9])))/g
];
const PHONE_RUN_RE = new RegExp(PHONE_NUMBER_RE.source, "g");
function containsPhoneNumber(text) {
    const explained = new Uint8Array(text.length);
    for (const re of PHONE_EXPLAINED_RES)
        for (const found of text.matchAll(re))
            explained.fill(1, found.index, found.index + found[1].length);
    for (const run of text.matchAll(PHONE_RUN_RE))
        for (let i = run.index; i < run.index + run[0].length; i++)
            if (text[i] >= "0" && text[i] <= "9" && !explained[i])
                return true;
    return false;
}`;

const count = (text, part) => text.split(part).length - 1;
const line = text => '\n' + text + '\n';

function applyPhoneRule(moderation) {
    if (typeof moderation !== 'string') throw new TypeError('PHONE_RULE_MODULE');
    if (moderation.includes(MARK)) throw new Error('PHONE_RULE_ALREADY_APPLIED');
    if (count(moderation, line(PATTERN_LINE)) !== 1) throw new Error('PHONE_RULE_PATTERN');
    if (count(moderation, line(CHECK_LINE)) !== 1) throw new Error('PHONE_RULE_CHECK');
    if (count(moderation, 'PHONE_NUMBER_RE') !== 2) throw new Error('PHONE_RULE_OTHER_USE');
    return moderation
        .replace(line(PATTERN_LINE), () => line(PATTERN_LINE + BLOCK))
        .replace(line(CHECK_LINE), () => line(NEW_CHECK_LINE));
}

module.exports = { applyPhoneRule, COMPILED_MODERATION_SHA256, PATTERN_LINE, CHECK_LINE, NEW_CHECK_LINE, COMMENT_LINE };
