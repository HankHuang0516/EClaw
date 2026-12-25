/**
 * 內嵌頁寫入的登入 cookie 設定（public/portal/shared/auth.js）。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SHARED = path.resolve(__dirname, '../../public/portal/shared');

async function open(protocol, search) {
    const written = [];
    const calls = [];
    const location = { origin: `${protocol}//example.test`, protocol, pathname: '/portal/dashboard.html', search, hash: '' };
    const context = {
        window: { location },
        location,
        document: { get cookie() { return ''; }, set cookie(value) { written.push(value); }, getElementById: () => null },
        navigator: { userAgent: 'Mozilla/5.0 EClawIOS', onLine: true },
        localStorage: { getItem: () => null, setItem: () => {} },
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => ({ unref() {} }),
        clearTimeout: () => {},
        URLSearchParams,
        fetch: async (url) => {
            calls.push({ url: url.replace(location.origin, ''), cookiesWritten: written.length });
            return { status: 200, ok: true, headers: { get: () => 'application/json' }, json: async () => ({ user: { deviceId: 'd1' } }) };
        },
    };
    vm.createContext(context);
    for (const file of ['api.js', 'auth.js']) vm.runInContext(fs.readFileSync(path.join(SHARED, file), 'utf8'), context);
    const user = await context.checkAuth();
    return { user, written, calls };
}

describe('內嵌頁寫入的登入 cookie', () => {
    it.each([
        ['https 頁面帶 Secure', 'https:', '; Secure'],
        ['本機開發用 http 不帶 Secure', 'http:', ''],
    ])('%s，查身分之前就寫好', async (_name, protocol, suffix) => {
        const page = await open(protocol, '?embed=1&authToken=token-1');
        expect(page.written).toEqual([`eclaw_session=token-1; path=/; SameSite=Lax${suffix}`]);
        expect(page.calls).toEqual([{ url: '/api/auth/me', cookiesWritten: 1 }]);
        expect(page.user).toMatchObject({ deviceId: 'd1' });
    });

    it('網址沒有帶登入資料：不寫 cookie', async () => {
        const page = await open('https:', '?embed=1');
        expect(page.written).toEqual([]);
        expect(page.calls).toHaveLength(1);
    });
});
