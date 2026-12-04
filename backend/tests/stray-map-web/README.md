# 浪浪地圖網頁：照片卡階段與原生功能缺口

本功能是 EClaw 工程的隔離候選，預計 `/AiHankApps/stray-map/`；尚未部署。資料源為 Stray Map 匿名公開 `/external-intake/v1/photo-cards`，圖片由同一正式 API 的 `/photo-media/:id` 直接載入。它不是原生 `/v1/animals`，也不是 App 驗收結果。頁面只用 GET；不使用匿名裝置身分，也不提供寫入。

## 啟動與驗證

在 Mac 執行（需要現有 Express；無須安裝依賴）：

```sh
cd /Volumes/ProjectsData/Project/EClaw-stray-map-web-20261204
NODE_PATH=/Volumes/AiHankAppsData/EClaw-ai-hank-apps-route/backend/node_modules STRAY_WEB_PORT=43127 node backend/tests/stray-map-web/serve-local.cjs --live
```

Mac 網址 `http://127.0.0.1:43127/AiHankApps/stray-map/`，Android Emulator Chrome 可使用 `http://10.0.2.2:43127/AiHankApps/stray-map/`。`--live` 唯讀正式公開 API；移除它改用空白合成資料。不要將測試照片、假案件或認證資訊送往正式站。畫面篩選依公開編號、來源公開編號、種類、國別／概略區域、來源與文字；不讀取或顯示私人來源鍵。照片資料可能撤回，抽查前需重新讀取。

```sh
NODE_PATH=/Volumes/AiHankAppsData/EClaw-ai-hank-apps-route/backend/node_modules node --test backend/tests/stray-map-web/bridge.test.cjs
```

`browser.cjs` 用 Playwright 與合成資料；`live-browser.cjs` 用真實公開 GET，均依 simulator-manager 的 GUI 租約執行。兩者需同一既有 NODE_PATH、Google Chrome 和本機 loopback；live 測試不輸出真實案例內容或保存圖片。`browser.cjs` 的第一個參數是絕對證據目錄。測試使用 305 筆合成案例，覆蓋多頁去重、載入更多、搜尋以及分頁失敗。頁面每 60 秒重新讀取；超過 300 筆時明示僅搜尋已載入資料，用「載入更多」逐批繼續，直到資料末頁。來源沒有提供跨頁原子快照，不把數量視為即時完整總數。

## 來源連結修正與驗證

正式公開 API 當時的 13 頁共 124 張卡：`source.url` 有 `data.gov.tw` 73、`missionmuseaux.fr` 11、`www.nokillnetwork.org` 13；認領連結有 `kingcounty.gov` 25、`www.pet.gov.tw` 73、`www3.montgomerycountymd.gov` 2。這些是查詢當時的快照，非永久總數。候選卡片只允許 `data.gov.tw/dataset/85903` 與候選契約支持的 `data.montgomerycountymd.gov/resource/e54u-qx42/` 單案 row 路徑，且均須 HTTPS、無 query／fragment／憑證；後者當時未出現在公開 source。保留既有精準 host 白名單，不允許任意網址。

模擬瀏覽器以四種合法來源、六種相似惡意／錯誤路徑及認領、署名、授權連結檢查渲染；沒有點擊或請求這些合成連結。另以真實匿名公開 GET 和本機瀏覽器驗證，當時 124 張卡中 73 個 `data.gov.tw/dataset/85903` 連結已渲染，照片獨立透過正式 `photo-media` 載入。這些是本機網頁觀察，不是正式站或原生 App 驗收。

## 主代理的本機手機網頁抽查（2026-12-04）

Hank 要求後，由本 session 的主代理 Codex 在受管 Android 36 模擬器的 Chrome 開啟本機 `--live` 預覽，回報看到 124 張公開卡片；固定隨機抽出的五筆均找到，照片 `img.decode()` 皆成功（5/5）。五種查找方式分別是照片卡公開編號、國別區域＋種類、來源＋區域＋種類、法文標題＋區域、區域關鍵字＋種類。

五張私人截圖位於 `/var/folders/x8/0q73tp3x30gcvf45fvkll5nw0000gn/T/stray-moa-candidate-a7meyn60/sample-web-mobile-{1..5}.private.png`；交接時已確認五個檔案存在，未將內容複製至 Git，亦未由此工作樹獨立重做五筆抽查。持久驗收證據索引為 `/Volumes/ProjectsData/portfolio-private-staging/20261126-stray-map-isolated-rebuild/web-mobile-validation-20261204/EVIDENCE_INDEX.private.json`；原始截圖路徑為系統暫存目錄，後續可用性需再確認。這是主代理的**本機網頁驗收**，不是正式站驗收，也不證明原生 App 讀取或顯示照片卡。抽查後公開卡片仍可能撤回或到期。這五筆抽自當時 124 張公開卡，不能稱為某個新增 50 筆回執批次的抽樣。

## 主代理按收件批次的本機抽查（2026-12-04）

主代理 Codex 回報：OIDC stats run `47308557877` 當時讀得 124 收件、124 visible、0 撤回。公開卡片依 `submitted_at DESC` 排列；按實際收件順序分成 `[1,50]` 與 `[51,100]` 兩批，各用 `SystemRandom` 無放回抽五筆。主代理在 simulator-manager 受管 Android 36 模擬器 Chrome 的 local preview，兩批各 5/5 找到且照片解碼成功。這是主代理執行的本機網頁驗收，不是 Hank 或此子代理重做，也不是正式站或原生 App 驗收；來源與撤回狀態會隨時間改變。

主代理保留的私人證據為 `/Volumes/ProjectsData/portfolio-private-staging/20261126-stray-map-isolated-rebuild/web-mobile-validation-20261204/RESULT-batch-1-50.private.json` 與 `/Volumes/ProjectsData/portfolio-private-staging/20261126-stray-map-isolated-rebuild/web-mobile-validation-20261204/RESULT-batch-51-100.private.json`。此工作樹已確認兩檔存在，未複製私人內容或獨立重做十筆抽查。

## 每批 50 筆的後續抽查

1. 使用已有合法讀取方式取得「同一批」的 50 筆實際正式照片回執，保存來源與批次證據。建立私人目錄（權限 `0700`）及 `0600` 的 JSON 輸入：`{"batchLabel":"批次識別","receiptIds":["photo_<32位小寫十六進位>", ...]}`；必須是 50 個互不相同的公開回執 ID。不要把案件個資、照片或憑證放入 Git。
2. 在本工作樹執行 `node backend/tests/stray-map-web/select-batch.cjs /絕對私人路徑/batch.json /絕對私人路徑/selection.json`。程式使用系統加密隨機數無放回抽五筆，記錄完整批次、抽樣時刻與所選 ID；輸出限新檔且為 `0600`，再次執行不會覆蓋。日後讀取原 `selection.json` 重現同一名單，不重新抽選。腳本不驗證批次來源、案件可見性或畫面。
3. 抽查前以既有合法唯讀方式逐筆重新確認仍公開且未撤回／過期。若不再可見、上游中斷或結果未確認，逐筆記錄實際狀態及時間，保留原名單，不悄悄替換或假稱成功。
4. 經 simulator-manager 啟用及 guidance 後，借用受管 Android 模擬器並在 Chrome 實際開啟待驗網頁；用不同查法（公開編號、區域＋種類、來源、標題、區域關鍵字等）逐筆定位，每筆核對案例一致且圖片在瀏覽器完成解碼，保存五張私人畫面截圖及結果／時間。上游 API HTTP 200 不等於畫面驗收；無法顯示的案件如實記錄。結果明示本機或正式網址、瀏覽器／裝置及版本，不能當成原生 App 驗收。
5. 保存批次來源、原始抽選名單、每筆可見性和頁面結果、截圖及證據索引；資料仍須依現行隱私及 QA 保存規則處理。`node --test backend/tests/stray-map-web/select-batch.test.cjs` 只測腳本的合成 50 筆，不能代替正式批次與實際畫面抽查。

## 合成縮圖地圖試件（非正式網站）

`map-specimen/` 僅在測試資料夾中；未接入 `/AiHankApps/stray-map/`、原生 API 或正式資料。它以本地自製示意圖作為縮圖，地圖是可拖曳的經緯度格線，沒有地形、道路、行政界線、真實動物照片或第三方圖磚。這是合成操作試件，不能說成具備正式街道地圖或已達 App 功能一致。

使用本機合成資料預覽（原有 43127 公開卡片預覽不受影響）：

```sh
cd /Volumes/ProjectsData/Project/EClaw-stray-map-web-20261204
NODE_PATH=/Volumes/AiHankAppsData/EClaw-ai-hank-apps-route/backend/node_modules STRAY_MAP_SPECIMEN_PORT=43129 node backend/tests/stray-map-web/serve-map.cjs
```

Mac 可開 `http://127.0.0.1:43129/`，Android Emulator Chrome 可開 `http://10.0.2.2:43129/`。`map-browser.cjs /絕對證據目錄` 必須在 simulator-manager GUI 租約下、以相同 NODE_PATH 執行；此頁只載入本機合成檔案，不對外發出請求。測試涵蓋桌面與 390px 手機視窗、圖片解碼、重疊縮圖群組及展開、縮放、鍵盤與指標平移、觸控平移、撤回、空狀態，以及拒絕未核准照片、待審、敏感、缺座標、超界與過期的合成紀錄。瀏覽器手機視窗／觸控模擬不等於 Android 實機或原生 App 驗收。

試件的 `sourceVerified`、`allowExactPosition` 等只是合成測試旗標，不是可相信的正式安全判斷。正式整合前必須有後端提供經授權、審核且允許公開的精確座標及照片，服務端強制敏感位置、撤回及照片權利規則；不得以客戶端旗標替代。現有外部照片卡座標為 `null`，不畫釘。已捕獲的原生讀取需要 `x-device-id` 並 upsert 裝置，無適用、已驗證的獨立 Web 讀取契約；不能為讀取共用或冒用 App 身分。

本工作樹未發現可直接沿用的地圖函式庫與底圖。實際底圖仍需發布窗口確認供應商的授權歸屬、Referer、快取、隱私、CSP、服務容量與條款；不能把本格線當街道地圖。本 session 主代理已查閱 [OSM 官方圖磚使用規則](https://operations.osmfoundation.org/policies/tiles/) 作為候選參考；本試件沒有接入 OSM，尚未驗證實際部署是否符合該規則，也未以 headless 測試抓取圖磚。

## 限流與 10,000 筆阻礙

EClaw 的既有 `/api` 全域 limiter 在橋接路由之前，為每 IP 每 60 秒最多 100 次；不修改或繞過此限制。照片 API 每頁最多 10 筆，目前頁面初次載 30 頁、每按一次再增加 10 頁，之後每 60 秒從第一頁重新讀取已載入範圍；回到前景或恢復網路也會觸發讀取。單次讀超過 100 頁即可能超過同 IP 配額，其他 `/api` 請求與重疊輪次也會共用配額。10,000 筆按目前每頁 10 筆需約 1,000 次請求，現有實作不符合該規模目標。

`serve-local.cjs` 並未掛正式 globalApiLimiter；先前 124 筆本機與 305 筆合成驗收不能證明正式限流或 10,000 筆容量。來源分頁非原子快照，來源變動時不能宣稱無漏項或即時完整。外部後端擴容由另一代理負責；此處等待正式、經審核的讀取契約，且不能以延長快取來掩蓋撤回或過期。整合前應在有實際 limiter 的隔離環境驗證 1,001／10,000 筆、多讀者與共用 IP、分頁去重、上游失敗，以及撤回後卡片與圖片不再公開；不得因測試放寬既有限流。

## 待審核的擴容契約接線試件

另一代理的未部署候選 `dded55cf15c9b1dbe9ea6d7c8cc054e14c78b382` 在同一 `/external-intake/v1/photo-cards` 支援 `limit=1..200` 及 `country`、`region`、`kind`、`type`；不帶參數保留每頁 10 筆。本工作樹以 `candidate-adapter.cjs`／`candidate-adapter.test.cjs` 做純 mock 隔離試件，沒有改動照片卡正式橋接、現場巡查、後端或正式資料，也沒有部署。執行 `node --test backend/tests/stray-map-web/candidate-adapter.test.cjs`。

- 預設旗標關閉：只送原本 `cursor`，以舊版每頁最多 10 筆讀取；回傳明示 server filter 未生效，不能將只載入的資料標成完整篩選結果。開關關閉即可回到原契約。
- 僅在獨立可靠證據確認正式部署的不可變版本確實是已審核候選，並通過正式整合的隔離契約測試後，才可在服務端明確啟用候選設定。試件中傳入的版本字串只是 mock 設定，不是正式部署證據；未知版本不發請求。
- 針對每筆回應核對篩選條件，若回傳不相符資料即拒絕，不當成已過濾結果。即使結果剛好都符合，也無法只憑那一頁證明服務端沒有忽略參數；啟用前需以多於 10 筆、包含不符合條件的受控資料與可信部署版本共同驗證 `limit`／所有篩選及翻頁。
- mock 429／500 原樣產生錯誤、每次只呼叫一次，沒有自動回退重送，也不回傳假空集合。現有正式頁面未連接此試件；候選版的 UI 錯誤狀態和帶真實全域 limiter 的 1,001／10,000 筆回歸仍待整合驗收。此試件不接受坐標、不繪製圖釘，也不代表外部後端已上線。

### 候選回應大小仍是接線阻礙

現有正式橋接保留 256 KiB 上限與最多 10 筆的舊版行為；不能直接轉送 `limit=200`。從候選同版輸入驗證器可核對 title 最多 120、description 最多 1,000 Unicode code points，公開來源 URL 及照片署名 URL 各有 1,024 字元界限。單靠目前平均卡片大小推導 1 MiB 不成立：本次用驗證器接受的合成最大長度標題與描述，經既有 `publicCard` 投影複製 200 張，JSON 為 **1,066,244 bytes**，已超過 1 MiB。這是重複合成投影的下限反例，並非 200 筆獨立正式案件，也不證明完整照片受理、既有資料庫每筆狀態或全資料最大值。

候選公開投影還包含來源名稱、案例 URL、照片署名 URL、條款、時間與固定欄位；現階段尚未證明歷史已存資料皆受當前驗證約束，也未建立逐欄 JSON 編碼及 200 筆封套的可執行上界。因此不改動 256 KiB 正式橋接、不啟用 200 筆，不聲稱 1 MiB 或任一新上限能容納所有合法資料。原 bridge 的合成測試確認過大回應 fail-closed 為錯誤而非假空；最大合法 200 筆成功測試仍待後端契約及歷史資料不變式可證明後，由整合窗口以推導出的有限大小在隔離環境執行。候選 prototype 的 JSON mock 亦未實作串流大小上界。

## 功能與差異

| 範圍 | 狀態 |
| --- | --- |
| 外部公開照片卡、已准公開的圖片與署名 | 已實作，實際狀態以 API 為準。手機與桌面瀏覽器分開測試；不是原生 App 實測。 |
| 外部概略區域、種類、關鍵字、公開編號查找 | 已實作；沒有座標、不產生地圖釘。來源每頁上限十筆，資料多於 300 筆需繼續載入。 |
| 既有原生地圖／群組與原生通報列表 | 未接通；外部卡片不能作替代。依已捕獲的歷史後端來源，`GET /v1/animals` 需要地圖邊界和 `x-device-id`，preHandler 對該識別 upsert devices；無身分的實際請求未獲得可用資料。不能以共用或虛構 App 裝置身分取資料。需後端提供經授權、具備適當審核與位置安全規則的 Web 讀取契約；仍需核對現行正式版與實際 App。 |
| 原生搜尋、狀態／時間等篩選、詳情與多圖 | 尚未接通；照片卡的篩選只涵蓋外部資料。原生搜尋亦依既有 viewer 身分與可見性規則。 |
| 匿名建立、50m 去重、續報 | 尚未提供；需正式 Web 身分與條款、限流、重複處理、位置與照片安全，不能冒用 App 裝置或通報 API。 |
| 留言、投票、關注／推播、檢舉、封鎖、刪除 | 尚未提供；需設計使用者自己的獨立 Web 身分及相應權限、持久性和裝置權限；不得共用身分。 |
| 語言、無障礙與真實 App 比對 | 網頁目前繁中、保留來源文字語言；尚未完成 App 八語或正式 APK 畫面逐項比對。歷史指南 upstream unavailable/fresh-sync=false，僅是線索。 |

### 後續原生接入所需邊界

在正式後端及 App 契約可驗證後，先確認原生資料的合法公開讀取、個人封鎖與敏感位置政策；提供不建立或冒用 App device 的獨立 Web 讀取介面，以實際、獲准的原生座標呈現。Web 寫入另外設計獨立身分、權利與條款、有效的匿名濫用防護、審核、回執及刪除控制。以上是待決需求，不代表現有端點或授權已存在。先做隔離資料、權限與瀏覽器測試，再由單一發布窗口審核。

## 整合與發布

候選只改 EClaw 的唯讀轉接、網站資產及測試；沒有修改 Stray Map 通報後端。轉接掛在 `/api/aihankapps/stray-map/cards`，走既有 `/api` limiter；固定 HTTPS 上游，驗證 cursor、禁止轉址、不轉送 cookie／Authorization、限制回應大小並在失敗時回 503。正式工作需從主線整合此 commit，檢查實際 main 差異、PR/CI、網站靜態資產與部署的 API 一併上線；不可覆寫 `/Volumes/AiHankAppsData/EClaw-ai-hank-apps-route` 的其他 session 修改。若 Sites 鏡像也要提供，須由既有窗口另驗同域 API 橋接及資產同步。每次更新發布前由發布窗口依規定檢查實際發布頁面的 favicon 和既有網站圖示，包括瀏覽器可能自動要求的根 `/favicon.ico`，逐尺寸目視核對 H 浮水印及其適用性，留存本版紀錄。頁面缺少 `link rel=icon` 或當時正式根 `/favicon.ico` 回 404 均不能作為不適用的證據；此檢查目前待發布窗口完成。正式部署已獲 Hank 指示，由主代理的單一合併／發布窗口依 PR/CI 與實際產物 H 檢查處理；本候選尚未部署。
