/**
 * A stored reply (Idempotency-Key, or the same message sent twice) goes only to
 * a caller the route itself accepts. Everyone else is judged by the route.
 */

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@localhost:5432/test';

require('./helpers/mock-setup');

const request = require('supertest');

const KEY = 'stored-reply-key-1';
const STORED = { success: true, stored: 'reply' };
const DEVICE = 'replay-device';

let app;
let pools;
let stored; // hash -> row
let bot;

const post = (path, body, headers = { 'Idempotency-Key': KEY }) =>
    request(app).post(path).set('Host', 'localhost').set(headers).send({ deviceId: DEVICE, entityId: 0, ...body });
const flush = () => new Promise((resolve) => setImmediate(resolve));

function connectPools() {
    stored = new Map();
    for (const pool of pools) {
        pool.query = jest.fn(async (sql, params = []) => {
            const text = String(sql);
            if (text.includes('has_account')) return { rows: [{ account_secret: null, has_account: false, has_data: false }] };
            if (/FROM idempotency_keys WHERE hash/.test(text)) return { rows: stored.has(params[0]) ? [stored.get(params[0])] : [] };
            if (/INSERT INTO idempotency_keys/.test(text)) stored.set(params[0], { response_blob: JSON.parse(params[1]), status_code: params[2] });
            return { rows: [], rowCount: 0 };
        });
    }
}

beforeAll(async () => {
    app = require('../../index');
    // restoreMocks forgets these before the first test
    pools = require('pg').Pool.mock.results.map(r => r.value).filter(Boolean);
    connectPools();
    const reg = await request(app).post('/api/device/register').set('Host', 'localhost').send({ deviceId: DEVICE, deviceSecret: 'current', entityId: 0 });
    bot = (await request(app).post('/api/bind').set('Host', 'localhost').send({ code: reg.body.bindingCode })).body.botSecret;
});

beforeEach(connectPools);

afterAll(async () => {
    await new Promise(resolve => app.httpServer.close(resolve));
});

const keep = (path) => stored.set(require('../../idempotency-keys').hashKey(DEVICE, KEY, path), { response_blob: STORED, status_code: 200 });

describe.each([
    ['/api/client/speak', () => ({ deviceSecret: 'current', text: 'one' }), () => ({ deviceSecret: 'other', text: 'one' })],
    ['/api/transform', () => ({ botSecret: bot, message: 'one' }), () => ({ botSecret: 'other', message: 'one' })],
])('%s', (path, valid, invalid) => {
    test('returns the stored reply to the same caller', async () => {
        keep(path);
        const res = await post(path, valid());
        expect(res.headers['x-idempotent-hit']).toBe('1');
        expect(res.body).toEqual(STORED);
    });

    test('does not return it for other credentials, or none', async () => {
        keep(path);
        for (const body of [invalid(), { text: 'one', message: 'one' }]) {
            const res = await post(path, body);
            expect(res.status).toBeGreaterThanOrEqual(400);
            expect(res.headers['x-idempotent-hit']).toBeUndefined();
            expect(res.body).not.toEqual(STORED);
        }
    });

    test('a refused call leaves nothing behind for the real caller', async () => {
        await post(path, invalid());
        await post(path, {});
        await flush();
        expect(stored.size).toBe(0);
    });
});

test('a key used on one route does not open the reply of another', async () => {
    keep('/api/client/speak');
    const res = await post('/api/transform', { botSecret: bot, message: 'one' });
    expect(res.headers['x-idempotent-hit']).toBeUndefined();
    expect(res.body).not.toEqual(STORED);
});

test.each([
    ['answers to different requests', { actionRequest: { requestId: 'r1' } }, { actionRequest: { requestId: 'r2' } }],
    ['replies in different contexts', { replyContext: { requestId: 'r1' } }, { replyContext: { requestId: 'r2' } }],
    ['different sets of requests', { replyContext: { requests: [{ requestId: 'r1' }] } }, { replyContext: { requests: [{ requestId: 'r2' }] } }],
    ['different files', { attachments: [{ fileId: 'f1' }] }, { attachments: [{ fileId: 'f2' }] }],
    ['a confirmation given in between', {}, { confirmed: true }],
])('the same text is sent twice for %s', async (name, first, second) => {
    const send = (extra) => post('/api/client/speak', { deviceSecret: 'current', text: `ok ${name}`, ...extra }, {});
    expect((await send(first)).status).toBe(200);
    expect((await send(second)).headers['x-client-speak-dedupe']).toBeUndefined();
    expect((await send(second)).headers['x-client-speak-dedupe']).toBe('hit');
});

test.each([
    ['/api/client/speak', 200, () => ({ deviceSecret: 'current', text: 'one file' })],
    ['/api/transform', 200, () => ({ botSecret: bot, message: 'one file' })],
    // Gets as far as looking for the receiver, which does not exist here.
    ['/api/client/cross-speak', 404, () => ({ deviceSecret: 'current', text: 'one file', fromEntityId: 0, targetCode: 'nobody' })],
])('%s leaves out an empty entry in the attachment list', async (path, status, body) => {
    const res = await post(path, { ...body(), attachments: [null] }, {});
    expect(res.status).toBe(status);
});

test('the same message is still sent once when the secret changed in between', async () => {
    const device = app.devices[DEVICE];
    const first = await post('/api/client/speak', { deviceSecret: 'current', text: 'only once' }, {});
    expect(first.status).toBe(200);
    device.deviceSecret = 'rotated';
    try {
        const refused = await post('/api/client/speak', { deviceSecret: 'current', text: 'only once' }, {});
        expect(refused.status).toBe(403);
        const retry = await post('/api/client/speak', { deviceSecret: 'rotated', text: 'only once' }, {});
        expect(retry.headers['x-client-speak-dedupe']).toBe('hit');
        expect(retry.body).toEqual(first.body);
    } finally { device.deviceSecret = 'current'; }
});

test('an unknown device is answered like a wrong secret', async () => {
    const wrong = await post('/api/client/speak', { deviceSecret: 'other', text: 'a' }, {});
    const unknown = await post('/api/client/speak', { deviceId: 'replay-nobody', deviceSecret: 'other', text: 'a' }, {});
    expect(wrong.status).toBe(403);
    expect([unknown.status, unknown.body]).toEqual([wrong.status, wrong.body]);
});

test.each([[{ a: 1 }], [['x']], [7], [true]])('text must be a string: %j', async (text) => {
    const credentials = { deviceSecret: 'current', text };
    expect((await post('/api/client/speak', credentials, {})).status).toBe(400);
    expect((await post('/api/client/cross-speak', { ...credentials, fromEntityId: -1, targetCode: 'abc123' }, {})).status).toBe(400);
});

test('callback test payloads are only visible to the device they were sent for', async () => {
    const register = (deviceId) => request(app).post('/api/device/register').set('Host', 'localhost').send({ deviceId, deviceSecret: `s-${deviceId}`, entityId: 0 });
    await register('sink-a');
    await register('sink-b');
    const sink = (method, deviceId) => request(app)[method]('/api/channel/test-sink').set('Host', 'localhost').query({ slot: 'same', deviceId, deviceSecret: `s-${deviceId}` });
    await request(app).post('/api/channel/test-sink?slot=same').set('Host', 'localhost').send({ deviceId: 'sink-a', text: 'for a' });
    await request(app).post('/api/channel/test-sink?slot=same&deviceId=sink-a').set('Host', 'localhost').send({ text: 'also a' });

    expect((await sink('get', 'sink-b')).body.payloads).toEqual([]);
    await sink('delete', 'sink-b');
    expect((await sink('get', 'sink-a')).body.payloads.map(p => p.payload.text)).toEqual(['for a', 'also a']);
    await sink('delete', 'sink-a');
    expect((await sink('get', 'sink-a')).body.payloads).toEqual([]);
});
