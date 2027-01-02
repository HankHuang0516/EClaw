'use strict';
// 看板卡 1347 接線（Mac 2026-12-29 22:12 六點）：中樞後端收資料時直接呼叫
// aihankapps-invariant-checks.js，不另寫一份規則。資料照收、不退件；
// 不合的寫成一列（哪個數字、寫多少、算出多少、差多少、誰負責），
// 全部對上也寫一列「數字核對：查了幾項、都對」＋時間，看得出有在跑。
// 欄位名照現在真的存的資料（video-line / gap-scan / 社團人數行）；
// 缺欄位寫「沒查到」，不算通過。
const { checkI1, checkI3 } = require('./aihankapps-invariant-checks');

const row = (id, name, written, computed, owner, ok, detail) => ({
    id, name, written, computed,
    diff: (typeof written === 'number' && typeof computed === 'number') ? written - computed : null,
    owner: owner || '未填', ok: !!ok, detail,
});
function finish(rows, nowMs) {
    // 沒核對（沒有第二個來源）的列不算進「查了幾項、都對」，也不算不合。
    const checkedRows = rows.filter(r => !r.unchecked);
    const bad = checkedRows.filter(r => !r.ok).length;
    const unchecked = rows.length - checkedRows.length;
    const at = new Date(nowMs).toISOString();
    const tail = unchecked ? `、沒核對 ${unchecked} 項` : '';
    rows.push(row('summary', '數字核對', checkedRows.length, checkedRows.length - bad, 'muse-17', bad === 0,
        (bad === 0 ? `查了 ${checkedRows.length} 項、都對` : `查了 ${checkedRows.length} 項、差 ${bad} 項`) + tail + ` ${at}`));
    return { at, checked: checkedRows.length, unchecked, ok: bad === 0, rows };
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
        // diff 是工作總站用晚交支數算的，後端沒有晚交數、算不回去，不重算（Mac 2026-12-29）：
        // 逐日比 onCard＝recorded、reportedUploaded＝uploaded。
        // 看板卡 1613：總站每天另送 open（真的沒解釋的支數）與 why（原因）。有 open 就看 open：
        // open＝0 不紅、寫「對得上：原因」（總表截稿後晚交、單段素材不算交片這類差異已解釋）；
        // open 大於 0 才紅，寫還差幾支、是哪幾支（why）。沒有 open 的舊資料照原本算：
        // 總表 reported 大於 recorded 直接不合，小於 recorded 且 diff 大於 0 才算不合。
        // 總表支數是空的：過了那天 19:30 就列成沒核對，不可以跳過（跳過會看起來像都對）；還沒到 19:30 不列。
        let badDays = 0, compared = 0;
        for (const d of days) {
            const noReport = d.reported === null || d.reported === undefined;
            const hasOpen = typeof d.open === 'number';
            if (!noReport || hasOpen) compared++;
            else if (nowMs >= Date.parse(`${d.date}T19:30:00+08:00`)) {
                rows.push({ ...row('I1', `影片產出 ${d.date}`, null, d.recorded, 'muse-30', true,
                    `沒有 19:30 總表的支數，這天沒核對 recorded=${d.recorded}` + (d.why ? ` ${d.why}` : '')), unchecked: true });
            }
            if (d.onCard !== null && d.onCard !== undefined && d.onCard !== d.recorded) {
                badDays++;
                rows.push(row('I1', `影片卡上附件 ${d.date}`, d.onCard, d.recorded, 'muse-30', false,
                    `onCard=${d.onCard} recorded=${d.recorded} diff=${d.onCard - d.recorded}`));
            }
            if (d.reportedUploaded !== null && d.reportedUploaded !== undefined && d.reportedUploaded !== d.uploaded) {
                badDays++;
                rows.push(row('I1', `影片已上架 ${d.date}`, d.reportedUploaded, d.uploaded, 'muse-30', false,
                    `reportedUploaded=${d.reportedUploaded} uploaded=${d.uploaded} diff=${d.reportedUploaded - d.uploaded}`));
            }
            if (hasOpen) {
                const r = row('I1', `影片產出 ${d.date}`, d.reported, d.recorded, 'muse-30', d.open === 0,
                    d.open === 0 ? `對得上：${d.why || '沒有沒解釋的支數'}`
                        : `還差 ${d.open} 支` + (d.why ? `：${d.why}` : ''));
                r.open = d.open; r.why = d.why || null; r.diff = d.open;
                if (d.open > 0) badDays++;
                rows.push(r);
            } else if (!noReport && (d.reported > d.recorded || (d.reported < d.recorded && d.diff > 0))) {
                badDays++;
                rows.push(row('I1', `影片產出 ${d.date}`, d.reported, d.recorded, 'muse-30', false,
                    `reported=${d.reported} recorded=${d.recorded} diff=${d.diff}` + (d.why ? ` ${d.why}` : '')));
            }
        }
        if (badDays === 0 && compared) rows.push(row('I1', '影片對帳 reconcile', compared, compared, 'muse-30', true,
            `${compared} 天 onCard/reportedUploaded/reported 逐日都對`));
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
    // I6：實跑＝查了－沒跑是自己對自己、永遠會過，只留「沒跑卻沒負責人」。
    const notRun = list.filter(r => r['狀態'] === '沒跑');
    const noOwner = notRun.filter(r => !r['負責人']);
    for (const r of noOwner) {
        rows.push(row('I6', `沒跑缺負責人 ${r.id || r['名稱']}`, 1, 0, '未填', false, `${r['名稱']} 沒跑、負責人沒填`));
    }
    if (noOwner.length === 0) rows.push(row('I6', '沒跑的都有負責人', notRun.length, notRun.length, 'muse-35', true,
        `沒跑 ${notRun.length} 列、缺負責人 0 列`));
    // I7：拿 類別 那幾格的加總對 summary（第二個來源）；沒有 summary 就寫沒核對、不算進都對。
    const summary = payload.summary;
    const pairs = [['查了', 'total'], ['缺', 'missing'], ['已派工', 'dispatched'], ['在等', 'waiting'], ['讀不到', 'unread']];
    if (!summary || pairs.some(([, k]) => typeof summary[k] !== 'number')) {
        const r = row('I7', '回歸清單逐列重算', null, null, 'muse-35', false, '沒有第二個來源（summary），沒核對');
        r.unchecked = true;
        rows.push(r);
    } else {
        let badPairs = 0;
        for (const [catKey, sumKey] of pairs) {
            const sum = cats.reduce((acc, c) => acc + (typeof c[catKey] === 'number' ? c[catKey] : 0), 0);
            if (sum !== summary[sumKey]) {
                badPairs++;
                rows.push(row('I7', `回歸類別加總 ${catKey}`, summary[sumKey], sum, 'muse-35', false,
                    `summary.${sumKey}=${summary[sumKey]} 類別.${catKey} 加總=${sum} diff=${summary[sumKey] - sum}`));
            }
        }
        if (badPairs === 0) rows.push(row('I7', '回歸類別加總對 summary', pairs.length, pairs.length, 'muse-35', true,
            pairs.map(([catKey, sumKey]) => `${catKey}=${summary[sumKey]}`).join('、')));
    }
    return finish(rows, nowMs);
}

// 3. 社團人數那一列更新時：I3 各類人數加起來＝總數。
function groupCheck(group, owner, nowMs = Date.now()) {
    const rows = [];
    if (!group || [group.total, group.points, group.fill, group.admin].some(v => typeof v !== 'number')) {
        rows.push(row('I3', '社團人數', group?.total ?? null, null, owner, false,
            Array.isArray(group?.missing) && group.missing.length ? `最新一則缺 ${group.missing.join('、')}` : '沒查到 總/有點數/等補三題/管理'));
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
