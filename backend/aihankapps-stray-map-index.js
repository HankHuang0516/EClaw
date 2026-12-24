'use strict';
// Every animal App users marked, held in memory, so the web map of a whole country or of the world can show how many
// there really are. The App API has no totals: one read answers the newest 1000 animals of an area, and nothing says
// how many more there are. So the world is cut into tiles, a tile that comes back full is cut into four, and what was
// read is kept.
//
// What it costs the App API, whoever is looking and however many they are:
//   - one read of an area at a time, never two (inTurn is for the caller's own); at most readsPerMinute, and
//     readsPerDay in a day;
//   - nothing at all while nobody has the map open (idleMs after the last visitor it stops);
//   - the area visitors look at first, then the rest of the world, a read a second;
//   - a tile already read is not read again for rereadMs. New animals, sightings and moves come from one small read a
//     minute at most: the animals seen since the last one. An animal deleted in the App leaves when its tile is read
//     again; one deleted on the web page leaves at once.
// Until every tile of an area has been read, view() answers null and the caller does what it did before this existed.
const LIST_LIMIT = 1000;            // the App API answers at most this many animals for one area
const MAX_DEPTH = 16, WORLD_DEPTH = 2, VIEW_DEPTH = 9;
const WORLD = { west: -180, south: -90, east: 180, north: 90 };
const KINDS = { cat: 'CAT', dog: 'DOG', bird: 'BIRD', rabbit: 'RABBIT' };   // as animals.js; any other type is OTHER
const CELL_PX = 40;                 // animals closer than this on the visitor's map are sent as one number
const RECORD_ZOOM = 14, RECORDS_MAX = 150;   // from this zoom, or up to this many, every animal is sent by itself

function allowance(perMinute, burst, now) {
    let left = burst, at = now();
    return () => {
        const time = now();
        left = Math.min(burst, left + (time - at) * perMinute / 60000); at = time;
        if (left < 1) return false;
        left -= 1; return true;
    };
}
const kindOf = type => (Object.hasOwn(KINDS, type) ? KINDS[type] : 'OTHER');
const tileBox = (depth, x, y) => {
    const width = 360 / 2 ** depth, height = 180 / 2 ** depth;
    return { west: -180 + x * width, south: -90 + y * height, east: -180 + (x + 1) * width, north: -90 + (y + 1) * height };
};
const meets = (a, b) => a.west < b.east && b.west < a.east && a.south < b.north && b.south < a.north;
const holds = (box, item) => item.latitude >= box.south && item.latitude <= box.north && item.longitude >= box.west && item.longitude <= box.east;

// read(box, { seenWithinMinutes }) answers the App API's list for a box, or throws.
function createIndex({ read, now = () => Date.now(), listLimit = LIST_LIMIT, freshMs = 60000, rereadMs = 3 * 3600000, idleMs = 120000,
    pauseMs = 1000, waitMs = 1500, readsPerMinute = 40, readsAtOnce = 20, readsPerDay = 3000, maxAnimals = 60000 }) {
    const animals = new Map();      // id -> the App API's record with what drawing needs worked out once
    const tiles = new Map();        // "depth/x/y" -> { at, split, whole, over }
    const above = new Set();        // the tiles that hold a tile already read
    const gone = new Map();         // deleted on the web page -> when, so a read that began before that does not bring it back
    const wanted = new Map();       // the areas visitors looked at lately, the latest last
    const take = allowance(readsPerMinute, readsAtOnce, now);
    let askedAt = -Infinity, freshAt = null, due = false, running = false, refreshing = null, lane = Promise.resolve(), day = null, readToday = 0, failed = false;
    const sleep = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); if (timer.unref) timer.unref(); });

    function allowed() {
        const today = Math.floor(now() / 86400000);
        if (today !== day) { day = today; readToday = 0; }
        if (readToday >= readsPerDay || !take()) return false;
        readToday += 1; return true;
    }
    // One at a time: each read starts when the one before it has ended, however that ended.
    function inTurn(work) { const turn = lane.then(work, work); lane = turn.catch(() => {}); return turn; }

    function put(raw, at) {
        if (!raw || typeof raw.id !== 'string' || !Number.isFinite(raw.latitude) || !Number.isFinite(raw.longitude)) return;
        const kept = animals.get(raw.id);
        if ((kept && kept.at > at) || gone.get(raw.id) >= at) return;
        const sine = Math.sin(Math.max(-85.05, Math.min(85.05, raw.latitude)) * Math.PI / 180);
        animals.set(raw.id, { raw, at, latitude: raw.latitude, longitude: raw.longitude, kind: kindOf(raw.type), seen: Date.parse(raw.lastSeenAt) || 0,
            x: (raw.longitude + 180) / 360, y: 0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI) });
    }
    // The tiles of an area that have not been read, no larger than `start`. serving: a tile that was whole once still
    // counts while the four it has since been cut into are being read.
    function missing(area, start, serving = false) {
        const out = [];
        const look = (depth, x, y) => {
            const box = tileBox(depth, x, y);
            if (!area.some(part => meets(part, box))) return;
            const key = `${depth}/${x}/${y}`, tile = tiles.get(key);
            if (tile && (!tile.split || (serving && tile.whole))) return;
            if (!tile && !above.has(key) && depth >= start) { out.push([depth, x, y]); return; }
            for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) look(depth + 1, 2 * x + dx, 2 * y + dy);
        };
        look(0, 0, 0);
        return out;
    }
    const complete = area => missing(area, 0, true).length === 0;
    async function load([depth, x, y]) {
        const box = tileBox(depth, x, y), key = `${depth}/${x}/${y}`, at = now(), before = tiles.get(key);
        const list = await read(box, {});
        for (const raw of list) put(raw, at);
        if (freshAt === null) freshAt = at;
        const full = list.length >= listLimit;
        if (full && depth < MAX_DEPTH) { tiles.set(key, { at, split: true, whole: Boolean(before && before.whole), over: false }); return; }
        // This is all of the tile: what was in it and is not listed any more is gone.
        const listed = new Set(list.map(raw => raw && raw.id));
        for (const [id, item] of animals) if (item.at < at && !listed.has(id) && holds(box, item)) animals.delete(id);
        tiles.set(key, { at, split: false, whole: true, over: full });
        for (let d = depth - 1, px = x >> 1, py = y >> 1; d >= 0; d--, px >>= 1, py >>= 1) above.add(`${d}/${px}/${py}`);
    }
    // What is new since the last time: sightings are stamped by the App API when they arrive, so none is missed.
    function refresh() {
        if (refreshing) return refreshing;
        refreshing = inTurn(async () => {
            const at = now();
            const list = await read(WORLD, { seenWithinMinutes: Math.min(525600, Math.ceil((at - freshAt) / 60000) + 10) });
            for (const raw of list) put(raw, at);
            if (list.length >= listLimit) for (const tile of tiles.values()) tile.at = -Infinity;   // more than one read holds: read the tiles again
            freshAt = at; due = false;
        }).finally(() => { refreshing = null; });
        return refreshing;
    }
    function nextTile() {
        for (const [key, want] of [...wanted].reverse()) {
            if (now() - want.at > 60000) { wanted.delete(key); continue; }
            const [tile] = missing(want.area, want.start);
            if (tile) return { tile, hurry: true };
        }
        const [tile] = missing([WORLD], WORLD_DEPTH);
        if (tile) return { tile, hurry: false };
        let oldest = null, oldestAt = now() - rereadMs;
        for (const [key, value] of tiles) if (!value.split && value.at < oldestAt) { oldest = key; oldestAt = value.at; }
        return oldest && { tile: oldest.split('/').map(Number), hurry: false };
    }
    async function run() {
        let failures = 0;
        while (now() - askedAt < idleMs && animals.size < maxAnimals) {
            const next = nextTile();
            if (!next) return;
            if (!next.hurry) await sleep(pauseMs);
            if (!allowed()) { if (readToday >= readsPerDay) return; await sleep(waitMs); continue; }
            try { await inTurn(() => load(next.tile)); failures = 0; failed = false; }
            catch (_) { failed = true; if (++failures >= 3) return; await sleep(waitMs * 2 * failures); }
        }
    }
    function wake() { if (running) return; running = true; run().catch(() => {}).finally(() => { running = false; }); }

    const near = value => Math.round(value * 100000) / 100000;
    function summary(found, zoom) {
        const size = CELL_PX / (256 * 2 ** zoom), grid = new Map(), cells = [], alone = [];
        for (const item of found) {
            const key = `${Math.floor(item.x / size)}/${Math.floor(item.y / size)}`;
            let cell = grid.get(key);
            if (!cell) grid.set(key, cell = { items: 0, latitude: 0, longitude: 0, newest: item, photo: null });
            cell.items += 1; cell.latitude += item.latitude; cell.longitude += item.longitude;
            if (item.seen > cell.newest.seen) cell.newest = item;
            if (item.raw.photoUrl && (!cell.photo || item.seen > cell.photo.seen)) cell.photo = item;
        }
        for (const [key, cell] of grid) {
            if (cell.items === 1) {
                const { id, type, status, condition, latitude, longitude, lastSeenAt, photoUrl } = cell.newest.raw;
                alone.push({ id, type, status, condition, latitude, longitude, lastSeenAt, photoUrl });
            } else cells.push({ id: `${zoom}/${key}`, latitude: near(cell.latitude / cell.items), longitude: near(cell.longitude / cell.items), count: cell.items,
                lastSeenAt: cell.newest.raw.lastSeenAt, photoUrl: cell.photo ? cell.photo.raw.photoUrl : null });
        }
        return { animals: alone, cells };
    }
    // The animals of an area for a map at this zoom: each one by itself where there is room, otherwise how many there
    // are at each place. null until the whole area has been read.
    async function view({ west, south, east, north, zoom = 0, kind = '' }) {
        askedAt = now();
        const parts = west <= east ? [{ west, south, east, north }] : [{ west, south, east: 180, north }, { west: -180, south, east, north }];
        const start = Math.max(WORLD_DEPTH, Math.min(VIEW_DEPTH, Math.ceil(Math.log2(360 / (north - south)))));
        const key = [west, south, east, north].map(value => Math.round(value)).join(',');
        wanted.delete(key); wanted.set(key, { area: parts, start, at: askedAt });
        if (wanted.size > 20) wanted.delete(wanted.keys().next().value);
        wake();
        if (!complete(parts)) return null;
        const age = now() - freshAt;
        if (due || age >= freshMs) {
            // Nobody waits for the regular one. After a visitor's own change, or when nobody has looked for a while, the
            // answer waits for it, and is left to the caller when it does not come.
            const wait = due || age >= 5 * freshMs, turn = allowed() ? refresh() : wait ? Promise.reject(new Error('busy')) : Promise.resolve();
            if (wait) { try { await turn; } catch (_) { return null; } } else turn.catch(() => {});
        }
        const found = [], ofKind = item => !kind || item.kind === kind;
        for (const item of animals.values()) if (ofKind(item) && parts.some(part => holds(part, item))) found.push(item);
        const over = [...tiles].some(([name, tile]) => tile.over && parts.some(part => meets(part, tileBox(...name.split('/').map(Number)))));
        let world = null;
        if (complete([WORLD])) { world = 0; for (const item of animals.values()) if (ofKind(item)) world += 1; }
        if (zoom < RECORD_ZOOM && found.length > RECORDS_MAX) return { ...summary(found, Math.max(0, Math.floor(zoom))), total: found.length, partial: over, world };
        const newest = found.sort((a, b) => b.seen - a.seen).slice(0, listLimit);
        return { animals: newest.map(item => item.raw), cells: [], total: found.length, partial: over || found.length > newest.length, world };
    }
    return {
        view, inTurn,
        changed() { due = freshAt !== null; },          // a visitor marked, saw or deleted an animal: look before the next answer
        remove(id) { animals.delete(id); gone.set(id, now()); if (gone.size > 500) gone.delete(gone.keys().next().value); },
        warming: () => running && !failed,
        size: () => animals.size,
    };
}

module.exports = { createIndex, KINDS };
