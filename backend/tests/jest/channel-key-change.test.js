/**
 * Changing the key of a channel account keeps the account and its bots. The
 * previous key can send messages for a while and nothing else.
 */

require('./helpers/mock-setup');
jest.doMock('../../auth', () => jest.requireActual('../../auth'));
jest.doMock('dns', () => {
    const real = jest.requireActual('dns');
    const lookup = (host, options, done) => (done || options)(null, '93.184.216.34', 4);
    lookup[require('util').promisify.custom] = async () => ({ address: '93.184.216.34', family: 4 });
    return { ...real, lookup };
});
// What the server sends to a callback: pushes, restart and repair requests.
const mockSent = [];
jest.doMock('../../lib/public-fetch', () => ({
    ...jest.requireActual('../../lib/public-fetch'),
    publicSend: async (url, { headers, body }) => {
        mockSent.push({ url: String(url), key: headers['X-API-Key'], body: String(body) });
        return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '' };
    },
}));

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const db = require('../../db');
const { PREVIOUS_KEY_MS, sha256, previousKeyUntil, withLiveCallback } = require('../../lib/channel-key');

const DEVICE = 'key-device';
const OLD = 'eck_old';
const HOOK = 'https://bot.example.com/eclaw-webhook';
let app;
let server;
let account;
let bot;
let pools;

const cookie = (device) => `eclaw_session=${jwt.sign({ userId: `u-${device}`, deviceId: device }, process.env.JWT_SECRET, { expiresIn: '1h' })}`;
const call = (method, path, body = {}, signedIn = DEVICE) => {
    const req = request(server)[method](`/api/channel${path}`).set('Host', 'localhost');
    if (signedIn) req.set('Cookie', cookie(signedIn));
    return req.send(body);
};
const say = (key) => call('post', '/message', { channel_api_key: key, deviceId: DEVICE, entityId: 0, botSecret: bot, message: `hello ${key}` }, null);

const connect = (key, extra = {}) => call('post', '/register', { channel_api_key: key, callback_url: HOOK, callback_token: 't', ...extra }, null);
const bind = (key, entityId = 0) => call('post', '/bind', { channel_api_key: key, entityId }, null);
const entity = (id = 0) => app.devices[DEVICE].entities[id];

// For code that reads the table itself.
const accountInPools = () => [...pools, db._getPool()].forEach((pool) => pool.query.mockImplementation(async (sql) => ({
    rows: /FROM channel_accounts/.test(sql) ? [account] : /FROM user_accounts/.test(sql) ? [{ id: 'u', device_id: DEVICE }] : [],
})));

// The same rules as the queries in db.js, on one row.
function connectDb() {
    const previousActive = () => account.previous_key_expires_at > Date.now();
    const none = { callback_url: null, callback_token: null, callback_key_sha256: null };
    const live = (row) => withLiveCallback(row ? { ...row } : null);
    db.getChannelAccountById = jest.fn(async (id) => live(id === account.id ? account : null));
    db.getChannelAccountByKey = jest.fn(async (key) => live(key === account.channel_api_key ? account : null));
    db.getChannelAccountByPreviousKey = jest.fn(async (key) => live(previousActive() && sha256(key) === account.previous_key_sha256 ? account : null));
    db.changeChannelAccountKey = jest.fn(async (id, deviceId, { apiKey, apiSecret, previousKeyUntil: until, botSecrets }) => {
        if (previousActive()) return null;
        account = {
            ...account,
            ...(until ? { callback_key_sha256: account.callback_key_sha256 || sha256(account.channel_api_key) } : none),
            previous_key_sha256: until ? sha256(account.channel_api_key) : null,
            previous_key_expires_at: until, channel_api_key: apiKey, channel_api_secret: apiSecret, bot_secrets_to_renew: botSecrets, key_used_at: null,
        };
        return account;
    });
    db.endPreviousChannelKey = jest.fn(async (id, deviceId) => {
        if (id !== account.id || deviceId !== account.device_id) return false;
        account = { ...account, previous_key_sha256: null, previous_key_expires_at: null };
        return true;
    });
    db.updateChannelCallback = jest.fn(async (key, url, token) => {
        if (key !== account.channel_api_key) return false;
        account = { ...account, callback_url: url, callback_token: token, callback_key_sha256: sha256(key) };
        return true;
    });
    db.setChannelBotSecretsToRenew = jest.fn(async ({ channel_api_key: key }, botSecrets) => {
        if (key === account.channel_api_key) account = { ...account, bot_secrets_to_renew: botSecrets };
    });
    db.markChannelKeyUsed = jest.fn(async ({ channel_api_key: key }) => {
        if (key === account.channel_api_key) account = { ...account, key_used_at: Date.now() };
    });
    db.renewChannelBotSecret = jest.fn(async ({ channel_api_key: key }, entityId, { earlier }) => {
        const mine = key === account.channel_api_key && account.bot_secrets_to_renew.includes(earlier);
        if (mine) account = { ...account, bot_secrets_to_renew: account.bot_secrets_to_renew.filter((hash) => hash !== earlier) };
        await new Promise((resolve) => setTimeout(resolve, 20));
        return mine;
    });
}

beforeAll(async () => {
    app = require('../../index');
    // One server on this address: a new port per request can belong to another program here.
    server = require('http').createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    pools = require('pg').Pool.mock.results.map(({ value }) => value);
    const reg = await request(server).post('/api/device/register').set('Host', 'localhost').send({ deviceId: DEVICE, deviceSecret: 's', entityId: 0 });
    bot = (await request(server).post('/api/bind').set('Host', 'localhost').send({ code: reg.body.bindingCode })).body.botSecret;
});

beforeEach(() => {
    account = { id: 7, device_id: DEVICE, channel_api_key: OLD, channel_api_secret: 'ecs_old', status: 'active', callback_url: HOOK, callback_token: 't' };
    connectDb();
    mockSent.length = 0;
    for (const id of Object.keys(app.devices[DEVICE].entities)) if (Number(id) >= 50) delete app.devices[DEVICE].entities[id];
    Object.assign(entity(), { isBound: true, botSecret: bot, bindingType: 'channel', channelAccountId: 7 });
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => app.httpServer.close(resolve));
});

test('the new key and, for a while, the previous one can send; the bot stays as it is', async () => {
    const before = Date.now();
    const res = await call('post', '/account/7/change-key');
    expect(res.status).toBe(200);
    expect(res.body.channel_api_key).toMatch(/^eck_[0-9a-f]{64}$/);
    expect(res.body.previous_key_until).toBeGreaterThanOrEqual(before + PREVIOUS_KEY_MS);
    expect(app.devices[DEVICE].entities[0]).toMatchObject({ isBound: true, botSecret: bot, channelAccountId: 7 });
    expect((await say(res.body.channel_api_key)).status).toBe(200);
    expect((await say(OLD)).status).toBe(200);
    account.previous_key_expires_at = Date.now() - 1;
    expect((await say(OLD)).status).toBe(403);
});

test('the previous key cannot bind or change the callback', async () => {
    await call('post', '/account/7/change-key');
    const body = { channel_api_key: OLD, entityId: 0, callback_url: 'https://example.com/hook', callback_token: 't' };
    for (const [method, path, extra] of [['post', '/bind'], ['post', '/register'], ['post', '/register', { refresh: true }], ['delete', '/register']]) {
        const res = await call(method, path, { ...body, ...extra }, null);
        expect(res.status).toBe(403);
        expect(JSON.stringify(res.body)).not.toContain(bot);
    }
});

test('no reply to the previous key contains the new one', async () => {
    const { body } = await call('post', '/account/7/change-key');
    const res = await say(OLD);
    expect(res.text).not.toContain(body.channel_api_key);
    expect(res.text).not.toContain(body.channel_api_secret);
});

test('the owner can stop the previous key at once', async () => {
    const { body } = await call('post', '/account/7/change-key');
    expect((await call('delete', '/account/7/previous-key')).status).toBe(200);
    expect((await say(OLD)).status).toBe(403);
    expect((await say(body.channel_api_key)).status).toBe(200);
});

test('without keepPrevious the previous key stops immediately', async () => {
    const res = await call('post', '/account/7/change-key', { keepPrevious: false });
    expect(res.body.previous_key_until).toBeNull();
    expect((await say(OLD)).status).toBe(403);
});

test('a second change waits until the previous key has stopped', async () => {
    const { body } = await call('post', '/account/7/change-key');
    const again = await call('post', '/account/7/change-key');
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('previous_key_active');
    expect(account.channel_api_key).toBe(body.channel_api_key);
});

test.each([['post', '/account/7/change-key'], ['delete', '/account/7/previous-key']])('%s %s is for the owner', async (method, path) => {
    expect((await call(method, path, {}, null)).status).toBe(401);
    expect((await call(method, path, {}, 'someone-else')).status).toBe(404);
    expect((await call(method, path, { deviceId: DEVICE }, 'someone-else')).status).toBe(403);
    expect((await call(method, path.replace('7', 'x'))).status).toBe(400);
    expect(account.channel_api_key).toBe(OLD);
});

describe('restart and repair', () => {
    let next = 0;
    // Each request uses its own bot: there is a one-minute pause per bot.
    const repair = (path) => {
        const id = 100 + next++;
        app.devices[DEVICE].entities[id] = { ...entity(), entityId: id };
        return request(server).post(path).set('Host', 'localhost').send({ deviceId: DEVICE, deviceSecret: 's', entityId: id });
    };

    test.each([['/api/channel/self-repair'], ['/api/entity/refresh']])('%s sends the key only to a callback that this key registered', async (path) => {
        expect((await repair(path)).body.success).toBe(true);
        expect(mockSent).toEqual([expect.objectContaining({ key: OLD })]);
        mockSent.length = 0;

        const { body } = await call('post', '/account/7/change-key');
        expect((await repair(path)).body).toMatchObject({ success: false, code: 'channel_key_changed' });
        expect(mockSent).toEqual([]);

        expect((await connect(body.channel_api_key)).status).toBe(200);
        expect((await repair(path)).body.success).toBe(true);
        expect(mockSent).toEqual([expect.objectContaining({ key: body.channel_api_key })]);
    });

    test('after an immediate stop they also ask for the new key first', async () => {
        await call('post', '/account/7/change-key', { keepPrevious: false });
        expect((await repair('/api/channel/self-repair')).body.code).toBe('channel_key_changed');
        expect((await repair('/api/entity/refresh')).body.code).toBe('channel_key_changed');
        expect(mockSent).toEqual([]);
    });

    test('a bot that already sends with the new key is not asked for it again', async () => {
        const { body } = await call('post', '/account/7/change-key');
        expect((await repair('/api/entity/refresh')).body.code).toBe('channel_key_changed');
        await say(body.channel_api_key);
        expect((await repair('/api/entity/refresh')).body.code).toBe('channel_restart_needed');
        expect((await repair('/api/channel/self-repair')).body.code).toBe('channel_restart_needed');
        // Without a callback it is a bot that only sends: there is nothing to restart
        account = { ...account, callback_url: null, callback_key_sha256: null };
        expect((await repair('/api/entity/refresh')).body).toMatchObject({ success: true, pollingMode: true });
        expect(mockSent).toEqual([]);
    });
});

describe('a callback registered with the previous key', () => {
    const sendTo = async () => {
        mockSent.length = 0;
        await request(server).post('/api/client/speak').set('Host', 'localhost').send({ deviceId: DEVICE, deviceSecret: 's', entityId: 0, text: `hi ${Math.random()}` });
        return mockSent.filter((p) => p.url === HOOK).length;
    };

    test('receives messages until that key stops', async () => {
        await call('post', '/account/7/change-key');
        expect(await sendTo()).toBe(1);
        account.previous_key_expires_at = Date.now() - 1;
        expect(await sendTo()).toBe(0);
    });

    test('stops when the owner stops the key, until the new key registers it', async () => {
        const { body } = await call('post', '/account/7/change-key');
        await call('delete', '/account/7/previous-key');
        expect(await sendTo()).toBe(0);
        await connect(body.channel_api_key);
        expect(await sendTo()).toBe(1);
    });

    test('registering reports a failure when the key was changed in between', async () => {
        db.updateChannelCallback.mockResolvedValueOnce(false);
        const res = await connect(OLD);
        expect(res.status).toBe(500);
        expect(res.body.registered).toBeUndefined();
    });
});

describe('new bot secrets after a key change', () => {
    const changeAndConnect = async () => {
        const { body } = await call('post', '/account/7/change-key');
        await connect(body.channel_api_key);
        return body.channel_api_key;
    };

    test('the first bind gives a new secret and every later one the same', async () => {
        const key = await changeAndConnect();
        const first = await bind(key);
        expect(first.status).toBe(200);
        expect(first.body.botSecret).not.toBe(bot);
        expect(first.body.botSecret).toBe(entity().botSecret);
        await connect(key);
        expect((await bind(key)).body.botSecret).toBe(first.body.botSecret);
        expect((await say(key)).status).toBe(403);
        expect((await call('post', '/message', { channel_api_key: key, deviceId: DEVICE, entityId: 0, botSecret: first.body.botSecret, message: 'new secret' }, null)).status).toBe(200);
    });

    test('two at the same time get the same one', async () => {
        const key = await changeAndConnect();
        const [a, b] = await Promise.all([bind(key), bind(key)]);
        expect(a.body.botSecret).not.toBe(bot);
        expect(b.body.botSecret).toBe(a.body.botSecret);
        expect(db.renewChannelBotSecret).toHaveBeenCalledTimes(1);
    });

    test('each further key change gives another one', async () => {
        const first = (await bind(await changeAndConnect())).body.botSecret;
        await call('delete', '/account/7/previous-key');
        expect((await bind(await changeAndConnect())).body.botSecret).not.toBe(first);
    });

    test('nothing changes before the new key has registered the callback', async () => {
        const { body } = await call('post', '/account/7/change-key');
        expect((await bind(body.channel_api_key)).body.botSecret).toBe(bot);
        expect(entity().botSecret).toBe(bot);
        expect((await say(OLD)).status).toBe(200);
    });

    test('when storing fails the old secret keeps working and the next bind tries again', async () => {
        const key = await changeAndConnect();
        db.renewChannelBotSecret.mockRejectedValueOnce(new Error('connection lost'));
        const res = await bind(key);
        expect(res.status).toBe(200);
        expect(res.body.botSecret).toBe(bot);
        expect((await say(key)).status).toBe(200);
        expect((await bind(key)).body.botSecret).not.toBe(bot);
    });

    test('only the bot that binds changes; the others go on with the previous key until they bind', async () => {
        app.devices[DEVICE].entities[50] = { ...entity(), entityId: 50, botSecret: 'second' };
        const sayAs = (key, entityId, botSecret) => call('post', '/message', { channel_api_key: key, deviceId: DEVICE, entityId, botSecret, message: `as ${entityId}` }, null);
        const key = await changeAndConnect();
        const { botSecret } = (await bind(key)).body;
        expect(botSecret).not.toBe(bot);
        expect(entity(50).botSecret).toBe('second');
        expect((await sayAs(OLD, 50, 'second')).status).toBe(200);
        const second = (await bind(key, 50)).body.botSecret;
        expect(second).not.toBe('second');
        expect(entity().botSecret).toBe(botSecret);
        expect((await sayAs(key, 50, second)).status).toBe(200);
        expect((await sayAs(key, 50, 'second')).status).toBe(403);
    });

    test('two new bots that bind at the same time both get a secret that works', async () => {
        Object.assign(entity(), { isBound: false, botSecret: null, bindingType: null, channelAccountId: null });
        const key = await changeAndConnect();
        const answers = await Promise.all([bind(key, undefined), bind(key, undefined)]);
        for (const { status, body } of answers) {
            expect(status).toBe(200);
            expect(entity(body.entityId).botSecret).toBe(body.botSecret);
        }
    });

    test('of two accounts that want the same slot at the same time only one gets it', async () => {
        Object.assign(entity(), { isBound: false, botSecret: null, bindingType: null, channelAccountId: null });
        const key = await changeAndConnect();
        const mine = db.getChannelAccountByKey;
        const other = { id: 8, device_id: DEVICE, channel_api_key: 'eck_other', status: 'active' };
        db.getChannelAccountByKey = jest.fn(async (k) => (k === 'eck_other' ? other : mine(k)));
        const answers = await Promise.all([bind(key), bind('eck_other')]);
        expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
        expect(entity().botSecret).toBe(answers.find((a) => a.status === 200).body.botSecret);
    });

    test('a bot unbound while its secret is renewed does not get one', async () => {
        const key = await changeAndConnect();
        const answer = bind(key).then((res) => res);
        while (!db.renewChannelBotSecret.mock.calls.length) await new Promise((resolve) => setTimeout(resolve, 1));
        Object.assign(entity(), { isBound: false, botSecret: null, bindingType: null, channelAccountId: null });
        expect((await answer).status).toBe(409);
        expect(entity().botSecret).toBeNull();
    });

    test('a bot removed by its owner while its secret is renewed is told so', async () => {
        app.devices[DEVICE].entities[50] = { ...entity(), entityId: 50, botSecret: 'second' };
        const key = await changeAndConnect();
        const answer = bind(key, 50).then((res) => res);
        while (!db.renewChannelBotSecret.mock.calls.length) await new Promise((resolve) => setTimeout(resolve, 1));
        const removed = await request(server).delete('/api/device/entity').set('Host', 'localhost').send({ deviceId: DEVICE, deviceSecret: 's', entityId: 50 });
        expect(removed.status).toBe(200);
        const res = await answer;
        expect(res.status).toBe(409);
        expect(res.body.botSecret).toBeUndefined();
    });

    test('a bot that binds with the previous key while the key is changing also gets a new secret later', async () => {
        app.devices[DEVICE].entities[50] = { ...entity(), entityId: 50, isBound: false, botSecret: null, bindingType: null, channelAccountId: null };
        const change = db.changeChannelAccountKey;
        let late;
        db.changeChannelAccountKey = jest.fn(async (...args) => {
            late = await bind(OLD, 50);
            return change(...args);
        });
        const key = await changeAndConnect();
        expect(late.status).toBe(200);
        expect((await bind(key, 50)).body.botSecret).not.toBe(late.body.botSecret);
    });

    test('what the server sends afterwards carries the new secret', async () => {
        const { botSecret } = (await bind(await changeAndConnect())).body;
        mockSent.length = 0;
        await request(server).post('/api/client/speak').set('Host', 'localhost').send({ deviceId: DEVICE, deviceSecret: 's', entityId: 0, text: 'after the change' });
        const bodies = mockSent.filter((p) => p.url === HOOK).map((p) => p.body).join();
        expect(bodies).toContain(botSecret);
        expect(bodies).not.toContain(bot);
    });

    test('a notification that was waiting during the change is still sent', async () => {
        const mission = express().use(express.json(), jest.requireActual('../../mission')(app.devices).router);
        const realFetch = global.fetch;
        const later = jest.spyOn(global, 'setTimeout');
        try {
            const queued = await request(mission).post('/notify')
                .send({ deviceId: DEVICE, botSecret: bot, entityId: 0, notifications: [{ type: 'TODO', title: 'x', entityIds: [0] }] });
            expect(queued.body.debounced).toBe(true);
            const waiting = later.mock.calls.findIndex(([, ms]) => ms === 5000);
            clearTimeout(later.mock.results[waiting].value);
            entity().botSecret = 'renewed';
            global.fetch = jest.fn(async () => ({ ok: true }));
            await later.mock.calls[waiting][0]();
            expect(JSON.parse(global.fetch.mock.calls[0][1].body).botSecret).toBe('renewed');
        } finally {
            global.fetch = realFetch;
            later.mockRestore();
        }
    });

    const sentTo = async (path, body) => {
        mockSent.length = 0;
        const res = await request(server).post(path).set('Host', 'localhost').send({ deviceId: DEVICE, ...body });
        expect(res.status).toBe(200);
        await new Promise((resolve) => setTimeout(resolve, 50));
        return mockSent.filter((p) => p.url === HOOK).map((p) => p.body).join();
    };

    test.each([
        ['/api/entity/speak-to', { toEntityId: 0 }],
        ['/api/entity/broadcast', {}],
    ])('a message another bot forwards (%s) carries the new secret', async (path, body) => {
        app.devices[DEVICE].entities[50] = { ...entity(), entityId: 50, botSecret: 'sender', channelAccountId: 8 };
        const from = { fromEntityId: 50, botSecret: 'sender', text: 'forwarded', ...body };
        expect(await sentTo(path, from)).toContain(bot);
        const { botSecret } = (await bind(await changeAndConnect())).body;
        const sent = await sentTo(path, { ...from, text: 'forwarded again' });
        expect(sent).toContain(botSecret);
        expect(sent).not.toContain(bot);
    });

    test('a scheduled card reads the secret when it fires', async () => {
        const card = { id: 'c', device_id: DEVICE, title: 'daily', status: 'todo', assigned_bots: [0], schedule_type: 'once', schedule_enabled: true };
        const due = jest.fn(async (sql) => ({ rows: /schedule_next_run_at <= NOW\(\)/.test(sql) ? [card] : [], rowCount: 0 }));
        const push = jest.fn(async () => ({ pushed: true }));
        let kanban;
        jest.isolateModules(() => {
            require('pg').Pool.mockImplementation(() => ({ query: due }));
            kanban = jest.requireActual('../../kanban')(app.devices, { pushToChannelCallback: push, getMissionApiHints: (...args) => `secret=${args[3]}` });
        });
        const every = jest.spyOn(global, 'setInterval').mockReturnValue(null);
        const once = jest.spyOn(global, 'setTimeout').mockReturnValue(null);
        kanban.startBackgroundTimers();
        const tick = every.mock.calls[0][0];
        every.mockRestore();
        once.mockRestore();
        const { botSecret } = (await bind(await changeAndConnect())).body;
        await tick();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(JSON.stringify(push.mock.calls)).toContain(`secret=${botSecret}`);
    });

    test('the owner sees which bots have not changed yet', async () => {
        accountInPools();
        db.getChannelAccountsByDevice = jest.fn(async () => [withLiveCallback(account)]);
        const waiting = async () => {
            const me = await request(server).get('/api/auth/me').set('Host', 'localhost').set('Cookie', cookie(DEVICE));
            return [me.body.user.channelAccounts[0].bots_waiting, (await call('get', '/provision')).body.accounts[0].bots_waiting];
        };
        app.devices[DEVICE].entities[50] = { ...entity(), entityId: 50, botSecret: 'second' };
        expect(await waiting()).toEqual([[], []]);
        const key = await changeAndConnect();
        expect(await waiting()).toEqual([[0, 50], [0, 50]]);
        await bind(key);
        expect(await waiting()).toEqual([[50], [50]]);
        // Still shown after the previous key has stopped, until that bot binds
        account.previous_key_expires_at = Date.now() - 1;
        expect(await waiting()).toEqual([[50], [50]]);
        await bind(key, 50);
        expect(await waiting()).toEqual([[], []]);
    });

    test('a new bot is not bound while pushes still go to the earlier callback', async () => {
        const { body } = await call('post', '/account/7/change-key');
        app.devices[DEVICE].entities[60] = { ...entity(), entityId: 60, isBound: false, botSecret: null, channelAccountId: null, bindingType: null };
        expect((await bind(body.channel_api_key, 60)).status).toBe(409);
        expect(entity(60).isBound).toBe(false);
        await connect(body.channel_api_key);
        expect((await bind(body.channel_api_key, 60)).status).toBe(200);
    });
});

test.each([
    ['/api/debug/dashboard-empty', (d) => d.channelAccounts],
    ['/api/debug/a2a-loop-guard', (d) => d.channelAccounts.rows],
])('%s shows no callback once the key that registered it has stopped', async (path, accounts) => {
    accountInPools();
    const hasCallback = async () => {
        const res = await request(server).get(path).set('Host', 'localhost').query({ deviceId: DEVICE, deviceSecret: 's' });
        expect(res.text).not.toContain(account.channel_api_key);
        return accounts(res.body.diagnostics)[0].hasCallback;
    };
    await call('post', '/account/7/change-key');
    expect(await hasCallback()).toBe(true);
    account.previous_key_expires_at = Date.now() - 1;
    expect(await hasCallback()).toBe(false);
});

describe('a bot restored from the trash', () => {
    const restore = async (row) => {
        db.getEntityTrashItem = jest.fn(async () => ({ id: 1, device_id: DEVICE, entity_id: 70, name: 'back', bot_secret: 'before', ...row }));
        db.deleteEntityTrashItem = jest.fn();
        app.devices[DEVICE].entities[70] = { entityId: 70, isBound: false };
        const res = await request(server).post('/api/device/entity-trash/1/restore').set('Host', 'localhost').send({ deviceId: DEVICE, deviceSecret: 's', entityId: 70 });
        expect(res.status).toBe(200);
        return entity(70);
    };

    test('through a channel: is bound to its account again, with a new secret', async () => {
        const restored = await restore({ binding_type: 'channel', channel_account_id: 7 });
        expect(restored).toMatchObject({ isBound: true, bindingType: 'channel', channelAccountId: 7 });
        expect(restored.botSecret).toMatch(/^[0-9a-f]{32}$/);
        expect((await bind(OLD, 70)).body.botSecret).toBe(restored.botSecret);
    });

    test('through an account of another device: is not bound to it', async () => {
        account.device_id = 'someone-else';
        const restored = await restore({ binding_type: 'channel', channel_account_id: 7 });
        expect(restored.channelAccountId).toBeUndefined();
        expect(restored.botSecret).not.toBe('before');
    });

    test('of any other kind: keeps its secret', async () => {
        expect((await restore({})).botSecret).toBe('before');
    });
});

test('previousKeyUntil reads the text that a BIGINT column returns', () => {
    expect(previousKeyUntil({ previous_key_expires_at: '2000' }, 1000)).toBe(2000);
    expect(previousKeyUntil({ previous_key_expires_at: '2000' }, 2000)).toBeNull();
    expect(previousKeyUntil({ previous_key_expires_at: null }, 1)).toBeNull();
});
