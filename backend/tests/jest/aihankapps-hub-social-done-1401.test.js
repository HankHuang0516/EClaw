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

describe('看板卡 1401 警示檢討（Hank 12/31：每棒 1～3 篇，整棒合計 0 才紅）', () => {
    const now = at('18:00');
    const none = { patrol: 0, dm: 0, comment: 0, reply: 0 };
    test('一個平台有做，其他平台 0 不上警示', () => {
        const seen = { threads: { n: 0 }, ig: { n: 0 }, fb: { n: 0 }, tt: { n: 0 } };
        expect(social.relayNotices([baton('16:00', { Threads: { ...none, patrol: 1 }, IG: none, 臉書: none, TikTok: none }, seen)], now)).toEqual([]);
    });
    test('整棒合計 0 上警示；只回覆在等的人也算 0', () => {
        const out = social.relayNotices([baton('16:00', { Threads: { ...none, reply: 2 } })], now);
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ kind: 'zero', slots: [at('16:00')], reasons: ['整棒合計0'] });
    });
    test('有看的平台沒填次數上警示，寫明哪個平台哪一類', () => {
        const out = social.relayNotices([baton('16:00', { Threads: { patrol: null, dm: 1, comment: 0 } })], now);
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ kind: 'missing', reasons: ['Threads 海巡未填'] });
    });
    test('沒看的平台「－」不用填；整棒什麼都沒做照樣紅', () => {
        expect(social.relayNotices([baton('16:00', { Threads: { ...none, patrol: 1 }, IG: { unchecked: true } }, { threads: { n: 0 }, ig: { n: null } })], now)).toEqual([]);
        expect(social.relayNotices([baton('16:00', {}, { threads: { n: null } })], now)[0].reasons).toEqual(['整棒合計0']);
    });
    test('同一小時去重，下一小時再上新一則', () => {
        const out = social.relayNotices([baton('16:00', { Threads: none }), baton('16:15', { Threads: none }), baton('17:00', { Threads: none })], now);
        expect(out.map(n => n.slots.length)).toEqual([2, 1]);
    });
    test('進行中不判', () => {
        expect(social.relayNotices([baton('17:45', {})], at('17:50'))).toEqual([]);
    });
});
