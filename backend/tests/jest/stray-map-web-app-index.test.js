'use strict';
// The real numbers for the web map: how aihankapps-stray-map-index.js reads every animal through a source that answers
// at most `listLimit` for an area, what that costs the source, and what the page gets before it is done and when it
// cannot be. The App API is a function here; nothing goes online.
const express = require('express');
const localSupertest = require('./helpers/local-supertest');
const { createIndex } = require('../../aihankapps-stray-map-index');
const bridge = require('../../aihankapps-stray-map-app');

const LIMIT = 20;
const DEVICE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = minutes => new Date(Date.UTC(2026, 11, 24, 0, 0) + minutes * 60000).toISOString();
// 150 around Taipei, 60 around Kaohsiung, 90 in London, five on the date line; every third one is a dog.
function everyAnimal() {
    const list = [];
    const add = (count, latitude, longitude, spread) => { for (let i = 0; i < count; i++) {
        const n = list.length + 1;
        list.push({ id: uuid(n), type: n % 3 ? 'cat' : 'dog', status: 'recently_seen', condition: 'normal', description: `animal ${n}`, city: null, district: null,
            latitude: latitude + ((i * 7) % 50) / 50 * spread, longitude: longitude + ((i * 13) % 47) / 47 * spread, lastSeenAt: at(n), photoUrl: n % 2 ? `https://live.staticflickr.com/1/${n}_abcdef_q.jpg` : null });
    } };
    add(150, 24.9, 121.4, 0.3); add(60, 22.5, 120.2, 0.3); add(90, 51.4, -0.3, 0.4); add(3, 0, 179.5, 0.1); add(2, 0, -179.9, 0.1);
    return list;
}
// A source like the App API: the newest of an area, never more than the limit, and nothing to say there were more.
function sourceOf(animals) {
    const source = { animals, reads: [], busy: 0, most: 0, down: false, clock: Date.UTC(2026, 11, 24, 6, 0) };
    source.read = async (box, extra = {}) => {
        source.reads.push({ ...box, ...extra }); source.busy += 1; source.most = Math.max(source.most, source.busy);
        await new Promise(resolve => setImmediate(resolve));
        source.busy -= 1;
        if (source.down) throw new Error('down');
        const since = extra.seenWithinMinutes ? new Date(source.clock - extra.seenWithinMinutes * 60000).toISOString() : '';
        return source.animals.filter(a => a.latitude >= box.south && a.latitude <= box.north && a.longitude >= box.west && a.longitude <= box.east && a.lastSeenAt >= since)
            .sort((a, b) => (a.lastSeenAt < b.lastSeenAt ? 1 : -1)).slice(0, LIMIT);
    };
    return source;
}
const FAST = { listLimit: LIMIT, pauseMs: 0, waitMs: 0, readsPerMinute: 1e6, readsAtOnce: 1e6 };
const TAIWAN = { west: 118, south: 21, east: 123, north: 26, zoom: 7 }, ALL = { west: -180, south: -85, east: 180, north: 85, zoom: 1 };
const until = async (check, turns = 5000) => { for (let i = 0; i < turns; i++) { const value = await check(); if (value) return value; await new Promise(resolve => setImmediate(resolve)); } throw new Error('never'); };
const sum = answer => answer.cells.reduce((total, cell) => total + cell.count, answer.animals.length);

describe('counting every animal', () => {
    function start(options = {}) {
        const source = sourceOf(everyAnimal());
        const index = createIndex({ ...FAST, read: source.read, now: () => source.clock, ...options });
        return { source, index };
    }
    test('an area is unknown until all of it has been read, then its number is the real one, far past what one read answers', async () => {
        const { source, index } = start();
        expect(await index.view(TAIWAN)).toBeNull();
        const taiwan = await until(() => index.view(TAIWAN));
        expect(taiwan.total).toBe(210); expect(sum(taiwan)).toBe(210); expect(taiwan.partial).toBe(false);
        const world = await until(async () => { const answer = await index.view(ALL); return answer && answer.world !== null && answer; });
        expect(world.world).toBe(305); expect(world.total).toBe(305); expect(sum(world)).toBe(305);
        expect(source.most).toBe(1);   // never two reads at once
        // Visitors who come later cost nothing: the same area, another area, another kind.
        const before = source.reads.length;
        for (let i = 0; i < 50; i++) await index.view(TAIWAN);
        const dogs = await index.view({ ...TAIWAN, kind: 'DOG' });
        expect(dogs.total).toBe(source.animals.filter(a => a.type === 'dog' && a.latitude < 26 && a.longitude > 118 && a.latitude > 21).length);
        expect(dogs.world).toBe(source.animals.filter(a => a.type === 'dog').length);
        expect((await index.view({ ...ALL, kind: 'BIRD' })).total).toBe(0);
        const line = await index.view({ west: 179, south: -5, east: -179, north: 5, zoom: 6 });   // across the date line
        expect(line.total).toBe(5);
        expect(source.reads.length).toBe(before);
    });
    test('the area somebody looks at is read before the rest of the world', async () => {
        const { source, index } = start();
        await until(() => index.view(TAIWAN));
        expect(source.reads.every(box => box.west < 123 && box.east > 118 && box.south < 26 && box.north > 21)).toBe(true);
    });
    test('far away there are numbers for places, close by the animals themselves with all their words, newest first', async () => {
        const { index } = start();
        const far = await until(() => index.view(TAIWAN));
        expect(far.cells.length).toBeGreaterThan(0); expect(far.cells.length).toBeLessThan(20);
        const cell = far.cells[0];
        expect(Object.keys(cell).sort()).toEqual(['count', 'id', 'lastSeenAt', 'latitude', 'longitude', 'old', 'photoUrl']);
        expect(cell.photoUrl).toMatch(/^https:/);
        const close = await until(() => index.view({ west: 121.3, south: 24.8, east: 121.8, north: 25.3, zoom: 14 }));
        expect(close.cells).toEqual([]); expect(close.total).toBe(150); expect(close.partial).toBe(true);   // more than one answer holds
        expect(close.animals).toHaveLength(LIMIT); expect(close.animals[0]).toMatchObject({ id: uuid(150), description: 'animal 150' });
    });
    test('what is new is asked for at most once a minute, in one small read, and nobody waits for it', async () => {
        const { source, index } = start({ rereadMs: 1e12 });
        await until(async () => { const answer = await index.view(TAIWAN); return answer && answer.world !== null; });
        await until(() => source.busy === 0);
        const before = source.reads.length;
        source.animals.push({ ...source.animals[0], id: uuid(900), lastSeenAt: new Date(source.clock + 30000).toISOString() });
        source.clock += 59000; for (let i = 0; i < 5; i++) await index.view(TAIWAN);
        expect(source.reads.length).toBe(before);
        source.clock += 2000;
        expect((await index.view(TAIWAN)).total).toBe(210);
        await until(async () => (await index.view(TAIWAN)).total === 211);
        expect(source.reads.length).toBe(before + 1);
        expect(source.reads.at(-1)).toEqual({ west: -180, south: -90, east: 180, north: 90, seenWithinMinutes: 12 });
    });
    test('a visitor\'s own change is in the very next answer; one that moved is counted where it is now, one deleted is not', async () => {
        const { source, index } = start({ rereadMs: 1e12 });
        await until(async () => { const answer = await index.view(TAIWAN); return answer && answer.world !== null; });
        source.clock += 1000;
        source.animals.push({ ...source.animals[0], id: uuid(901), lastSeenAt: new Date(source.clock).toISOString() });
        source.animals[1].latitude = 51.5; source.animals[1].longitude = -0.1; source.animals[1].lastSeenAt = new Date(source.clock).toISOString();
        index.changed();
        const after = await index.view(TAIWAN);
        expect(after.total).toBe(210); expect(after.world).toBe(306);
        // Deleted while a read that still lists it is on its way: it does not come back.
        source.clock += 61000;
        await index.view(TAIWAN); index.remove(uuid(901)); source.animals.pop();
        await until(() => source.busy === 0);
        expect((await index.view(TAIWAN)).world).toBe(305);
        // The source cannot be asked: the caller is told, instead of an answer without the visitor's own animal.
        index.changed(); source.down = true;
        expect(await index.view(TAIWAN)).toBeNull();
        source.down = false;
        expect((await index.view(TAIWAN)).total).toBe(209);
    });
    test('an animal deleted in the App leaves when its place is read again, and the area stays answered meanwhile', async () => {
        const { source, index } = start({ rereadMs: 3600000 });
        await until(async () => { const answer = await index.view(TAIWAN); return answer && answer.world !== null; });
        source.animals.splice(0, 10);
        source.clock += 3601000;
        const totals = new Set();
        await until(async () => { const answer = await index.view(TAIWAN); expect(answer).not.toBeNull(); totals.add(answer.total); return answer.total === 200; });
        expect(Math.max(...totals)).toBeLessThanOrEqual(210);
    });
    test('a place that fills up past one read is cut finer without the area going unanswered', async () => {
        const { source, index } = start({ rereadMs: 3600000 });
        await until(async () => { const answer = await index.view(TAIWAN); return answer && answer.world !== null; });
        for (let i = 0; i < 40; i++) source.animals.push({ ...source.animals[0], id: uuid(2000 + i), latitude: 23.9 + i / 1000, longitude: 121.5 + i / 1000, lastSeenAt: new Date(source.clock).toISOString() });
        source.clock += 3601000;
        await until(async () => { const answer = await index.view(TAIWAN); expect(answer).not.toBeNull(); return answer.total === 250; });
    });
    test('nobody looking: nothing is read; the reads of a minute and of a day have an end', async () => {
        const quiet = start({ idleMs: -1 });
        expect(await quiet.index.view(TAIWAN)).toBeNull();
        for (let i = 0; i < 50; i++) await new Promise(resolve => setImmediate(resolve));
        expect(quiet.source.reads).toHaveLength(0);
        const slow = start({ readsPerMinute: 6, readsAtOnce: 3 });
        await slow.index.view(TAIWAN);
        for (let i = 0; i < 200; i++) { await new Promise(resolve => setImmediate(resolve)); }
        expect(slow.source.reads.length).toBeLessThanOrEqual(3);
        const capped = start({ readsPerDay: 5 });
        for (let i = 0; i < 200; i++) { await capped.index.view(TAIWAN); await new Promise(resolve => setImmediate(resolve)); }
        expect(capped.source.reads).toHaveLength(5); expect(await capped.index.view(TAIWAN)).toBeNull();
    });
    test('a source that is down is left alone after a few tries, and asked again when somebody looks again', async () => {
        const { source, index } = start();
        source.down = true;
        await index.view(TAIWAN);
        for (let i = 0; i < 100; i++) await new Promise(resolve => setImmediate(resolve));
        expect(source.reads.length).toBeLessThanOrEqual(3); expect(index.warming()).toBe(false);
        source.down = false;
        expect((await until(() => index.view(TAIWAN))).total).toBe(210);
    });
});

describe('old and new apart, words and pages', () => {
    const DAY = 86400000, ago = (clock, days) => new Date(clock - days * DAY).toISOString().slice(0, 10);
    function start() {
        const source = sourceOf(everyAnimal());
        // Every second one in Taipei is a notice from 2016, every fifth one of those in London names a day in March without a year.
        source.animals.forEach((animal, index) => {
            if (index < 150 && index % 2) Object.assign(animal, { condition: 'possibly_lost_pet', description: `2016年6月25日在臺北市中正路${index}號走失`, city: '台北市' });
            else if (index >= 210 && index < 300 && index % 5 === 0) Object.assign(animal, { condition: 'possibly_lost_pet', description: 'Lost tabby cat, 3 March' });
        });
        source.animals[0].description = `Lost ${ago(source.clock, 3)} 橘貓`; source.animals[0].condition = 'possibly_lost_pet';
        return { source, index: createIndex({ ...FAST, read: source.read, now: () => source.clock }) };
    }
    test('what is older than 90 days is counted apart, here and in the world', async () => {
        const { source, index } = start();
        const early = await until(() => index.view(TAIWAN));   // Taiwan is read first; what the rest of the world holds is not known then
        expect([early.world, early.kinds]).toEqual([null, ['DOG', 'CAT', 'BIRD', 'RABBIT', 'OTHER']]);
        const taiwan = await until(async () => { const answer = await index.view(TAIWAN); return answer && answer.world !== null && answer; });
        expect([taiwan.total, taiwan.older, taiwan.world, taiwan.worldOlder]).toEqual([135, 75, 212, 93]);
        const count = old => [...taiwan.cells, ...taiwan.animals].filter(item => item.old === old).reduce((total, item) => total + (item.count || 1), 0);
        expect([count(false), count(true)]).toEqual([135, 75]);
        expect(taiwan.kinds).toEqual(['DOG', 'CAT']);
        const reads = source.reads.length;
        // The list: those with a photo first, then newest first, page by page, the old ones only when asked for, all without reading more.
        const box = { west: 118, south: 21, east: 123, north: 26 }, all = [];
        for (let offset = 0; offset !== null;) { const page = await index.list({ box, offset, limit: 40 }); expect([page.total, page.older]).toEqual([135, 75]); all.push(...page.animals); offset = page.next; }
        expect(new Set(all.map(animal => animal.id)).size).toBe(135); expect(all.every(animal => !animal.old)).toBe(true);
        const split = all.findIndex(animal => !animal.photoUrl), order = all.map(animal => (animal.lostDate ? Date.parse(animal.lostDate) : Date.parse(animal.lastSeenAt)));
        expect(split).toBe(105); expect(all.slice(split).every(animal => !animal.photoUrl)).toBe(true);
        for (const part of [order.slice(0, split), order.slice(split)]) expect(part).toEqual([...part].sort((a, b) => b - a));
        expect(all[split - 1]).toMatchObject({ id: uuid(1), lostDate: ago(source.clock, 3) });   // lost three days ago, though stored last as seen
        const everything = await index.list({ box, old: true, limit: 300 });
        expect(everything.animals).toHaveLength(210); expect(everything.animals.at(-1)).toMatchObject({ old: true, lostDate: '2016-06-25', description: '2016年6月25日在臺北市中正路走失' });
        // Words are looked for in what is shown, 臺 and 台 are one, and a word may be the name of a kind.
        expect((await index.list({ words: [{ text: '台北市', types: [] }] })).older).toBe(75);
        expect((await index.list({ words: [{ text: '臺北', types: [] }], old: true })).animals).toHaveLength(30);
        expect((await index.list({ words: [{ text: '中正路5', types: [] }], old: true })).older).toBe(0);   // not in what is hidden
        const dogs = await index.list({ box, words: [{ text: '狗', types: ['dog'] }], old: true, limit: 300 });
        expect(dogs.animals.length).toBe(70); expect(dogs.animals.every(animal => animal.type === 'dog')).toBe(true);
        const map = await index.view({ ...TAIWAN, words: [{ text: 'taipei', types: [] }] });
        expect([map.total, map.older, map.world]).toEqual([0, 0, 0]);
        expect(source.reads.length).toBe(reads);
    });
    test('an animal whose only photo is blurred counts as one with a photo, and neither the list nor the map is given its address', async () => {
        const source = sourceOf(everyAnimal().slice(150, 160)), index = createIndex({ ...FAST, read: source.read, now: () => source.clock });
        source.animals.forEach((animal, n) => Object.assign(animal, { collected: true, sighted: false, hasSensitivePhoto: n === 0, photoUrl: n === 4 ? 'https://live.staticflickr.com/1/4_abcdef_q.jpg' : null, description: n === 1 ? '2026年11月2日目擊' : '街貓' }));
        const { animals } = await until(async () => { const page = await index.list({}); return page.complete && page; });
        expect(animals.map(animal => animal.id)).toEqual([155, 151, 160, 159, 158, 157, 156, 154, 153, 152].map(uuid));
        expect(animals[1]).toMatchObject({ hasSensitivePhoto: true, photoUrl: null, collected: true, sighted: false });
        const { animals: far } = await index.view(ALL);
        expect(far.find(animal => animal.id === uuid(151))).toMatchObject({ hasSensitivePhoto: true, photoUrl: null }); expect(far.find(animal => animal.id === uuid(152))).toMatchObject({ writtenDate: '2026-11-02', sighted: false });
    });
});

describe('the counties of Taiwan', () => {
    const { TAIWAN: COUNTIES, REGION_KEYS, regionOf } = require('../../aihankapps-stray-map-index');
    test('they are the ones in the page\'s menu, by the same names, and 臺 is 台', () => {
        const window = {}; require('node:vm').runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname, '../../public/AiHankApps/stray-map/regions.js'), 'utf8'), { window, Intl });
        const { TAIWAN: menu, label, isCounty } = window.StrayMapRegions;
        expect([...menu].sort()).toEqual([...REGION_KEYS].sort()); expect(menu).toHaveLength(22);
        for (const [code, name] of Object.entries(COUNTIES)) { expect(label(`TW/${code}`, 'zh-Hant')).toBe(name); expect(regionOf({ city: name })).toBe(`TW/${code}`); expect(regionOf({ city: name.replace('台', '臺') })).toBe(`TW/${code}`); }
        expect([isCounty('TW/'), isCounty('AT/9'), regionOf({ city: 'London' }), regionOf({ city: null }), regionOf({ city: '中正路' })]).toEqual([false, false, '', '', '']);
    });
    test('a county\'s animals: in the list all of them, on the map those in view, and in the numbers', async () => {
        const source = sourceOf(everyAnimal()), index = createIndex({ ...FAST, read: source.read, now: () => source.clock });
        source.animals.forEach((animal, n) => { animal.city = n < 100 ? '台北市' : n < 150 ? '新北市' : n < 210 ? '臺南市' : 'London'; });
        const taipei = await until(async () => { const answer = await index.view({ ...TAIWAN, region: 'TW/TPE' }); return answer && answer.world !== null && answer; });
        expect([taipei.total, taipei.world]).toEqual([100, 100]);
        const tainan = await index.list({ region: 'TW/TNN', limit: 300 }); expect([tainan.total, tainan.partial]).toEqual([60, false]); expect(tainan.animals.every(animal => animal.city === '臺南市')).toBe(true);
        expect((await index.list({ region: 'TW/PEN' })).total).toBe(0); expect((await index.list({ region: 'TW/TPE', words: [{ text: 'animal 7', types: [] }] })).animals.every(animal => animal.city === '台北市')).toBe(true);
    });
});

describe('the last complete reading, kept across a restart (#1208)', () => {
    function kept() {
        const store = { snapshot: null, saves: 0, down: false,
            load: async () => { if (store.down) throw new Error('down'); return store.snapshot && JSON.parse(JSON.stringify(store.snapshot)); },
            save: async snapshot => { if (store.down) throw new Error('down'); store.saves += 1; store.snapshot = JSON.parse(JSON.stringify(snapshot)); } };
        return store;
    }
    test('a restart answers with the numbers it had, without reading the world again', async () => {
        const source = sourceOf(everyAnimal()), store = kept();
        const first = createIndex({ ...FAST, read: source.read, now: () => source.clock, store, snapshotSaveMs: 0 });
        await until(async () => { const answer = await first.view(ALL); return answer && answer.world !== null && answer; });
        await until(() => store.snapshot);
        expect(store.snapshot.animals).toHaveLength(305);
        // Restart an hour later, the source now unreachable: the kept reading still answers at once.
        source.clock += 3600000; source.down = true;
        const reads = source.reads.length;
        const again = createIndex({ ...FAST, read: source.read, now: () => source.clock, store, snapshotSaveMs: 0 });
        const taiwan = await again.view(TAIWAN);
        expect(taiwan).toMatchObject({ complete: true, total: 210, world: 305 });
        expect(sum(taiwan)).toBe(210);
        // The world was not read again to answer that; only what is new is asked for, behind the answer.
        expect(source.reads.length).toBe(reads + 1);
        expect(source.reads.at(-1).seenWithinMinutes).toBeGreaterThan(0);
        const page = await again.list({ box: { west: 118, south: 21, east: 123, north: 26 }, limit: 5 });
        expect(page).toMatchObject({ complete: true, total: 210 });
    });
    test('a partial reading never replaces the kept one, and writes are throttled', async () => {
        const source = sourceOf(everyAnimal()), store = kept();
        const index = createIndex({ ...FAST, read: source.read, now: () => source.clock, store, snapshotSaveMs: 600000 });
        await index.view(TAIWAN);
        for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
        expect(store.saves).toBeLessThanOrEqual(1);   // nothing, or the one complete reading: never one per tile
        await until(async () => { const answer = await index.view(ALL); return answer && answer.world !== null; });
        await until(() => store.snapshot);
        const saves = store.saves;
        source.clock += 61000; await index.view(TAIWAN);
        await until(() => source.busy === 0);
        expect(store.saves).toBe(saves);   // a minute later is inside the throttle
    });
    test('a store that cannot be reached, or holds nonsense, leaves the counting as it was', async () => {
        const source = sourceOf(everyAnimal()), store = kept(); store.down = true;
        const index = createIndex({ ...FAST, read: source.read, now: () => source.clock, store, snapshotSaveMs: 0 });
        expect(await index.view(TAIWAN)).toBeNull();
        expect((await until(() => index.view(TAIWAN))).total).toBe(210);
        store.down = false; store.snapshot = { version: 99, animals: 'many', tiles: [] };
        const other = createIndex({ ...FAST, read: source.read, now: () => source.clock, store, snapshotSaveMs: 0 });
        expect(await other.view(TAIWAN)).toBeNull();
        expect((await until(() => other.view(TAIWAN))).total).toBe(210);
    });
    test('the snapshot store keeps one row in Postgres and refuses before the pool is ready', async () => {
        const { createSnapshotStore } = require('../../aihankapps-stray-map-snapshot');
        const queries = []; let ready = false;
        const pool = { query: async (sql, values) => { queries.push([sql, values]); return { rows: sql.startsWith('SELECT') ? [{ snapshot: { version: 1 } }] : [] }; } };
        const store = createSnapshotStore({ getPool: () => pool, isReady: () => ready });
        await expect(store.load()).rejects.toThrow('not ready');
        ready = true;
        await store.save({ version: 1, animals: [] });
        expect(await store.load()).toEqual({ version: 1 });
        expect(queries.filter(([sql]) => sql.includes('CREATE TABLE'))).toHaveLength(1);
        expect(queries.some(([sql]) => sql.includes('ON CONFLICT (id) DO UPDATE'))).toBe(true);
    });
});

describe('what the page is answered', () => {
    async function setup(options = {}) {
        const source = sourceOf(everyAnimal()), calls = [];
        let busy = 0, highest = 0;
        // More than 1000 in the world, as far as the old question can tell.
        const crowd = Array.from({ length: 1000 }, (_v, i) => ({ id: uuid(5000 + i), type: 'cat', latitude: i < 4 ? 25 : -10, longitude: i < 4 ? 121.5 : 20 + i / 1000, lastSeenAt: at(i) }));
        const app = express(); app.use(express.json());
        app.use('/app', bridge.createRouter({ upstream: 'https://api.example', visitorPerMinute: 0, origins: new Set(['https://eclawbot.com']), now: () => source.clock,
            indexOptions: { ...FAST, ...options },
            fetchImpl: async (href, init) => {
                busy += 1; highest = Math.max(highest, busy);
                try { return await answer(href, init); } finally { busy -= 1; }
            } }));
        const answer = async (href, init) => {
            const url = new URL(href), query = Object.fromEntries([...url.searchParams].map(([key, value]) => [key, Number(value)]));
            calls.push({ url, init });
            if (init.method !== 'GET') return new Response(init.method === 'DELETE' ? null : JSON.stringify({ id: uuid(1) }), { status: init.method === 'DELETE' ? 204 : 201, headers: { 'content-type': 'application/json' } });
            if (query.west === -180 && query.east === 180 && !query.seenWithinMinutes) return new Response(JSON.stringify(crowd), { headers: { 'content-type': 'application/json' } });
            try { return new Response(JSON.stringify(await source.read(query, query.seenWithinMinutes ? { seenWithinMinutes: query.seenWithinMinutes } : {})), { headers: { 'content-type': 'application/json' } }); }
            catch (_) { return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } }); }
        };
        return { source, calls, most: () => highest, request: await localSupertest(app) };
    }
    const ask = '/app/animals/view?west=118&south=21&east=123&north=26&zoom=7';
    test('while it is still counting the page gets what it got before, and is told to ask again soon; then the real number', async () => {
        const { request, calls, most } = await setup();
        const first = await request.get(ask).expect(200);
        expect(first.body).toMatchObject({ complete: false, partial: true, cells: [], total: null, world: null, kinds: ['DOG', 'CAT', 'BIRD', 'RABBIT', 'OTHER'], refreshSeconds: 4 });
        expect(first.body.animals).toHaveLength(4);   // the ones of the world's newest 1000 that are here
        expect((await request.get(`${ask}&region=TW/KHH`).expect(200)).body.animals).toEqual([]);   // and of those, the ones of a county
        const whole = await until(async () => { const answer = await request.get(ask).expect(200); return answer.body.complete && answer.body; }, 300);
        expect(whole).toMatchObject({ total: 210, partial: false });
        expect(sum(whole)).toBe(210);
        const dogs = await request.get(`${ask}&kind=DOG`).expect(200);
        expect(dogs.body.total).toBe(70);
        // Every read is this server's own, never a visitor's.
        expect(new Set(calls.map(call => call.init.headers['x-device-id'])).size).toBe(1);
        expect(most()).toBe(1);   // the old question's reads and the counting take turns
        // The old question is answered as it always was.
        const old = await request.get('/app/animals?west=118&south=21&east=123&north=26').expect(200);
        expect(Object.keys(old.body).sort()).toEqual(['animals', 'partial']); expect(old.body.animals[0]).toMatchObject({ old: false, notice: false }); expect(old.body.animals).toHaveLength(4); expect(old.body.partial).toBe(true);
    });
    test('when it cannot count, the page still gets what it got before', async () => {
        const { source, request } = await setup();
        source.down = true;   // the areas cannot be read, the world's newest can
        for (let i = 0; i < 5; i++) await request.get(ask).expect(200);
        const answer = await until(async () => { const { body } = await request.get(ask).expect(200); return body.refreshSeconds === 60 && body; }, 300);
        expect(answer.complete).toBe(false); expect(answer.animals).toHaveLength(4);
    });
    test('the words of a search travel in the body, are written nowhere, and are answered with a page of the list', async () => {
        const spies = ['log', 'info', 'warn', 'error', 'debug'].map(name => jest.spyOn(console, name).mockImplementation(() => {}));
        const { request, calls } = await setup();
        await until(async () => (await request.get(ask)).body.complete, 300);
        const words = [{ text: 'animal 15', types: [] }];
        const page = await request.post('/app/animals/list').send({ words }).expect(200);
        expect(page.body.total).toBe(11); expect(page.body.animals[0].description).toBe('animal 159'); expect(page.body.next).toBeNull();
        const map = await request.post('/app/animals/view').send({ west: 118, south: 21, east: 123, north: 26, zoom: 7, words }).expect(200);
        expect(map.body).toMatchObject({ complete: true, total: 11 });
        expect(calls.some(call => /animal(%20|\+| )15/.test(String(call.url)) || /animal 15/.test(String(call.init.body)))).toBe(false);
        for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain('animal 15');
        // In an address they are not listened to.
        expect((await request.get(`${ask}&words=nothing`).expect(200)).body.total).toBe(210);
        for (const body of [{ words: 'x' }, { words: [{ text: '' }] }, { words: [{ text: 'x'.repeat(61) }] }, { words: [{ text: 'a', types: ['<b>'] }] }, { words: Array(9).fill({ text: 'a' }) }, { offset: -1 }, { limit: 1000 }, { kind: 'UNICORN' }, { west: 1 }])
            await request.post('/app/animals/list').send(body).expect(400, { error: 'validation_error' });
    });
    test('before anything else has been read, a list and a search answer from the world\'s newest', async () => {
        const { request } = await setup();
        const page = await request.post('/app/animals/list').send({ west: 118, south: 21, east: 123, north: 26 }).expect(200);
        expect(page.body).toMatchObject({ complete: false, partial: true, total: 4 }); expect(page.body.refreshSeconds).toBe(4);
    });
    test('questions that make no sense are answered here', async () => {
        const { request, calls } = await setup();
        for (const query of ['west=0&south=10&east=1&north=5&zoom=3', 'west=0&south=0&east=1&north=5', 'west=0&south=0&east=1&north=5&zoom=x', 'west=0&south=0&east=1&north=5&zoom=3&kind=UNICORN', 'west=0&south=0&east=1&north=5&zoom=3&kind=CAT&kind=DOG', 'west=0&south=0&east=1&north=5&zoom=3&region=TW/XXX', 'west=0&south=0&east=1&north=5&zoom=3&region=AT/9'])
            await request.get(`/app/animals/view?${query}`).expect(400, { error: 'validation_error' });
        await request.post('/app/animals/list').send({ region: ['TW/TPE'] }).expect(400, { error: 'validation_error' });
        expect(calls).toHaveLength(0);
    });
    test('an animal deleted on this page is out of the number at once', async () => {
        const { request } = await setup();
        await until(async () => (await request.get(ask)).body.complete, 300);
        await request.delete(`/app/animals/${uuid(5)}`).set('x-device-id', DEVICE).set('origin', 'https://eclawbot.com').expect(204);
        expect((await request.get(ask).expect(200)).body).toMatchObject({ complete: true, total: 209 });
    });
});
