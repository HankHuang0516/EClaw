'use strict';
// The pictures of a feedback report open from the addresses we give to the person who sent it, and only from those.
require('./helpers/mock-setup');
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { Pool } = require('pg');
const feedback = require('../../device-feedback');

const OWNER = { deviceId: 'picture-owner', deviceSecret: 'synthetic-owner' };
const OTHER = { deviceId: 'picture-other', deviceSecret: 'synthetic-other' };
const PICTURES = { 7: 'first picture', 8: 'second picture' };
let app;
let server;
let pools;
const get = (url, query = {}) => request(server).get(url).set('Host', 'localhost').query(query);

beforeAll(async () => {
    app = require('../../index');
    pools = Pool.mock.results.map(result => result.value);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    for (const device of [OWNER, OTHER]) await request(server).post('/api/device/register').set('Host', 'localhost').send({ ...device, entityId: 0 });
    feedback.getFeedbackById.mockImplementation(async (_, id) => (id === 41 ? { id, device_id: OWNER.deviceId, message: 'example', category: 'bug', severity: 'medium', created_at: '1766000000000' } : null));
    feedback.getFeedbackPhotos.mockImplementation(async () => Object.keys(PICTURES).map(id => ({ id: Number(id), feedback_id: 41, content_type: 'image/png', file_name: 'x.png', size: '10' })));
    feedback.getFeedbackPhoto.mockImplementation(async (_, id) => (PICTURES[id] ? { id, photo_data: Buffer.from(PICTURES[id]), content_type: 'image/png' } : null));
    feedback.generateAiPrompt.mockImplementation(jest.requireActual('../../device-feedback').generateAiPrompt);
}, 60_000);
afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => app.httpServer.close(resolve));
});
beforeEach(() => feedback.getFeedbackPhoto.mockClear());

const listed = async () => (await get('/api/feedback/41/photos', OWNER)).body.photos.map(p => p.url);

test('the sender\'s list gives addresses that open the pictures, as the feedback page uses them', async () => {
    const urls = await listed();
    expect(urls).toHaveLength(2);
    for (const [i, url] of urls.entries()) {
        const res = await get(url);
        expect([res.status, res.headers['content-type'], String(res.body)]).toEqual([200, 'image/png', Object.values(PICTURES)[i]]);
        expect(res.headers['cache-control']).toBe('private, max-age=3600');
    }
    const page = fs.readFileSync(path.join(__dirname, '../../public/portal/feedback.html'), 'utf8');
    expect(page.match(/API_BASE \+ photo\.url/g)).toHaveLength(2);
    expect(page).not.toContain('/api/feedback/photo/');
});

test('so do the addresses in the prompt', async () => {
    const { body } = await get('/api/feedback/41/ai-prompt', OWNER);
    const urls = [...body.prompt.matchAll(/\]\(https?:\/\/[^/]+(\/api\/feedback\/photo\/[^)]+)\)/g)].map(m => m[1]);
    expect(urls).toEqual(await listed());
    expect((await get(urls[0])).status).toBe(200);
});

test('nobody else gets the list or the prompt', async () => {
    for (const what of ['photos', 'ai-prompt']) {
        expect((await get(`/api/feedback/41/${what}`, OTHER)).status).toBe(403);
        expect((await get(`/api/feedback/41/${what}`)).status).toBe(400);
    }
});

test('any other address answers the same, whether the picture is there or not', async () => {
    const [first, second] = await listed();
    const sig = first.split('sig=')[1];
    const wrong = ['/api/feedback/photo/7', '/api/feedback/photo/999', '/api/feedback/photo/7?sig=', `/api/feedback/photo/8?sig=${sig}`,
        `/api/feedback/photo/7?sig=${second.split('sig=')[1]}`, `/api/feedback/photo/7?sig=${sig.slice(0, -1)}`, `/api/feedback/photo/7?sig[]=${sig}`,
        `/api/feedback/photo/7?sig=${sig.toUpperCase()}x`, `/api/feedback/photo/7x?sig=${sig}`, `/api/feedback/photo/abc?sig=${sig}`];
    for (const url of wrong) {
        const res = await get(url);
        expect([url, res.status, res.body]).toEqual([url, 404, { success: false, message: 'Photo not found' }]);
    }
    expect(feedback.getFeedbackPhoto).not.toHaveBeenCalled();
});

test('refused requests are counted without a line for each', async () => {
    const recorded = () => pools.flatMap(pool => pool.query.mock.calls)
        .filter(([sql, params]) => /INSERT INTO server_logs/.test(sql) && params.includes('feedback_picture_refused'))
        .map(([, params]) => JSON.parse(params.find(v => /^\{/.test(v))));
    const before = recorded().length;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * 3600000);
    try {
        for (let i = 0; i < 12; i++) expect((await get('/api/feedback/photo/7')).status).toBe(404);
        expect(recorded().slice(before)).toEqual([{ inThisHour: 1 }, { inThisHour: 10 }]);
    } finally { clock.mockRestore(); }
});
