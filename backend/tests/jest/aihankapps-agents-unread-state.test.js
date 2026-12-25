/**
 * 12/25 18:53：總站連不上 Muse 的瀏覽器 52 秒，收集剛好在那時讀到空的分頁清單，40 個 Agent 全是「讀不到」；
 * 總覽卻寫「工作中 1、Agent 卡住／離線 0」，同時底下有 25 張已接手。狀態讀不到不可以數成 0。
 */
/* global describe, test, expect, jest */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const pub = require('../../aihankapps-public-agents');
const store = require('../../aihankapps-hub-store');

const T1847 = Date.UTC(2026, 11, 25, 10, 47), T1853 = Date.UTC(2026, 11, 25, 10, 53), T1859 = Date.UTC(2026, 11, 25, 10, 59);
const plain = v => JSON.parse(JSON.stringify(v));
// 40 個 Muse 加 Dot；statuses 依序給 Muse，不夠的補最後一個
function snapshot(asOf, statuses, dot = 'working') {
    return { v: 1, asOf, nodes: [
        { id: 'commander', kind: 'commander', label: '總指揮', status: 'ok' },
        ...Array.from({ length: 40 }, (_, i) => ({ id: 'muse-' + (i + 1), kind: 'agent', label: 'muse-' + (i + 1), status: statuses[Math.min(i, statuses.length - 1)] })),
        { id: 'dot', kind: 'agent', label: 'Dot', status: dot },
    ], links: [], events: [] };
}
const unread = asOf => snapshot(asOf, ['unknown']);
const normal = snapshot(T1847, [...Array(23).fill('working'), 'waiting', 'waiting', 'stuck', 'idle']);

function renderer() {
    const window = {}, document = { readyState: 'loading', addEventListener() {} };
    const context = vm.createContext({ window, document });
    for (const file of ['shared/agents-constellation.js', 'agents/agents.js'])
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/AiHankApps', file), 'utf8'), context);
    return { H: window.HubAgents, PA: window.PublicAgents };
}
// 兩個地方的總覽：中樞用存下來的快照，公開頁用公開答案
function overviews(stored) {
    const { H, PA } = renderer(), answer = plain(pub.publicAgents(stored));
    return { answer, hub: H.overviewDetail(stored, null), page: H.overviewDetail(PA.adapt(answer).snapshot, null, 'public'),
        centre: H.RENDER.commander({ label: '總指揮' }, stored) };
}
const row = (name, value) => `<span>${name}</span><b>${value}</b>`;

// 只留一列的假資料庫：匯入時讀得到上一份
function pool() {
    let kept = null;
    const query = jest.fn(async (sql, params = []) => {
        if (/^SELECT detail->'agents' AS agents FROM aihankapps_hub_sources WHERE id = 'agents'/.test(sql)) return { rows: kept ? [{ agents: kept.agents }] : [] };
        if (/INSERT INTO aihankapps_hub_sources/.test(sql) && params[0] === 'agents') kept = JSON.parse(params[2]);
        return { rows: [], rowCount: 0 };
    });
    return { query, connect: async () => ({ query, release() {} }), stored: () => kept.agents };
}
const put = (db, snap) => store.importEnvelope(db, { schemaVersion: 1, source: 'agents', collectedAt: snap.asOf, series: [], facts: [], notes: [], agents: snap });

describe('Agent 狀態讀不到時的總覽', () => {
    test('全部讀不到、也沒有上一份：寫讀取中，不寫「工作中 1」也不寫 0', () => {
        const { answer, hub, page, centre } = overviews(unread(T1853));
        for (const html of [hub, page]) {
            for (const name of ['工作中', '等批准', 'Agent 卡住／離線']) expect(html).toContain(row(name, '—'));
            expect(html).toContain('狀態讀取中，稍後更新');
        }
        expect(centre).toContain('狀態讀取中');
        expect(centre).not.toContain('1 工作');
        expect(answer.overview).toEqual({ agents: 41, unknown: 40, working: null, waiting: null, stuck: null });
    });

    test('有上一份：沿用它的數字並寫出時間；連續讀不到也還是那一份，恢復後就不再提', async () => {
        const db = pool();
        await put(db, normal);
        expect(db.stored().lastRead).toBeUndefined();
        for (const at of [T1853, T1853 + 5 * 60000]) {
            await put(db, unread(at));
            const { answer, hub, page, centre } = overviews(db.stored());
            for (const html of [hub, page]) {
                expect(html).toContain(row('工作中', 24));
                expect(html).toContain(row('等批准', 2));
                expect(html).toContain(row('Agent 卡住／離線', 1));
                expect(html).toContain('18:47 的狀態');
            }
            expect(centre).toContain('24 工作・2 等待・1 卡住');
            expect(answer.overview).toEqual({ agents: 41, unknown: 40, working: 24, waiting: 2, stuck: 1, asOf: T1847 });
        }
        await put(db, { ...normal, asOf: T1859 });
        expect(db.stored().lastRead).toBeUndefined();
        expect(overviews(db.stored()).page).not.toContain('的狀態');
    });

    test('少數讀不到：照常數，另外標讀不到幾個', () => {
        const { answer, hub, page } = overviews(snapshot(T1859, [...Array(30).fill('working'), 'stuck', 'idle', 'idle', 'idle', 'idle', 'unknown']));
        for (const html of [hub, page]) {
            expect(html).toContain(row('工作中', 31));
            expect(html).toContain(row('Agent 卡住／離線', 1));
            expect(html).toContain('讀不到 5');
        }
        expect(answer.overview).toEqual({ agents: 41, unknown: 5, working: 31, waiting: 0, stuck: 1 });
    });

    test('上一份的數字只能由伺服器自己放，收集端送來的不收', async () => {
        await expect(put(pool(), { ...normal, lastRead: { asOf: T1847, working: 99, waiting: 0, stuck: 0 } })).rejects.toMatchObject({ code: 'IMPORT_AGENTS' });
    });
});
