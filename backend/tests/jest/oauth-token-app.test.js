/**
 * Google and Facebook sign-in with an access token: the token has to be issued to our own app.
 * Runs the real /oauth routes against fake provider answers and a fake database.
 */
process.env.GOOGLE_CLIENT_ID = 'our-google';
process.env.FACEBOOK_APP_ID = '1001';
process.env.FACEBOOK_APP_SECRET = 'our-app-secret';

const mockQuery = jest.fn();
jest.mock('pg', () => ({
    Pool: jest.fn().mockImplementation(() => ({ query: mockQuery, connect: jest.fn(), end: jest.fn() })),
}));
jest.mock('google-auth-library', () => ({
    OAuth2Client: jest.fn().mockImplementation(() => ({
        verifyIdToken: async () => ({ getPayload: () => ({ sub: 'person', email: 'person@example.test', email_verified: true }) }),
    })),
}));
jest.mock('resend', () => ({ Resend: jest.fn().mockImplementation(() => ({ emails: { send: jest.fn() } })) }));

const express = require('express');
const request = require('supertest');

const ACCOUNT = { id: 'user-1', email: 'person@example.test', device_id: 'device-1', device_secret: 'secret-1', google_id: 'person', facebook_id: 'person' };
const realFetch = global.fetch;
let app, logs, answers;
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

beforeEach(() => {
    delete process.env.OAUTH_TOKEN_APP_CHECK;
    mockQuery.mockReset().mockImplementation(async (sql) => ({ rows: /^\s*SELECT \* FROM user_accounts WHERE (google|facebook)_id/.test(sql) ? [ACCOUNT] : [] }));
    logs = [];
    answers = {
        google: json({ aud: 'our-google', sub: 'person' }),
        facebook: json({ data: { app_id: '1001', is_valid: true, user_id: 'person' } }),
    };
    global.fetch = jest.fn(async (url) => {
        const asked = String(url);
        const answer = asked.includes('tokeninfo') ? answers.google : asked.includes('debug_token') ? answers.facebook
            : json({ sub: 'person', id: 'person', email: 'person@example.test', email_verified: true });
        if (answer instanceof Error) throw answer;
        return answer;
    });
    jest.isolateModules(() => {
        const devices = { 'device-1': { deviceId: 'device-1', deviceSecret: 'secret-1' } };
        const auth = require('../../auth')(devices, (id) => devices[id], (...args) => logs.push(args));
        app = express().use(express.json()).use('/api/auth', auth.router);
    });
});
afterEach(() => { global.fetch = realFetch; delete process.env.OAUTH_TOKEN_APP_CHECK; });

const signIn = (provider, body = {}) => request(app).post(`/api/auth/oauth/${provider}`).send({ accessToken: 'the-token', ...body });
const waitForRecord = async () => { while (!recorded().length) await new Promise((r) => setTimeout(r, 5)); };
const recorded = () => logs.filter(([, , , o]) => o.action === 'oauth_token_app').map(([level, , , o]) => ({ level, result: o.result, ...o.metadata }));

// Facebook does not describe another app's token, it answers with an error, in one of two places.
const mismatch = { code: 100, message: '(#100) The App_id in the input_token did not match the Viewing App' };
const OTHER = {
    google: [json({ aud: 'another-app', sub: 'person' })],
    facebook: [json({ error: mismatch }, 400), json({ data: { error: mismatch, is_valid: false } })],
};
const UNKNOWN = {
    'the provider refuses': { google: json({ error: 'invalid_token' }, 400), facebook: json({ error: { code: 190, message: 'Error validating application' } }, 400) },
    'the app secret is wrong': { google: json({}, 500), facebook: json({ error: { code: 100, message: '(#100) You must provide an app access token' } }, 400) },
    'the token is no longer valid': { google: json({}), facebook: json({ data: { app_id: '1001', is_valid: false } }) },
    'the provider cannot be reached': { google: new Error('offline'), facebook: new Error('offline') },
    'the answer is not JSON': { google: { ok: true, json: async () => { throw new SyntaxError('x'); } }, facebook: { ok: true, json: async () => { throw new SyntaxError('x'); } } },
};

describe.each(['google', 'facebook'])('%s', (provider) => {
    test.each([['recording', undefined], ['switched on', 'enforce']])('%s: a token for our app signs in', async (_, mode) => {
        if (mode) process.env.OAUTH_TOKEN_APP_CHECK = mode;
        const res = await signIn(provider);
        expect(res.status).toBe(200);
        expect(res.body.user.deviceId).toBe('device-1');
        await waitForRecord();
        expect(recorded()).toEqual([{ level: 'info', result: 'ours', provider, client: 'web', enforced: !!mode }]);
    });

    test('recording: another app or no answer still signs in, and is recorded', async () => {
        const cases = [...OTHER[provider].map((a) => [a, 'other']), ...Object.values(UNKNOWN).map((a) => [a[provider], 'unknown'])];
        for (const [answer, result] of cases) {
            logs = [];
            answers[provider] = answer;
            expect((await signIn(provider, { deviceId: 'phone', deviceSecret: 'x' })).status).toBe(200);
            await waitForRecord();
            expect(recorded()).toEqual([expect.objectContaining({ level: 'warn', result, client: 'app' })]);
            if (result === 'unknown') expect(recorded()[0].reason).toMatch(/^(http \d+(, code (\d+|none))?|\w*Error)$/);
        }
    });

    test('recording: nobody waits for the provider', async () => {
        answers[provider] = new Promise(() => {});
        expect((await signIn(provider)).status).toBe(200);
        expect(recorded()).toEqual([]);
    });

    test('asks about the token that was sent, as our own app', async () => {
        process.env.OAUTH_TOKEN_APP_CHECK = 'enforce';
        await signIn(provider);
        const [url, init] = global.fetch.mock.calls.find(([u]) => /tokeninfo|debug_token/.test(u));
        const sent = Object.fromEntries(provider === 'google' ? init.body : new URL(url).searchParams);
        expect(sent).toEqual(provider === 'google' ? { access_token: 'the-token' } : { input_token: 'the-token', access_token: '1001|our-app-secret' });
    });

    test('a token that is not text is refused', async () => {
        expect((await signIn(provider, { accessToken: ['the-token'] })).status).toBe(400);
        expect(global.fetch).not.toHaveBeenCalled();
    });

    test.each(OTHER[provider])('switched on: another app is refused before any account is read', async (answer) => {
        process.env.OAUTH_TOKEN_APP_CHECK = 'enforce';
        answers[provider] = answer;
        mockQuery.mockClear();
        const res = await signIn(provider);
        expect(res.status).toBe(401);
        expect(Object.keys(res.body).sort()).toEqual(['error', 'success']);
        expect(res.headers['set-cookie']).toBeUndefined();
        expect(mockQuery).not.toHaveBeenCalled();
    });

    test.each(Object.keys(UNKNOWN))('switched on: asks to try again when %s', async (why) => {
        process.env.OAUTH_TOKEN_APP_CHECK = 'enforce';
        answers[provider] = UNKNOWN[why][provider];
        const res = await signIn(provider);
        expect(res.status).toBe(503);
        expect(res.headers['set-cookie']).toBeUndefined();
    });

    test('the token and the app secret stay out of the logs', async () => {
        answers[provider] = OTHER[provider][0];
        await signIn(provider);
        await waitForRecord();
        expect(JSON.stringify(logs)).not.toMatch(/the-token|our-app-secret/);
    });
});

test('the Android app\'s Google idToken is checked where it is verified, not here', async () => {
    process.env.OAUTH_TOKEN_APP_CHECK = 'enforce';
    const res = await request(app).post('/api/auth/oauth/google').send({ idToken: 'x', deviceId: 'phone', deviceSecret: 'y' });
    expect(res.status).toBe(200);
    expect(global.fetch).not.toHaveBeenCalled();
});
