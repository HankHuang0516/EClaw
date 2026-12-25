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
