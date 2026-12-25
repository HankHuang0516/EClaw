/** Live connections authenticate again after the device secret changes. */
require('./helpers/mock-setup');

const request = require('supertest');
const WebSocket = require('ws');
const { endOnTime } = require('../../device-sockets');

let app;
let server;
let base;
const open = new Set();

beforeAll(async () => {
    process.env.DEVICE_SECRET_GRACE_DEVICES = 'live-grace';
    app = require('../../index');
    server = require('../../index').httpServer;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `ws://127.0.0.1:${server.address().port}/socket.io/?EIO=4&transport=websocket`;
});
afterAll(async () => {
    delete process.env.DEVICE_SECRET_GRACE_DEVICES;
    open.forEach((ws) => ws.terminate());
    await new Promise((resolve) => server.close(resolve));
    jest.resetModules();
});

const post = (path, body) => request(app).post(path).set('Host', 'localhost').send(body);

/** Speaks the wire protocol directly: 40 = connected, 44 = refused, 41 = told to stay away. */
async function connect(deviceId, deviceSecret) {
    const ws = new WebSocket(base);
    open.add(ws);
    const packets = [];
    const closed = new Promise((resolve) => ws.on('close', resolve));
    const answer = new Promise((resolve) => ws.on('message', (data) => {
        const text = String(data);
        packets.push(text);
        if (text[0] === '0') ws.send(`40${JSON.stringify({ deviceId, deviceSecret })}`);
        if (/^4[04]/.test(text)) resolve(text.slice(0, 2));
    }));
    return { ws, packets, closed, answer: await answer };
}

async function register(deviceId) {
    const deviceSecret = `example-secret-${deviceId}`;
    await post('/api/device/register', { deviceId, deviceSecret, entityId: 0 });
    return deviceSecret;
}

test('a rotation closes the connections of that device only, in a way clients reconnect from', async () => {
    const old = await register('live-a');
    const bystander = await connect('live-b', await register('live-b'));
    const [first, second] = [await connect('live-a', old), await connect('live-a', old)];
    expect([first.answer, second.answer, bystander.answer]).toEqual(['40', '40', '40']);

    const rotated = await post('/api/device/rotate-secret', { deviceId: 'live-a', deviceSecret: old });
    await Promise.all([first.closed, second.closed]);
    expect([...first.packets, ...second.packets].filter((packet) => packet.startsWith('41'))).toEqual([]);
    expect(bystander.ws.readyState).toBe(WebSocket.OPEN);

    expect((await connect('live-a', old)).answer).toBe('44');
    expect((await connect('live-a', rotated.body.newDeviceSecret)).answer).toBe('40');
});

test('a refused rotation leaves them alone', async () => {
    const live = await connect('live-c', await register('live-c'));
    expect((await post('/api/device/rotate-secret', { deviceId: 'live-c', deviceSecret: 'example-other' })).status).toBe(401);
    expect(live.ws.readyState).toBe(WebSocket.OPEN);
});

test('during a grace period the previous secret can listen', async () => {
    const old = await register('live-grace');
    await post('/api/device/rotate-secret', { deviceId: 'live-grace', deviceSecret: old });
    expect((await connect('live-grace', old)).answer).toBe('40');
});

test('such a connection ends together with the grace period', () => {
    jest.useFakeTimers();
    try {
        const socket = () => ({ deviceId: 'd', leave: jest.fn(), on: jest.fn(), conn: { close: jest.fn() } });
        const previous = Object.assign(socket(), { endsAt: Date.now() + 1000 });
        const current = Object.assign(socket(), { endsAt: null });
        endOnTime(previous);
        endOnTime(current);
        jest.advanceTimersByTime(999);
        expect(previous.conn.close).not.toHaveBeenCalled();
        jest.advanceTimersByTime(60000);
        expect(previous.leave).toHaveBeenCalledWith('device:d');
        expect(previous.conn.close).toHaveBeenCalledTimes(1);
        expect(current.conn.close).not.toHaveBeenCalled();
    } finally { jest.useRealTimers(); }
});
