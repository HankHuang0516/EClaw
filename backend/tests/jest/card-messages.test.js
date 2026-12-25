/** The messages of a card: those that name it, and from the time it was made the reader's own conversation, not everyone's. */
const mockAsked = [];
jest.mock('pg', () => ({ Pool: jest.fn(() => ({ query: async (sql, values = []) => {
    if (/SELECT id/.test(sql)) mockAsked.push([sql, values]);
    if (/FROM kanban_cards WHERE id/.test(sql)) return { rows: [{ id: 'card_1', title: 't', created_at: new Date(), assigned_bots: [1, 2] }] };
    if (/FROM chat_messages/.test(sql)) return { rows: [{ id: 'm', entity_id: 0, text: 'hello', created_at: new Date() }] };
    return { rows: [], rowCount: 0 };
}, connect: jest.fn(), end: jest.fn() })) }));
jest.mock('../../safe-equal', () => (a, b) => a === b);
const express = require('express'), request = require('supertest');

const entity = botSecret => ({ isBound: true, botSecret, publicCode: 'code-' + botSecret });
const app = express().use('/api/mission', require('../../kanban')({ dev: { deviceSecret: 's', entities: { 0: entity('zero'), 1: entity('one') } } }, {}).router);

test.each([
    ['an agent', { botSecret: 'zero', entityId: 0 }, [0]],
    ['another agent', { botSecret: 'one', entityId: 1 }, [1]],
    ['the owner: the agents on the card', { deviceSecret: 's' }, [1, 2]],
])('%s', async (_, who, talks) => {
    mockAsked.length = 0;
    const res = await request(app).get('/api/mission/card/card_1/messages').query({ deviceId: 'dev', ...who });
    expect(res.status).toBe(200);
    expect(res.body.messages.map(m => [m.sender.entityId, m.content])).toEqual([[0, 'hello']]);
    // PostgreSQL refuses a query whose values and numbers do not match, and text where a number belongs
    expect(mockAsked.length).toBe(4);
    for (const [sql, values] of mockAsked) {
        expect(new Set(sql.match(/\$\d+/g)).size).toBe(values.length);
        const limit = /LIMIT \$(\d+)/.exec(sql);
        if (limit) expect(values[limit[1] - 1]).toBe(20);
    }
    const [sql, values] = mockAsked.at(-1);
    const [, own] = /text LIKE \$2 OR \(entity_id = ANY\(\$(\d+)::int\[\]\) AND created_at >= \$3 AND created_at <= \$4\)/.exec(sql);
    expect(values[own - 1]).toEqual(talks);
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
