/** Mission routes act only for the device whose credentials were checked. */

const mockQuery = jest.fn();
jest.mock('pg', () => ({ Pool: jest.fn(() => ({ query: mockQuery, connect: jest.fn() })) }));

const crypto = require('crypto');
const express = require('express');
const request = require('supertest');

const SEAL_KEY = '0'.repeat(64);
process.env.SEAL_KEY = SEAL_KEY;
const FILLED = 'filled-in-text';

const devices = {
    'dev-a': { deviceSecret: 'secret-a', entities: { 0: { isBound: true, botSecret: 'bot-a' } } },
    'dev-b': { deviceSecret: 'secret-b', entities: { 0: { isBound: true, botSecret: 'bot-b' } } },
};

let app;
beforeAll(() => {
    app = express();
    app.use(express.json());
    app.use('/api/mission', require('../../mission')(devices, {}).router);
});

beforeEach(() => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(SEAL_KEY, 'hex'), iv);
    const encrypted = cipher.update(JSON.stringify({ NAME_A: FILLED }), 'utf8', 'base64') + cipher.final('base64');
    mockQuery.mockReset();
    mockQuery.mockImplementation(async (sql, params) => (/FROM mission_dashboard md/.test(sql) ? {
        rows: [{
            device_id: params[0], version: 1, last_synced_at: new Date(), todo_list: [], mission_list: [], done_list: [],
            notes: [], souls: [], skills: [{ id: 's', title: 'S', steps: 'use {{NAME_A}}' }], rules: [],
            dv_encrypted_vars: encrypted, dv_iv: iv.toString('hex'), dv_auth_tag: cipher.getAuthTag().toString('hex'), dv_is_locked: false,
        }],
    } : { rows: [], rowCount: 0 }));
});

const dashboard = (query, body) => {
    const r = request(app).get('/api/mission/dashboard').query(query);
    return body ? r.send(body) : r;
};

describe('GET /api/mission/dashboard identity', () => {
    it.each([
        ['deviceSecret', { deviceSecret: 'secret-a' }],
        ['botSecret', { botSecret: 'bot-a', entityId: 0 }],
    ])('serves the device its own dashboard with its %s', async (_name, creds) => {
        const res = await dashboard({ deviceId: 'dev-a', ...creds });
        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body)).toContain(FILLED);
    });

    it('accepts the same deviceId in both places', async () => {
        const res = await dashboard({ deviceId: 'dev-a' }, { deviceId: 'dev-a', deviceSecret: 'secret-a' });
        expect(res.status).toBe(200);
    });

    it.each([
        ['no credentials', { deviceId: 'dev-a' }, undefined],
        ['a wrong deviceSecret', { deviceId: 'dev-a', deviceSecret: 'nope' }, undefined],
        ["another device's deviceSecret", { deviceId: 'dev-a', deviceSecret: 'secret-b' }, undefined],
        ["another device's botSecret", { deviceId: 'dev-a', botSecret: 'bot-b' }, undefined],
        ['two different deviceIds', { deviceId: 'dev-a' }, { deviceId: 'dev-b', deviceSecret: 'secret-b' }],
        ['two different deviceIds with a botSecret', { deviceId: 'dev-a' }, { deviceId: 'dev-b', botSecret: 'bot-b' }],
        ['a repeated deviceId', 'deviceId=dev-a&deviceId=dev-b&deviceSecret=secret-a', undefined],
    ])('rejects %s', async (_name, query, body) => {
        const res = await dashboard(query, body);
        expect([400, 401]).toContain(res.status);
        expect(mockQuery.mock.calls.some(c => /FROM mission_dashboard md/.test(c[0]))).toBe(false);
    });
});
