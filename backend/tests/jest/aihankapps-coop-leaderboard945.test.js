'use strict';
/*
 * 看板 #945【Muse共好圈⑦】公開點數總榜測試（假資料）。
 * Hank 2026-12-24 10:09 定案：一頁公開總榜、全員上榜、社員名稱搜尋、不用密碼；
 * 查詢碼／我的點數分頁／上榜選擇取消。排名看回饋賺到的點數，不看剩餘；
 * 與 #938 同一本流水帳彙總對帳；空榜「還沒有人上榜」；只露名稱與數字。
 */
const fs = require('fs');
const path = require('path');
const { POINTS, aggregate, search, reconcile } = require('../../public/AiHankApps/coop-leaderboard/coop-leaderboard');

const NOW = new Date('2026-12-24T12:00:00+08:00');
const members = [
  { memberCode: 'M-001', displayName: '小葵（假名）', fbName: '不該外露', avatarUrl: 'https://example.invalid/a.png', paid: true },
  { memberCode: 'M-002', displayName: '阿哲（假名）' },
  { memberCode: 'M-003', displayName: '米粒（假名）' },
];
const ledger = [
  { id: 'l1', memberCode: 'M-001', kind: 'join', delta: 30, at: '2026-12-01T09:00:00+08:00', status: 'approved' },
  { id: 'l2', memberCode: 'M-001', kind: 'feedback', delta: 3, at: '2026-12-20T09:00:00+08:00', status: 'approved' },
  { id: 'l3', memberCode: 'M-001', kind: 'feedback', delta: 3, at: '2026-12-21T09:00:00+08:00', status: 'approved' },
  { id: 'l4', memberCode: 'M-001', kind: 'post', delta: -10, at: '2026-12-22T09:00:00+08:00', status: 'approved' },
  { id: 'l5', memberCode: 'M-002', kind: 'join', delta: 30, at: '2026-12-01T09:00:00+08:00', status: 'approved' },
  { id: 'l6', memberCode: 'M-002', kind: 'monthly', delta: 30, at: '2026-12-01T09:00:00+08:00', status: 'approved' },
  { id: 'l7', memberCode: 'M-002', kind: 'feedback', delta: 3, at: '2026-11-20T09:00:00+08:00', status: 'approved' },
  { id: 'l8', memberCode: 'M-003', kind: 'join', delta: 30, at: '2026-12-02T09:00:00+08:00', status: 'approved' },
  // 重複 id 只算一次；未核准不算；不在名單不進榜
  { id: 'l2', memberCode: 'M-001', kind: 'feedback', delta: 3, at: '2026-12-20T09:00:00+08:00', status: 'approved' },
  { id: 'l9', memberCode: 'M-003', kind: 'feedback', delta: 3, at: '2026-12-23T09:00:00+08:00', status: 'pending' },
  { id: 'l10', memberCode: 'M-999', kind: 'feedback', delta: 3, at: '2026-12-23T09:00:00+08:00', status: 'approved' },
];

describe('#945 coop public leaderboard', () => {
  test('點數設定值：入會30/每月+30/投稿扣10/合格回饋+3', () => {
    expect(POINTS).toEqual({ join: 30, monthly: 30, post: -10, feedback: 3 });
  });

  test('全員上榜，排名看回饋賺點不看剩餘（剩餘最高者不排第一）', () => {
    const rows = aggregate(members, ledger, NOW);
    expect(rows.map((r) => r.displayName)).toEqual(['小葵（假名）', '阿哲（假名）', '米粒（假名）']);
    expect(rows[0]).toMatchObject({ rank: 1, feedbackPoints: 6, monthlyFeedbackCount: 2, balance: 26 });
    // 阿哲剩餘 63 最高，但回饋只賺 3，排第二；本月回饋 0（11 月的不算本月）
    expect(rows[1]).toMatchObject({ rank: 2, feedbackPoints: 3, monthlyFeedbackCount: 0, balance: 63 });
    // 米粒沒有核准回饋照樣上榜，數字 0
    expect(rows[2]).toMatchObject({ rank: 3, feedbackPoints: 0, monthlyFeedbackCount: 0, balance: 30 });
  });

  test('只露社員名稱與數字，不帶臉書名稱/頭像/付費狀態', () => {
    const rows = aggregate(members, ledger, NOW);
    for (const r of rows) {
      expect(Object.keys(r).sort()).toEqual(
        ['balance', 'displayName', 'feedbackPoints', 'memberCode', 'monthlyFeedbackCount', 'rank']);
    }
    expect(JSON.stringify(rows)).not.toContain('不該外露');
    expect(JSON.stringify(rows)).not.toContain('example.invalid');
  });

  test('用社員名稱搜尋看自己點數，名次保留全榜名次；查無回空陣列', () => {
    const rows = aggregate(members, ledger, NOW);
    expect(search(rows, '阿哲')).toEqual([expect.objectContaining({ rank: 2, balance: 63 })]);
    expect(search(rows, '  ')).toHaveLength(3);
    expect(search(rows, '不存在的人')).toEqual([]);
  });

  test('與同一本流水帳對帳：總榜合計 = 流水帳核准合計', () => {
    const r = reconcile(members, ledger, NOW);
    expect(r.ok).toBe(true);
    expect(r.boardBalance).toBe(26 + 63 + 30);
    expect(r.boardFeedback).toBe(9);
  });

  test('空榜：沒有會員時彙總為空，頁面顯示「還沒有人上榜」、還沒開放、不連測試社團', () => {
    expect(aggregate([], [], NOW)).toEqual([]);
    const html = fs.readFileSync(
      path.join(__dirname, '../../public/AiHankApps/coop-leaderboard/index.html'), 'utf8');
    expect(html).toContain('還沒有人上榜');
    expect(html).toContain('還沒開放');
    expect(html).toContain('Muse 共好圈');
    expect(html).toContain('非官方');
    expect(html).not.toContain('查詢碼');
    expect(html).not.toContain('我的點數');
    expect(html).not.toMatch(/facebook\.com\/groups/);
  });
});
