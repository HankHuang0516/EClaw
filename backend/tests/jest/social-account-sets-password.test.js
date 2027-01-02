/**
 * The app has no Google or Facebook button, so people who signed up with those
 * get in by setting a password from an email. This walks that whole way.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const account = {
    id: 'user-1', email: 'person@example.com', google_id: 'google-1', password_hash: null, email_verified: true,
    device_id: 'device-a', device_secret: 'example-secret', reset_token: null, reset_token_expires: null,
};
// Plain functions: jest.config restores jest.fn() before each test.
const mockQuery = async (sql, params = []) => {
    if (/SET reset_token = \$1/.test(sql)) [account.reset_token, account.reset_token_expires] = params;
    if (/SET password_hash = \$1/.test(sql)) Object.assign(account, { password_hash: params[0], reset_token: null, reset_token_expires: null });
    const found = (/WHERE email = \$1/.test(sql) && params[0] === account.email)
        || (/WHERE reset_token = \$1/.test(sql) && params[0] === account.reset_token);
    return { rows: found ? [{ ...account }] : [], rowCount: found ? 1 : 0 };
};
const mockMails = [];
jest.mock('pg', () => ({ Pool: function () { return { query: mockQuery, on() {} }; } }));
jest.mock('resend', () => ({ Resend: function () { return { emails: { send: async (mail) => { mockMails.push(mail); } } }; } }));

const express = require('express');
const request = require('supertest');

test('no password yet → email → set one → signed in to the same device, Google still linked', async () => {
    const devices = { 'device-a': { deviceSecret: 'example-secret', entities: {} } };
    const app = express();
    app.use(express.json());
    app.use('/api/auth', require('../../auth')(devices, (id) => devices[id]).router);
    const post = (path, body) => request(app).post(`/api/auth/${path}`).send(body);
    const login = { email: account.email, password: 'example1' };

    const refused = await post('login', login);
    expect(refused.status).toBe(401);
    expect(refused.body.code).toBe('SOCIAL_ONLY_ACCOUNT'); // the app reads this code

    expect((await post('forgot-password', { email: account.email })).body.success).toBe(true);
    const token = mockMails[0].html.match(/[?&]reset=([^"&]+)/)[1];
    expect((await post('reset-password', { token, newPassword: login.password })).body.success).toBe(true);

    const signedIn = await post('login', login);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.user).toMatchObject({ deviceId: 'device-a', deviceSecret: 'example-secret' });
    expect(account.google_id).toBe('google-1');
});
