# 看板 #99 營運摘要預設收合截圖 (Hank #74)

Playwright harness (mock ops/summary, same shape as production) 實拍，PNG 以 .b64 附上（base64 -d 還原）。

- hub99-390-collapsed.png.b64 — 手機 390x844 第一眼：營運摘要收合，只留標題列「營運摘要 ▸ 展開」
- hub99-390-expanded.png.b64 — 390 展開後完整 5 行
- hub99-ipad1024-collapsed.png.b64 — iPad 1024x768 收合
- hub99-ipad1024-expanded.png.b64 — iPad 展開

實量：收合 ops 高 46px（390/1024 皆同）、toggle 可點面積 314x44 (390) / 940x44 (1024)、
展開 body 寬 314 (390) / 940 (1024)、橫向溢出 0、aria-expanded false→true→false、
鍵盤 focus+Enter 展開、Space 收合、重新整理回到預設收合（不記狀態）。
