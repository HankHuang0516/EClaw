/**
 * Every public page must load our shared scripts and styles by an address that changes with the
 * file. Cloudflare and browsers keep them for hours, so without it a returning visitor gets the
 * new page with old scripts (2026-12-24: English home page, "arena_comments_empty" on /arena).
 */
'use strict';

require('./helpers/mock-setup');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { createAssetVersions } = require('../../asset-version');

const PUB = path.join(__dirname, '../../public');
const FOLDERS = { '/shared/': path.join(PUB, 'shared'), '/portal/': path.join(PUB, 'portal'), '/js/': path.join(PUB, 'js') };
let app;
beforeAll(() => { app = require('../../index'); });

const htmlFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return htmlFiles(p);
    return e.name.endsWith('.html') ? [p] : [];
});

/** Local .js/.css a page loads from our folders: [{ address, file, v }] */
function assets(html, pagePath) {
    return [...html.matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)=["']([^"']+)["'][^>]*>/gi)].flatMap(([, address]) => {
        const u = new URL(address, 'http://page.invalid' + pagePath);
        const folder = Object.keys(FOLDERS).find(f => u.pathname.startsWith(f));
        if (u.host !== 'page.invalid' || !folder || !/\.(js|css)$/.test(u.pathname)) return [];
        return [{ address, path: u.pathname, file: path.join(FOLDERS[folder], u.pathname.slice(folder.length)), v: u.searchParams.get('v') }];
    });
}
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12);

const FILES = [
    ...htmlFiles(path.join(PUB, 'portal')).map(f => '/portal' + f.slice(path.join(PUB, 'portal').length)),
    ...htmlFiles(path.join(PUB, 'AiHankApps'))
        .filter(f => /["'](\/shared\/|\/portal\/)/.test(fs.readFileSync(f, 'utf8')))
        .map(f => '/AiHankApps' + f.slice(path.join(PUB, 'AiHankApps').length)),
];
const ROUTES = ['/', '/landing', '/landing.html', '/enterprise', '/enterprise.html', '/promo', '/promo.html', '/promo-meta.html',
    '/arena', '/arena/', '/arena/index.html', '/arena/exam/exam_0123456789abcdef01234567', '/c/abc123', '/portal/', '/portal/admin/',
    '/portal/bot/2/about', '/portal/stories/', '/portal/stories/some-story', '/mission/landing.html', '/mission/portal/info.html'];

test('no public page loads a shared file without its current version', async () => {
    const bad = [];
    let pagesWithAssets = 0;
    for (const url of [...ROUTES, ...FILES]) {
        const res = await request(app).get(url);
        if ([301, 302, 308].includes(res.status)) continue;
        if (res.status !== 200) { bad.push(`${url} → HTTP ${res.status}`); continue; }
        const list = assets(res.text, url);
        if (list.length) pagesWithAssets++;
        for (const a of list) {
            if (!fs.existsSync(a.file)) bad.push(`${url} → ${a.address} does not exist`);
            else if (a.v !== hash(a.file)) bad.push(`${url} → ${a.address}`);
        }
        if (list.length && !/no-cache|no-store/.test(res.headers['cache-control'] || '')) bad.push(`${url} → page itself is cached: ${res.headers['cache-control']}`);
    }
    expect(bad).toEqual([]);
    expect(pagesWithAssets).toBeGreaterThan(50); // the pages were really read
}, 60000);

test('a page with shared scripts is never sent as a plain file', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
    const plain = [...src.matchAll(/sendFile\(path\.join\(__dirname, '(public\/[^']+\.html)'\)/g)].map(m => m[1])
        .filter(f => assets(fs.readFileSync(path.join(__dirname, '../..', f), 'utf8'), '/').length);
    expect(plain).toEqual([]);
});

describe('what the file addresses answer', () => {
    const FILE = '/shared/telemetry.js';
    test('current version: may be kept for good', async () => {
        const res = await request(app).get(`${FILE}?v=${hash(path.join(PUB, FILE))}`);
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    });
    test('another version (an old server during a deploy): must not be stored', async () => {
        const res = await request(app).get(`${FILE}?v=000000000000`);
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
    });
    test('no version (a page still open from before): short cache as before', async () => {
        const res = await request(app).get(FILE);
        expect(res.headers['cache-control']).toBe('public, max-age=3600, must-revalidate');
    });
});

describe('createAssetVersions', () => {
    let dir, v;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assetv-'));
        fs.mkdirSync(path.join(dir, 'shared'));
        fs.writeFileSync(path.join(dir, 'shared/a.js'), 'one');
        fs.writeFileSync(path.join(dir, 'secret.js'), 'x');
        v = createAssetVersions([['/shared/', path.join(dir, 'shared')]]);
    });

    test('the address changes exactly when the content changes', () => {
        const first = v.url('/shared/a.js');
        expect(first).toMatch(/^\/shared\/a\.js\?v=[0-9a-f]{12}$/);
        expect(v.url('/shared/a.js')).toBe(first);
        fs.writeFileSync(path.join(dir, 'shared/a.js'), 'two!');
        expect(v.url('/shared/a.js')).not.toBe(first);
        fs.writeFileSync(path.join(dir, 'shared/a.js'), 'one');
        expect(v.url('/shared/a.js')).toBe(first);
    });

    test('relative addresses, hand-typed versions and other queries', () => {
        const ver = v.url('/shared/a.js').split('v=')[1];
        expect(v.url('shared/a.js', '/enterprise')).toBe(`shared/a.js?v=${ver}`);
        expect(v.url('../shared/a.js', '/portal/x.html')).toBe(`../shared/a.js?v=${ver}`);
        expect(v.url('/shared/a.js?v=1.2.2')).toBe(`/shared/a.js?v=${ver}`);
        expect(v.url('/shared/a.js?a=1&v=9&b=2#x')).toBe(`/shared/a.js?a=1&b=2&v=${ver}#x`);
    });

    test.each(['https://cdn.example/shared/a.js', '//cdn.example/shared/a.js', '/shared/missing.js', '/other/a.js',
        '/shared/../secret.js', '/shared/%2e%2e/secret.js', '/shared/a.png', 'data:text/javascript,1'])('leaves %s alone', address => {
        expect(v.url(address)).toBe(address);
    });

    test('only touches script and link tags', () => {
        const html = '<a href="/shared/a.js">x</a><script defer src="/shared/a.js"></script><p>src="/shared/a.js"</p>';
        expect(v.stamp(html, '/')).toMatch(/^<a href="\/shared\/a\.js">x<\/a><script defer src="\/shared\/a\.js\?v=[0-9a-f]{12}"><\/script><p>src="\/shared\/a\.js"<\/p>$/);
    });
});
