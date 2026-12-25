'use strict';
// POST /api/feedback and its pictures, sent the way each client sends them. The field names are read from the client
// sources, so renaming one there without the server fails here. The iPhone app that is already installed is written out.
require('./helpers/mock-setup');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const feedback = require('../../device-feedback');
const { mayAddPhotos, photoReference, PHOTO_WINDOW_MS } = require('../../lib/feedback-submission');

const DEVICE = 'feedback-phone', SECRET = 'synthetic-device-secret', PICTURE = Buffer.from('picture');
const read = file => fs.readFileSync(path.join(__dirname, '../../..', file), 'utf8');
const VALUES = { deviceId: DEVICE, deviceSecret: SECRET, message: ' 聊天打不開 ', category: 'question', appVersion: '1.2.3' };
/** The object literal (or Kotlin mapOf) after `marker`, with test values in it. */
function sentBy(file, marker, source) {
    const after = read(file).split(marker)[1];
    const block = after.split(/\n\s*[})]/)[0];
    const names = [...block.matchAll(/^\s*"?(\w+)"?(?=\s*:|\s+to\b|,\s*$)/gm)].map(m => m[1]);
    return Object.fromEntries(names.map(name => [name, name === 'source' ? source : VALUES[name]]));
}
const ANDROID = 'app/src/main/java/com/hank/clawlive/FeedbackActivity.kt', IOS = 'ios-app/services/api.ts';
const withDevice = body => ({ ...body, deviceId: DEVICE, deviceSecret: SECRET }); // api.ts puts these into every request; Kotlin has them first
const CLIENTS = [
    ['Android', () => withDevice(sentBy(ANDROID, '"deviceSecret" to deviceManager.deviceSecret,', 'android')), 'android', '1.2.3'],
    ['web, feedback page', () => sentBy('backend/public/portal/feedback.html', "apiCall('POST', '/api/feedback', {", 'web'), 'web', '1.2.3'],
    ['web, settings page', () => sentBy('backend/public/portal/settings.html', "apiCall('POST', '/api/feedback', {", 'web'), 'web', '1.2.3'],
    ['iPhone, next version', () => withDevice(sentBy(IOS, "apiClient.post('/api/feedback', {", 'ios')), 'ios', '1.2.3'],
    ['iPhone, installed today', () => withDevice({ type: 'question', content: '聊天打不開' }), 'ios', ''],
    ['iPhone, installed today, not signed in', () => ({ type: 'question', content: '聊天打不開' }), 'ios', ''],
];

let app, reports, pictures;
const post = url => request(app).post(url).set('Host', 'localhost');
const upload = (id, field, fields = {}, picture = PICTURE) => {
    const sending = post(`/api/feedback/${id}/photos`);
    for (const [name, value] of Object.entries(fields)) sending.field(name, value);
    return sending.attach(field, picture, { filename: 'screenshot.jpg', contentType: 'image/jpeg' });
};
beforeAll(async () => {
    // auth.js is replaced by mock-setup; this is what it does with a valid sign-in cookie.
    require('../../auth')().softAuthMiddleware = (req, res, next) => { if (/signed-in/.test(req.get('cookie'))) req.user = { userId: 'user', deviceId: DEVICE }; next(); };
    app = require('../../index');
    await post('/api/device/register').send({ deviceId: DEVICE, deviceSecret: SECRET, entityId: 0 });
}, 60_000);
afterAll(() => new Promise(resolve => require('../../index').httpServer.close(resolve)));
beforeEach(() => {
    reports = []; pictures = [];
    feedback.getMark.mockReturnValue(null);
    feedback.captureLogSnapshot.mockResolvedValue({ telemetry: [], serverLogs: [], windowMs: 1 });
    feedback.saveFeedback.mockImplementation(async (_, r) => {
        const row = { id: 41 + reports.length, device_id: r.deviceId, message: r.message, category: r.category, app_version: r.appVersion, source: r.source, created_at: String(Date.now()) };
        reports.push(row);
        return row;
    });
    feedback.getFeedbackById.mockImplementation(async (_, id) => reports.find(r => r.id === id) || null);
    feedback.MAX_PHOTOS_PER_FEEDBACK = 5;
    feedback.getFeedbackPhotos.mockImplementation(async (_, id) => pictures.filter(p => p[0] === id).map((p, i) => ({ id: i + 1, file_name: 'x', hash: crypto.createHash('md5').update(p[1]).digest('hex') })));
    feedback.stripFeedbackPhotoMetadata = jest.fn(async (buffer, contentType) => (String(buffer) === 'broken' ? { error: 'Could not process photo safely' } : { buffer, contentType }));
    feedback.saveFeedbackPhoto.mockImplementation(async (_, id, data) => { pictures.push([id, String(data)]); return { id: pictures.length, file_name: 'x' }; });
});

test.each(CLIENTS)('%s: the text, category, version and sender all arrive', async (name, body, source, version) => {
    const sent = body();
    expect(Object.values(sent)).not.toContain(undefined);
    const res = await post('/api/feedback').send(sent);
    expect([res.status, res.body.success]).toEqual([200, true]);
    expect(reports).toEqual([expect.objectContaining({ message: '聊天打不開', category: 'question', source, app_version: version })]);
});

describe('pictures', () => {
    test('Android, web and the next iPhone version: "photos" with the device', async () => {
        for (const file of ['backend/public/portal/shared/feedback-photos.js', IOS]) expect(read(file)).toMatch(/form(?:Data)?\.append\('photos', /);
        for (const page of ['feedback', 'settings']) expect(read(`backend/public/portal/${page}.html`)).toMatch(/<script src="shared\/feedback-photos\.js">[\s\S]*FeedbackPhotos\.send\(/);
        expect(read(ANDROID)).toMatch(/createFormData\(\s*"photos"/);
        await post('/api/feedback').send(CLIENTS[0][1]());
        expect((await upload(41, 'photos', { deviceId: DEVICE, deviceSecret: SECRET })).body).toMatchObject({ success: true, count: 1 });
        expect(pictures).toEqual([[41, 'picture']]);
    });
    test('the installed iPhone app: "photo", one at a time, nothing about the device', async () => {
        const { feedbackId } = (await post('/api/feedback').send(CLIENTS[4][1]())).body;
        for (const name of ['one', 'two']) expect((await upload(feedbackId, 'photo', {}, Buffer.from(name))).body).toMatchObject({ success: true, count: 1 });
        expect(pictures).toEqual([[41, 'one'], [41, 'two']]);
    });
    test('without the device and without the reference from our answer nothing is added', async () => {
        const { feedbackId } = (await post('/api/feedback').send(CLIENTS[4][1]())).body;
        await post('/api/feedback').send(CLIENTS[4][1]());
        for (const id of ['41', '42', feedbackId.replace('41.', '42.'), feedbackId.slice(0, -1), feedbackId + '0', '41.' + '0'.repeat(32)]) expect((await upload(id, 'photo')).status).toBe(400);
        expect((await upload(41, 'photos', { deviceId: DEVICE, deviceSecret: 'wrong' })).status).toBe(401);
        reports[0].device_id = 'another';
        expect((await upload(41, 'photos', { deviceId: DEVICE, deviceSecret: SECRET })).status).toBe(403);
        expect(pictures).toEqual([]);
    });
    test('the reference is good for an hour', () => {
        const report = { id: 7, created_at: '1000' }, reference = photoReference(7, 'key');
        expect(mayAddPhotos(reference, report, 'key', 1000 + PHOTO_WINDOW_MS - 1)).toBe(true);
        expect(mayAddPhotos(reference, report, 'key', 1000 + PHOTO_WINDOW_MS)).toBe(false);
        expect(mayAddPhotos(reference, report, 'other key', 1000)).toBe(false);
        expect(mayAddPhotos(reference, null, 'key', 1000)).toBe(false);
    });
    test('pictures that could not be stored are not reported as received', async () => {
        await post('/api/feedback').send(withDevice({ message: 'x' }));
        const own = { deviceId: DEVICE, deviceSecret: SECRET };
        feedback.saveFeedbackPhoto.mockResolvedValue(null);
        const none = await upload(41, 'photos', own);
        expect([none.status, none.body.success]).toEqual([503, false]);
        feedback.saveFeedbackPhoto.mockResolvedValueOnce({ id: 1, file_name: 'x' });
        const one = await upload(41, 'photos', own).attach('photos', PICTURE, { filename: 'second.jpg', contentType: 'image/jpeg' });
        expect([one.status, one.body.success, one.body.count]).toEqual([200, true, 1]);
    });
    test('one that will not do: none is stored, so sending the others again stores each once', async () => {
        await post('/api/feedback').send(withDevice({ message: 'x' }));
        const own = { deviceId: DEVICE, deviceSecret: SECRET };
        const two = () => upload(41, 'photos', own).attach('photos', PICTURE, { filename: 'second.jpg', contentType: 'image/jpeg' });
        const refused = await two().attach('photos', Buffer.from('broken'), { filename: 'third.jpg', contentType: 'image/jpeg' });
        expect([refused.status, refused.body.code, pictures.length]).toEqual([400, 'photo_refused', 0]);
        const large = await two().attach('photos', Buffer.alloc(5 * 1024 * 1024 + 1), { filename: 'large.jpg', contentType: 'image/jpeg' });
        expect([large.status, large.body.code, pictures.length]).toEqual([413, 'photo_refused', 0]);
        expect((await two()).body.count).toBe(2);
        expect(pictures).toHaveLength(2);
        // Not this one's fault: there are just too many.
        const more = ['3', '4', '5', '6'].reduce((sending, name) => sending.attach('photos', Buffer.from(name), { filename: `${name}.jpg`, contentType: 'image/jpeg' }), post('/api/feedback/41/photos').field('deviceId', DEVICE).field('deviceSecret', SECRET));
        const many = await more;
        expect([many.status, many.body.code, pictures.length]).toEqual([400, undefined, 2]);
    });
    test('our answer was lost and the same ones are sent again: received, and not stored twice', async () => {
        await post('/api/feedback').send(withDevice({ message: 'x' }));
        const send = names => names.reduce((sending, name) => sending.attach('photos', Buffer.from(name), { filename: `${name}.jpg`, contentType: 'image/jpeg' }), post('/api/feedback/41/photos').field('deviceId', DEVICE).field('deviceSecret', SECRET));
        expect((await send(['1', '2', '3'])).body.count).toBe(3);
        expect((await send(['1', '2', '3'])).body).toMatchObject({ success: true, count: 3 });
        expect((await send(['2', '3', '4', '5'])).body.count).toBe(4);
        expect(pictures.map(p => p[1])).toEqual(['1', '2', '3', '4', '5']);
    });
    test('a file that is not a picture is refused in the form the clients read', async () => {
        const res = await post('/api/feedback/41/photos').attach('photos', PICTURE, { filename: 'a.pdf', contentType: 'application/pdf' });
        expect([res.status, res.body.success, res.body.code]).toEqual([400, false, 'photo_refused']);
    });
});

describe('whose device it is', () => {
    const UNCONFIRMED = /^unconfirmed-[0-9a-f]{32}$/;
    const report = { message: '聊天打不開', category: 'bug', appVersion: '1.0.0', source: 'android' };
    beforeEach(() => { for (const f of ['getMark', 'clearMark', 'captureLogSnapshot', 'captureDeviceState']) feedback[f].mockClear(); });
    test('its own secret, or being signed in: the report has the device and its log', async () => {
        feedback.getMark.mockReturnValue(123);
        await post('/api/feedback').send(withDevice(report));
        await post('/api/feedback').set('Cookie', 'eclaw_session=signed-in').send({ ...report, deviceId: 'web-portal', deviceSecret: '' });
        expect(reports.map(r => r.device_id)).toEqual([DEVICE, DEVICE]);
        expect(feedback.captureLogSnapshot.mock.calls.map(c => c.slice(1, 3))).toEqual([[DEVICE, 123], [DEVICE, 123]]);
        expect(feedback.captureDeviceState).toHaveBeenCalledTimes(2);
        expect(feedback.clearMark.mock.calls).toEqual([[DEVICE], [DEVICE]]);
    });
    test.each([
        ['signed out', {}],
        ['an app that sends no secret', { deviceId: DEVICE }],
        ['a wrong secret', { deviceId: DEVICE, deviceSecret: 'wrong' }],
        ['a device we do not know', { deviceId: 'nobody', deviceSecret: SECRET }],
        ['values that are not text', { deviceId: [DEVICE], deviceSecret: { $ne: '' } }],
    ])('%s: the report is taken, marked unconfirmed, and nothing of the named device is used', async (_, who) => {
        for (let i = 0; i < 2; i++) {
            const res = await post('/api/feedback').send({ ...report, ...who });
            expect([res.status, res.body.success]).toEqual([200, true]);
        }
        for (const r of reports) expect([r.message, r.device_id]).toEqual(['聊天打不開', expect.stringMatching(UNCONFIRMED)]);
        expect(reports[0].device_id).not.toBe(reports[1].device_id);
        for (const f of ['getMark', 'clearMark', 'captureLogSnapshot', 'captureDeviceState']) expect(feedback[f]).not.toHaveBeenCalled();
    });
});

test('a report that could not be stored is not answered with "received"', async () => {
    feedback.saveFeedback.mockResolvedValue(null);
    const res = await post('/api/feedback').send(CLIENTS[0][1]());
    expect([res.status, res.body.success]).toEqual([503, false]);
});
test('nothing to read is still refused', async () => {
    for (const body of [{}, { message: ' ' }, { content: '' }, { message: 5 }, { message: '', content: 'x' }]) expect((await post('/api/feedback').send(body)).status).toBe(400);
});
