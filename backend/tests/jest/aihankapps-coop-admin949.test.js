'use strict';
// 看板 #949 Hank 管理總表正式畫面後端（假資料）：三身分越權、帳本對帳、總榜一致。
const { createCoop } = require('../../muse-coop/points');
const { createCoopAdmin949, leaderboardRows, roleOfActor } = require('../../aihankapps-coop-admin949');

const HANK = { id: 'hank', role: 'hank' };
const SUP = { id: 'muse-11', role: 'supervisor' };
const MAC = { id: 'commander', role: 'mac_readonly' };
const REV = { id: 'muse-1', role: 'reviewer' };

function fixture() {
  const coop = createCoop();
  const meta = {};
  for (const [id, name] of [['m1', '阿珍'], ['m2', '小宇'], ['m3', '美玲'], ['m4', '大同']]) {
    coop.addMember(id); meta[id] = { displayName: name, memberCode: 'M-00' + id.slice(1) };
  }
  coop.registerWork('w1', 'm1');
  coop.submitFeedback({ memberId: 'm2', workId: 'w1', commentId: 'c1', text: '開頭的照片很清楚，建議把價格放在第一段。' });
  coop.approveFeedback('c1', 'muse-1'); // m2 +3
  coop.submitFeedback({ memberId: 'm3', workId: 'w1', commentId: 'c2', text: '結尾的交通資訊很實用，可以再補停車位置。' }); // pending
  coop.submit({ memberId: 'm1', workId: 'w2' }); // reserve 10, queued
  const svc = createCoopAdmin949({ coop, memberMeta: meta });
  return { coop, svc, meta };
}
const get = (svc, identity, path) => svc.handle({ identity, method: 'GET', path });
const post = (svc, identity, path, body) => svc.handle({ identity, method: 'POST', path, body });

describe('#949 管理總表', () => {
  test('身分對應：admin=hank、muse-11=監督、commander=Mac唯讀、muse-1=執行、其他拒絕', () => {
    expect(roleOfActor('hank')).toBe('hank');
    expect(roleOfActor('muse-11')).toBe('supervisor');
    expect(roleOfActor('commander')).toBe('mac_readonly');
    expect(roleOfActor('console')).toBe('mac_readonly');
    expect(roleOfActor('muse-1')).toBe('reviewer');
    expect(roleOfActor('muse-7')).toBeNull();
    expect(roleOfActor(null)).toBeNull();
  });
  test('Hank 看摘要/總表/流水，數字與帳本一致', () => {
    const { coop, svc } = fixture();
    const s = get(svc, HANK, '/summary');
    expect(s.status).toBe(200);
    expect(s.body.summary.members).toBe(4);
    expect(s.body.summary.pendingFeedback).toBe(1);
    expect(s.body.summary.queuedSubmissions).toBe(1);
    expect(s.body.summary.reconcileOk).toBe(true);
    const r = get(svc, HANK, '/roster');
    const m2 = r.body.members.find(m => m.memberId === 'm2');
    expect(m2.displayName).toBe('阿珍'.replace('阿珍', '小宇'));
    expect(m2.available).toBe(coop.balance('m2').available); // 33
    expect(m2.available).toBe(33);
    const m1 = r.body.members.find(m => m.memberId === 'm1');
    expect([m1.available, m1.reserved]).toEqual([20, 10]);
    expect(s.headers['Cache-Control']).toBe('private, no-store');
  });
  test('與公開總榜同一本帳：逐會員點數/回饋賺點一致', () => {
    const { coop, svc, meta } = fixture();
    const board = leaderboardRows(coop, meta);
    const roster = get(svc, HANK, '/roster').body.members;
    for (const row of board) {
      const m = roster.find(x => x.memberId === row.memberId);
      expect(row.points).toBe(m.available + m.reserved);
      expect(row.earned).toBe(m.earned);
    }
    expect(board[0].memberId).toBe('m2'); // 回饋賺 3 點排第一
    expect(board).toHaveLength(4); // 全員上榜
  });
  test('監督/Mac 唯讀：看得到查核資料，管理動作全 403 且不外洩、留稽核', () => {
    const { svc } = fixture();
    for (const id of [SUP, MAC]) {
      expect(get(svc, id, '/summary').status).toBe(200);
      for (const [path, body] of [['/feedback/c2/approve', {}], ['/ledger/1/reverse', { reason: 'x' }], ['/export', {}], ['/roles', {}]]) {
        const r = post(svc, id, path, body);
        expect(r.status).toBe(403);
        expect(JSON.stringify(r.body)).not.toMatch(/阿珍|小宇|available/);
      }
    }
    const denied = svc.getAuditLog().filter(a => a.result === 'denied');
    expect(denied.length).toBeGreaterThanOrEqual(8);
  });
  test('執行者 muse-1 看不到全員總表；未登入/偽造身分全擋', () => {
    const { svc } = fixture();
    expect(get(svc, REV, '/roster').status).toBe(403);
    expect(get(svc, REV, '/summary').status).toBe(403);
    expect(get(svc, null, '/summary').status).toBe(403);
    expect(get(svc, 'hank', '/summary').status).toBe(403); // 裸字串不信任
    expect(get(svc, { id: true, role: 'hank' }, '/summary').status).toBe(403);
    const r = post(svc, REV, '/feedback/c2/approve', { role: 'hank', reviewerId: 'hank' });
    expect(r.status).toBe(200); // 以可信身分 muse-1 核准待審回饋
  });
  test('Hank 扣回（沖銷）留痕不改原筆；重複扣回被擋', () => {
    const { coop, svc } = fixture();
    const fb = coop.ledger().find(e => e.type === 'feedback');
    const before = coop.ledger().length;
    const r = post(svc, HANK, `/ledger/${fb.id}/reverse`, { reason: '重複計算' });
    expect(r.status).toBe(200);
    expect(coop.ledger().length).toBe(before + 1);
    expect(coop.balance('m2').available).toBe(30);
    expect(post(svc, HANK, `/ledger/${fb.id}/reverse`, { reason: '再扣' }).status).toBe(409);
  });
  test('差異回報獨立追加不改帳；改刪路徑不存在', () => {
    const { coop, svc } = fixture();
    const before = coop.ledger().length;
    expect(post(svc, MAC, '/diff-reports', { ledgerId: '1', note: '差一筆' }).status).toBe(201);
    expect(coop.ledger().length).toBe(before);
    expect(svc.handle({ identity: HANK, method: 'DELETE', path: '/ledger/1' }).status).toBe(403);
    expect(svc.handle({ identity: HANK, method: 'PATCH', path: '/audit/1' }).status).toBe(403);
  });
  test('會員明細與問題優先排序', () => {
    const { svc } = fixture();
    const d = get(svc, HANK, '/members/m1');
    expect(d.status).toBe(200);
    expect(d.body.member.queue).toHaveLength(1);
    const roster = get(svc, HANK, '/roster').body.members;
    expect(roster[0].needsAttention).toBe(true); // 有待處理的排前面
  });
});
