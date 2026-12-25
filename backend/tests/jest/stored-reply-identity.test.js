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

const keep = () => stored.set(require('../../idempotency-keys').hashKey(DEVICE, KEY), { response_blob: STORED, status_code: 200 });

describe.each([
    ['/api/client/speak', () => ({ deviceSecret: 'current', text: 'one' }), () => ({ deviceSecret: 'other', text: 'one' })],
    ['/api/transform', () => ({ botSecret: bot, message: 'one' }), () => ({ botSecret: 'other', message: 'one' })],
])('%s', (path, valid, invalid) => {
    test('returns the stored reply to the same caller', async () => {
        keep();
        const res = await post(path, valid());
        expect(res.headers['x-idempotent-hit']).toBe('1');
        expect(res.body).toEqual(STORED);
    });

    test('does not return it for other credentials, or none', async () => {
        keep();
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
