const { callerName, oncePer } = require('../../lib/caller-name');

describe('callerName', () => {
    test('keeps the program name and short version', () => {
        expect(callerName('python-requests/2.31.0')).toBe('python-requests/2.31.0');
    });
    test('drops ids, addresses, links and long digit runs, then cuts to 40 characters', () => {
        const name = callerName('bot/1.2 (+https://a.example/x; me@a.example) id=1234567890 3f2504e0-4f89-11d3-9a0c-0305e82c3301 10.1.2.3 ' + 'x'.repeat(80));
        expect(name.startsWith('bot/1.2')).toBe(true);
        expect(name).not.toMatch(/\d{4,}|@|https?:|3f2504e0|10\.1\.2\.3/);
        expect(name.length).toBeLessThanOrEqual(40);
    });
    test('has a fallback for missing or non-ASCII names', () => {
        expect(callerName(undefined)).toBe('unknown');
        expect(callerName('\u6e2c\u8a66\n')).toBe('unknown');
    });
});

describe('oncePer', () => {
    test('says yes once per key per interval', () => {
        const due = oncePer(1000);
        expect([due('a', 0), due('a', 999), due('b', 999), due('a', 1000)]).toEqual([true, false, true, true]);
    });
    test('never remembers more keys than the limit', () => {
        const due = oncePer(1000, 2);
        expect([due('a', 0), due('b', 0), due('c', 1), due('c', 1000)]).toEqual([true, true, false, true]);
    });
});
