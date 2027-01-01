'use strict';

// 看板卡 1570：排好時間在等／真的卡住分開，轉卡住三項必填，每日數字分兩種再分等誰。
const fs = require('fs');
const path = require('path');
const blocked = require('../../aihankapps-hub-blocked');
const review = require('../../aihankapps-hub-desk-review');
const tasks = require('../../aihankapps-hub-tasks');

const NOW = Date.parse('2027-01-01T18:00:00+08:00');
const card = (note, extra = {}) => ({ status: 'blocked', routine: false, blockedReason: note, waitingOn: null, ...extra });

describe('看板卡 1570 卡住分兩種', () => {
    test('三項齊全才過，少一項寫缺哪一項', () => {
        expect(blocked.parse('等誰：Mac；等什麼：錄完音；再看：01/03 09:00', { now: NOW }).missing).toEqual([]);
        expect(blocked.parse('等 Mac 錄音', { now: NOW }).missing).toEqual(['哪天幾點再看']);
        expect(blocked.parse('01/03 09:00 再看', { now: NOW }).missing).toEqual(['等誰', '等什麼']);
        expect(blocked.parse('等誰：Mac；再看：01/03 09:00', { now: NOW }).missing).toEqual(['等什麼']);
        expect(blocked.parse('x', { now: NOW }).missing).toEqual(['等誰', '等什麼', '哪天幾點再看']);
        // waitingOn 算等誰；等哪張卡也要附再看時間，不然那張不存在就永遠排好時間在等
        expect(blocked.parse('等錄音，01/03 09:00 再看', { waitingOn: 'mac', now: NOW }).missing).toEqual([]);
        expect(blocked.parse('等看板卡 1423 合併', { now: NOW }).missing).toEqual(['哪天幾點再看']);
        expect(blocked.parse('等看板卡 999999 合併', { now: NOW }).missing).toEqual(['哪天幾點再看']);
        expect(blocked.parse('等看板卡 1423 合併，01/03 09:00 再看', { now: NOW }).missing).toEqual([]);
    });

    test('再看日期只認再看那一段，寫錯不收', () => {
        const at = note => blocked.parse(note, { now: NOW }).recheckAt;
        // 等什麼裡的舊日期不算，認再看那段
        expect(at('等誰：Mac；等什麼：12/31 已送的 PR 合併；再看：01/03 09:00'))
            .toBe(Date.parse('2027-01-03T09:00:00+08:00'));
        expect(at('12/31 已送，01/03 09:00 再看')).toBe(Date.parse('2027-01-03T09:00:00+08:00'));
        // 不合法的日期時刻當沒寫，不進位、不退成今天
        for (const bad of ['再看：02/31 09:00', '再看：01/03 25:99', '再看：13/40 09:00', '再看：2027-02-31 09:00'])
            expect(blocked.parse('等誰：Mac；等什麼：錄音；' + bad, { now: NOW }).missing).toEqual(['哪天幾點再看']);
        expect(at('等誰：Mac；等什麼：錄音；再看：明天 09:00')).toBe(Date.parse('2027-01-02T09:00:00+08:00'));
    });

    test('還沒到是排好時間在等，到期沒動自動變真的卡住', () => {
        expect(blocked.classify(card('等 Mac 錄音，01/03 09:00 再看'), NOW).kind).toBe('scheduled');
        expect(blocked.classify(card('等 Mac 錄音，12/31 09:00 再看'), NOW).kind).toBe('stuck');
        expect(blocked.classify(card('等 22:00 排程'), NOW).kind).toBe('scheduled');
        expect(blocked.classify(card('等 09:00 排程'), NOW).kind).toBe('stuck');
        expect(blocked.classify(card('緩辦，01/02 09:00 再看'), NOW)).toMatchObject({ kind: 'scheduled', who: 'hank' });
        expect(blocked.classify(card('等商店審查，01/05 09:00 再看'), NOW)).toMatchObject({ kind: 'scheduled', who: 'external' });
        expect(blocked.classify(card('等 muse-5 核對，01/02 09:00 再看'), NOW)).toMatchObject({ kind: 'scheduled', who: 'muse', whoName: 'muse-5' });
        // 等的那張卡結案了、或根本不存在，就不再是排好時間在等；例行卡兩種都不算
        expect(blocked.classify(card('等看板卡 1423 合併'), NOW, new Set([1423])).kind).toBe('stuck');
        expect(blocked.classify(card('等看板卡 1423 合併'), NOW, new Set(), new Set([1423])).kind).toBe('scheduled');
        expect(blocked.classify(card('等看板卡 999999 合併'), NOW, new Set(), new Set([1423])).kind).toBe('stuck');
        // 再看時間還沒到，就算等的那張卡已結案仍是排好時間在等；到期就變真的卡住
        expect(blocked.classify(card('等看板卡 1423 合併，01/03 09:00 再看'), NOW, new Set([1423])).kind).toBe('scheduled');
        expect(blocked.classify(card('等 Mac 錄音，01/03 09:00 再看', { routine: true }), NOW)).toBeNull();
        expect(blocked.classify({ status: 'claimed', blockedReason: '等 Mac' }, NOW)).toBeNull();
    });

    test('兩種數字分開，再分等誰', () => {
        const list = [
            { id: 1, ...card('等 Mac 錄音，01/03 09:00 再看') },
            { id: 2, ...card('等 Hank 選版，01/03 09:00 再看') },
            { id: 3, ...card('等 Mac 錄音，12/31 09:00 再看') },
            { id: 4, ...card('舊卡沒寫') },
            { id: 5, status: 'accepted' },
        ];
        expect(blocked.summarize(list, NOW)).toEqual({
            scheduled: { count: 2, byWho: { mac: 1, hank: 1, muse: 0, external: 0, unknown: 0 } },
            stuck: { count: 2, byWho: { mac: 1, hank: 0, muse: 0, external: 0, unknown: 1 } },
        });
    });

    test('轉卡住少一項被退回，訊息寫缺哪一項並給範例', () => {
        const task = { id: 1570, kind: 'ops', status: 'claimed', claimed_by: 'muse-24', coder: null, reviewer: 'muse-32' };
        let error;
        try {
            tasks.decideTransition(task, 'muse-24', { to: 'blocked', note: '等 Mac 錄音', waitingOn: 'mac' });
        } catch (e) { error = e; }
        expect(error.code).toBe('TASK_TRANSITION');
        expect(error.detail).toMatchObject({ reason: 'missing_fields', missingFields: ['哪天幾點再看'] });
        expect(error.detail.hint).toContain('缺：哪天幾點再看');
        expect(error.detail.example.note).toContain('等誰：');
        const ok = tasks.decideTransition(task, 'muse-24',
            { to: 'blocked', note: '等誰：Mac；等什麼：錄完音；再看：01/03 09:00', waitingOn: 'mac' });
        expect(ok.next.status).toBe('blocked');
    });

    test('present 帶分類欄位，畫面只用 blockedKind', () => {
        const row = { id: 9, title: 't', requirements: '', acceptance: '', kind: 'ops', status: 'blocked',
            claimed_by: 'muse-24', coder: null, reviewer: null, pr_urls: [], blocked_from: 'claimed',
            blocked_by: 'muse-24', waiting_on: 'mac', routine: false,
            blocked_reason: '等 Mac 錄音，01/03 09:00 再看', created_at: new Date(NOW), updated_at: new Date(NOW) };
        expect(tasks.present(row, NOW)).toMatchObject({ blockedKind: 'scheduled', blockedWho: 'mac',
            blockedWhoName: 'Mac', blockedRecheckAt: Date.parse('2027-01-03T09:00:00+08:00') });
        expect(tasks.present({ ...row, blocked_reason: '等 Mac 錄音，12/31 09:00 再看' }, NOW).blockedKind).toBe('stuck');
        // 單卡（detail 帶集合）與清單同判定：等的那張卡已結案或不存在＝真的卡住
        const waiting = { ...row, blocked_reason: '等看板卡 1423 合併' };
        expect(tasks.present(waiting, NOW, null, null, { done: new Set([1423]), known: new Set([1423]) }).blockedKind).toBe('stuck');
        expect(tasks.present(waiting, NOW, null, null, { done: new Set(), known: new Set() }).blockedKind).toBe('stuck');
        expect(tasks.present(waiting, NOW, null, null, { done: new Set(), known: new Set([1423]) }).blockedKind).toBe('scheduled');
        const app = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-app.js'), 'utf8');
        const board = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-tasks.js'), 'utf8');
        for (const text of [app, board]) {
            expect(text).toContain('真的卡住');
            expect(text).toContain('排好時間在等');
            expect(text).toContain('blockedKind');
            expect(text).not.toContain('TIME_WAIT_RE');
        }
        // 每日數字有畫面消費處：總覽今日卡住數字讀 blockedSplit，走一般席位可讀的新讀取，
        // 不再讀只有總指揮／副指揮能看的 /desk/stats（驗的人會回 403 顯示讀不到）
        expect(app).toContain('今日卡住數字');
        expect(app).toContain('blockedSplit');
        expect(app).toContain('/desk/blocked-daily');
        expect(app).not.toContain('/desk/stats');
    });

    test('每日數字分兩種再分等誰，舊的卡住中位數算法不變', () => {
        const day = Date.parse('2027-01-01T00:00:00+08:00'), H = 3600000;
        const ev = (taskId, from, to, at, note) => ({ id: taskId * 10 + at / H, taskId, actor: 'muse-5', from, to, at, note });
        const events = [
            // 排好時間在等：01/03 再看，01/01 就解開
            ev(1, 'claimed', 'blocked', day + 1 * H, '等 Mac 錄音，01/03 09:00 再看'),
            ev(1, 'blocked', 'claimed', day + 3 * H, null),
            // 到期還沒解開：12/31 09:00 再看，01/01 05:00 解開，真的卡住從再看時間起算
            ev(2, 'claimed', 'blocked', day - 20 * H, '等 Hank 選版，12/31 09:00 再看'),
            ev(2, 'blocked', 'claimed', day + 5 * H, null),
            // 沒寫再看時間：整段真的卡住，還沒解開
            ev(3, 'claimed', 'blocked', day + 2 * H, '等 muse-5 核對'),
        ];
        const s = review.stats(events, [], day, day + 24 * H);
        expect(s.blocked.count).toBe(2);
        expect(s.blockedSplit.scheduled).toMatchObject({ count: 2, still: 0 });
        expect(s.blockedSplit.scheduled.byWho).toMatchObject({ mac: 1, hank: 1 });
        expect(s.blockedSplit.stuck).toMatchObject({ count: 1, still: 1 });
        // byWho 只算已解開的段（合計＝count），還卡著的另放 stillByWho
        expect(s.blockedSplit.stuck.byWho).toEqual({ mac: 0, hank: 1, muse: 0, external: 0, unknown: 0 });
        expect(s.blockedSplit.stuck.stillByWho).toMatchObject({ muse: 1 });
        expect(Object.values(s.blockedSplit.scheduled.byWho).reduce((a, b) => a + b, 0)).toBe(s.blockedSplit.scheduled.count);
        // 真的卡住那段：12/31 09:00 → 01/01 05:00 = 20 小時
        expect(s.blockedSplit.stuck.medianMin).toBe(1200);
        // 例行卡不進每日卡住數字；只寫 waitingOn 的舊卡等誰照 waitingOn 分，不變 unknown
        const extra = [
            { ...ev(4, 'claimed', 'blocked', day + 1 * H, '等 Mac 錄音，01/03 09:00 再看'), routine: true },
            { ...ev(5, 'claimed', 'blocked', day + 1 * H, '等錄音，01/03 09:00 再看'), waitingOn: 'mac' },
            ev(5, 'blocked', 'claimed', day + 2 * H, null),
        ];
        const s2 = review.stats([...events, ...extra], [], day, day + 24 * H);
        expect(s2.blockedSplit.scheduled.count).toBe(3);
        expect(s2.blockedSplit.scheduled.byWho).toMatchObject({ mac: 2, hank: 1, unknown: 0 });
        expect(s2.blockedSplit.scheduled.still).toBe(0);
    });

    test('每日數字一般席位可讀，只送 blockedSplit，其他 desk 統計不外送', () => {
        const deputy = require('../../aihankapps-hub-deputy');
        const split = { scheduled: { count: 7 }, stuck: { count: 16 } };
        // 負控：等驗收、被擋、決策等其他統計塞進來也不出現在回應
        const out = deputy.blockedDailyOf({ blockedSplit: split, waitingAcceptance: { count: 3 },
            refused: { DESK_FORBIDDEN: 1 }, decisions: { 'muse-11': { accept: 2 } }, from: 1, to: 2 });
        expect(out).toEqual({ blockedSplit: split });
        expect(JSON.stringify(out)).not.toContain('waitingAcceptance');
        expect(deputy.blockedDailyOf(null)).toEqual({ blockedSplit: null });
        expect(deputy.blockedDailyOf({})).toEqual({ blockedSplit: null });
        // 新讀取不經 reader（一般登入席位可讀）；/desk/stats 權限不變
        const src = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub-deputy.js'), 'utf8');
        expect(src).toContain("api.get('/desk/blocked-daily'");
        expect(src).toContain("api.get('/desk/stats', guard(async (req, res) => { reader(req);");
        const dailyRoute = src.slice(src.indexOf("api.get('/desk/blocked-daily'"));
        expect(dailyRoute.slice(0, dailyRoute.indexOf('}));'))).not.toContain('reader(req)');
    });
});
