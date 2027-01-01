'use strict';
// 看板卡 1534：Railway 追蹤留言解析。假資料，不含真實服務名以外的正式數字。
const railway = require('../../aihankapps-hub-railway');

const at = Date.parse('2027-01-01T10:00:00+08:00');
const note = [
  '【Railway 追蹤】01/01 09:30',
  '服務甲｜舊版轉接｜12｜Hank｜等新版上架｜01/20｜新版通過審核｜還在跑',
  '服務乙｜備份｜0｜muse-1｜觀察一週｜01/08推估｜連續七天沒使用｜等消失',
  '服務丙｜舊網站｜查不到｜Mac｜查使用紀錄｜查不到｜確認沒人用｜還在跑',
  '服務丁｜測試站｜0｜無｜已刪｜01/01｜已刪｜已刪',
].join('\n');

describe('看板卡 1534 Railway 追蹤解析', () => {
  test('正常：還剩、已刪、日期不確定分開算', () => {
    const r = railway.parse(note, at, at);
    expect(r.state).toBe('ok');
    expect(r.remainingCount).toBe(3);
    expect(r.deletedCount).toBe(1);
    expect(r.unknownDates).toBe(1);
    expect(r.allDoneDate).toBeNull(); // 有一個查不到就不給全部刪完日期
    expect(r.stale).toBe(false);
  });
  test('日期全知道：最快全部刪完取最晚那個，推估照標', () => {
    const r = railway.parse(note.replace('查不到｜確認沒人用', '01/25推估｜確認沒人用'), at, at);
    expect(r.unknownDates).toBe(0);
    expect(r.allDoneDate).toBe('01/25');
    expect(r.allDoneEstimated).toBe(true);
  });
  test('已停：還沒刪，照算在還剩，狀態照寫', () => {
    const r = railway.parse(note + '\n服務戊｜舊網址｜25｜Mac、Hank｜等檢查結果｜01/02推估｜Hank 同意｜已停', at, at);
    expect(r.remainingCount).toBe(4);
    expect(r.skipped).toBe(0);
    expect(r.remaining.find(x => x.name === '服務戊').state).toBe('已停');
  });
  test('少一欄：整行不算，skipped 記一筆', () => {
    const r = railway.parse(note + '\n服務戊｜用途｜3｜Hank｜下一步｜01/10｜還在跑', at, at);
    expect(r.remainingCount).toBe(3);
    expect(r.skipped).toBe(1);
  });
  test('次數查不到：uses 是 null、usesText 照寫查不到，不變 0', () => {
    const r = railway.parse(note, at, at);
    const c = r.rows.find(x => x.name === '服務丙');
    expect(c.uses).toBeNull();
    expect(c.usesText).toBe('查不到');
  });
  test('日期查不到：date 是 null', () => {
    const r = railway.parse(note, at, at);
    expect(r.rows.find(x => x.name === '服務丙').date).toBeNull();
  });
  test('沒有留言：parse 回 null、load 回 none（追蹤卡 1536）', async () => {
    expect(railway.parse('一般留言', at, at)).toBeNull();
    const pool = { query: async () => ({ rows: [] }) };
    expect((await railway.load(pool, at, 9999)).state).toBe('none');
    expect((await railway.load(pool, at, null)).state).toBe('none');
  });
  test('超過 26 小時：stale', () => {
    const updatedAt = railway.parse(note, at, at).updatedAt;
    expect(railway.parse(note, at, updatedAt + 26 * 3600000).stale).toBe(false);
    expect(railway.parse(note, at, updatedAt + 26 * 3600000 + 1).stale).toBe(true);
  });
  test('網址與位址不進畫面資料', () => {
    const r = railway.parse('【Railway 追蹤】01/01 09:30\n服務甲｜看 https://example.invalid/x 與 10.0.0.1｜1｜Hank｜下一步｜01/10｜條件｜還在跑', at, at);
    expect(JSON.stringify(r)).not.toMatch(/example\.invalid|10\.0\.0\.1/);
  });

  test('Mac 5點：磁碟另計、大字只算服務、全部刪完算兩種最晚', () => {
    const r = railway.parse(note + '\n服務甲的磁碟｜資料｜0｜無｜等消失｜02/01｜服務刪了就消失｜等消失\n服務乙的磁碟｜資料｜查不到｜Mac｜確認｜01/15｜條件｜還在跑', at, at);
    expect(r.remainingCount).toBe(3);
    expect(r.diskCount).toBe(2);
    expect(r.diskVanishing).toBe(1);
    expect(railway.TRACK_CARD).toBe(1536);
  });
  test('Mac 5點：卡在誰多名，第一個 Hank 才 firstHank，排序 Hank 最前再照日期', () => {
    const n = ['【Railway 追蹤】01/01 09:30',
      '服務乙｜用途｜1｜Mac、Hank｜下一步｜01/05｜條件｜還在跑',
      '服務甲｜用途｜1｜Hank、Mac｜下一步｜01/20｜條件｜還在跑',
      '服務丙｜用途｜1｜muse-1｜下一步｜01/03｜條件｜還在跑'].join('\n');
    const r = railway.parse(n, at, at);
    expect(r.remaining.map(x => x.name)).toEqual(['服務甲', '服務丙', '服務乙']);
    expect(r.remaining[0].firstHank).toBe(true);
    expect(r.remaining[2].firstHank).toBe(false);
    expect(r.remaining[2].laterHank).toBe(true);
  });
  test('Mac 5點：只認 commander 的留言', async () => {
    let sql = '';
    const pool = { query: async q => { sql = q; return { rows: [] }; } };
    await railway.load(pool, at, 1536);
    expect(sql).toContain("actor = 'commander'");
  });
});
