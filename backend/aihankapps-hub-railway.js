'use strict';
// 看板卡 1534：中樞「主機」頁「Railway 還剩什麼」。
// 不另外建表、不加常駐程式：照社群總表（aihankapps-hub-social.js）的做法，
// 讀追蹤卡上最新一則固定格式留言。追蹤卡號由 Mac 貼上後填 TRACK_CARD，
// 或用環境變數 HUB_RAILWAY_TRACK_CARD 指定；還沒定卡號時畫面寫還沒有追蹤資料。
// 固定格式：第一行「【Railway 追蹤】MM/DD HH:MM」，之後每服務一行，｜分隔 8 欄：
// 名稱｜用途｜近 7 天還有幾次使用｜卡在誰｜下一步｜最快日期｜刪除條件｜狀態
// 狀態只有還在跑／已停／等消失／已刪。已停＝舊網址停掉、還沒刪，仍算還剩。次數、日期不知道寫「查不到」，不可以變成 0。
const EVENT_TABLE = 'aihankapps_hub_task_events';
const TRACK_CARD = 1536; // Mac 2027-01-01 指定追蹤卡
const STALE_MS = 26 * 3600000;
const TZ = 8 * 3600000, DAY = 24 * 3600000;
const STATES = ['還在跑', '已停', '等消失', '已刪'];

// 畫面與卡面都不可以有網址、主機位址、金鑰：欄位裡看起來像的整段拿掉。
// 看板卡 1607：剛好三段數字的版號（1.0.28、v1.0.28）不遮，先換成佔位再遮、最後換回；
// 前後直接接英數、點、連字號的（版號接網域、網域的一部分）不算版號，照遮。
function clean(s, max = 120) {
  const versions = [];
  const masked = String(s == null ? '' : s)
    .replace(/[\uE000\uE001]/g, '')
    .replace(/(?<![A-Za-z0-9.-])v?\d+\.\d+\.\d+(?![A-Za-z0-9.-])/g,
      v => '\uE000' + (versions.push(v) - 1) + '\uE001')
    .replace(/https?:\/\/\S+/gi, '（已遮）')
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '（已遮）')
    .replace(/[a-z0-9-]+(\.[a-z0-9-]+){2,}/gi, '（已遮）')
    .replace(/\S*(secret|token|password|passwd|api[_-]?key)\S*/gi, '（已遮）')
    .replace(/\s+/g, ' ').trim().slice(0, max);
  return masked.replace(/\uE000(\d+)\uE001/g, (m, i) => versions[+i] || m);
}

function headerAt(m, eventAt) {
  const month = +m[1], day = +m[2], hh = +m[3], mm = +m[4];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hh > 23 || mm > 59) return null;
  const year = new Date(eventAt + TZ).getUTCFullYear();
  let t = Date.UTC(year, month - 1, day, hh, mm) - TZ;
  if (t > eventAt + DAY) t = Date.UTC(year - 1, month - 1, day, hh, mm) - TZ;
  return t;
}

// 看板卡 1607：最快那格不是日期、但表上有字（例「等 1.0.28 上架後」）就照顯示那段字
// （先過遮蔽）；空白或只寫「查不到」才算日期不確定。
function dateOf(text) {
  const t = String(text || '').trim();
  if (!t || t === '查不到') return { date: null, estimated: false, dateText: null };
  const m = /^(\d{1,2})\/(\d{1,2})\s*(推估)?$/.exec(t);
  if (m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31) {
    return { date: String(+m[1]).padStart(2, '0') + '/' + String(+m[2]).padStart(2, '0'),
      estimated: !!m[3], ord: +m[1] * 100 + +m[2], dateText: null };
  }
  return { date: null, estimated: false, dateText: clean(t) || null };
}

function rowOf(line) {
  const f = line.split(/[｜|]/).map(x => x.trim());
  if (f.length !== 8 || !f[0] || !STATES.includes(f[7])) return null; // 少一欄／狀態不對：整行不算
  const usesKnown = /^\d+$/.test(f[2]);
  const d = dateOf(f[5]);
  const stuckList = clean(f[3], 120).split(/[、,，/]/).map(x => x.trim()).filter(Boolean);
  return {
    name: clean(f[0], 60), purpose: clean(f[1]), uses: usesKnown ? +f[2] : null,
    usesText: usesKnown ? f[2] : '查不到', stuckOn: clean(f[3], 60), stuckList,
    firstHank: stuckList[0] === 'Hank', laterHank: stuckList.slice(1).includes('Hank'),
    disk: f[0].includes('的磁碟'), next: clean(f[4]),
    date: d.date, estimated: d.estimated, ord: d.ord || null, dateText: d.dateText || null,
    condition: clean(f[6]), state: f[7],
  };
}

// note：留言全文；eventAt：留言時間（毫秒）；now：現在（毫秒）
function parse(note, eventAt, now) {
  const lines = String(note || '').split('\n').map(x => x.trim()).filter(Boolean);
  const m = lines.length && /^【Railway 追蹤】\s*(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/.exec(lines[0]);
  if (!m) return null;
  const updatedAt = headerAt(m, eventAt || now);
  if (updatedAt == null) return null;
  const rows = [], skipped = { n: 0 };
  for (const line of lines.slice(1)) {
    const row = rowOf(line);
    if (row) rows.push(row); else skipped.n++;
  }
  const services = rows.filter(r => !r.disk);
  const disks = rows.filter(r => r.disk);
  // 看板卡 1607 排序：卡在 Hank 最上，其次有日期的、寫字的、查不到的最後。
  const dateRank = r => (r.date ? 0 : r.dateText ? 1 : 2);
  const byStuckThenDate = (a, z) => (z.firstHank - a.firstHank)
    || (dateRank(a) - dateRank(z))
    || ((a.ord || 9999) - (z.ord || 9999)) || a.name.localeCompare(z.name);
  const remaining = services.filter(r => r.state !== '已刪').sort(byStuckThenDate);
  const deleted = services.filter(r => r.state === '已刪');
  const liveDisks = disks.filter(r => r.state !== '已刪').sort(byStuckThenDate);
  const allLive = [...remaining, ...liveDisks];
  const unknownDates = allLive.filter(r => !r.date && !r.dateText).length;
  const dateTexts = [...new Set(allLive.map(r => r.dateText).filter(Boolean))];
  const latest = allLive.filter(r => r.date).sort((a, z) => z.ord - a.ord)[0] || null;
  return {
    state: 'ok', updatedAt, stale: now - updatedAt > STALE_MS,
    rows, remaining, deleted, disks: liveDisks, diskCount: liveDisks.length,
    diskVanishing: liveDisks.filter(r => r.state === '等消失').length, skipped: skipped.n,
    remainingCount: remaining.length, deletedCount: deleted.length,
    unknownDates, dateTexts,
    // 有寫字的項目時大字用那段字（多種就標 multiple 給畫面寫「看下面各項」），
    // 不只拿其他項目的日期；全是日期才給最晚日期。
    allDoneText: !unknownDates && dateTexts.length === 1 ? dateTexts[0] : null,
    allDoneTextMultiple: !unknownDates && dateTexts.length > 1,
    allDoneDate: !unknownDates && !dateTexts.length && latest ? latest.date : null,
    allDoneEstimated: !unknownDates && !dateTexts.length && latest ? latest.estimated : false,
  };
}

async function load(pool, now, cardId) {
  const card = cardId || Number(process.env.HUB_RAILWAY_TRACK_CARD) || TRACK_CARD;
  if (!card) return { state: 'no-card', updatedAt: null, stale: false, rows: [],
    remaining: [], deleted: [], remainingCount: 0, deletedCount: 0, unknownDates: 0, dateTexts: [], allDoneText: null, allDoneTextMultiple: false, allDoneDate: null };
  const row = (await pool.query(
    `SELECT note, at FROM ${EVENT_TABLE} WHERE task_id = $1 AND actor = 'commander' AND note LIKE '【Railway 追蹤】%' ORDER BY id DESC LIMIT 1`,
    [card])).rows[0];
  if (!row) return { state: 'none', updatedAt: null, stale: false, rows: [],
    remaining: [], deleted: [], remainingCount: 0, deletedCount: 0, unknownDates: 0, dateTexts: [], allDoneText: null, allDoneTextMultiple: false, allDoneDate: null };
  return parse(row.note, new Date(row.at).getTime(), now)
    || { state: 'none', updatedAt: null, stale: false, rows: [], remaining: [], deleted: [],
      remainingCount: 0, deletedCount: 0, unknownDates: 0, dateTexts: [], allDoneText: null, allDoneTextMultiple: false, allDoneDate: null };
}

module.exports = { TRACK_CARD, STALE_MS, parse, load, clean };
