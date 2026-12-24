# Muse coop points backend (board #937, fake data)

Spec: qa-playbook `commander/seat` `docs/commander/projects/muse-coop-20261224.md`.
Boundaries: no group creation/joining, no fees, no payment signup, no external
posting, no new credentials, no real member data. Public repo: fake data only.

- `points.js` — append-only ledger (corrections by reversal), feedback +1 with
  member+work+comment_id dedupe, 3 points reserve/queue/approve with three
  different reviewers, leave handling, reconciliation halt, self/mutual/canned
  flags with appeal, member self-view.
- `router.js` — member points lookup; not mounted until login method (Hank
  item G) is decided and Dot reviews.
- Tests: `node backend/tests/muse-coop-points.test.js` (eight spec scenarios
  plus ledger append-only).

Pending Hank decisions (do not decide here): A name, B what the fee buys,
C first-share waiver / earn cap, D operator vs supervisor, E test group,
F 7-day refund, G login method.
