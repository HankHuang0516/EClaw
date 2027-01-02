/**
 * AiHankApps 管理中樞 (/AiHankApps/hub/ + /api/aihankapps/hub/*): who gets in, what the data API answers, how the
 * page's data layer reads it, and how it is wired into the server. Everything here is synthetic.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const express = require('express');
const request = require('./helpers/local-supertest');
const hub = require('../../aihankapps-hub');
const hubStore = require('../../aihankapps-hub-store');

const backendDir = path.resolve(__dirname, '../..');
const pageDir = path.join(backendDir, 'aihankapps-hub');
const NOW = Date.UTC(2026, 10, 10, 13, 0);           // 2026-11-10 21:00 in Taipei
const TODAY = '2026-11-10';
const START = hub.isoDay(hub.dayIndex(TODAY) - hub.HISTORY_DAYS + 1);
const at = iso => hub.dayIndex(iso) - hub.dayIndex(START);
const FRAUD = 'com.hankhuang.fraudempire';

function portfolioFixture(options = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-portfolio-'));
    fs.mkdirSync(path.join(dir, 'reports'));
    fs.writeFileSync(path.join(dir, 'app-catalog.json'), JSON.stringify({ schemaVersion: 1, checkedAt: '2026-11-02T01:06:15.225Z', apps: [
        { name: 'Alpha：副標', iconText: 'AL', icon: 'icons/alpha.png', category: '工具', desc: 'first', aliases: ['A1', 'A2'], communityId: 'alpha',
            googlePackage: 'x.alpha', googleUrl: 'https://play.google.com/store/apps/details?id=x.alpha', googleStatus: '正式版', publicGoogle: true,
            iosId: '1', iosUrl: 'https://apps.apple.com/tw/app/id1', iosStatus: '開發中', publicApple: false, iosVersion: '1.2', guide: 'https://eclawbot.com/AiHankApps/guides/alpha/' },
        { name: 'Beta', icon: '../secret.png', communityId: 'com.example.beta', projectId: 'Beta Project', webUrl: 'javascript:alert(1)', webStatus: '開發中', guide: 'http://insecure.example/' },
        { name: 'Gamma', icon: 'https://cdn.example/icon.png', communityId: 'gamma', source: 'macOS / CLI', releaseUrl: 'https://example.com/release' },
        { name: 'no id' },
    ] }));
    const report = { schemaVersion: 2, mode: 'real', generatedAt: '2026-11-02T08:39:41.330Z', currency: 'TWD',
        apps: [
            { id: 'alpha', googleInstalls: { points: [{ date: '2026-10-25', value: 2 }, { date: '2026-10-27', value: 1 }] }, appleDownloads: { points: [{ date: '2026-10-26', value: 3 }] },
                admobRevenue: { points: [{ date: '2026-10-27', value: 0.123456 }] }, crashes: { points: [] }, anrs: { points: [] }, googleRating: { date: '2026-10-29', value: 4.5 } },
            { id: 'beta-old', googleInstalls: { points: [{ date: '2025-01-01', value: 9 }, { date: 'not-a-day', value: 1 }, { date: '2026-10-27', value: 'x' }] } },
        ],
        reviews: { apps: [{ id: 'alpha', google: { count: 2 }, apple: { count: 1 } }] },
        totals: { googleInstalls: { historyStart: '2026-08-01', historyEnd: '2026-10-27' }, appleDownloads: { historyStart: '2026-08-02', historyEnd: '2026-10-29' },
            admobRevenue: { historyStart: '2026-01-01', historyEnd: '2026-11-01' }, crashes: {}, anrs: {}, unallocatedRevenue: { historyTotal: 1.5 } } };
    if (options.report !== false) fs.writeFileSync(path.join(dir, 'reports', 'data.js'), options.report || 'window.AIHANK_REPORT = ' + JSON.stringify(report) + ';\n');
    return dir;
}

// A stand-in pg pool: answers by table name, records every statement, and can fail one table.
function fakePool(overrides = {}) {
    const tables = {
        trafficFirst: [{ first: '2026-11-08' }],
        trafficRows: [{ day: '2026-11-08', app_id: '__site__', action: 'view', count: '5' }, { day: '2026-11-09', app_id: 'alpha', action: 'intro', count: '4' },
            { day: '2026-11-09', app_id: 'alpha', action: 'google', count: '1' }, { day: '2026-11-09', app_id: 'alpha', action: 'bogus', count: '9' }],
        likes: [{ app_id: 'alpha', n: 3 }], comments: [{ app_id: 'alpha', n: 1 }], beta: [{ app_id: 'alpha', n: 2, rating: 4.3333 }],
        feedback: [{ n: 4, recent: 1, latest: new Date('2026-11-09T00:00:00Z') }],
        users: [{ total: 12, verified: 9, premium: 1, new7d: 1, new30d: 3 }], signups: [{ day: '2026-11-09', n: 2 }],
        chat: [{ day: '2026-11-10', messages: 7, devices: 3 }],
        dreamFirst: [{ first: '2026-11-01' }], dreamJobs: [{ day: '2026-11-09', jobs: 5, completed: 4, failed: 1, devices: 2 }], dreamAds: [{ day: '2026-11-09', n: 3 }],
        tappay: [{ day: '2026-11-09', n: 1, twd: 150 }], topups: [{ day: '2026-11-09', n: 2, usd: 18 }],
        // 兒童 App 事件（#431）：國小從 2026-11-09 開始有紀錄，ㄅㄆㄇ還沒有任何事件
        kidsRows: [{ day: '2026-11-09', app: 'chinesewords', event: 'app_open', n: '10' }, { day: '2026-11-09', app: 'chinesewords', event: 'first_complete', n: '1' }, { day: '2026-11-09', app: 'chinesewords', event: 'return', n: '2' },
            { day: '2026-11-10', app: 'chinesewords', event: 'app_open', n: '12' }, { day: '2026-11-10', app: 'chinesewords', event: 'first_complete', n: '2' }, { day: '2026-11-10', app: 'chinesewords', event: 'return', n: '5' }],
        kidsFirst: [{ app: 'chinesewords', first: '2026-11-09' }],
        // 兒童爆款影片逐日觀看數（#712）：muse-1 送入的逐日統計
        vvRows: [{ day: '2026-11-09', code: 'B-07', title: '律動', url: 'https://www.youtube.com/shorts/abc123XYZ-_', views: 100, likes: 3, comments: 0, updatedAt: new Date(NOW - 86400000) },
            { day: '2026-11-10', code: 'B-07', title: '律動', url: 'https://www.youtube.com/shorts/abc123XYZ-_', views: 130, likes: 4, comments: 1, updatedAt: new Date(NOW) }],
        vvMeta: [{ day: '2026-11-10', subscribers: 42, uploadedCount: 101, pendingCount: 44, updatedAt: new Date(NOW) }],
        // #1282 產出者／交片日對照表
        vvProducers: [{ code: 'B-07', producer: 'muse-3', producedDate: '2026-11-09' }],
        // #1284 videoLine 長期紀錄與 #990 附件 fallback：預設都沒資料
        vvLine: [], vvAttachments: [],
        hubDaily: [{ app_id: 'alpha', metric: 'activeUsers', day: '2026-11-08', value: 4 }, { app_id: 'alpha', metric: 'activeUsers', day: '2026-11-09', value: 6 },
            { app_id: 'alpha', metric: 'bogus', day: '2026-11-09', value: 9 }, { app_id: 'ghost', metric: 'plays', day: '2026-11-09', value: 9 }],
        hubFacts: [{ app_id: 'alpha', key: 'playersTotal', value: { label: '玩家總數', value: 12, unit: '人', order: 10 }, source: 'rebound', observed_at: new Date(NOW - 3600000) },
            { app_id: 'alpha', key: 'retention', value: { label: '留存', basis: '有玩一局', cohorts: [{ start: '2026-10-05', size: 4, d1: 2, d3: 1, d7: null, d14: null, d30: null }] }, source: 'rebound', observed_at: new Date(NOW - 3600000) },
            { app_id: 'ghost', key: 'playersTotal', value: { label: 'x', value: 1 }, source: 'rebound', observed_at: new Date(NOW) }],
        hubSources: [{ id: 'rebound', collected_at: new Date(NOW - 3600000), imported_at: new Date(NOW - 3500000), detail: { values: 2, notes: ['一則說明'] } }],
        hubInfra: [{ id: '11111111-2222-3333-4444-555555555555', source: 'railway', observed_at: new Date(NOW - 600000), value: { id: '11111111-2222-3333-4444-555555555555', name: 'api', project: 'Alpha',
            apps: ['alpha', 'ghost'], deploy: { status: 'SUCCESS', at: NOW - 86400000 }, volume: { usedMb: 300, sizeMb: 500 },
            hourly: { start: NOW - 24 * 3600000, step: 3600000, netInMb: [1.5, null], netOutMb: [4, 2], cpu: [0.01, 0.02], memMb: [100, 120] },
            daily: { start: '2026-11-08', netInMb: [10, 12], netOutMb: [40, 44], cpu: [0.01, 0.02], memMb: [100, 110] } } }],
        probesRecent: [{ service: 'eclaw', at: new Date(Math.floor(NOW / 300000) * 300000), checks: 5, failures: 1, ms_total: 400 }],
        probesDaily: [{ service: 'eclaw', day: '2026-11-10', checks: 100, failures: 5, ms_total: 9500 }, { service: 'eclaw', day: '2026-10-01', checks: 10, failures: 10, ms_total: 0 }],
        // problem reports and the alert schedule's notes (aihankapps-hub-inbox.js)
        regclass: [{ t: 'present' }], eclawFeedback: [], fraudItems: [], betaItems: [], hubFeedback: [], hubNotes: [], hubMutes: [], hubAcks: [], hubDecisions: [], alertImages: [],
        ...overrides,
    };
    const pool = { log: [], params: {}, released: 0, connected: 0, direct: [] };
    pool.query = async sql => { pool.direct.push(sql); return { rows: [] }; };
    const pick = key => { if (tables[key] instanceof Error) throw tables[key]; return { rows: tables[key] }; };
    const answer = (sql, values) => {
        if (['BEGIN READ ONLY', 'COMMIT', 'ROLLBACK'].includes(sql) || sql.startsWith('SET LOCAL statement_timeout = ') || /^(ROLLBACK TO )?SAVEPOINT vv_step$/.test(sql)) return { rows: [] };
        const key = sql.includes('to_regclass') ? 'regclass' : sql.includes('FROM aihankapps_hub_alert_images') ? 'alertImages' : sql.includes('FROM aihankapps_hub_decisions') ? 'hubDecisions' : sql.includes('FROM aihankapps_hub_mutes') ? 'hubMutes' : sql.includes('FROM aihankapps_hub_acks') ? 'hubAcks' : sql.includes('FROM aihankapps_hub_notes') ? 'hubNotes' : sql.includes('FROM aihankapps_hub_feedback') ? 'hubFeedback'
            : sql.includes('FROM feedback') ? 'eclawFeedback' : sql.includes("comment <> ''") ? 'betaItems' : sql.includes('description, app_version') ? 'fraudItems'
            : sql.includes('FROM aihankapps_hub_ops_ingest') ? 'vvLine' : sql.includes('FROM aihankapps_hub_task_attachments') ? 'vvAttachments' : sql.includes('FROM aihankapps_hub_video_producers') ? 'vvProducers' : sql.includes('FROM aihankapps_hub_video_views_meta') ? 'vvMeta' : sql.includes('FROM aihankapps_hub_video_views') ? 'vvRows'
            : sql.includes('FROM kids_event_daily') ? (sql.includes('GROUP BY day') ? 'kidsRows' : 'kidsFirst')
            : sql.includes('MIN(day)') ? 'trafficFirst' : sql.includes('FROM app_portfolio_traffic_daily') ? 'trafficRows'
            : sql.includes('FROM app_portfolio_likes') ? 'likes' : sql.includes('FROM app_portfolio_comments') ? 'comments' : sql.includes('FROM app_portfolio_beta_feedback') ? 'beta'
                : sql.includes('FROM fraud_app_feedback_reports') ? 'feedback' : sql.includes('FROM user_accounts') && sql.includes('GROUP BY') ? 'signups' : sql.includes('FROM user_accounts') ? 'users'
                    : sql.includes('FROM chat_messages') ? 'chat' : sql.includes('MIN(quota_date)') ? 'dreamFirst' : sql.includes('FROM dream_buddy_inference_jobs') ? 'dreamJobs'
                        : sql.includes('FROM dream_buddy_ad_transactions') ? 'dreamAds' : sql.includes('FROM tappay_transactions') ? 'tappay' : sql.includes('FROM topup_orders') ? 'topups'
                            : sql.includes('FROM aihankapps_hub_daily') ? 'hubDaily' : sql.includes('FROM aihankapps_hub_facts') ? 'hubFacts' : sql.includes('FROM aihankapps_hub_sources') ? 'hubSources' : sql.includes('FROM aihankapps_hub_infra') ? 'hubInfra'
                                : sql.includes("step = 'q'") ? 'probesRecent' : sql.includes("step = 'h'") ? 'probesDaily' : null;
        if (!key) throw new Error('Unexpected synthetic SQL: ' + sql);
        pool.params[key] = values;
        return pick(key);
    };
    pool.connect = async () => {
        pool.connected += 1;
        return { query: async (sql, values) => { pool.log.push(sql); return answer(sql, values); }, release: () => { pool.released += 1; } };
    };
    return pool;
}

function mount(options = {}) {
    const state = { ready: options.ready !== false, clock: NOW };
    const app = express();
    const stats = { publicRequests: 0 };
    const authMiddleware = (req, res, next) => {
        const who = req.get('x-test-user');
        if (who === 'boom') throw new Error('auth exploded');
        if (!['admin', 'member'].includes(who)) return res.status(401).json({ success: false, error: 'Not authenticated', reason: 'no_token' });
        req.user = { userId: who };
        next();
    };
    // Like the real one, this answers later (it asks the database).
    const adminMiddleware = (req, res, next) => setImmediate(() => {
        if (req.get('x-test-admin-db') === 'down') return res.status(500).json({ success: false, error: 'Server error' });
        return req.user.userId === 'admin' ? next() : res.status(403).json({ success: false, error: 'Admin access required' });
    });
    const pool = options.pool || fakePool();
    const routers = hub.createRouters({ authMiddleware, adminMiddleware, getPool: () => pool, getAuthPool: () => options.authPool || pool, isReady: () => state.ready,
        getDeviceStats: options.getDeviceStats || (() => ({ devices: 4, entities: 9, boundEntities: 6 })), now: () => state.clock, fetchImpl: options.fetchImpl, fetchOps: options.fetchOps,
        wait: options.wait || (async () => {}),                      // the alerts answer itself never waits; no test waits for real
        portfolioDir: options.portfolioDir || portfolioFixture(), ...(options.pageDir ? { pageDir: options.pageDir } : {}), readKey: options.readKey });
    const slot = { page: routers.page };
    app.use('/AiHankApps/hub', hub.privateHeaders, (req, res) => slot.page(req, res, error => {
        if (!res.headersSent) res.status(error ? 503 : 404).json({ success: false, error: 'Admin hub unavailable' });
    }));
    app.use('/api/aihankapps/hub', routers.api);
    app.use((_req, res) => { stats.publicRequests += 1; res.status(200).send('public fallback'); });
    return { app, stats, routers, state, pool };
}
const as = (req, who) => req.set('x-test-user', who);
const browser = req => req.set('accept', 'text/html,application/xhtml+xml');

describe('admin hub: who gets in', () => {
    test('someone who is not signed in is sent to sign in, and gets nothing of the page', async () => {
        const { app, stats } = mount();
        for (const url of ['/AiHankApps/hub/', '/AiHankApps/hub', '/AiHankApps/hub/index.html']) {
            const res = await browser((await request(app)).get(url));
            // 看板 #121: anonymous navigation is sent to the passcode login page, none of the page data.
            expect(res.status).toBe(302);
            expect(res.headers.location).toBe('/AiHankApps/hub/login');
            expect(res.text).not.toContain('hub-app.js');
            expect(res.headers['cache-control']).toBe('private, no-store, no-transform, max-age=0');
        }
        for (const file of Object.keys(hub.PAGE_FILES).filter(name => name !== 'index.html' && name !== 'hub-passcode-login.js')) {
            const res = await (await request(app)).get('/AiHankApps/hub/' + file);
            expect(res.status).toBe(401);
            expect(res.body).toEqual({ success: false, error: 'Not authenticated' });
        }
        expect((await (await request(app)).get('/AiHankApps/hub/')).status).toBe(401);       // not a browser navigation: plain status
        expect((await (await request(app)).get('/api/aihankapps/hub/data')).status).toBe(401);
        expect(stats.publicRequests).toBe(0);
    });

    test('a signed-in account that is not an administrator is told so, and gets no page file or data', async () => {
        const { app, stats, pool } = mount();
        const page = await browser(as((await request(app)).get('/AiHankApps/hub/'), 'member'));
        expect(page.status).toBe(403);
        expect(page.headers['content-type']).toMatch(/text\/html/);
        expect(page.text).toContain('這個帳號沒有管理者權限');
        expect(page.text).not.toContain('hub-app.js');
        expect((await as((await request(app)).get('/AiHankApps/hub/hub-app.js'), 'member')).status).toBe(403);
        const data = await as((await request(app)).get('/api/aihankapps/hub/data'), 'member');
        expect(data.status).toBe(403);
        expect(data.body).toEqual({ success: false, error: 'Admin access required' });
        expect(pool.connected).toBe(0);
        expect(stats.publicRequests).toBe(0);
    });

    test('12/19：資料夾裡的 hub-*.js／hub-*.css 自動登記，不用改中樞主程式；其他檔名不收', () => {
        const files = hub.registerPageAssets({ 'index.html': 'text/html; charset=utf-8', 'hub-app.js': 'x' },
            ['hub-new-thing.js', 'hub-new-thing.css', 'hub-app.js', 'hub-old.js.bak', 'hub-x.test.js', 'Hub-Upper.js', 'other.js', 'hub-.png', 'hub-a.json']);
        expect(files).toEqual({ 'index.html': 'text/html; charset=utf-8', 'hub-app.js': 'x',
            'hub-new-thing.css': 'text/css; charset=utf-8', 'hub-new-thing.js': 'text/javascript; charset=utf-8' });
        // 實際資料夾裡每個 hub-*.js／css 都已登記（不管有沒有寫在清單裡）
        for (const name of fs.readdirSync(pageDir).filter(n => /^hub-[a-z0-9-]+\.(js|css)$/.test(n))) {
            expect([name, hub.PAGE_FILES[name]]).toEqual([name, name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8']);
        }
    });

    test('an administrator gets the page and every file it needs, privately', async () => {
        const { app } = mount();
        const page = await browser(as((await request(app)).get('/AiHankApps/hub/'), 'admin'));
        expect(page.status).toBe(200);
        expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
        // The file as it is, but for the page version the server writes in (aihankapps-hub-app-version.test.js).
        const asFile = page.text.replace(/(<meta name="hub-page-version" content=")[^"]+/, '$1').replace(/(?:\?|&amp;)hub=[^"&]+"/g, '"');
        expect(asFile).toBe(fs.readFileSync(path.join(pageDir, 'index.html'), 'utf8'));
        expect(page.headers['cache-control']).toBe('private, no-store, no-transform, max-age=0');
        expect(page.headers['cdn-cache-control']).toBe('no-store');
        expect(page.headers['x-robots-tag']).toBe('noindex, nofollow');
        expect(page.headers['x-content-type-options']).toBe('nosniff');
        expect(page.headers['x-frame-options']).toBe('SAMEORIGIN');
        expect(page.headers['content-security-policy']).toBe(hub.CONTENT_SECURITY_POLICY);
        expect(hub.CONTENT_SECURITY_POLICY).toContain("media-src 'self'"); // clips on routine cards play in the page
        expect(page.headers.vary).toMatch(/Cookie/);
        for (const [file, type] of Object.entries(hub.PAGE_FILES)) {
            const res = await as((await request(app)).get('/AiHankApps/hub/' + file), 'admin');
            expect([file, res.status, res.headers['content-type']]).toEqual([file, 200, type]);
            expect(Number(res.headers['content-length'])).toBe(file === 'index.html' ? Buffer.byteLength(page.text) : fs.statSync(path.join(pageDir, file)).size);
        }
        const head = await as((await request(app)).head('/AiHankApps/hub/hub.css'), 'admin');
        expect(head.status).toBe(200);
        expect(head.text).toBeUndefined();
        const bare = await as((await request(app)).get('/AiHankApps/hub?x=1'), 'admin');
        expect([bare.status, bare.headers.location]).toEqual([308, '/AiHankApps/hub/']);
    });

    test('only the listed files exist: unknown names, traversal, writes and other origins are refused', async () => {
        const { app, stats } = mount();
        for (const name of ['secret.js', 'README.md', 'constructor', '__proto__', 'hub-app.js.map', '..%2Faihankapps-hub.js', 'a/b.js']) {
            const res = await as((await request(app)).get('/AiHankApps/hub/' + name), 'admin');
            expect([name, res.status]).toEqual([name, 404]);
        }
        const post = await as((await request(app)).post('/AiHankApps/hub/'), 'admin');
        expect([post.status, post.headers.allow]).toEqual([405, 'GET, HEAD']);
        expect((await as((await request(app)).delete('/api/aihankapps/hub/data'), 'admin')).status).toBe(405);
        expect((await as((await request(app)).get('/AiHankApps/hub/'), 'admin').set('origin', 'https://evil.test')).status).toBe(403);
        expect((await as((await request(app)).get('/api/aihankapps/hub/data'), 'admin').set('origin', 'https://evil.test')).status).toBe(403);
        expect((await as((await request(app)).get('/api/aihankapps/hub/data'), 'admin').set('origin', 'https://eclawbot.com')).status).toBe(200);
        expect((await as((await request(app)).get('/api/aihankapps/hub/nope'), 'admin')).status).toBe(404);
        expect(stats.publicRequests).toBe(0);
    });

    test('fails closed while the server is starting or when the admin check itself cannot answer', async () => {
        const starting = mount({ ready: false });
        expect((await browser(as((await request(starting.app)).get('/AiHankApps/hub/'), 'admin'))).status).toBe(503);
        expect((await as((await request(starting.app)).get('/api/aihankapps/hub/data'), 'admin')).status).toBe(503);
        expect((await as((await request(starting.app)).get('/api/aihankapps/hub/access'), 'admin')).body).toEqual({ success: true, admin: false });
        const { app, stats } = mount();
        expect((await browser(as((await request(app)).get('/AiHankApps/hub/'), 'admin').set('x-test-admin-db', 'down'))).status).toBe(503);
        expect((await browser(as((await request(app)).get('/AiHankApps/hub/'), 'boom'))).status).toBe(503);
        const missing = mount({ pageDir: fs.mkdtempSync(path.join(os.tmpdir(), 'hub-empty-')) });
        jest.spyOn(console, 'error').mockImplementation(() => {});
        expect((await as((await request(missing.app)).get('/AiHankApps/hub/hub.css'), 'admin')).status).toBe(503);
        expect(stats.publicRequests + starting.stats.publicRequests + missing.stats.publicRequests).toBe(0);
    });

    test('the portfolio can ask whether to show the entry: only an administrator gets yes, and nothing else is said', async () => {
        const { app, pool } = mount();
        for (const [who, admin] of [[null, false], ['member', false], ['admin', true], ['boom', false]]) {
            const req = (await request(app)).get('/api/aihankapps/hub/access');
            const res = await (who ? as(req, who) : req);
            expect([who, res.status, res.body]).toEqual([who, 200, { success: true, admin }]);
            expect(res.headers['cache-control']).toBe('private, no-store, max-age=0');
        }
        expect((await as((await request(app)).get('/api/aihankapps/hub/access'), 'admin').set('x-test-admin-db', 'down')).body.admin).toBe(false);
        expect(pool.connected).toBe(0);                      // answering does not read any data
    });

    test('the stand-in response accepts whatever an auth middleware calls on it, and only next() is a pass', async () => {
        const run = middleware => hub.decide(middleware, {});
        expect(await run((_q, _s, next) => next())).toEqual({ pass: true });
        expect(await run((_q, _s, next) => next(new Error('x')))).toEqual({ pass: false, status: 500 });
        expect(await run((_q, res) => res.status(401).json({}))).toEqual({ pass: false, status: 401 });
        expect(await run((_q, res) => res.set('X', '1').vary('Cookie').clearCookie('eclaw_session').status(403).send('no'))).toEqual({ pass: false, status: 403 });
        expect(await run((_q, res) => res.sendStatus(404))).toEqual({ pass: false, status: 404 });
        expect(await run((_q, res) => res.redirect('/login'))).toEqual({ pass: false, status: 401 });
        expect(await run((_q, res) => res.json({ ok: true }))).toEqual({ pass: false, status: 200 });      // answered without next(): not a pass
        expect(await run(() => { throw new Error('boom'); })).toEqual({ pass: false, status: 500 });
        expect(await run((_q, res, next) => { res.status(401).json({}); next(); })).toEqual({ pass: false, status: 401 });   // the first decision stands
        expect(await run(async (_q, res) => { await null; res.status(403).end(); })).toEqual({ pass: false, status: 403 });
    });

    test('createRouters insists on the existing auth pieces', () => {
        expect(() => hub.createRouters({})).toThrow('Admin hub requires existing auth, admin and readiness middleware');
        expect(() => hub.createRouters()).toThrow();
    });
});

describe('admin hub: service checks', () => {
    test('the latest check of each back-end is for administrators only, and comes from memory', async () => {
        const fetchImpl = async url => ({ status: url.includes('//wishlist.') ? 503 : 200, body: null, json: async () => ({ status: 'ok', ok: true, workers: [], version: 'v9' }) });
        const { app, routers, state } = mount({ fetchImpl });
        const ask = async who => as((await request(app)).get('/api/aihankapps/hub/services'), who);
        expect([(await (await request(app)).get('/api/aihankapps/hub/services')).status, (await ask('member')).status]).toEqual([401, 403]);
        const before = await ask('admin');
        expect([before.status, before.headers['cache-control']]).toEqual([200, 'private, no-store, max-age=0']);
        expect(before.body).toEqual({ success: true, checkedAt: NOW, services: hubStore.SERVICES.map(x => ({ id: x.id, name: x.name, apps: x.apps, ok: null, status: null, ms: null, at: null, info: null, ...(x.everyMinutes ? { everyMinutes: x.everyMinutes } : {}) })) });
        await routers.probes.run();
        const after = await ask('admin');
        expect(after.body.services.map(x => [x.id, x.ok, x.status, x.info])).toEqual([['eclaw', true, 200, null], ['wishlist', false, 503, null], ['rebound', true, 200, null],
            ['summit', true, 200, 'v9'], ['leaderboard', true, 200, null], ['timehut', true, 200, 'v9'], ['timehut-public', true, 200, 'v9'], ['monitor', true, 200, 'v9']]);
        expect((await as((await request(app)).post('/api/aihankapps/hub/services'), 'admin')).status).toBe(405);
        state.ready = false;
        expect((await ask('admin')).status).toBe(503);
    });
});

describe('admin hub: the data answer', () => {
    test('turns the catalog, the store report and the database rows into daily series', async () => {
        const { app } = mount();
        const res = await as((await request(app)).get('/api/aihankapps/hub/data'), 'admin');
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('private, no-store, max-age=0');
        const body = res.body, s = body.daily.series;
        expect([body.success, body.schemaVersion, body.generatedAt, body.timeZone, body.today]).toEqual([true, 1, NOW, 'Asia/Taipei', TODAY]);
        expect(body.daily).toMatchObject({ start: START, days: hub.HISTORY_DAYS });
        expect(Object.values(body.sources).map(x => x.ok)).toEqual(new Array(14).fill(true));

        // catalog: only what the portfolio already shows, with unsafe values dropped
        expect(body.apps.map(a => a.id)).toEqual(['alpha', 'com.example.beta', 'gamma']);
        expect(body.apps[0]).toMatchObject({ slug: 'alpha', name: 'Alpha：副標', mono: 'AL', category: '工具', aliases: 'A1 A2', icon: '/AiHankApps/icons/alpha.png',
            links: { guide: 'https://eclawbot.com/AiHankApps/guides/alpha/' } });
        expect(body.apps[0].platforms).toEqual([
            { key: 'android', label: 'Android', status: '正式版', public: true, url: 'https://play.google.com/store/apps/details?id=x.alpha', version: null },
            { key: 'ios', label: 'iOS', status: '開發中', public: false, url: 'https://apps.apple.com/tw/app/id1', version: '1.2' }]);
        expect(body.apps[1]).toMatchObject({ slug: 'beta-project', icon: null, links: { guide: null } });
        expect(body.apps[1].platforms).toEqual([{ key: 'web', label: 'Web', status: '開發中', public: false, url: null, version: null }]);
        expect(body.apps[2]).toMatchObject({ icon: 'https://cdn.example/icon.png', platforms: [{ key: 'other', label: 'macOS / CLI', status: '', public: true, url: 'https://example.com/release', version: null }] });

        // store report: a day without a point stays unknown; points outside the window or malformed are dropped
        expect(s.googleInstalls).toEqual({ alpha: { o: at('2026-10-25'), v: [2, null, 1] } });
        expect(s.appleDownloads).toEqual({ alpha: { o: at('2026-10-26'), v: [3] } });
        expect(s.admobRevenue).toEqual({ alpha: { o: at('2026-10-27'), v: [0.1235] } });
        expect(s.crashes).toBeUndefined();
        expect(body.sources.store).toMatchObject({ generatedAt: '2026-11-02T08:39:41.330Z', currency: 'TWD', unallocatedRevenue: 1.5,
            ends: { googleInstalls: '2026-10-27', appleDownloads: '2026-10-29', admobRevenue: '2026-11-01', crashes: null, anrs: null } });
        expect(body.latest.rating).toEqual({ alpha: { value: 4.5, date: '2026-10-29' } });
        expect(body.latest.reviews).toEqual({ alpha: { google: 2, apple: 1 } });

        // portfolio traffic: zero from the day counting began, for every app in the catalog; unknown actions ignored
        expect(s.siteViews).toEqual({ __site__: { o: at('2026-11-08'), v: [5, 0, 0] } });
        expect(s.introViews.alpha).toEqual({ o: at('2026-11-08'), v: [0, 4, 0] });
        expect(s.googleClicks.alpha).toEqual({ o: at('2026-11-08'), v: [0, 1, 0] });
        expect(s.appleClicks['com.example.beta']).toEqual({ o: at('2026-11-08'), v: [0, 0, 0] });
        expect(body.sources.traffic.startedAt).toBe('2026-11-08');
        expect(body.latest).toMatchObject({ likes: { alpha: 3 }, comments: { alpha: 1 }, betaFeedback: { alpha: { count: 2, rating: 4.33 } },
            feedback: { [FRAUD]: { count: 4, recent: 1, latestAt: Date.parse('2026-11-09T00:00:00Z') } } });

        // EClawbot: accounts cover the whole window; chat only the days that were scanned
        expect(body.eclaw).toEqual({ users: { total: 12, verified: 9, premium: 1, new7d: 1, new30d: 3, readAt: NOW }, devices: { total: 4, entities: 9, boundEntities: 6 } });
        expect(s.eclawSignups.eclawbot.o).toBe(0);
        expect(s.eclawSignups.eclawbot.v).toHaveLength(hub.HISTORY_DAYS);
        expect(s.eclawSignups.eclawbot.v.slice(-3)).toEqual([0, 2, 0]);
        expect(s.eclawMessages.eclawbot.o).toBe(hub.HISTORY_DAYS - hub.CHAT_DAYS);
        expect(s.eclawMessages.eclawbot.v).toHaveLength(hub.CHAT_DAYS);
        expect([s.eclawMessages.eclawbot.v.at(-1), s.eclawActiveDevices.eclawbot.v.at(-1), s.eclawMessages.eclawbot.v.at(-2)]).toEqual([7, 3, 0]);
        expect(body.sources.eclawChat).toMatchObject({ since: hub.isoDay(hub.dayIndex(TODAY) - hub.CHAT_DAYS + 1), readAt: NOW });

        // 夢話夥伴: the table holds its whole history, so days before the first row are zero
        expect(s.dreamTurns.dreambuddy.v).toHaveLength(hub.HISTORY_DAYS);
        expect([s.dreamTurns.dreambuddy.v[0], s.dreamTurns.dreambuddy.v.at(-2), s.dreamCompleted.dreambuddy.v.at(-2), s.dreamFailed.dreambuddy.v.at(-2),
            s.dreamActiveDevices.dreambuddy.v.at(-2), s.dreamAds.dreambuddy.v.at(-2)]).toEqual([0, 5, 4, 1, 2, 3]);
        expect(body.sources.dreambuddy.startedAt).toBe('2026-11-01');

        // EClawbot payments (#452): formal card payments in TWD plus formal
        // top-ups in USD (separate series, never added as TWD)
        expect(s.eclawPurchases.eclawbot.v).toHaveLength(hub.HISTORY_DAYS);
        expect([s.eclawPurchases.eclawbot.v.slice(-3), s.eclawPaidTwd.eclawbot.v.slice(-3), s.eclawPaidUsd.eclawbot.v.slice(-3)]).toEqual([[0, 3, 0], [0, 150, 0], [0, 18, 0]]);

        // imported back-end counts: catalog apps and known metrics only, under an x. prefix; facts carry where they came from
        expect(s['x.activeUsers']).toEqual({ alpha: { o: at('2026-11-08'), v: [4, 6] } });
        expect([s['x.bogus'], s['x.plays']]).toEqual([undefined, undefined]);
        expect(body.latest.facts).toEqual({ alpha: {
            playersTotal: { label: '玩家總數', value: 12, unit: '人', order: 10, source: 'rebound', observedAt: NOW - 3600000 },
            retention: { label: '留存', basis: '有玩一局', cohorts: [{ start: '2026-10-05', size: 4, d1: 2, d3: 1, d7: null, d14: null, d30: null }], source: 'rebound', observedAt: NOW - 3600000 } } });
        expect(body.sources.imports).toEqual({ ok: true, collectors: { rebound: { collectedAt: NOW - 3600000, importedAt: NOW - 3500000, values: 2, notes: ['一則說明'] } } });

        // service checks: every watched back-end, with 24 hours of buckets and 90 days
        expect(body.services.map(x => x.id)).toEqual(hubStore.SERVICES.map(x => x.id));
        const main = body.services[0];
        expect([main.recent.up.at(-1), main.recent.ms.at(-1), main.uptime24h, main.daily.up.at(-1), main.daily.ms.at(-1), main.uptime7d, main.uptime90d]).toEqual([80, 100, 80, 95, 100, 95, 86.36]);
        expect([body.services[1].uptime24h, body.services[1].daily.up.every(v => v === null)]).toEqual([null, true]);

        // Railway resources: one row per service, apps outside the catalog dropped, where it came from and when
        expect(body.infra).toHaveLength(1);
        expect(body.infra[0]).toMatchObject({ name: 'api', project: 'Alpha', apps: ['alpha'], source: 'railway', observedAt: NOW - 600000, volume: { usedMb: 300, sizeMb: 500 } });
    });

    test('every database read is read-only, time-limited, and gives its connection back', async () => {
        const { app, pool } = mount();
        await as((await request(app)).get('/api/aihankapps/hub/data'), 'admin');
        expect(pool.connected).toBe(12); // #712 videoViews section 多一條唯讀連線
        expect(pool.released).toBe(12);
        expect(pool.log.filter(sql => sql === 'BEGIN READ ONLY')).toHaveLength(12);
        expect(pool.log.filter(sql => sql === 'SET LOCAL statement_timeout = 8000')).toHaveLength(12);
        expect(pool.log.filter(sql => sql === 'COMMIT')).toHaveLength(12);
        expect(pool.log.join('\n')).not.toMatch(/\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\b/);
        // outside those transactions only the hub's own tables are prepared, once
        expect(pool.direct.map(sql => sql.split('(')[0].trim())).toEqual(['aihankapps_hub_probes', 'aihankapps_hub_daily', 'aihankapps_hub_facts', 'aihankapps_hub_sources', 'aihankapps_hub_infra'].map(t => 'CREATE TABLE IF NOT EXISTS ' + t)
            .concat(['CREATE TABLE IF NOT EXISTS aihankapps_hub_feedback', 'CREATE INDEX IF NOT EXISTS idx_aihankapps_hub_feedback_created ON aihankapps_hub_feedback', 'CREATE TABLE IF NOT EXISTS aihankapps_hub_notes', 'CREATE TABLE IF NOT EXISTS aihankapps_hub_mutes', 'CREATE TABLE IF NOT EXISTS aihankapps_hub_acks', 'ALTER TABLE aihankapps_hub_acks ADD COLUMN IF NOT EXISTS ask TEXT']));
        expect(pool.log.join('\n')).toMatch(/FROM tappay_transactions WHERE status = 'success' AND currency = 'TWD' AND tappay_response -> 'payment' ->> 'formal' = 'true'/);
        expect(pool.log.join('\n')).toMatch(/FROM topup_orders WHERE status = 'paid' AND refunded_at IS NULL AND amount_twd > 0 AND \(external_raw -> 'payment' ->> 'formal' = 'true'/);
        // nothing personal is selected: counts and days only — except the problem reports Hank asked to read as alerts
        // (2026-11-13), whose text is read by the inbox queries alone, and never with device secrets, logs, e-mail or addresses
        const isInbox = sql => /FROM (feedback|fraud_app_feedback_reports|app_portfolio_beta_feedback|aihankapps_hub_feedback|aihankapps_hub_notes|aihankapps_hub_acks)\b/.test(sql) && /ORDER BY/.test(sql);
        const inboxSql = pool.log.filter(isInbox), rest = pool.log.filter(sql => !isInbox(sql));
        // 8th: the decisions list checks (EXISTS only, no text selected) whether a Mac escalation's note is done (2026-12-17)
        expect(inboxSql).toHaveLength(8);
        expect(rest.join('\n')).not.toMatch(/SELECT \*|\b(email|device_secret|password_hash|nickname|content|description|prompt|visitor_hash|ua|referer|ip)\b|(?<!::)\btext\b/);
        expect(inboxSql.join('\n')).not.toMatch(/SELECT \*|\b(email|device_id|device_secret|password_hash|log_snapshot|device_state|debug_result|ai_diagnosis|submission_id|payload_hash|visitor_hash|ua|referer|ip)\b/);
        expect(pool.params.trafficRows).toEqual([START]);
        expect(pool.params.signups[0].toISOString()).toBe(new Date(hub.dayIndex(START) * 86400000 - 8 * 3600000).toISOString());
        expect(pool.params.chat[0].toISOString()).toBe(new Date((hub.dayIndex(TODAY) - hub.CHAT_DAYS + 1) * 86400000 - 8 * 3600000).toISOString());
    });

    test('a source that cannot be read is reported and the rest still arrives', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const pool = fakePool({ chat: new Error('statement timeout'), dreamFirst: new Error('relation "dream_buddy_inference_jobs" does not exist') });
        const { app } = mount({ pool, portfolioDir: portfolioFixture({ report: 'window.AIHANK_REPORT = oops;' }), getDeviceStats: () => { throw new Error('devices not loaded'); } });
        const res = await as((await request(app)).get('/api/aihankapps/hub/data'), 'admin');
        expect(res.status).toBe(200);
        const ok = Object.fromEntries(Object.entries(res.body.sources).map(([id, value]) => [id, value.ok]));
        expect(ok).toEqual({ catalog: true, store: false, traffic: true, community: true, feedback: true, eclaw: true, eclawChat: false, dreambuddy: false, eclawPayments: true, kidsEvents: true, videoViews: true, imports: true, services: true, inbox: true });
        expect(res.body.sources.eclawChat).toEqual({ ok: false });            // no error text leaves the server
        expect(res.body.daily.series.googleInstalls).toBeUndefined();
        expect(res.body.daily.series.eclawMessages).toBeUndefined();
        expect(res.body.daily.series.dreamTurns).toBeUndefined();
        expect(res.body.daily.series.introViews.alpha.v).toEqual([0, 4, 0]);
        expect(res.body.eclaw).toEqual({ users: { total: 12, verified: 9, premium: 1, new7d: 1, new30d: 3, readAt: NOW }, devices: null });
        expect(pool.log.filter(sql => sql === 'ROLLBACK')).toHaveLength(2);
        expect(pool.released).toBe(pool.connected);
        expect(JSON.stringify(res.body)).not.toMatch(/statement timeout|does not exist|devices not loaded/);
    });

    test('without a database the files still answer, and a missing catalog does not take the answer down', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-none-'));
        const routers = hub.createRouters({ authMiddleware: (_q, _s, next) => next(), adminMiddleware: (_q, _s, next) => next(), getPool: () => null, getAuthPool: () => null,
            isReady: () => true, now: () => NOW, portfolioDir: empty });
        const body = await routers.data.load();
        expect(body.success).toBe(true);
        expect(body.apps).toEqual([]);
        expect(Object.values(body.sources).every(x => x.ok === false)).toBe(true);
        expect(body.daily.series).toEqual({});
    });

    test('answers are reused for two minutes, the chat scan for ten, and concurrent requests share one build', async () => {
        const { routers, state, pool } = mount();
        const chatScans = () => pool.log.filter(sql => sql.includes('FROM chat_messages')).length;
        const [a, b] = await Promise.all([routers.data.load(), routers.data.load()]);
        expect(a).toBe(b);
        expect([pool.connected, chatScans()]).toEqual([12, 1]);
        state.clock = NOW + 119000;
        expect(await routers.data.load()).toBe(a);
        expect(pool.connected).toBe(12);
        const forced = await routers.data.load({ fresh: true });               // rebuilt, but the chat rows are still fresh enough
        expect(forced).not.toBe(a);
        expect([pool.connected, chatScans()]).toEqual([23, 1]);
        expect(forced.daily.series.eclawMessages.eclawbot.v.at(-1)).toBe(7);
        state.clock = NOW + 10 * 60000 + 1000;
        await routers.data.load();
        expect([pool.connected, chatScans()]).toEqual([35, 2]);
    });

    test('the small pieces: days, daily slots, report and catalog parsing', () => {
        expect(hub.taipeiDay(Date.UTC(2026, 10, 10, 15, 59))).toBe('2026-11-10');
        expect(hub.taipeiDay(Date.UTC(2026, 10, 10, 16, 0))).toBe('2026-11-11');     // midnight in Taipei
        expect(hub.isoDay(hub.dayIndex('2024-02-29') + 1)).toBe('2024-03-01');
        const daily = hub.createDaily(hub.dayIndex('2026-11-01'), 5);
        daily.add('m', 'a', '2026-11-02', 1);
        daily.add('m', 'a', '2026-11-02', 2);                 // two rows for one day add up
        daily.add('m', 'a', '2026-10-31', 9);                 // before the window
        daily.add('m', 'a', '2026-11-06', 9);                 // after the window
        daily.add('m', 'a', '2026-11-03', NaN);
        daily.add('m', 'a', 20261104, 1);
        daily.fill('m', 'a', '2026-10-01', '2026-11-03');
        daily.fill('m', 'b', '2026-11-04', '2026-11-02');     // an empty span adds nothing
        daily.add('q', 'a', '2026-11-05', 0.123456789);
        expect(daily.toJSON()).toEqual({ m: { a: { o: 0, v: [0, 3, 0] } }, q: { a: { o: 4, v: [0.1235] } } });
        expect(() => hub.parseReport('nothing here')).toThrow('REPORT_SHAPE');
        expect(() => hub.parseReport('window.AIHANK_REPORT = {"apps":1};')).toThrow('REPORT_SHAPE');
        expect(hub.parseReport('window.AIHANK_REPORT = {"apps":[]};').apps).toEqual([]);
        expect(() => hub.appsFromCatalog({ apps: 'x' })).toThrow('CATALOG_SHAPE');
        const [app] = hub.appsFromCatalog({ apps: [{ communityId: 'x', name: 'X', icon: 'icons/a b.png', googlePackage: 'p', googleUrl: 'ftp://x', aliases: 'one two', officialUrl: 'https://x.example/' }] });
        expect(app).toMatchObject({ icon: null, aliases: 'one two', mono: 'X', links: { official: 'https://x.example/' }, platforms: [{ key: 'android', url: null, public: false }] });
    });
});

describe('admin hub: kids events section (#431)', () => {
    test('aggregates the last 30 days per app and metric; days before an app started are null, not zero', async () => {
        const { app } = mount();
        const res = await as((await request(app)).get('/api/aihankapps/hub/data'), 'admin');
        expect(res.status).toBe(200);
        const k = res.body.kidsEvents;
        expect(k.generatedAt).toBe(NOW);
        expect(k.startedAt).toBe('2026-11-09');
        expect(k.days).toHaveLength(30);
        expect([k.days[0], k.days[29]]).toEqual(['2026-10-12', TODAY]);
        const cw = k.apps.chinesewords;
        expect(cw.hasData).toBe(true);
        expect([cw.startedAt, cw.updatedAt, cw.lastDay]).toEqual(['2026-11-09', NOW, '2026-11-10']);
        expect(cw.totals).toEqual({ plays: { today: 12, d7: 22, d30: 22 }, completes: { today: 2, d7: 3, d30: 3 }, returns: { today: 5, d7: 7, d30: 7 } });
        expect(cw.daily.plays.slice(0, 28).every(v => v === null)).toBe(true);   // before recording began: unknown, not zero
        expect(cw.daily.plays.slice(28)).toEqual([10, 12]);
        expect(cw.daily.completes.slice(28)).toEqual([1, 2]);
        expect(cw.daily.returns.slice(28)).toEqual([2, 5]);
        const bpmf = k.apps.bpmf;
        expect(bpmf.hasData).toBe(false);
        expect([bpmf.startedAt, bpmf.updatedAt, bpmf.lastDay]).toEqual([null, null, null]);
        expect(bpmf.totals).toEqual({ plays: { today: null, d7: null, d30: null }, completes: { today: null, d7: null, d30: null }, returns: { today: null, d7: null, d30: null } });
        expect(bpmf.daily.plays.every(v => v === null)).toBe(true);
        expect(res.body.sources.kidsEvents).toMatchObject({ ok: true, startedAt: '2026-11-09' });
        // #712 影片觀看數 ride the same answer
        expect(res.body.sources.videoViews).toMatchObject({ ok: true, latestDate: TODAY });
        expect(res.body.videoViews).toMatchObject({ hasData: true, latestDate: TODAY, latestTotal: 130, latestDelta: 30, uploadedCount: 101, pendingCount: 44 });
        expect(res.body.videoViews.videos).toEqual([expect.objectContaining({ code: 'B-07', views: 130, delta: 30, producer: 'muse-3', producedDate: '2026-11-09' })]);
        // #1282 近7天明細與趨勢雙數跟著總覽資料一起到
        expect(res.body.videoViews.weekDetail).toEqual([expect.objectContaining({ code: 'B-07', weekDelta: 30, producer: 'muse-3', producedDate: '2026-11-09' })]);
        expect(res.body.videoViews.daily.at(-1)).toMatchObject({ date: TODAY, producedCount: 0, uploadedDelta: null });
        expect(res.body.videoViews.daily.at(-2)).toMatchObject({ producedCount: 1 });
    });

    test('buildKidsEvents ignores other apps and other events, and sums a window only over known days', () => {
        const k = hub.buildKidsEvents({ rows: [
            { day: '2026-11-10', app: 'chinesewords', event: 'app_open', n: '3' }, { day: '2026-11-10', app: 'chinesewords', event: 'app_open', n: 4 },
            { day: '2026-11-10', app: 'other', event: 'app_open', n: 99 }, { day: '2026-11-10', app: 'chinesewords', event: 'pay_success', n: 7 },
            { day: '2026-11-10', app: 'chinesewords', event: 'app_open', n: 'x' }, { day: '2026-10-01', app: 'chinesewords', event: 'app_open', n: 50 }],
        firsts: [{ app: 'chinesewords', first: '2026-11-10' }], since: '2026-10-12', generatedAt: NOW });
        expect(k.apps.chinesewords.daily.plays.slice(28)).toEqual([null, 7]);   // 11-09 還沒開始記錄：未知；11-10 有 3 + 4
        expect(k.apps.chinesewords.totals.plays).toEqual({ today: 7, d7: 7, d30: 7 });
        expect(k.apps.chinesewords.daily.plays.slice(0, 28).every(v => v === null)).toBe(true);
    });

    test('a missing kids_event_daily table is "no data yet", not a failed section', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const pool = fakePool({ kidsRows: new Error('relation "kids_event_daily" does not exist'), kidsFirst: new Error('relation "kids_event_daily" does not exist') });
        const { app } = mount({ pool });
        const res = await as((await request(app)).get('/api/aihankapps/hub/data'), 'admin');
        expect(res.status).toBe(200);
        expect(res.body.sources.kidsEvents.ok).toBe(true);
        expect(res.body.kidsEvents.apps.chinesewords.hasData).toBe(false);
        expect(res.body.kidsEvents.apps.bpmf.hasData).toBe(false);
        expect(JSON.stringify(res.body)).not.toMatch(/does not exist/);
    });

    test('a kidsEvents read failure only takes that section down', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const pool = fakePool({ kidsRows: new Error('statement timeout') });
        const { app } = mount({ pool });
        const res = await as((await request(app)).get('/api/aihankapps/hub/data'), 'admin');
        expect(res.status).toBe(200);
        expect(res.body.sources.kidsEvents).toEqual({ ok: false });
        expect(res.body.kidsEvents).toBeNull();
        expect(res.body.daily.series.introViews.alpha.v).toEqual([0, 4, 0]);
        expect(JSON.stringify(res.body)).not.toMatch(/statement timeout/);
    });
});

// The page's own data layer, run against what the server above really answers.
describe('admin hub: the page reads the answer correctly', () => {
    const DAY = 86400000, TZ = 8 * 3600000;
    const dayT = iso => hub.dayIndex(iso) * DAY - TZ;
    // clock.t: what the page's Date.now() says. net.latest: 'ok', 'offline' (the request never gets an answer) or 'error' (the server answers 503);
    // `first` is what it is for the first load.
    async function loadPage({ pool, latest, opsDown, live, portfolioDir, at = NOW, extraWork = [], first = 'ok' } = {}) {
        const clock = { t: at }, net = { latest: first };
        const { routers } = mount({ pool, portfolioDir });
        const payload = JSON.parse(JSON.stringify(await routers.data.load()));
        payload.apps.push({ id: 'weesh', slug: 'weesh', name: 'Wishlist.ai', category: '社交', platforms: [{ key: 'web', label: 'Web', public: true }], links: {} },
            { id: 'typeforge-twin-cities', slug: 'typeforge-twin-cities', name: '活字戰紀：雙城烽火', category: '遊戲', platforms: [{ key: 'android', label: 'Android', public: false }], links: {} },
            { id: 'eclawbot', slug: 'eclawbot', name: 'EClawbot', category: '工具', platforms: [{ key: 'web', label: 'Web', public: true }], links: {} },
            { id: 'dreambuddy', slug: 'dreambuddy', name: '夢話夥伴', category: 'AI', platforms: [{ key: 'ios', label: 'iOS', public: true }], links: {} });
        const ops = {
            catalog: { success: true, series: [{ id: 'wishlist.listed', group: 'wishlist', kind: 'count' }, { id: 'work.wishlist-retail.done', group: 'work', kind: 'count', worker: 'wishlist-retail', label: '完成查價的商品' },
                { id: 'work.timehut-mcode.photos', group: 'work', kind: 'count', worker: 'timehut-mcode', label: '完成比對的照片' }].concat(extraWork.map(w => w.series)) },
            latest: latest || { success: true, status: { workers: [{ id: 'wishlist-retail', name: 'Wishlist 查價', health: 'healthy', processOnline: true, cpuCorePercent: 40, memoryBytes: 1 },
                { id: 'minimax-runtime', name: 'runtime', health: 'unknown', processOnline: true, cpuCorePercent: null }] },
            listing: { today: { count: 10 }, perHour24h: 120, targetPerHour: 100 }, chatPending: { pendingCount: 0 }, workTotals: { totals: {} },
            cpuFreshness: { dataFresh: true }, updatedAt: { latestStatus: new Date(at - 60000).toISOString() } },
        };
        const calls = [];
        const fetch = async url => {
            calls.push(url);
            const json = body => ({ ok: true, status: 200, json: async () => body });
            if (url === '/api/aihankapps/hub/data') return json(payload);
            if (url === '/api/aihankapps/hub/services' && live) return json({ success: true, checkedAt: NOW, services: live.services });
            if (opsDown) return { ok: false, status: 503, json: async () => ({}) };
            if (url === '/api/aihankapps/ops/catalog') return json(ops.catalog);
            if (url === '/api/aihankapps/ops/latest' && net.latest === 'offline') throw new TypeError('Failed to fetch');
            if (url === '/api/aihankapps/ops/latest' && net.latest === 'error') return { ok: false, status: 503, json: async () => ({}) };
            if (url === '/api/aihankapps/ops/latest') return json(ops.latest);
            if (url.includes('step=day')) return json({ success: true, series: {
                'wishlist.listed': { kind: 'count', points: [[dayT('2026-11-08'), 30], [dayT('2026-11-09'), 50], [dayT(TODAY), 4]] },
                'work.wishlist-retail.done': { kind: 'count', points: [[dayT('2026-11-09'), 7]] }, 'work.timehut-mcode.photos': { kind: 'count', points: [[dayT('2026-11-09'), 2]] },
                ...Object.fromEntries(extraWork.map(w => [w.series.id, { kind: 'count', points: w.points }])) } });
            if (url.includes('step=hour')) return json({ success: true, series: { 'wishlist.listed': { kind: 'count', points: [[NOW - 3600000, 6]] }, 'cpu.total.core': { kind: 'gauge', points: [[NOW - 3600000, 80, 90], [NOW - 3500000, 40, 50]] } } });
            throw new Error('unexpected request ' + url);
        };
        const sandbox = { window: {}, fetch, encodeURIComponent, Date: class extends Date { static now() { return clock.t; } } };
        vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-data.js'), 'utf8'), sandbox);
        const D = sandbox.window.HubData;
        await D.load();
        return { D, calls, clock, net, day: iso => hub.dayIndex(iso) };
    }

    test('正在處理中（12/21 Hank 急件 3333）：標題或說明開頭寫「正在處理中」→ 不算要 Hank 處理', async () => {
        const {D}=await loadPage();
        D.inbox={feedback:[],notes:[
            {ref:'human-commander-escalate-9',state:'human',title:'正在處理中｜請 Mac 合併',note:'正在處理中（Mac 11:46）：CI 跑完就合併｜原請求：…',ask:'請 Mac 合併'},
            {ref:'human-card9-decision',state:'human',title:'需要你處理：需要你處理：請決定 #9',note:'值班建的',ask:'A／B'},
        ]};
        D.computeAlerts(NOW);
        const by=Object.fromEntries(D.ALERTS.map(a=>[a.ref,a]));
        expect(by['human-commander-escalate-9']).toMatchObject({sev:'warn',title:'Mac 處理中：請 Mac 合併',triage:expect.objectContaining({label:'正在處理中',working:true})});
        expect(by['human-card9-decision']).toMatchObject({sev:'crit',title:'需要你處理：請決定 #9',triage:expect.objectContaining({label:'需要你處理',working:false})});
        const ranked=D.byUrgency(D.ALERTS);
        expect(ranked.findIndex(a=>a.ref==='human-card9-decision')).toBeLessThan(ranked.findIndex(a=>a.ref==='human-commander-escalate-9'));
    });

    test('值班或 Mac 的事（12/28 看板 #1284）：標題不加「需要你處理」，是警告、不算要 Hank 處理', async () => {
        const {D}=await loadPage();
        D.inbox={feedback:[],notes:[
            {ref:'human-video-short-1228',state:'human',title:'值班處理：每日影片 12/28 交 30 支',note:'n',ask:'值班：分批叫'},
            {ref:'human-video-diff-1228',state:'human',title:'Mac 處理：總覽對不起來',note:'n',ask:'Mac：查'},
            {ref:'human-video-noup-1228',state:'human',title:'值班處理：還沒上架',note:'正在處理中（muse-7）',ask:'值班：補'},
            {ref:'human-card9-decision',state:'human',title:'值班處理不了，請決定 #9',note:'n',ask:'A／B'},
        ]};
        D.computeAlerts(NOW);
        const by=Object.fromEntries(D.ALERTS.map(a=>[a.ref,a]));
        expect(by['human-video-short-1228']).toMatchObject({sev:'warn',title:'值班處理：每日影片 12/28 交 30 支',triage:expect.objectContaining({label:'值班處理',working:true})});
        expect(by['human-video-diff-1228']).toMatchObject({sev:'warn',title:'Mac 處理：總覽對不起來',triage:expect.objectContaining({label:'Mac 處理',working:true})});
        expect(by['human-video-noup-1228'].triage.label).toBe('正在處理中');
        expect(by['human-card9-decision']).toMatchObject({sev:'crit',title:'需要你處理：值班處理不了，請決定 #9',triage:expect.objectContaining({working:false})});
    });

    // 12/29：這兩則是值班交給 Mac 的，標題寫「需要你處理」，Hank 在手機上回了「Mac快去處理」「Mac去處理」
    test('交 Mac 的急件不寫「需要你處理」、不在「要你回的」那一區；真的要他選的在', async () => {
        const {D}=await loadPage();
        const none='你不用做什麼。這是值班交給 Mac 處理的事，下面是工作內容，做完會自動結案。';
        D.inbox={feedback:[],acks:[],notes:[
            {ref:'human-commander-escalate-6729',state:'human',title:'有關：錄音剩 9 音，標記 46 小時沒更新',note:'請 Mac 更新',ask:none},
            {ref:'human-commander-escalate-6730',state:'human',title:'正在處理中｜有關：補位 2 位請 Mac 看',note:'正在處理中（Mac 08:13）',ask:'補位 2 位請看，可以嗎？'},
            {ref:'human-sched-fail-1',state:'human',title:'排程失敗，Mac 在修',note:'n',ask:'你不用做什麼。都補好了。'},
            {ref:'human-stall-1',state:'human',title:'卡住了',note:'n',ask:'值班：先查為什麼'},
            {ref:'human-pick-1',state:'human',title:'要留幾隻',note:'n',ask:'請選：A 留 2 隻／B 全部留著'},
            {ref:'human-pick-2',state:'human',title:'要不要續用',note:'n',ask:'你不用處理現在的，請選：A 續用／B 不用'},
        ],decisions:[{id:7,taskId:12,status:'open',kind:'protected-pr',title:'請 Mac 合併：看板 #12',question:'q',createdAt:1},{id:8,taskId:13,status:'open',kind:'decision',title:'選哪個',question:'q',createdAt:1}]};
        D.computeAlerts(NOW);
        const by=Object.fromEntries(D.ALERTS.map(a=>[a.ref,a]));
        expect(by['human-commander-escalate-6729']).toMatchObject({sev:'warn',title:'Mac 處理中：有關：錄音剩 9 音，標記 46 小時沒更新'});
        expect(by['human-commander-escalate-6730']).toMatchObject({sev:'warn',title:'Mac 處理中：有關：補位 2 位請 Mac 看'});
        expect(by['human-sched-fail-1'].title).toBe('Mac 處理中：排程失敗，Mac 在修');
        expect(by['human-stall-1'].title).toBe('值班處理：卡住了');
        expect(by['decision-7']).toMatchObject({sev:'warn',title:'Mac 處理中：請 Mac 合併：看板 #12'});
        expect(D.ALERTS.filter(D.needsHank).map(a=>a.ref).filter(r=>/^(human|decision)-/.test(r)).sort()).toEqual(['decision-8','human-pick-1','human-pick-2']);
        // 他回了就不再算「要你回的」
        D.inbox.acks=[{ref:'human-pick-1',at:NOW,plan:'B',planAt:NOW,choice:'Hank 選 B＝全部留著'}];
        D.computeAlerts(NOW);
        expect(D.needsHank(D.ALERTS.find(a=>a.ref==='human-pick-1'))).toBe(false);
    });
    test('「讓你知道」：已經補好的不寫「需要你處理」、不算要他回、滿 24 小時收起；內容在問他的照樣要他回（看板 #1337）', async () => {
        const {D}=await loadPage(), H=3600e3, ask='成果：https://eclawbot.com/AiHankApps/hub/?a=1#tasks\nIG 海巡每天 3 則，今天第一批 15:45 開始\n不用你決定，也不用回覆。';
        const notes=[
            {ref:'human-gap-fixed-ig-patrol-1229',state:'human',title:'需要你處理：已補上：IG 海巡',note:'n',ask,createdAt:NOW-2*H,updatedAt:NOW-2*H},
            {ref:'human-gap-fixed-old',state:'human',title:'已補上：昨天那件',note:'n',ask,createdAt:NOW-30*H,updatedAt:NOW-24*H},
            {ref:'human-gap-fixed-asks',state:'human',title:'已補上：影片，順便問',note:'n',ask:'請選：A 留／B 刪',createdAt:NOW-H,updatedAt:NOW-H},
            {ref:'human-commander-escalate-9',state:'human',title:'已補上：給 Mac 的',note:'n',ask,createdAt:NOW-H,updatedAt:NOW-H},
            {ref:'human-pick-1',state:'human',title:'要留幾隻',note:'n',ask:'請選：A 留 2 隻／B 全部留著',createdAt:NOW-H,updatedAt:NOW-H}];
        D.inbox={feedback:[],acks:[],notes};
        D.computeAlerts(NOW);
        const of=ref=>D.ALERTS.find(a=>a.ref===ref), zones=()=>{const z=D.alertZones(D.ALERTS);return Object.fromEntries(Object.entries(z).map(([k,L])=>[k,L.map(a=>a.ref).filter(r=>/^human-/.test(r)).sort()]));};
        expect(of('human-gap-fixed-ig-patrol-1229')).toMatchObject({id:'fyi',sev:'info',title:'已補上：IG 海巡',triage:{label:'讓你知道',working:true,fyi:true}});
        expect(of('human-gap-fixed-old')).toBeUndefined();
        expect(of('human-gap-fixed-asks').title).toBe('需要你處理：已補上：影片，順便問');
        expect(zones()).toEqual({yours:['human-gap-fixed-asks','human-pick-1'],fyi:['human-gap-fixed-ig-patrol-1229'],rest:['human-commander-escalate-9'],muted:[]});
        expect(D.mutable(of('human-gap-fixed-ig-patrol-1229'))).toBe(false);
        // 看過（只按確認）還是告知；寫了話就有人要接，不會被 24 小時收掉
        D.inbox.acks=[{ref:'human-gap-fixed-ig-patrol-1229',at:NOW,plan:null},{ref:'human-gap-fixed-old',at:NOW,plan:'這個不對',planAt:NOW}];
        D.computeAlerts(NOW);
        expect(zones().fyi).toEqual(['human-gap-fixed-ig-patrol-1229']);
        expect(zones().rest).toEqual(['human-commander-escalate-9','human-gap-fixed-old']);
        const z=D.alertZones(D.ALERTS); expect(z.yours.length+z.fyi.length+z.rest.length+z.muted.length).toBe(D.ALERTS.length);
    });
    test('按過「確認」不是結案：全部寫了答案才是 Mac 區 9 件；選擇題只按確認、沒選，留在「要你回的」（12/29 正式站變成 0）', async () => {
        const {D}=await loadPage(), refs=Array.from({length:9},(_,i)=>i<3?'human-commander-escalate-'+(9000+i):'human-x-'+i);
        D.inbox={feedback:[],notes:refs.map(ref=>({ref,standalone:true,state:'human',title:'第幾件 '+ref,note:'n',ask:'請選：A 補／B 不補',createdAt:1,updatedAt:1})),acks:[]};
        D.computeAlerts(NOW);
        const mine=L=>L.filter(a=>refs.includes(a.ref)); let z=D.alertZones(D.ALERTS);
        expect([mine(z.yours).length,mine(z.rest).length]).toEqual([6,3]);
        // 只按確認：六題還沒選，照樣是他的
        D.inbox.acks=D.ALERTS.map(a=>({ref:a.ref,at:NOW,plan:null,planAt:null}));
        D.computeAlerts(NOW); z=D.alertZones(D.ALERTS);
        expect([mine(z.yours).length,mine(z.rest).length]).toEqual([6,3]);
        expect(D.unpicked(D.ALERTS.find(a=>a.ref==='human-x-5'))).toBe(true);
        expect(D.doing(D.ALERTS.find(a=>a.ref==='human-x-5'))).toBe(false);
        D.inbox.acks=D.ALERTS.map(a=>({ref:a.ref,at:NOW,plan:'Ａ',planAt:NOW,choice:'Hank 選 A＝補'}));
        D.computeAlerts(NOW); z=D.alertZones(D.ALERTS);
        expect([z.yours.length,mine(z.rest).length]).toEqual([0,9]);
        expect(z.yours.length+z.rest.length+z.muted.length).toBe(D.ALERTS.length);
        // 已略過的合併提醒沒有人在做：自己一行，不算進「Mac 在處理」；按沒按過確認都一樣
        const list=[...D.ALERTS,...[1,2,3,4].map(n=>({ref:'muted-'+n,id:'muted',sev:'info',muted:{type:'t'+n,members:[]},ack:n>2?{at:NOW,plan:null}:null}))], y=D.alertZones(list);
        expect([y.yours.length,mine(y.rest).length,y.rest.filter(a=>a.muted).length,y.muted.length]).toEqual([0,9,0,4]);
        expect(D.doing(D.ALERTS.find(a=>a.ref==='human-x-5'))).toBe(true);
        const app=fs.readFileSync(path.join(__dirname,'..','..','aihankapps-hub','hub-app.js'),'utf8');
        expect(app).toContain('D.alertZones(all)');   // 分區看全部開著的，不看頁籤篩過的
    });
    test('他回過、已經處理完的：寫得出幾點處理完，24 小時後不再列', async () => {
        const {D}=await loadPage(), ref='human-commander-escalate-6730';
        D.inbox={feedback:[],notes:[{ref,state:'done',title:'正在處理中｜補位 2 位',note:'兩個都看過，可以送',ask:null,updatedAt:D.T0-60e3}],
            acks:[{ref,at:D.T0-160e3,title:'需要你處理：補位 2 位',plan:'Mac去處理',planAt:D.T0-160e3}]};
        D.computeAlerts(NOW);
        expect(D.ANSWERED).toEqual([expect.objectContaining({ref,title:'補位 2 位',plan:'Mac去處理',doneAt:D.T0-60e3,note:'兩個都看過，可以送'})]);
        expect(D.ALERTS.some(a=>a.ref===ref)).toBe(false);
        D.inbox.notes[0].updatedAt=D.T0-25*3600e3; D.computeAlerts(NOW);
        expect(D.ANSWERED).toEqual([]);
    });

    test('警示直接掛圖（12/21 Hank #350）：每則警示帶自己的圖，沒圖的舊警示是空陣列', async () => {
        const {D}=await loadPage();
        const img=(id,ref)=>({id,ref,filename:'after-'+id+'.webp',size:10,url:'/api/aihankapps/hub/alert-images/'+ref+'/'+id});
        D.inbox={feedback:[],notes:[
            {ref:'human-card748-uiux',state:'human',title:'注音碰邊框',note:'n',ask:'請看 before/after 定門檻'},
            {ref:'human-card749-plain',state:'human',title:'沒有圖的警示',note:'n',ask:'請決定'},
        ],alertImages:{'human-card748-uiux':[img(1,'human-card748-uiux'),img(2,'human-card748-uiux')]}};
        D.computeAlerts(NOW);
        const by=Object.fromEntries(D.ALERTS.map(a=>[a.ref,a]));
        expect(by['human-card748-uiux'].images.map(i=>i.id)).toEqual([1,2]);
        expect(by['human-card749-plain'].images).toEqual([]);
    });

    test('pending scam reports use a content-free info alert and resolved ones disappear', async () => {
        const {D}=await loadPage();
        D.inbox={feedback:[],notes:[
            {ref:'human-scam-report-fake-1',state:'auto',standalone:true,note:'回報編號：fake-1。'},
            {ref:'human-scam-report-fake-2',state:'done',standalone:true,note:'回報編號：fake-2。'},
            {ref:'human-unrelated-fake-3',state:'auto',standalone:true,note:'不相關分類。'},
        ]};
        D.computeAlerts(NOW);
        expect(D.ALERTS.filter(a=>a.id==='scam-report')).toEqual([
            expect.objectContaining({ref:'human-scam-report-fake-1',sev:'info',quote:null,detail:'回報編號：fake-1。'}),
        ]);
    });

    test('kids events section (#431): the page reads D.kidsEvents, the freshness row, and the unreadable alert', async () => {
        const page = await loadPage({});
        expect(page.D.kidsEvents.apps.chinesewords.totals.plays.today).toBe(12);
        expect(page.D.kidsEvents.apps.bpmf.hasData).toBe(false);
        expect(page.D.sourceRows().find(r => r.name === '兒童 App 遊玩量')).toMatchObject({ state: 'ok', note: '自 11/9 起' });
        const down = await loadPage({ pool: fakePool({ kidsRows: new Error('statement timeout') }) });
        expect(down.D.kidsEvents).toBeNull();
        expect(down.D.sourceRows().find(r => r.name === '兒童 App 遊玩量').state).toBe('crit');
        expect(down.D.ALERTS.filter(a => a.id === 'src-kidsEvents').map(a => a.title)).toEqual(['兒童 App 遊玩量讀不到']);
    });
    test('apps, metric windows and totals', async () => {
        const { D, calls, day } = await loadPage();
        expect(calls.slice(0, 3)).toEqual(['/api/aihankapps/hub/data', '/api/aihankapps/ops/catalog', '/api/aihankapps/ops/latest']);
        expect(D.APPS.map(a => [a.id, a.key, a.short, a.stage])).toEqual([['alpha', 'alpha', 'Alpha', 'live'], ['beta-project', 'com.example.beta', 'Beta', 'dev'], ['gamma', 'gamma', 'Gamma', 'live'],
            ['weesh', 'weesh', 'Wishlist.ai', 'live'], ['typeforge-twin-cities', 'typeforge-twin-cities', '雙城烽火', 'dev'], ['eclawbot', 'eclawbot', 'EClawbot', 'live'], ['dreambuddy', 'dreambuddy', '夢話夥伴', 'live']]);
        expect(Array.from(D.CATS)).toEqual(['遊戲', '工具', '社交', 'AI', '其他']);
        expect(D.today).toBe(day(TODAY));
        const alpha = [D.APP.alpha], all = D.APPS;
        // each metric ends on its own last complete day: the store report lags, live counters stop at yesterday
        expect(D.metricEnd('installs')).toBe(day('2026-10-27'));       // the earlier of Google (10/27) and Apple (10/29)
        expect(D.metricEnd('revenue')).toBe(day('2026-11-01'));
        expect(D.metricEnd('intro')).toBe(day('2026-11-09'));
        expect(D.metricEnd('listed')).toBe(day('2026-11-09'));
        expect(D.metricEnd('ctr')).toBe(day('2026-11-09'));
        // count: the known days add up; unknown days are not zero
        expect(D.total('installs', all, day('2026-10-21'), day('2026-10-28'))).toBe(6);
        expect(Array.from(D.series('installs', alpha, day('2026-10-24'), 1, 4))).toEqual([null, 2, 3, 1]);
        expect(Array.from(D.platSeries('installs', alpha, 'android', day('2026-10-24'), 1, 4))).toEqual([null, 2, null, 1]);
        expect(Array.from(D.platSeries('installs', alpha, 'ios', day('2026-10-24'), 1, 4))).toEqual([null, null, 3, null]);
        expect(Array.from(D.platSeries('revenue', alpha, 'ios', day('2026-10-24'), 1, 2))).toEqual([null, null]);
        expect(D.total('installs', [D.APP.gamma], day('2026-10-21'), day('2026-10-28'))).toBeNull();
        expect(D.coverage('installs', alpha, day('2026-10-21'), day('2026-10-28'))).toEqual({ known: 3, days: 7 });
        expect(D.total('revenue', all, day('2026-10-26'), day('2026-11-02'))).toBeCloseTo(0.1235);
        // ratio: store clicks over introduction views; no views, no ratio
        expect(D.total('ctr', alpha, day('2026-11-08'), day('2026-11-10'))).toBe(25);
        expect(D.total('ctr', [D.APP.gamma], day('2026-11-08'), day('2026-11-10'))).toBeNull();
        // weekly buckets
        expect(Array.from(D.series('intro', all, day('2026-10-27'), 7, 2))).toEqual([null, 4]);
        // level: each source is averaged over the days it has, then added — EClawbot's later start does not dilute it
        expect(D.total('active', all, day('2026-11-09'), day('2026-11-11'))).toBe(1.5 + 1 + 6);      // plus the imported count for alpha, known for one of the two days
        expect(D.todayValue('eclawMessages', 'eclawbot')).toBe(7);
        expect(D.siteViews(day('2026-11-01'), day('2026-11-10'))).toBe(5);
        expect(D.rawSum('dreamTurns', 'dreambuddy', day('2026-11-01'), day('2026-11-10'))).toBe(5);
        expect(D.hasData('installs', D.APP.alpha)).toBe(true);
        expect(D.hasData('installs', D.APP.gamma)).toBe(false);
        expect(D.metricsFor(D.APP.alpha)).toEqual(['installs', 'revenue', 'intro', 'clicks', 'ctr', 'active']);
        // 看板卡 1613：商店點擊含不經介紹頁的點擊、可以超過 100，不是百分比；
        // 寫成每 100 次介紹瀏覽點幾次，兩期分母都太小時變化寫次數太少、不標紅（dir 0）
        expect(D.METRICS.ctr.name).toContain('每100次介紹瀏覽');
        expect(D.METRICS.ctr.fmt).not.toBe('pct1');
        expect(D.METRICS.ctr.pct).toBeFalsy();
        expect(D.delta('ctr', 233.3, 50, 3, 2)).toEqual({ v: 0, dir: 0, text: '次數太少' });
        expect(D.delta('ctr', 30, 50, 100, 100)).toEqual({ v: -20, dir: -1, text: '20.0 次' });
        expect(D.delta('ctr', 30, 50, 100, 3).text).toBe('20.0 次');
        // 看板卡 1626：非 per100 指標前後原始數值絕對值都不到 30 時寫灰字「數字太小」
        // （dir 0，不標紅也不標綠）；任一邊達 30 照舊百分比。金額、日均一併適用。
        expect(D.delta('installs', 1, 29)).toEqual({ v: 0, dir: 0, text: '數字太小' });
        expect(D.delta('installs', 29, 1)).toEqual({ v: 0, dir: 0, text: '數字太小' });
        expect(D.delta('installs', 0, 0)).toEqual({ v: 0, dir: 0, text: '數字太小' });
        expect(D.delta('revenue', 1, 29)).toEqual({ v: 0, dir: 0, text: '數字太小' });
        expect(D.delta('active', 1, 29)).toEqual({ v: 0, dir: 0, text: '數字太小' });
        expect(D.delta('installs', 1, 30)).toEqual({ v: -96.66666666666667, dir: -1, text: '96.7%' });
        expect(D.delta('installs', 30, 1)).toEqual({ v: 2900, dir: 1, text: '2900.0%' });
        expect(D.delta('installs', 29, 30).dir).toBe(-1);
        expect(D.delta('installs', 29, 30).text).toBe('3.3%');
        expect(D.anyData('crashes')).toBe(false);
    });

    test('the side list puts the most installed app first: all the days the answer has, then new users, then the catalog order', async () => {
        const { D, day } = await loadPage();
        expect(D.histStart).toBe(day(START));
        D.RAW.googleInstalls.gamma = { o: D.histStart, v: [4, null, 5] };              // the first day of the history counts too
        D.RAW.appleDownloads.dreambuddy = { o: day('2026-10-01'), v: [0] };            // known to be zero: above the apps the stores know nothing about
        const order = D.byInstalls();
        expect(order.map(r => [r.app.id, r.installs, r.users])).toEqual([
            ['gamma', 9, null], ['alpha', 6, null], ['dreambuddy', 0, null],
            ['eclawbot', null, 2],                                                        // no store numbers, but new accounts
            ['beta-project', null, null], ['weesh', null, null], ['typeforge-twin-cities', null, null]]);
        expect(D.APPS.map(a => a.id)).toEqual(['alpha', 'beta-project', 'gamma', 'weesh', 'typeforge-twin-cities', 'eclawbot', 'dreambuddy']);   // every other list keeps the catalog order
    });

    test('the APP table sorts like the side list by default, and breaks ties in any other column the same way', async () => {
        const { D } = await loadPage();
        D.RAW.googleInstalls.gamma = { o: D.histStart, v: [4, null, 5] };
        D.RAW.appleDownloads.dreambuddy = { o: D.histStart, v: [0] };
        const side = D.byInstalls().map(r => r.app.id);
        const rows = () => D.APPS.map((a, i) => ({ a: a, state: i % 2 ? 'ok' : 'dev', revenue: a.id === 'weesh' ? 3 : a.id === 'alpha' ? null : 1 }));
        const ids = (key, dir) => D.sortAppRows(rows(), key, dir).map(r => r.a.id);
        expect(ids('allInstalls', -1)).toEqual(side);
        expect(ids('allInstalls', 1)).toEqual(side.slice().reverse());
        // revenue: the most first, equal amounts in the side list's order, no figure at the bottom
        const ones = side.filter(id => id !== 'weesh' && id !== 'alpha');
        expect(ids('revenue', -1)).toEqual(['weesh'].concat(ones, ['alpha']));
        expect(ids('revenue', 1)).toEqual(ones.concat(['weesh', 'alpha']));
        // state: the worst first, apps in the same state in the side list's order
        const byState = D.sortAppRows(rows(), 'state', 1);
        expect(byState.map(r => r.state)).toEqual(byState.map(r => r.state).slice().sort((x, y) => ({ ok: 0, dev: 1 })[x] - ({ ok: 0, dev: 1 })[y]));
        for (const st of ['ok', 'dev']) expect(byState.filter(r => r.state === st).map(r => r.a.id)).toEqual(side.filter(id => rows().find(r => r.a.id === id).state === st));
    });

    test('operations data joins the daily series, and only Wishlist listings carry a target', async () => {
        const { D, day } = await loadPage();
        expect(D.total('listed', D.APPS, day('2026-11-08'), day('2026-11-10'))).toBe(80);
        expect(D.total('aiwork', [D.APP.weesh], day('2026-11-09'), day('2026-11-10'))).toBe(7);
        expect(D.total('aiwork', D.APPS, day('2026-11-09'), day('2026-11-10'))).toBe(7);     // the Timehut worker has no app in this catalog
        expect(D.target('listed', D.APPS, day('2026-11-08'), day('2026-11-10'))).toBe(100 * 24 * 2);
        expect(D.target('listed', [D.APP.alpha], day('2026-11-08'), day('2026-11-10'))).toBeNull();
        expect(D.target('installs', D.APPS, day('2026-11-08'), day('2026-11-10'))).toBeNull();
        expect(D.ops.workers.map(w => [w.id, w.app])).toEqual([['wishlist-retail', 'weesh'], ['minimax-runtime', null]]);
        expect(D.ops.recent.listed.filter(v => v != null)).toEqual([6]);
        expect(D.ops.recent.cpu.filter(v => v != null)).toEqual([60]);                       // two readings in one hour: their mean
        expect(Array.from(D.bucketize([[0, 1], [10, 2], [25, 5], [99, 9]], 0, 20, 2, 'count'))).toEqual([3, 5]);
    });

    test('a previous period is compared only when every source was already recording through all of it', async () => {
        const { D, day } = await loadPage();
        expect(D.compareStart('intro')).toBe(day('2026-11-08'));
        expect(D.comparable('intro', day('2026-11-08'))).toBe(true);
        expect(D.comparable('intro', day('2026-11-07'))).toBe(false);
        expect(D.compareStart('installs')).toBe(day('2026-10-26'));       // the later of the two stores' first days
        expect(D.compareStart('ctr')).toBe(day('2026-11-08'));
        expect(D.comparable('crashes', day('2026-11-08'))).toBe(false);   // no data at all
    });

    test('a one-off CPU freshness blip is not ops-stale; CPU samples stopped for 10 minutes are', async () => {
        const at = Date.parse('2026-11-05T00:00:00Z');
        const page = async cpu => (await loadPage({ at, latest: { success: true, status: { workers: [] }, listing: null, chatPending: { pendingCount: 0 },
            workTotals: { totals: {} }, cpuFreshness: cpu, updatedAt: { latestStatus: new Date(at - 60000).toISOString() } } })).D;
        const stale = D => { D.computeAlerts(at); return D.ALERTS.filter(a => a.id === 'ops-stale'); };
        // 12/13 11:27: the sampler was 30 s behind at the one moment the monitor was asked; readings kept coming.
        expect(stale(await page({ dataFresh: false, checkedAt: at, latestObservedAt: at - 30000 }))).toEqual([]);
        const stopped = stale(await page({ dataFresh: false, checkedAt: at, latestObservedAt: at - 15 * 60000 }));
        expect(stopped).toHaveLength(1);
        expect(stopped[0].text || stopped[0].detail || JSON.stringify(stopped[0])).toContain('CPU 取樣停在 15 分鐘前');
        expect(stale(await page({ dataFresh: false }))).toHaveLength(1);      // no sample time at all still counts
        expect(stale(await page({ dataFresh: true, checkedAt: at, latestObservedAt: at - 1000 }))).toEqual([]);
    });

    test('alerts come from the numbers and clear with them', async () => {
        const quiet = await loadPage();
        quiet.D.computeAlerts(NOW);
        expect(quiet.D.ALERTS.map(a => a.id)).toEqual(['store-stale']);    // the fixture report is eight days old
        quiet.D.computeAlerts(Date.parse('2026-11-05T00:00:00Z'));
        expect(quiet.D.ALERTS).toEqual([]);
        expect(quiet.D.appState(quiet.D.APP.weesh)).toBe('live');
        expect(quiet.D.appState(quiet.D.APP['beta-project'])).toBe('dev');

        jest.spyOn(console, 'error').mockImplementation(() => {});
        const noisy = await loadPage({ pool: fakePool({ chat: new Error('down') }), latest: { success: true,
            status: { workers: [{ id: 'wishlist-retail', name: 'Wishlist 查價', health: 'healthy', processOnline: false }, { id: 'timehut-mcode', name: '人物比對', health: 'degraded', processOnline: true }] },
            listing: { perHour24h: 40, targetPerHour: 100 }, chatPending: { pendingCount: 2, observedAt: NOW - 1000 }, cpuFreshness: { dataFresh: false },
            updatedAt: { latestStatus: new Date(NOW - 45 * 60000).toISOString() } } });
        noisy.D.latest.rating.alpha.value = 3.2;
        noisy.D.computeAlerts(Date.parse('2026-11-05T00:00:00Z'));
        expect(noisy.D.ALERTS.map(a => [a.id, a.sev, a.app])).toEqual([['src-eclawChat', 'crit', null], ['worker-off-wishlist-retail', 'crit', 'weesh'], ['worker-bad-timehut-mcode', 'warn', 'timehut'],
            ['ops-stale', 'warn', null], ['listing-rate', 'warn', 'weesh'], ['chat-pending', 'info', 'weesh'], ['rating-alpha', 'warn', 'alpha']]);
        expect(noisy.D.appState(noisy.D.APP.weesh)).toBe('crit');
        expect(noisy.D.appState(noisy.D.APP.alpha)).toBe('warn');
        expect(noisy.D.RULES).toHaveLength(31);
    });

    // 2026-12-23 (Hank「Agent 動態 為何沒有同步最新的代理數量 必須走長期方案的修復方式」): from 12/22 the collector left Muses
    // out of every snapshot and only its log said so. Should it ever have to again, the hub says so where Hank looks.
    test('Agent 動態: Muses the collector had to leave out raise an alert; a whole snapshot raises none', async () => {
        const { D } = await loadPage();
        const at = NOW + 60000;
        D.computeAlerts(at);
        const base = D.ALERTS.map(a => a.id);
        expect(base).not.toContain('agents-left');
        const imports = D.sources.imports;
        imports.collectors = imports.collectors || {};
        const snap = { v: 1, asOf: NOW, nodes: [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' }], links: [], events: [] };
        imports.collectors.agents = { collectedAt: NOW - 60000, importedAt: NOW - 50000, agents: snap };
        D.computeAlerts(at);
        expect(D.ALERTS.map(a => a.id)).toEqual(base);
        imports.collectors.agents = { ...imports.collectors.agents, agents: { ...snap, left: { agents: 2 } } };
        D.computeAlerts(at);
        const alert = D.ALERTS.find(a => a.id === 'agents-left');
        expect(alert).toMatchObject({ sev: 'warn', title: 'Agent 動態少畫了 2 個 Muse', rule: 'Agent 動態少畫了 Muse', go: 'agents', since: NOW - 60000, basis: { left: 2, nodes: 1, collectedAt: NOW - 60000 } });
        expect(alert.detail).toContain('地圖、總覽人數和總電量都少算了他們');
        expect(D.RULES.map(r => r[0])).toContain(alert.rule);
    });

    test('拾光 upload quota and refusals (server 1.0.126): full or nearly full accounts and refusals that need a look raise alerts; transient or old ones do not', async () => {
        const page = await loadPage();
        const M = 60000, H = 60 * M, GB = 1024 ** 3, TB = 1024 ** 4;
        const u = (name, quota, refusals) => ({ v: 1, name, quota, refusals });
        const q = stored => ({ stored, items: 10, pending: 0, pendingBytes: 0, limit: TB, limitItems: 1000000, limitPending: 50 });
        const rf = (today, codes) => ({ today: { count: today, bytes: 0 }, week: { count: codes.reduce((a, c) => a + c[1], 0), bytes: 0 }, month: { count: 0, bytes: 0 }, lastAt: Math.max(0, ...codes.map(c => c[3])), lastCode: codes[0] ? codes[0][0] : null, codes, days: [] });
        page.D.latest.facts.timehut = {
            thUsersMeta: { v: 1, users: 7 },
            thUseraaaaaaaaaa: u('將滿', q(0.92 * TB), rf(0, [])),
            thUserbbbbbbbbbb: u('已滿', q(2 * GB), rf(40, [['ACCOUNT_STORAGE_FULL', 40, 9000, NOW - 30 * M]])),
            thUsercccccccccc: u('換內容', q(GB), rf(2, [['UPLOAD_IDENTITY_CHANGED', 2, 10, NOW - 10 * M]])),
            thUserdddddddddd: u('三小時前', q(GB), rf(0, [['UPLOAD_IDENTITY_CHANGED', 3, 10, NOW - 3 * H]])),
            thUsereeeeeeeeee: u('斷線', q(GB), rf(100, [['CLIENT_ABORTED', 100, 0, NOW - 5 * M]])),
            thUserffffffffff: u('伺服器忙', q(GB), rf(25, [['ACCOUNT_PENDING_ITEMS', 25, 50, NOW - 20 * M]])),
            thUser0000000000: u('偶爾忙', q(GB), rf(5, [['ACCOUNT_PENDING_ITEMS', 5, 50, NOW - 20 * M]])),
            thUserXYZ: u('壞的', q(TB), rf(9, [['ACCOUNT_STORAGE_FULL', 9, 0, NOW]]))
        };
        page.D.computeAlerts(NOW);
        const th = page.D.ALERTS.filter(a => /^th-/.test(a.id));
        expect(th.map(a => [a.id, a.sev, a.app])).toEqual([['th-full-aaaaaaaaaa', 'warn', 'timehut'], ['th-full-bbbbbbbbbb', 'crit', 'timehut'],
            ['th-refused-cccccccccc', 'warn', 'timehut'], ['th-refused-ffffffffff', 'warn', 'timehut']]);
        expect(th[0].title).toBe('將滿 的拾光雲端空間用了 92%');
        expect(th[1]).toMatchObject({ title: '已滿 的拾光帳號已滿，上傳被拒收', rule: '拾光帳號空間快滿', since: NOW - 30 * M });
        expect(th[2]).toMatchObject({ title: '換內容 的上傳被伺服器拒收：同一筆上傳換了內容', rule: '拾光上傳被伺服器拒收', since: NOW - 10 * M });
        expect(th[2].detail).toContain('[upload-refusal] UPLOAD_IDENTITY_CHANGED account=cccccccccc');
        expect(th[2].ref).toMatch(/^th-refused-cccccccccc\.UPLOAD_IDENTITY_CHANGED/);
        expect(th[3].detail).toContain('現行 App 不會自己重試');
        expect(th[2].basis.recentCodes).toEqual([{ code: 'UPLOAD_IDENTITY_CHANGED', kind: 'stuck', count7d: 2, lastAt: NOW - 10 * M }]);
        expect(page.D.mutable(th[2])).toBe(true);
        expect([page.D.refusalText('SERVER_DISK_LOW'), page.D.refusalKind('CLIENT_ABORTED'), page.D.refusalKind('SOMETHING_NEW'), page.D.refusalText('SOMETHING_NEW')]).toEqual(['伺服器硬碟剩餘空間不足', 'net', 'stuck', 'SOMETHING_NEW']);
        delete page.D.latest.facts.timehut;
        page.D.computeAlerts(NOW);
        expect(page.D.ALERTS.filter(a => /^th-/.test(a.id))).toEqual([]);   // an older server (no quota / refusals) raises nothing
    });

    test('浪浪地圖每日違規 (smDaily): each item over its threshold raises one stray-map alert carrying the reading time; zero, stale or foreign facts raise nothing', async () => {
        const page = await loadPage(), H = 3600000, READ = NOW - 2 * H;
        const reports = { spam: 2, obscene: 0, abuse: 1, threat: 0, hate: 0, unsafe_location: 0, incorrect: 0, privacy: 1, other: 3 };
        const daily = over => Object.assign({ v: 1, asOf: READ, since: READ - 24 * H, source: 'stray-map-daily', observedAt: READ,
            posts: { animals: 30, animalsDeleted: 1, sightings: 4 }, reports, reportsUnlisted: 1, photos: { pending: 5, pendingOver24h: 2, held: 3, heldOver24h: 1, rejected24h: 7, macRejected24h: 4 },
            heavy: { devices: 1, threshold: 10, agentDevices: 1 }, duplicates: { groups: 2, records: 5, radiusM: 50, capped: false } }, over);
        const sm = () => page.D.ALERTS.filter(a => /^sm-/.test(a.id));
        page.D.latest.facts = Object.assign({}, page.D.latest.facts, { 'stray-map': { smDaily: daily() } });
        page.D.computeAlerts(NOW);
        expect(sm().map(a => [a.id, a.sev, a.app, a.rule])).toEqual([
            ['sm-report-severe', 'crit', 'stray-map', '浪浪地圖嚴重檢舉'], ['sm-report', 'warn', 'stray-map', '浪浪地圖檢舉'],
            ['sm-photo-rejected', 'warn', 'stray-map', '浪浪地圖照片沒通過審核'], ['sm-photo-mac-rejected', 'warn', 'stray-map', '浪浪地圖 Mac 可能判錯'],
            ['sm-photo-backlog', 'warn', 'stray-map', '浪浪地圖照片自動審核卡住'], ['sm-photo-held', 'warn', 'stray-map', '浪浪地圖照片等 Mac 判斷超過一天'],
            ['sm-heavy', 'warn', 'stray-map', '浪浪地圖大量張貼'], ['sm-duplicates', 'info', 'stray-map', '浪浪地圖疑似重複標記']]);
        expect(sm()[0]).toMatchObject({ title: '浪浪地圖有 2 件嚴重檢舉', since: READ - 24 * H });
        expect(sm()[0].detail).toContain('騷擾／虐待 1 件、隱私問題 1 件');
        expect(sm()[1].detail).toContain('其中 1 件的理由不在 App 的九種裡');
        // the Mac's own verdicts are not sent for a second look; past 3 a day the Mac may be misjudging (2026-12-14)
        expect(sm()[2]).toMatchObject({ title: '浪浪地圖有 3 張照片沒通過審核', basis: { rejected24h: 7, macRejected24h: 4, asOf: READ } });
        expect(sm()[2].detail).toContain('前 24 小時被人工審核或自動審核判定沒通過（Mac 判斷是色情的不算在這裡）');
        expect(sm()[2].detail).not.toContain('自動判定可能誤判');
        expect(sm()[3]).toMatchObject({ title: '浪浪地圖有 4 張照片被 Mac 判斷是色情' });
        expect(sm()[3].detail).toContain('Mac 判斷是色情、沒通過的照片有 4 張，超過 3 張，Mac 可能判錯了');
        expect(sm()[3].detail).toContain('在浪浪地圖頁的「照片審核」→「沒通過」看 Mac 寫的理由');
        // stuck automatic checks and photos left for Hank are told apart (2026-12-13)
        expect(sm()[4]).toMatchObject({ title: '浪浪地圖有 2 張照片超過一天沒有自動審核結果' });
        expect(sm()[4].detail).toContain('自動審核可能卡住');
        expect(sm()[5]).toMatchObject({ title: '浪浪地圖有 1 張照片等 Mac 判斷超過一天' });
        expect(sm()[5].detail).toContain('疑似色情的照片交給 Mac 判斷，平常幾分鐘內就會通過或不通過。現在等 Mac 判斷的有 3 張，其中 1 張超過一天，Mac 判斷可能卡住。');
        expect(sm()[5].detail).toContain('也可以在浪浪地圖頁的「照片審核」→「待審」直接決定');
        expect(sm()[5].detail).not.toContain('等你');
        expect(sm()[6].detail).toContain('agent 通報工具的裝置（1 個）不算');
        const held = { pending: 5, pendingOver24h: 2, held: 3, heldOver24h: 1 };
        const photoAlerts = photos => {
            page.D.latest.facts['stray-map'] = { smDaily: daily({ photos: { ...held, ...photos } }) };
            page.D.computeAlerts(NOW);
            return sm().filter(a => /^sm-photo-(mac-)?rejected$/.test(a.id)).map(a => a.title);
        };
        expect(photoAlerts({ rejected24h: 3, macRejected24h: 3 })).toEqual([]);
        expect(photoAlerts({ rejected24h: 5, macRejected24h: 3 })).toEqual(['浪浪地圖有 2 張照片沒通過審核']);
        expect(photoAlerts({ rejected24h: 4, macRejected24h: 4 })).toEqual(['浪浪地圖有 4 張照片被 Mac 判斷是色情']);
        expect(photoAlerts({ rejected24h: 0, macRejected24h: 0 })).toEqual([]);
        // a reading from before the split counts them all, as before
        expect(photoAlerts({ rejected24h: 3 })).toEqual(['浪浪地圖有 3 張照片沒通過審核']);
        expect(sm().find(a => a.id === 'sm-photo-rejected').basis).toEqual({ rejected24h: 3, asOf: READ });
        // photos left for Hank today raise nothing yet; nor does a reading from a collector before held was counted
        for (const photos of [{ pending: 5, pendingOver24h: 2, held: 3, heldOver24h: 0, rejected24h: 3 }, { pending: 5, pendingOver24h: 2, rejected24h: 3 }]) {
            page.D.latest.facts['stray-map'] = { smDaily: daily({ photos }) };
            page.D.computeAlerts(NOW);
            expect(sm().map(a => a.id)).not.toContain('sm-photo-held');
            expect(sm().map(a => a.id)).toContain('sm-photo-backlog');
        }
        expect(sm()[0].ref).toBe(page.D.alertRef('sm-report-severe', null, READ));      // the next day's reading is a new notification
        expect(JSON.stringify(sm().map(a => a.basis))).not.toMatch(/device_?id|"location"|"lat|"lng|url|description/i);
        const zero = { reports: { spam: 0, obscene: 0, abuse: 0, threat: 0, hate: 0, unsafe_location: 0, incorrect: 0, privacy: 0, other: 0 }, reportsUnlisted: 0,
            photos: { pending: 4, pendingOver24h: 0, held: 2, heldOver24h: 0, rejected24h: 0, macRejected24h: 0 }, heavy: { devices: 0, threshold: 10, agentDevices: 2 }, duplicates: { groups: 0, records: 0, radiusM: 50, capped: false } };
        for (const f of [daily(zero), daily({ asOf: NOW - 49 * H }), daily({ source: 'stray-map' }), daily({ v: 2 })]) {
            page.D.latest.facts['stray-map'] = { smDaily: f };
            page.D.computeAlerts(NOW);
            expect(sm()).toEqual([]);
        }
        expect(page.D.RULES.slice(-10, -2).map(r => r[3])).toEqual(['crit', 'warn', 'warn', 'warn', 'warn', 'info', 'warn', 'warn']);
    });

    test('拾光 LINE inbox (server 1.0.118 fields): photos waiting over an hour and photos the flow cannot move raise alerts; fresh, missing or older data does not', async () => {
        const page = await loadPage();
        const M = 60000, H = 60 * M, READ = NOW - 5 * M;
        const u = (name, line) => ({ v: 1, name, line });
        const l = (stages, reasons, oldestWaitingAt) => ({ received: Object.values(stages).reduce((a, n) => a + n, 0), stages, reasons, oldestWaitingAt, lastReceivedAt: READ - 30 * M, days: [] });
        page.D.latest.facts.timehut = {
            thUsersMeta: { v: 1, users: 12, asOf: new Date(READ).toISOString() },
            thUseraaaaaaaaaa: u('等很久', l({ recognition_queued: 4, downloading: 1, uploaded: 10 }, { RECOGNITION_QUEUED: 4, RECEIVER_LEASED: 1, UPLOAD_COMPLETED: 10 }, READ - (2 * H + 10 * M))),
            thUserbbbbbbbbbb: u('等半天', l({ recognition_queued: 2 }, { RECOGNITION_QUEUED: 2 }, READ - 7 * H)),
            thUsercccccccccc: u('剛收到', l({ recognition_queued: 3 }, { RECOGNITION_QUEUED: 3 }, READ - 20 * M)),
            thUserdddddddddd: u('沒設定', l({ blocked: 3 }, { MATCH_NOT_CONFIGURED: 3 }, null)),
            thUsereeeeeeeeee: u('設定過', l({ blocked: 2, uploaded: 5, excluded: 1, recognition_queued: 1 }, { MATCH_NOT_CONFIGURED: 2, UPLOAD_COMPLETED: 5, MATCH_NO_PERSON: 1, RECOGNITION_QUEUED: 1 }, READ - 10 * M)),
            thUserffffffffff: u('兩種原因', l({ blocked: 3 }, { UNSUPPORTED_MEDIA: 1, RECOGNITION_UNCERTAIN: 2 }, null)),
            thUser1111111111: u('新原因', l({ blocked: 1 }, { SOMETHING_NEW: 1 }, null)),
            thUser2222222222: u('舊伺服器', null),
            thUser3333333333: u('沒有時間', l({ recognition_queued: 5 }, { RECOGNITION_QUEUED: 5 }, null)),
            thUser4444444444: u('沒有階段', { received: 3 }),
            thUser5555555555: u('沒卡住', l({ uploaded: 2 }, { MATCH_NOT_CONFIGURED: 1, UPLOAD_COMPLETED: 2 }, null)),
            thUser6666666666: u('處理完', l({ uploaded: 4, excluded: 2 }, { UPLOAD_COMPLETED: 4, MATCH_NO_PERSON: 2 }, null))
        };
        page.D.computeAlerts(NOW);
        const th = page.D.ALERTS.filter(a => /^th-line-/.test(a.id)), by = Object.fromEntries(th.map(a => [a.ref, a]));
        expect(th.map(a => [a.ref, a.sev, a.app, a.rule])).toEqual([
            ['th-line-blocked-1111111111.BLOCKED', 'warn', 'timehut', '拾光 LINE 收件無法處理'],
            ['th-line-stuck-aaaaaaaaaa', 'warn', 'timehut', '拾光 LINE 收件卡住'],
            ['th-line-stuck-bbbbbbbbbb', 'crit', 'timehut', '拾光 LINE 收件卡住'],                    // six hours or more is severe
            ['th-line-blocked-dddddddddd.MATCH_NOT_CONFIGURED', 'warn', 'timehut', '拾光 LINE 收件無法處理'],
            ['th-line-blocked-eeeeeeeeee.MATCH_NOT_CONFIGURED', 'warn', 'timehut', '拾光 LINE 收件無法處理'],
            ['th-line-blocked-ffffffffff.RECOGNITION_UNCERTAIN', 'warn', 'timehut', '拾光 LINE 收件無法處理'], // one alert per reason, most photos first
            ['th-line-blocked-ffffffffff.UNSUPPORTED_MEDIA', 'warn', 'timehut', '拾光 LINE 收件無法處理']]);
        // stuck: how many, since when, at which steps; measured at the reading's time; other stuck accounts point at the whole flow
        const stuck = by['th-line-stuck-aaaaaaaaaa'];
        expect(stuck).toMatchObject({ id: 'th-line-stuck-aaaaaaaaaa', title: '等很久 的 LINE 收件卡住：5 張等了 2 小時 10 分', since: READ - (2 * H + 10 * M), go: 'live' });
        expect(stuck.detail).toContain('有 5 張 LINE 照片還在收件流程裡（排隊辨識 4、從 LINE 下載中 1），最久的一張從 11/10 18:45 等到讀數時間 11/10 20:55');
        expect(stuck.detail).toContain('辨識 worker 或伺服器的收件流程停了；另有 1 個帳號也卡住');
        expect(stuck.basis).toEqual({ user: 'aaaaaaaaaa', waiting: 5, waitingStages: { downloading: 1, recognition_queued: 4 }, oldestWaitingAt: READ - (2 * H + 10 * M), readAt: READ, waitedMinutes: 130,
            accountsStuck: 2, reasons: { RECOGNITION_QUEUED: 4, RECEIVER_LEASED: 1, UPLOAD_COMPLETED: 10 } });
        expect(by['th-line-stuck-bbbbbbbbbb'].title).toBe('等半天 的 LINE 收件卡住：2 張等了 7 小時');
        // blocked: the photos will not move; setup or a broken flow; the same reason on another account says "broken flow"
        const unset = by['th-line-blocked-dddddddddd.MATCH_NOT_CONFIGURED'];
        expect(unset).toMatchObject({ id: 'th-line-blocked-dddddddddd', title: '沒設定 的 LINE 照片無法處理：收件相簿沒有參考對象，也沒開直接上傳', since: null });
        expect(unset.detail).toBe('有 3 張 LINE 照片停在這裡，不會自己往下走、也不會進相簿。可能是用戶還沒設定完（要幫他設定），也可能是流程壞了（用戶其實設定好了）：請查這個帳號收件相簿的參考對象與直接上傳設定。另有 1 個帳號也是同樣原因，比較像是流程壞了。');
        expect(unset.basis).toMatchObject({ user: 'dddddddddd', reason: 'MATCH_NOT_CONFIGURED', kind: 'setup', count: 3, blocked: 3, received: 3, processedBefore: 0, accountsSameReason: 2, readAt: READ });
        expect(by['th-line-blocked-eeeeeeeeee.MATCH_NOT_CONFIGURED'].detail).toContain('這個帳號之前有 6 張 LINE 照片處理完。');
        expect(by['th-line-blocked-ffffffffff.RECOGNITION_UNCERTAIN']).toMatchObject({ title: '兩種原因 的 LINE 照片無法處理：辨識結果不確定，等人確認', basis: { kind: 'review', count: 2, blocked: 3 } });
        expect(by['th-line-blocked-ffffffffff.UNSUPPORTED_MEDIA'].basis.kind).toBe('media');
        expect(by['th-line-blocked-1111111111.BLOCKED']).toMatchObject({ title: '新原因 的 LINE 照片無法處理：原因中樞還不認得', basis: { kind: 'unknown', count: 1, reasons: { SOMETHING_NEW: 1 } } });
        expect(page.D.mutable(unset)).toBe(true);
        expect([page.D.lineBlockedKind('PROVIDER_NOT_CONNECTED'), page.D.lineBlockedKind('REFERENCES_NOT_READY'), page.D.lineBlockedText('COLLECTION_NOT_CONFIGURED')]).toEqual(['system', 'setup', '收件相簿沒有設定']);
        // a stale reading does not age by itself: 30 minutes at reading time stays 30 minutes even three hours later ...
        const t = page.D.latest.facts.timehut;
        page.D.latest.facts.timehut = { thUsersMeta: { v: 1, users: 1, asOf: new Date(NOW - 3 * H).toISOString() }, thUseraaaaaaaaaa: u('舊讀數', l({ recognition_queued: 2 }, { RECOGNITION_QUEUED: 2 }, NOW - 3 * H - 30 * M)) };
        page.D.computeAlerts(NOW);
        expect(page.D.ALERTS.filter(a => /^th-line-/.test(a.id))).toEqual([]);
        // ... and a reading without its time is measured against now
        delete page.D.latest.facts.timehut.thUsersMeta.asOf;
        page.D.computeAlerts(NOW);
        expect(page.D.ALERTS.filter(a => /^th-line-/.test(a.id)).map(a => [a.ref, a.basis.waitedMinutes])).toEqual([['th-line-stuck-aaaaaaaaaa', 210]]);
        // once the photos move on, the alerts are gone
        t.thUseraaaaaaaaaa.line.stages = { uploaded: 15 };
        t.thUserbbbbbbbbbb.line = null;
        t.thUserdddddddddd.line.stages = { recognition_queued: 3 };
        page.D.latest.facts.timehut = t;
        page.D.computeAlerts(NOW);
        expect(page.D.ALERTS.filter(a => /^th-line-/.test(a.id)).map(a => a.ref)).toEqual(['th-line-blocked-1111111111.BLOCKED', 'th-line-blocked-eeeeeeeeee.MATCH_NOT_CONFIGURED',
            'th-line-blocked-ffffffffff.RECOGNITION_UNCERTAIN', 'th-line-blocked-ffffffffff.UNSUPPORTED_MEDIA']);
        expect(page.D.ALERTS.find(a => a.ref === 'th-line-blocked-eeeeeeeeee.MATCH_NOT_CONFIGURED').detail).not.toContain('另有');
    });

    test('拾光 LINE inbox: photos that failed (download or import) raise one alert per reason; retrying downloads and older data do not', async () => {
        // 2026-12-07: two LINE videos sat in "failed" for days and only showed as a hint on the 拾光 page, so the schedule never saw them
        const page = await loadPage();
        const M = 60000, READ = NOW - 5 * M;
        const u = (name, line) => ({ v: 1, name, line });
        const l = (stages, reasons) => ({ received: Object.values(stages).reduce((a, n) => a + n, 0), stages, reasons, oldestWaitingAt: null, lastReceivedAt: READ - 30 * M, days: [] });
        page.D.latest.facts.timehut = {
            thUsersMeta: { v: 1, users: 6, asOf: new Date(READ).toISOString() },
            thUseraaaaaaaaaa: u('下載失敗', l({ failed: 2, uploaded: 16 }, { ITEM_DOWNLOAD_FAILED: 2, UPLOAD_COMPLETED: 16 })),
            thUserbbbbbbbbbb: u('兩種失敗', l({ failed: 3 }, { ITEM_DOWNLOAD_FAILED: 1, IMPORT_FAILED: 2 })),
            thUsercccccccccc: u('新原因', l({ failed: 1 }, { SOMETHING_NEW: 1 })),
            thUserdddddddddd: u('重試中', l({ download_queued: 2, uploaded: 3 }, { ITEM_DOWNLOAD_RETRYING: 2, UPLOAD_COMPLETED: 3 })),
            thUsereeeeeeeeee: u('舊伺服器', null),
            thUserffffffffff: u('都好', l({ uploaded: 4 }, { UPLOAD_COMPLETED: 4 }))
        };
        page.D.computeAlerts(NOW);
        const th = page.D.ALERTS.filter(a => /^th-line-/.test(a.id)), by = Object.fromEntries(th.map(a => [a.ref, a]));
        expect(th.map(a => [a.ref, a.sev, a.app, a.rule])).toEqual([
            ['th-line-failed-aaaaaaaaaa.ITEM_DOWNLOAD_FAILED', 'warn', 'timehut', '拾光 LINE 收件失敗'],
            ['th-line-failed-bbbbbbbbbb.IMPORT_FAILED', 'warn', 'timehut', '拾光 LINE 收件失敗'],          // most photos first
            ['th-line-failed-bbbbbbbbbb.ITEM_DOWNLOAD_FAILED', 'warn', 'timehut', '拾光 LINE 收件失敗'],
            ['th-line-failed-cccccccccc.FAILED', 'warn', 'timehut', '拾光 LINE 收件失敗']]);
        const dl = by['th-line-failed-aaaaaaaaaa.ITEM_DOWNLOAD_FAILED'];
        expect(dl).toMatchObject({ id: 'th-line-failed-aaaaaaaaaa', title: '下載失敗 的 LINE 照片處理失敗：從 LINE 下載失敗', since: null });
        expect(dl.detail).toContain('有 2 張 LINE 照片停在「失敗」，不會自己往下走、也不會進相簿。從 LINE 拿檔案沒成功');
        expect(dl.detail).toContain('LINE 只保留檔案一段時間，還拿得到就救得回來');
        expect(dl.detail).toContain('這個帳號有 16 張 LINE 照片處理完。');
        expect(dl.basis).toEqual({ user: 'aaaaaaaaaa', reason: 'ITEM_DOWNLOAD_FAILED', kind: 'download', count: 2, failed: 2, received: 18, processedBefore: 16,
            lastReceivedAt: READ - 30 * M, readAt: READ, reasons: { ITEM_DOWNLOAD_FAILED: 2, UPLOAD_COMPLETED: 16 } });
        expect(by['th-line-failed-bbbbbbbbbb.IMPORT_FAILED']).toMatchObject({ title: '兩種失敗 的 LINE 照片處理失敗：匯入相簿失敗', basis: { kind: 'import', count: 2, failed: 3 } });
        expect(by['th-line-failed-bbbbbbbbbb.IMPORT_FAILED'].detail).not.toContain('處理完');
        expect(by['th-line-failed-cccccccccc.FAILED']).toMatchObject({ title: '新原因 的 LINE 照片處理失敗：原因中樞還不認得', basis: { kind: 'unknown', count: 1, reasons: { SOMETHING_NEW: 1 } } });
        expect(page.D.mutable(dl)).toBe(true);
        expect([page.D.lineFailedKind('IMPORT_FAILED'), page.D.lineFailedText('ITEM_DOWNLOAD_FAILED'), page.D.lineFailedKind('ITEM_DOWNLOAD_RETRYING')]).toEqual(['import', '從 LINE 下載失敗', 'unknown']);
        // the problem is gone at the next reading → so is the alert
        page.D.latest.facts.timehut = { thUsersMeta: { v: 1, users: 1, asOf: new Date(READ).toISOString() }, thUseraaaaaaaaaa: u('下載失敗', l({ uploaded: 18 }, { UPLOAD_COMPLETED: 18 })) };
        page.D.computeAlerts(NOW);
        expect(page.D.ALERTS.filter(a => /^th-line-/.test(a.id))).toEqual([]);
    });

    test('the monitor\'s issue codes become a plain reason with its times', async () => {
        const quota = { id: 'timehut-mcode', name: '人物辨識', health: 'degraded', processOnline: true, coverage: 'between_job_heartbeat',
            issues: ['recorded_error_without_later_result', 'minimax_quota_exhausted'],
            issueDetails: [{ code: 'recorded_error_without_later_result', since: Date.UTC(2026, 10, 10, 23, 57), nextAttemptAt: null, httpStatus: null },
                { code: 'minimax_quota_exhausted', since: Date.UTC(2026, 10, 10, 23, 23), nextAttemptAt: Date.UTC(2026, 10, 11, 0, 10), httpStatus: null }] };
        const down = { id: 'wishlist-vision', name: '圖片辨識', health: 'degraded', processOnline: true, issues: ['heartbeat_or_poll_not_current', 'server_poll_failed'],
            issueDetails: [{ code: 'server_poll_failed', since: null, nextAttemptAt: null, httpStatus: 503 }] };
        const odd = { id: 'dream-buddy', name: 'Dream', health: 'degraded', processOnline: true, issues: ['something_new'] };
        const { D } = await loadPage({ latest: { success: true, status: { workers: [quota, down, odd] }, updatedAt: { latestStatus: new Date(NOW - 60000).toISOString() } } });
        expect(D.workerIssue(D.ops.workers[0])).toEqual({ code: 'minimax_quota_exhausted', label: 'MiniMax 額度用完', since: Date.UTC(2026, 10, 10, 23, 23),
            detail: 'MiniMax 回覆方案額度已用完（11/11 07:23 起）。排隊的工作留在伺服器上，worker 會在 11/11 08:10 自己再試，額度恢復後會自動補跑，不用重啟。' });
        expect(D.workerIssue(D.ops.workers[1]).detail).toBe('向工作伺服器取件時回了 503；伺服器恢復後會自動繼續。');
        expect(D.workerIssue(D.ops.workers[2])).toBeNull();
        D.computeAlerts(Date.parse('2026-11-05T00:00:00Z'));
        expect(D.ALERTS.filter(a => a.id.startsWith('worker-')).map(a => [a.id, a.sev, a.title])).toEqual([
            ['worker-bad-timehut-mcode', 'crit', '人物辨識：MiniMax 額度用完'], ['worker-bad-wishlist-vision', 'warn', '圖片辨識：伺服器回錯誤'], ['worker-bad-dream-buddy', 'warn', 'Dream 部分異常']]);
        expect(D.ALERTS.find(a => a.id === 'worker-bad-timehut-mcode').since).toBe(Date.UTC(2026, 10, 10, 23, 23));
        expect(D.ALERTS.find(a => a.id === 'worker-bad-dream-buddy').detail).toBe('程序還在，但監控的健康檢查沒有通過。');
    });

    test('浪浪地圖 workers are grouped under 浪浪地圖: by a stray-map id or by the monitor naming them 浪浪地圖, and nothing else moves', async () => {
        const photo = { id: 'minimax-photo-check', name: '浪浪地圖照片判斷', health: 'healthy', processOnline: false };
        const byId = { id: 'stray-map-intake', name: 'intake', health: 'healthy', processOnline: true };
        const other = { id: 'minimax-runtime', name: 'MiniMax Code runtime', health: 'healthy', processOnline: true };
        const timehut = { id: 'timehut-mcode', name: '人物比對', health: 'healthy', processOnline: true };
        const extraWork = [{ series: { id: 'work.minimax-photo-check.photos_judged', group: 'work', kind: 'count', worker: 'minimax-photo-check', workerName: '浪浪地圖照片判斷', label: '判斷完的照片' },
            points: [[dayT('2026-11-09'), 5]] }];
        const { D, day } = await loadPage({ extraWork, latest: { success: true, status: { workers: [photo, byId, other, timehut] }, updatedAt: { latestStatus: new Date(NOW - 60000).toISOString() } } });
        expect(D.ops.workers.map(w => [w.id, w.app])).toEqual([['minimax-photo-check', 'stray-map'], ['stray-map-intake', 'stray-map'], ['minimax-runtime', null], ['timehut-mcode', 'timehut']]);
        expect(D.RAW.opsWork['stray-map']).toBeDefined();
        expect(D.RAW.opsWork['stray-map'].v.filter(x => x != null)).toEqual([5]);
        expect(D.RAW.opsWork.timehut.v.filter(x => x != null)).toEqual([2]);
        D.computeAlerts(NOW);
        const off = D.ALERTS.find(a => a.id === 'worker-off-minimax-photo-check');
        expect(off && off.app).toBe('stray-map');
    });

    test('a blocked network path is a red alert in plain words, never "the process is still there"', async () => {
        const path = { id: 'timehut-user-path', name: '拾光：這條網路連到伺服器', health: 'unhealthy', processOnline: null, coverage: 'network_path_check',
            issues: ['user_path_blocked'], issueDetails: [{ code: 'user_path_blocked', since: Date.UTC(2026, 10, 27, 5, 7), nextAttemptAt: null, httpStatus: null }] };
        const stale = { id: 'other-path', name: '路線', health: 'degraded', processOnline: null, coverage: 'network_path_check', issues: ['route_check_stale'],
            issueDetails: [{ code: 'route_check_stale', since: Date.UTC(2026, 10, 30, 1, 0) }] };
        const { D } = await loadPage({ latest: { success: true, status: { workers: [path, stale] }, updatedAt: { latestStatus: new Date(NOW - 60000).toISOString() } } });
        D.computeAlerts(NOW);
        const a = D.ALERTS.find(x => x.id === 'worker-bad-timehut-user-path');
        expect([a.sev, a.title, a.ref]).toEqual(['crit', '拾光：這條網路連到伺服器：這條網路連不上伺服器', 'worker-bad-timehut-user-path.user_path_blocked']);
        expect(a.detail).toBe('這台 Mac 所在的網路直接連伺服器被擋（11/27 13:07 起）：接同一個網路的手機 App 和網站都打不開。Mac 上的 worker 已自動繞路，不受影響。');
        expect(D.ALERTS.some(x => x.id.startsWith('worker-off-'))).toBe(false);
        const b = D.ALERTS.find(x => x.id === 'worker-bad-other-path');
        expect([b.sev, b.title]).toEqual(['warn', '路線：路線檢查停了']);
        expect(D.ALERTS.map(x => x.detail).join()).not.toContain('程序還在');
    });

    test('Railway resources reach the page: traffic joins the metrics, and full space or a failed deployment raises an alert', async () => {
        const { D, day } = await loadPage();
        expect(D.infra.map(r => [r.name, r.apps])).toEqual([['api', ['alpha']]]);
        expect(D.infraFor(D.APP.alpha).length).toBe(1);
        expect(D.infraFor(D.APP.gamma)).toEqual([]);
        expect(D.METRICS.netOut).toMatchObject({ group: '後台', fmt: 'mb', parts: ['x.netOutMb'] });
        expect(D.GROUPS).toContain('後台');
        const before = Date.parse('2026-11-05T00:00:00Z');
        D.computeAlerts(before);
        expect(D.ALERTS.filter(a => /^(space|deploy)-/.test(a.id))).toEqual([]);           // 60% used, last deployment fine
        Object.assign(D.infra[0], { volume: { usedMb: 430, sizeMb: 500 }, deploy: { status: 'FAILED', at: NOW - 600000 } });
        D.computeAlerts(before);
        const raised = D.ALERTS.filter(a => /^(space|deploy)-/.test(a.id));
        expect(raised.map(a => [a.id.split('-')[0], a.sev, a.title, a.apps])).toEqual([['space', 'warn', 'Alpha api 的空間用了 86%', ['alpha']], ['deploy', 'crit', 'Alpha api 部署失敗', ['alpha']]]);
        expect(raised[0].detail).toBe('已用 430 MB，上限 500 MB；滿了之後這個服務會寫不進去，要清理資料或在 Railway 加大空間。');
        // Not running is not always a crash: the title says which, and the reason found on the host is the detail.
        for (const [status, note, title, detail] of [['CRASHED', '結束碼 1；誰啟動：排程', '主機 api 執行中當掉', '結束碼 1；誰啟動：排程'], ['EXITED', '結束碼 0', '主機 api 停了（不是當掉）', '結束碼 0'],
            ['MISSING', undefined, '主機 api 不見了，原因不明', '這個服務現在沒有在跑。原因查不到：主機沒有附上說明。']]) {
            Object.assign(D.infra[0], { project: '主機', deploy: { status, at: NOW - 600000, ...(note ? { note } : {}) } });
            D.computeAlerts(before);
            const down = D.ALERTS.find(a => a.id.startsWith('deploy-'));
            expect([down.sev, down.title, down.detail]).toEqual(['crit', title, detail]);
            expect(JSON.stringify(down)).not.toContain('Railway');
        }
        Object.assign(D.infra[0], { project: 'Alpha', deploy: { status: 'SUCCESS', at: NOW - 600000 } });
        D.computeAlerts(before);
        expect(D.ALERTS.filter(a => a.id.startsWith('deploy-'))).toEqual([]);              // running again: the alert goes away
        // Stopped by us on purpose: only the written list is quiet. The same name on the host, or any other Railway service, still alerts.
        const stoppedNow = (project, name, status) => { Object.assign(D.infra[0], { project, name, deploy: { status, at: NOW - 600000 } }); D.computeAlerts(before); return D.ALERTS.filter(a => a.id.startsWith('deploy-')).length; };
        for (const status of ['CRASHED', 'FAILED']) expect(['活字戰紀與其他遊戲', '主機', '時光相簿'].map(project => stoppedNow(project, 'leaderboard-api', status))).toEqual([0, 1, 1]);
        const list = {}; require('vm').runInNewContext(require('fs').readFileSync(require('path').join(__dirname, '../../aihankapps-hub/hub-railway.js'), 'utf8'), { window: list });
        const off = list.HubRailway.filter(r => r.kind === '已停用');
        expect(off.length).toBe(7);
        for (const r of off) expect([r.service, stoppedNow(r.project, r.service, 'CRASHED')]).toEqual([r.service, 0]);
        // The alert starts when the service was first seen down, not when that deployment was made.
        Object.assign(D.infra[0], { project: 'Alpha', name: 'api', deploy: { status: 'CRASHED', at: NOW - 32 * 3600000, badSince: NOW - 600000 } });
        D.computeAlerts(before);
        const late = D.ALERTS.find(a => a.id.startsWith('deploy-'));
        D.infra[0].deploy = { status: 'CRASHED', at: NOW - 600000 };
        D.computeAlerts(before);
        expect([late.since, late.id]).toEqual([NOW - 600000, D.ALERTS.find(a => a.id.startsWith('deploy-')).id]);      // the id carries the start time too
        D.infra[0].deploy = { status: 'SUCCESS', at: NOW - 600000 };
        D.infra[0].volume = { usedMb: 4900, sizeMb: 5000 };
        D.computeAlerts(before);
        expect(D.ALERTS.find(a => a.id.startsWith('space-'))).toMatchObject({ sev: 'crit', title: 'Alpha api 的空間用了 98%' });
        expect(D.appState(D.APP.alpha)).toBe('crit');
        void day;
    });

    test('a scheduled worker between its rounds is not called stopped, but a problem it reports still is', async () => {
        const between = { id: 'wishlist-retail', name: 'Wishlist 查價', health: 'unknown', processOnline: false, coverage: 'scheduled_between_rounds' };
        const { D } = await loadPage({ latest: { success: true, status: { workers: [between] }, updatedAt: { latestStatus: new Date(NOW - 60000).toISOString() } } });
        const before = Date.parse('2026-11-05T00:00:00Z');
        expect(D.betweenRounds(D.ops.workers[0])).toBe(true);
        D.computeAlerts(before);
        expect(D.ALERTS.filter(a => a.id.startsWith('worker-'))).toEqual([]);
        expect(D.appState(D.APP.weesh)).toBe('live');
        D.ops.workers[0].health = 'unhealthy';
        D.computeAlerts(before);
        expect(D.ALERTS.map(a => [a.id, a.sev])).toEqual([['worker-bad-wishlist-retail', 'warn']]);
        // a long-running worker whose process is gone is still stopped
        Object.assign(D.ops.workers[0], { health: 'unknown', coverage: 'process_only' });
        expect(D.betweenRounds(D.ops.workers[0])).toBe(false);
        D.computeAlerts(before);
        expect(D.ALERTS.map(a => [a.id, a.sev])).toEqual([['worker-off-wishlist-retail', 'crit']]);
    });

    test('service checks, imported numbers and retention reach the page, and raise alerts when they fail or go quiet', async () => {
        const live = { services: [{ id: 'eclaw', ok: true, status: 200, ms: 120, at: NOW - 30000 }, { id: 'rebound', ok: false, status: 0, ms: 10000, at: NOW - 30000 }] };
        const { D, clock } = await loadPage({ live });
        expect(D.services.map(x => x.id)).toEqual(hubStore.SERVICES.map(x => x.id));
        expect([D.services[0].now.ok, D.services[0].now.ms, D.services[0].uptime24h, D.services[1].now]).toEqual([true, 120, 80, null]);
        expect(D.serviceFor(D.APP.eclawbot).map(x => x.id)).toEqual(['eclaw']);
        expect(D.serviceFor(D.APP['typeforge-twin-cities']).map(x => x.id)).toEqual(['summit', 'leaderboard']);
        expect(D.serviceFor(D.APP.alpha)).toEqual([]);
        expect(D.facts(D.APP.alpha)).toEqual([{ key: 'playersTotal', label: '玩家總數', value: 12, unit: '人', order: 10, source: 'rebound', observedAt: NOW - 3600000 }]);
        expect(D.retention(D.APP.alpha).cohorts).toEqual([{ start: '2026-10-05', size: 4, d1: 2, d3: 1, d7: null, d14: null, d30: null }]);
        expect([D.retention(D.APP.gamma), D.facts(D.APP.gamma)]).toEqual([null, []]);

        D.computeAlerts(Date.parse('2026-11-05T00:00:00Z'));
        expect(D.ALERTS.map(a => [a.id, a.sev, a.apps])).toEqual([['svc-down-rebound', 'crit', ['rebound']]]);
        expect(D.ALERTS[0].detail).toBe('最近一次健康檢查連不上或逾時。');
        // a day and a half after the last import, a page that reads the answer again calls the collector's numbers stale
        clock.t = NOW - 3600000 + 37 * 3600000;
        await D.refreshData(false);
        expect(D.ALERTS.map(a => a.id)).toEqual(['ops-stale', 'store-stale', 'svc-down-rebound', 'collector-stale-rebound']);
        expect(D.ALERTS.at(-1)).toMatchObject({ sev: 'warn', title: 'REBOUND 遊戲伺服器的數據超過一天沒更新', since: NOW - 3600000 });

        // the next refresh brings the service back, and its alert goes
        live.services = [{ id: 'rebound', ok: true, status: 200, ms: 90, at: NOW }];
        await D.refreshLive();
        D.computeAlerts(Date.parse('2026-11-05T00:00:00Z'));
        expect(D.ALERTS).toEqual([]);
        expect(D.services.find(x => x.id === 'rebound').now.ms).toBe(90);
    });

    // 2026-11-27: Hank confirmed 「監控資料沒有更新」 while the server had a reading every five minutes. The page had been in
    // the background for 25 minutes; back in front it compared the clock of that moment with the copy it had read before.
    // How old a source is has to be judged at the moment its answer was read.
    describe('a page that sat in the background does not report its own idleness as a stopped source', () => {
        const T0 = NOW - 6 * 3600000;                                   // the fixture report is 7.9 days old here, the import is newer
        const ids = D => D.ALERTS.map(a => a.id);
        test('the clock moves on, nothing is read again: no source is called stale', async () => {
            const { D, clock } = await loadPage({ at: T0 });
            expect(ids(D)).toEqual([]);
            expect([D.ops.at, D.hubAt, D.ops.missedAt]).toEqual([T0, T0, 0]);
            clock.t = T0 + 25 * 60000;                                  // the five-minute timer fires first after the tab comes back
            D.computeAlerts(clock.t);
            expect(ids(D)).toEqual([]);
            clock.t = T0 + 3 * 86400000;                                // a laptop asleep over a long weekend
            D.computeAlerts(clock.t);
            expect(ids(D)).toEqual([]);
        });
        test('the re-read gets no answer (waking up, no network yet): the copy stays, the page notes it, no alert', async () => {
            const { D, clock, net } = await loadPage({ at: T0 });
            clock.t = T0 + 3 * 86400000; net.latest = 'offline';
            await D.refreshLive();
            expect(ids(D)).toEqual([]);
            expect([D.ops.ok, D.ops.at, D.ops.missedAt]).toEqual([true, T0, clock.t]);
            expect(D.ops.workers.length).toBe(2);                       // the numbers on screen are still the ones read before
            expect(D.liveRead()).toBe('lost');
            // however long it stays that way, it is this page's connection, never the source
            for (const later of [60000, 5 * 60000, 3600000]) { clock.t += later; await D.refreshLive(); }
            expect([ids(D), D.ops.ok, D.ops.down, D.ops.failedSince]).toEqual([[], true, false, 0]);
        });
        test('once the answers are read again, what is old at that moment is reported, with its real age', async () => {
            const { D, clock, net, calls } = await loadPage({ at: T0 });
            clock.t = T0 + 3 * 86400000; net.latest = 'offline';
            await D.refreshLive();
            net.latest = 'ok'; calls.length = 0;
            await D.refreshData(false);                                 // the five-minute refresh reads the live numbers too when its copy has aged
            expect(calls).toContain('/api/aihankapps/ops/latest');
            expect([D.ops.at, D.hubAt, D.ops.missedAt]).toEqual([clock.t, clock.t, 0]);
            expect(ids(D)).toEqual(['ops-stale', 'store-stale', 'collector-stale-rebound']);
            expect(D.ALERTS[0].basis).toMatchObject({ latestStatusAt: T0 - 60000, minutesAgo: 3 * 1440 + 1 });
            expect(D.ALERTS[0].ref).toBe(D.alertRef('ops-stale', null, T0 - 60000));
            // with a copy a minute old the five-minute refresh leaves the live numbers to the one-minute refresh
            clock.t += 60000; calls.length = 0;
            await D.refreshData(false);
            expect(calls).not.toContain('/api/aihankapps/ops/latest');
        });
        // 2026-12-19: Hank pasted ops-stale@20261219-1157. The server had a reading every five minutes and the CPU samples had no gap;
        // the page compared the time this device handled the answer (asleep in between, or a clock running fast) with the server's write time.
        test('the age is judged on the server clock when the answer carries it, whatever this device clock says', async () => {
            const seen = T0 - 60000;
            const latest = { success: true, status: { workers: [] }, cpuFreshness: { dataFresh: true }, updatedAt: { latestStatus: new Date(seen).toISOString() }, serverNow: seen + 2 * 60000 };
            const { D, clock } = await loadPage({ at: T0, latest });
            // the answer was given two minutes after the reading, but this device handles it 30 minutes later (asleep, or its clock is fast)
            clock.t = T0 + 30 * 60000;
            await D.refreshLive();
            expect([D.ops.at, D.ops.serverAt]).toEqual([clock.t, seen + 2 * 60000]);
            expect(ids(D)).not.toContain('ops-stale');
            // the server itself says the reading is 25 minutes old: that is a stopped source, reported with the server's age
            latest.serverNow = seen + 25 * 60000;
            await D.refreshLive();
            expect(D.ALERTS.find(a => a.id === 'ops-stale').basis).toMatchObject({ latestStatusAt: seen, minutesAgo: 25 });
            // an older server without serverNow: the page falls back to the time it read the answer
            delete latest.serverNow;
            await D.refreshLive();
            expect(D.ops.serverAt).toBe(0);
            expect(D.ALERTS.find(a => a.id === 'ops-stale').basis).toMatchObject({ minutesAgo: 31 });
        });
        test('a first load that gets no answer for the live numbers says it could not connect, and raises nothing', async () => {
            const { D, clock } = await loadPage({ at: T0, first: 'offline' });
            expect([ids(D), D.ops.ok, D.ops.missedAt, D.liveRead()]).toEqual([[], false, T0, 'lost']);
            clock.t = T0 + 5 * 60000;
            await D.refreshLive();
            expect([ids(D), D.ops.ok, D.ops.down, D.liveRead()]).toEqual([[], false, false, 'lost']);
        });
        // The gate for the next rule somebody adds: inside computeAlerts the clock is read once, to bound the two read times.
        test('computeAlerts judges every age against the time its copy was read', () => {
            const code = fs.readFileSync(path.join(pageDir, 'hub-data.js'), 'utf8');
            const body = code.slice(code.indexOf('function computeAlerts(now) {'), code.indexOf('D.computeAlerts = computeAlerts'));
            expect(body.length).toBeGreaterThan(2000);
            const uses = body.split('\n').slice(1).filter(line => !/^\s*\/\//.test(line) && /(?<![.\w$])now\b/.test(line)).map(line => line.trim());
            expect(uses).toEqual(['const opsAsOf = Math.min(now, o.at || now), hubAsOf = Math.min(now, D.hubAt || now);']);
            expect(body).not.toMatch(/Date\.now\(\)/);
        });
        test('the page reads again when it comes back, redraws when the alerts changed, and says when it cannot connect', () => {
            const app = fs.readFileSync(path.join(pageDir, 'hub-app.js'), 'utf8');
            for (const hook of ["document.addEventListener('visibilitychange', catchUp)", "window.addEventListener('pageshow', catchUp)", "window.addEventListener('online', catchUp)", "window.addEventListener('focus', catchUp)"]) expect(app).toContain(hook);
            expect(app).toMatch(/setInterval\(\(\) => \{ tickAgo\(\); catchUp\(\);/);
            expect(app).toContain('if (alertSig() !== before) redrawOwed = true;');
            expect(app).toContain("lost ? '連不上，稍後重讀'");
            // the same pill, the same colours, for a re-read the server answered with an error (D.liveRead() decides which)
            expect(app).toContain("const read = S.live ? D.liveRead() : 'ok', lost = read === 'lost', failed = read === 'failed';");
            expect(app).toContain("failed ? '伺服器回錯誤，稍後重讀'");
            expect(app).toContain("p.classList.toggle('is-lost', lost || failed);");
            expect(app).toContain('ageMs > QUOTA_STALE');
        });
        test('#301 alerts page defaults to the firing filter, not all, and does not remember the last filter', () => {
            const app = fs.readFileSync(path.join(pageDir, 'hub-app.js'), 'utf8');
            expect(app).toContain("alertFilter: 'firing'");
            expect(app).not.toContain("alertFilter: 'all'");
            expect(app).not.toContain("store.get('alertFilter'");
            expect(app).not.toContain("store.set('alertFilter'");
            // manual switching still offers all/firing/acked with counts, aria-pressed follows S.alertFilter via seg()
            expect(app).toContain("seg('al-filter', S.alertFilter, [['all', '全部 ' + cnt.all], ['firing', '觸發中 ' + cnt.firing], ['acked', '已確認 ' + cnt.acked]])");
            expect(app).toContain("'al-filter': v => { S.alertFilter = v; render(); }");
            // zero firing shows the existing empty state instead of falling back to all
            expect(app).toContain('這個分類目前沒有警示。');
            expect(app).toContain('現在沒有要你回的。');
        });
        test('#301 re-entering the alerts page resets the filter to firing, in-page redraws do not', () => {
            const app = fs.readFileSync(path.join(pageDir, 'hub-app.js'), 'utf8');
            const body = app.slice(app.indexOf('function parseHash() {'), app.indexOf('// ---- 浮層'));
            // entering #alerts from another view resets to the firing default (Hank #239:
            // 切全部 → 總覽 → 重新進入警示 must not stay on 全部)
            expect(body).toContain("const h = (location.hash || '').replace(/^#/, ''), prev = S.view;");
            expect(body).toContain("if (S.view === 'alerts' && prev !== 'alerts') S.alertFilter = 'firing';");
            // the reset lives only in parseHash (route entry), never in render/viewAlerts,
            // so manual switching and polling redraws inside the page keep the chosen filter
            expect(app.split("S.alertFilter = 'firing'").length - 1).toBe(1);
            const view = app.slice(app.indexOf('function viewAlerts(el) {'), app.indexOf('// ---- 資料來源'));
            expect(view).not.toMatch(/S\.alertFilter = [^=]/);
        });
        test('#1282 week panel says when nothing was produced this week and keeps titles readable on phones', () => {
            const app = fs.readFileSync(path.join(pageDir, 'hub-app.js'), 'utf8');
            const css = fs.readFileSync(path.join(pageDir, 'hub.css'), 'utf8');
            // 近 7 天產出全 0：圖上方一句話講清楚，最近交片日/支數由明細算出不寫死，點它篩到那天
            expect(app).toContain('近 7 天沒有新交片，最近一次交片 ');
            expect(app).toContain("const weekProduced = v.daily.reduce((t, d) => t + (d.producedCount || 0), 0);");
            expect(app).toContain('(!weekProduced && lastProducedDate)');
            expect(app).toContain('class="vv-no-new" data-act="vv-day" data-v="');
            expect(app).not.toContain('最近一次交片 12/21');
            // 手機明細卡片式列：標題整行、表頭隱藏、欄位加標籤，不再 42px 直排
            expect(css).toContain('.vv-week-tbl thead{display:none}');
            expect(css).toContain('.vv-week-tbl td.vv-title{display:block');
            expect(css).toContain(".vv-week-tbl td:nth-child(3)::before{content:'產出者 '");
        });
        test('#70 shared page stop() on 401/403 clears drafts (identity lost, not general actions)', () => {
            const app = fs.readFileSync(path.join(pageDir, 'hub-app.js'), 'utf8');
            const body = app.slice(app.indexOf('function stop(error) {'), app.indexOf('const isTyping'));
            expect(body).toContain("error.status === 401 || error.status === 403");
            expect(body).toContain('window.HubDrafts.clear()');
        });
    });

    // 2026-12-15: 營運數據讀不到 (severe) was raised with nothing wrong. Each deploy handed traffic to the new server a few
    // seconds before its data was loaded; for those seconds every /api route answered 503, and a page that re-read just then
    // called the source down until its next read. A failed read now has to keep failing for ninety seconds to be an outage.
    describe('one failed read of the live numbers is not an outage', () => {
        const T0 = NOW - 6 * 3600000, SEC = 1000;                       // as above: nothing else is alerting at this hour
        const ids = D => D.ALERTS.map(a => a.id);
        const run = D => [D.ops.ok, D.ops.down, D.ops.failedSince, D.ops.failedAt];
        const opsRow = D => D.sourceRows().find(r => r.name === '營運數據').state;
        test('a single 503: the copy on screen stays, the page says the server answered with an error, no alert', async () => {
            const { D, clock, net } = await loadPage({ at: T0 });
            expect([D.liveRead(), run(D)]).toEqual(['ok', [true, false, 0, 0]]);
            clock.t = T0 + 60 * SEC; net.latest = 'error';
            await D.refreshLive();
            expect(ids(D)).toEqual([]);
            expect(run(D)).toEqual([true, false, clock.t, clock.t]);
            expect([D.ops.at, D.ops.workers.length, D.ops.listing.perHour24h]).toEqual([T0, 2, 120]);      // the numbers read before
            expect([D.liveRead(), opsRow(D)]).toEqual(['failed', 'ok']);
            // the next read is fine, and nothing is left of it
            clock.t = T0 + 120 * SEC; net.latest = 'ok';
            await D.refreshLive();
            expect([ids(D), D.liveRead(), run(D), D.ops.at]).toEqual([[], 'ok', [true, false, 0, 0], clock.t]);
        });
        test('the one-minute and the five-minute refresh failing seconds apart are still one short failure', async () => {
            const { D, clock, net, calls } = await loadPage({ at: T0 });
            clock.t = T0 + 300 * SEC; net.latest = 'error';
            await D.refreshLive();
            clock.t += 3 * SEC; calls.length = 0;
            await D.refreshData(false);                                 // its copy is five minutes old, so it reads the live numbers too
            expect(calls).toContain('/api/aihankapps/ops/latest');
            expect([ids(D), run(D)]).toEqual([[], [true, false, T0 + 300 * SEC, T0 + 303 * SEC]]);
            clock.t = T0 + 360 * SEC;                                   // a minute after the first: sixty seconds of failing is not ninety
            await D.refreshLive();
            expect([ids(D), D.ops.down]).toEqual([[], false]);
        });
        test('failing for two minutes is an outage: the alert says since when, and one good read clears it', async () => {
            const { D, clock, net } = await loadPage({ at: T0 });
            net.latest = 'error';
            clock.t = T0 + 60 * SEC; await D.refreshLive();
            clock.t = T0 + 120 * SEC; await D.refreshLive();
            expect([ids(D), run(D)]).toEqual([[], [true, false, T0 + 60 * SEC, T0 + 120 * SEC]]);
            clock.t = T0 + 180 * SEC; await D.refreshLive();
            expect(ids(D)).toEqual(['ops-down']);
            expect(D.ALERTS[0]).toMatchObject({ sev: 'crit', title: '營運數據讀不到', rule: '資料來源讀不到', ref: 'ops-down', since: T0 + 60 * SEC,
                basis: { opsOk: false, firstFailedAt: T0 + 60 * SEC, lastFailedAt: T0 + 180 * SEC } });
            expect([run(D), opsRow(D), D.liveRead()]).toEqual([[false, true, T0 + 60 * SEC, T0 + 180 * SEC], 'crit', 'failed']);
            // still failing: the same alert, the same ID, the same start
            clock.t = T0 + 240 * SEC; await D.refreshLive();
            expect([ids(D), D.ALERTS[0].ref, D.ALERTS[0].since, D.ALERTS[0].basis.lastFailedAt]).toEqual([['ops-down'], 'ops-down', T0 + 60 * SEC, T0 + 240 * SEC]);
            clock.t = T0 + 300 * SEC; net.latest = 'ok'; await D.refreshLive();
            expect([ids(D), run(D), opsRow(D), D.liveRead()]).toEqual([[], [true, false, 0, 0], 'ok', 'ok']);
            // and the next failure after that starts counting from itself
            clock.t = T0 + 360 * SEC; net.latest = 'error'; await D.refreshLive();
            expect([ids(D), run(D)]).toEqual([[], [true, false, clock.t, clock.t]]);
        });
        test('ninety seconds is the line, however the reads fall', async () => {
            const { D, clock, net } = await loadPage({ at: T0 });
            expect(D.OPS_DOWN_AFTER).toBe(90 * SEC);
            net.latest = 'error';
            clock.t = T0 + 30 * SEC; await D.refreshLive();
            clock.t = T0 + 30 * SEC + 89999; await D.refreshLive();
            expect([ids(D), D.ops.down]).toEqual([[], false]);
            clock.t = T0 + 30 * SEC + 90000; await D.refreshLive();
            expect([ids(D), D.ops.down]).toEqual([['ops-down'], true]);
        });
        test('a first load that cannot read them follows the same rule: nothing red on opening, an alert after ninety seconds of failing', async () => {
            const { D, clock } = await loadPage({ at: T0, first: 'error' });
            expect(ids(D)).toEqual([]);
            expect([run(D), D.ops.at, D.liveRead(), opsRow(D)]).toEqual([[false, false, T0, T0], 0, 'failed', 'crit']);     // it has no numbers and says so
            clock.t = T0 + 60 * SEC; await D.refreshLive();
            expect(ids(D)).toEqual([]);
            clock.t = T0 + 90 * SEC; await D.refreshLive();
            expect(ids(D)).toEqual(['ops-down']);
            expect(D.ALERTS[0].since).toBe(T0);
            // a first load that failed and then reads fine was never an outage
            const page = await loadPage({ at: T0, first: 'error' });
            page.clock.t = T0 + 30 * SEC; page.net.latest = 'ok';
            await page.D.refreshLive();
            expect([ids(page.D), run(page.D), page.D.ops.workers.length]).toEqual([[], [true, false, 0, 0], 2]);
        });
        test('a read that gets no answer in between neither counts as a failure nor ends the run', async () => {
            const { D, clock, net } = await loadPage({ at: T0 });
            clock.t = T0 + 60 * SEC; net.latest = 'error'; await D.refreshLive();
            clock.t = T0 + 120 * SEC; net.latest = 'offline'; await D.refreshLive();
            expect([ids(D), D.liveRead(), run(D), D.ops.missedAt]).toEqual([[], 'lost', [true, false, T0 + 60 * SEC, T0 + 60 * SEC], T0 + 120 * SEC]);
            clock.t = T0 + 180 * SEC; net.latest = 'error'; await D.refreshLive();
            expect([ids(D), D.liveRead(), D.ops.missedAt]).toEqual([['ops-down'], 'failed', 0]);
        });
        test('two failures with the page idle in between are not one outage', async () => {
            const { D, clock, net } = await loadPage({ at: T0 });
            net.latest = 'error';
            clock.t = T0 + 60 * SEC; await D.refreshLive();              // one failed read, then the tab goes to the background
            clock.t = T0 + 3 * 3600 * SEC; await D.refreshLive();        // three hours later the first read back fails too
            expect([ids(D), run(D)]).toEqual([[], [true, false, clock.t, clock.t]]);     // counted from this read, not from three hours ago
            clock.t += 90 * SEC; await D.refreshLive();
            expect([ids(D), D.ALERTS[0].since]).toEqual([['ops-down'], T0 + 3 * 3600 * SEC]);
            // reads five minutes apart are the slowest the page makes while it is live: those still follow one another
            const slow = await loadPage({ at: T0 });
            slow.net.latest = 'error';
            slow.clock.t = T0 + 60 * SEC; await slow.D.refreshLive();
            slow.clock.t = T0 + 360 * SEC; await slow.D.refreshLive();
            expect(ids(slow.D)).toEqual(['ops-down']);
            const idle = await loadPage({ at: T0 });
            idle.net.latest = 'error';
            idle.clock.t = T0 + 60 * SEC; await idle.D.refreshLive();
            idle.clock.t = T0 + 360 * SEC + 1; await idle.D.refreshLive();
            expect(ids(idle.D)).toEqual([]);
        });
    });

    // The same for the health checks (2026-12-15): one failed check, usually that back-end switching to a new deployment,
    // raised 沒有回應 (severe). The server now says since when a back-end has been failing, and the page waits ninety seconds.
    test('one failed health check is not an outage either: the alert waits for ninety seconds of failing, the table shows every answer', async () => {
        const T0 = NOW - 6 * 3600000, first = T0 - 30000;
        const failing = (id, at, more) => ({ id, ok: false, status: 503, ms: 12, at, failingSince: first, ...more });
        const live = { services: [failing('eclaw', first)] };
        const { D } = await loadPage({ live, at: T0 });
        const ids = () => D.ALERTS.map(a => a.id);
        expect(ids()).toEqual([]);
        expect(D.services.find(x => x.id === 'eclaw').now).toMatchObject({ ok: false, status: 503 });        // what the live table and the dots draw
        live.services = [failing('eclaw', first + 60000)];
        await D.refreshLive();
        expect(ids()).toEqual([]);
        live.services = [failing('eclaw', first + 89999)];
        await D.refreshLive();
        expect(ids()).toEqual([]);
        live.services = [failing('eclaw', first + 120000)];
        await D.refreshLive();
        expect(ids()).toEqual(['svc-down-eclaw']);
        expect(D.ALERTS[0]).toMatchObject({ sev: 'crit', title: 'EClaw 主站 沒有回應', detail: '最近一次健康檢查回了 503。', since: first,
            basis: { serviceId: 'eclaw', ok: false, status: 503, checkedAt: first + 120000, firstFailedAt: first } });
        expect(D.RULES[8][2]).toMatch(/連續失敗 90 秒以上/);
        // one good check and it is gone
        live.services = [{ id: 'eclaw', ok: true, status: 200, ms: 90, at: first + 180000 }];
        await D.refreshLive();
        expect(ids()).toEqual([]);
        // a back-end asked every three hours cannot wait for its next check: one failure is reported, as before
        live.services = [failing('rebound', first, { status: 0, everyMinutes: 180 })];
        await D.refreshLive();
        expect(ids()).toEqual(['svc-down-rebound']);
        // an answer that does not say since when (the operator script's own check) is reported as before too
        live.services = [{ id: 'eclaw', ok: false, status: 503, ms: 12, at: first }, { id: 'rebound', ok: true, status: 200, ms: 5, at: first }];
        await D.refreshLive();
        expect(ids()).toEqual(['svc-down-eclaw']);
        expect(D.ALERTS[0]).toMatchObject({ since: first, basis: { checkedAt: first, firstFailedAt: null } });
    });

    // 需要人為介入 (Hank, 2026-11-12): what the listing schedules cannot fix themselves.
    const board = items => ({ label: '需要人為介入', value: items.filter(x => x.kind === 'human').length, unit: '件', order: 5, boardAt: NOW - 60000, healing: items.filter(x => x.kind === 'healing').length, items });
    test('one severe alert per problem that needs a person; what a schedule is still healing raises nothing; a cleared board clears the alert', async () => {
        const page = await loadPage();
        const at = Date.parse('2026-11-05T00:00:00Z');
        page.D.latest.facts.weesh = { ...(page.D.latest.facts.weesh || {}), attention: board([
            { id: 'shopee-verification', kind: 'human', platform: 'shopee', title: '蝦皮需要手動通過驗證', detail: '請在 Chrome 開 shopee.tw 通過一次。', since: Date.parse('2026-11-04T16:00:00Z'), count: 3 },
            { id: 'fb-hard-posts', kind: 'healing', platform: 'fb', title: 'FB 多件清單待處理', detail: '', since: Date.parse('2026-11-04T18:00:00Z'), count: 1 }]) };
        page.D.computeAlerts(at);
        expect(page.D.ALERTS.map(a => [a.id, a.sev, a.app, a.ref, a.rule])).toEqual([['attention-shopee-verification', 'crit', 'weesh', 'attention-shopee-verification@20261105-0000', '需要人為介入']]);
        expect(page.D.ALERTS[0].title).toBe('需要人為介入：蝦皮需要手動通過驗證');
        expect(page.D.ALERTS[0].detail).toBe('請在 Chrome 開 shopee.tw 通過一次。（已回報 3 次）');
        expect(page.D.ALERTS[0].basis).toMatchObject({ id: 'shopee-verification', platform: 'shopee', count: 3 });
        expect(page.D.appState(page.D.APP.weesh)).toBe('crit');
        expect(page.D.RULES[12]).toEqual(['需要人為介入', 'Wishlist.ai 上架排程', expect.stringMatching(/自己解不了/), 'crit']);
        page.D.latest.facts.weesh.attention = board([]);
        page.D.computeAlerts(at);
        expect(page.D.ALERTS).toEqual([]);
    });

    // 問題回饋與排程判斷 (Hank, 2026-11-13): every recent report is an alert until the alert schedule closes it; the
    // schedule's note rides on each alert, and what only Hank can do becomes a severe alert that says what to do.
    test('reports become alerts, the schedule\'s notes ride on them, and what needs Hank is severe and says what to do', async () => {
        const t = iso => new Date(iso);
        const pool = fakePool({
            eclawFeedback: [{ id: 41, message: 'App 開不起來\n一直轉圈', category: 'bug', app_version: '1.2.3', source: 'android', created_at: String(Date.parse('2026-11-09T01:00:00Z')) }],
            fraudItems: [{ id: '11111111-1111-4111-8111-111111111111', category: 'balance', description: '第三關太難', app_version: '0.9 (21)', screen: 'stage3', created_at: t('2026-11-09T02:00:00Z') }],
            betaItems: [{ id: '7', app_id: 'alpha', rating: 2, continuation: 'maybe', comment: '', app_version: '1.0', platform: 'android', created_at: t('2026-11-09T03:00:00Z') },
                { id: '8', app_id: 'ghost', rating: 1, continuation: 'no', comment: 'not in the catalog', app_version: '1.0', platform: 'web', created_at: t('2026-11-09T03:30:00Z') }],
            hubFeedback: [{ source: 'timehut-line', ext_id: 'L1', app_id: 'alpha', channel: 'line', category: 'upload', message: '照片傳不上去', version: null, reporter: null, has_image: false, created_at: t('2026-11-09T04:00:00Z') }],
            hubNotes: [
                { ref: 'fb-fraud-11111111-1111-4111-8111-111111111111', app_id: null, state: 'done', title: null, note: '已記錄平衡調整', ask: null, standalone: false, by_who: 'schedule', created_at: t('2026-11-09T05:00:00Z'), updated_at: t('2026-11-09T05:00:00Z') },
                { ref: 'fb-beta-7', app_id: 'alpha', state: 'auto', title: null, note: '沒有文字的低分評價，已記下', ask: null, standalone: false, by_who: 'schedule', created_at: t('2026-11-09T05:00:00Z'), updated_at: t('2026-11-09T05:00:00Z') },
                { ref: 'fb-timehut-line-L1', app_id: 'alpha', state: 'human', title: '拾光上傳失敗要修', note: '看起來是伺服器擋下大檔', ask: '請決定要不要開 session 修上傳上限', standalone: false, by_who: 'schedule', created_at: t('2026-11-09T05:00:00Z'), updated_at: t('2026-11-09T06:00:00Z') },
                { ref: 'human-line-quota', app_id: 'alpha', state: 'human', title: 'LINE 推播額度快用完', note: '本月已用 70%', ask: '請決定是否升級 LINE 方案', standalone: true, by_who: 'schedule', created_at: t('2026-11-09T07:00:00Z'), updated_at: t('2026-11-09T07:00:00Z') },
                { ref: 'rating-alpha', app_id: 'alpha', state: 'human', title: 'Alpha 評分偏低', note: '最近兩則一星評論都在說同一個錯誤', ask: '請看評論決定要不要回覆', standalone: false, by_who: 'schedule', created_at: t('2026-11-09T07:00:00Z'), updated_at: t('2026-11-09T07:00:00Z') }],
        });
        const dir = portfolioFixture(), file = path.join(dir, 'app-catalog.json'), catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
        catalog.apps.push({ name: 'EClawbot', communityId: 'eclawbot', webUrl: 'https://eclawbot.com/' });
        fs.writeFileSync(file, JSON.stringify(catalog));
        const page = await loadPage({ pool, portfolioDir: dir });
        page.D.latest.rating.alpha.value = 3.2;
        page.D.computeAlerts(Date.parse('2026-11-10T00:00:00Z'));
        const by = Object.fromEntries(page.D.ALERTS.map(a => [a.ref, a]));
        // the closed report is gone; the one from an app outside the catalog never arrives
        expect(by['fb-fraud-11111111-1111-4111-8111-111111111111']).toBeUndefined();
        expect(Object.keys(by).filter(r => r.startsWith('fb-'))).toEqual(['fb-timehut-line-L1', 'fb-beta-7', 'fb-eclaw-41']);
        // not looked at yet: a warning with the report's own words
        expect(by['fb-eclaw-41']).toMatchObject({ id: 'feedback-eclaw', sev: 'warn', app: 'eclawbot', title: 'EClawbot 問題回饋：APP 內回報・錯誤', detail: 'App 開不起來 一直轉圈', quote: 'App 開不起來\n一直轉圈', triage: null, rule: '新的問題回饋' });
        expect(by['fb-eclaw-41'].basis).toMatchObject({ source: 'eclaw', version: '1.2.3', channel: 'android' });
        // being handled: information, with the schedule's note
        expect(by['fb-beta-7']).toMatchObject({ sev: 'info', title: 'Alpha 問題回饋：作品集內測回饋・2 星', detail: '（沒有文字）', triage: { state: 'auto', label: '排程處理中', note: '沒有文字的低分評價，已記下' } });
        // needs Hank: severe, says what to do, keeps the report
        expect(by['fb-timehut-line-L1']).toMatchObject({ sev: 'crit', title: '需要你處理：拾光上傳失敗要修', detail: '請決定要不要開 session 修上傳上限', ask: '請決定要不要開 session 修上傳上限', quote: '照片傳不上去', triage: { state: 'human' } });
        // a computed alert the schedule says only Hank can clear is escalated in place, not duplicated
        expect(by['rating-alpha']).toMatchObject({ id: 'rating-alpha', sev: 'crit', title: '需要你處理：Alpha 評分偏低', ask: '請看評論決定要不要回覆', triage: { state: 'human', note: '最近兩則一星評論都在說同一個錯誤' } });
        expect(page.D.ALERTS.filter(a => a.ref === 'rating-alpha')).toHaveLength(1);
        // a problem the schedule found that no rule shows
        expect(by['human-line-quota']).toMatchObject({ id: 'human', sev: 'crit', title: '需要你處理：LINE 推播額度快用完', ask: '請決定是否升級 LINE 方案', rule: '排程請你處理', app: 'alpha' });
        expect(page.D.RULES.slice(13).map(r => [r[0], r[3]])).toEqual([['新的問題回饋', 'warn'], ['排程請你處理', 'crit'], ['已略過的類似警告', 'info'], ['拾光帳號空間快滿', 'warn'], ['拾光上傳被伺服器拒收', 'warn'],
            ['拾光 LINE 收件卡住', 'warn'], ['拾光 LINE 收件無法處理', 'warn'], ['拾光 LINE 收件失敗', 'warn'],
            ['浪浪地圖嚴重檢舉', 'crit'], ['浪浪地圖檢舉', 'warn'], ['浪浪地圖照片沒通過審核', 'warn'], ['浪浪地圖照片自動審核卡住', 'warn'], ['浪浪地圖大量張貼', 'warn'], ['浪浪地圖疑似重複標記', 'info'],
            ['浪浪地圖照片等 Mac 判斷超過一天', 'warn'], ['浪浪地圖 Mac 可能判錯', 'warn'], ['Agent 動態少畫了 Muse', 'warn'], ['主機往外的線路不穩', 'warn']]);
        // once the schedule closes the escalation, it is gone
        // the page lists what needs Hank first, then severe, warning, information
        expect(page.D.byUrgency(page.D.ALERTS).slice(0, 3).map(a => a.ref)).toEqual(['rating-alpha', 'fb-timehut-line-L1', 'human-line-quota']);
        expect(page.D.byUrgency(page.D.ALERTS).at(-1).sev).toBe('info');
        page.D.inbox.notes = page.D.inbox.notes.filter(n => n.ref !== 'human-line-quota');
        page.D.computeAlerts(Date.parse('2026-11-10T00:00:00Z'));
        expect(page.D.ALERTS.map(a => a.ref)).not.toContain('human-line-quota');
    });

    test('the alerts answer carries the schedule\'s decision, the report\'s words and what Hank is asked to do', async () => {
        const pool = fakePool({ hubFeedback: [{ source: 'timehut-app', ext_id: 'A1', app_id: 'alpha', channel: 'android-play', category: null, message: '閃退', version: '1.0.18', reporter: '小…明', has_image: true, created_at: new Date('2026-11-09T04:00:00Z') }],
            hubNotes: [{ ref: 'fb-timehut-app-A1', app_id: 'alpha', state: 'auto', title: null, note: '已確認是 1.0.17 的已知問題，1.0.18 修好', ask: null, standalone: false, by_who: 'schedule', created_at: new Date('2026-11-09T05:00:00Z'), updated_at: new Date('2026-11-09T05:00:00Z') }] });
        const { routers } = mount({ pool });
        const answer = await routers.alerts.load({ fresh: true });
        const a = answer.alerts.find(x => x.id === 'fb-timehut-app-A1');
        expect(a).toMatchObject({ type: 'feedback-timehut-app', severity: 'info', quote: '閃退', ask: null, triage: { state: 'auto', note: '已確認是 1.0.17 的已知問題，1.0.18 修好' } });
        expect(a.basis).toMatchObject({ hasImage: true, version: '1.0.18', channel: 'android-play' });
    });

    // 以後略過類似警告 (Hank, 2026-11-13): a muted kind folds into one information item that stays, even with no members.
    test('警示的圖從資料庫一路帶到警示頁（12/21 上線後發現：資料只複製部分欄位，漏了 alertImages）', async () => {
        const at = new Date('2026-11-09T07:00:00Z');
        const pool = fakePool({ hubNotes: [{ ref: 'human-card748-uiux', app_id: null, state: 'human', title: '注音碰邊框', note: '值班建的', ask: '看圖選 A／B', standalone: true, by_who: 'commander', created_at: at, updated_at: at }],
            alertImages: [{ id: 7, ref: 'human-card748-uiux', filename: 'a.webp', mime: 'image/webp', size: 2048, uploaded_by: 'commander', created_at: at }] });
        const page = await loadPage({ pool });
        expect(page.D.inbox.alertImages['human-card748-uiux']).toHaveLength(1);
        page.D.computeAlerts(Date.parse('2026-11-09T08:00:00Z'));
        const a = page.D.ALERTS.find(x => x.ref === 'human-card748-uiux');
        expect(a.images).toEqual([expect.objectContaining({ id: 7, filename: 'a.webp', url: '/api/aihankapps/hub/alert-images/human-card748-uiux/7' })]);
    });

    test('a muted kind folds into one information item; the app page lists the alerts behind the sidebar dot', async () => {
        const pool = fakePool({ hubMutes: [{ type: 'rating-alpha', label: 'Alpha 的評分偏低', sample_ref: 'rating-alpha', created_at: new Date('2026-11-09T00:00:00Z') },
            { type: 'collector-stale-summit', label: '活字戰紀伺服器的數據超過一天沒更新', sample_ref: null, created_at: new Date('2026-11-09T01:00:00Z') }],
        hubNotes: [{ ref: 'human-line-quota', app_id: 'alpha', state: 'human', title: 'LINE 推播額度快用完', note: '已用 70%', ask: '請決定是否升級方案', standalone: true, by_who: 'schedule', created_at: new Date('2026-11-09T07:00:00Z'), updated_at: new Date('2026-11-09T07:00:00Z') }] });
        const page = await loadPage({ pool });
        page.D.latest.rating.alpha.value = 3.2;
        page.D.computeAlerts(Date.parse('2026-11-05T00:00:00Z'));
        const by = Object.fromEntries(page.D.ALERTS.map(a => [a.ref, a]));
        expect(by['rating-alpha']).toBeUndefined();
        expect(by['muted-rating-alpha']).toMatchObject({ id: 'muted', sev: 'info', title: '已略過：Alpha 的評分偏低（目前 1 件）', rule: '已略過的類似警告', app: 'alpha' });
        expect(by['muted-rating-alpha'].muted.members.map(m => m.ref)).toEqual(['rating-alpha']);
        // a mute with nothing in it right now stays, so it can be undone
        expect(by['muted-collector-stale-summit']).toMatchObject({ sev: 'info', title: '已略過：活字戰紀伺服器的數據超過一天沒更新（目前 0 件）', basis: { count: 0, members: [] } });
        // the schedule's own asks and people's reports are never folded
        expect(page.D.mutable({ id: 'human' })).toBe(false);
        expect(['feedback-eclaw', 'feedback-fraud', 'feedback-beta', 'feedback-timehut-app', 'feedback-timehut-line'].map(id => page.D.mutable({ id }))).toEqual([false, false, false, false, false]);
        expect(page.D.mutable({ id: 'feedback-eclaw-health' })).toBe(true);
        expect(by['human-line-quota']).toMatchObject({ sev: 'crit' });
        // what colours Alpha in the sidebar is what its page lists; an information fold alone does not colour it
        expect(page.D.alertsFor(page.D.APP.alpha).map(a => a.ref).sort()).toEqual(['human-line-quota', 'muted-rating-alpha']);
        expect(page.D.appState(page.D.APP.alpha)).toBe('crit');
        page.D.inbox.notes = [];
        page.D.computeAlerts(Date.parse('2026-11-05T00:00:00Z'));
        expect(page.D.appState(page.D.APP.alpha)).toBe('live');
        // undoing the mute brings the alert back on its own
        page.D.inbox.mutes = [];
        page.D.computeAlerts(Date.parse('2026-11-05T00:00:00Z'));
        expect(page.D.ALERTS.map(a => a.ref)).toContain('rating-alpha');
    });

    // 確認與對策 (Hank, 2026-11-13): 「"確認，我知道了" 旁邊加 對話框讓我可以輸入對策…按下後 側邊欄位的APP的警告或嚴重的icon也要
    // 一起關閉 並且排程可以讀取我是否按了該狀態以及讀取對策」. The confirmation lives on the server, by notification ID.
    test('a confirmed alert stops colouring the sidebar, carries the countermeasure, and the schedule can read both', async () => {
        const at = new Date('2026-11-09T08:00:00Z'), note = { app_id: 'alpha', state: 'human', title: 'LINE 推播額度快用完', note: '已用 70%', ask: '請決定是否升級方案', standalone: true, by_who: 'schedule' };
        const pool = fakePool({
            hubNotes: [{ ref: 'human-line-quota', ...note, created_at: new Date('2026-11-09T07:00:00Z'), updated_at: new Date('2026-11-09T07:00:00Z') },
                { ref: 'gone-alert@20261108', ...note, state: 'done', standalone: false, note: '已讀到對策：照做了', created_at: new Date('2026-11-09T09:00:00Z'), updated_at: new Date('2026-11-09T09:00:00Z') }],
            hubAcks: [{ ref: 'human-line-quota', title: '需要你處理：LINE 推播額度快用完', plan: '先不升級，月底再看', acked_at: at, plan_at: at },
                { ref: 'gone-alert@20261108', title: '已經解除的警示', plan: '以後這類不用管', acked_at: at, plan_at: at },
                { ref: 'other-gone@20261108', title: '只按了確認', plan: null, acked_at: at, plan_at: null }] });
        const page = await loadPage({ pool });
        page.D.computeAlerts(Date.parse('2026-11-05T00:00:00Z'));
        const quota = page.D.ALERTS.find(a => a.ref === 'human-line-quota');
        expect(quota).toMatchObject({ sev: 'crit', ack: { at: at.getTime(), plan: '先不升級，月底再看', planAt: at.getTime() } });
        expect(page.D.isAcked(quota)).toBe(true);
        // still listed on the app's page, but the dot in the sidebar is gone
        expect(page.D.alertsFor(page.D.APP.alpha).map(a => a.ref)).toEqual(['human-line-quota']);
        expect(page.D.appState(page.D.APP.alpha)).toBe('live');
        // taking the confirmation back brings the dot back; a confirmation of another occurrence does not cover this one
        page.D.inbox.acks = [{ ref: 'human-line-quota@older', at: 1, plan: null, planAt: null }];
        page.D.computeAlerts(Date.parse('2026-11-05T00:00:00Z'));
        expect(page.D.ALERTS.find(a => a.ref === 'human-line-quota').ack).toBeNull();
        expect(page.D.appState(page.D.APP.alpha)).toBe('crit');

        // what the alert schedule reads (scripts/aihankapps-hub-alerts.js prints this answer)
        const { routers } = mount({ pool });
        const answer = await routers.alerts.load({ fresh: true });
        expect(answer.alerts.find(a => a.id === 'human-line-quota').ack).toEqual({ at: at.getTime(), atTaipei: expect.stringContaining('2026-11-09 16:00'), plan: '先不升級，月底再看', planAt: at.getTime(), ask: null, choice: null });
        expect(answer.alerts.filter(a => a.id !== 'human-line-quota').every(a => a.ack === null)).toBe(true);
        expect(answer.acks.map(k => [k.id, k.active, k.answered, k.plan])).toEqual([
            ['human-line-quota', true, false, '先不升級，月底再看'],        // the schedule's note is older than the countermeasure
            ['gone-alert@20261108', false, true, '以後這類不用管'],          // cleared, and answered by a later note
            ['other-gone@20261108', false, false, null]]);
        expect(answer.acks[1].triage).toMatchObject({ state: 'done', note: '已讀到對策：照做了' });
    });

    // Claude 的週用量 (Hank, 2026-11-13「右上角用類似電池量來顯示claude剩餘周用量」): a meter the collector imports, belonging to no app.
    test('the Claude usage meter reaches the page from its own source', async () => {
        const quota = { windows: [{ id: 'week', label: '本週・所有模型', usedPct: 44, resetsAt: Date.UTC(2026, 10, 18, 14), resetsText: 'Nov 18 at 10pm (Asia/Taipei)' }, { id: 'week-fable', label: '本週・Fable', usedPct: 37, resetsAt: null }] };
        const collected = new Date('2026-11-10T12:00:00Z');
        const page = await loadPage({ pool: fakePool({ hubSources: [{ id: 'claude-usage', collected_at: collected, imported_at: collected, detail: { values: 0, facts: 0, notes: [], quota } },
            { id: 'summit', collected_at: collected, imported_at: collected, detail: { values: 3, facts: 1, notes: [] } }] }) });
        expect(page.D.quota()).toEqual({ plan: null, windows: quota.windows, at: collected.getTime() });
        expect(page.D.sources.imports.collectors.summit.quota).toBeUndefined();
        expect(page.D.sourceRows().find(r => r.name === 'Claude 用量')).toMatchObject({ freq: '每小時', state: 'ok', note: '由 Mac 送來，約每小時更新一次' });
        expect((await loadPage()).D.quota()).toBeNull();           // never imported: no battery
    });

    test('when the operations API is down the rest still loads, and the sources list says what is missing', async () => {
        const { D, day, clock } = await loadPage({ opsDown: true });
        expect(D.ops.ok).toBe(false);
        expect(D.total('installs', D.APPS, day('2026-10-21'), day('2026-10-28'))).toBe(6);
        expect(D.total('listed', D.APPS, day('2026-11-08'), day('2026-11-10'))).toBeNull();
        // the alert waits until the API has been failing for ninety seconds (2026-12-15); the sources list says at once what is missing
        expect(D.ALERTS.map(a => a.id)).not.toContain('ops-down');
        clock.t += 90000;
        await D.refreshLive();
        expect(D.ALERTS.map(a => a.id)).toContain('ops-down');
        const rows = D.sourceRows();
        expect(rows.find(r => r.name === '營運數據').state).toBe('crit');
        expect(rows.filter(r => r.state === 'ok').map(r => r.name)).toEqual(['商店報表', '作品集流量', '作品集互動', 'EClaw 帳號', 'EClaw 對話', '夢話夥伴後台', '問題回饋', '問題回饋與排程判斷', 'EClaw 付款', '兒童 App 遊玩量', '後台服務檢查', 'REBOUND 遊戲伺服器']);
        expect(rows.filter(r => r.state === 'none').map(r => r.name)).toEqual(['活字戰紀伺服器', 'Wishlist.ai 後台', '浪浪地圖通報統計', '浪浪地圖每日違規與通報', 'Wishlist.ai 帳戶明細', 'Wishlist.ai 代問紀錄', '後台資源', '時光相簿伺服器', '上架警示板', 'Claude 用量', 'Agent 動態', '拾光 APP 內問題回饋', '拾光 LINE 問題回饋', 'Discord 問題回報', '其他 APP 的使用紀錄', '商店的內購金額']);
        // the per-account source says how often it runs and, once imported, exactly what it carries (not "counts only")
        expect(rows.find(r => r.name === 'Wishlist.ai 帳戶明細')).toMatchObject({ freq: '每小時', cover: 'Wishlist.ai', note: '還沒有匯入過' });
        expect(rows.find(r => r.name === 'Wishlist.ai 代問紀錄')).toMatchObject({ freq: '每小時', cover: 'Wishlist.ai', note: '還沒有匯入過' });
        expect(rows.find(r => r.name === '商店報表').note).toBe('Google 到 10/27、Apple 到 10/29、AdMob 到 11/1');
    });
});

describe('admin hub: account sign-ups per app', () => {
    function portfolioWithAccounts() {
        const dir = portfolioFixture(), file = path.join(dir, 'app-catalog.json'), catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
        catalog.apps.push({ name: 'EClawbot', communityId: 'eclawbot', webUrl: 'https://eclawbot.com/' }, { name: 'Wishlist.ai', communityId: 'weesh', webUrl: 'https://example.com/' },
            { name: '時光相簿', communityId: 'timehut', webUrl: 'https://example.com/t' });
        fs.writeFileSync(file, JSON.stringify(catalog));
        return dir;
    }
    test('apps with accounts get counts only; an app without a reader says so; the rest have no account feature', async () => {
        const pool = fakePool({ hubFacts: [{ app_id: 'weesh', key: 'usersTotal', value: { label: '註冊帳號總數', value: 40, unit: '個' }, source: 'wishlist', observed_at: new Date(NOW - 7200000) },
            { app_id: 'weesh', key: 'accountsNew7d', value: { label: '近 7 天', value: 2, unit: '個' }, source: 'wishlist', observed_at: new Date(NOW - 7200000) },
            { app_id: 'timehut', key: 'accountsTotal', value: { label: '註冊帳號總數', value: 9, unit: '個' }, source: 'timehut', observed_at: new Date(NOW - 3600000) },
            { app_id: 'timehut', key: 'accountsNew7d', value: { label: '近 7 天', value: 1, unit: '個' }, source: 'timehut', observed_at: new Date(NOW - 3600000) },
            { app_id: 'timehut', key: 'accountsNew30d', value: { label: '近 30 天', value: 4, unit: '個' }, source: 'timehut', observed_at: new Date(NOW - 3600000) }] });
        const { app } = mount({ pool, portfolioDir: portfolioWithAccounts() });
        expect((await (await request(app)).get('/api/aihankapps/hub/accounts')).status).toBe(401);
        expect((await as((await request(app)).get('/api/aihankapps/hub/accounts'), 'member')).status).toBe(403);
        const res = await as((await request(app)).get('/api/aihankapps/hub/accounts'), 'admin');
        expect(res.status).toBe(200);
        const by = Object.fromEntries(res.body.accounts.map(r => [r.app, r]));
        expect([by.eclawbot.status, by.eclawbot.total, by.eclawbot.new7d, by.eclawbot.new30d, by.eclawbot.observedAt]).toEqual(['connected', 12, 1, 3, NOW]);
        expect([by.weesh.status, by.weesh.total, by.weesh.new7d, by.weesh.new30d, by.weesh.observedAt]).toEqual(['connected', 40, 2, null, NOW - 7200000]);
        expect([by.timehut.status, by.timehut.total, by.timehut.new7d, by.timehut.new30d, by.timehut.observedAt]).toEqual(['connected', 9, 1, 4, NOW - 3600000]);
        expect(by.timehut.source).toMatch(/只回數字/);
        expect(hub.ACCOUNT_APPS.filter(r => r.status === 'not_connected')).toEqual([]);
        expect([by.alpha.status, by.alpha.total, by.alpha.note]).toEqual(['none', null, '這款 APP 沒有帳號註冊功能。']);
        expect(hub.ACCOUNT_APPS.find(r => r.app === 'vibe-empire').status).toBe('unknown');
        expect(hub.ACCOUNT_APPS.find(r => r.app === 'rebound').note).toMatch(/訪客帳號/);
        // the same rows travel with the page's data answer; nothing but counts
        const data = await as((await request(app)).get('/api/aihankapps/hub/data'), 'admin');
        expect(data.body.accounts).toEqual(res.body.accounts);
        expect(Object.keys(by.eclawbot).sort()).toEqual(['app', 'name', 'new30d', 'new7d', 'note', 'observedAt', 'source', 'status', 'total']);
    });
});

describe('admin hub: notification IDs and the alert lookup', () => {
    const worker = (id, extra) => ({ id, name: id === 'timehut-mcode' ? '時光相簿人物／影片辨識' : id, processOnline: true, coverage: 'between_job_heartbeat', ...extra });
    const opsWith = workers => async url => ({ ok: true, status: 200, json: async () => (url.endsWith('/latest')
        ? { success: true, status: { workers }, listing: null, chatPending: { pendingCount: 0 }, workTotals: { totals: {} }, cpuFreshness: { dataFresh: true }, updatedAt: { latestStatus: new Date(NOW - 60000).toISOString() } }
        : { success: true, series: [] }) });
    test('every alert has a stable ID, and an administrator can look it up with its source, rule and raw values', async () => {
        const down = worker('timehut-mcode', { health: 'degraded', lastPollAt: NOW - 30000, lastPollStatus: 503, lastErrorAt: NOW - 30000, recordedErrorKind: 'poll',
            issues: ['heartbeat_or_poll_not_current', 'server_poll_failed', 'recorded_error_without_later_result'],
            issueDetails: [{ code: 'heartbeat_or_poll_not_current', since: NOW - 30000 }, { code: 'server_poll_failed', since: NOW - 30000, httpStatus: 503 }, { code: 'recorded_error_without_later_result', since: NOW - 30000 }] });
        const asked = [];
        const fetchOps = async url => { asked.push(url); return opsWith([down])(url); };
        const { app } = mount({ fetchOps });
        expect((await (await request(app)).get('/api/aihankapps/hub/alerts')).status).toBe(401);
        expect((await as((await request(app)).get('/api/aihankapps/hub/alerts/store-stale'), 'member')).status).toBe(403);
        const list = await as((await request(app)).get('/api/aihankapps/hub/alerts'), 'admin');
        expect(list.status).toBe(200);
        expect(list.body.alerts.map(a => a.id)).toEqual(['worker-bad-timehut-mcode.server_poll_failed', 'store-stale@20261102-1639']);
        expect(asked.sort()).toEqual(['/api/aihankapps/ops/catalog', '/api/aihankapps/ops/latest']);   // nothing else is fetched
        const one = await as((await request(app)).get('/api/aihankapps/hub/alerts/worker-bad-timehut-mcode.server_poll_failed'), 'admin');
        expect(one.status).toBe(200);
        expect(one.body.matchedBy).toBe('id');
        expect(one.body.alert).toMatchObject({ type: 'worker-bad-timehut-mcode', severity: 'warn', title: '時光相簿人物／影片辨識：伺服器回錯誤', rule: 'worker 狀態異常',
            condition: '監控回報「異常」或「部分異常」', app: 'timehut', since: NOW - 30000, sinceTaipei: '2026-11-10 20:59 (Asia/Taipei)' });
        expect(one.body.alert.source).toMatch(/MiniMax worker 監控/);
        expect(one.body.alert.basis).toMatchObject({ workerId: 'timehut-mcode', lastPollStatus: 503, lastErrorAt: NOW - 30000, recordedErrorKind: 'poll' });
        expect(one.body.alert.basisTaipei.lastPollAt).toBe('2026-11-10 20:59 (Asia/Taipei)');
        // an older ID of the same alert type still finds it, and says so; an unknown one lists what is active
        const older = await as((await request(app)).get('/api/aihankapps/hub/alerts/worker-bad-timehut-mcode.item_processing_failed'), 'admin');
        expect([older.status, older.body.matchedBy, older.body.alert.id]).toEqual([200, 'type', 'worker-bad-timehut-mcode.server_poll_failed']);
        const gone = await as((await request(app)).get('/api/aihankapps/hub/alerts/ops-stale'), 'admin');
        expect([gone.status, gone.body.activeIds]).toEqual([404, ['worker-bad-timehut-mcode.server_poll_failed', 'store-stale@20261102-1639']]);
        expect((await as((await request(app)).get('/api/aihankapps/hub/alerts/' + encodeURIComponent('a b<')), 'admin')).status).toBe(400);
    });
    test('the hub reader key reads the alerts as an administrator sees them, and opens nothing else', async () => {
        const KEY = 'reader-key-' + '0123456789abcdef'.repeat(2);
        const bearer = (req, key = KEY) => req.set('authorization', 'Bearer ' + key);
        const { app, state } = mount({ fetchOps: opsWith([]), readKey: KEY });
        const admin = await as((await request(app)).get('/api/aihankapps/hub/alerts'), 'admin');
        const list = await bearer((await request(app)).get('/api/aihankapps/hub/alerts'));
        expect(list.status).toBe(200);
        expect(list.body.alerts.map(a => a.id)).toEqual(admin.body.alerts.map(a => a.id));
        expect(list.body.alerts.map(a => a.id)).toContain('store-stale@20261102-1639');
        expect(list.headers['cache-control']).toMatch(/private, no-store/);
        const one = await bearer((await request(app)).get('/api/aihankapps/hub/alerts/store-stale@20261102-1639'));
        expect([one.status, one.body.matchedBy, one.body.alert.id]).toEqual([200, 'id', 'store-stale@20261102-1639']);
        expect((await bearer((await request(app)).head('/api/aihankapps/hub/alerts'))).status).toBe(200);
        // a wrong, partial or bare key is just a request without a session
        expect((await bearer((await request(app)).get('/api/aihankapps/hub/alerts'), KEY + 'x')).status).toBe(401);
        expect((await bearer((await request(app)).get('/api/aihankapps/hub/alerts'), KEY.slice(1))).status).toBe(401);
        expect((await (await request(app)).get('/api/aihankapps/hub/alerts').set('authorization', KEY)).status).toBe(401);
        // every other path and every write still needs the administrator session
        for (const url of ['/data', '/services', '/accounts', '/qa/timehut', '/nope']) expect((await bearer((await request(app)).get('/api/aihankapps/hub' + url))).status).toBe(401);
        expect((await bearer((await request(app)).get('/api/aihankapps/hub/access'))).body.admin).toBe(false);
        const write = await bearer((await request(app)).post('/api/aihankapps/hub/acks')).set('origin', 'https://eclawbot.com').send({ ref: 'store-stale@20261102-1639', title: 'x' });
        expect(write.status).toBe(401);
        expect((await bearer((await request(app)).delete('/api/aihankapps/hub/mutes/feedback-eclaw-health')).set('origin', 'https://eclawbot.com')).status).toBe(401);
        // POST /alerts is the commander-escalate sink (#38 v1.2): passcode identities only, the reader key gets 401.
        expect((await bearer((await request(app)).post('/api/aihankapps/hub/alerts')).set('origin', 'https://eclawbot.com')).status).toBe(401);
        expect((await bearer((await request(app)).get('/AiHankApps/hub/hub-app.js'))).status).toBe(401);
        // and it waits for the server to be ready like everything else
        state.ready = false;
        expect((await bearer((await request(app)).get('/api/aihankapps/hub/alerts'))).status).toBe(503);
    });
    test('with no reader key configured, or one too short or with spaces, a bearer value opens nothing', async () => {
        for (const readKey of [undefined, '', 'short-key', ' '.repeat(40), 'a'.repeat(20) + ' ' + 'b'.repeat(20)]) {
            const { app } = mount({ fetchOps: opsWith([]), readKey });
            expect((await (await request(app)).get('/api/aihankapps/hub/alerts').set('authorization', 'Bearer ' + (readKey || ''))).status).toBe(401);
        }
    });
    test('a worker the monitor reports healthy again raises no alert', async () => {
        const healed = worker('timehut-mcode', { health: 'healthy', lastPollAt: NOW - 30000, lastPollStatus: 200, lastErrorAt: NOW - 26 * 60000, recordedErrorKind: 'poll', issues: [], issueDetails: [] });
        const { app } = mount({ fetchOps: opsWith([healed]) });
        const list = await as((await request(app)).get('/api/aihankapps/hub/alerts'), 'admin');
        expect(list.body.alerts.map(a => a.id)).toEqual(['store-stale@20261102-1639']);
    });
    // 2026-12-15 (second fix): the alerts answer and the operator script compute once; they have no earlier reads to count
    // with like the page has. A failed read of ops/latest is judged by the run of failures it belongs to: the run the ops
    // server itself remembers (failingSince in its failing answer), or, in the operator script, one it watches itself by
    // reading again every 15 s. Either way it is 營運數據讀不到 only once the run has lasted 90 s, as on the page.
    // 2026-12-15 18:31: the script ran in a container whose server was still loading its data. That server answers 503 on
    // every /api route for several seconds; two reads five seconds apart both fell inside it, and a severe alert went out.
    const waiting = () => { const waits = []; return { waits, wait: async ms => { waits.push(ms); } }; };
    // A clock the waits move: the operator script waits for real.
    const ticking = (start = NOW) => { const c = { t: start, waits: [] }; c.now = () => c.t; c.wait = async ms => { c.waits.push(ms); c.t += ms; }; return c; };
    const STARTING = { success: false, message: 'Server starting up — please retry in a few seconds' };
    // ops/latest answers `failing(read number, url)` until it returns null; catalog and everything else answer normally.
    // failing: { status, body } for an error answer, 'throws' for no answer at all.
    const opsFailing = (failing, { catalogToo = false } = {}) => {
        const asked = [], good = opsWith([]);
        return { asked, latestReads: () => asked.filter(url => url.endsWith('/latest')).length, fetchOps: async url => {
            asked.push(url);
            const bad = url.endsWith('/latest') || (catalogToo && url.endsWith('/catalog')) ? failing(asked.filter(u => u === url).length) : null;
            if (!bad) return good(url);
            if (bad === 'throws') throw new TypeError('fetch failed');
            return { ok: false, status: bad.status || 503, json: async () => bad.body };
        } };
    };
    const script = () => require('../../scripts/aihankapps-hub-alerts');
    const runScript = (clock, fetchOps, more = {}) => script().compute({ pool: fakePool(), now: clock.now, wait: clock.wait, fetchOps, portfolioDir: portfolioFixture(), services: [],
        probe: async () => { throw new Error('nothing to ask'); }, ...more });
    const opsDown = answer => answer.alerts.find(a => a.type === 'ops-down') || null;

    test('the rule is the page\'s own: 90 s, read every 15 s', () => {
        const sandbox = { window: {}, fetch: async () => ({}), encodeURIComponent, Date };
        vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-data.js'), 'utf8'), sandbox);
        expect([hub.DOWN_AFTER_MS, sandbox.window.HubData.OPS_DOWN_AFTER, hub.WATCH_EVERY_MS]).toEqual([90000, 90000, 15000]);
        // reads fall every 15 s after the first failure, the last when the run reaches 90 s, however long each one took
        expect([hub.nextReadIn({ first: NOW, reads: 1, until: NOW + 90000, t: NOW + 8000 }), hub.nextReadIn({ first: NOW, reads: 6, until: NOW + 90000, t: NOW + 89999 }),
            hub.nextReadIn({ first: NOW, reads: 2, until: NOW + 20000, t: NOW + 16000 }), hub.nextReadIn({ first: NOW, reads: 3, until: NOW + 90000, t: NOW + 99000 })]).toEqual([7000, 1, 4000, 0]);
    });
    test('the operator script in a container whose server is still starting (2026-12-15 18:31) raises nothing: it reads again and the server answers', async () => {
        const clock = ticking(), ops = opsFailing(() => (clock.t < NOW + 13000 ? { status: 503, body: STARTING } : null), { catalogToo: true });
        const answer = await runScript(clock, ops.fetchOps);
        expect(answer.alerts.map(a => a.id)).toEqual(['store-stale@20261102-1639']);
        expect([ops.latestReads(), clock.waits]).toEqual([2, [15000]]);
        expect(ops.asked.filter(url => url.endsWith('/catalog')).length).toBe(2);          // the catalog, refused in the same seconds, is read once more
    });
    test.each([['a starting server\'s 503', { status: 503, body: STARTING }], ['no answer at all', 'throws'], ['the ops server\'s own 503, failing since this read', 'self']])(
        'the operator script reports 營運數據讀不到 once ops/latest has failed for 90 s (%s), with since its first failure', async (_name, how) => {
            const clock = ticking();
            const ops = opsFailing(() => (how === 'self' ? { status: 503, body: { success: false, errorCode: 'OPS_UNAVAILABLE', failingSince: clock.t } } : how));
            const answer = await runScript(clock, ops.fetchOps);
            expect(opsDown(answer)).toMatchObject({ id: 'ops-down', severity: 'crit', since: NOW, basis: { opsOk: false, firstFailedAt: NOW, lastFailedAt: NOW + 90000 } });
            expect([ops.latestReads(), clock.waits, answer.computedAt]).toEqual([7, Array(6).fill(15000), NOW + 90000]);
        });
    test('the operator script trusts the ops server\'s memory: a run it says began 2 minutes ago is reported at once, one 60 s old after 30 s more', async () => {
        const old = ticking(), early = opsFailing(() => ({ status: 503, body: { success: false, errorCode: 'OPS_UNAVAILABLE', failingSince: NOW - 120000 } }));
        expect([opsDown(await runScript(old, early.fetchOps)).since, early.latestReads(), old.waits]).toEqual([NOW - 120000, 1, []]);
        const recent = ticking(), later = opsFailing(() => ({ status: 503, body: { success: false, errorCode: 'OPS_UNAVAILABLE', failingSince: NOW - 60000 } }));
        expect([opsDown(await runScript(recent, later.fetchOps)).since, later.latestReads(), recent.waits]).toEqual([NOW - 60000, 3, [15000, 15000]]);
        // a failingSince that is not a time, or lies in the future, is not believed
        for (const failingSince of ['soon', NOW + 3600000, -5]) {
            const c = ticking(), o = opsFailing(() => ({ status: 503, body: { success: false, failingSince } }));
            expect([opsDown(await runScript(c, o.fetchOps)).since, o.latestReads()]).toEqual([NOW, 7]);
        }
    });
    test.each([['a starting server\'s 503', { status: 503, body: STARTING }], ['no answer at all', 'throws'], ['a run the ops server began 30 s ago', { status: 503, body: { success: false, failingSince: NOW - 30000 } }]])(
        'the /alerts answer does not wait and raises nothing on one failed read: %s', async (_name, how) => {
            const ops = opsFailing(() => how), { waits, wait } = waiting();
            const { routers } = mount({ fetchOps: ops.fetchOps, wait });
            const answer = await routers.alerts.load({ fresh: true });
            expect([answer.alerts.map(a => a.id), ops.latestReads(), waits]).toEqual([['store-stale@20261102-1639'], 1, []]);
        });
    test('the /alerts answer reports 營運數據讀不到 when the ops server says its run has lasted 90 s, with that since', async () => {
        const ops = opsFailing(() => ({ status: 503, body: { success: false, errorCode: 'OPS_UNAVAILABLE', failingSince: NOW - 90000 } })), { waits, wait } = waiting();
        const { routers } = mount({ fetchOps: ops.fetchOps, wait });
        const answer = await routers.alerts.load({ fresh: true });
        expect(answer.alerts.map(a => a.id)).toEqual(['ops-down', 'store-stale@20261102-1639']);
        expect(answer.alerts[0]).toMatchObject({ type: 'ops-down', severity: 'crit', rule: '資料來源讀不到', since: NOW - 90000, basis: { opsOk: false, firstFailedAt: NOW - 90000, lastFailedAt: NOW } });
        expect(answer.alerts[0].condition).toMatch(/連續 90 秒以上/);
        expect([ops.latestReads(), waits]).toEqual([1, []]);
    });
    test('through the real ops server: the page\'s reads and the /alerts answer\'s own make one run, and one good read ends it', async () => {
        const opsModule = require('../../aihankapps-ops');
        const clock = { t: NOW }, db = { down: true };
        const pool = { query: async () => { if (db.down) throw new Error('connection refused'); return { rows: [], rowCount: 0 }; } };
        const opsApp = express(); opsApp.use('/api/aihankapps/ops', opsModule.createRouter(() => pool, { now: () => clock.t }));
        const get = async url => { const r = await (await request(opsApp)).get(url); return { ok: r.status === 200, status: r.status, json: async () => r.body }; };
        const { routers, state } = mount({ fetchOps: get });
        const down = async () => opsDown(await routers.alerts.load({ fresh: true }));
        expect(await down()).toBe(null);                                                 // the first failed read: a run of 0 s
        clock.t = state.clock = NOW + 60000; expect((await get('/api/aihankapps/ops/latest')).status).toBe(503);   // the page reads
        expect(await down()).toBe(null);                                                 // 60 s
        clock.t = state.clock = NOW + 95000;
        expect(await down()).toMatchObject({ since: NOW, basis: { firstFailedAt: NOW, lastFailedAt: NOW + 95000 } });
        db.down = false; clock.t = state.clock = NOW + 100000;
        expect(await down()).toBe(null);
        // a failure long after the last one is a new run, not the old one going on
        db.down = true; clock.t = state.clock = NOW + 100000 + 2 * 3600000;
        expect(await down()).toBe(null);
    });
    test('an ops API that answers is read once and nothing waits', async () => {
        const ops = opsFailing(() => null), { waits, wait } = waiting();
        const { routers } = mount({ fetchOps: ops.fetchOps, wait });
        await routers.alerts.load({ fresh: true });
        expect([ops.asked.slice().sort(), waits]).toEqual([['/api/aihankapps/ops/catalog', '/api/aihankapps/ops/latest'], []]);
        const clock = ticking(), same = opsFailing(() => null);
        await runScript(clock, same.fetchOps);
        expect([same.latestReads(), clock.waits]).toEqual([1, []]);
    });
    test('the alerts answer waits like the page for a back-end that fails one check', async () => {
        let wishlistUp = false;
        const fetchImpl = async url => ({ status: url.includes('//wishlist.') && !wishlistUp ? 503 : 200, body: null, json: async () => ({ status: 'ok', ok: true, workers: [], version: 'v9' }) });
        const { routers, state } = mount({ fetchImpl, fetchOps: opsWith([]) });
        const down = async () => (await routers.alerts.load({ fresh: true })).alerts.filter(a => a.type.startsWith('svc-down')).map(a => [a.type, a.since, a.basis.firstFailedAt]);
        const wishlist = () => routers.probes.latest().find(x => x.id === 'wishlist');
        await routers.probes.run();
        expect([wishlist().ok, wishlist().failingSince, await down()]).toEqual([false, NOW, []]);
        state.clock = NOW + 60000; await routers.probes.run();
        expect([wishlist().at, wishlist().failingSince, await down()]).toEqual([NOW + 60000, NOW, []]);
        state.clock = NOW + 120000; await routers.probes.run();
        expect(await down()).toEqual([['svc-down-wishlist', NOW, NOW]]);
        wishlistUp = true; state.clock = NOW + 180000; await routers.probes.run();
        expect([wishlist().ok, wishlist().failingSince, await down()]).toEqual([true, undefined, []]);
    });
    // The operator script's own service checks, the same way: a back-end that keeps failing for 90 s is 沒有回應.
    const SERVICES = [{ id: 'rebound', name: 'REBOUND 遊戲伺服器', apps: [], url: 'https://example.invalid/health' }, { id: 'summit', name: '巔峰之戰伺服器', apps: [], url: 'https://example.invalid/summit' }];
    const probing = (clock, upAt) => {
        const probed = [];
        return { probed, probe: async service => { probed.push(service.id); return { ok: service.id === 'summit' || clock.t >= upAt, status: clock.t >= upAt ? 200 : 503, ms: 12, at: clock.t }; } };
    };
    test('the operator script computes the same alerts from inside the container; a back-end that keeps failing is 沒有回應 after 90 s, since its first failed check', async () => {
        const clock = ticking(), p = probing(clock, Infinity);
        const answer = await runScript(clock, opsWith([]), { services: SERVICES, probe: p.probe });
        expect(answer.alerts.map(a => a.id)).toContain('store-stale@20261102-1639');      // the same alert, with the same ID, as the admin API gives
        expect(answer.alerts.find(a => a.type === 'svc-down-rebound')).toMatchObject({ severity: 'crit', rule: '後台服務沒有回應', since: NOW,
            basis: { serviceId: 'rebound', checkedAt: NOW + 90000, firstFailedAt: NOW } });
        expect([p.probed.filter(id => id === 'rebound').length, p.probed.filter(id => id === 'summit').length, clock.waits]).toEqual([7, 1, Array(6).fill(15000)]);
        expect(answer.computedAt).toBe(NOW + 90000);
    });
    test('in the operator script a back-end that is switching to a new deployment (failing 20 s) raises nothing; one that answers is asked once', async () => {
        const clock = ticking(), p = probing(clock, NOW + 20000);
        const answer = await runScript(clock, opsWith([]), { services: SERVICES, probe: p.probe });
        expect(answer.alerts.filter(a => a.type.startsWith('svc-down'))).toEqual([]);
        expect([p.probed.slice().sort(), clock.waits]).toEqual([['rebound', 'rebound', 'rebound', 'summit'], [15000, 15000]]);
    });
    test('a back-end that sleeps is not asked by the operator script; its last scheduled check is read instead (2026-12-04)', async () => {
        const script = require('../../scripts/aihankapps-hub-alerts');
        const sleeper = { id: 'rebound', name: 'REBOUND 遊戲伺服器', apps: [], url: 'https://example.invalid/health', everyMinutes: 180 };
        const run = async rows => {
            const pool = fakePool(), probed = [], asked = [];
            const query = pool.query;
            pool.query = async (sql, values) => { if (sql.includes('FROM aihankapps_hub_probes WHERE service')) { if (values[0] === '_line') return { rows: [] }; asked.push(values[0]); return { rows }; } return query(sql, values); };
            const answer = await script.compute({ pool, now: () => NOW, fetchOps: opsWith([]), portfolioDir: portfolioFixture(), services: [sleeper],
                probe: async service => { probed.push(service.id); return { ok: true, status: 200, ms: 5, at: NOW }; } });
            return { probed, asked, down: answer.alerts.some(a => a.type === 'svc-down-rebound') };
        };
        expect(await run([{ at: new Date(NOW - 3600000), checks: 1, failures: 1, ms_total: 0 }])).toEqual({ probed: [], asked: ['rebound'], down: true });
        expect(await run([{ at: new Date(NOW - 3600000), checks: 1, failures: 0, ms_total: 900 }])).toEqual({ probed: [], asked: ['rebound'], down: false });
        expect(await run([])).toEqual({ probed: [], asked: ['rebound'], down: false });
    });
    test('the page shows each ID with a copy button', () => {
        const app = fs.readFileSync(path.join(pageDir, 'hub-app.js'), 'utf8');
        expect(app).toMatch(/通知 ID/);
        expect(app).toMatch(/data-act="al-copy"/);
        expect(app).toMatch(/'al-copy': v => copyText\(v, '已複製通知 ID：' \+ v/);
    });
});

describe('admin hub: how it is wired in', () => {
    const source = fs.readFileSync(path.join(backendDir, 'index.js'), 'utf8');

    test('the page is reserved before public tracking and static files, behind the existing admin check', () => {
        const reserved = source.indexOf("app.use('/AiHankApps/hub', aihankappsHub.privateHeaders");
        expect(reserved).toBeGreaterThan(0);
        expect(reserved).toBeLessThan(source.indexOf('app.use(sitePageviews.pageviewMiddleware())'));
        expect(reserved).toBeLessThan(source.indexOf("app.use('/AiHankApps', express.static"));
        expect(source).toContain("if (!aihankappsHubSlot.page) return res.status(503).json({ success: false, error: 'Admin hub unavailable' });");
        expect(source).toContain('const aihankappsHubRouters = aihankappsHub.createRouters({\n    authMiddleware: adminAuth, adminMiddleware: adminCheck,\n    getPool: () => chatPool, getAuthPool: () => authModule.pool, isReady: () => persistenceReady,');
        expect(source).toContain('aihankappsHubSlot.page = aihankappsHubRouters.page;');
        // the service checks run in the deployed server only, never under tests, and can be switched off
        expect(source).toContain("if (process.env.AIHANKAPPS_HUB_COLLECTOR !== '0' && process.env.NODE_ENV !== 'test' && isProductionRuntime()) aihankappsHubRouters.probes.start();");
        expect(source).toContain("app.use('/api/aihankapps/hub', aihankappsHubRouters.api);");
        expect(source).toContain('const adminAuth = authModule.authMiddleware;');
    });

    test('the private page files stay protected and reuse only the public ops chart engine', () => {
        expect(fs.existsSync(path.join(backendDir, 'public', 'AiHankApps', 'hub'))).toBe(false);
        expect(fs.existsSync(path.join(backendDir, 'public', 'aihankapps-hub'))).toBe(false);
        for (const file of Object.keys(hub.PAGE_FILES)) expect(fs.existsSync(path.join(pageDir, file))).toBe(true);
        const html = fs.readFileSync(path.join(pageDir, 'index.html'), 'utf8');
        expect(html).toContain('<meta name="robots" content="noindex,nofollow">');
        const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
        expect(scripts.map(m => /src="([^"]+)"/.exec(m[1])[1])).toEqual(['/AiHankApps/ops/ops-view.js?v=hub-ticks-20261224', 'hub-wishlist-i18n.js', 'hub-wishlist-ops.js', 'hub-data.js', 'hub-charts.js', 'hub-timehut.js', 'hub-stray-map.js', 'hub-stray-map-review.js', 'hub-weesh.js', 'hub-relay.js', 'hub-eclaw-i18n.js', 'hub-eclaw.js', 'hub-qa-i18n.js', 'hub-qa.js', '../shared/agents-constellation.js', '../shared/agents-universe.js', 'hub-social.js', 'hub-schedules.js', 'hub-drafts.js', 'hub-photo.js', 'hub-linkify.js', 'hub-idle.js', 'hub-gap.js', 'hub-mac.js', 'hub-tasks.js', 'hub-commander.js', 'hub-coop-admin.js', 'hub-railway.js', 'hub-host.js', 'hub-finance-model.js', 'hub-finance.js', 'hub-calendar.js', 'hub-app.js', 'hub-linkify-all.js']);
        expect(scripts.every(m => m[2] === '')).toBe(true);                               // no inline script: the policy would block it
        expect(html).not.toMatch(/\son[a-z]+\s*=/i);
        expect(html).not.toContain('<style');
        expect([...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(m => m[1])).toEqual([
            'https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@400;500;700&family=Noto+Serif+TC:wght@600;700&display=swap', 'hub.css', 'hub-qa.css', 'hub-eclaw.css', 'hub-wishlist-ops.css', 'hub-stray-map.css', 'hub-stray-map-review.css', '../shared/agents-constellation.css', 'hub-schedules.css', 'hub-social.css', 'hub-tasks.css', 'hub-commander.css', 'hub-photo.css', 'hub-coop-admin.css', 'hub-gap.css', 'hub-mac.css', 'hub-host.css', 'hub-finance.css', 'hub-calendar.css']);
        // the page asks only its own API and the public operations API, on this origin;
        // the one outward link allowed is a repo reference (EClaw#6760) to github.com (看板卡 1341)
        const pageJs = ['hub-data.js', 'hub-app.js', 'hub-charts.js', 'hub-timehut.js', 'hub-weesh.js', 'hub-relay.js', 'hub-stray-map.js', 'hub-stray-map-review.js', 'hub-eclaw.js', 'hub-eclaw-i18n.js', 'hub-qa.js', 'hub-qa-i18n.js', '../public/AiHankApps/shared/agents-constellation.js', 'hub-social.js', 'hub-schedules.js', 'hub-drafts.js', 'hub-photo.js', 'hub-linkify.js', 'hub-idle.js', 'hub-gap.js', 'hub-mac.js', 'hub-tasks.js', 'hub-commander.js', 'hub-coop-admin.js', 'hub-railway.js', 'hub-host.js', 'hub-finance-model.js', 'hub-finance.js', 'hub-calendar.js', 'hub-linkify-all.js'].map(f => fs.readFileSync(path.join(pageDir, f), 'utf8')).join('\n');
        expect(pageJs).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg|github\.com\/)/);
        expect(pageJs).not.toMatch(/\beval\(|new Function\(|document\.write\(/);
        expect(hub.CONTENT_SECURITY_POLICY).toContain("script-src 'self'");
        expect(hub.CONTENT_SECURITY_POLICY).toContain("connect-src 'self'");
        expect(hub.CONTENT_SECURITY_POLICY).not.toContain("'unsafe-eval'");
    });

    test('sign-in returns to the hub only for the exact same-origin path', () => {
        const portal = fs.readFileSync(path.join(backendDir, 'public', 'portal', 'index.html'), 'utf8');
        const redirect = portal.slice(portal.indexOf('const RETURN_PAGES = {'), portal.indexOf('// "Log in first to open Chat"'));
        for (const [returnTo, expected] of [['/AiHankApps/hub/', '/AiHankApps/hub/'], ['//evil.test/AiHankApps/hub/', 'dashboard.html'], ['https://evil.test/AiHankApps/hub/', 'dashboard.html'],
            ['/AiHankApps/hub/../../elsewhere', 'dashboard.html'], ['/AiHankApps/hub/?next=https://evil.test', 'dashboard.html'], ['/AiHankApps/hub', 'dashboard.html'], ['/AiHankApps/dot-progress/', '/AiHankApps/dot-progress/']]) {
            const sandbox = { localStorage: { getItem: () => null }, URLSearchParams, window: { location: { search: '?return_to=' + encodeURIComponent(returnTo), replace: jest.fn() } } };
            vm.runInNewContext(redirect + '\nredirectAfterAuth();', sandbox);
            expect([returnTo, sandbox.window.location.replace.mock.calls]).toEqual([returnTo, [[expected]]]);
        }
        expect(hub.LOGIN_URL).toBe('/portal/?return_to=' + encodeURIComponent('/AiHankApps/hub/'));
    });

    test('the portfolio shows the entry to everyone; the page itself decides who gets in', async () => {
        const portfolio = path.join(backendDir, 'public', 'AiHankApps');
        const html = fs.readFileSync(path.join(portfolio, 'index.html'), 'utf8');
        const shortcuts = html.slice(html.indexOf('<div class="portfolio-shortcuts"'), html.indexOf('</div>', html.indexOf('<div class="portfolio-shortcuts"')));
        expect(shortcuts).toMatch(/<a\s+href="hub\/"[^>]*aria-label="開啟管理中樞（需要管理者帳號）"[^>]*>管理中樞 <span aria-hidden="true">↗<\/span><\/a>/);
        expect(html).not.toContain('hub-entry.js');
        expect(fs.existsSync(path.join(portfolio, 'hub-entry.js'))).toBe(false);
        // following it without signing in leads to the sign-in page, which comes back here
        const { app } = mount();
        const res = await browser((await request(app)).get('/AiHankApps/hub/'));
        expect(res.status).toBe(302); expect(res.headers.location).toBe('/AiHankApps/hub/login');
        const loginPage = await browser((await request(app)).get('/AiHankApps/hub/login'));
        expect(loginPage.status).toBe(200); expect(loginPage.text).toContain('id="passcode-login"');
        expect(loginPage.text).not.toContain('hub-app.js');
        expect(hub.LOGIN_URL).toBe('/portal/?return_to=%2FAiHankApps%2Fhub%2F');
    });
});

// Last on purpose: it uses up this process's allowance for the access question.
describe('admin hub: the access question is rate limited', () => {
    test('more than 120 questions a minute from one address are turned away', async () => {
        const { app } = mount();
        const statuses = new Set();
        let last;
        for (let i = 0; i < 130; i++) { last = await (await request(app)).get('/api/aihankapps/hub/access'); statuses.add(last.status); }
        expect([...statuses].sort()).toEqual([200, 429]);
        expect([last.status, last.headers['retry-after'], last.body]).toEqual([429, '60', { success: false, admin: false }]);
    });
});

describe('admin hub: 拾光 user detail (hub-timehut.js)', () => {
    const load = () => { const sandbox = { window: {}, localStorage: { getItem: () => null, setItem: () => {} }, Intl, Date, Math, JSON, Object, Array, Number, String, Set }; vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-timehut.js'), 'utf8'), sandbox); return sandbox.window.HubTimehut; };
    const HOUR = 3600000, DAY = 24 * HOUR;
    const user = (ref, name, extra = {}) => Object.assign({ ref, v: 1, name, login: 'ab…c', owner: false, lastLoginAt: Date.now() - HOUR, albums: [], media: { albums: 1, photos: 3, videos: 1 }, history: { appUploadBytes: 10, lineReceivedBytes: 20 },
        line: { received: 0, stages: {}, reasons: {}, days: [] }, uploads: null, ai: null, traffic: null }, extra);
    test('facts become users; only thUser + 10 hex keys with v 1 count, the meta fact is kept apart', () => {
        const T = load();
        const d = T.fromFacts({ accountsTotal: { label: 'x', value: 3 }, thUsersMeta: { v: 1, users: 2 }, thUserabcdef0123: { v: 1, name: 'A' }, thUserXYZ: { v: 1, name: 'bad' }, thUser0123456789: { v: 2, name: 'old' } });
        expect(d.users.map(u => [u.ref, u.name])).toEqual([['abcdef0123', 'A']]);
        expect(d.meta).toEqual({ v: 1, users: 2 });
    });
    test('insights: long waits and failures first, with plain reasons and hints; traffic share; quiet when nothing is wrong', () => {
        const T = load();
        const a = user('aaaaaaaaaa', '小屋', { owner: true, line: { received: 20, recognized: 15, stages: { uploaded: 10, excluded: 3, recognition_queued: 3, failed: 2, blocked: 2 }, reasons: { IMPORT_FAILED: 2, MATCH_NOT_CONFIGURED: 2 }, oldestWaitingAt: Date.now() - 2 * DAY, days: [] },
            traffic: { days: [['2026-11-12', 1, 900, 800]] } });
        const b = user('bbbbbbbbbb', '阿嬤', { line: { received: 10, stages: { excluded: 8, uploaded: 2 }, reasons: { MATCH_NO_PERSON: 8 }, days: [] }, traffic: { days: [['2026-11-12', 1, 100, 50]] }, lastLoginAt: Date.now() - 40 * DAY });
        const list = T.insights([a, b], { trafficSince: new Date(Date.now() - 2 * DAY).toISOString(), dropped: 1 });
        const text = list.map(x => x.sev + ' ' + x.text);
        expect(list[0]).toMatchObject({ sev: 'crit', user: 'aaaaaaaaaa' });
        expect(text.some(x => /^crit 小屋 有 2 張處理失敗，主要是「匯入相簿失敗」/.test(x))).toBe(true);
        expect(text.some(x => /^warn 小屋 有 2 張卡住：照片所在的相簿沒開人物辨識/.test(x))).toBe(true);
        expect(text.some(x => /^info 阿嬤 有 80% 的 LINE 照片被判定不是參考對象/.test(x))).toBe(true);
        expect(text.some(x => /最多的是 小屋（900 B，占 90%）/.test(x))).toBe(true);
        expect(text.some(x => /流量從 .* 開始記錄/.test(x))).toBe(true);
        expect(text.some(x => /^info 阿嬤 已經 40 天沒有登入/.test(x))).toBe(true);
        expect(text.some(x => /略過了 1 位/.test(x))).toBe(true);
        const calm = T.insights([user('cccccccccc', '王', { line: { received: 4, stages: { uploaded: 4 }, reasons: { UPLOAD_COMPLETED: 4 }, days: [] } })], {});
        expect(calm.map(x => x.sev)).toEqual(['ok']);
    });
    test('names and album titles are escaped; an empty detail explains where it comes from', () => {
        const T = load();
        const el = { innerHTML: '', querySelector: () => null, contains: () => true };
        T.mount(el, { meta: { asOf: new Date().toISOString(), notes: [] }, users: [user('dddddddddd', '<img src=x onerror=alert(1)>', { albums: [['<b>相簿</b>', 'a', 1, 0, 0]] })] });
        expect(el.innerHTML).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(el.innerHTML).not.toContain('<img src=x');
        expect(el.innerHTML).toContain('用戶明細');
        const empty = { innerHTML: '' };
        T.mount(empty, { meta: null, users: [] });
        expect(empty.innerHTML).toMatch(/1\.0\.118 起提供/);
        expect(T.bytes(1536)).toBe('1.50 KB');
        expect(T.bytes(null)).toBe('—');
    });
    test('no login time: falls back to the last day with traffic, never claims "no login"; the funnel is counted from stages', () => {
        const today = new Date(Date.now() + 8 * HOUR).toISOString().slice(0, 10);
        const open = ref => { const sandbox = { window: {}, localStorage: { getItem: k => (k === 'hub.th.open' ? JSON.stringify(ref) : null), setItem: () => {} }, Intl, Date, Math, JSON, Object, Array, Number, String, Set }; vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-timehut.js'), 'utf8'), sandbox); return sandbox.window.HubTimehut; };
        // 較早的照片沒有「辨識完成」標記：recognized 3，但併入 5＋排除 4
        const u = user('eeeeeeeeee', '小屋', { lastLoginAt: null, line: { received: 12, recognized: 3, stages: { uploaded: 5, excluded: 4, recognized: 1, unknown: 2 }, reasons: {}, days: [] },
            traffic: { inBytes: 1, outBytes: 2, mediaOutBytes: 0, uploadInBytes: 0, requests: 3, days: [[today, 1, 2, 0]] } });
        const quiet = user('ffffffffff', '阿嬤', { lastLoginAt: null });
        const el = { innerHTML: '', querySelector: () => null, contains: () => true };
        open('eeeeeeeeee').mount(el, { meta: { asOf: new Date().toISOString(), notes: [] }, users: [u, quiet] });
        expect(el.innerHTML).not.toContain('沒有登入紀錄');
        expect(el.innerHTML).toContain('最近使用 今天');
        expect(el.innerHTML).toMatch(/辨識有結果<\/span>.*?<b>10<\/b><em>83%<\/em>/);
        expect(el.innerHTML).not.toContain('完成辨識');
        expect(el.innerHTML).toContain('不明／已停止');
        expect(load().enrich(u).activeDay).toBe(today);
        expect(load().enrich(quiet).activeDay).toBe(null);
    });
    test('upload quota and refusals (server 1.0.126): a column, a filter, a tile, insights and a detail section; older servers show a dash', () => {
        const sandbox = { window: {}, localStorage: { getItem: () => null, setItem: () => {} }, Intl, Date, Math, JSON, Object, Array, Number, String, Set };
        vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-data.js'), 'utf8'), sandbox);      // the reason texts and kinds come from the data layer
        vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-timehut.js'), 'utf8'), sandbox);
        const T = sandbox.window.HubTimehut, TB = 1024 ** 4, GB = 1024 ** 3;
        const quota = stored => ({ stored, items: 300, pending: 2, pendingBytes: 0, limit: TB, limitItems: 1000000, limitPending: 50 });
        const refusals = codes => ({ since: '2026-11-19T02:00:00.000Z', today: { count: 3, bytes: 0 }, week: { count: codes.reduce((a, c) => a + c[1], 0), bytes: 0 }, month: { count: 9, bytes: 0 }, lastAt: Date.now() - HOUR, lastCode: codes[0][0], codes, days: [] });
        const full = user('aaaaaaaaaa', '已滿', { quota: quota(TB), refusals: refusals([['ACCOUNT_STORAGE_FULL', 40, 9000, Date.now() - HOUR]]) });
        const stuck = user('bbbbbbbbbb', '換內容', { quota: quota(2 * GB), refusals: refusals([['UPLOAD_IDENTITY_CHANGED', 2, 10, Date.now() - HOUR], ['CLIENT_ABORTED', 5, 0, Date.now() - HOUR]]) });
        const net = user('cccccccccc', '斷線', { quota: quota(GB), refusals: refusals([['CLIENT_ABORTED', 4, 0, Date.now() - HOUR]]) });
        const old = user('dddddddddd', '舊伺服器');
        expect([full, stuck, net, old].map(x => { const e = T.enrich(x); return [e.refused7, e.refusedStuck, e.attention, e.quotaUse == null ? null : Math.round(e.quotaUse * 100)]; }))
            .toEqual([[40, 40, true, 100], [7, 2, true, 0], [4, 0, false, 0], [null, 0, false, null]]);
        const text = T.insights([full, stuck, net, old], {}).map(x => x.sev + ' ' + x.text);
        expect(text.some(x => /^crit 已滿 的雲端空間用了 100%（已用 1\.00 TB，上限 1\.00 TB），新照片一律不收。/.test(x))).toBe(true);
        expect(text.some(x => /^crit 已滿 近 7 天有 40 次上傳被伺服器拒收，最需要看的是「帳號雲端空間已滿」/.test(x))).toBe(true);
        expect(text.some(x => /^warn 換內容 近 7 天有 7 次上傳被伺服器拒收，最需要看的是「同一筆上傳換了內容」/.test(x))).toBe(true);
        expect(text.some(x => /^info 斷線 近 7 天有 4 次/.test(x))).toBe(true);
        const sandboxOpen = { ...sandbox, localStorage: { getItem: k => (k === 'hub.th.open' ? JSON.stringify('bbbbbbbbbb') : null), setItem: () => {} } };
        vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-timehut.js'), 'utf8'), sandboxOpen);
        const el = { innerHTML: '', querySelector: () => null, contains: () => true };
        sandboxOpen.window.HubTimehut.mount(el, { meta: { asOf: new Date().toISOString(), notes: [] }, users: [full, stuck, net, old] });
        expect(el.innerHTML).toContain('>被拒 7 天');
        expect(el.innerHTML).toMatch(/data-v="refused" aria-pressed="false">上傳被拒 3</);
        expect(el.innerHTML).toMatch(/<span>上傳被拒 7 天<\/span><b>51 次<\/b>/);
        expect(el.innerHTML).toContain('伺服器 1.0.126 起才記錄');
        expect(el.innerHTML).toContain('上傳額度與被拒收');
        expect(el.innerHTML).toMatch(/同一筆上傳換了內容 <span class="muted">UPLOAD_IDENTITY_CHANGED<\/span><\/td><td class="is-bad">要人看<\/td><td class="num">2<\/td>/);
        expect(el.innerHTML).toContain('從 2026-11-19 開始記錄');
        const blank = { innerHTML: '', querySelector: () => null, contains: () => true };
        const sandboxOld = { ...sandbox, localStorage: { getItem: k => (k === 'hub.th.open' ? JSON.stringify('dddddddddd') : null), setItem: () => {} } };
        vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-timehut.js'), 'utf8'), sandboxOld);
        sandboxOld.window.HubTimehut.mount(blank, { meta: { asOf: new Date().toISOString(), notes: [] }, users: [old] });
        expect(blank.innerHTML).toContain('伺服器 1.0.126 起才有上傳額度與拒收紀錄。');
        expect(blank.innerHTML).not.toContain('上傳被拒 7 天</span>');
    });
    test('QA accounts: recognised by name or login (never the owner), tagged, hidden on request with the numbers, and markable by hand', () => {
        const saved = {};
        const sandbox = { window: {}, localStorage: { getItem: k => (k in saved ? saved[k] : null), setItem: (k, v) => { saved[k] = v; } }, Intl, Date, Math, JSON, Object, Array, Number, String, Set };
        vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-timehut.js'), 'utf8'), sandbox);
        const T = sandbox.window.HubTimehut;
        expect([{ name: '人工驗收 a', login: 'ab…c' }, { name: '商店審查示範帳戶', login: 're…6' }, { name: 'Tom', login: 'qa…b' }, { name: 'E2E run', login: 'ab…c' }, { name: 'QA', login: 'x' }].map(T.autoQa)).toEqual([true, true, true, true, true]);
        expect([{ name: '小屋', login: 'ab…c' }, { name: 'Quality', login: 'aq…a' }, { name: 'latest', login: 'te…t' }, { name: '人工驗收', login: 'qa…a', owner: true }].map(T.autoQa)).toEqual([false, false, false, false]);
        const line = n => ({ received: n, stages: { uploaded: n }, reasons: {}, days: [] });
        const el = { innerHTML: '', querySelector: () => null, contains: () => true };
        const click = (th, v) => el.onclick({ target: { closest: () => ({ dataset: { th, v } }) }, preventDefault() {} });
        T.mount(el, { meta: { asOf: new Date().toISOString(), notes: [] }, users: [user('aaaaaaaaaa', '小屋', { owner: true, line: line(10) }), user('bbbbbbbbbb', '人工驗收 a', { line: line(5) }), user('cccccccccc', '阿嬤', { line: line(1) })] });
        const count = html => (html.match(/class="th-tag th-tag-qa"/g) || []).length;
        expect(count(el.innerHTML)).toBe(1);
        expect(el.innerHTML).toMatch(/<span>用戶<\/span><b>3 位<\/b>/);
        expect(el.innerHTML).toMatch(/<span>LINE 收到<\/span><b>16 張<\/b>/);
        expect(el.innerHTML).toMatch(/data-th="hideqa" data-v="1" aria-pressed="false"[^>]*>隱藏 QA 測試用 1</);
        click('hideqa', '1');                       // hidden: gone from the table and from every number, and it says so
        expect(el.innerHTML).not.toContain('人工驗收 a');
        expect(el.innerHTML).toMatch(/<span>用戶<\/span><b>2 位<\/b>/);
        expect(el.innerHTML).toMatch(/<span>LINE 收到<\/span><b>11 張<\/b>/);
        expect(el.innerHTML).toContain('已隱藏 1 個 QA 測試用帳戶，數字不含它們');
        expect(el.innerHTML).toMatch(/data-th="hideqa" data-v="1" aria-pressed="true"/);
        expect(JSON.parse(saved['hub.th.hideQa'])).toBe(true);
        click('qa', 'cccccccccc');                  // marked by hand while hidden: it leaves too
        expect(el.innerHTML).not.toContain('阿嬤');
        expect(JSON.parse(saved['hub.th.qa'])).toEqual({ cccccccccc: true });
        click('hideqa', '1');                       // shown again: two tags now
        expect(count(el.innerHTML)).toBe(2);
        click('qa', 'bbbbbbbbbb');                  // the automatic one can be unmarked; back to automatic removes the stored mark
        expect(count(el.innerHTML)).toBe(1);
        expect(JSON.parse(saved['hub.th.qa'])).toEqual({ cccccccccc: true, bbbbbbbbbb: false });
        click('qa', 'bbbbbbbbbb');
        expect(JSON.parse(saved['hub.th.qa'])).toEqual({ cccccccccc: true });
        click('open', 'bbbbbbbbbb');                // the detail offers the opposite action
        expect(el.innerHTML).toMatch(/data-th="qa" data-v="bbbbbbbbbb"[^>]*>取消 QA 標籤</);
        click('hideqa', '1');                       // hiding closes a QA account's open detail
        expect(el.innerHTML).not.toContain('id="th-panel"');
    });
});

describe('admin hub: Weesh 帳戶智慧數據庫 (hub-weesh.js)', () => {
    const boot = (stored = {}) => { const sandbox = { window: {}, localStorage: { getItem: k => (k in stored ? JSON.stringify(stored[k]) : null), setItem: () => {} }, Intl, Date, Math, JSON, Object, Array, Number, String, Set }; vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-weesh.js'), 'utf8'), sandbox); return sandbox.window.HubWeesh; };
    const HOUR = 3600000, DAY = 24 * HOUR;
    const today = new Date(Date.now() + 8 * HOUR).toISOString().slice(0, 10);
    // what the collector stores for one account (synthetic)
    const fact = (name, extra = {}) => Object.assign({ v: 1, name, login: 'ab***@example.invalid', ev: true, pv: false, premium: false, api: false, sub: null, subUntil: null, createdAt: Date.now() - 40 * DAY, lastAt: null, talkAt: null,
        wish: { n: 0, lists: 0, pub: 0, bought: 0, hidden: 0, aiFailed: 0, d30: 0, linked: 0, watches: 0 }, sell: { n: 0, active: 0, reserved: 0, sold: 0, expired: 0, removed: 0, draft: 0, d30: 0 },
        chat: { buy: 0, sell: 0, sent: 0, d30: 0, unread: 0, oldestUnreadAt: null, inquiries: 0 }, meet: { n: 0, open: 0, done: 0 }, pay: { n: 0, twd: 0 }, social: { following: 0, followers: 0 },
        dev: { ios: 0, android: 0, other: 0 }, ai: 0, feedback: 0, days: [] }, extra);
    const users = (W, facts) => W.fromFacts(facts).users;

    test('facts become accounts; only wlUser + 10 hex keys with v 1 count, missing parts read as zero, the meta fact is kept apart', () => {
        const W = boot();
        const d = W.fromFacts({ usersTotal: { label: 'x', value: 3 }, wlUsersMeta: { v: 1, users: 2, shown: 1, dropped: 1 }, wlUseraaaaaaaaaa: { v: 1, name: 'A', wish: { n: 2 } }, wlUserXYZ: { v: 1, name: 'bad' }, wlUserbbbbbbbbbb: { v: 2, name: 'old' } });
        expect(d.users.map(u => [u.ref, u.name, u.wish.n, u.wish.aiFailed, u.sell.active, u.days.length])).toEqual([['aaaaaaaaaa', 'A', 2, 0, 0, 0]]);
        expect(d.meta).toEqual({ v: 1, users: 2, shown: 1, dropped: 1 });
        expect(W.fromFacts({}).meta).toBe(null);
    });

    test('every account is placed at the furthest step it has reached', () => {
        const W = boot(), f = extra => W.fromFacts({ wlUseraaaaaaaaaa: fact('A', extra) }).users[0];
        expect(W.stageOf(f({}))).toBe('idle');
        expect(W.stageOf(f({ wish: { n: 1 } }))).toBe('content');
        expect(W.stageOf(f({ sell: { n: 1, draft: 1 } }))).toBe('content');
        expect(W.stageOf(f({ wish: { n: 1 }, chat: { inquiries: 1 } }))).toBe('talk');
        expect(W.stageOf(f({ chat: { sell: 1 }, meet: { n: 1, open: 1 } }))).toBe('meet');
        expect(W.stageOf(f({ meet: { n: 2, done: 1 } }))).toBe('done');
    });

    test('insights: unread replies and failed wishes first, then who is idle, stuck in drafts or most active; the summary uses the collector totals when accounts were left out', () => {
        const W = boot();
        const list = users(W, {
            wlUseraaaaaaaaaa: fact('小明', { wish: { n: 6, aiFailed: 2, d30: 3 }, chat: { buy: 2, sent: 5, unread: 1, oldestUnreadAt: Date.now() - 4 * DAY }, lastAt: Date.now() - HOUR, days: [[today, 3, 0, 2]] }),
            wlUserbbbbbbbbbb: fact('阿華', { sell: { n: 4, draft: 4 }, lastAt: Date.now() - 2 * DAY, days: [[today, 0, 1, 0]] }),
            wlUsercccccccccc: fact('', { ev: false }),
            wlUserdddddddddd: fact('新人', { createdAt: Date.now() - DAY, dev: { ios: 1 }, meet: { n: 1, open: 1 }, chat: { sell: 1 } }),
        });
        const text = W.insights(list, { v: 1, dropped: 0 }).map(x => x.sev + ' ' + x.text);
        expect(text[0]).toMatch(/^crit 小明 有 1 個對話對方已回覆但還沒讀，最久的已經 4 天/);
        expect(text[1]).toBe('warn 小明 有 2 個願望的 AI 整理失敗。');
        expect(text).toContain('info 有 1 個帳戶註冊超過 7 天，還沒有任何願望、刊登或對話。');
        expect(text).toContain('info 阿華 有 4 件刊登停在草稿，沒有任何一件刊出。');
        expect(text).toContain('info 近 30 天最活躍的是 小明：新增 3 個願望、0 件刊登、2 則訊息。');
        expect(text).toContain('info 近 7 天有 1 個新帳戶，其中 1 個已經開始使用。');
        expect(text).toContain('info 有 1 個帳戶的信箱和手機都還沒驗證。');
        expect(text).toContain('info 1 個帳戶裝了 App 並開啟通知（iOS 1、Android 0）。');
        expect(text.some(x => /^info 有 1 個帳戶約了面交還沒完成（共 1 筆/.test(x))).toBe(true);
        expect(text.at(-1)).toBe('ok 共 4 個帳戶：1 個建立過願望（25%）、1 個刊登過商品（25%）、1 個傳過訊息、0 個完成過面交。');
        // accounts left out for size: the totals come from the collector, and the page says so
        const cut = W.insights(list.slice(0, 1), { v: 1, dropped: 9, totals: { users: 10, withWish: 5, withListing: 2, withChat: 3, withMeetDone: 1, active30: 4, wishes: 30, listings: 8, listingsActive: 3, sent: 40, paidUsers: 1, paidTwd: 300, appUsers: 2 } }).map(x => x.text);
        expect(cut).toContain('共 10 個帳戶：5 個建立過願望（50%）、2 個刊登過商品（20%）、3 個傳過訊息、1 個完成過面交。');
        expect(cut).toContain('付費帳戶 1 個，累計 NT$ 300。');
        expect(cut.some(x => /略過了 9 個最久沒有動作的帳戶的明細/.test(x))).toBe(true);
        expect(W.insights([], { v: 1 }).map(x => x.text)).toEqual(['目前還沒有任何帳戶。']);
    });

    test('the page: names are escaped, an unnamed account is still listed, the open account shows its detail, and no detail explains itself', () => {
        const facts = {
            wlUsersMeta: { v: 1, asOf: Date.now(), users: 2, shown: 2, dropped: 0, notes: [] },
            wlUseraaaaaaaaaa: fact('<img src=x onerror=alert(1)>', { premium: true, wish: { n: 3, lists: 2, pub: 1 }, sell: { n: 5, active: 2, expired: 1, draft: 2, d30: 1 }, chat: { buy: 1, sell: 2, sent: 7 }, meet: { n: 1, done: 1 }, pay: { n: 2, twd: 598 }, sub: 'ACTIVE', lastAt: Date.now() - HOUR, days: [[today, 1, 1, 4]] }),
            wlUserbbbbbbbbbb: fact('', { login: '' }),
        };
        const el = { innerHTML: '', querySelector: () => null, contains: () => true };
        const W = boot({ 'hub.ws.open': 'aaaaaaaaaa' });
        W.mount(el, W.fromFacts(facts));
        expect(el.innerHTML).toContain('帳戶智慧數據庫');
        expect(el.innerHTML).toContain('智慧洞察');
        expect(el.innerHTML).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(el.innerHTML).not.toContain('<img src=x');
        expect(el.innerHTML).toContain('（未命名）');
        expect(el.innerHTML).toContain('沒有登入信箱');
        expect(el.innerHTML).toContain('所有帳戶走到哪一步');
        expect(el.innerHTML).toMatch(/完成面交 <b>1<\/b>/);                 // the stage legend
        expect(el.innerHTML).toContain('id="ws-panel"');
        expect(el.innerHTML).toContain('2 筆・NT$ 598');
        expect(el.innerHTML).toContain('訂閱中');
        expect(el.innerHTML).toMatch(/刊登中<\/td><td class="num">2<\/td><td class="num muted">40%/);
        expect(el.innerHTML).toContain('近 30 天活動');
        expect(el.innerHTML).not.toMatch(/https?:\/\//);
        // the stage bar and the "只有註冊" filter are the same question: picking a stage lets go of that filter instead of emptying the table
        const idleFirst = { innerHTML: '', querySelector: () => null, contains: () => true };
        const W2 = boot({ 'hub.ws.filter': 'idle' });
        W2.mount(idleFirst, W2.fromFacts(facts));
        expect(idleFirst.innerHTML).toMatch(/data-ws="filter" data-v="idle" aria-pressed="true"/);
        idleFirst.onclick({ target: { closest: () => ({ dataset: { ws: 'group', v: 'done' } }) }, preventDefault() {} });
        expect(idleFirst.innerHTML).toMatch(/data-ws="filter" data-v="all" aria-pressed="true"/);
        expect(idleFirst.innerHTML).toContain('只看「完成面交」');
        expect(idleFirst.innerHTML).not.toContain('沒有符合條件的帳戶');
        const empty = { innerHTML: '' };
        boot().mount(empty, { meta: null, users: [] });
        expect(empty.innerHTML).toMatch(/還沒有帳戶明細/);
    });

    test('QA accounts: recognised by name or a reserved test domain, tagged, hidden on request with the numbers, and markable by hand', () => {
        const saved = {};
        const sandbox = { window: {}, localStorage: { getItem: k => (k in saved ? saved[k] : null), setItem: (k, v) => { saved[k] = v; } }, Intl, Date, Math, JSON, Object, Array, Number, String, Set };
        vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-weesh.js'), 'utf8'), sandbox);
        const W = sandbox.window.HubWeesh;
        expect([{ name: 'QA 測試賣家 A（非真實交易）', login: 'ab***@mail.example' }, { name: '小明', login: 'qa***@gmail.com' }, { name: '小明', login: 'ab***@example.com' }, { name: '小明', login: 'ab***@seed.example.org' },
            { name: '小明', login: 'ab***@x.invalid' }, { name: 'Test', login: '' }, { name: '商店審查示範帳戶' }].map(W.autoQa)).toEqual([true, true, true, true, true, true, true]);
        expect([{ name: '小明', login: 'ab***@gmail.com' }, { name: 'Quality', login: 'aq***@examples.com' }, { name: 'latest', login: 'te***@myexample.com' }, { name: '', login: '***123' }].map(W.autoQa)).toEqual([false, false, false, false]);
        const facts = {
            wlUsersMeta: { v: 1, asOf: Date.now(), users: 3, shown: 3, dropped: 0, notes: [] },
            wlUseraaaaaaaaaa: fact('小明', { login: 'ab***@gmail.com', wish: { n: 10 }, chat: { sell: 1, sent: 1, unread: 1, oldestUnreadAt: Date.now() - 90 * DAY } }),
            wlUserbbbbbbbbbb: fact('QA 測試買家', { wish: { n: 5 }, chat: { buy: 1, sent: 2, unread: 1, oldestUnreadAt: Date.now() - 5 * DAY } }),
            wlUsercccccccccc: fact('阿華', { login: 'cd***@gmail.com', wish: { n: 1 } }),
        };
        const el = { innerHTML: '', querySelector: () => null, contains: () => true };
        const click = (ws, v) => el.onclick({ target: { closest: () => ({ dataset: { ws, v } }) }, preventDefault() {} });
        W.mount(el, W.fromFacts(facts));
        const count = html => (html.match(/class="th-tag th-tag-qa"/g) || []).length;
        expect(count(el.innerHTML)).toBe(1);
        expect(el.innerHTML).toMatch(/<span>帳戶<\/span><b>3 個<\/b>/);
        expect(el.innerHTML).toMatch(/<span>願望<\/span><b>16 個<\/b>/);
        expect(el.innerHTML).toMatch(/data-ws="hideqa" data-v="1" aria-pressed="false"[^>]*>隱藏 QA 測試用 1</);
        // QA 不算有人在等：洞察紅字與需要注意只算真人小明，QA 列保留但不標紅
        expect(el.innerHTML).not.toContain('QA 測試買家 有 1 個對話對方已回覆但還沒讀');
        expect(el.innerHTML).toContain('小明 有 1 個對話對方已回覆但還沒讀');
        expect(el.innerHTML).toMatch(/data-ws="filter" data-v="attention" aria-pressed="false">需要注意 1</);
        click('hideqa', '1');                       // hidden: gone from the table, the numbers, the stage bar and the insights, and it says so
        expect(el.innerHTML).not.toContain('QA 測試買家');
        expect(el.innerHTML).toMatch(/<span>帳戶<\/span><b>2 個<\/b>/);
        expect(el.innerHTML).toMatch(/<span>願望<\/span><b>11 個<\/b>/);
        expect(el.innerHTML).toContain('共 2 個帳戶：2 個建立過願望（100%）');
        expect(el.innerHTML).toContain('已隱藏 1 個 QA 測試用帳戶，數字不含它們');
        expect(el.innerHTML).toMatch(/data-ws="hideqa" data-v="1" aria-pressed="true"/);
        expect(JSON.parse(saved['hub.ws.hideQa'])).toBe(true);
        click('qa', 'cccccccccc');                  // marked by hand while hidden: it leaves too
        expect(el.innerHTML).not.toContain('阿華');
        expect(JSON.parse(saved['hub.ws.qa'])).toEqual({ cccccccccc: true });
        click('hideqa', '1');                       // shown again: two tags now
        expect(count(el.innerHTML)).toBe(2);
        click('qa', 'bbbbbbbbbb');                  // the automatic one can be unmarked; going back to automatic removes the stored mark
        expect(count(el.innerHTML)).toBe(1);
        expect(JSON.parse(saved['hub.ws.qa'])).toEqual({ cccccccccc: true, bbbbbbbbbb: false });
        click('qa', 'bbbbbbbbbb');
        expect(JSON.parse(saved['hub.ws.qa'])).toEqual({ cccccccccc: true });
        click('open', 'bbbbbbbbbb');                // the detail offers the opposite action
        expect(el.innerHTML).toMatch(/data-ws="qa" data-v="bbbbbbbbbb"[^>]*>取消 QA 標籤</);
        click('hideqa', '1');                       // hiding closes a QA account's open detail
        expect(el.innerHTML).not.toContain('id="ws-panel"');
        click('focus', 'bbbbbbbbbb');               // an insight that points at a hidden account shows the QA accounts again instead of doing nothing
        expect(el.innerHTML).toContain('id="ws-panel"');
        expect(JSON.parse(saved['hub.ws.hideQa'])).toBe(false);
        // accounts left out for size plus hidden QA accounts: the totals are counted from what is shown
        const cut = { innerHTML: '', querySelector: () => null, contains: () => true };
        saved['hub.ws.hideQa'] = 'true';
        W.mount(cut, W.fromFacts(Object.assign({}, facts, { wlUsersMeta: { v: 1, asOf: Date.now(), users: 9, shown: 3, dropped: 6, totals: { users: 9, withWish: 9, wishes: 99 }, notes: [] } })));
        expect(cut.innerHTML).toMatch(/<span>願望<\/span><b>10 個<\/b>/);         // only 小明 is left: one is QA by name, one was marked by hand
        expect(cut.innerHTML).toMatch(/data-tip="另有 6 個沒有明細；已隱藏 2 個 QA 測試用帳戶"><span>帳戶<\/span><b>1 個<\/b>/);
    });
});

describe('admin hub: Weesh 代問紀錄 (hub-relay.js)', () => {
    const HOUR = 3600000, DAY = 24 * HOUR;
    const boot = (saved = {}) => {
        const sandbox = { window: {}, localStorage: { getItem: k => (k in saved ? saved[k] : null), setItem: (k, v) => { saved[k] = v; } }, Intl, Date, Math, JSON, Object, Array, Number, String, Set };
        vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-weesh.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-relay.js'), 'utf8'), sandbox);
        return sandbox.window.HubRelay;
    };
    // what the collector stores for one relay room (synthetic)
    const fact = (extra = {}) => Object.assign({ v: 1, state: 'DELIVERED', createdAt: Date.now() - 3 * DAY, updatedAt: Date.now() - 2 * DAY, item: '樹屋 玩具組', url: 'https://www.facebook.com/groups/1/posts/2', page: 'wishlist',
        buyer: { ref: 'bbbbbbbbbb', name: '小明', login: 'ab***@gmail.com', qa: false }, unread: 0, rounds: [{ n: 1, asked: 1, preparedAt: Date.now() - 3 * DAY + HOUR, sentAt: Date.now() - 3 * DAY + 2 * HOUR, issue: null }],
        held: [], fallbackFrom: null, review: false, cancelAt: null, events: [['ask', Date.now() - 3 * DAY, '請問台北可以面交嗎'], ['consent', Date.now() - 3 * DAY + 60000, '']], trimmed: 0 }, extra);
    const meta = { v: 1, asOf: Date.now(), decisionsAt: Date.now(), rooms: 1, shown: 1, dropped: 0, notes: [] };
    const rooms = (R, facts) => R.fromFacts(facts).rooms.map(R.enrich);

    test('facts become rooms: only wlRelay + 10 hex keys with v 1, events in time order, the meta kept apart', () => {
        const R = boot();
        const d = R.fromFacts({ wlRelayMeta: meta, wlRelayaaaaaaaaaa: fact({ events: [['reply', 30, '後'], ['ask', 10, '先'], ['bad'], ['ask', 'x']] }), wlRelayXYZ: fact(), wlRelaybbbbbbbbbb: fact({ v: 2 }), wlUseraaaaaaaaaa: { v: 1 } });
        expect(d.rooms.map(r => [r.ref, r.events.map(e => e[2])])).toEqual([['aaaaaaaaaa', ['先', '後']]]);
        expect(d.meta).toEqual(meta);
        expect(R.fromFacts({}).meta).toBe(null);
    });

    test('every room is placed where it stands now', () => {
        const R = boot(), s = (extra, d) => R.enrich(R.fromFacts({ wlRelayaaaaaaaaaa: fact(Object.assign(extra, d ? { d } : {})) }).rooms[0]).status;
        expect(s({ state: 'INQUIRY', events: [] })).toBe('opened');
        expect(s({ state: 'INQUIRY' })).toBe('drafting');
        expect(s({ state: 'WAITING_ROUTE', rounds: [] }, { status: 'PENDING_APPROVAL' })).toBe('approval');
        expect(s({ state: 'WAITING_ROUTE', rounds: [] })).toBe('approval');
        expect(s({ state: 'WAITING_ROUTE', rounds: [] }, { status: 'APPROVED', by: 'auto' })).toBe('sending');
        expect(s({ state: 'TRANSFER_RESERVED' })).toBe('sending');
        expect(s({})).toBe('waiting');
        expect(s({ events: fact().events.concat([['reply', Date.now() - DAY, '可以']]) })).toBe('replied');
        // a follow-up sent after the reply is waiting again
        expect(s({ events: fact().events.concat([['reply', Date.now() - 3 * DAY + 3 * HOUR, '可以']]), rounds: [{ sentAt: Date.now() - 3 * DAY + 2 * HOUR }, { sentAt: Date.now() - DAY }] })).toBe('waiting');
        expect(s({ state: 'DELIVERY_REQUIRES_REVIEW' })).toBe('review');
        expect(s({ state: 'CANCELLED' })).toBe('cancelled');
        expect(s({ state: 'WAITING_ROUTE' }, { status: 'IGNORED' })).toBe('ignored');
    });

    test('insights: a refused comment and a seller who has not answered in days come first, then the summary with the reply rate', () => {
        const R = boot();
        const list = rooms(R, {
            wlRelayaaaaaaaaaa: fact(),
            wlRelaybbbbbbbbbb: fact({ item: '腳踏車', state: 'DELIVERY_REQUIRES_REVIEW', rounds: [{ n: 1, asked: 1, sentAt: null, issue: { code: 'rejected', at: Date.now() - HOUR, page: 'wishlist' } }] }),
            wlRelaycccccccccc: fact({ item: '電風扇', page: 'twopigs', fallbackFrom: 'wishlist', events: fact().events.concat([['reply', Date.now() - 2 * DAY, '還在']]), unread: 1 }),
            wlRelaydddddddddd: fact({ state: 'INQUIRY', events: [], rounds: [] }),
        });
        const text = R.insights(list.map(r => Object.assign({}, r, { d: r.d })), meta).map(x => x.sev + ' ' + x.text);
        expect(text[0]).toBe('crit 「腳踏車」 的留言被 Facebook 拒絕或需要人工確認，還沒有送到賣家。');
        expect(text[1]).toMatch(/^(warn|crit) 「樹屋 玩具組」 已在原貼文留言 3 天，賣家還沒回覆。$/);
        expect(text).toContain('warn 小明 還沒看到賣家對「電風扇」的回覆（2 天前回的）。');
        expect(text).toContain('info 「電風扇」 用 Wishlist.AI 留言沒有成功，改用兩隻小豬問。');
        expect(text).toContain('info 有 1 間買家只開了代問房，還沒寫問題。');
        expect(text.find(x => x.startsWith('ok '))).toMatch(/^ok 共 4 間代問房：3 間寫了問題、2 間已在原貼文留言、1 間收到賣家回覆（回覆率 50%），回覆通常在留言後 \d+ 小時內。$/);
        expect(R.insights([], meta).map(x => x.text)).toEqual(['目前顯示的條件下沒有代問房。']);
    });

    test('the page: text is escaped, only public post links open, the open room shows the whole conversation in order', () => {
        const saved = { 'hub.rl.open': JSON.stringify('aaaaaaaaaa') };
        const R = boot(saved), el = { innerHTML: '', querySelector: () => null, contains: () => true };
        R.mount(el, R.fromFacts({ wlRelayMeta: meta,
            wlRelayaaaaaaaaaa: fact({ item: '<img src=x onerror=alert(1)>', events: fact().events.concat([['reply', Date.now() - DAY, '可以，<b>週六</b>']]), unread: 1,
                d: { status: 'DELIVERED', by: 'auto', approvedAt: Date.now() - 3 * DAY + HOUR, note: '問面交地點', sends: [{ at: Date.now() - 3 * DAY + 2 * HOUR, page: 'wishlist', comment: '您好，請問「樹屋」還在嗎？有買家想問：「請問台北可以面交嗎」謝謝。' }] } }),
            wlRelaybbbbbbbbbb: fact({ url: 'javascript:alert(1)', state: 'INQUIRY', events: [] }) }));
        const html = el.innerHTML;
        expect(html).toContain('代問紀錄');
        expect(html).toContain('智慧洞察');
        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(html).not.toContain('<img src=x');
        expect(html).toContain('可以，&lt;b&gt;週六&lt;/b&gt;');
        expect(html).not.toContain('javascript:');
        expect(html).toContain('href="https://www.facebook.com/groups/1/posts/2" target="_blank" rel="noopener noreferrer"');
        expect(html).toContain('id="rl-panel"');
        // buyer, our comment and the seller in time order, with the approval between
        const thread = html.slice(html.indexOf('id="rl-panel"'));
        const order = ['買家問', '買家同意把問題送給賣家', '排程判斷後核准代問：問面交地點', '以 Wishlist.AI 在原貼文留言', '您好，請問「樹屋」還在嗎？', '賣家回覆', '買家還沒讀到最新的回覆'].map(t => thread.indexOf(t));
        expect(order.every(i => i > 0)).toBe(true);
        expect(order.slice().sort((a, b) => a - b)).toEqual(order);
        expect(html).toMatch(/data-tip="核准於 [^"]+：問面交地點"><span>核准<\/span><b>排程判斷<\/b>/);
        expect(html).toContain('只開了代問房');
        // a round the relay tool has no record of still shows, without inventing its text
        const el2 = { innerHTML: '', querySelector: () => null, contains: () => true };
        boot({ 'hub.rl.open': JSON.stringify('aaaaaaaaaa') }).mount(el2, R.fromFacts({ wlRelayMeta: meta, wlRelayaaaaaaaaaa: fact() }));
        expect(el2.innerHTML).toContain('以 粉絲專頁 在原貼文留言');
        expect(el2.innerHTML).toContain('（這一次的留言文字沒有紀錄）');
        expect(el2.innerHTML).toContain('等賣家回覆中');
        // 2026-11-30: a 露天 room links to the item page and says how it was asked
        const el3 = { innerHTML: '', querySelector: () => null, contains: () => true };
        boot({ 'hub.rl.open': JSON.stringify('aaaaaaaaaa') }).mount(el3, R.fromFacts({ wlRelayMeta: meta, wlRelayaaaaaaaaaa: fact({ url: 'https://www.ruten.com.tw/item/22646136603920/', page: 'ruten',
            d: { status: 'DELIVERED', by: 'auto', approvedAt: Date.now() - 3 * DAY + HOUR, sends: [{ at: Date.now() - 3 * DAY + 2 * HOUR, page: 'ruten', comment: '您好，請問「書」還在嗎？' }] } }) }));
        expect(el3.innerHTML).toContain('href="https://www.ruten.com.tw/item/22646136603920/"');
        expect(el3.innerHTML).toContain('開原貼文（露天）');
        expect(el3.innerHTML).toContain('以 露天帳號 在商品問與答提問');
        const empty = { innerHTML: '' };
        boot().mount(empty, { meta: null, rooms: [] });
        expect(empty.innerHTML).toMatch(/還沒有代問紀錄/);
    });

    test('filters, search and sorting; QA buyers are tagged, can be hidden with the numbers, and share their marks with the accounts table', () => {
        const saved = {};
        const R = boot(saved), el = { innerHTML: '', querySelector: () => null, contains: () => true };
        const click = (rl, v) => el.onclick({ target: { closest: () => ({ dataset: { rl, v } }) }, preventDefault() {} });
        R.mount(el, R.fromFacts({ wlRelayMeta: meta,
            wlRelayaaaaaaaaaa: fact({ item: '樹屋' }),
            wlRelaybbbbbbbbbb: fact({ item: '腳踏車', buyer: { ref: 'cccccccccc', name: 'QA 測試買家', login: 'qa***@example.invalid', qa: true }, events: fact().events.concat([['reply', Date.now() - DAY, '已售出']]) }),
            wlRelaydddddddddd: fact({ item: '相機', buyer: { ref: 'dddddddddd', name: 'Hank 的測試', login: 'ab***@gmail.com', qa: false }, state: 'WAITING_ROUTE', rounds: [], d: { status: 'PENDING_APPROVAL', test: true } }) }));
        expect((el.innerHTML.match(/class="th-tag th-tag-qa"/g) || []).length).toBe(2);
        expect(el.innerHTML).toMatch(/<span>代問房<\/span><b>3 間<\/b>/);
        expect(el.innerHTML).toMatch(/data-rl="filter" data-v="waiting" aria-pressed="false">等賣家回覆 1</);
        expect(el.innerHTML).toMatch(/data-rl="filter" data-v="pending" aria-pressed="false">等核准／送出 1</);
        click('hideqa', '1');
        expect(el.innerHTML).toMatch(/<span>代問房<\/span><b>1 間<\/b>/);
        expect(el.innerHTML).not.toContain('腳踏車');
        expect(JSON.parse(saved['hub.rl.hideQa'])).toBe(true);
        click('hideqa', '1');
        click('filter', 'replied');
        expect(el.innerHTML).toContain('已售出');
        expect(el.innerHTML).not.toMatch(/<td class="rl-item"><b>樹屋/);
        click('filter', 'all');
        el.oninput({ target: { dataset: { rlIn: 'q' }, value: '相機' } });
        expect(el.innerHTML).toMatch(/<td class="rl-item"><b>相機/);
        expect(el.innerHTML).not.toMatch(/<td class="rl-item"><b>樹屋/);
        el.oninput({ target: { dataset: { rlIn: 'q' }, value: '' } });
        click('sort', 'item');
        const items = [...el.innerHTML.matchAll(/<td class="rl-item"><b>([^<]+)/g)].map(m => m[1]);
        expect(items).toEqual(['相機', '樹屋', '腳踏車'].sort());
        // marking a buyer by hand writes the same marks the accounts table reads
        click('open', 'aaaaaaaaaa');
        click('qa', 'bbbbbbbbbb');
        expect(JSON.parse(saved['hub.ws.qa'])).toEqual({ bbbbbbbbbb: true });
        expect((el.innerHTML.match(/class="th-tag th-tag-qa"/g) || []).length).toBe(3);
    });
});

describe('admin hub: the API\'s only writes (以後略過類似警告, 確認與對策)', () => {
    const ORIGIN = 'https://eclawbot.com';
    test('an administrator on the hub page can mute and unmute a kind; nothing else can write', async () => {
        const { app, pool, routers } = mount();
        const first = await routers.data.load();
        const post = async (body, who = 'admin', origin = ORIGIN) => { const r = as((await request(app)).post('/api/aihankapps/hub/mutes'), who); return (origin ? r.set('Origin', origin) : r).send(body); };
        const ok = await post({ type: 'rating-alpha', label: 'Alpha 的評分偏低', sampleRef: 'rating-alpha' });
        expect(ok.status).toBe(200);
        expect(ok.body).toMatchObject({ success: true, mute: { type: 'rating-alpha', label: 'Alpha 的評分偏低' } });
        const insert = pool.direct.find(sql => sql.includes('INSERT INTO aihankapps_hub_mutes'));
        expect(insert).toMatch(/ON CONFLICT \(type\) DO UPDATE/);
        // the next answer is built fresh, so the page sees the mute at once
        expect(await routers.data.load()).not.toBe(first);
        const del = await as((await request(app)).delete('/api/aihankapps/hub/mutes/rating-alpha'), 'admin').set('Origin', ORIGIN);
        expect(del.status).toBe(200);
        expect(pool.direct.some(sql => sql.includes('DELETE FROM aihankapps_hub_mutes'))).toBe(true);
        // refused: no or a foreign Origin, not an administrator, not signed in, a kind that may not be muted, any other write
        expect((await post({ type: 'rating-alpha', label: 'x' }, 'admin', null)).status).toBe(403);
        expect((await post({ type: 'rating-alpha', label: 'x' }, 'admin', 'https://evil.example')).status).toBe(403);
        expect((await post({ type: 'rating-alpha', label: 'x' }, 'member')).status).toBe(403);
        expect((await post({ type: 'rating-alpha', label: 'x' }, 'nobody')).status).toBe(401);
        expect((await post({ type: 'human', label: 'x' })).body).toEqual({ success: false, error: 'MUTE_TYPE' });
        expect((await post({ type: 'feedback-eclaw', label: 'x' })).body).toEqual({ success: false, error: 'MUTE_TYPE' });
        expect((await post({ type: 'rating-alpha', label: '', extra: 1 })).body).toEqual({ success: false, error: 'MUTE_SHAPE' });
        expect((await as((await request(app)).post('/api/aihankapps/hub/data'), 'admin').set('Origin', ORIGIN).send({})).status).toBe(405);
        expect((await as((await request(app)).delete('/api/aihankapps/hub/mutes'), 'admin').set('Origin', ORIGIN)).status).toBe(405);
        expect((await as((await request(app)).put('/api/aihankapps/hub/mutes'), 'admin').set('Origin', ORIGIN).send({})).status).toBe(405);
        expect(pool.direct.filter(sql => sql.includes('INSERT INTO aihankapps_hub_mutes'))).toHaveLength(1);
    });

    test('an administrator on the hub page can confirm an alert, with or without a countermeasure, and take it back', async () => {
        const { app, pool, routers } = mount();
        const first = await routers.data.load(), firstAlerts = await routers.alerts.load();
        const post = async (body, who = 'admin', origin = ORIGIN) => { const r = as((await request(app)).post('/api/aihankapps/hub/acks'), who); return (origin ? r.set('Origin', origin) : r).send(body); };
        const ok = await post({ ref: 'worker-bad-x@20261110-0900', title: 'worker 出錯', plan: '先觀察兩天' });
        expect(ok.status).toBe(200);
        expect(ok.body).toMatchObject({ success: true, ack: { ref: 'worker-bad-x@20261110-0900', title: 'worker 出錯', plan: '先觀察兩天' } });
        expect(pool.direct.find(sql => sql.includes('INSERT INTO aihankapps_hub_acks'))).toMatch(/ON CONFLICT \(ref\) DO UPDATE/);
        // both the page's answer and the schedule's are built fresh, so the dot clears and the schedule sees it at once
        expect(await routers.data.load()).not.toBe(first);
        expect(await routers.alerts.load()).not.toBe(firstAlerts);
        expect((await post({ ref: 'human-x' })).body).toMatchObject({ success: true, ack: { ref: 'human-x', plan: null } });
        // the notification ID travels in the path, with its @ and dots
        const del = await as((await request(app)).delete('/api/aihankapps/hub/acks/' + encodeURIComponent('worker-bad-x@20261110-0900')), 'admin').set('Origin', ORIGIN);
        expect(del.status).toBe(200);
        expect(del.body).toMatchObject({ success: true, ref: 'worker-bad-x@20261110-0900' });
        expect(pool.direct.some(sql => sql.includes('DELETE FROM aihankapps_hub_acks'))).toBe(true);
        // refused: no or a foreign Origin, not an administrator, not signed in, a bad ID, an over-long countermeasure, unknown fields
        expect((await post({ ref: 'a' }, 'admin', null)).status).toBe(403);
        expect((await post({ ref: 'a' }, 'admin', 'https://evil.example')).status).toBe(403);
        expect((await post({ ref: 'a' }, 'member')).status).toBe(403);
        expect((await post({ ref: 'a' }, 'nobody')).status).toBe(401);
        expect((await post({ ref: 'bad ref' })).body).toEqual({ success: false, error: 'ACK_REF' });
        expect((await post({ ref: 'a', plan: 'x'.repeat(1001) })).body).toEqual({ success: false, error: 'ACK_PLAN' });
        expect((await post({ ref: 'a', state: 'done' })).body).toEqual({ success: false, error: 'ACK_SHAPE' });
        expect((await as((await request(app)).delete('/api/aihankapps/hub/acks'), 'admin').set('Origin', ORIGIN)).status).toBe(405);
        expect((await as((await request(app)).delete('/api/aihankapps/hub/acks/a'), 'admin')).status).toBe(403);
        expect((await as((await request(app)).put('/api/aihankapps/hub/acks/a'), 'admin').set('Origin', ORIGIN).send({})).status).toBe(405);
        expect(pool.direct.filter(sql => sql.includes('INSERT INTO aihankapps_hub_acks'))).toHaveLength(2);
    });

    // The page itself: the countermeasure box beside 確認, the usage battery, and the menu that a phone keyboard used to close.
    test('the page offers the countermeasure box, the usage battery, and keeps a menu open when only the height changes', () => {
        const app = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-app.js'), 'utf8'), html = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/index.html'), 'utf8');
        expect(app).toContain("String(text || '').trim() ? '確認，送出對策' : '確認，我知道了'");
        expect(app).toMatch(/data-bind="al-plan" data-v="' \+ esc\(a\.ref\)/);
        expect(app).toMatch(/D\.ack\(ref, el\.dataset\.title \|\| '', plan\)/);         // what it sends: aihankapps-hub-alert-reply.test.js
        expect(app).not.toMatch(/S\.acks|store\.set\('acks'/);                      // no longer a per-browser note
        expect(app).toMatch(/e\.isComposing \|\| e\.keyCode === 229/);               // Enter while choosing a Chinese character does not send
        expect(app).toMatch(/if \(focus && !coarse\(\)\)/);                             // no keyboard on a touch screen just for opening a menu
        expect(app).toMatch(/if \(window\.innerWidth === lastWidth\) \{[^}]*maxHeight/);  // a keyboard changes the height only: the menu stays
        expect(app).not.toMatch(/addEventListener\('resize', closePop\)/);
        expect(html).toMatch(/id="quota" data-act="pop-quota" data-pop aria-haspopup="dialog" hidden/);
        expect(html).toContain('id="quota-fill"');
    });
});

describe('admin hub API responses are compressed (12/19 cost)', () => {
    test('API JSON drops no-transform so gzip applies; pages keep it', async () => {
        const compression = require('compression');
        const big = { tasks: Array.from({ length: 400 }, (_, i) => ({ id: i, requirements: '寫：muse-1｜驗：muse-2｜照共用設計手冊'.repeat(4) })) };
        const app = express();
        app.use(compression());
        app.get('/api', hub.apiHeaders, (_req, res) => res.json(big));
        app.get('/page', hub.privateHeaders, (_req, res) => res.json(big));
        const api = await (await request(app)).get('/api').set('Accept-Encoding', 'gzip');
        expect(api.headers['content-encoding']).toBe('gzip');
        expect(api.headers['cache-control']).toBe('private, no-store, max-age=0');
        const page = await (await request(app)).get('/page').set('Accept-Encoding', 'gzip');
        expect(page.headers['content-encoding']).toBeUndefined();
        expect(page.headers['cache-control']).toBe('private, no-store, no-transform, max-age=0');
    });
});
