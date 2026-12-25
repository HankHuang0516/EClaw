'use strict';
// Who counts as one visitor, and that every limit that goes by address asks the same function.
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { rateLimit } = require('express-rate-limit');
const { RANGES, RANGES_AS_OF, visitorOf } = require('../../lib/visitor-address');

const EDGE = '198.51.100.9', CDN = '172.68.10.20', CDN6 = '2606:4700:10::1';
const who = (called, headers = {}, ip = EDGE) => visitorOf({ ip, headers: { ...(called ? { 'x-forwarded-for': `${called}, ${EDGE}` } : {}), ...headers } });

test('through Cloudflare, over IPv4 or IPv6, it is the visitor Cloudflare names', () => {
    for (const cdn of [CDN, CDN6, '104.16.0.1', '::ffff:172.68.10.20']) expect(who(cdn, { 'cf-connecting-ip': '203.0.113.7' })).toBe('203.0.113.7');
    // Another of its addresses the next time: still the same visitor.
    expect(who('162.158.1.1', { 'cf-connecting-ip': '203.0.113.7' })).toBe(who(CDN, { 'cf-connecting-ip': '203.0.113.7' }));
});
test('anybody else who sends that header is counted by the address they call from', () => {
    const made = { 'cf-connecting-ip': '203.0.113.99', 'x-real-ip': '203.0.113.99', 'true-client-ip': '203.0.113.99', forwarded: 'for=203.0.113.99' };
    expect(who('203.0.113.7', made)).toBe('203.0.113.7');
    expect(who('2001:db8:1:2::9', made)).toBe(who('2001:db8:1:2::9'));
    // Just outside the published ranges.
    for (const near of ['172.63.255.255', '172.72.0.0', '104.15.255.255', '2606:4701::1']) expect(who(near, made)).toBe(who(near));
    // A Cloudflare address written further left is not who called.
    expect(visitorOf({ ip: EDGE, headers: { ...made, 'x-forwarded-for': `${CDN}, 203.0.113.7, ${EDGE}` } })).toBe('203.0.113.7');
    // Nothing was handed on at all.
    expect(who(null, made)).toBe(EDGE);
    expect(visitorOf({ ip: CDN, headers: { ...made, 'x-forwarded-for': CDN } })).toBe(CDN);
});
test('one IPv6 /64 is one visitor, the next one is another', () => {
    const named = address => who(CDN6, { 'cf-connecting-ip': address });
    expect(named('2001:db8:1:2::1')).toBe(named('2001:db8:1:2:ffff:ffff:ffff:ffff'));
    expect(named('2001:db8:1:2::1')).not.toBe(named('2001:db8:1:3::1'));
});
test('without a usable name it is the one who called, and there is always an answer', () => {
    for (const value of ['', 'unknown', '203.0.113.7, 203.0.113.8', "1' OR 1"]) expect(who(CDN, { 'cf-connecting-ip': value })).toBe(CDN);
    expect(visitorOf({ headers: {} })).toBe('unknown');
    expect(visitorOf({ headers: {}, socket: { remoteAddress: '::ffff:127.0.0.1' } })).toBe('127.0.0.1');
});
test('in a real limit: two visitors behind one Cloudflare address do not use up each other’s', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(rateLimit({ windowMs: 60_000, limit: 2, keyGenerator: visitorOf, legacyHeaders: false }), (req, res) => res.json({ ok: true }));
    const call = (named, cdn = CDN) => request(app).get('/').set({ 'x-forwarded-for': `${cdn}, ${EDGE}`, 'cf-connecting-ip': named });
    const seen = [];
    for (const step of [['203.0.113.7'], ['203.0.113.7', CDN6], ['203.0.113.7'], ['203.0.113.8']]) seen.push((await call(...step)).status);
    expect(seen).toEqual([200, 200, 429, 200]);
});

test('every limit that goes by address uses it', () => {
    const root = path.join(__dirname, '../..');
    const files = ['', 'lib'].flatMap(dir => fs.readdirSync(path.join(root, dir)).filter(name => name.endsWith('.js')).map(name => path.join(dir, name)));
    const left = [];
    let limits = 0;
    for (const file of files) {
        const source = fs.readFileSync(path.join(root, file), 'utf8');
        for (const match of source.matchAll(/\brateLimit\(\{/g)) {
            limits++;
            if (!/keyGenerator/.test(source.slice(match.index, match.index + 600))) left.push(file);
        }
        // A count kept by hand under the address the server sees, which many visitors share.
        for (const match of source.matchAll(/(?<!\.)\b(?:ip|key)\s*=(?!=)[^;\n]*req\.ip\b|[Ll]imit\w*\(req\.ip\)/g)) left.push(`${file}: ${match[0]}`);
    }
    expect(limits).toBeGreaterThan(10);
    expect(left).toEqual([]);
});

// A reminder. An old list does no harm: visitors through a new Cloudflare address share a count, as they all used to.
test('the list of Cloudflare’s addresses was compared with the published one within a year', () => {
    expect(RANGES).toHaveLength(22);
    const days = (Date.now() - Date.parse(RANGES_AS_OF)) / 86_400_000;
    const how = `backend/lib/visitor-address.js: compare RANGES with https://www.cloudflare.com/ips/ and set RANGES_AS_OF to today`;
    if (days > 180) process.stdout.write(`::warning::${how} (${Math.floor(days)} days old)\n`);
    if (days > 365) throw new Error(how);
});
