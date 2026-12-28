/* global describe, test, expect, jest, beforeAll, beforeEach, afterAll */
'use strict';
// 交件暫存 /drops. Synthetic, no network. The same cases run on an in-memory pool (CI) and, when asked for, on a
// disposable local PostgreSQL: HUB_QA_TEST_POSTGRES_BIN=/path/to/postgres/bin jest --runTestsByPath <this file>
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { execFileSync } = require('child_process');
const express = require('express');
const request = require('./helpers/local-supertest');
const drops = require('../../aihankapps-hub-drops');
const mailbox = require('../../aihankapps-hub-mailbox');

const SECRET = 'fake-only-secret-for-drops-in-tests';
const API = '/api/aihankapps/hub/drops/';
const HOUR = 3600000;
const bearer = actor => ({ Authorization: 'Bearer ' + mailbox.passcode(SECRET, actor, '1') });
const jpeg = (body = 'x') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(body)]);

// Answers only the statements the module sends.
function fakePool() {
    let rows = [], next = 1;
    const fresh = r => r.created_at.getTime() > Date.now() - 24 * HOUR;
    const query = async (sql, v = []) => {
        if (/^\s*(CREATE|SET|BEGIN|COMMIT|ROLLBACK)/.test(sql) || sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.startsWith('DELETE')) { const before = rows.length; rows = sql.includes('created_at <=') ? rows.filter(fresh) : rows.filter(r => !(r.batch === v[0] && v[1].some((id, i) => id === r.id && v[2][i] === r.sha256))); return { rowCount: before - rows.length, rows: [] }; }
        if (sql.includes('COUNT(*)')) {
            const others = rows.filter(r => !(r.batch === v[0] && r.sender === v[1] && r.filename === v[2])), mine = others.filter(r => r.batch === v[0]);
            const sum = list => list.reduce((s, r) => s + r.size, 0);
            return { rows: [{ total: sum(others), n: mine.length, batch_total: sum(mine) }] };
        }
        if (sql.startsWith('INSERT')) {
            const [batch, sender, filename, mime, size, sha256, data] = v;
            let row = rows.find(r => r.batch === batch && r.sender === sender && r.filename === filename);
            if (!row) { row = { id: next++, batch, sender, filename }; rows.push(row); }
            Object.assign(row, { mime, size, sha256, data, created_at: new Date() });
            return { rows: [row] };
        }
        if (sql.includes('AND id = $2')) return { rows: rows.filter(r => r.batch === v[0] && r.id === v[1] && fresh(r)) };
        if (sql.startsWith('SELECT id')) return { rows: rows.filter(r => r.batch === v[0] && fresh(r)) };
        throw new Error('unexpected statement ' + sql.slice(0, 60));
    };
    return { query, connect: async () => ({ query, release: () => {} }), age: async hours => { for (const r of rows) r.created_at = new Date(Date.now() - hours * HOUR); },
        sizeAll: async size => { for (const r of rows) r.size = size; }, count: async () => rows.length };
}

const bin = process.env.HUB_QA_TEST_POSTGRES_BIN;
function realPool() {
    const { Pool } = require('pg');
    let dir, owner, port;
    const pg = (name, args) => execFileSync(path.join(bin, name), args, { stdio: 'pipe', timeout: 20000, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } });
    return {
        async start() {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-drops-pg-'));
            port = await new Promise((resolve, reject) => { const s = net.createServer(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
            pg('initdb', ['-D', dir + '/data', '-A', 'trust', '-U', 'drops_test', '--no-locale', '--encoding=UTF8']);
            pg('pg_ctl', ['-D', dir + '/data', '-l', dir + '/log', '-o', `-h 127.0.0.1 -p ${port} -k "" -F`, '-w', 'start']);
        },
        async fresh() {
            if (owner) await owner.end();
            owner = new Pool({ host: '127.0.0.1', port, user: 'drops_test', password: '', database: 'postgres' });
            await owner.query('DROP TABLE IF EXISTS ' + drops.TABLE);
            const pool = owner;
            await drops.prepare(pool);
            return Object.assign(pool, { age: h => pool.query(`UPDATE ${drops.TABLE} SET created_at = NOW() - ($1 || ' hours')::interval`, [h]),
                sizeAll: n => pool.query(`UPDATE ${drops.TABLE} SET size = $1`, [n]), count: async () => (await pool.query(`SELECT COUNT(*)::int AS n FROM ${drops.TABLE}`)).rows[0].n });
        },
        async stop() { if (owner) await owner.end(); pg('pg_ctl', ['-D', dir + '/data', '-m', 'immediate', 'stop']); fs.rmSync(dir, { recursive: true, force: true }); },
    };
}

const backends = [['in-memory pool', () => ({ start: async () => {}, fresh: async () => fakePool(), stop: async () => {} })], ...(bin ? [['PostgreSQL', realPool]] : [])];
describe.each(backends)('hub drops on %s', (_name, make) => {
    const store = make();
    let pool, client;
    const send = (batch, actor, { bytes = jpeg(), type = 'image/jpeg', name = 'a.jpg' } = {}) =>
        client.post(API + encodeURIComponent(batch) + '?filename=' + encodeURIComponent(name)).set(actor ? bearer(actor) : {}).set('Content-Type', type).send(bytes);
    const take = (batch, files, actor = 'console') => client.delete(API + batch).set(bearer(actor)).send({ files });
    const read = (url, actor = 'console', method = 'get') => client[method](API + url).set(bearer(actor));

    beforeAll(() => store.start(), 40000);
    afterAll(() => store.stop(), 20000);
    beforeEach(async () => {
        pool = await store.fresh();
        const app = express(), router = express.Router();
        drops.mount(router, { getPool: () => pool, secret: SECRET, version: '1', disabled: new Set(), log: { error: jest.fn() } });
        app.use(express.json());
        app.use('/api/aihankapps/hub', router);
        client = await request(app);
    });

    test('a listed agent sends, the Mac side gets the exact bytes back and removes the batch', async () => {
        const bytes = jpeg('original bytes');
        const sent = await send('round-1', 'muse-7', { bytes });
        expect(sent.status).toBe(201);
        expect(sent.body.file).toMatchObject({ batch: 'round-1', sender: 'muse-7', filename: 'a.jpg', mime: 'image/jpeg', size: bytes.length });
        expect((await send('round-2', 'muse-1')).status).toBe(201);
        const list = await read('round-1');
        expect(list.body.files.map(f => [f.id, f.sha256])).toEqual([[sent.body.file.id, sent.body.file.sha256]]);
        const file = await read('round-1/' + sent.body.file.id, 'commander');
        expect(Buffer.from(file.body).equals(bytes)).toBe(true);
        expect([file.headers['x-content-type-options'], file.headers['cache-control'], file.headers['content-disposition']]).toEqual(['nosniff', 'private, no-store', 'attachment']);
        expect((await read('round-2/' + sent.body.file.id)).status).toBe(404);   // the number alone does not open another batch
        expect((await take('round-2', list.body.files)).body.removed).toBe(0);
        expect((await take('round-1', list.body.files)).body).toEqual({ success: true, removed: 1 });
        expect((await read('round-1')).body.files).toEqual([]);
        expect((await read('round-2')).body.files).toHaveLength(1);
    });

    test('nobody else sends, reads or removes; nothing without a passcode', async () => {
        await send('round-1', 'muse-7');
        for (const actor of ['muse-2', 'muse-24', 'dot', 'duet-ro', 'commander', 'console']) expect([(await send('round-1', actor)).status, actor]).toEqual([403, actor]);
        for (const actor of ['muse-7', 'muse-1', 'muse-2', 'dot', 'duet-ro']) for (const [url, method] of [['round-1', 'get'], ['round-1/1', 'get'], ['round-1', 'delete']]) expect([(await read(url, actor, method)).status, actor, method]).toEqual([403, actor, method]);
        for (const r of [await send('round-1', null), await client.get(API + 'round-1'), await client.delete(API + 'round-1'), await client.get(API + 'round-1').set({ Authorization: 'Bearer wrong' })]) expect(r.status).toBe(401);
        expect((await read('round-1', 'console', 'put')).status).toBe(405);
        expect(await pool.count()).toBe(1);
    });

    test('only real pictures with plain names; one file at most 8 MB', async () => {
        const bad = [{ bytes: Buffer.from('#!/bin/sh') }, { name: 'run.sh' }, { name: '../a.jpg' }, { name: '' }, { type: 'image/png', name: 'a.png' }];
        for (const o of bad) expect((await send('round-1', 'muse-7', o)).status).toBe(400);
        for (const type of ['application/zip', 'text/html', 'application/json']) expect((await send('round-1', 'muse-7', { type, bytes: type.endsWith('json') ? Buffer.from('{}') : jpeg() })).status).toBe(400);
        for (const batch of ['A', 'has space', '..', 'x'.repeat(65)]) expect([400, 404, 405]).toContain((await send(batch, 'muse-7')).status);
        expect((await send('round-1', 'muse-7', { bytes: Buffer.concat([jpeg(), Buffer.alloc(drops.MAX_FILE_BYTES)]) })).status).toBe(413);
        expect(await pool.count()).toBe(0);
    });

    test('the same name again replaces the file; the batch and overall limits hold', async () => {
        await send('round-1', 'muse-7', { bytes: jpeg('broken') });
        const again = await send('round-1', 'muse-7', { bytes: jpeg('whole') });
        expect((await read('round-1')).body.files.map(f => f.sha256)).toEqual([again.body.file.sha256]);
        for (let i = 1; i < drops.MAX_BATCH_FILES; i++) await drops.addFile(pool, 'round-1', 'muse-7', { filename: i + '.jpg', mime: 'image/jpeg', data: jpeg() });
        const over = await send('round-1', 'muse-7', { name: 'over.jpg' });
        expect([over.status, over.body.error, over.body.detail.reason]).toEqual([409, 'DROP_LIMIT', 'batch_files']);
        expect((await send('round-1', 'muse-7', { bytes: jpeg('repaired') })).status).toBe(201);   // a full batch can still repair a file
        expect((await take('round-1', (await read('round-1')).body.files)).body.removed).toBe(drops.MAX_BATCH_FILES);
        for (let i = 0; i < 10; i++) await drops.addFile(pool, 'round-1', 'muse-7', { filename: i + '.jpg', mime: 'image/jpeg', data: jpeg() });
        await pool.sizeAll(drops.MAX_FILE_BYTES);
        expect((await send('round-1', 'muse-7', { name: 'over.jpg' })).body.detail.reason).toBe('batch_bytes');
        for (let b = 2; b < 5; b++) for (let i = 0; i < 10; i++) await drops.addFile(pool, 'round-' + b, 'muse-7', { filename: i + '.jpg', mime: 'image/jpeg', data: jpeg() });
        await pool.sizeAll(drops.MAX_FILE_BYTES);
        expect((await send('round-9', 'muse-7')).body.detail.reason).toBe('total_bytes');
    });

    test('removing takes only what was collected: a file sent or replaced after the list was read stays', async () => {
        for (const name of ['a.jpg', 'b.jpg']) await send('round-1', 'muse-7', { name });
        const listed = (await read('round-1')).body.files;
        await send('round-1', 'muse-7', { name: 'b.jpg', bytes: jpeg('newer') });
        await send('round-1', 'muse-7', { name: 'c.jpg' });
        expect((await take('round-1', listed)).body.removed).toBe(1);
        expect((await read('round-1')).body.files.map(f => f.filename).sort()).toEqual(['b.jpg', 'c.jpg']);
        for (const files of [undefined, [], [{ id: 1 }], [{ id: '1', sha256: 'a'.repeat(64) }], 'all']) expect((await take('round-1', files)).status).toBe(400);
    });

    test('many uploads at once take turns: one database connection at a time, and the limit still holds', async () => {
        for (let i = 0; i < drops.MAX_BATCH_FILES - 3; i++) await drops.addFile(pool, 'round-1', 'muse-7', { filename: 'n' + i + '.jpg', mime: 'image/jpeg', data: jpeg() });
        let open = 0, most = 0; const connect = pool.connect.bind(pool);
        pool.connect = async (...cb) => { if (cb.length) return connect(...cb); const c = await connect(), release = c.release.bind(c); most = Math.max(most, ++open); c.release = (...a) => { open--; c.release = release; return release(...a); }; return c; };
        const all = await Promise.all(Array.from({ length: 12 }, (_, i) => send('round-1', 'muse-7', { name: 'p' + i + '.jpg' })));
        expect(all.map(r => r.status).sort()).toEqual([...Array(3).fill(201), ...Array(9).fill(409)]);
        expect(most).toBe(1);
        expect(await pool.count()).toBe(drops.MAX_BATCH_FILES);
        // without the turns (two servers during a deployment) the database lock alone keeps the limit
        if (_name === 'PostgreSQL') {
            const two = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => drops.addFile(pool, 'round-2', 'muse-7', { filename: i + '.jpg', mime: 'image/jpeg', data: jpeg() })));
            expect(two.every(r => r.status === 'fulfilled')).toBe(true);
            await pool.sizeAll(1); await pool.query(`UPDATE ${drops.TABLE} SET size = ${drops.MAX_FILE_BYTES} WHERE batch = 'round-2'`);
            const last = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => drops.addFile(pool, 'round-2', 'muse-7', { filename: 'z' + i + '.jpg', mime: 'image/jpeg', data: Buffer.concat([jpeg(), Buffer.alloc(drops.MAX_FILE_BYTES - 10)]) })));
            expect(last.filter(r => r.status === 'fulfilled')).toHaveLength(2);
        }
    });

    test('expired files do not use up the limits', async () => {
        for (let i = 0; i < drops.MAX_BATCH_FILES; i++) await drops.addFile(pool, 'round-1', 'muse-7', { filename: i + '.jpg', mime: 'image/jpeg', data: jpeg() });
        await pool.age(25);
        expect((await send('round-1', 'muse-7', { name: 'new.jpg' })).status).toBe(201);
    });

    test('not collected within 24 hours: no longer listed or served, and swept', async () => {
        const { id } = (await send('round-1', 'muse-7')).body.file;
        await pool.age(23);
        expect((await read('round-1')).body.files).toHaveLength(1);
        expect(await drops.sweep(pool)).toBe(0);
        await pool.age(25);
        expect((await read('round-1')).body.files).toEqual([]);
        expect((await read('round-1/' + id)).status).toBe(404);
        expect(await drops.sweep(pool)).toBe(1);
        expect(await pool.count()).toBe(0);
    });
});

test('the hub itself serves /drops, before its administrator check', async () => {
    const hub = require('../../aihankapps-hub'), pool = fakePool(), app = express();
    const deny = (_req, res) => res.status(401).json({ success: false, error: 'administrator only' });
    const routers = hub.createRouters({ authMiddleware: deny, adminMiddleware: deny, getPool: () => pool, getAuthPool: () => pool, isReady: () => true,
        getDeviceStats: () => ({}), mailboxSecret: SECRET });
    app.use('/api/aihankapps/hub', routers.api);
    const client = await request(app), url = API + 'round-1';
    expect((await client.post(url + '?filename=a.jpg').set(bearer('muse-7')).set('Content-Type', 'image/jpeg').send(jpeg())).status).toBe(201);
    const files = (await client.get(url).set(bearer('console'))).body.files;
    expect(files.map(f => f.filename)).toEqual(['a.jpg']);
    expect((await client.delete(url).set(bearer('console')).send({ files })).body).toEqual({ success: true, removed: 1 });
    expect((await client.get(url)).body.error).toBe('DROP_UNAUTHORIZED');
});

test('a disabled agent is refused; 503 until the database is ready; too many waiting is 503', async () => {
    const pool = fakePool(), app = express(), router = express.Router(); let ready = false, free;
    const slow = { ...pool, connect: () => new Promise(resolve => { free = () => resolve(pool.connect()); }) };
    drops.mount(router, { getPool: () => slow, secret: SECRET, version: '1', disabled: new Set(['muse-1']), isReady: () => ready, turn: drops.turns({ waiting: 1 }), log: { error: jest.fn() } });
    app.use('/api/aihankapps/hub', router);
    const client = await request(app), post = (actor, name) => client.post(API + 'round-1?filename=' + name).set(bearer(actor)).set('Content-Type', 'image/jpeg').send(jpeg());
    expect((await post('muse-7', 'a.jpg')).status).toBe(503);
    ready = true;
    expect((await post('muse-1', 'a.jpg')).status).toBe(401);
    const first = post('muse-7', 'a.jpg').then(r => r); while (!free) await new Promise(r => setTimeout(r, 5));
    const release = free; free = null;
    const second = post('muse-7', 'b.jpg').then(r => r); await new Promise(r => setTimeout(r, 60));
    const third = await post('muse-7', 'c.jpg');
    expect([third.status, third.body.error, third.headers['retry-after']]).toEqual([503, 'DROP_BUSY', '5']);
    release(); expect((await first).status).toBe(201);
    while (!free) await new Promise(r => setTimeout(r, 5));
    free(); expect((await second).status).toBe(201);
});

test('a sender that hangs up while its file is being saved keeps its turn until the save is over; one that never finishes is cut off', async () => {
    const http = require('http');
    const pool = fakePool(), app = express(), router = express.Router(); let open = 0, most = 0, free = [];
    const slow = { ...pool, connect: () => new Promise(resolve => { most = Math.max(most, ++open); free.push(async () => { const c = await pool.connect(); resolve({ ...c, release: () => { open--; } }); }); }) };
    drops.mount(router, { getPool: () => slow, secret: SECRET, version: '1', turn: drops.turns({ holdMs: 300 }), log: { error: jest.fn() } });
    app.use('/api/aihankapps/hub', router);
    const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
    const until = async check => { for (let i = 0; i < 400 && !check(); i++) await new Promise(r => setTimeout(r, 5)); expect(check()).toBe(true); };
    const start = (name, length = jpeg().length) => { const req = http.request({ port: server.address().port, host: '127.0.0.1', method: 'POST', path: API + 'round-1?filename=' + name,
        headers: { ...bearer('muse-7'), 'Content-Type': 'image/jpeg', 'Content-Length': length } }); req.on('error', () => { req.failed = true; }); req.on('response', res => { req.status = res.statusCode; res.resume(); }); req.write(jpeg()); return req; };
    try {
        const one = start('a.jpg'); one.end(); await until(() => free.length === 1);
        one.destroy();
        const two = start('b.jpg'); two.end(); await new Promise(r => setTimeout(r, 80));
        expect([free.length, most]).toEqual([1, 1]);
        await free.shift()(); await until(() => free.length === 1);
        await free.shift()(); await until(() => two.status === 201);
        expect(most).toBe(1);
        const stuck = start('c.jpg', 5000), after = start('d.jpg'); after.end();
        await until(() => stuck.failed === true && free.length === 1);
        await free.shift()(); await until(() => after.status === 201);
    } finally { server.closeAllConnections(); await new Promise(r => server.close(r)); }
});

test('the hourly sweep runs by itself, waits for the database and does not keep the process alive', async () => {
    jest.useFakeTimers();
    try {
        const pool = fakePool(); let ready = false;
        await drops.addFile(pool, 'round-1', 'muse-7', { filename: 'a.jpg', mime: 'image/jpeg', data: jpeg() });
        await pool.age(25);
        drops.mount(express.Router(), { getPool: () => pool, secret: SECRET, isReady: () => ready, sweepMs: HOUR });
        await jest.advanceTimersByTimeAsync(2 * 60000);   // the first sweep, a minute after the start
        ready = true;
        const before = await pool.count();
        await jest.advanceTimersByTimeAsync(60000);       // the first sweep was put off, not skipped
        expect([before, await pool.count()]).toEqual([1, 0]);
        await drops.addFile(pool, 'round-1', 'muse-7', { filename: 'b.jpg', mime: 'image/jpeg', data: jpeg() });
        await pool.age(25);
        await jest.advanceTimersByTimeAsync(5 * 60000);   // the first sweep runs once only
        const waiting = await pool.count();
        await jest.advanceTimersByTimeAsync(HOUR);
        expect([waiting, await pool.count()]).toEqual([1, 0]);
    } finally { jest.useRealTimers(); }
});
