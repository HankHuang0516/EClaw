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
    expect(c.submit({ memberId: 'new1', workId: 'mine', at: DAY8 }).status).toBe('rejected_frozen');
    expect(c.submitFeedback({ memberId: 'new1', workId: 'w1', commentId: 'c1', text: '好看', at: DAY8 }).ok).toBe(true);
    expect(c.approveFeedback('c1', 'muse-1', '合格', { at: DAY8 })).toEqual({ ok: false, reason: 'points_frozen' });
    expect(c.balance('new1').available).toBe(30); // 凍結不是扣掉
    expect(c.memberView('new1').left).toBe(false); // 不踢人
    expect(c.memberView('new1').questions.pending).toBe(true);
  });

  test('3 補齊三題：凍結自動恢復，可以投稿', () => {
    const c = createCoop();
    c.addMember('new1', { at: T0 });
    expect(c.isFrozen('new1', DAY8)).toBe(true);
    expect(c.completeQuestions('new1', { at: DAY8 }).ok).toBe(true);
    expect(c.isFrozen('new1', DAY8)).toBe(false);
    expect(c.submit({ memberId: 'new1', workId: 'mine', at: DAY8 }).status).toBe('queued');
    expect(c.balance('new1')).toEqual({ available: 20, reserved: 10 });
  });

  test('4 回饋無截圖不被擋：貼連結、看得到留言就合格', () => {
    const r = accounts.parseEvidence({ platform: 'threads', account: 'yi', commentText: '好看',
      seenAccount: 'yi', seenText: '好看' });
    expect(r.error).toBeUndefined();
    expect(r.value.method).toBe('link');
    expect(r.value.screenshot).toBeNull();
  });

  test('5 看不到留言仍不給點：沒填看到的帳號/文字、或對不上都擋', () => {
    expect(accounts.parseEvidence({ platform: 'threads', account: 'yi', commentText: '好看' }).error)
      .toBe('comment_not_seen');
    expect(accounts.parseEvidence({ platform: 'threads', account: 'yi', commentText: '好看',
      seenAccount: 'yi', seenText: '別的' }).error).toBe('text_mismatch');
    expect(accounts.parseEvidence({ platform: 'threads', account: 'yi', commentText: '好看',
      method: 'screenshot', seenAccount: 'yi', seenText: '好看' }).error).toBe('method_invalid');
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
      '看不到就不算', '投稿先預留', '一天最多', '按讚不算點數', '前 50 位加入的都是創始成員，永久免費']) {
      expect(rules).toContain(phrase);
    }
    // 「剛開始人還不多」不寫數字
    expect(board).toContain('剛開張，人還不多。');
    expect(board).not.toMatch(/人還不多[^<]*\d/);
  });
});
