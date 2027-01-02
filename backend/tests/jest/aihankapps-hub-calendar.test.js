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
    // 第3項：卡住／結案卡上的留言（from＝to）不算重大，只有變成那一刻算
    expect(cal.isMajor(row({ from_status: 'blocked', to_status: 'blocked' }))).toBe(false);
    expect(cal.isMajor(row({ from_status: 'accepted', to_status: 'accepted' }))).toBe(false);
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
  test('月彙總在資料庫分日加總，只回數字', async () => {
    const capture = [];
    const pool = { query: async (sql, params) => {
      capture.push({ sql, params });
      if (sql.includes('DISTINCT')) return { rows: [{ actor: 'muse-30' }, { actor: 'muse-25' }] };
      if (sql.includes('AS status')) return { rows: [
        { day: '2027-01-02', status: '建立', n: 1 },
        { day: '2027-01-02', status: '卡住', n: 1 },
        { day: '2027-01-03', status: '留言', n: 1 }] };
      return { rows: [
        { day: '2027-01-02', total: 2, major: 1 },
        { day: '2027-01-03', total: 1, major: 0 }] };
    } };
    const out = await cal.monthSummary(pool, '2027-01', {});
    expect(out.total).toBe(3);
    expect(out.days['2027-01-02'].total).toBe(2);
    expect(out.days['2027-01-02'].major).toBe(1);
    expect(out.days['2027-01-02'].byStatus).toEqual({ '建立': 1, '卡住': 1 });
    expect(out.days['2027-01-03'].total).toBe(1);
    expect(out.agents).toEqual(['muse-25', 'muse-30']);
    // 三條都是彙總查詢，沒有把整月逐筆讀回來
    expect(capture).toHaveLength(3);
    capture.forEach(c => expect(c.sql).toMatch(/GROUP BY|DISTINCT/));
    expect(capture[0].sql).toContain("AT TIME ZONE 'Asia/Taipei'");
    expect(capture[0].sql).toContain('FILTER');
  });
  test('重大篩選查詢排除卡住／結案卡上的留言', async () => {
    const capture = [];
    await cal.dayEvents(fakePool([], capture), '2027-01-02', { status: 'major' });
    expect(capture[0].sql).toContain('e.from_status <> e.to_status');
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


// ---- 前端 hub-calendar.js（第1、2項舊版會失敗的測試）-------------------------
const fs = require('fs');
const path = require('path');
const FRONT_SRC = fs.readFileSync(
  path.join(__dirname, '../../aihankapps-hub/hub-calendar.js'), 'utf8');

function makeHost() {
  let html = '';
  const host = { q: null };
  Object.defineProperty(host, 'innerHTML', {
    get: () => html,
    set: (v) => {
      html = v;
      // 真 DOM 重畫會換掉搜尋框：每次 innerHTML 都產生新的 input
      const handlers = {};
      host.q = {
        value: '', selectionStart: null, selectionEnd: null, handlers,
        hasAttribute: (n) => n === 'data-cal-q',
        addEventListener: (t, fn) => { handlers[t] = fn; },
        focus() { global.document.activeElement = host.q; },
        setSelectionRange(a, b) { host.q.selectionStart = a; host.q.selectionEnd = b; },
      };
    },
  });
  host.querySelectorAll = () => [];
  host.querySelector = (sel) => (sel === '[data-cal-q]' ? host.q : null);
  return host;
}
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
function loadFront(fetchImpl) {
  global.window = { HubData: { ALERTS: [] }, scrollY: 0, scrollTo() {} };
  global.document = { contains: () => true, activeElement: null };
  global.fetch = fetchImpl;
  eval(FRONT_SRC); // eslint-disable-line no-eval
  return global.window.HubCalendar;
}
const jsonRes = (o) => Promise.resolve({ ok: true, json: () => Promise.resolve(o) });
const evRow = (id, title) => ({ id, at: Date.UTC(2027, 0, 2, 4, 0), source: 'board',
  type: '看板', kind: 'status', major: false, planned: false, agent: 'muse-25',
  taskId: 1619, title, status: '寫程式中', taskStatus: 'coding' });

describe('calendar front stale data (item 1)', () => {
  test('換日後舊日事件與件數不畫在新日期底下，失敗也不殘留', async () => {
    let dayImpl = () => jsonRes({ success: true, date: '2027-01-02',
      events: [evRow(1, '舊日事件標題')], total: 1, truncated: false });
    const HC = loadFront((url) => {
      const u = String(url);
      if (u.includes('/calendar/day')) return dayImpl();
      if (u.includes('/calendar?')) return jsonRes({ success: true, month: '2027-01',
        days: { '2027-01-02': { total: 1, major: 0 } }, agents: ['muse-25'], total: 1 });
      if (u.includes('muse-schedules')) return jsonRes({ muses: {} });
      return jsonRes({});
    });
    const S = HC._state;
    S.date = '2027-01-02'; S.month = '2027-01';
    const host = makeHost();
    const dispose = HC.mount(host);
    await flush();
    expect(host.innerHTML).toContain('舊日事件標題');
    // 換到 1/1，讀取一直不回來：標題換了，舊事件與舊件數不准還在
    dayImpl = () => new Promise(() => {});
    S.date = '2027-01-01';
    HC.mount(host); // 換日觸發重新讀取（同點日格路徑的 load）
    await flush();
    expect(host.innerHTML).toContain('1 月 1 日');
    expect(host.innerHTML).not.toContain('舊日事件標題');
    expect(host.innerHTML).toContain('讀取中');
    // 讀取失敗：顯示暫時讀不到，舊資料仍不殘留
    dayImpl = () => Promise.reject(new Error('down'));
    HC.mount(host);
    await flush();
    expect(host.innerHTML).not.toContain('舊日事件標題');
    expect(host.innerHTML).toContain('資料暫時讀不到');
    dispose();
  });
});

describe('calendar front search composition (item 2)', () => {
  test('注音組字中不送出，重畫後游標回到搜尋框', async () => {
    jest.useFakeTimers();
    try {
      const urls = [];
      const HC = loadFront((url) => {
        urls.push(String(url));
        const u = String(url);
        if (u.includes('/calendar/day')) return jsonRes({ success: true,
          date: '2027-01-02', events: [], total: 0, truncated: false });
        if (u.includes('/calendar?')) return jsonRes({ success: true,
          month: '2027-01', days: {}, agents: [], total: 0 });
        if (u.includes('muse-schedules')) return jsonRes({ muses: {} });
        return jsonRes({});
      });
      const S = HC._state;
      S.date = '2027-01-02'; S.month = '2027-01';
      const host = makeHost();
      const dispose = HC.mount(host);
      await flush();
      const q = host.q;
      q.focus();
      q.value = 'ㄩㄝˋ';
      q.selectionStart = 3; q.selectionEnd = 3;
      if (q.handlers.compositionstart) q.handlers.compositionstart();
      q.handlers.input({ isComposing: true });
      jest.advanceTimersByTime(1000);
      await flush();
      // 組字中：不送出、不重畫，框還是同一個
      expect(S.q).toBe('');
      expect(urls.some(u => u.includes('q='))).toBe(false);
      expect(host.q).toBe(q);
      // 組字完成才送出；重畫換了新框，焦點與游標要回到新框
      q.value = '月';
      q.selectionStart = 1; q.selectionEnd = 1;
      if (q.handlers.compositionend) q.handlers.compositionend();
      jest.advanceTimersByTime(400);
      await flush();
      expect(S.q).toBe('月');
      expect(host.q).not.toBe(q);
      expect(global.document.activeElement).toBe(host.q);
      expect(host.q.value).toBe('月');
      expect(host.q.selectionStart).toBe(1);
      dispose();
    } finally {
      jest.useRealTimers();
    }
  });
});
