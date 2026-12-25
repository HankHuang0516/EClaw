/**
 * Keyword notes (⚙️ api-intent-keywords) are remembered per device for five minutes,
 * "has none" included.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { createIntentKeywordLoader, MAX_DEVICES, TTL_MS } = require('../../intent-keywords');

const note = (content) => ({ notes: [{ title: '⚙️ api-intent-keywords', content }] });
const words = (word) => note(JSON.stringify({ kanban: { keywords: [word], intent: 'kanban' } }));

function setup(rows) {
    const clock = { now: 1_000_000 };
    const query = jest.fn(async (_sql, [deviceId]) => {
        const row = rows[deviceId];
        if (row instanceof Error) throw row;
        return { rows: row ? [row] : [] };
    });
    const load = createIntentKeywordLoader({ getPool: () => ({ query }), now: () => clock.now });
    const asked = (deviceId) => query.mock.calls.filter(([, params]) => params[0] === deviceId).length;
    return { load, clock, asked, rows };
}

describe('intent keywords are remembered per device', () => {
    test('a device without keywords has none, in either order', async () => {
        const { load } = setup({ a: words('甲的字'), empty: { notes: [] } });
        expect((await load('a')).kanban.keywords).toEqual(['甲的字']);
        expect(await load('b')).toBeNull();
        expect(await load('empty')).toBeNull();
        expect((await load('a')).kanban.keywords).toEqual(['甲的字']);
    });

    test('two devices with different keywords each keep their own', async () => {
        const { load } = setup({ a: words('甲'), b: words('乙') });
        await load('a');
        expect((await load('b')).kanban.keywords).toEqual(['乙']);
        expect((await load('a')).kanban.keywords).toEqual(['甲']);
    });

    test('a broken note only affects its own device', async () => {
        const { load } = setup({ broken: note('{not json'), a: words('甲') });
        expect(await load('broken')).toBeNull();
        expect((await load('a')).kanban.keywords).toEqual(['甲']);
        expect(await load('broken')).toBeNull();
    });

    test('the database is asked once per device in five minutes, also when there is nothing to find', async () => {
        const { load, clock, asked, rows } = setup({ a: words('舊'), broken: note('{') });
        for (let i = 0; i < 3; i++) { await load('a'); await load('b'); await load('broken'); }
        expect([asked('a'), asked('b'), asked('broken')]).toEqual([1, 1, 1]);
        rows.a = words('新');
        clock.now += TTL_MS - 1;
        expect((await load('a')).kanban.keywords).toEqual(['舊']);
        clock.now += 1;
        expect((await load('a')).kanban.keywords).toEqual(['新']);
        expect(TTL_MS).toBe(5 * 60 * 1000);
    });

    test('a database error is not remembered', async () => {
        const { load, rows } = setup({ a: new Error('down') });
        expect(await load('a')).toBeNull();
        rows.a = words('甲');
        expect((await load('a')).kanban.keywords).toEqual(['甲']);
    });

    test('it holds a limited number of devices and drops the oldest first', async () => {
        const { load, asked } = setup({});
        for (let i = 0; i <= MAX_DEVICES; i++) await load('d' + i);
        await load('d1');
        expect(asked('d1')).toBe(1);
        await load('d0');
        expect(asked('d0')).toBe(2);
        expect(MAX_DEVICES).toBe(500);
    });

    test('the server uses this loader', () => {
        const index = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
        expect(index).toContain('createIntentKeywordLoader(');
        expect(index).not.toMatch(/_intentKwCache/);
    });
});
