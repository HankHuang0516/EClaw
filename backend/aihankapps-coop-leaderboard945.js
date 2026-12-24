'use strict';
/*
 * 看板 #945 伺服器端唯讀彙總契約（Dot 必修1-3、5）。
 * 同一本帳 = #937 backend/muse-coop/points.js 的 append-only 流水：
 * 數字 id / memberId / type（grant|feedback|reserve|release|spend|refund|reversal）
 * / delta / at，沖銷以 reverses 指回原筆。#937 尚未通過，本模組只定契約＋假資料
 * 對照，不宣稱正式整合已驗；正式串接等 #937 通過後由伺服器呼叫本模組。
 * 公開輸出只含名次、社員自填名稱、三項數字，不含會員代號/原始流水/臉書/
 * 退回/申訴/違規。壞資料不默認合格：不計並列入 inconsistencies 回報。
 * #937 流水本身無 status（append 即成立）；只有可信後端來源
 * （trustedSource='muse-coop-points937'）才正規化為合格，公開頁不猜。
 */
const POINTS = Object.freeze({ join: 30, monthly: 30, post: -10, feedback: 3 });
const TYPES = new Set(['grant', 'feedback', 'reserve', 'release', 'spend', 'refund', 'reversal']);
const TRUSTED = 'muse-coop-points937';

function taipeiYearMonth(date) {
  const t = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return t.getUTCFullYear() * 100 + (t.getUTCMonth() + 1);
}
const isPosInt = (v) => Number.isInteger(v) && v > 0;

function validate(members, entries, opts) {
  const inconsistencies = [];
  const memberMap = new Map();
  for (const m of members || []) {
    if (!m || !isPosInt(m.id) || typeof m.displayName !== 'string' || !m.displayName.trim()) {
      inconsistencies.push({ kind: 'bad_member', detail: 'member id/displayName invalid' });
      continue;
    }
    if (memberMap.has(m.id) && memberMap.get(m.id) !== m.displayName) {
      inconsistencies.push({ kind: 'member_conflict', memberId: m.id });
      continue;
    }
    memberMap.set(m.id, m.displayName);
  }
  const byId = new Map();
  const conflicted = new Set();
  for (const e of entries || []) {
    const bad = (why) => inconsistencies.push({ kind: 'bad_entry', id: e && e.id, detail: why });
    if (!e || !isPosInt(e.id)) { bad('id must be positive integer'); continue; }
    if (!isPosInt(e.memberId) || !memberMap.has(e.memberId)) { bad('unknown memberId'); continue; }
    if (!TYPES.has(e.type)) { bad('unknown type'); continue; }
    if (!Number.isInteger(e.delta) || e.delta === 0) { bad('delta must be non-zero integer'); continue; }
    if (e.type !== 'reversal' && e.delta < 0) { bad('delta sign'); continue; }
    if (e.type === 'reversal' && e.delta > 0) { bad('reversal delta sign'); continue; }
    const when = new Date(e.at);
    if (Number.isNaN(when.getTime())) { bad('at invalid'); continue; }
    if (e.status !== undefined && e.status !== 'approved') {
      inconsistencies.push({ kind: 'not_approved', id: e.id, status: e.status });
      continue;
    }
    if (e.status === undefined && (!opts || opts.trustedSource !== TRUSTED)) {
      inconsistencies.push({ kind: 'untrusted_no_status', id: e.id });
      continue;
    }
    if ((e.type === 'reversal' || e.type === 'refund') && e.reverses !== undefined && !isPosInt(e.reverses)) {
      bad('reverses invalid'); continue;
    }
    const norm = { id: e.id, memberId: e.memberId, type: e.type, delta: e.delta, at: when, reverses: e.reverses };
    const prev = byId.get(e.id);
    if (prev) {
      const same = prev.memberId === norm.memberId && prev.type === norm.type
        && prev.delta === norm.delta && prev.at.getTime() === norm.at.getTime()
        && prev.reverses === norm.reverses;
      if (!same) {
        conflicted.add(e.id);
        inconsistencies.push({ kind: 'duplicate_conflict', id: e.id });
      }
      continue; // 完全重複只算一次
    }
    byId.set(e.id, norm);
  }
  for (const id of conflicted) byId.delete(id); // 衝突筆全不計
  return { memberMap, entries: [...byId.values()], inconsistencies };
}

function aggregatePublic(members, entries, opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date(opts.now || Date.now());
  const thisMonth = taipeiYearMonth(now);
  const { memberMap, entries: valid, inconsistencies } = validate(members, entries, opts);
  const reversedIds = new Set(valid.filter((e) => (e.type === 'reversal' || e.type === 'refund') && isPosInt(e.reverses)).map((e) => e.reverses));
  const rows = new Map([...memberMap].map(([id, displayName]) => [id, {
    displayName, feedbackPoints: 0, monthlyFeedbackCount: 0, balance: 0,
  }]));
  for (const e of valid) {
    const row = rows.get(e.memberId);
    // 目前點數 = 可用+預留 = grant+feedback+reversal+refund-spend（reserve/release 互抵）
    if (['grant', 'feedback', 'reversal', 'refund'].includes(e.type)) row.balance += e.delta;
    else if (e.type === 'spend') row.balance -= e.delta;
    // 有效合格回饋：feedback 且未被沖銷關聯取消
    if (e.type === 'feedback' && !reversedIds.has(e.id)) {
      row.feedbackPoints += e.delta;
      if (taipeiYearMonth(e.at) === thisMonth) row.monthlyFeedbackCount += 1;
    }
  }
  const sorted = [...rows.values()].sort((a, b) =>
    b.feedbackPoints - a.feedbackPoints
    || b.monthlyFeedbackCount - a.monthlyFeedbackCount
    || a.displayName.localeCompare(b.displayName, 'zh-Hant'));
  sorted.forEach((r, i) => { r.rank = i + 1; });
  // 公開列白名單：名次/名稱/三數字
  const publicRows = sorted.map((r) => ({
    rank: r.rank, displayName: r.displayName, feedbackPoints: r.feedbackPoints,
    monthlyFeedbackCount: r.monthlyFeedbackCount, balance: r.balance,
  }));
  return { rows: publicRows, inconsistencies };
}

// 逐會員對帳：公開榜 balance 逐一比對後端 balanceOf(memberId)（#937 balance 的
// available+reserved），不是同一算法加總互證。
function reconcilePublic(members, entries, balanceOf, opts = {}) {
  const { rows, inconsistencies } = aggregatePublic(members, entries, opts);
  const byName = new Map(rows.map((r) => [r.displayName, r]));
  const mismatches = [];
  for (const m of members || []) {
    if (!m || !isPosInt(m.id)) continue;
    const row = byName.get(m.displayName);
    const backend = balanceOf(m.id);
    if (!row || row.balance !== backend) {
      mismatches.push({ memberId: m.id, board: row ? row.balance : null, backend });
    }
  }
  return { ok: mismatches.length === 0 && inconsistencies.length === 0, mismatches, inconsistencies, rows };
}

function searchPublic(rows, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return rows.slice();
  return rows.filter((r) => r.displayName.toLowerCase().includes(q));
}

module.exports = { POINTS, TRUSTED_SOURCE: TRUSTED, aggregatePublic, reconcilePublic, searchPublic };
