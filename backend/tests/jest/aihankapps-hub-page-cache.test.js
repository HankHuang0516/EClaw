/**
 * AiHankApps 管理中樞 (/AiHankApps/hub/): the page's scripts, styles and icon are kept by the browser and checked on
 * every use (content ETag, 304 when unchanged), and are compressed, instead of being sent whole and uncompressed on
 * every visit. Who gets in is decided first and is not changed: a visitor without a session gets 401 and a
 * non-administrator 403, with or without a validator. index.html and everything else stay `no-store`.
 * Everything here is synthetic.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const express = require('express');
const compression = require('compression');
const request = require('./helpers/local-supertest');
const hub = require('../../aihankapps-hub');

const hubDir = path.resolve(__dirname, '../../aihankapps-hub');
const NO_STORE = 'private, no-store, no-transform, max-age=0';
const KEEP_AND_ASK = 'private, no-cache';
const ASSETS = Object.keys(hub.PAGE_FILES).filter(name => name !== 'index.html');
const fingerprint = body => 'W/"' + crypto.createHash('sha256').update(body).digest('hex').slice(0, 32) + '"';

// Same wiring as aihankapps-hub.test.js, plus compression() in front as in index.js.
function mount(options = {}) {
    const app = express();
    const authMiddleware = (req, res, next) => {
        const who = req.get('x-test-user');
        if (!['admin', 'member'].includes(who)) return res.status(401).json({ success: false, error: 'Not authenticated', reason: 'no_token' });
        req.user = { userId: who };
        next();
    };
    // Like the real one, this answers later (it asks the database).
    const adminMiddleware = (req, res, next) => setImmediate(() => (
        req.user.userId === 'admin' ? next() : res.status(403).json({ success: false, error: 'Admin access required' })));
    const pool = { query: async () => ({ rows: [] }), connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) };
    const routers = hub.createRouters({ authMiddleware, adminMiddleware, getPool: () => pool, getAuthPool: () => pool, isReady: () => true,
        getDeviceStats: () => ({ devices: 0, entities: 0, boundEntities: 0 }), wait: async () => {},
        ...(options.pageDir ? { pageDir: options.pageDir } : {}) });
    app.use(compression());
    app.use('/AiHankApps/hub', hub.privateHeaders, (req, res) => routers.page(req, res, error => {
        if (!res.headersSent) res.status(error ? 503 : 404).json({ success: false, error: 'Admin hub unavailable' });
    }));
    return app;
}
const as = (req, who) => req.set('x-test-user', who);
const gzip = req => req.set('Accept-Encoding', 'gzip');
// The hub as one client sees it: `get(name)` and `head(name)` are requests that have not been sent yet.
async function visit(app) {
    const client = await request(app);
    return { get: name => client.get('/AiHankApps/hub/' + name), head: name => client.head('/AiHankApps/hub/' + name) };
}
// How many bytes of body arrived (a 304 has no content type, so the client hands back an empty buffer or nothing).
const received = res => (typeof res.text === 'string' ? Buffer.byteLength(res.text) : Buffer.isBuffer(res.body) ? res.body.length : 0);

describe('admin hub page files: kept by the browser, checked every time, compressed', () => {
    const temporary = [];
    afterEach(() => { for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

    test('an administrator gets a script compressed, with a content fingerprint, to keep and ask about again', async () => {
        const app = mount(), site = await visit(app);
        const res = await gzip(as(site.get('hub-app.js'), 'admin'));
        const source = fs.readFileSync(path.join(hubDir, 'hub-app.js'));
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toBe('text/javascript; charset=utf-8');
        expect(res.headers['content-encoding']).toBe('gzip');
        expect(res.headers['cache-control']).toBe(KEEP_AND_ASK);
        expect(res.headers.etag).toBe(fingerprint(source));
        expect(res.headers.etag).toMatch(/^W\/"[0-9a-f]{32}"$/);
        expect(res.headers.pragma).toBeUndefined();
        expect(res.headers.expires).toBeUndefined();
        expect(res.headers.vary).toBe('Accept-Encoding');         // not Cookie: a new session cookie must not discard the copy
        expect(res.text).toBe(source.toString('utf8'));
        // Never a long lifetime: releases are frequent, and an old script stuck in a phone is worse than a slow one.
        expect(res.headers['cache-control']).not.toMatch(/max-age=[1-9]|immutable|public/);
        // The rest of the private headers stay.
        expect(res.headers['cdn-cache-control']).toBe('no-store');
        expect(res.headers['cloudflare-cdn-cache-control']).toBe('no-store');
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
        expect(res.headers['cross-origin-resource-policy']).toBe('same-origin');
        expect(res.headers['content-security-policy']).toBe(hub.CONTENT_SECURITY_POLICY);
    });

    test('asking again with the fingerprint gets 304 and no body; a different or missing one gets the file', async () => {
        const app = mount(), site = await visit(app);
        const first = await gzip(as(site.get('hub-app.js'), 'admin'));
        const again = await gzip(as(site.get('hub-app.js'), 'admin')).set('If-None-Match', first.headers.etag);
        expect(again.status).toBe(304);
        expect(received(again)).toBe(0);
        expect(again.headers['content-length']).toBeUndefined();
        expect(again.headers['content-encoding']).toBeUndefined();
        expect(again.headers.etag).toBe(first.headers.etag);
        expect(again.headers['cache-control']).toBe(KEEP_AND_ASK);
        expect(again.headers.vary).toBe('Accept-Encoding');
        // The strong form of the same value (some proxies rewrite W/"…" and "…") is the same file.
        const strong = await as(site.get('hub-app.js'), 'admin').set('If-None-Match', first.headers.etag.replace(/^W\//, ''));
        expect(strong.status).toBe(304);
        const other = await as(site.get('hub-app.js'), 'admin').set('If-None-Match', 'W/"00000000000000000000000000000000"');
        expect([other.status, other.text.length > 0, other.headers.etag]).toEqual([200, true, first.headers.etag]);
        // A forced reload (the browser sends Cache-Control: no-cache) always gets the whole file.
        const forced = await as(site.get('hub-app.js'), 'admin').set('If-None-Match', first.headers.etag).set('Cache-Control', 'no-cache');
        expect(forced.status).toBe(200);
        const head = await as(site.head('hub-app.js'), 'admin');
        expect([head.status, head.headers.etag, head.headers['cache-control'], head.text]).toEqual([200, first.headers.etag, KEEP_AND_ASK, undefined]);
        const headAgain = await as(site.head('hub-app.js'), 'admin').set('If-None-Match', first.headers.etag);
        expect(headAgain.status).toBe(304);
    });

    test('sign-in is still checked first: a fingerprint opens nothing for a visitor or a non-administrator', async () => {
        const app = mount(), site = await visit(app);
        for (const name of ['hub-app.js', 'hub.css', 'eclaw-icon.png']) {
            const known = fingerprint(fs.readFileSync(path.join(hubDir, name)));
            await as(site.get(name), 'admin');           // the server has read the file and knows its fingerprint
            const anonymous = await site.get(name).set('If-None-Match', known);
            expect([name, anonymous.status, anonymous.body]).toEqual([name, 401, { success: false, error: 'Not authenticated' }]);
            expect(anonymous.headers['cache-control']).toBe(NO_STORE);
            expect(anonymous.headers.etag).not.toBe(known);     // (Express tags the small JSON refusal itself; never the file)
            const member = await as(site.get(name), 'member').set('If-None-Match', known);
            expect([name, member.status, member.body]).toEqual([name, 403, { success: false, error: 'Admin access required' }]);
            expect(member.headers['cache-control']).toBe(NO_STORE);
            expect(member.headers.etag).not.toBe(known);
        }
        // A wildcard validator is no way in either.
        expect((await site.get('hub-app.js').set('If-None-Match', '*')).status).toBe(401);
        expect((await as(site.get('hub-app.js'), 'member').set('If-None-Match', '*')).status).toBe(403);
        // Names that are not page files stay 404 and no-store, with or without a validator.
        const missing = await as(site.get('secret.js'), 'admin').set('If-None-Match', fingerprint(fs.readFileSync(path.join(hubDir, 'hub-app.js'))));
        expect([missing.status, missing.headers['cache-control'], missing.headers.pragma]).toEqual([404, NO_STORE, 'no-cache']);
    });

    test('the fingerprint follows the content, not the file time (every release rewrites the times)', async () => {
        const pageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-page-cache-'));
        temporary.push(pageDir);
        const target = path.join(pageDir, 'hub-app.js');
        const v1 = '// v1\n' + 'window.hubTest = 1;\n'.repeat(80), v2 = '// v2\n' + 'window.hubTest = 2;\n'.repeat(80);
        const stamp = seconds => fs.utimesSync(target, new Date(Date.UTC(2026, 11, 25, 0, 0, seconds)), new Date(Date.UTC(2026, 11, 25, 0, 0, seconds)));
        fs.writeFileSync(target, v1); stamp(0);
        const app = mount({ pageDir }), site = await visit(app);
        const first = await as(site.get('hub-app.js'), 'admin');
        expect([first.status, first.text, first.headers.etag]).toEqual([200, v1, fingerprint(Buffer.from(v1))]);

        fs.writeFileSync(target, v1); stamp(30);                  // same content, newer time: still the same file
        const touched = await as(site.get('hub-app.js'), 'admin').set('If-None-Match', first.headers.etag);
        expect([touched.status, touched.headers.etag]).toEqual([304, first.headers.etag]);
        expect((await as(site.get('hub-app.js'), 'admin')).headers.etag).toBe(first.headers.etag);

        fs.writeFileSync(target, v2); stamp(60);                  // new content: the old fingerprint no longer matches
        const changed = await as(site.get('hub-app.js'), 'admin').set('If-None-Match', first.headers.etag);
        expect([changed.status, changed.text, changed.headers.etag]).toEqual([200, v2, fingerprint(Buffer.from(v2))]);
        expect(changed.headers.etag).not.toBe(first.headers.etag);
        expect((await as(site.get('hub-app.js'), 'admin').set('If-None-Match', changed.headers.etag)).status).toBe(304);
    });

    test('index.html, the login page and refusals are unchanged: no-store, never compressed, the page always sent whole', async () => {
        const app = mount(), site = await visit(app);
        // Sent with the page version written in, so its length is that of what is sent, not of the file.
        const html = (await as(site.get(''), 'admin')).text;
        expect(html).toMatch(/<meta name="hub-page-version" content="hub-[0-9a-f]{16}">/);
        for (const url of ['', 'index.html']) {
            const page = await gzip(as(site.get(url), 'admin')).set('accept', 'text/html,application/xhtml+xml');
            expect([url, page.status, page.text]).toEqual([url, 200, html]);
            expect(page.headers['cache-control']).toBe(NO_STORE);
            expect(page.headers.vary).toMatch(/Cookie/);
            expect(page.headers.pragma).toBe('no-cache');
            expect(page.headers.expires).toBe('0');
            expect(page.headers['content-encoding']).toBeUndefined();
            expect(page.headers.etag).toBeUndefined();
            expect(Number(page.headers['content-length'])).toBe(Buffer.byteLength(html));
            // A validator changes nothing for the page itself: it is always sent whole.
            const source = fs.readFileSync(path.join(hubDir, 'index.html'));
            const again = await gzip(as(site.get(url), 'admin')).set('If-None-Match', fingerprint(source) + ', ' + fingerprint(Buffer.from(html)));
            expect([url, again.status, again.text]).toEqual([url, 200, html]);
            expect(again.headers.etag).toBeUndefined();
        }
        const login = await gzip(site.get('login'));
        expect([login.status, login.headers['cache-control'], login.headers.pragma, login.headers['content-encoding']]).toEqual([200, NO_STORE, 'no-cache', undefined]);
        expect(login.headers.vary).toMatch(/Cookie/);
        const toLogin = await site.get('').set('accept', 'text/html');
        expect([toLogin.status, toLogin.headers.location, toLogin.headers['cache-control']]).toEqual([302, '/AiHankApps/hub/login', NO_STORE]);
        const forbidden = await as(site.get(''), 'member').set('accept', 'text/html');
        expect([forbidden.status, forbidden.headers['cache-control'], forbidden.headers.pragma]).toEqual([403, NO_STORE, 'no-cache']);
        // The shared header function itself is as it was (other routes use it).
        const plain = express();
        plain.get('/x', hub.privateHeaders, (_req, res) => res.json({ ok: true }));
        const shared = await (await request(plain)).get('/x');
        expect([shared.headers['cache-control'], shared.headers.pragma, shared.headers.expires, shared.headers.vary])
            .toEqual([NO_STORE, 'no-cache', '0', 'Cookie, Authorization, Origin']);
    });

    test('every page file but index.html: whole the first time, 304 the second; text files travel compressed', async () => {
        const app = mount(), site = await visit(app);
        expect(ASSETS.length).toBeGreaterThan(30);
        let plain = 0, firstVisit = 0, secondVisit = 0;
        for (const name of ASSETS) {
            const source = fs.readFileSync(path.join(hubDir, name));
            const first = await gzip(as(site.get(name), 'admin')).buffer(true).parse((res, done) => {
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => done(null, Buffer.concat(chunks)));
            });
            expect([name, first.status, first.headers['content-type'], first.headers.etag, first.headers['cache-control']])
                .toEqual([name, 200, hub.PAGE_FILES[name], fingerprint(source), KEEP_AND_ASK]);
            expect([name, first.body.equals(source)]).toEqual([name, true]);
            // compression() leaves images and anything under 1 KB as they are.
            const compressed = !name.endsWith('.png') && source.length >= 1024;
            expect([name, first.headers['content-encoding']]).toEqual([name, compressed ? 'gzip' : undefined]);
            const again = await gzip(as(site.get(name), 'admin')).set('If-None-Match', first.headers.etag);
            expect([name, again.status, received(again)]).toEqual([name, 304, 0]);
            plain += source.length;
            firstVisit += compressed ? zlib.gzipSync(source).length : source.length;
            secondVisit += received(again);
        }
        // Text is the bulk of the page: compressed it is well under half of what was sent before, and nothing after that.
        const text = ASSETS.filter(name => !name.endsWith('.png')).reduce((sum, name) => sum + fs.statSync(path.join(hubDir, name)).size, 0);
        const icon = plain - text;
        expect(firstVisit - icon).toBeLessThan(text / 2);
        expect(secondVisit).toBe(0);
    });
});
