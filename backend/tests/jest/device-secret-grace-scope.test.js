/**
 * What the previous device secret can still do during a grace period: read and send
 * chat messages. The comparison knows the current secret only, unless a route says
 * orPrevious; this file holds the complete list of those routes and checks the ones
 * that issue credentials, read secrets or spend money one by one.
 */

require('./helpers/mock-setup');
jest.doMock('../../auth', () => jest.requireActual('../../auth'));
jest.doMock('../../subscription', () => jest.requireActual('../../subscription'));

const fs = require('fs');
const path = require('path');
const request = require('supertest');

const DEVICE = 'scope-a';
const OLD = 'example-secret-scope-a';
let app;
let current;
let botSecret;

beforeAll(async () => {
    process.env.DEVICE_SECRET_GRACE_DEVICES = DEVICE;
    app = require('../../index');
    const registered = await request(app).post('/api/device/register').set('Host', 'localhost').send({ deviceId: DEVICE, deviceSecret: OLD, entityId: 0 });
    const bound = await request(app).post('/api/bind').set('Host', 'localhost').send({ code: registered.body.bindingCode, name: 'Example' });
    botSecret = bound.body.botSecret;
    expect(botSecret).toBeTruthy();
    const rotated = await request(app).post('/api/device/rotate-secret').set('Host', 'localhost').send({ deviceId: DEVICE, deviceSecret: OLD });
    current = rotated.body.newDeviceSecret;
    expect(rotated.body.previousSecretValidUntil).toBeTruthy();
});
afterAll(async () => {
    delete process.env.DEVICE_SECRET_GRACE_DEVICES;
    await new Promise((resolve) => require('../../index').httpServer.close(resolve));
    jest.resetModules();
});

function call([method, url, body = {}], deviceSecret) {
    const creds = { deviceId: DEVICE, deviceSecret };
    const req = request(app)[method](url).set('Host', 'localhost');
    return method === 'get' ? req.query({ ...creds, ...body }) : req.query(creds).send({ ...creds, ...body });
}

// Messages: these keep working.
const ALLOWED = [
    ['get', '/api/entities'],
    ['get', '/api/status', { entityId: 0 }],
    ['post', '/api/device/status', { entityId: 0 }],
    ['post', '/api/client/speak', { entityId: 0, text: 'hello' }],
    ['get', '/api/chat/history'],
    ['get', '/api/chat/history-by-code', { publicCode: 'abc123' }],
    ['get', '/api/media/none'],
    ['get', '/api/chat/file/none'],
    ['post', '/api/chat/upload-media', { mediaType: 'photo' }],
];

const REFUSED = {
    'issues or extends credentials': [
        ['post', '/api/device/register', { entityId: 0 }],
        ['post', '/api/device/rotate-secret'],
        ['post', '/api/auth/device-login'],
        ['post', '/api/auth/bind-email', { email: 'other@example.test', password: 'example-pass-1' }],
        ['post', '/api/channel/provision-device'],
        ['post', '/api/channel/registrations', { name: 'example' }],
        ['get', '/api/channel/registrations'],
        ['patch', '/api/channel/registrations/example', { enabled: true }],
        ['post', '/api/channel/registrations/example/rotate-key'],
        ['delete', '/api/channel/registrations/example'],
        ['post', '/api/device/add-entity'],
        ['post', '/api/entity/refresh', { entityId: 0 }],
        ['post', '/api/device/fcm-token', { fcmToken: 'example' }],
        ['post', '/api/official-borrow/bind-free', { entityId: 0 }],
        ['post', '/api/device/restore-entity-public-code', { entityId: 0, publicCode: 'abc123' }],
    ],
    'reads secrets or private data': [
        ['get', '/api/device-vars'],
        ['post', '/api/device-vars', { vars: { A: 'b' } }],
        ['delete', '/api/device-vars'],
        ['delete', '/api/device-vars/A'],
        ['get', '/api/device-vars/audit'],
        ['get', '/api/logs'],
        ['get', '/api/device-telemetry'],
        ['get', '/api/device/files'],
        ['get', '/api/device/location'],
        ['get', '/api/device/entity-trash'],
        ['get', '/api/device/screen-image'],
        ['get', '/api/contacts'],
        ['post', '/api/device/screen-capture'],
        ['post', '/api/device/control', { command: 'home' }],
    ],
    'spends or grants money': [
        ['get', '/api/wallet/topup/diag'],
        ['post', '/api/wallet/topup/verify-google', { purchaseToken: 'example', productId: 'example' }],
        ['post', '/api/subscription/verify-google', { purchaseToken: 'example', productId: 'example' }],
        ['post', '/api/subscription/usage'],
        ['post', '/api/official-borrow/bind-personal', { entityId: 0 }],
        ['post', '/api/official-borrow/add-paid-slot'],
        ['post', '/api/official-borrow/verify-subscription', { entityId: 0 }],
        ['post', '/api/official-borrow/unbind', { entityId: 0 }],
    ],
    'deletes or takes over': [
        ['delete', '/api/device/entity', { entityId: 0 }],
        ['delete', '/api/device/entity/0/permanent'],
        ['put', '/api/device/entity/name', { entityId: 0, name: 'x' }],
        ['delete', '/api/device/files/none'],
    ],
};

test.each(ALLOWED)('%s %s accepts the previous secret', async (...route) => {
    const res = await call(route, OLD);
    expect([401, 403]).not.toContain(res.status);
    expect(res.headers['x-device-secret-stale']).toBe('1');
    expect(JSON.stringify(res.body)).not.toContain(current);
});

test('the entity list leaves out bot secrets for the previous secret', async () => {
    expect(JSON.stringify((await call(['get', '/api/entities'], current)).body)).toContain(botSecret);
    const previous = await call(['get', '/api/entities'], OLD);
    expect(previous.body.entities).toHaveLength(1);
    expect(JSON.stringify(previous.body)).not.toContain(botSecret);
});

describe.each(Object.entries(REFUSED))('%s', (_name, routes) => {
    test.each(routes)('%s %s refuses the previous secret', async (...route) => {
        const refused = await call(route, OLD);
        expect([401, 403]).toContain(refused.status);
        expect(JSON.stringify(refused.body)).not.toContain(current);
        // The refusal is about the secret: the current one is not turned away like that.
        const accepted = await call(route.slice(0, 2).join() === 'post,/api/device/rotate-secret' ? ['get', '/api/entities'] : route, current);
        expect([accepted.status, accepted.body]).not.toEqual([refused.status, refused.body]);
    });
});

test('no other place in the backend accepts the previous secret', () => {
    const root = path.join(__dirname, '../..');
    const skip = new Set(['node_modules', 'tests', '__tests__', 'public']);
    const found = [];
    (function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) { if (!skip.has(entry.name)) walk(file); continue; }
            if (!entry.name.endsWith('.js')) continue;
            let route = '';
            for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
                const start = /^(?:app|io)\.(\w+)\((?:'([^']+)')?/.exec(line);
                if (start) route = `${start[1]} ${start[2] || ''}`.trim();
                if (/safeEqual\.orPrevious\(|safe-equal'\)\.orPrevious/.test(line)) found.push(`${path.relative(root, file)}: ${route}`);
            }
        }
    }(root));
    expect(found.sort()).toEqual([
        'index.js: get /api/chat/file/:id',
        'index.js: get /api/chat/history',
        'index.js: get /api/chat/history-by-code',
        'index.js: get /api/entities',
        'index.js: get /api/media/:id',
        'index.js: get /api/status',
        'index.js: post /api/chat/upload-media',
        'index.js: post /api/client/speak',
        'index.js: post /api/device/status',
        'index.js: use', // live connection; ends with the grace period
    ]);
});
