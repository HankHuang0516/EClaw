'use strict';
// lib/public-fetch.js and what uses it. Names are answered here; "public" means this machine, where the test server listens.
jest.mock('dns', () => ({ ...jest.requireActual('dns'), lookup: jest.fn() }));
jest.mock('../../lib/public-fetch', () => {
    const real = jest.requireActual('../../lib/public-fetch');
    return { ...real, ...real.create(address => address === '127.0.0.1') };
});
const dns = require('dns');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const zlib = require('zlib');
const { publicFetch, publicSend, isPublicAddress, MAX_REDIRECTS, PAGE_BYTES } = require('../../lib/public-fetch');

const HOSTS = { 'a.test': ['127.0.0.1'], 'b.test': ['127.0.0.1'], 'inside.test': ['10.0.0.5'], 'mixed.test': ['127.0.0.1', 'fd12::5'] };
let names, pages, opened, server, port, inside, insideOpened = 0, sentBytes;
const at = (host, where = '/') => `http://${host}:${port}${where}`;
const page = (text, type = 'text/html', status = 200) => (req, res) => { res.writeHead(status, { 'content-type': type }); res.end(text); };
const to = (location, status = 302) => (req, res) => { res.writeHead(status, { location }); res.end('moved'); };
beforeAll(async () => {
    server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', c => chunks.push(c)).on('end', () => {
            opened.push({ url: 'http://' + req.headers.host + req.url, method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString() });
            (pages[req.url] || page('nothing here', 'text/html', 404))(req, res);
        });
    });
    // Stands for a service of our own: it must never see a connection.
    inside = net.createServer(socket => { insideOpened++; socket.destroy(); });
    await Promise.all([server, inside].map(s => new Promise(resolve => s.listen(0, s === server ? '127.0.0.1' : '::1', resolve))));
    port = server.address().port;
});
afterAll(() => { server.closeAllConnections(); expect(insideOpened).toBe(0); return Promise.all([server, inside].map(s => new Promise(resolve => s.close(resolve)))); });
beforeEach(() => {
    opened = []; sentBytes = 0; names = { ...HOSTS };
    pages = { '/': page('<title>T</title><body>hello</body>') };
    dns.lookup.mockReset().mockImplementation((host, options, done) => {
        const callback = typeof options === 'function' ? options : done;
        const found = typeof names[host] === 'function' ? names[host]() : names[host];
        if (!found) return callback(Object.assign(new Error('no'), { code: 'ENOTFOUND' }));
        const all = found.map(address => ({ address, family: net.isIP(address) }));
        return options && options.all ? callback(null, all) : callback(null, all[0].address, all[0].family);
    });
});
const urls = () => opened.map(o => o.url);
/** Sends `total` bytes as fast as they are taken; counts what went out. */
const large = (total, headers = { 'content-type': 'text/html' }) => (req, res) => {
    const block = Buffer.alloc(64 * 1024, 'a');
    res.writeHead(200, headers);
    const more = () => {
        while (sentBytes < total) { sentBytes += block.length; if (!res.write(block)) return res.once('drain', more); }
        res.end();
    };
    more();
};
/** Sends the headers at once and then a little every 20 ms, for ever. */
const drip = (type = 'text/html') => (req, res) => {
    res.writeHead(200, { 'content-type': type });
    const timer = setInterval(() => res.write('a'), 20);
    res.on('close', () => clearInterval(timer));
};

test.each(['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '127.9.9.9', '169.254.1.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'febf::1', 'ff02::1', '', 'x'])('not public: %s', address => { expect(isPublicAddress(address)).toBe(false); });
test.each(['8.8.8.8', '172.15.0.1', '172.32.0.1', '100.63.0.1', '192.169.0.1', '2606:4700::1111', '::ffff:8.8.8.8'])('public: %s', address => { expect(isPublicAddress(address)).toBe(true); });

test('a server that switches protocols instead of answering: the request fails right away, with a time limit or without', async () => {
    pages['/switch'] = (req, res) => res.socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    const started = Date.now();
    await expect(publicFetch(at('a.test', '/switch'), { timeoutMs: 3000 })).rejects.toThrow('fetch failed');
    await expect(publicSend(at('a.test', '/switch'), { method: 'POST', body: '{}' })).rejects.toThrow('fetch failed');
    expect(Date.now() - started).toBeLessThan(2000);
}, 8000);
// Both ways out take the same steps from address to address.
describe.each([['publicFetch', publicFetch], ['publicSend', (url, options) => publicSend(url, { signal: AbortSignal.timeout(5000), ...options })]])('%s', (_, go) => {
    test('follows redirects between public addresses, relative ones too', async () => {
        Object.assign(pages, { '/1': to('/2', 301), '/2': to(at('b.test', '/end'), 307), '/end': page('done') });
        expect(await (await go(at('a.test', '/1'), { headers: { Accept: 'text/html' } })).text()).toBe('done');
        expect(urls()).toEqual([at('a.test', '/1'), at('a.test', '/2'), at('b.test', '/end')]);
        for (const request of opened) expect(request.headers.accept).toBe('text/html');
    });
    test.each(['http://inside.test/', 'http://mixed.test/', 'http://localhost/', 'http://LOCALHOST./', 'http://x.localhost/', 'http://db.internal/', 'http://127.2/', 'http://2130706434/', 'http://0x7f.0.0.2/',
        'http://[::1]/', 'http://[::ffff:127.0.0.2]/', 'http://[fd12::1]:3000/'])('%s is not opened, first or as a redirect', async url => {
        await expect(go(url)).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' });
        pages['/in'] = to(url);
        await expect(go(at('a.test', '/in'))).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' });
        expect(urls()).toEqual([at('a.test', '/in')]);
    });
    test('other schemes and unknown names are not opened', async () => {
        pages['/'] = to('file:///x');
        await expect(go(at('a.test'))).rejects.toMatchObject({ code: 'UNSUPPORTED_URL' });
        await expect(go('https://unknown.test/')).rejects.toMatchObject({ code: 'UNKNOWN_HOST' });
        await expect(go('http://a.test:25/')).rejects.toMatchObject({ code: 'UNSUPPORTED_URL' });
    });
    test('stops after the last allowed redirect', async () => {
        const chain = n => { for (let i = 0; i < n; i++) pages['/' + i] = to(`/${i + 1}`); pages['/' + n] = page('end'); };
        chain(MAX_REDIRECTS);
        expect(await (await go(at('a.test', '/0'))).text()).toBe('end');
        chain(MAX_REDIRECTS + 1);
        await expect(go(at('a.test', '/0'))).rejects.toMatchObject({ code: 'TOO_MANY_REDIRECTS' });
    });
    test('a redirect status without an address is handed back', async () => {
        pages['/'] = (req, res) => { res.writeHead(304); res.end(); };
        expect((await go(at('a.test'))).status).toBe(304);
    });
    test('from the address that was checked: the name is asked once per hop', async () => {
        let asked = 0;
        names['turns.test'] = () => (++asked === 1 ? ['127.0.0.1'] : ['::1']);
        pages['/'] = to(`http://b.test:${port}/end`);
        pages['/end'] = page('done');
        expect(await (await go(at('turns.test'))).text()).toBe('done');
        expect(asked).toBe(1);
        expect(dns.lookup).toHaveBeenCalledTimes(2);
    });
    test('a status of the site\'s own is handed on as it is, without a page', async () => {
        pages['/'] = page('go away', 'text/html', 999);
        const response = await go(at('a.test'));
        expect([response.status, response.ok, response.body, await response.text()]).toEqual([999, false, null, '']);
    });
    test('nobody there: the error looks like that of fetch', async () => {
        await expect(go('http://a.test:1/')).rejects.toMatchObject({ name: 'TypeError', message: 'fetch failed', cause: { code: 'ECONNREFUSED' } });
    });
    test('a name that takes too long to look up counts towards the time', async () => {
        dns.lookup.mockImplementation(() => {});
        await expect(go(at('a.test'), { timeoutMs: 50, signal: AbortSignal.timeout(50) })).rejects.toMatchObject({ name: 'TimeoutError' });
    });
});

describe('publicFetch reads a page', () => {
    test('150 MB: only the first part is taken', async () => {
        pages['/'] = large(150 * 1024 * 1024);
        expect(await (await publicFetch(at('a.test'))).text()).toHaveLength(PAGE_BYTES);
        expect(await (await publicFetch(at('a.test'), { maxBytes: 100 })).text()).toHaveLength(100);
        expect(sentBytes).toBeLessThan(20 * 1024 * 1024);
    });
    test('the limit is on the unpacked size', async () => {
        const packed = { gzip: zlib.gzipSync, br: b => zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 1 } }), deflate: zlib.deflateSync };
        for (const [name, pack] of Object.entries(packed)) {
            const send = body => (req, res) => { res.writeHead(200, { 'content-encoding': name }); res.end(pack(body)); };
            pages['/small'] = send(Buffer.from('臺灣'));
            pages['/big'] = send(Buffer.alloc(30 * 1024 * 1024));
            expect(await (await publicFetch(at('a.test', '/small'))).text()).toBe('臺灣');
            expect((await (await publicFetch(at('a.test', '/big'))).arrayBuffer()).byteLength).toBe(PAGE_BYTES);
        }
    });
    test('the time runs on after the headers, also for a packed body', async () => {
        pages['/'] = drip();
        pages['/packed'] = (req, res) => { res.writeHead(200, { 'content-encoding': 'gzip' }); res.write(zlib.gzipSync('hello').subarray(0, 12)); };
        for (const where of ['/', '/packed']) {
            const started = Date.now(), response = await publicFetch(at('a.test', where), { timeoutMs: 300 });
            expect(response.status).toBe(200);
            await expect(response.text()).rejects.toMatchObject({ name: 'TimeoutError' });
            expect(Date.now() - started).toBeLessThan(3000);
        }
    });
    test('a connection that breaks off is an error', async () => {
        pages['/'] = (req, res) => { res.writeHead(200, { 'content-length': '100' }); res.write('part'); setTimeout(() => res.destroy(), 20); };
        await expect((await publicFetch(at('a.test'))).text()).rejects.toThrow();
    });
});

describe('publicSend to a bot', () => {
    const credentials = { Authorization: 'Bearer synthetic', 'X-Callback-Token': 'synthetic', 'Content-Type': 'application/json' };
    const send = (url, options) => publicSend(url, { method: 'POST', headers: credentials, body: '{"text":"hi"}', signal: AbortSignal.timeout(5000), ...options });
    const got = () => opened.splice(0).map(o => [o.method, o.body, o.headers['content-type'], o.headers.authorization, o.headers['x-callback-token']]);
    const POST = ['POST', '{"text":"hi"}', 'application/json', 'Bearer synthetic', 'synthetic'], GET = ['GET', '', undefined, 'Bearer synthetic', 'synthetic'];
    test.each([[301, GET], [302, GET], [303, GET], [307, POST], [308, POST]])('%i: goes on as fetch does, or as POST when asked to', async (status, second) => {
        Object.assign(pages, { '/hook': to('/hook/', status), '/hook/': page('ok') });
        expect((await send(at('a.test', '/hook'))).ok).toBe(true);
        expect(got()).toEqual([POST, second]);
        expect((await send(at('a.test', '/hook'), { keepPost: true })).ok).toBe(true);
        expect(got()).toEqual([POST, POST]);
    });
    test('once it is a GET it stays one', async () => {
        Object.assign(pages, { '/hook': to('/a', 302), '/a': to('/b', 307), '/b': page('ok') });
        await send(at('a.test', '/hook'));
        expect(got()).toEqual([POST, GET, GET]);
    });
    test('a server that points at its result page and takes only GET there: the push has arrived', async () => {
        pages['/exec'] = to('/result', 302);
        pages['/result'] = (req, res) => page(req.method, 'text/plain', req.method === 'GET' ? 200 : 405)(req, res);
        expect((await send(at('a.test', '/exec'))).status).toBe(200);
    });
    test('the text arrives whole and with its length; values are tidied up as fetch does', async () => {
        pages['/hook'] = page('{"ok":true}', 'application/json');
        const body = JSON.stringify({ text: '你好 🦞' });
        const response = await send(at('a.test', '/hook'), { body, headers: { ...credentials, Authorization: 'Bearer synthetic\n' } });
        expect(await response.json()).toEqual({ ok: true });
        expect(opened[0]).toMatchObject({ body, headers: { authorization: 'Bearer synthetic', 'content-length': String(Buffer.byteLength(body)), accept: '*/*', 'user-agent': 'node' } });
        expect(opened[0].headers['transfer-encoding']).toBeUndefined();
    });
    test('an answer that does not end, or never comes: over when the time is, and without a time limit it still works', async () => {
        pages['/drip'] = drip();
        pages['/silent'] = () => {};
        const response = await send(at('a.test', '/drip'), { signal: AbortSignal.timeout(200) });
        await expect(response.text()).rejects.toMatchObject({ name: 'TimeoutError' });
        await expect(send(at('a.test', '/silent'), { signal: AbortSignal.timeout(200) })).rejects.toMatchObject({ name: 'TimeoutError' });
        expect(await (await send(at('a.test'), { signal: undefined })).text()).toContain('hello');
    });
    test('150 MB back: at most 10 MB are taken', async () => {
        pages['/'] = large(150 * 1024 * 1024);
        expect((await (await send(at('a.test'))).arrayBuffer()).byteLength).toBe(10 * PAGE_BYTES);
    });
    test('who asks for what', () => {
        const read = file => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
        expect(read('channel-api.js').match(/keepPost: true/g)).toHaveLength(1);
        expect(read('index.js')).not.toMatch(/keepPost/);
    });
    test('credentials go to another host only when asked for', async () => {
        Object.assign(pages, { '/hook': to(at('b.test', '/new'), 307), '/new': to('/newer', 308), '/newer': page('ok') });
        const seen = () => opened.splice(0).map(o => [o.headers.authorization, o.headers['x-callback-token'], o.headers['content-type'], o.body]);
        const all = ['Bearer synthetic', 'synthetic', 'application/json', '{"text":"hi"}'], none = [undefined, undefined, 'application/json', '{"text":"hi"}'];
        await send(at('a.test', '/hook'));
        expect(seen()).toEqual([all, none, none]);
        await send(at('a.test', '/hook'), { credentialsFollow: true });
        expect(seen()).toEqual([all, all, all]);
    });
});

describe('GET /web-fetch', () => {
    const express = require('express');
    const request = require('./helpers/local-supertest');
    const botTools = require('../../bot-tools');
    if (botTools.setCallerCheck) botTools.setCallerCheck(() => 0);
    const app = express().use(botTools.router);
    let device = 0;
    const get = async url => (await request(app)).get('/web-fetch').query({ url, deviceId: 'device-' + ++device, botSecret: 'synthetic' });
    test('a page behind a redirect is read', async () => {
        pages['/moved'] = to('/');
        const res = await get(at('a.test', '/moved'));
        expect([res.status, res.body.title, res.body.content]).toEqual([200, 'T', 'hello']);
    });
    test('each hop gets the same check as the first address', async () => {
        Object.assign(pages, { '/in': to('http://inside.test/'), '/loop': to('/loop'), '/lost': to('https://unknown.test/') });
        for (const [url, status] of [['http://inside.test/', 403], [at('a.test', '/in'), 403], ['https://unknown.test/', 400], [at('a.test', '/lost'), 400], [at('a.test', '/loop'), 502], ['ftp://a.test/', 400]]) {
            opened = [];
            expect([url, (await get(url)).status]).toEqual([url, status]);
            expect(urls().every(address => address.startsWith(at('a.test')))).toBe(true);
        }
    });
    test.each(['text/html', 'application/json', 'text/plain'])('%s without end: a short answer, not the whole of it', async type => {
        pages['/large-' + type] = large(150 * 1024 * 1024, { 'content-type': type });
        const res = await get(at('a.test', '/large-' + type));
        expect([res.status, res.body.content.length, res.body.truncated]).toEqual([200, 5000, true]);
        expect(sentBytes).toBeLessThan(20 * 1024 * 1024);
    });
});

test('typed-in addresses are opened with these two, not with fetch', () => {
    const read = file => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
    expect(read('lib/public-fetch.js')).not.toMatch(/\bfetch\(/);
    for (const file of ['bot-tools.js', 'index.js']) expect(read(file)).not.toMatch(/redirect: *'follow'/);
    for (const file of ['channel-api.js', 'index.js', 'passive-health.js']) expect(read(file)).not.toMatch(/\bfetch\((?:url|location|restartUrl|selfRepairUrl|account\.callback_url)\b/);
});
