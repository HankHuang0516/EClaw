/**
 * GET /api/logs and GET /api/handshake-failures answer with the caller's own
 * device. The database is a small stand-in that applies the WHERE clause the
 * route built, so each test sees the rows a real table would return.
 */
require('./helpers/mock-setup');
const request = require('supertest');

const tables = { server_logs: [], handshake_failures: [] };

function selectRows(text, params = []) {
    const parts = /^SELECT (.+) FROM (server_logs|handshake_failures) WHERE (.+) ORDER BY created_at DESC LIMIT/s.exec(String(text));
    if (!parts) return { rows: [], rowCount: 0 };
    const [, columns, table, where] = parts;
    const equals = [...where.matchAll(/(\w+) = \$(\d+)/g)].map(m => [m[1], params[m[2] - 1]]);
    const rows = tables[table]
        .filter(row => equals.every(([column, value]) => row[column] === value))
        .map(row => columns === '*' ? { ...row }
            : Object.fromEntries(columns.split(', ').map(column => [column, row[column]])));
    return { rows, rowCount: rows.length };
}

const A = 'own-logs-device-a';
const B = 'own-logs-device-b';
const secretOf = id => `secret-${id}`;
let server;

const get = (path, query) => request(server).get(path).set('Host', 'localhost').query(query);
const asDevice = (id, extra = {}) => ({ deviceId: id, deviceSecret: secretOf(id), ...extra });

beforeAll(async () => {
    const app = require('../../index');
    // One listener on a fixed address for the whole file.
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    for (const id of [A, B]) {
        await request(server).post('/api/device/register').set('Host', 'localhost')
            .send({ deviceId: id, deviceSecret: secretOf(id), entityId: 0 });
    }
    for (const { value: pool } of require('pg').Pool.mock.results) {
        pool.query.mockImplementation(async (text, params) => selectRows(text, params));
    }
    const log = (id, device_id, message) => ({
        id, device_id, message, level: 'info', category: 'transform', entity_id: 0, created_at: new Date(),
        user_id: 'user-1', ip_address: '192.0.2.1', metadata: { targetDeviceId: B },
    });
    tables.server_logs = [
        log(1, A, 'line of a'),
        log(2, B, 'line of b'),
        log(3, null, 'line of no device'),
        log(4, A, `[CROSS_ROUTE] Transform auto-routed reply to sender ${B}:2`),
        log(5, A, `[EXPLICIT_ROUTE] Channel routed reply to ${B}`),
        log(6, A, `[EXPLICIT_ROUTE] targetDeviceId ${B} not found`),
    ];
    const failure = (id, device_id) => ({
        id, device_id, entity_id: 0, webhook_url: `https://${device_id}.example/hook`, error_type: 'timeout',
        http_status: 504, error_message: 'timed out', source: 'register', created_at: new Date(),
        request_payload: { token: 'payload' }, response_body: 'body',
    });
    tables.handshake_failures = [failure(1, A), failure(2, B), failure(3, null)];
});

afterAll(async () => {
    const { httpServer } = require('../../index');
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => httpServer.close(resolve));
});

describe.each([
    ['/api/logs', 'logs', [1, 4, 5, 6], { category: 'transform', level: 'info' }],
    ['/api/handshake-failures', 'failures', [1], { error_type: 'timeout', source: 'register' }],
])('GET %s', (path, key, ownIds, filters) => {
    const ids = res => {
        expect(res.status).toBe(200);
        return res.body[key].map(row => row.id).sort();
    };

    it('returns the rows of the calling device', async () => {
        const res = await get(path, asDevice(A));
        expect(res.status).toBe(200);
        expect(ids(res)).toEqual(ownIds);
        expect(res.body.count).toBe(ownIds.length);
    });

    it('keeps to the calling device when other filters are given', async () => {
        const res = await get(path, asDevice(A, filters));
        expect(ids(res)).toEqual(ownIds);
    });

    it('accepts its own id as filterDevice', async () => {
        const res = await get(path, asDevice(A, { filterDevice: A }));
        expect(ids(res)).toEqual(ownIds);
    });

    it('returns an empty list for another filterDevice', async () => {
        const res = await get(path, asDevice(A, { filterDevice: B }));
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, count: 0, [key]: [] });
    });

    it('returns the other device its own rows', async () => {
        const res = await get(path, asDevice(B));
        expect(ids(res)).toEqual([2]);
    });
});

describe('fields', () => {
    it('/api/logs returns the debugging fields only', async () => {
        const res = await get('/api/logs', asDevice(B));
        expect(Object.keys(res.body.logs[0]).sort())
            .toEqual(['category', 'created_at', 'device_id', 'entity_id', 'id', 'level', 'message']);
    });

    it('/api/logs does not name the device on the other end of a routed reply', async () => {
        const res = await get('/api/logs', asDevice(A));
        expect(res.body.logs.map(row => row.message)).toContain('line of a');
        expect(JSON.stringify(res.body)).not.toContain(B);
    });

    it('/api/handshake-failures returns the summary fields only', async () => {
        const res = await get('/api/handshake-failures', asDevice(A));
        expect(Object.keys(res.body.failures[0]).sort()).toEqual([
            'created_at', 'device_id', 'entity_id', 'error_message', 'error_type', 'http_status', 'id', 'source', 'webhook_url']);
    });
});

describe('GET /api/audit-logs', () => {
    it('can be narrowed to one device and level', async () => {
        const res = await get('/api/audit-logs', { filterDevice: B, level: 'info' });
        expect(res.body.logs.map(row => row.id)).toEqual([2]);
    });
});
