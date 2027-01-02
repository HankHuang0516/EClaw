/* global window, document, fetch, setInterval, clearInterval, setTimeout, clearTimeout */
'use strict';
/* 看板卡 1619：中樞「月曆」智慧月曆＋當日 24 小時時間軸（Dot 目標圖 v4 通過後實作）。
   資料來源逐項（查不到寫查不到，不造假）：
   1. 看板：GET /api/aihankapps/hub/calendar（逐日彙總）＋ /calendar/day（當日逐筆），
      讀看板事件表（建立／狀態變化／留言），留言內文不送，明細跳回看板卡。
   2. 排程：GET /api/aihankapps/hub/ops/muse-schedules（既有排程頁同一來源）：
      上次執行＝實際（成功／失敗照原文判定），下次／每日時刻展開＝預定，不冒充已執行；
      排程完整歷史查不到，只列最近一次實際執行。
   3. 警示：HubData.ALERTS（目前觸發中，含起始時間）；已結束警示歷史查不到。
   4. 合併換版：GET /api/version 的 build_time（目前版本上線時刻）；歷史換版時刻查不到。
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
    boardState: 'idle', schedState: 'idle', loadedAt: 0,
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
  function scheduleEvents() {
    var out = [];
    if (!S.schedules || !S.schedules.muses) return out;
    var now = Date.now();
    var monthFrom = dayStart(S.month + '-01');
    var nextMonth = addMonths(S.month, 1);
    var monthTo = dayStart(nextMonth + '-01');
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
        if (i.on) {
          var clock = i.once ? null : clockOf(i.rule);
          if (clock) {
            // 每日排程：展開本月未來時刻為預定（過去不補列，避免冒充已執行）
            for (var t = monthFrom; t < monthTo; t += DAY) {
              var at = t + (+clock.slice(0, 2)) * 3600000 + (+clock.slice(3)) * 60000;
              if (at > now) out.push(Object.assign({}, base, {
                id: 'sched-plan-' + id + '-' + idx + '-' + dateStr(at), at: at,
                kind: 'plan', planned: true, major: false, status: '預定' }));
            }
          } else if (i.nextAt && i.nextAt > now) {
            out.push(Object.assign({}, base, { id: 'sched-next-' + id + '-' + idx, at: i.nextAt,
              kind: 'plan', planned: true, major: false, status: '預定' }));
          }
        }
      });
    });
    return out;
  }
  function alertEvents() {
    var alerts = (window.HubData && window.HubData.ALERTS) || [];
    return alerts.filter(function (a) { return a && a.since; }).map(function (a, i) {
      return { id: 'alert-' + (a.ref || i), at: a.since, source: 'alert', type: '警示',
        kind: 'alert', planned: false, major: true, agent: '中樞',
        title: a.title || '警示', status: a.ack ? '警示（已確認）' : '警示中',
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
    return scheduleEvents().concat(alertEvents(), versionEvents());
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
        success: ev.status === '排程成功', fail: ev.status === '排程失敗', planned: ev.planned,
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
  // 資料對應的條件鍵：換日／換月／換篩選後，舊條件的數字不准畫在新條件底下。
  function monthKey() { return [S.month, S.agent, S.type, S.status, S.q].join('|'); }
  function dayKey() { return [S.date, S.agent, S.type, S.status, S.q].join('|'); }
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
    if (needSched) { S.schedules = null; S.schedState = 'loading'; }
    paint();
    var jobs = [];
    if (boardIncluded()) {
      jobs.push(getJson('/api/aihankapps/hub/calendar?' + qs({ month: S.month })).then(function (j) {
        if (my === seq) { S.boardMonth = j; S.boardMonthKey = mk; }
      }));
      jobs.push(getJson('/api/aihankapps/hub/calendar/day?' + qs({ date: S.date })).then(function (j) {
        if (my === seq) { S.boardDay = j; S.boardDayKey = dk; }
      }));
    } else {
      S.boardMonth = { days: {}, agents: [] }; S.boardMonthKey = mk;
      S.boardDay = { events: [], total: 0 }; S.boardDayKey = dk;
    }
    if (needSched) {
      jobs.push(getJson('/api/aihankapps/hub/ops/muse-schedules').then(function (j) {
        if (my !== seq) return; // 過時回應不准蓋掉新請求的資料（Dot 剩第1項）
        S.schedules = j; S.schedState = 'ok';
      }).catch(function () {
        if (my !== seq) return; // 較早的失敗回應不准清掉新資料
        // 排程查詢失敗：清掉舊排程並明確標不完整，不可把排程當 0 件（Dot 必修第1項）。
        S.schedules = null; S.schedState = 'fail';
      }));
      jobs.push(getJson('/api/version').then(function (j) {
        if (my !== seq) return;
        var at = Date.parse(j.build_time || '');
        S.version = isFinite(at) ? { at: at } : null;
      }).catch(function () { if (my === seq) S.version = null; }));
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
    if (ev.status === '已結案' || ev.status === '排程成功') return '✓';
    if (ev.status === '卡住') return '■';
    return '●';
  }
  // 目前篩選下排程事件本來會不會出現；會出現卻查不到，件數就是不完整。
  function schedRelevant() {
    if (S.type && S.type !== '排程') return false;
    return ['stuck', 'awaiting', 'done', 'doing', 'created', 'note'].indexOf(S.status) < 0;
  }
  function schedIncomplete() { return S.schedState === 'fail' && schedRelevant(); }
  function schedLoading() { return S.schedState === 'loading' && schedRelevant(); }
  function dayCounts() {
    // 月曆格：看板彙總（後端同篩選）＋前端來源事件（同篩選）
    var counts = {};
    if (!boardReady() || schedLoading()) return counts; // 未就緒／失敗／排程讀取中不畫件數，不殘留舊數字、不冒充完整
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
        (c && c.major ? '<span class="cal-major">◆' + c.major + '<span class="cal-major-w">重大</span></span>' : '') +
        (c ? '<span class="cal-n"><span class="cal-n-w">共</span>' + c.total + '件</span><span class="cal-bar"><i style="width:' + busy + '%"></i></span>' : '') +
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
      '<p class="cal-legend">◆ 重大（卡住／結案／Hank 交代／警示／排程失敗／換版）　■ 卡住　● 一般　✓ 結案／成功　○ 預定</p>' +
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
        ['看板', '排程', '警示', '換版'].map(function (t) { return opt(t, t, S.type); }).join('') + '</select></label>' +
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
      (ev.planned ? '・預定（還沒發生）' : '') + (doing ? '・進行中' : '') + '</small></span></button>' +
      (String(S.openId) === String(ev.id) ? detailHtml(ev) : '');
  }
  function detailHtml(ev) {
    if (!ev) return '';
    var jump = '';
    if (ev.source === 'board') jump = '<a class="cal-jump" href="#tasks-' + ev.taskId + '">跳看板卡 ' + ev.taskId + '</a>';
    else if (ev.source === 'schedule') jump = (ev.card
      ? '<a class="cal-jump" href="#tasks-' + esc(ev.card) + '">跳看板卡 ' + esc(ev.card) + '</a>' : '') +
      '<a class="cal-jump" href="#agents-sched">跳排程</a>';
    else if (ev.source === 'alert') jump = '<a class="cal-jump" href="' + esc(ev.go || '#alerts') + '">跳警示</a>';
    else if (ev.source === 'version') jump = '<a class="cal-jump" href="#live">跳即時監控</a>';
    var src = { board: '看板事件', schedule: '排程（muse 排定任務）', alert: '警示（目前觸發中）', version: '正式站版本' }[ev.source];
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
  function timelineHtml(events) {
    var isToday = S.date === today();
    var now = Date.now();
    var shown = events, noteAgg = 0;
    if (S.density === 'important') {
      shown = events.filter(function (ev) { return ev.kind !== 'note' || ev.major; });
      noteAgg = events.length - shown.length;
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
    var truncated = completeTotal > events.length;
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
    var incomplete = schedIncomplete();
    var stats;
    if (fail) stats = '資料暫時讀不到，正在重新讀取…';
    else if (loading) stats = '讀取中…';
    else if (schedLoading()) stats = (S.date === today() ? '今天（台北）・' : '') +
      '排程讀取中…件數待定';
    else if (incomplete) stats = (S.date === today() ? '今天（台北）・' : '') +
      '件數不完整（排程查不到，不當 0 件）：已列出 ' + events.length + ' 件＝實際 ' +
      (events.length - planned) + '（◆重大 ' + major + '）＋預定 ' + planned;
    else stats = (S.date === today() ? '今天（台北）・' : '') + '共 ' + completeTotal + ' 件' +
      (truncated ? '，目前列出 ' + events.length + ' 件' : '') + '＝實際 ' +
      actual + '（◆重大 ' + major + '）＋預定 ' + planned;
    var body;
    if (fail) {
      body = '<p class="cal-state">資料暫時讀不到，正在重新讀取…（不會把讀不到顯示成 0 件）</p>';
    } else if (loading) {
      body = '<p class="cal-state">讀取中…</p>';
    } else if (!events.length && schedLoading()) {
      body = '<p class="cal-state">排程讀取中…件數待定（不會把還沒回來的排程顯示成 0 件）</p>' +
        (S.date === today()
          ? '<div class="cal-now" aria-label="現在時刻"><span>現在 ' + hm(Date.now()) + '</span><i></i></div>'
          : '');
    } else if (!events.length) {
      var filtered = S.agent || S.type || S.status || S.q;
      body = '<p class="cal-state">' + (incomplete
        ? '排程查不到，件數不完整（不當 0 件）；目前列出的來源沒有事件。'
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
      (S.schedState === 'fail' ? '・排程查不到，月曆格與時間軸件數不完整'
        : S.schedState === 'loading' ? '・排程讀取中，件數待定'
        : '・排程（最近一次實際＋未來預定，完整歷史查不到）') +
      '・警示（目前觸發中，歷史查不到）・換版（目前版本，歷史查不到）' +
      (truncated && ready ? '・當日看板事件共 ' + boardTotal + ' 件，目前列出前 ' + boardListed + ' 件（上限 5000）' : '');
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
      b.addEventListener('click', function () { S.density = b.getAttribute('data-cal-density'); paint(); });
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
    _clockOf: clockOf, _dateStr: dateStr, _load: load, _paint: paint };
})();
