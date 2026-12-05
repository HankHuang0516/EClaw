# 浪浪地圖 dot 照片 API

照片入口支援全球來源的拾獲與目擊線索，保留來源地語言、時間精度及概略區域。既有 King County Found animals 送件格式仍支援。dot 用既有 GitHub OIDC 工作負載身分。唯讀和送件各有自己的工作流程、受眾及簽章用途。每次從正式鎖定的提交建立新的執行，GitHub 自動簽發權杖，舊執行的重跑無法開通交接。舊文字回執可讀，舊文字新增入口關閉。

基礎路徑 `https://api-production-8bc1.up.railway.app/external-intake/v1`。

### nØkill Network 來源候選

`nokill-source.cjs` 對官方免登入 MCP 的 `search_lost_found`／`get_pet` 僅接受美國犬貓拾獲公告、可核對的來源原案連結與該案圖片。公告發佈時間不是拾獲時間；未知的時間與照管狀態維持未知。照片卡顯示 The nØkill Network 與原案連結，不複製私人敘述或聯絡資料。

`nokill-refresh.cjs` 每五分鐘依到期順序最多檢查 45 筆；來源查詢間隔至少四秒，保留對方每網路位址每分鐘 30 次限制的餘裕。每筆重新核對來源、區域、圖片網址和原圖 SHA；來源明確下架即隱藏卡片和圖片，查詢失敗或圖片變更不延長 15 分鐘效期，已過期或撤回不自動復活。上述節流僅以單一後端實例計算，容量約為每 15 分鐘最多 135 筆，無法支援一萬筆同時保持即時；擴充前需重新設計批次核對與跨實例限流。來源要求顯示來源名稱、連回每個原案，並移除來源不再提供的公告。來源授權展示照片，但目前未核實其條款明確允許另存 Flickr；不得將「展示授權」記為另存授權。

### Mission Museaux 來源候選

`museaux-source.cjs` 僅接受 Mission Museaux 公開查詢中有個案連結及來源圖片的法國犬貓拾獲公告，並以法國官方 `geo.api.gouv.fr` 的完整查詢結果判定粗區域；同名跨區、未知或結果可能被截斷時不受理。公開內容採法文通用說明、來源名稱及連結，不複製個人敘述、聯絡資料或精確地點，拾獲時間和照管狀態未知時不猜測。

`museaux-refresh.cjs` 每五分鐘最多逐筆檢查 30 筆，查詢間隔四秒；來源不再公開時隱藏，查詢失敗、地區變得不明或圖片內容變更時不延長 15 分鐘效期。此單實例配置每 15 分鐘至多處理 90 筆，未解決大量即時案件及跨實例節流。來源可包含由其他網站轉載的公告；來源可供公開查詢不代表已核實照片可另存 Flickr。

| 操作 | 路徑 | 回應 |
| --- | --- | --- |
| 唯讀探測 | `GET /photo-status` | `200`、`DOT_PHOTO_V1` 和 `PRIVATE_UPLOAD_V1` |
| 開通交接 | `POST /photo-handoffs/:id/open` | 送件工作簽章，`201` 開通一次交接 |
| 傳送照片和證據 | `PUT /photo-handoffs/:id/content` | 使用一次性交接證明，`202 CHECKED_PRIVATE` |
| 完成送件 | `POST /photo-handoffs/:id/commit` | 同一送件工作簽章，`201` 自動公開，`200` 原案重送 |
| 讀交接結果 | `GET /photo-handoffs/:id` | 使用一次性交接證明，傳回本次回執及結果 |
| 讀歷史回執 | `GET /photo-receipts/:id` | 唯讀工作簽章，`PUBLISHED`、`EXPIRED` 或 `WITHDRAWN` |
| 讀取總數 | `GET /photo-stats` | 唯讀工作簽章，分開回傳受理、Flickr 已存、處理中、未確認、可見及撤回數 |
| 公開卡片 | `GET /photo-cards` | 僅列目前有有效在案證據的卡片 |
| 公開圖片 | `GET /photo-media/:id` | 已清除 metadata 的 JPEG。到期或撤回回 `404` |

唯讀工作的 audience 是完整 `/external-intake/v1/photo-status` URL，送件工作的 audience 是完整 `/external-intake/v1/photo-tips` URL。伺服器再核對各自的工作流程檔案、GitHub 擁有者身分、執行事件及鎖定的提交。照片送件不設每小時一件及累計十件的限制。

照片卡每頁最多十筆。收到非空 `nextCursor` 時，以 `GET /photo-cards?cursor=<nextCursor>` 讀下一頁，直到 `nextCursor` 為 `null`。每頁重新核對目前有效期限，已撤回或到期的案件不顯示。

## dot 傳送合格案件

已核實的 manifest 本機模式：

```sh
node tools/stray-map-pilot/dot-photo-client.cjs --submit-verified /private/MANIFEST.json ACTUAL_DEPLOYED_WORKFLOW_SHA
```

使用已登入的 GitHub CLI，manifest 為僅本機帳號可讀的普通檔案。程式先檢查資料、選擇新交接，再觸發新的送件工作。GitHub 不接收照片或案情。Dot 有原始資料時，也可用既有 GitHub 連線和 HTTP 等價操作。

1. 生成隨機 16-byte 交接 ID 和 32-byte 交接證明，各以小寫 hex 表示。以正式部署所指定的完整 commit SHA 建立分支 `dot-photo-submit/v1/ID.SECRET_HASH.CONTENT_HASH`。其中 `SECRET_HASH` 是交接證明的 hex 字串之 SHA-256，`CONTENT_HASH` 是交接證明的原始 32 bytes 串接完整 JSON 請求 bytes 後的 SHA-256。分支上只有交接 ID 與校驗值。
2. 送件工作憑簽章開通交接。以 `X-Photo-Handoff-Proof` 帶交接證明，等待交接查詢顯示 `OPEN`。交接開通後四分鐘內可用。傳送同一份 JSON bytes，使用 `Content-Type: application/json`，`Idempotency-Key` 等於私有穩定 `recordKey`。
3. 收到 `CHECKED_PRIVATE` 代表格式、來源與照片通過，仍在私有交接區。送件工作隨即完成獨立簽章確認。保留回執 ID 供讀回與撤回。若透過同一份資料重送，正式案件沿用原 ID。結果未確認時，先讀這次交接結果。同時最多三個未完成交接，完成後立即釋出容量，交接結果仍可在原時限內讀取。
4. 撤回以同一方式形成新的交接，JSON 僅含 `{"withdrawId":"PHOTO_RECEIPT_ID"}`。完成後回執仍可讀，公開圖片停止提供。

當正式伺服器啟用 Flickr 儲存時，回執的 `photoStorage` 顯示 `provider: "flickr"` 和上傳狀態。`PENDING` 或 `UPLOADING` 表示仍在處理，`STORED` 表示 Flickr 確認儲存。`UNCERTAIN` 表示上傳結果未確認，需先核對 Flickr 再處理，避免重試產生重複照片。撤回前尚未開始上傳的工作為 `WITHDRAWN`。客戶端會在交接時限內等待上傳結果，時限屆滿則回傳最後收到的狀態及回執。只把 `STORED` 計入 Flickr 已上傳數。

送件封套包含三部分：

- `tip` 是既有 v3 文字案格式，`photos: []`。此入口把照片放在獨立的 `photo` 欄位。
- `sourceEvidence` 含 `status: ACTIVE`、`checkedAt`（UTC ISO 毫秒）、`caseUrl`（核准資料集的個案 API）和同一 `recordKey`。簽章工作承諾已向可信來源核實在案；伺服器核對來源、範圍與時效，證據超過十五分鐘或來自未啟用來源即拒收。
  - `caseUrl` 可使用官方個案 API 的 Socrata `:id`，例如合成網址 `https://data.kingcounty.gov/resource/azpa-gwmk/row-abcd-efgh.ijkl.json`。Dot 應核對個案 API 回傳同一筆紀錄，再填入查核結果。`recordKey` 照既有規則從 `impound_no` 產生。網址只接受指定 HTTPS 網域及該資料集的單筆路徑，省略查詢參數及 fragment。
- `photo` 含 `content`（原始影像的標準 base64，原始 bytes 至多 5 MiB）、`mime`、`sha256`、`rights` 和 `verification`。權利記錄需有 `license`、公開署名 `credit`、私有 `permissionUrl`、允許公開的 `creditUrl`、`permitsRedaction: true` 和 `creditApprovedForPublic: true`。允許 `EXPLICIT_PERMISSION`、`CC_BY_4_0`、`CC0_1_0`。驗證記錄需有 `recordKey`、`originalSha256`，並確認 `originalCapture`、`sameAnimalConfirmed`、`animalRecognizable`、`noFacesOrPlates`、`noPersonalData`、`noSensitiveVisualLocation`。證據連結不由伺服器代抓。

全球來源可在 `tip.source` 填寫穩定的 `publisherId`、`datasetId`、`recordKey`，以來源組合與案件鍵去重。`sourceEvidence.caseUrl` 填可核實案件的 HTTPS 網址，`checkedAt` 是本次來源核對時刻。`tip.location` 填國別與概略行政區，`tip.observation` 保留實際可知的日期或時間精度。無法確認仍有效或不具可用概略區域時暫不送件。`tip.display` 以來源地語言撰寫公開資訊，避免放入個資或敏感位置。`photo.rights` 可填 `null`，也可沿用既有權利紀錄格式。來源狀態與照片符合案件的查核由送件者執行，伺服器不代抓來源。

農業部資料可由 `tools/stray-map-pilot/moa-source.cjs` 轉換。該轉換只保留資料列中明確出現的拾獲縣市，並把公開收容編號與官方認領查詢入口放進卡片。`sourceEvidence.photoUrl` 私下記錄官方圖片網址。服務每五分鐘重新查詢農業部 API，只有仍為開放狀態、案件鍵、拾獲縣市及圖片網址一致的案件會延長有效期限。來源中斷、資料缺席、重複鍵、照片變更或已撤回的案件不會被該次查詢延長。

## 同一則照片卡的案情欄位（隔離候選）

照片封套可另帶 `publicDetails`。`features` 使用程式列出的[辨識特徵代碼](../tools/stray-map-pilot/photo-contract.cjs)，例如 `BLACK_COAT` 和 `WHITE_CHEST`，最多五項。Dot 只填已核實可公開的特徵。`publishCaseLink: true` 表示 Dot 已核實指定的 Socrata 單筆原案可安全連出。若原案連結會曝露私人資料或敏感位置，填 `false`。`claimMethod` 使用 `KING_COUNTY_LOST_PET` 顯示官方認領說明，無可核對的指引時填 `null`。來源連結和認領連結取自既有來源政策及程式固定路徑。這些欄位使用固定選項。

既有匿名 `/photo-cards` 會用同一回執 ID 傳回 `description`、`identifyingFeatures`、`caseStatus`、`source`、`claim`，與原有照片、署名、拾獲日期和概略區域並列。案況與查核時間取自受理的在案證據。來源資料署名與照片署名分開。舊封套仍可送件，欠缺的辨識特徵、原案連結與認領指引留空。相同案件經最新來源查核可更新公開欄位並沿用原回執。這是同一 API 的欄位增補，正式 SHA 與既有手機 App 顯示須分別驗收。

簽章驗證後才進入資料與照片檢查。通過即以同一交易保存案件、照片、回執與期限，無人工審查步驟。伺服器沿用既有影像安全檢查並重新編碼，公開位置只顯示概略區域。完整來源證據、授權憑據與穩定鍵留在私有儲存。有效時間最長十五分鐘。同案具重新核對的有效證據可延長期限並保留原 ID。撤回後需由新的權限規則另行處理，重送無法復刊。歷史文字件各自保留原回執。

## 合成驗證及正式來源

```sh
bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh publish
```

使用既有 Linux／amd64 Node 發布測試映像、隔離 PostGIS、合成簽章與本機自製圖。驗證同案重送、同日雙案件、來源證據過期、跨用途拒收、照片授權、去 EXIF、既有影像安全檢查、粗區域卡片及照片失效。正式線上驗證只用 `GET`。

King County 的資料集仍需從可信資料核對每案在案狀態與逐張照片再發布憑據。Dot 日常海巡的 API 查詢照既有方式執行，只有合格資料進入上述寫入路徑。公開 API、正式 App 畫面及 Hub 的驗收各自獨立。 [來源資料集](https://data.kingcounty.gov/api/views/azpa-gwmk)
