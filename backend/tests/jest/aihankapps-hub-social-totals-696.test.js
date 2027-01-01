/**
 * 社群總表（Hank #696、12/31）：整棒合計 0 才紅、平台算對、臉書私訊算進去、某平台整天 0 晚上亮紅。
 * 用 2027-01-01 早上三棒與 2026-12-31 整天真的寫在看板上的句子（人名已換掉）。
 */
/* global describe, test, expect */
'use strict';
const social = require('../../aihankapps-hub-social');
const at = (hm, day = '2027-01-01') => Date.parse(`${day}T${hm}:00+08:00`);
let id = 0;
const ev = (card, hm, actor, note, day) => ({ id: ++id, card, actor, at: at(hm, day), note });
const sum = (f, platform, kind) => ((f.today[kind][platform] || {}).n ?? null);

const MORNING = [
    ev(950, '08:03', 'muse-7', '【接力 08:00 muse-7】臉書 0｜申請 0｜待審 0｜Threads 0｜IG －｜YouTube －｜TikTok 0｜海巡 1｜社團人數 9｜已做 臉書 海巡0 私訊0 留言0 回覆0｜已做 Threads 海巡1 私訊0 留言0 回覆0｜已做 IG －｜已做 YouTube －｜已做 TikTok 海巡0 私訊0 留言0 回覆0｜交給下一棒：無人在等'),
    ev(971, '08:03', 'muse-7', '【Threads 海巡同步 2027-01-01 08:00 muse-7】本棒 Threads 海巡 1 則：已按讚，未提共好圈。'),
    ev(971, '08:18', 'muse-1', '臉書私訊某某工坊08:18已送交muse-3核'),
    ev(950, '08:19', 'muse-1', '【接力 08:15 muse-1】臉書 0｜申請 0｜待審 0｜Threads 0｜IG 0｜YouTube －｜TikTok 0｜海巡 1｜社團人數 9｜已做 臉書 海巡1 私訊0 留言0 回覆0｜已做 Threads 海巡0 私訊0 留言0 回覆0｜已做 IG 海巡0 私訊0 留言0 回覆0｜已做 YouTube －｜已做 TikTok 海巡0 私訊0 留言0 回覆0｜交給下一棒：無人在等'),
    ev(950, '08:40', 'muse-7', '【接力 08:30 muse-7】臉書 0｜申請 0｜待審 0｜Threads 3｜IG －｜YouTube －｜TikTok －｜海巡 1｜社團人數 9｜已做 臉書 海巡0 私訊0 留言0 回覆0｜已做 Threads 海巡1 私訊0 留言0 回覆2｜已做 IG －｜已做 YouTube －｜已做 TikTok －｜交給下一棒：無人在等'),
];

describe('1/1 早上三棒重算', () => {
    const f = social.read(MORNING, at('08:46'));
    test('臉書社團海巡算在臉書，不算 Threads', () => {
        expect(sum(f, 'Threads', 'patrol')).toBe(2);
        expect(sum(f, '臉書', 'patrol')).toBe(1);
    });
    test('08:18 送出的臉書私訊有算進去，只算一次', () => {
        expect(sum(f, '臉書', 'dm')).toBe(1);
        expect(f.relay.batons.map(b => (b.done['臉書'] || {}).dm)).toEqual([0, 0, 1]);
    });
    test('回覆 2、三棒都有做事，沒有紅字', () => {
        expect(sum(f, 'Threads', 'replied')).toBe(2);
        expect(f.relayNotices).toEqual([]);
        expect(f.dayNotices).toEqual([]);
    });
    test('下一棒把同一封私訊寫進接力行，不會變成 2', () => {
        const more = [...MORNING, ev(950, '08:55', 'muse-1', '【接力 08:45 muse-1】臉書 －｜Threads 0｜海巡 1｜已做 Threads 海巡1 私訊0 留言0 回覆0｜已做 臉書 海巡0 私訊1 留言0 回覆0')];
        expect(sum(social.read(more, at('09:05')), '臉書', 'dm')).toBe(1);
    });
});

describe('12/31 的寫法', () => {
    const D = '2026-12-31', say = (card, hm, note, actor = 'muse-1') => ev(card, hm, actor, note, D);
    const f = social.read([
        say(950, '10:33', '【接力 10:30 muse-7】臉書 －｜Threads 0｜海巡 0｜已做 臉書 －｜已做 Threads 海巡0 私訊0 留言0 回覆0', 'muse-7'),
        say(971, '10:25', '【muse-1 12/31 臉書私訊第 1/5 位｜已送】某手作屋'),
        say(971, '10:59', '【muse-1 12/31 IG 海巡留言第1/3則｜只幫忙】2026-12-31 10:53（台北）送出，今天 IG 海巡 1/3，未私訊，未發臉書。'),
        say(1402, '19:24', '【FB社團海巡第3輪｜2026-12-31 19:10 已做】申請 0/2、留言 3/4（本輪只做1則＋同輪按讚）'),
        say(1402, '20:58', '【失敗警示｜X海巡第3/3則 2026-12-31 20:50】x.com 403 打不開，本則未做，今天 X 海巡 0/3'),
        say(971, '17:22', '【失敗警示】2026-12-31 17:20（台北）臉書私訊第4位 某工坊 未送｜停在送出前'),
        say(971, '22:17', '【muse-1 臉書私訊 某小舖 22:10 草稿已打好未送，等 Mac 回「可以送」】'),
        say(971, '22:25', '【臉書私訊 某小舖 已送】2026-12-31 22:25 Mac可以送後送出，交muse-17核。'),
        say(971, '22:30', '【muse-17 補核｜看板卡 971 臉書私訊 某小舖已送】未解釋 0', 'muse-17'),
        say(971, '22:53', '【Threads 海巡留言 2026-12-31 muse-7】今天 Threads 海巡留言共 4 則：11:54 一則；22:33 起三則', 'muse-7'),
    ], at('23:30', D));
    test('接力時間以外送的、沒有那一棒的都算進一天總數；核對、未送、失敗不算', () => {
        expect(sum(f, '臉書', 'dm')).toBe(2);
        expect(f.today.dm['臉書'].cap).toBe(5);
        expect(sum(f, 'IG', 'patrol')).toBe(1);
        expect(sum(f, '臉書', 'patrol')).toBe(1);
        expect(sum(f, 'Threads', 'patrol')).toBe(4);
        expect(sum(f, 'X', 'patrol')).toBeNull();
    });
});

describe('某個平台整天 0，晚上 8 點起亮紅', () => {
    const quiet = ev(950, '09:03', 'muse-1', '【接力 09:00 muse-1】臉書 0｜Threads 0｜IG 0｜YouTube －｜TikTok 0｜海巡 1｜已做 臉書 海巡1 私訊0 留言0 回覆0｜已做 Threads 海巡1 私訊0 留言0 回覆0｜已做 IG 海巡1 私訊0 留言0 回覆0｜已做 TikTok 海巡0 私訊0 留言0 回覆0');
    const names = (events, hm) => social.read(events, at(hm)).dayNotices.map(n => n.platform + ' ' + n.reason);
    test('X 一則都沒有：19:59 不吵，20:00 亮紅；YouTube 整天沒人看也亮', () => {
        expect(names([quiet], '19:59')).toEqual([]);
        expect(names([quiet], '20:00')).toEqual(['X 今天到現在都是0', 'YouTube 今天還沒有人看過']);
    });
    test('X 有海巡或發文就不紅；補截圖那則不重複算', () => {
        const patrol = ev(1402, '10:55', 'muse-1', 'X海巡補1則已按讚留言 https://x.com/a/status/11 原文 https://x.com/b/status/12 交muse-17核');
        const proof = ev(1402, '10:58', 'muse-1', 'X海巡補證附件19802留言全文');
        const post = ev(1396, '09:12', 'muse-1', 'X圖文已發 https://x.com/a/status/13 附件1 交muse-30核');
        expect(names([quiet, patrol], '20:00')).toEqual(['YouTube 今天還沒有人看過']);
        expect(names([quiet, post], '20:00')).toEqual(['YouTube 今天還沒有人看過']);
        expect(sum(social.read([quiet, patrol, proof], at('20:00')), 'X', 'patrol')).toBe(1);
    });
    test('沒發的、失敗的不算發文', () => {
        const posts = social.read([ev(1396, '10:00', 'muse-1', '【失敗警示｜muse-1｜1/1 X第1篇未發布】'), ev(1396, '10:01', 'muse-1', 'X晚圖未核不發'), ev(1396, '12:17', 'muse-1', '【muse-1｜1/1 Threads第1篇已發布，交 muse-30 核】')], at('20:00')).today.posts;
        expect(posts).toMatchObject({ Threads: { n: 1 } });
        expect(posts.X).toBeUndefined();
    });
});
