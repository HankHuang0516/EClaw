'use strict';
// 中樞共用的 res.set 包裝：兩種寫法都要能用（警示圖片／影片／任務附件用物件寫法）。
const express = require('express');
const request = require('supertest');
const { mergeSetCookie } = require('../../aihankapps-hub-app1420');

function app(work) {
    const a = express();
    a.use((_req, res, next) => { mergeSetCookie(res); next(); });
    a.get('/', work);
    return a;
}

describe('hub res.set wrapper', () => {
    test('object form sends binary with every header', async () => {
        const body = Buffer.from([1, 2, 3, 4]);
        const r = await request(app((_req, res) => {
            res.set({ 'Content-Type': 'image/webp', 'X-Content-Type-Options': 'nosniff',
                'Cache-Control': 'private, no-store', 'Content-Length': body.length });
            return res.send(body);
        })).get('/');
        expect(r.status).toBe(200);
        expect(r.headers['content-type']).toMatch(/^image\/webp/);
        expect(r.headers['x-content-type-options']).toBe('nosniff');
        expect(r.headers['cache-control']).toBe('private, no-store');
        expect(r.headers['content-length']).toBe('4');
        expect(Buffer.compare(r.body, body)).toBe(0);
    });
    test('cookies from both forms are merged, other headers overwrite', async () => {
        const r = await request(app((_req, res) => {
            res.set('Set-Cookie', 'a=1');
            res.set({ 'Set-Cookie': ['b=2', 'c=3'], 'X-T': 'old' });
            res.set('X-T', 'new').json({ ok: true });
        })).get('/');
        expect(r.headers['set-cookie']).toEqual(['a=1', 'b=2', 'c=3']);
        expect(r.headers['x-t']).toBe('new');
    });
});
