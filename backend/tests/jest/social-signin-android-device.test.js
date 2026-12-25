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
const BOARD = ['notes', 'skills', 'souls']; // columns of mission_dashboard
let accounts, content, devices, app;

const account = (name, extra = {}) => ({
    id: `user-${name}`, email: `${name}@example.test`, google_id: `g-${name}`, facebook_id: `f-${name}`,
    device_id: `device-${name}`, device_secret: `secret-${name}`, subscription_status: 'free',
    email_verified: true, verify_token: null, ...extra,
});

function database(sql, params = []) {
    const found = (column) => ({ rows: accounts.filter((a) => a[column] === params[0]) });
    if (/AS has_account/.test(sql)) {
        if (content.broken) throw new Error('connection lost');
        const mine = accounts.find((a) => a.device_id === params[0]);
        const looksAt = (what) => new RegExp(`FROM ${what}`).test(sql);
        // A new device already has these rows, so they may only count with a condition.
        const always = ['entities', 'mission_dashboard', 'devices'].some((t) => looksAt(`${t} WHERE device_id = \\$1 AND TRUE`))
            || (/path_exists\(skills/.test(sql) && !/!\(@\.isSystem == true\)/.test(sql));
        const has = (content[params[0]] || []).some((t) => (BOARD.includes(t) ? sql.includes(`jsonb_path_exists(${t}, `) : looksAt(`${t} `)));
        return { rows: [{ account_secret: mine ? mine.device_secret : null, has_account: !!mine, has_data: always || has }] };
    }
    if (/^\s*SELECT 1 FROM user_accounts WHERE device_id = \$1 AND \(email_verified/.test(sql)) {
        return { rows: accounts.filter((a) => a.device_id === params[0] && (a.email_verified || a.google_id || a.facebook_id || a.apple_id)) };
    }
    if (/^\s*UPDATE user_accounts SET (google|facebook|apple)_id = \$1/.test(sql)) {
        const row = accounts.find((a) => a.id === params[params.length - 1]);
        row[sql.match(/SET (\w+) =/)[1]] = params[0];
        if (/email_verified = TRUE/.test(sql)) row.email_verified = true;
        return { rows: [], rowCount: 1 };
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

    test.each(['chat_messages', 'kanban_cards', 'notes', 'skills', 'souls', 'entities', 'devices', 'entity_trash',
        'invite_rewards', 'agent_card_holder', 'cross_device_contacts', 'companion_favorites'])(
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

    test('an account whose email nobody confirmed: the phone keeps its own device, also next time', async () => {
        Object.assign(accounts[0], { google_id: null, facebook_id: null, email_verified: false, verify_token: 'pending' });
        const phone = newPhone();
        for (const time of ['first', 'second']) {
            const { res, after } = await signInOnPhone(provider, 'a', phone);
            expect([time, after]).toEqual([time, phone]);
            expect(res.body).toMatchObject({ success: true, user: { deviceId: 'device-a' } });
        }
    });

    test('a phone whose own account cannot be signed in to yet keeps its device', async () => {
        Object.assign(accounts[1], { google_id: null, facebook_id: null, email_verified: false, verify_token: 'pending' });
        expect((await signInOnPhone(provider, 'a', phoneOf('b'))).after).toEqual(phoneOf('b'));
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

async function signInWithApple(subject, body) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }] }) }));
    const identityToken = jwt.sign({}, privateKey, { algorithm: 'RS256', keyid: 'k1', subject, audience: 'com.eclawbot.app', issuer: 'https://appleid.apple.com' });
    return request(app).post('/api/auth/oauth/apple').send({ identityToken, ...body });
}

test('the iPhone app (Sign in with Apple) gets the same answer as before', async () => {
    accounts[0].apple_id = 'apple-a';
    const res = await signInWithApple('apple-a', newPhone());
    expect(Object.keys(res.body).sort()).toEqual(['authToken', 'success', 'user']);
    expect(res.body.user).toMatchObject(phoneOf('a'));
});

test('Sign in with Apple only uses the email in the token', async () => {
    const phone = newPhone();
    const res = await signInWithApple('apple-new', { ...phone, email: 'a@example.test' });
    expect(res.body.user).toMatchObject({ ...phone, email: null, isNewAccount: true });
    expect(accounts[0].apple_id).toBeUndefined();
});

test('the server gives the sign-in routes the device check', () => {
    const index = require('fs').readFileSync(require('path').join(__dirname, '../../index.js'), 'utf8');
    expect(/require\('\.\/auth'\)\(devices, getOrCreateDevice, serverLog, \{\s*canLeaveDevice: \(\.\.\.args\) => deviceClaims\.canLeave\(\.\.\.args\),\s*\}\)/.test(index)).toBe(true);
});
