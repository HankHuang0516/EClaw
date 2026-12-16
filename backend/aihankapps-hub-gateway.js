'use strict';
// 中樞代寫 Wishlist (hub Wishlist gateway, 派工 #28 P1, 2026-12-14): the muse workers used to each keep the Wishlist
// admin key in their own Secure Vault. Hank's direction (2026-12-13): 「muse只需要一把中樞金鑰就能當所有 Hank專案的
// worker」「連wishlist 金鑰都可以merge到中樞金鑰中」, and (2026-12-14) the key is issued uniformly by the work
// console. So a muse presents only its hub passcode (派工 #25) and the hub forwards the call to Wishlist, adding the
// admin key from this server's own environment (WISHLIST_ADMIN_API_KEY) — the key never leaves this server: an
// incoming x-admin-key is always dropped, and the key appears in no response and no log.
//
//   /api/aihankapps/hub/gateway/wishlist/<wishlist path>   →   WISHLIST_API_BASE + <wishlist path>
// e.g. POST …/gateway/wishlist/api/source-lead-admin/records/save forwards to
//      https://wishlist-app-production.up.railway.app/api/source-lead-admin/records/save
// so in P2 a kit tool only swaps its origin. Only the method+path pairs the platform kits actually call are
// forwarded (WHITELIST below, inventoried 2026-12-14 from the qa-playbook kit branches); anything else answers
// 403 GATEWAY_PATH_FORBIDDEN. Identities: muse-1…muse-30 (mailbox.MUSE_IDS) and dot only — duet-ro, console, commander and the
// administrator session cannot use the gateway. Photo uploads are raw image bytes (max 8 MB) forwarded untouched.
//
// Rate limits keep the hub inside Wishlist's own ceiling: 600 requests per identity per 15 minutes, 3000 in total
// per 15 minutes. The gateway forwards with x-admin-key, which Wishlist meters in its own admin budget (6000 per
// 15 minutes, websiteRateLimits.ts ADMIN_REQUEST_LIMIT), not the public 500/IP bucket; half stays for the Mac tools. Counted in memory: one server instance, passive, no timer.
// Authenticated attempts append one audit row (who, method, path, status, time — never the body) to
// aihankapps_hub_gateway_audit. Requests with a missing or wrong passcode are only counted in memory, so an
// outsider cannot flood the audit table. AIHANKAPPS_HUB_GATEWAY_DISABLED is a comma list of identities refused,
// or 'all'.
// Without WISHLIST_ADMIN_API_KEY the gateway answers 503 GATEWAY_NOT_CONFIGURED and forwards nothing.

const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');

const ALLOWED = [...mailbox.MUSE_IDS, 'dot'];
const DEFAULT_BASE = 'https://wishlist-app-production.up.railway.app';
const BODY_MAX = '8mb';
const WINDOW_MS = 15 * 60000, PER_IDENTITY = 600, TOTAL = 3000;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

// The Wishlist admin calls the platform kits actually make (qa-playbook branches wishlist/ruten-kit-20261212,
// feat/ruten-muse-browser-capture-20261212, wishlist/fb-threads-kit-20261212, wishlist/dcard-kit-20261212,
// wishlist/carousell-kit-20261212, wishlist/shopee-kit-20261213; inventoried 2026-12-14). Public reads without the
// key (GET /api/source-leads/<id>, GET /api/discovery) are not gateway business and stay off this list.
const WHITELIST = [
    ['GET', /^\/api\/source-lead-admin\/records$/],
    ['POST', /^\/api\/source-lead-admin\/records\/save$/],
    ['POST', /^\/api\/source-lead-admin\/records\/publish$/],
    ['POST', /^\/api\/source-lead-admin\/records\/reopen$/],
    ['POST', new RegExp('^/api/source-lead-admin/records/' + UUID + '/photo-uploads$')],
    ['GET', new RegExp('^/api/source-lead-admin/records/' + UUID + '/photo-uploads/operations/' + UUID + '$')],
    ['POST', new RegExp('^/api/source-lead-admin/records/' + UUID + '/photos$')],
    ['GET', new RegExp('^/api/source-lead-admin/records/' + UUID + '/history$')],
    ['GET', /^\/api\/retail-price-admin\/(candidates|pending-evaluations|evaluations|coverage|capacity|msrp-table)$/],
    ['GET', /^\/api\/retail-price-admin\/observations$/],
    ['POST', /^\/api\/retail-price-admin\/(observations|evaluate)$/],
    ['POST', new RegExp('^/api/retail-price-admin/observations/' + UUID + '/expire$')],
];
const whitelisted = (method, path) => WHITELIST.some(([m, pattern]) => m === method && pattern.test(path));

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_gateway_audit (
        id BIGSERIAL PRIMARY KEY, identity TEXT, method TEXT NOT NULL, path TEXT NOT NULL,
        status INTEGER NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    'CREATE INDEX IF NOT EXISTS idx_aihankapps_hub_gateway_audit_at ON aihankapps_hub_gateway_audit (created_at DESC)',
];
const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
    if (!preparations.has(pool)) {
        const promise = (async () => { for (const sql of SCHEMA) await pool.query(sql); })().catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}

function disabledOf(env = process.env) {
    return new Set(String(env.AIHANKAPPS_HUB_GATEWAY_DISABLED || '').split(',').map(s => s.trim()).filter(Boolean));
}

// Sliding-window counters, pruned on use. `take` answers false (and records nothing) when either ceiling is hit.
function createLimiter({ now = Date.now, perIdentity = PER_IDENTITY, total = TOTAL, windowMs = WINDOW_MS } = {}) {
    const hits = new Map(); // identity → [timestamps]
    let all = [];
    return {
        take(identity) {
            const at = now(), since = at - windowMs;
            all = all.filter(t => t > since);
            const mine = (hits.get(identity) || []).filter(t => t > since);
            if (mine.length >= perIdentity || all.length >= total) { hits.set(identity, mine); return false; }
            mine.push(at); all.push(at); hits.set(identity, mine);
            return true;
        },
    };
}

// mount(router, { getPool, secret, version, disabled, env, fetchImpl, now, log, limits })
//   secret: the same JWT_SECRET the mailbox passcodes derive from. env carries WISHLIST_API_BASE,
//   WISHLIST_ADMIN_API_KEY and AIHANKAPPS_HUB_GATEWAY_DISABLED (read per request, so tests can flip them).
//   fetchImpl(url, init) → Response-like { status, headers.get(name), arrayBuffer() }; defaults to global fetch.
function mount(router, { getPool, secret, version, disabled, env = process.env, fetchImpl, now = Date.now, log = console, limits } = {}) {
    const limiter = createLimiter({ now, ...(limits || {}) });
    let unauthorizedCount = 0;
    const raw = express.raw({ type: () => true, limit: BODY_MAX });
    const failWith = (res, status, error) => res.status(status).json({ success: false, error });

    async function audit(identity, method, path, status) {
        try {
            await prepare(getPool());
            await getPool().query('INSERT INTO aihankapps_hub_gateway_audit (identity, method, path, status) VALUES ($1, $2, $3, $4)',
                [identity, method, path, status]);
        } catch (error) {
            // Auditing must not break the call it records; the failure itself is logged without any body or key.
            log.error('[AiHankAppsHub] gateway audit failed:', error.message);
        }
    }

    router.all('/gateway/wishlist/*', (req, res) => {
        // The Wishlist path is everything after the gateway prefix; the query string rides along untouched.
        const path = req.path.slice('/gateway/wishlist'.length) || '/';
        const answer = async (status, error) => { await audit(req.gatewayIdentity || null, req.method, path, status); return failWith(res, status, error); };

        const header = req.get('authorization');
        const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
        const identity = match ? mailbox.identify(secret, match[1], { version, disabled }) : null;
        if (!identity) { unauthorizedCount += 1; return failWith(res, 401, 'GATEWAY_UNAUTHORIZED'); }
        req.gatewayIdentity = identity;
        if (!ALLOWED.includes(identity)) return answer(403, 'GATEWAY_IDENTITY_FORBIDDEN');
        const off = disabledOf(env);
        if (off.has('all') || off.has(identity)) return answer(403, 'GATEWAY_DISABLED');
        if (!whitelisted(req.method, path)) return answer(403, 'GATEWAY_PATH_FORBIDDEN');
        const adminKey = env.WISHLIST_ADMIN_API_KEY;
        if (!adminKey) return answer(503, 'GATEWAY_NOT_CONFIGURED');
        if (!limiter.take(identity)) {
            return audit(identity, req.method, path, 429).then(() => res.set('Retry-After', '900') && failWith(res, 429, 'GATEWAY_RATE_LIMIT'));
        }

        // Read the body raw (JSON and photo bytes alike), capped at 8 MB, and forward it untouched.
        return raw(req, res, async error => {
            if (error) return answer(error.type === 'entity.too.large' ? 413 : 400, error.type === 'entity.too.large' ? 'GATEWAY_BODY_TOO_LARGE' : 'GATEWAY_SHAPE');
            const base = String(env.WISHLIST_API_BASE || DEFAULT_BASE).replace(/\/+$/, '');
            const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
            const headers = { 'x-admin-key': adminKey };
            // Only the content type and accept travel; the caller's x-admin-key, authorization and cookies never do.
            if (req.get('content-type')) headers['content-type'] = req.get('content-type');
            if (req.get('accept')) headers.accept = req.get('accept');
            // Photo bytes arrive raw (the server's global JSON parser skips image/*); a JSON body the global
            // parser already read is re-serialised — same JSON, forwarded as application/json. The headers tell
            // an actually-sent empty {} or [] apart from the parser's default {} when no body was sent.
            const sentJsonBody = /json/i.test(req.get('content-type') || '')
                && (Number(req.get('content-length')) > 0 || Boolean(req.get('transfer-encoding')));
            let body;
            if (Buffer.isBuffer(req.body) && req.body.length) body = req.body;
            else if (req.body && typeof req.body === 'object' && (Object.keys(req.body).length || sentJsonBody)) body = JSON.stringify(req.body);
            else if (typeof req.body === 'string' && req.body) body = req.body;
            let upstream;
            try {
                upstream = await (fetchImpl || fetch)(base + path + query, {
                    method: req.method, headers, body, redirect: 'error', signal: AbortSignal.timeout(90000),
                });
            } catch (fetchError) {
                log.error('[AiHankAppsHub] gateway forward failed:', identity, req.method, path, fetchError.message);
                return answer(502, 'GATEWAY_UPSTREAM_UNAVAILABLE');
            }
            const payload = Buffer.from(await upstream.arrayBuffer());
            await audit(identity, req.method, path, upstream.status);
            log.log('[AiHankAppsHub] gateway:', identity, req.method, path, upstream.status);
            const type = upstream.headers && typeof upstream.headers.get === 'function' && upstream.headers.get('content-type');
            if (type) res.set('Content-Type', type);
            return res.status(upstream.status).end(payload);
        });
    });

    return { unauthorizedCount: () => unauthorizedCount };
}

module.exports = { SCHEMA, ALLOWED, WHITELIST, whitelisted, disabledOf, createLimiter, prepare, mount,
    DEFAULT_BASE, PER_IDENTITY, TOTAL, WINDOW_MS };
