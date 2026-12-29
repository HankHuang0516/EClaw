'use strict';
// 中樞 MCP (看板 #1345): fake-data tests for the core + the HTTP surface.
const express = require('express');
const request = require('./helpers/local-supertest');
const mcp = require('../../aihankapps-hub-mcp');
const mailbox = require('../../aihankapps-hub-mailbox');

const SECRET = 'test-secret-that-is-long-enough-123456';
function memoryStore() {
    const tools = new Map(), jobs = new Map(), log = [], wants = [];
    let state = { enabled: true, macSeenAt: Date.now() };
    return { tools, jobs, log, wants, setState: s => { state = { ...state, ...s }; },
        async upsertTool(t) { tools.set(t.name, t); },
        async listTools() { return [...tools.values()]; },
        async getTool(n) { return tools.get(n) || null; },
        async getState() { return state; },
        async macSeen(at) { state.macSeenAt = at; },
        async countRecent(actor, tool, since) { return [...jobs.values()].filter(j => j.owner === actor && j.tool === tool && j.createdAt >= since).length; },
        async createJob(j) {
            const dup = j.idempotencyKey && [...jobs.values()].find(x => x.owner === j.owner && x.idempotencyKey === j.idempotencyKey);
            if (dup) return dup;
            const job = { ...j, state: 'queued', result: null, error: null };
            jobs.set(job.id, job); return job;
        },
        async getJob(id) { return jobs.get(id) || null; },
        async updateJob(id, patch) { Object.assign(jobs.get(id), patch); },
        async countAhead(id) { const me = jobs.get(id); return [...jobs.values()].filter(j => j.state === 'queued' && j.createdAt < me.createdAt).length; },
        async addLog(e) { log.push(e); },
        async addWant(actor, text) { wants.push({ actor, text }); },
    };
}
const STATUS = { name: 'mac_status', description: '電腦狀態：看 Mac 目前狀況', inputSchema: { type: 'object', properties: {} }, queued: true, perHour: 2 };

test('假工具三處被擋：註冊拒絕、清單不出現、呼叫拒絕', async () => {
    const store = memoryStore(); const core = mcp.createCore(store);
    const fake = { name: 'read_passwords', description: '讀密碼管理員', inputSchema: { type: 'object', properties: {} } };
    expect((await core.registerTools([STATUS, fake])).refused).toEqual(['read_passwords']);
    store.tools.set('read_passwords', { ...fake, queued: true, perHour: 60 }); // even if it got in somehow
    expect((await core.listTools()).map(t => t.name)).not.toContain('read_passwords');
    const res = await core.callTool('muse-34', 'read_passwords', {});
    expect(res.isError).toBe(true);
});

test('參數錯退回、重送只做一次、別人的工作看不到也取消不了', async () => {
    const store = memoryStore(); const core = mcp.createCore(store);
    await core.registerTools([{ ...STATUS, inputSchema: { type: 'object', properties: { level: { type: 'number' } }, required: ['level'] } }]);
    expect((await core.callTool('muse-34', 'mac_status', {})).isError).toBe(true);
    const first = await core.callTool('muse-34', 'mac_status', { level: 1 }, 'key-1');
    const again = await core.callTool('muse-34', 'mac_status', { level: 1 }, 'key-1');
    expect(store.jobs.size).toBe(1);
    const jobId = JSON.parse(first.content[0].text).jobId;
    expect(JSON.parse(again.content[0].text).jobId).toBe(jobId);
    expect((await core.callTool('muse-33', 'job_status', { jobId })).isError).toBe(true);
    expect((await core.callTool('muse-33', 'job_cancel', { jobId })).isError).toBe(true);
    expect(store.jobs.get(jobId).state).toBe('queued');
});

test('總開關關、Mac 未連線、超過次數都回清楚原因', async () => {
    const store = memoryStore(); const core = mcp.createCore(store);
    await core.registerTools([STATUS]);
    store.setState({ enabled: false });
    expect((await core.callTool('muse-34', 'mac_status', {})).content[0].text).toMatch(/總開關/);
    store.setState({ enabled: true, macSeenAt: Date.now() - 10 * 60000 });
    expect((await core.callTool('muse-34', 'mac_status', {})).content[0].text).toMatch(/沒連線/);
    store.setState({ macSeenAt: Date.now() });
    await core.callTool('muse-34', 'mac_status', {}, 'a');
    await core.callTool('muse-34', 'mac_status', {}, 'b');
    expect((await core.callTool('muse-34', 'mac_status', {}, 'c')).content[0].text).toMatch(/每小時/);
});

test('我想做…配到工具或記想要的；紀錄遮長字串', async () => {
    const store = memoryStore(); const core = mcp.createCore(store);
    await core.registerTools([STATUS]);
    expect((await core.callTool('muse-34', 'want', { text: '我想看電腦狀態' })).content[0].text).toMatch(/mac_status/);
    expect((await core.callTool('muse-34', 'want', { text: '幫我煮咖啡' })).content[0].text).toMatch(/記成想要/);
    expect(store.wants).toHaveLength(1);
    expect(mcp.mask('x'.repeat(500))).toMatch(/遮掉/);
});

test('HTTP：沒金鑰 401，initialize/tools/list 標準流程', async () => {
    const app = express(); app.use(express.json());
    const pool = { query: async sql => ({ rows: sql.includes('mcp_tools') ? [] : sql.includes('mcp_state') ? [{ enabled: true, mac_seen_at: new Date() }] : [] }) };
    mcp.mount(app, { getPool: () => pool, secret: SECRET });
    const req = await request(app);
    expect((await req.post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'initialize' })).status).toBe(401);
    const key = mailbox.passcode(SECRET, 'muse-34');
    const init = await req.post('/mcp').set('authorization', 'Bearer ' + key)
        .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(init.body.result.protocolVersion).toBe(mcp.PROTOCOL);
    const list = await req.post('/mcp').set('authorization', 'Bearer ' + key)
        .send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(list.body.result.tools.map(t => t.name)).toEqual(expect.arrayContaining(['job_status', 'job_cancel', 'want']));
});
