'use strict';
// 看板 #949【Muse共好圈③實作】Hank 管理總表正式畫面後端。
// 唯一依據：qa-playbook commander/seat docs/commander/projects/muse-coop-20261224.md
// （第五節 10:51「照這張做」：中樞管理者登入、不新增憑證、與 #945 同一本 #937 流水帳）。
// 身分只認伺服器 session/passcode 注入的可信 actor；請求自帶角色一律忽略。
// 三身分最小權限沿用 #938 原型矩陣（aihankapps-coop-admin938）：
//   hank 全權；muse-11 監督唯讀＋寫差異；Mac(commander/console) 唯讀查核＋寫差異；
//   muse-1 執行（核准待審回饋、看自己相關），看不到全員總表。其他 actor 全拒絕。
// 帳本用 #937 muse-coop/points（append-only、沖銷留痕）；狀態與稽核持久化到 DB，
// 稽核只追加、無改刪路徑。回應欄位白名單、private/no-store、403 不外洩資料。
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

// 公開總榜（#945）同一彙總契約：直接用 #945 aggregatePublic（台北月份、
// 沖銷取消原回饋、入會沖銷不扣回饋賺點），不另寫算法。#945 已合併 main，
// 本檔不改 #945 彙總檔（避免 add/add 衝突）；逐會員以穩定 ID 篩該員流水呼叫
// 同一彙總，公開列不含 ID 也不會同名串帳，排序照回饋賺點/當月回饋/名稱。
function leaderboardRows(coop, memberMeta = {}, opts = {}) {
  const ledger = coop.ledger();
  const rows = Object.keys(memberMeta).map(id => {
    const displayName = memberMeta[id].displayName || id;
    const mine = ledger.filter(e => String(e && e.memberId).trim() === String(id).trim());
    const { rows: pub } = aggregatePublic([{ id, displayName }], mine,
      { ...opts, trustedSource: TRUSTED_SOURCE });
    const r = pub[0] || { balance: 0, feedbackPoints: 0, monthlyFeedbackCount: 0 };
    return {
      memberId: id, displayName, points: r.balance,
      earned: r.feedbackPoints, monthFeedback: r.monthlyFeedbackCount,
    };
  });
  return rows.sort((a, b) => b.earned - a.earned
    || b.monthFeedback - a.monthFeedback
    || a.displayName.localeCompare(b.displayName, 'zh-Hant')
    || String(a.memberId).localeCompare(String(b.memberId)));
}

function createCoopAdmin949({ coop: coopIn, memberMeta = {}, auditLog = [], diffReports = [], now = () => Date.now(), onChange = null, assignments = {}, persistChange = null } = {}) {
  let coop = coopIn;
  const appendAudit = (identity, action, result, reason) => {
    const row = Object.freeze({
      at: new Date(now()).toISOString(),
      identityId: identity && isId(identity.id) ? identity.id : null,
      role: identity && typeof identity.role === 'string' ? identity.role : null,
      action, result, reason: reason || null,
    });
    auditLog.push(row);
    if (onChange) onChange({ audit: row });
    return row;
  };
  const deny = (identity, action, reason) => {
    appendAudit(identity, action, 'denied', reason);
    return { status: 403, headers: HEADERS, body: { success: false, error: 'forbidden', reason } };
  };
  const ok = (body, status = 200) => ({ status, headers: HEADERS, body: { success: true, ...body } });

  const memberIds = () => Object.keys(memberMeta);
  function pendingFeedback() {
    const out = [];
    for (const id of memberIds()) {
      const v = coop.memberView(id);
      if (!v) continue;
      for (const f of v.pendingFeedback) if (f.status === 'pending') out.push({ ...f, memberId: id, assignedReviewerId: (assignments.feedback || {})[f.commentId] || f.reviewer || null });
    }
    return out;
  }
  function roster() {
    const board = new Map(leaderboardRows(coop, memberMeta).map(r => [r.memberId, r]));
    const rows = memberIds().map((memberId) => {
      const v = coop.memberView(memberId) || { available: 0, reserved: 0, queue: [], left: false };
      const appeals = coop.flags().filter(f => f.memberId === memberId && f.status === 'appeal_pending').length;
      const queued = v.queue.filter(q => q.status === 'queued').length;
      const needsAttention = appeals > 0 || queued > 0 || v.available < 0;
      return {
        memberId,
        displayName: memberMeta[memberId].displayName || memberId,
        memberCode: memberMeta[memberId].memberCode || memberId,
        available: v.available, reserved: v.reserved,
        earned: board.get(memberId) ? board.get(memberId).earned : 0,
        monthFeedback: board.get(memberId) ? board.get(memberId).monthFeedback : 0,
        queued, appeals, left: !!v.left, needsAttention,
        attentionReason: appeals ? '有申訴待處理' : queued ? '投稿排隊中' : v.available < 0 ? '點數異常' : null,
      };
    });
    return rows.sort((a, b) => Number(b.needsAttention) - Number(a.needsAttention));
  }
  function summary() {
    const pending = pendingFeedback();
    const rec = coop.reconcile();
    const queued = memberIds().reduce((n, id) => {
      const v = coop.memberView(id);
      return n + (v ? v.queue.filter(q => q.status === 'queued').length : 0);
    }, 0);
    const appeals = coop.flags().filter(f => f.status === 'appeal_pending').length;
    return {
      members: memberIds().length,
      // #937 待審回饋無時間戳，逾24h 須等 #953 交易層帶 at；先誠實回總數與 null。
      pendingFeedback: pending.length,
      pendingOver24h: pending.every(f => f.at)
        ? pending.filter(f => now() - new Date(f.at).getTime() > 24 * 3600 * 1000).length : null,
      queuedSubmissions: queued,
      appeals,
      reconcileOk: rec.ok,
      reconcileDiff: rec.mismatches.length,
      needsAttention: pending.length + appeals + (rec.ok ? 0 : rec.mismatches.length),
    };
  }
  const ledgerRows = () => coop.ledger().map(e => ({
    id: e.id, at: e.at, type: e.type, memberId: e.memberId,
    displayName: (memberMeta[e.memberId] || {}).displayName || e.memberId,
    memberCode: (memberMeta[e.memberId] || {}).memberCode || e.memberId,
    delta: e.delta, workId: e.workId || null, commentId: e.commentId || null,
    reviewer: e.reviewer || null, reason: e.reason || null, reverses: e.reverses || null,
  })).reverse();

  // 交易：先快照，持久化 await 成功才回成功；失敗還原記憶體狀態不發布假成功。
  async function mutate(identity, action, reason, fn, extra = {}) {
    const snapshot = coop.serialize();
    const auditLen = auditLog.length, diffLen = diffReports.length;
    const out = fn();
    if (out.status >= 400) { coop = createCoop(snapshot); return out; }
    appendAudit(identity, action, 'allowed', reason);
    try {
      if (persistChange) await persistChange({ state: true, audit: auditLog[auditLog.length - 1], ...extra, coop });
      else if (onChange) onChange({ state: true, ...extra });
    } catch (e) {
      coop = createCoop(snapshot);
      auditLog.length = auditLen; diffReports.length = diffLen;
      return { status: 503, headers: HEADERS, body: { success: false, error: 'persist_failed' } };
    }
    return out;
  }

  async function handle({ identity, method, path, body } = {}) {
    // 請求自帶角色不信任、不讀取
    const seg = String(path || '').split('/').filter(Boolean);
    if (method !== 'GET' && method !== 'POST') return deny(identity, `${method} ${path}`, 'no_mutation_route');
    const can = (action, resource) => authorize(identity, action, resource).ok;

    if (method === 'GET' && path === '/summary') {
      if (!can('view_roster')) return deny(identity, 'view_roster', 'forbidden');
      return ok({ summary: summary(), role: identity.role });
    }
    if (method === 'GET' && path === '/roster') {
      if (!can('view_roster')) return deny(identity, 'view_roster', 'forbidden');
      // 監督者只看授權查核資料：欄位白名單（無聯絡方式等個資）
      return ok({ members: roster() });
    }
    if (method === 'GET' && path === '/ledger') {
      if (!can('view_ledger', { ledgerEntry: { reviewerId: identity && identity.id } })) return deny(identity, 'view_ledger', 'forbidden');
      let rows = ledgerRows();
      if (identity.role === ROLES.REVIEWER) rows = rows.filter(r => r.reviewer === identity.id);
      return ok({ ledger: rows });
    }
    if (method === 'GET' && seg[0] === 'members' && seg[1]) {
      if (!can('view_roster')) return deny(identity, 'view_roster', 'forbidden');
      const v = coop.memberView(seg[1]);
      if (!v) return { status: 404, headers: HEADERS, body: { success: false, error: 'not_found' } };
      const row = roster().find(r => r.memberId === seg[1]);
      return ok({ member: { ...row, queue: v.queue, pendingFeedback: v.pendingFeedback,
        entries: ledgerRows().filter(e => e.memberId === seg[1]) } });
    }
    if (method === 'GET' && path === '/pending') {
      // 依伺服器實際指派逐筆過濾：執行者只看指派給自己的待審與申訴。
      const mine = identity.role === ROLES.REVIEWER;
      let pending = pendingFeedback();
      let appeals = coop.flags().filter(f => f.status === 'appeal_pending')
        .map(f => ({ id: f.id, memberId: f.memberId, kind: f.kind, status: f.status,
          assignedReviewerId: (assignments.appeals || {})[f.id] || f.reviewer || null }));
      if (mine) {
        pending = pending.filter(f => f.assignedReviewerId === identity.id);
        appeals = appeals.filter(f => f.assignedReviewerId === identity.id);
      } else if (!can('view_appeals', { appeal: { reviewerId: identity && identity.id } })) {
        return deny(identity, 'view_appeals', 'forbidden');
      }
      return ok({ pending, appeals });
    }
    if (method === 'POST' && seg[0] === 'feedback' && seg[2] === 'approve') {
      // 伺服器查原始待審回饋確認狀態；指派檢查以待審清單為準
      const task = pendingFeedback().find(f => f.commentId === seg[1]);
      const assigned = task && (task.assignedReviewerId || (identity.role === ROLES.HANK ? identity.id : null));
      const r = authorize(identity, 'approve', { task: task && { assignedReviewerId: assigned, status: 'pending' } });
      if (!r.ok) return deny(identity, 'approve', r.reason);
      return mutate(identity, 'approve', seg[1], () => {
        const res = coop.approveFeedback(seg[1], identity.id);
        if (!res.ok) return { status: 409, headers: HEADERS, body: { success: false, error: res.reason } };
        return ok({});
      });
    }
    if (method === 'POST' && seg[0] === 'ledger' && seg[2] === 'reverse') {
      if (!can('adjust_points', { task: { assignedReviewerId: identity && identity.id, status: 'approved' } })
        || identity.role !== ROLES.HANK) return deny(identity, 'adjust_points', 'forbidden');
      const reason = body && typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : null;
      if (!reason) return { status: 400, headers: HEADERS, body: { success: false, error: 'reason_required' } };
      return mutate(identity, 'adjust_points', `ledger:${seg[1]}`, () => {
        try {
          const row = coop.reverse(Number(seg[1]), reason, identity.id);
          return ok({ entry: { id: row.id, type: row.type, delta: row.delta } });
        } catch (e) {
          return { status: 409, headers: HEADERS, body: { success: false, error: String(e.message || e) } };
        }
      });
    }
    if (method === 'POST' && path === '/diff-reports') {
      if (!can('write_audit_diff')) return deny(identity, 'write_audit_diff', 'forbidden');
      const note = body && typeof body.note === 'string' ? body.note.slice(0, 1000) : '';
      const ledgerId = body && isId(body.ledgerId) ? body.ledgerId : null;
      const row = Object.freeze({ at: new Date(now()).toISOString(), by: identity.id, ledgerId, note });
      return mutate(identity, 'write_audit_diff', ledgerId, () => {
        diffReports.push(row);
        return ok({}, 201);
      }, { diff: row });
    }
    return deny(identity, `${method} ${path}`, 'unknown_route'); // 預設拒絕（含 /export、/roles）
  }

  return { handle, get coop() { return coop; }, getAuditLog: () => auditLog.slice(), getDiffReports: () => diffReports.slice(), summary, roster };
}

// ---- 正式掛載：同一本帳 = #953 muse-coop/store（muse_coop_state/entries/audit，
// env 隔離正式/測試）。#953 未合併前 store 不存在 → 503，不自建另一本帳。
// 差異回報持久化到 muse_coop_diff（env 欄位、只追加）；狀態+稽核+差異同交易：
// persistChange 先寫差異/稽核附加表，再 store.persist 交易提交，失敗往上拋，
// handle 回 503 並還原記憶體，不發布假成功。
const DIFF_SCHEMA = `CREATE TABLE IF NOT EXISTS muse_coop_diff (
  id BIGSERIAL PRIMARY KEY, env TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now(),
  by_actor TEXT NOT NULL, ledger_id TEXT, note TEXT NOT NULL)`;

function mount(router, { getPool, secret, isAdmin, sessionIdentity, isReady = () => true,
  version, disabled, log = console, env = 'prod', memberMeta = {}, assignments = {},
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
          catch (e) { const err = new Error('COOP_STORE_NOT_READY'); err.code = 'COOP_STORE_NOT_READY'; throw err; }
        }
        const pool = getPool();
        await pool.query(DIFF_SCHEMA);
        const store = await createStore(pool, { env });
        const auditLog = [], diffReports = [];
        const svc = createCoopAdmin949({ coop: store.coop, memberMeta, auditLog, diffReports, assignments,
          persistChange: async (chg) => {
            const client = await pool.connect();
            try {
              await client.query('BEGIN');
              if (chg.diff) await client.query(
                'INSERT INTO muse_coop_diff(env,by_actor,ledger_id,note) VALUES($1,$2,$3,$4)',
                [env, chg.diff.by, chg.diff.ledgerId, chg.diff.note]);
              if (chg.audit) await client.query(
                'INSERT INTO muse_coop_audit(env,action,actor,reason,source_id) VALUES($1,$2,$3,$4,$5)',
                [env, chg.audit.action, chg.audit.identityId, chg.audit.reason, null]);
              await client.query('COMMIT');
            } catch (e) {
              try { await client.query('ROLLBACK'); } catch (_) {}
              throw e;
            } finally { client.release(); }
            // 帳本狀態交易提交（#953 store：advisory lock+version+entries+audit 同交易）
            await store.persist(chg.audit ? chg.audit.identityId : 'system',
              chg.audit ? chg.audit.action : 'mutate', chg.audit ? chg.audit.reason : null, null);
          } });
        return svc;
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
