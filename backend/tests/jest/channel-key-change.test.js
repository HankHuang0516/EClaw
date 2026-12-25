/**
 * Changing the key of a channel account keeps the account and its bots. The
 * previous key can send messages for a while and nothing else.
 */

require('./helpers/mock-setup');
jest.doMock('../../auth', () => jest.requireActual('../../auth'));

const jwt = require('jsonwebtoken');
const request = require('supertest');
const db = require('../../db');
const { PREVIOUS_KEY_MS, previousKeyUntil } = require('../../lib/channel-key');

const DEVICE = 'key-device';
const OLD = 'eck_old';
let app;
let account;
let bot;

const call = (method, path, body = {}, signedIn = DEVICE) => {
    const req = request(app)[method](`/api/channel${path}`).set('Host', 'localhost');
    if (signedIn) req.set('Cookie', `eclaw_session=${jwt.sign({ userId: `u-${signedIn}`, deviceId: signedIn }, process.env.JWT_SECRET, { expiresIn: '1h' })}`);
    return req.send(body);
};
const say = (key) => call('post', '/message', { channel_api_key: key, deviceId: DEVICE, entityId: 0, botSecret: bot, message: `hello ${key}` }, null);

// The same rules as the queries in db.js, on one row.
function connectDb() {
    const previousActive = () => account.previous_key_expires_at > Date.now();
    db.getChannelAccountById = jest.fn(async (id) => (id === account.id ? account : null));
    db.getChannelAccountByKey = jest.fn(async (key) => (key === account.channel_api_key ? account : null));
    db.getChannelAccountByPreviousKey = jest.fn(async (key) => (previousActive() && key === account.previous ? account : null));
    db.changeChannelAccountKey = jest.fn(async (id, deviceId, { apiKey, apiSecret, previousKeyUntil: until }) => {
        if (previousActive()) return null;
        account = { ...account, previous: until ? account.channel_api_key : null, previous_key_expires_at: until, channel_api_key: apiKey, channel_api_secret: apiSecret };
        return account;
    });
    db.endPreviousChannelKey = jest.fn(async (id, deviceId) => {
        if (id !== account.id || deviceId !== account.device_id) return false;
        account = { ...account, previous: null, previous_key_expires_at: null };
        return true;
    });
}

beforeAll(async () => {
    app = require('../../index');
    const reg = await request(app).post('/api/device/register').set('Host', 'localhost').send({ deviceId: DEVICE, deviceSecret: 's', entityId: 0 });
    bot = (await request(app).post('/api/bind').set('Host', 'localhost').send({ code: reg.body.bindingCode })).body.botSecret;
    app.devices[DEVICE].entities[0].channelAccountId = 7;
    app.devices[DEVICE].entities[0].bindingType = 'channel';
});

beforeEach(() => {
    account = { id: 7, device_id: DEVICE, channel_api_key: OLD, channel_api_secret: 'ecs_old', status: 'active' };
    connectDb();
});

afterAll(async () => {
    await new Promise(resolve => app.httpServer.close(resolve));
});

test('the new key and, for a while, the previous one can send; the bot keeps its secret', async () => {
    const before = Date.now();
    const res = await call('post', '/account/7/change-key');
    expect(res.status).toBe(200);
    expect(res.body.channel_api_key).toMatch(/^eck_[0-9a-f]{64}$/);
    expect(res.body.previous_key_until).toBeGreaterThanOrEqual(before + PREVIOUS_KEY_MS);
    expect(app.devices[DEVICE].entities[0]).toMatchObject({ isBound: true, botSecret: bot, channelAccountId: 7 });
    expect((await say(res.body.channel_api_key)).status).toBe(200);
    expect((await say(OLD)).status).toBe(200);
    account.previous_key_expires_at = Date.now() - 1;
    expect((await say(OLD)).status).toBe(403);
});

test('the previous key cannot bind or change the callback', async () => {
    await call('post', '/account/7/change-key');
    const body = { channel_api_key: OLD, entityId: 0, callback_url: 'https://example.com/hook', callback_token: 't' };
    for (const [method, path, extra] of [['post', '/bind'], ['post', '/register'], ['post', '/register', { refresh: true }], ['delete', '/register']]) {
        const res = await call(method, path, { ...body, ...extra }, null);
        expect(res.status).toBe(403);
        expect(JSON.stringify(res.body)).not.toContain(bot);
    }
});

test('no reply to the previous key contains the new one', async () => {
    const { body } = await call('post', '/account/7/change-key');
    const res = await say(OLD);
    expect(res.text).not.toContain(body.channel_api_key);
    expect(res.text).not.toContain(body.channel_api_secret);
});

test('the owner can stop the previous key at once', async () => {
    const { body } = await call('post', '/account/7/change-key');
    expect((await call('delete', '/account/7/previous-key')).status).toBe(200);
    expect((await say(OLD)).status).toBe(403);
    expect((await say(body.channel_api_key)).status).toBe(200);
});

test('without keepPrevious the previous key stops immediately', async () => {
    const res = await call('post', '/account/7/change-key', { keepPrevious: false });
    expect(res.body.previous_key_until).toBeNull();
    expect((await say(OLD)).status).toBe(403);
});

test('a second change waits until the previous key has stopped', async () => {
    const { body } = await call('post', '/account/7/change-key');
    const again = await call('post', '/account/7/change-key');
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('previous_key_active');
    expect(account.channel_api_key).toBe(body.channel_api_key);
});

test.each([['post', '/account/7/change-key'], ['delete', '/account/7/previous-key']])('%s %s is for the owner', async (method, path) => {
    expect((await call(method, path, {}, null)).status).toBe(401);
    expect((await call(method, path, {}, 'someone-else')).status).toBe(404);
    expect((await call(method, path, { deviceId: DEVICE }, 'someone-else')).status).toBe(403);
    expect((await call(method, path.replace('7', 'x'))).status).toBe(400);
    expect(account.channel_api_key).toBe(OLD);
});

test('previousKeyUntil reads the text that a BIGINT column returns', () => {
    expect(previousKeyUntil({ previous_key_expires_at: '2000' }, 1000)).toBe(2000);
    expect(previousKeyUntil({ previous_key_expires_at: '2000' }, 2000)).toBeNull();
    expect(previousKeyUntil({ previous_key_expires_at: null }, 1)).toBeNull();
});
