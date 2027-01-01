/** The image passed on to WeChat is held in memory: one over 12 MB is refused with the reason, others arrive unchanged. */
process.env.WECHAT_APP_ID = 'app'; process.env.WECHAT_APP_SECRET = 'fixture'; process.env.PUBLISHER_API_KEY = 'fixture-key';
jest.mock('pg', () => ({ Pool: jest.fn(() => ({ query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }) })) }));
const express = require('express'), request = require('supertest'), crypto = require('crypto'), http = require('http');
const app = express().use(express.json()).use('/p', require('../../article-publisher').router);
const MB = 1024 * 1024, realFetch = global.fetch; let sent;
beforeEach(() => { sent = []; global.fetch = jest.fn(async (url, options = {}) => { sent.push({ url: String(url), options }); return { ok: true, json: async () => String(url).includes('add_material') ? { media_id: 'm', url: 'u' } : { access_token: 't', expires_in: 7200 } }; }); });
afterAll(() => { global.fetch = realFetch; });
const passedOn = () => sent.filter(s => s.url.includes('add_material'));
const send = image => request(app).post('/p/wechat/upload-image').set('X-Publisher-Key', 'fixture-key').attach('media', image, 'a.jpg');

test('an image over the limit is refused with the reason and not passed on', async () => {
    const res = await send(Buffer.alloc(12 * MB + 1));
    expect(res.status).toBe(413); expect(res.body.code).toBe('LIMIT_FILE_SIZE'); expect(res.body.error).toMatch(/12 MB/);
    expect(passedOn()).toHaveLength(0);
});
test('the same when the sender does not say how large it is', async () => {
    const server = app.listen(0, '127.0.0.1'); await new Promise(done => server.once('listening', done));
    const status = await new Promise((resolve, reject) => {
        const out = http.request({ host: '127.0.0.1', port: server.address().port, method: 'POST', path: '/p/wechat/upload-image', headers: { 'X-Publisher-Key': 'fixture-key', 'Content-Type': 'multipart/form-data; boundary=x' } }, res => { res.resume(); resolve(res.statusCode); });
        out.on('error', reject);
        for (let part = 0; part < 13; part++) out.write(Buffer.alloc(MB)); // chunked: no Content-Length
        out.end();
    });
    server.closeAllConnections(); await new Promise(done => server.close(done));
    expect(status).toBe(413); expect(passedOn()).toHaveLength(0);
});
test('a 10 MB image arrives unchanged, with its form', async () => {
    const image = crypto.randomBytes(10 * MB), res = await send(image);
    expect(res.status).toBe(200); expect(res.body.media_id).toBe('m');
    const [{ options }] = passedOn(); expect(options.body.includes(image)).toBe(true);
    const boundary = /boundary=(.+)$/.exec(options.headers['Content-Type'])[1]; expect(options.body.subarray(0, boundary.length + 2).toString()).toBe('--' + boundary);
});
test('something else than a form is refused as before', async () => expect((await request(app).post('/p/wechat/upload-image').set('X-Publisher-Key', 'fixture-key').send({ a: 1 })).status).toBe(400));
