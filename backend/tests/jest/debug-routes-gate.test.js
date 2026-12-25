/**
 * 除錯路由統一走同一道檢查。
 *
 * Every route in the debug namespaces goes through the one shared check in
 * index.js. Express runs handlers in registration order, so this suite walks the
 * real router stack and sends one anonymous request to each route. A debug route
 * added above the check, or inside a router mounted above it, fails here.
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
const NAMESPACES = ['/api/debug', '/api/rental/debug'];
const SHARED_BODY = { error: 'Not found' };

let app;
let routes;
let savedEnv;

const inside = (p, namespace) => p === namespace || p.startsWith(`${namespace}/`);

// Express 4 keeps only the compiled pattern of a mount path; turn it back into text.
function mountPath(layer) {
    if (layer.regexp.fast_slash) return '';
    return layer.regexp.source
        .replace(/^\^/, '')
        .replace('\\/?(?=\\/|$)', '')
        .replace(/\(\?:\\?\/?\(\[\^\\?\/\]\+\?\)\)/g, '/:param')
        .replace(/\\(.)/g, '$1');
}

// Lists every route and every mounted handler, in the order Express runs them.
function walk(stack, prefix = '') {
    const found = [];
    for (const layer of stack) {
        if (layer.route) {
            const methods = Object.keys(layer.route.methods);
            for (const p of [].concat(layer.route.path)) {
                const full = (prefix + String(p)).replace(/(.)\/$/, '$1');
                for (const method of methods) {
                    found.push({ method: method === '_all' ? 'get' : method, path: full });
                }
            }
            continue;
        }
        const mounted = prefix + mountPath(layer);
        if (layer.handle.stack) found.push(...walk(layer.handle.stack, mounted));
        else found.push({ method: 'get', path: mounted, mount: true });
    }
    return found;
}

// '/api/debug' registrations written in the source, so a route that the walk
// cannot see (for example one mounted only under some condition) is noticed too.
function sourceRegistrations() {
    const skip = new Set(['node_modules', 'tests', 'public', 'coverage', 'scripts', 'data']);
    // server.js is the retired standalone server; production starts index.js.
    const skipFiles = new Set([path.join(BACKEND, 'server.js')]);
    const found = [];
    const visit = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (!skip.has(entry.name) && !entry.name.startsWith('.')) visit(file);
            } else if (entry.name.endsWith('.js') && !skipFiles.has(file)) {
                const text = fs.readFileSync(file, 'utf8');
                const re = /\.(?:get|post|put|patch|delete|all|use)\(\s*(['"`])(\/api\/debug(?:\/[^'"`]*)?)\1/g;
                for (const match of text.matchAll(re)) found.push(match[2]);
            }
        }
    };
    visit(BACKEND);
    return [...new Set(found)];
}

beforeAll(() => {
    app = require('../../index');
    routes = walk(app._router.stack).filter((r) => NAMESPACES.some((n) => inside(r.path, n)));
});

afterAll(async () => {
    await new Promise((resolve) => app.httpServer.close(resolve));
    jest.resetModules();
});

beforeEach(() => {
    savedEnv = { NODE_ENV: process.env.NODE_ENV, RAILWAY_ENVIRONMENT: process.env.RAILWAY_ENVIRONMENT };
});

afterEach(() => {
    for (const [name, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
});

describe('除錯路由統一走同一道檢查', () => {
    it('掃描涵蓋程式碼裡登記的每一條除錯路由', () => {
        const registered = sourceRegistrations();
        expect(registered.length).toBeGreaterThan(10);
        const missing = registered.filter((p) => !routes.some((r) => r.path === p || r.path.startsWith(`${p}/`)));
        expect(missing).toEqual([]);
    });

    it.each(NAMESPACES)('%s：共用檢查排在所有除錯路由之前，而且只登記一次', (namespace) => {
        const own = routes.filter((r) => inside(r.path, namespace));
        const shared = own.filter((r) => r.mount && r.path === namespace);
        expect(shared).toHaveLength(1);
        expect(own[0]).toBe(shared[0]);
        expect(own.length).toBeGreaterThan(1);
    });

    it.each([
        ['Railway 環境', { RAILWAY_ENVIRONMENT: 'production' }],
        ['正式模式', { NODE_ENV: 'production' }],
    ])('%s：沒有身分的請求一律得到共用檢查的回應', async (_name, env) => {
        delete process.env.RAILWAY_ENVIRONMENT;
        Object.assign(process.env, env);
        const unexpected = [];
        const unregistered = NAMESPACES.map((n) => ({ method: 'get', path: `${n}/not-registered` }));
        for (const route of [...routes, ...unregistered]) {
            const url = route.path.replace(/:[^/]+/g, 'none');
            const res = await request(app)[route.method](url).set('Host', 'localhost');
            if (res.status !== 404 || JSON.stringify(res.body) !== JSON.stringify(SHARED_BODY)) {
                unexpected.push(`${route.method.toUpperCase()} ${route.path} → ${res.status}`);
            }
        }
        expect(unexpected).toEqual([]);
    });
});
