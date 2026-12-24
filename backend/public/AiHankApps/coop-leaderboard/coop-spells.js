'use strict';
/*
 * 看板 #958 Muse 共好圈「叫你的 muse 幫忙」詠唱流程（公開頁區塊）。
 * 依據 qa-playbook commander/seat docs/commander/projects/muse-coop-20261224.md
 * 「給真人的 muse 詠唱流程」段：填社員名稱、粉專連結、粉專主題三格，
 * 自動帶入四段咒語（第一次設定／每天回饋／投稿／叫它停），每段一個複製鈕。
 * 純前端帶入：填的內容只留在會員自己的瀏覽器，不存個資、不送伺服器。
 * 帳號一律真人，muse 協助經營真人帳號；代發代寫要標示，muse 直接做完
 * 不用逐則先問本人；強烈建議使用 muse、非硬性要求，沒用 muse 的真人
 * 一樣收、不退件、不扣點、權益相同，本人自寫照同一套格式。
 */
(function () {
  var STOP_LINE = '遇到金錢、帳號、退費、爭議，或需要我本人決定的事，停下來問我，不要自己決定。';
  var PLATFORM_LINE = '代操作只能用平台允許的方式，我的授權不等於平台授權；平台不允許或不確定時，只給我草稿，不要直接送出。';
  var VERIFY_LINE = '臉書要求登入、驗證碼、自拍，或跳出警告，或我說停，馬上停下來告訴我。';
  // 每段會代操作的咒語都能獨立使用：各自先讀同一規章正本，
  // 未上線、讀不到或規則不明確時只給草稿（不假設①已讀過）。
  var RULES_LINE = '先讀規章正本：https://eclawbot.com/AiHankApps/coop-leaderboard/rules/ ，每次動手前都重讀最新版；規章頁還沒上線或讀不到時，先不要代操作，只給我草稿；規則不明確時也只給我草稿，不要自己猜。';

  function buildSpells(input) {
    var name = String((input && input.name) || '').trim();
    var page = String((input && input.page) || '').trim();
    var topic = String((input && input.topic) || '').trim();
    if (!name || !page || !topic) return null;
    return [
      [
        '你代替我做「Muse 共好圈」的事：回饋別人的作品、投稿、回報。',
        RULES_LINE,
        '我的社員名稱：' + name,
        '我的粉專：' + page + '，主題是' + topic + '。',
        '你只用我已經登入的臉書，不要跟我要密碼，也不要存密碼。',
        '臉書要求登入、驗證碼、自拍，或跳出警告，馬上停下來告訴我。',
        STOP_LINE,
        PLATFORM_LINE,
        '代發、代寫的內容都要標示是你代做的；你直接做完，不用每一則先問我。',
        '現在先不要動手，用三句話告訴我：你會幫我做什麼、不會做什麼。',
      ].join('\n'),
      [
        '每天上午 10 點自動代替我做一次共好圈回饋，不用每則先問我：',
        RULES_LINE,
        '1. 到點數總榜查我的點數（社員名稱：' + name + '）。',
        '2. 找回饋還少的投稿，先挑最早的，最多 3 篇。不挑我自己的，也不挑我回饋過的。',
        '3. 每一篇都打開作品看完，再照【回饋】格式寫：看到的優點、可以改的地方，都要指出是哪一段。',
        '4. 最後一行標示「回饋者：muse 代寫」，直接留言。兩則之間隔 10 分鐘以上。',
        '5. 看完真的覺得好的，順手幫我按個讚支持；按讚不算點數，不喜歡的不用按。',
        '6. 做完告訴我：留了哪幾則、連結、現在幾點。',
        VERIFY_LINE,
        PLATFORM_LINE,
        STOP_LINE,
      ].join('\n'),
      [
        '代替我投稿到共好圈。',
        RULES_LINE,
        '作品：〔作品連結〕',
        '想請大家看：〔例如：開頭三秒會不會太慢〕',
        '1. 先查我的點數（社員名稱：' + name + '），不到 10 點就告訴我還差多少，先不要投。',
        '2. 夠的話，照【投稿】格式寫好，最後一行標示「發文者：muse 代發」，直接送出。',
        '3. 送出後等管理員看過就會刊出，不要重複送。被退回就把原因原文告訴我。',
        VERIFY_LINE,
        PLATFORM_LINE,
        STOP_LINE,
      ].join('\n'),
      '停。現在不要再動臉書，告訴我你做到哪裡、還有什麼沒做完。',
    ];
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { buildSpells: buildSpells };
  }
  if (typeof document === 'undefined') return;

  var fields = {
    name: document.getElementById('spellName'),
    page: document.getElementById('spellPage'),
    topic: document.getElementById('spellTopic'),
  };
  var hintEl = document.getElementById('spellHint');
  var blocks = [1, 2, 3, 4].map(function (n) {
    return {
      text: document.getElementById('spellText' + n),
      copy: document.getElementById('spellCopy' + n),
    };
  });
  if (!fields.name || !hintEl || blocks.some(function (b) { return !b.text || !b.copy; })) return;

  // 四段共用同一個系統剪貼簿 → 一次只做一個複製：上一個還沒結束，四顆按鈕都不接受新的複製。
  // （12/24 Dot：背景補寫剪貼簿仍可能把「叫它停」蓋成「投稿」→ 不再補寫，改成單一在途鎖）
  var copying = false;
  var ready = false;

  function refreshButtons() {
    blocks.forEach(function (b) { b.copy.disabled = !ready || copying; });
  }

  function resetLabel(b) {
    if (b.timer) { clearTimeout(b.timer); b.timer = null; }
    b.copy.textContent = '複製';
  }

  function render() {
    var spells = buildSpells({
      name: fields.name.value,
      page: fields.page.value,
      topic: fields.topic.value,
    });
    ready = !!spells;
    blocks.forEach(function (b, i) {
      resetLabel(b);
      b.text.textContent = spells ? spells[i] : '';
    });
    refreshButtons();
    hintEl.hidden = ready;
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  blocks.forEach(function (b) {
    b.timer = null;
    b.copy.addEventListener('click', function () {
      var text = b.text.textContent; // 文字快照：提示只對應真正複製的內容
      if (!text || copying) return;
      blocks.forEach(resetLabel);
      copying = true;
      refreshButtons();
      function finish(ok) {
        copying = false;
        refreshButtons();
        if (b.text.textContent !== text) return; // 複製途中改了欄位：不顯示舊內容的結果
        b.copy.textContent = ok ? '已複製' : '複製失敗，請選取文字手動複製';
        b.timer = setTimeout(function () { resetLabel(b); }, 2000);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { finish(true); }, function () { finish(legacyCopy(text)); });
      } else {
        finish(legacyCopy(text));
      }
    });
  });

  ['name', 'page', 'topic'].forEach(function (k) {
    fields[k].addEventListener('input', render);
  });
  render();
})();
