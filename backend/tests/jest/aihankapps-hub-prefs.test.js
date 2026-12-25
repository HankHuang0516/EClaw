const prefs = require('../../aihankapps-hub-prefs');

describe('hub prefs (#293 item 6)', () => {
  test('cleanList drops unsafe/duplicate items and caps', () => {
    expect(prefs.cleanList([
      { href: 'https://x.test/a', title: 'A' },
      { href: 'javascript:alert(1)', title: 'X' },
      { href: 'https://x.test/a', title: 'dup' },
      { href: '#tasks', title: 'T' },
      { href: '/AiHankApps/hub/', title: 'H' },
      null, { title: 'no href' },
    ])).toEqual([
      { href: 'https://x.test/a', title: 'A' },
      { href: '#tasks', title: 'T' },
      { href: '/AiHankApps/hub/', title: 'H' },
    ]);
  });
  test('cleanPrefs rejects unknown keys and non-arrays', () => {
    expect(() => prefs.cleanPrefs({ recent: [], evil: 1 })).toThrow('PREFS_SHAPE');
    expect(() => prefs.cleanPrefs({ pins: 'x' })).toThrow('PREFS_SHAPE');
    expect(() => prefs.cleanPrefs(null)).toThrow('PREFS_SHAPE');
    expect(prefs.cleanPrefs({ pins: [] })).toEqual({ pins: [] });
  });
  test('read/write round-trip is identity-isolated', async () => {
    const rows = new Map();
    const pool = { query: async (sql, params) => {
      if (sql.startsWith('CREATE TABLE')) return { rows: [] };
      if (sql.startsWith('SELECT')) {
        const row = rows.get(params[0]);
        return { rows: row ? [row] : [] };
      }
      const row = { recent: JSON.parse(params[1]), pins: JSON.parse(params[2]), updated_at: new Date() };
      rows.set(params[0], row);
      return { rows: [{ updated_at: row.updated_at }] };
    } };
    await prefs.writePrefs(pool, 'hank', { pins: [{ href: '#tasks', title: 'T' }] });
    await prefs.writePrefs(pool, 'muse-7', { recent: [{ href: '#a', title: 'A' }] });
    expect((await prefs.readPrefs(pool, 'hank')).pins).toEqual([{ href: '#tasks', title: 'T' }]);
    expect((await prefs.readPrefs(pool, 'hank')).recent).toEqual([]);
    expect((await prefs.readPrefs(pool, 'muse-7')).recent).toEqual([{ href: '#a', title: 'A' }]);
    // Partial write keeps the other list.
    await prefs.writePrefs(pool, 'hank', { recent: [{ href: '#b', title: 'B' }] });
    expect((await prefs.readPrefs(pool, 'hank')).pins).toEqual([{ href: '#tasks', title: 'T' }]);
  });
});
