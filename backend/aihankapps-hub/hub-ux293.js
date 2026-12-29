/* global window, document, localStorage, sessionStorage, navigator, location, MutationObserver */
/* Hub UX improvements (#293): link tools, search, recent/pins, inbox,
   mobile nav, draft autosave, toast/skeleton.
   Security notes (muse-8 return fixes):
   - All user/API text is rendered with textContent, never innerHTML.
   - Drafts go through HubDrafts (#70): sessionStorage only, keyed by the
     verified identity, cleared on logout/401. Legacy localStorage drafts
     from the first batch are purged on load. Cross-device sync of
     recent/pins sync across devices via /prefs (per identity), with
   localStorage as cache/offline merge source.
   - Fetch toasts only fire for user-initiated writes. Background,
     polling and automatic writes never toast (opt-out header below). */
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
  // Only http(s), hash and same-site relative hrefs may be rendered as links.
  function safeHref(href) {
    var h = String(href || '');
    if (/^https?:\/\//i.test(h) || h.charAt(0) === '#' || h.charAt(0) === '/') return h;
    return '#';
  }
  // Background/polling/automatic writes must not toast. A write counts as
  // user-initiated only when a real gesture happened just before it and the
  // URL is not a known background endpoint. Callers can also opt out with
  // header 'X-Hub293-Silent: 1' (stripped before the request is sent).
  var BACKGROUND_URL = /\/(read|seen|ack|heartbeat|poll|telemetry|presence|mark-read|last-seen)(\/|\?|$)/i;
  function isUserWrite(method, url, silent, gestureAgeMs) {
    if (!method || method === 'GET' || method === 'HEAD') return false;
    if (silent) return false;
    if (BACKGROUND_URL.test(String(url || ''))) return false;
    return gestureAgeMs != null && gestureAgeMs >= 0 && gestureAgeMs <= 2000;
  }
  function taskText(t) {
    return [t.id, '#' + t.id, t.title, t.requirements, t.acceptance, t.status,
      t.waitingFor, t.claimedBy, t.coder, t.reviewer,
      (t.prUrls || []).join(' '), t.currentPrUrl].filter(Boolean).join(' ');
  }
  function searchTasks(tasks, needle) {
    var n = String(needle || '').trim().toLowerCase();
    if (!n) return [];
    return (tasks || []).filter(function (t) {
      return taskText(t).toLowerCase().indexOf(n) >= 0;
    }).slice(0, 30).map(function (t) {
      return { href: '#tasks-' + t.id, title: '#' + t.id + ' ' + (t.title || '') + '（' + (t.status || '') + '）', taskId: t.id };
    });
  }
  // Inbox counts come from the real task list, never from page text.
  function inboxCounts(tasks, me, seenAt) {
    var list = tasks || [];
    var mine = function (t) { return me && t.waitingFor === me; };
    return {
      unread: list.filter(function (t) { return mine(t) && (t.lastEventAt || 0) > (seenAt || 0); }).length,
      hank: list.filter(function (t) { return /^(hank|admin|commander)$/.test(t.waitingFor || ''); }).length,
      acceptance: list.filter(function (t) { return t.status === 'awaiting_acceptance'; }).length,
      blocked: list.filter(function (t) { return t.status === 'blocked'; }).length
    };
  }
  // Canonical HubDrafts key for a field. Commander/task fields MUST use the
  // same keys their own modules use (commander-chat, task-note-<id>, ...)
  // so a draft saved here is the draft those modules restore/clear on send.
  function draftKeyFor(id, name, placeholder, pathname) {
    if (id === 'commander-chat-input') return 'commander-chat';
    if (/^(commander-chat-edit-|task-create-|task-note-|task-reason-)/.test(id || '')) return id;
    return 'ux293:' + (pathname || '') + ':' + (id || name || placeholder || 'field');
  }
  // Cross-device merge: union by href, local order first (most recent
  // local activity wins), then remote-only items, capped at 30.
  function mergeItems(local, remote) {
    var seen = {}, out = [];
    (local || []).concat(remote || []).forEach(function (it) {
      if (!it || !it.href || seen[it.href]) return;
      seen[it.href] = 1;
      out.push({ href: it.href, title: it.title || '' });
    });
    return out.slice(0, 30);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { linkType: linkType, shorten: shorten, brokenReason: brokenReason,
      safeHref: safeHref, isUserWrite: isUserWrite, searchTasks: searchTasks, inboxCounts: inboxCounts,
      draftKeyFor: draftKeyFor, mergeItems: mergeItems };
    return;
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function toast(msg, retry) {
    var box = document.getElementById('hub293-toasts');
    if (!box) { box = el('div'); box.id = 'hub293-toasts'; box.setAttribute('aria-live', 'polite'); document.body.appendChild(box); }
    var t = el('div', 'hub293-toast', msg);
    if (retry) { var b = el('button', '', '重試'); b.type = 'button'; b.onclick = function () { t.remove(); retry(); }; t.appendChild(b); }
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
  function skeleton(container, rows) {
    container.textContent = '';
    container.setAttribute('aria-busy', 'true');
    for (var i = 0; i < (rows || 3); i++) container.appendChild(el('div', 'hub293-skeleton'));
  }
  function unskeleton(container) { container.removeAttribute('aria-busy'); }

  // 1-4: link copy / shorten / type+domain+expiry / broken handling.
  // Scope: ONLY links inside card comment/note content
  // (.task-history .task-multiline). Interface links — header, top bar,
  // card title rows, bottom nav, buttons, panel — are never touched
  // (Hank #243: enhancement polluted the whole UI).
  var LINK_SCOPE = '.task-history .task-multiline a[href]:not([data-hub293])';
  // hub-linkify-all.js 也會替連結加複製鈕。誰先加就留誰的，另一支不再加，
  // 不然一個連結會有兩顆「複製」（看板卡 1341）；它那邊看 data-hub293。
  function hasOwnCopy(a) {
    return a.classList.contains('hub-link-all') || !!a.dataset.hubCopy;
  }
  function enhanceLinks(root) {
    (root || document).querySelectorAll(LINK_SCOPE).forEach(function (a) {
      if (a.closest('header, nav, button, #hub293-nav, #hub293-panel, .task-attachments')) return;
      a.dataset.hub293 = '1';
      if (a.classList.contains('hub-board-plain')) return; // 句子裡的「看板卡 N」：只留底線連結
      var href = a.href, text = a.textContent.trim();
      if (text.length > 48 && /^https?:/.test(text)) { a.title = href; a.textContent = shorten(text); }
      var reason = brokenReason(a);
      var meta = el('span', 'hub293-linkmeta');
      var exp = expiryOf(a);
      meta.textContent = ' ' + linkType(href) + (domainOf(href) ? ' · ' + domainOf(href) : '')
        + (exp ? ' · 到期 ' + new Date(exp).toLocaleString() + (exp - Date.now() < 864e5 && exp > Date.now() ? '（快到期）' : '') : '');
      if (exp && exp - Date.now() < 864e5) meta.classList.add('is-warn');
      a.after(meta);
      var btn = el('button', 'hub293-copy', '複製');
      btn.type = 'button'; btn.setAttribute('aria-label', '複製連結');
      btn.onclick = function (ev) { ev.preventDefault(); ev.stopPropagation(); copy(href); };
      if (!hasOwnCopy(a)) meta.after(btn);
      if (reason) {
        a.classList.add('hub293-broken'); a.setAttribute('aria-disabled', 'true');
        var note = el('span', 'hub293-broken-note', ' ' + reason + ' ');
        var fix = el('button', '', '回報/重新取得'); fix.type = 'button';
        fix.onclick = function () { toast('已記錄失效連結，請重新整理或聯絡值班重新取得'); location.reload(); };
        note.appendChild(fix); (btn.parentNode ? btn : meta).after(note);
        a.addEventListener('click', function (ev) { ev.preventDefault(); toast(reason); });
      }
    });
  }

  // 5-7: search + recent/pins + inbox panel. Search and inbox counts use
  // the hub tasks API (real card list), falling back to DOM hits offline.
  // The plain list leaves out the long text of finished cards. Search reads
  // that text too, so it asks for whole cards (full).
  var tasksCache = null, tasksCacheAt = 0, tasksCacheFull = false, tasksMe = null;
  function loadTasks(full) {
    if (tasksCache && (tasksCacheFull || !full) && Date.now() - tasksCacheAt < 30000) return Promise.resolve(tasksCache);
    return fetch('/api/aihankapps/hub/tasks' + (full ? '?full=1' : ''), { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (data && Array.isArray(data.tasks)) {
          tasksCache = data.tasks; tasksCacheAt = Date.now(); tasksCacheFull = !!full; tasksMe = data.me || tasksMe;
          // Verified identity from the tasks API: without this, HubDrafts
          // keeps typed drafts in memory only and nothing reaches
          // sessionStorage until another module happens to verify.
          if (data.me && window.HubDrafts) window.HubDrafts.verify(data.me, 'tasks');
          if (data.me) flushFallbackDrafts();
        }
        return tasksCache || [];
      })
      .catch(function () { return tasksCache || []; });
  }
  // 6: recent/pins cross-device sync. localStorage is the cache; the
  // per-identity /prefs API is the shared copy. Writes are silent
  // background sync (never toast). Offline/401: local cache still works.
  var prefsSyncing = false;
  function savePrefs() {
    fetch('/api/aihankapps/hub/prefs', {
      method: 'PUT', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Hub293-Silent': '1' },
      body: JSON.stringify({ recent: LS.get('recent', []), pins: LS.get('pins', []) })
    }).catch(function () {});
  }
  function syncPrefs(done) {
    if (prefsSyncing) { if (done) done(); return; }
    prefsSyncing = true;
    fetch('/api/aihankapps/hub/prefs', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        prefsSyncing = false;
        if (data && data.prefs) {
          var recent = mergeItems(LS.get('recent', []), data.prefs.recent);
          var pins = mergeItems(LS.get('pins', []), data.prefs.pins);
          LS.set('recent', recent); LS.set('pins', pins);
          if (JSON.stringify(recent) !== JSON.stringify(data.prefs.recent || [])
              || JSON.stringify(pins) !== JSON.stringify(data.prefs.pins || [])) savePrefs();
        }
        if (done) done();
      })
      .catch(function () { prefsSyncing = false; if (done) done(); });
  }
  function panel() {
    var p = document.getElementById('hub293-panel');
    if (p) { p.remove(); return; }
    p = el('section'); p.id = 'hub293-panel'; p.setAttribute('aria-label', '搜尋與收件匣');
    var head = el('div', 'hub293-panel-head');
    head.appendChild(el('strong', '', '搜尋 / 等我處理'));
    var filters = [['unread', '未讀'], ['hank', '等 Hank'], ['acceptance', '等驗收'], ['blocked', '卡住']];
    var badges = {};
    filters.forEach(function (f) {
      var b = el('button', '', f[1] + ' '); b.type = 'button'; b.dataset.filter = f[0];
      var badge = el('span', 'hub293-badge', '…');
      badges[f[0]] = badge; b.appendChild(badge); head.appendChild(b);
    });
    var close = el('button', '', '×'); close.type = 'button'; close.setAttribute('aria-label', '關閉');
    close.onclick = function () { p.remove(); };
    head.appendChild(close);
    var q = el('input'); q.id = 'hub293-q'; q.type = 'search';
    q.placeholder = '搜卡號、標題、留言、連結、PR'; q.setAttribute('aria-label', '全站搜尋');
    var results = el('div'); results.id = 'hub293-results';
    var pinsBox = el('div'); pinsBox.id = 'hub293-pins';
    var recentBox = el('div'); recentBox.id = 'hub293-recent';
    p.append(head, q, results, el('h3', '', '收藏/釘選'), pinsBox,
      el('h3', '', '最近看過'), recentBox,
      el('p', 'hub293-note', '收藏/最近會依登入身分跨裝置同步（本機快取離線可用）。'));
    document.body.appendChild(p);

    function list(box, items) {
      box.textContent = '';
      if (!items.length) { box.appendChild(el('p', '', '（空）')); return; }
      items.forEach(function (it) {
        var row = el('div');
        var a = el('a', '', shorten(it.title || it.href, 60));
        a.href = safeHref(it.href);
        var pin = el('button', '', '釘選'); pin.type = 'button';
        pin.onclick = function () {
          var ps = LS.get('pins', []);
          if (!ps.some(function (x) { return x.href === it.href; })) ps.unshift({ href: it.href, title: it.title });
          LS.set('pins', ps.slice(0, 30)); savePrefs(); toast('已釘選');
        };
        row.append(a, pin); box.appendChild(row);
      });
    }
    list(pinsBox, LS.get('pins', []));
    list(recentBox, LS.get('recent', []));
    syncPrefs(function () {
      if (!p.isConnected) return;
      list(pinsBox, LS.get('pins', []));
      list(recentBox, LS.get('recent', []));
    });

    function refreshBadges() {
      return loadTasks().then(function (tasks) {
        var counts = inboxCounts(tasks, tasksMe, LS.get('seenAt', 0));
        Object.keys(badges).forEach(function (k) { badges[k].textContent = String(counts[k]); });
        return tasks;
      });
    }
    skeleton(results, 3);
    refreshBadges().then(function () { unskeleton(results); results.textContent = ''; });

    function showTasks(tasks, emptyText) {
      unskeleton(results);
      if (!tasks.length) { results.textContent = ''; results.appendChild(el('p', '', emptyText)); return; }
      list(results, tasks.map(function (t) {
        return { href: '#tasks-' + t.id, title: '#' + t.id + ' ' + (t.title || '') + '（' + (t.status || '') + '）' };
      }));
    }
    head.querySelectorAll('[data-filter]').forEach(function (b) {
      b.onclick = function () {
        skeleton(results, 3);
        loadTasks().then(function (tasks) {
          var f = b.dataset.filter, seenAt = LS.get('seenAt', 0);
          var picked = tasks.filter(function (t) {
            if (f === 'unread') return tasksMe && t.waitingFor === tasksMe && (t.lastEventAt || 0) > seenAt;
            if (f === 'hank') return /^(hank|admin|commander)$/.test(t.waitingFor || '');
            if (f === 'acceptance') return t.status === 'awaiting_acceptance';
            return t.status === 'blocked';
          });
          if (f === 'unread') { LS.set('seenAt', Date.now()); refreshBadges(); }
          showTasks(picked, '目前沒有這類卡片');
        });
      };
    });

    var searchSeq = 0;
    function search() {
      var needle = q.value.trim(), seq = ++searchSeq;
      if (!needle) { results.textContent = ''; return; }
      skeleton(results, 3);
      loadTasks(true).then(function (tasks) {
        if (seq !== searchSeq) return;
        var hits = searchTasks(tasks, needle);
        // DOM hits cover loaded comments/links the list API does not carry.
        var seen = {};
        hits.forEach(function (h) { seen[h.title] = 1; });
        document.querySelectorAll('.task-history .task-multiline, a[href]').forEach(function (node) {
          if (node.closest('#hub293-panel, #hub293-nav')) return;
          var t = (node.innerText || node.textContent || '').trim().replace(/\s+/g, ' ');
          if (!t || t.toLowerCase().indexOf(needle.toLowerCase()) < 0) return;
          var a = node.tagName === 'A' ? node : node.querySelector('a[href]');
          var title = t.slice(0, 120);
          if (seen[title]) return; seen[title] = 1;
          hits.push({ href: a ? a.href : location.href.split('#')[0] + '#tasks', title: title });
        });
        unskeleton(results);
        if (!hits.length) {
          results.textContent = '';
          results.appendChild(el('p', '', '找不到「' + needle + '」'));
          return;
        }
        list(results, hits.slice(0, 30));
      });
    }
    var debounce = null;
    q.addEventListener('input', function () { clearTimeout(debounce); debounce = setTimeout(search, 200); });
    q.focus();
  }

  // 8: mobile bottom nav
  function bottomNav() {
    if (document.getElementById('hub293-nav')) return;
    var nav = el('nav'); nav.id = 'hub293-nav'; nav.setAttribute('aria-label', '手機導覽');
    [['對話', '#commander'], ['看板', '#tasks'], ['警示', '#alerts'], ['動態', '#overview']].forEach(function (it) {
      var a = el('a', '', it[0]); a.href = it[1]; nav.appendChild(a);
    });
    var s = el('button', '', '搜尋/收件匣'); s.type = 'button'; s.onclick = panel; nav.appendChild(s);
    document.body.appendChild(nav);
  }

  // 9: draft autosave via HubDrafts (#70 sessionStorage + identity key).
  // Commander/chat, task note and create-card fields are bound HERE with
  // their canonical HubDrafts keys (muse-8 E2E: keyboard input in the
  // commander box left no sessionStorage draft and reload restored
  // nothing). Same key as the owning module, so send-clear/restore agree;
  // never a second localStorage copy (legacy copies purged below).
  function purgeLegacyDrafts() {
    try {
      var doomed = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf('hub293.draft') === 0) doomed.push(k);
      }
      doomed.forEach(function (k) { localStorage.removeItem(k); });
    } catch (e) {}
  }

  // Fallback draft store (muse-8 formal E2E, 2nd return): when the chat
  // surface answers 403 (non-holder session), HubDrafts marks the whole
  // commander area forbidden and set() silently drops typed text, so the
  // visible commander box saved nothing to sessionStorage and reload
  // restored nothing. This identity-keyed sessionStorage fallback keeps
  // only text the current verified identity typed into a visible field:
  // restored only for the same identity, cleared on send/401/logout.
  var fallbackPending = {}; // key -> value typed before identity known
  var fallbackFields = []; // {field, key}
  function fallbackKey(key) { return 'hub293-draft:' + tasksMe + ':' + key; }
  function fallbackSave(key, value) {
    if (!tasksMe) { if (value) fallbackPending[key] = value; else delete fallbackPending[key]; return; }
    try {
      if (value && !(window.HubDrafts && window.HubDrafts.looksCredential(value))) {
        sessionStorage.setItem(fallbackKey(key), value);
      } else sessionStorage.removeItem(fallbackKey(key));
    } catch (e) {}
  }
  function fallbackRestore(entry) {
    if (!tasksMe || entry.field.value) return;
    if (entry.suppressUntil && Date.now() < entry.suppressUntil) return;
    try {
      var v = sessionStorage.getItem(fallbackKey(entry.key));
      if (v) { entry.field.value = v; if (window.HubDrafts && window.HubDrafts.restored) window.HubDrafts.restored(entry.field); }
    } catch (e) {}
  }
  function flushFallbackDrafts() {
    Object.keys(fallbackPending).forEach(function (key) { fallbackSave(key, fallbackPending[key]); });
    fallbackPending = {};
    fallbackFields = fallbackFields.filter(function (e) { return e.field.isConnected; });
    fallbackFields.forEach(fallbackRestore);
  }
  function clearFallbackDrafts() {
    fallbackPending = {};
    try {
      var doomed = [];
      for (var i = 0; i < sessionStorage.length; i++) {
        var k = sessionStorage.key(i);
        if (k && k.indexOf('hub293-draft:') === 0) doomed.push(k);
      }
      doomed.forEach(function (k) { sessionStorage.removeItem(k); });
    } catch (e) {}
  }
  function drafts(root) {
    if (!window.HubDrafts) return;
    (root || document).querySelectorAll(
      'textarea:not([data-hub293-draft]), input[type="text"]:not([data-hub293-draft])'
    ).forEach(function (field) {
      if (field.closest('#hub293-panel')) return;
      if (/^(hub293-q|pal-q|apps-q|f-apps-q)$/.test(field.id || '')) return; // search boxes
      if (/password|passcode|token|secret/i.test((field.id || '') + ' ' + (field.name || '') + ' ' + (field.autocomplete || ''))) return;
      field.dataset.hub293Draft = '1';
      var key = draftKeyFor(field.id, field.name, field.placeholder, location.pathname);
      window.HubDrafts.bind(field, key, field.value);
      // Programmatic clear after a successful send fires no input event:
      // if the field was typed in and then emptied by the app, drop the draft.
      var typed = false;
      var entry = { field: field, key: key, suppressUntil: 0, pendingSendUntil: 0 };
      fallbackFields.push(entry);
      fallbackRestore(entry);
      // Send-clear (muse-8 formal E2E, 3rd return): after send the app
      // blanks the field programmatically (no input event). The watcher
      // used to fallbackRestore FIRST, so the typed&&empty clear check
      // never fired and the sent text resurrected ~1s later, sessionStorage
      // kept the draft and reload restored it again. Now: a typed field
      // emptied without an input event is a send-clear -- drop both draft
      // stores and suppress restore for a window. Manual delete fires
      // input (typed=false, fallback already cleared), so it never
      // resurrects either. A 403 area-clear blanks a RESTORED field
      // (typed=false), which still re-restores from the fallback.
      function clearDraftAfterSend() {
        entry.suppressUntil = Date.now() + 10000;
        window.HubDrafts.set(key, '');
        fallbackSave(key, '');
        typed = false;
      }
      field.addEventListener('input', function () {
        typed = field.value !== '';
        if (typed) entry.suppressUntil = 0; // fresh typing ends suppression
        fallbackSave(key, field.value);
      });
      // Detect send gestures (submit button / form submit / Enter) and,
      // once the app has blanked the field, clear immediately instead of
      // waiting for the watcher. If the send fails the text stays and
      // the draft is kept.
      function watchSendClear() {
        if (!field.value) return;
        // A restored draft has typed=false (no input event this page
        // load), so send-clear must not depend on typed: the gesture
        // itself marks the next blanking as a send, not a 403 clear.
        entry.pendingSendUntil = Date.now() + 5000;
        [300, 1000, 2500].forEach(function (ms) {
          setTimeout(function () { if (!field.value) clearDraftAfterSend(); }, ms);
        });
      }
      var form = field.closest('form');
      if (form) form.addEventListener('submit', watchSendClear, true);
      var scope = form || field.closest('section, article, li, div') || document;
      scope.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest && ev.target.closest('button, [type="submit"], [role="button"]');
        if (!btn) return;
        if (btn.type === 'submit' || /送出|發送|傳送|留言|建立|新增|send|submit|post/i.test(btn.textContent || '')) watchSendClear();
      }, true);
      field.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && !ev.shiftKey) watchSendClear();
      });
      var watcher = setInterval(function () {
        if (!field.isConnected) { clearInterval(watcher); return; }
        if (field.value === '' && (typed || Date.now() < entry.pendingSendUntil)) { clearDraftAfterSend(); return; }
        if (!field.value) fallbackRestore(entry);
      }, 800);
    });
  }

  // 10: fetch progress + skeleton, success/failure toast with retry.
  // Toasts only for user-initiated writes (see isUserWrite); background
  // and polling writes stay silent, failures included (no auto-retry UI
  // for requests the user never made).
  var inflight = 0, lastGestureAt = -1e9;
  ['pointerdown', 'keydown', 'submit'].forEach(function (type) {
    document.addEventListener(type, function () { lastGestureAt = Date.now(); }, true);
  });
  function progress(delta) {
    inflight = Math.max(0, inflight + delta);
    var bar = document.getElementById('hub293-progress');
    if (!bar) {
      bar = el('div'); bar.id = 'hub293-progress';
      bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', '載入中');
      document.body.appendChild(bar);
    }
    bar.hidden = inflight === 0;
    document.body.setAttribute('aria-busy', inflight > 0 ? 'true' : 'false');
  }
  if (window.fetch && !window.__hub293Fetch) {
    window.__hub293Fetch = true;
    var orig = window.fetch.bind(window);
    window.fetch = function () {
      var args = Array.prototype.slice.call(arguments);
      var input = args[0], init = args[1] || {};
      var method = (init.method || (input && input.method) || 'GET').toUpperCase();
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var silent = false;
      try {
        var headers = new Headers(init.headers || (input && input.headers) || undefined);
        if (headers.get('x-hub293-silent')) {
          silent = true; headers.delete('x-hub293-silent');
          init = Object.assign({}, init, { headers: headers }); args[1] = init;
        }
      } catch (e) {}
      var userWrite = isUserWrite(method, url, silent, Date.now() - lastGestureAt);
      progress(1);
      return orig.apply(null, args).then(function (res) {
        progress(-1);
        if (res.status === 401) { if (window.HubDrafts) window.HubDrafts.clear(); clearFallbackDrafts(); }
        if (userWrite) toast(res.ok ? '已送出' : '送出失敗（' + res.status + '），草稿已保留',
          res.ok ? null : function () { lastGestureAt = Date.now(); window.fetch.apply(null, args); });
        return res;
      }, function (err) {
        progress(-1);
        if (userWrite) toast('送出失敗，草稿已保留',
          function () { lastGestureAt = Date.now(); window.fetch.apply(null, args); });
        throw err;
      });
    };
  }

  function recordRecent() {
    var recent = LS.get('recent', []).filter(function (x) { return x.href !== location.href; });
    recent.unshift({ href: location.href, title: document.title });
    LS.set('recent', recent.slice(0, 30));
    // No savePrefs here: init syncPrefs merges remote first, then saves,
    // so a fresh device cannot overwrite the shared copy with local-only.
  }
  function init() {
    purgeLegacyDrafts(); enhanceLinks(); drafts(); bottomNav(); recordRecent();
    loadTasks(); // verify identity early so drafts land in sessionStorage
    syncPrefs();
    document.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest && ev.target.closest('button, a');
      if (t && (/logout/i.test(t.dataset.act || '') || (t.textContent || '').trim() === '登出')) {
        if (window.HubDrafts) window.HubDrafts.clear();
        clearFallbackDrafts();
      }
    }, true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  new MutationObserver(function () { enhanceLinks(); drafts(); }).observe(document.documentElement, { childList: true, subtree: true });
  window.Hub293 = { toast: toast, panel: panel, enhanceLinks: enhanceLinks };
})();
