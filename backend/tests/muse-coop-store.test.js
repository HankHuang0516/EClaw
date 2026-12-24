'use strict';
const assert = require('assert');
const { createStore, idempotencyKey } = require('../muse-coop/store');
// Minimal fake pg pool: state row + entries unique keys + audit.
function fakePool() {
  const db = { state: null, version: 0, entries: new Map(), audit: [] };
  const client = { release() {}, async query(sql, params = []) {
    if (/BEGIN|COMMIT|ROLLBACK|CREATE/.test(sql)) return { rows: [] };
    if (/SELECT entry_id/.test(sql)) return { rows: [...db.entries.values()].map(v => ({ entry_id: v[1], member_id: v[2], type: v[3], delta: v[4], idempotency_key: v[5], payload: JSON.parse(v[6]) })) };
    if (/SELECT state/.test(sql)) return { rows: db.state ? [{ state: db.state, version: db.version }] : [] };
    if (/SELECT version/.test(sql)) return { rows: db.state ? [{ version: db.version }] : [] };
    if (/INSERT INTO muse_coop_entries/.test(sql)) {
      const key = params[0] + '|' + params[5];
      if (!db.entries.has(key)) db.entries.set(key, params);
      return { rows: [] };
    }
    if (/INSERT INTO muse_coop_state/.test(sql)) { db.state = JSON.parse(params[1]); db.version = params[2]; return { rows: [] }; }
    if (/INSERT INTO muse_coop_audit/.test(sql)) { db.audit.push(params); return { rows: [] }; }
    return { rows: [] };
  } };
  return { db, query: client.query, connect: async () => client };
}
(async () => {
  let pass = 0, fail = 0;
  const t = async (name, fn) => { try { await fn(); pass++; console.log('PASS', name); } catch (e) { fail++; console.log('FAIL', name, e.message); } };
  await t('persist + reload same balance, entries idempotent', async () => {
    const pool = fakePool();
    const s = await createStore(pool, { env: 'test' });
    s.coop.addMember('a'); s.coop.submit({ memberId: 'a', workId: 'w1' });
    await s.persist('test', 'seed');
    await s.persist('test', 'seed-again');
    assert.strictEqual(pool.db.entries.size, 2);
    const s2 = await createStore(pool, { env: 'test' });
    assert.deepStrictEqual(s2.coop.balance('a'), { available: 20, reserved: 10 });
  });
  await t('monthly once per member, rerun no double', async () => {
    const pool = fakePool();
    const s = await createStore(pool, { env: 'test' });
    s.coop.addMember('a'); s.coop.addMember('b'); s.coop.leave('b');
    const r1 = await s.runMonthly(new Date('2026-12-24T00:00:00Z'));
    assert.deepStrictEqual([r1.period, r1.granted], ['2026-12', 0]);
    const r2 = await s.runMonthly(new Date('2026-12-25T00:00:00Z'));
    assert.strictEqual(r2.granted, 0);
    assert.strictEqual(s.coop.balance('a').available, 30); // stackJoinMonth=false same month
  });
  await t('idempotency keys stable', async () => {
    assert.strictEqual(idempotencyKey({ type: 'grant', reason: 'monthly', memberId: 'a', period: '2026-12' }), 'monthly:a:2026-12');
    assert.strictEqual(idempotencyKey({ type: 'feedback', commentId: 'c1' }), 'feedback:c1');
  });
  await t('concurrent version conflict rejected', async () => {
    const pool = fakePool();
    const s = await createStore(pool, { env: 'test' });
    s.coop.addMember('a'); await s.persist();
    const s2 = await createStore(pool, { env: 'test' });
    s.coop.addMember('b'); await s.persist();
    s2.coop.addMember('c');
    await assert.rejects(() => s2.persist(), /concurrent|halted/);
  });


  await t('invalid env rejected, no prod default', async () => {
    await assert.rejects(() => createStore(fakePool(), {}), /env/);
    await assert.rejects(() => createStore(fakePool(), { env: 'staging' }), /env/);
  });
  await t('prod monthly policy gate refuses undecided', async () => {
    const s = await createStore(fakePool(), { env: 'prod' });
    s.coop.addMember('a');
    await assert.rejects(() => s.runMonthly(), /policy undecided/);
    assert.strictEqual(s.coop.balance('a').available, 30);
  });
  await t('state-entries mismatch halts persist', async () => {
    const pool = fakePool();
    const s = await createStore(pool, { env: 'test' });
    s.coop.addMember('a'); await s.persist();
    // tamper entries payload delta to 999
    for (const [k, v] of pool.db.entries) { const p = JSON.parse(v[6]); p.delta = 999; v[6] = JSON.stringify(p); }
    const s2 = await createStore(pool, { env: 'test' });
    assert.ok(s2.halted);
    await assert.rejects(() => s2.persist(), /halted/);
  });
  await t('readonly view has no mutation surface', async () => {
    const s = await createStore(fakePool(), { env: 'test' });
    s.coop.addMember('a'); await s.persist();
    const v = s.readonlyView();
    assert.strictEqual(v.members[0].available, 30);
    assert.strictEqual(typeof v.persist, 'undefined');
  });
  console.log(`\n${pass} passed, ${fail} failed (final)`);
  process.exit(fail ? 1 : 0);
})();
