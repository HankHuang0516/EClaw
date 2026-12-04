# GitHub hosted Android 五筆抽查：合成候選

## 範圍與狀態

此候選以 `37edb6b27ba4e8b39aac0ea9c2ef5fc7f7a64081`（PR #5558 的八語與同源 bridge 候選）為基底，**未執行、未合併、未部署**。workflow 與程式僅接受程式產生的 50 筆合成資料，不讀取正式回執、不使用正式照片、不呼叫正式送件或建立／簽署 APK，不能作為 Hank 的正式每 50 筆抽查結果。

由於公開 EClaw repository 的 Actions artifact 可供有倉庫讀取權限者下載，workflow 只上傳自製合成示意圖的 Android 截圖與合成結果；不接收或上傳私人回執清單、實案截圖、帳號、金鑰或秘密。Playwright 在瀏覽器導覽前攔截合成圖片請求，禁止其他外站請求；資料 bridge 指向本機合成回應。localhost 只透過當次 emulator 的 adb reverse，結束後移除本次轉接，沒有對外監聽入口。

## 預期流程（尚未驗證）

1. `.github/workflows/stray-map-hosted-android-synthetic.yml` 對該 workflow 或 `hosted-android-synthetic.cjs` 的 PR 變更，以精確 paths 篩選 `pull_request`；另保留 `workflow_dispatch`。GitHub 通常要求 workflow 位於 default branch 才能手動 dispatch，因此新候選應由 PR 事件驗證，不能為執行而先合併。PR 預設 `GITHUB_SHA` 是合併測試 commit，輸出記錄該 SHA 並檢查指定基準是祖先；需以實際 run 驗證這個假設。若權限或 fork 政策阻擋，據實回報。
2. Runner 用公開 Git 以匿名方式取回當次 workflow revision，`permissions: {}`，不讀取 secrets，不建立任何憑證或存取角色。使用 GitHub hosted Ubuntu、Google Android SDK 與 emulator；若 `/dev/kvm` 不可讀寫，嘗試官方文件所述不受支援且緩慢的軟體模擬，並有執行時間上限。SDK／映像不可用、SDK 授權尚未接受或系統無法開機時直接失敗，不代為接受授權或變更 runner 安全權限。
3. 產生 50 個 `SYNTHETIC ONLY` 假資料，呼叫既有 `select-batch.cjs` 無放回抽 5 個，先記錄完整假批次與原選擇；每筆以 ID、區域＋種類、來源、標題、來源公開編號等不同方式篩選，驗證候選頁只找到目標且圖片解碼，在 emulator 取得螢幕截圖。任一筆失敗保留原 ID 與失敗狀態，不換樣本。單次 run 的抽樣結果在 artifacts 中，重新啟動整個 synthetic workflow 會產生新抽樣，不能當成延續同一正式抽查。
4. 使用 Android Chrome 的 DevTools socket；若 Chrome 不存在、首次設定或需互動、socket／CDP 不可用、視窗非前景等，失敗並記錄未驗證，不擅自登入、改裝置設定或跳過畫面判斷。真實裝置上的顯示仍需人工核對合成截圖；CDP 的 DOM／圖片解碼本身不是視覺辨認。
5. `always()` 只上傳該次已生成的 synthetic evidence，沒有就警示；途中失敗時已抽的合成五筆保留在 JSON，但若 runner 在生成抽樣前失敗則沒有抽樣證據。截圖／結果三日保留，頁面和資料完全合成。

上游 `express@4.21.2`、`playwright@1.60.0` 只鎖頂層版號，`npm install --no-package-lock --ignore-scripts` **未鎖傳遞依賴**；SDK 與 runner image 也可能更新。故此版可重跑設計不等於位元組可重現；通過供應鏈與鎖檔審查之前，不可宣稱依賴完全鎖定或 CI 已通過。第一次 hosted run `47332398052` 未通過 KVM 檢查；第二次 `47332829502` 判定需軟體模擬後，因 SDK 指令不在 PATH 停止，兩次都尚未啟動 emulator。第三次加入 runner 所提供 SDK 的明確路徑，結果需看實際 run。後續可準備小型、經審核的 lockfile 及固定 SDK 映像，再另行驗證；本次沒有在 Mac 下載或產生 lockfile。

## 正式五筆的必要邊界

現有私人 `random-batch-1-50.private.json` 和 `random-batch-51-100.private.json` 記錄各自五個已抽案例、批次範圍及當時統計來源，但本次唯讀檢查未找到其中載明的完整 50 個正式回執與逐筆可核對的正式來源。單靠公開照片卡是可見投影，不能證明完整收件批次，也不能以它靜默重建正式回執。抽到不再公開的案件，不能換另一筆充數。

若將來做正式抽查，需先由既有合法唯讀途徑在受控環境核對完整 50 筆正式回執及固定抽樣五筆，再決定如何在不披露個資、秘密、私人回執或真實截圖的前提下把核驗與證據帶到 runner；本候選**沒有**實作這個正式資料交接，也未授權把私人檔案當作 PR、workflow input、log 或 artifact 上傳。上游離線／樣本已撤回應如實報未通過，不補抽。原生 App、正式網域與全球完整資料均不在此驗證範圍。

## 官方法規格

- GitHub 官方 Linux runner 的 Android 硬體加速：[GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)。
- Android 官方無視窗模擬器：[emulator 命令列](https://developer.android.com/studio/run/emulator-commandline)。
- GitHub PR 路徑觸發與預設合併 commit：[workflow triggers](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)、[事件與 SHA](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)。
- Artifact 的存取邊界：[下載 workflow artifacts](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)。
