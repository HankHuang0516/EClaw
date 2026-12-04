# 照片卡頁的收容所地圖整合

本候選基於 `d7ee96c89`，只修改獨立工作樹，未部署。頁面在原有照片列表旁加入地圖／列表切換；地圖資料使用同源 `/api/aihankapps/stray-map/facility-map` bridge，圖片走固定正式 API origin 與嚴格的 facility 路徑。後端機構投影仍須由發布窗口驗證與啟用；不可將本機合成結果當作正式資料已接通。

Leaflet 1.9.4 使用 repo 既有 jsDelivr URL 和 SRI，OSM 標準圖磚保留 attribution、Referer 與瀏覽器快取；只有進入地圖模式才建立地圖。地圖顯示經查核的單一公開收容所約略位置，不代表拾獲位置，亦不包含原生 App 地圖；列表搜尋和篩選不套用到該地圖，畫面有說明。八語文字位於既有 `stray-map-i18n/catalog.json` 並同步產生 `catalog-data.js`；來源標題、說明和其他來源文字不翻譯。

`history.state` 保留列表搜尋、種類、區域、載入頁數與各模式捲動位置；地圖 adapter 保存清單頁及已展開的公開 ID。地圖返回逐層收合，進設定再返回會重新讀取並只恢復仍在有效回應的案例。地圖切到列表時停止地圖資料輪詢與清除影像，回到地圖時重查。資料每 15 秒讀取，查核中、503、失效或離線時移除畫面上的照片；因此來源變化與下次查核之間仍有時間差。現有 API 未提供 generation id，不能判定兩次回應是否同一輪。

## 重跑

瀏覽器測試先核對實體／APFS 掛載與空間，至少保留 20 GiB，使用 simulator-manager 的 GUI 租約。下列測試使用現成 Playwright/Chrome；圖磚、Leaflet CDN 和圖片都由測試攔截為本機合成資源，**沒有抓取真實 OSM 圖磚**。測試用的 `/tmp/stray-leaflet-1.9.4.js`、`.css` 必須分別符合頁面 SRI；它們是 Leaflet 程式庫而非圖磚。

```sh
/Users/hank/.local/bin/project-storage check --required-gib 0.2
NODE_PATH=/Users/hank/Desktop/Project/EClaw/backend/node_modules node backend/tests/stray-map-web/facility-host-browser.cjs /絕對路徑/私有證據目錄
NODE_PATH=/Users/hank/Desktop/Project/EClaw/backend/node_modules node backend/tests/stray-map-web/navigation.cjs
NODE_PATH=/Users/hank/Desktop/Project/EClaw/backend/node_modules node backend/tests/stray-map-motion/facility-browser.cjs /絕對路徑/另一證據目錄
NODE_PATH=/Users/hank/Desktop/Project/EClaw/backend/node_modules node --test backend/tests/stray-map-web/bridge.test.cjs
backend/tests/stray-map-i18n/run-tests.sh
```

八語腳本另自動執行 UUID／掛載檢查及 1.5 GiB 測試預算檢查。`facility-host-browser.cjs` 使用真正的本機 bridge router 和合成上游，涵蓋桌面／手機視口、八語、來源原文、收容所群組、模式切換、設定返回、篩選／頁數／捲動、逐層返回、503、離線、空集合、顯示後到期、Leaflet 不可用與資源攔截。畫面、機器可讀結果在 `/Volumes/ProjectsData/portfolio-private-staging/stray-map-marker-motion-20261204/host/`。

手機視口與觸控模擬不是 Android Chrome／原生 App 實測。前一輪受管 Android Chrome 停在首次設定及 system UI 無回應；本輪未聲稱 Android 測試完成。正式站、正式後端啟用、真實照片、容量、最終 H 圖示與發布由主代理另外驗證。UI/UX 人工審查涵蓋元件重用、位置語意、狀態保留、八語插值、焦點、資料清除及隱藏時停止輪詢；翻譯未經母語者審校。
