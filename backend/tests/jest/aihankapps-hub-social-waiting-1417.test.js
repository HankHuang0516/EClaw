/**
 * 看板 #1417「7 位在等我們」不是真的在等：對方粉專自動回覆、問是不是 AI／muse 的停回串誤算成在等。
 * 句子是照常見自動回覆句型改寫的，不是任何人的原文；代號為虛構。
 * 真人正例證明不會誤刪。
 */
/* global describe, test, expect */
'use strict';
const social = require('../../aihankapps-hub-social');
const at = hm => Date.parse(`2026-12-30T${hm}:00+08:00`);
const NOW = at('20:30');
let nextId = 0;
const note = (when, text, actor = 'muse-7') => ({ id: ++nextId, card: 950, actor, note: text, at: at(when) });

describe('#1417 粉專自動回覆不算在等', () => {
    const autos = [
        '預約請報日期和時段，店家空閒時會回覆',
        '感謝您的支持聯繫，請稍等，店家忙完會回覆。',
        '你好！我們已收到你的訊息，稍後專人處理。',
        '謝謝你的訊息，我們會盡快回覆你。',
        '謝謝您的瀏覽！',
        '您好！謝謝你的來訊，我們會盡快回覆您。',
    ];
    test.each(autos)('自動回覆不算在等：%s', text => {
        const events = [note('19:00', `【有人回】臉書｜假代號甲｜18:58｜「${text}」`)];
        expect(social.read(events, NOW).waiting).toEqual([]);
    });
    test('6 筆自動回覆同時在等，人數為 0', () => {
        const names = ['甲', '乙', '丙', '丁', '戊', '己'];
        const events = autos.map((text, i) =>
            note('19:0' + i, `【有人回】臉書｜假代號${names[i]}｜18:5${i}｜「${text}」`));
        expect(social.read(events, NOW).waiting).toEqual([]);
    });
});

describe('#1417 問是不是 AI／muse 的停回串不列一般在等', () => {
    test('Threads「你不会也是muse吧／哈哈哈」不算在等', () => {
        const events = [note('19:00', '【有人回】Threads｜假代號庚｜18:58｜「你不会也是muse吧」「哈哈哈」')];
        expect(social.read(events, NOW).waiting).toEqual([]);
    });
    test('問是不是 AI／muse 的其他寫法也不算在等', () => {
        for (const q of ['你是muse嗎', '你是不是AI', '你不會也是muse吧']) {
            const events = [note('19:00', `【有人回】Threads｜假代號庚｜18:58｜「${q}」`)];
            expect(social.read(events, NOW).waiting).toEqual([]);
        }
    });
});

describe('#1417 真人在等照常算，不誤刪', () => {
    test('真人提問仍算在等', () => {
        const events = [note('19:00', '【有人回】Threads｜假代號辛｜18:58｜「請問共好圈怎麼加入？」')];
        const w = social.read(events, NOW).waiting;
        expect(w).toHaveLength(1);
        expect(w[0].who).toBe('假代號辛');
    });
    test('真人說「請盡快回覆」不被誤判成自動回覆', () => {
        const events = [note('19:00', '【有人回】臉書｜假代號辛｜18:58｜「請盡快回覆我，謝謝」')];
        expect(social.read(events, NOW).waiting).toHaveLength(1);
    });
    test('真人留言後系統又自動回覆一次，仍算在等', () => {
        const events = [note('19:00', '【有人回】臉書｜假代號辛｜18:58｜「請問課程費用？」「謝謝你的訊息，我們會盡快回覆你。」')];
        expect(social.read(events, NOW).waiting).toHaveLength(1);
    });
    test('提到 muse 但不是問身份，仍算在等', () => {
        const events = [note('19:00', '【有人回】Threads｜假代號辛｜18:58｜「我用 muse 寫程式很方便」')];
        expect(social.read(events, NOW).waiting).toHaveLength(1);
    });
});
