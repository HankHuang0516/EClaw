# 浪浪地圖返回流程：隔離候選交接

## 2026-12-04：地圖與照片逐層返回補強

在現有返回工作樹、基礎提交 `d3d83e425ca2b4a200c9b46d84cebc05285d9ca0` 實作；與 Draft #5558 的 `112f7699fec415a536a150072f4a92f0b5fc53c9` 相比，本次涉及的產品程式和測試檔原本一致。改動已整合至 Draft #5558 的工作樹；尚未發布。

- 列表與地圖切換各保留瀏覽器歷史，返回前一個模式和它的篩選、捲動與地圖狀態。模式切換後另設層級基準，關閉地圖內層不會跨過列表歷史。
- 點選另一張照片後，返回／照片關閉依序回到前一張照片、照片清單；清單關閉回到地圖。阻止照片關閉事件冒泡觸發地圖點擊。翻頁維持所選頁面，瀏覽器前進與返回可還原。
- 以 simulator-manager GUI 租約執行 `facility-host-browser.cjs`：桌面 1280×900 與手機視口 390×844，合成資料、八語，83 項檢查通過；既有 `navigation.cjs` 32 項通過，6 筆回饋均由本機假路由處理，正式寫入 0。結果及手機／桌面截圖在 `/Volumes/ProjectsData/portfolio-private-staging/stray-map-return-20261204/back-layers-20261204/`。測試資料、圖片、地圖圖磚和上游均為合成，非正式服務驗收。
- 此結果是桌面 Chrome 與手機尺寸模擬；Android 系統返回、iOS 側滑、原生 App 和真實裝置尚未驗證。現有產品候選未包含原生 App 原始碼，不能以網頁結果宣稱原生 App 通過。H 原始圖層尚未確認，本次沒有部署或發布。

此候選原基於 `af9970c82d439f83d71bad3c054e3ac353cbf36e`；返回改動已按目前每次載入五頁的主線逐段整合，仍不是正式版本。只使用合成資料、本機 HTTP、假回饋收件；沒有部署或連正式回饋。

## 整合方式

整合時保留主線橋接／版型／入口，並按五頁分批調整了合成測試。擴充版地圖合入後仍須檢查並重跑下列測試：

- 主頁：同源 referrer、設定入口 ID；保留跨站 `rel=noreferrer`。進設定前將搜尋、種類、粗區域、已載入頁數與目前捲動存入該地圖 history entry；回到地圖時，在資料載入後還原。儲存的是搜尋／顯示狀態，不含回饋文字。擴充版地圖的分頁、已展開標記與捲動容器狀態須由整合方按相同原則補齊，此候選只涵蓋現有照片卡頁。
- 設定：有地圖來源時左上返回走瀏覽器歷史；直接打開設定時補地圖歷史項，左上和瀏覽器返回落到地圖。直接連結中的返回是在 `popstate` 觸發真實地圖載入。取消離開會回到設定歷史項；重整設定不重複插入歷史項。
- 文字、非預設類型或尚在送件時啟用離開保護；直接連結的同文件返回用確認視窗，跨文件返回用瀏覽器 `beforeunload`。成功回執後清空文字並恢復預設類型，避免誤擋；被拒絕保留文字。回饋文字不寫入 history、URL 或瀏覽器儲存。
- `beforeunload` 是否在所有 Android／iOS 瀏覽器與作業系統終止時觸發，受瀏覽器支援與使用者互動限制；未實測平台不得宣稱保證。若送件後網路中斷、使用者仍選擇離開，現有送件識別可能失去，本候選未做持久化草稿或跨頁背景重送。

## 重跑

需要現有 `express`、Playwright、Mac Chrome。遵循 simulator-manager skill，先 enable、guidance，再取得 GUI 租約：

```sh
NODE_PATH=/Users/hank/Desktop/Project/EClaw/backend/node_modules \
STRAY_NAV_EVIDENCE_DIR=/絕對路徑/私人合成證據 \
node backend/tests/stray-map-web/navigation.cjs
```

2026-12-04 以 simulator-manager GUI 租約實跑，`checks=32`，1280×900、390×844；檢查地圖→設定→返回、瀏覽器連續返回、查詢／兩種篩選／捲動位置、直接開啟與重整、取消丟棄、確認離開、送件成功不攔、拒絕後保留文字、類型變更保護與網路中斷時保留輸入。共 6 筆合成請求由本機假路由處理、正式寫入 0。狀態保留測試以程式點擊設定入口避免測試工具為點擊非固定頂欄而先自動捲回頂端；不代表已驗收使用者在頁面深處能直接看見設定入口。設定頁手機／桌面截圖已目視，證據在 `/Volumes/ProjectsData/portfolio-private-staging/stray-map-return-20261204/`。

`navigation-android.cjs` 是受管 Android Chrome 候選驗證腳本，應透過 Android 租約執行並提供 `SIM_MANAGER_SERIAL`、`ADB=/Users/hank/Library/Android/sdk/platform-tools/adb` 和上述 `NODE_PATH`；它使用指定模擬器的 adb reverse 將 localhost 測試服務轉接到該模擬器，結束移除本次建立的 forward／reverse。2026-12-04 取得受管裝置後，Chrome DevTools socket 無法連線，**Android 系統返回未通過、未驗證**。曾有一次 Android 工作在強制逾時下終止，當次無法確認反向轉接是否由 finally 移除；後續重跑須在同一受管裝置租約下核對，不能刪除其他任務的轉接。

## 程式審查與界線

主線整合及八語合併後於 2026-12-04 以受管 GUI 租約重跑：32 項通過、6 筆本機合成回饋、正式寫入 0；另有八語與真實頁面合成測試 9 項通過。截圖存於 `/Volumes/ProjectsData/portfolio-private-staging/20261126-stray-map-isolated-rebuild/web-mobile-validation-20261204/return-i18n-integrated/`。首次執行因命令使用相對路徑而找不到測試檔，改用絕對路徑後通過；Android 系統返回仍未驗證。

主線於 2026-12-04 另在受管 Android 租約嘗試此腳本，Chrome DevTools 無法連線，腳本執行了本次轉接的清理流程；沒有成功執行返回測試，不能以此計為 Android 通過。

人工核對重用既有 history 與設定元件、同一返回路徑、重複安裝防護、離開事件清理及不保存回饋；狀態記錄與還原皆為常數大小，未新增額外 API／伺服器讀取。桌面／手機合成畫面、繁中測試通過；確認文案提供繁中、簡中、英、日、韓，其他語系的互動未逐一實測。沒有原生 App、正式站、Hub 管理權限或 iOS 驗證；不構成發布及 H 圖示產物檢查。完整照片地圖功能亦不在此候選中。
