/* global window, document, Event */
'use strict';
/* 看板卡 1398 第二段：主機（VPS）監控畫面，照 Dot 定稿 v1。
   資料來自 GET /api/aihankapps/hub/host（vps-monitor 每分鐘寫的 now/history）。
   讀不到寫「讀不到」不寫 0；超過 5 分鐘整塊「資料停了」變淡、取消正常標籤。 */
(function () {
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var svcSort = 'mem', svcAll = false;
  // 整頁 render 也保留：展開與選點狀態記在模組，cardHtml 生成時帶回（Dot 邊界）。
  var detailsOpen = {}, selectedPts = {};
  var NA = '<span class="muted">讀不到</span>';
  function gb(b) { return b == null ? null : (b / 1073741824); }
  function fmtGb(b) { var v = gb(b); return v == null ? NA : (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' GB'; }
  function fmtMb(b) { return b == null ? NA : b >= 1073741824 ? fmtGb(b) : b < 1048576 ? Math.round(b / 1024) + ' KB' : Math.round(b / 1048576) + ' MB'; }
  function fmtPct(v) { return v == null ? NA : (Math.round(v * 10) / 10) + '%'; }
  function fmtBps(v) { return v == null ? NA : (v / 1048576).toFixed(2) + ' MB/s'; }
  function ago(ms) {
    if (ms == null) return '讀不到';
    var s = Math.round(ms / 1000);
    if (s < 90) return s + ' 秒前';
    if (s < 5400) return Math.round(s / 60) + ' 分鐘前';
    return Math.round(s / 3600) + ' 小時前';
  }
  function stamp(ms) {
    if (!ms) return '';
    var d = new Date(ms + 8 * 3600000); // 固定台北時間，不用裝置本地時區
    return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' ' +
      String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  }
  // 白話名（Mac 真資料第 5 點）：畫面主名用白話，原名小字保留在服務表。
  var PLAIN = { 'eclaw': 'EClaw', 'eclaw-db': 'EClaw 資料庫', 'wishlist-db': 'Wishlist 資料庫',
                'wishlist': 'Wishlist 網站' };
  function plainName(name) { return name === 'wishlist' ? 'Wishlist' : PLAIN[name] || name || ''; }
  function nameHtml(name) {
    return PLAIN[name]
      ? '<b>' + esc(PLAIN[name]) + '</b> <span class="muted host-orig">' + esc(name) + '</span>'
      : '<b>' + esc(name || '') + '</b>';
  }
  // 門檻判定：回 '' | 'warn' | 'crit'
  function level(v, warn, crit) { return v == null ? '' : v >= crit ? 'crit' : v >= warn ? 'warn' : ''; }
  // 記憶體照「還可用」嚴格邊界判定，健康/量表/文字色/最接近上限共用：可用 20% 不警示、10% 注意不警戒。
  function memLevel(availPct) {
    return availPct == null ? '' : availPct < 10 ? 'crit' : availPct < 20 ? 'warn' : '';
  }
  function meter(pct, warn, crit, lvOverride) {
    if (pct == null) return '';
    var lv = lvOverride !== undefined ? lvOverride : level(pct, warn, crit);
    return '<span class="meter host-meter"><i class="' + (lv ? 'is-' + lv : '') +
      '" style="width:' + Math.min(100, Math.max(0, pct)).toFixed(0) + '%"></i>' +
      '<em style="left:' + warn + '%"></em><em style="left:' + crit + '%"></em></span>';
  }
  function healthOf(p) {
    if (!p || p.state === 'missing' || p.state === 'corrupt' || !p.now)
      return { lv: 'crit', text: '主機資料讀不到', reasons: [] };
    if (p.state === 'stale')
      return { lv: 'warn', text: '資料停了', reasons: ['上次更新 ' + ago(p.ageMs) + '，現在待確認'] };
    var h = p.now.host || {}, reasons = [], lv = '';
    var add = function (l, t) { if (l) { reasons.push(t); if (l === 'crit' || !lv) lv = l; } };
    add(level(h.cpuPct, 80, 95), 'CPU ' + fmtPct(h.cpuPct));
    add(level(h.load1, 4, 8), '平均負載 ' + (h.load1 == null ? '讀不到' : h.load1));
    var memAvailPct = h.memTotalBytes && h.memAvailableBytes != null
      ? 100 * h.memAvailableBytes / h.memTotalBytes : null;
    if (memLevel(memAvailPct))
      add(memLevel(memAvailPct), '記憶體還可用 ' + fmtPct(memAvailPct));
    add(level(h.swapUsedPct, 50, 80), '備用空間用了 ' + fmtPct(h.swapUsedPct));
    var diskPct = h.diskTotalBytes && h.diskUsedBytes != null ? 100 * h.diskUsedBytes / h.diskTotalBytes : null;
    add(level(diskPct, 80, 90), '磁碟用了 ' + fmtPct(diskPct));
    add(level(h.inodeUsedPct, 80, 90), '檔案數量用了 ' + fmtPct(h.inodeUsedPct));
    add(level(h.diskBusyPct, 60, 90), '磁碟忙碌 ' + fmtPct(h.diskBusyPct));
    add(level(h.pressureCpuPct, 20, 50), 'CPU 等待 ' + fmtPct(h.pressureCpuPct));
    add(level(h.pressureMemPct, 20, 50), '記憶體等待 ' + fmtPct(h.pressureMemPct));
    add(level(h.pressureIoPct, 20, 50), '磁碟等待 ' + fmtPct(h.pressureIoPct));
    if (h.failedUnitCount >= 1) add('crit', '系統服務失敗 ' + h.failedUnitCount + ' 個');
    if (h.oomKills24h >= 1) add('warn', '近 24 小時有程式因記憶體不足被強制關掉 ' + h.oomKills24h + ' 次');
    if (h.rebootRequired) add('warn', '需要重開機');
    ((p.now.services || {}).items || []).forEach(function (sv) {
      if (sv.memBytes != null && sv.memLimitBytes) {
        var pct = 100 * sv.memBytes / sv.memLimitBytes;
        add(level(pct, 80, 90), plainName(sv.name) + ' 記憶體用了自己上限的 ' + fmtPct(pct));
      }
    });
    var core = [h.cpuPct,h.load1,h.memTotalBytes,h.memAvailableBytes,h.diskTotalBytes,h.diskUsedBytes];
    if (core.every(function(v){return v==null;})) return {lv:'crit',text:'主機指標讀不到',reasons:['全部主機指標讀不到']};
    var svcAt=(p.now.services||{}).updatedAt;
    if (svcAt && Date.now()-svcAt*1000>5*60*1000) add('warn','服務資料停了（'+ago(Date.now()-svcAt*1000)+'）・待確認');
    var missing = (p.now.checks || {}).missingCount;
    if (missing >= 1) add('crit', '名單上的服務少了 ' + missing + ' 個');
    return { lv: lv, text: lv ? '需要注意' : '已取得的主機讀數正常', reasons: reasons };
  }
  function nearest(p) {
    var h = (p && p.now && p.now.host) || {};
    var memAvailPct = h.memTotalBytes && h.memAvailableBytes != null
      ? 100 * h.memAvailableBytes / h.memTotalBytes : null;
    var diskPct = h.diskTotalBytes && h.diskUsedBytes != null ? 100 * h.diskUsedBytes / h.diskTotalBytes : null;
    var memUsed = h.memTotalBytes && h.memUsedBytes != null ? 100 * h.memUsedBytes / h.memTotalBytes : null;
    var rows = [
      ['CPU', h.cpuPct, 80, 95], ['記憶體', memUsed, 80, 90], ['磁碟', diskPct, 80, 90],
      ['備用空間', h.swapUsedPct, 50, 80], ['檔案數量', h.inodeUsedPct, 80, 90],
      ['磁碟忙碌', h.diskBusyPct, 60, 90], ['CPU 等待', h.pressureCpuPct, 20, 50],
      ['記憶體等待', h.pressureMemPct, 20, 50], ['磁碟等待', h.pressureIoPct, 20, 50]
    ].filter(function (r) { return r[1] != null; })
     .map(function (r) { return { name: r[0], pct: r[1], warn: r[2], crit: r[3],
       lv: r[0]==='記憶體' ? memLevel(memAvailPct) : level(r[1], r[2], r[3]), ratio: r[1] / r[2] }; })
     .sort(function (a, b) {
       var rank = { crit: 2, warn: 1, '': 0 };
       return rank[b.lv] - rank[a.lv] || b.ratio - a.ratio;
     });
    return rows[0] || null;
  }
  function biggestService(p) {
    var items = ((p && p.now && p.now.services) || {}).items || [];
    var known = items.filter(function (s) { return s.memBytes != null; });
    if (!known.length) return null;
    return known.slice().sort(function (a, b) { return b.memBytes - a.memBytes; })[0];
  }
  function staleCls(p) { return p && p.state === 'stale' ? ' is-stale' : ''; }
  function updatedLine(p) {
    if (!p || !p.updatedAt) return '更新時間讀不到';
    return ago(p.ageMs) + '更新（' + stamp(p.updatedAt) + '）';
  }

  function stripHtml(p) {
    var health = healthOf(p), near = nearest(p), big = biggestService(p);
    var h = (p && p.now && p.now.host) || {};
    var diskPct = h.diskTotalBytes && h.diskUsedBytes != null
      ? 100 * h.diskUsedBytes / h.diskTotalBytes : null;
    var items = ((p && p.now && p.now.services) || {}).items || [];
    var running = items.filter(function (sv) { return sv.state === 'running'; }).length;
    var measured = items.filter(function (sv) { return sv.memBytes != null; }).length;
    var total = Math.max(14, items.length);
    var pill = !p || p.state === 'missing' || p.state === 'corrupt' || !p.now ? '讀不到'
      : p.state === 'stale' ? '資料停了' : health.lv ? '注意' : '正常';
    var svcMissing = !p || !p.now || !items.length;
    return '<button type="button" class="card host-strip' + staleCls(p) + '" data-host-jump data-host-key="host-strip">' +
      '<b>主機</b><span class="pill ' +
      (health.lv === 'crit' ? 'crit' : health.lv === 'warn' ? 'warn' : 'ok') + '">' + pill + '</span>' +
      '<span>線路</span><span class="pill ' + (lineNow(p).lv || 'info') + '">' + lineNow(p).text + '</span>' +
      '<span>磁碟 ' + fmtPct(diskPct) + '</span>' +
      '<span>' + (svcMissing ? '服務讀不到' : '服務 ' + running + '/' + total) + '</span>' +
      '<span>最接近上限：' + (near ? esc(near.name) + ' ' + fmtPct(near.pct) : '讀不到') + '</span>' +
      '<span>吃最多的服務：' + (big ? esc(plainName(big.name)) + ' ' + fmtMb(big.memBytes) : '讀不到') + '</span>' +
      '<span>已量測覆蓋 ' + measured + '/' + total + '</span></button>';
  }

  function capCard(title, pct, warn, crit, lines, lvOverride) {
    var lv = lvOverride !== undefined ? lvOverride : level(pct, warn, crit);
    return '<div class="host-cap"><div class="host-cap-h"><b>' + title + '</b>' +
      '<span class="host-cap-n' + (lv ? ' is-' + lv : '') + '">' + fmtPct(pct) + '</span></div>' +
      meter(pct, warn, crit, lv) +
      '<p class="muted">' + lines + '</p></div>';
  }
  // 走勢實際粒度與固定覆蓋分母：24h 每 5 分鐘一桶、7d/30d 每 1 小時一桶。
  var WINCFG = { '24h': { bucket: 300, span: 86400, den: 288 },
                 '7d': { bucket: 3600, span: 604800, den: 168 },
                 '30d': { bucket: 3600, span: 2592000, den: 720 } };
  var sparkCfg = WINCFG['24h'];
  function spark(points, key, fmt, unit) {
    var cfg = sparkCfg, w = 260, h = 40;
    var isBps = /Bps$/.test(key);
    var isCount = key === 'failedUnits' || key === 'oom';
    var fmtVal = function (v) {
      return isBps ? (v / 1048576).toFixed(2) + ' MB/s'
                   : (isCount ? Math.ceil(v) : Math.round(v * 100) / 100) + (unit || '');
    };
    var maxLabel = (cfg.bucket === 300 ? '5 分鐘平均最高' : '每小時平均最高') + (isCount ? '（平均向上取整）' : '') + ' ';
    var lastAt = null;
    points.forEach(function (pt) {
      if (pt && typeof pt.at === 'number' && isFinite(pt.at)) lastAt = pt.at;
    });
    var to = lastAt == null ? null : lastAt + cfg.bucket;
    var from = to == null ? null : to - cfg.span;
    var inWin = function (pt) {
      return !pt || typeof pt.at !== 'number' || from == null || (pt.at >= from && pt.at < to);
    };
    var known = points.filter(function (pt) { return pt && pt[key] != null && inWin(pt); });
    if (!known.length)
      // 全部桶空資料：占位可聚焦且用圖表穩定鍵，repaint 焦點回這裡不落 BODY，
      // 只寫讀不到狀態，不保留舊選點讀數（Dot 邊界）。
      return '<span class="muted host-spark-empty" tabindex="0" role="group" data-host-key="spark-' + key +
        '" aria-label="' + esc(fmt + '走勢還沒有走勢，讀不到') + '">還沒有走勢</span>';
    var max = Math.max.apply(null, known.map(function (pt) { return pt[key]; }));
    var d = '', pen = false, dots = '', prevAt = null, ptIdx = 0, selIdx = null, selLabel = '';
    points.forEach(function (pt, i) {
      var v = pt ? pt[key] : null;
      var at = pt && typeof pt.at === 'number' && isFinite(pt.at) ? pt.at : null;
      if (v == null || !inWin(pt)) { pen = false; prevAt = at; return; }
      // 缺一桶以上（間隔超過 1.5 個粒度）就斷線，不把缺口連成直線。
      if (at != null && prevAt != null && at - prevAt > cfg.bucket * 1.5) pen = false;
      var x = at != null && from != null ? (at - from) / cfg.span * w
        : (cfg.den > 1 ? (i + cfg.den - points.length) / (cfg.den - 1) * w : 0);
      x = Math.min(w, Math.max(0, x));
      var y = max ? h - v / max * (h - 4) - 2 : h - 2;
      d += (pen ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
      pen = true; prevAt = at;
      var label = fmt + ' ' + (at ? stamp(at * 1000) : '') + '：' + fmtVal(v) +
        (isCount ? '（原平均 ' + (Math.round(v * 100) / 100) + '，向上取整）' : '');
      var dotKey = 'pt-' + key + '-' + (at == null ? 'i' + ptIdx : at);
      var isSel = selectedPts[key] === dotKey;
      if (isSel) { selIdx = ptIdx; selLabel = label; }
      dots += '<circle class="host-pt' + (isSel ? ' is-on' : '') + '" role="img" tabindex="-1" data-host-key="' + dotKey + '" data-i="' + (ptIdx++) +
        '" cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="4" fill="transparent" aria-label="' +
        esc(label) + '"><title>' + esc(label) + '</title></circle>';
    });
    var t0 = from == null ? '' : stamp(from * 1000);
    var tm = from == null ? '' : stamp((from + cfg.span / 2) * 1000);
    var t1 = to == null ? '' : stamp(to * 1000);
    var axis = from == null ? '' :
       '<g class="host-spark-axis"><line x1="0" y1="44" x2="' + w + '" y2="44" stroke="currentColor" stroke-width="0.5"/>' +
      '<text x="0" y="57" font-size="12">' + esc(t0) + '</text>' +
      '<text x="' + (w / 2) + '" y="57" font-size="12" text-anchor="middle">' + esc(tm) + '</text>' +
      '<text x="' + w + '" y="57" font-size="12" text-anchor="end">' + esc(t1) + '</text></g>';
    var maxText = isBps ? (max / 1048576).toFixed(2) : (isCount ? Math.ceil(max) : Math.round(max * 100) / 100);
    // Mac 真資料第 6 點：記錄還沒滿一個窗時寫開始記錄時間，不讓人以為前面是空的。
    var firstAt = null;
    known.forEach(function (pt) {
      if (pt && typeof pt.at === 'number' && isFinite(pt.at) &&
          (firstAt == null || pt.at < firstAt)) firstAt = pt.at;
    });
    return '<span class="host-spark-w"><svg tabindex="0" class="host-spark" data-host-key="spark-' + key + '"' +
      (selIdx == null ? '' : ' data-idx="' + selIdx + '"') + ' data-bucket="' + cfg.bucket +
      '" data-span="' + cfg.span + '" viewBox="0 0 ' + w + ' 60' +
      '" role="group" aria-label="' + esc(fmt + '走勢，' + maxLabel + fmtVal(max) +
        '，用左右方向鍵逐點查看，點按或觸控任一點顯示數值') + '">' +
      '<text x="0" y="12" font-size="12">' + maxText + '</text>' +
      '<text x="0" y="40" font-size="12">0</text>' +
      '<path d="' + d + '" fill="none" stroke="currentColor" stroke-width="1.5"/>' + dots + axis + '</svg>' +
      '<span class="muted host-spark-t">' + esc(maxLabel + fmtVal(max)) + '</span>' +
      '<span class="muted host-spark-v" data-host-out="spark-' + key + '" aria-live="polite">' + esc(selLabel) + '</span></span>';
  }
  // 逐點鍵盤（左右/Home/End）與點按/觸控：顯示該點數值，不靠 hover title。
  function activatePt(svg, pt, focusIt) {
    if (!svg || !pt) return;
    var pts = svg.querySelectorAll('circle.host-pt');
    for (var i = 0; i < pts.length; i++) pts[i].classList.remove('is-on');
    pt.classList.add('is-on');
    var chartKey = (svg.getAttribute('data-host-key') || '').replace(/^spark-/, '');
    if (chartKey) selectedPts[chartKey] = pt.getAttribute('data-host-key');
    svg.setAttribute('data-idx', pt.getAttribute('data-i'));
    var wrap = svg.parentNode;
    var out = wrap && wrap.querySelector('.host-spark-v');
    if (out) out.textContent = pt.getAttribute('aria-label') || '';
    if (focusIt && pt.focus) { try { pt.focus({ preventScroll: true }); } catch (e) { pt.focus(); } }
  }
  if (typeof document !== 'undefined' && document.addEventListener && !document.__hubHostPt) {
    document.__hubHostPt = true;
    document.addEventListener('toggle', function (e) {
      var d = e.target;
      if (d && d.getAttribute && d.tagName === 'DETAILS' && d.getAttribute('data-host-key'))
        detailsOpen[d.getAttribute('data-host-key')] = !!d.open;
    }, true);
    document.addEventListener('click', function (e) {
      var jump = e.target && e.target.closest && e.target.closest('[data-host-jump]');
      if (jump) { var t = document.getElementById('host-monitor');
        if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      var pt = e.target && e.target.closest && e.target.closest('circle.host-pt');
      if (pt) activatePt(pt.closest('svg.host-spark'), pt, true);
    });
    document.addEventListener('focusin', function (e) {
      var pt = e.target && e.target.closest && e.target.closest('circle.host-pt');
      if (pt) activatePt(pt.closest('svg.host-spark'), pt, false);
    });
    document.addEventListener('keydown', function (e) {
      var svg = e.target && e.target.closest && e.target.closest('svg.host-spark');
      if (!svg) return;
      var pts = svg.querySelectorAll('circle.host-pt');
      if (!pts.length) return;
      var cur = parseInt(svg.getAttribute('data-idx'), 10);
      if (isNaN(cur)) cur = -1;
      var next = null;
      if (e.key === 'ArrowRight') next = Math.min(pts.length - 1, cur + 1);
      else if (e.key === 'ArrowLeft') next = Math.max(0, cur < 0 ? 0 : cur - 1);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = pts.length - 1;
      if (next == null) return;
      e.preventDefault();
      activatePt(svg, pts[next], true);
    });
  }
  function detailRow(label, value, points, key, fmt, unit) {
    return '<div class="host-row"><span>' + label + '</span><b>' + value + '</b>' +
      spark(points, key, fmt || label, unit) + '</div>';
  }

  // Mac 重拍第 5 點：時間範圍/涵蓋/開始記錄在走勢區塊最上面寫一次，每張圖只留最高。
  function sparkNote(points, p) {
    var cfg = sparkCfg, ats = points.filter(function (pt) {
      return pt && typeof pt.at === 'number' && isFinite(pt.at); }).map(function (pt) { return pt.at; });
    var hf0 = p && p.files && p.files.history;
    var stale0 = hf0 && (hf0.state === 'stale' || hf0.state === 'missing' || hf0.state === 'corrupt' ||
      (hf0.ageMs != null && hf0.ageMs > 5 * 60 * 1000) ||
      (hf0.updatedAt && Date.now() - hf0.updatedAt > 5 * 60 * 1000));
    if (!ats.length) return '<p class="muted host-spark-note">' + (stale0 ? '走勢資料停了・' : '') +
      '還沒有走勢・涵蓋 0/' + cfg.den + ' 點</p>';
    var to = Math.max.apply(null, ats) + cfg.bucket, from = to - cfg.span;
    var inWin = ats.filter(function (at) { return at >= from && at < to; });
    var firstAt = Math.min.apply(null, inWin.length ? inWin : ats);
    var hf = p && p.files && p.files.history;
    var histStale = hf && (hf.state === 'stale' || hf.state === 'missing' || hf.state === 'corrupt' ||
      (hf.ageMs != null && hf.ageMs > 5 * 60 * 1000) ||
      (hf.updatedAt && Date.now() - hf.updatedAt > 5 * 60 * 1000));
    var startNote = firstAt > from + cfg.bucket * 1.5
      ? '・從 ' + stamp(firstAt * 1000) + ' 開始記錄' : '';
    return '<p class="muted host-spark-note">' + (histStale ? '走勢資料停了・' : '') + esc(stamp(from * 1000)) + '～' +
      esc(stamp(to * 1000)) + '・涵蓋 ' + inWin.length + '/' + cfg.den + ' 點' +
      esc(startNote) + '</p>';
  }
  // ---- 看板卡 1440 對外線路 ----
  var LINE_NAMES = [['cht', '台灣線路'], ['cloudflare', '國際線路 1'], ['google', '國際線路 2']];
  function lineLevel(v) { return v == null ? '' : v >= 50 ? 'crit' : v >= 5 ? 'warn' : 'ok'; }
  function lineNow(p) {
    var line = p && p.now && p.now.host && p.now.host.line;
    if (!line || !line.lossPct) return { lv: '', text: '讀不到', loss: null };
    var loss = line.lossPct.cht;
    var at = line.updatedAt == null ? null : (line.updatedAt > 1e12 ? line.updatedAt : line.updatedAt * 1000);
    if (loss == null) return { lv: '', text: '讀不到', loss: null };
    // 線路每 5 分鐘才量一次再加搬檔，正常就可能隔 5 分鐘以上；超過 12 分鐘才算停（Mac 1440）。
    if (at && Date.now() - at > 12 * 60 * 1000) return { lv: 'warn', text: '資料停了・待確認', loss: loss };
    if (loss >= 50) return { lv: 'crit', text: '線路中斷', loss: loss };
    if (loss >= 5) return { lv: 'warn', text: '掉包偏高', loss: loss };
    return { lv: 'ok', text: '現在正常', loss: loss };
  }
  function hm(sec) {
    var d = new Date(sec * 1000 + 8 * 3600000);
    return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  }
  // 斷線段：連續 >=50% 的 5 分鐘桶；缺值或缺桶就斷段，不猜。
  function lineOutages(points) {
    var out = [], cur = null;
    points.forEach(function (pt) {
      var v = pt ? pt.lineLossCht : null, at = pt && typeof pt.at === 'number' ? pt.at : null;
      if (v != null && v >= 50 && at != null) {
        if (cur && at - cur.lastAt <= 450) { cur.lastAt = at; if (v > cur.peak) { cur.peak = v; cur.peakAt = at; } cur.hostOk = cur.hostOk || pt.cpu != null; }
        else { if (cur) out.push(cur); cur = { from: at, lastAt: at, peak: v, peakAt: at, hostOk: pt.cpu != null }; }
      } else if (cur) { cur.to = at != null && at - cur.lastAt <= 450 ? at : cur.lastAt + 300; out.push(cur); cur = null; }
    });
    if (cur) { cur.to = null; out.push(cur); }
    return out;
  }
  // 一段線在 5%/50% 門檻處切開上色：紅色只出現在 >=50% 的部分。
  function lineSegs(points, from, to, w, h, padL, padT) {
    var segs = [], prev = null;
    var xy = function (at, v) { return [padL + (at - from) / (to - from) * w, padT + (100 - Math.min(100, Math.max(0, v))) / 100 * h]; };
    points.forEach(function (pt, idx) {
      var v = pt ? pt.lineLossCht : null, at = pt && typeof pt.at === 'number' ? pt.at : null;
      if (v == null || at == null || at < from || at > to) { prev = null; return; }
      if (prev && at - prev.at <= 450) {
        var cuts = [0, 1];
        [5, 50].forEach(function (th) {
          if ((prev.v - th) * (v - th) < 0) cuts.push((th - prev.v) / (v - prev.v));
        });
        cuts.sort(function (a, b) { return a - b; });
        for (var i = 0; i + 1 < cuts.length; i++) {
          var t0 = cuts[i], t1 = cuts[i + 1];
          var a = xy(prev.at + (at - prev.at) * t0, prev.v + (v - prev.v) * t0);
          var b = xy(prev.at + (at - prev.at) * t1, prev.v + (v - prev.v) * t1);
          var mid = prev.v + (v - prev.v) * (t0 + t1) / 2;
          segs.push({ lv: lineLevel(mid), d: 'M' + a[0].toFixed(1) + ' ' + a[1].toFixed(1) +
            'L' + b[0].toFixed(1) + ' ' + b[1].toFixed(1) });
        }
      } else if (!(points[idx + 1] && points[idx + 1].lineLossCht != null &&
                   points[idx + 1].at - at <= 450)) {
        var c = xy(at, v);
        segs.push({ lv: lineLevel(v), d: 'M' + c[0].toFixed(1) + ' ' + c[1].toFixed(1) +
          'L' + (c[0] + 0.1).toFixed(1) + ' ' + c[1].toFixed(1) });
      }
      prev = { at: at, v: v };
    });
    return segs;
  }
  // 編號超過 10 段也要有：①～⑩ 之後用 (11)、(12)…，圖與清單共用同一編號。
  function lineMark(i) { return i < 10 ? '①②③④⑤⑥⑦⑧⑨⑩'.charAt(i) : '(' + (i + 1) + ')'; }
  function lineChart(points, from, to, label, tickH, markers) {
    // 自適應寬度：圖表容器比視窗窄（頁邊距＋卡片內距約 62px，360 時容器約 298），
    // viewBox 以容器寬再留 10px 餘裕計算，縮放比 >1，軸字級 12 實際至少 12px。
    var vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 640;
    var W = Math.max(280, Math.min(640, vw - 72)), H = 190, padL = 38, padT = 22, w = W - padL - 8, h = 122;
    var y = function (v) { return padT + (100 - v) / 100 * h; };
    var grid = [100, 50, 5, 0].map(function (v) {
      return '<line x1="' + padL + '" y1="' + y(v) + '" x2="' + (padL + w) + '" y2="' + y(v) +
        '" class="host-line-grid"/><text x="' + (padL - 4) + '" y="' + (y(v) + (v === 0 ? 12 : v === 5 ? -3 : 4)) +
        '" font-size="12" text-anchor="end">' + v + '%</text>';
    }).join('');
    var ticks = '';
    var step = tickH * 3600;
    while (step / (to - from) * w < 52) step *= 2;
    for (var t = Math.ceil(from / step) * step; t <= to; t += step) {
      var x = padL + (t - from) / (to - from) * w;
      // 靠右緣的刻度靠右對齊、靠左緣的靠左對齊，置中會把末字裁出圖外。
      var anchor = x > W - 24 ? 'end' : x < 24 ? 'start' : 'middle';
      ticks += '<text x="' + x.toFixed(1) + '" y="' + (padT + h + 30) + '" font-size="12" text-anchor="' +
        anchor + '">' + hm(t) + '</text>';
    }
    var paths = lineSegs(points, from, to, w, h, padL, padT).map(function (s) {
      return '<path d="' + s.d + '" class="host-line-seg seg-' + s.lv + '"/>';
    }).join('');
    var marks = (markers || []).map(function (m, i) {
      var mx = padL + (m.at - from) / (to - from) * w;
      var my = padT + (100 - Math.min(100, m.peak)) / 100 * h;
      return '<text x="' + mx.toFixed(1) + '" y="' + Math.max(14, my - 6).toFixed(1) +
        '" font-size="14" text-anchor="middle" class="host-line-mark">' +
        lineMark(m.idx != null ? m.idx : i) + '</text>';
    }).join('');
    return '<svg class="host-line-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' +
      esc(label) + '">' + grid + paths + marks + ticks + '</svg>';
  }
  function lineHtml(p) {
    var hist = (p && p.history) || {};
    var points = (hist.points5m || []).filter(function (pt) {
      return pt && typeof pt.at === 'number' && isFinite(pt.at); })
      .slice().sort(function (a, b) { return a.at - b.at; });
    var lastAt = points.length ? points[points.length - 1].at : null;
    var to = lastAt == null ? null : lastAt + 300, from = to == null ? null : to - 86400;
    var win = from == null ? [] : points.filter(function (pt) { return pt.at >= from && pt.at < to; });
    var known = win.filter(function (pt) { return pt.lineLossCht != null; });
    var outages = lineOutages(win);
    var line = p && p.now && p.now.host && p.now.host.line;
    var nowRows = LINE_NAMES.map(function (n) {
      var loss = line && line.lossPct ? line.lossPct[n[0]] : null;
      var ms = line && line.avgMs ? line.avgMs[n[0]] : null;
      var bad = line && line.badSince ? line.badSince[n[0]] : null;
      var badTxt = loss == null ? '讀不到' : loss >= 50
        ? (bad ? '線路中斷（自 ' + hm(bad > 1e12 ? bad / 1000 : bad) + '）' : '線路中斷')
        : '目前未中斷';
      return '<div class="host-line-now"><span>' + n[1] + '</span><b>' +
        (loss == null ? '讀不到' : fmtPct(loss)) + '</b><span>平均延遲 ' +
        (ms == null ? '讀不到' : Math.round(ms) + ' ms') + '</span><span>' + badTxt + '</span></div>';
    }).join('');
    // 清單新的在上面，編號照時間先後（與放大圖一致）；超過 5 段收起來、可展開。
    var outRow = function (o, i) {
      return '<div class="host-line-out"><span>' + lineMark(i) + ' ' + hm(o.from) + '–' +
        (o.to == null ? '持續中' : hm(o.to)) + '</span><span>最高掉包 ' + fmtPct(o.peak) +
        '・' + (o.hostOk ? '主機正常，線路斷' : '主機當時讀不到') + '</span></div>';
    };
    var rowsNewFirst = outages.map(outRow).reverse();
    var list = outages.length ? rowsNewFirst.slice(0, 5).join('') +
      (rowsNewFirst.length > 5
        ? '<details class="host-line-more" data-host-key="host-line-more"' +
          (detailsOpen['host-line-more'] ? ' open' : '') +
          '><summary data-host-key="host-line-more-summary">展開其餘 ' +
          (rowsNewFirst.length - 5) + ' 段（較早）</summary>' +
          rowsNewFirst.slice(5).join('') + '</details>'
        : '')
      : '<p class="muted">最近 24 小時沒有掉包 50% 以上的時段。</p>';
    var zoom = '';
    if (outages.length) {
      // 只放大最近一群：相隔不到 2 小時算同一群。全部段都放大會拉滿 24 小時、編號疊在一起。
      var gStart = outages.length - 1;
      while (gStart > 0) {
        var prevEnd = outages[gStart - 1].to || outages[gStart - 1].lastAt + 300;
        if (outages[gStart].from - prevEnd >= 7200) break;
        gStart--;
      }
      var group = outages.slice(gStart);
      var zFrom = Math.floor(group[0].from / 3600) * 3600;
      var zEnd = group[group.length - 1].to || group[group.length - 1].lastAt + 300;
      var zTo = Math.ceil(zEnd / 3600) * 3600;
      if (zTo - zFrom < 7200) { zFrom -= 1800; zTo += 1800; }
      zoom = '<h3 class="host-h3">局部放大（' + hm(zFrom) + '–' + hm(zTo) +
        '，最近一群斷線，共 ' + group.length + ' 段）</h3>' +
        lineChart(win, zFrom, zTo, '台灣線路掉包局部放大', 1,
          group.map(function (o, i) { return { at: o.peakAt, peak: o.peak, idx: gStart + i }; }));
    }
    return '<div class="host-line"><h3 class="host-h3">對外線路（主機到台灣）</h3>' +
      '<p class="muted">最近 24 小時掉包，固定 0～100%，每 5 分鐘一點；缺值留空不畫 0。' +
      '圖上時間比實際晚約 3～8 分鐘。</p>' +
      '<p class="host-line-legend"><span class="lg-ok">未滿 5%</span>' +
      '<span class="lg-warn">5% 至未滿 50%</span><span class="lg-crit">50% 以上（線路中斷）</span></p>' +
      (known.length ? lineChart(win, from, to, '台灣線路最近 24 小時掉包折線', 4) + zoom
        : '<p class="muted">走勢讀不到。</p>') +
      '<h3 class="host-h3">斷線清單</h3>' + list +
      '<h3 class="host-h3">現在值</h3>' + nowRows + '</div>';
  }
  // 看板卡 1534：Railway 還剩什麼。資料搭 /host 回應的 railway 欄（讀追蹤卡固定格式留言）。
  // 次數／日期查不到照寫，不變 0；超過 26 小時整塊標「資料停了」變淡。
  function railwayRowHtml(r, i) {
    // 看板卡 1600：已刪只寫「1/2 已刪」（日期讀不到只寫「已刪」），不寫卡在／最快，
    // 明細不顯示刪除條件；next 開頭重複的「1/2 已刪，」拿掉。其他狀態不變。
    var deleted = r.state === '已刪';
    var dm = deleted && r.date ? /^0?(\d+)\/0?(\d+)$/.exec(String(r.date)) : null;
    var stuck = deleted
      ? '<span class="pill info">' + (dm ? dm[1] + '/' + dm[2] + ' 已刪' : '已刪') + '</span>'
      : r.firstHank
        ? '<span class="pill crit host-railway-hank">卡在 Hank</span>'
        : '<span class="pill info">卡在 ' + esc(r.stuckOn || '查不到') + '</span>' +
          (r.laterHank ? ' <span class="host-railway-later">之後還要 Hank 同意</span>' : '');
    // 看板卡 1607：不是日期但表上有字就直接顯示那段字，空白/查不到才寫查不到。
    var date = r.date ? esc(r.date) + (r.estimated ? ' 推估' : '')
      : r.dateText ? esc(r.dateText) : '查不到';
    var next = deleted
      ? String(r.next || '').replace(/^\s*(?:\d+\/\d+\s*)?已刪(?:[，,、]\s*|\s*$)/, '')
      : (r.next || '');
    return '<details class="host-railway-row" data-host-key="railway-' + i + '"' +
      (detailsOpen['railway-' + i] ? ' open' : '') + '>' +
      '<summary data-host-key="railway-' + i + '-summary"><b>' + esc(r.name) + '</b> ' + stuck +
      (deleted ? '' : ' <span class="host-railway-date">最快 ' + date + '</span>') +
      '<span class="host-railway-next">' + esc(next) + '</span></summary>' +
      '<div class="host-railway-detail">' +
      '<div>用途：' + esc(r.purpose || '查不到') + '</div>' +
      '<div>近 7 天使用：' + esc(r.usesText == null ? '查不到' : r.usesText) + ' 次</div>' +
      (deleted ? '' : '<div>刪除條件：' + esc(r.condition || '查不到') + '</div>') +
      '<div>狀態：' + esc(r.state || '') + '</div></div></details>';
  }
  function railwayHtml(r) {
    var head = '<header class="card-h"><div class="card-t"><h2>Railway 還剩什麼</h2>';
    if (!r || r.state !== 'ok') {
      return '<section class="card host-card host-railway">' + head +
        '<p class="sub">還沒有追蹤資料</p></div></header>' +
        '<p class="empty">追蹤留言還沒貼上來，這裡先不猜數字。</p></section>';
    }
    var stale = r.stale || (r.updatedAt && Date.now() - r.updatedAt > 26 * 3600000);
    // 看板卡 1607：沒有日期不確定、但有項目寫的是字時，大字用那段字；
    // 好幾種不同的字寫「看下面各項」，不只拿其他項目的日期。
    var dateTexts = r.dateTexts || [];
    if (!dateTexts.length) {
      var seenText = {};
      (r.remaining || []).concat(r.disks || []).forEach(function (x) {
        if (x.dateText && !seenText[x.dateText]) { seenText[x.dateText] = 1; dateTexts.push(x.dateText); }
      });
    }
    var big = r.unknownDates
      ? '還剩 ' + r.remainingCount + ' 個，還有 ' + r.unknownDates + ' 個日期不確定'
      : '還剩 ' + r.remainingCount + ' 個，最快全部刪完：' +
        (dateTexts.length === 1 ? esc(dateTexts[0])
          : dateTexts.length > 1 ? '看下面各項'
          : r.allDoneDate ? esc(r.allDoneDate) + (r.allDoneEstimated ? ' 推估' : '') : '查不到');
    return '<section class="card host-card host-railway' + (stale ? ' is-stale' : '') + '">' + head +
      '<p class="sub">上次更新 ' + esc(stamp(r.updatedAt)) +
      (stale ? '・<span class="pill warn">資料停了</span>' : '') + '</p></div></header>' +
      (stale ? '<p class="host-railway-stale">資料停了：超過 26 小時沒更新，下面是最後一次的紀錄。</p>' : '') +
      '<p class="host-railway-big">' + big + '</p>' +
      (r.skipped ? '<p class="host-railway-skipped">有 ' + r.skipped + ' 行讀不懂，數量可能不準</p>' : '') +
      (r.remaining || []).map(railwayRowHtml).join('') +
      (r.diskCount
        ? '<details class="host-railway-deleted" data-host-key="railway-disks"' +
          (detailsOpen['railway-disks'] ? ' open' : '') + '>' +
          '<summary data-host-key="railway-disks-summary">另有 ' + r.diskCount + ' 個磁碟，' +
          (r.diskVanishing || 0) + ' 個會自己消失</summary>' +
          (r.disks || []).map(function (d, i) { return railwayRowHtml(d, 'k' + i); }).join('') +
          '</details>' : '') +
      (r.deletedCount
        ? '<details class="host-railway-deleted" data-host-key="railway-deleted"' +
          (detailsOpen['railway-deleted'] ? ' open' : '') + '>' +
          '<summary data-host-key="railway-deleted-summary">已刪 ' + r.deletedCount + ' 個</summary>' +
          (r.deleted || []).map(function (d, i) { return railwayRowHtml(d, 'd' + i); }).join('') +
          '</details>' : '') +
      '</section>';
  }

  function cardHtml(p, win) {
    var health = healthOf(p), near = nearest(p), big = biggestService(p);
    var h = (p && p.now && p.now.host) || {};
    var memAvail = h.memTotalBytes && h.memAvailableBytes != null ? 100 * h.memAvailableBytes / h.memTotalBytes : null;
    var memUsed = h.memTotalBytes && h.memUsedBytes != null ? 100 * h.memUsedBytes / h.memTotalBytes : null;
    var diskPct = h.diskTotalBytes && h.diskUsedBytes != null ? 100 * h.diskUsedBytes / h.diskTotalBytes : null;
    var hist = (p && p.history) || {};
    sparkCfg = WINCFG[win] || WINCFG['24h'];
    var points = (win === '30d' || win === '7d' ? (hist.points1h || []) : (hist.points5m || []))
      .slice(-sparkCfg.den);
    var up = h.uptimeSec == null ? NA
      : Math.floor(h.uptimeSec / 86400) + ' 天 ' + Math.floor(h.uptimeSec % 86400 / 3600) + ' 小時';
    return '<section class="card host-card' + staleCls(p) + '" id="host-monitor">' +
      '<header class="card-h"><div class="card-t"><h2>主機監控</h2>' +
      '<p class="sub">主機：' + esc(health.text) + '・線路：' + esc(lineNow(p).text) +
      (lineNow(p).loss != null ? '（台灣線路掉包 ' + fmtPct(lineNow(p).loss) + '）' : '') +
      (lineNow(p).lv === 'crit' ? '・主機照常運作，斷的是線路' : '') +
      (health.reasons.length ? '・' + esc(health.reasons.join('；')) : '') +
      '・' + esc(updatedLine(p)) + '</p></div></header>' +
      '<p class="host-near">最接近上限：' + (near
        ? '<b>' + esc(near.name) + ' ' + fmtPct(near.pct) + '</b>，注意 ' + near.warn +
          '%、警戒 ' + near.crit + '%' : NA) +
      '；吃最多的服務：' + (big ? nameHtml(big.name) + ' ' + fmtMb(big.memBytes) : NA) + '</p>' +
      lineHtml(p) +
      '<div class="host-caps">' +
      capCard('CPU', h.cpuPct, 80, 95, '近 10 分鐘最高 ' + fmtPct(h.cpuPeak10mPct) +
        '・' + (h.cpus || '—') + ' 核心') +
      capCard('記憶體', memUsed, 80, 90, '已用 ' + fmtGb(h.memUsedBytes) + '／' +
        fmtGb(h.memTotalBytes) + '，還可用 ' + fmtGb(h.memAvailableBytes) +
        '（' + fmtPct(memAvail) + '）', memLevel(memAvail)) +
      capCard('磁碟', diskPct, 80, 90, '已用 ' + fmtGb(h.diskUsedBytes) + '／' +
        fmtGb(h.diskTotalBytes) + '，剩 ' + fmtGb(h.diskFreeBytes)) +
      '</div>' +
      '<p class="host-facts">系統服務失敗 ' + (h.failedUnitCount == null ? NA : h.failedUnitCount + ' 個') +
      '・名單缺少 ' + (((p && p.now && p.now.checks) || {}).missingCount == null ? NA
        : p.now.checks.missingCount + ' 個') +
      '・連續開機 ' + up + (h.rebootRequired ? '・<b>需要重開機</b>' : '') + '</p>' +
       '<details class="host-details" data-host-key="host-details"' + (detailsOpen['host-details'] ? ' open' : '') + '><summary data-host-key="host-details-summary">主機細項與走勢（走勢資料 ' + (p && p.files && p.files.history && p.files.history.updatedAt ? esc(stamp(p.files.history.updatedAt)) : '讀不到') + '）</summary>' +
      sparkNote(points, p) +
      detailRow('CPU 使用率', fmtPct(h.cpuPct), points, 'cpu', null, '%') +
      detailRow('記憶體還可用', fmtPct(memAvail), points, 'memAvailPct', null, '%') +
      detailRow('磁碟已用', fmtPct(diskPct), points, 'diskPct', null, '%') +
      detailRow('平均負載（1 分鐘，' + (h.cpus || '—') + ' 核心）',
        h.load1 == null ? NA : h.load1, points, 'load1', null, '') +
      detailRow('記憶體不足時的備用空間', fmtPct(h.swapUsedPct), points, 'swapPct', null, '%') +
      // Mac：歷史 oom 欄是開機至今累計，畫走勢會誤導成近 24 小時次數，這一列不畫圖。
      '<div class="host-row"><span>近 24 小時因記憶體不足被強制關掉</span><b>' +
      (h.oomKills24h == null
        ? (/已累積\s*[0-9]+(?:\.[0-9]+)?\s*小時/.test(((p && p.now && p.now.errors) || {})['host.oomKills24h'] || '')
            ? '累積中（開機至今 ' + (h.oomKillsTotal == null ? '讀不到' : h.oomKillsTotal + ' 次') + '）'
            : '近24小時讀不到（開機至今' + (h.oomKillsTotal == null ? '讀不到' : h.oomKillsTotal + '次') + '）')
        : h.oomKills24h + ' 次（開機至今' +
          (h.oomKillsTotal == null ? '讀不到' : ' ' + h.oomKillsTotal + ' 次') + '）') + '</b></div>' +
      detailRow('磁碟可用檔案數量上限', fmtPct(h.inodeUsedPct), points, 'inodePct', null, '%') +
      detailRow('磁碟讀速度', fmtBps(h.diskReadBps), points, 'diskReadBps', null, ' MB/s') +
      detailRow('磁碟寫速度', fmtBps(h.diskWriteBps), points, 'diskWriteBps', null, ' MB/s') +
      detailRow('磁碟忙碌度', fmtPct(h.diskBusyPct), points, 'diskBusyPct', null, '%') +
      detailRow('網路接收速度', fmtBps(h.netRxBps), points, 'netRxBps', null, ' MB/s') +
      detailRow('網路送出速度', fmtBps(h.netTxBps), points, 'netTxBps', null, ' MB/s') +
      detailRow('CPU 等待時間比例', fmtPct(h.pressureCpuPct), points, 'pressureCpuPct', null, '%') +
      detailRow('記憶體等待時間比例', fmtPct(h.pressureMemPct), points, 'pressureMemPct', null, '%') +
      detailRow('磁碟等待時間比例', fmtPct(h.pressureIoPct), points, 'pressureIoPct', null, '%') +
      detailRow('系統服務失敗數', h.failedUnitCount == null ? NA : h.failedUnitCount,
        points, 'failedUnits', null, ' 個') +
      '</details></section>' + railwayHtml(p && p.railway);
  }

  var STATE = { running: ['ok', '運作中'], exited: ['crit', '停了'], dead: ['crit', '當掉了'],
    restarting: ['warn', '重啟中'], paused: ['warn', '暫停'], created: ['info', '未啟動'] };
  function servicesHtml(p) {
    var sec = (p && p.now && p.now.services) || {};
    var errors = (p && p.now && p.now.errors) || {};
    // Mac 重拍第 2 點：值是空的時候先查 now.errors 的累積原因，查不到才寫讀不到。
    var accumOf = function (name, fields) {
      for (var i = 0; i < fields.length; i++) {
        var r = errors['services.' + name + '.' + fields[i]];
        var m = typeof r === 'string' && r.match(/已累積\s*([0-9]+(?:\.[0-9]+)?)\s*小時/);
        if (m) return m[1];
      }
      return null;
    };
    var accumGroups = {};
    var addAccum = function (a, svcName, label) {
      var g = accumGroups[a] || (accumGroups[a] = { services: [], labels: [] });
      if (g.services.indexOf(svcName) < 0) g.services.push(svcName);
      if (g.labels.indexOf(label) < 0) g.labels.push(label);
    };
    var accumNotesHtml = function () {
      var hours = Object.keys(accumGroups);
      if (!hours.length) return '';
      var main = hours.slice().sort(function (x, y) {
        return accumGroups[y].services.length - accumGroups[x].services.length; })[0];
      var notes = hours.map(function (a) {
        var g = accumGroups[a];
        var phrase = g.labels.length === 1 && g.labels[0] === '因記憶體不足被關掉'
          ? '因記憶體不足被關掉已累積 ' : '讀寫和重啟已累積 ';
        var prefix = hours.length > 1 && a !== main
          ? g.services.map(plainName).join('、') + '：' : '';
        return prefix + phrase + a + ' 小時，滿 23 小時才顯示';
      });
      return '<p class="hint"><span>' + esc(notes.join('；')) + '。</span></p>';
    };
    // 服務來源自己停了（主機還新鮮也一樣）：服務表獨立標停擺，不沿用整體狀態。
    var secAge = sec.updatedAt ? Date.now() - sec.updatedAt * 1000 : null;
    var secStale = secAge == null || secAge > 5 * 60 * 1000;
    var sortKey = { mem: 'memBytes', cpu: 'cpuCores', name: 'name', limit: 'memPct' }[svcSort] || 'memBytes';
    var items = (sec.items || []).map(function(x){var y=Object.assign({},x); y.memPct=x.memBytes!=null&&x.memLimitBytes?100*x.memBytes/x.memLimitBytes:null; return y;}).sort(function (a, b) {
      if (sortKey === 'name') return String(a.name).localeCompare(String(b.name));
      var av = a[sortKey], bv = b[sortKey];
      if (av == null && bv == null) return String(a.name).localeCompare(String(b.name));
      if (av == null) return 1;
      if (bv == null) return -1;
      return bv - av || String(a.name).localeCompare(String(b.name));
    });
    var shown = svcAll ? items : items.slice(0, 3);
    var rows = shown.map(function (s) {
      var st = secStale ? ['warn', '待確認'] : (STATE[s.state] || ['info', s.state || '讀不到']);
      var memPct = s.memBytes != null && s.memLimitBytes
        ? 100 * s.memBytes / s.memLimitBytes : null;
      var db = s.dbSizeBytes === undefined ? ''
        : '<span class="sub-link">資料 ' + fmtMb(s.dbSizeBytes) + '・連線 ' +
          (s.dbConns == null ? '讀不到' : s.dbConns + '／' + s.dbConnLimit) + '</span>';
      return '<tr><td class="c-state"><span class="pill ' + st[0] + '">' + esc(st[1]) + '</span></td>' +
         '<td class="c-name">' + nameHtml(s.name) + db + (s.dbAt ? '<span class="sub-link">資料時間 ' + esc(stamp(s.dbAt * 1000)) + '</span>' : '') + '</td>' +
        '<td class="num c-cpu">' + (s.cpuCores == null ? NA : s.cpuCores.toFixed(2) + ' 核') + '</td>' +
        '<td class="num c-mem">' + (memPct != null && level(memPct, 80, 90)
          ? '<span class="pill ' + level(memPct, 80, 90) + '">' +
            (level(memPct, 80, 90) === 'crit' ? '警戒' : '注意') + '</span> ' : '') +
        fmtMb(s.memBytes) +
        (s.memLimitBytes ? '<span class="sub-link">上限 ' + fmtMb(s.memLimitBytes) +
          (memPct == null ? '' : '・' + fmtPct(memPct)) + '</span>' : '') + '</td>' +
        '<td class="num c-net">' + fmtMb(s.rx24hBytes) + '／' + fmtMb(s.tx24hBytes) + '</td>' +
        '<td class="num c-disk">' + (function () {
          var cell = function (v, f, label) {
            if (v != null) return fmtMb(v);
            var a = accumOf(s.name, [f]);
            if (a == null) return NA;
            addAccum(a, s.name, label);
            return '累積中';
          };
          return cell(s.diskRead24hBytes, 'diskRead24hBytes', '讀取') + '／' +
            cell(s.diskWrite24hBytes, 'diskWrite24hBytes', '寫入');
        })() + '</td>' +
        '<td class="num c-restart">' + (function () {
          if (s.restarts24h != null) return s.restarts24h;
          var a = accumOf(s.name, ['restarts24h']);
          if (a == null) return NA;
          addAccum(a, s.name, '重啟');
          return '累積中';
        })() +
        (s.oomKilled ? '<span class="sub-link">曾因記憶體不足被關</span>'
          : s.oomKilled == null && accumOf(s.name, ['oomKilled']) != null
            ? (function () { var a = accumOf(s.name, ['oomKilled']);
                addAccum(a, s.name, '因記憶體不足被關掉');
                return '<span class="sub-link">因記憶體不足被關掉：累積中（已累積 ' + a + ' 小時）</span>'; })() : '') + '</td>' +
        '<td class="muted c-started">' + (s.startedAt ? esc(stamp(Date.parse(s.startedAt))) : NA) + '<span class="sub-link">重啟 '+(s.restarts==null?'讀不到':s.restarts)+'・CPU '+(s.cpuPct==null?'讀不到':fmtPct(s.cpuPct))+'</span></td></tr>';
    }).join('');
    return '<section class="card host-card' + (staleCls(p) || (secStale ? ' is-stale' : '')) + '">' +
      '<header class="card-h"><div class="card-t"><h2>後台資源</h2>' +
      '<p class="sub">主機上每個服務的 CPU、記憶體、近 24 小時流量與讀寫・服務資料 ' +
      (sec.updatedAt ? esc(stamp(sec.updatedAt * 1000)) : '讀不到') + '・' +
      esc(updatedLine(p)) +
      (secStale ? '・<span class="pill warn">服務資料停了（' +
        (secAge == null ? '時間讀不到' : ago(secAge)) + '）・待確認</span>' : '') +
      '</p></div></header>' +
      '<p class="host-svc-ctl">排序：<span class="seg" role="group" aria-label="服務排序">' +
      [['mem', '記憶體'], ['cpu', 'CPU'], ['limit', '限額比例'], ['name', '名稱']].map(function (o) {
        return '<button type="button" data-host-key="sort-' + o[0] + '" aria-pressed="' + (svcSort === o[0]) +
          '" onclick="HubHost.svcSort(\'' + o[0] + '\')">' + o[1] + '</button>';
      }).join('') + '</span></p>' +
      (items.length
        ? '<div class="tbl-wrap"><table class="tbl host-svc-tbl"><thead><tr><th>狀態</th><th>服務</th>' +
          '<th class="num">CPU</th><th class="num">記憶體</th><th class="num">近 24 小時收／送</th>' +
          '<th class="num">近 24 小時讀／寫</th><th class="num">重啟</th><th>這一版上線</th></tr></thead>' +
          '<tbody>' + rows + '</tbody></table></div>' +
          (items.length > 3 ? '<p class="host-svc-more"><button type="button" class="btn" data-host-key="svc-toggle" aria-expanded="' + svcAll +
            '" onclick="HubHost.svcToggle()">' + (svcAll ? '只看前 3 列' : '展開全部 ' + items.length + ' 列') +
            '</button></p>' : '') +
          accumNotesHtml() +
          '<p class="hint"><span>涵蓋 '+items.filter(function(x){return x.memBytes!=null;}).length+'/14 個服務有記憶體數值；記憶體排行第一：' +
          esc(plainName((items.filter(function (x) { return x.memBytes != null; }).slice().sort(function(a,b){return b.memBytes-a.memBytes;})[0] || {}).name) || '讀不到') +
          '；CPU 排行第一：' +
          esc(plainName((items.filter(function (x) { return x.cpuCores != null; })
            .slice().sort(function (a, b) { return b.cpuCores - a.cpuCores; })[0] || {}).name) || '讀不到') +
          '（核心數・近 5 分鐘平均）。其他建置用程式共用 ' + fmtMb(sec.otherMemBytes) +
          '，不算在服務裡。CPU 是 5 分鐘平均，單位是核；記憶體扣掉隨時能放掉的檔案快取，' +
          '用到自己上限的 80% 注意、90% 警戒。</span></p>'
        : '<p class="empty">主機服務資料讀不到。</p>') + '</section>';
  }

  function checksHtml(p) {
    var c = (p && p.now && p.now.checks) || {};
    var chkAge = c.statusAt ? Date.now() - c.statusAt * 1000 : null;
    var chkStale = chkAge == null || chkAge > 5 * 60 * 1000;
    var img = (p && p.now && p.now.images) || {};
    var events = ((p && p.now) || {}).events || [];
    // Mac 真資料第 4 點：保險與自動檢查的值統一靠右對齊，時間/附註在值下面同靠右。
    var checkRow = function (label, value, meta) {
      return '<div class="host-row is-check"><span>' + label + '</span>' +
        '<span class="host-check-v"><b>' + value + '</b>' +
        (meta ? '<span class="muted">' + meta + '</span>' : '') + '</span></div>';
    };
    var backupName = function (n) {
      var k = String(n || '').toLowerCase();
      if (k === 'eclaw' || k.indexOf('eclaw') === 0) return 'EClaw';
      if (k === 'wishlist' || k.indexOf('wishlist') === 0) return 'Wishlist';
      if (k.indexOf('rebound') === 0) return 'REBOUND';
      if (k.indexOf('stray') === 0 || k.indexOf('浪浪') === 0) return '浪浪地圖';
      if (k.indexOf('summit') === 0 || k.indexOf('巔峰') === 0) return '巔峰之戰';
      return n || '備份';
    };
    var backups = (c.backups || []).map(function (b) {
      var stale = b.at && Date.now() - b.at * 1000 > 26 * 3600 * 1000;
      return checkRow(esc(backupName(b.name)) + ' 備份',
        stale ? '備份沒有做成' : b.at ? stamp(b.at * 1000) : NA,
        (b.size != null ? fmtMb(b.size) : '') +
        (b.restoreAt ? (b.size != null ? '・' : '') + '上次還原演練 ' + stamp(b.restoreAt * 1000) : ''));
    }).join('');
    var regress = (c.regress || []).map(function (r) {
      var label = /回歸/.test(r.name || '') ? esc(r.name)
        : esc(r.name === 'wishlist' ? 'Wishlist' : r.name === 'eclaw' ? 'EClaw' : (r.name || ''))
          + ' 每日回歸';
      return checkRow(label,
        esc(r.ok === false ? '有失敗' : r.ok === true ? (r.summary || '全過') : '讀不到'),
        r.at ? stamp(r.at * 1000) : '');
    }).join('');
    var main = (c.main || []).map(function (m) {
      // Mac 真資料第 1 點：主線沒有 ok 欄，why 空字串=已是最新版、有內容=還沒上線，
      // why 原文不顯示；why 讀不到（null/缺）不假裝最新版。
      var v = m.why === '' ? '已是最新版'
        : typeof m.why === 'string' && m.why ? '還沒上線' : NA;
      return checkRow(esc(plainName(m.name)) + ' 主線', v,
        (m.at ? stamp(m.at * 1000) : '') + (m.sha ? (m.at ? '・' : '') + esc(m.sha) : ''));
    }).join('');
    var seenEv = {};
    var ev = events.slice().sort(function (a, b) { return (b.at || 0) - (a.at || 0); })
      .filter(function (e) { var k = (e.at || '') + '|' + (e.text || '');
        if (seenEv[k]) return false; seenEv[k] = 1; return true; }).slice(0, 10)
      .map(function (e) {
      var text = String(e.text || '').replace(/\beclaw\b/g, 'EClaw')
        .replace(/\bwishlist\b/g, 'Wishlist');
      return checkRow(esc(stamp(e.at * 1000)), esc(text), '');
    }).join('');
    return '<section class="card host-card' + staleCls(p) + '">' +
      '<header class="card-h"><div class="card-t"><h2>保險與自動檢查</h2>' +
       '<p class="sub">備份、回歸測試、主線上線・檢查資料 ' + (c.statusAt ? esc(stamp(c.statusAt * 1000)) : '讀不到') + '・映像盤點 ' + (img.updatedAt ? esc(stamp(img.updatedAt * 1000)) : '讀不到') + '・' + esc(updatedLine(p)) +
       (chkStale ? '・<span class="pill warn">檢查來源待確認（' +
         (chkAge == null ? '時間讀不到' : ago(chkAge)) + '）</span>' : '') + '</p></div></header>' +
      backups + regress + main +
      checkRow('黑盒子紀錄',
        c.blackboxAt ? (Date.now()-c.blackboxAt*1000>5*60*1000 ? '中斷（'+ago(Date.now()-c.blackboxAt*1000)+'）' : ago(Date.now() - c.blackboxAt * 1000) + '有在寫') : NA, '') +
      checkRow('名單上的服務', c.missingCount == null ? NA : c.missingCount + ' 個不見', '') +
      '<h3 class="host-h3">磁碟空間整理</h3>' +
      checkRow('映像', fmtGb(img.imagesBytes), '可清 ' + fmtGb(img.imagesReclaimableBytes)) +
      checkRow('資料磁碟', fmtGb(img.volumesBytes), '') +
      checkRow('建置暫存', fmtGb(img.buildCacheBytes), '') +
      '<h3 class="host-h3">最近發生的事</h3>' + (ev || '<p class="empty">'+(((p&&p.now&&p.now.errors&&Object.keys(p.now.errors).length)||!p||!p.now||p.state!=='ok')?'事件來源讀不到，不能當作沒有事件。':'最近沒有事件。')+'</p>') +
      '<p class="hint"><span>中樞本身跑在這台主機上；主機整台掛掉時這一頁也打不開，' +
      '由外面的監看推手機通知。</span></p></section>';
  }

  // 局部重畫：4 個原位容器各自換內容，展開與焦點以穩定鍵保留（每分鐘/排序/展開/失權清畫面都不跳走）。
  function repaint(parts) {
    var roots = parts.map(function (x) { return x.el; }).filter(Boolean);
    if (!roots.length) return;
    var open = {};
    roots.forEach(function (r) {
      r.querySelectorAll('details[data-host-key]').forEach(function (d) {
        open[d.getAttribute('data-host-key')] = !!d.open;
        detailsOpen[d.getAttribute('data-host-key')] = !!d.open; });
    });
    var a = typeof document !== 'undefined' ? document.activeElement : null;
    var key = a && a.getAttribute && roots.some(function (r) { return r.contains(a); })
      ? a.getAttribute('data-host-key') : null;
    // 走勢選點以圖表鍵＋桶 timestamp 保存（pt-<圖表>-<桶>）：刷新後同一桶還在
    // 就還原選點與已顯示讀數，桶被移除就不選任意點。
    var selected = [];
    roots.forEach(function (r) {
      r.querySelectorAll('circle.host-pt.is-on').forEach(function (pt) {
        var k = pt.getAttribute('data-host-key');
        if (k) selected.push(k); });
    });
    parts.forEach(function (x) { if (x.el) x.el.innerHTML = x.html; });
    roots.forEach(function (r) {
      r.querySelectorAll('details[data-host-key]').forEach(function (d) {
        if (open[d.getAttribute('data-host-key')]) d.open = true; });
    });
    var find = function (sel) {
      for (var i = 0; i < roots.length; i++) {
        var f = roots[i].querySelector(sel);
        if (f) return f;
      }
      return null;
    };
    selected.forEach(function (k) {
      var pt = find('[data-host-key="' + k + '"]');
      var chart0 = k.replace(/^pt-/, '').replace(/-[^-]+$/, '');
      if (!pt) { delete selectedPts[chart0]; return; }
      selectedPts[chart0] = k;
      if (pt.classList) pt.classList.add('is-on');
      var chart = k.replace(/^pt-/, '').replace(/-[^-]+$/, '');
      var svg = find('[data-host-key="spark-' + chart + '"]');
      if (svg && svg.setAttribute) svg.setAttribute('data-idx', pt.getAttribute('data-i'));
      var out = find('[data-host-out="spark-' + chart + '"]');
      if (out) out.textContent = pt.getAttribute('aria-label') || '';
    });
    if (key) {
      var f = find('[data-host-key="' + key + '"]');
      // 選點的桶已被移除：焦點回該圖表，不跳到任意一點或 BODY。
      if (!f && key.indexOf('pt-') === 0)
        f = find('[data-host-key="spark-' + key.replace(/^pt-/, '').replace(/-[^-]+$/, '') + '"]');
      if (f) { try { f.focus({ preventScroll: true }); } catch (e) { f.focus(); } }
    }
  }
  if (typeof module !== 'undefined') module.exports = { level: level, lineHtml: lineHtml, lineOutages: lineOutages, lineSegs: lineSegs, lineNow: lineNow, servicesHtml: servicesHtml, cardHtml: cardHtml, healthOf: healthOf, checksHtml: checksHtml, stripHtml: stripHtml, repaint: repaint, railwayHtml: railwayHtml };
  window.HubHost = { stripHtml: stripHtml, cardHtml: cardHtml,
                     svcSort: function (k) { svcSort = k; document.dispatchEvent(new Event('hub-host-rerender')); },
                     svcToggle: function () { svcAll = !svcAll; document.dispatchEvent(new Event('hub-host-rerender')); },
                     servicesHtml: servicesHtml, checksHtml: checksHtml, repaint: repaint, lineHtml: lineHtml,
                     healthOf: healthOf, nearest: nearest, railwayHtml: railwayHtml };
})();
