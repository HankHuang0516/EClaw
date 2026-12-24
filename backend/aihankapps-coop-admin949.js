'use strict';
// 看板 #949【Muse共好圈③實作】Hank 管理總表正式畫面後端。
// 唯一依據：qa-playbook commander/seat docs/commander/projects/muse-coop-20261224.md
// （第五節 10:51「照這張做」：中樞管理者登入、不新增憑證、與 #945 同一本 #937 流水帳）。
// 身分只認伺服器 session/passcode 注入的可信 actor；請求自帶角色一律忽略。
// 三身分最小權限沿用 #938 原型矩陣（aihankapps-coop-admin938）：
//   hank 全權；muse-11 監督唯讀＋寫差異；Mac(commander/console) 唯讀查核＋寫差異；
//   muse-1 執行（核准待審回饋、看自己相關），看不到全員總表。其他 actor 全拒絕。
// 交易介面（Dot event20060 五項必修）：狀態/流水/稽核/差異同一原子交易——
//   變更先套在候選世界（committed 快照的複本），store.commit 一次提交
//   {state, audit, diff}，成功才發布為 committed；失敗候選整包丟棄，
//   不留成功稽核、不重複稽核、HTTP 503。拒絕（403）稽核同樣走 commit
//   可靠持久化。讀取只讀 committed 快照，COMMIT 等待/失敗不發布候選狀態。
//   每次操作前向 store.load() 取已提交最新世界（不捕捉舊 store.coop 快取），
//   store.persist 重建 coop 物件也不遺失下一次 mutation。
// 正式 mount 從同一持久帳本載入 memberMeta/assignments（store.load 世界），
// 與 #945 同一彙總契約完整世界逐會員對帳（aggregatePublic 全員全流水）。
// 邊界：不建社團/不加入/不收費/不註冊金流/不對外發文/不新增憑證；測試假資料。

const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const { authorize, ROLES } = require('./aihankapps-coop-admin938');
const { createCoop } = require('./muse-coop/points');
const { aggregatePublic, TRUSTED_SOURCE } = require('./aihankapps-coop-leaderboard945');

const HEADERS = Object.freeze({ 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json' });
const isId = (v) => typeof v === 'string' && v.length > 0;

function roleOfActor(actor) {
  if (!isId(actor)) return null;
  if (actor === 'hank') return ROLES.HANK;
  if (actor === 'muse-11') return ROLES.SUPERVISOR;
  if (actor === 'commander' || actor === 'console') return ROLES.MAC_READONLY;
  if (actor === 'muse-1') return ROLES.REVIEWER;
  return null;
}
const identityOfActor = (actor) => {
  const role = roleOfActor(actor);
  return role ? { id: actor, role } : null;
};

// 公開總榜（#945）同一彙總契約：直接用 #945 aggregateInternal（台北月份、
// 沖銷取消原回饋、入會沖銷不扣回饋賺點），完整世界一次彙總，不另寫算法。
function leaderboardRows(coop, memberMeta = {}, opts = {}) {
  // 完整世界一次彙總（全員＋全流水），不用逐人分開跑；aggregatePublic
  // 公開列不含穩定 ID，內部以 displayName 欄位帶穩定 ID 對映回會員
  // （僅本函式內部使用、不對外發布），同名會員不串帳。
  const members = memberIdsOf(coop, memberMeta).map(id => ({ id, displayName: id }));
  const { rows } = aggregatePublic(members, coop.ledger(), { ...opts, trustedSource: TRUSTED_SOURCE });
  return rows.map(r => ({
    memberId: r.displayName,
    displayName: (memberMeta[r.displayName] || {}).displayName || r.displayName,
    points: r.balance,
    earned: r.feedbackPoints, monthFeedback: r.monthlyFeedbackCount,
  }));
}

// 會員名單以持久帳本為準：memberMeta ∪ 帳本 members ∪ 流水 memberId，
// mount 未傳 memberMeta 時總表也不會空（Dot 必修4）。
function memberIdsOf(coop, memberMeta = {}) {
  const ids = new Set(Object.keys(memberMeta || {}));
  try {
    const s = JSON.parse(coop.serialize());
    for (const [id] of s.members || []) if (isId(id)) ids.add(id);
  } catch (_) { /* serialize 不可用時退回 meta/流水 */ }
  for (const e of coop.ledger()) if (isId(e.memberId)) ids.add(e.memberId);
  return [...ids];
}

function worldFrom({ coop, state, memberMeta = {}, assignments = {}, auditLog = [], diffReports = [], audit, diffs, version = null }) {
  return {
    coop: coop || createCoop(state || undefined),
    memberMeta: memberMeta || {},
    assignments: assignments || {},
    auditLog: (auditLog.length ? auditLog : audit || []).slice(),
    diffReports: (diffReports.length ? diffReports : diffs || []).slice(),
    version,
  };
}
function cloneWorld(w) {
  return {
    coop: createCoop(w.coop.serialize()),
    memberMeta: JSON.parse(JSON.stringify(w.memberMeta || {})),
    assignments: JSON.parse(JSON.stringify(w.assignments || {})),
    auditLog: w.auditLog.slice(),
    diffReports: w.diffReports.slice(),
    version: w.version,
  };
}

function createCoopAdmin949(opts = {}) {
  const { store = null, now = () => Date.now(), onChange = null, persistChange = null } = opts;
  // committed = 已提交快照，讀取唯一來源；候選世界 commit 成功才取代它。
  let committed = worldFrom(opts);
  let queue = Promise.resolve(); // mutation 序列化，避免並發候選互蓋
  const enqueue = (fn) => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };

  // 每次操作取已提交最新世界：store.load() 為正式交易介面；
  // 無 load 時若 store.coop 已被 persist 重建（物件不同）且無進行中交易，採用之。
  async function refresh() {
    if (store && typeof store.load === 'function') {
      const w = await store.load();
      if (w) committed = worldFrom({ ...w, memberMeta: w.memberMeta || store.memberMeta || committed.memberMeta,
        assignments: w.assignments || store.assignments || committed.assignments });
    } else if (store && store.coop && store.coop !== committed.coop) {
      committed = worldFrom({ coop: store.coop,
        memberMeta: store.memberMeta || committed.memberMeta,
        assignments: store.assignments || committed.assignments,
        auditLog: committed.auditLog, diffReports: committed.diffReports, version: committed.version });
    }
    return committed;
  }

  // 原子提交：state+audit+diff 一次交給 store；失敗往上拋、候選不發布。
  async function commit(candidate, auditRow, diffRow) {
    const payload = {
      state: candidate.coop.serialize(),
      memberMeta: candidate.memberMeta,
      assignments: candidate.assignments,
      audit: auditRow || null,
      diff: diffRow || null,
      expectedVersion: committed.version,
      coop: candidate.coop,
    };
    if (store && typeof store.commit === 'function') {
      const r = await store.commit(payload);
      if (r && r.version != null) candidate.version = r.version;
      // persist 可能重建 store.coop：以 store 最新已提交物件為準
      if (store.coop && store.coop !== candidate.coop) candidate.coop = store.coop;
      if (store.memberMeta) candidate.memberMeta = store.memberMeta;
      if (store.assignments) candidate.assignments = store.assignments;
    } else if (store && typeof store.persist === 'function') {
      const prevCoop = store.coop;
      store.coop = candidate.coop;
      try {
        await store.persist(auditRow ? auditRow.identityId : 'system',
          auditRow ? auditRow.action : 'mutate', auditRow ? auditRow.reason : null, null, payload);
      } catch (e) { store.coop = prevCoop; throw e; }
      if (store.coop && store.coop !== candidate.coop) candidate.coop = store.coop;
    } else if (persistChange) {
      await persistChange({ state: true, audit: auditRow, diff: diffRow, coop: candidate.coop, world: candidate });
    }
    committed = candidate; // 成功才發布
    if (onChange) onChange({ state: true, audit: auditRow, diff: diffRow });
  }

  const auditRowOf = (identity, action, result, reason) => Object.freeze({
    at: new Date(now()).toISOString(),
    identityId: identity && isId(identity.id) ? identity.id : null,
    role: identity && typeof identity.role === 'string' ? identity.role : null,
    action, result, reason: reason || null,
  });
  const ok = (body, status = 200) => ({ status, headers: HEADERS, body: { success: true, ...body } });
  const err = (status, error) => ({ status, headers: HEADERS, body: { success: false, error } });

  // 拒絕稽核可靠持久化（Dot 必修2）：稽核列與狀態同交易提交；
  // 提交失敗回 503 不假裝已留痕，仍不外洩資料。
  function deny(identity, action, reason) {
    return enqueue(async () => {
      await refresh();
      const candidate = cloneWorld(committed);
      const row = auditRowOf(identity, action, 'denied', reason);
      candidate.auditLog.push(row);
      try { await commit(candidate, row, null); }
      catch (e) { return err(503, 'audit_persist_failed'); }
      return { status: 403, headers: HEADERS, body: { success: false, error: 'forbidden', reason } };
    });
  }

  // ---- 以下讀取全用 committed 快照（Dot 必修5）----
  const memberIds = (w) => memberIdsOf(w.coop, w.memberMeta);
  function pendingFeedback(w) {
    const out = [];
    for (const id of memberIds(w)) {
      const v = w.coop.memberView(id);
      if (!v) continue;
      for (const f of v.pendingFeedback) if (f.status === 'pending') {
        out.push({ ...f, memberId: id,
          assignedReviewerId: ((w.assignments || {}).feedback || {})[f.commentId] || f.reviewer || null });
      }
    }
    return out;
  }
  function roster(w = committed) {
    const board = new Map(leaderboardRows(w.coop, w.memberMeta).map(r => [r.memberId, r]));
    const rows = memberIds(w).map((memberId) => {
      const v = w.coop.memberView(memberId) || { available: 0, reserved: 0, queue: [], left: false };
      const appeals = w.coop.flags().filter(f => f.memberId === memberId && f.status === 'appeal_pending').length;
      const queued = v.queue.filter(q => q.status === 'queued').length;
      const needsAttention = appeals > 0 || queued > 0 || v.available < 0;
      const meta = w.memberMeta[memberId] || {};
      return {
        memberId,
        displayName: meta.displayName || memberId,
        memberCode: meta.memberCode || memberId,
        available: v.available, reserved: v.reserved,
        earned: board.get(memberId) ? board.get(memberId).earned : 0,
        monthFeedback: board.get(memberId) ? board.get(memberId).monthFeedback : 0,
        queued, appeals, left: !!v.left, needsAttention,
        attentionReason: appeals ? '有申訴待處理' : queued ? '投稿排隊中' : v.available < 0 ? '點數異常' : null,
      };
    });
    return rows.sort((a, b) => Number(b.needsAttention) - Number(a.needsAttention));
  }
  function summary(w = committed) {
    const pending = pendingFeedback(w);
    const rec = w.coop.reconcile();
    // 與 #945 完整世界逐會員對帳：總榜 balance 必須等於帳本 available+reserved
    const board = leaderboardRows(w.coop, w.memberMeta);
    const boardDiff = board.filter(r => {
      const b = w.coop.balance(r.memberId);
      return r.points !== b.available + b.reserved;
    }).length;
    const queued = memberIds(w).reduce((n, id) => {
      const v = w.coop.memberView(id);
      return n + (v ? v.queue.filter(q => q.status === 'queued').length : 0);
    }, 0);
    const appeals = w.coop.flags().filter(f => f.status === 'appeal_pending').length;
    const diff = rec.mismatches.length + boardDiff;
    return {
      members: memberIds(w).length,
      pendingFeedback: pending.length,
      pendingOver24h: pending.every(f => f.at)
        ? pending.filter(f => now() - new Date(f.at).getTime() > 24 * 3600 * 1000).length : null,
      queuedSubmissions: queued,
      appeals,
      reconcileOk: rec.ok && boardDiff === 0,
      reconcileDiff: diff,
      needsAttention: pending.length + appeals + diff,
    };
  }
  const ledgerRows = (w) => w.coop.ledger().map(e => ({
    id: e.id, at: e.at, type: e.type, memberId: e.memberId,
    displayName: (w.memberMeta[e.memberId] || {}).displayName || e.memberId,
    memberCode: (w.memberMeta[e.memberId] || {}).memberCode || e.memberId,
    delta: e.delta, workId: e.workId || null, commentId: e.commentId || null,
    reviewer: e.reviewer || null, reason: e.reason || null, reverses: e.reverses || null,
  })).reverse();

  // 交易：候選世界套用變更＋稽核列，一次 commit；失敗整包丟棄回 503。
  function mutate(identity, action, reason, fn) {
    return enqueue(async () => {
      await refresh();
      const candidate = cloneWorld(committed);
      const out = fn(candidate);
      if (out.status >= 400) return out; // 業務拒絕不提交候選
      const row = auditRowOf(identity, action, 'allowed', reason);
      candidate.auditLog.push(row);
      try { await commit(candidate, row, out.diffRow || null); }
      catch (e) { return err(503, 'persist_failed'); }
      const { diffRow, ...rest } = out;
      return rest;
    });
  }

  async function handle({ identity, method, path, body } = {}) {
    const seg = String(path || '').split('/').filter(Boolean);
    if (method !== 'GET' && method !== 'POST') return deny(identity, `${method} ${path}`, 'no_mutation_route');
    const can = (action, resource) => authorize(identity, action, resource).ok;
    // 讀取前取已提交最新世界；進行中交易未 commit 前 refresh 仍是舊快照
    if (method === 'GET') await refresh().catch(() => committed);
    const w = committed;

    if (method === 'GET' && path === '/summary') {
      if (!can('view_roster')) return deny(identity, 'view_roster', 'forbidden');
      return ok({ summary: summary(w), role: identity.role });
    }
    if (method === 'GET' && path === '/roster') {
      if (!can('view_roster')) return deny(identity, 'view_roster', 'forbidden');
      return ok({ members: roster(w) });
    }
    if (method === 'GET' && path === '/ledger') {
      if (!can('view_ledger', { ledgerEntry: { reviewerId: identity && identity.id } })) return deny(identity, 'view_ledger', 'forbidden');
      let rows = ledgerRows(w);
      if (identity.role === ROLES.REVIEWER) rows = rows.filter(r => r.reviewer === identity.id);
      return ok({ ledger: rows });
    }
    if (method === 'GET' && seg[0] === 'members' && seg[1]) {
      if (!can('view_roster')) return deny(identity, 'view_roster', 'forbidden');
      const v = w.coop.memberView(seg[1]);
      if (!v) return err(404, 'not_found');
      const row = roster(w).find(r => r.memberId === seg[1]);
      return ok({ member: { ...row, queue: v.queue, pendingFeedback: v.pendingFeedback,
        entries: ledgerRows(w).filter(e => e.memberId === seg[1]) } });
    }
    if (method === 'GET' && path === '/pending') {
      const mine = identity && identity.role === ROLES.REVIEWER;
      let pending = pendingFeedback(w);
      let appeals = w.coop.flags().filter(f => f.status === 'appeal_pending')
        .map(f => ({ id: f.id, memberId: f.memberId, kind: f.kind, status: f.status,
          assignedReviewerId: ((w.assignments || {}).appeals || {})[f.id] || f.reviewer || null }));
      if (mine) {
        pending = pending.filter(f => f.assignedReviewerId === identity.id);
        appeals = appeals.filter(f => f.assignedReviewerId === identity.id);
      } else if (!can('view_appeals', { appeal: { reviewerId: identity && identity.id } })) {
        return deny(identity, 'view_appeals', 'forbidden');
      }
      return ok({ pending, appeals });
    }
    if (method === 'POST' && seg[0] === 'feedback' && seg[2] === 'approve') {
      await refresh().catch(() => committed);
      const task = pendingFeedback(committed).find(f => f.commentId === seg[1]);
      const assigned = task && (task.assignedReviewerId || (identity && identity.role === ROLES.HANK ? identity.id : null));
      const r = authorize(identity, 'approve', { task: task && { assignedReviewerId: assigned, status: 'pending' } });
      if (!r.ok) return deny(identity, 'approve', r.reason);
      return mutate(identity, 'approve', seg[1], (candidate) => {
        const res = candidate.coop.approveFeedback(seg[1], identity.id);
        if (!res.ok) return err(409, res.reason);
        return ok({});
      });
    }
    if (method === 'POST' && seg[0] === 'ledger' && seg[2] === 'reverse') {
      if (!can('adjust_points', { task: { assignedReviewerId: identity && identity.id, status: 'approved' } })
        || !identity || identity.role !== ROLES.HANK) return deny(identity, 'adjust_points', 'forbidden');
      const reason = body && typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : null;
      if (!reason) return err(400, 'reason_required');
      return mutate(identity, 'adjust_points', `ledger:${seg[1]}`, (candidate) => {
        try {
          const row = candidate.coop.reverse(Number(seg[1]), reason, identity.id);
          return ok({ entry: { id: row.id, type: row.type, delta: row.delta } });
        } catch (e) { return err(409, String(e.message || e)); }
      });
    }
    if (method === 'POST' && path === '/diff-reports') {
      if (!can('write_audit_diff')) return deny(identity, 'write_audit_diff', 'forbidden');
      const note = body && typeof body.note === 'string' ? body.note.slice(0, 1000) : '';
      const ledgerId = body && isId(body.ledgerId) ? body.ledgerId : null;
      const row = Object.freeze({ at: new Date(now()).toISOString(), by: identity.id, ledgerId, note });
      return mutate(identity, 'write_audit_diff', ledgerId, (candidate) => {
        candidate.diffReports.push(row);
        return { ...ok({}, 201), diffRow: row };
      });
    }
    return deny(identity, `${method} ${path}`, 'unknown_route'); // 預設拒絕（含 /export、/roles）
  }

  return { handle, refresh,
    get coop() { return committed.coop; },
    getAuditLog: () => committed.auditLog.slice(),
    getDiffReports: () => committed.diffReports.slice(),
    summary: () => summary(committed), roster: () => roster(committed) };
}

// ---- 正式掛載：同一本帳 = #953 muse-coop/store 正式交易介面
// （load() 取已提交世界 {state,memberMeta,assignments,audit,diffs,version}、
// commit({state,audit,diff,expectedVersion}) 單一 DB 交易原子提交）。
// #953 未合併前 store 不存在 → 503，不自建另一本帳、不先寫稽核再寫狀態。
function mount(router, { getPool, secret, isAdmin, sessionIdentity, isReady = () => true,
  version, disabled, log = console, env = 'prod', memberMeta = null, assignments = null,
  createStoreImpl = null } = {}) {
  const api = express.Router();
  const reply = (res, status, error) => res.status(status).json({ success: false, error });
  let svcPromise = null;
  async function service() {
    if (!svcPromise) {
      svcPromise = (async () => {
        let createStore = createStoreImpl;
        if (!createStore) {
          try { createStore = require('./muse-coop/store').createStore; }
          catch (e) { const err2 = new Error('COOP_STORE_NOT_READY'); err2.code = 'COOP_STORE_NOT_READY'; throw err2; }
        }
        const pool = getPool ? getPool() : null;
        const store = await createStore(pool, { env });
        if (!store || (typeof store.load !== 'function' && !store.coop)
          || (typeof store.commit !== 'function' && typeof store.persist !== 'function')) {
          const err2 = new Error('COOP_STORE_NOT_READY'); err2.code = 'COOP_STORE_NOT_READY'; throw err2;
        }
        // 正式 mount 載入同一持久帳本的 memberMeta/assignments（Dot 必修4）：
        // 以 store 世界為準，mount 參數僅作覆寫/後備，不預設空物件蓋掉帳本。
        const world = typeof store.load === 'function' ? await store.load() : null;
        return createCoopAdmin949({ store,
          coop: world ? undefined : store.coop,
          state: world ? world.state : undefined,
          memberMeta: memberMeta || (world && world.memberMeta) || store.memberMeta || {},
          assignments: assignments || (world && world.assignments) || store.assignments || {},
          auditLog: (world && (world.auditLog || world.audit)) || [],
          diffReports: (world && (world.diffReports || world.diffs)) || [],
          version: world ? world.version : null });
      })().catch(e => { svcPromise = null; throw e; });
    }
    return svcPromise;
  }
  api.use('/coop-admin', express.json({ limit: '16kb' }), async (req, res) => {
    try {
      const header = req.get('authorization');
      const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
      let actor = (match && mailbox.identify(secret, match[1], { version, disabled }))
        || (typeof sessionIdentity === 'function' ? sessionIdentity(req) : null);
      if (!actor && await isAdmin?.(req)) actor = 'hank';
      const identity = identityOfActor(actor);
      if (!identity) return reply(res, 401, 'Not authenticated');
      if (!isReady()) return reply(res, 503, 'COOP_UNAVAILABLE');
      const svc = await service();
      const path = req.path === '/' ? '/summary' : req.path;
      const out = await svc.handle({ identity, method: req.method, path, body: req.body || {} });
      res.set(out.headers);
      return res.status(out.status).json(out.body);
    } catch (e) {
      if (e && e.code === 'COOP_STORE_NOT_READY') return reply(res, 503, 'COOP_STORE_NOT_READY');
      log.error('[AiHankAppsHub] coop-admin request failed:', e.message);
      return reply(res, 503, 'COOP_UNAVAILABLE');
    }
  });
  router.use(api);
}

module.exports = { createCoopAdmin949, leaderboardRows, roleOfActor, identityOfActor, mount };
