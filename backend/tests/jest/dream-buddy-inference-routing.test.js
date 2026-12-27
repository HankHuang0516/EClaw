require('./helpers/mock-setup');
jest.mock('../../dream-buddy-inference', () => jest.fn(() => ({
    router: require('express').Router(), diagnostics: require('express').Router(),
    submit: jest.fn((_req, res) => res.json({ success: true, jobId: 'test-job', quotaRemaining: 7 })),
    markNoticeShown: jest.fn(async () => {}),
})));
const request = require('supertest');
const app = require('../../index');
const createInference = require('../../dream-buddy-inference');
const inference = createInference.mock.results[0].value;
const db = require('../../db');
const gatekeeper = require('../../gatekeeper');
const originalProvider = process.env.DREAM_BUDDY_AI_PROVIDER;
const body = { appId: 'dream-buddy', personaId: 'dream-buddy', deviceId: 'local-routing-test',
    deviceSecret: 'test-routing-secret', message: '夢境', operationId: 'd5c2f8ea-264d-44b5-9ae2-2a313bcd8035' };
let dispatch;
beforeEach(() => {
    process.env.DREAM_BUDDY_AI_PROVIDER = 'local-minimax';
    app.devices[body.deviceId] = { deviceSecret: body.deviceSecret, entities: {} };
    inference.submit.mockClear();
    dispatch = jest.spyOn(app, '_dispatchAppBotMessage').mockResolvedValue({ pushed: true });
    db.getAppBotQuota = jest.fn().mockResolvedValue(null);
    db.incrementAppBotQuotaUsage = jest.fn().mockResolvedValue(true);
});
afterEach(() => dispatch.mockRestore());
afterAll(() => {
    if (originalProvider === undefined) delete process.env.DREAM_BUDDY_AI_PROVIDER;
    else process.env.DREAM_BUDDY_AI_PROVIDER = originalProvider;
    delete app.devices[body.deviceId];
});
test('local Dream Buddy reaches queue without an official binding and never invokes official dispatch', async () => {
    const result = await request(app).post('/api/app-bot/chat').send(body);
    expect(result.status).toBe(200);
    expect(inference.submit).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
    expect(db.incrementAppBotQuotaUsage).not.toHaveBeenCalled();
});
test('authentication, persona and length validation precede the local queue', async () => {
    for (const [changes, status] of [[{ deviceSecret: 'wrong' }, 403],
        [{ personaId: 'unknown' }, 403], [{ message: 'x'.repeat(2001) }, 400]]) {
        expect((await request(app).post('/api/app-bot/chat').send({ ...body, ...changes })).status).toBe(status);
    }
    expect(inference.submit).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
});
test('another app keeps official bot validation while Dream Buddy local mode is active', async () => {
    const result = await request(app).post('/api/app-bot/chat').send({ ...body, appId: 'nighthollow', personaId: 'default' });
    expect(result.status).toBe(409);
    expect(result.body.error).toBe('bot_not_bound');
    expect(inference.submit).not.toHaveBeenCalled();
});
test('an unknown configured provider fails closed instead of silently dispatching an official bot', async () => {
    process.env.DREAM_BUDDY_AI_PROVIDER = 'typo';
    const result = await request(app).post('/api/app-bot/chat').send(body);
    expect(result.status).toBe(503);
    expect(inference.submit).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
});
test('the legacy marked Dream Buddy speak contract reaches the same queue without official delivery', async () => {
    app.devices[body.deviceId].entities[0] = { appVersion: 'dream-buddy-1.0.0' };
    const legacy = { deviceId: body.deviceId, deviceSecret: body.deviceSecret,
        entityId: 0, text: 'legacy dream test', source: 'client' };
    expect((await request(app).post('/api/client/speak').send(legacy)).status).toBe(200);
    expect(inference.submit).toHaveBeenCalledTimes(1);
    expect(inference.submit.mock.calls[0][0].body).toMatchObject({ appId: 'dream-buddy', message: legacy.text });
    expect(dispatch).not.toHaveBeenCalled();
});
test('legacy auth and text-only boundaries precede the queue', async () => {
    app.devices[body.deviceId].entities[0] = { appVersion: 'dream-buddy-1.0.0' };
    const legacy = { deviceId: body.deviceId, deviceSecret: body.deviceSecret,
        entityId: 0, text: 'legacy invalid test', source: 'client' };
    expect((await request(app).post('/api/client/speak').send({ ...legacy, deviceSecret: 'wrong' })).status).toBe(403);
    expect((await request(app).post('/api/client/speak').send({ ...legacy, text: 'x'.repeat(2001) })).status).toBe(400);
    expect((await request(app).post('/api/client/speak').send({ ...legacy, mediaType: 'image', mediaUrl: 'https://example.invalid/image' })).status).toBe(400);
    expect(inference.submit).not.toHaveBeenCalled();
});
test('legacy requests from unmarked devices cannot accidentally enter Dream Buddy inference', async () => {
    app.devices[body.deviceId].entities[0] = { appVersion: '1.2.0', isBound: false };
    await request(app).post('/api/client/speak').send({ deviceId: body.deviceId, deviceSecret: body.deviceSecret,
        entityId: 0, text: 'unrelated device test', source: 'client' });
    expect(inference.submit).not.toHaveBeenCalled();
});
test('legacy first connection selects local text without creating or replacing an official bot', async () => {
    const entity = { appVersion: 'dream-buddy-1.0.0', isBound: false };
    app.devices[body.deviceId].entities[0] = entity;
    db.getOfficialBinding.mockClear();
    const response = await request(app).post('/api/official-borrow/bind-free').send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0,
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, entityId: 0, provider: 'local-minimax', bindingRequired: false });
    expect(app.devices[body.deviceId].entities[0]).toBe(entity);
    expect(entity.isBound).toBe(false);
    expect(db.getOfficialBinding).not.toHaveBeenCalled();
    expect((await request(app).post('/api/client/speak').send({ deviceId: body.deviceId,
        deviceSecret: body.deviceSecret, entityId: 0, text: 'first legacy dream', source: 'client' })).status).toBe(200);
    expect(inference.submit).toHaveBeenCalledTimes(1);
});
test('legacy local-provider connection validates the owner before acknowledgement', async () => {
    app.devices[body.deviceId].entities[0] = { appVersion: 'dream-buddy-1.0.0' };
    const response = await request(app).post('/api/official-borrow/bind-free').send({
        deviceId: body.deviceId, deviceSecret: 'wrong-secret', entityId: 0,
    });
    expect(response.status).toBe(403);
});
test('unmarked clients and explicit official mode retain the existing binding flow', async () => {
    gatekeeper.hasAgreedToTOS.mockReturnValue(false);
    gatekeeper.getFreeBotTOS.mockReturnValue('test terms');
    try {
        app.devices[body.deviceId].entities[0] = { appVersion: '1.2.0' };
        const send = () => request(app).post('/api/official-borrow/bind-free').send({
            deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0,
        });
        expect((await send()).status).toBe(451);
        process.env.DREAM_BUDDY_AI_PROVIDER = 'official-bot';
        app.devices[body.deviceId].entities[0].appVersion = 'dream-buddy-1.0.0';
        expect((await send()).status).toBe(451);
    } finally { gatekeeper.hasAgreedToTOS.mockReturnValue(true); }
});

// Board 1081: store build 1.2.0 registers a bare appVersion (no marker).
// Its React Native fetch stack identifies itself as okhttp/4.9.2 (observed
// in production logs), while the EClaw Android app ships okhttp 4.12.0.
test('store 1.2.0 register -> tos -> bind-free -> speak -> history reaches the queue', async () => {
    app.devices[body.deviceId].entities[0] = { isBound: false };
    const ua = 'okhttp/4.9.2';
    const reg = await request(app).post('/api/device/register').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0, appVersion: '1.2.0',
    });
    expect(reg.status).toBe(200);
    const tos = await request(app).post('/api/free-bot-tos/agree').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, tosVersion: '1.0',
    });
    expect(tos.status).toBe(200);
    const bind = await request(app).post('/api/official-borrow/bind-free').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0,
    });
    expect(bind.status).toBe(200);
    expect(bind.body).toEqual({ success: true, entityId: 0, provider: 'local-minimax', bindingRequired: false });
    expect(app.devices[body.deviceId].entities[0].isBound).toBe(false);
    const speak = await request(app).post('/api/client/speak').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0, text: 'store dream', source: 'client',
    });
    expect(speak.status).toBe(200);
    expect(inference.submit).toHaveBeenCalledTimes(1);
    const history = await request(app).get('/api/chat/history').set('User-Agent', ua)
        .query({ deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0 });
    expect(history.status).toBe(200);
    expect(history.body.success).toBe(true);
    // Fetching the chat is what tells the server that the notice reached the app.
    expect(inference.markNoticeShown).toHaveBeenCalledWith(body.deviceId, expect.any(Array));
});
test('EClaw app at 1.2.0 (okhttp 4.12) is not mistaken for Dream Buddy', async () => {
    app.devices[body.deviceId].entities[0] = { isBound: false };
    const ua = 'okhttp/4.12.0';
    expect((await request(app).post('/api/device/register').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0, appVersion: '1.2.0',
    })).status).toBe(200);
    expect(app.devices[body.deviceId].entities[0].appVersion).toBe('1.2.0');
    gatekeeper.hasAgreedToTOS.mockReturnValue(false);
    try {
        const bind = await request(app).post('/api/official-borrow/bind-free').set('User-Agent', ua).send({
            deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0,
        });
        expect(bind.status).toBe(451);
    } finally { gatekeeper.hasAgreedToTOS.mockReturnValue(true); }
    await request(app).post('/api/client/speak').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0, text: 'eclaw hello', source: 'client',
    });
    expect(inference.submit).not.toHaveBeenCalled();
});
test('a generic device at 1.2.0 without the store client stack is not Dream Buddy', async () => {
    app.devices[body.deviceId].entities[0] = { isBound: false };
    expect((await request(app).post('/api/device/register').set('User-Agent', 'curl/8.4.0').send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0, appVersion: '1.2.0',
    })).status).toBe(200);
    expect(app.devices[body.deviceId].entities[0].appVersion).toBe('1.2.0');
    gatekeeper.hasAgreedToTOS.mockReturnValue(false);
    try {
        const bind = await request(app).post('/api/official-borrow/bind-free').send({
            deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0,
        });
        expect(bind.status).toBe(451);
    } finally { gatekeeper.hasAgreedToTOS.mockReturnValue(true); }
    expect(inference.submit).not.toHaveBeenCalled();
});

// Board 1081 (iPhone): the App Store build is also 1.2.0 with no marker.
// iOS fetch (CFNetwork) identifies itself as
// "<executable>/<build number> CFNetwork/<...> Darwin/<...>" — the number
// after the slash is the build number, not the version (Mac measured
// DreamBuddy/6 for store 1.2.0). The 1.2.0 gate is the registered
// appVersion; the UA only identifies which app it is.
test('store iPhone 1.2.0 register -> tos -> bind-free -> speak -> history reaches the queue', async () => {
    app.devices[body.deviceId].entities[0] = { isBound: false };
    const ua = 'DreamBuddy/6 CFNetwork/3896.100.1 Darwin/27.0.0';
    const reg = await request(app).post('/api/device/register').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0, appVersion: '1.2.0',
    });
    expect(reg.status).toBe(200);
    expect(app.devices[body.deviceId].entities[0].appVersion).toBe('dream-buddy-1.2.0');
    const tos = await request(app).post('/api/free-bot-tos/agree').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, tosVersion: '1.0',
    });
    expect(tos.status).toBe(200);
    const bind = await request(app).post('/api/official-borrow/bind-free').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0,
    });
    expect(bind.status).toBe(200);
    expect(bind.body).toEqual({ success: true, entityId: 0, provider: 'local-minimax', bindingRequired: false });
    expect(app.devices[body.deviceId].entities[0].isBound).toBe(false);
    const speak = await request(app).post('/api/client/speak').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0, text: 'iphone store dream', source: 'client',
    });
    expect(speak.status).toBe(200);
    expect(inference.submit).toHaveBeenCalledTimes(1);
    const history = await request(app).get('/api/chat/history').set('User-Agent', ua)
        .query({ deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0 });
    expect(history.status).toBe(200);
    expect(history.body.success).toBe(true);
});
test('EClaw iPhone app at 1.2.0 (CFNetwork) is not mistaken for Dream Buddy', async () => {
    app.devices[body.deviceId].entities[0] = { isBound: false };
    const ua = 'EClaw/11 CFNetwork/3896.100.1 Darwin/27.0.0';
    expect((await request(app).post('/api/device/register').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0, appVersion: '1.2.0',
    })).status).toBe(200);
    expect(app.devices[body.deviceId].entities[0].appVersion).toBe('1.2.0');
    gatekeeper.hasAgreedToTOS.mockReturnValue(false);
    try {
        const bind = await request(app).post('/api/official-borrow/bind-free').set('User-Agent', ua).send({
            deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0,
        });
        expect(bind.status).toBe(451);
    } finally { gatekeeper.hasAgreedToTOS.mockReturnValue(true); }
    await request(app).post('/api/client/speak').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0, text: 'eclaw iphone hello', source: 'client',
    });
    expect(inference.submit).not.toHaveBeenCalled();
});
test('another iPhone app at 1.2.0 (CFNetwork) is not Dream Buddy', async () => {
    app.devices[body.deviceId].entities[0] = { isBound: false };
    const ua = 'SomeOtherApp/6 CFNetwork/3896.100.1 Darwin/27.0.0';
    expect((await request(app).post('/api/device/register').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0, appVersion: '1.2.0',
    })).status).toBe(200);
    expect(app.devices[body.deviceId].entities[0].appVersion).toBe('1.2.0');
    gatekeeper.hasAgreedToTOS.mockReturnValue(false);
    try {
        const bind = await request(app).post('/api/official-borrow/bind-free').set('User-Agent', ua).send({
            deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0,
        });
        expect(bind.status).toBe(451);
    } finally { gatekeeper.hasAgreedToTOS.mockReturnValue(true); }
    expect(inference.submit).not.toHaveBeenCalled();
});

test('DreamBuddy iPhone UA with a non-1.2.0 appVersion is not recognised', async () => {
    app.devices[body.deviceId].entities[0] = { isBound: false };
    const ua = 'DreamBuddy/6 CFNetwork/3896.100.1 Darwin/27.0.0';
    expect((await request(app).post('/api/device/register').set('User-Agent', ua).send({
        deviceId: body.deviceId, deviceSecret: body.deviceSecret, entityId: 0, appVersion: '1.1.0',
    })).status).toBe(200);
    expect(app.devices[body.deviceId].entities[0].appVersion).toBe('1.1.0');
    expect(inference.submit).not.toHaveBeenCalled();
});
