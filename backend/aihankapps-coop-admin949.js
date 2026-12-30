'use strict';
// 看板 #949【Muse共好圈③實作】Hank 管理總表正式畫面後端。
// 唯一依據：qa-playbook commander/seat docs/commander/projects/muse-coop-20261224.md
// 同一本帳：#953 muse-coop/store withCoop/readCoop（不另寫 load/commit）。
// 一動一交易：狀態/流水/稽核/memberMeta/assignments/差異同交易提交或整包回滾；
// 拒絕（403）稽核同樣走 withCoop 可靠持久化；讀取只讀已提交快照（readCoop），
// 候選狀態不發布。身分只認伺服器 session/passcode actor，請求自帶角色忽略。
// Hank 2026-12-24 15:01：投稿 muse-1 看過（記時間理由）即可刊出扣 10，
// 不再等三位回饋；總表顯示 muse-1 看過時間與理由，不顯示三位進度。
// 邊界：不建社團/不加入/不收費/不註冊金流/不對外發文/不新增憑證；測試假資料。
// 規章 v24（2026-12-30，看板卡 1374）：回饋不用截圖，貼那篇連結，核對者點進去看留言，
// 看不到不給點（muse-coop/accounts.js）。三條給點的路走同一套核對。
// 平台帳號、留言原文只有 muse-1、值班、Mac、Hank 看得到，不進公開總榜。

const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const { authorize, ROLES } = require('./aihankapps-coop-admin938');
const { aggregateInternal, aggregatePublic, TRUSTED_SOURCE } = require('./aihankapps-coop-leaderboard945');
const accounts = require('./muse-coop/accounts');
const { normalizeWorkUrl, isCoopGroupPost, isCoopPostLink, needsLook } = require('./muse-coop/links');
const { HOST_ID } = require('./muse-coop/points');

const HEADERS = Object.freeze({ 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json' });
const isId = (v) => typeof v === 'string' && v.length > 0;
const POLICY = Object.freeze({ accumulate: true, stackJoinMonth: false });
// 看板 #1113 內部檢討：類別固定清單（標籤與來源卡號可公開，進度內容只存後台 world.internalReview）
const REVIEW_CATEGORIES = Object.freeze([
  ['join', '入社申請', 954], ['submissions', '待審貼文', 954], ['threeQuestions', '待補三題', 954],
  ['feedback', '待核回饋', 954], ['appeals', '申訴', 954], ['waiting', '等他回', 954],
  ['outreach', '海巡與私訊邀請', 971], ['dailyVideo', '每日短片貼文', 974],
  ['hostPost', '主辦人投稿', 1071], ['communityPatrol', '社群留言巡查', 950],
].map(([key, label, sourceCard]) => Object.freeze({ key, label, sourceCard })));
const REVIEW_MAX = 500;


// 誰是誰（2026-12-26）：執行固定 muse-1；值班＝總指揮席位上現在那一位；代班（最多一位，能核可和給點）
// 和核對人（只能看）由值班指定，存在 world.assignments.staff。值班不可以同時是代班，免得自己監督自己。
const REVIEWER_ID = 'muse-1';
const DEFAULT_STAFF = Object.freeze({ deputy: null, auditor: 'muse-5' });
const DEFAULT_HOLDER = 'muse-11';
const isMuse = (v) => typeof v === 'string' && /^muse-[1-9]\d{0,2}$/.test(v);
const staffOf = (world) => ({ ...DEFAULT_STAFF, ...(((world || {}).assignments || {}).staff || {}) });
function roleOfActor(actor, { holder = DEFAULT_HOLDER, staff = DEFAULT_STAFF } = {}) {
  if (!isId(actor)) return null;
  if (actor === 'hank') return ROLES.HANK;
  if (actor === 'commander' || actor === 'console') return ROLES.MAC_READONLY;
  if (actor === REVIEWER_ID) return ROLES.REVIEWER;
  if (actor === holder) return ROLES.SUPERVISOR;
  if (actor === staff.deputy) return ROLES.REVIEWER;
  if (actor === staff.auditor) return ROLES.AUDITOR;
  return null;
}
const identityOfActor = (actor, who) => {
  const role = roleOfActor(actor, who);
  return role ? { id: actor, role } : null;
};
const isReviewer = (identity) => !!identity && identity.role === ROLES.REVIEWER;
// 排給 muse-1 的工作，代班也接得到
const dutyOf = (identity, assignedId) => (isReviewer(identity) && assignedId === REVIEWER_ID ? identity.id : assignedId);
// 只收帶時區的時間，不得晚於現在（容忍 5 分鐘時鐘誤差）。回 { ms } 或 { error }。
// 日期嚴格驗證（看板卡 1374 Dot 剩項2）：2026-11-31 這種日曆上沒有的日子
// 不得被 Date.parse 進位成 12/1，一律拒絕。
const parseOccurredAt = (v, nowMs) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.exec(typeof v === 'string' ? v : '');
  let ms = NaN;
  if (m) {
    const year = +m[1], month = +m[2], day = +m[3];
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
    if (daysInMonth && day >= 1 && day <= daysInMonth && +m[4] <= 23 && +m[5] <= 59
      && (m[6] === undefined || +m[6] <= 59)) ms = Date.parse(v);
  }
  if (Number.isNaN(ms)) return { error: 'occurred_at_untrusted_format' };
  return ms > nowMs + 5 * 60 * 1000 ? { error: 'future_event_not_allowed' } : { ms };
};
const textOf = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const leftIdsOf = (coop) => new Set((JSON.parse(coop.serialize()).members || []).filter(([, m]) => m && m.left).map(([id]) => id));
const nameTaken = (coop, world, memberId, displayName) => {
  const left = leftIdsOf(coop); // 退出的人，名字可以給別人用
  return Object.entries(world.memberMeta).some(([id, m]) => id !== memberId && !left.has(id) && accounts.sameName((m || {}).displayName, displayName));
};

function memberIdsOf(coop, memberMeta = {}) {
  const ids = new Set(Object.keys(memberMeta || {}));
  try {
    const s = JSON.parse(coop.serialize());
    for (const [id] of s.members || []) if (isId(id)) ids.add(id);
  } catch (_) { /* ignore */ }
  for (const e of coop.ledger()) if (isId(e.memberId)) ids.add(e.memberId);
  return [...ids];
}
function membersArg(coop, memberMeta) {
  return memberIdsOf(coop, memberMeta).map(id => ({
    id, displayName: (memberMeta[id] || {}).displayName || id,
  }));
}
// 與 #945 同一彙總契約完整世界逐會員對帳
function leaderboardRows(coop, memberMeta = {}, opts = {}) {
  const { rows } = aggregateInternal(membersArg(coop, memberMeta), coop.ledger(),
    { ...opts, trustedSource: TRUSTED_SOURCE });
  return rows.map(r => ({
    memberId: r.rawId, displayName: r.displayName, points: r.balance,
    earned: r.feedbackPoints, monthFeedback: r.monthlyFeedbackCount,
    questions: coop.questionsStatus ? coop.questionsStatus(r.rawId) : null,
    frozen: coop.isFrozen ? coop.isFrozen(r.rawId) : false,
  }));
}
function publicRows(coop, memberMeta = {}, opts = {}) {
  // 公開白名單不只是欄位（Dot event21855 必修4）：退出者當日從公開列移除；
  // 缺社員自填名稱不可 fallback 公開內部 memberId（整列不公開）；
  // 對帳異常拒發布（throw → 503），不丟棄 inconsistencies 假裝正常。
  const left = new Set();
  try {
    for (const [id, m] of JSON.parse(coop.serialize()).members || [])
      if (m && m.left) left.add(id);
  } catch (_) { /* serialize 不可用時以 meta 為準 */ }
  const members = memberIdsOf(coop, memberMeta)
    .filter(id => !left.has(id) && isId((memberMeta[id] || {}).displayName)
      && String(memberMeta[id].displayName).trim())
    .map(id => ({ id, displayName: memberMeta[id].displayName }));
  const shown = new Set(members.map(m => m.id));
  const entries = coop.ledger().filter(e => shown.has(e.memberId));
  const { rows, inconsistencies } = aggregatePublic(members, entries,
    { ...opts, trustedSource: TRUSTED_SOURCE });
  if (inconsistencies && inconsistencies.length) {
    const e = new Error('COOP_RECONCILE_INCONSISTENT');
    e.code = 'COOP_RECONCILE_INCONSISTENT'; e.inconsistencies = inconsistencies;
    throw e;
  }
  // 看板卡 1374：凍結狀態要在排行榜看得懂（只加 frozen 布林，不加身分欄位）。
  const frozenNames = new Set(members.filter(m => coop.isFrozen && coop.isFrozen(m.id))
    .map(m => m.displayName));
  return rows.map(r => ({ ...r, frozen: frozenNames.has(r.displayName) }));
}

function createCoopAdmin949({ store, now = () => Date.now(), getHolder = async () => DEFAULT_HOLDER } = {}) {
  if (!store || typeof store.withCoop !== 'function' || typeof store.readCoop !== 'function')
    throw new Error('COOP_STORE_NOT_READY');
  const ok = (body, status = 200) => ({ status, headers: HEADERS, body: { success: true, ...body } });
  const err = (status, error, detail) => ({ status, headers: HEADERS, body: { success: false, error,
    ...(accounts.MESSAGES[error] ? { message: accounts.MESSAGES[error] + (detail || '') } : {}) } });

  // 拒絕稽核持久化：withCoop 空變更＋稽核列同交易；失敗回 503 不假裝留痕
  async function deny(identity, action, reason) {
    try {
      await store.withCoop(identity && identity.id, `denied:${action}`, () => null,
        { reason, sourceId: action });
    } catch (e) { return err(503, 'audit_persist_failed'); }
    return { status: 403, headers: HEADERS, body: { success: false, error: 'forbidden', reason } };
  }

  function pendingFeedback(coop, world) {
    const out = [];
    for (const id of memberIdsOf(coop, world.memberMeta)) {
      const v = coop.memberView(id);
      if (!v || v.left) continue;
      for (const f of v.pendingFeedback) if (f.status === 'pending')
        out.push({ ...f, memberId: id,
          assignedReviewerId: ((world.assignments || {}).feedback || {})[f.commentId] || null });
    }
    return out;
  }
  function submissions(coop, world) {
    const s = JSON.parse(coop.serialize());
    return (s.submissions || []).map(([workId, sub]) => ({
      workId, memberId: sub.memberId,
      displayName: sub.host ? '主辦人' : (world.memberMeta[sub.memberId] || {}).displayName || sub.memberId,
      host: !!sub.host,
      status: sub.status,
      approvedBy: sub.approvedBy || null,
      approvedAt: sub.approvedAt || null,       // 看過時間
      approveReason: sub.approveReason || null, // 看過理由
      rejectedBy: sub.rejectedBy || null,
      rejectedAt: sub.rejectedAt || null,
      rejectReason: sub.rejectReason || null,
      ...(((((world.assignments || {}).backfillProvenance || {})[`submission:${workId}`]
        || ((world.assignments || {}).backfillProvenance || {})[workId])) || {}),
    }));
  }
  function roster(coop, world) {
    const board = new Map(leaderboardRows(coop, world.memberMeta).map(r => [r.memberId, r]));
    return memberIdsOf(coop, world.memberMeta).map((memberId) => {
      const v = coop.memberView(memberId) || { available: 0, reserved: 0, queue: [], left: false };
      const appeals = coop.flags().filter(f => f.memberId === memberId && f.status === 'appeal_pending').length;
      const queued = v.queue.filter(q => q.status === 'queued').length;
      const meta = world.memberMeta[memberId] || {};
      return {
        memberId, displayName: meta.displayName || memberId,
        memberCode: meta.memberCode || memberId,
        available: v.available, reserved: v.reserved,
        earned: board.get(memberId) ? board.get(memberId).earned : 0,
        monthFeedback: board.get(memberId) ? board.get(memberId).monthFeedback : 0,
        queued, appeals, left: !!v.left, leftAt: meta.leftAt || null, leftKind: meta.leftKind || null,
        questions: v.questions || null, frozen: !!(v.questions && v.questions.frozen),
        needsAttention: appeals > 0 || queued > 0 || v.available < 0 || !!(v.questions && v.questions.frozen),
        attentionReason: [appeals && '有申訴待處理', v.available < 0 && '點數異常', queued && '投稿等 muse-1 看過',
          v.questions && v.questions.frozen && '三題逾期未補，點數凍結'].filter(Boolean).join('、') || null,
      };
    }).sort((a, b) => Number(b.needsAttention) - Number(a.needsAttention) || Number(a.left) - Number(b.left));
  }
  function summary(coop, world) {
    const pending = pendingFeedback(coop, world);
    const rec = coop.reconcile();
    const board = leaderboardRows(coop, world.memberMeta);
    const boardDiff = board.filter(r => {
      const b = coop.balance(r.memberId);
      return r.points !== b.available + b.reserved;
    }).length;
    const subs = submissions(coop, world);
    const queued = subs.filter(s => s.status === 'queued').length;
    const appeals = coop.flags().filter(f => f.status === 'appeal_pending').length;
    const diff = rec.mismatches.length + boardDiff;
    // summary 誠實（Dot 必修2）：persisted halt/未解沖銷必須明示，
    // 不得顯示對帳正常、今天沒事。
    let halted = false, unresolved = [];
    try {
      const st = JSON.parse(coop.serialize());
      // 後來點數夠了、已經扣成功的，不算還沒處理
      unresolved = (st.unresolvedReversals || []).filter(u => !u.cancelled && !(st.reversed || []).includes(u.entryId));
      halted = !!st.approvalsHalted || unresolved.length > 0;
    } catch (_) { /* ignore */ }
    const left = leftIdsOf(coop);
    return {
      members: memberIdsOf(coop, world.memberMeta).filter(id => !left.has(id)).length, leftMembers: left.size,
      pendingFeedback: pending.length,
      pendingOver24h: pending.every(f => f.at)
        ? pending.filter(f => now() - new Date(f.at).getTime() > 24 * 3600 * 1000).length : null,
      queuedSubmissions: queued, appeals,
      halted, unresolvedReversals: unresolved.length,
      unresolvedList: unresolved.map(u => ({ entryId: u.entryId, memberId: u.memberId,
        displayName: (world.memberMeta[u.memberId] || {}).displayName || u.memberId,
        needed: u.needed, available: u.available, reason: u.reason || null })),
      reconcileOk: rec.ok && boardDiff === 0 && !halted, reconcileDiff: diff,
      // 都處理完、只差按恢復的時候也要提醒，不可以寫成今天沒事
      needsAttention: pending.length + appeals + diff + unresolved.length + (halted && !unresolved.length ? 1 : 0),
    };
  }
  const ledgerRows = (coop, world) => coop.ledger().map(e => ({
    id: e.id, at: e.at, type: e.type, memberId: e.memberId,
    displayName: (world.memberMeta[e.memberId] || {}).displayName || e.memberId,
    memberCode: (world.memberMeta[e.memberId] || {}).memberCode || e.memberId,
    delta: e.delta, workId: e.workId || null, commentId: e.commentId || null,
    reviewer: e.reviewer || null, reason: e.reason || null, reverses: e.reverses || null,
  })).reverse();

  // 寫入：一律 withCoop 單一交易；fn 回 {status>=400} 時丟棄候選（throw 觸發回滾）
  // 稽核記真正操作者（identity.id）、真正原因與來源連結/編號，
  // 不得用 workId 冒充理由（Dot 必修2）。domain error 原樣進 store：
  // 不足額沖銷的停核由 #953 store 在交易內持久化後才拋出，
  // 交易外再翻成 409，不得先 catch 改拋 business_reject 害停核遺失。
  async function mutate(identity, action, audit, fn) {
    const { reason = null, sourceId = null, load = null, persist = null } = audit || {};
    let out;
    try {
      out = await store.withCoop(identity.id, action, (coop, world, loaded) => {
        const r = fn(coop, world, loaded);
        if (r && r.status >= 400) { const e = new Error('business_reject'); e.out = r; throw e; }
        return r;
      }, { reason, sourceId, load, persist });
    } catch (e) {
      if (e && e.out) return e.out;
      const taken = accounts.codeOfDbError(e); // 資料庫唯一限制擋下來的，照樣講得出原因
      if (taken) return err(409, taken);
      if (e && /insufficient balance to reverse/.test(e.message)) {
        const halted = err(409, 'insufficient_balance_halted');
        return { ...halted, body: { ...halted.body, halted: true } };
      }
      if (e && /entry forfeited/.test(e.message)) return err(409, 'entry_forfeited');
      if (e && /points_frozen/.test(e.message)) return err(409, 'points_frozen');
      if (e && /already reversed|cannot be reversed|unknown entry|not found/i.test(e.message))
        return err(409, String(e.message));
      return err(503, 'persist_failed');
    }
    return out;
  }
  const submissionStatus = (coop, workId) => {
    try {
      const hit = (JSON.parse(coop.serialize()).submissions || [])
        .find(([id]) => id === workId);
      return hit ? hit[1].status : null;
    } catch (_) { return null; }
  };

  // 給回饋點數一定經過這裡：核對憑據 → 登記帳號 → 記核對紀錄，跟 +3 同一筆交易。
  // key＝{ commentId, memberId, workId, occurredAt, sourceUrl }
  function verifiedFeedback(identity, evidence, key) {
    let plan = null;
    return {
      load: async (client, env) => ({
        accounts: await accounts.loadAccounts(client, env, evidence.platform, [evidence.account, evidence.previousAccount]),
        checks: await accounts.loadChecks(client, env, { ...key }),
      }),
      check: (coop, loaded, world) => {
        // 同一個連結再投一次會有新的投稿編號；同一個人留過言的，不再給點
        const sources = ((world || {}).assignments || {}).backfillProvenance || {};
        const link = (sources[`submission:${key.workId}`] || {}).workLink;
        // 回報附的作品連結須與原投稿登記的連結同一篇（看板卡 1374 Dot 必修）；
        // 原投稿沒登記連結就核對不了，不給點、帳本不動。
        if (!link) return err(409, 'work_link_missing');
        if (evidence.workLink !== link) return err(409, 'work_link_mismatch');
        if (coop.ledger().some(e => e.type === 'feedback' && e.memberId === key.memberId && e.workId !== key.workId
          && (sources[`submission:${e.workId}`] || {}).workLink === link)) return err(409, 'already_reviewed');
        const r = accounts.checkFeedback(coop, loaded, { ...key, evidence });
        if (r.error) return err(409, r.error);
        plan = r.duplicate ? null : r.plan;
        return null;
      },
      persist: async (client, env) => {
        if (!plan) return;
        await accounts.applyAccount(client, env, plan, { memberId: key.memberId, platform: evidence.platform,
          account: evidence.account, by: identity.id, basis: key.commentId });
        await accounts.saveCheck(client, env, { ...key, evidence, by: identity.id });
      },
    };
  }

  const staffView = async (world) => ({ reviewer: REVIEWER_ID, supervisor: await getHolder(), ...staffOf(world) });
  // 登入的人現在是什麼身分：固定的直接回；其他 muse 要看席位和指定名單。不是這幾位就 null（401）。
  async function identityFor(actor) {
    const fixed = identityOfActor(actor, { holder: null, staff: {} });
    if (fixed || !isMuse(actor)) return fixed;
    const holder = await getHolder();
    if (actor === holder) return { id: actor, role: ROLES.SUPERVISOR };
    return identityOfActor(actor, { holder, staff: staffOf((await store.readCoop()).world) });
  }

  async function handle({ identity, method, path, body, query } = {}) {
    const seg = String(path || '').split('/').filter(Boolean);
    if (method !== 'GET' && method !== 'POST') return deny(identity, `${method} ${path}`, 'no_mutation_route');
    const can = (action, resource) => authorize(identity, action, resource).ok;

    if (method === 'GET') {
      let coop, world;
      try { ({ coop, world } = await store.readCoop()); }
      catch (e) { return err(503, 'COOP_UNAVAILABLE'); }
      if (path === '/summary') {
        if (!can('view_roster')) return deny(identity, 'view_roster', 'forbidden');
        return ok({ summary: { ...summary(coop, world), staff: await staffView(world) }, role: identity.role });
      }
      if (path === '/roster') {
        if (!can('view_roster')) return deny(identity, 'view_roster', 'forbidden');
        return ok({ members: roster(coop, world) });
      }
      if (path === '/staff') {
        if (!can('view_roster') && !isReviewer(identity)) return deny(identity, 'view_roster', 'forbidden');
        return ok({ staff: await staffView(world) });
      }
      if (path === '/submissions') {
        if (!can('view_roster') && !isReviewer(identity))
          return deny(identity, 'view_roster', 'forbidden');
        return ok({ submissions: submissions(coop, world) });
      }
      if (path === '/ledger') {
        if (!can('view_ledger', { ledgerEntry: { reviewerId: identity && identity.id } }))
          return deny(identity, 'view_ledger', 'forbidden');
        let rows = ledgerRows(coop, world);
        // 執行的人看自己和搭檔（muse-1、代班）審的，交接對帳才對得起來
        const pair = [identity.id, REVIEWER_ID, staffOf(world).deputy];
        if (isReviewer(identity)) rows = rows.filter(r => r.reviewer && pair.includes(r.reviewer));
        return ok({ ledger: rows });
      }
      if (seg[0] === 'members' && seg[1]) {
        if (!can('view_roster')) return deny(identity, 'view_roster', 'forbidden');
        const v = coop.memberView(seg[1]);
        if (!v) return err(404, 'not_found');
        const row = roster(coop, world).find(r => r.memberId === seg[1]);
        return ok({ member: { ...row, queue: v.queue, pendingFeedback: v.pendingFeedback,
          entries: ledgerRows(coop, world).filter(e => e.memberId === seg[1]) } });
      }
      if (path === '/accounts' || path === '/feedback-checks') {
        if (!can('view_accounts')) return deny(identity, 'view_accounts', 'forbidden');
        const q = query || {};
        const one = (v) => (isId(v) ? v.trim().slice(0, 200) : null);
        const nameOf = (id) => (world.memberMeta[id] || {}).displayName || id;
        try {
          if (path === '/feedback-checks') {
            const rows = await store.listFeedbackChecks({ memberId: one(q.memberId), workId: one(q.workId) });
            return ok({ checks: rows.map(r => ({ ...r, displayName: nameOf(r.memberId) })) });
          }
          const platform = isId(q.platform) ? accounts.normalizePlatform(q.platform) : null;
          const account = isId(q.account) ? accounts.normalizeAccount(q.account) : null;
          if (isId(q.platform) && !platform) return err(400, 'platform_invalid');
          if (isId(q.account) && !account) return err(400, 'account_invalid');
          const rows = await store.listAccounts({ memberId: one(q.memberId), platform, account });
          return ok({ accounts: rows.map(r => ({ ...r, displayName: nameOf(r.memberId) })) });
        } catch (e) { return err(503, 'COOP_UNAVAILABLE'); }
      }
      if (path === '/pending') {
        const mine = isReviewer(identity);
        let pending = pendingFeedback(coop, world);
        let appeals = coop.flags().filter(f => f.status === 'appeal_pending')
          .map(f => ({ id: f.id, memberId: f.memberId, kind: f.kind, status: f.status,
            assignedReviewerId: ((world.assignments || {}).appeals || {})[f.id] || null }));
        if (mine) {
          pending = pending.filter(f => dutyOf(identity, f.assignedReviewerId) === identity.id);
          appeals = appeals.filter(f => dutyOf(identity, f.assignedReviewerId) === identity.id);
        } else if (!can('view_appeals', { appeal: { reviewerId: identity && identity.id } })) {
          return deny(identity, 'view_appeals', 'forbidden');
        }
        return ok({ pending, appeals });
      }
      if (path === '/internal-review') {
        if (!identity) return deny(identity, 'view_internal_review', 'forbidden');
        const saved = world.internalReview || {};
        return ok({ internalReview: REVIEW_CATEGORIES.map(c => {
          const s = saved[c.key] || {};
          return { ...c, text: s.text || '', updatedAt: s.updatedAt || null,
            updatedBy: s.updatedBy || null, sourceCard: s.sourceCard || c.sourceCard };
        }) });
      }
      return deny(identity, `GET ${path}`, 'unknown_route');
    }

    // POST
    if (path === '/internal-review') {
      if (!identity || ![ROLES.REVIEWER, ROLES.SUPERVISOR, ROLES.HANK].includes(identity.role))
        return deny(identity, 'write_internal_review', 'forbidden');
      const cat = REVIEW_CATEGORIES.find(c => c.key === (body && body.category));
      if (!cat) return { status: 400, headers: HEADERS, body: { success: false,
        error: 'category_invalid', message: '類別不對，請從清單裡選一類。' } };
      const text = typeof (body && body.text) === 'string' ? body.text.trim() : '';
      const len = [...text].length;
      if (!text) return { status: 400, headers: HEADERS, body: { success: false,
        error: 'text_required', message: '進度文字不能空白。' } };
      if (len > REVIEW_MAX) return { status: 400, headers: HEADERS, body: { success: false,
        error: 'text_too_long', length: len, maxLength: REVIEW_MAX,
        message: `這一類進度 ${len} 字，超過 ${REVIEW_MAX} 字上限，請刪短一點再存。` } };
      const sourceCard = Number.isInteger(body.sourceCard) ? body.sourceCard : cat.sourceCard;
      return mutate(identity, 'write_internal_review', { reason: cat.label, sourceId: `#${sourceCard}` },
        (coop, world) => {
          world.internalReview = world.internalReview || {};
          world.internalReview[cat.key] = { text, sourceCard,
            updatedAt: new Date(now()).toISOString(), updatedBy: identity.id };
          return ok({ category: cat.key, length: len });
        });
    }
    if (path === '/approval-receipts') {
      // 可信核准回執登記（看板卡 1374 Dot 複審）：凍結中補登歷史核准前，
      // 核對者先登記回執綁會員/事件/核准時間/來源；回執用過作廢、不可重用。
      // 登記只准核對者／管理身分（核對 muse-1/代班、值班、Hank）；
      // 一般呼叫端、唯讀、稽核身分不能自登記回執繞凍結。
      if (!identity || ![ROLES.REVIEWER, ROLES.SUPERVISOR, ROLES.HANK].includes(identity.role))
        return deny(identity, 'approval_receipt', 'forbidden');
      const reason = body && typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 200) : null;
      if (!reason) return err(400, 'reason_required');
      return mutate(identity, 'approval_receipt', { reason, sourceId: body && body.source }, (coop) => {
        const res = coop.registerApprovalReceipt({ receiptId: body && body.receiptId,
          memberId: body && body.memberId, kind: body && body.kind, eventId: body && body.eventId,
          approvedAt: body && body.approvedAt, source: body && body.source, reviewer: identity.id });
        if (!res.ok) return err(409, res.reason);
        return ok({ receipt: res.receipt });
      });
    }
    if (seg[0] === 'members' && seg[1] && (seg[2] === 'questions-complete' || seg[2] === 'questions-deadline')) {
      if (!identity || ![ROLES.REVIEWER, ROLES.HANK].includes(identity.role))
        return deny(identity, 'questions', 'forbidden');
      const reason = body && typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 200) : null;
      if (!reason) return err(400, 'reason_required');
      return mutate(identity, seg[2], { reason, sourceId: seg[1] }, (coop) => {
        const res = seg[2] === 'questions-complete'
          ? coop.completeQuestions(seg[1], { at: body && isId(body.at) ? body.at : undefined, reason, reviewer: identity.id, verifiedAt: new Date(now()).toISOString() })
          : coop.setQuestionsDeadline(seg[1], body && body.dueAt, { reason, reviewer: identity.id });
        if (!res.ok) return err(409, res.reason);
        return ok({ memberId: seg[1], ...res, questions: coop.questionsStatus(seg[1]) });
      });
    }
    if (seg[0] === 'feedback' && seg[2] === 'approve') {
      if (!identity || ![ROLES.REVIEWER, ROLES.HANK].includes(identity.role)) return deny(identity, 'approve', 'forbidden');
      const ev = accounts.parseEvidence(body || {});
      if (ev.error) return err(ev.status || 400, ev.error, ev.detail);
      const sourceUrl = (body && isId(body.sourceUrl) && body.sourceUrl.slice(0, 500)) || null;
      if (!sourceUrl) return err(400, 'source_url_and_occurred_at_required');
      let waiting;
      try {
        const { coop, world } = await store.readCoop();
        waiting = pendingFeedback(coop, world).find(f => f.commentId === seg[1]) || {};
      } catch (e) { return err(503, 'COOP_UNAVAILABLE'); }
      const verify = verifiedFeedback(identity, ev.value, { commentId: seg[1], memberId: waiting.memberId || null,
        workId: waiting.workId || null, occurredAt: new Date(now()).toISOString(), sourceUrl });
      return mutate(identity, 'approve_feedback',
        { reason: (body && isId(body.reason) && body.reason.slice(0, 200)) || '合格回饋核准',
          sourceId: sourceUrl, load: verify.load, persist: verify.persist },
        (coop, world, loaded) => {
        const task = pendingFeedback(coop, world).find(f => f.commentId === seg[1]);
        const assigned = task && (dutyOf(identity, task.assignedReviewerId)
          || (identity.role === ROLES.HANK ? identity.id : null));
        const r = authorize(identity, 'approve',
          { task: task && { assignedReviewerId: assigned, status: 'pending' } });
        if (!r.ok) return err(403, 'forbidden');
        // 未刊出/已退回稿拒加回饋點（Dot 必修3）
        if (!task || submissionStatus(coop, task.workId) !== 'approved')
          return err(409, 'work_not_published');
        const bad = verify.check(coop, loaded, world);
        if (bad) return bad;
        const res = coop.approveFeedback(seg[1], identity.id, isId(body && body.reason) ? body.reason.slice(0, 200) : null, { recordedAt: new Date(now()).toISOString() });
        if (!res.ok) return err(409, res.reason);
        return ok({});
      }).then(async (out) => out.status === 403 ? deny(identity, 'approve', 'forbidden') : out);
    }
    if (seg[0] === 'submissions' && seg[2] === 'approve') {
      // Hank 15:01：muse-1（或值班指定的代班）看過，理由必填，即可刊出扣 10
      if (!isReviewer(identity)) return deny(identity, 'approve_submission', 'forbidden');
      const reason = body && typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 200) : null;
      if (!reason) return err(400, 'reason_required');
      return mutate(identity, 'approve_submission',
        { reason, sourceId: (body && isId(body.sourceUrl) && body.sourceUrl.slice(0, 500)) || seg[1] }, (coop) => {
        const res = coop.approveSubmission(seg[1], { reviewer: identity.id, reviewers: [identity.id], reason, recordedAt: new Date(now()).toISOString() });
        if (!res.ok) return err(409, res.reason);
        return ok({ approvedAt: res.approvedAt, approvedBy: identity.id, approveReason: reason });
      });
    }
    if (seg[0] === 'submissions' && seg[2] === 'reject') {
      // 退回含理由還預留（Dot 必修3）：只有執行的人、理由必填
      if (!isReviewer(identity)) return deny(identity, 'reject_submission', 'forbidden');
      const reason = body && typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 200) : null;
      if (!reason) return err(400, 'reason_required');
      return mutate(identity, 'reject_submission', { reason, sourceId: seg[1] }, (coop) => {
        const res = coop.rejectSubmission(seg[1], { reviewer: identity.id, reason });
        if (!res.ok) return err(409, res.reason);
        return ok({ status: 'rejected', rejectReason: reason });
      });
    }
    // 主辦人投稿在社團重發後，更正「社團那篇的連結」（看板 #1205）。只改這一格：作品、刊出時間、狀態、點數都不動，
    // 改前的連結留在 sourceHistory，稽核也有一筆。社員投稿不能從這裡改，免得換掉給點的憑據。
    if (seg[0] === 'submissions' && seg[2] === 'source') {
      if (!isReviewer(identity)) return deny(identity, 'correct_host_source', 'forbidden');
      const reason = textOf(body && body.reason), sourceUrl = body && isId(body.sourceUrl) ? body.sourceUrl.trim() : '';
      if (!reason) return err(400, 'reason_required');
      const link = sourceUrl.length <= 500 ? normalizeWorkUrl(sourceUrl) : null;
      if (!isCoopPostLink(link)) return err(400, 'source_url_not_group_post');
      return mutate(identity, 'correct_host_source', { reason, sourceId: sourceUrl }, (coop, world) => {
        const hit = (JSON.parse(coop.serialize()).submissions || []).find(([id]) => id === seg[1]);
        if (!hit) return err(404, 'unknown_work');
        const sources = (world.assignments || {}).backfillProvenance || {}, key = `submission:${seg[1]}`, prev = sources[key];
        if (!hit[1].host || hit[1].status !== 'approved' || !prev) return err(409, 'not_host_submission');
        if (normalizeWorkUrl(prev.sourceUrl) === link) return ok({ workId: seg[1], sourceUrl: prev.sourceUrl, duplicate: true });
        if (Object.entries(sources).some(([k, p]) => k !== key && k.startsWith('submission:') && normalizeWorkUrl(p.sourceUrl) === link))
          return err(409, 'source_url_used');
        sources[key] = { ...prev, sourceUrl,
          sourceHistory: [...(prev.sourceHistory || []), { sourceUrl: prev.sourceUrl, replacedAt: new Date(now()).toISOString(), by: identity.id, reason }] };
        return ok({ workId: seg[1], sourceUrl, before: prev.sourceUrl });
      });
    }
    if (seg[0] === 'ledger' && seg[2] === 'reverse') {
      if (!can('reverse_points')) return deny(identity, 'adjust_points', 'forbidden');
      const reason = body && typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 200) : null;
      if (!reason) return err(400, 'reason_required');
      return mutate(identity, 'adjust_points',
        { reason, sourceId: `ledger:${seg[1]}` }, (coop) => {
          // 不 catch：原錯誤進 store，停核持久化後交易外翻 409（Dot 必修2）
          const row = coop.reverse(Number(seg[1]), reason, identity.id);
          return ok({ entry: { id: row.id, type: row.type, delta: row.delta } });
        });
    }
    // 扣回時對方點數不夠，全部停核。解除分兩步：那一筆扣成功或取消，再恢復核可。
    if (seg[0] === 'ledger' && seg[2] === 'cancel-reverse') {
      if (!can('reverse_points')) return deny(identity, 'cancel_reversal', 'forbidden');
      const reason = textOf(body && body.reason);
      if (!reason) return err(400, 'reason_required');
      return mutate(identity, 'cancel_reversal', { reason, sourceId: `ledger:${seg[1]}` }, (coop) => {
        const res = coop.cancelUnresolvedReversal(Number(seg[1]), identity.id, reason);
        return res.ok ? ok({ entryId: Number(seg[1]) }) : err(404, 'unresolved_reversal_not_found');
      });
    }
    if (path === '/approvals/resume') {
      if (!can('reverse_points')) return deny(identity, 'resume_approvals', 'forbidden');
      const reason = textOf(body && body.reason);
      if (!reason) return err(400, 'reason_required');
      return mutate(identity, 'resume_approvals', { reason }, (coop) => {
        const res = coop.resumeApprovals(identity.id);
        return res.ok ? ok({ resumed: true }) : err(409, res.reason);
      });
    }
    // 代班（最多一位）、核對人：值班或 Hank 指定；只改有填的那一項，填 null 就收回。
    if (path === '/staff') {
      if (!can('manage_staff')) return deny(identity, 'manage_staff', 'forbidden');
      const b = body || {};
      const keys = ['deputy', 'auditor'].filter(k => b[k] !== undefined);
      if (!keys.length || keys.some(k => b[k] !== null && !isMuse(b[k]))) return err(400, 'staff_invalid');
      const reason = textOf(b.reason);
      if (!reason) return err(400, 'reason_required');
      const holder = identity.role === ROLES.SUPERVISOR ? identity.id : await getHolder();
      const change = Object.fromEntries(keys.map(k => [k, b[k]]));
      return mutate(identity, 'manage_staff', { reason, sourceId: JSON.stringify(change) }, (coop, world) => {
        const staff = { ...staffOf(world), ...change };
        const people = [REVIEWER_ID, holder, staff.deputy, staff.auditor].filter(Boolean);
        // 這次改到的人跟別的角色撞到才擋；沒動到的那一項，換班撞到時以值班為準
        if (keys.some(k => staff[k] && people.filter(p => p === staff[k]).length > 1)) return err(400, 'staff_invalid');
        world.assignments.staff = staff;
        return ok({ staff: { reviewer: REVIEWER_ID, supervisor: holder, ...staff } });
      });
    }
    // 退出、移除：總榜當下拿掉名字、點數作廢、之後不再每月加點，也不能再投稿和回饋。流水照留。
    if (path === '/members/leave') {
      if (!can('manage_members')) return deny(identity, 'manage_members', 'forbidden');
      const b = body || {};
      if (!isId(b.memberId)) return err(400, 'member_required');
      const kind = b.kind === undefined ? 'left' : b.kind;
      if (!['left', 'removed'].includes(kind)) return err(400, 'leave_kind_invalid');
      const reason = textOf(b.reason);
      if (!reason) return err(400, 'reason_required');
      return mutate(identity, 'member_leave', { reason, sourceId: `${b.memberId}:${kind}` }, (coop, world) => {
        const view = coop.memberView(b.memberId);
        if (!view) return err(404, 'member_not_found');
        const meta = world.memberMeta[b.memberId] || {};
        if (view.left) return ok({ memberId: b.memberId, kind: meta.leftKind || null, duplicate: true });
        const r = coop.leave(b.memberId);
        const forfeitedPoints = coop.forfeit(b.memberId, { reason: '退出後點數作廢', reviewer: identity.id });
        world.memberMeta[b.memberId] = { ...meta, leftAt: new Date(now()).toISOString(), leftKind: kind };
        return ok({ memberId: b.memberId, kind, releasedPoints: r.reservedReleased, forfeitedPoints, cancelledSubmissions: r.queuedCancelled });
      });
    }
    // 退出後再加入：原本的編號和平台帳號，點數從 0 開始，不再送入會 30 點；離開期間和回來那個月的每月點數不補。
    // 被移出的人只有 Mac 和 Hank 能恢復。occurredAt＝重新放行的時間，沒填就是現在。
    if (path === '/members/rejoin') {
      if (!can('manage_members')) return deny(identity, 'manage_members', 'forbidden');
      const b = body || {};
      if (!isId(b.memberId)) return err(400, 'member_required');
      const reason = textOf(b.reason);
      if (!reason) return err(400, 'reason_required');
      const back = b.occurredAt === undefined ? { ms: now() } : parseOccurredAt(b.occurredAt, now());
      if (back.error) return err(400, back.error);
      const name = isId(b.displayName) ? accounts.parseDisplayName(b.displayName) : null;
      if (name && name.error) return err(400, name.error);
      return mutate(identity, 'member_rejoin', { reason, sourceId: b.memberId,
        load: (client, env) => accounts.loadMemberAccounts(client, env, b.memberId) }, (coop, world, own) => {
        const view = coop.memberView(b.memberId);
        if (!view) return err(404, 'member_not_found');
        const meta = { ...world.memberMeta[b.memberId] }, { leftKind } = meta;
        delete meta.leftAt; delete meta.leftKind;
        if (!view.left) return ok({ memberId: b.memberId, displayName: meta.displayName || null, duplicate: true });
        if (leftKind === 'removed' && !can('reverse_points')) return err(403, 'removed_needs_mac');
        const displayName = name ? name.value : meta.displayName;
        if (!displayName) return err(400, 'display_name_required');
        if (nameTaken(coop, world, b.memberId, displayName)) return err(409, 'display_name_taken');
        if (own.some(a => accounts.sameName(a, displayName))) return err(409, 'display_name_is_account');
        const through = new Date(back.ms + 8 * 3600 * 1000).toISOString().slice(0, 7); // 台北時間的那個月
        const r = coop.rejoin(b.memberId, { through, reason: '退出後點數作廢', reviewer: identity.id });
        if (!r.ok) return err(409, r.reason);
        world.memberMeta[b.memberId] = { ...meta, displayName, rejoinedAt: new Date(back.ms).toISOString() };
        return ok({ memberId: b.memberId, displayName, points: coop.balance(b.memberId).available });
      });
    }
    // 改社員名稱（總榜上看到的那個）：只動 memberMeta.displayName，點數、帳號、流水都不碰。
    // 稽核的 source_id 記「社員編號:改前->改後」。
    if (path === '/members/rename') {
      if (!can('manage_accounts')) return deny(identity, 'manage_accounts', 'forbidden');
      const b = body || {};
      if (!isId(b.memberId)) return err(400, 'member_required');
      const name = accounts.parseDisplayName(b.displayName);
      if (name.error) return err(400, name.error);
      if (!isId(b.reason) || !b.reason.trim()) return err(400, 'reason_required');
      const displayName = name.value;
      let before;
      try {
        const { coop, world } = await store.readCoop();
        if (!memberIdsOf(coop, world.memberMeta).includes(b.memberId)) return err(404, 'member_not_found');
        before = (world.memberMeta[b.memberId] || {}).displayName || '';
      } catch (e) { return err(503, 'COOP_UNAVAILABLE'); }
      return mutate(identity, 'rename_member', { reason: b.reason.trim().slice(0, 200),
        sourceId: `${b.memberId}:${before}->${displayName}`,
        load: (client, env) => accounts.loadMemberAccounts(client, env, b.memberId) },
      (coop, world, own) => {
        const meta = world.memberMeta[b.memberId] || {};
        if ((meta.displayName || '') !== before) return err(409, 'display_name_changed');
        if (before === displayName) return err(409, 'display_name_unchanged');
        if (nameTaken(coop, world, b.memberId, displayName))
          return err(409, 'display_name_taken');
        if (own.some(a => accounts.sameName(a, displayName))) return err(409, 'display_name_is_account');
        world.memberMeta[b.memberId] = { ...meta, displayName };
        return ok({ memberId: b.memberId, before, displayName });
      });
    }
    if (path === '/accounts/rename' || path === '/accounts/status') {
      if (!can('manage_accounts')) return deny(identity, 'manage_accounts', 'forbidden');
      const b = body || {};
      const platform = accounts.normalizePlatform(b.platform);
      if (!platform) return err(400, 'platform_invalid');
      if (!isId(b.reason) || !b.reason.trim()) return err(400, 'reason_required');
      const reason = b.reason.trim().slice(0, 200);
      if (path === '/accounts/rename') {
        const from = accounts.normalizeAccount(b.from), to = accounts.normalizeAccount(b.to);
        if (!from || !to || from === to) return err(400, 'account_invalid');
        if (!isId(b.memberId)) return err(400, 'member_required');
        let plan = null;
        return mutate(identity, 'rename_account', { reason, sourceId: `${platform}:${from}->${to}`,
          load: (client, env) => accounts.loadAccounts(client, env, platform, [from, to]),
          persist: (client, env) => accounts.applyAccount(client, env, plan, { memberId: b.memberId, platform, account: to, by: identity.id, basis: reason }) },
        (coop, world, rows) => {
          const r = accounts.planAccount(rows, { memberId: b.memberId, platform, account: to, previousAccount: from });
          if (r.error) return err(409, r.error);
          plan = r.plan;
          return ok({ platform, from, to });
        });
      }
      const account = accounts.normalizeAccount(b.account);
      if (!account) return err(400, 'account_invalid');
      if (!['active', 'disabled'].includes(b.status)) return err(400, 'status_invalid');
      return mutate(identity, 'account_status', { reason, sourceId: `${platform}:${account}=${b.status}`,
        load: (client, env) => accounts.loadAccounts(client, env, platform, [account]),
        persist: (client, env) => client.query('UPDATE muse_coop_accounts SET status=$4,updated_at=now(),updated_by=$5 WHERE env=$1 AND platform=$2 AND account=$3',
          [env, platform, account, b.status, identity.id]) },
      (coop, world, rows) => {
        if (!rows.length) return err(404, 'account_not_found');
        if (rows[0].status === 'renamed') return err(409, 'account_renamed');
        return ok({ platform, account, status: b.status, statusText: accounts.STATUS_TEXT[b.status] });
      });
    }
    if (path === '/diff-reports') {
      if (!can('write_audit_diff')) return deny(identity, 'write_audit_diff', 'forbidden');
      const note = body && typeof body.note === 'string' ? body.note.slice(0, 1000) : '';
      const ledgerId = body && isId(body.ledgerId) ? body.ledgerId : null;
      return mutate(identity, 'write_audit_diff', { reason: note || null, sourceId: ledgerId }, (coop, world) => {
        world.diffReports.push(Object.freeze({
          at: new Date(now()).toISOString(), by: identity.id, ledgerId, note }));
        return ok({}, 201);
      });
    }
    // 規章 v13：muse-1 核對完一則回饋就打 POST /feedback（欄位說明在 muse-coop/README.md），
    // 跟補登走同一條路，差別只在不用自己帶 kind 和 approved。
    const award = path === '/feedback';
    if (path === '/backfill' || award) {
      // 執行的人（muse-1、代班）手記補登：入會/投稿/主辦人投稿/回饋逐筆、不重複（同交易、冪等鍵在帳本層）
      if (!isReviewer(identity) && !(identity && identity.role === ROLES.HANK))
        return deny(identity, 'backfill', 'forbidden');
      const b = award ? { ...(body || {}), kind: 'feedback', approved: true } : (body || {});
      // 補登不可代造核准身分（Dot 必修3）：approved 補登只有執行的人本人，
      // Hank 只能補登未核准的已驗證事件，不可冒充 muse-1 核准。
      const isHost = b.kind === 'host_submission'; // 主辦人投稿一登記就是刊出，等於核可
      if ((b.approved || isHost) && !isReviewer(identity))
        return deny(identity, 'backfill_approved', 'cannot_impersonate_muse_1');
      // 補登逐筆對回 #954（Dot 必修3）：原始手記來源連結與事件時間必填保存
      if (!isId(b.sourceUrl) || !isId(b.occurredAt))
        return err(400, 'source_url_and_occurred_at_required');
      // 未來事件拒絕（Dot event23702 必修1）：不能提前給點
      const { ms: occurredMs, error: badTime } = parseOccurredAt(b.occurredAt, now());
      if (badTime) return err(400, badTime);
      // 合格回饋補登必記核准理由（Dot event23513 必修2），缺理由拒絕不加點
      if (((b.kind === 'feedback' && b.approved) || isHost) && !(isId(b.reason) && b.reason.trim()))
        return err(400, 'reason_required');
      if (b.kind === 'join' && b.memberId === HOST_ID) return err(400, 'member_id_reserved');
      const joinName = b.kind === 'join' && isId(b.displayName) ? accounts.parseDisplayName(b.displayName) : null;
      const hasLink = (b.kind === 'submission' || isHost) && b.workUrl !== undefined && b.workUrl !== null && b.workUrl !== '';
      const workLink = hasLink ? normalizeWorkUrl(b.workUrl) : null;
      if (hasLink && !workLink) return err(400, 'work_url_invalid');
      if (isCoopGroupPost(workLink)) return err(400, 'work_url_in_group');
      // 給點的回饋一定要有核對憑據；只在社團留言的會停在這裡，0 點
      let verify = null;
      if (b.kind === 'feedback' && b.approved) {
        if (!isId(b.memberId) || !isId(b.workId) || !isId(b.commentId)) return err(400, 'ids_required');
        const ev = accounts.parseEvidence(b);
        if (ev.error) return err(ev.status || 400, ev.error, ev.detail);
        verify = verifiedFeedback(identity, ev.value, { commentId: b.commentId.trim(), memberId: b.memberId, workId: b.workId,
          occurredAt: new Date(occurredMs).toISOString(), sourceUrl: b.sourceUrl.slice(0, 500) });
      }
      const backfillResult = await mutate(identity, award ? 'verified_feedback' : `backfill:${b.kind || ''}`,
        { reason: isId(b.reason) ? b.reason.slice(0, 200) : `backfill ${b.kind || ''}`,
          sourceId: (isId(b.sourceUrl) && b.sourceUrl.slice(0, 500))
            || b.workId || b.commentId || b.memberId || null,
          load: verify ? verify.load : b.kind === 'join' && isId(b.memberId)
            ? (client, env) => accounts.loadMemberAccounts(client, env, b.memberId) : null,
          persist: verify && verify.persist },
        (coop, world, loaded) => {
          world.assignments.backfillProvenance = world.assignments.backfillProvenance || {};
          const provenance = { sourceUrl: b.sourceUrl.slice(0, 500), occurredAt: b.occurredAt,
            reviewedBy: identity.id, reviewReason: isId(b.reason) ? b.reason.slice(0, 200) : null,
            ...(workLink ? { workUrl: String(b.workUrl).trim().slice(0, 500), workLink } : {}) };
          const recordedAt = new Date(now()).toISOString();
          const at = new Date(b.occurredAt).toISOString();
          // 時間先後驗證（Dot event23702 必修2）：入會/刊出時間取狀態，
          // 缺狀態時退回帳本入會/扣點流水時間，皆無則視為無法驗證。
          const state = JSON.parse(coop.serialize());
          const joinedMs = (id) => {
            const back = (world.memberMeta[id] || {}).rejoinedAt; // 退出後再加入的，從回來那一刻算
            if (back) return Date.parse(back);
            const m = (state.members || []).find(([k]) => k === id);
            if (m && m[1].joinedAt) return Date.parse(m[1].joinedAt);
            const g = coop.ledger().find(e => e.type === 'grant' && e.reason === 'join' && e.memberId === id);
            return g ? Date.parse(g.at) : null;
          };
          const approvedMs = (workId) => {
            const sub = (state.submissions || []).find(([k]) => k === workId);
            if (sub && sub[1].approvedAt) return Date.parse(sub[1].approvedAt);
            const sp = coop.ledger().find(e => e.type === 'spend' && e.workId === workId);
            return sp ? Date.parse(sp.at) : null;
          };
          // 證據不可覆寫（Dot event23513 必修1）：鍵＝事件類型＋穩定識別鍵；
          // 原樣重送冪等，內容衝突拒絕並保留原證據。
          const claimProvenance = (key) => {
            const prev = world.assignments.backfillProvenance[key];
            if (prev) {
              const same = prev.sourceUrl === provenance.sourceUrl
                && prev.occurredAt === provenance.occurredAt
                && (prev.reviewReason || null) === provenance.reviewReason
                && prev.reviewedBy === provenance.reviewedBy
                && (prev.workLink || null) === workLink;
              return same ? null : err(409, 'source_conflict');
            }
            world.assignments.backfillProvenance[key] = provenance;
            return null;
          };
          // 同一個連結 7 天內再投：先不記，提醒一次；確認過要記就帶 confirmSameLink:true
          const recentSameLink = () => {
            if (!workLink || b.confirmSameLink === true) return null;
            const hit = Object.entries(world.assignments.backfillProvenance).find(([key, p]) => {
              const id = key.startsWith('submission:') ? key.slice('submission:'.length) : null;
              return id && id !== b.workId && p.workLink === workLink
                && ['approved', 'queued'].includes(submissionStatus(coop, id))
                && Math.abs(occurredMs - Date.parse(p.occurredAt)) < 7 * 24 * 3600 * 1000;
            });
            return hit ? err(409, 'same_link_recent', `上次是 ${hit[0].slice('submission:'.length)}（${hit[1].occurredAt.slice(0, 10)}）。確定要記，就加 confirmSameLink: true 再送一次。`) : null;
          };
          const reminder = !workLink ? { reminder: '這次沒填作品連結（workUrl），所以認不出是不是重複投稿。' }
            : needsLook(workLink) ? { reminder: '這個網址看不出是不是私密社團裡的貼文。先打開看：是公開的，能按讚、能留言，才算投稿。' } : {};
          if (b.kind === 'join') {
            if (!isId(b.memberId)) return err(400, 'member_required');
            if ((coop.memberView(b.memberId) || {}).left) return err(409, 'member_left');
            const prevMeta = world.memberMeta[b.memberId] || {};
            const named = !!prevMeta.displayName;
            // 明確寫不同意規章／未滿 18 歲不入社；漏填記為未確認（不假裝同意）。
            if (b.rulesAgreed === false) return err(400, 'rules_not_agreed');
            if (b.ageConfirmed === false) return err(400, 'age_not_confirmed');
            // 沒填名稱、或沒同意公開名稱：用代號顯示，不擋入社、不公開未同意的名字。
            const nameConsent = !!joinName && b.displayNameConsent === true; // 漏填同意公開一律用代號，不推定同意（看板卡 1374 Dot 複審）
            const codeName = `社員 ${isId(b.memberCode) ? b.memberCode : String(Object.keys(world.memberMeta).length + 1).padStart(2, '0')}`; // 代號不露內部編號
            const publicName = joinName && nameConsent ? joinName.value : codeName;
            if (named && joinName && nameConsent && joinName.value !== prevMeta.displayName && b.displayName.slice(0, 60) !== prevMeta.displayName)
              return err(409, 'source_conflict');
            // 第一次取名跟 /members/rename 同一套檢查：網址、太長、同名、他自己的平台帳號都擋
            if (!named && joinName && nameConsent) {
              if (joinName.error) return err(400, joinName.error);
              if (nameTaken(coop, world, b.memberId, joinName.value)) return err(409, 'display_name_taken');
              if ((loaded || []).some(a => accounts.sameName(a, joinName.value))) return err(409, 'display_name_is_account');
            }
            const conflict = claimProvenance(`join:${b.memberId}`);
            if (conflict) return conflict;
            if (!named)
              world.memberMeta[b.memberId] = { ...prevMeta,
                displayName: publicName,
                displayNameConsent: nameConsent,
                rulesAgreed: b.rulesAgreed === true,
                ageConfirmed: b.ageConfirmed === true,
                memberCode: isId(b.memberCode) ? b.memberCode : prevMeta.memberCode };
            // 漏填 questionsPending 一律當還沒補齊（看板卡 1374 Dot 必修）；
            // 歷史補登已補齊者要明寫 questionsPending:false，不能漏填永久免凍結。
            const r = coop.addMember(b.memberId, { at, recordedAt, questionsPending: b.questionsPending !== false });
            return ok({ duplicate: !r.ok, displayName: (world.memberMeta[b.memberId] || {}).displayName,
              questions: coop.questionsStatus(b.memberId, recordedAt) });
          }
          if (isHost) {
            if (!isId(b.workId)) return err(400, 'ids_required');
            const known = submissionStatus(coop, b.workId);
            const conflict = (known ? null : recentSameLink()) || claimProvenance(`submission:${b.workId}`);
            if (conflict) return conflict;
            const h = coop.publishHostWork(b.workId, { reviewer: identity.id, reason: b.reason.trim().slice(0, 200), at });
            if (!h.ok) return err(409, h.reason);
            return ok({ status: 'approved', approvedAt: h.approvedAt, duplicate: !!h.duplicate, ...reminder });
          }
          if (b.kind === 'submission') {
            if (!isId(b.memberId) || !isId(b.workId)) return err(400, 'member_work_required');
            if (b.approved && !isId(b.reason)) return err(400, 'reason_required');
            const authorJoined = joinedMs(b.memberId);
            if (authorJoined !== null && occurredMs < authorJoined)
              return err(409, 'event_before_join');
            const prevStatus = submissionStatus(coop, b.workId);
            if (prevStatus && !['approved', 'queued'].includes(prevStatus)) return err(409, 'submission_closed');
            if (!prevStatus && accounts.submissionsOnDay(coop, b.memberId, at) >= accounts.DAILY_SUBMISSIONS)
              return err(409, 'daily_submission_limit');
            const conflict = (prevStatus ? null : recentSameLink()) || claimProvenance(`submission:${b.workId}`);
            if (conflict) return conflict;
            const s = coop.submit({ memberId: b.memberId, workId: b.workId, at, recordedAt, historicalApproval: b.historicalApproval });
            if (s.status === 'rejected_duplicate_work' || s.status === 'rejected_not_author')
              return err(409, 'source_conflict');
            // 沒收的一律回 409 說原因，整筆退回：不留來源、不佔編號，之後同一個編號照樣能送
            const refused = { rejected_insufficient: 'insufficient_points', rejected_left: 'not_active_member', rejected_reconcile: 'reconcile_halt', rejected_frozen: 'points_frozen' }[s.status];
            if (refused) return err(409, refused, refused === 'insufficient_points'
              ? `他現在有 ${coop.balance(b.memberId).available} 點，投稿要 ${coop.config.submissionCost} 點。` : '');
            if (prevStatus && b.approved && prevStatus !== 'approved')
              return err(409, 'source_conflict');
            if (s.status === 'queued' && b.approved) {
              const a = coop.approveSubmission(b.workId,
                { reviewer: identity.id, reviewers: [identity.id], reason: b.reason, at, recordedAt, historicalApproval: b.historicalApproval });
              if (!a.ok) return err(409, a.reason);
              return ok({ status: 'approved', approvedAt: a.approvedAt, ...reminder });
            }
            return ok({ status: s.status, duplicate: !!s.idempotent, ...reminder });
          }
          if (b.kind === 'feedback') {
            if (!isId(b.memberId) || !isId(b.workId) || !isId(b.commentId))
              return err(400, 'ids_required');
            const fbJoined = joinedMs(b.memberId);
            if (fbJoined === null || occurredMs < fbJoined)
              return err(409, 'event_before_join');
            const workApproved = approvedMs(b.workId);
            if (workApproved === null || occurredMs < workApproved)
              return err(409, 'event_before_publication');
            const conflict = claimProvenance(`feedback:${b.commentId}`);
            if (conflict) return conflict;
            if (submissionStatus(coop, b.workId) !== 'approved')
              return err(409, 'work_not_published');
            const prevFb = (() => { try {
              return (JSON.parse(coop.serialize()).feedback || [])
                .find(([id]) => id === b.commentId); } catch (_) { return null; } })();
            if (prevFb && (prevFb[1].memberId !== b.memberId || prevFb[1].workId !== b.workId))
              return err(409, 'source_conflict');
            const bad = verify && verify.check(coop, loaded, world);
            if (bad) return bad;
            const f = coop.submitFeedback({ memberId: b.memberId, workId: b.workId,
              commentId: b.commentId, text: b.commentText || b.text || '', at });
            if (!f.ok && f.reason !== 'duplicate') return err(409, f.reason);
            if (b.approved) {
              const a = coop.approveFeedback(b.commentId, identity.id, b.reason.slice(0, 200),
                { at, recordedAt, historicalApproval: b.historicalApproval });
              if (!a.ok && a.reason !== 'not_pending') return err(409, a.reason);
              return ok({ duplicate: !f.ok, approved: a.ok });
            }
            world.assignments.feedback = world.assignments.feedback || {};
            if (!world.assignments.feedback[b.commentId])
              world.assignments.feedback[b.commentId] = REVIEWER_ID;
            return ok({ duplicate: !f.ok });
          }
          return err(400, 'kind_required');
        });
      // 月結後補登補發（Dot event23702 必修3）：歷史入會補登成功後
      // 立即冪等重核月加點（runMonthly 本身冪等、入會當月不疊加），
      // 不等下個月；重送原樣補登也可重試補發，不重複加點。
      if (b.kind === 'join' && backfillResult.status === 200
        && typeof store.runMonthly === 'function') {
        try {
          const m = await store.runMonthly(new Date(now()), identity.id);
          return ok({ ...backfillResult.body, monthlyGranted: m.granted });
        } catch (e) { return err(503, 'monthly_backfill_failed'); }
      }
      return backfillResult;
    }
    return deny(identity, `POST ${path}`, 'unknown_route');
  }

  return { handle, identityFor,
    summary: async () => { const { coop, world } = await store.readCoop(); return summary(coop, world); },
    roster: async () => { const { coop, world } = await store.readCoop(); return roster(coop, world); } };
}

// 每月 +30 排程：Asia/Taipei 每月檢查一次即可（runMonthly 冪等、跨月補跑、
// 入會當月不疊加、失敗稽核在 store 內）。啟動即跑一次補當月，之後每 6 小時檢查。
function startMonthlyScheduler(store, { intervalMs = 6 * 3600 * 1000, log = console } = {}) {
  let running = false; // max=1：同時最多一輪月結
  const tick = async () => {
    if (running) return;
    running = true;
    try { await tickInner(); } finally { running = false; }
  };
  const tickInner = async () => {
    // 每 tick 以 DB 冪等重核（Dot event23702 必修3）：月結後晚補登
    // 的會員不因 lastPeriod 被跳過；runMonthly 冪等不重複加點。
    try { await store.runMonthly(new Date(), 'scheduler'); }
    catch (e) { log.error('[AiHankAppsHub] coop monthly grant failed:', e.message); }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}

function mount(router, { getPool, secret, isAdmin, sessionIdentity, isReady = () => true,
  version, disabled, log = console, env = 'prod', createStoreImpl = null,
  scheduler = true, eagerScheduler, schedulerRetryMs = 60000, getHolder } = {}) {
  if (eagerScheduler !== undefined) scheduler = eagerScheduler;
  const api = express.Router();
  const reply = (res, status, error) => res.status(status).json({ success: false, error });
  let svcPromise = null;
  async function service() {
    if (!svcPromise) {
      svcPromise = (async () => {
        const createStore = createStoreImpl || require('./muse-coop/store').createStore;
        const pool = getPool ? getPool() : null;
        if (!pool) { const e = new Error('COOP_STORE_NOT_READY'); e.code = 'COOP_STORE_NOT_READY'; throw e; }
        const store = await createStore(pool, { env, policy: POLICY });
        if (scheduler) startMonthlyScheduler(store, { log });
        return { store, svc: createCoopAdmin949({ store, getHolder }) };
      })().catch(e => { svcPromise = null; throw e; });
    }
    return svcPromise;
  }
  // 公開總榜（#945）：只回白名單彙總列，與總表同一本帳
  api.get('/coop-leaderboard/public', async (req, res) => {
    try {
      if (!isReady()) return reply(res, 503, 'COOP_UNAVAILABLE');
      const { store } = await service();
      const { coop, world } = await store.readCoop();
      res.set({ 'Cache-Control': 'public, max-age=60' });
      return res.json({ success: true, rows: publicRows(coop, world.memberMeta) });
    } catch (e) {
      log.error('[AiHankAppsHub] coop leaderboard failed:', e.message);
      return reply(res, 503, 'COOP_UNAVAILABLE');
    }
  });
  api.use('/coop-admin', express.json({ limit: '16kb' }), async (req, res) => {
    try {
      const header = req.get('authorization');
      const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
      let actor = (match && mailbox.identify(secret, match[1], { version, disabled }))
        || (typeof sessionIdentity === 'function' ? sessionIdentity(req) : null);
      if (!actor && await isAdmin?.(req)) actor = 'hank';
      if (!roleOfActor(actor) && !isMuse(actor)) return reply(res, 401, 'Not authenticated');
      if (!isReady()) return reply(res, 503, 'COOP_UNAVAILABLE');
      const { svc } = await service();
      const identity = await svc.identityFor(actor);
      if (!identity) return reply(res, 401, 'Not authenticated');
      const path = req.path === '/' ? '/summary' : req.path;
      const out = await svc.handle({ identity, method: req.method, path, body: req.body || {}, query: req.query || {} });
      res.set(out.headers);
      return res.status(out.status).json(out.body);
    } catch (e) {
      log.error('[AiHankAppsHub] coop-admin request failed:', e.message);
      return reply(res, 503, 'COOP_UNAVAILABLE');
    }
  });
  router.use(api);
  // 月排程 DB ready 即啟動（Dot 必修5）：mount 當下就嘗試建 store＋啟排程，
  // 不等首次 HTTP 請求；DB 未 ready 失敗可重試（單一定時器、max=1）。
  let eagerTimer = null;
  let eagerStarted = false;
  const eager = async () => {
    if (eagerStarted) return;
    try {
      if (!isReady()) throw new Error('COOP_UNAVAILABLE');
      await service();
      eagerStarted = true;
    } catch (e) {
      eagerTimer = setTimeout(eager, schedulerRetryMs);
      if (eagerTimer.unref) eagerTimer.unref();
    }
  };
  if (scheduler) eager();
  return { service, stopEager: () => { if (eagerTimer) clearTimeout(eagerTimer); } };
}

module.exports = { createCoopAdmin949, leaderboardRows, publicRows, roleOfActor, REVIEW_CATEGORIES, REVIEW_MAX,
  identityOfActor, mount, startMonthlyScheduler, POLICY };
