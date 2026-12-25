'use strict';
// AI assistant: what goes along with a question, and what each kind of caller gets back.
const express = require('express');
const request = require('supertest');
const crypto = require('crypto');
const { newDb } = require('pg-mem');

const OWN = 'synthetic-device-secret-own', OTHER = 'synthetic-device-secret-other', BOT = 'synthetic-bot-secret-own';
const ADMIN = '11111111-1111-4111-8111-111111111111', MEMBER = '22222222-2222-4222-8222-222222222222', THIRD = '33333333-3333-4333-8333-333333333333';
const CONTEXT = `[Auto-injected device context]\nDevice ID: phone\nDevice Secret: ${OWN}\n\n`;
const ENV = ['CLAUDE_CLI_PROXY_URL', 'SUPPORT_API_KEY', 'ANTHROPIC_API_KEY', 'GITHUB_TOKEN'];
const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
const realFetch = global.fetch;
const wait = () => new Promise(resolve => setTimeout(resolve, 20));

let pool, server, user, devices, calls, reply, filed;
const base = () => ({ deviceId: 'phone', deviceSecret: OWN });
const chat = body => request(server).post('/api/ai-support/chat').send({ ...base(), history: [], ...body });
async function ask(body = {}) {
    const requestId = crypto.randomUUID();
    const res = await request(server).post('/api/ai-support/chat/submit').send({ ...base(), requestId, message: 'hello', history: [], ...body });
    expect(res.body).toMatchObject({ success: true, requestId });
    for (let i = 0; i < 100; i++) {
        const row = (await pool.query('SELECT * FROM ai_chat_requests WHERE id = $1', [requestId])).rows[0];
        if (['completed', 'failed'].includes(row.status)) return row;
        await wait();
    }
    throw new Error('not finished');
}
const to = part => calls.filter(c => c.url.includes(part));

beforeEach(async () => {
    jest.resetModules(); filed = [];
    jest.spyOn(global, 'setInterval').mockImplementation(() => ({ unref() {} }));
    for (const level of ['log', 'warn', 'error']) jest.spyOn(console, level).mockImplementation(() => {});
    for (const k of ENV) delete process.env[k];
    Object.assign(process.env, { CLAUDE_CLI_PROXY_URL: 'http://proxy.test', SUPPORT_API_KEY: 'synthetic', GITHUB_TOKEN: 'synthetic' });
    user = null; calls = []; reply = { response: 'an answer', actions: null };
    devices = {
        phone: { deviceSecret: OWN, lastPlatform: 'android', appVersion: '1.0', entities: { 0: { isBound: true, name: 'Mine', botSecret: BOT } } },
        other: { deviceSecret: OTHER, entities: { 0: { isBound: true, name: 'Theirs' } } },
    };
    global.fetch = jest.fn(async (url, options = {}) => {
        const body = options.body ? JSON.parse(options.body) : null;
        calls.push({ url: String(url), method: options.method || 'GET', body });
        if (String(url).includes('api.github.com')) return { ok: true, status: 200, json: async () => ({ html_url: 'https://github.test/1', number: 1 }), text: async () => '' };
        if (String(url).includes('api.anthropic.com')) return { ok: true, status: 200, json: async () => reply.anthropic.shift() };
        if (String(url).endsWith('/health')) return { ok: true, status: 200, json: async () => ({ detail: 'internal' }) };
        if (String(url).includes('stream=1')) return { ok: true, status: 200, body: new Response(JSON.stringify({ type: 'complete', ...reply }) + '\n').body };
        return { ok: true, status: 200, json: async () => reply };
    });
    const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg();
    const db = new Pool();
    // pg-mem has no "NOW() - INTERVAL": the log table is answered here, by device like the real one.
    pool = { query: async (sql, params) => (!/FROM server_logs/.test(sql) ? db.query(sql, params) : {
        rows: [{ level: 'error', category: 'bind', message: 'log of ' + params[0], entity_id: 0, metadata: { given: devices[params[0]].deviceSecret, targetDeviceId: 'the other end' }, created_at: new Date() }] }) };
    await pool.query('CREATE TABLE user_accounts (id TEXT PRIMARY KEY, email TEXT, device_id TEXT, device_secret TEXT, is_admin BOOLEAN, created_at TIMESTAMP)');
    for (const [id, email, device, secret, isAdmin] of [[ADMIN, 'admin@example.test', null, null, true], [MEMBER, 'member@example.test', 'phone', OWN, false], [THIRD, 'third@example.test', 'other', OTHER, false]]) {
        await pool.query('INSERT INTO user_accounts VALUES ($1, $2, $3, $4, $5, NOW())', [id, email, device, secret, isAdmin]);
    }
    const module_ = require('../../ai-support')(devices, pool, { serverLog: () => {}, getWebhookFixInstructions: () => '', feedbackModule: {
        captureLogSnapshot: async () => null, captureDeviceState: () => null, saveFeedback: async (_, f) => { filed.push(f.message); return { id: 42 }; },
        createGithubIssue: async () => null, getFeedbackById: async () => null, updateFeedback: async () => {},
    } });
    module_.initSupportTable();
    await wait();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { if (user) req.user = { ...user }; next(); });
    app.use('/api/ai-support', module_.router);
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
});
afterEach(async () => {
    await new Promise(resolve => server.close(resolve));
    jest.restoreAllMocks();
    global.fetch = realFetch;
    for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

describe('issue handling by caller', () => {
    test('chat: a device session gets an ordinary answer', async () => {
        const res = await chat({ message: 'please close issue #12' });
        expect(res.body.response).toBe('an answer');
        expect(to('api.github.com')).toEqual([]);
    });
    test('chat: a member account gets an ordinary answer', async () => {
        user = { userId: MEMBER, deviceId: 'phone' };
        expect((await chat({ message: '#12 請關閉' })).body.response).toBe('an answer');
        expect(to('api.github.com')).toEqual([]);
    });
    test('chat: an administrator account closes it, as before', async () => {
        user = { userId: ADMIN };
        expect((await chat({ message: 'close issue #12' })).body.response).toContain('has been closed');
        expect(to('/issues/12').some(c => c.method === 'PATCH')).toBe(true);
    });
    test.each([['chat', async () => (await chat({ message: 'hi' })).body.response], ['submit', async () => (await ask()).response]])(
        '%s: a proposed close is left to an administrator', async (_name, run) => {
            reply.actions = [{ type: 'close_issue', issue_number: 12, comment: 'x' }];
            expect(await run()).toContain('was not closed');
            expect(to('api.github.com')).toEqual([]);
            user = { userId: ADMIN };
            expect(await run()).toContain('closed');
            expect(to('/issues/12').some(c => c.method === 'PATCH')).toBe(true);
        });
    test('a problem report is still filed for everyone', async () => {
        reply.actions = [{ type: 'create_issue', title: 'A bug', body: 'text' }];
        expect((await ask()).response).toContain('Feedback #42 recorded');
        expect(filed).toEqual(['A bug\n\ntext']);
    });
});

describe('request content', () => {
    const body = { message: `${CONTEXT}How do I bind? ${BOT}`, history: [{ role: 'user', content: `mine is ${OWN}` }] };
    test('submit: the stored row and the forwarded request hold the question and the device id only', async () => {
        const row = await ask(body);
        expect(row.message).toContain('Device ID: phone');
        expect(row.message).toContain('How do I bind?');
        expect(row.device_context).toMatchObject({ deviceId: 'phone', role: 'user' });
        const sent = to('proxy.test')[0].body;
        expect(sent.device_context.diagnostics.recentErrors[0].message).toBe('log of phone');
        expect(JSON.stringify(sent)).not.toContain('the other end');
        for (const text of [JSON.stringify(row), JSON.stringify(sent)]) for (const value of [OWN, BOT]) expect(text).not.toContain(value);
    });
    test('chat: the forwarded request too', async () => {
        await chat(body);
        const sent = JSON.stringify(to('proxy.test')[0].body);
        expect(sent).toContain('How do I bind?');
        for (const value of [OWN, BOT]) expect(sent).not.toContain(value);
    });
    test('direct API: the forwarded request too, in both routes', async () => {
        process.env.ANTHROPIC_API_KEY = 'synthetic';
        const text = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'fine' }] };
        reply.anthropic = [text, text];
        expect((await ask(body)).response).toBe('fine');
        expect((await chat(body)).body.response).toBe('fine');
        const sent = to('api.anthropic.com');
        expect(sent).toHaveLength(2);
        for (const call of sent) {
            expect(call.body.system).toContain('Device ID: phone');
            for (const value of [OWN, BOT]) expect(JSON.stringify(call.body)).not.toContain(value);
        }
    });
    test('binding analysis: the forwarded request and the answer', async () => {
        const send = () => request(server).post('/api/ai-support/binding').send({ deviceId: 'list', entityId: 0, botSecret: BOT, problem_description: `odd ${BOT}` });
        devices.list = { deviceSecret: OWN, entities: [{ isBound: true, botSecret: BOT }] };
        await send();
        expect(to('/analyze')[0].body.problem_description).toBe('odd [hidden]');
        global.fetch = jest.fn(async () => { throw new Error('connect http://proxy.test'); });
        const res = await send();
        expect(res.body).toMatchObject({ success: true, source: 'fallback' });
        expect(JSON.stringify(res.body)).not.toContain('proxy.test');
    });
});

describe('assistant tools', () => {
    const use = async input => {
        process.env.ANTHROPIC_API_KEY = 'synthetic';
        reply.anthropic = [{ stop_reason: 'tool_use', content: Object.entries(input).map(([name, value], i) => ({ type: 'tool_use', id: 't' + i, name, input: value })) },
            { stop_reason: 'end_turn', content: [{ type: 'text', text: 'fine' }] }];
        await ask();
        return to('api.anthropic.com')[1].body.messages.at(-1).content.map(c => JSON.parse(c.content));
    };
    test('describe the device and account of the conversation', async () => {
        const [device, logs, account] = await use({ lookup_device: { device_id: 'phone' }, query_device_logs: { device_id: 'phone' }, lookup_user_by_email: { email: 'member@example.test' } });
        expect(device).toMatchObject({ found: true, platform: 'android', entities: [{ name: 'Mine' }] });
        expect(logs).toMatchObject({ found: true, logs: [{ message: 'log of phone' }] });
        expect(JSON.stringify(logs)).not.toContain('the other end');
        expect(account).toMatchObject({ found: true, deviceId: 'phone' });
        expect(JSON.stringify([device, logs, account])).not.toContain(OWN);
        expect(JSON.stringify([device, account])).not.toContain('deviceSecret');
    });
    test('answer the same for any other device or account, whether it exists or not', async () => {
        const known = await use({ lookup_device: { device_id: 'other' }, query_device_logs: { device_id: 'other' }, lookup_user_by_email: { email: 'third@example.test' } });
        calls = [];
        const unknown = await use({ lookup_device: { device_id: 'nope' }, query_device_logs: { device_id: 'nope' }, lookup_user_by_email: { email: 'nope@example.test' } });
        expect(known).toEqual(unknown);
        for (const result of known) expect(result.found).toBe(false);
    });
    test('the close tool is offered to administrators', async () => {
        process.env.ANTHROPIC_API_KEY = 'synthetic';
        const offered = async () => {
            calls = [];
            reply.anthropic = [{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'fine' }] }];
            await ask();
            return to('api.anthropic.com')[0].body.tools.map(t => t.name);
        };
        expect(await offered()).not.toContain('close_github_issue');
        user = { userId: ADMIN };
        expect(await offered()).toContain('close_github_issue');
    });
});

describe('proxy status', () => {
    const status = () => request(server).get('/api/ai-support/proxy-status');
    test('general state without an administrator session', async () => {
        for (const who of [null, { userId: MEMBER, deviceId: 'phone' }, { deviceId: 'phone' }]) {
            user = who;
            const res = await status();
            expect([res.status, res.body]).toEqual([200, { connectivity: 'ok' }]);
        }
        delete process.env.CLAUDE_CLI_PROXY_URL;
        expect((await status()).body).toEqual({ connectivity: 'not_configured' });
    });
    test('details for an administrator, as before', async () => {
        user = { userId: ADMIN };
        expect((await status()).body).toMatchObject({ connectivity: 'ok', proxy_url: 'http://proxy.test', api_key_set: true, http_status: 200, health: { detail: 'internal' } });
    });
});

describe('error text of the older assistant', () => {
    const RAW = 'Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access';
    test('never reaches the chat: the person reads one sentence in their language', async () => {
        reply = { response: RAW };
        const row = await ask({ message: '你好' });
        expect(row).toMatchObject({ status: 'failed', response: null });
        expect(row.error).toMatch(/^抱歉，AI 助理現在沒辦法回答/);
        expect((await ask({ message: 'how do I bind a bot?' })).error).toMatch(/^Sorry, the AI assistant cannot answer right now/);
        const direct = await chat({ message: '你好' });
        expect(direct.body.response).toMatch(/^抱歉，AI 助理現在沒辦法回答/);
        expect(JSON.stringify([row, direct.body])).not.toMatch(/organization|Anthropic/);
    });
    test('nor a diagnosis, wherever it stands', async () => {
        for (const answer of [{ diagnosis: RAW }, { diagnosis: 'fine', suggested_steps: ['ok', RAW] }, { diagnosis: 'fine', is_error: true }]) {
            reply = answer;
            const res = await request(server).post('/api/ai-support/admin-chat').send({ message: '壞掉了' });
            expect(res.body).toMatchObject({ source: 'fallback', debug: { reason: 'proxy_error' } });
            expect(res.body.diagnosis).toMatch(/^抱歉，AI 助理現在沒辦法回答/);
            expect(JSON.stringify(res.body)).not.toMatch(/organization|proxy\.test/);
        }
    });
});
