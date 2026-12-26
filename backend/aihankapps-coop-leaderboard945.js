'use strict';
/*
 * 看板 #945 伺服器端唯讀彙總契約（Dot 必修1-3、5；複審必修1-3）。
 * 同一本帳 = #937 backend/muse-coop/points.js 的 append-only 流水：
 * id / memberId / type（grant|feedback|reserve|release|spend|refund|reversal）
 *（forfeit＝退出時點數作廢，2026-12-26 加）/ delta / at，沖銷以 reverses 指回原筆。#937 已合併（9b44ab006）：
 * publicRowsFromCoop 直接讀同一 coop 實例的 ledger() 與 balance() 逐會員
 * 對帳（假資料驗證）；router 未掛載、無真實會員資料，正式頁在伺服器注入
 * 公開列前仍為空榜，不宣稱正式站已上線。
 *
 * ID 契約（複審必修1）：#937 實際支援字串 ID。會員 id、流水 id、memberId、
 * reverses 一律接受正整數或非空字串，統一正規化為字串鍵（1 與 '1' 視為同一
 * ID，字串去頭尾空白）；逐人對帳全程用後端穩定 ID，僅公開輸出時移除 ID，
 * 同名會員不會按名稱串帳。
 * 沖銷驗證（複審必修2）：reversal/refund 必須帶 reverses，且原筆存在、同會員、
 * 型別與金額相符、原筆只被沖銷一次；錯誤沖銷不計、不發布錯帳並回報異常。
 * 同 ID 衝突（複審必修3）：先檢查所有同 ID 筆是否完全一致（含 status），
 * 不一致全不計，再排除不合格筆；不可留一筆當合格。status 缺欄（可信來源
 * 合法）與明確 status:null（不合法）須區分（probe3）。
 * refund 只有已扣點 spend 可退，預留沖銷是 release（probe3）。
 * 公開輸出只含名次、社員自填名稱、三項數字，不含會員代號/原始流水/臉書/
 * 退回/申訴/違規。壞資料不默認合格：不計並列入 inconsistencies 回報。
 * #937 流水本身無 status（append 即成立）；只有可信後端來源
 * （trustedSource='muse-coop-points937'）才正規化為合格，公開頁不猜。
 */
const POINTS = Object.freeze({ join: 30, monthly: 30, post: -10, feedback: 3 });
const TYPES = new Set(['grant', 'feedback', 'reserve', 'release', 'spend', 'refund', 'reversal', 'forfeit']);
const TRUSTED = 'muse-coop-points937';

function taipeiYearMonth(date) {
  const t = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return t.getUTCFullYear() * 100 + (t.getUTCMonth() + 1);
}
// 統一 ID 正規化：正整數或非空字串 → 字串鍵；其餘 null（不合法）。
function normId(v) {
  if (Number.isInteger(v) && v > 0) return String(v);
  if (typeof v === 'string' && v.trim()) return v.trim();
  return null;
}

function validate(members, entries, opts) {
  const inconsistencies = [];
  const memberMap = new Map(); // 正規化ID -> { rawId, displayName }
  for (const m of members || []) {
    const id = m && normId(m.id);
    if (!id || typeof m.displayName !== 'string' || !m.displayName.trim()) {
      inconsistencies.push({ kind: 'bad_member', detail: 'member id/displayName invalid' });
      continue;
    }
    const prev = memberMap.get(id);
    if (prev && prev.displayName !== m.displayName) {
      inconsistencies.push({ kind: 'member_conflict', memberId: id });
      continue;
    }
    if (!prev) memberMap.set(id, { rawId: m.id, displayName: m.displayName });
  }

  // 必修3：先按 ID 分組檢查衝突（含 status 在內的全部欄位），再驗資格。
  const groups = new Map();
  for (const e of entries || []) {
    const id = e && normId(e.id);
    if (!id) {
      inconsistencies.push({ kind: 'bad_entry', id: e && e.id, detail: 'id must be positive integer or non-empty string' });
      continue;
    }
    const fingerprint = JSON.stringify([
      normId(e.memberId), e.type, e.delta,
      e.at instanceof Date ? e.at.getTime() : String(e.at),
      // 缺欄與明確 null 是不同值（probe3）：缺欄用哨兵，null 保留 null，
      // fingerprint 不得都變 null，否則合法筆排前會掩蓋不合法筆。
      e.reverses === undefined ? '__absent__' : normId(e.reverses),
      e.status === undefined ? '__absent__' : e.status,
    ]);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push({ e, fingerprint });
  }
  const singles = [];
  for (const [id, group] of groups) {
    if (group.some((g) => g.fingerprint !== group[0].fingerprint)) {
      inconsistencies.push({ kind: 'duplicate_conflict', id });
      continue; // 同 ID 衝突全不計，不留一筆當合格
    }
    singles.push(group[0].e); // 完全重複只算一次
  }

  const valid = [];
  for (const e of singles) {
    const id = normId(e.id);
    const memberId = normId(e.memberId);
    const bad = (why) => inconsistencies.push({ kind: 'bad_entry', id, detail: why });
    if (!memberId || !memberMap.has(memberId)) { bad('unknown memberId'); continue; }
    if (!TYPES.has(e.type)) { bad('unknown type'); continue; }
    if (!Number.isInteger(e.delta) || e.delta === 0) { bad('delta must be non-zero integer'); continue; }
    if (e.type !== 'reversal' && e.delta < 0) { bad('delta sign'); continue; }
    if (e.type === 'reversal' && e.delta > 0) { bad('reversal delta sign'); continue; }
    const when = new Date(e.at);
    if (Number.isNaN(when.getTime())) { bad('at invalid'); continue; }
    if (e.status !== undefined && e.status !== 'approved') {
      inconsistencies.push({ kind: 'not_approved', id, status: e.status });
      continue;
    }
    if (e.status === undefined && (!opts || opts.trustedSource !== TRUSTED)) {
      inconsistencies.push({ kind: 'untrusted_no_status', id });
      continue;
    }
    let reverses = null;
    if (e.reverses !== undefined) {
      reverses = normId(e.reverses);
      if (!reverses) { bad('reverses invalid'); continue; }
    }
    valid.push({ id, memberId, type: e.type, delta: e.delta, at: when, reverses });
  }

  // 必修2：沖銷驗證。原筆存在、同會員、型別/金額相符、唯一沖銷；
  // 錯誤沖銷移除不計並回報，不發布錯帳。
  const byId = new Map(valid.map((e) => [e.id, e]));
  const claimedOriginals = new Set();
  const invalidReversals = new Set();
  const reversals = valid
    .filter((e) => e.type === 'reversal' || e.type === 'refund')
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  for (const e of reversals) {
    const fail = (why) => {
      invalidReversals.add(e.id);
      inconsistencies.push({ kind: 'bad_reversal', id: e.id, detail: why });
    };
    if (!e.reverses) { fail('reverses required'); continue; }
    const orig = byId.get(e.reverses);
    if (!orig) { fail('original entry not found'); continue; }
    if (orig.memberId !== e.memberId) { fail('cross-member reversal'); continue; }
    if (e.type === 'reversal') {
      if (!['grant', 'feedback'].includes(orig.type)) { fail('reversal original type'); continue; }
      if (e.delta !== -orig.delta) { fail('reversal amount mismatch'); continue; }
    } else { // refund：只有已扣點 spend、記錯的作廢 forfeit 可 refund；預留沖銷是 release（probe3）
      if (!['spend', 'forfeit'].includes(orig.type)) { fail('refund original type'); continue; }
      if (e.delta !== orig.delta) { fail('refund amount mismatch'); continue; }
    }
    if (e.at < orig.at) { fail('reversal before original'); continue; }
    if (claimedOriginals.has(orig.id)) { fail('original already reversed'); continue; }
    claimedOriginals.add(orig.id);
  }
  return {
    memberMap,
    entries: valid.filter((e) => !invalidReversals.has(e.id)),
    inconsistencies,
  };
}

// 內部彙總保留穩定 ID 逐人對帳；公開輸出才移除 ID。
function aggregateInternal(members, entries, opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date(opts.now || Date.now());
  const thisMonth = taipeiYearMonth(now);
  const { memberMap, entries: valid, inconsistencies } = validate(members, entries, opts);
  const reversedIds = new Set(valid
    .filter((e) => e.type === 'reversal' && e.reverses)
    .map((e) => e.reverses));
  // 退出過的人從 0 開始：最後一次作廢以前的回饋不再計入（那筆作廢後來退回就照算）
  const refundedIds = new Set(valid.filter((e) => e.type === 'refund').map((e) => e.reverses));
  const startAfter = new Map(valid.map((e, i) => [e, i])
    .filter(([e]) => e.type === 'forfeit' && !refundedIds.has(e.id)).map(([e, i]) => [e.memberId, i]));
  const rows = new Map([...memberMap].map(([id, m]) => [id, {
    memberId: id, rawId: m.rawId, displayName: m.displayName,
    feedbackPoints: 0, monthlyFeedbackCount: 0, balance: 0,
  }]));
  for (const [i, e] of valid.entries()) {
    const row = rows.get(e.memberId);
    // 目前點數 = 可用+預留 = grant+feedback+reversal+refund-spend-forfeit（reserve/release 互抵）
    if (['grant', 'feedback', 'reversal', 'refund'].includes(e.type)) row.balance += e.delta;
    else if (e.type === 'spend' || e.type === 'forfeit') row.balance -= e.delta;
    // 有效合格回饋：feedback 且未被沖銷關聯取消
    if (e.type === 'feedback' && !reversedIds.has(e.id) && !(i < startAfter.get(e.memberId))) {
      row.feedbackPoints += e.delta;
      if (taipeiYearMonth(e.at) === thisMonth) row.monthlyFeedbackCount += 1;
    }
  }
  const sorted = [...rows.values()].sort((a, b) =>
    b.feedbackPoints - a.feedbackPoints
    || b.monthlyFeedbackCount - a.monthlyFeedbackCount
    || a.displayName.localeCompare(b.displayName, 'zh-Hant')
    || a.memberId.localeCompare(b.memberId));
  sorted.forEach((r, i) => { r.rank = i + 1; });
  return { rows: sorted, inconsistencies };
}

function aggregatePublic(members, entries, opts = {}) {
  const { rows, inconsistencies } = aggregateInternal(members, entries, opts);
  // 公開列白名單：名次/名稱/三數字（輸出時移除穩定 ID）
  const publicRows = rows.map((r) => ({
    rank: r.rank, displayName: r.displayName, feedbackPoints: r.feedbackPoints,
    monthlyFeedbackCount: r.monthlyFeedbackCount, balance: r.balance,
  }));
  return { rows: publicRows, inconsistencies };
}

// 逐會員對帳：用後端穩定 ID 逐一比對 balanceOf(原始ID)（#937 balance 的
// available+reserved），不按名稱對帳，同名會員不串帳；不是同一算法加總互證。
function reconcilePublic(members, entries, balanceOf, opts = {}) {
  const { rows, inconsistencies } = aggregateInternal(members, entries, opts);
  const byMemberId = new Map(rows.map((r) => [r.memberId, r]));
  const mismatches = [];
  for (const m of members || []) {
    const id = m && normId(m.id);
    if (!id) continue;
    const row = byMemberId.get(id);
    const backend = balanceOf(m.id);
    if (!row || row.balance !== backend) {
      mismatches.push({ memberId: m.id, board: row ? row.balance : null, backend });
    }
  }
  const publicRows = rows.map((r) => ({
    rank: r.rank, displayName: r.displayName, feedbackPoints: r.feedbackPoints,
    monthlyFeedbackCount: r.monthlyFeedbackCount, balance: r.balance,
  }));
  return { ok: mismatches.length === 0 && inconsistencies.length === 0, mismatches, inconsistencies, rows: publicRows };
}

// 同一本帳本串接（#937 已合併）：只讀同一 coop 實例的 ledger() 流水與
// balance()（available+reserved）逐會員對帳，不另抄一份帳；members 為伺服器
// 提供的穩定 ID＋社員自填名稱。對帳或壞資料有異常時不發布錯帳（rows 空），
// 異常只回伺服器端；公開列仍只名次/自填名稱/三數字。
function publicRowsFromCoop(coop, members, opts = {}) {
  if (!coop || typeof coop.ledger !== 'function' || typeof coop.balance !== 'function') {
    return { ok: false, rows: [], mismatches: [], inconsistencies: [{ kind: 'bad_coop', detail: 'ledger/balance required' }] };
  }
  const entries = coop.ledger();
  const balanceOf = (id) => {
    const b = coop.balance(id) || {};
    return (b.available || 0) + (b.reserved || 0);
  };
  const r = reconcilePublic(members, entries, balanceOf, { ...opts, trustedSource: TRUSTED });
  if (!r.ok) return { ok: false, rows: [], mismatches: r.mismatches, inconsistencies: r.inconsistencies };
  return { ok: true, rows: r.rows, mismatches: [], inconsistencies: [] };
}

function searchPublic(rows, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return rows.slice();
  return rows.filter((r) => r.displayName.toLowerCase().includes(q));
}

module.exports = { POINTS, TRUSTED_SOURCE: TRUSTED, aggregateInternal, aggregatePublic, reconcilePublic, publicRowsFromCoop, searchPublic };
