# 客服信箱

寄到公開客服地址的信，由 Cloudflare 收下後做兩件事：先把整封信轉寄到擁有者的信箱，再把信的前 256 KB 簽章後送到中樞。中樞當場去掉個人資料，只存遮過的主旨和內文；原始信、寄件人、檔名、附件都不存。

| 檔案 | 內容 |
|---|---|
| `worker.mjs` | Cloudflare 上的收信程式 |
| `wrangler.toml` | 設定範本，沒有金鑰、沒有私人地址 |
| `../../backend/aihankapps-hub-support-mail.js` | 中樞收件、遮罩、存放 |
| `../../backend/tests/jest/aihankapps-hub-support-mail.test.js` | 兩邊的測試（全部是假信） |

## 第一次啟用的順序

1. 中樞先部署，並在伺服器設 `HUB_SUPPORT_MAIL_SECRET`（至少 32 個字元的亂數）。沒設之前收件口一律回 503，收件匣顯示「還沒接上」。
2. Cloudflare 建一個 KV（名稱 `support-mailbox-missed`）和這支 Worker：變數 `HUB_URL`，加密變數 `FORWARD_TO`（必須是 Email Routing 裡已驗證的地址）、`HUB_SUPPORT_MAIL_SECRET`（和伺服器同一個值），KV 綁定 `MISSED`，每小時的 Cron。
3. 等一次心跳，確認收件匣的 `sources.supportMail.ok` 是 `true`。
4. Email Routing 加一條規則：客服地址 → 送到這支 Worker。既有的規則和 DNS 都不用動。
5. 從外部信箱寄一封測試信：擁有者的信箱收到原信、收件匣出現遮過的一筆，兩邊都有才算完成。

要停用：把那條規則改成直接轉寄到擁有者的信箱。

## 不會繞圈

轉寄出去的信帶一個標記（`X-Eclaw-Support-Mailbox`）。如果擁有者的信箱又把它自動轉回客服地址，Worker 看到標記就停：不再轉寄，也不送中樞。擁有者自己寄來的信只送中樞，不轉寄回去。

## 壞掉時

- 轉寄失敗：錯誤交給 Cloudflare，它會請寄件的伺服器晚點再寄。
- 中樞收不到：擁有者照樣收到信，寄件人不會收到退信。Worker 只記下時間（保留 7 天），下一次心跳告訴中樞漏了幾封，收件匣會標 `complete: false`。
- 整支停掉：超過 3 小時沒有心跳，收件匣標 `stale: true`、`complete: false`，不會被當成「沒有人寫信」。
