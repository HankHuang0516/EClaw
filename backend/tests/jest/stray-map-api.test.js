const { strayMapApi, DEFAULT } = require('../../lib/stray-map-api');

test('the Stray Map API address follows STRAY_MAP_API_URL and otherwise stays as it was', () => {
    expect(DEFAULT).toBe('https://straymap.eclawbot.com');
        expect(strayMapApi({})).toBe(DEFAULT);
    expect(strayMapApi({ STRAY_MAP_API_URL: 'https://api.example.org' })).toBe('https://api.example.org');
    expect(strayMapApi({ STRAY_MAP_API_URL: 'https://api.example.org/' })).toBe('https://api.example.org');
    for (const bad of ['', 'api.example.org', 'http://api.example.org', 'https://api.example.org/v1', 'https://a:b@api.example.org', 'https://api.example.org/?x=1']) {
        expect(strayMapApi({ STRAY_MAP_API_URL: bad })).toBe(DEFAULT);
    }
});
