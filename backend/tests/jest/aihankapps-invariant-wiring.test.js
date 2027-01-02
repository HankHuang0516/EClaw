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
    // diff 不重算（晚交支數後端沒有），reported=recorded 也不報：只剩已上架那 1 筆
    expect(out.rows.filter(r => !r.ok && r.id !== 'summary')).toHaveLength(1);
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

  test('gap: 對的資料全綠（類別加總對 summary 第二來源）', () => {
    const out = gapCheck({
      '類別': [{ '類別': '例行', '查了': 2, '缺': 0, '已補': 0, '已派工': 0, '在等': 0, '讀不到': 0 }],
      rows: [{ id: 'a', '名稱': 'x', '類別': '例行', '狀態': '過', '負責人': 'muse-17', '證據': 'e', '時間': '2026-12-29' }],
      summary: { total: 2, missing: 0, dispatched: 0, waiting: 0, unread: 0 },
    }, NOW);
    expect(out.ok).toBe(true);
    expect(out.checked).toBe(2);
  });

  test('gap: 沒有第二來源寫沒核對、不算進都對', () => {
    const out = gapCheck({
      '類別': [{ '類別': '例行', '查了': 2, '缺': 0, '已補': 0, '已派工': 0, '在等': 0, '讀不到': 0 }],
      rows: [{ id: 'a', '名稱': 'x', '類別': '例行', '狀態': '過', '負責人': 'muse-17', '證據': 'e', '時間': '2026-12-29' }],
    }, NOW);
    expect(out.unchecked).toBe(1);
    expect(out.checked).toBe(1);
    expect(out.rows.at(-1).detail).toContain('沒核對 1 項');
  });

  test('video: 真實形狀——總表後晚交不誤報、差 1 支真的要報（Mac 2026-12-29）', () => {
    const base = { deliveries: [delivery(1, 'uploaded')], olderTotals: { uploaded: 0, waiting: 0, dropped: 0 } };
    const late = videoCheck({ ...base, reconcile: { at: NOW, days: [
      { date: '2026-12-28', recorded: 50, onCard: 50, reported: 47, uploaded: 5, reportedUploaded: 5, diff: 0, why: null }] } }, NOW);
    expect(late.ok).toBe(true);
    const real = videoCheck({ ...base, reconcile: { at: NOW, days: [
      { date: '2026-12-26', recorded: 25, onCard: null, reported: 24, uploaded: 5, reportedUploaded: 5, diff: 1,
        why: '19:30 總表寫 24 支、紀錄 25 支' }] } }, NOW);
    expect(real.ok).toBe(false);
    const bad = real.rows.filter(r => !r.ok && r.id !== 'summary');
    expect(bad).toHaveLength(1);
    expect(bad[0].detail).toContain('19:30 總表寫 24 支');
  });

  // 2027-01-01：總表沒寫總數的那天 reported 是空的，以前整天跳過、unchecked 還是 0，看起來像都對
  const day = (date, reported, extra = {}) => ({ date, recorded: 5, onCard: 5, reported, uploaded: 0, reportedUploaded: null, diff: 0, why: null, ...extra });
  const at = (time, days) => videoCheck({ deliveries: [delivery(1, 'waiting')], olderTotals: { uploaded: 0, waiting: 0, dropped: 0 },
    reconcile: { at: NOW, days } }, Date.parse(`${time}+08:00`));

  test('video: 過了 19:30 還沒有總表支數的那天列成沒核對，不算對也不算差', () => {
    const out = at('2027-01-01T09:00:00', [day('2026-12-30', 5), day('2026-12-31', null, { why: '讀不到這天 19:30 總表的支數' }), day('2027-01-01', null)]);
    const skipped = out.rows.filter(r => r.unchecked);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ id: 'I1', name: '影片產出 2026-12-31', written: null, computed: 5, diff: null, unchecked: true });
    expect(skipped[0].detail).toContain('沒核對');
    expect(skipped[0].detail).toContain('讀不到這天 19:30 總表的支數');
    expect(out.unchecked).toBe(1);
    expect(out.ok).toBe(true);
    expect(out.rows.at(-1).detail).toContain('沒核對 1 項');
    expect(out.rows.find(r => r.name === '影片對帳 reconcile').detail).toContain('1 天');
  });

  test('video: 當天 19:30 前不列，到 19:30 才列', () => {
    expect(at('2027-01-01T19:29:59', [day('2027-01-01', null)]).unchecked).toBe(0);
    expect(at('2027-01-01T19:30:00', [day('2027-01-01', null)]).unchecked).toBe(1);
  });

  test('video: 每天都沒有總表支數時，不寫逐日都對', () => {
    const out = at('2027-01-01T09:00:00', [day('2026-12-30', null), day('2026-12-31', undefined)]);
    expect(out.unchecked).toBe(2);
    expect(out.rows.some(r => r.name === '影片對帳 reconcile')).toBe(false);
  });

  test('video: 沒有總表支數的那天，卡上附件對不上照樣算差', () => {
    const out = at('2027-01-01T09:00:00', [day('2026-12-31', null, { onCard: 4 })]);
    expect(out.ok).toBe(false);
    expect(out.unchecked).toBe(1);
  });

  // 看板卡 1613：有 open 看 open，不看總表與紀錄相減
  test('video: open＝0 不紅、寫對得上原因（總表截稿後晚交已解釋）', () => {
    const out = videoCheck({ deliveries: [delivery(1, 'uploaded')], olderTotals: { uploaded: 0, waiting: 0, dropped: 0 },
      reconcile: { at: NOW, days: [{ date: '2026-12-28', recorded: 40, onCard: 40, reported: 12, uploaded: 5,
        reportedUploaded: 5, diff: 3, open: 0, why: '截稿後晚交 3 支，沒有少交' }] } }, NOW);
    expect(out.ok).toBe(true);
    const r = out.rows.find(x => x.name === '影片產出 2026-12-28');
    expect(r).toMatchObject({ ok: true, open: 0, diff: 0 });
    expect(r.detail).toBe('對得上：截稿後晚交 3 支，沒有少交');
    expect(out.rows.at(-1).detail).toMatch(/都對/);
  });

  test('video: open 大於 0 仍紅、寫還差幾支是哪幾支', () => {
    const out = videoCheck({ deliveries: [delivery(1, 'uploaded')], olderTotals: { uploaded: 0, waiting: 0, dropped: 0 },
      reconcile: { at: NOW, days: [{ date: '2026-12-28', recorded: 10, onCard: 10, reported: 8, uploaded: 5,
        reportedUploaded: 5, diff: 2, open: 2, why: '附件 111、222 沒解釋' }] } }, NOW);
    expect(out.ok).toBe(false);
    const bad = out.rows.filter(r => !r.ok && r.id !== 'summary');
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatchObject({ open: 2, diff: 2 });
    expect(bad[0].detail).toContain('還差 2 支');
    expect(bad[0].detail).toContain('附件 111、222');
  });

  test('video: 沒有 open 的舊資料照原本算', () => {
    const out = videoCheck({ deliveries: [delivery(1, 'uploaded')], olderTotals: { uploaded: 0, waiting: 0, dropped: 0 },
      reconcile: { at: NOW, days: [{ date: '2026-12-28', recorded: 40, onCard: 40, reported: 12, uploaded: 5,
        reportedUploaded: 5, diff: 3, why: '截稿後晚交 3 支' }] } }, NOW);
    expect(out.ok).toBe(false);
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
