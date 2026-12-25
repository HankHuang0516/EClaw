/**
 * Channel API endpoint validation tests (Jest + Supertest)
 *
 * Tests: GET/POST /api/channel/provision, DELETE /api/channel/account/:id,
 *        POST /api/channel/provision-device, POST/GET/DELETE /api/channel/test-sink,
 *        POST /api/channel/register, DELETE /api/channel/register,
 *        POST /api/channel/bind, POST /api/channel/message
 */

require('./helpers/mock-setup');
// Real session handling: the account routes depend on who is signed in.
jest.doMock('../../auth', () => jest.requireActual('../../auth'));

// Add missing db functions used by channel-api
const db = require('../../db');
db.getChannelAccountByKey = jest.fn().mockResolvedValue(null);
db.getChannelAccountByPreviousKey = jest.fn().mockResolvedValue(null);
db.getChannelAccountsByDevice = jest.fn().mockResolvedValue([]);
db.createChannelAccount = jest.fn().mockResolvedValue({ id: 1, channel_api_key: 'eck_test', channel_api_secret: 'ecs_test' });
db.getChannelAccountById = jest.fn().mockResolvedValue(null);
db.deleteChannelAccount = jest.fn().mockResolvedValue(true);
db.updateChannelCallback = jest.fn().mockResolvedValue(true);
db.updateChannelE2eeCapable = jest.fn().mockResolvedValue(true);
db.clearChannelCallback = jest.fn().mockResolvedValue(true);
db.clearChannelCallbackIfCurrent = jest.fn().mockResolvedValue({ ok: true, cleared: true });
db.refreshChannelCallback = jest.fn().mockResolvedValue({ ok: true, registered: true, healed: false });
db.getChannelAccountByDevice = jest.fn().mockResolvedValue(null);

const request = require('supertest');
let app;

const get = (path) => request(app).get(path).set('Host', 'localhost');
const post = (path) => request(app).post(path).set('Host', 'localhost');
const del = (path) => request(app).delete(path).set('Host', 'localhost');

const cookieFor = (deviceId) =>
    `eclaw_session=${require('jsonwebtoken').sign({ userId: `u-${deviceId}`, deviceId }, process.env.JWT_SECRET, { expiresIn: '1h' })}`;

async function registerDevice(id) {
    const secret = `secret-${id}`;
    await post('/api/device/register')
        .send({ deviceId: id, deviceSecret: secret, entityId: 0 });
    return secret;
}

beforeAll(() => {
    app = require('../../index');
});

afterAll(async () => {
    const { httpServer } = require('../../index');
    await new Promise(resolve => httpServer.close(resolve));
});

// ── GET/POST /api/channel/provision, DELETE /api/channel/account/:id ──

const ACCOUNT_ROUTES = [
    ['GET /provision', (deviceId) => get(`/api/channel/provision${deviceId ? `?deviceId=${deviceId}` : ''}`)],
    ['POST /provision', (deviceId) => post('/api/channel/provision').send(deviceId ? { deviceId } : {})],
    ['DELETE /account/:id', (deviceId) => del('/api/channel/account/1').send(deviceId ? { deviceId } : {})],
];
// Supertest: headers can still be set after send() until the request is awaited.
const as = (req, deviceId) => req.set('Cookie', cookieFor(deviceId));

describe.each(ACCOUNT_ROUTES)('%s belongs to the signed-in device', (_name, call) => {
    beforeAll(async () => {
        await registerDevice('chan-owner');
        await registerDevice('chan-neighbour');
    });
    beforeEach(() => {
        db.getChannelAccountsByDevice = jest.fn().mockResolvedValue([]);
        db.createChannelAccount = jest.fn().mockResolvedValue({ id: 1 });
        db.getChannelAccountById = jest.fn().mockResolvedValue({ id: 1, device_id: 'chan-owner' });
        db.deleteChannelAccount = jest.fn().mockResolvedValue(true);
    });
    const untouched = () => {
        for (const fn of ['getChannelAccountsByDevice', 'createChannelAccount', 'getChannelAccountById', 'deleteChannelAccount']) {
            expect(db[fn]).not.toHaveBeenCalled();
        }
    };

    it('needs a session', async () => {
        expect((await call('chan-owner')).status).toBe(401);
        untouched();
    });

    it('refuses another device in the request', async () => {
        expect((await as(call('chan-owner'), 'chan-neighbour')).status).toBe(403);
        untouched();
    });

    it.each([['without a deviceId', undefined], ['with its own deviceId', 'chan-owner']])('works %s', async (_n, deviceId) => {
        expect((await as(call(deviceId), 'chan-owner')).status).toBe(200);
    });
});

describe('/api/channel/provision answers', () => {
    it('lists accounts with the last four characters of the key', async () => {
        db.getChannelAccountsByDevice = jest.fn().mockResolvedValue([
            { id: 1, channel_api_key: 'eck_example_value_wxyz', callback_url: 'https://x.com/cb', e2ee_capable: false, status: 'active', created_at: new Date().toISOString() }
        ]);
        const res = await as(get('/api/channel/provision'), 'chan-owner');
        expect(res.status).toBe(200);
        expect(res.body.accounts[0]).toMatchObject({ id: 1, channel_api_key_last4: 'wxyz', has_callback: true });
        expect(JSON.stringify(res.body)).not.toContain('eck_example_value');
    });

    it('returns the full key when it is created', async () => {
        db.createChannelAccount = jest.fn().mockResolvedValue({ id: 1 });
        const res = await as(post('/api/channel/provision').send({}), 'chan-owner');
        expect(res.body.channel_api_key).toMatch(/^eck_/);
        expect(res.body.channel_api_secret).toMatch(/^ecs_/);
    });

    it('returns 404 for a device that no longer exists', async () => {
        expect((await as(post('/api/channel/provision').send({}), 'no-such-device')).status).toBe(404);
    });
});

// ── POST /api/channel/provision-device ──

describe('POST /api/channel/provision-device', () => {
    it('returns 401 if deviceId is missing', async () => {
        const res = await post('/api/channel/provision-device').send({});
        expect(res.status).toBe(401);
    });

    it('returns 403 for wrong deviceSecret', async () => {
        const deviceId = 'chan-pd-1';
        await registerDevice(deviceId);
        const res = await post('/api/channel/provision-device')
            .send({ deviceId, deviceSecret: 'wrong' });
        expect(res.status).toBe(403);
    });

    it('returns api key pair for valid credentials', async () => {
        const deviceId = 'chan-pd-2';
        const secret = await registerDevice(deviceId);
        const res = await post('/api/channel/provision-device')
            .send({ deviceId, deviceSecret: secret });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.channel_api_key).toBeDefined();
    });
});

// ── DELETE /api/channel/account/:id ──

describe('DELETE /api/channel/account/:id', () => {
    it('returns 404 if account not found', async () => {
        db.getChannelAccountById = jest.fn().mockResolvedValue(null);
        expect((await as(del('/api/channel/account/999').send({}), 'chan-owner')).status).toBe(404);
    });

    it('returns 404 if account belongs to different device', async () => {
        db.getChannelAccountById = jest.fn().mockResolvedValue({ id: 1, device_id: 'other-device' });
        expect((await as(del('/api/channel/account/1').send({}), 'chan-owner')).status).toBe(404);
    });
});

// ── POST/GET/DELETE /api/channel/test-sink ──

describe('POST /api/channel/test-sink', () => {
    it('stores payload and returns success', async () => {
        const res = await post('/api/channel/test-sink?slot=jest')
            .send({ text: 'hello' });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.slot).toBe('jest');
    });
});

describe('GET /api/channel/test-sink', () => {
    it('returns 401 without device credentials', async () => {
        const res = await get('/api/channel/test-sink');
        expect(res.status).toBe(401);
    });

    it('returns payloads for valid device', async () => {
        const deviceId = 'chan-sink-1';
        const secret = await registerDevice(deviceId);
        const res = await get(`/api/channel/test-sink?deviceId=${deviceId}&deviceSecret=${secret}`);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(Array.isArray(res.body.payloads)).toBe(true);
    });
});

describe('DELETE /api/channel/test-sink', () => {
    it('returns 401 without device credentials', async () => {
        const res = await del('/api/channel/test-sink');
        expect(res.status).toBe(401);
    });
});

// ── POST /api/channel/register ──

describe('POST /api/channel/register', () => {
    it('returns 401 without channel_api_key', async () => {
        const res = await post('/api/channel/register').send({});
        expect(res.status).toBe(401);
    });

    it('returns 403 for invalid api key', async () => {
        db.getChannelAccountByKey.mockResolvedValueOnce(null);
        const res = await post('/api/channel/register')
            .send({ channel_api_key: 'bad_key', callback_url: 'https://example.com/cb' });
        expect(res.status).toBe(403);
    });

    it('returns 400 if callback_url is missing', async () => {
        db.getChannelAccountByKey.mockResolvedValueOnce({ id: 1, device_id: 'dev-1', channel_api_key: 'eck_valid', channel_api_secret: 'ecs_s' });
        const res = await post('/api/channel/register')
            .send({ channel_api_key: 'eck_valid' });
        expect(res.status).toBe(400);
        expect(res.body.message).toContain('callback_url');
    });

    it('registers callback successfully', async () => {
        const deviceId = 'chan-reg-1';
        await registerDevice(deviceId);
        db.getChannelAccountByKey.mockResolvedValueOnce({
            id: 1, device_id: deviceId, channel_api_key: 'eck_valid', channel_api_secret: 'ecs_s'
        });
        const res = await post('/api/channel/register')
            .send({ channel_api_key: 'eck_valid', callback_url: 'https://example.com/cb' });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.registered).toBe(true);
        expect(res.body.deviceId).toBe(deviceId);
    });

    describe('refresh: true (periodic re-registration)', () => {
        const deviceId = 'chan-reg-refresh';
        const account = { id: 7, device_id: deviceId, channel_api_key: 'eck_valid', channel_api_secret: 'ecs_s' };
        const body = { channel_api_key: 'eck_valid', callback_url: 'https://example.com/cb', callback_token: 'session-token', refresh: true };

        beforeAll(async () => {
            await registerDevice(deviceId);
        });

        beforeEach(() => {
            db.updateChannelCallback.mockClear();
            db.refreshChannelCallback.mockClear();
        });

        it('uses the conditional write, never the unconditional one', async () => {
            db.getChannelAccountByKey.mockResolvedValueOnce(account);
            const res = await post('/api/channel/register').send(body);
            expect(res.status).toBe(200);
            expect(res.body.registered).toBe(true);
            expect(db.refreshChannelCallback).toHaveBeenCalledWith('eck_valid', 'https://example.com/cb', 'session-token', null, null);
            expect(db.updateChannelCallback).not.toHaveBeenCalled();
        });

        it('leaves a callback owned by another session alone', async () => {
            db.getChannelAccountByKey.mockResolvedValueOnce(account);
            db.refreshChannelCallback.mockResolvedValueOnce({ ok: true, registered: false, healed: false });
            const res = await post('/api/channel/register').send(body);
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ success: true, registered: false, reason: 'claimed_by_other_session', deviceId, accountId: 7 });
            expect(db.updateChannelCallback).not.toHaveBeenCalled();
        });

        it('returns 500 when the refresh write fails', async () => {
            db.getChannelAccountByKey.mockResolvedValueOnce(account);
            db.refreshChannelCallback.mockResolvedValueOnce({ ok: false, registered: false, healed: false });
            const res = await post('/api/channel/register').send(body);
            expect(res.status).toBe(500);
        });

        it('requires a callback_token', async () => {
            db.getChannelAccountByKey.mockResolvedValueOnce(account);
            const res = await post('/api/channel/register').send({ ...body, callback_token: undefined });
            expect(res.status).toBe(400);
            expect(db.refreshChannelCallback).not.toHaveBeenCalled();
            expect(db.updateChannelCallback).not.toHaveBeenCalled();
        });

        it('only a literal true selects refresh mode', async () => {
            db.getChannelAccountByKey.mockResolvedValueOnce(account);
            await post('/api/channel/register').send({ ...body, refresh: 'true' });
            expect(db.refreshChannelCallback).not.toHaveBeenCalled();
            expect(db.updateChannelCallback).toHaveBeenCalled();
        });
    });
});

// ── DELETE /api/channel/register ──

describe('DELETE /api/channel/register', () => {
    it('returns 401 without channel_api_key', async () => {
        const res = await del('/api/channel/register').send({});
        expect(res.status).toBe(401);
    });

    const account = { id: 1, device_id: 'dev-1', channel_api_key: 'eck_valid' };

    it('unregisters successfully', async () => {
        db.getChannelAccountByKey.mockResolvedValueOnce(account);
        const res = await del('/api/channel/register')
            .send({ channel_api_key: 'eck_valid' });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.cleared).toBe(true);
    });

    it('never clears the callback unconditionally', async () => {
        db.clearChannelCallback.mockClear();
        db.getChannelAccountByKey.mockResolvedValueOnce(account);
        await del('/api/channel/register').send({ channel_api_key: 'eck_valid' });
        expect(db.clearChannelCallback).not.toHaveBeenCalled();
    });

    it('passes callback_token so only the matching session is cleared', async () => {
        db.clearChannelCallbackIfCurrent.mockClear();
        db.getChannelAccountByKey.mockResolvedValueOnce(account);
        await del('/api/channel/register')
            .send({ channel_api_key: 'eck_valid', callback_token: 'session-token' });
        expect(db.clearChannelCallbackIfCurrent).toHaveBeenCalledWith('eck_valid', {
            callbackToken: 'session-token',
            minAgeMs: 30_000
        });
    });

    it('treats an omitted or null callback_token as a legacy request', async () => {
        for (const body of [{}, { callback_token: null }]) {
            db.clearChannelCallbackIfCurrent.mockClear();
            db.getChannelAccountByKey.mockResolvedValueOnce(account);
            await del('/api/channel/register').send({ channel_api_key: 'eck_valid', ...body });
            expect(db.clearChannelCallbackIfCurrent).toHaveBeenCalledWith('eck_valid', {
                callbackToken: null,
                minAgeMs: 30_000
            });
        }
    });

    it('rejects a malformed callback_token instead of treating it as legacy', async () => {
        for (const callback_token of ['', 42, { a: 1 }, true]) {
            db.clearChannelCallbackIfCurrent.mockClear();
            db.getChannelAccountByKey.mockResolvedValueOnce(account);
            const res = await del('/api/channel/register').send({ channel_api_key: 'eck_valid', callback_token });
            expect(res.status).toBe(400);
            expect(db.clearChannelCallbackIfCurrent).not.toHaveBeenCalled();
        }
    });

    it('answers 200 with cleared:false when a newer session owns the callback', async () => {
        db.getChannelAccountByKey.mockResolvedValueOnce(account);
        db.clearChannelCallbackIfCurrent.mockResolvedValueOnce({ ok: true, cleared: false });
        const res = await del('/api/channel/register')
            .send({ channel_api_key: 'eck_valid', callback_token: 'old-session-token' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, cleared: false, reason: 'not_current' });
    });

    it('returns 500 when the database update fails', async () => {
        db.getChannelAccountByKey.mockResolvedValueOnce(account);
        db.clearChannelCallbackIfCurrent.mockResolvedValueOnce({ ok: false, cleared: false });
        const res = await del('/api/channel/register')
            .send({ channel_api_key: 'eck_valid', callback_token: 'session-token' });
        expect(res.status).toBe(500);
        expect(res.body.success).toBe(false);
    });
});

// ── POST /api/channel/bind ──

describe('POST /api/channel/bind', () => {
    it('returns 401 without channel_api_key', async () => {
        const res = await post('/api/channel/bind').send({});
        expect(res.status).toBe(401);
    });

    it('returns 403 for invalid api key', async () => {
        db.getChannelAccountByKey.mockResolvedValueOnce(null);
        const res = await post('/api/channel/bind')
            .send({ channel_api_key: 'bad_key' });
        expect(res.status).toBe(403);
    });
});

// ── POST /api/channel/message ──

describe('POST /api/channel/message', () => {
    it('returns 400 when required fields are missing', async () => {
        const res = await post('/api/channel/message').send({});
        expect(res.status).toBe(400);
        expect(res.body.message).toContain('required');
    });

    it('returns 400 when only channel_api_key is provided', async () => {
        const res = await post('/api/channel/message')
            .send({ channel_api_key: 'eck_test' });
        expect(res.status).toBe(400);
    });

    it('returns 403 for invalid api key when all fields provided', async () => {
        db.getChannelAccountByKey.mockResolvedValueOnce(null);
        const res = await post('/api/channel/message')
            .send({ channel_api_key: 'bad_key', deviceId: 'dev-1', entityId: 0, botSecret: 'bs' });
        expect(res.status).toBe(403);
    });
});
