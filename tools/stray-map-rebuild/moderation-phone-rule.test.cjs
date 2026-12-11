'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { applyPhoneRule, COMPILED_MODERATION_SHA256, PATCHED_MODERATION_SHA256, PATTERN_LINE, CHECK_LINE, NEW_CHECK_LINE, COMMENT_LINE } = require('./moderation-phone-rule.cjs');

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
const accepted = text => ({ ok: true, normalized: text.replace(/\s+/g, ' ').trim() });

const dates = [
    '2026-12-10',
    '入所日期：2026-12-10',
    '入所日期 115-12-10',
    '2026-12-10 14:30 入所',
    '入所 2026-12-10-14:30',
    '入所日期 2026 - 12 - 10',
    '入所日期：2026 -12- 10',
    '入所日期 2026 12 10',
    '公告期間 2026-12-10 至 2026-12-24',
    '115-12-10~115-12-24',
    '2026-12-10 2026-12-24',
    '2026-12-10 - 2026-12-24',
    '公告期間 2026-12-10-2026-12-24',
    '公告期間 2026-12-10/2026-12-24',
    '公告期間 2026-12-10-24 截止',
    '公告期間 2026-12-10 - 12-24 截止',
    '公告 2024-02-01 - 02-29 截止',
    '公告 2023-12-31 - 02/29截止',
    '公告 2026-12-20 - 01/05 截止',
    '公告期間 2026-12-10 - 2026-12-24 17:00',
    '公告期間 115-12-10-115-12-24',
    '2026-12-10 12/24截止',
    '入所 2026-12-10 14：30',
    '入所 2026-12-10 14時30分',
    '入所 115-12-10 09:00-17:00',
    '入所日期 2026-12-10\n3歲',
    '入所 2026-12-10\n13.5公斤',
    '入所 2026-12-10\n0.5歲',
    '入所日期 2026-12-10\n0.25公斤',
    '入所 2026-12-10\n4.31公斤',
    '入所 2026-12-10 14 : 30',
    '入所 2026-12-10 (3歲)',
    '2026-12-10, 100元',
    '入所日期:2026-12-10',
    '2024-02-29',
    '113-02-29',
    '拾獲 2026-12-10\n150公克',
    '報名截止 2026-12-10 24:00',
    '開放時段 2026-12-10 09:00-24:00',
    '2026-12-10 - 2026-12-10',
    '公告 2023-01-01 - 2024-01-02',
    '公告期間 2026-12-10 - 2026-12-11 09:00-17:00',
    '公告期間 2026-12-10 - 2026-12-11\n0.25公斤',
    '日期 2026-12-10 0.50公斤',
    '公告 2026-12-10 - 2026-12-24 24:00',
    '報名截止 2026-12-10 24:00:00',
    '公告 2026/12/10 - 2026/12/24',
    '拾獲 2026-12-10\n體重 1,200公克',
];
const caseNumbers = [
    'GAAAG1151210003 male',
    'GAAAG1151210003, 3歲',
    'GAAAG1151210003',
    '收容編號：GAAAG1151210003',
    '收容編號：gaaag1151210003',
    '收容編號 GAAAG1151210003，入所日期 2026-12-10',
    'GAAAG1151210003 / GAAAG1151210004',
    'GAAAG1130229001',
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
    '09 12-25-2026',
    '02 25-12-2026',
    '+886 9 12-25-2026',
    '入所 2026-12-10，電話 09 12-25-2026',
    '2026-12-10 23456789',
    'GAAAG1151210003 23456789',
    'GAAAG1151210003X0912-345-678',
    'GAAAG11512100030912345678',
    '20261210-0912345678',
    '2026-12-10 +3',
    '聯絡 2026-12-02-2026-1210',
];
// A phone number whose digits are grouped to look like dates, times or case numbers: two parts may not share a digit,
// the number must start with a year or a case number, and the marks around it (/ ( ) + :) belong to it.
const phoneWrittenAsDates = [
    '電話 09-12-2026-1-2',
    '電話 09 12 2026 1 2',
    '電話 09:12-2026-1-2',
    '入所 2026-12-10 09-12-2026-1-2',
    '收容編號 GAAAG1151210003-09-12-2026-1-2',
    '電話 02-25-2026-1-2',
    'GAAAG1151210003(02)25-12-2026',
    '電話 (02)25-27-2026',
    '免付費 0800/2026 - 1 - 2',
    '國際電話 +886 (0)9-12-2026-1-2',
    '國際電話 +33 (0)6-12-2026-1-2',
    '國際電話 +91 (0)1121210003',
    '09:12 115-12-1',
    '2026-12-10 09:12 12:34 56',
    '2026-12-10 09:12-12:34 56',
    '2026-12-10 09，12345678',
    '2026-12-10-09-12，345678',
    '2026-12-10 09:12-2026-1-2',
    '2026-12-10 02:25-2026-1-2',
    '2026-12-10 08:00-2026-1-2',
    '2026-12-10 13:01-2026-1-12',
    '2026-12-10 09:12:34-12:34:56',
    '電話 2026-12-10-12',
    '國際電話 120-2-5-5:50:12-3',
    '電話 1121210003',
    'GAAAG1151210912-120-2-16',
    'GAAAG1151210225-120-2-16',
    'GAAAG1151210033-120-2-16',
    'GAAAG1151210423-120-2-16',
    'GAAAG1151210052-120-2-16',
    'GAAAG1151210062-120-2-16',
    'GAAAG1151210072-120-2-16',
    'GAAAG1151210087-120-2-16',
    'GAAAG1151210800-120-2-16',
    'GAAAG1151208869-20261216',
    'GAAAG1151211381-1201216',
    'GAAAG1151210335-120-2-16',
    'GAAAG1151210002-1201216',
    'GAAAG1151210901-120-2-16',
    'TEL1201212000-1號',
    '2026-09-12-120-2-6-1號',
    '電話 120-2-5-120-1-29',
    '聯絡 2026-12-02-20261210',
    '聯絡 2026-12-04 20261210',
    '聯絡 20261202-20261210',
    '聯絡 20261202 20261210',
    '聯絡 1151203-1151210',
    '電話 2025-5-5--01-23號',
];
// Not a real day of the calendar.
const notDays = ['2026-02-30', 'GAAAG1150231003', '2025-02-29', '115-02-29', 'GAAAG1150229001', '115-13-01', '公告 2026-02-01 - 02-29 截止',
    '公告 2025-12-31 - 02/29截止', '公告 2024-12-31 - 02.29截止'];
// Kept refused on purpose: day-month-year is not written in Taiwan; a time first, anything after a time, and a time
// range without colons can be a phone number; ROC years before 100 and years before 2000 are left out; a case number
// is taken only on its own and right after its letters (ten digits on their own can be a phone number), not in pieces;
// a second date only ends a range (written the same way as the first, not together, on or after it, within a year);
// two parts are joined by one mark at most; a short number or an end date without a year is taken only right before
// a Chinese character, and a short number has two decimals at most and no thousands comma; a time range has no
// seconds and does not start at 24:00; digits are not mixed with full-width ones; a + is never taken.
const keptRefused = ['10-12-2026', '12-25-2026', '14:30 2026-12-10', '開放時段 0930-1730', '2345-0912', '099-12-10',
    '1999-12-31', 'GAAAG1151210-003', 'GAAAG115-12-10-003', '2026-12-10 3kg', '公告期間 2026-12-10-24，',
    '公告期間 2026-12-10-24', '收容編號：GAAAG-1151210003', '收容編號：GAAAG 1151210003', '收容編號：1151210003',
    '1151210003、1151210004', '2026-12-10 09:00-17:00\n3歲', '收容編號 GAAAG1151210003\n14:30 入所',
    '入所 2026-12-10 14:30 +08:00', '入所日期 2026-12-1０', '2026-12-10\t3\t8 公斤',
    '公告期間 2026-12-10 14:30 - 2026-12-24 17:00', '公告期間 2026-12-10 - 12/24 17:00截止', '入所日期 2026-12-10\n0-1歲',
    '收容編號 GAAAG1151210003\n2026-12-10T14:30', '收容編號 GAAAG1151210003. 2026-12-10 入所', '收容編號 GAAAG1151210003\n3歲',
    '公告期間 2026-12-24 - 2026-12-10', '公告期間 2026-12-10 - 115-12-24', '公告期間 2026-12-10 - 2028-01-05',
    '2026-12-10 2026-12-24 2026-12-31', '公告 20261210-20261224', '公告 2023-01-01 - 2024-01-03',
    '公告期間 2026-12-10 - 2026-12-11 12/24截止', '2026-12-10 - 2026/12/24', '2026-12-10 -- 2026-12-24', '入所 115-12-10 ０９：００',
    '拾獲 2026-12-10\n1,200公克', '拾獲 2026-12-10\n1.250公斤', '入所 2026-12-10＋已打疫苗', '開放時段 2026-12-10 09:00:00-17:00:00',
    '2026-12-10 24:00:01', '2026-12-10 24:00-09:00'];
const phones = [
    '0912-345-678', '0912345678', '0912 345 678', '02-2345-6789', '(02)2345-6789', '+886 912 345 678',
    '+886-912-345-678', '886912345678', '06-12-20-34-56', '03-12-2045-678', '0912-12-2026', '+33 6 12 34 56 78',
    '206 555 0123', '0800-202-612', '07-123-4567', '+886 (0)912-345-678', '13812345678', '138 1231 5678', '+1 202 612 1012',
    '202-612-1012', '02 2512 2026', '02-20261210',
];
const lettersAndPhone = [
    'TEL0912345678', 'LINE0912345678', 'LINEID0912345678', 'ID0912345678', 'WA0912345678', 'CALL0912345678',
    'MYTEL0212345678', 'AB0912345678', 'AB0223456789', 'AB886912345678', 'AB912345678', 'AB912-345-678',
    'AB912 345 678', 'TEL AB886912-345-678', 'tel0912345678', 'Tel0912345678', 'O912345678', 'what1121210003sapp',
    'GAAAG1151210003abc',
];

test('dates are no longer refused as phone numbers', () => {
    for (const text of dates) {
        assert.ok(refusedAsPhone(before(text)), `the old rule refused ${text}`);
        assert.deepEqual(after(text), accepted(text), text);
    }
});

test('shelter case numbers are no longer refused as phone numbers', () => {
    for (const text of caseNumbers) {
        assert.ok(refusedAsPhone(before(text)), `the old rule refused ${text}`);
        assert.deepEqual(after(text), accepted(text), text);
    }
});

test('a phone number next to a date or a case number, or joined to one, is still refused', () => {
    for (const text of withPhone) {
        assert.ok(refusedAsPhone(before(text)), `the old rule refused ${text}`);
        assert.ok(refusedAsPhone(after(text)), `still refused: ${text}`);
    }
});

test('a phone number grouped to look like dates, times or case numbers is still refused', () => {
    for (const text of phoneWrittenAsDates) {
        assert.ok(refusedAsPhone(before(text)), `the old rule refused ${text}`);
        assert.ok(refusedAsPhone(after(text)), `still refused: ${text}`);
    }
});

test('a date or a case number that is not a real day is still refused', () => {
    for (const text of notDays) {
        assert.ok(refusedAsPhone(before(text)), `the old rule refused ${text}`);
        assert.ok(refusedAsPhone(after(text)), `still refused: ${text}`);
    }
});

test('formats left out on purpose are refused as before', () => {
    for (const text of keptRefused) {
        assert.ok(refusedAsPhone(before(text)), `the old rule refused ${text}`);
        assert.ok(refusedAsPhone(after(text)), `still refused: ${text}`);
    }
});

test('a Taiwan phone number, or one written with +, stays refused however its digits are grouped and wherever it is', () => {
    const numbers = ['0912202612', '0225202612', '0800202612', '0912345678', '0223456789', '071234567', '+886912345678',
        '+12025550123', '+8613012026112', '+551121210003'];
    const marks = ['', '', '-', ' ', ':', '/', '.', '(', ')', ' - ', '－', '：', '（', '）', '–'];
    const around = [['', ''], ['2026-12-10 ', ''], ['入所 115-12-10 ', '歲'], ['收容編號 GAAAG1151210003 ', ''], ['GAAAG1151210003', ''],
        ['電話 ', '號'], ['2026-12-10 14:30 ', ''], ['2026-12-10 ', '號'], ['20261210-', '。'], ['', '時']];
    let seed = 1211;
    const pick = list => list[Math.floor(((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296) * list.length)];
    let checked = 0;
    for (let i = 0; i < 60000; i++) {
        const number = pick(numbers);
        const digits = number.replace('+', '');
        // The digits in groups of one to four, with a mark (or none) between two groups.
        let written = number.startsWith('+') ? '+' : '';
        for (let at = 0; at < digits.length;) {
            const size = pick([1, 2, 2, 3, 4]);
            written += (at > 0 ? pick(marks) : '') + digits.slice(at, at + size);
            at += size;
        }
        const [head, tail] = pick(around);
        const text = head + written + tail;
        if (!refusedAsPhone(before(text))) continue;
        assert.ok(refusedAsPhone(after(text)), `still refused: ${JSON.stringify(text)}`);
        checked++;
    }
    assert.ok(checked > 30000, `checked ${checked}`);
});

test('a Taiwan phone number in its usual grouping stays refused after a date or a case number, or finishing one', () => {
    const written = ['0912-202-612', '0912 202 612', '0912202612', '0912-202612', '0912-120-216', '0912 120 216', '02-2520-2612',
        '(02)2520-2612', '02 2520 2612', '0225202612', '04-2345-6789', '(04)2345-6789', '07-123-4567', '07 123 4567',
        '0800-202-612', '0800 202 612', '+886 912 202 612', '+886-2-2520-2612', '886 912 202 612', '02-20261210', '02 20261210',
        '0220261210', '(02)20261210', '04-20251231'];
    const heads = ['', '2026-', '2026-1', '2026-12-', '2026-12-1', '2026 12 ', '115-', '115-12-', '115-12-1', '20261', 'GAAAG115',
        'GAAAG11512', 'GAAAG115121', 'GAAAG1151210', 'TEL1', 'TEL12', '2026-12-10 ', '2026-12-10-', '2026-12-10 14:',
        '2026-12-10 09:00-', 'GAAAG1151210003 ', '收容編號 GAAAG1151210003 入所 2026-12-10 ', '202612', '202512', '11512',
        '2026/12/', '2026.12.', '2026-12-10 - 2026-12-', '2026-12-10-202612'];
    const joins = ['', ' ', '-', '/', '.', '(', ':'];
    const tails = ['', '號', '歲', ' 2026-12-24', '-2026-12-24', ' 14:30', '。'];
    let checked = 0;
    for (const phone of written) for (const head of heads) for (const join of joins) for (const tail of tails) {
        const text = head + join + phone + tail;
        if (!refusedAsPhone(before(text))) continue;
        assert.ok(refusedAsPhone(after(text)), `still refused: ${JSON.stringify(text)}`);
        checked++;
    }
    assert.ok(checked > 15000, `checked ${checked}`);
});

test('phone numbers on their own, and joined to letters, are still refused', () => {
    for (const text of [...phones, ...lettersAndPhone]) {
        assert.ok(refusedAsPhone(before(text)), `the old rule refused ${text}`);
        assert.ok(refusedAsPhone(after(text)), `still refused: ${text}`);
    }
});

test('every phone number stays refused before or after every date, time and case number, with any separator', () => {
    const contexts = ['2026-12-10', '115-12-10', '10-12-2026', '2026 12 10', '20261210', '2026-12-10 14:30', '2026-12-10 09:00-17:00',
        '2026-12-10-24', '14:30', 'GAAAG1151210003', '1151210003', 'gaaag1151210003'];
    const separators = ['', ' ', '-', '/', '.', '，', 'X', ' - ', '(', ')', ':', '–', '、', '歲'];
    let checked = 0;
    for (const phone of phones) for (const context of contexts) for (const separator of separators) {
        for (const text of [context + separator + phone, phone + separator + context]) {
            assert.ok(refusedAsPhone(after(text)), `still refused: ${text}`);
            checked++;
        }
    }
    assert.equal(checked, phones.length * contexts.length * separators.length * 2);
});

test('the other checks run as before', () => {
    assert.deepEqual(after('whatsapp me'), before('whatsapp me'));
    assert.deepEqual(after('親人的橘貓，在 7-11 旁邊'), { ok: true, normalized: '親人的橘貓，在 7-11 旁邊' });
    assert.deepEqual(after(42), { ok: true, normalized: '' });
    // The same text twice gives the same answer (no state is left in the patterns between calls).
    for (const text of ['2026-12-10 0912345678', '2026-12-10', 'GAAAG1151210003', '2026-12-10 3歲', '電話 09-12-2026-1-2']) {
        assert.deepEqual(after(text), after(text));
    }
});

test('the rule never refuses a text the old rule accepted', () => {
    // Random texts joined from pieces of dates, times, case numbers and phone numbers.
    const pieces = ['2026', '1999', '115', '12', '10', '24', '31', '0912', '345', '678', '886', '1151210003', 'GAAAG',
        'TEL', 'ID', 'A', 'a', '0', '9', '-', '-', '/', '.', ':', '30', ' ', ' ', '+', '~', '號', '：', '(', ')', '0800', '2024',
        '02', '29', '歲', '\n', '，', '、', '–', '／', '13.5', '公斤'];
    let seed = 20261211;
    const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296;
    let loosened = 0, stillRefused = 0;
    const distinct = new Set();
    for (let i = 0; i < 40000; i++) {
        let text = '';
        for (let n = 2 + Math.floor(next() * 9); n > 0; n--) text += pieces[Math.floor(next() * pieces.length)];
        distinct.add(text);
        const was = refusedAsPhone(before(text)), is = refusedAsPhone(after(text));
        assert.ok(was || !is, `newly refused: ${JSON.stringify(text)}`);
        if (was && !is) loosened++;
        if (was && is) stillRefused++;
    }
    assert.ok(distinct.size > 30000, `distinct ${distinct.size}`);
    assert.ok(loosened > 100, `loosened ${loosened}`);
    assert.ok(stillRefused > 100, `still refused ${stillRefused}`);
});

// The compiled module of the release is not kept in this repository. With STRAY_MAP_COMPILED_MODERATION set to it, the
// rule is checked on it the way linux-build.cjs uses it: it is the module the rule was written for, and the result is
// the module the build expects, byte for byte.
test('the compiled module of the release turns into the one the build expects', { skip: !process.env.STRAY_MAP_COMPILED_MODERATION }, () => {
    const sha256 = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    const compiled = fs.readFileSync(process.env.STRAY_MAP_COMPILED_MODERATION);
    assert.equal(sha256(compiled), COMPILED_MODERATION_SHA256);
    const changed = Buffer.from(applyPhoneRule(compiled.toString('utf8')), 'utf8');
    assert.equal(sha256(changed), PATCHED_MODERATION_SHA256);
});

test('the change is the new block and the one check line, and a module it does not recognise is refused', () => {
    const changed = applyPhoneRule(moderation);
    const oldLines = moderation.split('\n'), newLines = changed.split('\n');
    assert.deepEqual(oldLines.filter(line => !newLines.includes(line)), [CHECK_LINE]);
    assert.ok(newLines.includes(NEW_CHECK_LINE));
    assert.equal(newLines.indexOf(PATTERN_LINE) + 1, newLines.indexOf(COMMENT_LINE));
    assert.match(COMPILED_MODERATION_SHA256, /^[0-9a-f]{64}$/);
    assert.match(PATCHED_MODERATION_SHA256, /^[0-9a-f]{64}$/);
    assert.notEqual(PATCHED_MODERATION_SHA256, COMPILED_MODERATION_SHA256);
    assert.throws(() => applyPhoneRule(changed), /PHONE_RULE_ALREADY_APPLIED/);
    assert.throws(() => applyPhoneRule(moderation.replace(PATTERN_LINE, 'const PHONE_NUMBER_RE = /\\d{9,}/;')), /PHONE_RULE_PATTERN/);
    assert.throws(() => applyPhoneRule(moderation.replace(CHECK_LINE, '    if (PHONE_NUMBER_RE.test(input)) {')), /PHONE_RULE_CHECK/);
    // The check line only counts as a whole line: a copy of it inside a comment is not taken for it.
    assert.throws(() => applyPhoneRule(moderation.replace(CHECK_LINE, '    // ' + CHECK_LINE.trim() + '\n    if (/\\d{9}/.test(collapsed)) {')), /PHONE_RULE_CHECK/);
    assert.throws(() => applyPhoneRule(moderation + 'export const again = PHONE_NUMBER_RE;\n'), /PHONE_RULE_OTHER_USE/);
    assert.throws(() => applyPhoneRule(null), /PHONE_RULE_MODULE/);
});
