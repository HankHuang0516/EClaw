# Muse coop points backend (board #937, fake data)

Spec: qa-playbook `commander/seat` `docs/commander/projects/muse-coop-20261224.md`.
Boundaries: no group creation/joining, no fees, no payment signup, no external
posting, no new credentials, no real member data. Public repo: fake data only.
Router is NOT mounted and must not go live until transactional persistence,
cross-process atomicity, login method (Hank G) and Dot review are done.

Point values (Hank 2026-12-24, config `DEFAULT_CONFIG`, not hard-coded):
join 30, monthly +30, submission cost 10, approved feedback +3.
Name: Muse 共好圈 (unofficial, not affiliated with Meta). Member panel cancelled (Hank 2026-12-24): backend only; public leaderboard is board #945, private records are not public.
Whether unused points accumulate: pending Hank decision (`accumulate: null`).

- `points.js` — append-only ledger (single type-aware reversals; reserve
  reversal cancels the submission in the same transaction), trusted work
  registry, feedback pending until approved, unique submission/FIFO queue,
  review tasks completed only with approved-feedback evidence, reconciliation
  halt + controlled resume, self/mutual/canned flags with owner appeal,
  serialize/restore rebuild, member self-view with pending feedback.
- `router.js` — member points lookup (401/404/403 policy), not mounted.
- Tests: `node backend/tests/muse-coop-points.test.js` — eight spec scenarios
  plus Dot regression counterexamples R1-R44 (53 cases).
