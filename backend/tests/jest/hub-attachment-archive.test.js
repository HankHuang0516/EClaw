'use strict';
// Hub screenshots: 3 days in the database, then on Flickr. Synthetic pictures only.
const sharp = require('sharp');
const { archiveOldAttachments, expireOldVideos, readArchived, startArchiver, compareBlocks, toFlickrImage, sha256, md5, ARCHIVE_SCHEMA, DUE_SQL } = require('../../hub-attachment-archive');

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 24);
const picture = (color, format = 'webp', width = 64) => sharp({ create: { width, height: 48, channels: 3, background: color } })[format]({ quality: 90 }).toBuffer();

function fakeDb(rows, { locked = false } = {}) {
    const state = { rows: rows.map(r => ({ archive_id: null, archive_sha256: null, archive_mime: null, archived_at: null, ...r })), schema: 0, unlocked: 0, released: 0 };
    const query = async (sql, params = []) => {
        if (sql.includes('pg_try_advisory_lock')) return { rows: [{ ok: !locked }] };
        if (sql.includes('pg_advisory_unlock')) { state.unlocked++; return { rows: [] }; }
        if (ARCHIVE_SCHEMA.includes(sql)) { state.schema++; return { rows: [] }; }
        const noClips = sql.includes("mime <> 'video/mp4'"); // only when the real SQL says so
        const here = r => r.data && !(noClips && r.mime === 'video/mp4');
        if (sql === DUE_SQL) {
            // The same choice as the SQL, which was also run against a real PostgreSQL with these cases.
            state.lists = (state.lists || 0) + 1;
            const [old, fresh, keep, keepBytes, limit] = params, cards = new Map();
            for (const r of state.rows.filter(here).sort((a, b) => b.id - a.id)) {
                const c = cards.get(r.task_id) || { n: 0, bytes: 0, rows: [] }; cards.set(r.task_id, c);
                c.n++; c.bytes += r.size; c.rows.push({ r, place: c.n, bytes: c.bytes });
            }
            const due = [];
            for (const c of cards.values()) for (const { r, place, bytes } of c.rows) {
                if (r.created_at < old || (r.created_at < fresh && (place > keep || bytes > keepBytes))) due.push({ id: r.id, full: Math.max(c.n / keep, c.bytes / keepBytes) });
            }
            return { rows: due.sort((a, b) => b.full - a.full || a.id - b.id).slice(0, limit).map(({ id }) => ({ id })) };
        }
        if (sql.startsWith('SELECT id, mime')) return { rows: state.rows.filter(r => r.id === params[0] && here(r)).map(r => ({ ...r })) };
        if (sql.includes('SET archive_id = $1')) {
            const r = state.rows.find(x => x.id === params[3]);
            if (sql.includes('md5(data) = $5') && !(r.data && md5(r.data) === params[4])) return { rowCount: 0 };
            Object.assign(r, { archive_id: params[0], archive_sha256: params[1], archive_mime: params[2] }); return { rowCount: 1 };
        }
        if (sql.includes('SET archive_id = NULL')) { Object.assign(state.rows.find(r => r.id === params[0] && r.archive_id === params[1]) || {}, { archive_id: null, archive_sha256: null, archive_mime: null }); return { rowCount: 1 }; }
        if (sql.includes('SET data = NULL')) {
            const r = state.rows.find(x => x.id === params[1] && x.archive_id && (!sql.includes('archive_id = $3') || x.archive_id === params[2]));
            if (!r) return { rowCount: 0 };
            Object.assign(r, { data: null, archived_at: params[0] }); return { rowCount: 1 };
        }
        if (sql.includes('array_append(replaced_archive_ids')) { const r = state.rows.find(x => x.id === params[1]); r.replaced_archive_ids = [...(r.replaced_archive_ids || []), params[0]]; return { rowCount: 1 }; }
        throw new Error('unexpected SQL: ' + sql);
    };
    return { state, connect: async () => ({ query, release: () => { state.released++; } }) };
}
// Like the real one: the signed link gives the original, a link without it gives a small copy.
function fakeFlickr({ corrupt = () => false, fail = () => false } = {}) {
    const store = new Map(), uploads = [];
    const link = id => `https://live.staticflickr.com/1/${id}_s_o.jpg?s=signed`;
    return {
        store, uploads, isAvailable: () => true,
        uploadPrivate: async (buffer, ext, meta) => {
            if (fail(meta.title)) throw new Error('Flickr is down');
            const photoId = String(1000 + uploads.length);
            uploads.push({ ext, ...meta });
            store.set(link(photoId), corrupt(meta.title) ? await picture('#0000ff', 'jpeg') : buffer);
            return { photoId, mime: ext === 'png' ? 'image/png' : 'image/jpeg' };
        },
        originalUrl: async id => link(id),
        fetchImpl: async url => store.has(url)
            ? { ok: true, status: 200, arrayBuffer: async () => store.get(url) } : { ok: false, status: 404 },
    };
}
const run = (db, f, o = {}) => archiveOldAttachments(db, { flickr: f, sharp, fetchImpl: f.fetchImpl, now: NOW, delayMs: 0, ...o });

test('older than 3 days moves and leaves the database only after the copy was read back; newer stays', async () => {
    const webp = await picture('#ff8800'), png = await picture('#22aa44', 'png'), fresh = await picture('#ff8800');
    const db = fakeDb([
        { id: 1, mime: 'image/webp', size: webp.length, data: webp, created_at: new Date(NOW - 4 * DAY) },
        { id: 2, mime: 'image/png', size: png.length, data: png, created_at: new Date(NOW - 3 * DAY - 1000) },
        { id: 3, mime: 'image/webp', size: fresh.length, data: fresh, created_at: new Date(NOW - 3 * DAY + 60000) },
    ]);
    const f = fakeFlickr(), r = await run(db, f);
    expect(r).toMatchObject({ moved: 2, failed: 0, stopped: null, bytes: webp.length + png.length });
    expect(db.state.rows.map(x => !!x.data)).toEqual([false, false, true]);
    expect(f.uploads.map(u => [u.title, u.ext])).toEqual([['hub-att-1', 'jpg'], ['hub-att-2', 'png']]); // Flickr refuses WebP
    expect(db.state.rows[0]).toMatchObject({ archive_id: '1000', archive_mime: 'image/jpeg', archived_at: new Date(NOW) });
    const read = await readArchived(db.state.rows[1], { flickr: f, fetchImpl: f.fetchImpl });
    expect(read.equals(png)).toBe(true);
    f.store.set(await f.originalUrl('1001'), await picture('#000000', 'png'));
    await expect(readArchived(db.state.rows[1], { flickr: f, fetchImpl: f.fetchImpl })).rejects.toThrow('archive content');
    expect([db.state.unlocked, db.state.released]).toEqual([1, 1]);
});

// 2027-01-01: five cards reached 122 to 150 pictures within 3 days; none was old enough to move, so uploads were refused.
const HOUR = 3600000;
const many = (from, count, over = {}) => Array.from({ length: count }, (_, i) => ({ id: from + i, task_id: 1, mime: 'image/webp', size: 1000, created_at: new Date(NOW - 2 * DAY + i * 1000), ...over }));
const left = (db, card) => db.state.rows.filter(r => r.task_id === card && r.data).map(r => r.id);
describe('a card with too many pictures does not wait 3 days', () => {
    let data; beforeAll(async () => { data = await picture('#ff8800'); });
    test('keeps its newest 80; another card is left alone; the list is read once', async () => {
        const db = fakeDb([...many(1, 150, { data }), ...many(501, 80, { data, task_id: 2 })]);
        expect(await run(db, fakeFlickr())).toMatchObject({ moved: 70, failed: 0, stopped: null });
        expect(left(db, 1)).toEqual(Array.from({ length: 80 }, (_, i) => 71 + i));
        expect(left(db, 2)).toHaveLength(80);
        expect(db.state.lists).toBe(1);
        expect(await run(db, fakeFlickr())).toMatchObject({ moved: 0 });
    });
    test('keeps the newest 20 MB when the pictures are big', async () => {
        const db = fakeDb(many(1, 15, { data, size: 2 * 1024 * 1024 }));
        expect(await run(db, fakeFlickr())).toMatchObject({ moved: 5 });
        expect(left(db, 1)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    });
    test('a picture sent within the hour stays, however many there are', async () => {
        const db = fakeDb([...many(1, 5, { data }), ...many(6, 140, { data, created_at: new Date(NOW - HOUR + 1000) })]);
        expect(await run(db, fakeFlickr())).toMatchObject({ moved: 5 });
        expect(left(db, 1)).toHaveLength(140);
    });
    test('clips neither move nor count', async () => {
        const db = fakeDb([...many(1, 80, { data }), ...many(81, 60, { data: Buffer.from('movie'), mime: 'video/mp4' })]);
        expect(await run(db, fakeFlickr())).toMatchObject({ moved: 0 });
        expect(left(db, 1)).toHaveLength(140);
    });
    test('the fullest card goes first and one round moves at most its limit', async () => {
        const db = fakeDb([...many(1, 90, { data, task_id: 1 }), ...many(201, 120, { data, task_id: 2 })]), f = fakeFlickr();
        expect(await run(db, f, { limit: 45 })).toMatchObject({ moved: 45 });
        expect([left(db, 2).length, left(db, 1).length]).toEqual([80, 85]);
        expect(await run(db, f, { limit: 45 })).toMatchObject({ moved: 5 });
    });
    test('a picture exchanged while it is being moved keeps its new bytes; one gone since the list was made is skipped', async () => {
        const db = fakeDb(many(1, 82, { data })), f = fakeFlickr(), after = await picture('#336699');
        const g = { ...f, uploadPrivate: async (...a) => { const out = await f.uploadPrivate(...a); if (f.uploads.length === 1) { db.state.rows[0].data = after; db.state.rows[1].data = null; } return out; } };
        expect(await run(db, g)).toMatchObject({ moved: 0, failed: 1 });
        expect(db.state.rows[0]).toMatchObject({ data: after, archive_id: null, replaced_archive_ids: ['1000'] });
        expect(f.uploads).toHaveLength(1);
    });
});

test('a copy that differs keeps the original and is uploaded again next time', async () => {
    const data = await picture('#ff8800');
    const db = fakeDb([{ id: 7, mime: 'image/webp', size: data.length, data, created_at: new Date(NOW - 9 * DAY) }]);
    let bad = true; const f = fakeFlickr({ corrupt: () => bad });
    expect(await run(db, f)).toMatchObject({ moved: 0, failed: 1 });
    expect(db.state.rows[0].data).toBe(data); expect(db.state.rows[0].archive_id).toBeNull();
    bad = false;
    expect(await run(db, f)).toMatchObject({ moved: 1, failed: 0 });
});

test('a restart between upload and verification does not upload twice', async () => {
    const data = await picture('#336699'), db = fakeDb([{ id: 5, mime: 'image/webp', size: data.length, data, created_at: new Date(NOW - 5 * DAY) }]), f = fakeFlickr();
    const dying = { ...f, fetchImpl: async () => { throw new Error('restarted'); } };
    expect(await run(db, f, { fetchImpl: dying.fetchImpl })).toMatchObject({ moved: 0, failed: 1 });
    expect(db.state.rows[0]).toMatchObject({ archive_id: '1000' }); expect(db.state.rows[0].data).toBe(data);
    expect(await run(db, f)).toMatchObject({ moved: 1 });
    expect(f.uploads).toHaveLength(1);
});

// 2026-12-26: a picture can be exchanged on its card at any moment, also while this job is working on it.
test('a picture exchanged while it is being moved is never overwritten by the old one; the next round moves the new one', async () => {
    const before = await picture('#ff8800'), after = await picture('#336699');
    const exchange = row => {
        if (row.archive_id) row.replaced_archive_ids = [...(row.replaced_archive_ids || []), row.archive_id];
        Object.assign(row, { data: after, size: after.length, archive_id: null, archive_sha256: null, archive_mime: null, archived_at: null });
    };
    for (const step of ['during the upload', 'during the check']) {
        const db = fakeDb([{ id: 5, mime: 'image/webp', size: before.length, data: before, created_at: new Date(NOW - 5 * DAY) }]), f = fakeFlickr();
        let once = true;
        const hook = (name, work) => async (...args) => { const out = await work(...args); if (once && step === name) { once = false; exchange(db.state.rows[0]); } return out; };
        const g = { ...f, uploadPrivate: hook('during the upload', f.uploadPrivate) };
        expect(await run(db, g, { fetchImpl: hook('during the check', f.fetchImpl) })).toMatchObject({ moved: 0, failed: 1 });
        expect(db.state.rows[0]).toMatchObject({ data: after, archive_id: null, replaced_archive_ids: ['1000'] }); // the old copy is on record
        expect(await run(db, f)).toMatchObject({ moved: 1, failed: 0 });
        expect(db.state.rows[0]).toMatchObject({ data: null, archive_id: '1001' });
        const back = await readArchived(db.state.rows[0], { flickr: f, fetchImpl: f.fetchImpl });
        expect((await compareBlocks(back, after, sharp)).same).toBe(true);
    }
});

test('Flickr down: stops after 5 failures in a row, nothing leaves the database', async () => {
    const data = await picture('#ff8800');
    const db = fakeDb(Array.from({ length: 9 }, (_, i) => ({ id: i + 1, mime: 'image/webp', size: data.length, data, created_at: new Date(NOW - 9 * DAY) })));
    expect(await run(db, fakeFlickr({ fail: () => true }))).toMatchObject({ moved: 0, failed: 5, stopped: 'too_many_failures' });
    expect(db.state.rows.every(r => r.data && !r.archive_id)).toBe(true);
});

test('second server during a deploy does nothing; no Flickr grant does nothing', async () => {
    const data = await picture('#ff8800'), rows = [{ id: 1, mime: 'image/webp', size: 1, data, created_at: new Date(NOW - 9 * DAY) }];
    const db = fakeDb(rows, { locked: true });
    expect(await run(db, fakeFlickr())).toMatchObject({ moved: 0, stopped: 'already_running' }); expect(db.state.unlocked).toBe(0);
    expect(await run(fakeDb(rows), { ...fakeFlickr(), isAvailable: () => false })).toMatchObject({ stopped: 'flickr_unavailable' });
});

// Some cards carry files (finished videos) coded as grey 8x8 blocks, two blocks per byte.
const coded = bytes => {
    const side = Math.ceil(Math.sqrt(bytes.length * 2)) * 8, raw = Buffer.alloc(side * side, 255);
    for (let n = 0; n < bytes.length * 2; n++) {
        const value = (n % 2 ? bytes[n >> 1] & 15 : bytes[n >> 1] >> 4) * 17, bx = (n % (side / 8)) * 8, by = Math.floor(n / (side / 8)) * 8;
        for (let y = 0; y < 8; y++) raw.fill(value, (by + y) * side + bx, (by + y) * side + bx + 8);
    }
    return { side, png: sharp(raw, { raw: { width: side, height: side, channels: 1 } }).png().toBuffer() };
};
const decode = async (image, side, length) => {
    const { data, info } = await sharp(image).greyscale().raw().toBuffer({ resolveWithObject: true }), out = Buffer.alloc(length);
    for (let n = 0; n < length * 2; n++) {
        const bx = (n % (side / 8)) * 8, by = Math.floor(n / (side / 8)) * 8; let sum = 0;
        for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) sum += data[((by + y) * info.width + bx + x) * info.channels];
        out[n >> 1] |= Math.round(sum / 16 / 17) << (n % 2 ? 0 : 4);
    }
    return out;
};
test('a file coded into grey blocks comes back from Flickr byte for byte', async () => {
    const bytes = Buffer.from(Array.from({ length: 1800 }, (_, i) => (i * 73 + (i >> 3)) & 255)), { side, png } = coded(bytes);
    const webp = await sharp(await png).webp({ quality: 80 }).toBuffer();
    const db = fakeDb([{ id: 9, mime: 'image/webp', size: webp.length, data: webp, created_at: new Date(NOW - 5 * DAY) }]), f = fakeFlickr();
    expect(await run(db, f)).toMatchObject({ moved: 1 });
    const back = await readArchived(db.state.rows[0], { flickr: f, fetchImpl: f.fetchImpl });
    expect((await decode(back, side, bytes.length)).equals(bytes)).toBe(true);
});

test('what is sent matches the database copy block by block, or goes out as lossless PNG', async () => {
    const a = await picture('#ff8800'), jpg = await toFlickrImage('image/webp', a, sharp);
    expect(jpg.ext).toBe('jpg');
    expect(await compareBlocks(a, jpg.data, sharp)).toMatchObject({ same: true });
    expect((await compareBlocks(a, await picture('#0000ff'), sharp)).same).toBe(false);
    expect((await compareBlocks(a, await picture('#ff8800', 'webp', 80), sharp)).same).toBe(false);
    // a library that ruins JPEG output: the check notices and falls back
    const bad = await picture('#0000ff', 'jpeg');
    const ruined = x => { const image = sharp(x); image.jpeg = () => ({ toBuffer: async () => bad }); const flatten = image.flatten.bind(image); image.flatten = o => { flatten(o); return image; }; return image; };
    const png = await toFlickrImage('image/webp', a, ruined);
    expect(png.ext).toBe('png');
    expect(await compareBlocks(a, png.data, sharp)).toMatchObject({ same: true, max: 0 });
    expect(sha256(Buffer.from('x'))).toHaveLength(64);
});

test('starts even when the database was still connecting at startup, and waits for it', async () => {
    const run = jest.fn(async () => ({ moved: 0, failed: 0, stopped: null })), log = { log: jest.fn(), error: jest.fn() };
    let connected = false, first;
    const s = startArchiver({}, {}, { env: {}, log, run, expire: async () => ({ cleared: 0, bytes: 0 }), ready: () => connected, setTimeoutImpl: (fn, ms) => { first = [fn, ms]; return {}; }, setIntervalImpl: () => ({}) });
    expect(s).not.toBeNull(); expect(first[1]).toBe(240000);
    await first[0](); expect(run).not.toHaveBeenCalled();
    connected = true; await s.tick(); expect(run).toHaveBeenCalledTimes(1);
    // the wiring itself: decided per round, not once at startup
    const source = require('fs').readFileSync(require('path').join(__dirname, '../../index.js'), 'utf8');
    expect(source).toMatch(/startArchiver\(chatPool, flickr, \{ ready: \(\) => usePostgreSQL \}\)/);
    expect(source).not.toMatch(/if \(usePostgreSQL\) require\('\.\/hub-attachment-archive'\)/);
});

test('clips never go to Flickr and do not hold up the pictures behind them', async () => {
    const data = await picture('#ff8800'), old = new Date(NOW - 9 * DAY);
    const clips = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, mime: 'video/mp4', size: 5, data: Buffer.from('movie'), created_at: old }));
    const db = fakeDb([...clips, { id: 7, mime: 'image/webp', size: data.length, data, created_at: old }]), f = fakeFlickr();
    expect(await run(db, f)).toMatchObject({ moved: 1, failed: 0, stopped: null });
    expect(f.uploads.map(u => u.title)).toEqual(['hub-att-7']);
    expect(db.state.rows.slice(0, 6).every(r => r.data)).toBe(true);
});

test('clips past 3 days are cleared for good, the row stays; pictures and newer clips are left alone', async () => {
    const calls = [];
    const pool = { query: async (sql, params) => { calls.push([sql.replace(/\s+/g, ' '), params]); return { rows: [{ size: 5 }, { size: 7 }] }; } };
    expect(await expireOldVideos(pool, { now: NOW })).toEqual({ cleared: 2, bytes: 12 });
    expect(calls).toEqual([["UPDATE aihankapps_hub_task_attachments SET data = NULL, removed_at = $1 WHERE mime = 'video/mp4' AND data IS NOT NULL AND created_at < $2 RETURNING size",
        [new Date(NOW), new Date(NOW - 3 * DAY)]]]);
    const failing = code => ({ query: async () => { throw Object.assign(new Error('no'), { code }); } });
    expect(await expireOldVideos(failing('42P01'))).toEqual({ cleared: 0, bytes: 0 }); // hub never opened on this database
    await expect(expireOldVideos(failing('08006'))).rejects.toThrow('no');
});

test('every round clears old clips first, on the timers that already exist, even with Flickr switched off or clearing failing', async () => {
    const make = (env, expire) => {
        const log = { log: jest.fn(), error: jest.fn() }, order = [], setTimer = jest.fn(() => ({}));
        const s = startArchiver({}, {}, { env, log, setTimeoutImpl: setTimer, setIntervalImpl: setTimer,
            expire: async () => { order.push('clips'); return expire(); }, run: async () => { order.push('pictures'); return { moved: 0, failed: 0, stopped: null }; } });
        return { s, log, order, setTimer };
    };
    const on = make({}, () => ({ cleared: 2, bytes: 9 }));
    await on.s.tick(); await on.s.tick();
    expect(on.order).toEqual(['clips', 'pictures', 'clips', 'pictures']);
    expect(on.log.log).toHaveBeenCalledWith('[HubArchive] clips past 3 days cleared', { cleared: 2, bytes: 9 });
    expect(on.setTimer).toHaveBeenCalledTimes(2);
    const broken = make({}, () => { throw new Error('db'); });
    await broken.s.tick(); await broken.s.tick();
    expect(broken.order).toEqual(['clips', 'pictures', 'clips', 'pictures']);
    const off = make({ HUB_ATTACHMENT_ARCHIVE: 'off' }, () => ({ cleared: 0, bytes: 0 }));
    await off.s.tick(); await off.s.tick();
    expect(off.order).toEqual(['clips', 'clips']); // no picture moves, twice in a row
});

test('schedule: never overlaps itself', async () => {
    const log = { log: jest.fn(), error: jest.fn() }, expire = async () => ({ cleared: 0, bytes: 0 });
    let open, calls = 0;
    const s = startArchiver({}, {}, { env: {}, log, setTimeoutImpl: () => ({}), setIntervalImpl: () => ({}), expire, run: () => { calls++; return new Promise(r => { open = r; }); } });
    const first = s.tick(); await s.tick(); await Promise.resolve(); expect(calls).toBe(1);
    open({ moved: 3, bytes: 9, failed: 0, stopped: null, errors: [] }); await first;
    expect(log.log).toHaveBeenCalledWith('[HubArchive] moved to Flickr', expect.objectContaining({ moved: 3 }));
});
