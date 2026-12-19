/* global window */
/* Agent 動態（Hank 2026-12-13 選方向 A「指揮星系」）：總指揮在中心，Agent 在內環，平台與工具在外環。
   共用渲染框架（看板 #197）：中樞頁（/AiHankApps/hub/#agents）與公開頁（/AiHankApps/agents/）載入同一份
   backend/public/AiHankApps/shared/agents-constellation.js + agents-constellation.css，不各維護複本。
   mode 'hub'（預設）顯示真實內容；mode 'public' 只吃公開端點給的遮蔽後資料：用量／復活／24 小時工作量／
   額外符元本來就不在公開資料裡所以不畫，總覽不列 24 小時上架，任務明細不連回看板，圖例與說明只寫公開頁
   上真的畫得出來的東西。例外是右上角總電量（看板 #199，Hank #161）：後端用同一公式彙總全體 muse 的
   當週額度＋額外 token，只送總電量%與計數，兩處同位置同數字，公開明細不含個別 muse 用量。
   趨勢圖（看板 #229）是同一個例外：後端記的總電量%序列（每點只有時間＋總%，不含個別用量），兩處同一份、
   同一張純 SVG 折線；序列開始前誠實標資料不足。
   兩處的版面、節點／連線／總覽／任務流區塊與位置由同一套 layout/html 算。
   外環弧＝每週剩餘用量、紫色內弧＝復活進度（這週過了多少）、光條流速＝溝通頻率、衛星＝24 小時工作量；
   每個節點與連線都可以點，右側列出詳情、相關連線與最近動態。
   資料是 /api/aihankapps/hub/data 裡 agents 來源附帶的快照（Mac 有變動才送，幾分鐘內到；沒變動每小時送一次）：
   這一頁不另外讀任何 API，也不自己計時重讀，跟著中樞整頁每 5 分鐘重讀（Hank：「以最低成本走被動更新」「中樞都要走被動式智慧更新」）。
   畫面只認節點的 kind：新的 Agent、平台、工具只是資料多一筆；新的 kind 沒有專屬畫法時用通用圓點。
   宇宙 3D 背景（看板 #230，Hank #183/#187）：Canvas 星空在星圖之下、整幅星圖以中心為軸慢速繞行、
   空白處可拖曳旋轉視角；中心恆星是總指揮＋值班合併的單一圓圈，值班換人時身分跟著換。
   太陽系視角（看板 #289，Hank #202）：軌道面傾斜（y 軸壓縮 TILT）、遠近縮放（SCALE_FAR–SCALE_NEAR）、
   前後 z 排序；每顆 Agent 節點是球體（徑向漸層受光面／陰影／高光，光源朝中心恆星），大小三檔
   按 24 小時工作量分（sizeTier）；卡住／離線的節點發熱發紅（is-hot）；身旁小衛星顆數＝平均
   每小時完成數（sats 讀 work.donePerHour）。 */
(function () {
  'use strict';

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => (v == null || !isFinite(v) ? '—' : new Intl.NumberFormat('zh-TW').format(v));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const HOUR = 3600000;
  const hhmm = t => (t ? new Date(t + 8 * HOUR).toISOString().slice(11, 16) : '—');
  const day = t => (t ? new Date(t + 8 * HOUR).toISOString().slice(5, 10).replace('-', '/') : '');
  const ago = t => {
    if (!t) return '—';
    const m = Math.round((Date.now() - t) / 60000);
    return m < 1 ? '剛剛' : m < 60 ? m + ' 分鐘前' : m < 1440 ? Math.round(m / 60) + ' 小時前' : Math.round(m / 1440) + ' 天前';
  };
  // 大數字：億、萬到小數一位（6900000000 → 「69 億」）；差一點到 1 億、四捨五入會變成「10000 萬」的，寫成「1 億」
  const big = v => {
    if (v == null || !isFinite(v)) return '—';
    if (v >= 1e8) return Math.round(v / 1e7) / 10 + ' 億';
    if (v >= 1e4) { const w = Math.round(v / 1e3) / 10; return w >= 1e4 ? '1 億' : w + ' 萬'; }
    return num(v);
  };

  // 狀態 → [文字, 色票]；色票對應 agents-constellation.css 的 --ag-* 變數
  const STATUS = {
    working: ['工作中', 'ok'], idle: ['待命', 'dim'], waiting: ['等批准', 'warn'], stuck: ['卡住', 'bad'], offline: ['離線', 'bad'],
    standby: ['備用待命', 'rev'], resting: ['用量用完・充電中', 'rev'], ok: ['正常', 'ok'], warn: ['要留意', 'warn'], crit: ['異常', 'bad'], unknown: ['讀不到', 'dim']
  };
  const LINK = {
    dispatch: ['派工', 'ok'], assign: ['主力', 'gold'], standby: ['備用', 'rev'], verify: ['核對', 'ok'], approve: ['代按批准卡', 'dim'], report: ['回報', 'gold']
  };
  const EVENT = { listed: '上架', skipped: '跳過一輪', verified: '核對通過', failed: '核對沒過', approval: '等批准', reconnect: '分頁修復', undelivered: '可能沒送到', merged: '合併', handover: '交接', status: '狀態', note: '備註', dispatch: '派工', report: '回報',
    // 公開端點派生的種類（中樞收集器不寫這些，公開事件才有）：同一張標籤，兩邊動態列的字一樣。
    done: '回報完成', stuck: '回報卡住', ack: '收到派工', joined: '開始入職', repaired: '分頁修復' };
  const st = s => STATUS[s] || STATUS.unknown;
  // 星圖上貼在圓旁邊的狀態字：太長的用短的（詳情和朗讀仍是完整的字）
  const CAPTION = { resting: '充電中' };
  // 字要收起來時誰先留：卡住、離線 → 等批准 → 工作中 → 其他
  const TONE_RANK = { bad: 0, warn: 1, ok: 2, rev: 3, gold: 3, dim: 4 };
  // 額外符元（12/14 Hank「把額外剩餘用量資訊也標在中樞Agent 動態裡面」）：有才顯示（沒有額外符元的 Muse 不列這一項）。
  // left 是剩幾個符元，null＝有但讀不到剩多少；每週剩 3% 以下（交接線）還有額外符元時，就是接著用額外符元（同工作總站的判斷）。
  const extraOf = u => (!u || u.extraLeft === undefined ? null
    : { left: u.extraLeft, used: u.extraUsedPct == null ? null : u.extraUsedPct, noExpiry: u.extraNoExpiry === true, out: u.extraLeft === 0, on: u.leftPct <= 3 && u.extraLeft !== 0 });
  const extraShort = x => (x.out ? '額外用完' : '＋' + (x.left == null ? '額外' : big(x.left).replace(' ', '')));
  const extraLine = x => '額外符元 ' + (x.out ? '用完' : x.left == null ? '有（讀不到剩多少）' : big(x.left)) + (x.used ? '（已用 ' + x.used + '%）' : '');
  const usageTone = u => { const x = extraOf(u); return !u ? 'dim' : u.leftPct > 30 ? 'ok' : u.leftPct > 10 ? 'warn' : x && !x.out ? 'rev' : 'bad'; };

  // ---- 右上角總電量（看板 #199，Hank #161「全部 muse 的額外 token＋當週 token 換算成的 %，要智慧調整」）----
  // 公式（中樞與公開頁同一套算法、同一份快照，數字才會一樣；公開端點在後端用同一公式彙總，
  // 只送總電量與計數，不送個別 muse 用量，見 aihankapps-public-agents.js 的 batteryOf，同步測試對數字）：
  //   計入的 muse＝kind agent 且 group 'Muse' 或 id muse-N，且 usage.leftPct 讀得到（0–100）。
  //   每位 muse 的額外池大小 extraCap：extraLeft 與 extraUsedPct 都讀得到且已用 <100% 時
  //     extraCap = extraLeft ÷ (1 − extraUsedPct/100)（已用 0% 時池大小就是剩餘量）；
  //     只讀得到 extraLeft 時 extraCap = extraLeft（池大小的下限，已用比例讀不到）；
  //     extraLeft 讀不到（null＝有額外但剩多少沒讀到）或已用 100%（池大小推不回來）時，
  //     這位 muse 的額外不計入分子也不計入分母，記 extraMissing；沒有 extraLeft 欄位＝沒有額外池（0）。
  //   當週額度的等值 weeklyUnit（智慧調整，不寫死）：全體 muse 已知 extraCap（>0）的中位數——
  //     一位 muse 一週的額度，約等於一位 muse 額外池的典型大小；新增/移除 muse、額外池變大變小，
  //     中位數跟著重算。沒有任何已知 extraCap 時，電量就是當週剩餘 % 的平均。
  //   電量% = 100 × Σ(leftPct/100 × weeklyUnit ＋ extraLeft) ÷ Σ(weeklyUnit ＋ extraCap)
  //     （extraLeft/extraCap 只算計入額外的 muse；沒計入的兩邊都不算）。
  //   一位 muse 都讀不到用量時 pct＝null，畫面顯示「讀不到」，不編造。
  const isMuse = n => !!n && n.kind === 'agent' && (n.group === 'Muse' || /^muse-\d+$/.test(n.id || ''));
  const fin = v => (typeof v === 'number' && isFinite(v) ? v : null);
  function batteryOf(nodes) {
    const muses = (nodes || []).filter(isMuse);
    const rows = [];
    let extraMissing = 0;
    for (const n of muses) {
      const u = n.usage, leftPct = u ? fin(u.leftPct) : null;
      if (leftPct == null || leftPct < 0 || leftPct > 100) continue;
      let extraLeft = 0, extraCap = 0, extraState = 'none';
      if (u.extraLeft !== undefined) {
        const left = fin(u.extraLeft), used = fin(u.extraUsedPct);
        if (left != null && left >= 0 && (used == null || (used >= 0 && used < 100))) {
          extraLeft = left;
          extraCap = used != null && used > 0 ? left / (1 - used / 100) : left;
          extraState = 'known';
        } else { extraState = 'unread'; extraMissing++; }
      }
      rows.push({ id: n.id, label: n.label, leftPct, extraLeft, extraCap, extraState,
        extraUsedPct: fin(u.extraUsedPct) });
    }
    const caps = rows.map(r => r.extraCap).filter(c => c > 0).sort((a, b) => a - b);
    const weeklyUnit = caps.length ? (caps.length % 2 ? caps[(caps.length - 1) / 2]
      : (caps[caps.length / 2 - 1] + caps[caps.length / 2]) / 2) : null;
    let pct = null;
    if (rows.length && weeklyUnit == null) pct = rows.reduce((s, r) => s + r.leftPct, 0) / rows.length;
    else if (rows.length) {
      const numSum = rows.reduce((s, r) => s + r.leftPct / 100 * weeklyUnit + r.extraLeft, 0);
      const denSum = rows.reduce((s, r) => s + weeklyUnit + r.extraCap, 0);
      pct = denSum > 0 ? 100 * numSum / denSum : null;
    }
    return { pct: pct == null ? null : Math.round(pct * 10) / 10,
      muses: muses.length, counted: rows.length, missing: muses.length - rows.length, extraMissing,
      weeklyUnit,
      weeklyAvgPct: rows.length ? Math.round(rows.reduce((s, r) => s + r.leftPct, 0) / rows.length * 10) / 10 : null,
      extraLeftTotal: rows.reduce((s, r) => s + r.extraLeft, 0),
      extraCapTotal: rows.reduce((s, r) => s + r.extraCap, 0),
      perMuse: rows };
  }
  // 手機電量分級（看板 #224，Hank #175）：以畫面顯示的整數%判級，數字、填充寬度、顏色、狀態字
  // 永遠同一級，不會出現「50% 卻是綠色」這種不一致。門檻：>50 充足（綠）、21–50 留意（黃）、
  // 11–20 低電量（橘）、≤10 危急（紅）；讀不到 dim。狀態字一直顯示，不只靠顏色（色盲可辨）。
  const batteryShown = pct => (pct == null ? null : Math.round(clamp(pct, 0, 100)));
  const batteryTone = pct => { const s = batteryShown(pct);
    return s == null ? 'dim' : s > 50 ? 'ok' : s > 20 ? 'warn' : s > 10 ? 'low' : 'crit'; };
  const batteryLabel = pct => { const s = batteryShown(pct);
    return s == null ? '讀不到' : s > 50 ? '充足' : s > 20 ? '留意' : s > 10 ? '低電量' : '危急'; };
  const BATTERY_LEVELS = '分級（照顯示的整數%）：51–100% 充足（綠）・21–50% 留意（黃）・11–20% 低電量（橘）・0–10% 危急（紅）。';
  const durText = hours => {
    if (hours == null || !isFinite(hours) || hours < 0) return '—';
    if (hours < 1) return '約 ' + Math.max(1, Math.round(hours * 60)) + ' 分鐘';
    if (hours < 48) return '約 ' + (Math.round(hours * 10) / 10) + ' 小時';
    const d = Math.floor(hours / 24), h = Math.round(hours - d * 24);
    return '約 ' + d + ' 天' + (h ? ' ' + h + ' 小時' : '');
  };
  // 預估與重置（看板 #224 多做清單）：只用快照裡真的有的欄位——各 muse usage.perHour（每小時消耗的
  // 當週%）與 usage.resetAt。公開頁節點沒有 usage，這裡自然算不出來，明細誠實標資料不足，不編造。
  // 方法：總消耗速率＝Σ(perHour/100 × 當週額度等值)（無額外池資料時改用%空間：平均 perHour 對平均剩%）；
  // 剩餘等值÷速率＝約可用時數。誤差：速率只涵蓋有 perHour 的 muse，未涵蓋者假設不消耗，預估偏樂觀；
  // 實際消耗隨工作量變動，且先到重置時額度會回復、預估不跨重置。
  function batteryForecast(nodes, battery, asOf) {
    const byId = {};
    (nodes || []).filter(isMuse).forEach(n => { byId[n.id] = n; });
    const rows = battery && battery.perMuse ? battery.perMuse : [];
    const unit = battery ? battery.weeklyUnit : null;
    let nextResetAt = null, lastResetAt = null, fastest = null, rateSum = 0, rateCount = 0;
    for (const r of rows) {
      const u = (byId[r.id] || {}).usage || {};
      const reset = fin(u.resetAt);
      if (reset != null) {
        if (asOf && reset > asOf) nextResetAt = nextResetAt == null ? reset : Math.min(nextResetAt, reset);
        else lastResetAt = lastResetAt == null ? reset : Math.max(lastResetAt, reset);
      }
      const perHour = fin(u.perHour);
      if (perHour != null && perHour > 0) {
        rateCount++;
        rateSum += unit ? perHour / 100 * unit : perHour;
        if (!fastest || perHour > fastest.perHour) fastest = { id: r.id, label: r.label, perHour };
      }
    }
    let hoursLeft = null, hoursTo20 = null;
    if (battery && battery.pct != null && rows.length && rateSum > 0) {
      let remain, total, rate = rateSum;
      if (unit) {
        remain = rows.reduce((s, r) => s + r.leftPct / 100 * unit + r.extraLeft, 0);
        total = rows.reduce((s, r) => s + unit + r.extraCap, 0);
      } else { remain = battery.pct; total = 100; rate = rateSum / rateCount; }
      if (total > 0 && rate > 0) {
        hoursLeft = remain / rate;
        hoursTo20 = Math.max(0, (remain - 0.2 * total) / rate);
      }
    }
    return { nextResetAt, lastResetAt, fastest, rateCount, counted: rows.length, hoursLeft, hoursTo20 };
  }
  // 撐不撐得到重設（看板 #311 預設值 6）：#229 電池歷史近 24 小時序列的下降速率推算。
  //   速率＝近 24 小時總電量%的最小平方法斜率（%／小時，只用後端記的彙總序列，不含個別用量）；
  //   剩餘時數＝現在總電量% ÷ 速率，對下次重置時間（batteryForecast 從各 muse usage.resetAt 取最早的）。
  //   速率 ≤0（最近 24 小時沒下降）→ 撐得到；歷史不足 2 筆／不足 1 小時／沒有重置時間／總電量讀不到 →
  //   誠實寫資料不足，不編造。公開頁沒有個別重置時間，所以公開頁一律是「沒有重置時間」那句。
  function batteryVerdict(nodes, battery, history, asOf) {
    const pts = trendPoints(history, 'day');
    if (!pts) return { ok: null, text: '資料不足（歷史序列讀不到，不編造）' };
    if (pts.length < 2) return { ok: null, text: '資料不足（這個區間只有 ' + pts.length + ' 筆，不編造）' };
    const spanH = (pts[pts.length - 1].at - pts[0].at) / HOUR;
    if (spanH < 1) return { ok: null, text: '資料不足（歷史序列不足 1 小時，不編造）' };
    const n = pts.length, mx = pts.reduce((s, p) => s + p.at, 0) / n, my = pts.reduce((s, p) => s + p.pct, 0) / n;
    let num = 0, den = 0;
    for (const p of pts) { num += (p.at - mx) * (p.pct - my); den += (p.at - mx) * (p.at - mx); }
    const slope = den > 0 ? -num / den * HOUR : 0; // 下降速率 %/h（正＝在下降）
    const fc = batteryForecast(nodes, battery, asOf);
    if (!fc.nextResetAt) return { ok: null, text: '資料不足（沒有重置時間，不編造）' };
    const resetDay = day(fc.nextResetAt);
    if (slope <= 0) return { ok: true, text: '照目前速度撐得到 ' + resetDay + ' 重設（最近 24 小時電量沒有下降）' };
    const pct = battery ? fin(battery.pct) : null;
    if (pct == null) return { ok: null, text: '資料不足（總電量讀不到，不編造）' };
    const hoursLeft = pct / slope, resetInH = (fc.nextResetAt - asOf) / HOUR;
    if (hoursLeft >= resetInH) return { ok: true, text: '照目前速度撐得到 ' + resetDay + ' 重設' };
    return { ok: false, text: '照目前速度撐不到 ' + resetDay + ' 重設（約 ' + durText(hoursLeft) + ' 後用完）' };
  }

  // ---- 總電量趨勢圖（看板 #229，#224 後續）---------------------------------------------------------
  // 後端每 15 分鐘記一筆總電量%（保留 7 天），這裡只畫後端給的彙總序列：每點只有 [時間, %]，不含個別
  // muse 用量。純 SVG 折線（數據圖表，不是裝飾動畫：沒有幾何形狀組件、沒有動畫），兩處共用同一函式，
  // 所以中樞與公開頁同圖同數字。縱軸按該區間的最低／最高%縮放（留 2% 邊距，至少 5% 跨度），軸標寫明
  // 最低／最高%，不靠預設 0–100 把變化壓平、也不無標度放大；橫軸是該區間的起訖時間。圖下的摘要行
  // （筆數、最低／最高／最新%與時間）直接從同一組點算，圖與數字不可能不一致。
  // 資料不足誠實標示，不編造：序列還沒讀到、區間內 0 筆、只有 1 筆，各有不同的說明。
  const TREND_RANGES = { day: ['近 24 小時', 24 * HOUR], week: ['近 7 天', 7 * 24 * HOUR] };
  const trendPoints = (history, range) => {
    if (!history || typeof history !== 'object') return null;
    const pts = history[range === 'day' ? 'points24h' : 'points7d'];
    if (!Array.isArray(pts)) return null;
    return pts.filter(p => Array.isArray(p) && p.length === 2 && isFinite(p[0]) && isFinite(p[1])
      && p[1] >= 0 && p[1] <= 100).map(p => ({ at: p[0], pct: p[1] }));
  };
  const trendTime = t => day(t) + ' ' + hhmm(t);
  function batteryTrendHtml(history, range, asOf) {
    const label = TREND_RANGES[range][0], span = TREND_RANGES[range][1];
    const pts = trendPoints(history, range);
    if (pts == null) return '<p class="ag-note">資料不足（歷史序列讀不到，不編造）</p>';
    if (!pts.length) return '<p class="ag-note">資料不足（這個區間還沒有記錄，不編造）' +
      (history.firstAt ? '序列從 ' + esc(trendTime(history.firstAt)) + ' 開始。' : '') + '</p>';
    if (pts.length === 1) return '<p class="ag-note">資料不足（這個區間只有 1 筆：' + pts[0].pct + '%（' +
      esc(trendTime(pts[0].at)) + '），至少 2 筆才能畫趨勢，不編造）</p>';
    const end = asOf || pts[pts.length - 1].at, start = end - span;
    const lo = Math.max(0, Math.floor(Math.min.apply(null, pts.map(p => p.pct)) - 2));
    const hi = Math.min(100, Math.max(lo + 5, Math.ceil(Math.max.apply(null, pts.map(p => p.pct)) + 2)));
    const x = at => 8 + clamp((at - start) / span, 0, 1) * 264;
    const y = pct => 58 - (pct - lo) / (hi - lo) * 46;
    const line = pts.map(p => x(p.at).toFixed(1) + ',' + y(p.pct).toFixed(1)).join(' ');
    const minP = pts.reduce((a, p) => (p.pct < a.pct ? p : a), pts[0]);
    const maxP = pts.reduce((a, p) => (p.pct > a.pct ? p : a), pts[0]);
    const last = pts[pts.length - 1];
    const summary = '共 ' + pts.length + ' 筆・最低 ' + minP.pct + '%（' + trendTime(minP.at) + '）・最高 ' +
      maxP.pct + '%（' + trendTime(maxP.at) + '）・最新 ' + last.pct + '%（' + trendTime(last.at) + '）';
    // 縱軸標在圖的兩端：最高在上、最低在下（圖底上方），橫軸起訖時間在最下一行；圖下摘要行與圖用同一組點。
    return '<svg class="ag-trend-svg" viewBox="0 0 280 88" role="img" aria-label="' + esc(label + '總電量趨勢：' + summary) + '">' +
      '<title>' + esc(label + '總電量趨勢：' + summary) + '</title>' +
      '<text class="ag-trend-lab" x="8" y="9">' + esc('最高 ' + maxP.pct + '%') + '</text>' +
      '<polyline class="ag-trend-line" points="' + line + '"/>' +
      '<text class="ag-trend-lab" x="8" y="70">' + esc('最低 ' + minP.pct + '%') + '</text>' +
      '<text class="ag-trend-lab" x="8" y="84">' + esc(trendTime(start)) + '</text>' +
      '<text class="ag-trend-lab" x="272" y="84" text-anchor="end">' + esc(trendTime(end)) + '</text></svg>' +
      '<p class="ag-note">' + esc(summary) + '</p>';
  }
  function batteryTrendSection(history, asOf) {
    const tone = batteryTone(history && history.points7d && history.points7d.length
      ? history.points7d[history.points7d.length - 1][1] : null);
    return '<h4>趨勢（近 24 小時／7 天）</h4>' +
      '<div class="ag-trend t-' + tone + '"><h5>近 24 小時</h5>' + batteryTrendHtml(history, 'day', asOf) + '</div>' +
      '<div class="ag-trend t-' + tone + '"><h5>近 7 天</h5>' + batteryTrendHtml(history, 'week', asOf) + '</div>';
  }

  // ---- 宇宙 3D（看板 #230，Hank #183/#187）-----------------------------------------------------------
  // 繞中心旋轉一點（星圖座標 0–100，中心 50,50）：軌道角度、星空視差、拖曳都用同一套算法。
  function rotatePoint(x, y, deg) {
    const rad = (deg || 0) * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
    return { x: 50 + (x - 50) * c - (y - 50) * s, y: 50 + (x - 50) * s + (y - 50) * c };
  }
  // 拖曳角度差：-180–180 之間最短的那一邊（跨 ±180 時不繞遠路）。
  const dragDelta = (from, to) => { let d = (to - from) % 360; if (d > 180) d -= 360; if (d < -180) d += 360; return d; };
  // 中心恆星是誰（純查詢，值班換人時跟著換）：holder 在節點清單裡且總指揮也在時，
  // 恆星就是 holder 那顆（總指揮合併進去）；空席／不在清單／沒有總指揮時恆星就是總指揮自己。
  function centerStar(snap, holder) {
    const nodes = (snap && snap.nodes) || [];
    const cmd = nodes.find(n => n.kind === 'commander');
    const hn = holder && nodes.find(n => n.id === holder && n.kind === 'agent');
    return { centerId: hn ? hn.id : (cmd ? cmd.id : null),
      commanderId: cmd ? cmd.id : null, holderId: hn ? hn.id : null,
      commanderLabel: cmd ? cmd.label : null, holderLabel: hn ? hn.label : null,
      emptySeat: !hn, merged: !!(hn && cmd) };
  }
  // 星空的星星：固定種子、固定顆數，兩處畫同一片星空；圖層 1–3 轉速不同（視差）。
  function mulberry32(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  const SPACE_SEED = 0xA6E17;
  function spaceStars(count) {
    const rnd = mulberry32(SPACE_SEED), stars = [], n = Math.max(0, Math.min(count || 0, 400));
    for (let i = 0; i < n; i++) {
      const layer = 1 + (i % 3);
      stars.push({ x: rnd() * 100, y: rnd() * 100, r: (0.5 + rnd() * 0.9) * (layer === 3 ? 1.5 : layer === 2 ? 1.1 : 0.8), layer, a: 0.35 + rnd() * 0.5 });
    }
    return stars;
  }
  const SPACE_STARS = spaceStars(150);
  // 宇宙背景：Canvas 畫星空＋星雲光暈，不引入 WebGL 套件。星星三層視差繞中心慢轉，
  // 星雲跟著角度以 0.2 倍速轉；角度由掛載點的軌道角度帶，reduced-motion 時角度固定、只畫一張靜態星空。
  // canvas 不存在／沒有 2d 時靜默跳過（畫面其餘部分照舊）。
  function paintSpace(canvas, deg, w, h) {
    if (!canvas || typeof canvas.getContext !== 'function' || !w || !h) return false;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const cw = Math.round(w * Math.min(dpr, 2)), ch = Math.round(h * Math.min(dpr, 2));
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    // 直立舞台高大於寬：x 用寬、y 用高（舊版假設正方形，只用 cw/100，星星會只佔上半部）。
    const sx = cw / 100, sy = ch / 100;
    ctx.clearRect(0, 0, cw, ch);
    const neb = (x, y, r, color) => { const p = rotatePoint(x, y, (deg || 0) * 0.2);
      const g = ctx.createRadialGradient(p.x * sx, p.y * sy, 0, p.x * sx, p.y * sy, r * sx);
      g.addColorStop(0, color); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, cw, ch); };
    neb(28, 22, 42, 'rgba(45,212,191,0.07)');
    neb(74, 78, 46, 'rgba(167,139,250,0.06)');
    const cg = ctx.createRadialGradient(50 * sx, 50 * sy, 0, 50 * sx, 50 * sy, 26 * sx);
    cg.addColorStop(0, 'rgba(94,234,212,0.08)'); cg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = cg; ctx.fillRect(0, 0, cw, ch);
    for (const st of SPACE_STARS) {
      const speed = st.layer === 1 ? 0.25 : st.layer === 2 ? 0.5 : 1;
      const p = rotatePoint(st.x, st.y, (deg || 0) * speed);
      ctx.globalAlpha = st.a;
      ctx.fillStyle = '#dce7f5';
      ctx.beginPath(); ctx.arc(p.x * sx, p.y * sy, st.r * (cw / 780), 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    return true;
  }

  // ---- 版面：從資料算位置與大小（單位都是星圖邊長的百分比，0–100；不看畫面寬度） ----------------
  // Agent 再多也不互相壓到（2026-12-15 回報「Agent 動態沒有 11 以上的 muse」，Muse 會開到 30 個）：
  //   8 個以內一圈、半徑 26，9–13 個一圈、半徑 30（都照舊）；14–20 個還是一圈，圓隨數量縮小到剛好排得下；
  //   21 個以上分內外兩圈（外圈從正上方順時針排前面的，內圈接著排），圓的大小取兩圈都排得下的最大值（最大 10）。
  // Agent 的圓最外只到外圈方塊最靠內的角（R2 − 邊長×√2/2）之內，所以不會碰到平台和工具。
  // 名稱和狀態的位置也在這裡定：8 個以內在圓的正下方（照舊）；9 個以上放在圓朝中心的那一側，
  // 貼著圓（正上下左右的貼邊、斜角的貼角），才不會壓到同一圈的下一個圓。外圈方塊的字在方塊下方，
  // 太靠星圖下緣的改放上方。字會不會壓到東西要量過才知道，那一步在 arrange。
  const GEO = { cmd: 36, agent: 12, two: 10, box: 10.5, r2: 44, gap: 1, clear: 0.5, hub: 1.2, cap: 0.6 };
  // 星座圖軌道（看板 #289，Hank #233／#235）：中心太陽大球（直徑上限 36，約一般 Agent 中檔 12 的 3 倍），
  // Agent 沿 4–5 條不同傾角／朝向的橢圓軌道交叉環繞。單環／外環 5 條（傾角 0.85–0.95、朝向每 36° 一條），
  // 內環只用較平的 3 條（傾角 ≥0.94），否則內環 Agent 貼中心太近、收縮迴圈會把球壓到看不見。
  // rf：軌道半徑係數（環半徑 × rf）。同半徑、只差傾角的橢圓是互相內含、不交叉；
  // 半徑差 2% 讓相鄰軌道互相穿出（數值驗過：單環 7/10 對交叉、內環 1/3；外環傾角全同，全等橢圓只靠朝向不同就 10/10 交叉）。
  // 外環 rf 只到 1.02：再大就貼到方塊，方塊角會把外環 Agent 壓到 7.5% 以下。
  // 軌道面位置 → 畫面：先按朝向 rot 旋轉、再按傾角 tilt 壓 y；遠點恆在畫面上方（y 最小）、近點在下方，
  // 所以深度仍可用畫面 y（depthOf）判斷，前後分層與舊版同一套。
  const ORBITS = [
    { tilt: 0.95, rot: 0, rf: 1.00 }, { tilt: 0.90, rot: 36, rf: 1.02 }, { tilt: 0.92, rot: 72, rf: 1.00 },
    { tilt: 0.89, rot: 108, rf: 1.02 }, { tilt: 0.94, rot: 144, rf: 1.00 },
  ];
  // 雙環外環只用平軌道（傾角 0.95）：跨環在上下方貼最近時，垂直間距是 t外·R外 − t內·R內，
  // 外環傾角一低就只剩約 7%，球被壓到 7.5% 以下；朝向不同照樣交叉，視覺不靠傾角差。
  const OUTER_ORBITS = [
    { tilt: 0.95, rot: 0, rf: 1.00 }, { tilt: 0.95, rot: 36, rf: 1.02 }, { tilt: 0.95, rot: 72, rf: 1.00 },
    { tilt: 0.95, rot: 108, rf: 1.02 }, { tilt: 0.95, rot: 144, rf: 1.00 },
  ];
  const INNER_ORBITS = [
    { tilt: 0.95, rot: 0, rf: 1.00 }, { tilt: 0.94, rot: 60, rf: 1.01 }, { tilt: 0.95, rot: 120, rf: 1.00 },
  ];
  const INNER_TILT_MIN = 0.94;
  // 軌道分配：按節點 id 雜湊取模（快照契約不動，不新增軌道欄位），中樞／公開同一算法、同一張圖。
  function orbitOf(id, n) {
    const m = n || ORBITS.length;
    let h = 0; const s = String(id);
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h % m;
  }
  // 軌道面角 a（度）＋環半徑 r → 畫面座標（星圖邊長百分比）
  function orbitPoint(a, r, o) {
    const rad = a * Math.PI / 180, u = r * Math.cos(rad), v = r * Math.sin(rad);
    const rr = o.rot * Math.PI / 180, cr = Math.cos(rr), sr = Math.sin(rr);
    return { x: 50 + u * cr - v * sr, y: 50 + (u * sr + v * cr) * o.tilt };
  }
  // 太陽系透視（看板 #289）：軌道面傾斜——畫面 y 壓縮 TILT；遠近縮放——遠側（畫面上方）SCALE_FAR、
  // 近側（畫面下方）SCALE_NEAR，線性內插。TILT 取 0.95：方塊格子與 Agent 格子都從 -90° 起算，步長
  // 接近的組合會讓某個方塊斜壓在非主力的 Agent 身上（31 顆時只差 2.4°）；再壓下去，那對的間隙就
  // 撐不住 7.5% 的最小直徑（hub-agents 測試），要更斜得先改方塊格子或放寬直徑下限——請值班裁示。
  // 排位間距按最大檔算，透視壓縮後仍不重疊的那一步在 layout() 裡按每顆節點自己最緊的一對關係縮。
  const TILT = 0.95, SCALE_FAR = 0.9, SCALE_NEAR = 1.1;
  // 手機直立原子（看板 #311 修復，值班 22:31 裁決）：舞台高大於寬（高寬比 1.8），軌道視覺比
  // tilt×1.8 ≈ 1.7，明顯直立；31 顆時球面平均約 15px、最小約 10px（舊 1/1 方形舞台只有 6.5/2.9px，
  // 末尾轉 90° 在近圓形版面上視覺上幾乎等於沒轉）。直立靠舞台拉伸，版面座標仍是 0–100 的方形單位，
  // y 以舞台寬為單位——% 定位與 SVG（preserveAspectRatio="none"）在高舞台上自動把 y 拉長 1.8 倍，
  // 所以節點直徑、間隙（%→px）都仍按舞台寬算；距離量測要按各向異性（y×1.8）才等於實量 px。
  const PORTRAIT_AR = 1.8;
  // 手機貪心排位的格子：半徑 14–32（步 1）、角度 3°；閒著的只取外圈帶 [26,32]（圖例「閒著的在最外圈」）。
  const GREEDY_R_MIN = 14, GREEDY_R_MAX = 32, GREEDY_R_IDLE_MIN = 26, GREEDY_A_STEP = 3;
  const projectY = y => 50 + (y - 50) * TILT;
  const depthOf = sy => clamp(0.5 + (sy - 50) / (TILT * GEO.r2), 0, 1);
  const scaleOf = depth => SCALE_FAR + (SCALE_NEAR - SCALE_FAR) * depth;
  // 球體大小三檔（看板 #289 決策 1）：按 24 小時工作量 done24h 分檔；21 顆以上壓為 10／11／12。
  // 公開頁沒有 done24h 時看 tier（公開白名單給的 0 小／1 中／2 大）；兩者都沒有時預設中檔 12（現況值）。
  // 大小不按用量（用量已有外弧）、不按狀態（狀態已有顏色＋光暈＋文字）。
  function sizeTier(n, many) {
    const tiers = many ? [10, 11, 12] : [10, 12, 14];
    const d = n && n.work ? n.work.done24h : null;
    if (typeof d === 'number' && isFinite(d)) return d >= 30 ? tiers[2] : d >= 1 ? tiers[1] : tiers[0];
    if (n && typeof n.tier === 'number' && isFinite(n.tier)) return tiers[clamp(Math.round(n.tier), 0, 2)];
    return tiers[1];
  }
  // 球體大小檔位名（看板 #311）：done24h 有就按它分，公開頁按 tier（tier 就是 done24h 的三檔，
  // 公開答案不帶 done24h 本身，兩處分出來的檔位一致）；都沒有時預設中檔（跟 sizeTier 同預設）。
  function sizeBucket(n) {
    const d = n && n.work ? n.work.done24h : null;
    if (typeof d === 'number' && isFinite(d)) return d >= 30 ? '大' : d >= 1 ? '中' : '小';
    if (n && typeof n.tier === 'number' && isFinite(n.tier)) return ['小', '中', '大'][clamp(Math.round(n.tier), 0, 2)];
    return '中';
  }
  const SIZE_FORMULA = '球體大小＝24 小時工作量：大 ≥30 件、中 1–29 件、小 0 件（公開頁以同檔位的 tier 計，tier 是 done24h 的三檔，不帶 done24h 本身）';

  // ---- 工作種類與軌道面（看板 #311，Hank 確認的第四版目標圖）-----------------------------------------
  // 顏色＝在做哪類工作，由進行中的任務卡＋上架主力線推導（現有欄位，不猜）：
  //   coding 卡（status coding 且 coder 是它）→ 寫程式（藍）；驗證／審查（status reviewing／verifying
  //   且 coder 是它，或它是某張進行中卡的 reviewer）→ 驗證審查（綠）；上架平台的主力／備用
  //   （assign／standby 線的 from）→ 上架營運（黃）；都不是 → 閒著（灰，最外圈）。
  //   美術影片（紫）目前沒有資料來源：快照裡沒有「這顆在做美術／影片」的欄位，值班裁示資料來源
  //   之前不分類、不猜（art 軌道面先留著，見 KIND_ORBIT）。卡住（stuck／offline）不另分一種工作，
  //   仍照原本的工作種類排軌道面，顏色由 is-hot 蓋成紅色發熱。
  // 公開頁用遮蔽後的任務清單推導：coder／reviewer 只留 commander／dot／muse-N（遮蔽規則），
  // 剛好是地圖上的身分，所以兩處分出來的種類一致；遮蔽掉的身分對不上任何節點，不會誤分。
  const WORK_KIND_LABEL = { coding: '寫程式', verify: '驗證審查', ops: '上架營運', art: '美術影片', idle: '閒著' };
  const KIND_ORBIT = { coding: 0, verify: 1, ops: 2, art: 3, idle: 4 };
  function openTasks(tasks) { const items = taskItems(tasks); return items ? items.filter(isOpenTask) : null; }
  // 有進行中的卡才進種類模式（看板 #311）：沒有卡可分時沿用舊的 id 雜湊軌道，舊版面不動。
  function kindModeOn(tasks) { const open = openTasks(tasks); return !!open && open.length > 0; }
  function workKindOf(n, tasks, snap) {
    if (!n || n.kind !== 'agent') return null;
    const open = openTasks(tasks);
    if (open) {
      if (open.some(t => t.status === 'coding' && t.coder === n.id)) return 'coding';
      if (open.some(t => t.reviewer === n.id)) return 'verify';
      if (open.some(t => (t.status === 'reviewing' || t.status === 'verifying') && t.coder === n.id)) return 'verify';
    }
    if (snap && Array.isArray(snap.links) && snap.links.some(l => (l.kind === 'assign' || l.kind === 'standby') && l.from === n.id)) return 'ops';
    return 'idle';
  }
  // 近 1 小時跟總指揮聯絡幾次（看板 #311 預設值 3）：節點 comm.perHour 就是收集器算的
  // 最近 1 小時往來（代按的卡＋送出的訊息，tools/aihankapps-hub/agents.js）；公開頁白名單
  // 也帶 perHour（aihankapps-public-agents.js），兩處同一個數。離太陽遠近 ∝ 這個數（見 layout）。
  function commPerHour(n) { const v = n && n.comm ? n.comm.perHour : null; return (typeof v === 'number' && isFinite(v) && v >= 0) ? v : null; }
  function maxCommPerHour(nodes) {
    let m = 0;
    for (const n of nodes || []) { const c = commPerHour(n); if (c != null && c > m) m = c; }
    return m;
  }
  // 離太陽的半徑係數：聯絡最多那顆貼近 0.88 倍環半徑、沒聯絡的留在環半徑上（線性內插）。
  // 0.88 的下限是留給中心太陽的：單環半徑 30 × 0.88 ＝ 26.4，離中心最近處仍由收縮迴圈按
  // 中心距再縮直徑，不會壓到太陽。
  function commRadiusFactor(n, maxComm) {
    const c = commPerHour(n);
    if (c == null || !maxComm || maxComm <= 0) return 1;
    return 1 - 0.12 * clamp(c / maxComm, 0, 1);
  }
  // 每週剩餘用量細弧的顏色（看板 #311 方案 B 細弧，從正上方順時針）：淡白＝夠（>30%）、
  // 黃＝剩 30% 以下、紅＝剩 10% 以下。
  function usageArcTone(u) {
    if (!u || typeof u.leftPct !== 'number' || !isFinite(u.leftPct)) return null;
    return u.leftPct > 30 ? 'pale' : u.leftPct > 10 ? 'yell' : 'red';
  }
  // 用量用完充電中（看板 #311 預設值 4）：沿用現有判定——收集器在每週剩 ≤3% 且無額外符元時把狀態寫成
  // resting（tools/aihankapps-hub/agents.js），revive 記錄則是「這週過了多少」的環（resetAt 存在就有，
  // 不是充電中的標誌）。卡住發熱的不是充電中，紅色優先。
  function isCharging(n) {
    return !!n && n.status === 'resting';
  }
  // 有環的＝Dot（看板 #311 驗收 7）：沒有用量上限，不畫用量弧（Dot 節點本來就沒有 usage）。
  function isRinged(n) { return !!n && n.id === 'dot'; }
  // 名字先留誰（看板 #311 驗收 10）：卡住 → 充電中 → 剩 10% 以下 → Dot → 一般。
  // arrange() 照 data-k 由小到大挑位置，數字越小越先留。
  function namePriority(n) {
    if (!n) return 4;
    if (isHot(n)) return 0;
    if (isCharging(n)) return 1;
    if (n.usage && typeof n.usage.leftPct === 'number' && n.usage.leftPct <= 10) return 2;
    if (isRinged(n)) return 3;
    // 一般 Agent 都是 4；平台／工具沒有用量概念，沿用舊的狀態色優先順序（TONE_RANK）。
    return n.kind === 'agent' ? 4 : TONE_RANK[st(n.status)[1]];
  }
  // 圖例（看板 #311，Hank 確認的第四版目標圖）：這五／四行字就是 backend/AIHANKAPPS_HUB.md
  // 裡「Agent 動態 3D 宇宙視角」一節的元素意義表，一字不差；圖例放星圖上方，不用 emoji。
  // 公開頁只寫畫面上真的有的東西（沒有用量細弧／額外符元／搭檔虛線弧，那三行不寫），
  // 其餘行跟中樞一字不差。
  const LEGEND_HUB = [
    '太陽＝總指揮／值班；星球大小＝24 小時工作量（大 ≥30 件、中 1–29 件、小 0 件）；顏色＝在做哪類工作：藍＝寫程式、綠＝驗證審查、黃＝上架營運、紫＝美術影片、灰＝閒著、紅色發熱＝卡住',
    '同一類工作同一個傾斜的軌道面（像原子）；閒著的在最外圈；離太陽越近＝近 1 小時跟總指揮聯絡越多；光束越亮越粗＝聯絡越頻繁；金光點往外＝派工、催，藍光點往內＝回報',
    '星球之間的虛線弧＝同一張卡寫程式和驗證的兩位在溝通；小衛星＝平均每小時完成數；有環的＝Dot（沒有用量上限，不畫用量弧）',
    '星球、太陽外圈的細弧＝每週剩餘用量：淡白＝夠、黃＝剩 30% 以下、紅＝剩 10% 以下（紅的名字旁寫剩幾 %）；變暗＋紫弧＝用量用完、充電中（紫弧＝這週過了多少，滿圈就重設）',
    '＋N億＝還有額外符元；右上角電池＝全體 muse 剩多少用量（含額外符元）',
  ];
  const LEGEND_PUBLIC = [LEGEND_HUB[0], LEGEND_HUB[1],
    '小衛星＝平均每小時完成數；有環的＝Dot（沒有用量上限，不畫用量弧）',
    '右上角電池＝全體 muse 剩多少用量（含額外符元）'];
  const legendHtml = pub => (pub ? LEGEND_PUBLIC : LEGEND_HUB).map(esc).join('<br>');
  // 球體高光朝向中心恆星：畫面座標直接算（軌道有朝向時，軌道面角推不出畫面方向）。
  // 回傳高光中心在節點框內的百分比（50% 為圓心，偏移 22% 讓亮面落在朝中心的那一側）。
  function lightOf(x, y) {
    const dx = 50 - x, dy = 50 - y, m = Math.hypot(dx, dy) || 1;
    return { x: 50 + 22 * dx / m, y: 50 + 22 * dy / m };
  }
  // 節點是否發熱發紅（看板 #289 決策 3）：status stuck／offline。任務 blocked 不改節點 status，不另列條件。
  const isHot = n => !!n && (n.status === 'stuck' || n.status === 'offline');
  function agentRings(n, gapPct) {
    const gap = gapPct != null ? gapPct : GEO.gap;
    // 外環半徑上限 edge：方塊半邊（不是半對角線——實際碰方塊由 layout 收縮迴圈按方塊框再縮，這裡只定環大小）
    // 再扣 clear 與一個 gap，留出外環 Agent 與方塊間的空隙。中心太陽 36 讓內環半徑下限變緊：
    // 內環橢圓離中心最近處是 ra × 內環最小傾角（0.94），必須 ≥ 中心半徑 18 ＋ Agent 半徑 ＋ gap。
    const edge = GEO.r2 - GEO.box / 2 - GEO.clear - gap;
    // 單環半徑 30（不是 32）：環再大就貼到外環方塊，方塊角會把 Agent 壓到 7.5% 以下；
    // 中心太陽 36 的下限是 r·0.89 ≥ 18＋d/2＋1（大檔 15.4 → r ≥ 30.0），30 剛好站得住。
    if (n <= 8) return [{ n, r: 30, d: GEO.agent }];
    if (n <= 13) return [{ n, r: 30, d: GEO.agent }];
    // 14–20 一環：半徑上限另外取 36（不是 37.25），同樣是留給方塊角的空隙
    if (n <= 20) { const e1 = 36, k = Math.sin(Math.PI / n), d = Math.min(GEO.agent, (2 * e1 * k - gap) / (1 + k)); return [{ n, r: e1 - d / 2, d }]; }
    const fits = (r, d) => Math.floor(Math.PI / Math.asin(Math.min(1, (d + gap) / (2 * r))));
    for (let t = GEO.two * 10; t >= 20; t--) {
      const d = t / 10, rb = edge - d / 2, ra = rb - d - gap;
      // 內環半徑下限：預設間隙（1%）時太陽按 36 算（既有測試釘住雙圈半徑與內環離 36 太陽的間隙）；
      // 大間隙（#311 掛載點傳進來的 14px／20px，gap > 1%）時太陽會跟著縮（centerD = min(36, 3 × 平均直徑)），
      // 試算直徑 d 時太陽就是 3d（上限 36）。大間隙用 36 算會讓手機 20px 時雙圈永遠排不進去、退回單圈全壓扁。
      const sunD = gap > GEO.gap ? Math.min(GEO.cmd, 3 * d) : GEO.cmd;
      if (ra * INNER_TILT_MIN - d / 2 < sunD / 2 + gap) continue;
      const nb = fits(rb, d), na = fits(ra, d);
      if (na + nb < n) continue;
      const outer = Math.max(n - na, Math.min(nb, Math.round(n * rb / (ra + rb))));
      return [{ n: outer, r: rb, d }, { n: n - outer, r: ra, d, turn: 180 / Math.max(1, n - outer) }];
    }
    return [{ n, r: edge - 1, d: 2 }];
  }
  const CAP_SIDES = ['r', 'br', 'b', 'bl', 'l', 'tl', 't', 'tr'];
  // 字貼在圓的哪一側：k 是貼的位置（t＝字在圓下方、b＝上方、l／r＝字的左／右邊貼著圓、tl 等＝字的那個角貼著圓），
  // ox、oy 是斜角時從圓心到那個角的位移
  function capOf(a, d, inward) {
    if (!inward) return { k: 't', ox: 0, oy: 0 };
    const rad = a * Math.PI / 180, reach = d / 2 + GEO.cap;
    return { k: CAP_SIDES[((Math.round(a / 45) % 8) + 8) % 8], ox: -reach * Math.cos(rad), oy: -reach * Math.sin(rad) };
  }
  const stageOf = new WeakMap();
  const innerOffCache = new WeakMap();
  // 手機直立原子的貪心排位（看板 #311 修復）：方形舞台＋20px 間隙下限時，環內等距排讓左右兩側的
  // 跨環節點貼在一起（31 顆平均球面只剩 6.5px）；貪心讓每顆星球在自己的軌道面上挑（半徑，角度），
  // 取「直徑上限」最大者——上限由已排好的星球、太陽、方塊三者算，收縮迴圈再按同一組關係兜底。
  // 順序：閒著的先挑（只取外圈帶 [26,32]，圖例「閒著的在最外圈」），再按大小檔降序（穩定排序）。
  // 半徑格是「最終半徑」：軌道 rf 與聯絡係數（commRadiusFactor）已乘進去——聯絡多的仍偏內圈，
  // 太陽 cap：13 顆以下按 36（舊行為），14 顆以上按 21（跟收縮迴圈的大間隙太陽 cap 同值）。
  // 排位只跟快照／任務／間隙／俯角有關，WeakMap 快取——layout() 每幀都跑（繞行 rAF），
  // 每次重排要幾十毫秒、會卡動畫；快取後每幀只剩便宜的收縮迴圈。
  const greedyCache = new WeakMap();
  // 角度格的 cos／sin 表（貪心內迴圈用，不再每顆候選都算三角函數）。
  const GREEDY_COS = [], GREEDY_SIN = [];
  for (let k = 0; k < 360 / GREEDY_A_STEP; k++) {
    const rad = k * GREEDY_A_STEP * Math.PI / 180;
    GREEDY_COS.push(Math.cos(rad)); GREEDY_SIN.push(Math.sin(rad));
  }
  function greedyPortrait(snap, tasks, gap, tiltK, agents, boxes, maxComm) {
    const cached = greedyCache.get(snap);
    if (cached && cached.tasks === tasks && cached.gap === gap && cached.tiltK === tiltK) return cached.place;
    const AR = PORTRAIT_AR;
    const isIdle = n => workKindOf(n, tasks, snap) === 'idle';
    // 值班 holder 也排進環裡（之後 layout() 再把它移到中心——跟舊版面同一結構）：
    // 排位時它佔一個環上位置，收縮迴圈才不會把別顆壓到它的舊位置上（貪心若跳過它，
    // 別顆會貼著它的舊環位排，收縮時被壓到 0.2；太陽 cap 的二分也會被拖垮）。
    const list = agents;
    const SUN_CAP = list.length <= 13 ? GEO.cmd : 21;
    const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, AR * (ay - by));
    const ordered = [...list].sort((a, b) => (isIdle(a.n) ? 0 : 1) - (isIdle(b.n) ? 0 : 1) || b.tier - a.tier);
    const place = new Map(), placed = [];
    for (const ap of ordered) {
      const orb = ap.set[ap.orbit];
      const mult = (orb.rf || 1) * commRadiusFactor(ap.n, maxComm);
      const tilt = orb.tilt;
      const rLo = isIdle(ap.n) ? GREEDY_R_IDLE_MIN : GREEDY_R_MIN;
      let best = null;
      // 候選位置＝orbitPoint(a − rot, r, orb)，rot 會抵消，只剩 x＝50＋r·cos a、y＝50＋r·sin a·tilt
      //（跟舊版面 oa＝θ−rot 的約定一致）；cap 是「直徑上限」，逐項取 min——跑到一半已比目前最佳分數
      // 低就不用再算（只會更小），直接跳下一個候選。聯絡多寡已乘進半徑（mult 含 commRadiusFactor，
      // 聯絡多的半徑格整體小一截）；31 顆擠在一起時同軌道兩兩順序仍可能被擠亂——
      // 拿自然環半徑硬拉回來試過（λ＝0.15）：球面平均掉 1.4px、顛倒一對也沒少，反而把環的擁擠拉回來，
      // 所以不拉，寧可保可讀與間隙。
      for (let rb = rLo; rb <= GREEDY_R_MAX; rb += 1) {
        const r = rb * mult;
        for (let k = 0; k < GREEDY_COS.length; k++) {
          const px = 50 + r * GREEDY_COS[k], py = 50 + r * GREEDY_SIN[k] * tilt;
          const tier = ap.tier * scaleOf(depthOf(py));
          let cap = tier;
          cap = Math.min(cap, 2 * (dist(px, py, 50, 50) - gap) - SUN_CAP);
          if (best !== null && cap < best.cap - 1e-9) continue;
          for (const q of placed) {
            const d = dist(px, py, q.x, q.y);
            cap = Math.min(cap, tier * 2 * (d - gap) / (tier + q.tier));
            if (best !== null && cap < best.cap - 1e-9) break;
          }
          if (best !== null && cap < best.cap - 1e-9) continue;
          for (const b of boxes) {
            const edge = Math.hypot(Math.max(Math.abs(px - b.x) - b.d / 2, 0), AR * Math.max(Math.abs(py - b.y) - b.d / 2, 0));
            cap = Math.min(cap, 2 * (edge - gap));
            if (best !== null && cap < best.cap - 1e-9) break;
          }
          if (best === null || cap > best.cap + 1e-9 || (Math.abs(cap - best.cap) <= 1e-9 && rb > best.rb))
            best = { cap, rb, oa: k * GREEDY_A_STEP - orb.rot, r };
        }
      }
      place.set(ap.n.id, { oa: best.oa, ringR: best.r });
      const bp = orbitPoint(best.oa, best.r, orb);
      placed.push({ x: bp.x, y: bp.y, tier: ap.tier * scaleOf(depthOf(bp.y)) });
    }
    greedyCache.set(snap, { tasks, gap, tiltK, place });
    return place;
  }
  // orbitDeg：整幅星圖以中心為軸轉的角度（看板 #230 慢速繞行）。Agent 環與外環跟著同一角度走，
  // 相對位置不變；中心恆星不動。預設 0，舊呼叫不用改。
  // layout(snap, holder, orbitDeg, tasks, opts)：opts = { portrait, gapPct, tiltK }（都可省）。
  //   portrait：手機直立原子（長軸改直，同樣鬆散，不是縮小的電腦版；舞台高寬比 PORTRAIT_AR 拉伸＋貪心排位）。
  //   gapPct：兩顆球＋弧的外框之間最少隔幾個 %（星圖邊長的百分比；收縮迴圈按它縮直徑）。
  //     預設 GEO.gap（1%）；掛載點會按實量舞台寬換算：電腦 14px、手機 20px（下限 12px／18px，驗收 2）。
  //   tiltK：電腦版上下拖曳／方向鍵改的俯角係數（1＝原傾角；<1 更扁、>1 更圓）。
  //   tasks：有進行中的卡時進種類模式（同一類工作同一個軌道面、閒著在最外圈、聯絡多寡改半徑）；
  //     沒給、或一張進行中的卡都沒有時，軌道分配與半徑沿用舊的 id 雜湊（舊版面不動）。
  function layout(snap, holder, orbitDeg, tasks, opts) {
    const rot = orbitDeg || 0;
    const o = opts || {};
    const gap = o.gapPct != null ? o.gapPct : GEO.gap;
    const tiltK = o.tiltK != null ? clamp(o.tiltK, 0.5, 1.2) : 1;
    const portrait = !!o.portrait;
    const kindMode = kindModeOn(tasks);
    const pos = {}, nodes = snap.nodes;
    const core = nodes.filter(n => n.kind === 'commander');
    const inner = nodes.filter(n => n.kind === 'agent');
    const outer = nodes.filter(n => n.kind !== 'commander' && n.kind !== 'agent');
    // 種類模式：閒著的排前面（雙環時外環先取，閒著的在最外圈）；其他順序不動（穩定排序）。
    const ringOrder = kindMode ? [...inner].sort((a, b) =>
      (workKindOf(a, tasks, snap) === 'idle' ? 0 : 1) - (workKindOf(b, tasks, snap) === 'idle' ? 0 : 1)) : inner;
    const maxComm = maxCommPerHour(inner);
    core.forEach((n, i) => { pos[n.id] = { x: 50 + (i ? (i % 2 ? 9 : -9) : 0), y: 50, a: 0, ring: 0, d: GEO.cmd, z: 3 }; });
    const many = inner.length >= 21;
    const rings = agentRings(inner.length, gap), R2 = GEO.r2;
    // 內環錯位角（雙環時）：內外環在上下方（畫面 y 方向）會貼最近——傾角把垂直間距壓到
    // t外·R外 − t內·R內，只剩約 7%，錯半格不夠；試 0–內環步長，取 rot=0 時跨環畫面距離最小者最大。
    // 只跟快照有關（節點 id→傾角、環大小），WeakMap 快取，轉動時不重算、不抖動。
    // 種類模式不跑這一組：角度按環等距分、內環在 theta 公式裡直接錯半格（見 agents 迴圈），
    // 跨環距離主要靠兩環半徑差（約 10%），不靠這一組搜尋。
    let innerOff = 0;
    if (rings.length > 1 && !kindMode) {
      const cached = innerOffCache.get(snap);
      if (cached !== undefined) innerOff = cached;
      else {
        const no = rings[0].n, ni = rings[1].n, ro = rings[0].r, ri = rings[1].r;
        const stepO = 360 / no, stepI = 360 / ni;
        const outerOrb = ringOrder.slice(0, no).map(n => OUTER_ORBITS[orbitOf(n.id, OUTER_ORBITS.length)]);
        const innerOrb = ringOrder.slice(no).map(n => INNER_ORBITS[orbitOf(n.id, INNER_ORBITS.length)]);
        const outerRad = outerOrb.map(o => ro * (o.rf || 1));
        const innerRad = innerOrb.map(o => ri * (o.rf || 1));
        const scr = (th, r, o) => orbitPoint(th - o.rot, r, o);
        let bestOff = 0, bestMin = -1;
        for (let off = 0; off < stepI; off += 1) {
          let mn = Infinity;
          for (let i = 0; i < no; i++) for (let j = 0; j < ni; j++) {
            const a = scr(-90 + i * stepO, outerRad[i], outerOrb[i]), b = scr(-90 + off + j * stepI, innerRad[j], innerOrb[j]);
            mn = Math.min(mn, Math.hypot(a.x - b.x, a.y - b.y));
          }
          if (mn > bestMin) { bestMin = mn; bestOff = off; }
        }
        innerOff = bestOff;
        innerOffCache.set(snap, innerOff);
      }
    }
    // Agent：環內等距排（X,Y）面角 θ（內環錯半格，跟外環交錯），軌道由 id 雜湊分；
    // 軌道面角 oa = θ − 軌道朝向，畫面位置由 (θ, 傾角) 定：x = 50 + r·cosθ，y = 50 + r·sinθ·tilt。
    // 同環 θ 等距 → 平面弦距有下限（收縮迴圈按畫面距離再縮）；傾角只壓 y，不動 θ 的間距。
    const agents = [];
    const orbitList = [];
    let done = 0;
    rings.forEach((g, gi) => {
      let set = (rings.length > 1 && gi === 1) ? INNER_ORBITS : (rings.length > 1 ? OUTER_ORBITS : ORBITS);
      const members = ringOrder.slice(done, done + g.n);
      // 手機直立原子（看板 #311 驗收 2）：一條軌道最多 2 顆——同種工作再按每 2 顆切一個
      // 平行軌道面（傾角／朝向微差，同種工作仍在相鄰的一組軌道面上），軌道間距跟著拉開。
      // 動態軌道表只在這一環裡用（每環各自切，表不共用）。
      let portraitIdx = null;
      if (kindMode && portrait) {
        const defs = [], idx = new Map(), seen = {};
        members.forEach(n => {
          const k = workKindOf(n, tasks, snap) || 'idle';
          const c = seen[k] || 0; seen[k] = c + 1;
          const v = Math.floor(c / 2), key = k + ':' + v;
          if (!idx.has(key)) {
            idx.set(key, defs.length);
            defs.push({ tilt: v % 2 ? 0.90 : 0.95, rot: (KIND_ORBIT[k] * 72 + v * 24) % 360, rf: 1 + (v % 2) * 0.02 });
          }
          idx.set(n.id, idx.get(key));
        });
        set = defs;
        portraitIdx = idx;
      }
      const orbitIndexFor = n => {
        if (!kindMode) return orbitOf(n.id, set.length);
        if (portrait) return portraitIdx.get(n.id);
        return KIND_ORBIT[workKindOf(n, tasks, snap) || 'idle'] % set.length;
      };
      // 種類模式的角度：同一環內等距散開（畫面角），軌道面只決定傾角／朝向——軌道面上的位置沒有意義。
      // 每個面各自散開（黃金角錯開）會撞到同一畫面角：不同朝向的軌道在畫面同一點交會（實測 31 顆時
      // 兩顆球中心只差 1.3%，直徑被壓到 0.2、間隙不到 10px），所以角度按環分、不按面分；內環錯半格跟外環交錯。
      members.forEach((n, i) => {
        const orbit = orbitIndexFor(n);
        let theta;
        if (kindMode) {
          theta = -90 + (360 / Math.max(1, g.n)) * i + (gi === 1 ? 180 / Math.max(1, g.n) : 0) + rot;
        } else {
          theta = -90 + (gi === 1 ? innerOff : 0) + (360 / Math.max(1, g.n)) * i + rot;
        }
        // 半徑：聯絡越多離太陽越近（commRadiusFactor）；閒著的在最外圈（單環 ×1.06，雙環已排外環）。
        // tiltK（俯角）只改軌道傾角，不改半徑：軌道面定義在這裡乘一次，orbitPoint 用到的就是改過的。
        const orb = set[orbit];
        const tilted = tiltK === 1 ? orb : { tilt: clamp(orb.tilt * tiltK, 0.5, 1), rot: orb.rot, rf: orb.rf };
        const ringR = g.r * (orb.rf || 1) * commRadiusFactor(n, maxComm) * (kindMode && workKindOf(n, tasks, snap) === 'idle' && rings.length === 1 ? 1.06 : 1);
        agents.push({ n, oa: theta - orb.rot, orbit, ringR, nominalR: g.r * (orb.rf || 1),
          set: set.map(s => (s === orb ? tilted : s)), tier: sizeTier(n, many) });
      });
      done += g.n;
    });
    // 軌道線在最後才建（見 pos.orbits）：手機貪心排位後每顆的半徑都不同，軌道線仍畫環的公稱半徑
    //（nominalR），不然 30 顆會畫出 30 條橢圓；橫向版面 nominalR 就是 ringR，不變。
    agents.forEach(ap => {
      const orb = ap.set[ap.orbit];
      const p = orbitPoint(ap.oa, ap.ringR, orb), depth = depthOf(p.y);
      const sa = Math.atan2(p.y - 50, p.x - 50) * 180 / Math.PI;
      Object.assign(ap, { a: sa, x: p.x, y: p.y, depth, scale: scaleOf(depth) });
    });
    // 外環：每個平台排在它主力 Agent 的方向附近，其餘（工具、沒主力的平台）補進空隙
    // 方塊環半徑 45.4（不是 GEO.r2 的 44）：方塊半邊 5.25＋Agent 半徑 3.9＋間隙 1＝10.15，44−33.35 只剩 10.65，
    // 方塊角斜對著 Agent 時邊距只剩 3.6%，Agent 被壓到 5.2%；外推 1.4% 後邊距回到 4.9% 以上（d ≥ 7.8）。
    // 方塊格已錯半格，方塊不在正對角方向，最外只到 97.2%（22.5° 格），不出舞台。
    const BOX_R = 45.4;
    // 俯角（tiltK）也壓方塊環：跟軌道面同一組傾角，方塊才不會在改俯角後錯位。tiltK＝1 時跟舊的 projectY 一樣。
    const projY = y => 50 + (y - 50) * TILT * tiltK;
    const slots = Math.max(outer.length, 8), step = 360 / slots;
    const box = Math.min(GEO.box, (2 * BOX_R * Math.sin(Math.PI / slots) - GEO.gap) / Math.SQRT2);
    // 方塊格從半格起算（-90°＋半步）：Agent 格從 -90° 起算、步長 360/n，兩格對齊時方塊會正好落在某顆 Agent 的正外側，
    // 方塊角（半對角線 7.4%）離 Agent 只剩 2–3%，收縮迴圈把那顆壓到 3–6%；錯半格後最近的 Agent 也隔 20° 以上，邊距回到 7% 以上。
    const slot0 = -90 + step / 2;
    // 方塊放哪格：不只看離主人最近——要看那格離所有 Agent 有多遠（方塊角離 Agent 近，收縮迴圈會把 Agent 壓小）。
    // 用 rot=0 的畫面位置算邊距（角度差與 rot 無關，同一快照每次排位相同，轉動時方塊不跳格）。
    // placeBoxes：按給定的 Agent 位置（rot=0）排方塊；手機版跑兩次——第一次給貪心排位當方塊輸入，
    // 貪心後按新位置再排一次（主人方向跟著走，assign 線不橫穿星圖）。橫向版面只跑一次，行為不變。
    const placeBoxes = agents0 => {
      const angleOf = {};
      agents.forEach(ap => { angleOf[ap.n.id] = ap.a; });
      const owner = {};
      snap.links.forEach(l => { if (l.kind === 'assign' && angleOf[l.from] != null && owner[l.to] == null) owner[l.to] = angleOf[l.from]; });
      const placedB = [], freeB = [];
      outer.forEach(n => (owner[n.id] != null ? placedB : freeB).push(n));
      const taken = new Set();
      const boxAt = sa => { const p = at(sa, BOX_R, 2); return { x: p.x, y: projY(p.y) }; };
      const edgeToAgents = bp => {
        let mn = Infinity;
        for (const a of agents0) {
          const e = Math.hypot(Math.max(Math.abs(a.x - bp.x) - box / 2, 0), Math.max(Math.abs(a.y - bp.y) - box / 2, 0));
          if (e < mn) mn = e;
        }
        return mn;
      };
      const near = a => {
        const target0 = a - rot;
        let best = -1, bestEdge = -1, bestDd = 1e9;
        for (let s = 0; s < slots; s++) {
          if (taken.has(s)) continue;
          const sa0 = slot0 + step * s;
          const dd = Math.abs(((target0 - sa0 + 540) % 360) - 180);
          if (dd > 67.5) continue; // 離主人太遠不考慮（1.5 格內）
          const e = edgeToAgents(boxAt(sa0));
          if (e > bestEdge + 1e-9 || (Math.abs(e - bestEdge) <= 1e-9 && dd < bestDd)) { best = s; bestEdge = e; bestDd = dd; }
        }
        if (best < 0) { // 附近格子都被佔了：退回最近的空格
          for (let s = 0; s < slots; s++) {
            if (taken.has(s)) continue;
            const dd = Math.abs(((target0 - (slot0 + step * s) + 540) % 360) - 180);
            if (dd < bestDd) { bestDd = dd; best = s; }
          }
        }
        taken.add(best);
        return slot0 + step * best + rot;
      };
      const out = [];
      const put = (n, a) => { const p = at(a, BOX_R, 2); out.push({ n, a, x: p.x, y: projY(p.y), d: box }); };
      placedB.forEach(n => put(n, near(owner[n.id])));
      freeB.forEach(n => put(n, near(90 + 30 * freeB.indexOf(n) + rot)));
      return out;
    };
    const agents0 = agents.map(ap => orbitPoint(ap.oa - rot, ap.ringR, ap.set[ap.orbit]));
    let boxes = placeBoxes(agents0);
    // 手機直立原子（看板 #311 修復）：貪心重排 Agent——軌道面不變，只換面角與半徑；位置重算後方塊再排一次。
    if (portrait) {
      const place = greedyPortrait(snap, tasks, gap, tiltK, agents, boxes, maxComm);
      agents.forEach(ap => { const g = place.get(ap.n.id); if (g) { ap.oa = g.oa; ap.ringR = g.ringR; } });
      agents.forEach(ap => {
        const orb = ap.set[ap.orbit];
        const p = orbitPoint(ap.oa, ap.ringR, orb), depth = depthOf(p.y);
        const sa = Math.atan2(p.y - 50, p.x - 50) * 180 / Math.PI;
        Object.assign(ap, { a: sa, x: p.x, y: p.y, depth, scale: scaleOf(depth) });
      });
      const agents0b = agents.map(ap => orbitPoint(ap.oa - rot, ap.ringR, ap.set[ap.orbit]));
      boxes = placeBoxes(agents0b);
    }
    // 每顆節點的直徑＝大小檔 × 遠近縮放，再按它自己最緊的一對關係縮（只縮擠到的那顆，不拖累全環）。
    // 兩兩關係：中心恆星與外環方塊不會縮，上限用絕對值；Agent 之間兩顆都可縮，上限用等比值
    // （直徑 ≤ 大小檔 × 兩倍空隙／兩顆未縮直徑和），縮完仍滿足中心距 ≥ 半徑和＋間隙。
    // 間隙用 opts.gapPct（預設 1%）：掛載點按實量舞台寬換算成電腦 14px／手機 20px 後傳進來（驗收下限是
    // 電腦 12px／手機 18px，目標值多留 2px 餘量），縮完的直徑仍滿足 spacingOf() 量到的最小間隙 ≥ gapPct
    //（見 bestOrbitOffset 的量測方法）。
    // 直立舞台的距離量測是各向異性的（y×1.8 才等於實量 px；見 PORTRAIT_AR）：收縮迴圈按實量距離縮，
    // 橫向 ar=1，跟舊版一字不差。
    const ar = portrait ? PORTRAIT_AR : 1;
    const adist = (ax, ay, bx, by) => Math.hypot(ax - bx, ar * (ay - by));
    const raw = agents.map(ap => ap.tier * ap.scale);
    // 收縮迴圈：預設 1% 間隙時太陽按 36 留間隙（舊行為，兩項既有測試釘住「30 顆大球離 36 太陽至少 0.4」
    // 與「內環離 36 太陽至少 1%」）；大間隙（#311 掛載點傳進來的 14px／20px，gap > 1%）時太陽跟著縮
    // （centerD = min(36, 3 × 平均直徑)），一直按 36 留間隙會把內圈壓扁（手機 30 顆時全壓到 0.2）。
    // 大間隙的太陽 cap 單獨解固定點：g(S)＝3·mean(S)−S 單調遞減，二分到機器精度——阻尼迭代的殘差（0.02%）
    // 會讓太陽-星球間隙差 0.02px，過不了 20px 目標的量測。直徑只影響 d，不動位置。
    const dd = raw.slice();
    for (let i = 0; i < agents.length; i++) {
      for (const b of boxes) {
        const edge = Math.hypot(Math.max(Math.abs(agents[i].x - b.x) - box / 2, 0), ar * Math.max(Math.abs(agents[i].y - b.y) - box / 2, 0));
        dd[i] = Math.min(dd[i], 2 * (edge - gap));
      }
      for (let j = 0; j < agents.length; j++) {
        if (i === j) continue;
        const dist = adist(agents[i].x, agents[i].y, agents[j].x, agents[j].y);
        dd[i] = Math.min(dd[i], raw[i] * 2 * (dist - gap) / (raw[i] + raw[j]));
      }
    }
    if (gap > GEO.gap) {
      const distC = agents.map(ap => adist(ap.x, ap.y, 50, 50));
      const meanAt = S => {
        let sum = 0;
        for (let i = 0; i < agents.length; i++) sum += Math.max(0.2, Math.min(dd[i], 2 * (distC[i] - gap) - S));
        return sum / Math.max(1, agents.length);
      };
      let sunCap = GEO.cmd;
      if (agents.length && 3 * meanAt(GEO.cmd) < GEO.cmd) {
        let lo = 0, hi = GEO.cmd; // g(lo) > 0、g(hi) < 0，唯一根在中間
        for (let k = 0; k < 50; k++) { const mid = (lo + hi) / 2; if (3 * meanAt(mid) - mid > 0) lo = mid; else hi = mid; }
        sunCap = (lo + hi) / 2;
      }
      for (let i = 0; i < agents.length; i++) dd[i] = Math.min(dd[i], 2 * (distC[i] - gap) - sunCap);
    } else {
      for (let i = 0; i < agents.length; i++) {
        const distC = adist(agents[i].x, agents[i].y, 50, 50);
        dd[i] = Math.min(dd[i], 2 * (distC - gap) - GEO.cmd);
      }
    }
    agents.forEach((ap, i) => {
      const d = Math.max(dd[i], 0.2);
      // 名稱貼在朝中心的那一側：用畫面角度（a 已是畫面角），字才真的指著中心。
      // z 前後分群：遠側（上半）在中心球之下（z 2）、近側（下半）在中心球之上（z 5），前半段軌道線在兩者之間（z 4）。
      pos[ap.n.id] = { x: ap.x, y: ap.y, a: ap.a, oa: ap.oa, orbit: ap.orbit,
        otilt: ap.set[ap.orbit].tilt, orot: ap.set[ap.orbit].rot, orad: ap.ringR, ring: 1, d, depth: ap.depth,
        z: ap.depth >= 0.5 ? 5 : 2, cap: capOf(ap.a, d, inner.length > 8) };
    });
    boxes.forEach(b => {
      pos[b.n.id] = { x: b.x, y: b.y, a: b.a, ring: 2, d: box,
        cap: { k: b.y + box / 2 + 3.5 > 100 ? 'b' : 't', ox: 0, oy: 0 } };
    });
    // 手機直立原子（看板 #311 修復，值班 22:31 裁決）：舊做法「整幅星圖轉 90°」已刪——
    // 方形舞台上轉 90° 視覺上幾乎等於沒轉（獨立驗證 1 項不通過）。直立改由舞台高寬比 1.8 拉伸
    //（CSS .ag-stage.is-portrait），貪心排位已在前面把球放大；這裡不再轉任何東西。
    // 星圖要帶的記號（見 agents-constellation.css）：9 個以上 is-many、14 個以上 is-tight、兩圈 is-rings2
    // 值班總指揮 holder 置中（Hank #52，看板 #102）：holder 節點移到正中間，
    // 原中心 commander 節點移到 holder 原本的環上位置（縮到環上大小），不重疊。
    // holder 空席/不在節點清單/commander 不在：維持原版面。
    const hn = holder && nodes.find(n => n.id === holder && n.kind === 'agent');
    const cn = core[0];
    // 中心球面直徑比（看板 #289 退回第 1 項）：球面都是外框的 62%（.ag-sphere inset 19%），
    // 球面比＝外框比＝中心 d／一般 Agent 平均 d。收縮迴圈只壓 Agent、不動中心，31 顆時平均 d
    // 被壓到 8.36、比值衝到 4.31；所以中心 d 跟著實際平均走（3 × 平均 d，上限 36）：
    // 小星座維持 36 太陽，大星座中心跟著縮。只縮中心、不動 Agent——間隙只會變大，不生重疊；
    // 收縮迴圈與內環下限仍按 36 留間隙，保守不變。平均不含中心 holder 本人。
    const ringDs = inner.filter(n => !(hn && n.id === hn.id)).map(n => pos[n.id] && pos[n.id].d).filter(d => typeof d === 'number');
    const meanD = ringDs.length ? ringDs.reduce((a, b) => a + b, 0) / ringDs.length : null;
    const centerD = meanD == null ? GEO.cmd : Math.min(GEO.cmd, 3 * meanD);
    if (hn && cn && pos[hn.id] && pos[cn.id]) {
      const hp = pos[hn.id];
      pos[hn.id] = { x: 50, y: 50, a: 0, ring: 0, d: centerD, z: 3, cap: { k: 't', ox: 0, oy: 0 }, holder: true, merged: true };
      pos[cn.id] = { x: 50, y: 50, a: 0, ring: 0, d: centerD, mergedInto: hn.id };
      pos.centerHolder = hn.id;
    }
    // 沒有 holder 時總指揮自己就是中心：同樣按實際平均縮（小星座仍是 36）。
    if (!hn && cn && pos[cn.id]) pos[cn.id].d = centerD;
    // 中心恆星只有一顆（看板 #230 第 1 條）：總指揮有多個 commander 節點時，只留第一個當恆星，
    // 其餘的合併進中心圓、不另外畫圈；有 holder 時全部合併進 holder 的中心圓。
    const centerId = (hn && cn) ? hn.id : (cn ? cn.id : null);
    if (centerId) core.forEach(n => { if (n.id !== centerId && pos[n.id]) pos[n.id] = { ...pos[n.id], mergedInto: centerId }; });
    // 軌道線：只畫真的有 Agent 的軌道。手機用環的公稱半徑（nominalR）——貪心後每顆半徑都不同，
    // 按 ringR 畫會冒出 30 條橢圓；橫向 nominalR 就是 ringR，不變。
    agents.forEach(ap => {
      const o = ap.set[ap.orbit];
      const r = portrait ? ap.nominalR : ap.ringR;
      if (!orbitList.some(e => e.r === r && e.tilt === o.tilt && e.rot === o.rot))
        orbitList.push({ r, tilt: o.tilt, rot: o.rot });
    });
    // pos.ar：舞台高寬比（橫向 1、手機 1.8）——spacingOf／minGapPx 按它量實量間隙（y×ar 才等於 px）。
    pos.ar = portrait ? PORTRAIT_AR : 1;
    pos.orbits = orbitList;
    stageOf.set(pos, (inner.length > 8 ? ' is-many' : '') + (inner.length > 13 ? ' is-tight' : '') + (rings.length > 1 ? ' is-rings2' : '') + (portrait ? ' is-portrait' : ''));
    return pos;
  }
  function at(a, r, ring) { const rad = a * Math.PI / 180; return { x: 50 + r * Math.cos(rad), y: 50 + r * Math.sin(rad), a, ring }; }
  // 純計算的兩個部分掛在 layout 上，測試直接呼叫（不多佔一個全域名稱）
  layout.rings = agentRings; layout.pick = pickSpots;
  // 兩顆球＋弧的外框間隙（看板 #311 驗收 2 的量測方法，驗收會用自己的量法重測）：
  //   每顆星球連外圈用量弧當一個圈——弧畫在球裡面（r=54／60），圈就是球本身，直徑＝pos.d；
  //   間隙＝中心距 − 兩顆直徑和的一半（星圖邊長的百分比；乘舞台寬就是 px）。
  //   太陽也算一顆（ring 0）；被合併進中心圓的節點（mergedInto）不算。
  //   直立舞台的中心距是各向異性的（y×pos.ar 才等於實量 px；ar 由 layout() 寫進 pos）——
  //   橫向 ar=1，跟舊版一字不差。
  //   驗收重測：取渲染後每顆球＋弧的外框（DOM 可量），兩兩算同一條式子，取最小值；
  //   目標值抓比下限多：電腦至少 14px、手機至少 20px 的餘量（下限是 12px／18px）。
  function spacingOf(pos) {
    const ar = (pos && typeof pos.ar === 'number' && pos.ar > 0) ? pos.ar : 1;
    const cs = Object.entries(pos).filter(([id, p]) => p && typeof p.x === 'number' && typeof p.d === 'number'
      && (p.ring === 0 || p.ring === 1) && !p.mergedInto)
      .map(([id, p]) => ({ id, x: p.x, y: p.y, d: p.d }));
    let min = Infinity, pair = null;
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
      const g = Math.hypot(cs[i].x - cs[j].x, ar * (cs[i].y - cs[j].y)) - (cs[i].d + cs[j].d) / 2;
      if (g < min) { min = g; pair = [cs[i].id, cs[j].id]; }
    }
    return { minPct: min, pair };
  }
  function minGapPx(pos, stageW) { const s = spacingOf(pos); return { minPx: s.minPct / 100 * (stageW || 780), pair: s.pair }; }
  // 打開時挑重疊最少的那一刻當第一個畫面（看板 #311 驗收 11）：每 5° 試一個整體軌道角，
  // 取 spacingOf 最小間隙最大者；平手取最小的角度（全剛性對稱的版面間隙不隨角度變，取 0）。
  function bestOrbitOffset(snap, holder, tasks, opts) {
    let best = 0, bestMin = -Infinity;
    for (let deg = 0; deg < 360; deg += 5) {
      const m = spacingOf(layout(snap, holder, deg, tasks, opts)).minPct;
      if (m > bestMin + 1e-9) { bestMin = m; best = deg; }
    }
    return best;
  }

  // ---- 節點畫法（照 kind 註冊；沒註冊的用 generic） ----------------------------------------
  // 球上資訊（看板 #289，Hank #235）：簡稱＋每週剩%／每小時數＋完成數＋狀態短字，直接寫在球裡，不做徽章。
  //   中樞：剩23% ／ 24h 9件·⌀2.6（有用量時）或 ⌀2.6/h（無用量時）／ 狀態短字。
  //   公開：沒有用量／24h 總數，不假裝有——⌀2/h ／ 狀態短字。
  //   空行不畫（CSS :empty 藏），窄畫面／多節點時 CSS 先藏完成數行與狀態行，只留簡稱＋每週剩%／每小時數。
  function ring(n, mode) {
    const u = n.usage, rv = n.revive, C1 = 2 * Math.PI * 54, C2 = 2 * Math.PI * 45;
    const uPct = u ? clamp(u.leftPct, 0, 100) : 0, rPct = rv ? clamp(rv.pct, 0, 100) : 0;
    const line = 3, la = (-90 + 360 * line / 100) * Math.PI / 180;
    const w = n.work || {};
    const dph = (typeof w.donePerHour === 'number' && isFinite(w.donePerHour)) ? Math.round(w.donePerHour * 10) / 10 : null;
    const perHour = dph != null ? '⌀' + dph + '/h' : '';
    const pub = mode === 'public';
    const lineU = pub ? perHour : (u ? '剩' + u.leftPct + '%' : perHour);
    const lineC = pub ? '' : (w.done24h != null && dph != null ? num(w.done24h) + '件·⌀' + dph
      : w.done24h != null ? num(w.done24h) + '件' : perHour);
    const lineS = CAPTION[n.status] || st(n.status)[0];
    return '<svg viewBox="0 0 120 120" class="ag-ring" aria-hidden="true">' +
      '<circle cx="60" cy="60" r="54" class="ag-track"/>' +
      (u ? '<circle cx="60" cy="60" r="54" class="ag-arc u-' + (usageArcTone(u) || 'pale') + '" stroke-dasharray="' + (C1 * uPct / 100).toFixed(1) + ' ' + C1.toFixed(1) + '" transform="rotate(-90 60 60)"/>' +
        '<circle cx="' + (60 + 54 * Math.cos(la)).toFixed(1) + '" cy="' + (60 + 54 * Math.sin(la)).toFixed(1) + '" r="3.2" class="ag-tick"/>' : '') +
      '<circle cx="60" cy="60" r="45" class="ag-track thin"/>' +
      (rv ? '<circle cx="60" cy="60" r="45" class="ag-rev" stroke-dasharray="' + (C2 * rPct / 100).toFixed(1) + ' ' + C2.toFixed(1) + '" transform="rotate(-90 60 60)"/>' : '') +
      '<circle cx="60" cy="60" r="37" class="ag-core t-' + st(n.status)[1] + '"/></svg>' +
      // 球體光影（看板 #289）：徑向漸層蓋在核心圓上（亮面／暗面／高光），高光位置由 --lx／--ly 定、
      // 朝向中心恆星（html／applyPos 按節點角度算）；卡住發熱時 .is-hot 改成紅色漸層（見 CSS）。
      '<span class="ag-sphere" aria-hidden="true"></span>' +
      // 圓裡的字（簡稱、每週剩餘／每小時數、完成數、狀態短字）：圓縮小時字不跟著縮到看不見（窄畫面／多節點時只留簡稱＋第二行）
      '<span class="ag-nt" aria-hidden="true"><b>' + esc(short(n.label)) + '</b><i class="nt-u t-' + usageTone(u) + '">' + esc(lineU) + '</i><i class="nt-c t-dim">' + esc(lineC) + '</i><i class="nt-s t-' + st(n.status)[1] + '">' + esc(lineS) + '</i></span>';
  }
  // 看板 #197：公開頁節點標籤是「Muse 10」形式（中樞是 muse-10），兩種都要認成 M10；
  // 只認 muse-10 時「Muse 10」長度 >6 會被切成「Muse 1」，Muse 10-16 與中心 holder 全撞名。
  const short = label => { const m = /^muse[\s-]?(\d+)$/i.exec(label); return m ? 'M' + m[1] : label.length > 6 ? label.slice(0, 6) : label; };
  // 小衛星＝平均每小時完成數（看板 #289 決策 2）：work.donePerHour 四捨五入到整數，上限 6、下限 0；
  // 讀不到（null／undefined／非數字）時不畫，明細寫「讀不到」，不編造。0 顆也不畫。
  function satCount(n) {
    const dph = n.work ? n.work.donePerHour : null;
    return (typeof dph === 'number' && isFinite(dph)) ? clamp(Math.round(dph), 0, 6) : 0;
  }
  function sats(n) {
    const k = satCount(n);
    let h = '';
    for (let i = 0; i < k; i++) { const a = (360 / k) * i * Math.PI / 180; h += '<i style="left:' + (50 + 58 * Math.cos(a)).toFixed(1) + '%;top:' + (50 + 58 * Math.sin(a)).toFixed(1) + '%"></i>'; }
    return k ? '<span class="ag-sats" aria-hidden="true">' + h + '</span>' : '';
  }
  const RENDER = {
    commander(n, snap) {
      const c = counts(snap);
      const u = n.usage, C = 2 * Math.PI * 54;
      // 太陽外圈的細弧（看板 #311 驗收 3）：跟 Agent 球同一組細弧（從正上方順時針，淡白／黃／紅）。
      const sunring = u ? '<svg viewBox="0 0 120 120" class="ag-sunring" aria-hidden="true">' +
        '<circle cx="60" cy="60" r="54" class="ag-track"/>' +
        '<circle cx="60" cy="60" r="54" class="ag-arc u-' + (usageArcTone(u) || 'pale') + '" stroke-dasharray="' + (C * clamp(u.leftPct, 0, 100) / 100).toFixed(1) + ' ' + C.toFixed(1) + '" transform="rotate(-90 60 60)"/></svg>' : '';
      return '<span class="ag-radar" aria-hidden="true"></span><span class="ag-cmd-ring a" aria-hidden="true"></span><span class="ag-cmd-ring b" aria-hidden="true"></span>' + sunring +
        '<b class="ag-cmd-t">' + esc(n.label) + '</b><span class="ag-cmd-s">' + c.working + ' 工作・' + c.waiting + ' 等待・' + c.stuck + ' 卡住</span>' +
        (n.usage ? '<span class="ag-cmd-u t-' + usageTone(n.usage) + '">剩 ' + n.usage.leftPct + '%</span>' : '');
    },
    agent(n, snap, mode) { return '<span class="ag-ping t-' + st(n.status)[1] + (n.status === 'working' ? ' on' : '') + '" aria-hidden="true"></span>' + sats(n) + (isRinged(n) ? '<span class="ag-ringed" aria-hidden="true"></span>' : '') + ring(n, mode); },
    platform(n, snap, mode) {
      // 公開頁沒有工作量資料：只有名稱（有數字會是「— ／24h」，不要畫出來）。
      if (mode === 'public') return '<b>' + esc(n.label) + '</b>';
      const w = n.work || {};
      return '<b>' + esc(n.label) + '</b><span class="ag-cnt">' + num(w.done24h) + '</span><span class="ag-unit">' + esc(w.unit || '') + '／24h</span>';
    },
    tool(n, snap, mode) {
      // 公開頁沒有工作量／最近一次資料：只有名稱。
      if (mode === 'public') return '<span class="ag-scan" aria-hidden="true"></span><b>' + esc(n.label) + '</b>';
      const w = n.work || {};
      return '<span class="ag-scan" aria-hidden="true"></span><b>' + esc(n.label) + '</b>' + (w.done24h != null ? '<span class="ag-cnt sm">' + big(w.done24h) + '</span>' : '<span class="ag-unit">' + esc(hhmm(w.lastAt)) + '</span>');
    },
    generic(n) { return '<b>' + esc(n.label) + '</b>'; }
  };
  const SHAPE = { commander: 'ag-cmd', agent: 'ag-agent', platform: 'ag-plat', tool: 'ag-tool' };
  // 總攬四個數字（Agent 總數在 overviewDetail 的標籤）跟公開頁同一套算法（看板 #131）：公開端點的
  // overviewOf() 照同一規則數公開節點，同步測試把兩邊放在同一份快照上對數字。改這裡要一起改那邊。
  function counts(snap) {
    const c = { working: 0, waiting: 0, stuck: 0 };
    snap.nodes.forEach(n => { if (n.kind !== 'agent') return; if (n.status === 'working') c.working++; else if (n.status === 'waiting') c.waiting++; else if (n.status === 'stuck' || n.status === 'offline') c.stuck++; });
    return c;
  }
  const aria = n => n.label + '，' + st(n.status)[0] + (isHot(n) ? '，紅色發熱' : '') + (n.usage ? '，每週剩 ' + n.usage.leftPct + '%' : '') + (extraOf(n.usage) ? '，' + extraLine(extraOf(n.usage)) : '') + (n.work && n.work.done24h != null ? '，24 小時 ' + n.work.done24h + ' ' + (n.work.unit || '') : '') + (n.work && n.work.donePerHour != null ? '，平均每小時 ' + n.work.donePerHour + ' 件' : '') + '，點看詳情';

  // ---- 連線：SVG 線＋可點的標籤 --------------------------------------------------------------------
  // 流速：每小時 0 次不流動；越多越快（1 次約 4 秒一圈，60 次約 0.7 秒）
  const flowDur = ph => (ph > 0 ? clamp(4 / (1 + Math.log2(1 + ph)), 0.5, 4).toFixed(2) + 's' : null);
  function linkSvg(snap, pos) {
    return snap.links.map((l, i) => {
      const a = pos[l.from], b = pos[l.to];
      if (!a || !b) return '';
      const tone = (LINK[l.kind] || ['', 'dim'])[1], dur = flowDur(l.perHour || 0);
      // 光點（看板 #311）：金光點沿派工線往外（總指揮→Muse）、藍光點沿回報線往內（Muse→總指揮），
      // 速度跟光條流速同一公式（flowDur）。沒有每小時次數的線不畫光點（頻率讀不到，不編造）。
      const dot = (l.kind === 'dispatch' || l.kind === 'report') && dur
        ? '<circle r="1.1" class="ag-fdot ' + (l.kind === 'dispatch' ? 'out' : 'in') + '"><animateMotion dur="' + dur + '" repeatCount="indefinite" path="M ' + a.x.toFixed(2) + ' ' + a.y.toFixed(2) + ' L ' + b.x.toFixed(2) + ' ' + b.y.toFixed(2) + '"/></circle>' : '';
      return '<g class="ag-link k-' + esc(l.kind) + ' t-' + tone + '" data-link="' + i + '">' +
        '<line x1="' + a.x.toFixed(2) + '" y1="' + a.y.toFixed(2) + '" x2="' + b.x.toFixed(2) + '" y2="' + b.y.toFixed(2) + '" class="ag-ln' + (dur ? ' flow' : '') + '"' + (dur ? ' style="animation-duration:' + dur + '"' : '') + '/>' +
        '<line x1="' + a.x.toFixed(2) + '" y1="' + a.y.toFixed(2) + '" x2="' + b.x.toFixed(2) + '" y2="' + b.y.toFixed(2) + '" class="ag-hit" data-ag="link" data-v="' + i + '"/>' + dot + '</g>';
    }).join('');
  }
  // 搭檔虛線弧（看板 #311 預設值 4）：同一張進行中卡的 coder＋reviewer，兩顆星球之間一條虛線弧。
  // 中樞頁才畫；公開頁不畫（照 target-desktop-no-pairs.jpg，公開摘要也不洩工作流資訊）。
  // 弧是兩點之間往一側彎 6% 的二次貝茲曲線（彎的方向固定，兩處同一條）。
  function pairArcs(snap, tasks) {
    const open = openTasks(tasks);
    if (!open) return [];
    const ids = new Set((snap.nodes || []).filter(n => n.kind === 'agent').map(n => n.id));
    const out = [];
    for (const t of open) {
      if (t.coder && t.reviewer && t.coder !== t.reviewer && ids.has(t.coder) && ids.has(t.reviewer))
        out.push({ from: t.coder, to: t.reviewer, task: t.id });
    }
    return out;
  }
  function pairSvg(snap, pos, tasks, mode) {
    if (mode === 'public') return '';
    const arcs = pairArcs(snap, tasks);
    if (!arcs.length) return '';
    const paths = arcs.map(p => {
      const a = pos[p.from], b = pos[p.to];
      if (!a || !b) return '';
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, dx = b.x - a.x, dy = b.y - a.y, m = Math.hypot(dx, dy) || 1;
      const cx = mx - dy / m * 6, cy = my + dx / m * 6;
      return '<path class="ag-pair" d="M ' + a.x.toFixed(2) + ' ' + a.y.toFixed(2) + ' Q ' + cx.toFixed(2) + ' ' + cy.toFixed(2) + ' ' + b.x.toFixed(2) + ' ' + b.y.toFixed(2) + '" data-task="' + esc(p.task) + '"/>';
    }).join('');
    return paths ? '<svg class="ag-pairs" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">' + paths + '</svg>' : '';
  }
  function linkChips(snap, pos) {
    return snap.links.map((l, i) => {
      if (l.kind !== 'dispatch' && l.kind !== 'assign' && l.kind !== 'standby') return '';
      const a = pos[l.from], b = pos[l.to];
      if (!a || !b) return '';
      const f = l.kind === 'dispatch' ? 0.45 : 0.5, x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f;
      const text = l.kind === 'dispatch' ? (l.perHour ? l.perHour + '/時' : '') : (l.label || LINK[l.kind][0]);
      if (!text) return '';
      return '<button type="button" class="ag-chip t-' + LINK[l.kind][1] + '" data-ag="link" data-v="' + i + '" data-p="' + (l.kind === 'dispatch' ? 1e6 - Math.min(l.perHour || 0, 9e5) : l.kind === 'assign' ? 1e6 + 1 : 1e6 + 2) + '" style="left:' + x.toFixed(2) + '%;top:' + y.toFixed(2) + '%" aria-label="' + esc(linkName(snap, l)) + '，點看詳情">' + esc(text) + '</button>';
    }).join('');
  }
  const byId = snap => { const m = {}; snap.nodes.forEach(n => { m[n.id] = n; }); return m; };
  const linkName = (snap, l) => { const m = byId(snap); return (m[l.from] || {}).label + ' → ' + (m[l.to] || {}).label + '：' + (LINK[l.kind] || [l.kind])[0]; };

  // ---- 詳情 ----------------------------------------------------------------------------------------
  function bar(label, pct, tone, note, shown) {
    return '<div class="ag-bar"><div class="ag-bar-h"><span>' + esc(label) + '</span><b class="t-' + tone + '">' + esc(shown != null ? shown : pct == null ? '—' : Math.round(pct) + '%') + '</b></div>' +
      '<div class="ag-bar-t"><i class="b-' + tone + '" style="width:' + clamp(pct || 0, 0, 100) + '%"></i></div>' + (note ? '<small>' + esc(note) + '</small>' : '') + '</div>';
  }
  const stat = (k, v) => '<div class="ag-stat"><span>' + esc(k) + '</span><b>' + esc(v) + '</b></div>';
  // 最近動態 feed：最多顯示 20 筆（#237 改版前 12 筆；總攬省下的高度給最近動態，見 overviewMeasure）。
  function feed(events, filter) {
    const list = events.filter(filter).slice(0, 20);
    if (!list.length) return '<p class="ag-empty">最近 24 小時沒有相關動態</p>';
    return '<ol class="ag-feed">' + list.map(e => '<li><time>' + esc(day(e.at) === day(Date.now()) ? hhmm(e.at) : day(e.at) + ' ' + hhmm(e.at)) + '</time><span class="ag-ev k-' + esc(e.kind) + '">' + esc(EVENT[e.kind] || e.kind) + '</span><span>' + esc(e.text) + '</span></li>').join('') + '</ol>';
  }
  function relations(snap, id) {
    const m = byId(snap), rows = [];
    snap.links.forEach((l, i) => {
      if (l.from !== id && l.to !== id) return;
      const other = m[l.from === id ? l.to : l.from];
      rows.push('<button type="button" class="ag-rel" data-ag="link" data-v="' + i + '"><span class="ag-dot t-' + (LINK[l.kind] || ['', 'dim'])[1] + '"></span>' + esc((LINK[l.kind] || [l.kind])[0]) + '・' + esc(other ? other.label : '') + (l.perHour ? '<em>' + l.perHour + '/時</em>' : '') + '</button>');
    });
    return rows.length ? '<div class="ag-rels">' + rows.join('') + '</div>' : '';
  }
  function nodeDetail(snap, n, tasks) {
    const s = st(n.status), u = n.usage, rv = n.revive, w = n.work, bars = [], stats = [];
    if (u) bars.push(bar('每週剩餘用量', u.leftPct, usageTone(u), [u.perHour != null ? '最近每小時用 ' + u.perHour + '%' : '', u.lowAt ? '照這速度約 ' + day(u.lowAt) + ' ' + hhmm(u.lowAt) + ' 到 3%' : ''].filter(Boolean).join('；')));
    const x = extraOf(u);
    if (x) {
      bars.push(bar('額外符元剩餘', x.out ? 0 : x.used != null ? 100 - x.used : 100, x.out ? 'bad' : 'rev',
        [x.used != null ? '已用 ' + x.used + '%' : '', x.noExpiry ? '不會過期' : '', x.on ? (u.leftPct <= 0 ? '每週用完' : '每週剩 ' + u.leftPct + '%') + '，接著用額外符元' : '', x.out ? '額外符元也用完了' : ''].filter(Boolean).join('；'),
        x.out ? '用完' : x.left == null ? '有' : big(x.left)));
    }
    if (rv) bars.push(bar('復活進度（這週過了多少）', rv.pct, 'rev', rv.at ? '重設時間 ' + day(rv.at) + ' ' + hhmm(rv.at) : ''));
    if (w) {
      if (w.done24h != null) stats.push(stat('24 小時工作量', num(w.done24h) + ' ' + (w.unit || '')));
      // 平均每小時完成（看板 #289 決策 2）：只對 Agent 節點顯示，1 位小數＋24 小時總數；讀不到寫「讀不到」，不編造。
      // 公開頁 work 只有整數 donePerHour（adapt 映射），沒有 24 小時總數時只寫每小時數。
      if (n.kind === 'agent') stats.push(stat('平均每小時完成', w.donePerHour != null ? w.donePerHour + ' 件' + (w.done24h != null ? '（過去 24 小時共 ' + num(w.done24h) + ' 件）' : '') : '讀不到'));
      if (w.active != null) stats.push(stat(n.kind === 'agent' && n.id !== 'dot' ? '待按的卡' : '進行中', num(w.active)));
      if (w.lastAt) stats.push(stat('最近一次', day(w.lastAt) + ' ' + hhmm(w.lastAt)));
    }
    // 在做哪類工作與球體大小（看板 #311）：種類由任務卡＋上架線推導（公開頁用遮蔽後的任務清單，
    // 分法跟中樞一致）；大小檔位寫明公式，公開頁的 tier 跟中樞的 done24h 是同一組分檔。
    if (n.kind === 'agent') {
      const k = workKindOf(n, tasks, snap);
      stats.push(stat('在做哪類工作', isHot(n) ? '卡住（發熱）' : (WORK_KIND_LABEL[k] || '閒著')));
      stats.push(stat('球體大小', sizeBucket(n) + '（24 小時工作量：大 ≥30 件、中 1–29 件、小 0 件）'));
    }
    // 卡住發熱（看板 #289 決策 3）：詳情明示紅色發熱＝卡住，恢復正常後這一列就沒有。
    if (isHot(n)) stats.push(stat('紅色發熱', '卡住中，恢復正常後消失'));
    // 用量用完充電中（看板 #311 驗收 4）：紫弧是這週過了多少，滿圈就重設（沿用 revive 判定）。
    if (isCharging(n)) stats.push(stat('充電中', '用量用完，紫弧是這週過了多少，滿圈就重設'));
    if (n.comm) stats.push(stat('溝通頻率', n.comm.perHour + ' 次／時（離太陽越近＝聯絡越多）'));
    (n.meta || []).forEach(r => stats.push(stat(r[0], r[1])));
    return head(n.label, (n.role||'')+(snap.holder===n.id?' 總指揮/值班':''), s[0], s[1]) + bars.join('') + (stats.length ? '<div class="ag-stats">' + stats.join('') + '</div>' : '') +
      relations(snap, n.id) + '<h4>相關動態</h4>' + feed(snap.events, e => e.node === n.id);
  }
  function linkDetail(snap, l) {
    const m = byId(snap), a = m[l.from] || {}, b = m[l.to] || {}, k = LINK[l.kind] || [l.kind, 'dim'];
    const what = { dispatch: '總指揮在 Slack 派工、核對回報；數字是最近一小時這條線上的往來（工作總站代按的卡＋送出的訊息）。', assign: '這個 Agent 是這個平台的主力，每輪上架都由它做。', standby: '主力用量到交接線時，由這個 Agent 接手（飛輪規則 v2：每週 ≤5% 而且額外用量 <1 億）。', verify: '有新上架時，核對工具讀回正式站核對價格、標題與照片雜湊。', approve: '工作總站在 Muse 的分頁裡替它按批准卡；數字是最近一小時按了幾張。', report: 'Dot 的每一批測試都開 PR，由總指揮在 Mac 跑過、看過截圖再合併。' }[l.kind] || '';
    return head(a.label + ' → ' + b.label, what, k[0], k[1]) +
      '<div class="ag-stats">' + stat('種類', k[0]) + (l.perHour != null ? stat('最近一小時', l.perHour + ' 次') : '') + (l.label ? stat('標記', l.label) : '') + '</div>' +
      '<div class="ag-rels"><button type="button" class="ag-rel" data-ag="node" data-v="' + esc(a.id) + '">' + esc(a.label) + '</button><button type="button" class="ag-rel" data-ag="node" data-v="' + esc(b.id) + '">' + esc(b.label) + '</button></div>' +
      '<h4>相關動態</h4>' + feed(snap.events, e => e.node === a.id || e.node === b.id);
  }
  function flywheelDetail(snap) {
    const m = byId(snap), rows = snap.nodes.filter(n => n.kind === 'platform').map(p => {
      const main = snap.links.find(l => l.to === p.id && l.kind === 'assign'), back = snap.links.find(l => l.to === p.id && l.kind === 'standby');
      const a = main && m[main.from], b = back && m[back.from];
      return '<div class="ag-fly"><b>' + esc(p.label) + '</b><span>' + esc(a ? a.label : '—') + (a && a.usage ? '（' + a.usage.leftPct + '%' + (a.usage.extraLeft ? '＋' + big(a.usage.extraLeft) : '') + '）' : '') + '</span><i>⟳</i><span>' + esc(b ? b.label + (back.label && /準備/.test(back.label) ? '（準備中）' : '') : '沒有備用') + '</span></div>';
    });
    return head('飛輪：主力與備用輪替', '每個平台一個主力、一個備用。主力每週用量到 5% 而且額外用量剩不到 1 億時，備用進場接手；沒有備用的平台改成省用量跳輪。', '規則 v2', 'gold') + rows.join('');
  }
  // 誰還能接工作：每個有用量的 Agent 一列，每週剩多少、額外符元剩多少（沒有就寫「沒有」）；點一列看那個 Agent。
  // 還沒讀到用量的 Muse（入職中、分頁還沒開過）也有一列，寫「還沒讀到用量」，這張表才是每個 Muse 都在（12/15）
  // #237：表體固定高度內部捲動（.ag-uses max-height＋overflow-y:auto），表頭 h4 sticky 不被捲走。
  function usageTable(agents) {
    const rows = agents.filter(n => n.usage || n.group === 'Muse').map(n => {
      const u = n.usage, x = extraOf(u);
      return '<button type="button" class="ag-use" data-ag="node" data-v="' + esc(n.id) + '"><b>' + esc(n.label) + '</b>' + (u ? '<span class="t-' + usageTone(u) + '">每週 ' + u.leftPct + '%</span>' +
        '<span class="' + (x ? (x.out ? 't-bad' : 't-rev') : 't-dim') + '">' + (x ? esc(extraLine(x).replace('額外符元 ', '額外 ')) + (x.on ? '・正在用' : '') : '額外 沒有') + '</span>'
        : '<span class="t-dim">每週 —</span><span class="t-dim">還沒讀到用量</span>') + '</button>';
    });
    return rows.length ? '<div class="ag-uses"><h4 class="ag-uses-h">用量：誰還能接工作</h4>' + rows.join('') + '</div>' : '';
  }
  // 總覽「最近動態」（Hank #240 補做）：不再是快照事件 feed，改成每筆未結案任務的完整狀況簡述
  // （重用 taskRowHtml／taskSummary：狀態・寫／驗是誰・最新進展或卡點・下一步等誰；沒有的欄位不編）。
  // 按最近動態時間排序（lastEventAt desc；沒有事件的任務排後面，仍顯示「還沒有事件」），上限 20 筆
  // （與舊事件 feed 上限一致）。沒有任務資料（未登入等）時回 null，呼叫端沿用舊事件 feed；
  // 有資料但無未結案任務時顯示任務流同一句空狀態。節點／連線詳情的相關動態仍用 feed()，不動。
  function overviewFeedHtml(tasks, now, mode, holder) {
    const items = taskItems(tasks);
    if (!items) return null;
    const open = items.filter(isOpenTask);
    if (!open.length) return '<p class="ag-empty">目前沒有未結案任務</p>';
    const at = t => { const evs = Array.isArray(t.events) ? t.events : [];
      return evs.length ? (t.lastEventAt || evs[evs.length - 1].at || t.updatedAt || 0) : 0; };
    const sorted = [...open].sort((a, b) => at(b) - at(a));
    return '<div class="ag-ofeed">' + sorted.slice(0, 20).map(t => taskRowHtml(t, now, mode, holder)).join('') + '</div>';
  }
  function overviewDetail(snap, holder, mode, tasks) {
    const c = counts(snap), agents = snap.nodes.filter(n => n.kind === 'agent'), plats = snap.nodes.filter(n => n.kind === 'platform');
    const listed = plats.reduce((s, p) => s + ((p.work && p.work.done24h) || 0), 0);
    // 值班 holder 跟公開頁同一個（#131）：holder 在節點清單裡才寫代號，空席/不在清單寫「空席」，
    // 跟星圖合併圓的判定一致（layout）。24 小時上架與用量表只在中樞，公開頁不帶（私密）：公開模式
    // 不列 24 小時上架（公開資料沒有這個數，寫 0 件是假數字），說明只寫公開頁上真的畫得出來的東西。
    const hn = holder && agents.find(n => n.id === holder);
    const pub = mode === 'public';
    const sub = pub ? '點任何節點、連線或「⟳ 飛輪」看詳情。光束越亮越粗＝聯絡越頻繁，小衛星＝平均每小時完成數，紅色發熱＝卡住。'
      : '點任何節點、連線或「⟳ 飛輪」看詳情。細弧＝每週剩餘用量，紫弧＝這週過了多少（充電中），光束越亮越粗＝聯絡越頻繁，小衛星＝平均每小時完成數，紅色發熱＝卡住，Muse 旁的「＋億」＝額外符元剩餘（實心＝每週用完、正在用；每個 Muse 的用量也列在下面的用量表）。';
    // #237：總覽說明不常駐佔位，改成右上角浮窗（hover/focus 顯示、click 釘住）；標籤併進標題列省一行，
    // 省下的高度給最近動態（見 overviewMeasure）。
    const ofeed = overviewFeedHtml(tasks, Date.now(), mode, holder);
    return head('總覽', '', agents.length + ' 個 Agent', 'ok', { id: 'ag-tip-overview', text: sub }, true) +
      '<div class="ag-stats">' + stat('工作中', c.working) + stat('等批准', c.waiting) + stat('卡住／離線', c.stuck) + stat('值班', hn ? hn.label + ' 總指揮/值班' : '空席') + (pub ? '' : stat('24 小時上架', num(listed) + ' 件')) + '</div>' +
      (pub ? '' : usageTable(agents)) + '<h4>最近動態</h4>' + (ofeed == null ? feed(snap.events, () => true) : ofeed);
  }
  // 右上角電量鈕（看板 #199＋#224 手機電量樣式）：電池外框＋正極頭，內部填充寬度與顯示的整數%
  // 嚴格成比例（內寬 23 單位 × 整數%），旁邊整數%＋狀態字一直顯示，不只靠顏色；兩處同位置同數字，
  // 點了開明細（batteryDetail），懸停 title 先看一句摘要。讀不到就寫「讀不到」，不畫假的填充。
  // 低電量／危急用靜態邊框加強，不閃爍（#224：醒目但不嚇人、reduced-motion 也不必特別處理）。
  function batteryHtml(battery) {
    const pct = battery ? fin(battery.pct) : null, tone = batteryTone(pct), shown = batteryShown(pct);
    const tip = pct == null ? '總電量讀不到（用量資料還沒讀到）'
      : '總電量 ' + shown + '%（' + batteryLabel(pct) + '）：全體 muse 當週額度＋額外 token 換算，點看明細';
    return '<button type="button" class="ag-batt t-' + tone + '" data-ag="battery" title="' + esc(tip) + '"' +
      ' aria-label="' + esc(tip) + '">' +
      '<svg class="ag-batt-ic" viewBox="0 0 34 18" aria-hidden="true">' +
      '<rect x="1" y="2" width="28" height="14" rx="3.5" class="ag-batt-shell"/>' +
      (pct == null ? '' : '<rect x="3.5" y="4.5" width="' + (23 * shown / 100).toFixed(2) + '" height="9" rx="1.8" class="ag-batt-fill b-' + tone + '" data-pct="' + shown + '"/>') +
      '<rect x="30.5" y="6" width="2.8" height="6" rx="1.2" class="ag-batt-cap"/></svg>' +
      '<b>' + (pct == null ? '讀不到' : shown + '%') + '</b>' +
      (pct == null ? '' : '<em>' + batteryLabel(pct) + '</em>') + '</button>';
  }
  const BATTERY_FORMULA = '換算方式：電量% ＝ 100 × Σ（當週剩% × 當週額度等值 ＋ 額外剩餘 token）÷ Σ（當週額度等值 ＋ 額外池大小）。' +
    '額外池大小由剩餘量與已用%推回（剩餘 ÷（1 − 已用%））；當週額度等值不寫死，取全體 muse 額外池大小的中位數，' +
    '新增/移除 muse、額度重置、池大小改變都會自動重算。沒有任何額外池資料時，電量就是當週剩餘%的平均。' +
    '讀不到用量的 muse 不計入（下面有計數），額外剩多少讀不到的 muse 額外部分不計入，不編造數字。';
  function batteryDetail(snap, battery, mode, history) {
    const pub = mode === 'public';
    const pct = battery ? fin(battery.pct) : null, tone = batteryTone(pct), shown = batteryShown(pct);
    const stats = [stat('總電量', pct == null ? '讀不到' : shown + '%（' + batteryLabel(pct) + '）'),
      stat('計入的 muse', (battery ? battery.counted : 0) + ' / ' + (battery ? battery.muses : 0) + ' 位')];
    if (battery && battery.missing) stats.push(stat('用量讀不到', battery.missing + ' 位（不計入）'));
    if (battery && battery.extraMissing) stats.push(stat('額外讀不到', battery.extraMissing + ' 位（額外不計入）'));
    if (!pub && battery && battery.counted) {
      stats.push(stat('當週剩餘平均', battery.weeklyAvgPct + '%'));
      stats.push(stat('額外剩餘合計', big(battery.extraLeftTotal) + ' token'));
      stats.push(stat('額外池大小合計', big(battery.extraCapTotal) + ' token'));
      stats.push(stat('當週額度等值', battery.weeklyUnit == null ? '無額外池資料，以當週%平均計' : big(battery.weeklyUnit) + ' token（額外池中位數）'));
    }
    // 預估／重置／趨勢（#224 多做清單、#229 趨勢）：算得出來才顯示數字，算不出來誠實標資料不足，不編造。
    // 公開頁節點沒有 usage（個別速率與重置時間不外洩），預估與重置只在中樞明細；趨勢是後端記的彙總
    // 序列（battery.history：公開端點給的；中樞是 /data 附帶的 batteryHistory），兩處同一份、同一張圖。
    // 消耗最快只在中樞，公開只總量。
    const fc = batteryForecast(snap.nodes, battery, snap.asOf);
    if (fc.hoursLeft != null) {
      stats.push(stat('預估可用', durText(fc.hoursLeft) + '（約可用到 ' + day(snap.asOf + fc.hoursLeft * HOUR) + ' ' + hhmm(snap.asOf + fc.hoursLeft * HOUR) + '）'));
      stats.push(stat('照目前速度低於 20%', shown != null && shown <= 20 ? '已低於 20%'
        : durText(fc.hoursTo20) + '後（約 ' + day(snap.asOf + fc.hoursTo20 * HOUR) + ' ' + hhmm(snap.asOf + fc.hoursTo20 * HOUR) + '）'));
    } else {
      stats.push(stat('預估可用', pub ? '資料不足（公開頁不帶個別消耗速率，不編造）' : '資料不足（快照沒有消耗速率，不編造）'));
    }
    // 撐不撐得到重設（看板 #311 預設值 6）：#229 歷史序列近 24 小時的下降速率推算剩餘時數，
    // 對下次重置時間；歷史不足或公開頁沒有重置時間時誠實寫資料不足，不編造。
    const verdict = batteryVerdict(snap.nodes, battery, history, snap.asOf);
    stats.push(stat('撐不撐得到重設', verdict.text));
    if (fc.nextResetAt) stats.push(stat('下次重置', day(fc.nextResetAt) + ' ' + hhmm(fc.nextResetAt) + '（倒數 ' + durText((fc.nextResetAt - snap.asOf) / HOUR) + '）'));
    else if (!pub) stats.push(stat('下次重置', '資料不足（快照沒有重置時間）'));
    if (fc.lastResetAt) stats.push(stat('上次重置', day(fc.lastResetAt) + ' ' + hhmm(fc.lastResetAt)));
    if (!pub && fc.fastest) stats.push(stat('消耗最快', fc.fastest.label + '（每小時約 ' + fc.fastest.perHour + '%）'));
    stats.push(stat('資料時間', day(snap.asOf) + ' ' + hhmm(snap.asOf) + '（' + ago(snap.asOf) + '）'));
    let rows = '';
    if (!pub && battery && battery.perMuse && battery.perMuse.length) {
      rows = '<h4>各 muse 明細</h4><div class="ag-uses">' + battery.perMuse.map(r =>
        '<button type="button" class="ag-use" data-ag="node" data-v="' + esc(r.id) + '"><b>' + esc(r.label) + '</b>' +
        '<span>每週 ' + r.leftPct + '%</span>' +
        '<span>' + (r.extraState === 'known' ? '額外 ' + big(r.extraLeft) + '／池 ' + big(r.extraCap) + (r.extraUsedPct != null ? '（已用 ' + r.extraUsedPct + '%）' : '（已用%讀不到）')
          : r.extraState === 'unread' ? '額外 讀不到（不計入）' : '額外 沒有') + '</span></button>').join('') + '</div>';
    }
    const fcNote = fc.hoursLeft == null ? ''
      : '預估方法：以各 muse 每小時消耗的當週%換算總速率，剩餘等值÷速率；速率涵蓋 ' + fc.rateCount + ' / ' + fc.counted +
        ' 位，未涵蓋者假設不消耗，預估偏樂觀；實際消耗隨工作量變動，先到重置時額度會回復，預估不跨重置。';
    return head('總電量', BATTERY_FORMULA + BATTERY_LEVELS + fcNote + (pub ? '公開頁只顯示總電量與計數，不顯示個別 muse 用量。' : ''),
      pct == null ? '讀不到' : shown + '%', tone) +
      (pct == null ? '' : bar('總電量', shown, tone, tone === 'crit' ? '危急：全體 muse 的當週額度與額外 token 都快用完了'
        : tone === 'low' ? '低電量：全體 muse 的當週額度與額外 token 剩不多' : '')) +
      '<div class="ag-stats">' + stats.join('') + '</div>' + batteryTrendSection(history, snap.asOf) + rows;
  }
  // head：明細標題列。tip 有值時（目前只有總覽）說明不常駐佔位，改成右上角浮窗觸發鈕＋role=tooltip；
  // compact 時標籤併進標題列（省一行，高度讓給最近動態）。預設輸出與舊版完全相同。
  const head = (title, sub, tag, tone, tip, compact) => '<div class="ag-dh"><span class="ag-dot big t-' + tone + '"></span><h3>' + esc(title) + '</h3>' +
    (compact ? '<span class="ag-tag t-' + tone + '">' + esc(tag) + '</span>' : '') +
    (tip ? '<button type="button" class="ag-info" aria-expanded="false" aria-controls="' + esc(tip.id) + '" aria-describedby="' + esc(tip.id) + '">說明</button>' : '') + '</div>' +
    (tip ? '<div class="ag-tip" id="' + esc(tip.id) + '" role="tooltip" hidden>' + esc(tip.text) + '</div>'
      : (sub ? '<p class="ag-sub">' + esc(sub) + '</p>' : '')) +
    (compact ? '' : '<span class="ag-tag t-' + tone + '">' + esc(tag) + '</span>');

  // ---- 看板任務卡（看板 #23）：小卡貼持有者節點旁，任務流清單在星系下方 ------------------------------
  // 資料跟著 /data 的 agents 份一起來（後端附帶，管理者才讀得到 /data）；沒有任務資料就只顯示登入提示，
  // 不另外打 /tasks、不新增輪詢。標題與事件一律 esc() 當文字。
  const TASK_LABEL = { open: '待接', claimed: '已接手', coding: '寫程式中', reviewing: '等合併', verifying: '驗證中',
    awaiting_acceptance: '等驗收', accepted: '已結案', blocked: '卡住', cancelled: '已取消' };
  const TASK_STEPS = ['open', 'claimed', 'coding', 'reviewing', 'verifying', 'awaiting_acceptance', 'accepted'];
  const taskItems = data => (!data ? null : Array.isArray(data) ? data : data.visible && !data.error ? (data.items || []) : null);
  const taskError = data => !!(data && !Array.isArray(data) && data.visible && data.error);
  const isOpenTask = t => t && !['accepted', 'cancelled'].includes(t.status);
  function taskHolder(t, status) {
    const s = status || t.status;
    if (s === 'open') return t.assigned || 'commander';
    if (s === 'coding') return t.coder || 'dot';
    if (s === 'awaiting_acceptance' || s === 'accepted' || s === 'cancelled') return 'commander';
    return t.claimedBy || t.assigned || 'commander';
  }
  function taskTone(t, now) {
    const at = t.lastEventAt || t.updatedAt || now;
    if (t.status === 'awaiting_acceptance') return 'awaiting';
    if (t.status === 'blocked') return 'blocked';
    if (t.status === 'open' && now - at > 30 * 60000) return 'amber';
    if (['reviewing', 'verifying'].includes(t.status) && now - at > HOUR) return 'amber';
    return t.status;
  }
  // ---- 任務狀況簡述（Hank #240）---------------------------------------------------------------
  // 下一步等誰：照後端 present() 的 waitingFor 規則（aihankapps-hub-tasks.js），只用 compact 任務
  // 已有的欄位推導。compact 任務沒有 blockedBy／prUrls／mergeSha：卡住任務的等誰、PR／合併資訊
  // 沒有欄位可推就不寫、不編（最新留言提到 PR 時，留言原文裡自然帶著）。
  function taskWaiting(t, holder) {
    if (!t || ['accepted', 'cancelled'].includes(t.status)) return null;
    const coder = t.coder && t.coder !== 'dot' ? t.coder : null;
    if (t.status === 'open') return coder || 'muse';
    if (t.status === 'awaiting_acceptance') return holder || 'commander';
    if (t.status === 'coding') return t.coder || null;
    if (t.status === 'reviewing') return holder || 'commander';
    if (t.status === 'verifying') return (t.reviewer && t.reviewer !== coder) ? t.reviewer : coder || t.claimedBy || null;
    if (t.status === 'claimed') return coder || t.claimedBy || null;
    if (t.status === 'blocked') return null; // blockedBy 不在 compact 任務裡
    return t.claimedBy || null;
  }
  // 公開頁只出公開身分（後端 PUBLIC_IDENTITY 同一規則）：commander／dot／muse-N；其他一律省略，不出遮蔽字。
  const PUBLIC_WHO = /^(?:commander|dot|muse-[1-9]\d?)$/;
  // 每筆任務的全部動態狀況簡述（純文字，呼叫端 esc）：狀態・寫／驗是誰・最新進展（最新事件：誰＋轉態＋留言首行 120 字）
  // ・下一步等誰；沒有的欄位就不出現對應句子。公開模式：不含留言原文（遮蔽後是亂碼字），只寫最新事件時間。
  function taskSummary(t, now, mode, holder) {
    if (!t) return '';
    const pub = mode === 'public';
    const who = id => (id == null ? null : pub ? (PUBLIC_WHO.test(id) ? holderShort(id) : null) : holderShort(id));
    const parts = [TASK_LABEL[t.status] || t.status];
    // 公開版簡述只留狀態類泛稱與時間（看板 #289 退回第 3 項）：不顯示寫／驗／指定／下一步等誰。
    // 中樞版照常完整（狀態・寫／驗・指定・最新進展・下一步等誰）。
    if (!pub) {
      const w = who(t.coder), v = who(t.reviewer);
      if (w) parts.push('寫：' + w);
      if (v) parts.push('驗：' + v);
      if (!t.coder && t.assigned) { const a = who(t.assigned); if (a) parts.push('指定：' + a); }
    }
    const evs = Array.isArray(t.events) ? t.events : [];
    const last = evs.length ? evs[evs.length - 1] : null;
    if (pub) {
      if (last && last.at) parts.push('最新：' + day(last.at) + ' ' + hhmm(last.at) + ' 有進展');
      else parts.push('還沒有事件');
    } else if (last) {
      const bits = [];
      if (last.actor) bits.push(holderName(last.actor));
      if (last.from || last.to) bits.push((last.from ? (TASK_LABEL[last.from] || last.from) + '→' : '') + (TASK_LABEL[last.to] || last.to || ''));
      if (last.note) bits.push(String(last.note).split('\n')[0].slice(0, 120));
      parts.push('最新：' + bits.join(' '));
    } else parts.push('還沒有事件');
    if (!pub) {
      const wait = taskWaiting(t, holder), wn = wait ? who(wait) : null;
      if (wn) parts.push('下一步等 ' + wn);
    }
    return parts.join('・');
  }
  function groupTaskCards(items) {
    const groups = {};
    (items || []).filter(isOpenTask).forEach(t => {
      const h = taskHolder(t);
      (groups[h] || (groups[h] = { shown: [], more: 0, all: [] })).all.push(t);
    });
    Object.values(groups).forEach(g => { g.shown = g.all.slice(0, 3); g.more = Math.max(0, g.all.length - 3); });
    return groups;
  }
  function sortTaskFlow(items, now) {
    const rank = t => (!isOpenTask(t) ? 3 : t.status === 'awaiting_acceptance' ? 0 : taskTone(t, now) === 'amber' ? 1 : 2);
    return [...(items || [])].sort((a, b) => rank(a) - rank(b) || (b.lastEventAt || b.updatedAt || 0) - (a.lastEventAt || a.updatedAt || 0));
  }
  // 最近 60 分鐘的任務事件依時間序重播：每一步小卡從上一個持有者飛到新持有者（只有派工從總指揮出發）。
  function replaySteps(items, now) {
    const steps = [];
    (items || []).forEach(t => (t.events || []).forEach(e => {
      if (e.at && e.from !== e.to && now - e.at <= HOUR && e.at <= now) steps.push({ id: t.id, at: e.at, from: e.from, to: e.to,
        fromHolder: e.from ? taskHolder(t, e.from) : 'commander', holder: taskHolder(t, e.to) });
    }));
    return steps.sort((a, b) => a.at - b.at);
  }
  // 小卡排位（12/15 第二次驗收）：純函式，輸入舞台寬（px，正方形）、節點幾何（中心/半徑/名稱框，px）、
  // 任務與每張小卡實際寬高，輸出每張小卡中心（px）或 +N。規則：
  // 貼著持有者圓圈外緣（間距固定 5px）、離持有者比離任何其他節點都近、不蓋任何節點圓或名稱框、
  // 小卡之間不重疊（連可點範圍算）；找不到位置就少顯示、算進 +N，不排到別的節點旁邊。
  // 每節點上限：舞台 ≤520px 最多 2 張，較寬 3 張（其餘 +N）。
  const CARD_GAP = 5;
  // obstacles：連線標籤（.ag-chip）與飛輪標籤（.ag-flychip）的實際框（px）。小卡不可以疊在標籤上；
  // 總指揮周圍一圈都是「N/時」真的避不開時小卡優先，被蓋到的標籤索引放進回傳的 hiddenObstacles，
  // 前端把那個標籤收起來（display:none），不要兩個疊著畫。
  // +N 不另外找位置：併進持有者最後一張顯示的小卡當尾巴（「#25 +2」，sizeOf(t, more) 給含尾巴寬度），
  // 一張都放不下時在持有者自己圓環外緣放小數字徽章（badge）。每張未結案卡不是顯示、就是算進看得到的 +N。
  // 可點範圍至少 44×44（CSS ::after 置中撐開），排位用含撐開部分的框互不相交；名稱間距至少 6px，
  // 3px 光圈算在卡框內（所以卡邊離名稱框留 9px）。
  // H：舞台高（直立舞台 H = 寬 × PORTRAIT_AR，預設＝寬，舊呼叫不用改）。節點 y 與名稱框都按實量 px 進來
  //（placeCards 在直立舞台上把 stageNodes 的方形單位 y 換算成實量 px 再傳）；縱向邊界按 H 算，橫向按 W。
  function placeTaskCards(items, nodes, W, sizeOf, obstacles, H) {
    const HH = (typeof H === 'number' && H > 0) ? H : W;
    const obs = obstacles || [];
    const byNode = {}; nodes.forEach(n => { byNode[n.id] = n; });
    const holderOf = t => (byNode[taskHolder(t)] ? taskHolder(t) : 'commander');
    const groups = {};
    (items || []).filter(isOpenTask).forEach(t => { const h = holderOf(t); (groups[h] || (groups[h] = [])).push(t); });
    Object.values(groups).forEach(list => list.sort((a, b) =>
      (b.status === 'awaiting_acceptance') - (a.status === 'awaiting_acceptance') || a.id - b.id));
    const limit = W <= 520 ? 2 : 3, placed = [], out = [], hiddenObstacles = new Set();
    const rectHit = (a, b, ex, ey) => a.l < b.r + ex && b.l < a.r + ex && a.t < b.b + ey && b.t < a.b + ey;
    const clickRect = (x, y, w, h) => { const cw = Math.max(w, 44), ch = Math.max(h, 44);
      return { l: x - cw / 2, r: x + cw / 2, t: y - ch / 2, b: y + ch / 2 }; };
    const edgeGap = (rect, n) => Math.hypot(Math.max(rect.l, Math.min(n.x, rect.r)) - n.x,
      Math.max(rect.t, Math.min(n.y, rect.b)) - n.y) - n.r;
    // 候選沿持有者圓外緣每 2.5 度試；離持有者用圓邊到圓邊比（總指揮圓大、用圓心比吃虧，第四次驗收第 2 點）。
    // 障礙標籤：卡框或可點範圍蓋到就收起標籤（hiddenObstacles）；keep 的（飛輪）不收，排位必須避開可點範圍。
    function tryPlace(holder, w, h, gap, maxExtra, badge) {
      let best = null;
      for (let k = 0; k < 144; k++) for (let extra = 0; extra <= (maxExtra == null ? 18 : maxExtra); extra += 6) {
        const a = k * Math.PI / 72, dx = Math.cos(a), dy = Math.sin(a);
        const d = holder.r + (gap == null ? CARD_GAP : gap) + Math.abs(dx) * w / 2 + Math.abs(dy) * h / 2 + extra;
        const x = holder.x + dx * d, y = holder.y + dy * d;
        const rect = { l: x - w / 2, r: x + w / 2, t: y - h / 2, b: y + h / 2 };
        if (rect.l < 1 || rect.r > W - 1 || rect.t < 1 || rect.b > HH - 1) continue;
        const holderGap = edgeGap(rect, holder);
        if (holderGap > 14) continue;
        let ok = true, clearance = 60;
        for (const n of nodes) {
          const g = edgeGap(rect, n);
          if (g < (n.id === holder.id && gap === 0 ? -0.5 : 2)) { ok = false; break; }
          if (n.id !== holder.id) {
            if (holderGap >= g) { ok = false; break; } // 離持有者圓邊一定比離別的節點近
            clearance = Math.min(clearance, g);
          }
          if (n.name && rectHit(rect, n.name, 9, 9)) { ok = false; break; }
        }
        if (!ok) continue;
        const click = clickRect(x, y, w, h);
        if (placed.some(p => rectHit(click, p.click, 0, 0))) continue;
        // 可點範圍不能擋住任何節點的點擊，含持有者自己（第六次驗收 1：不超過節點圓的 8%）；
        // 徽章的可點範圍不碰任何別的圓。
        let eats = false;
        for (const n of nodes) {
          if (badge && n.id !== holder.id && edgeGap(click, n) < 0) { eats = true; break; }
          if (click.l > n.x + n.r || click.r < n.x - n.r || click.t > n.y + n.r || click.b < n.y - n.r) continue;
          let inside = 0, eaten = 0;
          for (let i = 0; i <= 20 && !eats; i++) for (let j = 0; j <= 20; j++) {
            const px = n.x - n.r + 2 * n.r * i / 20, py = n.y - n.r + 2 * n.r * j / 20;
            if (Math.hypot(px - n.x, py - n.y) > n.r) continue;
            inside++;
            if (px >= click.l && px <= click.r && py >= click.t && py <= click.b) eaten++;
          }
          if (inside && eaten / inside > 0.04) { eats = true; break; }
        }
        if (eats) continue;
        const hidden = [];
        let keepHit = false;
        obs.forEach((o, i) => {
          if (rectHit(click, o, 0, 0)) { if (o.keep) keepHit = true; else hidden.push(i); }
        });
        if (keepHit) continue;
        const ox = holder.x - W / 2, oy = holder.y - HH / 2, om = Math.hypot(ox, oy);
        const outward = om > 1 ? (dx * ox + dy * oy) / om : 1 - Math.abs(Math.abs(dx) - Math.abs(dy));
        const score = Math.min(clearance, 20) + outward * 25 - extra * 0.6 - hidden.length * 1000;
        if (!best || score > best.score) best = { x, y, rect, click, score, hidden };
      }
      return best;
    }
    // 放不下的不硬塞徽章（第五次驗收 A/B）：收進 overflow，最後在總指揮旁放一個「還有 N 張」按鈕。
    const overflow = [];
    const queues = nodes.map(holder => ({ holder, list: groups[holder.id] || [], shown: [], hidden: [] }))
      .filter(q => q.list.length)
      .sort((a, b) => (b.list.some(t => t.status === 'awaiting_acceptance')) - (a.list.some(t => t.status === 'awaiting_acceptance')));
    const add = (q, entry, spot) => { spot.hidden.forEach(i => hiddenObstacles.add(i));
      if (!entry.badge && !q.shown.includes(entry)) q.shown.push(entry);
      placed.push({ click: spot.click, rect: spot.rect, entry }); out.push(entry); };
    const drop = entry => { placed.splice(placed.findIndex(p => p.entry === entry), 1);
      out.splice(out.indexOf(entry), 1); };
    // 輪流排：每位持有者先各放一張，再放第二張……先排的人不佔光別人的位置（muse-1 被夾在中間那種）
    for (let round = 0; round < limit; round++) {
      queues.forEach(q => {
        const t = q.list[round];
        if (!t) return;
        const size = sizeOf(t, 0);
        const spot = tryPlace(q.holder, size.w, size.h) || tryPlace(q.holder, size.w, size.h, 2, 30);
        if (!spot) { q.hidden.push(t); return; }
        add(q, { id: t.id, holder: q.holder.id, x: spot.x, y: spot.y, w: size.w, h: size.h, more: 0, ids: [], task: t }, spot);
      });
    }
    queues.forEach(q => {
      q.hidden.push(...q.list.slice(limit));
      // +N 交代：先試尾巴併進最後一張（用含尾巴寬度重排）；放不下就把 +N 分開放徽章；
      // 徽章也放不下就收回一張卡、再試；一張都不剩時徽章用圓環角最後手段。+N 不可以被丟掉。
      while (q.hidden.length) {
        const more = q.hidden.length, ids = q.hidden.map(t => t.id);
        if (q.shown.length) {
          const last = q.shown[q.shown.length - 1];
          const size = sizeOf(last.task, more);
          if (size.w === last.w && size.h === last.h) { last.more = more; last.ids = ids; break; }
          drop(last);
          const spot = tryPlace(q.holder, size.w, size.h) || tryPlace(q.holder, size.w, size.h, 2, 30);
          if (spot) { last.x = spot.x; last.y = spot.y; last.w = size.w; last.h = size.h;
            last.more = more; last.ids = ids; add(q, last, spot); break; }
          // 尾巴放不下：原卡放回去，+N 分開放
          const size0 = sizeOf(last.task, 0);
          const back = tryPlace(q.holder, size0.w, size0.h) || tryPlace(q.holder, size0.w, size0.h, 2, 30);
          if (back) { last.x = back.x; last.y = back.y; last.w = size0.w; last.h = size0.h;
            last.more = 0; last.ids = []; add(q, last, back); }
          else { q.shown.splice(q.shown.indexOf(last), 1); q.hidden.unshift(last.task); continue; }
        }
        // 徽章帶第一張編號（「#23 +2」），任何寬度都看得出至少一張（第五次驗收第 2 點例外）
        const bw = more === 1 ? 34 : 54, bh = 20;
        const spot = tryPlace(q.holder, bw, bh, 0, 0, true) || tryPlace(q.holder, bw, bh, CARD_GAP, 0, true) ||
          tryPlace(q.holder, bw, bh, 2, 30, true);
        if (spot) {
          add(q, { id: ids[0], holder: q.holder.id, x: spot.x, y: spot.y,
            w: bw, h: bh, more: more - 1, ids: ids.slice(1), badge: true }, spot);
          break;
        }
        if (q.shown.length) { const last = q.shown.pop(); drop(last); q.hidden.unshift(last.task); continue; }
        overflow.push(...q.hidden.map(t => ({ task: t, holder: q.holder.id })));
        break;
      }
    });
    if (overflow.length) {
      const cmd = byNode.commander || nodes[0];
      // 總指揮等驗收被收進來時，編號優先顯示（「#23 +2」）
      const first = overflow.find(o => o.holder === 'commander' && o.task.status === 'awaiting_acceptance') || overflow[0];
      const rest = overflow.filter(o => o !== first);
      const labelId = first.holder === 'commander' && first.task.status === 'awaiting_acceptance' ? first.task.id : null;
      const w = labelId != null ? 64 : 76, h = 20;
      let spot = null;
      { // 總指揮旁找位置：含總指揮在內，任何節點被吃點擊 <=8%（量測取樣更細，門檻留一半）
        let best = null;
        for (let dist = cmd.r + 12; dist <= cmd.r + 84; dist += 6) for (let k = 0; k < 72; k++) {
          const a = k * Math.PI / 36, x = cmd.x + Math.cos(a) * dist, y = cmd.y + Math.sin(a) * dist;
          const rect = { l: x - w / 2, r: x + w / 2, t: y - h / 2, b: y + h / 2 };
          if (rect.l < 0 || rect.r > W || rect.t < 0 || rect.b > HH) continue;
          const click = clickRect(x, y, w, h);
          let ok = true, score = -dist;
          for (const n of nodes) {
            if (n.id !== cmd.id && edgeGap(rect, n) < 2) { ok = false; break; }
            if (n.name && rectHit(rect, n.name, 6, 6)) { ok = false; break; }
            if (click.l > n.x + n.r || click.r < n.x - n.r || click.t > n.y + n.r || click.b < n.y - n.r) continue;
            let inside = 0, eaten = 0;
            for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) {
              const px = n.x - n.r + 2 * n.r * i / 20, py = n.y - n.r + 2 * n.r * j / 20;
              if (Math.hypot(px - n.x, py - n.y) > n.r) continue;
              inside++; if (px >= click.l && px <= click.r && py >= click.t && py <= click.b) eaten++;
            }
            if (inside && eaten / inside > 0.04) { ok = false; break; }
          }
          if (!ok) continue;
          if (obs.some(o => o.keep && rectHit(rect, o, 0, 0))) continue;
          obs.forEach(o => { if (rectHit(rect, o, 0, 0)) score -= 20; });
          if (placed.some(p2 => rectHit(rect, p2.rect, 0, 0) || rectHit(click, p2.click, 0, 0))) continue;
          if (!best || score > best.score) best = { x, y, rect, click, score, hidden: [] };
        }
        spot = best;
      }
      if (!spot) spot = tryPlace(cmd, w, h, 2, 30) ||
        { x: cmd.x, y: cmd.y - cmd.r - 24, rect: { l: cmd.x - w / 2, r: cmd.x + w / 2,
          t: cmd.y - cmd.r - 24 - h / 2, b: cmd.y - cmd.r - 24 + h / 2 },
          click: clickRect(cmd.x, cmd.y - cmd.r - 24, w, h), hidden: [] };
      spot.hidden.forEach(i => hiddenObstacles.add(i));
      const entry = { id: labelId, holder: 'commander', x: spot.x, y: spot.y, w, h,
        more: labelId != null ? rest.length : overflow.length,
        ids: (labelId != null ? rest : overflow).map(o => o.task.id), overflow: true, badge: true };
      placed.push({ click: spot.click, rect: spot.rect, entry }); out.push(entry);
    }
    out.hiddenObstacles = [...hiddenObstacles];
    return out;
  }
  // 舞台幾何：節點中心/半徑照 layout() 算出來的直徑（Agent 多時圓會縮小、半徑跟著 layout）；
  // 名稱框有量到就用量到的（mount 傳入），沒量到用名稱＋狀態＋額外符元的約略大小（圓下方）。
  function stageNodes(snap, W, nameBoxes, holder, orbitDeg, tasks, opts) {
    const pos = layout(snap, holder, orbitDeg, tasks, opts);
    return snap.nodes.map(n => {
      const p = pos[n.id], x = p.x / 100 * W, y = p.y / 100 * W;
      const r = p.d / 2 / 100 * W;
      // 窄版名稱下方只有名稱一行（狀態/額外符元 CSS 收起），寬版名稱＋狀態＋額外符元
      const name = n.kind === 'commander' ? null
        : (nameBoxes && nameBoxes[n.id]) || { l: x - (n.kind === 'agent' ? 24 : 20), r: x + (n.kind === 'agent' ? 24 : 20),
            t: y + r + 4, b: y + r + 4 + (W <= 520 ? 16 : n.kind === 'agent' ? 44 : 32) };
      return { id: n.id, kind: n.kind, x, y, r, name };
    });
  }
  const holderName = id => (id === 'commander' ? '總指揮' : id === 'dot' ? 'Dot' : id || '—');
  const holderShort = id => { const m = /^muse-(\d+)$/.exec(id || ''); return m ? 'M' + m[1] : holderName(id); };
  // 任務流列不顯示開頭的【指定 …】（明細照樣完整標題），手機寬標題才看得到字
  const rowTitle = t => String(t.title || '').replace(/^【指定\s*[^】]*】\s*/, '');
  // 狀態不只靠顏色（第五次驗收 E）：等驗收「驗」金、超時「超」橘虛線、卡住「卡」紅，關動畫也分得出來
  const taskMark = (t, now) => { const tone = taskTone(t, now);
    return tone === 'awaiting' ? '驗' : tone === 'blocked' ? '卡' : tone === 'amber' ? '超' : ''; };
  const markHtml = (t, now) => { const m = taskMark(t, now);
    return m ? '<i class="ag-tmark" aria-hidden="true">' + m + '</i>' : ''; };
  function taskCardHtml(t, holder, pos, i, now) {
    const p = pos[holder] || pos.commander || { x: 50, y: 50 }, tone = taskTone(t, now);
    return '<button type="button" class="ag-tcard tone-' + esc(tone) + '" data-ag="task" data-v="' + esc(t.id) +
      '" data-holder="' + esc(holder) + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) +
      '%;--i:' + i + ';visibility:hidden" aria-label="任務 #' + esc(t.id) + ' ' +
      esc(TASK_LABEL[t.status] || t.status) + '，點看詳情"><b>#' + esc(t.id) + '</b>' + markHtml(t, now) + '<span>' + esc(TASK_LABEL[t.status] || t.status) + '</span><em class="ag-ttail" hidden></em></button>';
  }
  // 先把未結案小卡和每位持有者的 +N 都渲染出來（藏起來），mount 量到舞台寬與小卡實際大小後
  // 用 placeTaskCards 排位：顯示的定位、放不下的藏起來算進 +N。
  function taskCardsHtml(data, pos, now) {
    const items = taskItems(data);
    if (!items) return '';
    const holders = [...new Set(items.filter(isOpenTask).map(t => (pos[taskHolder(t)] ? taskHolder(t) : 'commander')))];
    return items.filter(isOpenTask).map((t, i) =>
      taskCardHtml(t, pos[taskHolder(t)] ? taskHolder(t) : 'commander', pos, i, now)).join('') +
      holders.map(h => '<button type="button" class="ag-tmore" data-ag="taskmore" data-v="' + esc(h) +
        '" data-holder="' + esc(h) + '" style="visibility:hidden" aria-label="' + esc(holderName(h)) +
        '手上的任務，點看清單"></button>').join('') +
      '<button type="button" class="ag-tmore ag-toverflow" data-ag="taskmore" data-v="overflow" data-holder="overflow" style="visibility:hidden" aria-label="星系上放不下的任務，點看清單"></button>';
  }
  // 排位在 settle() 之後（節點位置、名稱、標籤都定案才排；第四次驗收第 5 點）：
  // 名稱框只量看得到的字（arrange 收起的不算），連線/飛輪/＋N億標籤當障礙，
  // 同一個星系寬度排幾次位置都一樣（不量進場動畫中的小卡）。
  function placeCards(el, snap, tasks, holder, orbitDeg, opts) {
    const stage = el.querySelector('.ag-stage');
    if (!stage || typeof stage.getBoundingClientRect !== 'function') return [];
    const S = stage.getBoundingClientRect(), W = S.width;
    const cards = [...el.querySelectorAll('.ag-tcard')], mores = [...el.querySelectorAll('.ag-tmore')];
    if (!W) { cards.forEach(c => { c.style.visibility = ''; }); return []; }
    const rel = r => ({ l: r.left - S.left, r: r.right - S.left, t: r.top - S.top, b: r.bottom - S.top });
    const nameBoxes = {};
    el.querySelectorAll('.ag-name').forEach(e => {
      if (e.classList.contains('is-off')) return;
      const rs = [...e.querySelectorAll('b, i, em')].map(x => x.getBoundingClientRect()).filter(r => r.width > 0);
      if (rs.length) nameBoxes[e.getAttribute('data-x')] = rel({ left: Math.min(...rs.map(r => r.left)),
        right: Math.max(...rs.map(r => r.right)), top: Math.min(...rs.map(r => r.top)),
        bottom: Math.max(...rs.map(r => r.bottom)) });
    });
    // 連線/飛輪標籤是障礙：只還原上次被小卡收起來的（arrange 收起的 is-off 不動），量實際框；
    // 排位避不開的連線標籤這次收起來（hiddenObstacles），飛輪不收、排位避開它的可點範圍。
    // 「＋N億」標籤（.ag-xt）也是障礙，框外擴 6px（小卡和它至少隔 6px）。
    const chips = [...el.querySelectorAll('.ag-chip, .ag-flychip')];
    chips.forEach(c => { if (c.dataset && c.dataset.agHidden) { c.style.display = ''; delete c.dataset.agHidden; } });
    const chipEls = [], obstacles = [];
    chips.forEach(c => {
      const r = c.getBoundingClientRect();
      if (r.width) { chipEls.push(c); obstacles.push({ ...rel(r), keep: c.classList.contains('ag-flychip') }); }
    });
    el.querySelectorAll('.ag-xt').forEach(c => {
      const r = c.getBoundingClientRect();
      if (r.width) { const b = rel(r); chipEls.push(null);
        obstacles.push({ l: b.l - 6, r: b.r + 6, t: b.t - 6, b: b.b + 6, keep: true }); }
    });
    const cardById = {};
    cards.forEach(c => { c.style.display = ''; cardById[c.getAttribute('data-v')] = c; });
    const sizeCache = {};
    const sizeOf = (t, more) => {
      const key = t.id + ':' + (more || 0);
      if (sizeCache[key]) return sizeCache[key];
      const c = cardById[String(t.id)];
      let size = { w: 60, h: 20 };
      if (c) {
        const tail = c.querySelector('.ag-ttail');
        if (tail) { tail.textContent = more ? '+' + more : ''; tail.hidden = !more; }
        size = { w: c.offsetWidth || 60, h: c.offsetHeight || 20 };
        if (tail) { tail.textContent = ''; tail.hidden = true; }
      }
      return sizeCache[key] = size;
    };
    // 直立舞台：stageNodes 的 y 是方形單位（y/100×寬），實量 px 要 ×高／寬；名稱框的上下緣同樣換算，
    // 再把舞台高傳進 placeTaskCards（縱向邊界按高算）。橫向高＝寬，換算係數 1，不變。
    // 排位結果（實量 px）寫回 % 時：left 按寬、top 按高（舊版方形舞台兩者同值）。
    const arY = S.height / W || 1;
    const cardNodes = stageNodes(snap, W, nameBoxes, holder, orbitDeg, tasks, opts)
      .map(n => ({ ...n, y: n.y * arY,
        name: n.name ? { ...n.name, t: n.name.t * arY, b: n.name.b * arY } : n.name }));
    const placed = placeTaskCards(taskItems(tasks) || [], cardNodes, W, sizeOf, obstacles, S.height);
    (placed.hiddenObstacles || []).forEach(i => { const c = chipEls[i];
      if (c) { c.style.display = 'none'; if (c.dataset) c.dataset.agHidden = '1'; } });
    cards.forEach(c => {
      const spot = placed.find(p => p.id != null && !p.badge && String(p.id) === c.getAttribute('data-v'));
      if (spot) {
        c.style.left = (spot.x / W * 100).toFixed(2) + '%'; c.style.top = (spot.y / S.height * 100).toFixed(2) + '%';
        const tail = c.querySelector('.ag-ttail');
        if (tail) { tail.textContent = spot.more ? '+' + spot.more : ''; tail.hidden = !spot.more; }
        c.style.visibility = '';
      } else c.style.display = 'none';
    });
    mores.forEach(m => {
      const isOver = m.classList.contains('ag-toverflow');
      const spot = placed.find(p => p.badge && (isOver ? p.overflow : !p.overflow && p.holder === m.getAttribute('data-holder')));
      if (spot) {
        // 徽章顯示第一張編號（「#23 +2」）；只代表 1 張點了開那張，多張點了列清單。
        // 放不下的收進總指揮旁「還有 N 張」。
        m.textContent = spot.overflow
          ? (spot.id != null ? '#' + spot.id + ' +' + spot.more : '還有 ' + spot.more + ' 張')
          : '#' + spot.id + (spot.more ? ' +' + spot.more : '');
        if (m.dataset) m.dataset.ids = [spot.id, ...(spot.ids || [])].filter(x => x != null).join(',');
        m.setAttribute('data-ag', !spot.more && spot.id != null ? 'task' : 'taskmore');
        m.setAttribute('data-v', !spot.more && spot.id != null ? String(spot.id) : isOver ? 'overflow' : spot.holder);
        if (spot.overflow) { // 「還有 N 張」放星系外總數那一列，零重疊、不吃任何節點點擊
          const sum = el.querySelector('.ag-tsummary');
          if (sum && sum.parentNode && typeof sum.parentNode.insertBefore === 'function') {
            sum.parentNode.insertBefore(m, sum.nextSibling); m.classList.add('is-out');
          } else { m.style.left = (spot.x / W * 100).toFixed(2) + '%'; m.style.top = (spot.y / S.height * 100).toFixed(2) + '%'; }
        } else { m.style.left = (spot.x / W * 100).toFixed(2) + '%'; m.style.top = (spot.y / S.height * 100).toFixed(2) + '%'; }
        m.style.visibility = '';
      } else m.style.visibility = 'hidden';
    });
    return placed;
  }
  function taskRowHtml(t, now, mode, holder) {
    const tone = taskTone(t, now), step = TASK_STEPS.indexOf(t.status === 'blocked' ? 'claimed' : t.status);
    const rail = TASK_STEPS.map((s, i) => '<i class="' + (i < step ? 'ag-done' : i === step ? 'ag-now' : '') + '" title="' + esc(TASK_LABEL[s]) + '"></i>').join('');
    // #240：第二行是狀況簡述（狀態・寫／驗・最新進展・下一步等誰）；太長在列表上收成兩行，
    // title 屬性 hover 看全文，點進去看明細（taskDetailHtml 有完整簡述＋最近事件）。
    const sum = taskSummary(t, now, mode, holder);
    return '<button type="button" class="ag-trow tone-' + esc(tone) + '" data-ag="task" data-v="' + esc(t.id) + '">' +
      '<b class="ag-tid">#' + esc(t.id) + '</b>' + markHtml(t, now) + '<span class="ag-ttitle">' + esc(rowTitle(t)) + '</span>' +
      '<span class="ag-tholder">' + esc(holderShort(taskHolder(t))) + '</span>' +
      '<span class="ag-tstatus">' + esc(TASK_LABEL[t.status] || t.status) + '</span>' +
      '<span class="ag-trail" aria-hidden="true">' + rail + '</span>' +
      '<span class="ag-tsum" title="' + esc(sum) + '">' + esc(sum.length > 90 ? sum.slice(0, 90) + '…' : sum) + '</span></button>';
  }
  function taskFlowHtml(data, now, mode, holder) {
    const items = taskItems(data);
    if (!items) return '<section class="ag-tflow"><h3>任務流</h3><p class="ag-empty">' +
      (taskError(data) ? '任務讀不到（後端讀取失敗），稍後重讀再看' : '登入後可看任務') + '</p></section>';
    const sorted = sortTaskFlow(items, now);
    const open = sorted.filter(isOpenTask), closed = sorted.filter(t => !isOpenTask(t));
    // 看板 #197：公開端點附 closedTotal（loadCompact 回傳的已結案總數）時用它——被位元組上限
    // 丟掉的已結案卡仍計入；中樞資料無此欄位時維持原算法。
    const closedCount = (data && typeof data.closedTotal === 'number') ? data.closedTotal : closed.length;
    return '<section class="ag-tflow"><div class="ag-tflow-h"><h3>任務流</h3></div>' +
      (open.length ? open.map(t => taskRowHtml(t, now, mode, holder)).join('') : '<p class="ag-empty">目前沒有未結案任務</p>') +
      (closed.length ? '<details class="ag-tclosed"><summary>近 24 小時結案（' + closedCount + '）</summary>' +
        closed.map(t => taskRowHtml(t, now, mode, holder)).join('') + '</details>' : '') + '</section>';
  }
  function taskDetailHtml(t, now, mode, holder) {
    const tone = taskTone(t, now);
    const events = [...(t.events || [])].slice(-5).reverse();
    // 公開版明細不顯示接手／寫程式／指定對象（#289 退回第 3 項：公開頁工作流資訊不得外洩）；
    // 事件的 actor／留言本來就是後端遮蔽過的亂碼，照常顯示。中樞版照常完整。
    const sub = mode === 'public' ? '優先 ' + (t.priority || 'P2')
      : '接手：' + holderName(t.claimedBy) + (t.coder ? '・寫程式：' + holderName(t.coder) : '') +
      (t.assigned ? '・指定：' + holderName(t.assigned) : '') + '・優先 ' + (t.priority || 'P2');
    return head('#' + t.id + ' ' + t.title, sub,
      TASK_LABEL[t.status] || t.status, tone === 'awaiting' ? 'gold' : tone === 'amber' || tone === 'blocked' ? 'warn' : 'ok') +
      '<h4>狀況簡述</h4><p class="ag-sum">' + esc(taskSummary(t, now, mode, holder)) + '</p>' +
      '<h4>最近事件</h4>' + (events.length ? '<ol class="ag-feed">' + events.map(e => '<li><time>' + esc(hhmm(e.at)) + '</time>' +
        '<span class="ag-ev">' + esc(TASK_LABEL[e.to] || e.to || '') + '</span><span>' + esc(holderName(e.actor)) +
        (e.note ? '：' + esc(String(e.note).split('\n')[0].slice(0, 120)) : '') + '</span></li>').join('') + '</ol>'
        : '<p class="ag-empty">還沒有事件</p>') +
      // 公開頁沒有看板可連：只有返回（公開明細裡的標題與留言本來就是後端遮蔽過的亂碼）。
      '<div class="ag-rels">' + (mode === 'public' ? '' : '<a class="ag-rel" href="#tasks">到任務看板看這張卡</a>') +
      '<button type="button" class="ag-rel" data-ag="back">返回</button></div>';
  }

  // 徽章明細（第四次驗收第 2 點）：列出這個人手上有哪幾張，點一列看那張
  function taskMoreDetailHtml(holder, items, now, mode, seatHolder) {
    const rows = sortTaskFlow((items || []).filter(isOpenTask), now);
    return head(holder === 'overflow' ? '還有這些任務' : holderName(holder) + '手上的任務', '星系上放不下的卡收在這裡，點一列看詳情。', rows.length + ' 張', 'gold') +
      rows.map(t => taskRowHtml(t, now, mode, seatHolder)).join('') +
      '<div class="ag-rels"><button type="button" class="ag-rel" data-ag="back">返回</button></div>';
  }

  // ---- 掛載 ------------------------------------------------------------------------------------------
  // 星系上方總數（第五次驗收 E）：一眼看總共幾張，點了捲到任務流
  function taskSummaryHtml(data, now) {
    const items = taskItems(data);
    if (!items) return '';
    const open = items.filter(isOpenTask);
    const n = f => open.filter(f).length;
    const parts = ['任務 ' + open.length + ' 張'];
    const aw = n(t => t.status === 'awaiting_acceptance'), bl = n(t => t.status === 'blocked'),
      am = n(t => taskTone(t, now) === 'amber');
    if (aw) parts.push('等驗收 ' + aw);
    if (bl) parts.push('卡住 ' + bl);
    if (am) parts.push('超時 ' + am);
    return '<button type="button" class="ag-tsummary" data-ag="tflow" aria-label="任務總數，點了捲到任務流">' +
      esc(parts[0] + (parts.length > 1 ? '：' + parts.slice(1).join('、') : '')) + '</button>';
  }
  function html(snap, meta, tasks, holder, mode, battery, extra) {
    snap.holder=holder;
    const pub = mode === 'public';
    // 總電量（看板 #199）：中樞由快照節點現算；公開頁吃後端彙總的 battery（個別用量不在公開資料裡）。
    const batt = battery !== undefined ? battery : batteryOf(snap.nodes);
    const history = extra && extra.history;
    // 撐不撐得到重設（看板 #311 預設值 6）：放電池鈕下面一行（鈕本身兩處一字不差，見 batteryHtml 測試）。
    const verdict = batteryVerdict(snap.nodes, batt, history, snap.asOf);
    const km = kindModeOn(tasks);
    const portrait = !!(extra && extra.portrait);
    const pos = layout(snap, holder, 0, tasks, { portrait, gapPct: extra && extra.gapPct });
    const nodes = snap.nodes.filter(n => !(pos[n.id] && pos[n.id].mergedInto)).map((n, i) => {
      const p = pos[n.id], draw = RENDER[n.kind] || RENDER.generic, light = n.kind === 'agent' ? lightOf(p.x, p.y) : null;
      const kind = n.kind === 'agent' ? workKindOf(n, tasks, snap) : null;
      // --ag-d：這個節點的直徑（星圖邊長的百分比）；進場動畫一個接一個（--d），節點多的時候縮短間隔，整輪不超過 1.7 秒
      // z-index：透視前後排序（近 3／遠 2，任務小卡 4 一定在上）；--lx／--ly：球體高光朝向中心恆星；is-hot：卡住發熱
      // wk-*：工作種類的球色（看板 #311；卡住的不掛，紅色發熱優先）；is-dim：用量用完充電中（變暗＋紫弧）
      return '<button type="button" class="ag-node ' + (SHAPE[n.kind] || 'ag-gen') + ' s-' + st(n.status)[1] + (p.holder ? ' is-holder' : '') + (p.displaced ? ' is-displaced' : '') + (n.kind !== 'commander' && isHot(n) ? ' is-hot' : '') + (n.kind === 'agent' && isCharging(n) ? ' is-dim' : '') + (km && kind && !isHot(n) ? ' wk-' + kind : '') + '" data-ag="node" data-v="' + esc(n.id) + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%;--ag-d:' + p.d.toFixed(2) + ';--d:' + (Math.min(0.08, 1.7 / snap.nodes.length) * i).toFixed(2) + 's' + (p.z != null ? ';z-index:' + p.z : '') + (light ? ';--lx:' + light.x.toFixed(1) + '%;--ly:' + light.y.toFixed(1) + '%' : '') + '" aria-label="' + esc(aria(n)+(p.holder?' 總指揮/值班':'')) + '">' + draw(n, snap, mode) + '</button>' +
        // 手機直立原子（看板 #311 修復）：圓旁名稱用簡稱（目標圖寫法：M16、M5 剩 2% ＋10億、
        // M11 總指揮／值班），全名 muse-16 在 334px 舞台上約 55px 寬、31 顆一擺就互疊；簡稱約 22px，
        // 擺不下的仍由 arrange() 收起（見 CSS :not(.is-off)）。電腦版照舊用全名。
        (n.kind !== 'commander' ? '<span class="ag-name '+(p.holder?'is-holder-name ':'')+'nk-' + (n.kind === 'agent' ? 'agent' : 'box') + ' c-' + p.cap.k + '" data-x="' + esc(n.id) + '" data-c="' + p.cap.k + '" data-k="' + namePriority(n) + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%;--ag-r:' + (p.d / 2).toFixed(2) + 'cqw;--ox:' + p.cap.ox.toFixed(2) + 'cqw;--oy:' + p.cap.oy.toFixed(2) + 'cqw"><b>' + esc((portrait && n.kind === 'agent' ? short(n.label) : n.label) + (p.holder ? ' 總指揮/值班' : '')) + '</b><i class="t-' + st(n.status)[1] + '">' + esc(CAPTION[n.status] || st(n.status)[0]) + '</i>' + (n.kind === 'agent' && n.usage && typeof n.usage.leftPct === 'number' && n.usage.leftPct <= 10 && !isCharging(n) && !isHot(n) ? '<i class="ag-low t-bad">剩 ' + n.usage.leftPct + '%</i>' : '') + extraTag(n) + '</span>' + extraSpare(n, p) : '');
    }).join('');
    // 圖例與更新說明只寫該模式畫面上真的有的東西：公開頁沒有用量弧／復活弧／額外符元，畫面每分鐘重讀。
    // 小衛星、紅色發熱、球體大小兩處都有（公開頁小衛星是整數、大小檔是 tier，都在公開答案裡）。
    // 圖例文字見 LEGEND_HUB／LEGEND_PUBLIC（看板 #311，與 backend/AIHANKAPPS_HUB.md 的元素意義表一字不差）。
    return '<section class="ag" aria-label="Agent 動態">' +
      '<header class="ag-h"><div><p class="ag-kicker">AGENT CONSTELLATION</p><h2>Agent 動態</h2><p class="ag-legend">' + legendHtml(pub) + '</p></div>' +
      '<div class="ag-h-r"><div class="ag-batt-w">' + batteryHtml(batt) + '<p class="ag-batt-v t-' + (verdict.ok == null ? 'dim' : verdict.ok ? 'ok' : 'bad') + '">' + esc(verdict.text) + '</p></div><p class="ag-asof">資料時間 <b>' + esc(day(snap.asOf) + ' ' + hhmm(snap.asOf)) + '</b>（' + esc(ago(snap.asOf)) + '）<br><small>' + (pub ? '有變動時幾分鐘內更新，沒變動每小時送一次；畫面每分鐘重讀' : '有變動時 Mac 幾分鐘內送上來，沒變動每小時送一次；畫面每 5 分鐘跟著整頁重讀') + '</small></p>' +
      (taskItems(tasks) ? '<button type="button" class="ag-replay" data-ag="replay">重播</button>' : '') + '</div></header>' +
      taskSummaryHtml(tasks, Date.now()) +
      '<div class="ag-body"><div class="ag-stage-wrap"><div class="ag-stage' + (stageOf.get(pos) || '') + '" tabindex="0" aria-label="Agent 動態星圖">' +
      '<canvas class="ag-space" aria-hidden="true"></canvas>' +
      orbitSvg(pos, 'back') + '<span class="ag-sweep" aria-hidden="true"></span>' +
      '<svg class="ag-links" viewBox="0 0 100 100" preserveAspectRatio="none">' + linkSvg(snap, pos) + '</svg>' + pairSvg(snap, pos, tasks, mode) +
      linkChips(snap, pos) + nodes + orbitSvg(pos, 'front') + taskCardsHtml(tasks, pos, Date.now()) +
      flyChip(snap, pos) +
      '</div></div><aside class="ag-detail" aria-live="polite"></aside></div>' + taskFlowHtml(tasks, Date.now(), mode, holder) +
      (meta ? '<p class="ag-foot">' + meta + '</p>' : '') + '</section>';
  }
  // 名稱下方的額外符元：「＋69億」；接著用額外符元時（每週到交接線）改成實心的標籤，用完是紅字
  const extraCls = x => (x.out ? 't-bad' : 't-rev') + (x.on ? ' on' : '');
  function extraTag(n) {
    const x = n.kind === 'agent' ? extraOf(n.usage) : null;
    return x ? '<em class="ag-x ' + extraCls(x) + '">' + esc(extraShort(x)) + '</em>' : '';
  }
  // 同一個標籤的備用位置（圓環的左、右、上），名稱下方會壓到外圈節點或別的標籤時才用（見 settle）
  function extraSpare(n, p) {
    const x = n.kind === 'agent' ? extraOf(n.usage) : null;
    return x ? '<span class="ag-xt ' + extraCls(x) + '" data-x="' + esc(n.id) + '" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%;--ag-r:' + (p.d / 2).toFixed(2) + 'cqw" aria-hidden="true" hidden>' + esc(extraShort(x)) + '</span>' : '';
  }
  // 星圖上的字量過才留（12/15）：名稱與狀態、連線上的小標籤、「⟳ 飛輪」，會壓到節點、壓到已經留下的字或超出星圖的，
  // 先試別的擺法，都不行就收起來（詳情和總覽裡都還看得到），所以不管有幾個 Agent、畫面多寬，星圖上的東西不會互相蓋住。
  //   Agent 的名稱＋狀態：卡住、等批准的先挑位置；放不下先收名稱（圓裡已經有簡稱），再不行整個收
  //   平台、工具的字：方塊下方 → 上方 → 右邊 → 左邊，用第一個空的
  //   「⟳ 飛輪」：原位（金色軌道上）放不下就移到星圖的角落（左上 → 左下 → 右下，用第一個空的）；它是看飛輪詳情的唯一入口，不收
  //   連線上的小標籤：往來最多的先留
  // 額外符元的標籤接著由 settle 放。節點的位置和大小不在這裡決定（layout 算好的，本來就不相疊）。
  //
  // pickSpots 是其中純計算的部分（不碰畫面）：照順序替每個項目挑第一個放得下的擺法。放得下＝整個在星圖裡，而且離每個不能壓的
  // 東西、每個已經留下的框至少 pad。S：星圖的框（left、top、right、bottom）；fixed：不能壓的東西，圓 {x,y,rad} 或框 {l,t,r,b}；
  // items：每個項目可用的擺法（框，喜歡的排前面；null＝那個擺法沒有東西）。回傳每個項目用第幾個擺法，-1＝都放不下（它不佔位置）。
  function pickSpots(S, fixed, items, pad) {
    const kept = fixed.slice();
    const hits = (a, o) => (o.rad ? Math.hypot(Math.max(a.l, Math.min(o.x, a.r)) - o.x, Math.max(a.t, Math.min(o.y, a.b)) - o.y) < o.rad + pad
      : a.l < o.r + pad && o.l < a.r + pad && a.t < o.b + pad && o.t < a.b + pad);
    const free = a => !!a && a.l >= S.left && a.r <= S.right && a.t >= S.top && a.b <= S.bottom && !kept.some(o => hits(a, o));
    return items.map(spots => { const k = spots.findIndex(free); if (k >= 0) kept.push(spots[k]); return k; });
  }
  const BOX_SIDES = ['t', 'b', 'l', 'r'], FLY_SPOTS = ['', 'at-tl', 'at-bl', 'at-br'];
  function arrange(root, S) {
    const PAD = 1;
    const all = sel => [...root.querySelectorAll(sel)];
    const box = els => {
      const rs = els.map(e => e.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0);
      return rs.length ? { l: Math.min(...rs.map(r => r.left)), t: Math.min(...rs.map(r => r.top)), r: Math.max(...rs.map(r => r.right)), b: Math.max(...rs.map(r => r.bottom)) } : null;
    };
    const words = e => [...e.querySelectorAll('b, i')];
    const sorted = (list, attr) => list.map((e, i) => [Number(e.getAttribute(attr)) || 0, i, e]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
    const agents = sorted(all('.ag-name.nk-agent'), 'data-k'), boxes = all('.ag-name.nk-box'), chips = sorted(all('.ag-chip'), 'data-p'), fly = root.querySelector('.ag-flychip');
    const sideOf = (e, k) => { BOX_SIDES.forEach(c => e.classList.remove('c-' + c)); e.classList.add('c-' + k); };
    const flyTo = k => { FLY_SPOTS.forEach(c => c && fly.classList.remove(c)); if (k) fly.classList.add(k); };
    // 1. 全部回到原樣，再每種擺法整批換、整批量（一個東西的擺法不影響別的東西的位置，所以可以先量完再挑）
    agents.concat(chips).forEach(e => e.classList.remove('is-off', 'no-nm'));
    chips.forEach(e => { if (e.dataset && e.dataset.agHidden) { e.style.display = ''; delete e.dataset.agHidden; } });
    boxes.forEach(e => e.classList.remove('is-off'));
    // 節點：圓用圓心和半徑，方塊用整個框（進場動畫中的節點還在放大，大小用版面上的，不用畫面上量到的）
    const nodes = all('.ag-node').map(n => {
      const r = n.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2, h = n.offsetWidth / 2;
      return n.classList.contains('ag-plat') ? { l: x - h, t: y - h, r: x + h, b: y + h } : { x, y, rad: h };
    }).filter(o => (o.rad || o.r - o.l) > 0);
    const full = agents.map(e => box(words(e))), chipAt = chips.map(e => box([e]));
    agents.forEach(e => e.classList.add('no-nm'));
    const less = agents.map((e, i) => { const a = box(words(e)); return a && full[i] && a.b - a.t < full[i].b - full[i].t ? a : null; });
    agents.forEach(e => e.classList.remove('no-nm'));
    const sides = boxes.map(e => { const first = e.getAttribute('data-c') || 't'; return [first].concat(BOX_SIDES.filter(k => k !== first)); });
    const boxAt = boxes.map(() => []);
    BOX_SIDES.forEach((_, k) => { boxes.forEach((e, i) => sideOf(e, sides[i][k])); boxes.forEach((e, i) => boxAt[i].push(box(words(e)))); });
    const flyAt = fly ? FLY_SPOTS.map(k => { flyTo(k); return box([fly]); }) : [];
    // 2. 挑：Agent 的字 → 平台與工具的字 → 飛輪；它們都定了之後才輪到連線上的小標籤
    const items = full.map((a, i) => [a, less[i]]).concat(boxAt, fly ? [flyAt] : []);
    const got = pickSpots(S, nodes, items, PAD);
    // 飛輪都放不下時留在左上角（不收），那個位置一樣算佔用
    const flyGot = fly && got[got.length - 1] < 0 ? 1 : fly ? got[got.length - 1] : 0;
    const kept = nodes.concat(items.map((spots, i) => (fly && i === items.length - 1 ? flyAt[flyGot] : spots[got[i]])).filter(Boolean));
    const chipGot = pickSpots(S, kept, chipAt.map(a => [a]), PAD);
    // 3. 照挑的結果擺
    agents.forEach((e, i) => { if (full[i] && got[i]) e.classList.add(got[i] === 1 ? 'no-nm' : 'is-off'); });
    boxes.forEach((e, i) => { const k = got[agents.length + i]; sideOf(e, sides[i][Math.max(k, 0)]); if (k < 0 && boxAt[i].some(Boolean)) e.classList.add('is-off'); });
    if (fly) flyTo(FLY_SPOTS[flyGot]);
    chips.forEach((e, i) => { if (chipAt[i] && chipGot[i] < 0) e.classList.add('is-off'); });
  }
  // 星圖的寬度變了（視窗縮放、捲軸出現）或字型載完（字寬會變）就重排一次；每個掛載點只留一個觀察器
  const watching = new WeakMap();
  let fontsHooked = false, lastRoot = null;
  function watch(root, stage) {
    lastRoot = root;
    const fonts = window.document && window.document.fonts;
    if (!fontsHooked && fonts && typeof fonts.addEventListener === 'function') { fontsHooked = true; fonts.addEventListener('loadingdone', () => { if (lastRoot) settle(lastRoot); }); }
    const had = watching.get(root);
    if (had && had.stage === stage) return;
    if (had) had.observer.disconnect();
    if (typeof window.ResizeObserver !== 'function') { watching.delete(root); return; }
    let width = stage.getBoundingClientRect().width;
    const observer = new window.ResizeObserver(() => {
      if (stage.isConnected === false) { observer.disconnect(); if ((watching.get(root) || {}).stage === stage) watching.delete(root); return; }
      const w = stage.getBoundingClientRect().width;
      if (Math.abs(w - width) < 0.5) return;
      width = w; settle(root);
    });
    observer.observe(stage);
    watching.set(root, { stage, observer });
  }
  // 額外符元的標籤擺在不壓到東西的地方（12/14）：先放名稱下方；那裡壓到節點、連線標籤或別的名稱時，依序試圓環朝中心的那側、
  // 上方、外側，用第一個空的；都不空就不畫在星圖上（總覽的用量表一定有）。窄畫面（≤520px）星圖不畫這些標籤。
  // 字的大小固定、畫面按比例縮放，所以掛載和視窗寬度改變時各量一次。
  // 節點掛載時還在放大的動畫裡，它們的範圍用位置和大小算，不用畫面上量到的。
  function settle(root) {
    const stage = root.querySelector('.ag-stage');
    if (!stage || typeof stage.getBoundingClientRect !== 'function') return;
    const S = stage.getBoundingClientRect();
    watch(root, stage);
    if (!S.width) return;
    alignAside(root); // #237：總攬欄與星圖同高（堆疊時清掉）
    arrange(root, S);
    const rect = (e, own) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, own }; };
    const nodeBox = n => { const w = n.offsetWidth, h = n.offsetHeight, x = S.left + n.offsetLeft, y = S.top + n.offsetTop; return { l: x - w / 2, t: y - h / 2, r: x + w / 2, b: y + h / 2, w }; };
    const owner = e => { const l = e.closest('.ag-name'); return l ? l.getAttribute('data-x') : null; };
    const taken = [...root.querySelectorAll('.ag-node')].map(n => nodeBox(n))
      .concat([...root.querySelectorAll('.ag-chip, .ag-flychip, .ag-name b, .ag-name i')].map(e => rect(e, owner(e)))).filter(r => r.w > 0);
    // a tag may touch its own name and status, nothing else; it stays inside the map
    const free = (r, id) => r.w > 0 && r.l >= S.left && r.r <= S.right && r.t >= S.top && r.b <= S.bottom
      && !taken.some(o => o.own !== id && r.l < o.r + 2 && o.l < r.r + 2 && r.t < o.b + 2 && o.t < r.b + 2);
    root.querySelectorAll('.ag-xt').forEach(t => {
      const id = t.getAttribute('data-x'), label = root.querySelector('.ag-name[data-x="' + id + '"]'), em = label && label.querySelector('.ag-x');
      if (!em) return;
      label.classList.remove('x-out'); t.hidden = true; t.classList.remove('s-l', 's-r', 's-u');
      let at = rect(em, id);
      if (!free(at, id)) {
        const inward = parseFloat(t.style.left) > 50 ? 's-l' : 's-r';
        const sides = [inward, 's-u', inward === 's-l' ? 's-r' : 's-l'];
        t.hidden = false;
        // beside the ring it may not sit on its own name either (the name is on the ring's inner side when there are many)
        const side = sides.find(c => { t.classList.remove('s-l', 's-r', 's-u'); t.classList.add(c); return free(rect(t), ''); });
        // nowhere free (or a narrow map, where these tags are not drawn): not on the map; the overview lists it
        if (side) { label.classList.add('x-out'); at = rect(t, id); } else { t.hidden = true; t.classList.remove('s-l', 's-r', 's-u'); label.classList.add('x-out'); return; }
      }
      taken.push(at);
    });
  }
  // 軌道線分前後兩層（看板 #289，Hank #233）：遠半（畫面上半）在中心球之下、近半（下半）在中心球之上、
  // 前方節點之下（z：後層 1 ＜中心 3 ＜前層 4 ＜近側節點 5）。遠近只看畫面 y（軌道傾斜後遠點恆在上半），
  // 所以用水平線 y=50 切一半 clip 即可，不用按每條軌道算弧。
  function orbitSvg(pos, side) {
    const list = pos.orbits || [];
    if (!list.length) return '';
    const ell = list.map(o => '<ellipse cx="50" cy="50" rx="' + o.r.toFixed(2) + '" ry="' + (o.r * o.tilt).toFixed(2) + '" transform="rotate(' + o.rot + ' 50 50)"/>').join('');
    const y = side === 'back' ? 0 : 50;
    return '<svg class="ag-orbits ' + side + '" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><defs><clipPath id="ag-orb-' + side + '"><rect x="0" y="' + y + '" width="100" height="50"/></clipPath></defs><g clip-path="url(#ag-orb-' + side + ')">' + ell + '</g></svg>';
  }
  // 飛輪標籤放在第一條軌道的頭兩個 Agent 中間，不壓到節點
  function flyChip(snap, pos) {
    const ring = snap.nodes.filter(n => n.kind === 'agent').map(n => pos[n.id]).filter(Boolean);
    const oa = id => (typeof id === 'number' ? id : -90);
    const a = ring.length > 1 ? (oa(ring[0].oa) + oa(ring[1].oa)) / 2 : ring.length ? oa(ring[0].oa) + 30 : -60;
    const o = (pos.orbits && pos.orbits[0]) || { r: 26, tilt: TILT, rot: 0 };
    const p = orbitPoint(a, o.r, o);
    return '<button type="button" class="ag-flychip" data-ag="fly" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) + '%" aria-label="飛輪：主力和備用輪替，點看詳情">⟳ 飛輪</button>';
  }
  function emptyHtml(mode) {
    return '<section class="ag ag-none"><h2>Agent 動態</h2><p>還沒有收到 Agent 動態。' + (mode === 'public' ? '收集工具每小時送一次；' : 'Mac 上的收集工具每小時送一次；') + '送到之後這裡會顯示總指揮、Dot、各個 Muse、上架平台與工具的即時狀態。</p></section>';
  }

  // ---- 總攬與星圖同高、說明浮窗（Hank #237）---------------------------------------------------------
  // alignAside：並排時把右側總攬欄高度設成星圖框高度（底邊齊平）；堆疊時清掉、高度隨內容。
  // .ag-detail 用 border-box，style.height 就是含 padding/border 的總高，對齊才準。量不到框就回 null、不動畫面。
  function alignAside(root) {
    if (!root || typeof root.querySelector !== 'function') return null;
    const wrap = root.querySelector('.ag-stage-wrap'), aside = root.querySelector('.ag-detail');
    if (!wrap || !aside || typeof wrap.getBoundingClientRect !== 'function' || typeof aside.getBoundingClientRect !== 'function') return null;
    if (!aside.style || !aside.classList) return null;
    const wr = wrap.getBoundingClientRect(), ar = aside.getBoundingClientRect();
    if (!wr.width || !ar.width) return null;
    if (Math.abs(wr.top - ar.top) > 1) {
      if (aside.style.height) aside.style.height = '';
      if (typeof aside.classList.remove === 'function') aside.classList.remove('is-matched');
      return { matched: false, stageH: wr.height, asideH: null, bottomDelta: null };
    }
    aside.style.height = wr.height + 'px';
    if (typeof aside.classList.add === 'function') aside.classList.add('is-matched');
    return { matched: true, stageH: wr.height, asideH: wr.height, bottomDelta: 0 };
  }
  // overviewMeasure：靜態量測（沒有瀏覽器時用 CSS 數值算，三尺寸 360/390/1280）：
  //   邊距 pad = clamp(12px, 2.4vw, 28px)；內容寬 bodyW 上限 1024——兩個頁面在 1280 視窗下
  //   實量皆約此寬（公開 .pa-shell 1080；中樞 .shell 1600＋側欄 208＋間隙 20，main 約 1020），
  //   舞台不是全寬 1224，stageH 780 的舊估是錯的（瀏覽器實量舞台寬 706）。
  //   並排門檻＝舞台最小 520＋間隙 18＋總攬最小 300；
  //   舞台寬＝並排時 min(780, flex 分配後)、堆疊時 min(內容寬, 780)，高＝寬（aspect-ratio 1/1）；
  //   總攬固定段高 440 ＝ aside padding 32 ＋ gap 50（6 段 5 個間隙）＋ 標頭 32 ＋ 統計 187
  //   （2 欄 3 列，值班格長標籤換行）＋ 用量 111（max-height 104＋內距／邊框）＋ 最近動態標頭 29；
  //   實量（1280 中樞）：aside 706 − feed 269 ＝ 437。feed 每列佔位 72px ＝ 列高 64
  //   （padding 18＋標題行 19＋行間距 6＋簡述 18＋邊框 3）＋ 列間距 8；標題 flex-basis:0
  //   與編號／持有人同行才收得成 2 行（見 CSS .ag-ofeed），否則標題會被內容寬撐到獨佔一行、
  //   列高變 121px。舊模型（固定段 380、列高 72 算成列高而非佔位）高估 feed，實量只有 2 列。
  //   改版前（#240 簡述列未收合，約 139–147px／列）：muse-10 退回實量 1280 完整 2 列、
  //   360/390 完整 3 列（rowsBefore 以此為基準）；更早事件 feed 時代是 12 列／288px。
  //   改版後並排 feed 高＝舞台高−440、堆疊 feed max-height 400，上限 20 筆。
  //   模型以中樞計（有用量表）；公開頁無用量表，feed 更長、約多 1–2 列。
  const OV_FIXED_H = 440, OV_ROW_H = 72, FEED_SLICE = 20, FEED_MAX_STACKED = 400;
  function overviewMeasure(vw) {
    const pad = Math.min(28, Math.max(12, vw * 0.024)), bodyW = Math.min(vw - 2 * pad, 1024);
    const stacked = bodyW < 520 + 18 + 300;
    let stageW, asideW;
    if (stacked) { stageW = Math.min(bodyW, 780); asideW = bodyW; }
    else {
      const wrapW = 520 + (bodyW - 18 - 520 - 300) * 999 / 1000;
      stageW = Math.min(wrapW, 780); asideW = bodyW - 18 - wrapW;
    }
    const stageH = stageW;
    const feedH = stacked ? FEED_MAX_STACKED : Math.max(0, stageH - OV_FIXED_H);
    const rows = Math.min(FEED_SLICE, Math.floor(feedH / OV_ROW_H));
    return { vw, pad, bodyW, stacked, stageW: Math.round(stageW), asideW: Math.round(asideW),
      stageH: Math.round(stageH), feedH: Math.round(feedH), rows, rowsBefore: stacked ? 3 : 2,
      bottomDelta: stacked ? null : 0 };
  }
  // 說明浮窗開／關（純操作，mount 的事件接線用）：hover/focus 顯示、click 釘住（data-pinned）、再點／點外／Esc 關閉。
  function tipShow(btn, tip, pin) {
    if (!btn || !tip) return false;
    if (tip.hidden !== undefined) tip.hidden = false;
    if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-expanded', 'true');
    if (btn.classList && typeof btn.classList.add === 'function') btn.classList.add('is-open');
    if (pin && typeof btn.setAttribute === 'function') btn.setAttribute('data-pinned', '1');
    return true;
  }
  function tipHide(btn, tip) {
    if (!btn || !tip) return false;
    if (tip.hidden !== undefined) tip.hidden = true;
    if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-expanded', 'false');
    if (btn.classList && typeof btn.classList.remove === 'function') btn.classList.remove('is-open');
    if (typeof btn.removeAttribute === 'function') btn.removeAttribute('data-pinned');
    else if (btn.attrs) delete btn.attrs['data-pinned'];
    return true;
  }
  const clickAction = (sel, kind, v) => (kind !== 'replay' && sel && sel[0] === kind && sel[1] === v ? 'overview' : 'show');
  // 重播計畫（純函式，第四次驗收第 3 點）：每一步飛到「那一步之後拿著它的人」的圓環邊；
  // 只有該任務的最後一步落在現在的小卡上（沒顯示就飛到持有者的 +N 尾巴/徽章）；
  // 結案飛進總指揮中心、打勾、淡出。起點＝上一個持有者圓環朝目的地那一側的邊；輪到之前看不見（fill:'both'）。
  function replayPlan(steps, placed, nodes, W) {
    const byNode = {}; nodes.forEach(n => { byNode[n.id] = n; });
    const lastOf = {};
    (steps || []).forEach((step, i) => { lastOf[step.id] = i; });
    return (steps || []).map((step, i) => {
      const holderNode = byNode[step.holder] || nodes[0];
      // 結案起點＝上一步持有者（第五次驗收第 3 點）：之前是等驗收在總指揮手上時，
      // 用再上一步交給總指揮的人；都沒有就從總指揮圓環邊出發，不能原地出現。
      let fromNode = byNode[step.fromHolder] || nodes[0];
      if (step.to === 'accepted' && fromNode.id === 'commander') {
        for (let j = i - 1; j >= 0; j--) {
          if (steps[j].id !== step.id) continue;
          if (steps[j].fromHolder && steps[j].fromHolder !== 'commander') { fromNode = byNode[steps[j].fromHolder] || fromNode; }
          break;
        }
      }
      let to, check = false;
      if (step.to === 'accepted') { to = { x: holderNode.x, y: holderNode.y }; check = true; }
      else if (lastOf[step.id] === i) {
        const spot = placed.find(c => c.id === step.id && !c.overflow) ||
          placed.find(c => c.holder === step.holder && c.more && !c.overflow) ||
          placed.find(c => c.holder === step.holder && !c.overflow);
        // 收進「還有 N 張」的卡飛到接手者節點邊，不飛按鈕舊位置（第六次驗收 4）
        to = spot ? { x: spot.x, y: spot.y } : null;
      }
      if (!to) { // 中間步驟：目標圓環邊，且離目標比離任何其他節點近至少 20px（第五次驗收第 3 點）
        const base = Math.atan2(fromNode.y - holderNode.y, fromNode.x - holderNode.x);
        // 一律先篩 >=20（內部門檻 21 留 1px 餘裕，第七次驗收 A）；只有舞台 <334 且找不到
        // 才取邊距最大（至少 12）。候選角度 2.5°、離環距離含 2/3px。
        // 候選含 1／0（#289 太陽中心球 36 後內側變緊，圓環邊本身也是合法落點；分數仍偏好 14，0 只在
        // 沒有候選過 21 時以最大邊距勝出）。
        const req = 21;
        let best = null, bestAny = null;
        for (let k = 0; k < 144; k++) for (const off of [14, 8, 20, 5, 26, 2, 3, 11, 17, 1, 0]) {
          const a = base + (k % 2 ? -1 : 1) * Math.ceil(k / 2) * Math.PI / 72;
          const x = holderNode.x + Math.cos(a) * (holderNode.r + off);
          const y = holderNode.y + Math.sin(a) * (holderNode.r + off);
          const gapH = off;
          let margin = Infinity;
          nodes.forEach(n => { if (n.id !== holderNode.id)
            margin = Math.min(margin, Math.hypot(x - n.x, y - n.y) - n.r - gapH); });
          const score = -Math.abs(a - base) * 8 - Math.abs(off - 14);
          if (!bestAny || margin > bestAny.margin) bestAny = { x, y, score, margin };
          if (margin < req) continue;
          if (!best || score > best.score) best = { x, y, score, margin };
        }
        const pick = best || bestAny; to = { x: pick.x, y: pick.y };
      }
      if (step.to === 'accepted' && fromNode.id === 'commander') {
        return { id: step.id, to: step.to, delay: i * 450, duration: 900, fill: 'both', check,
          from: { x: holderNode.x, y: holderNode.y - holderNode.r }, target: to };
      }
      const dx = to.x - fromNode.x, dy = to.y - fromNode.y, m = Math.hypot(dx, dy) || 1;
      return { id: step.id, to: step.to, delay: i * 450, duration: 900, fill: 'both', check,
        from: { x: fromNode.x + dx / m * fromNode.r, y: fromNode.y + dy / m * fromNode.r }, target: to };
    });
  }
  // 背景重畫不整段重播（第四次驗收第 8 點）：模組層級記住播過的事件與開著的任務明細，
  // 同一份資料第二次掛載只播新事件；手動按重播才整段播。
  const replayState = { played: new Set(), openTask: null, openHolder: null };
  const stepKey = s => s.id + '|' + s.at + '|' + s.to;
  const freshReplaySteps = steps => (steps || []).filter(s => !replayState.played.has(stepKey(s)));
  const markReplayed = steps => { (steps || []).forEach(s => replayState.played.add(stepKey(s)));
    if (replayState.played.size > 500) replayState.played = new Set([...replayState.played].slice(-250)); };


  // 值班 holder 置中動畫（#102）：模組層級記住上次 holder，背景重畫拿到新 holder 才播；
  // 初次載入直接置中（一致性：一眼看到誰值班），holder 沒變不重播。空席/不在清單維持原版面。
  const seatState = { holder: undefined };
  function applyPos(el, snap, pos) {
    el.querySelectorAll('.ag-node').forEach(n => { const p = pos[n.getAttribute('data-v')]; if (p) { n.style.left = p.x + '%'; n.style.top = p.y + '%'; if (n.style.setProperty) { n.style.setProperty('--ag-d', p.d); if (p.z != null) n.style.zIndex = p.z; const l = lightOf(p.x, p.y); n.style.setProperty('--lx', l.x.toFixed(1) + '%'); n.style.setProperty('--ly', l.y.toFixed(1) + '%'); } n.classList.toggle('is-displaced', !!p.displaced); } });
    el.querySelectorAll('.ag-name, .ag-xt').forEach(n => { const p = pos[n.getAttribute('data-x')]; if (p) { n.style.left = p.x + '%'; n.style.top = p.y + '%'; if (n.style.setProperty) n.style.setProperty('--ag-d', p.d); n.classList.toggle('is-displaced', !!p.displaced); } });
    el.querySelectorAll('.ag-link').forEach(g => {
      const l = snap.links[+g.getAttribute('data-link')]; if (!l) return;
      const a = pos[l.from], b = pos[l.to]; if (!a || !b) return;
      g.querySelectorAll('line').forEach(ln => { ln.setAttribute('x1', a.x); ln.setAttribute('y1', a.y); ln.setAttribute('x2', b.x); ln.setAttribute('y2', b.y); });
    });
    el.querySelectorAll('.ag-chip').forEach(c => {
      const l = snap.links[+c.getAttribute('data-v')]; if (!l) return;
      const a = pos[l.from], b = pos[l.to]; if (!a || !b) return;
      const f = l.kind === 'dispatch' ? 0.45 : 0.5;
      c.style.left = (a.x + (b.x - a.x) * f) + '%'; c.style.top = (a.y + (b.y - a.y) * f) + '%';
    });
  }
  function animateHolder(el, snap, fromHolder, toHolder, done, orbitDeg, tasks, opts) {
    const from = layout(snap, fromHolder, orbitDeg, tasks, opts), to = layout(snap, toHolder, orbitDeg, tasks, opts);
    const ids = snap.nodes.map(n => n.id).filter(id => from[id] && to[id] && (from[id].x !== to[id].x || from[id].y !== to[id].y));
    if (!ids.length || typeof window.requestAnimationFrame !== 'function') { applyPos(el, snap, to); if (done) done(); return; }
    const t0 = Date.now(), dur = 900;
    const frame = () => {
      const k = Math.min(1, (Date.now() - t0) / dur), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      const pos = {};
      snap.nodes.forEach(n => { const a = from[n.id], b = to[n.id]; if (a && b) pos[n.id] = { ...b, x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e }; });
      applyPos(el, snap, pos);
      if (k < 1) window.requestAnimationFrame(frame); else if (done) done();
    };
    applyPos(el, snap, from);
    window.requestAnimationFrame(frame);
  }
  function mount(el, opts) {
    const data = (opts && opts.data) || (window.HubData && window.HubData.agents ? window.HubData.agents() : null);
    const mode = (opts && opts.mode) || 'hub';
    const snap = data && data.snapshot;
    if (!snap || !Array.isArray(snap.nodes) || !snap.nodes.length) { el.innerHTML = emptyHtml(mode); return () => {}; }
    const doc = window.document;
    const scrollY = () => (typeof window.scrollY === 'number' ? window.scrollY : 0);
    const scrollToY = y => { if (typeof window.scrollTo === 'function') window.scrollTo(0, Math.max(0, y)); };
    // 背景重畫（同一個掛載點本來就是 Agent 動態）：記住捲動位置，重畫後還原（第四次驗收第 7、8 點）
    const redrawY = el.querySelector && el.querySelector('.ag-stage') ? scrollY() : null;
    let holder = (opts && opts.holder !== undefined) ? opts.holder
      : data.holder !== undefined ? data.holder : snap.holder !== undefined ? snap.holder : seatState.holder;
    const prevHolder = seatState.holder;
    // 趨勢圖的序列（看板 #229）：公開頁吃公開端點 battery.history，中樞吃 /data 附帶的 batteryHistory，
    // 同一份序列、同一張圖；兩邊都沒有就 null，明細誠實標資料不足。先算，html() 的電池 verdict 行也要用。
    const battPre = data.battery !== undefined ? data.battery : batteryOf(snap.nodes);
    const battHistory = (data && data.batteryHistory) || (battPre && battPre.history) || null;
    // 第一畫面的版面（看板 #311）：直立／橫向與間隙目標先按視窗寬估（舞台還沒量到），
    // 掛載後第一個 rAF／resize 再按實量舞台寬重算（見 liveOpts）。手機 20px、電腦 14px（下限 18px／12px，驗收 2）。
    const winW = typeof window.innerWidth === 'number' ? window.innerWidth : 780;
    const portrait0 = winW <= 520;
    const estStage0 = Math.min(Math.max(winW - 24, 200), 780);
    const initialOpts = { portrait: portrait0, gapPct: (portrait0 ? 20 : 14) / estStage0 * 100, tiltK: 1 };
    // 掛載後按實量舞台寬重算的版面選項（看板 #311 驗收 2）：手機 20px、電腦 14px 的間隙目標（下限 18px／12px），
    // 舞台還沒量到就沿用初值；tiltK 是電腦版俯角（拖曳上下／↑↓鍵改）。
    let tiltK = 1; // 電腦版俯角係數（看板 #311 驗收 11）：上下拖曳／↑↓鍵改，0.75–1.05。
    const liveOpts = () => {
      const st = el.querySelector ? el.querySelector('.ag-stage') : null;
      const w = st && typeof st.getBoundingClientRect === 'function' ? st.getBoundingClientRect().width : 0;
      if (!w) return { portrait: initialOpts.portrait, gapPct: initialOpts.gapPct, tiltK };
      const portrait = w <= 520;
      return { portrait, gapPct: (portrait ? 20 : 14) / w * 100, tiltK };
    };
    el.innerHTML = html(snap, data.importedAt ? '中樞收到：' + esc(day(data.importedAt) + ' ' + hhmm(data.importedAt)) : '', data.tasks || null, holder, mode, data.battery, { history: battHistory, portrait: portrait0 });
    const batt = battPre;
    const aside = el.querySelector('.ag-detail'), m = byId(snap);
    if (aside && typeof aside.setAttribute === 'function') aside.setAttribute('tabindex', '-1');
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) { const b = el.querySelector('.ag-replay'); if (b) b.style.display = 'none'; }
    let sel = null, returnPoint = null;
    // 宇宙 3D 軌道狀態（看板 #230）：orbit 是整幅星圖目前轉的角度；reduced-motion 時凍結在起始角；
    // holder 換人動畫進行時軌道先停，等動畫播完再接著轉；dead 是掛載點卸載後停掉 rAF／定時器。
    // 起始角（看板 #311 驗收 11）：有進行中的卡時挑重疊最少的那一刻（bestOrbitOffset）；沒有卡時 0。
    let orbit = kindModeOn(data.tasks) ? bestOrbitOffset(snap, holder, data.tasks, initialOpts) : 0, suppressUntil = 0, holderAnimating = false, dead = false;
    const items = () => taskItems(data.tasks) || [];
    const holderItems = holder => {
      if (holder === 'overflow') { const elx = el.querySelector('.ag-toverflow');
        const ids = elx && elx.dataset && elx.dataset.ids ? elx.dataset.ids.split(',') : [];
        return items().filter(t => ids.includes(String(t.id))); }
      return items().filter(t => isOpenTask(t) && (m[taskHolder(t)] ? taskHolder(t) : 'commander') === holder);
    };
    const show = (kind, v) => {
      el.querySelectorAll('.is-sel').forEach(x => x.classList.remove('is-sel'));
      if (kind === 'node' && m[v]) { aside.innerHTML = nodeDetail(snap, m[v], data.tasks); mark('.ag-node[data-v="' + v + '"]'); }
      else if (kind === 'link' && snap.links[+v]) { aside.innerHTML = linkDetail(snap, snap.links[+v]); mark('.ag-link[data-link="' + (+v) + '"]'); }
      else if (kind === 'fly') { aside.innerHTML = flywheelDetail(snap); mark('.ag-flychip'); }
      else if (kind === 'battery') { aside.innerHTML = batteryDetail(snap, batt, mode, battHistory); mark('.ag-batt'); }
      else if (kind === 'task') { const t = items().find(x => String(x.id) === String(v));
        if (t) { aside.innerHTML = taskDetailHtml(t, Date.now(), mode, holder); mark('.ag-tcard[data-v="' + v + '"]'); } else aside.innerHTML = overviewDetail(snap, holder, mode, taskItems(data.tasks)); }
      else if (kind === 'taskmore') { aside.innerHTML = taskMoreDetailHtml(v, holderItems(v), Date.now(), mode, holder);
        mark('.ag-tmore[data-holder="' + v + '"]'); }
      else aside.innerHTML = overviewDetail(snap, holder, mode, taskItems(data.tasks));
      sel = [kind, v];
      alignAside(el); // 明細換了內容也重新對齊（#237：總攬欄與星圖同高）
      // 開著的任務明細記在模組層級：背景重畫、從看板返回後還開著（那張任務還在的話）
      replayState.openTask = kind === 'task' ? v : null;
      replayState.openHolder = kind === 'taskmore' ? v : null;
    };
    const mark = s => { const x = el.querySelector(s); if (x) x.classList.add('is-sel'); };
    // 值班換人：中心恆星的身分跟著換，不等整頁重讀（看板 #230 第 1 條）。中心圓的 aria、
    // 名稱後綴、總覽的值班列與點開的詳情都從新的 holder 算；snap.holder 也同步，詳情才不會寫舊人。
    const refreshHolderMarks = next => {
      snap.holder = next;
      el.querySelectorAll('.ag-node').forEach(n => {
        const id = n.getAttribute('data-v'), on = id === next, node = m[id];
        n.classList.toggle('is-holder', on);
        if (node && typeof n.setAttribute === 'function') n.setAttribute('aria-label', aria(node) + (on ? ' 總指揮/值班' : ''));
      });
      el.querySelectorAll('.ag-name').forEach(nm => {
        const id = nm.getAttribute('data-x'), node = m[id];
        if (!node) return;
        const on = id === next, b = nm.querySelector('b');
        nm.classList.toggle('is-holder-name', on);
        if (b) b.textContent = node.label + (on ? ' 總指揮/值班' : '');
      });
      if (sel && sel[0] === 'overview') show('overview');
      else if (sel && sel[0] === 'node') show('node', sel[1]);
    };
    // 明細標題帶進畫面（讓開 52px 頂列）；已經在畫面內就不捲，畫面不亂跳
    const revealDetail = () => {
      if (!aside || typeof aside.getBoundingClientRect !== 'function') return;
      const r = aside.getBoundingClientRect(), vh = window.innerHeight || 800;
      // 第一列底邊超出畫面就捲（第七次驗收 B），明細上緣捲到 y=64
      const row = aside.querySelector ? aside.querySelector('.ag-trow') : null;
      const rowBottom = row && typeof row.getBoundingClientRect === 'function'
        ? row.getBoundingClientRect().bottom : null;
      if (r.top < 64 || r.top > vh - 120 || (rowBottom !== null && rowBottom > vh - 8))
        scrollToY(scrollY() + r.top - 64);
      if (typeof aside.focus === 'function') aside.focus({ preventScroll: true });
    };
    const goBack = () => {
      show('overview');
      if (!returnPoint) return;
      const target = el.querySelector(returnPoint.selector);
      if (target && typeof target.getBoundingClientRect === 'function') {
        scrollToY(scrollY() + target.getBoundingClientRect().top - returnPoint.top);
        if (typeof target.focus === 'function') target.focus({ preventScroll: true });
      } else scrollToY(returnPoint.y);
      returnPoint = null;
    };
    const onClick = e => {
      if (Date.now() < suppressUntil) { suppressUntil = 0; return; } // 剛拖曳完的那一下點按不算點節點
      const board = e.target && e.target.closest ? e.target.closest('a[href="#tasks"]') : null;
      if (board && board.tagName === 'A' && el.contains(board)) {
        // 去看板前記下位置與開著的任務；瀏覽器返回時還原、不重播
        try { window.sessionStorage.setItem('agents-constellation-return', JSON.stringify(
          { y: scrollY(), task: replayState.openTask, at: Date.now() })); } catch (err) { /* 私密模式等 */ }
        return;
      }
      const t = e.target && e.target.closest ? e.target.closest('[data-ag]') : null;
      if (!t || !el.contains(t)) return;
      const kind = t.getAttribute('data-ag'), v = t.getAttribute('data-v');
      if (kind === 'replay') { if (!reduced) replay(true); return; } // 重播不換明細；減少動態時鈕已收起
      if (kind === 'back') { goBack(); return; }
      if (kind === 'tflow') { const f = el.querySelector('.ag-tflow');
        if (f && typeof f.scrollIntoView === 'function') f.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
        return; }
      if ((kind === 'task' || kind === 'taskmore') && typeof t.getBoundingClientRect === 'function') {
        returnPoint = { y: scrollY(), top: t.getBoundingClientRect().top,
          selector: (t.classList.contains('ag-trow') ? '.ag-trow' : t.classList.contains('ag-tmore') ? '.ag-tmore' : '.ag-tcard') +
            '[data-v="' + v + '"]' };
      }
      if (clickAction(sel, kind, v) === 'overview') show('overview'); else show(kind, v);
      if (kind === 'task' || kind === 'taskmore') revealDetail();
    };
    el.addEventListener('click', onClick);
    // 說明浮窗（Hank #237）：hover/focus 顯示、移開/失焦隱藏、click 釘住／再點關閉、點外關閉、Esc 關閉。
    // 浮窗在 aside 裡，每次 show() 重畫後按鈕會換新，事件用委派（不綁在按鈕本體上）。
    const tipPair = () => { const b = el.querySelector('.ag-info'); if (!b) return null; const tip = el.querySelector('.ag-tip'); return tip ? { btn: b, tip } : null; };
    const tipPinned = p => p.btn.getAttribute && p.btn.getAttribute('data-pinned') === '1';
    const tipTarget = e => (e.target && e.target.closest ? e.target.closest('.ag-info') : null);
    const onTipOver = e => { const p = tipPair(); if (!p) return;
      if (e.type === 'mouseover' && tipTarget(e)) tipShow(p.btn, p.tip);
      else if (e.type === 'mouseout' && tipTarget(e) && !tipPinned(p)) tipHide(p.btn, p.tip); };
    const onTipFocus = e => { const p = tipPair(); if (!p) return; if (tipTarget(e)) tipShow(p.btn, p.tip); };
    const onTipBlur = e => { const p = tipPair(); if (!p || tipPinned(p)) return; if (tipTarget(e)) tipHide(p.btn, p.tip); };
    const onTipClick = e => { const p = tipPair(); if (!p) return;
      if (tipTarget(e)) { if (tipPinned(p)) tipHide(p.btn, p.tip); else tipShow(p.btn, p.tip, true); return; }
      if (tipPinned(p) && !(e.target && e.target.closest && e.target.closest('.ag-tip'))) tipHide(p.btn, p.tip); };
    const onTipKey = e => { if (e.key !== 'Escape') return; const p = tipPair(); if (p) tipHide(p.btn, p.tip); };
    const onTipDocClick = e => { const p = tipPair(); if (!p || !tipPinned(p)) return;
      if (el.contains && !el.contains(e.target)) tipHide(p.btn, p.tip); };
    el.addEventListener('mouseover', onTipOver);
    el.addEventListener('mouseout', onTipOver);
    el.addEventListener('focusin', onTipFocus);
    el.addEventListener('focusout', onTipBlur);
    el.addEventListener('keydown', onTipKey);
    if (doc && typeof doc.addEventListener === 'function') doc.addEventListener('click', onTipDocClick);
    // 還原：從看板返回（sessionStorage）優先，其次背景重畫前開著的明細
    let restoreY = redrawY, fromBoard = false;
    try {
      const saved = JSON.parse(window.sessionStorage.getItem('agents-constellation-return') || 'null');
      if (saved && Date.now() - saved.at < 30 * 60000) {
        if (saved.task != null) replayState.openTask = saved.task;
        restoreY = saved.y; fromBoard = true; // 暫存等真的還原完才刪（第五次驗收第 7 點）
      }
    } catch (err) { /* 沒有 sessionStorage 就跳過 */ }
    if (replayState.openTask != null && items().some(t => String(t.id) === String(replayState.openTask))) {
      show('task', replayState.openTask);
    } else if (replayState.openHolder && holderItems(replayState.openHolder).length) {
      show('taskmore', replayState.openHolder);
    } else show('overview');
    settle(el);
    // 首幀排卡跟首幀渲染同一套版面（直立／橫向同 portrait0、間隙同 layout 預設，見上）；實量間隙目標由第一個 tick／reduced 修正接手。
    let cardSpots = placeCards(el, snap, data.tasks, holder, orbit, { portrait: portrait0, tiltK: 1 });
    if (fromBoard) {
      // hub-app.js 換頁 render() 之後還會 scrollTo(0,0)，蓋掉這裡的還原：
      // 等下一個畫格（它捲完）再還原，還原成功才刪暫存。
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          if (Math.abs(scrollY() - restoreY) > 2) scrollToY(restoreY);
          try { window.sessionStorage.removeItem('agents-constellation-return'); } catch (err) { /* 略 */ }
        });
      } else if (Math.abs(scrollY() - restoreY) > 2) scrollToY(restoreY);
    } else if (restoreY != null && Math.abs(scrollY() - restoreY) > 2) scrollToY(restoreY);
    // 流動動畫：進頁重播最近 60 分鐘任務事件；背景重畫只播新事件（replayState），
    // 手動按重播整段播；reduced-motion 直接停在終點不飛。
    function replay(manual) {
      if (reduced) return;
      const stage = el.querySelector('.ag-stage');
      if (!stage || typeof stage.appendChild !== 'function') return;
      const W = stage.clientWidth || 780, nodes = stageNodes(snap, W, null, holder, orbit, data.tasks, liveOpts());
      const all = replaySteps(items(), Date.now()).slice(-24);
      const steps = manual ? all : freshReplaySteps(all);
      markReplayed(all);
      replayPlan(steps, cardSpots, nodes, W).forEach(step => {
        const fly = doc.createElement('span');
        fly.className = 'ag-tfly';
        fly.innerHTML = '#' + esc(step.id) + (step.check
          ? ' <svg class="ag-tcheck" viewBox="0 0 12 12" aria-hidden="true"><polyline points="2,6.5 5,9.5 10,2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>' : '');
        fly.style.left = (step.from.x / W * 100).toFixed(2) + '%'; fly.style.top = (step.from.y / W * 100).toFixed(2) + '%';
        fly.style.opacity = '0';
        stage.appendChild(fly);
        // 直立舞台：dx 已是實量 px，dy 是方形單位（y/100×寬），實量要 ×高／寬（橫向＝1，不變）。
        const sr = typeof stage.getBoundingClientRect === 'function' ? stage.getBoundingClientRect() : null;
        const arY = sr && sr.height && sr.width ? sr.height / sr.width : 1;
        const dx = step.target.x - step.from.x, dy = (step.target.y - step.from.y) * arY;
        if (typeof fly.animate === 'function') {
          fly.animate([{ transform: 'translate(-50%,-50%)', opacity: 0 },
            { transform: 'translate(calc(-50% + ' + dx * 0.6 + 'px), calc(-50% + ' + dy * 0.6 + 'px))', opacity: 1, offset: 0.6 },
            { transform: 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))', opacity: step.to === 'accepted' ? 0 : 1 }],
            { duration: step.duration, delay: step.delay, easing: 'cubic-bezier(.2,.8,.2,1)', fill: step.fill })
            .finished.then(() => fly.remove()).catch(() => fly.remove());
        } else fly.remove();
      });
    }
    replay(false);
    // ---- 宇宙 3D：星空畫布＋全景慢速繞行＋拖曳旋轉（看板 #230，Hank #183/#187）------------------
    // 軌道：整幅星圖以中心為軸慢轉（360 度／6 分鐘），節點、連線、標籤、飛輪標籤跟著同一角度走，
    // 相對位置不變；每 3 秒重排一次名稱與任務小卡（邊界與重疊跟著轉）。reduced-motion 時不轉、
    // 不綁拖曳，畫面靜止但完整可讀、可點。畫布與節點位置每幀由同一個角度算，兩處同一套。
    const stage = el.querySelector('.ag-stage');
    const ORBIT_DEG_PER_MS = 360 / 360000; // 6 分鐘一圈
    const agentCount = snap.nodes.filter(n => n.kind === 'agent').length;
    let lastT = 0, lastPlace = 0, orbitRaf = 0, dragState = null;
    const paint = () => {
      if (!stage || typeof stage.getBoundingClientRect !== 'function') return;
      const r = stage.getBoundingClientRect();
      if (r.width > 0) paintSpace(stage.querySelector('.ag-space'), orbit, r.width, r.height);
    };
    // 名稱貼在哪一側跟著角度走：Agent 9 個以上時字貼在圓朝中心的那一側，轉到哪一邊就換到哪一邊；
    // 平台／工具的字照舊只在上下兩邊（太靠下緣放上方）。
    const syncCaps = pos => {
      el.querySelectorAll('.ag-name').forEach(nm => {
        const id = nm.getAttribute('data-x'), p = pos[id], node = m[id];
        if (!p || !node || typeof nm.classList === 'undefined') return;
        const cap = node.kind === 'agent'
          ? (p.holder ? { k: 't', ox: 0, oy: 0 } : capOf(Math.atan2(p.y - 50, p.x - 50) * 180 / Math.PI, p.d, agentCount > 8)) // 畫面角度，字才指著中心（見 layout）
          : { k: p.y + p.d / 2 + 3.5 > 100 ? 'b' : 't', ox: 0, oy: 0 };
        const cur = 'c-' + cap.k;
        if (!nm.classList.contains(cur)) {
          nm.classList.remove('c-t', 'c-b', 'c-l', 'c-r', 'c-tl', 'c-tr', 'c-bl', 'c-br');
          nm.classList.add(cur);
        }
        if (nm.style && typeof nm.style.setProperty === 'function') {
          nm.style.setProperty('--ox', cap.ox.toFixed(2) + 'cqw');
          nm.style.setProperty('--oy', cap.oy.toFixed(2) + 'cqw');
        }
      });
    };
    // 飛輪標籤跟著第一條軌道轉（被 arrange 移到角落時位置由 CSS 固定，不動它）。
    const moveFlyChip = pos => {
      const fly = el.querySelector('.ag-flychip');
      if (!fly || !fly.classList || typeof fly.classList.contains !== 'function') return;
      if (fly.classList.contains('at-tl') || fly.classList.contains('at-bl') || fly.classList.contains('at-br')) return;
      const ring = snap.nodes.filter(n => n.kind === 'agent').map(n => pos[n.id]).filter(Boolean);
      if (!ring.length) return;
      const oa = v => (typeof v === 'number' ? v : -90);
      const a = ring.length > 1 ? (oa(ring[0].oa) + oa(ring[1].oa)) / 2 : oa(ring[0].oa) + 30;
      const o = (pos.orbits && pos.orbits[0]) || { r: 26, tilt: TILT, rot: 0 };
      const p = orbitPoint(a, o.r, o);
      fly.style.left = p.x.toFixed(2) + '%';
      fly.style.top = p.y.toFixed(2) + '%';
    };
    const applyOrbit = () => {
      const pos = layout(snap, holder, orbit, data.tasks, liveOpts());
      applyPos(el, snap, pos);
      syncCaps(pos);
      moveFlyChip(pos);
      paint();
    };
    const tick = t => {
      if (dead) return;
      const now = typeof t === 'number' ? t : Date.now();
      if (lastT && !dragState && !holderAnimating) orbit = (orbit + (now - lastT) * ORBIT_DEG_PER_MS) % 360;
      lastT = now;
      if (!holderAnimating) applyOrbit();
      // 每 3 秒重排一次名稱與任務小卡：跟著同一幀走，不另開計時器。
      if (now - lastPlace >= 3000) { lastPlace = now; settle(el); cardSpots = placeCards(el, snap, data.tasks, holder, orbit, liveOpts()); }
      if (typeof window.requestAnimationFrame === 'function') orbitRaf = window.requestAnimationFrame(tick);
    };
    const angleOfEvent = e => {
      const r = stage.getBoundingClientRect();
      return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180 / Math.PI;
    };
    const onPointerDown = e => {
      if (e.button !== undefined && e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('[data-ag], button, a')) return; // 點節點／標籤時不拖曳
      dragState = { last: angleOfEvent(e), x: e.clientX, y: e.clientY, moved: 0 };
      stage.classList.add('is-drag');
      if (e.pointerId !== undefined && typeof stage.setPointerCapture === 'function') {
        try { stage.setPointerCapture(e.pointerId); } catch (err) { /* 指標不在舞台上 */ }
      }
    };
    const onPointerMove = e => {
      if (!dragState) return;
      const a = angleOfEvent(e), d = dragDelta(dragState.last, a);
      const dx = e.clientX - dragState.x, dy = e.clientY - dragState.y;
      dragState.last = a;
      dragState.moved += Math.hypot(dx, dy);
      dragState.x = e.clientX; dragState.y = e.clientY;
      // 拖曳（看板 #311 驗收 11）：左右轉方向；明顯上下拖曳（電腦版）改俯角——往下拉更圓（俯視）、往上推更扁（側視），
      // 每次最多 ±0.02、範圍 0.75–1.05；手機版上下照常捲頁面（CSS touch-action: pan-y，拖曳不劫持）。
      if (Math.abs(dy) > 1.5 * Math.abs(dx) && Math.abs(dy) > 4 && !liveOpts().portrait) {
        tiltK = Math.min(1.05, Math.max(0.75, tiltK + Math.sign(dy) * 0.02));
        applyOrbit();
        return;
      }
      orbit = ((orbit + d) % 360 + 360) % 360;
      lastT = 0; // 下一幀重新取 rAF 時間，不用 Date.now() 的 epoch 基準。
      applyOrbit();
    };
    const onPointerUp = () => {
      if (!dragState) return;
      if (dragState.moved > 6) suppressUntil = Date.now() + 500; // 剛拖曳完 500ms 內的點按不算點節點
      dragState = null;
      stage.classList.remove('is-drag');
    };
    const onStageKey = e => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        // 電腦版 ↑↓ 改俯角（看板 #311 驗收 11）：↓ 更圓（俯視）、↑ 更扁（側視），每次 ±0.05、範圍 0.75–1.05。
        if (typeof e.preventDefault === 'function') e.preventDefault();
        tiltK = Math.min(1.05, Math.max(0.75, tiltK + (e.key === 'ArrowDown' ? 0.05 : -0.05)));
        lastT = 0;
        applyOrbit();
        return;
      }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      orbit = ((orbit + (e.key === 'ArrowLeft' ? -15 : 15)) % 360 + 360) % 360;
      lastT = 0; // 下一幀重新取 rAF 時間，不用 Date.now() 的 epoch 基準。
      applyOrbit();
    };
    if (stage) {
      // tabindex 與 aria-label 已由 html() 直接寫在 stage 開標籤上，這裡不再重設。
      if (!reduced && typeof stage.addEventListener === 'function') {
        const lg = el.querySelector('.ag-legend');
        // 圖例是 HTML（<br> 換行，看板 #311）：用節點附加，不用 textContent +=（會把 <br> 攤成純文字）。
        if (lg) {
          if (doc && typeof doc.createTextNode === 'function') lg.appendChild(doc.createTextNode('・拖曳空白處可旋轉視角'));
          else if (typeof lg.textContent === 'string') lg.textContent += '・拖曳空白處可旋轉視角';
        }
        stage.addEventListener('pointerdown', onPointerDown);
        stage.addEventListener('pointermove', onPointerMove);
        stage.addEventListener('pointerup', onPointerUp);
        stage.addEventListener('pointercancel', onPointerUp);
        stage.addEventListener('keydown', onStageKey);
      }
    }
    paint();
    // reduced-motion（看板 #311 驗收 11）：不轉、沒有 rAF，所以首幀按實量舞台寬再排一次（直立／橫向與間隙目標
    // 都按真實寬），之後就靜止。沒有 rAF 的假環境裡 tick 從來不跑，同樣靠這一行把初值修正。
    if (reduced || typeof window.requestAnimationFrame !== 'function') {
      const pos0 = layout(snap, holder, orbit, data.tasks, liveOpts());
      applyPos(el, snap, pos0); syncCaps(pos0); moveFlyChip(pos0);
    }
    if (!reduced && typeof window.requestAnimationFrame === 'function') {
      orbitRaf = window.requestAnimationFrame(tick);
    }
    // holder 換人動畫：已知 holder 且與上次不同才播；未知就讀既有 /seat（唯讀、呈現層），
    // 拿到後若與畫面不同就動畫移至正中間。讀不到/空席/不在清單：維持原版面不出錯。
    const settleHolder = next => {
      const changed = next !== holder;
      seatState.holder = next;
      if (!changed) return;
      const from = holder; holder = next;
      refreshHolderMarks(next);
      if (reduced) { applyPos(el, snap, layout(snap, next, orbit, data.tasks, liveOpts())); settle(el); cardSpots = placeCards(el, snap, data.tasks, holder, orbit, liveOpts()); return; }
      holderAnimating = true;
      animateHolder(el, snap, from, next, () => { holderAnimating = false; settle(el); cardSpots = placeCards(el, snap, data.tasks, holder, orbit, liveOpts()); }, orbit, data.tasks, liveOpts());
    };
    if (holder !== undefined) {
      if (prevHolder !== undefined && prevHolder !== holder && !reduced) {
        animateHolder(el, snap, prevHolder, holder, () => { settle(el); cardSpots = placeCards(el, snap, data.tasks, holder, orbit, liveOpts()); }, orbit, data.tasks, liveOpts());
      }
      seatState.holder = holder;
    }
    const onResize = () => { settle(el); cardSpots = placeCards(el, snap, data.tasks, holder, orbit, liveOpts()); paint(); };
    if (typeof window.addEventListener === 'function') window.addEventListener('resize', onResize);
    return () => { dead = true;
      if (typeof window.cancelAnimationFrame === 'function' && orbitRaf) window.cancelAnimationFrame(orbitRaf);
      el.removeEventListener('click', onClick);
      el.removeEventListener('mouseover', onTipOver);
      el.removeEventListener('mouseout', onTipOver);
      el.removeEventListener('focusin', onTipFocus);
      el.removeEventListener('focusout', onTipBlur);
      el.removeEventListener('keydown', onTipKey);
      if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('click', onTipDocClick);
      if (stage && typeof stage.removeEventListener === 'function') {
        stage.removeEventListener('pointerdown', onPointerDown);
        stage.removeEventListener('pointermove', onPointerMove);
        stage.removeEventListener('pointerup', onPointerUp);
        stage.removeEventListener('pointercancel', onPointerUp);
        stage.removeEventListener('keydown', onStageKey);
      }
      if (typeof window.removeEventListener === 'function') window.removeEventListener('resize', onResize); };
  }
  window.HubAgents = { mount, layout, RENDER, STATUS, LINK, flowDur, big, extraOf, batteryOf, batteryHtml, batteryDetail, batteryTone, batteryLabel, batteryShown, batteryForecast, batteryTrendHtml, batteryTrendSection, batteryVerdict, taskHolder, taskTone, taskWaiting, taskSummary, taskRowHtml, groupTaskCards, sortTaskFlow, replaySteps, placeTaskCards, stageNodes, taskCardsHtml, taskFlowHtml, taskDetailHtml, pageHtml: html, clickAction, replayPlan, freshReplaySteps, markReplayed, taskMoreDetailHtml, holderShort, counts, overviewDetail, overviewFeedHtml, overviewMeasure, alignAside, tipShow, tipHide, nodeDetail, rowTitle, animateHolder, seatState, rotatePoint, dragDelta, centerStar, spaceStars, paintSpace, sizeTier, sizeBucket, satCount, sats, isHot, orbitOf, orbitPoint, orbits: ORBITS, outerOrbits: OUTER_ORBITS, innerOrbits: INNER_ORBITS, perspective: { tilt: TILT, far: SCALE_FAR, near: SCALE_NEAR }, portraitAr: PORTRAIT_AR, workKindOf, kindModeOn, KIND_ORBIT, WORK_KIND_LABEL, SIZE_FORMULA, legendHtml, commPerHour, maxCommPerHour, commRadiusFactor, usageArcTone, isCharging, isRinged, namePriority, pairArcs, spacingOf, minGapPx, bestOrbitOffset };
})();
