'use strict';
// Where a device is stays in memory: not in the activity record, not in what the server prints.
const express = require('express');
const request = require('supertest');
const telemetry = require('../../device-telemetry');

const HERE = { latitude: 12.3456, longitude: 65.4321 };
const NUMBERS = /12\.3456|65\.4321/;

test('the activity record keeps that a position was sent, not the position', async () => {
    const rows = [];
    const pool = { query: jest.fn(async (sql, values) => {
        if (/INSERT INTO device_telemetry/.test(sql)) rows.push([values[3], String(values[5]) + values[6] + values[8]]);
        return { rows: [{ total: 0, cnt: 0 }] };
    }) };
    const app = express();
    app.use(express.json(), telemetry.createMiddleware(pool, () => true));
    app.all(/.*/, (req, res) => res.json({ success: true }));
    await request(app).post('/api/device/location').send({ deviceId: 'pos', ...HERE });
    await request(app).get('/api/gps/recommendations').query({ deviceId: 'pos', lat: HERE.latitude, lng: HERE.longitude });
    await request(app).post('/api/other').send({ deviceId: 'pos', place: { lat: HERE.latitude, lng: HERE.longitude }, note: 'kept' });
    await new Promise(resolve => setTimeout(resolve, 20));
    await telemetry.appendEntries(pool, 'pos', [{ type: 'api_call', action: 'POST /api/device/location', input: HERE, meta: HERE }]);
    for (const line of ['Using last known: 12.3456, 65.4321 (age: 3s)', 'Fresh location: -12.3456, -65.4321', 'Reported: 12.3456, 65.4321 → true']) {
        await telemetry.appendEntries(pool, 'pos', [{ type: 'crash', action: 'Error', meta: { recent_log: 'start\\n[Location] ' + line + '\\nend' } }]);
    }
    expect(rows.map(r => r[0])).toEqual(['POST /api/device/location', 'GET /api/gps/recommendations', 'POST /api/other', 'POST /api/device/location', 'Error', 'Error', 'Error']);
    for (const crash of rows.slice(4)) expect(crash[1]).toMatch(/start.*\[Location\] .*REDACTED.*end/);
    expect(rows.map(r => r[1]).join()).not.toMatch(NUMBERS);
    expect(rows[2][1]).toContain('"note":"[text 4]"');
});
test('asking what is nearby prints no position', async () => {
    const printed = [];
    const spy = jest.spyOn(console, 'log').mockImplementation((...args) => { printed.push(JSON.stringify(args)); });
    const app = express();
    jest.isolateModules(() => require('../../gps-recommendations')(app, { safeEqual: (a, b) => a === b, devices: { pos: { deviceSecret: 's', entities: {} } } }));
    const ask = (lat, lng) => request(app).get('/api/gps/recommendations').query({ deviceId: 'pos', deviceSecret: 's', lat, lng });
    const statuses = [(await ask(12.3456, 65.4321)).status, (await ask(912.3456, 65.4321)).status, (await ask(12.3456, 965.4321)).status, (await ask('x12.3456', 65.4321)).status];
    spy.mockRestore();
    expect(statuses).toEqual([200, 400, 400, 400]);
    expect(printed.length).toBeGreaterThan(3);
    expect(printed.join()).not.toMatch(NUMBERS);
});
