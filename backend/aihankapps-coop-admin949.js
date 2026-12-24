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

// 公開總榜（#945）同一本帳的彙總：全員上榜、排名看回饋賺到的點數。
function leaderboardRows(coop, memberMeta = {}) {
  const earned = new Map(), monthCount = new Map();
  const month = new Date().toISOString().slice(0, 7);
  for (const e of coop.ledger()) {
    if (e.type === 'feedback') {
      earned.set(e.memberId, (earned.get(e.memberId) || 0) + e.delta);
      if (String(e.at || '').slice(0, 7) === month) monthCount.set(e.memberId, (monthCount.get(e.memberId) || 0) + 1);
    }
    if (e.type === 'reversal' && e.delta < 0) earned.set(e.memberId, (earned.get(e.memberId) || 0) + e.delta);
  }
  return Object.keys(memberMeta).map((memberId) => {
    const b = coop.balance(memberId);
    return {
      memberId,
      displayName: memberMeta[memberId].displayName || memberId,
      points: b.available + b.reserved,
      earned: earned.get(memberId) || 0,
      monthFeedback: monthCount.get(memberId) || 0,
    };
  }).sort((a, b) => b.earned - a.earned || b.points - a.points);
}

function createCoopAdmin949({ coop, memberMeta = {}, auditLog = [], diffReports = [], now = () => Date.now(), onChange = null } = {}) {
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
      for (const f of v.pendingFeedback) if (f.status === 'pending') out.push({ ...f, memberId: id });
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
      pendingFeedback: pending.length,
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

  function handle({ identity, method, path, body } = {}) {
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
      if (!can('view_appeals', { appeal: { reviewerId: identity && identity.id } })) return deny(identity, 'view_appeals', 'forbidden');
      return ok({ pending: pendingFeedback(), appeals: coop.flags().filter(f => f.status === 'appeal_pending')
        .map(f => ({ id: f.id, memberId: f.memberId, kind: f.kind, status: f.status })) });
    }
    if (method === 'POST' && seg[0] === 'feedback' && seg[2] === 'approve') {
      // 伺服器查原始待審回饋確認狀態；指派檢查以待審清單為準
      const task = pendingFeedback().find(f => f.commentId === seg[1]);
      const r = authorize(identity, 'approve', { task: task && { assignedReviewerId: 'muse-1', status: 'pending' } });
      if (!r.ok) return deny(identity, 'approve', r.reason);
      const res = coop.approveFeedback(seg[1], identity.id);
      if (!res.ok) return { status: 409, headers: HEADERS, body: { success: false, error: res.reason } };
      appendAudit(identity, 'approve', 'allowed', seg[1]);
      if (onChange) onChange({ state: true });
      return ok({});
    }
    if (method === 'POST' && seg[0] === 'ledger' && seg[2] === 'reverse') {
      if (!can('adjust_points', { task: { assignedReviewerId: identity && identity.id, status: 'approved' } })
        || identity.role !== ROLES.HANK) return deny(identity, 'adjust_points', 'forbidden');
      const reason = body && typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : null;
      if (!reason) return { status: 400, headers: HEADERS, body: { success: false, error: 'reason_required' } };
      try {
        const row = coop.reverse(Number(seg[1]), reason, identity.id);
        appendAudit(identity, 'adjust_points', 'allowed', `ledger:${seg[1]}`);
        if (onChange) onChange({ state: true });
        return ok({ entry: { id: row.id, type: row.type, delta: row.delta } });
      } catch (e) {
        return { status: 409, headers: HEADERS, body: { success: false, error: String(e.message || e) } };
      }
    }
    if (method === 'POST' && path === '/diff-reports') {
      if (!can('write_audit_diff')) return deny(identity, 'write_audit_diff', 'forbidden');
      const note = body && typeof body.note === 'string' ? body.note.slice(0, 1000) : '';
      const ledgerId = body && isId(body.ledgerId) ? body.ledgerId : null;
      const row = Object.freeze({ at: new Date(now()).toISOString(), by: identity.id, ledgerId, note });
      diffReports.push(row);
      appendAudit(identity, 'write_audit_diff', 'allowed', ledgerId);
      if (onChange) onChange({ diff: row });
      return ok({}, 201);
    }
    return deny(identity, `${method} ${path}`, 'unknown_route'); // 預設拒絕（含 /export、/roles）
  }

  return { handle, getAuditLog: () => auditLog.slice(), getDiffReports: () => diffReports.slice(), summary, roster };
}

// ---- 正式掛載：DB 持久化（狀態單列＋稽核追加表＋會員顯示資料） ----
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS aihankapps_coop_state (
     id INT PRIMARY KEY, state TEXT, member_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
  `CREATE TABLE IF NOT EXISTS aihankapps_coop_audit (
     seq BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     identity_id TEXT, role TEXT, action TEXT NOT NULL, result TEXT NOT NULL, reason TEXT)`,
];
let prepared = null;
function prepare(pool) {
  if (!prepared) {
    prepared = (async () => { for (const sql of SCHEMA) await pool.query(sql); })()
      .catch(e => { prepared = null; throw e; });
  }
  return prepared;
}

function mount(router, { getPool, secret, isAdmin, sessionIdentity, isReady = () => true,
  version, disabled, log = console } = {}) {
  const api = express.Router();
  const reply = (res, status, error) => res.status(status).json({ success: false, error });
  let svcPromise = null;
  async function service() {
    if (!svcPromise) {
      svcPromise = (async () => {
        const pool = getPool();
        await prepare(pool);
        const { rows } = await pool.query('SELECT state, member_meta FROM aihankapps_coop_state WHERE id = 1');
        const coop = createCoop(rows.length && rows[0].state ? rows[0].state : undefined);
        const memberMeta = rows.length ? (rows[0].member_meta || {}) : {};
        const auditLog = [], diffReports = [];
        const saveState = async () => {
          await pool.query(
            `INSERT INTO aihankapps_coop_state (id, state, member_meta, updated_at) VALUES (1, $1, $2::jsonb, NOW())
             ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, member_meta = EXCLUDED.member_meta, updated_at = NOW()`,
            [coop.serialize(), JSON.stringify(memberMeta)]);
        };
        const svc = createCoopAdmin949({ coop, memberMeta, auditLog, diffReports, onChange: (chg) => {
          // 稽核持久化（只追加）；帳本狀態變更同步存回。失敗只記 log，不擋回應。
          const jobs = [];
          if (chg.audit) jobs.push(pool.query(
            'INSERT INTO aihankapps_coop_audit (identity_id, role, action, result, reason) VALUES ($1,$2,$3,$4,$5)',
            [chg.audit.identityId, chg.audit.role, chg.audit.action, chg.audit.result, chg.audit.reason]));
          if (chg.state) jobs.push(saveState());
          Promise.all(jobs).catch(e => log.error('[AiHankAppsHub] coop persist failed:', e.message));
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
      if (!actor && await isAdmin?.(req)) actor = 'hank'; // 中樞原本的管理者登入
      const identity = identityOfActor(actor);
      if (!identity) return reply(res, 401, 'Not authenticated'); // 未登入/無權身分先擋，不碰 DB
      if (!isReady()) return reply(res, 503, 'COOP_UNAVAILABLE');
      const svc = await service();
      const path = req.path === '/' ? '/summary' : req.path;
      const out = svc.handle({ identity, method: req.method, path, body: req.body || {} });
      res.set(out.headers);
      return res.status(out.status).json(out.body);
    } catch (e) {
      log.error('[AiHankAppsHub] coop-admin request failed:', e.message);
      return reply(res, 503, 'COOP_UNAVAILABLE');
    }
  });
  router.use(api);
}

module.exports = { createCoopAdmin949, leaderboardRows, roleOfActor, identityOfActor, mount };
