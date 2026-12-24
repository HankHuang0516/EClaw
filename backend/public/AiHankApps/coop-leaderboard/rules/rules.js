// 看板 #963：規章頁數字由 rules-config.js 設定值填入。
(function () {
  var cfg = window.COOP_RULES_CONFIG || {};
  document.querySelectorAll('[data-rule]').forEach(function (el) {
    var key = el.getAttribute('data-rule');
    if (Object.prototype.hasOwnProperty.call(cfg, key) && cfg[key] !== null) {
      el.textContent = String(cfg[key]);
    }
  });
})();
