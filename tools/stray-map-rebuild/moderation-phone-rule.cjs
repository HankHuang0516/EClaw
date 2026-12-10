'use strict';
// Phone number rule of the Stray Map App API content check (2026-12-11).
//
// The content check refuses any text with a phone number in it. It finds one with a pattern that takes every run of
// nine or more digits, spaces and hyphens that starts and ends with a digit, so it also took dates (2026-12-10, and
// 115-12-10 in Taiwan's ROC years) and shelter case numbers (GAAAG1151210003): a shelter announcement copied into a
// report was refused as spam (422 content_rejected:description:spam), and searching for a case number found nothing.
//
// applyPhoneRule() keeps that pattern and sets two kinds of text aside before it looks:
//  - a date: year-month-day with a four-digit year (19xx, 20xx) or a three-digit ROC year (100-199), or
//    day-month-year / month-day-year with a four-digit year; written with -, / or . (the same one twice). A date that
//    a separator and more digits continue on either side (06-12-20-34-56) is left alone;
//  - a case number: two or more capital letters directly followed by digits (and more capitals or digits). It is left
//    alone when the letters say how to reach someone (TEL, LINE, ID, WHATSAPP, ...), when the digits after the letters
//    start with 0 (every Taiwan phone number does), or when it holds more than ten digits in a row (a shelter case
//    number holds ten: ROC year, month, day and a three-digit count).
// What is set aside becomes a character the pattern does not take, so the rule never refuses a text the old rule
// accepted, and a phone number anywhere else in the text (GAAAG1151210003 0912345678) is still refused.
//
// The App API is deployed as a package whose compiled apps/api/dist/moderation.js is carried from release to release;
// applyPhoneRule() turns the compiled module without the rule into one with it, and refuses a module it does not
// recognise rather than leave the check half changed.

const MARK = 'containsPhoneNumber';
const PATTERN_LINE = String.raw`const PHONE_NUMBER_RE = /\+?\d[\d\s\-]{7,}\d/;`;
const CHECK_LINE = '    if (PHONE_NUMBER_RE.test(collapsed)) {';
const NEW_CHECK_LINE = `    if (${MARK}(collapsed)) {`;
const COMMENT_LINE = '// Dates and shelter case numbers are not phone numbers (2026-12-11, tools/stray-map-rebuild/moderation-phone-rule.cjs).';
const BLOCK = String.raw`
${COMMENT_LINE}
const PHONE_DATE_RE = /(?<![\d+])(?<!\d[-\/.])(?:(?:19|20)\d{2}|1\d{2})([-\/.])(?:0?[1-9]|1[0-2])\1(?:0?[1-9]|[12]\d|3[01])(?!\d)(?![-\/.]\d)|(?<![\d+])(?<!\d[-\/.])(?:0?[1-9]|[12]\d|3[01])([-\/.])(?:0?[1-9]|[12]\d|3[01])\2(?:19|20)\d{2}(?!\d)(?![-\/.]\d)/g;
const PHONE_CASE_NUMBER_RE = /(?<![A-Za-z0-9])([A-Z]{2,})(?!0)\d[A-Z0-9]*(?![A-Za-z0-9])/g;
const PHONE_CONTACT_WORD_RE = /TEL|PHONE|CALL|LINE|WHATSAPP|WECHAT|WEIXIN|VIBER|TELEGRAM|KAKAO|SMS|MOBILE|CELL|FAX|HOTLINE|CONTACT|(?:ID|NO|WA|WX|TG|PH|MOB)$/;
function containsPhoneNumber(text) {
    const rest = text
        .replace(PHONE_DATE_RE, "_")
        .replace(PHONE_CASE_NUMBER_RE, (found, letters) => (PHONE_CONTACT_WORD_RE.test(letters) || /\d{11}/.test(found) ? found : "_"));
    return PHONE_NUMBER_RE.test(rest);
}`;

const count = (text, part) => text.split(part).length - 1;

function applyPhoneRule(moderation) {
    if (typeof moderation !== 'string') throw new TypeError('PHONE_RULE_MODULE');
    if (moderation.includes(MARK)) throw new Error('PHONE_RULE_ALREADY_APPLIED');
    if (count(moderation, PATTERN_LINE) !== 1) throw new Error('PHONE_RULE_PATTERN');
    if (count(moderation, CHECK_LINE) !== 1) throw new Error('PHONE_RULE_CHECK');
    if (count(moderation, 'PHONE_NUMBER_RE') !== 2) throw new Error('PHONE_RULE_OTHER_USE');
    return moderation
        .replace(PATTERN_LINE, () => PATTERN_LINE + BLOCK)
        .replace(CHECK_LINE, () => NEW_CHECK_LINE);
}

module.exports = { applyPhoneRule, PATTERN_LINE, CHECK_LINE, NEW_CHECK_LINE, COMMENT_LINE };
