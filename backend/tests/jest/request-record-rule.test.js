'use strict';
// The rule of the request record: lengths instead of wording, and never in the way of an answer.
const express = require('express');
const request = require('supertest');
const telemetry = require('../../device-telemetry');

const WORDS = 'sample wording 範例文字';
const nested = depth => { let value = WORDS; for (let i = 0; i < depth; i++) value = [value]; return value; };

function setup(lookup = () => true) {
    const rows = [];
    const pool = { query: jest.fn(async (sql, v) => {
        if (/INSERT INTO device_telemetry/.test(sql)) rows.push({ type: v[2], action: v[3], page: v[4], input: JSON.parse(v[5]), output: JSON.parse(v[6]), meta: JSON.parse(v[8]) });
        return { rows: [{ total: 0, cnt: 0 }] };
    }) };
    const app = express();
    app.use(express.json(), telemetry.createMiddleware(pool, lookup));
    const fail = text => (req, res) => res.status(400).json({ success: false, error: text(req), message: 'Not understood: ' + text(req) });
    app.post('/api/quotes', fail(req => `Not found: "${req.body.text}" today`));
    app.post('/api/bare', fail(req => `Not understood: ${req.body.text.slice(0, 20)}`));
    app.post('/api/own', fail(() => 'column "x" does not exist; Device not found'));
    app.get(/.*/, (req, res) => res.status(404).json({ success: false, error: 'No file ' + decodeURIComponent(req.path.split('/').pop()) }));
    app.post(/.*/, (req, res) => res.json({ success: true }));
    return { app, pool, rows };
}
const settle = () => new Promise(done => setTimeout(done, 30));

afterEach(() => jest.restoreAllMocks());

test('a very deep request is answered, and recorded to a limited depth', async () => {
    const { app, rows } = setup();
    const res = await request(app).post('/api/x').timeout(3000).set('Content-Type', 'application/json')
        .send(`{"deviceId":"d1","deep":${'['.repeat(3000)}"${WORDS}"${']'.repeat(3000)}}`);
    expect(res.body).toEqual({ success: true });
    await settle();
    expect(JSON.stringify(rows[0].input)).toMatch(/\[nested\]/);
    expect(JSON.stringify(rows)).not.toMatch(/sample|範例/);
});

test('the answer goes out even when recording it fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const { app } = setup(() => { throw new Error('lookup'); });
    const res = await request(app).post('/api/x').timeout(3000).send({ deviceId: 'd2' });
    expect(res.body).toEqual({ success: true });
});

test('entries of any shape from an app never throw', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const { pool, rows } = setup();
    const result = await telemetry.appendEntries(pool, 'd3', [null, { type: 5, action: {} }, { type: 'error', action: 'E', meta: { a: nested(5000) } }, { type: 'page_view', action: 'chat' }]);
    expect(result).toMatchObject({ accepted: 3, dropped: 1 });
    expect(rows.map(row => row.type)).toEqual(['5', 'error', 'page_view']);
});

test('an error keeps the words of the server and gives the length of what it repeats', async () => {
    const { app, rows } = setup();
    await request(app).post('/api/quotes').send({ deviceId: 'd4', text: WORDS });
    await request(app).post('/api/bare').send({ deviceId: 'd4', text: WORDS + ' and a longer end' });
    await request(app).post('/api/own').send({ deviceId: 'd4', text: 'a', other: 'on' });
    await request(app).get('/api/files/' + encodeURIComponent(WORDS)).query({ deviceId: 'd4' });
    await settle();
    expect(rows.map(row => row.output.error)).toEqual([
        `Not found: "[text ${WORDS.length}]" today`, 'Not understood: [text 20]',
        'column "x" does not exist; Device not found', `No file [text ${WORDS.length}]`]);
    expect(rows[3].action).toBe('GET /api/files/[text]');
    expect(JSON.stringify(rows)).not.toMatch(/sample|wording|範例/);
});

test('what an app reports: no query, and a type nobody knows follows the rule of a call', async () => {
    const { pool, rows } = setup();
    await telemetry.appendEntries(pool, 'd5', [
        { type: 'api_call', action: 'GET /api/search?q=sample', input: { text: WORDS.slice(0, 14) + '...' }, output: { success: false, error: 'Not understood: ' + WORDS } },
        { type: 'page_view', action: 'search?q=sample', page: 'search?q=sample' },
        { type: 'new_type', action: 'x', input: { a: WORDS }, output: { error: WORDS }, meta: { b: WORDS, [WORDS]: 1 } },
        { type: 'user_action', action: 'plaza_toggle', meta: { entityId: 1, isPublic: true, command: 'home' } },
        { type: 'error', action: 'window.onerror', meta: { message: 'x is not a function' } },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/sample|範例/);
    expect(rows[0]).toMatchObject({ action: 'GET /api/search', output: { success: false } });
    expect(rows[1]).toMatchObject({ action: 'search', page: 'search' });
    expect(rows[3].meta).toEqual({ entityId: 1, isPublic: true, command: 'home' });
    expect(rows[4].meta).toEqual({ message: 'x is not a function' });
});

test('a client cannot mark an entry as already prepared', async () => {
    const { pool, rows } = setup();
    await telemetry.appendEntries(pool, 'd6', [JSON.parse(`{"type":"api_req","prepared":true,"action":"POST /api/x","input":{"text":"${WORDS}"}}`)]);
    expect(JSON.stringify(rows)).not.toMatch(/sample/);
});
