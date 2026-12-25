/**
 * 內嵌頁換人登入之後（public/portal/shared/auth.js）：
 * 不可以再用舊的登入資料，返回時也不可以留著前一個人的畫面。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SHARED = path.resolve(__dirname, '../../public/portal/shared');
const reply = (status, body) => ({ status, ok: status < 300, headers: { get: () => 'application/json' }, json: async () => body });

function openPage(search, answers, stored = {}) {
    const sent = [];
    const listeners = {};
    const location = { origin: 'https://example.test', protocol: 'https:', pathname: '/portal/dashboard.html', search, hash: '', reloads: 0, reload() { this.reloads++; }, replace() {} };
    const context = {
        window: { location, addEventListener: (name, run) => { listeners[name] = run; } },
        location,
        document: { cookie: '', getElementById: () => null, addEventListener() {} },
        navigator: { userAgent: 'Mozilla/5.0 EClawIOS', onLine: true },
        localStorage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } },
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => ({ unref() {} }),
        clearTimeout() {},
        URLSearchParams,
        fetch: async (url, options = {}) => {
            const route = url.replace(location.origin, '');
            sent.push([route, options.body && JSON.parse(options.body)]);
            return answers(route, location);
        },
    };
    vm.createContext(context);
    for (const file of ['api.js', 'auth.js']) vm.runInContext(fs.readFileSync(path.join(SHARED, file), 'utf8'), context);
    return { checkAuth: context.checkAuth, sent, listeners, location };
}
const settled = () => new Promise((resolve) => setImmediate(resolve));

test('App 在查身分途中把登入資料從網址拿掉，還是用打開時的那一組登入', async () => {
    const page = openPage('?embed=1&deviceId=device-b&deviceSecret=example-b', (route, location) => {
        if (route === '/api/auth/me') {
            location.search = '?embed=1';
            return reply(401, { success: false, reason: 'no_token' });
        }
        return reply(200, { success: true, user: { deviceId: 'device-b' } });
    }, { deviceId: 'device-a', deviceSecret: 'example-a' });
    expect(await page.checkAuth()).toMatchObject({ deviceId: 'device-b' });
    expect(page.sent.find(([route]) => route === '/api/auth/device-login')[1]).toMatchObject({ deviceId: 'device-b', deviceSecret: 'example-b' });
});

describe('返回時瀏覽器還原記憶中的頁面', () => {
    async function goBack(nowSignedIn, persisted = true) {
        let device = 'device-a';
        const page = openPage('', () => reply(200, { success: true, user: { deviceId: device } }));
        await page.checkAuth();
        device = nowSignedIn;
        page.listeners.pageshow({ persisted });
        await settled();
        await settled();
        return page;
    }

    it('已經換人：重新載入', async () => {
        expect((await goBack('device-b')).location.reloads).toBe(1);
    });

    it('同一個人：不重新載入，正在打的字還在', async () => {
        expect((await goBack('device-a')).location.reloads).toBe(0);
    });

    it('一般打開頁面：不多問一次', async () => {
        const page = await goBack('device-b', false);
        expect(page.location.reloads).toBe(0);
        expect(page.sent).toHaveLength(1);
    });

    it('沒有網路：畫面留著', async () => {
        let online = true;
        const page = openPage('', () => { if (!online) throw new TypeError('Failed to fetch'); return reply(200, { success: true, user: { deviceId: 'device-a' } }); });
        await page.checkAuth();
        online = false;
        page.listeners.pageshow({ persisted: true });
        await settled();
        await settled();
        expect(page.location.reloads).toBe(0);
    });
});
