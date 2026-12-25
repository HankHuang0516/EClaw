'use strict';
// #476: attachment WebP compression + daily retention cleanup. Synthetic fixtures only.
const sharp = require('sharp');
const { attachmentInput, compressAttachment, ATTACHMENT_MAX_BYTES } = require('../../aihankapps-hub-tasks');
const { pruneOldRows } = require('../../retention-cleanup');

async function screenshotPng() {
    const w = 1080, h = 1920, buf = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        buf[i] = (x * 255 / w) | 0; buf[i + 1] = (y * 255 / h) | 0; buf[i + 2] = ((x ^ y) % 64) + 100;
    }
    return sharp(buf, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
}

describe('attachment WebP compression (#476)', () => {
    test('PNG over 2 MB compresses to smaller WebP and passes the stored-size cap', async () => {
        const png = await screenshotPng();
        expect(png.length).toBeGreaterThan(ATTACHMENT_MAX_BYTES);
        const stored = await compressAttachment(attachmentInput('shot.png', 'image/png', png));
        expect(stored.mime).toBe('image/webp');
        expect(stored.filename).toBe('shot.webp');
        expect(stored.data.length).toBeLessThan(png.length);
        expect(stored.data.length).toBeLessThanOrEqual(ATTACHMENT_MAX_BYTES);
    });
    test('JPEG converts to WebP when smaller', async () => {
        const png = await screenshotPng();
        const jpg = await sharp(png).jpeg({ quality: 95 }).toBuffer();
        const stored = await compressAttachment(attachmentInput('shot.jpg', 'image/jpeg', jpg));
        expect(stored.mime).toBe('image/webp');
        expect(stored.data.length).toBeLessThan(jpg.length);
    });
    test('conversion larger than original keeps the original file', async () => {
        const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();
        const bigger = () => ({ webp: () => ({ toBuffer: async () => Buffer.concat([Buffer.from('RIFFxxxxWEBP'), Buffer.alloc(png.length)]) }) });
        const stored = await compressAttachment(attachmentInput('tiny.png', 'image/png', png), bigger);
        expect(stored.mime).toBe('image/png');
        expect(stored.filename).toBe('tiny.png');
        expect(stored.data).toEqual(png);
    });
    test('conversion failure keeps the original file', async () => {
        const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();
        const broken = () => { throw new Error('sharp unavailable'); };
        const stored = await compressAttachment(attachmentInput('tiny.png', 'image/png', png), broken);
        expect(stored.mime).toBe('image/png');
        expect(stored.data).toEqual(png);
    });
    test('HTML renamed to .png is still rejected', () => {
        expect(() => attachmentInput('evil.png', 'image/png', Buffer.from('<html>hi</html>')))
            .toThrow(expect.objectContaining({ code: 'TASK_ATTACHMENT_TYPE' }));
    });
    test('still over 2 MB after conversion is rejected', async () => {
        const png = await screenshotPng();
        const huge = () => ({ webp: () => ({ toBuffer: async () => Buffer.concat([Buffer.from('RIFFxxxxWEBP'), Buffer.alloc(ATTACHMENT_MAX_BYTES)]) }) });
        await expect(compressAttachment(attachmentInput('shot.png', 'image/png', png), huge))
            .rejects.toMatchObject({ code: 'TASK_ATTACHMENT_SIZE' });
    });
});

describe('daily retention cleanup (#476)', () => {
    function fakePool(rows) {
        const calls = [];
        return { calls, rows, async query(sql, [cutoff, limit]) {
            calls.push({ sql, cutoff, limit });
            const table = /DELETE FROM (\w+)/.exec(sql)[1];
            const column = /WHERE (\w+) < \$1/.exec(sql)[1];
            const victims = rows[table].filter(r => r[column] < cutoff).slice(0, limit);
            rows[table] = rows[table].filter(r => !victims.includes(r));
            return { rowCount: victims.length };
        } };
    }
    test('only expired rows deleted, in batches', async () => {
        const now = Date.UTC(2026, 11, 20);
        const day = 86400000;
        const rows = {
            server_logs: [
                ...Array.from({ length: 7 }, (_, i) => ({ id: i, created_at: new Date(now - 91 * day) })),
                { id: 99, created_at: new Date(now - 89 * day) },
            ],
            usage_snapshots: [
                ...Array.from({ length: 5 }, (_, i) => ({ id: i, captured_at: new Date(now - 31 * day) })),
                { id: 99, captured_at: new Date(now - 29 * day) },
            ],
        };
        const pool = fakePool(rows);
        const counts = await pruneOldRows(pool, { now, batchSize: 3 });
        expect(counts).toEqual({ server_logs: 7, usage_snapshots: 5 });
        expect(rows.server_logs.map(r => r.id)).toEqual([99]);
        expect(rows.usage_snapshots.map(r => r.id)).toEqual([99]);
        // batched: 7 rows at batchSize 3 needs 3 DELETEs, never one unbounded delete
        expect(pool.calls.filter(c => c.sql.includes('server_logs'))).toHaveLength(3);
        expect(pool.calls.every(c => c.limit === 3)).toBe(true);
    });
});
