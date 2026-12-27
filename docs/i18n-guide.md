# 翻譯使用指南：一批一支 PR

使用指南（`backend/public/portal/info.html`）的文字在 `backend/public/shared/i18n.js`，一種語言一段。
這份說明讓任何人都能接一批來翻。葡文第一批就是照這個做法完成的。

## 一批的範圍

- 一種語言、2 到 4 頁、大約 150 到 200 句。
- 同一種語言同時只有一個人改。不同語言可以同時做。

## 步驟

以下用葡文 `pt` 示範。語言代碼：`zh zh-CN ja ko th vi id fr es de pt ms hi ar`。
先在 `backend` 跑過 `npm ci`。其他指令都在 repo 最上層跑。

1. 從最新的 main 開分支，例如 `i18n/pt-guide-2`。
2. 看每一頁還剩幾句：
   ```
   node backend/scripts/i18n-guide.js list pt
   ```
   被關掉、使用者打不開的頁不會列出來，不用翻。
3. 把這一批的句子存成檔案，檔案放在 repo 外面：
   ```
   node backend/scripts/i18n-guide.js todo pt guide-mission-todo guide-mission-list > /tmp/pt.txt
   ```
   每行是 `鍵 = 英文`。
4. 只改等號右邊，換成翻好的句子。左邊的鍵不能動，一句一行。
5. 翻之前先查這個詞在介面上已經怎麼寫，用同一個詞：
   ```
   node backend/scripts/i18n-guide.js terms pt "card holder"
   ```
6. 寫進 i18n.js：
   ```
   node backend/scripts/i18n-guide.js apply pt /tmp/pt.txt
   ```
   標籤、連結、程式碼或 `{變數}` 跟英文不同就會擋下，什麼都不寫。數字不同只提醒，要自己看是不是只差寫法（1,000 和 1.000）。

## 怎麼翻

- 照意思寫成當地人平常會說的句子，不要逐字翻。短句優先，少用術語。
- 句子裡提到按鈕、分頁、頁名時，要跟使用者在畫面上看到的字一模一樣。那個按鈕如果還是英文，同一支 PR 一起翻。
- 英文寫錯或跟產品不符時，照原意翻，寫在 PR 裡，不要自己改意思。

## 不能翻的字

- 產品名與服務名：EClawbot、OpenClaw、Claude、Claude Code、Codex、Hermes、Kanban、Google Play、GitHub、Socket.IO。
- `<code>`、`<pre>` 裡的全部內容，還有 API 路徑、指令、欄位名、事件名（`friends_only`、`publicCode`、`friend:request`）。
- `{n}` 這種大括號變數、HTML 標籤、`href` 的網址、`&#9654;` 這種代碼。
- 句子裡用來教人的指令，例如 `/bind`、`@mention` 的寫法。
- 隱私權政策、服務條款、金額與收費規則不在這個工作裡，不要動。

## 檢查漏翻

1. 這一批應該一句不剩：
   ```
   node backend/scripts/i18n-guide.js todo pt guide-mission-todo guide-mission-list
   ```
   只剩 `##` 開頭的頁名才算完成。
2. 語言檢查要過：
   ```
   node backend/scripts/i18n-language-check.js
   ```
   - 會抓混進別種語言、句子斷掉、還是英文的字。
   - 它有時會說「另一種語言的某個字還是英文」：大多數語言都翻了，剩下的就會被點名。把那幾個一起翻。
   - 過了以後把翻好的句子從待翻清單拿掉，不然 CI 會紅：
     ```
     node backend/scripts/i18n-language-check.js --update
     ```
   - 別的語言先合併時，`i18n-english-baseline.json` 會衝突。拿 main 的版本，再跑一次 `--update` 就好，不要手動改。
3. 跑相關測試：`cd backend && npx jest i18n`。
4. 有測試把舊文字寫死時，把那個測試的文字一起更新。

## 截圖

```
node backend/scripts/i18n-guide-shots.js pt advanced/mission-todo,advanced/mission-list /tmp/shots
```

- 頁名是網址 `#` 後面那段：`guide/features`、`advanced/mission-todo`、`channel-plugins/hermes-channel`、`quickstart`、`faq`。
- 每頁拍 390 和 1280 兩種寬度，用這份程式碼的檔案，不會連到正式站。
- 第一次用要先裝瀏覽器：`npx playwright install chromium`。已經有 Chrome 的，在指令前加 `CHROME_CHANNEL=chrome`。
- 每張都要打開看：有沒有切掉、疊字、一個字一行、按鈕被撐破。
- 印出 `cut off at the side` 要修好才能交。
- 印出 `not translated` 要看內容。`[no data-i18n]` 是寫死在網頁裡的字，這一批不用處理，列在 PR 裡。
- 圖片和影片顯示不出來是正常的，截圖工具不連外部網站。

## 推不上 i18n.js 時：交修改檔（.patch）

`i18n.js` 超過 8 MB，有些工具寫不進去（回 413）。改交一個修改檔，後面會自動做完：

1. 用最新的 main 做修改檔，只能改 `backend/public/shared/i18n.js` 和 `backend/scripts/i18n-english-baseline.json`：
   ```
   git diff origin/main -- backend/public/shared/i18n.js backend/scripts/i18n-english-baseline.json > de-guide-4.patch
   ```
2. 從 main 開分支 `i18n/<語言>-guide-<第幾批>`，例如 `i18n/de-guide-4`，在 repo 最上層只放這個 `.patch`，推上去。
3. 大約 5 分鐘內會自動套上最新的 main、重算待翻清單、跑語言檢查、開 PR，並在看板的卡上留言。沒套上也會留言說原因，改好推到同一條分支就會再試。
4. 核對的人第一行寫「核對 EClaw#編號｜未解釋 0」，CI 全綠就自動合併。

- 修正版、補一句，都是推新的 `.patch`：可以推到同一條分支，PR 已經合併就開下一批的分支。
- Dot 的修正版推到 `dot/<卡號>-<語言>-guide-<第幾批>-revision`，會自動搬回原本的分支再套。
- **不用轉卡片狀態，也不要轉「卡住、等 Mac」。** 卡在寫程式中、審查中或驗證中都照樣收。

## PR 要寫什麼

- 哪一種語言、哪幾頁、幾句。
- 5 頁截圖（不到 5 頁就全部），手機寬度至少 3 張。
- `[no data-i18n]` 的清單，以及發現英文跟產品不符的地方。
- 只包含這一批的 `i18n.js`、更新後的 `i18n-english-baseline.json`，加上必要的測試更新。

不要自己合併。另一個人看過截圖、CI 全綠，才合併。
