// Muse coop points backend (fake-data stage, board #937, Dot review fixes).
// Spec: qa-playbook commander/seat docs/commander/projects/muse-coop-20261224.md
// Boundaries: no group creation/joining, no fees, no payment signup, no
// external posting, no new credentials, no real member data. Router stays
// unmounted until login method (Hank G) + Dot review pass.
// Ledger append-only; corrections are single, type-aware reversals.
// Feedback earns only after explicit approval against a trusted work registry.
// State can be serialized/restored (rebuildable); mutations are synchronous
// critical sections so reserve+submit is atomic within one process. A real
// deployment must back this with a transactional store (documented, not faked).
'use strict';
// Hank 2026-12-24 point values (config, not hard-coded in logic):
// join 30, monthly +30, submission cost 10, approved feedback +3. Name: Muse 共好圈 (unofficial).
// Whether unused points accumulate: pending Hank decision.
const DEFAULT_CONFIG = { joinPoints: 30, monthlyPoints: 30, submissionCost: 10, feedbackPoints: 3, accumulate: null, questionsGraceDays: 7 };
const REVIEWERS = 3, MUTUAL_LIMIT = 3;
const HOST_ID = 'host'; // 主辦人投稿的作者：不是社員，沒有點數、不上總榜；社員編號不能用這個字

function createCoop(saved, config = {}) {
  const savedCfg = saved ? (JSON.parse(saved).config || {}) : {};
  const cfg = Object.freeze({ ...DEFAULT_CONFIG, ...savedCfg, ...config });
  for (const k of ['joinPoints','monthlyPoints','submissionCost','feedbackPoints'])
    if (!Number.isInteger(cfg[k]) || cfg[k] < 0 || (k==='submissionCost' && cfg[k]===0))
      throw new Error('invalid config '+k);
  const COST = cfg.submissionCost;
  const members = new Map(), works = new Map(), entries = [], submissions = new Map();
  const feedback = new Map(); // commentId -> record (unique source id)
  const flagList = [], displayOverride = new Map(), reversed = new Set();
  let seq = 0, flagSeq = 0, approvalsHalted = false; const unresolvedReversals = [];
  const queue = []; // FIFO workIds
  const approvalReceipts = new Map(); // receiptId -> 可信核准回執（看板卡 1374 Dot 複審）

  const append = e => { const recordedAt = e.recordedAt || new Date().toISOString(); const row = Object.freeze({ ...e, id: ++seq, at: e.at || recordedAt, recordedAt }); entries.push(row); return row; };
  function balance(memberId) {
    let available = 0, reserved = 0;
    for (const e of entries) {
      if (e.memberId !== memberId) continue;
      if (e.type === 'feedback' || e.type === 'reversal' || e.type === 'refund' || e.type === 'grant') available += e.delta;
      if (e.type === 'reserve') { available -= e.delta; reserved += e.delta; }
      if (e.type === 'release') { available += e.delta; reserved -= e.delta; }
      if (e.type === 'spend') reserved -= e.delta;
      if (e.type === 'forfeit') available -= e.delta;
    }
    return { available, reserved };
  }
  const flag = (kind, memberId, reason, evidence) => {
    const f = { id: ++flagSeq, kind, memberId, reason, evidence, status: 'flagged', at: new Date().toISOString(), reviewer: null };
    flagList.push(f); return f;
  };
  const active = id => members.has(id) && !members.get(id).left;
  // 看板卡 1374（Hank 定案 A）：放行先給 30 點，三題一週內補完；逾期未補點數凍結
  // （不可投稿扣點、回饋不給點），補齊自動恢復，不踢人。舊會員無此欄位＝已補齊，不凍結。
  const DAY_MS = 24 * 3600 * 1000;
  // 日期嚴格驗證（看板卡 1374 Dot 剩項2）：Date.parse 會把 2026-11-31 進位成
  // 12/1、25:00 進位到隔天。收日期的入口一律先驗日曆：格式對但不存在的
  // 日子/時間回 NaN 拒絕，不進位。只收 ISO 日期或日期時間。
  const strictDateMs = (v) => {
    if (typeof v !== 'string') return NaN;
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(v.trim());
    if (!m) return NaN;
    const year = +m[1], month = +m[2], day = +m[3];
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
    if (!daysInMonth || day < 1 || day > daysInMonth) return NaN;
    if (m[4] !== undefined && (+m[4] > 23 || +m[5] > 59 || (m[6] !== undefined && +m[6] > 59))) return NaN;
    if (m[7] && m[7] !== 'Z') {
      const tz = /^[+-](\d{2}):(\d{2})$/.exec(m[7]);
      if (+tz[1] > 14 || +tz[2] > 59) return NaN;
    }
    return Date.parse(v.trim());
  };
  const questionsOf = m => ({
    pending: !!(m && m.questionsDueAt && !m.questionsCompletedAt),
    dueAt: (m && m.questionsDueAt) || null,
    completedAt: (m && m.questionsCompletedAt) || null,
  });
  const isFrozen = (id, at) => {
    const m = members.get(id); if (!m || m.left) return false;
    const q = questionsOf(m); if (!q.pending) return false;
    const t = at ? Date.parse(at) : Date.now();
    return Number.isFinite(t) && t > Date.parse(q.dueAt);
  };
  // 凍結守門（看板卡 1374 Dot 必修＋複審）：判斷看「現在核准／記帳的時間」
  // （recordedAt，沒填就是現在），不看填的事件時間 at——填早時間不能繞過凍結。
  // 唯一例外是歷史紀錄：當時就已核准、現在只是補登。補登不能只填任意日期＋
  // 任意字串：要先由核對者登記可信核准回執 registerApprovalReceipt，綁定
  // 會員、事件種類與 ID（投稿 workId／回饋 commentId／月加點 period／沖銷
  // entryId）、核准時間與來源；核准時間須在入會之後、事件之後、凍結開始
  // （三題期限）之前。回執持久保存（serialize），用過一次就作廢、不可重用；
  // 記帳時 historicalApproval 只帶 {receiptId}，對不上就擋。
  const RECEIPT_KINDS = ['submission', 'feedback', 'monthly', 'reversal'];
  const eventOwner = (kind, eventId) => {
    if (kind === 'submission') { const x = submissions.get(eventId); return x ? x.memberId : undefined; } // 補登投稿在 submit 前先登記回執，綁 workId+會員，submit/核准時再對
    if (kind === 'feedback') { const x = feedback.get(eventId); return x ? x.memberId : null; }
    if (kind === 'reversal') { const x = entries.find(e => e.id === Number(eventId)); return x ? x.memberId : null; }
    return undefined; // monthly：事件就是會員本人的月份，無既有紀錄可對
  };
  const eventAtMs = (kind, eventId) => {
    if (kind === 'submission') { const x = submissions.get(eventId); return x && x.submittedAt ? strictDateMs(x.submittedAt) : null; }
    if (kind === 'feedback') { const x = feedback.get(eventId); return x && x.at ? strictDateMs(x.at) : null; }
    if (kind === 'reversal') { const x = entries.find(e => e.id === Number(eventId)); return x ? strictDateMs(x.at) : null; }
    if (kind === 'monthly' && /^\d{4}-(0[1-9]|1[0-2])$/.test(String(eventId || '')))
      return Date.parse(`${eventId}-01T00:00:00.000Z`); // 月加點事件時間＝該月開始
    return null;
  };
  function registerApprovalReceipt({ receiptId, memberId, kind, eventId, approvedAt, source, reviewer } = {}) {
    receiptId = String(receiptId ?? '').trim(); eventId = String(eventId ?? '').trim();
    if (!receiptId || !memberId || !eventId) return { ok: false, reason: 'receipt_ids_required' };
    if (!RECEIPT_KINDS.includes(kind)) return { ok: false, reason: 'receipt_kind_invalid' };
    if (!String(source || '').trim() || !String(reviewer || '').trim())
      return { ok: false, reason: 'receipt_source_reviewer_required' };
    if (approvalReceipts.has(receiptId)) return { ok: false, reason: 'receipt_duplicate' };
    const m = members.get(memberId);
    if (!m) return { ok: false, reason: 'not_active_member' };
    const approvedMs = strictDateMs(approvedAt || '');
    if (!Number.isFinite(approvedMs)) return { ok: false, reason: 'receipt_approved_at_invalid' };
    if (approvedMs < Date.parse(m.joinedAt)) return { ok: false, reason: 'receipt_before_join' };
    const q = questionsOf(m);
    if (q.dueAt && approvedMs > Date.parse(q.dueAt)) return { ok: false, reason: 'receipt_after_deadline' };
    const owner = eventOwner(kind, eventId);
    if (owner !== undefined && owner !== memberId) return { ok: false, reason: 'receipt_event_mismatch' };
    const evMs = eventAtMs(kind, eventId);
    if (evMs !== null && Number.isFinite(evMs) && approvedMs < evMs)
      return { ok: false, reason: 'receipt_before_event' };
    const receipt = { receiptId, memberId, kind, eventId,
      approvedAt: new Date(approvedMs).toISOString(),
      source: String(source).trim().slice(0, 500), reviewer: String(reviewer).trim(),
      registeredAt: new Date().toISOString(), usedAt: null, usedFor: null };
    approvalReceipts.set(receiptId, receipt);
    return { ok: true, receipt: { ...receipt } };
  }
  // 凍結中要放行：回執必須存在、未用過、綁的會員/種類/事件都對得上。
  // 使用時再核對一次時序（Dot 剩項1）：事件時間 ≤ 核准時間 ≤ 補題期限。
  // 登記時事件可能還不存在（先登記投稿/月份、核准寫入會第 1 天，事件第 8 天
  // 才產生），或期限後來縮短；只在登記時看不夠。事件時間讀不到就擋（預設拒絕），
  // 擋下不作廢回執、帳本不動。投稿/回饋/月加點/沖銷四種都走這裡。
  const receiptFor = (id, kind, eventId, historicalApproval, eventAt) => {
    const receiptId = String((historicalApproval || {}).receiptId ?? '').trim();
    if (!receiptId) return null;
    const r = approvalReceipts.get(receiptId);
    if (!r || r.usedAt || r.memberId !== id || r.kind !== kind || r.eventId !== String(eventId ?? ''))
      return null;
    const m = members.get(id); if (!m) return null;
    const approvedMs = strictDateMs(r.approvedAt);
    const evMs = eventAt !== undefined ? strictDateMs(eventAt) : eventAtMs(kind, eventId);
    if (!Number.isFinite(approvedMs) || !Number.isFinite(evMs)) return null;
    if (evMs > approvedMs) return null;
    if (approvedMs < strictDateMs(m.joinedAt)) return null;
    const q = questionsOf(m);
    if (q.dueAt && approvedMs > strictDateMs(q.dueAt)) return null;
    return r;
  };
  const frozenBlocked = (id, kind, eventId, { recordedAt, historicalApproval, eventAt } = {}) => {
    if (!isFrozen(id, recordedAt)) return false;
    return !receiptFor(id, kind, eventId, historicalApproval, eventAt);
  };
  const consumeReceipt = (id, kind, eventId, historicalApproval, eventAt) => {
    const r = receiptFor(id, kind, eventId, historicalApproval, eventAt);
    if (r) { r.usedAt = new Date().toISOString(); r.usedFor = `${kind}:${eventId}`; }
    return r ? r.receiptId : null;
  };
  // 退出：剩下的點數作廢，寫成一筆流水；舊的流水留著
  const forfeit = (memberId, { reason, reviewer } = {}) => {
    const { available } = balance(memberId);
    if (available <= 0) return 0;
    append({ type: 'forfeit', memberId, delta: available, reason: reason || null, reviewer: reviewer || null });
    return available;
  };

  function validCompleted(s) {
    return new Set(s.tasks.filter(t => {
      if (t.status !== 'completed' || !t.evidence) return false;
      const f = feedback.get(t.evidence);
      const e = entries.find(x => x.type === 'feedback' && x.commentId === t.evidence);
      return f && f.status === 'approved' && e && !reversed.has(e.id);
    }).map(t => t.reviewerId));
  }
  function processQueue() { return; // legacy auto-approve disabled: muse-1 approveSubmission only
    while (!approvalsHalted && queue.length) {
      const workId = queue[0], s = submissions.get(workId);
      if (!s || s.status !== 'queued') { queue.shift(); continue; }
      if (validCompleted(s).size < REVIEWERS) break;
      const cost = s.cost ?? COST;
      if (balance(s.memberId).reserved < cost) break;
      s.status = 'approved'; queue.shift();
      append({ type: 'spend', memberId: s.memberId, workId, delta: cost });
    }
  }
  const api = {
    config: Object.freeze({ ...cfg }),
    addMember(id, { at, recordedAt, questionsPending = true } = {}) {
      if (id === HOST_ID) return { ok: false, reason: 'reserved_id' };
      if (members.has(id)) return { ok: false, reason: 'exists' };
      const joinedAt = at || recordedAt || new Date().toISOString();
      if (!Number.isFinite(strictDateMs(joinedAt))) return { ok: false, reason: 'invalid_joined_at' };
      const due = new Date(strictDateMs(joinedAt) + cfg.questionsGraceDays * DAY_MS).toISOString();
      members.set(id, { left: false, grants: [], joinedAt,
        questionsDueAt: questionsPending ? due : null,
        questionsCompletedAt: questionsPending ? null : joinedAt });
      // 放行當下先給點，不等三題（看板卡 1374）。
      append({ type: 'grant', memberId: id, delta: cfg.joinPoints, reason: 'join', at, recordedAt });
      return { ok: true, questionsDueAt: questionsPending ? due : null };
    },
    // 三題補齊：凍結自動恢復（不補發、不扣回，點數一直在帳上）。
    completeQuestions(memberId, { at, reason, reviewer, verifiedAt } = {}) {
      const m = members.get(memberId);
      if (!m || m.left) return { ok: false, reason: 'not_active_member' };
      if (m.questionsCompletedAt) return { ok: true, duplicate: true, completedAt: m.questionsCompletedAt };
      // 補齊時間要驗證（Dot 必修）：非法日期、未來時間都不解除凍結；
      // 可信核對時間（verifiedAt，預設現在）與理由、核對人一起留著。
      const nowMs = Date.now();
      const verifiedMs = verifiedAt ? strictDateMs(verifiedAt) : nowMs;
      // 可信核對時間為上限（未來一律拒絕，不留容許分鐘數）、入會時間為下限。
      if (!Number.isFinite(verifiedMs))
        return { ok: false, reason: 'invalid_completed_at' };
      const completedMs = at ? strictDateMs(at) : verifiedMs;
      if (!Number.isFinite(completedMs) || completedMs > verifiedMs
        || completedMs < strictDateMs(m.joinedAt))
        return { ok: false, reason: 'invalid_completed_at' };
      m.questionsCompletedAt = new Date(completedMs).toISOString();
      m.questionsCompletedVerifiedAt = new Date(verifiedMs).toISOString();
      m.questionsCompletedReason = reason || null;
      m.questionsCompletedBy = reviewer || null;
      return { ok: true, completedAt: m.questionsCompletedAt,
        verifiedAt: m.questionsCompletedVerifiedAt, frozen: false };
    },
    // 套用到既有未補三題者：重設一週期限（寫明理由與操作者，稽核在呼叫端）。
    setQuestionsDeadline(memberId, dueAt, { reason, reviewer } = {}) {
      const m = members.get(memberId);
      if (!m || m.left) return { ok: false, reason: 'not_active_member' };
      if (!reviewer || !String(reason || '').trim()) return { ok: false, reason: 'reason_required' };
      if (!Number.isFinite(strictDateMs(dueAt))) return { ok: false, reason: 'invalid_due_at' };
      m.questionsDueAt = new Date(dueAt).toISOString(); m.questionsCompletedAt = null;
      return { ok: true, questionsDueAt: m.questionsDueAt };
    },
    registerApprovalReceipt,
    approvalReceipts: () => [...approvalReceipts.values()].map(r => ({ ...r })),
    questionsStatus(memberId, at) {
      const m = members.get(memberId); if (!m) return null;
      return { ...questionsOf(m), frozen: isFrozen(memberId, at) };
    },
    isFrozen,
    grantMonthly(memberId, period, { recordedAt, historicalApproval } = {}) {
      const m = members.get(memberId);
      if (!m || m.left) return { ok: false, reason: 'not_active_member' };
      period = String(period || '').trim();
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return { ok: false, reason: 'invalid_period' };
      if (m.noGrantThrough && period <= m.noGrantThrough) return { ok: false, reason: 'before_rejoin' };
      m.grants = m.grants || [];
      if (m.grants.includes(period)) return { ok: false, reason: 'duplicate_period' };
      if (!Number.isInteger(cfg.monthlyPoints) || cfg.monthlyPoints < 0) return { ok: false, reason: 'invalid_config' };
      if (frozenBlocked(memberId, 'monthly', period, { recordedAt, historicalApproval })) return { ok: false, reason: 'points_frozen' };
      const receiptId = consumeReceipt(memberId, 'monthly', period, historicalApproval);
      m.grants.push(period);
      append({ type: 'grant', memberId, delta: cfg.monthlyPoints, reason: 'monthly', period, historicalReceiptId: receiptId });
      return { ok: true };
    },
    registerWork(workId, authorId) { if (!works.has(workId)) works.set(workId, { authorId }); },
    // 主辦人投稿：直接算刊出，不扣點、不寫流水；社員去回饋照一般投稿計點。
    publishHostWork(workId, { reviewer, reason, at } = {}) {
      if (!workId || !reviewer || !String(reason || '').trim()) return { ok: false, reason: 'reason_required' };
      const existing = submissions.get(workId);
      if (existing) return existing.host ? { ok: true, duplicate: true, approvedAt: existing.approvedAt } : { ok: false, reason: 'source_conflict' };
      if (works.has(workId)) return { ok: false, reason: 'source_conflict' };
      const approvedAt = at || new Date().toISOString();
      works.set(workId, { authorId: HOST_ID });
      submissions.set(workId, { memberId: HOST_ID, host: true, status: 'approved', tasks: [], cost: 0, approvedBy: reviewer, approveReason: reason, approvedAt });
      return { ok: true, approvedAt };
    },
    balance,
    ledger: () => entries.map(e => Object.freeze({ ...e })),
    flags: () => flagList.map(f => Object.freeze(JSON.parse(JSON.stringify(f)))),
    canReview: id => active(id),
    updateEntry() { throw new Error('ledger is append-only'); },
    deleteEntry() { throw new Error('ledger is append-only'); },
    reverse(entryId, reason, reviewer, { recordedAt, historicalApproval } = {}) {
      const orig = entries.find(e => e.id === entryId);
      if (!orig) throw new Error('entry not found');
      if (reversed.has(entryId)) throw new Error('already reversed');
      if (!reviewer) throw new Error('reviewer required');
      if (frozenBlocked(orig.memberId, 'reversal', entryId, { recordedAt, historicalApproval, eventAt: orig.at })) throw new Error('points_frozen');
      const lastForfeit = entries.filter(e => e.type === 'forfeit' && e.memberId === orig.memberId && !reversed.has(e.id)).pop();
      if (lastForfeit && lastForfeit.id > entryId) throw new Error('entry forfeited');
      if (orig.type === 'release') throw new Error('release cannot be reversed directly');
      if (orig.type === 'reserve' && entries.some(x => (x.type === 'spend' || x.type === 'release') && x.workId === orig.workId && x.id > orig.id))
        throw new Error('reserve already settled');
      if ((orig.type === 'feedback' || orig.type === 'grant') && balance(orig.memberId).available < orig.delta) {
        approvalsHalted = true;
        if (!unresolvedReversals.some(u => u.entryId === entryId && !u.cancelled))
          unresolvedReversals.push({ entryId, memberId: orig.memberId, needed: orig.delta, available: balance(orig.memberId).available, reason });
        throw new Error('insufficient balance to reverse; approvals halted for reconciliation');
      }
      reversed.add(entryId);
      consumeReceipt(orig.memberId, 'reversal', entryId, historicalApproval, orig.at);
      if (orig.type === 'reserve') {
        const sub = submissions.get(orig.workId);
        if (sub && sub.status === 'queued') {
          sub.status = 'cancelled_reversal';
          const qi = queue.indexOf(orig.workId); if (qi >= 0) queue.splice(qi, 1);
        }
        const rel = append({ type: 'release', memberId: orig.memberId, workId: orig.workId, delta: orig.delta, reverses: entryId, reason, reviewer });
        processQueue();
        return rel;
      }
      if (orig.type === 'spend' || orig.type === 'forfeit')
        return append({ type: 'refund', memberId: orig.memberId, workId: orig.workId, delta: orig.delta, reverses: entryId, reason, reviewer });
      const row = append({ type: 'reversal', memberId: orig.memberId, delta: -orig.delta, reverses: entryId, reason, reviewer });
      if (orig.type === 'feedback' && orig.commentId) {
        const sub = submissions.get(orig.workId);
        if (sub) for (const t of sub.tasks)
          if (t.status === 'completed' && t.evidence === orig.commentId) { t.status = 'assigned'; t.evidence = null; }
      }
      return row;
    },
    // Submit feedback for review; no points until approveFeedback.
    submitFeedback({ memberId, workId, commentId, text, at }) { commentId = String(commentId ?? '').trim();
      if (!memberId || !workId || !commentId) return { ok: false, reason: 'missing_id' };
      if (!active(memberId)) return { ok: false, reason: 'not_active_member' };
      const work = works.get(workId);
      if (!work) return { ok: false, reason: 'unknown_work' };
      if (feedback.has(commentId)) return { ok: false, reason: 'duplicate' };
      for (const f of feedback.values())
        if (f.memberId === memberId && f.workId === workId && (f.status === 'pending' || f.status === 'approved'))
          return { ok: false, reason: 'already_reviewed' };
      if (memberId === work.authorId) { flag('self', memberId, 'self-review is not allowed', { workId, commentId }); return { ok: false, reason: 'self_review' }; }
      const body = String(text || '').trim();
      // 規章 v13（2026-12-25）：留言寫得好不好、長短，都不是給點條件；給點前的核對在 accounts.js。
      feedback.set(commentId, { commentId, memberId, workId, authorId: work.authorId, text: body, status: 'pending', reviewer: null, at: at || null });
      return { ok: true, status: 'pending' };
    },
    approveFeedback(commentId, reviewer, reason, { at, recordedAt, historicalApproval } = {}) { commentId = String(commentId ?? '').trim();
      if (approvalsHalted) return { ok: false, reason: 'reconcile_halt' };
      const f = feedback.get(commentId);
      if (!f || f.status !== 'pending') return { ok: false, reason: 'not_pending' };
      if (!reviewer) return { ok: false, reason: 'reviewer_required' };
      if (!active(f.memberId)) return { ok: false, reason: 'member_left' };
      if (frozenBlocked(f.memberId, 'feedback', commentId, { recordedAt, historicalApproval, eventAt: f.at })) return { ok: false, reason: 'points_frozen' };
      const receiptId = consumeReceipt(f.memberId, 'feedback', commentId, historicalApproval, f.at);
      f.status = 'approved'; f.reviewer = reviewer; f.reason = reason || null; f.approvedAt = at || new Date().toISOString();
      append({ type: 'feedback', memberId: f.memberId, workId: f.workId, commentId, authorId: f.authorId, delta: cfg.feedbackPoints, reviewer, reason: reason || null, at, recordedAt, historicalReceiptId: receiptId });
      const ab = entries.filter(e => e.type === 'feedback' && e.memberId === f.memberId && e.authorId === f.authorId).length;
      const ba = entries.filter(e => e.type === 'feedback' && e.memberId === f.authorId && e.authorId === f.memberId).length;
      if (ab >= MUTUAL_LIMIT && ba >= MUTUAL_LIMIT && !flagList.some(x => x.kind === 'mutual' && x.pair === [f.memberId, f.authorId].sort().join('|')))
        Object.assign(flag('mutual', f.memberId, 'fixed pair mutual reviewing', { pair: [f.memberId, f.authorId] }), { pair: [f.memberId, f.authorId].sort().join('|') });
      return { ok: true };
    },
    rejectFeedback(commentId, reviewer, reason) { commentId = String(commentId ?? '').trim();
      const f = feedback.get(commentId);
      if (!f || f.status !== 'pending') return { ok: false, reason: 'not_pending' };
      f.status = 'rejected'; f.reviewer = reviewer; f.reason = reason;
      return { ok: true };
    },
    submit({ memberId, workId, at, recordedAt, historicalApproval }) {
      if (!active(memberId)) return { status: 'rejected_left' };
      if (frozenBlocked(memberId, 'submission', workId, { recordedAt, historicalApproval,
        eventAt: at || recordedAt || new Date().toISOString() })) return { status: 'rejected_frozen' };
      const existing = submissions.get(workId);
      if (existing) return existing.memberId === memberId
        ? { status: existing.status, idempotent: true }
        : { status: 'rejected_duplicate_work' };
      const reg = works.get(workId);
      if (reg && reg.authorId !== memberId) return { status: 'rejected_not_author' };
      if (!reg) works.set(workId, { authorId: memberId });
      if (approvalsHalted) return { status: 'rejected_reconcile' };
      if (balance(memberId).available < COST) return { status: 'rejected_insufficient' };
      append({ type: 'reserve', memberId, workId, delta: COST, at, recordedAt });
      submissions.set(workId, { memberId, status: 'queued', tasks: [], cost: COST, submittedAt: at || recordedAt || new Date().toISOString() });
      queue.push(workId);
      return { status: 'queued' };
    },
    approveSubmission(workId, { reviewer, reviewers = ['muse-1'], reason, at, recordedAt, historicalApproval } = {}) { // reviewers：現在可以核可的人（muse-1，加上值班指定的一位代班）
      const s = submissions.get(workId);
      if (!s || s.status !== 'queued') return { ok: false, reason: 'submission_not_queued' };
      if (!reviewers.includes(reviewer)) return { ok: false, reason: 'reviewer_must_be_muse_1' };
      if (!String(reason||'').trim()) return { ok: false, reason: 'reason_required' };
      if (approvalsHalted) return { ok: false, reason: 'reconcile_halt' };
      // 凍結前送出的投稿保留原位（queued），補齊三題後再審，不退件不扣點。
      if (frozenBlocked(s.memberId, 'submission', workId, { recordedAt, historicalApproval, eventAt: s.submittedAt }))
        return { ok: false, reason: 'points_frozen', status: 'queued' };
      const cost = s.cost ?? COST;
      if (balance(s.memberId).reserved < cost) return { ok: false, reason: 'insufficient_reserved' };
      s.status = 'approved'; s.approvedBy = reviewer; s.approveReason = reason || null;
      s.approvedAt = at || new Date().toISOString();
      const qi = queue.indexOf(workId); if (qi >= 0) queue.splice(qi, 1);
      append({ type: 'spend', memberId: s.memberId, workId, delta: cost, at, recordedAt, historicalReceiptId: consumeReceipt(s.memberId, 'submission', workId, historicalApproval, s.submittedAt) });
      return { ok: true, status: 'approved', approvedBy: reviewer, approvedAt: s.approvedAt };
    },
    rejectSubmission(workId, { reviewer, reason, at } = {}) {
      const s = submissions.get(workId);
      if (!s || s.status !== 'queued') return { ok: false, reason: 'submission_not_queued' };
      if (!reviewer) return { ok: false, reason: 'reviewer_required' };
      if (!String(reason||'').trim()) return { ok: false, reason: 'reason_required' };
      s.status = 'rejected'; s.rejectedBy = reviewer; s.rejectReason = reason || null;
      s.rejectedAt = new Date().toISOString();
      const qi = queue.indexOf(workId); if (qi >= 0) queue.splice(qi, 1);
      append({ type: 'release', memberId: s.memberId, workId, delta: s.cost ?? COST });
      return { ok: true, status: 'rejected' };
    },
    assignReviewers(workId, reviewerIds) {
      const s = submissions.get(workId);
      if (!s || s.status !== 'queued') return { status: s ? s.status : 'not_found' };
      for (const r of reviewerIds)
        if (r !== s.memberId && active(r) && !s.tasks.some(t => t.reviewerId === r && t.status !== 'removed'))
          s.tasks.push({ reviewerId: r, status: 'assigned', evidence: null });
      const valid = s.tasks.filter(t => (t.status === 'assigned' || t.status === 'completed') && active(t.reviewerId));
      return { status: 'queued', reviewers: valid.length, completed: s.tasks.filter(t => t.status === 'completed').length };
    },
    completeReviewTask(workId, reviewerId, commentId) { commentId = String(commentId ?? '').trim();
      const s = submissions.get(workId);
      if (!s) return { ok: false, reason: 'not_found' };
      if (s.status !== 'queued') return { ok: false, reason: 'submission_not_queued' };
      const task = s.tasks.find(t => t.reviewerId === reviewerId && t.status === 'assigned');
      if (!task) return { ok: false, reason: 'no_assigned_task' };
      const f = feedback.get(commentId);
      if (!f || f.status !== 'approved' || f.memberId !== reviewerId || f.workId !== workId)
        return { ok: false, reason: 'no_approved_feedback_evidence' };
      const fbEntry = entries.find(e => e.type === 'feedback' && e.commentId === commentId);
      if (!fbEntry || reversed.has(fbEntry.id)) return { ok: false, reason: 'feedback_reversed' };
      task.status = 'completed'; task.evidence = commentId;
      processQueue();
      return { ok: true, submission: s.status, completed: validCompleted(s).size };
    },
    leave(memberId) {
      const m = members.get(memberId); if (!m) return { reservedReleased: 0, queuedCancelled: 0, tasksRemoved: 0 };
      m.left = true;
      let reservedReleased = 0, queuedCancelled = 0, tasksRemoved = 0;
      for (const [workId, s] of submissions) {
        for (const t of s.tasks) if (t.reviewerId === memberId && t.status === 'assigned') { t.status = 'removed'; tasksRemoved++; }
        if (s.memberId === memberId && s.status === 'queued') {
          s.status = 'cancelled_left'; queuedCancelled++;
          const qi = queue.indexOf(workId); if (qi >= 0) queue.splice(qi, 1);
          append({ type: 'release', memberId, workId, delta: s.cost ?? COST });
          reservedReleased += s.cost ?? COST;
        }
      }
      processQueue();
      return { reservedReleased, queuedCancelled, tasksRemoved };
    },
    forfeit,
    // 退出後再加入：原本的編號，點數從 0 開始，不再送入會點；through（YYYY-MM）那個月以前的每月點數都不補。
    rejoin(memberId, { through, reason, reviewer, at } = {}) {
      const m = members.get(memberId);
      if (!m || !m.left) return { ok: false, reason: 'not_left' };
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(through || '')) return { ok: false, reason: 'invalid_period' };
      forfeit(memberId, { reason, reviewer });
      m.left = false; m.noGrantThrough = through;
      const rejoinedAt = at || new Date().toISOString();
      m.questionsDueAt = new Date(Date.parse(rejoinedAt) + cfg.questionsGraceDays * DAY_MS).toISOString();
      m.questionsCompletedAt = null;
      return { ok: true };
    },
    reconcile() {
      const mismatches = [];
      for (const id of members.keys()) {
        const real = balance(id);
        const shown = displayOverride.get(id);
        if (shown && (shown.available !== real.available || shown.reserved !== real.reserved))
          mismatches.push({ memberId: id, ledger: real, shown });
        if (real.available < 0 || real.reserved < 0) mismatches.push({ memberId: id, ledger: real, shown: 'negative' });
      }
      // orphan reserves: reserve entry whose submission is gone/cancelled without release
      for (const e of entries) if (e.type === 'reserve') {
        const s = submissions.get(e.workId);
        const released = entries.some(x => (x.type === 'release' || x.type === 'spend') && x.workId === e.workId && x.id > e.id);
        if ((!released && (!s || s.memberId !== e.memberId || s.status === 'cancelled_left')) || (released && s && s.status === 'queued' && entries.some(x=>x.type==='release'&&x.workId===e.workId)))
          mismatches.push({ memberId: e.memberId, orphanReserve: e.workId });
      }
      if (mismatches.length) approvalsHalted = true;
      return { ok: mismatches.length === 0, mismatches, approvalsHalted };
    },
    cancelUnresolvedReversal(entryId, reviewer, reason) {
      const u = unresolvedReversals.find(x => x.entryId === entryId && !x.cancelled);
      if (!u || !reviewer || !reason) return { ok: false, reason: 'not_found_or_missing_reviewer_reason' };
      u.cancelled = { reviewer, reason, at: new Date().toISOString() };
      return { ok: true };
    },
    resumeApprovals(reviewer) {
      if (!reviewer) return { ok: false, reason: 'reviewer_required' };
      const still = unresolvedReversals.filter(u => !reversed.has(u.entryId) && !u.cancelled);
      if (still.length) return { ok: false, reason: 'unresolved_reversal', unresolved: still.map(u => Object.freeze(JSON.parse(JSON.stringify(u)))) };
      const rec = api.reconcile();
      if (!rec.ok) return { ok: false, reason: 'still_mismatched', mismatches: rec.mismatches };
      approvalsHalted = false;
      processQueue();
      return { ok: true, resumedBy: reviewer };
    },
    appeal(flagId, memberId, note) {
      const f = flagList.find(x => x.id === flagId);
      if (!f) return { status: 'not_found' };
      if (f.memberId !== memberId) return { status: 'rejected_not_owner' };
      f.status = 'appeal_pending'; f.appeal = { memberId, note, at: new Date().toISOString() };
      return { status: f.status };
    },
    memberView(memberId) {
      if (!members.has(memberId)) return null;
      return { memberId, left: members.get(memberId).left, ...balance(memberId),
        questions: { ...questionsOf(members.get(memberId)), frozen: isFrozen(memberId) },
        queue: [...submissions].filter(([, s]) => s.memberId === memberId)
          .map(([workId, s]) => ({ workId, status: s.status, reviewers: s.tasks.filter(t => t.status === 'assigned' && active(t.reviewerId)).length })),
        pendingFeedback: [...feedback.values()].filter(f => f.memberId === memberId)
          .map(f => ({ commentId: f.commentId, workId: f.workId, status: f.status, reason: f.reason || null })),
        entries: entries.filter(e => e.memberId === memberId) };
    },
    serialize() {
      return JSON.stringify({ config: Object.freeze({ ...cfg }), members: [...members], works: [...works], entries, submissions: [...submissions].map(([k, v]) => [k, v]),
        feedback: [...feedback], flagList, reversed: [...reversed], queue, seq, flagSeq, approvalsHalted, unresolvedReversals, approvalReceipts: [...approvalReceipts] });
    },
    _tamperDisplayBalance(memberId, value) {
      displayOverride.set(memberId, typeof value === 'number' ? { available: value, reserved: balance(memberId).reserved } : value);
    },
  };
  if (saved) {
    const s = JSON.parse(saved);
    for (const [k, v] of s.members) members.set(k, v);
    for (const [k, v] of s.works) works.set(k, v);
    entries.push(...s.entries.map(e => Object.freeze({ ...e })));
    for (const [k, v] of s.submissions) submissions.set(k, v);
    for (const [k, v] of s.feedback) feedback.set(k, v);
    flagList.push(...s.flagList);
    for (const id of s.reversed) reversed.add(id);
    queue.push(...s.queue); seq = s.seq; flagSeq = s.flagSeq; approvalsHalted = s.approvalsHalted; unresolvedReversals.push(...(s.unresolvedReversals || []));
    for (const [k, v] of (s.approvalReceipts || [])) approvalReceipts.set(k, v);
  }
  return api;
}
module.exports = { createCoop, DEFAULT_CONFIG, REVIEWERS, HOST_ID };
