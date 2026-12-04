# 收容所照片地圖：獨立候選

本候選基於 `ab75c191f`，沒有修改主線網站、同源 bridge、正式資料或部署。它只呈現經後端 `08f9fc11bf5efe3c4b46c9ea27c1884f42be10cd` 驗證的 King County 公開收容所約略位置：**不是動物的拾獲、目擊或精確位置**。不得將概略區域或其他來源轉成圖釘。畫面數量只代表本次已查核子集，非所有收容動物。

## 整合主線

與 `7c3780ce7` 的同源 bridge 契約相容：固定讀取 `/api/aihankapps/stray-map/facility-map?west=-123&south=47&east=-122&north=48&limit=100`；照片只能使用固定 `https://api-production-8bc1.up.railway.app` 加 `/external-intake/v1/facility-map/photo/photo_<32位小寫十六進位>`。嚴格檢查 facility id、位置語意、既定機構座標、種類、ID、個別期限與照片路徑。來源查核中、503、無法連線、無效資料或逾期時清除縮圖與詳情；空集合另顯示沒有可顯示資料。圖片載入失敗也清除。後端單輪上限 100、結果非原子分頁：若出現 `nextCursor`，此候選 fail closed，不假裝是完整集合。

將 `marker-motion.js/.css`、`facility-map.js/.css`、`facility-history.js` 併入網站。主線頁面載入同一 repo 已使用的 Leaflet 1.9.4 資源（`https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css`，SRI `sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=`；JS `https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js`，SRI `sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=`）及這些資產。宿主提供一個 `.facility-map` 容器及 `role=status` 狀態元素；此候選不自行接管網站分頁、篩選或設定入口。

```js
let facilityMap;
const facilityHistory = StrayFacilityHistory.create({
  getMap: () => facilityMap,
  isActive: () => /* 目前顯示地圖模式 */ true
});
facilityMap = StrayFacilityMap.create({
  root: mapElement, status: statusElement,
  initialState: facilityHistory.initialState,
  onStateChange: facilityHistory.change
  // tileUrl 可由經信任的部署設定提供 HTTPS 圖磚模板。
});
// 從隱藏頁籤顯示地圖後呼叫 facilityMap.invalidateSize()。
// 卸載時依序 facilityMap.destroy(); facilityHistory.destroy();
```

整合 `29a01aa29` 時，**必須由主線**繼續保存 `history.state.strayMapList`（搜尋、篩選、已載入頁數、捲動 `y`）及 `strayMapMode`；寫入這些欄位後呼叫 `facilityHistory.remember()`，包含離開設定頁前及捲動狀態更新。adapter 只管理 `strayMapFacility`（展開、頁碼、公開 receipt）與自己的 history token；它在同一文件內的瀏覽器返回將詳情→清單→地圖逐層還原，並保留最近一次 `remember()` 的列表狀態。宿主模式切換與設定頁返回仍需以整合後的真實頁面測試。勿在 popstate 中自行再次 pushState 或用假資料恢復已失效案件。

資料輪詢每 15 秒先移除現有照片與標記，收到有效回應後才恢復**仍在新回應中**的展開頁與案件；若案件已不存在，不恢復詳情。此 API 沒有公開 generation id，不能確認兩次是否同一 generation，因此不保留畫面上的舊像素等待回覆。後端開始查核到下一次輪詢之間仍可能有最長約 15 秒的偵測延遲，瀏覽器暫停／離線另有延遲；前端無法撤回已送出的瀏覽器位元組。頁面轉入背景會清除，回前景重查。僅依後端確認的回應顯示，未驗證來源不允許進圖。

## OSM 與圖片注意事項

預設圖磚為 `https://tile.openstreetmap.org/{z}/{x}/{y}.png`；顯示 © OpenStreetMap contributors，`referrerPolicy:'strict-origin-when-cross-origin'`，不預抓、不離線下載、不加 no-cache，沿用瀏覽器 UA 與 HTTP 快取。更換圖磚來源時，發布窗口需重新核對供應商 attribution、CSP、使用條款和實際流量；勿把其他來源預設成 OSM 條款適用。參考 [OSM 官方圖磚政策](https://operations.osmfoundation.org/policies/tiles/)。因照片入口每 IP 限流，清單每頁最多四張，僅使用者展開當頁時載入；快速翻頁、多使用者、每 15 秒重讀和相同 IP 的其他讀取仍可能受限，正式負載尚未驗證。圖片錯誤不當作無案件。圖片瀏覽器快取、source lifecycle 競態與現有站台 CSP 仍需整合驗證。

## 重跑與證據

執行前依實際新增峰值檢查空間：`project-storage check --required-gib 0.15`，保留系統 20 GiB。先取得並核對 repo 指定 SRI 的 Leaflet JS/CSS 至 `/tmp/stray-leaflet-1.9.4.js` 與 `/tmp/stray-leaflet-1.9.4.css`；這只下載程式庫，**不抓 OSM 圖磚**。使用既有 Playwright 和 Chrome，在 simulator-manager GUI 租約下執行：

```sh
NODE_PATH=/Users/hank/Desktop/Project/EClaw/backend/node_modules node backend/tests/stray-map-motion/facility-browser.cjs /絕對路徑/私有證據目錄
```

測試在 loopback 合成 server，攔截 CDN、所有圖磚和照片請求，以自製 SVG 替代；檢查 1280／390 視口、縮圖網格及分頁、原比例、觸控與鍵盤、減少動態、撤回／503／期限／無效位置及圖片、讀取期間清除、瀏覽器逐層返回和 history 狀態。`facility-android.cjs` 在 simulator-manager Android 租約下以 `SIM_MANAGER_SERIAL`、ADB 和同樣攔截方式驗 Android Chrome 返回鍵，不能直接在無租約環境使用。手機視口模擬不是 Android 實測，也不是原生 App 驗收。證據位於 `/Volumes/ProjectsData/portfolio-private-staging/stray-map-marker-motion-20261204/facility/`。

本次桌面 Chrome 合成回歸 71 項通過。受管 Android 裝置已嘗試兩次，Chrome DevTools 連線均中斷；受管唯讀診斷顯示 Chrome 停在 `FirstRunActivity`，並有 system UI 無回應視窗。未操作首次使用同意、未清除資料或重置裝置，因此 Android 返回鍵仍是未完成項。須在可用且已完成首次設定的受管 Android Chrome 上重跑，不可以桌面手機視口冒稱通過。

合併、真正 bridge／後端端到端、原生 App、正式站 H 圖示與部署由主代理單一窗口負責；不得以此試件宣稱正式站或原生 App 已上線。UI/UX 人工程式碼審查以範圍隔離、重用既有動畫、來源限制、狀態清理及事件卸載為重點；沒有執行 simplify。
