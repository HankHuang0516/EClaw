'use strict';
// Who counts as one visitor, and that every limit that goes by address asks the same function.
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { rateLimit } = require('express-rate-limit');
const { RANGES, RANGES_AS_OF, visitorOf, visitorCounts, visitorTimes } = require('../../lib/visitor-address');

const EDGE = '198.51.100.9', CDN = '172.68.10.20', CDN6 = '2606:4700:10::1';
const who = (called, headers = {}, ip = EDGE) => visitorOf({ ip, headers: { host: 'eclawbot.com', ...(called ? { 'x-forwarded-for': `${called}, ${EDGE}` } : {}), ...headers } });

test('through Cloudflare, over IPv4 or IPv6, it is the visitor Cloudflare names', () => {
    for (const cdn of [CDN, CDN6, '104.16.0.1', '::ffff:172.68.10.20']) expect(who(cdn, { 'cf-connecting-ip': '203.0.113.7' })).toBe('203.0.113.7');
    // Another of its addresses the next time: still the same visitor.
    expect(who('162.158.1.1', { host: 'www.eclawbot.com', 'cf-connecting-ip': '203.0.113.7' })).toBe(who(CDN, { 'cf-connecting-ip': '203.0.113.7' }));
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
test('a program at Cloudflare, or another name than the site’s own, names nobody', () => {
    const named = { 'cf-connecting-ip': '203.0.113.7' };
    for (const cdn of [CDN, CDN6]) {
        const itself = who(cdn);
        expect(who(cdn, { ...named, 'cf-worker': 'example.org' })).toBe(itself);
        for (const host of ['backend.example.net', 'eclawbot.com.example.net', 'x.eclawbot.com', '', undefined]) expect(who(cdn, { ...named, host })).toBe(itself);
        // Only the host itself counts, not what is said about it.
        expect(who(cdn, { ...named, host: 'backend.example.net', 'x-forwarded-host': 'eclawbot.com', forwarded: 'host=eclawbot.com' })).toBe(itself);
        expect(who(cdn, { ...named, host: 'EclawBot.com' })).toBe('203.0.113.7');
    }
});
test('one IPv6 /56 is one visitor, the next one is another; IPv4 written as IPv6 is IPv4', () => {
    const named = address => who(CDN6, { 'cf-connecting-ip': address });
    expect(named('2001:db8:1:2::1')).toBe(named('2001:db8:1:ff:ffff:ffff:ffff:ffff'));
    expect(named('2001:db8:1:2::1')).not.toBe(named('2001:db8:1:100::1'));
    expect(named('::ffff:cb00:7107')).toBe('203.0.113.7');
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
    const call = (named, cdn = CDN) => request(app).get('/').set({ host: 'eclawbot.com', 'x-forwarded-for': `${cdn}, ${EDGE}`, 'cf-connecting-ip': named });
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

test('a table of counts lets go of the ones that are over, and of no others', () => {
    jest.useFakeTimers();
    try {
        const counts = visitorCounts((entry, at) => entry.until <= at), times = visitorTimes(90_000);
        const at = Date.now();
        counts.set('over', { until: at + 1000 }).set('on', { until: at + 600_000 });
        times.set('over', [at - 200_000, at - 31_000]).set('empty', []).set('on', [at - 200_000, at]);
        jest.advanceTimersByTime(61_000);
        expect([[...counts.keys()], [...times.keys()]]).toEqual([['on'], ['on']]);
    } finally { jest.useRealTimers(); }
});

// Only a reminder: an old list does no harm. Visitors through a new Cloudflare address share a count, as they all used to.
test('the list of Cloudflare’s addresses', () => {
    expect(RANGES).toHaveLength(22);
    const days = Math.floor((Date.now() - Date.parse(RANGES_AS_OF)) / 86_400_000);
    if (days > 180) process.stdout.write(`::warning::backend/lib/visitor-address.js: RANGES are ${days} days old; run node backend/scripts/check-cloudflare-ranges.js\n`);
});
