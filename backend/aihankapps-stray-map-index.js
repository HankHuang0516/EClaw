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
// The last complete reading can be kept outside this process (store, aihankapps-stray-map-snapshot.js): after a
// restart it is loaded back before the first answer, so the map shows the numbers it had while tiles older than
// rereadMs are read again in the background, instead of the few animals of one world read. A snapshot is written
// at most once per snapshotSaveMs and only once the whole world has been read, so a partial reading never
// replaces a complete one.
// Until every tile of an area has been read, view() answers null and the caller does what it did before this existed.
// Every record is kept as the page may show it (aihankapps-stray-map-text.js): without house numbers, its place to about
// 100 metres, and with the day the animal was lost where its words name one. An answer keeps what is at most 90 days
// old apart from what is older, so the page can count one, the other, or both without asking again.
const { honest, isOld } = require('./aihankapps-stray-map-text');

const LIST_LIMIT = 1000;            // the App API answers at most this many animals for one area
const MAX_DEPTH = 16, WORLD_DEPTH = 2, VIEW_DEPTH = 9;
const WORLD = { west: -180, south: -90, east: 180, north: 90 };
const KINDS = { cat: 'CAT', dog: 'DOG', bird: 'BIRD', rabbit: 'RABBIT' };   // as animals.js; any other type is OTHER
// The counties of Taiwan as the web page's region menu names them (stray-map/regions.js): what a record's city says is
// one of these. No other country's records say which region they are in.
const TAIWAN = { TPE: '台北市', NWT: '新北市', KEE: '基隆市', TAO: '桃園市', HSZ: '新竹市', HSQ: '新竹縣', MIA: '苗栗縣', TXG: '台中市', CHA: '彰化縣', NAN: '南投縣', YUN: '雲林縣',
    CYI: '嘉義市', CYQ: '嘉義縣', TNN: '台南市', KHH: '高雄市', PIF: '屏東縣', ILA: '宜蘭縣', HUA: '花蓮縣', TTT: '台東縣', PEN: '澎湖縣', KIN: '金門縣', LIE: '連江縣' };
const REGIONS = new Map(Object.entries(TAIWAN).map(([code, name]) => [name, `TW/${code}`])), REGION_KEYS = new Set(REGIONS.values());
const TAIWAN_BOX = { west: 118, south: 21.5, east: 122.5, north: 26.5 };
const plain = text => String(text || '').toLocaleLowerCase().replace(/臺/g, '台');
const regionOf = record => REGIONS.get(plain(record && record.city).trim()) || '';
const KIND_ORDER = ['DOG', 'CAT', 'BIRD', 'RABBIT', 'OTHER'], LIST_PAGE = 30;
const CELL_PX = 40;                 // animals closer than this on the visitor's map are sent as one number
// What the map needs of one animal far from the others; the rest comes when it is opened.
const ALONE = ['id', 'type', 'name', 'status', 'condition', 'latitude', 'longitude', 'lastSeenAt', 'photoUrl', 'notice', 'lostDate', 'lostDay', 'spotted', 'seenDate', 'seenDay', 'writtenDate', 'writtenDay', 'posted', 'collected', 'sighted', 'hasSensitivePhoto'];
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
    pauseMs = 1000, waitMs = 1500, readsPerMinute = 40, readsAtOnce = 20, readsPerDay = 3000, maxAnimals = 60000,
    store = null, snapshotSaveMs = 600000, snapshotMaxBytes = 48 * 1024 * 1024 }) {
    const animals = new Map();      // id -> the App API's record with what drawing needs worked out once
    const tiles = new Map();        // "depth/x/y" -> { at, split, whole, over }
    const above = new Set();        // the tiles that hold a tile already read
    const gone = new Map();         // deleted on the web page -> when, so a read that began before that does not bring it back
    const wanted = new Map();       // the areas visitors looked at lately, the latest last
    const take = allowance(readsPerMinute, readsAtOnce, now);
    let askedAt = -Infinity, freshAt = null, due = false, running = false, refreshing = null, lane = Promise.resolve(), day = null, readToday = 0, failed = false;
    let loadingSnapshot = null, snapshotLoaded = false, restored = false, refreshedSinceRestore = false, dirty = false, lastSavedAt = 0, saving = null;
    const sleep = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); if (timer.unref) timer.unref(); });

    function allowed() {
        const today = Math.floor(now() / 86400000);
        if (today !== day) { day = today; readToday = 0; }
        if (readToday >= readsPerDay || !take()) return false;
        readToday += 1; return true;
    }
    // One at a time: each read starts when the one before it has ended, however that ended.
    function inTurn(work) { const turn = lane.then(work, work); lane = turn.catch(() => {}); return turn; }

    function put(source, at) {
        if (!source || typeof source.id !== 'string' || !Number.isFinite(source.latitude) || !Number.isFinite(source.longitude)) return;
        const { record: raw, time } = honest(source, now());
        const kept = animals.get(raw.id);
        if ((kept && kept.at > at) || gone.get(raw.id) >= at) return;
        const sine = Math.sin(Math.max(-85.05, Math.min(85.05, raw.latitude)) * Math.PI / 180);
        animals.set(raw.id, { raw, at, time, latitude: raw.latitude, longitude: raw.longitude, kind: kindOf(raw.type), region: regionOf(raw), seen: time === null ? 0 : time,
            x: (raw.longitude + 180) / 360, y: 0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI) });
        dirty = true;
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
        for (const [id, item] of animals) if (item.at <= at && !listed.has(id) && holds(box, item)) { animals.delete(id); dirty = true; }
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
            freshAt = at; due = false; refreshedSinceRestore = true; saveSnapshot();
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
            try { await inTurn(() => load(next.tile)); failures = 0; failed = false; saveSnapshot(); }
            catch (_) { failed = true; if (++failures >= 3) return; await sleep(waitMs * 2 * failures); }
        }
    }
    function wake() { if (running) return; running = true; run().catch(() => {}).finally(() => { running = false; }); }

    // What was read last time, back in memory. Anything that does not look like a snapshot this code wrote is
    // ignored rather than trusted; a store that cannot be reached is asked again on the next question.
    function restore(snapshot) {
        if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.animals) || !Array.isArray(snapshot.tiles)
            || snapshot.animals.length > maxAnimals || snapshot.tiles.length > 20000) return false;
        for (const entry of snapshot.tiles) {
            if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !/^\d+\/\d+\/\d+$/.test(entry[0]) || !entry[1]
                || !Number.isFinite(entry[1].at)) continue;
            tiles.set(entry[0], { at: entry[1].at, split: entry[1].split === true, whole: entry[1].whole === true, over: entry[1].over === true });
            const [depth, x, y] = entry[0].split('/').map(Number);
            for (let d = depth - 1, px = x >> 1, py = y >> 1; d >= 0; d--, px >>= 1, py >>= 1) above.add(`${d}/${px}/${py}`);
        }
        if (!tiles.size) return false;
        if (Array.isArray(snapshot.gone)) for (const entry of snapshot.gone.slice(-500))
            if (Array.isArray(entry) && typeof entry[0] === 'string' && Number.isFinite(entry[1])) gone.set(entry[0], entry[1]);
        for (const entry of snapshot.animals)
            if (Array.isArray(entry) && entry[0] && Number.isFinite(entry[1])) put(entry[0], entry[1]);
        freshAt = Number.isFinite(snapshot.freshAt) ? snapshot.freshAt : (Number.isFinite(snapshot.savedAt) ? snapshot.savedAt : null);
        restored = true; dirty = false;
        return true;
    }
    function loadSnapshot() {
        if (!store || snapshotLoaded) return Promise.resolve();
        if (!loadingSnapshot) loadingSnapshot = (async () => {
            try { restore(await store.load()); snapshotLoaded = true; }
            catch (_) { /* not ready yet, or unreachable: the next question asks again */ }
            finally { loadingSnapshot = null; }
        })();
        return loadingSnapshot;
    }
    // Written only once the whole world has been read, and at most once per snapshotSaveMs however much changed:
    // one row of a few megabytes, not a write per tile. A failed write is tried again after the same pause.
    function saveSnapshot() {
        if (!store || saving || !dirty || !complete([WORLD]) || now() - lastSavedAt < snapshotSaveMs) return;
        const snapshot = { version: 1, savedAt: now(), freshAt,
            tiles: [...tiles].map(([key, tile]) => [key, { ...tile }]),
            animals: [...animals.values()].map(item => [item.raw, item.at]),
            gone: [...gone] };
        if (JSON.stringify(snapshot).length > snapshotMaxBytes) return;
        lastSavedAt = now();
        saving = Promise.resolve().then(() => store.save(snapshot))
            .then(() => { dirty = false; }, () => {})
            .finally(() => { saving = null; });
    }

    const near = value => Math.round(value * 1000) / 1000;
    const newestFirst = (a, b) => b.seen - a.seen || (a.raw.id < b.raw.id ? -1 : 1);
    // A list starts with the animals there is a photo of, also one that is blurred until somebody asks to see it.
    const hasPhoto = item => Boolean(item.raw.photoUrl) || item.raw.hasSensitivePhoto === true;
    const photosFirst = (a, b) => hasPhoto(b) - hasPhoto(a) || newestFirst(a, b);
    function summary(found, zoom, old) {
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
                const { raw } = cell.newest;
                alone.push({ ...Object.fromEntries(ALONE.filter(key => raw[key] !== undefined).map(key => [key, raw[key]])), old });
            } else cells.push({ id: `${zoom}/${key}${old ? '/old' : ''}`, latitude: near(cell.latitude / cell.items), longitude: near(cell.longitude / cell.items), count: cell.items,
                lastSeenAt: cell.newest.raw.lastSeenAt, photoUrl: cell.photo ? cell.photo.raw.photoUrl : null, old });
        }
        return { animals: alone, cells };
    }
    const partsOf = ({ west, south, east, north }) => (west <= east ? [{ west, south, east, north }] : [{ west, south, east: 180, north }, { west: -180, south, east, north }]);
    // A word matches where it is written, or by the kinds of animal it is a name for (the page knows those in eight
    // languages). The words of a search are used here and kept nowhere.
    function matcher(words) {
        if (!words || !words.length) return null;
        const wanted = words.map(word => ({ text: plain(word.text), types: new Set(word.types) }));
        return item => {
            if (item.words === undefined) item.words = plain([item.raw.description, item.raw.city, item.raw.district].filter(Boolean).join(' '));
            return wanted.every(word => word.types.has(item.raw.type) || item.words.includes(word.text));
        };
    }
    // The animals that fit, those of the last 90 days apart from the others.
    function sorted(parts, kind, match, region) {
        const time = now(), recent = [], older = [];
        for (const item of animals.values()) {
            if ((kind && item.kind !== kind) || (region && item.region !== region) || (parts && !parts.some(part => holds(part, item))) || (match && !match(item))) continue;
            (isOld(item.time, time) ? older : recent).push(item);
        }
        return { recent, older };
    }
    // Until the whole world has been read, a kind not met yet may still come: all of them can be chosen.
    const kindsKnown = () => !complete([WORLD]) ? [...KIND_ORDER] : KIND_ORDER.filter(kind => { for (const item of animals.values()) if (item.kind === kind) return true; return false; });
    const withAge = old => item => ({ ...item.raw, old });

    // Asks for what an area still misses. True when all of it has been read and is fresh enough to answer from.
    async function ready(parts, span) {
        await loadSnapshot();
        askedAt = now();
        const start = Math.max(WORLD_DEPTH, Math.min(VIEW_DEPTH, Math.ceil(Math.log2(360 / span))));
        const key = parts.map(part => [part.west, part.south, part.east, part.north].map(value => Math.round(value)).join(',')).join(';');
        wanted.delete(key); wanted.set(key, { area: parts, start, at: askedAt });
        if (wanted.size > 20) wanted.delete(wanted.keys().next().value);
        wake();
        if (!complete(parts)) return false;
        const age = now() - freshAt;
        if (due || age >= freshMs) {
            // Nobody waits for the regular one. After a visitor's own change, or when nobody has looked for a while, the
            // answer waits for it, and is left to the caller when it does not come.
            // After a restart the kept numbers answer while what is new is read behind them.
            const wait = due || (age >= 5 * freshMs && !(restored && !refreshedSinceRestore)),
                turn = allowed() ? refresh() : wait ? Promise.reject(new Error('busy')) : Promise.resolve();
            if (wait) { try { await turn; } catch (_) { return false; } } else turn.catch(() => {});
        }
        return true;
    }
    const crowded = parts => [...tiles].some(([name, tile]) => tile.over && parts.some(part => meets(part, tileBox(...name.split('/').map(Number)))));
    // The animals of an area for a map at this zoom: each one by itself where there is room, otherwise how many there
    // are at each place. null until the whole area has been read; a search answers from what has been read so far.
    async function view({ west, south, east, north, zoom = 0, kind = '', words = null, region = '' }) {
        const parts = partsOf({ west, south, east, north }), match = matcher(words), all = await ready(parts, north - south);
        if (!all && !match) return null;
        const { recent, older } = sorted(parts, kind, match, region), over = !all || crowded(parts);
        let world = null, worldOlder = null;
        if (complete([WORLD])) { const every = sorted(null, kind, match, region); world = every.recent.length; worldOlder = every.older.length; }
        const answer = { animals: [], cells: [], total: recent.length, older: older.length, partial: over, world, worldOlder, kinds: kindsKnown() };
        let room = listLimit;
        for (const [found, old] of [[recent, false], [older, true]]) {
            if (zoom < RECORD_ZOOM && found.length > RECORDS_MAX) {
                const { animals: alone, cells } = summary(found, Math.max(0, Math.floor(zoom)), old);
                answer.animals.push(...alone); answer.cells.push(...cells);
            } else {
                const some = found.sort(newestFirst).slice(0, zoom < RECORD_ZOOM ? found.length : room);
                room -= some.length;
                if (some.length < found.length) answer.partial = true;
                answer.animals.push(...some.map(withAge(old)));
            }
        }
        return { ...answer, complete: all };
    }
    // One page of the animals of an area, or of the world: those with a photo first, then the newest.
    async function list({ box = null, kind = '', words = null, region = '', old = false, offset = 0, limit = LIST_PAGE }) {
        const area = box || (region ? TAIWAN_BOX : null), parts = partsOf(area || WORLD), all = await ready(parts, area ? area.north - area.south : 180);
        const { recent, older } = sorted(area ? parts : null, kind, matcher(words), region);
        const time = now(), found = (old ? [...recent, ...older] : recent).sort(photosFirst), page = found.slice(offset, offset + limit);
        return { complete: all, animals: page.map(item => withAge(isOld(item.time, time))(item)), total: recent.length, older: older.length,
            next: offset + page.length < found.length ? offset + page.length : null, partial: !all || crowded(parts), kinds: kindsKnown() };
    }
    return {
        view, list, inTurn,
        learn(records, at = now()) { for (const record of records) put(record, at); },   // read for something else, and as true
        changed() { due = freshAt !== null; },          // a visitor marked, saw or deleted an animal: look before the next answer
        remove(id) { animals.delete(id); dirty = true; gone.set(id, now()); if (gone.size > 500) gone.delete(gone.keys().next().value); },
        warming: () => running && !failed,
        size: () => animals.size,
    };
}

module.exports = { createIndex, KINDS, KIND_ORDER, TAIWAN, REGION_KEYS, regionOf };
