# 浪浪地圖網頁版的回饋與建議

設定頁（`/AiHankApps/stray-map-settings/`）的「回饋與建議」把匿名回饋寫進管理中樞原有的回饋表，在中樞顯示成一則「網頁回饋」警示。只能寫入，沒有任何匿名讀取或列表。

## 流程與邊界

- 入口是 `POST /api/aihankapps/stray-map/feedback`（[`stray-map-feedback.js`](../../stray-map-feedback.js)），掛在共用的 JSON 解析和請求紀錄之前。內容只有三欄：隨機的 `id`、`category`（`bug`、`feature`、`other`）和 5 到 1,200 字的 `message`，多一欄就拒收。
- 寫進中樞既有的 `aihankapps_hub_feedback`，固定 `source=stray-map-web`、`app_id=stray-map`。沒有新增資料表、角色或憑證。資料庫不可用時回 503。
- 只收來自 `eclawbot.com` 的網頁請求，每個 IP 每 10 分鐘 8 次。限流記在單一程序的記憶體裡，多個實例之間不共用。
- 同一個 `id` 配同樣的內容重送，拿到同一張回執，不會多一筆。同一個 `id` 配不同內容回 409，網頁會自動換一個 `id` 再送。
- 看起來像電子郵件、電話、網址或金鑰的內容會被拒收，表單上也請使用者不要填個資。這擋不掉所有個資，所以內容只在需要管理員身分的中樞裡顯示。
- 中樞把這類警示列為不能整類靜音的使用者回饋。
- 送不出去時表單留著內容，寫「目前連不上，保留此頁將自動繼續送出」，並以 1 到 30 秒的間隔自己重送。還沒送出就要離開時會先問。

設定頁的「贊助流浪動物」只有兩句說明：作者每季把贊助收益捐給流浪動物協會並附上證明文件，以及目前的金額與日期。金額是手寫在字典裡的，不是從金流系統讀來的；網頁上沒有付款功能。原生 App 的「請作者喝一杯咖啡」沒有改。

## 測試

需要一個測試專用的 PostgreSQL（使用者 `postgres`、資料庫 `postgres`、免密碼），測試會在裡面建立中樞的表：

```sh
STRAY_FEEDBACK_TEST_PG_PORT=<port> NODE_PATH=backend/node_modules node --test backend/tests/stray-map-feedback/verify.cjs
```

`verify.cjs` 走完整條路：寫入、重送、內容衝突、同時重送只留一筆；用中樞真的資料層確認警示會出現、未登入讀不到；個資、來源網域、資料庫故障時的拒絕；在 390 和 1280 像素寬的瀏覽器裡實際送出、斷線後自己送出、五種語言的標題、沒送出就離開會先問；以及限流。`../jest/stray-map-feedback-wiring.test.js` 另外確認入口在 `index.js` 裡掛的位置。

不要拿正式資料庫或其他工作的資料庫跑這個測試。
