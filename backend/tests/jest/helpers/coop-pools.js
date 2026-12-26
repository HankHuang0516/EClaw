'use strict';
// 共好圈帳本測試共用：假資料庫，和（有 MUSE_COOP_TEST_DATABASE_URL 才用的）真的 PostgreSQL。
// CI 見 .github/workflows/muse-coop-postgres-ci.yml。全部假資料。

// 假資料庫：只模擬這裡用到的查詢和唯一限制
function fakePool() {
  const db = { state: null, version: 0, entries: [], audit: [], meta: null, accounts: [], checks: [] };
  const unique = (constraint) => Object.assign(new Error('duplicate key'), { code: '23505', constraint });
  const q = async (sql, p = []) => {
    if (/CREATE TABLE|^BEGIN|^COMMIT|^ROLLBACK|advisory|SAVEPOINT/.test(sql)) return { rows: [] };
    if (/INSERT INTO muse_coop_accounts/.test(sql)) {
      if (db.accounts.some(a => a.platform === p[1] && a.account === p[2])) throw unique('muse_coop_accounts_one_member');
      db.accounts.push({ platform: p[1], account: p[2], member_id: p[3], status: 'active', renamed_to: null, basis: p[4],
        registered_by: p[5], updated_by: p[5], first_registered_at: new Date(), updated_at: new Date() });
      return { rows: [] };
    }
    if (/UPDATE muse_coop_accounts/.test(sql)) {
      const row = db.accounts.find(a => a.platform === p[1] && a.account === p[2]);
      if (/status='active'/.test(sql)) Object.assign(row, { status: 'active', renamed_to: null });
      else if (/status='renamed'/.test(sql)) Object.assign(row, { status: 'renamed', renamed_to: p[3] });
      else row.status = p[3];
      return { rows: [] };
    }
    if (/FROM muse_coop_accounts/.test(sql)) {
      return { rows: /ANY/.test(sql) ? db.accounts.filter(a => a.platform === p[1] && p[2].includes(a.account))
        : db.accounts.filter(a => (!p[1] || a.member_id === p[1]) && (!p[2] || a.platform === p[2]) && (!p[3] || a.account === p[3])) };
    }
    if (/INSERT INTO muse_coop_feedback_checks/.test(sql)) {
      const row = { comment_id: p[1], work_id: p[2], member_id: p[3], platform: p[4], account: p[5], comment_text: p[6],
        screenshot_sha256: p[7], method: p[8], exception: p[9], source_url: p[10], occurred_at: p[11], checked_by: p[12], checked_at: new Date() };
      if (db.checks.some(c => c.screenshot_sha256 === row.screenshot_sha256)) throw unique('muse_coop_checks_screenshot_once');
      db.checks.push(row);
      return { rows: [] };
    }
    if (/FROM muse_coop_feedback_checks/.test(sql)) {
      return { rows: /screenshot_sha256=\$3/.test(sql)
        ? db.checks.filter(c => c.comment_id === p[1] || c.screenshot_sha256 === p[2] || (c.member_id === p[3] && c.work_id === p[4]))
        : db.checks.filter(c => (!p[1] || c.member_id === p[1]) && (!p[2] || c.work_id === p[2])) };
    }
    if (/FROM muse_coop_state/.test(sql)) return { rows: db.state ? [{ state: db.state, version: db.version }] : [] };
    if (/FROM muse_coop_entries/.test(sql)) return { rows: db.entries };
    if (/FROM muse_coop_meta/.test(sql)) return { rows: db.meta ? [{ data: JSON.parse(JSON.stringify(db.meta)) }] : [] };
    if (/INSERT INTO muse_coop_entries/.test(sql)) {
      if (!db.entries.some(e => e.idempotency_key === p[5])) db.entries.push({ entry_id: p[1], member_id: p[2], type: p[3], delta: p[4], idempotency_key: p[5], payload: JSON.parse(p[6]) });
      return { rows: [] };
    }
    if (/INSERT INTO muse_coop_state/.test(sql)) { db.state = JSON.parse(p[1]); db.version = p[2]; return { rows: [] }; }
    if (/INSERT INTO muse_coop_meta/.test(sql)) { db.meta = JSON.parse(p[1]); return { rows: [] }; }
    if (/INSERT INTO muse_coop_audit/.test(sql)) { db.audit.push(p); return { rows: [] }; }
    return { rows: [] };
  };
  return { db, query: q, connect: async () => ({ query: q, release() {} }), end: async () => {} };
}

const url = process.env.MUSE_COOP_TEST_DATABASE_URL;
let admin, seq = 0;
async function realPool() {
  const parsed = new URL(url);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || !parsed.pathname.startsWith('/muse_coop_test')) {
    throw new Error('只能用本機的隔離測試資料庫');
  }
  const { Pool } = require('pg');
  admin = admin || new Pool({ connectionString: url, max: 1 });
  // 幾個測試檔會在同一個程序裡輪流跑，編號各自從 0 開始，所以加亂數
  const schema = `muse_coop_${process.pid}_${require('crypto').randomBytes(4).toString('hex')}_${++seq}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  return new Pool({ connectionString: url, max: 6, options: `-c search_path=${schema}` });
}
const backends = [['假資料庫', async () => fakePool()]];
if (url) backends.push(['真的 PostgreSQL', realPool]);
const closeAdmin = async () => { if (admin) await admin.end(); };

module.exports = { fakePool, backends, closeAdmin };
