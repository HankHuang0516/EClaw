'use strict';
// lib/public-fetch.js and the three routes that open an address somebody typed in.
jest.mock('dns', () => ({ ...jest.requireActual('dns'), lookup: jest.fn() }));
const dns = require('dns');
const { publicFetch, isPublicAddress, MAX_REDIRECTS } = require('../../lib/public-fetch');

const NAMES = { 'a.test': ['93.184.216.34'], 'b.test': ['93.184.216.35', '2606:2800:220:1::1'], 'inside.test': ['10.0.0.5'], 'mixed.test': ['93.184.216.34', 'fd12::5'] };
const realFetch = global.fetch;
let pages, opened;
const page = (text, type = 'text/html') => new Response(text, { headers: { 'content-type': type } });
const to = (location, status = 302) => new Response('moved', { status, headers: { location } });
beforeEach(() => {
    opened = [];
    pages = { 'https://a.test/': () => page('<title>T</title><body>hello</body>') };
    dns.lookup.mockImplementation((host, options, done) => {
        const callback = typeof options === 'function' ? options : done;
        if (!NAMES[host]) return callback(Object.assign(new Error('no'), { code: 'ENOTFOUND' }));
        const all = NAMES[host].map(address => ({ address, family: address.includes(':') ? 6 : 4 }));
        return options && options.all ? callback(null, all) : callback(null, all[0].address, all[0].family);
    });
    // Behaves like the real one: 'follow' goes on by itself, 'manual' hands the redirect back.
    global.fetch = jest.fn(async (url, options = {}) => {
        for (let next = new URL(url).href; ; ) {
            if (opened.push(next) > 20) throw new TypeError('redirect count exceeded');
            const response = (pages[next] || (() => page('inside')))();
            const location = response.headers.get('location');
            if (!location || options.redirect === 'manual') return response;
            next = new URL(location, next).href;
        }
    });
});
afterAll(() => { global.fetch = realFetch; });

test.each(['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '127.9.9.9', '169.254.1.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'febf::1', 'ff02::1', '', 'x'])('not public: %s', address => { expect(isPublicAddress(address)).toBe(false); });
test.each(['8.8.8.8', '172.15.0.1', '172.32.0.1', '100.63.0.1', '192.169.0.1', '2606:4700::1111', '::ffff:8.8.8.8'])('public: %s', address => { expect(isPublicAddress(address)).toBe(true); });

describe('publicFetch', () => {
    test('follows redirects between public addresses, relative ones too', async () => {
        pages['https://a.test/'] = () => to('/next', 301);
        pages['https://a.test/next'] = () => to('http://b.test/end', 307);
        pages['http://b.test/end'] = () => page('done');
        expect(await (await publicFetch('https://a.test', { headers: { Accept: 'text/html' } })).text()).toBe('done');
        expect(opened).toEqual(['https://a.test/', 'https://a.test/next', 'http://b.test/end']);
        for (const [, options] of global.fetch.mock.calls) expect(options).toEqual({ headers: { Accept: 'text/html' }, redirect: 'manual' });
    });
    test.each(['http://inside.test/', 'http://mixed.test/', 'http://localhost/', 'http://LOCALHOST./', 'http://x.localhost/', 'http://db.internal/', 'http://127.1/', 'http://2130706433/', 'http://0x7f.0.0.1/',
        'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[fd12::1]:3000/'])('%s is not opened, first or as a redirect', async url => {
        await expect(publicFetch(url)).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' });
        expect(opened).toEqual([]);
        pages['https://a.test/'] = () => to(url);
        await expect(publicFetch('https://a.test/')).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' });
        expect(opened).toEqual(['https://a.test/']);
    });
    test('other schemes and unknown names are not opened', async () => {
        pages['https://a.test/'] = () => to('file:///x');
        await expect(publicFetch('https://a.test/')).rejects.toMatchObject({ code: 'UNSUPPORTED_URL' });
        await expect(publicFetch('https://unknown.test/')).rejects.toMatchObject({ code: 'UNKNOWN_HOST' });
    });
    test('stops after the last allowed redirect', async () => {
        const chain = n => { for (let i = 0; i < n; i++) pages[`https://a.test/${i}`] = () => to(`/${i + 1}`); pages[`https://a.test/${n}`] = () => page('end'); };
        chain(MAX_REDIRECTS);
        expect(await (await publicFetch('https://a.test/0')).text()).toBe('end');
        chain(MAX_REDIRECTS + 1);
        await expect(publicFetch('https://a.test/0')).rejects.toMatchObject({ code: 'TOO_MANY_REDIRECTS' });
    });
    test('a redirect status without an address is handed back', async () => {
        pages['https://a.test/'] = () => new Response(null, { status: 304 });
        expect((await publicFetch('https://a.test/')).status).toBe(304);
    });
});

describe('GET /web-fetch', () => {
    const express = require('express');
    const request = require('supertest');
    const botTools = require('../../bot-tools');
    if (botTools.setCallerCheck) botTools.setCallerCheck(() => 0);
    const app = express().use(botTools.router);
    let device = 0;
    const get = url => request(app).get('/web-fetch').query({ url, deviceId: 'device-' + ++device, botSecret: 'synthetic' });
    test('a page behind a redirect is read', async () => {
        pages['https://a.test/moved'] = () => to('/');
        const res = await get('https://a.test/moved');
        expect([res.status, res.body.title, res.body.content]).toEqual([200, 'T', 'hello']);
    });
    test('each hop gets the same check as the first address', async () => {
        pages['https://a.test/in'] = () => to('http://inside.test/');
        pages['https://a.test/loop'] = () => to('/loop');
        pages['https://a.test/lost'] = () => to('https://unknown.test/');
        for (const [url, status] of [['http://inside.test/', 403], ['https://a.test/in', 403], ['https://unknown.test/', 400], ['https://a.test/lost', 400], ['https://a.test/loop', 502], ['ftp://a.test/', 400]]) {
            opened = [];
            expect([url, (await get(url)).status]).toEqual([url, status]);
            expect(opened.every(address => address.startsWith('https://a.test/'))).toBe(true);
        }
    });
});

test('both files open a typed-in address with publicFetch', () => {
    const fs = require('fs'), path = require('path');
    for (const file of ['bot-tools.js', 'index.js']) expect(fs.readFileSync(path.join(__dirname, '../..', file), 'utf8')).not.toMatch(/redirect: *'follow'/);
});
