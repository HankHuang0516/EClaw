/**
 * "Sign in with Google / Facebook" in the Android app: the phone has to end up on
 * the account's device. Released versions (up to 1.1.17) read `deviceId` and
 * `deviceSecret` from the top level of the response, the web reads `user`.
 * Runs the real /oauth routes and the real device check against a fake database.
 */
process.env.GOOGLE_CLIENT_ID = 'test-client';
process.env.FACEBOOK_APP_ID = 'test-app';
process.env.FACEBOOK_APP_SECRET = 'test-app-secret';

const mockQuery = jest.fn();
jest.mock('pg', () => ({
    Pool: jest.fn().mockImplementation(() => ({ query: mockQuery, connect: jest.fn(), end: jest.fn() })),
}));
const mockVerify = jest.fn();
jest.mock('google-auth-library', () => ({ OAuth2Client: jest.fn().mockImplementation(() => ({ verifyIdToken: mockVerify })) }));
jest.mock('resend', () => ({ Resend: jest.fn().mockImplementation(() => ({ emails: { send: jest.fn() } })) }));

const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const createDeviceClaims = require('../../device-claim');

const realFetch = global.fetch;
let accounts, content, devices, app;

const account = (name, extra = {}) => ({
    id: `user-${name}`, email: `${name}@example.test`, google_id: `g-${name}`, facebook_id: `f-${name}`,
    device_id: `device-${name}`, device_secret: `secret-${name}`, subscription_status: 'free', ...extra,
});

function database(sql, params = []) {
    const found = (column) => ({ rows: accounts.filter((a) => a[column] === params[0]) });
    if (/AS has_account/.test(sql)) {
        if (content.broken) throw new Error('connection lost');
        const mine = accounts.find((a) => a.device_id === params[0]);
        const tables = (content[params[0]] || []).filter((t) => new RegExp(`FROM ${t} `).test(sql));
        return { rows: [{ account_secret: mine ? mine.device_secret : null, has_account: !!mine, has_data: tables.length > 0 }] };
    }
    const select = sql.match(/^\s*SELECT \* FROM user_accounts WHERE (\w+) = \$1/);
    if (select) return found(select[1]);
    if (/INSERT INTO user_accounts/.test(sql)) {
        const provider = sql.match(/\(email, (\w+),/)[1];
        const row = account('new', { email: params[0], google_id: null, facebook_id: null, [provider]: params[1], device_id: params[6], device_secret: params[7] });
        accounts.push(row);
        return { rows: [row] };
    }
    return { rows: [], rowCount: 0 };
}

beforeEach(() => {
    accounts = [account('a'), account('b')];
    content = {};
    devices = {};
    mockQuery.mockReset().mockImplementation(async (sql, params) => database(sql, params));
    mockVerify.mockReset().mockImplementation(async ({ idToken }) => {
        if (!idToken.startsWith('ok:')) throw new Error('Wrong number of segments');
        const name = idToken.slice(3);
        return { getPayload: () => ({ sub: `g-${name}`, email: `${name}@example.test`, email_verified: true }) };
    });
    global.fetch = jest.fn(async (url) => {
        const name = (decodeURIComponent(String(url)).match(/access_token=ok:(\w+)/) || [])[1];
        return name
            ? { ok: true, json: async () => ({ id: `f-${name}`, email: `${name}@example.test` }) }
            : { ok: false, text: async () => 'invalid' };
    });
    const load = (id, secret) => (devices[id] = devices[id] || { deviceId: id, deviceSecret: secret, entities: {} });
    accounts.forEach((a) => load(a.device_id, a.device_secret));
    jest.isolateModules(() => {
        const auth = require('../../auth')(devices, load, undefined, { canLeaveDevice: (...args) => claims.canLeave(...args) });
        const claims = createDeviceClaims({ devices, getOrCreateDevice: load, getPool: () => auth.pool });
        app = express().use(express.json()).use('/api/auth', auth.router);
    });
});
afterEach(() => { global.fetch = realFetch; });

// What the released app sends and how it reads the answer (SettingsActivity.sendOAuthToBackend).
const SEND = {
    google: (name, phone) => ({ idToken: `ok:${name}`, deviceId: phone.deviceId, deviceSecret: phone.deviceSecret }),
    facebook: (name, phone) => ({ accessToken: `ok:${name}`, deviceId: phone.deviceId, deviceSecret: phone.deviceSecret }),
};
async function signInOnPhone(provider, name, phone) {
    const res = await request(app).post(`/api/auth/oauth/${provider}`).send(SEND[provider](name, phone));
    const { deviceId, deviceSecret } = res.body;
    const after = res.body.success && deviceId != null && deviceSecret != null ? { deviceId, deviceSecret } : phone;
    return { res, after };
}
const newPhone = (id = 'device-phone') => {
    devices[id] = { deviceId: id, deviceSecret: 'secret-phone', entities: { 0: { isBound: false } } };
    return { deviceId: id, deviceSecret: 'secret-phone' };
};
const phoneOf = (name) => ({ deviceId: `device-${name}`, deviceSecret: `secret-${name}` });

describe.each(['google', 'facebook'])('%s sign-in in the Android app', (provider) => {
    test('a new phone ends up on the device of the account', async () => {
        const { res, after } = await signInOnPhone(provider, 'a', newPhone());
        expect(res.status).toBe(200);
        expect(after).toEqual(phoneOf('a'));
    });

    test('an account found by its email works the same', async () => {
        accounts[0].google_id = accounts[0].facebook_id = null;
        expect((await signInOnPhone(provider, 'a', newPhone())).after).toEqual(phoneOf('a'));
    });

    test('a phone signed in to another account moves over; that account can sign in again', async () => {
        content['device-b'] = ['chat_messages'];
        expect((await signInOnPhone(provider, 'a', phoneOf('b'))).after).toEqual(phoneOf('a'));
        expect((await signInOnPhone(provider, 'b', phoneOf('a'))).after).toEqual(phoneOf('b'));
    });

    test('a phone that missed a change of the secret gets the current one', async () => {
        accounts[0].device_secret = devices['device-a'].deviceSecret = 'secret-a2';
        const { after } = await signInOnPhone(provider, 'a', phoneOf('a'));
        expect(after).toEqual({ deviceId: 'device-a', deviceSecret: 'secret-a2' });
    });

    test.each(['chat_messages', 'kanban_cards', 'mission_dashboard', 'entities', 'entity_trash', 'invite_rewards'])(
        'a phone with something in %s and no account keeps its own device', async (table) => {
            const phone = newPhone();
            content[phone.deviceId] = [table];
            const { res, after } = await signInOnPhone(provider, 'a', phone);
            expect(after).toEqual(phone);
            expect(res.body).toMatchObject({ success: true, user: { deviceId: 'device-a' } });
        });

    test('so does one with a bot that is not saved yet', async () => {
        const phone = newPhone();
        devices[phone.deviceId].entities[0] = { isBound: true };
        expect((await signInOnPhone(provider, 'a', phone)).after).toEqual(phone);
    });

    test('so does one whose content cannot be checked, or whose device is not loaded', async () => {
        const phone = newPhone();
        content = { broken: true };
        expect((await signInOnPhone(provider, 'a', phone)).after).toEqual(phone);
        content = { [phone.deviceId]: ['chat_messages'] };
        delete devices[phone.deviceId];
        expect((await signInOnPhone(provider, 'a', phone)).after).toEqual(phone);
    });

    test('a secret that changed during the sign-in is not handed out', async () => {
        const phone = newPhone();
        devices['device-a'].deviceSecret = 'secret-a2';
        expect((await signInOnPhone(provider, 'a', phone)).after).toEqual(phone);
    });

    test('first sign-in ever: the phone keeps its device and content, now with an account', async () => {
        const phone = newPhone();
        content[phone.deviceId] = ['chat_messages'];
        const { res, after } = await signInOnPhone(provider, 'c', phone);
        expect(after).toEqual(phone);
        expect(res.body.user).toMatchObject({ isNewAccount: true, deviceId: phone.deviceId });
        expect(accounts).toHaveLength(3);
        expect(accounts[2]).toMatchObject({ device_id: phone.deviceId, device_secret: phone.deviceSecret });
    });

    test('a login that did not pass the check gets nothing', async () => {
        const phone = newPhone();
        for (const body of [
            { idToken: 'other', accessToken: 'other', ...phone },
            { idToken: 'other', accessToken: 'other', deviceId: 'device-a', deviceSecret: 'guess' },
            { deviceId: 'device-a', deviceSecret: 'guess' },
        ]) {
            const res = await request(app).post(`/api/auth/oauth/${provider}`).send(body);
            expect(res.status).toBeGreaterThanOrEqual(400);
            expect(JSON.stringify(res.body)).not.toMatch(/secret-|device-a/);
        }
        expect(accounts).toHaveLength(2);
    });

    test('someone else\'s device id does not lead to that device', async () => {
        const { res, after } = await signInOnPhone(provider, 'c', { deviceId: 'device-a', deviceSecret: 'guess' });
        expect(JSON.stringify(res.body)).not.toContain('secret-a');
        expect(after.deviceId).not.toBe('device-a');
    });
});

test('the web answer is the same as before: everything under user', async () => {
    const res = await request(app).post('/api/auth/oauth/facebook').send({ accessToken: 'ok:a' });
    expect(Object.keys(res.body).sort()).toEqual(['authToken', 'success', 'user']);
    expect(res.body.user).toMatchObject({ ...phoneOf('a'), isNewAccount: false, googleLinked: true, facebookLinked: true });
});

test('the iPhone app (Sign in with Apple) gets the same answer as before', async () => {
    accounts[0].apple_id = 'apple-a';
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }] }) }));
    const identityToken = jwt.sign({}, privateKey, { algorithm: 'RS256', keyid: 'k1', subject: 'apple-a', audience: 'com.eclawbot.app', issuer: 'https://appleid.apple.com' });
    const res = await request(app).post('/api/auth/oauth/apple').send({ identityToken, ...newPhone() });
    expect(Object.keys(res.body).sort()).toEqual(['authToken', 'success', 'user']);
    expect(res.body.user).toMatchObject(phoneOf('a'));
});

test('the server gives the sign-in routes the device check', () => {
    const index = require('fs').readFileSync(require('path').join(__dirname, '../../index.js'), 'utf8');
    expect(/require\('\.\/auth'\)\(devices, getOrCreateDevice, serverLog, \{\s*canLeaveDevice: \(\.\.\.args\) => deviceClaims\.canLeave\(\.\.\.args\),\s*\}\)/.test(index)).toBe(true);
});
