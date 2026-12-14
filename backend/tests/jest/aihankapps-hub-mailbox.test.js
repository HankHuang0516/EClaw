/* global describe, test, expect, jest */
'use strict';
/**
* 中樞信箱 (hub mailbox, 派工 #25): passcode identity, type permissions, sensitive content, rate limit, own-mail-only,
* and the read-only duet-ro identity. Everything here is synthetic; the secret is a fake.
*/
const express = require('express');
const request = require('./helpers/local-supertest');
const mailbox = require('../../aihankapps-hub-mailbox');

const SECRET = 'fake-jwt-secret-for-mailbox-tests-0123456789';
const API = '/api/aihankapps/hub/mailbox';
const pass = id => mailbox.passcode(SECRET, id, '1');
const auth = id => ({ Authorization: 'Bearer ' + pass(id)});

// An in-memory stand-in for the one table, answering the module's four statement shapes.
function fakePool() {
const rows = [];
let nextId = 1;
const pool = { rows};
pool.query = async (sql, values = []) => {
if (/^CREATE/.test(sql.trim())) return { rows: []};
if (sql.includes('SELECT COUNT(*)')) {
const [from, since] = values;
return { rows: [{ n: rows.filter(r => r.from_id === from && r.created_at >= since).length}]};
}
if (sql.includes('INSERT INTO aihankapps_hub_messages')) {
const [from_id, to_id, type, re, urgent, body] = values;
const row = { id: nextId++, from_id, to_id, type, re, urgent, body, created_at: new Date(), read_at: null};
rows.push(row);
return { rows: [{ id: row.id, created_at: row.created_at}]};
}
if (sql.includes('UPDATE aihankapps_hub_messages')) {
const [id, to] = values;
const row = rows.find(r => r.id === id && r.to_id === to);
if (!row) return { rows: []};
if (!row.read_at) row.read_at = new Date();
return { rows: [{ id: row.id, read_at: row.read_at}]};
}
if (sql.includes('FROM aihankapps_hub_messages')) {
const [to, sinceId, sinceAt, limit] = values;
return { rows: rows.filter(r => (to === null || r.to_id === to) && r.id > sinceId && r.created_at > sinceAt).slice(0, limit)};
}
throw new Error('unexpected SQL: ' + sql);
};
return pool;
}

async function appWith(options = {}) {
const pool = options.pool || fakePool();
const app = express();
const router = express.Router();
mailbox.mount(router, {
getPool: () => pool,
secret: Object.hasOwn(options, 'secret')? options.secret: SECRET,
isAdmin: async req => req.get('x-test-admin') === '1',
version: '1',
disabled: options.disabled || new Set(),
log: { log: jest.fn(), error: jest.fn()},
});
app.use('/api/aihankapps/hub', router);
return { client: await request(app), pool};
}
const send = (client, id, body) => client.post(API).set(auth(id)).send(body);

describe('identity: passcodes derived from the server secret', () => {
test('each identity has its own passcode; the version changes every one', () => {
const codes = mailbox.IDENTITIES.map(id => pass(id));
expect(new Set(codes).size).toBe(mailbox.IDENTITIES.length);
expect(mailbox.IDENTITIES).toContain('console');
expect(mailbox.IDENTITIES).toContain('duet-ro');
expect(mailbox.passcode(SECRET, 'muse-4', '2')).not.toBe(pass('muse-4'));
expect(mailbox.passcode('short', 'muse-4', '1')).toBeNull();
expect(mailbox.passcode(SECRET, 'nobody', '1')).toBeNull();
});
test('identify answers the owner, refuses fakes, other versions and disabled ids', () => {
expect(mailbox.identify(SECRET, pass('muse-4'), { version: '1', disabled: new Set()})).toBe('muse-4');
expect(mailbox.identify(SECRET, pass('duet-ro'), { version: '1', disabled: new Set()})).toBe('duet-ro');
expect(mailbox.identify(SECRET, 'not-a-passcode', { version: '1', disabled: new Set()})).toBeNull();
expect(mailbox.identify(SECRET, mailbox.passcode(SECRET, 'muse-4', '2'), { version: '1', disabled: new Set()})).toBeNull();
expect(mailbox.identify(SECRET, pass('muse-4'), { version: '1', disabled: new Set(['muse-4'])})).toBeNull();
expect(mailbox.identify(SECRET, null, { version: '1', disabled: new Set()})).toBeNull();
});
test('version and disabled list come from the environment', () => {
expect(mailbox.versionOf({})).toBe('1');
expect(mailbox.versionOf({ AIHANKAPPS_HUB_MAILBOX_VERSION: '3'})).toBe('3');
expect(mailbox.versionOf({ AIHANKAPPS_HUB_MAILBOX_VERSION: 'x'})).toBe('1');
expect([...mailbox.disabledOf({ AIHANKAPPS_HUB_MAILBOX_DISABLED: 'muse-2, dot'})]).toEqual(['muse-2', 'dot']);
});
});

describe('sending: who may send what', () => {
test('commander dispatches; a muse reports back and reads only its own mail', async () => {
const { client} = await appWith();
const sent = await send(client, 'commander', { to: 'muse-4', type: 'dispatch', re: '#25', urgent: true, body: '請做中樞信箱第一版'}).expect(200);
expect(sent.body.message).toMatchObject({ id: 1, from: 'commander', to: 'muse-4', type: 'dispatch', re: '#25', urgent: true});
await send(client, 'muse-4', { to: 'commander', type: 'report', body: '開始'}).expect(200);

const mine = await client.get(API).set(auth('muse-4')).expect(200);
expect(mine.body.as).toBe('muse-4');
expect(mine.body.messages).toHaveLength(1);
expect(mine.body.messages[0]).toMatchObject({ from: 'commander', type: 'dispatch', body: '請做中樞信箱第一版', readAt: null});
const theirs = await client.get(API).set(auth('commander')).expect(200);
expect(theirs.body.messages.map(m => m.type)).toEqual(['report']);
const none = await client.get(API).set(auth('muse-5')).expect(200);
expect(none.body.messages).toEqual([]);
const since = await client.get(API + '?since=1').set(auth('muse-4')).expect(200);
expect(since.body.messages).toEqual([]);
});
test('impersonation is refused: fake passcode, no passcode, a from field, a disabled id', async () => {
const { client} = await appWith({ disabled: new Set(['muse-9'])});
await client.post(API).set({ Authorization: 'Bearer forged'}).send({ to: 'muse-4', type: 'info', body: 'x'}).expect(401);
await client.post(API).send({ to: 'muse-4', type: 'info', body: 'x'}).expect(401);
await send(client, 'muse-4', { from: 'commander', to: 'muse-5', type: 'info', body: 'x'}).expect(400);
const disabled = await send(client, 'muse-9', { to: 'muse-4', type: 'info', body: 'x'}).expect(401);
expect(disabled.body.error).toBe('MAILBOX_UNAUTHORIZED');
});
test('type permissions: dispatch, authorization, muse to muse', async () => {
const { client, pool} = await appWith();
await send(client, 'muse-4', { to: 'muse-5', type: 'dispatch', body: 'x'}).expect(403);
await send(client, 'console', { to: 'muse-4', type: 'dispatch', body: 'x'}).expect(403);
await send(client, 'commander', { to: 'muse-4', type: 'authorization', body: 'x'}).expect(403);
await send(client, 'muse-4', { to: 'muse-5', type: 'report', body: 'x'}).expect(403);
await send(client, 'muse-4', { to: 'muse-5', type: 'handover', body: '交接給你'}).expect(200);
await send(client, 'muse-4', { to: 'dot', type: 'question', body: '在嗎'}).expect(200);
await send(client, 'console', { to: 'commander', type: 'info', body: '總站訊息'}).expect(200);
await send(client, 'muse-4', { to: 'muse-5', type: 'memo', body: 'x'}).expect(400);
await send(client, 'muse-4', { to: 'nobody', type: 'info', body: 'x'}).expect(400);
expect(pool.rows).toHaveLength(3);
});
test('the administrator writes authorization verbatim from hank, and nothing else', async () => {
const { client, pool} = await appWith();
const words = '同意執行 EClaw 的程式碼，照派工 #25 做。';
await client.post(API).set({ 'x-test-admin': '1'}).send({ to: 'muse-4', type: 'authorization', body: words}).expect(200);
expect(pool.rows[0]).toMatchObject({ from_id: 'hank', to_id: 'muse-4', type: 'authorization', body: words});
await client.post(API).set({ 'x-test-admin': '1'}).send({ to: 'muse-4', type: 'dispatch', body: 'x'}).expect(403);
const all = await client.get(API).set({ 'x-test-admin': '1'}).expect(200);
expect(all.body.as).toBe('hank');
expect(all.body.messages).toHaveLength(1);
});
test('body limits and sensitive content are refused', async () => {
const { client} = await appWith();
await send(client, 'muse-4', { to: 'commander', type: 'report', body: '字'.repeat(4001)}).expect(400);
await send(client, 'muse-4', { to: 'commander', type: 'report', body: ' '}).expect(400);
const key = await send(client, 'muse-4', { to: 'commander', type: 'report', body: '金鑰 ' + 'a'.repeat(48)}).expect(400);
expect(key.body.error).toBe('MAILBOX_SENSITIVE');
await send(client, 'muse-4', { to: 'commander', type: 'report', body: '打 0912-345-678'}).expect(400);
await send(client, 'muse-4', { to: 'commander', type: 'report', body: '字'.repeat(4000)}).expect(200);
});
test('the 61st message in an hour is refused', async () => {
const { client} = await appWith();
for (let i = 0; i < mailbox.PER_HOUR; i++) {
await send(client, 'muse-4', { to: 'commander', type: 'info', body: '第 ' + (i + 1) + ' 則'}).expect(200);
}
const over = await send(client, 'muse-4', { to: 'commander', type: 'info', body: '第 61 則'}).expect(429);
expect(over.body.error).toBe('MAILBOX_RATE_LIMIT');
await send(client, 'muse-5', { to: 'commander', type: 'info', body: '別人不受影響'}).expect(200);
});
});

describe('reading and marking read', () => {
test('only the recipient marks read; others get a plain not-found', async () => {
const { client} = await appWith();
await send(client, 'commander', { to: 'muse-4', type: 'dispatch', body: '做事'}).expect(200);
await client.post(API + '/1/read').set(auth('muse-5')).expect(404);
const read = await client.post(API + '/1/read').set(auth('muse-4')).expect(200);
expect(read.body.readAt).toBeGreaterThan(0);
await client.post(API + '/1/read').set(auth('muse-4')).expect(200); // again is fine, keeps the first time
const mine = await client.get(API).set(auth('muse-4')).expect(200);
expect(mine.body.messages[0].readAt).toBe(read.body.readAt);
});
test('duet-ro reads everything, sends nothing, marks nothing', async () => {
const { client} = await appWith();
await send(client, 'commander', { to: 'muse-4', type: 'dispatch', body: '做事'}).expect(200);
await send(client, 'muse-4', { to: 'commander', type: 'done', body: '做完了'}).expect(200);
const all = await client.get(API).set(auth('duet-ro')).expect(200);
expect(all.body.as).toBe('duet-ro');
expect(all.body.messages.map(m => m.id)).toEqual([1, 2]);
const refused = await send(client, 'duet-ro', { to: 'muse-4', type: 'info', body: 'x'}).expect(403);
expect(refused.body.error).toBe('MAILBOX_READ_ONLY');
await client.post(API + '/1/read').set(auth('duet-ro')).expect(403);
});
test('without a usable secret the mailbox is not connected', async () => {
const { client} = await appWith({ secret: 'short'});
await client.get(API).set(auth('muse-4')).expect(503);
});
});
