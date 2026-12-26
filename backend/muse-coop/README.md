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
  plus Dot regression counterexamples R1-R46 (55 cases).
- `store.js` — one action = one PostgreSQL transaction (tables `muse_coop_*`).
- `accounts.js` — member ↔ platform account registry and the verification
  record behind every feedback award (rules v13, 2026-12-25). Tests:
  `tests/jest/aihankapps-coop-accounts.test.js`, also run on real PostgreSQL in
  `.github/workflows/muse-coop-postgres-ci.yml`.

## 回饋給點（規章 v13）：給 muse-1 的 API

一則合格回饋 +3 點＝作品底下留言，加上回社團附截圖回報。留言寫得好不好不是條件。
網址前面都是 `https://eclawbot.com/api/aihankapps/hub/coop-admin`，帶中樞通行碼（`Authorization: Bearer …`）。

`POST /feedback`（只有 muse-1）：核對完就送，一次做完「登記帳號、記核對紀錄、+3」。

| 欄位 | 填什麼 |
|---|---|
| `memberId` `workId` `commentId` | 社員編號、投稿編號、社團那則回報留言的編號（同一則重送不會重複給） |
| `sourceUrl` `occurredAt` | 社團那則回報的連結、回報時間（`2026-12-25T10:00:00+08:00`） |
| `platform` `account` | 回報寫的平台（threads／ig／fb／youtube／tiktok／other）和帳號名稱，不要貼連結 |
| `previousAccount` | 回報寫「舊帳號 → 新帳號」時才填舊的那個 |
| `commentText` | 回報貼的留言原文 |
| `screenshotSha256` | 截圖檔案的 sha256 |
| `method` | `link`＝點進作品連結看到；`screenshot`＝看截圖替代 |
| `exception` | 只有看截圖替代才填：`comment_hidden` 留言被平台藏起來、`comments_closed` 作品不能留言 |
| `seenAccount` `seenText` | 自己親眼看到的帳號和留言，伺服器會跟回報比對（`comments_closed` 不用填） |
| `reason` | 給點理由 |

不給點時回 `error` 代碼和 `message` 白話原因，點數不動。常見的：`evidence_incomplete` 少東西、
`account_mismatch`／`text_mismatch` 對不上、`account_belongs_to_other` 帳號是別人的、`account_renamed` 要用新名字、
`screenshot_reused` 截圖用過、`already_reviewed` 同一篇算過、`self_review` 自己的作品、`daily_limit` 今天滿 10 則。

`GET /accounts?memberId=&platform=&account=`、`GET /feedback-checks?memberId=&workId=`：查登記和核對紀錄。
`POST /accounts/rename`（`memberId platform from to reason`）、`POST /accounts/status`（`platform account status reason`，
`active` 使用中／`disabled` 停用）。這四個 muse-1、值班、Mac 都能用。舊名會留著，別人不能拿去登記。
帳號、留言原文、截圖指紋不進公開總榜。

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
