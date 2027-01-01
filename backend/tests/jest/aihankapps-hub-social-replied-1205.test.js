/**
 * 看板卡 1205：【有人回】寫了「已回「原文」」卻漏寫幾點，不可以一直顯示在等我們；
 * 但只有「附了我們回的原文」而且「登記比對方留言晚」才算。全部虛構句子與代號。
 */
/* global describe, test, expect */
'use strict';
const social = require('../../aihankapps-hub-social');
const at = hm => Date.parse(`2027-01-01T${hm}:00+08:00`);
const NOW = at('09:32');
let nextId = 0;
const note = (when, text) => ({ id: ++nextId, card: 950, actor: 'muse-1', note: text, at: at(when) });
const read = (...events) => social.read(events, NOW);

describe('#1205 已回沒寫時間', () => {
    test('有原文、沒時間：用登記時間當回覆時間，不再顯示在等，也算進今天的回覆', () => {
        for (const when of ['11 小時前回', '40 分鐘前回', '2 天前回', '08:30 回', '約21:45 回']) {
            const r = read(note('08:49', `【有人回】IG 留言｜假代號一｜${when}「假的謝謝」｜已回「假的不客氣」並點愛心｜回覆 https://example.com/r/1`));
            expect([when, r.waiting]).toEqual([when, []]);
            expect(r.today.replied.IG.n).toBe(1);
        }
    });
    test('沒有我們回的原文：照舊算還在等', () => {
        for (const tail of ['已回', '已回並點愛心', '已回「」', '已回「 」', '已回「假的謝謝」', '已回｜回覆 https://example.com/r/1']) {
            const r = read(note('08:49', `【有人回】IG 留言｜假代號一｜11 小時前回「假的謝謝」｜${tail}`));
            expect([tail, r.waiting.length]).toEqual([tail, 1]);
        }
    });
    test('登記沒有比對方留言晚、或對方時間讀不出來：照舊算還在等', () => {
        for (const when of ['08:52 回', '1/1 09:20 回', '08:49 回', '剛剛回', '剛剛回「假的約 08:30 見」']) {
            const r = read(note('08:49', `【有人回】IG 留言｜假代號一｜${when}「假的謝謝」｜已回「假的不客氣」`));
            expect([when, r.waiting.length]).toEqual([when, 1]);
        }
    });
    test('回過之後他又留言：重新在等，對話裡我們那句標「約」；後來補了時間就用補的、不重複', () => {
        const first = note('08:49', '【有人回】IG 留言｜假代號一｜08:30 回「假的謝謝」｜已回「假的不客氣」');
        const again = note('09:10', '【有人回】IG 留言｜假代號一｜09:05 回「假的又一句」');
        const w = read(first, again).waiting;
        expect(w).toHaveLength(1);
        expect(w[0].since).toBe(at('09:05'));
        expect(w[0].talk.filter(t => t.side === 'us')).toEqual([{ side: 'us', at: at('08:49'), text: '假的不客氣', approx: true }]);
        const fixed = note('08:55', '【有人回】IG 留言｜假代號一｜08:30 回「假的謝謝」｜已回 08:47「假的不客氣」');
        expect(read(first, fixed, again).waiting[0].talk.filter(t => t.side === 'us')).toEqual([{ side: 'us', at: at('08:47'), text: '假的不客氣' }]);
    });
    test('寫了時間的照舊，不標「約」', () => {
        const w = read(note('08:49', '【有人回】IG 留言｜假代號一｜08:30 回「假的謝謝」｜已回 08:47「假的不客氣」'), note('09:10', '【有人回】IG 留言｜假代號一｜09:05 回「假的又一句」')).waiting;
        expect(w[0].talk.some(t => t.approx)).toBe(false);
    });
});
