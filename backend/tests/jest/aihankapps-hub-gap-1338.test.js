/* global describe, test, expect, jest */
'use strict';
// 看板 #1338：每日回歸報告。沒跑/讀不到/已派工未成品不算過；總數與過幾項看「類別」數字，
// 不拿 rows 筆數當總數（rows 裡過的只列平台×動作）。全部假資料。
const fs = require('fs'), path = require('path'), express = require('express');
const request = require('./helpers/local-supertest');
const { openTab, El } = require('./helpers/mini-dom');
const ops = require('../../aihankapps-hub-ops'), mailbox = require('../../aihankapps-hub-mailbox');
const read = f => fs.readFileSync(path.join(__dirname, '../../aihankapps-hub', f), 'utf8');
const NOW = Date.parse('2026-12-29T15:30:00+08:00');
// 故意放一個失敗＋一個缺輪：「缺」已含「在等」（Mac 16:37），查了 10、缺 3（沒過 1＋沒跑 1＋在等 1）、已派工 1
const BAD = { v: 1, '時間': '2026-12-29T15:25:00+08:00',
    '類別': [{ '類別': '平台×動作', '查了': 4, '缺': 0, '已補': 1, '已派工': 0, '在等': 0, '讀不到': 0 },
             { '類別': '例行產出', '查了': 6, '缺': 3, '已補': 0, '已派工': 1, '在等': 1, '讀不到': 0 }],
    rows: [
        { id: 'fake-a', '名稱': '假失敗項', '類別': '例行產出', '應該是': '10', '實際是': '8', '差': '少 2', '狀態': '沒過', '負責人': 'muse-1', '卡號': 1338, '證據': '#tasks-1321', '時間': '2026-12-29T16:31:28+08:00' },
        { id: 'deputy-muse-9', '名稱': '副手今天 0 件', '類別': '例行產出', '應該是': '1', '實際是': '0', '差': '沒跑', '狀態': '沒跑', '負責人': 'muse-2', '卡號': 1338, '證據': '', '時間': '' },
        { id: 'fake-doing-1', '名稱': '假已派工未成品', '類別': '例行產出', '應該是': '', '實際是': '', '差': '已派工還沒成品', '狀態': '正在做', '負責人': '', '卡號': 1321, '證據': '', '時間': '15:20' },
        { id: 'fake-doing-2', '名稱': '假在等', '類別': '例行產出', '應該是': '', '實際是': '', '差': '在等', '狀態': '正在做', '負責人': '#1321', '卡號': 1321, '證據': '', '時間': '15:20' },
        { id: 'fake-ok', '名稱': '假平台動作', '類別': '平台×動作', '應該是': '', '實際是': '', '差': '', '狀態': '過', '負責人': 'muse-3', '卡號': null, '證據': '', '時間': '15:20' }] };
const GOOD = { ...BAD, '類別': BAD['類別'].map(c => ({ ...c, '缺': 0, '已派工': 0, '在等': 0 })),
    rows: BAD.rows.map(r => ({ ...r, '狀態': '過', '差': '' })) };

describe('#1338 server', () => {
    async function setup() {
        const data = [], secret = 'fake-only-jwt-secret-for-gap-tests', pool = { query: async (sql, args = []) => {
            sql = sql.replace(/\s+/g, ' ').trim();
            if (/^INSERT/.test(sql)) { const r = { id: data.length + 1, kind: args[0], payload: JSON.parse(args[1]), at: args[2] }; data.push(r); return { rows: [r] }; }
            return { rows: /^SELECT/.test(sql) ? data.filter(r => r.kind === args[0]).slice(-1) : [] };
        } };
        const app = express(), router = express.Router();
        ops.mount(router, { getPool: () => pool, secret, version: '1', isAdmin: async () => false, disabled: new Set(), now: () => NOW, log: { error: jest.fn() } });
        app.use('/h', router); const client = await request(app), as = a => ({ Authorization: 'Bearer ' + mailbox.passcode(secret, a, '1') });
        return { put: (b, a = 'console') => client.post('/h/ops/ingest/gap-scan').set(as(a)).send(b),
                 get: h => client.get('/h/ops/gap-scan').set(h || as('muse-3')) };
    }
    test('only the console writes; a failure and a missing run stay red with owners, fixed turns green', async () => {
        const { put, get } = await setup();
        await get({ Authorization: 'x' }).expect(401); expect((await get().expect(200)).body.gap).toBeNull();
        await put(BAD, 'muse-3').expect(403); await put(BAD).expect(201);
        await put({ ...BAD, rows: [{ ...BAD.rows[0], '狀態': 'other' }] }).expect(400);
        const { gap } = (await get().expect(200)).body;
        // 總數 10 看類別；過 = 10 - 缺3 - 已派工1 = 6（缺已含在等，不減兩次），沒跑不算過
        expect(gap.summary).toMatchObject({ total: 10, passed: 6, failed: 1, notRun: 1, doing: 2, red: 2 });
        expect(gap.summary.passed + gap.summary.failed + gap.summary.notRun + gap.summary.doing).toBe(gap.summary.total);
        expect(gap.rows[0]).toMatchObject({ '狀態': '沒過', '負責人': 'muse-1', '卡號': 1338 });
        // 標題數字＝清單各狀態件數（過的 rows 只列平台×動作，不比）
        const count = st => gap.rows.filter(r => r['狀態'] === st).length;
        expect(gap.summary.failed).toBe(count('沒過') + count('讀不到'));
        expect(gap.summary.notRun).toBe(count('沒跑')); expect(gap.summary.doing).toBe(count('正在做'));
        await put(GOOD).expect(201);
        const fixed = (await get().expect(200)).body.gap;
        expect(fixed.summary).toMatchObject({ total: 10, passed: 10, failed: 0, notRun: 0, doing: 0, red: 0 });
    });
});

describe('#1338 Mac 16:37 驗算', () => {
    test('145 項：過 136、正在做 8、沒過＋沒跑 1，五數相加 145', () => {
        const rows = [{ id: 'r1', '名稱': '假沒過', '類別': 'x', '狀態': '沒過', '負責人': 'muse-1', '卡號': 1321, '證據': '#tasks-1321', '時間': '2026-12-29T16:31:28+08:00' },
            ...Array.from({ length: 8 }, (_, i) => ({ id: 'd' + i, '名稱': '假正在做' + i, '類別': 'x', '狀態': '正在做', '負責人': '', '卡號': 1321, '證據': '', '時間': '' }))];
        const scan = ops.cleanGapScan({ v: 1, '時間': '2026-12-29T16:31:28+08:00',
            '類別': [{ '類別': '全部', '查了': 145, '缺': 7, '已補': 0, '已派工': 2, '在等': 6, '讀不到': 0 }], rows });
        const s = ops.gapSummary(scan, NOW);
        expect(s).toMatchObject({ total: 145, passed: 136, doing: 8, failed: 1, notRun: 0 });
        expect(s.passed + s.failed + s.notRun + s.doing).toBe(145);
        expect(scan.rows.filter(r => r['狀態'] === '正在做')).toHaveLength(8); // 在等 6＋已派工 2 都列正在做，後端收
    });
});

describe('#1338 Dot 矛盾漏報', () => {
    const one = (row, cat) => ops.gapSummary(ops.cleanGapScan({ v: 1, '時間': '2026-12-29T17:00:00+08:00',
        '類別': [{ '類別': 'x', '查了': 1, '缺': 0, '已補': 0, '已派工': 0, '在等': 0, '讀不到': 0, ...cat }], rows: [row] }), NOW);
    test('列標沒跑、分類缺漏計：保守列紅不算過', () => {
        const s = one({ id: 'a', '名稱': '假', '狀態': '沒跑', '負責人': 'muse-1' }, {});
        expect(s).toMatchObject({ total: 1, passed: 0, notRun: 1, red: 1 });
    });
    test('列標讀不到、分類讀不到=1但缺=0：保守列紅不算過', () => {
        const s = one({ id: 'a', '名稱': '假', '狀態': '讀不到', '負責人': 'muse-1' }, { '讀不到': 1 });
        expect(s).toMatchObject({ total: 1, passed: 0, failed: 1, red: 1 });
    });
    test('反例：分類與逐列一致時照公式，標題＝清單件數', () => {
        const s = one({ id: 'a', '名稱': '假', '狀態': '過', '負責人': 'muse-1' }, {});
        expect(s).toMatchObject({ total: 1, passed: 1, failed: 0, notRun: 0, red: 0 });
    });
});

describe('#1338 page', () => {
    // 看板卡 1359：每日回歸報告改走監控｜每日回歸／缺口掃描子頁（hub-app.js 的 viewGap 畫進 #view），
    // hub-gap.js 不再自動掛在總覽上方；以下三例改直接對 host 叫 HubGap.load（就是子頁的畫法），
    // 內容斷言不變，藏/露的捲動錨定機制隨舊掛載退役（返回捲動見 scroll-restore 測試）。
    test('headline counts, red rows first with owner, passes collapsed', async () => {
        const tab = openTab({ ids: ['view'], now: () => NOW,
            fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, gap: { ...BAD, summary: ops.gapSummary(BAD, NOW) } }) }),
            globals: { MutationObserver: class { observe() {} } } })
            .load(read('hub-gap.js'));
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        const root = tab.get('view'), box = tab.document.querySelector('.gap-report');
        expect(box.parentElement).not.toBe(root); // 報告在 #view 外，總覽重畫清不掉、位置先佔好
        expect(box.hidden).toBe(true); // 看板卡 1359：總覽上不顯示，改走監控子頁
        await tab.window.HubGap.load(box);
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        expect(box.querySelector('.gap-headline').textContent).toBe('今天 10 項、過 6 項、沒過 1 項、沒跑 1 項、正在做 2 項');
        const red = box.querySelector('.gap-red').querySelectorAll('.gap-row');
        expect(red.map(r => r.querySelector('.gap-tag').textContent)).toEqual(['沒跑', '沒過', '正在做']); // 總覽只露前 3 件，正在做排沒過後
        expect(red[1].textContent).toContain('差在哪：少 2'); expect(red[1].textContent).toContain('誰在修：muse-1（看板卡 1338）');
        expect(box.textContent).not.toContain('（#'); // 括號內不放裸編號
        expect(box.querySelector('.gap-all summary').textContent).toContain('看全部 5 件');
        expect(box.textContent).toContain('看板卡 1321'); expect(box.textContent).not.toContain('誰在修：#1321');
        expect(box.querySelector('.gap-all summary').textContent).toContain('▸');
        expect(box.textContent).not.toContain('收合');
        expect(box.querySelector('.gap-green summary').textContent).toContain('過的 1 項');
        // 時間寫 12/29 16:31；證據 #tasks-1321 變可點的「看板卡 1321」
        expect(box.textContent).toContain('16:31 查的'); expect(box.textContent).not.toContain('最近跑'); expect(box.textContent).not.toContain('2026-12-29T16:31');
        const link = box.querySelector('.gap-evidence');
        expect(link.textContent).toBe('看板卡 1321'); expect(link.href).toBe('#tasks-1321');
        expect(box.textContent).not.toContain('#tasks-1321');
        // 看全部/過的按鈕至少 56 高
        expect(read('hub-gap.css')).toMatch(/\.gap-all>summary,\.gap-green>summary\{min-height:56px/);
        expect(read('hub-gap.css')).not.toMatch(/\.gap-all summary,/); // 蓋掉 flex 會讓字貼頂
        expect(read('hub-gap.css')).toMatch(/\.gap-evidence\{[^}]*min-height:44px/); // 連結可點範圍加大
        // 看板卡 1359：報告改走監控子頁，總覽上一直藏著；藏/露的捲動錨定問題隨舊掛載退役，
        // 返回捲動由 hub-app.js 的 settleViewScroll 負責（見 scroll-restore 測試）。
        tab.window.scrollY = 300;
        tab.window.location.hash = '#alerts'; expect(box.hidden).toBe(true);
        expect(tab.window.scrollY).toBe(300);
        root.replaceChildren(); // 總覽重畫
        tab.window.location.hash = '#overview';
        expect(box.hidden).toBe(true); expect(tab.window.scrollY).toBe(300);
        expect(tab.document.querySelector('.gap-report')).toBe(box);
    });
});
describe('#1338 Dot 複核三例＋去重', () => {
    const cat = over => [{ '類別': 'x', '查了': 1, '缺': 0, '已補': 0, '已派工': 0, '在等': 0, '讀不到': 0, ...over }];
    test('①分類讀不到1、rows 空：不算過、列紅寫原因', () => {
        const s = ops.gapSummary(ops.cleanGapScan({ v: 1, '時間': '2026-12-29T17:00:00+08:00', '類別': cat({ '讀不到': 1 }), rows: [] }), NOW);
        expect(s).toMatchObject({ total: 1, passed: 0, failed: 1, red: 1 });
        expect(s.warnings.join()).toContain('讀不到');
    });
    test('②分類缺1、rows 空：標題沒過1且有原因，不寫沒有沒過', () => {
        const s = ops.gapSummary(ops.cleanGapScan({ v: 1, '時間': '2026-12-29T17:00:00+08:00', '類別': cat({ '缺': 1 }), rows: [] }), NOW);
        expect(s).toMatchObject({ total: 1, passed: 0, failed: 1, red: 1 });
        expect(s.warnings.join()).toContain('沒列出');
    });
    test('③昨天完整通過、今天讀：過期列紅、不算今天過', () => {
        const s = ops.gapSummary(ops.cleanGapScan({ v: 1, '時間': '2026-12-28T17:00:00+08:00', '類別': cat({}),
            rows: [{ id: 'a', '名稱': '假', '狀態': '過', '負責人': 'muse-1' }] }), NOW);
        expect(s).toMatchObject({ total: 1, passed: 0, notRun: 1, red: 1, stale: true, day: '2026-12-28' });
        expect(s.warnings.join()).toContain('已過期');
    });
    test('④同 ID 重複列去重，總數不誤增', () => {
        const row = { id: 'a', '名稱': '假', '狀態': '過', '負責人': 'muse-1' };
        const scan = ops.cleanGapScan({ v: 1, '時間': '2026-12-29T17:00:00+08:00', '類別': cat({}), rows: [row, { ...row }] });
        expect(scan.rows).toHaveLength(1);
        expect(ops.gapSummary(scan, NOW)).toMatchObject({ total: 1, passed: 1, red: 0 });
    });
    test('正常對照：今天、分類逐列一致照常過', () => {
        const s = ops.gapSummary(ops.cleanGapScan({ v: 1, '時間': '2026-12-29T17:00:00+08:00', '類別': cat({}),
            rows: [{ id: 'a', '名稱': '假', '狀態': '過', '負責人': 'muse-1' }] }), NOW);
        expect(s).toMatchObject({ total: 1, passed: 1, red: 0, stale: false, warnings: [] });
    });
    test('畫面：缺明細與過期都寫原因、不寫沒有沒過', async () => {
        const gap = { v: 1, '時間': '2026-12-28T17:00:00+08:00', '類別': cat({ '缺': 1 }), rows: [] };
        gap.summary = ops.gapSummary(gap, NOW);
        const tab = openTab({ ids: ['view'], now: () => NOW,
            fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, gap }) }),
            globals: { MutationObserver: class { observe() {} } } }).load(read('hub-gap.js'));
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        const box = tab.document.querySelector('.gap-report');
        await tab.window.HubGap.load(box);
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        expect(box.textContent).toContain('12/28 17:00 的資料');
        expect(box.textContent).toContain('已過期');
        expect(box.textContent).toContain('清單沒有列出明細');
        expect(box.textContent).not.toContain('今天沒有沒過或沒跑');
    });
});

describe('看板卡 1347 數字核對一行', () => {
    const check = (checked, unchecked, rows) => ({ at: '2026-12-29T16:08:30Z', checked, unchecked, ok: true, rows });
    test('三份彙總查了 N 差 M，點開逐列看差在哪；沒核對不算都對', async () => {
        const gap = { ...BAD, summary: ops.gapSummary(BAD, NOW),
            invariantCheck: check(1, 1, [
                { id: 'I6', name: '沒跑的都有負責人', written: 0, computed: 0, diff: 0, owner: 'muse-35', ok: true, detail: '沒跑 0 列' },
                { id: 'I7', name: '回歸清單逐列重算', written: null, computed: null, diff: null, owner: 'muse-35', ok: false, unchecked: true, detail: '沒有第二個來源（summary），沒核對' },
                { id: 'summary', name: '數字核對', written: 1, computed: 1, diff: 0, owner: 'muse-17', ok: true, detail: '查了 1 項、都對、沒核對 1 項' }]) };
        const video = check(2, 0, [
            { id: 'I1', name: '影片產出', written: 120, computed: 120, diff: 0, owner: 'muse-30', ok: true, detail: 'diff=0' },
            { id: 'I1', name: '影片產出 2026-12-26', written: 24, computed: 25, diff: -1, owner: 'muse-30', ok: false, detail: 'reported=24 recorded=25 diff=1' },
            { id: 'summary', name: '數字核對', written: 2, computed: 1, diff: 1, owner: 'muse-17', ok: false, detail: '查了 2 項、差 1 項' }]);
        const social = check(1, 0, [
            { id: 'I3', name: '社團人數', written: 8, computed: 8, diff: 0, owner: 'muse-11', ok: true, detail: 'recorded=8 breakdown sum=8 external=8' },
            { id: 'summary', name: '數字核對', written: 1, computed: 1, diff: 0, owner: 'muse-17', ok: true, detail: '查了 1 項、都對' }]);
        const tab = openTab({ ids: ['view'], now: () => NOW,
            fetch: async url => ({ ok: true, status: 200, json: async () => (
                String(url).includes('video-line') ? { success: true, videoLine: { invariantCheck: video } }
                : String(url).includes('social') ? { success: true, social: { group: { invariantCheck: social } } }
                : { success: true, gap }) }),
            globals: { MutationObserver: class { observe() {} } } }).load(read('hub-gap.js'));
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        const box = tab.document.querySelector('.gap-report');
        await tab.window.HubGap.load(box);
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        const inv = box.querySelector('.gap-invariant');
        expect(inv).not.toBeNull();
        expect(inv.querySelector('summary').textContent).toContain('數字核對：查了 4 項、差 1 項、沒核對 1 項');
        expect(inv.textContent).toContain('影片產出 2026-12-26');
        expect(inv.textContent).toContain('12/26 影片：總表寫 24 支，紀錄 25 支，差 1 支｜負責 muse-30');
        expect(inv.textContent).toContain('沒核對：沒有第二份資料可比');
        expect(inv.textContent).toContain('社團人數');
        expect(inv.textContent).toContain('對：8 人');
        // at 是世界時間 16:08Z，畫面要台北 00:08，不得出現 16:08
        expect(inv.textContent).toContain('00:08 查的');
        expect(inv.textContent).not.toContain('16:08');
        // 給 Hank 看的字不露英文程式欄位
        expect(inv.textContent).not.toContain('reported=');
        expect(inv.textContent).not.toContain('recorded=');
        expect(inv.textContent).not.toContain('diff=');
        expect(read('hub-gap.css')).toMatch(/\.gap-invariant>summary\{min-height:56px/);
    });
    test('看板卡 1613：open＝0 寫對得上原因、open 大於 0 寫還差幾支', async () => {
        const video = check(2, 0, [
            { id: 'I1', name: '影片產出 2026-12-28', written: 12, computed: 40, diff: 0, open: 0, why: '截稿後晚交 3 支，沒有少交',
              owner: 'muse-30', ok: true, detail: '對得上：截稿後晚交 3 支，沒有少交' },
            { id: 'I1', name: '影片產出 2026-12-29', written: 8, computed: 10, diff: 2, open: 2, why: '附件 111、222 沒解釋',
              owner: 'muse-30', ok: false, detail: '還差 2 支：附件 111、222 沒解釋' },
            { id: 'summary', name: '數字核對', written: 2, computed: 1, diff: 1, owner: 'muse-17', ok: false, detail: '查了 2 項、差 1 項' }]);
        const tab = openTab({ ids: ['view'], now: () => NOW,
            fetch: async url => ({ ok: true, status: 200, json: async () => (
                String(url).includes('video-line') ? { success: true, videoLine: { invariantCheck: video } }
                : { success: true, gap: { ...BAD, summary: ops.gapSummary(BAD, NOW) } }) }),
            globals: { MutationObserver: class { observe() {} } } }).load(read('hub-gap.js'));
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        const box = tab.document.querySelector('.gap-report');
        await tab.window.HubGap.load(box);
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        const inv = box.querySelector('.gap-invariant');
        expect(inv.textContent).toContain('對得上：截稿後晚交 3 支，沒有少交');
        expect(inv.textContent).toContain('還差 2 支（附件 111、222 沒解釋）');
        expect(inv.textContent).not.toContain('差 28 支');
    });
    test('三份都沒有 invariantCheck 時不畫假的一行', async () => {
        const tab = openTab({ ids: ['view'], now: () => NOW,
            fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, gap: { ...BAD, summary: ops.gapSummary(BAD, NOW) } }) }),
            globals: { MutationObserver: class { observe() {} } } }).load(read('hub-gap.js'));
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        const box = tab.document.querySelector('.gap-report');
        await tab.window.HubGap.load(box);
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        expect(tab.document.querySelector('.gap-invariant')).toBeNull();
    });
});
