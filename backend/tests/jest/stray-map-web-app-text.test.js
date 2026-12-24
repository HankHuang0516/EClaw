'use strict';
// What a marked animal's words really say: the day it was lost, and what must not be shown. The cases are shared with the
// App API, which is given a copy of the same rules (tools/stray-map-app-api).
const fs = require('node:fs');
const path = require('node:path');
const rules = require('../../aihankapps-stray-map-text');
const cases = require('../stray-map-web/text-cases.json');
const { lostDate, mask, honest, forApp, isOld } = rules;

const NOW = Date.parse(cases.now);
const dateOf = text => { const { date, precision, monthDay } = lostDate(text, NOW); return monthDay ? `?${monthDay}` : date && `${precision} ${date}`; };

describe('the day an animal was lost', () => {
    test.each(cases.dates)('%s', (text, expected) => { expect(dateOf(text)).toBe(expected); });
    test('nothing is guessed: no such day, not yet, or no date at all is not a date', () => {
        for (const text of cases.noDate) expect(lostDate(text, NOW).date).toBeNull();
    });
    test('90 days is the line; a notice without a date is an old one, an animal somebody saw is as old as that', () => {
        const base = { id: 'a', type: 'cat', status: 'recently_seen', latitude: 25.03396, longitude: 121.56447, city: '台北市', district: '大安區', lastSeenAt: '2026-12-20T00:00:00.000Z' };
        const old = extra => { const { record, time } = honest({ ...base, ...extra }, NOW); return [isOld(time, NOW), record.notice, record.lostDate]; };
        expect(old({ condition: 'possibly_lost_pet', description: '2016年6月25日走失' })).toEqual([true, true, '2016-06-25']);
        expect(old({ condition: 'possibly_lost_pet', description: '2026年9月26日走失' })).toEqual([false, true, '2026-09-26']);
        expect(old({ condition: 'possibly_lost_pet', description: '2026年9月24日走失' })).toEqual([true, true, '2026-09-24']);
        expect(old({ condition: 'possibly_lost_pet', description: '12月21日走失' })).toEqual([true, true, null]);
        expect(old({ condition: 'normal', description: '街貓小花，很親人' })).toEqual([false, false, undefined]);
        expect(old({ condition: 'normal', description: '街貓小花', lastSeenAt: '2026-01-01T00:00:00.000Z' })).toEqual([true, false, undefined]);
        expect(old({ condition: 'normal', description: 'Lost dog, brown' })).toEqual([true, true, null]);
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

describe('what the App is given', () => {
    test.each(cases.app.map(item => [item.name, item]))('%s', (_name, { record, options, changes }) => {
        const shown = forApp(record, { ...options, now: NOW });
        expect(shown).toEqual({ ...record, ...changes });
        expect(Object.keys(shown)).toEqual(Object.keys(record));   // the App's own fields, in their own order, and no other
        for (const key of Object.keys(record)) expect(typeof shown[key]).toBe(typeof record[key]);
    });
    test('the web map says the same of a record the App API has already made honest', () => {
        for (const { record, options } of cases.app) {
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
