// Muse coop points backend (fake-data stage, board #937).
// Spec: qa-playbook commander/seat docs/commander/projects/muse-coop-20261224.md
// Boundaries: no group creation/joining, no fees, no payment signup,
// no external posting, no new credentials, no real member data.
// Ledger is append-only; corrections are reversal entries.
'use strict';
const COST = 3;          // 3 points per approved share (spec 1.5)
const REVIEWERS = 3;     // three different members give feedback (spec 1.5)
const MUTUAL_LIMIT = 3;  // fixed pair exchanging >=3 each way is flagged
const CANNED = [/^(讚|好|推|棒|great|nice|good|\+1)[!！。.~]*$/i];

function createCoop() {
  const members = new Map();   // id -> {left:boolean}
  const entries = [];          // append-only ledger
  const seenFeedback = new Set(); // memberId|workId|commentId and workId|commentId
  const submissions = new Map();  // workId -> {memberId,status,reviewers:Set}
  const flagList = [];
  const displayOverride = new Map(); // test-only tamper hook for scenario 7
  let seq = 0, flagSeq = 0, approvalsHalted = false;

  const append = (e) => { const row = Object.freeze({ id: ++seq, at: new Date().toISOString(), ...e }); entries.push(row); return row; };
  function balance(memberId) {
    let available = 0, reserved = 0;
    for (const e of entries) {
      if (e.memberId !== memberId) continue;
      if (e.type === 'feedback' || e.type === 'reversal') available += e.delta;
      if (e.type === 'reserve') { available -= e.delta; reserved += e.delta; }
      if (e.type === 'release') { available += e.delta; reserved -= e.delta; }
      if (e.type === 'spend') reserved -= e.delta;
    }
    return { available, reserved };
  }
  const flag = (kind, memberId, reason) => { const f = { id: ++flagSeq, kind, memberId, reason, status: 'flagged' }; flagList.push(f); return f; };

  return {
    addMember(id) { if (!members.has(id)) members.set(id, { left: false }); },
    balance,
    ledger: () => entries.slice(),
    flags: () => flagList.slice(),
    canReview: (id) => members.has(id) && !members.get(id).left,
    updateEntry() { throw new Error('ledger is append-only'); },
    deleteEntry() { throw new Error('ledger is append-only'); },
    reverse(entryId, reason) {
      const orig = entries.find(e => e.id === entryId);
      if (!orig) throw new Error('entry not found');
      return append({ type: 'reversal', memberId: orig.memberId, delta: -orig.delta, reverses: entryId, reason });
    },
    awardFeedback({ memberId, workId, commentId, authorId, text }) {
      if (!members.has(memberId) || members.get(memberId).left) return { ok: false, reason: 'not_active_member' };
      if (memberId === authorId) { flag('self', memberId, 'self-review is not allowed'); return { ok: false, reason: 'self_review' }; }
      const body = String(text || '').trim();
      if (body.length < 10 || CANNED.some(r => r.test(body))) { flag('canned', memberId, 'canned or too-short feedback'); return { ok: false, reason: 'canned' }; }
      const key = `${memberId}|${workId}|${commentId}`, linkKey = `${workId}|${commentId}`;
      if (seenFeedback.has(key) || seenFeedback.has(linkKey)) return { ok: false, reason: 'duplicate' };
      seenFeedback.add(key); seenFeedback.add(linkKey);
      append({ type: 'feedback', memberId, workId, commentId, authorId, delta: 1 });
      // mutual-farming detection: fixed pair exchanging repeatedly
      const ab = entries.filter(e => e.type === 'feedback' && e.memberId === memberId && e.authorId === authorId).length;
      const ba = entries.filter(e => e.type === 'feedback' && e.memberId === authorId && e.authorId === memberId).length;
      if (ab >= MUTUAL_LIMIT && ba >= MUTUAL_LIMIT && !flagList.some(f => f.kind === 'mutual' && f.pair === [memberId, authorId].sort().join('|')))
        Object.assign(flag('mutual', memberId, 'fixed pair mutual reviewing'), { pair: [memberId, authorId].sort().join('|') });
      return { ok: true };
    },
    submit({ memberId, workId }) {
      if (!members.has(memberId) || members.get(memberId).left) return { status: 'rejected_left' };
      if (approvalsHalted) return { status: 'rejected_reconcile' };
      if (balance(memberId).available < COST) return { status: 'rejected_insufficient' };
      append({ type: 'reserve', memberId, workId, delta: COST });
      submissions.set(workId, { memberId, status: 'queued', reviewers: new Set() });
      return { status: 'queued' };
    },
    assignReviewers(workId, reviewerIds) {
      const s = submissions.get(workId);
      if (!s || s.status !== 'queued') return { status: s ? s.status : 'not_found' };
      for (const r of reviewerIds) if (r !== s.memberId && members.has(r) && !members.get(r).left) s.reviewers.add(r);
      if (s.reviewers.size < REVIEWERS) return { status: 'queued', reviewers: s.reviewers.size };
      s.status = 'approved';
      append({ type: 'spend', memberId: s.memberId, workId, delta: COST });
      return { status: 'approved', reviewers: s.reviewers.size };
    },
    leave(memberId) {
      const m = members.get(memberId); if (!m) return { reservedReleased: 0, queuedCancelled: 0 };
      m.left = true;
      let reservedReleased = 0, queuedCancelled = 0;
      for (const s of submissions.values()) {
        if (s.memberId === memberId && s.status === 'queued') {
          s.status = 'cancelled_left'; queuedCancelled++;
          append({ type: 'release', memberId, workId: [...submissions].find(([, v]) => v === s)[0], delta: COST });
          reservedReleased += COST;
        }
      }
      return { reservedReleased, queuedCancelled };
    },
    reconcile() {
      const mismatches = [];
      for (const id of members.keys()) {
        const real = balance(id).available + balance(id).reserved;
        const shown = displayOverride.has(id) ? displayOverride.get(id) : real;
        if (shown !== real) mismatches.push({ memberId: id, ledger: real, shown });
      }
      if (mismatches.length) approvalsHalted = true;
      return { ok: mismatches.length === 0, mismatches, approvalsHalted };
    },
    appeal(flagId, memberId, note) {
      const f = flagList.find(x => x.id === flagId);
      if (!f) return { status: 'not_found' };
      f.status = 'appeal_pending'; f.appeal = { memberId, note };
      return { status: f.status };
    },
    // Member self-view: only own points/queue/entries (spec 1.8).
    memberView(memberId) {
      return { memberId, ...balance(memberId),
        queue: [...submissions].filter(([, s]) => s.memberId === memberId).map(([workId, s]) => ({ workId, status: s.status, reviewers: s.reviewers.size })),
        entries: entries.filter(e => e.memberId === memberId) };
    },
    _tamperDisplayBalance(memberId, value) { displayOverride.set(memberId, value); },
  };
}
module.exports = { createCoop, COST, REVIEWERS };
