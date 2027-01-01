/* global describe, test, expect, beforeAll, afterAll, beforeEach */
'use strict';

// 副指揮試行：同一張卡同時只有一位處理、副手不能合併、到期自動恢復、看舊的不能動手、每一步留紀錄。
// The database part needs a real PostgreSQL (locks are the point): HUB_DEPUTY_TEST_DATABASE_URL, a local throwaway database.
// CI: .github/workflows/hub-deputy-postgres-ci.yml. All data here is made up.
const express = require('express');
const request = require('./helpers/local-supertest');
const review = require('../../aihankapps-hub-desk-review');

const M = 60000;
describe('回頭看一張卡（純計算）', () => {
    const ev = (id, at, actor, from, to, note = null) => ({ id, taskId: 1, at: at * M, actor, from, to, note });
    const act = (id, at, actor, action, extra = {}) => ({ id, taskId: 1, at: at * M, actor, role: 'deputy', action, lockId: 1, seenEvent: 1, latestEvent: 1,
        basis: null, reason: '理由', prevId: null, result: 'ok', code: null, detail: null, eventId: null, commandId: null, spentMs: 5 * M, ...extra });
    const kinds = r => r.doubts.map(d => d.kind).sort();

    test('兩個人改派給不同的人＝互相矛盾；改派給同一個人＝重複', () => {
        const flip = [ev(1, 0, 'muse-33', 'open', 'open', '欄位同步 coder: 無→muse-5 reviewer: 無→muse-6'), ev(2, 20, 'muse-34', 'open', 'open', '欄位同步 coder: muse-5→muse-7 reviewer: muse-6→muse-6')];
        expect(kinds(review.timeline(flip, []))).toEqual(['contradiction']);
        const same = [flip[0], ev(2, 5, 'muse-34', 'open', 'open', '欄位同步 coder: 無→muse-5 reviewer: 無→muse-6')];
        expect(kinds(review.timeline(same, []))).toEqual(['twice']);
    });
    test('一位退回、另一位沒有新的交件就結案＝矛盾；中間重新交件就不是', () => {
        const back = ev(1, 0, 'muse-33', 'awaiting_acceptance', 'verifying', '缺截圖');
        // Straight back without work cannot happen on the board, so the pair is told apart by the hand-in between them.
        expect(kinds(review.timeline([back, ev(3, 9, 'muse-34', 'awaiting_acceptance', 'accepted')], []))).toEqual(['contradiction']);
        expect(kinds(review.timeline([back, ev(2, 5, 'muse-6', 'verifying', 'awaiting_acceptance'), ev(3, 9, 'muse-34', 'awaiting_acceptance', 'accepted')], []))).toEqual([]);
    });
    test('標出：用舊資料動手、到期後又動手（中間有別人）、驗收缺證據、同時傳話', () => {
        const actions = [act(1, 0, 'muse-33', 'take'), act(2, 11, 'muse-33', 'expire', { role: 'system' }), act(3, 12, 'muse-34', 'send'), act(4, 13, 'muse-33', 'send', { detail: { unseen: 2 } }),
            act(5, 14, 'muse-11', 'accept', { role: 'commander', detail: { missing: ['卡上沒有附證據'] } })];
        const result = review.timeline([], actions);
        expect(kinds(result)).toEqual(['after_expiry', 'old_view', 'twice', 'weak_accept']);
        expect(result.doubts.find(d => d.kind === 'after_expiry').why).toContain('中間還有別人處理過');
        expect(result.steps.map(s => s.who)).toEqual(['muse-33', '系統', 'muse-34', 'muse-33', 'muse-11']);
    });
    test('數字：等驗收多久、卡住多久、還在等的、誰做了幾件', () => {
        const events = [ev(1, 0, 'muse-5', 'verifying', 'awaiting_acceptance'), ev(2, 30, 'muse-11', 'awaiting_acceptance', 'accepted'),
            { ...ev(3, 10, 'muse-5', 'coding', 'blocked'), taskId: 2 }, { ...ev(4, 100, 'muse-5', 'blocked', 'coding'), taskId: 2 }, { ...ev(5, 110, 'muse-5', 'coding', 'awaiting_acceptance'), taskId: 2 }];
        const s = review.stats(events, [act(1, 1, 'muse-33', 'send', { taskId: 3 }), act(2, 1, 'muse-34', 'accept', { result: 'refused', code: 'DESK_BUSY' })], 0, 200 * M);
        expect(s.waitingAcceptance).toMatchObject({ count: 1, medianMin: 30, stillWaiting: 1 });
        expect(s.blocked).toMatchObject({ count: 1, medianMin: 90 });
        expect(s.decisions).toEqual({ 'muse-11': { accept: 1 }, 'muse-33': { send: 1 } });
        expect(s.refused).toEqual({ DESK_BUSY: 1 });
        expect(s.doneTwice + s.contradictions).toBe(0);
    });
});

describe('每位副手做了幾件', () => {
    const at = (id, m, actor, action, extra = {}) => ({ id, taskId: 1, at: m * M, actor, role: 'deputy', action, result: 'ok', detail: null, spentMs: null, reason: null, ...extra });
    test('0 件寫原因；被擋、跳過、來了沒卡分得出來；夜間的等驗收分開算', () => {
        const T = Date.parse('2026-12-29T00:00:00+08:00') / M;
        const ev = (id, card, m, actor, from, to) => ({ id, taskId: card, at: (T + m) * M, actor, from, to, note: null });
        const events = [ev(1, 1, 600, 'muse-6', 'verifying', 'awaiting_acceptance'), ev(2, 1, 603, 'muse-33', 'awaiting_acceptance', 'accepted'), ev(3, 2, 610, 'muse-6', 'verifying', 'awaiting_acceptance'), ev(4, 2, 614, 'muse-11', 'awaiting_acceptance', 'accepted'),
            ev(5, 3, 60, 'muse-6', 'verifying', 'awaiting_acceptance'), ev(6, 3, 80, 'muse-11', 'awaiting_acceptance', 'accepted')];
        const day = review.stats(events, [at(1, T + 600, 'muse-33', 'offer', { detail: { event: 1 } }), at(2, T + 610, 'muse-34', 'skip', { reason: '等審查' }), at(3, T + 611, 'muse-37', 'send', { result: 'refused', code: 'DESK_FORBIDDEN' }),
            at(4, T + 612, 'muse-7', 'ask', { taskId: null, reason: '現在沒有等處理的卡。' })], T * M, (T + 1440) * M, { shift: [8, 22] });
        expect(day.firstTo).toMatchObject({ deputy: { count: 1, medianMin: 3, decidedByDeputy: 1 }, holder: { count: 1, medianMin: 4 }, night: { count: 1, medianMin: 20 } });
        expect(['muse-33', 'muse-34', 'muse-37', 'muse-7', 'muse-9'].map(who => review.helper(who, day)).map(h => [h.count, h.reason])).toEqual([[1, null], [0, '拿了 1 張都跳過，最後一次的理由：等審查'],
            [0, '被擋 1 次（DESK_FORBIDDEN 1）'], [0, '來拿 1 次沒拿到：現在沒有等處理的卡。'], [0, '一次都沒有來拿卡（排程沒跑，或沒有被叫醒）']]);
    });
});

test('臉書時段：muse-1 每小時 :10～:29、muse-7 :30～:09，剩不到 5 分鐘就等下一段；其他人不受限', () => {
    const { waitMinutes } = require('../../aihankapps-hub-desk-social');
    const at = (who, ...list) => list.map(minute => waitMinutes(who, minute * M));
    expect(at('muse-1', 9, 10, 20, 25, 26, 45)).toEqual([1, 0, 0, 0, 44, 25]);
    expect(at('muse-7', 22, 30, 55, 5, 6, 15)).toEqual([8, 0, 0, 0, 24, 15]);
    expect(at('muse-11', 0, 20, 40)).toEqual([0, 0, 0]);
});

describe('停止條件', () => {
    const day = ({ clash = 0, checked = 10, wrongPct = 0, freed = 5, blocked = 40, wait = 4 } = {}) => ({ doneTwice: clash, contradictions: 0,
        audits: { checked, wrongPct }, blocked: { count: freed, medianMin: blocked }, waitingAcceptance: { medianMin: wait } });
    const base = day({ blocked: 81.1, wait: 4.7 });
    const stops = change => review.verdict(day(change), base).suggestStop;

    test('都正常：不停，也沒有不判斷的項目', () => {
        expect(review.verdict(day(), base)).toEqual({ suggestStop: false, reasons: [], notJudged: [], summary: '沒有碰到停止條件' });
    });
    test('卡住變長或一樣長就停，變短不停', () => {
        expect(review.verdict(day({ blocked: 95 }), base).summary).toContain('建議停：卡住沒有變短：中位數 95 分鐘，試行前 81.1 分鐘');
        expect([stops({ blocked: 81.1 }), stops({ blocked: 81 })]).toEqual([true, false]);
    });
    test('件數太少不判斷：解開的卡住、抽查都要滿 5 張', () => {
        const few = review.verdict(day({ freed: 4, blocked: 500, checked: 4, wrongPct: 100 }), base);
        expect(few.suggestStop).toBe(false);
        expect(few.notJudged).toEqual(['誤放行：抽查 4 張，件數太少，不判斷', '卡住：解開 4 張，件數太少，不判斷']);
        expect(few.summary).toContain('件數太少，不判斷');
        expect([stops({ freed: 5, blocked: 500 }), stops({ checked: 5, wrongPct: 20 })]).toEqual([true, true]);
    });
    test('等驗收 9 分不停、剛好 10 分不停、11 分停；當天沒有等驗收的卡也不停', () => {
        expect([9, 10, 11, null].map(wait => stops({ wait }))).toEqual([false, false, true, false]);
    });
    test('重複或矛盾 2 次不停、3 次停；誤放行 10% 不停、超過才停', () => {
        expect([stops({ clash: 2 }), stops({ clash: 3 }), stops({ wrongPct: 10 }), stops({ wrongPct: 10.1 })]).toEqual([false, true, false, true]);
    });
});

describe('Hank 的卡：提醒和每天四個數字（純計算）', () => {
    const flow = require('../../aihankapps-hub-desk-flow');
    test('Hank 的卡：標題有他、或需求照抄他帶編號（日期）的原話；Dot 自修、引用他的通則不算', () => {
        const hank = (title, requirements = '') => flow.isHankCard({ title, requirements });
        expect([hank('Hank #636 巡檢自己找缺口'), hank('【Hank】警示頁直接播影片'), hank('每日回歸', 'Hank 2026-12-28 原話：「先由我們發現」'), hank('x', '【Hank 原話】\n1. 字')]).toEqual([true, true, true, true]);
        expect([hank('Dot 自修：fix(x)', '【Hank 原話】'), hank('修照片', 'Hank 原話：「所有 BUG 都要先重現」'), hank('修字', '照 Hank 12/20 流程'), hank('HankHuang0516/EClaw 改版')]).toEqual([false, false, false, false]);
    });
    test('「做完長這樣」缺哪幾項；純修錯用重現截圖代替，只寫字不算', () => {
        expect(flow.looksLikeMissing([], true)).toEqual(['「做完長這樣」留言']);
        expect(flow.looksLikeMissing(['重現了，見 /tasks/5/attachments/77'], false)).toEqual([]);
        expect(flow.looksLikeMissing(['重現了'], false)).toEqual(['「做完長這樣」留言']);
        expect(flow.looksLikeMissing(['做完長這樣：正常的會看到 3 支；沒有資料寫「還沒有」'], true)).toEqual(['最容易弄錯的例子', 'Hank 原話逐句對到哪一項']);
        expect(flow.looksLikeMissing(['做完長這樣：正常…沒資料…最容易弄錯…原話逐句…附件 123'], false)).toEqual([]);
    });
    test('四個數字：時間中位數、被退（自己補件、請驗的人補證據不算）、等 Mac 多久、Dot 張數', () => {
        const H = 60 * M, card = (id, title, hours, steps) => ({ id, title, requirements: '', coder: 'muse-5', claimedBy: 'muse-5', createdAt: 0,
            events: [...steps.map(([at, actor, from, to, note]) => ({ at: at * H, actor, from, to, note })), { at: hours * H, actor: 'muse-11', from: 'awaiting_acceptance', to: 'accepted', note: null }] });
        const cards = [card(1, 'Hank #1 甲', 1, [[0.5, 'muse-6', 'verifying', 'coding', '沒資料時空白']]), card(2, 'Hank #2 乙', 2, [[0.5, 'muse-5', 'claimed', 'blocked', '等 Mac 改中樞'], [1.5, 'muse-11', 'blocked', 'claimed', null]]),
            card(3, 'Hank #3 丙', 5, [[1, 'muse-5', 'verifying', 'coding', '補第二支'], [2, 'muse-5', 'claimed', 'blocked', '還要一個東西'], [2.5, 'muse-5', 'blocked', 'claimed', null]]),
            card(4, 'Dot 自修：fix(a)', 1, [[0.5, 'muse-11', 'awaiting_acceptance', 'verifying', '補輸出原文']]), card(5, '別的卡', 9, [])];
        expect(flow.numbers(cards)).toEqual({ hank: { count: 3, medianHours: 2, returned: [{ id: 1, times: 1, reasons: ['沒資料時空白'] }], waitedMac: { count: 1, medianMin: 60, totalMin: 60 } },
            dot: { count: 1, fixes: 1, medianHours: 1, returned: [] } });
        expect(flow.numbers([card(6, 'Dot 自修批次：chinesewords-web 1/2 10:00（6 件）', 1, []), cards[3]]).dot).toMatchObject({ count: 2, fixes: 7 });
        expect(flow.numbers(cards, { 3: [2 * H] }).hank.waitedMac).toMatchObject({ count: 2, totalMin: 90 }); // 等誰寫在欄位、沒寫在留言
        expect(flow.numbers([]).hank).toEqual({ count: 0, medianHours: null, returned: [], waitedMac: { count: 0, medianMin: null, totalMin: 0 } });
    });
});

const url = process.env.HUB_DEPUTY_TEST_DATABASE_URL;
(url ? describe : describe.skip)('副指揮（真的 PostgreSQL）', () => {
    const { Pool } = require('pg');
    const mailbox = require('../../aihankapps-hub-mailbox');
    const tasks = require('../../aihankapps-hub-tasks');
    const commander = require('../../aihankapps-hub-commander');
    const deputy = require('../../aihankapps-hub-deputy');
    const SECRET = 'fake-only-jwt-secret-for-deputy-tests', API = '/api/aihankapps/hub';
    const HOLDER = 'muse-11', A = 'muse-33', B = 'muse-34', C = 'muse-37', WHY = '截圖和合併都核對過了';
    let pool, client, offset = 0, usage = {}, web = {}, asked = [];
    // The outside world: { url fragment: status or JSON body }. Anything not listed is unreachable.
    const fetcher = async link => {
        asked.push(link);
        const hit = Object.keys(web).find(part => link.includes(part));
        if (hit === undefined) throw new Error('offline');
        const body = web[hit];
        return typeof body === 'number' ? { ok: body < 400, status: body } : { ok: true, status: 200, json: async () => body };
    };
    const now = () => Date.now() + offset;
    const auth = actor => (actor === 'admin' ? { 'x-test-admin': '1' } : { Authorization: 'Bearer ' + mailbox.passcode(SECRET, actor, '1') });
    const post = (actor, path, body = {}) => client.post(API + path).set(auth(actor)).send(body);
    const patch = (actor, id, body) => client.patch(API + '/tasks/' + id).set(auth(actor)).send(body);
    const get = (actor, path) => client.get(API + path).set(auth(actor));
    const q = async (sql, args) => (await pool.query(sql, args)).rows;
    const roster = (muses = [A, B, C], hours = 72, actor = 'commander') => post(actor, '/seat/deputies', muses.length ? { muses, until: now() + hours * 60 * M, note: '試行' } : { muses });
    let n = 0;
    // A finished card waiting for acceptance, written straight into the tables with the events a real one has.
    async function finished({ claimed = 'muse-5', reviewer = 'muse-6', evidence = '三尺寸都過', requirements = '改按鈕', pr = true, sha = 'a'.repeat(40), byConsole = true, title } = {}) {
        n += 1;
        const id = Number((await q(`INSERT INTO aihankapps_hub_tasks (title, requirements, acceptance, kind, status, claimed_by, coder, reviewer, pr_urls, merge_sha, evidence, submitted_by, submitted_coder, created_by)
            VALUES ($1, $2, '能用', 'code', 'awaiting_acceptance', $3, $3, $4, $5, $6, $7, $3, $3, 'commander') RETURNING id`,
        [title || '測試卡 ' + n, requirements, claimed, reviewer, pr ? ['https://github.com/example/demo/pull/' + n] : [], sha, evidence]))[0].id);
        for (const [actor, from, to] of [['commander', null, 'open'], [claimed, 'open', 'claimed'], [claimed, 'claimed', 'coding'], [byConsole ? 'console' : claimed, 'coding', 'verifying'], [reviewer || claimed, 'verifying', 'awaiting_acceptance']]) {
            await q('INSERT INTO aihankapps_hub_task_events (task_id, actor, from_status, to_status) VALUES ($1, $2, $3, $4)', [id, actor, from, to]);
        }
        return id;
    }
    const accept = (actor, id, extra = {}) => post(actor, '/tasks/' + id + '/transition', { to: 'accepted', note: WHY, ...extra });
    const read = (actor, id) => get(actor, '/tasks/' + id);
    const send = (actor, id, extra = {}) => post(actor, '/commands', { verb: 'muse.send', args: { to: 'muse-5', text: '看板 #' + id + ' 做到哪了' }, reason: '停了兩小時沒動靜', ...extra });
    const log = id => q('SELECT * FROM aihankapps_hub_commander_desk_actions WHERE task_id = $1 ORDER BY id', [id]);

    beforeAll(async () => {
        const at = new URL(url);
        if (!['127.0.0.1', 'localhost'].includes(at.hostname) || !at.pathname.startsWith('/hub_deputy_test')) throw new Error('只能用本機的隔離測試資料庫');
        pool = new Pool({ connectionString: url, max: 12 });
        await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
        const app = express(), router = express.Router();
        const common = { getPool: () => pool, secret: SECRET, version: '1', disabled: new Set(), now, isAdmin: async req => req.get('x-test-admin') === '1' };
        const getHolder = () => commander.currentHolder(pool);
        commander.mount(router, common);
        tasks.mount(router, { ...common, getHolder, getDesk: holder => deputy.current(pool, holder, now, async (_pool, muse) => usage[muse] || null), fetcher });
        deputy.mount(router, { ...common, getHolder, handbook: commander.unreadHandbook, usageOf: async (_pool, muse) => usage[muse] || null, fetcher });
        app.use(API, router);
        for (const module of [tasks, commander, deputy, mailbox]) await module.prepare(pool);
        await pool.query("UPDATE aihankapps_hub_commander_seat SET holder = $1, commands_enabled = TRUE, handbook_current = 11 WHERE id = 1", [HOLDER]);
        for (const muse of [A, B, C]) await pool.query('INSERT INTO aihankapps_hub_commander_handbook_reads (muse, version) VALUES ($1, 11)', [muse]);
        // local-supertest closes its server after each test, so the app is bound again before each one.
        global.__deputyApp = app;
    });
    beforeEach(async () => {
        client = await request(global.__deputyApp);
        offset = 0; usage = {}; web = {}; asked = [];
        await pool.query('DELETE FROM aihankapps_hub_commander_desk_locks; DELETE FROM aihankapps_hub_commander_desk_views; DELETE FROM aihankapps_hub_commands');
        await pool.query("UPDATE aihankapps_hub_tasks SET routine = TRUE"); // cards of earlier tests leave the work list
        expect((await roster()).status).toBe(200);
    });
    afterAll(async () => { if (pool) await pool.end(); });

    test('名單只有 Mac 總指揮和管理者能設；要讀過目前手冊；總指揮本人、超過 14 天、過去的時間不收', async () => {
        for (const actor of [HOLDER, A, 'console', 'muse-5', 'dot']) expect((await roster([B], 1, actor)).status).toBe(403);
        expect((await client.get(API + '/seat/deputies')).status).toBe(401);
        expect((await roster(['muse-5'])).body.detail.hint).toContain('還沒讀過目前的手冊');
        expect((await roster([HOLDER])).status).toBe(409);
        expect((await roster([A], 24 * 15)).status).toBe(400);
        expect((await roster([A, B, C, 'muse-20'])).body.detail.hint).toContain('一共 4 位'); // the fifth person
        expect((await roster([A], -1)).status).toBe(400);
        const ok = await roster([A, B, C], 72, 'admin');
        expect(ok.body.deputies).toMatchObject({ active: true, muses: [A, B, C] });
        expect((await get('muse-5', '/seat')).body.seat.deputies.muses).toEqual([A, B, C]);
    });

    test('兩位同時搶同一張：20 輪都剛好一位成功，另一位 409 寫明誰在處理、幾分鐘後放開', async () => {
        for (let round = 0; round < 20; round += 1) {
            const id = await finished();
            await Promise.all([read(A, id), read(B, id), read(C, id)]);
            const answers = await Promise.all([A, B, C].map(actor => patch(actor, id, { reviewer: 'muse-' + (20 + [A, B, C].indexOf(actor)), reason: '原本的驗的人沒空' })));
            expect(answers.map(r => r.status).sort()).toEqual([200, 409, 409]);
            const winner = [A, B, C][answers.findIndex(r => r.status === 200)];
            for (const lost of answers.filter(r => r.status === 409)) {
                expect(lost.body.error).toBe('DESK_BUSY');
                expect(lost.body.detail.by).toBe(winner);
                expect(lost.body.detail.hint).toMatch(/處理中.*(9|10) 分鐘後放開/);
            }
            expect((await q("SELECT COUNT(*)::int AS n FROM aihankapps_hub_task_events WHERE task_id = $1 AND note LIKE '欄位同步%'", [id]))[0].n).toBe(1);
        }
    });

    test('拿一張：三位同時按，拿到三張不同的卡；再按一次還是同一張；等最久的排最前', async () => {
        const ids = [await finished(), await finished(), await finished(), await finished()];
        const got = await Promise.all([A, B, C].map(actor => post(actor, '/desk/next')));
        const cards = got.map(r => r.body.card.id);
        expect(new Set(cards).size).toBe(3);
        expect(cards.every(id => ids.includes(id))).toBe(true);
        expect(got[0].body).toMatchObject({ again: false, card: { work: 'accept' } });
        expect(cards).toContain(ids[0]); // the longest wait goes first; three at the same instant may pass over a card another one is holding
        expect((await post(A, '/desk/next')).body).toMatchObject({ again: true, card: { id: cards[0] } });
        const left = (await get(HOLDER, '/desk/queue')).body.cards.map(c => c.id);
        expect(left).toEqual(ids.filter(id => !cards.includes(id)));
        const board = (await get('muse-5', '/tasks')).body;
        expect(board.deputies.muses).toEqual([A, B, C]);
        expect(board.tasks.find(t => t.id === cards[1]).handling.by).toBe(B);
        await read(A, cards[0]);
        expect((await accept(A, cards[0])).status).toBe(200);
        expect((await post(A, '/desk/next')).body.card.id).toBe(left[0]); // decided on the first one: the next one now
    });

    test('自己做的、核對的卡不會排給自己，也不能驗收、退回、改派', async () => {
        for (const card of [{ claimed: A }, { reviewer: A }]) {
            const id = await finished(card);
            await read(A, id);
            expect((await get(A, '/desk/queue')).body.cards.map(c => c.id)).not.toContain(id);
            expect((await accept(A, id)).body).toMatchObject({ error: 'DESK_FORBIDDEN', detail: { reason: 'own_card' } });
            expect((await post(A, '/tasks/' + id + '/transition', { to: 'reopened', note: '重做一次吧' })).status).toBe(403);
            expect((await patch(A, id, { reviewer: 'muse-20', reason: '把自己換掉' })).status).toBe(403);
            // Taken off the card by somebody else, having worked on it still counts.
            await q("UPDATE aihankapps_hub_tasks SET claimed_by = 'muse-5', coder = 'muse-5', reviewer = 'muse-6', submitted_by = 'muse-5', submitted_coder = 'muse-5' WHERE id = $1", [id]);
            expect((await accept(A, id)).status).toBe(403);
            await read(B, id);
            expect((await accept(B, id)).status).toBe(200);
        }
    });

    test('副指揮不能合併、部署、送急件、發警示、換值班、取消卡；總指揮照舊可以送合併', async () => {
        const merge = { verb: 'pr.merge', args: { repo: 'HankHuang0516/EClaw', number: 1, head: 'abcdef123' } };
        for (const command of [merge, { verb: 'kids.deploy', args: { app: 'bpmf' } }, { verb: 'escalate', args: { text: '急' } },
            { verb: 'alert.raise', args: { slug: 'abc', title: 'x', ask: 'y' } }, { verb: 'muse.wake', args: { to: 'muse-5' } }]) {
            const answer = await post(A, '/commands', command);
            expect([answer.status, answer.body.error]).toEqual([403, 'DESK_FORBIDDEN']);
            expect(answer.body.detail.hint).toContain('只有總指揮（muse-11）能做');
        }
        expect((await q('SELECT COUNT(*)::int AS n FROM aihankapps_hub_commands'))[0].n).toBe(0);
        expect((await post(HOLDER, '/commands', merge)).status).toBe(201);
        expect((await post(A, '/seat', { to: A })).status).toBe(403);
        const id = await finished();
        await read(A, id);
        const cancel = await post(A, '/tasks/' + id + '/transition', { to: 'cancelled', note: '不做了' });
        expect(cancel.status).toBe(409);
        expect(cancel.body.detail.hint).toContain('請留言給總指揮');
        const refused = await q("SELECT code FROM aihankapps_hub_commander_desk_actions WHERE action = 'command:pr.merge' AND result = 'refused'");
        expect(refused[0].code).toBe('DESK_FORBIDDEN');
    });

    test('沒帶理由就擋並說要補什麼；總指揮沒帶理由照過，記成「沒寫理由」', async () => {
        const id = await finished();
        await read(A, id);
        const bare = await accept(A, id, { note: undefined });
        expect(bare.body).toMatchObject({ error: 'DESK_REASON', detail: { field: 'note' } });
        expect((await patch(A, id, { reviewer: 'muse-20' })).body.detail.field).toBe('reason');
        expect((await send(A, id, { reason: undefined })).body.error).toBe('DESK_REASON');
        expect((await post(A, '/tasks', { title: 't', requirements: 'r', acceptance: 'a', kind: 'ops' })).body.error).toBe('DESK_REASON');
        expect((await post(A, '/tasks', { title: 't', requirements: 'r', acceptance: 'a', kind: 'ops', reason: '巡檢發現沒人管' })).status).toBe(201);
        await get(HOLDER, '/tasks');
        expect((await post(HOLDER, '/tasks/' + id + '/transition', { to: 'accepted' })).status).toBe(200);
        expect((await log(id)).find(a => a.action === 'accept' && a.result === 'ok')).toMatchObject({ actor: HOLDER, role: 'holder', reason: '沒寫理由' });
    });

    test('看的是舊的就擋下並給最新紀錄；看過新紀錄再送就過；沒讀過卡也不行；自己的留言不算新紀錄', async () => {
        const id = await finished();
        expect((await accept(A, id)).body.detail.reason).toBe('card_not_read');
        await read(A, id);
        await post(A, '/tasks/' + id + '/note', { note: '我在看' });
        await post('muse-6', '/tasks/' + id + '/note', { note: '等一下，手機版破版了' });
        const stale = await accept(A, id);
        expect(stale.body).toMatchObject({ error: 'DESK_STALE', detail: { reason: 'card_moved', newEvents: [{ actor: 'muse-6', note: '等一下，手機版破版了' }] } });
        expect((await read('muse-5', id)).body.task.status).toBe('awaiting_acceptance');
        expect((await accept(A, id, { seenEvent: 1 })).status).toBe(409); // says itself that it saw an old one
        expect((await accept(A, id)).status).toBe(200);
        const row = (await log(id)).find(a => a.action === 'accept' && a.result === 'ok');
        expect(Number(row.seen_event)).toBe(stale.body.detail.latestEvent);
    });

    test('總指揮看過列表就算看過；只看篩選過的列表，沒列出來的卡不算', async () => {
        const [listed, other] = [await finished(), await finished()];
        await get(HOLDER, '/tasks');
        for (const id of [listed, other]) await post('muse-6', '/tasks/' + id + '/note', { note: '補一張圖' });
        await q("UPDATE aihankapps_hub_tasks SET status = 'verifying' WHERE id = $1", [other]);
        await get(HOLDER, '/tasks?status=awaiting_acceptance');
        await q("UPDATE aihankapps_hub_tasks SET status = 'awaiting_acceptance' WHERE id = $1", [other]);
        const close = id => post(HOLDER, '/tasks/' + id + '/transition', { to: 'accepted' });
        expect((await close(listed)).status).toBe(200);
        expect((await close(other)).body.error).toBe('DESK_STALE');
    });

    test('驗收前系統先查：沒證據、缺截圖、附件連結打不開、沒合併紀錄都不能結案；寫「免合併」可以', async () => {
        const cases = [[{ evidence: null }, '沒有附證據'], [{ requirements: '附截圖' }, '附件 0 張'], [{ evidence: '見 /tasks/1/attachments/999' }, '打不開'],
            [{ sha: null }, 'PR 還沒有合併紀錄'], [{ sha: null, pr: false }, '沒有 PR 也沒有合併紀錄']];
        for (const [card, why] of cases) for (const actor of [A, HOLDER]) {
            const id = await finished(card);
            await read(actor, id);
            const answer = await accept(actor, id);
            expect([answer.status, answer.body.error]).toEqual([409, 'DESK_CHECKS']);
            expect(answer.body.detail.hint).toContain(why);
        }
        const id = await finished({ sha: null, pr: false });
        await read(A, id);
        expect((await accept(A, id, { note: '免合併：這張只列清單' })).status).toBe(200);
        expect((await get(HOLDER, '/desk/cards/' + id + '/timeline')).body.doubts.map(d => d.kind)).toEqual(['weak_accept']);
    });

    test('人填的合併版本：直接問 GitHub。沒合併、檢查沒全綠都擋；查不到就只有總指揮能驗；死連結擋；別人的網址不會去開', async () => {
        const pull = { merged: true, head: { sha: 'abc' } }, green = { total_count: 1, check_runs: [{ status: 'completed', conclusion: 'success' }] };
        const verdictFor = async (actor, world, card = {}) => {
            web = world;
            const id = await finished({ byConsole: false, ...card });
            await read(actor, id);
            const answer = await accept(actor, id);
            return [answer.status, answer.body.detail && answer.body.detail.hint];
        };
        expect((await verdictFor(A, { '/pulls/': pull, '/check-runs': green }))[0]).toBe(200);
        expect((await verdictFor(A, { '/pulls/': { merged: false, head: {} } }))[1]).toContain('還沒合併');
        expect((await verdictFor(HOLDER, { '/pulls/': pull, '/check-runs': { total_count: 1, check_runs: [{ status: 'completed', conclusion: 'failure' }] } }))[1]).toContain('沒有全綠');
        expect((await verdictFor(A, {}))[1]).toContain('請留言給總指揮來驗');
        expect((await verdictFor(HOLDER, {}))[0]).toBe(200);
        const evidence = '見 https://eclawbot.com/AiHankApps/nope/ 和 http://127.0.0.1/x https://10.0.0.1/y https://evil.example/z https://eclawbot.com:8443/a https://eclawbot.com.evil.example/b';
        asked = [];
        expect((await verdictFor(A, { 'eclawbot.com/AiHankApps/nope': 404 }, { byConsole: true, evidence }))[1]).toContain('網頁連結打不開');
        expect(asked).toEqual(['https://eclawbot.com/AiHankApps/nope/']);
    });

    test('自己選：跳過、幫忙都要一句原因，下一位看得到前一位的決定；簡單的卡不加人；用量 20% 以下不再拿到', async () => {
        const id = await finished();
        expect((await post(A, '/desk/next')).body).toMatchObject({ card: { id, simple: false }, previous: null, checks: { missing: [] } });
        expect((await post(A, '/desk/cards/' + id + '/pass', { choice: 'skip' })).body.error).toBe('DESK_REASON');
        expect((await post(A, '/desk/cards/' + id + '/pass', { choice: 'skip', reason: '要看手機畫面，我開不了' })).status).toBe(200);
        expect((await post(A, '/desk/next')).body.card).toBeNull(); // not handed back to the one who passed
        const second = (await post(B, '/desk/next')).body;
        expect(second).toMatchObject({ card: { id }, previous: { from: A, action: 'skip', reason: '要看手機畫面，我開不了' } });
        expect((await post(B, '/desk/cards/' + id + '/pass', { choice: 'help', reason: '補了桌面截圖的比對' })).status).toBe(200);
        usage = { [C]: { leftPct: 20 } };
        expect((await post(C, '/desk/next')).body).toMatchObject({ card: null, hint: expect.stringContaining('只剩 20%') });
        usage = { [C]: { leftPct: 21 } };
        expect((await post(C, '/desk/next')).body.previous).toMatchObject({ from: B, action: 'help' });
        await read(C, id);
        expect((await accept(C, id)).status).toBe(200);
        const simple = await finished({ reviewer: null, evidence: null });
        const got = (await post(A, '/desk/next')).body;
        expect(got).toMatchObject({ card: { id: simple, simple: true }, checks: { missing: ['卡上沒有附證據'] } });
        expect(got.todo).toContain('退回補齊就好');
        expect((await post(A, '/desk/cards/' + simple + '/pass', { choice: 'help', reason: '我補一下說明' })).body.detail.reason).toBe('simple_card');
    });

    test('總指揮抽查副手驗過的卡，誤放行比例和停止建議每天算得出來', async () => {
        const id = await finished();
        await read(A, id);
        await accept(A, id);
        expect((await get(A, '/desk/audits')).status).toBe(403);
        const list = (await get(HOLDER, '/desk/audits')).body;
        expect(list.wanted).toBe(10);
        expect(list.cards.find(card => card.id === id)).toMatchObject({ by: A, why: '從開始看到驗收不到 2 分鐘' });
        const slow = await finished();
        await read(A, slow);
        await post(A, '/desk/cards/' + slow + '/take');
        offset += 3 * M;
        await accept(A, slow);
        expect((await get(HOLDER, '/desk/audits')).body.cards.find(card => card.id === slow)).not.toHaveProperty('why');
        offset -= 3 * M;
        expect((await post(A, '/desk/cards/' + id + '/audit', { passed: true, reason: '有過' })).status).toBe(403);
        expect((await post(HOLDER, '/desk/cards/' + id + '/audit', { passed: false, reason: '手機版按鈕按不到' })).status).toBe(200);
        expect((await post(HOLDER, '/desk/cards/' + id + '/audit', { passed: true, reason: '再看一次' })).status).toBe(404);
        const iso = ms => encodeURIComponent(new Date(ms).toISOString());
        const day = (await get(HOLDER, '/desk/daily?baseFrom=' + iso(Date.now() - 72 * 60 * M) + '&baseTo=' + iso(Date.now() - 24 * 60 * M))).body;
        expect(day.day.audits).toEqual({ checked: 1, wrong: 1, wrongPct: 100 });
        expect(day.suggestStop).toBe(false); // one looked at again proves nothing yet
        expect(day.summary).toContain('抽查 1 張，件數太少，不判斷');
        expect((await get(HOLDER, '/desk/cards/' + id + '/timeline')).body.doubts.map(d => d.kind)).toContain('wrong_accept');
        expect((await get(HOLDER, '/desk/daily')).status).toBe(200); // baseline from the day the trial began
        expect((await get(HOLDER, '/desk/daily?day=x')).status).toBe(400);
    });

    test('催過的卡別人 10 分鐘內不能再催；到期自動放開並留紀錄；換人會帶上一位最後做的事', async () => {
        const id = await finished();
        await Promise.all([read(A, id), read(B, id)]);
        expect((await send(A, id)).status).toBe(201);
        expect((await send(B, id)).body).toMatchObject({ error: 'DESK_BUSY', detail: { by: A } });
        expect((await send(HOLDER, id, { reason: undefined })).status).toBe(409);
        offset = 9 * M;
        expect((await send(B, id)).status).toBe(409);
        offset = 10 * M + 1000;
        const mine = await post(B, '/desk/cards/' + id + '/take');
        expect(mine.body.handover).toMatchObject({ from: A, action: 'send', reason: '停了兩小時沒動靜' });
        const rows = await log(id);
        expect(rows.map(r => [r.actor, r.action, r.result])).toEqual([[A, 'take', 'ok'], [A, 'send', 'ok'], [B, 'send', 'refused'], [HOLDER, 'send', 'refused'], [B, 'send', 'refused'],
            [A, 'expire', 'ok'], [B, 'take', 'ok']]);
        for (let i = 1; i < rows.length; i += 1) expect(rows[i].prev_id).toBe(rows[i - 1].id); // one chain
        expect(rows[1].command_id).not.toBeNull();
        expect((await post(B, '/desk/cards/' + id + '/release', { reason: '交給下一位' })).status).toBe(200);
        expect((await send(A, id)).status).toBe(201);
        await expect(pool.query("UPDATE aihankapps_hub_commander_desk_actions SET reason = 'x'")).rejects.toThrow('append-only');
    });

    test('副指揮每人每小時 40 則，不吃總指揮的 80；傳話一定要說是哪張卡', async () => {
        const id = await finished();
        await read(A, id);
        await q("INSERT INTO aihankapps_hub_commands (verb, args, requested_by, created_at, sender_role) SELECT 'muse.send', '{}', $1, NOW(), 'deputy' FROM generate_series(1, 40)", [A]);
        expect((await send(A, id)).body).toMatchObject({ error: 'COMMANDER_RATE_LIMIT', detail: { scope: 'deputy:' + A, limit: 40 } });
        await q("INSERT INTO aihankapps_hub_commands (verb, args, requested_by, created_at) SELECT 'muse.send', '{}', $1, NOW() FROM generate_series(1, 79)", [HOLDER]);
        const plain = { verb: 'muse.send', args: { to: 'muse-5', text: '大家辛苦了' } };
        expect((await post(HOLDER, '/commands', plain)).status).toBe(201);
        expect((await post(HOLDER, '/commands', plain)).body.detail).toMatchObject({ scope: 'muse.send', limit: 80 });
        expect((await post(B, '/commands', { ...plain, reason: '打個招呼而已' })).body.detail.reason).toBe('card_required');
        await read(B, id);
        const ok = await send(B, id);
        expect(ok.body.command.args).toEqual({ to: 'muse-5', text: '看板 #' + id + ' 做到哪了' }); // the executor's fixed shape
        expect((await get(B, '/commands?mine=1')).body.commands).toHaveLength(1);
    });

    test.each([['到期', async () => { offset = 73 * 60 * M; }], ['清空', async () => { expect((await roster([])).body.deputies.active).toBe(false); }]])('%s後立刻恢復成只有一位', async (_name, end) => {
        const [one, two] = [await finished(), await finished()];
        await Promise.all([read(A, one), read(A, two)]);
        expect((await send(A, two)).status).toBe(201);
        await end();
        expect((await accept(A, one)).status).toBe(409);
        expect((await patch(A, one, { reviewer: 'muse-20', reason: '換人驗看看' })).status).toBe(403);
        expect((await send(A, one)).status).toBe(403);
        expect((await post(A, '/desk/next')).body.error).toBe('DESK_OFF');
        expect((await post(A, '/tasks', { title: 't', requirements: 'r', acceptance: 'a', kind: 'ops', reason: '開一張新的' })).status).toBe(403);
        const board = (await get(HOLDER, '/tasks')).body;
        expect(board.deputies).toBeUndefined();
        expect(board.tasks.some(t => t.handling)).toBe(false);
        expect((await get(HOLDER, '/seat')).body.seat.deputies).toBeUndefined();
        // The holder works as before: no lock left behind by the deputy, no reason, no reading first.
        const before = (await log(two)).length;
        expect((await post(HOLDER, '/tasks/' + two + '/transition', { to: 'accepted' })).status).toBe(200);
        expect((await log(two)).length).toBe(before);
        expect((await get(HOLDER, '/desk/cards/' + two + '/timeline')).body.steps.some(s => s.did === '傳話')).toBe(true); // looking back still works
    });

    test('交班給副指揮：他變成總指揮，不再受副指揮限制；原本的總指揮手上的鎖放開', async () => {
        const id = await finished();
        await get(HOLDER, '/tasks');
        await patch(HOLDER, id, { reviewer: 'muse-20' });
        await q('UPDATE aihankapps_hub_commander_seat SET holder = $1 WHERE id = 1', [A]);
        try {
            await read(A, id);
            expect((await post(A, '/tasks/' + id + '/transition', { to: 'accepted' })).status).toBe(200);
            expect((await get(A, '/seat')).body.seat.deputies.muses).toEqual([B, C]);
        } finally { await q('UPDATE aihankapps_hub_commander_seat SET holder = $1 WHERE id = 1', [HOLDER]); }
    });

    test('時間線和數字：只有指揮的人能看；Mac 和管理者不受鎖限制但一樣留紀錄', async () => {
        const id = await finished();
        await read(A, id);
        await send(A, id);
        expect((await accept('admin', id)).status).toBe(200);
        expect((await get('muse-5', '/desk/cards/' + id + '/timeline')).status).toBe(403);
        const line = (await get('commander', '/desk/cards/' + id + '/timeline')).body;
        const last = line.steps.find(s => s.did === '驗收');
        expect(last).toMatchObject({ who: 'admin', role: 'admin', next: '結束', reason: WHY });
        const iso = ms => encodeURIComponent(new Date(ms).toISOString());
        const s = (await get(HOLDER, '/desk/stats?from=' + iso(Date.now() - 60 * M) + '&to=' + iso(Date.now() + 60 * M))).body;
        expect(s.decisions.admin.accept).toBeGreaterThan(0);
        expect(s.waitingAcceptance.count).toBeGreaterThan(0);
    });

    const start = extra => post('commander', '/seat/deputies', { muses: [A, B], community: 'muse-7', communityBackup: 'muse-1', days: 3, shift: [0, 24], ...extra });
    // Ready to be handed in for acceptance by its checker, the way a real card gets there.
    async function handIn(options = {}) {
        const id = await finished(options), checker = options.reviewer || 'muse-6';
        await q("UPDATE aihankapps_hub_tasks SET status = 'verifying', submitted_by = NULL, submitted_coder = NULL WHERE id = $1", [id]);
        await q("INSERT INTO aihankapps_hub_task_events (task_id, actor, from_status, to_status) VALUES ($1, $2, 'awaiting_acceptance', 'verifying')", [id, HOLDER]);
        const answer = await post(checker, '/tasks/' + id + '/transition', { to: 'awaiting_acceptance', evidence: '三尺寸都過' });
        expect(answer.status).toBe(200);
        return { id, given: answer.body.task.handling || null };
    }
    async function routine(title, claimed, reviewer = null) {
        const id = Number((await q(`INSERT INTO aihankapps_hub_tasks (title, requirements, acceptance, kind, status, claimed_by, reviewer, routine, created_by) VALUES ($1, 'r', 'a', 'ops', 'claimed', $2, $3, TRUE, 'commander') RETURNING id`, [title, claimed, reviewer]))[0].id);
        await q("INSERT INTO aihankapps_hub_task_events (task_id, actor, from_status, to_status) VALUES ($1, $2, 'open', 'claimed')", [id, claimed]);
        return id;
    }

    test('轉等驗收當場配給一位副手：輪流、信改寄給他、總指揮 5 分鐘內先不動；他驗完就結案', async () => {
        await start();
        const one = await handIn(), two = await handIn();
        expect([one.given.by, two.given.by].sort()).toEqual([A, B]);
        expect(one.given).toMatchObject({ offered: true });
        expect(one.given.until - now()).toBeGreaterThan(4 * M);
        const mail = await q("SELECT to_id, body FROM aihankapps_hub_messages WHERE re = $1 AND body LIKE '%請驗收%'", ['task:' + one.id]);
        expect(mail.filter(m => m.to_id === one.given.by)[0].body).toContain('保留 5 分鐘');
        expect(mail.some(m => m.to_id === HOLDER)).toBe(false);
        expect((await handIn()).given).toBeNull(); // both have one in hand: straight to the holder
        await get(HOLDER, '/tasks');
        expect((await accept(HOLDER, one.id)).body).toMatchObject({ error: 'DESK_BUSY', detail: { by: one.given.by } });
        const mine = (await post(one.given.by, '/desk/next')).body;
        expect(mine).toMatchObject({ card: { id: one.id } });
        expect((await get(HOLDER, '/tasks/' + one.id)).body.task.handling.offered).toBeUndefined();
        await read(one.given.by, one.id);
        expect((await accept(one.given.by, one.id)).status).toBe(200);
        const day = (await get(HOLDER, '/desk/daily')).body;
        expect(day.day.firstTo.deputy).toMatchObject({ decidedByDeputy: 1 });
        expect(day.helpers.find(h => h.who === one.given.by)).toMatchObject({ scope: 'deputy', did: { accept: expect.any(Number) }, reason: null });
    });

    test('配到的人 5 分鐘沒動手就放給總指揮，並留紀錄；留言就算接了，多給 10 分鐘', async () => {
        await start();
        const slow = await handIn(), noted = await handIn();
        await post(noted.given.by, '/tasks/' + noted.id + '/note', { note: '我在看這張' });
        offset = 5 * M + 1000;
        await get(HOLDER, '/tasks');
        expect((await accept(HOLDER, noted.id)).body.error).toBe('DESK_BUSY');
        await post(HOLDER, '/desk/cards/' + slow.id + '/take');
        expect((await get(HOLDER, '/desk/daily')).body.helpers.find(h => h.who === slow.given.by).missed).toBe(1);
        expect((await accept(HOLDER, slow.id)).status).toBe(200);
        expect((await log(slow.id)).map(a => [a.actor, a.action, a.role])).toEqual(expect.arrayContaining([[slow.given.by, 'offer', 'system'], [slow.given.by, 'expire', 'system']]));
        expect((await log(noted.id)).find(a => a.action === 'take').detail).toMatchObject({ offer: 'taken' });
    });

    test('不配給：值勤時間外、做過這張的人、用量不夠的人；總指揮剛退回的照舊給總指揮；配不成也不影響交件', async () => {
        const hour = new Date(now() + 8 * 60 * M).getUTCHours();
        await start({ shift: hour < 12 ? [12, 24] : [0, 12] });
        expect((await handIn()).given).toBeNull();
        await start();
        expect((await handIn({ claimed: A, reviewer: B })).given).toBeNull();
        usage = { [A]: { leftPct: 0, extraLeft: 5 }, [B]: { leftPct: 0, extraLeft: 1.7e9 } };
        expect((await handIn()).given.by).toBe(B);
        usage = {};
        const back = await finished();
        await get(HOLDER, '/tasks');
        await post(HOLDER, '/tasks/' + back + '/transition', { to: 'verifying', note: '缺手機截圖' });
        expect((await post('muse-6', '/tasks/' + back + '/transition', { to: 'awaiting_acceptance', evidence: '補好了' })).body.task.handling).toBeUndefined();
        await get(HOLDER, '/tasks');
        expect((await accept(HOLDER, back)).status).toBe(200);
        await q('ALTER TABLE aihankapps_hub_commander_desk_locks RENAME COLUMN offered_at TO gone');
        try { expect((await handIn()).given).toBeNull(); } finally { await q('ALTER TABLE aihankapps_hub_commander_desk_locks RENAME COLUMN gone TO offered_at'); }
    });

    test('兩位副手不能都排在同一張卡上：開卡、改派都擋，寫原因就可以；Mac 總指揮不擋；試行沒開不擋', async () => {
        await start();
        const card = (coder, reviewer, extra = {}) => ({ title: '改按鈕 ' + coder + reviewer, requirements: `寫：${coder}｜驗：${reviewer}\n指定：${coder}\n改按鈕`, acceptance: 'a', kind: 'code', coder, reviewer, ...extra });
        const both = await post(HOLDER, '/tasks', card(A, B));
        expect(both.status).toBe(409);
        expect(both.body).toMatchObject({ error: 'TASK_ASSIGNEE', detail: { reason: 'no_deputy_left' } });
        const one = await post(HOLDER, '/tasks', card(A, 'muse-6'));
        expect(one.status).toBe(201);
        await get(HOLDER, '/tasks');
        expect((await patch(HOLDER, one.body.task.id, { reviewer: B })).body.detail.reason).toBe('no_deputy_left');
        expect((await patch(HOLDER, one.body.task.id, { reviewer: 'muse-8' })).status).toBe(200);
        expect((await patch(HOLDER, one.body.task.id, { reviewer: B, assignAnyway: '只有他們有空' })).status).toBe(200);
        expect((await patch(HOLDER, one.body.task.id, { coder: 'muse-5' })).status).toBe(200); // the way out is never refused
        expect((await post('commander', '/tasks', card(A, B))).status).toBe(201);
        await roster([]);
        expect((await post(HOLDER, '/tasks', card(B, A))).status).toBe(201);
    });

    test('到哪天再看：一次填好幾張，誰都拿不到；別人寫了新紀錄、到期、收回就回來；等驗收的不能放', async () => {
        const block = async () => { const id = await finished(); await q("UPDATE aihankapps_hub_tasks SET status = 'blocked' WHERE id = $1", [id]); await q("INSERT INTO aihankapps_hub_task_events (task_id, actor, from_status, to_status, at) VALUES ($1, 'muse-5', 'coding', 'blocked', NOW() - interval '2 hours')", [id]);
            await q('ALTER TABLE aihankapps_hub_task_events DISABLE TRIGGER USER'); await q("UPDATE aihankapps_hub_task_events SET at = NOW() - interval '2 hours' WHERE task_id = $1", [id]); await q('ALTER TABLE aihankapps_hub_task_events ENABLE TRIGGER USER'); return id; };
        const ids = [await block(), await block(), await block()], listed = async who => (await get(who, '/desk/queue')).body.cards.map(c => c.id);
        expect(await listed(A)).toEqual(expect.arrayContaining(ids));
        const until = now() + 5 * 24 * 60 * M, body = { cards: ids, until, reason: '等商店審查' };
        expect((await post('muse-5', '/desk/snooze', body)).status).toBe(403);
        expect((await post(HOLDER, '/desk/snooze', { ...body, cards: [...ids, 999999] })).body.detail.missing).toEqual([999999]);
        expect((await post(HOLDER, '/desk/snooze', { ...body, until: now() - 1 })).status).toBe(400);
        expect(await listed(A)).toEqual(expect.arrayContaining(ids)); // nothing written by the refused ones
        expect((await post(HOLDER, '/desk/snooze', body)).status).toBe(200);
        for (const who of [A, B, HOLDER]) expect(await listed(who)).toEqual([]);
        expect((await get(HOLDER, '/desk/snooze')).body.cards.map(c => c.id).sort()).toEqual([...ids].sort());
        await post(HOLDER, '/tasks/' + ids[0] + '/note', { note: '還在等' });
        await post('muse-5', '/tasks/' + ids[1] + '/note', { note: '審查過了' });
        await post('commander', '/desk/snooze', { cards: [ids[2]], until: null, reason: '不用等了' });
        offset = 70 * M;
        expect((await listed(A)).sort()).toEqual([ids[1], ids[2]].sort());
        await start({ days: 14 });
        offset = 6 * 24 * 60 * M;
        expect(await listed(A)).toContain(ids[0]);
        const waiting = await finished();
        expect((await post(HOLDER, '/desk/snooze', { cards: [waiting], until: now() + 60 * M, reason: '晚點再看' })).body.detail.reason).toBe('awaiting_acceptance');
    });

    const toMinute = minute => { offset += ((minute - new Date(now()).getUTCMinutes() + 60) % 60) * M; }; // whose Facebook time it is

    test('社群副指揮：只拿得到社群的卡，先點數再回覆，一天 3 張，人數不給自己數的人；別的卡和派工都被擋', async () => {
        const reply = await routine('【Muse共好圈】海巡與私訊邀請', 'muse-1', 'muse-17'), points = await routine('【Muse共好圈】留言賺點數', 'muse-1'), people = await routine('【Muse共好圈⑨】muse-1 每日：入社／投稿', 'muse-1'), last = await routine('【Muse共好圈】每日短片貼文', 'muse-1');
        const mine = await routine('兩隻小豬 FB 社團維護', 'muse-7'), relay = await routine('【社群留言巡查】muse-7／muse-1 接力', 'muse-7');
        await routine('Wishlist 每小時臉書上架', 'muse-1');
        expect((await start({ muses: [A, B, C] })).status).toBe(400);
        await start();
        const code = await finished();
        for (const id of [code, people]) await read('muse-7', id);
        expect((await accept('muse-7', code)).status).toBe(409);
        expect((await patch('muse-7', people, { reviewer: 'muse-20', reason: '換人驗看看' })).status).toBe(403);
        expect((await send('muse-7', people)).status).toBe(403);
        expect((await post('muse-7', '/tasks', { title: '社群', requirements: 'r', acceptance: 'a', kind: 'ops', reason: '開一張新的' })).status).toBe(403);
        expect((await post('muse-7', '/desk/snooze', { cards: [people], until: now() + 60 * M, reason: '晚點再看' })).status).toBe(403);
        for (const [id, why] of [[code, 'not_social'], [mine, 'own_card'], [relay, 'own_card'], [people, 'own_card']]) {
            await read('muse-7', id);
            expect((await post('muse-7', '/desk/cards/' + id + '/check', { passed: true, reason: '看過都對' })).body.detail.reason).toBe(why);
        }
        toMinute(15);
        expect((await post('muse-7', '/desk/next')).body).toMatchObject({ card: null, hint: expect.stringContaining('臉書時段，15 分鐘後') });
        toMinute(55);
        const got = [];
        const numbers = (await post('muse-7', '/desk/next')).body.card.id;
        await read('muse-7', numbers);
        expect((await post('muse-7', '/desk/cards/' + numbers + '/check', { passed: true, reason: '3;0,0,30;8;4;0,0' })).body).toMatchObject({ error: 'DESK_REASON', detail: { reason: 'words_needed' } });
        for (let i = 0; i < 3; i += 1) {
            const card = (await post('muse-7', '/desk/next')).body.card;
            got.push(card.id);
            await read('muse-7', card.id);
            expect((await post('muse-7', '/desk/cards/' + card.id + '/check', { passed: i > 0, reason: '社團 9 位、名單 7 位' })).status).toBe(200);
        }
        expect(got).toEqual([points, reply, last]);
        expect((await post('muse-7', '/desk/next')).body.hint).toContain('今天已經核對 3 張');
        const extra = await routine('【Muse共好圈】回覆留言', 'muse-1');
        await read('muse-7', extra);
        expect((await post('muse-7', '/desk/cards/' + extra + '/check', { passed: true, reason: '看過都對' })).body.detail.reason).toBe('daily_limit');
        const note = (await read(HOLDER, points)).body.events.at(-1);
        expect(note).toMatchObject({ actor: 'muse-7', note: '【社群核對】對不上：社團 9 位、名單 7 位' });
        expect((await q("SELECT body FROM aihankapps_hub_messages WHERE from_id = 'muse-7' AND to_id = $1", [HOLDER])).map(m => m.body)).toEqual(['社群核對：看板 #' + points + ' 對不上，請處理：社團 9 位、名單 7 位']);
        expect((await get(HOLDER, '/desk/daily')).body.helpers.find(h => h.who === 'muse-7')).toMatchObject({ scope: 'community', count: 3 });
        toMinute(20);
        expect((await post('muse-1', '/desk/next')).body.card.id).toBe(people);
        await read('muse-1', people);
        expect((await post('muse-1', '/desk/cards/' + people + '/check', { passed: true, reason: '社團 9 位、名單 9 位' })).status).toBe(200);
        expect((await read(HOLDER, people)).body.events.at(-1).note).toBe('【社群核對】對得上：社團 9 位、名單 9 位');
    });

    test('社群副指揮用量用完就停，替補接手、總指揮再看一次；手上兩件以上也不給；平常替補只看社群副指揮做的', async () => {
        await q("UPDATE aihankapps_hub_tasks SET status = 'cancelled' WHERE kind = 'ops'");
        offset = 24 * 60 * M; // a new day: yesterday's three checks are not today's
        const [byOne, bySeven] = [await routine('【Muse共好圈】每日短片', 'muse-1'), await routine('兩隻小豬 FB 社團維護', 'muse-7')];
        await start();
        toMinute(20);
        expect((await post('muse-1', '/desk/next')).body.card.id).toBe(bySeven);
        await post('muse-1', '/desk/cards/' + bySeven + '/pass', { choice: 'skip', reason: '等一下再看' });
        toMinute(55);
        await q("UPDATE aihankapps_hub_tasks SET routine = FALSE, status = 'claimed' WHERE id IN (SELECT id FROM aihankapps_hub_tasks WHERE title LIKE '測試卡%' ORDER BY id LIMIT 2)");
        await q("UPDATE aihankapps_hub_tasks SET claimed_by = 'muse-7' WHERE status = 'claimed' AND NOT routine");
        expect((await post('muse-7', '/desk/next')).body).toMatchObject({ card: null, hint: expect.stringContaining('你手上有 2 件') });
        await q('UPDATE aihankapps_hub_tasks SET routine = TRUE');
        usage = { 'muse-7': { leftPct: 0, extraLeft: 1.6e9 } };
        expect((await post('muse-7', '/desk/next')).body.card.id).toBe(byOne); // extra allowance is enough
        await post('muse-7', '/desk/cards/' + byOne + '/pass', { choice: 'skip', reason: '頁面打不開' });
        usage = { 'muse-7': { leftPct: 0, extraLeft: 9e8 } };
        expect((await post('muse-7', '/desk/next')).body.hint).toContain('由替補接手');
        await read('muse-1', byOne);
        expect((await post('muse-1', '/desk/cards/' + byOne + '/check', { passed: true, reason: '9 位都對得上' })).status).toBe(200);
        expect((await read(HOLDER, byOne)).body.events.at(-1).note).toContain('請總指揮再看一次');
    });

    test('從副手第一次動手起算 3 天：跳過、測試卡不算；還沒動手的那天寫「不算」；0 件寫原因', async () => {
        await start();
        const daily = async () => (await get(HOLDER, '/desk/daily')).body;
        const own = (h, who) => h.helpers.find(one => one.who === who);
        expect((await daily())).toMatchObject({ counted: false, suggestStop: false, summary: '副手沒動，這天不算' });
        const testing = await finished({ title: '【指定 muse-5】【測試】副指揮配卡' });
        await read(A, testing);
        expect((await accept(A, testing)).status).toBe(200);
        const id = await finished();
        await post(B, '/desk/next');
        await post(B, '/desk/cards/' + id + '/pass', { choice: 'skip', reason: '要看手機畫面' });
        expect((await get(HOLDER, '/seat/deputies')).body.deputies).toMatchObject({ firstActAt: null, days: 3 });
        await read(A, id);
        expect((await send(A, id)).status).toBe(201);
        const on = (await get(HOLDER, '/seat/deputies')).body.deputies;
        expect(on.until - on.firstActAt).toBe(3 * 24 * 60 * M);
        expect((await daily()).counted).toBe(true);
        // Earlier test: counted per day, not per roster. Its clock was moved ahead by up to an hour, so near midnight the three checks belong to the next day.
        const day = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
        const checks = (await q("SELECT at FROM aihankapps_hub_commander_desk_actions WHERE actor = 'muse-7' AND action = 'check' AND result = 'ok'")).filter(row => day(new Date(row.at).getTime()) === day(now()));
        expect(own(await daily(), 'muse-7')).toMatchObject({ count: checks.length });
        await q("UPDATE aihankapps_hub_commander_deputies SET community = 'muse-40'");
        expect(own(await daily(), 'muse-40')).toMatchObject({ count: 0, reason: '一次都沒有來拿卡（排程沒跑，或沒有被叫醒）' });
    });

    test('保留期間被別人處理掉的卡不算漏接，保留也馬上放開', async () => {
        await start();
        const { id, given } = await handIn();
        expect((await post('commander', '/tasks/' + id + '/transition', { to: 'reopened', note: '缺手機畫面' })).status).toBe(200);
        const before = ((await get(HOLDER, '/desk/daily')).body.helpers.find(h => h.who === given.by)).missed;
        await post(A, '/desk/next');
        await post(B, '/desk/next');
        expect((await log(id)).at(-1)).toMatchObject({ action: 'expire', detail: { offer: 'settled' } });
        offset = 6 * M;
        await post(A, '/desk/next');
        expect((await get(HOLDER, '/desk/daily')).body.helpers.find(h => h.who === given.by).missed).toBe(before);
    });

    test('#990 影片附件過期後，同一支可以再傳：舊紀錄留著，同時兩人只收一份；檔案還在就擋', async () => {
        await start();
        const id = await finished();
        await q('UPDATE aihankapps_hub_tasks SET routine = TRUE, status = $2 WHERE id = $1', [id, 'claimed']);
        const box = (type, body) => { const head = Buffer.alloc(8); head.writeUInt32BE(8 + body.length); head.write(type, 4, 'latin1'); return Buffer.concat([head, body]); };
        const clip = Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom')), box('moov', Buffer.from('index')), box('mdat', Buffer.from('cat'))]);
        const send = who => client.post(API + '/tasks/' + id + '/attachments?filename=clip.mp4').set(auth(who)).set('Content-Type', 'video/mp4').send(clip);
        const first = (await send(A)).body.attachment;
        expect((await send(B)).body).toMatchObject({ error: 'TASK_VIDEO_DUPLICATE', detail: { attachmentId: first.id } });
        await q('UPDATE aihankapps_hub_task_attachments SET data = NULL, removed_at = NOW() WHERE id = $1', [first.id]);
        const both = await Promise.all([send(A), send(B)]);
        expect(both.map(r => r.status).sort()).toEqual([201, 409]);
        const back = both.find(r => r.status === 201).body.attachment;
        expect(back).toMatchObject({ replacesExpired: first.id, message: '取代已過期附件 #' + first.id });
        expect(both.find(r => r.status === 409).body.detail.attachmentId).toBe(back.id);
        expect((await q('SELECT id FROM aihankapps_hub_task_attachments WHERE task_id = $1', [id]))).toHaveLength(2);
    });

    test('完成條件要附圖或輸出、這次沒有新附件：驗收要寫「缺：哪一點」；Mac 不擋', async () => {
        await start();
        const wanting = async () => { const id = await finished(); await q("UPDATE aihankapps_hub_tasks SET acceptance = '三尺寸逐條附輸出' WHERE id = $1", [id]); return id; };
        const attach = (id, at) => q("INSERT INTO aihankapps_hub_task_attachments (task_id, filename, mime, size, data, uploaded_by, created_at) VALUES ($1, 'a.webp', 'image/webp', 1, 'x', 'muse-6', $2)", [id, new Date(at)]);
        for (const who of [A, HOLDER]) {
            const id = await wanting();
            await attach(id, Date.now() - 60 * M); // from before the merge: not new
            await read(who, id);
            const no = await accept(who, id);
            expect(no.status).toBe(409);
            expect(no.body.detail).toMatchObject({ reason: 'say_what_is_missing', field: 'note' });
            expect((await accept(who, id, { note: '功能都過。缺：1280 的結果只有文字' })).status).toBe(200);
        }
        const shown = await wanting();
        await attach(shown, Date.now() + M);
        await read(A, shown);
        expect((await accept(A, shown)).status).toBe(200);
        expect((await accept('commander', await wanting())).status).toBe(200);
    });

    test('起算時間可以直接指定：到期照它算；未來的、已經滿的、沒寫天數的都不收', async () => {
        const at = now() - 60 * M;
        const on = (await start({ firstActAt: at })).body.deputies;
        expect(on).toMatchObject({ firstActAt: at, until: at + 3 * 24 * 60 * M });
        expect((await start({ firstActAt: now() + 60 * M })).status).toBe(400);
        expect((await start({ firstActAt: now() - 4 * 24 * 60 * M })).status).toBe(400);
        expect((await start({ firstActAt: 'x' })).status).toBe(400);
    });

    test('被擋的動作查得到是哪一格，不留寫了什麼', async () => {
        await start();
        const from = encodeURIComponent(new Date(now() - 5 * M).toISOString());
        expect((await post(HOLDER, '/commands', { verb: 'escalate', args: { text: '長'.repeat(501), card: 5 } })).status).toBe(400);
        expect((await post(HOLDER, '/commands', { verb: 'escalate', args: { text: '長'.repeat(501) } })).status).toBe(400);
        const list = (await get('commander', '/desk/refusals?from=' + from)).body.refusals;
        expect(list[0]).toMatchObject({ actor: HOLDER, action: 'command:escalate', code: 'COMMANDER_SHAPE', detail: { reason: 'text_too_long', field: 'text', length: 501, maxLength: 500 } });
        expect(list[1].detail).toMatchObject({ reason: 'extra_fields', extraFields: ['card'] });
        expect(JSON.stringify(list.slice(0, 2))).not.toContain('長');
        expect((await get('muse-9', '/desk/refusals?from=' + from)).status).toBe(403);
    });

    test('看板寫入：讀回來的欄位照抄回去不擋並說明略過什麼；真的要改的照做；退回時每一種都講原因、附照抄能用的範例（12/30）', async () => {
        await start();
        const send = (method, path, body) => client[method](API + path).set(auth(HOLDER)).send(body);
        const base = { title: '每日回報', requirements: '每天回報一次', acceptance: '有回報', kind: 'ops' };
        const open = async (extra = {}) => { const r = await send('post', '/tasks', { ...base, title: '每日回報 ' + Math.random(), ...extra }); expect([r.status, r.body.error, r.body.detail]).toEqual([201, undefined, undefined]); return r.body; };
        const made = await open({ assignee: 'muse-9', routine: true, fromHank: true, waitingFor: 'muse-9', claimedBy: null });
        expect(made.task).toMatchObject({ requirements: '指定：muse-9｜每天回報一次', routine: true, waitingFor: 'muse-9', fromHank: false });
        expect(Object.keys(made.ignoredFields).sort()).toEqual(['fromHank', 'waitingFor']);
        expect((await open({ claimedBy: 'muse-9' })).task.requirements).toContain('指定：muse-9');
        expect((await open({ kind: 'code', assignee: 'muse-9', reviewer: 'muse-8' })).task).toMatchObject({ coder: 'muse-9', reviewer: 'muse-8' });
        const plain = await open();
        expect(plain.ignoredFields).toBeUndefined();
        const bad = async (method, path, body) => { const r = await send(method, path, body); expect([r.status, r.body.error]).toEqual([400, 'TASK_SHAPE']); return r.body.detail; };
        for (const [extra, field] of [[{ kind: undefined }, 'kind'], [{ kind: 'content' }, 'kind'], [{ priority: 'high' }, 'priority'], [{ coder: 'muse-9' }, 'coder'], [{ kind: 'code', coder: 'muse-9' }, 'reviewer'],
            [{ kind: 'code', coder: 'muse-9', reviewer: 'muse-9' }, 'reviewer'], [{ kind: 'code', coder: 'x' }, 'coder'], [{ reviewer: 'x' }, 'reviewer'], [{ assignee: 'x' }, 'assignee'], [{ routine: 'yes' }, 'routine'],
            [{ requirements: '執行：muse-8', assignee: 'muse-9' }, 'assignee'], [{ title: undefined }, 'title']]) {
            const detail = await bad('post', '/tasks', { ...base, ...extra });
            expect(detail).toMatchObject({ field, reason: expect.any(String) });
            if (detail.fix) expect((await send('post', '/tasks', { ...detail.example, title: '照抄 ' + Math.random(), assignAnyway: '測試' })).status).toBe(201);
        }
        // Blocked: 「等誰」 written under the printed name is what waitingOn means; the reason becomes the note.
        const id = made.task.id;
        await q("UPDATE aihankapps_hub_tasks SET status = 'claimed', claimed_by = 'muse-9' WHERE id = $1", [id]);
        const stuck = await send('post', '/tasks/' + id + '/transition', { to: 'blocked', waitingFor: 'Mac', blockedReason: '等 Mac 錄音；等誰：Mac；等什麼：處理；再看：01/03 09:00' });
        expect(stuck.body).toMatchObject({ task: { status: 'blocked', waitingOn: 'mac', blockedReason: '等 Mac 錄音；等誰：Mac；等什麼：處理；再看：01/03 09:00' } });
        expect(stuck.body.ignoredFields).toBeUndefined();
        expect((await send('patch', '/tasks/' + id, { waitingFor: 'hank', reason: '改等 Hank' })).body.task).toMatchObject({ waitingOn: 'hank' });
        const swapped = await send('patch', '/tasks/' + id, { assignee: 'muse-8', waitingFor: 'muse-8', reason: '換人' });
        expect(swapped.body).toMatchObject({ task: { claimedBy: 'muse-8' }, ignoredFields: { waitingFor: expect.stringContaining('note') } });
        expect(await bad('patch', '/tasks/' + id, { waitingFor: 'muse-7', reason: '等他' })).toMatchObject({ reason: 'nothing_to_change', fix: expect.stringContaining('waitingOn') });
        expect((await bad('post', '/tasks/' + id + '/transition', { to: 'blocked', note: 'x；等誰：Mac；等什麼：處理；再看：01/03 09:00', waitingOn: 'muse-7' })).fix).toContain('note');
        expect((await bad('post', '/tasks/' + id + '/transition', { to: 'claimed', note: 'x', coder: 'muse-7' })).fix).toContain('PATCH');
        const list = (await get('commander', '/desk/refusals?from=' + encodeURIComponent(new Date(now() - 5 * M).toISOString()))).body.refusals;
        expect(list.filter(x => x.action === 'create' && x.code === 'TASK_SHAPE').every(x => x.detail.reason && x.detail.field)).toBe(true);
    });

    test('Hank 的程式卡送審、程式卡轉等 Mac：狀態照轉，回答裡多一句提醒，每天的數字查得到', async () => {
        const make = async (title, status = 'coding', kind = 'code') => {
            const id = Number((await q(`INSERT INTO aihankapps_hub_tasks (title, requirements, acceptance, kind, status, claimed_by, coder, reviewer, created_by)
                VALUES ($1, '改畫面', '能用', $3, $2, 'muse-5', 'muse-5', 'muse-6', 'commander') RETURNING id`, [title, status, kind]))[0].id);
            await q("INSERT INTO aihankapps_hub_task_events (task_id, actor, from_status, to_status) VALUES ($1, 'muse-5', 'open', $2)", [id, status]);
            return id;
        };
        const move = async (actor, id, body) => { const r = await post(actor, '/tasks/' + id + '/transition', body); expect(r.status).toBe(200); return r.body.task; };
        const submit = id => move('muse-5', id, { to: 'reviewing', prUrl: 'https://github.com/example/demo/pull/' + (9000 + id) });
        const done = async id => q("UPDATE aihankapps_hub_tasks SET status = 'cancelled' WHERE id = $1", [id]); // one card in hand at a time
        const bare = await make('Hank #700 改標題'), told = await submit(bare);
        expect(told).toMatchObject({ status: 'reviewing', fromHank: true, reminders: [{ code: 'looks_like', missing: ['「做完長這樣」留言'] }] });
        await done(bare);
        const good = await make('Hank #701 改標題');
        await post('muse-6', '/tasks/' + good + '/note', { note: '做完長這樣：我是驗的人，不算' });
        await post('muse-5', '/tasks/' + good + '/note', { note: '做完長這樣：草圖 附件 123。正常：3 支。沒有資料：寫還沒有。最容易弄錯：同名。原話逐句對過' });
        expect((await submit(good)).reminders).toBeUndefined();
        await done(good);
        const plain = await make('改標題');
        expect(await submit(plain)).toMatchObject({ fromHank: false });
        expect((await read('muse-5', plain)).body.task.reminders).toBeUndefined();
        await done(plain);

        const wait = async (title, note, status = 'claimed', kind = 'code') => { const id = await make(title, status, kind), t = await move('muse-5', id, { to: 'blocked', note: note + '；等誰：Mac；等什麼：處理；再看：01/03 09:00', waitingOn: 'mac' }); await done(id); return [id, (t.reminders || []).map(r => r.code)]; };
        const [asked1, codes] = await wait('改中樞警示頁', '接了，等處理');
        expect(codes).toEqual(['mac_work']);
        expect((await wait('改中樞登入頁', '等 Mac'))[1]).toEqual([]);
        expect((await wait('補錄音', '等 Mac 錄音'))[1]).toEqual([]);
        expect((await wait('查數字', '等 Mac', 'claimed', 'ops'))[1]).toEqual([]);
        const flowNow = (await get(HOLDER, '/desk/daily')).body.flow;
        expect(flowNow.reminded).toEqual({ looksLike: [bare], macWork: [asked1] });
        expect(flowNow.baseline.hank).toMatchObject({ count: 14, medianHours: 1.6, returned: 4 });
    });

    test('提醒算不出來也不影響轉狀態', async () => {
        const flow = require('../../aihankapps-hub-desk-flow'), lines = [];
        const broken = { query: async () => { throw new Error('offline'); } };
        expect(await flow.remind(broken, { id: 1, kind: 'code', title: 'Hank #1' }, 'muse-5', { from: 'coding', to: 'reviewing' }, { error: line => lines.push(line) })).toBeNull();
        expect(lines).toHaveLength(1);
    });

    test('結案的 Hank 卡和 Dot 自修算進當天', async () => {
        const before = (await get(HOLDER, '/desk/daily')).body.flow;
        for (const title of ['Hank #702 趨勢圖', 'Dot 自修：fix(a)']) { const id = await finished({ title }); await read(HOLDER, id); expect((await accept(HOLDER, id)).status).toBe(200); }
        const after = (await get(HOLDER, '/desk/daily')).body.flow;
        expect([after.hank.count - before.hank.count, after.dot.count - before.dot.count]).toEqual([1, 1]);
    });

    test('舊版程式用同一個資料庫照常跑：新欄位可以空著', async () => {
        const row = (await q("INSERT INTO aihankapps_hub_commands (verb, args, requested_by, created_at) VALUES ('muse.wake', '{}', 'muse-11', NOW()) RETURNING sender_role"))[0];
        expect(row.sender_role).toBeNull();
    });
});
