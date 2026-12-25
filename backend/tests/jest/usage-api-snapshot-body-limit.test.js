/**
 * POST /api/usage/snapshot takes up to 200 KB. index.js parses JSON for every route with the 100 KB default before
 * the usage router is reached, so the route's own limit never applied and larger snapshots were refused with 413.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const mockQuery = jest.fn(() => Promise.resolve({ rows: [{ id: 1, received_at: new Date(0) }] }));
jest.mock('pg', () => ({ Pool: jest.fn(() => ({ query: (...args) => mockQuery(...args) })) }));

const express = require('express');
const request = require('supertest');
const usageApi = require('../../usage-api');

const source = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
const LINE = "app.use('/api/usage/snapshot', express.json({ limit: require('./usage-api').SNAPSHOT_BODY_LIMIT }));";

// The same order as index.js: this route's parser, the default one, then the routers.
function app() {
    const a = express();
    a.use('/api/usage/snapshot', express.json({ limit: usageApi.SNAPSHOT_BODY_LIMIT }));
    a.use(express.json());
    a.use('/api/usage', usageApi({ 'dev-1': { deviceSecret: 'secret-1', entities: {} } }).router);
    a.post('/api/other', (req, res) => res.json({ ok: true }));
    return a;
}
const body = kb => ({ deviceId: 'dev-1', deviceSecret: 'secret-1', captured_at: new Date().toISOString(),
    claude: { sessions: [{ note: 'x'.repeat(kb * 1024) }] }, codex: {} });

test('a 104 KB snapshot is stored whole', async () => {
    const sent = body(104), res = await request(app()).post('/api/usage/snapshot').send(sent);
    expect(res.status).toBe(200);
    const insert = mockQuery.mock.calls.find(([sql]) => /INSERT INTO usage_snapshots/.test(sql));
    expect(JSON.parse(insert[1][4])).toEqual(sent.claude);
});

test('over 200 KB is still refused, and other routes keep the default limit', async () => {
    expect((await request(app()).post('/api/usage/snapshot').send(body(210))).status).toBe(413);
    expect((await request(app()).post('/api/other').send(body(104))).status).toBe(413);
});

test('index.js gives the route its limit before the default parser runs', () => {
    expect(source.split(LINE)).toHaveLength(2);
    expect(source.indexOf(LINE)).toBeLessThan(source.indexOf('app.use(express.json({\n'));
});
