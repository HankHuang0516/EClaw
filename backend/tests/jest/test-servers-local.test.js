/** Whatever way a test opens a server on a free port, only this computer's own address answers. See helpers/env-setup.js. */
const http = require('http');
const express = require('express');
const request = require('supertest');

const app = () => express().use((req, res) => res.json({ at: req.socket.server.address().address }));

test.each([
    ['listen(0)', s => s.listen(0)],
    ['listen({ port: 0 })', s => s.listen({ port: 0 })],
    ["listen(0, '0.0.0.0')", s => s.listen(0, '0.0.0.0')],
    ["listen(0, '::')", s => s.listen(0, '::')],
])('%s', async (name, listen) => {
    const server = http.createServer();
    await new Promise((resolve, reject) => { server.on('listening', resolve).on('error', reject); listen(server); });
    expect(server.address().address).toBe('127.0.0.1');
    await new Promise(resolve => server.close(resolve));
});

test('request(app)', async () => {
    expect((await request(app()).get('/')).body.at).toBe('127.0.0.1');
});

test('an address a test names itself stays', async () => {
    const server = http.createServer();
    const opened = await new Promise(resolve => server.on('listening', () => resolve(true)).on('error', () => resolve(false)).listen(0, '::1'));
    if (opened) expect(server.address().address).toBe('::1');
    await new Promise(resolve => server.close(resolve));
});
