/* 介紹頁：不是繁體中文的讀者，等譯文套好才顯示，不會先閃一下中文。
   放在 <head> 裡同步載入；譯文 6 秒內沒來就照原文顯示。 */
(function () {
  try {
    var stored = null;
    try { stored = localStorage.getItem('coop-lang'); } catch (e) { /* private mode */ }
    var lang = String(new URLSearchParams(location.search).get('lang') || stored ||
      (navigator.languages && navigator.languages[0]) || navigator.language || 'en').toLowerCase();
    if (lang === 'zh-hant' || lang === 'zh' || /^zh-(tw|hk|mo)(-|$)/.test(lang)) return;
    var root = document.documentElement;
    root.classList.add('coop-i18n-pending');
    var style = document.createElement('style');
    style.textContent = 'html.coop-i18n-pending body{visibility:hidden}';
    document.head.appendChild(style);
    setTimeout(function () { root.classList.remove('coop-i18n-pending'); }, 6000);
  } catch (e) { /* never block the page */ }
})();
