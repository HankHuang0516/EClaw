'use strict';
/*
 * 看板 #945【Muse共好圈⑦】公開點數總榜（一頁，全員上榜）。
 * 唯一依據：qa-playbook commander/seat docs/commander/projects/muse-coop-20261224.md 第五節
 * ＋ Hank 2026-12-24 10:09 定案（值班 muse-11 落卡）：查看自己的點數不用密碼、
 * 所有會員都上總榜、用社員名稱自己查總榜看點數。查詢碼／「我的點數」分頁／
 * 上榜選擇全部取消；退回原因、申訴、違規紀錄不放公開頁。
 * 與 #938 中樞總表同一本流水帳：本頁只讀同一份 ledger 彙總（欄位 id/memberCode/
 * kind/delta/at/status），數字與中樞總表一致；#938 照舊只有 Hank 看。
 * 公開頁只露社員名稱與數字，不露臉書名稱、連結、頭像、付費狀態。
 * 正式資料未接上前 members/ledger 為空，顯示「還沒有人上榜」，不放假會員；
 * 假資料只在 ?demo=1 示意模式出現並明確標示。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CoopLeaderboard = api;
})(typeof window !== 'undefined' ? window : null, function () {
  // 點數設定值（定案）：入會 30、每月 +30、投稿扣 10、合格回饋 +3。
  const POINTS = Object.freeze({ join: 30, monthly: 30, post: -10, feedback: 3 });

  // 台北時間的年月（UTC+8），本月回饋則數以此為準。
  function taipeiYearMonth(date) {
    const t = new Date(date.getTime() + 8 * 60 * 60 * 1000);
    return t.getUTCFullYear() * 100 + (t.getUTCMonth() + 1);
  }

  /*
   * 從同一本流水帳彙總總榜：
   * - 全員上榜（沒有回饋紀錄的會員也列，數字為 0）。
   * - 排名看「回饋別人賺到的點數」（kind=feedback 的 delta 合計，含沖銷負數），
   *   不看目前剩餘點數；同分看本月回饋則數，再看社員名稱。
   * - 只算 status=approved（或未標 status 的舊筆目）；同一筆 id 重複只算一次。
   * - 目前點數 = 全部核准筆目 delta 合計（入會/每月/投稿/回饋/沖銷）。
   */
  function aggregate(members, ledger, now) {
    const at = now instanceof Date ? now : new Date(now || Date.now());
    const thisMonth = taipeiYearMonth(at);
    const rows = new Map();
    for (const m of members || []) {
      if (!m || typeof m.memberCode !== 'string' || !m.memberCode) continue;
      if (typeof m.displayName !== 'string' || !m.displayName) continue;
      if (!rows.has(m.memberCode)) {
        rows.set(m.memberCode, {
          memberCode: m.memberCode,
          displayName: m.displayName,
          feedbackPoints: 0,
          monthlyFeedbackCount: 0,
          balance: 0,
        });
      }
    }
    const seen = new Set();
    for (const e of ledger || []) {
      if (!e || typeof e.id !== 'string' || !e.id || seen.has(e.id)) continue;
      seen.add(e.id);
      const row = rows.get(e.memberCode);
      if (!row) continue; // 不在會員名單的筆目不進公開榜
      if (e.status && e.status !== 'approved') continue;
      const delta = Number(e.delta);
      if (!Number.isFinite(delta)) continue;
      row.balance += delta;
      if (e.kind === 'feedback') {
        row.feedbackPoints += delta;
        const when = new Date(e.at);
        if (delta > 0 && !Number.isNaN(when.getTime()) && taipeiYearMonth(when) === thisMonth) {
          row.monthlyFeedbackCount += 1;
        }
      }
    }
    const sorted = [...rows.values()].sort((a, b) =>
      b.feedbackPoints - a.feedbackPoints
      || b.monthlyFeedbackCount - a.monthlyFeedbackCount
      || a.displayName.localeCompare(b.displayName, 'zh-Hant'));
    sorted.forEach((row, i) => { row.rank = i + 1; });
    return sorted;
  }

  // 用社員名稱搜尋（不分大小寫、去頭尾空白）；名次保留全榜名次。
  function search(rows, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return rows.slice();
    return rows.filter((r) => r.displayName.toLowerCase().includes(q));
  }

  // 對帳：總榜數字合計必須等於流水帳核准筆目合計（與 #938 同一本帳）。
  function reconcile(members, ledger, now) {
    const rows = aggregate(members, ledger, now);
    const codes = new Set(rows.map((r) => r.memberCode));
    const seen = new Set();
    let ledgerBalance = 0;
    let ledgerFeedback = 0;
    for (const e of ledger || []) {
      if (!e || typeof e.id !== 'string' || !e.id || seen.has(e.id)) continue;
      seen.add(e.id);
      if (!codes.has(e.memberCode)) continue;
      if (e.status && e.status !== 'approved') continue;
      const delta = Number(e.delta);
      if (!Number.isFinite(delta)) continue;
      ledgerBalance += delta;
      if (e.kind === 'feedback') ledgerFeedback += delta;
    }
    const boardBalance = rows.reduce((s, r) => s + r.balance, 0);
    const boardFeedback = rows.reduce((s, r) => s + r.feedbackPoints, 0);
    return {
      ok: boardBalance === ledgerBalance && boardFeedback === ledgerFeedback,
      boardBalance, ledgerBalance, boardFeedback, ledgerFeedback,
    };
  }

  // 示意假資料（只在 ?demo=1 出現，畫面標明假資料示意；正式頁不放假會員）。
  const DEMO = Object.freeze({
    members: [
      { memberCode: 'DEMO-1', displayName: '小葵（假名）' },
      { memberCode: 'DEMO-2', displayName: '阿哲（假名）' },
      { memberCode: 'DEMO-3', displayName: '米粒（假名）' },
      { memberCode: 'DEMO-4', displayName: '大樹（假名）' },
    ],
    ledger: [
      { id: 'demo-1', memberCode: 'DEMO-1', kind: 'join', delta: 30, at: '2026-12-01T09:00:00+08:00', status: 'approved' },
      { id: 'demo-2', memberCode: 'DEMO-1', kind: 'feedback', delta: 3, at: '2026-12-20T09:00:00+08:00', status: 'approved' },
      { id: 'demo-3', memberCode: 'DEMO-1', kind: 'feedback', delta: 3, at: '2026-12-21T09:00:00+08:00', status: 'approved' },
      { id: 'demo-4', memberCode: 'DEMO-1', kind: 'post', delta: -10, at: '2026-12-22T09:00:00+08:00', status: 'approved' },
      { id: 'demo-5', memberCode: 'DEMO-2', kind: 'join', delta: 30, at: '2026-12-01T09:00:00+08:00', status: 'approved' },
      { id: 'demo-6', memberCode: 'DEMO-2', kind: 'feedback', delta: 3, at: '2026-12-20T10:00:00+08:00', status: 'approved' },
      { id: 'demo-7', memberCode: 'DEMO-3', kind: 'join', delta: 30, at: '2026-12-02T09:00:00+08:00', status: 'approved' },
      { id: 'demo-8', memberCode: 'DEMO-4', kind: 'join', delta: 30, at: '2026-12-03T09:00:00+08:00', status: 'approved' },
      { id: 'demo-9', memberCode: 'DEMO-4', kind: 'feedback', delta: 3, at: '2026-11-20T09:00:00+08:00', status: 'approved' },
      { id: 'demo-10', memberCode: 'DEMO-4', kind: 'feedback', delta: 3, at: '2026-11-21T09:00:00+08:00', status: 'approved' },
      { id: 'demo-11', memberCode: 'DEMO-4', kind: 'feedback', delta: 3, at: '2026-11-22T09:00:00+08:00', status: 'approved' },
    ],
  });

  return { POINTS, aggregate, search, reconcile, DEMO };
});

// ---- 畫面（瀏覽器才跑）----
if (typeof document !== 'undefined') {
  const api = window.CoopLeaderboard;
  const params = new URLSearchParams(window.location.search);
  const isDemo = params.get('demo') === '1';
  const data = isDemo ? api.DEMO : (window.COOP_LEADERBOARD_DATA || { members: [], ledger: [] });
  const rows = api.aggregate(data.members, data.ledger, new Date());

  const listEl = document.getElementById('boardList');
  const emptyEl = document.getElementById('emptyState');
  const noMatchEl = document.getElementById('noMatch');
  const searchEl = document.getElementById('memberSearch');
  const demoEl = document.getElementById('demoBanner');
  if (isDemo && demoEl) demoEl.hidden = false;

  function render(query) {
    const shown = api.search(rows, query);
    listEl.textContent = '';
    for (const r of shown) {
      const li = document.createElement('li');
      li.className = 'row';
      const cells = [
        ['rank', String(r.rank)],
        ['name', r.displayName],
        ['feedback', String(r.feedbackPoints)],
        ['monthly', String(r.monthlyFeedbackCount)],
        ['balance', String(r.balance)],
      ];
      for (const [cls, text] of cells) {
        const span = document.createElement('span');
        span.className = 'cell ' + cls;
        span.textContent = text;
        li.appendChild(span);
      }
      listEl.appendChild(li);
    }
    emptyEl.hidden = rows.length !== 0;
    noMatchEl.hidden = !(rows.length !== 0 && shown.length === 0);
    listEl.hidden = shown.length === 0;
  }

  // 返回時回到同一個搜尋字與捲動位置（設計手冊：返回回到上一步）。
  const savedQuery = sessionStorage.getItem('coop-leaderboard-query') || '';
  searchEl.value = savedQuery;
  render(savedQuery);
  const savedScroll = Number(sessionStorage.getItem('coop-leaderboard-scroll') || 0);
  if (savedScroll > 0) window.scrollTo(0, savedScroll);

  searchEl.addEventListener('input', () => {
    sessionStorage.setItem('coop-leaderboard-query', searchEl.value);
    render(searchEl.value);
  });
  window.addEventListener('scroll', () => {
    sessionStorage.setItem('coop-leaderboard-scroll', String(window.scrollY));
  }, { passive: true });
}
