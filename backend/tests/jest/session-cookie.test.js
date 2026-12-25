/**
 * 登入 cookie 設定集中在同一處（lib/session-cookie.js）。
 *
 * Runs the real auth router with a stub database and keeps the cookies in a jar,
 * the way a browser does, for a deployed server and for local development.
 */

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-jest';
process.env.GOOGLE_CLIENT_ID = 'test-google-client';

const mockDb = { user: null };
jest.mock('pg', () => ({
    Pool: jest.fn(() => {
        const query = jest.fn(async (sql, params = []) => {
            const user = mockDb.user;
            const found = (hit) => ({ rows: hit ? [{ ...user }] : [], rowCount: hit ? 1 : 0 });
            if (/^\s*INSERT INTO user_accounts/.test(sql)) return found(true);
            if (/^\s*SELECT/.test(sql) && /FROM user_accounts\s+WHERE google_id = \$1/.test(sql)) return found(user.google_id === params[0]);
            if (/^\s*SELECT/.test(sql) && /FROM user_accounts\s+WHERE email = \$1/.test(sql)) return found(user.email === params[0]);
            if (/^\s*SELECT/.test(sql) && /FROM user_accounts\s+WHERE (id|device_id) = \$1/.test(sql)) return found(true);
            return { rows: [], rowCount: 0 };
        });
        return { query, connect: jest.fn(async () => ({ query, release: jest.fn() })), on: jest.fn() };
    }),
}));

let mockGoogleProfile;
jest.mock('google-auth-library', () => ({
    OAuth2Client: jest.fn(() => ({
        verifyIdToken: jest.fn(async () => ({ getPayload: () => mockGoogleProfile })),
    })),
}));

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const cookieParser = require('cookie-parser');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { CookieJar, CookieAccessInfo } = require('cookiejar');

const DEVICE = 'device-1';
const PASSWORD = 'example-password';
const SEVEN_DAYS = 7 * 24 * 60 * 60;
const devices = { [DEVICE]: { deviceSecret: 'device-secret', entities: {} } };
const saved = { NODE_ENV: process.env.NODE_ENV, RAILWAY_ENVIRONMENT: process.env.RAILWAY_ENVIRONMENT };

const app = express();
app.use(express.json());
app.use(cookieParser());
const auth = require('../../auth')(devices, () => devices[DEVICE], () => {});
app.use('/api/auth', auth.router);
app.get('/probe', auth.authMiddleware, (req, res) => res.json({ userId: req.user.userId }));

let passwordHash;
beforeAll(async () => { passwordHash = await bcrypt.hash(PASSWORD, 4); });
beforeEach(() => {
    mockDb.user = {
        id: 'user-1', email: 'user@example.test', password_hash: passwordHash, email_verified: true,
        google_id: 'google-1', device_id: DEVICE, device_secret: 'device-secret',
    };
    mockGoogleProfile = { sub: 'google-1', email: 'user@example.test', email_verified: true };
});
afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
});

const password = () => request(app).post('/api/auth/login').send({ email: 'user@example.test', password: PASSWORD });
const google = () => request(app).post('/api/auth/oauth/google').send({ idToken: 'stub' });
const SIGN_INS = [
    ['密碼登入', password],
    ['裝置登入', () => request(app).post('/api/auth/device-login').send({ deviceId: DEVICE, deviceSecret: 'device-secret' })],
    ['第三方登入：已連結的帳號', google],
    ['第三方登入：同信箱的帳號', () => { mockGoogleProfile.sub = 'google-2'; return google(); }],
    ['第三方登入：新帳號', () => { Object.assign(mockGoogleProfile, { sub: 'google-3', email: 'new@example.test' }); return google(); }],
];

function sessionCookie(res) {
    const lines = (res.headers['set-cookie'] || []).filter((line) => line.startsWith('eclaw_session='));
    expect(lines).toHaveLength(1);
    const [pair, ...rest] = lines[0].split('; ');
    const attributes = Object.fromEntries(rest.map((item) => {
        const [name, value = true] = item.split('=');
        return [name, value];
    }));
    return { line: lines[0], value: pair.slice('eclaw_session='.length), attributes };
}

describe.each([
    ['Railway 環境', { RAILWAY_ENVIRONMENT: 'production' }, true],
    ['正式模式', { NODE_ENV: 'production' }, true],
    ['本機開發', {}, false],
])('%s', (_name, env, deployed) => {
    beforeEach(() => {
        delete process.env.RAILWAY_ENVIRONMENT;
        Object.assign(process.env, env);
    });

    const shared = { HttpOnly: true, SameSite: 'Lax', Path: '/', ...(deployed ? { Secure: true } : {}) };
    const access = new CookieAccessInfo('example.test', '/', deployed, false);
    const store = (jar, res) => jar.setCookies([sessionCookie(res).line], 'example.test', '/');
    const header = (jar) => jar.getCookies(access).toValueString();

    it.each(SIGN_INS)('%s：設定一致，之後的請求認得登入', async (_label, signIn) => {
        const res = await signIn();
        expect(res.status).toBe(200);
        const { attributes } = sessionCookie(res);
        const { Expires, ...rest } = attributes;
        expect(rest).toEqual({ ...shared, 'Max-Age': String(SEVEN_DAYS) });
        expect(new Date(Expires).getTime()).toBeGreaterThan(Date.now() + (SEVEN_DAYS - 60) * 1000);

        const jar = new CookieJar();
        store(jar, res);
        expect((await request(app).get('/probe').set('Cookie', header(jar))).status).toBe(200);
    });

    it('先前登入留下的 cookie 照常有效，續期後只剩一份，登出後清空', async () => {
        const jar = new CookieJar();
        const earlier = jwt.sign({ userId: 'user-1', deviceId: DEVICE }, process.env.JWT_SECRET, { expiresIn: '1d' });
        // As issued before this change: same name and path, no Secure.
        jar.setCookies([`eclaw_session=${earlier}; Max-Age=${SEVEN_DAYS}; Path=/; HttpOnly; SameSite=Lax`], 'example.test', '/');
        expect((await request(app).get('/probe').set('Cookie', header(jar))).status).toBe(200);

        const refreshed = await request(app).post('/api/auth/refresh').set('Cookie', header(jar));
        expect(refreshed.status).toBe(200);
        store(jar, refreshed);
        expect(header(jar)).toBe(`eclaw_session=${refreshed.body.token}`);
        expect((await request(app).get('/probe').set('Cookie', header(jar))).status).toBe(200);

        store(jar, await request(app).post('/api/auth/logout').set('Cookie', header(jar)));
        expect(header(jar)).toBe('');
    });

    it('登出：屬性和登入時相同，並立刻到期', async () => {
        const { value, attributes } = sessionCookie(await request(app).post('/api/auth/logout'));
        const { Expires, ...rest } = attributes;
        expect(value).toBe('');
        expect(rest).toEqual(shared);
        expect(new Date(Expires).getTime()).toBeLessThan(Date.now());
    });
});

it('auth.js 只透過共用函式設定和清除登入 cookie', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../auth.js'), 'utf8');
    expect(source).not.toMatch(/res\.(cookie|clearCookie)\(/);
    expect(source.match(/\bsetSessionCookie\(res, /g)).toHaveLength(9);
    expect(source.match(/\bclearSessionCookie\(res\)/g)).toHaveLength(2);
});
