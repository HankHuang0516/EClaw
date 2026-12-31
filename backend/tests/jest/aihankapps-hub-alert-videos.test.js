/* global describe, test, expect, jest, beforeAll, afterAll, beforeEach */
'use strict';
// 警示直接播影片（看板 #1333，12/29 Hank：「把警示介面優化到能直接撥放示範影片我再逐一看+給評論」）。
// The clip is read out of the database piece by piece, so this runs on a real PostgreSQL: HUB_FILM_TEST_DATABASE_URL, a local
// throwaway database (CI: .github/workflows/hub-alert-film-ci.yml). All data here is made up.
const express = require('express');
const fs = require('fs');
const path = require('path');
const request = require('./helpers/local-supertest');
const videos = require('../../aihankapps-hub-alert-videos');
const inbox = require('../../aihankapps-hub-inbox');
const mailbox = require('../../aihankapps-hub-mailbox');

const SECRET = 'fake-only-secret-for-alert-videos-in-tests';
const API = '/api/aihankapps/hub/alert-videos/';
const FIXTURES = path.join(__dirname, '..', 'fixtures', 'hub');
const SMALL = fs.readFileSync(path.join(FIXTURES, 'alert-film.mp4')), COVER = fs.readFileSync(path.join(FIXTURES, 'alert-film.jpg'));
// a clip of a chosen size: the small one plus a padding box, still a whole mp4
const clip = size => { const free = Buffer.alloc(size - SMALL.length, 7); free.writeUInt32BE(free.length, 0); free.write('free', 4, 'latin1'); return Buffer.concat([SMALL, free]); };
const bearer = actor => ({ Authorization: 'Bearer ' + mailbox.passcode(SECRET, actor, '1') });
const ASK = '請選：A 可以發（影片和下面的貼文文字都照這樣）／B 要改（請在評論寫幾秒、哪裡）';

const url = process.env.HUB_FILM_TEST_DATABASE_URL;
(url ? describe : describe.skip)('警示裡的影片（真的 PostgreSQL）', () => {
    const { Pool } = require('pg');
    let pool, client, changed;
    beforeAll(async () => {
        const u = new URL(url);
        if (!['127.0.0.1', 'localhost'].includes(u.hostname) || !/^\/hub_film_test/.test(u.pathname)) throw new Error('only a local hub_film_test* database');
        pool = new Pool({ connectionString: url, max: 5 });
        await inbox.prepare(pool); await videos.prepare(pool);
    });
    afterAll(() => pool.end());
    const note = (ref, state = 'human', daysAgo = 0, text = '說明\n貼文文字：\n第一行\n第二行', ask = ASK) => pool.query(`INSERT INTO aihankapps_hub_notes (ref, state, title, note, ask, standalone, by_who, updated_at)
        VALUES ($1, $2, '期末考示範影片', $4, $5, TRUE, 'schedule', NOW() - $3 * INTERVAL '1 day')`, [ref, state, daysAgo, text, state === 'human' ? ask : null]);
    beforeEach(async () => {
        await pool.query('TRUNCATE aihankapps_hub_notes, aihankapps_hub_acks, aihankapps_hub_alert_videos');
        changed = jest.fn();
        const app = express(), router = express.Router();
        videos.mount(router, { getPool: () => pool, secret: SECRET, version: '1', disabled: new Set(), onChange: changed, log: { error: jest.fn() },
            isAdmin: async req => req.get('x-test-admin') === '1' });
        app.use(express.json());
        app.use('/api/aihankapps/hub', router);
        client = await request(app);
    });
    const send = (ref, { actor = 'commander', data = SMALL, type = 'video/mp4', q = '' } = {}) => client.post(API + ref + '?filename=film.mp4&width=360&height=640&seconds=8' + q).set(bearer(actor)).set('Content-Type', type).send(data);

    test('hung on the alert; signed-in readers see it on the page data and get the whole clip', async () => {
        await note('human-film-3');
        const up = await send('human-film-3');
        expect(up.status).toBe(201);
        expect(up.body.video).toMatchObject({ ref: 'human-film-3', width: 360, height: 640, seconds: 8, poster: null, uploadedBy: 'commander' });
        const link = up.body.video.url;
        const cover = await client.post(link + '/poster?filename=c.jpg').set(bearer('commander')).set('Content-Type', 'image/jpeg').send(COVER);
        expect([cover.status, cover.body.video.poster]).toEqual([201, link + '/poster']);
        expect(changed).toHaveBeenCalledTimes(2);
        const got = await client.get(link).set({ 'x-test-admin': '1' }).buffer(true).parse((res, done) => { const all = []; res.on('data', d => all.push(d)); res.on('end', () => done(null, Buffer.concat(all))); });
        expect([got.status, got.headers['content-type'], got.headers['accept-ranges'], got.headers['cache-control'], got.headers['x-content-type-options']]).toEqual([200, 'video/mp4', 'bytes', 'private, no-store', 'nosniff']);
        expect(got.body.equals(SMALL)).toBe(true);
        const pic = await client.get(link + '/poster').set({ 'x-test-admin': '1' });
        expect([pic.status, /^image\//.test(pic.headers['content-type'])]).toEqual([200, true]);
        const read = await inbox.readInbox((sql, v) => pool.query(sql, v), { now: Date.now(), appIds: new Set() });
        expect(read.partial).not.toContain('aihankapps_hub_alert_videos');
        expect(read.alertVideos['human-film-3']).toEqual([expect.objectContaining({ url: link, poster: link + '/poster' })]);
        expect(read.notes[0].options).toEqual([{ key: 'A', text: '可以發（影片和下面的貼文文字都照這樣）' }, { key: 'B', text: '要改（請在評論寫幾秒、哪裡）' }]);
        expect(JSON.stringify(read).length).toBeLessThan(4000);   // the bytes stay behind their own link
    });

    test('phones ask in pieces: start, middle across a chunk, last bytes, past the end', async () => {
        await note('human-film-3');
        const data = clip(1400 * 1024), link = (await send('human-film-3', { data })).body.video.url;
        const part = async range => { const r = await client.get(link).set({ 'x-test-admin': '1', Range: range }).buffer(true).parse((res, done) => { const all = []; res.on('data', d => all.push(d)); res.on('end', () => done(null, Buffer.concat(all))); }); return [r.status, r.headers['content-range'], r.body]; };
        expect(await part('bytes=0-1')).toEqual([206, `bytes 0-1/${data.length}`, data.subarray(0, 2)]);
        const [status, range, body] = await part('bytes=500000-1200000');
        expect([status, range, body.equals(data.subarray(500000, 1200001))]).toEqual([206, `bytes 500000-1200000/${data.length}`, true]);
        expect((await part('bytes=-10'))[2].equals(data.subarray(-10))).toBe(true);
        expect((await part('bytes=99999999-')).slice(0, 2)).toEqual([416, `bytes */${data.length}`]);
    });

    test('without a passcode nothing comes out: list, clip, cover, upload', async () => {
        await note('human-film-3');
        const link = (await send('human-film-3')).body.video.url;
        for (const p of [API + 'human-film-3', link, link + '/poster']) {
            const r = await client.get(p);
            expect([r.status, r.body.error]).toEqual([401, 'ALERT_UNAUTHORIZED']);
            expect((await client.get(p).set('Authorization', 'Bearer ' + 'x'.repeat(43))).status).toBe(401);
        }
        expect((await client.post(API + 'human-film-3?filename=x.mp4').set('Content-Type', 'video/mp4').send(SMALL)).status).toBe(401);
        expect((await send('human-film-3', { actor: 'duet-ro' })).body.error).toBe('ALERT_FORBIDDEN');
        // the link of one alert does not open another alert's clip
        await note('human-film-4');
        expect((await client.get(link.replace('human-film-3', 'human-film-4')).set({ 'x-test-admin': '1' })).status).toBe(404);
    });

    test('refused: unknown or closed alert, not an mp4, cut short, over 6 MB, a second clip without replace', async () => {
        await note('human-film-3'); await note('human-done', 'done');
        expect((await send('human-nope')).body.error).toBe('ALERT_NOT_FOUND');
        expect((await send('human-done')).body.error).toBe('ALERT_CLOSED');
        expect((await send('human-film-3', { data: Buffer.from('<html>nope</html>') })).body.detail.reason).toBe('not_mp4');
        expect((await send('human-film-3', { data: SMALL.subarray(0, 9000) })).body.detail.reason).toBe('incomplete_mp4');
        const big = await send('human-film-3', { data: clip(6 * 1024 * 1024 + 1) });
        expect([big.status, big.body.error]).toEqual([413, 'TASK_ATTACHMENT_SIZE']);
        expect((await send('human-film-3', { data: clip(6 * 1024 * 1024) })).status).toBe(201);
        expect((await send('human-film-3')).body.error).toBe('ALERT_VIDEO_EXISTS');
        const next = await send('human-film-3', { q: '&replace=1' });
        expect([next.status, next.body.video.size]).toEqual([201, SMALL.length]);
        expect((await client.get(API + 'human-film-3').set(bearer('muse-9'))).body.videos).toHaveLength(1);
    });

    test('kept while the alert is open, cleared 7 days after it closes; a full store clears closed ones first and never an open one', async () => {
        for (const ref of ['open-old', 'closed-6', 'closed-8']) { await note(ref); await send(ref); }
        await pool.query("UPDATE aihankapps_hub_alert_videos SET created_at = NOW() - INTERVAL '90 days'");
        await pool.query("UPDATE aihankapps_hub_notes SET state = 'done', ask = NULL, updated_at = NOW() - INTERVAL '6 days' WHERE ref = 'closed-6'");
        await pool.query("UPDATE aihankapps_hub_notes SET state = 'done', ask = NULL, updated_at = NOW() - INTERVAL '8 days' WHERE ref = 'closed-8'");
        const left = async () => (await pool.query('SELECT ref FROM aihankapps_hub_alert_videos ORDER BY ref')).rows.map(r => r.ref);
        expect(await videos.sweep((sql, v) => pool.query(sql, v))).toBe(1);
        expect(await left()).toEqual(['closed-6', 'open-old']);
        await note('new-1'); await note('new-2');
        const add = ref => videos.addVideo(pool, ref, 'commander', { filename: 'a.mp4', data: SMALL, width: 360, height: 640, seconds: 8 }, { totalMax: SMALL.length * 2 });
        await add('new-1');
        expect(await left()).toEqual(['new-1', 'open-old']);
        await expect(add('new-2')).rejects.toMatchObject({ code: 'ALERT_VIDEO_FULL' });
        expect(await left()).toEqual(['new-1', 'open-old']);
    });

    test('his answer comes back whole: the choice, and the comment with its line breaks', async () => {
        await note('human-film-3'); await note('human-film-4');
        const read = async () => Object.fromEntries((await inbox.readInbox((sql, v) => pool.query(sql, v), { now: Date.now(), appIds: new Set() })).acks.map(a => [a.ref, a]));
        await inbox.setAck(pool, { ref: 'human-film-3', title: 't', plan: 'B，12 秒的字太小\n最後 QR code 再久一點' });
        await inbox.setAck(pool, { ref: 'human-film-4', title: 't', plan: '12 秒的字太小' });
        const acks = await read();
        expect(acks['human-film-3'].plan).toBe('B，12 秒的字太小\n最後 QR code 再久一點');
        expect(acks['human-film-3'].choice).toMatch(/^Hank 選 B＝要改/);
        expect([acks['human-film-4'].plan, acks['human-film-4'].choice]).toEqual(['12 秒的字太小', null]);
    });
});
