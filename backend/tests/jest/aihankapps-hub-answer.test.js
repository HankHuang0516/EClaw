// 2026-12-29：Hank 在警示只回「B」，轉給值班的只有這個字母，值班把「全部留著」猜成「其餘停用」。
const { choiceOf, withOptions, NO_MATCH } = require('../../aihankapps-hub-answer');
const inbox = require('../../aihankapps-hub-inbox');
const triage = require('../../../tools/aihankapps-hub/triage');

const ASK = '請選：A 留 2 隻，其餘停用（不刪）／B 全部留著，照原樣每小時跑';
const MANY = '回「1A 2A 3A」這樣就好。1. 幾歲可以用：A 13 歲以上（建議）／B 18 歲以上。2. 有爭議照哪裡的法律：A 台灣（建議）／B 新加坡。';
// 2026-12-31：前面用 1. 2. 3. 列要改什麼，下面才問 A 或 B；條列被當成三個題目，回「A」變成對不上
const LIST = '這版要改：\n1. 標示「有廣告」。\n2. 年齡改成 13 歲以上。\n3. 更新說明：支援 13 種語言。\n請選：\nA 照這版填（建議）：先做測試，送出前再問你。\nB 要改：寫哪一項、怎麼改。';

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
        [LIST, 'A', 'Hank 選 A＝照這版填（建議）：先做測試，送出前再問你'],
        [LIST, 'ｂ', 'Hank 選 B＝要改：寫哪一項、怎麼改'],
        [LIST, 'B，第 2 項不改', 'Hank 選 B＝要改：寫哪一項、怎麼改（後面還有他寫的話，一起看）'],
    ])('%s ← %s', (ask, plan, want) => { expect(choiceOf(ask, plan)).toBe(want); });
    test.each([[ASK, 'C'], [null, 'B'], ['', '1'], [MANY, 'A'], [MANY, '1C'], [MANY, '3A'], ['回「可以」就做', 'A'], [LIST, '1'], [LIST, '2'], [LIST, 'C'], [LIST, '1A'],
        ['1. 顏色：A 紅／B 藍\n2. 大小：\nA 大\nB 小', 'A'], ['1. 顏色：\nA 紅\nB 藍\n2. 大小：\nA 大\nB 小', 'B'], ['1. 甲\n2. 乙\nB 先做\nC 後做', 'B']])('對不出來就說對不上：%s ← %s', (ask, plan) => { expect(choiceOf(ask, plan)).toBe(NO_MATCH); });
    test.each(['全部留著', '可以', '刪', 'Mac去處理', '3 天後再說', ''])('他自己寫的話照原樣，不加解釋：%s', plan => { expect(choiceOf(ASK, plan)).toBeNull(); });
});

// 2026-12-31：題目只寫「請選 A 或 B：…嗎？」，選項寫在下面的說明，回「A」變成對不上
const BARE = '請選 A 或 B：位置聲明照附圖填嗎？', NOTE = '要勾的功能有兩個。\nA（建議）照這樣填，由我送出。\nB 先不要送，你想改內容。';
describe('選項只寫在說明裡', () => {
    test.each([['A', 'Hank 選 A＝照這樣填，由我送出'], ['ｂ', 'Hank 選 B＝先不要送，你想改內容'], ['C', NO_MATCH], ['可以', null]])('回 %s', (plan, want) => { expect(choiceOf(withOptions(BARE, NOTE), plan)).toBe(want); });
    test.each([
        ['題目自己有選項，不看說明', ASK, NOTE], ['好幾題的不補', MANY, NOTE],
        ['說明有兩組', BARE, 'A 紅\nB 藍\n另外：\nA 大\nB 小'], ['只有一個', BARE, 'A 照這樣填'], ['從 B 開始', BARE, 'B 甲\nC 乙'], ['別處還有選項', BARE, '上次問的是 A 紅／B 藍。\nA 大\nB 小'],
        ['A 那行又提到 B，會讀錯', BARE, 'A 用 B 方案\nB 都不要'], ['沒有說明', BARE, null], ['說明沒選項', BARE, '圖正在掛上。'],
    ])('%s', (_, ask, note) => { expect(withOptions(ask, note)).toBe(ask); });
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
        // 選項寫在說明裡：跟問題一起存；已結案的用當時那一則的說明，不用結案說明
        const full = withOptions(BARE, NOTE), noted = pool({ state: 'human', ask: BARE, note: NOTE, updated_at: new Date(500), history: [{ ask: BARE, note: '圖正在掛上。' }] });
        await inbox.setAck(noted, { ref: 'human-x', title: 't', plan: 'A' });
        expect(noted.saved[0][3]).toBe(full);
        const late = pool({ state: 'done', ask: null, note: '處理好了\nA 別的\nB 事情', updated_at: new Date(500), history: [{ ask: BARE, note: NOTE, state: 'human' }, { state: 'done' }] });
        await inbox.setAck(late, { ref: 'human-x', title: 't', plan: 'A' });
        expect(late.saved[0][3]).toBe(full);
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
