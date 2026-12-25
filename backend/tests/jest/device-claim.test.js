/**
 * A device id whose device is not loaded still belongs to its account. The
 * account's own app and an email sign-in get it back; nobody else does.
 */

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@localhost:5432/test';

require('./helpers/mock-setup');
jest.doMock('../../auth', () => jest.requireActual('../../auth'));

const bcrypt = require('bcrypt');
const request = require('supertest');
const createDeviceClaims = require('../../device-claim');

const ACCOUNT = {
    id: 'user-1', email: 'owner@example.com', email_verified: true, language: 'en',
    device_id: 'claim-owned', device_secret: 'account-secret', password_hash: bcrypt.hashSync('pass1234', 4),
};

let app;
let cleanup;
let pools;
let withData;
let lookupFails;

const post = (path, body) => request(app).post(path).set('Host', 'localhost').send(body);

async function fakeQuery(sql, params = []) {
    if (sql.includes('has_account')) {
        if (lookupFails) throw new Error('no connection');
        const mine = params[0] === ACCOUNT.device_id;
        return { rows: [{ account_secret: mine ? ACCOUNT.device_secret : null, has_account: mine, has_data: withData.has(params[0]) }] };
    }
    if (/FROM user_accounts/.test(sql) && [ACCOUNT.email, ACCOUNT.device_id, ACCOUNT.id].includes(params[0])) {
        return { rows: [ACCOUNT], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
}

beforeAll(() => {
    const timers = jest.spyOn(global, 'setInterval');
    app = require('../../index');
    cleanup = timers.mock.calls.map(c => c[0]).find(fn => String(fn).includes('ZOMBIE_DEVICE_MAX_AGE'));
    timers.mockRestore();
    // restoreMocks forgets these before the first test
    pools = require('pg').Pool.mock.results.map(r => r.value).filter(Boolean);
});

beforeEach(() => {
    withData = new Set();
    lookupFails = false;
    for (const pool of pools) pool.query = jest.fn(fakeQuery);
    delete app.devices[ACCOUNT.device_id];
});

afterAll(async () => {
    await new Promise(resolve => app.httpServer.close(resolve));
});

const ROUTES = [
    ['/api/device/register', 403, { entityId: 0 }],
    ['/api/device/status', 403, { entityId: 0 }],
    ['/api/official-borrow/bind-personal', 403, { entityId: 0 }],
    ['/api/official-borrow/add-paid-slot', 403, {}],
    ['/api/official-borrow/unbind', 403, { entityId: 0 }],
];

describe('a device id that belongs to an account', () => {
    it.each(ROUTES)('%s refuses another secret', async (path, status, body) => {
        const res = await post(path, { ...body, deviceId: ACCOUNT.device_id, deviceSecret: 'someone-else' });
        expect(res.status).toBe(status);
        expect(app.devices[ACCOUNT.device_id]).toBeUndefined();
        const login = await post('/api/auth/device-login', { deviceId: ACCOUNT.device_id, deviceSecret: 'someone-else' });
        expect(login.status).toBe(401);
    });

    it.each(ROUTES)('%s asks to retry when the owner cannot be looked up', async (path, _status, body) => {
        lookupFails = true;
        const res = await post(path, { ...body, deviceId: ACCOUNT.device_id, deviceSecret: ACCOUNT.device_secret });
        expect(res.status).toBe(503);
        expect(app.devices[ACCOUNT.device_id]).toBeUndefined();
    });

    it('comes back for the app that still holds the account secret', async () => {
        const creds = { deviceId: ACCOUNT.device_id, deviceSecret: ACCOUNT.device_secret };
        expect((await post('/api/device/register', { ...creds, entityId: 0 })).status).toBe(200);
        const login = await post('/api/auth/device-login', creds);
        expect(login.status).toBe(200);
        expect(login.body.user.email).toBe(ACCOUNT.email);
    });

    it('comes back on a new phone after an email sign-in', async () => {
        // A new phone or a reinstalled app starts with an id of its own.
        expect((await post('/api/device/register', { deviceId: 'claim-new-phone', deviceSecret: 'new-phone', entityId: 0 })).status).toBe(200);
        const login = await post('/api/auth/app-login', { email: ACCOUNT.email, password: 'pass1234' });
        expect(login.status).toBe(200);
        const { deviceId, deviceSecret } = login.body;
        expect(deviceId).toBe(ACCOUNT.device_id);
        expect((await post('/api/device/register', { deviceId, deviceSecret, entityId: 0 })).status).toBe(200);
        expect((await post('/api/device/status', { deviceId, deviceSecret, entityId: 0 })).status).toBe(200);
    });

    it('comes back on the website after an email sign-in', async () => {
        const login = await post('/api/auth/login', { email: ACCOUNT.email, password: 'pass1234' });
        expect(login.status).toBe(200);
        expect(login.body.user.deviceId).toBe(ACCOUNT.device_id);
        expect(app.devices[ACCOUNT.device_id].deviceSecret).toBe(ACCOUNT.device_secret);
    });
});

describe('device ids without an account', () => {
    it('are free when nothing is stored for them', async () => {
        expect((await post('/api/device/register', { deviceId: 'claim-free', deviceSecret: 's', entityId: 0 })).status).toBe(200);
    });

    it('are not free while data is stored for them', async () => {
        withData.add('claim-with-data');
        expect((await post('/api/device/register', { deviceId: 'claim-with-data', deviceSecret: 's', entityId: 0 })).status).toBe(403);
        expect(app.devices['claim-with-data']).toBeUndefined();
    });

    it('keep their settings when another secret is sent', async () => {
        await post('/api/device/register', { deviceId: 'claim-flag', deviceSecret: 's', entityId: 0 });
        const res = await post('/api/device/register', { deviceId: 'claim-flag', deviceSecret: 'other', entityId: 0, isTestDevice: true });
        expect(res.status).toBe(403);
        expect(app.devices['claim-flag'].isTestDevice).toBe(false);
    });

    it.each([[{ deviceSecret: undefined }], [{ deviceSecret: ['s'] }], [{ deviceId: ['claim-list'] }]])('need two strings: %j', async (extra) => {
        const res = await post('/api/device/status', { deviceId: 'claim-odd', deviceSecret: 's', entityId: 0, ...extra });
        expect(res.status).toBe(403);
        expect(app.devices['claim-odd']).toBeUndefined();
    });
});

describe('cleanup of idle devices', () => {
    const idle = (deviceId) => {
        app.devices[deviceId] = { deviceId, deviceSecret: 's', createdAt: 0, entities: {} };
    };

    it('keeps devices that someone owns and removes the rest', async () => {
        withData.add('claim-idle-data');
        [ACCOUNT.device_id, 'claim-idle-data', 'claim-idle-free'].forEach(idle);
        await cleanup();
        expect(app.devices[ACCOUNT.device_id]).toBeDefined();
        expect(app.devices['claim-idle-data']).toBeDefined();
        expect(app.devices['claim-idle-free']).toBeUndefined();
    });

    it('removes nothing while owners cannot be looked up', async () => {
        idle('claim-idle-unknown');
        lookupFails = true;
        await cleanup();
        expect(app.devices['claim-idle-unknown']).toBeDefined();
    });
});

describe('createDeviceClaims', () => {
    const make = (query) => {
        const devices = {};
        return { devices, claims: createDeviceClaims({
            devices, getPool: () => query && { query },
            getOrCreateDevice: (id, secret) => (devices[id] = devices[id] || { deviceSecret: secret }),
        }) };
    };

    it('gives a free id to the first of two simultaneous requests', async () => {
        const { claims, devices } = make(async () => ({ rows: [{ account_secret: null, has_account: false, has_data: false }] }));
        const [a, b] = await Promise.all([claims.claimDevice('d', 'one'), claims.claimDevice('d', 'two')]);
        expect(a.device).toBe(devices.d);
        expect(b).toEqual({ status: 403 });
    });

    it('restores a device with the secret of its account', async () => {
        const { claims } = make(async () => ({ rows: [{ account_secret: 'mine', has_account: true, has_data: false }] }));
        expect((await claims.restoreDevice('d')).deviceSecret).toBe('mine');
    });

    it.each([
        'device_vars', 'channel_accounts', 'oauth_tokens', 'chat_messages', 'chat_uploads', 'bot_files', 'r2_files',
        'note_pages', 'kanban_cards', 'mission_items', 'mission_notes', 'mission_dashboard', 'mindmap_nodes',
        'scheduled_messages', 'companions', 'feedback',
    ])('counts %s as content of the device', async (table) => {
        let sql;
        const { claims } = make(async (text) => {
            sql = text;
            return { rows: [{ account_secret: null, has_account: false, has_data: true }] };
        });
        expect(await claims.isOwned('d')).toBe(true);
        expect(await claims.claimDevice('d', 'one')).toEqual({ status: 403 });
        expect(sql).toContain(`FROM ${table} WHERE device_id = $1`);
    });

    it('works without a database', async () => {
        const { claims } = make(null);
        expect((await claims.claimDevice('d', 'one')).device.deviceSecret).toBe('one');
    });
});

describe('while tables are still being created on a first start', () => {
    const missing = Object.assign(new Error('relation does not exist'), { code: '42P01' });
    const claimsWith = (query) => {
        const devices = {};
        return createDeviceClaims({ devices, getPool: () => ({ query }), getOrCreateDevice: (id, deviceSecret) => (devices[id] = { deviceSecret }) });
    };

    it('looks only at the tables that exist', async () => {
        const seen = [];
        const query = async (sql, params) => {
            seen.push(sql);
            if (sql.includes('to_regclass')) return { rows: params[0].filter(t => t !== 'companions').map(name => ({ name })) };
            if (sql.includes('FROM companions')) throw missing;
            return { rows: [{ account_secret: null, has_account: false, has_data: params[0] === 'has-content' }] };
        };
        expect((await claimsWith(query).claimDevice('new-phone', 's')).device).toBeDefined();
        expect(seen[2]).toContain('FROM chat_messages');
        expect(seen[2]).toContain('FROM mission_dashboard');
        expect((await claimsWith(query).claimDevice('has-content', 's')).status).toBe(403);
    });

    it('still answers 503 when the account table cannot be read', async () => {
        const query = async (sql) => {
            if (sql.includes('to_regclass')) return { rows: [] };
            throw missing;
        };
        expect((await claimsWith(query).claimDevice('new-phone', 's')).status).toBe(503);
        expect(await claimsWith(query).isOwned('new-phone')).toBe(true);
    });
});
