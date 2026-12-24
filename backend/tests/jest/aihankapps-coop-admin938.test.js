'use strict';
// 看板 #938 三身分越權測試（假資料）。先失敗後通過：全放行 stub 時越權案例必須 FAIL。
const { authorize } = require('../../aihankapps-coop-admin938');

describe('#938 coop admin least-privilege', () => {
  test('hank 合法動作全放行', () => {
    for (const a of ['view_roster', 'view_ledger', 'approve', 'adjust_points', 'export_members', 'manage_roles', 'write_audit_diff']) {
      expect(authorize('hank', a).ok).toBe(true);
    }
  });
  test('muse-1 執行越權被擋：總表/匯出/改權限/差異回報', () => {
    for (const a of ['view_roster', 'export_members', 'manage_roles', 'write_audit_diff']) {
      const r = authorize('reviewer', a);
      expect(r.ok).toBe(false); expect(r.status).toBe(403);
    }
  });
  test('審核者只能看自己審的流水', () => {
    expect(authorize('reviewer', 'view_ledger', { reviewerId: '假審核甲', ledgerReviewerId: '假審核甲' }).ok).toBe(true);
    expect(authorize('reviewer', 'view_ledger', { reviewerId: '假審核甲', ledgerReviewerId: '假審核乙' }).status).toBe(403);
    expect(authorize('reviewer', 'approve').ok).toBe(true);
    expect(authorize('reviewer', 'adjust_points').ok).toBe(true);
  });
  test('Mac 唯讀與 muse-11 監督越權被擋：核准/加扣點/匯出/改權限', () => {
    for (const a of ['approve', 'adjust_points', 'export_members', 'manage_roles']) {
      const r = authorize('mac_readonly', a);
      expect(r.ok).toBe(false); expect(r.status).toBe(403);
    }
    expect(authorize('mac_readonly', 'view_roster').ok).toBe(true);
    expect(authorize('mac_readonly', 'view_ledger').ok).toBe(true);
    expect(authorize('mac_readonly', 'write_audit_diff').ok).toBe(true);
    for (const a of ['approve', 'adjust_points', 'export_members', 'manage_roles']) expect(authorize('supervisor', a).status).toBe(403);
    expect(authorize('supervisor', 'view_roster').ok).toBe(true);
    expect(authorize('supervisor', 'view_ledger').ok).toBe(true);
    expect(authorize('supervisor', 'write_audit_diff').ok).toBe(true);
  });
  test('未知身分/未登入/未知動作全擋（預設拒絕）', () => {
    expect(authorize(null, 'view_roster').status).toBe(403);
    expect(authorize('member', 'view_roster').status).toBe(403);
    expect(authorize('hank', 'delete_ledger').status).toBe(403);
  });
});
