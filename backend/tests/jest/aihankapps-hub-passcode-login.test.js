'use strict';
/* 看板 #121: passcode login session, boundaries and audit (synthetic secret/passcodes only). */
const express = require('express');
const supertest = require('supertest');
const mailbox = require('../../aihankapps-hub-mailbox');
const login = require('../../aihankapps-hub-passcode-login');
const SECRET = 'test-secret-for-passcode-login-0123456789';
const pass = id => mailbox.passcode(SECRET, id, '1');

function fakePool() {
    const rows = [];
    return { rows, query: async (sql, values) => {
        if (/INSERT INTO aihankapps_hub_audit_log/.test(sql)) {
            rows.push({ identity: values[0], action: values[1], result: values[2], source_hash: values[3], at: new Date() });
            return { rows: [] };
        }
        if (/FROM aihankapps_hub_audit_log/.test(sql)) return { rows: [...rows].reverse() };
        return { rows: [] };
    } };
}
function app(pool, now) {
    const a = express();
    const mod = login.create({ getPool: () => pool, secret: SECRET, now });
    mod.mount(a);
    a.use((req, res, next) => {
        const id = mod.identityOf(req);
        if (id && login.isForbiddenForPasscode(req.path, req.method)) return res.status(403).json({ success: false, identity: id });
        return next();
    });
    a.get('/data', (req, res) => {
        const id = mod.identityOf(req);
        return id ? res.json({ success: true, identity: id }) : res.status(401).json({ success: false });
    });
    a.post('/mailbox/enroll-codes', (req, res) => res.json({ success: true }));
    a.post('/seat/switch', (req, res) => res.json({ success: true }));
    return a;
}
const cookieOf = res => (res.headers['set-cookie'] || []).join(';').split(';')[0];

describe('passcode login (#121)', () => {
    test('correct passcode logs in with secure cookie and identifiable identity; wrong/revoked get same 401', async () => {
        const pool = fakePool(), a = app(pool);
        const ok = await supertest(a).post('/passcode/login').send({ passcode: pass('muse-9') });
        expect(ok.status).toBe(200); expect(ok.body.identity).toBe('muse-9');
        const setCookie = (ok.headers['set-cookie'] || []).join(';');
        expect(setCookie).toMatch(/HttpOnly/); expect(setCookie).toMatch(/Secure/); expect(setCookie).toMatch(/SameSite=Strict/);
        const cookie = cookieOf(ok);
        const me = await supertest(a).get('/passcode/me').set('Cookie', cookie);
        expect(me.body).toMatchObject({ success: true, identity: 'muse-9' });
        const data = await supertest(a).get('/data').set('Cookie', cookie);
        expect(data.body.identity).toBe('muse-9');
        for (const bad of ['wrong', pass('muse-9') + 'x', '']) {
            const r = await supertest(a).post('/passcode/login').send({ passcode: bad });
            expect(r.status).toBe(401); expect(r.body.error).toBe('Invalid passcode');
        }
        // audit has success+failure, never the passcode
        expect(pool.rows.map(r => r.action + ':' + r.result)).toContain('passcode_login:success');
        expect(pool.rows.map(r => r.action + ':' + r.result)).toContain('passcode_login:failure');
        expect(JSON.stringify(pool.rows)).not.toContain(pass('muse-9'));
    });
    test('forbidden routes blocked for session; logout revokes; expiry rejects', async () => {
        const pool = fakePool(); let t = Date.now();
        const a = app(pool, () => t);
        const ok = await supertest(a).post('/passcode/login').send({ passcode: pass('muse-12') });
        const cookie = cookieOf(ok);
        expect((await supertest(a).post('/mailbox/enroll-codes').set('Cookie', cookie).send({ id: 'muse-1' })).status).toBe(403);
        expect((await supertest(a).post('/seat/switch').set('Cookie', cookie).send({})).status).toBe(403);
        expect((await supertest(a).post('/passcode/logout').set('Cookie', cookie)).status).toBe(200);
        expect((await supertest(a).get('/passcode/me').set('Cookie', cookie)).status).toBe(401);
        const ok2 = await supertest(a).post('/passcode/login').send({ passcode: pass('muse-12') });
        t += login.TTL_MS + 1000;
        expect((await supertest(a).get('/passcode/me').set('Cookie', cookieOf(ok2))).status).toBe(401);
    });
    test('failed logins are rate limited', async () => {
        const a = app(fakePool());
        let last;
        for (let i = 0; i <= login.FAIL_MAX; i++) last = await supertest(a).post('/passcode/login').send({ passcode: 'nope' });
        expect(last.status).toBe(429);
    });
    test('cross-origin login/logout refused (CSRF basics)', async () => {
        const a = app(fakePool());
        const r = await supertest(a).post('/passcode/login').set('Origin', 'https://evil.example').send({ passcode: pass('muse-9') });
        expect(r.status).toBe(403);
    });
    test('Hank-only writes stay closed to a passcode session; reading them stays open (Mac review)', () => {
        for (const [method, path] of [['POST', '/acks'], ['DELETE', '/acks/some-ref'], ['POST', '/mutes'], ['DELETE', '/mutes/x'],
            ['POST', '/qa/timehut/comments'], ['POST', '/stray-map/review/photos/1/decision'], ['POST', '/stray-map/review/appeals/2/decision'],
            ['post', '/stray-map/review/reports/3/decision'], ['GET', '/seat'], ['POST', '/mailbox/enroll-codes']]) {
            expect([method, path, login.isForbiddenForPasscode(path, method)]).toEqual([method, path, true]);
        }
        for (const [method, path] of [['GET', '/data'], ['GET', '/alerts'], ['GET', '/stray-map/review/photos'], ['HEAD', '/acks'], ['POST', '/tasks/1/note']]) {
            expect([method, path, login.isForbiddenForPasscode(path, method)]).toEqual([method, path, false]);
        }
    });
});
