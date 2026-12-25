'use strict';
// The sentences of the assistant's chat, and the allowance that shows one of them.
const express = require('express');
const request = require('supertest');
const { SAY, langOf, say } = require('../../ai-support-say');
const createAllowance = require('../../lib/api-allowance');

test('every language has every sentence, with the time where one belongs', () => {
    for (const [lang, words] of Object.entries(SAY)) {
        expect([lang, Object.keys(words)]).toEqual([lang, Object.keys(SAY.en)]);
        for (const [key, text] of Object.entries(words)) expect([lang, key, text.includes('{wait}')]).toEqual([lang, key, ['limit', 'full', 'last', 'fast'].includes(key)]);
        expect([lang, words.left.includes('{n}')]).toEqual([lang, true]);
        for (const ms of [20_000, 600_000, 7_200_000]) for (const key of ['limit', 'full']) expect(say(lang, key, ms)).toMatch(/\d/);
    }
    expect(say('zh-TW', 'fast', 41_200)).toMatch(/42 ?秒後再送/);
    expect(say('en', 'limit', 1_500_000)).toContain('again in 25 minutes');
    expect(say('xx', 'again')).toBe(SAY.en.again);
});
test.each([
    ['怎麼綁定？', {}, 'zh-TW'], ['バインドの方法は？', {}, 'ja'], ['연결 방법', {}, 'ko'], ['怎么绑定', { 'accept-language': 'zh-CN,zh;q=0.9' }, 'zh-CN'],
    ['how do I bind a bot?', { 'accept-language': 'zh-TW,en;q=0.8' }, 'zh-TW'], ['hi', { 'accept-language': 'xx, de-DE;q=0.5' }, 'de'],
    ['hi', { 'cf-ipcountry': 'TW' }, 'zh-TW'], ['how do I bind a new bot to it?', { 'cf-ipcountry': 'TW' }, 'en'], ['hi', {}, 'en'], [null, {}, 'en'],
])('%s %j → %s', (message, headers, lang) => { expect(langOf({ body: { message }, headers })).toBe(lang); });
test('the language the portal is shown in goes before the browser’s', () => {
    for (const message of ['hi', '？？？', '👍']) {
        expect(langOf({ body: { message, language: 'zh' }, headers: { 'accept-language': 'en-US', 'cf-ipcountry': 'US' } })).toBe('zh-TW');
        expect(langOf({ body: { message, history: [{ role: 'user', content: '你好' }, { role: 'user', content: 'ok' }] }, headers: {} })).toBe('zh-TW');
    }
    expect(langOf({ body: { message: 'hi', language: { x: 1 } }, headers: {} })).toBe('en');
});
test('no gap after a full-width comma', () => {
    expect(say('zh-TW', 'limit', 1_500_000)).toMatch(/^這段時間可以問的次數用完了，25 分鐘後就可以再問。/);
    expect(say('en', 'fast', 30_000)).not.toMatch(/ {2}/);
});
test('no body and no headers is still a language', () => { expect(langOf({})).toBe('en'); });

describe('the allowance', () => {
    const SECRET = 'synthetic-secret-a';
    let server;
    const from = (visitor, edge = '198.51.100.9') => ({ 'x-forwarded-for': `${visitor}, ${edge}` });
    const call = (headers = {}, query = {}) => request(server).get('/api/thing').set(headers).query(query);
    const ask = (headers = {}, body = {}) => request(server).post('/api/ai-support/chat/submit').set(headers).send({ message: '你好', ...body });
    const times = async (n, send) => { let last; for (let i = 0; i < n; i++) last = await send(i); return last; };
    beforeEach(async () => {
        const app = express();
        app.use(express.json());
        app.use('/api', ...createAllowance({
            devices: () => ({ phone: { deviceSecret: SECRET } }), skip: () => false,
            sessionOf: req => (req.headers['x-session'] ? { deviceId: req.headers['x-session'] } : undefined),
            agentOf: req => (req.headers.authorization === 'Bearer passcode' ? 'muse-1' : null),
        }));
        app.use((req, res) => res.json({ ok: true }));
        server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    });
    afterEach(() => new Promise(resolve => server.close(resolve)));

    test('visitors behind one edge do not use up each other’s, and each is one visitor whichever edge it comes through', async () => {
        await times(100, i => call(from('203.0.113.1', '198.51.100.' + (i % 5))));
        const over = await call(from('203.0.113.1'));
        expect(over.status).toBe(429);
        expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
        expect(over.body.message).toMatch(/again in \d+ (?:second|minute)/);
        expect((await call(from('203.0.113.2'))).status).toBe(200);
        // What stands further left is not looked at.
        expect((await call({ 'x-forwarded-for': '203.0.113.55, 203.0.113.1, 198.51.100.9' })).status).toBe(429);
        expect((await call({ ...from('203.0.113.1'), 'cf-connecting-ip': '203.0.113.56', 'x-real-ip': '203.0.113.56' })).status).toBe(429);
    });
    test('a proven device, a session and an agent each have their own; a device id alone does not', async () => {
        const at = from('203.0.113.3');
        await times(101, () => call(at));
        expect((await call(at, { deviceId: 'phone', deviceSecret: SECRET })).status).toBe(200);
        expect((await call({ ...at, 'x-session': 'web' })).status).toBe(200);
        expect((await call({ ...at, authorization: 'Bearer passcode' })).status).toBe(200);
        for (const query of [{ deviceId: 'phone' }, { deviceId: 'phone', deviceSecret: 'wrong' }, { deviceId: 'invented', deviceSecret: SECRET }, { deviceId: '__proto__', deviceSecret: SECRET }]) {
            expect((await call(at, query)).status).toBe(429);
        }
    });
    test('the person asking is not silenced by a program busy with the same device', async () => {
        const at = from('203.0.113.4'), own = { deviceId: 'phone', deviceSecret: SECRET };
        await times(101, () => call(at, own));
        expect((await call(at, own)).status).toBe(429);
        expect((await ask(at, own)).status).toBe(200);
    });
    test('an agent answering questions is not held up by its other calls', async () => {
        const at = { ...from('203.0.113.6'), authorization: 'Bearer passcode' };
        await times(101, () => call(at));
        expect((await call(at)).status).toBe(429);
        for (const path of ['/pending', '/next', '/jobs/1/answer']) expect((await request(server).post('/api/ai-helper/muse' + path).set(at)).status).toBe(200);
    });
    test('a refused question is answered in words the installed apps show', async () => {
        const at = from('203.0.113.5');
        await times(100, () => ask(at));
        const refused = await ask(at);
        expect(refused.status).toBe(403); // 401, 413, 429 and 503 make them print something else
        expect(refused.body).toMatchObject({ success: false, error: 'rate_limited' });
        expect(refused.body.message).toMatch(/^剛才送出的次數太多，.*後再送一次就可以。$/);
    });
});
