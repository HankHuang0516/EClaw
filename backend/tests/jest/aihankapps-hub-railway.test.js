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

describe('看板卡 1607 最快那格顯示表上的字、版號不遮', () => {
  const mk = rows => ['【Railway 追蹤】01/01 09:30', ...rows].join('\n');
  const row = (name, date, stuck = 'Mac') =>
    `${name}｜用途｜1｜${stuck}｜下一步｜${date}｜條件｜還在跑`;

  test('日期與日期加推估照舊', () => {
    const r = railway.parse(mk([row('甲', '01/20'), row('乙', '01/08推估')]), at, at);
    expect(r.rows[0].date).toBe('01/20');
    expect(r.rows[0].dateText).toBeNull();
    expect(r.rows[1].date).toBe('01/08');
    expect(r.rows[1].estimated).toBe(true);
    expect(r.unknownDates).toBe(0);
    expect(r.allDoneDate).toBe('01/20');
    expect(r.allDoneText).toBeNull();
  });
  test('一段字：dateText 照顯示（含版號），不算日期不確定，大字用那段字', () => {
    const r = railway.parse(mk([row('甲', '01/20'), row('乙', '等 1.0.28 上架後')]), at, at);
    const b = r.rows.find(x => x.name === '乙');
    expect(b.date).toBeNull();
    expect(b.dateText).toBe('等 1.0.28 上架後');
    expect(r.unknownDates).toBe(0);
    expect(r.allDoneText).toBe('等 1.0.28 上架後');
    expect(r.allDoneDate).toBeNull(); // 有寫字的項目，不只拿其他項目的日期
  });
  test('空白與查不到：dateText 是 null，算日期不確定', () => {
    const r = railway.parse(mk([row('甲', ''), row('乙', '查不到'), row('丙', '01/20')]), at, at);
    expect(r.rows[0].dateText).toBeNull();
    expect(r.rows[1].dateText).toBeNull();
    expect(r.unknownDates).toBe(2);
    expect(r.allDoneDate).toBeNull();
    expect(r.allDoneText).toBeNull();
  });
  test('好幾種不同的字：allDoneText 是 null、標 multiple', () => {
    const r = railway.parse(mk([row('甲', '等 1.0.28 上架後'), row('乙', '等審核通過')]), at, at);
    expect(r.unknownDates).toBe(0);
    expect(r.allDoneText).toBeNull();
    expect(r.allDoneTextMultiple).toBe(true);
    expect([...r.dateTexts].sort()).toEqual(['等 1.0.28 上架後', '等審核通過'].sort());
  });
  test('三種混在一起：不確定只算空白/查不到，排序 Hank 最上、日期、寫字、查不到', () => {
    const r = railway.parse(mk([
      row('查不到的', '查不到'),
      row('寫字的', '等 1.0.28 上架後'),
      row('有日期的', '01/20'),
      row('空白的', ''),
      row('卡Hank的', '查不到', 'Hank'),
    ]), at, at);
    expect(r.unknownDates).toBe(3);
    expect(r.remaining.map(x => x.name))
      .toEqual(['卡Hank的', '有日期的', '寫字的', '查不到的', '空白的']);
  });
  test('遮蔽：版號留著', () => {
    expect(railway.clean('1.0.28')).toBe('1.0.28');
    expect(railway.clean('v1.0.28')).toBe('v1.0.28');
    expect(railway.clean('等 1.0.28 上架後')).toBe('等 1.0.28 上架後');
  });
  test('遮蔽：主機位址、埠號、網址、三段網域、版號接網域、金鑰都遮', () => {
    expect(railway.clean('看 192.0.2.1 這台')).not.toContain('192.0.2.1');
    expect(railway.clean('看 192.0.2.1:8080 這台')).not.toContain('192.0.2.1');
    expect(railway.clean('看 192.0.2.1:8080 這台')).not.toContain('8080');
    expect(railway.clean('看 https://example.invalid/x')).not.toContain('example.invalid');
    expect(railway.clean('看 foo.bar.example')).not.toContain('foo.bar.example');
    expect(railway.clean('看 1.0.28.example.invalid')).not.toContain('1.0.28');
    expect(railway.clean('token=abc123')).not.toContain('abc123');
    expect(railway.clean('api_key=abc123')).not.toContain('abc123');
  });
  test('最快那段字也要過遮蔽', () => {
    const r = railway.parse(mk([row('甲', '等 https://example.invalid 上架')]), at, at);
    expect(r.rows[0].dateText).toContain('（已遮）');
    expect(r.rows[0].dateText).not.toContain('example.invalid');
  });
});
