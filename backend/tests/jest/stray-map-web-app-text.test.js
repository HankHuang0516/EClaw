'use strict';
// What a marked animal's words really say: the day it was lost, and what must not be shown.
const { lostDate, mask, honest, isOld } = require('../../aihankapps-stray-map-text');

const NOW = Date.UTC(2026, 11, 24, 14);
const dateOf = text => { const { date, precision, monthDay } = lostDate(text, NOW); return monthDay ? `?${monthDay}` : date && `${precision} ${date}`; };

describe('the day an animal was lost', () => {
    test.each([
        ['未結紮母貓妞妞，2016年6月25日在台中市南區走失', 'day 2016-06-25'], ['12 月走散後，2021 年 10 月 6 日上午協尋', 'day 2021-10-06'], ['2025年9月21號早上走失', 'day 2025-09-21'],
        ['105/6/25 在台北走失', 'day 2016-06-25'], ['民國105年6月25日走失', 'day 2016-06-25'], ['113年4月13日下午在台中市走失', 'day 2024-04-13'], ['民國99年1月2日走失', 'day 2010-01-02'],
        ['2016/6/25 走失', 'day 2016-06-25'], ['2021年4月通報在屏東市林森路走失', 'month 2021-04'], ['2019年走失', 'year 2019'],
        ['Lost on 25/06/2016 near the park', 'day 2016-06-25'], ['Lost on 06/25/2016 near the park', 'day 2016-06-25'], ['missing since 25 August 2019.', 'day 2019-08-25'],
        ['DogLost 11 Jun 2017: Lost Rags', 'day 2017-06-11'], ['went missing on March 15, 2020 near National Boulevard', 'day 2020-03-15'], ['Lost Sept 3rd, 2024', 'day 2024-09-03'], ['Lost 2026-12-10 near a road', 'day 2026-12-10'],
        // Read both ways, only the year is certain; the same day and month can only be one.
        ['Lost on 05/06/2016', 'year 2016'], ['Lost on 06/06/2016', 'day 2016-06-06'],
    ])('%s', (text, expected) => { expect(dateOf(text)).toBe(expected); });
    test('nothing is guessed: no year, no such day, not yet, or no date at all is not a date', () => {
        expect(dateOf('6月3日下午5點在花蓮市飛失')).toBe('?06-03');
        for (const text of ['昨晚從東德街跑掉走失', 'Lost yesterday', '2025年2月30日走失', '2031年1月1日走失', '1歲公貓，體重5公斤走失', '中正路2019號走失', 'chip 900 12 2019 lost', '', null]) expect(lostDate(text, NOW).date).toBeNull();
    });
    test('written, listed or posted again later: the earliest day is the day it was lost; a birthday is not', () => {
        expect(dateOf('Pet911 20 Oct 2019 (listed 19 Apr 2025): Lost cat Dora')).toBe('day 2019-10-20');
        expect(dateOf('Pet911 16 Dec 2026: Lost cat, missing since 1 Nov 2026.')).toBe('day 2026-11-01');
        expect(dateOf('浪途2025-03-13公開通報：Happy，2024年12月底在民族國中附近走失')).toBe('month 2024-12');
        expect(dateOf('Lost 2026-11-24. British Shorthair cat, born March 2026.')).toBe('day 2026-11-24');
        expect(dateOf('2015年3月出生的貓，2026年12月1日走失')).toBe('day 2026-12-01');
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
    test.each([
        ['在花蓮市中正路249巷9之2號附近飛失', '在花蓮市中正路249巷附近飛失'], ['新北市三民路二段206號二樓窗戶跑出', '新北市三民路二段窗戶跑出'], ['文心路四段639號24樓紗窗縫飛出', '文心路四段紗窗縫飛出'],
        ['福德街221巷3弄17號附近', '福德街221巷附近'], ['民權路202巷9弄走失', '民權路202巷走失'], ['甘谷街22號與20號之間的巷子', '甘谷街之間的巷子'], ['三民街139-1號外出', '三民街外出'],
        ['秀林鄉銅門9號附近走失', '秀林鄉銅門附近走失'], ['從二樓破門而出', '從樓上破門而出'], ['住家五樓陽台', '住家樓上陽台'],
        ['near 1004 Shalimar Drive, Del City', 'near Shalimar Drive, Del City'], ['near 2515 20th Road North, Arlington', 'near 20th Road North, Arlington'], ['near Unit 4/12 Smith Street, Kew', 'near Smith Street, Kew'],
        ['Harcourt Street, Preston PR1 7ER since', 'Harcourt Street, Preston PR1 since'],
        ['看到請打 0912-345-678 謝謝', '看到請打 ○○ 謝謝'], ['電話(02)2345-6789', '電話○○'], ['call 604 555 0123 now', 'call ○○ now'], ['mail me@example.com', 'mail ○○'], ['Line ID: cat_1234', 'Line ID: ○○'],
        ['請洽飼主王先生', '請洽飼主○先生'], ['contact Jane Doe please', 'contact ○○ please'],
    ])('%s', (text, expected) => { expect(mask(text)).toBe(expected); });
    test('the rest of the words stay as they are: dates, exits, names of animals, counts, streets and lanes', () => {
        for (const text of ['2025年9月21號早上在自由一路33巷走失', '黑白貓5號在光復一街附近', '新埔捷運站1號出口附近', '8歲母貓夏小姐，戴項圈', '林森路走失，2隻', 'missing since 1 October 2023 near South 25th Street', 'Lost 2026-12-10 near Cheviot Road', 'about 11 years old, 4 kg', 'Ms. Kitty, a female cat', 'her owner says she is friendly'])
            expect(mask(text)).toBe(text);
        expect(mask(null)).toBeNull();
    });
    test('a place is shown to about 100 metres', () => {
        const { record } = honest({ id: 'a', type: 'cat', condition: 'normal', description: '中正路5號', district: '1004 Shalimar Drive', latitude: 25.033964, longitude: 121.564468, lastSeenAt: '2026-12-20T00:00:00.000Z' }, NOW);
        expect([record.latitude, record.longitude, record.description, record.district]).toEqual([25.034, 121.564, '中正路', 'Shalimar Drive']);
    });
});
