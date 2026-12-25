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
const state = { devices: {}, accounts: [], grace: {}, cutoffs: [], failOn: null, noCutoffColumn: false, beforeRead: null };
let snapshot = null;

async function query(sql, params = []) {
    const text = String(sql).replace(/\s+/g, ' ').trim();
    if (state.failOn && state.failOn.test(text)) throw new Error('simulated failure');
    if (text === 'BEGIN') { snapshot = JSON.stringify([state.devices, state.accounts, state.grace, state.cutoffs]); return { rows: [], rowCount: 0 }; }
    if (text === 'ROLLBACK' && snapshot) { [state.devices, state.accounts, state.grace, state.cutoffs] = JSON.parse(snapshot); return { rows: [], rowCount: 0 }; }
    if (/sessions_valid_after/.test(text) && state.noCutoffColumn) {
        throw Object.assign(new Error('column "sessions_valid_after" does not exist'), { code: '42703' });
    }
    const cutoffTable = /^SELECT \w+ AS key, sessions_valid_after FROM (\w+)/.exec(text);
    if (cutoffTable) return { rows: state.cutoffs.filter((c) => c.table === cutoffTable[1] && (!params.length || c.key === params[0])) };
    if (/^UPDATE devices SET device_secret/i.test(text)) {
        const [secret, , validAfter, id] = params;
        state.cutoffs.push({ table: 'devices', key: id, sessions_valid_after: String(validAfter) });
        if (!(id in state.devices)) return { rows: [], rowCount: 0 };
        state.devices[id] = secret;
        return { rows: [], rowCount: 1 };
    }
    if (/^UPDATE user_accounts SET device_secret/i.test(text)) {
        const hits = state.accounts.filter((a) => a.device_id === params[2]);
        hits.forEach((a) => {
            a.device_secret = params[0];
            state.cutoffs.push({ table: 'user_accounts', key: a.id, sessions_valid_after: String(params[1]) });
        });
        return { rows: hits.map((a) => ({ id: a.id })), rowCount: hits.length };
    }
    if (/^INSERT INTO device_secret_grace/i.test(text)) {
        state.grace[params[0]] = { device_id: params[0], current_sha256: params[1], previous_sha256: params[2], expires_at: String(params[3]) };
        return { rows: [], rowCount: 1 };
    }
    if (/^DELETE FROM device_secret_grace WHERE expires_at/i.test(text)) {
        const [now, listed] = params;
        Object.values(state.grace).filter((g) => Number(g.expires_at) <= now || !listed.includes(g.device_id)).forEach((g) => delete state.grace[g.device_id]);
        return { rows: [], rowCount: 0 };
    }
    if (/^DELETE FROM device_secret_grace WHERE device_id/i.test(text)) { delete state.grace[params[0]]; return { rows: [], rowCount: 1 }; }
    if (/^SELECT .* FROM device_secret_grace/i.test(text)) return { rows: Object.values(state.grace), rowCount: 0 };
    if (/^SELECT .* FROM user_accounts WHERE email/i.test(text)) return { rows: state.accounts.filter((a) => a.email === params[0]).map((a) => ({ ...a })) };
    if (/^SELECT .* FROM user_accounts WHERE id/i.test(text)) {
        if (state.beforeRead) await state.beforeRead();
        const cutoff = (id) => (state.cutoffs.filter((c) => c.table === 'user_accounts' && c.key === id).pop() || {}).sessions_valid_after;
        return { rows: state.accounts.filter((a) => a.id === params[0]).map((a) => ({ ...a, sessions_valid_after: cutoff(a.id) || null })) };
    }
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
const me = (token) => request(app).get('/api/auth/me').set('Host', 'localhost').set('Authorization', `Bearer ${token}`);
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

describe('earlier sign-ins end when the secret changes', () => {
    const jwt = require('jsonwebtoken');
    const sessionCutoff = require('../../session-cutoff');
    const cookie = (token) => ['Cookie', `eclaw_session=${token}`];
    const refresh = (token) => request(app).post('/api/auth/refresh').set('Host', 'localhost').set('Authorization', `Bearer ${token}`);
    const forge = (payload) => jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '7d' });
    const signedIn = (deviceId) => forge({ userId: `user-${deviceId}`, deviceId }); // sign-in itself is rate limited

    test('an earlier session cannot read the new secret, renew itself or use device routes', async () => {
        const old = await setup('cut-a');
        const before = (await login('cut-a')).body.authToken;
        expect((await me(before)).status).toBe(200);
        const rotated = await rotate('cut-a', old);
        expect(rotated.body.authToken).toBeUndefined();

        for (const res of [await me(before), await refresh(before)]) {
            expect(res.status).toBe(401);
            expect(res.body.reason).toBe('token_expired');
        }
        const session = await request(app).get('/api/auth/session').set('Host', 'localhost').set(...cookie(before));
        expect(JSON.stringify(session.body)).not.toContain(rotated.body.newDeviceSecret);
        const rename = await request(app).put('/api/device/entity/name').set('Host', 'localhost').set(...cookie(before)).send({ entityId: 0, name: 'x' });
        expect(rename.status).toBe(400);
    });

    test('a session without an account, or signed while the rotation ran, ends too', async () => {
        const old = await setup('cut-b');
        await rotate('cut-b', old);
        const now = Math.floor(Date.now() / 1000);
        expect((await me(forge({ userId: null, deviceId: 'cut-b' }))).status).toBe(401);
        expect((await me(forge({ userId: 'user-cut-b', deviceId: 'elsewhere' }))).status).toBe(401);
        expect((await me(forge({ userId: 'user-cut-b', deviceId: 'cut-b', iat: now + 5 }))).status).toBe(401);
    });

    test('the session that asked goes on, and signing in again works at once', async () => {
        const old = await setup('cut-c');
        const mine = (await login('cut-c')).body.authToken;
        const other = (await login('cut-c')).body.authToken;
        const rotated = await request(app).post('/api/device/rotate-secret').set('Host', 'localhost')
            .set(...cookie(mine)).send({ deviceId: 'cut-c', deviceSecret: old });
        expect(rotated.headers['set-cookie'].join()).toContain('eclaw_session=');

        expect((await me(rotated.body.authToken)).body.user.deviceSecret).toBe(rotated.body.newDeviceSecret);
        expect((await refresh(rotated.body.authToken)).status).toBe(200);
        expect((await me(other)).status).toBe(401);
        expect((await me((await login('cut-c')).body.authToken)).status).toBe(200);
        const device = await post('/api/auth/device-login', { deviceId: 'cut-c', deviceSecret: rotated.body.newDeviceSecret });
        expect((await me(device.body.authToken)).status).toBe(200);
    });

    test('a session of another device gets no new sign-in from the rotation', async () => {
        const old = await setup('cut-d');
        await setup('cut-e');
        const stranger = (await login('cut-e')).body.authToken;
        const rotated = await request(app).post('/api/device/rotate-secret').set('Host', 'localhost')
            .set(...cookie(stranger)).send({ deviceId: 'cut-d', deviceSecret: old });
        expect(rotated.status).toBe(200);
        expect(rotated.body.authToken).toBeUndefined();
        expect((await me(stranger)).status).toBe(200);
        expect((await refresh(stranger)).status).toBe(200);
    });

    test.each([['/api/auth/me', 401], ['/api/auth/session', 200]])('%s answers without the new secret when the rotation lands during the read', async (path, expected) => {
        const id = `cut-race-${expected}`;
        const old = await setup(id);
        const before = signedIn(id);
        let rotated;
        state.beforeRead = async () => { state.beforeRead = null; rotated = await rotate(id, old); };
        const res = await request(app).get(path).set('Host', 'localhost').set(...cookie(before));
        expect(rotated.status).toBe(200);
        expect(res.status).toBe(expected);
        expect(res.body.authenticated).not.toBe(true);
        expect(JSON.stringify(res.body)).not.toContain(rotated.body.newDeviceSecret);
    });

    test('a row written by a rotation that memory has not seen yet ends the session too', async () => {
        await setup('cut-row');
        const before = signedIn('cut-row');
        // Committed in the database; this process has not handled the reply yet.
        state.beforeRead = async () => {
            state.accounts.find((a) => a.id === 'user-cut-row').device_secret = 'example-newer';
            state.cutoffs.push({ table: 'user_accounts', key: 'user-cut-row', sessions_valid_after: String(Date.now() + 30000) });
        };
        const res = await me(before);
        state.beforeRead = null;
        expect(res.status).toBe(401);
        expect(JSON.stringify(res.body)).not.toContain('example-newer');
    });

    test('the server says whether the secret it returns is the one it accepts', async () => {
        const old = await setup('cut-flag');
        const token = signedIn('cut-flag');
        expect((await me(token)).body.user).toMatchObject({ deviceSecret: old, deviceSecretCurrent: true });
        state.accounts.find((a) => a.id === 'user-cut-flag').device_secret = 'example-outdated';
        expect((await me(token)).body.user.deviceSecretCurrent).toBe(false);
    });

    test('a failed rotation ends nobody', async () => {
        const old = await setup('cut-f');
        const token = signedIn('cut-f');
        state.failOn = /^COMMIT$/;
        expect((await rotate('cut-f', old)).status).toBe(500);
        state.failOn = null;
        expect((await me(token)).status).toBe(200);
    });

    test('before the column exists sign-in works as before and a rotation changes nothing', async () => {
        state.noCutoffColumn = true;
        try {
            expect(await sessionCutoff.load({ query })).toBe(true);
            const old = await setup('cut-g');
            const token = signedIn('cut-g');
            expect((await me(token)).status).toBe(200);
            expect((await refresh(token)).status).toBe(200);
            expect((await rotate('cut-g', old)).status).toBe(500);
            expect((await status('cut-g', old)).status).toBe(200);
            expect((await me(token)).status).toBe(200);
        } finally { state.noCutoffColumn = false; }
    });

    describe('after a restart', () => {
        const down = { query: async () => { throw new Error('connection lost'); } };
        let fresh;
        beforeEach(() => {
            jest.isolateModules(() => { fresh = require('../../session-cutoff'); });
            jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
        });
        afterEach(() => jest.useRealTimers());

        const verify = (token) => fresh.verifySession(token, process.env.JWT_SECRET);
        async function request503(pool, token) {
            const res = { status: jest.fn(() => res), set: jest.fn(() => res), json: jest.fn(() => res) };
            const next = jest.fn();
            await fresh.whenReady(() => pool)({ headers: { authorization: `Bearer ${token}` } }, res, next);
            return next.mock.calls.length ? 'continues' : res.status.mock.calls[0][0];
        }

        test('an unreadable token is passed on as signed out', async () => {
            const encode = (text) => Buffer.from(text).toString('base64url');
            const unreadable = `${encode('{"alg":"HS256","typ":"JWT"}')}.${encode('{not json')}.x`;
            expect(() => require('jsonwebtoken').decode(unreadable)).toThrow();
            fresh.begin();
            expect(await request503(down, unreadable)).toBe('continues');
            expect(await request503(down, 'x')).toBe('continues');
            expect(() => verify(unreadable)).toThrow();
        });

        test('stored cutoffs are read back', async () => {
            const old = await setup('cut-h');
            const before = signedIn('cut-h');
            await rotate('cut-h', old);
            expect(await fresh.load({ query })).toBe(true);
            expect(() => verify(before)).toThrow('session ended');
            expect(await request503(down, before)).toBe('continues');
        });

        test('while they cannot be read, an ended session stays out and nobody else is signed out', async () => {
            const old = await setup('cut-i');
            await setup('cut-j');
            const ended = signedIn('cut-i');
            const other = signedIn('cut-j');
            await rotate('cut-i', old);
            expect(await fresh.load(down)).toBe(false);

            // Database away: try again later, for both. Not a sign-out.
            for (const token of [ended, other]) {
                expect(await request503(down, token)).toBe(503);
                expect(() => verify(token)).toThrow('not loaded yet');
            }
            expect(await request503(down, '')).toBe('continues');

            // Known from the device rows alone.
            fresh.learnDevice({ device_id: 'cut-j', sessions_valid_after: null });
            fresh.learnDevice({ device_id: 'cut-i', sessions_valid_after: String(Date.now() + 30000) });
            expect(await request503(down, other)).toBe('continues');
            expect(() => verify(other)).not.toThrow();
            expect(() => verify(ended)).toThrow('session ended');
        });

        test('one lookup per session is enough until everything is loaded', async () => {
            const old = await setup('cut-k');
            await setup('cut-l');
            const ended = signedIn('cut-k');
            const other = signedIn('cut-l');
            await rotate('cut-k', old);
            fresh.begin();
            expect(await request503({ query }, ended)).toBe('continues');
            expect(await request503({ query }, other)).toBe('continues');
            expect(await request503(down, other)).toBe('continues');
            expect(() => verify(ended)).toThrow('session ended');
            expect(() => verify(other)).not.toThrow();
        });
    });
});

describe('accounts whose device changed earlier are brought in step at start', () => {
    const { alignAccounts } = require('../../device-secret-rotation');
    function pool(count) {
        const sent = [];
        return { sent, query: async (sql) => { sent.push(sql.replace(/\s+/g, ' ')); return { rows: [{ count: String(count) }], rowCount: count }; } };
    }
    test('counts first, writes only when something differs, and logs no values', async () => {
        const log = jest.spyOn(console, 'log').mockImplementation(() => {});
        try {
            const clean = pool(0);
            expect(await alignAccounts(clean)).toBe(0);
            expect(clean.sent.filter((sql) => /UPDATE/.test(sql))).toEqual([]);
            const behind = pool(2);
            expect(await alignAccounts(behind)).toBe(2);
            const write = behind.sent.find((sql) => /UPDATE/.test(sql));
            expect(write).toMatch(/SET device_secret = d\.device_secret, sessions_valid_after = \$1/);
            expect(write).toMatch(/UPDATE devices SET sessions_valid_after = \$1/);
            expect(log.mock.calls.flat().join()).toMatch(/out of step with their device: 2/);
        } finally { log.mockRestore(); }
    });
});

describe('grace period for a listed device', () => {
    const rotation = require('../../device-secret-rotation');
    const MINUTE = 60 * 1000;
    beforeEach(() => { process.env.DEVICE_SECRET_GRACE_DEVICES = 'grace-a, grace-b,grace-c,grace-d,grace-e'; });
    afterEach(() => {
        jest.restoreAllMocks();
        delete process.env.DEVICE_SECRET_GRACE_DEVICES;
        delete process.env.DEVICE_SECRET_GRACE_MINUTES;
    });

    test('old and new secret both work, and only the old one is marked', async () => {
        const old = await setup('grace-a');
        const rotated = await rotate('grace-a', old);
        expect(Date.parse(rotated.body.previousSecretValidUntil)).toBeLessThanOrEqual(Date.now() + 30 * MINUTE);

        const withOld = await status('grace-a', old); // reading messages, see device-secret-grace-scope.test.js
        expect(withOld.status).toBe(200);
        expect(withOld.headers['x-device-secret-stale']).toBe('1');
        expect(JSON.stringify(withOld.body)).not.toContain(rotated.body.newDeviceSecret);

        const withNew = await status('grace-a', rotated.body.newDeviceSecret);
        expect(withNew.status).toBe(200);
        expect(withNew.headers['x-device-secret-stale']).toBeUndefined();
        expect((await status('grace-a', 'example-other')).status).toBe(403);
    });

    test('the old secret cannot sign in, link an account or rotate, and an earlier session cannot read the new one', async () => {
        const old = await setup('grace-b');
        const session = (await login('grace-b')).body.authToken;
        const rotated = await rotate('grace-b', old);

        expect((await post('/api/auth/device-login', { deviceId: 'grace-b', deviceSecret: old })).status).toBe(401);
        expect((await post('/api/auth/bind-email', {
            deviceId: 'grace-b', deviceSecret: old, email: 'other@example.test', password: PASSWORD,
        })).status).not.toBe(200);
        expect((await rotate('grace-b', old)).status).toBe(401);

        const read = await me(session);
        expect(read.status).toBe(401);
        expect(JSON.stringify(read.body)).not.toContain(rotated.body.newDeviceSecret);
    });

    test('it ends by itself', async () => {
        const old = await setup('grace-c');
        await rotate('grace-c', old);
        const later = Date.now() + 31 * MINUTE;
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

    test('taking the device off the list and restarting ends it, for good', async () => {
        const old = await setup('grace-e');
        await rotate('grace-e', old);
        process.env.DEVICE_SECRET_GRACE_DEVICES = 'grace-a';
        await rotation.loadGrace({ query });
        expect((await status('grace-e', old)).status).toBe(403);
        expect(state.grace['grace-e']).toBeUndefined();
        process.env.DEVICE_SECRET_GRACE_DEVICES = 'grace-a,grace-e';
        await rotation.loadGrace({ query });
        expect((await status('grace-e', old)).status).toBe(403);
    });

    test('the length is capped and an odd value falls back to the default', () => {
        const until = (minutes) => rotation.graceUntilFor('d', 0, { DEVICE_SECRET_GRACE_DEVICES: 'd', DEVICE_SECRET_GRACE_MINUTES: minutes });
        expect(until('6')).toBe(6 * MINUTE);
        expect(until('9999')).toBe(120 * MINUTE);
        expect(until('abc')).toBe(30 * MINUTE);
        expect(rotation.graceUntilFor('d', 0, {})).toBeNull();
    });
});
