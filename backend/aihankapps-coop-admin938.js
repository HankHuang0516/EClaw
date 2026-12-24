'use strict';
// 看板 #938【Muse社團③】身分最小權限後端強制驗權原型（設計先行）。
// 唯一依據：qa-playbook commander/seat docs/commander/projects/muse-coop-20261224.md
// 純驗權邏輯：無真實會員資料、無憑證、無登入實作（G 待定，不接第三方登入）。
// 原則：預設拒絕；Mac 唯讀只查核回報，不修不代作不補點；審核者看不到全員總表。

const ROLES = Object.freeze({ HANK: 'hank', REVIEWER: 'reviewer', MAC_READONLY: 'mac_readonly', SUPERVISOR: 'supervisor' });

const ACTIONS = Object.freeze([
  'view_roster', // 看全員總表
  'view_ledger', // 看流水帳
  'approve', // 核准／退回
  'adjust_points', // 加扣點／沖銷
  'export_members', // 匯出名單
  'manage_roles', // 改權限
  'write_audit_diff', // 寫查核差異回報
]);

const MATRIX = Object.freeze({
  hank: Object.freeze(['view_roster', 'view_ledger', 'approve', 'adjust_points', 'export_members', 'manage_roles', 'write_audit_diff']),
  reviewer: Object.freeze(['view_ledger', 'approve', 'adjust_points']), // muse-1 日常執行：審回饋、核准投稿、依審核結果加扣點
  mac_readonly: Object.freeze(['view_roster', 'view_ledger', 'write_audit_diff']),
  supervisor: Object.freeze(['view_roster', 'view_ledger', 'write_audit_diff']), // muse-11 監督：唯讀＋收差異追改善，不代作不改帳本
});

function authorize(role, action, ctx = {}) {
  const deny = (reason) => ({ ok: false, status: 403, reason });
  if (!Object.values(ROLES).includes(role)) return deny('unknown_role');
  if (!ACTIONS.includes(action)) return deny('unknown_action');
  if (!MATRIX[role].includes(action)) return deny('forbidden');
  // 審核者看流水帳只限自己審過的筆
  if (role === ROLES.REVIEWER && action === 'view_ledger') {
    if (!ctx.reviewerId || ctx.reviewerId !== ctx.ledgerReviewerId) return deny('not_own_ledger');
  }
  return { ok: true, status: 200 };
}

module.exports = { ROLES, ACTIONS, MATRIX, authorize };
