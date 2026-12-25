/**
 * Link preview endpoint tests (Jest + Supertest)
 *
 * GET /api/link-preview — fetches OG metadata from a URL.
 * Pages come from a server on this machine; the names lead there.
 */

require('./helpers/mock-setup');
const request = require('supertest');

jest.mock('dns', () => ({
    ...jest.requireActual('dns'),
    lookup: jest.fn((hostname, opts, cb) => (typeof opts === 'function' ? opts : cb)(null, '127.0.0.1', 4)),
}));
jest.mock('../../lib/public-fetch', () => {
    const real = jest.requireActual('../../lib/public-fetch');
    return { ...real, ...real.create(address => address === '127.0.0.1') };
});

let app;
const get = (path) => request(app).get(path).set('Host', 'localhost');

let server, opened, answer;
const page = (body, type = 'text/html') => (req, res) => { res.writeHead(200, { 'content-type': type }); res.end(body); };
const at = (host, where = '/') => `http://${host}.example.com:${server.address().port}${where}`;
const preview = url => get('/api/link-preview?url=' + encodeURIComponent(url));
const demo = websiteUrl => request(app).post('/api/enterprise-demo/chat').set('Host', 'localhost').send({ message: 'hi', websiteUrl });
beforeAll(async () => {
    app = require('../../index');
    server = require('http').createServer((req, res) => { opened.push('http://' + req.headers.host + req.url); answer(req, res); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
});
afterAll(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    const { httpServer } = require('../../index');
    await new Promise(resolve => httpServer.close(resolve));
});

beforeEach(() => { opened = []; answer = page(''); });

describe('GET /api/link-preview', () => {
    // ── Validation ──────────────────────────────────────────

    test('400 when url parameter is missing', async () => {
        const res = await get('/api/link-preview');
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/url.*required/i);
    });

    test('400 for invalid URL format', async () => {
        const res = await get('/api/link-preview?url=not-a-url');
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/invalid url/i);
    });

    test('400 for non-http/https protocol', async () => {
        const res = await get('/api/link-preview?url=ftp://example.com');
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/http/i);
    });

    // ── Successful fetch with OG tags ───────────────────────

    test('200 returns OG metadata for valid HTML page', async () => {
        const html = '<html><head>'
            + '<meta property="og:title" content="Test Title">'
            + '<meta property="og:description" content="Test Description">'
            + '<meta property="og:image" content="https://example.com/img.png">'
            + '</head></html>';

        answer = page(html);
        const res = await preview(at('page', '/page'));
        expect(res.status).toBe(200);
        expect(res.body.title).toBe('Test Title');
        expect(res.body.description).toBe('Test Description');
        expect(res.body.image).toBe('https://example.com/img.png');
        expect(res.body.url).toBe(at('page', '/page'));
    });

    // ── Non-HTML content type ───────────────────────────────

    test('200 returns empty fields for non-HTML content', async () => {
        answer = page('{}', 'application/json');
        const res = await preview(at('data'));
        expect(res.status).toBe(200);
        expect(res.body.title).toBe('');
        expect(res.body.description).toBe('');
        expect(res.body.image).toBe('');
    });

    test('200 returns empty fields when the page refuses with a status of its own, or sends nothing', async () => {
        for (const status of [999, 204]) {
            answer = (req, res) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(status === 999 ? '<title>Go away</title>' : ''); };
            const url = at('refuses', '/' + status), res = await preview(url);
            expect([res.status, res.body]).toEqual([200, { url, title: '', description: '', image: '' }]);
        }
    });

    // ── Error handling ──────────────────────────────────────

    test('504 when the page has not arrived after 5 seconds, headers or not', async () => {
        answer = (req, res) => {
            res.writeHead(200, { 'content-type': 'text/html' });
            const timer = setInterval(() => res.write(' '), 50);
            res.on('close', () => clearInterval(timer));
        };
        const started = Date.now(), res = await preview(at('slow'));
        expect(res.status).toBe(504);
        expect(res.body.error).toMatch(/timeout/i);
        expect(Date.now() - started).toBeLessThan(9000);
    }, 15_000);

    test('500 on generic fetch failure', async () => {
        const res = await preview('http://down.example.com:1/');
        expect(res.status).toBe(500);
        expect(res.body.error).toMatch(/failed/i);
    });
});

describe('enterprise demo', () => {
    test('a page of 150 MB: the start is read, the rest is not', async () => {
        let sent = 0, done;
        const closed = new Promise(resolve => { done = resolve; });
        answer = (req, res) => {
            const block = Buffer.alloc(64 * 1024, 'a');
            res.writeHead(200, { 'content-type': 'text/html' });
            res.on('close', done);
            const more = () => { while (sent < 150 * 1024 * 1024) { sent += block.length; if (!res.write(block)) return res.once('drain', more); } res.end(); };
            more();
        };
        await demo(at('large'));
        await closed;
        expect(sent).toBeLessThan(20 * 1024 * 1024);
        expect(opened).toEqual([at('large')]);
    }, 15_000);
});

describe('an address that leads somewhere else', () => {
    const lead = location => { answer = (req, res) => { res.writeHead(302, { location }); res.end('moved'); }; };

    test('link preview: 400 for a page inside, and it is not opened', async () => {
        lead('http://10.0.0.1/');
        expect((await preview(at('moved-1'))).status).toBe(400);
        expect(opened).toEqual([at('moved-1')]);
    });

    test('enterprise demo: 400 for a page inside, and it is not opened', async () => {
        lead('http://[::1]/');
        const res = await demo(at('moved-2'));
        expect([res.status, res.body]).toEqual([400, { error: 'Internal URLs not allowed' }]);
        expect(opened).toEqual([at('moved-2')]);
    });
});
