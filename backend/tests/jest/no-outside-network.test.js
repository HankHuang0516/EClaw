test('a unit test cannot reach an outside site, and fails at once instead of waiting', async () => {
    const started = Date.now();
    await expect(fetch('https://old.com/hook', { method: 'POST' })).rejects.toThrow('fetch failed');
    expect(Date.now() - started).toBeLessThan(1000);
});

test('a local server is still reachable', async () => {
    const server = require('http').createServer((req, res) => res.end('ok'));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const res = await fetch(`http://127.0.0.1:${server.address().port}/`);
    expect(await res.text()).toBe('ok');
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
});
