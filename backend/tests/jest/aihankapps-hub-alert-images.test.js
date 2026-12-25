/* global describe, test, expect, jest */
'use strict';
// 警示直接掛圖（12/21 Hank #350）：圖掛在警示自己名下，規則沿用看板附件。Synthetic: in-memory pool, no network.
const express = require('express');
const request = require('./helpers/local-supertest');
const images = require('../../aihankapps-hub-alert-images');
const mailbox = require('../../aihankapps-hub-mailbox');

const SECRET = 'fake-only-secret-for-alert-images-in-tests';
const API = '/api/aihankapps/hub/alert-images/';
const ORIGIN = 'https://eclawbot.com';
const bearer = actor => ({ Authorization: 'Bearer ' + mailbox.passcode(SECRET, actor, '1') });
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 fake')]);

// Notes (the alerts) and stored images; answers only the statements the module sends.
function fakePool(notes = {}) {
    const rows = [];
    let next = 1;
    const run = async (sql, values = []) => {
        if (/^\s*(CREATE|BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [] };
        if (sql.includes('to_regclass')) return { rows: [{ t: 'aihankapps_hub_alert_images' }] };
        if (sql.includes('FROM aihankapps_hub_notes')) return { rows: notes[values[0]] ? [{ ref: values[0], state: notes[values[0]] }] : [] };
        if (sql.includes('COUNT(*)')) {
            const mine = rows.filter(r => r.ref === values[0]);
            return { rows: [{ n: mine.length, total: mine.reduce((s, r) => s + r.size, 0) }] };
        }
        if (sql.includes('INSERT INTO aihankapps_hub_alert_images')) {
            const [ref, filename, mime, size, data, by] = values;
            const row = { id: next++, ref, filename, mime, size, data, uploaded_by: by, created_at: new Date(Date.UTC(2026, 11, 21, 3, 0)) };
            rows.push(row);
            return { rows: [row] };
        }
        if (sql.includes('ANY($1::text[])')) return { rows: rows.filter(r => values[0].includes(r.ref)) };
        if (sql.includes('AND id = $2')) return { rows: rows.filter(r => r.ref === values[0] && r.id === values[1]) };
        if (sql.includes('FROM aihankapps_hub_alert_images WHERE ref = $1')) return { rows: rows.filter(r => r.ref === values[0]) };
        throw new Error('unexpected statement ' + sql.slice(0, 60));
    };
    return { rows, query: run, connect: async () => ({ query: run, release: () => {} }) };
}
async function setup(notes) {
    const pool = fakePool(notes);
    const app = express(), router = express.Router();
    images.mount(router, { getPool: () => pool, secret: SECRET, version: '1', disabled: new Set(), log: { error: jest.fn() },
        isAdmin: async req => req.get('x-test-admin') === '1' && (['GET', 'HEAD'].includes(req.method) || req.get('origin') === ORIGIN) });
    app.use(express.json());   // like backend/index.js: a global JSON parser ahead of the hub router
    app.use('/api/aihankapps/hub', router);
    return { client: await request(app), pool };
}
const upload = (client, ref, actor, { bytes = PNG, type = 'image/png', name = 'before.png' } = {}) =>
    client.post(API + encodeURIComponent(ref) + '?filename=' + encodeURIComponent(name)).set(bearer(actor)).set('Content-Type', type).send(bytes);

describe('alert images: agents hang images on the alert itself', () => {
    test('a muse attaches before/after to an open alert; anyone signed in lists them and fetches the original', async () => {
        const { client } = await setup({ 'human-card748-uiux': 'human' });
        const a = await upload(client, 'human-card748-uiux', 'muse-24');
        expect(a.status).toBe(201);
        expect(a.body.image).toMatchObject({ id: 1, ref: 'human-card748-uiux', uploadedBy: 'muse-24', url: API + 'human-card748-uiux/1' });
        expect((await upload(client, 'human-card748-uiux', 'commander', { bytes: WEBP, type: 'image/webp', name: 'after.webp' })).status).toBe(201);
        const list = await client.get(API + 'human-card748-uiux').set(bearer('duet-ro'));
        expect(list.status).toBe(200);
        expect(list.body.images.map(i => [i.id, i.uploadedBy])).toEqual([[1, 'muse-24'], [2, 'commander']]);
        const original = await client.get(API + 'human-card748-uiux/2').set(bearer('console'));
        expect(original.status).toBe(200);
        expect(original.headers['content-type']).toBe('image/webp');
        expect(original.headers['x-content-type-options']).toBe('nosniff');
        expect(Buffer.from(original.body).equals(WEBP)).toBe(true);
        // Hank's page loads the thumbnails with his session, like card attachments
        expect((await client.get(API + 'human-card748-uiux/1').set({ 'x-test-admin': '1' })).status).toBe(200);
    });

    test('refused: no login, read-only identity, unknown or closed alert, not an image, bad id', async () => {
        const { client, pool } = await setup({ 'human-open': 'human', 'human-closed': 'done' });
        expect((await client.get(API + 'human-open')).status).toBe(401);
        expect((await upload(client, 'human-open', 'duet-ro')).body.error).toBe('ALERT_FORBIDDEN');
        expect((await upload(client, 'human-nope', 'muse-1')).body.error).toBe('ALERT_NOT_FOUND');
        expect((await upload(client, 'human-closed', 'muse-1')).body.error).toBe('ALERT_CLOSED');
        const html = await upload(client, 'human-open', 'muse-1', { bytes: Buffer.from('<html>'), name: 'x.png' });
        expect([html.status, html.body.error]).toEqual([400, 'TASK_ATTACHMENT_TYPE']);
        expect((await upload(client, 'has space', 'muse-1')).status).toBe(400);
        expect((await client.get(API + 'human-open/abc').set(bearer('muse-1'))).status).toBe(404);
        expect(pool.rows).toHaveLength(0);
    });

    test('at most 12 images on one alert (the card attachment rules decide type and size)', async () => {
        const { client } = await setup({ 'human-many': 'human' });
        for (let i = 0; i < images.MAX_COUNT; i++) expect((await upload(client, 'human-many', 'muse-2')).status).toBe(201);
        const over = await upload(client, 'human-many', 'muse-2');
        expect([over.status, over.body.error, over.body.detail.limit]).toEqual([409, 'ALERT_IMAGE_LIMIT', images.MAX_COUNT]);
    });

    test('imagesByRef: grouped per alert for the page; no table yet means no images (old alerts unchanged)', async () => {
        const pool = fakePool({ 'human-a': 'human' });
        await images.addImage(pool, 'human-a', 'muse-3', { filename: 'a.png', mime: 'image/png', data: PNG });
        const by = await images.imagesByRef(pool.query, ['human-a', 'human-b']);
        expect(Object.keys(by)).toEqual(['human-a']);
        expect(by['human-a'][0]).toMatchObject({ id: 1, filename: expect.stringMatching(/^a\.(png|webp)$/), url: API + 'human-a/1' });
        expect(await images.imagesByRef(async () => ({ rows: [{ t: null }] }), ['human-a'])).toEqual({});
        expect(await images.imagesByRef(async () => ({ rows: [] }), ['human-a'])).toEqual({});
        expect(await images.imagesByRef(pool.query, [])).toEqual({});
    });
});
