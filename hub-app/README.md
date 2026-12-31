# 中樞 App（看板卡 1420 A/B 整合）

Hank 定案：Android 原生外殼（不上架、不上傳、不送審）、記住裝置越久越好、
推播憑證由 Mac 建、圖示與安裝資訊公開、中樞內容照舊登入。

## 本目錄（新檔，不撞中樞同一檔）
- `android/` 原生外殼原始碼：WebView 載 https://eclawbot.com/AiHankApps/hub/，
  非核准 origin 開系統瀏覽器；單一專用通知 `setNumber(待裁決件數)`，0 取消清角標；
  FCM 背景更新只帶 count+generatedAt+identity+generation，以當前已驗證登入世代為準，舊世代延遲更新不套用、同世代晚到不倒退。本機無 Java/Android SDK，
  APK 建置與實機/模擬器截圖交 CI/Mac 與 Hank 手機實測（launcher 是否顯示數字如實判）。
- `pwa/manifest.webmanifest`＋`pwa/icons/`（192/512/maskable/180，已核准 A 款原圖：深綠 #1f6350 滿版底、暖白粗體「中」＋右下金色小圓點，無框、無 H，重要內容在中央 80% 安全圓內）＋`pwa/sw.js`
  （快取只限 manifest/圖示公開殼；登入/API/附件/裁決不快取；啟用只清中樞自己前綴
  `aihankapps-hub-` 的舊快取，不碰同來源其他 App；角標以已驗證登入世代為準、私人狀態存 IndexedDB 專用 store，Cache Storage 只留公開殼）。
- `lib/device-session.js` 記住裝置純邏輯：每次打開自動延長、單次上限約 400 天、
  我的裝置清單、登出單台/全部、換通行碼全部失效、伺服器只存 SHA-256 雜湊。
- `lib/badge-state.js` 角標狀態機（建立登入世代、舊世代不套用、未知保留、晚到不倒退、真 0 清除）；
  待裁決計數只用中樞那一份 needsHank（B 段接線），`lib/badge-count.js` 複製已整檔刪除（整合時不帶入），計數只留 B 段 `backend/aihankapps-hub-app1420.js` 那一份。
- `test/hub-app.test.js`：`node hub-app/test/hub-app.test.js`（13 項）；
  另接進現有 Jest：`backend/tests/jest/aihankapps-hub-app1420a.test.js`。

## 推播憑證需求清單（查既有設定結論：可沿用，不另建一套）
既有 EClawbot 已有網頁推播與手機推播，程式證據：
- 網頁推播：`backend/index.js` web-push，設定名稱 `VAPID_PUBLIC_KEY`／`VAPID_PRIVATE_KEY`／
  `VAPID_SUBJECT`（預設 mailto:admin@eclawbot.com），公開金鑰端點 `/api/push/vapid-public-key`；
  訂閱存 `backend/notifications.js` push_subscriptions。iOS 16.4+ Web App 與桌面 PWA 沿用同一組 VAPID。
- 手機推播：`firebase-admin`，設定名稱 `FIREBASE_SERVICE_ACCOUNT__B64`（伺服器端 base64，值不貼卡不進 repo；Mac 2026-12-31 確認主機四個名稱都有值）；
  既有 Firebase 專案已有 Android App `com.hank.clawlive`（repo 根 google-services.json）。
- 中樞外殼新增需求（Mac 建）：
  1. 在既有 Firebase 專案新增 Android App `com.hank.hub`，下載其 google-services.json 放
     `hub-app/android/app/`，再啟用 build.gradle.kts 內 google-services plugin 那一行。
     伺服器沿用同一 `FIREBASE_SERVICE_ACCOUNT__B64`，不需新服務帳號。
  2. Android 簽名 keystore（不上架，僅本機安裝簽名）：由 Mac 保管，路徑/密碼不進 repo；
     debug 安裝可先用 debug 簽名實測角標。
  3. 若正式站 `VAPID_*` 尚未設定（程式為條件啟用，本卡未驗正式值），Mac 補上三個設定名稱即可，
     不需改程式；值不貼卡不進 repo。
- 不需要：APNs 憑證（iOS 走 Web Push/VAPID，非原生 iOS App）、新 Firebase 專案、新 VAPID 金鑰對
  （除非 Mac 決定輪換，輪換會使既有訂閱失效）。

## 記住裝置設計（已接線，Dot 四項必修後）
- 首次本人走正式登入（通行碼或管理者），成功後伺服器發裝置憑證：
  瀏覽器/PWA 用 HttpOnly+Secure+SameSite=Strict cookie（Max-Age 約 400 天上限，
  Path=/ 讓頁面 /AiHankApps/hub/ 與 API /api/aihankapps/hub/ 都送得到），
  Android 外殼用 WebView cookie jar 同一 cookie；憑證只存在裝置端。
  裝置身分統一接入既有 API 授權（同通行碼 session 邊界／管理者裝置同管理者）；
  記住新裝置必須正式登入，裝置身分不能自我續發。
- 登出同步撤銷這台裝置與其推播註冊並清角標；換帳號（同瀏覽器不同正式登入）或
  非管理者帳號出現時舊裝置同步撤銷，逐帳戶隔離（管理者綁 admin:<帳號id>）。
- 角標同一登入後計數同步：頁面讀 badge-count（generatedAt+identity+generation）套用到
  PWA Badging、service worker、Android bridge；晚到不覆蓋、未知保留、失權/登出清除。
  推播註冊 POST /app/push-registrations（Web Push 沿用既有 VAPID、Android FCM），
  綁身分+裝置，登出/撤銷/失權同步刪；伺服器送出已接：件數有變才送、處理完送 0、
  內容只件數/產生時間/身分/世代、404/410 刪註冊、送失敗記一筆下次變動再送、
  不拖慢裁決（背景送＋每分鐘核件數）。
- 伺服器只存 SHA-256 雜湊＋裝置標籤/建立/最後使用/到期/passcodeEpoch，不存明文、不寫紀錄檔。
- 每次打開驗證並滑動延長到期（上限 400 天）；有在用就不被登出。
- 「我的裝置」清單：列每台標籤/最後使用，一鍵登出單台或全部（撤銷雜湊紀錄，立即失效，
  同步清該裝置角標與推播註冊）。
- 換通行碼：passcodeEpoch+1，全部裝置憑證失效，須重新登入。
- 未登入/低權限：計數 API 回 401/403 不給件數；公開可抓只有 manifest 與圖示。

## A/B 整合狀態（EClaw#6864）
1. B 段已接線：backend/aihankapps-hub.js 公開 manifest/圖示/sw.js（只放圖示與安裝資訊）、
   CSP manifest-src/worker-src self、裝置 API 與 badge-count（同 needsHank、附 generatedAt+identity+generation）。
2. 中樞頁面：index.html manifest 連結＋theme-color、hub-app.js 註冊 sw（不新增 script 檔）、
   「更多 → 我的裝置」清單／記住這台／登出單台／登出全部接 B 段裝置 API。
3. 圖示已是真正的 PNG 檔（hub-app/pwa/icons/、hub-app/android/.../mipmap-xxxhdpi/、backend/aihankapps-hub/icons/）。
4. Dot 四項必修（自動登入接通/登出撤銷生命週期/角標同步防舊覆蓋/worker 快取隔離）
   已實作，隔離測試含真 server+cookie jar 重開流程、worker 實跑 0→3→2→0 與其他 App
   快取不受影響回歸。尚未做：Android 原生登記新 App（Mac，網頁安裝版實機後）、實機/模擬器截圖
   （Android 主畫面數字角標、處理完消失、隔天免登入、登出單台後重登；iPhone 主畫面圖示與角標）。
   launcher 只顯示點如實判數字項未過。

## Pixel 主畫面數字/圓點（查證，未實機驗）
現行穩定版 Pixel Launcher 主畫面只顯示通知圓點、不顯示數字（數字選項僅在
beta，未實機驗不宣稱可用）；支援數字角標的 launcher 才顯示 setNumber 數字。
替代做法（已在外殼/通知）：單一專用通知文字「有 N 件待裁決」＋setNumber(N)，
長按圖示圓點或看通知列即精確數，App 內顯示精確數，處理完送 0 取消通知、
圓點消失。實機型號/launcher/OS 與實際結果等 Hank 實機驗時如實記錄，
圓點不算數字通過。
圖示：中字口四邊封口重畫版（深綠 #1f6350、暖白中、右下金點），
`pwa/icons/*.png.b64`＋Android `ic_launcher.png.b64` 待 Mac assets.decode
解回真檔並複製到 `backend/aihankapps-hub/icons/`。
