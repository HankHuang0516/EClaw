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
  test('當日分段：完整總數與列出筆數分開，nextOffset 續讀（Mac 第2項）', async () => {
    const many = Array.from({ length: cal.DAY_LIMIT }, (_, i) => row({ id: i + 1 }));
    const pool = { query: async (sql) => (sql.includes('COUNT(*)')
      ? { rows: [{ total: 6123, major: 45, notes: 5000 }] } : { rows: many }) };
    const out = await cal.dayEvents(pool, '2027-01-02', { mode: 'all' });
    expect(out.truncated).toBe(true);
    expect(out.events).toHaveLength(cal.DAY_LIMIT);
    expect(out.total).toBe(6123);
    expect(out.listed).toBe(cal.DAY_LIMIT);
    expect(out.major).toBe(45);
    expect(out.noteCount).toBe(5000);
    expect(out.nextOffset).toBe(cal.DAY_LIMIT);
  });
  test('精簡模式伺服器不回留言只回件數，晚上重大不被截（Mac 第2項）', async () => {
    const capture = [];
    const pool = { query: async (sql, params) => {
      capture.push({ sql, params });
      if (sql.includes('COUNT(*)')) return { rows: [{ total: 6224, major: 109, notes: 5500 }] };
      return { rows: Array.from({ length: 724 }, (_, i) => row({ id: i + 1,
        from_status: 'coding', to_status: i === 723 ? 'blocked' : 'reviewing' })) };
    } };
    const out = await cal.dayEvents(pool, '2027-01-01', { mode: 'important' });
    expect(capture[0].sql).toContain('AND NOT (e.from_status IS NOT NULL');
    expect(out.mode).toBe('important');
    expect(out.total).toBe(6224);
    expect(out.major).toBe(109);
    expect(out.noteCount).toBe(5500);
    expect(out.nextOffset).toBeNull(); // 非留言 724 件一段讀完
    expect(out.events).toHaveLength(724);
    expect(out.events[723].major).toBe(true); // 晚上那件重大在列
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
      if (u.includes('muse-schedules')) return jsonRes({ success: true, schedules: { at: 0, muses: {} } });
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
        if (u.includes('muse-schedules')) return jsonRes({ success: true, schedules: { at: 0, muses: {} } });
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

// ---- Dot 必修第1、2、4、8項連續情境（舊版會失敗）-----------------------------
const evAt = (id, title, hour) => Object.assign(evRow(id, title),
  { at: Date.UTC(2027, 0, 2, hour - 8, 0) });
function frontWith(dayImpl, extra) {
  return loadFront((url) => {
    const u = String(url);
    if (u.includes('/calendar/day')) return dayImpl();
    if (u.includes('/calendar?')) return jsonRes({ success: true, month: '2027-01',
      days: (extra && extra.days) || { '2027-01-02': { total: 1, major: 0 } },
      agents: ['muse-25'], total: 1 });
    if (u.includes('muse-schedules')) return (extra && extra.sched) || jsonRes({ success: true, schedules: { at: 0, muses: {} } });
    if (u.includes('mac-queue')) return (extra && extra.mac) ||
      jsonRes({ success: true, mac: { '組': [
        { '名稱': '組一', '排隊': [], '正在做': [], '最近': [] },
        { '名稱': '組二', '排隊': [], '正在做': [], '最近': [] },
        { '名稱': '組三', '排隊': [], '正在做': [], '最近': [] },
      ] } });
    return jsonRes({});
  });
}

describe('calendar front dot item 1 reload failure', () => {
  test('同條件先成功再重讀失敗：舊事件與舊件數不殘留', async () => {
    let impl = () => jsonRes({ success: true, date: '2027-01-02',
      events: [evRow(1, '先成功事件')], total: 1, major: 0, listed: 1, truncated: false });
    const HC = frontWith(() => impl());
    const S = HC._state;
    S.date = '2027-01-02'; S.month = '2027-01';
    const host = makeHost();
    const dispose = HC.mount(host);
    await flush();
    expect(host.innerHTML).toContain('先成功事件');
    expect(host.innerHTML).toContain('共 1 件');
    impl = () => Promise.reject(new Error('down'));
    HC._load(); // 同條件重新讀取
    await flush();
    expect(host.innerHTML).not.toContain('先成功事件');
    expect(host.innerHTML).not.toContain('共 1 件');
    expect(host.innerHTML).toContain('資料暫時讀不到');
    dispose();
  });
  test('排程查詢失敗標件數不完整，不當 0 件', async () => {
    const HC = frontWith(
      () => jsonRes({ success: true, date: '2027-01-02', events: [],
        total: 0, major: 0, listed: 0, truncated: false }),
      { days: {}, sched: Promise.reject(new Error('sched down')) });
    const S = HC._state;
    S.date = '2027-01-02'; S.month = '2027-01';
    const host = makeHost();
    const dispose = HC.mount(host);
    await flush();
    expect(host.innerHTML).toContain('件數不完整（排程讀不到，不當 0 件）');
    expect(host.innerHTML).not.toContain('共 0 件');
    dispose();
  });
});

describe('calendar front dot item 2 composition async', () => {
  test('組字中非同步返回不換輸入框；text 型別可定位游標', async () => {
    jest.useFakeTimers();
    try {
      const HC = frontWith(() => jsonRes({ success: true, date: '2027-01-02',
        events: [], total: 0, major: 0, listed: 0, truncated: false }), { days: {} });
      const S = HC._state;
      S.date = '2027-01-02'; S.month = '2027-01';
      const host = makeHost();
      const dispose = HC.mount(host);
      await flush();
      expect(host.innerHTML).toContain('type="text"');
      expect(host.innerHTML).toContain('data-cal-q');
      const q = host.q;
      q.focus();
      q.value = 'ㄩㄝ';
      q.selectionStart = 2; q.selectionEnd = 2;
      q.handlers.compositionstart();
      HC._load(); // 先前的非同步請求此時返回
      await flush();
      expect(host.q).toBe(q); // 輸入框沒被換掉
      q.value = '月曆';
      q.selectionStart = 2; q.selectionEnd = 2;
      q.handlers.compositionend();
      jest.advanceTimersByTime(400);
      await flush();
      expect(S.q).toBe('月曆');
      expect(global.document.activeElement).toBe(host.q);
      expect(host.q.value).toBe('月曆');
      expect(host.q.selectionStart).toBe(2);
      dispose();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('calendar front dot item 4 now line at night', () => {
  const NOW3 = Date.UTC(2027, 0, 1, 19, 0); // 台北 2027-01-02 03:00
  test('凌晨展開：現在線在 01:00 與 05:00 之間；收合在夜間框內；空日也有', async () => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(NOW3);
    try {
      const HC = frontWith(() => jsonRes({ success: true, date: '2027-01-02',
        events: [evAt(1, '一點事件', 1), evAt(2, '五點事件', 5), evAt(3, '九點事件', 9)],
        total: 3, major: 0, listed: 3, truncated: false }),
        { days: { '2027-01-02': { total: 3, major: 0 } } });
      const S = HC._state;
      S.date = '2027-01-02'; S.month = '2027-01'; S.density = 'all'; S.nightOpen = true;
      const host = makeHost();
      const dispose = HC.mount(host);
      await flush();
      const html = host.innerHTML;
      expect(html.indexOf('現在 03:00')).toBeGreaterThan(html.indexOf('一點事件'));
      expect(html.indexOf('現在 03:00')).toBeLessThan(html.indexOf('五點事件'));
      // 收合：現在線仍在夜間框內、九點事件之前
      S.nightOpen = false;
      HC._paint();
      const html2 = host.innerHTML;
      expect(html2).toContain('現在 03:00');
      expect(html2.indexOf('現在 03:00')).toBeLessThan(html2.indexOf('九點事件'));
      expect(html2.indexOf('現在 03:00')).toBeGreaterThan(html2.indexOf('夜間 00:00'));
      dispose();
      // 空日：現在線照畫
      const HC2 = frontWith(() => jsonRes({ success: true, date: '2027-01-02',
        events: [], total: 0, major: 0, listed: 0, truncated: false }), { days: {} });
      const S2 = HC2._state;
      S2.date = '2027-01-02'; S2.month = '2027-01';
      const host2 = makeHost();
      const dispose2 = HC2.mount(host2);
      await flush();
      expect(host2.innerHTML).toContain('這天沒有事件');
      expect(host2.innerHTML).toContain('現在 03:00');
      dispose2();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('calendar front dot item 8 truncated totals', () => {
  test('標題顯示完整總數與目前列出，與月曆格一致', async () => {
    const HC = frontWith(() => jsonRes({ success: true, date: '2027-01-02',
      events: [evRow(1, '列出事件')], total: 6123, major: 45, listed: 1, truncated: true }),
      { days: { '2027-01-02': { total: 6123, major: 45 } } });
    const S = HC._state;
    S.date = '2027-01-02'; S.month = '2027-01';
    const host = makeHost();
    const dispose = HC.mount(host);
    await flush();
    expect(host.innerHTML).toContain('共 6123 件，目前列出 1 件');
    expect(host.innerHTML).toContain('6123件'); // 月曆格完整總數
    expect(host.innerHTML).toContain('◆重大 45');
    expect(host.innerHTML).toContain('當日看板事件共 6123 件，目前列出 1 件');
    dispose();
  });
});

describe('calendar front dot item 1 schedule loading and stale response', () => {
  test('只篩排程、請求未返回：顯示讀取中，件數待定，不顯示共 0 件', async () => {
    let resolveSched;
    const schedPending = new Promise((r) => { resolveSched = r; });
    const HC = frontWith(
      () => jsonRes({ success: true, date: '2027-01-02', events: [],
        total: 0, major: 0, listed: 0, truncated: false }),
      { days: {}, sched: schedPending });
    const S = HC._state;
    S.date = '2027-01-02'; S.month = '2027-01'; S.type = '排程';
    const host = makeHost();
    const dispose = HC.mount(host);
    await flush();
    expect(host.innerHTML).toContain('讀取中');
    expect(host.innerHTML).toContain('件數待定');
    expect(host.innerHTML).not.toContain('共 0 件');
    expect(host.innerHTML).not.toContain('篩選後沒有事件');
    resolveSched({ ok: true, json: () => Promise.resolve({ success: true, schedules: { at: 0, muses: {} } }) });
    await flush();
    expect(host.innerHTML).toContain('共 0 件');
    dispose();
  });
  test('新請求成功顯示後，較早的排程失敗回應不得清掉新資料', async () => {
    const calls = [];
    const HC = loadFront((url) => {
      const u = String(url);
      if (u.includes('/calendar/day')) return jsonRes({ success: true,
        date: '2027-01-02', events: [], total: 0, major: 0, listed: 0, truncated: false });
      if (u.includes('/calendar?')) return jsonRes({ success: true, month: '2027-01',
        days: {}, agents: [], total: 0 });
      if (u.includes('muse-schedules')) {
        return new Promise((resolve, reject) => calls.push({ resolve, reject }));
      }
      return jsonRes({});
    });
    const S = HC._state;
    S.date = '2027-01-02'; S.month = '2027-01'; S.type = '排程';
    const host = makeHost();
    const dispose = HC.mount(host); // 第 1 次排程請求（較早、最後才失敗）
    await flush();
    HC._load(); // 第 2 次排程請求（較新、先成功）
    await flush();
    expect(calls.length).toBe(2);
    const at = Date.UTC(2027, 0, 2, 2, 0); // 台北 10:00
    calls[1].resolve({ ok: true, json: () => Promise.resolve({ success: true,
      schedules: { at: 0, muses: {
      'muse-25': { readAt: at, items: [{ what: '新排程事件', on: true, lastAt: at,
        last: '成功', rule: '每天 10:00' }] },
    } } }) });
    await flush();
    expect(host.innerHTML).toContain('新排程事件');
    expect(host.innerHTML).toContain('共 1 件');
    calls[0].reject(new Error('stale sched down')); // 過時失敗回應
    await flush();
    HC._paint(); // 下一次重畫（現在線每分鐘）也不准把新資料畫掉
    expect(host.innerHTML).toContain('新排程事件');
    expect(host.innerHTML).toContain('共 1 件');
    expect(host.innerHTML).not.toContain('件數不完整');
    dispose();
  });
});

// ---- Mac event 60012 五項（舊版會失敗）---------------------------------------
const schedRes = (muses) => jsonRes({ success: true, schedules: { at: 0, muses } });
const NOW18 = Date.UTC(2027, 0, 2, 10, 0); // 台北 2027-01-02 18:00

describe('calendar front mac item 1 schedule shape', () => {
  test('正式形狀 j.schedules：今晚預定看得到；舊形狀寫排程讀不到不當 0', async () => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(NOW18);
    try {
      const muses = { 'muse-7': { readAt: NOW18, items: [
        { what: '晚間發文', on: true, rule: '每天下午8:10', lastAt: null, nextAt: Date.UTC(2027, 0, 2, 12, 10) },
        { what: '晚間巡檢', on: true, rule: '每天下午8:50', lastAt: null, nextAt: Date.UTC(2027, 0, 2, 12, 50) },
      ] } };
      const HC = frontWith(() => jsonRes({ success: true, date: '2027-01-02',
        events: [], total: 0, major: 0, noteCount: 0, listed: 0, truncated: false }),
        { days: {}, sched: schedRes(muses) });
      const S = HC._state;
      S.date = '2027-01-02'; S.month = '2027-01';
      const host = makeHost();
      const dispose = HC.mount(host);
      await flush();
      expect(host.innerHTML).toContain('20:10');
      expect(host.innerHTML).toContain('晚間發文');
      expect(host.innerHTML).toContain('20:50');
      expect(host.innerHTML).toContain('晚間巡檢');
      expect(host.innerHTML).toContain('預定 2');
      dispose();
      // 舊版假資料形狀（少包一層）＝形狀不對：排程讀不到，不顯示預定 0 冒充完整
      const HC2 = frontWith(() => jsonRes({ success: true, date: '2027-01-02',
        events: [], total: 0, major: 0, noteCount: 0, listed: 0, truncated: false }),
        { days: {}, sched: jsonRes({ muses }) });
      const S2 = HC2._state;
      S2.date = '2027-01-02'; S2.month = '2027-01';
      const host2 = makeHost();
      const dispose2 = HC2.mount(host2);
      await flush();
      expect(host2.innerHTML).toContain('排程讀不到');
      expect(host2.innerHTML).toContain('件數不完整');
      expect(host2.innerHTML).not.toContain('晚間發文');
      dispose2();
    } finally { spy.mockRestore(); }
  });
});

describe('calendar front mac item 2 segmented day', () => {
  test('看全部依 offset 分段讀完，晚上事件不見不了；精簡留言只計件數', async () => {
    const urls = [];
    const HC = loadFront((url) => {
      const u = String(url); urls.push(u);
      if (u.includes('/calendar/day')) {
        if (u.includes('offset=5000')) return jsonRes({ success: true, date: '2027-01-01',
          mode: 'all', events: [Object.assign(evAt(2, '晚上重大事件', 23), { at: Date.UTC(2027, 0, 1, 15, 0) })], total: 6224, major: 109,
          noteCount: 5500, listed: 1, offset: 5000, nextOffset: null, truncated: false });
        return jsonRes({ success: true, date: '2027-01-01', mode: 'all',
          events: [Object.assign(evAt(1, '早上事件', 9), { at: Date.UTC(2027, 0, 1, 1, 0) })], total: 6224, major: 109, noteCount: 5500,
          listed: 1, offset: 0, nextOffset: 5000, truncated: true });
      }
      if (u.includes('/calendar?')) return jsonRes({ success: true, month: '2027-01',
        days: { '2027-01-01': { total: 6224, major: 109 } }, agents: [], total: 6224 });
      if (u.includes('muse-schedules')) return schedRes({});
      return jsonRes({});
    });
    const S = HC._state;
    S.date = '2027-01-01'; S.month = '2027-01'; S.density = 'all';
    const host = makeHost();
    const dispose = HC.mount(host);
    await flush(); await flush();
    expect(urls.some(u => u.includes('mode=all') && u.includes('offset=5000'))).toBe(true);
    expect(host.innerHTML).toContain('早上事件');
    expect(host.innerHTML).toContain('晚上重大事件');
    dispose();
    const HC2 = frontWith(() => jsonRes({ success: true, date: '2027-01-01',
      mode: 'important', events: [Object.assign(evAt(3, '非留言事件', 22), { at: Date.UTC(2027, 0, 1, 14, 0) })], total: 5501, major: 109,
      noteCount: 5500, listed: 1, offset: 0, nextOffset: null, truncated: false }),
      { days: { '2027-01-01': { total: 5501, major: 109 } } });
    const S2 = HC2._state;
    S2.date = '2027-01-01'; S2.month = '2027-01'; S2.density = 'important';
    const host2 = makeHost();
    const dispose2 = HC2.mount(host2);
    await flush();
    expect(host2.innerHTML).toContain('留言 5500 件已聚合');
    expect(host2.innerHTML).toContain('非留言事件');
    dispose2();
  });
});

describe('calendar front mac item 3 recurring schedules', () => {
  test('每小時一行彙總、每週／每月／一次照日期', async () => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(NOW18);
    try {
      const HC = frontWith(() => jsonRes({ success: true, date: '2027-01-02',
        events: [], total: 0, major: 0, noteCount: 0, listed: 0, truncated: false }),
        { days: {} });
      const S = HC._state;
      S.date = '2027-01-02'; S.month = '2027-01';
      S.schedules = { muses: { 'muse-25': { items: [
        { what: '每小時巡檢', on: true, rule: '每小時', lastAt: null,
          nextAt: Date.UTC(2027, 0, 2, 10, 12) }, // 台北 18:12
        { what: '每週工作', on: true, rule: '每週星期日下午7:00', lastAt: null,
          nextAt: Date.UTC(2027, 0, 3, 11, 0) },
        { what: '每月工作', on: true, rule: '每月 15 日 上午8:30', lastAt: null,
          nextAt: Date.UTC(2027, 0, 15, 0, 30) },
        { what: '一次工作', on: true, once: true, rule: '只跑一次', lastAt: null,
          nextAt: Date.UTC(2027, 0, 5, 1, 0) },
      ] } } };
      const evs = HC._scheduleEvents().filter(e => e.planned);
      const byTitle = (t) => evs.filter(e => e.title === t);
      const hourlyToday = byTitle('每小時巡檢')
        .filter(e => HC._dateStr(e.at) === '2027-01-02');
      expect(hourlyToday).toHaveLength(1); // 一行彙總，不展成 6 行
      expect(hourlyToday[0].detail).toContain('每小時｜下次 18:12｜今天還有 6 次');
      expect(byTitle('每週工作').map(e => HC._dateStr(e.at)))
        .toEqual(['2027-01-03', '2027-01-10', '2027-01-17', '2027-01-24', '2027-01-31']);
      expect(byTitle('每月工作').map(e => HC._dateStr(e.at))).toEqual(['2027-01-15']);
      expect(byTitle('一次工作').map(e => HC._dateStr(e.at))).toEqual(['2027-01-05']);
    } finally { spy.mockRestore(); }
  });
});

describe('calendar front mac item 4 and 5 cell short and alert major', () => {
  test('月曆格短寫不切字；Mac 處理中不標重大、要 Hank 才標', async () => {
    const HC = frontWith(() => jsonRes({ success: true, date: '2027-01-02',
      events: [], total: 0, major: 0, noteCount: 0, listed: 0, truncated: false }),
      { days: { '2027-01-02': { total: 6228, major: 113 } } });
    const S = HC._state;
    S.date = '2027-01-02'; S.month = '2027-01';
    const host = makeHost();
    const dispose = HC.mount(host);
    await flush();
    expect(host.innerHTML).toContain('◆113</span>');
    expect(host.innerHTML).toContain('6228件</span>');
    expect(host.innerHTML).not.toContain('◆113重大');
    expect(host.innerHTML).not.toContain('共6228件');
    global.window.HubData.ALERTS = [
      { ref: 'a1', since: Date.UTC(2027, 0, 2, 4, 0), title: 'Mac 處理中：內部工作',
        triage: { state: 'human', working: true } },
      { ref: 'a2', since: Date.UTC(2027, 0, 2, 5, 0), title: '待 Hank 裁決：某事',
        triage: { state: 'human', working: false } },
    ];
    expect(HC._alertEvents().map(e => e.major)).toEqual([false, true]);
    dispose();
  });
  test('Mac 排隊來源接上：正在做／最近列入，排隊件數寫來源', async () => {
    const HC = loadFront((url) => {
      const u = String(url);
      if (u.includes('/calendar/day')) return jsonRes({ success: true, date: '2027-01-02',
        events: [], total: 0, major: 0, noteCount: 0, listed: 0, truncated: false });
      if (u.includes('/calendar?')) return jsonRes({ success: true, month: '2027-01',
        days: {}, agents: [], total: 0 });
      if (u.includes('muse-schedules')) return schedRes({});
      if (u.includes('mac-queue')) return jsonRes({ success: true, mac: { '組': [
        { '名稱': '組一', '排隊': [{}, {}],
          '正在做': [{ '名稱': 'Mac 正在做的工作', '開始': '2027-01-02T12:00:00+08:00', '卡號': 1619 }],
          '最近': [{ '名稱': 'Mac 最近完成', '時間': '2027-01-02T11:00:00+08:00', '結果': '做了' }] },
        { '名稱': '組二', '排隊': [], '正在做': [], '最近': [] },
        { '名稱': '組三', '排隊': [], '正在做': [], '最近': [] },
      ] } });
      return jsonRes({});
    });
    const S = HC._state;
    S.date = '2027-01-02'; S.month = '2027-01';
    const host = makeHost();
    const dispose = HC.mount(host);
    await flush();
    expect(host.innerHTML).toContain('Mac 正在做的工作');
    expect(host.innerHTML).toContain('Mac 最近完成');
    expect(host.innerHTML).toContain('排隊中 2 件沒有預定時刻');
    dispose();
  });
});

// ---- Dot event 60167 三項（舊版會失敗）---------------------------------------
describe('calendar front dot 60167 item 1 source shape incomplete', () => {
  test('muses 為陣列不當成功；Mac 查詢失敗同樣標件數不完整', async () => {
    const emptyDay = () => jsonRes({ success: true, date: '2027-01-02',
      events: [], total: 0, major: 0, noteCount: 0, listed: 0, truncated: false });
    const HC = frontWith(emptyDay, { days: {},
      sched: jsonRes({ success: true, schedules: { at: 0, muses: [] } }) });
    const S = HC._state;
    S.date = '2027-01-02'; S.month = '2027-01';
    const host = makeHost();
    const dispose = HC.mount(host);
    await flush();
    expect(host.innerHTML).toContain('件數不完整（排程讀不到，不當 0 件）');
    expect(host.innerHTML).not.toContain('共 0 件');
    dispose();
    const HC2 = frontWith(emptyDay, { days: {},
      mac: Promise.reject(new Error('mac down')) });
    const S2 = HC2._state;
    S2.date = '2027-01-02'; S2.month = '2027-01';
    const host2 = makeHost();
    const dispose2 = HC2.mount(host2);
    await flush();
    expect(host2.innerHTML).toContain('件數不完整（Mac 讀不到，不當 0 件）');
    expect(host2.innerHTML).not.toContain('共 0 件');
    dispose2();
    // Mac 形狀不對（組別缺陣列）同樣不完整，不顯示完整 0 件
    const HC3 = frontWith(emptyDay, { days: {},
      mac: jsonRes({ success: true, mac: { '組': [{ '名稱': '組一' }] } }) });
    const S3 = HC3._state;
    S3.date = '2027-01-02'; S3.month = '2027-01'; S3.type = 'Mac';
    const host3 = makeHost();
    const dispose3 = HC3.mount(host3);
    await flush();
    expect(host3.innerHTML).toContain('件數不完整（Mac 讀不到，不當 0 件）');
    expect(host3.innerHTML).not.toContain('共 0 件');
    dispose3();
  });
});

describe('calendar front dot 60167 item 2 note aggregation', () => {
  test('全天只有 3 則留言顯示聚合列；精簡篩選留言顯示伺服器回的那件', async () => {
    const HC = frontWith(() => jsonRes({ success: true, date: '2027-01-02',
      mode: 'important', events: [], total: 3, major: 0, noteCount: 3,
      listed: 0, truncated: false }),
      { days: { '2027-01-02': { total: 3, major: 0 } } });
    const S = HC._state;
    S.date = '2027-01-02'; S.month = '2027-01'; S.density = 'important';
    const host = makeHost();
    const dispose = HC.mount(host);
    await flush();
    expect(host.innerHTML).toContain('共 3 件');
    expect(host.innerHTML).toContain('留言 3 件已聚合（精簡模式）・點此看全部');
    expect(host.innerHTML).not.toContain('這天沒有事件');
    expect(host.innerHTML).not.toContain('目前列出 0 件');
    dispose();
    const note = Object.assign(evAt(9, '唯一留言事件', 10),
      { kind: 'note', status: '留言' });
    const HC2 = frontWith(() => jsonRes({ success: true, date: '2027-01-02',
      mode: 'all', events: [note], total: 1, major: 0, noteCount: 1,
      listed: 1, truncated: false }),
      { days: { '2027-01-02': { total: 1, major: 0 } } });
    const S2 = HC2._state;
    S2.date = '2027-01-02'; S2.month = '2027-01';
    S2.density = 'important'; S2.status = 'note';
    const host2 = makeHost();
    const dispose2 = HC2.mount(host2);
    await flush();
    expect(host2.innerHTML).toContain('共 1 件');
    expect(host2.innerHTML).toContain('唯一留言事件');
    expect(host2.innerHTML).not.toContain('篩選後沒有事件');
    dispose2();
  });
});

describe('calendar front dot 60167 item 3 freq rule format and nextAt', () => {
  test('每 15 分鐘空格格式展開彙總；nextAt 明天的每小時不倒推今天', async () => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(NOW18);
    try {
      const HC = frontWith(() => jsonRes({ success: true, date: '2027-01-02',
        events: [], total: 0, major: 0, noteCount: 0, listed: 0, truncated: false }),
        { days: {} });
      const S = HC._state;
      S.date = '2027-01-02'; S.month = '2027-01';
      expect(HC._ruleOf({ rule: '每 15 分鐘' })).toEqual({ kind: 'freq', everyMin: 15 });
      expect(HC._ruleOf({ rule: '每 2 小時' })).toEqual({ kind: 'freq', everyMin: 120 });
      S.schedules = { muses: { 'muse-25': { items: [
        { what: '空格格式接力', on: true, rule: '每 15 分鐘', lastAt: null,
          nextAt: Date.UTC(2027, 0, 2, 10, 15) }, // 台北 18:15
        { what: '明天才開始每小時', on: true, rule: '每小時', lastAt: null,
          nextAt: Date.UTC(2027, 0, 3, 4, 0) }, // 台北 2027-01-03 12:00
      ] } } };
      const evs = HC._scheduleEvents().filter(e => e.planned);
      const relayToday = evs.filter(e => e.title === '空格格式接力' &&
        HC._dateStr(e.at) === '2027-01-02');
      expect(relayToday).toHaveLength(1);
      expect(relayToday[0].detail).toContain('每 15 分鐘｜下次 18:15｜今天還有 23 次');
      const tomorrowHourly = evs.filter(e => e.title === '明天才開始每小時');
      expect(tomorrowHourly.filter(e => HC._dateStr(e.at) === '2027-01-02'))
        .toHaveLength(0); // 不倒推今天還有 6 次
      const jan3 = tomorrowHourly.filter(e => HC._dateStr(e.at) === '2027-01-03');
      expect(jan3).toHaveLength(1);
      expect(jan3[0].at).toBe(Date.UTC(2027, 0, 3, 4, 0)); // 以真正 nextAt 為最早
      expect(jan3[0].detail).toContain('下次 12:00');
    } finally { spy.mockRestore(); }
  });
});

// ---- Dot event 60296 剩第1項兩負控（舊版會失敗）-----------------------------
describe('calendar front dot 60296 item 1 unread muse and mac groups', () => {
  test('未讀取 muse 保留已讀資料但標不完整；Mac 空組陣列不判成功 0 件', async () => {
    const emptyDay = () => jsonRes({ success: true, date: '2027-01-02',
      events: [], total: 0, major: 0, noteCount: 0, listed: 0, truncated: false });
    // (1) 一個已讀 muse（今晚預定照列）＋一個未讀取 muse
    //     （正式契約 readAt=null、why=未讀取、items=[]）：不可顯示完整件數。
    const HC = frontWith(emptyDay, { days: {}, sched: schedRes({
      'muse-7': { readAt: NOW18, items: [
        { what: '已讀排程事件', on: true, rule: '每天下午8:10',
          lastAt: null, nextAt: Date.UTC(2027, 0, 2, 12, 10) },
      ] },
      'muse-9': { readAt: null, why: '未讀取', items: [] },
    }) });
    const S = HC._state;
    S.date = '2027-01-02'; S.month = '2027-01';
    const host = makeHost();
    const dispose = HC.mount(host);
    await flush();
    expect(host.innerHTML).toContain('已讀排程事件'); // 已讀資料保留
    expect(host.innerHTML).toContain('件數不完整（排程有 1 個 muse 未讀取，不當 0 件）');
    expect(host.innerHTML).not.toContain('共 1 件＝實際'); // 統計列不冒充完整總數（月曆格 aria 件數除外）
    dispose();
    // 全部未讀取、當日無其他事件：也不可顯示完整 0 件
    const HC0 = frontWith(emptyDay, { days: {}, sched: schedRes({
      'muse-9': { readAt: null, why: '未讀取', items: [] },
    }) });
    const S0 = HC0._state;
    S0.date = '2027-01-02'; S0.month = '2027-01';
    const host0 = makeHost();
    const dispose0 = HC0.mount(host0);
    await flush();
    expect(host0.innerHTML).toContain('件數不完整（排程有 1 個 muse 未讀取，不當 0 件）');
    expect(host0.innerHTML).not.toContain('共 0 件');
    dispose0();
    // (2) Mac 空組陣列：正式契約須三個不同組別，不可判成功 0 件
    const HC2 = frontWith(emptyDay, { days: {},
      mac: jsonRes({ success: true, mac: { '組': [] } }) });
    const S2 = HC2._state;
    S2.date = '2027-01-02'; S2.month = '2027-01';
    const host2 = makeHost();
    const dispose2 = HC2.mount(host2);
    await flush();
    expect(host2.innerHTML).toContain('件數不完整（Mac 讀不到，不當 0 件）');
    expect(host2.innerHTML).not.toContain('共 0 件');
    dispose2();
    // Mac 三組但名稱重複（非三個不同組別）同樣不完整
    const dup = { '名稱': '組一', '排隊': [], '正在做': [], '最近': [] };
    const HC3 = frontWith(emptyDay, { days: {},
      mac: jsonRes({ success: true, mac: { '組': [dup, dup,
        { '名稱': '組三', '排隊': [], '正在做': [], '最近': [] }] } }) });
    const S3 = HC3._state;
    S3.date = '2027-01-02'; S3.month = '2027-01';
    const host3 = makeHost();
    const dispose3 = HC3.mount(host3);
    await flush();
    expect(host3.innerHTML).toContain('件數不完整（Mac 讀不到，不當 0 件）');
    expect(host3.innerHTML).not.toContain('共 0 件');
    dispose3();
  });
});

// ---- 看板卡 1628 Mac 叫醒（舊版會失敗）---------------------------------------
// 假卡號／假名稱，形狀照卡面樣本（at/muses/macWakes 並排，時間毫秒）。
describe('mac wakes ingest (board 1628)', () => {
  const ops = require('../../aihankapps-hub-ops');
  const AT = Date.UTC(2027, 0, 2, 10, 0); // 台北 18:00
  const muses = { 'muse-7': { readAt: AT, why: null, items: [
    { name: '假排程', what: '假工作', platforms: ['假平台'], social: true,
      kind: null, card: 1234, rule: '每天下午8:10', once: false, on: true,
      nextAt: AT + 3600000, lastAt: null, last: null }] } };
  const wake = (over) => Object.assign({ muse: 'muse-1', name: '假平台｜假叫醒工作',
    platforms: ['假平台'], card: 1234, rule: '每天下午8:10', once: false, on: true,
    nextAt: AT + 3600000, lastAt: null, last: null }, over);
  test('樣本形狀收得下，原樣帶出；muses 數字不變、不併進排程', () => {
    const without = ops.cleanMuseSchedules({ at: AT, muses });
    const withWakes = ops.cleanMuseSchedules({ at: AT, muses, macWakes: [
      wake({}), wake({ name: '假平台｜已做工作', rule: '每天下午2:50',
        nextAt: AT + 86400000, lastAt: AT - 3600000, last: '做成' }),
      wake({ muse: 'muse-30', name: '假一次工作', platforms: [], card: 1235,
        rule: '只跑一次', once: true, on: false, nextAt: null,
        lastAt: AT - 7200000, last: '做了但 0 則' }),
    ] });
    expect(withWakes.macWakes).toHaveLength(3);
    expect(withWakes.macWakes[0]).toEqual(wake({}));
    expect(withWakes.macWakes[1].last).toBe('做成');
    // 排程頁／每人幾支／社群總表看的是 muses：改前改後完全一樣
    expect(withWakes.muses).toEqual(without.muses);
    expect(withWakes.muses['muse-7'].items).toHaveLength(1);
    expect(without.macWakes).toBeUndefined();
  });
  test('沒有這一組／整組壞掉／單筆壞掉：muses 照收，壞筆丟掉', () => {
    expect(ops.cleanMuseSchedules({ at: AT, muses }).muses).toEqual(
      ops.cleanMuseSchedules({ at: AT, muses, macWakes: '壞掉' }).muses);
    expect(ops.cleanMuseSchedules({ at: AT, muses, macWakes: '壞掉' }).macWakes)
      .toBeUndefined();
    expect(ops.cleanMuseSchedules({ at: AT, muses, macWakes: { x: 1 } }).macWakes)
      .toBeUndefined();
    const out = ops.cleanMuseSchedules({ at: AT, muses, macWakes: [
      wake({}), null, '壞', wake({ muse: '不是席位' }),
      wake({ last: '奇怪結果', lastAt: AT }), wake({ card: -1 }),
      wake({ name: '假平台｜第二筆好的' }),
    ] });
    expect(out.macWakes.map(w => w.name)).toEqual(
      ['假平台｜假叫醒工作', '假平台｜第二筆好的']);
    expect(out.muses['muse-7'].items).toHaveLength(1);
    // 空陣列是「收到這一組」，原樣帶出（前端寫更新時間，不寫還沒接）
    expect(ops.cleanMuseSchedules({ at: AT, muses, macWakes: [] }).macWakes)
      .toEqual([]);
    // 最多 60 筆
    const many = ops.cleanMuseSchedules({ at: AT, muses,
      macWakes: Array.from({ length: 70 }, (_, i) => wake({ name: '假工作' + i })) });
    expect(many.macWakes).toHaveLength(60);
  });
});

describe('calendar front mac wakes (board 1628)', () => {
  const wakeAt = (hour, over) => Object.assign({ muse: 'muse-1',
    name: '假平台｜假叫醒工作', platforms: ['假平台'], card: 1234,
    rule: '每天', once: false, on: true, nextAt: null, lastAt: null, last: null },
    over, { });
  const tp = (day, hour, min) => Date.UTC(2027, 0, day, hour - 8, min || 0);
  function wakeFront(macWakes, at) {
    return frontWith(() => jsonRes({ success: true, date: '2027-01-02',
      events: [], total: 0, major: 0, noteCount: 0, listed: 0, truncated: false }),
      { days: {}, sched: jsonRes({ success: true, schedules: {
        at: at === undefined ? NOW18 : at, muses: {}, macWakes } }) });
  }
  test('預定／已做結果／沒做成標◆、做了但0則不標；來源寫更新時間', async () => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(NOW18);
    try {
      const HC = wakeFront([
        wakeAt(20, { name: '假平台｜晚間預定工作', nextAt: tp(2, 20, 10) }),
        wakeAt(14, { name: '假平台｜下午做成工作', lastAt: tp(2, 14, 50),
          last: '做成', nextAt: tp(3, 14, 50) }),
        wakeAt(12, { name: '假平台｜中午零則工作', lastAt: tp(2, 12, 50),
          last: '做了但 0 則', nextAt: tp(3, 12, 50) }),
        wakeAt(10, { name: '假平台｜上午沒做成工作', lastAt: tp(2, 10, 50),
          last: '沒做成', nextAt: tp(3, 10, 50) }),
      ]);
      const S = HC._state;
      S.date = '2027-01-02'; S.month = '2027-01';
      const host = makeHost();
      const dispose = HC.mount(host);
      await flush();
      const evs = HC._macWakeEvents()
        .filter(e => HC._dateStr(e.at) === '2027-01-02');
      expect(evs).toHaveLength(4); // 今天不多畫明天的預定
      expect(evs.map(e => [e.status, e.major, e.planned])).toEqual([
        ['預定', false, true], ['做成', false, false],
        ['做了但 0 則', false, false], ['沒做成', true, false]]);
      expect(host.innerHTML).toContain('Mac 叫醒 → muse-1｜假平台｜晚間預定工作');
      expect(host.innerHTML).toContain('◆');
      expect(host.innerHTML).toContain('Mac 叫醒：2027-01-02 18:00 更新');
      expect(host.innerHTML).not.toContain('Mac 叫醒的工作還沒接');
      // 明天那三筆預定在明天，不在今天重複
      expect(HC._macWakeEvents()
        .filter(e => HC._dateStr(e.at) === '2027-01-03' && e.planned))
        .toHaveLength(3);
      // 明細跳對的卡
      S.openId = evs[0].id; HC._paint();
      expect(host.innerHTML).toContain('href="#tasks-1234"');
      expect(host.innerHTML).toContain('Mac 叫醒');
      dispose();
    } finally { spy.mockRestore(); }
  });
  test('同日已有上一次不多畫預定；沒有 macWakes 寫還沒接不寫 0 件', async () => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(NOW18);
    try {
      const HC = wakeFront([
        wakeAt(9, { name: '假平台｜同日工作', lastAt: tp(2, 9, 10),
          last: '做成', nextAt: tp(2, 21, 10) }),
      ]);
      const S = HC._state;
      S.date = '2027-01-02'; S.month = '2027-01';
      const host = makeHost();
      const dispose = HC.mount(host);
      await flush();
      expect(HC._macWakeEvents()).toHaveLength(1);
      expect(HC._macWakeEvents()[0].planned).toBe(false);
      dispose();
      const HC2 = frontWith(() => jsonRes({ success: true, date: '2027-01-02',
        events: [], total: 0, major: 0, noteCount: 0, listed: 0, truncated: false }),
        { days: {}, sched: schedRes({}) });
      const S2 = HC2._state;
      S2.date = '2027-01-02'; S2.month = '2027-01';
      const host2 = makeHost();
      const dispose2 = HC2.mount(host2);
      await flush();
      expect(host2.innerHTML).toContain('Mac 叫醒的工作還沒接');
      expect(host2.innerHTML).not.toContain('Mac 叫醒：0');
      dispose2();
      // macWakes 形狀壞掉：muses 照列、來源寫還沒接，不整份讀不到
      const HC3 = wakeFront('壞掉');
      const S3 = HC3._state;
      S3.date = '2027-01-02'; S3.month = '2027-01';
      const host3 = makeHost();
      const dispose3 = HC3.mount(host3);
      await flush();
      expect(host3.innerHTML).toContain('Mac 叫醒的工作還沒接');
      expect(host3.innerHTML).not.toContain('排程讀不到');
      dispose3();
    } finally { spy.mockRestore(); }
  });
});
