'use strict';

// 公開版 Agent 動態 (Hank 2026-12-15「把APP作品集內的dot專案進度移除 然後把Agent動態移到APP作品集的層級並公開展示，不洩漏任何
// 私密信息」, and 「公開版 Agent 動態上，平台名稱要照實寫」).
//
// GET /api/aihankapps/agents/public, no sign-in. It reads the one row the hub's Agent 動態 already comes from
// (aihankapps_hub_sources, id 'agents', detail.agents; its shape is in aihankapps-hub-agents.js) and builds a new object
// from a whitelist. Nothing of the stored snapshot is passed on as it is, and no text of it is ever copied:
//   nodes  — { id, kind, name, status, perHour? }
//            id and name come from fixed rules: 總指揮, Dot, Muse N (the number only, whatever the label says), the
//            platforms by the PLATFORMS table (real names, as Hank decided), the tools by the TOOLS table; any other
//            platform is 上架平台, any other tool 工具, any other agent Agent. kind and status from fixed lists.
//   links  — { from, to, kind, perHour? }
//   events — { at, kind, who?, to?, n?, m?, text }: one of the fixed sentences in SAY, filled with the names above and
//            numbers only. An event that does not fit one is dropped.
//   overview — { agents, working, waiting, stuck }: the same four counts the hub's 總覽 shows (stuck counts
//            stuck + offline agents), computed here from the public nodes so both places read one number.
//            The hub's other overview rows (24 小時上架, the usage table) stay hub-only: work counts and
//            usage are private (below), so they are not part of the shared overview.
//   holder — the duty holder's public id ('muse-N' or 'dot') or null (empty seat, holder not on the map, or
//            no commander node to merge with). Only the code name the map already shows; no seat history,
//            no since/by, nothing else of the seat row. Both places draw the one merged centre circle (#130).
//   at, asOf — to the minute.
// Never in it: weekly usage, extra tokens, the revive ring, roles, groups, detail rows, work counts, dispatch or task
// numbers, titles, pull request or file names, any text from the snapshot, hosts, addresses, deployment ids.
//
// Cost (Hank 2026-12-13「不要把成本轉嫁到後端」): no table, no timer, no polling. One SELECT (the agents row, with the
// seat holder read in the same statement) at most once a minute
// per server (the answer is kept in memory for TTL_MS; readers at the same moment share one read), and a public
// one-minute cache header. The page reads it at most once a minute, and not while its tab is hidden.
//
// The old portfolio page /AiHankApps/dot-progress/ now goes back to the portfolio home (redirectDotProgress);
// /api/dot-progress stays as it is.

const express = require('express');
const path = require('path');

const TTL_MS = 60000;
const MINUTE = 60000, HOUR = 3600000;
const QUERY_TIMEOUT_MS = 5000;
// What is read of the stored snapshot (the hub's own limits; anything past them is not looked at) and the public
// answer's own limits. A snapshot at the hub's limits fits as it is (a test holds that).
const READ = Object.freeze({ nodes: 40, links: 80, events: 40 });
const LIMITS = Object.freeze({ nodes: 40, links: 80, events: 20, bytes: 16 * 1024 });

const KINDS = Object.freeze(['commander', 'agent', 'platform', 'tool']);
const STATUSES = Object.freeze(['working', 'idle', 'waiting', 'stuck', 'offline', 'standby', 'resting', 'ok', 'warn', 'crit', 'unknown']);
const LINK_KINDS = Object.freeze(['dispatch', 'assign', 'standby', 'verify', 'approve', 'report']);
// Platforms by the collector's node id (nodeId('p-' + roster key)): written as they are.
const PLATFORMS = Object.freeze({ 'p-fb': 'FB', 'p-threads': 'Threads', 'p-fb-threads': 'FB＋Threads', 'p-dcard': 'Dcard', 'p-ruten': '露天', 'p-shopee': '蝦皮', 'p-carousell': '旋轉拍賣' });
// Tools by the collector's node id: a general name each. A tool not listed here is 工具.
const TOOLS = Object.freeze({ console: Object.freeze({ id: 't-console', name: '工作總站' }), verifier: Object.freeze({ id: 't-verifier', name: '上架核對' }) });
const GENERIC = Object.freeze({ commander: '總指揮', agent: 'Agent', platform: '上架平台', tool: '工具' });

// The only sentences an event can say (zh-TW). The page says the same in every language from kind, who, to, n and m.
const SAY = Object.freeze({
    listed: '{who}在{to}上架了{n}件',
    listed_plain: '{to}上架了{n}件',
    skipped: '{to}這輪跳過',
    verified: '{who}檢查了{n}件，全部通過',
    failed: '{who}檢查了{n}件，{m}件待複查',
    merged: '{who}合併了{n}個 PR',
    dispatch: '{who}派工給{to}',
    done: '{who}回報完成',
    stuck: '{who}回報卡住',
    ack: '{who}收到派工',
    joined: '{who}開始入職',
    repaired: '{who}的分頁已自動修復',
});
const EVENT_KINDS = Object.freeze(Object.keys(SAY).filter(k => k !== 'listed_plain'));

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
const toMinute = t => (typeof t === 'number' && Number.isFinite(t) && t > 0 ? Math.floor(t / MINUTE) * MINUTE : null);
const count = (v, max = 10000) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : undefined);
// A number written in the collector's fixed line, e.g. 「露天 上架 10 件」: digits only, never any word around them.
const numberIn = (text, re) => { const m = typeof text === 'string' ? re.exec(text) : null; return m ? m.slice(1).map(Number) : null; };
// A space between Chinese and Latin letters or digits (「Muse 5 在露天上架了 10 件」).
const spaced = s => s.replace(/([㐀-鿿])(?=[A-Za-z0-9])/g, '$1 ').replace(/([A-Za-z0-9])(?=[㐀-鿿])/g, '$1 ');
function sentence(kind, names) {
    return spaced(SAY[kind].replace(/\{(who|to|n|m)\}/g, (_, k) => String(names[k])));
}

// The public id and name of a stored node, or null when it is not shown.
function identify(n, seq, taken) {
    let id, name;
    if (n.kind === 'commander') { id = 'commander'; name = GENERIC.commander; }
    else if (n.kind === 'agent') {
        const m = /^muse-(\d{1,2})$/.exec(n.id);
        if (n.id === 'dot') { id = 'dot'; name = 'Dot'; }
        else if (m && Number(m[1]) > 0) { id = 'muse-' + Number(m[1]); name = 'Muse ' + Number(m[1]); }
        else { id = 'agent-' + (++seq.agent); name = GENERIC.agent; }
    } else if (n.kind === 'platform') {
        if (Object.hasOwn(PLATFORMS, n.id)) { id = n.id; name = PLATFORMS[n.id]; }
        else { id = 'platform-' + (++seq.platform); name = GENERIC.platform; }
    } else if (n.kind === 'tool') {
        if (Object.hasOwn(TOOLS, n.id)) ({ id, name } = TOOLS[n.id]);
        else { id = 'tool-' + (++seq.tool); name = GENERIC.tool; }
    } else return null;
    return taken.has(id) || seq.agent > 99 || seq.platform > 99 || seq.tool > 99 ? null : { id, name };
}

// One stored event → its public line, or null. `node` is the public node the event is about.
function eventOf(e, node, ownerOf, hasCommander) {
    const text = e.text;
    if (e.kind === 'listed' && node.kind === 'platform') {
        const [n] = numberIn(text, /上架\s*(\d{1,6})\s*件/) || [];
        if (!n) return null;
        const who = ownerOf(node.id);
        return who ? { kind: 'listed', who, to: node.id, n, say: 'listed' } : { kind: 'listed', to: node.id, n, say: 'listed_plain' };
    }
    if (e.kind === 'skipped' && node.kind === 'platform') return { kind: 'skipped', to: node.id, say: 'skipped' };
    if (e.kind === 'verified' && node.kind === 'tool') {
        const [n] = numberIn(text, /新檢查\s*(\d{1,6})\s*件/) || [];
        return n ? { kind: 'verified', who: node.id, n, say: 'verified' } : null;
    }
    if (e.kind === 'failed' && node.kind === 'tool') {
        const [n, m] = numberIn(text, /新檢查\s*(\d{1,6})\s*件[，,]\s*(\d{1,6})\s*件沒通過/) || [];
        return n && m ? { kind: 'failed', who: node.id, n, m, say: 'failed' } : null;
    }
    if (e.kind === 'merged' && node.kind === 'agent') return { kind: 'merged', who: node.id, n: 1, say: 'merged' };
    // Only 「總指揮派工 #N 給 muse-N」: a release (放行) or a note (補充) is not a new piece of work.
    if (e.kind === 'dispatch' && node.kind === 'agent' && hasCommander && /派工\s*#\d{1,4}\s*給/.test(String(text))) return { kind: 'dispatch', who: 'commander', to: node.id, say: 'dispatch' };
    if (e.kind === 'report' && node.kind === 'agent') {
        const kind = /卡住/.test(String(text)) ? 'stuck' : /完成/.test(String(text)) ? 'done' : /收到/.test(String(text)) ? 'ack' : null;
        return kind ? { kind, who: node.id, say: kind } : null;
    }
    if (e.kind === 'status' && node.kind === 'agent' && /開始入職/.test(String(text))) return { kind: 'joined', who: node.id, say: 'joined' };
    if (e.kind === 'reconnect' && node.kind === 'agent') return { kind: 'repaired', who: node.id, say: 'repaired' };
    return null;
}

const size = value => Buffer.byteLength(JSON.stringify(value));
// Over the byte limit: the oldest events go first, then links (代按 lines, then 核對 lines, then any from the end), then
// nodes from the end (the commander, first, stays), with their links and events.
function fit(out, limits) {
    const drop = node => {
        out.nodes = out.nodes.filter(n => n.id !== node);
        out.links = out.links.filter(l => l.from !== node && l.to !== node);
        out.events = out.events.filter(e => e.who !== node && e.to !== node);
    };
    while (size(out) > limits.bytes) {
        if (out.events.length) { out.events.pop(); continue; }
        const at = ['approve', 'verify'].map(kind => out.links.map(l => l.kind).lastIndexOf(kind)).find(i => i >= 0);
        if (at !== undefined) { out.links.splice(at, 1); continue; }
        if (out.links.length) { out.links.pop(); continue; }
        if (out.nodes.length > 1) { drop(out.nodes[out.nodes.length - 1].id); continue; }
        break;
    }
    return out;
}

// The shared overview counts, from public nodes only. The hub page counts its raw snapshot with the same
// rule (counts() in hub-agents.js); a sync test holds the two to the same numbers on the same snapshot.
function overviewOf(nodes) {
    const o = { agents: 0, working: 0, waiting: 0, stuck: 0 };
    for (const n of nodes || []) {
        if (!n || n.kind !== 'agent') continue;
        o.agents++;
        if (n.status === 'working') o.working++;
        else if (n.status === 'waiting') o.waiting++;
        else if (n.status === 'stuck' || n.status === 'offline') o.stuck++;
    }
    return o;
}

// The holder as the public page may show it: its public id, only when that agent and the commander are both
// on the map (the merged centre circle needs both, as on the hub). Anything else — empty seat, a holder
// that is not a shown muse/dot, free text — is null, never copied through.
function holderOf(holder, nodes) {
    if (typeof holder !== 'string' || !/^(?:dot|muse-[1-9]\d?)$/.test(holder)) return null;
    const shown = new Set((nodes || []).map(n => n && n.id));
    return shown.has(holder) && shown.has('commander') ? holder : null;
}

// The public answer for a stored snapshot (anything else: the empty answer). `holder` is the seat holder's
// raw id as stored (or null); only holderOf() of it ever leaves.
function publicAgents(snapshot, limits = LIMITS, holder = null) {
    const empty = { v: 1, asOf: null, holder: null, overview: overviewOf([]), nodes: [], links: [], events: [] };
    if (!isObj(snapshot) || !Array.isArray(snapshot.nodes)) return empty;
    const asOf = toMinute(snapshot.asOf);
    const pubOf = new Map(), taken = new Set(), seq = { agent: 0, platform: 0, tool: 0 };
    let nodes = [];
    for (const n of list(snapshot.nodes, READ.nodes)) {
        if (!isObj(n) || typeof n.id !== 'string' || pubOf.has(n.id) || !KINDS.includes(n.kind)) continue;
        const who = identify(n, seq, taken);
        if (!who) continue;
        taken.add(who.id);
        const node = { id: who.id, kind: n.kind, name: who.name, status: STATUSES.includes(n.status) ? n.status : 'unknown' };
        const perHour = isObj(n.comm) ? count(n.comm.perHour) : undefined;
        if (perHour !== undefined) node.perHour = perHour;
        pubOf.set(n.id, node);
        nodes.push(node);
    }
    nodes = nodes.slice(0, limits.nodes);
    const shown = new Set(nodes.map(n => n.id));
    const pub = id => { const node = typeof id === 'string' ? pubOf.get(id) : null; return node && shown.has(node.id) ? node : null; };

    const links = [], pairs = new Set();
    for (const l of list(snapshot.links, READ.links)) {
        if (!isObj(l) || !LINK_KINDS.includes(l.kind)) continue;
        const a = pub(l.from), b = pub(l.to), key = a && b && a.id + '\n' + b.id + '\n' + l.kind;
        if (!key || a.id === b.id || pairs.has(key)) continue;
        pairs.add(key);
        const link = { from: a.id, to: b.id, kind: l.kind }, perHour = count(l.perHour);
        if (perHour !== undefined) link.perHour = perHour;
        links.push(link);
    }
    const kept = links.slice(0, limits.links);
    // Who does a platform's rounds: the agent on its 主力 line.
    const ownerOf = platform => { const l = kept.find(x => x.kind === 'assign' && x.to === platform); return l && /^(?:dot|muse-\d+|agent-\d+)$/.test(l.from) ? l.from : null; };
    const names = Object.fromEntries(nodes.map(n => [n.id, n.name]));

    const events = [];
    for (const e of list(snapshot.events, READ.events)) {
        if (!isObj(e)) continue;
        const node = pub(e.node), at = toMinute(e.at);
        if (!node || !at || (asOf && at > asOf + HOUR)) continue;
        const ev = eventOf(e, node, ownerOf, shown.has('commander'));
        if (!ev) continue;
        const { say, ...fields } = ev;
        events.push({ at, ...fields, text: sentence(say, { who: names[ev.who], to: names[ev.to], n: ev.n, m: ev.m }) });
    }
    events.sort((a, b) => b.at - a.at);

    // Overview and holder are settled after fit(): if the byte limit dropped a node, the counts and the
    // merged circle must describe the map that is actually shown, not the one before trimming.
    const out = fit({ v: 1, asOf, holder: holderOf(holder, nodes), overview: overviewOf(nodes), nodes, links: kept, events: events.slice(0, limits.events) }, limits);
    out.overview = overviewOf(out.nodes);
    out.holder = holderOf(holder, out.nodes);
    return out;
}

// One SELECT in a read-only transaction with a time limit (the hub reads the same way): the agents row and,
// in the same statement, the seat holder (the hub's /data attaches the same holder to its agents answer, so
// both places merge the same centre circle). Only the holder id is read of the seat row. A database where
// the seat table does not exist yet falls back to the agents row alone (holder null), never to no answer.
async function readStored(pool) {
    if (!pool || typeof pool.connect !== 'function') throw new Error('POOL_UNAVAILABLE');
    const client = await pool.connect();
    try {
        await client.query('BEGIN READ ONLY');
        await client.query('SET LOCAL statement_timeout = ' + QUERY_TIMEOUT_MS);
        await client.query('SAVEPOINT agents_read');
        let result;
        try {
            result = await client.query("SELECT detail->'agents' AS agents, (SELECT holder FROM aihankapps_hub_commander_seat WHERE id = 1) AS holder FROM aihankapps_hub_sources WHERE id = 'agents'");
        } catch (error) {
            if (!error || error.code !== '42P01') throw error;
            await client.query('ROLLBACK TO SAVEPOINT agents_read');
            result = await client.query("SELECT detail->'agents' AS agents FROM aihankapps_hub_sources WHERE id = 'agents'");
        }
        await client.query('COMMIT');
        const row = result.rows && result.rows[0];
        return row ? { snapshot: row.agents, holder: row.holder || null } : { snapshot: null, holder: null };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

function createRouter({ getPool, now = Date.now, ttlMs = TTL_MS, limits = LIMITS, log = console } = {}) {
    if (typeof getPool !== 'function') throw new Error('Public agents need getPool');
    let kept = null, keptAt = 0, reading = null;
    // The answer of the last minute; a failed read keeps the last good answer, or says unavailable (no detail).
    function answer() {
        if (kept && now() - keptAt < ttlMs) return Promise.resolve(kept);
        if (reading) return reading;
        reading = (async () => {
            try {
                let stored = { snapshot: null, holder: null };
                try { stored = await readStored(getPool()); } catch (error) { if (!error || error.code !== '42P01') throw error; }
                kept = { status: 200, body: { success: true, ...publicAgents(stored.snapshot, limits, stored.holder) } };
            } catch (error) {
                log.error('[AiHankAppsPublicAgents] read failed:', error && error.code ? error.code : 'error');
                if (!kept || kept.status !== 200) kept = { status: 503, body: { success: false, errorCode: 'AGENTS_UNAVAILABLE' } };
            }
            keptAt = now();
            return kept;
        })().finally(() => { reading = null; });
        return reading;
    }
    const router = express.Router();
    router.get('/public', async (_req, res) => {
        const a = await answer();
        res.status(a.status).set('Cache-Control', a.status === 200 ? 'public, max-age=60' : 'no-store').json(a.body);
    });
    return router;
}

// The old page (any spelling of it) goes back to the portfolio home; its API and assets are left alone.
const DOT_PROGRESS_PAGE = /^\/aihankapps\/dot-progress(?:\/(?:index\.html)?)?$/;
function redirectDotProgress(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let at;
    try { at = path.posix.normalize(decodeURIComponent(req.path)); } catch (_error) { return next(); }
    if (!DOT_PROGRESS_PAGE.test(at.toLowerCase())) return next();
    res.set('Cache-Control', 'no-store');
    return res.redirect(302, '/AiHankApps/');
}

module.exports = { TTL_MS, LIMITS, KINDS, STATUSES, LINK_KINDS, EVENT_KINDS, PLATFORMS, TOOLS, SAY, overviewOf, holderOf, publicAgents, createRouter, redirectDotProgress };
