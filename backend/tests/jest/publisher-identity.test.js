/**
 * Publisher routes: the publisher key opens the API, and a request that names a
 * device must also come from that device. Account linking uses a signed state.
 */

process.env.BLOGGER_CLIENT_ID = 'blogger-client';
process.env.BLOGGER_CLIENT_SECRET = 'blogger-client-value';
process.env.WORDPRESS_CLIENT_ID = 'wp-client';
process.env.WORDPRESS_CLIENT_SECRET = 'wp-client-value';

require('./helpers/mock-setup');
jest.doMock('../../auth', () => jest.requireActual('../../auth'));
jest.doMock('../../article-publisher', () => jest.requireActual('../../article-publisher'));

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const KEY = 'test-secret-key';
const publisher = require('../../article-publisher');

let app;
let fetchSpy;
let mine;
let other;
let resolver;
let pools;

const call = (method, path) => request(app)[method](`/api/publisher${path}`).set('Host', 'localhost');
const keyed = (method, path) => call(method, path).set('X-Publisher-Key', KEY);
const cookieFor = (deviceId) =>
    `eclaw_session=${jwt.sign({ userId: `u-${deviceId}`, deviceId }, process.env.JWT_SECRET, { expiresIn: '1h' })}`;

async function makeDevice(deviceId) {
    const deviceSecret = `secret-${deviceId}`;
    const post = (p) => request(app).post(p).set('Host', 'localhost');
    const reg = await post('/api/device/register').send({ deviceId, deviceSecret, entityId: 0 });
    const bind = await post('/api/bind').send({ code: reg.body.bindingCode });
    return { deviceId, deviceSecret, botSecret: bind.body.botSecret };
}

beforeAll(async () => {
    app = require('../../index');
    // restoreMocks forgets these before the first test
    pools = require('pg').Pool.mock.results.map(r => r.value).filter(Boolean);
    mine = await makeDevice('pub-mine');
    other = await makeDevice('pub-other');
});

beforeEach(() => {
    process.env.PUBLISHER_API_KEY = KEY;
    resolver = jest.fn().mockResolvedValue(null);
    publisher.setDeviceVarResolver(resolver);
    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (url) => ({
        ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => '{}',
        json: async () => (String(url).includes('/token')
            ? { access_token: 'at', refresh_token: 'rt', expires_in: 3600 }
            : { items: [{ id: 'b1', name: '<b>Blog</b>', url: 'https://blog.example' }] }),
    }));
});

afterEach(() => fetchSpy.mockRestore());

afterAll(async () => {
    delete process.env.PUBLISHER_API_KEY;
    await new Promise(resolve => app.httpServer.close(resolve));
});

const NAMED = [
    ['get', '/blogger/status'], ['post', '/blogger/publish'], ['delete', '/blogger/post/1'],
    ['get', '/x/me'], ['post', '/x/tweet'], ['delete', '/x/tweet/1'],
    ['get', '/devto/me'], ['post', '/devto/publish'], ['put', '/devto/post/1'], ['delete', '/devto/post/1'],
    ['get', '/qiita/me'], ['post', '/qiita/publish'], ['put', '/qiita/post/1'], ['delete', '/qiita/post/1'],
    ['get', '/wechat/token'], ['post', '/wechat/upload-image'], ['post', '/wechat/draft'], ['get', '/wechat/drafts'], ['delete', '/wechat/draft/1'],
    ['get', '/tumblr/me'], ['post', '/tumblr/publish'], ['delete', '/tumblr/post/1'],
    ['get', '/reddit/me'], ['post', '/reddit/submit'], ['delete', '/reddit/post/1'],
    ['get', '/linkedin/me'], ['post', '/linkedin/publish'], ['delete', '/linkedin/post/1'],
];

describe.each(NAMED)('%s %s with a deviceId', (method, path) => {
    const untouched = () => {
        expect(resolver).not.toHaveBeenCalled();
        expect(fetchSpy).not.toHaveBeenCalled();
    };

    it('needs more than the publisher key', async () => {
        expect((await keyed(method, `${path}?deviceId=${mine.deviceId}`)).status).toBe(401);
        if (method !== 'get') {
            expect((await keyed(method, path).send({ deviceId: mine.deviceId, title: 't', content: 'c', text: 't' })).status).toBe(401);
        }
        untouched();
    });

    it('refuses the session of another device', async () => {
        expect((await keyed(method, `${path}?deviceId=${mine.deviceId}`).set('Cookie', cookieFor(other.deviceId))).status).toBe(403);
        untouched();
    });
});

describe('a request for the caller\'s own device', () => {
    const tweet = (extra, headers = {}) => {
        const r = keyed('post', '/x/tweet');
        for (const [k, v] of Object.entries(headers)) r.set(k, v);
        return r.send({ text: 'hi', deviceId: mine.deviceId, ...extra });
    };

    it.each([
        ['a signed-in session', () => [{}, { Cookie: cookieFor(mine.deviceId) }]],
        ['its deviceSecret', () => [{ deviceSecret: mine.deviceSecret }]],
        ['its deviceSecret in a header', () => [{}, { 'x-device-secret': mine.deviceSecret }]],
        ['its botSecret', () => [{ botSecret: mine.botSecret }]],
    ])('is accepted with %s', async (_name, args) => {
        const res = await tweet(...args());
        expect([401, 403]).not.toContain(res.status);
        expect(resolver).toHaveBeenCalledWith(mine.deviceId, expect.any(String));
    });

    it('still needs the publisher key', async () => {
        const res = await call('post', '/x/tweet').set('Cookie', cookieFor(mine.deviceId)).send({ text: 'hi', deviceId: mine.deviceId });
        expect(res.status).toBe(401);
    });

    it.each([
        ['two different devices', '/x/tweet?deviceId=pub-mine', { deviceId: 'pub-other' }],
        ['a list', '/x/tweet', { deviceId: ['pub-mine'] }],
        ['a repeated query', '/x/tweet?deviceId=pub-mine&deviceId=pub-other', {}],
    ])('rejects %s', async (_name, path, body) => {
        const res = await keyed('post', path).set('Cookie', cookieFor(mine.deviceId)).send({ text: 'hi', ...body });
        expect(res.status).toBe(400);
        expect(resolver).not.toHaveBeenCalled();
    });

    it('checks a device named in an upload form', async () => {
        const upload = () => keyed('post', '/x/media/upload').field('deviceId', mine.deviceId).attach('media', Buffer.from('x'), 'x.png');
        expect((await upload()).status).toBe(401);
        expect(resolver).not.toHaveBeenCalled();
        await upload().set('Cookie', cookieFor(mine.deviceId));
        expect(resolver).toHaveBeenCalledWith(mine.deviceId, expect.any(String));
    });

    it('needs no device for the server\'s own accounts', async () => {
        const res = await keyed('post', '/x/tweet').send({ text: 'hi' });
        expect([401, 403]).not.toContain(res.status);
        expect(resolver).not.toHaveBeenCalled();
    });
});

describe('Blogger account linking', () => {
    const start = (deviceId, cookie) => {
        const r = call('get', `/blogger/oauth/start?deviceId=${deviceId}`);
        return cookie ? r.set('Cookie', cookie) : r;
    };
    const callback = (state, cookie) => {
        const r = call('get', `/blogger/oauth/callback?code=c&state=${encodeURIComponent(state)}`);
        return cookie ? r.set('Cookie', cookie) : r;
    };
    const signedIn = (cookie, deviceId = mine.deviceId) => `${cookie.split(';')[0]}; ${cookieFor(deviceId)}`;
    async function begin() {
        const res = await start(mine.deviceId, cookieFor(mine.deviceId));
        expect(res.status).toBe(302);
        return {
            state: new URL(res.headers.location).searchParams.get('state'),
            cookie: res.headers['set-cookie'].find(c => c.startsWith('eclaw_pub_oauth_blogger=')),
        };
    }
    const linked = async (d) => (await keyed('get', `/blogger/status?deviceId=${d.deviceId}`).set('Cookie', cookieFor(d.deviceId))).body.authorized;

    it('starts only for the signed-in device', async () => {
        expect((await start(mine.deviceId)).status).toBe(401);
        expect((await start(mine.deviceId, cookieFor(other.deviceId))).status).toBe(403);
    });

    it.each([
        ['the earlier unsigned format', async () => ({ state: `${'0'.repeat(32)}:pub-mine` })],
        ['no browser cookie', async () => ({ state: (await begin()).state })],
        ['the cookie of another attempt', async () => ({ state: (await begin()).state, cookie: (await begin()).cookie.split(';')[0] })],
        ['changed contents', async () => {
            const { state, cookie } = await begin();
            const [payload, signature] = state.split('.');
            const data = { ...JSON.parse(Buffer.from(payload, 'base64url')), d: 'pub-other' };
            return { state: `${Buffer.from(JSON.stringify(data)).toString('base64url')}.${signature}`, cookie: cookie.split(';')[0] };
        }],
        ['an expired attempt', async () => {
            const now = Date.now();
            const clock = jest.spyOn(Date, 'now').mockReturnValue(now - 11 * 60 * 1000);
            const res = await begin().finally(() => clock.mockRestore());
            return { state: res.state, cookie: res.cookie.split(';')[0] };
        }],
    ])('rejects %s', async (_name, make) => {
        const { state, cookie } = await make();
        expect((await callback(state, cookie)).status).toBe(400);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(await linked(mine)).toBe(false);
        expect(await linked(other)).toBe(false);
    });

    it('links the device that started it, once', async () => {
        const { state, cookie } = await begin();
        expect(cookie).toMatch(/HttpOnly/i);
        expect(cookie).toMatch(/SameSite=Lax/i);
        const res = await callback(state, signedIn(cookie));
        expect(res.status).toBe(200);
        expect(res.text).not.toContain('<b>Blog</b>');
        expect(await linked(mine)).toBe(true);
        expect(await linked(other)).toBe(false);
        expect((await callback(state, signedIn(cookie))).status).toBe(400);
    });

    it('does not link after the browser signed in to another device, or signed out', async () => {
        const first = await begin();
        const switched = await callback(first.state, signedIn(first.cookie, other.deviceId));
        const second = await begin();
        const signedOut = await callback(second.state, second.cookie.split(';')[0]);
        for (const res of [switched, signedOut]) {
            expect(res.status).toBe(400);
            expect(res.text).toMatch(/start again/);
        }
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(await linked(other)).toBe(false);
    });

    it('shows a provider error as plain text', async () => {
        const res = await call('get', '/blogger/oauth/callback?error=%3Cb%3Ex');
        expect(res.status).toBe(400);
        expect(res.headers['content-type']).toMatch(/text\/plain/);
    });
});

describe('WordPress account linking', () => {
    const start = (cookie) => {
        const r = call('get', '/wordpress/oauth/start');
        return cookie ? r.set('Cookie', cookie) : r;
    };

    it('needs a site admin', async () => {
        expect((await start()).status).toBe(401);
        expect((await start(cookieFor(mine.deviceId))).status).toBe(403);
    });

    it('starts for a site admin', async () => {
        for (const pool of pools) pool.query = jest.fn().mockResolvedValue({ rows: [{ is_admin: true }], rowCount: 1 });
        const res = await start(cookieFor(mine.deviceId));
        expect(res.status).toBe(302);
        expect(new URL(res.headers.location).searchParams.get('state')).toContain('.');
    });

    it('finishes only for a site admin', async () => {
        for (const pool of pools) pool.query = jest.fn().mockResolvedValue({ rows: [{ is_admin: true }], rowCount: 1 });
        const begun = await start(cookieFor(mine.deviceId));
        const state = new URL(begun.headers.location).searchParams.get('state');
        const nonce = begun.headers['set-cookie'].find(c => c.startsWith('eclaw_pub_oauth_wordpress=')).split(';')[0];
        for (const pool of pools) pool.query = jest.fn().mockResolvedValue({ rows: [{ is_admin: false }], rowCount: 1 });
        const finish = (cookie) => call('get', `/wordpress/oauth/callback?code=c&state=${state}`).set('Cookie', cookie);
        expect((await finish(nonce)).status).toBe(401);
        expect((await finish(`${nonce}; ${cookieFor(other.deviceId)}`)).status).toBe(403);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('needs a state this browser started', async () => {
        for (const pool of pools) pool.query = jest.fn().mockResolvedValue({ rows: [{ is_admin: true }], rowCount: 1 });
        const admin = cookieFor(mine.deviceId);
        expect((await call('get', '/wordpress/oauth/callback?code=c').set('Cookie', admin)).status).toBe(400);
        const forged = Buffer.from(JSON.stringify({ p: 'wordpress', d: null, n: 'n', e: Date.now() + 60000 })).toString('base64url');
        const signature = crypto.createHmac('sha256', 'guess').update(forged).digest('base64url');
        const res = await call('get', `/wordpress/oauth/callback?code=c&state=${forged}.${signature}`).set('Cookie', `eclaw_pub_oauth_wordpress=n; ${admin}`);
        expect(res.status).toBe(400);
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});
