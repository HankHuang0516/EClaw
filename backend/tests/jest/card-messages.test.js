/** The messages of a card: those that name it, and what was said around the time it was made. An agent gets them from its own chat history. */
const { newDb, DataType } = require('pg-mem');
let mockChat;
jest.mock('pg', () => ({ Pool: jest.fn(() => ({ query: async (sql, values = []) => {
    // PostgreSQL refuses a query whose values and numbers do not match, and text where a number belongs
    if (/SELECT id/.test(sql)) expect(new Set(sql.match(/\$\d+/g)).size).toBe(values.length);
    const limit = /LIMIT \$(\d+)/.exec(sql);
    if (limit) expect(values[limit[1] - 1]).toBe(20);
    if (/FROM kanban_cards WHERE id/.test(sql)) return { rows: [{ id: 'card_1', title: 't', created_at: new Date('2026-01-01T12:00:00Z'), assigned_bots: [1, 2] }] };
    if (/FROM chat_messages/.test(sql)) return mockChat.query(sql, values);
    return { rows: [], rowCount: 0 };
}, connect: jest.fn(), end: jest.fn() })) }));
jest.mock('../../safe-equal', () => (a, b) => a === b);
const express = require('express'), request = require('supertest');

const entity = botSecret => ({ isBound: true, botSecret, publicCode: 'code-' + botSecret });
const app = express().use('/api/mission', require('../../kanban')({ dev: { deviceSecret: 's', entities: { 0: entity('zero'), 1: entity('one'), 2: entity('two'), 3: entity('three') } } }, {}).router);

beforeAll(async () => {
    const mem = newDb();
    mem.public.registerFunction({ name: 'left', args: [DataType.text, DataType.integer], returns: DataType.text, implementation: (s, n) => s.slice(0, n) });
    mem.public.registerOperator({ operator: '~', left: DataType.text, right: DataType.text, returns: DataType.bool, implementation: (s, pattern) => new RegExp(pattern).test(s) });
    mockChat = new (mem.adapters.createPg().Pool)();
    await mockChat.query('CREATE TABLE chat_messages (id TEXT, device_id TEXT, entity_id INTEGER, text TEXT, source TEXT, is_from_user BOOLEAN, is_from_bot BOOLEAN, created_at TIMESTAMPTZ, to_owner BOOLEAN)');
    const add = (entityId, text, hour, source = 'web_chat', toOwner = null, device = 'dev') => mockChat.query('INSERT INTO chat_messages VALUES ($1, $2, $3, $4, $5, true, false, $6, $7)', [text, device, entityId, text, source, `2026-01-01T${hour}:10:00Z`, toOwner]);
    for (const n of [0, 1, 2, 3]) {
        await add(n, `then ${n}`, 12);
        await add(n, `later ${n}`, 20);
        await add(n, `later ${n} names card_1`, 20);
    }
    await add(1, 'one to two about card_1', 20, 'entity:1:LOBSTER->2,3');
    await add(0, 'owner to a contact about card_1', 12, 'xdevice:dev:owner->friend');
    await add(0, 'a contact answers the owner about card_1', 12, 'xdevice:friend:LOBSTER->dev', true);
    await add(1, 'another device about card_1', 12, 'web_chat', null, 'far');
});
const list = async who => {
    const res = await request(app).get('/api/mission/card/card_1/messages').query({ deviceId: 'dev', ...who });
    expect(res.status).toBe(200);
    return res.body.messages.map(m => m.content).sort();
};
const of = n => [`later ${n} names card_1`, `then ${n}`];

test.each([
    ['its number', { botSecret: 'one', entityId: 1 }],
    ['no number', { botSecret: 'one' }],
    ['another number', { botSecret: 'one', entityId: 2 }],
    ['the number of the first agent', { botSecret: 'one', entityId: 0 }],
    ['something else', { botSecret: 'one', entityId: 'abc' }],
])('an agent that gives %s gets its own', async (_, who) => {
    expect(await list(who)).toEqual([...of(1), 'one to two about card_1'].sort());
});

test('what an agent was sent is its own too, what is for the owner is not', async () => {
    expect(await list({ botSecret: 'two', entityId: 2 })).toEqual([...of(2), 'one to two about card_1'].sort());
    expect(await list({ botSecret: 'zero', entityId: 0 })).toEqual(of(0));
});

test('the owner gets everything that names the card, and what its agents said then', async () => {
    expect(await list({ deviceSecret: 's' })).toEqual(['a contact answers the owner about card_1', ...[0, 1, 2, 3].map(n => `later ${n} names card_1`),
        'one to two about card_1', 'owner to a contact about card_1', 'then 1', 'then 2'].sort());
});

test('the window that shows them has words in every language', () => {
    const html = require('fs').readFileSync(require('path').join(__dirname, '../../public/portal/kanban.html'), 'utf8').replace(/\r\n/g, '\n');
    const code = html.slice(html.indexOf('async function openMessageModal'), html.indexOf('Dependency Chain Functions')) + html.slice(html.indexOf('id="messageModal"'), html.indexOf('</main>', html.indexOf('id="messageModal"')));
    expect(code).not.toMatch(/Loading messages|Failed to load|No messages|'Unknown|'System'|Messages -/);
    const keys = [...code.matchAll(/i18n\.t\('([\w-]+)'\)|: '([a-z]+_[a-z_]+)'|data-i18n(?:-aria-label)?="(\w+)"/g)].map(m => m[1] || m[2] || m[3]);
    expect(new Set(keys).size).toBe(9);
    const all = require('./helpers/load-i18n')().TRANSLATIONS;
    for (const lang of Object.keys(all).filter(l => l !== 'zh-TW')) for (const key of keys) expect([lang, key, typeof all[lang][key]]).toEqual([lang, key, 'string']);
});
