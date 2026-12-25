/**
 * The deletion page only offered Google, so people who registered with an email
 * and password, or with Facebook, had no way to delete their account.
 * Runs the page's own script against fake elements, and the real /oauth routes
 * against a fake database. No real account is ever touched.
 */
process.env.FACEBOOK_APP_ID = 'test-app';
process.env.FACEBOOK_APP_SECRET = 'test-app-secret';
process.env.GOOGLE_CLIENT_ID = 'test-client';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const mockPoolQuery = jest.fn();
jest.mock('pg', () => ({
    Pool: jest.fn().mockImplementation(() => ({ query: mockPoolQuery, connect: jest.fn(), end: jest.fn() })),
}));
jest.mock('google-auth-library', () => ({ OAuth2Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('resend', () => ({ Resend: jest.fn().mockImplementation(() => ({ emails: { send: jest.fn() } })) }));

const express = require('express');
const request = require('supertest');

const PUBLIC = path.join(__dirname, '../../public');
const html = fs.readFileSync(path.join(PUBLIC, 'portal/delete-account.html'), 'utf8');
const apiJs = fs.readFileSync(path.join(PUBLIC, 'portal/shared/api.js'), 'utf8');
const loginHtml = fs.readFileSync(path.join(PUBLIC, 'portal/index.html'), 'utf8');
const T = (() => {
    const src = fs.readFileSync(path.join(PUBLIC, 'shared/i18n.js'), 'utf8');
    return vm.runInNewContext(`${src.slice(0, src.indexOf('\n};') + 3)}\nTRANSLATIONS`, {});
})();
const pageScript = html.match(/<script>\s*(let googleClientId[\s\S]*?)<\/script>/)[1];
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

// Opens the page: every id the script asks for is a plain object.
function openPage({ api = {}, config = { googleClientId: 'g', facebookAppId: 'f' }, android = false, typed = true, remove = { status: 200, body: { success: true } } } = {}) {
    const elements = {};
    const el = (id) => (elements[id] = elements[id] || {
        id, value: '', textContent: '', innerHTML: '', hidden: true, disabled: false, checked: false,
        style: {}, dataset: {}, attrs: {},
        setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; },
        focus() {}, appendChild() {},
    });
    const calls = [];
    const fetched = [];
    const context = {
        console, setTimeout, navigator: { userAgent: '' },
        document: { getElementById: el, createElement: () => ({ style: {} }), head: el('head'), body: el('body') },
        i18n: { t: (key) => key },
        requestAnimationFrame: (fn) => fn(),
        showConfirm: jest.fn().mockResolvedValue(typed),
        fetch: jest.fn(async (url, opts) => { fetched.push([url, opts.method]); if (remove instanceof Error) throw remove; return { status: remove.status, ok: remove.status < 400, json: async () => remove.body }; }),
        apiCall: async (method, url, body, opts) => {
            calls.push({ method, url, body, opts });
            if (url === '/api/auth/oauth/config') return config;
            const answer = api[url];
            if (answer instanceof Error) throw answer;
            if (url === '/api/auth/me') return answer || { user: { email: 'demo@example.test' } };
            return answer || { success: true };
        },
        FB: { init() {}, login: (done) => done({ authResponse: { accessToken: 'fb-token' } }) },
        google: { accounts: { oauth2: { initTokenClient: ({ callback }) => ({ requestAccessToken: () => callback({ access_token: 'g-token' }) }) } } },
    };
    context.window = context;
    if (android) context.AndroidBridge = {};
    vm.createContext(context);
    vm.runInContext(pageScript, context);
    return { el, calls, fetched, context };
}
const failure = (status, data) => Object.assign(new Error(data.error || 'x'), { status, data });
const atConfirm = (page) => page.el('stepConfirm').style.display === 'block';

describe('deletion page: every way to sign in on the web can also confirm a deletion', () => {
    test('offers the same three ways as the login page, Google still first', () => {
        const order = ['signInWithGoogle()', 'signInWithFacebook()', 'signInWithEmail()'].map((s) => html.indexOf(s));
        expect(order.every((i) => i > 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(loginHtml).toContain('doGoogleLogin()');
        expect(loginHtml).toContain('doFacebookLogin()');
        expect(html).toMatch(/type="email"[^>]*autocomplete="email"/);
        expect(html).toMatch(/type="password"[^>]*autocomplete="current-password"/);
    });

    test.each([
        ['email', '/api/auth/login', (p) => {
            p.el('signEmail').value = ' demo@example.test ';
            p.el('signPassword').value = 'demo-pass1';
            return p.context.signInWithEmail();
        }, { email: 'demo@example.test', password: 'demo-pass1' }],
        ['Facebook', '/api/auth/oauth/facebook', (p) => p.context.signInWithFacebook(), { accessToken: 'fb-token', existingAccountOnly: true }],
        ['Google', '/api/auth/oauth/google', (p) => p.context.signInWithGoogle(), { accessToken: 'g-token', existingAccountOnly: true }],
    ])('%s only opens the confirmation step; nothing is deleted yet', async (_name, url, signIn, body) => {
        const page = openPage();
        await flush();
        await signIn(page);
        await flush();
        expect(page.calls.find((c) => c.url === url)).toEqual({ method: 'POST', url, body, opts: { skip401Redirect: true } });
        expect(atConfirm(page)).toBe(true);
        expect(page.el('userName').textContent).toBe('demo@example.test');
        expect(page.el('confirmCheck').checked).toBe(false);
        expect(page.el('deleteBtn').disabled).toBe(true);
        expect(page.fetched).toEqual([]);
        expect(page.el('signPassword').value).toBe('');
        // Pressing delete without the tick does nothing; with it the word still has to be typed.
        await page.context.deleteAccount();
        expect(page.context.showConfirm).not.toHaveBeenCalled();
        page.el('confirmCheck').checked = true;
        await page.context.deleteAccount();
        expect(page.context.showConfirm).toHaveBeenCalledWith(expect.objectContaining({ confirmPhrase: 'DELETE', danger: true }));
        expect(page.fetched).toEqual([['/api/auth/account', 'DELETE']]);
    });

    test('not typing the word keeps the account', async () => {
        const page = openPage({ typed: false });
        await flush();
        await page.context.signInWithFacebook();
        await flush();
        page.el('confirmCheck').checked = true;
        await page.context.deleteAccount();
        expect(page.fetched).toEqual([]);
    });

    test.each([
        [failure(401, { error: 'Invalid email or password' }), 'delete_account_err_password'],
        [failure(401, { error: 'x', code: 'SOCIAL_ONLY_ACCOUNT' }), 'delete_account_err_no_password'],
        [failure(403, { error: 'x', code: 'EMAIL_NOT_VERIFIED' }), 'delete_account_err_unverified'],
        [failure(429, { error: 'x' }), 'delete_account_err_too_many'],
        [failure(500, { error: 'Login failed' }), 'delete_account_err_signin_failed'],
    ])('a refused email sign-in explains itself and stays on the page', async (error, message) => {
        const page = openPage({ api: { '/api/auth/login': error } });
        await flush();
        page.el('signEmail').value = 'demo@example.test';
        page.el('signPassword').value = 'wrong';
        await page.context.signInWithEmail();
        expect(page.el('emailMsg').textContent).toBe(message);
        expect(page.el('emailMsg').hidden).toBe(false);
        expect(atConfirm(page)).toBe(false);
        expect(page.el('emailBtn').disabled).toBe(false);
    });

    test('a Google or Facebook login that never registered says so instead of "account deleted"', async () => {
        const none = failure(404, { error: 'x', code: 'NO_ACCOUNT' });
        const page = openPage({ api: { '/api/auth/oauth/facebook': none, '/api/auth/oauth/google': none } });
        await flush();
        for (const method of ['signInWithFacebook', 'signInWithGoogle']) {
            await page.context[method]();
            await flush();
            expect(page.el('signMsg').textContent).toBe('delete_account_err_no_account');
            expect(atConfirm(page)).toBe(false);
        }
    });

    test.each([
        ['a server error', { status: 500, body: { success: false, error: 'Failed to delete account. Please try again.', debugLog: ['[DeleteAccount] USER: email=demo@example.test'] } }],
        ['no connection', new Error('Failed to fetch')],
    ])('when deleting fails (%s) there is one plain sentence and the support address', async (_name, remove) => {
        const page = openPage({ remove });
        await flush();
        await page.context.signInWithFacebook();
        await flush();
        page.el('confirmCheck').checked = true;
        await page.context.deleteAccount();
        expect(page.el('deleteMsg').textContent).toBe('delete_account_err_delete_failed');
        expect(page.el('deleteMsg').hidden).toBe(false);
        expect(page.el('deleteHelp').hidden).toBe(false);
        expect(page.el('stepDone').style.display).not.toBe('block');
        expect(html).toMatch(/id="deleteHelp"[^>]*hidden[^>]*><a href="mailto:support@twopiggyhavefun\.uk/);
        expect(html).not.toMatch(/debugLog|DebugLog/);
        // Trying again starts clean.
        page.context.cancelDelete();
        expect(page.el('deleteHelp').hidden).toBe(true);
    });

    test('a sign-in that ran out goes back to the sign-in step and says so', async () => {
        const page = openPage({ remove: { status: 401, body: { success: false, error: 'Session expired', reason: 'token_expired' } } });
        await flush();
        await page.context.signInWithFacebook();
        await flush();
        page.el('confirmCheck').checked = true;
        await page.context.deleteAccount();
        expect(page.el('stepSign').style.display).toBe('block');
        expect(page.el('signMsg').textContent).toBe('session_expired_relogin');
    });

    test('says how to ask by mail when none of the three works, Apple included', () => {
        expect(html).toContain('data-i18n="delete_account_other_help"');
        expect(html).toContain('mailto:support@twopiggyhavefun.uk');
        const privacy = fs.readFileSync(path.join(PUBLIC, 'privacy-policy.html'), 'utf8');
        expect(privacy).toContain('support@twopiggyhavefun.uk');
        expect(T.en.delete_account_other_help).toContain('Apple');
    });

    test('inside the app it says to use the phone browser when a sign-in window will not open', () => {
        expect(openPage({ android: true }).el('appHint').hidden).toBe(false);
        expect(openPage().el('appHint').hidden).toBe(true);
    });

    test('the login page opens the reset form from this page even when still signed in', () => {
        expect(html).toContain('href="index.html?tab=forgot"');
        expect(loginHtml).toMatch(/params\.get\('tab'\) === 'forgot'\) \{\s*showTab\('forgot'\);\s*return;/);
    });

    test('a 401 carries the server answer, so the page can tell why', () => {
        expect(apiJs).toMatch(/authErr\.data = data;/);
    });

    test('every language has every sentence', () => {
        const keys = [...new Set(`${html}`.match(/(?:delete_account|login|common)_[a-z_]+(?=['"])/g))];
        expect(keys).toEqual(expect.arrayContaining(['delete_account_facebook_btn', 'delete_account_email_btn', 'delete_account_other_help', 'delete_account_ready_locked']));
        const missing = [];
        for (const [lang, dict] of Object.entries(T)) {
            if (lang === 'zh-TW') continue; // a few overrides on top of zh
            for (const key of keys) if (!dict[key]) missing.push(`${lang}.${key}`);
        }
        expect(missing).toEqual([]);
        for (const [lang, dict] of Object.entries(T)) {
            if (lang === 'zh-TW') continue;
            expect(`${lang}: ${dict.delete_account_subtitle}`).not.toMatch(/Google/);
            if (lang !== 'en') expect(`${lang}: ${dict.delete_account_google_btn}`).not.toMatch(/Continue with/);
        }
    });
});

describe('server: signing in to delete never creates an account', () => {
    let app;
    let inserted;
    let rowsByEmail;
    beforeAll(() => {
        const auth = require('../../auth')({}, jest.fn().mockReturnValue({ entities: [] }), jest.fn());
        app = express();
        app.use(express.json());
        app.use('/api/auth', auth.router);
        global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ id: 'fb-1', sub: 'g-1', name: 'Demo', email: 'demo@example.test', email_verified: true }) }));
    });
    beforeEach(() => {
        inserted = 0;
        rowsByEmail = [];
        mockPoolQuery.mockImplementation(async (sql) => {
            if (/INSERT INTO user_accounts/.test(sql)) { inserted++; return { rows: [{ id: 'u-new', device_id: 'd-new', device_secret: 's' }] }; }
            if (/WHERE email = /.test(sql)) return { rows: rowsByEmail };
            return { rows: [] };
        });
    });

    test.each(['facebook', 'google'])('%s: unknown login is refused with NO_ACCOUNT', async (provider) => {
        const res = await request(app).post(`/api/auth/oauth/${provider}`).send({ accessToken: 't', existingAccountOnly: true });
        expect(res.status).toBe(404);
        expect(res.body.code).toBe('NO_ACCOUNT');
        expect(inserted).toBe(0);
        expect(res.headers['set-cookie']).toBeUndefined();
    });

    test.each(['facebook', 'google'])('%s: an existing account signs in as before', async (provider) => {
        rowsByEmail = [{ id: 'u-1', email: 'demo@example.test', device_id: 'd-1', device_secret: 's' }];
        const res = await request(app).post(`/api/auth/oauth/${provider}`).send({ accessToken: 't', existingAccountOnly: true });
        expect(res.status).toBe(200);
        expect(res.body.user.id).toBe('u-1');
        expect(inserted).toBe(0);
    });

    test('the login page is unchanged: a first Facebook login still registers', async () => {
        const res = await request(app).post('/api/auth/oauth/facebook').send({ accessToken: 't' });
        expect(res.status).toBe(200);
        expect(res.body.user.isNewAccount).toBe(true);
        expect(inserted).toBe(1);
    });
});
