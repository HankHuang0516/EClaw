# Private Timehut GIF reviews

Hank (2026-11-22) requested ten numbered operation GIFs, a separate feedback UX per item, human-intervention alerts and hourly follow-up on new comments. The original ten fixes are already approved; revised 08/09 uses the approved embedded tag-save design. This surface never implies full E2E acceptance.

The Timehut page (`/AiHankApps/hub/#app-timehut`) mounts `hub-qa.js`. Active review GIFs open inline by default and load as they approach the viewport. Each active preview can be folded or reopened. Its folded state stays in memory for that revision. Use Load more to continue reviewing the batch. Archived GIFs load when the reviewer presses Play. The active media area keeps its size during loading. Background updates reconcile the cards in place so the GIF and feedback field stay in place.

Review and media responses use the existing administrator gate and private/no-store headers. Original GIFs are stored in the existing private R2 bucket under `aihankapps-hub/qa/`, outside the public Git repository and outside the device-file expiration table. Only an operator over the existing Railway deployment channel may upload media or publish snapshots/results. SHA-256 and GIF signature checks verify newly uploaded review assets.

Routes, also discoverable in `/api/help`'s existing hub category:

- `GET /api/aihankapps/hub/qa/timehut?after=0`: selected/default snapshot, append-only comments after this global ID (500/page), results, `nextCursor`, `hasMore`. Optional `batch=timehut-batch02` selects a batch and filters comments/results. **Without `batch`, comments paginate across ALL batches**, including archived history; results identify their batch. `summary=1` returns batch metadata and item counts without sending card bodies. Never returns object-storage keys or capability URLs.
- `GET /api/aihankapps/hub/qa/timehut/items?batch=timehut-batch02&offset=0` pages the cards in review order, with `nextOffset`, `total` and `hasMore`. Default page size is 50 and the optional limit is at most 100. Match the opaque `batchVersion` from the summary and each page to avoid combining different snapshots. The existing administrator and private/no-store protections apply to active and archived card pages.
- `GET /api/aihankapps/hub/qa/timehut/media/01?batch=timehut-batch02`: that batch's original GIF, proxied with administrator authentication. Omitted batch always means legacy01, even when a newer batch is active.
- `POST /api/aihankapps/hub/qa/timehut/comments`: `{requestId: UUID, batch?, item: "01", revision, decision: "comment"|"changes"|"approve", body}`. Administrator and exact same-origin required. The request UUID remains globally unique and bound to its batch: an exact retry returns the original row; different content or cross-batch reuse is 409. Stale revisions are 409; drafts remain in the page module across rerenders. No HTTP update/delete/import endpoints exist.
- `GET /api/debug/aihankapps-hub-qa` is available only on a local machine (404 in production and on every Railway environment), with the same administrator gate. Production operator reads supply the corresponding audit state.

Own tables: `aihankapps_hub_qa_batches`, `aihankapps_hub_qa_comments`, `aihankapps_hub_qa_results`. No product/account/photo tables are modified. Comments and operator responses are append-only. Results reference an existing batch/item and optional exact comment ID in that same batch/item. A stable `result_key` remains globally unique and bound to the batch. Exact retries are idempotent. Changed responses or cross-batch reuse reject with `QA_RESULT_CONFLICT`. Do not reuse keys in a later batch. Snapshot publication verifies the media originals for every included item. Existing comments retain their original batch and revision.

Operator commands (only the operator's existing Railway login; no exported database/R2 credentials):

```
node tools/aihankapps-hub/qa.js upload /PRIVATE/uploads.json
node tools/aihankapps-hub/qa.js publish /PRIVATE/batch.json
node tools/aihankapps-hub/qa.js append /PRIVATE/append.json
node tools/aihankapps-hub/qa.js revise /PRIVATE/revise.json
node tools/aihankapps-hub/qa.js read 0
node tools/aihankapps-hub/qa.js read 0 timehut-batch02
node tools/aihankapps-hub/qa.js read-items timehut-batch02 0
node tools/aihankapps-hub/qa.js result /PRIVATE/result.json
```

Batch IDs are bounded strings matching `/^timehut-batch[0-9]{2,6}$/` with a positive numeric suffix; `timehut-batch01` is the legacy batch. Zero, one-digit suffixes, more than six digits, nonstrings and path-like values are invalid. Preserve the exact ID spelling everywhere.

Uploads JSON accepts a nonempty list of `{batch?,item,path,sha256,size}` entries with distinct batch/item pairs. Item numbers continue from 01 through 10, 99, 100 and beyond. Use the intended batch on every entry for new reviews. Only an absent `batch` defaults to `timehut-batch01`; explicit null/empty/invalid values reject before any upload. The bridge passes each entry's batch to `prepareMedia({batch,item,sha256,size})`; the backend derives `mediaKey(item,sha256,batch=legacy)` under `aihankapps-hub/qa/timehut/<batch>/`. Receipts include batch/item/hash/bytes/uploaded, never storage capabilities. Do not re-upload archived originals; publication retries do not authorize changing stored originals.

Batch JSON has `{id: "timehut-batch02", app: "timehut", reviewState: "active", ...}` and a nonempty contiguous set of items. Each card has `{id,revision,sha256,bytes,mediaKey,title,before,after,status,releaseStatus}`. `publish` forwards the whole snapshot for small batches. A larger snapshot must retain every previous card when published as an extension, and a stale smaller snapshot cannot truncate it.

To keep adding cards, use `append` with `{batch,offset,items,progress?}`. The offset is the number already published, and the first new card is numbered `offset + 1`. Upload the corresponding GIFs first. The CLI splits a large list into requests that fit the transport. The server verifies every newly published GIF and commits each slice against the stored offset. Rerunning the same input safely replays accepted slices. A conflicting rewrite or gap rejects with `QA_EXTENSION_CONFLICT`. The request and page limits bound each transfer. There is no fixed card count per batch.

To replace a single active card, upload its GIF and use `revise` with `{batch,previousRevision,item}`. Set `item.revision` to a new revision. The update requires the exact current revision, except for an idempotent retry of an already stored item. Prior comments and results stay linked to their original record. Archived cards stay frozen.

For a progress-only update use an empty `items` array at the exact current offset and provide `progress` with any of the four journal fields. For an archive without retransmitting the entire snapshot, send an empty `items` array and `archive` equal to the SHA-256 of the JSON array of `[id,revision,sha256,bytes]` for all cards in review order. `cardFingerprint` in `backend/aihankapps-hub-qa-scope.js` computes this value from the paged readback. The archive operation checks both count and fingerprint under the existing lock.

Results JSON has `{batch?,key,item,commentId?,body}`; omission retains legacy01 compatibility. New results require that batch and item to exist; a supplied comment must belong to that same batch/item. Results can append processing notes to archived history without altering its frozen snapshot.

`read AFTER_ID [BATCH_ID]` forwards an optional selection to `read(pool,{after,batch?})`. `read 0` retains the old envelope with no batch property and works with the current single-batch deployment. After the multibatch backend is deployed, unfiltered reads cover every batch. A selected read's cursor is for that filtered view: never copy it into the global feedback checkpoint or mix selected and unfiltered cursors. The CLI returns one page; keep reading `nextCursor` while `hasMore` is true. `updates` always paginates the unfiltered feed, regardless of any display batch in a checkpoint.

Signed PUT capabilities exist only in the operator bridge's memory until upload completes. Never redirect raw `prepare-media` output to files, print it, place it in a checkpoint, or expose it to the browser. Use only the final upload receipts for evidence. Database/R2 credentials stay in the service's existing runtime configuration; operator commands neither export nor print them.

## Batch lifecycle, migration and deployment order

At most one batch may be active. Publishing a new active batch while another is active rejects with `QA_ACTIVE_BATCH_CONFLICT`. Archive the current batch first with the verified count and fingerprint. Small batches may also be archived by publishing the original private snapshot with only `reviewState: "archived"` changed. Browser/read projections omit `mediaKey`. Preserve all items, revisions, original media references, metadata, coverage and limitations.

Replacing an active item's media requires a new revision. Publication rejects the same batch/item/revision with different SHA-256, byte count or media reference as `QA_REVISION_CONFLICT`, under the same transaction lock used by comments. Existing feedback stays attached to its original revision; an old form cannot approve the replacement.

Once archived, all review items, revisions, original media and other review metadata are frozen. Reactivation rejects with `QA_BATCH_ARCHIVED`. Exact retries are idempotent. The four E2E journal fields `coverage`, `coverageNote`, `phaseSummary` and `updatedAt` may still advance using a progress-only append or a verified full publish for small batches. Start the next numbered batch with its own originals and decisions. Comments and results remain append-only and batch-linked.

Migration adds `batch TEXT NOT NULL DEFAULT 'timehut-batch01'` to existing result rows, retaining their IDs, keys, bodies, comment links and timestamps. Existing batch01 snapshot/media/comments remain unchanged. Preserve the existing global unique constraint on comment request UUIDs and result keys; do not drop it or replace it with per-batch uniqueness. The backend performs the migration through its normal guarded preparation; this document does not authorize a separate production database write.

For a separately authorized deployment:

1. Complete the parent-owned review, PR/CI, deployment approval and actual-release H inspection. Pause operator publication during rollout, then deploy the multibatch backend and container operator script first, including result migration, batch validation, archive freezing and the single-active conflict guard. Verify legacy `read 0` and archived01 retention before publishing anything new. An older backend can ignore unknown batch selectors, so do not use a new ID against it or resume an old publisher after batch02 exists. Rolling back to singleton code after publication needs a separate preservation plan.
2. Deploy/use the matching local operator tooling and batch-aware Hub UI. Retain admin/no-store/origin controls. Selected history must carry its own batch on reads/media/comments/results; global updates must remain unfiltered. Upload the new batch's verified originals privately; upload alone does not publish or archive anything.
3. Explicitly archive the current active snapshot if one exists, then publish the new active batch. If a conflict occurs, inspect current operator state and stop/reconcile; do not auto-archive another operator's work. Verify history, current review, result associations and the global paginated feedback feed.

This operator change does not modify, replace or reschedule any automation. Native inclusion and deployment approval remain separate requirements.

The E2E chat owns comment follow-up. The workflow and checkpoint are in `/Volumes/codex_2T/TimehutQAExports/route-coverage-20261115/hub-review/WORKFLOW.md`. Read every page of new comments, record each processing state before advancing the cursor, find root cause, fix and run the relevant actual E2E, then append results to the same item. New product UI candidates still require Hank's numbered operation-GIF approval before application. Preserve the full C1–C7 denominators and font ceiling 150%.

Raise/update the existing standalone hub note `human-timehut-qa-review-batch01` through `triage.js raise`/`note`, with app `timehut`. Its `ask` links to the review and says what Hank should do. Reuse the ID while unchanged; resolve/supersede it only when the corresponding human request is handled. A new review occurrence after results uses a new stable revision-specific ID so an old acknowledgement cannot hide a new request. Keep coverage-progress state separate from decisions: incomplete automated E2E is not itself an unapproved UI change.

All approved fixes must be integrated into each formal Timehut source/update with a release manifest and affected E2E, preserving concurrent release work. A QA-only application or this hub deployment is not a native store release. Each formal release still requires its actual packaged H watermark inspection, CI and ordinary release checks. No marketing/guide/catalog/report or public app page is changed by this private feature.


## Completed batches and direct alert replies (2026-11-22)

Hank replied directly to `human-timehut-qa-review-next58-r1`: the items were already handled; move to the next stage and remove the old items. He normally replies on alerts. Therefore the hourly entry point is `node tools/aihankapps-hub/qa.js updates /PRIVATE/CHECKPOINT.json`, which reads the review-alert family's current state and **all retained confirmations, including old cleared warnings**, before paginating item comments. A plain confirmation has no approval meaning. Responses are deduplicated by alert ID plus ack/plan timestamps and content signature; interrupted `IN_PROGRESS` operations are returned for resumption. The reader never advances handled cursors. Save private raw results, act, reply with a note beginning 已讀到對策：, then mark the exact observed response handled.

The general alert snapshot limits acknowledgements by their first `acked_at` (60 days, 500 rows). Updating a plan moves `plan_at`, not that first acknowledgement time, so that snapshot alone can miss a late reply on an old closed review. The QA operator supplements it through the existing container bridge with `{action: "alert-replies", after: "", limit: 100}`, forwarded to `qa.alertReplies(pool,{after,limit})`. This action is operator-only, with no HTTP route, schema initialization or production data writes. Explicit null/zero arguments remain explicit for backend validation; only omitted arguments receive defaults.

`alert-replies` returns `{success:true,acks:[{id,at,planAt,plan,title,triage,answered}],nextCursor,hasMore}` for the entire `human-timehut-qa-review-` family, without an age cutoff. `nextCursor` is an alert reference, separate from numeric comment cursors. The backend accepts 1–500 rows per page; the bridge requests 100 so long UTF-8 plans and triage notes fit the shared Railway transport's stdout buffer. It reads every page to exhaustion; there is no total 500-row truncation. Each invocation starts from the empty reference so a changed plan on any previously visited reference is found again. References are paginated lexicographically by the backend; a stalled/repeated cursor or malformed page aborts the read. Edits made after a row was read are observed on the next scan. This is the latest retained state, not an event log of intermediate edits already overwritten or deleted before polling.

After a complete scan, supplemental facts replace this family's snapshot acknowledgement facts while current active warning entries and unrelated snapshot data remain. New plan/timestamp/triage/answered values take precedence; a removed acknowledgement cannot be resurrected by an older warning's embedded ack. `updates` includes `alertReplySource: {mode:"timehut-paginated",complete:true,pages}`. If and only if the deployment rejects the action with `QA_ACTION`, it retains legacy snapshot behavior and reports `{mode:"legacy-alerts",complete:false,reason:"QA_ACTION"}`. That fallback cannot certify coverage of old late replies. Database/transport errors, malformed pages and interrupted pagination propagate instead of returning a partial successful scan. Treat incomplete coverage as a rollout limitation, not proof that no reply exists. The scanner does not mark replies handled or advance input checkpoints.

Deploy the backend `alertReplies` implementation and the matching container action before relying on complete history coverage from the updated local bridge. No shared alert reader, automation definition, schedule or checkpoint format is changed.

Operator snapshots accept `reviewState: "active" | "archived"` and bounded `phaseSummary`. Archived batches retain the original ten items/media/comments/results. Their active GIF cards and forms disappear; a collapsed completed-history section remains, with no submission controls. The page shows the next E2E phase and actual coverage. A stale open form receives 409 `QA_BATCH_ARCHIVED`; existing exact idempotent retries retain their prior receipt. The insertion statement also checks archive state atomically. Archiving does not exclude any original E2E denominator, imply 100% coverage, or delete evidence. New product UI is reviewed only after a new numbered batch is ready.

## Synthetic operator regression

From `backend/`, run `node node_modules/jest/bin/jest.js --runInBand --runTestsByPath tests/jest/aihankapps-hub-qa-batch-operator.test.js tests/jest/aihankapps-hub-qa-updates.test.js`. No credentials are needed: shared Jest mocks replace the database, Railway transport and uploads. Coverage includes legacy/selected reads, bounded upload batch IDs, batch-bound upload receipts without capability leakage, unchanged publish/result forwarding, and all-batch comment pagination together with active/cleared direct-alert replies. Supplemental reader tests cover more than 500 old acknowledgements with a late changed closed-review plan, authoritative active/removed ack facts, stalled or malformed pages, errors after partial reads, and explicit old-deployment fallback disclosure. Backend persistence and UI integration are covered by their respective suites.

The opt-in `tests/jest/aihankapps-hub-qa-history.postgres.test.js` starts a disposable loopback PostgreSQL cluster under `backend/.cache/`, seeds the old table shapes and twenty synthetic results, and tests migration, restart, idempotency and archive/publication concurrency. Run with `HUB_QA_TEST_POSTGRES_BIN=/path/to/postgresql/bin node node_modules/jest/bin/jest.js --runInBand --runTestsByPath tests/jest/aihankapps-hub-qa-history.postgres.test.js`. It never uses `DATABASE_URL` or an existing database; it stops its cluster and removes only its own temporary directory afterward. Without the explicit binary path this suite is skipped.

## Local sidecar review and parent handoff (2026-11-23)

Branch `codex/timehut-hub-batch-history-20261123`, base `0a671963987f1fdabaf9c46eff60ab034bd24a7d`. Source changes only; no native/GUI work, actual Hub records, credentials, automation, push, PR, merge or deployment. The preservation tests use synthetic legacy ten-item payloads and twenty original results, not production records. Two scoped coding subagents plus a separate read-only backend pass supported the parent review; mandatory simplify remains cancelled and was not run.

| Checklist | Local result |
| --- | --- |
| A1 Logic | ✅ Traced legacy/explicit batch reads and writes, archived freeze, one-active conflicts, stale forms, media identity and idempotent receipts. An independent reviewer found same-revision active media replacement; the transaction guard and unit/PG regressions fix it, and the focused rereview found no further issue. |
| A2 Tests | ✅ Final integrated run: 13 suites, 406 tests passed, including 36 VM DOM cases and six disposable PostgreSQL cases. Local Node 25.8.1 and PostgreSQL 17; no existing database used. Reproduction command below. |
| A3 Shape | ✅ Existing success/error conventions retained; batch history/identity and optional alert-source completeness are additive. Browser JSON strips storage keys; media remains an authenticated byte proxy. |
| A4 Limits | ⚠️ Parent still owns real batch02 comparisons, actual page/media/package-H inspection, formal native inclusion, PR/CI and release. Old singleton binaries must not publish after multibatch publication. The fallback for an old deployment explicitly cannot certify complete old-alert coverage. |
| A5 Security | ✅ Existing administrator, same-origin/CSRF, rate and private/no-store gates unchanged and regression-tested. Batch/item identifiers are bounded; UUID/result reuse across batches rejects. Operator capabilities remain outside browser responses and upload receipts. Local PG clusters stopped and their own directories removed. |
| B1 Help | ✅ Updated the existing QA read/comment/media `/api/help` entries. The alert supplement is an operator-only action, not a new HTTP endpoint. |
| B2 Docs | ✅ This contract plus root AGENTS/CLAUDE describe lifecycle, compatibility, new tests and safe rollout order. Existing workflow/checkpoint/automation files remain untouched. |
| B3 i18n | ✅ Six new private-Web keys in en, zh-TW, zh-CN, ja and ko; dictionary/alias tests, `i18n-syntax` and `scripts/i18n-check.js` pass. No native UI string changes. |
| B4 Info | ⚠️ NO-OP: private administrator review surface, no public marketing or guide change. |
| B5 Debug | ✅ Existing admin-only production-disabled QA diagnostic now reads multibatch history; operator reads provide production audit access through the existing bridge. |

From `backend/`:

```sh
HUB_QA_TEST_POSTGRES_BIN=/path/to/postgresql/bin node node_modules/jest/bin/jest.js --runInBand --testPathPattern='tests/jest/(aihankapps-hub.*|i18n-syntax)\.test\.js$'
```

UI reuse/quality/efficiency review: shared card/timeline rendering for current and historical items, grouped batch/item indexes, lazy media, memory-only drafts, generation/ownership guards and in-flight locks. Full backend ESLint passes with six pre-existing unused-variable warnings; the changed QA/operator sources pass targeted ESLint, syntax and whitespace checks. Two intermediate runs had intermittent HTTP 400s in unchanged Hub access tests; the isolated diagnostic rerun and final integrated run passed. The cause is unconfirmed and should be checked in the parent's Node 20 CI; no access gate was weakened to suppress it.

Result: local implementation ready for parent review; PR/CI, approved deployment and actual visual/H verification remain pending. Before publication, compare private legacy01 reads with the parent's baseline (all ten metadata/media references, original comments and twenty results), confirm `alertReplySource.complete=true`, then upload ten real comparisons with explicit `timehut-batch02` identities and publish only after the matching backend is verified. Recheck that old history is independently playable and has no forms while the current batch has exactly ten scoped forms. Keep missing comments distinct from approval.

Parent review correction (2026-11-23): freezing all archived metadata would prevent the authorized hourly coverage journal once no active batch remains. Archived item/media/revision/review metadata stays immutable; exactly four progress fields can advance under the same transaction lock and verification. Added unit and disposable-PostgreSQL preservation/stale-form/current-batch regressions. Original sidecar test counts above are historical; final parent validation is recorded with the PR.

## Parent review and exact-loopback test transport (2026-11-23)

The final parent integrated run passed **14 suites / 412 tests**, including six disposable PostgreSQL cases and five test-transport cases. Full ESLint passed with six existing unrelated unused-variable warnings; the strict i18n reference check and syntax suite passed. The earlier 406-test sidecar result above is historical, before parent archive-progress and transport corrections.

Local intermittent HTTP400/reset/parse failures were investigated rather than retried to claim success. An actual failed synthetic request received a non-HTTP `+CME ERROR: 4` response while its intended test server was bound to wildcard `::`. Matching only IPv6 still reproduced the failure. Owned local fixtures demonstrate that macOS permits specific-loopback and wildcard listeners at the same port, and the specific destination selects the other handler. `tests/jest/helpers/local-supertest.js` therefore waits for an **exact 127.0.0.1 bind**, reuses the fixture within a test, and closes only its own listeners after each test. Existing auth, same-origin and rate assertions remain unchanged; no production listener/guard or unrelated local service is modified. The tests also accept platforms that refuse wildcard coexistence with EADDRINUSE. Explicit IPv6 tests use their exact own URL. This is test infrastructure, not another Timehut product fix.

Final command: `HUB_QA_TEST_POSTGRES_BIN=/path/to/postgres/bin node node_modules/jest/bin/jest.js --runInBand --testPathPattern='tests/jest/(aihankapps-hub.*|i18n-syntax)\.test\.js$'`.
