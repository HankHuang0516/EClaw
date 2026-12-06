# 浪浪地圖網頁版的八語介面文字

`backend/public/AiHankApps/stray-map-i18n/` 放照片頁和設定頁共用的介面文字：繁體中文、簡體中文、英文、日文、韓文、泰文、越南文、印尼文，每種語言 86 個鍵。

- `catalog.json` 是唯一要改的地方。改完後重新產生 `catalog-data.js`，內容是 `window.StrayMapCatalog = <同一份 JSON>;`，頁面靠它一開始就有文字，不必另外下載。
- `i18n.js` 負責選語言和代入參數。鍵不存在、少給參數、參數型別不對都會直接丟錯；不認得的語言退回繁體中文。
- `language.js` 記住使用者選的語言（同源的 `localStorage`），第一次用瀏覽器的語言。換語言時頁面不重新讀資料。
- 地名不在這裡：國名用瀏覽器內建的 `Intl.DisplayNames`，縣市和地區名在 `stray-map/regions.js`。台灣的縣市有繁中、簡中和英文名，其他國家的地區用當地寫法。

只翻介面，不翻來源的內容。照片卡的標題、說明、特徵、來源名稱和認領連結的文字一律照原文、用純文字顯示，並保留原本的語言標記。任何文字都只用 `textContent` 或安全的屬性放進頁面，不拼進 `innerHTML`。

翻譯還沒有請母語者看過。

## 測試

`verify.cjs` 由 [`../stray-map-web/run-tests.sh`](../stray-map-web/run-tests.sh) 一起執行。它檢查八語的鍵與參數一致、`catalog-data.js` 和 `catalog.json` 相同、頁面用到的每個鍵字典都有而且字典沒有多餘的鍵、語言判定，以及把含有惡意標記和 4,000 個字的值放進每一句，在 320 和 1280 像素寬都只當文字顯示、不會橫向溢出。
