/**
 * What the previous device secret can still do during a grace period: read and send
 * chat messages. The comparison knows the current secret only, unless a route says
 * orPrevious; this file holds the complete list of those routes and checks the ones
 * that issue credentials, read secrets or spend money one by one.
 */

require('./helpers/mock-setup');
// What is sent to a bot's server goes to the fetch that is replaced below.
jest.mock('../../lib/public-fetch', () => ({ ...jest.requireActual('../../lib/public-fetch'), publicSend: (url, options) => global.fetch(url, options) }));
jest.doMock('../../auth', () => jest.requireActual('../../auth'));
jest.doMock('../../subscription', () => jest.requireActual('../../subscription'));
const mockResolved = [];
jest.doMock('../../agent-action-requests', () => {
    const actual = jest.requireActual('../../agent-action-requests');
    return Object.assign((...args) => ({
        ...actual(...args),
        resolveActionRequest: async (...call) => { mockResolved.push(call); return { id: call[1], from_entity_id: 0 }; },
    }), actual);
});

const fs = require('fs');
const path = require('path');
const request = require('supertest');

const db = require('../../db');
const DEVICE = 'scope-a';
const OLD = 'example-secret-scope-a';
let app;
let current;
let botSecret;

beforeAll(async () => {
    process.env.DEVICE_SECRET_GRACE_DEVICES = DEVICE;
    process.env.SEAL_KEY = process.env.SEAL_KEY || '0'.repeat(64);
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
        ['post', '/api/client/cross-speak', { fromEntityId: 0, targetCode: 'abc123', text: 'hello' }],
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

describe('/api/client/speak in the owner\'s name needs the current secret', () => {
    const speak = (secret, body) => call(['post', '/api/client/speak', { entityId: 0, ...body }], secret);
    const entity = () => app.devices[DEVICE].entities[0];
    const devicePrefs = require('../../device-preferences');

    test('variables in a message are filled in for the current secret only', async () => {
        const crypto = require('crypto');
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(process.env.SEAL_KEY, 'hex'), iv);
        const encrypted = cipher.update(JSON.stringify({ NAME_A: 'filled-in-text' }), 'utf8', 'base64') + cipher.final('base64');
        db.getDeviceVars = jest.fn(async () => ({ encrypted_vars: encrypted, iv: iv.toString('hex'), auth_tag: cipher.getAuthTag().toString('hex'), is_locked: false }));
        const sent = [];
        // The answer comes back before the message is sent.
        const untilSent = async n => { for (let i = 0; i < 200 && sent.length < n; i++) await new Promise(resolve => setTimeout(resolve, 25)); };
        jest.spyOn(global, 'fetch').mockImplementation(async (_url, opts) => {
            sent.push(String((opts && opts.body) || ''));
            return { ok: true, status: 200, text: async () => '{}', json: async () => ({}), headers: { get: () => 'application/json' } };
        });
        entity().webhook = { type: 'openclaw', url: 'https://1.1.1.1/tools/invoke', token: 'example', sessionKey: 'example' };
        try {
            expect((await speak(OLD, { text: 'one {{NAME_A}}' })).status).toBe(200);
            await untilSent(1);
            expect(sent.join()).toContain('one {{NAME_A}}');
            expect(sent.join()).not.toContain('filled-in-text');
            expect(db.getDeviceVars).not.toHaveBeenCalled();
            expect((await speak(current, { text: 'two {{NAME_A}}' })).status).toBe(200);
            await untilSent(2);
            expect(db.getDeviceVars).toHaveBeenCalledTimes(1);
            expect(sent.join()).toContain('two filled-in-text');
        } finally { entity().webhook = null; }
    });

    test('/auto_approve', async () => {
        devicePrefs.getPrefs = jest.fn(async () => ({}));
        devicePrefs.updatePrefs = jest.fn(async () => true);
        expect((await speak(OLD, { text: '/auto_approve' })).status).toBe(403);
        expect(devicePrefs.updatePrefs).not.toHaveBeenCalled();
        expect((await speak(current, { text: '/auto_approve' })).status).toBe(200);
        expect(devicePrefs.updatePrefs).toHaveBeenCalledTimes(1);
    });

    test('/reset', async () => {
        entity().messageQueue = [{ text: 'kept', read: false }];
        expect((await speak(OLD, { text: '/reset' })).status).toBe(403);
        expect(entity().messageQueue).toHaveLength(1);
        expect((await speak(current, { text: '/reset' })).status).toBe(200);
        expect(entity().messageQueue).toHaveLength(0);
    });

    test('answering a request', async () => {
        mockResolved.length = 0;
        const reply = { text: 'yes', actionRequest: { requestId: 'req-1' } };
        const previous = await speak(OLD, reply);
        expect(previous.status).toBe(200);
        expect(previous.body.actionRequestResolved).toBeUndefined();
        expect(mockResolved).toHaveLength(0);
        expect((await speak(current, reply)).body.actionRequestResolved).toEqual({ requestId: 'req-1' });
        expect(mockResolved).toHaveLength(1);
    });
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
                if (/^\s*(\*|\/\/)/.test(line)) continue; // comments
                const start = /^(?:app|io)\.(\w+)\((?:'([^']+)')?/.exec(line);
                if (start) route = `${start[1]} ${start[2] || ''}`.trim();
                if (/safeEqual\.orPrevious\b(?! =)|safe-equal'\)\.orPrevious/.test(line)) found.push(`${path.relative(root, file)}: ${route}`);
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
        'index.js: use /api', // only picks a response header
    ]);
});
