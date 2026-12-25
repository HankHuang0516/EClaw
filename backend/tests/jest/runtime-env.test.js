/**
 * 環境判斷統一用同一個函式（lib/runtime-env.js）。
 */

jest.mock('pg', () => ({
    Pool: jest.fn().mockImplementation(() => ({
        query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
        connect: jest.fn().mockResolvedValue({
            query: jest.fn().mockResolvedValue({ rows: [] }),
            release: jest.fn(),
        }),
        on: jest.fn(),
        end: jest.fn().mockResolvedValue(undefined),
    })),
}));

const fs = require('fs');
const path = require('path');
const request = require('supertest');

const BACKEND = path.join(__dirname, '../..');
const saved = { NODE_ENV: process.env.NODE_ENV, RAILWAY_ENVIRONMENT: process.env.RAILWAY_ENVIRONMENT };

function setEnv(values) {
    for (const name of Object.keys(saved)) {
        if (values[name] === undefined) delete process.env[name];
        else process.env[name] = values[name];
    }
}

afterEach(() => setEnv(saved));

describe('環境判斷統一用同一個函式', () => {
    it.each([
        [{}, false],
        [{ NODE_ENV: 'development' }, false],
        [{ NODE_ENV: 'test' }, false],
        [{ NODE_ENV: 'production' }, true],
        [{ RAILWAY_ENVIRONMENT: 'production' }, true],
        [{ RAILWAY_ENVIRONMENT: 'pr-1' }, true],
        [{ NODE_ENV: 'development', RAILWAY_ENVIRONMENT: 'production' }, true],
    ])('%j → %s', (env, expected) => {
        const { isProductionRuntime } = require('../../lib/runtime-env');
        setEnv(env);
        expect(isProductionRuntime()).toBe(expected);
    });

    it('其他檔案不自己比對 NODE_ENV 是不是 production', () => {
        // server.js / server-simple.js are retired servers; scripts/ run by hand.
        const skip = new Set(['node_modules', 'tests', 'public', 'coverage', 'scripts', 'data']);
        // auth.js: the session cookie option is decided separately.
        const allowed = new Set(['lib/runtime-env.js', 'auth.js']);
        const found = [];
        const visit = (dir) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const file = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    if (!skip.has(entry.name) && !entry.name.startsWith('.')) visit(file);
                } else if (entry.name.endsWith('.js')) {
                    const relative = path.relative(BACKEND, file);
                    const compares = /NODE_ENV\s*[!=]==?\s*['"`]production|RAILWAY_ENVIRONMENT\s*[!=]==?/.test(fs.readFileSync(file, 'utf8'));
                    if (compares && !allowed.has(relative)) found.push(relative);
                }
            }
        };
        visit(BACKEND);
        expect(found.sort()).toEqual([]);
    });
});

describe('Railway 環境沒有設定 NODE_ENV=production', () => {
    let app;

    beforeAll(() => {
        setEnv({ NODE_ENV: 'test', RAILWAY_ENVIRONMENT: 'production' });
        app = require('../../index');
        setEnv(saved);
    });

    afterAll(async () => {
        await new Promise((resolve) => app.httpServer.close(resolve));
        jest.resetModules();
    });

    it('預設錯誤頁只有簡短說明', async () => {
        const res = await request(app).get('/api/media/%E0%A4%A').set('Host', 'localhost');
        expect(res.text).not.toMatch(/node_modules|\.js:\d+/);
        expect(res.text.length).toBeLessThan(400);
    });
});
