# 浪浪地圖 Web 八語文字資源：獨立交接

本提交只新增獨立資源與測試，不修改主代理的照片卡頁或設定候選，不包含正式掛載、語言切換 UI 或部署。依 2026-12-04 唯讀核對的照片卡頁與設定候選，涵蓋繁中、簡中、英文、日文、韓文、泰文、越南文、印尼文；每語 77 個鍵。八語以指南的語言清單為依據，並不代表已驗證原生 App 的八語用詞完全相同。

`catalog.json` 收錄頁面文案；`i18n.js` 可在瀏覽器使用 `window.StrayMapI18n`，也可供 Node 測試使用。鍵缺失、參數缺失或類型錯誤會報錯；未知語言回退繁中。繁／簡中文按語言標籤的文字系統或地區判定，英文／日／韓／泰／越／印尼按基本語言碼判定。

## 整合範圍與語意

- 照片卡頁 `pageTitle`、`appName`、`guide`、`settings`、`lead`、`download`、`scopeTitle`、`scopeDescription`、`latest`、`loading`、`searchLabel`、`searchPlaceholder`、`regionLabel`、`regionAll`、`animalLabel`、`animalAll`、`loadMore`、`footer` 對應 HTML 靜態文字和 placeholder。
- 動態內容：`animalPhoto`、`photoUnavailable`、`animalClue`、`dog/cat/bird/rabbit/otherAnimal`、`found/lost/sighting`、`regionValue/regionUnknown`、`recordedAt`、`active`、`checkedAt`、`source`、`reference`、`photoCardId`、`photoCredit`、`sourceLink/claimLink/photoCreditLink/photoLicenseLink`、四種 `empty*`、`loaded/moreHint/updated/autoRefresh`、`previousSuccess/noPreviousSuccess/connectionLost/offline/onlineResume`。`moreHint` 只在確實還有 cursor 時顯示，且搜尋僅涵蓋已載入的線索；時間與數量由目前真實資料提供。
- 設定頁 HTML 標題對應 `settingsPageTitle`；原字典的 `title` 對應資源的 `settings`；其他原鍵同名：`back/feedback/intro/category/bug/feature/other/message/hint/submit/sending/saved/invalid/conflict/waiting/support/promise/funds/records/payment/unavailable`。
- 作者的捐贈承諾、2026-12-04 作者所述 0、未確認幣別與後續金額、無可查驗文件及支付方式待確認均保持原意。`scopeDescription` 僅適用目前未包含原生地圖標註和其他 App 功能的照片卡頁；若主代理實際增減功能，須依該版本重新核實並更新八語，不可沿用過時說明。
- **來源資料不翻譯或重寫**：`card.title`、`description`、辨識特徵、來源名稱及署名、`claim.label` 原樣以安全文字顯示，維持原有 `lang`；此資源只翻介面。沒有確認的資料不補數字、地點、地圖能力、付款方式或捐贈證明。

## 導入建議

1. 同源載入資源，例如在初始化前先 `fetch('/AiHankApps/stray-map-i18n/catalog.json', {cache:'no-store', credentials:'omit'})`，檢查成功及 JSON 格式；搭配 `i18n.js` 建立 `const {t,locale}=StrayMapI18n.create(catalog, chosenLanguage)`。資源讀取失敗應呈現既有可恢復錯誤，不能假稱已切換語言。
2. `chosenLanguage` 可由使用者明確選擇，首次使用時才採 `navigator.language`；切換時更新 `document.documentElement.lang`、頁面標題、靜態文字、input placeholder、select 選項和所有動態狀態並重新渲染現有資料，保留搜尋／篩選與表單內容。八語選擇器的設計和主網頁整合由主代理完成；不要暗中假設已有選擇器。
3. 使用 `node.textContent = t('source', {value: originalLabel})`、`node.setAttribute('placeholder', t('searchPlaceholder'))` 等文字 DOM API。`t()` 回傳的是**原始純文字**，不做 HTML 轉義，禁止用 `innerHTML` 插入；URL、HTML 屬性與其他執行環境不接受來源文字。來源本身保留原字串，模板不做第二次插值。
4. 用 `Intl.DateTimeFormat(locale, ...)` 格式化真實時間和 `Intl.NumberFormat(locale)` 格式化真實數字，將結果作 `time/count/date` 參數傳入；不改 UTC 時間或猜測當地日期。只在已有時間或資料時組合狀態，保留斷線／成功／更多資料等分支。
5. 在主版本完成資源及整合後，重新對照最新 `app.js`、`index.html`、`settings.js` 的新增可見文字，做八語鍵值與插值核對、合成資料的手機／桌面真實 UI 及離線／空資料狀態測試。若不同 session 新增文案，本次靜態資源不自動包含。CI、管理中樞與正式產物 H 浮水印檢查仍在主代理發版流程。

## 隔離驗證

在此工作樹根目錄執行 `backend/tests/stray-map-i18n/run-tests.sh`。每次測試均先確認 `codex_2T` 和 ProjectsData UUID、實際 sparsebundle 掛載，並確認系統剩餘至少 20 GiB 加 0.25 GiB 的測試預算。使用本機現有 Node、Playwright 和 Chrome，無網路或正式資料；檢查八語鍵一致、每個插值參數一致、設定鍵涵蓋、語系判定、缺參數拒絕、作者陳述及在 320/1280 px 上用純文字 DOM 顯示含惡意 HTML 和 4,000 字的合成字串。版面是隔離測試 fixture，不能作為實際網頁整合驗收。翻譯未經母語審校，需在主版面結合上下文確認。
