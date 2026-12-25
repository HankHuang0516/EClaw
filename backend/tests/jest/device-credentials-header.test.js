/**
 * X-Device-Credentials tells an app that the deviceSecret it sent no longer
 * works, so it can ask the user to sign in again.
 */

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@localhost:5432/test';

require('./helpers/mock-setup');
jest.doMock('../../auth', () => jest.requireActual('../../auth'));

const request = require('supertest');
const rotation = require('../../device-secret-rotation');

const ACCOUNT = { id: 'cred-account', secret: 'account-secret' };
const HEADER = 'x-device-credentials';

let app;
let pools;
let lookupFails;

const post = (path, body) => request(app).post(path).set('Host', 'localhost').send(body);
// Refuses unknown devices and wrong secrets without looking at anything else.
const vote = (body) => post('/api/free-bot-tos/agree', body);

beforeAll(async () => {
    app = require('../../index');
    // restoreMocks forgets these before the first test
    pools = require('pg').Pool.mock.results.map(r => r.value).filter(Boolean);
});

beforeEach(async () => {
    lookupFails = false;
    for (const pool of pools) {
        pool.query = jest.fn(async (sql, params = []) => {
            if (!sql.includes('has_account')) return { rows: [], rowCount: 0 };
            if (lookupFails) throw new Error('no connection');
            const mine = params[0] === ACCOUNT.id;
            return { rows: [{ account_secret: mine ? ACCOUNT.secret : null, has_account: mine, has_data: false }] };
        });
    }
    delete app.devices[ACCOUNT.id];
    app.devices['cred-known'] = { deviceId: 'cred-known', deviceSecret: 'current', createdAt: Date.now(), entities: {}, nextEntityId: 1 };
});

afterAll(async () => {
    await new Promise(resolve => app.httpServer.close(resolve));
});

it('is set when a known device refuses the secret, and the same way for an unknown device', async () => {
    const known = await vote({ deviceId: 'cred-known', deviceSecret: 'old' });
    const unknown = await vote({ deviceId: 'cred-unknown', deviceSecret: 'old' });
    for (const res of [known, unknown]) {
        expect(res.status).toBe(403);
        expect(res.headers[HEADER]).toBe('invalid');
    }
    expect(unknown.body).toEqual(known.body);
});

it('is set for credentials in the query and in headers', async () => {
    const inQuery = await request(app).get('/api/auth/bind-email/status?deviceId=cred-known&deviceSecret=old').set('Host', 'localhost');
    expect(inQuery.headers[HEADER]).toBe('invalid');
    const inHeader = await post('/api/client/cross-speak', { deviceId: 'cred-known', fromEntityId: -1, targetCode: 'abc123', text: 'hi' }).set('x-device-secret', 'old');
    expect(inHeader.headers[HEADER]).toBe('invalid');
});

it('is not set for the current secret, whatever the answer', async () => {
    const res = await post('/api/client/cross-speak', { deviceId: 'cred-known', deviceSecret: 'current', fromEntityId: -1, targetCode: 'abc123', text: 'hi' });
    expect(res.status).toBe(404); // target not found
    expect(res.headers[HEADER]).toBeUndefined();
});

it('is not set for the previous secret during its grace period', async () => {
    const accepted = jest.spyOn(rotation, 'inGrace').mockReturnValue(true);
    const safeEqual = require('../../safe-equal');
    const orPrevious = safeEqual.orPrevious;
    safeEqual.orPrevious = (_current, provided) => provided === 'previous';
    try {
        const res = await vote({ deviceId: 'cred-known', deviceSecret: 'previous' });
        expect(res.status).toBe(403);
        expect(res.headers['x-device-secret-stale']).toBe('1');
        expect(res.headers[HEADER]).toBeUndefined();
    } finally {
        safeEqual.orPrevious = orPrevious;
        accepted.mockRestore();
    }
});

it('is not set when a new phone registers for the first time', async () => {
    const res = await post('/api/device/register', { deviceId: 'cred-first', deviceSecret: 's', entityId: 0 });
    expect(res.status).toBe(200);
    expect(res.headers[HEADER]).toBeUndefined();
});

it('is not set without a deviceSecret', async () => {
    const res = await post('/api/client/speak', { deviceId: 'cred-known', entityId: 0, text: 'hi' });
    expect(res.status).toBe(401);
    expect(res.headers[HEADER]).toBeUndefined();
});

it('is not set while the device cannot be looked up', async () => {
    lookupFails = true;
    expect((await vote({ deviceId: ACCOUNT.id, deviceSecret: ACCOUNT.secret })).headers[HEADER]).toBeUndefined();
    const register = await post('/api/device/register', { deviceId: ACCOUNT.id, deviceSecret: ACCOUNT.secret, entityId: 0 });
    expect(register.status).toBe(503);
    expect(register.headers[HEADER]).toBeUndefined();
});

it('an app that returns after a long break keeps its sign-in on any route', async () => {
    const res = await post('/api/client/cross-speak', { deviceId: ACCOUNT.id, deviceSecret: ACCOUNT.secret, fromEntityId: -1, targetCode: 'abc123', text: 'hi' });
    expect(res.headers[HEADER]).toBeUndefined();
    expect(app.devices[ACCOUNT.id].deviceSecret).toBe(ACCOUNT.secret);
});

it('can be read by a page on another origin', async () => {
    const res = await vote({ deviceId: 'cred-known', deviceSecret: 'old' }).set('Origin', 'http://localhost:3000');
    expect(res.headers['access-control-expose-headers']).toMatch(/X-Device-Credentials/);
    expect(res.headers['access-control-expose-headers']).toMatch(/X-Device-Secret-Stale/);
});
