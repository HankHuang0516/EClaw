'use strict';

// The list of origins that may call this server with a sign-in holds only addresses in use today.
// Asks the real server, and reads every server file, so a second list added elsewhere is noticed too.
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

const ROOT = path.resolve(__dirname, '../../..');
const HOSTED = '.up.railway.app';
// The address this server once had, and any other name on the same shared hosting domain.
const RETIRED = ['eclaw', 'some-other-name'].map(name => `https://${name}${HOSTED}`);
const CURRENT = ['https://eclawbot.com', 'https://www.eclawbot.com', 'https://minigame.eclawbot.com'];

let app;
beforeAll(() => { app = require('../../index'); });
afterAll(async () => {
    app.io.close();
    await new Promise(resolve => app.httpServer.close(resolve));
    jest.resetModules();
});

const ask = (url, origin) => request(app).get(url).set('Host', 'localhost').set('Origin', origin);

test.each(RETIRED)('%s is not trusted', async (origin) => {
    const api = await ask('/api/health', origin);
    expect(api.headers['access-control-allow-origin']).toBeUndefined();
    const socket = await ask('/socket.io/?EIO=4&transport=polling', origin);
    expect(socket.headers['access-control-allow-origin']).toBeUndefined();
});

test.each(CURRENT)('%s is still trusted', async (origin) => {
    const res = await ask('/api/health', origin);
    expect(res.headers['access-control-allow-origin']).toBe(origin);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
});

test.each(CURRENT.slice(0, 2))('the live channel still accepts %s', async (origin) => {
    const res = await ask('/socket.io/?EIO=4&transport=polling', origin);
    expect(res.headers['access-control-allow-origin']).toBe(origin);
});

test('callers without an origin (the phone Apps, curl) are served as before', async () => {
    const res = await request(app).get('/api/health').set('Host', 'localhost');
    expect(res.status).toBe(200);
});

test('www still leads to the main address', async () => {
    const res = await request(app).get('/portal/index.html').set('Host', 'www.eclawbot.com').set('X-Forwarded-Proto', 'https');
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe('https://eclawbot.com/portal/index.html');
});

test.each(['eclaw-desktop/index.html', 'eclaw-desktop/src-tauri/tauri.conf.json'])('%s may connect to our own address only', (file) => {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    expect(text).toContain('https://eclawbot.com');
    expect(text).not.toContain(HOSTED);
});

test('no server file names an address on the shared hosting domain', () => {
    const skip = new Set(['node_modules', 'tests', 'public', 'coverage']), found = [];
    const visit = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) { if (!skip.has(entry.name) && !entry.name.startsWith('.')) visit(file); }
            else if (/\.(js|cjs|mjs|json)$/.test(entry.name) && fs.readFileSync(file, 'utf8').includes(HOSTED)) found.push(path.relative(ROOT, file));
        }
    };
    visit(path.join(ROOT, 'backend'));
    expect(found).toEqual([]);
});

// It sends a password, so it must be told where to.
test('the gateway sign-in check has no built-in address', () => {
    expect(fs.readFileSync(path.join(ROOT, 'backend/tests/test-ws-auth.js'), 'utf8')).not.toContain(HOSTED);
});
