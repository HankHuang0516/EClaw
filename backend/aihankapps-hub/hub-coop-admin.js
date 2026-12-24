/* global window, document, location, fetch */
/* Muse 共好圈 Hank 管理總表（看板 #949，照 #938 目標圖 11327～11330）。
   私人頁：資料全走 /api/aihankapps/hub/coop-admin/*，後端強制驗權；
   前端隱藏按鈕只是體驗。無黃框；「扣回 10 點：原因」「超過一天還沒審」白話。 */
(function () {
  'use strict';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var TYPE = { grant: '入會／每月點數', feedback: '合格回饋', reserve: '投稿預留', spend: '投稿扣點', release: '退回預留', reversal: '扣回', refund: '退回投稿點數' };
  var state = { data: null, showNormal: false, detail: null };

  function api(path, opts) {
    return fetch('/api/aihankapps/hub/coop-admin' + path, Object.assign({ credentials: 'same-origin' }, opts || {}))
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); });
  }
  function deltaText(e) {
    if (e.type === 'reversal') return '扣回 ' + Math.abs(e.delta) + ' 點' + (e.reason ? '：' + e.reason : '');
    var sign = (e.type === 'reserve' || e.type === 'spend') ? '-' : (e.delta >= 0 ? '+' : '');
    return sign + e.delta + ' 點';
  }
  function summaryHtml(s) {
    if (!s.needsAttention && !s.queuedSubmissions) return '<div class="coop-summary coop-ok">今天沒有要你處理的事</div>';
    return '<div class="coop-summary"><div class="coop-summary-title">今天要你處理</div>'
      + '<div class="coop-alert">申訴 ' + s.appeals + ' 件・' + (s.reconcileOk ? '今天對帳一致' : '對帳差 ' + s.reconcileDiff + ' 筆') + '</div>'
      +  '<div class="coop-alert">' + (s.pendingOver24h == null ? '待審回饋 ' + s.pendingFeedback + ' 則' : '超過一天還沒審 ' + s.pendingOver24h + ' 則') + '</div>'
      + '<div>會員 ' + s.members + ' 人・排隊投稿 ' + s.queuedSubmissions + ' 篇</div></div>';
  }
  function memberRow(m) {
    return '<button type="button" class="coop-row' + (m.needsAttention ? ' coop-attn' : '') + '" data-member="' + esc(m.memberId) + '">'
      + '<span class="coop-name">' + esc(m.displayName) + ' <small>' + esc(m.memberCode) + '</small></span>'
      + '<span>可用 ' + m.available + '・預留 ' + m.reserved + '・回饋賺 ' + m.earned + '</span>'
      + (m.attentionReason ? '<span class="coop-reason">' + esc(m.attentionReason) + ' &gt;</span>' : '')
      + '</button>';
  }
  function ledgerCard(e) {
    return '<div class="coop-card"><div><b>' + esc(e.displayName) + '</b> <small>' + esc(e.memberCode) + '</small> '
      + (e.type === 'reversal' ? '' : esc(TYPE[e.type] || e.type) + ' ') + esc(deltaText(e)) + '</div>'
      + '<div class="coop-meta">#' + e.id + ' · ' + esc(String(e.at || '').slice(0, 16).replace('T', ' '))
      + (e.commentId ? ' · 原始回饋 ' + esc(e.commentId) : '') + (e.reviewer ? ' · 審核 ' + esc(e.reviewer) : '') + '</div></div>';
  }
  function render(el) {
    var d = state.data;
    if (!d) { el.innerHTML = '<p class="coop-empty">載入中…</p>'; return; }
    if (d.error) { el.innerHTML = '<p class="coop-empty">' + esc(d.error) + '</p>'; return; }
    var attn = d.members.filter(function (m) { return m.needsAttention; });
    var normal = d.members.filter(function (m) { return !m.needsAttention; });
    var ROLE = { hank: '身分：Hank（管理者）', supervisor: '身分：值班監督（唯讀）', mac_readonly: '身分：Mac（唯讀查核）', reviewer: '身分：muse-1（執行）' };
    var html = '<h2>Muse 共好圈（非官方）管理總表</h2>'
      + (ROLE[d.role] ? '<p class="coop-role">' + ROLE[d.role] + '</p>' : '') + summaryHtml(d.summary);
    if (!d.members.length) html += '<p class="coop-empty">還沒有會員。</p>';
    if (attn.length) html += '<h3>需要處理（排最前，點卡看明細）</h3>' + attn.map(memberRow).join('');
    if (normal.length) {
      html += '<button type="button" class="coop-toggle" data-toggle-normal>正常會員 ' + normal.length + ' 人（' + (state.showNormal ? '收起' : '展開') + '）</button>';
      if (state.showNormal) html += normal.map(memberRow).join('');
    }
    if (state.detail) {
      var m = state.detail;
      html += '<section class="coop-detail"><h3>' + esc(m.displayName) + '（' + esc(m.memberCode) + '）明細</h3>'
        + '<p>可用 ' + m.available + ' 點 · 預留 ' + m.reserved + ' 點 · 回饋賺 ' + m.earned + ' 點</p>'
        + (m.entries || []).map(ledgerCard).join('') + '</section>';
    }
    var subs = d.submissions || [];
    if (subs.length) {
      html += '<h3>投稿（muse-1 看過即可刊出）</h3>' + subs.map(function (x) {
        var line = x.status === 'approved'
          ? '已刊出・muse-1 看過 ' + esc(String(x.approvedAt || '').slice(0, 16).replace('T', ' '))
            + (x.approveReason ? '・理由：' + esc(x.approveReason) : '')
          : x.status === 'queued' ? '等 muse-1 看過'
          : x.status === 'rejected' ? '未刊出' + (x.rejectReason ? '・' + esc(x.rejectReason) : '') : esc(x.status);
        return '<div class="coop-card"><div><b>' + esc(x.displayName) + '</b> ' + esc(x.workId) + '</div>'
          + '<div class="coop-meta">' + line + '</div></div>';
      }).join('');
    }
    html += '<h3>流水帳（每筆一張卡，不橫向捲動）</h3><div class="coop-ledger">' + d.ledger.map(ledgerCard).join('') + '</div>';
    el.innerHTML = html;
    el.querySelectorAll('[data-member]').forEach(function (b) {
      b.addEventListener('click', function () {
        api('/members/' + encodeURIComponent(b.getAttribute('data-member'))).then(function (r) {
          state.detail = r.body.member || null; render(el);
        });
      });
    });
    var t = el.querySelector('[data-toggle-normal]');
    if (t) t.addEventListener('click', function () { state.showNormal = !state.showNormal; render(el); });
  }
  function load(el) {
    Promise.all([api('/summary'), api('/roster'), api('/ledger'), api('/submissions')]).then(function (rs) {
      if (rs[0].status !== 200) { state.data = { error: '這個身分看不到管理總表（後端已擋下）。' }; render(el); return; }
      state.data = { role: rs[0].body.role, summary: rs[0].body.summary, members: rs[1].body.members || [], ledger: rs[2].body.ledger || [], submissions: rs[3].body.submissions || [] };
      render(el);
    }).catch(function () { state.data = { error: '載入失敗，請重新整理。' }; render(el); });
  }
  // 正式路由：hub-app VIEWS/VIEW 的 coop-admin 直接呼叫 mountView，
  // 入口/直接網址 #coop-admin/刷新/返回都走既有 parseHash+render。
  function mountView(viewEl) {
    const el = document.createElement('section');
    el.id = 'coop-admin-view'; el.className = 'coop-admin';
    viewEl.innerHTML = ''; viewEl.appendChild(el);
    state.data = null; render(el); load(el);
  }
  window.HubCoopAdmin = { mountView, _render: render, _state: state, _deltaText: deltaText };
})();
