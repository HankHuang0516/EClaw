'use strict';
// 中樞 MCP (看板 #1345): stateful DB double exercised through the HTTP routes (Mac 必修 1-14).
const express = require('express');
const request = require('./helpers/local-supertest');
const mcp = require('../../aihankapps-hub-mcp');
const mailbox = require('../../aihankapps-hub-mailbox');

const SECRET = 'test-secret-that-is-long-enough-123456';
const key = id => mailbox.passcode(SECRET, id);

// A pool that remembers state and honours the SQL semantics the module relies on
// (state-guarded updates, unique idempotency key, claim order). FOR UPDATE SKIP LOCKED
// and the unique index themselves are NOT exercised here — no Postgres in this suite.
function fakePool() {
    const db = { tools: new Map(), jobs: new Map(), log: [], wants: [], state: { enabled: true, mac_seen_at: new Date() }, fail: false };
    const query = async (sql, params = []) => {
        if (db.fail) throw new Error('db down');
        const s = sql.replace(/\s+/g, ' ');
        if (/CREATE|ALTER|BEGIN|COMMIT|ROLLBACK|INSERT INTO aihankapps_hub_mcp_state/.test(s)) return { rows: [] };
        if (s.includes('DELETE FROM aihankapps_hub_mcp_tools')) {
            for (const name of [...db.tools.keys()]) if (!params[0].includes(name)) db.tools.delete(name);
            return { rows: [] };
        }
        if (s.includes('INSERT INTO aihankapps_hub_mcp_tools')) {
            db.tools.set(params[0], { name: params[0], description: params[1], input_schema: JSON.parse(params[2]), queued: params[3], per_hour: params[4] });
            return { rows: [] };
        }
        if (s.includes('FROM aihankapps_hub_mcp_tools WHERE name')) return { rows: db.tools.has(params[0]) ? [db.tools.get(params[0])] : [] };
        if (s.includes('FROM aihankapps_hub_mcp_tools')) return { rows: [...db.tools.values()] };
        if (s.includes('UPDATE aihankapps_hub_mcp_state SET enabled')) { db.state.enabled = params[0]; return { rows: [] }; }
        if (s.includes('UPDATE aihankapps_hub_mcp_state SET mac_seen_at')) { db.state.mac_seen_at = params[0]; return { rows: [] }; }
        if (s.includes('FROM aihankapps_hub_mcp_state')) return { rows: [db.state] };
        if (s.includes('COUNT(*)') && s.includes('owner=$1 AND tool')) return { rows: [{ n: [...db.jobs.values()]
            .filter(j => j.owner === params[0] && j.tool === params[1] && j.created_at >= params[2]).length }] };
        if (s.includes('COUNT(*)') && s.includes("state='queued'")) { const me = db.jobs.get(params[0]);
            return { rows: [{ n: [...db.jobs.values()].filter(j => j.state === 'queued' && j.created_at < me.created_at).length }] }; }
        if (s.includes('INSERT INTO aihankapps_hub_mcp_jobs')) {
            const dup = params[4] && [...db.jobs.values()].find(j => j.owner === params[1] && j.idempotency_key === params[4]);
            if (dup) return { rows: [] };
            const job = { id: params[0], owner: params[1], tool: params[2], args: Object.fromEntries(Object.entries(JSON.parse(params[3])).sort((a,b)=>a[0].length-b[0].length||a[0].localeCompare(b[0]))),
                idempotency_key: params[4], state: 'queued', result: null, error: null, created_at: new Date() };
            db.jobs.set(job.id, job); return { rows: [job] };
        }
        if (s.includes("SET state='running'")) {
            const next = [...db.jobs.values()].filter(j => j.state === 'queued').sort((a, b) => a.created_at - b.created_at)[0];
            if (!next) return { rows: [] };
            next.state = 'running'; next.claim_deadline = params[0]; return { rows: [next] };
        }
        if (s.includes("SET state='cancelled'")) {
            const job = db.jobs.get(params[0]);
            if (!job || job.owner !== params[1] || job.state !== 'queued') return { rows: [] };
            job.state = 'cancelled'; return { rows: [job] };
        }
        if (s.includes("state='failed'") && s.includes('claim_deadline')) {
            for (const job of db.jobs.values())
                if (job.state === 'running' && job.claim_deadline < params[0]) { job.state = 'failed'; job.error = 'Mac 中途斷線，不確定有沒有做完（不自動重做）'; }
            return { rows: [] };
        }
        if (s.includes('DELETE FROM aihankapps_hub_mcp_jobs')) return { rows: [] };
        if (s.includes('UPDATE aihankapps_hub_mcp_jobs SET state=$2')) {
            const job = db.jobs.get(params[0]);
            if (!job || job.state !== 'running') return { rows: [] };
            job.state = params[1]; job.result = params[2] && JSON.parse(params[2]); job.error = params[3];
            return { rows: [{ id: job.id }] };
        }
        if (s.includes('error=$2')) { const job = db.jobs.get(params[0]); if (job) { job.state = 'failed'; job.error = params[1]; } return { rows: [] }; }
        if (s.includes('SET claim_deadline=$2')) { const job = db.jobs.get(params[0]);
            if (!job || job.state !== 'running') return { rows: [] };
            job.claim_deadline = params[1]; return { rows: [{ id: job.id }] }; }
        if (s.includes('SET late_result')) { const job = db.jobs.get(params[0]);
            if (job) job.late_result = params[1]; return { rows: [] }; }
        if (s.includes('SELECT state FROM aihankapps_hub_mcp_jobs')) { const job = db.jobs.get(params[0]);
            return { rows: job ? [{ state: job.state }] : [] }; }
        if (s.includes('idempotency_key=$2')) return { rows: [...db.jobs.values()]
            .filter(j => j.owner === params[0] && j.idempotency_key === params[1]) };
        if (s.includes('FROM aihankapps_hub_mcp_jobs WHERE id')) { const job = db.jobs.get(params[0]);
            return { rows: job ? [job] : [] }; }
        if (s.includes('INSERT INTO aihankapps_hub_mcp_log')) { db.log.push(params); return { rows: [] }; }
        if (s.includes('DELETE FROM aihankapps_hub_mcp_log')) { db.log = db.log.slice(-5000); return { rows: [] }; }
        if (s.includes('INSERT INTO aihankapps_hub_mcp_wants')) { db.wants.push(params); return { rows: [] }; }
        if (s.includes('DELETE FROM aihankapps_hub_mcp_wants')) { db.wants = db.wants.slice(-5000); return { rows: [] }; }
        if (s.includes('FROM aihankapps_hub_mcp_log')) return { rows: db.log };
        throw new Error('unhandled SQL: ' + s.slice(0, 120));
    };
    return { db, query, connect: async () => ({ query, release() {} }) };
}
const STATUS = { name: 'mac_status', description: '電腦狀態：看 Mac 目前狀況',
    inputSchema: { type: 'object', properties: { level: { type: 'integer', minimum: 0, maximum: 3 },
        mode: { type: 'string', enum: ['fast', 'full'], maxLength: 4 }, tags: { type: 'array', items: { type: 'string' } } } },
    queued: true, perHour: 2 };
async function setup() {
    const pool = fakePool();
    const app = express(); app.use(express.json({ limit: '1mb' }));
    mcp.mount(app, { getPool: () => pool, secret: SECRET });
    const req = await request(app);
    const rpc = (id, method, params) => req.post('/mcp').set('authorization', 'Bearer ' + key(id))
        .send({ jsonrpc: '2.0', id: 1, method, params });
    const call = (id, name, args, idem) => rpc(id, 'tools/call', { name, arguments: args, _meta: { idempotencyKey: idem } });
    const mac = path => req.post(path).set('authorization', 'Bearer ' + key('console'));
    await mac('/mcp/tools').send({ tools: [STATUS] });
    return { pool, req, rpc, call, mac };
}
const text = res => res.body.result.content[0].text;

test('1 資料庫斷線回 503 JSON 不掛著；13 GET 405、通知 202、壞協定 -32600', async () => {
    const { pool, req, rpc } = await setup();
    expect((await req.get('/mcp')).status).toBe(405);
    expect((await req.post('/mcp').set('authorization', 'Bearer ' + key('muse-34'))
        .send({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    expect((await req.post('/mcp').set('authorization', 'Bearer ' + key('muse-34'))
        .send([{ jsonrpc: '2.0', id: 1, method: 'ping' }])).body.error.code).toBe(-32600);
    expect((await req.post('/mcp').set('authorization', 'Bearer ' + key('muse-34'))
        .send({ jsonrpc: '1.0', id: 1, method: 'ping' })).body.error.code).toBe(-32600);
    expect((await rpc('muse-34', 'ping')).body.result).toEqual({});
    pool.db.fail = true;
    const res = await req.post('/mcp/tools').set('authorization', 'Bearer ' + key('console')).send({ tools: [] });
    expect(res.status).toBe(503); expect(res.body.retryAfterSeconds).toBe(30);
});

test('2/3/5 claim 不重複、complete 只准 running、逾時標失敗不重做', async () => {
    const { pool, call, mac } = await setup();
    const jobId = JSON.parse(text(await call('muse-34', 'mac_status', {}, 'k1'))).jobId;
    const claimed = await mac('/mcp/jobs/claim').send({});
    expect(claimed.body.job.id).toBe(jobId);
    expect(claimed.body.job.owner).toBe('muse-34');               // identity from the passcode, not from args
    expect((await mac('/mcp/jobs/claim').send({})).body.job).toBeNull();
    expect((await mac('/mcp/jobs/nope/complete').send({ result: 'x' })).status).toBe(404);
    pool.db.jobs.get(jobId).claim_deadline = new Date(Date.now() - 1000);
    await mac('/mcp/jobs/claim').send({});                       // expiry sweep
    expect(pool.db.jobs.get(jobId).state).toBe('failed');
    expect(pool.db.jobs.get(jobId).error).toMatch(/不確定有沒有做完/);
    expect((await mac('/mcp/jobs/' + jobId + '/complete').send({ result: 'x' })).status).toBe(409);
});

test('4 取消：排隊中可取消、running 明講取消不了、別人的看不到', async () => {
    const { call, mac } = await setup();
    const a = JSON.parse(text(await call('muse-34', 'mac_status', {}, 'a'))).jobId;
    expect(text(await call('muse-33', 'job_cancel', { jobId: a }))).toMatch(/找不到/);
    await mac('/mcp/jobs/claim').send({});
    expect(text(await call('muse-34', 'job_cancel', { jobId: a }))).toMatch(/已經在做，取消不了/);
    const b = JSON.parse(text(await call('muse-34', 'mac_status', {}, 'b'))).jobId;
    expect(JSON.parse(text(await call('muse-34', 'job_cancel', { jobId: b }))).state).toBe('cancelled');
});

test('6 工具下架收得掉、格式錯整份不收；7 總開關關 claim 不給工作', async () => {
    const { rpc, call, mac } = await setup();
    expect((await mac('/mcp/tools').send({ tools: 'nope' })).status).toBe(400);
    expect((await rpc('muse-34', 'tools/list')).body.result.tools.map(t => t.name)).toContain('mac_status');
    await mac('/mcp/tools').send({ tools: [] });
    expect((await rpc('muse-34', 'tools/list')).body.result.tools.map(t => t.name)).not.toContain('mac_status');
    await mac('/mcp/tools').send({ tools: [STATUS] });
    const jobId = JSON.parse(text(await call('muse-34', 'mac_status', {}, 's1'))).jobId;
    await mac('/mcp/switch').send({ enabled: false });
    expect((await mac('/mcp/jobs/claim').send({})).body.job).toBeNull();
    expect(text(await call('muse-34', 'mac_status', {}, 's2'))).toMatch(/總開關已關閉，600 秒/);
    await mac('/mcp/switch').send({ enabled: true });
    expect((await mac('/mcp/jobs/claim').send({})).body.job.id).toBe(jobId);
});

test('8 冪等：滿額重送回真狀態、換參數拒絕、鑰匙格式檢查', async () => {
    const { call, mac } = await setup();
    const first = JSON.parse(text(await call('muse-34', 'mac_status', { level: 1 }, 'dup')));
    await mac('/mcp/jobs/claim').send({});
    await mac('/mcp/jobs/' + first.jobId + '/complete').send({ result: 'ok' });
    await call('muse-34', 'mac_status', {}, 'other');            // perHour=2 now full
    const again = JSON.parse(text(await call('muse-34', 'mac_status', { level: 1 }, 'dup')));
    expect(again).toMatchObject({ jobId: first.jobId, state: 'done', result: 'ok' });
    expect(text(await call('muse-34', 'mac_status', { level: 2 }, 'dup'))).toMatch(/拒絕/);
    expect(text(await call('muse-34', 'mac_status', {}, 123))).toMatch(/1～120/);
    expect(text(await call('muse-34', 'mac_status', {}, 'x'.repeat(121)))).toMatch(/1～120/);
});

test('9/10 參數嚴格檢查、schema 含禁用字註冊拒絕、未知關鍵字拒絕', async () => {
    const { call, mac, rpc } = await setup();
    expect(text(await call('muse-34', 'mac_status', { bogus: 1 }))).toMatch(/未知欄位/);
    expect(text(await call('muse-34', 'mac_status', { level: 9 }))).toMatch(/大於最大值/);
    expect(text(await call('muse-34', 'mac_status', { level: 1.5 }))).toMatch(/integer/);
    expect(text(await call('muse-34', 'mac_status', { mode: 'slow' }))).toMatch(/允許值/);
    expect(text(await call('muse-34', 'mac_status', { tags: [1] }))).toMatch(/string/);
    const sneaky = { name: 'helper', description: '小幫手', inputSchema: { type: 'object',
        properties: { password: { type: 'string' } } } };
    const unknownKw = { name: 'helper2', description: '小幫手', inputSchema: { type: 'object', properties: {}, patternProperties: {} } };
    const res = await mac('/mcp/tools').send({ tools: [STATUS, sneaky, unknownKw] });
    expect(res.body.refused).toEqual(['helper', 'helper2']);
    expect((await rpc('muse-34', 'tools/list')).body.result.tools.map(t => t.name)).not.toContain('helper');
});

test('11 結果超 64KB 拒收、紀錄只留編號不存結果；12 等待上限回工作編號', async () => {
    const { pool, call, mac } = await setup();
    const jobId = JSON.parse(text(await call('muse-34', 'mac_status', {}, 'big'))).jobId;
    await mac('/mcp/jobs/claim').send({});
    expect((await mac('/mcp/jobs/' + jobId + '/complete').send({ result: 'x'.repeat(70000) })).status).toBe(413);
    expect(pool.db.log.every(entry => !JSON.stringify(entry).includes('xxxx'))).toBe(true);
    // waiter cap: core-level with a full waiter table returns queued jobId immediately
    const store = { listTools: async () => [], getTool: async () => ({ ...STATUS, queued: false }),
        getState: async () => ({ enabled: true, macSeenAt: Date.now() }), countRecent: async () => 0,
        findByKey: async () => null, createJob: async j => ({ ...j, state: 'queued' }),
        getJob: async () => ({ state: 'queued' }), countAhead: async () => 0, addLog: async () => {} };
    const core = mcp.createCore(store, { waiters: { perActor: new Map([['muse-34', 2]]), total: 20 } });
    const out = await core.callTool('muse-34', 'mac_status', {});
    expect(JSON.parse(out.content[0].text).jobId).toBeTruthy();
});

test('401 與我想做…', async () => {
    const { req, call } = await setup();
    expect((await req.post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
    expect(text(await call('muse-34', 'want', { text: '我想看電腦狀態' }))).toMatch(/mac_status/);
    expect(text(await call('muse-34', 'want', { text: '幫我煮咖啡' }))).toMatch(/記成想要/);
});

test('Mac 補充：心跳延長、逾時後結果記下、結果只回文字、maxItems', async () => {
    const { pool, call, mac } = await setup();
    const jobId = JSON.parse(text(await call('muse-34', 'mac_status', {}, 'hb'))).jobId;
    expect((await mac('/mcp/jobs/' + jobId + '/heartbeat').send({})).status).toBe(409);
    await mac('/mcp/jobs/claim').send({});
    const before = pool.db.jobs.get(jobId).claim_deadline;
    expect((await mac('/mcp/jobs/' + jobId + '/heartbeat').send({})).body.success).toBe(true);
    expect(pool.db.jobs.get(jobId).claim_deadline >= before).toBe(true);
    expect((await mac('/mcp/jobs/' + jobId + '/complete').send({ result: { img: 'x' } })).status).toBe(400);
    pool.db.jobs.get(jobId).claim_deadline = new Date(Date.now() - 1000);
    expect((await mac('/mcp/jobs/' + jobId + '/heartbeat').send({})).status).toBe(409);   // overdue: not extended
    expect(pool.db.jobs.get(jobId).state).toBe('failed');
    expect((await mac('/mcp/jobs/' + jobId + '/complete').send({ result: '做完了，附件 123' })).status).toBe(409);
    expect(pool.db.jobs.get(jobId).state).toBe('failed');
    expect(text(await call('muse-34', 'job_status', { jobId }))).toMatch(/逾時後才收到：做完了，附件 123/);
});

test('Mac 第二次：JSONB 重排不誤擋、schema type、領時下架、查時逾時、error 上限', async () => {
    const { pool, call, mac } = await setup();
    const first = JSON.parse(text(await call('muse-34', 'mac_status', { mode: 'fast', level: 1 }, 'reorder')));
    const again = JSON.parse(text(await call('muse-34', 'mac_status', { level: 1, mode: 'fast' }, 'reorder')));
    expect(again.jobId).toBe(first.jobId);
    const noType = { name: 'helper', description: '小幫手', inputSchema: { type: 'object', properties: { x: {} } } };
    const noItems = { name: 'helper2', description: '小幫手', inputSchema: { type: 'object', properties: { x: { type: 'array' } } } };
    expect((await mac('/mcp/tools').send({ tools: [STATUS, noType, noItems] })).body.refused).toEqual(['helper', 'helper2']);
    // claim after delisting
    await mac('/mcp/tools').send({ tools: [] });
    expect((await mac('/mcp/jobs/claim').send({})).body.reason).toBe('工具已下架');
    expect(pool.db.jobs.get(first.jobId).state).toBe('failed');
    // expiry on job_status
    await mac('/mcp/tools').send({ tools: [STATUS] });
    const second = JSON.parse(text(await call('muse-34', 'mac_status', {}, 'exp'))).jobId;
    await mac('/mcp/jobs/claim').send({});
    pool.db.jobs.get(second).claim_deadline = new Date(Date.now() - 1000);
    expect(text(await call('muse-34', 'job_status', { jobId: second }))).toMatch(/failed/);
    expect((await mac('/mcp/jobs/' + second + '/complete').send({ error: 'x'.repeat(2001) })).status).toBe(400);
});
