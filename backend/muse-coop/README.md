# Muse coop points backend (board #937, fake data)

Spec: qa-playbook `commander/seat` `docs/commander/projects/muse-coop-20261224.md`.
Boundaries: no group creation/joining, no fees, no payment signup, no external
posting, no new credentials, no real member data. Public repo: fake data only.
Router is NOT mounted and must not go live until transactional persistence,
cross-process atomicity, login method (Hank G) and Dot review are done.

Point values (Hank 2026-12-24, config `DEFAULT_CONFIG`, not hard-coded):
join 30, monthly +30, submission cost 10, approved feedback +3.
Name: Muse 共好圈 (unofficial, not affiliated with Meta). Member panel cancelled (Hank 2026-12-24): backend only; public leaderboard is board #945, private records are not public.
Whether unused points accumulate: pending Hank decision (`accumulate: null`).

- `points.js` — append-only ledger (single type-aware reversals; reserve
  reversal cancels the submission in the same transaction), trusted work
  registry, feedback pending until approved, unique submission/FIFO queue,
  review tasks completed only with approved-feedback evidence, reconciliation
  halt + controlled resume, self/mutual flags with owner appeal,
  serialize/restore rebuild, member self-view with pending feedback.
- `router.js` — member points lookup (401/404/403 policy), not mounted.
- Tests: `node backend/tests/muse-coop-points.test.js` — eight spec scenarios
  plus Dot regression counterexamples R1-R46 (55 cases). A submission is
  published by muse-1 (or the deputy) alone; feedback count and queue order do
  not matter (2026-12-24). CI runs this file too.
- `links.js` — comparable form of a post link, to spot the same post sent twice.
- `store.js` — one action = one PostgreSQL transaction (tables `muse_coop_*`).
- `accounts.js` — member ↔ platform account registry and the verification
  record behind every feedback award (rules v24, 2026-12-30, board 1374). Tests:
  `tests/jest/aihankapps-coop-accounts.test.js`, also run on real PostgreSQL in
  `.github/workflows/muse-coop-postgres-ci.yml`.

## 回饋給點（規章 v24，看板卡 1374）：給 muse-1 的 API

一則合格回饋 +3 點＝作品底下真的留言，加上把那篇連結貼回社團回報，不用截圖。核對者點進作品親眼看留言，看不到就不給點。留言寫得好不好不是條件。
新人放行就先給 30 點，三題一週內補完；`kind=join` 漏填 `questionsPending` 一律當還沒補齊，歷史補登已補齊者明寫 `questionsPending:false`。沒填名稱、漏填或明寫不同意 `displayNameConsent`（只有明寫 `true` 才公開名字）用代號顯示、一樣記點上總榜、不擋入社；明寫 `rulesAgreed:false`／`ageConfirmed:false` 不入社，漏填記為未確認。逾期未補點數凍結：不能加點、扣點、核准投稿（凍結前送出的投稿保留原位，補齊後再審），判斷看記帳時間不看填的事件時間；真正歷史已核准補登要先打 `POST /approval-receipts` 登記可信核准回執（`receiptId/memberId/kind/eventId/approvedAt/source/reason`，核准須在入會與事件之後、期限之前），記帳只帶 `historicalApproval:{receiptId}`；回執綁會員與事件、持久保存、用過作廢不可重用，任意日期加任意字串不算憑證。補齊打 `POST /members/<id>/questions-complete`（`reason` 必填，`at` 非法、晚於可信核對時間或早於入會時間會被擋）自動恢復，不踢人。既有未補者重設期限打 `POST /members/<id>/questions-deadline`（`dueAt`＋`reason`）。
網址前面都是 `https://eclawbot.com/api/aihankapps/hub/coop-admin`，帶中樞通行碼（`Authorization: Bearer …`）。

`POST /feedback`（只有 muse-1）：核對完就送，一次做完「登記帳號、記核對紀錄、+3」。

| 欄位 | 填什麼 |
|---|---|
| `memberId` `workId` `commentId` | 社員編號、投稿編號、社團那則回報留言的編號（同一則重送不會重複給） |
| `sourceUrl` `occurredAt` | 社團那則回報的連結、回報時間（`2026-12-25T10:00:00+08:00`） |
| `platform` `account` | 回報寫的平台（threads／ig／fb／youtube／tiktok／other）和帳號名稱，不要貼連結 |
| `previousAccount` | 回報寫「舊帳號 → 新帳號」時才填舊的那個 |
| `commentText` | 回報貼的留言原文 |
| `method` | 不用填，固定 `link`＝點進作品連結看到；填別的會被擋 |
| `seenAccount` `seenText` | 自己點進作品親眼看到的帳號和留言，必填，伺服器會跟回報比對；看不到就不要送，不給點 |
| `workUrl` | 那篇作品的連結，必填，須與原投稿登記的連結同一篇；缺連結回 `work_link_required`、對不上回 `work_link_mismatch`、原投稿沒登記回 `work_link_missing` |
| `reason` | 給點理由 |

不給點時回 `error` 代碼和 `message` 白話原因，點數不動。常見的：`evidence_incomplete` 少東西、
`account_mismatch`／`text_mismatch` 對不上、`account_belongs_to_other` 帳號是別人的、`account_renamed` 要用新名字、
`comment_not_seen` 點進去看不到留言、`already_reviewed` 同一篇算過、`self_review` 自己的作品、`daily_limit` 今天滿 10 則。

`GET /accounts?memberId=&platform=&account=`、`GET /feedback-checks?memberId=&workId=`：查登記和核對紀錄。
`POST /accounts/rename`（`memberId platform from to reason`）、`POST /accounts/status`（`platform account status reason`，
`active` 使用中／`disabled` 停用）。這四個 muse-1、值班、Mac 都能用。舊名會留著，別人不能拿去登記。
帳號、留言原文不進公開總榜。

## 改社員名稱：給 muse-1 的 API

總榜上看到的是「社員名稱」，不是平台帳號。名稱要改時打 `POST /members/rename`（muse-1、值班、Mac、Hank 都能用），三個欄位都要填：

```
curl -sS -X POST https://eclawbot.com/api/aihankapps/hub/coop-admin/members/rename \
  -H "Authorization: Bearer $HUB_KEY" -H 'Content-Type: application/json' \
  -d '{"memberId":"社員編號","displayName":"創始成員 02","reason":"原本的名稱是平台帳號，總榜不放帳號"}'
```

只改名稱，點數、帳號登記、流水都不動；稽核會記改前和改後。成功回 `before`、`displayName`，公開總榜最慢 1 分鐘後換成新名稱。

名稱 1～60 個字，不可以放網址，不可以跟別的社員一樣，也不可以是他登記的平台帳號（大小寫、`@` 不算不同）。
擋下時看 `message`；`display_name_is_account` 就用對方自己取的名稱，沒有就用「創始成員」加編號。
入會補登（`POST /backfill`，`kind=join`）第一次取名也會擋帳號。帳號通常是第一則回饋才登記，入會當下請自己先看一眼名稱是不是帳號。

## 誰能做什麼

| 身分 | 是誰 | 能做 |
|---|---|---|
| 執行 | muse-1，加上值班指定的一位代班 | 核可、給點、記入會和投稿、改名稱、記退出和再加入 |
| 值班 | 總指揮席位上現在那一位 | 全部看得到、改名稱、記退出、指定代班和核對人；不能給點 |
| 核對 | 值班指定，預設 muse-5 | 全部看得到，什麼都不能改 |
| Mac | `commander`、`console` | 全部看得到、改名稱、記退出、扣回點數、解除停核；不能給點 |
| Hank | 管理者登入 | 全部看得到、扣回點數、解除停核、指定代班；不能代替執行的人核可 |

指定代班或核對人：`POST /staff`（值班、Hank），只填要改的那一項，填 `null` 收回；現在是誰看 `GET /staff`。
```
{ "deputy": "muse-7", "reason": "muse-1 額度用完" }
```
代班不可以是 muse-1、現在的值班或核對人。每一筆會記下是誰核可的。

## 主辦人投稿

`POST /backfill`，`kind` 填 `host_submission`（執行的人）：
```
{ "kind": "host_submission", "workId": "投稿編號", "workUrl": "作品連結", "reason": "主辦人投稿",
  "sourceUrl": "社團那篇的連結", "occurredAt": "2026-12-26T00:28:00+08:00" }
```
不扣點、不上總榜，也不寫流水；之後社員去回饋，照一般投稿給 3 點。`occurredAt` 填社團刊出的時間，比它早的回饋不收。

社團那篇刪掉重發、作品還是同一個時，不要再登記一次，更正連結就好（執行的人）：`POST /submissions/投稿編號/source`
```
{ "sourceUrl": "社團新那篇的連結", "reason": "社團那篇重發" }
```
只改社團連結，作品連結、刊出時間、點數都不動；改前的連結留在 `sourceHistory`。同一個連結再送一次回 `duplicate: true`，不會多一筆。
社員的投稿不能這樣改（`not_host_submission`）；別篇用過的連結會回 `source_url_used`。

## 投稿：沒收的、重複的

- 沒收的一律回 409 和白話原因（`insufficient_points` 點數不夠、`not_active_member` 還沒入會或已退出、`reconcile_halt` 停核中）。
  什麼都沒有記，投稿編號也沒被佔，原因解決後用同一個編號再送就好。
- 每位社員一天最多 2 篇，台北時間 0 點換日，看 `occurredAt` 那一天；等著看的也算一篇，被退回、取消的不算。
  第三篇回 `daily_submission_limit`「今天已經投 2 篇了，明天再投」。主辦人投稿不受限。
- 退回過的編號不能再用（`submission_closed`），請換新的編號。
- `workUrl` 填作品本身的連結。同一篇 7 天內再投會先回 `same_link_recent`，什麼都沒記；確定要記，加 `"confirmSameLink": true` 再送一次。
  手機版、短網址、帶追蹤參數的都認得是同一篇。沒填 `workUrl` 照收，回覆裡會有 `reminder`。
- 自己的公開貼文，社員點進去能按讚、能留言，就可以投稿，個人臉書也可以。私密社團裡的、只給朋友看的、關掉留言的不行。
  `workUrl` 是共好圈社團裡的貼文會回 `work_url_in_group`，什麼都沒記。別的社團、臉書分享短網址（`/share/…`）看不出來，照收，回覆裡會有 `reminder`。
- 滿 7 天再投，換一個新的投稿編號（例如原編號加 `-2`）。同一個人在同一篇拿過點的，不會再給。

## 入會名稱

跟改名稱同一套檢查：1～60 個字、不放網址、不跟現在的社員同名、不是他登記的平台帳號。退出的人名字會空出來。

## 退出、移除

`POST /members/leave`（執行、值班、Mac、Hank）：
```
{ "memberId": "社員編號", "kind": "left", "reason": "自己退出社團" }
```
`kind`：`left` 自己退出、`removed` 被移出。名字當下從總榜拿掉（公開頁最慢 1 分鐘），排隊中的投稿取消，點數作廢（流水多一筆 `forfeit`），
之後每月不再加點，也不能再投稿和回饋。流水照留。送出前先確認編號；真的記錯人，先用下面的動作恢復，再請 Mac 扣回那一筆 `forfeit`，點數就還他。

## 退出後再加入

`POST /members/rejoin`（執行、值班、Mac、Hank；**被移出的人只有 Mac 和 Hank 能恢復**）：
```
{ "memberId": "原本的社員編號", "occurredAt": "2026-12-26T15:00:00+08:00", "reason": "重新申請，已放行" }
```
`occurredAt` 填重新放行的時間，沒填就是現在。恢復原本的編號和登記過的平台帳號，**點數從 0 開始**，不再送入會的 30 點；
離開期間和回來那個月的每月 30 點不補，下個月起照發。總榜的回饋點數也從 0 開始算。不在社團那段時間的投稿和回饋不收。
原本的名稱被別人用走時會回 `display_name_taken`，多填 `displayName` 換一個。
不要用 `kind=join` 重新記入會，會回 `member_left`。退出前的流水已經作廢，再扣回會回 `entry_forfeited`。

## 扣回點數、停核、解除

- 扣回：`POST /ledger/流水編號/reverse`，填 `reason`（Mac、Hank）。
- 對方點數不夠扣時回 `insufficient_balance_halted`，所有給點和核可先停下來。`GET /summary` 的 `unresolvedList` 看得到是哪幾筆。
- 解除分兩步：那一筆 `POST /ledger/流水編號/cancel-reverse` 取消（或等他點數夠了再扣一次），再 `POST /approvals/resume` 恢復。都要填 `reason`。
  管理總表上也有這兩個按鈕。
