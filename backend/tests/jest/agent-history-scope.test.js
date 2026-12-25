'use strict';
// What the owner writes to a contact, and the answer, are kept under entity 0 for the owner. An agent that reads the records does not get them.
require('./helpers/mock-setup');
const mockPushed = [];
jest.mock('../../lib/public-fetch', () => {
    const push = async (url, options) => { mockPushed.push(String(options && options.body)); return new Response('{}'); };
    return { ...jest.requireActual('../../lib/public-fetch'), publicFetch: push, publicSend: push };
});
require('../../db').isFriend = jest.fn().mockResolvedValue(false);
require('../../entity-cross-device-settings').getSettings = jest.fn(async () => ({ pre_inject: '', forbidden_words: [], rate_limit_seconds: 0, blacklist: [],
    whitelist_enabled: false, whitelist: [], reject_message: '', allowed_media: ['text'], friends_only: false }));
const { newDb, DataType } = require('pg-mem');
const request = require('supertest');
const { addMessageColumns, agentMayRead } = require('../../chat-visibility');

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

test('the start says whether the new column is there, and tries again when the table comes later', async () => {
    const lines = [];
    for (const level of ['log', 'error']) jest.spyOn(console, level).mockImplementation(line => lines.push(line));
    const refused = Object.assign(new Error('relation of dev-1 is missing'), { code: '42P01' });
    const start = (...answers) => { lines.length = 0; return addMessageColumns({ query: async () => { const a = answers.shift() || refused; if (a instanceof Error) throw a; return a; } }, 'ALTER', 'to_owner', { tries: 2, wait: 1 }); };
    expect(await start({}, { rows: [1] })).toBe(true);
    expect(lines).toEqual(['[ChatRecords] chat_messages.to_owner is ready']);
    expect(await start(refused, { rows: [] }, {}, { rows: [1] })).toBe(true);
    const failed = '[ChatRecords] Adding columns to chat_messages failed: 42P01', ready = '[ChatRecords] chat_messages.to_owner is ready';
    expect(lines).toEqual([failed, ready]);
    expect(await start(refused, { rows: [1] })).toBe(true); // it was there already
    expect(lines).toEqual([failed, ready]);
    const missing = '[ChatRecords] chat_messages.to_owner is MISSING: agents cannot read their chat records';
    expect(await start({}, { rows: [] })).toBe(false);
    expect(lines).toEqual([missing]);
    expect(await start()).toBe(false);
    expect(lines.at(-1)).toBe(missing);
    expect(lines.join()).not.toContain('dev-1');
    // whatever the pool does, the start goes on
    for (const query of [() => undefined, async () => undefined, () => { throw refused; }]) expect(await addMessageColumns({ query }, 'ALTER', 'to_owner', { tries: 2, wait: 1 })).toBe(false);
});

describe('the readers', () => {
    let app, botSecret, code, other;
    const asked = [], saved = [];
    let recordsFail = false;
    const post = (url, body) => request(app.httpServer).post(url).set('Host', 'localhost').send(body);
    beforeAll(async () => {
        const { Pool } = require('pg');
        app = require('../../index');
        await new Promise(resolve => app.httpServer.listen(0, '127.0.0.1', resolve));
        for (const { value } of Pool.mock.results) {
            value.query.mockImplementation(async (sql, values) => {
                if (/FROM chat_messages/.test(sql) && !/10 seconds/.test(sql)) asked.push([sql, values]);
                if (/INSERT INTO chat_messages/.test(sql)) {
                    saved.push({ device: values[0], entity: values[1], text: values[2], source: values[3], toOwner: /, to_owner\)/.test(sql) && /, TRUE\)/.test(sql) });
                    return { rows: [{ id: 'm' }] };
                }
                if (/SPLIT_PART/.test(sql)) {
                    if (recordsFail) throw new Error('no connection');
                    const [device, entity, mark, codes] = values;
                    return { rows: saved.filter(m => m.device === device && m.entity === entity && (m.source.startsWith(mark) || codes.includes(m.source.split(':')[1]))).slice(-1) };
                }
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

    const history = who => request(app.httpServer).get('/api/chat/history').set('Host', 'localhost').query({ deviceId: 'dev', ...who });
    const search = who => request(app.httpServer).post('/api/chat/search').set('Host', 'localhost').send({ deviceId: 'dev', query: 'hello', ...who });
    const card = who => request(app.httpServer).get('/api/mission/card/c1/messages').set('Host', 'localhost').query({ deviceId: 'dev', entityId: 0, ...who });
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
    const answer = async (to, text) => {
        expect((await post('/api/transform', { ...other, ...to, state: 'IDLE', message: text })).status).toBe(200);
        return saved.filter(m => m.device === 'dev' && m.text === text).map(m => [m.entity, m.toOwner]);
    };
    beforeEach(() => { app.devices.far.entities[0].messageQueue = []; });

    test.each([
        ['the owner', 'names the device', fromOwner, true, { targetDeviceId: 'dev' }], ['the owner', 'names nothing', fromOwner, true, {}],
        ['the agent', 'names the device', fromAgent, false, { targetDeviceId: 'dev' }], ['the agent', 'names nothing', fromAgent, false, {}],
    ])('an answer to %s that %s', async (who, how, ask, toOwner, to) => {
        expect((await ask()).status).toBe(200);
        expect(await answer(to, `one ${who} ${how}`)).toEqual([[0, toOwner]]);
    });

    test.each([['the owner', fromOwner, true], ['the agent', fromAgent, false]])('an agent that fetches its messages first answers %s', async (who, ask, toOwner) => {
        await ask();
        expect((await post('/api/bot/pending-messages', other)).body.messages).toHaveLength(1);
        expect(await answer({ targetDeviceId: 'dev' }, `two ${who}`)).toEqual([[0, toOwner]]);
    });

    test.each([['the owner first', fromOwner, fromAgent], ['the agent first', fromAgent, fromOwner]])('both wait, %s: each answer goes to its reader', async (order, first, second) => {
        await first(); await second();
        expect(await answer({ targetDeviceId: 'dev', replyToOwner: true }, `owner ${order}`)).toEqual([[0, true]]);
        expect(await answer({ targetDeviceId: 'dev', replyToOwner: false }, `agent ${order}`)).toEqual([[0, false]]);
    });

    test('an answer is kept, for the owner, when the records cannot be read', async () => {
        recordsFail = true;
        try { expect(await answer({ targetDeviceId: 'dev' }, 'records fail')).toEqual([[0, true]]); } finally { recordsFail = false; }
    });

    test('the command to answer with says who asked', async () => {
        const far = app.devices.far.entities[0];
        far.webhook = { url: 'https://agent.example/hook', token: 't' };
        mockPushed.length = 0;
        await fromOwner(); await fromAgent();
        await new Promise(resolve => setTimeout(resolve, 200));
        delete far.webhook;
        const said = mockPushed.map(body => (body.match(/targetDeviceId[^,]*dev[^,]*,[^,]*replyToOwner[^,]*?(true|false)/) || [])[1]).filter(Boolean);
        expect(said).toEqual(['true', 'false']);
    });
});
