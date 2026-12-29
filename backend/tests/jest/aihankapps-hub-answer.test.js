// 2026-12-29：Hank 在警示只回「B」，轉給值班的只有這個字母，值班把「全部留著」猜成「其餘停用」。
const { choiceOf, NO_MATCH } = require('../../aihankapps-hub-answer');
const inbox = require('../../aihankapps-hub-inbox');
const triage = require('../../../tools/aihankapps-hub/triage');

const ASK = '請選：A 留 2 隻，其餘停用（不刪）／B 全部留著，照原樣每小時跑';
const MANY = '回「1A 2A 3A」這樣就好。1. 幾歲可以用：A 13 歲以上（建議）／B 18 歲以上。2. 有爭議照哪裡的法律：A 台灣（建議）／B 新加坡。';

describe('他回的字母、數字，換成那個選項的原文', () => {
    test.each([
        [ASK, 'B', 'Hank 選 B＝全部留著，照原樣每小時跑'],
        [ASK, 'Ａ', 'Hank 選 A＝留 2 隻，其餘停用（不刪）'],
        [ASK, '選 b。', 'Hank 選 B＝全部留著，照原樣每小時跑'],
        [ASK, 'A 但先不要停 3 號', 'Hank 選 A＝留 2 隻，其餘停用（不刪）（後面還有他寫的話，一起看）'],
        [MANY, '1A 2B', 'Hank 選 1A＝13 歲以上（建議）；2B＝新加坡'],
        [MANY, '１Ａ', 'Hank 選 1A＝13 歲以上（建議）（第 2 題沒回，不要猜，問 Mac）'],
        ['請選：1 照圖改（建議）  2 先不改', '２', 'Hank 選 2＝先不改'],
        ['選 A 或 B。A（建議）：拿掉 12 歲以下，照圖右邊。B：維持現在，全部都勾。', 'A', 'Hank 選 A＝拿掉 12 歲以下，照圖右邊'],
        ['選 A（台灣口音）、B（Vivian，你選過的）還是 C（維持現在的）？選 A 或 B 就讓 Mac 安裝', 'C', 'Hank 選 C＝維持現在的'],
        ['選 A、B 或 C：\nA（建議）另外準備一隻。需要註冊一次。\nB 用現有的。\nC 先不搬。', 'B', 'Hank 選 B＝用現有的'],
    ])('%s ← %s', (ask, plan, want) => { expect(choiceOf(ask, plan)).toBe(want); });
    test.each([[ASK, 'C'], [null, 'B'], ['', '1'], [MANY, 'A'], [MANY, '1C'], [MANY, '3A'], ['回「可以」就做', 'A']])('對不出來就說對不上：%s ← %s', (ask, plan) => { expect(choiceOf(ask, plan)).toBe(NO_MATCH); });
    test.each(['全部留著', '可以', '刪', 'Mac去處理', '3 天後再說', ''])('他自己寫的話照原樣，不加解釋：%s', plan => { expect(choiceOf(ASK, plan)).toBeNull(); });
});

describe('選項原文跟著他的回覆走', () => {
    const pool = note => { const saved = []; return { saved, async query(sql, values) {
        if (/FROM aihankapps_hub_notes WHERE ref/.test(sql)) return { rows: note ? [note] : [] };
        if (/INSERT INTO aihankapps_hub_acks/.test(sql)) { saved.push(values); return { rows: [{ acked_at: new Date(1000), plan_at: new Date(1000) }] }; }
        return { rows: [] }; } }; };
    test('按下確認時把問題存起來；警示剛被結掉（ask 已清空）就用最後一次的，並回報幾點結的', async () => {
        const open = pool({ state: 'human', ask: ASK, note: 'n', updated_at: new Date(500), history: [] });
        expect((await inbox.setAck(open, { ref: 'human-x', title: 't', plan: 'B' })).closed).toBeNull();
        expect(open.saved[0]).toEqual(['human-x', 't', 'B', ASK]);
        const done = pool({ state: 'done', ask: null, note: '處理好了', updated_at: new Date(500), history: [{ ask: ASK, state: 'human' }, { state: 'done' }] });
        expect((await inbox.setAck(done, { ref: 'human-x', title: 't', plan: 'B' })).closed).toEqual({ at: 500, note: '處理好了' });
        expect(done.saved[0][3]).toBe(ASK);
        // 只按確認、沒寫字：不存
        await inbox.setAck(open, { ref: 'human-x', title: 't' });
        expect(open.saved[1][3]).toBeNull();
    });
    test('排程讀到的那一則帶著問題和選項的意思', async () => {
        const answer = { success: true, computedAtTaipei: 'x', alerts: [], acks: [{ id: 'human-x', title: '要留幾隻', plan: 'B', planAt: Date.now(), active: false, answered: false, ask: ASK, choice: choiceOf(ASK, 'B') }] };
        const list = (await triage.main(['pending'], { run: () => ({ value: answer, exitCode: 0 }) })).alerts;
        expect(list[0].ack).toMatchObject({ plan: 'B', ask: ASK, choice: 'Hank 選 B＝全部留著，照原樣每小時跑' });
    });
});
