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

## 主代理的本機手機網頁抽查（2026-12-04）

Hank 要求後，由本 session 的主代理 Codex 在受管 Android 36 模擬器的 Chrome 開啟本機 `--live` 預覽，回報看到 124 張公開卡片；固定隨機抽出的五筆均找到，照片 `img.decode()` 皆成功（5/5）。五種查找方式分別是照片卡公開編號、國別區域＋種類、來源＋區域＋種類、法文標題＋區域、區域關鍵字＋種類。

五張私人截圖位於 `/var/folders/x8/0q73tp3x30gcvf45fvkll5nw0000gn/T/stray-moa-candidate-a7meyn60/sample-web-mobile-{1..5}.private.png`；交接時已確認五個檔案存在，未將內容複製至 Git，亦未由此工作樹獨立重做五筆抽查。持久驗收證據索引為 `/Volumes/ProjectsData/portfolio-private-staging/20261126-stray-map-isolated-rebuild/web-mobile-validation-20261204/EVIDENCE_INDEX.private.json`；原始截圖路徑為系統暫存目錄，後續可用性需再確認。這是主代理的**本機網頁驗收**，不是正式站驗收，也不證明原生 App 讀取或顯示照片卡。抽查後公開卡片仍可能撤回或到期。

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

候選只改 EClaw 的唯讀轉接、網站資產及測試；沒有修改 Stray Map 通報後端。轉接掛在 `/api/aihankapps/stray-map/cards`，走既有 `/api` limiter；固定 HTTPS 上游，驗證 cursor、禁止轉址、不轉送 cookie／Authorization、限制回應大小並在失敗時回 503。正式工作需從主線整合此 commit，檢查實際 main 差異、PR/CI、網站靜態資產與部署的 API 一併上線；不可覆寫 `/Volumes/AiHankAppsData/EClaw-ai-hank-apps-route` 的其他 session 修改。若 Sites 鏡像也要提供，須由既有窗口另驗同域 API 橋接及資產同步。每次更新發布前由發布窗口依規定檢查實際發布頁面的 favicon 和既有網站圖示，包括瀏覽器可能自動要求的根 `/favicon.ico`，逐尺寸目視核對 H 浮水印及其適用性，留存本版紀錄。頁面缺少 `link rel=icon` 或當時正式根 `/favicon.ico` 回 404 均不能作為不適用的證據；此檢查目前待發布窗口完成。此候選本身不授權任何部署。
