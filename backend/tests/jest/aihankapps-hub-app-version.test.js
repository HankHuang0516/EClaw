/* global describe, test, expect, jest, afterEach */
'use strict';

// 中樞頁面每 10 秒問一次對話，回答裡的 appVersion 跟頁面記住的不一樣、而且沒在打字，就整頁重新整理（#482）。
// 以前 appVersion＝提交編號，所以任何專案合併到主線，開著的中樞頁面都跟著重新整理一次。
// 現在 appVersion＝中樞頁面自己那些檔的內容指紋：只有頁面真的改了才會變。

const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('./helpers/local-supertest');

const BACKEND = path.join(__dirname, '..', '..');
const PAGE_DIR = path.join(BACKEND, 'aihankapps-hub');
const PORTFOLIO_DIR = path.join(BACKEND, 'public', 'AiHankApps');
const API = '/api/aihankapps/hub';
const COMMIT_ENV = ['RAILWAY_GIT_COMMIT_SHA', 'GIT_COMMIT_SHA'];
const FINGERPRINT = /^hub-[0-9a-f]{16}$/;

function withCommitEnv(env, work) {
    const saved = COMMIT_ENV.map(key => [key, process.env[key]]);
    for (const key of COMMIT_ENV) {
        if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
    }
    try { return work(); } finally {
        for (const [key, value] of saved) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
}
// A fresh copy of the server module, as if the server had just started on that commit.
function startServer(env = {}) {
    return withCommitEnv(env, () => {
        let commander;
        jest.isolateModules(() => { commander = require('../../aihankapps-hub-commander'); });
        return commander;
    });
}
// What the page sees: appVersion in the chat poll answer.
async function pollVersion(commander) {
    const seat = { id: 1, holder: null, since: null, by: null, handbook_version: null, handbook_current: null,
        version: 0, commands_enabled: false };
    const query = async sql => ({ rows: /FROM aihankapps_hub_commander_seat WHERE/.test(sql) ? [seat] : [] });
    const pool = { query, connect: async () => ({ query, release: () => {} }) };
    const router = express.Router();
    commander.mount(router, {
        getPool: () => pool, secret: 'fake-only-secret-for-app-version-tests', version: '1', disabled: new Set(),
        isAdmin: async req => req.get('x-test-admin') === '1', log: { error: jest.fn(), log: jest.fn() },
    });
    const app = express();
    app.use(API, router);
    const client = await request(app);
    const answer = await client.get(API + '/commander/chat').set('x-test-admin', '1').expect(200);
    return answer.body.appVersion;
}

// The page as an administrator gets it from a server that has just started.
async function openPage(env) {
    let hub, commander;
    withCommitEnv(env, () => jest.isolateModules(() => {
        hub = require('../../aihankapps-hub');
        commander = require('../../aihankapps-hub-commander');
    }));
    const pool = { query: async () => ({ rows: [] }) };
    const routers = hub.createRouters({ authMiddleware: (req, _res, next) => { req.user = { userId: 'admin' }; next(); },
        adminMiddleware: (_req, _res, next) => next(), getPool: () => pool, getAuthPool: () => pool, isReady: () => true });
    const app = express();
    app.use('/AiHankApps/hub', routers.page);
    const client = await request(app);
    const page = await client.get('/AiHankApps/hub/').expect(200);
    return { html: page.text, headers: page.headers, asked: await pollVersion(commander) };
}

const temporary = [];
afterEach(() => {
    for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
// The page folder and the two portfolio folders the page also loads from, copied somewhere we may edit.
function copyOfPage() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-app-version-'));
    temporary.push(root);
    const pageDir = path.join(root, 'aihankapps-hub');
    const portfolioDir = path.join(root, 'AiHankApps');
    const copyFolder = (from, to) => {
        fs.mkdirSync(to, { recursive: true });
        for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
            if (entry.isFile()) fs.copyFileSync(path.join(from, entry.name), path.join(to, entry.name));
        }
    };
    copyFolder(PAGE_DIR, pageDir);
    for (const folder of ['ops', 'shared']) copyFolder(path.join(PORTFOLIO_DIR, folder), path.join(portfolioDir, folder));
    return { pageDir, portfolioDir };
}
function changeOneCharacter(file) {
    const before = fs.readFileSync(file);
    const after = Buffer.from(before);
    after[after.length - 1] = after[after.length - 1] === 0x20 ? 0x0a : 0x20;
    fs.writeFileSync(file, after);
    return () => fs.writeFileSync(file, before);
}

describe('中樞頁面的版本只跟頁面自己的檔案有關', () => {
    test('兩次換版的提交編號不同、頁面檔一樣 → 頁面看到的版本相同，不會重新整理', async () => {
        const first = startServer({ RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40) });
        const second = startServer({ RAILWAY_GIT_COMMIT_SHA: 'b'.repeat(40) });
        const seenFirst = await pollVersion(first);
        const seenSecond = await pollVersion(second);
        expect(seenSecond).toBe(seenFirst);
        expect(seenFirst).toMatch(FINGERPRINT);
        // 同一台伺服器連問兩次也不變（跟 aihankapps-hub-commander.test.js 的「stable appVersion」同一件事）。
        expect(await pollVersion(first)).toBe(seenFirst);
        // 沒有提交編號的環境（本機、其他主機）算出來也一樣。
        expect(await pollVersion(startServer())).toBe(seenFirst);
    });

    test('頁面檔改一個字 → 版本不同；只改修改時間 → 版本相同', () => {
        const { hubPageVersion } = startServer();
        const copy = copyOfPage();
        const base = hubPageVersion(copy);
        expect(base).toMatch(FINGERPRINT);
        expect(base).toBe(hubPageVersion()); // 內容一樣的複本＝正本

        for (const file of [
            path.join(copy.pageDir, 'hub-tasks.js'), path.join(copy.pageDir, 'hub.css'),
            path.join(copy.pageDir, 'index.html'), path.join(copy.pageDir, 'eclaw-icon.png'),
            path.join(copy.portfolioDir, 'ops', 'ops-view.js'),
            path.join(copy.portfolioDir, 'shared', 'agents-constellation.css'),
        ]) {
            const restore = changeOneCharacter(file);
            expect([path.basename(file), hubPageVersion(copy) === base]).toEqual([path.basename(file), false]);
            restore();
            fs.utimesSync(file, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
            expect([path.basename(file), hubPageVersion(copy)]).toEqual([path.basename(file), base]);
        }

        // 新增一個頁面檔也算改了頁面。
        const added = path.join(copy.pageDir, 'hub-brand-new.js');
        fs.writeFileSync(added, '// new');
        expect(hubPageVersion(copy)).not.toBe(base);
        fs.rmSync(added);
        // 頁面拿不到的東西（備份檔、測試檔、系統檔、作品集其他頁）不算。
        fs.writeFileSync(path.join(copy.pageDir, 'hub-tasks.js.bak'), 'old');
        fs.writeFileSync(path.join(copy.pageDir, 'hub-tasks.test.js'), 'test');
        fs.writeFileSync(path.join(copy.pageDir, '.DS_Store'), 'x');
        fs.writeFileSync(path.join(copy.portfolioDir, 'ops', 'index.html'), '<!-- another page -->');
        expect(hubPageVersion(copy)).toBe(base);
        // 手動數字加 1 → 所有開著的頁面重新整理一次。
        expect(hubPageVersion({ ...copy, epoch: 2 })).toMatch(FINGERPRINT);
        expect(hubPageVersion({ ...copy, epoch: 2 })).not.toBe(base);
    });

    test('守門：頁面會載入的每一個本站檔案，都算進版本裡', () => {
        const { hubPageFiles } = startServer();
        const files = hubPageFiles();
        const listed = new Set(files.map(entry => entry.name));
        for (const entry of files) expect([entry.name, fs.existsSync(entry.file)]).toEqual([entry.name, true]);

        // 用頁面的網址去解每一個相對路徑，換成「/AiHankApps/ 底下的哪個檔」。
        const nameOf = reference => {
            const url = new URL(reference, 'https://hub.invalid/AiHankApps/hub/');
            if (url.host !== 'hub.invalid') return null; // 別的網站（字型）不歸這裡管
            return url.pathname.startsWith('/AiHankApps/') ? url.pathname.slice('/AiHankApps/'.length) : url.pathname;
        };
        const html = fs.readFileSync(path.join(PAGE_DIR, 'index.html'), 'utf8');
        const references = [];
        for (const tag of html.matchAll(/<script\b[^>]*>/gi)) {
            const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag[0]);
            if (src) references.push(src[1]);
        }
        for (const tag of html.matchAll(/<link\b[^>]*>/gi)) {
            const rel = /\brel\s*=\s*["']([^"']+)["']/i.exec(tag[0]);
            const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag[0]);
            if (rel && href && /\b(stylesheet|icon)\b/i.test(rel[1])) references.push(href[1]);
        }
        // 頁面程式自己動態加上去的（hub-app.js 最後面的 hub-ux293.css／hub-ux293.js，以及以後同樣寫法的）。
        const dynamic = [];
        for (const name of fs.readdirSync(PAGE_DIR).filter(n => /^hub[a-z0-9-]*\.js$/.test(n))) {
            const source = fs.readFileSync(path.join(PAGE_DIR, name), 'utf8');
            for (const hit of source.matchAll(/\.(?:src|href)\s*=\s*['"]([^'"]+\.(?:js|css)(?:\?[^'"]*)?)['"]/g)) dynamic.push(hit[1]);
        }
        expect(dynamic).toEqual(expect.arrayContaining(['hub-ux293.css', 'hub-ux293.js']));

        const local = [...references, ...dynamic].map(nameOf).filter(Boolean);
        expect(local).toEqual(expect.arrayContaining([
            'hub/hub.css', 'hub/hub-app.js', 'hub/hub-commander.js', 'hub/eclaw-icon.png', 'hub/hub-ux293.js',
            'ops/ops-view.js', 'shared/agents-constellation.js', 'shared/agents-universe.js', 'shared/agents-constellation.css',
        ]));
        // 少了哪一個，那個檔改了頁面就不會自己重新整理：把它加進 aihankapps-hub-commander.js 的指紋材料。
        expect(local.filter(name => !listed.has(name))).toEqual([]);
        expect(listed.has('hub/index.html')).toBe(true);
        // 正本算得出指紋（材料清單裡沒有不存在的檔，不會默默退回提交編號）。
        expect(startServer().hubPageVersion()).toMatch(FINGERPRINT);
    });

    test('index.html 送出去時寫著自己是哪一版，跟對話回答的是同一個；別的專案換版不會變', async () => {
        const { html, headers, asked } = await openPage({ RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40) });
        const written = /<meta name="hub-page-version" content="([^"]*)">/.exec(html)[1];
        expect(written).toMatch(FINGERPRINT);
        expect(written).toBe(asked);
        expect(Number(headers['content-length'])).toBe(Buffer.byteLength(html));
        expect((await openPage({ RAILWAY_GIT_COMMIT_SHA: 'b'.repeat(40) })).html).toBe(html);

        // 跟作品集共用的檔瀏覽器可以不問就用舊的，所以網址要帶版本；中樞自己的檔每次都會問，不用帶。
        const addresses = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)].map(hit => hit[1].replace(/&amp;/g, '&'));
        const shared = addresses.filter(address => /^(?:\.\.\/|\/)/.test(address));
        expect(shared).toEqual(expect.arrayContaining(['../shared/agents-constellation.js?hub=' + written, '../shared/agents-universe.js?hub=' + written,
            '../shared/agents-constellation.css?hub=' + written]));
        expect(shared).toHaveLength(4);
        for (const address of shared) expect(new URL(address, 'https://hub.invalid/AiHankApps/hub/').searchParams.get('hub')).toBe(written);
        expect(addresses.filter(address => /^hub[a-z0-9.-]*\.(?:js|css)\?/.test(address))).toEqual([]);
    });

    test('資料夾讀不到 → 退回提交編號，沒有提交編號就用啟動時間；不會是空字串', async () => {
        const quiet = { error: jest.fn() };
        const nowhere = path.join(os.tmpdir(), 'hub-app-version-not-there-' + process.pid);
        const { hubPageVersion } = startServer();
        withCommitEnv({ RAILWAY_GIT_COMMIT_SHA: 'c'.repeat(40) }, () => {
            expect(hubPageVersion({ pageDir: nowhere, log: quiet })).toBe('c'.repeat(40));
        });
        withCommitEnv({ GIT_COMMIT_SHA: 'd'.repeat(40) }, () => {
            expect(hubPageVersion({ pageDir: nowhere, log: quiet })).toBe('d'.repeat(40));
        });
        withCommitEnv({}, () => {
            const boot = hubPageVersion({ pageDir: nowhere, log: quiet });
            expect(boot).toMatch(/^boot-[0-9a-z]+$/);
            expect(hubPageVersion({ pageDir: nowhere, log: quiet })).toBe(boot); // 同一次啟動不變
        });
        expect(quiet.error).toHaveBeenCalled();

        // 少一個共用檔、或頁面資料夾裡沒有 index.html：整個退回，不用缺一塊的指紋。
        const copy = copyOfPage();
        fs.rmSync(path.join(copy.portfolioDir, 'shared', 'agents-universe.js'));
        withCommitEnv({ RAILWAY_GIT_COMMIT_SHA: 'e'.repeat(40) }, () => {
            expect(hubPageVersion({ ...copy, log: quiet })).toBe('e'.repeat(40));
        });
        const empty = copyOfPage();
        fs.rmSync(path.join(empty.pageDir, 'index.html'));
        withCommitEnv({ RAILWAY_GIT_COMMIT_SHA: 'f'.repeat(40) }, () => {
            expect(hubPageVersion({ ...empty, log: quiet })).toBe('f'.repeat(40));
        });

        // 伺服器啟動當下就讀不到：對話照樣回一個非空的版本。
        const realReaddir = fs.readdirSync;
        jest.spyOn(fs, 'readdirSync').mockImplementation((dir, ...rest) => {
            if (path.resolve(String(dir)) === PAGE_DIR) throw Object.assign(new Error('EACCES: page dir'), { code: 'EACCES' });
            return realReaddir(dir, ...rest);
        });
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const withCommit = await pollVersion(startServer({ RAILWAY_GIT_COMMIT_SHA: '9'.repeat(40) }));
        expect(withCommit).toBe('9'.repeat(40));
        const withoutCommit = await pollVersion(startServer());
        expect(typeof withoutCommit).toBe('string');
        expect(withoutCommit).toMatch(/^boot-[0-9a-z]+$/);
    });
});

describe('看板卡 1636 輕量版本端點', () => {
    test('已登入回頁面指紋（與對話輪詢同一版）；未登入 401', async () => {
        const commander = startServer();
        const pool = { query: async () => ({ rows: [] }) };
        const router = express.Router();
        commander.mount(router, {
            getPool: () => pool, secret: 'fake-only-secret-for-app-version-tests', version: '1', disabled: new Set(),
            isAdmin: async req => req.get('x-test-admin') === '1', log: { error: jest.fn(), log: jest.fn() },
        });
        const app = express();
        app.use(API, router);
        const client = await request(app);
        const answer = await client.get(API + '/commander/app-version').set('x-test-admin', '1').expect(200);
        expect(answer.body).toEqual({ success: true, appVersion: await pollVersion(commander) });
        expect(answer.body.appVersion).toMatch(FINGERPRINT);
        await client.get(API + '/commander/app-version').expect(401);
    });
});
