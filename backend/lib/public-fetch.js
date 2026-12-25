'use strict';
// Requests to an address somebody typed in: every address on the way, redirects included, has to be on the public internet.
const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const zlib = require('zlib');
const { ReadableStream } = require('stream/web');

const MAX_REDIRECTS = 5, PAGE_BYTES = 1024 * 1024, PAGE_MS = 10_000, ANSWER_BYTES = 10 * PAGE_BYTES;
const NOT_WEB = new Set(['21', '22', '23', '25', '110', '143', '465', '587', '993', '995']); // mail, ftp, ssh: fetch refuses these too
const REDIRECT = new Set([301, 302, 303, 307, 308]), NO_BODY = new Set([204, 205, 304]);
const UNPACK = { gzip: zlib.createGunzip, 'x-gzip': zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress };
const NOT_PUBLIC = new net.BlockList(); // an IPv4 rule also covers the same address written as ::ffff:a.b.c.d
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) NOT_PUBLIC.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) {
    NOT_PUBLIC.addSubnet(address, bits, 'ipv6');
}

const problem = (code, message) => Object.assign(new Error(message), { code });
const isPublicAddress = address => net.isIP(address) !== 0 && !NOT_PUBLIC.check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4');
/** The promise, or the signal's reason if that comes first. */
const before = (signal, promise) => (signal ? Promise.race([promise, new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
})]) : promise);

/** isPublic is replaced in tests only: their servers are on this machine. */
function create(isPublic = isPublicAddress) {
    /** Where a host name leads: [{ address, family }]. Throws PRIVATE_ADDRESS or UNKNOWN_HOST; every address has to be public. */
    async function resolvePublic(hostname) {
        const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
        let found = [{ address: host, family: net.isIP(host) }];
        if (!net.isIP(host)) {
            if (/(?:^|\.)(?:localhost|local|internal)$/.test(host)) throw problem('PRIVATE_ADDRESS', 'Internal URLs not allowed');
            found = await new Promise((resolve, reject) => dns.lookup(host, { all: true }, (error, list) => (error
                ? reject(problem('UNKNOWN_HOST', 'Could not resolve hostname')) : resolve([].concat(list).map(a => (a.address ? a : { address: a, family: net.isIP(a) }))))));
        }
        if (!found.length || !found.every(a => isPublic(a.address))) throw problem('PRIVATE_ADDRESS', 'Internal URLs not allowed');
        return found;
    }

    /**
     * Goes to url and on through redirects. send(url, addresses, { leftHost, turned }) makes one request; leftHost: no longer where it
     * started; turned: a 301, 302 or 303 was on the way.
     */
    async function walk(url, signal, send) {
        let next = new URL(url), leftHost = false, turned = false;
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (!['http:', 'https:'].includes(next.protocol) || NOT_WEB.has(next.port)) throw problem('UNSUPPORTED_URL', 'Only http/https URLs supported');
            const response = await send(next.href, await before(signal, resolvePublic(next.hostname)), { leftHost, turned });
            const location = REDIRECT.has(response.status) && response.headers.get('location');
            if (!location) return response;
            await response.body?.cancel();
            const to = new URL(location, next);
            // The same host over https is still the same place.
            if (to.origin !== next.origin && !(to.hostname === next.hostname && to.protocol === 'https:')) leftHost = true;
            if (response.status < 304) turned = true;
            next = to;
        }
        throw problem('TOO_MANY_REDIRECTS', 'Too many redirects');
    }

    /** One request, to the addresses that were checked. The errors look like those of fetch. */
    const open = (href, addresses, { method = 'GET', headers, body, signal, maxBytes }) => new Promise((resolve, reject) => {
        const lookup = (_, options, done) => (options.all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family));
        // Headers tidies the values up the way fetch does (a line break after a token, for one).
        const sent = Object.fromEntries(new Headers({ 'Accept-Encoding': 'gzip, br', ...headers }));
        (href.startsWith('https:') ? https : http).request(href, { method, headers: sent, lookup, agent: false, signal }, message => {
            try { resolve(toResponse(message, maxBytes, signal)); } catch (error) { message.destroy(); reject(error); }
        }).on('error', cause => reject(signal?.aborted ? signal.reason : Object.assign(new TypeError('fetch failed'), { cause })))
            // An answer that is none (101) closes the connection without an error. After a real answer this changes nothing.
            .on('close', () => reject(signal?.aborted ? signal.reason : new TypeError('fetch failed'))).end(body);
    });

    /**
     * Reads a page: GET, no credentials. timeoutMs is for everything up to the last byte; what comes after maxBytes (unpacked) is not read.
     */
    function publicFetch(url, { headers = {}, timeoutMs = PAGE_MS, maxBytes = PAGE_BYTES } = {}) {
        const signal = AbortSignal.timeout(timeoutMs);
        return walk(url, signal, (href, addresses) => open(href, addresses, { headers, signal, maxBytes }));
    }

    /**
     * A request to a bot's own server. As in fetch, a POST goes on as GET without its body after 301, 302 and 303 (a server that is done and
     * points at a result page) and as it was after 307 and 308; keepPost: as it was after all of them. Credential headers are for the host
     * the bot gave us; credentialsFollow hands them on to where it redirects as well.
     */
    function publicSend(url, { method = 'GET', body, headers = {}, keepPost = false, credentialsFollow = false, signal } = {}) {
        const without = (names, all) => Object.fromEntries(Object.entries(all).filter(([name]) => !names.test(name)));
        return walk(url, signal, (href, addresses, { leftHost, turned }) => {
            const asGet = turned && !keepPost;
            let sent = leftHost && !credentialsFollow ? without(/^(?:authorization|cookie|x-api-key|x-callback-token)$/i, headers) : headers;
            if (asGet) sent = without(/^content-/i, sent);
            return open(href, addresses, { method: asGet ? 'GET' : method, body: asGet ? undefined : body, signal, maxBytes: ANSWER_BYTES,
                headers: { Accept: '*/*', 'User-Agent': 'node', ...sent } });
        });
    }
    return { publicFetch, publicSend };
}

/** Node's answer as a Response whose body ends after maxBytes. */
function toResponse(message, maxBytes, signal) {
    const unpack = UNPACK[String(message.headers['content-encoding'] || '').trim().toLowerCase()];
    const source = unpack ? message.pipe(unpack()) : message;
    const close = () => { message.destroy(); source.destroy(); };
    for (const stream of [message, source]) stream.on('error', close); // also when nobody reads the body
    const headers = new Headers();
    for (let i = 0; i < message.rawHeaders.length; i += 2) headers.append(message.rawHeaders[i], message.rawHeaders[i + 1]);
    const chunks = source[Symbol.asyncIterator]();
    let left = maxBytes;
    // A Response takes 200 to 599 only. Some sites answer with a number of their own (999): that is a refusal without a page.
    const status = message.statusCode, odd = status < 200 || status > 599;
    const body = odd || NO_BODY.has(status) ? null : new ReadableStream({
        async pull(controller) {
            let part;
            try { part = await chunks.next(); } catch (error) { close(); throw signal?.aborted ? signal.reason : error; }
            if (!part.done) controller.enqueue(new Uint8Array(part.value.subarray(0, left)));
            if (part.done || (left -= part.value.length) <= 0) { controller.close(); close(); }
        },
        cancel: close,
    }, { highWaterMark: 0 });
    if (!body) close();
    const response = new Response(body, { status: odd ? 502 : status, statusText: message.statusMessage, headers });
    return odd ? Object.defineProperty(response, 'status', { value: status }) : response;
}

module.exports = { ...create(), create, isPublicAddress, MAX_REDIRECTS, PAGE_BYTES };
