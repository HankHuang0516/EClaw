'use strict';
// 看板 #949：withCoop 同一本帳、Dot 五案、Hank 15:01 muse-1 看過、補登、公開白名單
const fs = require('fs'); const path = require('path');
const { createStore } = require('../../muse-coop/store');
const { createCoopAdmin949, publicRows, identityOfActor, mount } = require('../../aihankapps-coop-admin949');

function fakePool(fail) {
  const db = { state: null, version: 0, entries: [], audit: [], meta: null };
  const q = async (sql, params = []) => {
    if (fail && fail(sql)) throw new Error('db_down');
    if (/CREATE TABLE|BEGIN|COMMIT|ROLLBACK|advisory|SAVEPOINT/.test(sql)) return { rows: [] };
    if (/FROM muse_coop_state/.test(sql)) return { rows: db.state ? [{ state: db.state, version: db.version }] : [] };
    if (/FROM muse_coop_entries/.test(sql)) return { rows: db.entries };
    if (/FROM muse_coop_meta/.test(sql)) return { rows: db.meta ? [{ data: db.meta }] : [] };
    if (/INSERT INTO muse_coop_entries/.test(sql)) {
      if (!db.entries.some(e => e.idempotency_key === params[5]))
        db.entries.push({ entry_id: params[1], member_id: params[2], type: params[3],
          delta: params[4], idempotency_key: params[5], payload: JSON.parse(params[6]) });
      return { rows: [] };
    }
    if (/INSERT INTO muse_coop_state/.test(sql)) { db.state = JSON.parse(params[1]); db.version = params[2]; return { rows: [] }; }
    if (/INSERT INTO muse_coop_meta/.test(sql)) { db.meta = JSON.parse(params[1]); return { rows: [] }; }
    if (/UPDATE muse_coop_state/.test(sql)) { db.state = JSON.parse(params[1]); db.version += 1; return { rows: [] }; }
    if (/INSERT INTO muse_coop_audit/.test(sql)) { db.audit.push(params); return { rows: [] }; }
    return { rows: [] };
  };
  return { db, query: q, connect: async () => ({ query: q, release() {} }) };
}
const H = identityOfActor('hank'), SUP = identityOfActor('muse-11'),
  MAC = identityOfActor('commander'), M1 = identityOfActor('muse-1');
// 這裡的資料都寫死在 2026 年 12 月；時鐘也固定在那時候，跨月、跨年、31 號跑結果都一樣（2027/1/1 起原本會失敗 7 項）
beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-28T12:00:00+08:00'), doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask',
    'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] }));
afterEach(() => jest.useRealTimers());

async function setup(fail) {
  const pool = fakePool(fail);
  const store = await createStore({ pool, env: 'test', policy: { accumulate: true, stackJoinMonth: false } });
  return { pool, store, svc: createCoopAdmin949({ store }) };
}
// 規章 v13：給點的回饋一定要帶核對憑據（憑據本身的規則在 aihankapps-coop-accounts.test.js）
const evidence = (b) => ({ platform: 'threads', account: `acc-${b.memberId}`, commentText: b.text, method: 'link', workUrl: `https://example.invalid/work/${b.workId}`,
  seenAccount: `acc-${b.memberId}`, seenText: b.text,
  screenshotSha256: require('crypto').createHash('sha256').update(String(b.commentId)).digest('hex') });
const call = (svc, identity, method, path, body) => svc.handle({ identity, method, path,
  body: path === '/backfill' && body && !body._raw
    ? { sourceUrl: 'https://example.invalid/hand-note', occurredAt: '2026-12-20T10:00:00+08:00',
      ...(body.kind === 'join' ? { questionsPending: false } : {}),
      ...(body.kind === 'submission' || body.kind === 'host_submission' ? { workUrl: `https://example.invalid/work/${body.workId}` } : {}),
      ...(body.kind === 'feedback' && body.approved ? evidence(body) : {}), ...body }
    : body });

describe('#949 管理總表 withCoop 同一本帳', () => {
  test('補登入會/投稿 muse-1 看過扣10/回饋+3 不重複，總表顯示看過時間理由', async () => {
    const { svc } = await setup();
    let r = await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'a', displayName: '小安', displayNameConsent: true });
    expect(r.status).toBe(200);
    r = await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'a', displayName: '小安', displayNameConsent: true });
    expect(r.body.duplicate).toBe(true);
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'b', displayName: '小貝', displayNameConsent: true });
    r = await call(svc, M1, 'POST', '/backfill',
      { kind: 'submission', memberId: 'a', workId: 'w1', approved: true, reason: '內容合格' });
    expect(r.body.status).toBe('approved'); expect(r.body.approvedAt).toBeTruthy();
    r = await call(svc, M1, 'POST', '/backfill',
      { kind: 'submission', memberId: 'a', workId: 'w1', approved: true, reason: '內容合格' });
    expect(r.body.duplicate).toBe(true);
    const fb = { kind: 'feedback', memberId: 'b', workId: 'w1', commentId: 'c1',
      authorId: 'a', text: '這篇整理得很清楚，步驟照做就成功了，謝謝分享', approved: true, reason: '回饋合格' };
    r = await call(svc, M1, 'POST', '/backfill', fb); expect(r.body.approved).toBe(true);
    r = await call(svc, M1, 'POST', '/backfill', fb); expect(r.body.duplicate).toBe(true);
    const subs = await call(svc, H, 'GET', '/submissions');
    expect(subs.body.submissions[0]).toMatchObject({ status: 'approved', approvedBy: 'muse-1', approveReason: '內容合格' });
    expect(subs.body.submissions[0].approvedAt).toBeTruthy();
    const roster = await call(svc, H, 'GET', '/roster');
    const a = roster.body.members.find(m => m.memberId === 'a');
    const b = roster.body.members.find(m => m.memberId === 'b');
    expect(a.available).toBe(20); expect(b.available).toBe(33); expect(b.earned).toBe(3);
    const sum = await call(svc, H, 'GET', '/summary');
    expect(sum.body.summary).toMatchObject({ members: 2, reconcileOk: true, reconcileDiff: 0 });
  });

  test('三身分驗權：監督、核對人改帳 403 留稽核，Mac 只能扣回，muse-1 看不到總表，公開只白名單', async () => {
    const { svc, pool, store } = await setup();
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'a', displayName: '小安', displayNameConsent: true });
    expect((await call(svc, MAC, 'GET', '/roster')).status).toBe(200);
    expect((await call(svc, MAC, 'POST', '/backfill', { kind: 'join', memberId: 'z', displayName: '小子', displayNameConsent: true })).status).toBe(403);
    for (const id of [SUP, identityOfActor('muse-5')]) {
      expect((await call(svc, id, 'GET', '/roster')).status).toBe(200);
      const r = await call(svc, id, 'POST', '/ledger/1/reverse', { reason: 'x' });
      expect(r.status).toBe(403); expect(JSON.stringify(r.body)).not.toContain('小安');
    }
    expect(pool.db.audit.some(a => String(a[1]).startsWith('denied:'))).toBe(true);
    expect((await call(svc, M1, 'GET', '/roster')).status).toBe(403);
    expect((await call(svc, identityOfActor('muse-99'), 'GET', '/roster')).status).toBe(403);
    const { coop, world } = await store.readCoop();
    const rows = publicRows(coop, world.memberMeta);
    // 看板卡 1374：公開列多 frozen 布林（排行榜標點數凍結），不加身分欄位
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['balance', 'displayName', 'feedbackPoints', 'frozen', 'monthlyFeedbackCount', 'rank']);
    expect(rows[0].frozen).toBe(false);
  });

  test('Dot五案：失敗不留成功稽核/拒絕稽核持久/不用舊store/正式mount非空/候選不發布', async () => {
    // 4) 正式 mount 載入同一帳本 memberMeta 非空
    const { svc, pool, store } = await setup();
    await store.withCoop('muse-1', 'join', (coop, world) => {
      coop.addMember('a'); world.memberMeta.a = { displayName: '小安' };
    });
    const svc2 = createCoopAdmin949({ store });
    const roster = await call(svc2, H, 'GET', '/roster');
    expect(roster.body.members).toHaveLength(1);
    expect(roster.body.members[0].displayName).toBe('小安');
    // 2) 拒絕稽核持久
    await call(svc, SUP, 'POST', '/ledger/1/reverse', { reason: 'x' });
    expect(pool.db.audit.filter(a => String(a[1]).startsWith('denied:'))).toHaveLength(1);
    // 3) 連續兩次 mutation 都生效（每次取最新）
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'b', displayName: '小貝', displayNameConsent: true });
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'c', displayName: '小蔡', displayNameConsent: true });
    expect((await call(svc, H, 'GET', '/summary')).body.summary.members).toBe(3);
    // 1)+5) persist 失敗：503、無成功稽核、讀取仍舊快照
    let failMeta = false;
    const p2 = fakePool(sql => failMeta && /INSERT INTO muse_coop_meta/.test(sql));
    const s2 = await createStore({ pool: p2, env: 'test', policy: { accumulate: true, stackJoinMonth: false } });
    const svc3 = createCoopAdmin949({ store: s2 });
    await call(svc3, M1, 'POST', '/backfill', { kind: 'join', memberId: 'a', displayName: '小安', displayNameConsent: true });
    const auditBefore = p2.db.audit.length;
    failMeta = true;
    const r = await call(svc3, M1, 'POST', '/backfill', { kind: 'join', memberId: 'b', displayName: '小貝', displayNameConsent: true });
    expect(r.status).toBe(503);
    failMeta = false;
    // fake pool 無真回滾：state 已寫入屬 fake 限制；稽核列在 meta 之後寫入故不應新增成功稽核
    expect(p2.db.audit.length).toBe(auditBefore);
  });

  test('每月+30 冪等、入會當月不疊加、跨月補跑不重複', async () => {
    const { store, svc } = await setup();
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'a', displayName: '小安', displayNameConsent: true });
    await store.runMonthly(new Date());
    let { coop } = await store.readCoop();
    expect(coop.balance('a').available).toBe(30);
    const next = new Date(Date.now() + 40 * 24 * 3600 * 1000);
    await store.runMonthly(next); await store.runMonthly(next);
    ({ coop } = await store.readCoop());
    expect(coop.balance('a').available).toBeGreaterThanOrEqual(60);
    const grants = coop.ledger().filter(e => e.reason === 'monthly');
    expect(new Set(grants.map(e => e.period)).size).toBe(grants.length);
  });

  test('投稿核准只有 muse-1 且理由必填；待審回饋指派過濾', async () => {
    const { svc } = await setup();
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'a', displayName: '小安', displayNameConsent: true });
    await call(svc, M1, 'POST', '/backfill', { kind: 'submission', memberId: 'a', workId: 'w1' });
    expect((await call(svc, H, 'POST', '/submissions/w1/approve', { reason: '好' })).status).toBe(403);
    expect((await call(svc, M1, 'POST', '/submissions/w1/approve', {})).status).toBe(400);
    const r = await call(svc, M1, 'POST', '/submissions/w1/approve', { reason: '看過沒問題' });
    expect(r.status).toBe(200); expect(r.body.approvedAt).toBeTruthy();
  });
});

describe('#949 Dot event21855 五案＋event22382 三案', () => {
  async function seeded() {
    const x = await setup();
    await call(x.svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'a', displayName: '甲', displayNameConsent: true });
    await call(x.svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'b', displayName: '乙', displayNameConsent: true });
    await call(x.svc, M1, 'POST', '/backfill',
      { kind: 'submission', memberId: 'a', workId: 'w1', approved: true, reason: '合格' });
    await call(x.svc, M1, 'POST', '/backfill', { kind: 'feedback', memberId: 'b', workId: 'w1',
      commentId: 'c1', authorId: 'a', text: '這篇整理得很清楚，步驟照做就成功了，謝謝分享', approved: true, reason: '回饋合格' });
    return x;
  }
  test('1+2 停核持久化跨重啟、summary 誠實、下一核准被擋', async () => {
    const { svc, store } = await seeded();
    await call(svc, M1, 'POST', '/backfill', { kind: 'submission', memberId: 'b', workId: 'w2' });
    const r = await call(svc, H, 'POST', '/ledger/1/reverse', { reason: '扣回入會點' });
    expect(r.status).toBe(409);
    const svc2 = createCoopAdmin949({ store }); // 重啟後讀同一持久帳
    const sum = (await call(svc2, H, 'GET', '/summary')).body.summary;
    expect(sum.halted).toBe(true);
    expect(sum.reconcileOk).toBe(false);
    expect(sum.needsAttention).toBeGreaterThan(0);
    const next = await call(svc2, M1, 'POST', '/submissions/w2/approve', { reason: '看過' });
    expect(next.status).toBe(409);
  });
  test('3 Hank 補登不可冒充 muse-1 核准；未刊出拒回饋點；退回還預留', async () => {
    const { svc } = await setup();
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'a', displayName: '甲', displayNameConsent: true });
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'b', displayName: '乙', displayNameConsent: true });
    let r = await call(svc, H, 'POST', '/backfill',
      { kind: 'submission', memberId: 'a', workId: 'w1', approved: true, reason: '代核准' });
    expect(r.status).toBe(403);
    await call(svc, M1, 'POST', '/backfill', { kind: 'submission', memberId: 'a', workId: 'w1' });
    r = await call(svc, M1, 'POST', '/backfill', { kind: 'feedback', memberId: 'b', workId: 'w1',
      commentId: 'c1', authorId: 'a', text: '這篇整理得很清楚，步驟照做就成功了，謝謝分享', approved: true, reason: '回饋合格' });
    expect(r.status).toBe(409);
    let roster = (await call(svc, H, 'GET', '/roster')).body.members;
    expect(roster.find(m => m.memberId === 'b').available).toBe(30);
    r = await call(svc, M1, 'POST', '/submissions/w1/reject', { reason: '內容不符' });
    expect(r.status).toBe(200);
    roster = (await call(svc, H, 'GET', '/roster')).body.members;
    const a = roster.find(m => m.memberId === 'a');
    expect(a.available).toBe(30); expect(a.reserved).toBe(0);
  });
  test('4 公開列退出者移除、不公開內部編號、對帳異常拒發布、總榜頁接 public API', async () => {
    const { svc, store } = await seeded();
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'fake-private-id' });
    await store.withCoop('muse-1', 'leave', (coop) => { coop.leave('b'); });
    const { coop, world } = await store.readCoop();
    const names = publicRows(coop, world.memberMeta).map(r => r.displayName);
    expect(names).toEqual(['甲', '社員 03']); // 沒填名稱用代號顯示，不公開內部編號（看板卡 1374）
    expect(names.join()).not.toContain('fake-private-id');
    const badCoop = { serialize: () => JSON.stringify({ members: [['x', {}]] }),
      ledger: () => [
        { id: 1, memberId: 'x', type: 'grant', reason: 'join', delta: 30, at: new Date().toISOString() },
        { id: 1, memberId: 'x', type: 'grant', reason: 'join', delta: 99, at: new Date().toISOString() }] };
    expect(() => publicRows(badCoop, { x: { displayName: '甲' } })).toThrow();
    const js = require('fs').readFileSync(
      require('path').join(__dirname, '../../public/AiHankApps/coop-leaderboard/coop-leaderboard.js'), 'utf8');
    expect(js).toContain('coop-leaderboard/public');
    // 讀取中、讀不到、真的還沒有人上榜，三種各說各的；「尚未連接資料」是內部用語，客人看不懂（12/24 細節巡檢）
    expect(js).toContain('總榜暫時讀不到');
    expect(js).toContain('正在讀取總榜');
    expect(js).not.toContain('尚未連接資料');
  });
  test('5 月排程 DB ready 即啟動、無請求也跑、失敗可重試', async () => {
    const pool = fakePool();
    let ready = false;
    const router = { use() {} };
    mount(router, { getPool: () => (ready ? pool : null), secret: 'x', isAdmin: async () => false,
      sessionIdentity: () => null, env: 'test', schedulerRetryMs: 10, log: { error() {} } });
    await new Promise(r => setTimeout(r, 30));
    expect(pool.db.audit.filter(a => a[1] === 'monthly_grant')).toHaveLength(0);
    ready = true;
    await new Promise(r => setTimeout(r, 120));
    expect(pool.db.audit.filter(a => a[1] === 'monthly_grant').length).toBeGreaterThanOrEqual(1);
  });

  test('6 管理頁任一來源失敗明示不可用，不把未知當零', async () => {
    const js = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-coop-admin.js'), 'utf8');
    expect(js).toMatch(/rs\.some\(function \(r\) \{ return r\.status !== 200/);
    expect(js).toContain('資料暫時不可用');
    expect(js).toContain("api('/submissions')");
    expect(js).toContain("api('/pending')");
  });
  test('7 mount 清除 detail 且舊回應失效，顯示核准/退回/申訴明細', async () => {
    const js = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-coop-admin.js'), 'utf8');
    expect(js).toMatch(/state\.detail = null/);
    expect(js).toMatch(/generation/);
    expect(js).toContain('approveReason'); expect(js).toContain('rejectReason');
    expect(js).toContain('申訴');
  });
  test('7b 社員列表有「改名稱」：原本那顆列按鈕照舊，擋下時顯示原因，名稱有跳脫', () => {
    const window = {};
    require('vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-coop-admin.js'), 'utf8'), { window });
    const { _render: render, _state: state } = window.HubCoopAdmin;
    const el = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
    const m = { memberId: 'x1', displayName: '假人<b>', memberCode: 'x1', available: 30, reserved: 0, earned: 0, needsAttention: true };
    state.data = { role: 'supervisor', summary: {}, members: [m], ledger: [] };
    render(el);
    expect(el.innerHTML).toContain('<button type="button" class="coop-row coop-attn" data-member="x1">');
    expect(el.innerHTML).toMatch(/data-rename="x1"[^>]*>改名稱<\/button>/);
    expect(el.innerHTML).not.toContain('data-rename-form'); expect(el.innerHTML).not.toContain('<b>假');
    state.rename = { memberId: 'x1', displayName: '"新"', reason: '', message: '換一個名稱', saving: false };
    render(el);
    expect(el.innerHTML).toContain('role="alert">換一個名稱'); expect(el.innerHTML).toContain('value="&quot;新&quot;"');
  });
  test('8 補登必填來源連結與原始時間、缺名拒絕，逐筆可對回', async () => {
    const { svc } = await setup();
    let r = await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'n1', _raw: true });
    expect(r.status).toBe(400);
    r = await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'n1', displayName: '小名', displayNameConsent: true, _raw: true });
    expect(r.status).toBe(400); // 缺 sourceUrl/occurredAt
    const src = { sourceUrl: 'https://example.invalid/note/1', occurredAt: '2026-12-20T10:00:00+08:00' };
    r = await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'n1', displayName: '小名', displayNameConsent: true, ...src });
    expect(r.status).toBe(200);
    r = await call(svc, M1, 'POST', '/backfill', { kind: 'submission', memberId: 'n1', workId: 'w9',
      approved: true, reason: '合格', ...src, sourceUrl: 'https://example.invalid/note/2' });
    expect(r.status).toBe(200);
    const subs = await call(svc, H, 'GET', '/submissions');
    expect(subs.body.submissions[0]).toMatchObject({ sourceUrl: 'https://example.invalid/note/2',
      occurredAt: '2026-12-20T10:00:00+08:00', reviewedBy: 'muse-1', reviewReason: '合格' });
    const roster = await call(svc, H, 'GET', '/roster');
    expect(roster.body.members.find(m => m.memberId === 'n1').displayName).toBe('小名');
  });
});

describe('#949 Dot event23513 四反例', () => {
  const fbText = '這篇整理得很清楚，步驟照做就成功了，謝謝分享';
  async function seed2() {
    const x = await setup();
    await call(x.svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'a', displayName: '甲', displayNameConsent: true });
    await call(x.svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'b', displayName: '乙', displayNameConsent: true });
    await call(x.svc, M1, 'POST', '/backfill', { kind: 'submission', memberId: 'a', workId: 'w1',
      approved: true, reason: '合格', sourceUrl: 'https://example.test/original',
      occurredAt: '2026-12-20T10:00:00+08:00' });
    return x;
  }
  test('9 同一投稿重送不同來源/時間/理由拒絕保留原證據，原樣冪等', async () => {
    const { svc } = await seed2();
    let r = await call(svc, M1, 'POST', '/backfill', { kind: 'submission', memberId: 'a', workId: 'w1',
      approved: true, reason: '改過的理由', sourceUrl: 'https://example.test/changed',
      occurredAt: '2026-12-21T10:00:00+08:00' });
    expect(r.status).toBe(409);
    let subs = (await call(svc, H, 'GET', '/submissions')).body.submissions;
    expect(subs[0].sourceUrl).toBe('https://example.test/original');
    expect(subs[0].occurredAt).toBe('2026-12-20T10:00:00+08:00');
    expect(subs[0].reviewReason).toBe('合格');
    r = await call(svc, M1, 'POST', '/backfill', { kind: 'submission', memberId: 'a', workId: 'w1',
      approved: true, reason: '合格', sourceUrl: 'https://example.test/original',
      occurredAt: '2026-12-20T10:00:00+08:00' });
    expect(r.status).toBe(200); expect(r.body.duplicate).toBe(true);
  });
  test('10 不同事件類型同 ID 不互相覆寫證據', async () => {
    const { svc } = await seed2();
    const r = await call(svc, M1, 'POST', '/backfill', { kind: 'feedback', memberId: 'b', workId: 'w1',
      commentId: 'w1', text: fbText, approved: true, reason: '回饋合格',
      sourceUrl: 'https://example.test/comment', occurredAt: '2026-12-20T11:00:00+08:00' });
    expect(r.status).toBe(200);
    const subs = (await call(svc, H, 'GET', '/submissions')).body.submissions;
    expect(subs[0].sourceUrl).toBe('https://example.test/original');
  });
  test('11 合格回饋補登缺核准理由拒絕不加點', async () => {
    const { svc } = await seed2();
    const r = await call(svc, M1, 'POST', '/backfill', { kind: 'feedback', memberId: 'b', workId: 'w1',
      commentId: 'c9', text: fbText, approved: true });
    expect(r.status).toBe(400);
    const roster = (await call(svc, H, 'GET', '/roster')).body.members;
    expect(roster.find(m => m.memberId === 'b').available).toBe(30);
    const ok = await call(svc, M1, 'POST', '/backfill', { kind: 'feedback', memberId: 'b', workId: 'w1',
      commentId: 'c9', text: fbText, approved: true, reason: '回饋合格' });
    expect(ok.status).toBe(200);
    const ledger = (await call(svc, H, 'GET', '/ledger')).body.ledger;
    expect(ledger.find(e => e.type === 'feedback').reason).toBe('回饋合格');
  });
  test('12 歷史入會按原始時間歸月、保留寫入時間、跨月回饋統計正確', async () => {
    const { svc, store } = await setup();
    const nov = { occurredAt: '2026-11-30T10:00:00+08:00', sourceUrl: 'https://example.test/nov' };
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'a', displayName: '甲', displayNameConsent: true, ...nov });
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'b', displayName: '乙', displayNameConsent: true, ...nov });
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'c', displayName: '丙', displayNameConsent: true, ...nov });
    await call(svc, M1, 'POST', '/backfill', { kind: 'submission', memberId: 'a', workId: 'w1',
      approved: true, reason: '合格', ...nov });
    await call(svc, M1, 'POST', '/backfill', { kind: 'feedback', memberId: 'b', workId: 'w1',
      commentId: 'c1', text: fbText, approved: true, reason: '回饋合格', ...nov });
    const r = await store.runMonthly(new Date('2026-12-24T04:00:00Z'));
    expect(r.period).toBe('2026-12'); expect(r.granted).toBe(0); // 補登當下已冪等補發（event23702），手動重跑不重複
    const { coop } = await store.readCoop();
    expect(coop.balance('c').available).toBe(60);
    const join = coop.ledger().find(e => e.type === 'grant' && e.reason === 'join' && e.memberId === 'c');
    expect(join.at).toContain('2026-11-30');
    expect(join.recordedAt).toBeTruthy(); expect(join.recordedAt).not.toContain('2026-11-30');
    const roster = (await call(svc, H, 'GET', '/roster')).body.members;
    const b = roster.find(m => m.memberId === 'b');
    expect(b.earned).toBe(3); expect(b.monthFeedback).toBe(0); // 11月回饋不算12月
  });
});

describe('#949 Dot event23702 三反例', () => {
  const fbText = '這篇整理得很清楚，步驟照做就成功了，謝謝分享';
  test('13 未來事件與非可信時間格式拒絕不給點', async () => {
    const { svc } = await setup();
    let r = await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'f1',
      displayName: '未來', sourceUrl: 'https://example.test/future',
      occurredAt: '2027-03-01T10:00:00+08:00' });
    expect(r.status).toBe(400);
    r = await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'f2',
      displayName: '格式', sourceUrl: 'https://example.test/fmt', occurredAt: '2026/12/20' });
    expect(r.status).toBe(400);
    const roster = (await call(svc, H, 'GET', '/roster')).body.members;
    expect(roster.find(m => m.memberId === 'f1')).toBeUndefined();
    expect(roster.find(m => m.memberId === 'f2')).toBeUndefined();
  });
  test('14 回饋早於入會/刊出拒絕不加點', async () => {
    const { svc } = await setup();
    const dec = { occurredAt: '2026-12-24T10:00:00+08:00', sourceUrl: 'https://example.test/dec' };
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'a', displayName: '甲', displayNameConsent: true, ...dec });
    await call(svc, M1, 'POST', '/backfill', { kind: 'join', memberId: 'b', displayName: '乙', displayNameConsent: true, ...dec });
    await call(svc, M1, 'POST', '/backfill', { kind: 'submission', memberId: 'a', workId: 'w1',
      approved: true, reason: '合格', ...dec });
    const r = await call(svc, M1, 'POST', '/backfill', { kind: 'feedback', memberId: 'b',
      workId: 'w1', commentId: 'c1', text: fbText, approved: true, reason: '回饋合格',
      occurredAt: '2026-11-01T10:00:00+08:00', sourceUrl: 'https://example.test/nov-fb' });
    expect(r.status).toBe(409);
    const roster = (await call(svc, H, 'GET', '/roster')).body.members;
    expect(roster.find(m => m.memberId === 'b').available).toBe(30);
  });
  test('15 月結後補登上月入會冪等補發，不等下個月、不重複', async () => {
    const { svc, store } = await setup();
    await store.runMonthly(new Date()); // 當月月結已跑
    const lastMonth = new Date(); lastMonth.setMonth(lastMonth.getMonth() - 1);
    const at = lastMonth.toISOString();
    const body = { kind: 'join', memberId: 'late', displayName: '晚補', displayNameConsent: true,
      sourceUrl: 'https://example.test/late', occurredAt: at };
    let r = await call(svc, M1, 'POST', '/backfill', body);
    expect(r.status).toBe(200);
    let roster = (await call(svc, H, 'GET', '/roster')).body.members;
    expect(roster.find(m => m.memberId === 'late').available).toBe(60);
    r = await call(svc, M1, 'POST', '/backfill', body); // 原樣重送冪等
    expect(r.status).toBe(200); expect(r.body.duplicate).toBe(true);
    await store.runMonthly(new Date()); // 後續 tick 重核不重複
    roster = (await call(svc, H, 'GET', '/roster')).body.members;
    expect(roster.find(m => m.memberId === 'late').available).toBe(60);
  });
});

describe('#1113 內部檢討', () => {
  test('十類齊、每類≤500、超限白話擋下、未授權不能寫、內容不進公開列', async () => {
    const { svc, store } = await setup();
    let r = await call(svc, H, 'GET', '/internal-review');
    expect(r.status).toBe(200);
    expect(r.body.internalReview.map(x => x.label)).toEqual(['入社申請','待審貼文','待補三題','待核回饋','申訴','等他回','海巡與私訊邀請','每日短片貼文','主辦人投稿','社群留言巡查']);
    r = await call(svc, M1, 'POST', '/internal-review', { category: 'join', text: '成員4位，申請已放行。' });
    expect(r.status).toBe(200);
    r = await call(svc, H, 'GET', '/internal-review');
    expect(r.body.internalReview[0]).toMatchObject({ text: '成員4位，申請已放行。', sourceCard: 954, updatedBy: 'muse-1' });
    expect(r.body.internalReview[0].updatedAt).toBeTruthy();
    r = await call(svc, M1, 'POST', '/internal-review', { category: 'join', text: '字'.repeat(501) });
    expect(r.status).toBe(400); expect(r.body.message).toContain('超過 500 字上限');
    r = await call(svc, MAC, 'POST', '/internal-review', { category: 'join', text: 'x' });
    expect(r.status).toBe(403);
    r = await call(svc, null, 'GET', '/internal-review');
    expect(r.status).toBe(403);
    const { coop, world } = await store.readCoop();
    expect(JSON.stringify(publicRows(coop, world.memberMeta))).not.toContain('成員4位');
  });
  test('前端：台北時間、標題白話、沒寫過寫還沒有進度', () => {
    const js = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-coop-admin.js'), 'utf8');
    expect(js).toContain("timeZone: 'Asia/Taipei'");
    expect(js).toContain('muse-1 各項進度（只有內部看得到）');
    expect(js).toContain('還沒有進度');
    expect(js).not.toContain('各類別動態進度');
    expect(js).not.toContain("+ ' UTC'");
  });
});
