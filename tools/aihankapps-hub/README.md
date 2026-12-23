# AiHankApps 管理中樞 collector

Reads daily counts from the back-ends that keep their own databases (the game servers and Wishlist) and imports them
into the admin hub at `https://eclawbot.com/AiHankApps/hub/`. See `backend/AIHANKAPPS_HUB.md` for what the hub shows.

```
node tools/aihankapps-hub/collect.js                   # read every back-end, show what would be sent, send nothing
node tools/aihankapps-hub/collect.js --commit          # read, then import into the hub
node tools/aihankapps-hub/collect.js --only rebound    # one back-end: rebound, summit, wishlist, wishlist-users, wishlist-relay, railway, timehut, attention, claude-usage
```

## How it works

1. For each entry in `backends.js`, a small script runs inside that back-end's own container over `railway ssh`
   (the same channel as `tools/aihankapps-gifts`). It uses the container's own database connection, asks only
   `SELECT` questions, each in its own read-only transaction with a 20 s limit, and prints one `GIFT_RESULT` line of
   daily counts and totals. No row, account, device or message content leaves the container.
   The game servers sleep when idle (since 2026-12-04) and a sleeping service refuses `railway ssh`, so their entries
   carry `wakeUrl` (the same health check the hub probes): the transport GETs it until the service answers, then
   connects, and wakes it once more if the shell still finds it asleep.
2. `collect.js` checks the result (`toEnvelope`): only that back-end's apps, only metrics the hub knows, nothing after
   the collection day, at most 60 KB.
3. With `--commit`, it runs `backend/scripts/aihankapps-hub-import.js` inside the EClaw container, which stores the
   envelope in the hub's own `aihankapps_hub_*` tables in one transaction.

The operator's Railway login is the only credential involved. The tool never reads a connection string or a database
secret, and the numbers are printed only as counts of series ("plays(2026-10-20…21 天)"), not values.

The `railway` source is the exception to "inside each container": it runs on this Mac (`railway-metrics.js`). It runs
`railway whoami` to refresh the CLI login, then uses that session token, in memory only, for read-only queries to
Railway's metrics API: per production service, data received and sent (uploads/downloads), CPU, memory, volume space
and the latest deployment status. The envelope carries them as `infra` rows plus daily `netInMb` / `netOutMb` series.

| id | Railway project / service | Apps | Reads |
|---|---|---|---|
| `rebound` | rebound-live / rebound-api | REBOUND | players, runs, purchases (Google purchased, Apple non-sandbox), mailbox, weekly retention |
| `summit` | noble-fascination / summit-battle-api | 雙城烽火, 巔峰之戰 | leaderboard players and scores, battles, accounts and recent sign-ins, cosmetic purchases (not tests), mailbox, retention |
| `wishlist` | thorough-presence / wishlist-app | Wishlist.ai | accounts, messages, listings, completed TWD purchases, conversations, retention |
| `stray-map` | global-stray-map-mvp / api | 浪浪地圖 | retained/undeleted/deleted map records, global default map candidates, fixed type/status counts and creation-date trend; external intake remains unconnected |
| `stray-map-daily` | global-stray-map-mvp / api | 浪浪地圖 | the 24 hours before the read: new records and sightings, content reports per reason, pending / declined photos (and how many of those the Mac worker judged sexual), devices posting more than 10 times (agent intake devices excluded), same-type marks within 50 m; drives the `sm-*` alerts and the Stray Map part of the 中樞管理回報總整理 mail |
| `wishlist-users` | thorough-presence / wishlist-app | Wishlist.ai | one fact per account for the Weesh page's 帳戶智慧數據庫: counts and times, the display name and a masked sign-in address (see `backend/AIHANKAPPS_HUB.md`) |
| `wishlist-relay` | thorough-presence / wishlist-app | Wishlist.ai | one fact per relay room for the Weesh page's 代問紀錄: the buyer's questions and the seller's replies (text), the item and its public post link, the round we commented in and as which page, the buyer's display name and masked sign-in; on this Mac the relay tool's decisions from `~/.local/share/aihankapps-hub/relay-decisions.json` are added (see `backend/AIHANKAPPS_HUB.md`) |
| `railway` | every project above, plus EClaw and 時光相簿 (metrics API, no ssh) | every app with a Railway service | traffic in/out, CPU, memory, volume space, latest deployment |
| `timehut` | Timehut / Timehunt (HTTPS, no ssh) | 時光相簿 | account counts: total (not deleted), new in 7 / 30 days, deleted; per-user detail from `/api/internal/admin-stats` (server 1.0.118+: LINE stages, albums, traffic; 1.0.126+: upload quota and refusals by reason) |

The `timehut` source also runs on this Mac. 時光相簿 keeps its accounts in its server's own files, so the server answers
the counts itself at `GET /api/internal/account-stats` (backend 1.0.114+), only to `Authorization: Bearer <key>`. The
key is the Railway variable `TIMEHUT_STATS_KEY` on the Timehut service and, on this Mac, the file
`~/.config/aihankapps-hub/timehut-stats-key` (mode 600; the collector refuses a file others can read). It is never in
git, never printed and never sent to the EClaw server; only the four counts are imported.

## Running it on a schedule

Nothing here schedules it. On Hank's Mac a LaunchAgent runs the whole collector daily and the `railway` source hourly
(see the hub memory notes). The hub warns when a source has not been imported for 36 hours. Runs need the operator's
Railway login on the machine that runs them.

## Tests

`backend/tests/jest/aihankapps-hub-store.test.js` runs each back-end script against a stand-in database and checks
that every question is a read-only `SELECT` and that only counts come back.

`stray-map-daily` (2026-12-11) returns one schema-validated `smDaily` fact in its own source, so a failure never
touches `smMapStats`. It runs in one `REPEATABLE READ READ ONLY` transaction; the row IDs it uses to join near pairs into
groups stay in the container, and no text, device ID, coordinate or photo URL is selected into the result. The admin
report key leaves no mark in the database, so heavy posting leaves out devices whose terms acceptance names the agent
intake script (`stray-map-agent…`).

中樞管理回報總整理 (2026-12-14; it began on 2026-12-11 as 浪浪地圖每日回報): after the daily full run (`--commit`, no
`--only`) collect.js mails one plain-text summary once per Taipei day through this Mac's Mail.app (`--mail` forces it,
`--no-mail` stops it). It lists the alerts the hub marks as needing Hank, with what each asks; the count of every active
hub alert by severity, triage state and app, and the other critical and warning ones; how this run's sources went; and
the `stray-map-daily` numbers. The alerts come from `backend/scripts/aihankapps-hub-alerts.js`, read-only, run inside
the EClaw container like `triage.js`. A mail that could not read the alerts or the Stray Map numbers is followed by a
complete one when a later run that day reads them. The recipient is read from
`~/.config/aihankapps-hub/hub-report-mail-to` on the Mac, or the older `stray-map-mail-to` when that is missing (never
in this repository); with neither file nothing is sent. Tests: `backend/tests/jest/aihankapps-hub-stray-map-daily.test.js`.

`stray-map` returns one schema-validated `smMapStats` snapshot, not game/account series. Its own test is
`backend/tests/jest/aihankapps-hub-stray-map.test.js`. It reads no personal/location/source content, invents no App
device ID, never POSTs to the live map and does not implement the proposed external intake API. Default daily runs
include it; the existing hourly LaunchAgent is unchanged. See `backend/AIHANKAPPS_HUB.md` for scope, freshness and
missing native/external/QA/region classification, and `docs/stray-map-external-intake.md` for the blocked API draft.

## Agent 動態（`agents`，2026-12-13）

中樞的「Agent 動態」頁畫的是總指揮、Dot、各個 Muse、上架平台和工具現在的狀態。`agents.js` 只讀這台 Mac 上已經有的狀態：Agent 工作總站的狀態檔和日誌、上架核對的結果、qa-playbook 的飛輪名單與各平台 state 分支、Dot 的 PR。快照裡只有標籤、狀態和數字，對話內容、帳號名稱、商品標題一律不放。

**被動式智慧更新**（Hank：「中樞都要走被動式智慧更新 不要手動去部署浪費token」）：中樞不輪詢、頁面不另外讀取，也不經過模型。
- 每分鐘一次 `node agents.js --check`：只讀本機檔案和已經抓下來的 git 資料，不連網路。畫面上會看到的狀態（誰在工作、誰卡住、誰在等批准、手上的派工、最新動態、用量每 5% 一格、額外符元每跨過 1 億或每用掉 5% 一格、上架件數）有變，才印出 `CHANGED`，接著跑一次 `--only agents`（抓 GitHub、匯入、鏡像）。兩次之間至少隔 5 分鐘（頁面本來就每 5 分鐘重讀，送得更勤也不會更早看到），一陣忙碌只會送一次。
- 只有計數、速率、復活進度、分頁重新連線變了，不另外送，跟著下一次狀態變化或整點那次一起送（每小時最多一次）；完全沒變就不送。
- 在 Hank 的 Mac 上：`tw.aihankapps.hub-agents-watch` 這個 LaunchAgent 每分鐘執行一次 `aihankapps-hub-collect --if-agents-changed`。這個模式用整點那次留下的收集程式，不另外下載；main 合併後的新版在下一次整點收集時換上。
- **額外符元（2026-12-14，Hank：「把額外剩餘用量資訊也標在中樞Agent 動態裡面」）**：每個 Muse 節點的 `usage` 在每週剩餘 `leftPct` 之外，有額外符元時多帶 `extraLeft`（剩幾個符元，取整數；`null`＝設定頁說有、但讀不到剩多少）、`extraUsedPct`（額外符元已用 %）、`extraNoExpiry`（不會過期才有，值是 `true`）；沒有額外符元的 Muse 不帶這幾個欄位。來源是工作總站的 `usage.json`（每個 Muse 的 `hist` 最後一筆，只有它記得會不會過期）和 `state.json` 的 `usage`，額外符元取兩者裡較新的那筆。頁面在 Muse 名稱下方標「＋42億」（每週剩 3% 以下、接著用額外符元時是實心標籤，用完是紅字「額外用完」），詳情多一條「額外符元剩餘」。鏡像分支的 Muse 節點帶同樣的欄位。
- **每個 Muse 都在圖上（2026-12-15：「Agent 動態沒有 11 以上的 muse，把類似問題都一併修復」）**：節點不只來自工作總站當下讀得到的分頁。總站 `onboarding.json` 裡的 Muse（cpm 入職中，入職完成前總站不碰它的分頁）畫成「讀不到」，職責寫「入職中（MM/DD HH:mm 開始）」，動態多一則「開始入職」，總站到它的代按線不畫；`profiles.json` 有、但總站現在沒有它分頁的 Muse 畫成「離線」，職責寫「分頁沒開」。總站剛啟動未滿 2 分鐘、或狀態檔超過 10 分鐘沒更新時不下「分頁沒開」這個判斷；有還認不出是誰的分頁（還在載入或停在登入頁）時寫「分頁沒開，或還在載入、停在登入頁」。這兩個檔只讀 `muse-N` 這個名稱和入職開始時間，設定檔資料夾名、瀏覽器分頁代號不離開這台 Mac。入職開始、入職結束、分頁關掉都算狀態變動，照上面的節奏幾分鐘內送出。頁面的用量表也是每個 Muse 一列，還沒讀到用量的寫「還沒讀到用量」。
- **快照上限（2026-12-23 改成跟著 agent 數量增加）**：Hank「Agent 動態 為何沒有同步最新的代理數量 必須走長期方案的修復方式」。原本一份快照固定最多 40 個節點、80 條連線、48 KB，而且 Muse 算在裡面；12/22 14:35 起 Muse 超過 30 個，收集端每輪都得拿掉幾個 Muse（12/23 40 個裡少 8 個），地圖、總覽人數、總電量都少算，只有收集紀錄寫一行「超過中樞快照上限」。現在上限由 `backend/aihankapps-hub-agents.js` 的 `limitsFor(agent 數)` 算：不是 agent 的節點（總指揮、平台、工具）維持最多 40 個、80 條連線、48 KB 的固定額度，每個 agent（每個 Muse 和 Dot）另外帶 4 條連線、1.5 KB（實際一個 Muse 約 0.6 KB、2 條連線）；事件最多 40 則。收集端直接讀同一個 `limitsFor`（Mac 的收集程式本來就跟著下載這個檔），兩邊不會不一致，以後加 Muse 不用改任何上限。公開版（`backend/aihankapps-public-agents.js`）也一樣：讀進來的上限是中樞能存的最大值（`LARGEST`），回答的上限每個 agent 多 1 個節點、4 條連線、512 bytes。Muse 名稱認 `muse-1`～`muse-9999`（原本只到兩位數，`muse-100` 會被當成不是 Muse）。超過時收集端先裁再送（`fitSnapshot`）：連線太多先拿掉這小時沒按過的代按連線、再拿其他代按與核對連線；大小超過時依序拿掉沒按過的代按連線、較舊的事件（留頁面一次列出的 12 則）、Muse 的細項、其他節點的細項、剩下的事件；這幾種都不會拿掉 Muse（每個 agent 帶來的空間比它用的多，拿掉只會更擠）。只有 agent 數超過中樞一份快照能收的上限 `MAX_AGENTS`（500）才拿掉 Muse（讀不到的、用量用完的、待命的先走，有平台或派工的最後），這時快照帶 `left.agents`（拿掉幾個），中樞發「Agent 動態少畫了 N 個 Muse」警示（`agents-left`，警示排程會寫 `human` 請人提高 `MAX_AGENTS`），總指揮節點多一列「快照放不下，沒送上來的」，收集紀錄也寫一行。
- 派工紀錄：總指揮透過總站送給 Muse、前 120 字裡寫著「【派工 #N】」或「派工 #N」的訊息，記成「派工」動態，Muse 節點也會顯示手上的派工。「PR #11」「Slack #13 串」「請照 #24」這類只有 # 的編號不算（12/14 起）。Muse 在主對話回覆說卡住，或回覆收到／完成總指揮派給它的那個 #N，記成「回報」動態。回覆卡住、總指揮還沒回的 Muse 顯示「卡住」（最多 6 小時）。從文字裡只取編號和固定清單裡的字，文字本身不收。
- **待處理清單 `pending`（2026-12-14，只進鏡像）**：雲端 Duet 要直接從 GitHub 讀到等總指揮處理的事，金鑰不離開這台 Mac。鏡像分支 `agents/hub-snapshot` 的 `hub-snapshot.json` 多一個頂層 `pending`，最多 30 筆、新的在前（超過就丟最舊的），每筆只有 `at`（毫秒）、`node`（muse-N／dot）、`kind`、`dispatch`（派工編號，沒有就省略）、`text`、`pr`（只有 merge-request 才有）。
  - `kind`：`question`（Muse 或 Dot 問總指揮要不要、請決定／指示）、`approval`（批准卡在畫面上等了 2 分鐘以上沒被按，或 Dot 有確認卡）、`merge-request`（【請求 merge】，附 PR 網址）、`stuck`（【卡住】或說卡住、被擋；「如果被擋會停下來」「無卡住」這類條件句和否定句不算）、`handover`（【交接】）、`done`（【完成】，或說完成總指揮派給它的那個 #N）。
  - 工作總站自己判斷的等待（狀態檔每個分頁的 `waits`，12/14 起）：`permission`（最新一則在等總指揮放行／允許／核准，或說被檢查擋下、【卡住】）、`card`（批准卡超過 2 分鐘沒按）、`allow-stuck`（按了允許後卡灰 3 分鐘）記成 `approval`，算進「待核准」；`silent`（派工 #N 送出 15 分鐘沒有回報也沒有新推送）記成 `stuck`。同一個 Muse、同一種、同樣開頭只算一件（同一個 Muse 開兩個分頁時取較早的時間），`at` 是總站第一次看到的時間，總站不再列出就移掉；總指揮之後送給那個 Muse 別的訊息不會讓它消失。等待已經涵蓋的那則 Muse 訊息不再另外列一件（merge-request 例外：留它自己那件、附 PR，取代那件等待）。總站有 `waits` 時，批准卡只看 `waits`，不另外從畫面上的卡片算。
  - `text` 是訊息的第一行，最多 120 字；金鑰、token、手機號碼、Email、帳號名稱、@帳號、網址的參數都先遮掉。不放對話全文。
  - 什麼時候移掉：Muse 的訊息在畫面上後面出現我方的訊息，或總指揮之後透過總站送給那個 Muse 任何訊息；批准卡從畫面上消失；Dot 的話在我方下一則訊息之後；merge-request 的 PR 已合併或關閉（完整收集時用 `gh pr view` 查，每次最多 10 個）；不論哪種，兩天沒處理也移掉。
  - pending 一有變化就算狀態變動，照上面的節奏（最快每 5 分鐘）送出。中樞那份快照不收這些文字，只在每個 Muse 和 Dot 節點多一列「待核准」：批准卡加 merge-request 的件數。
- 工作檔在 `~/.local/share/aihankapps-hub-collector/agents/`：`agents-state.json`（上次看到與送出的指紋）、`reports.json`（Muse 回覆第一次被看到的時間，只存雜湊）、`pending.json`（待處理清單的帳本：第一次看到的時間與遮罩過的第一行，最多 100 筆）、`dot-prs.json`、`claude-reading.json`（離線檢查要用的上一份）。

## 上架警示板（`attention`，2026-11-12）

Wishlist 的上架排程在這台 Mac 上維護一份「自己解不了的問題」清單，它們的工具把摘要寫到 `~/.local/share/aihankapps-hub/attention-summary.json`。`--only attention` 只把這份摘要送進中樞：需要人處理的每一項在警示頁變成一則嚴重警示（需要人為介入），排程還在自己處理的不顯示。摘要檔不存在時這個來源回報讀取失敗，其他來源不受影響。

要看中樞目前有哪些警示（給排程自動處理用），在 EClaw 容器裡跑 `node backend/scripts/aihankapps-hub-alerts.js --brief`（經 `railway ssh`，唯讀）。

## Claude 用量（`--only claude-usage`，2026-11-13）

中樞右上角的電池是 Claude 訂閱方案的每週用量還剩多少。這個來源在這台 Mac 上執行 `claude -p "/usage" --output-format json`：那是 CLI 的本機指令，不呼叫模型（回答裡 `num_turns` 是 0、token 是 0；只要不是，這次讀數就不採用），所以不耗 token。只匯入百分比與重置時間。每小時那個 LaunchAgent 的 `--only` 清單要包含 `claude-usage`；找不到 `claude` 時可用環境變數 `CLAUDE_BIN` 指定路徑。

## 警示處理排程（`triage.js`，2026-11-13）

Hank：「確保排程可以自主處理判斷所有的警示問題 如果需要人為介入就讓排程發一個警示把詳情打上去 讓我看到需要我怎麼幫忙」。

- `triage.js`：排程唯一能用的工具（`pending`、`show`、`note`、`raise`、`resolve`、`notes`、`acks`、`kick`、`pull`、`decide`、`card`、`sync`），每個子命令都經由 `railway ssh` 呼叫 EClaw 容器裡的 `backend/scripts/aihankapps-hub-alerts.js`／`aihankapps-hub-note.js`／`aihankapps-hub-import.js`。`pull` 用中樞金鑰檔（同 `timehut` 來源）讀拾光的 `GET /api/internal/feedback`（後端 1.0.119 起），App 與 LINE 的回報各自匯入。
- 確認與對策（2026-11-13）：Hank 在中樞按「確認」、在旁邊寫的對策，排程都讀得到。每則待處理警示帶 `ack`（有沒有確認、對策文字）；還沒回覆的對策以 `reason: "plan"` 排在 `pending` 最前面，警示已解除的也一樣；`acks` 列出近期全部。排程寫了 note 之後才算回覆過。
- `TRIAGE.md`：排程的判斷規則（每一類警示怎麼判斷、怎麼寫 note／ask）。要調整排程的行為就改這份，合併到 main 後下一輪自動生效。
- `triage-runner.zsh`：裝成 `~/.local/bin/aihankapps-hub-triage`，由 `~/Library/LaunchAgents/tw.aihankapps.hub-triage.plist` 每 15 分鐘執行一次。沒有待處理的警示就不叫模型（不耗 token）。日誌在 `~/Library/Logs/aihankapps-hub-triage/`。
- **CLI 登入失效時**（2026-11-22）：模型那一步若回「Failed to authenticate／OAuth session expired」，這不算「排程卡住」。腳本會把待判斷的清單交接出去（`~/.local/share/aihankapps-hub-triage/handoff.json`：`reason`、`since`、`at`、`pending`、`fp`），由在桌面 App 內執行、使用 App 自己登入的排程照同一份 `TRIAGE.md` 與 `triage.js` 代為判斷；失效超過一天才發一則 `human-claude-cli-login`，只請擁有者做一件事：在終端機執行 `claude`、輸入 `/login`。下一次模型跑成功就自動收回交接與那一則警示。
- **Claude 用量讀數的備援**：`collect.js` 的 `claude-usage` 來源在 CLI 沒有方案資訊時，改讀 App 工作階段留下的 `~/.local/share/aihankapps-hub/claude-usage-reading.json`（`{ v: 1, at, windows: [{ id, label, usedPct, resetsAt }] }`，三小時內有效，只有百分比與重置時間）；同資料夾的 `claude-usage-state.json` 記 CLI 這次讀得到（`ok`）或讀不到（`no_plan`／`not_found`／`failed`）與起始時間。
- **規則判＋開卡＋同步（2026-12-15 第一階段）**：每輪先 `sync`（看板卡狀態寫回警示 note，只在有開著的警示卡時讀看板）、再 `decide`（TRIAGE.md 能機械判斷的規則寫成程式直接判，不叫模型；沒變的 human 重看照原內容重寫刷新時間）、再 `card`（只有 EClaw、詐騙帝國、作品集內測的問題回饋判成 APP 錯誤或功能建議才開看板卡；拾光與帳號／付款／個資／刪資料硬擋不開卡；去重鍵＝通知 ID 去掉 @時間與 .原因碼，同時最多 2 張、每天最多 4 張；卡片只放遮罩後前 300 字節錄；用鑰匙圈 `tw.aihankapps.hub.console` 的 console 通行碼建卡，看板回 `TASK_SECRET` 就不開卡走原路），剩下規則判不了、要 Mac 的才叫 Sonnet。緊急關閉有兩個開關（都在 `~/.local/share/aihankapps-hub-triage/state/`）：`cards-off`＝不開卡、不同步（decide 照跑）；`decide-off`＝規則不判，全部交給模型（sync、card 照跑）。decide 判錯時放 `decide-off` 就能立刻停，不用改 main。開卡紀錄快取在同資料夾 `cards.json`。警示卡不自動結案，由總指揮驗收；結論格式【警示結果】寫在卡片證據欄，`sync` 讀回。
- 停用：`launchctl bootout gui/$(id -u)/tw.aihankapps.hub-triage`。立刻跑一次：`launchctl kickstart gui/$(id -u)/tw.aihankapps.hub-triage`。



## 拾光逐項GIF評論追蹤（2026-11-22）

`qa.js` uploads the ten original GIFs privately, publishes a verified review snapshot, reads paginated comments and appends processing results over the existing Railway operator channel. See `backend/AIHANKAPPS_HUB_QA.md`. The Codex hourly heartbeat `gif-e2e` handles this E2E review workflow; the existing general 15-minute alert triage is unchanged.

`qa.js updates CHECKPOINT.json` reads direct review-alert responses/state (including cleared alerts), then item comments. It deduplicates observed responses and resumes interrupted processing without advancing handled cursors; direct alerts are Hank’s primary response channel. See the QA contract for `reviewState=archived` and the next-stage view.
