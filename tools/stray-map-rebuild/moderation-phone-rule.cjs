'use strict';
// Phone number rule of the Stray Map App API content check (2026-12-11).
//
// The content check refuses any text with a phone number in it. It finds one with a pattern that takes every run of
// nine or more digits, spaces and hyphens that starts and ends with a digit, so it also took dates (2026-12-10, and
// 115-12-10 in Taiwan's ROC years) and shelter case numbers (GAAAG1151210003): a shelter announcement copied into a
// report was refused as spam (422 content_rejected:description:spam), and searching for a case number found nothing.
//
// applyPhoneRule() keeps that pattern. Where it finds something, the whole written number around it is read: its
// digits and the spaces and marks a phone number is written with between them (- / . : ( ) +). The number is let
// through only when it reads from left to right, each digit in exactly one part, as
//  - first a date or a shelter case number. A date is year-month-day, the year 20xx or an ROC year 100-129, with the
//    same -, / or . twice, with spaces, or written together (20261210), and it must be a real day. A case number is
//    an ROC date and a three-digit count (1151210003, GAAAG1151210003);
//  - then more dates and case numbers, a time right after a date (14:30, 09:00-17:00), and at the very end, just
//    before a Chinese character or the end of the text, an end date without a year (2026-12-10-12-24) or one or two
//    digits (2026-12-10 14時, an age on the next line).
// A number with a +, with a digit left over, or that starts any other way (0912 2026-12-10, 09:12-2026-1-2,
// (02)25-12-2026) is refused as before. So the rule never refuses a text the old rule accepted, and a phone number
// next to a date or a case number, or joined to one, is still refused.
//
// The App API is deployed as a package whose compiled apps/api/dist/moderation.js is carried from release to release;
// applyPhoneRule() turns the compiled module without the rule into one with it, and refuses a module it does not
// recognise rather than leave the check half changed. linux-build.cjs also checks the module it starts from
// (COMPILED_MODERATION_SHA256) and the one it makes (PATCHED_MODERATION_SHA256) are the ones this was written for.

const MARK = 'containsPhoneNumber';
const COMPILED_MODERATION_SHA256 = 'b976d29d4ea2e18c5288ffa62c5ce313b5f8b57acc226218f4d6007757b5b0a7';
const PATCHED_MODERATION_SHA256 = '3b5c26f27386895a0d6d5f4c49dde9c89993331bfde2e64a85ab7ce142a85dca';
const PATTERN_LINE = String.raw`const PHONE_NUMBER_RE = /\+?\d[\d\s\-]{7,}\d/;`;
const CHECK_LINE = '    if (PHONE_NUMBER_RE.test(collapsed)) {';
const NEW_CHECK_LINE = `    if (${MARK}(collapsed)) {`;
const COMMENT_LINE = '// Dates, times and shelter case numbers are not phone numbers (2026-12-11, tools/stray-map-rebuild/moderation-phone-rule.cjs).';
const BLOCK = String.raw`
${COMMENT_LINE}
const WRITTEN_NUMBER_RE = /[\s0-9()+\-\/.:‐-―−（）＋－-：]+/g;
const NUMBER_PARTS = [
    { kind: "date", year: 1, month: 3, day: 4, re: /(20\d\d|1[0-2]\d)\s?([-\/.‐-―−－-／])\s?(0?[1-9]|1[0-2])\s?\2\s?(0?[1-9]|[12]\d|3[01])(?![0-9０-９])/y },
    { kind: "date", year: 1, month: 2, day: 3, re: /(20\d\d|1[0-2]\d)\s(0?[1-9]|1[0-2])\s(0?[1-9]|[12]\d|3[01])(?![0-9０-９])/y },
    { kind: "date", year: 1, month: 2, day: 3, re: /(20\d\d|1[0-2]\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?![0-9０-９])/y },
    { kind: "case", year: 1, month: 2, day: 3, re: /(1[0-2]\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{3}(?![0-9０-９])/y },
    { kind: "times", re: /(?:[01]?\d|2[0-3])[:：][0-5]\d(?:[:：][0-5]\d)?\s?[-‐-―−－]\s?(?:[01]?\d|2[0-3])[:：][0-5]\d(?:[:：][0-5]\d)?(?![0-9０-９])/y },
    { kind: "time", re: /(?:[01]?\d|2[0-3])[:：][0-5]\d(?:[:：][0-5]\d)?(?![0-9０-９])/y },
    { kind: "monthDay", month: 1, day: 2, re: /(0?[1-9]|1[0-2])\s?[-\/.‐-―−－-／]\s?(0?[1-9]|[12]\d|3[01])(?![0-9０-９])/y },
    { kind: "short", re: /\d\d?(?![0-9０-９])/y }
];
const NUMBER_PART_NEXT = {
    start: ["date", "case"],
    date: ["date", "case", "times", "time", "monthDay", "short"],
    case: ["date", "case", "short"],
    time: ["date", "case", "short"],
    times: ["date", "case"],
    monthDay: [],
    short: []
};
function isDigitChar(char) {
    return (char >= "0" && char <= "9") || (char >= "０" && char <= "９");
}
function isCalendarDay(year, month, day) {
    const february = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
    return day <= [31, february, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}
function readNumberPart(body, at, kinds) {
    for (const part of NUMBER_PARTS) {
        if (!kinds.includes(part.kind))
            continue;
        part.re.lastIndex = at;
        const found = part.re.exec(body);
        if (!found)
            continue;
        if (part.day) {
            const year = part.year ? Number(found[part.year]) : 2024;
            if (!isCalendarDay(year < 1000 ? year + 1911 : year, Number(found[part.month]), Number(found[part.day])))
                continue;
        }
        return { kind: part.kind, end: at + found[0].length };
    }
    return null;
}
function isDatesAndCaseNumbers(number, tailAllowed) {
    if (/[+＋]/.test(number))
        return false;
    let at = 0, end = number.length;
    while (at < end && !isDigitChar(number[at]))
        at++;
    while (end > at && !isDigitChar(number[end - 1]))
        end--;
    const body = number.slice(0, end);
    for (let kind = "start"; at < end;) {
        const part = readNumberPart(body, at, NUMBER_PART_NEXT[kind]);
        if (!part)
            return false;
        if (NUMBER_PART_NEXT[part.kind].length === 0 && (part.end !== end || !tailAllowed))
            return false;
        kind = part.kind;
        at = part.end;
        while (at < end && !isDigitChar(body[at]))
            at++;
    }
    return true;
}
function containsPhoneNumber(text) {
    for (const found of text.matchAll(WRITTEN_NUMBER_RE)) {
        const after = text.charAt(found.index + found[0].length);
        if (PHONE_NUMBER_RE.test(found[0]) && !isDatesAndCaseNumbers(found[0], after === "" || /[㐀-鿿]/.test(after)))
            return true;
    }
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

module.exports = {
    applyPhoneRule, COMPILED_MODERATION_SHA256, PATCHED_MODERATION_SHA256, PATTERN_LINE, CHECK_LINE, NEW_CHECK_LINE, COMMENT_LINE,
};
