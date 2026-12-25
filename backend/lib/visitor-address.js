'use strict';
// Whom a request is counted against when it does not prove who it is: the visitor's address.
const net = require('net');
const { ipKeyGenerator } = require('express-rate-limit');

// The addresses Cloudflare reaches a site from, as published at https://www.cloudflare.com/ips/ . Written down here, not
// fetched when the server starts; scripts/check-cloudflare-ranges.js compares them once a month. An address missing from
// this list is counted as before, by the one that called us.
const RANGES_AS_OF = '2026-12-25';
const RANGES = [
    '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
    '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
    '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
];
const cloudflare = new net.BlockList();
for (const range of RANGES) {
    const [address, bits] = range.split('/');
    cloudflare.addSubnet(address, Number(bits), net.isIPv6(address) ? 'ipv6' : 'ipv4');
}
// An IPv4 address written as IPv6 is that IPv4 address.
const plain = address => String(address || '').trim().replace(/^::ffff:(?=\d+\.)/i, '')
    .replace(/^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/i, (_, high, low) => [high, low].flatMap(part => { const n = parseInt(part, 16); return [n >> 8, n & 255]; }).join('.'));
const SITES = ['eclawbot.com', 'www.eclawbot.com'];
const isCloudflare = address => { const kind = net.isIP(address); return kind > 0 && cloudflare.check(address, kind === 6 ? 'ipv6' : 'ipv4'); };

/**
 * Railway hands on X-Forwarded-For as: who called, its own edge. It replaces whatever the client wrote there, and req.ip
 * is the last of the two, which many visitors share. For eclawbot.com the one who called is Cloudflare, whose address is
 * shared as well; it names the visitor in CF-Connecting-IP. That header is read only on a request for our own site that
 * comes from one of Cloudflare's addresses and not from a program running there.
 * An IPv6 visitor is a /56, the library's own default. For counting only: it is not for logs or tables.
 */
function visitorOf(req) {
    const steps = String(req.headers?.['x-forwarded-for'] || '').split(',').map(plain);
    let visitor = steps[steps.length - 2];
    if (!net.isIP(visitor || '')) visitor = plain(req.ip || req.socket?.remoteAddress);
    else if (isCloudflare(visitor) && !req.headers['cf-worker'] && SITES.includes(String(req.headers.host).toLowerCase())) {
        const named = plain(req.headers['cf-connecting-ip']);
        if (net.isIP(named)) visitor = named;
    }
    return net.isIP(visitor) ? ipKeyGenerator(visitor) : 'unknown';
}

/** A table of counts by visitor that drops, once a minute, the ones whose time is over. */
function visitorCounts(isOver, clock = Date.now) {
    const counts = new Map();
    const timer = setInterval(() => {
        const at = clock();
        for (const [key, value] of counts) if (isOver(value, at)) counts.delete(key);
    }, 60_000);
    timer.unref?.();
    return counts;
}
/** The same for counts that are a list of times. */
const visitorTimes = (windowMs, clock) => visitorCounts(times => !times.length || (clock || Date.now)() - times[times.length - 1] >= windowMs, clock);

module.exports = { RANGES, RANGES_AS_OF, visitorOf, visitorCounts, visitorTimes };
