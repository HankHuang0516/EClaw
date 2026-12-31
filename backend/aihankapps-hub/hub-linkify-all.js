/* global document, window, navigator, MutationObserver, setTimeout, clearTimeout, module, require */
(function () {
  'use strict';
  // #292 中樞全站連結改進：補 #290（任務卡）未涵蓋的其他畫面。
  // 把純文字裡的網址/email/站內路徑/看板編號變成可點連結，旁邊附一鍵複製。
  // 安全：只允許 http/https、www.、mailto 形式的 email、站內相對路徑與 #tasks；
  // javascript:/data:/vbscript: 等危險協定不變連結。用 DOM textContent 建構，防 XSS。
  var TRAILING = '.,;:!?。，、；：！？…·';
  function trimTrailing(url) {
    var end = url.length;
    while (end > 0) {
      var ch = url[end - 1];
      if (TRAILING.indexOf(ch) !== -1) { end--; continue; }
      if (ch === ')' || ch === ']' || ch === '}' || ch === '）' || ch === '】' || ch === '」' || ch === '』' || ch === '"' || ch === "'") {
        var open = ch === ')' ? '(' : ch === ']' ? '[' : ch === '}' ? '{' : ch === '）' ? '（' : ch === '】' ? '【' : ch === '」' ? '「' : ch === '』' ? '『' : ch;
        var slice = url.slice(0, end);
        var opens = slice.split(open).length - 1;
        var closes = slice.split(ch).length - 1;
        if (ch === '"' || ch === "'" || closes > opens) { end--; continue; }
      }
      break;
    }
    return url.slice(0, end);
  }
  function safeHref(raw) {
    if (!raw) return null;
    var url = String(raw).trim();
    if (/^https?:\/\/[^\s<>"']+$/i.test(url)) return url;
    if (/^www\.[^\s<>"']+$/i.test(url)) return 'https:' + '//' + url;
    if (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(url)) return 'mailto:' + url;
    if (/^\/(?!\/)[^\s<>"']*$/.test(url)) return url;
    if (/^#[A-Za-z][\w-]*$/.test(url)) return url;
    return null;
  }
  function isExternal(href) { return /^https?:\/\//i.test(href); }
  function isExpiring(href) { return /\/files\//.test(href) || /[?&](expires|exp|token)=/i.test(href); }
  // 辨識順序：程式碼（不轉）、Markdown 連結、裸網址、www、email、站內路徑、看板 #N。
  var REPO_REFS = { EClaw: 'HankHuang0516/EClaw', 'chinesewords-web': 'HankHuang0516/chinesewords-web', 'qa-playbook': 'HankHuang0516/qa-playbook' };
  // 看板卡 1341 補件：看板引用認「看板卡 N」「看板卡N」「看板 N」（可帶 #），
  // 畫面文字照原樣不加 #；規則共用 hub-linkify.js 的 HubBoardRef，不要另寫一份。
  var boardRef = (typeof window !== 'undefined' && window.HubBoardRef) ||
    (typeof module !== 'undefined' && module.exports ? require('./hub-linkify.js').boardRef : null);
  var PATTERN = new RegExp(String.raw`(\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60\n]+\x60)|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>"'，。、；：！？「」『』【】（）]+|www\.[^\s<>"'，。、；：！？「」『』【】（）]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\/(?:api\/aihankapps\/hub|AiHankApps|portal)[^\s<>"'，。、；：！？「」『』【】（）]*)|(` + boardRef.source + String.raw`)|\b(EClaw|chinesewords-web|qa-playbook)#([1-9]\d{0,8})(?![\d%])(?!\.\d)`, 'gi');
  function tokenize(text) {
    var source = String(text == null ? '' : text);
    var tokens = [], last = 0, m, board = null;
    PATTERN.lastIndex = 0;
    while ((m = PATTERN.exec(source)) !== null) {
      if (m.index > last) tokens.push({ type: 'text', text: source.slice(last, m.index) });
      last = m.index + m[0].length;
      if (m[1]) { tokens.push({ type: 'text', text: m[1] }); continue; }
      if (m[2] !== undefined && m[3] !== undefined) {
        var mdHref = safeHref(trimTrailing(m[3]));
        if (mdHref) { tokens.push({ type: 'link', text: m[2], href: mdHref, copy: m[3] }); continue; }
        tokens.push({ type: 'text', text: m[0] }); continue;
      }
      if (m[5]) {
        // 沒 # 的寫法是句子的一部分：只有底線連結，不帶複製鈕和來源字（plain）。
        tokens.push({ type: 'link', text: m[5], href: '#tasks-' + m[6], copy: m[5], plain: m[5].indexOf('#') === -1 });
        board = { id: m[6], end: last };
        // 連續寫「看板卡 1338、1344」「看板卡 1338/1344」：後面的編號同樣可點，
        // 分隔符照原樣留文字。board.end 跟著最後一張，舊警示網址接法照舊。
        var cont, contPattern = boardRef.cont(m[5]);
        while ((cont = contPattern.exec(source.slice(last))) !== null) {
          var sep = cont[0].slice(0, cont[0].length - cont[1].length);
          tokens.push({ type: 'text', text: sep });
          tokens.push({ type: 'link', text: cont[1], href: '#tasks-' + cont[1], copy: cont[1], plain: true });
          last += cont[0].length;
          board = { id: cont[1], end: last };
        }
        PATTERN.lastIndex = last;
        continue;
      }
      if (m[7]) { var repoHref = 'https://github.com/' + REPO_REFS[m[7]] + '/issues/' + m[8];
        tokens.push({ type: 'link', text: m[0], href: repoHref, copy: repoHref }); continue; }
      var raw = trimTrailing(m[4]);
      var href = safeHref(raw);
      // 舊警示寫「看板 #N（/AiHankApps/hub/#tasks）」：緊接在卡號後面的看板網址也開同一張卡。
      if (board && raw === '/AiHankApps/hub/#tasks' && /^[（(]\s*$/.test(source.slice(board.end, m.index))) href = '#tasks-' + board.id;
      // 中樞自己的看板網址（…/hub/#tasks-N）：寫成「看板 #N」、在同一頁打開，不顯示一長串
      var own = /^https:\/\/eclawbot\.com\/AiHankApps\/hub\/(?:\?[^#]*)?#tasks-(\d+)$/i.exec(raw);
      if (own) { tokens.push({ type: 'link', text: '看板 #' + own[1], href: '#tasks-' + own[1], copy: raw }); if (raw.length < m[4].length) tokens.push({ type: 'text', text: m[4].slice(raw.length) }); continue; }
      if (!href) { tokens.push({ type: 'text', text: m[0] }); continue; }
      tokens.push({ type: 'link', text: raw, href: href, copy: raw });
      if (raw.length < m[4].length) tokens.push({ type: 'text', text: m[4].slice(raw.length) });
    }
    if (last < source.length) tokens.push({ type: 'text', text: source.slice(last) });
    return tokens;
  }
  var api = { tokenize: tokenize, safeHref: safeHref, trimTrailing: trimTrailing, isExpiring: isExpiring };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  if (typeof document === 'undefined') return;
  window.HubLinkifyAll = api;
  function toast(msg) {
    var box = document.getElementById('toasts');
    if (!box) return;
    var el = document.createElement('div');
    el.className = 'toast hub-link-toast';
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(function () { el.remove(); }, 2200);
  }
  function copyText(text, btn) {
    function done() { btn.textContent = '已複製'; toast('已複製連結'); setTimeout(function () { btn.textContent = '複製'; }, 1600); }
    function fail() { toast('複製失敗，請長按連結複製'); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fail);
    } else {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy') ? done() : fail(); } catch (e) { fail(); }
      ta.remove();
    }
  }
  function makeLink(tok) {
    var frag = document.createDocumentFragment();
    var a = document.createElement('a');
    // 看板卡連結手機可點範圍 44 以上（hub.css .hub-board-ref）。
    a.className = 'hub-smart-link hub-link-all' + (/^#tasks-\d+$/.test(tok.href) ? ' hub-board-ref' : '') + (tok.plain ? ' hub-board-plain' : '');
    a.href = tok.href;
    a.textContent = tok.text;
    a.setAttribute('aria-label', '開啟連結：' + tok.text);
    if (isExternal(tok.href)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    if (isExpiring(tok.href)) {
      a.title = '這是分享連結，可能已到期；點不開時請向分享者重新取得，或先複製連結。';
      a.classList.add('hub-link-expiring');
    }
    a.addEventListener('click', function (e) { e.stopPropagation(); });
    frag.appendChild(a);
    if (tok.plain) return frag;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hub-link-copy';
    btn.textContent = '複製';
    btn.setAttribute('aria-label', '複製連結：' + tok.copy);
    btn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); copyText(tok.copy, btn); });
    frag.appendChild(btn);
    return frag;
  }
  var SKIP = { A: 1, CODE: 1, PRE: 1, TEXTAREA: 1, INPUT: 1, SCRIPT: 1, STYLE: 1, BUTTON: 1, SELECT: 1, OPTION: 1 };
  function processTextNode(node) {
    var text = node.nodeValue;
    if (!text || !/(https?:|www\.|@|\/AiHankApps|\/portal|(?:看板卡?|任務卡|任務|卡片|board)\s*#?\s*\d|(?:EClaw|chinesewords-web|qa-playbook)#\d|\]\()/i.test(text)) return;
    var tokens = tokenize(text);
    if (!tokens.some(function (t) { return t.type === 'link'; })) return;
    var frag = document.createDocumentFragment();
    tokens.forEach(function (tok) {
      if (tok.type === 'link') frag.appendChild(makeLink(tok));
      else frag.appendChild(document.createTextNode(tok.text));
    });
    node.parentNode.replaceChild(frag, node);
  }
  function addNativeCopy(root) {
    if (!root.querySelectorAll) return;
    root.querySelectorAll('a[href]').forEach(function (a) {
      // data-hub293：任務卡留言裡 hub-ux293.js 已經替這個連結加過複製鈕
      if (a.dataset.hubCopy || a.dataset.hub293 || a.classList.contains('hub-link-all')) return;
      var raw=a.getAttribute('href')||''; if (!/^https?:/i.test(raw)) return;
      if (a.closest && a.closest('header,nav,.brand')) return;
      a.dataset.hubCopy = '1';
      var btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'hub-link-copy'; btn.textContent = '複製';
      btn.setAttribute('aria-label', '複製連結：' + a.href);
      btn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); copyText(a.href, btn); });
      if (a.parentNode) a.parentNode.insertBefore(btn, a.nextSibling);
    });
  }
  function scan(root, textOnly) {
    if (!textOnly) addNativeCopy(root);
    if (!root || !document.createTreeWalker) return;
    var walker = document.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */, {
      acceptNode: function (node) {
        var p = node.parentElement;
        while (p && p !== root) {
          if (SKIP[p.tagName] || p.hasAttribute('data-no-linkify') || p.classList.contains('hub-link-copy')) return 2;
          p = p.parentElement;
        }
        return 1;
      }
    });
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(processTextNode);
  }
  var timer = null;
  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () {
      scan(document.getElementById('view') || document.body);
      var gap = document.querySelector('.gap-report'); // 每日回歸報告放在 #view 外面，要另外掃；只認文字，不替「證據」連結加複製鈕
      if (gap) scan(gap, true);
    }, 120);
  }
  function init() {
    scan(document.body);
    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
