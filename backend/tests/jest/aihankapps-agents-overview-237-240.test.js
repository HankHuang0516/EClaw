/**
 * 看板 #289 續做（Hank #237＋#240）: 右側總攬欄（與星圖同高、用量表固定高度內部捲動、
 * 說明改 hover/focus/click 浮窗、最近動態篇幅加大）與最近動態每筆任務狀況簡述。
 * Synthetic data only. 先寫斷言、舊版跑紅，再實作跑綠。
 */
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const NOW = Date.UTC(2026, 11, 19, 4, 0, 0);
const MIN = 60000, HOUR = 3600000;
const ATTACK = '<img src=x onerror="alert(1)">';
const SECRET = 'SECRET_TASK_TITLE_do_not_copy';

const SHARED = path.resolve(__dirname, '../../public/AiHankApps/shared/agents-constellation.js');
const CSS = fs.readFileSync(path.resolve(__dirname, '../../public/AiHankApps/shared/agents-constellation.css'), 'utf8');

function hub() {
    const window = {};
    vm.runInNewContext(fs.readFileSync(SHARED, 'utf8'),
        { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
    return window.HubAgents;
}
const A = hub();

const cssRule = sel => { const m = new RegExp('(?:^|\\n)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{[^}]*\\}').exec(CSS); return m ? m[0] : ''; };

const snap = (extra = {}) => ({
    v: 1, asOf: NOW,
    nodes: [
        { id: 'commander', kind: 'commander', label: '總指揮', status: 'working' },
        { id: 'muse-1', kind: 'agent', label: 'muse-1', status: 'working', group: 'Muse', usage: { leftPct: 23, extraLeft: 7000000000 }, work: { done24h: 9, unit: '件' } },
        { id: 'muse-2', kind: 'agent', label: 'muse-2', status: 'waiting', group: 'Muse' },
        { id: 'muse-3', kind: 'agent', label: 'muse-3', status: 'stuck', group: 'Muse', usage: { leftPct: 0 } },
        { id: 'dot', kind: 'agent', label: 'Dot', status: 'idle' },
        { id: 'p-fb', kind: 'platform', label: 'FB', status: 'ok', work: { done24h: 12, unit: '件' } },
    ],
    links: [{ from: 'commander', to: 'muse-2', kind: 'dispatch', perHour: 3 }, { from: 'muse-1', to: 'p-fb', kind: 'assign' }],
    events: [{ at: NOW - MIN, node: 'p-fb', kind: 'listed', text: 'FB 上架 3 件' }],
    ...extra,
});
const task = (extra = {}) => ({ id: 1, title: '任務', status: 'open', assigned: null, claimedBy: null, coder: null, reviewer: null,
    priority: 'P1', updatedAt: NOW, lastEventAt: NOW, events: [], ...extra });
const manyEvents = n => Array.from({ length: n }, (_, i) => ({ at: NOW - i * MIN, node: 'p-fb', kind: 'listed', text: '上架 ' + (i + 1) + ' 件' }));

describe('#237 overview column', () => {
    test('aside is positioned for the tooltip and uses border-box so a matched height lands flush', () => {
        const rule = cssRule('.ag-detail');
        expect(rule).toMatch(/position:\s*relative/);
        expect(rule).toMatch(/box-sizing:\s*border-box/);
        expect(cssRule('.ag-detail.is-matched')).toMatch(/overflow:\s*auto/);
        expect(cssRule('.ag-detail.is-matched .ag-feed')).toMatch(/max-height:\s*none/);
    });

    test('usage table scrolls inside a fixed height with a sticky header', () => {
        expect(cssRule('.ag-uses')).toMatch(/max-height:\s*104px/);
        expect(cssRule('.ag-uses')).toMatch(/overflow-y:\s*auto/);
        const h = cssRule('.ag-detail .ag-uses-h');
        expect(h).toMatch(/position:\s*sticky/);
        expect(h).toMatch(/top:\s*0/);
        const overview = A.overviewDetail(snap(), 'muse-2');
        expect(overview).toContain('用量：誰還能接工作');
        expect(overview).toContain('<h4 class="ag-uses-h">用量：誰還能接工作</h4>');
        expect(overview).toContain('<div class="ag-uses">');
    });

    test('overview has no resident description paragraph; the legend lives in a hover/focus/click tooltip', () => {
        const overview = A.overviewDetail(snap(), 'muse-2');
        expect(overview).not.toContain('<p class="ag-sub">');
        expect(overview).toContain('class="ag-info"');
        expect(overview).toContain('aria-expanded="false"');
        expect(overview).toContain('aria-controls="ag-tip-overview"');
        expect(overview).toContain('aria-describedby="ag-tip-overview"');
        expect(overview).toContain('<div class="ag-tip" id="ag-tip-overview" role="tooltip" hidden>');
        expect(overview).toContain('紅色發熱＝卡住');
        const pub = A.overviewDetail(snap(), 'muse-2', 'public');
        expect(pub).not.toContain('<p class="ag-sub">');
        expect(pub).toContain('role="tooltip"');
        expect(pub).not.toContain('用量表');
    });

    test('tooltip is anchored top-right and never wider than the viewport', () => {
        const rule = cssRule('.ag-tip');
        expect(rule).toMatch(/position:\s*absolute/);
        expect(rule).toMatch(/right:\s*12px/);
        expect(rule).toMatch(/max-width:\s*min\(320px/);
        expect(rule).toMatch(/z-index:\s*20/);
        expect(cssRule('.ag-tip[hidden]')).toMatch(/display:\s*none/);
    });

    test('tooltip show/hide helpers: hover/focus shows, click pins, close clears', () => {
        const btn = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
            classList: { _s: new Set(), add(v) { this._s.add(v); }, remove(v) { this._s.delete(v); }, contains(v) { return this._s.has(v); } } };
        const tip = { hidden: true };
        expect(A.tipShow(btn, tip)).toBe(true);
        expect(tip.hidden).toBe(false);
        expect(btn.attrs['aria-expanded']).toBe('true');
        expect(btn.classList.contains('is-open')).toBe(true);
        A.tipShow(btn, tip, true);
        expect(btn.attrs['data-pinned']).toBe('1');
        expect(A.tipHide(btn, tip)).toBe(true);
        expect(tip.hidden).toBe(true);
        expect(btn.attrs['aria-expanded']).toBe('false');
        expect(btn.classList.contains('is-open')).toBe(false);
        expect(btn.attrs['data-pinned']).toBeUndefined();
        expect(A.tipShow(null, tip)).toBe(false);
    });

    test('recent feed shows more than the old 12 items', () => {
        const overview = A.overviewDetail(snap({ events: manyEvents(15) }), 'muse-2');
        expect((overview.match(/<li>/g) || []).length).toBe(15);
        const rule = cssRule('.ag-feed');
        expect(rule).toMatch(/max-height:\s*400px/);
        expect(rule).toMatch(/flex:\s*1 1 auto/);
    });

    test('overviewMeasure: 360/390 stack without overlap, 1280 matches the stage with more feed rows than before', () => {
        const m360 = A.overviewMeasure(360), m390 = A.overviewMeasure(390), m1280 = A.overviewMeasure(1280);
        for (const m of [m360, m390]) {
            expect(m.stacked).toBe(true);
            expect(m.bottomDelta).toBeNull();
            expect(m.rows).toBe(5);
            expect(m.rows).toBeGreaterThan(m.rowsBefore);
            expect(m.rowsBefore).toBe(3);
        }
        expect(m1280.stacked).toBe(false);
        expect(m1280.stageH).toBe(706);
        expect(m1280.bottomDelta).toBe(0);
        expect(m1280.rows).toBe(3);
        expect(m1280.rows).toBeGreaterThan(m1280.rowsBefore);
        expect(m1280.rowsBefore).toBe(2);
    });

    test('alignAside: same row sets the aside to the stage height (bottomDelta 0); stacked clears it', () => {
        const fake = (wrapRect, asideRect) => {
            const aside = { style: {}, getBoundingClientRect: () => asideRect,
                classList: { _s: new Set(), add(v) { this._s.add(v); }, remove(v) { this._s.delete(v); }, contains(v) { return this._s.has(v); } } };
            const wrap = { getBoundingClientRect: () => wrapRect };
            return { root: { querySelector: sel => (sel === '.ag-stage-wrap' ? wrap : sel === '.ag-detail' ? aside : null) }, aside };
        };
        const side = fake({ top: 100, height: 780, width: 780 }, { top: 100, height: 400, width: 300 });
        expect(A.alignAside(side.root)).toEqual({ matched: true, stageH: 780, asideH: 780, bottomDelta: 0 });
        expect(side.aside.style.height).toBe('780px');
        expect(side.aside.classList.contains('is-matched')).toBe(true);
        const stacked = fake({ top: 100, height: 336, width: 336 }, { top: 454, height: 400, width: 336 });
        stacked.aside.style.height = '336px';
        stacked.aside.classList.add('is-matched');
        expect(A.alignAside(stacked.root)).toEqual({ matched: false, stageH: 336, asideH: null, bottomDelta: null });
        expect(stacked.aside.style.height).toBe('');
        expect(stacked.aside.classList.contains('is-matched')).toBe(false);
        expect(A.alignAside(null)).toBeNull();
        expect(A.alignAside({ querySelector: () => null })).toBeNull();
    });
});

describe('#240 task summary in recent activity', () => {
    test('waitingFor is derived from existing compact fields only (same rule as the board)', () => {
        expect(A.taskWaiting(task({ status: 'open' }), 'muse-2')).toBe('muse');
        expect(A.taskWaiting(task({ status: 'open', coder: 'muse-3' }), 'muse-2')).toBe('muse-3');
        expect(A.taskWaiting(task({ status: 'coding', coder: 'muse-2' }), 'muse-2')).toBe('muse-2');
        expect(A.taskWaiting(task({ status: 'reviewing', claimedBy: 'muse-2' }), 'muse-2')).toBe('muse-2');
        expect(A.taskWaiting(task({ status: 'verifying', coder: 'muse-2', reviewer: 'muse-10' }), 'muse-2')).toBe('muse-10');
        expect(A.taskWaiting(task({ status: 'awaiting_acceptance', claimedBy: 'muse-2' }), 'muse-2')).toBe('muse-2');
        expect(A.taskWaiting(task({ status: 'blocked', claimedBy: 'muse-2' }), 'muse-2')).toBeNull(); // blockedBy is not in compact tasks
        expect(A.taskWaiting(task({ status: 'accepted', claimedBy: 'muse-2' }), 'muse-2')).toBeNull();
    });

    test('coding task: status, writer, verifier, latest event and who is next', () => {
        const t = task({ id: 197, status: 'coding', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10',
            events: [{ actor: 'muse-2', from: 'claimed', to: 'coding', note: '收到，開始做。PR https://github.com/HankHuang0516/EClaw/pull/999', at: NOW - MIN }] });
        const s = A.taskSummary(t, NOW, 'hub', 'muse-2');
        expect(s).toContain('寫程式中');
        expect(s).toContain('寫：M2');
        expect(s).toContain('驗：M10');
        expect(s).toContain('收到，開始做');
        expect(s).toContain('PR https://github.com/HankHuang0516/EClaw/pull/999');
        expect(s).toContain('下一步等 M2');
    });

    test('blocked task: stuck + latest note, but no invented next-waiter (blockedBy is not in compact tasks)', () => {
        const t = task({ id: 201, status: 'blocked', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10',
            events: [{ actor: 'muse-2', from: 'coding', to: 'blocked', note: '卡住：等值班裁示要不要換做法', at: NOW - MIN }] });
        const s = A.taskSummary(t, NOW, 'hub', 'muse-2');
        expect(s).toContain('卡住');
        expect(s).toContain('卡住：等值班裁示要不要換做法');
        expect(s).not.toContain('下一步等');
    });

    test('awaiting acceptance: status + who holds the acceptance', () => {
        const t = task({ id: 202, status: 'awaiting_acceptance', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10',
            events: [{ actor: 'muse-10', from: 'verifying', to: 'awaiting_acceptance', note: 'E2E 通過，等驗收', at: NOW - MIN }] });
        const s = A.taskSummary(t, NOW, 'hub', 'muse-2');
        expect(s).toContain('等驗收');
        expect(s).toContain('E2E 通過，等驗收');
        expect(s).toContain('下一步等 M2');
    });

    test('task with no events: says so, invents no note and no PR', () => {
        const s = A.taskSummary(task({ id: 203, status: 'claimed', claimedBy: 'muse-2', coder: 'muse-2' }), NOW, 'hub', 'muse-2');
        expect(s).toContain('還沒有事件');
        expect(s).not.toContain('PR');
        expect(s).not.toContain('合併');
    });

    test('public summary: status and latest time only, never who writes/verifies/is assigned/waited on (board 289 rework #3)', () => {
        const t = { id: '•••', title: '××××', status: 'coding', assigned: 'muse-2', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10',
            priority: 'P1', updatedAt: NOW, lastEventAt: NOW - MIN,
            events: [{ actor: '×××', from: 'claimed', to: 'coding', note: '××××××××', at: NOW - MIN }] };
        const s = A.taskSummary(t, NOW, 'public', 'muse-2');
        expect(s).toContain('寫程式中');
        expect(s).toContain('最新：12/19 11:59 有進展');
        expect(s).not.toContain('寫：');
        expect(s).not.toContain('驗：');
        expect(s).not.toContain('指定：');
        expect(s).not.toContain('下一步等');
        expect(s).not.toContain('M2');
        expect(s).not.toContain('M10');
        expect(s).not.toContain('muse-2');
        expect(s).not.toContain('muse-10');
        expect(s).not.toContain('×');
        expect(s).not.toContain('※');
        expect(s).not.toContain('•');
        expect(s).not.toContain(SECRET);
        expect(s).not.toContain('github.com');
        // 沒有事件時也一樣：只有狀態＋「還沒有事件」，不編人。
        const s2 = A.taskSummary({ ...t, events: [] }, NOW, 'public', 'muse-2');
        expect(s2).toContain('寫程式中');
        expect(s2).toContain('還沒有事件');
        expect(s2).not.toContain('寫：');
        expect(s2).not.toContain('下一步等');
        // 中樞版同一筆照常完整。
        const h = A.taskSummary(t, NOW, 'hub', 'muse-2');
        expect(h).toContain('寫：M2');
        expect(h).toContain('驗：M10');
        expect(h).toContain('下一步等 M2');
    });

    test('public body carries none of the workflow markers （寫：/驗：/指定：/下一步等） (board 289 rework #3)', () => {
        const masked = { id: '•••', title: '×'.repeat(40), status: 'verifying', assigned: 'muse-2', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10',
            priority: 'P1', updatedAt: NOW, lastEventAt: NOW - MIN,
            events: [{ actor: '×××', from: 'coding', to: 'verifying', note: '××××××', at: NOW - MIN }] };
        for (const html of [A.overviewDetail(snap(), 'muse-2', 'public', [masked]),
            A.taskFlowHtml([masked], NOW, 'public', 'muse-2'),
            A.taskDetailHtml(masked, NOW, 'public', 'muse-2')]) {
            for (const mark of ['寫：', '驗：', '指定：', '下一步等']) expect(html).not.toContain(mark);
            expect(html).not.toContain('M10');
            expect(html).not.toContain('muse-10');
        }
        // 中樞版同一筆照常完整。
        const hub = A.overviewDetail(snap(), 'muse-2', 'hub', [masked]);
        expect(hub).toContain('寫：M2');
        expect(hub).toContain('驗：M10');
        expect(hub).toContain('下一步等 M10');
    });

    test('task row carries the summary (hover title has the full text, long text is clamped with …)', () => {
        const t = task({ id: 197, status: 'coding', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10',
            events: [{ actor: 'muse-2', from: 'claimed', to: 'coding', note: '收到，開始做。這是一段很長的最新進展說明，超過九十個字之後在列表上要收起來，滑鼠移上去看全文，點進去看明細。', at: NOW - MIN }] });
        const row = A.taskRowHtml(t, NOW, 'hub', 'muse-2');
        expect(row).toContain('class="ag-tsum"');
        expect(row).toContain('title="寫程式中・寫：M2・驗：M10・最新：muse-2');
        expect(row).toContain('…</span>');
        expect(cssRule('.ag-tsum')).toMatch(/-webkit-line-clamp:\s*2/);
        expect(A.taskFlowHtml([task({ id: 5, title: ATTACK, status: 'claimed', claimedBy: 'muse-1' })], NOW)).not.toContain('<img');
        expect(A.taskFlowHtml([task({ id: 5, title: ATTACK, status: 'claimed', claimedBy: 'muse-1',
            events: [{ actor: 'muse-1', from: 'open', to: 'claimed', note: ATTACK, at: NOW }] })], NOW)).not.toContain('<img');
    });

    test('task detail shows the full summary block; empty flow stays empty with no invented summary', () => {
        const t = task({ id: 197, status: 'coding', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10',
            events: [{ actor: 'muse-2', from: 'claimed', to: 'coding', note: '收到，開始做。', at: NOW - MIN }] });
        const detail = A.taskDetailHtml(t, NOW, 'hub', 'muse-2');
        expect(detail).toContain('狀況簡述');
        expect(detail).toContain('寫程式中・寫：M2・驗：M10・最新：muse-2');
        expect(detail).toContain('下一步等 M2');
        expect(A.taskFlowHtml({ visible: true, items: [] }, NOW)).toContain('目前沒有未結案任務');
        expect(A.taskFlowHtml({ visible: true, items: [] }, NOW)).not.toContain('ag-tsum');
        expect(A.taskFlowHtml(null, NOW)).toContain('登入後可看任務');
    });

    test('public flow through the summary path still masks everything', () => {
        const masked = { id: '•••', title: '×'.repeat(SECRET.length + 20), status: 'coding', assigned: 'muse-2', claimedBy: 'muse-2',
            coder: 'muse-2', reviewer: '×××', priority: 'P1', updatedAt: NOW, lastEventAt: NOW - MIN,
            events: [{ actor: '×××', from: 'claimed', to: 'coding', note: '××× https://github.com/x/y/pull/999', at: NOW - MIN }] };
        const html = A.taskFlowHtml([masked], NOW, 'public', 'muse-2');
        expect(html).not.toContain(SECRET);
        expect(html).not.toContain('github.com');
        expect(html).not.toContain('pull/999');
        expect(html).toContain('ag-tsum');
    });
});

describe('#240 overview feed is per-task summaries (not the event list)', () => {
    const feedTasks = () => [
        task({ id: 301, title: '舊卡', status: 'coding', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10',
            lastEventAt: NOW - 3 * HOUR, events: [{ actor: 'muse-2', from: 'claimed', to: 'coding', note: '舊進展', at: NOW - 3 * HOUR }] }),
        task({ id: 302, title: '新卡', status: 'coding', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10',
            lastEventAt: NOW - MIN, events: [{ actor: 'muse-2', from: 'claimed', to: 'coding', note: '新進展', at: NOW - MIN }] }),
        task({ id: 303, title: '沒動態', status: 'claimed', claimedBy: 'muse-2', coder: 'muse-2', lastEventAt: NOW, events: [] }),
    ];
    const rowIds = html => [...html.matchAll(/data-v="(\d+)"/g)].map(m => +m[1]);
    const sumOf = html => (html.match(/class="ag-tsum"[^>]*>([^<]*)</) || [])[1] || '';

    test('overview recent activity lists per-task summaries, not single events', () => {
        const overview = A.overviewDetail(snap(), 'muse-2', 'hub', feedTasks());
        expect(overview).toContain('<h4>最近動態</h4>');
        expect(overview).toContain('新進展');
        expect(overview).toContain('舊進展');
        expect(overview).toContain('還沒有事件');
        expect(overview).toContain('class="ag-tsum"');
        expect(overview).not.toContain('FB 上架 3 件'); // 事件 feed 的單一事件文字不再出現在總覽
        expect(overview).not.toContain('<ol class="ag-feed">');
    });

    test('sorted by latest activity desc; tasks without events go last', () => {
        expect(rowIds(A.overviewDetail(snap(), 'muse-2', 'hub', feedTasks()))).toEqual([302, 301, 303]);
    });

    test('caps at 20 tasks, same cap as the old event feed', () => {
        const many = Array.from({ length: 25 }, (_, i) => task({ id: 400 + i, status: 'coding', claimedBy: 'muse-2', coder: 'muse-2',
            lastEventAt: NOW - i * MIN, events: [{ actor: 'muse-2', from: 'claimed', to: 'coding', note: '進展' + i, at: NOW - i * MIN }] }));
        const overview = A.overviewDetail(snap(), 'muse-2', 'hub', many);
        expect((overview.match(/class="ag-trow/g) || []).length).toBe(20);
        expect(rowIds(overview)[0]).toBe(400);
        expect(rowIds(overview)[19]).toBe(419);
    });

    test('four scenarios each get one feed row with only what the snapshot has', () => {
        // 空狀態：沒有未結案任務
        const empty = A.overviewDetail(snap(), 'muse-2', 'hub', []);
        expect(empty).toContain('目前沒有未結案任務');
        expect(empty).not.toContain('ag-tsum');
        // 無動態任務：簡述寫「還沒有事件」，不編 PR／合併（進度軌的步驟名「等合併」不算簡述內容）
        const noEv = A.overviewDetail(snap(), 'muse-2', 'hub', [task({ id: 303, status: 'claimed', claimedBy: 'muse-2', coder: 'muse-2', events: [] })]);
        expect(sumOf(noEv)).toContain('還沒有事件');
        expect(sumOf(noEv)).not.toContain('PR');
        expect(sumOf(noEv)).not.toContain('合併');
        // 卡住任務：卡住＋最新留言，不編下一步等誰
        const blocked = A.overviewDetail(snap(), 'muse-2', 'hub', [task({ id: 201, status: 'blocked', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10',
            events: [{ actor: 'muse-2', from: 'coding', to: 'blocked', note: '卡住：等值班裁示要不要換做法', at: NOW - MIN }] })]);
        expect(sumOf(blocked)).toContain('卡住');
        expect(sumOf(blocked)).toContain('卡住：等值班裁示要不要換做法');
        expect(sumOf(blocked)).not.toContain('下一步等');
        // 等驗收任務：等驗收＋最新留言＋下一步等誰
        const aw = A.overviewDetail(snap(), 'muse-2', 'hub', [task({ id: 202, status: 'awaiting_acceptance', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10',
            events: [{ actor: 'muse-10', from: 'verifying', to: 'awaiting_acceptance', note: 'E2E 通過，等驗收', at: NOW - MIN }] })]);
        expect(aw).toContain('等驗收');
        expect(aw).toContain('E2E 通過，等驗收');
        expect(aw).toContain('下一步等 M2');
    });

    test('public feed: status and public holders only, no note text, no github link', () => {
        const masked = { id: '•••', title: '×'.repeat(40), status: 'coding', assigned: 'muse-2', claimedBy: 'muse-2', coder: 'muse-2', reviewer: '×××',
            priority: 'P1', updatedAt: NOW, lastEventAt: NOW - MIN,
            events: [{ actor: '×××', from: 'claimed', to: 'coding', note: SECRET + ' https://github.com/x/y/pull/999', at: NOW - MIN }] };
        const overview = A.overviewDetail(snap(), 'muse-2', 'public', [masked]);
        expect(overview).toContain('ag-tsum');
        expect(overview).toContain('寫程式中');
        expect(overview).not.toContain(SECRET);
        expect(overview).not.toContain('github.com');
        expect(overview).not.toContain('pull/999');
    });

    test('a feed row opens the task detail (same hook as the task flow rows)', () => {
        const overview = A.overviewDetail(snap(), 'muse-2', 'hub', feedTasks());
        expect(overview).toContain('data-ag="task" data-v="302"');
        expect(overview).toContain('class="ag-trow');
        const detail = A.taskDetailHtml(feedTasks()[1], NOW, 'hub', 'muse-2');
        expect(detail).toContain('狀況簡述');
        expect(detail).toContain('新進展');
    });

    test('overview feed container scrolls like the old event feed; summaries clamp to two lines (one line in the overview feed, board 289 rework #2)', () => {
        expect(cssRule('.ag-ofeed')).toMatch(/max-height:\s*400px/);
        expect(cssRule('.ag-ofeed')).toMatch(/flex:\s*1 1 auto/);
        expect(cssRule('.ag-detail.is-matched .ag-ofeed')).toMatch(/max-height:\s*none/);
        expect(cssRule('.ag-tsum')).toMatch(/-webkit-line-clamp:\s*2/);
        expect(cssRule('.ag-ofeed .ag-tsum')).toMatch(/-webkit-line-clamp:\s*1/);
        expect(cssRule('.ag-ofeed .ag-trail')).toMatch(/display:\s*none/);
        // 續修（瀏覽器實量）：總覽列收成 2 行——標題 flex-basis:0 與編號／持有人同行、
        // 狀態晶片隱藏（簡述開頭就是狀態泛稱）、列間距 6px；列高 64px、佔位 72px。
        expect(cssRule('.ag-ofeed .ag-ttitle')).toMatch(/flex:\s*1 1 0/);
        expect(cssRule('.ag-ofeed .ag-tstatus')).toMatch(/display:\s*none/);
        expect(cssRule('.ag-ofeed .ag-trow')).toMatch(/gap:\s*6px/);
    });
});
