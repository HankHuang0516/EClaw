'use strict';
// What a marked animal's description really says, for the web map. Most of the marked animals were not seen by an App
// user: they are lost-pet notices collected from other sites, some of them ten years old, stored with the day they were
// collected as "last seen". The App API has no field for the day the animal was lost, so it is read from the words.
// Nothing is guessed: a day without a year is not a date, and a notice without a date counts as an old one.
// The same words may hold a home address; what is shown keeps the street or lane and nothing closer.
//
// These are the only rules there are. The web map uses this file here, and the App API is given a copy of it, byte for
// byte, by tools/stray-map-app-api/honest-output.cjs; both are held to the cases in tests/stray-map-web/text-cases.json.

const DAY = 86400000, RECENT_DAYS = 90;
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const YEAR = '((?:19|20)\\d{2})', ROC = '((?:19|20)\\d{2}|1[0-3]\\d|(?<=民國\\s?)\\d{2,3})';
const LOST = /走失|飛失|失蹤|遺失|走丟|協尋|寻找|\b(?:lost|missing)\b/i;

const monthOf = word => MONTHS[word.slice(0, 3).toLowerCase()];
const yearOf = text => (Number(text) < 1000 ? Number(text) + 1911 : Number(text));   // years of the Republic: 105 is 2016
const FORMS = [
    // 2016年6月25日, 105年6月25日, 2021年4月
    [new RegExp(`(?<!\\d)${ROC}\\s*年\\s*(\\d{1,2})\\s*月(?:\\s*(\\d{1,2})\\s*[日號号])?`, 'g'), m => [yearOf(m[1]), Number(m[2]), m[3] ? Number(m[3]) : null]],
    // 2016/6/25, 2016-06-25, 105/6/25
    [/(?<![\d/.-])((?:19|20)\d{2})([-/.])(\d{1,2})\2(\d{1,2})(?!\d)/g, m => [Number(m[1]), Number(m[3]), Number(m[4])]],
    [/(?<![\d/.-])(1[0-3]\d)([/.])(\d{1,2})\2(\d{1,2})(?!\d)/g, m => [yearOf(m[1]), Number(m[3]), Number(m[4])]],
    // 25 August 2019, 1st of May 2020; August 6, 2018; March 2026
    [new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH},?\\s+${YEAR}(?!\\d)`, 'gi'), m => [Number(m[3]), monthOf(m[2]), Number(m[1])]],
    [new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+${YEAR}(?!\\d)`, 'gi'), m => [Number(m[3]), monthOf(m[1]), Number(m[2])]],
    [new RegExp(`(?<!\\d\\s|\\d(?:st|nd|rd|th)\\s|\\bof\\s)\\b${MONTH},?\\s+${YEAR}(?!\\d)`, 'gi'), m => [Number(m[2]), monthOf(m[1]), null]],
    // 25/06/2016 and 06/25/2016 can only be read one way; of 05/06/2016 only the year is certain
    [/(?<![\d/.-])(\d{1,2})([-/.])(\d{1,2})\2((?:19|20)\d{2})(?!\d)/g, m => {
        const [first, second, year] = [Number(m[1]), Number(m[3]), Number(m[4])];
        if (first === second || (first > 12 && second <= 12)) return [year, second, first];
        return first <= 12 && second > 12 ? [year, first, second] : [year, null, null];
    }],
    // 2019年 with no month
    [new RegExp(`(?<!\\d)${ROC}\\s*年(?!\\s*\\d{1,2}\\s*月)`, 'g'), m => [yearOf(m[1]), null, null]],
];
const two = value => String(value).padStart(2, '0');

// { date: '2016-06-25', precision: 'day' | 'month' | 'year' } with only as much of the date as is written; or
// { date: null, monthDay: '06-25' } when the year is not; or { date: null }.
function lostDate(description, now = Date.now()) {
    const text = String(description || ''), found = [];
    for (const [form, read] of FORMS) for (const match of text.matchAll(form)) {
        const [year, month, day] = read(match), at = match.index, end = at + match[0].length;
        if (found.some(other => at < other.end && end > other.at)) continue;   // part of a date already read
        // When it was born is not when it was lost.
        if (/(?:born|出生於?|生日)[\s:：]*$/i.test(text.slice(Math.max(0, at - 12), at)) || /^\s*(?:出生|生的?)/.test(text.slice(end, end + 5))) continue;
        const time = Date.UTC(year, (month || 1) - 1, day || 1), real = new Date(time);
        if (year < 1990 || time > now + DAY || (month && real.getUTCMonth() !== month - 1) || (day && real.getUTCDate() !== day)) continue;
        const precision = day ? 'day' : month ? 'month' : 'year';
        found.push({ at, end, time, precision, date: [year, ...(month ? [two(month)] : []), ...(day ? [two(day)] : [])].join('-') });
    }
    if (found.length) {
        // A notice is written, listed and posted again after the animal was lost, never before: of several, the earliest.
        const best = found.reduce((first, item) => (item.time < first.time ? item : first));
        return { date: best.date, precision: best.precision, time: best.time };
    }
    const part = text.match(/(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*[日號号]/);
    return part && Number(part[1]) >= 1 && Number(part[1]) <= 12 && Number(part[2]) >= 1 && Number(part[2]) <= 31 ? { date: null, monthDay: `${two(part[1])}-${two(part[2])}` } : { date: null };
}
// Whether a record is somebody's notice about a lost pet, and not an animal an App user saw.
const isNotice = record => record.condition === 'possibly_lost_pet' || LOST.test(String(record.description || ''));

const STREET = '(?:Street|St|Road|Rd|Avenue|Ave|Av|Drive|Dr|Lane|Ln|Court|Ct|Close|Cl|Place|Pl|Way|Boulevard|Blvd|Crescent|Cres|Terrace|Tce|Parade|Pde|Grove|Gardens|Highway|Hwy|Parkway|Pkwy|Circle|Cir|Trail|Trl|Loop|Square|Sq|Walk|Rise|Row|Mews|Esplanade|Circuit|Cct|Green|Hill|Park|Pike|Run|Path|View|Quay)\\b';
const MONTH_WORD = '(?!(?:Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sep|Oct|Nov|Dec)[a-z]*\\b)';
const HIDDEN = [
    // Addresses in Chinese: the lane stays, the alley, the number and the floor go; a floor in the story is only "upstairs".
    [/((?:巷|路|街|段|道|村|里|莊|庄|大道))\s*(?:\d+|[一二三四五六七八九十]+)\s*弄/g, '$1'],
    [/(?:(?:\d+|[一二三四五六七八九十百]+)(?:\s*(?:[號号]\s*)?[-之~～至到、及與和]\s*\d+)*)\s*[號号](?!\s*(?:公園|道路|國道|省道|出口|橋|碼頭|水門|登山))(?:\s*(?:之|-)\s*\d+)?(?:\s*(?:地下)?(?:\d+|[一二三四五六七八九十]+)\s*樓(?:\s*之\s*\d+)?)?/g,
        (all, at, whole) => (/[巷弄路街段道村里莊庄鄰]\s*$/.test(whole.slice(0, at)) ||
            (/[\u4e00-\u9fff]\s*$/.test(whole.slice(0, at)) && !/[月年第貓狗犬鳥日站約共]\s*$/.test(whole.slice(0, at)) && /^\s*(?:附近|走失|門口|門前|旁|住家|自家)/.test(whole.slice(at + all.length))) ? '' : all)],
    [/(?<!地下)(?:\d+|[一二三四五六七八九十]+)\s*樓(?:\s*之\s*\d+)?/g, '樓上'],
    // Addresses in English: number, unit and the last half of a postcode.
    [new RegExp(`\\b(?:(?:Unit|Apt\\.?|Apartment|Flat|Suite|Ste\\.?)\\s*#?\\d+[A-Za-z]?\\s*[,/]?\\s*)?\\d{1,6}[A-Za-z]?(?:\\s*[-–/&]\\s*\\d{1,6}[A-Za-z]?)?\\s+(?=${MONTH_WORD}(?:(?:\\d+(?:st|nd|rd|th)|[A-Z][\\w'’.-]*)\\s+){1,5}${STREET})`, 'g'), ''],
    [/\b((?:GIR|[A-Z]{1,2}\d[A-Z\d]?))\s+\d[A-Z]{2}\b/g, '$1'],
    // Ways to reach a person.
    [/[\w.+-]+@[\w-]+\.[\w.-]+/g, '○○'],
    [/((?:line|賴)\s*(?:id)?\s*[:：]\s*)[\w.@-]{3,}/gi, '$1○○'],
    [/(?<![\d-])\+?\(?\d(?:[\s().-]{0,2}\d){7,12}(?![\d-])/g, all => (/^(?:19|20)\d{2}[-/. ]\d{1,2}[-/. ]\d{1,2}/.test(all) ? all : '○○')],
    [/((?:飼主|主人|聯絡人|聯絡|請洽|請找)\s*(?:是|為|[:：])?\s*)(?!飼主|主人|聯絡)[\u4e00-\u9fff]{1,3}(?=先生|小姐|女士|太太)/g, '$1○'],
    [/((?:聯絡人|飼主姓名)\s*[:：]\s*)[\u4e00-\u9fff]{2,4}/g, '$1○○'],
    [/\b((?:contact|call|text|ask for|owner(?:'s name)?(?: is)?)\s+)(?!(?:is|was|on|if|the|her|his|or|at|me|us)\b)[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?/g, '$1○○'],
];
function mask(value) {
    if (typeof value !== 'string' || !value) return value;
    let text = value;
    for (const [what, instead] of HIDDEN) text = text.replace(what, typeof instead === 'function' ? (all, ...rest) => { const offset = rest.find(item => typeof item === 'number'); return instead(all, offset, text); } : instead);
    return text;
}
const near = value => Math.round(value * 1000) / 1000;   // about 100 metres

// A record as the web page gets it, and what the index needs to know about it.
function honest(raw, now = Date.now()) {
    const notice = isNotice(raw), lost = lostDate(raw.description, now), seen = Date.parse(raw.lastSeenAt) || 0;
    // A notice is as old as the day it names; an animal somebody saw, as the day they saw it.
    const time = lost.date ? lost.time : notice ? null : seen;
    const record = { ...raw, description: mask(raw.description), district: mask(raw.district), latitude: near(raw.latitude), longitude: near(raw.longitude), notice,
        ...(notice ? { lostDate: lost.date, ...(lost.monthDay ? { lostDay: lost.monthDay } : {}) } : {}) };
    return { record, time };
}
// The same for the App, which knows no other fields than its own and has no words for "a notice from long ago": the
// record keeps its shape. mine: the reader's own, as they wrote it. collected: from a device that only copies notices
// and reports from other sites. What an App user marked themselves is not touched.
const OPEN = ['recently_seen', 'not_seen_recently', 'unknown'];
function forApp(raw, { mine = false, collected = false, now = Date.now() } = {}) {
    if (mine || !(collected || isNotice(raw))) return raw;
    const { record, time } = honest(raw, now);
    return { ...raw, status: OPEN.includes(raw.status) && isOld(time, now) ? 'not_seen_recently' : raw.status,
        description: record.description, district: record.district, latitude: record.latitude, longitude: record.longitude };
}
const isOld = (time, now) => time === null || now - time > RECENT_DAYS * DAY;

module.exports = { lostDate, isNotice, mask, honest, forApp, isOld, near, RECENT_DAYS };
