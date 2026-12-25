/** The portal picks up a changed device secret through its signed-in session. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '../../public/portal/shared', file), 'utf8');

function portal(stored, { user, stale = false }) {
    const calls = [];
    const window = { location: { origin: 'https://example.test', pathname: '/portal/dashboard.html', search: '', hash: '' } };
    const context = {
        window, console, URLSearchParams, setTimeout: () => 0, clearTimeout: () => {}, document: { getElementById: () => null },
        localStorage: { getItem: (k) => (k in stored ? stored[k] : null), setItem: (k, v) => { stored[k] = v; } },
        fetch: async (url) => {
            const me = url.endsWith('/api/auth/me');
            calls.push(url);
            return {
                ok: true, status: 200,
                headers: { get: (h) => (h === 'content-type' ? 'application/json' : (h === 'x-device-secret-stale' && stale && !me ? '1' : null)) },
                json: async () => (me ? { success: true, user: { ...user } } : { success: true }),
            };
        },
    };
    vm.createContext(context);
    vm.runInContext(`${read('api.js')}\n${read('auth.js')}\nthis.checkAuth = checkAuth; this.apiCall = apiCall;`, context);
    return { context, window, calls };
}

const user = { deviceId: 'device-a', deviceSecret: 'example-new', deviceSecretCurrent: true, email: 'user@example.test' };

test('loading a page updates the stored copy of the same device', async () => {
    const stored = {
        deviceId: 'device-a', deviceSecret: 'example-old',
        user: JSON.stringify({ deviceId: 'device-a', deviceSecret: 'example-old', keep: 1 }),
    };
    await portal(stored, { user }).context.checkAuth();
    expect(stored.deviceSecret).toBe('example-new');
    expect(JSON.parse(stored.user)).toEqual({ deviceId: 'device-a', deviceSecret: 'example-new', keep: 1 });
});

test('a value the server does not confirm never replaces the stored one', async () => {
    const saved = JSON.stringify({ deviceId: 'device-a', deviceSecret: 'example-correct' });
    for (const flag of [{ deviceSecretCurrent: false }, { deviceSecretCurrent: undefined }]) {
        const stored = { deviceId: 'device-a', deviceSecret: 'example-correct', user: saved };
        const page = portal(stored, { user: { ...user, ...flag } });
        await page.context.checkAuth();
        page.window.currentUser.deviceSecret = 'example-correct';
        await page.window._refreshDeviceSecret();
        expect(stored).toEqual({ deviceId: 'device-a', deviceSecret: 'example-correct', user: saved });
        expect(page.window.currentUser.deviceSecret).toBe('example-correct');
    }
});

test('another device and an empty browser are left alone', async () => {
    const other = { deviceId: 'device-b', deviceSecret: 'example-b' };
    await portal(other, { user }).context.checkAuth();
    expect(other).toEqual({ deviceId: 'device-b', deviceSecret: 'example-b' });

    const empty = {};
    await portal(empty, { user }).context.checkAuth();
    expect(empty).toEqual({});
});

test('an open page refreshes once when a response is marked', async () => {
    const page = portal({ deviceId: 'device-a', deviceSecret: 'example-old' }, { user, stale: true });
    await page.context.checkAuth();
    page.window.currentUser.deviceSecret = 'example-old';
    page.calls.length = 0;

    await Promise.all([page.context.apiCall('GET', '/api/entities'), page.context.apiCall('GET', '/api/chat/history')]);
    await page.window._refreshDeviceSecret();
    expect(page.window.currentUser.deviceSecret).toBe('example-new');
    expect(page.calls.filter((u) => u.endsWith('/api/auth/me'))).toHaveLength(1);
});

describe('live connection', () => {
    function socketPage(refresh) {
        const currentUser = { deviceId: 'device-a', deviceSecret: 'example-old' };
        const handlers = {};
        const socket = { on: (name, fn) => { handlers[name] = fn; }, connect: jest.fn() };
        let options;
        const context = {
            console: { log() {}, warn() {}, error() {} }, currentUser, setTimeout,
            window: { _refreshDeviceSecret: async () => refresh(currentUser) },
            document: { addEventListener() {}, getElementById: () => null },
            io: (opts) => { options = opts; return socket; },
        };
        vm.createContext(context);
        vm.runInContext(`${read('socket.js')}\ninitPortalSocket();`, context);
        const sent = () => { let value; options.auth((v) => { value = v; }); return value; };
        return { currentUser, handlers, socket, sent };
    }
    const refused = Object.assign(new Error('Authentication failed'));
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    test('every reconnect sends the current secret', () => {
        const page = socketPage(() => {});
        expect(page.sent()).toEqual({ deviceId: 'device-a', deviceSecret: 'example-old' });
        page.currentUser.deviceSecret = 'example-new';
        expect(page.sent().deviceSecret).toBe('example-new');
    });

    test('after a refusal it connects again once the secret has changed, and not otherwise', async () => {
        const changed = socketPage((u) => { u.deviceSecret = 'example-new'; });
        changed.sent();
        changed.handlers.connect_error(refused);
        await settle();
        expect(changed.socket.connect).toHaveBeenCalledTimes(1);

        const same = socketPage(() => {});
        same.sent();
        same.handlers.connect_error(refused);
        same.handlers.connect_error(new Error('websocket error'));
        await settle();
        expect(same.socket.connect).not.toHaveBeenCalled();
    });
});
