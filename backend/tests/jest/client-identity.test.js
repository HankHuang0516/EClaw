/**
 * Client routes that act for a device use the same identity check:
 * the device's deviceSecret, a signed-in session of that device, or the
 * sending entity's own botSecret.
 */

require('./helpers/mock-setup');
// What is sent to a bot's server goes to the fetch that is replaced below.
jest.mock('../../lib/public-fetch', () => ({ ...jest.requireActual('../../lib/public-fetch'), publicSend: (url, options) => global.fetch(url, options) }));
// Use the real session middleware so the cookie cases exercise real tokens.
jest.doMock('../../auth', () => jest.requireActual('../../auth'));

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const SEAL_KEY = '0'.repeat(64);
const FILLED = 'filled-in-text';
const db = require('../../db');
const crossDeviceSettings = require('../../entity-cross-device-settings');

let app;
let fetchSpy;
let sent;
let sender;
let other;
let targetCode;

const post = (p) => request(app).post(p).set('Host', 'localhost');

function varsRow(vars, extra = {}) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(SEAL_KEY, 'hex'), iv);
    const encrypted = cipher.update(JSON.stringify(vars), 'utf8', 'base64') + cipher.final('base64');
    return {
        encrypted_vars: encrypted, iv: iv.toString('hex'), auth_tag: cipher.getAuthTag().toString('hex'),
        var_keys: Object.keys(vars), var_sources: {}, is_locked: false, ...extra,
    };
}

async function makeDevice(deviceId) {
    const deviceSecret = `secret-${deviceId}`;
    const reg = await post('/api/device/register').send({ deviceId, deviceSecret, entityId: 0 });
    const bind = await post('/api/bind').send({ code: reg.body.bindingCode });
    return { deviceId, deviceSecret, botSecret: bind.body.botSecret, publicCode: bind.body.publicCode };
}

const cookieFor = (deviceId, secret = process.env.JWT_SECRET) =>
    `eclaw_session=${jwt.sign({ userId: `u-${deviceId}`, deviceId }, secret, { expiresIn: '1h' })}`;

function send(extra = {}, headers = {}) {
    const r = post('/api/client/cross-speak');
    for (const [k, v] of Object.entries(headers)) r.set(k, v);
    return r.send({ deviceId: sender.deviceId, fromEntityId: 0, targetCode, text: 'hello {{NAME_A}}', ...extra });
}

const settle = () => new Promise(resolve => setTimeout(resolve, 50));
const outgoing = () => sent.join('\n');
// The answer comes back before the message is sent, and a busy machine can take longer than settle().
const sentSomething = async () => {
    for (let i = 0; i < 200 && !sent.length; i++) await new Promise(resolve => setTimeout(resolve, 25));
    await settle();
};

beforeAll(async () => {
    process.env.SEAL_KEY = SEAL_KEY;
    app = require('../../index');
    sender = await makeDevice('ident-sender');
    other = await makeDevice('ident-other');
    const target = await makeDevice('ident-target');
    const entity = app.devices['ident-target'].entities[0];
    targetCode = target.publicCode || entity.publicCode;
    entity.webhook = { type: 'discord', url: 'https://discord.com/api/webhooks/1/test' };
});

beforeEach(() => {
    sent = [];
    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (_url, opts) => {
        sent.push(String((opts && opts.body) || ''));
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}), headers: { get: () => 'application/json' } };
    });
    // restoreMocks clears the shared mocks before each test
    crossDeviceSettings.getSettings = jest.fn().mockResolvedValue({
        pre_inject: '', forbidden_words: [], rate_limit_seconds: 0, blacklist: [], whitelist_enabled: false,
        whitelist: [], reject_message: '', allowed_media: ['text'], friends_only: false,
    });
    db.isBlocked = jest.fn().mockResolvedValue(false);
    db.isFriend = jest.fn().mockResolvedValue(false);
    db.upsertRecentInteraction = jest.fn().mockResolvedValue(null);
    db.getDeviceVars.mockReset();
    db.getDeviceVars.mockImplementation(async (id) => (id === sender.deviceId ? varsRow({ NAME_A: FILLED }) : null));
});

afterEach(() => fetchSpy.mockRestore());

afterAll(async () => {
    await new Promise(resolve => app.httpServer.close(resolve));
});

describe('POST /api/client/cross-speak identity', () => {
    const rejected = [
        ['no credentials', 401, () => [{}, {}]],
        ['no credentials, owner mode', 401, () => [{ fromEntityId: -1 }, {}]],
        ['a wrong deviceSecret', 403, () => [{ deviceSecret: 'nope' }, {}]],
        ["another device's deviceSecret", 403, () => [{ deviceSecret: other.deviceSecret }, {}]],
        ['a wrong botSecret', 403, () => [{ botSecret: 'nope' }, {}]],
        ["another device's botSecret", 403, () => [{ botSecret: other.botSecret }, {}]],
        ['a botSecret in owner mode', 403, () => [{ botSecret: sender.botSecret, fromEntityId: -1 }, {}]],
        ["another device's session", 403, () => [{}, { Cookie: cookieFor(other.deviceId) }]],
        ['a session signed with another key', 401, () => [{}, { Cookie: cookieFor(sender.deviceId, 'other-key') }]],
        ['a deviceId that is not a string', 401, () => [{ deviceId: [sender.deviceId] }, {}]],
    ];
    it.each(rejected)('rejects %s with %i and sends nothing', async (_name, status, args) => {
        const res = await send(...args());
        await settle();
        expect(res.status).toBe(status);
        expect(res.body.success).toBe(false);
        expect(sent).toHaveLength(0);
        expect(db.getDeviceVars).not.toHaveBeenCalled();
    });

    const owners = [
        ['the deviceSecret', () => [{ deviceSecret: sender.deviceSecret }, {}]],
        ['the deviceSecret header', () => [{}, { 'X-Device-Secret': sender.deviceSecret }]],
        ['the session cookie', () => [{}, { Cookie: cookieFor(sender.deviceId) }]],
        ['the session cookie without deviceId', () => [{ deviceId: undefined }, { Cookie: cookieFor(sender.deviceId) }]],
        ['the session cookie next to an outdated deviceSecret', () => [{ deviceSecret: 'old' }, { Cookie: cookieFor(sender.deviceId) }]],
        ['the session cookie in owner mode', () => [{ fromEntityId: -1 }, { Cookie: cookieFor(sender.deviceId) }]],
    ];
    it.each(owners)('accepts %s and fills in the text', async (_name, args) => {
        const res = await send(...args());
        await sentSomething();
        expect(res.status).toBe(200);
        expect(outgoing()).toContain(FILLED);
    });

    it("accepts the sending entity's botSecret and leaves the text as typed", async () => {
        const res = await send({ botSecret: sender.botSecret });
        await sentSomething();
        expect(res.status).toBe(200);
        expect(outgoing()).toContain('{{NAME_A}}');
        expect(outgoing()).not.toContain(FILLED);
        expect(db.getDeviceVars).not.toHaveBeenCalled();
    });
});

describe('message text is filled in by one loader', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
    const body = (name) => src.slice(src.indexOf(`async function ${name}(`)).split('\n}\n')[0];

    it('checks the owner before reading anything', () => {
        const fn = body('loadVarsForMessage');
        expect(fn.indexOf('isDeviceOwnerRequest(req, deviceId)')).toBeGreaterThan(0);
        expect(fn.indexOf('isDeviceOwnerRequest(req, deviceId)')).toBeLessThan(fn.indexOf('db.getDeviceVars'));
    });

    it('is what every caller of resolveVaultTokens uses', () => {
        const calls = src.match(/(?<!function )\bresolveVaultTokens\(([^)]*)\)/g);
        expect(calls).toEqual([
            'resolveVaultTokens(text, vaultVarsForInterp, entity)',
            'resolveVaultTokens(pushText, varsMap, toEntity)',
        ]);
        expect(src).toMatch(/const vaultVarsForInterp = [^;]*await loadVarsForMessage\(req, deviceId\)/);
        expect(src).toMatch(/const varsMap = [^;]*await loadVarsForMessage\(req, deviceId\)/);
    });
});
