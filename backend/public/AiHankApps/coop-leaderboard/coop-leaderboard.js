'use strict';
/*
 * 看板 #945 公開點數總榜（正式頁）。伺服器先彙總（backend/aihankapps-coop-
 * leaderboard945.js 契約），瀏覽器只收到公開列：名次/社員自填名稱/三項數字，
 * 由伺服器注入 window.COOP_LEADERBOARD_PUBLIC_ROWS。正式頁無假會員示意模式，
 * 未接正式資料時為空榜「還沒有人上榜」。Hank 2026-12-24 10:09：一頁總榜、
 * 全員上榜、社員名稱搜尋、不用密碼。
 */
(function () {
  function validRow(r) {
    return r && Number.isInteger(r.rank) && typeof r.displayName === 'string' && r.displayName
      && Number.isFinite(r.feedbackPoints) && Number.isFinite(r.monthlyFeedbackCount)
      && Number.isFinite(r.balance);
  }
  function search(rows, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return rows.slice();
    return rows.filter((r) => r.displayName.toLowerCase().includes(q));
  }
  if (typeof module === 'object' && module.exports) module.exports = { search, validRow };
  if (typeof document === 'undefined') return;

  const injected = (typeof window !== 'undefined' && window.COOP_LEADERBOARD_PUBLIC_ROWS) || [];
  const rows = (Array.isArray(injected) ? injected : []).filter(validRow);
  const listEl = document.getElementById('boardList');
  const emptyEl = document.getElementById('emptyState');
  const noMatchEl = document.getElementById('noMatch');
  const searchEl = document.getElementById('memberSearch');

  function render(query) {
    const shown = search(rows, query);
    listEl.textContent = '';
    for (const r of shown) {
      const li = document.createElement('li');
      li.className = 'row';
      for (const [cls, text] of [['rank', r.rank], ['name', r.displayName],
        ['feedback', r.feedbackPoints], ['monthly', r.monthlyFeedbackCount], ['balance', r.balance]]) {
        const span = document.createElement('span');
        span.className = 'cell ' + cls;
        span.textContent = String(text);
        li.appendChild(span);
      }
      listEl.appendChild(li);
    }
    emptyEl.hidden = rows.length !== 0;
    noMatchEl.hidden = !(rows.length !== 0 && shown.length === 0);
    listEl.hidden = shown.length === 0;
  }

  // 儲存只作可選返回恢復；拋錯（隱私模式等）仍正常渲染搜尋與空榜。
  let savedQuery = '';
  let savedScroll = 0;
  try { savedQuery = sessionStorage.getItem('coop-leaderboard-query') || ''; } catch (e) { savedQuery = ''; }
  try { savedScroll = Number(sessionStorage.getItem('coop-leaderboard-scroll') || 0); } catch (e) { savedScroll = 0; }
  searchEl.value = savedQuery;
  render(savedQuery);
  if (savedScroll > 0) window.scrollTo(0, savedScroll);
  searchEl.addEventListener('input', () => {
    try { sessionStorage.setItem('coop-leaderboard-query', searchEl.value); } catch (e) { /* 可選 */ }
    render(searchEl.value);
  });
  window.addEventListener('scroll', () => {
    try { sessionStorage.setItem('coop-leaderboard-scroll', String(window.scrollY)); } catch (e) { /* 可選 */ }
  }, { passive: true });
})();
