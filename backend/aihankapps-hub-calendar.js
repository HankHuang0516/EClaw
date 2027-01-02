'use strict';
// 看板卡 1619：中樞「月曆」資料端點（唯讀）。
// GET /api/aihankapps/hub/calendar?month=YYYY-MM[&agent=&status=&q=]
//   回該月（台北時間）逐日彙總：總件數、重大件數、實際／預定分開、
//   各狀態件數，以及該月出現過的 agent 清單（給篩選選單）。
// GET /api/aihankapps/hub/calendar/day?date=YYYY-MM-DD[&agent=&status=&q=]
//   回該日（台北時間 00:00–24:00）看板事件逐筆，時間由早到晚。
// 只讀看板事件表與卡片表，不寫任何東西；留言內文不送（明細跳回看板卡看）。
// 排程／警示／換版由前端接既有來源合併（hub-calendar.js），這裡不重複造。
// 掛在管理者登入之後（aihankapps-hub.js 的 adminOnly 閘門後），沒登入讀不到。

const TASK_TABLE = 'aihankapps_hub_tasks';
const EVENT_TABLE = 'aihankapps_hub_task_events';
const DAY_MS = 86400000;
const TZ_MS = 8 * 3600000; // Asia/Taipei 固定 UTC+8（無夏令時間）
const DAY_LIMIT = 5000;

const STATUS_LABEL = {
  open: '待接', claimed: '已接手', coding: '寫程式中', reviewing: '審查中',
  verifying: '驗證中', awaiting_acceptance: '等驗收', accepted: '已結案',
  blocked: '卡住', cancelled: '已取消',
};
// 狀態篩選值（前端選單）→ 事件 to_status 集合；major 是分級不是狀態，另外處理。
const STATUS_FILTER = {
  stuck: ['blocked'], awaiting: ['awaiting_acceptance'], done: ['accepted'],
  doing: ['claimed', 'coding', 'reviewing', 'verifying'],
  created: [], note: [],
};

// 事件分類：建立（from 為空）／狀態變化（from≠to）／留言（from＝to）。
function kindOf(row) {
  if (!row.from_status) return 'created';
  return row.from_status === row.to_status ? 'note' : 'status';
}
// 重大 ◆：卡住、結案、Hank 交代的新卡、P0。進行中不一律重大（Dot 目標圖審查）。
function isMajor(row) {
  if (row.to_status === 'blocked' || row.to_status === 'accepted') return true;
  if (kindOf(row) === 'created' && (row.from_hank || row.priority === 'P0')) return true;
  return false;
}
function presentEvent(row) {
  const kind = kindOf(row);
  return {
    id: Number(row.id), at: new Date(row.at).getTime(), source: 'board', type: '看板',
    kind, major: isMajor(row), planned: false,
    agent: row.actor || '', taskId: Number(row.task_id),
    title: row.title || '', priority: row.priority || null,
    fromStatus: row.from_status || null, toStatus: row.to_status,
    status: kind === 'created' ? '建立' : kind === 'note' ? '留言' : (STATUS_LABEL[row.to_status] || row.to_status),
    taskStatus: row.task_status || null,
  };
}

// 台北時間的月／日起訖（epoch ms）。monthStr = 'YYYY-MM'，dateStr = 'YYYY-MM-DD'。
function monthRange(monthStr) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(monthStr || ''));
  if (!m) return null;
  const y = +m[1], mo = +m[2];
  if (mo < 1 || mo > 12 || y < 2020 || y > 2100) return null;
  const from = Date.UTC(y, mo - 1, 1) - TZ_MS;
  const to = Date.UTC(y, mo, 1) - TZ_MS;
  return { from, to, days: Math.round((to - from) / DAY_MS), year: y, month: mo };
}
function dayRange(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return null;
  const from = Date.UTC(+m[1], +m[2] - 1, +m[3]) - TZ_MS;
  const d = new Date(from + TZ_MS);
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() + 1 !== +m[2] || d.getUTCDate() !== +m[3]) return null;
  return { from, to: from + DAY_MS };
}
// epoch ms → 台北日期字串 YYYY-MM-DD
function taipeiDate(ms) {
  const d = new Date(ms + TZ_MS);
  const p = n => String(n).padStart(2, '0');
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
}

// 篩選條件 → SQL 片段。agent／status／q 全部參數化，不拼使用者輸入進 SQL 字串。
function filterSql(query, params) {
  const parts = [];
  const agent = String(query.agent || '').trim();
  if (agent) { params.push(agent); parts.push('e.actor = $' + params.length); }
  const status = String(query.status || '').trim();
  if (status === 'major') {
    parts.push("(e.to_status IN ('blocked','accepted') OR (e.from_status IS NULL AND ((t.title ~ 'Hank' AND t.title !~ 'HankHuang') OR t.priority = 'P0')))");
  } else if (status === 'created') {
    parts.push('e.from_status IS NULL');
  } else if (status === 'note') {
    parts.push('e.from_status IS NOT NULL AND e.from_status = e.to_status');
  } else if (STATUS_FILTER[status] && STATUS_FILTER[status].length) {
    params.push(STATUS_FILTER[status]);
    parts.push('e.to_status = ANY($' + params.length + ') AND (e.from_status IS NULL OR e.from_status <> e.to_status)');
  }
  const q = String(query.q || '').trim().slice(0, 80);
  if (q) {
    params.push('%' + q.replace(/[%_\\]/g, '\\$&') + '%');
    parts.push('(t.title ILIKE $' + params.length + ' OR e.actor ILIKE $' + params.length +
      ' OR CAST(t.id AS TEXT) = $' + (params.length + 1) + ')');
    params.push(q);
  }
  return parts.length ? ' AND ' + parts.join(' AND ') : '';
}

const JOIN = `FROM ${EVENT_TABLE} e JOIN ${TASK_TABLE} t ON t.id = e.task_id`;
// from_hank：與看板 fromHank 同判定（標題帶 Hank、HankHuang 除外）。
const SELECT_EVENT = `SELECT e.id, e.task_id, e.actor, e.from_status, e.to_status, e.at,
  t.title, t.priority, t.status AS task_status, (t.title ~ 'Hank' AND t.title !~ 'HankHuang') AS from_hank`;

async function monthSummary(pool, monthStr, query = {}) {
  const range = monthRange(monthStr);
  if (!range) return null;
  const params = [new Date(range.from), new Date(range.to)];
  const where = filterSql(query, params);
  const rows = (await pool.query(
    `${SELECT_EVENT} ${JOIN} WHERE e.at >= $1 AND e.at < $2${where} ORDER BY e.at, e.id`, params)).rows;
  const days = {};
  const agents = new Set();
  for (const row of rows) {
    const ev = presentEvent(row);
    agents.add(ev.agent);
    const key = taipeiDate(ev.at);
    const d = days[key] || (days[key] = { total: 0, major: 0, actual: 0, planned: 0, byStatus: {} });
    d.total += 1; d.actual += 1;
    if (ev.major) d.major += 1;
    d.byStatus[ev.status] = (d.byStatus[ev.status] || 0) + 1;
  }
  return { month: monthStr, days, agents: [...agents].filter(Boolean).sort(), total: rows.length };
}

async function dayEvents(pool, dateStr, query = {}) {
  const range = dayRange(dateStr);
  if (!range) return null;
  const params = [new Date(range.from), new Date(range.to)];
  const where = filterSql(query, params);
  params.push(DAY_LIMIT + 1);
  const rows = (await pool.query(
    `${SELECT_EVENT} ${JOIN} WHERE e.at >= $1 AND e.at < $2${where} ORDER BY e.at, e.id LIMIT $${params.length}`,
    params)).rows;
  const truncated = rows.length > DAY_LIMIT;
  const events = rows.slice(0, DAY_LIMIT).map(presentEvent);
  return { date: dateStr, events, total: events.length, truncated };
}

function mount(api, options = {}) {
  const getPool = options.getPool;
  api.get('/calendar', async (req, res) => {
    try {
      const out = await monthSummary(getPool(), req.query.month, req.query);
      if (!out) return res.status(400).json({ success: false, error: 'month 要 YYYY-MM' });
      res.json({ success: true, ...out });
    } catch (error) {
      console.error('[AiHankAppsHub] calendar month failed:', error.message);
      res.status(503).json({ success: false, error: 'calendar unavailable' });
    }
  });
  api.get('/calendar/day', async (req, res) => {
    try {
      const out = await dayEvents(getPool(), req.query.date, req.query);
      if (!out) return res.status(400).json({ success: false, error: 'date 要 YYYY-MM-DD' });
      res.json({ success: true, ...out });
    } catch (error) {
      console.error('[AiHankAppsHub] calendar day failed:', error.message);
      res.status(503).json({ success: false, error: 'calendar unavailable' });
    }
  });
}

module.exports = { mount, monthSummary, dayEvents, monthRange, dayRange, taipeiDate,
  kindOf, isMajor, presentEvent, STATUS_LABEL, DAY_LIMIT };
