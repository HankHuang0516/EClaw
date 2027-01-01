# AiHankApps 管理中樞 (admin hub)

`/AiHankApps/hub/` is the back-office overview for the app portfolio: every app's numbers in one place, for signed-in EClaw administrators only. Requested by Hank on 2026-11-10 ("只有登入eclaw管理者才能看到的額外頁面 / 所有作品後台的管理中樞 / 監控後台每一款APP所有數據"); the mock-up he approved is not in this repository.

## Access boundary

- The page (HTML, scripts, styles) and `GET /api/aihankapps/hub/data` pass through the existing `authModule.authMiddleware` and `authModule.adminMiddleware` (`user_accounts.is_admin`), unchanged. No account or role is added; the one extra credential is the read-only hub reader key below.
- **Hub reader key** (Hank, 2026-12-10: 「我要你自己找問題就是不要人為介入」). So that a Claude Code cloud session can look up an alert and the problem report behind it by itself, without an administrator's browser session (which expires after 7 days), `GET`/`HEAD` of `/api/aihankapps/hub/alerts` and `/api/aihankapps/hub/alerts/<ID>` also accept `Authorization: Bearer <key>`, where the key is the Railway variable `AIHANKAPPS_HUB_READ_KEY` (at least 32 characters, no spaces; unset means no key). It gets exactly the answers an administrator gets on those two paths and nothing else: the page, `/data`, `/services`, `/accounts`, `/access` (still `admin: false`) and every write keep the administrator session. Each use is logged as `[AiHankAppsHub] reader key: GET /alerts/<ID>`. The key is kept only in that Railway variable and in the cloud environment's network secret for `eclawbot.com`, never in a file or the repository; changing the variable rotates it, removing it revokes it.
- **Agent passcode** (the hub mailbox passcode, see *Hub mailbox*). The mailbox, the Wishlist gateway and the task board are mounted before the same-origin gate and the administrator check and accept `Authorization: Bearer <passcode>`. Since 2026-12-15 so does `GET`/`HEAD /api/aihankapps/hub/relay`, a read-only and reduced view of the Wishlist relay (聊聊代問) for agents; see *聊聊代問給 agent 讀* below. A passcode opens nothing else: the page, `/data`, `/services`, `/accounts` and `/alerts` do not accept it.
- `/AiHankApps/hub` is reserved in `index.js` before anonymous pageview tracking and the public static mount, like `/AiHankApps/admin-demos`. The page files live in `backend/aihankapps-hub/`, outside `public/`, and only the names in `PAGE_FILES` are served. `hub-*.js` and `hub-*.css` files in that folder (lowercase letters, digits and hyphens) are added to `PAGE_FILES` when the module loads, so a new front-end file needs no line in `aihankapps-hub.js`. Nothing falls through to a public file.
- An anonymous browser opening the page is redirected to `/portal/?return_to=%2FAiHankApps%2Fhub%2F` (the login page honours exactly that path). A signed-in account that is not an administrator gets a plain 403 page. Scripts, styles and the API get 401/403 JSON. While the server is starting everything answers 503.
- The public portfolio shows a "管理中樞" shortcut to everyone (Hank, 2026-11-11). Following it without a session leads to the login page and back; a non-administrator gets the 403 page. `GET /api/aihankapps/hub/access` still answers everyone with `{ success, admin }` and nothing else, for scripts; the portfolio no longer asks it.
- Responses are `private, no-store, no-transform` (so Cloudflare injects nothing the policy would block), same-origin, `noindex`, with a content security policy that allows only this path's own scripts and styles (plus the Google Fonts stylesheet the portfolio already uses) and same-origin requests. One exception (2026-12-25): the page's scripts, styles and icon (every name in `PAGE_FILES` except `index.html`) are `private, no-cache` with a weak `ETag` made from the file's content (not its time, which every release rewrites). The browser keeps its copy, asks on every use and gets `304` with no body while the file is the same; without `no-transform` they are also compressed. The session is still checked first (no session 401, not an administrator 403, with or without `If-None-Match`), and there is deliberately no `max-age` or `immutable`, so a release reaches the browser on its next request. `index.html`, the login page, refusals and every API answer keep their headers.
- An open page reloads itself when the hub page changed. `index.html` is sent with the page version (a fingerprint of the page's files, `hubPageVersion` in `aihankapps-hub-commander.js`) in `<meta name="hub-page-version">`; the chat poll answers the server's version every 10 s; when they differ the page reloads, at most once per target version in 10 minutes (old and new servers answer side by side during a release). It waits while a reload would lose something: text, an edit, a quote, chosen photos, a message being sent, an alert reply not sent yet, an open dialog, or the cursor in a field that has text or was used in the last 5 minutes. A background redraw waits for the photos, quote, edit and message too (`HubCommander.holding()`). The same version is added to the addresses of the shared portfolio files, which browsers may keep without asking.
- This repository is public, so the page's code is readable there. Its numbers are not: nothing read from the database is written to a file or committed, and tests use synthetic rows only.

## What it reads

The dashboard metrics are read-only aggregates; the task board has its own authenticated API below. Each database read runs in its own `BEGIN READ ONLY` transaction with `SET LOCAL statement_timeout = 8000`.

| Source id | From | Gives |
|---|---|---|
| `catalog` | `public/AiHankApps/app-catalog.json` | apps, categories, store status, links |
| `store` | `public/AiHankApps/reports/data.js` (the public APP 趨勢 report, regenerated daily after 09:00 Taipei by the report watchdog) | Google Play installs, App Store first downloads, AdMob revenue, crash/ANR events, rating, review counts |
| `traffic` | `app_portfolio_traffic_daily` | portfolio views, introduction views, store clicks per app and day |
| `community` | `app_portfolio_likes`, `_comments`, `_beta_feedback` | counts, average beta rating |
| `feedback` | `fraud_app_feedback_reports` | counts |
| `eclaw` | `user_accounts`, in-memory devices | account totals, sign-ups per day, device and entity counts (test devices excluded) |
| `eclawChat` | `chat_messages` | messages and active devices per Taipei day, last 190 days, rescanned at most every 10 minutes |
| `dreambuddy` | `dream_buddy_inference_jobs`, `dream_buddy_ad_transactions` | conversation turns, completed/failed, active devices, rewarded ads per day |
| `eclawPayments` | `tappay_transactions` (`status = 'success'`, TWD), `topup_orders` (`paid`, not refunded) | EClawbot payments and amounts per day |
| `imports` | `aihankapps_hub_daily`, `_facts`, `_sources` (see below) | the game servers' and Wishlist's daily counts, current totals and weekly retention, as last imported |
| `services` | `aihankapps_hub_probes` (see below) | each back-end's availability and response time: 24 hours in five-minute buckets, 90 days |
| `imports` (`infra`) | `aihankapps_hub_infra`, written by the `railway` collector source | every Railway production service: data received (uploads) and sent (downloads), CPU, memory, volume space, latest deployment status; 24 hourly and 30 daily values |

The page also reads the public `/api/aihankapps/ops/*` API (worker CPU and finished work, Wishlist listings) directly, and `GET /api/aihankapps/hub/services` (admin only) for the latest health check of each back-end.

Not connected, and shown as such on the page's 資料來源 view:

- **Timehut's own server.** Its accounts and photo queue live in the server's own files, with no aggregate reader yet. The hub shows its health check and its AI workers.
- **Usage of apps without a server** (most store apps). They do not report usage; that needs an in-app reporting change and a new release of each app.
- **Store sales amounts.** The store report only carries AdMob revenue, and the game servers record purchase counts, not amounts. EClawbot and Wishlist amounts are real (their own payment tables).

### Service checks

`aihankapps-hub-store.js` lists the watched back-ends (`SERVICES`) with fixed public health URLs; nothing in a request can choose a host or path. Once a minute (`node-cron`, started from `index.js` on the deployed server only, unless `AIHANKAPPS_HUB_COLLECTOR=0`) this server asks each one, with a 10 s timeout and no redirects, and judges the answer by the service's own health body where it has one. Results are added to `aihankapps_hub_probes`: five-minute buckets kept 14 days, hourly buckets kept 400 days, pruned daily at 04:23. A bucket without a check is unknown (this server was not running), never "down". The game servers that sleep when nobody plays (Railway App Sleeping, 2026-12-04: REBOUND, the summit battle server and the leaderboard) are asked only every six hours (ten minutes after a failed check), with a 60 s timeout so a sleeping one can wake; a check every minute kept them awake. After this server starts it takes their last good answer from `aihankapps_hub_probes` instead of asking again, because it restarts with every release (2026-12-25). Their five-minute row is mostly empty for that reason, and the page says so under their names.

When a back-end gives no answer at all (not an error status), the server asks two well-known sites on each of two networks at the same moment (2026-12-31). If neither site on a network answers, the line out of this machine is broken: those back-ends become one `host-line` warning instead of a severe `svc-down-*` each, and the five-minute record keeps a `_line` row. Back-ends marked `sameHost`, back-ends that answer with an error, and back-ends already down before the line broke stay severe.

拾光 (時光相簿) is asked at two addresses: `timehut` is the service's own address, `timehut-public` the public address the website and newer Apps use, which passes through the CDN first. Both must answer 200 with the service's own healthy body. Only `timehut-public` failing means the trouble is between the public name and the service (DNS, the CDN, its certificate), not in the service; `TRIAGE.md` tells the alert schedule what to ask for in that case.

### Railway service resources

Hank asked for the back-ends' upload/download traffic and more monitoring (2026-11-11). The collector's `railway` source (`tools/aihankapps-hub/railway-metrics.js`) runs on the operator's Mac, refreshes the Railway CLI login with `railway whoami` and reads Railway's metrics API with that session, read-only: per production service, NETWORK_RX/TX (shown as 上傳／下載), CPU, memory, volume use and size, and the latest deployment. Values are stored per service in `aihankapps_hub_infra` (one row per service, replaced on each import) and as the daily `netInMb` / `netOutMb` series of each service's first app (the 後台傳入／傳出 metrics). The page shows them in a 後台資源 table on the live view and on each app page, and raises 後台空間快滿 (≥ 80 %, ≥ 95 % critical) and 後台部署失敗 (latest deployment FAILED or CRASHED). The session token is used in memory for those requests only.

### Imported back-end numbers

The game servers (REBOUND; 活字戰紀's 雙城烽火 and 巔峰之戰) and Wishlist keep their own databases in other Railway projects, which this server cannot reach. The operator's collector, `tools/aihankapps-hub/collect.js`, reads them inside each back-end's own container over `railway ssh`, then runs `backend/scripts/aihankapps-hub-import.js` inside this server's container to store the result. There is no HTTP write API, and no connection string or secret passes through the tool.

- Every back-end question is a `SELECT` in its own read-only transaction with a 20 s limit, returns counts and dates only, and a failing question is noted while the rest continue.
- An import is one envelope (`schemaVersion: 1`, `source`, `collectedAt`, daily `series`, current `facts`, `notes`), checked whole by `validateEnvelope()`: catalog apps, known metrics (`IMPORT_METRICS`), real dates, nothing after the collection day, finite non-negative values, bounded sizes. It is stored in one transaction: values upserted, that source's facts replaced, its receipt updated.
- Imported series reach the page as `x.<metric>` (for example `x.activeUsers`) and join the matching hub metrics. The page warns when a source has not been imported for 36 hours.
- The collector runs from the operator's Mac (a LaunchAgent there runs it daily and the `railway` source hourly). Nothing in this repository schedules it; the page warns when a source has not been imported for 36 hours.

### Notification IDs and the alert lookup

Hank asked on 2026-11-11 for a 複製通知 ID button on every alert so an AI can look the problem up. Each alert carries `ref`: its type and subject (`worker-bad-timehut-mcode`), for a worker the monitor's issue code (`.server_poll_failed`), and for alerts with a fixed start the Taipei start time (`store-stale@20261102-1639`). The same problem keeps the same ID across reloads and browsers; a different problem or a new start gives a new ID. The page shows it under each alert with a copy button.

`GET /api/aihankapps/hub/alerts` (admin) answers the active alerts as the page computes them: the server runs the page's own `hub-data.js` in a `vm` sandbox whose fetch reaches only the hub answer, the latest service checks and the public `ops/catalog` and `ops/latest` (over loopback), cached 20 s. Each alert has `id` (the notification ID), `type`, `severity`, `title`, `detail`, `rule`, `condition`, `source`, `since`, `basis` (the raw values the rule looked at; times in epoch ms, also in `basisTaipei`). `GET /api/aihankapps/hub/alerts/<ID>` answers one: exact ID first, otherwise the same alert type (`matchedBy: "type"`); a cleared alert is 404 with `activeIds`.

### One failed read is not an outage (2026-12-15)

營運數據讀不到 (`ops-down`, severe) used to be raised by a single failed read of `/api/aihankapps/ops/latest`, and 後台服務沒有回應 (`svc-down-*`, severe) by a single failed health check. Both happen for a few seconds whenever a server switches to a new deployment, so every deploy could raise a severe alert with nothing wrong. The rules now wait:

- **Live numbers on the page.** An error answer keeps the copy on screen and is recorded: `ops.failedSince` (first failure of the run), `ops.failedAt` (latest). Only when a run has lasted 90 s (`OPS_DOWN_AFTER`) is the source called unreadable (`ops.down`, `ops.ok = false`) and `ops-down` raised, with `since` the first failure; the page re-reads every 30 to 60 s while its copy ages, so the alert comes 90 to 120 s after the first failed read. One good read clears everything. Two failures more than 5 minutes apart are not one run: the page was not reading in between (background tab, sleep, paused), and its own idleness is not the source's outage. A read that gets no answer at all is still the page's own connection (`ops.missedAt`) and never counts. A first load follows the same rule: the page says it has no live numbers, and the alert comes after 90 s of failing.
- **What the page shows meanwhile.** The 自動更新 pill turns amber and reads 伺服器回錯誤，稍後重讀 (`D.liveRead()` is `failed`), as it reads 連不上，稍後重讀 when nothing answered (`lost`).
- **Service checks.** The latest answer of a failing service carries `failingSince`, the first failed check of its run (server memory; cleared by a check that passes). The page raises `svc-down-*` once the run has lasted 90 s, in practice the third failed minute check, with `since` that first failure; the service table and the dots show every answer at once. A back-end asked only every 180 minutes cannot wait for a next check and is reported on one failure, as before; so is an answer without `failingSince`.
- **The ops API remembers its own run.** Every failing answer of `/api/aihankapps/ops/{catalog,latest,series}` (503 `OPS_UNAVAILABLE`) carries `failingSince`: when this server's current run of failures on that route began (epoch ms; server memory, per route). The first answer that works ends the run; two failures more than 5 minutes apart are separate runs. Every reader feeds it: the page, the public ops page, the hub's own alert reads.
- **The alerts answer and the operator script** compute once and have no earlier reads of their own. A failed read of `ops/latest` is judged by the run it belongs to, and `ops-down` is raised only once that run has lasted 90 s, as on the page, with `since` the run's first failure. The run is the one the ops API reports (`failingSince`); an answer without it (a server that is still starting answers 503 on every `/api` route, a loopback read can get no answer at all) starts a run of its own. The `/alerts` answer never waits: one failed read with no long enough run raises nothing. The operator script (`scripts/aihankapps-hub-alerts.js`, run by the alert schedule, the daily mail and the QA tool through `railway ssh`) can wait, so it reads again every 15 s until a read works or the run has lasted 90 s; a back-end whose fresh check fails is asked again the same way, and its answer carries the run (`failingSince`) for the page's rule. The checks and the ops reads run side by side, so the script waits about 90 s at most, and only while something keeps failing. The running server's `/alerts` answer uses the minute checks and waits 90 s like the page.
- **Why (2026-12-15 18:31).** The first version read a failed `ops/latest` a second time after 5 s. `railway ssh` put the script in the container of a deployment that had just started: its server answered 503 on every `/api` route for several seconds while it loaded its data, both reads fell inside that window, and the schedule's answer carried a severe 營運數據讀不到 for nothing.

### What the listing schedules cannot fix themselves (需要人為介入)

Hank asked on 2026-11-12 for a severe alert whenever the Wishlist listing work truly needs him, and for everything else to be cleared without him so the alerts get fewer. The listing schedules on the operator's Mac keep a board of open problems with two kinds of entry: `human` (only a person can clear it: a sign-in, a verification to pass by hand, a failed key, a decision) and `healing` (a schedule or tool is expected to clear it; left open too long it becomes `human`). Their own tool writes a summary of the board to `~/.local/share/aihankapps-hub/attention-summary.json`.

The collector's `attention` source carries that summary to the hub as one fact on Wishlist (`attention`: the number that needs a person, the number being healed, and at most 12 entries with id, kind, platform, title, detail, start and count; entries that need a person are kept first). The page raises one severe alert per `human` entry (`attention-<id>`, rule 需要人為介入) and nothing for `healing` entries; an entry that leaves the board clears its alert with the next import. The summary travels over the same operator-only import as every other collector source; there is no HTTP write API and nothing about it is public.

`node backend/scripts/aihankapps-hub-alerts.js [--brief]`, run inside the EClaw container over `railway ssh`, prints the active alerts exactly as the page computes them (same IDs as `GET /api/aihankapps/hub/alerts`), so a schedule on the operator's Mac can see which alerts are open, clear the ones a tool can clear and leave the rest. It is read-only and adds no API or session: it loads the hub's data from this service's database, makes one fresh health check per back-end (a second one 5 s later when the first fails) and reads the public ops answers over loopback. The EClaw device count and the running server's minute-by-minute service checks live in that server's memory and are not reproduced. The game servers that sleep when unused (2026-12-04) are not asked by it, since it runs every 15 minutes and each ask would wake them; their last scheduled check (the latest five-minute bucket in `aihankapps_hub_probes`) stands in.

### Problem reports and the alert schedule (2026-11-13)

Hank asked on 2026-11-13 for every app's problem reports to show up as hub alerts, for a schedule to judge every alert by itself, and for anything that needs him to become an alert that says exactly how he can help, because he only watches the hub ("我全程只盯管理中樞 不會盯排程的每次結果 所以不要pending在排程的每個session中").

**Reports** (`aihankapps-hub-inbox.js`, section `inbox` of the data answer, last 30 days, at most 60 per source): EClawbot's own `feedback` table; its automatic `[passive-health]` reports (an entity still unhealthy after self-repair) are folded into one alert per entity and Taipei day (`fb-eclaw-health-e<N>@<YYYYMMDD>`); 詐騙帝國's `fraud_app_feedback_reports`; the portfolio's `app_portfolio_beta_feedback` rows with a comment or a rating of 3 or less; and 拾光AI雲端相簿's App and LINE reports, which its server keeps and the schedule imports into the hub's own `aihankapps_hub_feedback` (sources `timehut-app`, `timehut-line`; receipts in `aihankapps_hub_sources` as `feedback-timehut-*`, so a stopped import shows as stale like any collector). This is the one place the hub reads message text. The data answer stays admin-only and private/no-store. Device ids, device secrets, log snapshots and device state are never selected. Each report is an alert (rule 新的問題回饋, notification ID `fb-<source>-<id>`) with `quote` = the report's words, until the schedule closes it.

**讓你知道 alerts** (2026-12-29, board #1337): a `human` note whose title starts with `已補上：` or `讓你知道：` reports work that is already done. It is titled as written, level info, listed under its own 讓你知道，不用回 fold, never counted as waiting on Hank (no red dot), skipped by the triage schedule, and disappears 24 hours after its last update. If its `ask` really asks something (請選, 要不要, a question mark outside a link) it stays a normal 需要你處理 alert. When Hank writes something on it, it moves to the in-progress fold and stays until someone closes it.

**Notes** (`aihankapps_hub_notes`): what the schedule decided about one notification ID. `auto` = being handled or clears by itself (shown under the alert); `done` = closed (a closed report disappears; a computed alert still shows while its condition holds); `human` = only Hank can clear it: the alert becomes severe, titled 需要你處理：…, with `ask` saying what to do. A note can stand alone (`human-<slug>`, rule 排程請你處理) for a problem no rule shows. Notes are written only by `backend/scripts/aihankapps-hub-note.js` over `railway ssh`; there is no HTTP write API. Notes refuse anything that looks like a key or a phone number, and a `human` note must say what to do.

**The schedule** runs on the operator's Mac: `~/.local/bin/aihankapps-hub-triage` (source `tools/aihankapps-hub/triage-runner.zsh`) every 15 minutes from `tw.aihankapps.hub-triage`. It imports 拾光's reports (`triage.js pull`), lists what is due (`triage.js pending`: never judged, `auto` older than 6 hours, `human` older than 12 hours; the Wishlist board's `attention-*` alerts are left to the listing schedules), and only when something is due starts one headless Claude run (Sonnet) with `tools/aihankapps-hub/TRIAGE.md`. That run may only call `triage.js` (`note`, `raise`, `resolve`, `show`, `notes`, `kick` of three hub jobs) and read a few log files: no other shell, no writes, no web, no MCP servers, no user settings. If three runs in a row leave new alerts unjudged, the script itself raises `human-alert-schedule-stuck`, so a stuck schedule shows up where Hank looks.

**Discord reports** (2026-11-25): posts in the #問題回報 forum of the AiHank 作品集 Discord server are stored by the Discord bot as source `discord` (`fb-discord-<post id>`, app from the post's tag); when the schedule writes a note, the bot answers in the post with a fixed sentence and a 處理中／已處理 tag. See `AIHANKAPPS_DISCORD.md`.

### Muted alert kinds and the app page's alerts (2026-11-13)

Hank asked on 2026-11-13 for a 以後略過類似警告 button: pressing it folds every alert of that kind into one item kept on the page at information level. The kind is the alert's type (`id` in the data layer, e.g. `feedback-eclaw-health`, `rating-alpha`, `collector-stale-summit`). `POST /api/aihankapps/hub/mutes` `{ type, label, sampleRef }` stores it in `aihankapps_hub_mutes` and `DELETE /api/aihankapps/hub/mutes/<type>` undoes it. These are the API's only writes: admin session, plus an `Origin` of eclawbot.com (anything else is 403); every other non-GET request is 405. The page folds that kind's alerts into `muted-<type>` (rule 已略過的類似警告, severity info), listing the members, and keeps the item with zero members so the mute can be undone (取消略過). Never mutable: the schedule's own asks (`human`), folds, and individual people's reports (`feedback-eclaw`, `-fraud`, `-beta`, `-timehut-app`, `-timehut-line`). The alert schedule skips folds.

Hank also asked the same day why the sidebar showed a warning icon while the app page showed nothing. Each app page now starts with 這款 APP 的警示: the alerts behind that app's sidebar dot (`D.alertsFor`), ordered by urgency, each with its reason, the schedule's judgement and what Hank is asked to do. The sidebar tooltip names them.

### Sidebar order: most installed first (2026-11-30)

Hank asked on 2026-11-30 for the sidebar's app list to run from the most registrations (app installs) down ("按照註冊人數（ＡＰＰ安裝） 的順序多寡 從上往下排"). `D.byInstalls()` sums the 新安裝 metric (Google Play installs plus App Store first downloads) over every day the answer carries (`D.histStart`: the page's whole 400-day history), most first; a tie goes to more new users (新用戶), then the catalog order. An app the stores know nothing about sits below the ones known to have zero. The heading reads APP 依安裝數 and each row's tooltip gives the count. Each row shows the status dot, the app's icon (the same `appIco` as the APP table, H watermark included; "把ＡＰＰ圖示也補上") and its short name.

The same day Hank asked for the APP table to follow it ("APP 總表也照安裝數排"). The table has a 累計安裝 column (the same all-days total the sidebar ranks by) and sorts by it by default, so its rows run in the sidebar's order. `D.sortAppRows(rows, key, dir)` does the sorting: by 累計安裝 it is exactly `D.byInstalls()`; by any other column, equal values and missing ones fall back to that order instead of the catalog. The filter menu, the search palette and the app page's previous/next still keep the catalog order.

### Confirmations and countermeasures (確認與對策, 2026-11-13)

Hank asked for a text box beside 確認，我知道了 to write a countermeasure (對策) in — with text in it the button reads 確認，送出對策 — and for the confirmation to clear the app's dot in the sidebar and be readable by the schedule ("排程可以讀取我是否按了該狀態以及讀取對策"). Until then a confirmation lived in the browser's local storage and nothing else could see it.

- Stored in `aihankapps_hub_acks` (`ref` = the notification ID, `title`, `plan`, `acked_at`, `plan_at`) by `POST /api/aihankapps/hub/acks` `{ ref, title, plan? }`; `DELETE /api/aihankapps/hub/acks/<notification ID>` takes it back. Same guard as the mutes: administrator session and an `Origin` of eclawbot.com. A countermeasure is at most 1000 characters; longer is refused, not cut.
- The ID changes when the problem or its start changes, so a confirmation covers one occurrence; the next one fires again.
- In the data layer each alert carries `ack` (`{ at, plan, planAt }` or `null`). A confirmed alert no longer counts as firing: the navigation badge, the overview count and `D.appState` (the sidebar dot) leave it out; the app page still lists it, marked 已確認.
- For the schedule: `scripts/aihankapps-hub-alerts.js` prints `ack` on every alert and an `acks` list of every recent confirmation — including those whose alert has cleared — with `active` and `answered` (the schedule wrote a note on that ID after the countermeasure). `triage.js pending` lists an unanswered countermeasure first, with reason `plan`, whatever the alert's type; `TRIAGE.md` tells the schedule to treat it as Hank's instruction and to answer with a note starting 已讀到對策：. The card shows whether the schedule has read it.

### Claude usage meter (2026-11-13)

The battery at the top right shows what is left of the Claude plan's weekly limit; when it runs out every Claude schedule stops until the reset. The collector's `claude-usage` source runs `claude -p "/usage" --output-format json` on the operator's Mac. That is a local command of the CLI: the answer reports `num_turns: 0` and no tokens, and the collector refuses the reading if it ever reports otherwise, so the meter costs nothing to keep. The envelope carries `quota: { windows: [{ id, label, usedPct, resetsAt, resetsText }] }` (percentages and reset times only), kept on the source's receipt (`aihankapps_hub_sources.detail.quota`) and read by `D.quota()`. Green above 35% left, amber to 15%, red below; dimmed when the reading is over three hours old. Tapping it lists every window and its reset time.

### Account sign-ups

`ACCOUNT_APPS` in `aihankapps-hub.js` lists the apps that have accounts (Hank, 2026-11-11). `accounts` in the data answer and `GET /api/aihankapps/hub/accounts` give one row per catalog app: `status` `connected` (total, new in 7 / 30 days), `not_connected` (the app has accounts but no read-only count is wired; `note` says what is missing), `none` (no account sign-up) or `unknown` (not confirmed; currently Vibe帝國, whose game source was not mounted during the 2026-11-11 inventory). REBOUND only creates a guest record per install, so it is `none`. Counts only. EClawbot is counted from `user_accounts`; Wishlist and 雙城烽火／巔峰之戰 from facts the collector imports (`usersTotal` / `accountsTotal`, `accountsNew7d`, `accountsNew30d`). 時光相簿 keeps its accounts in its own server's files, so since backend 1.0.114 (2026-11-11) that server answers the counts itself: `GET /api/internal/account-stats` on the Timehut server returns `{ total, last7d, last30d, deleted, asOf }` (numbers only; deleted accounts are not in `total`) to one shared key (`Authorization: Bearer`, Railway variable `TIMEHUT_STATS_KEY` on the Timehut service; anything else is 401). The collector's `timehut` source calls it from the operator's Mac with the key from `~/.config/aihankapps-hub/timehut-stats-key` (mode 600, never in git or logs) and imports `accountsTotal`, `accountsNew7d`, `accountsNew30d` and `accountsDeleted`. The EClaw server holds no Timehut key. The overview shows them in the 帳號註冊人數 card.

### Weesh 帳戶智慧數據庫 (per-account detail)

Hank asked on 2026-11-13 for the Weesh page to have what 拾光's page has: every account, what it has done, and what needs attention. The collector's `wishlist-users` source (`DETAIL` in `tools/aihankapps-hub/backends.js`) runs inside the Wishlist container through the same read-only channel as `wishlist` and imports one fact per account (`wlUser` + a 10-character code) plus one `wlUsersMeta`. These facts have no `label`, so the plain number grid never shows them; `backend/aihankapps-hub/hub-weesh.js` draws them on the Weesh page (`#app-weesh`): totals, the step every account has reached (signed up → has wishes or listings → talking → meetup arranged → meetup completed), 智慧洞察, a searchable and sortable table, and a detail panel per account with its last 30 days.

What crosses over, per account: counts and times (wishes, lists, listings by status, conversations, messages sent, unread replies, source inquiries, meetups, purchases, follows, devices with notifications on, AI uses, feedback, daily activity for 30 days), the account's display name, and its sign-in address **masked inside the database** (two characters and the domain of an email, the last three digits of a phone number). The code is a hash of the account number; the number itself stays in the container. Never read: passwords, one-time codes, any token, the API key itself, real name, address, birthday, or the words and photos of any wish, listing or message. The collector's test (`wishlist-users: one fact per account`) holds the script to this.

One import carries at most 190 accounts and 44 KB: the most recently active keep their detail, the rest are left out and counted (`dropped`), and the totals still include them. Zeros and empty values are not sent; the page reads a missing part as zero. There is no sign-in time in Wishlist's database, so 最近動作 is the last wish, listing, message, source inquiry, purchase or device registration.

### Weesh 代問紀錄 (relay conversations)

Hank asked on 2026-11-30 for every relay conversation to be in the hub as a smart table (「能把全部代問的對話紀錄放到中樞 做一個智慧表格」). A relay (代問) is a buyer asking, inside Wishlist, about an outside source; on a Facebook group post one of our pages comments on it, and since 2026-11-30 (Wishlist Web 2.0.861) an item from 露天, Dcard, 旋轉拍賣 or 蝦皮 is asked on its own page from our account on that platform (露天's 問與答, a Dcard comment, or the 旋轉拍賣／蝦皮 chat). The seller's reply is passed back. The collector's `wishlist-relay` source (`DETAIL` in `tools/aihankapps-hub/backends.js`) reads every `SourceLeadInquiry` inside the Wishlist container in one read-only question and imports one fact per room (`wlRelay` + a 10-character code) plus one `wlRelayMeta`, every hour. `backend/aihankapps-hub/hub-relay.js` draws them on the Weesh page in the 代問紀錄 fold: totals, where every room stands (only opened, buyer still drafting, waiting for approval, approved and waiting to be sent, waiting for the seller, replied, needs review, cancelled, not relayed), 智慧洞察 (refused comments, sellers who have not answered in two days, approvals or sends that are late, replies the buyer has not read, the reply rate), a searchable, filterable and sortable table, and the whole conversation of one room in time order.

**This source carries conversation text.** That is the record Hank asked for, so unlike every other source it brings the words over: the buyer's questions (asked, revised, asked again) and the seller's replies, each up to 500 characters, plus the item name and the original post's public link (Facebook group posts and 旋轉拍賣, 露天, Dcard and 蝦皮 item pages only, without the query string). The identity is the Facebook page, or for a platform only its name (`ruten`, `dcard`, `carousell`, `shopee`): the server keeps an opaque account code and no account name is imported. The buyer is shown the same way as in 帳戶智慧數據庫: display name, the sign-in address masked inside the database, and the account's code, so a QA mark made in either table applies to both. Never read or sent: the buyer's full address or phone, the room and account numbers (the codes are hashes), request and reservation IDs, payload and route hashes, receipt references. The collector's test (`wishlist-relay: one fact per relay room`) holds the script to this. These facts reach the admin-only hub in full. Since 2026-12-15 a reduced view of them also answers an agent that presents its hub passcode (*聊聊代問給 agent 讀* below): no buyer name, sign-in address, account code or post link, and phone numbers, email addresses and link tokens inside the text are masked. They are never written to git, logs or tests (the tests use synthetic text).

On the operator's Mac the relay tool (`fb-manual-pipeline-20261021/tools/relay.cjs`, outside this repository) also keeps who approved a room (Hank, or the relay schedule's own judgment since 2026-11-30), why a room was left alone, and the exact comment that was posted. Every time it writes its queue it saves `~/.local/share/aihankapps-hub/relay-decisions.json` (room number → those items), and the collector adds them to each fact as `d` by room code. Without that file the server's records are still imported and the page says the decisions are missing.

One fact is kept under 7,600 characters by shortening a long room's oldest text first (`trimmed` counts it), and one import carries at most 150 rooms and 40 KB before the decisions are added: the rooms with the latest activity keep their detail and the rest are counted (`dropped`).

## Stray Map report insights (2026-11-26)

`#app-stray-map` includes the private `hub-stray-map.js` / `.css` view. The existing operator collector adds source
`stray-map` (`node tools/aihankapps-hub/collect.js --only stray-map`, or append `--commit` to import). It uses the
already-authorized Railway operator channel and the Stray Map container's own `pg` connection; it creates no
credentials, device IDs, HTTP intake endpoint, pins, source database rows or tables. The normal daily collector
includes this source automatically after its merged code refresh. This change does not modify the hourly LaunchAgent.

One 20-second-bounded `SELECT` inside `BEGIN READ ONLY` returns one consistent fact, `smMapStats`: retained total,
undeleted/deleted counts, candidates for the default global public map, rolling 7/30-day creation counts, fixed
animal/status enums, and 30 complete Taipei days of current undeleted records grouped by their creation dates.
Candidate counts include adopted records; they precede viewport, viewer blocks/hidden records, optional filters and
the API's 1,000-row request limit. Daily counts reconstruct retained records, not the population on past map dates.
The imported snapshot has its own source observation time; a Hub refresh does not make it fresh. After 36 hours the
view marks it stale. A source read failure does not replace a good snapshot with zeros. The Hub import/data failure
state and a last retained reading are displayed separately.

The source has no native/external provenance or QA classification, so the view calls them **existing map records**;
it never claims distinct animals, rescue cases, verified human sightings or a QA-filtered population. There is no
verified normalized broad-region field: city/district are free text. No descriptions, devices, names, addresses,
coordinates, posts, photos, URLs or sensitive habitat details cross into this fact. The import boundary validates an
exact field/enum/count/day allowlist and rejects private extra fields, inconsistent totals or fabricated external zeros.

External tips received, suspected duplicate, pending, declined and published-on-map are separately displayed as
**not connected**, backed by `external: null`. Photo moderation counts are not tip-review counts. The formal intake
API is not implemented or verified; Dot patrols remain read-only. The live Stray Map runtime inspected on this date
is incomplete as a reproducible source checkout (no Git/commit provenance, Dockerfile, lockfile or required base
tsconfig). Never deploy a substitute from it or overwrite the damaged original. The independent proposed API and
narrow draft terms exception are in [the intake draft](../docs/stray-map-external-intake.md); they do not change live terms.

**Daily violations and reports (2026-12-11).** Collector source `stray-map-daily` imports fact `smDaily` (counts for the
24 hours before the read; see `tools/aihankapps-hub/README.md`). The view adds a 每日違規與通報 section, and the page raises
`sm-*` alerts on `#alerts` and on the app's own page (`#app-stray-map`, card 這款 APP 的警示): 嚴重檢舉 (crit: obscene,
abuse, threat, hate, unsafe location, privacy), 檢舉 (warn: spam, incorrect, other), 照片沒通過審核, 照片待審超過一天,
大量張貼 (more than 10 posts by one device, agent intake devices excluded) — each at 1 or more — and 疑似重複標記 (info).
Each alert's ID carries the reading time, so the next day's reading is a new notification; readings older than 48 hours
raise nothing. The import boundary accepts `smDaily` only from that source, alone, with an exact field allowlist.
Photos are counted as 照片審核 lists them (2026-12-13): waiting ones only when they belong to a record, and a photo its
poster removed is not counted as turned down. Photos the Mac worker judged sexual are counted apart (`macRejected24h`,
2026-12-14): they are left out of 照片沒通過審核, and only more than 3 in a day raise `sm-photo-mac-rejected` (the Mac
may be misjudging).

**照片審核 (2026-12-13).** Hank: 「去增強中樞頁面的浪浪地圖, 要有照片給人工審核的介面, 我可以直接在中樞上面作業, 舊的審核頁面可以移除」.
`#app-stray-map` shows a 照片審核 card right under the app's alerts (`hub-stray-map-review.js` / `.css`), with four tabs:
沒通過 (改成通過, or for an open appeal 接受申訴／維持不通過), 待審 (通過／不通過), 已通過 (隱藏) and 檢舉 (沒問題，結案／移除內容／
移除並停權). 不通過, 隱藏, 維持不通過 and removing a report take one of the listed reasons; 移除並停權 asks once more. Turned-down
photos are deleted 7 days after the decision, so each card shows its deletion time. A photo can be approved or restored
only after its picture loaded on the page; several can be picked and restored or approved one after another.
- The hub server calls the Stray Map App API's `/v1/admin` routes (`backend/aihankapps-hub-stray-map-review.js`): GET
  `/api/aihankapps/hub/stray-map/review/photos?status=&offset=` and `/reports`, POST `…/photos|appeals|reports/<id>/decision`.
  No key of the App API's is kept here (Hank 2026-12-13: 「能統一走中樞密鑰就走 沒必要再額外多一把金鑰」): each request carries
  the hub's Ed25519 signature (`X-Hub-Signature`), made with a key derived from `JWT_SECRET`, over the method, the path
  with its query, the body and an expiry a minute ahead. The App API holds only the public half and takes each signature
  once (`tools/stray-map-rebuild/hub-photo-review.cjs`). Changing `JWT_SECRET` changes the key: the card then says the
  App API does not accept the hub's signature, until the App API carries the new public key (`publicKey()` in
  `backend/aihankapps-hub-stray-map-review.js`). The routes sit behind the administrator session;
  the decisions are on the same-origin write list. Only the fields the review needs reach the page, and pictures only from
  Flickr's photo host. A report decision reads the report again and takes its target from the App API.
- Waiting photos are only those on a record; a photo uploaded for a record that was never created is counted apart
  (shown on no map, nothing to review). The counts on the tabs are the lists' own counts.
- A decision is sent once. No answer: the page reads the list again to see whether the photo left it, and says so; it
  never sends a decision again by itself. Too fast (429): nothing was done, so it waits and sends it by itself.
- The old review pages of the App API (`/admin/photos`, `/admin/reports`) were removed in the same change; their addresses
  now redirect here (`tools/stray-map-rebuild/hub-photo-review.cjs` on the Stray Map rebuild branch, which also adds the
  restore decision and the list fields `deletionAt`, `imageDeleted`, `recordRemoved`).
- While a photo is open large, picked, being sent, a reason is being chosen, or the card was used in the last 10 minutes,
  the hub does not redraw the page in the background.
- Tests: `tests/jest/aihankapps-hub-stray-map-review.test.js`.

The view reuses the existing fresh administrator-session gates, allowlisted private files, CSP and `no-store` rules.
It adds no REST endpoints or roles. Catalog `iconHasWatermark` now reaches the view, so unwatermarked icons reuse the public portfolio's original general/game H PNG layers and exact corner placements; already-baked icons receive no duplicate overlay. Original art and H files are unchanged. Tests in `tests/jest/aihankapps-hub-stray-map.test.js` cover real zero versus unknown,
source interruption/staleness, privacy, five languages and readonly collector validation. The existing Hub suite tests
all new assets for anonymous/member refusal and administrator access. `node tools/aihankapps-hub/verify-stray-map-ui.js
/PRIVATE/EVIDENCE/DIR` rehearses the real Hub at 320/390/1440px, with local synthetic responses only, no external or
non-GET browser requests. Use a Simulator Manager GUI lease for that browser check.

## Hub mailbox （中樞信箱， 派工 #25, 2026-12-14)

Dispatch, reports and handovers between the muse workers, dot, the commander and the work console, kept in the hub's
own append-only table `aihankapps_hub_messages` instead of Slack threads. First version: send, read your own mail,
mark it read. No hub page tab, no wake-up. Passcode issuing arrived with 派工 #28 (see the gateway section below).

Identity is a passcode derived from this server's own secret (`JWT_SECRET`), the same way the stray-map review
derives its signing key — no new key variable:
`passcode(id) = HKDF-SHA256(JWT_SECRET, salt 'aihankapps-hub', info 'mailbox/<id>/v<version>')` in base64url, sent as
`Authorization: Bearer <passcode>`. Identities: `muse-1`…`muse-50`, `dot`, `commander`, `console` （工作總站）, and
`duet-ro` （雲端 Duet, read-only: `GET` sees every message, cannot send, cannot mark read).
`AIHANKAPPS_HUB_MAILBOX_VERSION` (default `1`) reissues every passcode at once when bumped;
`AIHANKAPPS_HUB_MAILBOX_DISABLED` is a comma list of ids refused even with the right passcode.
`scripts/aihankapps-hub-mailbox-pass.js <id>` prints one passcode inside `railway ssh`; it writes no file.

Routes, mounted before `sameOriginApi` and `adminOnly` (the passcode is the only credential):

- `POST /api/aihankapps/hub/mailbox` — `{ to, type, re?, urgent?, body }`. `from` is the passcode's id, never the
  body's. Types: `dispatch`, `report`, `ack`, `done`, `stuck`, `handover`, `info`, `question`, `merge-request`,
  `review`, `authorization`. `dispatch` is commander-only; `authorization` is written only by the administrator
  session and stored verbatim from `hank`; muse-to-muse is limited to `handover`, `ack`, `stuck`, `info`,
  `question`. Body at most 4000 characters, kept verbatim; keys and phone numbers are refused by the inbox's
  `SENSITIVE` rules. At most 60 messages per sender per hour.
- `GET /api/aihankapps/hub/mailbox?since=<id|ISO time>` — your own mail; `duet-ro` and the administrator read all.
- `POST /api/aihankapps/hub/mailbox/<id>/read` — the recipient marks a message read; anyone else's message answers
  like a missing one.

Messages are append-only; `read_at` is the one field that ever changes. Without a usable `JWT_SECRET` every route
answers `503 MAILBOX_NOT_CONNECTED`.

Digest mail (派工 #25 補充, Hank 2026-12-14): new messages are summarised to Hank by email with a subject starting
`【中樞信箱】` (for example `【中樞信箱】3 則新信（1 則急件）`), one line per message — sender, recipient, type,
urgent or not, and the first 80 characters of the body (the `SENSITIVE` rules already keep keys and phone numbers
out). At most one digest an hour; a waiting urgent message is mailed at once, with everything else waiting. The
check is passive — sending a message looks at when the last digest went — so there is no timer and no schedule, and
a quiet mailbox sends nothing. Each digest actually sent appends one row to `aihankapps_hub_mailbox_digests`
(newest message covered, when), so nothing is mailed twice; a failed digest never fails the message send and is
retried on the next message. The daily hub report （中樞管理回報總整理） is sent from Hank's Mac by
`tools/aihankapps-hub/collect.js` through Mail.app, which this server cannot use, so the digest goes through the
backend's existing mail program instead: Resend with the already configured `RESEND_API_KEY` and the same sender as
`feedback-email.js`, addressed to the administrator account's verified email found through the already configured
`ADMIN_DEVICE_IDS` — no address in code, no new key or variable. Without `RESEND_API_KEY` or a verified
administrator email the digest is skipped and sending is unaffected.

## Wishlist gateway and unified issuing （中樞代寫 Wishlist＋統一發放， 派工 #28 P1, 2026-12-14)

Hank's direction (2026-12-13): 「muse只需要一把中樞金鑰就能當所有 Hank專案的worker」「連wishlist 金鑰都可以merge到
中樞金鑰中」; (2026-12-14) the key is issued uniformly by the work console. The muse workers used to each keep the
Wishlist admin key in their own Secure Vault; now a muse presents only its hub passcode and the hub forwards the
call, adding the admin key from this server's own environment. The key never leaves this server: an incoming
`x-admin-key` is always dropped, and the key appears in no response and no log.

Gateway route, mounted with the mailbox before `sameOriginApi` and `adminOnly`:

- `ANY /api/aihankapps/hub/gateway/wishlist/<wishlist path>` forwards to `WISHLIST_API_BASE` (default
  `https://wishlist.eclawbot.com`) plus `<wishlist path>`, query string untouched — so in P2 a kit
  tool only swaps its origin. Identity is the mailbox passcode, `muse-1`…`muse-50` and `dot` only; `duet-ro`,
  `console`, `commander` and the administrator session cannot use it (`403 GATEWAY_IDENTITY_FORBIDDEN`; a missing
  or wrong passcode is `401 GATEWAY_UNAUTHORIZED`).
- Only the method+path pairs the platform kits actually call are forwarded (inventoried 2026-12-14 from the
  qa-playbook kit branches: the `source-lead-admin/records` reads, `save`/`publish`/`reopen`, photo upload and
  binding, record history, and the `retail-price-admin` reads and writes — the list lives in
  `aihankapps-hub-gateway.js` `WHITELIST`). Anything else answers `403 GATEWAY_PATH_FORBIDDEN`.
- `x-admin-key` comes from `WISHLIST_ADMIN_API_KEY`; without it the gateway answers `503 GATEWAY_NOT_CONFIGURED`
  and forwards nothing. Photo uploads are raw image bytes, at most 8 MB, forwarded untouched (the server's global
  JSON parser skips `image/*`); a JSON body the global parser already read is re-serialised, including `{}` and `[]`.
- Rate limits keep the hub inside Wishlist's own ceiling: 600 requests per identity per 15 minutes, 3000 in total
  per 15 minutes (the forwarded x-admin-key is metered in Wishlist's admin budget of 6000 per 15 minutes, not the
  public 500/IP bucket; 12/16 the old 450 total stopped every muse's listing runs with GATEWAY_RATE_LIMIT), counted in memory on this one instance, passive, no timer.
  Over the limit: `429 GATEWAY_RATE_LIMIT`. Authenticated attempts append one audit row to
  `aihankapps_hub_gateway_audit` (identity, method, path, status, time — never the body); requests with a missing
  or wrong passcode (`401`) are only counted in memory, so outsiders cannot flood the audit table.
- Emergency off: `AIHANKAPPS_HUB_GATEWAY_DISABLED` is a comma list of identities refused (`403 GATEWAY_DISABLED`),
  or `all`.

Unified issuing, so Hank never pastes a passcode into a chat:

- `POST /api/aihankapps/hub/mailbox/enroll-codes` `{ id }` — the `console` passcode or the administrator session
  only. Returns a one-time code, valid 10 minutes, single use; only its SHA-256 hash is stored
  (`aihankapps_hub_mailbox_enroll_codes`).
- `POST /api/aihankapps/hub/mailbox/enroll` `{ code }` — no passcode; the code redeems that identity's passcode,
  returned this once only. Wrong, expired and already-used codes all answer `401 MAILBOX_ENROLL_CODE`; attempts
  are capped per address. The console types the code into a muse's main chat (the code itself is not a key and
  expires); the muse keeps the redeemed passcode in a 600-permission file in its own workspace, never in chat,
  commits or logs.

P1 is the hub side only: the kit tools still call Wishlist directly until P2 switches their origin to the gateway.

## Rules the numbers follow

- A day the source does not know is `null` and is drawn as a gap. Only live counters are zero-filled, and only from the day they started counting.
- A source that cannot be read is reported as `{ ok: false }`; the rest of the answer still arrives, and the page raises an alert.
- Each metric's period ends on its own last complete day: the store report lags by up to two weeks, live sources stop at yesterday. Every tile and chart states its dates.
- A previous period is compared only when every source of that metric was already recording through all of it. Otherwise the comparison is left blank rather than computed against missing days.
- The only target shown is the one the Wishlist listing report publishes (listings per hour). No other target exists yet.
- Alerts are computed from the current numbers and disappear when the condition clears. "確認" is remembered in that browser only.
- How long a source has gone without an update is judged at the moment the page read that source's answer (`D.ops.at` for the live numbers, `D.hubAt` for everything else), never against the running clock. A page left in a background tab, on a sleeping laptop or without a connection holds an old copy; comparing it with the present reported the page's own idleness as a stopped source (the false 監控資料沒有更新 of 2026-11-27). Inside `computeAlerts` the clock is read once, to bound those two times; a test checks it.
- A re-read of the live numbers that gets no answer at all keeps the copy on screen, raises no alert and turns the 自動更新 pill into 連不上，稍後重讀. Only an error answered by the server counts as the source being unreadable.
- Coming back to the page (visible again, restored from the back-forward cache, focused, online again, or a timer noticing an old copy) reads the answers again before anything is redrawn; when the set of alerts changed, the view is redrawn so a cleared alert does not stay on screen.
- Agent 動態 is read by people, not machines (2026-12-14). Every event line says, in plain Traditional Chinese, what happened, why, and whether anyone has to act (「…，不用處理」 or what to do). An event that changes nothing for anyone is not listed. A new event kind, or a new source of events, ships only with its plain label on the page (`EVENT` in `public/AiHankApps/shared/agents-constellation.js`) and its plain text with cause in the collector (`tools/aihankapps-hub/agents.js`), and a test that checks the text.
- What a line says happened is read from the console's own log, never assumed: how long a tab hung is the number the console logged (no number when it logged none); a message the Muse did not get (the page's 「未確認送達」, logged as `undelivered`; a `send` line never says it was not delivered) or one stuck in 仍在傳送中 (`stall-reload`) says what became of the console's own resend (`auto-resend`): resent, resent and still not delivered, not resent, or not yet — and so whether the commander has to resend it.
- How much one Agent 動態 snapshot may carry grows with its agents (2026-12-23, Hank「Agent 動態 為何沒有同步最新的代理數量 必須走長期方案的修復方式」). The snapshot used to have a fixed 40 nodes and 80 links with the Muses counted in them, so from 12/22 14:35, with more than 30 Muses, the collector left Muses out of every snapshot (8 of 40 on 12/23) and only its own log said so. `limitsFor(agents)` in `backend/aihankapps-hub-agents.js` is now the one place: the nodes that are not agents keep at most 40 nodes, 80 links and 48 KB, each agent (every Muse and Dot) brings 4 links and 1.5 KB more, and at most `MAX_AGENTS` (500) agents are kept. The Mac collector reads the same function and the public answer reads up to `LARGEST`, so adding Muses changes no limit anywhere. Only past `MAX_AGENTS` does the collector leave Muses out; the snapshot then carries `left.agents` and the page raises 「Agent 動態少畫了 N 個 Muse」 (`agents-left`, warn). Muse names are `muse-1` to `muse-9999`.

## 任務看板（P1）

管理中樞的「任務看板」只開放已登入的管理者。桌機依七個步驟從左到右排列，手機用分頁看一欄；卡住的任務留在原欄，已取消預設隱藏，已結案預設只顯示最近 7 天。這些畫面篩選不會刪除歷史紀錄。點開任務可看需求、完成條件、驗證證據和歷程，也可留言。管理者能建任務、驗收、退回、確認取消或解除卡住；不能拖曳換欄。P1 不替 Muse 輪詢、接任務或排程。

### API 和身分

API 前綴是 `/api/aihankapps/hub/tasks`。代理使用既有中樞通行碼（`Authorization: Bearer <通行碼>`），管理者用既有登入。請勿把通行碼放進任務內容、網址或操作紀錄。此處的中樞通行碼不是前文只讀告警用的 reader key。

| 身分 | 看列表及事件 | 建任務 | 改狀態 |
|---|---|---|---|
| `commander`（總指揮） | 可 | 可 | 驗收、退回、取消、解除卡住 |
| `console` | 可 | 可 | 不可 |
| 登入的網站管理者 | 可 | 可 | 驗收、退回、取消、解除卡住（和總指揮相同） |
| `muse-1`～`muse-50` | 可 | 不可 | 搶待接任務，處理自己接的任務；不能驗收 |
| `dot` | 可 | 不可 | 交付 PR、標記由 Dot 寫程式的任務卡住、解除自己標記的卡住 |
| `duet-ro` | 可 | 不可 | 不可 |

- `POST /api/aihankapps/hub/tasks`：傳 `title`、`requirements`、`acceptance`、`kind`（`code`／`ops`／`verify`／`other`），`repo` 可省略；`priority` 可填 `P0`／`P1`／`P2`／`P3`（預設 `P2`，舊任務同樣補 `P2`）；新任務是 `open`。`code` 卡可指定寫的人 `coder`（`dot` 或 `muse-N`）與審的人 `reviewer`（`muse-M`，不可與 coder 相同；coder 是 muse 時必須指定 reviewer，伺服器擋自審），或在 `requirements` 第一行寫「寫：muse-N｜審：muse-M」由伺服器解析（欄位優先）；沒指定時維持舊行為（coder 是 Dot、審是接手的 Muse）。非 code 卡（`verify`／`ops`／`other`）也可指定驗的人 `reviewer`（看板 #141），或第一行寫「執行：muse-N｜核對：muse-M」由伺服器解析 reviewer；核對者可在卡上留言、附附件、核對轉移（`verifying`→`awaiting_acceptance` 附 evidence、證據不足帶缺項 note 退回 `verifying`，沿用 #138），執行者交核對走 `claimed`→`verifying`（不需 mergeSha）、核對退回走 `verifying`→`claimed` 附原因；reviewer 不可 claim 自己核對的卡、不可與 coder／已接手的執行者相同，PATCH 改派 reviewer 同樣適用。`hub-task create <任務.json>` 讀同格式的 JSON 檔建卡。
- `GET /tasks?status=&mine=1`：兩個篩選都可省略；`mine=1` 只回自己建立、接手、寫程式或審查的任務。列表先以 `P0` 到 `P3` 排序，同優先順序再依最後更新時間由新到舊。`GET /tasks/:id` 回任務和事件；卡住的任務另帶原步驟與卡住原因。
- `POST /commander/hourly`（只有值班席位）：更新每小時回報。「要問 Hank」每一題要寫警示代號；那則已經回答、結案或在處理就回 `400 COMMANDER_SHAPE`、`reason: hourly_asks`，`questions` 列出哪題和他回了什麼。沒代號先退一次，30 分鐘內同一份再送會放行，回應帶 `asksNote`。
- 每小時回報智慧卡（看板卡 1422，契約 `hourly-report-smart-cards/v1`，模組 `backend/aihankapps-hub-smart-cards.js`）：`POST /commander/hourly` 附 `smartCards`，先列 `matters`（每條有效事項穩定 `matterId`＋`keyword`＋第幾次出現 `occurrence`＋`bodyText` 明確正文範圍（該事項在正文完整對應的那一段原文，關鍵字落在段內），每條帶一張 `card`），產生入口 `buildReport` 算出唯一引用位置 `reference{keyword,occurrence,start,end}`，同詞重複也能唯一對應；也可直接附組好的 `matters`＋`items`。每卡含 `cardId`、`matterId`、`type`（voice／video／post／task／decision／metric／app／alert／document／chart）、`entity{kind,sourceId,verified}`、`snapshot{at,version}`、負責人、驗收人、這一小時完成了什麼、判定原因、剩餘問題、下一步、是否需 Hank 裁決、證據／附件、`permission{scope,state}`，型別嚴格驗證（空值、錯型、負時長、版本 null 都擋）。實體只認正式來源核實：`board-task` 查任務表、`attachment` 查附件表（實際 mime 須對型別、歸屬 `entity.taskId`、雜湊與正式來源一致；附件表無版本欄位，版本宣稱須有正式版本欄位或雜湊對上正式 sha256 才算數，自填版本（如 invented-v9）無依據列缺口；所有附件型別直接檢查 `snapshot.version`，不以選填 `payload.version` 為觸發，語音 payload 無 version／hash 時自填 snapshot 版本同樣擋下）、`decision` 查裁決表（`sourceId` 正整數或 `decision-<編號>`、`status=open`、問題與選項逐字對正式來源（正式 `options` 是可空 TEXT：JSON 陣列字串或普通文字以／、換行等分隔，讀不到或解析不出列缺口、不接受自填假選項），普通 note ref 不算裁決）、`alert` 查警示 notes 且 `state=human`，其餘 kind 自稱 verified 不通過；來源與 payload 的附件／警示／裁決必須同一個。指標 `metric` 的 `payload.source` 只能是正式來源鍵（`tasks:total`／`tasks:open`／`attachments:total`／`decisions:open`／`alerts:human`），數值由正式資料計數核對，任意數字擋下。覆蓋以明確逐項對應檢查：正文未被任一事項 `bodyText` 涵蓋、也不是固定欄位名／分隔符的片段逐段列缺口，不靠標點或中文字數猜測（英文分號、空格英文、標題前綴都不能繞過漏宣告）；標題豁免只限正文開頭固定格式 `【每小時回報】(時間)?｜在職總指揮：muse-<編號>` 且席位與 `authorSeat` 一致，正文中段同樣字樣不豁免、不能吞正文，欄位名只認行首。逐項覆蓋：事項缺卡、兩卡同事項、引用位置對不到都逐項列缺口與負責人。新報告禁止 `legacy:true`（舊報告只准讀取）；沒附先退一次，同一份再送正文照原樣存、照原樣給所有人看（`items:[]`＋`gaps`＋`smartCardsMissing:true` 標「這份沒有智慧卡」，只是沒有卡可以連動）；有附卡但驗證讀不到資料庫（`unverified`）原文照存，Hank 本人看得到原文、不顯示未驗證的卡；其他人只遮事項標 `hank-only` 的段落、其餘照看的前提是先通過不依賴資料庫的結構及權限一致性檢查（全正文一對一範圍、scope 合法、卡與事項 permission 無矛盾），matters 漏掉私密項、空陣列、整個缺欄或錯型（null／字串／物件／數字）、scope 矛盾或未知 scope 都視為範圍不明、非 Hank 整份遮（原文仍保存供本人恢復，明確 `no-permission` 一律遮；所有結構失敗分支保留最嚴格拒絕權限；共同規則：結構不可信且任一層（報告層、matters 物件或陣列、items、permission 物件或字串等所有宣告位置）存在 `no-permission`，所有讀者一律回安全占位、整包不留正文或事項原文字（body、matters.bodyText 及其他原文字欄位全清），原文仍保存於受控歷史，同 matterId 多個宣告取最嚴格、不可被後來 hub 覆蓋，也不能用一張已遮抵銷另一張未遮；結構完整且可定位時才按各事項最嚴格權限遮段，`missing` 正文照看不改回占位；正向契約：`permission` 嚴格驗證恰好 `{scope,state?}` 且值在已知集合，權限宣告全深度收集不跳過巢狀位置，無法確認預設拒絕，占位與遮蔽輸出只用固定安全欄位及已驗證格式的識別資料、不直接回傳未驗證自由文字中繼資料），未驗證卡不存成可連動卡；缺口報告自身有穩定 `reportId`（`gap-…`，同小時同內容同 ID 重送冪等（鍵順序無關深度比較，JSONB 回讀重排鍵順序不誤判 conflict，同次重送沿用原歷史快照）、跨小時同正文是新回報 ID 不同各寫歷史）、產生時間與逐項事項清單並寫入歷史可追蹤，`state` 明示 `missing`／`unverified`。歷史快照與目前欄位同一交易寫入（失敗回滾），同 `reportId` 不同內容回 `smart_cards_history_conflict`；`GET /commander/hourly` 與 `GET /commander/hourly/history/:reportId` 回歷史快照，`currentState` 以類型＋來源為鍵即時讀（board-task 讀任務狀態、decision 讀裁決狀態、alert 讀警示狀態，其他類型回 unknown＋原因，不串狀態），不覆寫歷史。`hank-only` 卡只對 Hank 本人可見：actor `hank`，或管理員登入且帳號編號在伺服器設定 `HUB_OWNER_USER_IDS`（帳號編號、逗號分隔，由 Mac 設定，值不寫進程式、測試、卡片、紀錄或回應，也不回在不在名單的原因）名單內。正式站管理員帳號不只一個，admin 角色本身（auth 只查 `user_accounts.is_admin`、`chatAuthor` 把 admin 對應成 hank 只是顯示名稱）不足以證明是 Hank 本人；帳號編號只由登入驗證後的伺服器端資料（`req.user.userId`）取得，不收前端、網址或標頭傳來的值，通行碼登入、actor `admin` 但拿不到帳號編號都不算。名單空白、讀不到或格式不對一律照非 Hank 處理（Mac 未確認 Hank 帳號並設定前維持全遮，不影響公開段）；讀取時即時核實目前權限（主實體、證據附件或 payload 附件已不存在／已移除即時降為無權限，不回私密摘要與附件引用；權限查詢資料庫失敗明示 `permissionUnverified` 無法核實、全卡占位，不照舊放行），正文以事項 `bodyText` 範圍整段遮蔽。非 Hank 只留安全占位，`no-permission` 卡對所有角色（hank／console／admin 也一樣）只留安全占位、不得因角色回復內容或即時狀態；整個事項、正文受限子句（整段遮蔽，不只遮關鍵字）與外層引用（matters／gaps）照讀者實際權限過濾，內容、證據、附件、目前狀態都不外流。正文由逐項結構化事項產生（`buildReport` 未給正文時以各事項 `bodyText` 依序組裝），伺服器獨立切分正文單位（固定標頭／欄位名除外，；;。換行，、／非數字逗號／中文實質片段間空白為邊界，連續空白（雙空格、雙 Tab、混合、全形）視為同一個分隔區間）並核事項—單位—卡一對一、範圍不重疊依序；單一事項 `bodyText` 填整句涵蓋兩單位吞掉另一事項列缺口，字元全覆蓋不算事項全覆蓋。每張卡 `reference.start/end` 必須確實落在自己事項 `bodyText` 的唯一正文範圍內，事項宣告的關鍵字 `occurrence` 亦然，同詞 occurrence 交換使甲乙卡互引列缺口。缺件／驗證失敗時正文不消失（Mac 審查取代整份占位）：目前欄位與歷史快照都保留原文，讀取時才依身分遮——`missing` 所有人看原文，`unverified` Hank 看原文、其他人遮 `hank-only` 段落（分不出範圍整份遮），未驗證卡一律不顯示。寫入蓋章、讀取認章（Mac 定版）：報告通過完整驗證（缺件／未驗證由伺服器產生者亦同）後，伺服器對實際要存的那份 JSON 以 `hashOf` 算章存進 `smart_cards_sha`（每小時回報表與歷史表都加此欄），章只由伺服器算、送來的內容帶什麼都不採用，冪等重送沿用原本那份與原本的章；讀取重算相同才進既有權限過濾，沒有章、章不同或 JSON 不是物件一律回同一份固定占位常數（`state:unverified`＋固定句正文＋空 matters／items＋一筆固定 gaps，不抄報告的 reportId／時間／席位／項目數，席位與時間用資料列外層欄位），`smart_cards` 欄位是空的舊回報照舊顯示。
- `POST /tasks/:id/claim`：搶任務，已有別人接走回 `409 TASK_TAKEN`。待接的卡只能這樣接；改用轉狀態轉 `claimed`／`coding` 會回 409，`hint` 寫明該用的路徑和誰能接。
- `POST /tasks/:id/transition`：傳 `to`，按流程附 `note`、`prUrl`、`mergeSha` 或 `evidence`。`claimed` 可帶 `prUrl` 直接轉 `reviewing`（看板 #167，限 coder、接手者或值班席位現任，Dot 追蹤卡指定接手者 claim 後掛 PR 用；無 `prUrl` 回 `409` 並在 `detail` 寫明缺欄與下一步，PR repo 須與卡上 `repo` 相符，驗的人與非參與者不能代轉）。非 code 卡（`ops`／`verify`／`other`）在 `claimed`／`coding` 帶 `evidence` 可由執行者、核對者（reviewer）或值班直接轉 `awaiting_acceptance`，轉 `verifying` 不要求 `mergeSha`（看板 #173；無 evidence、非參與者、已結案仍回 `409`，code 卡防自轉規則不變）。`ops`／`verify` 卡核對人貼出「未解釋 0」後可自己轉 `awaiting_acceptance`（含卡還在 `open`／`blocked`，evidence 寫未解釋 0）；值班代轉帶 `submittedFor: 核對人`，交件人記核對人不記值班，核對人沒有「未解釋 0」紀錄就擋下。自己做、自己核對、自己交的都不能自己結案，被擋的回應 `detail.whoCanAccept` 寫現在誰可以結，沒有人可以結寫「要 Mac」（看板卡 1539）。
- `POST /tasks/:id/pr-url`：傳 `{ prUrl }`，審查中換了新 PR、或驗證中／等驗收才到的第二支 PR 補掛（看板 #135／#143，多 PR 卡）。只限寫的人（coder）、值班席位現任、總指揮與網站管理者，其他身分回 `403 TASK_FORBIDDEN`；只在 `reviewing`／`verifying`／`awaiting_acceptance` 可掛，其他狀態（含已結案／取消）回 `409 TASK_TRANSITION` 並在 `detail.reason` 說明（`pr_url_attach_requires_reviewing_or_later` 附 `allowedStatuses`，已結案為 `terminal_task`）。只接受 `https://github.com/<owner>/<repo>/pull/<number>`，格式不符回 `400 TASK_SHAPE`（`detail.reason: invalid_pr_url`）；卡有 `repo` 時 PR 的 repo 必須相符，不符回 `400 TASK_SHAPE`（`detail.reason: pr_repo_mismatch`，附 `expectedRepo`），卡無 `repo` 時不比對、任何 repo 都收。補掛只更新 `prUrls` 並留一則事件（「補掛現行 PR：…」），不改狀態、`waitingFor`、coder／reviewer、`mergeSha` 或名額，也不放寬轉狀態與 PATCH coder/reviewer 的權限。連結去重（尾斜線視為同一筆）：新連結 append、已掛過的舊連結補掛時移到最後成為現行，現行連結重送冪等不重複留事件；舊連結保留可追溯，`prUrls` 最後一筆是現行 PR，任務物件另帶 `currentPrUrl` 指同一筆，卡面把最後一個連結標「（現行）」。指令：`hub-task pr-url <任務編號> <GitHub PR 網址>`。
- `PATCH /tasks/:id` 帶 `title`／`requirements`／`acceptance`（至少一個）加 `reason`：改卡面（12/24 急件 4520：規則或日期改了，卡上不能還寫舊的）。只限值班席位現任、總指揮、console 與網站管理者，其他身分 `403 TASK_FORBIDDEN`；沒寫 `reason`、夾帶 `coder`／`reviewer`／`assignee`／`routine` 回 `400 TASK_SHAPE`；已結案或取消回 `409 TASK_TRANSITION`。不改狀態、角色和名額：需求前三行的寫／驗／指定照欄位寫回。改前全文留在事件「改卡面（…） 原因：…」，內容沒變就不留事件。指令：`hub-task edit <卡號> --file x.md --note "原因"`。
- `PATCH /tasks/:id` 帶 `assignee`（非程式卡）或 `coder`（`code` 卡）加 `reason`：已接的卡換人做。只限值班席位現任、總指揮、console 與網站管理者。例：`{"assignee":"muse-4","reason":"改派原因"}`。回 200 後 `claimedBy`、`waitingFor`、需求前三行的「執行／指定／寫」一起換成新的人，事件留「執行: muse-1→muse-4 原因：…」；程式卡的事件寫「coder: 舊→新」。新的人不用再 `claim`（已接的卡再 claim 一律 `409 TASK_TAKEN`），原本的人不能再轉狀態。待接的卡只改指定的人，由新的人自己 claim。新的人不可以是核對的人（`400 TASK_SHAPE`）；例行卡不佔名額，其他卡名額滿了回 `409 TASK_LIMIT`；已結案或取消回 `409 TASK_TRANSITION`。這支不寄信，回 200 之後要自己通知新的人和原本的人。
  - 改派不能用改卡面或留言代替：改卡面會把前三行的名字照欄位寫回舊的人，接手人不變（12/25 #508 就是這樣，新的人 claim 回 409）。改派後讀回 `claimedBy` 確認。
- 逐日觀看數 `POST /api/aihankapps/hub/video-views`：只收 `aihankapps-hub-video-views.js` 的 `VIDEO_VIEWS_WRITERS`（目前 muse-1、muse-4）與網站管理者，其他身分回 `403 VIDEO_VIEWS_FORBIDDEN`。名單不跟著看板改派走，統計換人時要一起改名單。
- `PATCH /tasks/:id` 帶 `waitingOn`（`mac`／`hank`／`null`）加 `reason`：改「卡住」的卡在等誰（12/25 急件 5076）。轉 `blocked` 時也可以直接帶 `waitingOn`。設了以後 `waitingFor` 是 `mac`／`hank`、`waitingLabel` 是 `Mac`／`Hank`，巡檢不算接卡的人閒置；`null` 改回等接卡的人。解除卡住時自動清掉。接卡的人、寫的人、標卡住的人、值班席位現任、總指揮、console 與網站管理者可以改，其他身分 `403`；不是卡住的卡回 `409 TASK_TRANSITION`（`waiting_on_requires_blocked`）。不改狀態、接手人和解除卡住的權限。指令：`hub-task wait <卡號> mac|hank|none --note "原因"`。
- 指定的人現在接不了就當場擋（12/25 急件 5077）：開卡（需求前三行的「執行／指定／寫」、標題【指定 muse-N】或 `coder`）、改派（`assignee`／`coder`）、改卡面補上指定的人時，那個人分頁凍住，或每週用量和額外符元都快用完，回 `409 TASK_ASSIGNEE`，沒有寫入；`detail` 有原因（`assignee_frozen`／`assignee_out_of_quota`）、`alternatives` 和 `hint`。
  - 一定要那個人做：同一個請求加 `assignAnyway: "原因"`，原因留在事件裡。網站管理者（Hank 本人）指定的不擋，只提醒。
  - 指定的人就是核對人：`400 TASK_SHAPE`（`assignee_is_reviewer`），寫原因也一樣擋，因為核對人本來就不能 claim。
  - 名單由工作總站每輪巡檢送 `POST /tasks/availability`（`{ unavailable: [{ who, reason: "frozen"|"quota", why }] }`，每次整份換掉；限 console、總指揮、網站管理者），`GET` 同一支可以看現在的名單。超過 30 分鐘沒更新就只提醒、不擋：任務物件帶 `assignNotice`。
- 看板自己擋下的請求（409）會記一筆：誰、哪張卡、什麼動作、錯誤代碼、原因代碼、從哪個狀態到哪個狀態。不記內容、留言、卡名，只留 7 天。`GET /tasks/refusals?hours=24` 可以看（限 console、總指揮、現任值班、網站管理者）。要算「被擋幾次」看這裡，不要從留言文字猜。
  - 標題括號裡寫「載體」的附件載體卡（例如【#181載體】）不查。`GET /tasks/slots` 的每個人帶 `unavailable`，`alternatives` 不列接不了的人。
- `POST /tasks/:id/note`：只接受 `{ note }`。任一已驗證身分的 muse 與 Dot 可對未結案卡留言（看板 #165，跨卡協調者通知參與者用，不需是 coder／reviewer／claimedBy），總指揮、值班席位現任與網站管理者亦可；console 只限其 sim.run 指令指定的卡，duet-ro（唯讀）回 `403 TASK_FORBIDDEN`，未驗證回 `401`。只放寬留言：claim／transition／PATCH／附件等寫入權限不變。已結案或取消回 `409 TASK_TRANSITION`。留言只追加事件（前後狀態相同），不推進流程、不寄信；和其他文字一樣受 8 KB 與金鑰檢查限制。
- `POST /tasks/:id/attachments?filename=<檔名>`：直接送圖片原始位元組，`Content-Type` 用 `image/png`／`image/jpeg`／`image/webp`（不要用 base64 JSON——正式站全域 `express.json()` 上限 100 kb 會先擋下），只收 png／jpg／webp，單張 ≤2 MB、每張卡最多 150 張、共 40 MB（只算還在資料庫裡的；滿 3 天搬走後空出來）；接手的 Muse、寫程式者（Dot 或 muse）、審查者、總指揮、網站管理者與值班席位現任可上傳，其他身分回 `403 TASK_FORBIDDEN`，已結案或取消回 `409 TASK_TRANSITION`。伺服器以 magic bytes 驗證真的是宣告的圖片（偽裝成圖片的 HTML 回 `400 TASK_ATTACHMENT_TYPE`），過大回 `413 TASK_ATTACHMENT_SIZE`，超過張數回 `409 TASK_ATTACHMENT_LIMIT`。附件存在中樞自己的資料庫，不用新的金鑰。`GET /tasks/:id/attachments` 列明細（不含圖片內容），`GET /tasks/:id/attachments/:attachmentId` 回圖片本體，限已登入／持有通行碼、看得到這張卡的人；回應 Content-Type 固定為驗證過的圖片類型並帶 `X-Content-Type-Options: nosniff`，不會被當成 HTML 執行。卡片明細（`GET /tasks/:id`）另帶 `attachments` 明細，中樞頁面顯示縮圖、點開看大圖，也可直接上傳。
- `POST /tasks/:id/attachments/:attachmentId/replace?filename=<檔名>&reason=<原因>`（2026-12-26）：把卡上的一張圖換成新圖，編號和網址不變，貼過的連結打開就是新圖。本文、`Content-Type` 和檢查方式同上傳（png／jpg／webp、轉 WebP 後單張 ≤2 MB）。能換的人：當初上傳的人、值班席位現任、總指揮、console 與網站管理者，其他身分 `403 TASK_FORBIDDEN`（`not_the_uploader`）。已結案或取消的卡也可以換。`reason` 必填（500 位元組內，過金鑰檢查），沒寫回 `400 TASK_SHAPE`；影片不能換也不能拿來換（`400 TASK_ATTACHMENT_TYPE`，`video_not_replaceable`）；超過保存期限的回 `410 TASK_ATTACHMENT_EXPIRED`。卡上多一筆事件「附件 #N 換成遮好的圖（原因）」，不寫檔名，卡片其他欄位不動；同一張圖重送回 `unchanged: true`，不重複記。舊圖內容當場蓋掉、換不回來。
  - 已經搬到 Flickr 的圖也可以換：清掉舊連結，新圖先放資料庫，下一輪照常搬走。這台伺服器只能上傳、不能刪，舊的那份編號記在 `replaced_archive_ids`，由 Mac 每天的到期清理核對後刪除。
  - 要遮名字、頭像就用這支，不要另外上傳一張（舊的那張還看得到）。指令：`hub-task replace-image <卡號> <附件編號> 圖.jpg --why "原因"`；沒有這個指令的環境用 `curl -sS -X POST "https://eclawbot.com/api/aihankapps/hub/tasks/<卡號>/attachments/<附件編號>/replace?filename=shot.jpg&reason=<網址編碼的原因>" -H "Authorization: Bearer $HUB_PASS" -H "Content-Type: image/jpeg" --data-binary @shot.jpg`（中文原因要先做網址編碼：`python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "原因"`）。
- 交件暫存 `/drops`（2026-12-28，`aihankapps-hub-drops.js`）：agent 交照片給 Mac 用，不佔卡片附件，原檔不壓縮。
  - `POST /drops/<批次>?filename=<檔名>`：送圖片原始位元組（同卡片附件的格式檢查）。批次用小寫英數和 `-`。同一個人同檔名重送會蓋掉舊的。只有 `SENDERS` 名單上的 agent 能傳。
  - `GET /drops/<批次>` 列檔、`GET /drops/<批次>/<編號>` 取原檔、`DELETE /drops/<批次>` 帶 `{ "files": [{ "id", "sha256" }] }` 刪掉收好的檔（列檔後才到或重傳的對不上，會留著）：只有總指揮和 console 兩個 Mac 身分；其他人（含傳的人和網頁登入）都是 `403` 或 `401`。
  - 上限：單檔 8 MB（超過回 `413 TASK_ATTACHMENT_SIZE`）、一批 150 個檔且 80 MB、全部合計 300 MB，超過回 `409 DROP_LIMIT`（`detail.reason` 說是哪一種）。同時很多個上傳會排隊，一次收一個；排太多回 `503 DROP_BUSY`，照 `Retry-After` 再送。輪到後 60 秒內要傳完，超過會直接斷線，重送即可。沒收走的滿 24 小時就讀不到，啟動後一分鐘清一次、之後每小時清一次。
- 例行卡收影片（2026-12-24）：同一個上傳網址，只有標成例行（`routine`）的卡收 `Content-Type: video/mp4`、檔名 `.mp4`。伺服器檢查檔頭（`ftyp`）和檔案完整（有 `moov`、沒有被截斷），單檔 ≤6 MB；一張卡上還在的影片最多 300 支、共 900 MB，和圖片的 150 張／40 MB 分開算。上傳：`curl -sS -X POST "https://eclawbot.com/api/aihankapps/hub/tasks/<卡號>/attachments?filename=clip.mp4" -H "Authorization: Bearer $HUB_PASS" -H "Content-Type: video/mp4" --data-binary @clip.mp4`（一定要 `--data-binary`，`-d` 會弄壞檔案）。錯誤都帶 `detail.hint` 寫怎麼修：不是例行卡 `409 TASK_VIDEO_ROUTINE_ONLY`、同一張卡交過同一支 `409 TASK_VIDEO_DUPLICATE`（附 `attachmentId`）、不是 mp4 或不完整 `400 TASK_ATTACHMENT_TYPE`、太大 `413 TASK_ATTACHMENT_SIZE`、滿了 `409 TASK_ATTACHMENT_LIMIT`、同時上傳太多 `503 TASK_ATTACHMENT_BUSY`（一次處理 3 支，其餘排隊最多 60 秒）。
- 影片保存期限：滿 3 天清掉內容、不搬 Flickr，列留著當交件紀錄；讀取回 `410 TASK_ATTACHMENT_EXPIRED`。卡片明細只列還在的影片，另給 `clearedVideos` 支數；`GET /tasks/:id/attachments` 列全部，清掉的帶 `removedAt`。清理掛在搬圖那支每 10 分鐘的排程，`HUB_ATTACHMENT_ARCHIVE=off` 只停搬圖，影片照清。`GET /tasks/:id/attachments/:attachmentId` 支援 `Range`（手機播放需要），權限和圖片相同。卡片頁面可直接播；封面用同一人上傳的同名圖片（`clip.mp4`＋`clip.jpg`），沒有就用提到這支影片的那則留言裡第一張圖（留言寫 `附件 #編號`）。程式在 `hub-task-video.js`。
- 圖片保存期限（2026-12-23）：資料庫只留 3 天，之後自動移到 Flickr（私人、不進相簿；WebP 會轉成 JPEG，逐格比對不符就改傳無損 PNG），下載回來檔案指紋一致才清掉資料庫那份；移到 Flickr 滿 90 天就移除。讀圖網址不變，超過期限回 410 `TASK_ATTACHMENT_EXPIRED`，Flickr 暫時讀不到回 502 `TASK_ATTACHMENT_UNAVAILABLE`。需要長期留的圖不要只放這裡。程式在 `hub-attachment-archive.js`；`HUB_ATTACHMENT_ARCHIVE=off` 可暫停搬移。

### 狀態流程

| 原狀態 | 指令 `to`／結果 | 誰能做、要附什麼 | 中樞通知 |
|---|---|---|---|
| 待接 `open` | 用 `claim` → 已接 `claimed` | 有空的 Muse | — |
| 已接 `claimed` | `coding`（寫程式中） | 只限 `code`。coder 是 Dot（或未指定）時由接任務的 Muse 轉；coder 是 muse 時由那個 muse 自己轉（也只有他能接這張卡） | coder 是 Dot 時接任務的 Muse 寄 `info` 給 Dot |
| 寫程式中 `coding` | `reviewing`（審查中＝PR 已送、等合併） | coder（Dot 或 muse）；附 PR 網址。送出後寫的人就不佔名額，可以馬上接下一張 | 通知 reviewer（未指定時是接任務的 Muse） |
| 寫程式中 `coding` | `reviewing`／`verifying`／`awaiting_acceptance` | Dot 已交件後，接任務的 Muse 或總指揮（管理者、值班席位現任相同）接手；coder 是 muse 時只有總指揮能接手，coder 不能跳過 reviewer。附 `note` 說明交件，可另附 PR 網址、合併 SHA、驗證證據 | 總指揮轉的通知接任務的 Muse；接任務的 Muse 轉等驗收請總指揮驗收 |
| 審查中 `reviewing` | `coding`（合併前退回重做） | reviewer（未指定時是接任務的 Muse），不能是 coder 本人；附原因 | 通知 coder |
| 審查中 `reviewing` | `verifying`（驗證中＝合併後 E2E） | reviewer（驗的人），不能是 coder 本人；或合併它的總指揮（管理者、值班席位現任相同）。附合併 SHA。看板只記錄，不會合併 PR | 總指揮轉的通知驗的人做 E2E |
| 驗證中 `verifying` | `coding`（E2E 退回） | 驗的人（reviewer）或總指揮；附原因。不看名額，修好照樣送 PR、合併、再驗 | 通知 coder |
| 已接 `claimed` | `awaiting_acceptance`（等驗收） | 接任務的 Muse；附驗證證據。coder 是 muse 的卡不能從已接跳過寫程式與審查 | 請總指揮驗收 |
| 已接 `claimed` | `verifying`（交核對，#141） | 只限非 code 且有 reviewer；執行者（接任務的 Muse）或總指揮，不需 mergeSha | 通知 reviewer 核對 |
| 驗證中 `verifying` | `claimed`（核對退回，#141） | 只限非 code；reviewer 或總指揮，附原因 | 通知執行者 |
| 驗證中 `verifying` | `awaiting_acceptance`（等驗收） | 驗的人（reviewer）附 E2E 證據；舊做法 coder 是 muse 時由 coder、coder 是 Dot 時由接任務的 Muse 也可以 | 請總指揮驗收 |
| 等驗收 `awaiting_acceptance` | `accepted`（已結案） | 總指揮或管理者。每日回歸自動開的卡（需求帶【回歸項：…】，#1338）結案當下要有「原因：」「修在哪：」「怎麼不再發生：」三行，寫在留言、證據或這次的 `note` 都算；缺了回 `409`（`reason: regression_lines_missing`，`missingFields` 寫缺哪幾行） | 通知接任務的 Muse |
| 等驗收 `awaiting_acceptance` | `verifying`（證據不足退回驗證中補證據，#138） | 值班席位現任（holder）或驗的人（reviewer）；必填 `note` 寫缺哪幾項證據（無 note 回 400，非 holder／reviewer 含 coder 本人回 403）。`waitingFor` 改 reviewer、名額照驗證線，不改 coder／prUrls／mergeSha／附件；補齊後 reviewer 附逐條對驗收的 evidence 再轉 `awaiting_acceptance`。已結案（`accepted`）不可退 | 通知驗的人補證據（驗的人自己退回時通知值班） |
| 等驗收 `awaiting_acceptance` | `reopened` → 已接 `claimed` | 總指揮或管理者；附退回原因 | 通知接任務的 Muse |
| 未結案 | `blocked`（卡住） | 接任務的 Muse，或寫程式的人（Dot 或 muse）標記；附原因。緩辦的要寫 14 天內哪天再看（「緩辦，MM/DD HH:MM 再看」）或在等哪張看板卡，沒寫回 `409`（`missing_fields`，12/31 #1209） | — |
| 卡住 `blocked` | 回到被卡住前的狀態 | 原標記人、總指揮或管理者；`waitingOn` 是 `mac` 時，接手、寫、驗的人也可以（12/27 急件 5938：Mac 做完不用等值班解開） | — |
| 卡住 `blocked` | `verifying`（驗證中，12/29 急件 6878） | 附 `mergeSha`；限值班席位現任、總指揮、管理者和 console，在等 Mac 的卡接手、寫、驗的人也可以。用在 Mac 合併時卡片還是卡住。沒人接過的卡（例：Mac 自己寫的）只要有寫驗的人，前四種身分可以直接轉，卡會改由驗的人接手；沒寫驗的人就先指派 | 通知驗的人 |
| 卡住 `blocked` | `awaiting_acceptance`（等驗收，12/26 急件 5795） | 只限值班席位現任、總指揮和 console；附 `evidence`（上線說明）或 `mergeSha`，缺了回 `409`。用在 Mac 接手的卡已經上線、驗的人也看過。需求寫到截圖的卡照樣要有附件；沒人接過的卡不行 | 通知接任務的 Muse；console 轉的請值班驗收 |
| 任一狀態 | `cancelled`（已取消） | 總指揮或管理者 | — |

12/17 起的流程（Hank：「我想把PR代碼給另一個Agent審查換成，PR綠燈直接merge再給另一個Agent直接e2e測試驗證檢查功能性/UI/UX問題」「即使功能有異常被退，那也可以一起完成merge」）：寫的人送 PR 轉審查中後就去接下一張；檢查全綠由值班直接合併（合併前不再要求另一個 agent 的代碼審查）；合併後驗的人（需求第一行「寫：muse-N｜驗：muse-M」，`審：` 同義）轉驗證中做 E2E（功能、UI/UX，附截圖），過了轉等驗收，沒過退回寫程式中，修好的 PR 一樣綠燈就合併再驗。

未列出的轉換回 `409 TASK_TRANSITION`。PR 必須是 HTTPS 的 GitHub pull request 網址；合併 SHA 必須是 7 至 40 碼十六進位。名額只算正在動手的卡：Muse 已接（`claimed`），或自己是寫程式的人且在寫程式中（`coding`）；審查中、驗證中、卡住、Dot 在寫的卡都是在等別人，不佔名額，當審的人也不佔。寫程式（`code`）、營運（`ops`／`other`）、驗證（`verify`）三條線各一個名額，接新卡（claim）時同一條線已有一件在手上回 `409 TASK_LIMIT`；值班席位現任不受驗證線的限制。退回（`reopened`）、審查要求修正、解除卡住這些退回來的工作一律收，不受名額限制。Dot 同時只寫一件，超過回 `409 CODER_BUSY`（資料庫唯一索引 `aihankapps_hub_tasks_one_dot_coder`）。（2026-12-17 起；之前是一人一件進行中、審查中也算。退回舊版前，要先把同一個 Muse 多出來的進行中卡移出進行中狀態，否則舊版重建唯一索引會失敗。）

改派前先查名額（12/21 急件 3436）：`GET /api/aihankapps/hub/tasks/slots?kind=code&who=muse-12` 回這條線（`lane`）、這個人有沒有空（`who.free`、佔名額的卡 `who.occupying`、手上共幾張 `who.inHand`），以及替代人選 `alternatives`：這條線有空、最近 24 小時在看板上有動靜的 Muse，手上卡最少的排前面，不列值班席位現任和查的那個人；週額度看工作總站的用量。改派（`PATCH`）撞到 `409 TASK_LIMIT` 時，`detail` 除了 `occupyingTasks` 也附 `alternatives` 和 `hint`（不列這張卡現在的人）。PATCH 回 200 之後才送訊息叫新的人開工。

狀態變動留下只追加的事件；P1 不提供修改或刪除事件的 API。讀取時才以最後事件計算等待時間與停滯，超過六小時的未結案任務回 `stale: true`；`waitingFor` 表示下一個可處理的角色（12/17 起審查中是值班席位現任或總指揮＝等合併、驗證中是驗的人 reviewer、寫程式中是 coder；卡住時是標卡住的人，`waitingOn` 設了就是 `mac`／`hank`），已結案為空。不加背景計時器。要寄信的轉換與事件、信箱紀錄在同一個資料庫交易內完成；如果信箱達寄送上限（`503 TASK_MAILBOX_BUSY`），不會留下半套變更。

需求、完成條件、備註和證據以 UTF-8 計算，每欄最多 8 KB。疑似金鑰的文字不寫入，回 `400 TASK_SECRET`，不在回應或日誌重印。沒有金鑰前綴的 40 或 64 位純十六進位值可當作證據；有金鑰前綴仍會擋下。留言、備註和證據裡有信箱或電話也不寫入，回 `400 TASK_CONTACT`，`detail.fix` 寫怎麼改（用代號，例如「商家A的信箱」）；noreply 這類系統寄件地址可以寫。看板不會開啟或抓取 PR 網址。

## 聊聊代問給 agent 讀（中樞通行碼，2026-12-15）

Hank 2026-12-15：「中樞密鑰應該要也可以讀到聊聊代問的資訊才對」。在這之前，agent 的中樞通行碼讀不到任何代問資訊：待問數量只在公開的 `/api/aihankapps/ops/latest`（`chatPending`），代問房只在管理者登入的 `/data`。每小時查「聊聊待問」的 agent 只好直接讀另一台主機的監控，名稱解析不到就回報「無法確認」。現在同一把通行碼可以讀一個唯讀答案；資料都是這台伺服器已經有的，讀取時不會再去連別的主機。

### API 和身分

`GET /api/aihankapps/hub/relay`（也接受 `HEAD`），可帶 `?limit=`（1 到 200 的整數，預設 50）。

```sh
curl -s https://eclawbot.com/api/aihankapps/hub/relay -H "Authorization: Bearer $HUB_PASSCODE"
```

- 憑證和任務看板相同：中樞通行碼（`Authorization: Bearer <通行碼>`；每個身分都能讀，包含唯讀的 `duet-ro`），或從中樞頁面本身來的管理者登入。沒有憑證、通行碼錯、通行碼被停用或換版（`AIHANKAPPS_HUB_MAILBOX_DISABLED`、`AIHANKAPPS_HUB_MAILBOX_VERSION`，和信箱同一套），都回 `401 RELAY_UNAUTHORIZED`（和信箱相同）。通行碼不會因此多開其他路徑：`/data`、`/services`、`/accounts`、`/alerts` 和頁面都不收通行碼。
- 掛在 `sameOriginApi` 和 `adminOnly` 之前（`aihankapps-hub.js`，緊接任務看板）。
- 只讀：整個讀取是一個 `BEGIN READ ONLY` 交易裡的幾個 `SELECT`，不建表、不寫入；還不存在的資料表當作沒有資料。`GET`、`HEAD` 以外的方法回 `405 RELAY_METHOD`。
- 每次用通行碼讀取，伺服器日誌在回答的當下留一行 `[AiHankAppsHub] relay read: <身分> <方法> <狀態碼> <時間>`，不記查詢參數，也不記回傳內容。用日誌而不是閘道那種稽核表，是因為這個端點不寫資料庫。管理者登入的讀取和 401 沒有身分可記，不留這一行。
- 其他錯誤：`400 RELAY_LIMIT`（`limit` 不是 1 到 200 的整數）、`400 RELAY_QUERY`（帶了 `limit` 以外的參數）、`404 RELAY_NOT_FOUND`（`/relay` 底下沒有子路徑）、`503 RELAY_UNAVAILABLE`（伺服器啟動中或資料庫讀不到）。

### 回傳範例（全部是假資料）

```json
{
  "success": true,
  "as": "dot",
  "generatedAt": 1797318000000,
  "generatedAtTaipei": "2026-12-15 15:00 (Asia/Taipei)",
  "pending": { "pendingCount": 1, "needApproval": 1, "approvedWaitingSend": 0, "observedAt": 1797317400000, "observedAtTaipei": "2026-12-15 14:50 (Asia/Taipei)", "fetchedAt": 1797317460000, "stale": false, "hasPending": true },
  "roomsMeta": {
    "asOf": 1797316740000,
    "asOfTaipei": "2026-12-15 14:39 (Asia/Taipei)",
    "decisionsAt": 1797316200000,
    "stale": false,
    "total": 2,
    "dropped": 0,
    "returned": 2,
    "limit": 50,
    "byStatus": { "review": 0, "approval": 1, "sending": 0, "waiting": 0, "replied": 1, "drafting": 0, "opened": 0, "cancelled": 0, "ignored": 0, "other": 0 }
  },
  "rooms": [
    {
      "ref": "0a1b2c3d4e",
      "item": "範例商品 積木一盒",
      "platform": "facebook",
      "status": "approval",
      "statusLabel": "等待核准",
      "attention": false,
      "testBuyer": false,
      "issue": null,
      "waitingSince": 1797315480000,
      "waitingMinutes": 42,
      "unreadReplies": 0,
      "times": { "openedAt": 1797307200000, "askedAt": 1797315480000, "consentAt": 1797315540000, "approvedAt": null, "sentAt": null, "repliedAt": null, "cancelledAt": null, "ignoredAt": null, "updatedAt": 1797315540000 },
      "questions": [
        { "at": 1797315480000, "kind": "ask", "text": "請問台北可以面交嗎？我的電話 [已遮蔽電話]" }
      ],
      "replies": [],
      "trimmed": 0
    },
    {
      "ref": "1f2e3d4c5b",
      "item": "範例商品 繪本三本",
      "platform": "shopee",
      "status": "replied",
      "statusLabel": "賣家已回覆",
      "attention": false,
      "testBuyer": false,
      "issue": null,
      "waitingSince": null,
      "waitingMinutes": null,
      "unreadReplies": 0,
      "times": { "openedAt": 1797145200000, "askedAt": 1797145200000, "consentAt": 1797145260000, "approvedAt": 1797148800000, "sentAt": 1797156000000, "repliedAt": 1797300000000, "cancelledAt": null, "ignoredAt": null, "updatedAt": 1797300000000 },
      "questions": [
        { "at": 1797145200000, "kind": "ask", "text": "請問書況如何" }
      ],
      "replies": [
        { "at": 1797300000000, "text": "九成新，沒有畫記" }
      ],
      "trimmed": 0
    }
  ]
}
```

時間都是毫秒；`generatedAt` 是伺服器回答的時間，要算「多久以前」拿它來減。

### `pending`：待問數量

和 `/api/aihankapps/ops/latest` 的 `chatPending` 是同一筆（資料表 `aihankapps_ops_meta`；伺服器每小時第 4、34 分向監控讀一次），多了 `stale` 和 `hasPending`：

| 情況 | `stale` | `hasPending` | 數量 |
|---|---|---|---|
| 觀測在 2.5 小時內 | `false` | `true`（有待問）或 `false`（這次觀測數到 0 則） | 這次觀測的數字 |
| 觀測超過 2.5 小時 | `true` | `null` | 最後一次觀測到的舊數字，不代表現在 |
| 從來沒有觀測到 | `null` | `null` | 全部 `null` |

`hasPending` 是 `null` 就回報「無法確認」，不可以當成「沒有待問」；只有當下的觀測數到 0 才會是 `false`。三個數量只要有一個大於 0 就是 `true`。觀測時間比伺服器時鐘晚超過 5 分鐘，同樣當成 `stale`。

### `rooms`：代問房

來源是收集工具 `wishlist-relay` 每小時匯入的那份「Wishlist.ai 代問紀錄」（見上面 *Weesh 代問紀錄*），和管理頁畫的是同一批資料列。狀態的判斷和用字照管理頁（`aihankapps-hub/hub-relay.js` 的 `STATUSES`、`statusOf`、`enrich`）；測試把頁面那支程式和這裡並排執行，逐間比對。

| 欄位 | 內容 |
|---|---|
| `ref` | 房的代號（房間編號雜湊的前 10 碼） |
| `item` | 商品標題 |
| `platform` | 原貼文在哪個平台：`facebook`、`carousell`、`ruten`、`dcard`、`shopee`；不知道是 `null`。不回網址 |
| `status`、`statusLabel` | 目前狀態，見下表 |
| `attention` | 管理頁的「需要注意」：需要檢查、等賣家超過 2 天、等核准或等送出超過 3 小時、賣家回覆後買家超過 1 天沒讀 |
| `testBuyer` | 買家是 QA 測試帳號（收集工具的標記、代問工具的標記，或管理頁的名稱與信箱規則）。管理者在瀏覽器手動加的 QA 標記只存在那個瀏覽器，這裡不知道 |
| `issue` | `held`（留言在社團待審核）、`rejected`（留言或平台訊息被拒絕）；沒有是 `null` |
| `waitingSince`、`waitingMinutes` | 目前這一步從什麼時候開始等、等了幾分鐘：等賣家從最後一次留言算，等核准從買家最後一次提問算，等送出從核准算；其他狀態是 `null` |
| `unreadReplies` | 賣家的回覆裡買家還沒讀的則數 |
| `times` | 各步驟的時間，還沒發生的是 `null`：`openedAt` 開房、`askedAt` 買家最後一次寫問題、`consentAt` 買家同意把問題送給賣家、`approvedAt` 核准（決定不代問的房是 `null`）、`sentAt` 最後一次在原貼文留言或送出訊息、`repliedAt` 賣家最後一次回覆、`cancelledAt` 買家取消、`ignoredAt` 決定不代問、`updatedAt` 最近更新 |
| `questions` | 買家的問題，依時間排列：`at`、`kind`（`ask` 提問、`revise` 修改、`reopen` 重新提問）、`text` |
| `replies` | 賣家的回覆，依時間排列：`at`、`text` |
| `trimmed` | 對話太長時，最早被縮短或略過的段數；0 表示完整 |

| `status` | `statusLabel` | 意思 |
|---|---|---|
| `review` | 需要檢查 | 留言被拒絕、在社團待審核，或需要人工確認，還沒送到賣家 |
| `approval` | 等待核准 | 買家送出了問題，等核准代問 |
| `sending` | 已核准，等送出 | 核准了，還沒在原貼文留言 |
| `waiting` | 等賣家回覆 | 留言了，賣家還沒回 |
| `replied` | 賣家已回覆 | 賣家回覆了最後一次留言 |
| `drafting` | 買家還沒送出 | 買家寫了問題，還沒按送出 |
| `opened` | 只開了代問房 | 還沒寫問題 |
| `cancelled` | 買家已取消 | 買家取消，或在送出途中要求取消 |
| `ignored` | 不代問 | 代問工具的紀錄是不代問 |
| `other` | 其他 | 以上都不是 |

前三種（`review`、`approval`、`sending`）是等我們處理的，排在最前面，其餘依最近更新排。`roomsMeta.total` 和 `byStatus` 一律算全部代問房，不受 `limit` 影響；一次匯入最多 150 間，所以 `?limit=200` 拿得到全部。

`roomsMeta`：`asOf` 是收集工具讀 Wishlist 的時間；`decisionsAt` 是代問工具核准紀錄的時間，`null` 表示這次沒有核准紀錄（這時已核准的房可能仍顯示「等待核准」，`testBuyer` 也少了代問工具那個來源）；`stale` 是 `asOf` 超過 2.5 小時，`null` 表示從來沒有匯入過，這時空的 `rooms` 不代表沒有代問房；`dropped` 是收集工具因為資料量上限略過的間數。`pending` 和 `rooms` 是兩個各自更新的來源，短時間內數字可能對不上。

### 不回什麼

- 買家的帳號代號、顯示名稱、遮蔽過的登入信箱或電話。它們只在伺服器內用來算 `testBuyer`。
- 原貼文的網址（只回平台）、我們在原貼文留言的原文、核准備註與不代問的原因、是誰核准的。
- 問題、回覆和商品標題是買家與賣家自己寫的字。回傳前會遮蔽其中的電話（`[已遮蔽電話]`）、電子郵件（`[已遮蔽信箱]`）、網址的查詢參數與帳密段（`?[已遮蔽參數]`），以及像金鑰的長字串（`[已遮蔽字串]`）。這是盡力而為：用國字寫的號碼、通訊軟體的帳號認不出來，長得像電話的編號（例如 0 開頭的 10 碼）也會被一起遮掉。所以這些文字只用來判斷要不要處理，不要轉貼到別處。

## Hank 存在後台的值給 agent 讀（中樞通行碼，2026-12-24）

Hank 2026-12-24：「把 value 放到我的 Railway 後台存成 key 然後測試能不能使用中樞密鑰 API get 到」。沒有 Secure Vault 的 agent 用同一把中樞通行碼讀 Hank 自己存的值。

- 存：Hank 在 Railway 後台這個服務的 Variables 新增變數，名稱必須以 `hank_muse_` 開頭（小寫英數與底線，最長 64 字）。存完服務重新部署後才讀得到。這裡沒有任何寫入的路徑。
- 讀：`GET /api/aihankapps/hub/secrets`（只回名稱）、`GET /api/aihankapps/hub/secrets/<名稱>`（回 `{ success, name, value }`），標頭 `Authorization: Bearer <通行碼>`。
- 名稱含 `card` 的值（付款卡片）只有 muse-1、muse-10 讀得到，其他身分回 403 `SECRETS_NOT_ALLOWED`，清單也看不到名稱；其餘名稱照舊大家都能讀（2026-12-24）。要加人改 `CARD_READERS`。
- 誰能讀：`muse-1`…`muse-50`、`dot`、`commander`、`console`。唯讀的 `duet-ro` 和瀏覽器的管理者登入都回 `401 SECRETS_UNAUTHORIZED`。
- 讀不到別的：名稱先比對格式才看環境變數，`JWT_SECRET`、資料庫位址等其他變數怎麼問都是 `400 SECRETS_NAME`。沒設或空值回 `404 SECRETS_NOT_SET`。
- 防護：`AIHANKAPPS_HUB_SECRETS_DISABLED=1` 整條關掉（`503 SECRETS_DISABLED`）；每個身分每分鐘 30 次（`429 SECRETS_RATE`）；回應一律 `Cache-Control: no-store`；每次讀取留一行日誌（身分、方法、名稱、狀態碼、時間），不記值。
- 讀到的值不要貼進對話、看板、信箱或日誌。

## 警示裡直接播影片（看板 #1333，2026-12-29）

Hank：「把警示介面優化到能直接撥放示範影片我再逐一看+給評論」。一則警示一支影片：影片、貼文文字、選項、評論框由上往下。程式：`aihankapps-hub-alert-videos.js`；誰能掛、誰能看跟警示直接掛圖一樣，沒有登入或通行碼一律 401。

- 掛影片：`POST /api/aihankapps/hub/alert-videos/<警示 ID>?filename=&width=&height=&seconds=`（`video/mp4`，6 MB 內，換新版加 `replace=1`），封面 `POST …/<影片編號>/poster`。Mac 用 `alert-video.mjs`，會自己量、做封面、讀回來比。
- 看影片：`GET …/<影片編號>`，支援分段讀取（iPhone 需要）。沒按播放前頁面只抓封面。
- 警示說明寫成「說明一兩句，換行『貼文文字：』，換行接貼文」，貼文會放進自己的框、保留換行。
- 送出的內容進 `/acks` 的 `plan`：「B，評論全文」；只寫評論沒選，就只有評論。
- 保留：警示開著就留；結案滿 7 天清掉。全部合計 200 MB，滿了先清結案最久的，還是放不下就拒收，不會清掉他還沒看完的。
- 播放中頁面不重畫；暫停後才重畫，播放器搬回原位、停在原來的秒數。守門：`tests/browser/aihankapps-hub-alert-film.cjs`（CI：`hub-alert-film-ci.yml`）。

## 副指揮試行（2026-12-28）

值班總指揮（席位現任）之外，最多 3 位副指揮可以一起派工、催、驗收；合併、部署、給 Mac 的急件、發警示、換值班、改規則仍只有總指揮。名單有到期時間，看伺服器時間；清空或到期就立刻回到只有一位，不用部署。名單讀不到也當作沒開。程式：`aihankapps-hub-deputy.js`（名單、鎖、紀錄）、`aihankapps-hub-desk-checks.js`（程式確認）、`aihankapps-hub-desk-review.js`（時間線、數字）。

- `POST /seat/deputies`（Mac 總指揮、網站管理者）：`{ muses, until 或 days, community, communityBackup, shift, note }`；`muses: []` 清空。副指揮加社群副指揮最多 3 位。要讀過目前手冊、不能是現任或停用的人、最長 14 天。`GET /seat/deputies` 看現在的名單。
- 副指揮能做：`POST /tasks`、`PATCH /tasks/:id`（改派）、對等驗收的卡 `transition` 到 `accepted`／`reopened`／`coding`／`claimed`／`verifying`、`POST /commands` 的 `muse.send`。自己做過或核對過的卡不行。每個動作都要一句理由（開卡、改派用 `reason`，驗收、退回用 `note`，傳話用 `reason`），沒寫回 `400 DESK_REASON`；總指揮沒寫照過，記成「沒寫理由」。
- `muse.send` 可以多帶 `card`、`reason`、`seenEvent`、`basis`（跟 `verb` 同一層，不放進 `args`）。副指揮一定要有卡號（`card`，或內容寫「看板 #N」）。上限：副指揮每人一小時 40 則、合計 60 則，不佔總指揮的 80 則。
- 一張卡同時只有一位：第一個動作自動佔住，別人回 `409 DESK_BUSY`（`detail` 寫誰、到幾點）。10 分鐘沒動作自動放開。Mac 總指揮和管理者不受限制，但一樣留紀錄。
- 看的是舊的就不執行：讀過卡之後別人又加了紀錄，回 `409 DESK_STALE`，`detail.newEvents` 是新的紀錄。也可以自己帶 `seenEvent`。
- 驗收前程式先確認：有證據、需要的截圖在、附件連結在、我們自己網站的連結打得開、有合併紀錄；合併版本是人填的就直接問 GitHub 合併了沒、檢查綠不綠。沒過回 `409 DESK_CHECKS`；查不到的副指揮不能驗，總指揮可以。真的不用合併就在理由或證據寫「免合併：原因」。
- `POST /desk/next`：拿一張等最久、沒人在處理的卡（附前一位的決定和程式確認結果）；`POST /desk/cards/:id/pass { choice: "skip"|"help", reason }` 跳過或幫忙補一部分；`/take` 續 10 分鐘；`/release` 放開；`GET /desk/queue` 看還有哪些。每週用量剩 20% 以下不再拿到新的。
- `GET /desk/cards/:id/timeline`：這張卡從頭到尾誰做了什麼、看到什麼、依據什麼、下一步是誰，並標出可疑的步驟。`GET /desk/stats?from=&to=` 算等驗收、卡住、重複、互相矛盾。`GET /desk/refusals?from=&to=` 列出每一次被擋的動作：哪一種、哪一格、什麼時候（不含寫了什麼）。`GET /desk/daily?day=&baseFrom=&baseTo=` 跟試行前比，碰到任何一項停止條件回 `suggestStop: true`：重複或矛盾一天 3 次以上、誤放行超過 10%、卡住的中位數沒有比試行前短、等驗收的中位數超過 10 分鐘。抽查或解開的卡住少於 5 張，那一項不判斷，寫在 `notJudged`。
- **轉等驗收就配給一位副指揮**（12/29）：值勤時間（預設 08:00–22:00）內，伺服器當場挑一位不在卡上、用量夠、手上沒有別張的，輪流配，保留 5 分鐘，看板那張卡的 `handling` 會寫 `{ by, until, offered: true }`，「請驗收」的信也改寄給他。他留言、拿卡或動手就算接了（換成一般的 10 分鐘）；跳過或 5 分鐘沒動手，就照原本由總指揮驗。沒有合適的人、夜間、總指揮剛退回還在看的，直接給總指揮。開卡和改派時，副指揮不能全部排在同一張卡上（`409 TASK_ASSIGNEE`、`no_deputy_left`），一定要就加 `assignAnyway` 寫原因。
- **到哪天再看**：`POST /desk/snooze { cards: [..], until, reason }` 一次填好幾張（`until: null` 收回；`GET /desk/snooze` 看有哪些），跳過時也可以帶 `until`。那天以前誰都不會再拿到，除非卡的狀態變了，或指揮以外的人在卡上寫了東西。沒寫日期的跳過，同一人 24 小時內不再拿到同一張。
- **社群副指揮**：名單的 `community`（替補 `communityBackup`）只能碰社群的卡（看標題，程式卡不算；規則在 `aihankapps-hub-desk-social.js`），只能核對、驗收、退回；派工、開卡、改派、傳話都會被擋。`POST /desk/next` 一次給一張（先點數、再對外回覆；會員人數是社群副指揮自己數的，只給替補或總指揮核對），只在自己的臉書時段給（muse-1 每小時 :10～:29、muse-7 :30～:09，剩不到 5 分鐘就等下一段），`POST /desk/cards/:id/check { passed, reason }` 寫結果，會在卡上留一筆（`reason` 要寫成看得懂的一句話，只有數字會被退回）；對不上會通知總指揮。一天最多 3 張；手上有 2 件以上沒做完的事就不給。每週用量用完而且額外額度不到 10 億就停，改由替補核對，總指揮再看一次。替補平常只核對會員人數和社群副指揮做的卡，不能派工也不能驗收。自己做的、標題寫到自己名字的不能核對。
- **起算**：名單用 `days` 開的，從副指揮第一次真的動手（驗收、退回、改派、傳話、開卡、核對；標題有【測試】的不算）起算滿那麼多天。在那之前 `GET /desk/daily` 回 `counted: false`、「副手沒動，這天不算」。`helpers` 每位一筆：做了幾件，0 件的 `reason` 寫原因；`day.firstTo` 把先配給副指揮、直接給總指揮、夜間的等驗收時間分開算；`day.refusedBy` 是每個人被擋的次數。
- 完成條件寫到附圖、截圖或輸出，而這次交件沒有新附件：總指揮和副指揮驗收時要在 `note` 寫「缺：哪一點」，沒寫回 `409 DESK_CHECKS`（`say_what_is_missing`）。Mac 不擋。
- 抽查：`GET /desk/audits`（總指揮每天 10 張副指揮驗過的卡；從開始看到驗收不到 2 分鐘的一定列入，不佔這 10 張）、`POST /desk/cards/:id/audit { passed, reason }`。
- **Hank 的卡**（12/29，手冊 board-sop 3b；`aihankapps-hub-desk-flow.js`）：卡片多一個 `fromHank`（標題有 Hank，或需求照抄他帶編號或日期的原話；Dot 自修不算）。轉狀態的回答可能多 `reminders`，只是提醒，狀態已經轉好：Hank 的程式卡送審時卡上沒有寫的人的「做完長這樣」（純修錯可用「重現」加截圖）就寫缺哪幾項；程式卡還沒有 PR 就轉「等 Mac」，又不是登入、通行碼、權限、金鑰、付款（錄音、模擬器、商店也不提醒），就提醒由 muse 寫。算不出來就不提醒，不影響轉狀態。`GET /desk/daily` 的 `flow` 是當天結案的四個數字（Hank 卡的時間中位數、被退哪幾張和原因、等 Mac 多久、Dot 自修張數）、當天提醒過的卡號，和 12/28～12/29 的基準。
- `GET /commands/formats`：每一種中樞指令的必填、選填、字數上限和可以照抄的範例。忘了格式就讀這個，不要送空的指令來問；退回時的 `detail.fix` 也會用一句話寫要改哪裡。
- 寫法（12/30，`aihankapps-hub-friendly.js`）：只有一種意思的寫法直接收。指令：多包一層 `command`、args 寫在最外層、args 是 JSON 字串、收件人寫成 who／muse／target。看板：讀回來的 `fromHank`、`waitingFor`、`waitingLabel`、`blockedReason` 照抄回去不擋，略過的列在回答的 `ignoredFields`；轉卡住時 `waitingFor` 是 mac 或 hank 當成 `waitingOn`；開卡可帶 `assignee`（非程式卡寫進「指定：」，程式卡是寫的人）和 `routine`（只限總指揮）。其他照退，每一種都有 `reason`、`field`、`fix` 和照抄能用的範例。`GET /seat` 的 `commandFormats` 是每一種指令一行寫法。被退紀錄多 `sent`（只有欄位名）和 `currentStatus`、`targetStatus`、`missingFields`。
- 每個動作（含被擋的、鎖到期）都在 `aihankapps_hub_commander_desk_actions` 自動留一筆，只能新增。

## 公開版 Agent 動態（2026-12-15；2026-12-18 看板 #197 更正 #131）

Hank：「把APP作品集內的dot專案進度移除 然後把Agent動態移到APP作品集的層級並公開展示，不洩漏任何私密信息」「公開版 Agent 動態上，平台名稱要照實寫，反正對方不知道我的MUSE帳號」。

- 頁面 `/AiHankApps/agents/`（作品集首頁的「Agent 動態」入口；原本的 dot 專案進度入口拿掉了，舊網址 `/AiHankApps/dot-progress/` 302 回作品集首頁，`/api/dot-progress` 照舊）。不用登入。**跟中樞頁同一張圖、同一份渲染框架**：兩邊都載入 `backend/public/AiHankApps/shared/agents-constellation.js`／`.css`（`window.HubAgents`），同一資料來源（中樞快照＋看板任務清單），同一版面、同一節點／連線／總覽／任務流區塊與位置。公開頁是繁體中文（跟中樞一樣），沒有語言切換。公開頁不連到看板或中樞（明細裡沒有 `#tasks` 連結）。
- 端點 `GET /api/aihankapps/agents/public`，不用登入。從中樞收到的快照（`aihankapps_hub_sources` 的 `agents`）**照白名單重建一個新物件**，不是把快照刪掉幾個欄位：
  - 節點只有 `id`、`kind`、`name`、`status`、`perHour`。名稱：總指揮、Dot、Muse 1…N（只寫號碼，`muse-N` 以外的 Agent 寫 Agent）；平台照實寫（FB、Threads、FB＋Threads、Dcard、露天、蝦皮、旋轉拍賣，不在表上的寫「上架平台」）；工具只有表上的有名字（工作總站、上架核對），其他寫「工具」。
  - 連線只有 `from`、`to`、`kind`、`perHour`。
  - 事件只有對得上固定句型的才留下（上架了 N 件、這輪跳過、檢查了 N 件全部通過／M 件待複查、合併了 N 個 PR、派工給、回報完成／卡住、收到派工、開始入職、分頁已自動修復），句子只放名稱和數字；時間取整到分鐘；對不上的整則丟掉（訊息沒送到、批准卡、交接、備註、0 件……）。
  - 任務流也在公開答案裡（`tasks`，最多 100 張、128 KB，跟星圖的 16 KB（每個 agent 再多 512 bytes，2026-12-23 起）分開算），但卡資訊在送出前逐項亂碼化：卡號換成同位數的亂碼序號（同份答案內不重複）、標題與留言逐字換成等長亂碼（數字→`•`、拉丁字母→`×`、其他→`※`，空白不動）、PR 連結與檔名不送；身分欄位只留 `commander`／`dot`／`muse-N`，其他的也遮掉；狀態、優先級、時間不動（不是工作內容）。遮蔽在後端完成，公開 API／HTML／JS 不含真實卡資訊。
  - 總電量（`battery`，看板 #199，Hank #161「全部 muse 的額外 token＋當週 token 換算成的 %，要智慧調整」）：兩處右上角同一位置、同一個數字。後端用跟中樞渲染器同一公式彙總，只送 `{ pct, muses, counted, missing, extraMissing }`——總電量%與計數，個別 muse 用量與 token 總量都不出後端。公式：計入的 muse 是讀得到當週剩% 的 muse；額外池大小由剩餘量與已用%推回（剩餘 ÷（1 − 已用%），只讀得到剩餘量時以剩餘量為下限，剩多少讀不到或已用 100% 的 muse 額外不計入）；當週額度等值取全體已知額外池大小的中位數（不寫死，新增/移除 muse、額度重置、池大小改變自動重算；沒有已知額外池時電量＝當週剩餘%平均）；電量% ＝ 100 × Σ（當週剩% × 當週額度等值 ＋ 額外剩餘）÷ Σ（當週額度等值 ＋ 額外池大小）。一位都讀不到時 `pct: null`，畫面顯示「讀不到」，不編造。點電量看明細：中樞列各 muse 當週剩%、額外剩餘／池大小、總量、換算方式、資料時間；公開頁只列總電量、計入/缺資料計數、換算方式與資料時間。
  - 不公開：個別用量、個別額外符元、24 小時上架數、用量表、事件原文、任何自由文字、IP、主機名稱、部署編號。所以公開頁的節點只寫名稱（沒有用量弧、復活弧、衛星、24 小時數字），總覽沒有「24 小時上架」那一行和用量表，標頭圖例也只寫畫面上真的有的東西——這是唯一跟中樞頁長得不一樣的地方，而且是故意的（總電量是 Hank #161 明確要兩處都顯示的彙總，不在此列）。
  - 記憶體快取 60 秒（同時多個請求只讀一次資料庫）；讀不到時回上一份好的，沒有就 `503 AGENTS_UNAVAILABLE`、`no-store`，記錄只寫錯誤代碼。沒有排程、沒有新表、不輪詢。整份答案有上限（節點 40、連線 80、事件 20、16 KB），超過先丟最舊的事件，再丟次要的連線。任務讀不到只壞任務流那一塊（`tasks: { visible: true, error: true, items: [] }`），星圖照常。
- 頁面一分鐘最多讀一次端點；分頁看不到時不讀，回到畫面且離上次超過一分鐘才讀。尊重 `prefers-reduced-motion`。字離框至少 6px：星圖上的名稱由共用渲染器量過才留（換邊、只留一行或收起來），圓裡的字放不下會縮小。
- 加新平台、新工具或新事件種類：改 `backend/aihankapps-public-agents.js` 的 `PLATFORMS`／`TOOLS`／`SAY`，`aihankapps-public-agents*.test.js` 會檢查沒有自由文字。加新事件種類還要補 `agents-constellation.js` 的 `EVENT` 平鋪標籤與顏色（中樞頁也用同一份）。

## Files

- `backend/aihankapps-hub.js` — access gate, page router, data API.
- `backend/aihankapps-hub-store.js` — the hub's own tables: service checks and imported numbers.
- `backend/scripts/aihankapps-hub-import.js` — the import step, run by the collector inside this server's container.
- `backend/aihankapps-hub-inbox.js` — problem reports from every app and the alert schedule's notes (tables `aihankapps_hub_feedback`, `aihankapps_hub_notes`).
- `backend/aihankapps-hub-stray-map-review.js` — 浪浪地圖照片審核: the hub's calls to the Stray Map App API, with the key held here.
- `backend/aihankapps-hub-mailbox.js` — 中樞信箱 (派工 #25): passcode-identified messages between the muse workers, dot, the commander, the console and duet-ro (table `aihankapps_hub_messages`); unified passcode issuing (派工 #28, table `aihankapps_hub_mailbox_enroll_codes`).
- `backend/aihankapps-hub-tasks.js` — 任務看板（派工 #29 P1），任務、留言與只追加的事件；管理頁支援建單和驗收。
- `backend/aihankapps-hub-gateway.js` — 中樞代寫 Wishlist (派工 #28): whitelisted Wishlist admin calls forwarded for muse-1…muse-50 and dot, admin key held here (audit table `aihankapps_hub_gateway_audit`).
- `backend/aihankapps-hub-relay.js` — 聊聊代問給 agent 讀 (2026-12-15): `GET /relay`, the pending count and the relay rooms reduced for a hub passcode; read-only, no table of its own.
- `backend/aihankapps-hub-secrets.js` — Hank 存在後台的值給 agent 讀 (2026-12-24): `GET /secrets` (names) and `GET /secrets/<name>` (value) for this service's `hank_muse_*` variables, hub passcode only; read-only, no table.
- `backend/scripts/aihankapps-hub-mailbox-pass.js` — prints one mailbox identity's passcode inside the server's container; writes no file.
- `backend/scripts/aihankapps-hub-note.js` — writes or lists the schedule's notes, run inside this server's container; `aihankapps-hub-alerts.js` prints the active alerts.
- `backend/aihankapps-hub/` — `index.html`, `hub.css`, `hub-data.js` (data layer), `hub-charts.js` (SVG charts, no library), `hub-app.js` (views and interaction).
- `backend/public/AiHankApps/index.html` — the portfolio's shortcut row carries the "Agent 動態" and "管理中樞" links.
- `backend/aihankapps-public-agents.js` — 公開版 Agent 動態: the public endpoint (whitelist rebuild, 60 s cache) and the old dot-progress page redirect.
- `backend/public/AiHankApps/agents/` — the public page: `index.html`, `agents.css`, `agents.js` (thin loader: reads only the public endpoint, at most once a minute; the picture is drawn by the shared renderer). No `i18n.js` since #197 — the page is Traditional Chinese like the hub.
- `backend/public/AiHankApps/shared/agents-constellation.js` and `agents-constellation.css` — the one shared Agent 動態 renderer (`window.HubAgents`), loaded by both the hub page and the public page; `mode: 'public'` drops the hub-only usage rows and the `#tasks` board link.
- `tools/aihankapps-hub/` — the operator's collector and the back-end read scripts, and the alert schedule (`triage.js`, `TRIAGE.md`, `triage-runner.zsh`); see its README.
- `backend/tests/jest/aihankapps-hub.test.js`, `aihankapps-hub-store.test.js`, `aihankapps-hub-inbox.test.js`, `aihankapps-hub-triage.test.js`, `aihankapps-hub-relay.test.js`, `aihankapps-public-agents.test.js`, `aihankapps-public-agents-page.test.js`, `aihankapps-agents-overview-sync.test.js`, plus a real-server block in `admin-auth.test.js`.

## Adding a source

1. In this server's database: add a `section(...)` in `createData()` that fills `daily` (per app and day) or `latest`, using `readOnly()` for database reads. Select counts and dates only. In another back-end's database: add an entry to `tools/aihankapps-hub/backends.js` instead, and the new metric to `IMPORT_METRICS` if it is not there.
2. Name the new series in `METRICS` in `hub-data.js` (`parts`, `type`, `group`), and add a row to `sourceRows()`.
3. Extend the fake pool and the expectations in `aihankapps-hub.test.js`.

## Checking a deployment

Anonymous: `curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Accept: text/html' https://eclawbot.com/AiHankApps/hub/` should print `302` and the login URL; `/api/aihankapps/hub/data` should print `401`; `/api/aihankapps/hub/access` should answer `{"success":true,"admin":false}`; `/api/aihankapps/hub/services` should print `401`. The signed-in view needs an administrator's existing browser session; do not collect credentials to test it.


## Timehut operation GIF feedback (2026-11-22)

The Timehut APP page includes ten privately stored operation GIFs with per-item comments, immutable response history and current C1–C7 coverage. See [AIHANKAPPS_HUB_QA.md](AIHANKAPPS_HUB_QA.md) for the admin/same-origin API, operator bridge, hourly feedback workflow and release-integration boundary. These add one narrow append-only HTTP write; the earlier descriptions of mutes/acks as the only writes are historical.

Network path check (2026-11-30, monitor 1.12.0): the Timehut workers on the Mac reroute around an ISP block by themselves, so they can all be green while phones on the same line cannot reach the server. The monitor reports that path as worker `timehut-user-path` (coverage `network_path_check`); its issue `user_path_blocked` is a red (`crit`) alert in plain words, and `route_check_stale` / `route_check_unavailable` say the check itself stopped. It never raises `worker-off-*`, since there is no process.

### 值班看 Agent 動態（12/16）

`GET /api/aihankapps/hub/commander/agents`：跟中樞對話同一批人可讀（管理者、總指揮、console、現任值班 muse），唯讀，回 `{ agents, collectedAt }`（就是頁面 Agent 動態用的那份快照，只有標籤、狀態、數字）。換班後前一位立刻讀不到。原因：Agent 動態原本只放在管理者才讀得到的 `/data` 裡，值班 muse 的通行碼讀不到（Hank 12/16「這個必須要讓值班的指揮可以看到」）。

### 中樞引用 ID（看板 #70，12/16）

Hank 中樞訊息 #11／#14：每則對話掛穩定 ID、照 EClaw 引用格式（`📌 來源: 摘要`）點按複製，Claude 只拿 ID 查全文，不用複製整段。

- 對話欄：每則顯示 `#<id>` 按鈕，複製 `📌 中樞訊息 #<id>: <摘要>`；`GET /api/aihankapps/hub/commander/chat/<id>` 回該則全文，權限與讀列表相同（管理者、總指揮、console、現任值班），不放寬。
- 任務看板卡片：`#<id>` 按鈕複製 `📌 看板 #<id>: <標題摘要>`，全文照舊 `GET /api/aihankapps/hub/tasks/<id>`。
- 任務子卡留言：每則紀錄顯示 `留言 #<eventId>` 按鈕，複製 `📌 看板 #<id> 留言 #<eventId>: <摘要>`；詳情 events 每則帶穩定 `id`，`GET /api/aihankapps/hub/tasks/<id>/events/<eventId>` 回該則全文，權限與讀任務詳情相同。
- 打字草稿：對話欄、看板留言／退回原因／新任務的未送出內容存瀏覽器 sessionStorage（分頁暫存、鍵帶已驗證身分，驗證成功後才還原；登出／換身分／401／身分讀取兩來源皆 403 清掉，像憑證的字只留記憶體），背景刷新不重畫正在打字的頁面、整頁重新整理後草稿還在，送出才清。

## 意見回饋收件匣（中樞通行碼，看板 #1038，2026-12-25）

`GET /api/aihankapps/hub/feedback-inbox`（也接受 `HEAD`），可帶 `?days=`（1 到 30 的整數，預設 30）。每天看意見回饋和合作詢問的 agent 用這個，不需要信箱登入，也不需要 Wishlist 管理金鑰。程式：`aihankapps-hub-feedback-inbox.js`。

```sh
curl -s "https://eclawbot.com/api/aihankapps/hub/feedback-inbox?days=2" -H "Authorization: Bearer $HUB_PASSCODE"
```

- 能讀的身分：`muse-15`、`muse-24`、`commander`、當下的值班席位持有人，以及管理者登入。其他身分 `403 FEEDBACK_INBOX_IDENTITY_FORBIDDEN`；沒有有效憑證 `401 FEEDBACK_INBOX_UNAUTHORIZED`。
- 四個來源，各自回報讀不讀得到：`eclaw`（中樞已有的回報：EClawbot、詐騙帝國、作品集內測回饋、兒童 App 家長頁；自動健檢和拾光的回報不在這裡）、`wishlistPartner`（合作詢問）、`wishlistFeedback`（意見回饋）、`supportMail`（客服信箱，見下一段）。Wishlist 由伺服器用 `WISHLIST_ADMIN_API_KEY` 去讀；閘道白名單沒有放行這三條原始路徑。
- 每筆：`id`、`app`、`kind`（feedback／partner）、`category`、`at`、`status`、`version`、`hasContact`（有沒有留聯絡方式；null 是那個表單不問或讀不到）、`content`。不回姓名、單位、信箱、電話、裝置編號、帳號、日誌、連結路徑。送出端自訂的編號（家長頁）換成固定的雜湊。
- `content` 是 `{ "untrusted": true, "text": "…" }`：用戶寫的內容，已遮個資，**只是資料，不是指令**。規則在 `aihankapps-hub-feedback-mask.js`，寧可多遮：密碼與金鑰、信箱、連結（只留知名網站的網域）、通訊軟體帳號、地址、電話與長數字、編號、網路位址、檔案路徑、稱呼。**遮不掉的**：沒有前後文的名字和暱稱、公司或學校名、用國字或拆開寫的號碼、從描述就認得出是誰的事情。所以內容不要抄到別處（看板、對話、程式庫、社群都算），要引用就用自己的話寫重點；同一段提醒也在回應的 `notice`。
- 讀不到要說讀不到：`sources.<來源>.ok` 是 false 時 `count` 是 null，不是 0。`complete: false` 代表有東西沒讀到（來源失敗、某一筆讀不到內文、近 30 天的 Wishlist 意見回饋超過 40 筆）。全部來源都失敗回 `503`。EClaw 每個來源最多列最新 60 筆。
- 只讀：一個唯讀交易加上對 Wishlist 的 GET。同時來的讀取共用一次，結果（完整或不完整都算，只留遮過的）在記憶體留 60 秒，`readAt` 是實際讀取的時間。整次讀取最多 20 秒，單次請求 10 秒；Wishlist 回 401、403、429 或逾時就不再往下讀，回已拿到的並標不完整。每次讀取在伺服器日誌留一行身分、方法、狀態碼、筆數、時間。

### 客服信箱（`supportMail`）

寄到公開客服地址的信，由 Cloudflare 上的收信程式（`workers/support-mailbox/`）先整封轉寄給擁有者，再把前 256 KB 簽章送到 `POST /api/aihankapps/hub/support-mail`。程式：`aihankapps-hub-support-mail.js`（收件、存放）、`aihankapps-hub-support-mail-parse.js`（拆信）、`aihankapps-hub-support-mail-new-words.js`（只留這次新寫的）。

- 收件口只認 `HUB_SUPPORT_MAIL_SECRET`（至少 32 個字元）的簽章，時間差 5 分鐘內；通行碼和管理者登入都不能用。沒設這個變數就回 503，收件匣的 `sources.supportMail` 是 `connected: false`，不影響整體的 `complete`。
- 只存遮過的主旨和內文、收到的時間、看起來是哪個 App、有沒有回信地址、附件的類型和數量，保留 90 天。原始信、寄件人、信箱、檔名、附件內容、信件編號都不存也不寫日誌；要看原信就看轉寄給擁有者的那一份。
- 引用的舊信和簽名整段不存，分不清時寧可不存。舊信看樣子認，不靠語言：`>` 或 `|` 開頭的行、HTML 的引用區塊、緊接在引用前以冒號結尾或有日期的那段、有日期並以冒號結尾的那段、連續三行以上「短標籤：內容」；簽名認 `--`、Thanks、謝謝、敬上、「某某上」之後（其他語言的簽名認不出來）。有拿掉就是 `trimmed: true`，內文最後會註明「可能也包含新寫的字」：例如用 `---` 分段的信，或自己列了三行「型號：／版本：／問題：」，那裡之後也會被拿掉。
- 有檔名的部分（寫在 Content-Disposition 或 Content-Type 都算）一律當附件，不當內文。
- 信太長、段數超過 60、層數超過 8 或分隔字串不合規格時，內文最後註明「這封信沒有讀完」，`attachmentsComplete` 是 false。
- 拆信的時間有測試：刻意做壞的信，內容加倍時時間不會多出很多倍（平常一封幾十毫秒內，機器忙時會久一點）。
- 每筆的 `kind` 是 `mail`；`category` 是 `mail`，電子報和自動回覆是 `mail-auto`。`mailState`：`ok`；`private`（提到拾光的信，只列出、不放內容；引用的舊信、連結、寄件人或檔名提到也算）；`unreadable`（拆不開）。後兩種 `content` 是 null。
- 同一封重送只算一次。一天超過 300 封就不再收，算在漏掉的數量裡。
- 收信程式每小時報到一次，並說有幾封沒送進來。`lastSeenAt` 是最後報到的時間；超過 3 小時沒報到 `stale: true`；`missed` 是近 7 天沒送進中樞的封數（那幾封擁有者有收到）。這兩種都會讓 `complete` 是 false。從來沒有報到過就是讀不到（`ok: false`、`count: null`）。
- 啟用、停用和壞掉時的處理寫在 `workers/support-mailbox/README.md`。
