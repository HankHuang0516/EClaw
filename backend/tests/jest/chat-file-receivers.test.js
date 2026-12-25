'use strict';
// A file in a message can be opened by the device that sent it and by the one it was sent to, and by nobody else.
require('./helpers/mock-setup');
const crossDeviceSettings = require('../../entity-cross-device-settings');
crossDeviceSettings.getSettings = jest.fn(async () => ({ pre_inject: '', forbidden_words: [], rate_limit_seconds: 0, blacklist: [], whitelist_enabled: false, whitelist: [],
    reject_message: '', allowed_media: ['text', 'photo', 'voice', 'video', 'file'], friends_only: false }));
require('../../db').isFriend = jest.fn().mockResolvedValue(false);
const request = require('supertest');

const FILE_ID = '0b5c1f0e-1111-4222-8333-0123456789ab', LINK = 'https://eclawbot.com/api/chat/file/' + FILE_ID;
let index, app;
const post = (url, body) => request(app).post(url).set('Host', 'localhost').send(body);
async function device(id) {
    const deviceSecret = 'secret-' + id;
    const code = (await post('/api/device/register', { deviceId: id, deviceSecret, entityId: 0 })).body.bindingCode;
    const { botSecret } = (await post('/api/bind', { code })).body;
    return { deviceId: id, deviceSecret, botSecret };
}

// The one table this needs, kept in memory. What the SQL itself does is not checked here.
let file;
const query = async (sql, values = []) => {
    if (/UPDATE chat_uploads/.test(sql) && values[0] === FILE_ID && [file.device_id, ...file.shared_with].includes(values[1])) file.shared_with.push(values[2]);
    if (/FROM chat_uploads WHERE id/.test(sql)) return { rows: [file] };
    return { rows: [], rowCount: 0 };
};
const put = (owner, content_type) => { file = { device_id: owner, original_name: 'a', content_type, file_data: Buffer.from('x'), file_size: 1, shared_with: [] }; };
const open = who => request(app).get('/api/chat/file/' + FILE_ID).set('Host', 'localhost').query(who);
beforeAll(async () => {
    index = require('../../index'); app = index.httpServer;
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
    for (const { value } of require('pg').Pool.mock.results) value.query.mockImplementation(query);
});
afterAll(async () => { await new Promise(resolve => index.httpServer.close(resolve)); jest.resetModules(); });

test('a video sent to a contact opens for the contact and its agent, for nobody else', async () => {
    const [me, friend, stranger] = [await device('file-a'), await device('file-b'), await device('file-c')];
    put('file-a', 'video/mp4');
    expect((await open(friend)).status).toBe(403);
    const sent = await post('/api/client/cross-speak', { deviceId: me.deviceId, deviceSecret: me.deviceSecret, fromEntityId: -1,
        targetCode: index.devices['file-b'].entities[0].publicCode, text: '[Video]', source: 'web_chat', mediaType: 'video', mediaUrl: LINK });
    expect(sent.status).toBe(200);
    for (const who of [me, friend, { botSecret: friend.botSecret }]) expect((await open(who)).status).toBe(200);
    for (const who of [stranger, { botSecret: stranger.botSecret }, {}]) expect((await open(who)).status).toBe(403);
});
test('someone who cannot open a file cannot pass it on', async () => {
    await device('file-d'); const [thief, other] = [await device('file-e'), await device('file-f')];
    put('file-d', 'video/mp4');
    await post('/api/client/cross-speak', { deviceId: thief.deviceId, deviceSecret: thief.deviceSecret, fromEntityId: -1,
        targetCode: index.devices['file-f'].entities[0].publicCode, text: '[Video]', source: 'web_chat', mediaType: 'video', mediaUrl: LINK });
    for (const who of [thief, other]) expect((await open(who)).status).toBe(403);
});
test('a file from someone else cannot run as a page of the site', async () => {
    const me = await device('voice-h1');
    const headers = async type => { put(me.deviceId, type); return (await open(me)).headers; };
    for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml']) expect((await headers(type))['content-security-policy']).toMatch(/^sandbox/);
    for (const type of ['audio/webm', 'video/mp4', 'image/png', 'application/pdf']) expect((await headers(type))['content-security-policy'] || '').not.toMatch(/sandbox/);
    expect((await headers('text/html'))['x-content-type-options']).toBe('nosniff');
});
