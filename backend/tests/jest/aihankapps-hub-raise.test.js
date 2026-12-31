// 2026-12-31：Hank 回過的警示，同一個代號改成新問題再發，頁面放在「已確認」，他看不到，發的人卻收到成功。資料都是編的。
const path = require('path');
const noteScript = require('../../scripts/aihankapps-hub-note');
const inbox = require('../../aihankapps-hub-inbox');
const triage = require(path.resolve(__dirname, '../../../tools/aihankapps-hub/triage'));

const APPS = new Set(['alpha']);
const ASK = '請選：A 先搬／B 先不搬', NEW_ASK = '請選：A 今晚換／B 明天換';

// 記憶體裡的兩張表，照正式的寫法讀寫
function hub() {
    const notes = new Map(), acks = new Map();
    let writes = 0;
    const query = async (sql, v = []) => {
        if (/INSERT INTO aihankapps_hub_notes/.test(sql)) {
            writes += 1;
            const [ref, app, state, title, note, ask, standalone, by, entry] = v, old = notes.get(ref);
            const row = { ref, app_id: app || (old && old.app_id) || null, state, title: title || (old && old.title) || null, note, ask, standalone, by_who: by, updated_at: new Date(), created_at: new Date(), history: [...((old && old.history) || []), JSON.parse(entry)] };
            notes.set(ref, row);
            return { rows: [row] };
        }
        if (/INSERT INTO aihankapps_hub_acks/.test(sql)) {
            const [ref, title, plan, ask] = v;
            acks.set(ref, { ref, title, plan, ask, acked_at: new Date(), plan_at: plan ? new Date() : null });
            return { rows: [acks.get(ref)] };
        }
        if (/FROM aihankapps_hub_notes WHERE ref = \$1/.test(sql)) return { rows: notes.has(v[0]) ? [notes.get(v[0])] : [] };
        if (/FROM aihankapps_hub_acks WHERE ref = \$1/.test(sql)) { const k = acks.get(v[0]); return { rows: k && (!v[1] || k.acked_at >= v[1]) ? [k] : [] }; }
        if (/FROM aihankapps_hub_notes WHERE state <> 'done'/.test(sql)) return { rows: [...notes.values()].filter(n => n.state !== 'done' && /^human-.+-v/.test(n.ref)) };
        return { rows: [] };
    };
    const pool = { query };
    const run = request => noteScript.run(pool, request, { appIds: APPS });
    return { notes, acks, writes: () => writes, run, answer: (ref, plan, title) => inbox.setAck(pool, { ref, title, ...(plan ? { plan } : {}) }),
        raise: (slug, title, ask, note = '說明', more = {}) => run({ action: 'raise', ref: 'human-' + slug, state: 'human', title, ask, note, by: 'alert-schedule', ...more }) };
}

describe('Hank 回過的代號，不能拿來問新問題', () => {
    test('問題改了：不寫入，回他當時的回答；換新代號就看得到', async () => {
        const h = hub();
        expect(await h.raise('move-host', '要不要搬', ASK)).toMatchObject({ waiting: true });
        await h.answer('human-move-host', 'A 先搬', '需要你處理：要不要搬');
        const before = h.writes();
        await expect(h.raise('move-host', '幾點換', NEW_ASK)).rejects.toMatchObject({ code: 'ALREADY_ANSWERED', detail: '已回過：A 先搬；問新問題請換新代號' });
        expect(h.writes()).toBe(before);
        expect(h.notes.get('human-move-host').ask).toBe(ASK);
        expect(await h.raise('move-host-time', '幾點換', NEW_ASK)).toMatchObject({ waiting: true });
    });
    test('只改標題、或他只按確認沒寫字，一樣不能換題目', async () => {
        const h = hub();
        await h.raise('a1', '要不要搬', ASK); await h.answer('human-a1', 'A', '需要你處理：要不要搬');
        await expect(h.raise('a1', '改問別的主機', ASK)).rejects.toMatchObject({ code: 'ALREADY_ANSWERED' });
        await h.raise('a2', '看一下這張圖', '請看圖後告訴我'); await h.answer('human-a2', null, '需要你處理：看一下這張圖');
        await expect(h.raise('a2', '看一下這張圖', NEW_ASK)).rejects.toMatchObject({ code: 'ALREADY_ANSWERED', detail: expect.stringMatching(/按過確認.*換新代號/) });
    });
    test('問題沒變只更新說明、寫「正在處理中」：照舊可以，不算失敗', async () => {
        const h = hub();
        await h.raise('b1', '要不要搬', ASK); await h.answer('human-b1', 'A', '需要你處理：要不要搬');
        expect(await h.raise('b1', '要不要搬', ASK, '已搬 3 個，剩 2 個')).toMatchObject({ waiting: false });
        expect(h.notes.get('human-b1').note).toBe('已搬 3 個，剩 2 個');
        expect(await h.raise('b1', '正在處理中：要不要搬', '不用你做什麼，搬完會結案')).toMatchObject({ waiting: false });
    });
    test('回過又結案的：同樣的問題再發，他也看不到，所以也要退', async () => {
        const h = hub();
        await h.raise('c1', '要不要搬', ASK); await h.answer('human-c1', 'B', '需要你處理：要不要搬');
        await h.run({ action: 'set', ref: 'human-c1', state: 'done', note: '照 B', by: 'x' });
        await expect(h.raise('c1', '要不要搬', ASK)).rejects.toMatchObject({ code: 'ALREADY_ANSWERED', detail: expect.stringMatching(/已回過：B.*結案/) });
    });
    test('先改掉再發也騙不過：比的是他回答時看到的問題', async () => {
        const h = hub();
        await h.raise('d1', '看圖', '請看圖後告訴我'); await h.answer('human-d1', null, '需要你處理：看圖');
        await new Promise(done => setTimeout(done, 5));
        await h.run({ action: 'set', ref: 'human-d1', state: 'auto', title: '看圖', ask: NEW_ASK, note: '圖正在掛上', by: 'x' });
        await expect(h.raise('d1', '看圖', NEW_ASK)).rejects.toMatchObject({ code: 'ALREADY_ANSWERED' });
    });
    test('太久以前的確認頁面已經不算，照舊可以發；還沒回的可以改問題', async () => {
        const h = hub();
        await h.raise('e1', '要不要搬', ASK);
        expect(await h.raise('e1', '幾點換', NEW_ASK)).toMatchObject({ waiting: true });
        await h.answer('human-e1', 'A', '需要你處理：幾點換');
        h.acks.get('human-e1').acked_at = new Date(Date.now() - (inbox.ACK_DAYS + 1) * 86400000);
        expect(await h.raise('e1', '要不要搬', ASK)).toMatchObject({ waiting: true });
    });
});

describe('發完讀回', () => {
    test('該在「要你回的」卻不在：回失敗；本來就不用他回的不算', async () => {
        const h = hub(), real = h.notes.set.bind(h.notes);
        h.notes.set = (ref, row) => real(ref, ref === 'human-f1' ? { ...row, state: 'auto' } : row);
        await expect(h.raise('f1', '要不要搬', ASK)).rejects.toMatchObject({ code: 'RAISE_NOT_LISTED' });
        expect(await h.raise('f2', '主機忙', '不用你處理，Mac 會看')).toMatchObject({ waiting: false });
        expect(await h.raise('f3', '讓你知道：補好了', '補好了三張圖')).toMatchObject({ waiting: false });
    });
    test('只檢查：不寫入', async () => {
        const h = hub();
        expect(await h.raise('g1', '要不要搬', ASK, '說明', { check: true })).toEqual({ ref: 'human-g1', ok: true });
        expect(h.writes()).toBe(0);
    });
});

describe('自動監看（--recur）', () => {
    test('上次的他確認過：這次自己換 -v2，他看得到；還沒確認的更新同一則；結案一起結', async () => {
        const h = hub(), again = note => h.raise('spend-burst', '用量暴增', '請看是哪一個服務', note, { recur: true });
        expect((await again('第一次')).saved.ref).toBe('human-spend-burst');
        expect((await again('還在')).saved.ref).toBe('human-spend-burst');
        await h.answer('human-spend-burst', null, '需要你處理：用量暴增');
        expect((await again('他看過了，還沒好')).saved.ref).toBe('human-spend-burst');
        await h.run({ action: 'resolve', ref: 'human-spend-burst', state: 'done', note: '恢復了', by: 'x' });
        expect(await again('又發生')).toMatchObject({ waiting: true, saved: { ref: 'human-spend-burst-v2' } });
        expect((await again('還在')).saved.ref).toBe('human-spend-burst-v2');
        await h.raise('spend-burst-view-v2', '別的事', ASK);
        const closed = await h.run({ action: 'resolve', ref: 'human-spend-burst', state: 'done', note: '恢復了', by: 'x' });
        expect(closed.also).toEqual(['human-spend-burst-v2']);
        expect(h.notes.get('human-spend-burst-v2').state).toBe('done');
        expect(h.notes.get('human-spend-burst-view-v2').state).toBe('human');
    });
});

describe('不該擋的', () => {
    test('不用他處理的監看警示：以前確認過也照發，不然停機沒人知道', async () => {
        const h = hub();
        await h.raise('vps-down', '主機連不上', '不用你處理，Mac 會看。'); await h.answer('human-vps-down', null, 'Mac 處理中：主機連不上');
        await h.run({ action: 'set', ref: 'human-vps-down', state: 'done', note: '好了', by: 'x' });
        expect(await h.raise('vps-down', '主機連不上（第二次）', '不用你處理，Mac 會看。')).toMatchObject({ saved: { ref: 'human-vps-down' }, waiting: false });
        expect(h.notes.get('human-vps-down').state).toBe('human');
    });
    test('只有數字變了：自動監看更新同一則，不再叫他一次；一般發的照樣要換代號', async () => {
        const h = hub(), full = (pct, more) => h.raise('disk-low', `硬碟用了 ${pct}%`, '請看要不要加大', `${pct}%`, more);
        await full(91, { recur: true }); await h.answer('human-disk-low', null, '需要你處理：硬碟用了 91%');
        expect((await full(92, { recur: true })).saved.ref).toBe('human-disk-low');
        await expect(full(93)).rejects.toMatchObject({ code: 'ALREADY_ANSWERED' });
    });
});

describe('triage.js', () => {
    const fake = answer => { const calls = []; return { calls, run: (_t, script) => {
        const args = JSON.parse(script.match(/spawnSync\(process\.execPath, (\[[^\]]*\])/)[1]), request = JSON.parse(Buffer.from(args[1], 'base64').toString('utf8'));
        calls.push(request); const value = answer(request); return { value, exitCode: value.success ? 0 : 1, detail: null }; } }; };
    const argv = ['raise', 'x-1', '--title', 't', '--ask', ASK, '--note', 'n'];
    test('被退的時候把他的回答帶回來，不會當成功', async () => {
        const f = fake(() => ({ success: false, error: 'ALREADY_ANSWERED', detail: '已回過：A；問新問題請換新代號' }));
        await expect(triage.main(argv, f)).rejects.toMatchObject({ code: 'ALREADY_ANSWERED', detail: '已回過：A；問新問題請換新代號' });
        await expect(triage.main(['note', 'human-x-1', '--state', 'human', '--title', 't', '--ask', ASK, '--note', 'n'], f)).rejects.toMatchObject({ code: 'ALREADY_ANSWERED' });
        expect(f.calls.map(c => c.action)).toEqual(['raise', 'raise']);
    });
    test('伺服器還沒換版：照舊發得出去，並標明沒有檢查；別的錯不重送', async () => {
        const old = fake(r => (r.action === 'set' ? { success: true, saved: { ref: r.ref } } : { success: false, error: 'NOTE_ACTION' }));
        expect(await triage.main([...argv, '--recur'], old)).toMatchObject({ saved: { ref: 'human-x-1' }, unchecked: true });
        expect(await triage.main([...argv, '--check'], old)).toMatchObject({ ok: true, unchecked: true });
        expect(await triage.main(['resolve', 'human-x-1', '--note', 'ok', '--recur'], old)).toMatchObject({ saved: { ref: 'human-x-1' } });
        const bad = fake(() => ({ success: false, error: 'NOTE_SENSITIVE' }));
        await expect(triage.main(argv, bad)).rejects.toMatchObject({ code: 'NOTE_SENSITIVE' });
        expect(bad.calls).toHaveLength(1);
    });
});
