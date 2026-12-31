/* global window, document, location, fetch */
/* Muse 共好圈 Hank 管理總表（看板 #949，照 #938 目標圖 11327～11330）。
   私人頁：資料全走 /api/aihankapps/hub/coop-admin/*，後端強制驗權；
   前端隱藏按鈕只是體驗。無黃框；「扣回 10 點：原因」「超過一天還沒審」白話。 */
(function () {
  'use strict';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var TYPE = { grant: '入會／每月點數', feedback: '合格回饋', reserve: '投稿預留', spend: '投稿扣點', release: '退回預留', reversal: '扣回', refund: '退回點數', forfeit: '退出，點數作廢' };
  // 後端的狀態代碼一律寫成白話；沒列到的寫「其他狀態」，不把英文代碼放上畫面
  var SUBMISSION = { queued: '等 muse-1 看過', approved: '已刊出', rejected: '已退回', cancelled_left: '退出社團，已取消', cancelled_reversal: '已取消，點數還他了' };
  var APPEAL = { appeal_pending: '等處理' };
  var APPEAL_KIND = { self: '回饋自己的作品', mutual: '兩個人固定互相回饋' };
  var plain = function (map, v) { return map[v] || '其他狀態'; };
  var state = { data: null, showNormal: false, showLeft: false, group: null, detail: null, rename: null, unhalt: null, reviewOpen: {}, generation: 0 };

  function api(path, opts) {
    return fetch('/api/aihankapps/hub/coop-admin' + path, Object.assign({ credentials: 'same-origin' }, opts || {}))
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); });
  }
  // 更新時間一律台北時間：今天只寫「更新 16:20」，跨日寫「更新 12/25 22:30」
  function taipeiParts(d) {
    var p = {};
    new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d).forEach(function (x) { p[x.type] = x.value; });
    return p;
  }
  // 完整時間也用台北時間：2026-12-20 09:00
  function timeText(iso) {
    var d = new Date(iso);
    return isNaN(d) ? String(iso || '') : new Date(d.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
  }
  function updatedText(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '更新 ' + String(iso).slice(0, 16).replace('T', ' ');
    var p = taipeiParts(d), today = taipeiParts(new Date());
    var hm = p.hour + ':' + p.minute;
    return '更新 ' + (p.month === today.month && p.day === today.day ? hm : p.month + '/' + p.day + ' ' + hm);
  }
  function deltaText(e) {
    if (e.type === 'reversal') return '扣回 ' + Math.abs(e.delta) + ' 點' + (e.reason ? '：' + e.reason : '');
    var sign = (e.type === 'reserve' || e.type === 'spend' || e.type === 'forfeit') ? '-' : (e.delta >= 0 ? '+' : '');
    return sign + e.delta + ' 點';
  }
  // 臉書幾人、為什麼跟會員數不一樣（看板 #1337）；接力還沒寫過分項就只寫會員數
  function groupHtml(members) {
    var S = window.HubSocial, g = state.group && S && S.groupText ? S.groupText(state.group, members) : null;
    if (!g) return '<div class="coop-group">會員 ' + members + ' 人</div>';
    return '<div class="coop-group">臉書 ' + g.total + ' 人：' + esc(g.parts.join('・')) + '（臉書人數 ' + esc(S.when(g.at, Date.now())) + ' 看過）</div>';
  }
  function summaryHtml(s, mine) { // mine＝下面有幾張要 Hank 處理的社員卡
    var late = s.pendingOver24h == null ? s.pendingFeedback : s.pendingOver24h;
    // 有事的才用紅字；停著時寫得出下一步，帳本對不起來就不寫「可以恢復」
    var item = function (hot, text) { return hot ? '<span class="coop-alert">' + text + '</span>' : text; };
    var book = s.halted ? '給點和核可停著，' + (s.unresolvedReversals ? '還有 ' + s.unresolvedReversals + ' 筆扣不下去' : s.reconcileDiff ? '對帳差 ' + s.reconcileDiff + ' 筆' : '可以恢復了')
      : s.reconcileOk ? '今天對帳一致' : '對帳差 ' + s.reconcileDiff + ' 筆';
    var busy = mine || s.appeals || late || s.halted || !s.reconcileOk;
    if (!busy && !s.needsAttention && !s.queuedSubmissions) return '<div class="coop-summary coop-ok"><div>今天沒有要你處理的</div>' + groupHtml(s.members) + '</div>';
    return '<div class="coop-summary"><div class="coop-summary-title">' + (busy ? '今天要你處理' : '今天沒有要你處理的') + '</div>'
      + '<div>' + item(s.appeals, '申訴 ' + s.appeals + ' 件') + '・' + item(s.halted || !s.reconcileOk, book) + '</div>'
      + '<div>' + item(late, (s.pendingOver24h == null ? '待審回饋 ' : '超過一天還沒審 ') + late + ' 則') + '</div>'
      + groupHtml(s.members) + '<div>排隊投稿 ' + s.queuedSubmissions + ' 篇</div></div>';
  }
  // 停核時：卡在哪幾筆、怎麼解除。按鈕只有 Hank 和 Mac 看得到（真正的權限在後端）
  var CAN_UNHALT = { hank: 1, mac_readonly: 1 };
  function unhaltButton(action, entryId, text) {
    var u = state.unhalt, busy = u && u.saving;
    return '<button type="button" class="coop-unhalt" data-unhalt="' + action + '" data-entry="' + esc(entryId) + '"' + (busy ? ' disabled' : '') + '>' + text + '</button>';
  }
  function haltHtml(d) {
    var s = d.summary, list = s.unresolvedList || [], can = CAN_UNHALT[d.role];
    if (!s.halted) return '';
    return '<section class="coop-halt"><h3>給點和核可都停著</h3>'
      + (list.length ? '<p>下面這幾筆要扣回，但他的點數不夠。先取消這筆扣回，全部處理完再恢復。</p>' : s.reconcileDiff ? '<p>帳本有 ' + s.reconcileDiff + ' 筆對不起來，查清楚再恢復。</p>' : '<p>扣不下去的都處理完了，可以恢復。</p>')
      + list.map(function (u) {
        return '<div class="coop-card"><b>' + esc(u.displayName) + '</b> 要扣 ' + u.needed + ' 點，他只剩 ' + u.available + ' 點'
          + (u.reason ? '<div class="coop-meta">扣回的原因：' + esc(u.reason) + '</div>' : '')
          + (can ? unhaltButton('cancel', u.entryId, '取消這筆扣回') : '') + '</div>';
      }).join('')
      + (can && !list.length ? unhaltButton('resume', '', '恢復給點和核可') : '')
      + (state.unhalt && state.unhalt.message ? '<p class="coop-rename-msg" role="alert">' + esc(state.unhalt.message) + '</p>' : '') + '</section>';
  }
  function staffHtml(staff) {
    if (!staff) return '';
    return '<p class="coop-role">執行 ' + esc(staff.reviewer) + '・代班 ' + esc(staff.deputy || '沒有') + '・值班 ' + esc(staff.supervisor || '沒有') + '・核對 ' + esc(staff.auditor || '沒有') + '</p>';
  }
  // 改名稱：只有後端允許的身分看得到（真正的權限在後端），點了在那一列下面展開
  var CAN_RENAME = { hank: 1, supervisor: 1, mac_readonly: 1, reviewer: 1 };
  function renameForm(m) {
    var r = state.rename;
    if (!r || r.memberId !== m.memberId) return '';
    return '<form class="coop-rename-form" data-rename-form><label>新名稱（公開總榜會看到，不要放平台帳號）'
      + '<input name="displayName" maxlength="60" required value="' + esc(r.displayName) + '"></label>'
      + '<label>為什麼要改<input name="reason" maxlength="200" required value="' + esc(r.reason) + '"></label>'
      + (r.message ? '<p class="coop-rename-msg" role="alert">' + esc(r.message) + '</p>' : '')
      + '<div class="coop-rename-btns"><button type="submit"' + (r.saving ? ' disabled' : '') + '>' + (r.saving ? '存檔中' : '存檔') + '</button>'
      + '<button type="button" data-rename-cancel>取消</button></div></form>';
  }
  function memberRow(m) {
    var can = state.data && CAN_RENAME[state.data.role] && !m.left;
    return '<div class="coop-row-wrap' + (can ? ' coop-can-rename' : '') + '">' + memberButton(m)
      + (can ? '<button type="button" class="coop-rename" data-rename="' + esc(m.memberId) + '" aria-label="改名稱：' + esc(m.displayName) + '">改名稱</button>' : '')
      + '</div>' + renameForm(m);
  }
  function memberButton(m) {
    return '<button type="button" class="coop-row' + (m.needsAttention ? ' coop-attn' : '') + '" data-member="' + esc(m.memberId) + '">'
      + '<span class="coop-name">' + esc(m.displayName) + ' <small>' + esc(m.memberCode) + '</small></span>'
      + '<span>可用 ' + m.available + '・預留 ' + m.reserved + '・回饋賺 ' + m.earned + (m.frozen ? '・點數凍結（三題逾期）' : '') + '</span>'
      + (m.attentionReason ? '<span class="coop-reason">' + esc(m.attentionReason) + ' &gt;</span>' : '')
      + '</button>';
  }
  function ledgerCard(e) {
    return '<div class="coop-card"><div><b>' + esc(e.displayName) + '</b> <small>' + esc(e.memberCode) + '</small> '
      + (e.type === 'reversal' ? '' : esc(TYPE[e.type] || e.type) + ' ') + esc(deltaText(e)) + '</div>'
      + '<div class="coop-meta">#' + e.id + ' · ' + esc(timeText(e.at))
      + (e.commentId ? ' · 原始回饋 ' + esc(e.commentId) : '') + (e.reviewer ? ' · 審核 ' + esc(e.reviewer) : '') + '</div></div>';
  }
  function render(el) {
    var d = state.data;
    if (!d) { el.innerHTML = '<p class="coop-empty">載入中…</p>'; return; }
    if (d.error) { el.innerHTML = '<p class="coop-empty">' + esc(d.error) + '</p>'; return; }
    // 申訴、點數異常要 Hank 處理，放黃框下面；其他（投稿）等 muse-1
    var isMine = function (m) { return m.needsAttention && (m.appeals > 0 || m.available < 0); };
    var mine = d.members.filter(isMine);
    var attn = d.members.filter(function (m) { return m.needsAttention && !isMine(m); });
    var normal = d.members.filter(function (m) { return !m.needsAttention && !m.left; });
    var left = d.members.filter(function (m) { return !m.needsAttention && m.left; });
    var ROLE = { hank: '身分：Hank（管理者）', supervisor: '身分：值班監督（唯讀）', mac_readonly: '身分：Mac（查核）', reviewer: '身分：執行', auditor: '身分：核對（只能看）' };
    var html = '<h2>Muse 共好圈（非官方）</h2>'
      + (ROLE[d.role] ? '<p class="coop-role">' + ROLE[d.role] + '</p>' : '') + staffHtml(d.summary.staff) + summaryHtml(d.summary, mine.length) + mine.map(memberRow).join('') + haltHtml(d);
    if (!d.members.length) html += '<p class="coop-empty">還沒有會員。</p>';
    if (attn.length) html += '<h3>等 muse-1 處理（點卡看明細）</h3>' + attn.map(memberRow).join('');
    if (normal.length) {
      html += '<button type="button" class="coop-toggle" data-toggle-normal>正常會員 ' + normal.length + ' 人（' + (state.showNormal ? '收起' : '展開') + '）</button>';
      if (state.showNormal) html += normal.map(memberRow).join('');
    }
    if (left.length) {
      html += '<button type="button" class="coop-toggle" data-toggle-left>已退出 ' + left.length + ' 人（' + (state.showLeft ? '收起' : '展開') + '）</button>';
      if (state.showLeft) html += left.map(memberRow).join('');
    }
    if (state.detail) {
      var m = state.detail;
      html += '<section class="coop-detail"><h3>' + esc(m.displayName) + '（' + esc(m.memberCode) + '）明細</h3>'
        + '<p>可用 ' + m.available + ' 點 · 預留 ' + m.reserved + ' 點 · 回饋賺 ' + m.earned + ' 點</p>'
        + (m.entries || []).map(ledgerCard).join('') + '</section>';
    }
    html += '<h3>投稿（看過時間與理由）</h3>' + ((d.submissions || []).map(function (x) {
      return '<div class="coop-card"><div><b>' + esc(x.displayName) + '</b> ' + esc(x.workId) + '・' + esc(x.host ? '主辦人投稿，不扣點' : plain(SUBMISSION, x.status)) + '</div>'
        + (x.approvedAt ? '<div class="coop-meta">' + esc(x.approvedBy || 'muse-1') + ' 看過 ' + esc(timeText(x.approvedAt)) + '・理由：' + esc(x.approveReason || '') + '</div>' : '')
        + (x.rejectReason ? '<div class="coop-meta">退回理由：' + esc(x.rejectReason) + '</div>' : '')
        + (x.sourceUrl ? '<div class="coop-meta">原始來源 ' + esc(x.sourceUrl) + (x.occurredAt ? '・原始時間 ' + esc(timeText(x.occurredAt)) : '') + '</div>' : '')
        + (x.sourceHistory || []).map(function (o) { return '<div class="coop-meta">' + esc(timeText(o.replacedAt)) + ' ' + esc(o.by) + ' 更正社團連結（' + esc(o.reason) + '），原本是 ' + esc(o.sourceUrl) + '</div>'; }).join('')
        + '</div>'; }).join('') || '<p class="coop-empty">尚無投稿。</p>');
    html += '<h3>申訴</h3>' + ((d.appeals || []).map(function (a) {
      return '<div class="coop-card">申訴 ' + esc(a.id) + '・' + esc(a.memberId) + '・' + esc(plain(APPEAL_KIND, a.kind)) + '・' + esc(plain(APPEAL, a.status)) + '</div>';
    }).join('') || '<p class="coop-empty">目前沒有申訴。</p>');
    html += '<h3>內部檢討：muse-1 各項進度（只有內部看得到）</h3><div class="coop-reviews">' + ((d.internalReview || []).map(function (x) {
      // 一類一行：名稱、來源、多久以前更新；全文點開看（Hank 12/27「把文字細節用極簡成圖像資訊」）
      return '<details class="coop-card coop-review"' + (state.reviewOpen[x.key] ? ' open' : '') + ' data-review="' + esc(x.key) + '"><summary><b>' + esc(x.label) + '</b>'
        + '<span class="coop-meta' + (x.updatedAt && Date.now() - Date.parse(x.updatedAt) > 12 * 3600 * 1000 ? ' is-old' : '') + '">' + (x.updatedAt ? esc(updatedText(x.updatedAt)) : '還沒有進度') + '</span></summary>'
        + '<div class="coop-review-text">' + esc(x.text || '還沒有進度') + '</div>'
        + '<div class="coop-meta">來源 #' + esc(x.sourceCard) + (x.text ? '・' + [...x.text].length + '/500 字' : '') + '</div></details>';
    }).join('') || '<p class="coop-empty">尚無內部檢討。</p>') + '</div>';
    html += '<h3>流水帳（每筆一張卡，不橫向捲動）</h3><div class="coop-ledger">' + d.ledger.map(ledgerCard).join('') + '</div>';
    el.innerHTML = html;
    el.querySelectorAll('[data-member]').forEach(function (b) {
      b.addEventListener('click', function () {
        var gen = state.generation;
        api('/members/' + encodeURIComponent(b.getAttribute('data-member'))).then(function (r) {
          if (gen !== state.generation) return; // 舊身分/舊頁回應失效
          state.detail = r.status === 200 ? (r.body.member || null) : null; render(el);
        });
      });
    });
    el.querySelectorAll('[data-review]').forEach(function (n) {
      n.addEventListener('toggle', function () { state.reviewOpen[n.getAttribute('data-review')] = n.open; });
    });
    el.querySelectorAll('[data-rename]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.rename = { memberId: b.getAttribute('data-rename'), displayName: '', reason: '', message: '', saving: false };
        render(el);
        var input = el.querySelector('[data-rename-form] input'); if (input) input.focus();
      });
    });
    var form = el.querySelector('[data-rename-form]');
    if (form) {
      form.addEventListener('submit', function (ev) { ev.preventDefault(); saveRename(el, form); });
      form.querySelector('[data-rename-cancel]').addEventListener('click', function () { state.rename = null; render(el); });
    }
    el.querySelectorAll('[data-unhalt]').forEach(function (b) {
      b.addEventListener('click', function () { unhalt(el, b.getAttribute('data-unhalt'), b.getAttribute('data-entry')); });
    });
    var l = el.querySelector('[data-toggle-left]');
    if (l) l.addEventListener('click', function () { state.showLeft = !state.showLeft; render(el); });
    var t = el.querySelector('[data-toggle-normal]');
    if (t) t.addEventListener('click', function () { state.showNormal = !state.showNormal; render(el); });
  }
  // 重新讀過之後，紅字講的那件事已經沒了就拿掉，不可以跟「可以恢復」同時出現
  function dropOldUnhaltMessage(s) {
    var u = state.unhalt, list = s.unresolvedList || [];
    if (!u || u.saving) return;
    var gone = u.action === 'cancel' ? !list.some(function (x) { return String(x.entryId) === String(u.entryId); })
      : u.code === 'unresolved_reversal' && !list.length;
    if (!s.halted || gone) state.unhalt = null;
  }
  function unhalt(el, action, entryId) {
    var gen = state.generation, u = { saving: true, message: '', action: action, entryId: entryId, code: null };
    if (state.unhalt && state.unhalt.saving) return;
    state.unhalt = u; render(el);
    var fail = function (message) {
      if (gen !== state.generation || state.unhalt !== u) return;
      u.saving = false; u.message = message; render(el);
    };
    api(action === 'cancel' ? '/ledger/' + encodeURIComponent(entryId) + '/cancel-reverse' : '/approvals/resume', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: action === 'cancel' ? '在管理總表取消這筆扣回' : '在管理總表恢復給點和核可' }) }).then(function (out) {
      if (gen !== state.generation || state.unhalt !== u) return;
      if (out.status === 200) { state.unhalt = null; load(el); return; }
      u.code = out.body.error || null;
      fail(out.body.message || (out.status === 403 ? '這個身分不能解除。' : '沒有存成功，還是停著。'));
      if (out.status === 404 || out.status === 409) load(el); // 畫面上的那幾筆可能舊了，重新讀
    }).catch(function () { fail('連線中斷，不確定有沒有存成功，請重新整理再看。'); });
  }
  function saveRename(el, form) {
    var gen = state.generation, r = state.rename;
    if (!r || r.saving) return;
    r.displayName = form.elements.displayName.value; r.reason = form.elements.reason.value; r.message = ''; r.saving = true;
    render(el);
    api('/members/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId: r.memberId, displayName: r.displayName, reason: r.reason }) }).then(function (out) {
      if (gen !== state.generation || state.rename !== r) return;
      if (out.status === 200) { state.rename = null; state.detail = null; load(el); return; }
      r.saving = false; r.message = out.body.message || (out.status === 403 ? '這個身分不能改名稱。' : '沒有存成功，名稱沒變。'); render(el);
    }).catch(function () {
      if (gen !== state.generation || state.rename !== r) return;
      r.saving = false; r.message = '連線中斷，不確定有沒有存成功，請重新整理看名稱。'; render(el);
    });
  }
  function load(el) {
    var gen = state.generation;
    Promise.all([api('/summary'), api('/roster'), api('/ledger'), api('/submissions'), api('/pending'), api('/internal-review')]).then(function (rs) {
      if (gen !== state.generation) return;
      // 全部來源成功才顯示內容；任一失敗明示不可用，不把未知當零（Dot 必修1）
      if (rs.some(function (r) { return r.status !== 200; })) {
        var denied = rs.some(function (r) { return r.status === 401 || r.status === 403; });
        if (state.social) state.social.setCoop(null, denied);
        state.data = { error: denied ? '這個身分看不到管理總表（後端已擋下）。'
          : '資料暫時不可用（部分來源讀取失敗），請稍後重新整理。' };
        render(el); return;
      }
      state.data = { role: rs[0].body.role, summary: rs[0].body.summary,
        members: rs[1].body.members || [], ledger: rs[2].body.ledger || [], internalReview: rs[5].body.internalReview || [],
        submissions: rs[3].body.submissions || [], appeals: rs[4].body.appeals || [], pending: rs[4].body.pending || [] };
      dropOldUnhaltMessage(state.data.summary);
      render(el);
      // 共好圈在等的（回饋、投稿、申訴）跟其他平台排在同一張「有人在等」
      if (state.social) {
        var s = state.data.summary, nameOf = {};
        state.data.members.forEach(function (m) { nameOf[m.memberId] = m.displayName; });
        state.social.setCoop({ members: s.members, busy: !!(s.needsAttention || s.halted || !s.reconcileOk), submissions: state.data.submissions, appeals: state.data.appeals,
          pending: state.data.pending.map(function (p) { return { at: p.at, displayName: nameOf[p.memberId] }; }) });
      }
    }).catch(function () {
      if (gen !== state.generation) return;
      state.data = { error: '資料暫時不可用，請稍後重新整理。' }; render(el);
    });
  }
  // 正式路由：hub-app VIEWS/VIEW 的 coop-admin 直接呼叫 mountView，
  // 入口/直接網址 #coop-admin/刷新/返回都走既有 parseHash+render。
  function mountView(viewEl) {
    const el = document.createElement('section');
    el.id = 'coop-admin-view'; el.className = 'coop-admin';
    viewEl.innerHTML = '';
    // 看板 #1205：上面是所有社群平台的總表，下面是共好圈原本的管理總表（欄位、按鈕、API 都沒有變）
    state.social = window.HubSocial ? window.HubSocial.mount(viewEl) : null;
    if (state.social) { const box = document.createElement('div'); box.id = 'so-coop'; box.appendChild(el); viewEl.appendChild(box); } else viewEl.appendChild(el);
    if (state.social && state.social.onGroup) state.social.onGroup(function (g) {
      var next = g || null; if (JSON.stringify(next) === JSON.stringify(state.group)) return;
      state.group = next;
      // 只換人數那一行，不整頁重畫，正在打的字和展開的地方不會不見
      var line = el.querySelector('.coop-group'); if (line && state.data && state.data.summary) line.outerHTML = groupHtml(state.data.summary.members);
    });
    state.generation += 1; state.data = null; state.detail = null; state.rename = null; state.unhalt = null; state.showNormal = false; state.showLeft = false; render(el); load(el);
    return function () { if (state.social) state.social.dispose(); state.social = null; };
  }
  window.HubCoopAdmin = { mountView, _render: render, _state: state, _deltaText: deltaText };
})();
