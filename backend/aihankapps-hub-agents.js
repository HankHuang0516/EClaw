'use strict';

// Agent 動態 (Hank 2026-12-13): what the AI agents that work for the operator (the commander, Dot, the Muse
// workers, the tools they use) are doing, for the hub's 「Agent 動態」 view.
//
// The snapshot is a small graph that the page draws without knowing any agent by name:
//   nodes  — every thing on the map: { id, kind, label, role?, status, group?, usage?, revive?, work?, comm?, meta? }
//            usage: { leftPct, resetAt?, perHour?, lowAt?, extraLeft?, extraUsedPct?, extraNoExpiry? } (extra tokens only
//            when the agent has some; extraLeft null when it has some but the amount was not read)
//            work: { done24h?, donePerHour?, active?, unit?, lastAt? } (donePerHour: the 24-hour average to one
//            decimal; the public page rounds it to a whole number, so the decimal never leaves the hub)
//   links  — who works with whom:     { from, to, kind, perHour?, label? }
//   events — what just happened:      { at, node, kind, text }
// A new agent, platform or tool is a new node in the data; nothing here or in the page changes. Detail that only one
// kind of node has goes into `meta` (label/value rows the page lists as they are). A new kind of node or link needs
// one entry in the lists below and, if it should look different, a renderer in hub-agents.js (others fall back).
//
// The Mac collector (tools/aihankapps-hub/agents.js) builds it from status the operator's own tools already keep, and
// it arrives through the same `railway ssh` import as every other source (source id `agents`): within minutes when what
// the page shows changes (a watcher on the Mac looks at local files every minute), otherwise at most once an hour, and
// never when nothing changed. Only short labels, states and numbers: no conversation text, no keys,
// no listing content. Anything else is refused whole.
//
// Cost (Hank 2026-12-13: 「不要把成本轉嫁到後端」「以最低成本走被動更新」): no table, no route, no timer of its own.
// It is kept in the source's receipt row (aihankapps_hub_sources.detail.agents, one row, overwritten) and rides the
// hub's existing /data answer, which already reads that row; the page draws it when that answer arrives.

const KINDS = ['commander', 'agent', 'platform', 'tool'];
const STATUSES = ['working', 'idle', 'waiting', 'stuck', 'offline', 'standby', 'resting', 'ok', 'warn', 'crit', 'unknown'];
const LINK_KINDS = ['dispatch', 'assign', 'standby', 'verify', 'approve', 'report'];
const EVENT_KINDS = ['listed', 'skipped', 'verified', 'failed', 'approval', 'reconnect', 'undelivered', 'merged', 'handover', 'status', 'note', 'dispatch', 'report'];

const MAX_NODES = 40, MAX_LINKS = 80, MAX_EVENTS = 40, MAX_META = 10, MAX_BYTES = 48 * 1024;
const ID = /^[a-z][a-z0-9-]{0,31}$/;
const DAY_MS = 86400000, HOUR_MS = 3600000;
const EARLIEST = Date.UTC(2026, 0, 1);

function fail() { const error = new Error('IMPORT_AGENTS'); error.code = 'IMPORT_AGENTS'; throw error; }
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const only = (obj, keys) => isObj(obj) && Object.keys(obj).every(k => keys.includes(k));
// One line of plain text: no control characters, not empty, not longer than `max`.
function line(value, max, optional) {
    if (value === undefined && optional) return undefined;
    if (typeof value !== 'string') fail();
    const v = value.trim();
    if (!v || v.length > max || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v)) fail();
    return v;
}
function num(value, min, max, { optional, nullable, integer } = {}) {
    if (value === undefined && optional) return undefined;
    if (value === null && nullable) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) fail();
    return value;
}
const time = (value, collectedAt, opts) => num(value, EARLIEST, collectedAt + 30 * DAY_MS, { integer: true, ...opts });
const strip = obj => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

function node(n, collectedAt) {
    if (!only(n, ['id', 'kind', 'label', 'role', 'status', 'group', 'usage', 'revive', 'work', 'comm', 'meta'])) fail();
    if (typeof n.id !== 'string' || !ID.test(n.id) || !KINDS.includes(n.kind) || !STATUSES.includes(n.status)) fail();
    const out = { id: n.id, kind: n.kind, label: line(n.label, 40), role: line(n.role, 80, true), status: n.status, group: line(n.group, 40, true) };
    if (n.usage !== undefined) {
        const u = n.usage;
        if (!only(u, ['leftPct', 'extraLeft', 'extraUsedPct', 'extraNoExpiry', 'resetAt', 'perHour', 'lowAt'])) fail();
        // Extra tokens (12/14): what is left (null: some, amount not read), how much of them is used, and whether they never expire.
        if (u.extraNoExpiry !== undefined && u.extraNoExpiry !== true) fail();
        out.usage = strip({ leftPct: num(u.leftPct, 0, 100), extraLeft: num(u.extraLeft, 0, 1e13, { optional: true, nullable: true, integer: true }),
            extraUsedPct: num(u.extraUsedPct, 0, 100, { optional: true }), extraNoExpiry: u.extraNoExpiry,
            resetAt: time(u.resetAt, collectedAt, { optional: true, nullable: true }), perHour: num(u.perHour, 0, 100, { optional: true, nullable: true }),
            lowAt: time(u.lowAt, collectedAt, { optional: true, nullable: true }) });
    }
    if (n.revive !== undefined) {
        if (!only(n.revive, ['pct', 'at'])) fail();
        out.revive = strip({ pct: num(n.revive.pct, 0, 100), at: time(n.revive.at, collectedAt, { optional: true, nullable: true }) });
    }
    if (n.work !== undefined) {
        const w = n.work;
        if (!only(w, ['done24h', 'donePerHour', 'active', 'unit', 'lastAt'])) fail();
        out.work = strip({ done24h: num(w.done24h, 0, 1e6, { optional: true, nullable: true, integer: true }), donePerHour: num(w.donePerHour, 0, 1e6, { optional: true, nullable: true }), active: num(w.active, 0, 1e6, { optional: true, nullable: true, integer: true }),
            unit: line(w.unit, 8, true), lastAt: time(w.lastAt, collectedAt, { optional: true, nullable: true }) });
    }
    if (n.comm !== undefined) {
        if (!only(n.comm, ['perHour'])) fail();
        out.comm = { perHour: num(n.comm.perHour, 0, 10000) };
    }
    if (n.meta !== undefined) {
        if (!Array.isArray(n.meta) || n.meta.length > MAX_META) fail();
        out.meta = n.meta.map(row => {
            if (!Array.isArray(row) || row.length !== 2) fail();
            return [line(row[0], 40), line(row[1], 120)];
        });
    }
    return strip(out);
}

// The snapshot as it may be stored and shown, or IMPORT_AGENTS.
function validateAgents(value, collectedAt) {
    if (!only(value, ['v', 'asOf', 'nodes', 'links', 'events']) || value.v !== 1) fail();
    if (Buffer.byteLength(JSON.stringify(value)) > MAX_BYTES) fail();
    const asOf = num(value.asOf, EARLIEST, collectedAt + HOUR_MS, { integer: true });
    if (!Array.isArray(value.nodes) || value.nodes.length < 1 || value.nodes.length > MAX_NODES) fail();
    const nodes = value.nodes.map(n => node(n, collectedAt));
    const ids = new Set(nodes.map(n => n.id));
    if (ids.size !== nodes.length) fail();
    const links = value.links === undefined ? [] : value.links;
    if (!Array.isArray(links) || links.length > MAX_LINKS) fail();
    const pairs = new Set();
    const cleanLinks = links.map(l => {
        if (!only(l, ['from', 'to', 'kind', 'perHour', 'label']) || !ids.has(l.from) || !ids.has(l.to) || l.from === l.to || !LINK_KINDS.includes(l.kind)) fail();
        const key = l.from + '\n' + l.to + '\n' + l.kind;
        if (pairs.has(key)) fail();
        pairs.add(key);
        return strip({ from: l.from, to: l.to, kind: l.kind, perHour: num(l.perHour, 0, 10000, { optional: true }), label: line(l.label, 40, true) });
    });
    const events = value.events === undefined ? [] : value.events;
    if (!Array.isArray(events) || events.length > MAX_EVENTS) fail();
    const cleanEvents = events.map(e => {
        if (!only(e, ['at', 'node', 'kind', 'text']) || !ids.has(e.node) || !EVENT_KINDS.includes(e.kind)) fail();
        return { at: num(e.at, EARLIEST, asOf + HOUR_MS, { integer: true }), node: e.node, kind: e.kind, text: line(e.text, 120) };
    });
    return { v: 1, asOf, nodes, links: cleanLinks, events: cleanEvents };
}

module.exports = { KINDS, STATUSES, LINK_KINDS, EVENT_KINDS, MAX_NODES, MAX_LINKS, MAX_EVENTS, MAX_BYTES, validateAgents };
