/**
 * With the local model, chat messages wait in the table and are embedded in rounds; a search first catches up on the
 * waiting messages of its device. Whatever happens to the model, saving and searching go on.
 */
'use strict';

const HOUR = 60 * 60 * 1000;
let chat, generate, rows, updates, warn, marked, keyword;

function pool() {
    return {
        connect: async () => ({ query: async () => ({ rows: [] }), release() {} }),
        query: async (sql, values = []) => {
            if (sql.includes('format_type')) return { rows: [{ column_type: 'vector(3)' }] };
            if (sql.startsWith("UPDATE chat_messages SET embedded_at = 'epoch'")) { marked.push(values[0]); return { rows: [] }; }
            if (sql.includes('ILIKE')) { keyword.push(sql); return { rows: [] }; }
            const waiting = rows.filter(r => !r.vec && !r.done && !r.unmarked);
            if (sql.includes('FROM chat_messages WHERE')) expect(sql).toContain("embedding IS NULL AND embedded_at = 'epoch'");
            if (sql.includes('COUNT(*)::int AS n')) return { rows: [{ n: waiting.length, old: waiting.length ? Math.max(...waiting.map(r => r.age)) > values[0] : null }] };
            if (sql.startsWith('SELECT id, text')) {
                const mine = waiting.filter(r => !values[1] || r.device === values[1]).sort((a, b) => (values[1] ? a.age - b.age : b.age - a.age));
                return { rows: mine.slice(0, values[0]) };
            }
            if (sql.startsWith('UPDATE chat_messages SET embedding = $1')) {
                const row = rows.find(r => r.id === values[1]);
                updates.push(values); row.vec = values[0]; row.done = true;
            }
            return { rows: [] };
        },
    };
}
const fault = (code, message = code) => Object.assign(new Error(message), { code });
const message = (id, age, extra = {}) => ({ id, text: `text ${id}`, device: 'd1', age, ...extra });

async function setup(provider) {
    jest.resetModules();
    generate = jest.fn(async () => [1, 2, 3]);
    jest.doMock('../../embedding-client', () => ({ generateEmbedding: (...a) => generate(...a), DEFAULT_DIM: 3, pickProvider: () => provider,
        toPgVectorLiteral: v => (Array.isArray(v) ? `[${v}]` : null) }));
    chat = require('../../chat-embedding');
    jest.spyOn(console, 'log').mockImplementation(() => {});
    await chat.initSchema(pool());
}
beforeEach(() => { rows = []; updates = []; marked = []; keyword = []; warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); jest.dontMock('../../embedding-client'); });

test('saving a message only marks it as waiting', async () => {
    await setup('local');
    chat.embedMessageAsync('m1', 'hello');
    await new Promise(resolve => setImmediate(resolve));
    expect(generate).not.toHaveBeenCalled();
    expect(marked).toEqual(['m1']);
});

test('the other providers still embed each message at once, and their searches are as before', async () => {
    await setup('openai');
    rows = [message('m1', 0)];
    chat.embedMessageAsync('m1', 'hello', { deviceId: 'd1' });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(generate).toHaveBeenCalledWith('hello', { deviceId: 'd1', role: 'passage' });
    const getDeviceVar = () => null;
    generate.mockClear();
    await chat.prepareSearch('d1', 'q', { getDeviceVar });
    expect(generate.mock.calls).toEqual([['q', { getDeviceVar, deviceId: 'd1' }]]);
    expect(await chat.searchWaitingByKeyword('d1', 'q')).toEqual([]);
    expect([marked, keyword]).toEqual([[], []]);
});

test('a round runs when enough wait or one has waited an hour, oldest first, and not before', async () => {
    await setup('local');
    expect(await chat.runRoundIfDue()).toBe(0);
    rows = Array.from({ length: 99 }, (_, i) => message(`m${i}`, i * 1000));
    expect(await chat.runRoundIfDue()).toBe(0);
    expect(generate).not.toHaveBeenCalled();
    rows.push(message('late', 5));
    expect(await chat.runRoundIfDue()).toBe(100);
    expect(updates[0]).toEqual(['[1,2,3]', 'm98']);
    expect(generate.mock.calls[0]).toEqual(['text m98', { role: 'passage', throwErrors: true }]);
    rows.push(message('old', HOUR + 1), message('new', 10));
    expect(await chat.runRoundIfDue()).toBe(2);
    expect(await chat.runRoundIfDue()).toBe(0);
});

test('the check runs by itself every five minutes', async () => {
    jest.useFakeTimers();
    await setup('local');
    rows = [message('old', 2 * HOUR)];
    await jest.advanceTimersByTimeAsync(4 * 60 * 1000);
    expect(updates).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(61 * 1000);
    expect(updates).toHaveLength(1);
});

test('a model that is not available ends the round and loses nothing', async () => {
    await setup('local');
    rows = [message('a', 3 * HOUR), message('b', 2 * HOUR)];
    generate.mockRejectedValueOnce(fault('MODEL'));
    expect(await chat.runRoundIfDue()).toBe(0);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([]);
    expect(await chat.runRoundIfDue()).toBe(2);
});

test('a message the model fails on is passed over, tried three times, then left to keyword search', async () => {
    await setup('local');
    rows = [message('poison', 3 * HOUR), message('ok', 2 * HOUR), message('blank', 1, { text: '\n' })];
    generate.mockImplementation(async text => { if (text === 'text poison') throw fault('TEXT'); return text === '\n' ? null : [1, 2, 3]; });
    expect(await chat.runRoundIfDue()).toBe(1);
    expect(updates).toEqual([['[1,2,3]', 'ok'], [null, 'blank']]);
    await chat.runRoundIfDue(); await chat.runRoundIfDue(); await chat.runRoundIfDue();
    expect(updates.slice(2)).toEqual([[null, 'poison']]);
    expect(generate.mock.calls.filter(([t]) => t === 'text poison')).toHaveLength(3);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('text poison');       // no message text in the log
});

test.each(['CRASH', 'TEXT'])('a model that fails on every text (%s) ends the round after one plain try; no message is blamed or given up', async code => {
    await setup('local');
    rows = Array.from({ length: 30 }, (_, i) => message(`m${i}`, 2 * HOUR + i));
    generate.mockImplementation(async () => { throw fault(code); });
    for (let i = 0; i < 5; i++) {
        generate.mockClear();
        await chat.runRoundIfDue();
        expect(generate.mock.calls.map(([t]) => t)).toEqual(['text m29', 'ok']);
    }
    expect(updates).toEqual([]);
    generate.mockImplementation(async () => [1, 2, 3]);
    expect(await chat.runRoundIfDue()).toBe(30);
});

test('a text the child dies on while a plain one works is given up after three rounds', async () => {
    await setup('local');
    rows = [message('poison', 3 * HOUR), message('fine', 2 * HOUR)];
    generate.mockImplementation(async text => { if (text === 'text poison') throw fault('CRASH'); return [1, 2, 3]; });
    for (let i = 0; i < 4; i++) await chat.runRoundIfDue();
    expect(updates).toEqual([['[1,2,3]', 'fine'], [null, 'poison']]);
});

test('a round does not restart a dying child again and again', async () => {
    await setup('local');
    rows = Array.from({ length: 30 }, (_, i) => message(`m${i}`, 2 * HOUR + i));
    generate.mockImplementation(async text => { if (text !== 'ok') throw fault('CRASH'); return [1, 2, 3]; });
    await chat.runRoundIfDue();
    expect(generate.mock.calls.filter(([t]) => t !== 'ok')).toHaveLength(3);
});

test('a vector of the wrong size is the fault of the model, not of the message', async () => {
    await setup('local');
    rows = [message('a', 2 * HOUR), message('b', 2 * HOUR)];
    generate.mockResolvedValue([1, 2]);
    for (let i = 0; i < 4; i++) await chat.runRoundIfDue();
    expect(generate).toHaveBeenCalledTimes(4);
    expect(updates).toEqual([]);
});

test('what a search had no time to embed is done right after it, for the next one', async () => {
    jest.useFakeTimers();
    await setup('local');
    rows = Array.from({ length: 20 }, (_, i) => message(`m${i}`, i));
    generate.mockImplementation((text, { patienceMs = Infinity }) => new Promise((resolve, reject) => {
        if (patienceMs < 1000) setTimeout(() => reject(fault('BUSY')), patienceMs); else setTimeout(() => resolve([1, 2, 3]), 700);
    }));
    let answered = false;
    chat.prepareSearch('d1', 'q', {}).then(() => { answered = true; });
    await jest.advanceTimersByTimeAsync(6000);
    expect(answered).toBe(true);
    expect(updates.length).toBeLessThan(20);
    await jest.advanceTimersByTimeAsync(20000);
    expect(updates).toHaveLength(20);
});

test('messages a search had no time for are looked through by keyword, and only those', async () => {
    await setup('local');
    await chat.searchWaitingByKeyword('d1', 'q', { limit: 5, entityId: 2 });
    expect(keyword).toHaveLength(1);
    expect(keyword[0]).toContain("AND entity_id = $4 AND embedding IS NULL AND embedded_at = 'epoch'");
});

test('a search embeds the waiting messages of its own device first, newest first', async () => {
    await setup('local');
    rows = [message('mine-old', 50), message('mine-new', 10), message('other', 5, { device: 'd2' })];
    expect(await chat.prepareSearch('d1', 'q', {})).toEqual([1, 2, 3]);
    expect(generate.mock.calls[0]).toEqual(['q', { deviceId: 'd1', patienceMs: 15000 }]);
    expect(updates.map(u => u[1])).toEqual(['mine-new', 'mine-old']);
});

test('a search without the model answers null (keyword search) and does not touch the waiting messages', async () => {
    await setup('local');
    rows = [message('mine', 50)];
    generate.mockResolvedValue(null);
    expect(await chat.prepareSearch('d1', 'q', {})).toBeNull();
    expect(generate).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([]);
});

test('a search is not held up by a long queue', async () => {
    await setup('local');
    rows = [message('a', 1), message('b', 2)];
    generate.mockResolvedValueOnce([1, 2, 3]).mockRejectedValueOnce(fault('BUSY'));
    expect(await chat.prepareSearch('d1', 'q', {})).toEqual([1, 2, 3]);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][1].patienceMs).toBeLessThanOrEqual(5000);
    expect(updates).toEqual([]);
});
