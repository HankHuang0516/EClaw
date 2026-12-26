'use strict';
// 共好圈規章 v13（2026-12-25）：回饋給點前的核對、社員 ↔ 平台帳號登記。
// 需求方原話：「需要定義清楚: 社員有進入連結留言回復, 並且也有在該貼文留言回復.」
//           「後臺要記錄匹配 社員與不同平台對應的帳號 避免冒用」
// 同一組情境跑兩次：假資料庫（每次都跑）；真的 PostgreSQL（有 MUSE_COOP_TEST_DATABASE_URL 才跑，
// CI 見 .github/workflows/muse-coop-postgres-ci.yml）。全部假資料。
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const { createStore } = require('../../muse-coop/store');
const { createCoopAdmin949, identityOfActor, mount } = require('../../aihankapps-coop-admin949');

const M1 = identityOfActor('muse-1'), SUP = identityOfActor('muse-11'), MAC = identityOfActor('commander'), H = identityOfActor('hank');
const shot = (n) => crypto.createHash('sha256').update(`shot-${n}`).digest('hex');
const DAY = '2026-12-20';
const POLICY = { accumulate: true, stackJoinMonth: false };

// 假資料庫：只模擬這裡用到的查詢和唯一限制
function fakePool() {
  const db = { state: null, version: 0, entries: [], audit: [], meta: null, accounts: [], checks: [] };
  const unique = (constraint) => Object.assign(new Error('duplicate key'), { code: '23505', constraint });
  const q = async (sql, p = []) => {
    if (/CREATE TABLE|^BEGIN|^COMMIT|^ROLLBACK|advisory|SAVEPOINT/.test(sql)) return { rows: [] };
    if (/INSERT INTO muse_coop_accounts/.test(sql)) {
      if (db.accounts.some(a => a.platform === p[1] && a.account === p[2])) throw unique('muse_coop_accounts_one_member');
      db.accounts.push({ platform: p[1], account: p[2], member_id: p[3], status: 'active', renamed_to: null, basis: p[4],
        registered_by: p[5], updated_by: p[5], first_registered_at: new Date(), updated_at: new Date() });
      return { rows: [] };
    }
    if (/UPDATE muse_coop_accounts/.test(sql)) {
      const row = db.accounts.find(a => a.platform === p[1] && a.account === p[2]);
      if (/status='active'/.test(sql)) Object.assign(row, { status: 'active', renamed_to: null });
      else if (/status='renamed'/.test(sql)) Object.assign(row, { status: 'renamed', renamed_to: p[3] });
      else row.status = p[3];
      return { rows: [] };
    }
    if (/FROM muse_coop_accounts/.test(sql)) {
      return { rows: /ANY/.test(sql) ? db.accounts.filter(a => a.platform === p[1] && p[2].includes(a.account))
        : db.accounts.filter(a => (!p[1] || a.member_id === p[1]) && (!p[2] || a.platform === p[2]) && (!p[3] || a.account === p[3])) };
    }
    if (/INSERT INTO muse_coop_feedback_checks/.test(sql)) {
      const row = { comment_id: p[1], work_id: p[2], member_id: p[3], platform: p[4], account: p[5], comment_text: p[6],
        screenshot_sha256: p[7], method: p[8], exception: p[9], source_url: p[10], occurred_at: p[11], checked_by: p[12], checked_at: new Date() };
      if (db.checks.some(c => c.screenshot_sha256 === row.screenshot_sha256)) throw unique('muse_coop_checks_screenshot_once');
      db.checks.push(row);
      return { rows: [] };
    }
    if (/FROM muse_coop_feedback_checks/.test(sql)) {
      return { rows: /screenshot_sha256=\$3/.test(sql)
        ? db.checks.filter(c => c.comment_id === p[1] || c.screenshot_sha256 === p[2] || (c.member_id === p[3] && c.work_id === p[4]))
        : db.checks.filter(c => (!p[1] || c.member_id === p[1]) && (!p[2] || c.work_id === p[2])) };
    }
    if (/FROM muse_coop_state/.test(sql)) return { rows: db.state ? [{ state: db.state, version: db.version }] : [] };
    if (/FROM muse_coop_entries/.test(sql)) return { rows: db.entries };
    if (/FROM muse_coop_meta/.test(sql)) return { rows: db.meta ? [{ data: JSON.parse(JSON.stringify(db.meta)) }] : [] };
    if (/INSERT INTO muse_coop_entries/.test(sql)) {
      if (!db.entries.some(e => e.idempotency_key === p[5])) db.entries.push({ entry_id: p[1], member_id: p[2], type: p[3], delta: p[4], idempotency_key: p[5], payload: JSON.parse(p[6]) });
      return { rows: [] };
    }
    if (/INSERT INTO muse_coop_state/.test(sql)) { db.state = JSON.parse(p[1]); db.version = p[2]; return { rows: [] }; }
    if (/INSERT INTO muse_coop_meta/.test(sql)) { db.meta = JSON.parse(p[1]); return { rows: [] }; }
    if (/INSERT INTO muse_coop_audit/.test(sql)) { db.audit.push(p); return { rows: [] }; }
    return { rows: [] };
  };
  return { db, query: q, connect: async () => ({ query: q, release() {} }), end: async () => {} };
}

const url = process.env.MUSE_COOP_TEST_DATABASE_URL;
let admin, seq = 0;
async function realPool() {
  const parsed = new URL(url);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || !parsed.pathname.startsWith('/muse_coop_test')) {
    throw new Error('只能用本機的隔離測試資料庫');
  }
  const { Pool } = require('pg');
  admin = admin || new Pool({ connectionString: url, max: 1 });
  const schema = `muse_coop_${process.pid}_${++seq}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  return new Pool({ connectionString: url, max: 6, options: `-c search_path=${schema}` });
}
afterAll(async () => { if (admin) await admin.end(); });

const backends = [['假資料庫', async () => fakePool()]];
if (url) backends.push(['真的 PostgreSQL', realPool]);

describe.each(backends)('回饋給點前的核對（%s）', (name, open) => {
  let pool, svc, store;
  const real = name !== '假資料庫';
  const call = (id, method, path, body, query) => svc.handle({ identity: id, method, path, body, query });
  // 社員 a～d；a 投了 w1～w11，b 投了 wb
  beforeEach(async () => {
    pool = await open();
    store = await createStore({ pool, env: 'test', policy: POLICY });
    svc = createCoopAdmin949({ store });
    const at = { sourceUrl: 'https://example.invalid/note', occurredAt: `${DAY}T08:00:00+08:00` };
    for (const [memberId, displayName] of [['a', '甲'], ['b', '乙'], ['c', '丙'], ['d', '丁']]) {
      expect((await call(M1, 'POST', '/backfill', { kind: 'join', memberId, displayName, ...at })).status).toBe(200);
    }
    await store.withCoop('t', 'seed', (coop) => {
      for (let i = 1; i <= 11; i++) coop.registerWork(`w${i}`, 'a');
    });
    // 投稿要點數，測試直接在帳本裡放好已刊出的狀態
    await store.withCoop('t', 'points', (coop) => { for (let m = 1; m <= 9; m++) coop.grantMonthly('a', `2027-0${m}`); });
    for (const [workId, memberId] of [...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(i => [`w${i}`, 'a']), ['wb', 'b']]) {
      const r = await call(M1, 'POST', '/backfill', { kind: 'submission', memberId, workId, approved: true, reason: '看過', ...at });
      expect(r.body.status).toBe('approved');
    }
  });
  afterEach(async () => { await pool.end(); });

  const fb = (over = {}) => ({ memberId: 'b', workId: 'w1', commentId: 'c1', sourceUrl: 'https://example.invalid/report/1',
    occurredAt: `${DAY}T10:00:00+08:00`, reason: '四件都符合', platform: 'threads', account: '@Yi_Kitchen',
    commentText: '蛋液慢動作很好看，字幕往上移一點會更清楚', screenshotSha256: shot(1), method: 'link',
    seenAccount: 'yi_kitchen', seenText: '蛋液慢動作很好看，字幕往上移一點會更清楚', ...over });
  const award = (over, id = M1) => call(id, 'POST', '/feedback', fb(over));
  const points = async (memberId) => (await store.readCoop()).coop.balance(memberId).available;
  const reject = async (over, status, code) => {
    const before = await points((over && over.memberId) || 'b');
    const r = await award(over);
    expect([r.status, r.body.error]).toEqual([status, code]);
    expect(r.body.message).toMatch(/[\u4e00-\u9fff]/); // 一定講得出白話原因
    expect(await points((over && over.memberId) || 'b')).toBe(before);
    return r;
  };

  test('兩個地方都留言、核對過：+3，帳號登記給這位社員，核對紀錄查得到', async () => {
    const before = await points('b');
    const r = await award();
    expect(r.status).toBe(200);
    expect(await points('b')).toBe(before + 3);
    const acc = (await call(M1, 'GET', '/accounts', null, { memberId: 'b' })).body.accounts;
    expect(acc).toHaveLength(1);
    expect(acc[0]).toMatchObject({ platform: 'threads', account: 'yi_kitchen', memberId: 'b', displayName: '乙', status: 'active', statusText: '使用中', basis: 'c1', registeredBy: 'muse-1' });
    expect(acc[0].firstRegisteredAt).toBeTruthy();
    const checks = (await call(M1, 'GET', '/feedback-checks', null, { memberId: 'b' })).body.checks;
    expect(checks[0]).toMatchObject({ workId: 'w1', account: 'yi_kitchen', screenshotSha256: shot(1), method: 'link', methodText: '點進連結看到', checkedBy: 'muse-1', commentText: '蛋液慢動作很好看，字幕往上移一點會更清楚' });
    expect(checks[0].checkedAt).toBeTruthy();
  });

  test('只在社團留言（沒有作品底下的帳號、截圖）：0 點，講得出還差什麼', async () => {
    const r = await reject({ platform: undefined, account: undefined, screenshotSha256: undefined, method: undefined, seenAccount: undefined, seenText: undefined }, 400, 'evidence_incomplete');
    expect(r.body.message).toContain('只在社團留言是 0 點');
    expect(r.body.message).toContain('留言截圖');
    expect(r.body.message).toContain('在作品底下的帳號');
    // 補登那條路也一樣，不可以繞過去
    const old = await call(M1, 'POST', '/backfill', { kind: 'feedback', memberId: 'b', workId: 'w1', commentId: 'c1', approved: true,
      text: '這篇整理得很清楚，步驟照做就成功了，謝謝分享', reason: '回饋合格', sourceUrl: 'https://example.invalid/report/1', occurredAt: `${DAY}T10:00:00+08:00` });
    expect([old.status, old.body.error]).toEqual([400, 'evidence_incomplete']);
    // 先記成待審、之後再核准，也一樣要憑據
    await call(M1, 'POST', '/backfill', { kind: 'feedback', memberId: 'b', workId: 'w1', commentId: 'c9', text: '只在社團說好看',
      sourceUrl: 'https://example.invalid/report/9', occurredAt: `${DAY}T10:00:00+08:00` });
    const before = await points('b');
    const late = await call(M1, 'POST', '/feedback/c9/approve', { reason: '好', sourceUrl: 'https://example.invalid/report/9' });
    expect([late.status, late.body.error]).toEqual([400, 'evidence_incomplete']);
    expect(await points('b')).toBe(before);
    const done = await call(M1, 'POST', '/feedback/c9/approve', fb({ commentId: 'c9' }));
    expect(done.status).toBe(200);
    expect(await points('b')).toBe(before + 3);
  });

  test('帳號已經登記給別人：不給點，也不改登記', async () => {
    expect((await award()).status).toBe(200);
    await reject({ memberId: 'c', commentId: 'c2', screenshotSha256: shot(2) }, 409, 'account_belongs_to_other');
    await reject({ memberId: 'c', commentId: 'c2', screenshotSha256: shot(2), account: ' ＠YI_KITCHEN ', seenAccount: 'yi_kitchen' }, 409, 'account_belongs_to_other');
    const acc = (await call(MAC, 'GET', '/accounts', null, { platform: 'threads', account: '@yi_kitchen' })).body.accounts;
    expect(acc.map(a => a.memberId)).toEqual(['b']);
    // 同名但不同平台是不同帳號；一位社員可以有很多個
    expect((await award({ memberId: 'c', commentId: 'c3', screenshotSha256: shot(3), platform: 'instagram' })).status).toBe(200);
    expect((await award({ commentId: 'c4', workId: 'w2', screenshotSha256: shot(4), platform: 'youtube', account: 'yi', seenAccount: '@YI' })).status).toBe(200);
    expect((await call(M1, 'GET', '/accounts', null, { memberId: 'b' })).body.accounts).toHaveLength(2);
  });

  test('同一張截圖用兩次：不給點', async () => {
    expect((await award()).status).toBe(200);
    await reject({ workId: 'w2', commentId: 'c2' }, 409, 'screenshot_reused');
    await reject({ memberId: 'c', workId: 'w2', commentId: 'c2', account: 'other', seenAccount: 'other' }, 409, 'screenshot_reused');
  });

  test('作品底下的帳號或文字對不上：不給點；空格、換行、表情符號不算不同', async () => {
    await reject({ seenAccount: 'somebody' }, 409, 'account_mismatch');
    await reject({ seenText: '蛋液很好看' }, 409, 'text_mismatch');
    await reject({ seenText: undefined }, 400, 'evidence_incomplete');
    const r = await award({ commentText: '蛋液慢動作很好看 🥚✨\n字幕往上移一點會更清楚 👍🏻', seenText: '蛋液慢動作 很好看字幕往上移一點會更清楚' });
    expect(r.status).toBe(200);
  });

  test('留言被藏起來、作品不能留言：看截圖替代，要寫是哪一種', async () => {
    await reject({ method: 'screenshot' }, 400, 'exception_required');
    await reject({ method: 'screenshot', exception: 'comment_hidden', seenText: undefined }, 400, 'evidence_incomplete');
    expect((await award({ method: 'screenshot', exception: 'comment_hidden' })).status).toBe(200);
    expect((await award({ method: 'screenshot', exception: 'comments_closed', workId: 'w2', commentId: 'c2', screenshotSha256: shot(2), seenAccount: undefined, seenText: undefined })).status).toBe(200);
    const checks = (await call(SUP, 'GET', '/feedback-checks', null, { memberId: 'b' })).body.checks;
    expect(checks.map(c => c.exceptionText).sort()).toEqual(['作品不能留言', '留言被平台藏起來'].sort());
    expect(checks.every(c => c.methodText === '看截圖替代')).toBe(true);
  });

  test('自己的作品、同一篇第二次、一天第 11 則：不給點', async () => {
    await reject({ memberId: 'a', account: 'jia', seenAccount: 'jia' }, 409, 'self_review');
    for (let i = 1; i <= 10; i++) expect((await award({ workId: `w${i}`, commentId: `c${i}`, screenshotSha256: shot(i) })).status).toBe(200);
    await reject({ workId: 'w1', commentId: 'c1b', screenshotSha256: shot('1b') }, 409, 'already_reviewed');
    await reject({ workId: 'w11', commentId: 'c11', screenshotSha256: shot(11) }, 409, 'daily_limit');
    // 台北時間隔天就可以
    expect((await award({ workId: 'w11', commentId: 'c11', screenshotSha256: shot(11), occurredAt: '2026-12-21T00:01:00+08:00' })).status).toBe(200);
  });

  test('原樣重送只算一次；同一則改了內容再送會被擋', async () => {
    expect((await award()).status).toBe(200);
    const before = await points('b');
    const again = await award();
    expect([again.status, again.body.duplicate]).toEqual([200, true]);
    expect(await points('b')).toBe(before);
    await reject({ screenshotSha256: shot(2) }, 409, 'source_conflict');
  });

  test('留言長短、寫得好不好都不影響給點', async () => {
    expect((await award({ commentText: '好看！', seenText: '好看！' })).status).toBe(200);
  });

  test('改名：下一則回報寫「舊帳號 → 新帳號」就更新，舊名留紀錄、別人不能拿去用', async () => {
    expect((await award()).status).toBe(200);
    const next = { workId: 'w2', commentId: 'c2', screenshotSha256: shot(2), account: 'yi_new', seenAccount: 'yi_new' };
    // 別人不可以用改名把帳號搶走
    await reject({ ...next, memberId: 'c', previousAccount: 'yi_kitchen' }, 409, 'old_account_not_registered');
    expect((await award({ ...next, previousAccount: '@yi_kitchen' })).status).toBe(200);
    const acc = (await call(M1, 'GET', '/accounts', null, { memberId: 'b' })).body.accounts;
    expect(acc.find(a => a.account === 'yi_new')).toMatchObject({ status: 'active' });
    expect(acc.find(a => a.account === 'yi_kitchen')).toMatchObject({ status: 'renamed', statusText: '已改名', renamedTo: 'yi_new', basis: 'c1' });
    await reject({ workId: 'w3', memberId: 'd', commentId: 'c3', screenshotSha256: shot(3) }, 409, 'account_belongs_to_other');
    await reject({ workId: 'w3', commentId: 'c3', screenshotSha256: shot(3) }, 409, 'account_renamed');
  });

  test('後台也能改名、停用；muse-1、值班、Mac 可以，要寫理由、留紀錄', async () => {
    expect((await award()).status).toBe(200);
    const body = { memberId: 'b', platform: 'threads', from: 'yi_kitchen', to: 'yi_new' };
    expect((await call(SUP, 'POST', '/accounts/rename', body)).body.error).toBe('reason_required');
    expect((await call(SUP, 'POST', '/accounts/rename', { ...body, memberId: 'c', reason: '本人說改名' })).body.error).toBe('old_account_not_registered');
    expect((await call(SUP, 'POST', '/accounts/rename', { ...body, reason: '本人說改名' })).status).toBe(200);
    expect((await call(MAC, 'POST', '/accounts/status', { platform: 'threads', account: 'yi_new', status: 'disabled', reason: '本人說不用了' })).body.statusText).toBe('停用');
    await reject({ workId: 'w2', commentId: 'c2', screenshotSha256: shot(2), account: 'yi_new', seenAccount: 'yi_new' }, 409, 'account_disabled');
    expect((await call(M1, 'POST', '/accounts/status', { platform: 'threads', account: 'nobody', status: 'disabled', reason: 'x' })).body.error).toBe('account_not_found');
    // 改回以前用過的名字
    await call(M1, 'POST', '/accounts/status', { platform: 'threads', account: 'yi_new', status: 'active', reason: '恢復' });
    expect((await call(M1, 'POST', '/accounts/rename', { memberId: 'b', platform: 'threads', from: 'yi_new', to: 'yi_kitchen', reason: '改回來' })).status).toBe(200);
    const acc = (await call(M1, 'GET', '/accounts', null, { memberId: 'b' })).body.accounts;
    expect(acc.map(a => [a.account, a.status]).sort()).toEqual([['yi_kitchen', 'active'], ['yi_new', 'renamed']]);
  });

  test('帳號貼連結、平台亂填、截圖不是指紋：擋下並說原因', async () => {
    await reject({ account: 'https://www.threads.net/@yi' }, 400, 'account_invalid');
    await reject({ platform: 'myspace' }, 400, 'platform_invalid');
    await reject({ screenshotSha256: 'https://example.invalid/shot.png' }, 400, 'screenshot_invalid');
  });

  test('給點只有 muse-1；值班、Mac 只能看和管帳號，沒登入什麼都看不到', async () => {
    for (const id of [SUP, MAC]) {
      expect((await award({}, id)).status).toBe(403);
      expect((await call(id, 'POST', '/feedback/c1/approve', fb())).status).toBe(403);
      expect((await call(id, 'GET', '/accounts')).status).toBe(200);
      expect((await call(id, 'GET', '/feedback-checks')).status).toBe(200);
    }
    expect((await award({}, H)).status).toBe(403); // 後台總管也不能冒充 muse-1 核准
    for (const p of ['/accounts', '/feedback-checks']) expect((await call(identityOfActor('muse-30'), 'GET', p)).status).toBe(403);
  });

  test('公開總榜沒有平台帳號、留言原文、截圖、連結', async () => {
    const router = express.Router();
    mount(router, { getPool: () => pool, secret: 'x', isAdmin: async () => false, sessionIdentity: (req) => req.get('x-actor') || null,
      env: 'test', scheduler: false, log: { error() {} } });
    const app = express().use('/hub', router);
    const saved = await request(app).post('/hub/coop-admin/feedback').set('x-actor', 'muse-1').send(fb());
    expect(saved.status).toBe(200);
    const pub = await request(app).get('/hub/coop-leaderboard/public');
    expect(pub.status).toBe(200);
    expect(pub.body.rows.find(r => r.displayName === '乙').feedbackPoints).toBe(3);
    for (const row of pub.body.rows) expect(Object.keys(row).sort()).toEqual(['balance', 'displayName', 'feedbackPoints', 'monthlyFeedbackCount', 'rank']);
    expect(pub.text).not.toMatch(/yi_kitchen|threads|蛋液|example\.invalid/i);
    expect(pub.text).not.toContain(shot(1));
    for (const p of ['accounts', 'feedback-checks', 'accounts?memberId=b']) {
      const r = await request(app).get('/hub/coop-admin/' + p);
      expect(r.status).toBe(401);
      expect(r.text).not.toMatch(/yi_kitchen|蛋液/);
    }
    // 帶查詢條件的網址也讀得到（muse-1 用的方式）
    const mine = await request(app).get('/hub/coop-admin/accounts?memberId=b').set('x-actor', 'muse-1');
    expect(mine.body.accounts.map(a => a.account)).toEqual(['yi_kitchen']);
  });

  test('改社員名稱：總榜換新名稱，點數、帳號、流水不變，稽核記改前改後', async () => {
    const { publicRows } = require('../../aihankapps-coop-admin949');
    expect((await award()).status).toBe(200);
    const snap = async () => { const { coop, world } = await store.readCoop(); return { rows: publicRows(coop, world.memberMeta), ledger: coop.ledger(), code: world.memberMeta.b.memberCode }; };
    const before = await snap();
    const r = await call(M1, 'POST', '/members/rename', { memberId: 'b', displayName: '  創始成員 77 ', reason: '原本是帳號' });
    expect([r.status, r.body.before, r.body.displayName]).toEqual([200, '乙', '創始成員 77']);
    const after = await snap();
    expect(after.rows).toEqual(before.rows.map(x => (x.displayName === '乙' ? { ...x, displayName: '創始成員 77' } : x)));
    expect(after.ledger).toEqual(before.ledger);
    expect(after.code).toBe(before.code);
    expect((await call(M1, 'GET', '/accounts', null, { memberId: 'b' })).body.accounts.map(a => a.account)).toEqual(['yi_kitchen']);
    const log = real ? (await pool.query("SELECT actor,reason,source_id FROM muse_coop_audit WHERE action='rename_member'")).rows
      : pool.db.audit.filter(p => p[1] === 'rename_member').map(p => ({ actor: p[2], reason: p[3], source_id: p[4] }));
    expect(log).toEqual([{ actor: 'muse-1', reason: '原本是帳號', source_id: 'b:乙->創始成員 77' }]);
  });

  test('改社員名稱：值班、Mac、Hank 也能改；其他人 403；重複、空白、太長、網址、帳號都擋，名稱不變', async () => {
    expect((await award()).status).toBe(200);
    const rename = (over, id = M1) => call(id, 'POST', '/members/rename', { memberId: 'b', displayName: '小乙', reason: '本人說的', ...over });
    const nameOf = async () => (await store.readCoop()).world.memberMeta.b.displayName;
    for (const id of [null, identityOfActor('muse-30')]) expect((await rename({}, id)).status).toBe(403);
    for (const [over, status, code] of [
      [{ memberId: 'nobody' }, 404, 'member_not_found'], [{ memberId: '' }, 400, 'member_required'], [{ reason: ' ' }, 400, 'reason_required'],
      [{ displayName: ' \u200B ' }, 400, 'display_name_required'], [{ displayName: undefined }, 400, 'display_name_required'],
      [{ displayName: '字'.repeat(61) }, 400, 'display_name_too_long'],
      [{ displayName: 'https://example.invalid/me' }, 400, 'display_name_has_url'], [{ displayName: '看我 example.com' }, 400, 'display_name_has_url'],
      [{ displayName: '甲' }, 409, 'display_name_taken'], [{ displayName: ' 丙 ' }, 409, 'display_name_taken'], [{ displayName: '乙' }, 409, 'display_name_unchanged'],
      [{ displayName: 'yi_kitchen' }, 409, 'display_name_is_account'], [{ displayName: '@Yi_Kitchen' }, 409, 'display_name_is_account'],
    ]) {
      const r = await rename(over);
      expect([over, r.status, r.body.error]).toEqual([over, status, code]);
      expect(r.body.message).toMatch(/[\u4e00-\u9fff]/);
      expect(await nameOf()).toBe('乙');
    }
    let n = 0;
    for (const id of [SUP, MAC, H]) expect((await rename({ displayName: `小乙${++n}` }, id)).status).toBe(200);
    expect((await rename({ displayName: '字'.repeat(60) })).status).toBe(200);
  });

  test('入會補登：名稱是這位社員登記過的帳號就擋下；換成別的名稱可以，原樣重送不受影響', async () => {
    const at = { sourceUrl: 'https://example.invalid/note', occurredAt: `${DAY}T08:00:00+08:00` };
    await pool.query('INSERT INTO muse_coop_accounts(env,platform,account,member_id,basis,registered_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$6)', ['test', 'ig', 'eve.draws', 'e', 'x', 'x']);
    const join = (displayName) => call(M1, 'POST', '/backfill', { kind: 'join', memberId: 'e', displayName, ...at });
    const bad = await join('@Eve.Draws');
    expect([bad.status, bad.body.error]).toEqual([409, 'display_name_is_account']);
    expect(bad.body.message).toContain('請用對方自己取的名稱；沒有就用創始成員加編號');
    expect((await store.readCoop()).world.memberMeta.e).toBeUndefined();
    expect((await join('小戊')).status).toBe(200);
    expect((await join('小戊')).body.duplicate).toBe(true);
  });

  (real ? test : test.skip)('資料庫自己也擋：同一個帳號不可能有兩位社員；同時搶登記只有一位成功', async () => {
    const [x, y] = await Promise.all([award({ memberId: 'b' }), award({ memberId: 'c', commentId: 'c2', screenshotSha256: shot(2) })]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    const owner = (await pool.query("SELECT member_id FROM muse_coop_accounts WHERE platform='threads' AND account='yi_kitchen'")).rows;
    expect(owner).toHaveLength(1);
    await expect(pool.query("INSERT INTO muse_coop_accounts(env,platform,account,member_id,basis,registered_by,updated_by) VALUES('test','threads','yi_kitchen','d','x','x','x')")).rejects.toMatchObject({ code: '23505', constraint: 'muse_coop_accounts_one_member' });
    // 沒給點的那一則，什麼都沒留下（整筆退回）
    expect((await pool.query('SELECT 1 FROM muse_coop_feedback_checks')).rows).toHaveLength(1);
    const v = await store.readonlyView();
    expect(v.halted).toBe(false);
  });
});
