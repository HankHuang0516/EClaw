# Report synchronization and release policy

## AiHankApps deployment approval scope

Hank authorized on 2026-09-25 that deployments confined to
`https://eclawbot.com/AiHankApps/` and its descendant paths do not need a
second, separate review by #2 Claude. This is a path-scoped exception, not
permission to skip the first content review, report/guide synchronization,
required CI, a pull request, GitHub branch-protection approvals, or production
verification. If GitHub reports `REVIEW_REQUIRED`, obtain the required approval;
do not use an admin bypass or claim that the EClaw domain has been deployed.
Changes outside `/AiHankApps/` follow the normal EClaw review process.

## Report-only daily path (2026-11-11)

The canonical portfolio checkout (`app-showcase-site`) was lost with its external
drive (Hank, 2026-11-11), and its daily catalog sync overwrote curated names,
guides and H-watermarked icons. Hank asked for the store report to be refreshed
automatically by a watchdog, so the daily path now runs from an EClaw checkout:

```bash
node tools/aihankapps-reporting/scripts/daily-report.mjs [--day YYYY-MM-DD]
```

- `collect-store-data.mjs` replaces the store part of `collect-app-data.zsh`
  (same snapshot files and receipt) and never syncs the catalog, icons or guides.
- `report-release.mjs` runs in catalog mode `published`: the report is built
  against `backend/public/AiHankApps/app-catalog.json` exactly as people left it.
  Today's store and history collections, AdMob and per-APP collection coverage
  are still required; only the same-day catalog sync is not.
- The browser checks of the real page (`capture-trends-golden.mjs`: no page
  errors, no mobile overflow, every APP selectable and plotted, tooltips, zoom,
  sorting, reviews, mobile layouts) gate publication, bound to the exact release
  artifacts (`scripts/browser-release-gate.mjs`). The Golden screenshot-similarity
  comparison was removed from the gate on 2026-11-11 (Hank: 「移除截圖比對」; see
  GOLDEN_UI_POLICY.md). The release is applied only to
  `backend/public/AiHankApps/reports/`; any other tracked change in the checkout
  stops the run.
- The Mac watchdog commits the four report files (`index.html`, `data.js`,
  `report-view.js`, `release.json`) through a pull request; required CI and this
  workflow's `validateRelease` must pass before it merges. Catalog, icon and
  guide changes stay manual and reviewed.
- Paths are set through `AIHANKAPPS_*` environment variables
  (`scripts/report-paths.mjs`); the defaults are the original showcase layout.

The sections below describe the original showcase path and still apply wherever
they concern collection, history, presentation and review data.

## Required daily path

Run `zsh scripts/run-daily-report.zsh` from the canonical portfolio. It collects
the full store inventories and review snapshots, synchronizes the catalog,
downloads Google/Apple/AdMob history, runs report regression tests, then prepares
an immutable private report release. Do not call the old standalone builder or
manually fabricate an API response when a required step fails.

- Use only publisher `pub-7927361926882871`. Credentials are resolved at runtime
  from the existing Keychain/private credential references; never publish them.
- Every raw run and historical snapshot is append-only. Keep legacy USD files;
  TWD replacement must cover every historical date before a TWD-only aggregate
  can be released. Snapshot ranking uses explicit collection provenance first.
- Apple plain/gzip pairs are the same logical report, not extra downloads.
  Updates, redownloads and IAP are not first downloads. Google monthly overview
  snapshots replace prior versions, rather than being summed together.
- An explicit official report-not-published response is unavailable, not zero.
  Authentication errors, incomplete responses, wrong schemas and corrupted files
  stop publication. Missing crash-rate or ANR-rate rows mean the official sample threshold was not met; they never mean zero.
- All canonical catalog apps appear in reports, including newly added apps with
  unknown metrics. Keep names, categories and community IDs identical.
- Google user installs, Apple first-download units and crash/ANR events have
  different definitions. Never combine them into a unique-person statistic.
- AdMob legacy ID 3214882892 belongs to typeforge-twin-cities, confirmed from
  word-civilization-td/Assets/GoogleMobileAds/Resources/GoogleMobileAdsSettings.asset
  and ProjectSettings/ProjectSettings.asset on 2026-09-08. Unrecognized future IDs
  remain in explicit unallocated revenue, never fuzzy-matched or discarded.

## Daily versus weekly history

Google review CLI pagination may return a resource array or JSON null. Keep
`reviews.json` byte-for-byte unchanged. Nonempty resource arrays require validated
review identities; null/empty arrays require a separate successful nonpaginated
API first page with no reviews, error, unknown schema, or next page. Append private
normalized/proof sidecars and a package-bound SHA-256 receipt, verifying all hashes
again while reading. Missing, altered, or unverified current responses block release;
unverified historical responses remain explicitly partial, never confirmed zero.
Confirmed empty counts describe the current API-visible window, not lifetime totals.

Daily collection refreshes current/previous Google months and the past 35 days
of Apple/AdMob reports so delayed reports are retried. Monday collection requests
Google history from 2023-01, Apple from 2026-08-01, AdMob from 2026-01-01, the
configured historical windows. Retain older already-stored data indefinitely.
These are collected-history totals, not a claim of complete lifetime coverage.

## Stability-rate and trend presentation

- Public stability metrics use Google Play Developer Reporting API crash rate and ANR rate, expressed as percentages of distinct users. Legacy crash/ANR event counts remain private migration history only.
- Vitals responses are stored as append-only dated snapshots. Empty API rows are preserved as sample-insufficient evidence and are never converted to zero.
- Daily stability queries end at D-3 because Google rejects an inclusive end date equal to its D-2 freshness boundary; later dates are a fail-closed scheduling error, not a zero-rate observation.
- Golden summary cards retain their layout when official values are missing, but
  explain sample insufficiency or unavailable data instead of displaying zero.
  Per-app tables also retain these explanations.
- Google user installs and Apple first downloads may be combined only as an explicitly labeled cross-platform visual trend. Their definitions differ, missing source dates are not zero-filled, and the result must not be described as unique people.
- Chart time range is controlled directly by zoom and drag. Granularity automatically switches among day, week, month, quarter, and year.

## Public APP trends experience

- The user-facing report name is `APP 趨勢`; it is refreshed by the daily 09:00
  Asia/Taipei synchronization rather than presented as a weekly-only report.
- Historical charts expose separate daily-change and per-APP cumulative views.
  Never combine Google user installs and Apple first-download units into one
  people count. The selected metric remains explicit.
- Time controls live on the chart: wheel zoom and horizontal range selection
  update the visible window. Display granularity changes automatically between
  daily, weekly, monthly, quarterly and yearly buckets. Start and end dates are
  derived read-only labels, not manual inputs.
- Missing values must explain their cause. Use `不適用` for a platform the APP
  does not support, a source-specific pending label for delayed/absent official
  reports, and numeric zero only when an official observation confirms zero.

## Version wording on introduction pages (2026-12-24)

Hank's visitors read these pages. Write the version the way a visitor would say it and
keep store-console terms out of the visible text:

- Current: `iPhone 最新版 1.2.7，Android 最新版 1.2.7。`; Google block: `Google Play 最新版 1.2.7（2026-12-12 查看）。`
- Earlier versions: `當時 iPhone 是 1.0.25 版，Android 是 1.0.25 版。`
- Never show: production track, 正式發布記錄, 版本代碼, 狀態 completed, Developer API, 由後端, 公開介紹核對.
  Keep version codes and source hashes in `data-release-version` / `data-source-sha256` or private evidence.

`tools/portfolio/preflight.mjs` (required CI) fails when one of these appears on an introduction page.

## Release sequence

1. Complete the daily path; retain the returned private release directory.
2. Follow GUIDE_SYNC_POLICY.md and merge current registered guide sources.
   Preserve all recovered original introduction/guide content. Publish changed
   standalone guides first and perform the existing real guide freshness checks.
3. Run the browser checks (`node scripts/capture-trends-golden.mjs --release
   RELEASE_DIRECTORY --output RELEASE_DIRECTORY/verification`) and keep the passing
   `verification/capture.json` inside the exact private release directory. A
   missing, failing or artifact-mismatched capture stops publication. (Until
   2026-11-11 this step was the Golden similarity comparison; it no longer gates.)
   Run `node scripts/report-release.mjs --apply RELEASE_DIRECTORY`. It validates
   the catalog and every artifact hash, then applies the identical report bundle
   to root reports, public/reports and the EClaw deployment route. A copy error
   rolls back every touched target. Rebuild if the catalog changed in step 2.
4. Run `node scripts/report-release.mjs --check`, the guide prepublish gate and
   the normal build. Required CI must pass before merge/deployment.
5. Deploy both existing sites from the exact validated source. Compare their
   public reports/release.json plus data.js, index.html and report-view.js hashes.
   Do not claim both deployments succeeded from only one successful deployment.
6. Announce concrete new information and public URLs for every deployment.

Keep the previously published release when preparation, checks, CI or deployment
fails. Never bypass a gate, publish an empty replacement or erase history to make
the next run green. Public release.json contains only aggregate artifact hashes;
source-audit.json and collection logs stay private.

## Public review preservation

Read all available official review pages during daily collection. Preserve and
deduplicate previously collected public review text by APP, source and review ID;
latest official content wins. Publish only allowlisted review fields, never raw
responses, account tokens, device metadata or visitor identifiers. Merge public
portfolio comments through GET-only cursor pagination at display time. Website
comments have no star rating. Search and issue-keyword filters do not represent a
confirmed incident. Incomplete or failed sources must remain explicitly marked.

## Current integration status

The full daily path completed successfully on 2026-09-08. Private legacy
wrappers and existing 09:00 automation app now use the canonical scripts.
All report regression tests and local release-integrity checks passed.
Public CI, merge and deployment are still pending; this is not deployment evidence.

## Public review pagination contract

The existing read-only `GET /api/app-portfolio/community/:appId` accepts optional
`before` as a canonical positive decimal string bounded by signed 64-bit IDs.
Invalid/repeated cursors return 400 before database access. Results retain public
comment fields and the full `commentCount`, with at most 50 comments and a nullable
`nextCursor` for older comments. Preserve bigint IDs as strings. Database failures
return unavailable, not a successful empty list. The APP trends client follows
cursors, rejects cycles, deduplicates IDs, and exposes partial coverage on failure.
No new authentication, write operation, production test data, or private fields
are introduced by pagination.
