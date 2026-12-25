'use strict';
// What the owner writes to a contact is kept under entity 0 for the owner. An agent that reads the records does not get it.
require('./helpers/mock-setup');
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
    ['a contact answers', 'xdevice:friend:LOBSTER->dev'],
    ['I to a contact', 'xdevice:mycode:LOBSTER->friend'],
];
const HIDDEN = 'owner to a contact';

test('the condition hides the owner\'s copies only', async () => {
    const mem = newDb();
    mem.public.registerFunction({ name: 'left', args: [DataType.text, DataType.integer], returns: DataType.text, implementation: (s, n) => s.slice(0, n) });
    const pool = new (mem.adapters.createPg().Pool)();
    await pool.query('CREATE TABLE chat_messages (text TEXT, source TEXT)');
    for (const row of ROWS) await pool.query('INSERT INTO chat_messages VALUES ($1, $2)', row);
    const read = async code => {
        const { sql, values } = agentMayRead('dev', code, 1);
        return (await pool.query(`SELECT text FROM chat_messages WHERE ${sql}`, values)).rows.map(r => r.text);
    };
    expect(await read('mycode')).toEqual(ROWS.map(r => r[0]).filter(t => t !== HIDDEN));
    expect(await read(null)).toEqual(ROWS.map(r => r[0]).filter(t => t !== HIDDEN && t !== 'owner to my own code'));
});

describe('the readers', () => {
    let app, botSecret, code;
    const asked = [];
    beforeAll(async () => {
        const { Pool } = require('pg');
        app = require('../../index');
        for (const { value } of Pool.mock.results) {
            value.query.mockImplementation(async (sql, values) => {
                if (/FROM chat_messages/.test(sql)) asked.push([sql, values]);
                if (/FROM kanban_cards WHERE id = \$1/.test(sql)) return { rows: [{ id: 'c1', title: 't', created_at: new Date() }], rowCount: 1 };
                return { rows: [], rowCount: 0 };
            });
        }
        const post = (url, body) => request(app).post(url).set('Host', 'localhost').send(body);
        const bindingCode = (await post('/api/device/register', { deviceId: 'dev', deviceSecret: 's', entityId: 0 })).body.bindingCode;
        botSecret = (await post('/api/bind', { code: bindingCode })).body.botSecret;
        code = app.devices.dev.entities[0].publicCode;
    });
    afterAll(async () => { await new Promise(resolve => app.httpServer.close(resolve)); jest.resetModules(); });
    beforeEach(() => { asked.length = 0; });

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
        }
        asked.length = 0;
        expect((await read({ deviceSecret: 's' })).status).toBe(200);
        expect(asked.length).toBeGreaterThan(0);
        expect(asked.some(([sql]) => /LEFT\(COALESCE/.test(sql))).toBe(false);
    });
});
