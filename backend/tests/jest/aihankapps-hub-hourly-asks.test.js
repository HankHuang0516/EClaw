/* global describe, test, expect, jest, beforeEach, afterEach */
'use strict';
// 每小時回報「要問 Hank」：每一題都要是警示頁上他還沒回答的。題型照 2026-12-29 退回的那份回報，內容是假的。
const asks = require('../../aihankapps-hub-hourly-asks');

const NOW = Date.parse('2026-12-29T11:29:00Z');
const t = clock => new Date('2026-12-29T' + clock + ':00+08:00');
const TODAY = [
    { ref: 'human-poster-review-1229', state: 'done', title: '海報 B、C 要不要用', note: 'B、C 換進下一檔活動', updated_at: t('17:37'), plan: 'A 下一檔活動再用', plan_at: t('17:34') },
    { ref: 'human-tool-301-submit', state: 'human', title: '正在處理中｜乙工具新版 3.0.1 可以送審嗎？', note: '正在處理中（你 16:10 在對話回「可以送審」。正在補測）', updated_at: t('16:10'), plan: null, plan_at: null },
    { ref: 'human-settings-tabs-1229', state: 'done', title: '需要你處理：設定頁上面的三個頁籤要不要拿掉（不急）', note: '三個頁籤照舊留著，不動、不再問。', updated_at: t('11:20'), plan: 'B', plan_at: t('11:18') },
    { ref: 'human-game-board-1229', state: 'human', title: '需要你決定：甲遊戲新版要不要先不放排行榜', note: '測試前查到一件先前不知道的事', updated_at: t('19:14'), plan: null, plan_at: null },
    { ref: 'human-game-release-1229', state: 'done', title: '甲遊戲換新網址的新版，要不要開放給所有人？', note: '測過後開放給所有人', updated_at: t('19:07'), plan: 'A', plan_at: t('19:04') },
];
const ASK = '①海報B、C可以用嗎（A可以用／B要改，建議A）；②甲遊戲新版要不要先不放排行榜（警示頁有選項）；③乙工具新版3.0.1送審警示請看；④設定頁三頁籤要不要拿掉（不急）；⑤2張舊圖保留還是移除（A保留／B移除，建議A）。';
const report = ask => '【每小時回報】｜在職總指揮：muse-11\nHank交代事項：\n- 每日回歸自動開卡已上線。\n要問Hank：' + ask;

function pool(alerts = TODAY, decisions = []) {
    const seen = new Map();
    return { seen, query: async (sql, args = []) => {
        if (sql.startsWith('SELECT n.ref')) return { rows: alerts };
        if (sql.includes('FROM aihankapps_hub_decisions')) return { rows: decisions.filter(d => args[0].includes(d.id)) };
        if (sql.startsWith('SELECT refused_at')) return { rows: seen.has(args[0]) ? [seen.get(args[0])] : [] };
        if (sql.startsWith('INSERT INTO')) { seen.set(args[0], { refused_at: args[2], passed_at: null }); return { rows: [] }; }
        if (sql.startsWith('UPDATE')) { seen.get(args[0]).passed_at = args[1]; return { rows: [] }; }
        throw new Error('unmocked SQL: ' + sql);
    } };
}
const run = (ask, db = pool(), now = NOW) => asks.check(db, 'muse-11', report(ask), now);

describe('每小時回報：要問 Hank 的題目', () => {
    let warn;
    beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
    afterEach(() => warn.mockRestore());

    test('5 題都沒寫代號，退回並說每一題是哪則、他回了什麼', async () => {
        const { detail } = await run(ASK);
        expect(detail).toMatchObject({ field: 'body', reason: 'hourly_asks' });
        expect(detail.questions.map(q => [q.reason, q.alert || null, q.answer || null])).toEqual([
            ['missing_alert', 'human-poster-review-1229', 'A 下一檔活動再用'],
            ['missing_alert', 'human-game-board-1229', null],
            ['missing_alert', 'human-tool-301-submit', null],
            ['missing_alert', 'human-settings-tabs-1229', 'B'],
            ['missing_alert', null, null],
        ]);
        expect(detail.questions[4].say).toContain('先用 alert.raise 開警示');
        expect(detail.openAlerts).toEqual([{ alert: 'human-game-board-1229', title: '需要你決定：甲遊戲新版要不要先不放排行榜' }]);
        expect(detail.hint).toContain('他已經回「A 下一檔活動再用」');
    });
    test('寫了代號但他答過、已結案或已在處理：每次都退，同一份再送也不放行', async () => {
        const db = pool(), ask = '①海報可以用嗎（human-poster-review-1229）；②乙工具送審（human-tool-301-submit）；③甲遊戲排行榜（human-game-board-1229）';
        for (let i = 0; i < 2; i++) {
            const { detail } = await run(ask, db);
            expect(detail.questions.map(q => q.reason)).toEqual(['answered', 'in_progress']);
            expect(detail.questions[0].answer).toBe('A 下一檔活動再用');
        }
    });
    test('每題都有還開著的代號就照過；沒有題目寫「無」照過', async () => {
        expect(await run('\n- 甲遊戲新版要不要先不放排行榜？human-game-board-1229')).toBeNull();
        for (const none of ['無', '無。', '目前沒有', '沒有問題']) expect(await run(none)).toBeNull();
    });
    test('他回答之後警示又改問新的：現在這題他還沒回，照過', async () => {
        const again = [{ ...TODAY[0], state: 'human', updated_at: t('18:00') }];
        expect(await run('海報 human-poster-review-1229', pool(again))).toBeNull();
        const same = [{ ...TODAY[0], state: 'human', updated_at: t('17:00') }];
        expect((await run('海報 human-poster-review-1229', pool(same))).detail.questions[0].reason).toBe('answered');
    });
    test('沒代號或查無代號：先退一次，30 分鐘內同一份放行並留紀錄；過了或下一小時再送又會退', async () => {
        const db = pool(), ask = '要不要換字型？human-no-such-alert';
        expect((await run(ask, db)).detail.questions[0].reason).toBe('unknown_alert');
        const second = await run(ask, db, NOW + 60000);
        expect(second.note).toMatchObject({ reason: 'passed_without_alert', questions: [{ reason: 'unknown_alert' }] });
        expect(warn).toHaveBeenCalled();
        expect((await run(ask, db, NOW + 3600000)).detail.reason).toBe('hourly_asks');
        expect((await run(ask, db, NOW + 3600000 + 31 * 60000)).detail.reason).toBe('hourly_asks');
    });
    test('待裁決 decision-N 也算代號；交給 Mac 的急件不能拿來問他', async () => {
        const decisions = [{ id: 7, title: '題目', status: 'open', kind: 'decision', answer: null }, { id: 8, title: '題目', status: 'decided', kind: 'decision', answer: '選 B' }];
        expect(await run('題目 decision-7', pool(TODAY, decisions))).toBeNull();
        expect((await run('題目 decision-8', pool(TODAY, decisions))).detail.questions[0]).toMatchObject({ reason: 'answered', answer: '選 B' });
        const mac = [{ ref: 'human-commander-escalate-7304', state: 'human', title: '有關：看板', note: 'x', updated_at: t('19:00'), plan: null }];
        expect((await run('看板 human-commander-escalate-7304', pool(mac))).detail.questions[0].reason).toBe('for_mac');
    });
    test('讀不到警示就放行，回報不能卡死', async () => {
        const broken = { query: async () => { throw new Error('down'); } };
        expect(await run(ASK, broken)).toEqual({ note: { reason: 'alerts_unreadable' } });
    });
});
