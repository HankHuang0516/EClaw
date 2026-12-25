const express = require('express');
const request = require('./helpers/local-supertest');
const fs = require('fs');
const path = require('path');
const mailbox = require('../../aihankapps-hub-mailbox');
const secrets = require('../../aihankapps-hub-secrets');

const SECRET = 'unit-test-secret-unit-test-secret-0123456789';
const pass = id => mailbox.passcode(SECRET, id, '1');

async function build(env, options = {}) {
    const lines = [];
    const log = { log: line => lines.push(line), error: line => lines.push(line) };
    const app = express();
    const router = express.Router();
    secrets.mount(router, { secret: SECRET, version: '1', disabled: options.disabled || new Set(), env, log, now: options.now || (() => 1798000000000) });
    app.use('/api/aihankapps/hub', router);
    return { client: await request(app), lines };
}
const ENV = () => ({ hank_muse_test: 'hello', hank_muse_empty: '', JWT_SECRET: 'never', DATABASE_URL: 'never', HANK_MUSE_UPPER: 'never', hank_other: 'never' });
const get = (client, url, id) => client.get('/api/aihankapps/hub/secrets' + url).set('Authorization', 'Bearer ' + pass(id));

describe('hub secrets read', () => {
    test('a passcode reads one hank_muse_ value, never cached', async () => {
        const { client, lines } = await build(ENV());
        const res = await get(client, '/hank_muse_test', 'muse-3');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, name: 'hank_muse_test', value: 'hello' });
        expect(res.headers['cache-control']).toBe('no-store');
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('secrets read: muse-3 GET hank_muse_test 200');
        expect(lines.join('\n')).not.toContain('hello');
    });
    test('the list gives names only', async () => {
        const { client } = await build(ENV());
        const res = await get(client, '', 'dot');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, prefix: 'hank_muse_', names: ['hank_muse_test'] });
        expect(JSON.stringify(res.body)).not.toContain('hello');
    });
    test('no other variable can be reached', async () => {
        const { client } = await build(ENV());
        for (const name of ['JWT_SECRET', 'DATABASE_URL', 'HANK_MUSE_UPPER', 'hank_other', 'hank_muse_', 'hank_muse_a-b', 'hank_muse_' + 'a'.repeat(55), '__proto__', 'constructor']) {
            const res = await get(client, '/' + encodeURIComponent(name), 'muse-1');
            expect([name, res.status, res.body.error]).toEqual([name, 400, 'SECRETS_NAME']);
            expect(JSON.stringify(res.body)).not.toContain('never');
        }
        expect(secrets.valueOf(ENV(), 'JWT_SECRET')).toBeNull();
        expect(secrets.valueOf(Object.create({ hank_muse_inherited: 'x' }), 'hank_muse_inherited')).toBeNull();
    });
    test('not set and empty are 404', async () => {
        const { client } = await build(ENV());
        expect((await get(client, '/hank_muse_missing', 'muse-1')).body).toEqual({ success: false, error: 'SECRETS_NOT_SET' });
        expect((await get(client, '/hank_muse_empty', 'muse-1')).status).toBe(404);
    });
    test('card values only for muse-1 and muse-10; every other name for all', async () => {
        const env = { hank_muse_card1: 'c-one', hank_muse_card3: 'c-three', hank_muse_my_card: 'c-my', hank_muse_mail: 'm-ail' };
        const { client, lines } = await build(env);
        for (const id of ['muse-1', 'muse-10']) {
            expect((await get(client, '/hank_muse_card1', id)).body).toEqual({ success: true, name: 'hank_muse_card1', value: 'c-one' });
            expect((await get(client, '', id)).body.names).toEqual(['hank_muse_card1', 'hank_muse_card3', 'hank_muse_mail', 'hank_muse_my_card']);
        }
        for (const id of ['muse-2', 'muse-11', 'muse-50', 'dot', 'commander', 'console']) {
            for (const name of ['hank_muse_card1', 'hank_muse_card3', 'hank_muse_my_card', 'hank_muse_card_not_set']) {
                const res = await get(client, '/' + name, id);
                expect([id, name, res.status, res.body]).toEqual([id, name, 403, { success: false, error: 'SECRETS_NOT_ALLOWED' }]);
            }
            expect((await get(client, '', id)).body.names).toEqual(['hank_muse_mail']);
            expect((await get(client, '/hank_muse_mail', id)).body.value).toBe('m-ail');
        }
        expect((await client.head('/api/aihankapps/hub/secrets/hank_muse_card1').set('Authorization', 'Bearer ' + pass('muse-2'))).status).toBe(403);
        expect(lines.join('\n')).toContain('muse-2 GET hank_muse_card1 403');
        expect(lines.join('\n')).not.toMatch(/c-one|c-three|c-my|m-ail/);
    });
    test('who may read', async () => {
        const { client, lines } = await build(ENV(), { disabled: new Set(['muse-9']) });
        for (const id of ['muse-1', 'muse-50', 'dot', 'commander', 'console']) expect((await get(client, '/hank_muse_test', id)).status).toBe(200);
        expect((await get(client, '/hank_muse_test', 'duet-ro')).status).toBe(401);
        expect((await get(client, '/hank_muse_test', 'muse-9')).status).toBe(401);
        expect((await client.get('/api/aihankapps/hub/secrets/hank_muse_test')).body).toEqual({ success: false, error: 'SECRETS_UNAUTHORIZED' });
        expect((await client.get('/api/aihankapps/hub/secrets').set('Authorization', 'Bearer wrong')).status).toBe(401);
        expect((await client.get('/api/aihankapps/hub/secrets/hank_muse_test').set('Cookie', 'session=admin')).status).toBe(401);
        expect(lines.filter(line => line.includes(' 401 '))).toHaveLength(0);
    });
    test('read-only: other methods are refused', async () => {
        const { client } = await build(ENV());
        for (const method of ['post', 'put', 'patch', 'delete']) {
            const res = await client[method]('/api/aihankapps/hub/secrets/hank_muse_test').set('Authorization', 'Bearer ' + pass('muse-1')).send({ value: 'x' });
            expect([method, res.status, res.headers.allow]).toEqual([method, 405, 'GET, HEAD']);
        }
        expect((await client.post('/api/aihankapps/hub/secrets').set('Authorization', 'Bearer ' + pass('muse-1'))).status).toBe(405);
    });
    test('the switch turns it off', async () => {
        const env = { ...ENV(), AIHANKAPPS_HUB_SECRETS_DISABLED: '1' };
        const { client } = await build(env);
        expect((await get(client, '/hank_muse_test', 'muse-1')).body).toEqual({ success: false, error: 'SECRETS_DISABLED' });
        expect((await get(client, '', 'muse-1')).status).toBe(503);
        expect(secrets.namesOf(env)).toEqual(['hank_muse_test']);
    });
    test('30 reads a minute per identity', async () => {
        let at = 1798000000000;
        const { client } = await build(ENV(), { now: () => at });
        for (let i = 0; i < secrets.PER_MINUTE; i++) expect((await get(client, '/hank_muse_test', 'muse-2')).status).toBe(200);
        const over = await get(client, '/hank_muse_test', 'muse-2');
        expect([over.status, over.body.error, over.headers['retry-after']]).toEqual([429, 'SECRETS_RATE', '60']);
        expect((await get(client, '/hank_muse_test', 'muse-4')).status).toBe(200);
        at += 60001;
        expect((await get(client, '/hank_muse_test', 'muse-2')).status).toBe(200);
    });
    test('mounted before the same-origin gate, reading the real environment', () => {
        const source = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub.js'), 'utf8');
        expect(source.indexOf('hubSecrets.mount(api')).toBeGreaterThan(source.indexOf('hubRelay.mount(api'));
        expect(source.indexOf('hubSecrets.mount(api')).toBeLessThan(source.indexOf('api.use(sameOriginApi)'));
    });
});
