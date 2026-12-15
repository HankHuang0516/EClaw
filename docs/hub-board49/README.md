# 看板 #49 假資料試畫截圖

卡片明細附件縮圖（本機 localhost 假資料，未連正式站）：

- `board49-390-light.png.b64` — 390 淺色
- `board49-390-dark.png.b64` — 390 深色
- `board49-1280.png.b64` — 1280
- `board49-uploaded-1280.png.b64` — 真的用 hub-task 上傳兩張圖之後的卡片明細（本機假資料、全域 express.json() 在前）

附件功能上線前先以 base64 放在 PR 分支（看板 #49 完成條件）；解碼：`base64 -d <檔名>.png.b64 > <檔名>.png`。
附件功能合併部署後，截圖改直接附在任務卡上，這個目錄可移除。
