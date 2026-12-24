// 看板 #963：規章頁數字與政策文案由 rules-config.js 設定值生成（單一來源）。
(function () {
  var cfg = window.COOP_RULES_CONFIG || {};
  var phrases = {
    stackJoinMonth: cfg.stackJoinMonth
      ? '入會當月可疊加（入會點數與當月月點都給）'
      : '入會當月不疊加（入會那個月只給一次，不會變成兩份）',
    pointsCarryOver: cfg.pointsCarryOver
      ? '點數沒用完可以累積，不會歸零'
      : '點數沒用完不累積，月底歸零',
    starterFollowerThreshold: (cfg.starterFollowerThreshold === null || cfg.starterFollowerThreshold === undefined)
      ? '「剛起步」不設追蹤數門檻'
      : '「剛起步」追蹤數門檻為 ' + cfg.starterFollowerThreshold + ' 人',
    exitPointsVoid: cfg.exitPointsVoid
      ? '退出後點數作廢'
      : '退出後點數不作廢，保留供日後重新入會使用',
    leaderboardRemoveSameDay: cfg.leaderboardRemoveSameDay
      ? '退出後總榜上的名字當天拿掉'
      : '退出後總榜上的名字不當天拿掉，於下次更新時移除'
  };
  document.querySelectorAll('[data-rule]').forEach(function (el) {
    var key = el.getAttribute('data-rule');
    if (Object.prototype.hasOwnProperty.call(cfg, key) && cfg[key] !== null) {
      el.textContent = String(cfg[key]);
    }
  });
  document.querySelectorAll('[data-rule-text]').forEach(function (el) {
    var key = el.getAttribute('data-rule-text');
    if (Object.prototype.hasOwnProperty.call(phrases, key)) {
      el.textContent = phrases[key];
    }
  });
})();
