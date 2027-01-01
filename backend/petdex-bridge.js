/**
 * Petdex Bridge — mirrors crafter-station/petdex public gallery into our
 * companions table as `scope='community'` rows with `asset_type='spritesheet'`.
 *
 * Why: 自有目錄只有 5 隻 (3 物種)；對接 Petdex 1779 隻可一次補滿瀏覽量。Petdex
 * 是 MIT-licensed 公開 gallery (https://github.com/crafter-station/petdex).
 *
 * Phase 2 (PR #3176 spec) — sprite binaries are self-hosted in EClaw R2 at
 * `petdx-sprites/{slug}/sprite.webp`, served from a public proxy at
 * `/api/petdx/:slug/sprite.webp`. The upstream raillyhugo Worker is no
 * longer a runtime dependency — bridge fetches at sync time, caches the
 * bytes on our R2, and writes the EClaw-owned URL into the descriptor.
 *
 * Sprite convention (from crafter-station/petdex packages/petdex-desktop/src/main.zig):
 *   - Sheet 1536×1872, COLS=8 ROWS=9, every frame 192×208.
 *   - Row 0 idle (variable), row 1 running-right (8f), row 2 running-left (8f),
 *     row 3 waving (4f), row 4 jumping (5f), row 5 failed (8f),
 *     row 6 waiting (6f), row 7 running (6f), row 8 review (6f).
 *
 * Our state mapping (EClaw companion state / native Petdex action → Petdex animation row):
 *   IDLE → 0(idle), BUSY → 7(running), WALKING → 1(running-right),
 *   SLEEPING → 6(waiting), EXCITED → 4(jumping), HAPPY → 3(waving),
 *   plus native Petdex actions idle/running-right/running-left/waving/jumping/
 *   failed/waiting/running/review.
 */

const { listLocalPetdxSlugs } = require('./petdx-local');

const MANIFEST_URL = 'https://petdex.crafter.run/api/manifest';
const R2_KEY_PREFIX = 'petdx-sprites';
const PROXY_PATH_PREFIX = '/api/petdx';

// ── Community sprite same-origin proxy (ORB fix) ─────────────────────
// Community/partner pets whose sprite bytes failed to self-host in R2
// (needs_recovery) keep the EXTERNAL CDN URL `https://assets.petdex.dev/
// pets/<slug>/sprite.webp`. The browser ORB-blocks that cross-origin webp
// (Chrome Opaque Response Blocking — curl 200, browser net::ERR_BLOCKED_BY_ORB),
// so the companion browser renders the 🦞 fallback for every partner. We
// rewrite those URLs to a same-origin proxy path served by petdex-route.js;
// a same-origin response is outside ORB's scope. SSRF-safe: the proxy host
// + path shape are hard literals and only a charset-validated slug varies.
const COMMUNITY_SPRITE_HOST = 'assets.petdex.dev';
const COMMUNITY_PROXY_PATH_PREFIX = `${PROXY_PATH_PREFIX}/community`;
const COMMUNITY_SLUG_PATTERN = /^[a-z0-9_-]+$/i;
const COMMUNITY_SPRITE_URL_RE =
    /^https?:\/\/assets\.petdex\.dev\/pets\/([a-z0-9_-]+)\/sprite\.webp(?:[?#].*)?$/i;

// Extract the slug from an external community sprite URL, or null if the URL
// is not an exact assets.petdex.dev/pets/<slug>/sprite.webp shape.
function communitySpriteSlugFromUrl(url) {
    if (typeof url !== 'string') return null;
    const m = url.match(COMMUNITY_SPRITE_URL_RE);
    return m ? m[1] : null;
}

// Rewrite an external community sprite URL to the same-origin proxy path.
// Non-matching URLs (already proxied, R2-hosted, avatar.webp, null) pass
// through unchanged — the rewrite is a no-op for everything but the ORB case.
function rewriteCommunitySpriteUrl(url) {
    const slug = communitySpriteSlugFromUrl(url);
    return slug ? `${COMMUNITY_PROXY_PATH_PREFIX}/${slug}/sprite.webp` : url;
}

// Apply the rewrite to descriptor.asset.url (the URL the renderer actually
// loads), returning a shallow clone so callers never mutate the DB row's
// descriptor. Returns the input untouched when nothing needs rewriting.
function rewriteDescriptorSpriteUrl(descriptor) {
    if (!descriptor || typeof descriptor !== 'object') return descriptor;
    const asset = descriptor.asset;
    if (!asset || typeof asset.url !== 'string') return descriptor;
    const rewritten = rewriteCommunitySpriteUrl(asset.url);
    if (rewritten === asset.url) return descriptor;
    return { ...descriptor, asset: { ...asset, url: rewritten } };
}

// Animation table — rows + per-frame durations in milliseconds. The idle row
// uses variable durations per frame (matches petdex desktop); all other rows
// use a single `dur` plus an optional `last` for the trailing frame.
const PETDEX_ANIMATIONS = {
    idle:           { row: 0, frames: [280, 110, 110, 140, 140, 320] },
    'running-right':{ row: 1, count: 8, dur: 120, last: 220 },
    'running-left': { row: 2, count: 8, dur: 120, last: 220 },
    waving:         { row: 3, count: 4, dur: 140, last: 280 },
    jumping:        { row: 4, count: 5, dur: 140, last: 280 },
    failed:         { row: 5, count: 8, dur: 140, last: 240 },
    waiting:        { row: 6, count: 6, dur: 150, last: 260 },
    running:        { row: 7, count: 6, dur: 120, last: 220 },
    review:         { row: 8, count: 6, dur: 150, last: 280 },
};

const STATE_TO_ANIMATION = {
    IDLE:     'idle',
    BUSY:     'running',
    WALKING:  'running-right',
    SLEEPING: 'waiting',
    EXCITED:  'jumping',
    HAPPY:    'waving',
    idle:     'idle',
    'running-right': 'running-right',
    'running-left':  'running-left',
    waving:   'waving',
    jumping:  'jumping',
    failed:   'failed',
    waiting:  'waiting',
    running:  'running',
    review:   'review',
};

const KIND_TO_CATEGORY = {
    creature:  'animal',
    character: 'human',
    object:    'mascot',
};

const SHEET_COLS = 8;
const SHEET_ROWS = 9;
const FRAME_WIDTH = 192;
const FRAME_HEIGHT = 208;

async function fetchPetdexManifest() {
    const res = await fetch(MANIFEST_URL, {
        headers: { 'Accept': 'application/json', 'User-Agent': 'EClaw-petdex-bridge/1.0' },
    });
    if (!res.ok) {
        throw new Error(`Petdex manifest fetch failed: HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!data || !Array.isArray(data.pets)) {
        throw new Error('Petdex manifest shape invalid (expected .pets array)');
    }
    return data.pets;
}

function buildDescriptor(pet) {
    const animations = {};
    for (const [name, anim] of Object.entries(PETDEX_ANIMATIONS)) {
        animations[name] = { row: anim.row };
        if (Array.isArray(anim.frames)) {
            animations[name].frames = anim.frames;
        } else {
            animations[name].count = anim.count;
            animations[name].dur = anim.dur;
            if (anim.last != null) animations[name].last = anim.last;
        }
    }

    const stateAssets = {};
    for (const [state, animName] of Object.entries(STATE_TO_ANIMATION)) {
        stateAssets[state] = { animation: animName, loop: true };
    }

    return {
        id: `petdex-${pet.slug}`,
        name: pet.displayName,
        kind: pet.kind || 'object',
        assetType: 'spritesheet',
        asset: {
            url: pet.spritesheetUrl,
            cols: SHEET_COLS,
            rows: SHEET_ROWS,
            frameWidth: FRAME_WIDTH,
            frameHeight: FRAME_HEIGHT,
            animations,
        },
        supportedStates: Object.keys(STATE_TO_ANIMATION),
        stateAssets,
        sourceAttribution: {
            project: 'crafter-station/petdex',
            license: 'MIT',
            slug: pet.slug,
            submittedBy: pet.submittedBy || null,
            petJsonUrl: pet.petJsonUrl || null,
            zipUrl: pet.zipUrl || null,
        },
    };
}

// Phase 2 (#3176 spec §3.3): fetch sprite bytes from upstream + cache in EClaw R2.
// Returns { ok, cached, status, bytes } so the caller can distinguish a true
// upstream not-found from an R2 auth/config failure (per #1 sign-off guardrail).
async function fetchAndUploadSprite({ r2, bucket, slug, upstreamUrl, log }) {
    const key = `${R2_KEY_PREFIX}/${slug}/sprite.webp`;
    if (!r2 || !bucket) {
        return { ok: false, reason: 'r2_unconfigured', key };
    }

    // No HeadObject here, ever: callers that need to know what already
    // exists list the prefix once (syncPetdexCatalog) and only call this
    // for keys known to be missing. Per-object HEADs on every boot were
    // burning the R2 free read quota (board card 1486).
    let upstream;
    try {
        // Petdex's raillyhugo Worker enforces a Referer allowlist matching the
        // origin scheme + host + trailing slash. The CLI sends exactly this
        // header (see crafter-station/petdex packages/petdex-cli function wF).
        // Without the trailing slash the Worker returns 403; with it, 200.
        // We mirror the CLI so the bridge sees the same surface as a user
        // running `npx petdex install <slug>`.
        upstream = await fetch(upstreamUrl, {
            headers: {
                'User-Agent': 'EClaw-petdex-bridge/2.0',
                'Referer': 'https://petdex.crafter.run/',
            },
        });
    } catch (err) {
        return { ok: false, reason: 'upstream_fetch_error', key, error: err.message };
    }
    if (!upstream.ok) {
        return { ok: false, reason: 'upstream_not_ok', key, status: upstream.status };
    }
    const buf = Buffer.from(await upstream.arrayBuffer());

    try {
        const { PutObjectCommand } = require('@aws-sdk/client-s3');
        await r2.send(new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: buf,
            ContentType: 'image/webp',
            CacheControl: 'public, max-age=31536000, immutable',
        }));
    } catch (err) {
        log('error', 'petdex-bridge', `[Petdex] R2 PUT ${key} failed: ${err.message}`);
        return { ok: false, reason: 'r2_put_failed', key };
    }
    return { ok: true, cached: false, key, bytes: buf.length };
}

function spriteProxyUrl(apiBase, slug) {
    return `${apiBase}${PROXY_PATH_PREFIX}/${slug}/sprite.webp`;
}

async function upsertPetdexCompanion(pool, pet, { r2, bucket, apiBase, log, spriteResult }) {
    const id = `petdex-${pet.slug}`;
    const category = KIND_TO_CATEGORY[pet.kind] || 'mascot';
    const supportedStates = Object.keys(STATE_TO_ANIMATION);
    const tags = ['petdex', pet.kind || 'creature'];
    const now = Date.now();

    // Phase 2: try to self-host the sprite. On success, the descriptor + DB
    // columns point at the EClaw-owned proxy URL. On any failure, fall back
    // to the upstream URL so the Phase 1 renderer emoji fallback still fires.
    const upload = spriteResult || (isPetdexAutoUploadEnabled()
        ? await fetchAndUploadSprite({
            r2, bucket, slug: pet.slug, upstreamUrl: pet.spritesheetUrl, log,
        })
        : { ok: false, reason: 'missing_auto_upload_off' });
    const url = upload.ok ? spriteProxyUrl(apiBase, pet.slug) : pet.spritesheetUrl;
    const needsRecovery = !upload.ok;
    const descriptor = buildDescriptor({ ...pet, spritesheetUrl: url });

    await pool.query(
        `INSERT INTO companions (
            id, name, version, author_entity_id, device_id,
            descriptor, asset_type, asset_url, avatar_url, thumbnail_url,
            supported_states, scope, status, license, category,
            mood, color, tags, needs_recovery,
            created_at, updated_at, published_at
        ) VALUES (
            $1, $2, '1.0.0', NULL, NULL,
            $3::jsonb, 'spritesheet', $4, $5, $5,
            $6::jsonb, 'community', 'published', 'MIT', $7,
            NULL, NULL, $8::jsonb, $10,
            $9, $9, $9
        )
        ON CONFLICT (id) DO UPDATE SET
            name = EXCLUDED.name,
            descriptor = EXCLUDED.descriptor,
            asset_url = EXCLUDED.asset_url,
            avatar_url = EXCLUDED.avatar_url,
            thumbnail_url = EXCLUDED.thumbnail_url,
            supported_states = EXCLUDED.supported_states,
            category = EXCLUDED.category,
            tags = EXCLUDED.tags,
            needs_recovery = EXCLUDED.needs_recovery,
            updated_at = EXCLUDED.updated_at
        `,
        [
            id,
            pet.displayName || pet.slug,
            JSON.stringify(descriptor),
            url,
            url,
            JSON.stringify(supportedStates),
            category,
            JSON.stringify(tags),
            now,
            needsRecovery,
        ],
    );
    return upload;
}

// Lazy default-construct an R2 client from env if the caller didn't pass one.
// Keeps backward-compat with the original (pool, logger) signature and lets
// existing prod callers in companion-api.js work without any change.
function defaultR2Client() {
    if (!process.env.R2_ACCOUNT_ID || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY) {
        return null;
    }
    try {
        const { S3Client } = require('@aws-sdk/client-s3');
        return new S3Client({
            region: 'auto',
            endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
            credentials: {
                accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
                secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
            },
        });
    } catch (_) {
        return null;
    }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const FAILURE_RETRY_MS = 7 * DAY_MS;

// The ONE auto-upload switch, shared by every path that can write a sprite
// to R2: the daily sync, the 30-minute recovery cron, and the manual
// POST /petdex-recover route (board card 1486). OFF unless explicitly
// enabled — the R2 free space is account-wide and nearly full, so turning
// this on needs the commander's approval. Accepts an explicit override
// (boolean or '1') for tests/callers, else reads the env var.
function isPetdexAutoUploadEnabled(override) {
    if (override != null) return override === true || override === '1';
    return process.env.PETDEX_AUTO_UPLOAD_SPRITES === '1';
}

const PETDEX_AUTO_UPLOAD_OFF_REASON =
    'PETDEX_AUTO_UPLOAD_SPRITES 未開啟（需設為 1），未抓上游、未寫 R2';

// List every existing sprite key under the prefix, 1,000 per request.
// Throws on any page failure: a partial list must never be treated as
// "the rest is missing" (that would re-upload / mislabel existing pets).
async function listExistingSpriteKeys(r2, bucket) {
    const { ListObjectsV2Command } = require('@aws-sdk/client-s3');
    const keys = new Set();
    let existingBytes = 0;
    let listCalls = 0;
    let token;
    do {
        const page = await r2.send(new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: `${R2_KEY_PREFIX}/`,
            MaxKeys: 1000,
            ContinuationToken: token,
        }));
        listCalls++;
        for (const obj of page.Contents || []) {
            if (obj && obj.Key) {
                keys.add(obj.Key);
                existingBytes += Number(obj.Size) || 0;
            }
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
        if (page.IsTruncated && !token) {
            throw new Error('R2 list truncated without continuation token');
        }
    } while (token);
    return { keys, existingBytes, listCalls };
}

async function ensureSyncTables(pool) {
    await pool.query(`CREATE TABLE IF NOT EXISTS petdex_sync_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        last_run_at BIGINT
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS petdex_sprite_failures (
        slug TEXT PRIMARY KEY,
        failed_at BIGINT NOT NULL,
        reason TEXT
    )`);
}

async function recordSpriteFailure(pool, slug, now, reason) {
    await pool.query(
        `INSERT INTO petdex_sprite_failures (slug, failed_at, reason)
         VALUES ($1, $2, $3)
         ON CONFLICT (slug) DO UPDATE
            SET failed_at = EXCLUDED.failed_at, reason = EXCLUDED.reason`,
        [slug, now, reason || 'unknown'],
    );
}

async function clearSpriteFailure(pool, slug) {
    await pool.query(
        `DELETE FROM petdex_sprite_failures WHERE slug = $1`,
        [slug],
    );
}

// Atomically claim today's run. The conditional UPDATE is the lock: two
// containers racing, only one sees rowCount 1; the loser (and every boot
// for the next 24h) skips without touching R2. A run that fails midway
// keeps its claim, so the retry happens the next day, not in a boot loop.
async function claimDailyRun(pool, now) {
    await ensureSyncTables(pool);
    await pool.query(
        `INSERT INTO petdex_sync_state (id, last_run_at) VALUES (1, NULL)
         ON CONFLICT (id) DO NOTHING`,
    );
    const claimed = await pool.query(
        `UPDATE petdex_sync_state SET last_run_at = $1
          WHERE id = 1 AND (last_run_at IS NULL OR last_run_at <= $2)
          RETURNING last_run_at`,
        [now, now - DAY_MS],
    );
    return claimed.rowCount === 1;
}

async function syncPetdexCatalog(pool, options = {}) {
    // Old positional shape: syncPetdexCatalog(pool, logger). New shape:
    // syncPetdexCatalog(pool, { r2, bucket, apiBase, serverLog, now,
    // autoUpload, pets }). Manual POST /petdex-sync uses this same path,
    // so it obeys the same once-a-day gate and never HEADs per pet.
    if (typeof options === 'function') options = { serverLog: options };
    const log = typeof options.serverLog === 'function' ? options.serverLog : console.log;
    const r2 = options.r2 || defaultR2Client();
    const bucket = options.bucket || process.env.R2_BUCKET_NAME || 'eclaw-files';
    const apiBase = options.apiBase
        || process.env.PUBLIC_BASE_URL
        || process.env.BASE_URL
        || process.env.API_BASE
        || 'https://eclawbot.com';
    const now = typeof options.now === 'number' ? options.now : Date.now();
    // Auto-uploading missing sprites is OFF unless explicitly enabled:
    // the R2 free space is account-wide and nearly full, so turning this
    // on needs the commander's approval (board card 1486). While off we
    // still compare daily and only count what is missing.
    const autoUpload = isPetdexAutoUploadEnabled(options.autoUpload);

    const result = {
        total: 0, inserted: 0, failed: 0, needsRecovery: 0, cached: 0,
        listCalls: 0, missing: 0, uploaded: 0, uploadFailed: 0,
        skippedRecentFailures: 0, existingBytes: 0, autoUpload,
        skipped: null,
    };
    if (!r2 || !bucket) {
        result.skipped = 'r2_unconfigured';
        log('warn', 'petdex-bridge', '[Petdex] sync skipped: R2 not configured');
        return result;
    }
    let claimed;
    try {
        claimed = await claimDailyRun(pool, now);
    } catch (err) {
        result.skipped = 'claim_failed';
        result.failed = 1;
        log('error', 'petdex-bridge', `[Petdex] sync claim failed: ${err.message}`);
        return result;
    }
    if (!claimed) {
        result.skipped = 'already_ran_today';
        log('info', 'petdex-bridge', '[Petdex] sync skipped: already ran within 24h');
        return result;
    }

    try {
        const pets = options.pets || await fetchPetdexManifest();
        result.total = pets.length;
        const existing = await listExistingSpriteKeys(r2, bucket);
        // Sprites served from the host disk count as existing too. Without this,
        // emptying the R2 copy would flip every pet back to the upstream URL.
        for (const slug of await listLocalPetdxSlugs()) {
            existing.keys.add(`${R2_KEY_PREFIX}/${slug}/sprite.webp`);
        }
        result.listCalls = existing.listCalls;
        result.existingBytes = existing.existingBytes;

        const failureRows = await pool.query(
            `SELECT slug, failed_at FROM petdex_sprite_failures`,
        );
        const recentFailures = new Map(
            (failureRows.rows || []).map((r) => [r.slug, Number(r.failed_at)]),
        );

        for (const pet of pets) {
            if (!pet || !pet.slug || !pet.spritesheetUrl) {
                result.failed++;
                continue;
            }
            const key = `${R2_KEY_PREFIX}/${pet.slug}/sprite.webp`;
            let spriteResult;
            if (existing.keys.has(key)) {
                spriteResult = { ok: true, cached: true, key };
                result.cached++;
            } else {
                result.missing++;
                const failedAt = recentFailures.get(pet.slug);
                if (!autoUpload) {
                    spriteResult = { ok: false, reason: 'missing_auto_upload_off', key };
                } else if (failedAt != null && now - failedAt < FAILURE_RETRY_MS) {
                    result.skippedRecentFailures++;
                    spriteResult = { ok: false, reason: 'recent_failure', key };
                } else {
                    spriteResult = await fetchAndUploadSprite({
                        r2, bucket, slug: pet.slug, upstreamUrl: pet.spritesheetUrl, log,
                    });
                    if (spriteResult.ok) {
                        result.uploaded++;
                        await clearSpriteFailure(pool, pet.slug);
                    } else {
                        result.uploadFailed++;
                        await recordSpriteFailure(pool, pet.slug, now, spriteResult.reason);
                    }
                }
            }
            try {
                await upsertPetdexCompanion(pool, pet, {
                    r2, bucket, apiBase, log, spriteResult,
                });
                result.inserted++;
                if (!spriteResult.ok) result.needsRecovery++;
            } catch (err) {
                result.failed++;
                if (result.failed <= 3) {
                    log('warn', 'petdex-bridge', `[Petdex] upsert ${pet.slug} failed: ${err.message}`);
                }
            }
        }
    } catch (err) {
        // Manifest or list failure: abort before treating anything as
        // missing. The daily claim stands; tomorrow retries.
        result.failed++;
        result.error = err.message;
        log('error', 'petdex-bridge', `[Petdex] sync failed: ${err.message}`);
    }
    log('info', 'petdex-bridge',
        `[Petdex] daily sync listCalls=${result.listCalls} missing=${result.missing} ` +
        `uploaded=${result.uploaded} uploadFailed=${result.uploadFailed} ` +
        `skippedRecentFailures=${result.skippedRecentFailures} ` +
        `existingBytes=${result.existingBytes} autoUpload=${autoUpload ? 1 : 0} ` +
        `ok=${result.inserted} cached=${result.cached} needs_recovery=${result.needsRecovery} ` +
        `failed=${result.failed} total=${result.total}`);
    return result;
}

// Recovery sweep for needs_recovery companions (orphan slugs the manifest
// sync no longer touches). Shared by the 30-minute cron in index.js and the
// manual POST /petdex-recover route. Board card 1486: this path MUST obey
// the same auto-upload switch as the daily sync — with the switch off it
// returns before any DB query, upstream fetch, or R2 write. With it on, a
// pet that failed within 7 days is excluded by the query itself, and rows
// are taken oldest-first, so each batch rotates to the next pets instead
// of rescanning the same front of the queue.
async function runPetdexRecovery(pool, options = {}) {
    const log = typeof options.log === 'function' ? options.log : console.log;
    const autoUpload = isPetdexAutoUploadEnabled(options.autoUpload);
    if (!autoUpload) {
        return {
            scanned: 0, promoted: 0, stillBroken: 0, errors: [],
            skipped: 'auto_upload_off', autoUpload: false,
            reason: PETDEX_AUTO_UPLOAD_OFF_REASON,
        };
    }
    const safeLimit = Math.max(1, Math.min(parseInt(options.limit, 10) || 50, 500));
    const base = options.apiBase
        || process.env.PUBLIC_BASE_URL
        || process.env.BASE_URL
        || process.env.API_BASE
        || 'https://eclawbot.com';
    const now = typeof options.now === 'number' ? options.now : Date.now();
    const r2 = options.r2 || defaultR2Client();
    const bucket = options.bucket || process.env.R2_BUCKET_NAME || 'eclaw-files';
    if (!r2 || !bucket) {
        throw new Error('R2 not configured (credentials missing)');
    }

    await ensureSyncTables(pool);
    const rows = (await pool.query(
        `SELECT c.id, c.asset_url, c.descriptor
           FROM companions c
           LEFT JOIN petdex_sprite_failures f
             ON f.slug = substring(c.id FROM 8)
          WHERE c.asset_type = 'spritesheet'
            AND (c.needs_recovery = TRUE OR c.asset_url NOT LIKE $1)
            AND c.id LIKE 'petdex-%'
            AND (f.failed_at IS NULL OR f.failed_at <= $2)
          ORDER BY COALESCE(f.failed_at, 0) ASC, c.updated_at ASC, c.id ASC
          LIMIT $3`,
        [`%${PROXY_PATH_PREFIX}/%`, now - FAILURE_RETRY_MS, safeLimit],
    )).rows;

    let promoted = 0;
    let stillBroken = 0;
    const errors = [];

    for (const row of rows) {
        const slug = row.id.replace(/^petdex-/, '');
        const upstreamUrl = row.asset_url;
        if (!slug || !upstreamUrl) {
            stillBroken++;
            if (slug) await recordSpriteFailure(pool, slug, now, 'missing_upstream_url');
            continue;
        }
        const upload = await fetchAndUploadSprite({
            r2, bucket, slug, upstreamUrl, log,
        });
        if (!upload.ok) {
            stillBroken++;
            await recordSpriteFailure(pool, slug, now, upload.reason);
            if (errors.length < 5) errors.push({ slug, reason: upload.reason });
            continue;
        }
        const newUrl = spriteProxyUrl(base, slug);
        let descriptor = row.descriptor;
        if (typeof descriptor === 'string') {
            try { descriptor = JSON.parse(descriptor); } catch (_) { descriptor = null; }
        }
        if (descriptor && descriptor.asset) descriptor.asset.url = newUrl;
        await pool.query(
            `UPDATE companions
                SET asset_url = $1,
                    avatar_url = $1,
                    thumbnail_url = $1,
                    descriptor = COALESCE($2::jsonb, descriptor),
                    needs_recovery = FALSE,
                    updated_at = $3
              WHERE id = $4`,
            [newUrl, descriptor ? JSON.stringify(descriptor) : null, now, row.id],
        );
        await clearSpriteFailure(pool, slug);
        promoted++;
    }

    return { scanned: rows.length, promoted, stillBroken, errors, skipped: null, autoUpload: true };
}

module.exports = {
    syncPetdexCatalog,
    runPetdexRecovery,
    isPetdexAutoUploadEnabled,
    PETDEX_AUTO_UPLOAD_OFF_REASON,
    listExistingSpriteKeys,
    claimDailyRun,
    fetchPetdexManifest,
    fetchAndUploadSprite,
    upsertPetdexCompanion,
    spriteProxyUrl,
    buildDescriptor,
    PETDEX_ANIMATIONS,
    STATE_TO_ANIMATION,
    KIND_TO_CATEGORY,
    SHEET_COLS,
    SHEET_ROWS,
    FRAME_WIDTH,
    FRAME_HEIGHT,
    MANIFEST_URL,
    R2_KEY_PREFIX,
    PROXY_PATH_PREFIX,
    COMMUNITY_SPRITE_HOST,
    COMMUNITY_PROXY_PATH_PREFIX,
    COMMUNITY_SLUG_PATTERN,
    COMMUNITY_SPRITE_URL_RE,
    communitySpriteSlugFromUrl,
    rewriteCommunitySpriteUrl,
    rewriteDescriptorSpriteUrl,
};
