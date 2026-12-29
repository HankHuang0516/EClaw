/* global document, window, module */
(function () {
  'use strict';
  // #290 智慧連結：把使用者文字裡的網址變成可點超連結。
  // 安全：只允許 http/https、www.（補 https）與站內相對路徑（/ 開頭，非 //）；
  // javascript:/data: 等危險協定不變連結。全部用 DOM textContent 建構，不用 innerHTML，防 XSS。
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
    var url = raw.trim();
    if (/^https?:\/\/[^\s<>"']+$/i.test(url)) return url;
    if (/^www\.[^\s<>"']+$/i.test(url)) return 'https:' + '//' + url;
    if (/^\/(?!\/)[^\s<>"']*$/.test(url)) return url;
    if (/^#[A-Za-z][\w-]*$/.test(url)) return url;
    return null;
  }

  // 看板卡 1341：看板引用共用規則，hub-commander.js 與 hub-linkify-all.js 都用這一份，不要各寫一份。
  // 帶 #（看板#1338／看板 #1338／任務卡 #83）和「看板卡 N」3 位數以上：一定是卡號，
  // 後面只排除 張、件、句、%、小數，所以「看板卡 1338 點不開／分兩支／日報」都要能點。
  // 沒 # 的「看板 N」（3 位數以上）和 1-2 位的「看板卡 N」容易撞到數量、日期、時間，才加排量詞規則。
  var boardLoose = String.raw`(?![\d%])(?!\.\d)(?!\s*[張件句])`;
  var boardStrict = boardLoose + String.raw`(?!\s*[個天年月日點分秒則次項筆位])(?!\s*[:：]\d)(?!\s*[/／]\d{1,2}(?!\d))`;
  var boardRef = {
    source: String.raw`(?:(?:看板卡|看板|任務卡|任務|卡片|board)\s*#\s*|看板卡\s*(?=[1-9]\d{2})|看板卡\s*(?=[1-9]\d?` + boardStrict
      + String.raw`)|看板\s+(?=[1-9]\d{2,5}` + boardStrict + String.raw`))([1-9]\d{0,5})` + boardLoose,
    // 連續編號（、/／ 後面再一個，3 位數以上）：跟著前一個的寫法走；年份和時間一律不算。
    cont: function (head) {
      return new RegExp(String.raw`^\s*[、/／]\s*([1-9]\d{2,5})` + (/^看板\s+\d/.test(head) ? boardStrict : boardLoose + String.raw`(?!\s*年)(?!\s*[:：]\d)`));
    }
  };
  function isExternal(href) { return /^https?:\/\//i.test(href); }
  function makeLink(text, href) {
    var a = document.createElement('a');
    a.className = 'hub-smart-link';
    a.href = href;
    a.textContent = text;
    if (isExternal(href)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    a.addEventListener('click', function (e) { e.stopPropagation(); });
    return a;
  }
  // 依序辨識：程式碼區塊/行內程式碼（不轉）、Markdown 連結、HTML 連結、裸網址。
  var PATTERN = /(```[\s\S]*?```|`[^`\n]+`)|\[([^\]\n]+)\]\(([^)\s]+)\)|<a\s+[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>|(https?:\/\/[^\s<>"'，。、；：！？「」『』【】（）《》〈〉\u3400-\u9fff\uf900-\ufaff]+|www\.[^\s<>"'，。、；：！？「」『』【】（）《》〈〉\u3400-\u9fff\uf900-\ufaff]+|\/(?:api\/aihankapps\/hub|AiHankApps)[^\s<>"'，。、；：！？「」『』【】（）《》〈〉\u3400-\u9fff\uf900-\ufaff]*|#[A-Za-z][\w-]*)/gi;
  function appendText(parent, text) {
    if (text) parent.appendChild(document.createTextNode(text));
  }
  function linkify(parent, text) {
    var source = String(text == null ? '' : text);
    var last = 0, m;
    PATTERN.lastIndex = 0;
    while ((m = PATTERN.exec(source)) !== null) {
      appendText(parent, source.slice(last, m.index));
      last = m.index + m[0].length;
      if (m[1]) { // 程式碼：原樣文字
        appendText(parent, m[1]);
      } else if (m[2] != null) { // Markdown
        var href = safeHref(m[3]);
        if (href) parent.appendChild(makeLink(m[2], href));
        else appendText(parent, m[0]);
      } else if (m[4] != null) { // HTML 連結：只取文字與安全 href，不重複包
        var href2 = safeHref(m[4]);
        var label = m[5].replace(/<[^>]*>/g, '');
        if (href2) parent.appendChild(makeLink(label || m[4], href2));
        else appendText(parent, label || m[0]);
      } else if (m[6]) { // 裸網址
        var trimmed = trimTrailing(m[6]);
        var href3 = safeHref(trimmed);
        if (href3 && trimmed.length > 3) {
          parent.appendChild(makeLink(trimmed, href3));
          appendText(parent, m[6].slice(trimmed.length));
        } else appendText(parent, m[6]);
      }
    }
    appendText(parent, source.slice(last));
    return parent;
  }
  function paragraph(className, text) {
    var p = document.createElement('p');
    if (className) p.className = className;
    return linkify(p, text);
  }
  if (typeof window !== 'undefined') { window.HubBoardRef = boardRef;
    window.HubLinkify = { linkify: linkify, paragraph: paragraph, safeHref: safeHref, trimTrailing: trimTrailing, boardRef: boardRef }; }
  if (typeof module !== 'undefined' && module.exports) module.exports = { boardRef: boardRef };
})();
