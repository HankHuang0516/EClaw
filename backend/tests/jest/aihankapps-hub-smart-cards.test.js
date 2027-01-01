/* global describe, test, expect */
'use strict';
// 看板卡 1422（qa-playbook issue 335 之1）：每小時回報智慧卡資料契約與出送前檢查。
// 內容是假的範例；正常六型別、無資料、無權限各一，五種反例要擋下並列缺口。
const cards = require('../../aihankapps-hub-smart-cards');
const { SCHEMA, validateReport, buildReport, freezeReport, withCurrentState } = cards;

const base = (over = {}) => ({
    cardId: 'r1-task', type: 'task', keyword: '智慧卡契約',
    entity: { kind: 'board-task', sourceId: 1422, verified: true },
    snapshot: { at: '2026-12-30T21:00:00+08:00', version: 'v1' },
    owner: 'muse-17', reviewer: 'muse-37',
    doneThisHour: '定契約與出送前檢查', judgement: { reason: '測試原文通過' },
    remaining: '接線與核對', nextStep: 'Dot 核對範例',
    needsHankDecision: false, evidence: [{ kind: 'attachment', id: 1, version: 'v1', sha256: 'aa' }],
    permission: { scope: 'hub', state: 'ok' }, payload: { status: 'claimed' }, ...over,
});
const BODY = '智慧卡契約已定版；語音成品可播；影片成品可播；貼文草稿待審；要問 Hank 一題；庫存數字 35。';
const report = items => {
    const body = items.length > 1 ? BODY : items[0].keyword + '。';
    const clauses = body.split(/[；。]/).filter(Boolean);
    return buildReport({
        reportId: 'hourly-20261230-2100', generatedAt: '2026-12-30T21:00:00+08:00',
        authorSeat: 'muse-11', body,
        matters: items.map((card, i) => ({ matterId: 'm' + i, keyword: card.keyword,
            bodyText: clauses.find(c => c.includes(card.keyword)) || card.keyword, card })),
    });
};
const normal = report([
    base(),
    base({ cardId: 'r1-voice', type: 'voice', keyword: '語音成品', entity: { kind: 'attachment', sourceId: 2, taskId: 1422, verified: true }, payload: { attachmentId: 2, durationSec: 12, transcript: '示意逐字稿', listened: false, sha256: 'bb' } }),
    base({ cardId: 'r1-video', type: 'video', keyword: '影片成品', entity: { kind: 'attachment', sourceId: 3, taskId: 1422, verified: true }, snapshot: { at: '2026-12-30T21:00:00+08:00', version: 'v2' }, evidence: [{ kind: 'attachment', id: 3, version: 'v2', sha256: 'cc' }], payload: { attachmentId: 3, durationSec: 60, version: 'v2', sha256: 'cc', subtitles: '示意字幕' } }),
    base({ cardId: 'r1-post', type: 'post', keyword: '貼文草稿', entity: { kind: 'board-task', sourceId: 1422, verified: true }, payload: { platform: 'threads', copy: '示意文案', status: '待審', version: 'v1' } }),
    base({ cardId: 'r1-decision', type: 'decision', keyword: '要問 Hank', needsHankDecision: true, entity: { kind: 'decision', sourceId: 'decision-42', verified: true }, payload: { decisionId: 42, question: '示意問題？', options: ['A', 'B'], recommendation: 'A' } }),
    base({ cardId: 'r1-metric', type: 'metric', keyword: '庫存數字', entity: { kind: 'attachment', sourceId: 1, taskId: 1422, verified: true }, payload: { value: 35, unit: '支', source: 'attachments:total' } }),
]);
const ATTACH = { 1: { id: 1, task_id: 1422, mime: 'image/png', sha256: 'aa' },
    2: { id: 2, task_id: 1422, mime: 'audio/mpeg', sha256: 'bb' },
    3: { id: 3, task_id: 1422, mime: 'video/mp4', sha256: 'cc' } };
const ctx = {
    resolveEntity: e => e.kind === 'board-task' ? e.sourceId === 1422
        : e.kind === 'attachment' ? [1, 2, 3].includes(e.sourceId)
        : e.kind === 'decision' ? String(e.sourceId) === 'decision-42' || e.sourceId === 42
        : e.kind === 'alert' ? e.sourceId === 'human-demo-1230' : false,
    attachmentInfo: id => ATTACH[id] || null,
    metricValue: source => source === 'attachments:total' ? 35 : null,
};

function pool({ tasks = [1422], attachments = [1, 2, 3], attachmentRows = {}, alerts = ['human-demo-1230'], decisions = [{ id: 42, task_id: 1422, question: '示意問題？', options: '["A","B"]', status: 'open' }], fail = false, failHourly = false } = {}) {
    const history = new Map(), refusals = new Map();
    const state = { hourly: null };
    const query = async (sql, args = []) => {
        if (fail) throw new Error('db down');
        if (sql.includes('COUNT(*)')) return { rows: [{ n: sql.includes('attachments') ? 35 : 1 }] };
        if (sql.includes('FROM aihankapps_hub_tasks')) {
            return { rows: tasks.filter(id => args[0].includes(id))
                .map(id => ({ id, status: 'reviewing' })) };
        }
        if (sql.includes('FROM aihankapps_hub_notes')) {
            return { rows: alerts.filter(ref => args[0].includes(ref)).map(ref => ({ ref, state: 'human' })) };
        }
        if (sql.includes('FROM aihankapps_hub_decisions')) {
            return { rows: decisions.filter(d => args[0].includes(d.id)) };
        }
        if (sql.includes('FROM aihankapps_hub_task_attachments')) {
            return { rows: attachments.filter(id => args[0].includes(id)).map(id => attachmentRows[id] || ATTACH[id] || { id, task_id: 1422, mime: 'image/png' }) };
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_commander_hourly_smart_history')) {
            if (history.has(args[0])) return { rows: [] };
            history.set(args[0], { report_hash: args[5], smart_cards_sha: args[6], report: JSON.parse(args[4]) });
            return { rows: [{ report_id: args[0] }] };
        }
        if (sql.startsWith('SELECT report, smart_cards_sha FROM')) {
            return { rows: history.has(args[0]) ? [{ report: history.get(args[0]).report,
                smart_cards_sha: history.get(args[0]).smart_cards_sha }] : [] };
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_hourly_smart_history')) {
            const h = history.get(args[0]);
            if (h && !h.smart_cards_sha) h.smart_cards_sha = args[1];
            return { rows: [] };
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_commander_hourly (')) {
            if (failHourly) throw new Error('hourly write failed');
            state.hourly = { holder: args[0], body: args[1], updated_at: args[2],
                report_id: args[3], smart_cards: args[4] ? JSON.parse(args[4]) : null,
                smart_cards_sha: args[5] || null };
            return { rows: [state.hourly] };
        }
        if (sql.startsWith('SELECT report_hash')) {
            return { rows: history.has(args[0]) ? [history.get(args[0])] : [] };
        }
        if (sql.startsWith('SELECT refused_at')) {
            return { rows: refusals.has(args[0]) ? [refusals.get(args[0])] : [] };
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_commander_hourly_smart_refusals')) {
            refusals.set(args[0], { refused_at: args[2], passed_at: null });
            return { rows: [] };
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_hourly_smart_refusals')) {
            refusals.get(args[0]).passed_at = args[1];
            return { rows: [] };
        }
        throw new Error('unmocked SQL: ' + sql);
    };
    return { history, refusals, state, query,
        connect: async () => {
            const snap = { history: new Map(history), hourly: state.hourly };
            return { query: async (sql, args) => {
                if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
                if (sql === 'ROLLBACK') { history.clear(); for (const [k, v] of snap.history) history.set(k, v); state.hourly = snap.hourly; return { rows: [] }; }
                return query(sql, args);
            }, release: () => {} };
        } };
}

describe('每小時回報智慧卡契約', () => {
    test('正例六型別通過（語音／影片／貼文／任務／待裁決／一般數字）', () => {
        const r = validateReport(normal, ctx);
        expect(r).toEqual({ ok: true, legacy: false, gaps: [] });
    });
    test('無資料卡通過且明示原因；沒寫原因被擋', () => {
        const ok = validateReport(report([base({
            permission: { scope: 'hub', state: 'no-data' },
            noDataReason: '附件尚未提供', payload: undefined, evidence: [] })]), ctx);
        expect(ok.ok).toBe(true);
        const bad = validateReport(report([base({
            permission: { scope: 'hub', state: 'no-data' }, payload: undefined })]), ctx);
        expect(bad.ok).toBe(false);
        expect(bad.gaps.some(g => g.field === 'noDataReason')).toBe(true);
    });
    test('無權限卡不帶 payload 通過；帶 payload 被擋', () => {
        const ok = validateReport(report([base({
            permission: { scope: 'hank-only', state: 'no-permission' }, payload: undefined, evidence: [] })]), ctx);
        expect(ok.ok).toBe(true);
        const bad = validateReport(report([base({
            permission: { scope: 'hank-only', state: 'no-permission' } })]), ctx);
        expect(bad.ok).toBe(false);
        expect(bad.gaps.some(g => g.field === 'payload')).toBe(true);
    });
    test('反例1 缺欄位被擋並列缺口與負責人', () => {
        const item = base(); delete item.owner;
        const r = validateReport(report([item]), ctx);
        expect(r.ok).toBe(false);
        expect(r.gaps.some(g => g.field === 'owner' && g.owner === 'muse-11')).toBe(true);
    });
    test('反例2 無效引用被擋（關鍵字不在正文＋實體查無）', () => {
        const r = validateReport(report([base({ keyword: '正文沒有這句',
            entity: { kind: 'board-task', sourceId: 999999, verified: true } })]), ctx);
        expect(r.ok).toBe(false);
        expect(r.gaps.some(g => g.field === 'entity')).toBe(true);
    });
    test('反例3 附件未交被擋', () => {
        const r = validateReport(report([base({ type: 'video', keyword: '影片成品',
            payload: { attachmentId: 404, durationSec: 60, version: 'v1' },
            evidence: [{ kind: 'attachment', id: 404 }] })]), ctx);
        expect(r.ok).toBe(false);
        expect(r.gaps.some(g => /未交/.test(g.reason))).toBe(true);
    });
    test('反例4 一般數字誤連任務卡被擋', () => {
        const r = validateReport(report([base({ type: 'metric', keyword: '35',
            entity: { kind: 'board-task', sourceId: 35, verified: true },
            payload: { value: 35, unit: '支', source: 'x' } })]), ctx);
        expect(r.ok).toBe(false);
        expect(r.gaps.some(g => /誤連|裸數字/.test(g.reason))).toBe(true);
    });
    test('反例5 新報告無結構化資料被擋；舊報告 legacy 正常顯示不猜歷史', () => {
        const fresh = validateReport({ schema: SCHEMA, reportId: 'r2',
            generatedAt: '2026-12-30T21:00:00+08:00', body: '純文字', items: [] }, ctx);
        expect(fresh.ok).toBe(false);
        const legacy = validateReport({ legacy: true, body: '舊報告純文字' }, { ...ctx, allowLegacy: true });
        expect(legacy).toEqual({ ok: true, legacy: true, gaps: [] });
    });
    test('歷史快照凍結，現在狀態另讀不覆寫歷史欄位', () => {
        const frozen = freezeReport(normal);
        expect(() => { frozen.items[0].doneThisHour = '改掉'; }).toThrow(TypeError);
        const merged = withCurrentState(frozen, { 'r1-task': {
            fetchedAt: '2026-12-31T09:00:00+08:00', status: 'reviewing', source: 'hub' } });
        expect(merged.items[0].currentState.status).toBe('reviewing');
        expect(merged.items[0].doneThisHour).toBe(frozen.items[0].doneThisHour);
        expect(merged.items[0].snapshot).toEqual(frozen.items[0].snapshot);
        expect(frozen.items[0].currentState).toBeUndefined();
    });
});

describe('接線：出送前檢查、儲存、讀取過濾', () => {
    test('checkReport 查任務與附件表，正例通過、查無實體被擋', async () => {
        expect((await cards.checkReport(pool(), normal)).ok).toBe(true);
        const bad = report([base({ entity: { kind: 'board-task', sourceId: 999999, verified: true } })]);
        const r = await cards.checkReport(pool(), bad);
        expect(r.ok).toBe(false);
        expect(r.gaps.some(g => g.field === 'entity')).toBe(true);
    });
    test('checkReport 讀不到資料庫回 unavailable，不假裝驗過', async () => {
        const r = await cards.checkReport(pool({ fail: true }), normal);
        expect(r.ok).toBe(false);
        expect(r.unavailable).toBe(true);
    });
    test('沒附智慧卡先退一次列缺口，30 分鐘內同一份再送放行留紀錄', async () => {
        const db = pool(), now = Date.parse('2026-12-31T01:00:00+08:00');
        const first = await cards.checkMissing(db, 'muse-11', '正文', now);
        expect(first.detail.reason).toBe('smart_cards_required');
        expect(first.detail.gaps[0].owner).toBe('muse-11');
        const second = await cards.checkMissing(db, 'muse-11', '正文', now + 60000);
        expect(second.note).toContain('這份沒有智慧卡');
        expect(second.gapReport.body).toBe('正文');
        expect(second.gapReport.smartCardsMissing).toBe(true);
        expect(second.gapReport.items).toEqual([]);
        expect(second.gapReport.gaps).toHaveLength(1);
        const third = await cards.checkMissing(db, 'muse-11', '正文', now + 3600000);
        expect(third.detail.reason).toBe('smart_cards_required');
    });
    test('歷史快照只增不改：同 reportId 同內容冪等、不同內容 conflict', async () => {
        const db = pool();
        expect((await cards.saveHistory(db, 'muse-11', normal)).saved).toBe(true);
        expect((await cards.saveHistory(db, 'muse-11', normal)).idempotent).toBe(true);
        const changed = { ...normal, body: normal.body + '改過' };
        expect((await cards.saveHistory(db, 'muse-11', changed)).conflict).toBe(true);
    });
    test('hank-only 卡對非 Hank 讀者不帶 payload', () => {
        const secret = report([base({ permission: { scope: 'hank-only', state: 'ok' } })]);
        const filtered = cards.filterForActor(secret, 'muse-17', undefined, undefined, cards.stampOf(secret));
        expect(filtered.items[0].payload).toBeUndefined();
        expect(filtered.items[0].doneThisHour).toBeUndefined();
        expect(filtered.items[0].evidence).toBeUndefined();
        expect(filtered.items[0].permission.state).toBe('no-permission');
        expect(filtered.body).not.toContain('智慧卡契約');
        expect(cards.filterForActor(secret, 'hank', undefined, undefined, cards.stampOf(secret)).items[0].payload).toEqual({ status: 'claimed' });
    });
    test('withLiveState 現在狀態即時讀，歷史快照不變', async () => {
        const merged = await cards.withLiveState(pool(), normal, Date.parse('2026-12-31T09:00:00+08:00'));
        expect(merged.items[0].currentState.status).toBe('reviewing');
        expect(merged.items[0].doneThisHour).toBe(normal.items[0].doneThisHour);
        expect(normal.items[0].currentState).toBeUndefined();
    });
});

describe('Dot 五組反例 regression', () => {
    test('1 兩項只附一卡被擋逐項列缺；同詞兩次唯一對應', () => {
        const two = buildReport({ reportId: 'r-two', generatedAt: '2026-12-30T21:00:00+08:00',
            authorSeat: 'muse-11', body: '甲事項完成；乙事項完成。',
            matters: [{ matterId: 'a', keyword: '甲事項', bodyText: '甲事項完成', card: base({ keyword: '甲事項' }) },
                { matterId: 'b', keyword: '乙事項', bodyText: '乙事項完成' }] });
        const r = validateReport(two, ctx);
        expect(r.ok).toBe(false);
        expect(r.gaps.some(g => /事項 b.*缺卡/.test(g.reason))).toBe(true);
        const dup = buildReport({ reportId: 'r-dup', generatedAt: '2026-12-30T21:00:00+08:00',
            authorSeat: 'muse-11', body: '重複詞一；重複詞二。',
            matters: [{ matterId: 'a', keyword: '重複詞', occurrence: 1, bodyText: '重複詞一', card: base({ cardId: 'c1', keyword: '重複詞' }) },
                { matterId: 'b', keyword: '重複詞', occurrence: 2, bodyText: '重複詞二', card: base({ cardId: 'c2', keyword: '重複詞' }) }] });
        expect(validateReport(dup, ctx).ok).toBe(true);
        expect(dup.items[0].reference.start).not.toBe(dup.items[1].reference.start);
    });
    test('2 legacy 新報告被擋；no-data 帶假附件被擋', () => {
        expect(validateReport({ legacy: true, body: '新報告' }, ctx).ok).toBe(false);
        const r = validateReport(report([base({ permission: { scope: 'hub', state: 'no-data' },
            noDataReason: '未交', payload: undefined, evidence: [{ kind: 'attachment', id: 1 }] })]), ctx);
        expect(r.ok).toBe(false);
    });
    test('3 假警示／payload 警示不符／自稱 verified 外部型別／錯型空值全被擋', async () => {
        const fakeAlert = report([base({ type: 'decision', keyword: '要問 Hank', needsHankDecision: true,
            entity: { kind: 'decision', sourceId: 999, verified: true },
            payload: { decisionId: 999, question: 'q', options: ['A', 'B'] } })]);
        expect((await cards.checkReport(pool(), fakeAlert)).ok).toBe(false);
        const mismatch = report([base({ type: 'decision', keyword: '要問 Hank', needsHankDecision: true,
            entity: { kind: 'decision', sourceId: 42, verified: true },
            payload: { decisionId: 43, question: 'q', options: ['A', 'B'] } })]);
        expect(validateReport(mismatch, ctx).gaps.some(g => g.field === 'payload.decisionId')).toBe(true);
        const selfClaim = report([base({ type: 'post', keyword: '貼文草稿',
            entity: { kind: 'post-draft', sourceId: 'draft-1', verified: true },
            payload: { platform: 'threads', copy: 'x', status: '待審', version: 'v1' } })]);
        expect((await cards.checkReport(pool(), selfClaim)).ok).toBe(false);
        const wrongTypes = report([base({ owner: 123, reviewer: [],
            snapshot: { at: '2026-12-30T21:00:00+08:00', version: null },
            type: 'voice', keyword: '語音成品', entity: { kind: 'attachment', sourceId: 2, taskId: 1422, verified: true },
            payload: { attachmentId: 3, durationSec: -1, transcript: 'x', listened: 'yes' } })]);
        const r = validateReport(wrongTypes, ctx);
        expect(r.ok).toBe(false);
        for (const f of ['owner', 'reviewer', 'snapshot.version', 'payload.attachmentId', 'payload.durationSec', 'payload.listened'])
            expect(r.gaps.some(g => g.field === f)).toBe(true);
    });
    test('4 hank-only 私密標記不漏到任何欄位與正文；退權後 currentState 不外流', async () => {
        const secret = report([base({ permission: { scope: 'hank-only', state: 'ok' },
            doneThisHour: '私密標記', evidence: [{ kind: 'note', text: '私密標記' }] })]);
        const filtered = cards.filterForActor(secret, 'muse-17', undefined, undefined, cards.stampOf(secret));
        expect(JSON.stringify(filtered)).not.toContain('私密標記');
        const live = await cards.withLiveState(pool(), filtered);
        expect(live.items[0].currentState.status).toBe('unknown');
        expect(JSON.stringify(live)).not.toContain('reviewing');
    });
    test('5 同 ID 跨類型不串狀態；歷史可讀且更新狀態不改快照；寫入失敗回滾', async () => {
        const cross = report([base({ type: 'video', keyword: '影片成品',
            entity: { kind: 'attachment', sourceId: 1422, taskId: 1422, verified: true },
            payload: { attachmentId: 1422, durationSec: 60, version: 'v1' }, evidence: [] })]);
        const merged = await cards.withLiveState(pool(), cross);
        expect(merged.items[0].currentState.status).toBe('unknown');
        const db = pool();
        const out = await cards.saveHourly(db, { holder: 'muse-11', body: normal.body,
            now: Date.now(), report: normal, storedCards: normal });
        expect(out.saved.report_id).toBe(normal.reportId);
        const history = await cards.getHistory(db, normal.reportId);
        expect(history.report.items[0].doneThisHour).toBe(normal.items[0].doneThisHour);
        expect(history.sha).toBe(cards.stampOf(history.report));
        const live = await cards.withLiveState(db, history.report);
        expect(live.items[0].currentState.status).toBe('reviewing');
        expect((await cards.getHistory(db, normal.reportId)).report.items[0].currentState).toBeUndefined();
        const db2 = pool({ failHourly: true });
        await expect(cards.saveHourly(db2, { holder: 'muse-11', body: normal.body,
            now: Date.now(), report: normal, storedCards: normal })).rejects.toThrow('hourly write failed');
        expect(db2.history.size).toBe(0);
        expect(db2.state.hourly).toBeNull();
    });
});

describe('核對未解釋 2 regression', () => {
    test('錯版被擋：snapshot/payload/evidence 版本不一致', () => {
        const wrong = report([base({ type: 'video', keyword: '影片成品',
            entity: { kind: 'attachment', sourceId: 3, taskId: 1422, verified: true },
            snapshot: { at: '2026-12-30T21:00:00+08:00', version: 'v1' },
            evidence: [{ kind: 'attachment', id: 3, version: 'v9' }],
            payload: { attachmentId: 3, durationSec: 60, version: 'v2' } })]);
        const r = validateReport(wrong, ctx);
        expect(r.ok).toBe(false);
        expect(r.gaps.some(g => g.field === 'payload.version' && /錯版/.test(g.reason))).toBe(true);
        expect(r.gaps.some(g => g.field === 'evidence.version' && /錯版/.test(g.reason))).toBe(true);
    });
    test('缺 owner 時缺口負責人 fallback authorSeat／值班', () => {
        const item = base(); delete item.owner;
        const r = validateReport(report([item]), ctx);
        expect(r.ok).toBe(false);
        expect(r.gaps.every(g => typeof g.owner === 'string' && g.owner.length > 0)).toBe(true);
        expect(r.gaps.find(g => g.field === 'owner').owner).toBe('muse-11');
        const noAuthor = buildReport({ reportId: 'r-no-author', generatedAt: '2026-12-30T21:00:00+08:00',
            body: BODY, matters: [{ matterId: 'm0', keyword: item.keyword, bodyText: '智慧卡契約已定版', card: item }] });
        const r2 = validateReport(noAuthor, ctx);
        expect(r2.gaps.every(g => g.owner === 'muse-11')).toBe(true);
    });
describe('Dot 複審四組反例 regression', () => {
    test('1 正文漏宣告第二項被擋（matters 只宣告第一項）', () => {
        const r0 = buildReport({ reportId: 'r-leak', generatedAt: '2026-12-31T03:00:00+08:00',
            authorSeat: 'muse-11', body: '第一項已完成；第二項待裁決。',
            matters: [{ matterId: 'a', keyword: '第一項', bodyText: '第一項已完成', card: base({ keyword: '第一項' }) }] });
        const r = validateReport(r0, ctx);
        expect(r.ok).toBe(false);
        expect(r.gaps.some(g => /第二項待裁決/.test(g.reason) && g.owner === 'muse-11')).toBe(true);
        // 逗號／頓號／空格連寫同樣擋下，不因切分符號繞過漏宣告
        for (const body of ['第一項已完成，第二項待裁決。', '第一項已完成、第二項待裁決。',
            '第一項已完成 第二項待裁決。', '第一項已完成,第二項待裁決。']) {
            const leaked = validateReport(buildReport({ reportId: 'r-leak-sep',
                generatedAt: '2026-12-31T03:00:00+08:00', authorSeat: 'muse-11', body,
                matters: [{ matterId: 'a', keyword: '第一項', bodyText: '第一項已完成', card: base({ keyword: '第一項' }) }] }), ctx);
            expect(leaked.ok).toBe(false);
            expect(leaked.gaps.some(g => /第二項待裁決/.test(g.reason))).toBe(true);
        }
        // 兩項都宣告時逗號連寫通過；數字逗號與空格數字不誤擋
        const full = validateReport(buildReport({ reportId: 'r-full-sep',
            generatedAt: '2026-12-31T03:00:00+08:00', authorSeat: 'muse-11',
            body: '第一項已完成，第二項待裁決；庫存數字 1,197。',
            matters: [{ matterId: 'a', keyword: '第一項', bodyText: '第一項已完成', card: base({ keyword: '第一項' }) },
                { matterId: 'b', keyword: '第二項', bodyText: '第二項待裁決', card: base({ cardId: 'r2-task', keyword: '第二項' }) },
                { matterId: 'c', keyword: '庫存數字', bodyText: '庫存數字 1,197', card: base({ cardId: 'r3-metric', type: 'metric',
                    keyword: '庫存數字', payload: { value: 35, unit: '支', source: 'attachments:total' } }) }] }), ctx);
        expect(full.ok).toBe(true);
    });
    test('2 gapReport 有穩定ID／時間／逐項清單並寫入歷史', async () => {
        const db = pool(), now = Date.parse('2026-12-31T03:00:00+08:00');
        await cards.checkMissing(db, 'muse-11', '甲事項完成；乙事項待辦。', now);
        const second = await cards.checkMissing(db, 'muse-11', '甲事項完成；乙事項待辦。', now + 60000);
        const g = second.gapReport;
        expect(g.reportId).toMatch(/^gap-/);
        expect(g.generatedAt).toBeTruthy();
        expect(g.matters).toHaveLength(2);
        expect(g.gaps[0].owner).toBe('muse-11');
        expect(g.state).toBe('missing');
        const out = await cards.saveHourly(db, { holder: 'muse-11', body: g.body,
            now, report: null, storedCards: g });
        expect(out.saved.report_id).toBe(g.reportId);
        expect(out.saved.body).toBe('甲事項完成；乙事項待辦。');
        const hist = await cards.getHistory(db, g.reportId);
        expect(hist.report.state).toBe('missing');
        expect(hist.report.body).toBe('甲事項完成；乙事項待辦。');
        expect(hist.sha).toBe(cards.stampOf(hist.report));
    });
    test('3 附件類型／版本／雜湊不符、note ref 當裁決、任意999指標全被擋；decision-42 通過', async () => {
        const badVoice = report([base({ type: 'voice', keyword: '語音成品',
            entity: { kind: 'attachment', sourceId: 9, taskId: 1422, verified: true },
            snapshot: { at: '2026-12-31T03:00:00+08:00', version: 'v1' },
            payload: { attachmentId: 9, durationSec: 5, transcript: 'x', listened: false, sha256: 'fake' },
            evidence: [] })]);
        const db = pool({ attachments: [1, 2, 3, 9] });
        // 附件 9 實際是 text/plain v2、無雜湊
        const origQuery = db.query;
        db.query = async (sql, args) => {
            const r = await origQuery(sql, args);
            if (sql.includes('FROM aihankapps_hub_task_attachments'))
                r.rows = r.rows.map(row => row.id === 9
                    ? { id: 9, task_id: 1422, mime: 'text/plain', version: 'v2', sha256: null } : row);
            return r;
        };
        const r1 = await cards.checkReport(db, badVoice);
        expect(r1.ok).toBe(false);
        expect(r1.gaps.some(g => /實際類型/.test(g.reason))).toBe(true);
        expect(r1.gaps.some(g => /實際版本/.test(g.reason))).toBe(true);
        expect(r1.gaps.some(g => /雜湊/.test(g.reason))).toBe(true);
        const noteRef = report([base({ type: 'decision', keyword: '要問 Hank', needsHankDecision: true,
            entity: { kind: 'alert', sourceId: 'human-demo-1230', verified: true },
            payload: { decisionId: 42, question: '示意問題？', options: ['A', 'B'] } })]);
        expect((await cards.checkReport(pool(), noteRef)).ok).toBe(false);
        const goodDecision = report([base({ type: 'decision', keyword: '要問 Hank', needsHankDecision: true,
            entity: { kind: 'decision', sourceId: 'decision-42', verified: true },
            payload: { decisionId: 42, question: '示意問題？', options: ['A', 'B'] } })]);
        expect((await cards.checkReport(pool(), goodDecision)).ok).toBe(true);
        const fakeMetric = report([base({ type: 'metric', keyword: '庫存數字',
            payload: { value: 999, unit: '支', source: 'attachments:total' } })]);
        const r2 = await cards.checkReport(pool(), fakeMetric);
        expect(r2.ok).toBe(false);
        expect(r2.gaps.some(g => /正式資料 35/.test(g.reason))).toBe(true);
    });
    test('4 失權：hank-only 正文細節與外層引用不外流；no-permission 對所有角色只留占位', async () => {
        const secret = buildReport({ reportId: 'r-private', generatedAt: '2026-12-31T03:00:00+08:00',
            authorSeat: 'muse-11',
            body: '公開事項完成；PRIVATE-KEYWORD-1422 PRIVATE-DETAIL-1422。',
            matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成', card: base({ keyword: '公開事項' }) },
                { matterId: 'b', keyword: 'PRIVATE-KEYWORD-1422', bodyText: 'PRIVATE-KEYWORD-1422 PRIVATE-DETAIL-1422',
                    card: base({ cardId: 'r-private-card', keyword: 'PRIVATE-KEYWORD-1422',
                        permission: { scope: 'hank-only', state: 'ok' },
                        doneThisHour: 'PRIVATE-DETAIL-1422', payload: { status: 'reviewing' } }) }] });
        secret.gaps = [{ cardId: 'r-private-card', field: 'payload',
            reason: 'PRIVATE-DETAIL-1422', owner: 'muse-17' }];
        const filtered = cards.filterForActor(secret, 'muse-17', undefined, undefined, cards.stampOf(secret));
        expect(JSON.stringify(filtered)).not.toContain('PRIVATE-KEYWORD-1422');
        expect(JSON.stringify(filtered)).not.toContain('PRIVATE-DETAIL-1422');
        expect(filtered.body).toContain('公開事項完成');
        expect(filtered.matters[1].keyword).toBe('（無權限）');
        expect(filtered.items[1].payload).toBeUndefined();
        expect(filtered.items[0].payload).toEqual({ status: 'claimed' });
        // hank-only 且 state=ok：Hank 本人仍看得到（與 no-permission 區分）
        expect(cards.filterForActor(secret, 'hank', undefined, undefined, cards.stampOf(secret)).items[1].payload).toEqual({ status: 'reviewing' });
        const noPerm = buildReport({ reportId: 'r-no-perm', generatedAt: '2026-12-31T03:00:00+08:00',
            authorSeat: 'muse-11', body: 'PRIVATE-KEYWORD-1422 PRIVATE-DETAIL-1422。',
            matters: [{ matterId: 'b', keyword: 'PRIVATE-KEYWORD-1422', bodyText: 'PRIVATE-KEYWORD-1422 PRIVATE-DETAIL-1422',
                card: base({ cardId: 'r-no-perm-card', keyword: 'PRIVATE-KEYWORD-1422',
                    permission: { scope: 'hank-only', state: 'no-permission' },
                    doneThisHour: 'PRIVATE-DETAIL-1422', payload: { status: 'reviewing' },
                    currentState: { fetchedAt: '2026-12-31T03:00:00+08:00', status: 'reviewing', source: 'x' } }) }] });
        for (const actor of ['hank', 'console', 'admin', 'muse-17']) {
            const out = cards.filterForActor(noPerm, actor, undefined, undefined, cards.stampOf(noPerm));
            expect(JSON.stringify(out)).not.toContain('PRIVATE-KEYWORD-1422');
            expect(JSON.stringify(out)).not.toContain('PRIVATE-DETAIL-1422');
            expect(JSON.stringify(out)).not.toContain('reviewing');
            expect(out.items[0].payload).toBeUndefined();
            expect(out.items[0].currentState.status).toBe('unknown');
            const live = await cards.withLiveState(pool(), out);
            expect(JSON.stringify(live)).not.toContain('reviewing');
        }
    });
});
});

describe('Dot 第二輪複審四組 regression', () => {
    const one = (body, bodyText) => buildReport({ reportId: 'r-dot2',
        generatedAt: '2026-12-31T04:00:00+08:00', authorSeat: 'muse-11', body,
        matters: [{ matterId: 'a', keyword: '第一項', bodyText,
            card: base({ keyword: '第一項' }) }] });
    test('1 英文分號／空格英文／標題前綴漏宣告全擋；明確 bodyText 全覆蓋通過', () => {
        for (const body of ['第一項完成;第二項待裁決。', '第一項完成 PR #6846 failed',
            '【每小時回報】第一項完成；第二項待裁決。', '第一項完成第二項待裁決。']) {
            const r = validateReport(one(body, '第一項完成'), ctx);
            expect(r.ok).toBe(false);
            expect(r.gaps.some(g => g.field === 'matters')).toBe(true);
        }
        const full = buildReport({ reportId: 'r-dot2-full',
            generatedAt: '2026-12-31T04:00:00+08:00', authorSeat: 'muse-11',
            body: '第一項完成;第二項待裁決。',
            matters: [{ matterId: 'a', keyword: '第一項', bodyText: '第一項完成',
                    card: base({ keyword: '第一項' }) },
                { matterId: 'b', keyword: '第二項', bodyText: '第二項待裁決',
                    card: base({ cardId: 'r-dot2-b', keyword: '第二項' }) }] });
        expect(validateReport(full, ctx).ok).toBe(true);
        const noSpan = buildReport({ reportId: 'r-dot2-nospan',
            generatedAt: '2026-12-31T04:00:00+08:00', authorSeat: 'muse-11',
            body: '第一項完成。',
            matters: [{ matterId: 'a', keyword: '第一項', card: base({ keyword: '第一項' }) }] });
        expect(validateReport(noSpan, ctx).gaps.some(g => g.field === 'matters.bodyText')).toBe(true);
    });
    test('2 缺口跨小時 ID 不同各寫歷史；同小時重送冪等不衝突', async () => {
        const gaps = [{ cardId: null, field: 'smartCards', reason: '缺卡', owner: 'muse-11' }];
        const h3 = Date.parse('2026-12-31T03:00:00+08:00');
        const g1 = cards.gapReport('muse-11', '甲事項完成。', gaps, 'missing', h3);
        const g1b = cards.gapReport('muse-11', '甲事項完成。', gaps, 'missing', h3 + 1800000);
        const g2 = cards.gapReport('muse-11', '甲事項完成。', gaps, 'missing', h3 + 3600000);
        expect(g1b.reportId).toBe(g1.reportId);
        expect(g2.reportId).not.toBe(g1.reportId);
        const db = pool();
        expect((await cards.saveHistory(db, 'muse-11', g1)).saved).toBe(true);
        expect((await cards.saveHistory(db, 'muse-11', g1b)).idempotent).toBe(true);
        expect((await cards.saveHistory(db, 'muse-11', g2)).saved).toBe(true);
        expect(db.history.size).toBe(2);
    });
    test('3 附件自填版本無依據被擋、雜湊對上通過；裁決普通文字／null 選項照正式比', async () => {
        const invented = report([base({ type: 'video', keyword: '影片成品',
            entity: { kind: 'attachment', sourceId: 3, taskId: 1422, verified: true },
            snapshot: { at: '2026-12-31T04:00:00+08:00', version: 'invented-v9' },
            evidence: [], payload: { attachmentId: 3, durationSec: 60, version: 'invented-v9' } })]);
        const r1 = await cards.checkReport(pool(), invented);
        expect(r1.ok).toBe(false);
        expect(r1.gaps.some(g => g.field === 'payload.version' && /無正式版本依據/.test(g.reason))).toBe(true);
        const hashed = report([base({ type: 'video', keyword: '影片成品',
            entity: { kind: 'attachment', sourceId: 3, taskId: 1422, verified: true },
            snapshot: { at: '2026-12-31T04:00:00+08:00', version: 'v2' },
            evidence: [{ kind: 'attachment', id: 3, version: 'v2', sha256: 'cc' }],
            payload: { attachmentId: 3, durationSec: 60, version: 'v2', sha256: 'cc' } })]);
        expect((await cards.checkReport(pool(), hashed)).ok).toBe(true);
        const decision = report([base({ type: 'decision', keyword: '要問 Hank', needsHankDecision: true,
            entity: { kind: 'decision', sourceId: 'decision-42', verified: true },
            payload: { decisionId: 42, question: '示意問題？', options: ['A', 'B'] } })]);
        const plain = pool({ decisions: [{ id: 42, task_id: 1422, question: '示意問題？', options: 'A／B', status: 'open' }] });
        expect((await cards.checkReport(plain, decision)).ok).toBe(true);
        for (const options of [null, '真選項甲／真選項乙', '只有一個']) {
            const db = pool({ decisions: [{ id: 42, task_id: 1422, question: '示意問題？', options, status: 'open' }] });
            const r = await cards.checkReport(db, decision);
            expect(r.ok).toBe(false);
            expect(r.gaps.some(g => g.field === 'payload.options')).toBe(true);
        }
    });
    test('4 正文細節整段遮蔽；console 遮蔽、Hank 本人可見；目前權限即時核實', async () => {
        const secret = buildReport({ reportId: 'r-dot2-private',
            generatedAt: '2026-12-31T04:00:00+08:00', authorSeat: 'muse-11',
            body: '公開事項完成；私密事項，PRIVATE-DETAIL-ONLY-IN-BODY。',
            matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成',
                    card: base({ keyword: '公開事項' }) },
                { matterId: 'b', keyword: '私密事項', bodyText: '私密事項，PRIVATE-DETAIL-ONLY-IN-BODY',
                    card: base({ cardId: 'r-dot2-secret', keyword: '私密事項',
                        permission: { scope: 'hank-only', state: 'ok' },
                        payload: { status: 'reviewing' } }) }] });
        for (const actor of ['muse-17', 'console', 'commander']) {
            const out = cards.filterForActor(secret, actor, undefined, undefined, cards.stampOf(secret));
            expect(JSON.stringify(out)).not.toContain('PRIVATE-DETAIL-ONLY-IN-BODY');
            expect(JSON.stringify(out)).not.toContain('私密事項');
            expect(out.body).toContain('公開事項完成');
            expect(out.items[1].payload).toBeUndefined();
        }
        expect(cards.filterForActor(secret, 'hank', undefined, undefined, cards.stampOf(secret)).items[1].payload).toEqual({ status: 'reviewing' });
        // Dot 2026-12-31 複審第 2 項：admin 是管理員角色（auth 只查
        // is_admin、chatAuthor 只是顯示名稱），不足以證明所有 admin
        // 都是 Hank 本人；查無可信識別前 admin 照非 Hank 遮蔽。
        expect(cards.filterForActor(secret, 'admin', undefined, undefined, cards.stampOf(secret)).items[1].payload).toBeUndefined();
        expect(JSON.stringify(cards.filterForActor(secret, 'admin', undefined, undefined, cards.stampOf(secret))))
            .not.toContain('PRIVATE-DETAIL-ONLY-IN-BODY');
        // 舊報告無 bodyText：關鍵字到下一事項為範圍，細節同樣不外流
        const legacyShape = structuredClone(secret);
        delete legacyShape.matters[1].bodyText; delete legacyShape.items[1].bodyText;
        expect(cards.filterForActor(legacyShape, 'muse-17', undefined, undefined, cards.stampOf(legacyShape)).body)
            .not.toContain('PRIVATE-DETAIL-ONLY-IN-BODY');
        // 目前權限覆寫與實體已不存在：即時降為無權限
        const revoked = cards.filterForActor(secret, 'hank',
            { 'r-dot2-secret': { state: 'no-permission' } }, undefined, cards.stampOf(secret));
        expect(revoked.items[1].payload).toBeUndefined();
        const gone = await cards.filterForActorLive(pool({ tasks: [] }), secret, 'muse-17', undefined, cards.stampOf(secret));
        expect(gone.items[0].payload).toBeUndefined();
        expect(JSON.stringify(gone)).not.toContain('PRIVATE-DETAIL-ONLY-IN-BODY');
    });
});

describe('Dot 第三輪複審四組 regression', () => {
    const one = (body, authorSeat = 'muse-11') => buildReport({ reportId: 'r-dot3',
        generatedAt: '2026-12-31T05:00:00+08:00', authorSeat, body,
        matters: [{ matterId: 'a', keyword: '第一項', bodyText: '第一項完成',
            card: base({ keyword: '第一項' }) }] });
    test('1 標題豁免限開頭固定格式及實際席位，中段標題吞正文被擋', () => {
        const mid = validateReport(one('第一項完成；【每小時回報】｜在職總指揮：第二項待裁決'), ctx);
        expect(mid.ok).toBe(false);
        expect(mid.gaps.some(g => g.field === 'matters' && /第二項待裁決/.test(g.reason))).toBe(true);
        // 開頭固定格式＋實際席位＋欄位名豁免，事項全覆蓋通過
        const legit = validateReport(one(
            '【每小時回報】｜在職總指揮：muse-11\nHank 交代事項：\n- 第一項完成。\n要問 Hank：無'), ctx);
        expect(legit).toEqual({ ok: true, legacy: false, gaps: [] });
        const legitTime = validateReport(one(
            '【每小時回報】2026-12-31 05:00｜在職總指揮：muse-11\nHank 交代事項：\n- 第一項完成。\n要問 Hank：無'), ctx);
        expect(legitTime.ok).toBe(true);
        // 席位與 authorSeat 不一致不豁免
        const wrongSeat = validateReport(one(
            '【每小時回報】｜在職總指揮：muse-99\nHank 交代事項：\n- 第一項完成。\n要問 Hank：無'), ctx);
        expect(wrongSeat.ok).toBe(false);
    });
    test('2 同小時重送鍵順序變動仍冪等並沿用原歷史快照', async () => {
        const gaps = [{ cardId: null, field: 'smartCards', reason: '缺卡', owner: 'muse-11' }];
        const h5 = Date.parse('2026-12-31T05:00:00+08:00');
        const g1 = cards.gapReport('muse-11', '甲事項完成。', gaps, 'missing', h5);
        const g1b = cards.gapReport('muse-11', '甲事項完成。', gaps, 'missing', h5 + 1800000);
        const db = pool();
        // 模擬 PostgreSQL JSONB 回讀：物件鍵順序重排後存回 history
        const origQuery = db.query;
        db.query = async (sql, args) => {
            const out = await origQuery(sql, args);
            if (sql.startsWith('INSERT INTO aihankapps_hub_commander_hourly_smart_history')) {
                const reorder = o => Array.isArray(o) ? o.map(reorder)
                    : o && typeof o === 'object'
                        ? Object.fromEntries(Object.entries(o).reverse().map(([k, v]) => [k, reorder(v)])) : o;
                const row = db.history.get(args[0]);
                if (row) row.report = reorder(row.report);
            }
            return out;
        };
        expect((await cards.saveHistory(db, 'muse-11', g1)).saved).toBe(true);
        const again = await cards.saveHistory(db, 'muse-11', g1b);
        expect(again.conflict).toBeUndefined();
        expect(again.idempotent).toBe(true);
        expect(again.report.generatedAt).toBe(g1.generatedAt);
        expect(db.history.size).toBe(1);
        // saveHourly 重送沿用原快照時間，不以新 generatedAt 覆寫目前欄位
        const saved = await cards.saveHourly(db, { holder: 'muse-11', body: '甲事項完成。',
            now: h5 + 1800000, report: null, storedCards: g1b });
        expect(saved.saved.smart_cards.generatedAt).toBe(g1.generatedAt);
        expect(cards.deepEqual({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true);
        expect(cards.deepEqual({ a: 1 }, { a: 2 })).toBe(false);
    });
    test('3 語音 snapshot.version 自填無依據被擋，雜湊對上通過', async () => {
        const voice = over => report([base({ type: 'voice', keyword: '語音成品',
            entity: { kind: 'attachment', sourceId: 2, taskId: 1422, verified: true },
            evidence: [], payload: { attachmentId: 2, durationSec: 12, transcript: '示意', listened: true },
            ...over })]);
        const invented = voice({ snapshot: { at: '2026-12-31T05:00:00+08:00', version: 'invented-v9' } });
        const r1 = await cards.checkReport(pool(), invented);
        expect(r1.ok).toBe(false);
        expect(r1.gaps.some(g => g.field === 'snapshot.version' && /無正式版本依據/.test(g.reason))).toBe(true);
        const hashed = voice({ snapshot: { at: '2026-12-31T05:00:00+08:00', version: 'v1' },
            payload: { attachmentId: 2, durationSec: 12, transcript: '示意', listened: true, sha256: 'bb' } });
        expect((await cards.checkReport(pool(), hashed)).ok).toBe(true);
        // 所有附件型別同查：文件型 snapshot 自填同樣被擋
        const doc = report([base({ type: 'document', keyword: '語音成品',
            entity: { kind: 'attachment', sourceId: 1, taskId: 1422, verified: true },
            snapshot: { at: '2026-12-31T05:00:00+08:00', version: 'invented-v9' },
            evidence: [], payload: { attachmentId: 1, version: 'invented-v9' } })]);
        const r2 = await cards.checkReport(pool(), doc);
        expect(r2.ok).toBe(false);
        expect(r2.gaps.some(g => g.field === 'payload.version' && /無正式版本依據/.test(g.reason))).toBe(true);
    });
    test('4 證據附件不存在即時降權；DB 失敗無法核實；admin 非 Hank 本人照遮、console 遮蔽', async () => {
        const secret = buildReport({ reportId: 'r-dot3-private',
            generatedAt: '2026-12-31T05:00:00+08:00', authorSeat: 'muse-11',
            body: '公開事項完成；私密事項細節。',
            matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成',
                    card: base({ keyword: '公開事項', doneThisHour: 'PRIVATE-SUMMARY-1422' }) },
                { matterId: 'b', keyword: '私密事項', bodyText: '私密事項細節',
                    card: base({ cardId: 'r-dot3-secret', keyword: '私密事項',
                        permission: { scope: 'hank-only', state: 'ok' },
                        payload: { status: 'reviewing' } }) }] });
        // 主實體有效、證據附件（id 1）不存在：公開卡也降權，不回摘要與引用
        const gone = await cards.filterForActorLive(pool({ attachments: [] }), secret, 'muse-17', undefined, cards.stampOf(secret));
        expect(gone.items[0].payload).toBeUndefined();
        expect(gone.items[0].doneThisHour).toBeUndefined();
        expect(gone.items[0].evidence).toBeUndefined();
        expect(JSON.stringify(gone)).not.toContain('PRIVATE-SUMMARY-1422');
        // 權限查詢 DB 失敗：明示無法核實、全卡占位，不照舊放行
        const failed = await cards.filterForActorLive(pool({ fail: true }), secret, 'muse-17', undefined, cards.stampOf(secret));
        expect(failed.permissionUnverified).toBe(true);
        expect(failed.items[0].payload).toBeUndefined();
        expect(failed.items[0].noDataReason).toContain('無法核實');
        expect(failed.items[0].permission.unverified).toBe(true);
        expect(JSON.stringify(failed)).not.toContain('PRIVATE-SUMMARY-1422');
        expect(JSON.stringify(failed)).not.toContain('reviewing');
        // admin 不等同 Hank 本人（Dot 複審第 2 項）：照遮；console 遮蔽
        expect(cards.filterForActor(secret, 'admin', undefined, undefined, cards.stampOf(secret)).items[1].payload).toBeUndefined();
        expect(cards.filterForActor(secret, 'console', undefined, undefined, cards.stampOf(secret)).items[1].payload).toBeUndefined();
        expect(cards.filterForActor(secret, 'hank', undefined, undefined, cards.stampOf(secret)).items[1].payload).toEqual({ status: 'reviewing' });
    });
});

describe('Dot 第四輪複審兩組 regression（正向契約＋fail-closed）', () => {
    test('1 單一事項 bodyText 填整句吞另一事項被擋；逐項產生正文一對一通過', () => {
        const swallow = buildReport({ reportId: 'r-dot4-swallow',
            generatedAt: '2026-12-31T05:30:00+08:00', authorSeat: 'muse-11',
            body: '第一項完成；第二項待裁決',
            matters: [{ matterId: 'a', keyword: '第一項',
                bodyText: '第一項完成；第二項待裁決', card: base({ keyword: '第一項' }) }] });
        const r = validateReport(swallow, ctx);
        expect(r.ok).toBe(false);
        expect(r.gaps.some(g => g.field === 'matters.bodyText' && /涵蓋 2 個正文單位/.test(g.reason))).toBe(true);
        // 逗號／空格連寫吞併同樣擋
        for (const body of ['第一項完成，第二項待裁決', '第一項完成 第二項待裁決']) {
            const bad = validateReport(buildReport({ reportId: 'r-dot4-swallow2',
                generatedAt: '2026-12-31T05:30:00+08:00', authorSeat: 'muse-11', body,
                matters: [{ matterId: 'a', keyword: '第一項', bodyText: body,
                    card: base({ keyword: '第一項' }) }] }), ctx);
            expect(bad.ok).toBe(false);
        }
        // 正文由逐項事項產生：未給 body 時 buildReport 組裝，逐項一對一通過
        const generated = buildReport({ reportId: 'r-dot4-gen',
            generatedAt: '2026-12-31T05:30:00+08:00', authorSeat: 'muse-11',
            matters: [{ matterId: 'a', keyword: '第一項', bodyText: '第一項完成',
                    card: base({ keyword: '第一項' }) },
                { matterId: 'b', keyword: '第二項', bodyText: '第二項待裁決',
                    card: base({ cardId: 'r-dot4-b', keyword: '第二項' }) }] });
        expect(generated.body).toBe('第一項完成；第二項待裁決。');
        expect(validateReport(generated, ctx)).toEqual({ ok: true, legacy: false, gaps: [] });
        expect(cards.bodyUnits(generated.body, 'muse-11')).toHaveLength(2);
    });
    // Mac 審查（2026-12-31）取代 Dot 第四輪整份占位：沒附卡或驗證失敗時
    // 正文整份不見是退步（卡面「正文精簡回報照舊」），原文照存、讀取時
    // 才依身分遮。以下三種情況各一題；「hank 讀 missing 看得到原文」
    // 在 Mac 審查的上一版（head 6cf8ffb86）必須失敗、這一版通過。
    test('4a missing：正文照原樣存、所有人照看，另標這份沒有智慧卡', async () => {
        const body = '甲事項完成；乙事項待辦。';
        const db = pool(), now = Date.parse('2026-12-31T06:30:00+08:00');
        await cards.checkMissing(db, 'muse-11', body, now);
        const second = await cards.checkMissing(db, 'muse-11', body, now + 60000);
        const g = second.gapReport;
        expect(g.state).toBe('missing');
        expect(g.smartCardsMissing).toBe(true);
        expect(g.body).toBe(body);
        expect(g.items).toEqual([]);
        for (const actor of ['hank', 'admin', 'console', 'muse-17']) {
            const out = await cards.filterForActorLive(pool(), g, actor, undefined, cards.stampOf(g));
            expect(out.body).toBe(body);
            expect(out.smartCardsMissing).toBe(true);
        }
        const saved = await cards.saveHourly(db, { holder: 'muse-11', body,
            now, report: null, storedCards: g });
        expect(saved.saved.body).toBe(body);
    });
    test('4b unverified：原文存下，Hank 看原文不顯示未驗證卡，其他人只遮 hank-only 段', async () => {
        const secretBody = '公開事項完成；私密事項 PRIVATE-SECRET-1422 細節';
        const secret = buildReport({ reportId: 'r-mac-unverified',
            generatedAt: '2026-12-31T06:30:00+08:00', authorSeat: 'muse-11', body: secretBody,
            matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成',
                    card: base({ keyword: '公開事項' }) },
                { matterId: 'b', keyword: '私密事項', bodyText: '私密事項 PRIVATE-SECRET-1422 細節',
                    card: base({ cardId: 'r-mac-secret', keyword: '私密事項',
                        permission: { scope: 'hank-only', state: 'ok' },
                        payload: { status: 'reviewing' } }) }] });
        const checked = await cards.checkReport(pool({ fail: true }), secret);
        expect(checked.unavailable).toBe(true);
        const gap = cards.gapReport('muse-11', secretBody, checked.gaps, 'unverified',
            Date.parse('2026-12-31T06:30:00+08:00'), secret);
        // 原文存下來；未驗證卡不存 payload
        expect(gap.body).toBe(secretBody);
        expect(gap.items).toEqual([]);
        expect(JSON.stringify(gap)).not.toContain('reviewing');
        // Hank 本人看得到原文；admin 非本人證明，只遮 hank-only 段
        const hankOut = await cards.filterForActorLive(pool(), gap, 'hank', undefined, cards.stampOf(gap));
        expect(hankOut.body).toBe(secretBody);
        expect(hankOut.items).toEqual([]);
        const adminOut = await cards.filterForActorLive(pool(), gap, 'admin', undefined, cards.stampOf(gap));
        expect(adminOut.body).toContain('公開事項完成');
        expect(JSON.stringify(adminOut)).not.toContain('PRIVATE-SECRET-1422');
        // 其他人：hank-only 那段遮掉，其餘照看，缺口原文不外流
        for (const actor of ['console', 'muse-17', 'commander']) {
            const out = await cards.filterForActorLive(pool(), gap, actor, undefined, cards.stampOf(gap));
            expect(out.body).toContain('公開事項完成');
            expect(JSON.stringify(out)).not.toContain('PRIVATE-SECRET-1422');
            expect(JSON.stringify(out)).not.toContain('私密事項');
        }
        // 分不出範圍（沒給事項範圍）：Hank 看原文，其他人整份遮
        const unknown = cards.gapReport('muse-11', secretBody, checked.gaps, 'unverified');
        expect(cards.filterForActor(unknown, 'hank', undefined, undefined, cards.stampOf(unknown)).body).toBe(secretBody);
        expect(cards.filterForActor(unknown, 'muse-17', undefined, undefined, cards.stampOf(unknown)).body)
            .toBe('（智慧卡未驗證，內容不顯示）');
    });
    test('4c 歷史快照保留原文，讀取時才依身分遮', async () => {
        const secretBody = '公開事項完成；私密事項 PRIVATE-SECRET-1422 細節';
        const secret = buildReport({ reportId: 'r-mac-history',
            generatedAt: '2026-12-31T06:30:00+08:00', authorSeat: 'muse-11', body: secretBody,
            matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成',
                    card: base({ keyword: '公開事項' }) },
                { matterId: 'b', keyword: '私密事項', bodyText: '私密事項 PRIVATE-SECRET-1422 細節',
                    card: base({ cardId: 'r-mac-history-secret', keyword: '私密事項',
                        permission: { scope: 'hank-only', state: 'ok' } }) }] });
        const gap = cards.gapReport('muse-11', secretBody,
            [{ cardId: null, field: 'entity', reason: '驗證讀不到資料庫', owner: 'muse-11' }],
            'unverified', Date.parse('2026-12-31T06:30:00+08:00'), secret);
        const db = pool();
        const saved = await cards.saveHourly(db, { holder: 'muse-11', body: secretBody,
            now: Date.parse('2026-12-31T06:30:00+08:00'), report: null, storedCards: gap });
        // 目前欄位與歷史都保留原文，不存占位句
        expect(saved.saved.body).toBe(secretBody);
        const hist = await cards.getHistory(db, gap.reportId);
        expect(hist.report.body).toBe(secretBody);
        expect(hist.report.state).toBe('unverified');
        // 歷史讀取依身分遮：Hank 原文、其他人只遮 hank-only 段
        expect((await cards.filterForActorLive(pool(), hist.report, 'hank', undefined, hist.sha)).body).toBe(secretBody);
        const other = await cards.filterForActorLive(pool(), hist.report, 'muse-17', undefined, hist.sha);
        expect(other.body).toContain('公開事項完成');
        expect(JSON.stringify(other)).not.toContain('PRIVATE-SECRET-1422');
    });
});

describe('Dot 第五輪複審第1組 regression（一對一連動一般規則）', () => {
    test('1 連續空白視為同一分隔區間：雙空格／雙Tab／混合／全形吞併全擋，逐項宣告通過', () => {
        for (const sep of ['  ', '\t\t', ' \t ', '\t  \t', '　　', ' 　 ']) {
            const body = '第一項完成' + sep + '第二項待裁決';
            const bad = validateReport(buildReport({ reportId: 'r-dot5-ws',
                generatedAt: '2026-12-31T06:00:00+08:00', authorSeat: 'muse-11', body,
                matters: [{ matterId: 'a', keyword: '第一項', bodyText: body,
                    card: base({ keyword: '第一項' }) }] }), ctx);
            expect(bad.ok).toBe(false);
            expect(bad.gaps.some(g => g.field === 'matters.bodyText' && /涵蓋 2 個正文單位/.test(g.reason))).toBe(true);
            expect(cards.bodyUnits(body, 'muse-11')).toHaveLength(2);
            // 正常正例：連續空白分隔的兩事項逐項宣告、一對一通過
            const good = validateReport(buildReport({ reportId: 'r-dot5-ws-ok',
                generatedAt: '2026-12-31T06:00:00+08:00', authorSeat: 'muse-11', body,
                matters: [{ matterId: 'a', keyword: '第一項', bodyText: '第一項完成',
                        card: base({ keyword: '第一項' }) },
                    { matterId: 'b', keyword: '第二項', bodyText: '第二項待裁決',
                        card: base({ cardId: 'r-dot5-b', keyword: '第二項' }) }] }), ctx);
            expect(good).toEqual({ ok: true, legacy: false, gaps: [] });
        }
        // 連續空白兩側非中文實質片段不切單位：數字／英文尾巴單一事項通過
        for (const body of ['庫存數字  35', '第一項 PR  failed']) {
            const keyword = body.startsWith('庫存') ? '庫存數字' : '第一項';
            const ok = validateReport(buildReport({ reportId: 'r-dot5-ws-one',
                generatedAt: '2026-12-31T06:00:00+08:00', authorSeat: 'muse-11', body,
                matters: [{ matterId: 'a', keyword, bodyText: body,
                    card: base({ keyword }) }] }), ctx);
            expect(ok).toEqual({ ok: true, legacy: false, gaps: [] });
        }
    });
    test('1 同詞 occurrence 交換甲乙互引被擋；reference 須落在自己事項範圍，正常對應通過', () => {
        const body = '任務甲完成；任務乙待裁決';
        const swapped = buildReport({ reportId: 'r-dot5-swap',
            generatedAt: '2026-12-31T06:00:00+08:00', authorSeat: 'muse-11', body,
            matters: [{ matterId: 'a', keyword: '任務', occurrence: 2, bodyText: '任務甲完成',
                    card: base({ cardId: 'ca', keyword: '任務' }) },
                { matterId: 'b', keyword: '任務', occurrence: 1, bodyText: '任務乙待裁決',
                    card: base({ cardId: 'cb', keyword: '任務' }) }] });
        const r = validateReport(swapped, ctx);
        expect(r.ok).toBe(false);
        expect(r.gaps.filter(g => g.field === 'reference'
            && /不在自己事項/.test(g.reason)).map(g => g.cardId).sort()).toEqual(['ca', 'cb']);
        expect(r.gaps.filter(g => g.field === 'matters'
            && /不在自己 bodyText/.test(g.reason))).toHaveLength(2);
        // 事項宣告正確、只把兩張卡 reference 交換，同樣擋下
        const normal = buildReport({ reportId: 'r-dot5-normal',
            generatedAt: '2026-12-31T06:00:00+08:00', authorSeat: 'muse-11', body,
            matters: [{ matterId: 'a', keyword: '任務', occurrence: 1, bodyText: '任務甲完成',
                    card: base({ cardId: 'ca', keyword: '任務' }) },
                { matterId: 'b', keyword: '任務', occurrence: 2, bodyText: '任務乙待裁決',
                    card: base({ cardId: 'cb', keyword: '任務' }) }] });
        expect(validateReport(normal, ctx)).toEqual({ ok: true, legacy: false, gaps: [] });
        const refSwapped = { ...normal, items: normal.items.map((item, i) => ({
            ...item, reference: normal.items[1 - i].reference })) };
        const r2 = validateReport(refSwapped, ctx);
        expect(r2.ok).toBe(false);
        expect(r2.gaps.some(g => g.field === 'reference' && /不在自己事項/.test(g.reason))).toBe(true);
    });
});

describe('Dot 2026-12-31 複審兩項 regression（unverified 結構檢查＋admin 身分）', () => {
    const secretBody = '公開事項完成；私密事項 PRIVATE-SECRET-1422 細節';
    const secret = () => buildReport({ reportId: 'r-dot6-unverified',
        generatedAt: '2026-12-31T07:00:00+08:00', authorSeat: 'muse-11', body: secretBody,
        matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成',
                card: base({ keyword: '公開事項' }) },
            { matterId: 'b', keyword: '私密事項', bodyText: '私密事項 PRIVATE-SECRET-1422 細節',
                card: base({ cardId: 'r-dot6-secret', keyword: '私密事項',
                    permission: { scope: 'hank-only', state: 'ok' },
                    payload: { status: 'reviewing' } }) }] });
    // 修前（head 3819417cf）四反例 muse-17 全讀到私密正文；修後
    // 結構檢查不過、範圍不明，非 Hank 整份遮，原文保存供 Hank 恢復。
    test('1 matters 漏項／空陣列／scope 矛盾／未知 scope：非 Hank 整份遮、Hank 看原文', async () => {
        const variants = {
            omitMatter: s => { s.matters = s.matters.filter(m => m.matterId !== 'b'); },
            emptyMatters: s => { s.matters = []; },
            scopeConflict: s => { s.matters[1].permission = { scope: 'hub', state: 'ok' }; },
            unknownScope: s => { s.items[1].permission = { scope: 'everyone-please', state: 'ok' }; },
        };
        for (const mutate of Object.values(variants)) {
            const src = secret(); mutate(src);
            const checked = await cards.checkReport(pool({ fail: true }), src);
            expect(checked.unavailable).toBe(true);
            const gap = cards.gapReport('muse-11', secretBody, checked.gaps, 'unverified',
                Date.parse('2026-12-31T07:00:00+08:00'), src);
            expect(gap.scopeUnknown).toBe(true);
            expect(gap.body).toBe(secretBody); // 原文保存，不丟棄
            for (const actor of ['muse-17', 'admin', 'console', 'commander']) {
                const out = await cards.filterForActorLive(pool(), gap, actor, undefined, cards.stampOf(gap));
                expect(out.body).toBe('（智慧卡未驗證，內容不顯示）');
                expect(JSON.stringify(out)).not.toContain('PRIVATE-SECRET-1422');
                expect(JSON.stringify(out)).not.toContain('私密事項');
            }
            expect(cards.filterForActor(gap, 'hank', undefined, undefined, cards.stampOf(gap)).body).toBe(secretBody);
        }
    });
    test('1 正常混合公開與 hank-only 只遮私密段不退步；no-permission 一律遮', async () => {
        const src = secret();
        const checked = await cards.checkReport(pool({ fail: true }), src);
        const gap = cards.gapReport('muse-11', secretBody, checked.gaps, 'unverified',
            Date.parse('2026-12-31T07:00:00+08:00'), src);
        expect(gap.scopeUnknown).toBeUndefined();
        for (const actor of ['muse-17', 'admin', 'console']) {
            const out = cards.filterForActor(gap, actor, undefined, undefined, cards.stampOf(gap));
            expect(out.body).toContain('公開事項完成');
            expect(JSON.stringify(out)).not.toContain('PRIVATE-SECRET-1422');
        }
        expect(cards.filterForActor(gap, 'hank', undefined, undefined, cards.stampOf(gap)).body).toBe(secretBody);
        // 明確 no-permission 且結構不一致（漏項）：共同規則改為所有
        // 讀者整份安全占位（Dot 2026-12-31 複審；舊版只遮該段、
        // 公開段照看，會被同 id 覆蓋等變體繞過），原文仍照存。
        const noPerm = secret();
        noPerm.items[1].permission = { scope: 'hank-only', state: 'no-permission' };
        noPerm.matters = noPerm.matters.filter(m => m.matterId !== 'b');
        const gap2 = cards.gapReport('muse-11', secretBody, checked.gaps, 'unverified',
            Date.parse('2026-12-31T07:00:00+08:00'), noPerm);
        expect(gap2.body).toBe(secretBody);
        const hankOut = cards.filterForActor(gap2, 'hank', undefined, undefined, cards.stampOf(gap2));
        expect(hankOut.body).toBe('（智慧卡未驗證，內容不顯示）');
        expect(JSON.stringify(hankOut)).not.toContain('PRIVATE-SECRET-1422');
        expect(JSON.stringify(hankOut)).not.toContain('私密事項');
        expect(cards.filterForActor(gap2, 'muse-17', undefined, undefined, cards.stampOf(gap2)).body)
            .toBe('（智慧卡未驗證，內容不顯示）');
        // missing 與歷史原文保留不改回整份占位
        const missing = cards.gapReport('muse-11', secretBody, [], 'missing',
            Date.parse('2026-12-31T07:00:00+08:00'));
        for (const actor of ['hank', 'admin', 'muse-17'])
            expect(cards.filterForActor(missing, actor, undefined, undefined, cards.stampOf(missing)).body).toBe(secretBody);
    });
    test('2 合成管理員負控看不到 hank-only；Hank 本人正例看得到', () => {
        const verified = secret();
        // 另一個管理員（actor admin）不是 Hank 本人證明：看不到
        const adminOut = cards.filterForActor(verified, 'admin', undefined, undefined, cards.stampOf(verified));
        expect(adminOut.items[1].payload).toBeUndefined();
        expect(JSON.stringify(adminOut)).not.toContain('PRIVATE-SECRET-1422');
        expect(adminOut.body).toContain('公開事項完成');
        // Hank 真正登入（actor hank，只回身分名稱）：看得到
        const hankOut = cards.filterForActor(verified, 'hank', undefined, undefined, cards.stampOf(verified));
        expect(hankOut.items[1].payload).toEqual({ status: 'reviewing' });
        expect(hankOut.body).toBe(secretBody);
    });
});

describe('Mac 身分判定接線（HUB_OWNER_USER_IDS）', () => {
    const secretBody = '公開事項完成；私密事項 PRIVATE-SECRET-1422 細節';
    const secret = () => buildReport({ reportId: 'r-owner-1422',
        generatedAt: '2026-12-31T07:30:00+08:00', authorSeat: 'muse-11', body: secretBody,
        matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成',
                card: base({ keyword: '公開事項' }) },
            { matterId: 'b', keyword: '私密事項', bodyText: '私密事項 PRIVATE-SECRET-1422 細節',
                card: base({ cardId: 'r-owner-secret', keyword: '私密事項',
                    permission: { scope: 'hank-only', state: 'ok' },
                    payload: { status: 'reviewing' } }) }] });
    const readerOf = (isAdmin, userId, list) =>
        ({ isHubOwner: cards.isHubOwner({ isAdmin, userId }, list) });
    test('假編號在名單的管理員看得到 hank-only 與 unverified 原文', async () => {
        const reader = readerOf(true, 'fake-owner-1', 'fake-owner-1,fake-owner-2');
        expect(reader.isHubOwner).toBe(true);
        const out = cards.filterForActor(secret(), 'admin', undefined, reader, cards.stampOf(secret()));
        expect(out.items[1].payload).toEqual({ status: 'reviewing' });
        expect(out.body).toBe(secretBody);
        const src = secret();
        const checked = await cards.checkReport(pool({ fail: true }), src);
        const gap = cards.gapReport('muse-11', secretBody, checked.gaps, 'unverified',
            Date.parse('2026-12-31T07:30:00+08:00'), src);
        expect(cards.filterForActor(gap, 'admin', undefined, reader, cards.stampOf(gap)).body).toBe(secretBody);
    });
    test('另一個管理員、名單空白／格式不對、一般帳號編號在名單都遮', () => {
        const cases = [
            readerOf(true, 'fake-other-admin', 'fake-owner-1'), // 另一個管理員
            readerOf(true, 'fake-owner-1', ''), // 名單空白＝全遮
            readerOf(true, 'fake-owner-1', undefined), // 讀不到
            readerOf(true, 'fake-owner-1', 'fake-owner-1,,bad id!'), // 格式不對整份不算
            readerOf(false, 'fake-owner-1', 'fake-owner-1'), // 一般帳號無管理員資格
            readerOf(true, undefined, 'fake-owner-1'), // 拿不到帳號編號
            readerOf(true, '', 'fake-owner-1'),
        ];
        for (const reader of cases) {
            expect(reader.isHubOwner).toBe(false);
            const out = cards.filterForActor(secret(), 'admin', undefined, reader, cards.stampOf(secret()));
            expect(out.items[1].payload).toBeUndefined();
            expect(JSON.stringify(out)).not.toContain('PRIVATE-SECRET-1422');
            expect(out.body).toContain('公開事項完成');
        }
        // 通行碼／actor admin 本身不算本人（無 reader）
        expect(cards.filterForActor(secret(), 'admin', undefined, undefined, cards.stampOf(secret())).items[1].payload).toBeUndefined();
        expect(cards.parseOwnerUserIds(' fake-owner-1 , fake-owner-2 ').size).toBe(2);
        expect(cards.parseOwnerUserIds('fake-owner-1,').size).toBe(0);
    });
});

describe('Dot 2026-12-31 最後一項 regression（matters 缺欄／錯型保留拒絕權限）', () => {
    const secretBody = '公開事項完成；私密事項 PRIVATE-SECRET-1422 細節';
    const secret = () => buildReport({ reportId: 'r-dot7-unverified',
        generatedAt: '2026-12-31T08:10:00+08:00', authorSeat: 'muse-11', body: secretBody,
        matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成',
                card: base({ keyword: '公開事項' }) },
            { matterId: 'b', keyword: '私密事項', bodyText: '私密事項 PRIVATE-SECRET-1422 細節',
                card: base({ cardId: 'r-dot7-secret', keyword: '私密事項',
                    permission: { scope: 'hank-only', state: 'no-permission' } }) }] });
    // 修前（head 3a73d6bfd）：資料庫驗證失敗、matters 整個缺欄（非空
    // 陣列）或錯型、items 明確有 no-permission 卡時，gapMatters 備援
    // 分支丟失拒絕標記，Hank 本人讀到禁止所有角色的私密正文。
    test('matters 缺欄／null／字串／物件／數字：所有角色整份遮、原文照存', async () => {
        const variants = {
            missing: s => { delete s.matters; },
            null: s => { s.matters = null; },
            string: s => { s.matters = 'b'; },
            object: s => { s.matters = { b: {} }; },
            number: s => { s.matters = 42; },
            itemsObject: s => { delete s.matters; s.items = s.items[1]; },
            permissionString: s => { delete s.matters; s.items[1].permission = 'no-permission'; },
        };
        for (const mutate of Object.values(variants)) {
            const src = secret(); mutate(src);
            const checked = await cards.checkReport(pool({ fail: true }), src);
            expect(checked.ok).toBe(false);
            // items 為陣列時資料庫故障走 unverified；items 錯型成物件時
            // 正式入口硬擋，這裡直接驗 gapReport 備援分支同樣保留標記。
            if (Array.isArray(src.items)) expect(checked.unavailable).toBe(true);
            const gap = cards.gapReport('muse-11', secretBody, checked.gaps, 'unverified',
                Date.parse('2026-12-31T08:10:00+08:00'), src);
            expect(gap.scopeUnknown).toBe(true);
            expect(gap.body).toBe(secretBody); // 原文安全保存，不丟棄
            // 存下的事項保留最嚴格拒絕標記，不因備援分支丟失
            expect(gap.matters.some(m => m.permission
                && m.permission.state === 'no-permission')).toBe(true);
            for (const actor of ['hank', 'admin', 'console', 'muse-17', 'commander']) {
                const out = await cards.filterForActorLive(pool(), gap, actor, undefined, cards.stampOf(gap));
                expect(out.body).toBe('（智慧卡未驗證，內容不顯示）');
                expect(JSON.stringify(out)).not.toContain('PRIVATE-SECRET-1422');
                expect(JSON.stringify(out)).not.toContain('私密事項');
            }
            // 名單內 Hank 本人（reader.isHubOwner）同樣遮
            const ownerOut = cards.filterForActor(gap, 'admin', undefined,
                { isHubOwner: true }, cards.stampOf(gap));
            expect(ownerOut.body).toBe('（智慧卡未驗證，內容不顯示）');
        }
    });
    test('已存報告未對應的 no-permission 宣告讀取全遮；正常與 missing 不退步', async () => {
        const src = secret();
        // 舊版已存形狀：matters 無拒絕標記、items 有未對應 no-permission 卡
        const legacy = { schema: SCHEMA, reportId: 'gap-legacy-dot7',
            generatedAt: '2026-12-31T08:10:00+08:00', authorSeat: 'muse-11',
            body: secretBody, state: 'unverified', permissionUnverified: true,
            scopeUnknown: true,
            matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成',
                owner: 'muse-11' }],
            items: [src.items[1]], gaps: [] };
        for (const actor of ['hank', 'admin', 'muse-17']) {
            const out = cards.filterForActor(legacy, actor, undefined, undefined, cards.stampOf(legacy));
            expect(out.body).toBe('（智慧卡未驗證，內容不顯示）');
            expect(JSON.stringify(out)).not.toContain('PRIVATE-SECRET-1422');
        }
        // 正常混合公開與 hank-only（state ok）只遮私密段、Hank 看原文
        const normal = secret();
        normal.items[1].permission = { scope: 'hank-only', state: 'ok' };
        const checked = await cards.checkReport(pool({ fail: true }), normal);
        const gap = cards.gapReport('muse-11', secretBody, checked.gaps, 'unverified',
            Date.parse('2026-12-31T08:10:00+08:00'), normal);
        expect(cards.filterForActor(gap, 'hank', undefined, undefined, cards.stampOf(gap)).body).toBe(secretBody);
        const other = cards.filterForActor(gap, 'muse-17', undefined, undefined, cards.stampOf(gap));
        expect(other.body).toContain('公開事項完成');
        expect(JSON.stringify(other)).not.toContain('PRIVATE-SECRET-1422');
        // 明確 no-permission 且範圍可定位：Hank 只遮該段，其餘照看
        const located = secret();
        const gap2 = cards.gapReport('muse-11', secretBody, checked.gaps, 'unverified',
            Date.parse('2026-12-31T08:10:00+08:00'), located);
        const hankOut = cards.filterForActor(gap2, 'hank', undefined, undefined, cards.stampOf(gap2));
        expect(hankOut.body).toContain('公開事項完成');
        expect(JSON.stringify(hankOut)).not.toContain('PRIVATE-SECRET-1422');
        // missing 正文照看，不改回整份占位
        const missing = cards.gapReport('muse-11', secretBody, [], 'missing',
            Date.parse('2026-12-31T08:10:00+08:00'));
        for (const actor of ['hank', 'admin', 'muse-17'])
            expect(cards.filterForActor(missing, actor, undefined, undefined, cards.stampOf(missing)).body).toBe(secretBody);
    });
});

describe('Dot 2026-12-31 複審共同規則（結構不可信＋任一層 no-permission 全占位）', () => {
    const secretBody = '公開事項完成；私密事項 PRIVATE-SECRET-1422 細節';
    const secret = () => buildReport({ reportId: 'r-dot8-unverified',
        generatedAt: '2026-12-31T08:40:00+08:00', authorSeat: 'muse-11', body: secretBody,
        matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成',
                card: base({ keyword: '公開事項' }) },
            { matterId: 'b', keyword: '私密事項', bodyText: '私密事項 PRIVATE-SECRET-1422 細節',
                card: base({ cardId: 'r-dot8-secret', keyword: '私密事項',
                    permission: { scope: 'hank-only', state: 'ok' } }) }] });
    const noPerm = { scope: 'hank-only', state: 'no-permission' };
    const hub = { scope: 'hub', state: 'ok' };
    const actors = ['hank', 'admin', 'console', 'muse-17', 'commander'];
    const expectWhole = gap => {
        expect(gap.body).toBe(secretBody); // 原文保存於受控歷史
        for (const actor of actors) {
            const out = cards.filterForActor(gap, actor, undefined, undefined, cards.stampOf(gap));
            expect(out.body).toBe('（智慧卡未驗證，內容不顯示）');
            expect(JSON.stringify(out)).not.toContain('PRIVATE-SECRET-1422');
            expect(JSON.stringify(out)).not.toContain('私密事項');
            expect(JSON.stringify(out)).not.toContain('公開事項完成');
        }
        const ownerOut = cards.filterForActor(gap, 'admin', undefined,
            { isHubOwner: true }, cards.stampOf(gap));
        expect(JSON.stringify(ownerOut)).not.toContain('PRIVATE-SECRET-1422');
    };
    const gapOf = src => cards.gapReport('muse-11', secretBody, [], 'unverified',
        Date.parse('2026-12-31T08:40:00+08:00'), src);
    // 修前（head a8061c281）三反例 Hank 皆讀到原文／整包查得到私密文字。
    test('三反例：matters 單一物件標拒絕／同 id hub 覆蓋／報告層標拒絕', () => {
        // 1) matters 錯型成單一物件且物件標 no-permission、items 標 hub
        const s1 = secret();
        s1.matters = { ...s1.matters[1], permission: noPerm };
        s1.items.forEach(i => { i.permission = hub; });
        expectWhole(gapOf(s1));
        // 2) 兩項各標 no-permission，再附同 matterId 的 hub 卡覆蓋第一項
        const body2 = '第一項 PRIVATE-ONE-1422；第二項 PRIVATE-TWO-1422';
        const s2 = buildReport({ reportId: 'r-dot8-dup',
            generatedAt: '2026-12-31T08:40:00+08:00', authorSeat: 'muse-11', body: body2,
            matters: [{ matterId: 'a', keyword: '第一項', bodyText: '第一項 PRIVATE-ONE-1422',
                    card: base({ keyword: '第一項', permission: noPerm }) },
                { matterId: 'b', keyword: '第二項', bodyText: '第二項 PRIVATE-TWO-1422',
                    card: base({ cardId: 'r-dot8-two', keyword: '第二項', permission: noPerm }) }] });
        s2.matters.forEach(m => { delete m.permission; });
        s2.items.push({ ...s2.items[0], cardId: 'r-dot8-dup-hub', permission: hub });
        const gap2 = cards.gapReport('muse-11', body2, [], 'unverified',
            Date.parse('2026-12-31T08:40:00+08:00'), s2);
        expect(gap2.body).toBe(body2);
        // 存下第一項取最嚴格，不被後來 hub 覆蓋
        expect(gap2.matters.find(m => m.matterId === 'a').permission.state)
            .toBe('no-permission');
        for (const actor of actors) {
            const out = cards.filterForActor(gap2, actor, undefined, undefined, cards.stampOf(gap2));
            expect(out.body).toBe('（智慧卡未驗證，內容不顯示）');
            expect(JSON.stringify(out)).not.toContain('PRIVATE-ONE-1422');
            expect(JSON.stringify(out)).not.toContain('PRIVATE-TWO-1422');
        }
        // 3) 報告層標 no-permission：body 與 matters.bodyText 整包都清
        const s3 = secret();
        s3.permission = noPerm;
        expectWhole(gapOf(s3));
    });
    test('宣告位置與覆蓋順序變體：任一層拒絕＋結構不可信全占位', () => {
        const variants = {
            reportString: s => { s.permission = 'no-permission'; },
            reportState: s => { s.state = 'no-permission'; },
            mattersObjectString: s => {
                s.matters = { permission: 'no-permission' };
                s.items.forEach(i => { i.permission = hub; }); },
            matterDirectState: s => { s.matters[1].state = 'no-permission'; },
            itemNested: s => { s.items[0].extra = { permission: noPerm }; },
            itemPermissionArray: s => { s.items[1].permission = [hub, noPerm]; },
            dupHubFirst: s => {
                s.items[1].permission = noPerm;
                s.items.push({ ...s.items[1], cardId: 'dup-hub-first', permission: hub }); },
            dupNoPermLast: s => {
                s.items.push({ ...s.items[1], cardId: 'dup-no-last', permission: noPerm }); },
            dupMatterHubLast: s => {
                s.items[1].permission = noPerm;
                s.matters.push({ ...s.matters[1], permission: hub }); },
            extraFieldSecret: s => {
                s.permission = noPerm; s.title = 'PRIVATE-SECRET-1422'; },
        };
        for (const mutate of Object.values(variants)) {
            const src = secret(); mutate(src);
            expectWhole(gapOf(src));
        }
        // 已存報告形狀：報告層拒絕宣告直接讀取也整包清
        const stored = gapOf(secret());
        stored.permission = noPerm;
        stored.title = 'PRIVATE-SECRET-1422';
        for (const actor of actors) {
            const out = cards.filterForActor(stored, actor, undefined, undefined, cards.stampOf(stored));
            expect(JSON.stringify(out)).not.toContain('PRIVATE-SECRET-1422');
            expect(JSON.stringify(out)).not.toContain('私密事項');
        }
    });
    test('結構完整可定位才遮段；missing／hank-only／身分不退步', () => {
        // no-permission 可定位：Hank 只遮該段、公開段照看
        const located = secret();
        located.items[1].permission = noPerm;
        located.matters[1].permission = noPerm;
        const gap = gapOf(located);
        expect(gap.scopeUnknown).toBeUndefined();
        const hankOut = cards.filterForActor(gap, 'hank', undefined, undefined, cards.stampOf(gap));
        expect(hankOut.body).toContain('公開事項完成');
        expect(JSON.stringify(hankOut)).not.toContain('PRIVATE-SECRET-1422');
        // hank-only state ok：Hank 看原文、其他人只遮私密段
        const gap2 = gapOf(secret());
        expect(cards.filterForActor(gap2, 'hank', undefined, undefined, cards.stampOf(gap2)).body).toBe(secretBody);
        const other = cards.filterForActor(gap2, 'muse-17', undefined, undefined, cards.stampOf(gap2));
        expect(other.body).toContain('公開事項完成');
        expect(JSON.stringify(other)).not.toContain('PRIVATE-SECRET-1422');
        // missing 正文照看，不改回占位
        const missing = cards.gapReport('muse-11', secretBody, [], 'missing',
            Date.parse('2026-12-31T08:40:00+08:00'));
        for (const actor of actors)
            expect(cards.filterForActor(missing, actor, undefined, undefined, cards.stampOf(missing)).body).toBe(secretBody);
    });
});

describe('Dot 2026-12-31 正向契約（嚴格權限結構＋占位只回已驗證欄位）', () => {
    const secretBody = '公開事項完成；私密事項 PRIVATE-SECRET-1422 細節';
    const secret = () => buildReport({ reportId: 'r-dot9-unverified',
        generatedAt: '2026-12-31T10:20:00+08:00', authorSeat: 'muse-11', body: secretBody,
        matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成',
                card: base({ keyword: '公開事項' }) },
            { matterId: 'b', keyword: '私密事項', bodyText: '私密事項 PRIVATE-SECRET-1422 細節',
                card: base({ cardId: 'r-dot9-secret', keyword: '私密事項',
                    permission: { scope: 'hub', state: 'ok' } }) }] });
    const actors = ['hank', 'admin', 'console', 'muse-17', 'commander'];
    const gapOf = src => cards.gapReport('muse-11', secretBody, [], 'unverified',
        Date.parse('2026-12-31T10:20:00+08:00'), src);
    const expectWholeJson = out => {
        expect(out.body).toBe('（智慧卡未驗證，內容不顯示）');
        expect(JSON.stringify(out)).not.toContain('PRIVATE-SECRET-1422');
        expect(JSON.stringify(out)).not.toContain('私密事項');
        expect(JSON.stringify(out)).not.toContain('公開事項完成');
    };
    // 修前（head d7bdac0fe）：權限收集遇錯型巢狀資料停下不往下檢查，
    // permission 物件裡藏一層 no-permission 被忽略，Hank 與 muse 都
    // 讀到原文；全份占位的中繼資料（reportId／generatedAt／
    // authorSeat／matterId／owner／gaps.field）直接沿用未驗證輸入，
    // 整包 JSON 查得到私密字串。
    test('巢狀錯型權限宣告全深度收集：任一層拒絕＋結構不可信全占位', () => {
        const variants = {
            nestedInPermission: s => {
                s.matters[1].permission = { scope: 'hub', state: 'ok',
                    nested: { state: 'no-permission' } };
                s.items[1].permission = { scope: 'hub', state: 'ok',
                    nested: { state: 'no-permission' } }; },
            nestedStringInPermission: s => {
                s.items[1].permission = { scope: 'hub', state: 'ok',
                    extra: 'no-permission' }; },
            stateObject: s => { s.items[1].state = { value: 'no-permission' }; },
            permissionArrayNested: s => {
                s.items[1].permission = [{ scope: 'hub', state: 'ok' },
                    { deep: [{ permission: 'no-permission' }] }]; },
            spacedToken: s => { s.items[1].permission = ' no-permission '; },
            unknownStateNested: s => {
                s.items[1].permission = { scope: 'hub', state: 'ok',
                    nested: { permission: { scope: 'hub', state: 'denied' } } }; },
            hankOnlyNested: s => {
                s.items[1].permission = { scope: 'hub', state: 'ok',
                    nested: { permission: 'hank-only' } }; },
        };
        for (const [name, mutate] of Object.entries(variants)) {
            const src = secret(); mutate(src);
            const gap = gapOf(src);
            expect(gap.body).toBe(secretBody); // 原文保存於受控歷史
            expect(gap.scopeUnknown).toBe(true);
            for (const actor of actors) {
                const out = cards.filterForActor(gap, actor, undefined, undefined, cards.stampOf(gap));
                // hankOnlyNested 對 Hank 本人照 Mac 規則看原文，
                // 其餘拒絕宣告所有角色整包占位。
                if (name === 'hankOnlyNested' && actor === 'hank')
                    expect(out.body).toBe(secretBody);
                else expectWholeJson(out);
            }
        }
        // 已存報告形狀：巢狀拒絕直接讀取同樣全占位
        const stored = gapOf(secret());
        const storedSha = cards.stampOf(stored);
        stored.matters[1].permission = { scope: 'hub', state: 'ok',
            nested: { state: 'no-permission' } };
        for (const actor of actors) expectWholeJson(cards.filterForActor(stored, actor, undefined, undefined, storedSha));
    });
    test('整包 JSON 安全邊界：占位中繼資料不沿用未驗證自由文字', () => {
        const stored = { schema: SCHEMA, reportId: 'PRIVATE-SECRET-1422',
            generatedAt: 'PRIVATE-SECRET-1422', authorSeat: 'PRIVATE-SECRET-1422',
            body: secretBody, state: 'unverified', permissionUnverified: true,
            scopeUnknown: true, title: 'PRIVATE-SECRET-1422',
            matters: [{ matterId: 'PRIVATE-SECRET-1422', keyword: '私密事項',
                occurrence: 1, bodyText: '私密事項 PRIVATE-SECRET-1422 細節',
                owner: 'PRIVATE-SECRET-1422',
                permission: { scope: 'hank-only', state: 'no-permission' } }],
            items: [],
            gaps: [{ cardId: 'PRIVATE-SECRET-1422', field: 'PRIVATE-SECRET-1422',
                reason: 'PRIVATE-SECRET-1422', owner: 'PRIVATE-SECRET-1422' }] };
        // 這份不是伺服器蓋過章的報告（無章）：固定占位常數，
        // 不抄 reportId／時間／席位／事項／gaps 任何欄位。
        for (const actor of actors) {
            const out = cards.filterForActor(stored, actor, undefined, undefined, null);
            expect(out).toEqual(cards.UNVERIFIED_PLACEHOLDER);
            expectWholeJson(out);
        }
        // 可定位遮段時受限事項與中繼資料同樣不沿用未驗證文字
        const located = secret();
        located.items[1].permission = { scope: 'hank-only', state: 'no-permission' };
        located.matters[1].permission = { scope: 'hank-only', state: 'no-permission' };
        located.matters[1].matterId = 'PRIVATE-SECRET-1422';
        located.items[1].matterId = 'PRIVATE-SECRET-1422';
        const gap = gapOf(located);
        const gapSha = cards.stampOf(gap);
        gap.reportId = 'PRIVATE-SECRET-1422';
        gap.authorSeat = 'PRIVATE-SECRET-1422';
        const hankOut = cards.filterForActor(gap, 'hank', undefined, undefined, gapSha);
        expect(hankOut).toEqual(cards.UNVERIFIED_PLACEHOLDER);
        expect(JSON.stringify(hankOut)).not.toContain('PRIVATE-SECRET-1422');
        // missing 正文照看，額外欄位與中繼資料不外流
        const missing = cards.gapReport('muse-11', secretBody, [], 'missing',
            Date.parse('2026-12-31T10:20:00+08:00'));
        const missingSha = cards.stampOf(missing);
        missing.title = 'PRIVATE-SECRET-1422';
        missing.authorSeat = 'PRIVATE-SECRET-1422';
        const missingOut = cards.filterForActor(missing, 'muse-17', undefined, undefined, missingSha);
        expect(missingOut).toEqual(cards.UNVERIFIED_PLACEHOLDER);
    });
    test('正常 missing／hank-only／可定位 no-permission／身分不退步', () => {
        const hankOnly = secret();
        hankOnly.items[1].permission = { scope: 'hank-only', state: 'ok' };
        hankOnly.matters[1].permission = { scope: 'hank-only', state: 'ok' };
        const gap = gapOf(hankOnly);
        expect(cards.filterForActor(gap, 'hank', undefined, undefined, cards.stampOf(gap)).body).toBe(secretBody);
        const other = cards.filterForActor(gap, 'muse-17', undefined, undefined, cards.stampOf(gap));
        expect(other.body).toContain('公開事項完成');
        expect(JSON.stringify(other)).not.toContain('PRIVATE-SECRET-1422');
        const located = secret();
        located.items[1].permission = { scope: 'hank-only', state: 'no-permission' };
        located.matters[1].permission = { scope: 'hank-only', state: 'no-permission' };
        const hankOut = cards.filterForActor(gapOf(located), 'hank', undefined, undefined, cards.stampOf(gapOf(located)));
        expect(hankOut.body).toContain('公開事項完成');
        expect(JSON.stringify(hankOut)).not.toContain('PRIVATE-SECRET-1422');
        const missing = cards.gapReport('muse-11', secretBody, [], 'missing',
            Date.parse('2026-12-31T10:20:00+08:00'));
        for (const actor of actors)
            expect(cards.filterForActor(missing, actor, undefined, undefined, cards.stampOf(missing)).body).toBe(secretBody);
    });
});

describe('muse-37 2026-12-31 重核未解釋 2（形狀竄改＋中繼資料）', () => {
    const secretBody = '公開事項完成；私密事項 PRIVATE-SECRET-1422 細節';
    const actors = ['hank', 'admin', 'console', 'muse-17', 'commander', ''];
    const src = () => buildReport({ reportId: 'r-muse37-shape',
        generatedAt: '2026-12-31T10:20:00+08:00', authorSeat: 'muse-11', body: secretBody,
        matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成',
                card: base({ keyword: '公開事項' }) },
            { matterId: 'b', keyword: '私密事項', bodyText: '私密事項 PRIVATE-SECRET-1422 細節',
                card: base({ cardId: 'r-muse37-secret', keyword: '私密事項',
                    permission: { scope: 'hank-only', state: 'no-permission' } }) }] });
    const gapOf = s => cards.gapReport('muse-11', secretBody, [], 'unverified',
        Date.parse('2026-12-31T10:20:00+08:00'), s);
    const expectWholeJson = out => {
        expect(out.body).toBe('（智慧卡未驗證，內容不顯示）');
        expect(JSON.stringify(out)).not.toContain('PRIVATE-SECRET-1422');
        expect(JSON.stringify(out)).not.toContain('私密事項');
        expect(JSON.stringify(out)).not.toContain('公開事項完成');
    };
    // 修前（head 11abef4e6）：unverified 報告 state 竄改成 ok／verified／
    // 空字串／null／數字／物件／陣列／no-permission／任意字串後不再走
    // filterGapReport，整包 JSON 全角色讀到私密原文（54/54）；已驗證
    // 形狀 items 錯型或被刪原樣回傳（15/15）。讀取端正向驗證形狀，
    // 無法確認且任一層有受限宣告預設拒絕整包占位。
    test('報告形狀竄改預設拒絕：state 與 items 竄改全角色整包占位', () => {
        // 章是寫入當下那份的章；存下後任何竄改都對不上、回固定占位。
        for (const st of ['ok', 'verified', '', null, 42, {}, [], 'no-permission', 'whatever']) {
            const stored = gapOf(src());
            const sha = cards.stampOf(stored);
            stored.state = st;
            for (const actor of actors) expectWholeJson(cards.filterForActor(stored, actor, undefined, undefined, sha));
        }
        for (const items of [null, 'x', {}, 42, undefined]) {
            const stored = src();
            stored.matters[1].permission = { scope: 'hank-only', state: 'ok' };
            const sha = cards.stampOf(stored);
            if (items === undefined) delete stored.items; else stored.items = items;
            for (const actor of actors) expectWholeJson(cards.filterForActor(stored, actor, undefined, undefined, sha));
        }
        // matters 錯型、missing 帶受限宣告同樣對不上章
        const mattersBad = gapOf(src());
        const mattersSha = cards.stampOf(mattersBad);
        mattersBad.matters = { permission: { scope: 'hank-only', state: 'no-permission' } };
        for (const actor of actors) expectWholeJson(cards.filterForActor(mattersBad, actor, undefined, undefined, mattersSha));
        const missingBad = cards.gapReport('muse-11', secretBody, [], 'missing',
            Date.parse('2026-12-31T10:20:00+08:00'));
        const missingSha = cards.stampOf(missingBad);
        missingBad.matters = [{ matterId: 'b', keyword: '私密事項',
            bodyText: '私密事項 PRIVATE-SECRET-1422 細節',
            permission: { scope: 'hank-only', state: 'no-permission' } }];
        for (const actor of actors) expectWholeJson(cards.filterForActor(missingBad, actor, undefined, undefined, missingSha));
        // 無章的舊形狀 JSON 不相容分支，一律固定占位（smart_cards
        // 欄位是空的舊回報由呼叫端照舊顯示，不進讀取閘門）
        const legacy = { legacy: true, body: '公開事項完成' };
        expect(cards.filterForActor(legacy, 'muse-17', undefined, undefined, null))
            .toEqual(cards.UNVERIFIED_PLACEHOLDER);
    });
    // 修前：已驗證受限輸出頂層 state／permissionUnverified／
    // smartCardsMissing／scopeUnknown 竄改成私密字串原樣回傳，整包
    // JSON 查得到 4 處。只回固定安全值。
    test('已驗證受限輸出中繼資料只回固定安全值', () => {
        for (const field of ['state', 'permissionUnverified', 'smartCardsMissing', 'scopeUnknown']) {
            const stored = src();
            const sha = cards.stampOf(stored);
            stored[field] = 'PRIVATE-SECRET-1422';
            for (const actor of actors) {
                const out = cards.filterForActor(stored, actor, undefined, undefined, sha);
                expect(out).toEqual(cards.UNVERIFIED_PLACEHOLDER);
            }
        }
        const all = src();
        const allSha = cards.stampOf(all);
        all.state = 'PRIVATE-SECRET-1422';
        all.permissionUnverified = 'PRIVATE-SECRET-1422';
        all.smartCardsMissing = 'PRIVATE-SECRET-1422';
        all.scopeUnknown = 'PRIVATE-SECRET-1422';
        for (const actor of actors) expectWholeJson(cards.filterForActor(all, actor, undefined, undefined, allSha));
        // 正常已驗證受限遮段不退步：公開照看、私密遮、Hank 看原文卡
        const normal = src();
        normal.items[1].permission = { scope: 'hank-only', state: 'ok' };
        const other = cards.filterForActor(normal, 'muse-17', undefined, undefined, cards.stampOf(normal));
        expect(other.body).toContain('公開事項完成');
        expect(JSON.stringify(other)).not.toContain('PRIVATE-SECRET-1422');
        expect(other.state).toBeUndefined();
        expect(cards.filterForActor(normal, 'hank', undefined, undefined, cards.stampOf(normal)).body).toBe(secretBody);
    });
});

describe('muse-37 2026-12-31 重核未解釋 2（正式形狀 items 竄改＋permission 錯型）', () => {
    const secretBody = '公開事項完成；私密事項 PRIVATE-SECRET-1422 細節';
    const actors = ['hank', 'admin', 'console', 'muse-17', 'commander', ''];
    // 正式已驗證形狀：matters 不帶 permission，宣告只在 items
    const src = () => buildReport({ reportId: 'r-muse37-formal',
        generatedAt: '2026-12-31T10:20:00+08:00', authorSeat: 'muse-11', body: secretBody,
        matters: [{ matterId: 'a', keyword: '公開事項', bodyText: '公開事項完成',
                card: base({ keyword: '公開事項' }) },
            { matterId: 'b', keyword: '私密事項', bodyText: '私密事項 PRIVATE-SECRET-1422 細節',
                card: base({ cardId: 'r-muse37-formal-secret', keyword: '私密事項',
                    permission: { scope: 'hank-only', state: 'no-permission' } }) }] });
    const expectWholeJson = out => {
        expect(out.body).toBe('（智慧卡未驗證，內容不顯示）');
        expect(JSON.stringify(out)).not.toContain('PRIVATE-SECRET-1422');
        expect(JSON.stringify(out)).not.toContain('私密事項');
        expect(JSON.stringify(out)).not.toContain('公開事項完成');
    };
    // 修前（head a32766396）：正式形狀 items 改 null／字串／物件／
    // 數字／布林／刪除，matters 不帶宣告，restrictedDeclared 為假走
    // legacy 原樣回傳，全角色整包讀到私密原文（36/36）。帶 v1 結構
    // 但不符合正式形狀一律整包占位，不靠還剩受限宣告判斷。
    test('正式形狀 items 竄改與對應破壞全角色整包占位', () => {
        for (const items of [null, 'x', {}, 42, true, undefined, []]) {
            const stored = src();
            const sha = cards.stampOf(stored);
            if (items === undefined) delete stored.items; else stored.items = items;
            for (const actor of actors) expectWholeJson(cards.filterForActor(stored, actor, undefined, undefined, sha));
            expectWholeJson(cards.filterForActor(stored, 'admin', undefined,
                { isHubOwner: true }, sha));
        }
        // matters／items 對應破壞、schema 竄改同屬形狀不可信
        for (const mutate of [
            r => { r.matters = []; },
            r => { r.items = [r.items[0]]; },
            r => { r.items[1].matterId = 'a'; },
            r => { r.items[1].keyword = '公開事項'; },
            r => { delete r.schema; },
            r => { r.schema = 'whatever'; },
        ]) {
            const stored = src(); const sha = cards.stampOf(stored); mutate(stored);
            for (const actor of actors) expectWholeJson(cards.filterForActor(stored, actor, undefined, undefined, sha));
        }
        // unverified matters 空陣列：宣告被拿掉，Hank 也不讀原文
        const gap = cards.gapReport('muse-11', secretBody, [], 'unverified',
            Date.parse('2026-12-31T10:20:00+08:00'), src());
        const gapSha = cards.stampOf(gap);
        gap.matters = [];
        for (const actor of actors) expectWholeJson(cards.filterForActor(gap, actor, undefined, undefined, gapSha));
        // 無章舊形狀 JSON 一律固定占位，不留相容分支
        expect(cards.filterForActor({ legacy: true, body: '公開事項完成' },
            'muse-17', undefined, undefined, null)).toEqual(cards.UNVERIFIED_PLACEHOLDER);
    });
    // 修前：items[i].permission 改字串 'no-permission' Hank 讀到原文；
    // permission 刪除 Hank 讀到原文、非 Hank 直接 TypeError。已驗證
    // 形狀要求每張卡 permission 恰好 {scope,state?} 已知值，無法
    // 確認預設拒絕且不得 throw。
    test('已驗證 permission 錯型或缺失預設拒絕不 throw', () => {
        for (const perm of ['no-permission', 'hank-only', null, 42, true,
            [{ scope: 'hank-only', state: 'no-permission' }],
            { scope: 'hank-only', state: 'no-permission', nested: { state: 'ok' } },
            { scope: 'whatever', state: 'ok' },
            { scope: 'hub', state: 'whatever' },
            { state: 'no-permission' }, undefined]) {
            const stored = src();
            const sha = cards.stampOf(stored);
            if (perm === undefined) delete stored.items[1].permission;
            else stored.items[1].permission = perm;
            for (const actor of actors) expectWholeJson(cards.filterForActor(stored, actor, undefined, undefined, sha));
        }
        // 正常已驗證不退步：no-permission 只遮該段、公開照看；
        // hank-only 本人看原文、其他人只遮私密段；missing 正文照看
        const located = src();
        const hankOut = cards.filterForActor(located, 'hank', undefined, undefined, cards.stampOf(located));
        expect(hankOut.body).toContain('公開事項完成');
        expect(JSON.stringify(hankOut)).not.toContain('PRIVATE-SECRET-1422');
        const hankOnly = src();
        hankOnly.items[1].permission = { scope: 'hank-only', state: 'ok' };
        expect(cards.filterForActor(hankOnly, 'hank', undefined, undefined, cards.stampOf(hankOnly)).body).toBe(secretBody);
        const other = cards.filterForActor(hankOnly, 'muse-17', undefined, undefined, cards.stampOf(hankOnly));
        expect(other.body).toContain('公開事項完成');
        expect(JSON.stringify(other)).not.toContain('PRIVATE-SECRET-1422');
        const missing = cards.gapReport('muse-11', secretBody, [], 'missing',
            Date.parse('2026-12-31T10:20:00+08:00'));
        for (const actor of actors)
            expect(cards.filterForActor(missing, actor, undefined, undefined, cards.stampOf(missing)).body).toBe(secretBody);
    });
});

describe('Mac 定版 2026-12-31（寫入蓋章、讀取認章、占位常數）', () => {
    const body = '公開事項完成；私密事項完成。';
    const mkCard = (cardId, keyword, scope) => base({ cardId, keyword,
        permission: { scope, state: 'ok' } });
    const legal = buildReport({ reportId: 'hourly-20261231-0900',
        generatedAt: '2026-12-31T09:00:00+08:00', authorSeat: 'muse-11', body,
        matters: [
            { matterId: 'm-public', keyword: '公開事項', bodyText: '公開事項完成',
                card: mkCard('c-public', '公開事項', 'hub') },
            { matterId: 'm-secret', keyword: '私密事項', bodyText: '私密事項完成',
                card: mkCard('c-secret', '私密事項', 'hank-only') }] });
    const missing = cards.gapReport('muse-11', body,
        [{ cardId: null, field: 'smartCards', reason: '沒附智慧卡', owner: 'muse-11' }],
        'missing', Date.parse('2026-12-31T09:00:00+08:00'));
    const unverified = cards.gapReport('muse-11', body,
        [{ cardId: null, field: 'entity', reason: '驗證讀不到資料庫', owner: 'muse-11' }],
        'unverified', Date.parse('2026-12-31T09:00:00+08:00'), { matters: [
            { matterId: 'm-public', keyword: '公開事項', occurrence: 1,
                bodyText: '公開事項完成', permission: { scope: 'hub', state: 'ok' } },
            { matterId: 'm-secret', keyword: '私密事項', occurrence: 1,
                bodyText: '私密事項完成', permission: { scope: 'hank-only', state: 'ok' } }],
        items: [
            { cardId: 'c-public', matterId: 'm-public', keyword: '公開事項',
                reference: { keyword: '公開事項', occurrence: 1, start: 0, end: 4 },
                permission: { scope: 'hub', state: 'ok' } },
            { cardId: 'c-secret', matterId: 'm-secret', keyword: '私密事項',
                reference: { keyword: '私密事項', occurrence: 1, start: 7, end: 11 },
                permission: { scope: 'hank-only', state: 'ok' } }] });
    const readers = ['hank', 'console', 'admin', 'muse-17'];
    test('三份報告走遍每欄位路徑竄改（刪／改型別／改值／多加欄位）一律固定占位常數', () => {
        const pathsOf = (v, p, out) => {
            out.push(p);
            if (Array.isArray(v)) v.forEach((x, i) => pathsOf(x, [...p, i], out));
            else if (v && typeof v === 'object')
                Object.keys(v).forEach(k => pathsOf(v[k], [...p, k], out));
            return out;
        };
        const get = (root, p) => p.reduce((a, k) => a[k], root);
        const mutate = (root, p, op) => {
            const parent = get(root, p.slice(0, -1)), key = p[p.length - 1], cur = parent[key];
            if (op === 'delete') {
                if (Array.isArray(parent)) parent.splice(key, 1); else delete parent[key];
            } else if (op === 'retype') parent[key] = typeof cur === 'string' ? 12345 : '竄改型別';
            else if (op === 'change') parent[key] = typeof cur === 'string' ? cur + '竄改'
                : typeof cur === 'number' ? cur + 1 : typeof cur === 'boolean' ? !cur : '竄改值';
            else if (Array.isArray(cur)) cur.push('竄改'); else cur.__tamper = '竄改';
        };
        let total = 0;
        for (const report of [legal, missing, unverified]) {
            const sha = cards.stampOf(report);
            for (const p of pathsOf(report, [], [])) {
                if (!p.length) continue;
                const cur = get(report, p);
                const ops = ['delete', 'retype',
                    cur && typeof cur === 'object' ? 'add' : 'change'];
                for (const op of ops) for (const actor of readers) {
                    const mutated = structuredClone(report);
                    mutate(mutated, p, op); total++;
                    expect(cards.filterForActor(mutated, actor, undefined, undefined, sha))
                        .toEqual(cards.UNVERIFIED_PLACEHOLDER);
                }
            }
        }
        expect(total).toBe(1788);
    });
    test('沒改的三份讀出來跟正確輸出一樣（即時權限過濾不動）', () => {
        expect(cards.filterForActor(legal, 'hank', undefined, undefined, cards.stampOf(legal)))
            .toEqual(legal);
        const other = cards.filterForActor(legal, 'muse-17', undefined, undefined, cards.stampOf(legal));
        expect(other.body).toContain('公開事項完成');
        expect(other.body).not.toContain('私密事項');
        expect(other.items[1].payload).toBeUndefined();
        for (const actor of readers)
            expect(cards.filterForActor(missing, actor, undefined, undefined, cards.stampOf(missing)).body)
                .toBe(body);
        expect(cards.filterForActor(unverified, 'hank', undefined, undefined, cards.stampOf(unverified)).body)
            .toBe(body);
        const unverifiedOther = cards.filterForActor(unverified, 'muse-17',
            undefined, undefined, cards.stampOf(unverified));
        expect(unverifiedOther.body).toContain('公開事項完成');
        expect(unverifiedOther.body).not.toContain('私密事項');
        expect(unverifiedOther.items).toEqual([]);
    });
    test('章空白／錯值／大小寫不同／JSON 不是物件，一律固定占位常數', () => {
        const sha = cards.stampOf(legal);
        for (const bad of ['', null, undefined, '0'.repeat(64), sha.toUpperCase(), ' ' + sha])
            for (const actor of readers)
                expect(cards.filterForActor(legal, actor, undefined, undefined, bad))
                    .toEqual(cards.UNVERIFIED_PLACEHOLDER);
        for (const bad of ['x', 42, null, [], true])
            for (const actor of readers)
                expect(cards.filterForActor(bad, actor, undefined, undefined, sha))
                    .toEqual(cards.UNVERIFIED_PLACEHOLDER);
    });
    test('寫入蓋章：每小時表與歷史表同章、冪等沿用原章、存後竄改讀占位', async () => {
        const db = pool();
        const out = await cards.saveHourly(db, { holder: 'muse-11', body: legal.body,
            now: Date.parse('2026-12-31T09:00:00+08:00'), report: legal, storedCards: legal });
        expect(out.sha).toBe(cards.stampOf(legal));
        expect(out.saved.smart_cards_sha).toBe(out.sha);
        const hist = await cards.getHistory(db, legal.reportId);
        expect(hist.sha).toBe(out.sha);
        expect((await cards.filterForActorLive(pool(), hist.report, 'hank', undefined, hist.sha)).body)
            .toBe(body);
        const again = await cards.saveHourly(db, { holder: 'muse-11', body: legal.body,
            now: Date.parse('2026-12-31T09:05:00+08:00'), report: legal, storedCards: legal });
        expect(again.sha).toBe(out.sha);
        // 存下後竄改歷史 JSON：章對不上，四種讀者都回固定占位
        db.history.get(legal.reportId).report.body = '竄改正文';
        const tampered = await cards.getHistory(db, legal.reportId);
        for (const actor of readers)
            expect(await cards.filterForActorLive(pool(), tampered.report, actor, undefined, tampered.sha))
                .toEqual(cards.UNVERIFIED_PLACEHOLDER);
        // 缺件報告由伺服器產生也一樣蓋章
        const db2 = pool();
        const gapOut = await cards.saveHourly(db2, { holder: 'muse-11', body,
            now: Date.parse('2026-12-31T09:00:00+08:00'), report: null, storedCards: missing });
        expect(gapOut.sha).toBe(cards.stampOf(missing));
        expect(gapOut.saved.smart_cards_sha).toBe(gapOut.sha);
        expect((await cards.getHistory(db2, missing.reportId)).sha).toBe(gapOut.sha);
    });
    test('舊無章歷史快照冪等重送不得自動補章變已驗證（Dot 2026-12-31 複審）', async () => {
        // 隔離舊資料：功能上線前存的歷史列，smart_cards_sha 為 NULL，
        // 內容未經本次寫入完整驗證。同 reportId 同內容重送走冪等分支。
        for (const old of [legal, missing, unverified]) {
            const db = pool();
            const frozen = freezeReport(old);
            db.history.set(old.reportId, { report_hash: cards.stampOf(frozen),
                smart_cards_sha: null, report: structuredClone(frozen) });
            const out = await cards.saveHourly(db, { holder: 'muse-11', body: old.body,
                now: Date.parse('2026-12-31T09:05:00+08:00'),
                report: old.state ? null : old, storedCards: old });
            // 不補章：回傳、每小時表、歷史表三處章都維持 null
            expect(out.sha).toBeNull();
            expect(out.saved.smart_cards_sha).toBeNull();
            const hist = await cards.getHistory(db, old.reportId);
            expect(hist.sha).toBeNull();
            expect(db.history.get(old.reportId).smart_cards_sha).toBeNull();
            // 讀取四種讀者一律固定占位，整包查不到私密字串
            for (const actor of readers) {
                const read = await cards.filterForActorLive(pool(), hist.report,
                    actor, undefined, hist.sha);
                expect(read).toEqual(cards.UNVERIFIED_PLACEHOLDER);
                expect(JSON.stringify(read)).not.toContain('私密事項');
            }
            // 每小時目前欄位同樣無章，讀取占位
            expect(cards.filterForActor(out.saved.smart_cards, 'hank',
                undefined, undefined, out.saved.smart_cards_sha))
                .toEqual(cards.UNVERIFIED_PLACEHOLDER);
        }
        // 對照：有章舊列冪等重送沿用原章、照常讀（不退步）
        const db = pool();
        const first = await cards.saveHourly(db, { holder: 'muse-11', body: legal.body,
            now: Date.parse('2026-12-31T09:00:00+08:00'), report: legal, storedCards: legal });
        const again = await cards.saveHourly(db, { holder: 'muse-11', body: legal.body,
            now: Date.parse('2026-12-31T09:05:00+08:00'), report: legal, storedCards: legal });
        expect(again.sha).toBe(first.sha);
        expect(again.saved.smart_cards_sha).toBe(first.sha);
    });
});

describe('看板卡 1424 次要素材契約（封面/字幕/多素材/UI 前後圖）', () => {
    const ASSETS = { ...ATTACH,
        4: { id: 4, task_id: 1422, mime: 'image/png', sha256: 'dd' },
        5: { id: 5, task_id: 1422, mime: 'text/vtt', sha256: 'ee' },
        6: { id: 6, task_id: 9999, mime: 'image/png', sha256: 'ff' },
        7: { id: 7, task_id: 1422, mime: 'image/png', sha256: 'gg', removed_at: '2026-12-31' } };
    const actx = { ...ctx, attachmentInfo: id => ASSETS[id] || null };
    const asset = (attachmentId, sha256, over = {}) =>
        ({ attachmentId, taskId: 1422, version: 'v2', sha256, ...over });
    const video = payload => report([base({ cardId: 'a-video', type: 'video', keyword: '影片成品',
        entity: { kind: 'attachment', sourceId: 3, taskId: 1422, verified: true },
        snapshot: { at: '2026-12-30T21:00:00+08:00', version: 'v2' },
        evidence: [{ kind: 'attachment', id: 3, version: 'v2', sha256: 'cc' }],
        payload: { attachmentId: 3, durationSec: 60, version: 'v2', sha256: 'cc', ...payload } })]);
    test('正例：封面+字幕宣告物件經核實通過', () => {
        const r = validateReport(video({ cover: asset(4, 'dd'), caption: asset(5, 'ee') }), actx);
        expect(r).toEqual({ ok: true, legacy: false, gaps: [] });
    });
    test('負控缺件：封面附件查無被擋', () => {
        const r = validateReport(video({ cover: asset(404, 'dd') }), actx);
        expect(r.ok).toBe(false);
        expect(r.gaps.some(g => g.field === 'payload.cover' && g.reason.includes('缺件'))).toBe(true);
    });
    test('負控錯版：字幕版本與快照不一致、雜湊不符被擋', () => {
        const r = validateReport(video({ caption: asset(5, 'ee', { version: 'v9' }) }), actx);
        expect(r.gaps.some(g => g.field === 'payload.caption.version')).toBe(true);
        const r2 = validateReport(video({ caption: asset(5, 'zz') }), actx);
        expect(r2.gaps.some(g => g.field === 'payload.caption.sha256')).toBe(true);
    });
    test('負控歸屬/類型/有效性：別卡附件、字幕是圖、已移除被擋', () => {
        const r = validateReport(video({ cover: asset(6, 'ff') }), actx);
        expect(r.gaps.some(g => g.field === 'payload.cover.taskId')).toBe(true);
        const r2 = validateReport(video({ caption: asset(4, 'dd') }), actx);
        expect(r2.gaps.some(g => g.field === 'payload.caption' && g.reason.includes('類型'))).toBe(true);
        const r3 = validateReport(video({ cover: asset(7, 'gg') }), actx);
        expect(r3.gaps.some(g => g.reason.includes('過期移除'))).toBe(true);
    });
    test('負控裸編號舊欄位未核實被擋', () => {
        const r = validateReport(video({ coverAttachmentId: 4, captionAttachmentId: 5 }), actx);
        expect(r.ok).toBe(false);
        expect(r.gaps.some(g => g.field === 'payload.coverAttachmentId')).toBe(true);
        expect(r.gaps.some(g => g.field === 'payload.captionAttachmentId')).toBe(true);
    });
    test('貼文多素材逐件核實；kind 與實際類型不符被擋', () => {
        const post = media => report([base({ cardId: 'a-post', type: 'post', keyword: '貼文草稿',
            evidence: [{ kind: 'attachment', id: 1, version: 'v2', sha256: 'aa' }],
            snapshot: { at: '2026-12-30T21:00:00+08:00', version: 'v2' },
            payload: { platform: 'instagram', copy: '文案', status: '待審', version: 'v2', media } })]);
        const ok = validateReport(post([{ ...asset(4, 'dd'), kind: 'image' },
            { ...asset(3, 'cc'), kind: 'video' }]), actx);
        expect(ok.ok).toBe(true);
        const bad = validateReport(post([{ ...asset(4, 'dd'), kind: 'video' }]), actx);
        expect(bad.ok).toBe(false);
        expect(bad.gaps.some(g => g.field === 'payload.media[0]')).toBe(true);
    });
    test('UI 前後圖核實；宣稱正式缺 After 被擋', () => {
        const task = payload => report([base({ cardId: 'a-task', keyword: '智慧卡契約',
            snapshot: { at: '2026-12-30T21:00:00+08:00', version: 'v2' },
            evidence: [{ kind: 'attachment', id: 1, version: 'v2', sha256: 'aa' }],
            payload: { status: 'reviewing', ...payload } })]);
        expect(validateReport(task({ before: asset(4, 'dd'), after: asset(1, 'aa'),
            uiFormal: true }), actx).ok).toBe(true);
        const bad = validateReport(task({ before: asset(4, 'dd'), uiFormal: true }), actx);
        expect(bad.gaps.some(g => g.field === 'payload.uiFormal')).toBe(true);
    });
    test('負控失權：no-permission 卡帶素材 payload 被擋', () => {
        const r = validateReport(report([base({ cardId: 'a-video', type: 'video', keyword: '影片成品',
            entity: { kind: 'attachment', sourceId: 3, taskId: 1422, verified: true },
            permission: { scope: 'hank-only', state: 'no-permission' },
            payload: { attachmentId: 3, durationSec: 60, version: 'v1', cover: asset(4, 'dd') } })]), actx);
        expect(r.ok).toBe(false);
        expect(r.gaps.some(g => g.field === 'payload')).toBe(true);
    });

    // Dot 唯一必修：寫入時核實通過的次要素材，讀取時失效要安全降級，
    // 不再顯示成正式成品（整卡無權限占位、不回 payload 與素材引用）。
    const livePool = rows => pool({ attachments: Object.keys(rows).map(Number),
        attachmentRows: rows });
    const readLive = async (rep, rows) =>
        cards.filterForActorLive(livePool(rows), rep, 'muse-17', undefined, cards.stampOf(rep));
    test('讀取正例：封面+字幕仍有效，照常顯示正式成品', async () => {
        const rep = video({ cover: asset(4, 'dd'), caption: asset(5, 'ee') });
        const out = await readLive(rep, ASSETS);
        expect(out.items[0].permission).toEqual({ scope: 'hub', state: 'ok' });
        expect(out.items[0].payload.cover.attachmentId).toBe(4);
        expect(out.items[0].payload.caption.attachmentId).toBe(5);
    });
    test('讀取負控：封面寫入後被移除，整卡降級不顯示成品', async () => {
        const rep = video({ cover: asset(4, 'dd'), caption: asset(5, 'ee') });
        const rows = { ...ASSETS, 4: { ...ASSETS[4], removed_at: '2027-01-01' } };
        const out = await readLive(rep, rows);
        expect(out.items[0].permission.state).toBe('no-permission');
        expect(out.items[0].payload).toBeUndefined();
        expect(JSON.stringify(out)).not.toContain('"attachmentId":4');
    });
    test('讀取負控：字幕雜湊已變更（版本不符）降級', async () => {
        const rep = video({ cover: asset(4, 'dd'), caption: asset(5, 'ee') });
        const rows = { ...ASSETS, 5: { ...ASSETS[5], sha256: 'changed' } };
        const out = await readLive(rep, rows);
        expect(out.items[0].permission.state).toBe('no-permission');
        expect(out.items[0].payload).toBeUndefined();
    });
    test('讀取負控：素材查無／歸屬被改到別卡降級', async () => {
        const rep = video({ cover: asset(4, 'dd') });
        const missing = { ...ASSETS }; delete missing[4];
        expect((await readLive(rep, missing)).items[0].permission.state)
            .toBe('no-permission');
        const moved = { ...ASSETS, 4: { ...ASSETS[4], task_id: 9999 } };
        expect((await readLive(rep, moved)).items[0].permission.state)
            .toBe('no-permission');
    });
    test('讀取負控：貼文多素材一件移除、UI After 移除、舊裸編號欄位降級', async () => {
        const post = report([base({ cardId: 'a-post', type: 'post', keyword: '貼文草稿',
            evidence: [{ kind: 'attachment', id: 1, version: 'v2', sha256: 'aa' }],
            snapshot: { at: '2026-12-30T21:00:00+08:00', version: 'v2' },
            payload: { platform: 'instagram', copy: '文案', status: '待審', version: 'v2',
                media: [{ ...asset(4, 'dd'), kind: 'image' },
                    { ...asset(3, 'cc'), kind: 'video' }] } })]);
        const postRows = { ...ASSETS, 3: { ...ASSETS[3], removed_at: '2027-01-01' } };
        expect((await readLive(post, postRows)).items[0].permission.state)
            .toBe('no-permission');
        expect((await readLive(post, ASSETS)).items[0].payload.media).toHaveLength(2);
        const task = report([base({ cardId: 'a-task', keyword: '智慧卡契約',
            snapshot: { at: '2026-12-30T21:00:00+08:00', version: 'v2' },
            evidence: [{ kind: 'attachment', id: 1, version: 'v2', sha256: 'aa' }],
            payload: { status: 'reviewing', before: asset(4, 'dd'),
                after: asset(1, 'aa'), screenshot: asset(4, 'dd'),
                target: asset(4, 'dd'), uiFormal: true } })]);
        expect((await readLive(task, ASSETS)).items[0].payload.uiFormal).toBe(true);
        const afterGone = { ...ASSETS, 1: { ...ASSETS[1], removed_at: '2027-01-01' } };
        expect((await readLive(task, afterGone)).items[0].permission.state)
            .toBe('no-permission');
        const legacy = video({ coverAttachmentId: 4 });
        expect((await readLive(legacy, ASSETS)).items[0].permission.state)
            .toBe('no-permission');
    });
});
