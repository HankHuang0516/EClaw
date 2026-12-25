'use strict';
// fetch() for an address somebody typed in: every address on the way, redirects included, has to be on the public internet.
const dns = require('dns');
const net = require('net');

const MAX_REDIRECTS = 5;
const REDIRECT = new Set([301, 302, 303, 307, 308]);
const NOT_PUBLIC = new net.BlockList(); // an IPv4 rule also covers the same address written as ::ffff:a.b.c.d
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) NOT_PUBLIC.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) {
    NOT_PUBLIC.addSubnet(address, bits, 'ipv6');
}

const problem = (code, message) => Object.assign(new Error(message), { code });
const isPublicAddress = address => net.isIP(address) !== 0 && !NOT_PUBLIC.check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4');

/** Throws PRIVATE_ADDRESS or UNKNOWN_HOST. A name counts as public only if everything it resolves to is. */
async function assertPublicHost(hostname) {
    const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    let addresses = [host];
    if (!net.isIP(host)) {
        if (/(?:^|\.)(?:localhost|local|internal)$/.test(host)) throw problem('PRIVATE_ADDRESS', 'Internal URLs not allowed');
        addresses = await new Promise((resolve, reject) => dns.lookup(host, { all: true }, (error, found) => (error
            ? reject(problem('UNKNOWN_HOST', 'Could not resolve hostname')) : resolve([].concat(found).map(a => a.address || a)))));
    }
    if (!addresses.length || !addresses.every(isPublicAddress)) throw problem('PRIVATE_ADDRESS', 'Internal URLs not allowed');
}

/** Like fetch(url, options), following at most MAX_REDIRECTS redirects. Send no credentials: they would go to every hop. */
async function publicFetch(url, options = {}) {
    let next = String(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const { protocol, hostname } = new URL(next);
        if (protocol !== 'http:' && protocol !== 'https:') throw problem('UNSUPPORTED_URL', 'Only http/https URLs supported');
        await assertPublicHost(hostname);
        const response = await fetch(next, { ...options, redirect: 'manual' });
        const location = REDIRECT.has(response.status) && response.headers.get('location');
        if (!location) return response;
        await response.body?.cancel();
        next = new URL(location, next).href;
    }
    throw problem('TOO_MANY_REDIRECTS', 'Too many redirects');
}

module.exports = { publicFetch, isPublicAddress, MAX_REDIRECTS };
