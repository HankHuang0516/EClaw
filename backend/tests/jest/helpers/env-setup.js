/**
 * Jest global env setup — runs before each test file.
 * Sets required environment variables that would otherwise cause fail-fast errors.
 */
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'test-jwt-secret-for-jest';

/**
 * Servers that tests open on a free port listen on 127.0.0.1 only.
 * `app.listen(0)`, and `request(app)` of supertest with it, listens on every address. macOS then
 * hands out ports that another program already has on 127.0.0.1, and that program gets the request.
 * `_listen2` is where every form of `listen` ends; tests/jest/test-servers-local.test.js checks it.
 */
const { Server } = require('net');
if (!Server.localInTests) {
    Server.localInTests = true;
    const listen = Server.prototype._listen2;
    Server.prototype._listen2 = function (address, port, type, ...rest) {
        const everywhere = !address || address === '0.0.0.0' || address === '::';
        return port === 0 && everywhere ? listen.call(this, '127.0.0.1', port, 4, ...rest) : listen.call(this, address, port, type, ...rest);
    };
}

// Unit tests never reach the outside. A made-up webhook such as https://old.com/hook is a real site:
// binding a bot pushed to it, and main went red whenever that site was slow (2026-12-28).
// Local addresses and data: URLs still work, and a test that sets its own global.fetch replaces this.
const realFetch = global.fetch;
if (typeof realFetch === 'function') {
    global.fetch = async (input, init) => {
        const { protocol, hostname } = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
        if (/^https?:$/.test(protocol) && !['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
            throw new TypeError('fetch failed', { cause: new Error(`Unit tests cannot reach ${hostname}`) });
        }
        return realFetch(input, init);
    };
}
