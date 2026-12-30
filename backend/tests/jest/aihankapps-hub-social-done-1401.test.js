/**
 * 看板卡 1401：接力格已做海巡／私訊／留言次數與警示檢討。
 * 格結束才判；任一類未填或合計 0 上警示；不查「－」不上；同一平台同一小時去重。
 */
/* global describe, test, expect */
'use strict';
const social = require('../../aihankapps-hub-social');
const at = hm => Date.parse(`2026-12-30T${hm}:00+08:00`);
const baton = (hm, done, seen) => ({ slot: at(hm), seen: seen || { threads: { n: 0 } }, done });

describe('看板卡 1401 已做次數解析', () => {
    test('逐平台四數，未填與明填 0 分開', () => {
        const b = social.relayLine('【接力 16:00 muse-1】Threads 0｜IG －｜已做 Threads 海巡3 私訊0 留言2 回覆1', { at: at('16:05'), actor: 'muse-1' });
        expect(b.done.Threads).toEqual({ patrol: 3, dm: 0, comment: 2, reply: 1, unchecked: false });
        const c = social.relayLine('【接力 16:15 muse-1】Threads 0｜已做 Threads 私訊1', { at: at('16:20'), actor: 'muse-1' });
        expect(c.done.Threads.patrol).toBeNull();
        expect(c.done.Threads.dm).toBe(1);
    });
});

describe('看板卡 1401 警示檢討', () => {
    const now = at('18:00');
    test('正常有數字（單類 0、合計大於 0）不上警示', () => {
        expect(social.relayNotices([baton('16:00', { Threads: { patrol: 3, dm: 0, comment: 0, reply: 2 } })], now)).toEqual([]);
    });
    test('任一類未填上警示並寫明哪一類', () => {
        const out = social.relayNotices([baton('16:00', { Threads: { patrol: null, dm: 1, comment: 0 } })], now);
        expect(out).toHaveLength(1);
        expect(out[0].reasons).toEqual(['海巡未填']);
    });
    test('合計 0 上警示', () => {
        const out = social.relayNotices([baton('16:00', { Threads: { patrol: 0, dm: 0, comment: 0 } })], now);
        expect(out).toHaveLength(1);
        expect(out[0].reasons).toEqual(['合計0']);
    });
    test('不查「－」不上警示', () => {
        expect(social.relayNotices([baton('16:00', {}, { threads: { n: null } })], now)).toEqual([]);
        expect(social.relayNotices([baton('16:00', { Threads: { unchecked: true } })], now)).toEqual([]);
    });
    test('同一平台同一小時去重，下一小時再上新一則', () => {
        const out = social.relayNotices([baton('16:00', {}), baton('16:15', {}), baton('17:00', {})], now);
        expect(out).toHaveLength(2);
        expect(out[0].slots).toHaveLength(2);
        expect(out[1].slots).toHaveLength(1);
    });
    test('進行中不判', () => {
        expect(social.relayNotices([baton('17:45', {})], at('17:50'))).toEqual([]);
    });
});
