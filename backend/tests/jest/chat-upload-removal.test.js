'use strict';
// Removing a message with a file asks for the file to be removed too.
require('./helpers/mock-setup');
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

let removed = [];
const query = async (sql, values = []) => {
    if (/DELETE FROM chat_uploads/.test(sql)) removed.push([/NOT EXISTS/.test(sql), ...values]);
    if (/SELECT id, media_url FROM chat_messages/.test(sql)) return { rows: [{ id: values[0], media_url: LINK }] };
    if (/DELETE FROM chat_messages .* RETURNING /.test(sql)) return { rows: [{ file: LINK }, { file: LINK }, { file: 'https://example.com/api/chat/file/' + FILE_ID }, { file: null }], rowCount: 4 };
    return { rows: [], rowCount: 0 };
};
beforeAll(async () => {
    index = require('../../index'); app = index.httpServer;
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
    for (const { value } of require('pg').Pool.mock.results) value.query.mockImplementation(query);
});
afterAll(async () => { await new Promise(resolve => index.httpServer.close(resolve)); jest.resetModules(); });

beforeEach(() => { removed = []; });
test('from the list of files', async () => {
    const me = await device('gone-a');
    expect((await request(app).delete('/api/device/files/m1').set('Host', 'localhost').query(me)).status).toBe(200);
    expect(removed).toEqual([[true, FILE_ID, LINK, me.deviceId]]);
});
test('with the history of an entity', async () => {
    const me = await device('gone-b');
    const reset = () => post('/api/client/speak', { deviceId: me.deviceId, deviceSecret: me.deviceSecret, entityId: 0, text: '/reset', source: 'web_chat' });
    await reset(); await reset();
    expect(removed).toEqual([[true, FILE_ID, LINK, me.deviceId]]);
});
