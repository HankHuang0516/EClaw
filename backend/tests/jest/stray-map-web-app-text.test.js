'use strict';
// What a marked animal's words really say: the day it was lost, and what must not be shown. The cases are shared with the
// App API, which is given a copy of the same rules (tools/stray-map-app-api).
const fs = require('node:fs');
const path = require('node:path');
const rules = require('../../aihankapps-stray-map-text');
const cases = require('../stray-map-web/text-cases.json');
const YEARS = require('../../aihankapps-stray-map-years.json');
const { merged } = require('../../../tools/stray-map-app-api/add-years.cjs');
const { lostDate, postedIn, nameOf, mask, honest, forApp, isOld, isNotice, isSpotted, plainPin, postAddress, inTaiwan } = rules;

const NOW = Date.parse(cases.now);
const dateOf = (text, year) => { const { date, precision, monthDay, month } = lostDate(text, NOW, year); return monthDay || month ? `?${monthDay || month}` : date && `${precision} ${date}`; };

describe('the day an animal was lost', () => {
    test.each(cases.dates)('%s', (text, expected) => { expect(dateOf(text)).toBe(expected); });
    // The year looked up in the original fills in what the words leave out, and never changes what they say.
    test.each(cases.years)('%s, with the year %s', (text, year, expected) => { expect(dateOf(text, year)).toBe(expected); });
    test('the years that were looked up belong to the records they were looked up for', () => {
        const [id, year] = Object.entries(YEARS).find(([, value]) => value === 2026), base = { type: 'cat', condition: 'possibly_lost_pet', latitude: 25, longitude: 121, lastSeenAt: '2026-12-20T00:00:00.000Z', description: '12月1日走失' };
        const [found, other] = [id, '00000000-0000-4000-8000-000000000000'].map(key => honest({ ...base, id: key }, NOW));
        expect([year, found.record.lostDate, found.record.lostDay, isOld(found.time, NOW)]).toEqual([2026, '2026-12-01', undefined, false]);
        expect([other.record.lostDate, other.record.lostDay, isOld(other.time, NOW)]).toEqual([null, '12-01', false]);
        for (const [key, value] of Object.entries(YEARS)) { expect(key).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/); expect(value >= 1990 && value <= 2100 && Number.isInteger(value)).toBe(true); }
    });
    test('more years are added from notes; one that contradicts what is kept, or cannot be, stops it', () => {
        const [a, b] = ['37f23c60-ae2c-4db6-9139-e841713f3273', '34281f79-a359-40ab-884c-f9f4202e3415'];
        expect(merged({ [a]: 2025 }, `notes {"${b}": 2024, "${a}": 2025, "0fb2a1d3-3f02-4034-9c9f-ce95d9b8621d": null}`, 2026)).toEqual({ years: { [b]: 2024, [a]: 2025 }, added: 1, unknown: 1 });
        expect(() => merged({ [a]: 2025 }, `{"${a}": 2024}`, 2026)).toThrow('2025 is kept'); expect(() => merged({}, `{"${a}": 2027}`, 2026)).toThrow('no year');
    });
    test('nothing is guessed: no such day, not yet, or no date at all is not a date', () => {
        for (const text of cases.noDate) expect(lostDate(text, NOW).date).toBeNull();
    });
    test('90 days is the line; a day without a year is the last one before the copy, a notice without a day is as old as its copy', () => {
        const base = { id: 'a', type: 'cat', status: 'recently_seen', latitude: 25.03396, longitude: 121.56447, city: '台北市', district: '大安區', lastSeenAt: '2026-12-20T00:00:00.000Z' };
        const old = extra => { const { record, time } = honest({ ...base, ...extra }, NOW); return [isOld(time, NOW), record.notice, record.lostDate]; };
        expect(old({ condition: 'possibly_lost_pet', description: '2016年6月25日走失' })).toEqual([true, true, '2016-06-25']);
        expect(old({ condition: 'possibly_lost_pet', description: '2026年9月26日走失' })).toEqual([false, true, '2026-09-26']);
        expect(old({ condition: 'possibly_lost_pet', description: '2026年9月24日走失' })).toEqual([true, true, '2026-09-24']);
        expect(old({ condition: 'possibly_lost_pet', description: '12月19日走失' })).toEqual([false, true, null]);
        expect(old({ condition: 'possibly_lost_pet', description: '12月22日走失' })).toEqual([true, true, null]);   // copied on 12/20: that was a year ago
        expect(old({ condition: 'possibly_lost_pet', description: '12月21日走失' })).toEqual([false, true, null]);   // already the 21st in Taiwan
        expect(old({ condition: 'possibly_lost_pet', description: '9月2日走失' })).toEqual([true, true, null]);
        expect(old({ condition: 'normal', description: '街貓小花，很親人' })).toEqual([false, false, undefined]);
        expect(old({ condition: 'normal', description: '街貓小花', lastSeenAt: '2026-01-01T00:00:00.000Z' })).toEqual([true, false, undefined]);
        expect(old({ condition: 'normal', description: 'Lost dog, brown' })).toEqual([false, true, null]);
        expect(old({ condition: 'normal', description: 'Lost dog, brown', lastSeenAt: '2026-01-01T00:00:00.000Z' })).toEqual([true, true, null]);
        // What an App user marked as looking like a lost pet is an animal they saw, once the App API says it is theirs.
        expect(old({ condition: 'possibly_lost_pet', description: '戴項圈的柴犬' })).toEqual([false, true, null]);
        expect(old({ condition: 'possibly_lost_pet', description: '戴項圈的柴犬', collected: false, sighted: true })).toEqual([false, false, undefined]);
    });
    test('a copied report of a stray: the day in its words, and until somebody sees the animal never the time it was copied as that of a sighting', () => {
        const base = { id: 'a', type: 'cat', condition: 'normal', latitude: 25, longitude: 121, lastSeenAt: '2026-12-11T00:00:00.000Z', collected: true, sighted: false };
        const told = extra => { const { record, time } = honest({ ...base, ...extra }, NOW); return [record.writtenDate, record.writtenDay, record.sighted, isOld(time, NOW)]; };
        expect(told({ description: '2026年10月16日目擊，中小型犬' })).toEqual(['2026-10-16', undefined, false, false]);
        expect(told({ description: '2025-07-16通報：柴犬雙後腿疑似被車輾過' })).toEqual(['2025-07-16', undefined, false, true]);
        expect(told({ description: '9月2日掉到防火巷遮雨棚上' })).toEqual([undefined, '09-02', false, true]);   // copied in December: more than 90 days
        expect(told({ description: '橋下的橘貓' })).toEqual([undefined, undefined, false, false]);
        expect(told({ description: '2025-07-16通報：柴犬', sighted: true })).toEqual([undefined, undefined, true, false]);
        expect(told({ description: '2020年結紮的街貓，今天在公園', collected: false, sighted: true })).toEqual([undefined, undefined, true, false]);
    });
});

describe('the month the original was posted in', () => {
    const of = month => `https://pets.example/${month}/post-1.html`, base = { id: 'a', type: 'dog', condition: 'possibly_lost_pet', latitude: 25, longitude: 121, collected: true, sighted: false, lastSeenAt: '2026-12-13T00:00:00.000Z' };
    const told = extra => { const { record, time, undated } = honest({ ...base, ...extra }, NOW); return [record.lostDate, record.lostDay, record.posted, isOld(time, NOW), undated]; };
    test('is read from an address that has it, and from no other', () => {
        expect([of('2024/02'), of('2026/12'), of('2024/13'), 'https://pets.example/2024/post.html', 'https://pets.example/?p=2024/02/', '', null].map(postedIn)).toEqual(['2024-02', '2026-12', null, null, null, null, null]);
    });
    test('gives a day without a year its year, and a notice without a day its age', () => {
        expect(told({ description: '2月12日晚上被鞭炮聲嚇跑走失', sourceUrl: of('2024/02') })).toEqual(['2024-02-12', undefined, undefined, true, false]);
        expect(told({ description: '12月28日走失', sourceUrl: of('2026/01') })).toEqual(['2025-12-28', undefined, undefined, true, false]);
        expect(told({ description: '12月2日走失', posted: '2026-12' })).toEqual(['2026-12-02', undefined, undefined, false, false]);
        expect(told({ description: '12月2日走失' })).toEqual([null, '12-02', undefined, false, true]);
        expect(told({ description: '9月初走失', posted: '2023-09' })).toEqual(['2023-09', undefined, undefined, true, false]);
        expect(told({ description: '在龍井區走失', posted: '2017-04' })).toEqual([null, undefined, '2017-04', true, true]);
        expect(told({ description: '在龍井區走失', posted: '2026-12' })).toEqual([null, undefined, '2026-12', false, true]);
        expect(told({ description: '在龍井區走失' })).toEqual([null, undefined, undefined, false, true]);
        // What the words say in full stays, whatever the address says.
        expect(told({ description: '2026年12月1日走失', sourceUrl: of('2024/02') })).toEqual(['2026-12-01', undefined, undefined, false, false]);
    });
    test('the App, which cannot say that no day or year is written, never calls such a notice lately seen', () => {
        const status = extra => forApp({ ...base, status: 'recently_seen', description: '在龍井區走失', ...extra }, { collected: true, sighted: false, now: NOW }).status;
        expect([status({}), status({ description: '12月9日走失' }), status({ description: '2026年12月9日走失' })]).toEqual(['not_seen_recently', 'not_seen_recently', 'recently_seen']);
    });
});

describe('the name an animal answers to', () => {
    test.each(cases.names)('%s', (text, expected) => { expect(nameOf(text)).toBe(expected); });
    test('goes with the record, and only when there is one', () => {
        const base = { id: 'a', type: 'cat', condition: 'normal', latitude: 25, longitude: 121, lastSeenAt: '2026-12-20T00:00:00.000Z' };
        expect(honest({ ...base, description: '虎斑公貓兩津，已結紮' }, NOW).record.name).toBe('兩津');
        expect(Object.hasOwn(honest({ ...base, description: '虎斑公貓，已結紮' }, NOW).record, 'name')).toBe(false);
    });
});

describe('what is not shown', () => {
    test.each(cases.masked)('%s', (text, expected) => { expect(mask(text)).toBe(expected); expect(mask(expected)).toBe(expected); });
    test('the rest of the words stay as they are: dates, exits, names of animals, counts, streets and lanes', () => {
        for (const text of cases.kept) expect(mask(text)).toBe(text);
        expect(mask(null)).toBeNull();
    });
    test('a place is shown to about 100 metres', () => {
        const { record } = honest({ id: 'a', type: 'cat', condition: 'normal', description: '中正路5號', district: '1004 Shalimar Drive', latitude: 25.033964, longitude: 121.564468, lastSeenAt: '2026-12-20T00:00:00.000Z' }, NOW);
        expect([record.latitude, record.longitude, record.description, record.district]).toEqual([25.034, 121.564, '中正路', 'Shalimar Drive']);
    });
});

describe('a copied record in words its readers know', () => {
    test.each(cases.pins)('%s', (text, expected) => {
        expect(plainPin(text)).toBe(expected); expect(plainPin(expected)).toBe(expected);
        expect(expected).not.toMatch(/定位等級|級定位|代表點|非精確/);
    });
    test('a collar with a locator, a school year and the like are left alone', () => {
        for (const text of [...cases.pinsKept, ...cases.kept]) expect(plainPin(text)).toBe(text);
        expect(plainPin(null)).toBeNull();
    });
    test('the web map says it the same way, only of what was copied', () => {
        const base = { id: 'a', type: 'cat', condition: 'normal', latitude: 25, longitude: 121, lastSeenAt: '2026-12-20T00:00:00.000Z', description: '橋下的貓，定位等級為區級' };
        const words = collected => honest({ ...base, collected }, NOW).record.description;
        expect([words(true), words(null), words(false)]).toEqual(['橋下的貓，地圖上是大概位置', '橋下的貓，地圖上是大概位置', base.description]);
    });
});

describe('an owner\'s notice, or an animal somebody met', () => {
    const base = { id: 'a', type: 'cat', condition: 'possibly_lost_pet', latitude: 25, longitude: 121, lastSeenAt: '2026-12-24T09:00:00.000Z', collected: true, sighted: false };
    test.each(cases.spotted)('%s', (description, met) => {
        const record = { ...base, description }; expect([isSpotted(record), isNotice(record)]).toEqual([met, !met]);
        // Said the same way once it has been through here.
        const shown = honest(record, NOW).record; expect([isSpotted(shown), shown.spotted === true, shown.notice]).toEqual([met, met, !met]);
        expect(honest(shown, NOW).record.description).toBe(shown.description); expect(/^走失日期/.test(shown.description)).toBe(!met && /^走失日期/.test(description));
    });
    test('the day it was seen, and nothing about a day it was lost', () => {
        const told = extra => { const { record, time } = honest({ ...base, ...extra }, NOW); return [record.lostDate, record.seenDate, record.seenDay, record.writtenDate, isOld(time, NOW)]; };
        expect(told({ description: '走失日期 2026-12-24。橘貓被目擊，疑似走失' })).toEqual([undefined, '2026-12-24', undefined, undefined, false]);
        expect(told({ description: '12月24日橘貓被目擊，疑似走失' })).toEqual([undefined, null, '12-24', undefined, false]);
        expect(told({ description: '橘貓被目擊，疑似走失' })).toEqual([undefined, null, undefined, undefined, false]);
        expect(told({ description: '走失日期 2026-12-24。橘貓走失，飼主協尋中' })).toEqual(['2026-12-24', undefined, undefined, undefined, false]);
        // Seen again by somebody since: as old as that.
        expect(told({ description: '走失日期 2026-06-24。橘貓被目擊，疑似走失', sighted: true })).toEqual([undefined, '2026-06-24', undefined, undefined, false]);
    });
    test('an App user who writes the same has seen the animal themselves', () => {
        const { record, time } = honest({ ...base, collected: false, sighted: true, description: '公園裡看到疑似走失的貓' }, NOW); expect([record.notice, record.spotted, isOld(time, NOW)]).toEqual([false, undefined, false]);
    });
});

describe('where a copied notice came from', () => {
    test.each(cases.addresses)('%s', (address, expected) => { expect(postAddress(address)).toBe(expected); });
    test('an address too long to be one is none', () => { expect(postAddress(`https://pets.example.com/${'a'.repeat(1000)}`)).toBeNull(); });
    test.each(cases.taiwan)('%j', (record, expected) => { expect(inTaiwan(record)).toBe(expected); });
});

describe('what the pages say', () => {
    const page = name => fs.readFileSync(path.join(__dirname, '../../public/AiHankApps', name), 'utf8');
    test('the guide says of a new photo what the map says when somebody adds one', () => {
        const words = JSON.parse(page('stray-map-i18n/catalog.json'))['zh-Hant'], guide = page('guides/stray-map/index.html');
        expect(words.photoReviewNote).toMatch(/要先通過審查才會公開；通過前只有你看得到/);
        expect(guide.match(/要先通過審查才會公開，通過前只有你自己看得到/g)).toHaveLength(2); expect(guide).not.toMatch(/待審佇列|人工核准|管理者核准/);
        expect(words.listFound).toBe('找到的動物');
    });
    test('the guide\'s small headings are in Chinese, as the rest of it is', () => {
        const headings = [...page('guides/stray-map/index.html').matchAll(/<article class="recovery-card"><span>([^<]*)<\/span>|class="[^"]*(?:kicker|eyebrow)[^"]*">([^<]*)</g)].map(match => match[1] || match[2]);
        expect(headings.length).toBeGreaterThan(12); for (const heading of headings) expect(heading).not.toMatch(/^[A-Za-z ]+$/);
        expect(page('guides/stray-map/index.html')).not.toContain('OFFICIAL SHORT FILM');
    });
});

describe('the guide in words anybody knows, with today\'s pictures', () => {
    const at = path.join(__dirname, '../../public/AiHankApps/guides/stray-map'), guide = fs.readFileSync(path.join(at, 'index.html'), 'utf8');
    const words = guide.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ');
    test('no abbreviation or inner word is left for a reader to look up', () => {
        for (const word of ['EXIF', 'EULA', 'metadata', '資料庫', '識別碼', '命中片段', '推廣情境', '請作者喝一杯咖啡']) expect(words).not.toContain(word);
        expect(words).toContain('照片裡的拍攝地點資訊會先拿掉');
    });
    test('the pictures of marking and of one animal are of the page as it is, under new names, and say so', () => {
        const shown = [...guide.matchAll(/<div class="recovery-media"><img src="([^"]+)"[^>]* alt="([^"]+)"[^>]*>(?:<span class="media-note">([^<]+)<\/span>)?/g)].map(match => match.slice(1));
        expect(shown.slice(0, 2).map(([source]) => source)).toEqual(['./screens/add-20261225.jpg', './screens/animal-20261225.jpg']);
        for (const [source, alt, note] of shown.slice(0, 2)) { expect(fs.statSync(path.join(at, source)).size).toBeGreaterThan(20000); expect(alt).toMatch(/網頁版/); expect(note).toMatch(/網頁版/); }
        expect(guide).not.toMatch(/legacy\/screens\/(?:add|lost-dog)\.png/);
    });
});

describe('what the App is given', () => {
    test.each(cases.app.map(item => [item.name, item]))('%s', (_name, { record, options, changes }) => {
        const shown = forApp(record, { ...options, now: NOW });
        expect(shown).toEqual({ ...record, ...changes });
        expect(Object.keys(shown)).toEqual(Object.keys(record));   // the App's own fields, in their own order, and no other
        for (const key of Object.keys(record)) expect(typeof shown[key]).toBe(typeof record[key]);
    });
    test('the web map says the same of a record the App API has already made honest', () => {
        for (const { record: plain, options } of cases.app) {
            const record = { ...plain, collected: options.collected === undefined ? false : options.collected, sighted: options.sighted === undefined ? null : options.sighted };
            const direct = honest(record, NOW), through = honest(forApp(record, { ...options, now: NOW }), NOW);
            expect({ ...through.record, status: null }).toEqual({ ...direct.record, status: null }); expect(through.time).toBe(direct.time);
        }
    });
    test('the App API\'s copy is these rules and nothing else', () => {
        const { RULES_SHA256 } = require('../../../tools/stray-map-app-api/honest-output.cjs');
        const bytes = fs.readFileSync(path.join(__dirname, '../../aihankapps-stray-map-text.js'));
        // Changed the rules? Give the App API the new copy too (tools/stray-map-app-api/README.md), then this number.
        expect(require('node:crypto').createHash('sha256').update(bytes).digest('hex')).toBe(RULES_SHA256);
    });
});
