# #1464 收支總覽（草稿）
- GET /api/aihankapps/hub/finance?month=YYYY-MM：原本正式登入＋伺服器明列的 HUB_OWNER_USER_IDS（逗號分隔、預設空白拒絕）。不是管理員角色本身，也不是 muse 通行碼。管理員設定由 Mac 在合併前核實；本 PR 不設定任何值。
- POST /api/aihankapps/hub/finance/ingest：既有 Mac console 收集器身分；schema:1、displayCurrency:TWD、generatedAt、sources、entries、coverage、allocations。依 id 與複合主鍵覆蓋，在同一交易寫入。coverage 逐來源＋月份為完整快照；該組未再送來的 entries／allocations 同交易刪除，未列組別不動。每筆需列對應 coverage；跨組移動舊 id 須列原組與新組，避免未列月份被修改。錯誤只回 section/index（從 0 起）/field，不回內容或金額。
- 金額字串與整數分；非 TWD 任意三碼大寫幣別使用原幣整數分乘匯率整數比例，正負對稱四捨五入到台幣分；退款、沖帳可為負數。未取得匯率時保留原幣，台幣 null；收入採扣完費用的淨額，收集器需以穩定記錄 ID 避免把商店、銀行同筆收入重複送入。共用費用只扣一次；參考分攤不進總計。
- 15 個 App ID 對照在 hub-finance-model.js 的 APPS（含 sleep-park、doomsday、chumen，總數依清單動態）；來源未送、沒有報表、沒有資料均不推定 0。正式零收支須有來源的明確 0 收入／支出，才收進折疊列。個別 App 無直接支出紀錄顯示 —，存在明確零元才顯示 0。已過月份 partial 稱「預估」，本月 partial 稱「還沒過完」。
- 只有隔離 fixture 標 fake:true，正式寫入拒絕此標記。
- 不含付款、轉帳、匯出或任何正式金額。
- 本機截圖/互動：node tests/browser/aihankapps-hub-finance.cjs（本機 Google Chrome；亦可設定 PLAYWRIGHT_CHROMIUM_EXECUTABLE；FINANCE_SCREENSHOTS 指定輸出位置）。所有網路請求限制本機，資料來自 tests/fixtures/finance-1464.cjs；正式站不會被呼叫。
- 本輪未實際使用 PostgreSQL、正式登入、Mac 收集器或真實金額。Mac Chrome 隔離畫面驗收已完成，截圖在 docs/design/1464-finance/（全是假資料）。
