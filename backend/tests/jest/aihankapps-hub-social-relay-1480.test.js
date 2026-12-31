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

describe('看板卡 1480 續做：其他卡登記也彙入', () => {
    test('971 標題沒寫已送的 IG 海巡與 Threads 海巡一行式進格', () => {
        const f = social.read([
            relay('11:00'), relay('12:00'),
            { id: 10, card: 971, actor: 'muse-1', at: at('10:59'), note: '【muse-1 12/31 IG 海巡留言第1/3則｜只幫忙】2026-12-31 10:53（台北）送出' },
            { id: 11, card: 971, actor: 'muse-1', at: at('11:54'), note: 'Threads海巡someone 11:54已按愛心回覆 https://example.invalid/post 間隔20分' },
        ], at('18:00'));
        const by = Object.fromEntries(f.relay.batons.map(b => [b.slot, b]));
        expect(by[at('11:00')].done.IG.patrol).toBe(1);
        expect(by[at('12:00')].done.Threads.patrol).toBe(1);
    });
    test('1402 FB 社團海巡本輪則數與 727 Threads 留言進格，失敗不計', () => {
        const f = social.read([
            relay('11:15'), relay('14:30'), relay('15:15'),
            { id: 20, card: 1402, actor: 'muse-1', at: at('11:17'), note: '【FB社團海巡第1輪｜2026-12-31 11:10 已做】申請 0/2、留言 1/4（本輪只做1則）' },
            { id: 21, card: 727, actor: 'muse-7', at: at('14:26'), note: '【muse-7 補 10:00 第3則 2026-12-31 14:20】已送出，請核。' },
            { id: 22, card: 1402, actor: 'muse-1', at: at('15:17'), note: '【FB社團海巡第2輪｜2026-12-31 15:10 已做】申請 0/2、留言 2/4（本輪只做1則＋同輪按讚）' },
            { id: 23, card: 1402, actor: 'muse-1', at: at('16:52'), note: '【失敗警示｜X海巡第2/3則 2026-12-31 16:50】打不開，本則未做' },
        ], at('18:00'));
        const by = Object.fromEntries(f.relay.batons.map(b => [b.slot, b]));
        expect(by[at('11:15')].done['臉書'].patrol).toBe(1);
        expect(by[at('14:30')].done.Threads.comment).toBe(1);
        expect(by[at('15:15')].done['臉書'].patrol).toBe(1);
    });
    test('727 查核登記第1/2則進格，核對複述與查核未送出不重計', () => {
        const f = social.read([
            relay('10:00'), relay('10:30'),
            { id: 30, card: 727, actor: 'muse-7', at: at('11:05'), note: '【muse-7 補 10:00 第1則查核 2026-12-31 11:00】查核結果：其實已送出，/replies 標示 10:00。' },
            { id: 31, card: 727, actor: 'muse-7', at: at('11:25'), note: '【muse-7 補 10:20 第2則查核 2026-12-31 11:20】查核結果：其實已送出，/replies 標示 10:20。' },
            { id: 32, card: 727, actor: 'muse-17', at: at('11:30'), note: '【muse-17 核對｜補 10:00 第1則查核】未解釋 0，其實已送出。' },
            { id: 33, card: 727, actor: 'muse-7', at: at('11:35'), note: '【muse-7 補 10:10 第9則查核 2026-12-31 11:35】查核結果：未送出。' },
        ], at('18:00'));
        const by = Object.fromEntries(f.relay.batons.map(b => [b.slot, b]));
        expect(by[at('10:00')].done.Threads.comment).toBe(1);
        expect(by[at('10:30')].done.Threads.comment).toBe(1);
    });
});

describe('看板卡 1485 讀取上限隨卡數放大', () => {
    // 假 pool 照 SQL 的 LIMIT 截斷，模擬資料庫一次最多讀幾則。
    const poolOf = rows => ({ async query(sql, params) {
        if (/MAX\(id\)/.test(sql)) return { rows: [{ last: Math.max(...rows.map(r => r.id)) }] };
        const lim = +(/LIMIT (\d+)/.exec(sql) || [])[1];
        const since = params[1].getTime();
        return { rows: rows.filter(r => params[0].includes(r.task_id) && r.at.getTime() >= since)
            .sort((a, b) => b.id - a.id).slice(0, lim).sort((a, b) => a.id - b.id) };
    } });
    const seed = fillers => {
        const cards = Object.values(social.CARDS);
        const rows = [
            { id: 1, task_id: 950, actor: 'muse-1', at: new Date(at('10:03')), note: '【接力 10:00 muse-1】Threads 0｜IG 0｜海巡 0｜交給下一棒：無' },
            { id: 2, task_id: 971, actor: 'muse-1', at: new Date(at('10:04')), note: '【muse-1 12/31 IG 海巡第 1/3 則｜已送】\n2026-12-31 09:59（台北）送出' },
        ];
        for (let i = 0; i < fillers; i++) rows.push({ id: 100 + i, task_id: cards[i % cards.length], actor: 'muse-1', at: new Date(at('11:00') + i * 1000), note: '一般留言 ' + i });
        return rows;
    };
    test('7 張卡合計超過 600 則不漏讀較舊登記', async () => {
        expect(Object.values(social.CARDS)).toHaveLength(7);
        expect(social.rowsMaxFor(7)).toBe(4200);
        const { body } = await social.load(poolOf(seed(650)), at('18:00'));
        expect(body.relay.batons).toHaveLength(1);
        expect(body.relay.batons[0].done.IG.patrol).toBe(1);
        expect(body.readWarning).toBeNull();
    });
    test('超過放大後上限記 readWarning，不靜默少算', async () => {
        const { body } = await social.load(poolOf(seed(4300)), at('18:00'));
        expect(body.readWarning).toMatchObject({ truncated: true, limit: 4200, cards: 7 });
        expect(body.readWarning.message).toContain('合計可能偏少');
    });
});
