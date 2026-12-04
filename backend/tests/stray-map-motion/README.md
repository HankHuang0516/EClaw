# 縮圖點選動畫：隔離交接

此提交只提供獨立顯示元件和合成試件，**沒有接到正式網站、沒有實際地圖資料或正式圖磚**。動畫延續 Hank App 美學的安靜白底、內容優先和清楚選取；縮圖與展開照片均保留原圖比例，未使用真實動物照片。

## 地圖接線

在真正地圖容器載入 `marker-motion.css`、`marker-motion.js`，該容器須為 positioned containing block（例如 `position:relative`），控制自身裁切和高度。現有地圖組件保有座標投影、群聚／縮放、背景、資料更新與詳情業務邏輯。最小介面：

```js
const motion = StrayMapMarkerMotion.create(mapRoot, {
  panel: '照片詳情', close: '收合照片詳情', view: title => `查看 ${title}`
});
const marker = motion.register({title, subtitle, photoUrl});
marker.style.left = `${verifiedPixelX}px`;
marker.style.top = `${verifiedPixelY}px`;
markerLayer.append(marker);
// 回傳的是 button；click／Enter／Space 選取，再點切換或收合。
// 在畫面移除、撤回或到期時立即清除，重新繪製前也要先清除：
motion.clear();
// 地圖卸載時釋放事件監聽與 panel：
motion.destroy();
```

`labels` 可省略，預設為繁中；其他語言由宿主提供。`clear()` 在重繪時收合並移除所有註冊標記；`collapse()` 只收合目前內容。容器要保留元件附加在 `mapRoot` 的 panel，不要對整個 root 執行 `replaceChildren()`；只更新 marker layer。使用一般事件監聽，不會自動改變地圖座標或觸發縮放。滑動大於 8px 不當成空白點擊；其他 map 的手勢仲裁仍需整合測試。

**安全邊界：**本元件不讀取 API、不驗證案例／座標／圖片，也不允許它來判定安全。宿主必須先由可信後端確認公開、未撤回未過期、確實可公開的精確座標、非敏感位置、合法已驗證圖片 URL 與文字，並在資料變更時同步清除。`photoUrl` 會直接交給瀏覽器讀取；宿主必須以正式媒體來源白名單和 CSP 限制，避免任意追蹤網址或私有資料。**概略區域沒有可畫點的座標，不可生成圖釘。**圖片失效、地圖群組、真實資料權限、來源連結／多圖、真實 App 同步仍由主線整合後驗收。

## 重跑及證據

靜態：`node --check backend/public/AiHankApps/stray-map/marker-motion.js && node --check backend/tests/stray-map-motion/browser.cjs && git diff --check`。

瀏覽器測試需既有 Playwright 與 Google Chrome，經 simulator-manager `enable`、`guidance` 後在 GUI 租約下執行，命令（證據目錄必須是絕對路徑）：

```sh
NODE_PATH=/Users/hank/Desktop/Project/EClaw/backend/node_modules node backend/tests/stray-map-motion/browser.cjs /絕對路徑/私有證據目錄
```

測試啟動 loopback-only 合成頁面，不存取真實來源、不寫入正式資料；測 1280px 與 390px 瀏覽器視口、縮圖解碼與邊界、展開、收合、連續切換、鍵盤、拖曳、觸控、減少動態效果、清除和無外部請求。手機視口／觸控模擬不是手機模擬器、實機或原生 App 驗收。

本次 GUI 租約測試與桌面／手機截圖見 `/Volumes/ProjectsData/portfolio-private-staging/stray-map-marker-motion-20261204/`；截圖只包含合成繪圖及合成位置。人工 UI/UX 程式碼審查重點：使用單一元件與 CSS 命名空間避免重複；DOM 僅以 `textContent` 填文案；註冊／移除有明確清理；只更新被選取的標記並避免動畫計時器堆積。正式整合後仍需測實際地圖容器、CSP、可用性與 UI 的完整生命週期。
