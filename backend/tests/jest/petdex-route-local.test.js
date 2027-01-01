/**
 * petdex-route — host disk first, R2 second, `.use-r2` switches back live.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { Readable } = require('stream');
const { createRouter } = require('../../petdex-route');
const { SWITCH_FILE } = require('../../petdx-local');

describe('petdx sprites on the host disk', () => {
    let dir;
    let r2Keys;
    let app;
    let fallbacks;
    const get = async (slug, file = 'sprite.webp') => {
        const res = await request(app).get(`/api/petdx/${slug}/${file}`).buffer(true).parse((r, cb) => {
            const parts = [];
            r.on('data', (c) => parts.push(c));
            r.on('end', () => cb(null, Buffer.concat(parts)));
        });
        return { status: res.status, body: Buffer.from(res.body || '').toString(), headers: res.headers };
    };

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'petdx-'));
        fs.mkdirSync(path.join(dir, 'zoro'));
        fs.writeFileSync(path.join(dir, 'zoro', 'sprite.webp'), 'from-disk');
        process.env.PETDX_LOCAL_DIR = dir;
        r2Keys = [];
        fallbacks = [];
        const r2 = {
            send: async (cmd) => {
                r2Keys.push(cmd.input.Key);
                if (cmd.input.Key.includes('/nobody/')) {
                    throw Object.assign(new Error('nope'), { name: 'NoSuchKey' });
                }
                return { Body: Readable.from([Buffer.from('from-r2')]), ContentLength: 7 };
            },
        };
        app = express();
        app.use('/api/petdx', createRouter({
            r2,
            bucket: 'b',
            log: (level, category, message) => {
                if (category === 'petdx_r2_fallback') fallbacks.push(message.split(': ')[1]);
            },
        }));
    });
    afterEach(() => { delete process.env.PETDX_LOCAL_DIR; });

    it('serves the disk copy without touching R2', async () => {
        const res = await get('zoro');
        expect(res.body).toBe('from-disk');
        expect(res.headers['content-type']).toBe('image/webp');
        expect(res.headers['content-length']).toBe('9');
        expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
        expect(r2Keys).toEqual([]);
        expect(fallbacks).toEqual([]);
    });

    it('falls back to R2 when the file is missing, empty or a folder', async () => {
        fs.mkdirSync(path.join(dir, 'empty'));
        fs.writeFileSync(path.join(dir, 'empty', 'sprite.webp'), '');
        fs.mkdirSync(path.join(dir, 'folder', 'sprite.webp'), { recursive: true });
        for (const slug of ['luffy', 'empty', 'folder']) expect((await get(slug)).body).toBe('from-r2');
        expect((await get('zoro', 'avatar.webp')).body).toBe('from-r2');
        expect((await get('nobody')).status).toBe(404);
        // one row per image R2 had to serve; a pet nobody has is not a gap
        expect(fallbacks).toEqual([
            'luffy/sprite.webp', 'empty/sprite.webp', 'folder/sprite.webp', 'zoro/avatar.webp',
        ]);
    });

    it('the switch file sends everything to R2 and back, without a restart', async () => {
        const flag = path.join(dir, SWITCH_FILE);
        fs.writeFileSync(flag, '');
        expect((await get('zoro')).body).toBe('from-r2');
        fs.unlinkSync(flag);
        expect((await get('zoro')).body).toBe('from-disk');
    });

    it('feature off, or the whole folder gone: R2 as before', async () => {
        process.env.PETDX_LOCAL_DIR = path.join(dir, 'gone');
        expect((await get('zoro')).body).toBe('from-r2');
        delete process.env.PETDX_LOCAL_DIR;
        fallbacks = [];
        expect((await get('zoro')).body).toBe('from-r2');
        expect(fallbacks).toEqual([]);
    });

    it('a bad slug never reaches the disk or R2', async () => {
        fs.writeFileSync(path.join(dir, 'sprite.webp'), 'secret');
        for (const slug of ['..%2Fzoro', '%2e%2e', 'ZORO', '.use-r2']) expect((await get(slug)).status).toBe(404);
        expect(r2Keys).toEqual([]);
    });
});
