/**
 * GET /api/bot/pending-messages: the messages go to the entity's bot and the device's owner,
 * and only what was handed out is marked as read.
 */
require('./helpers/mock-setup');

const request = require('supertest');
const { Pool } = require('pg');

// Stands in for the session cookie: the middleware that reads it is replaced by the shared mocks.
require('../../auth')().softAuthMiddleware = (req, _res, next) => {
    if (req.headers['x-session-device']) req.user = { deviceId: req.headers['x-session-device'] };
    next();
};

const DEVICE = 'poll-a';
const OTHER = 'poll-b';
let app, server, bot, otherBot, pools;

const register = async (deviceId) => {
    const registered = await request(server).post('/api/device/register').set('Host', 'localhost').send({ deviceId, deviceSecret: `owner-${deviceId}`, entityId: 0 });
    const bound = await request(server).post('/api/bind').set('Host', 'localhost').send({ code: registered.body.bindingCode, name: 'Example' });
    return bound.body.botSecret;
};
const queue = () => app.devices[DEVICE].entities[0].messageQueue;
const poll = (query = {}, headers = {}) => request(server).get('/api/bot/pending-messages').set({ Host: 'localhost', ...headers }).query({ deviceId: DEVICE, entityId: 0, ...query });

beforeAll(async () => {
    app = require('../../index');
    pools = Pool.mock.results.map(result => result.value);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    bot = await register(DEVICE);
    otherBot = await register(OTHER);
    expect(bot && otherBot).toBeTruthy();
});
afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => app.httpServer.close(resolve));
});
beforeEach(() => {
    app.devices[DEVICE].entities[0].messageQueue = [
        { text: 'seen before', read: true, timestamp: 1 },
        { text: 'example text', mediaType: 'voice', mediaUrl: 'data:audio/webm;base64,ZXhhbXBsZQ==', read: false, timestamp: 2 },
    ];
});

const ALLOWED = {
    'the bot': () => poll({ botSecret: bot }),
    'the bot, in a header': () => poll({}, { 'X-Bot-Secret': bot }),
    'the owner': () => poll({ deviceSecret: `owner-${DEVICE}` }),
    'the owner, signed in to the portal': () => poll({}, { 'X-Session-Device': DEVICE }),
    'the owner, in a header': () => poll({}, { 'X-Device-Secret': `owner-${DEVICE}` }),
};
test.each(Object.keys(ALLOWED))('%s gets the unread messages once', async (who) => {
    const first = await ALLOWED[who]();
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ unreadCount: 1, totalCount: 2, messages: [{ text: 'example text', mediaType: 'voice' }] });
    expect(first.body.messages[0].mediaUrl).toMatch(/^data:audio/);
    expect(queue().every((m) => m.read)).toBe(true);
    expect((await ALLOWED[who]()).body).toMatchObject({ messages: [], unreadCount: 0 });
});

const COUNT_ONLY = {
    'nothing': () => poll(),
    'an empty secret': () => poll({ botSecret: '', deviceSecret: '' }),
    'a wrong secret': () => poll({ botSecret: 'wrong', deviceSecret: 'wrong' }),
    'another device\'s bot': () => poll({ botSecret: otherBot }),
    'another device\'s owner': () => poll({ deviceSecret: `owner-${OTHER}` }),
    'another account signed in to the portal': () => poll({}, { 'X-Session-Device': OTHER }),
    'the secrets as a list': () => poll({ 'botSecret[]': 'x', 'deviceSecret[]': 'x' }),
};
test.each(Object.keys(COUNT_ONLY))('with %s: the number only, and the messages stay unread', async (what) => {
    const res = await COUNT_ONLY[what]();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ messages: [], unreadCount: 1, totalCount: 2 });
    expect(JSON.stringify(res.body)).not.toMatch(/example text|data:audio/);
    expect(queue().filter((m) => !m.read)).toHaveLength(1);
    expect((await poll({ botSecret: bot })).body.messages).toHaveLength(1);
});

test('a poll without valid credentials is recorded once an hour, without the messages', async () => {
    const recorded = () => pools.flatMap(pool => pool.query.mock.calls)
        .filter(([sql, params]) => /INSERT INTO server_logs/.test(sql) && params.includes('pending_count_only'));
    let now = Date.now() + 2 * 60 * 60 * 1000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
        const before = recorded().length;
        await poll({ botSecret: 'wrong' });
        await poll();
        expect(recorded()).toHaveLength(before + 1);
        expect(JSON.parse(recorded().pop()[1].find((v) => /^\{/.test(v)))).toEqual({ entityId: 0, unread: 1, credentials: 'wrong', client: 'other' });
        expect(JSON.stringify(recorded())).not.toMatch(/example text|data:audio/);
        now += 61 * 60 * 1000;
        await poll();
        expect(recorded()).toHaveLength(before + 2);
        await poll({ botSecret: bot });
        expect(recorded()).toHaveLength(before + 2);
    } finally { clock.mockRestore(); }
});

test('missing fields, an unknown device and an unknown entity answer as before', async () => {
    expect((await request(server).get('/api/bot/pending-messages').set('Host', 'localhost').query({ deviceId: DEVICE })).status).toBe(400);
    expect((await poll({ deviceId: undefined, 'deviceId[]': DEVICE })).status).toBe(400);
    expect((await poll({ deviceId: 'nobody' })).status).toBe(404);
    expect((await poll({ entityId: 77 })).body).toEqual({ messages: [], unreadCount: 0 });
});

test('a polling request with no device names the calling program once, without ids', async () => {
    const lines = () => pools.flatMap(pool => pool.query.mock.calls)
        .filter(([sql, values]) => /INSERT INTO server_logs/.test(String(sql)) && values[1] === 'pending_messages');
    const before = lines().length;
    const bad = () => request(server).post('/api/bot/pending-messages')
        .set({ Host: 'localhost', 'User-Agent': 'example-poller/1.2 (id 1234567890)' }).send({ entityId: 0 });
    expect((await bad()).status).toBe(400);
    expect((await bad()).status).toBe(400);
    const added = lines().slice(before);
    expect(added).toHaveLength(1);
    expect(added[0][1][2]).toBe('[Poll] 400 deviceId required from example-poller/1.2 (id )');
    expect(added[0][1].slice(3).every(value => value === null)).toBe(true);
});
