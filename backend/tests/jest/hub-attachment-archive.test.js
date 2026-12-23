'use strict';
// Hub screenshots: 3 days in the database, then on Flickr. Synthetic pictures only.
const sharp = require('sharp');
const { archiveOldAttachments, startArchiver, samePicture, toFlickrImage, ARCHIVE_SCHEMA } = require('../../hub-attachment-archive');

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 24);
const picture = (color, format = 'webp', width = 64) => sharp({ create: { width, height: 48, channels: 3, background: color } })[format]({ quality: 90 }).toBuffer();

function fakeDb(rows, { locked = false } = {}) {
    const state = { rows: rows.map(r => ({ archive_id: null, archive_url: null, archive_mime: null, archived_at: null, ...r })), schema: 0, unlocked: 0, released: 0 };
    const query = async (sql, params = []) => {
        if (sql.includes('pg_try_advisory_lock')) return { rows: [{ ok: !locked }] };
        if (sql.includes('pg_advisory_unlock')) { state.unlocked++; return { rows: [] }; }
        if (ARCHIVE_SCHEMA.includes(sql)) { state.schema++; return { rows: [] }; }
        if (sql.startsWith('SELECT id, mime')) {
            const [cutoff, afterId] = params;
            return { rows: state.rows.filter(r => r.data && r.created_at < cutoff && r.id > afterId).sort((a, b) => a.id - b.id).slice(0, 1).map(r => ({ ...r })) };
        }
        if (sql.includes('SET archive_id = $1')) { Object.assign(state.rows.find(r => r.id === params[3]), { archive_id: params[0], archive_url: params[1], archive_mime: params[2] }); return { rowCount: 1 }; }
        if (sql.includes('SET archive_id = NULL')) { Object.assign(state.rows.find(r => r.id === params[0]), { archive_id: null, archive_url: null, archive_mime: null }); return { rowCount: 1 }; }
        if (sql.includes('SET data = NULL')) { const r = state.rows.find(x => x.id === params[1]); if (r.archive_id) Object.assign(r, { data: null, archived_at: params[0] }); return { rowCount: 1 }; }
        throw new Error('unexpected SQL: ' + sql);
    };
    return { state, connect: async () => ({ query, release: () => { state.released++; } }) };
}
function fakeFlickr({ corrupt = () => false, fail = () => false } = {}) {
    const store = new Map(), uploads = [];
    return {
        store, uploads, isAvailable: () => true,
        uploadPrivate: async (buffer, ext, meta) => {
            if (fail(meta.title)) throw new Error('Flickr is down');
            const photoId = String(1000 + uploads.length), url = `https://live.staticflickr.com/1/${photoId}_s_o.${ext}`;
            uploads.push({ ext, ...meta });
            store.set(url, corrupt(meta.title) ? await picture('#0000ff', 'jpeg') : buffer);
            return { photoId, url, mime: ext === 'png' ? 'image/png' : 'image/jpeg' };
        },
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
    expect([db.state.unlocked, db.state.released]).toEqual([1, 1]);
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

test('comparison: JPEG copy of the same picture passes, another picture or size does not', async () => {
    const a = await picture('#ff8800'), copy = (await toFlickrImage('image/webp', a, sharp)).data;
    expect((await samePicture(a, copy, sharp)).same).toBe(true);
    expect(await samePicture(a, await picture('#0000ff'), sharp)).toMatchObject({ same: false, why: 'pixels' });
    expect(await samePicture(a, await picture('#ff8800', 'webp', 80), sharp)).toMatchObject({ same: false, why: 'dimensions' });
});

test('schedule: can be switched off, never overlaps itself', async () => {
    const log = { log: jest.fn(), error: jest.fn() };
    expect(startArchiver({}, {}, { env: { HUB_ATTACHMENT_ARCHIVE: 'off' }, log })).toBeNull();
    let open, calls = 0;
    const s = startArchiver({}, {}, { env: {}, log, setTimeoutImpl: () => ({}), setIntervalImpl: () => ({}), run: () => { calls++; return new Promise(r => { open = r; }); } });
    const first = s.tick(); await s.tick(); expect(calls).toBe(1);
    open({ moved: 3, bytes: 9, failed: 0, stopped: null, errors: [] }); await first;
    expect(log.log).toHaveBeenCalledWith('[HubArchive] moved to Flickr', expect.objectContaining({ moved: 3 }));
});
