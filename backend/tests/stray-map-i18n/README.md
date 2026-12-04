# 浪浪地圖 Web 八語文字資源：獨立交接

此分支在獨立工作樹整合照片卡與設定頁的八語及語言選擇，未修改主工作樹或部署。依 2026-12-04 唯讀核對的照片卡頁與設定候選，涵蓋繁中、簡中、英文、日文、韓文、泰文、越南文、印尼文；每語 79 個鍵。八語以指南的語言清單為依據，並不代表已驗證原生 App 的八語用詞完全相同。

`catalog.json` 收錄頁面文案；`i18n.js` 可在瀏覽器使用 `window.StrayMapI18n`，也可供 Node 測試使用。鍵缺失、參數缺失或類型錯誤會報錯；未知語言回退繁中。繁／簡中文按語言標籤的文字系統或地區判定，英文／日／韓／泰／越／印尼按基本語言碼判定。

## 整合範圍與語意

- 照片卡頁 `pageTitle`、`appName`、`guide`、`settings`、`lead`、`download`、`scopeTitle`、`scopeDescription`、`latest`、`loading`、`searchLabel`、`searchPlaceholder`、`regionLabel`、`regionAll`、`animalLabel`、`animalAll`、`loadMore`、`footer` 對應 HTML 靜態文字和 placeholder。
- 動態內容：`animalPhoto`、`photoUnavailable`、`animalClue`、`dog/cat/bird/rabbit/otherAnimal`、`found/lost/sighting`、`regionValue/regionUnknown`、`recordedAt`、`active`、`checkedAt`、`source`、`reference`、`photoCardId`、`photoCredit`、`sourceLink/claimLink/photoCreditLink/photoLicenseLink`、四種 `empty*`、`loaded/moreHint/updated/autoRefresh`、`previousSuccess/noPreviousSuccess/connectionLost/offline/onlineResume`。`moreHint` 只在確實還有 cursor 時顯示，且搜尋僅涵蓋已載入的線索；時間與數量由目前真實資料提供。
- 設定頁 HTML 標題對應 `settingsPageTitle`；原字典的 `title` 對應資源的 `settings`；其他原鍵同名：`back/feedback/intro/category/bug/feature/other/message/hint/submit/sending/saved/invalid/conflict/waiting/support/promise/funds/records/payment/unavailable`。
- 作者的捐贈承諾、2026-12-04 作者所述 0、未確認幣別與後續金額、無可查驗文件及支付方式待確認均保持原意。`scopeDescription` 僅適用目前未包含原生地圖標註和其他 App 功能的照片卡頁；若主代理實際增減功能，須依該版本重新核實並更新八語，不可沿用過時說明。
- **來源資料不翻譯或重寫**：`card.title`、`description`、辨識特徵、來源名稱及署名、`claim.label` 原樣以安全文字顯示，維持原有 `lang`；此資源只翻介面。沒有確認的資料不補數字、地點、地圖能力、付款方式或捐贈證明。

## 整合與衝突交接

- 基於 `2f7237e63`，並依 `29a01aa29` 的返回改動逐段整合：照片卡用 `history.state` 保留搜尋、種類、區域、已載入頁數和捲動；五頁分批不變。設定頁保留直接進入的 fallback history、`popstate`、`beforeunload`、未送文字／非預設類別／待送保護與成功後清空。離開確認改用八語 `leavePrompt`。
- 照片卡 `app.js`／`index.html` 與設定 `settings.js` 是並行地圖、返回工作的衝突熱點。合併時保留主線後續地圖功能和新字串、篩選／地圖狀態，**不要整檔覆蓋**；地圖新文案必須補齊八語並按實際功能修正 `scopeDescription`。此分支不含地圖功能。
- 語言由兩頁的原生 `select` 供使用者選擇，首次採瀏覽器語言，選擇保存在同源 localStorage；回到 BFCache 或其他分頁更新時同步。切換時保留既有搜尋、篩選、表單、送件狀態，不重新讀取案件。來源文字、來源連結和圖片網址的既有安全判斷不變。
- `catalog.json` 是文字來源；隨版提供與其一致的 `catalog-data.js`，令頁面載入時不必另外非同步下載 JSON。修改字典後須重新生成 `window.StrayMapCatalog = <JSON>;` 並跑一致性測試。只用 `textContent` 或安全的 `placeholder` 設值，禁止將來源原文拼進 `innerHTML`。
- 真實 App 與地圖未驗、財務未連接；宣告金額的時間、作者來源和未知條件保留。翻譯未經母語審校。正式版須另跑 CI、安全檢查、主線回歸與本版產物 H 浮水印檢查。

## 隔離驗證

在此工作樹根目錄執行 `backend/tests/stray-map-i18n/run-tests.sh`。每次測試均先確認 `codex_2T` 和 ProjectsData UUID、實際 sparsebundle 掛載，並確認系統剩餘至少 20 GiB 加 1.5 GiB 的測試預算，並執行 `project-storage check --required-gib 1.5`。使用本機現有 Node、Playwright 和 Chrome，無網路或正式資料；檢查八語鍵一致、每個插值參數一致、設定鍵涵蓋、語系判定、缺參數拒絕、作者陳述及在 320/1280 px 上用純文字 DOM 顯示含惡意 HTML 和 4,000 字的合成字串。另以本機合成 API 測試真實照片卡與設定頁的 390/1280 px、八語、空資料／斷線、回饋錯誤與重送、來源原文、返回與離頁保護、五頁分批和捲動還原；長字串注入測試使用隔離 fixture。未在正式站或原生 App 驗收。翻譯未經母語審校，需在主版面結合上下文確認。

本次在 simulator-manager 的 GUI 租約內，以 `run-tests.sh` 完成 9 項及 `run-navigation.sh` 完成既有 32 項，均使用本機合成資料；未做 Android／iOS 原生返回驗收。`navigation.cjs` 僅補靜態八語資源路徑並固定測試語系為繁中。

代表畫面以合成案件在 390／1280 px 目視核對：泰文照片卡與越南文設定；照片服務在測試中故意阻斷，因此照片顯示缺圖狀態，不作真實照片驗收。可設 `STRAY_I18N_EVIDENCE_DIR=/絕對路徑` 保留同一測試截圖。
