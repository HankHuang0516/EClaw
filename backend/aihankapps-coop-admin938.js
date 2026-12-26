'use strict';
// 看板 #938【Muse社團③】身分最小權限後端強制驗權原型（設計先行，未掛載正式 API）。
// 唯一依據：qa-playbook commander/seat docs/commander/projects/muse-coop-20261224.md
// Dot 不通過必修1-3：
//  1) 身分只認伺服器 session 注入的可信身分 {id, role}；請求自帶角色/審核者/擁有者不信任。
//  2) 核准/流水/申訴以伺服器查得的原始任務/筆目/申訴確認指派、狀態與物件範圍；
//     識別欄位必須是非空字串，布林/數字等非法型別一律拒絕。
//  3) 拒絕寫入追加式稽核帳（無改刪路徑）；差異回報獨立追加、不可改帳/改證據；
//     回應欄位最小化、Cache-Control private/no-store，403 不外洩資料。
// 無真實會員資料、無憑證、無登入實作（G 登入技術待定，不接第三方登入、不新增憑證）。

const ROLES = Object.freeze({ HANK: 'hank', REVIEWER: 'reviewer', MAC_READONLY: 'mac_readonly', SUPERVISOR: 'supervisor', AUDITOR: 'auditor' });

const ACTIONS = Object.freeze([
  'view_roster',
  'view_ledger',
  'view_appeals',
  'approve',
  'return_review_result', // Hank 退回審核結果
  'handle_appeal', // Hank 處理申訴
  'adjust_points',
  'export_members',
  'manage_roles',
  'write_audit_diff',
  'view_accounts', // 社員登記的平台帳號、每則回饋的核對紀錄（規章 v13）
  'manage_accounts', // 帳號改名、停用
  'manage_members', // 社員退出、移除
  'reverse_points', // 扣回點數、解除停核（2026-12-26 開放給 Mac）
  'manage_staff', // 指定代班和核對人
]);

const MATRIX = Object.freeze({
  hank: Object.freeze([...ACTIONS]),
  // muse-1 日常執行：審回饋、核准指派給自己的待審任務、依審核結果加扣點；申訴只看自己相關
  reviewer: Object.freeze(['view_ledger', 'view_appeals', 'approve', 'adjust_points', 'view_accounts', 'manage_accounts', 'manage_members']),
  // Mac 查核：總表/流水/申訴唯讀＋寫差異；可以扣回給錯的點數，不能給點、不能核可
  mac_readonly: Object.freeze(['view_roster', 'view_ledger', 'view_appeals', 'write_audit_diff', 'view_accounts', 'manage_accounts', 'manage_members', 'reverse_points']),
  // 現在的值班：唯讀監督工作狀況＋收差異追改善、指定代班；不代作、不直接退回審核結果
  supervisor: Object.freeze(['view_roster', 'view_ledger', 'view_appeals', 'write_audit_diff', 'view_accounts', 'manage_accounts', 'manage_members', 'manage_staff']),
  // 核對人：全部看得到，什麼都不能改
  auditor: Object.freeze(['view_roster', 'view_ledger', 'view_appeals', 'view_accounts']),
});

const isId = (v) => typeof v === 'string' && v.length > 0;

// identity 必須是伺服器注入的可信身分物件；裸角色字串、缺 id、非法型別全拒絕。
function validIdentity(identity) {
  return !!identity && typeof identity === 'object'
    && isId(identity.id) && Object.values(ROLES).includes(identity.role);
}

// resource 為伺服器查得的原始物件（task/ledgerEntry/appeal），不是請求欄位。
function authorize(identity, action, resource = {}) {
  const deny = (reason) => ({ ok: false, status: 403, reason });
  if (!validIdentity(identity)) return deny('untrusted_identity');
  if (!ACTIONS.includes(action)) return deny('unknown_action');
  if (!MATRIX[identity.role].includes(action)) return deny('forbidden');
  const { task, ledgerEntry, appeal } = resource || {};

  if (action === 'approve') {
    if (!task || !isId(task.assignedReviewerId)) return deny('task_not_found');
    if (task.status !== 'pending') return deny('task_not_pending');
    if (identity.role === ROLES.REVIEWER && task.assignedReviewerId !== identity.id) return deny('not_assigned');
  }
  if (action === 'adjust_points') {
    if (!task || !isId(task.assignedReviewerId)) return deny('task_not_found');
    if (identity.role === ROLES.REVIEWER
      && (task.assignedReviewerId !== identity.id || task.status !== 'approved')) return deny('not_own_approved_task');
  }
  if (action === 'return_review_result') {
    if (!task || task.status !== 'approved') return deny('task_not_approved');
  }
  if (action === 'handle_appeal') {
    if (!appeal || !isId(appeal.id)) return deny('appeal_not_found');
  }
  if (action === 'view_ledger' && identity.role === ROLES.REVIEWER) {
    if (!ledgerEntry || !isId(ledgerEntry.reviewerId) || ledgerEntry.reviewerId !== identity.id) return deny('not_own_ledger');
  }
  if (action === 'view_appeals' && identity.role === ROLES.REVIEWER) {
    if (!appeal || !isId(appeal.reviewerId) || appeal.reviewerId !== identity.id) return deny('not_own_appeal');
  }
  return { ok: true, status: 200 };
}

// 欄位最小化白名單：聯絡方式等非必要個資不進回應。
const pick = (obj, fields) => Object.fromEntries(fields.filter((f) => f in obj).map((f) => [f, obj[f]]));
const MEMBER_FIELDS = ['displayName', 'memberCode', 'points', 'status'];
const LEDGER_FIELDS = ['id', 'memberCode', 'reviewerId', 'delta', 'status'];
const APPEAL_FIELDS = ['id', 'memberCode', 'reviewerId', 'status'];

const HEADERS = Object.freeze({ 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json' });

// 假資料路由原型：不掛載正式 API。store 為伺服器資料；請求 body 的角色/審核者/擁有者一律忽略。
function createCoopAdmin938(store) {
  const auditLog = []; // 追加式稽核帳：只 append、無改刪介面
  const diffReports = []; // 差異回報獨立追加，不改帳本/證據
  const appendAudit = (identity, action, result, reason) => {
    auditLog.push(Object.freeze({
      at: new Date().toISOString(),
      identityId: identity && isId(identity.id) ? identity.id : null,
      role: identity && typeof identity.role === 'string' ? identity.role : null,
      action, result, reason: reason || null,
    }));
  };
  const deny = (identity, action, reason) => {
    appendAudit(identity, action, 'denied', reason);
    return { status: 403, headers: HEADERS, body: { error: 'forbidden', reason } }; // 不含任何資料欄位
  };

  function handle({ identity, method, path, body } = {}) {
    void body; // 請求自帶身分欄位不信任、不讀取
    const seg = String(path || '').split('/').filter(Boolean);

    // 改刪路徑不存在：任何 PUT/PATCH/DELETE 一律拒絕並留稽核（含稽核帳本身）
    if (method !== 'GET' && method !== 'POST') return deny(identity, `${method} ${path}`, 'no_mutation_route');

    if (method === 'GET' && path === '/roster') {
      const r = authorize(identity, 'view_roster');
      if (!r.ok) return deny(identity, 'view_roster', r.reason);
      return { status: 200, headers: HEADERS, body: { members: store.members.map((m) => pick(m, MEMBER_FIELDS)) } };
    }
    if (method === 'GET' && path === '/ledger') {
      const rows = identity && identity.role === ROLES.REVIEWER
        ? store.ledger.filter((e) => authorize(identity, 'view_ledger', { ledgerEntry: e }).ok)
        : store.ledger;
      const r = authorize(identity, 'view_ledger', { ledgerEntry: rows[0] || { reviewerId: identity && identity.id } });
      if (!r.ok) return deny(identity, 'view_ledger', r.reason);
      return { status: 200, headers: HEADERS, body: { ledger: rows.map((e) => pick(e, LEDGER_FIELDS)) } };
    }
    if (method === 'GET' && path === '/appeals') {
      const rows = identity && identity.role === ROLES.REVIEWER
        ? store.appeals.filter((a) => authorize(identity, 'view_appeals', { appeal: a }).ok)
        : store.appeals;
      const r = authorize(identity, 'view_appeals', { appeal: rows[0] || { reviewerId: identity && identity.id } });
      if (!r.ok) return deny(identity, 'view_appeals', r.reason);
      return { status: 200, headers: HEADERS, body: { appeals: rows.map((a) => pick(a, APPEAL_FIELDS)) } };
    }
    if (method === 'POST' && seg[0] === 'tasks' && seg[2] === 'approve') {
      const task = store.tasks.find((t) => t.id === seg[1]); // 伺服器查原始任務
      const r = authorize(identity, 'approve', { task });
      if (!r.ok) return deny(identity, 'approve', r.reason);
      task.status = 'approved';
      appendAudit(identity, 'approve', 'allowed', null);
      return { status: 200, headers: HEADERS, body: { ok: true } };
    }
    if (method === 'POST' && seg[0] === 'tasks' && seg[2] === 'return-review') {
      const task = store.tasks.find((t) => t.id === seg[1]);
      const r = authorize(identity, 'return_review_result', { task });
      if (!r.ok) return deny(identity, 'return_review_result', r.reason);
      task.status = 'returned';
      appendAudit(identity, 'return_review_result', 'allowed', null);
      return { status: 200, headers: HEADERS, body: { ok: true } };
    }
    if (method === 'POST' && seg[0] === 'appeals' && seg[2] === 'handle') {
      const appeal = store.appeals.find((a) => a.id === seg[1]);
      const r = authorize(identity, 'handle_appeal', { appeal });
      if (!r.ok) return deny(identity, 'handle_appeal', r.reason);
      appeal.status = 'handled';
      appendAudit(identity, 'handle_appeal', 'allowed', null);
      return { status: 200, headers: HEADERS, body: { ok: true } };
    }
    if (method === 'POST' && path === '/diff-reports') {
      const r = authorize(identity, 'write_audit_diff');
      if (!r.ok) return deny(identity, 'write_audit_diff', r.reason);
      const note = body && typeof body.note === 'string' ? body.note : '';
      const ledgerId = body && isId(body.ledgerId) ? body.ledgerId : null;
      diffReports.push(Object.freeze({ at: new Date().toISOString(), by: identity.id, ledgerId, note }));
      appendAudit(identity, 'write_audit_diff', 'allowed', null);
      return { status: 201, headers: HEADERS, body: { ok: true } };
    }
    return deny(identity, `${method} ${path}`, 'unknown_route'); // 預設拒絕
  }

  return {
    handle,
    getAuditLog: () => auditLog.slice(), // 副本＋凍結筆目，外部改不動內部帳
    getDiffReports: () => diffReports.slice(),
  };
}

module.exports = { ROLES, ACTIONS, MATRIX, authorize, createCoopAdmin938 };
