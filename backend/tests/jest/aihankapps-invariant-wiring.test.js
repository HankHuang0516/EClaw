'use strict';
// 看板卡 1347 接線測試：12/29 影片支數與會員人數兩次真實錯法，接線前要失敗（紅），
// 對的資料要綠；缺欄位寫「沒查到」不算通過；全部對上也要有一列彙總＋時間。
const { videoCheck, gapCheck, groupCheck } = require('../../aihankapps-invariant-wiring');

const NOW = Date.parse('2026-12-29T14:00:00Z');
const delivery = (id, status) => ({ id, status });

describe('invariant wiring (board card 1347)', () => {
  test('video: 12/29 支數錯法（報已上架多於實際）被寫成一列', () => {
    const out = videoCheck({
      deliveries: [delivery(1, 'uploaded'), delivery(2, 'waiting')],
      olderTotals: { uploaded: 0, waiting: 0, dropped: 0 },
      reconcile: { at: NOW, days: [{ date: '2026-12-29', recorded: 22, onCard: 22, reported: 22,
        uploaded: 20, reportedUploaded: 22, diff: 0, why: null }] },
    }, NOW);
    expect(out.ok).toBe(false);
    expect(out.rows.some(r => !r.ok && r.name.includes('影片已上架') && r.written === 22 && r.computed === 20 && r.diff === 2)).toBe(true);
    expect(out.rows.some(r => !r.ok && r.name.includes('diff'))).toBe(true);
    expect(out.rows.at(-1).detail).toMatch(/查了 \d+ 項、差 \d+ 項/);
  });

  test('video: 對的資料全綠且有彙總列', () => {
    const out = videoCheck({
      deliveries: [delivery(1, 'uploaded'), delivery(2, 'waiting'), delivery(3, 'dropped')],
      olderTotals: { uploaded: 1, waiting: 0, dropped: 0 },
      reconcile: { at: NOW, days: [{ date: '2026-12-29', recorded: 3, onCard: 3, reported: 3,
        uploaded: 2, reportedUploaded: 2, diff: 1, why: '等上架' }] },
    }, NOW);
    expect(out.ok).toBe(true);
    expect(out.rows.at(-1).detail).toMatch(/都對/);
    expect(out.at).toBe(new Date(NOW).toISOString());
  });

  test('video: 缺 reconcile 寫沒查到、不算通過', () => {
    const out = videoCheck({ deliveries: [], olderTotals: { uploaded: 0, waiting: 0, dropped: 0 }, reconcile: null }, NOW);
    expect(out.ok).toBe(false);
    expect(out.rows.some(r => r.detail.includes('沒查到'))).toBe(true);
  });

  test('gap: 沒跑缺負責人被寫出來', () => {
    const out = gapCheck({
      '類別': [{ '類別': '例行', '查了': 12, '缺': 2, '已補': 0, '已派工': 0, '在等': 0, '讀不到': 0 }],
      rows: [
        { id: 'a', '名稱': '影片交片', '類別': '例行', '狀態': '沒跑', '負責人': '', '證據': '', '時間': '2026-12-29' },
        { id: 'b', '名稱': '上架心跳', '類別': '例行', '狀態': '沒跑', '負責人': 'muse-10', '證據': 'x', '時間': '2026-12-29' },
      ],
    }, NOW);
    expect(out.ok).toBe(false);
    expect(out.rows.some(r => !r.ok && r.name.includes('沒跑缺負責人'))).toBe(true);
  });

  test('gap: 對的資料全綠', () => {
    const out = gapCheck({
      '類別': [{ '類別': '例行', '查了': 2, '缺': 0, '已補': 0, '已派工': 0, '在等': 0, '讀不到': 0 }],
      rows: [{ id: 'a', '名稱': 'x', '類別': '例行', '狀態': '過', '負責人': 'muse-17', '證據': 'e', '時間': '2026-12-29' }],
    }, NOW);
    expect(out.ok).toBe(true);
  });

  test('group: 12/29 會員人數錯法（分項加不起來）被寫成一列', () => {
    const out = groupCheck({ total: 10, points: 4, fill: 2, admin: 1, own: 1, unknown: 0, seenTotal: 10 }, 'muse-1', NOW);
    expect(out.ok).toBe(false);
    const bad = out.rows.find(r => r.id === 'I3');
    expect(bad.written).toBe(10); expect(bad.computed).toBe(8); expect(bad.diff).toBe(2); expect(bad.owner).toBe('muse-1');
  });

  test('group: 對的資料全綠；缺欄位沒查到', () => {
    expect(groupCheck({ total: 8, points: 4, fill: 2, admin: 1, own: 1, unknown: 0, seenTotal: 8 }, 'muse-1', NOW).ok).toBe(true);
    const missing = groupCheck({ total: 8, points: null, fill: 2, admin: 1 }, 'muse-1', NOW);
    expect(missing.ok).toBe(false);
    expect(missing.rows[0].detail).toContain('沒查到');
  });
});
