'use strict';
/**
 * 中樞 MCP (看板 #1345): POST /api/aihankapps/hub/mcp — MCP Streamable HTTP (JSON-RPC 2.0).
 * Agents authenticate with their existing hub passcode; identity comes from the key, never from params.
 * The tool catalogue is pushed by the Mac (POST /mcp/tools, console identity only); calls are validated
 * against inputSchema, written to the job table, claimed by the Mac (POST /mcp/jobs/claim) and completed
 * by it (POST /mcp/jobs/:id/complete). The hub never connects into the Mac. Same idempotency key = one job.
 * Forbidden tools (payment, passwords/keys, deletion, production deploy, Timehut, arbitrary command/file,
 * password managers / keychains / browser password logins) are refused at registration, hidden from
 * tools/list, and refused again at tools/call.
 */
const crypto = require('crypto');
const mailbox = require('./aihankapps-hub-mailbox');

const PROTOCOL = '2025-03-26';
const SHORT_WAIT_MS = 25000;
const MAC_ONLINE_MS = 90000;
const FORBIDDEN = /付款|支付|payment|pay\b|密碼|password|金鑰|secret|token|credential|鑰匙圈|keychain|密碼管理|1password|bitwarden|lastpass|瀏覽器.*登入|browser.*password|刪|delete|remove|部署|deploy|拾光|timehut|任意指令|shell|exec|command|任意檔案|read_?file|write_?file/i;
const FIXED = [
    { name: 'job_status', description: '查工作：用工作代號看自己工作的進度與結果', inputSchema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'] } },
    { name: 'job_cancel', description: '取消工作：只能取消自己的工作', inputSchema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'] } },
    { name: 'want', description: '我想做…：用一句白話找最接近的工具，沒有就記成想要的工具', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
];

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_mcp_tools (
        name TEXT PRIMARY KEY, description TEXT NOT NULL, input_schema JSONB NOT NULL,
        queued BOOLEAN NOT NULL DEFAULT TRUE, per_hour INT NOT NULL DEFAULT 60, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_mcp_jobs (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, tool TEXT NOT NULL, args JSONB NOT NULL,
        idempotency_key TEXT, state TEXT NOT NULL DEFAULT 'queued', result JSONB, error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), claimed_at TIMESTAMPTZ, finished_at TIMESTAMPTZ)`,
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_hub_mcp_jobs_idem ON aihankapps_hub_mcp_jobs (owner, idempotency_key) WHERE idempotency_key IS NOT NULL',
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_mcp_log (
        id BIGSERIAL PRIMARY KEY, actor TEXT NOT NULL, tool TEXT NOT NULL, outcome TEXT NOT NULL,
        ms INT NOT NULL DEFAULT 0, detail TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_mcp_wants (
        id BIGSERIAL PRIMARY KEY, actor TEXT NOT NULL, text TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_mcp_state (
        id INT PRIMARY KEY, enabled BOOLEAN NOT NULL DEFAULT TRUE, mac_seen_at TIMESTAMPTZ)`,
    'INSERT INTO aihankapps_hub_mcp_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING',
];
const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
    if (!preparations.has(pool)) {
        const promise = (async () => { for (const sql of SCHEMA) await pool.query(sql); })()
            .catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}

const mask = value => {
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
    return text.length > 120 ? text.slice(0, 60) + '…[遮掉 ' + (text.length - 120) + ' 字]…' + text.slice(-20) : text;
};
const isForbidden = tool => FORBIDDEN.test((tool && tool.name) || '') || FORBIDDEN.test((tool && tool.description) || '');

function validateArgs(schema, args) {
    if (!schema || schema.type !== 'object') return null;
    if (!args || typeof args !== 'object' || Array.isArray(args)) return '參數必須是物件';
    for (const key of schema.required || []) if (!(key in args)) return '缺少必填參數 ' + key;
    for (const [key, spec] of Object.entries(schema.properties || {})) {
        if (!(key in args) || !spec || !spec.type) continue;
        const value = args[key];
        const ok = spec.type === 'string' ? typeof value === 'string'
            : spec.type === 'number' || spec.type === 'integer' ? typeof value === 'number'
            : spec.type === 'boolean' ? typeof value === 'boolean'
            : spec.type === 'array' ? Array.isArray(value)
            : spec.type === 'object' ? value && typeof value === 'object' && !Array.isArray(value) : true;
        if (!ok) return '參數 ' + key + ' 型別應為 ' + spec.type;
    }
    return null;
}

// Core logic over a store interface so tests run on fake data without a database.
function createCore(store, { now = () => Date.now(), waitMs = SHORT_WAIT_MS, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    async function log(actor, tool, outcome, started, detail) {
        try { await store.addLog({ actor, tool, outcome, ms: now() - started, detail: mask(detail) }); } catch (_) {}
    }
    async function registerTools(tools) {
        const accepted = [], refused = [];
        for (const tool of tools || []) {
            if (!tool || !/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name || '') || typeof tool.description !== 'string'
                || !tool.inputSchema || tool.inputSchema.type !== 'object' || isForbidden(tool)) { refused.push(tool && tool.name); continue; }
            await store.upsertTool({ name: tool.name, description: tool.description.slice(0, 500), inputSchema: tool.inputSchema,
                queued: tool.queued !== false, perHour: Math.max(1, Math.min(10000, tool.perHour || 60)) });
            accepted.push(tool.name);
        }
        await store.macSeen(now());
        return { accepted, refused };
    }
    async function listTools() {
        const tools = (await store.listTools()).filter(tool => !isForbidden(tool));
        return [...tools.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })), ...FIXED];
    }
    async function callTool(actor, name, args, idempotencyKey) {
        const started = now();
        const done = async (outcome, value) => { await log(actor, name, outcome, started, value); return value; };
        if (name === 'want') {
            const text = String((args && args.text) || '').slice(0, 300);
            if (!text) return done('bad_args', { isError: true, content: [{ type: 'text', text: '請給一句白話 text' }] });
            const tools = (await store.listTools()).filter(t => !isForbidden(t));
            const hit = tools.find(t => text.includes(t.name) || t.description.split(/[：:、，\s]/).some(w => w.length >= 2 && text.includes(w)));
            if (hit) return done('want_matched', { content: [{ type: 'text', text: '最接近的工具：' + hit.name + '（' + hit.description + '）範例參數：' + JSON.stringify(Object.fromEntries(Object.keys(hit.inputSchema.properties || {}).map(k => [k, '…']))) }] });
            await store.addWant(actor, text);
            return done('want_recorded', { content: [{ type: 'text', text: '目前沒有這種工具，已記成想要的工具，不會自己亂跑。' }] });
        }
        if (name === 'job_status' || name === 'job_cancel') {
            const job = await store.getJob(String((args && args.jobId) || ''));
            if (!job || job.owner !== actor) return done('not_found', { isError: true, content: [{ type: 'text', text: '找不到這件工作（只能看自己的）' }] });
            if (name === 'job_cancel' && job.state === 'queued') await store.updateJob(job.id, { state: 'cancelled', finishedAt: now() });
            const fresh = await store.getJob(job.id);
            return done('ok', { content: [{ type: 'text', text: JSON.stringify({ jobId: fresh.id, tool: fresh.tool, state: fresh.state, result: fresh.result ?? null, error: fresh.error ?? null }) }] });
        }
        const tool = await store.getTool(name);
        if (!tool || isForbidden(tool)) return done('forbidden_or_unknown', { isError: true, content: [{ type: 'text', text: '沒有這個工具，或此工具不允許（付款／密碼金鑰／刪除／部署／拾光／任意指令檔案／密碼管理員一律不做）' }] });
        const bad = validateArgs(tool.inputSchema, args || {});
        if (bad) return done('bad_args', { isError: true, content: [{ type: 'text', text: '參數不對：' + bad }] });
        const state = await store.getState();
        if (!state.enabled) return done('disabled', { isError: true, content: [{ type: 'text', text: '中樞 MCP 總開關已關閉，請等管理者打開再試（建議 10 分鐘後）' }] });
        if (!state.macSeenAt || now() - state.macSeenAt > MAC_ONLINE_MS)
            return done('mac_offline', { isError: true, content: [{ type: 'text', text: 'Mac 目前沒連線，請 5 分鐘後再試' }] });
        const recent = await store.countRecent(actor, name, now() - 3600000);
        if (recent >= tool.perHour) return done('rate_limited', { isError: true, content: [{ type: 'text', text: '超過每小時次數（' + tool.perHour + '），請 1 小時後再試' }] });
        const job = await store.createJob({ id: 'job-' + crypto.randomUUID(), owner: actor, tool: name, args: args || {}, idempotencyKey: idempotencyKey || null, createdAt: now() });
        if (!tool.queued) {
            const deadline = now() + waitMs;
            while (now() < deadline) {
                const fresh = await store.getJob(job.id);
                if (fresh.state === 'done') return done('ok', { content: [{ type: 'text', text: JSON.stringify(fresh.result ?? null) }] });
                if (fresh.state === 'failed' || fresh.state === 'cancelled')
                    return done('failed', { isError: true, content: [{ type: 'text', text: fresh.error || '工作失敗' }] });
                await sleep(Math.min(500, Math.max(1, deadline - now())));
            }
        }
        const ahead = await store.countAhead(job.id);
        return done('queued', { content: [{ type: 'text', text: JSON.stringify({ jobId: job.id, state: 'queued', ahead, etaSeconds: (ahead + 1) * 30, hint: '用 job_status 查進度' }) }] });
    }
    return { registerTools, listTools, callTool };
}

function pgStore(pool) {
    const job = row => row && ({ id: row.id, owner: row.owner, tool: row.tool, args: row.args, state: row.state,
        result: row.result, error: row.error, createdAt: row.created_at });
    return {
        async upsertTool(t) { await pool.query(
            `INSERT INTO aihankapps_hub_mcp_tools (name, description, input_schema, queued, per_hour) VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (name) DO UPDATE SET description=$2, input_schema=$3, queued=$4, per_hour=$5, updated_at=NOW()`,
            [t.name, t.description, JSON.stringify(t.inputSchema), t.queued, t.perHour]); },
        async listTools() { return (await pool.query('SELECT * FROM aihankapps_hub_mcp_tools ORDER BY name')).rows
            .map(r => ({ name: r.name, description: r.description, inputSchema: r.input_schema, queued: r.queued, perHour: r.per_hour })); },
        async getTool(name) { const r = (await pool.query('SELECT * FROM aihankapps_hub_mcp_tools WHERE name=$1', [name])).rows[0];
            return r && { name: r.name, description: r.description, inputSchema: r.input_schema, queued: r.queued, perHour: r.per_hour }; },
        async getState() { const r = (await pool.query('SELECT * FROM aihankapps_hub_mcp_state WHERE id=1')).rows[0] || {};
            return { enabled: r.enabled !== false, macSeenAt: r.mac_seen_at ? new Date(r.mac_seen_at).getTime() : null }; },
        async macSeen(at) { await pool.query('UPDATE aihankapps_hub_mcp_state SET mac_seen_at=$1 WHERE id=1', [new Date(at)]); },
        async countRecent(actor, tool, since) { return (await pool.query(
            'SELECT COUNT(*)::int AS n FROM aihankapps_hub_mcp_jobs WHERE owner=$1 AND tool=$2 AND created_at>=$3',
            [actor, tool, new Date(since)])).rows[0].n; },
        async createJob(j) {
            const rows = (await pool.query(
                `INSERT INTO aihankapps_hub_mcp_jobs (id, owner, tool, args, idempotency_key) VALUES ($1,$2,$3,$4,$5)
                 ON CONFLICT (owner, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING *`,
                [j.id, j.owner, j.tool, JSON.stringify(j.args), j.idempotencyKey])).rows;
            if (rows[0]) return job(rows[0]);
            return job((await pool.query('SELECT * FROM aihankapps_hub_mcp_jobs WHERE owner=$1 AND idempotency_key=$2',
                [j.owner, j.idempotencyKey])).rows[0]);
        },
        async getJob(id) { return job((await pool.query('SELECT * FROM aihankapps_hub_mcp_jobs WHERE id=$1', [id])).rows[0]); },
        async updateJob(id, patch) { await pool.query(
            'UPDATE aihankapps_hub_mcp_jobs SET state=COALESCE($2,state), result=COALESCE($3,result), error=COALESCE($4,error), finished_at=COALESCE($5,finished_at) WHERE id=$1',
            [id, patch.state || null, patch.result === undefined ? null : JSON.stringify(patch.result), patch.error || null,
             patch.finishedAt ? new Date(patch.finishedAt) : null]); },
        async countAhead(id) { return (await pool.query(
            `SELECT COUNT(*)::int AS n FROM aihankapps_hub_mcp_jobs WHERE state='queued'
             AND created_at < (SELECT created_at FROM aihankapps_hub_mcp_jobs WHERE id=$1)`, [id])).rows[0].n; },
        async addLog(entry) { await pool.query(
            'INSERT INTO aihankapps_hub_mcp_log (actor, tool, outcome, ms, detail) VALUES ($1,$2,$3,$4,$5)',
            [entry.actor, entry.tool, entry.outcome, entry.ms, entry.detail]); },
        async addWant(actor, text) { await pool.query('INSERT INTO aihankapps_hub_mcp_wants (actor, text) VALUES ($1,$2)', [actor, text]); },
    };
}

function mount(api, { getPool, secret, now } = {}) {
    const actorOf = req => mailbox.identify(secret, mailbox.bearer ? mailbox.bearer(req) : null)
        || (() => { const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || ''); return m && mailbox.identify(secret, m[1]); })();
    const core = () => createCore(pgStore(getPool()), { now });
    api.post('/mcp', async (req, res) => {
        const actor = actorOf(req);
        if (!actor) return res.status(401).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: '需要中樞金鑰' } });
        const body = req.body || {};
        const reply = result => res.json({ jsonrpc: '2.0', id: body.id ?? null, result });
        const fail = (code, message) => res.json({ jsonrpc: '2.0', id: body.id ?? null, error: { code, message } });
        try {
            await prepare(getPool());
            switch (body.method) {
                case 'initialize': return reply({ protocolVersion: PROTOCOL, capabilities: { tools: {} },
                    serverInfo: { name: 'aihankapps-hub-mcp', version: '1.0.0' } });
                case 'notifications/initialized': return res.status(202).end();
                case 'ping': return reply({});
                case 'tools/list': return reply({ tools: await core().listTools() });
                case 'tools/call': {
                    const params = body.params || {};
                    return reply(await core().callTool(actor, params.name, params.arguments || {},
                        params._meta && params._meta.idempotencyKey));
                }
                default: return fail(-32601, '不支援的方法 ' + body.method);
            }
        } catch (error) { return fail(-32603, '中樞忙碌，請稍後再試'); }
    });
    // Mac side (console identity): push catalogue, claim jobs, complete jobs. The hub never dials the Mac.
    const macOnly = (req, res, next) => actorOf(req) === 'console' ? next()
        : res.status(403).json({ success: false, error: '只有 Mac（console）能用' });
    api.post('/mcp/tools', macOnly, async (req, res) => {
        await prepare(getPool());
        res.json({ success: true, ...(await core().registerTools((req.body || {}).tools)) });
    });
    api.post('/mcp/jobs/claim', macOnly, async (req, res) => {
        const pool = getPool(); await prepare(pool);
        await pgStore(pool).macSeen(Date.now());
        const rows = (await pool.query(
            `UPDATE aihankapps_hub_mcp_jobs SET state='running', claimed_at=NOW()
             WHERE id = (SELECT id FROM aihankapps_hub_mcp_jobs WHERE state='queued' ORDER BY created_at LIMIT 1)
             RETURNING *`)).rows;
        res.json({ success: true, job: rows[0] ? { id: rows[0].id, tool: rows[0].tool, args: rows[0].args } : null });
    });
    api.post('/mcp/jobs/:id/complete', macOnly, async (req, res) => {
        const pool = getPool(); await prepare(pool);
        const { result, error } = req.body || {};
        await pgStore(pool).updateJob(req.params.id,
            { state: error ? 'failed' : 'done', result, error: error || null, finishedAt: Date.now() });
        res.json({ success: true });
    });
    api.get('/mcp/log', macOnly, async (req, res) => {
        const pool = getPool(); await prepare(pool);
        const rows = (await pool.query('SELECT actor, tool, outcome, ms, detail, created_at FROM aihankapps_hub_mcp_log ORDER BY id DESC LIMIT 100')).rows;
        res.json({ success: true, log: rows });
    });
}

module.exports = { mount, createCore, pgStore, prepare, validateArgs, isForbidden, mask, FIXED, PROTOCOL, SCHEMA };
