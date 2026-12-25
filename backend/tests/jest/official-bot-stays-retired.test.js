/**
 * A free bot with a retirement_reason must stay out of service (board #975, 2026-12-25).
 *
 * #5590 retired Cloud_Zeabur_MiniMax2.5, but on production it was still in the free bot list and
 * could still be bound: when its last user left, every "release" path set status = 'available',
 * and the next bind set 'assigned'. Only retirement_reason was still there.
 */

require('./helpers/mock-setup');
// What is sent to a bot's server goes to the fetch that is replaced below.
jest.mock('../../lib/public-fetch', () => ({ ...jest.requireActual('../../lib/public-fetch'), publicSend: (url, options) => global.fetch(url, options) }));

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const db = require('../../db');
const gatekeeper = require('../../gatekeeper');

const DEVICE = { deviceId: 'retired-bot-device', deviceSecret: 'retired-bot-secret' };
const BOT_ID = 'free-retired';
const REASON = 'Zeabur shutdown: host server closes by 2026-12-31';

let app;
let T;
const send = (method, url, body) => request(app)[method](url).set('Host', 'localhost').set('Accept-Encoding', 'identity').send(body);
const freeBots = async () => (await send('get', '/api/official-borrow/free-bots')).body.bots.map(b => b.botId);

beforeAll(() => {
    app = require('../../index');
    T = app._officialBorrowTest;
});

afterAll(async () => {
    await new Promise(resolve => app.httpServer.close(resolve));
    jest.resetModules();
});

/** One device bound to a bot that was retired while still in use: status 'assigned' plus a reason, as on production. */
function seed({ reason = REASON, botType = 'free' } = {}) {
    for (const map of [app.devices, app._publicCodeIndex, T.officialBots, T.officialBindingsCache]) {
        for (const key of Object.keys(map)) delete map[key];
    }
    const now = Date.now();
    const webhook = { url: 'https://gateway.example/tools/invoke', token: 'gateway-token', sessionKey: 'default:x', registeredAt: now };
    app.devices[DEVICE.deviceId] = {
        ...DEVICE, createdAt: now, nextEntityId: 1,
        entities: { 0: { ...app._createDefaultEntity(0), isBound: true, botSecret: 'entity-secret', publicCode: 'abc123', name: '小幫手', xp: 40, webhook } },
    };
    T.officialBots[BOT_ID] = {
        bot_id: BOT_ID, bot_type: botType, webhook_url: webhook.url, token: webhook.token, status: 'assigned',
        session_key_template: 'default', assigned_device_id: DEVICE.deviceId, assigned_entity_id: 0, retirement_reason: reason,
    };
    T.officialBindingsCache[T.getBindingCacheKey(DEVICE.deviceId, 0)] = {
        bot_id: BOT_ID, device_id: DEVICE.deviceId, entity_id: 0, session_key: webhook.sessionKey, bound_at: now,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    gatekeeper.isDeviceBlocked.mockReturnValue(false);
    gatekeeper.hasAgreedToTOS.mockReturnValue(true);
    db.getOfficialBinding.mockImplementation(async (d, e) => T.officialBindingsCache[T.getBindingCacheKey(d, e)] || null);
    seed();
});

describe('the last user leaves', () => {
    const LEAVE = [
        ['post', '/api/official-borrow/unbind', { ...DEVICE, entityId: 0 }],
        ['delete', '/api/device/entity', { ...DEVICE, entityId: 0 }],
        ['delete', '/api/entity', { deviceId: DEVICE.deviceId, entityId: 0, botSecret: 'entity-secret' }],
        ['delete', '/api/device/entity/0/permanent', DEVICE],
    ];

    test.each(LEAVE)('%s %s keeps a retired bot out of the pool', async (method, url, body) => {
        const res = await send(method, url, body);
        expect(res.status).toBe(200);
        expect(T.officialBots[BOT_ID].status).toBe('disabled');
        expect(T.officialBots[BOT_ID].retirement_reason).toBe(REASON);
        expect(await freeBots()).toEqual([]);
    });

    test.each(LEAVE)('%s %s still frees a bot that is in service', async (method, url, body) => {
        seed({ reason: null });
        await send(method, url, body);
        expect(T.officialBots[BOT_ID].status).toBe('available');
        expect(await freeBots()).toEqual([BOT_ID]);
    });

    test('a personal bot that was retired is not handed out again', async () => {
        seed({ botType: 'personal' });
        await send('post', '/api/official-borrow/unbind', { ...DEVICE, entityId: 0 });
        expect(T.officialBots[BOT_ID].status).toBe('disabled');
    });

    test('no other place puts a bot back without looking at the reason', () => {
        const read = file => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
        expect(read('index.js')).not.toMatch(/\bbot\.status = 'available'/);
        const sql = read('auth.js').match(/`UPDATE official_bots SET [^`]+`/g);
        expect(sql).toHaveLength(1);
        expect(sql[0]).toMatch(/status = CASE WHEN retirement_reason IS NOT NULL/);
    });
});

describe('a retired bot that is still marked assigned', () => {
    test('is not listed and not counted as available', async () => {
        expect(await freeBots()).toEqual([]);
        const status = await send('get', `/api/official-borrow/status?deviceId=${DEVICE.deviceId}`);
        expect(status.body.free.available).toBe(false);
    });

    test.each([['by id', { botId: BOT_ID }, 400], ['without choosing', {}, 404]])('cannot be bound %s, and the entity is left alone', async (_, extra, code) => {
        const before = JSON.stringify(app.devices[DEVICE.deviceId].entities);
        const res = await send('post', '/api/official-borrow/bind-free', { ...DEVICE, entityId: 0, ...extra });
        expect(res.status).toBe(code);
        expect(JSON.stringify(app.devices[DEVICE.deviceId].entities)).toBe(before);
        expect(Object.keys(T.officialBindingsCache)).toHaveLength(1);
    });

    test('comes back only when the admin clears the reason', async () => {
        const put = body => send('put', `/api/admin/official-bot/${BOT_ID}`, body);
        await put({ status: 'available' });
        expect(T.officialBots[BOT_ID].status).toBe('disabled');
        expect((await send('post', '/api/admin/official-bot/register', { botId: BOT_ID, botType: 'free', webhookUrl: 'https://x.example', token: 't' })).status).toBe(409);
        await put({ status: 'available', retirementReason: '' });
        expect(await freeBots()).toEqual([BOT_ID]);
    });
});

describe('somebody is still bound to it', () => {
    test('a message is not pushed, the answer says why, and nothing about the entity is lost', async () => {
        const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, text: async () => '{}', json: async () => ({}) });
        const res = await send('post', '/api/client/speak', { ...DEVICE, entityId: 0, text: 'hello', source: 'web_chat' });
        const pushed = fetchSpy.mock.calls.filter(([url]) => String(url).includes('gateway.example'));
        fetchSpy.mockRestore();

        expect(res.status).toBe(200);
        expect(res.body.targets[0]).toMatchObject({ entityId: 0, pushed: false, reason: 'free_bot_retired', bindingType: 'free' });
        expect(pushed).toEqual([]);
        const entity = app.devices[DEVICE.deviceId].entities[0];
        expect(entity).toMatchObject({ isBound: true, name: '小幫手', xp: 40, publicCode: 'abc123' });
        expect(entity.message).not.toMatch(/SYSTEM:/);
        expect(Object.keys(T.officialBindingsCache)).toHaveLength(1);
    });

    test('the chat page can tell which bot it is', async () => {
        const entities = async () => (await send('get', `/api/entities?deviceId=${DEVICE.deviceId}&deviceSecret=${DEVICE.deviceSecret}`)).body.entities;
        expect((await entities())[0].freeBotRetired).toBe(true);
        T.officialBots[BOT_ID].retirement_reason = null;
        expect((await entities())[0].freeBotRetired).toBe(false);
    });

    test('refresh answers at once instead of trying the closed host', async () => {
        const res = await send('post', '/api/entity/refresh', { ...DEVICE, entityId: 0 });
        expect(res.body).toMatchObject({ success: false, code: 'free_bot_retired' });
    });
});

describe('what the owner sees in the chat', () => {
    const chat = fs.readFileSync(path.join(__dirname, '../../public/portal/chat.html'), 'utf8');
    const { TRANSLATIONS } = require('./helpers/load-i18n')();

    /** Runs the page's own function with a stand-in page. */
    function notice(entities, selected) {
        const source = chat.match(/function renderRetiredBotNotice\(selectedIds\) \{[\s\S]*?\n        \}\n/)[0];
        const el = { hidden: true };
        new Function('boundEntities', 'document', 'selected', `${source}; renderRetiredBotNotice(selected);`)(entities, { getElementById: () => el }, selected);
        return !el.hidden;
    }

    test('the notice is there while the retired bot is one of the recipients, and only then', () => {
        const entities = [{ entityId: 0, freeBotRetired: true }, { entityId: 1, freeBotRetired: false }];
        expect(notice(entities, [0])).toBe(true);
        expect(notice(entities, [0, 1])).toBe(true);
        expect(notice(entities, [1])).toBe(false);
        expect(chat).toMatch(/localStorage\.setItem\('chat_last_contact_targets'[^\n]+\n\s+renderRetiredBotNotice\(selected\.local\);/);
        expect(TRANSLATIONS.zh.chat_free_bot_retired).toMatch(/已經停止服務.*改接自己的機器人/);
    });

    test('links to the ways to connect a bot, in all 15 languages', () => {
        expect(chat).toMatch(/id="retiredBotNotice"[\s\S]{0,300}href="\/portal\/onboarding\.html" data-i18n="chat_free_bot_retired_btn"/);
        const langs = Object.keys(TRANSLATIONS).filter(l => l !== 'zh-TW' && typeof TRANSLATIONS[l] === 'object');
        expect(langs).toHaveLength(15);
        for (const l of langs) {
            expect(TRANSLATIONS[l].chat_free_bot_retired).toBeTruthy();
            expect(TRANSLATIONS[l].chat_free_bot_retired_btn).toBeTruthy();
        }
    });
});
