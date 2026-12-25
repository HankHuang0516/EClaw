'use strict';
// What the owner writes to a contact, and the answer, are kept under entity 0 for the owner. An agent that reads the records does not get them.
require('./helpers/mock-setup');
require('../../db').isFriend = jest.fn().mockResolvedValue(false);
require('../../entity-cross-device-settings').getSettings = jest.fn(async () => ({ pre_inject: '', forbidden_words: [], rate_limit_seconds: 0, blacklist: [],
    whitelist_enabled: false, whitelist: [], reject_message: '', allowed_media: ['text'], friends_only: false }));
const { newDb, DataType } = require('pg-mem');
const request = require('supertest');
const { agentMayRead } = require('../../chat-visibility');

const ROWS = [
    ['to me', 'web_chat'],
    ['from another entity', 'entity:1:LOBSTER->0'],
    ['no source', null],
    ['owner to a contact', 'xdevice:dev:owner->friend'],
    ['owner to my own code', 'xdevice:dev:owner->mycode'],
    ['another owner to me', 'xdevice:other:owner->mycode'],
    ['a contact answers the owner', 'xdevice:friend:LOBSTER->dev', true],
    ['a contact answers me', 'xdevice:friend:LOBSTER->dev'],
    ['I to a contact', 'xdevice:mycode:LOBSTER->friend'],
];
const HIDDEN = ['owner to a contact', 'a contact answers the owner'];

test('the condition hides the owner\'s copies only', async () => {
    const mem = newDb();
    mem.public.registerFunction({ name: 'left', args: [DataType.text, DataType.integer], returns: DataType.text, implementation: (s, n) => s.slice(0, n) });
    const pool = new (mem.adapters.createPg().Pool)();
    await pool.query('CREATE TABLE chat_messages (text TEXT, source TEXT, to_owner BOOLEAN)');
    for (const row of ROWS) await pool.query('INSERT INTO chat_messages VALUES ($1, $2, $3)', [row[0], row[1], row[2] || null]);
    const read = async code => {
        const { sql, values } = agentMayRead('dev', code, 1);
        return (await pool.query(`SELECT text FROM chat_messages WHERE ${sql}`, values)).rows.map(r => r.text);
    };
    expect(await read('mycode')).toEqual(ROWS.map(r => r[0]).filter(t => !HIDDEN.includes(t)));
    expect(await read(null)).toEqual(ROWS.map(r => r[0]).filter(t => !HIDDEN.includes(t) && t !== 'owner to my own code'));
});

describe('the readers', () => {
    let app, botSecret, code, other;
    const asked = [], saved = [];
    const post = (url, body) => request(app).post(url).set('Host', 'localhost').send(body);
    beforeAll(async () => {
        const { Pool } = require('pg');
        app = require('../../index');
        for (const { value } of Pool.mock.results) {
            value.query.mockImplementation(async (sql, values) => {
                if (/FROM chat_messages/.test(sql) && !/10 seconds/.test(sql)) asked.push([sql, values]);
                if (/INSERT INTO chat_messages/.test(sql)) { saved.push([values[0], values[1], values[2], /, to_owner\)/.test(sql) && /, TRUE\)/.test(sql)]); return { rows: [{ id: 'm' }] }; }
                if (/FROM kanban_cards WHERE id = \$1/.test(sql)) return { rows: [{ id: 'c1', title: 't', created_at: new Date() }], rowCount: 1 };
                return { rows: [], rowCount: 0 };
            });
        }
        const bind = async deviceId => {
            const bindingCode = (await post('/api/device/register', { deviceId, deviceSecret: 's', entityId: 0 })).body.bindingCode;
            return (await post('/api/bind', { code: bindingCode })).body.botSecret;
        };
        botSecret = await bind('dev');
        other = { deviceId: 'far', entityId: 0, botSecret: await bind('far') };
        code = app.devices.dev.entities[0].publicCode;
    });
    afterAll(async () => { await new Promise(resolve => app.httpServer.close(resolve)); jest.resetModules(); });
    beforeEach(() => { asked.length = 0; saved.length = 0; });

    const history = who => request(app).get('/api/chat/history').set('Host', 'localhost').query({ deviceId: 'dev', ...who });
    const search = who => request(app).post('/api/chat/search').set('Host', 'localhost').send({ deviceId: 'dev', query: 'hello', ...who });
    const card = who => request(app).get('/api/mission/card/c1/messages').set('Host', 'localhost').query({ deviceId: 'dev', entityId: 0, ...who });
    const own = () => ['xdevice:dev:owner->', 'xdevice:dev:owner->' + code];

    test.each([['history', history], ['search', search], ['the messages of a card', card]])('%s: an agent is asked for its part, the owner gets everything', async (_, read) => {
        expect((await read({ botSecret })).status).toBe(200);
        const agent = asked.filter(([sql]) => /LEFT\(COALESCE/.test(sql));
        expect(agent.length).toBeGreaterThan(0);
        expect(agent.length).toBe(asked.length);
        for (const [sql, values] of agent) {
            const [first, second] = own().map(v => values.indexOf(v) + 1);
            expect(sql).toContain(`<> $${first} OR `);
            expect(sql).toContain(`= $${second})`);
            expect(sql).toContain('to_owner IS NOT TRUE');
        }
        asked.length = 0;
        expect((await read({ deviceSecret: 's' })).status).toBe(200);
        expect(asked.length).toBeGreaterThan(0);
        expect(asked.some(([sql]) => /LEFT\(COALESCE/.test(sql))).toBe(false);
    });

    const target = () => app.devices.far.entities[0].publicCode;
    const fromOwner = () => post('/api/client/cross-speak', { deviceId: 'dev', deviceSecret: 's', fromEntityId: -1, targetCode: target(), text: 'question', source: 'web_chat' });
    const fromAgent = () => post('/api/entity/cross-speak', { deviceId: 'dev', fromEntityId: 0, botSecret, targetCode: target(), text: 'question' });
    test.each([
        ['the owner', 'named', fromOwner, { targetDeviceId: 'dev' }, true], ['the owner', 'not named', fromOwner, {}, true],
        ['the agent', 'named', fromAgent, { targetDeviceId: 'dev' }, false], ['the agent', 'not named', fromAgent, {}, false],
    ])('an answer to %s is marked for its reader (%s: the device)', async (who, how, ask, to, marked) => {
        app.devices.far.entities[0].messageQueue = [];
        expect((await ask()).status).toBe(200);
        const text = `answer ${who} ${how}`;
        expect((await post('/api/transform', { ...other, ...to, state: 'IDLE', message: text })).status).toBe(200);
        expect(saved.filter(([device, , message]) => device === 'dev' && message === text)).toEqual([['dev', 0, text, marked]]);
    });
});
