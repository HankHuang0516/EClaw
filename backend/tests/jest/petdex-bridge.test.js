/**
 * Petdex bridge unit tests — descriptor shape + sync (mocked pool/fetch).
 * The renderer-side frame-index math is exercised in petdx-renderer.test.js.
 */

const fs = require('fs');
const path = require('path');
const bridge = require('../../petdex-bridge');

describe('buildDescriptor', () => {
    it('produces a spritesheet descriptor with all 9 animations', () => {
        const d = bridge.buildDescriptor({
            slug: 'boba',
            displayName: 'Boba',
            kind: 'creature',
            spritesheetUrl: 'https://r2/boba.webp',
            petJsonUrl: 'https://r2/boba.json',
            zipUrl: 'https://r2/boba.zip',
            submittedBy: 'railly',
        });
        expect(d.id).toBe('petdex-boba');
        expect(d.assetType).toBe('spritesheet');
        expect(d.asset.url).toBe('https://r2/boba.webp');
        expect(d.asset.cols).toBe(8);
        expect(d.asset.rows).toBe(9);
        expect(d.asset.frameWidth).toBe(192);
        expect(d.asset.frameHeight).toBe(208);
        expect(Object.keys(d.asset.animations).sort()).toEqual([
            'failed', 'idle', 'jumping', 'review',
            'running', 'running-left', 'running-right',
            'waiting', 'waving',
        ]);
        // idle uses variable per-frame durations
        expect(Array.isArray(d.asset.animations.idle.frames)).toBe(true);
        expect(d.asset.animations.idle.frames.length).toBe(6);
        // uniform animations use {count, dur, last?}
        expect(d.asset.animations.running.count).toBe(6);
        expect(d.asset.animations.running.dur).toBe(120);
        expect(d.asset.animations.running.last).toBe(220);
    });

    it('maps every EClaw state to a row via stateAssets', () => {
        const d = bridge.buildDescriptor({
            slug: 'cortana',
            displayName: 'Cortana',
            kind: 'character',
            spritesheetUrl: 'https://r2/cortana.webp',
        });
        expect(d.supportedStates).toEqual([
            'IDLE',
            'BUSY',
            'WALKING',
            'SLEEPING',
            'EXCITED',
            'HAPPY',
            'idle',
            'running-right',
            'running-left',
            'waving',
            'jumping',
            'failed',
            'waiting',
            'running',
            'review',
        ]);
        expect(d.stateAssets.IDLE.animation).toBe('idle');
        expect(d.stateAssets.BUSY.animation).toBe('running');
        expect(d.stateAssets.WALKING.animation).toBe('running-right');
        expect(d.stateAssets.SLEEPING.animation).toBe('waiting');
        expect(d.stateAssets.EXCITED.animation).toBe('jumping');
        expect(d.stateAssets.HAPPY.animation).toBe('waving');
        expect(d.stateAssets['running-left'].animation).toBe('running-left');
        expect(d.stateAssets.failed.animation).toBe('failed');
        expect(d.stateAssets.review.animation).toBe('review');
    });

    it('attaches Petdex provenance + MIT license', () => {
        const d = bridge.buildDescriptor({
            slug: 'pixel-panda',
            displayName: 'Pixel Panda',
            kind: 'creature',
            spritesheetUrl: 'https://r2/pixel-panda.webp',
            submittedBy: 'user42',
        });
        expect(d.sourceAttribution.project).toBe('crafter-station/petdex');
        expect(d.sourceAttribution.license).toBe('MIT');
        expect(d.sourceAttribution.slug).toBe('pixel-panda');
        expect(d.sourceAttribution.submittedBy).toBe('user42');
    });
});

describe('syncPetdexCatalog (daily, list-compare, no per-pet HEAD)', () => {
    const originalFetch = global.fetch;
    afterEach(() => { global.fetch = originalFetch; });

    // Stateful fake pool: petdex_sync_state claim + failures + companions.
    function fakePool(shared) {
        const state = shared || { lastRunAt: null, failures: new Map(), companions: [] };
        return {
            state,
            query: jest.fn(async (sql, params = []) => {
                if (/CREATE TABLE/.test(sql)) return { rows: [], rowCount: 0 };
                if (/INSERT INTO petdex_sync_state/.test(sql)) return { rows: [], rowCount: 0 };
                if (/UPDATE petdex_sync_state/.test(sql)) {
                    const [now, cutoff] = params;
                    if (state.lastRunAt == null || state.lastRunAt <= cutoff) {
                        state.lastRunAt = now;
                        return { rows: [{ last_run_at: now }], rowCount: 1 };
                    }
                    return { rows: [], rowCount: 0 };
                }
                if (/SELECT slug, failed_at/.test(sql)) {
                    return { rows: [...state.failures].map(([slug, failed_at]) => ({ slug, failed_at })), rowCount: state.failures.size };
                }
                if (/INSERT INTO petdex_sprite_failures/.test(sql)) {
                    state.failures.set(params[0], params[1]);
                    return { rows: [], rowCount: 1 };
                }
                if (/DELETE FROM petdex_sprite_failures/.test(sql)) {
                    state.failures.delete(params[0]);
                    return { rows: [], rowCount: 1 };
                }
                if (/INSERT INTO companions/.test(sql)) {
                    state.companions.push(params);
                    return { rows: [], rowCount: 1 };
                }
                throw new Error('unexpected sql: ' + sql.slice(0, 80));
            }),
        };
    }

    // Fake R2 counting command types; existing keys served via list pages.
    function fakeR2(existingKeys = [], opts = {}) {
        const counts = {};
        const stored = new Set(existingKeys);
        return {
            counts, stored,
            send: jest.fn(async (cmd) => {
                const name = cmd.constructor.name;
                counts[name] = (counts[name] || 0) + 1;
                if (name === 'ListObjectsV2Command') {
                    if (opts.listFailOnCall && counts[name] === opts.listFailOnCall) {
                        throw new Error('list boom');
                    }
                    const all = [...stored].sort();
                    const start = cmd.input.ContinuationToken ? Number(cmd.input.ContinuationToken) : 0;
                    const pageSize = opts.pageSize || 1000;
                    const slice = all.slice(start, start + pageSize);
                    const truncated = start + pageSize < all.length;
                    return {
                        Contents: slice.map((Key) => ({ Key, Size: 100 })),
                        IsTruncated: truncated,
                        NextContinuationToken: truncated ? String(start + pageSize) : undefined,
                    };
                }
                if (name === 'PutObjectCommand') { stored.add(cmd.input.Key); return {}; }
                throw new Error('unexpected R2 command ' + name);
            }),
        };
    }

    const pets = (n) => Array.from({ length: n }, (_, i) => ({
        slug: 'p' + i, displayName: 'P' + i, kind: 'creature',
        spritesheetUrl: 'https://upstream/p' + i + '.webp',
    }));
    const key = (slug) => `petdx-sprites/${slug}/sprite.webp`;
    const T0 = 1_800_000_000_000;

    it('5 boots = at most one list round, zero HeadObject', async () => {
        const pool = fakePool();
        const r2 = fakeR2(pets(3).map((p) => key(p.slug)));
        let result;
        for (let i = 0; i < 5; i++) {
            result = await bridge.syncPetdexCatalog(pool, {
                r2, bucket: 'b', pets: pets(3), now: T0 + i * 60000, serverLog: () => {},
            });
        }
        expect(r2.counts.HeadObjectCommand || 0).toBe(0);
        expect(r2.counts.ListObjectsV2Command).toBe(1);
        expect(result.skipped).toBe('already_ran_today');
        expect(pool.state.companions.length).toBe(3);
    });

    it('two containers at once: only one runs; <24h no rerun; next day retries', async () => {
        const shared = { lastRunAt: null, failures: new Map(), companions: [] };
        const r2 = fakeR2([key('p0')]);
        const [a, b] = await Promise.all([
            bridge.syncPetdexCatalog(fakePool(shared), { r2, bucket: 'b', pets: pets(1), now: T0, serverLog: () => {} }),
            bridge.syncPetdexCatalog(fakePool(shared), { r2, bucket: 'b', pets: pets(1), now: T0, serverLog: () => {} }),
        ]);
        expect([a.skipped, b.skipped].filter(Boolean)).toEqual(['already_ran_today']);
        expect(r2.counts.ListObjectsV2Command).toBe(1);
        const tomorrow = await bridge.syncPetdexCatalog(fakePool(shared), {
            r2, bucket: 'b', pets: pets(1), now: T0 + 24 * 3600 * 1000 + 1, serverLog: () => {},
        });
        expect(tomorrow.skipped).toBeNull();
        expect(r2.counts.ListObjectsV2Command).toBe(2);
    });

    describe('sprites on the host disk', () => {
        const fs = require('fs');
        const os = require('os');
        const path = require('path');
        afterEach(() => { delete process.env.PETDX_LOCAL_DIR; });

        it('count as existing even when the R2 copy is gone', async () => {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'petdx-'));
            fs.mkdirSync(path.join(dir, 'p0'));
            fs.writeFileSync(path.join(dir, 'p0', 'sprite.webp'), 'x');
            fs.mkdirSync(path.join(dir, 'p1')); // folder without a sprite
            process.env.PETDX_LOCAL_DIR = dir;
            const pool = fakePool();
            const result = await bridge.syncPetdexCatalog(pool, {
                r2: fakeR2([]), bucket: 'b', pets: pets(3), now: T0, apiBase: 'https://e', serverLog: () => {},
            });
            expect(result.cached).toBe(1);
            expect(result.missing).toBe(2);
            expect(pool.state.companions[0][3]).toBe('https://e/api/petdx/p0/sprite.webp');
        });

        it('unreadable folder aborts the sync, no pet is rewritten', async () => {
            process.env.PETDX_LOCAL_DIR = path.join(os.tmpdir(), 'petdx-does-not-exist');
            const pool = fakePool();
            const result = await bridge.syncPetdexCatalog(pool, {
                r2: fakeR2([]), bucket: 'b', pets: pets(3), now: T0, serverLog: () => {},
            });
            expect(result.error).toMatch(/ENOENT/);
            expect(pool.state.companions.length).toBe(0);
        });
    });

    it('list failing midway never treats existing sprites as missing', async () => {
        const pool = fakePool();
        const r2 = fakeR2(pets(3).map((p) => key(p.slug)), { pageSize: 2, listFailOnCall: 2 });
        const result = await bridge.syncPetdexCatalog(pool, {
            r2, bucket: 'b', pets: pets(3), now: T0, autoUpload: true, serverLog: () => {},
        });
        expect(result.error).toMatch(/list boom/);
        expect(result.missing).toBe(0);
        expect(result.uploaded).toBe(0);
        expect(r2.counts.PutObjectCommand || 0).toBe(0);
        expect(pool.state.companions.length).toBe(0);
        // claim stands today, retry tomorrow
        const retry = await bridge.syncPetdexCatalog(pool, {
            r2, bucket: 'b', pets: pets(3), now: T0 + 25 * 3600 * 1000, serverLog: () => {},
        });
        expect(retry.skipped).toBeNull();
    });

    it('auto-upload off by default: compares and counts missing, uploads nothing', async () => {
        const pool = fakePool();
        const r2 = fakeR2([key('p0')]);
        const result = await bridge.syncPetdexCatalog(pool, {
            r2, bucket: 'b', pets: pets(3), now: T0, serverLog: () => {},
        });
        expect(result.missing).toBe(2);
        expect(result.uploaded).toBe(0);
        expect(r2.counts.PutObjectCommand || 0).toBe(0);
        expect(result.cached).toBe(1);
        expect(result.existingBytes).toBe(100);
    });

    it('auto-upload on: only missing fetched; failure remembered 7 days', async () => {
        const pool = fakePool();
        const r2 = fakeR2([key('p0')]);
        global.fetch = jest.fn(async (url) => url.includes('p1')
            ? { ok: true, arrayBuffer: async () => Buffer.from('img') }
            : { ok: false, status: 404 });
        const day1 = await bridge.syncPetdexCatalog(pool, {
            r2, bucket: 'b', pets: pets(3), now: T0, autoUpload: true, serverLog: () => {},
        });
        expect(day1.uploaded).toBe(1);
        expect(day1.uploadFailed).toBe(1);
        expect(r2.stored.has(key('p1'))).toBe(true);
        expect(pool.state.failures.has('p2')).toBe(true);
        const fetchCalls = global.fetch.mock.calls.length;
        const day2 = await bridge.syncPetdexCatalog(pool, {
            r2, bucket: 'b', pets: pets(3), now: T0 + 25 * 3600 * 1000, autoUpload: true, serverLog: () => {},
        });
        expect(day2.skippedRecentFailures).toBe(1);
        expect(global.fetch.mock.calls.length).toBe(fetchCalls);
        const day8 = await bridge.syncPetdexCatalog(pool, {
            r2, bucket: 'b', pets: pets(3), now: T0 + 8 * 24 * 3600 * 1000, autoUpload: true, serverLog: () => {},
        });
        expect(day8.uploadFailed).toBe(1);
        expect(global.fetch.mock.calls.length).toBe(fetchCalls + 1);
    });

    it('skips malformed entries and counts DB upsert failures', async () => {
        const pool = fakePool();
        const r2 = fakeR2([key('boba')]);
        const result = await bridge.syncPetdexCatalog(pool, {
            r2, bucket: 'b', now: T0, serverLog: () => {},
            pets: [
                { slug: 'boba', displayName: 'Boba', kind: 'creature', spritesheetUrl: 'https://x/b.webp' },
                null, { slug: 'broken' },
            ],
        });
        expect(result.total).toBe(3);
        expect(result.inserted).toBe(1);
        expect(result.failed).toBe(2);
    });
});

describe('runPetdexRecovery (auto-upload switch, failure rotation)', () => {
    const originalFetch = global.fetch;
    const originalEnv = process.env.PETDEX_AUTO_UPLOAD_SPRITES;
    afterEach(() => {
        global.fetch = originalFetch;
        if (originalEnv == null) delete process.env.PETDEX_AUTO_UPLOAD_SPRITES;
        else process.env.PETDEX_AUTO_UPLOAD_SPRITES = originalEnv;
    });

    const T0 = 1_800_000_000_000;
    function recoveryPool(rows) {
        const state = {
            rows: rows.map((r) => ({ descriptor: { asset: { url: r.asset_url } }, ...r })),
            failures: new Map(),
        };
        return {
            state,
            query: jest.fn(async (sql, params = []) => {
                if (/CREATE TABLE/.test(sql)) return { rows: [], rowCount: 0 };
                if (/INSERT INTO petdex_sprite_failures/.test(sql)) {
                    state.failures.set(params[0], params[1]);
                    return { rows: [], rowCount: 1 };
                }
                if (/DELETE FROM petdex_sprite_failures/.test(sql)) {
                    state.failures.delete(params[0]);
                    return { rows: [], rowCount: 1 };
                }
                if (/FROM companions/.test(sql)) {
                    const cutoff = params[1];
                    const limit = params[2];
                    const eligible = state.rows
                        .filter((r) => {
                            const failedAt = state.failures.get(r.id.replace(/^petdex-/, ''));
                            return failedAt == null || failedAt <= cutoff;
                        })
                        .sort((a, b) => (a.updated_at - b.updated_at) || a.id.localeCompare(b.id))
                        .slice(0, limit);
                    return { rows: eligible, rowCount: eligible.length };
                }
                if (/UPDATE companions/.test(sql)) {
                    const row = state.rows.find((r) => r.id === params[3]);
                    if (row) {
                        row.asset_url = params[0];
                        row.needs_recovery = false;
                        row.updated_at = params[2];
                    }
                    return { rows: [], rowCount: row ? 1 : 0 };
                }
                throw new Error('unexpected sql: ' + sql.slice(0, 80));
            }),
        };
    }
    function countingR2() {
        const counts = {};
        return {
            counts,
            send: jest.fn(async (cmd) => {
                counts[cmd.constructor.name] = (counts[cmd.constructor.name] || 0) + 1;
                return {};
            }),
        };
    }
    const row = (slug, updated_at) => ({
        id: 'petdex-' + slug,
        asset_url: 'https://upstream/' + slug + '.webp',
        updated_at,
        needs_recovery: true,
    });

    it('switch helper: only explicit 1 / true enables', () => {
        delete process.env.PETDEX_AUTO_UPLOAD_SPRITES;
        expect(bridge.isPetdexAutoUploadEnabled()).toBe(false);
        process.env.PETDEX_AUTO_UPLOAD_SPRITES = '0';
        expect(bridge.isPetdexAutoUploadEnabled()).toBe(false);
        process.env.PETDEX_AUTO_UPLOAD_SPRITES = '1';
        expect(bridge.isPetdexAutoUploadEnabled()).toBe(true);
        expect(bridge.isPetdexAutoUploadEnabled(true)).toBe(true);
        expect(bridge.isPetdexAutoUploadEnabled(false)).toBe(false);
    });

    it('switch off: zero upstream fetches, zero R2 writes, zero DB queries', async () => {
        const pool = recoveryPool([row('a', 1), row('b', 2)]);
        const r2 = countingR2();
        global.fetch = jest.fn(async () => ({ ok: true, arrayBuffer: async () => Buffer.from('x') }));
        const result = await bridge.runPetdexRecovery(pool, {
            r2, bucket: 'b', limit: 50, now: T0, autoUpload: false, log: () => {},
        });
        expect(result.skipped).toBe('auto_upload_off');
        expect(result.reason).toMatch(/PETDEX_AUTO_UPLOAD_SPRITES/);
        expect(global.fetch).not.toHaveBeenCalled();
        expect(r2.counts.PutObjectCommand || 0).toBe(0);
        expect(pool.query).not.toHaveBeenCalled();
    });

    it('switch on: failures wait 7 days and the next batch rotates to other pets', async () => {
        const pool = recoveryPool([row('a', 400), row('b', 300), row('c', 200), row('d', 100)]);
        const r2 = countingR2();
        const fetched = [];
        global.fetch = jest.fn(async (url) => {
            fetched.push(url);
            return { ok: false, status: 404 };
        });
        const run = (now) => bridge.runPetdexRecovery(pool, {
            r2, bucket: 'b', limit: 2, now, autoUpload: true, log: () => {},
        });
        const first = await run(T0);
        expect(first.scanned).toBe(2);
        expect(first.stillBroken).toBe(2);
        const second = await run(T0 + 30 * 60000);
        expect(second.scanned).toBe(2);
        // No slug fetched twice across the two batches: rotation, not rescan.
        expect(new Set(fetched).size).toBe(4);
        const third = await run(T0 + 60 * 60000);
        expect(third.scanned).toBe(0);
        expect(fetched.length).toBe(4);
        expect(r2.counts.PutObjectCommand || 0).toBe(0);
        const afterWeek = await run(T0 + 8 * 24 * 3600 * 1000);
        expect(afterWeek.scanned).toBe(2);
        expect(fetched.length).toBe(6);
    });

    it('switch on: success promotes to proxy URL and clears the failure record', async () => {
        const pool = recoveryPool([row('a', 100)]);
        pool.state.failures.set('a', T0 - 8 * 24 * 3600 * 1000);
        const r2 = countingR2();
        global.fetch = jest.fn(async () => ({ ok: true, arrayBuffer: async () => Buffer.from('img') }));
        const result = await bridge.runPetdexRecovery(pool, {
            r2, bucket: 'b', limit: 50, now: T0, autoUpload: true,
            apiBase: 'https://eclawbot.com', log: () => {},
        });
        expect(result.promoted).toBe(1);
        expect(r2.counts.PutObjectCommand).toBe(1);
        expect(pool.state.rows[0].asset_url).toBe('https://eclawbot.com/api/petdx/a/sprite.webp');
        expect(pool.state.rows[0].needs_recovery).toBe(false);
        expect(pool.state.failures.has('a')).toBe(false);
    });

    it('cron + manual entry points share the same switch helper', () => {
        const companion = fs.readFileSync(path.resolve(__dirname, '../../companion-api.js'), 'utf8');
        const index = fs.readFileSync(path.resolve(__dirname, '../../index.js'), 'utf8');
        expect(companion).toContain('isPetdexAutoUploadEnabled');
        expect(index).toContain('isPetdexAutoUploadEnabled');
        // Cron skip logs at most once per day.
        expect(index).toContain('petdexRecoverSkipLoggedDay');
    });
});

describe('OpenAPI Petdex action state contract', () => {
    it('documents all native Petdex action keys for entity state', () => {
        const yaml = fs.readFileSync(path.resolve(__dirname, '../../openapi.yaml'), 'utf8');
        [
            'idle',
            'running-right',
            'running-left',
            'waving',
            'jumping',
            'failed',
            'waiting',
            'running',
            'review',
        ].forEach((action) => {
            expect(yaml).toContain(action);
        });
    });
});
