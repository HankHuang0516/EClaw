/**
 * 看板卡 1480：15 分鐘接力合計 0——格外已登記的海巡／私訊彙進該棒接力格。
 * 修前：接力行沒寫已做次數時 done 全空、合計 0，即使看板卡 971 已登記送出。
 * 修後：已登記次數進格（有做不是 0）；其他類別沒填仍上警示；核對／未送不重複計。
 */
/* global describe, test, expect */
'use strict';
const social = require('../../aihankapps-hub-social');
const at = hm => Date.parse(`2026-12-31T${hm}:00+08:00`);
const relay = (hm, extra = '') => ({ id: hm, card: 950, actor: 'muse-1', at: at(hm) + 3 * 60000, note: `【接力 ${hm} muse-1】Threads 0｜IG 0｜海巡 0${extra}｜交給下一棒：無` });
const sent = (id, title, hm) => ({ id, card: 971, actor: 'muse-1', at: at(hm) + 4 * 60000, note: `${title}\n2026-12-31 ${hm}（台北）送出` });

describe('看板卡 1480 已登記次數彙進接力格', () => {
    test('IG 海巡與私訊登記進所在棒，合計不是 0', () => {
        const f = social.read([
            relay('15:45'), relay('16:30'),
            sent(2, '【muse-1 12/31 IG 私訊 someone 今天第 4/5 位｜已送】', '15:40'),
            sent(3, '【muse-1 12/31 IG 海巡第 2/3 則｜帶社團＋已按讚｜已送】', '16:29'),
        ], at('18:00'));
        const by = Object.fromEntries(f.relay.batons.map(b => [b.slot, b]));
        expect(by[at('15:45')].done.IG.dm).toBe(1);
        expect(by[at('16:30')].done.IG.patrol).toBe(1);
        expect(by[at('16:30')].done.IG.fromRegistry).toBe(true);
    });
    test('其他類別沒填仍上警示，理由只剩沒填的類別', () => {
        const f = social.read([
            relay('16:30'),
            sent(3, '【muse-1 12/31 IG 海巡第 2/3 則｜已送】', '16:29'),
        ], at('18:00'));
        const ig = f.relayNotices.filter(n => n.platform === 'IG');
        expect(ig).toHaveLength(1);
        expect(ig[0].reasons).toEqual(['私訊、留言未填']);
    });
    test('核對複述與未送不重複計，同一序號只算一次', () => {
        const f = social.read([
            relay('16:30'),
            sent(3, '【muse-1 12/31 IG 海巡第 2/3 則｜已送】', '16:29'),
            { id: 4, card: 971, actor: 'muse-17', at: at('16:40'), note: '【muse-17 核對｜IG 海巡第 2/3 則】未解釋 0，16:29 送出' },
            { id: 5, card: 971, actor: 'muse-1', at: at('16:41'), note: '【失敗警示】IG 私訊第 5 位未送' },
        ], at('18:00'));
        expect(f.relay.batons[0].done.IG.patrol).toBe(1);
        expect(f.relay.batons[0].done.IG.dm).toBeNull();
    });
    test('寫的人填的數字較大不倒退，填 0 但有登記以登記為準', () => {
        const f = social.read([
            relay('16:30', '｜已做 IG 海巡0 私訊2 留言0'),
            sent(3, '【muse-1 12/31 IG 海巡第 2/3 則｜已送】', '16:29'),
        ], at('18:00'));
        expect(f.relay.batons[0].done.IG).toMatchObject({ patrol: 1, dm: 2, comment: 0 });
        expect(f.relayNotices.filter(n => n.platform === 'IG')).toEqual([]);
    });
});
