'use strict';
// 看板卡 1347 接線（Mac 2026-12-29 22:12 六點）：中樞後端收資料時直接呼叫
// aihankapps-invariant-checks.js，不另寫一份規則。資料照收、不退件；
// 不合的寫成一列（哪個數字、寫多少、算出多少、差多少、誰負責），
// 全部對上也寫一列「數字核對：查了幾項、都對」＋時間，看得出有在跑。
// 欄位名照現在真的存的資料（video-line / gap-scan / 社團人數行）；
// 缺欄位寫「沒查到」，不算通過。
const { checkI1, checkI3, checkI6, checkI7 } = require('./aihankapps-invariant-checks');

const row = (id, name, written, computed, owner, ok, detail) => ({
    id, name, written, computed,
    diff: (typeof written === 'number' && typeof computed === 'number') ? written - computed : null,
    owner: owner || '未填', ok: !!ok, detail,
});
function finish(rows, nowMs) {
    const bad = rows.filter(r => !r.ok).length;
    const at = new Date(nowMs).toISOString();
    rows.push(row('summary', '數字核對', rows.length, rows.length - bad, 'muse-17', bad === 0,
        bad === 0 ? `查了 ${rows.length} 項、都對 ${at}` : `查了 ${rows.length} 項、差 ${bad} 項 ${at}`));
    return { at, checked: rows.length - 1, ok: bad === 0, rows };
}

// 1. 每日影片包（video-line）：I1 產出＝已上架＋等上架＋淘汰。
//    產出數另有 reconcile.recorded（工作總站自己的紀錄）可對，不拿同一份清單自己對自己；
//    reconcile 的 diff / reportedUploaded 與 uploaded 對不上也列一列。
function videoCheck(payload, nowMs = Date.now()) {
    const rows = [];
    const deliveries = payload && payload.deliveries, older = payload && payload.olderTotals;
    if (!Array.isArray(deliveries) || !older) {
        rows.push(row('I1', '影片產出', null, null, 'muse-30', false, '沒查到 deliveries/olderTotals'));
        return finish(rows, nowMs);
    }
    const n = s => deliveries.filter(d => d.status === s).length;
    const published = n('uploaded') + (older.uploaded || 0);
    const pending = n('waiting') + n('scheduled') + (older.waiting || 0);
    const discarded = n('dropped') + (older.dropped || 0);
    const produced = deliveries.length + (older.uploaded || 0) + (older.waiting || 0) + (older.dropped || 0);
    const i1 = checkI1({ produced, published, pending, discarded });
    rows.push(row('I1', '影片產出＝已上架＋等上架＋淘汰', produced, published + pending + discarded, 'muse-30', i1.ok, i1.detail));
    const days = payload.reconcile && payload.reconcile.days;
    if (!Array.isArray(days)) {
        rows.push(row('I1', '影片對帳 reconcile', null, null, 'muse-30', false, '沒查到 reconcile.days'));
    } else {
        for (const d of days) {
            const wantDiff = Math.abs(d.recorded - d.uploaded);
            if (d.diff !== wantDiff) rows.push(row('I1', `影片對帳 ${d.date} diff`, d.diff, wantDiff, 'muse-30', false,
                `recorded=${d.recorded} uploaded=${d.uploaded}`));
            if (d.reportedUploaded !== null && d.reportedUploaded !== undefined && d.reportedUploaded !== d.uploaded) {
                rows.push(row('I1', `影片已上架 ${d.date}`, d.reportedUploaded, d.uploaded, 'muse-30', false,
                    `reportedUploaded=${d.reportedUploaded} uploaded=${d.uploaded} diff=${d.reportedUploaded - d.uploaded}`));
            }
            if (d.reported !== null && d.reported !== undefined && d.reported !== d.recorded) {
                rows.push(row('I1', `影片產出 ${d.date}`, d.reported, d.recorded, 'muse-30', false,
                    `reported=${d.reported} recorded=${d.recorded} diff=${d.reported - d.recorded}`));
            }
        }
        if (rows.length === 1) rows.push(row('I1', '影片對帳 reconcile', days.length, days.length, 'muse-30', true,
            `${days.length} 天 recorded/uploaded/diff 都對`));
    }
    return finish(rows, nowMs);
}

// 2. 每日回歸／缺口報告（gap-scan）：I6 應跑＝實跑＋沒跑、沒跑要有負責人；
//    I7 清單逐列重算缺負責人／缺時間／缺證據數。
function gapCheck(payload, nowMs = Date.now()) {
    const rows = [];
    const cats = payload && payload['類別'], list = payload && payload.rows;
    if (!Array.isArray(cats) || !Array.isArray(list)) {
        rows.push(row('I6', '每日回歸應跑', null, null, 'muse-35', false, '沒查到 類別/rows'));
        return finish(rows, nowMs);
    }
    const lines = cats.map(c => {
        const notRun = list.filter(r => r['類別'] === c['類別'] && r['狀態'] === '沒跑');
        const owner = notRun.find(r => r['負責人'])?.['負責人']
            || list.find(r => r['類別'] === c['類別'] && r['負責人'])?.['負責人'] || '';
        return { name: c['類別'], expected: c['查了'], actual: (typeof c['查了'] === 'number' ? c['查了'] - notRun.length : null), owner };
    });
    const i6 = checkI6({ lines });
    const expected = lines.reduce((s, l) => s + (l.expected || 0), 0);
    const actual = lines.reduce((s, l) => s + (l.actual || 0), 0);
    rows.push(row('I6', '每日回歸應跑＝實跑＋沒跑', expected, actual, 'muse-35', i6.ok, i6.detail));
    for (const r of list.filter(r => r['狀態'] === '沒跑' && !r['負責人'])) {
        rows.push(row('I6', `沒跑缺負責人 ${r.id || r['名稱']}`, 1, 0, '未填', false, `${r['名稱']} 沒跑、負責人沒填`));
    }
    const items = list.map(r => ({ owner: r['負責人'], schedule: r['時間'], faces: r['證據'] }));
    const recount = f => items.filter(it => !it[f] || it[f] === '缺').length;
    const i7 = checkI7({ checked: list.length, items,
        reported: { owner: recount('owner'), schedule: recount('schedule'), faces: recount('faces') } });
    rows.push(row('I7', '回歸清單逐列重算', list.length, list.length, 'muse-35', i7.ok, i7.detail));
    return finish(rows, nowMs);
}

// 3. 社團人數那一列更新時：I3 各類人數加起來＝總數。
function groupCheck(group, owner, nowMs = Date.now()) {
    const rows = [];
    if (!group || [group.total, group.points, group.fill, group.admin].some(v => typeof v !== 'number')) {
        rows.push(row('I3', '社團人數', group?.total ?? null, null, owner, false, '沒查到 總/有點數/等補三題/管理'));
        return finish(rows, nowMs);
    }
    const breakdown = [group.points, group.fill, group.admin, group.own || 0, group.unknown || 0];
    const i3 = checkI3({ recorded: group.total, breakdown,
        external: typeof group.seenTotal === 'number' ? group.seenTotal : undefined,
        explainedDiff: group.unknown || 0 });
    rows.push(row('I3', '社團人數＝有點數＋等補＋管理＋自己＋不明', group.total,
        breakdown.reduce((s, v) => s + v, 0), owner, i3.ok, i3.detail));
    return finish(rows, nowMs);
}

module.exports = { videoCheck, gapCheck, groupCheck };
