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

async function createStore(pool, { env = 'prod', config } = {}) {
  await pool.query(SCHEMA);
  const { rows } = await pool.query('SELECT state, version FROM muse_coop_state WHERE env=$1', [env]);
  let version = rows.length ? Number(rows[0].version) : 0;
  const coop = createCoop(rows.length ? JSON.stringify(rows[0].state) : undefined, config);

  async function persist(actor = 'system', action = 'mutate', reason = null, sourceId = null) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const cur = await client.query('SELECT version FROM muse_coop_state WHERE env=$1 FOR UPDATE', [env]);
      const curVersion = cur.rows.length ? Number(cur.rows[0].version) : 0;
      if (curVersion !== version) throw new Error('concurrent modification; reload required');
      for (const e of coop.ledger()) {
        await client.query(
          `INSERT INTO muse_coop_entries(env,entry_id,member_id,type,delta,idempotency_key,payload)
           VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (env,idempotency_key) DO NOTHING`,
          [env, e.id, e.memberId, e.type, e.delta, idempotencyKey(e), JSON.stringify(e)]);
      }
      version += 1;
      await client.query(
        `INSERT INTO muse_coop_state(env,state,version,updated_at) VALUES($1,$2,$3,now())
         ON CONFLICT(env) DO UPDATE SET state=EXCLUDED.state, version=EXCLUDED.version, updated_at=now()`,
        [env, coop.serialize(), version]);
      await client.query('INSERT INTO muse_coop_audit(env,action,actor,reason,source_id) VALUES($1,$2,$3,$4,$5)',
        [env, action, actor, reason, sourceId]);
      await client.query('COMMIT');
      return { ok: true, version };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally { client.release(); }
  }

  // Monthly +30, Asia/Taipei month, once per active member; rerun/restart safe
  // (grantMonthly duplicate_period + unique idempotency key). New member who
  // joined this month also gets monthly (join 30 + monthly 30 stack) — flagged
  // for 值班 confirmation before first production run per board #953.
  async function runMonthly(now = new Date(), actor = 'scheduler') {
    const t = new Date(now.getTime() + 8 * 3600 * 1000);
    const period = `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
    const state = JSON.parse(coop.serialize());
    let granted = 0, skipped = 0;
    for (const [memberId, m] of state.members) {
      if (m.left) { skipped++; continue; }
      const r = coop.grantMonthly(memberId, period);
      if (r.ok) granted++; else skipped++;
    }
    await persist(actor, 'monthly_grant', period, period);
    return { period, granted, skipped };
  }

  return { coop, persist, runMonthly, env, get version() { return version; } };
}
module.exports = { createStore, SCHEMA, idempotencyKey };
