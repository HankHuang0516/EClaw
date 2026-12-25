/**
 * PATCH /api/feedback/:id is for the device that sent the report and for an admin device.
 */
require('./helpers/mock-setup');
const request = require('supertest');
const feedback = require('../../device-feedback');

const OWNER = { deviceId: 'edit-owner', deviceSecret: 'synthetic-edit-owner' };
const OTHER = { deviceId: 'edit-other', deviceSecret: 'synthetic-edit-other' };
const ADMIN = { deviceId: 'edit-admin', deviceSecret: 'synthetic-edit-admin' };
const adminsBefore = process.env.ADMIN_DEVICE_IDS;
let app;
let server;
const call = (method, path) => request(server)[method](path).set('Host', 'localhost');
const edit = (as, change) => call('patch', '/api/feedback/7').send({ ...as, ...change });

beforeAll(async () => {
    process.env.ADMIN_DEVICE_IDS = ADMIN.deviceId;
    app = require('../../index');
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    for (const device of [OWNER, OTHER, ADMIN]) await call('post', '/api/device/register').send({ ...device, entityId: 0 });
});
afterAll(async () => {
    if (adminsBefore === undefined) delete process.env.ADMIN_DEVICE_IDS;
    else process.env.ADMIN_DEVICE_IDS = adminsBefore;
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => app.httpServer.close(resolve));
});
beforeEach(() => {
    feedback.getFeedbackById = jest.fn(async (_, id) => (id === 7 ? { id, device_id: OWNER.deviceId, message: 'example' } : null));
    feedback.updateFeedback = jest.fn(async () => true);
    feedback.deleteFeedbackPhotos = jest.fn(async () => 2);
});

it.each([
    ['closing it', { status: 'closed' }],
    ['a reply', { resolution: 'example reply' }],
    ['a severity', { severity: 'low' }],
])('another device is turned away: %s', async (_what, change) => {
    const res = await edit(OTHER, change);
    expect([res.status, res.body]).toEqual([403, { success: false, message: 'Access denied' }]);
    expect(feedback.updateFeedback).not.toHaveBeenCalled();
    expect(feedback.deleteFeedbackPhotos).not.toHaveBeenCalled();
});

it.each([['the sender', OWNER], ['an admin device', ADMIN]])('%s closes the report', async (_who, as) => {
    const res = await edit(as, { status: 'resolved' });
    expect(res.body).toEqual({ success: true, message: 'Updated', photosDeleted: 2 });
    expect(feedback.updateFeedback).toHaveBeenCalledWith(expect.anything(), 7, { status: 'resolved' });
});
