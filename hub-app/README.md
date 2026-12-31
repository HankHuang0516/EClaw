# 中樞 App（看板卡 1420 不撞檔實物）

Hank 定案：Android 原生外殼（不上架、不上傳、不送審）、記住裝置越久越好、
推播憑證由 Mac 建、圖示與安裝資訊公開、中樞內容照舊登入。

## 本目錄（新檔，不撞中樞同一檔）
- `android/` 原生外殼原始碼：WebView 載 https://eclawbot.com/AiHankApps/hub/，
  非核准 origin 開系統瀏覽器；單一專用通知 `setNumber(待裁決件數)`，0 取消清角標；
  FCM 背景更新只帶 count+generatedAt，晚到不倒退。本機無 Java/Android SDK，
  APK 建置與實機/模擬器截圖交 CI/Mac 與 Hank 手機實測（launcher 是否顯示數字如實判）。
- `pwa/manifest.webmanifest`＋`pwa/icons/`（192/512/maskable/180，深綠 #1f6350 暖白底，
  右下小 H 在圖內、不遮字、不自成一塊（2026-12-31 重出：「中」字形正、左右兩腳不往下凸出，maskable 重點在中間 80%））＋`pwa/sw.js`
  （快取只限 manifest/圖示公開殼；登入/API/附件/裁決不快取；push 只帶件數）。
- `lib/device-session.js` 記住裝置純邏輯：每次打開自動延長、單次上限約 400 天、
  我的裝置清單、登出單台/全部、換通行碼全部失效、伺服器只存 SHA-256 雜湊。
- `lib/badge-state.js` 角標狀態機（未知保留、晚到不倒退、真 0 清除）；
  待裁決計數只用中樞那一份 needsHank（B 段接線），`lib/badge-count.js` 複製已移除。
- `test/hub-app.test.js`：`node hub-app/test/hub-app.test.js`（11 項）；
  另接進現有 Jest：`backend/tests/jest/aihankapps-hub-app1420a.test.js`。

## 推播憑證需求清單（查既有設定結論：可沿用，不另建一套）
既有 EClawbot 已有網頁推播與手機推播，程式證據：
- 網頁推播：`backend/index.js` web-push，設定名稱 `VAPID_PUBLIC_KEY`／`VAPID_PRIVATE_KEY`／
  `VAPID_SUBJECT`（預設 mailto:admin@eclawbot.com），公開金鑰端點 `/api/push/vapid-public-key`；
  訂閱存 `backend/notifications.js` push_subscriptions。iOS 16.4+ Web App 與桌面 PWA 沿用同一組 VAPID。
- 手機推播：`firebase-admin`，設定名稱 `FIREBASE_SERVICE_ACCOUNT`（伺服器端，值不貼卡不進 repo）；
  既有 Firebase 專案已有 Android App `com.hank.clawlive`（repo 根 google-services.json）。
- 中樞外殼新增需求（Mac 建）：
  1. 在既有 Firebase 專案新增 Android App `com.hank.hub`，下載其 google-services.json 放
     `hub-app/android/app/`，再啟用 build.gradle.kts 內 google-services plugin 那一行。
     伺服器沿用同一 `FIREBASE_SERVICE_ACCOUNT`，不需新服務帳號。
  2. Android 簽名 keystore（不上架，僅本機安裝簽名）：由 Mac 保管，路徑/密碼不進 repo；
     debug 安裝可先用 debug 簽名實測角標。
  3. 若正式站 `VAPID_*` 尚未設定（程式為條件啟用，本卡未驗正式值），Mac 補上三個設定名稱即可，
     不需改程式；值不貼卡不進 repo。
- 不需要：APNs 憑證（iOS 走 Web Push/VAPID，非原生 iOS App）、新 Firebase 專案、新 VAPID 金鑰對
  （除非 Mac 決定輪換，輪換會使既有訂閱失效）。

## 記住裝置設計（接線規格）
- 首次本人走正式登入（通行碼或管理者），成功後伺服器發裝置憑證：
  瀏覽器/PWA 用 HttpOnly+Secure+SameSite=Strict cookie（Max-Age 約 400 天上限），
  Android 外殼用 WebView cookie jar 同一 cookie；憑證只存在裝置端。
- 伺服器只存 SHA-256 雜湊＋裝置標籤/建立/最後使用/到期/passcodeEpoch，不存明文、不寫紀錄檔。
- 每次打開驗證並滑動延長到期（上限 400 天）；有在用就不被登出。
- 「我的裝置」清單：列每台標籤/最後使用，一鍵登出單台或全部（撤銷雜湊紀錄，立即失效，
  同步清該裝置角標與推播註冊）。
- 換通行碼：passcodeEpoch+1，全部裝置憑證失效，須重新登入。
- 未登入/低權限：計數 API 回 401/403 不給件數；公開可抓只有 manifest 與圖示。

## 等換版才接線（同一檔，不在本批）
等看板卡 1418 與看板卡 1422–1425 合併換版後：
1. backend/aihankapps-hub.js：公開白名單加 manifest/圖示/sw.js（只放圖示與安裝資訊）、
   CSP worker-src 放行 hub scope、裝置 session API、計數 API（同 needsHank、附 generatedAt）、
   FCM/Web Push 送出（count 變化時，0 也送清除）。
2. 中樞 index.html/hub-*.js：manifest 連結、theme-color、apple-touch-icon、sw 註冊、
   我的裝置 UI、登出清角標。
3. 實機/模擬器截圖：Android 主畫面數字角標、處理完消失、隔天免登入、登出單台後重登；
   iPhone 主畫面圖示與角標。launcher 只顯示點如實判數字項未過。
