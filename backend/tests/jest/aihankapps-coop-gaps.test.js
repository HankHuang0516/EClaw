'use strict';
// 共好圈後台缺的幾個動作（2026-12-26 盤點）：主辦人投稿、退出、停核解除、代班與核對人、
// 沒收的投稿、入會名稱檢查、同一個連結再投。全部假資料。
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { createStore } = require('../../muse-coop/store');
const { createCoopAdmin949, identityOfActor, publicRows, mount } = require('../../aihankapps-coop-admin949');
const { normalizeWorkUrl, isCoopGroupPost, needsLook } = require('../../muse-coop/links');
const { backends, closeAdmin } = require('./helpers/coop-pools');

const M1 = identityOfActor('muse-1'), SUP = identityOfActor('muse-11'), MAC = identityOfActor('commander'),
  CONSOLE = identityOfActor('console'), H = identityOfActor('hank');
const staffed = { staff: { deputy: 'muse-7', auditor: 'muse-5' } };
const DEPUTY = identityOfActor('muse-7', staffed), AUDITOR = identityOfActor('muse-5', staffed);
const shot = (n) => crypto.createHash('sha256').update(`shot-${n}`).digest('hex');
const at = (day, hour = '08:00') => ({ sourceUrl: `https://example.invalid/${day}/${hour}`, occurredAt: `2026-12-${day}T${hour}:00+08:00` });
const NOW = () => Date.parse('2026-12-26T16:00:00+08:00');
// 資料寫死在 2026 年 12 月，「這個月」也要用那時候算，不然 2027/1/1 起會失敗
beforeEach(() => jest.useFakeTimers({ now: NOW(), doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask',
    'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] }));
afterEach(() => jest.useRealTimers());
afterAll(closeAdmin);

describe.each(backends)('共好圈後台補齊（%s）', (name, open) => {
  let pool, svc, store;
  const real = name !== '假資料庫';
  const call = (id, method, p, body, query) => svc.handle({ identity: id, method, path: p, body, query });
  const join = (memberId, displayName, over = {}) => call(M1, 'POST', '/backfill', { kind: 'join', memberId, displayName, displayNameConsent: true, questionsPending: false, ...at('20'), ...over });
  const post = (over = {}, id = M1) => call(id, 'POST', '/backfill', { kind: 'submission', memberId: 'a', workId: 'w1', approved: true, reason: '看過', workUrl: `https://example.invalid/work/${over.workId || 'w1'}`, ...at('20', '09:00'), ...over });
  const feedback = (over = {}, id = M1) => {
    const b = { memberId: 'b', workId: 'w1', commentId: 'c1', reason: '四件都符合', ...at('20', '10:00'), ...over };
    return call(id, 'POST', '/feedback', { platform: 'threads', account: `acc-${b.memberId}`, commentText: '開頭那段很好看', method: 'link',
      seenAccount: `acc-${b.memberId}`, seenText: '開頭那段很好看', workUrl: `https://example.invalid/work/${b.workId}`, ...b });
  };
  const points = async (id) => (await store.readCoop()).coop.balance(id);
  const board = async () => { const { coop, world } = await store.readCoop(); return publicRows(coop, world.memberMeta); };
  const summary = async () => (await call(H, 'GET', '/summary')).body.summary;
  const actions = async () => (real ? (await pool.query('SELECT action FROM muse_coop_audit ORDER BY id')).rows.map(r => r.action) : pool.db.audit.map(p => p[1]));
  const refused = (r, status, code) => {
    expect([r.status, r.body.error]).toEqual([status, code]);
    expect(r.body.message).toMatch(/[\u4e00-\u9fff]/); // 一定講得出白話原因
  };

  beforeEach(async () => {
    pool = await open();
    store = await createStore({ pool, env: 'test', policy: { accumulate: true, stackJoinMonth: false } });
    svc = createCoopAdmin949({ store, now: NOW });
    for (const [id, displayName] of [['a', '甲'], ['b', '乙'], ['c', '丙']]) expect((await join(id, displayName)).status).toBe(200);
  });
  afterEach(async () => { await pool.end(); });

  describe('主辦人投稿', () => {
    const host = (over = {}, id = M1) => call(id, 'POST', '/backfill', { kind: 'host_submission', workId: 'h1', reason: '主辦人的貼文', workUrl: `https://example.invalid/work/${over.workId || 'h1'}`, ...at('20', '09:00'), ...over });
    test('不扣點、不上總榜，社員去回饋照給 3 點', async () => {
      const before = await board();
      const r = await host();
      expect([r.status, r.body.status]).toEqual([200, 'approved']);
      expect(await board()).toEqual(before);
      expect((await store.readCoop()).coop.ledger()).toHaveLength(3); // 只有三筆入會
      expect((await feedback({ workId: 'h1' })).status).toBe(200);
      expect((await points('b')).available).toBe(33);
      expect((await board()).map(x => x.displayName)).toEqual(['乙', '甲', '丙'].sort((x, y) => (x === '乙' ? -1 : y === '乙' ? 1 : x.localeCompare(y, 'zh-Hant'))));
      const row = (await call(H, 'GET', '/submissions')).body.submissions.find(s => s.workId === 'h1');
      expect(row).toMatchObject({ host: true, displayName: '主辦人', status: 'approved' });
      expect((await summary())).toMatchObject({ members: 3, reconcileOk: true });
    });
    test('同一篇只算一次、刊出前的回饋不算；原樣重送不重複，換內容會擋', async () => {
      await host();
      refused(await feedback({ workId: 'h1', ...at('20', '08:30') }), 409, 'event_before_publication');
      await feedback({ workId: 'h1' });
      refused(await feedback({ workId: 'h1', commentId: 'c2' }), 409, 'already_reviewed');
      expect((await host()).body.duplicate).toBe(true);
      refused(await host({ reason: '別的理由' }), 409, 'source_conflict');
    });
    describe('社團那篇重發：只更正社團連結（看板 #1205）', () => {
      const link = n => 'https://www.facebook.com/groups/1147946308037610/posts/' + n;
      const fix = (body, id = M1, work = 'h1') => call(id, 'POST', `/submissions/${work}/source`, body);
      const row = async () => (await call(H, 'GET', '/submissions')).body.submissions.find(s => s.workId === 'h1');
      beforeEach(async () => {
        expect((await host({ sourceUrl: link(100), workUrl: 'https://example.com/works/1' })).status).toBe(200);
        expect((await post({ sourceUrl: link(200) })).status).toBe(200);
      });
      test('留下改前的；作品、刊出時間、點數不動；重送不多一筆', async () => {
        const { sourceUrl: old, ...before } = await row(), had = await points('a');
        const r = await fix({ sourceUrl: link(101), reason: '社團那篇重發' });
        expect([r.status, r.body]).toEqual([200, { success: true, workId: 'h1', sourceUrl: link(101), before: old }]);
        expect((await fix({ sourceUrl: link(101) + '/?mibextid=x', reason: '再送一次' })).body.duplicate).toBe(true);
        const { sourceUrl, sourceHistory, ...rest } = await row();
        expect([old, sourceUrl]).toEqual([link(100), link(101)]);
        expect(rest).toEqual(before);
        expect(sourceHistory).toEqual([{ sourceUrl: link(100), replacedAt: new Date(NOW()).toISOString(), by: 'muse-1', reason: '社團那篇重發' }]);
        expect(await points('a')).toEqual(had);
        expect(await actions()).toContain('correct_host_source');
        expect((await feedback({ workId: 'h1', workUrl: 'https://example.com/works/1' })).status).toBe(200); // 更正後照樣能回饋給點
      });
      test('社員的投稿、別篇用過的連結、社團以外的網址、沒寫理由、別的身分，都不改', async () => {
        const good = { sourceUrl: link(101), reason: '重發' };
        refused(await fix(good, M1, 'w1'), 409, 'not_host_submission');
        refused(await fix(good, M1, 'none'), 404, 'unknown_work');
        refused(await fix({ ...good, sourceUrl: link(200) }), 409, 'source_url_used');
        for (const sourceUrl of ['https://example.com/posts/1', 'https://www.facebook.com/groups/1147946308037610', '', undefined]) refused(await fix({ ...good, sourceUrl }), 400, 'source_url_not_group_post');
        refused(await fix({ sourceUrl: link(101) }), 400, 'reason_required');
        for (const who of [SUP, AUDITOR, MAC, H]) expect((await fix(good, who)).status).toBe(403);
        expect((await row()).sourceUrl).toBe(link(100));
        expect(await row()).not.toHaveProperty('sourceHistory');
      });
    });
    test('不能蓋掉社員的投稿；社員編號不能用保留字；要寫理由；只有執行的人能登記', async () => {
      await post();
      refused(await host({ workId: 'w1' }), 409, 'source_conflict');
      refused(await join('host', '小戊'), 400, 'member_id_reserved');
      refused(await host({ reason: ' ' }), 400, 'reason_required');
      for (const id of [H, SUP, MAC, AUDITOR]) expect((await host({}, id)).status).toBe(403);
    });
  });

  describe('退出、移除', () => {
    const leave = (over = {}, id = M1) => call(id, 'POST', '/members/leave', { memberId: 'b', reason: '自己退出社團', ...over });
    test('名字當下從總榜拿掉、預留還掉、之後每月不再加點、再送回饋和投稿都不收', async () => {
      await post({ memberId: 'b', workId: 'wait', approved: false });
      const r = await leave();
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ memberId: 'b', kind: 'left', cancelledSubmissions: 1 });
      expect((await board()).map(x => x.displayName).sort()).toEqual(['丙', '甲'].sort());
      expect((await points('b')).reserved).toBe(0);
      const before = await points('b');
      await store.runMonthly(new Date('2027-01-05T00:00:00Z'));
      expect(await points('b')).toEqual(before);
      expect((await points('a')).available).toBe(60);
      await post();
      refused(await feedback({}), 409, 'not_active_member');
      refused(await post({ memberId: 'b', workId: 'w9' }), 409, 'not_active_member');
      const s = await summary();
      expect(s).toMatchObject({ members: 2, leftMembers: 1, reconcileOk: true, queuedSubmissions: 0 });
      const row = (await call(H, 'GET', '/roster')).body.members;
      expect(row[row.length - 1]).toMatchObject({ memberId: 'b', left: true, leftKind: 'left', needsAttention: false });
    });
    test('名字空出來可以給別人；同一位重送不出錯；退出的人不會被當成重新入會成功', async () => {
      await leave();
      expect((await leave()).body.duplicate).toBe(true);
      expect((await join('d', '乙')).status).toBe(200);
      refused(await join('b', '乙'), 409, 'member_left');
    });
    test('muse-1、代班、值班、Mac、Hank 可以；核對人和其他人不行；要寫理由、找得到人', async () => {
      for (const id of [AUDITOR, identityOfActor('muse-30'), null]) expect((await leave({}, id)).status).toBe(403);
      refused(await leave({ reason: '' }), 400, 'reason_required');
      refused(await leave({ memberId: 'nobody' }), 404, 'member_not_found');
      refused(await leave({ kind: 'x' }), 400, 'leave_kind_invalid');
      expect((await leave({ kind: 'removed', reason: '賣東西勸過兩次' }, MAC)).body.kind).toBe('removed');
      expect((await leave({ memberId: 'c' }, DEPUTY)).status).toBe(200);
      expect((await leave({ memberId: 'a' }, SUP)).status).toBe(200);
      expect((await actions()).filter(x => x === 'member_leave')).toHaveLength(3);
    });
  });

  describe('退出後再加入', () => {
    const leave = (over = {}, id = M1) => call(id, 'POST', '/members/leave', { memberId: 'b', reason: '自己退出社團', ...over });
    const rejoin = (over = {}, id = M1) => call(id, 'POST', '/members/rejoin', { memberId: 'b', reason: '重新申請，已放行', occurredAt: '2026-12-26T15:00:00+08:00', ...over });
    const types = async () => (await store.readCoop()).coop.ledger().filter(e => e.memberId === 'b').map(e => e.type);
    test('退出時點數作廢；回來用原本的編號和平台帳號，從 0 開始，不再送 30 點', async () => {
      await post(); await feedback(); // 乙 33 點，帳號登記好了
      expect((await leave()).body.forfeitedPoints).toBe(33);
      expect(await points('b')).toEqual({ available: 0, reserved: 0 });
      const r = await rejoin();
      expect([r.status, r.body]).toEqual([200, expect.objectContaining({ memberId: 'b', displayName: '乙', points: 0 })]);
      expect(await types()).toEqual(['grant', 'feedback', 'forfeit']);
      expect((await board()).find(x => x.displayName === '乙')).toMatchObject({ balance: 0, feedbackPoints: 0, monthlyFeedbackCount: 0 });
      expect(await summary()).toMatchObject({ members: 3, leftMembers: 0, reconcileOk: true });
      expect((await call(H, 'GET', '/roster')).body.members.find(m => m.memberId === 'b')).toMatchObject({ left: false, leftKind: null, leftAt: null });
      // 原本的平台帳號直接能用；同一篇拿過的不再給
      await post({ workId: 'w2', ...at('26', '15:10') });
      expect((await feedback({ workId: 'w2', commentId: 'c2', ...at('26', '15:30') })).status).toBe(200);
      expect((await points('b')).available).toBe(3);
      expect((await board()).find(x => x.displayName === '乙')).toMatchObject({ balance: 3, feedbackPoints: 3, monthlyFeedbackCount: 1 });
      refused(await feedback({ commentId: 'c3', ...at('26', '15:40') }), 409, 'already_reviewed');
      expect((await actions()).filter(x => x === 'member_rejoin')).toHaveLength(1);
    });
    test('離開期間和回來那個月的 30 點不補，下個月起照發', async () => {
      await leave();
      await store.runMonthly(new Date('2027-01-05T00:00:00Z'));
      svc = createCoopAdmin949({ store, now: () => Date.parse('2027-02-10T12:00:00+08:00') });
      expect((await rejoin({ occurredAt: '2027-02-10T10:00:00+08:00' })).status).toBe(200);
      await store.runMonthly(new Date('2027-02-11T00:00:00Z'));
      expect((await points('b')).available).toBe(0);
      expect((await points('a')).available).toBe(90);
      await store.runMonthly(new Date('2027-03-01T00:00:00Z'));
      await store.runMonthly(new Date('2027-03-02T00:00:00Z'));
      expect((await points('b')).available).toBe(30);
    });
    test('自己退出的，muse-1、代班、值班、Mac、Hank 都能恢復；被移出的只有 Mac 和 Hank', async () => {
      for (const id of [M1, DEPUTY, SUP, MAC, H]) {
        await leave();
        expect([id.id, (await rejoin({}, id)).status]).toEqual([id.id, 200]);
      }
      for (const id of [AUDITOR, identityOfActor('muse-30'), null]) expect((await rejoin({}, id)).status).toBe(403);
      for (const ok of [MAC, H]) {
        await leave({ kind: 'removed', reason: '賣東西勸過兩次' }, MAC);
        for (const id of [M1, DEPUTY, SUP]) refused(await rejoin({}, id), 403, 'removed_needs_mac');
        expect((await rejoin({}, ok)).status).toBe(200);
      }
    });
    test('欄位不對、沒退出過、名字被別人用走，都講得出原因；重送不重複', async () => {
      expect((await rejoin()).body.duplicate).toBe(true); // 本來就在
      refused(await rejoin({ memberId: 'nobody' }), 404, 'member_not_found');
      await leave();
      refused(await rejoin({ reason: '' }), 400, 'reason_required');
      refused(await rejoin({ occurredAt: '昨天' }), 400, 'occurred_at_untrusted_format');
      refused(await rejoin({ occurredAt: '2026-12-28T00:00:00+08:00' }), 400, 'future_event_not_allowed');
      await join('d', '乙');
      refused(await rejoin(), 409, 'display_name_taken');
      expect((await rejoin({ displayName: '乙二' })).body.displayName).toBe('乙二');
      expect((await rejoin({ displayName: '乙二' })).body.duplicate).toBe(true);
      expect(await types()).toEqual(['grant', 'forfeit']);
      refused(await post({ memberId: 'b', workId: 'old', ...at('25') }), 409, 'event_before_join'); // 不在社團那段時間的不收
    });
    test('作廢前的流水不能再扣回或退點；記錯人退出時，Mac 扣回「作廢」那一筆就還他', async () => {
      await leave();
      await rejoin();
      const ledger = (await store.readCoop()).coop.ledger().filter(e => e.memberId === 'b');
      refused(await call(MAC, 'POST', `/ledger/${ledger[0].id}/reverse`, { reason: '入會給錯' }), 409, 'entry_forfeited');
      expect((await summary()).halted).toBe(false);
      expect((await call(MAC, 'POST', `/ledger/${ledger[1].id}/reverse`, { reason: '退出記錯人' })).status).toBe(200);
      expect((await points('b')).available).toBe(30);
      expect(await summary()).toMatchObject({ reconcileOk: true, halted: false });
      expect((await board()).find(x => x.displayName === '乙').balance).toBe(30);
    });
  });

  describe('扣回與停核', () => {
    const reverse = (id, n = 2, reason = '給錯了') => call(id, 'POST', `/ledger/${n}/reverse`, { reason });
    const joinEntry = async (m) => (await store.readCoop()).coop.ledger().find(e => e.memberId === m && e.reason === 'join').id;
    test('Mac 可以扣回；muse-1、代班、值班、核對人不行', async () => {
      await post(); await feedback();
      const n = (await store.readCoop()).coop.ledger().find(e => e.type === 'feedback').id;
      for (const id of [M1, DEPUTY, SUP, AUDITOR]) expect((await reverse(id, n)).status).toBe(403);
      const r = await reverse(MAC, n);
      expect([r.status, r.body.entry.delta]).toEqual([200, -3]);
      expect((await points('b')).available).toBe(30);
      expect((await reverse(CONSOLE, n)).status).toBe(409); // 同一筆不能扣兩次
    });
    test('點數不夠扣就停核：看得到卡在哪一筆，取消那筆再恢復，之後照常核可', async () => {
      await post({ memberId: 'b', workId: 'wb' }); // 乙剩 20
      const n = await joinEntry('b');
      refused(await reverse(MAC, n), 409, 'insufficient_balance_halted');
      let s = await summary();
      expect(s.halted).toBe(true);
      expect(s.unresolvedList).toEqual([{ entryId: n, memberId: 'b', displayName: '乙', needed: 30, available: 20, reason: '給錯了' }]);
      refused(await post(), 409, 'reconcile_halt');
      refused(await call(MAC, 'POST', '/approvals/resume', { reason: '查過了' }), 409, 'unresolved_reversal');
      refused(await call(MAC, 'POST', `/ledger/${n}/cancel-reverse`, {}), 400, 'reason_required');
      refused(await call(MAC, 'POST', '/ledger/999/cancel-reverse', { reason: 'x' }), 404, 'unresolved_reversal_not_found');
      expect((await call(MAC, 'POST', `/ledger/${n}/cancel-reverse`, { reason: '點數不夠，不扣了' })).status).toBe(200);
      s = await summary();
      expect(s).toMatchObject({ halted: true, unresolvedList: [] });
      expect(s.needsAttention).toBeGreaterThan(0); // 還差一步恢復，不可以寫成今天沒事
      expect((await call(H, 'POST', '/approvals/resume', { reason: '查過了' })).status).toBe(200);
      s = await summary();
      expect(s).toMatchObject({ halted: false, unresolvedList: [], reconcileOk: true });
      expect((await post()).status).toBe(200);
    });
    test('點數夠了再扣成功，恢復後總表不再寫停核', async () => {
      await post({ memberId: 'b', workId: 'wb' });
      const n = await joinEntry('b');
      await reverse(MAC, n);
      await store.runMonthly(new Date('2027-01-05T00:00:00Z')); // 乙 50 點
      expect((await reverse(MAC, n)).status).toBe(200);
      expect((await call(MAC, 'POST', '/approvals/resume', { reason: '扣回完成' })).status).toBe(200);
      expect(await summary()).toMatchObject({ halted: false, unresolvedReversals: 0, reconcileOk: true });
    });
    test('解除停核只有 Hank 和 Mac；其他人 403', async () => {
      for (const id of [M1, DEPUTY, SUP, AUDITOR, null]) {
        expect((await call(id, 'POST', '/approvals/resume', { reason: 'x' })).status).toBe(403);
        expect((await call(id, 'POST', '/ledger/1/cancel-reverse', { reason: 'x' })).status).toBe(403);
      }
    });
  });

  describe('代班、核對人', () => {
    const staff = (body, id = SUP) => call(id, 'POST', '/staff', { reason: 'muse-1 額度用完', ...body });
    test('值班指定一位代班；代班能核可和給點，紀錄寫的是代班自己', async () => {
      expect((await staff({ deputy: 'muse-7' })).body.staff).toMatchObject({ deputy: 'muse-7', auditor: 'muse-5' });
      expect((await post({}, DEPUTY)).body.status).toBe('approved');
      expect((await feedback({}, DEPUTY)).status).toBe(200);
      const rows = (await call(DEPUTY, 'GET', '/ledger')).body.ledger;
      expect(rows.find(r => r.type === 'feedback').reviewer).toBe('muse-7');
      expect((await call(H, 'GET', '/submissions')).body.submissions[0].approvedBy).toBe('muse-7');
      // 排給 muse-1 的待審，代班也接得到
      await post({ workId: 'w2', approved: false });
      expect((await call(DEPUTY, 'POST', '/submissions/w2/approve', { reason: '看過' })).body.approvedBy).toBe('muse-7');
      await call(M1, 'POST', '/backfill', { kind: 'feedback', memberId: 'c', workId: 'w1', commentId: 'c9', text: '很好看', ...at('20', '10:00') });
      expect((await call(DEPUTY, 'GET', '/pending')).body.pending).toHaveLength(1);
      expect((await call(DEPUTY, 'POST', '/feedback/c9/approve', { reason: '四件都符合', sourceUrl: 'https://example.invalid/c9', platform: 'ig', account: 'cc',
        commentText: '很好看', method: 'link', workUrl: 'https://example.invalid/work/w1', seenAccount: 'cc', seenText: '很好看' })).status).toBe(200);
    });
    test('只有值班和 Hank 能指定；不能指定自己、muse-1、核對人；一次一位，可以收回', async () => {
      for (const id of [M1, MAC, DEPUTY, AUDITOR]) expect((await staff({ deputy: 'muse-7' }, id)).status).toBe(403);
      for (const deputy of ['muse-11', 'muse-1', 'muse-5', 'hank', 'muse-7,muse-8', ['muse-7']]) refused(await staff({ deputy }), 400, 'staff_invalid');
      refused(await staff({ deputy: 'muse-7', reason: '' }), 400, 'reason_required');
      refused(await staff({}), 400, 'staff_invalid');
      await staff({ deputy: 'muse-7' });
      expect((await staff({ deputy: 'muse-8' }, H)).body.staff.deputy).toBe('muse-8');
      expect((await staff({ deputy: null })).body.staff.deputy).toBe(null);
      expect((await staff({ auditor: 'muse-9' })).body.staff).toMatchObject({ deputy: null, auditor: 'muse-9' });
      expect((await summary()).staff).toMatchObject({ reviewer: 'muse-1', deputy: null, auditor: 'muse-9' });
    });
    test('內部檢討的進度：執行、代班、現在的值班和 Hank 能寫；Mac 和核對人只能看', async () => {
      const newSup = identityOfActor('muse-20', { holder: 'muse-20' }); // 換過班的值班
      for (const [id, status] of [[M1, 200], [DEPUTY, 200], [SUP, 200], [newSup, 200], [H, 200], [MAC, 403], [AUDITOR, 403]]) {
        expect([id.id, (await call(id, 'POST', '/internal-review', { category: 'join', text: `${id.id} 寫的進度` })).status]).toEqual([id.id, status]);
      }
      const first = (await call(AUDITOR, 'GET', '/internal-review')).body.internalReview[0];
      expect(first).toMatchObject({ text: 'hank 寫的進度', updatedBy: 'hank' });
    });
    test('核對人什麼都看得到，什麼都改不了', async () => {
      await post(); await feedback();
      for (const p of ['/summary', '/roster', '/ledger', '/submissions', '/pending', '/accounts', '/feedback-checks', '/members/a', '/staff']) {
        expect([p, (await call(AUDITOR, 'GET', p)).status]).toEqual([p, 200]);
      }
      const ledger = (await call(AUDITOR, 'GET', '/ledger')).body.ledger;
      expect(ledger.length).toBe((await store.readCoop()).coop.ledger().length); // 不是只有自己的
      for (const [p, body] of [['/feedback', {}], ['/backfill', { kind: 'join' }], ['/submissions/w1/approve', {}], ['/submissions/w1/reject', {}], ['/ledger/1/reverse', {}],
        ['/members/rename', {}], ['/members/leave', {}], ['/accounts/rename', {}], ['/accounts/status', {}], ['/approvals/resume', {}], ['/staff', {}], ['/diff-reports', {}]]) {
        expect([p, (await call(AUDITOR, 'POST', p, body)).status]).toEqual([p, 403]);
      }
    });
    test('網頁進來的身分照設定：現在的值班看總表，換班後舊的值班、收回後的代班都進不來', async () => {
      let holder = 'muse-20';
      const router = express.Router();
      mount(router, { getPool: () => pool, secret: 'x', isAdmin: async () => false, sessionIdentity: (req) => req.get('x-actor') || null,
        getHolder: async () => holder, env: 'test', scheduler: false, log: { error() {} } });
      const app = express().use('/hub', router);
      const status = async (actor, p = 'roster') => (await request(app).get(`/hub/coop-admin/${p}`).set('x-actor', actor)).status;
      expect(await status('muse-20')).toBe(200);
      expect(await status('muse-11')).toBe(401);
      expect(await status('muse-5')).toBe(200);
      expect(await status('muse-7', 'submissions')).toBe(401);
      expect((await request(app).post('/hub/coop-admin/staff').set('x-actor', 'muse-20').send({ deputy: 'muse-20', reason: 'x' })).status).toBe(400);
      expect((await request(app).post('/hub/coop-admin/staff').set('x-actor', 'muse-20').send({ deputy: 'muse-7', reason: '代班' })).status).toBe(200);
      expect(await status('muse-7', 'submissions')).toBe(200);
      holder = 'muse-7'; // 代班的人去當值班：只監督，不能自己給點自己監督
      expect((await request(app).get('/hub/coop-admin/summary').set('x-actor', 'muse-7')).body.role).toBe('supervisor');
      expect(await status('muse-20')).toBe(401);
      expect(await status('dot')).toBe(401);
    });
  });

  describe('沒收的投稿', () => {
    test('點數不夠回 409 說差多少，編號沒被佔，補足後同一個編號換時間照樣收', async () => {
      for (const n of [1, 2, 3]) expect((await post({ workId: `x${n}`, ...at(`2${n}`) })).status).toBe(200); // 甲剩 0
      const r = await post({ workId: 'w9', ...at('24') });
      refused(r, 409, 'insufficient_points');
      expect(r.body.message).toContain('他現在有 0 點');
      expect((await store.readCoop()).world.assignments.backfillProvenance['submission:w9']).toBeUndefined();
      await store.runMonthly(new Date('2027-01-05T00:00:00Z'));
      expect((await post({ workId: 'w9', ...at('21') })).body.status).toBe('approved');
    });
    test('每位社員一天最多 2 篇，台北時間 0 點換日；第三篇說明天再投，編號沒被佔', async () => {
      expect((await post({ workId: 'd1', ...at('25', '00:00') })).status).toBe(200);
      expect((await post({ workId: 'd2', approved: false, ...at('25', '23:59') })).status).toBe(200); // 還在等看過的也算一篇
      const ledger = (await store.readCoop()).coop.ledger().length;
      const r = await post({ workId: 'd3', ...at('25', '12:00') });
      refused(r, 409, 'daily_submission_limit');
      expect(r.body.message).toBe('今天已經投 2 篇了，明天再投。');
      expect((await store.readCoop()).coop.ledger()).toHaveLength(ledger);
      expect((await post({ workId: 'd1', ...at('25', '00:00') })).body.duplicate).toBe(true); // 原樣重送不算新的一篇
      expect((await post({ memberId: 'b', workId: 'e1', ...at('25', '12:00') })).status).toBe(200); // 別人不受影響
      expect((await post({ workId: 'd3', ...at('26', '00:00') })).status).toBe(200); // 隔天同一個編號照樣收
    });
    test('被退回、扣點又還回去的不佔當天的篇數；主辦人投稿不受限', async () => {
      await post({ workId: 'd1', approved: false, ...at('25') });
      await call(M1, 'POST', '/submissions/d1/reject', { reason: '連結打不開' });
      expect((await post({ workId: 'd2', ...at('25') })).status).toBe(200);
      expect((await post({ workId: 'd3', ...at('25') })).status).toBe(200);
      refused(await post({ workId: 'd4', ...at('25') }), 409, 'daily_submission_limit');
      const spend = (await store.readCoop()).coop.ledger().find(e => e.type === 'spend' && e.workId === 'd3').id;
      expect((await call(MAC, 'POST', `/ledger/${spend}/reverse`, { reason: '這篇記錯了' })).status).toBe(200);
      expect((await post({ workId: 'd4', ...at('25') })).status).toBe(200);
      for (const n of [1, 2, 3]) {
        expect((await call(M1, 'POST', '/backfill', { kind: 'host_submission', workId: `h${n}`, reason: '主辦人的貼文', ...at('25') })).status).toBe(200);
      }
    });
    test('還沒入會回 409，入會後同一個編號照樣收', async () => {
      refused(await post({ memberId: 'z', workId: 'wz' }), 409, 'not_active_member');
      await join('z', '小子');
      expect((await post({ memberId: 'z', workId: 'wz' })).body.status).toBe('approved');
    });
    test('退回過的編號再送，講得出要換編號', async () => {
      await post({ workId: 'w3', approved: false });
      await call(M1, 'POST', '/submissions/w3/reject', { reason: '連結打不開' });
      refused(await post({ workId: 'w3', ...at('21') }), 409, 'submission_closed');
    });
  });

  test('入會名稱跟改名用同一套檢查：同名、網址、太長、只有空白都擋；原樣重送照舊', async () => {
    for (const [displayName, status, code] of [['甲', 409, 'display_name_taken'], [' 甲 ', 409, 'display_name_taken'], ['看我 example.com', 400, 'display_name_has_url'],
      ['字'.repeat(61), 400, 'display_name_too_long'], [' \u200B ', 400, 'display_name_required']]) {
      refused(await join('n', displayName), status, code);
    }
    expect((await store.readCoop()).world.memberMeta.n).toBeUndefined();
    expect((await join('n', '  小  新 ')).status).toBe(200);
    expect((await store.readCoop()).world.memberMeta.n.displayName).toBe('小 新');
    expect((await join('n', '  小  新 ')).body.duplicate).toBe(true);
    // 已經有名稱的人重送時沒填名稱、填錯格式：照原本的名稱，不出錯
    for (const displayName of [undefined, '', null, 5]) expect([displayName, (await join('n', displayName)).status]).toEqual([displayName, 200]);
  });

  describe('同一個連結再投', () => {
    const link = 'https://www.threads.com/@someone/post/AbC123?xmt=AQ&utm_source=x';
    test('7 天內先提醒、不記帳；確認要記才記；滿 7 天不提醒', async () => {
      expect((await post({ workUrl: link })).status).toBe(200);
      const before = (await store.readCoop()).coop.ledger().length;
      const r = await post({ workId: 'w2', workUrl: 'http://threads.net/@someone/post/AbC123/', ...at('26') });
      refused(r, 409, 'same_link_recent');
      expect(r.body.message).toContain('w1');
      expect((await store.readCoop()).coop.ledger()).toHaveLength(before);
      expect((await post({ workId: 'w2', workUrl: link, confirmSameLink: true, ...at('26') })).body.status).toBe('approved');
      svc = createCoopAdmin949({ store, now: () => Date.parse('2027-01-20T00:00:00+08:00') });
      expect((await post({ memberId: 'c', workId: 'w5', workUrl: link, ...at('26'), occurredAt: '2027-01-03T08:00:00+08:00' })).body.status).toBe('approved');
    });
    // 12/26 真的發生過：社員照我們的話投了社團裡的貼文，外面的人點不到可以留言的那一篇
    test('社團裡的貼文不能投稿、不記帳；個人臉書的公開貼文可以；分享短網址提醒先看', async () => {
      const before = (await store.readCoop()).coop.ledger().length;
      refused(await post({ workUrl: 'https://m.facebook.com/groups/1147946308037610/posts/1/?mibextid=z' }), 400, 'work_url_in_group');
      expect((await store.readCoop()).coop.ledger()).toHaveLength(before);
      const mine = await post({ workUrl: 'https://www.facebook.com/someone.fake/posts/pfbid02abc' });
      expect([mine.status, mine.body.status, mine.body.reminder]).toEqual([200, 'approved', undefined]);
      const short = await post({ workId: 'w2', workUrl: 'https://www.facebook.com/share/v/AbC123/', ...at('26') });
      expect([short.status, short.body.reminder]).toEqual([200, expect.stringContaining('先打開看')]);
    });
    test('同一個人在同一個連結的第二次投稿回饋，不再給點；別人可以', async () => {
      await post({ workUrl: link });
      await feedback({ workUrl: link });
      await post({ workId: 'w2', workUrl: link, confirmSameLink: true });
      refused(await feedback({ workId: 'w2', commentId: 'c2', workUrl: link }), 409, 'already_reviewed');
      expect((await feedback({ memberId: 'c', workId: 'w2', commentId: 'c3', workUrl: link })).status).toBe(200);
    });
    test('沒填連結照收，但會提醒；亂填的擋下', async () => {
      expect((await post({ workUrl: undefined })).body.reminder).toMatch(/作品連結/);
      expect((await post({ workId: 'w2', workUrl: link })).body.reminder).toBeUndefined();
      refused(await post({ workId: 'w4', workUrl: '@someone' }), 400, 'work_url_invalid');
    });
  });
});

test('作品連結比對：手機版、追蹤參數、短網址算同一篇；不同篇不會混在一起', () => {
  const same = (a, b) => expect(normalizeWorkUrl(a)).toBe(normalizeWorkUrl(b));
  same('https://youtu.be/dQw4?si=abc', 'https://www.youtube.com/watch?v=dQw4&feature=share');
  same('https://m.youtube.com/shorts/dQw4', 'https://youtube.com/watch?v=dQw4');
  same('https://m.facebook.com/story.php?story_fbid=11&id=22&mibextid=z', 'https://www.facebook.com/story.php?id=22&story_fbid=11');
  same('https://www.instagram.com/p/XyZ/?igsh=1#c', 'http://instagram.com/p/XyZ');
  expect(normalizeWorkUrl('https://www.instagram.com/p/XyZ')).not.toBe(normalizeWorkUrl('https://www.instagram.com/p/xyz'));
  expect(normalizeWorkUrl('https://www.facebook.com/story.php?story_fbid=11&id=22')).not.toBe(normalizeWorkUrl('https://www.facebook.com/story.php?story_fbid=12&id=22'));
  const own = (u) => isCoopGroupPost(normalizeWorkUrl(u));
  expect(['https://www.facebook.com/groups/1147946308037610', 'https://fb.com/groups/1147946308037610/permalink/9/'].map(own)).toEqual([true, true]);
  expect(['https://www.facebook.com/groups/11479463080376109/posts/1', 'https://www.facebook.com/someone/posts/1', 'abc'].map(own)).toEqual([false, false, false]);
  expect(['https://www.facebook.com/groups/9/posts/1', 'https://www.facebook.com/share/p/x/', 'https://www.facebook.com/someone/posts/1'].map((u) => needsLook(normalizeWorkUrl(u)))).toEqual([true, true, false]);
  for (const bad of ['', 'abc', 'javascript:alert(1)', 'ftp://a.b/c', null]) expect(normalizeWorkUrl(bad)).toBe(null);
});

describe('管理總表畫面', () => {
  const window = {};
  require('vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-coop-admin.js'), 'utf8'), { window });
  const { _render: render, _state: state } = window.HubCoopAdmin;
  const draw = (over) => {
    const el = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
    state.data = { role: 'hank', summary: { staff: { reviewer: 'muse-1', deputy: 'muse-7', supervisor: 'muse-11', auditor: 'muse-5' } }, members: [], ledger: [], ...over };
    render(el);
    return el.innerHTML;
  };
  test('停核時寫得出卡在哪一筆，Hank 和 Mac 有解除的按鈕，其他身分沒有', () => {
    const summary = { needsAttention: 1, halted: true, unresolvedReversals: 1, unresolvedList: [{ entryId: 7, memberId: 'b', displayName: '乙<i>', needed: 30, available: 20, reason: '給錯了' }] };
    const html = draw({ summary });
    expect(html).toContain('要扣 30 點，他只剩 20 點');
    expect(html).toContain('乙&lt;i&gt;');
    expect(html).toContain('data-unhalt="cancel" data-entry="7"');
    expect(draw({ summary: { ...summary, unresolvedReversals: 0, unresolvedList: [] } })).toContain('data-unhalt="resume"');
    expect(draw({ summary, role: 'mac_readonly' })).toContain('data-unhalt=');
    for (const role of ['supervisor', 'auditor']) expect(draw({ summary, role })).not.toContain('data-unhalt=');
  });
  test('看得出現在誰執行、代班、值班、核對；主辦人投稿、退出的人標得出來；代班看過寫代班', () => {
    const html = draw({ members: [{ memberId: 'b', displayName: '乙', memberCode: 'b', available: 1, reserved: 0, earned: 0, left: true, leftKind: 'left' }],
      submissions: [{ workId: 'h1', displayName: '主辦人', host: true, status: 'approved', approvedBy: 'muse-7', approvedAt: '2026-12-20T01:00:00Z', approveReason: 'x' }] });
    for (const text of ['執行 muse-1', '代班 muse-7', '值班 muse-11', '核對 muse-5', 'muse-7 看過', '主辦人投稿，不扣點', '已退出 1 人']) expect(html).toContain(text);
    expect(html).not.toContain('正常會員 1 人');
  });
  test('投稿和申訴的狀態寫白話，不露英文代碼；時間用台北時間', () => {
    const one = (status) => draw({ submissions: [{ workId: 'w1', displayName: '甲', status, approvedAt: '2026-12-20T17:05:00Z', approveReason: 'x', sourceUrl: 'https://example.invalid/1', occurredAt: '2026-12-21T00:30:00+08:00' }] });
    for (const [status, text] of [['queued', '等 muse-1 看過'], ['approved', '已刊出'], ['rejected', '已退回'], ['cancelled_left', '退出社團，已取消'], ['cancelled_reversal', '已取消，點數還他了'], ['something_new', '其他狀態']]) {
      expect(one(status)).toContain(`w1・${text}</div>`);
      expect(one(status)).not.toContain(status);
    }
    expect(one('approved')).toContain('看過 2026-12-21 01:05');
    expect(one('approved')).toContain('原始時間 2026-12-21 00:30');
    const appeals = draw({ appeals: [{ id: 3, memberId: 'b', kind: 'mutual', status: 'appeal_pending' }, { id: 4, memberId: 'c', kind: 'self', status: 'appeal_pending' }] });
    expect(appeals).toContain('兩個人固定互相回饋・等處理');
    expect(appeals).toContain('回饋自己的作品・等處理');
    expect(appeals).not.toMatch(/mutual|appeal_pending|self/);
  });
  const calm = { needsAttention: 0, halted: false, reconcileOk: true, reconcileDiff: 0, appeals: 0, pendingFeedback: 0, pendingOver24h: 0, unresolvedReversals: 0, unresolvedList: [], members: 3, queuedSubmissions: 1 };
  const red = (over) => (draw({ summary: { ...calm, ...over } }).match(/<span class="coop-alert">[^<]*/g) || []).map((x) => x.split('>')[1]);
  test('最上面那一塊：是 0 的不用紅字，都沒事就不寫「要你處理」；停著時講白話', () => {
    expect(red({})).toEqual([]);
    for (const over of [{}, { queuedSubmissions: 0 }]) {
      const html = draw({ summary: { ...calm, ...over } });
      expect(html).toContain('今天沒有要你處理的<');
      expect(html).not.toContain('今天要你處理');
    }
    expect(red({ appeals: 2 })).toEqual(['申訴 2 件']);
    expect(red({ pendingOver24h: 1 })).toEqual(['超過一天還沒審 1 則']);
    expect(red({ reconcileOk: false, reconcileDiff: 1 })).toEqual(['對帳差 1 筆']);
    expect(red({ halted: true, reconcileOk: false, unresolvedReversals: 1 })).toEqual(['給點和核可停著，還有 1 筆扣不下去']);
    expect(red({ halted: true, reconcileOk: false })).toEqual(['給點和核可停著，可以恢復了']);
    for (const over of [{ appeals: 2 }, { pendingOver24h: 1 }, { reconcileOk: false, reconcileDiff: 1 }, { halted: true, reconcileOk: false }]) {
      expect(draw({ summary: { ...calm, ...over } })).toContain('今天要你處理');
    }
    // 帳本對不起來時按恢復會被擋，不可以寫「可以恢復」
    const off = draw({ summary: { ...calm, halted: true, reconcileOk: false, reconcileDiff: 2 } });
    expect(off).toContain('給點和核可停著，對帳差 2 筆');
    expect(off).not.toContain('可以恢復');
    expect(draw({ summary: { ...calm, halted: true, reconcileOk: false, unresolvedReversals: 1 } })).not.toMatch(/沖銷|停核/);
  });
  test('要 Hank 處理的社員放黃框下面，等 muse-1 的另外一區，不混在一起', () => {
    const m = (id, over) => ({ memberId: id, displayName: `社員${id}`, memberCode: id, available: 30, reserved: 0, earned: 0, queued: 0, appeals: 0, left: false, needsAttention: true, ...over });
    const HEAD = '<h3>等 muse-1 處理（點卡看明細）</h3>';
    const members = [m('q1', { queued: 1, attentionReason: '投稿等 muse-1 看過' }), m('a1', { appeals: 1, queued: 1, attentionReason: '有申訴待處理' }), m('n1', { available: -3, attentionReason: '點數異常' })];
    const html = draw({ summary: { ...calm, appeals: 1 }, members });
    expect(html).not.toContain('需要處理（');
    const at = (text) => { expect(html.split(text)).toHaveLength(2); return html.indexOf(text); };
    expect(at('今天要你處理')).toBeLessThan(at('data-member="a1"'));
    for (const id of ['a1', 'n1']) expect(at(`data-member="${id}"`)).toBeLessThan(at(HEAD));
    expect(at(HEAD)).toBeLessThan(at('data-member="q1"'));
    expect(draw({ summary: calm, members: [members[1]] })).not.toContain(HEAD);
    expect(draw({ summary: calm, members: [members[0]] })).toContain('今天沒有要你處理的');
    // 下面有要他處理的卡，標題就不可以寫沒有
    for (const queuedSubmissions of [0, 1]) expect(draw({ summary: { ...calm, queuedSubmissions }, members: [members[2]] })).toContain('今天要你處理');
  });
  test('停核那張卡的紅字：被擋才出現；最後一筆處理掉就跟著消失，不會跟「可以恢復」同時出現', async () => {
    const item = { entryId: 7, memberId: 'b', displayName: '乙', needed: 30, available: 20, reason: 'x' };
    let list = [item], reply;
    const win = {}, buttons = {};
    const el = { set innerHTML(v) { this.html = v; }, get innerHTML() { return this.html; }, querySelector: () => null,
      querySelectorAll: (sel) => (sel !== '[data-unhalt]' ? [] : [...el.html.matchAll(/data-unhalt="(\w+)" data-entry="(\w*)"/g)].map(([, action, entry]) => ({
        getAttribute: (k) => (k === 'data-unhalt' ? action : entry), addEventListener: (_, fn) => { buttons[action] = fn; } }))) };
    const summary = () => ({ ...calm, halted: true, reconcileOk: false, unresolvedReversals: list.length, unresolvedList: list });
    const fetch = async (url, opts) => ((opts || {}).method === 'POST' ? { status: reply.status, json: async () => reply.body }
      : { status: 200, json: async () => (/summary/.test(url) ? { role: 'hank', summary: summary() } : {}) });
    require('vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-coop-admin.js'), 'utf8'),
      { window: win, fetch, document: { createElement: () => el }, location: {}, Intl, Date, Promise });
    win.HubCoopAdmin.mountView({ appendChild() {} });
    const settle = () => new Promise((r) => setTimeout(r, 5));
    const RED = 'coop-rename-msg';
    await settle();
    expect(el.html).toContain('取消這筆扣回');
    expect(el.html).not.toContain(RED);
    // 按取消被擋：紅字出現，那一筆還在
    reply = { status: 503, body: { message: '暫時存不進去' } };
    buttons.cancel(); await settle();
    expect(el.html).toContain('暫時存不進去');
    // 別人已經把最後一筆處理掉：重新讀過之後紅字消失
    reply = { status: 404, body: { error: 'unresolved_reversal_not_found', message: '找不到這一筆' } }; list = [];
    buttons.cancel(); await settle();
    expect(el.html).toContain('可以恢復');
    expect(el.html).not.toContain(RED);
    // 按恢復被擋，因為又多了一筆：卡片跟著列出那一筆，不再寫可以恢復
    reply = { status: 409, body: { error: 'unresolved_reversal', message: '還有扣不下去的那幾筆沒處理' } }; list = [item];
    buttons.resume(); await settle();
    expect(el.html).toContain('還有扣不下去的那幾筆沒處理');
    expect(el.html).toContain('取消這筆扣回');
    expect(el.html).not.toContain('可以恢復');
    // 取消最後一筆成功：紅字跟著消失
    reply = { status: 200, body: {} }; list = [];
    buttons.cancel(); await settle();
    expect(el.html).toContain('可以恢復');
    expect(el.html).not.toContain(RED);
    // 真的被擋（例如斷線）還是要講
    reply = { status: 503, body: { message: '暫時存不進去' } };
    buttons.resume(); await settle();
    expect(el.html).toContain('暫時存不進去');
  });
});
