'use strict';
// The bridge that lets the Stray Map web page mark an animal as the App does: what it forwards, what it refuses,
// how it shares map reads, and how a photo address is downloaded. The App API is a function here and photo
// addresses are served by a local server reached through an injected lookup, so nothing here goes online.
const http = require('node:http');
const express = require('express');
const sharp = require('sharp');
const localSupertest = require('./helpers/local-supertest');
const bridge = require('../../aihankapps-stray-map-app');

const DEVICE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const OTHER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const ANIMAL = '3b241101-e2bb-4255-8caf-4136c566a962';
const answer = (body, status = 200, headers = {}) =>
    new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

async function setup(handler = () => answer({}), options = {}) {
    const calls = [];
    const app = express();
    app.use(express.json());
    app.use('/app', bridge.createRouter({
        upstream: 'https://api.example', visitorPerMinute: 0, origins: new Set(['https://eclawbot.com']),
        fetchImpl: async (href, init) => { const call = { url: new URL(href), init }; calls.push(call); return handler(call, calls.length); },
        ...options,
    }));
    return { request: await localSupertest(app), calls };
}
const headersOf = call => Object.fromEntries(Object.entries(call.init.headers).map(([key, value]) => [key.toLowerCase(), value]));

describe('addresses a photo may be downloaded from', () => {
    test.each(['127.0.0.1', '127.8.9.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1',
        '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd12:3456::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
        '::ffff:10.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', 'ff02::1', '2001:db8::1', 'not an address'])('%s is refused', address => {
        expect(bridge.publicAddress(address)).toBe(false);
    });
    test.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('%s is public', address => {
        expect(bridge.publicAddress(address)).toBe(true);
    });
    test.each([
        ['ftp://example.com/a.jpg', 'URL_INVALID'], ['javascript:alert(1)', 'URL_INVALID'], ['not a url', 'URL_INVALID'], ['', 'URL_INVALID'],
        ['https://user:pass@example.com/a.jpg', 'URL_NOT_ALLOWED'], ['https://example.com:8443/a.jpg', 'URL_NOT_ALLOWED'],
        ['http://localhost/a.jpg', 'URL_NOT_ALLOWED'], ['http://api.localhost/a.jpg', 'URL_NOT_ALLOWED'], ['http://printer.local/a.jpg', 'URL_NOT_ALLOWED'],
        ['http://postgis.railway.internal/a.jpg', 'URL_NOT_ALLOWED'], ['http://127.0.0.1/a.jpg', 'URL_NOT_ALLOWED'], ['http://[::1]/a.jpg', 'URL_NOT_ALLOWED'],
        ['http://2130706433/a.jpg', 'URL_NOT_ALLOWED'], ['http://0x7f.1/a.jpg', 'URL_NOT_ALLOWED'], ['http://169.254.169.254/latest/meta-data', 'URL_NOT_ALLOWED'],
    ])('%s is refused before connecting (%s)', (raw, code) => {
        expect(() => bridge.allowedUrl(raw)).toThrow(expect.objectContaining({ code }));
    });
    test('ordinary public photo addresses pass', () => {
        expect(bridge.allowedUrl(' https://live.staticflickr.com/65535/1_2_c.jpg#x ').href).toBe('https://live.staticflickr.com/65535/1_2_c.jpg');
        expect(bridge.allowedUrl('http://example.com:80/cat.png').hostname).toBe('example.com');
    });
    test('a name that resolves to a private address is refused at the moment of connecting', done => {
        bridge.guardedLookup('localhost', {}, error => { expect(error && error.code).toBe('URL_NOT_ALLOWED'); done(); });
    });
});

describe('downloading a photo address', () => {
    let server, port;
    const routes = {};
    beforeAll(async () => {
        server = http.createServer((req, res) => (routes[req.url] || ((_q, r) => { r.statusCode = 404; r.end(); }))(req, res));
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        port = server.address().port;
    });
    afterAll(() => new Promise(resolve => server.close(resolve)));
    // The test server stands in for a public site: its name is looked up to the local server, and its port is allowed.
    const lookup = (_host, options, callback) => (options && options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4));
    const check = raw => {
        const url = new URL(raw);
        if (url.hostname === 'photos.test') return url;
        return bridge.allowedUrl(raw);
    };
    const get = (path, options = {}) => bridge.downloadPhoto(`http://photos.test:${port}${path}`, { lookup, check, ...options });

    test('returns the bytes and type of an image', async () => {
        const png = await sharp({ create: { width: 120, height: 100, channels: 3, background: '#f47e65' } }).png().toBuffer();
        routes['/cat.png'] = (_q, r) => { r.setHeader('content-type', 'image/png'); r.end(png); };
        const result = await get('/cat.png');
        expect(result.type).toBe('image/png');
        expect(result.bytes.equals(png)).toBe(true);
    });
    test('follows a redirect only to an address that passes the same check', async () => {
        routes['/to-private'] = (_q, r) => { r.statusCode = 302; r.setHeader('location', 'http://127.0.0.1/secret'); r.end(); };
        await expect(get('/to-private')).rejects.toMatchObject({ code: 'URL_NOT_ALLOWED' });
        routes['/to-metadata'] = (_q, r) => { r.statusCode = 301; r.setHeader('location', 'http://169.254.169.254/latest/meta-data/'); r.end(); };
        await expect(get('/to-metadata')).rejects.toMatchObject({ code: 'URL_NOT_ALLOWED' });
        routes['/hop'] = (_q, r) => { r.statusCode = 307; r.setHeader('location', '/cat.png'); r.end(); };
        await expect(get('/hop')).resolves.toMatchObject({ type: 'image/png' });
        routes['/loop'] = (_q, r) => { r.statusCode = 302; r.setHeader('location', '/loop'); r.end(); };
        await expect(get('/loop')).rejects.toMatchObject({ code: 'URL_UNREACHABLE' });
    });
    test('refuses pages, oversize bodies, errors and slow answers', async () => {
        routes['/page'] = (_q, r) => { r.setHeader('content-type', 'text/html'); r.end('<html></html>'); };
        await expect(get('/page')).rejects.toMatchObject({ code: 'URL_NOT_IMAGE' });
        routes['/svg'] = (_q, r) => { r.setHeader('content-type', 'image/svg+xml'); r.end('<svg/>'); };
        await expect(get('/svg')).rejects.toMatchObject({ code: 'URL_NOT_IMAGE' });
        routes['/big'] = (_q, r) => { r.setHeader('content-type', 'image/jpeg'); r.end(Buffer.alloc(2048)); };
        await expect(get('/big', { maxBytes: 1024 })).rejects.toMatchObject({ code: 'URL_TOO_LARGE' });
        routes['/big-undeclared'] = (_q, r) => { r.setHeader('content-type', 'image/jpeg'); r.write(Buffer.alloc(800)); r.end(Buffer.alloc(800)); };
        await expect(get('/big-undeclared', { maxBytes: 1024 })).rejects.toMatchObject({ code: 'URL_TOO_LARGE' });
        routes['/gone'] = (_q, r) => { r.statusCode = 404; r.end(); };
        await expect(get('/gone')).rejects.toMatchObject({ code: 'URL_HTTP_ERROR', status: 404 });
        routes['/slow'] = () => {};
        await expect(get('/slow', { waitMs: 300 })).rejects.toMatchObject({ code: 'URL_TIMEOUT' });
    });
    test('a private address given directly never connects', async () => {
        let connected = false;
        const spy = (_h, _o, callback) => { connected = true; callback(null, '127.0.0.1', 4); };
        await expect(bridge.downloadPhoto('http://10.0.0.5/a.jpg', { lookup: spy })).rejects.toMatchObject({ code: 'URL_NOT_ALLOWED' });
        expect(connected).toBe(false);
    });
});

describe('turning a downloaded picture into the photo that is sent', () => {
    test('any common picture becomes a JPEG without metadata, at most 2048 pixels on the long side', async () => {
        const png = await sharp({ create: { width: 3000, height: 1500, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
            .withMetadata({ exif: { IFD0: { Copyright: 'someone' } } }).png().toBuffer();
        const jpeg = await bridge.normalisePhoto(sharp, png);
        const metadata = await sharp(jpeg).metadata();
        expect(metadata.format).toBe('jpeg');
        expect([metadata.width, metadata.height]).toEqual([2048, 1024]);
        expect(metadata.exif).toBeUndefined();
    });
    test('vector drawings, broken files and tiny pictures are refused', async () => {
        await expect(bridge.normalisePhoto(sharp, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"/>'))).rejects.toMatchObject({ code: 'URL_NOT_IMAGE' });
        await expect(bridge.normalisePhoto(sharp, Buffer.from('not a picture'))).rejects.toMatchObject({ code: 'URL_NOT_IMAGE' });
        const tiny = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#fff' } }).png().toBuffer();
        await expect(bridge.normalisePhoto(sharp, tiny)).rejects.toMatchObject({ code: 'IMAGE_TOO_SMALL' });
    });
});

describe('what reaches the App API', () => {
    test('only the device id travels with a request: no cookies, no authorization, no other header', async () => {
        const { request, calls } = await setup(() => answer([]));
        await request.get('/app/me/animals').set('x-device-id', DEVICE).set('cookie', 'session=secret').set('authorization', 'Bearer secret')
            .set('x-forwarded-for', '1.2.3.4').expect(200);
        expect(calls).toHaveLength(1);
        expect(calls[0].url.href).toBe('https://api.example/v1/me/animals');
        expect(headersOf(calls[0])).toEqual({ accept: 'application/json', 'user-agent': expect.stringContaining('aihankapps-stray-map-web'), 'x-device-id': DEVICE });
        expect(calls[0].init.redirect).toBe('manual');
    });
    test('the report admin key travels only with the requests a report is made of, and only when it is shaped like a key', async () => {
        const key = 'Zk3_q-' + 'a1B2c3D4e5'.repeat(4);   // 46 URL-safe characters, as the key is
        const png = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#4b9b8a' } }).png().toBuffer();
        const downloads = [];
        const { request, calls } = await setup(call => (call.url.pathname === '/v1/me/animals' ? answer([])
            : call.init.method === 'DELETE' ? answer(null, 204) : answer({ id: call.url.pathname === '/v1/uploads' ? OTHER : ANIMAL }, 201)),
        { download: async (...given) => { downloads.push(given); return { bytes: png, type: 'image/png' }; }, sharp });
        const record = { type: 'cat', description: '橘貓', location: { latitude: 25.03, longitude: 121.56 } };
        await request.post('/app/animals').set('x-device-id', DEVICE).set('x-report-admin-key', key).send(record).expect(201);
        await request.post(`/app/animals/${ANIMAL}/sightings`).set('x-device-id', DEVICE).set('x-report-admin-key', key).send({ location: { latitude: 1, longitude: 2 } }).expect(201);
        await request.post('/app/uploads').set('x-device-id', DEVICE).set('x-report-admin-key', key).attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]), { filename: 'a.jpg', contentType: 'image/jpeg' }).expect(201);
        await request.post('/app/uploads/from-url').set('x-device-id', DEVICE).set('x-report-admin-key', key).send({ url: 'https://example.com/cat.png' }).expect(201);
        expect(calls.map(call => [call.url.pathname, headersOf(call)['x-report-admin-key']])).toEqual([
            ['/v1/animals', key], [`/v1/animals/${ANIMAL}/sightings`, key], ['/v1/uploads', key], ['/v1/uploads', key]]);
        expect(downloads).toEqual([['https://example.com/cat.png']]);   // the photo's own site gets only its address
        // Nothing else carries it: reads, flags, deletions.
        await request.get('/app/me/animals').set('x-device-id', DEVICE).set('x-report-admin-key', key).expect(200);
        await request.post('/app/reports').set('x-device-id', DEVICE).set('x-report-admin-key', key).send({ targetType: 'animal', targetId: ANIMAL, reason: 'spam' }).expect(201);
        await request.delete(`/app/animals/${ANIMAL}`).set('x-device-id', DEVICE).set('x-report-admin-key', key).expect(204);
        expect(calls.slice(4).map(call => headersOf(call)['x-report-admin-key'])).toEqual([undefined, undefined, undefined]);
        // A value that is not shaped like a key is not passed on, and the report goes as anyone's would.
        // `${key}, ${key}` is how the header sent twice arrives.
        for (const odd of ['short', `${key}!`, `${key} ${key}`, `${key}, ${key}`, 'x'.repeat(129)]) {
            await request.post('/app/animals').set('x-device-id', DEVICE).set('x-report-admin-key', odd).send(record).expect(201);
            expect(headersOf(calls.at(-1))).toEqual({ accept: 'application/json', 'user-agent': expect.stringContaining('aihankapps-stray-map-web'), 'x-device-id': DEVICE, 'content-type': 'application/json' });
        }
    });
    test('the create body carries the App\'s fields and nothing else', async () => {
        const { request, calls } = await setup(() => answer({ id: ANIMAL }, 201));
        const sent = { type: 'cat', description: '橘貓', reporterName: '小明', status: 'recently_seen', condition: 'normal', earTipped: null,
            sterilizationStatus: 'unknown', location: { latitude: 25.03, longitude: 121.56, accuracy: 3 }, city: '台北市', district: null,
            photoUploadIds: [OTHER], createdByDeviceId: OTHER, isAdmin: true };
        await request.post('/app/animals').set('x-device-id', DEVICE).send(sent).expect(201, { id: ANIMAL });
        expect(JSON.parse(calls[0].init.body)).toEqual({ type: 'cat', description: '橘貓', reporterName: '小明', status: 'recently_seen',
            condition: 'normal', earTipped: null, sterilizationStatus: 'unknown', location: { latitude: 25.03, longitude: 121.56 }, city: '台北市',
            district: null, photoUploadIds: [OTHER] });
        // The address of the original a record was copied from is asked for by the App API, so it has to reach it.
        await request.post('/app/animals').set('x-device-id', DEVICE).send({ ...sent, sourceUrl: 'https://pets.example.com/post/1' }).expect(201);
        expect(JSON.parse(calls[1].init.body).sourceUrl).toBe('https://pets.example.com/post/1');
    });
    test('the App API\'s word that an address is missing reaches whoever copies', async () => {
        const refused = { error: 'source_url_required', detail: 'sourceUrl' }, { request } = await setup(() => answer(refused, 422));
        await request.post('/app/animals').set('x-device-id', DEVICE).send({ type: 'cat', description: 'x', location: { latitude: 1, longitude: 1 } }).expect(422, refused);
    });
    test.each([
        [{ type: 'cat', description: 'x', location: { latitude: 1, longitude: 1 }, sourceUrl: ['https://pets.example.com/post/1'] }],
        [{ type: 'cat', description: 'x', location: { latitude: 99, longitude: 0 } }],
        [{ type: 'Cat!', description: 'x', location: { latitude: 1, longitude: 1 } }],
        [{ type: 'cat', location: { latitude: 1, longitude: 1 } }],
        [{ type: 'cat', description: 'x', location: { latitude: 1, longitude: 1 }, photoUploadIds: ['../../etc'] }],
        [{ type: 'cat', description: 'x', location: { latitude: 1, longitude: 1 }, photoUploadIds: Array(11).fill(OTHER) }],
        // Coordinates that are not numbers never turn into 0 or 1 and a record somewhere else.
        [{ type: 'cat', description: 'x', location: { latitude: true, longitude: false } }],
        [{ type: 'cat', description: 'x', location: { latitude: ' ', longitude: 121.5 } }],
        [{ type: 'cat', description: 'x', location: { latitude: [25], longitude: 121.5 } }],
        [{ type: 'cat', description: 'x', location: { latitude: '25.03', longitude: '121.56' } }],
        // A field that is there but wrong is refused, not left out.
        [{ type: 'cat', description: 'x', location: { latitude: 1, longitude: 1 }, reporterName: 'x'.repeat(121) }],
        [{ type: 'cat', description: 'x', location: { latitude: 1, longitude: 1 }, earTipped: 'yes' }],
        [{ type: 'cat', description: 'x', location: { latitude: 1, longitude: 1 }, city: 5 }],
        // Photo ids that are there must be a list of distinct ids: never read as "no photos".
        [{ type: 'cat', description: 'x', location: { latitude: 1, longitude: 1 }, photoUploadIds: 'invalid' }],
        [{ type: 'cat', description: 'x', location: { latitude: 1, longitude: 1 }, photoUploadIds: [OTHER, OTHER.toUpperCase()] }],
    ])('a malformed create is answered here and never sent on', async body => {
        const { request, calls } = await setup();
        await request.post('/app/animals').set('x-device-id', DEVICE).send(body).expect(400, { error: 'validation_error' });
        expect(calls).toHaveLength(0);
    });
    test('writes and personal reads need the browser\'s device id', async () => {
        const { request, calls } = await setup();
        await request.post('/app/animals').send({}).expect(400, { error: 'missing_device_id' });
        await request.get('/app/me/animals').set('x-device-id', 'not-a-uuid').expect(400, { error: 'missing_device_id' });
        await request.delete(`/app/animals/${ANIMAL}`).expect(400, { error: 'missing_device_id' });
        await request.post('/app/uploads/from-url').send({ url: 'https://example.com/a.jpg' }).expect(400, { error: 'missing_device_id' });
        expect(calls).toHaveLength(0);
    });
    test('a write from another site is refused', async () => {
        const { request, calls } = await setup(() => answer({ id: ANIMAL }, 201));
        await request.post('/app/animals').set('origin', 'https://evil.example').set('x-device-id', DEVICE)
            .send({ type: 'cat', description: 'x', location: { latitude: 1, longitude: 1 } }).expect(403, { error: 'origin_not_allowed' });
        expect(calls).toHaveLength(0);
    });
    test('accepting the terms always confirms the age and names the web page', async () => {
        const { request, calls } = await setup(() => answer({ ok: true, acceptedAt: 'now' }));
        await request.post('/app/terms/accept').set('x-device-id', DEVICE).send({ termsVersion: '2026-09-14.1', guidelinesVersion: '2026-09-14.1' }).expect(400);
        await request.post('/app/terms/accept').set('x-device-id', DEVICE)
            .send({ termsVersion: '2026-09-14.1', guidelinesVersion: '2026-09-14.1', ageConfirmed: true, userAgent: 'evil' }).expect(200);
        expect(JSON.parse(calls[0].init.body)).toEqual({ termsVersion: '2026-09-14.1', guidelinesVersion: '2026-09-14.1', ageConfirmed: true, userAgent: 'aihankapps-web' });
    });
    test('a sighting is recorded at the given place with no photos', async () => {
        const { request, calls } = await setup(() => answer({ id: OTHER }, 201));
        await request.post(`/app/animals/${ANIMAL}/sightings`).set('x-device-id', DEVICE).send({ location: { latitude: 1, longitude: 2 }, photoUploadIds: [OTHER], description: 'x' }).expect(201);
        expect(calls[0].url.pathname).toBe(`/v1/animals/${ANIMAL}/sightings`);
        expect(JSON.parse(calls[0].init.body)).toEqual({ location: { latitude: 1, longitude: 2 }, photoUploadIds: [] });
    });
    test('a report names what is reported, why, and its details, and nothing else', async () => {
        const { request, calls } = await setup(() => answer({ id: OTHER, hiddenFromYou: true }, 201));
        await request.post('/app/reports').set('x-device-id', DEVICE)
            .send({ targetType: 'animal', targetId: ANIMAL.toUpperCase(), reason: 'unsafe_location', details: '  救援現場  ', targetDeviceId: OTHER, isAdmin: true })
            .expect(201, { id: OTHER, hiddenFromYou: true });
        expect(calls[0].url.href).toBe('https://api.example/v1/reports');
        expect(headersOf(calls[0])['x-device-id']).toBe(DEVICE);
        expect(JSON.parse(calls[0].init.body)).toEqual({ targetType: 'animal', targetId: ANIMAL, reason: 'unsafe_location', details: '救援現場' });
        await request.post('/app/reports').set('x-device-id', DEVICE).send({ targetType: 'photo', targetId: ANIMAL, reason: 'other', details: '   ' }).expect(201);
        expect(JSON.parse(calls[1].init.body)).toEqual({ targetType: 'photo', targetId: ANIMAL, reason: 'other' });
        await request.post('/app/reports').set('x-device-id', DEVICE).send({ targetType: 'comment', targetId: ANIMAL, reason: 'abuse', details: null }).expect(201);
        expect(JSON.parse(calls[2].init.body)).toEqual({ targetType: 'comment', targetId: ANIMAL, reason: 'abuse' });
    });
    test.each([
        [{ targetType: 'user', targetId: ANIMAL, reason: 'spam' }],
        [{ targetType: 'animal', targetId: '../../admin', reason: 'spam' }],
        [{ targetType: 'animal', targetId: ANIMAL, reason: 'boring' }],
        [{ targetType: 'animal', targetId: ANIMAL, reason: 'spam', details: 'x'.repeat(501) }],
        [{ targetType: 'animal', targetId: ANIMAL, reason: 'spam', details: { text: 'x' } }],
    ])('a malformed report is answered here and never sent on', async body => {
        const { request, calls } = await setup();
        await request.post('/app/reports').set('x-device-id', DEVICE).send(body).expect(400, { error: 'validation_error' });
        expect(calls).toHaveLength(0);
    });
    test('the App API\'s answers to a report are passed on: own content, a target that is gone, the hourly limit', async () => {
        const replies = [
            answer({ error: 'cannot_report_own_content' }, 400),
            answer({ error: 'target_not_found' }, 404),
            answer({ statusCode: 429, error: 'Too Many Requests', message: 'Rate limit exceeded' }, 429, { 'retry-after': '600' }),
        ];
        const { request } = await setup((_call, n) => replies[n - 1]);
        const body = { targetType: 'animal', targetId: ANIMAL, reason: 'spam' };
        await request.post('/app/reports').set('x-device-id', DEVICE).send(body).expect(400, { error: 'cannot_report_own_content' });
        await request.post('/app/reports').set('x-device-id', DEVICE).send(body).expect(404, { error: 'target_not_found' });
        expect((await request.post('/app/reports').set('x-device-id', DEVICE).send(body).expect(429)).body).toMatchObject({ retryAfterSeconds: 600 });
        await request.post('/app/reports').send(body).expect(400, { error: 'missing_device_id' });
        await request.post('/app/reports').set('origin', 'https://evil.example').set('x-device-id', DEVICE).send(body).expect(403, { error: 'origin_not_allowed' });
    });
    test('the App API\'s own answers are passed on so the page can explain them', async () => {
        const replies = [
            answer({ error: 'terms_acceptance_required', termsVersion: 'a', guidelinesVersion: 'b' }, 403),
            answer({ error: 'content_rejected', detail: 'content_rejected:description:spam' }, 422),
            answer({ statusCode: 429, error: 'Too Many Requests', message: 'Rate limit exceeded' }, 429, { 'retry-after': '1200' }),
            answer({ error: 'boom' }, 500),
            new Response('<html>', { status: 502 }),
        ];
        const { request } = await setup((_call, n) => replies[n - 1]);
        const body = { type: 'cat', description: 'x', location: { latitude: 1, longitude: 1 } };
        await request.post('/app/animals').set('x-device-id', DEVICE).send(body).expect(403, { error: 'terms_acceptance_required', termsVersion: 'a', guidelinesVersion: 'b' });
        await request.post('/app/animals').set('x-device-id', DEVICE).send(body).expect(422);
        const limited = await request.post('/app/animals').set('x-device-id', DEVICE).send(body).expect(429);
        expect(limited.body).toMatchObject({ retryAfterSeconds: 1200 });
        await request.post('/app/animals').set('x-device-id', DEVICE).send(body).expect(502, { error: 'boom' });
        await request.post('/app/animals').set('x-device-id', DEVICE).send(body).expect(502, { error: 'upstream_unavailable' });
    });
    test('an App API that stops answering is given up on', async () => {
        const { request } = await setup(({ init }) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))), { jsonWaitMs: 200 });
        await request.get('/app/me/animals').set('x-device-id', DEVICE).expect(504, { error: 'upstream_timeout' });
    });
});

describe('reading the map', () => {
    const animal = (id, latitude, longitude) => ({ id, type: 'cat', latitude, longitude });
    test('everyone shares one read of the world, cut to the area each visitor looks at', async () => {
        const world = [animal('a', 25.03, 121.56), animal('b', 48.85, 2.35), animal('c', -33.9, 151.2), animal('d', 21.3, -157.8)];
        const { request, calls } = await setup(() => answer(world));
        const taipei = await request.get('/app/animals?west=121&south=24&east=122&north=26').expect(200);
        expect(taipei.body).toMatchObject({ animals: [{ id: 'a', latitude: 25.03, longitude: 121.56 }], partial: false }); expect(taipei.body.animals).toHaveLength(1);
        const pacific = await request.get('/app/animals?west=150&south=-40&east=-150&north=30').expect(200);   // across the date line
        expect(pacific.body.animals.map(a => a.id)).toEqual(['c', 'd']);
        expect(calls).toHaveLength(1);
        expect(Object.fromEntries(calls[0].url.searchParams)).toEqual({ west: '-180', south: '-90', east: '180', north: '90' });
        // The shared read uses this server's own viewer id, never a visitor's.
        expect(headersOf(calls[0])['x-device-id']).toMatch(/^[0-9a-f-]{36}$/);
        expect(headersOf(calls[0])['x-device-id']).not.toBe(DEVICE);
    });
    test('the shared read is renewed after it goes stale', async () => {
        let time = 0;
        const { request, calls } = await setup(() => answer([]), { now: () => time });
        await request.get('/app/animals?west=0&south=0&east=1&north=1').set('x-device-id', DEVICE).expect(200);
        time += 59000; await request.get('/app/animals?west=0&south=0&east=1&north=1').expect(200);
        time += 2000; await request.get('/app/animals?west=0&south=0&east=1&north=1').expect(200);
        expect(calls).toHaveLength(2);
    });
    test('when the world holds more than one read can carry, a small area is read on its own', async () => {
        const full = Array.from({ length: 1000 }, (_v, i) => animal(`w${i}`, 10 + i / 1000, 10));
        const { request, calls } = await setup(({ url }) => answer(url.searchParams.get('west') === '-180' ? full : [animal('near', 25.03, 121.56)]));
        const small = await request.get('/app/animals?west=121.4&south=24.9&east=121.7&north=25.2').expect(200);
        expect(small.body).toMatchObject({ animals: [{ id: 'near' }], partial: false }); expect(small.body.animals).toHaveLength(1);
        expect(Object.fromEntries(calls[1].url.searchParams)).toEqual({ west: '121', south: '24.5', east: '122', north: '25.5' });
        const large = await request.get('/app/animals?west=0&south=0&east=60&north=60').expect(200);
        expect(large.body.partial).toBe(true);
    });
    test('reads for everyone stop at their allowance instead of exceeding the App API\'s', async () => {
        const { request, calls } = await setup(() => answer({ id: ANIMAL }), { sourcePerMinute: 1, sourceBurst: 2, now: () => 0 });
        await request.get(`/app/animals/${ANIMAL}`).expect(200);
        await request.get('/app/animals/5f2b2f0e-0d0c-4b8a-9e0f-1d2c3b4a5f6e').expect(200);
        await request.get('/app/animals/6f2b2f0e-0d0c-4b8a-9e0f-1d2c3b4a5f6e').expect(503, { error: 'source_busy', retryAfterSeconds: 5 });
        await request.get(`/app/animals/${ANIMAL}`).expect(200);   // already read, so still answered
        expect(calls).toHaveLength(2);
    });
    test('a visitor with a device id reads a detail as themselves, so their own photos under review show', async () => {
        const { request, calls } = await setup(() => answer({ id: ANIMAL, isMine: true }));
        await request.get(`/app/animals/${ANIMAL}`).set('x-device-id', DEVICE).expect(200, { id: ANIMAL, isMine: true });
        expect(headersOf(calls[0])['x-device-id']).toBe(DEVICE);
    });
    test('bad areas and ids are answered here', async () => {
        const { request, calls } = await setup();
        await request.get('/app/animals?west=0&south=10&east=1&north=5').expect(400);
        await request.get('/app/animals?west=abc&south=0&east=1&north=5').expect(400);
        await request.get('/app/animals/..%2F..%2Fadmin').expect(404);
        await request.get('/app/animals/nearby?latitude=1&longitude=2&type=cat').expect(400, { error: 'missing_device_id' });
        expect(calls).toHaveLength(0);
    });
});

describe('one record as it is shown', () => {
    const notice = { id: ANIMAL, type: 'cat', status: 'recently_seen', condition: 'possibly_lost_pet', description: '2016年6月25日在台北市中正路249巷9號走失', district: '大安區', latitude: 25.033964, longitude: 121.564468,
        lastSeenAt: '2026-12-20T00:00:00.000Z', comments: [{ id: '1', body: '請打 0912-345-678' }, { id: '2', body: '我的 0912-345-678', isMine: true }] };
    test('somebody else\'s: when it was lost, no house number, no phone number, about 100 metres; the visitor\'s own as they wrote it', async () => {
        const { request } = await setup(() => answer(notice));
        for (const device of [null, DEVICE]) {
            const call = request.get(`/app/animals/${ANIMAL}`); if (device) call.set('x-device-id', device);
            const { body } = await call.expect(200);
            expect(body).toMatchObject({ notice: true, lostDate: '2016-06-25', old: true, description: '2016年6月25日在台北市中正路249巷走失', latitude: 25.034, longitude: 121.564 });
            expect(body.comments.map(comment => comment.body)).toEqual(['請打 ○○', '我的 0912-345-678']);
        }
        const mine = await setup(() => answer({ ...notice, isMine: true }));
        expect((await mine.request.get(`/app/animals/${ANIMAL}`).set('x-device-id', DEVICE).expect(200)).body).toMatchObject({ description: notice.description, latitude: 25.033964, longitude: 121.564468, old: true });
    });
    test('a copied record names its original, checked here again, and whether the hotline of Taiwan is near; nobody else\'s link is passed on', async () => {
        const read = async extra => { const { request } = await setup(() => answer({ ...notice, city: '臺北市', ...extra })); const { body } = await request.get(`/app/animals/${ANIMAL}`).expect(200); return [body.sourceUrl, body.inTaiwan]; };
        const original = 'https://pets.example.com/post/1';
        expect(await read({ collected: true, sourceUrl: `${original}?fbclid=x` })).toEqual([original, true]);
        expect(await read({ collected: true, sourceUrl: null, city: 'Portland', latitude: 45.5, longitude: -122.6 })).toEqual([null, false]);
        expect(await read({ collected: true, sourceUrl: 'javascript:alert(1)' })).toEqual([null, true]);
        expect(await read({ collected: false, sourceUrl: original })).toEqual([null, undefined]);
        expect(await read({})).toEqual([undefined, undefined]);   // an App API that does not know yet
    });
    test('the visitor\'s own list is passed on untouched, animals nearby are not', async () => {
        const { request } = await setup(() => answer([{ ...notice, distanceMeters: 12 }]));
        expect((await request.get('/app/me/animals').set('x-device-id', DEVICE).expect(200)).body[0]).toEqual({ ...notice, distanceMeters: 12 });
        expect((await request.get('/app/animals/nearby?latitude=25&longitude=121&type=cat').set('x-device-id', DEVICE).expect(200)).body[0]).toMatchObject({ distanceMeters: 12, latitude: 25.034, description: '2016年6月25日在台北市中正路249巷走失' });
    });
});

describe('photos', () => {
    test('a photo address is downloaded here and sent on as the App sends a photo', async () => {
        const png = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#4b9b8a' } }).png().toBuffer();
        const { request, calls } = await setup(() => answer({ id: OTHER, url: 'https://live.staticflickr.com/1_c.jpg', thumbnailUrl: 'https://live.staticflickr.com/1_q.jpg', moderationStatus: 'pending' }, 201),
            { download: async address => { expect(address).toBe('https://example.com/cat.png'); return { bytes: png, type: 'image/png' }; }, sharp });
        const result = await request.post('/app/uploads/from-url').set('x-device-id', DEVICE).send({ url: 'https://example.com/cat.png' }).expect(201);
        expect(result.body).toMatchObject({ id: OTHER, thumbnailUrl: 'https://live.staticflickr.com/1_q.jpg', moderationStatus: 'pending' });
        expect(calls[0].url.pathname).toBe('/v1/uploads');
        const file = calls[0].init.body.get('file');
        expect(file.type).toBe('image/jpeg');
        expect((await sharp(Buffer.from(await file.arrayBuffer())).metadata()).format).toBe('jpeg');
        expect(headersOf(calls[0])['x-device-id']).toBe(DEVICE);
    });
    test.each([
        ['URL_NOT_ALLOWED', 400, 'url_not_allowed'], ['URL_INVALID', 400, 'url_invalid'], ['URL_TIMEOUT', 504, 'url_timeout'],
        ['URL_TOO_LARGE', 413, 'url_too_large'], ['URL_NOT_IMAGE', 415, 'url_not_image'], ['URL_HTTP_ERROR', 502, 'url_unreachable'],
        ['URL_UNREACHABLE', 502, 'url_unreachable'],
    ])('a download that fails with %s is explained and nothing is sent on', async (code, status, error) => {
        const { request, calls } = await setup(() => answer({}, 201), { download: async () => { throw Object.assign(new Error(code), { code }); }, sharp });
        await request.post('/app/uploads/from-url').set('x-device-id', DEVICE).send({ url: 'https://example.com/a.jpg' }).expect(status, { error });
        expect(calls).toHaveLength(0);
    });
    test('only a few photos are on their way at once, from the download or the file until the App API has answered', async () => {
        let release, passOn;
        const gate = new Promise(resolve => { release = resolve; });
        const answered = new Promise(resolve => { passOn = resolve; });
        const png = await sharp({ create: { width: 120, height: 120, channels: 3, background: '#fff' } }).png().toBuffer();
        const { request, calls } = await setup(async () => { await answered; return answer({ id: OTHER }, 201); },
            { maxUploads: 1, sharp, download: async () => { await gate; return { bytes: png, type: 'image/png' }; } });
        const first = request.post('/app/uploads/from-url').set('x-device-id', DEVICE).send({ url: 'https://example.com/1.png' }).then(r => r);
        await new Promise(resolve => setTimeout(resolve, 50));
        await request.post('/app/uploads/from-url').set('x-device-id', DEVICE).send({ url: 'https://example.com/2.png' }).expect(503, { error: 'source_busy', retryAfterSeconds: 5 });
        release();
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(calls).toHaveLength(1);   // downloaded; the App API has not answered yet
        await request.post('/app/uploads').set('x-device-id', DEVICE).attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { filename: 'a.jpg', contentType: 'image/jpeg' })
            .expect(503, { error: 'source_busy', retryAfterSeconds: 5 });
        expect(calls).toHaveLength(1);
        passOn();
        expect((await first).status).toBe(201);
        await request.post('/app/uploads').set('x-device-id', DEVICE).attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { filename: 'a.jpg', contentType: 'image/jpeg' }).expect(201);
    });
    test('a photo sent again with the same key, after its answer was lost, is answered with the first photo and stored once', async () => {
        const KEY = '0b7c4f8e-2d1a-4c3b-9e8f-7a6b5c4d3e2f';
        let count = 0;
        const { request, calls } = await setup(() => answer({ id: [OTHER, '7d5e6f70-8192-4a3b-9c4d-5e6f708192a3'][count++] || 'x', moderationStatus: 'pending' }, 201));
        const send = (device = DEVICE, key = KEY) => request.post(`/app/uploads?key=${key}`).set('x-device-id', device)
            .attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { filename: 'a.jpg', contentType: 'image/jpeg' });
        expect((await send().expect(201)).body.id).toBe(OTHER);
        expect((await send().expect(201)).body.id).toBe(OTHER);
        expect(calls).toHaveLength(1);
        // A key is this browser's own: another browser with the same key sends its own photo.
        expect((await send('a3c1e7b2-5f4d-4e6a-8b9c-0d1e2f3a4b5c').expect(201)).body.id).not.toBe(OTHER);
        expect(calls).toHaveLength(2);
    });
    test('a repeat that comes while the first photo is still on its way waits for it; a photo that was not stored is sent again', async () => {
        const KEY = '1c8d5f9e-3e2b-4d4c-8f9a-8b7c6d5e4f3a';
        let passOn, fail = false;
        const answered = new Promise(resolve => { passOn = resolve; });
        const { request, calls } = await setup(async () => { if (fail) return answer({ error: 'storage_unavailable' }, 500); await answered; return answer({ id: OTHER }, 201); });
        const send = key => request.post(`/app/uploads?key=${key}`).set('x-device-id', DEVICE)
            .attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { filename: 'a.jpg', contentType: 'image/jpeg' }).then(r => r);
        const first = send(KEY);
        await new Promise(resolve => setTimeout(resolve, 50));
        const repeat = send(KEY);
        await new Promise(resolve => setTimeout(resolve, 50));
        passOn();
        expect([(await first).status, (await repeat).status, (await repeat).body.id]).toEqual([201, 201, OTHER]);
        expect(calls).toHaveLength(1);
        fail = true;
        const OTHER_KEY = '2d9e6a0f-4f3c-4e5d-9a0b-9c8d7e6f5a4b';
        expect((await send(OTHER_KEY)).status).toBe(502);
        expect((await send(OTHER_KEY)).status).toBe(502);
        expect(calls).toHaveLength(3);   // not stored, so not kept: the second try is sent on
    });
    test('a chosen file is passed on once, as a photo, with its type', async () => {
        const { request, calls } = await setup(() => answer({ id: OTHER, moderationStatus: 'pending' }, 201));
        await request.post('/app/uploads').set('x-device-id', DEVICE).attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { filename: 'IMG_1.JPG', contentType: 'image/jpeg' }).expect(201);
        const file = calls[0].init.body.get('file');
        expect([file.type, file.name, file.size]).toEqual(['image/jpeg', 'photo.jpg', 7]);
        await request.post('/app/uploads').set('x-device-id', DEVICE).attach('file', Buffer.from('<svg/>'), { filename: 'a.svg', contentType: 'image/svg+xml' }).expect(415, { error: 'unsupported_image' });
        await request.post('/app/uploads').set('x-device-id', DEVICE).field('note', 'x').expect(400, { error: 'photo_missing' });
        expect(calls).toHaveLength(1);
    });
});

describe('answers that are not passed on as they came', () => {
    test('an answer that cannot be read is never passed on as an empty one', async () => {
        const { request } = await setup(({ url }) => (url.pathname === '/v1/me/animals'
            ? new Response('<html>busy</html>', { status: 200, headers: { 'content-type': 'text/html' } })
            : new Response(null, { status: 201 })));
        await request.get('/app/me/animals').set('x-device-id', DEVICE).expect(502, { error: 'upstream_unavailable' });
        await request.post('/app/animals').set('x-device-id', DEVICE).send({ type: 'cat', description: 'x', location: { latitude: 1, longitude: 1 } })
            .expect(502, { error: 'upstream_unavailable' });
    });
    test('a busy or failed read of one record is not kept for everyone; the record, or the word that it is gone, is', async () => {
        const answers = [answer({ error: 'boom' }, 500), answer({ error: 'too_many_requests' }, 429), answer({ id: ANIMAL }), answer({ error: 'not_found' }, 404)];
        const { request, calls } = await setup(() => answers.shift(), { now: () => 0 });
        await request.get(`/app/animals/${ANIMAL}`).expect(502);
        await request.get(`/app/animals/${ANIMAL}`).expect(429);
        await request.get(`/app/animals/${ANIMAL}`).expect(200, { id: ANIMAL });
        await request.get(`/app/animals/${ANIMAL}`).expect(200, { id: ANIMAL });   // kept
        expect(calls).toHaveLength(3);
        await request.get(`/app/animals/${OTHER}`).expect(404);
        await request.get(`/app/animals/${OTHER}`).expect(404);   // kept
        expect(calls).toHaveLength(4);
    });
    test('coordinates in an address that are blank are refused before anything is read', async () => {
        const { request, calls } = await setup(() => answer([]));
        await request.get('/app/animals/nearby?latitude=%20&longitude=121.5&type=cat').set('x-device-id', DEVICE).expect(400, { error: 'validation_error' });
        await request.post(`/app/animals/${ANIMAL}/sightings`).set('x-device-id', DEVICE).send({ location: { latitude: true, longitude: 0 } })
            .expect(400, { error: 'validation_error' });
        expect(calls).toHaveLength(0);
    });
    test('when the App API says the terms changed, the next visitor reads the new ones at once', async () => {
        let version = 'v1';
        const { request } = await setup(({ url, init }) => {
            if (url.pathname === '/v1/terms') return answer({ terms: version, guidelines: version, privacy: version });
            return JSON.parse(init.body).termsVersion === version ? answer({ ok: true }) : answer({ error: 'stale_terms_version', current: { terms: version } }, 409);
        }, { now: () => 0 });
        await request.get('/app/terms').expect(200, { terms: 'v1', guidelines: 'v1', privacy: 'v1' });
        version = 'v2';
        await request.get('/app/terms').expect(200, { terms: 'v1', guidelines: 'v1', privacy: 'v1' });   // still the read from before
        await request.post('/app/terms/accept').set('x-device-id', DEVICE).send({ termsVersion: 'v1', guidelinesVersion: 'v1', ageConfirmed: true })
            .expect(409);
        await request.get('/app/terms').expect(200, { terms: 'v2', guidelines: 'v2', privacy: 'v2' });
    });
});

describe('photos cut off, repeated, or answered strangely', () => {
    const http = require('node:http');
    const KEY = '3e0f7b1a-5a4d-4f6e-8b1c-0d9e8f7a6b5c';
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    // A server of its own, so a request can be cut off halfway, as a phone losing its connection does.
    async function served(handler, options = {}) {
        const calls = [];
        const app = express();
        app.use(express.json());
        app.use('/app', bridge.createRouter({ upstream: 'https://api.example', visitorPerMinute: 0, origins: new Set(['https://eclawbot.com']),
            fetchImpl: async (href, init) => { const call = { url: new URL(href), init }; calls.push(call); return handler(call, calls.length); }, ...options }));
        const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
        return { server, port: server.address().port, calls };
    }
    function startUpload(port) {
        const request = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/app/uploads',
            headers: { 'content-type': 'multipart/form-data; boundary=cut', 'content-length': '200000', 'x-device-id': DEVICE } });
        request.on('error', () => {});
        request.write('--cut\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n');
        request.write(Buffer.alloc(1000, 1));
        return request;
    }
    function upload(port) {
        return new Promise((resolve, reject) => {
            const body = Buffer.concat([Buffer.from('--done\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'), jpeg, Buffer.from('\r\n--done--\r\n')]);
            const request = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/app/uploads',
                headers: { 'content-type': 'multipart/form-data; boundary=done', 'content-length': String(body.length), 'x-device-id': DEVICE } }, response => {
                let text = ''; response.on('data', chunk => { text += chunk; }); response.on('end', () => resolve({ status: response.statusCode, body: text }));
            });
            request.on('error', reject); request.end(body);
        });
    }
    const soon = ms => new Promise(resolve => setTimeout(resolve, ms));
    test('a photo cut off halfway gives its place back at once', async () => {
        const { server, port, calls } = await served(() => answer({ id: OTHER }, 201), { maxUploads: 1 });
        try {
            const cut = startUpload(port);
            await soon(100);
            expect((await upload(port)).status).toBe(503);   // the one place is taken while the photo comes in
            cut.destroy();
            await soon(100);
            expect((await upload(port)).status).toBe(201);   // and given back when the sending stops
            expect(calls).toHaveLength(1);
        } finally { server.close(); }
    });
    test('a photo that takes too long to come in gives its place back', async () => {
        const { server, port } = await served(() => answer({ id: OTHER }, 201), { maxUploads: 1, receiveWaitMs: 200 });
        try {
            const slow = startUpload(port);
            await soon(400);
            expect((await upload(port)).status).toBe(201);
            slow.destroy();
        } finally { server.close(); }
    });
    test('repeats waiting for a photo that was not stored send it again once, and share that answer', async () => {
        let first;
        const held = new Promise(resolve => { first = resolve; });
        const { request, calls } = await setup(async (_call, count) => (count === 1 ? held : answer({ id: OTHER }, 201)));
        const send = () => request.post(`/app/uploads?key=${KEY}`).set('x-device-id', DEVICE)
            .attach('file', jpeg, { filename: 'a.jpg', contentType: 'image/jpeg' }).then(r => r);
        const original = send();
        await soon(50);
        const repeats = [send(), send()];
        await soon(50);
        first(answer({ error: 'storage_unavailable' }, 503));
        const answers = await Promise.all([original, ...repeats]);
        expect(answers.map(r => r.status)).toEqual([503, 201, 201]);
        expect(answers[1].body.id).toBe(OTHER);
        expect(answers[2].body.id).toBe(OTHER);
        expect(calls).toHaveLength(2);   // the first, and one more: not one more for each repeat
    });
    test('answers that are not the list or the record a page reads are not passed on', async () => {
        const { request } = await setup(({ url }) => {
            if (url.pathname === '/v1/me/animals') return answer({});
            if (url.pathname === '/v1/animals/nearby') return answer([{}]);
            if (url.pathname === '/v1/uploads') return answer({ moderationStatus: 'pending' }, 201);
            return answer({ status: 'recently_seen' });
        });
        await request.get('/app/me/animals').set('x-device-id', DEVICE).expect(502, { error: 'upstream_unavailable' });
        await request.get('/app/animals/nearby?latitude=25&longitude=121&type=cat').set('x-device-id', DEVICE).expect(502, { error: 'upstream_unavailable' });
        await request.get(`/app/animals/${ANIMAL}`).set('x-device-id', DEVICE).expect(502, { error: 'upstream_unavailable' });
        await request.post('/app/uploads').set('x-device-id', DEVICE).attach('file', jpeg, { filename: 'a.jpg', contentType: 'image/jpeg' })
            .expect(502, { error: 'upstream_unavailable' });
    });
    test('a shared read whose answer cannot be read is not kept for everyone', async () => {
        const answers = [new Response('<html>busy</html>', { status: 200, headers: { 'content-type': 'text/html' } }), answer({ id: ANIMAL })];
        const { request, calls } = await setup(() => answers.shift(), { now: () => 0 });
        await request.get(`/app/animals/${ANIMAL}`).expect(502);
        await request.get(`/app/animals/${ANIMAL}`).expect(200, { id: ANIMAL });
        expect(calls).toHaveLength(2);
    });
});
