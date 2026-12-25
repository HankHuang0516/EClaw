/** The app's plan sync reports the current plan and never changes it. */
const mockQuery = jest.fn();
jest.mock('pg', () => ({ Pool: jest.fn(() => ({ query: mockQuery })) }));

const express = require('express');
const request = require('supertest');

const devices = {};
const app = express();
app.use(express.json());
app.use('/api/subscription', require('../../subscription')(devices, (req, res, next) => next()).router);

const sync = (body) => request(app).post('/api/subscription/verify-google')
    .send({ deviceId: 'device-a', deviceSecret: 'example', purchaseToken: 'example-token', productId: 'e_claw_premium', ...body });
const writes = () => mockQuery.mock.calls.filter(([sql]) => /\b(UPDATE|INSERT|DELETE)\b/i.test(sql));

beforeEach(() => {
    devices['device-a'] = { deviceSecret: 'example', entities: {} };
    mockQuery.mockReset().mockResolvedValue({ rows: [] });
});

test('a device without a plan does not get one', async () => {
    const res = await sync();
    expect(res.status).toBe(410);
    expect(res.body).toMatchObject({ success: false, code: 'paid_plans_unavailable' });
    expect(devices['device-a'].isPremium).toBeUndefined();
    expect(writes()).toEqual([]);
});

test('a running plan is confirmed and not extended', async () => {
    mockQuery.mockResolvedValue({ rows: [{}] });
    expect((await sync()).status).toBe(200);
    devices['device-a'].isPremium = true;
    expect((await sync()).status).toBe(200);
    expect(writes()).toEqual([]);
});

test('credentials are still required', async () => {
    expect((await sync({ deviceSecret: 'other' })).status).toBe(401);
    expect((await sync({ deviceSecret: undefined })).status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
});
