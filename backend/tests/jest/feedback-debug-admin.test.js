/**
 * The list of reports waiting for a debug run, the result of a run, and the answer to a report are for admins.
 */
require('./helpers/mock-setup');
const request = require('supertest');

// Stand-ins for the session check and the admin check, which the shared mocks leave open.
const auth = require('../../auth')();
auth.authMiddleware = (req, res, next) => {
    if (!req.headers['x-test-user']) return res.status(401).json({ success: false, error: 'Not authenticated' });
    req.user = { role: req.headers['x-test-user'] };
    next();
};
auth.adminMiddleware = (req, res, next) => (req.user?.role === 'admin' ? next() : res.status(403).json({ success: false, error: 'Admin access required' }));
const feedback = require('../../device-feedback');

const DEVICE = { deviceId: 'debug-list-device', deviceSecret: 'synthetic-debug-list' };
const ADMIN_DEVICE = { deviceId: 'debug-admin-device', deviceSecret: 'synthetic-debug-admin' };
const adminsBefore = process.env.ADMIN_DEVICE_IDS;
let app;
let server;
const call = (method, path) => request(server)[method](path).set('Host', 'localhost');

beforeAll(async () => {
    process.env.ADMIN_DEVICE_IDS = ADMIN_DEVICE.deviceId;
    app = require('../../index');
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    for (const device of [DEVICE, ADMIN_DEVICE]) await call('post', '/api/device/register').send({ ...device, entityId: 0 });
});
afterAll(async () => {
    if (adminsBefore === undefined) delete process.env.ADMIN_DEVICE_IDS;
    else process.env.ADMIN_DEVICE_IDS = adminsBefore;
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => app.httpServer.close(resolve));
});
beforeEach(() => {
    feedback.getPendingDebugFeedback = jest.fn(async () => [{ id: 7, message: 'example' }]);
    feedback.saveDebugResult = jest.fn(async () => true);
    feedback.getFeedbackById = jest.fn(async (_, id) => ({ id, device_id: DEVICE.deviceId, message: 'example' }));
    feedback.updateFeedback = jest.fn(async () => true);
    feedback.deleteFeedbackPhotos = jest.fn(async () => 2);
});

const list = () => call('get', '/api/feedback/pending-debug').query({ ...DEVICE, limit: '5' });
const save = () => call('post', '/api/feedback/7/debug-result').send({ ...DEVICE, debugStatus: 'analyzed', debugResult: { summary: 'example' } });
const answer = (as = DEVICE, change = { status: 'resolved', resolution: 'reply' }) => call('patch', '/api/feedback/7').send({ ...as, ...change });

it.each([['the device that sent the report', null, 401], ['a signed-in user', 'user', 403]])('%s is turned away', async (_who, role, status) => {
    for (const make of [list, save, answer]) {
        const req = make();
        if (role) req.set('x-test-user', role);
        const res = await req;
        expect(res.status).toBe(status);
        expect(JSON.stringify(res.body)).not.toContain('example');
    }
    expect(feedback.getPendingDebugFeedback).not.toHaveBeenCalled();
    expect(feedback.saveDebugResult).not.toHaveBeenCalled();
    expect(feedback.updateFeedback).not.toHaveBeenCalled();
    expect(feedback.deleteFeedbackPhotos).not.toHaveBeenCalled();
});

it('an admin reads the list and saves a result', async () => {
    const listed = await list().set('x-test-user', 'admin');
    expect(listed.body).toEqual({ success: true, count: 1, feedback: [{ id: 7, message: 'example' }] });
    expect(feedback.getPendingDebugFeedback).toHaveBeenCalledWith(expect.anything(), '5');
    expect((await save().set('x-test-user', 'admin')).body).toEqual({ success: true });
    expect(feedback.saveDebugResult).toHaveBeenCalledWith(expect.anything(), '7', 'analyzed', { summary: 'example' });
});

it('an admin answers a report, signed in or from an admin device', async () => {
    for (const req of [answer({}).set('x-test-user', 'admin'), answer(ADMIN_DEVICE)]) {
        expect((await req).body).toEqual({ success: true, message: 'Updated', photosDeleted: 2 });
    }
    expect(feedback.updateFeedback.mock.calls.map(([, id, updates]) => [id, updates]))
        .toEqual(Array(2).fill([7, { status: 'resolved', resolution: 'reply' }]));
});

it('an admin device needs its own secret', async () => {
    expect((await answer({ ...ADMIN_DEVICE, deviceSecret: DEVICE.deviceSecret })).status).toBe(401);
    expect(feedback.updateFeedback).not.toHaveBeenCalled();
});
