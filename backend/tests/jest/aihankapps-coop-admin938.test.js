'use strict';
// 看板 #938 最小權限越權測試（假資料）。Dot 不通過必修1-5：
// 可信身分由伺服器 session 注入，請求自帶角色/審核者/擁有者一律不信任；
// 核准/流水/申訴以伺服器查得的原始任務/筆目/申訴確認指派與狀態；
// 假資料路由測試真實回 403 且無資料外洩；拒絕寫入追加式稽核帳、不可改刪。
const { authorize, createCoopAdmin938 } = require('../../aihankapps-coop-admin938');

const HANK = { id: 'hank', role: 'hank' };
const REV_A = { id: '假審核甲', role: 'reviewer' };
const REV_B = { id: '假審核乙', role: 'reviewer' };
const MAC = { id: 'mac', role: 'mac_readonly' };
const SUP = { id: 'muse-11', role: 'supervisor' };

function fakeStore() {
  return {
    members: [
      { displayName: '阿珍（假名）', memberCode: 'M-004', points: 27, status: 'active', contactEmail: 'fake@example.invalid', contactPhone: '0900-000-000' },
    ],
    tasks: [
      { id: 'task-假1', assignedReviewerId: '假審核甲', status: 'pending', memberCode: 'M-004' },
      { id: 'task-假2', assignedReviewerId: '假審核乙', status: 'pending', memberCode: 'M-004' },
      { id: 'task-假3', assignedReviewerId: '假審核甲', status: 'approved', memberCode: 'M-004' },
    ],
    ledger: [
      { id: 'led-假1', memberCode: 'M-004', reviewerId: '假審核甲', delta: 3, contactEmail: 'fake@example.invalid' },
      { id: 'led-假2', memberCode: 'M-004', reviewerId: '假審核乙', delta: -10, contactEmail: 'fake@example.invalid' },
    ],
    appeals: [
      { id: 'apl-假1', memberCode: 'M-004', reviewerId: '假審核甲', status: 'open', contactEmail: 'fake@example.invalid' },
      { id: 'apl-假2', memberCode: 'M-004', reviewerId: '假審核乙', status: 'open', contactEmail: 'fake@example.invalid' },
    ],
  };
}

describe('#938 coop admin least-privilege', () => {
  test('hank 合法動作全放行（核准/申訴/退回審核結果限伺服器查得物件狀態）', () => {
    const s = fakeStore();
    for (const a of ['view_roster', 'view_ledger', 'view_appeals', 'export_members', 'manage_roles', 'write_audit_diff']) {
      expect(authorize(HANK, a).ok).toBe(true);
    }
    expect(authorize(HANK, 'approve', { task: s.tasks[0] }).ok).toBe(true);
    expect(authorize(HANK, 'handle_appeal', { appeal: s.appeals[0] }).ok).toBe(true);
    expect(authorize(HANK, 'return_review_result', { task: s.tasks[2] }).ok).toBe(true);
  });

  test('muse-1 執行越權被擋：總表/匯出/改權限/差異回報/處理申訴/退回審核結果', () => {
    const s = fakeStore();
    for (const a of ['view_roster', 'export_members', 'manage_roles', 'write_audit_diff']) {
      const r = authorize(REV_A, a);
      expect(r.ok).toBe(false); expect(r.status).toBe(403);
    }
    expect(authorize(REV_A, 'handle_appeal', { appeal: s.appeals[0] }).status).toBe(403);
    expect(authorize(REV_A, 'return_review_result', { task: s.tasks[2] }).status).toBe(403);
  });

  test('審核者只能看自己審的流水與自己相關申訴', () => {
    const s = fakeStore();
    expect(authorize(REV_A, 'view_ledger', { ledgerEntry: s.ledger[0] }).ok).toBe(true);
    expect(authorize(REV_A, 'view_ledger', { ledgerEntry: s.ledger[1] }).status).toBe(403);
    expect(authorize(REV_A, 'view_appeals', { appeal: s.appeals[0] }).ok).toBe(true);
    expect(authorize(REV_A, 'view_appeals', { appeal: s.appeals[1] }).status).toBe(403);
    expect(authorize(REV_A, 'approve', { task: s.tasks[0] }).ok).toBe(true);
    expect(authorize(REV_A, 'adjust_points', { task: s.tasks[2] }).ok).toBe(true);
  });

  test('Mac 唯讀與 muse-11 監督越權被擋：核准/加扣點/匯出/改權限/處理申訴/退回審核結果', () => {
    const s = fakeStore();
    for (const who of [MAC, SUP]) {
      for (const a of ['export_members', 'manage_roles']) expect(authorize(who, a).status).toBe(403);
      expect(authorize(who, 'approve', { task: s.tasks[0] }).status).toBe(403);
      expect(authorize(who, 'adjust_points', { task: s.tasks[2] }).status).toBe(403);
      expect(authorize(who, 'handle_appeal', { appeal: s.appeals[0] }).status).toBe(403);
      expect(authorize(who, 'return_review_result', { task: s.tasks[2] }).status).toBe(403);
      expect(authorize(who, 'view_roster').ok).toBe(true);
      expect(authorize(who, 'view_ledger', { ledgerEntry: s.ledger[1] }).ok).toBe(true);
      expect(authorize(who, 'view_appeals', { appeal: s.appeals[1] }).ok).toBe(true);
      expect(authorize(who, 'write_audit_diff').ok).toBe(true);
    }
  });

  test('未知身分/未登入/未知動作全擋（預設拒絕）', () => {
    expect(authorize(null, 'view_roster').status).toBe(403);
    expect(authorize({ id: 'x', role: 'member' }, 'view_roster').status).toBe(403);
    expect(authorize(HANK, 'delete_ledger').status).toBe(403);
    expect(authorize('hank', 'view_roster').status).toBe(403);
  });

  test('Dot反例1 核准缺審核者/任務資訊不得放行', () => {
    expect(authorize(REV_A, 'approve').status).toBe(403);
    expect(authorize(REV_A, 'approve', {}).status).toBe(403);
    expect(authorize({ role: 'reviewer' }, 'approve', { task: fakeStore().tasks[0] }).status).toBe(403);
  });

  test('Dot反例2 核准別人指派或已核准狀態不得放行', () => {
    const s = fakeStore();
    expect(authorize(REV_A, 'approve', { task: s.tasks[1] }).status).toBe(403);
    expect(authorize(REV_A, 'approve', { task: s.tasks[2] }).status).toBe(403);
    expect(authorize(HANK, 'approve', { task: s.tasks[2] }).status).toBe(403);
  });

  test('Dot反例3 非法識別型別（reviewerId 布林 true）不得放行', () => {
    expect(authorize({ id: true, role: 'reviewer' }, 'view_ledger', { ledgerEntry: { reviewerId: true } }).status).toBe(403);
    expect(authorize(REV_A, 'view_ledger', { ledgerEntry: { reviewerId: true } }).status).toBe(403);
    expect(authorize({ id: 123, role: 'reviewer' }, 'approve', { task: { assignedReviewerId: 123, status: 'pending' } }).status).toBe(403);
    expect(authorize(REV_A, 'view_appeals', { appeal: { reviewerId: true } }).status).toBe(403);
  });

  test('Dot反例4 申訴：審核者看別人相關申訴被擋、Mac 不能修改申訴', () => {
    const s = fakeStore();
    expect(authorize(REV_A, 'view_appeals', { appeal: s.appeals[1] }).status).toBe(403);
    expect(authorize(MAC, 'handle_appeal', { appeal: s.appeals[0] }).status).toBe(403);
    expect(authorize(SUP, 'handle_appeal', { appeal: s.appeals[0] }).status).toBe(403);
  });

  test('Dot反例5 申訴/退回審核結果動作存在且限 Hank（缺物件不放行）', () => {
    const s = fakeStore();
    expect(authorize(HANK, 'handle_appeal').status).toBe(403);
    expect(authorize(HANK, 'return_review_result').status).toBe(403);
    expect(authorize(HANK, 'return_review_result', { task: s.tasks[0] }).status).toBe(403);
    expect(authorize(HANK, 'handle_appeal', { appeal: s.appeals[0] }).ok).toBe(true);
  });

  test('路由：請求自帶角色/審核者偽造無效，403 且不外洩資料', () => {
    const app = createCoopAdmin938(fakeStore());
    const r1 = app.handle({ identity: REV_A, method: 'POST', path: '/tasks/task-假2/approve', body: { role: 'hank', reviewerId: '假審核乙', ownerId: '假審核甲', status: 'pending' } });
    expect(r1.status).toBe(403);
    expect(JSON.stringify(r1.body)).not.toContain('M-004');
    const r2 = app.handle({ identity: MAC, method: 'POST', path: '/appeals/apl-假1/handle', body: { role: 'hank' } });
    expect(r2.status).toBe(403);
    expect(JSON.stringify(r2.body)).not.toContain('apl-假1');
    const r3 = app.handle({ identity: REV_A, method: 'GET', path: '/roster' });
    expect(r3.status).toBe(403);
    expect(JSON.stringify(r3.body)).not.toContain('阿珍');
    const r4 = app.handle({ identity: REV_A, method: 'POST', path: '/tasks/task-假1/approve', body: {} });
    expect(r4.status).toBe(200);
    const r5 = app.handle({ identity: REV_A, method: 'POST', path: '/tasks/task-假1/approve', body: {} });
    expect(r5.status).toBe(403);
  });

  test('路由：申訴/流水資料範圍與欄位最小化、禁止公開快取', () => {
    const app = createCoopAdmin938(fakeStore());
    const appeals = app.handle({ identity: REV_A, method: 'GET', path: '/appeals' });
    expect(appeals.status).toBe(200);
    expect(appeals.body.appeals.map((a) => a.id)).toEqual(['apl-假1']);
    expect(JSON.stringify(appeals.body)).not.toContain('contactEmail');
    const ledger = app.handle({ identity: REV_B, method: 'GET', path: '/ledger' });
    expect(ledger.body.ledger.map((e) => e.id)).toEqual(['led-假2']);
    const roster = app.handle({ identity: MAC, method: 'GET', path: '/roster' });
    expect(roster.status).toBe(200);
    expect(JSON.stringify(roster.body)).not.toContain('contactEmail');
    expect(JSON.stringify(roster.body)).not.toContain('contactPhone');
    for (const r of [appeals, ledger, roster]) {
      expect(r.headers['Cache-Control']).toContain('private');
      expect(r.headers['Cache-Control']).toContain('no-store');
    }
  });

  test('稽核：拒絕寫入追加式稽核帳、無改刪路徑、差異回報獨立追加不改帳', () => {
    const store = fakeStore();
    const app = createCoopAdmin938(store);
    app.handle({ identity: MAC, method: 'POST', path: '/tasks/task-假1/approve', body: {} });
    app.handle({ identity: REV_A, method: 'GET', path: '/roster' });
    const audit = app.getAuditLog();
    expect(audit.length).toBe(2);
    expect(audit.every((e) => e.result === 'denied')).toBe(true);
    audit.push({ result: 'forged' });
    expect(app.getAuditLog().length).toBe(2);
    expect(Object.isFrozen(app.getAuditLog()[0])).toBe(true);
    for (const m of ['DELETE', 'PUT', 'PATCH']) {
      expect(app.handle({ identity: HANK, method: m, path: '/ledger/led-假1' }).status).toBe(403);
      expect(app.handle({ identity: MAC, method: m, path: '/audit' }).status).toBe(403);
    }
    const before = JSON.stringify(store.ledger);
    const diff = app.handle({ identity: MAC, method: 'POST', path: '/diff-reports', body: { ledgerId: 'led-假1', note: '假差異' } });
    expect(diff.status).toBe(201);
    expect(JSON.stringify(store.ledger)).toBe(before);
    expect(app.getDiffReports().length).toBe(1);
    expect(app.handle({ identity: REV_A, method: 'POST', path: '/diff-reports', body: { note: 'x' } }).status).toBe(403);
  });
});
