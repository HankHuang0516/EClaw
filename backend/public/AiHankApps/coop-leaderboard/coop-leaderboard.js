'use strict';
/*
 * 看板 #945 公開點數總榜（正式頁）。伺服器先彙總（backend/aihankapps-coop-
 * leaderboard945.js 契約），瀏覽器只收到公開列：名次/社員自填名稱/三項數字，
 * 由伺服器注入 window.COOP_LEADERBOARD_PUBLIC_ROWS。正式頁無假會員示意模式，
 * 未接正式資料時為空榜「還沒有人上榜」。Hank 2026-12-24 10:09：一頁總榜、
 * 全員上榜、社員名稱搜尋、不用密碼。搜尋不把人過濾掉：原榜全列保留，
 * 符合名稱的列標記（matched）並跳到第一筆符合列（Dot 複審必修4）。
 */
(function () {
  function validRow(r) {
    return r && Number.isInteger(r.rank) && typeof r.displayName === 'string' && r.displayName
      && Number.isFinite(r.feedbackPoints) && Number.isFinite(r.monthlyFeedbackCount)
      && Number.isFinite(r.balance);
  }
  function isMatch(row, query) {
    const q = String(query || '').trim().toLowerCase();
    return !!q && row.displayName.toLowerCase().includes(q);
  }
  function matchedRanks(rows, query) {
    return rows.filter((r) => isMatch(r, query)).map((r) => r.rank);
  }
  function search(rows, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return rows.slice();
    return rows.filter((r) => r.displayName.toLowerCase().includes(q));
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = { search, validRow, isMatch, matchedRanks };
  }
  if (typeof document === 'undefined') return;

  // 正式總榜接真正資料（Dot event21855 必修4）：fetch public API，
  // 不再只讀 window 注入變數。讀取中、讀不到、真的還沒有人上榜，三種狀況各說各的，
  // 不把未知當零、不顯示假空榜。讀不到時每 15 秒自動再試，最多 5 次。
  let rows = [];
  let connected = false;
  let failed = false;
  let retries = 0;
  const listEl = document.getElementById('boardList');
  const emptyEl = document.getElementById('emptyState');
  const noMatchEl = document.getElementById('noMatch');
  const searchEl = document.getElementById('memberSearch');
  const emptyText = emptyEl.querySelector('p');
  const emptyMessage = emptyText ? emptyText.textContent : '';
  // #1069 i18n：動態訊息走 CoopI18n.t，語言切換時重繪（無 i18n 時維持繁中原文）
  const t = (s) => (typeof window !== 'undefined' && window.CoopI18n ? window.CoopI18n.t(s) : s);
  const faqEmpty = document.getElementById('faqCountEmpty');
  const faqListed = document.getElementById('faqCountListed');

  function render(query, jump) {
    const q = String(query || '').trim();
    listEl.textContent = '';
    let firstMatched = null;
    let matchCount = 0;
    for (const r of rows) {
      const li = document.createElement('li');
      const matched = isMatch(r, q);
      li.className = matched ? 'row matched' : 'row';
      if (matched) {
        li.setAttribute('aria-current', 'true');
        matchCount += 1;
        if (!firstMatched) firstMatched = li;
      }
      for (const [cls, text] of [['rank', r.rank], ['name', r.frozen ? r.displayName + t('（點數凍結）') : r.displayName],
        ['feedback', r.feedbackPoints], ['monthly', r.monthlyFeedbackCount], ['balance', r.balance]]) {
        const span = document.createElement('span');
        span.className = 'cell ' + cls;
        span.textContent = String(text);
        li.appendChild(span);
      }
      listEl.appendChild(li);
    }
    emptyEl.hidden = connected && rows.length !== 0;
    if (emptyText) {
      if (connected) emptyText.textContent = t(emptyMessage);
      else if (!failed) emptyText.textContent = t('正在讀取總榜…');
      else emptyText.textContent = retries <= 5 ? t('總榜暫時讀不到，會自動再試。') : t('總榜暫時讀不到，請重新整理頁面。');
    }
    noMatchEl.hidden = !(rows.length !== 0 && q && matchCount === 0);
    listEl.hidden = rows.length === 0;
    // 常見問題「現在裡面有多少人？」：總榜有人才叫人去數，空榜或讀不到時不叫人數
    if (faqEmpty && faqListed) {
      faqEmpty.hidden = rows.length !== 0;
      faqListed.hidden = rows.length === 0;
    }
    if (jump && firstMatched && firstMatched.scrollIntoView) {
      firstMatched.scrollIntoView({ block: 'center' });
    }
  }

  // 儲存只作可選返回恢復；拋錯（隱私模式等）仍正常渲染搜尋與空榜。
  let savedQuery = '';
  let savedScroll = 0;
  try { savedQuery = sessionStorage.getItem('coop-leaderboard-query') || ''; } catch (e) { savedQuery = ''; }
  try { savedScroll = Number(sessionStorage.getItem('coop-leaderboard-scroll') || 0); } catch (e) { savedScroll = 0; }
  searchEl.value = savedQuery;
  render(savedQuery, false);
  function load() {
    fetch('/api/aihankapps/hub/coop-leaderboard/public', { credentials: 'same-origin' })
      .then((r) => { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then((j) => {
        if (!j || j.success !== true || !Array.isArray(j.rows)) throw new Error('bad payload');
        rows = j.rows.filter(validRow);
        connected = true;
        render(searchEl.value, false);
      })
      .catch(() => {
        failed = true;
        retries += 1;
        render(searchEl.value, false);
        if (retries <= 5) setTimeout(load, 15000);
      });
  }
  load();
  if (typeof document.addEventListener === 'function') document.addEventListener('coop-lang-change', () => render(searchEl.value, false));
  if (savedScroll > 0) window.scrollTo(0, savedScroll);
  searchEl.addEventListener('input', () => {
    try { sessionStorage.setItem('coop-leaderboard-query', searchEl.value); } catch (e) { /* 可選 */ }
    render(searchEl.value, true);
  });
  window.addEventListener('scroll', () => {
    try { sessionStorage.setItem('coop-leaderboard-scroll', String(window.scrollY)); } catch (e) { /* 可選 */ }
  }, { passive: true });
})();
