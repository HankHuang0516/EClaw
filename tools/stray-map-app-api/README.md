# 浪浪地圖 App API：輸出時照實寫

手機 App 直接讀 App API（Railway，不在這個 repo），所以網頁轉接層的規則要在 App API 也做一次。**規則只有一份**：`backend/aihankapps-stray-map-text.js`。`honest-output.cjs` 把它逐位元組複製進 App API 的上線包（`dist/strayText.cjs`），再改上線入口和分享頁幾個地方。兩邊共用同一批案例 `backend/tests/stray-map-web/text-cases.json`。

## 改了什麼

讀取端：地圖範圍 `/v1/animals`、附近 `/v1/animals/nearby`、明細 `/v1/animals/:id`、搜尋 `/v1/search`、分享頁 `/a/:id`。資料庫不改，App 原本就有的欄位名稱、順序、型別也不變。

- 協尋文（說明提到走失，或整理來的紀錄標了疑似走失），和整理資料的裝置存的紀錄：說明遮門牌、弄、樓層、電話、飼主稱呼；座標取到小數第 3 位；走失超過 90 天或沒寫清楚日期的，`status` 回 `not_seen_recently`。
- 被收養、已送醫、過世、有人照顧的狀態照原樣。
- App 使用者自己標註的、讀的人自己建立的、`/v1/me/animals`：完全不變。
- 用狀態篩選時，以顯示的狀態為準；只選一部分狀態時最多看最新 4,000 筆，再回最多 1,000 筆。

地圖範圍、附近、明細多三個欄位（App 不認得就略過，網頁會用）：

| 欄位 | 意思 |
|---|---|
| `collected` | 這筆是從別的網站整理來的。裝置建立過 500 筆以上，或曾在 10 秒內連續建立 3 筆，就算整理資料的裝置；人做不到。 |
| `sighted` | 最後一次目擊是有人看到的。`false` 表示 `lastSeenAt` 只是整理上網的時間，不可以寫成「最後目擊」。 |
| `hasSensitivePhoto` | 有通過審查、但可能有受傷畫面的照片。列表只說有，不給網址；打開明細才有照片，先模糊。 |

明細和 `/v1/me/animals` 再多一個 `sourceUrl`：原本那篇協尋文的網址，沒有就是 `null`。

伺服器剛啟動、還沒查出誰在整理資料時，前兩個回 `null`（不知道），不會當成「沒有人在整理」。

分享頁：整理來的寫「整理上網」，不寫「最後目擊」；沒留名字的寫「匿名」，不是 Anonymous。

## 整理來的一定要帶原文網址（2026-12-25）

12/25 以前整理的 15,000 多筆，沒有一筆存過原文網址，看到走失動物的人不知道要告訴誰。現在：

- `POST /v1/animals` 多一個欄位 `sourceUrl`。整理資料的裝置沒帶就不收，回 `422 source_url_required`；填了但不能用（網站首頁、不是 http(s)、含帳密或連接埠、我們自己的網址）回 `422 source_url_invalid`。`utm_*`、`fbclid`、`xmt` 這類追蹤參數會自動拿掉。
- 誰算整理資料：同意條款時自稱 agent 或 Muse 的裝置，和被 `collected` 規則抓到、又不是 App 或網頁的裝置。App 使用者和網頁訪客自己標的完全不受影響；他們帶了 `sourceUrl` 也不會存。
- 以前的可以補：`PUT /v1/animals/:id/source`，內容 `{"sourceUrl": "…"}`，只有當初整理那筆的裝置可以補。
- 存在另一張表 `animal_sources`，原本的紀錄一個字都不動；退回前一版也不用改資料庫。
- 分享頁和網頁明細：有原文就給連結，沒有就說「看到牠請通報當地動物保護單位」，台灣的加 1959。手機 App 自己的畫面要等發版。

## 內文裡整理時的內部說法

「定位等級為區級」「市級定位」「代表點、非精確地址」這類話，輸出時一律改成「地圖上是大概位置」。資料庫不改，App 使用者自己寫的字也不改。

## 沒寫年份的協尋文

說明只寫「12月21日」的，年份從原文查到以後放在 `backend/aihankapps-stray-map-years.json`（紀錄編號 → 年份），網頁和 App API 用同一份。沒查到的照舊當作日期不明。加新的一批：

```sh
node tools/stray-map-app-api/add-years.cjs <含有 {"編號": 2026, …} 的檔案>
```

跟已有的年份不一樣時會停下來。網頁合併後就生效；App API 要重做上線包才會更新。

## 做上線包、檢查、部署、退回

```sh
# 複製目前上線那一包的 upload/ 到新資料夾，再套用
node tools/stray-map-app-api/honest-output.cjs <新的上線包>/upload
```

工具只認得 2026-12-25 01:11 上線的那一包（fd154f6d，檔案雜湊要相符；更早的改法在這個檔案的歷史裡），改完也要等於審過的雜湊，不然不寫入。上線前用隔離資料庫跑過新舊兩版；部署和退回的指令記在上線包的 `DEPLOYMENT_STATE.private.json`。先上 App API，再合併網頁：網頁會把讀到的紀錄留在記憶體最多 3 小時，順序反過來時新欄位會晚到。

## 改規則時

1. 改 `backend/aihankapps-stray-map-text.js` 和 `text-cases.json`。
2. `stray-map-web-app-text.test.js` 會提醒 App API 的副本不一樣了：把新規則放進新的上線包、部署，再更新這裡的 `RULES_SHA256`。
