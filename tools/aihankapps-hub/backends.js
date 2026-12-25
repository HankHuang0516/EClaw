'use strict';

// One entry per back-end that keeps its own database, outside the EClaw server's reach. Each has a small
// read-only script that runs inside that back-end's own container (`railway ssh`), where the database connection
// already exists. The script never prints a connection string or a row: only daily counts and totals come back.
//
// Every question is asked in its own READ ONLY transaction with a statement timeout, so nothing can be written and
// a slow table cannot hold the game's database. A question that fails is noted and the rest continue.
const { shellFor } = require('../aihankapps-gifts/lib/adapters/transport');

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

// Shared by every script. TODAY is the Taipei date the collector runs on; series stop at yesterday because today
// is not over, and start at the first day the table has (earlier days are not "zero", the table did not exist).
function prelude(today) {
  if (!ISO_DAY.test(today)) throw new Error('invalid_today');
  return `
const out = { series: [], facts: [], notes: [] };
const print = () => console.log('GIFT_RESULT ' + JSON.stringify(out));
const TODAY = ${JSON.stringify(today)}, DAYS = 400, DAY = 86400000;
const idx = iso => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY);
const iso = i => new Date(i * DAY).toISOString().slice(0, 10);
const midnight = i => new Date(i * DAY - 8 * 3600000);
const START = idx(TODAY) - DAYS + 1, SINCE = midnight(START);
const day = column => "(" + column + " AT TIME ZONE 'Asia/Taipei')::date::text";
let query;
async function ask(name, sql, params) {
  try { return await query(sql, params || []); } catch (error) { out.notes.push(name + '：讀不到'); return null; }
}
function series(app, metric, rows, firstDay, column) {
  if (!rows || !firstDay) return;
  const from = Math.max(START, idx(firstDay)), to = idx(TODAY) - 1;
  if (to < from) return;
  const values = new Array(to - from + 1).fill(0);
  for (const row of rows) { const i = idx(row.day) - from; if (i >= 0 && i < values.length) values[i] = Number(row[column || 'n']) || 0; }
  out.series.push({ app, metric, start: iso(from), values });
}
function fact(app, key, label, value, unit, order) {
  if (value !== null && value !== undefined) out.facts.push({ app, key, value: { label, value: Number(value), unit, order } });
}
// Weekly sign-up cohorts for the last eight full weeks. A cell is left out until every member of that week has
// reached that day, so a young week is not shown as a poor one.
const COHORT_WEEKS = 8, COHORT_DAYS = [1, 3, 7, 14, 30];
const thisMonday = idx(TODAY) - ((new Date(idx(TODAY) * DAY).getUTCDay() + 6) % 7);
const COHORT_SINCE = midnight(thisMonday - COHORT_WEEKS * 7), COHORT_UNTIL = midnight(thisMonday);
function retention(app, rows, basis) {
  if (!rows || !rows.length) return;
  const cohorts = rows.map(row => {
    const start = idx(row.week), cell = { start: row.week, size: row.size };
    for (const n of COHORT_DAYS) cell['d' + n] = start + 6 + n <= idx(TODAY) - 1 ? row['d' + n] : null;
    return cell;
  });
  out.facts.push({ app, key: 'retention', value: { label: '留存', basis, cohorts } });
}
const cohortSql = (people, personId, born, active, activeId, activeAt) => \`
  WITH cohort AS (SELECT \${personId} AS id, (\${born} AT TIME ZONE 'Asia/Taipei')::date AS d0 FROM \${people} WHERE \${born} >= $1 AND \${born} < $2),
       seen AS (SELECT DISTINCT \${activeId} AS id, (\${activeAt} AT TIME ZONE 'Asia/Taipei')::date AS d FROM \${active} WHERE \${activeAt} >= $1)
  SELECT date_trunc('week', c.d0::timestamp)::date::text AS week, COUNT(*)::int AS size,
    \${COHORT_DAYS.map(n => "(COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM seen s WHERE s.id = c.id AND s.d = c.d0 + " + n + ")))::int AS d" + n).join(', ')}
  FROM cohort c GROUP BY 1 ORDER BY 1\`;
`;
}

// The container's own pg client and DATABASE_URL (REBOUND, the 活字戰紀 server).
const PG = `
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : undefined });
  query = async (sql, params) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query('SET LOCAL statement_timeout = 20000');
      const result = await client.query(sql, params);
      await client.query('COMMIT');
      return result.rows;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
  };
  const close = () => pool.end();
`;
// Wishlist ships Prisma only.
const PRISMA = `
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  query = (sql, params) => prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    await tx.$executeRawUnsafe('SET LOCAL statement_timeout = 20000');
    return tx.$queryRawUnsafe(sql, ...params);
  }, { timeout: 30000 });
  const close = () => prisma.$disconnect();
`;
const wrap = (today, client, body) => `${prelude(today)}
(async () => {
${client}
  try {
${body}
  } finally { await close(); }
  print();
})().catch(error => { out.error = String((error && error.message) || error).slice(0, 200); print(); process.exitCode = 1; });
`.trim();

// ---- REBOUND：元素戰機 ---------------------------------------------------------------------------------------------------
// players (one per installed copy), runs (finished games), mailbox, play_purchases / app_store_purchases.
const rebound = today => wrap(today, PG, `
    const A = 'rebound';
    const born = await ask('玩家', "SELECT " + day('MIN(created_at)') + " AS first, COUNT(*)::int AS total FROM players");
    const first = born && born[0].first;
    fact(A, 'playersTotal', '玩家總數', born && born[0].total, '人', 10);
    series(A, 'newUsers', await ask('新玩家', "SELECT " + day('created_at') + " AS day, COUNT(*)::int AS n FROM players WHERE created_at >= $1 GROUP BY 1", [SINCE]), first);
    const runs = await ask('對局', "SELECT " + day('created_at') + " AS day, COUNT(*)::int AS n, COUNT(DISTINCT player_id)::int AS players FROM runs WHERE created_at >= $1 GROUP BY 1", [SINCE]);
    series(A, 'plays', runs, first);
    series(A, 'activeUsers', runs, first, 'players');
    const recent = await ask('近期活躍', "SELECT (COUNT(DISTINCT player_id) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days'))::int AS d7, COUNT(DISTINCT player_id)::int AS d30, COUNT(*)::int AS runs30 FROM runs WHERE created_at >= NOW() - INTERVAL '30 days'");
    fact(A, 'active7d', '近 7 天有玩的玩家', recent && recent[0].d7, '人', 20);
    fact(A, 'active30d', '近 30 天有玩的玩家', recent && recent[0].d30, '人', 21);
    fact(A, 'runs30d', '近 30 天完成的對局', recent && recent[0].runs30, '局', 22);
    // Google: purchase state 0 is "purchased". Apple: sandbox receipts are left out.
    const bought = "(SELECT player_id, created_at FROM play_purchases WHERE google_purchase_state = 0 UNION ALL SELECT player_id, created_at FROM app_store_purchases WHERE lower(environment) <> 'sandbox') AS bought";
    series(A, 'purchases', await ask('內購', "SELECT " + day('created_at') + " AS day, COUNT(*)::int AS n FROM " + bought + " WHERE created_at >= $1 GROUP BY 1", [SINCE]), first);
    const paying = await ask('付費玩家', "SELECT COUNT(*)::int AS n, COUNT(DISTINCT player_id)::int AS players FROM " + bought);
    fact(A, 'purchasesTotal', '內購筆數（累計）', paying && paying[0].n, '筆', 30);
    fact(A, 'payingPlayers', '付費過的玩家', paying && paying[0].players, '人', 31);
    series(A, 'mailSent', await ask('信件', "SELECT " + day('created_at') + " AS day, COUNT(*)::int AS n FROM mailbox WHERE created_at >= $1 GROUP BY 1", [SINCE]), first);
    series(A, 'mailClaimed', await ask('領取', "SELECT " + day('claimed_at') + " AS day, COUNT(*)::int AS n FROM mailbox WHERE claimed_at >= $1 GROUP BY 1", [SINCE]), first);
    const waiting = await ask('待領信件', "SELECT COUNT(*)::int AS n FROM mailbox WHERE claimed_at IS NULL AND attachments <> '{}'::jsonb AND (expires_at IS NULL OR expires_at > NOW())");
    fact(A, 'mailWaiting', '還沒領取的禮物信', waiting && waiting[0].n, '封', 40);
    retention(A, await ask('留存', cohortSql('players', 'id', 'created_at', 'runs', 'player_id', 'created_at'), [COHORT_SINCE, COHORT_UNTIL]), '註冊後第 N 天當天有完成一局');
`);

// ---- 活字戰紀：雙城烽火 and 巔峰之戰 (one server, one database) ------------------------------------------------------------
// 雙城烽火: players + score_submissions (its leaderboard), the shared mailbox. 巔峰之戰: summit_battle_history.
// Sign-in sessions keep only the latest per device, so they can say who signed in lately but not a daily history.
const summit = today => wrap(today, PG, `
    const D = 'typeforge-twin-cities', S = 'summit-battle';
    const born = await ask('雙城玩家', "SELECT " + day('MIN(created_at)') + " AS first, COUNT(*)::int AS total FROM players");
    const first = born && born[0].first;
    fact(D, 'playersTotal', '排行榜玩家總數', born && born[0].total, '人', 10);
    series(D, 'newUsers', await ask('雙城新玩家', "SELECT " + day('created_at') + " AS day, COUNT(*)::int AS n FROM players WHERE created_at >= $1 GROUP BY 1", [SINCE]), first);
    const scores = await ask('雙城成績', "SELECT " + day('submitted_at') + " AS day, COUNT(*)::int AS n, COUNT(DISTINCT player_id)::int AS players FROM score_submissions WHERE submitted_at >= $1 GROUP BY 1", [SINCE]);
    series(D, 'plays', scores, first);
    series(D, 'activeUsers', scores, first, 'players');
    const recent = await ask('雙城近期', "SELECT (COUNT(DISTINCT player_id) FILTER (WHERE submitted_at >= NOW() - INTERVAL '7 days'))::int AS d7, COUNT(DISTINCT player_id)::int AS d30 FROM score_submissions WHERE submitted_at >= NOW() - INTERVAL '30 days'");
    fact(D, 'active7d', '近 7 天有送出成績的玩家', recent && recent[0].d7, '人', 20);
    fact(D, 'active30d', '近 30 天有送出成績的玩家', recent && recent[0].d30, '人', 21);
    retention(D, await ask('雙城留存', cohortSql('players', 'id', 'created_at', 'score_submissions', 'player_id', 'submitted_at'), [COHORT_SINCE, COHORT_UNTIL]), '第一次上榜後第 N 天當天有送出成績');

    const accounts = await ask('帳號', "SELECT product, COUNT(DISTINCT account_id)::int AS n FROM summit_device_bindings GROUP BY 1");
    const signedIn = await ask('登入', "SELECT product, (COUNT(DISTINCT account_id) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days'))::int AS d7, (COUNT(DISTINCT account_id) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days'))::int AS d30 FROM summit_auth_sessions GROUP BY 1");
    for (const [app, product] of [[D, 'dual-city'], [S, 'summit-battle']]) {
      const a = (accounts || []).find(row => row.product === product), s = (signedIn || []).find(row => row.product === product);
      fact(app, 'accountsTotal', '綁定帳號的裝置帳號數', accounts ? (a ? a.n : 0) : null, '個', 12);
      fact(app, 'signedIn7d', '近 7 天登入過的帳號', signedIn ? (s ? s.d7 : 0) : null, '個', 24);
      fact(app, 'signedIn30d', '近 30 天登入過的帳號', signedIn ? (s ? s.d30 : 0) : null, '個', 25);
    }
    // 帳號註冊人數（Hank 2026-11-11）：綁定到這款遊戲的帳號，依帳號建立時間算近 7／30 天新增；只有數量
    const fresh = await ask('新帳號', "SELECT b.product, (COUNT(DISTINCT a.account_id) FILTER (WHERE a.created_at >= NOW() - INTERVAL '7 days'))::int AS d7, (COUNT(DISTINCT a.account_id) FILTER (WHERE a.created_at >= NOW() - INTERVAL '30 days'))::int AS d30 FROM summit_accounts a JOIN summit_device_bindings b ON b.account_id = a.account_id GROUP BY 1");
    for (const [app, product] of [[D, 'dual-city'], [S, 'summit-battle']]) {
      const f = (fresh || []).find(row => row.product === product);
      fact(app, 'accountsNew7d', '近 7 天新註冊的帳號', fresh ? (f ? f.d7 : 0) : null, '個', 13);
      fact(app, 'accountsNew30d', '近 30 天新註冊的帳號', fresh ? (f ? f.d30 : 0) : null, '個', 14);
    }
    const at = "to_timestamp(received_at_ms / 1000.0)";
    const battleFirst = await ask('巔峰對戰', "SELECT " + day('MIN(' + at + ')') + " AS first FROM summit_battle_history WHERE product = 'summit-battle'");
    const battles = await ask('巔峰對戰', "SELECT " + day(at) + " AS day, COUNT(DISTINCT match_id)::int AS n, COUNT(DISTINCT account_id)::int AS players FROM summit_battle_history WHERE product = 'summit-battle' AND received_at_ms >= $1 GROUP BY 1", [SINCE.getTime()]);
    series(S, 'plays', battles, battleFirst && battleFirst[0].first);
    series(S, 'activeUsers', battles, battleFirst && battleFirst[0].first, 'players');
    const newAccounts = await ask('巔峰新帳號', "SELECT " + day('a.created_at') + " AS day, COUNT(DISTINCT a.account_id)::int AS n FROM summit_accounts a JOIN summit_device_bindings b ON b.account_id = a.account_id AND b.product = 'summit-battle' WHERE a.created_at >= $1 GROUP BY 1", [SINCE]);
    const accountFirst = await ask('巔峰新帳號', "SELECT " + day('MIN(a.created_at)') + " AS first FROM summit_accounts a JOIN summit_device_bindings b ON b.account_id = a.account_id AND b.product = 'summit-battle'");
    series(S, 'newUsers', newAccounts, accountFirst && accountFirst[0].first);

    // Real purchases only: completed, not a test purchase.
    const bought = await ask('外觀購買', "SELECT product, " + day('COALESCE(completed_at, created_at)') + " AS day, COUNT(*)::int AS n FROM summit_cosmetic_purchases WHERE status = 'purchased' AND NOT is_test AND COALESCE(completed_at, created_at) >= $1 GROUP BY 1, 2", [SINCE]);
    const boughtAll = await ask('外觀購買', "SELECT product, COUNT(*)::int AS n, COUNT(DISTINCT account_id)::int AS accounts, " + day('MIN(COALESCE(completed_at, created_at))') + " AS first FROM summit_cosmetic_purchases WHERE status = 'purchased' AND NOT is_test GROUP BY 1");
    for (const [app, product] of [[D, 'dual-city'], [S, 'summit-battle']]) {
      const all = (boughtAll || []).find(row => row.product === product);
      if (bought && all) series(app, 'purchases', bought.filter(row => row.product === product), all.first);
      fact(app, 'purchasesTotal', '外觀購買筆數（累計）', boughtAll ? (all ? all.n : 0) : null, '筆', 30);
      fact(app, 'payingPlayers', '付費過的帳號', boughtAll ? (all ? all.accounts : 0) : null, '個', 31);
    }
    const mailFirst = await ask('信箱', "SELECT " + day('MIN(created_at)') + " AS first FROM summit_mailbox");
    series(D, 'mailSent', await ask('信箱', "SELECT " + day('created_at') + " AS day, COUNT(*)::int AS n FROM summit_mailbox WHERE created_at >= $1 GROUP BY 1", [SINCE]), mailFirst && mailFirst[0].first);
    series(D, 'mailClaimed', await ask('信箱領取', "SELECT " + day('claimed_at') + " AS day, COUNT(*)::int AS n FROM summit_mailbox WHERE claimed_at >= $1 GROUP BY 1", [SINCE]), mailFirst && mailFirst[0].first);
    const waiting = await ask('待領信件', "SELECT COUNT(*)::int AS n FROM summit_mailbox WHERE claimed_at IS NULL AND deleted_at IS NULL AND kind <> 'notice' AND (expires_at IS NULL OR expires_at > NOW())");
    fact(D, 'mailWaiting', '還沒領取的禮物信', waiting && waiting[0].n, '封', 40);
    out.notes.push('雙城烽火與巔峰之戰的登入紀錄每台裝置只留最後一次，所以只有「近 7 天／30 天登入過」，沒有每天的登入人數；每日活躍用的是送出成績或完成對戰的人數。');
`);

// ---- Wishlist.ai ---------------------------------------------------------------------------------------------------------
// Prisma tables keep their model names. "Active" is someone who sent a message or put up a listing that day.
const wishlist = today => wrap(today, PRISMA, `
    const A = 'weesh';
    const born = await ask('帳號', 'SELECT ' + day('MIN("createdAt")') + ' AS first, COUNT(*)::int AS total FROM "User"');
    const first = born && born[0].first;
    fact(A, 'usersTotal', '註冊帳號總數', born && born[0].total, '個', 10);
    const fresh = await ask('新帳號', 'SELECT (COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL \\'7 days\\'))::int AS d7, (COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL \\'30 days\\'))::int AS d30 FROM "User"');
    fact(A, 'accountsNew7d', '近 7 天新註冊的帳號', fresh && fresh[0].d7, '個', 11);
    fact(A, 'accountsNew30d', '近 30 天新註冊的帳號', fresh && fresh[0].d30, '個', 12);
    series(A, 'newUsers', await ask('新帳號', 'SELECT ' + day('"createdAt"') + ' AS day, COUNT(*)::int AS n FROM "User" WHERE "createdAt" >= $1 GROUP BY 1', [SINCE]), first);
    series(A, 'messages', await ask('訊息', 'SELECT ' + day('"createdAt"') + ' AS day, COUNT(*)::int AS n FROM "Message" WHERE "createdAt" >= $1 GROUP BY 1', [SINCE]), first);
    const doing = '(SELECT "senderUserId" AS uid, "createdAt" AS t FROM "Message" WHERE "createdAt" >= $1 UNION ALL SELECT "ownerUserId", "createdAt" FROM "Listing" WHERE "createdAt" >= $1) AS doing';
    series(A, 'activeUsers', await ask('活躍', 'SELECT ' + day('t') + ' AS day, COUNT(DISTINCT uid)::int AS n FROM ' + doing + ' GROUP BY 1', [SINCE]), first);
    const recent = await ask('近期活躍', 'SELECT (COUNT(DISTINCT uid) FILTER (WHERE t >= NOW() - INTERVAL \\'7 days\\'))::int AS d7, COUNT(DISTINCT uid)::int AS d30 FROM ' + doing, [new Date(Date.now() - 30 * DAY)]);
    fact(A, 'active7d', '近 7 天傳訊息或刊登的帳號', recent && recent[0].d7, '個', 20);
    fact(A, 'active30d', '近 30 天傳訊息或刊登的帳號', recent && recent[0].d30, '個', 21);
    const talks = await ask('對話', 'SELECT COUNT(*)::int AS n FROM "Conversation"');
    fact(A, 'conversationsTotal', '買賣對話（累計）', talks && talks[0].n, '個', 26);
    const paid = 'FROM "Purchase" WHERE status = \\'COMPLETED\\' AND currency = \\'TWD\\' AND amount > 0';
    const paidRows = await ask('付費', 'SELECT ' + day('"createdAt"') + ' AS day, COUNT(*)::int AS n, SUM(amount)::float8 AS twd ' + paid + ' AND "createdAt" >= $1 GROUP BY 1', [SINCE]);
    series(A, 'purchases', paidRows, first);
    series(A, 'purchaseTwd', paidRows, first, 'twd');
    const paidAll = await ask('付費', 'SELECT COUNT(*)::int AS n, COUNT(DISTINCT "userId")::int AS users ' + paid);
    fact(A, 'purchasesTotal', '付費筆數（累計）', paidAll && paidAll[0].n, '筆', 30);
    fact(A, 'payingPlayers', '付費過的帳號', paidAll && paidAll[0].users, '個', 31);
    retention(A, await ask('留存', cohortSql('"User"', 'id', '"createdAt"', doing.replace(' AS doing', ' AS did'), 'uid', 't'), [COHORT_SINCE, COHORT_UNTIL]), '註冊後第 N 天當天有傳訊息或刊登');
`);

// ---- Wishlist.ai：每個帳戶的明細 --------------------------------------------------------------------------------------------
// Hank 2026-11-13：管理中樞的 Weesh 頁「缺少帳戶智慧數據庫（可參考拾光）」。拾光的明細由它的伺服器自己回答；Wishlist 的資料都在
// 資料庫裡，所以在它自己的容器裡用同一條唯讀通道問，一個帳戶一筆事實（wlUser＋10 碼代號）加一筆 wlUsersMeta。
//
// 這支和上面三支不同：它會帶回「帳戶顯示名稱」與「遮蔽過的登入信箱」，好讓管理者認得是哪個帳戶。遮蔽在資料庫的查詢裡做
// （信箱只留 @ 前兩個字與網域、電話只留末三碼），完整的信箱與電話不會離開資料庫；代號是帳戶編號的雜湊前 10 碼，不帶編號本身。
// 不讀密碼、驗證碼、各種 token、API 金鑰本身、真實姓名、地址、生日，也不讀任何願望、刊登、訊息的文字或照片：只有數量與時間。
// 這個函式的原始碼會原封不動送進容器執行（下面用 toString 取出），所以裡面用到的 ask／out／day／DAY 是容器裡那份前置程式的。
/* global ask, out, day, DAY */
async function wishlistUsersBody() {
  const A = 'weesh', MAX_USERS = 190, BUDGET = 44 * 1024;
  const ms = column => '(EXTRACT(EPOCH FROM ' + column + ') * 1000)::float8';
  const since30 = new Date(Date.now() - 30 * DAY);
  const users = await ask('帳戶', `SELECT id AS uid, substr(md5('weesh-user:' || id::text), 1, 10) AS ref, left(btrim(name), 40) AS shown,
      CASE WHEN email IS NOT NULL THEN left(split_part(email, '@', 1), 2) || '***@' || split_part(email, '@', 2)
           WHEN "phoneNumber" IS NOT NULL THEN '***' || right("phoneNumber", 3) END AS login,
      "isEmailVerified" AS ev, "isPhoneVerified" AS pv, "isPremium" AS premium, "subscriptionStatus" AS sub, ${ms('"subscriptionExpiresAt"')} AS "subUntil",
      ("apiKey" IS NOT NULL) AS api, "aiUsageCount"::int AS ai, ${ms('"createdAt"')} AS created FROM "User"`);
  if (!users) return;
  const wishes = await ask('願望', `SELECT w."userId" AS uid, COUNT(*)::int AS n, (COUNT(*) FILTER (WHERE i."isPurchased"))::int AS bought,
      (COUNT(*) FILTER (WHERE i."isHidden"))::int AS hidden, (COUNT(*) FILTER (WHERE i."aiStatus" = 'FAILED'))::int AS "aiFailed",
      (COUNT(*) FILTER (WHERE i."createdAt" >= $1))::int AS d30, ${ms('MAX(i."createdAt")')} AS last
      FROM "Item" i JOIN "Wishlist" w ON w.id = i."wishlistId" GROUP BY 1`, [since30]);
  const lists = await ask('清單', 'SELECT "userId" AS uid, COUNT(*)::int AS n, (COUNT(*) FILTER (WHERE "isPublic"))::int AS pub FROM "Wishlist" GROUP BY 1');
  const linked = await ask('探索加入', 'SELECT "userId" AS uid, COUNT(*)::int AS n, ' + ms('MAX("createdAt")') + ' AS last FROM "ProductWishLink" GROUP BY 1');
  const watches = await ask('關注', 'SELECT "userId" AS uid, COUNT(*)::int AS n FROM "ItemWatch" GROUP BY 1');
  const listings = await ask('刊登', `SELECT "ownerUserId" AS uid, status::text AS status, COUNT(*)::int AS n, (COUNT(*) FILTER (WHERE "createdAt" >= $1))::int AS d30,
      ${ms('MAX("createdAt")')} AS last FROM "Listing" GROUP BY 1, 2`, [since30]);
  const talks = await ask('對話', `SELECT uid, (COUNT(*) FILTER (WHERE side = 'b'))::int AS buy, (COUNT(*) FILTER (WHERE side = 's'))::int AS sell, ${ms('MAX(t)')} AS last
      FROM (SELECT "buyerUserId" AS uid, 'b' AS side, "lastMessageAt" AS t FROM "Conversation" WHERE "buyerUserId" IS NOT NULL
            UNION ALL SELECT "sellerUserId", 's', "lastMessageAt" FROM "Conversation" WHERE "sellerUserId" IS NOT NULL) AS c GROUP BY 1`);
  // 未讀：對話裡最新一則不是自己傳的，而且還沒讀到那一則
  const unread = await ask('未讀', `SELECT p."userId" AS uid, COUNT(*)::int AS n, ${ms('MIN(c."lastMessageAt")')} AS oldest
      FROM "ConversationParticipant" p JOIN "Conversation" c ON c.id = p."conversationId"
      JOIN "Message" m ON m."conversationId" = c.id AND m.sequence = c."lastMessageSequence"
      WHERE c."archivedAt" IS NULL AND c."lastMessageSequence" > p."lastReadSequence" AND m."senderUserId" <> p."userId" GROUP BY 1`);
  const sent = await ask('訊息', `SELECT "senderUserId" AS uid, COUNT(*)::int AS n, (COUNT(*) FILTER (WHERE "createdAt" >= $1))::int AS d30, ${ms('MAX("createdAt")')} AS last
      FROM "Message" GROUP BY 1`, [since30]);
  const inquiries = await ask('來源詢問', 'SELECT "buyerUserId" AS uid, COUNT(*)::int AS n, ' + ms('MAX("updatedAt")') + ' AS last FROM "SourceLeadInquiry" GROUP BY 1');
  const meets = await ask('面交', `SELECT uid, COUNT(*)::int AS n, (COUNT(*) FILTER (WHERE status IN ('PROPOSED', 'CONFIRMED')))::int AS open, (COUNT(*) FILTER (WHERE status = 'COMPLETED'))::int AS done
      FROM (SELECT c."buyerUserId" AS uid, a.status::text AS status FROM "MeetupAppointment" a JOIN "Conversation" c ON c.id = a."conversationId" WHERE c."buyerUserId" IS NOT NULL
            UNION ALL SELECT c."sellerUserId", a.status::text FROM "MeetupAppointment" a JOIN "Conversation" c ON c.id = a."conversationId" WHERE c."sellerUserId" IS NOT NULL) AS x GROUP BY 1`);
  const paid = await ask('付費', `SELECT "userId" AS uid, COUNT(*)::int AS n, SUM(amount)::float8 AS twd, ${ms('MAX("createdAt")')} AS last
      FROM "Purchase" WHERE status = 'COMPLETED' AND currency = 'TWD' AND amount > 0 AND "userId" IS NOT NULL GROUP BY 1`);
  const follows = await ask('追蹤', `SELECT uid, SUM(a)::int AS following, SUM(b)::int AS followers
      FROM (SELECT "followerId" AS uid, 1 AS a, 0 AS b FROM "Follow" UNION ALL SELECT "followingId", 0, 1 FROM "Follow") AS f GROUP BY 1`);
  const devices = await ask('裝置', 'SELECT "userId" AS uid, lower(platform) AS platform, COUNT(*)::int AS n, ' + ms('MAX("registeredAt")') + ' AS last FROM "PushDevice" WHERE "expoPushToken" IS NOT NULL GROUP BY 1, 2');
  const feedback = await ask('回饋', 'SELECT "userId" AS uid, COUNT(*)::int AS n FROM "Feedback" WHERE "userId" IS NOT NULL GROUP BY 1');
  const days = await ask('每日活動', `SELECT uid, d AS day, SUM(w)::int AS w, SUM(l)::int AS l, SUM(m)::int AS m
      FROM (SELECT w."userId" AS uid, ${day('i."createdAt"')} AS d, 1 AS w, 0 AS l, 0 AS m FROM "Item" i JOIN "Wishlist" w ON w.id = i."wishlistId" WHERE i."createdAt" >= $1
            UNION ALL SELECT "ownerUserId", ${day('"createdAt"')}, 0, 1, 0 FROM "Listing" WHERE "createdAt" >= $1
            UNION ALL SELECT "senderUserId", ${day('"createdAt"')}, 0, 0, 1 FROM "Message" WHERE "createdAt" >= $1) AS act GROUP BY 1, 2`, [since30]);

  const one = rows => new Map((rows || []).map(r => [r.uid, r])), many = rows => { const m = new Map(); for (const r of rows || []) { if (!m.has(r.uid)) m.set(r.uid, []); m.get(r.uid).push(r); } return m; };
  const W = one(wishes), L = one(lists), K = one(linked), WA = one(watches), LS = many(listings), T = one(talks), U = one(unread), S = one(sent), Q = one(inquiries),
    ME = one(meets), P = one(paid), F = one(follows), D = many(devices), FB = one(feedback), DY = many(days);
  const n = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0), at = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : null);
  const text = (v, max) => String(v === null || v === undefined ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  const utf8 = s => { let b = 0; for (const ch of s) { const c = ch.codePointAt(0); b += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; } return b; };
  // 送出前把 0、false、空值拿掉（頁面把缺的欄位當 0）：沒有動作的帳戶只剩幾十個位元組，一包才放得下夠多帳戶
  const slim = v => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    const o = {};
    for (const k of Object.keys(v)) {
      const x = slim(v[k]);
      if (x === 0 || x === false || x === null || x === undefined || x === '' || (Array.isArray(x) && !x.length) || (typeof x === 'object' && !Array.isArray(x) && !Object.keys(x).length)) continue;
      o[k] = x;
    }
    return o;
  };
  const STATUS = { ACTIVE: 'active', RESERVED: 'reserved', SOLD: 'sold', EXPIRED: 'expired', REMOVED: 'removed', DRAFT: 'draft', PENDING_CONFIRMATION: 'draft' };
  const built = users.map(u => {
    const w = W.get(u.uid) || {}, ls = LS.get(u.uid) || [], t = T.get(u.uid) || {}, s = S.get(u.uid) || {}, un = U.get(u.uid) || {}, dv = D.get(u.uid) || [];
    const sell = { n: 0, active: 0, reserved: 0, sold: 0, expired: 0, removed: 0, draft: 0, d30: 0 };
    for (const r of ls) { sell.n += n(r.n); sell[STATUS[r.status] || 'draft'] += n(r.n); sell.d30 += n(r.d30); }
    const dev = { ios: 0, android: 0, other: 0 };
    for (const r of dv) dev[r.platform === 'ios' || r.platform === 'android' ? r.platform : 'other'] += n(r.n);
    const lastAt = Math.max(0, at(w.last) || 0, ...ls.map(r => at(r.last) || 0), at(s.last) || 0, at((K.get(u.uid) || {}).last) || 0, at((Q.get(u.uid) || {}).last) || 0,
      at((P.get(u.uid) || {}).last) || 0, ...dv.map(r => at(r.last) || 0)) || null;
    const value = {
      v: 1, name: text(u.shown, 40), login: text(u.login, 40), ev: u.ev === true, pv: u.pv === true, premium: u.premium === true, api: u.api === true,
      sub: text(u.sub, 12) || null, subUntil: at(u.subUntil), createdAt: at(u.created), lastAt, talkAt: at(t.last),
      wish: { n: n(w.n), lists: n((L.get(u.uid) || {}).n), pub: n((L.get(u.uid) || {}).pub), bought: n(w.bought), hidden: n(w.hidden), aiFailed: n(w.aiFailed), d30: n(w.d30),
        linked: n((K.get(u.uid) || {}).n), watches: n((WA.get(u.uid) || {}).n) },
      sell,
      chat: { buy: n(t.buy), sell: n(t.sell), sent: n(s.n), d30: n(s.d30), unread: n(un.n), oldestUnreadAt: at(un.oldest), inquiries: n((Q.get(u.uid) || {}).n) },
      meet: { n: n((ME.get(u.uid) || {}).n), open: n((ME.get(u.uid) || {}).open), done: n((ME.get(u.uid) || {}).done) },
      pay: { n: n((P.get(u.uid) || {}).n), twd: n((P.get(u.uid) || {}).twd) },
      social: { following: n((F.get(u.uid) || {}).following), followers: n((F.get(u.uid) || {}).followers) },
      dev, ai: n(u.ai), feedback: n((FB.get(u.uid) || {}).n),
      days: (DY.get(u.uid) || []).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(String(r.day))).sort((a, b) => (a.day < b.day ? -1 : 1)).slice(-31).map(r => [r.day, n(r.w), n(r.l), n(r.m)])
    };
    return { ref: String(u.ref || ''), value, score: Math.max(lastAt || 0, value.talkAt || 0, value.createdAt || 0) };
  }).filter(x => /^[a-f0-9]{10}$/.test(x.ref));
  // 整包信封有大小上限：最近有動作的帳戶先放，放不下的帳戶只少了明細，總數仍算在 totals 裡
  const sum = pick => built.reduce((a, x) => a + pick(x.value), 0), count = test => built.filter(x => test(x.value)).length;
  const totals = { users: built.length, withWish: count(v => v.wish.n > 0), withListing: count(v => v.sell.n > 0), withChat: count(v => v.chat.sent > 0), withMeetDone: count(v => v.meet.done > 0),
    active30: count(v => v.days.length > 0), wishes: sum(v => v.wish.n), listings: sum(v => v.sell.n), listingsActive: sum(v => v.sell.active), sent: sum(v => v.chat.sent),
    paidUsers: count(v => v.pay.n > 0), paidTwd: sum(v => v.pay.twd), appUsers: count(v => v.dev.ios + v.dev.android + v.dev.other > 0) };
  let used = 0, shown = 0, dropped = 0;
  for (const x of built.sort((a, b) => b.score - a.score)) {
    const value = slim(x.value), size = utf8(JSON.stringify(value));
    if (shown >= MAX_USERS || used + size > BUDGET) { dropped += 1; continue; }
    used += size; shown += 1;
    out.facts.push({ app: A, key: 'wlUser' + x.ref, value });
  }
  if (dropped) out.notes.push('帳戶明細太多，這次略過 ' + dropped + ' 個最久沒有動作的帳戶');
  out.facts.push({ app: A, key: 'wlUsersMeta', value: { v: 1, asOf: Date.now(), users: built.length, shown, dropped, totals, notes: out.notes.slice(0, 6) } });
}
const wishlistUsers = today => wrap(today, PRISMA, '    await (' + wishlistUsersBody.toString() + ')();');

// ---- Wishlist.ai：代問紀錄 ----------------------------------------------------------------------------------------------
// Hank 2026-11-30：「能把全部代問的對話紀錄放到中樞 做一個智慧表格」。代問是買家在 Wishlist 對一則外部來源（FB 社團的原貼文）
// 發問，我們用粉絲專頁在原貼文公開留言，再把賣家的回覆轉給買家；每一間代問房（SourceLeadInquiry）是一筆事實 wlRelay＋10 碼代號，
// 外加一筆 wlRelayMeta。
//
// 這支和其他來源不同：它帶回對話的文字，也就是買家寫的問題與賣家的回覆，因為那就是 Hank 要看的紀錄；另外有商品名稱、原貼文網址
// （公開的 FB 社團貼文），以及和帳戶明細同一套的買家顯示名稱與遮蔽過的登入信箱（遮蔽在查詢裡做）。只在管理者才進得去的中樞顯示。
// 不帶：買家完整的信箱與電話、帳戶編號、房間編號（代號是編號的雜湊前 10 碼）、各種內部雜湊、預約與收據編號。
// 這個函式的原始碼原封不動送進容器執行，裡面的 ask／out 是容器那份前置程式的。
/* global ask, out */
async function wishlistRelayBody() {
  const A = 'weesh', BUDGET = 40 * 1024, MAX_ROOMS = 150, MAX_TEXT = 500, MAX_FACT = 7600;
  const ms = column => '(EXTRACT(EPOCH FROM ' + column + ') * 1000)::float8';
  const rooms = await ask('代問', `SELECT substr(md5('weesh-relay:' || i.id), 1, 10) AS ref, i.state, i.events, i.delivery, ${ms('i."createdAt"')} AS created, ${ms('i."updatedAt"')} AS updated,
      i."replySequence"::int AS "replySeq", i."lastReadReplySequence"::int AS "readSeq",
      left(btrim(l.title), 160) AS item, l."canonicalUrl" AS url, COALESCE(l."sellerRoute"->>'actingPageId', l."sellerRoute"->>'actingAccountRef') AS page,
      substr(md5('weesh-user:' || u.id::text), 1, 10) AS "buyerRef", left(btrim(u.name), 40) AS "buyerName",
      CASE WHEN u.email IS NOT NULL THEN left(split_part(u.email, '@', 1), 2) || '***@' || split_part(u.email, '@', 2)
           WHEN u."phoneNumber" IS NOT NULL THEN '***' || right(u."phoneNumber", 3) END AS "buyerLogin",
      (COALESCE(u.email, '') ~* '@([^@]+\\.)?(invalid|test|example|localhost)$|@example\\.(com|org|net)$' OR COALESCE(u.name, '') ~* '(^|[^a-z])qa([^a-z]|$)|測試|test') AS "buyerQa"
      FROM "SourceLeadInquiry" i JOIN "ExternalSourceLead" l ON l.id = i."leadId" JOIN "User" u ON u.id = i."buyerUserId"`);
  if (!rooms) return;
  const text = (v, max) => String(v === null || v === undefined ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const at = v => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) && t > 0 ? Math.round(t) : null; };
  const utf8 = s => { let b = 0; for (const ch of s) { const c = ch.codePointAt(0); b += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; } return b; };
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  // 原貼文：FB 社團貼文，或旋轉拍賣、露天、Dcard、蝦皮的商品頁（公開網址）；其他樣子的網址不帶
  const link = v => { try { const u = new URL(String(v || '')); return u.protocol === 'https:' && !u.username && !u.password && !u.port && ['www.facebook.com', 'tw.carousell.com', 'www.ruten.com.tw', 'www.dcard.tw', 'shopee.tw'].includes(u.hostname) && u.href.length <= 400 ? u.origin + u.pathname : null; } catch (_error) { return null; } };
  // 代問身分：FB 的兩個粉絲專頁，或 2026-11-30 起平台帳號（伺服器只存 ruten:… 這種代號，這裡只留平台名）；其他值就不寫
  const FB_PAGE = { '61595150241978': 'wishlist', '100053445261716': 'twopigs' };
  const pageKey = v => FB_PAGE[v] || (/^(ruten|dcard|carousell|shopee):/.exec(typeof v === 'string' ? v : '') || [])[1] || null;
  const ACTION = { ASK: 'ask', REVISE: 'revise', REOPEN: 'reopen', CANCEL: 'cancel', CONSENT: 'consent', SELLER_REPLY: 'reply' };
  const STATES = ['INQUIRY', 'WAITING_ROUTE', 'TRANSFER_RESERVED', 'CANCEL_REQUESTED', 'CANCELLED', 'DELIVERED', 'DELIVERY_REQUIRES_REVIEW'];
  const ISSUE = ['FACEBOOK_COMMENT_REJECTED', 'FACEBOOK_COMMENT_PENDING_REVIEW', 'PLATFORM_MESSAGE_REJECTED'];
  const issue = v => { const x = obj(v); return ISSUE.includes(x.code) ? { code: x.code === 'FACEBOOK_COMMENT_PENDING_REVIEW' ? 'held' : 'rejected', at: at(x.checkedAt), page: pageKey(x.actingPageId || x.actingAccountRef) } : null; };
  // 一輪＝一次在原貼文留言。這一輪在 delivery 最上層，之前的在 history；被拒絕而改用另一個專頁的那次在 issueHistory
  const round = r => {
    const v = obj(r.reservation), receipt = obj(r.receipt);
    return { n: Number.isSafeInteger(v.roundNumber) ? v.roundNumber : null, asked: Array.isArray(v.questionIds) ? v.questionIds.length : null, preparedAt: at(v.preparedAt), sentAt: at(receipt.sentAt), issue: issue(r.transferIssue) };
  };
  const built = rooms.map(r => {
    const events = (Array.isArray(r.events) ? r.events : []).filter(e => e && ACTION[e.action] && at(e.at)).map(e => [ACTION[e.action], at(e.at), text(e.text, MAX_TEXT)]);
    const d = obj(r.delivery), history = Array.isArray(d.history) ? d.history.filter(x => x && typeof x === 'object') : [];
    const rounds = history.map(round).concat(d.reservation || d.receipt || d.transferIssue ? [round(d)] : []);
    const held = (Array.isArray(d.issueHistory) ? d.issueHistory : []).map(x => issue(obj(x).issue)).filter(Boolean);
    const value = { v: 1, state: STATES.includes(r.state) ? r.state : 'OTHER', createdAt: at(r.created), updatedAt: at(r.updated),
      item: text(r.item, 160).replace(/^來源線索：/, ''), url: link(r.url), page: pageKey(r.page),
      buyer: { ref: /^[a-f0-9]{10}$/.test(r.buyerRef || '') ? r.buyerRef : null, name: text(r.buyerName, 40), login: text(r.buyerLogin, 40), qa: r.buyerQa === true },
      unread: Math.max(0, (Number(r.replySeq) || 0) - (Number(r.readSeq) || 0)), rounds, held, fallbackFrom: pageKey(d.fallbackFrom),
      review: d.reviewRequired === true, cancelAt: at(d.cancelRequestedAt), events, trimmed: 0 };
    // 一筆事實有大小上限：太長時先把最早的文字縮短，事件本身都留著
    for (let i = 0; JSON.stringify(value).length > MAX_FACT && i < value.events.length; i++) {
      if (value.events[i][2].length > 60) { value.events[i][2] = value.events[i][2].slice(0, 60) + '…'; value.trimmed += 1; }
    }
    while (JSON.stringify(value).length > MAX_FACT && value.events.length > 1) { value.events.shift(); value.trimmed += 1; }
    return { ref: String(r.ref || ''), value, score: value.updatedAt || value.createdAt || 0 };
  }).filter(x => /^[a-f0-9]{10}$/.test(x.ref));
  const count = test => built.filter(x => test(x.value)).length, has = (v, kind) => v.events.some(e => e[0] === kind);
  const totals = { rooms: built.length, asked: count(v => has(v, 'ask')), sent: count(v => v.rounds.some(r => r.sentAt)), replied: count(v => has(v, 'reply')),
    questions: built.reduce((a, x) => a + x.value.events.filter(e => e[0] === 'ask' || e[0] === 'revise' || e[0] === 'reopen').length, 0), replies: built.reduce((a, x) => a + x.value.events.filter(e => e[0] === 'reply').length, 0) };
  // 整包信封有大小上限：最近有動靜的房間先放，放不下的只算進 totals
  let used = 0, shown = 0, dropped = 0;
  for (const x of built.sort((a, b) => b.score - a.score)) {
    const size = utf8(JSON.stringify(x.value));
    if (shown >= MAX_ROOMS || used + size > BUDGET) { dropped += 1; continue; }
    used += size; shown += 1;
    out.facts.push({ app: A, key: 'wlRelay' + x.ref, value: x.value });
  }
  if (dropped) out.notes.push('代問紀錄太多，這次略過 ' + dropped + ' 間最久沒有動靜的代問房');
  out.facts.push({ app: A, key: 'wlRelayMeta', value: { v: 1, asOf: Date.now(), rooms: built.length, shown, dropped, totals, notes: out.notes.slice(0, 6) } });
}
const wishlistRelay = today => wrap(today, PRISMA, '    await (' + wishlistRelayBody.toString() + ')();');

// Stray Map: verified against the active 2026-09-26 API deployment's query and schema.
// One SELECT produces a consistent snapshot. Never select text, a device ID, source URL or coordinates.
// mapVisible is a global candidate count BEFORE viewport/viewer filters/LIMIT 1000, not a device's map count.
const strayMap = today => {
  if (!ISO_DAY.test(today)) throw new Error('invalid_today');
  return `
const { Client } = require('pg');
const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 });
(async () => {
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL statement_timeout = 20000');
    const result = await client.query(\`
      WITH kept AS (SELECT id, type, status, created_at FROM animals WHERE deleted_at IS NULL),
        daily AS (SELECT (created_at AT TIME ZONE 'Asia/Taipei')::date AS d, COUNT(*)::int AS n
          FROM kept WHERE created_at >= ($1::date - 30)::timestamp AT TIME ZONE 'Asia/Taipei'
            AND created_at < $1::date::timestamp AT TIME ZONE 'Asia/Taipei' GROUP BY 1)
      SELECT json_build_object(
        'v', 1, 'asOf', FLOOR(EXTRACT(EPOCH FROM statement_timestamp()) * 1000)::bigint,
        'native', json_build_object(
          'total', (SELECT COUNT(*)::int FROM animals), 'notDeleted', (SELECT COUNT(*)::int FROM kept),
          'deleted', (SELECT COUNT(*)::int FROM animals WHERE deleted_at IS NOT NULL),
          'mapVisible', (SELECT COUNT(*)::int FROM kept a WHERE type::text <> 'other'
            AND EXISTS (SELECT 1 FROM sightings s WHERE s.animal_id = a.id)),
          'new7d', (SELECT COUNT(*)::int FROM kept WHERE created_at >= NOW() - INTERVAL '7 days'),
          'new30d', (SELECT COUNT(*)::int FROM kept WHERE created_at >= NOW() - INTERVAL '30 days')),
        'types', COALESCE((SELECT json_agg(json_build_array(type, n) ORDER BY type)
          FROM (SELECT type::text, COUNT(*)::int AS n FROM kept GROUP BY type) x), '[]'::json),
        'statuses', COALESCE((SELECT json_agg(json_build_array(status, n) ORDER BY status)
          FROM (SELECT status::text, COUNT(*)::int AS n FROM kept GROUP BY status) x), '[]'::json),
        'days', (SELECT json_agg(json_build_array(to_char(d, 'YYYY-MM-DD'), n) ORDER BY d)
          FROM (SELECT g.d::date AS d, COALESCE(daily.n, 0) AS n
            FROM generate_series(($1::date - 30)::timestamp, ($1::date - 1)::timestamp, INTERVAL '1 day') g(d)
            LEFT JOIN daily ON daily.d = g.d::date) x),
        'external', NULL) AS snapshot
    \`, [${JSON.stringify(today)}]);
    if (!result.rows[0] || !result.rows[0].snapshot) throw new Error('snapshot_missing');
    console.log('GIFT_RESULT ' + JSON.stringify({ series: [], facts: [{ app: 'stray-map', key: 'smMapStats', value: result.rows[0].snapshot }], notes: [] }));
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
})().catch(() => { console.log('GIFT_RESULT ' + JSON.stringify({ error: 'stray_map_read_failed' })); process.exitCode = 1; });
`.trim();
};

// Stray Map daily violations and reports (Hank 2026-12-11: 浪浪地圖每日回報, since 2026-12-14 part of 中樞管理回報總整理). The 24 hours before the read:
// new records and sightings, content reports per reason, photo review, devices posting more than 10 times and
// same-type records within 50 m of each other. Counts only: the row IDs used to join near pairs into groups stay
// inside the container; no text, device ID, coordinate or photo URL is selected into the result.
// - A sighting counts as new unless it is the first sighting of its record (written together with the record).
// - Posts per device = new records + new sightings. Devices whose terms acceptance names the agent intake script
//   (user agent starting with stray-map-agent) are left out: the admin key itself leaves no mark in the database.
// - Report reasons outside the App API's nine are counted under other and also as unlisted.
// - Photos are counted as the hub's 照片審核 lists them (2026-12-13): waiting ones only when they belong to a record (a
//   photo uploaded for a record that was never created is on no map and needs no review), and a photo its poster
//   removed is not counted as turned down. A waiting photo whose automatic review is done waits for the Mac worker: the
//   automatic check flagged it (held); one still without an automatic result after 24 hours means that check is stuck.
// - Of the photos turned down, those the Mac worker judged sexual (removal source automatic, model mac-worker:…) are
//   also counted on their own (2026-12-14): the hub leaves them out of 照片沒通過審核 and warns only past 3 a day.
// - A duplicate group: records created in the window (not deleted) whose first sighting lies within 50 m of the
//   first sighting of another undeleted record of the same type; pairs that share a record join one group.
const STRAY_REASONS = ['spam', 'obscene', 'abuse', 'threat', 'hate', 'unsafe_location', 'incorrect', 'privacy', 'other'];
const STRAY_HEAVY_POSTS = 10, STRAY_NEAR_METERS = 50, STRAY_NEAR_PAIRS_MAX = 5000, STRAY_AGENT_UA = 'stray-map-agent';
const strayMapDailyBody = async function (client, REASONS, HEAVY, NEAR, PAIRS_MAX, AGENT) {
  await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await client.query('SET LOCAL statement_timeout = 20000');
  const counts = (await client.query(`
    WITH win AS (SELECT statement_timestamp() AS until, statement_timestamp() - INTERVAL '24 hours' AS since),
      agent AS (SELECT DISTINCT device_id FROM terms_acceptances WHERE user_agent LIKE $1 || '%'),
      first_s AS (SELECT DISTINCT ON (animal_id) id FROM sightings ORDER BY animal_id, created_at, id),
      new_a AS (SELECT a.created_by_device_id AS d, a.deleted_at FROM animals a, win WHERE a.created_at >= win.since AND a.created_at < win.until),
      new_s AS (SELECT s.created_by_device_id AS d FROM sightings s, win WHERE s.created_at >= win.since AND s.created_at < win.until
        AND NOT EXISTS (SELECT 1 FROM first_s f WHERE f.id = s.id)),
      posts AS (SELECT d FROM new_a UNION ALL SELECT d FROM new_s),
      per_device AS (SELECT d, COUNT(*)::int AS n FROM posts WHERE d IS NOT NULL GROUP BY d),
      reviewed AS (SELECT COALESCE(moderation_reviewed_at, auto_moderation_completed_at, created_at) AS at,
          COALESCE(removal_source = 'automatic' AND auto_moderation_model LIKE 'mac-worker:%', false) AS by_mac FROM photos
        WHERE moderation_status = 'rejected' AND removal_source IS DISTINCT FROM 'user'),
      waiting AS (SELECT created_at, auto_moderation_completed_at AS auto_done_at FROM photos WHERE moderation_status = 'pending' AND hidden_at IS NULL
        AND (animal_id IS NOT NULL OR sighting_id IS NOT NULL))
    SELECT json_build_object(
      'asOf', FLOOR(EXTRACT(EPOCH FROM (SELECT until FROM win)) * 1000)::bigint,
      'since', FLOOR(EXTRACT(EPOCH FROM (SELECT since FROM win)) * 1000)::bigint,
      'animals', (SELECT COUNT(*)::int FROM new_a), 'animalsDeleted', (SELECT COUNT(*)::int FROM new_a WHERE deleted_at IS NOT NULL),
      'sightings', (SELECT COUNT(*)::int FROM new_s),
      'reasons', COALESCE((SELECT json_agg(json_build_array(reason, n)) FROM (SELECT r.reason, COUNT(*)::int AS n FROM reports r, win
        WHERE r.created_at >= win.since AND r.created_at < win.until GROUP BY r.reason) x), '[]'::json),
      'pending', (SELECT COUNT(*)::int FROM waiting),
      'pendingOver24h', (SELECT COUNT(*)::int FROM waiting w, win WHERE w.auto_done_at IS NULL AND w.created_at < win.since),
      'held', (SELECT COUNT(*)::int FROM waiting WHERE auto_done_at IS NOT NULL),
      'heldOver24h', (SELECT COUNT(*)::int FROM waiting w, win WHERE w.auto_done_at IS NOT NULL AND w.created_at < win.since),
      'rejected24h', (SELECT COUNT(*)::int FROM reviewed r, win WHERE r.at >= win.since AND r.at < win.until),
      'macRejected24h', (SELECT COUNT(*)::int FROM reviewed r, win WHERE r.by_mac AND r.at >= win.since AND r.at < win.until),
      'heavyDevices', (SELECT COUNT(*)::int FROM per_device WHERE n > $2 AND d NOT IN (SELECT device_id FROM agent)),
      'agentDevices', (SELECT COUNT(*)::int FROM per_device WHERE d IN (SELECT device_id FROM agent))) AS c
  `, [AGENT, HEAVY])).rows[0].c;
  // Near pairs, as opaque row IDs, only to join them into groups here; never printed.
  const pairs = (await client.query(`
    WITH win AS (SELECT statement_timestamp() - INTERVAL '24 hours' AS since),
      firsts AS (SELECT DISTINCT ON (s.animal_id) s.animal_id, s.location FROM sightings s ORDER BY s.animal_id, s.created_at, s.id),
      kept AS (SELECT a.id, a.type, a.created_at, f.location FROM animals a JOIN firsts f ON f.animal_id = a.id WHERE a.deleted_at IS NULL)
    SELECT n.id::text AS a, k.id::text AS b FROM kept n CROSS JOIN win JOIN kept k ON k.id <> n.id AND k.type = n.type AND ST_DWithin(n.location, k.location, $1)
    WHERE n.created_at >= win.since
    LIMIT $2
  `, [NEAR, PAIRS_MAX])).rows;
  const parent = new Map();
  const root = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  for (const p of pairs) {
    for (const x of [p.a, p.b]) if (!parent.has(x)) parent.set(x, x);
    const ra = root(p.a), rb = root(p.b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const reports = Object.fromEntries(REASONS.map(r => [r, 0]));
  let unlisted = 0;
  for (const row of Array.isArray(counts.reasons) ? counts.reasons : []) {
    if (!Array.isArray(row) || !Number.isSafeInteger(row[1])) continue;
    if (Object.hasOwn(reports, row[0]) && row[0] !== 'other') reports[row[0]] += row[1];
    else { reports.other += row[1]; if (row[0] !== 'other') unlisted += row[1]; }
  }
  return {
    v: 1, asOf: Number(counts.asOf), since: Number(counts.since),
    posts: { animals: counts.animals, animalsDeleted: counts.animalsDeleted, sightings: counts.sightings },
    reports, reportsUnlisted: unlisted,
    photos: { pending: counts.pending, pendingOver24h: counts.pendingOver24h, held: counts.held, heldOver24h: counts.heldOver24h, rejected24h: counts.rejected24h, macRejected24h: counts.macRejected24h },
    heavy: { devices: counts.heavyDevices, threshold: HEAVY, agentDevices: counts.agentDevices },
    duplicates: { groups: new Set([...parent.keys()].map(root)).size, records: parent.size, radiusM: NEAR, capped: pairs.length >= PAIRS_MAX }
  };
};
const strayMapDaily = today => {
  if (!ISO_DAY.test(today)) throw new Error('invalid_today');
  return `
const { Client } = require('pg');
const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 });
(async () => {
  await client.connect();
  try {
    const value = await (${strayMapDailyBody.toString()})(client, ${JSON.stringify(STRAY_REASONS)}, ${STRAY_HEAVY_POSTS}, ${STRAY_NEAR_METERS}, ${STRAY_NEAR_PAIRS_MAX}, ${JSON.stringify(STRAY_AGENT_UA)});
    console.log('GIFT_RESULT ' + JSON.stringify({ series: [], facts: [{ app: 'stray-map', key: 'smDaily', value }], notes: [] }));
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
})().catch(() => { console.log('GIFT_RESULT ' + JSON.stringify({ error: 'stray_map_daily_read_failed' })); process.exitCode = 1; });
`.trim();
};

const BACKENDS = [
  { id: 'rebound', name: 'REBOUND 遊戲伺服器', apps: ['rebound'], appDirs: ['/app/server', '/app'], script: rebound,
    railway: { project: 'rebound-live', projectId: '642452f8-405c-4d07-8565-bd409a136fe8', environment: 'production', service: 'rebound-api',
      wakeUrl: 'https://rebound-api-production-801c.up.railway.app/health' } },
  { id: 'summit', name: '活字戰紀伺服器', apps: ['typeforge-twin-cities', 'summit-battle'], appDirs: ['/app'], script: summit,
    railway: { project: 'noble-fascination', projectId: '68db2b85-9ead-420e-abec-587eb84b41b1', environment: 'production', service: 'summit-battle-api',
      wakeUrl: 'https://summit-battle-api-production.up.railway.app/health' } },
  { id: 'wishlist', name: 'Wishlist.ai', apps: ['weesh'], appDirs: ['/app/server', '/app'], script: wishlist,
    railway: { project: 'thorough-presence', projectId: 'c4bb972e-46b8-4e54-a9d1-5d38f619879a', environment: 'production', service: 'wishlist-app' } },
];
// A snapshot has a different contract from the daily game/account series above.
const AGGREGATES = [
  { id: 'stray-map', name: '浪浪地圖通報統計', apps: ['stray-map'], appDirs: ['/app'], script: strayMap,
    railway: { project: 'global-stray-map-mvp', projectId: '49ba58d4-291d-4203-bba8-deac8d1c3529',
      environment: '7f4b78c8-e894-4414-9f93-a296132374b2', service: 'fb890371-5405-44cf-817b-262899346b7e' } },
  // 每日違規與通報（smDaily）：自己一個來源，讀不到不影響上面的 smMapStats；collect.js 每天的完整收集讀完後寄「中樞管理回報總整理」。
  { id: 'stray-map-daily', name: '浪浪地圖每日違規與通報', apps: ['stray-map'], appDirs: ['/app'], script: strayMapDaily,
    railway: { project: 'global-stray-map-mvp', projectId: '49ba58d4-291d-4203-bba8-deac8d1c3529',
      environment: '7f4b78c8-e894-4414-9f93-a296132374b2', service: 'fb890371-5405-44cf-817b-262899346b7e' } },
];
// 帳戶明細：和 BACKENDS 分開列，因為它的保證不同（會帶回遮蔽過的帳戶名稱；見上面的說明與它自己的測試）。
const DETAIL = [
  { id: 'wishlist-users', name: 'Wishlist.ai 帳戶明細', apps: ['weesh'], appDirs: ['/app/server', '/app'], script: wishlistUsers,
    railway: { project: 'thorough-presence', projectId: 'c4bb972e-46b8-4e54-a9d1-5d38f619879a', environment: 'production', service: 'wishlist-app' } },
  // 代問紀錄：帶回對話文字（買家的問題、賣家的回覆），見上面 wishlistRelayBody 的說明。collect.js 會再併入這台 Mac 上代問工具的核准紀錄。
  { id: 'wishlist-relay', name: 'Wishlist.ai 代問紀錄', apps: ['weesh'], appDirs: ['/app/server', '/app'], script: wishlistRelay,
    railway: { project: 'thorough-presence', projectId: 'c4bb972e-46b8-4e54-a9d1-5d38f619879a', environment: 'production', service: 'wishlist-app' } },
];

// The shell text that runs inside the back-end's container.
const remoteScript = (backend, today) => shellFor(backend.script(today), backend.appDirs);

module.exports = { BACKENDS, AGGREGATES, DETAIL, remoteScript, STRAY_REASONS, STRAY_HEAVY_POSTS, STRAY_NEAR_METERS, strayMapDailyBody };
