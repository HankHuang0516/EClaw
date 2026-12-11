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
//  - a shelter case number on its own, written right after its letters and with no letter right after it
//    (GAAAG1151210003: an ROC date and a three-digit count); or
//  - a date, then maybe either a second date that ends a range (and after it maybe a time, a time range or a number as
//    below), or one more part: a time (14:30, 24:00) or a time range (09:00-17:00); or, right before a Chinese
//    character, an end date without a year (2026-12-10 12/24截止) or a number of up to three digits (2026-12-10 14時,
//    an age or a weight on the next line: 3歲, 13.5公斤, 150公克). A date is year-month-day, the year 20xx or an ROC
//    year 100-129, with the same -, / or . twice, with spaces, or written together (20261210), and it must be a real
//    day. A second date is written the same way as the first, not together, and falls on it or within a year after
//    it; an end date without a year falls within the year after the date. Two parts are joined by one mark at most,
//    with or without spaces around it.
// A number with a +, with a digit left over, or that starts any other way (0912 2026-12-10, 09:12-2026-1-2,
// (02)25-12-2026, 1121210003 on its own) is refused as before. So the rule never refuses a text the old rule accepted,
// and a phone number in its usual grouping is still refused next to a date, a time or a case number, or joined to one.
//
// The App API is deployed as a package whose compiled apps/api/dist/moderation.js is carried from release to release;
// applyPhoneRule() turns the compiled module without the rule into one with it, and refuses a module it does not
// recognise rather than leave the check half changed. linux-build.cjs also checks the module it starts from
// (COMPILED_MODERATION_SHA256) and the one it makes (PATCHED_MODERATION_SHA256) are the ones this was written for.

const MARK = 'containsPhoneNumber';
const COMPILED_MODERATION_SHA256 = 'b976d29d4ea2e18c5288ffa62c5ce313b5f8b57acc226218f4d6007757b5b0a7';
const PATCHED_MODERATION_SHA256 = '3d5ae9e4fbccaf03b94f569a69875b7c09b671892be12d99a75af4810f533a56';
const PATTERN_LINE = String.raw`const PHONE_NUMBER_RE = /\+?\d[\d\s\-]{7,}\d/;`;
const CHECK_LINE = '    if (PHONE_NUMBER_RE.test(collapsed)) {';
const NEW_CHECK_LINE = `    if (${MARK}(collapsed)) {`;
const COMMENT_LINE = '// Dates, times and shelter case numbers are not phone numbers (2026-12-11, tools/stray-map-rebuild/moderation-phone-rule.cjs).';
const BLOCK = String.raw`
${COMMENT_LINE}
const WRITTEN_NUMBER_RE = /[\s0-9()+\-\/.:\u2010-\u2015\u2212\uFF08\uFF09\uFF0B\uFF0D-\uFF1A]+/g;
const NUMBER_PARTS = [
    { kind: "date", year: 1, sep: 2, month: 3, day: 4, re: /(20\d\d|1[0-2]\d)\s?([-\/.\u2010-\u2015\u2212\uFF0D-\uFF0F])\s?(0?[1-9]|1[0-2])\s?\2\s?(0?[1-9]|[12]\d|3[01])(?![0-9\uFF10-\uFF19])/y },
    { kind: "date", year: 1, month: 2, day: 3, re: /(20\d\d|1[0-2]\d)\s(0?[1-9]|1[0-2])\s(0?[1-9]|[12]\d|3[01])(?![0-9\uFF10-\uFF19])/y },
    { kind: "date", together: true, year: 1, month: 2, day: 3, re: /(20\d\d|1[0-2]\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?![0-9\uFF10-\uFF19])/y },
    { kind: "case", year: 1, month: 2, day: 3, re: /(1[0-2]\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{3}(?![0-9\uFF10-\uFF19])/y },
    { kind: "times", re: /(?:[01]?\d|2[0-3])\s?[:\uFF1A]\s?[0-5]\d\s?[-\u2010-\u2015\u2212\uFF0D]\s?(?:(?:[01]?\d|2[0-3])\s?[:\uFF1A]\s?[0-5]\d|24\s?[:\uFF1A]\s?00)(?![0-9\uFF10-\uFF19])/y },
    { kind: "time", re: /(?:(?:[01]?\d|2[0-3])\s?[:\uFF1A]\s?[0-5]\d(?:\s?[:\uFF1A]\s?[0-5]\d)?|24\s?[:\uFF1A]\s?00(?:\s?[:\uFF1A]\s?00)?)(?![0-9\uFF10-\uFF19])/y },
    { kind: "monthDay", month: 1, day: 2, re: /(0?[1-9]|1[0-2])\s?[-\/.\u2010-\u2015\u2212\uFF0D-\uFF0F]\s?(0?[1-9]|[12]\d|3[01])(?![0-9\uFF10-\uFF19])/y },
    { kind: "short", re: /(?:(?:0|[1-9]\d{0,2})\.\d\d?|\d{1,3})(?![0-9\uFF10-\uFF19])/y }
];
const NUMBER_PART_NEXT = {
    date: ["date", "times", "time", "monthDay", "short"],
    endDate: ["times", "time", "short"],
    case: [],
    times: [],
    time: [],
    monthDay: [],
    short: []
};
const NUMBER_TAILS = ["monthDay", "short"];
function isDigitChar(char) {
    return (char >= "0" && char <= "9") || (char >= "\uFF10" && char <= "\uFF19");
}
function isCalendarDay(year, month, day) {
    const february = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
    return day <= [31, february, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}
// start: the date the number begins with, which a second date (the end of a range) and an end date without a year go
// with. A year of three digits is an ROC year. An end date without a year is in the year of the start date, or in the
// next one when it comes earlier in the year. form: how a date is written (which pattern, and which mark). A date
// written together does not end a range: a phone number can end in eight digits that read as one (02-20261210).
function readNumberPart(body, at, kinds, start) {
    for (const [index, part] of NUMBER_PARTS.entries()) {
        if (!kinds.includes(part.kind))
            continue;
        part.re.lastIndex = at;
        const found = part.re.exec(body);
        if (!found)
            continue;
        const end = at + found[0].length;
        if (!part.day)
            return { kind: part.kind, end, start };
        const month = Number(found[part.month]), day = Number(found[part.day]);
        let roc, year;
        if (part.year) {
            roc = found[part.year].length === 3;
            year = Number(found[part.year]) + (roc ? 1911 : 0);
        }
        else if (start) {
            roc = start.roc;
            year = start.year + (month * 100 + day < start.month * 100 + start.day ? 1 : 0);
        }
        else
            continue;
        if (!isCalendarDay(year, month, day))
            continue;
        const form = index + (part.sep ? found[part.sep] : "");
        const date = { roc, form, year, month, day, time: Date.UTC(year, month - 1, day) };
        if (part.kind !== "date" || !start)
            return { kind: part.kind, end, start: part.kind === "date" ? date : start };
        if (!part.together && date.form === start.form && date.roc === start.roc && date.time >= start.time
            && date.time - start.time <= 366 * 86400000)
            return { kind: "endDate", end, start };
    }
    return null;
}
// glued: two letters come right before the first digit and no letter right after the last one, as with a case number.
// beforeChinese: a Chinese character comes right after the number, as a unit or a word does.
function isDatesAndCaseNumbers(number, glued, beforeChinese) {
    if (/[+\uFF0B]/.test(number))
        return false;
    let at = 0, end = number.length;
    while (at < end && !isDigitChar(number[at]))
        at++;
    while (end > at && !isDigitChar(number[end - 1]))
        end--;
    const body = number.slice(0, end);
    let kinds = glued && at === 0 ? ["date", "case"] : ["date"], start = null;
    while (at < end) {
        const part = readNumberPart(body, at, kinds, start);
        if (!part)
            return false;
        if (NUMBER_PART_NEXT[part.kind].length === 0 && part.end !== end)
            return false;
        if (NUMBER_TAILS.includes(part.kind) && !beforeChinese)
            return false;
        kinds = NUMBER_PART_NEXT[part.kind];
        start = part.start;
        at = part.end;
        while (at < end && !isDigitChar(body[at]))
            at++;
        if (!/^\s?\S?\s?$/.test(body.slice(part.end, at)))
            return false;
    }
    return true;
}
function containsPhoneNumber(text) {
    for (const found of text.matchAll(WRITTEN_NUMBER_RE)) {
        if (!PHONE_NUMBER_RE.test(found[0]))
            continue;
        const after = text.charAt(found.index + found[0].length);
        const glued = /^[A-Za-z]{2}$/.test(text.slice(Math.max(0, found.index - 2), found.index))
            && !(isDigitChar(found[0][found[0].length - 1]) && /[A-Za-z]/.test(after));
        const beforeChinese = /[\u3400-\u9FFF]/.test(after);
        if (!isDatesAndCaseNumbers(found[0], glued, beforeChinese))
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
