# 浪浪地圖 App API：輸出時照實寫

手機 App 直接讀 App API（Railway，不在這個 repo），所以網頁轉接層的規則要在 App API 也做一次。**規則只有一份**：`backend/aihankapps-stray-map-text.js`。`honest-output.cjs` 把它逐位元組複製進 App API 的上線包（`dist/strayText.cjs`），再改上線入口和分享頁幾個地方。兩邊共用同一批案例 `backend/tests/stray-map-web/text-cases.json`。

## 改了什麼

讀取端：地圖範圍 `/v1/animals`、附近 `/v1/animals/nearby`、明細 `/v1/animals/:id`、搜尋 `/v1/search`、分享頁 `/a/:id`。

- 協尋文（狀況是疑似走失，或說明提到走失），和整理資料的裝置（建立 500 筆以上）存的紀錄：說明遮門牌、弄、樓層、電話、飼主稱呼；座標取到小數第 3 位；走失超過 90 天或沒寫清楚日期的，`status` 回 `not_seen_recently`。
- 被收養、已送醫、過世、有人照顧的狀態照原樣。
- App 使用者自己標註的、讀的人自己建立的、`/v1/me/animals`：完全不變。
- 欄位名稱、順序、型別都不變，資料庫不改。
- 用狀態篩選時，以顯示的狀態為準；只選一部分狀態時最多看最新 4,000 筆，再回最多 1,000 筆。

## 做上線包、檢查、部署、退回

```sh
# 複製目前上線那一包的 upload/ 到新資料夾，再套用
node tools/stray-map-app-api/honest-output.cjs <新的上線包>/upload
```

工具只認得 2026-12-13 那一包（檔案雜湊要相符），改完也要等於審過的雜湊，不然不寫入。上線前用隔離資料庫跑過新舊兩版；部署和退回的指令記在上線包的 `DEPLOYMENT_STATE.private.json`。

## 改規則時

1. 改 `backend/aihankapps-stray-map-text.js` 和 `text-cases.json`。
2. `stray-map-web-app-text.test.js` 會提醒 App API 的副本不一樣了：把新規則放進新的上線包、部署，再更新這裡的 `RULES_SHA256`。
