'use strict';
// 看板 #949 Hank 管理總表正式畫面後端（假資料）：三身分越權、帳本對帳、總榜一致。
const { createCoop } = require('../../muse-coop/points');
const express = require('express');
const { createCoopAdmin949, leaderboardRows, roleOfActor, mount } = require('../../aihankapps-coop-admin949');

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
  const svc = createCoopAdmin949({ coop, memberMeta: meta, assignments: { feedback: { c2: 'muse-1' }, appeals: {} } });
  return { coop, svc, meta };
}
const get = (svc, identity, path) => svc.handle({ identity, method: 'GET', path });
const post = (svc, identity, path, body) => svc.handle({ identity, method: 'POST', path, body });

describe('#949 管理總表', () => {
  test('身分對應：admin=hank、muse-11=監督、commander=Mac唯讀、muse-1=執行、其他拒絕', async () => {
    expect(roleOfActor('hank')).toBe('hank');
    expect(roleOfActor('muse-11')).toBe('supervisor');
    expect(roleOfActor('commander')).toBe('mac_readonly');
    expect(roleOfActor('console')).toBe('mac_readonly');
    expect(roleOfActor('muse-1')).toBe('reviewer');
    expect(roleOfActor('muse-7')).toBeNull();
    expect(roleOfActor(null)).toBeNull();
  });
  test('Hank 看摘要/總表/流水，數字與帳本一致', async () => {
    const { coop, svc } = fixture();
    const s = await get(svc, HANK, '/summary');
    expect(s.status).toBe(200);
    expect(s.body.summary.members).toBe(4);
    expect(s.body.summary.pendingFeedback).toBe(1);
    expect(s.body.summary.queuedSubmissions).toBe(1);
    expect(s.body.summary.reconcileOk).toBe(true);
    const r = await get(svc, HANK, '/roster');
    const m2 = r.body.members.find(m => m.memberId === 'm2');
    expect(m2.displayName).toBe('阿珍'.replace('阿珍', '小宇'));
    expect(m2.available).toBe(svc.coop.balance('m2').available); // 33
    expect(m2.available).toBe(33);
    const m1 = r.body.members.find(m => m.memberId === 'm1');
    expect([m1.available, m1.reserved]).toEqual([20, 10]);
    expect(s.headers['Cache-Control']).toBe('private, no-store');
  });
  test('與公開總榜同一本帳：逐會員點數/回饋賺點一致', async () => {
    const { coop, svc, meta } = fixture();
    const board = leaderboardRows(svc.coop, meta);
    const roster = (await get(svc, HANK, '/roster')).body.members;
    for (const row of board) {
      const m = roster.find(x => x.memberId === row.memberId);
      expect(row.points).toBe(m.available + m.reserved);
      expect(row.earned).toBe(m.earned);
    }
    expect(board[0].memberId).toBe('m2'); // 回饋賺 3 點排第一
    expect(board).toHaveLength(4); // 全員上榜
  });
  test('監督/Mac 唯讀：看得到查核資料，管理動作全 403 且不外洩、留稽核', async () => {
    const { svc } = fixture();
    for (const id of [SUP, MAC]) {
      expect((await get(svc, id, '/summary')).status).toBe(200);
      for (const [path, body] of [['/feedback/c2/approve', {}], ['/ledger/1/reverse', { reason: 'x' }], ['/export', {}], ['/roles', {}]]) {
        const r = await post(svc, id, path, body);
        expect(r.status).toBe(403);
        expect(JSON.stringify(r.body)).not.toMatch(/阿珍|小宇|available/);
      }
    }
    const denied = svc.getAuditLog().filter(a => a.result === 'denied');
    expect(denied.length).toBeGreaterThanOrEqual(8);
  });
  test('執行者 muse-1 看不到全員總表；未登入/偽造身分全擋', async () => {
    const { svc } = fixture();
    expect((await get(svc, REV, '/roster')).status).toBe(403);
    expect((await get(svc, REV, '/summary')).status).toBe(403);
    expect((await get(svc, null, '/summary')).status).toBe(403);
    expect((await get(svc, 'hank', '/summary')).status).toBe(403); // 裸字串不信任
    expect((await get(svc, { id: true, role: 'hank' }, '/summary')).status).toBe(403);
    const r = await post(svc, REV, '/feedback/c2/approve', { role: 'hank', reviewerId: 'hank' });
    expect(r.status).toBe(200); // 以可信身分 muse-1 核准待審回饋
  });
  test('Hank 扣回（沖銷）留痕不改原筆；重複扣回被擋', async () => {
    const { coop, svc } = fixture();
    const fb = svc.coop.ledger().find(e => e.type === 'feedback');
    const before = svc.coop.ledger().length;
    const r = await post(svc, HANK, `/ledger/${fb.id}/reverse`, { reason: '重複計算' });
    expect(r.status).toBe(200);
    expect(svc.coop.ledger().length).toBe(before + 1);
    expect(svc.coop.balance('m2').available).toBe(30);
    expect((await post(svc, HANK, `/ledger/${fb.id}/reverse`, { reason: '再扣' })).status).toBe(409);
  });
  test('差異回報獨立追加不改帳；改刪路徑不存在', async () => {
    const { coop, svc } = fixture();
    const before = svc.coop.ledger().length;
    expect((await post(svc, MAC, '/diff-reports', { ledgerId: '1', note: '差一筆' })).status).toBe(201);
    expect(svc.coop.ledger().length).toBe(before);
    expect((await svc.handle({ identity: HANK, method: 'DELETE', path: '/ledger/1' })).status).toBe(403);
    expect((await svc.handle({ identity: HANK, method: 'PATCH', path: '/audit/1' })).status).toBe(403);
  });
  test('會員明細與問題優先排序', async () => {
    const { svc } = fixture();
    const d = await get(svc, HANK, '/members/m1');
    expect(d.status).toBe(200);
    expect(d.body.member.queue).toHaveLength(1);
    const roster = (await get(svc, HANK, '/roster')).body.members;
    expect(roster[0].needsAttention).toBe(true); // 有待處理的排前面
  });

  test('Dot必修：沖銷入會不扣回饋賺點、沖銷回饋本月不計（#945同一彙總）', async () => {
    const { coop, svc, meta } = fixture();
    const grant = svc.coop.ledger().find(e => e.type === 'grant' && e.memberId === 'm2');
    expect((await post(svc, HANK, `/ledger/${grant.id}/reverse`, { reason: '入會取消' })).status).toBe(200);
    let board = leaderboardRows(svc.coop, meta);
    expect(board.find(r => r.memberId === 'm2').earned).toBe(3); // 不是 -27/-30
    const fb = svc.coop.ledger().find(e => e.type === 'feedback');
    expect((await post(svc, HANK, `/ledger/${fb.id}/reverse`, { reason: '重複計算' })).status).toBe(200);
    board = leaderboardRows(svc.coop, meta);
    const m2 = board.find(r => r.memberId === 'm2');
    expect(m2.earned).toBe(0);
    expect(m2.monthFeedback).toBe(0);
    const roster = (await get(svc, HANK, '/roster')).body.members;
    expect(roster.find(m => m.memberId === 'm2').earned).toBe(0);
  });
  test('Dot必修：/pending 依伺服器指派過濾，未指派不得核准', async () => {
    const { coop, svc, meta } = fixture();
    coop.submitFeedback({ memberId: 'm4', workId: 'w1', commentId: 'c9', text: '這篇的段落安排很清楚，例子也很有幫助。' });
    const svc2 = createCoopAdmin949({ coop, memberMeta: meta, assignments: { feedback: { c2: 'muse-1' }, appeals: {} } });
    const p = await get(svc2, REV, '/pending');
    expect(p.status).toBe(200);
    expect(p.body.pending.map(f => f.commentId)).toEqual(['c2']); // c9 未指派不洩漏
    expect(p.body.appeals).toEqual([]);
    expect((await post(svc2, REV, '/feedback/c9/approve', {})).status).toBe(403);
    expect((await post(svc2, REV, '/feedback/c2/approve', {})).status).toBe(200);
  });
  test('Dot必修：持久化失敗不回成功且還原未提交點數', async () => {
    const { coop, meta } = fixture();
    const svc = createCoopAdmin949({ coop, memberMeta: meta,
      assignments: { feedback: { c2: 'muse-1' } },
      persistChange: async () => { throw new Error('db down'); } });
    const before = coop.balance('m3').available;
    const r = await post(svc, REV, '/feedback/c2/approve', {});
    expect(r.status).toBe(503);
    expect(r.body.success).toBe(false);
    expect(svc.coop.balance('m3').available).toBe(before);
    const p = await get(svc, REV, '/pending');
    expect(p.body.pending.map(f => f.commentId)).toEqual(['c2']); // 還原待審
  });
  // Dot event20060 五案：隔離持久帳本 + 實際 HTTP 路由
  function makeStore({ failNext = false, delayMs = 0 } = {}) {
    const coop = createCoop(); const meta = {};
    for (const [id, name] of [['m1', '阿珍'], ['m2', '小宇'], ['m3', '美玲'], ['m4', '大同']]) {
      coop.addMember(id); meta[id] = { displayName: name, memberCode: 'M-00' + id.slice(1) };
    }
    coop.registerWork('w1', 'm1');
    coop.submitFeedback({ memberId: 'm2', workId: 'w1', commentId: 'c1', text: '開頭的照片很清楚，建議把價格放在第一段。' });
    coop.submitFeedback({ memberId: 'm3', workId: 'w1', commentId: 'c2', text: '結尾的交通資訊很實用，可以再補停車位置。' });
    const db = { state: coop.serialize(), memberMeta: meta,
      assignments: { feedback: { c1: 'muse-1', c2: 'muse-1' }, appeals: {} }, audit: [], diffs: [], version: 1 };
    const store = { coop, memberMeta: meta, assignments: db.assignments, db,
      async load() { return { state: db.state, memberMeta: db.memberMeta, assignments: db.assignments,
        audit: db.audit.slice(), diffs: db.diffs.slice(), version: db.version }; },
      async commit(payload) {
        if (delayMs) await new Promise(r => setTimeout(r, delayMs));
        if (failNext) { failNext = false; throw new Error('db down'); }
        if (payload.state) db.state = payload.state;
        if (payload.audit) db.audit.push(payload.audit);
        if (payload.diff) db.diffs.push(payload.diff);
        db.version += 1;
        store.coop = createCoop(db.state); // persist 重建 coop 物件
        return { version: db.version };
      } };
    return store;
  }
  async function serve(store) {
    const app = express(); const router = express.Router();
    mount(router, { getPool: () => null, secret: 'x', isAdmin: async () => false,
      sessionIdentity: (req) => req.get('x-actor') || null,
      createStoreImpl: async () => store });
    app.use('/api/aihankapps/hub', router);
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api/aihankapps/hub/coop-admin`;
    const call = async (actor, method, path, body) => {
      const r = await fetch(base + path, { method,
        headers: { 'x-actor': actor, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    };
    return { srv, call };
  }
  test('Dot五案1：persist失敗不留成功稽核、點數不變', async () => {
    const store = makeStore({ failNext: true }); const { srv, call } = await serve(store);
    try {
      const r = await call('muse-1', 'POST', '/feedback/c1/approve', {});
      expect(r.status).toBe(503);
      expect(store.db.audit.filter(a => a.result === 'allowed')).toHaveLength(0);
      expect(createCoop(store.db.state).balance('m2').available).toBe(30);
    } finally { srv.close(); }
  });
  test('Dot五案2：拒絕稽核持久化', async () => {
    const store = makeStore(); const { srv, call } = await serve(store);
    try {
      expect((await call('muse-11', 'POST', '/feedback/c1/approve', {})).status).toBe(403);
      expect(store.db.audit.some(a => a.result === 'denied')).toBe(true);
    } finally { srv.close(); }
  });
  test('Dot五案3：store重建後下一次mutation不遺失、稽核不重複', async () => {
    const store = makeStore(); const { srv, call } = await serve(store);
    try {
      expect((await call('muse-1', 'POST', '/feedback/c1/approve', {})).status).toBe(200);
      expect((await call('muse-1', 'POST', '/feedback/c2/approve', {})).status).toBe(200);
      const persisted = createCoop(store.db.state);
      expect(persisted.balance('m2').available).toBe(33);
      expect(persisted.balance('m3').available).toBe(33);
      expect(store.db.audit.filter(a => a.result === 'allowed')).toHaveLength(2);
    } finally { srv.close(); }
  });
  test('Dot五案4：正式mount載入memberMeta/assignments總表非空', async () => {
    const store = makeStore(); const { srv, call } = await serve(store);
    try {
      const r = await call('hank', 'GET', '/roster');
      expect(r.status).toBe(200);
      expect(r.body.members).toHaveLength(4);
      expect(r.body.members.some(m => m.displayName === '小宇')).toBe(true);
      expect((await call('muse-1', 'GET', '/pending')).body.pending).toHaveLength(2);
    } finally { srv.close(); }
  });
  test('Dot五案5：COMMIT等待中GET只讀已提交快照', async () => {
    const store = makeStore({ delayMs: 300 }); const { srv, call } = await serve(store);
    try {
      const pending = call('muse-1', 'POST', '/feedback/c1/approve', {});
      await new Promise(r => setTimeout(r, 80));
      const g = await call('hank', 'GET', '/roster');
      expect(g.body.members.find(m => m.memberId === 'm2').available).toBe(30);
      expect((await pending).status).toBe(200);
      const g2 = await call('hank', 'GET', '/roster');
      expect(g2.body.members.find(m => m.memberId === 'm2').available).toBe(33);
    } finally { srv.close(); }
  });
});
