'use strict';
// 看板卡 1619：月曆端點。假 pool 回固定列，驗分類／重大／台北日界／篩選參數化。
const cal = require('../../aihankapps-hub-calendar');

const row = (over) => Object.assign({
  id: 1, task_id: 10, actor: 'muse-25', from_status: null, to_status: 'open',
  at: new Date('2027-01-02T04:00:00Z'), title: '一般卡', priority: 'P2',
  task_status: 'coding', from_hank: false,
}, over);

describe('calendar classify', () => {
  test('建立／狀態變化／留言分類', () => {
    expect(cal.kindOf(row({}))).toBe('created');
    expect(cal.kindOf(row({ from_status: 'coding', to_status: 'reviewing' }))).toBe('status');
    expect(cal.kindOf(row({ from_status: 'coding', to_status: 'coding' }))).toBe('note');
  });
  test('重大：卡住／結案／Hank 新卡／P0；進行中不重大', () => {
    expect(cal.isMajor(row({ from_status: 'coding', to_status: 'blocked' }))).toBe(true);
    expect(cal.isMajor(row({ from_status: 'awaiting_acceptance', to_status: 'accepted' }))).toBe(true);
    expect(cal.isMajor(row({ from_hank: true }))).toBe(true);
    expect(cal.isMajor(row({ priority: 'P0' }))).toBe(true);
    expect(cal.isMajor(row({ from_status: 'claimed', to_status: 'coding' }))).toBe(false);
    expect(cal.isMajor(row({ from_status: 'coding', to_status: 'coding' }))).toBe(false);
  });
  test('presentEvent 狀態白話與預定旗標', () => {
    const ev = cal.presentEvent(row({ from_status: 'coding', to_status: 'awaiting_acceptance' }));
    expect(ev.status).toBe('等驗收');
    expect(ev.planned).toBe(false);
    expect(ev.source).toBe('board');
  });
});

describe('calendar taipei ranges', () => {
  test('月起訖是台北時間', () => {
    const r = cal.monthRange('2027-01');
    expect(new Date(r.from).toISOString()).toBe('2026-12-31T16:00:00.000Z');
    expect(new Date(r.to).toISOString()).toBe('2027-01-31T16:00:00.000Z');
    expect(r.days).toBe(31);
    expect(cal.monthRange('2027-13')).toBeNull();
    expect(cal.monthRange('x')).toBeNull();
  });
  test('日起訖與不存在的日期', () => {
    const r = cal.dayRange('2027-01-02');
    expect(new Date(r.from).toISOString()).toBe('2027-01-01T16:00:00.000Z');
    expect(r.to - r.from).toBe(86400000);
    expect(cal.dayRange('2027-02-30')).toBeNull();
  });
  test('台北日期跨 UTC 日界', () => {
    expect(cal.taipeiDate(Date.parse('2027-01-01T16:30:00Z'))).toBe('2027-01-02');
    expect(cal.taipeiDate(Date.parse('2027-01-01T15:30:00Z'))).toBe('2027-01-01');
  });
});

describe('calendar queries', () => {
  const fakePool = (rows, capture) => ({
    query: async (sql, params) => { if (capture) capture.push({ sql, params }); return { rows }; },
  });
  test('月彙總逐日總數／重大／agent 清單一致', async () => {
    const rows = [
      row({ id: 1, at: new Date('2027-01-01T17:00:00Z') }), // 台北 1/2 01:00
      row({ id: 2, actor: 'muse-30', from_status: 'coding', to_status: 'blocked', at: new Date('2027-01-02T04:00:00Z') }),
      row({ id: 3, actor: 'muse-30', from_status: 'coding', to_status: 'coding', at: new Date('2027-01-03T04:00:00Z') }),
    ];
    const out = await cal.monthSummary(fakePool(rows), '2027-01', {});
    expect(out.total).toBe(3);
    expect(out.days['2027-01-02'].total).toBe(2);
    expect(out.days['2027-01-02'].major).toBe(1);
    expect(out.days['2027-01-03'].total).toBe(1);
    expect(out.agents).toEqual(['muse-25', 'muse-30']);
  });
  test('篩選走參數化，不拼輸入進 SQL', async () => {
    const capture = [];
    await cal.dayEvents(fakePool([], capture), '2027-01-02',
      { agent: "muse-25' OR 1=1 --", status: 'stuck', q: '月曆%' });
    expect(capture[0].sql).not.toContain('OR 1=1');
    expect(capture[0].params).toContain("muse-25' OR 1=1 --");
    expect(capture[0].params).toContain('%月曆\\%%');
    expect(capture[0].sql).toContain('e.actor = $');
  });
  test('當日截斷旗標', async () => {
    const many = Array.from({ length: cal.DAY_LIMIT + 1 }, (_, i) => row({ id: i + 1 }));
    const out = await cal.dayEvents(fakePool(many), '2027-01-02', {});
    expect(out.truncated).toBe(true);
    expect(out.events).toHaveLength(cal.DAY_LIMIT);
  });
  test('壞月份／日期回 null', async () => {
    expect(await cal.monthSummary(fakePool([]), 'bad', {})).toBeNull();
    expect(await cal.dayEvents(fakePool([]), 'bad', {})).toBeNull();
  });
});
