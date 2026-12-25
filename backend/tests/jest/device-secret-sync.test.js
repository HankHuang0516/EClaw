/**
 * Rotating a device secret keeps every place that hands the secret out in step:
 * the device row, the linked account row, and the next sign-in.
 */

require('./helpers/mock-setup');
// Sign-in is under test here, so use the real module (mock-setup stubs it).
jest.doMock('../../auth', () => jest.requireActual('../../auth'));

const bcrypt = require('bcrypt');
const { Pool } = require('pg');

// Small stateful stand-in for the two tables involved. BEGIN/ROLLBACK restore a
// snapshot, so a half-finished rotation is visible to the assertions.
const state = { devices: {}, accounts: [], grace: {}, failOn: null };
let snapshot = null;

async function query(sql, params = []) {
    const text = String(sql).replace(/\s+/g, ' ').trim();
    if (state.failOn && state.failOn.test(text)) throw new Error('simulated failure');
    if (text === 'BEGIN') { snapshot = JSON.stringify([state.devices, state.accounts, state.grace]); return { rows: [], rowCount: 0 }; }
    if (text === 'ROLLBACK' && snapshot) { [state.devices, state.accounts, state.grace] = JSON.parse(snapshot); return { rows: [], rowCount: 0 }; }
    if (/^UPDATE devices SET device_secret/i.test(text)) {
        const [secret, , id] = params;
        if (!(id in state.devices)) return { rows: [], rowCount: 0 };
        state.devices[id] = secret;
        return { rows: [], rowCount: 1 };
    }
    if (/^UPDATE user_accounts SET device_secret/i.test(text)) {
        const hits = state.accounts.filter((a) => a.device_id === params[1]);
        hits.forEach((a) => { a.device_secret = params[0]; });
        return { rows: [], rowCount: hits.length };
    }
    if (/^INSERT INTO device_secret_grace/i.test(text)) {
        state.grace[params[0]] = { device_id: params[0], current_sha256: params[1], previous_sha256: params[2], expires_at: String(params[3]) };
        return { rows: [], rowCount: 1 };
    }
    if (/^DELETE FROM device_secret_grace WHERE device_id/i.test(text)) { delete state.grace[params[0]]; return { rows: [], rowCount: 1 }; }
    if (/^SELECT .* FROM device_secret_grace/i.test(text)) return { rows: Object.values(state.grace), rowCount: 0 };
    if (/^SELECT .* FROM user_accounts WHERE email/i.test(text)) return { rows: state.accounts.filter((a) => a.email === params[0]).map((a) => ({ ...a })) };
    if (/^SELECT .* FROM user_accounts WHERE id/i.test(text)) return { rows: state.accounts.filter((a) => a.id === params[0]).map((a) => ({ ...a })) };
    if (/^SELECT .* FROM user_accounts WHERE device_id/i.test(text)) return { rows: state.accounts.filter((a) => a.device_id === params[0]).map((a) => ({ ...a })) };
    return { rows: [], rowCount: 0 };
}

Pool.mockImplementation(() => ({
    query: jest.fn(query),
    connect: jest.fn(async () => ({ query: jest.fn(query), release: jest.fn() })),
    end: jest.fn().mockResolvedValue(undefined),
}));

const request = require('supertest');
const PASSWORD = 'example-pass-1';
let app;

beforeAll(() => { app = require('../../index'); });
afterAll(async () => {
    await new Promise((resolve) => require('../../index').httpServer.close(resolve));
    jest.resetModules();
});
afterEach(() => { state.failOn = null; });

const post = (path, body) => request(app).post(path).set('Host', 'localhost').send(body);
const status = (deviceId, deviceSecret) => post('/api/device/status', { deviceId, deviceSecret, entityId: 0 });
const rotate = (deviceId, deviceSecret) => post('/api/device/rotate-secret', { deviceId, deviceSecret });
const login = (deviceId) => post('/api/auth/login', { email: `${deviceId}@example.test`, password: PASSWORD });

async function setup(deviceId) {
    const secret = `example-secret-${deviceId}`;
    await post('/api/device/register', { deviceId, deviceSecret: secret, entityId: 0 });
    state.devices[deviceId] = secret;
    state.accounts.push({
        id: `user-${deviceId}`, email: `${deviceId}@example.test`, device_id: deviceId, device_secret: secret,
        password_hash: await bcrypt.hash(PASSWORD, 4), email_verified: true, language: 'en',
    });
    return secret;
}

describe('rotating keeps the account in step', () => {
    test('signing in again after a rotation returns the new secret', async () => {
        const old = await setup('sync-login');
        const rotated = await rotate('sync-login', old);
        expect(rotated.status).toBe(200);

        const res = await login('sync-login');
        expect(res.status).toBe(200);
        expect(res.body.user.deviceSecret).toBe(rotated.body.newDeviceSecret);
        expect((await status('sync-login', res.body.user.deviceSecret)).status).toBe(200);
    });

    test('a failed account update leaves everything on the old secret', async () => {
        const old = await setup('sync-rollback');
        state.failOn = /^UPDATE user_accounts SET device_secret/i;
        expect((await rotate('sync-rollback', old)).status).toBe(500);
        state.failOn = null;

        expect(state.devices['sync-rollback']).toBe(old);
        expect((await status('sync-rollback', old)).status).toBe(200);
        expect((await login('sync-rollback')).body.user.deviceSecret).toBe(old);
    });

    test('without the operator setting the old secret stops at once', async () => {
        const old = await setup('sync-off');
        const rotated = await rotate('sync-off', old);
        expect(rotated.body.previousSecretValidUntil).toBeUndefined();
        const res = await status('sync-off', old);
        expect(res.status).toBe(403);
        expect(res.headers['x-device-secret-stale']).toBeUndefined();
    });
});

describe('grace period for a listed device', () => {
    const rotation = require('../../device-secret-rotation');
    const HOUR = 60 * 60 * 1000;
    beforeEach(() => { process.env.DEVICE_SECRET_GRACE_DEVICES = 'grace-a, grace-b,grace-c,grace-d,grace-e'; });
    afterEach(() => {
        jest.restoreAllMocks();
        delete process.env.DEVICE_SECRET_GRACE_DEVICES;
        delete process.env.DEVICE_SECRET_GRACE_HOURS;
    });

    test('old and new secret both work, and only the old one is marked', async () => {
        const old = await setup('grace-a');
        const rotated = await rotate('grace-a', old);
        expect(Date.parse(rotated.body.previousSecretValidUntil)).toBeGreaterThan(Date.now() + 23 * HOUR);

        const withOld = await status('grace-a', old);
        expect(withOld.status).toBe(200);
        expect(withOld.headers['x-device-secret-stale']).toBe('1');
        expect(JSON.stringify(withOld.body)).not.toContain(rotated.body.newDeviceSecret);

        const withNew = await status('grace-a', rotated.body.newDeviceSecret);
        expect(withNew.status).toBe(200);
        expect(withNew.headers['x-device-secret-stale']).toBeUndefined();
        expect((await status('grace-a', 'example-other')).status).toBe(403);
    });

    test('the old secret cannot sign in, link an account or rotate; a session gets the new one', async () => {
        const old = await setup('grace-b');
        const session = (await login('grace-b')).body.authToken;
        const rotated = await rotate('grace-b', old);

        expect((await post('/api/auth/device-login', { deviceId: 'grace-b', deviceSecret: old })).status).toBe(401);
        expect((await post('/api/auth/bind-email', {
            deviceId: 'grace-b', deviceSecret: old, email: 'other@example.test', password: PASSWORD,
        })).status).not.toBe(200);
        expect((await rotate('grace-b', old)).status).toBe(401);

        const me = await request(app).get('/api/auth/me').set('Host', 'localhost').set('Authorization', `Bearer ${session}`);
        expect(me.body.user.deviceSecret).toBe(rotated.body.newDeviceSecret);
    });

    test('it ends by itself', async () => {
        const old = await setup('grace-c');
        await rotate('grace-c', old);
        const later = Date.now() + 25 * HOUR;
        jest.spyOn(Date, 'now').mockReturnValue(later);
        expect((await status('grace-c', old)).status).toBe(403);
    });

    test('rotating again ends the earlier one', async () => {
        const first = await setup('grace-d');
        const second = (await rotate('grace-d', first)).body.newDeviceSecret;
        await rotate('grace-d', second);
        expect((await status('grace-d', first)).status).toBe(403);
        expect((await status('grace-d', second)).status).toBe(200);
    });

    test('it survives a restart and stores digests only', async () => {
        const old = await setup('grace-e');
        const current = (await rotate('grace-e', old)).body.newDeviceSecret;
        const stored = JSON.stringify(state.grace['grace-e']);
        expect(stored).not.toContain(old);
        expect(stored).not.toContain(current);

        await rotation.loadGrace({ query: async () => ({ rows: [] }) });
        expect((await status('grace-e', old)).status).toBe(403);
        await rotation.loadGrace({ query });
        expect((await status('grace-e', old)).status).toBe(200);
    });

    test('the length is capped and an odd value falls back to the default', () => {
        const until = (hours) => rotation.graceUntilFor('d', 0, { DEVICE_SECRET_GRACE_DEVICES: 'd', DEVICE_SECRET_GRACE_HOURS: hours });
        expect(until('6')).toBe(6 * HOUR);
        expect(until('9999')).toBe(rotation.MAX_GRACE_HOURS * HOUR);
        expect(until('abc')).toBe(24 * HOUR);
        expect(rotation.graceUntilFor('d', 0, {})).toBeNull();
    });
});
