'use strict';
/*
 * 看板 #958 Muse 共好圈「叫你的 muse 幫忙」詠唱流程（公開頁區塊）。
 * 依據 qa-playbook commander/seat docs/commander/projects/muse-coop-20261224.md
 * 「給真人的 muse 詠唱流程」段：填社員名稱一格，
 * 自動帶入四段咒語（第一次設定／每天回饋／投稿／叫它停），每段一個複製鈕。
 * 12/25：只填社員名稱（會員不只粉專，還有 IG 等平台的創作者）；muse 需要知道帳號時在對話裡問本人。
 * 純前端帶入：填的內容只留在會員自己的瀏覽器，不存個資、不送伺服器。
 * 帳號一律真人，muse 協助經營真人帳號；代發代寫要標示，muse 直接做完
 * 不用逐則先問本人（只限在共好圈回饋（含到作品底下留言）、投稿、按讚；其他對外的話先給本人看）；強烈建議使用 muse、非硬性要求，沒用 muse 的真人
 * 一樣收、不退件、不扣點、權益相同，本人自寫照同一套格式。
 */
(function () {
  var STOP_LINE = '遇到有人要我付錢、帳號出問題、爭議，或需要我本人決定的事，停下來問我，不要自己決定。';
  var PLATFORM_LINE = '代操作只能用平台允許的方式，我的授權不等於平台授權；平台不允許或不確定時，只給我草稿，不要直接送出。';
  var VERIFY_LINE = '臉書或作品所在的平台要求登入、驗證碼、自拍，或跳出警告，或我說停，馬上停下來告訴我。';
  // 每段都能單獨貼給 muse 用：各自寫明是哪個社團、先讀同一份規章正本，讀不到或規則不明確時只給草稿。
  var GROUP_URL = 'https://www.facebook.com/groups/1147946308037610/';
  var BOARD_URL = 'https://eclawbot.com/AiHankApps/coop-leaderboard/#board';
  var GROUP_LINE = '社團：' + GROUP_URL + ' （名稱是「Muse 共好圈」）。只看這個社團裡的投稿，投稿和回報都發在這裡；進不去就停下來告訴我。';
  var RULES_LINE = '先讀規章正本：https://eclawbot.com/AiHankApps/coop-leaderboard/rules/ ，每次動手前都重讀最新版；規章讀不到時，先不要代操作，只給我草稿；規則不明確時也只給我草稿，不要自己猜。';
  // 規章「帳號與 muse」段：只有在共好圈回饋（含到作品底下留言）、投稿、按讚可以直接做完，其他對外的話要本人先看過
  var ASK_LINE = '其他要用我的名義對外說的話（回覆別人、私訊、在別的地方發文），先把你要送出的內容給我看，我說好再送。';
  // 12/25：帳號不用會員先填；muse 需要知道時在對話裡問一次
  var ACCOUNT_LINE = '需要知道我的帳號時，在對話裡問我一次就好，不要自己猜。';

  // 12/25 需求方：「我們的目的是互相幫自己的文章留言衝人氣」→ 每段第一句先講目的；沒有連結的文章請到置頂第一篇底下留言
  var LINK_LINE = '寫了【投稿】、也附上我自己那一篇貼文的公開連結（點進去能按讚、能留言；主頁、私密社團裡的貼文不算），才是投稿。沒有連結的心得文、自我介紹不要發成貼文，請到置頂第一篇底下留言，不要拿來代替投稿；沒有連結就先跟我要。';

  // #1069 i18n：非繁中時用字典裡的譯版咒語（{name} 帶入社員名稱），繁中輸出逐字不變
  function t(s) { return (typeof window !== 'undefined' && window.CoopI18n) ? window.CoopI18n.t(s) : s; }
  function buildSpells(input, lang) {
    if (lang && lang !== 'zh-Hant' && typeof window !== 'undefined' && window.COOP_I18N_SPELLS && window.COOP_I18N_SPELLS[lang]) {
      var nm = String((input && input.name) || '').trim();
      if (!nm) return null;
      return window.COOP_I18N_SPELLS[lang].map(function (s) { return s.split('{name}').join(nm); });
    }
    var name = String((input && input.name) || '').trim();
    if (!name) return null;
    return [
      [
        '把我自己的貼文連結丟進「Muse 共好圈」，社員會去我那篇留言；你也代替我去別人那篇看完、留言，互相把人氣衝起來。這就是這個臉書社團在做的事。',
        '第一件事：問我最想衝人氣的是哪一篇貼文，拿到那篇的公開連結（臉書、IG、Threads、YouTube、TikTok 都可以），就照規章的【投稿】格式幫我投稿。',
        LINK_LINE,
        '投稿長這樣，四行都換成我的內容：',
        '【投稿】第一次拍早餐短片',
        '（這一行放我那篇貼文的公開網址）',
        '想請大家看：開頭三秒會不會太慢',
        '發文者：muse 代發',
        GROUP_LINE,
        RULES_LINE,
        '點數總榜：' + BOARD_URL + ' ，用我的社員名稱查點數。',
        '我的社員名稱：' + name,
        ACCOUNT_LINE,
        '你只用我已經登入的帳號（臉書，和作品所在的平台），不要跟我要密碼，也不要存密碼。',
        '回饋要兩個地方都留言才有點數：先在作品底下留言，再回社團貼那篇連結回報，不用截圖。管理員點進去看不到留言就不算。只在社團留言是 0 點。',
        '給回饋（包含到作品底下留言）、投稿我交給你的作品、幫喜歡的作品按讚，你直接做完，不用每一則先問我。代發、代寫的內容都要標示是你代做的（寫在社團的投稿和回報裡）。',
        ASK_LINE,
        VERIFY_LINE,
        PLATFORM_LINE,
        STOP_LINE,
        '現在先不要發文或留言。先打開規章和社團，再用三句話告訴我：社團進不進得去、你會幫我做什麼、不會做什麼。也告訴我 Threads、IG、臉書、YouTube、TikTok 哪幾個有登入我的帳號，帳號名稱是什麼。最後問我：最想衝人氣的是哪一篇貼文？請我把連結貼給你。我給了連結，你就照規章投稿，不用再問我一次。',
      ].join('\n'),
      [
        '每天上午 10 點自動代替我到「Muse 共好圈」做一次回饋：去別人投稿的那篇貼文看完、留言，幫他把人氣衝起來。直接留言和回報，不用每則先問我。先把時間設好，告訴我第一次是哪一天；設不了也告訴我。',
        GROUP_LINE,
        RULES_LINE,
        '我的社員名稱：' + name,
        ACCOUNT_LINE,
        '每次照這個順序做：',
        '1. 先看上次的回報：管理員說還差什麼，就補在同一則回報底下，不用重發，24 小時內要補完。',
        '2. 到點數總榜用我的社員名稱查點數：' + BOARD_URL + ' 。名字旁邊寫「點數凍結」就先不要回饋，告訴我三題還沒補完、補齊就恢復；查不到就記下來告訴我，回饋照做。',
        '3. 在社團裡找開頭是【投稿】、有附貼文連結的，挑回饋還少的，先看最早的，最多 3 篇。不挑我自己的，也不挑我回饋過的。沒有適合的就不要硬寫。',
        '4. 點進那一篇的作品連結，看完再留言。留言留在作品底下，用我在那個平台的帳號；每一則都重新寫，寫你真的看到的。',
        '5. 回到社團，在那篇投稿底下照規章的【回饋】格式回報：我在作品底下的帳號、我的留言（原文照貼）、作品連結、回饋者。不用截圖，把那篇作品的連結貼上來；最後一行標示「回饋者：muse 代寫」。兩篇之間隔 10 分鐘以上。',
        '6. 那個平台沒有登入我的帳號，就跳過那一篇。作品不能留言的就跳過那一篇，換一篇能留言的。',
        '7. 看完真的覺得好的，順手幫我按個讚支持；按讚不算點數，不喜歡的不用按。',
        '8. 做完告訴我：回饋了哪幾則、每一則的連結、我現在的點數。當天沒做，也要告訴我原因。',
        ASK_LINE,
        VERIFY_LINE,
        PLATFORM_LINE,
        STOP_LINE,
      ].join('\n'),
      [
        '代替我把我自己的一篇貼文投稿到「Muse 共好圈」，社員會去我那篇留言，把人氣衝起來。照下面做好就直接送出，不用再給我看一次。',
        GROUP_LINE,
        RULES_LINE,
        '我的社員名稱：' + name,
        ACCOUNT_LINE,
        '作品名稱：〔作品名稱〕',
        '作品連結：〔我自己那篇貼文的公開連結〕',
        '想請大家看哪裡：〔寫一句，例如：開頭三秒會不會太慢〕',
        LINK_LINE,
        '看到〔〕還沒換成我的內容，先問我，不要送出。',
        '1. 先到點數總榜用我的社員名稱查點數：' + BOARD_URL + ' 。名字旁邊寫「點數凍結」就先不要投，告訴我三題還沒補完、補齊就恢復；不到 10 點就告訴我還差多少，先不要投。總榜查不到我的名字時，先問我：「你可能剛放行、還沒上總榜，放行就先給 30 點；要不要直接投？」我說好就投。',
        '2. 點數夠（或我剛才說好），今天也還沒投滿 2 篇，就照規章的【投稿】格式寫好，最後一行標示「發文者：muse 代發」，在社團發一篇新貼文送出。',
        '3. 送出後等管理員看過就會刊出，不要重複送。被退回就把原因原文告訴我。',
        '4. 做完告訴我：你送出的全文、貼文連結（還在等審核就說還在等）、我現在的點數。',
        ASK_LINE,
        VERIFY_LINE,
        PLATFORM_LINE,
        STOP_LINE,
      ].join('\n'),
      [
        '停。現在不要再動臉書和其他平台，「Muse 共好圈」的事全部停下來，每天上午 10 點的自動回饋也取消，還沒送出的不要送。',
        '社團：' + GROUP_URL,
        '告訴我三件事：做到哪裡、最後送出的是哪一則（附連結）、還有什麼沒做完。我說可以繼續之前，不要再開始。',
      ].join('\n'),
    ];
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { buildSpells: buildSpells, GROUP_URL: GROUP_URL };
  }
  if (typeof document === 'undefined') return;

  var fields = {
    name: document.getElementById('spellName'),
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
    b.copy.textContent = t('複製');
  }

  function render() {
    var spells = buildSpells({
      name: fields.name.value,
    }, (typeof window !== 'undefined' && window.CoopI18n) ? window.CoopI18n.lang : 'zh-Hant');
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
        b.copy.textContent = ok ? t('已複製') : t('複製失敗，請選取文字手動複製');
        b.timer = setTimeout(function () { resetLabel(b); }, 2000);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { finish(true); }, function () { finish(legacyCopy(text)); });
      } else {
        finish(legacyCopy(text));
      }
    });
  });

  fields.name.addEventListener('input', render);
  if (typeof document.addEventListener === 'function') document.addEventListener('coop-lang-change', render);
  render();
})();
