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
    return '<div class="coop-summary">'
      + '<span>會員 <b>' + s.members + '</b> 人</span>'
      + '<span>超過一天還沒審 <b>' + s.pendingFeedback + '</b> 則</span>'
      + '<span>排隊投稿 <b>' + s.queuedSubmissions + '</b> 篇</span>'
      + '<span>申訴 <b>' + s.appeals + '</b> 件</span>'
      + '<span>' + (s.reconcileOk ? '今天對帳一致' : '對帳差 ' + s.reconcileDiff + ' 筆') + '</span></div>';
  }
  function memberRow(m) {
    return '<button type="button" class="coop-row' + (m.needsAttention ? ' coop-attn' : '') + '" data-member="' + esc(m.memberId) + '">'
      + '<span class="coop-name">' + esc(m.displayName) + ' <small>' + esc(m.memberCode) + '</small></span>'
      + '<span>可用 ' + m.available + ' 點</span><span>預留 ' + m.reserved + ' 點</span>'
      + '<span>回饋賺 ' + m.earned + ' 點</span>'
      + (m.attentionReason ? '<span class="coop-reason">' + esc(m.attentionReason) + '</span>' : '')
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
    var html = '<h2>Muse 共好圈（非官方）管理總表</h2>' + summaryHtml(d.summary);
    if (!d.members.length) html += '<p class="coop-empty">還沒有會員。</p>';
    if (attn.length) html += '<h3>需要處理</h3>' + attn.map(memberRow).join('');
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
    html += '<h3>流水帳</h3><div class="coop-ledger">' + d.ledger.map(ledgerCard).join('') + '</div>';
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
    Promise.all([api('/summary'), api('/roster'), api('/ledger')]).then(function (rs) {
      if (rs[0].status !== 200) { state.data = { error: '這個身分看不到管理總表（後端已擋下）。' }; render(el); return; }
      state.data = { summary: rs[0].body.summary, members: rs[1].body.members || [], ledger: rs[2].body.ledger || [] };
      render(el);
    }).catch(function () { state.data = { error: '載入失敗，請重新整理。' }; render(el); });
  }
  function mount() {
    var nav = document.getElementById('nav'), view = document.getElementById('view');
    if (!nav || !view || document.getElementById('coop-admin-nav')) return;
    var btn = document.createElement('button');
    btn.type = 'button'; btn.id = 'coop-admin-nav'; btn.className = 'nav-item'; btn.textContent = '共好圈總表';
    btn.addEventListener('click', function () { location.hash = '#coop-admin'; show(); });
    nav.appendChild(btn);
    function show() {
      if (location.hash !== '#coop-admin') return;
      var el = document.createElement('section');
      el.id = 'coop-admin-view'; el.className = 'coop-admin';
      view.innerHTML = ''; view.appendChild(el);
      render(el); load(el);
    }
    window.addEventListener('hashchange', show);
    show();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  window.HubCoopAdmin = { _render: render, _state: state, _deltaText: deltaText };
})();
