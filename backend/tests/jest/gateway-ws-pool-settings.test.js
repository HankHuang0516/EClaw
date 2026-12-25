/**
 * WebSocket connection pool: one connection per address and connection settings.
 * Runs the pool code from index.js against a real local WebSocket server.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const WebSocket = require('ws');

const index = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
const poolSource = index.slice(index.indexOf('const wsConnectionPool = new Map()'), index.indexOf('/**\n * Helper: Authenticated fetch to an OpenClaw gateway.'));
const TTL_LINE = 'const WS_POOL_TTL = 120000;';
const until = async (check) => {
    for (let i = 0; i < 200; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error('timed out: ' + check);
};

let server;
let seen;     // one entry per connection the server got
let refuse;   // settings the server refuses
let silent;   // requests get no answer

beforeEach(async () => {
    seen = []; refuse = () => false; silent = false;
    server = new WebSocket.Server({ port: 0, host: '127.0.0.1' });
    server.on('connection', (ws, req) => {
        const entry = { ws, basic: Buffer.from(req.headers.authorization.slice(6), 'base64').toString(), requests: 0, closed: false };
        seen.push(entry);
        ws.on('close', () => { entry.closed = true; });
        ws.on('message', (raw) => {
            const msg = JSON.parse(raw);
            if (msg.method === 'connect') {
                entry.auth = msg.params.auth;
                const no = refuse(entry.auth);
                return ws.send(JSON.stringify({ type: 'res', id: msg.id, ok: !no, error: no ? { message: 'refused' } : undefined }));
            }
            entry.requests++;
            if (!silent) ws.send(JSON.stringify({ type: 'res', id: msg.id, ok: true, payload: { connection: seen.indexOf(entry) } }));
        });
    });
    await new Promise((resolve) => server.on('listening', resolve));
});
afterEach(async () => {
    server.clients.forEach((c) => c.terminate());
    await new Promise((resolve) => server.close(resolve));
});

function openPool({ idleMs = 120000 } = {}) {
    const printed = [];
    const print = (...args) => printed.push(args.join(' '));
    const timers = new Set();
    const context = {
        WebSocket, URL, Buffer, crypto, Date, Math, JSON, Map, Promise, Error,
        setTimeout: (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; },
        clearTimeout: (t) => { timers.delete(t); clearTimeout(t); },
        console: { log: print, error: print, warn: print }, serverLog: (...args) => print(JSON.stringify(args)),
    };
    vm.createContext(context);
    vm.runInContext(poolSource.replace(TTL_LINE, `const WS_POOL_TTL = ${idleMs};`) + '\nthis.api = { gatewayWsFetch, wsConnectionPool };', context);
    const { gatewayWsFetch, wsConnectionPool: pool } = context.api;
    const call = async (settings = {}, timeout = 1000) => {
        const { token = 'token-1', user = 'user-1', password = 'password-1' } = settings;
        const res = await gatewayWsFetch(`http://127.0.0.1:${server.address().port}/tools/invoke`, token, { tool: 'sessions_list' },
            { setupUsername: user, setupPassword: password, timeout });
        const text = await res.text();
        return { status: res.status, text, connection: res.ok ? JSON.parse(text).connection : null };
    };
    return { call, pool, printed, timers };
}

describe('gateway WebSocket pool is keyed by address and connection settings', () => {
    test('different settings are different connections', async () => {
        const { call, pool } = openPool();
        const variants = [{}, { token: 'token-2' }, { user: 'user-2' }, { password: 'password-2' }];
        const used = [];
        for (const settings of variants) used.push((await call(settings)).connection);
        expect(used).toEqual([0, 1, 2, 3]);
        expect(seen.map((s) => [s.auth.token, s.basic])).toEqual([
            ['token-1', 'user-1:password-1'], ['token-2', 'user-1:password-1'], ['token-1', 'user-2:password-1'], ['token-1', 'user-1:password-2'],
        ]);
        expect(pool.size).toBe(4);
    });

    test('the same settings keep using the same connection', async () => {
        const { call, pool } = openPool();
        const used = [];
        for (const settings of [{}, { token: 'token-2' }, {}, { token: 'token-2' }, {}]) used.push((await call(settings)).connection);
        expect(used).toEqual([0, 1, 0, 1, 0]);
        expect(seen).toHaveLength(2);
        expect(pool.size).toBe(2);
    });

    test('a refused connection is an error and is not kept', async () => {
        refuse = (auth) => auth.password !== 'password-1';
        const { call, pool } = openPool();
        expect((await call({ password: 'password-2' })).status).toBe(502);
        expect(pool.size).toBe(0);
        expect((await call()).status).toBe(200);
    });

    test('every connection closes after it has been idle, and the next call opens a new one', async () => {
        const { call, pool, timers } = openPool({ idleMs: 60 });
        await call();
        await call({ token: 'token-2' });
        await until(() => seen.length === 2 && seen.every((s) => s.closed));
        expect(pool.size).toBe(0);
        expect(timers.size).toBe(0);
        expect((await call()).connection).toBe(2);
        expect(index).toContain(TTL_LINE);
    });

    test('when the other side hangs up, waiting requests end and the entry is gone', async () => {
        const { call, pool, timers } = openPool();
        await call();
        silent = true;
        const waiting = call({}, 2000);
        await until(() => seen[0].requests === 2);
        const at = Date.now();
        seen[0].ws.close();
        expect((await waiting).status).toBe(502);
        expect(Date.now() - at).toBeLessThan(1500);
        expect(pool.size).toBe(0);
        expect(timers.size).toBe(0);
        silent = false;
        expect((await call()).connection).toBe(1);
    });

    test('two opened at once: one closing leaves the other in place', async () => {
        const { call, pool } = openPool({ idleMs: 600 });
        await Promise.all([call(), call()]);
        expect(seen).toHaveLength(2);
        const kept = (await call()).connection;
        seen[1 - kept].ws.close();
        await until(() => seen[1 - kept].closed);
        await new Promise((r) => setTimeout(r, 50));
        expect(pool.size).toBe(1);
        expect((await call()).connection).toBe(kept);
        expect(seen).toHaveLength(2);
    });

    test('two opened at once both close on their own when idle', async () => {
        const { call, pool, timers } = openPool({ idleMs: 60 });
        await Promise.all([call(), call()]);
        await until(() => seen.length === 2 && seen.every((s) => s.closed));
        expect(pool.size).toBe(0);
        expect(timers.size).toBe(0);
    });

    test('neither the pool nor the log shows the settings, and the log does not show the key', async () => {
        const { call, pool, printed } = openPool({ idleMs: 60 });
        await call();
        const [key] = [...pool.keys()];
        expect(key).toMatch(/^ws:\/\/127\.0\.0\.1:\d+#[0-9a-f]{64}$/);
        await until(() => seen[0].closed);
        const log = printed.join('\n');
        expect(log).toMatch(/\[GatewayWS\] Closed connection to ws:/);
        expect(log).not.toContain(key.split('#')[1]);
        expect(key + log).not.toMatch(/token-1|user-1|password-1/);
    });
});
