'use strict';
// A voice message to a contact, from the page's own code to the real routes: it reaches the contact, and nobody else.
require('./helpers/mock-setup');
const crossDeviceSettings = require('../../entity-cross-device-settings');
const RULES = { pre_inject: '', forbidden_words: [], rate_limit_seconds: 0, blacklist: [], whitelist_enabled: false, whitelist: [], reject_message: '',
    allowed_media: ['text', 'photo', 'voice', 'video', 'file'], friends_only: false };
crossDeviceSettings.getSettings = jest.fn(async () => RULES);
const db = require('../../db');
db.isFriend = jest.fn().mockResolvedValue(false);
const fs = require('fs'), path = require('path'), vm = require('vm');
const request = require('supertest');

const page = fs.readFileSync(path.join(__dirname, '../../public/portal/chat.html'), 'utf8');
const cut = name => {
    const at = page.search(new RegExp('        (async )?function ' + name + '\\('));
    return at < 0 ? '' : page.slice(at, page.indexOf('\n        }', at) + 10);
};
let app, index;
const post = (url, body) => request(app).post(url).set('Host', 'localhost').send(body);
async function device(id, slots = [0]) {
    const deviceSecret = 'secret-' + id;
    for (const entityId of slots) {
        const code = (await post('/api/device/register', { deviceId: id, deviceSecret, entityId })).body.bindingCode;
        await post('/api/bind', { code });
    }
    return { deviceId: id, deviceSecret };
}
const queue = (id, entityId = 0) => index.devices[id].entities[entityId].messageQueue.map(m => [m.mediaType, m.mediaUrl]);
const FILE_ID = '0b5c1f0e-1111-4222-8333-0123456789ab', LINK = 'https://eclawbot.com/api/chat/file/' + FILE_ID;
const VOICE = ['voice', LINK];

// The one table this needs, kept in memory. What the SQL itself does is not checked here.
let file = null, saved = [];
const query = async (sql, values = []) => {
    if (/INSERT INTO chat_messages/.test(sql)) saved.push(values[/\(([^)]+)\)/.exec(sql)[1].split(/,\s*/).indexOf('media_url')]);
    if (/INSERT INTO chat_uploads/.test(sql)) {
        file = { device_id: values[0], original_name: values[1], content_type: values[2], file_data: values[3], file_size: values[4], shared_with: [] };
        return { rows: [{ id: FILE_ID }] };
    }
    if (/UPDATE chat_uploads/.test(sql)) file.shared_with.push(values[2]);
    if (/SELECT id FROM chat_uploads/.test(sql)) return { rows: file && [file.device_id, ...file.shared_with].includes(values[1]) ? [{ id: FILE_ID }] : [] };
    if (/FROM chat_uploads WHERE id/.test(sql)) return { rows: file && [values[0], values[2]].includes(FILE_ID) ? [file] : [] };
    if (/media_url IS NOT NULL/.test(sql)) return { rows: [{ id: 'm1', entity_id: 0, media_type: 'voice', media_url: LINK, created_at: new Date() }] };
    return { rows: [], rowCount: 0 };
};
const PHONE_BYTES_PER_S = 128000 / 8;

/** Runs the page's uploadVoice with these targets; the calls go to the real server. */
async function record(currentUser, targets, contacts = [], seconds = 3, size = seconds * PHONE_BYTES_PER_S) {
    const toasts = [];
    const context = vm.createContext({
        currentUser, contacts, API_BASE: '', MAX_VOICE_BYTES: Function('return ' + /MAX_VOICE_BYTES = ([\d* ]+);/.exec(page)[1])(),
        FormData: class { constructor() { this.parts = []; } append(...part) { this.parts.push(part); } },
        boundEntities: Object.entries(index.devices[currentUser.deviceId].entities).filter(([, e]) => e.isBound).map(([id]) => ({ entityId: Number(id) })),
        getSelectedTargets: () => targets, showToast: (text, type) => toasts.push([type, text]), i18n: { t: key => key }, loadMessages: async () => {},
        document: { getElementById: () => ({}) }, 
        fetch: async (url, { body }) => {
            const upload = request(app).post(url).set('Host', 'localhost');
            for (const [name, value, filename] of body.parts) {
                if (filename) upload.attach(name, Buffer.alloc(value.size, 1), { filename, contentType: value.type }); else upload.field(name, value);
            }
            const res = await upload;
            return { status: res.status, json: async () => res.body };
        },
        apiCall: async (method, url, body) => {
            const res = await post(url, body);
            if (res.status >= 400) throw Object.assign(new Error(res.body.message || 'HTTP ' + res.status), { status: res.status, data: res.body });
            return res.body;
        },
    });
    vm.runInContext(cut('contactSenderId') + '\n' + cut('uploadVoice') + '\nthis.run = uploadVoice;', context);
    await context.run({ type: 'audio/webm;codecs=opus', size }, seconds);
    return toasts;
}

beforeAll(async () => {
    index = require('../../index'); app = index.httpServer;
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
    for (const { value } of require('pg').Pool.mock.results) value.query.mockImplementation(query);
});
beforeEach(() => { file = null; });
afterAll(async () => { await new Promise(resolve => index.httpServer.close(resolve)); jest.resetModules(); });
afterEach(() => { crossDeviceSettings.getSettings.mockImplementation(async () => RULES); });

test('to a contact only: the contact has it, none of the own entities', async () => {
    const me = await device('voice-a', [0, 1]);
    await device('voice-b');
    const code = index.devices['voice-b'].entities[0].publicCode;
    expect(await record(me, { local: [], contacts: [code] })).toEqual([]);
    expect([queue('voice-b'), queue('voice-a', 0), queue('voice-a', 1)]).toEqual([[VOICE], [], []]);
});
test('to an own entity and a contact: each has it once', async () => {
    const me = await device('voice-c', [0, 1]);
    await device('voice-d');
    const code = index.devices['voice-d'].entities[0].publicCode;
    expect(await record(me, { local: [1], contacts: [code] })).toEqual([]);
    expect([queue('voice-d'), queue('voice-c', 0), queue('voice-c', 1)]).toEqual([[VOICE], [], [VOICE]]);
});
test('a contact that cannot be reached is named on the screen, and the others still get it', async () => {
    const me = await device('voice-e');
    await device('voice-f'); await device('voice-g');
    const [closed, open] = ['voice-f', 'voice-g'].map(id => index.devices[id].entities[0].publicCode);
    crossDeviceSettings.getSettings.mockImplementation(async id => (id === 'voice-f' ? { ...RULES, allowed_media: ['text'] } : RULES));
    const toasts = await record(me, { local: [], contacts: ['nobody', closed, open] }, [{ publicCode: 'nobody', name: 'Amy' }, { publicCode: closed, name: 'Ben' }]);
    expect(toasts).toEqual([['error', 'chat_send_failed: Amy / Ben']]);
    expect([queue('voice-e'), queue('voice-f'), queue('voice-g')]).toEqual([[], [], [VOICE]]);
});
test('one receiver that fails is named with the reason; an own entity that fails does not stop the contact', async () => {
    const me = await device('voice-m');
    await device('voice-n');
    const code = index.devices['voice-n'].entities[0].publicCode;
    expect(await record(me, { local: [], contacts: ['nobody'] }, [{ publicCode: 'nobody', name: 'Amy' }])).toEqual([['error', 'chat_send_failed: Amy - chat_contacts_offline_send']]);
    const [[type, text]] = await record(me, { local: [5], contacts: [code] });
    expect([type, text]).toEqual(['error', expect.stringMatching(/^chat_send_failed: #5 - /)]);
    expect(queue('voice-n')).toEqual([VOICE]);
});
test.each([10, 30, 60, 180])('%i seconds from the phone app arrive, and only a link is kept in the message', async seconds => {
    const me = await device('voice-l' + seconds), friend = await device('voice-r' + seconds);
    const code = index.devices[friend.deviceId].entities[0].publicCode;
    expect(await record(me, { local: [0], contacts: [code] }, [], seconds)).toEqual([]);
    expect([queue(me.deviceId), queue(friend.deviceId)]).toEqual([[VOICE], [VOICE]]);
    const open = who => request(app).get('/api/chat/file/' + FILE_ID).set('Host', 'localhost').query(who);
    const stranger = await device('voice-s' + seconds);
    for (const who of [me, friend]) expect((await open(who)).headers['content-length']).toBe(String(seconds * PHONE_BYTES_PER_S));
    expect([(await open(stranger)).status, (await open({})).status]).toEqual([403, 403]);
});
test('a recording that is too large is not sent, and the page says so before sending', async () => {
    const me = await device('voice-x');
    const limit = require('../../chat-uploads').VOICE_MAX_BYTES;
    expect(await record(me, { local: [0], contacts: [] }, [], 180, limit)).toEqual([]);
    file = null;
    expect(await record(me, { local: [0], contacts: [] }, [], 180, limit + 1)).toEqual([['error', 'chat_voice_too_long']]);
    expect(file).toBe(null);
    const upload = body => Object.entries(body).reduce((r, [k, v]) => r.field(k, v), request(app).post('/api/chat/upload-media').set('Host', 'localhost'));
    const big = Buffer.alloc(limit + 1);
    expect((await upload({ ...me, mediaType: 'voice' }).attach('file', big, { filename: 'v.webm', contentType: 'audio/webm' })).status).toBe(413);
    for (const [who, status] of [[{ ...me, deviceSecret: 'wrong' }, 401], [{}, 400]]) {
        expect((await upload({ ...who, mediaType: 'voice' }).attach('file', Buffer.from('a'), { filename: 'v.webm', contentType: 'audio/webm' })).status).toBe(status);
    }
    // The answer comes before the whole file is read, so the sender may see the connection close instead.
    expect([413, 'EPIPE', 'ECONNRESET']).toContain(await upload({ mediaType: 'voice' }).attach('file', Buffer.alloc(limit + 70000), { filename: 'v.webm', contentType: 'audio/webm' }).then(r => r.status, e => e.code));
    expect(file).toBe(null);
    const late = upload({ mediaType: 'voice' }).attach('file', Buffer.from('a'), { filename: 'v.webm', contentType: 'audio/webm' });
    expect((await late.field('deviceId', me.deviceId).field('deviceSecret', me.deviceSecret)).status).toBe(200);
});
test('a signed link opens the file for a day; the list of files has one for the player of the phone app', async () => {
    const me = await device('voice-t');
    await record(me, { local: [0], contacts: [] });
    const list = async who => (await request(app).get('/api/device/files').set('Host', 'localhost').query(who)).body.files[0].url;
    const url = await list(me);
    // Having the address of a file in a message of one's own is not enough to get such a link.
    expect(await list(await device('voice-t2'))).toBe(LINK);
    const open = link => request(app).get(link.replace('https://eclawbot.com', '')).set('Host', 'localhost');
    expect((await open(url)).status).toBe(200);
    expect((await open(url.replace(/.$/, c => (c === '0' ? '1' : '0')))).status).toBe(403);
    expect((await open(url.replace(/until=\d/, 'until=9'))).status).toBe(403);
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 25 * 3600 * 1000);
    try {
        const late = await open(url);
        expect([late.status, late.body.error, late.body.message]).toEqual([403, 'link_expired', expect.stringContaining('?botSecret=')]);
    } finally { clock.mockRestore(); }
});
test('a signed link that is sent on is kept without its signature', async () => {
    const me = await device('voice-k'), friend = await device('voice-k2');
    await record(me, { local: [0], contacts: [] });
    const url = (await request(app).get('/api/device/files').set('Host', 'localhost').query(me)).body.files[0].url;
    expect(url).toMatch(/\?until=\d+&sig=/);
    saved = [];
    const voice = { text: '[Voice 3s]', source: 'web_chat', mediaType: 'voice', mediaUrl: url };
    expect((await post('/api/client/cross-speak', { ...me, fromEntityId: 0, targetCode: index.devices[friend.deviceId].entities[0].publicCode, ...voice })).status).toBe(200);
    expect((await post('/api/client/speak', { ...me, entityId: 0, ...voice })).status).toBe(200);
    expect(saved.length).toBeGreaterThanOrEqual(3); // the sender's and the contact's copy, and the one to the own entity
    expect(new Set(saved)).toEqual(new Set([LINK]));
});
test('an older page that is still open gets an error instead of a wrong receiver', async () => {
    const me = await device('voice-h');
    for (const more of [{}, { entityId: null }]) {
        const res = await post('/api/client/speak', { ...me, ...more, speakTo: 'abc123', text: '[Voice 3s]', source: 'web_chat', mediaType: 'voice', mediaUrl: VOICE[1] });
        expect([res.status, res.body.success]).toEqual([400, false]);
    }
    expect(queue('voice-h')).toEqual([]);
});
test('photo, video and file to a contact take the same route as text', () => {
    const send = page.slice(page.indexOf('// ── Cross-device contacts ──'), page.indexOf('// Save selected targets'));
    expect(send).toContain('mediaType: f.type, mediaUrl: f.mediaUrl');
    expect(send).not.toContain('/api/client/speak');
    expect(page).not.toMatch(/speakTo: contactCode/);
});
