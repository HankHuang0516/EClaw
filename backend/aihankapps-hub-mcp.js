'use strict';
/**
 * 中樞 MCP (看板 #1345): POST /api/aihankapps/hub/mcp — MCP Streamable HTTP (JSON-RPC 2.0).
 * Identity comes from the hub passcode only. The Mac (console) pushes the full tool catalogue
 * (POST /mcp/tools; tools missing from the push are removed, a malformed push changes nothing),
 * claims jobs (POST /mcp/jobs/claim, FOR UPDATE SKIP LOCKED) and completes them
 * (POST /mcp/jobs/:id/complete, only from running). The hub never dials the Mac.
 * Forbidden tools (payment, passwords/keys, deletion, production deploy, Timehut, arbitrary
 * command/file, password managers / keychains / browser password logins) are refused at
 * registration (name, description and inputSchema), hidden from tools/list, and refused again
 * at tools/call and before claim.
 */
const crypto = require('crypto');
const mailbox = require('./aihankapps-hub-mailbox');

const PROTOCOL = '2025-03-26';
const SHORT_WAIT_MS = 25000;
const MAC_ONLINE_MS = 90000;
const CLAIM_TTL_MS = 10 * 60000;
const RESULT_MAX_BYTES = 64 * 1024;
const WAIT_PER_ACTOR = 2, WAIT_TOTAL = 20;
const FORBIDDEN = /付款|支付|payment|密碼|password|金鑰|secret|token|credential|鑰匙圈|keychain|密碼管理|1password|bitwarden|lastpass|瀏覽器.*登入|browser.*password|刪|delete|remove|部署|deploy|拾光|timehut|任意指令|shell|exec|任意檔案|read_?file|write_?file/i;
const FIXED = [
    { name: 'job_status', description: '查工作：用工作代號看自己工作的進度與結果', inputSchema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'] } },
    { name: 'job_cancel', description: '取消工作：只能取消自己排隊中的工作', inputSchema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'] } },
    { name: 'want', description: '我想做…：用一句白話找最接近的工具，沒有就記成想要的工具', inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 300 } }, required: ['text'] } },
];
const SCHEMA_KEYWORDS = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum',
    'minimum', 'maximum', 'minLength', 'maxLength', 'maxItems', 'description']);
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_mcp_tools (
        name TEXT PRIMARY KEY, description TEXT NOT NULL, input_schema JSONB NOT NULL,
        queued BOOLEAN NOT NULL DEFAULT TRUE, per_hour INT NOT NULL DEFAULT 60, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_mcp_jobs (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, tool TEXT NOT NULL, args JSONB NOT NULL,
        idempotency_key TEXT, state TEXT NOT NULL DEFAULT 'queued', result JSONB, error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), claimed_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, claim_deadline TIMESTAMPTZ)`,
    'ALTER TABLE aihankapps_hub_mcp_jobs ADD COLUMN IF NOT EXISTS claim_deadline TIMESTAMPTZ',
    'ALTER TABLE aihankapps_hub_mcp_jobs ADD COLUMN IF NOT EXISTS late_result TEXT',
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
function schemaText(schema) {
    if (!schema || typeof schema !== 'object') return '';
    let out = '';
    for (const [key, value] of Object.entries(schema)) {
        out += ' ' + key;
        if (key === 'enum' && Array.isArray(value)) out += ' ' + value.join(' ');
        else if (value && typeof value === 'object') out += schemaText(value);
        else if (key === 'description') out += ' ' + value;
    }
    return out;
}
const isForbidden = tool => FORBIDDEN.test((tool && tool.name) || '') || FORBIDDEN.test((tool && tool.description) || '')
    || FORBIDDEN.test(schemaText(tool && tool.inputSchema));
function schemaKnown(schema) {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return false;
    if (!['string', 'number', 'integer', 'boolean', 'array', 'object'].includes(schema.type)) return false;
    if (schema.type === 'array' && !schema.items) return false;
    for (const [key, value] of Object.entries(schema)) {
        if (!SCHEMA_KEYWORDS.has(key)) return false;
        if (key === 'properties') { for (const sub of Object.values(value || {})) if (!schemaKnown(sub)) return false; }
        if (key === 'items' && !schemaKnown(value)) return false;
    }
    return true;
}
function validateValue(spec, value, path) {
    if (!spec || !spec.type) return null;
    const bad = msg => path + ' ' + msg;
    if (spec.enum && !spec.enum.includes(value)) return bad('不在允許值內');
    switch (spec.type) {
        case 'string':
            if (typeof value !== 'string') return bad('型別應為 string');
            if (spec.minLength != null && value.length < spec.minLength) return bad('太短');
            if (spec.maxLength != null && value.length > spec.maxLength) return bad('太長');
            return null;
        case 'integer': if (!Number.isInteger(value)) return bad('型別應為 integer'); break;
        case 'number': if (typeof value !== 'number' || !Number.isFinite(value)) return bad('型別應為 number'); break;
        case 'boolean': return typeof value === 'boolean' ? null : bad('型別應為 boolean');
        case 'array': {
            if (!Array.isArray(value)) return bad('型別應為 array');
            if (spec.maxItems != null && value.length > spec.maxItems) return bad('項目太多');
            if (spec.items) for (let i = 0; i < value.length; i++) { const e = validateValue(spec.items, value[i], path + '[' + i + ']'); if (e) return e; }
            return null;
        }
        case 'object': return validateArgs(spec, value, path);
        default: return bad('schema 型別不支援 ' + spec.type);
    }
    if (spec.minimum != null && value < spec.minimum) return bad('小於最小值 ' + spec.minimum);
    if (spec.maximum != null && value > spec.maximum) return bad('大於最大值 ' + spec.maximum);
    return null;
}
function validateArgs(schema, args, path = '參數') {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return path + '必須是物件';
    const props = (schema && schema.properties) || {};
    for (const key of Object.keys(args)) if (!Object.hasOwn(props, key)) return '未知欄位 ' + key;
    for (const key of (schema && schema.required) || []) if (!Object.hasOwn(args, key)) return '缺少必填參數 ' + key;
    for (const [key, spec] of Object.entries(props))
        if (Object.hasOwn(args, key)) { const e = validateValue(spec, args[key], key); if (e) return e; }
    return null;
}
const stable = value => Array.isArray(value) ? '[' + value.map(stable).join(',') + ']'
    : value && typeof value === 'object'
        ? '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}'
        : JSON.stringify(value);
const jobView = job => ({ jobId: job.id, tool: job.tool, state: job.state, result: job.result ?? null, error: job.error ?? null,
    ...(job.lateResult ? { lateResult: '逾時後才收到：' + job.lateResult } : {}) });
const textResult = (text, isError) => ({ ...(isError ? { isError: true } : {}), content: [{ type: 'text', text }] });

function createCore(store, { now = () => Date.now(), waitMs = SHORT_WAIT_MS,
    sleep = ms => new Promise(r => setTimeout(r, ms)), waiters = { perActor: new Map(), total: 0 } } = {}) {
    async function log(actor, tool, outcome, started, jobId) {
        try { await store.addLog({ actor, tool, outcome, ms: now() - started, detail: jobId || '' }); } catch (_) {}
    }
    async function registerTools(tools) {
        if (!Array.isArray(tools)) return { ok: false, reason: 'tools 必須是陣列，整份不收，保留上一份' };
        const accepted = [], refused = [];
        for (const tool of tools) {
            if (!tool || !/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name || '') || typeof tool.description !== 'string'
                || !tool.inputSchema || tool.inputSchema.type !== 'object' || !schemaKnown(tool.inputSchema) || isForbidden(tool)) {
                refused.push(tool && tool.name); continue;
            }
            accepted.push({ name: tool.name, description: tool.description.slice(0, 500), inputSchema: tool.inputSchema,
                queued: tool.queued !== false, perHour: Math.max(1, Math.min(10000, tool.perHour || 60)) });
        }
        await store.replaceTools(accepted);          // full catalogue: missing tools are removed, one transaction
        await store.macSeen(now());
        return { ok: true, accepted: accepted.map(t => t.name), refused };
    }
    async function listTools() {
        const tools = (await store.listTools()).filter(tool => !isForbidden(tool));
        return [...tools.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })), ...FIXED];
    }
    async function callTool(actor, name, args, idempotencyKey) {
        const started = now();
        const done = async (outcome, value, jobId) => { await log(actor, name, outcome, started, jobId); return value; };
        if (idempotencyKey !== undefined && idempotencyKey !== null
            && (typeof idempotencyKey !== 'string' || idempotencyKey.length < 1 || idempotencyKey.length > 120))
            return done('bad_key', textResult('idempotencyKey 必須是 1～120 字的字串', true));
        if (name === 'want') {
            const text = String((args && args.text) || '').slice(0, 300);
            if (!text) return done('bad_args', textResult('請給一句白話 text', true));
            const tools = (await store.listTools()).filter(t => !isForbidden(t));
            const hit = tools.find(t => text.includes(t.name) || t.description.split(/[：:、，\s]/).some(w => w.length >= 2 && text.includes(w)));
            if (hit) return done('want_matched', textResult('最接近的工具：' + hit.name + '（' + hit.description + '）範例參數：'
                + JSON.stringify(Object.fromEntries(Object.keys(hit.inputSchema.properties || {}).map(k => [k, '…'])))));
            await store.addWant(actor, text);
            return done('want_recorded', textResult('目前沒有這種工具，已記成想要的工具，不會自己亂跑。'));
        }
        if (name === 'job_status' || name === 'job_cancel') {
            if (store.expireClaims) await store.expireClaims(now());
            const id = String((args && args.jobId) || '');
            if (name === 'job_cancel') {
                const cancelled = await store.cancelQueued(id, actor);   // one UPDATE ... WHERE state='queued'
                if (cancelled) return done('cancelled', textResult(JSON.stringify(jobView(cancelled))), id);
            }
            const job = await store.getJob(id);
            if (!job || job.owner !== actor) return done('not_found', textResult('找不到這件工作（只能看自己的）', true));
            if (name === 'job_cancel')
                return done('cancel_refused', textResult(job.state === 'running' ? '已經在做，取消不了' : '工作已是 ' + job.state + '，取消不了', true), id);
            return done('ok', textResult(JSON.stringify(jobView(job))), id);
        }
        const tool = await store.getTool(name);
        if (!tool || isForbidden(tool)) return done('forbidden_or_unknown',
            textResult('沒有這個工具，或此工具不允許（付款／密碼金鑰／刪除／部署／拾光／任意指令檔案／密碼管理員一律不做）', true));
        const bad = validateArgs(tool.inputSchema, args || {});
        if (bad) return done('bad_args', textResult('參數不對：' + bad, true));
        if (idempotencyKey) {                        // dedupe BEFORE rate limit; return the real state/result
            const prior = await store.findByKey(actor, idempotencyKey);
            if (prior) {
                if (prior.tool !== name || stable(prior.args) !== stable(args || {}))
                    return done('key_reused', textResult('同一把 idempotencyKey 已用在別的工具或參數，拒絕', true), prior.id);
                return done('deduped', textResult(JSON.stringify(jobView(prior))), prior.id);
            }
        }
        const state = await store.getState();
        if (!state.enabled) return done('disabled', textResult('中樞 MCP 總開關已關閉，600 秒後再試', true));
        if (!state.macSeenAt || now() - state.macSeenAt > MAC_ONLINE_MS)
            return done('mac_offline', textResult('Mac 目前沒連線，300 秒後再試', true));
        const recent = await store.countRecent(actor, name, now() - 3600000);
        if (recent >= tool.perHour) return done('rate_limited', textResult('超過每小時次數（' + tool.perHour + '），3600 秒後再試', true));
        const newId = 'job-' + crypto.randomUUID();
        const job = await store.createJob({ id: newId, owner: actor, tool: name,
            args: args || {}, idempotencyKey: idempotencyKey || null, createdAt: now() });
        if (job.id !== newId) {                    // lost the unique-index race: same compare, real state
            if (job.tool !== name || stable(job.args) !== stable(args || {}))
                return done('key_reused', textResult('同一把 idempotencyKey 已用在別的工具或參數，拒絕', true), job.id);
            return done('deduped', textResult(JSON.stringify(jobView(job))), job.id);
        }
        if (!tool.queued) {
            const mine = waiters.perActor.get(actor) || 0;
            if (mine < WAIT_PER_ACTOR && waiters.total < WAIT_TOTAL) {
                waiters.perActor.set(actor, mine + 1); waiters.total++;
                try {
                    const deadline = now() + waitMs;
                    while (now() < deadline) {
                        const fresh = await store.getJob(job.id);
                        if (fresh.state === 'done') return done('ok', textResult(JSON.stringify(fresh.result ?? null)), job.id);
                        if (fresh.state === 'failed' || fresh.state === 'cancelled')
                            return done('failed', textResult(fresh.error || '工作失敗', true), job.id);
                        await sleep(Math.min(500, Math.max(1, deadline - now())));
                    }
                } finally { waiters.perActor.set(actor, (waiters.perActor.get(actor) || 1) - 1); waiters.total--; }
            }
        }
        const ahead = await store.countAhead(job.id);
        return done('queued', textResult(JSON.stringify({ jobId: job.id, state: 'queued', ahead,
            etaSeconds: (ahead + 1) * 30, hint: '用 job_status 查進度' })), job.id);
    }
    return { registerTools, listTools, callTool };
}

function pgStore(pool) {
    const job = row => row && ({ id: row.id, owner: row.owner, tool: row.tool, args: row.args, state: row.state,
        result: row.result, error: row.error, lateResult: row.late_result || null, createdAt: row.created_at });
    const tool = row => row && ({ name: row.name, description: row.description, inputSchema: row.input_schema,
        queued: row.queued, perHour: row.per_hour });
    return {
        async replaceTools(tools) {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                await client.query('DELETE FROM aihankapps_hub_mcp_tools WHERE NOT (name = ANY($1))', [tools.map(t => t.name)]);
                for (const t of tools) await client.query(
                    `INSERT INTO aihankapps_hub_mcp_tools (name, description, input_schema, queued, per_hour) VALUES ($1,$2,$3,$4,$5)
                     ON CONFLICT (name) DO UPDATE SET description=$2, input_schema=$3, queued=$4, per_hour=$5, updated_at=NOW()`,
                    [t.name, t.description, JSON.stringify(t.inputSchema), t.queued, t.perHour]);
                await client.query('COMMIT');
            } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
        },
        async listTools() { return (await pool.query('SELECT * FROM aihankapps_hub_mcp_tools ORDER BY name')).rows.map(tool); },
        async getTool(name) { return tool((await pool.query('SELECT * FROM aihankapps_hub_mcp_tools WHERE name=$1', [name])).rows[0]); },
        async getState() { const r = (await pool.query('SELECT * FROM aihankapps_hub_mcp_state WHERE id=1')).rows[0] || {};
            return { enabled: r.enabled !== false, macSeenAt: r.mac_seen_at ? new Date(r.mac_seen_at).getTime() : null }; },
        async setEnabled(enabled) { await pool.query('UPDATE aihankapps_hub_mcp_state SET enabled=$1 WHERE id=1', [enabled]); },
        async macSeen(at) { await pool.query('UPDATE aihankapps_hub_mcp_state SET mac_seen_at=$1 WHERE id=1', [new Date(at)]); },
        async countRecent(actor, toolName, since) { return (await pool.query(
            'SELECT COUNT(*)::int AS n FROM aihankapps_hub_mcp_jobs WHERE owner=$1 AND tool=$2 AND created_at>=$3',
            [actor, toolName, new Date(since)])).rows[0].n; },
        async findByKey(actor, key) { return job((await pool.query(
            'SELECT * FROM aihankapps_hub_mcp_jobs WHERE owner=$1 AND idempotency_key=$2', [actor, key])).rows[0]); },
        async createJob(j) {
            const rows = (await pool.query(
                `INSERT INTO aihankapps_hub_mcp_jobs (id, owner, tool, args, idempotency_key) VALUES ($1,$2,$3,$4,$5)
                 ON CONFLICT (owner, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING *`,
                [j.id, j.owner, j.tool, JSON.stringify(j.args), j.idempotencyKey])).rows;
            return rows[0] ? job(rows[0]) : this.findByKey(j.owner, j.idempotencyKey);
        },
        async getJob(id) { return job((await pool.query('SELECT * FROM aihankapps_hub_mcp_jobs WHERE id=$1', [id])).rows[0]); },
        async cancelQueued(id, actor) { return job((await pool.query(
            `UPDATE aihankapps_hub_mcp_jobs SET state='cancelled', finished_at=NOW()
             WHERE id=$1 AND owner=$2 AND state='queued' RETURNING *`, [id, actor])).rows[0]); },
        async countAhead(id) { return (await pool.query(
            `SELECT COUNT(*)::int AS n FROM aihankapps_hub_mcp_jobs WHERE state='queued'
             AND created_at < (SELECT created_at FROM aihankapps_hub_mcp_jobs WHERE id=$1)`, [id])).rows[0].n; },
        async addLog(entry) {
            await pool.query('INSERT INTO aihankapps_hub_mcp_log (actor, tool, outcome, ms, detail) VALUES ($1,$2,$3,$4,$5)',
                [entry.actor, entry.tool, entry.outcome, entry.ms, entry.detail]);
            await pool.query('DELETE FROM aihankapps_hub_mcp_log WHERE id NOT IN (SELECT id FROM aihankapps_hub_mcp_log ORDER BY id DESC LIMIT 5000)');
        },
        async addWant(actor, text) {
            await pool.query('INSERT INTO aihankapps_hub_mcp_wants (actor, text) VALUES ($1,$2)', [actor, text]);
            await pool.query('DELETE FROM aihankapps_hub_mcp_wants WHERE id NOT IN (SELECT id FROM aihankapps_hub_mcp_wants ORDER BY id DESC LIMIT 5000)');
        },
        async expireClaims(nowMs) {
            await pool.query(
                `UPDATE aihankapps_hub_mcp_jobs SET state='failed', finished_at=NOW(),
                 error='Mac 中途斷線，不確定有沒有做完（不自動重做）'
                 WHERE state='running' AND claim_deadline < $1`, [new Date(nowMs)]);
            await pool.query(`DELETE FROM aihankapps_hub_mcp_jobs WHERE state IN ('done','failed','cancelled')
                AND finished_at < NOW() - INTERVAL '14 days'`);
        },
    };
}

const waiters = { perActor: new Map(), total: 0 };
function mount(api, { getPool, secret, now = () => Date.now() } = {}) {
    const actorOf = req => { const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '');
        return m && mailbox.identify(secret, m[1]); };
    const guard = work => async (req, res, next) => {
        try { return await work(req, res, next); }
        catch (_) { return res.status(503).json({ success: false, error: 'MCP_UNAVAILABLE', retryAfterSeconds: 30 }); }
    };
    const macOnly = (req, res, next) => actorOf(req) === 'console' ? next()
        : res.status(403).json({ success: false, error: '只有 Mac（console）能用' });
    const core = () => createCore(pgStore(getPool()), { now, waiters });

    api.get('/mcp', (req, res) => res.status(405).json({ success: false, error: 'MCP 只收 POST' }));
    api.post('/mcp', guard(async (req, res) => {
        const actor = actorOf(req);
        if (!actor) return res.status(401).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: '需要中樞金鑰' } });
        const body = req.body;
        if (!body || typeof body !== 'object' || Array.isArray(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string')
            return res.json({ jsonrpc: '2.0', id: (body && body.id) ?? null, error: { code: -32600, message: '不是合法的 JSON-RPC 2.0 請求' } });
        if (!Object.hasOwn(body, 'id')) return res.status(202).end();   // any notification
        const reply = result => res.json({ jsonrpc: '2.0', id: body.id, result });
        await prepare(getPool());
        switch (body.method) {
            case 'initialize': return reply({ protocolVersion: PROTOCOL, capabilities: { tools: {} },
                serverInfo: { name: 'aihankapps-hub-mcp', version: '1.0.0' } });
            case 'ping': return reply({});
            case 'tools/list': return reply({ tools: await core().listTools() });
            case 'tools/call': {
                const params = body.params || {};
                return reply(await core().callTool(actor, params.name, params.arguments || {},
                    params._meta && params._meta.idempotencyKey));
            }
            default: return res.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: '不支援的方法 ' + body.method } });
        }
    }));
    api.post('/mcp/tools', macOnly, guard(async (req, res) => {
        await prepare(getPool());
        const out = await core().registerTools((req.body || {}).tools);
        res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
    }));
    api.post('/mcp/switch', macOnly, guard(async (req, res) => {
        const pool = getPool(); await prepare(pool);
        const enabled = (req.body || {}).enabled === true;
        await pgStore(pool).setEnabled(enabled);
        res.json({ success: true, enabled });
    }));
    api.post('/mcp/jobs/claim', macOnly, guard(async (req, res) => {
        const pool = getPool(); await prepare(pool);
        const store = pgStore(pool);
        await store.macSeen(now());
        await store.expireClaims(now());
        if (!(await store.getState()).enabled) return res.json({ success: true, job: null, reason: '總開關已關閉，排隊工作留著不跑' });
        const rows = (await pool.query(
            `UPDATE aihankapps_hub_mcp_jobs SET state='running', claimed_at=NOW(), claim_deadline=$1
             WHERE state='queued' AND id = (SELECT id FROM aihankapps_hub_mcp_jobs
                 WHERE state='queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
             RETURNING *`, [new Date(now() + CLAIM_TTL_MS)])).rows;
        const claimed = rows[0];
        const claimedTool = claimed && await store.getTool(claimed.tool);
        if (claimed && (!claimedTool || isForbidden(claimedTool))) {
            await pool.query(`UPDATE aihankapps_hub_mcp_jobs SET state='failed', finished_at=NOW(),
                error=$2 WHERE id=$1`, [claimed.id, claimedTool ? '工具已被禁用，不執行' : '工具已下架']);
            return res.json({ success: true, job: null, reason: claimedTool ? '工具已被禁用' : '工具已下架' });
        }
        res.json({ success: true, job: claimed ? { id: claimed.id, tool: claimed.tool, args: claimed.args, owner: claimed.owner } : null });
    }));
    api.post('/mcp/jobs/:id/heartbeat', macOnly, guard(async (req, res) => {
        const pool = getPool(); await prepare(pool);
        await pgStore(pool).macSeen(now());
        await pgStore(pool).expireClaims(now());   // an overdue job is failed, a late heartbeat must not revive it
        const rows = (await pool.query(
            `UPDATE aihankapps_hub_mcp_jobs SET claim_deadline=$2 WHERE id=$1 AND state='running' RETURNING id`,
            [req.params.id, new Date(now() + CLAIM_TTL_MS)])).rows;
        if (!rows[0]) return res.status(409).json({ success: false, error: '這件工作不在執行中，不能延長期限' });
        res.json({ success: true, claimDeadline: new Date(now() + CLAIM_TTL_MS).toISOString() });
    }));
    api.post('/mcp/jobs/:id/complete', macOnly, guard(async (req, res) => {
        const pool = getPool(); await prepare(pool);
        const { result, error } = req.body || {};
        if (error !== undefined && error !== null && (typeof error !== 'string' || error.length > 2000))
            return res.status(400).json({ success: false, error: 'error 必須是最長 2000 字的字串' });
        if (result !== undefined && typeof result !== 'string')
            return res.status(400).json({ success: false, error: '結果只回文字；圖片和聲音檔附到看板卡，結果裡寫附件編號' });
        if (result !== undefined && Buffer.byteLength(result) > RESULT_MAX_BYTES)
            return res.status(413).json({ success: false, error: '結果超過 64 KB，拒收' });
        const rows = (await pool.query(
            `UPDATE aihankapps_hub_mcp_jobs SET state=$2, result=$3, error=$4, finished_at=NOW()
             WHERE id=$1 AND state='running' RETURNING id`,
            [req.params.id, error ? 'failed' : 'done', result === undefined ? null : JSON.stringify(result), error || null])).rows;
        if (!rows[0]) {
            const exists = (await pool.query('SELECT state FROM aihankapps_hub_mcp_jobs WHERE id=$1', [req.params.id])).rows[0];
            if (exists && exists.state === 'failed' && result !== undefined) {
                // Timed out, then the Mac came back with a result: keep state, record it so nobody redoes the job.
                await pool.query('UPDATE aihankapps_hub_mcp_jobs SET late_result=$2 WHERE id=$1', [req.params.id, result]);
                await pgStore(pool).addLog({ actor: 'console', tool: 'complete', outcome: 'late_result', ms: 0, detail: req.params.id });
            }
            return res.status(exists ? 409 : 404).json({ success: false,
                error: exists ? '工作已是 ' + exists.state + '，不能回寫' + (exists.state === 'failed' ? '（結果已記為逾時後才收到）' : '') : '工作編號不存在' });
        }
        res.json({ success: true });
    }));
    api.get('/mcp/log', macOnly, guard(async (req, res) => {
        const pool = getPool(); await prepare(pool);
        const rows = (await pool.query('SELECT actor, tool, outcome, ms, detail, created_at FROM aihankapps_hub_mcp_log ORDER BY id DESC LIMIT 100')).rows;
        res.json({ success: true, log: rows });
    }));
}
module.exports = { mount, createCore, pgStore, prepare, validateArgs, schemaKnown, isForbidden, mask, FIXED, PROTOCOL, SCHEMA };
