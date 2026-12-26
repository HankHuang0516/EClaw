'use strict';
// What a marked animal's description really says, for the web map. Most of the marked animals were not seen by an App
// user: they are lost-pet notices collected from other sites, some of them ten years old, stored with the day they were
// collected as "last seen". The App API has no field for the day the animal was lost, so it is read from the words.
// Nothing is guessed where it is shown: a day without a year is shown without one. For what is old and what is not, such a
// day is the last one of that name before the record was copied, and a notice without any day is as old as its copy; the
// page then says that no day is written, and when it was copied. Where the original's address names the month it was
// posted in (".../2024/03/..."), the animal was lost no later than that, and in the twelve months before.
// The same words may hold a home address; what is shown keeps the street or lane and nothing closer.
//
// The App API says of a record what its words cannot: collected, that the device that made it only copies from other
// sites; sighted, that its last sighting is somebody's, and not the moment it was copied. Either is null, or missing,
// when the App API does not know, and the record is then read by its words alone.
//
// These are the only rules there are. The web map uses this file here, and the App API is given a copy of it, byte for
// byte, by tools/stray-map-app-api/honest-output.cjs; both are held to the cases in tests/stray-map-web/text-cases.json.
// The same goes for the years: where a notice says "12月21日" and no year, the year was looked up in the original it was
// copied from (record id -> year; tools/stray-map-app-api/add-years.cjs adds more).
const YEARS = require('./aihankapps-stray-map-years.json');

const DAY = 86400000, RECENT_DAYS = 90;
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const YEAR = '((?:19|20)\\d{2})', ROC = '((?:19|20)\\d{2}|1[0-3]\\d|(?<=民國\\s?)\\d{2,3})';
const LOST = /走失|飛失|失蹤|遺失|走丟|協尋|寻找|\b(?:lost|missing)\b/i;

const monthOf = word => MONTHS[word.slice(0, 3).toLowerCase()];
const yearOf = text => (Number(text) < 1000 ? Number(text) + 1911 : Number(text));   // years of the Republic: 105 is 2016
const FORMS = [
    // 2016年6月25日, 105年6月25日, 2021年4月
    [new RegExp(`(?<!\\d)${ROC}\\s*年\\s*(\\d{1,2})\\s*月(?:\\s*(\\d{1,2})\\s*(?:[至到~～-]\\s*\\d{1,2}\\s*)?[日號号])?`, 'g'), m => [yearOf(m[1]), Number(m[2]), m[3] ? Number(m[3]) : null]],
    // 2016/6/25, 2016-06-25, 105/6/25
    [/(?<![\d/.-])((?:19|20)\d{2})([-/.])(\d{1,2})\2(\d{1,2})(?!\d)/g, m => [Number(m[1]), Number(m[3]), Number(m[4])]],
    [/(?<![\d/.-])(1[0-3]\d)([/.])(\d{1,2})\2(\d{1,2})(?!\d)/g, m => [yearOf(m[1]), Number(m[3]), Number(m[4])]],
    // 25 August 2019, 1st of May 2020; August 6, 2018; March 2026
    [new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH},?\\s+${YEAR}(?!\\d)`, 'gi'), m => [Number(m[3]), monthOf(m[2]), Number(m[1])]],
    [new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*[-–]\\s*\\d{1,2})?,?\\s+${YEAR}(?!\\d)`, 'gi'), m => [Number(m[3]), monthOf(m[1]), Number(m[2])]],
    [new RegExp(`(?<!(?<!\\d)\\d{1,2}\\s|\\d(?:st|nd|rd|th)\\s|\\bof\\s)\\b${MONTH},?\\s+${YEAR}(?!\\d)`, 'gi'), m => [Number(m[2]), monthOf(m[1]), null]],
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
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
// "七月十一日", "十二月十八日"
const HAN = '一二三四五六七八九', fromHan = word => { const [tens, ones] = word.includes('十') ? word.split('十') : ['0', word]; return (tens === '0' ? 0 : tens ? HAN.indexOf(tens) + 1 : 1) * 10 + (ones ? HAN.indexOf(ones) + 1 : 0); };
// A day or a part of a month written without its year: { month, day } and, when no day is written, from: the first day it can be.
const PARTS = [
    [/(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*(?:[至到~～-]\s*\d{1,2}\s*)?[日號号]/, m => [Number(m[1]), Number(m[2])]],
    [/(?<![一二三四五六七八九十])(十?[一二]|[三四五六七八九十])月([一二三]?十?[一二三四五六七八九]|[一二三]?十)[日號号]/, m => [fromHan(m[1]), fromHan(m[2])]],
    [/\b(Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec|January|February|March|April|August|September|October|November|December)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?!\s*(?:years?|months?|weeks?|days?|lbs?|kg)\b)/, m => [monthOf(m[1]), Number(m[2])]],
    [/(?<![\d./-])(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec|January|February|March|April|August|September|October|November|December)\b(?!\.?,?\s+(?:19|20)\d\d)/, m => [monthOf(m[2]), Number(m[1])]],
    [/(?<!\d)(\d{1,2})\s*月(初|上旬|中旬|下旬|底|(?=[在於自]))/, m => [Number(m[1]), null, { 初: [1, 10], 上旬: [1, 10], 中旬: [11, 20], 下旬: [21, 31], 底: [21, 31] }[m[2]] || [1, 31]]],
];
function partOf(text) {
    for (const [form, read] of PARTS) {
        const match = text.match(form); if (!match) continue;
        if (/^\s*(?:出生|生的?)/.test(text.slice(match.index + match[0].length))) continue;
        const [month, day, span] = read(match), most = DAYS[month - 1];
        if (!most || (day !== null && (day < 1 || day > most))) continue;
        return day === null ? { word: { month: two(month) }, month, from: span[0], to: Math.min(span[1], most) } : { word: { monthDay: `${two(month)}-${two(day)}` }, month, from: day, to: day };
    }
    return null;
}
// The last such day that began no later than a moment: { year, time }.
function lastBefore({ month, from, to }, moment) {
    for (let year = new Date(moment).getUTCFullYear(), tries = 0; tries < 9; year--, tries++) {
        const start = Date.UTC(year, month - 1, from);
        if (start <= moment && new Date(start).getUTCMonth() === month - 1) return { year, time: Math.min(moment, Date.UTC(year, month - 1, Math.min(to, new Date(Date.UTC(year, month, 0)).getUTCDate()))) };
    }
    return null;
}

// { date: '2016-06-25', precision: 'day' | 'month' | 'year' } with only as much of the date as is written; or
// { date: null, monthDay: '06-25' } when the year is not, or month: '06' when only the month is; or { date: null }. year: the one looked up in the original,
// used only for a day written without one, and only when that day has been. by: the moment by which the original had been posted.
function lostDate(description, now = Date.now(), year = null, by = null) {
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
    const part = partOf(text);
    if (!part) return { date: null };
    const { monthDay } = part.word, time = Date.parse(`${year}-${monthDay}T00:00:00Z`);
    if (Number.isInteger(year) && monthDay && time <= now + DAY && new Date(time).toISOString().slice(5, 10) === monthDay) return { date: `${year}-${monthDay}`, precision: 'day', time };
    const before = !Number.isInteger(year) && by !== null && lastBefore(part, Math.min(by, now + DAY));
    if (before) return { date: `${before.year}-${monthDay || part.word.month}`, precision: monthDay ? 'day' : 'month', time: before.time };
    return { date: null, ...part.word };
}
// The month an original was posted in, '2024-03', where its address says so. Of 1,036 notices that name the whole day too,
// every one was lost before the end of that month.
function postedIn(address) {
    const found = /^https?:\/\/[^/?#]+\/((?:19|20)\d{2})\/(0[1-9]|1[0-2])\//.exec(typeof address === 'string' ? address : '');
    return found ? `${found[1]}-${found[2]}` : null;
}
const monthEnd = month => { const [year, number] = month.split('-').map(Number); return Date.UTC(year, number, 1) - 1; };
// Whether a record is somebody's notice about a lost pet, and not an animal an App user saw. An App user who marks an
// animal that looks like a lost pet has seen it: theirs is a notice only when their words say so.
const aboutLost = record => LOST.test(String(record.description || '')) || (record.condition === 'possibly_lost_pet' && record.collected !== false);
// The same words are used of two things: a pet somebody has lost, and an animal somebody met that may be one ("被目擊，疑似走失",
// "協尋失主"). The day in the second is the day it was seen, and an owner whose cat went missing days earlier has to be
// able to tell. It is the second only when it says so and nothing in it, once "may be lost" is set aside, says that
// the animal is gone from somebody. Those who copied them began both with "走失日期". Only Chinese ones are of this kind.
const MAY_BE = /(?:疑[似為是]?(?:是|為)?|原以為是|可能是|是否為)(?:家犬|家貓|寵物|有人飼養的|(?:遭到?)?(?:放養|棄養|遺棄)或)?(?:走失|失蹤|走丟|遺失)|走失文章|疑似[^，。；]{0,4}(?:遺棄|棄養)/g;
const MET = /^\s*看到日期|被目擊|目擊到?(?:[一二兩三\d]|牠|犬|貓|狗|者)|被(?:拾獲|撿到|撿獲|發現|通報)|(?:拾獲|撿到)一[隻條]|(?:協尋|尋找|找)(?:失主|飼主|主人)|徘徊|遊蕩/;
const GONE = /走失|飛失|走丟|失蹤|遺失|(?<!原地已)不見|跑[出掉丟失]|溜出|飛[出走]|掙脫|逃家|逃脫|離家|未歸|未回|抱走|失聯|消失|沒有?(?:再)?(?:出現|回家)|未再出現|仍未尋獲(?!飼主)|(?:飼主|家人|家屬)[^，。；]{0,4}(?:協尋|急尋|尋找|尋回)/;
const metOnly = description => {
    const text = String(description || ''), told = text.replace(/^\s*走失日期\s*[\d-]*/, ''), sure = told.replace(MAY_BE, '');
    return (sure !== told || MET.test(told)) && !GONE.test(sure);
};
const isSpotted = record => record.collected !== false && (aboutLost(record) || /^\s*看到日期/.test(String(record.description || ''))) && metOnly(record.description);
const isNotice = record => aboutLost(record) && !metOnly(record.description);

// ---- the name it answers to, when the words give one ----
const MONTHS_LONG = 'January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec';
const NOT_A_NAME = new RegExp(`^(?:${MONTHS_LONG}|Lost|Missing|Found|Pet911|Male|Female|Neutered|Spayed|Small|Large|Medium|Big|Tiny|Little|Short|Tall|Long|Young|Old|Senior|Elderly|Adult|Black|White|Gr[ae]y|Brown|Tan|Orange|Ginger|Red|Blue|Green|Yellow|Cream|Golden|Chocolate|Tabby|Tuxedo|Calico|Tortoiseshell|Brindle|Friendly|Shy|Timid|Skittish|Sweet|Calm|Energetic|Playful|Very|Cat|Dog|Bird|Rabbit|Kitten|Puppy|The|An?|She|He|It|Her|His|Has|Is|Was|Near|Last|One|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten|Approximately|About|Around|Mostly|Mainly|Partly|Fluffy|Chubby|Slim|Thin|Skinny|Stocky|Sturdy|Quiet|Gentle|Loving|Affectionate|Nervous|Anxious|Scared|Curious|Unknown|Purebred|Mixed|Indoor|Outdoor|Domestic|Long-?haired|Short-?haired|Medium-?haired|Hairless|DogLost|PetLost|Listing|Seen|Last|Possibly|Likely|Fit|Solid|Dark|Light|Spotted|Striped|Fawn|Silver|Beige|Blonde?|Merle|German|French|American|British|English|Australian|Scottish|Siberian|Alaskan|Border|Jack|Yorkshire|Great|Bull|Pit|Microchipped|Healthy|Older|Conure|Mix|Body|Time)$`, 'i');
const NOT_CALLED = /色|走|失|飛|尋|歲|個月|左右|體|毛|戴|公斤|有|無|沒|約|在|於|被|已|很|不|親|一|隻|的|近|為|是|疑|似|花|斑|紋|橘|白底|出|跑|與|和|及|等|種|幼|成|大型|中型|小型|咪$|米克斯|受|傷|困|會|難|保持|請|未|又|膽|生產|養|安全|落單|截|遭|雙|炎|帶|品|狗|犬|貓|鳥|兔|鸚/;
const CALLED = /^小[花黑白灰黃橘虎咪]$|^(.)\1$/;   // 小花, 咪咪 and the like are names all the same
const NOT_SHOWN = /^.$|病|數量|齒|鍊|籠|疫苗|癬|蘚|眼睛|特徵|告示|服飾|並|另|但|怕|掙脫|治療|生$|熊$|^大小$|馬爾濟斯/;   // what follows "狗" or "貓" there is no name either
// As it is written. Left out where that is not certain: the kind of animal alone is what a reader had before.
function nameOf(value) {
    const whole = String(value || ''), text = whole.replace(/^[\w ]{3,20}? \d{1,2} [A-Z][a-z]{2,8} \d{4}:\s*/, '').replace(/^(?:Lost|Missing)\s+(?=[A-Z])/, '');   // "DogLost 12 Dec 2026: Lost Morty, …" names the site first
    const said = text.match(/\b(?:named|called|answers to|name is|(?:cat|dog|bird|rabbit|kitten|puppy)(?= [A-Z][a-z]+[,.]))\s+["“']?([A-Z][\p{L}'’-]+)/u) || text.match(/(?:名叫|名字叫|名字是|取名|叫做|名為)\s*[「"]?([\u4e00-\u9fffA-Za-z]{1,8}?)[」"，、。\s（(]/);
    if (said && !NOT_A_NAME.test(said[1])) return said[1];
    for (const [, name] of text.matchAll(/(?:^|[.:：]\s*|\bLost\s+)([A-Z][\p{L}'’]+(?:[ -][A-Z][\p{L}'’]+)?)(?:,\s+(?=[a-z\d])|\s+is\s+an?\s)/gu))
        if (!NOT_A_NAME.test(name.split(/[ -]/)[0])) return name;
    for (const [, name] of text.matchAll(/(?:狗|犬|貓咪(?!咪)|貓|鸚鵡|兔子|兔|鳥|雀|雪納瑞|貴賓|柴|米克斯)\s*[「"]?([\u4e00-\u9fff]{1,4}|[A-Za-z][A-Za-z ]{1,11})[」"]?(?=[，、。（(])/g))
        if (CALLED.test(name) || !(NOT_CALLED.test(name) || NOT_SHOWN.test(name))) return name.trim();
    return '';
}

const STREET = '(?:Street|St|Road|Rd|Avenue|Ave|Av|Drive|Dr|Lane|Ln|Court|Ct|Close|Cl|Place|Pl|Way|Boulevard|Blvd|Crescent|Cres|Terrace|Tce|Parade|Pde|Grove|Gardens|Highway|Hwy|Parkway|Pkwy|Circle|Cir|Trail|Trl|Loop|Square|Sq|Walk|Rise|Row|Mews|Esplanade|Circuit|Cct|Green|Hill|Park|Pike|Run|Path|View|Quay)\\b';
const MONTH_WORD = '(?!(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\b)';   // "Mark Twain Court" is no day in March
// A whole number, in digits or in Chinese: "一百零二號" cut at "二號" leaves "一百零". "○○" is what hides something, no number.
const DIGIT = '\\d０-９一二三四五六七八九十百千零〇○兩', NUMBER = '(?:[\\d０-９]+|(?!○)[一二三四五六七八九十百千零〇○兩]+)';
const HIDDEN = [
    // Addresses in Chinese: the lane stays, the alley, the number and the floor go; a floor in the story is only "upstairs".
    [new RegExp(`((?:巷|路|街|段|道|村|里|莊|庄|大道))\\s*${NUMBER}\\s*弄`, 'g'), '$1'],
    [new RegExp(`(?:${NUMBER}(?:\\s*(?:[號号]\\s*)?[-之~～至到、及與和]\\s*${NUMBER})*)\\s*[號号](?!\\s*(?:公園|道路|國道|省道|出口|橋(?!頭)|碼頭|水門|登山))(?:\\s*(?:之|-)\\s*${NUMBER})?(?:\\s*(?:地下)?${NUMBER}\\s*樓(?:\\s*之\\s*${NUMBER})?)?`, 'g'),
        (all, at, whole) => (/[巷弄路街段道村里莊庄鄰]\s*$/.test(whole.slice(0, at)) ||
            (/[\u4e00-\u9fff]\s*$/.test(whole.slice(0, at)) && !/[月年第貓狗犬鳥日站約共]\s*$/.test(whole.slice(0, at)) && /^\s*(?:附近|走失|門口|門前|旁|住家|自家)/.test(whole.slice(at + all.length))) ? '' : all)],
    [new RegExp(`(?<!地下\\s*|[${DIGIT}])${NUMBER}\\s*樓(?:\\s*之\\s*${NUMBER})?`, 'g'), '樓上'],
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
// Those who copy notices note for one another how near a pin is: "定位等級為區級", "市級定位", "代表點". A reader is told the
// one thing that matters. Never applied to an App user's own words. "定位器", on a collar, is no such note.
const ABOUT = '地圖上是大概位置', PLACE = '(?:街道|道路|路段|街|路|巷|村落|村里|村|里|地區|區|鄉鎮市區|鄉鎮市|鄉鎮|鎮市|鄉|鎮|縣市|市|縣)';
const LEVEL = `${PLACE}(?:\\s*[／/、或]\\s*${PLACE})*級`, INEXACT = '非精確(?:地址|位置|座標|地點)';
const PINS = [
    [new RegExp(`(?:定位(?!器)(?:等級)?\\s*(?:為|是|[:：])?\\s*[\\u4e00-\\u9fff]{0,9}?${LEVEL}(?:代表點)?|${LEVEL}定位)(\\s*[（(][^（）()]{1,14}[）)])?(?:\\s*[、，,]\\s*${INEXACT})?(\\s*[:：])?`, 'g'),
        (_all, aside, colon) => `${ABOUT}${aside || ''}${colon ? '。' : ''}`],
    [new RegExp(INEXACT, 'g'), ABOUT],
];
const plainPin = value => (typeof value === 'string' ? PINS.reduce((text, [what, instead]) => text.replace(what, instead), value) : value);

// The address of the original a record was copied from, as it may be shown and followed: a page of a public site, not
// its front door, not this map, and without what follows a reader around. Anything else is no address at all.
const FOLLOWS = /^(?:utm_.*|fbclid|gclid|igsh|igshid|xmt|slof|mibextid|si)$/i;
function postAddress(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 1000) return null;
    let url;
    try { url = new URL(value.trim()); } catch (_) { return null; }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return null;
    const host = url.hostname.toLowerCase();
    if (!/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(host) || /(?:^|\.)(?:local|localhost|internal|lan|home\.arpa)$/.test(host)) return null;
    if (/(?:^|\.)eclawbot\.com$|\.up\.railway\.app$/.test(host)) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (FOLLOWS.test(key)) url.searchParams.delete(key);
    return url.pathname === '/' && !url.search ? null : url.href;
}
// Whether to name Taiwan's own hotline: by its counties, or, where the city is written otherwise, by the island and Penghu.
const COUNTIES = new Set('台北市 新北市 基隆市 桃園市 新竹市 新竹縣 苗栗縣 台中市 彰化縣 南投縣 雲林縣 嘉義市 嘉義縣 台南市 高雄市 屏東縣 宜蘭縣 花蓮縣 台東縣 澎湖縣 金門縣 連江縣'.split(' '));
const inTaiwan = record => COUNTIES.has(String(record.city || '').trim().replace(/臺/g, '台')) ||
    (record.latitude >= 21.85 && record.latitude <= 25.35 && record.longitude >= 119.95 && record.longitude <= 122.05) ||
    (record.latitude >= 23.1 && record.latitude <= 23.85 && record.longitude >= 119.25 && record.longitude <= 119.8);

const near = value => Math.round(value * 1000) / 1000;   // about 100 metres

// "走失日期" at the head of a report of an animal somebody only saw.
const seenWords = description => String(description || '').replace(/^(\s*)走失日期/, '$1看到日期');

// A record as the web page gets it, and what the index needs to know about it.
function honest(raw, now = Date.now()) {
    const notice = isNotice(raw), spotted = isSpotted(raw), seen = Date.parse(raw.lastSeenAt) || 0;
    const posted = /^\d{4}-\d{2}$/.test(raw.posted || '') ? raw.posted : postedIn(raw.sourceUrl), end = posted && monthEnd(posted);
    const lost = lostDate(raw.description, now, YEARS[raw.id], end);
    // A report of a stray copied from another site: the day its words name is not the day it was lost, only that day.
    const copied = !notice && !spotted && raw.collected === true && raw.sighted === false;
    // A notice is as old as the day it names; an animal somebody saw, as the day they saw it. Without a day, as old as its
    // original or, when nothing says when that was posted, as the copy. A day begins in Taiwan before it does here.
    const day = lost.monthDay || lost.month, undated = !lost.date && !day, guess = day && lastBefore(partOf(String(raw.description)), Math.min(seen || now, now) + DAY);
    const time = !notice && raw.sighted === true ? seen : lost.date ? lost.time : !(notice || spotted || copied) ? seen : guess ? guess.time : posted ? Math.min(end, seen || end) : seen;
    const { posted: _posted, ...rest } = raw, name = nameOf(raw.description);
    const record = { ...rest, description: raw.collected === false ? mask(raw.description) : plainPin(mask(spotted ? seenWords(raw.description) : raw.description)), district: mask(raw.district), latitude: near(raw.latitude), longitude: near(raw.longitude), notice,
        ...(name ? { name } : {}),
        ...(notice ? { lostDate: lost.date, ...(day ? { lostDay: day } : {}) } : {}),
        ...(spotted ? { spotted, seenDate: lost.date, ...(day ? { seenDay: day } : {}) } : {}),
        ...(copied && lost.date ? { writtenDate: lost.date } : {}), ...(copied && day ? { writtenDay: day } : {}),
        ...(undated && posted && (notice || spotted || copied) ? { posted } : {}) };
    return { record, time, undated: !lost.date && (notice || spotted) };
}
// The same for the App, which knows no other fields than its own and has no words for "a notice from long ago": the
// record keeps its shape. mine: the reader's own, as they wrote it. collected and sighted as above; collected is null
// when that is not known. What an App user marked themselves is not touched.
const OPEN = ['recently_seen', 'not_seen_recently', 'unknown'];
function forApp(raw, { mine = false, collected = false, sighted = null, now = Date.now() } = {}) {
    const told = { ...raw, collected, sighted };
    if (mine || !(collected || isNotice(told) || isSpotted(told))) return raw;
    // Nor has it words for a day or a year that is not written: only a notice that names both can be of an animal seen lately.
    const { record, time, undated } = honest(told, now);
    return { ...raw, status: OPEN.includes(raw.status) && (undated || isOld(time, now)) ? 'not_seen_recently' : raw.status,
        description: record.description, district: record.district, latitude: record.latitude, longitude: record.longitude };
}
const isOld = (time, now) => time === null || now - time > RECENT_DAYS * DAY;

module.exports = { lostDate, postedIn, nameOf, isNotice, isSpotted, mask, plainPin, postAddress, inTaiwan, honest, forApp, isOld, near, RECENT_DAYS };
