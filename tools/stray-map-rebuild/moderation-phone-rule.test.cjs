'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { applyPhoneRule, PATTERN_LINE, CHECK_LINE, NEW_CHECK_LINE, COMMENT_LINE } = require('./moderation-phone-rule.cjs');

// The parts of the compiled moderation module the change touches, written the way apps/api/dist/moderation.js writes
// them (the lexicons and the URL check around them are left out; the phone check is the only one involved).
const moderation = `const SPAM_INDICATORS_EN = [
    "whatsapp"
];
${PATTERN_LINE}
export function moderateText(input) {
    if (typeof input !== "string")
        return { ok: true, normalized: "" };
    const collapsed = input.replace(/\\s+/g, " ").trim();
    for (const term of SPAM_INDICATORS_EN)
        if (collapsed.toLowerCase().includes(term))
            return { ok: false, reason: "spam", terms: [term] };
${CHECK_LINE}
        return { ok: false, reason: "spam", terms: ["phone_number"] };
    }
    return { ok: true, normalized: collapsed };
}
`;

let before, after;
test.before(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-rule-'));
    fs.writeFileSync(path.join(dir, 'before.mjs'), moderation);
    fs.writeFileSync(path.join(dir, 'after.mjs'), applyPhoneRule(moderation));
    before = (await import(pathToFileURL(path.join(dir, 'before.mjs')).href)).moderateText;
    after = (await import(pathToFileURL(path.join(dir, 'after.mjs')).href)).moderateText;
    fs.rmSync(dir, { recursive: true, force: true });
});
const refusedAsPhone = verdict => !verdict.ok && verdict.reason === 'spam' && verdict.terms.includes('phone_number');

const dates = [
    '2026-12-10',
    '入所日期：2026-12-10',
    '入所日期 115-12-10',
    '2026-12-10 14:30 入所',
    '10-12-2026',
    '12-25-2026',
    '公告期間 2026-12-10 至 2026-12-24',
    '115-12-10~115-12-24',
    '2026-12-10 2026-12-24',
    '2026-12-10 - 2026-12-24',
];
const caseNumbers = [
    'GAAAG1151210003',
    '收容編號：GAAAG1151210003',
    '收容編號 GAAAG1151210003，入所日期 2026-12-10',
    'GAAAG1151210003 / GAAAG1151210004',
    '收容公告轉載：米克斯犬，公，黑色短毛，入所日期 2026-12-10，收容編號 GAAAG1151210003，目前在動物之家等待認養。',
];
const withPhone = [
    '入所日期 2026-12-10，電話 0912-345-678',
    '收容編號 GAAAG1151210003 0912345678',
    'GAAAG1151210003-0912345678',
    '115-12-10 聯絡 02-2345-6789',
    '2026-12-10 +886 912 345 678',
    '收容編號 GAAAG1151210003，(02)2345-6789',
    '入所 2026-12-10 收容編號 GAAAG1151210003 聯絡 0912 345 678',
    '2026-12-10-0912345678',
];
const phones = [
    '0912-345-678', '0912345678', '0912 345 678', '02-2345-6789', '(02)2345-6789', '+886 912 345 678',
    '+886-912-345-678', '886912345678', '06-12-20-34-56', '03-12-2045-678', '0912-12-2026', '+33 6 12 34 56 78',
    '206 555 0123',
];
const lettersAndPhone = [
    'TEL0912345678', 'LINE0912345678', 'LINEID0912345678', 'ID0912345678', 'WA0912345678', 'CALL0912345678',
    'MYTEL0212345678', 'AB0912345678', 'AB0223456789', 'AB886912345678', 'GAAAG11512100030912345678',
    'tel0912345678', 'Tel0912345678', 'O912345678',
];

test('dates are no longer refused as phone numbers', () => {
    for (const text of dates) {
        assert.ok(refusedAsPhone(before(text)), `the old rule refused ${text}`);
        assert.deepEqual(after(text), { ok: true, normalized: text }, text);
    }
});

test('shelter case numbers are no longer refused as phone numbers', () => {
    for (const text of caseNumbers) {
        assert.ok(refusedAsPhone(before(text)), `the old rule refused ${text}`);
        assert.deepEqual(after(text), { ok: true, normalized: text }, text);
    }
});

test('a phone number next to a date or a case number is still refused', () => {
    for (const text of withPhone) {
        assert.ok(refusedAsPhone(before(text)), `the old rule refused ${text}`);
        assert.ok(refusedAsPhone(after(text)), `still refused: ${text}`);
    }
});

test('phone numbers on their own, and joined to letters that name a contact, to a single letter or to a case number, are still refused', () => {
    for (const text of [...phones, ...lettersAndPhone]) {
        assert.ok(refusedAsPhone(before(text)), `the old rule refused ${text}`);
        assert.ok(refusedAsPhone(after(text)), `still refused: ${text}`);
    }
});

test('the other checks run as before', () => {
    assert.deepEqual(after('whatsapp me'), before('whatsapp me'));
    assert.deepEqual(after('親人的橘貓，在 7-11 旁邊'), { ok: true, normalized: '親人的橘貓，在 7-11 旁邊' });
    assert.deepEqual(after(42), { ok: true, normalized: '' });
});

test('the rule never refuses a text the old rule accepted', () => {
    // Random texts joined from pieces of dates, case numbers and phone numbers.
    const pieces = ['2026', '1999', '115', '12', '10', '24', '31', '0912', '345', '678', '886', '1151210003', 'GAAAG',
        'TEL', 'ID', 'A', 'a', '0', '9', '-', '-', '/', '.', ' ', ' ', '+', '~', '號', '：'];
    let seed = 20261211;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let loosened = 0, stillRefused = 0;
    for (let i = 0; i < 40000; i++) {
        let text = '';
        for (let n = 2 + Math.floor(next() * 9); n > 0; n--) text += pieces[Math.floor(next() * pieces.length)];
        const was = refusedAsPhone(before(text)), is = refusedAsPhone(after(text));
        assert.ok(was || !is, `newly refused: ${JSON.stringify(text)}`);
        if (was && !is) loosened++;
        if (was && is) stillRefused++;
    }
    assert.ok(loosened > 100, `loosened ${loosened}`);
    assert.ok(stillRefused > 100, `still refused ${stillRefused}`);
});

test('the change is the new block and the one check line, and a module it does not recognise is refused', () => {
    const changed = applyPhoneRule(moderation);
    const oldLines = moderation.split('\n'), newLines = changed.split('\n');
    assert.deepEqual(oldLines.filter(line => !newLines.includes(line)), [CHECK_LINE]);
    assert.ok(newLines.includes(NEW_CHECK_LINE));
    assert.equal(newLines.indexOf(PATTERN_LINE) + 1, newLines.indexOf(COMMENT_LINE));
    assert.throws(() => applyPhoneRule(changed), /PHONE_RULE_ALREADY_APPLIED/);
    assert.throws(() => applyPhoneRule(moderation.replace(PATTERN_LINE, 'const PHONE_NUMBER_RE = /\\d{9,}/;')), /PHONE_RULE_PATTERN/);
    assert.throws(() => applyPhoneRule(moderation.replace(CHECK_LINE, '    if (PHONE_NUMBER_RE.test(input)) {')), /PHONE_RULE_CHECK/);
    assert.throws(() => applyPhoneRule(moderation + 'export const again = PHONE_NUMBER_RE;\n'), /PHONE_RULE_OTHER_USE/);
    assert.throws(() => applyPhoneRule(null), /PHONE_RULE_MODULE/);
});
