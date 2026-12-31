'use strict';
// 看板卡 1374（Hank 定案 A）：放行先給 30 點、三題一週補、逾期凍結補齊恢復、
// 回饋貼連結不用截圖、看不到留言不給點。五案守門，任一改壞都要 FAIL。
const fs = require('fs');
const path = require('path');
const { createCoop } = require('../../muse-coop/points');
const accounts = require('../../muse-coop/accounts');

const T0 = '2026-12-30T07:00:00+08:00';
const DAY8 = '2027-01-07T07:00:01+08:00';

describe('看板卡 1374 新人流程', () => {
  test('1 放行當下先給 30 點，不等三題', () => {
    const c = createCoop();
    const r = c.addMember('new1', { at: T0 });
    expect(r.ok).toBe(true);
    expect(c.balance('new1').available).toBe(30);
    expect(c.questionsStatus('new1', T0)).toMatchObject({ pending: true, frozen: false });
    expect(Date.parse(c.questionsStatus('new1', T0).dueAt) - Date.parse(T0)).toBe(7 * 24 * 3600 * 1000);
  });

  test('2 三題未補、滿一週：點數凍結，不能投稿、回饋不給點，不踢人', () => {
    const c = createCoop();
    c.addMember('new1', { at: T0 });
    c.addMember('author', { at: T0, questionsPending: false });
    c.registerWork('w1', 'author');
    expect(c.questionsStatus('new1', DAY8).frozen).toBe(true);
    expect(c.submit({ memberId: 'new1', workId: 'mine', at: DAY8, recordedAt: DAY8 }).status).toBe('rejected_frozen');
    expect(c.submitFeedback({ memberId: 'new1', workId: 'w1', commentId: 'c1', text: '好看', at: DAY8 }).ok).toBe(true);
    expect(c.approveFeedback('c1', 'muse-1', '合格', { at: DAY8, recordedAt: DAY8 })).toEqual({ ok: false, reason: 'points_frozen' });
    expect(c.balance('new1').available).toBe(30); // 凍結不是扣掉
    expect(c.memberView('new1').left).toBe(false); // 不踢人
    expect(c.memberView('new1').questions.pending).toBe(true);
  });

  test('3 補齊三題：凍結自動恢復，可以投稿', () => {
    const c = createCoop();
    c.addMember('new1', { at: T0 });
    expect(c.isFrozen('new1', DAY8)).toBe(true);
    expect(c.completeQuestions('new1', { at: T0, reason: '補齊', reviewer: 'muse-1' }).ok).toBe(true);
    expect(c.isFrozen('new1', DAY8)).toBe(false);
    expect(c.submit({ memberId: 'new1', workId: 'mine', at: DAY8, recordedAt: DAY8 }).status).toBe('queued');
    expect(c.balance('new1')).toEqual({ available: 20, reserved: 10 });
  });

  test('4 回饋無截圖不被擋：貼連結、看得到留言就合格', () => {
    const r = accounts.parseEvidence({ platform: 'threads', account: 'yi', commentText: '好看',
      workUrl: 'https://example.invalid/work/w1', seenAccount: 'yi', seenText: '好看' });
    expect(r.error).toBeUndefined();
    expect(r.value.method).toBe('link');
    expect(r.value.screenshot).toBeNull();
  });

  test('5 看不到留言仍不給點：沒填看到的帳號/文字、或對不上都擋', () => {
    expect(accounts.parseEvidence({ platform: 'threads', account: 'yi', commentText: '好看',
      workUrl: 'https://example.invalid/work/w1' }).error).toBe('comment_not_seen');
    expect(accounts.parseEvidence({ platform: 'threads', account: 'yi', commentText: '好看',
      workUrl: 'https://example.invalid/work/w1', seenAccount: 'yi', seenText: '別的' }).error).toBe('text_mismatch');
    expect(accounts.parseEvidence({ platform: 'threads', account: 'yi', commentText: '好看',
      workUrl: 'https://example.invalid/work/w1', method: 'screenshot', seenAccount: 'yi', seenText: '好看' }).error).toBe('method_invalid');
    // 缺作品連結拒絕（Dot 必修4）
    expect(accounts.parseEvidence({ platform: 'threads', account: 'yi', commentText: '好看',
      seenAccount: 'yi', seenText: '好看' }).error).toBe('work_link_required');
  });

  test('6 規章與首頁舊文字整類清掉，新制逐項在', () => {
    const pub = path.join(__dirname, '..', '..', 'public', 'AiHankApps', 'coop-leaderboard');
    const rules = fs.readFileSync(path.join(pub, 'rules', 'index.html'), 'utf8');
    const board = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
    const spells = fs.readFileSync(path.join(pub, 'coop-spells.js'), 'utf8');
    for (const text of [rules, board, spells]) {
      for (const old of ['補齊才有點數', '補齊後才有', '附截圖', '附上截圖', '留言截圖', '只收截圖',
        '截圖看得到', '截圖拍', '改看你的截圖', '先補齊 3 個問題，再投稿', '補齊 3 個問題就給']) {
        expect(text).not.toContain(old);
      }
      expect(text).toContain('不用截圖');
    }
    for (const phrase of ['放行就先給', '一週內補完', '點數先凍結', '補了就恢復', '不踢人',
      '看不到就不給點', '投稿先預留', '一天最多', '按讚不算點數', '前 50 位加入的都是創始成員，永久免費']) {
      expect(rules).toContain(phrase);
    }
    // 「剛開始人還不多」不寫數字
    expect(board).toContain('剛開張，人還不多。');
    expect(board).not.toMatch(/人還不多[^<]*\d/);
  });

  test('7 凍結全入口守門：核准投稿保留原位、填早時間不能繞、歷史憑證才照記', () => {
    const c = createCoop();
    c.addMember('new1', { at: T0 });
    c.addMember('author', { at: T0, questionsPending: false });
    expect(c.submit({ memberId: 'new1', workId: 'mine', at: T0, recordedAt: T0 }).status).toBe('queued');
    // 凍結後核准：擋下、投稿留原位、預留不扣
    expect(c.approveSubmission('mine', { reviewer: 'muse-1', reason: '看過', at: DAY8, recordedAt: DAY8 }))
      .toMatchObject({ ok: false, reason: 'points_frozen', status: 'queued' });
    expect(c.balance('new1')).toEqual({ available: 20, reserved: 10 });
    // 補登填早 occurredAt、晚 recordedAt：回饋與投稿都擋
    c.registerWork('w1', 'author');
    c.submitFeedback({ memberId: 'new1', workId: 'w1', commentId: 'c1', text: '好看', at: T0 });
    expect(c.approveFeedback('c1', 'muse-1', '合格', { at: T0, recordedAt: DAY8 }).reason).toBe('points_frozen');
    expect(c.submit({ memberId: 'new1', workId: 'mine2', at: T0, recordedAt: DAY8 }).status).toBe('rejected_frozen');
    // 每月加點、扣回也擋
    expect(c.grantMonthly('new1', '2027-01', { recordedAt: DAY8 }).reason).toBe('points_frozen');
    const grant = c.ledger().find(e => e.type === 'grant' && e.memberId === 'new1');
    expect(() => c.reverse(grant.id, '扣回', 'commander', { recordedAt: DAY8 })).toThrow('points_frozen');
    // 真正歷史已核准照記：先登記可信回執綁會員/事件/核准時間/來源，記帳只帶 receiptId
    expect(c.registerApprovalReceipt({ receiptId: 'rcpt-c1', memberId: 'new1', kind: 'feedback',
      eventId: 'c1', approvedAt: T0, source: 'https://example.invalid/approved/c1', reviewer: 'muse-1' }).ok).toBe(true);
    expect(c.approveFeedback('c1', 'muse-1', '合格', { at: T0, recordedAt: DAY8,
      historicalApproval: { receiptId: 'rcpt-c1' } }).ok).toBe(true);
    expect(c.balance('new1').available).toBe(23);
    // 補齊後原投稿可再審核准
    expect(c.completeQuestions('new1', { at: T0, reason: '三題補齊', reviewer: 'muse-1' }).ok).toBe(true);
    expect(c.approveSubmission('mine', { reviewer: 'muse-1', reason: '看過', at: DAY8, recordedAt: DAY8 }).ok).toBe(true);
    expect(c.balance('new1')).toEqual({ available: 23, reserved: 0 });
  });

  test('8 補齊時間驗證：非法/未來日期不解除凍結，核對時間與理由留存', () => {
    const c = createCoop();
    c.addMember('new1', { at: T0 });
    expect(c.completeQuestions('new1', { at: 'not-a-date' })).toEqual({ ok: false, reason: 'invalid_completed_at' });
    expect(c.completeQuestions('new1', { at: '2999-01-01T00:00:00+08:00' }).ok).toBe(false);
    expect(c.isFrozen('new1', DAY8)).toBe(true);
    const r = c.completeQuestions('new1', { at: T0, reason: '親看三題', reviewer: 'muse-1' });
    expect(r.ok).toBe(true); expect(r.verifiedAt).toBeTruthy();
    const m = JSON.parse(c.serialize()).members.find(([id]) => id === 'new1')[1];
    expect(m.questionsCompletedReason).toBe('親看三題');
    expect(m.questionsCompletedBy).toBe('muse-1');
    expect(m.questionsCompletedVerifiedAt).toBe(r.verifiedAt);
  });

  test('9 14 語字典舊鍵清零、投稿詠唱有凍結分支', () => {
    const pub = path.join(__dirname, '..', '..', 'public', 'AiHankApps', 'coop-leaderboard');
    for (const f of fs.readdirSync(path.join(pub, 'i18n'))) {
      const text = fs.readFileSync(path.join(pub, 'i18n', f), 'utf8');
      expect(text).not.toContain('補齊 3 個問題的社員會列在');
    }
    const spells = fs.readFileSync(path.join(pub, 'coop-spells.js'), 'utf8');
    expect(spells).toContain('名字旁邊寫「點數凍結」就先不要投');
    expect(spells).toContain('名字旁邊寫「點數凍結」就先不要回饋');
  });

  test('10 Dot複審1：有名字漏填同意公開用代號，規章15語無矛盾句', () => {
    const pub = path.join(__dirname, '..', '..', 'public', 'AiHankApps', 'coop-leaderboard');
    const rules = fs.readFileSync(path.join(pub, 'rules', 'index.html'), 'utf8');
    expect(rules).not.toContain('不記點、不上總榜');
    expect(rules).toContain('沒填同意公開名稱、或不同意公開名稱的人，用代號顯示，一樣記點、上總榜');
    for (const f of fs.readdirSync(path.join(pub, 'i18n'))) {
      const text = fs.readFileSync(path.join(pub, 'i18n', f), 'utf8');
      expect(text).not.toContain('不記點、不上總榜');
      expect(text).toContain('沒填同意公開名稱、或不同意公開名稱的人，用代號顯示，一樣記點、上總榜');
    }
    const admin = fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-coop-admin949.js'), 'utf8');
    expect(admin).toContain('b.displayNameConsent === true');
    expect(admin).not.toContain('b.displayNameConsent !== false');
  });

  test('11 Dot複審2：假憑證/缺證/錯事件/入會前/重用全擋，真回執照記且持久保存', () => {
    const c = createCoop();
    c.addMember('new1', { at: T0 });
    c.addMember('author', { at: T0, questionsPending: false });
    c.submit({ memberId: 'new1', workId: 'mine', at: T0, recordedAt: T0 });
    c.registerWork('w1', 'author');
    c.submitFeedback({ memberId: 'new1', workId: 'w1', commentId: 'c1', text: '好看', at: T0 });
    const fake = { approvedAt: '2020-01-01T00:00:00+08:00', evidence: 'x' };
    // 任意日期＋任意字串（舊洞）投稿扣點、回饋加點都擋，帳本不動
    expect(c.approveSubmission('mine', { reviewer: 'muse-1', reason: 'r', at: DAY8, recordedAt: DAY8, historicalApproval: fake }).reason).toBe('points_frozen');
    expect(c.approveFeedback('c1', 'muse-1', 'r', { at: DAY8, recordedAt: DAY8, historicalApproval: fake }).reason).toBe('points_frozen');
    expect(c.balance('new1')).toEqual({ available: 20, reserved: 10 });
    // 缺證、錯事件、入會前、期限後、無來源/核對人：登記就擋
    expect(c.registerApprovalReceipt({ receiptId: 'r0', memberId: 'new1', kind: 'feedback', eventId: 'c1', approvedAt: T0 }).ok).toBe(false);
    expect(c.registerApprovalReceipt({ receiptId: 'r1', memberId: 'author', kind: 'feedback', eventId: 'c1', approvedAt: T0, source: 's', reviewer: 'muse-1' }).reason).toBe('receipt_event_mismatch');
    expect(c.registerApprovalReceipt({ receiptId: 'r2', memberId: 'new1', kind: 'feedback', eventId: 'c1', approvedAt: '2020-01-01T00:00:00+08:00', source: 's', reviewer: 'muse-1' }).reason).toBe('receipt_before_join');
    expect(c.registerApprovalReceipt({ receiptId: 'r3', memberId: 'new1', kind: 'feedback', eventId: 'c1', approvedAt: DAY8, source: 's', reviewer: 'muse-1' }).reason).toBe('receipt_after_deadline');
    // 真回執：回饋照記；同一回執重用在投稿上擋；登記重號擋
    expect(c.registerApprovalReceipt({ receiptId: 'rcpt-c1', memberId: 'new1', kind: 'feedback', eventId: 'c1', approvedAt: T0, source: 'https://example.invalid/a', reviewer: 'muse-1' }).ok).toBe(true);
    expect(c.registerApprovalReceipt({ receiptId: 'rcpt-c1', memberId: 'new1', kind: 'feedback', eventId: 'c1', approvedAt: T0, source: 's', reviewer: 'muse-1' }).reason).toBe('receipt_duplicate');
    // 錯事件使用（回饋回執拿去核准投稿）擋
    expect(c.approveSubmission('mine', { reviewer: 'muse-1', reason: 'r', at: DAY8, recordedAt: DAY8, historicalApproval: { receiptId: 'rcpt-c1' } }).reason).toBe('points_frozen');
    expect(c.approveFeedback('c1', 'muse-1', '合格', { at: T0, recordedAt: DAY8, historicalApproval: { receiptId: 'rcpt-c1' } }).ok).toBe(true);
    expect(c.balance('new1').available).toBe(23);
    // 用過作廢：序列化還原後重用仍擋，核對紀錄留存
    const c2 = createCoop(c.serialize());
    const used = c2.approvalReceipts().find(r => r.receiptId === 'rcpt-c1');
    expect(used.usedAt).toBeTruthy(); expect(used.usedFor).toBe('feedback:c1');
    expect(used.reviewer).toBe('muse-1'); expect(used.source).toContain('example.invalid');
    c2.registerWork('w2', 'author');
    c2.submitFeedback({ memberId: 'new1', workId: 'w2', commentId: 'c2', text: '好看', at: T0 });
    expect(c2.approveFeedback('c2', 'muse-1', 'r', { at: DAY8, recordedAt: DAY8, historicalApproval: { receiptId: 'rcpt-c1' } }).reason).toBe('points_frozen');
    // 投稿真回執照記扣點
    expect(c.registerApprovalReceipt({ receiptId: 'rcpt-mine', memberId: 'new1', kind: 'submission', eventId: 'mine', approvedAt: T0, source: 'https://example.invalid/b', reviewer: 'muse-1' }).ok).toBe(true);
    expect(c.approveSubmission('mine', { reviewer: 'muse-1', reason: '看過', at: T0, recordedAt: DAY8, historicalApproval: { receiptId: 'rcpt-mine' } }).ok).toBe(true);
    expect(c.balance('new1')).toEqual({ available: 23, reserved: 0 });
  });

  test('12 Dot複審3：補齊時間未來+2分鐘、入會前都拒絕', () => {
    const c = createCoop();
    c.addMember('new1', { at: T0 });
    const verifiedAt = new Date().toISOString();
    expect(c.completeQuestions('new1', { at: new Date(Date.now() + 2 * 60 * 1000).toISOString(), verifiedAt }).ok).toBe(false);
    expect(c.completeQuestions('new1', { at: '2020-01-01T00:00:00+08:00', verifiedAt }).ok).toBe(false);
    expect(c.isFrozen('new1', DAY8)).toBe(true);
    expect(c.completeQuestions('new1', { at: T0, verifiedAt, reason: '補齊', reviewer: 'muse-1' }).ok).toBe(true);
  });

  test('14 Dot剩項1：回執使用時再核對事件時間≤核准時間≤補題期限，四種都擋', () => {
    const c = createCoop();
    c.addMember('new1', { at: T0 });
    c.addMember('author', { at: T0, questionsPending: false });
    c.registerWork('w1', 'author');
    const rcpt = (receiptId, kind, eventId, approvedAt = T0) =>
      c.registerApprovalReceipt({ receiptId, memberId: 'new1', kind, eventId, approvedAt,
        source: 'https://example.invalid/a', reviewer: 'muse-1' });
    // 先登記還不存在的投稿、核准寫入會第 1 天，再補登第 8 天才產生的投稿：使用時擋，帳本不動
    expect(rcpt('rcpt-future-work', 'submission', 'future-work').ok).toBe(true);
    expect(c.submit({ memberId: 'new1', workId: 'future-work', at: DAY8, recordedAt: DAY8,
      historicalApproval: { receiptId: 'rcpt-future-work' } }).status).toBe('rejected_frozen');
    expect(c.balance('new1')).toEqual({ available: 30, reserved: 0 });
    // 投稿已存在但事件時間在核准之後：核准扣點擋、留原位
    expect(c.submit({ memberId: 'new1', workId: 'late-work', at: DAY8, recordedAt: T0 }).status).toBe('queued');
    expect(rcpt('rcpt-late-work', 'submission', 'late-work').ok).toBe(false); // 登記時已看得到事件時間就擋
    expect(c.approveSubmission('late-work', { reviewer: 'muse-1', reason: 'r', at: DAY8, recordedAt: DAY8,
      historicalApproval: { receiptId: 'rcpt-future-work' } }).reason).toBe('points_frozen');
    expect(c.balance('new1')).toEqual({ available: 20, reserved: 10 });
    // 回饋：還不存在的留言不能先登記回執；第 8 天的留言加點擋
    expect(rcpt('rcpt-future-c', 'feedback', 'c-future').ok).toBe(false);
    c.submitFeedback({ memberId: 'new1', workId: 'w1', commentId: 'c-future', text: '好看', at: DAY8 });
    expect(c.approveFeedback('c-future', 'muse-1', 'r', { at: DAY8, recordedAt: DAY8,
      historicalApproval: { receiptId: 'rcpt-future-c' } })).toEqual({ ok: false, reason: 'points_frozen' });
    expect(c.balance('new1')).toEqual({ available: 20, reserved: 10 });
    // 月加點：核准時間早於該月份開始，登記就擋、使用也擋
    expect(rcpt('rcpt-feb', 'monthly', '2027-02').ok).toBe(false);
    expect(c.grantMonthly('new1', '2027-02', { recordedAt: DAY8,
      historicalApproval: { receiptId: 'rcpt-feb' } }).reason).toBe('points_frozen');
    // 沖銷：被沖銷的流水事件時間在核准之後，擋、帳本不動
    const reserve = c.ledger().find(e => e.type === 'reserve' && e.workId === 'late-work');
    expect(rcpt('rcpt-rev', 'reversal', String(reserve.id)).ok).toBe(false); // 事件已存在，登記就擋
    const ledgerLen = c.ledger().length;
    expect(() => c.reverse(reserve.id, '沖銷', 'commander', { recordedAt: DAY8,
      historicalApproval: { receiptId: 'rcpt-rev' } })).toThrow('points_frozen');
    expect(c.ledger()).toHaveLength(ledgerLen);
  });

  test('14b 回執核准晚於期限（期限後來縮短）使用時擋', () => {
    const c = createCoop();
    c.addMember('new1', { at: T0 });
    c.addMember('author', { at: T0, questionsPending: false });
    c.registerWork('w1', 'author');
    c.submitFeedback({ memberId: 'new1', workId: 'w1', commentId: 'c1', text: '好看', at: T0 });
    // 核准 2027-01-05 在原期限（01-06）之前，登記通過；期限縮短到 01-03 後使用要擋
    expect(c.registerApprovalReceipt({ receiptId: 'rcpt-c1', memberId: 'new1', kind: 'feedback',
      eventId: 'c1', approvedAt: '2027-01-05T07:00:00+08:00', source: 's', reviewer: 'muse-1' }).ok).toBe(true);
    const grant = c.ledger().find(e => e.type === 'grant' && e.memberId === 'new1');
    expect(c.registerApprovalReceipt({ receiptId: 'rcpt-rev', memberId: 'new1', kind: 'reversal',
      eventId: String(grant.id), approvedAt: '2027-01-05T07:00:00+08:00', source: 's', reviewer: 'muse-1' }).ok)
      .toBe(true);
    expect(c.registerApprovalReceipt({ receiptId: 'rcpt-jan', memberId: 'new1', kind: 'monthly',
      eventId: '2027-01', approvedAt: '2027-01-05T07:00:00+08:00', source: 's', reviewer: 'muse-1' }).ok)
      .toBe(true);
    expect(c.setQuestionsDeadline('new1', '2027-01-03T07:00:00+08:00',
      { reason: '更正期限', reviewer: 'muse-1' }).ok).toBe(true);
    expect(c.approveFeedback('c1', 'muse-1', 'r', { at: DAY8, recordedAt: DAY8,
      historicalApproval: { receiptId: 'rcpt-c1' } }).reason).toBe('points_frozen');
    expect(c.balance('new1').available).toBe(30);
    // 回執沒被用掉（擋下不作廢）
    expect(c.approvalReceipts().find(r => r.receiptId === 'rcpt-c1').usedAt).toBeNull();
    // 沖銷同樣：核准晚於縮短後期限，使用時擋、帳本不動
    const ledgerLen = c.ledger().length;
    expect(() => c.reverse(grant.id, '沖銷', 'commander', { recordedAt: DAY8,
      historicalApproval: { receiptId: 'rcpt-rev' } })).toThrow('points_frozen');
    expect(c.ledger()).toHaveLength(ledgerLen);
    // 月加點同樣：核准晚於縮短後期限，使用時擋
    expect(c.grantMonthly('new1', '2027-01', { recordedAt: DAY8,
      historicalApproval: { receiptId: 'rcpt-jan' } }).reason).toBe('points_frozen');
    expect(c.balance('new1').available).toBe(30);
  });

  test('15 Dot剩項2：日期嚴格驗證，日曆上沒有的日子一律拒絕', () => {
    const c = createCoop();
    c.addMember('new1', { at: '2026-11-01T07:00:00+08:00' });
    // 2026-11-31 會被 Date.parse 進位成 12/1，不得解除凍結
    for (const bad of ['2026-11-31T07:00:00+08:00', '2026-11-31', '2027-02-29T07:00:00+08:00',
      '2026-04-31T07:00:00+08:00', '2026-12-30T25:00:00+08:00', '2026-12-30T07:60:00+08:00',
      '2026-13-01T07:00:00+08:00', '2026-00-10T07:00:00+08:00']) {
      expect(c.completeQuestions('new1', { at: bad, verifiedAt: '2027-03-01T07:00:00+08:00' }))
        .toEqual({ ok: false, reason: 'invalid_completed_at' });
    }
    expect(c.questionsStatus('new1').pending).toBe(true);
    // 登記回執、設定期限同樣嚴格
    const c2 = createCoop();
    c2.addMember('new2', { at: '2026-11-25T07:00:00+08:00' });
    expect(c2.registerApprovalReceipt({ receiptId: 'r-bad', memberId: 'new2', kind: 'monthly',
      eventId: '2026-11', approvedAt: '2026-11-31T07:00:00+08:00', source: 's', reviewer: 'muse-1' }))
      .toEqual({ ok: false, reason: 'receipt_approved_at_invalid' });
    const dueBefore = c2.questionsStatus('new2').dueAt;
    expect(c2.setQuestionsDeadline('new2', '2027-02-29T07:00:00+08:00',
      { reason: 'r', reviewer: 'muse-1' })).toEqual({ ok: false, reason: 'invalid_due_at' });
    expect(c2.questionsStatus('new2').dueAt).toBe(dueBefore);
    // 合法日期照常（閏年 2/29、月底 1/31）
    expect(c.completeQuestions('new1', { at: '2026-11-30T07:00:00+08:00',
      verifiedAt: '2026-12-01T07:00:00+08:00', reason: '補齊', reviewer: 'muse-1' }).ok).toBe(true);
    expect(c2.setQuestionsDeadline('new2', '2028-02-29T07:00:00+08:00',
      { reason: 'r', reviewer: 'muse-1' }).ok).toBe(true);
  });
});

describe('看板卡 1374 新人實際 API 流程（假資料庫）', () => {
  const { createStore } = require('../../muse-coop/store');
  const { createCoopAdmin949, identityOfActor } = require('../../aihankapps-coop-admin949');
  const M1 = identityOfActor('muse-1');
  function fakePool() {
    const db = { state: null, version: 0, entries: [], audit: [], meta: null };
    const q = async (sql, params = []) => {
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
    return { db, query: q, connect: async () => ({ query: q, release() {} }), end: async () => {} };
  }
  test('漏填當未補齊、沒名稱用代號、凍結擋核准、補齊恢復、回饋連結負控帳本不動', async () => {
    let nowMs = Date.parse(T0);
    const pool = fakePool();
    const store = await createStore({ pool, env: 'test', policy: { accumulate: true, stackJoinMonth: false } });
    const svc = createCoopAdmin949({ store, now: () => nowMs });
    const call = (method, path, body) => svc.handle({ identity: M1, method, path, body });
    const src = { sourceUrl: 'https://example.invalid/note', occurredAt: T0 };
    // 作者（歷史已補齊明寫 false）投稿 w1
    expect((await call('POST', '/backfill', { kind: 'join', memberId: 'author', displayName: '作者',
      questionsPending: false, ...src })).status).toBe(200);
    expect((await call('POST', '/backfill', { kind: 'submission', memberId: 'author', workId: 'w1',
      approved: true, reason: '看過', workUrl: 'https://example.invalid/work/w1', ...src })).body.status).toBe('approved');
    // 新人：漏填 questionsPending、沒填名稱 → 先給 30、代號顯示、未補齊
    const join = await call('POST', '/backfill', { kind: 'join', memberId: 'new1', ...src });
    expect(join.status).toBe(200);
    expect(join.body.displayName).toBe('社員 02');
    expect(join.body.questions).toMatchObject({ pending: true, frozen: false });
    // 明寫不同意公開名稱 → 代號；明寫不同意規章/未滿18 → 擋
    const join2 = await call('POST', '/backfill', { kind: 'join', memberId: 'new2', displayName: '真名',
      displayNameConsent: false, ...src });
    expect(join2.body.displayName).toBe('社員 03');
    // 有名字但漏填同意公開：用代號，不推定同意；明寫同意才公開名字
    const joinNoConsent = await call('POST', '/backfill', { kind: 'join', memberId: 'new4', displayName: '某創作者', ...src });
    expect(joinNoConsent.body.displayName).not.toBe('某創作者');
    expect(joinNoConsent.body.displayName).toMatch(/^社員 /);
    const joinConsent = await call('POST', '/backfill', { kind: 'join', memberId: 'new5', displayName: '同意公開者',
      displayNameConsent: true, ...src });
    expect(joinConsent.body.displayName).toBe('同意公開者');
    expect((await call('POST', '/backfill', { kind: 'join', memberId: 'new3', rulesAgreed: false, ...src })).body.error)
      .toBe('rules_not_agreed');
    expect((await call('POST', '/backfill', { kind: 'join', memberId: 'new3', ageConfirmed: false, ...src })).body.error)
      .toBe('age_not_confirmed');
    // 新人投稿預留，8 天後凍結：核准擋下留原位
    expect((await call('POST', '/backfill', { kind: 'submission', memberId: 'new1', workId: 'mine',
      workUrl: 'https://example.invalid/work/mine', ...src })).body.status).toBe('queued');
    nowMs = Date.parse(DAY8);
    const approve = await call('POST', '/submissions/mine/approve', { reason: '看過' });
    expect([approve.status, approve.body.error]).toEqual([409, 'points_frozen']);
    // 回饋負控：缺連結、錯連結、看不到留言，帳本不動
    const fb = { memberId: 'new1', workId: 'w1', commentId: 'c1', reason: '合格',
      sourceUrl: 'https://example.invalid/report', occurredAt: DAY8, platform: 'threads',
      account: 'acc-new1', commentText: '好看', seenAccount: 'acc-new1', seenText: '好看' };
    const before = (await store.readCoop()).coop.balance('new1');
    expect((await call('POST', '/feedback', fb)).body.error).toBe('work_link_required');
    expect((await call('POST', '/feedback', { ...fb, workUrl: 'https://example.invalid/work/other' })).body.error)
      .toBe('work_link_mismatch');
    expect((await call('POST', '/feedback', { ...fb, workUrl: 'https://example.invalid/work/w1',
      seenAccount: undefined, seenText: undefined })).body.error).toBe('comment_not_seen');
    expect((await store.readCoop()).coop.balance('new1')).toEqual(before);
    // 補齊非法時間擋；合法補齊恢復，原投稿核准、回饋給點
    expect((await call('POST', '/members/new1/questions-complete', { reason: '補齊', at: 'not-a-date' })).body.error)
      .toBe('invalid_completed_at');
    expect((await call('POST', '/members/new1/questions-complete', { reason: '親看三題補齊' })).status).toBe(200);
    expect((await call('POST', '/submissions/mine/approve', { reason: '看過' })).status).toBe(200);
    expect((await call('POST', '/feedback', { ...fb, workUrl: 'https://example.invalid/work/w1' })).status).toBe(200);
    expect((await store.readCoop()).coop.balance('new1')).toEqual({ available: 23, reserved: 0 });
  });

  test('13 回執登記只准核對者/管理身分，一般呼叫端不能自登記', async () => {
    const pool = fakePool();
    const store = await createStore({ pool, env: 'test', policy: { accumulate: true, stackJoinMonth: false } });
    const svc = createCoopAdmin949({ store, now: () => Date.parse(T0) });
    const src = { sourceUrl: 'https://example.invalid/note', occurredAt: T0 };
    expect((await svc.handle({ identity: M1, method: 'POST', path: '/backfill',
      body: { kind: 'join', memberId: 'new1', ...src } })).status).toBe(200);
    const receipt = (id) => ({ receiptId: id, memberId: 'new1', kind: 'monthly', eventId: '2026-12',
      approvedAt: T0, source: 'https://example.invalid/a', reason: '歷史核准補登' });
    // 無身分、一般 muse、唯讀、稽核：全擋，且不得留下回執
    for (const actor of [null, 'muse-35', 'commander', 'muse-5']) {
      const r = await svc.handle({ identity: actor ? identityOfActor(actor) : null,
        method: 'POST', path: '/approval-receipts', body: receipt('rcpt-x') });
      expect(r.status).toBe(403);
    }
    expect((await store.readCoop()).coop.approvalReceipts()).toEqual([]);
    // 核對者、值班（管理）、Hank 可登記
    for (const [actor, id] of [['muse-1', 'rcpt-1'], ['muse-11', 'rcpt-2'], ['hank', 'rcpt-3']]) {
      const r = await svc.handle({ identity: identityOfActor(actor),
        method: 'POST', path: '/approval-receipts', body: receipt(id) });
      expect(r.status).toBe(200);
    }
    expect((await store.readCoop()).coop.approvalReceipts()).toHaveLength(3);
  });

  test('16 API 日期嚴格驗證：occurredAt 2026-11-31 不進位、拒絕', async () => {
    const pool = fakePool();
    const store = await createStore({ pool, env: 'test', policy: { accumulate: true, stackJoinMonth: false } });
    const svc = createCoopAdmin949({ store, now: () => Date.parse('2026-12-10T07:00:00+08:00') });
    const bad = await svc.handle({ identity: M1, method: 'POST', path: '/backfill',
      body: { kind: 'join', memberId: 'new1', sourceUrl: 'https://example.invalid/note',
        occurredAt: '2026-11-31T07:00:00+08:00' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('occurred_at_untrusted_format');
    expect((await store.readCoop()).coop.memberView('new1')).toBeNull();
    const good = await svc.handle({ identity: M1, method: 'POST', path: '/backfill',
      body: { kind: 'join', memberId: 'new1', sourceUrl: 'https://example.invalid/note',
        occurredAt: '2026-11-30T07:00:00+08:00' } });
    expect(good.status).toBe(200);
  });
});
