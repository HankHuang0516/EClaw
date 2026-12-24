// #953 真 PostgreSQL 隔離測試（embedded-postgres，非正式 DB）
// 跑法（root 會被 PG 拒，須切 postgres 使用者、檔案放 /tmp）：
//   npm i embedded-postgres pg (isolated dir), copy backend/ there, run as postgres user:
//   runuser -u postgres -- env HOME=/tmp PATH=$PATH node backend/tests/muse-coop-store-realpg.mjs
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import assert from 'assert';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { createStore } = require('../muse-coop/store.js');

const epg = new EmbeddedPostgres({ databaseDir: './pgdata2', user: 'postgres', password: 'pw', port: 55433, persistent: false });
await epg.initialise(); await epg.start(); await epg.createDatabase('test');
const cfg = { host: '127.0.0.1', port: 55433, user: 'postgres', password: 'pw', database: 'test' };
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('PASS', name); } catch (e) { fail++; console.log('FAIL', name, '-', e.message); } };
const fresh = async (pool) => { await pool.query('DROP TABLE IF EXISTS muse_coop_state, muse_coop_entries, muse_coop_audit CASCADE'); };

try {
  const pool = new pg.Pool({ ...cfg, max: 5 });
  console.log('PG version:', (await pool.query('select version()')).rows[0].version.split(' on ')[0]);

  await t('persist + 重啟 reload 同餘額、entries 不重複', async () => {
    await fresh(pool);
    const s = await createStore(pool, { env: 'test' });
    await s.withCoop('test','seed',c=>{c.addMember('a');c.submit({memberId:'a',workId:'w1'});});
    const n = (await pool.query("SELECT count(*)::int n FROM muse_coop_entries WHERE env='test'")).rows[0].n;
    assert.strictEqual(n, 2);
    const pool2 = new pg.Pool({ ...cfg, max: 2 }); // 模擬重啟：新 pool
    const s2 = await createStore(pool2, { env: 'test' });
    assert.deepStrictEqual((await s2.readCoop()).coop.balance('a'), { available: 20, reserved: 10 });
    await pool2.end();
  });

  await t('多連線併發 persist：一勝一拒、DB 一致不誤停', async () => {
    await fresh(pool);
    const s1 = await createStore(pool, { env: 'test' });
    await s1.withCoop('t','join',c=>c.addMember('a'));
    const s2 = await createStore(pool, { env: 'test' });
    const r = await Promise.allSettled([s1.withCoop('t','join',c=>c.addMember('b')), s2.withCoop('t','join',c=>c.addMember('c'))]);
    assert.strictEqual(r.filter(x => x.status === 'fulfilled').length, 1, JSON.stringify(r.map(x => x.status)));
    assert.strictEqual(r.filter(x => x.status === 'rejected').length, 1);
    const s3 = await createStore(pool, { env: 'test' });
    assert.strictEqual(s3.halted, null);
    const ids = JSON.parse((await s3.readCoop()).coop.serialize()).members.map(([id]) => id).sort();
    assert.strictEqual(ids.length, 2); assert.ok(ids.includes('a'));
    console.log('  winners members:', ids.join(','));
  });

  await t('單連線池 max=1 persist 不死鎖', async () => {
    await fresh(pool);
    const pool1 = new pg.Pool({ ...cfg, max: 1 });
    const s = await createStore(pool1, { env: 'test' });
    await Promise.race([s.withCoop('t','join',c=>c.addMember('a')), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout 10s')), 10000))]);
    assert.strictEqual((await s.readCoop()).coop.balance('a').available, 30);
    await pool1.end();
  });

  await t('COMMIT 失敗（deferred trigger）rollback：state/version/entries 全不變', async () => {
    await fresh(pool);
    const s = await createStore(pool, { env: 'test' });
    await s.withCoop('t','join',c=>c.addMember('a'));
    const before = (await pool.query("SELECT version FROM muse_coop_state WHERE env='test'")).rows[0].version;
    await pool.query(`CREATE OR REPLACE FUNCTION boom() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'commit boom'; END $$ LANGUAGE plpgsql`);
    await pool.query(`CREATE CONSTRAINT TRIGGER boom_trg AFTER INSERT OR UPDATE ON muse_coop_state DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION boom()`);
    await assert.rejects(() => s.withCoop('t','join',c=>c.addMember('b')), /commit boom/);
    await pool.query('DROP TRIGGER boom_trg ON muse_coop_state');
    const after = (await pool.query("SELECT version, state FROM muse_coop_state WHERE env='test'")).rows[0];
    assert.strictEqual(Number(after.version), Number(before));
    assert.deepStrictEqual(after.state.members.map(([id]) => id), ['a']);
    const n = (await pool.query("SELECT count(*)::int n FROM muse_coop_entries WHERE env='test'")).rows[0].n;
    assert.strictEqual(n, 1);
    // 失敗後 in-memory 已回 DB 真相，可再正常 persist
    await s.withCoop('t','join',c=>c.addMember('b'));
    assert.strictEqual((await s.readCoop()).coop.balance('b').available, 30);
  });

  await t('monthly 真 PG 重跑不重複加點', async () => {
    await fresh(pool);
    const s = await createStore(pool, { env: 'test' });
    await s.withCoop('t','join',c=>c.addMember('a'));
    const r1 = await s.runMonthly(new Date('2026-12-24T00:00:00Z'));
    const r2 = await s.runMonthly(new Date('2026-12-25T00:00:00Z'));
    assert.strictEqual(r1.granted + r2.granted, 0);
    assert.strictEqual((await s.readCoop()).coop.balance('a').available, 30);
  });

  await t('缺筆（刪 entries 列）reload 後 halted', async () => {
    await fresh(pool);
    const s = await createStore(pool, { env: 'test' });
    await s.withCoop('t','join',c=>c.addMember('a'));
    await pool.query("DELETE FROM muse_coop_entries WHERE env='test'");
    const s2 = await createStore(pool, { env: 'test' });
    assert.ok(s2.halted, 'expected halted');
    await assert.rejects(() => s2.withCoop('t','x',c=>c.addMember('b')), /halted/);
  });

  await pool.end();
} finally {
  await epg.stop();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
