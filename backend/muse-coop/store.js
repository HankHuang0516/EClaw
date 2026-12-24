'use strict';
// Board #953: persist #937 coop ledger in PostgreSQL (formal DB), monthly +30.
// Same ledger feeds #949 admin table and #945 public leaderboard.
// Fake/test members are isolated by `env` column; production rows env='prod'.
// No credentials here: caller passes a pg Pool (DATABASE_URL handled by db.js).
const { createCoop } = require('./points');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS muse_coop_state (
  env TEXT PRIMARY KEY,
  state JSONB NOT NULL,
  version BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS muse_coop_entries (
  env TEXT NOT NULL,
  entry_id BIGINT NOT NULL,
  member_id TEXT NOT NULL,
  type TEXT NOT NULL,
  delta INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (env, entry_id),
  UNIQUE (env, idempotency_key)
);
CREATE TABLE IF NOT EXISTS muse_coop_audit (
  id BIGSERIAL PRIMARY KEY,
  env TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT,
  source_id TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);`;

function idempotencyKey(e) {
  if (e.type === 'grant' && e.reason === 'join') return `join:${e.memberId}`;
  if (e.type === 'grant' && e.reason === 'monthly') return `monthly:${e.memberId}:${e.period}`;
  if (e.type === 'reserve') return `reserve:${e.workId}`;
  if (e.type === 'spend') return `spend:${e.workId}`;
  if (e.type === 'feedback') return `feedback:${e.commentId}`;
  if (e.reverses) return `reverse:${e.reverses}`;
  return `entry:${e.id}`;
}

async function createStore(pool, { env, config, policy } = {}) {
  if (!['test', 'prod'].includes(env)) throw new Error('env must be explicitly test or prod');
  if (policy) for (const k of ['accumulate', 'stackJoinMonth'])
    if (policy[k] != null && typeof policy[k] !== 'boolean') throw new Error('policy.' + k + ' must be boolean or null');
  await pool.query(SCHEMA);
  const { rows } = await pool.query('SELECT state, version FROM muse_coop_state WHERE env=$1', [env]);
  let version = rows.length ? Number(rows[0].version) : 0;
  let coop = createCoop(rows.length ? JSON.stringify(rows[0].state) : undefined, config);
  let halted = null; let busy = false; let committedState = rows.length ? JSON.stringify(rows[0].state) : null;
  async function reconcileEntries(q = pool) {
    const { rows: er } = await q.query(
      'SELECT entry_id, member_id, type, delta, idempotency_key, payload FROM muse_coop_entries WHERE env=$1 ORDER BY entry_id', [env]);
    const byId = new Map(er.map(r => [Number(r.entry_id), r]));
    const mismatches = [];
    const committed = committedState ? createCoop(committedState, config).ledger() : [];
    const ledgerIds = new Set(committed.map(e => e.id));
    const canon = o => JSON.stringify(o, Object.keys(o).sort());
    for (const e of committed) {
      const stored = byId.get(e.id);
      if (!stored) { mismatches.push({ entryId: e.id, kind: 'missing_mirror' }); continue; }
      if (canon(stored.payload) !== canon(e) || Number(stored.delta) !== e.delta ||
          stored.member_id !== e.memberId || stored.type !== e.type ||
          stored.idempotency_key !== idempotencyKey(e))
        mismatches.push({ entryId: e.id, state: e, entries: stored.payload });
    }
    for (const r of er) if (!ledgerIds.has(Number(r.entry_id)))
      mismatches.push({ entryId: Number(r.entry_id), kind: 'extra_mirror' });
    if (mismatches.length) halted = { reason: 'state_entries_mismatch', mismatches };
    return mismatches;
  }
  await reconcileEntries();
  if (halted) await pool.query('INSERT INTO muse_coop_audit(env,action,actor,reason,source_id) VALUES($1,$2,$3,$4,$5)',
    [env, 'reconcile_halt_startup', 'system', JSON.stringify(halted.mismatches), env]);

  async function persistOnce(actor = 'system', action = 'mutate', reason = null, sourceId = null) {
    if (halted) throw new Error('halted: ' + halted.reason + ' (approvals stopped, alert duty)');
    busy = true; let released = false; let client;
    try { client = await pool.connect(); } catch (e) { busy = false; throw e; }
    const nextVersion = version + 1;
    const candidateState = coop.serialize();
    const candidate = createCoop(candidateState, config);
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['muse-coop:' + env]);
      const cur = await client.query('SELECT version FROM muse_coop_state WHERE env=$1 FOR UPDATE', [env]);
      const curVersion = cur.rows.length ? Number(cur.rows[0].version) : 0;
      if (curVersion !== version) throw new Error('concurrent modification; reload required');
      const mism = await reconcileEntries(client);
      if (mism.length) throw new Error('halted: state_entries_mismatch');
      for (const e of candidate.ledger()) {
        await client.query(
          `INSERT INTO muse_coop_entries(env,entry_id,member_id,type,delta,idempotency_key,payload)
           VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (env,idempotency_key) DO NOTHING`,
          [env, e.id, e.memberId, e.type, e.delta, idempotencyKey(e), JSON.stringify(e)]);
      }
      await client.query(
        `INSERT INTO muse_coop_state(env,state,version,updated_at) VALUES($1,$2,$3,now())
         ON CONFLICT(env) DO UPDATE SET state=EXCLUDED.state, version=EXCLUDED.version, updated_at=now()`,
        [env, candidateState, nextVersion]);
      await client.query('INSERT INTO muse_coop_audit(env,action,actor,reason,source_id) VALUES($1,$2,$3,$4,$5)',
        [env, action, actor, reason, sourceId]);
      await client.query('COMMIT');
      version = nextVersion; committedState = candidateState; coop = createCoop(candidateState, config);
      return { ok: true, version };
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (_) {}
      released = true; client.release();
      // Release before reload/audit so pool max=1 cannot deadlock.
      const { rows } = await pool.query('SELECT state, version FROM muse_coop_state WHERE env=$1', [env]);
      version = rows.length ? Number(rows[0].version) : 0;
      coop = createCoop(rows.length ? JSON.stringify(rows[0].state) : undefined, config);
      committedState = rows.length ? JSON.stringify(rows[0].state) : null;
      if (/halted/.test(err.message))
        await pool.query('INSERT INTO muse_coop_audit(env,action,actor,reason,source_id) VALUES($1,$2,$3,$4,$5)',
          [env, 'reconcile_halt', actor, err.message, sourceId]);
      throw err;
    } finally { busy = false; if (!released) { released = true; client.release(); } }
  }

  let persistQueue = Promise.resolve();
  function persist(actor, action, reason, sourceId) {
    const run = persistQueue.then(() => persistOnce(actor, action, reason, sourceId));
    persistQueue = run.catch(() => {});
    return run;
  }
  // Monthly +30, Asia/Taipei month, once per active member; rerun/restart safe
  // (grantMonthly duplicate_period + unique idempotency key). New member who
  // joined this month also gets monthly (join 30 + monthly 30 stack) — flagged
  // for 值班 confirmation before first production run per board #953.
  async function runMonthlyOnce(now = new Date(), actor = 'scheduler') {
    if (halted) throw new Error('halted: ' + halted.reason);
    if (env === 'prod' && (!policy || policy.accumulate == null || policy.stackJoinMonth == null))
      throw new Error('monthly policy undecided (accumulate/stackJoinMonth); refusing prod run');
    const t = new Date(now.getTime() + 8 * 3600 * 1000);
    const period = `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
    const state = JSON.parse(coop.serialize());
    let granted = 0, skipped = 0;
    const joinPeriod = {};
    for (const e of coop.ledger()) if (e.type === 'grant' && e.reason === 'join') {
      const t = new Date(new Date(e.at).getTime() + 8 * 3600 * 1000);
      joinPeriod[e.memberId] = `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
    }
    const periods = [];
    { let [y, mo] = period.split('-').map(Number);
      for (let i = 0; i < 1200; i++) { periods.unshift(`${y}-${String(mo).padStart(2, '0')}`); mo--; if (!mo) { mo = 12; y--; } } }
    for (const [memberId, m] of state.members) {
      if (m.left) { skipped++; continue; }
      for (const per of periods) {
        if (joinPeriod[memberId] && per <= joinPeriod[memberId]) continue;
        const r = coop.grantMonthly(memberId, per);
        if (r.ok) granted++;
      }
    }
    await persistOnce(actor, 'monthly_grant', period, period);
    return { period, granted, skipped };
  }

  function transact(fn, actor, action, reason, sourceId) {
    const run = persistQueue.then(async () => {
      const before = coop.serialize();
      const cand = createCoop(before, config);
      const r = fn(cand);
      if (r && typeof r.then === 'function') throw new Error('transact callback must be synchronous');
      coop = cand;
      try { return await persistOnce(actor, action, reason, sourceId); }
      catch (e) { throw e; }
    });
    persistQueue = run.catch(() => {});
    return run;
  }
  const guarded = () => new Proxy({}, { get(_, k) {
    const t = coop; const v = t[k];
    if (typeof v !== 'function') return v;
    return (...a) => { if (busy) throw new Error('store busy: overlapping mutation rejected; use transact()'); return v.apply(coop, a); };
  } });
  function runMonthly(now, actor) {
    const run = persistQueue.then(() => runMonthlyOnce(now, actor));
    persistQueue = run.catch(() => {});
    return run;
  }
  return { get coop() { return guarded(); }, persist, transact, runMonthly, reconcileEntries, env,
    get version() { return version; }, get halted() { return halted; },
    // Read-only supervisor view: public whitelist only, no mutation surface.
    readonlyView() {
      const committed = createCoop(committedState || undefined, config);
      return Object.freeze({ env, version, halted: !!halted,
        members: JSON.parse(committed.serialize()).members.map(([id, m]) =>
          ({ id, left: m.left, ...committed.balance(id) })) });
    } };
}
module.exports = { createStore, SCHEMA, idempotencyKey };
