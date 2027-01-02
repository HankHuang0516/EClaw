/**
 * 看板卡 1621：【有人回】已回行結案、對方時間用行內日期、重複貼去重、
 * 社群總表與缺口共用 waiting 計算。全部虛構句子與代號。
 */
/* global describe, test, expect */
'use strict';
const social = require('../../aihankapps-hub-social');
const at = hm => Date.parse(`2027-01-02T${hm}:00+08:00`);
const NOW = at('15:05');
let nextId = 0;
const note = (when, text) => ({ id: ++nextId, card: 950, actor: 'muse-7', note: text, at: at(when) });

// 重播形狀：兩則相同【有人回】（原文日期在前、已回在後），貼卡時間晚於已回
const replay = () => [
    note('10:10', '【有人回】臉書 留言｜假代號乙｜12/31 回「假的新年祝福」｜已回 10:01「假的回覆乙」\n'
        + '【有人回】臉書 留言｜假代號丙｜12/26 回「假的預約問題」｜已回 10:02「假的回覆丙」'),
    note('10:10', '【有人回】臉書 留言｜假代號乙｜12/31 回「假的新年祝福」｜已回 10:01「假的回覆乙」｜截圖或回覆連結：無法確認\n'
        + '【有人回】臉書 留言｜假代號丙｜12/26 回「假的預約問題」｜已回 10:02「假的回覆丙」｜截圖或回覆連結：無法確認'),
];

describe('看板卡 1621 已回行結案與去重', () => {
    test('重播兩則相同已回登記：waiting=0、overdue=0、缺口共用計數=0', () => {
        const facts = social.read(replay(), NOW);
        expect(facts.waiting).toEqual([]);
        expect(facts.overdueNotices).toEqual([]);
        const gap = social.waitingSummary(replay(), NOW);
        expect(gap.count).toBe(0);
        expect(gap.count).toBe(facts.waiting.length);
        expect(gap.overdueNotices).toEqual([]);
        expect(gap.oldestSince).toBeNull();
    });
    test('對方時間用行內日期，不用貼卡時間', () => {
        const w = social.waitingLine('【有人回】臉書 留言｜假代號乙｜12/31 回「假的新年祝福」｜已回 10:01「假的回覆乙」',
            { card: 950, actor: 'muse-7', at: at('10:10') });
        expect(w.since).toBe(Date.parse('2026-12-31T00:00:00+08:00'));
        expect(w.done).toBe(true);
        expect(w.doneAt).toBe(at('10:01'));
        expect(w.talk.filter(t => t.side === 'them')).toEqual([
            { side: 'them', at: Date.parse('2026-12-31T00:00:00+08:00'), text: '假的新年祝福' }]);
    });
    test('無日期無時分但同行已回：since 不晚於已回、結案', () => {
        const events = [note('10:10', '【有人回】臉書 留言｜假代號丁｜回「假的問題」｜已回 10:01「假的回覆丁」')];
        expect(social.read(events, NOW).waiting).toEqual([]);
    });
    test('未回測試行計 1 位，補已回後歸 0', () => {
        const open = [note('14:00', '【有人回】臉書 留言｜假代號戊｜13:58 回「假的新問題」｜還沒回：在查')];
        const facts = social.read(open, NOW);
        expect(facts.waiting).toHaveLength(1);
        expect(social.waitingSummary(open, NOW).count).toBe(1);
        const closed = [...open, note('14:10', '【有人回】臉書 留言｜假代號戊｜13:58 回「假的新問題」｜已回 14:09「假的回覆戊」')];
        expect(social.read(closed, NOW).waiting).toEqual([]);
        expect(social.waitingSummary(closed, NOW).count).toBe(0);
    });
    test('重複貼同原文只記一筆 talk', () => {
        const events = [
            note('14:00', '【有人回】臉書 留言｜假代號己｜13:58 回「假的同一句」｜還沒回'),
            note('14:01', '【有人回】臉書 留言｜假代號己｜13:58 回「假的同一句」｜還沒回'),
        ];
        const w = social.read(events, NOW).waiting;
        expect(w).toHaveLength(1);
        expect(w[0].talk.filter(t => t.side === 'them')).toHaveLength(1);
    });
});
