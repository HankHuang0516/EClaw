'use strict';

// 看板 #293 item 6 (backend batch): recent/pins cross-device sync.
// One row per verified identity; only {href,title} link items are stored
// (no credentials, no page content). Auth mirrors the task board: agent
// passcode (Bearer), passcode session, or the same-origin administrator
// session (identity 'hank'). Each identity reads/writes only its own row.

const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');

const TABLE = 'aihankapps_hub_prefs';
const MAX_ITEMS = 30;
const HREF_MAX = 600;
const TITLE_MAX = 200;
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
        identity TEXT PRIMARY KEY,
        recent JSONB NOT NULL DEFAULT '[]'::jsonb,
        pins JSONB NOT NULL DEFAULT '[]'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
];

function fail(code, status) {
    throw Object.assign(new Error(code), { code, status });
}

// Only http(s), hash and same-site relative hrefs; anything else is dropped.
function cleanItem(item) {
    if (!item || typeof item !== 'object') return null;
    const href = typeof item.href === 'string' ? item.href.trim() : '';
    if (!href || href.length > HREF_MAX) return null;
    if (!(/^https?:\/\//i.test(href) || href.startsWith('#') || href.startsWith('/'))) return null;
    const title = typeof item.title === 'string' ? item.title.slice(0, TITLE_MAX) : '';
    return { href, title };
}
function cleanList(list) {
    if (!Array.isArray(list)) fail('PREFS_SHAPE', 400);
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const clean = cleanItem(item);
        if (!clean || seen.has(clean.href)) continue;
        seen.add(clean.href);
        out.push(clean);
        if (out.length >= MAX_ITEMS) break;
    }
    return out;
}
function cleanPrefs(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('PREFS_SHAPE', 400);
    const keys = Object.keys(body);
    if (!keys.length || keys.some(k => k !== 'recent' && k !== 'pins')) fail('PREFS_SHAPE', 400);
    const out = {};
    if ('recent' in body) out.recent = cleanList(body.recent);
    if ('pins' in body) out.pins = cleanList(body.pins);
    return out;
}

let prepared = null;
function prepare(pool) {
    if (!prepared) {
        prepared = (async () => { for (const sql of SCHEMA) await pool.query(sql); })()
            .catch(error => { prepared = null; throw error; });
    }
    return prepared;
}
async function readPrefs(pool, identity) {
    await prepare(pool);
    const { rows } = await pool.query(
        `SELECT recent, pins, updated_at FROM ${TABLE} WHERE identity = $1`, [identity]);
    if (!rows.length) return { recent: [], pins: [], updatedAt: null };
    return {
        recent: cleanList(rows[0].recent || []),
        pins: cleanList(rows[0].pins || []),
        updatedAt: rows[0].updated_at ? new Date(rows[0].updated_at).getTime() : null,
    };
}
async function writePrefs(pool, identity, prefs) {
    await prepare(pool);
    const current = await readPrefs(pool, identity);
    const recent = 'recent' in prefs ? prefs.recent : current.recent;
    const pins = 'pins' in prefs ? prefs.pins : current.pins;
    const { rows } = await pool.query(
        `INSERT INTO ${TABLE} (identity, recent, pins, updated_at)
         VALUES ($1, $2::jsonb, $3::jsonb, NOW())
         ON CONFLICT (identity) DO UPDATE
           SET recent = EXCLUDED.recent, pins = EXCLUDED.pins, updated_at = NOW()
         RETURNING updated_at`,
        [identity, JSON.stringify(recent), JSON.stringify(pins)]);
    return { recent, pins, updatedAt: new Date(rows[0].updated_at).getTime() };
}

function mount(router, { getPool, secret, isAdmin, sessionIdentity, isReady = () => true,
    version, disabled, log = console } = {}) {
    const api = express.Router();
    const reply = (res, status, error) => res.status(status).json({ success: false, error });
    const guard = work => async (req, res, next) => {
        try { return await work(req, res, next); }
        catch (error) {
            if (error.code === 'PREFS_SHAPE') return reply(res, 400, 'PREFS_SHAPE');
            if (error.code === 'PREFS_UNAUTHORIZED') return reply(res, 401, 'PREFS_UNAUTHORIZED');
            log.error('[AiHankAppsHub] prefs request failed');
            return reply(res, 503, 'PREFS_UNAVAILABLE');
        }
    };
    api.use(guard(async (req, res, next) => {
        const header = req.get('authorization');
        const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
        const actor = (match && mailbox.identify(secret, match[1], { version, disabled }))
            || (typeof sessionIdentity === 'function' ? sessionIdentity(req) : null);
        if (actor) req.prefsIdentity = actor;
        else if (await isAdmin?.(req)) req.prefsIdentity = 'hank';
        else fail('PREFS_UNAUTHORIZED', 401);
        if (!isReady()) return reply(res, 503, 'PREFS_UNAVAILABLE');
        return next();
    }));
    api.get('/', guard(async (req, res) => res.json({
        success: true, me: req.prefsIdentity, prefs: await readPrefs(getPool(), req.prefsIdentity),
    })));
    api.put('/', express.json({ limit: '32kb' }), guard(async (req, res) => res.json({
        success: true, me: req.prefsIdentity,
        prefs: await writePrefs(getPool(), req.prefsIdentity, cleanPrefs(req.body)),
    })));
    api.use((_req, res) => reply(res, 405, 'PREFS_METHOD'));
    router.use('/prefs', api);
}

module.exports = { SCHEMA, MAX_ITEMS, cleanItem, cleanList, cleanPrefs, readPrefs, writePrefs, mount };
