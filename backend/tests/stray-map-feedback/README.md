# 浪浪地圖設定／中樞回饋：隔離候選及整合交接

本變更以 `d7e371dd1bb2192c64986b269a6b7cf6deefd0a8` 為基底，沒有修改共同工作樹、浪浪地圖網頁工作樹的 `backend/index.js` 或 `backend/public/AiHankApps/stray-map/`。本版是獨立可組裝候選，**未部署、未接上正式路由、未更新原生 App**。

## 現況與安全邊界

- 現有 `aihankapps_hub_feedback` 是中樞私密表，`aihankapps-hub-inbox.js` 的 `readInbox` 已讀該表，真實中樞 `/api/aihankapps/hub/data`、`/alerts` 依現有管理員身分保護。該中樞依原設計在最近 30 天和有界資料量內顯示，不保證此 UI 是永久待辦箱；回饋是否已處理仍由既有中樞狀態決定。
- 本功能只寫固定 `source=stray-map-web`、`app_id=stray-map`，不提供匿名讀回與列表、不發外部訊息。回饋內容拒絕常見電子郵件、電話、連結及金鑰樣式，但無法保證辨識所有個資，表單也明示請勿填個資；內容僅在受既有角色保護的中樞顯示。
- 檢查輸入、UTF-8 上限、來源網域與每 IP 每 10 分鐘 8 次；限流沿用 Express 的既有程序內記憶體模型，跨實例不是全域上限。相同 UUID 和相同內容重送共用同一回執；同 UUID 不同內容拒絕。先確認儲存結果再回成功。表單頁保持開啟時，網路或服務無回應以同一 UUID 重送，退避至 30 秒；關閉頁面後不保證送達。
- 啟動時／第一次收件使用 Hub 原有 `prepare()` 建立它既有的表，不新增憑證、角色或表格；若資料庫不可用則回 503。中樞同一資料庫、同一應用進程及已存在的 schema 權限是必要條件。
- `feedback-stray-map-web` 在中樞資料層及後端同時列為不能整類靜音的使用者回饋，避免一個選擇壓掉所有回饋。Hub 原本會提供警示排程讀取，這次不改其既有存取或排程。
- 作者於 2026-12-04 提供「0 元」陳述；數額、幣別及更新不是財務系統自動統計，捐贈證明和付費管道未被核實。不可宣稱已有匯款或收據。既有 App 咖啡付款流程沒有原始碼，尚無法修改或聲稱保留。

## 主代理整合（唯一正式發布窗口）

1. 將本提交的 `backend/stray-map-feedback.js`、`backend/aihankapps-hub-inbox.js`、`backend/aihankapps-hub/hub-data.js` 與 `backend/public/AiHankApps/stray-map-settings/` 合入正在發布的 EClaw 版本，保留其他 session 修改。
2. 在主工程 `backend/index.js` 的全域 `express.json()` 和一般 request logging **之前**，比照 `fraudAppFeedbackSlot` 的早期派送模式加入：

   ```js
   const strayFeedbackModule = require('./stray-map-feedback');
   const strayFeedbackSlot = { intake: null };
   app.use('/api/aihankapps/stray-map/feedback', (req, res) => {
       res.set('Cache-Control', 'private, no-store, max-age=0');
       if (!strayFeedbackSlot.intake) return res.status(503).json({ success: false, saved: false, error: 'unavailable' });
       return strayFeedbackSlot.intake(req, res, error => {
           if (!res.headersSent) res.status(error ? 503 : 404).json({ success: false, saved: false, error: error ? 'unavailable' : 'not_found' });
       });
   });
   ```

   不可先用全域 body parser 否則失去 6 KiB 限制與隱私邊界。
3. 在 `chatPool` 與 `persistenceReady` 已初始化的地方（例如 `fraudAppFeedbackSlot.intake` 設定之後）加入：

   ```js
   strayFeedbackSlot.intake = strayFeedbackModule.createRouter({
       getPool: () => chatPool, isReady: () => persistenceReady,
   });
   ```

   不要把 router 直接掛在 `app.use(express.json(...))` 之後。輸入端只需一般使用者匿名 POST，讀取仍由現有 Hub admin middleware 控制；不增加 admin endpoint。`prepare()` 的表要與管理中樞使用相同的 `chatPool`。
4. 在主網頁設定導覽中新增連到 `/AiHankApps/stray-map-settings/` 的入口，或載入 `settings.css`、`settings.js` 並呼叫 `window.StrayMapSettings.mount(root, {backHref: ...})`；在合併後確認手機返回地圖時保留呼叫頁面狀態。設定模組先不要與另一個子代理同時改動相同的網頁檔案。
5. 依 `docs/code-review-checklist.md` 補 `/api/help` 端點描述、完成主工程語系整合、CI 與實際發版 icon/H 目視檢查。此候選自帶繁中、簡中、英、日、韓五種設定文字；既有主網頁的語系和其他平台字串需要整合方核實。安全敏感的 debug/ops 診斷如需增加，只能用既有私有 admin/非正式環境保護；勿公開回饋。
6. 發版前後在隔離或經授權的測試環境重跑，驗證既有 admin 角色、匿名拒讀、Hub 警示和失敗狀態；勿往正式中樞送合成資料。正式上線只能驗不產生資料的路由可用性，或使用使用者授權的真實回饋。核對回退方法、現有服務健康與 icon/H，依主代理發版窗口執行。

## 可重跑隔離測試

需要本機現有 Node 的 `express`, `express-rate-limit`, `supertest`, `pg`, `playwright`、Chrome，及已存在的 Docker `postgis/postgis:17-3.5` 映像。範例只建立一次性本機測試資料庫（無正式資料），保留必要測試證據：

```sh
docker run -d --rm --name stray-feedback-test -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1::5432 postgis/postgis:17-3.5
docker port stray-feedback-test 5432
# 取得上一步顯示的 localhost port；等 PostgreSQL ready 後：
STRAY_FEEDBACK_TEST_PG_PORT=上一步埠號 NODE_PATH=/Users/hank/Desktop/Project/EClaw/backend/node_modules node --test backend/tests/stray-map-feedback/verify.cjs
docker stop stray-feedback-test
```

測試經實際 PostgreSQL、HTTP 與真實 Hub data layer；管理驗證為隔離測試替身，並非正式登入驗收。檢查首次/重送回執、內容衝突、匿名無法列出、測試管理員可讀並轉警示、禁靜音、輸入/外站/故障/限流、手機與桌面、五語、瀏覽器斷線自動恢復。測試器只在 localhost 把自己瀏覽器的 Origin 改成正式同源，正式程式不做此轉換。產出 `/tmp/stray-feedback-synthetic-390.png` 與 `-1280.png` 僅作測試參考。

## 程式自審與待辦

- A1–A5：逐步核對固定來源、限流、驗證、資料庫唯一鍵、既有私密讀取、回執和失敗；不記錄內容。`verify.cjs` 為 Node 測試而非 Jest，整合合成 PostgreSQL/Hub/瀏覽器。未確認正式角色與正式流程。
- B1 `/api/help`：因禁止修改共用 `backend/index.js`，尚待主代理依規定接入。B2：本交接文件。B3：設定模組五語；主 App 語系未驗。B4：設定入口待主代理加進現有網頁。B5：不額外建立可暴露隱私的 debug endpoint；若守門要求需安全診斷，由主代理沿用現有非正式環境限制。
- 目視審查：手機與桌面可閱讀、單一主要操作、狀態區與欄位關聯、表單斷線保留內容。未進行原生 App 畫面、真實付款、正式管理員登入或正式 H 產物檢查；任何發布不得把這些視為通過。
