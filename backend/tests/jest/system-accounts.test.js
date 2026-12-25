/**
 * The server's own wallet accounts exist only as rows that wallets point to.
 * No request can register, sign in or act as one of them.
 */

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@localhost:5432/test';

require('./helpers/mock-setup');
jest.doMock('../../auth', () => jest.requireActual('../../auth'));

const jwt = require('jsonwebtoken');
const request = require('supertest');
const { SYSTEM_ACCOUNTS } = require('../../system-accounts');

let app;
let pools;

const call = (method, path) => request(app)[method](path).set('Host', 'localhost');
const tokenFor = ({ id, deviceId }) => jwt.sign({ userId: id, deviceId }, process.env.JWT_SECRET, { expiresIn: '1h' });

beforeAll(() => {
    app = require('../../index');
    // restoreMocks forgets these before the first test
    pools = require('pg').Pool.mock.results.map(r => r.value).filter(Boolean);
});

beforeEach(() => {
    // Even if the stored secret were known, the account stays closed.
    for (const pool of pools) {
        pool.query = jest.fn(async (sql, params = []) => {
            const account = SYSTEM_ACCOUNTS.find(a => params[0] === a.deviceId || params[0] === a.id);
            if (sql.includes('has_account')) {
                return { rows: [{ account_secret: account ? 'stored' : null, has_account: !!account, has_data: false }] };
            }
            return account && /FROM user_accounts/.test(sql)
                ? { rows: [{ id: account.id, email: account.email, device_id: account.deviceId, device_secret: 'stored' }], rowCount: 1 }
                : { rows: [], rowCount: 0 };
        });
    }
});

afterAll(async () => {
    await new Promise(resolve => app.httpServer.close(resolve));
});

describe.each(SYSTEM_ACCOUNTS.map(a => [a.deviceId, a]))('%s', (deviceId, account) => {
    it.each([
        ['/api/device/register', { entityId: 0 }],
        ['/api/device/status', { entityId: 0 }],
        ['/api/auth/device-login', {}],
        ['/api/auth/bind-email', { email: 'a@example.com', password: 'pass1234' }],
        ['/api/client/speak', { entityId: 0, text: 'hi' }],
    ])('%s refuses it, whatever the secret', async (path, body) => {
        for (const deviceSecret of ['stored', 'SYSTEM_NO_LOGIN']) {
            const res = await call('post', path).send({ ...body, deviceId, deviceSecret });
            expect(res.status).toBe(403);
            expect(res.headers['set-cookie']).toBeUndefined();
        }
        expect(app.devices[deviceId]).toBeUndefined();
    });

    it.each([
        ['a cookie', r => r.set('Cookie', `eclaw_session=${tokenFor(account)}`)],
        ['a Bearer token', r => r.set('Authorization', `Bearer ${tokenFor(account)}`)],
        ['a Bearer token next to another cookie', r => r.set('Cookie', 'eclaw_session=x.y.z').set('Authorization', `Bearer ${tokenFor(account)}`)],
    ])('a session in %s is refused', async (_name, withSession) => {
        expect((await withSession(call('get', '/api/auth/me'))).status).toBe(403);
        expect((await withSession(call('get', '/api/wallet/balance'))).status).toBe(403);
    });

    it('is refused in a query and in a header', async () => {
        expect((await call('get', `/api/auth/bind-email/status?deviceId=${deviceId}&deviceSecret=stored`)).status).toBe(403);
        expect((await call('get', '/api/auth/session').set('x-device-id', deviceId)).status).toBe(403);
    });
});

it('other callers are not affected', async () => {
    const creds = { deviceId: 'ordinary-device', deviceSecret: 's' };
    expect((await call('post', '/api/device/register').send({ ...creds, entityId: 0 })).status).toBe(200);
    expect((await call('post', '/api/auth/device-login').send(creds)).status).toBe(200);
});

it('the stored credentials are new random values on every start', async () => {
    const seeds = [];
    const query = async (sql, params) => {
        if (/INSERT INTO user_accounts/.test(sql)) seeds.push({ sql, secret: params[3] });
        return { rows: [], rowCount: 0 };
    };
    let initWalletDatabase;
    jest.isolateModules(() => {
        jest.doMock('pg', () => ({ Pool: function Pool() { return { query }; } }));
        ({ initWalletDatabase } = require('../../wallet')({
            devices: {}, authMiddleware: (_req, _res, next) => next(), adminMiddleware: (_req, _res, next) => next(),
        }));
    });
    await initWalletDatabase();
    await initWalletDatabase();
    expect(seeds).toHaveLength(4);
    expect(new Set(seeds.map(s => s.secret)).size).toBe(4);
    for (const { sql, secret } of seeds) {
        expect(secret).toMatch(/^[0-9a-f]{64}$/);
        expect(sql).toContain('DO UPDATE SET');
    }
});
