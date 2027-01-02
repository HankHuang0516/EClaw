/* global window, document, fetch, setInterval, clearInterval, setTimeout, clearTimeout */
'use strict';
/* 看板卡 1619：中樞「月曆」智慧月曆＋當日 24 小時時間軸（Dot 目標圖 v4 通過後實作）。
   資料來源逐項（查不到寫查不到，不造假）：
   1. 看板：GET /api/aihankapps/hub/calendar（逐日彙總）＋ /calendar/day（當日逐筆），
      讀看板事件表（建立／狀態變化／留言），留言內文不送，明細跳回看板卡。
   2. 排程：GET /api/aihankapps/hub/ops/muse-schedules（既有排程頁同一來源，
      回 { success, schedules: { at, muses } }，讀 j.schedules；形狀不對寫排程讀不到）：
      上次執行＝實際（成功／失敗照原文判定）；每天／每週／每月／一次照日期展開預定，
      每小時等高頻一行彙總（下次＋今天還有幾次），不冒充已執行；
      排程完整歷史查不到，只列最近一次實際執行。
   3. Mac 排隊：GET /api/aihankapps/hub/ops/mac-queue 的正在做／最近（實際）；
      排隊中沒有預定時刻，不放時間軸，件數寫在來源註記。
      Mac 叫醒（看板卡 1628）：同一份 muse-schedules 的 macWakes（與 muses 並排，
      不併進 muse 排程）；已做的照 lastAt 寫結果、還沒到的照 nextAt 寫預定，
      同一天已有上一次就不多畫預定；沒做成標重大，其餘結果標一般。
      資料還沒送到（沒有 macWakes）來源寫還沒接，不寫 0 件。
   4. 警示：HubData.ALERTS（目前觸發中，含起始時間）；已結束警示歷史查不到。
      只有真的要 Hank 處理的警示標重大，Mac 處理中不標。
   5. 合併換版：GET /api/version 的 build_time（目前版本上線時刻）；歷史換版時刻查不到。
   月曆格、時間軸、明細三處用同一份合併後事件與同一組篩選，數字一致。
   時間一律 Asia/Taipei。 */
(function () {
  var DAY = 86400000, TZ = 8 * 3600000;
  var pad = function (n) { return String(n).padStart(2, '0'); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  function tp(ms) { return new Date(ms + TZ); }
  function dateStr(ms) { var d = tp(ms); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  function monthStr(ms) { return dateStr(ms).slice(0, 7); }
  function hm(ms) { var d = tp(ms); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); }
  function dayStart(date) { var p = date.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]) - TZ; }
  function addMonths(month, n) {
    var p = month.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1 + n, 1));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1);
  }
  var WEEK = ['日', '一', '二', '三', '四', '五', '六'];

  // ---- 狀態（模組層，離開再回來照原樣，返回不跳位）----------------------------
  var S = {
    month: null, date: null, agent: '', type: '', status: '', q: '',
    density: 'important', nightOpen: false, openId: null, scrollY: 0, restore: false,
    boardMonth: null, boardDay: null, boardMonthKey: null, boardDayKey: null,
    schedules: null, version: null, wantNow: false, returnToId: null,
    macQueue: null, macQueued: 0, macState: 'idle',
    boardState: 'idle', schedState: 'idle', schedUnread: 0, loadedAt: 0,
  };
  var host = null, timer = null, retryTimer = null, seq = 0;
  // 注音組字中：paint 不准換掉正在組字的輸入框，先擱置，組字完成才重畫。
  var composing = false, pendingPaint = false;

  function today() { return dateStr(Date.now()); }
  function ensureInit() {
    if (!S.date) { S.date = today(); S.month = S.date.slice(0, 7); }
  }

  // ---- 排程／警示／換版 → 統一事件 -------------------------------------------
  function clockOf(rule) {
    var m = String(rule || '').match(/^每天\s*(上午|下午|凌晨|中午|晚上)?\s*(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    var hour = +m[2];
    if (/下午|晚上|中午/.test(m[1] || '')) { if (hour < 12) hour += 12; }
    else if (m[1] && hour === 12) hour = 0;
    return pad(hour) + ':' + m[3];
  }
  function clockMin(ampm, h, min) {
    var hour = +h;
    if (/下午|晚上|中午/.test(ampm || '')) { if (hour < 12) hour += 12; }
    else if (ampm && hour === 12) hour = 0;
    return hour * 60 + (+min);
  }
  // 重複排程規則解析（Mac event 60012 第3項）：每天／每週／每月／一次照日期，
  // 每小時／每N小時／每N分鐘高頻一行彙總。
  function ruleOf(item) {
    var rule = String((item && item.rule) || '');
    var m;
    if (item && item.once) return { kind: 'once' };
    // 沿用既有排程頁 everyMs 的正式格式：數字與單位之間可有空格
    // （「每 15 分鐘」「每 2 小時」），不可只列一次（Dot event 60167 第3項）。
    if ((m = rule.match(/^每\s*(\d+)?\s*(分鐘|小時)$/)))
      return { kind: 'freq', everyMin: (m[1] ? +m[1] : 1) * (m[2] === '小時' ? 60 : 1) };
    if ((m = rule.match(/^每週星期([日一二三四五六])\s*(上午|下午|凌晨|中午|晚上)?\s*(\d{1,2}):(\d{2})$/)))
      return { kind: 'weekly', dow: WEEK.indexOf(m[1]), min: clockMin(m[2], m[3], m[4]) };
    if ((m = rule.match(/^每月\s*(\d{1,2})\s*日\s*(上午|下午|凌晨|中午|晚上)?\s*(\d{1,2}):(\d{2})$/)))
      return { kind: 'monthly', dom: +m[1], min: clockMin(m[2], m[3], m[4]) };
    var clock = clockOf(rule);
    if (clock) return { kind: 'daily', min: (+clock.slice(0, 2)) * 60 + (+clock.slice(3)) };
    return { kind: 'next' };
  }
  function scheduleEvents() {
    var out = [];
    if (!S.schedules || !S.schedules.muses || Array.isArray(S.schedules.muses)) return out;
    var now = Date.now();
    var monthFrom = dayStart(S.month + '-01');
    var monthTo = dayStart(addMonths(S.month, 1) + '-01');
    // 展開範圍：檢視的月份＋選取日（切月時選取日可能不在該月，格與當日仍一致）
    var days = [];
    for (var t = monthFrom; t < monthTo; t += DAY) days.push(t);
    var selStart = dayStart(S.date);
    if (days.indexOf(selStart) < 0) days.push(selStart);
    Object.keys(S.schedules.muses).forEach(function (id) {
      var m = S.schedules.muses[id];
      (m.items || []).forEach(function (i, idx) {
        var title = i.what || i.name || '排程';
        var base = { source: 'schedule', type: '排程', agent: id, title: title,
          card: i.card || null, rule: i.rule || '' };
        if (i.lastAt) {
          var failed = !!i.last && !/成功/.test(i.last) && i.last !== '尚未執行';
          out.push(Object.assign({}, base, { id: 'sched-last-' + id + '-' + idx, at: i.lastAt,
            kind: 'run', planned: false, major: failed,
            status: failed ? '排程失敗' : '排程成功', detail: i.last || '' }));
        }
        if (!i.on) return;
        var r = ruleOf(i);
        var plan = function (at, suffix, detail) {
          out.push(Object.assign({}, base, {
            id: 'sched-plan-' + id + '-' + idx + '-' + suffix, at: at,
            kind: 'plan', planned: true, major: false, status: '預定',
            detail: detail || '' }));
        };
        if (r.kind === 'once') {
          // 一次：照 nextAt 日期放（已過時刻也列，標預定不冒充已執行）
          if (i.nextAt && ((i.nextAt >= monthFrom && i.nextAt < monthTo) ||
              dateStr(i.nextAt) === S.date)) plan(i.nextAt, dateStr(i.nextAt));
        } else if (r.kind === 'freq') {
          // 高頻：一日一行彙總「每小時｜下次 HH:MM｜今天還有 N 次」，
          // 月曆格預定件數以這一行計，與當日列出一致。
          if (!i.nextAt) return;
          var step = r.everyMin * 60000;
          days.forEach(function (d0) {
            // 真正 nextAt 是最早預定時間：nextAt 在明天時不可倒推今天還有幾次，
            // 不憑空補排程（Dot event 60167 第3項）。
            var from = Math.max(d0, now + 1, i.nextAt);
            if (from >= d0 + DAY) return;
            var k = Math.ceil((from - i.nextAt) / step);
            var first = i.nextAt + k * step;
            if (first >= d0 + DAY) return;
            var count = Math.floor((d0 + DAY - 1 - first) / step) + 1;
            var ds = dateStr(d0);
            plan(first, ds, i.rule + '｜下次 ' + hm(first) + '｜' +
              (ds === today() ? '今天還有 ' + count + ' 次' : '該日 ' + count + ' 次'));
          });
        } else if (r.kind === 'daily' || r.kind === 'weekly' || r.kind === 'monthly') {
          days.forEach(function (d0) {
            var d = tp(d0);
            if (r.kind === 'weekly' && d.getUTCDay() !== r.dow) return;
            if (r.kind === 'monthly' && d.getUTCDate() !== r.dom) return;
            var at = d0 + r.min * 60000;
            if (at > now && (!i.nextAt || at >= i.nextAt)) plan(at, dateStr(at));
          });
        } else if (i.nextAt && i.nextAt > now) {
          plan(i.nextAt, dateStr(i.nextAt));
        }
      });
    });
    return out;
  }
  function macWakeEvents() {
    var out = [];
    var wakes = S.schedules && S.schedules.macWakes;
    if (!Array.isArray(wakes)) return out;
    wakes.forEach(function (w, idx) {
      if (!isObj(w) || typeof w.muse !== 'string' || !w.muse ||
          typeof w.name !== 'string' || !w.name) return;
      var base = { source: 'macwake', type: 'Mac叫醒', agent: w.muse,
        title: 'Mac 叫醒 → ' + w.muse + '｜' + w.name,
        card: typeof w.card === 'number' && w.card > 0 ? w.card : null,
        rule: w.rule || '',
        detail: Array.isArray(w.platforms) ? w.platforms.join('、') : '' };
      if (typeof w.lastAt === 'number' && isFinite(w.lastAt)) {
        out.push(Object.assign({}, base, { id: 'macwake-last-' + idx, at: w.lastAt,
          kind: 'run', planned: false, major: w.last === '沒做成',
          status: w.last || '已叫醒' }));
      }
      // 還沒到的照 nextAt 寫預定；同一天已經有上一次時間，就不要再多畫
      // 一筆預定（看板卡 1628）。關掉的叫醒不畫預定。
      if (w.on !== false && typeof w.nextAt === 'number' && isFinite(w.nextAt) &&
          !(typeof w.lastAt === 'number' && dateStr(w.lastAt) === dateStr(w.nextAt))) {
        out.push(Object.assign({}, base, { id: 'macwake-plan-' + idx, at: w.nextAt,
          kind: 'plan', planned: true, major: false, status: '預定' }));
      }
    });
    return out;
  }
  function macEvents() {
    var out = [];
    var groups = (S.macQueue && S.macQueue['組']) || [];
    groups.forEach(function (g, gi) {
      (g['正在做'] || []).forEach(function (w, wi) {
        var at = Date.parse(w['開始'] || '');
        if (!isFinite(at)) return;
        out.push({ id: 'mac-doing-' + gi + '-' + wi, at: at, source: 'mac',
          type: 'Mac', kind: 'run', planned: false, major: false, agent: 'Mac',
          title: w['名稱'] || 'Mac 處理中', status: 'Mac 處理中',
          card: typeof w['卡號'] === 'number' ? w['卡號'] : null,
          detail: w['說明'] || '' });
      });
      (g['最近'] || []).forEach(function (w, wi) {
        var at = Date.parse(w['時間'] || '');
        if (!isFinite(at)) return;
        out.push({ id: 'mac-recent-' + gi + '-' + wi, at: at, source: 'mac',
          type: 'Mac', kind: 'run', planned: false, major: false, agent: 'Mac',
          title: w['名稱'] || 'Mac 工作', status: 'Mac 完成',
          detail: w['結果'] || '' });
      });
    });
    return out;
  }
  function alertEvents() {
    var alerts = (window.HubData && window.HubData.ALERTS) || [];
    return alerts.filter(function (a) { return a && a.since; }).map(function (a, i) {
      // 只有真的要 Hank 處理才標重大（Mac event 60012 第5項）：
      // 「Mac 處理中／正在處理中」是內部工作，標一般。
      var title = a.title || '警示';
      var major;
      if (/^\s*(Mac 處理中|正在處理中)/.test(title)) major = false;
      else if (window.HubData && typeof window.HubData.needsHank === 'function')
        major = !!window.HubData.needsHank(a);
      else major = !!(a.triage && a.triage.state === 'human' && !a.triage.working);
      return { id: 'alert-' + (a.ref || i), at: a.since, source: 'alert', type: '警示',
        kind: 'alert', planned: false, major: major, agent: '中樞',
        title: title, status: a.ack ? '警示（已確認）' : '警示中',
        go: a.go ? '#' + a.go : '#alerts' };
    });
  }
  function versionEvents() {
    if (!S.version || !S.version.at) return [];
    return [{ id: 'version-now', at: S.version.at, source: 'version', type: '換版',
      kind: 'deploy', planned: false, major: true, agent: '正式站',
      title: '正式站目前版本上線', status: '換版', go: '#live' }];
  }
  function clientEvents() {
    return scheduleEvents().concat(macWakeEvents(), macEvents(), alertEvents(), versionEvents());
  }
  // 篩選（前端來源）：與後端看板篩選同一組條件
  function matchClient(ev) {
    if (S.agent && ev.agent !== S.agent) return false;
    if (S.type && ev.type !== S.type) return false;
    if (S.status) {
      var ok = {
        major: ev.major, stuck: ev.status === '卡住', awaiting: ev.status === '等驗收',
        done: ev.status === '已結案', doing: ['已接手', '寫程式中', '審查中', '驗證中'].indexOf(ev.status) >= 0,
        created: ev.kind === 'created', note: ev.kind === 'note',
        success: ev.status === '排程成功' || ev.status === '做成',
        fail: ev.status === '排程失敗' || ev.status === '沒做成', planned: ev.planned,
      }[S.status];
      if (!ok) return false;
    }
    if (S.q) {
      var hay = (ev.title + ' ' + ev.agent + ' ' + ev.status + ' ' + (ev.card || '')).toLowerCase();
      if (hay.indexOf(S.q.toLowerCase()) < 0) return false;
    }
    return true;
  }
  var boardIncluded = function () {
    return (!S.type || S.type === '看板') && ['success', 'fail', 'planned'].indexOf(S.status) < 0;
  };

  // ---- 資料讀取 ---------------------------------------------------------------
  function qs(extra) {
    var p = new URLSearchParams(extra || {});
    if (S.agent) p.set('agent', S.agent);
    if (S.status && boardIncluded()) p.set('status', S.status);
    if (S.q) p.set('q', S.q);
    return p.toString();
  }
  function getJson(url) {
    return fetch(url, { credentials: 'same-origin', cache: 'no-store',
      headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  // 正式資料形狀驗證（Dot event 60167 第1項）：muses 為陣列、某 muse 沒有
  // items 陣列、Mac 組別缺三個陣列，都算來源未讀取，標件數不完整，
  // 不可當成功顯示完整 0 件。
  function validSchedules(j) {
    if (!isObj(j) || j.success === false || !isObj(j.schedules) ||
        !isObj(j.schedules.muses)) return false;
    return Object.keys(j.schedules.muses).every(function (id) {
      var m = j.schedules.muses[id];
      return isObj(m) && Array.isArray(m.items) && m.items.every(isObj);
    });
  }
  function validMac(j) {
    if (!isObj(j) || j.success === false || !isObj(j.mac) ||
        !Array.isArray(j.mac['組'])) return false;
    // 正式 Mac 契約須三個不同組別（Dot event 60296）：空組陣列、
    // 組數不對、名稱缺漏或重複都算未讀取，不可判成功 0 件。
    var groups = j.mac['組'];
    if (groups.length !== 3) return false;
    var names = {};
    return groups.every(function (g) {
      if (!isObj(g) || typeof g['名稱'] !== 'string' || !g['名稱'] ||
          names[g['名稱']]) return false;
      names[g['名稱']] = true;
      return Array.isArray(g['排隊']) && Array.isArray(g['正在做']) &&
        Array.isArray(g['最近']) &&
        g['排隊'].every(isObj) && g['正在做'].every(isObj) && g['最近'].every(isObj);
    });
  }
  // 未讀取的 muse（正式契約 readAt=null、why=未讀取、items=[]，Dot event
  // 60296）：已讀資料保留照列，但來源不完整，不可顯示完整 0 件。
  function unreadMuseCount(schedules) {
    if (!schedules || !isObj(schedules.muses)) return 0;
    return Object.keys(schedules.muses).filter(function (id) {
      return !schedules.muses[id].readAt;
    }).length;
  }
  // 資料對應的條件鍵：換日／換月／換篩選後，舊條件的數字不准畫在新條件底下。
  function monthKey() { return [S.month, S.agent, S.type, S.status, S.q].join('|'); }
  function dayKey() { return [S.date, S.agent, S.type, S.status, S.q, S.density].join('|'); }
  function boardReady() {
    return !boardIncluded() ||
      (S.boardMonth && S.boardMonthKey === monthKey() &&
       S.boardDay && S.boardDayKey === dayKey());
  }
  function load() {
    var my = ++seq;
    var mk = monthKey(), dk = dayKey();
    // 同條件重新讀取也先清舊資料：重讀失敗不可還顯示舊事件與舊件數（Dot 必修第1項）。
    S.boardMonth = null; S.boardMonthKey = null;
    S.boardDay = null; S.boardDayKey = null;
    S.boardState = 'loading';
    // 排程獨立讀取中狀態（Dot 剩第1項）：請求未返回前件數待定，
    // 只篩排程時不可先顯示共 0 件；舊排程一併清掉不冒充新資料。
    var needSched = !S.schedules || Date.now() - S.loadedAt > 5 * 60000;
    if (needSched) {
      S.schedules = null; S.schedState = 'loading'; S.schedUnread = 0;
      S.macQueue = null; S.macQueued = 0; S.macState = 'loading';
    }
    paint();
    var jobs = [];
    if (boardIncluded()) {
      jobs.push(getJson('/api/aihankapps/hub/calendar?' + qs({ month: S.month })).then(function (j) {
        if (my === seq) { S.boardMonth = j; S.boardMonthKey = mk; }
      }));
      // 當日分段讀到完（Mac event 60012 第2項）：精簡模式伺服器不回留言只回件數，
      // 看全部含留言依時間分段；忙的日子晚上與重大件不再被 5000 上限截掉。
      var fetchDay = function (offset, acc) {
        return getJson('/api/aihankapps/hub/calendar/day?' +
          qs({ date: S.date, mode: S.density === 'all' ? 'all' : 'important', offset: offset })
        ).then(function (j) {
          var merged = acc || j;
          if (acc) merged.events = acc.events.concat(j.events || []);
          merged.total = j.total; merged.major = j.major;
          merged.noteCount = j.noteCount || 0;
          merged.listed = merged.events.length;
          merged.truncated = j.nextOffset != null;
          if (j.nextOffset != null && merged.events.length < 200000)
            return fetchDay(j.nextOffset, merged);
          return merged;
        });
      };
      jobs.push(fetchDay(0, null).then(function (j) {
        if (my === seq) { S.boardDay = j; S.boardDayKey = dk; }
      }));
    } else {
      S.boardMonth = { days: {}, agents: [] }; S.boardMonthKey = mk;
      S.boardDay = { events: [], total: 0 }; S.boardDayKey = dk;
    }
    if (needSched) {
      jobs.push(getJson('/api/aihankapps/hub/ops/muse-schedules').then(function (j) {
        if (my !== seq) return; // 過時回應不准蓋掉新請求的資料（Dot 剩第1項）
        // 正式形狀 { success, schedules: { at, muses } }（Mac event 60012 第1項）：
        // 形狀不對或沒有 muses 是「排程讀不到」，不可以當 0 件。
        if (!validSchedules(j)) throw new Error('schedules shape');
        S.schedules = j.schedules;
        S.schedUnread = unreadMuseCount(j.schedules);
        S.schedState = S.schedUnread ? 'partial' : 'ok';
      }).catch(function () {
        if (my !== seq) return; // 較早的失敗回應不准清掉新資料
        // 排程查詢失敗：清掉舊排程並明確標不完整，不可把排程當 0 件（Dot 必修第1項）。
        S.schedules = null; S.schedState = 'fail'; S.schedUnread = 0;
      }));
      jobs.push(getJson('/api/version').then(function (j) {
        if (my !== seq) return;
        var at = Date.parse(j.build_time || '');
        S.version = isFinite(at) ? { at: at } : null;
      }).catch(function () { if (my === seq) S.version = null; }));
      jobs.push(getJson('/api/aihankapps/hub/ops/mac-queue').then(function (j) {
        if (my !== seq) return;
        if (!validMac(j)) throw new Error('mac shape');
        S.macQueue = j.mac; S.macState = 'ok';
        S.macQueued = j.mac['組'].reduce(function (n, g) {
          return n + ((g['排隊'] || []).length); }, 0);
      }).catch(function () {
        if (my !== seq) return;
        S.macQueue = null; S.macQueued = 0; S.macState = 'fail';
      }));
    }
    Promise.all(jobs).then(function () {
      if (my !== seq) return;
      S.boardState = 'ok'; S.loadedAt = Date.now();
      paint();
    }).catch(function () {
      if (my !== seq) return;
      // 載入失敗：不顯示 0 件，自動重新讀取（共用設計手冊）
      S.boardState = 'fail';
      paint();
      clearTimeout(retryTimer);
      retryTimer = setTimeout(function () { if (host) load(); }, 10000);
    });
  }

  // ---- 畫面 -------------------------------------------------------------------
  function markOf(ev) {
    if (ev.planned) return '○';
    if (ev.major) return '◆';
    if (ev.status === '已結案' || ev.status === '排程成功' || ev.status === '做成') return '✓';
    if (ev.status === '卡住') return '■';
    return '●';
  }
  // 目前篩選下排程事件本來會不會出現；會出現卻查不到，件數就是不完整。
  function schedRelevant() {
    if (S.type && S.type !== '排程' && S.type !== 'Mac叫醒') return false;
    return ['stuck', 'awaiting', 'done', 'doing', 'created', 'note'].indexOf(S.status) < 0;
  }
  function schedIncomplete() {
    return (S.schedState === 'fail' || S.schedState === 'partial') && schedRelevant();
  }
  function schedLoading() { return S.schedState === 'loading' && schedRelevant(); }
  // Mac 來源同理：查詢失敗／形狀不對時，未讀取來源要標件數不完整，
  // 不可顯示完整 0 件（Dot event 60167 第1項）。
  function macRelevant() {
    if (S.type && S.type !== 'Mac') return false;
    return ['', 'major'].indexOf(S.status) >= 0;
  }
  function macIncomplete() { return S.macState === 'fail' && macRelevant(); }
  function macLoading() { return S.macState === 'loading' && macRelevant(); }
  function incompleteSources() {
    var out = [];
    if (schedIncomplete()) out.push(S.schedState === 'partial'
      ? '排程有 ' + S.schedUnread + ' 個 muse 未讀取' : '排程讀不到');
    if (macIncomplete()) out.push('Mac 讀不到');
    return out;
  }
  function loadingSources() {
    var out = [];
    if (schedLoading()) out.push('排程讀取中');
    if (macLoading()) out.push('Mac 讀取中');
    return out;
  }
  function dayCounts() {
    // 月曆格：看板彙總（後端同篩選）＋前端來源事件（同篩選）
    var counts = {};
    if (!boardReady() || loadingSources().length) return counts; // 未就緒／失敗／來源讀取中不畫件數，不殘留舊數字、不冒充完整
    var days = (S.boardMonth && S.boardMonthKey === monthKey() && S.boardMonth.days) || {};
    Object.keys(days).forEach(function (k) {
      counts[k] = { total: days[k].total, major: days[k].major, planned: 0 };
    });
    clientEvents().filter(matchClient).forEach(function (ev) {
      var k = dateStr(ev.at);
      if (k.slice(0, 7) !== S.month && k !== S.date) return;
      var c = counts[k] || (counts[k] = { total: 0, major: 0, planned: 0 });
      c.total += 1;
      if (ev.major) c.major += 1;
      if (ev.planned) c.planned += 1;
    });
    return counts;
  }
  function dayEvents() {
    var board = boardIncluded() && S.boardDay && S.boardDayKey === dayKey()
      ? (S.boardDay.events || []) : [];
    var client = clientEvents().filter(matchClient)
      .filter(function (ev) { return dateStr(ev.at) === S.date; });
    return board.concat(client).sort(function (a, b) { return a.at - b.at || String(a.id).localeCompare(String(b.id)); });
  }
  function calendarHtml(counts) {
    var first = dayStart(S.month + '-01');
    var lead = tp(first).getUTCDay();
    var start = first - lead * DAY;
    var cells = '';
    for (var i = 0; i < 42; i++) {
      var t = start + i * DAY, ds = dateStr(t), d = tp(t);
      var inMonth = ds.slice(0, 7) === S.month;
      var c = counts[ds];
      var busy = c ? Math.min(100, c.total * 2) : 0;
      cells += '<button type="button" class="cal-cell' + (inMonth ? '' : ' is-out') +
        (ds === S.date ? ' is-sel' : '') + (ds === today() ? ' is-today' : '') +
        '" data-cal-day="' + ds + '" aria-label="' + ds + (c ? '，共 ' + c.total + ' 件' +
          (c.major ? '，重大 ' + c.major + ' 件' : '') : '，沒有事件') + '">' +
        '<span class="cal-d">' + d.getUTCDate() + (ds === today() ? '<em>今天</em>' : '') + '</span>' +
        (c && c.major ? '<span class="cal-major">◆' + c.major + '</span>' : '') +
        (c ? '<span class="cal-n">' + c.total + '件</span><span class="cal-bar"><i style="width:' + busy + '%"></i></span>' : '') +
        '</button>';
    }
    var p = S.month.split('-');
    return '<section class="card cal-card" aria-label="月曆">' +
      '<div class="cal-head"><button type="button" class="cal-nav" data-cal-month="-1" aria-label="上個月">‹</button>' +
      '<h2>' + (+p[0]) + ' 年 ' + (+p[1]) + ' 月</h2>' +
      '<button type="button" class="cal-nav" data-cal-month="1" aria-label="下個月">›</button>' +
      '<button type="button" class="cal-today" data-cal-today>回今天</button></div>' +
      '<div class="cal-week">' + WEEK.map(function (w) { return '<span>' + w + '</span>'; }).join('') + '</div>' +
      '<div class="cal-grid">' + cells + '</div>' +
      '<p class="cal-legend">◆ 重大（卡住／結案／Hank 交代／警示／排程失敗／Mac叫醒沒做成／換版）　■ 卡住　● 一般　✓ 結案／成功　○ 預定</p>' +
      '</section>';
  }
  function agentsList() {
    var set = {};
    ((S.boardMonth && S.boardMonthKey === monthKey() && S.boardMonth.agents) || [])
      .forEach(function (a) { set[a] = 1; });
    clientEvents().forEach(function (ev) { set[ev.agent] = 1; });
    if (S.agent) set[S.agent] = 1;
    return Object.keys(set).sort();
  }
  function filtersHtml() {
    var opt = function (v, label, cur) {
      return '<option value="' + esc(v) + '"' + (cur === v ? ' selected' : '') + '>' + esc(label) + '</option>';
    };
    return '<div class="cal-filters">' +
      '<label>agent<select data-cal-filter="agent">' + opt('', '全部 agent', S.agent) +
        agentsList().map(function (a) { return opt(a, a, S.agent); }).join('') + '</select></label>' +
      '<label>類型<select data-cal-filter="type">' + opt('', '全部類型', S.type) +
        ['看板', '排程', 'Mac叫醒', 'Mac', '警示', '換版'].map(function (t) { return opt(t, t, S.type); }).join('') + '</select></label>' +
      '<label>狀態<select data-cal-filter="status">' + opt('', '全部狀態', S.status) +
        [['major', '◆ 重大'], ['stuck', '卡住'], ['awaiting', '等驗收'], ['done', '結案'],
         ['doing', '進行中'], ['created', '建立'], ['note', '留言'], ['success', '排程成功'],
         ['fail', '排程失敗'], ['planned', '預定']].map(function (s) { return opt(s[0], s[1], S.status); }).join('') +
        '</select></label>' +
      '<label class="cal-search">搜尋<input type="text" inputmode="search" data-cal-q placeholder="標題／agent／卡號" value="' + esc(S.q) + '"></label>' +
      '<div class="cal-density" role="group" aria-label="密度">' +
        '<button type="button" data-cal-density="important" aria-pressed="' + (S.density === 'important') + '">精簡</button>' +
        '<button type="button" data-cal-density="all" aria-pressed="' + (S.density === 'all') + '">全部</button></div>' +
      '</div>';
  }
  function eventRow(ev) {
    var doing = ev.taskStatus && ['claimed', 'coding', 'reviewing', 'verifying'].indexOf(ev.taskStatus) >= 0;
    var title = ev.source === 'board'
      ? ev.status + '：看板卡 ' + ev.taskId + ' ' + ev.title
      : ev.status + '：' + ev.title;
    return '<button type="button" class="cal-ev' + (ev.major ? ' is-major' : '') +
      (ev.planned ? ' is-planned' : '') + (String(S.openId) === String(ev.id) ? ' is-open' : '') +
      '" data-cal-ev="' + esc(ev.id) + '">' +
      '<span class="cal-ev-t">' + hm(ev.at) + '</span>' +
      '<span class="cal-ev-m" aria-hidden="true">' + markOf(ev) + '</span>' +
      '<span class="cal-ev-b"><b>' + esc(title) + '</b>' +
      '<small>' + esc(ev.agent) + '・' + esc(ev.type) + '・' + esc(ev.status) +
      (ev.planned ? '・預定（還沒發生）' : '') + (doing ? '・進行中' : '') +
      (ev.detail && ev.kind === 'plan' ? '・' + esc(ev.detail) : '') + '</small></span></button>' +
      (String(S.openId) === String(ev.id) ? detailHtml(ev) : '');
  }
  function detailHtml(ev) {
    if (!ev) return '';
    var jump = '';
    if (ev.source === 'board') jump = '<a class="cal-jump" href="#tasks-' + ev.taskId + '">跳看板卡 ' + ev.taskId + '</a>';
    else if (ev.source === 'schedule') jump = (ev.card
      ? '<a class="cal-jump" href="#tasks-' + esc(ev.card) + '">跳看板卡 ' + esc(ev.card) + '</a>' : '') +
      '<a class="cal-jump" href="#agents-sched">跳排程</a>';
    else if (ev.source === 'macwake') jump = (ev.card
      ? '<a class="cal-jump" href="#tasks-' + esc(ev.card) + '">跳看板卡 ' + esc(ev.card) + '</a>' : '') +
      '<a class="cal-jump" href="#agents-sched">跳排程</a>';
    else if (ev.source === 'mac') jump = (ev.card
      ? '<a class="cal-jump" href="#tasks-' + ev.card + '">跳看板卡 ' + ev.card + '</a>' : '') +
      '<a class="cal-jump" href="#agents-mac">跳 Mac 排隊</a>';
    else if (ev.source === 'alert') jump = '<a class="cal-jump" href="' + esc(ev.go || '#alerts') + '">跳警示</a>';
    else if (ev.source === 'version') jump = '<a class="cal-jump" href="#live">跳即時監控</a>';
    var src = { board: '看板事件', schedule: '排程（muse 排定任務）', macwake: 'Mac 叫醒', mac: 'Mac 排隊（正在做／最近）', alert: '警示（目前觸發中）', version: '正式站版本' }[ev.source];
    return '<section class="card cal-detail" aria-label="事件明細">' +
      '<div class="cal-detail-h"><h3>事件明細</h3>' +
      '<button type="button" class="cal-close" data-cal-close>關閉</button></div>' +
      '<p class="cal-detail-t">' + markOf(ev) + ' ' + esc(ev.major ? '重大：' : '') + esc(ev.title) + '</p>' +
      '<dl><div><dt>agent</dt><dd>' + esc(ev.agent) + '</dd></div>' +
      '<div><dt>時間</dt><dd>' + dateStr(ev.at) + ' ' + hm(ev.at) + '（台北）' + (ev.planned ? '・預定' : '') + '</dd></div>' +
      '<div><dt>狀態</dt><dd>' + esc(ev.status) + (ev.detail ? '（' + esc(ev.detail) + '）' : '') + '</dd></div>' +
      '<div><dt>來源</dt><dd>' + esc(src) + (ev.rule ? '・' + esc(ev.rule) : '') + '</dd></div></dl>' +
      '<div class="cal-jumps">' + jump + '</div></section>';
  }
  function noteAggCount() {
    // 精簡模式留言由伺服器聚合只回件數（noteCount）；篩選就是「留言」時
    // 伺服器照全部回逐筆，不再聚合、也不准前端隱藏（Dot event 60167 第2項）。
    if (S.density !== 'important' || S.status === 'note') return 0;
    return (S.boardDay && S.boardDayKey === dayKey() && S.boardDay.noteCount) || 0;
  }
  function timelineHtml(events) {
    var isToday = S.date === today();
    var now = Date.now();
    var shown = events, noteAgg = noteAggCount();
    if (S.density === 'important' && S.status !== 'note') {
      shown = events.filter(function (ev) { return ev.kind !== 'note' || ev.major; });
    }
    var night = shown.filter(function (ev) { return tp(ev.at).getUTCHours() < 8; });
    var rest = shown.filter(function (ev) { return tp(ev.at).getUTCHours() >= 8; });
    var html = '';
    var nowRow = '<div class="cal-now" aria-label="現在時刻"><span>現在 ' + hm(now) + '</span><i></i></div>';
    // 凌晨現在線要在夜間正確時間位置（Dot 必修第4項）：展開時插在夜間事件之間，
    // 收合時放在夜間框內（不跑到 05:00 之後的日間區）。
    var nowInNight = isToday && tp(now).getUTCHours() < 8;
    var nowInserted = false;
    if (night.length) {
      var nightRows = '';
      if (S.nightOpen) {
        night.forEach(function (ev) {
          if (nowInNight && !nowInserted && ev.at > now) { nightRows += nowRow; nowInserted = true; }
          nightRows += eventRow(ev);
        });
        if (nowInNight && !nowInserted) { nightRows += nowRow; nowInserted = true; }
      } else if (nowInNight) {
        nightRows = nowRow; nowInserted = true;
      }
      html += '<div class="cal-night"><button type="button" class="cal-night-h" data-cal-night aria-expanded="' + S.nightOpen + '">' +
        '夜間 00:00–07:59 ' + (S.nightOpen ? '已展開' : '已收合') + '（' + night.length + ' 件）' +
        '<span>' + (S.nightOpen ? '收合' : '展開') + '</span></button>' +
        '<p class="cal-night-sub">' + night.slice(0, 6).map(function (ev) { return hm(ev.at); }).join('、') +
        (night.length > 6 ? ' 等' : '') + '・當日事件子集，不重複計數</p>' +
        nightRows + '</div>';
    }
    rest.forEach(function (ev) {
      if (isToday && !nowInserted && ev.at > now) { html += nowRow; nowInserted = true; }
      html += eventRow(ev);
    });
    if (isToday && !nowInserted) html += nowRow;
    if (noteAgg) {
      html += '<button type="button" class="cal-agg" data-cal-density="all">留言 ' + noteAgg +
        ' 件已聚合（精簡模式）・點此看全部</button>';
    }
    html += '<div class="cal-end">24:00</div>';
    return html;
  }
  function paint() {
    if (!host) return;
    if (composing) { pendingPaint = true; return; } // 組字中不換輸入框（Dot 必修第2項）
    ensureInit();
    var y = window.scrollY;
    var counts = dayCounts();
    var events = dayEvents();
    // 完整總數 vs 目前列出（Dot 必修第8項）：看板當日上限 5000 時，
    // 標題用後端完整總數（與月曆格同口徑），並明寫目前列出幾件。
    var boardListed = boardIncluded() && S.boardDay && S.boardDayKey === dayKey()
      ? (S.boardDay.events || []).length : 0;
    var clientListed = events.length - boardListed;
    var boardTotal = boardIncluded() && S.boardDay && S.boardDayKey === dayKey() &&
      typeof S.boardDay.total === 'number' ? S.boardDay.total : boardListed;
    var completeTotal = boardTotal + clientListed;
    var noteAgg = noteAggCount();
    // 已聚合的留言也算已呈現：全天只有 3 則留言時共 3 件、聚合列 3 件，
    // 不可寫目前列出 0 件或這天沒有事件（Dot event 60167 第2項）。
    var represented = events.length + noteAgg;
    var truncated = completeTotal > represented;
    var planned = events.filter(function (e) { return e.planned; }).length;
    var clientMajor = events.filter(function (e) { return e.source !== 'board' && e.major; }).length;
    var boardMajor = boardIncluded() && S.boardDay && S.boardDayKey === dayKey() &&
      typeof S.boardDay.major === 'number' ? S.boardDay.major
      : events.filter(function (e) { return e.source === 'board' && e.major; }).length;
    var major = boardMajor + clientMajor;
    var actual = completeTotal - planned;
    var p = S.date.split('-'), dow = WEEK[tp(dayStart(S.date)).getUTCDay()];
    var ready = boardReady();
    var fail = S.boardState === 'fail';
    var loading = !ready && !fail;
    var incomplete = incompleteSources();
    var loadingSrc = loadingSources();
    var stats;
    if (fail) stats = '資料暫時讀不到，正在重新讀取…';
    else if (loading) stats = '讀取中…';
    else if (loadingSrc.length) stats = (S.date === today() ? '今天（台北）・' : '') +
      loadingSrc.join('、') + '…件數待定';
    else if (incomplete.length) stats = (S.date === today() ? '今天（台北）・' : '') +
      '件數不完整（' + incomplete.join('、') + '，不當 0 件）：已列出 ' + represented + ' 件＝實際 ' +
      (represented - planned) + '（◆重大 ' + major + '）＋預定 ' + planned;
    else stats = (S.date === today() ? '今天（台北）・' : '') + '共 ' + completeTotal + ' 件' +
      (truncated ? '，目前列出 ' + represented + ' 件' : '') + '＝實際 ' +
      actual + '（◆重大 ' + major + '）＋預定 ' + planned;
    var body;
    if (fail) {
      body = '<p class="cal-state">資料暫時讀不到，正在重新讀取…（不會把讀不到顯示成 0 件）</p>';
    } else if (loading) {
      body = '<p class="cal-state">讀取中…</p>';
    } else if (!events.length && !noteAgg && loadingSrc.length) {
      body = '<p class="cal-state">' + loadingSrc.join('、') +
        '…件數待定（不會把還沒回來的來源顯示成 0 件）</p>' +
        (S.date === today()
          ? '<div class="cal-now" aria-label="現在時刻"><span>現在 ' + hm(Date.now()) + '</span><i></i></div>'
          : '');
    } else if (!events.length && !noteAgg) {
      var filtered = S.agent || S.type || S.status || S.q;
      body = '<p class="cal-state">' + (incomplete.length
        ? incomplete.join('、') + '，件數不完整（不當 0 件）；目前列出的來源沒有事件。'
        : filtered
          ? '篩選後沒有事件（共 0 件）。<button type="button" class="cal-clear" data-cal-clear>清除篩選</button>'
          : '這天沒有事件。') + '</p>' +
        // 空日也要畫現在線（Dot 必修第4項），回今天可定位到它。
        (S.date === today()
          ? '<div class="cal-now" aria-label="現在時刻"><span>現在 ' + hm(Date.now()) + '</span><i></i></div>'
          : '');
    } else {
      body = timelineHtml(events);
    }
    var srcNote = '來源：看板事件（建立／狀態／留言）' +
      (S.schedState === 'fail' ? '・排程讀不到' + (schedRelevant() ? '，月曆格與時間軸件數不完整' : '')
        : S.schedState === 'partial' ? '・排程（已讀部分照列；有 ' + S.schedUnread +
          ' 個 muse 未讀取' + (schedRelevant() ? '，月曆格與時間軸件數不完整' : '') + '）'
        : S.schedState === 'loading' ? '・排程讀取中' + (schedRelevant() ? '，件數待定' : '')
        : '・排程（最近一次實際＋未來預定，高頻一行彙總，完整歷史查不到）') +
      (S.macState === 'fail' ? '・Mac 排隊讀不到' + (macRelevant() ? '，月曆格與時間軸件數不完整' : '')
        : S.macState === 'loading' ? '・Mac 排隊讀取中' + (macRelevant() ? '，件數待定' : '')
        : '・Mac 排隊（正在做／最近已接；排隊中 ' + S.macQueued + ' 件沒有預定時刻，不放時間軸）') +
      (S.schedules && Array.isArray(S.schedules.macWakes)
        ? '・Mac 叫醒：' + (S.schedules.at
            ? dateStr(S.schedules.at) + ' ' + hm(S.schedules.at) + ' 更新' : '已接')
        : S.schedState === 'loading' ? '・Mac 叫醒讀取中'
        : S.schedState === 'fail' ? '・Mac 叫醒讀不到'
        : '・Mac 叫醒的工作還沒接') +
      '・警示（目前觸發中，歷史查不到）・換版（目前版本，歷史查不到）' +
      (truncated && ready ? '・當日看板事件共 ' + boardTotal + ' 件，目前列出 ' + boardListed + ' 件' : '') +
      (S.density === 'important' && ready && S.boardDay && S.boardDay.noteCount
        ? '・留言 ' + S.boardDay.noteCount + ' 件精簡模式只計件數，點「全部」分段讀完' : '');
    var active = document.activeElement;
    var qFocus = active && active.hasAttribute && active.hasAttribute('data-cal-q')
      ? { value: active.value, start: active.selectionStart, end: active.selectionEnd } : null;
    host.innerHTML =
      '<header class="vh"><div><h1>月曆</h1><p>智慧月曆＋當日 24 小時時間軸・台北時間・點任一天看該日</p></div></header>' +
      '<div class="cal-layout">' + calendarHtml(counts) +
      '<section class="card cal-day" aria-label="當日時間軸">' +
      '<div class="cal-day-h"><h2>' + (+p[1]) + ' 月 ' + (+p[2]) + ' 日（' + dow + '）24 小時時間軸</h2>' +
      '<button type="button" class="cal-today" data-cal-today>回今天</button></div>' +
      '<p class="cal-stats">' + esc(stats) + '</p>' +
      filtersHtml() +
      '<div class="cal-timeline">' + body + '</div>' +
      '<p class="cal-src">' + esc(srcNote) + '</p>' +
      '</section></div>';
    bind();
    if (qFocus) {
      var q2 = host.querySelector('[data-cal-q]');
      if (q2) {
        q2.value = qFocus.value;
        if (q2.focus) q2.focus();
        if (q2.setSelectionRange && qFocus.start != null) {
          try { q2.setSelectionRange(qFocus.start, qFocus.end); } catch (e) { /* search 型別不支援時略過 */ }
        }
      }
    }
    if (S.restore) { window.scrollTo(0, S.scrollY); S.restore = false; S.wantNow = false; }
    else if (S.wantNow && ready) {
      S.wantNow = false;
      var nowEl = host.querySelector('.cal-now') || host.querySelector('.cal-timeline');
      if (nowEl && nowEl.scrollIntoView) nowEl.scrollIntoView({ block: 'center' });
    } else if (S.returnToId != null) {
      var backId = S.returnToId; S.returnToId = null;
      var rowEl = host.querySelector('[data-cal-ev="' + backId + '"]');
      if (rowEl && rowEl.scrollIntoView) rowEl.scrollIntoView({ block: 'nearest' });
      else if (Math.abs(window.scrollY - y) > 1 && y > 0) window.scrollTo(0, y);
    }
    else if (Math.abs(window.scrollY - y) > 1 && y > 0) window.scrollTo(0, y);
  }
  function bind() {
    host.querySelectorAll('[data-cal-day]').forEach(function (b) {
      b.addEventListener('click', function () {
        S.date = b.getAttribute('data-cal-day');
        S.month = S.date.slice(0, 7);
        S.openId = null; S.nightOpen = false;
        S.wantNow = S.date === today();
        load();
      });
    });
    host.querySelectorAll('[data-cal-month]').forEach(function (b) {
      b.addEventListener('click', function () {
        S.month = addMonths(S.month, +b.getAttribute('data-cal-month'));
        load();
      });
    });
    host.querySelectorAll('[data-cal-today]').forEach(function (b) {
      b.addEventListener('click', function () {
        S.date = today(); S.month = S.date.slice(0, 7); S.openId = null;
        S.wantNow = true;
        load();
      });
    });
    host.querySelectorAll('[data-cal-filter]').forEach(function (sel) {
      sel.addEventListener('change', function () {
        S[sel.getAttribute('data-cal-filter')] = sel.value;
        S.openId = null;
        load();
      });
    });
    var q = host.querySelector('[data-cal-q]');
    if (q) {
      var qt = null;
      var submitQ = function () {
        clearTimeout(qt);
        qt = setTimeout(function () {
          if (composing) return;
          var v = q.value.trim();
          if (v === S.q) return;
          S.q = v; S.openId = null; load();
        }, 350);
      };
      q.addEventListener('compositionstart', function () { composing = true; clearTimeout(qt); });
      q.addEventListener('compositionend', function () {
        composing = false;
        if (pendingPaint) { pendingPaint = false; paint(); }
        submitQ();
      });
      q.addEventListener('input', function (e) {
        if (e && e.isComposing) composing = true;
        if (composing) return;
        submitQ();
      });
    }
    host.querySelectorAll('[data-cal-density]').forEach(function (b) {
      b.addEventListener('click', function () {
        var d = b.getAttribute('data-cal-density');
        if (d === S.density) return;
        S.density = d; S.openId = null; load();
      });
    });
    var night = host.querySelector('[data-cal-night]');
    if (night) night.addEventListener('click', function () { S.nightOpen = !S.nightOpen; paint(); });
    var clear = host.querySelector('[data-cal-clear]');
    if (clear) clear.addEventListener('click', function () {
      S.agent = ''; S.type = ''; S.status = ''; S.q = ''; load();
    });
    host.querySelectorAll('[data-cal-ev]').forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-cal-ev');
        if (String(S.openId) === id) { S.openId = null; S.returnToId = id; }
        else S.openId = id;
        paint();
      });
    });
    host.querySelectorAll('[data-cal-close]').forEach(function (b) {
      b.addEventListener('click', function () {
        S.returnToId = S.openId; S.openId = null; paint();
      });
    });
    host.querySelectorAll('.cal-jump').forEach(function (a) {
      a.addEventListener('click', function () { S.scrollY = window.scrollY; S.restore = true; });
    });
  }

  function mount(el) {
    ensureInit();
    host = el;
    if (!S.restore && S.date === today()) S.wantNow = true;
    paint();
    load();
    clearInterval(timer);
    timer = setInterval(function () {
      // 現在線每分鐘更新；正在搜尋輸入時不重畫，避免打斷
      if (!host || !document.contains(host)) return;
      var a = document.activeElement;
      if (a && a.hasAttribute && a.hasAttribute('data-cal-q')) return;
      if (S.date === today()) paint();
    }, 60000);
    return function dispose() {
      S.scrollY = window.scrollY;
      if (host === el) host = null;
      clearInterval(timer); clearTimeout(retryTimer);
    };
  }

  window.HubCalendar = { mount: mount, _state: S, _clientEvents: clientEvents,
    _clockOf: clockOf, _ruleOf: ruleOf, _scheduleEvents: scheduleEvents, _alertEvents: alertEvents, _macEvents: macEvents, _macWakeEvents: macWakeEvents, _dateStr: dateStr, _load: load, _paint: paint };
})();
