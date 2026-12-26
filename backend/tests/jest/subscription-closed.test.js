/** Paid plans are closed: nothing new can be bought, and existing plans keep working. */
const mockQuery = jest.fn();
jest.mock('pg', () => ({ Pool: jest.fn(() => ({ query: mockQuery })) }));

const express = require('express');
const request = require('supertest');

const DAY = 24 * 60 * 60 * 1000;
const devices = {};
const app = express();
let renewDuePlans;
let realFetch;

const get = (route) => request(app).get(`/api/subscription${route}`);
const post = (route, body) => request(app).post(`/api/subscription${route}`).send(body);
const writes = () => mockQuery.mock.calls.map(([sql]) => sql).filter((sql) => /\b(UPDATE|INSERT|DELETE)\b/i.test(sql));

beforeAll(() => {
    process.env.TAPPAY_PARTNER_KEY = 'example';
    process.env.TAPPAY_MERCHANT_ID = 'example';
    delete process.env.OFFICIAL_PERSONAL_BORROW_ENABLED;
    realFetch = global.fetch;
    const timers = jest.spyOn(global, 'setInterval').mockImplementation((fn) => { renewDuePlans = fn; });
    const later = jest.spyOn(global, 'setTimeout').mockImplementation(() => 0);
    const signedIn = (req, _res, next) => { req.user = { userId: 1, deviceId: 'device-a' }; next(); };
    app.use(express.json());
    app.use('/api/subscription', require('../../subscription')(devices, signedIn).router);
    timers.mockRestore();
    later.mockRestore();
});

beforeEach(() => {
    devices['device-a'] = { deviceSecret: 'example', entities: {} };
    mockQuery.mockReset().mockResolvedValue({ rows: [{ id: 1, email: 'user@example.com', device_id: 'device-a' }] });
    global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ status: 0, rec_trade_id: 'example' }) });
});

afterAll(() => { global.fetch = realFetch; });

describe('nothing new can be bought', () => {
    test.each([
        ['no type', { prime: 'example' }],
        ['premium', { prime: 'example', type: 'premium' }],
        ['an unknown type', { prime: 'example', type: 'starter' }],
        ['no card token', {}],
        ['no body', undefined],
    ])('card payment with %s is refused before any charge', async (_name, body) => {
        const res = await post('/tappay/pay', body);
        expect(res.status).toBe(410);
        expect(res.body).toEqual({
            success: false,
            code: 'paid_plans_unavailable',
            error: 'Paid plans are no longer offered. E-coin top-up is still available.',
        });
        expect(global.fetch).not.toHaveBeenCalled();
        expect(mockQuery).not.toHaveBeenCalled();
        expect(devices['device-a'].isPremium).toBeUndefined();
    });

    test('the monthly bot plan is refused before any charge', async () => {
        const res = await post('/tappay/pay', { prime: 'example', type: 'borrow' });
        expect(res.status).toBe(410);
        expect(res.body.error).toBe('personal_borrow_disabled');
        expect(global.fetch).not.toHaveBeenCalled();
        expect(mockQuery).not.toHaveBeenCalled();
    });

    test('the plan list is empty and keeps its shape', async () => {
        const res = await get('/plans');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, plans: [], officialBotMonthlyEcoin: 30000 });
    });
});

describe('existing plans keep working', () => {
    test('a running plan is still shown', async () => {
        const expiresAt = Date.now() + DAY;
        mockQuery.mockResolvedValueOnce({ rows: [{ subscription_status: 'premium', subscription_provider: 'tappay', subscription_expires_at: expiresAt }] })
            .mockResolvedValueOnce({ rows: [{ message_count: 3 }] });
        const res = await get('/status');
        expect(res.body).toEqual({ success: true, status: 'premium', provider: 'tappay', expiresAt, usageToday: 3, usageLimit: null });
        expect(writes()).toEqual([]);
    });

    test('a plan past its end date is marked expired', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ subscription_status: 'premium', subscription_provider: 'tappay', subscription_expires_at: Date.now() - DAY }] });
        const res = await get('/status');
        expect(res.body.status).toBe('expired');
        expect(writes()).toHaveLength(1);
        expect(writes()[0]).toContain("subscription_status = 'expired'");
    });

    test('a plan can still be cancelled', async () => {
        const res = await post('/cancel');
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(writes()).toHaveLength(1);
        expect(writes()[0]).toMatch(/tappay_card_key = NULL,\s+tappay_card_token = NULL/);
    });

    test('the app still confirms a running plan', async () => {
        const res = await post('/verify-google', { deviceId: 'device-a', deviceSecret: 'example' });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
    });

    test('the renewal job is unchanged', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 1, email: 'user@example.com', device_id: 'device-a', tappay_card_key: 'example', tappay_card_token: 'example' }] });
        await renewDuePlans();
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(global.fetch.mock.calls[0][0]).toContain('/pay-by-card-token');
        expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toMatchObject({ amount: 99, currency: 'TWD' });
        expect(writes()).toHaveLength(2);
        expect(writes()[1]).toContain('subscription_expires_at = $1');
    });
});
