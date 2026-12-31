'use strict';
// The activity log keeps that the assistant was asked, not what was said.
const express = require('express');
const request = require('supertest');
const telemetry = require('../../device-telemetry');

test('what is written to the assistant stays out of the log, also when an app reports it; other calls keep its length', async () => {
    const rows = [];
    const pool = { query: jest.fn(async (sql, values) => {
        if (/INSERT INTO device_telemetry/.test(sql)) rows.push([values[3], JSON.parse(values[5])]);
        return { rows: [{ total: 0, cnt: 0 }] };
    }) };
    const app = express();
    app.use(express.json(), telemetry.createMiddleware(pool, () => true));
    app.post(/.*/, (req, res) => res.json({ success: true }));
    const body = { deviceId: 'log-test', message: 'words', history: [{ role: 'user', content: 'words' }], images: [{ data: 'x' }], page: 'chat' };
    for (const path of ['/api/ai-support/chat', '/api/ai-support/chat/submit', '/api/other']) await request(app).post(path).send(body);
    await new Promise(resolve => setTimeout(resolve, 20));
    const reported = path => ({ type: 'api_call', action: 'POST ' + path, input: { content: 'words' } });
    await telemetry.appendEntries(pool, 'log-test', [reported('/api/ai-support/chat/submit'), reported('/api/other')]);
    expect(rows.map(([action, input]) => [action, input && (input.message || input.content)])).toEqual([
        ['POST /api/ai-support/chat', null], ['POST /api/ai-support/chat/submit', null], ['POST /api/other', '[text 5]'],
        ['POST /api/ai-support/chat/submit', null], ['POST /api/other', '[text 5]'],
    ]);
});
