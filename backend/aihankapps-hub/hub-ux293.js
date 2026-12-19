/* global window, document, localStorage, navigator, location, MutationObserver */
/* Hub UX improvements (#293): link tools, search, recent/pins, inbox,
   mobile nav, draft autosave, toast/skeleton. No credentials are stored:
   drafts skip password fields and credential-looking values. */
(function () {
  'use strict';
  var LS = { get: function (k, d) { try { var v = localStorage.getItem('hub293.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
             set: function (k, v) { try { localStorage.setItem('hub293.' + k, JSON.stringify(v)); } catch (e) {} } };

  function linkType(href) {
    var h = String(href || '');
    if (/\/pull\/\d+/.test(h)) return 'PR';
    if (/\.(mp4|webm|mov)(\?|#|$)/i.test(h)) return '影片';
    if (/\.(png|jpe?g|gif|webp|svg)(\?|#|$)/i.test(h)) return '圖片';
    if (/\.pdf(\?|#|$)/i.test(h)) return 'PDF';
    if (/\/attachments?\//.test(h)) return '附件';
    if (/^https?:\/\//.test(h)) return '連結';
    return '站內';
  }
  function domainOf(href) { try { return new URL(href, location.href).hostname; } catch (e) { return ''; } }
  function shorten(text, max) { text = String(text || ''); max = max || 48; return text.length > max ? text.slice(0, max - 1) + '…' : text; }
  function expiryOf(a) {
    var raw = a.dataset && (a.dataset.expires || a.dataset.expiry);
    if (!raw) { try { var u = new URL(a.href); raw = u.searchParams.get('expires') || u.searchParams.get('exp'); } catch (e) {} }
    if (!raw) return null;
    var t = /^\d+$/.test(raw) ? Number(raw) * (raw.length <= 10 ? 1000 : 1) : Date.parse(raw);
    return isNaN(t) ? null : t;
  }
  function brokenReason(a) {
    var h = a.getAttribute('href');
    if (h == null || h === '' || h === '#') return '連結沒有目的地';
    if (/^javascript:/i.test(h)) return '連結被停用';
    if (a.dataset && a.dataset.broken) return a.dataset.broken;
    var exp = expiryOf(a);
    if (exp && exp < Date.now()) return '連結已到期';
    return '';
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { linkType: linkType, shorten: shorten, brokenReason: brokenReason };
    return;
  }

  function toast(msg, retry) {
    var box = document.getElementById('hub293-toasts');
    if (!box) { box = document.createElement('div'); box.id = 'hub293-toasts'; box.setAttribute('aria-live', 'polite'); document.body.appendChild(box); }
    var t = document.createElement('div'); t.className = 'hub293-toast'; t.textContent = msg;
    if (retry) { var b = document.createElement('button'); b.type = 'button'; b.textContent = '重試'; b.onclick = function () { t.remove(); retry(); }; t.appendChild(b); }
    box.appendChild(t); setTimeout(function () { t.remove(); }, retry ? 10000 : 3500);
  }
  function copy(text) {
    var done = function () { toast('已複製'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { fallback(); });
    else fallback();
    function fallback() {
      var ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta);
      ta.select(); try { document.execCommand('copy'); done(); } catch (e) { toast('複製失敗，請長按選取'); }
      ta.remove();
    }
  }

  // 1-4: link copy / shorten / type+domain+expiry / broken handling.
  // Scope: ONLY links inside card comment/note content
  // (.task-history .task-multiline). Interface links — header, top bar,
  // card title rows, bottom nav, buttons, panel — are never touched
  // (Hank #243: enhancement polluted the whole UI).
  var LINK_SCOPE = '.task-history .task-multiline a[href]:not([data-hub293])';
  function enhanceLinks(root) {
    (root || document).querySelectorAll(LINK_SCOPE).forEach(function (a) {
      if (a.closest('header, nav, button, #hub293-nav, #hub293-panel, .task-attachments')) return;
      a.dataset.hub293 = '1';
      var href = a.href, text = a.textContent.trim();
      if (text.length > 48 && /^https?:/.test(text)) { a.title = href; a.textContent = shorten(text); }
      var reason = brokenReason(a);
      var meta = document.createElement('span'); meta.className = 'hub293-linkmeta';
      var exp = expiryOf(a);
      meta.textContent = ' ' + linkType(href) + (domainOf(href) ? ' · ' + domainOf(href) : '')
        + (exp ? ' · 到期 ' + new Date(exp).toLocaleString() + (exp - Date.now() < 864e5 && exp > Date.now() ? '（快到期）' : '') : '');
      if (exp && exp - Date.now() < 864e5) meta.classList.add('is-warn');
      a.after(meta);
      var btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'hub293-copy'; btn.textContent = '複製';
      btn.setAttribute('aria-label', '複製連結');
      btn.onclick = function (ev) { ev.preventDefault(); ev.stopPropagation(); copy(href); };
      meta.after(btn);
      if (reason) {
        a.classList.add('hub293-broken'); a.setAttribute('aria-disabled', 'true');
        var note = document.createElement('span'); note.className = 'hub293-broken-note';
        note.textContent = ' ' + reason + ' ';
        var fix = document.createElement('button'); fix.type = 'button'; fix.textContent = '回報/重新取得';
        fix.onclick = function () { toast('已記錄失效連結，請重新整理或聯絡值班重新取得'); location.reload(); };
        note.appendChild(fix); btn.after(note);
        a.addEventListener('click', function (ev) { ev.preventDefault(); toast(reason); });
      }
    });
  }

  // 5-7: search + recent/pins + inbox panel
  function panel() {
    var p = document.getElementById('hub293-panel');
    if (p) { p.remove(); return; }
    p = document.createElement('section'); p.id = 'hub293-panel'; p.setAttribute('aria-label', '搜尋與收件匣');
    var recent = LS.get('recent', []), pins = LS.get('pins', []);
    var bodyText = document.body.innerText || '';
    var counts = { '未讀': (bodyText.match(/未讀/g) || []).length, '等 Hank': (bodyText.match(/等\s*Hank|waitingFor[^\n]*hank/gi) || []).length,
      '等驗收': (bodyText.match(/等驗收|awaiting_acceptance/g) || []).length, '卡住': (bodyText.match(/卡住|blocked/g) || []).length };
    p.innerHTML = '<div class="hub293-panel-head"><strong>搜尋 / 等我處理</strong>'
      + Object.keys(counts).map(function (k) { return '<button type="button" data-q="' + k + '">' + k + ' <span class="hub293-badge">' + counts[k] + '</span></button>'; }).join('')
      + '<button type="button" id="hub293-close" aria-label="關閉">×</button></div>'
      + '<input id="hub293-q" type="search" placeholder="搜卡號、標題、留言、連結、PR" aria-label="全站搜尋">'
      + '<div id="hub293-results"></div>'
      + '<h3>收藏/釘選</h3><div id="hub293-pins"></div><h3>最近看過</h3><div id="hub293-recent"></div>';
    document.body.appendChild(p);
    var list = function (el, items) {
      el.innerHTML = items.length ? '' : '<p>（空）</p>';
      items.forEach(function (it) {
        var row = document.createElement('div');
        var a = document.createElement('a'); a.href = it.href; a.textContent = shorten(it.title || it.href, 60);
        var pin = document.createElement('button'); pin.type = 'button'; pin.textContent = '釘選';
        pin.onclick = function () { var ps = LS.get('pins', []); if (!ps.some(function (x) { return x.href === it.href; })) ps.unshift(it); LS.set('pins', ps.slice(0, 30)); toast('已釘選'); };
        row.append(a, pin); el.appendChild(row);
      });
    };
    list(p.querySelector('#hub293-pins'), pins);
    list(p.querySelector('#hub293-recent'), recent);
    p.querySelector('#hub293-close').onclick = function () { p.remove(); };
    var q = p.querySelector('#hub293-q'), results = p.querySelector('#hub293-results');
    function search() {
      var needle = q.value.trim().toLowerCase(); results.innerHTML = '';
      if (!needle) return;
      var seen = {}, hits = [];
      document.querySelectorAll('a[href], [data-task-id], article, li, .card, tr').forEach(function (el) {
        var t = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
        if (!t || t.toLowerCase().indexOf(needle) < 0) return;
        var a = el.tagName === 'A' ? el : el.querySelector('a[href]');
        var href = a ? a.href : location.href.split('#')[0] + '#' + (el.id || '');
        if (seen[href + t.slice(0, 40)]) return; seen[href + t.slice(0, 40)] = 1;
        hits.push({ href: href, title: t.slice(0, 120) });
      });
      list(results, hits.slice(0, 30));
      if (!hits.length) results.innerHTML = '<p>找不到「' + needle + '」</p>';
    }
    q.addEventListener('input', search);
    p.querySelectorAll('[data-q]').forEach(function (b) { b.onclick = function () { q.value = b.dataset.q.replace('等 Hank', 'Hank'); search(); }; });
    q.focus();
  }

  // 8: mobile bottom nav
  function bottomNav() {
    if (document.getElementById('hub293-nav')) return;
    var nav = document.createElement('nav'); nav.id = 'hub293-nav'; nav.setAttribute('aria-label', '手機導覽');
    [['對話', '#commander'], ['看板', '#tasks'], ['警示', '#alerts'], ['動態', '#overview']].forEach(function (it) {
      var a = document.createElement('a'); a.href = it[1]; a.textContent = it[0]; nav.appendChild(a);
    });
    var s = document.createElement('button'); s.type = 'button'; s.textContent = '搜尋/收件匣'; s.onclick = panel; nav.appendChild(s);
    document.body.appendChild(nav);
  }

  // 9: draft autosave (skip password + credential-looking)
  function credentialLike(v) { return /(passcode|password|token|secret|api[_-]?key)\s*[:=]/i.test(v) || /[A-Za-z0-9_-]{43}/.test(v); }
  function drafts(root) {
    (root || document).querySelectorAll('textarea:not([data-hub293-draft]), input[type="text"]:not([data-hub293-draft])').forEach(function (el) {
      el.dataset.hub293Draft = '1';
      var key = 'draft:' + location.pathname + ':' + (el.id || el.name || el.placeholder || 'field');
      var saved = LS.get(key, '');
      if (saved && !el.value) el.value = saved;
      el.addEventListener('input', function () { if (!credentialLike(el.value)) LS.set(key, el.value); });
      var form = el.closest('form');
      if (form && !form.dataset.hub293Draft) {
        form.dataset.hub293Draft = '1';
        form.addEventListener('submit', function () {
          setTimeout(function () { if (!el.value) LS.set(key, ''); }, 500);
        });
      }
    });
  }

  // 10: fetch progress skeleton + success/failure toast with retry
  var inflight = 0;
  function progress(delta) {
    inflight = Math.max(0, inflight + delta);
    var bar = document.getElementById('hub293-progress');
    if (!bar) { bar = document.createElement('div'); bar.id = 'hub293-progress'; bar.setAttribute('role', 'progressbar'); document.body.appendChild(bar); }
    bar.hidden = inflight === 0;
  }
  if (window.fetch && !window.__hub293Fetch) {
    window.__hub293Fetch = true;
    var orig = window.fetch.bind(window);
    window.fetch = function () {
      var args = arguments, method = ((args[1] && args[1].method) || 'GET').toUpperCase();
      progress(1);
      return orig.apply(null, args).then(function (res) {
        progress(-1);
        if (method !== 'GET') toast(res.ok ? '已送出' : '送出失敗（' + res.status + '），草稿已保留', res.ok ? null : function () { window.fetch.apply(null, args); });
        return res;
      }, function (err) {
        progress(-1);
        if (method !== 'GET') toast('送出失敗，草稿已保留', function () { window.fetch.apply(null, args); });
        throw err;
      });
    };
  }

  function recordRecent() {
    var recent = LS.get('recent', []).filter(function (x) { return x.href !== location.href; });
    recent.unshift({ href: location.href, title: document.title });
    LS.set('recent', recent.slice(0, 30));
  }
  function init() { enhanceLinks(); drafts(); bottomNav(); recordRecent(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  new MutationObserver(function () { enhanceLinks(); drafts(); }).observe(document.documentElement, { childList: true, subtree: true });
  window.Hub293 = { toast: toast, panel: panel, enhanceLinks: enhanceLinks };
})();
