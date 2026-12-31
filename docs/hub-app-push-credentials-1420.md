# 中樞 App 推播憑證需求清單（看板卡 1420，交 Mac）

只列名稱／用途／放哪，不含任何值。查既有設定結論：可沿用，不另建一套
（依據 A 段 draft PR EClaw#6837 查證：既有網頁推播 web-push、手機推播 firebase-admin）。

| 名稱 | 用途 | 放哪 | 沿用 |
|---|---|---|---|
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | iOS 16.4+ Web App 與桌面 PWA Web Push（只帶待裁決件數） | EClaw 正式站環境變數（Mac 設定） | 沿用既有網頁推播同一組；Mac 2026-12-31 確認主機已有值 |
| `FIREBASE_SERVICE_ACCOUNT__B64` | Android 外殼 FCM 背景更新角標（只帶 count + generatedAt） | EClaw 正式站環境變數（Mac 設定） | 沿用既有服務帳號（base64），不需新建；Mac 2026-12-31 確認主機四個名稱都有值 |
| Firebase Android App `com.hank.hub` 的 `google-services.json` | Android 外殼接收 FCM | 既有 Firebase 專案新增 App 後下載，放 `hub-app/android/app/`（A 段） | 同一 Firebase 專案，不另建專案 |
| Android 簽名 keystore | 本機安裝簽名（不上架） | Mac 保管，路徑與密碼不進 repo | debug 實測可先用 debug 簽名 |

不需要：APNs 憑證（iOS 走 Web Push/VAPID）、新 Firebase 專案、新 VAPID 金鑰對
（輪換會使既有訂閱失效，除非 Mac 決定）。

伺服器送出已接（看板卡 1420）：待裁決件數有變才送、處理完送 0，內容只放
件數/產生時間/身分/世代；web 走 web-push＋`VAPID_*`，Android 走
firebase-admin＋`FIREBASE_SERVICE_ACCOUNT__B64`。Android 原生外殼登記新
App 等網頁安裝版上線實機試過後由 Mac 處理。
