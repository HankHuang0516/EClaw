/**
 * AiHankApps 營運數據: the collector's parsers, the read API's query rules, and the chart maths shared with the page.
 * Fixtures are trimmed copies of what the public endpoints answered on 2026-11-10.
 */
const express = require('express');
const http = require('http');
const ops = require('../../aihankapps-ops');
const math = require('../../public/AiHankApps/ops/ops-view.js');

const cpuHistory = {
    checkedAt: 1794268793639, freshness: { latestObservedAt: 1794268789853, dataFresh: true, monitorStatus: 'healthy' },
    workers: [{ id: 'minimax-runtime', name: 'MiniMax Code runtime' }, { id: 'wishlist-retail', name: 'Wishlist 原價與 CP 查找' }, { id: 'bad id', name: 'x' }],
    points: [
        { at: 1794264900000, total: { cpuHostPercent: 0.096, cpuCorePercent: 0.974 }, partialTotal: { cpuHostPercent: 0.096, cpuCorePercent: 0.974 },
            workers: { 'minimax-runtime': { cpuHostPercent: 0.039, cpuCorePercent: 0.389 }, 'wishlist-retail': { cpuHostPercent: 0, cpuCorePercent: 0 } } },
        { at: 1794265200000, total: { cpuHostPercent: null, cpuCorePercent: null }, partialTotal: { cpuHostPercent: 0.05, cpuCorePercent: 0.5 },
            workers: { 'minimax-runtime': { cpuHostPercent: null, cpuCorePercent: null }, 'wishlist-retail': { cpuHostPercent: 0.05, cpuCorePercent: 0.5 }, 'bad id': { cpuCorePercent: 1 } } },
        { at: 'nonsense', total: { cpuCorePercent: 3 } },
    ],
};
const workHistory = {
    series: [
        { workerId: 'wishlist-retail', workerName: 'Wishlist 原價與 CP 查找', metric: 'retail_cp_evaluated', label: '完成 CP 評估的商品', unit: 'product', measured: true },
        { workerId: 'timehut-shiguang', workerName: '時光相簿場景智慧標籤', metric: 'photos_tagged', label: '完成場景標籤的照片', unit: 'photo', measured: true },
    ],
    points: [
        { at: 1794247200000, workers: { 'wishlist-retail': { retail_cp_evaluated: { count: 3, lowerBound: 3, coverage: 'complete' } }, 'timehut-shiguang': { photos_tagged: { count: 0, lowerBound: 0, coverage: 'complete' } } } },
        { at: 1794250800000, workers: { 'wishlist-retail': { retail_cp_evaluated: { count: null, lowerBound: 2, coverage: 'in_progress' } }, 'timehut-shiguang': { photos_tagged: { count: null, lowerBound: 0, coverage: 'not_observed' } } } },
    ],
};
const workSummary = { workers: [{ id: 'wishlist-retail', name: 'Wishlist 原價與 CP 查找', measured: true, metrics: [
    { id: 'retail_cp_evaluated', label: '完成 CP 評估的商品', unit: 'product', measured: true, definition: 'x', cumulative: { sinceCollectionStart: 25, knownTotalLowerBound: 25, isCompleteHistory: false }, collectionStartedAt: 1794062507000, lastCompletedAt: 1794266000000 },
] }, { id: 'minimax-runtime', name: 'MiniMax Code runtime', measured: false, metrics: [] }] };
const listingReport = {
    asOf: '2026-11-09T23:59:33.645Z', coverage: { from: '2026-10-12T09:13:54.811Z' }, freshness: { state: 'fresh', latestFirstPublishAt: '2026-11-09T23:59:32.753Z' },
    successfulListings: { today: { date: '2026-11-10', count: 868, partial: true }, yesterday: { date: '2026-11-09', count: 513 }, last60Minutes: { count: 129 }, cumulative: { from: '2026-10-12T09:13:54.811Z', count: 6782 } },
    hourly: { points: [
        { hourStart: '2026-11-08T00:00:00.000Z', firstPublished: 6, republishedNotCounted: 0, covered: true },
        { hourStart: '2026-11-08T01:00:00.000Z', firstPublished: 2, republishedNotCounted: 1, covered: true },
        { hourStart: '2026-11-08T02:00:00.000Z', firstPublished: 0, republishedNotCounted: 0, covered: false },
    ] },
    measuredRates: { last24CompleteHours: { perHour: 49.88 }, last168CompleteHours: { perHour: 19.88 } },
    target: { kind: 'target_not_actual', state: 'available', perHour: 100 },
    live: { publiclyVisible: { count: 6716 }, records: { total: 6967, published: 6794, privatePending: 104, withdrawn: 69 }, waitingToPublish: { count: 104 }, processing: { value: null, state: 'unavailable' } },
};

describe('aihankapps-ops parsers', () => {
    test('cpu history: totals only when measured, workers by id, bad ids and times dropped', () => {
        const { points, workers } = ops.cpuPoints(cpuHistory);
        expect(workers).toEqual({ 'minimax-runtime': 'MiniMax Code runtime', 'wishlist-retail': 'Wishlist 原價與 CP 查找' });
        const ids = points.map(p => p.series + '@' + p.at);
        expect(ids).toContain('cpu.total.core@1794264900000');
        expect(ids).toContain('cpu.total.host@1794264900000');
        expect(ids).not.toContain('cpu.total.core@1794265200000');
        expect(ids).toContain('cpu.wishlist-retail.core@1794265200000');
        expect(ids).not.toContain('cpu.minimax-runtime.core@1794265200000');
        expect(ids.some(id => id.includes('bad id'))).toBe(false);
        expect(points.find(p => p.series === 'cpu.minimax-runtime.core' && p.at === 1794264900000).value).toBe(0.389);
        expect(ops.cpuPoints(null).points).toEqual([]);
    });
    test('work history: complete hours become exact counts (zero included), everything else is left out', () => {
        const { points, catalog } = ops.workPoints(workHistory);
        expect(points).toEqual([
            { series: 'work.wishlist-retail.retail_cp_evaluated', at: 1794247200000, value: 3 },
            { series: 'work.timehut-shiguang.photos_tagged', at: 1794247200000, value: 0 },
        ]);
        expect(catalog.map(c => c.id)).toEqual(['work.wishlist-retail.retail_cp_evaluated', 'work.timehut-shiguang.photos_tagged']);
        expect(catalog[0]).toMatchObject({ group: 'work', kind: 'count', worker: 'wishlist-retail', label: '完成 CP 評估的商品', unit: 'product' });
    });
    test('work summary: catalog with definitions and running totals', () => {
        const { catalog, totals } = ops.workSummary(workSummary);
        expect(catalog).toHaveLength(1);
        expect(totals['work.wishlist-retail.retail_cp_evaluated']).toEqual({ sinceCollectionStart: 25, knownTotalLowerBound: 25, isCompleteHistory: false, collectionStartedAt: 1794062507000, lastCompletedAt: 1794266000000 });
    });
    test('listing report: covered hours, stock gauges at asOf, and the summary', () => {
        const { hourly, gauges, summary } = ops.listingPoints(listingReport);
        expect(hourly).toEqual([
            { series: 'wishlist.listed', at: Date.parse('2026-11-08T00:00:00.000Z'), value: 6 },
            { series: 'wishlist.republished', at: Date.parse('2026-11-08T00:00:00.000Z'), value: 0 },
            { series: 'wishlist.listed', at: Date.parse('2026-11-08T01:00:00.000Z'), value: 2 },
            { series: 'wishlist.republished', at: Date.parse('2026-11-08T01:00:00.000Z'), value: 1 },
        ]);
        const asOf = Date.parse('2026-11-09T23:59:33.645Z');
        expect(gauges).toEqual([
            { series: 'wishlist.visible', at: asOf, value: 6716 }, { series: 'wishlist.published', at: asOf, value: 6794 },
            { series: 'wishlist.waiting', at: asOf, value: 104 }, { series: 'wishlist.withdrawn', at: asOf, value: 69 },
        ]);
        expect(summary).toMatchObject({ today: { date: '2026-11-10', count: 868, partial: true }, yesterday: { date: '2026-11-09', count: 513 }, perHour24h: 49.88, targetPerHour: 100, publiclyVisible: 6716, waitingToPublish: 104 });
        expect(summary.cumulative.count).toBe(6782);
    });
    test('chat pending: only a fresh ok answer becomes a point; status snapshot keeps numbers and health only', () => {
        expect(ops.chatPendingPoint({ status: 'ok', observedAt: 1794263531309, pendingCount: 0, needApproval: 0, approvedWaitingSend: 0 }).points).toEqual([{ series: 'wishlist.chatPending', at: 1794263531309, value: 0 }]);
        expect(ops.chatPendingPoint({ status: 'stale', observedAt: 1794263531309, pendingCount: null }).points).toEqual([]);
        const snap = ops.statusSnapshot({ checkedAt: 1, observedAt: 2, dataFresh: true, health: 'degraded', monitor: { status: 'healthy' }, workers: [{ id: 'a', name: 'A', health: 'unknown', processOnline: true, cpuCorePercent: 2.5, cpuHostPercent: 0.25, memoryBytes: 10, coverage: 'process_only', secret: 'no' }], recordedCounts: { completed: 3 } });
        expect(snap.workers[0]).toEqual({ id: 'a', name: 'A', health: 'unknown', processOnline: true, cpuCorePercent: 2.5, cpuHostPercent: 0.25, memoryBytes: 10, coverage: 'process_only', issues: [], issueDetails: [] });
        // A network path check has no process: its null stays null (false would read as 「沒有在執行」 on the hub).
        const path = ops.statusSnapshot({ workers: [{ id: 'p', name: 'P', health: 'unhealthy', processOnline: null, coverage: 'network_path_check', issues: ['user_path_blocked'] },
            { id: 'off', name: 'O', health: 'unhealthy', processOnline: false }, { id: 'odd', name: 'X', processOnline: 'yes' }] });
        expect(path.workers.map(w => w.processOnline)).toEqual([null, false, null]);
        // monitor 1.7.0 issue codes pass through as codes and times only; anything else is dropped
        const quota = ops.statusSnapshot({ workers: [{ id: 'm', name: 'M', health: 'degraded', processOnline: true,
            issues: ['recorded_error_without_later_result', 'minimax_quota_exhausted', 'Bad Code', 7, 'x'.repeat(80)],
            issueDetails: [{ code: 'minimax_quota_exhausted', since: 1794353011000, nextAttemptAt: '2026-11-11T00:10:00Z', httpStatus: 402.5, text: 'SECRET' },
                { code: 'server_poll_failed', since: -1, nextAttemptAt: null, httpStatus: 503 }, { code: '<b>', since: 1 }, null] }] }).workers[0];
        expect(quota.issues).toEqual(['recorded_error_without_later_result', 'minimax_quota_exhausted']);
        expect(quota.issueDetails).toEqual([{ code: 'minimax_quota_exhausted', since: 1794353011000, nextAttemptAt: Date.parse('2026-11-11T00:10:00Z'), httpStatus: null },
            { code: 'server_poll_failed', since: null, nextAttemptAt: null, httpStatus: 503 }]);
        expect(JSON.stringify(quota)).not.toContain('SECRET');
        expect(snap.recordedCounts).toEqual({ completed: 3 });
        expect(ops.statusSnapshot({})).toBeNull();
    });
    test('catalog: static series plus one CPU pair per worker and the work series from the monitor', () => {
        const series = ops.catalogFrom({ workers: { 'wishlist-retail': 'Wishlist 原價與 CP 查找' }, workCatalog: ops.workSummary(workSummary).catalog });
        const ids = series.map(s => s.id);
        expect(ids).toEqual(expect.arrayContaining(['cpu.total.core', 'wishlist.listed', 'wishlist.chatPending', 'cpu.wishlist-retail.core', 'cpu.wishlist-retail.host', 'work.wishlist-retail.retail_cp_evaluated']));
        expect(series.find(s => s.id === 'cpu.wishlist-retail.core')).toMatchObject({ kind: 'gauge', unit: '%core', label: 'Wishlist 原價與 CP 查找', worker: 'wishlist-retail' });
    });
});

describe('aihankapps-ops read API', () => {
    test('series query rules', () => {
        expect(ops.parseSeriesQuery({ ids: 'cpu.total.core, wishlist.listed', step: 'hour', from: '1000', to: '7210000' })).toEqual({ ids: ['cpu.total.core', 'wishlist.listed'], from: 1000, to: 7210000, step: 'hour' });
        expect(ops.parseSeriesQuery({ ids: '' }).error).toBe('INVALID_IDS');
        expect(ops.parseSeriesQuery({ ids: 'bad id' }).error).toBe('INVALID_IDS');
        expect(ops.parseSeriesQuery({ ids: Array.from({ length: 25 }, (_, i) => 'a' + i).join(',') }).error).toBe('INVALID_IDS');
        expect(ops.parseSeriesQuery({ ids: 'cpu.total.core', step: 'week' }).error).toBe('INVALID_STEP');
        expect(ops.parseSeriesQuery({ ids: 'cpu.total.core', from: '10', to: '5' }).error).toBe('INVALID_RANGE');
        expect(ops.parseSeriesQuery({ ids: 'cpu.total.core', step: 'minute', from: '0', to: String(15 * 86400000) }).error).toBe('RANGE_TOO_WIDE_FOR_MINUTE');
        expect(ops.parseSeriesQuery({ ids: 'cpu.total.core', step: 'hour', from: '0', to: String(4000 * 3600000) }).error).toBe('TOO_MANY_POINTS');
        const dflt = ops.parseSeriesQuery({ ids: 'cpu.total.core' });
        expect(dflt.step).toBe('hour'); expect(dflt.to - dflt.from).toBe(24 * 3600000);
    });
    test('observation rate: measured from the first stored hour when the table is younger than a week', async () => {
        const now = Date.parse('2026-11-10T01:30:00Z'), first = Date.parse('2026-11-09T00:16:00Z');
        const pool = { query: async sql => (/MIN\(at\)/.test(sql) ? { rows: [{ first: new Date(first) }] } : { rows: [{ hours: 23 }] }) };
        expect(await ops.observation7d(pool, now)).toEqual({ observedHours: 23, windowHours: 25, rate: 0.92, since: '2026-11-09T00:00:00.000Z' });
        const week = { query: async sql => (/MIN\(at\)/.test(sql) ? { rows: [{ first: new Date(now - 30 * 86400000) }] } : { rows: [{ hours: 170 }] }) };
        expect(await ops.observation7d(week, now)).toMatchObject({ observedHours: 168, windowHours: 168, rate: 1 });
        expect(await ops.observation7d({ query: async () => ({ rows: [{ first: null }] }) }, now)).toBeNull();
    });
    test('router: 400 on bad queries, 503 when the database is down, catalog without a database row', async () => {
        const calls = [];
        const pool = { query: async (sql, params) => { calls.push({ sql, params }); if (/FROM aihankapps_ops_meta/.test(sql) || /FROM aihankapps_ops_points GROUP BY step/.test(sql)) return { rows: [], rowCount: 0 }; return { rows: [], rowCount: 0 }; } };
        const app = express(); app.use('/api/aihankapps/ops', ops.createRouter(() => pool));
        const server = await new Promise(resolve => { const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s)); });
        const base = 'http://127.0.0.1:' + server.address().port + '/api/aihankapps/ops';
        const get = async path => { const res = await fetch(base + path); return { status: res.status, body: await res.json(), cache: res.headers.get('cache-control') }; };
        try {
            const bad = await get('/series?ids=nope%20nope');
            expect(bad.status).toBe(400); expect(bad.body.errorCode).toBe('INVALID_IDS'); expect(bad.cache).toBe('no-store');
            const cat = await get('/catalog');
            expect(cat.status).toBe(200); expect(cat.body.series.map(s => s.id)).toContain('wishlist.listed'); expect(cat.cache).toBe('public, max-age=30');
            expect(calls.some(c => /CREATE TABLE IF NOT EXISTS aihankapps_ops_points/.test(c.sql))).toBe(true);
            const ok = await get('/series?ids=wishlist.listed&step=day&from=0&to=' + 40 * 86400000);
            expect(ok.status).toBe(200); expect(ok.body.series['wishlist.listed']).toEqual({ kind: 'count', points: [] });
            const dayQuery = calls.find(c => /date_trunc\(\$4/.test(c.sql));
            expect(dayQuery.params[3]).toBe('day'); expect(dayQuery.params[4]).toBe('Asia/Taipei');
            const down = express(); down.use('/x', ops.createRouter(() => ({ query: async () => { throw new Error('connection refused'); } })));
            const s2 = await new Promise(resolve => { const s = http.createServer(down).listen(0, '127.0.0.1', () => resolve(s)); });
            const res = await fetch('http://127.0.0.1:' + s2.address().port + '/x/latest');
            expect(res.status).toBe(503); expect((await res.json()).errorCode).toBe('OPS_UNAVAILABLE');
            s2.close();
        } finally { server.close(); }
    });
    test('router: a failing answer says since when this route has been failing (failingSince); a good read ends the run, a long gap starts a new one', async () => {
        // 2026-12-15: the hub's alert answer reads once; this is the memory it judges a failed read by (90 s, like the page).
        const clock = { t: 1000000 }, db = { down: true };
        const pool = { query: async () => { if (db.down) throw new Error('connection refused'); return { rows: [], rowCount: 0 }; } };
        const app = express(); app.use('/ops', ops.createRouter(() => pool, { now: () => clock.t }));
        const server = await new Promise(resolve => { const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s)); });
        const get = async path => { const res = await fetch('http://127.0.0.1:' + server.address().port + '/ops' + path); return { status: res.status, body: await res.json() }; };
        try {
            expect(await get('/latest')).toEqual({ status: 503, body: { success: false, errorCode: 'OPS_UNAVAILABLE', failingSince: 1000000 } });
            clock.t += 60000;
            expect((await get('/latest')).body.failingSince).toBe(1000000);                // the same run, 60 s on
            expect((await get('/catalog')).body.failingSince).toBe(clock.t);                // each route keeps its own
            clock.t += ops.FAIL_GAP_MS + 1;
            expect((await get('/latest')).body.failingSince).toBe(clock.t);                 // nothing read for over 5 minutes: a new run
            db.down = false; clock.t += 1000;
            const ok = await get('/latest');
            expect(ok.status).toBe(200);
            expect(ok.body.serverNow).toBe(clock.t);                                       // 12/19：頁面用伺服器的時鐘比「多久沒更新」
            db.down = true; clock.t += 1000;
            const again = clock.t;
            expect((await get('/latest')).body.failingSince).toBe(again);                   // a good read ended the run
            expect((await get('/series?ids=wishlist.listed')).body.failingSince).toBe(again);
            clock.t += 1000;
            expect((await get('/series?ids=nope%20nope')).status).toBe(400);                // a refused query says nothing about the source
            expect((await get('/series?ids=wishlist.listed')).body.failingSince).toBe(again);
            expect(ops.FAIL_GAP_MS).toBe(5 * 60000);
        } finally { server.close(); }
    });
    test('collector: fetches with a named UA, stores points, and records errors without throwing', async () => {
        const store = { points: [], meta: {} }, urls = [];
        const pool = { query: async (sql, params) => {
            if (/INSERT INTO aihankapps_ops_points \(series, step, at, value, peak, n\) VALUES/.test(sql)) { for (let i = 0; i < params.length; i += 6) store.points.push({ series: params[i], step: params[i + 1], at: params[i + 2].getTime(), value: params[i + 3] }); return { rowCount: params.length / 6 }; }
            if (/INSERT INTO aihankapps_ops_meta/.test(sql)) { store.meta[params[0]] = JSON.parse(params[1]); return { rowCount: 1 }; }
            if (/GROUP BY step/.test(sql)) return { rows: [], rowCount: 0 };
            return { rows: [], rowCount: 0 };
        } };
        const fetchImpl = async (url, init) => { urls.push(url); expect(init.headers['User-Agent']).toBe(ops.OUTBOUND_UA);
            if (url.includes('cpu-history')) return { status: 200, json: async () => cpuHistory };
            if (url.includes('work-summary')) return { status: 200, json: async () => workSummary };
            if (url.includes('work-history')) return { status: 200, json: async () => workHistory };
            if (url.includes('listing-report')) return { status: 200, json: async () => listingReport };
            if (url.includes('wishlist-chat-pending')) return { status: 503, json: async () => ({}) };
            if (url.includes('status')) return { status: 200, json: async () => ({ checkedAt: 1, observedAt: 2, dataFresh: true, health: 'healthy', monitor: { status: 'healthy' }, workers: [{ id: 'wishlist-retail', name: 'W', processOnline: true, cpuCorePercent: 1, cpuHostPercent: 0.1, memoryBytes: 500 }] }) };
            throw new Error('unexpected ' + url);
        };
        const c = ops.createCollector(() => pool, { fetchImpl, log: { error() {} }, now: () => 1794270000000 });
        await c.bootstrap();
        expect(urls[0]).toBe('https://minimax-monitor.eclawbot.com/api/monitor/public/cpu-history?minutes=1440&stepMinutes=2');
        expect(urls).toContain('https://wishlist-app-production.up.railway.app/api/public/listing-report?hours=2160');
        expect(store.points.filter(p => p.step === 'm' && p.series === 'cpu.total.core')).toHaveLength(1);
        expect(store.points.filter(p => p.step === 'h' && p.series === 'wishlist.listed')).toHaveLength(2);
        expect(store.points.find(p => p.series === 'mem.wishlist-retail')).toMatchObject({ step: 'm', at: 2, value: 500 });
        expect(store.meta.workers).toEqual({ 'minimax-runtime': 'MiniMax Code runtime', 'wishlist-retail': 'Wishlist 原價與 CP 查找' });
        expect(store.meta.listingSummary.today.count).toBe(868);
        expect(store.meta.workTotals.totals['work.wishlist-retail.retail_cp_evaluated'].knownTotalLowerBound).toBe(25);
        expect(c.state.errors.chat.message).toBe('HTTP_503');
        expect(c.state.errors.cpu).toBeUndefined();
        // A day of CPU history that times out through the tunnel falls back to six hours, then to the usual window.
        const tried = [], slow = async (url, init) => { if (url.includes('cpu-history')) { tried.push(url.replace(/.*minutes=/, 'minutes=')); if (!url.includes('minutes=20&')) throw new Error('The operation was aborted due to timeout'); return { status: 200, json: async () => cpuHistory }; } return fetchImpl(url, init); };
        const empty = { query: async (sql, params) => (/GROUP BY step/.test(sql) ? { rows: [], rowCount: 0 } : pool.query(sql, params)) };
        const c2 = ops.createCollector(() => empty, { fetchImpl: slow, log: { error() {} }, now: () => 1794270000000 });
        await c2.bootstrap();
        expect(tried).toEqual(['minutes=1440&stepMinutes=2', 'minutes=360&stepMinutes=1', 'minutes=20&stepMinutes=1']);
        expect(c2.state.errors.cpu).toBeUndefined();
    });
});

describe('ops chart maths', () => {
    test('zoom thresholds pick the axis unit, never finer than the series allows', () => {
        expect(math.pickStep(3600e3)).toBe('minute');
        expect(math.pickStep(6 * 3600e3)).toBe('minute');
        expect(math.pickStep(6 * 3600e3 + 1)).toBe('hour');
        expect(math.pickStep(7 * 86400e3)).toBe('hour');
        expect(math.pickStep(30 * 86400e3)).toBe('day');
        expect(math.pickStep(121 * 86400e3)).toBe('month');
        expect(math.pickStep(3600e3, 'hour')).toBe('hour');
    });
    test('Taipei buckets and labels', () => {
        const t = Date.parse('2026-11-09T23:40:00Z'); // 2026-11-10 07:40 Taipei
        expect(math.bucketStart(t, 'minute')).toBe(Date.parse('2026-11-09T23:40:00Z'));
        expect(math.bucketStart(t, 'hour')).toBe(Date.parse('2026-11-09T23:00:00Z'));
        expect(math.bucketStart(t, 'day')).toBe(Date.parse('2026-11-09T16:00:00Z'));
        expect(math.bucketStart(t, 'month')).toBe(Date.parse('2026-10-31T16:00:00Z'));
        expect(math.bucketNext(math.bucketStart(t, 'month'), 'month')).toBe(Date.parse('2026-11-30T16:00:00Z'));
        expect(math.formatTick(t, 'minute')).toBe('11/10 07:40');
        expect(math.formatTick(t, 'minute', t - 60e3)).toBe('07:40');
        expect(math.formatTick(math.bucketStart(t, 'day'), 'day')).toBe('2026/11/10');
        expect(math.formatTick(math.bucketStart(t, 'month'), 'month')).toBe('2026/11');
        expect(math.formatBucket(math.bucketStart(t, 'hour'), 'hour')).toBe('2026/11/10 07:00–08:00');
        expect(math.formatBucket(math.bucketStart(t, 'day'), 'day')).toBe('2026/11/10');
    });
    test('ticks stay readable and align to local boundaries; nice ticks and number formats', () => {
        const from = Date.parse('2026-11-01T16:00:00Z'), to = Date.parse('2026-11-08T16:00:00Z');
        const days = math.ticksFor(from, to, 'day', 700, 72);
        expect(days.length).toBeGreaterThan(3); expect(days.every(x => math.parts(x).h === 0)).toBe(true);
        const hours = math.ticksFor(from, from + 6 * 3600e3, 'minute', 1000, 72);
        expect(hours.length).toBeGreaterThan(4); expect(hours.length).toBeLessThan(16);
        expect(math.niceTicks(0, 7, 4)).toEqual({ ticks: [0, 2, 4, 6, 8], unit: 2, min: 0, max: 8 });
        expect(math.formatNumber(0.974, '%core')).toBe('1.0%');
        expect(math.formatNumber(6716, 'item')).toBe('6,716');
        expect(math.formatNumber(null)).toBe('—');
        expect(math.unitLabel('product')).toBe('件');
        expect(math.cumulative([[1, 2], [2, 3], [3, 0]])).toEqual([[1, 2], [2, 5], [3, 5]]);
    });
});

describe('fresh rolling work summaries', () => {
    const now = Date.UTC(2026, 10, 15, 4, 20);
    const snapshot = () => ({ workers: [{ id: 'wishlist-retail', metrics: [
        { id: 'retail_lookups_completed', last60Minutes: { from: now - 3660000, to: now - 60000, count: 0, lowerBound: 0, coverage: 'complete', fresh: true } },
        { id: 'retail_cp_evaluated', last60Minutes: { from: now - 3660000, to: now - 60000, count: 7, lowerBound: 7, coverage: 'complete', fresh: true } },
    ] }] });
    function setup(fetchImpl) {
        const meta = {};
        const pool = { query: async (sql, params) => {
            if (/INSERT INTO aihankapps_ops_meta/.test(sql)) meta[params[0]] = JSON.parse(params[1]);
            return { rows: [], rowCount: 0 };
        } };
        return { meta, pool, collector: ops.createCollector(() => pool, { fetchImpl, now: () => now, log: { error() {} } }) };
    }
    test('a lightweight refresh stores actual zero and CP counts without importing history', async () => {
        const fetchImpl = jest.fn(async () => ({ status: 200, json: async () => snapshot() }));
        const { meta, collector } = setup(fetchImpl);
        await collector.collectWorkSummary();
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(fetchImpl.mock.calls[0][0]).toMatch(/\/work-summary$/);
        expect(meta.workTotals.totals['work.wishlist-retail.retail_lookups_completed'].last60Minutes.count).toBe(0);
        expect(meta.workTotals.totals['work.wishlist-retail.retail_cp_evaluated'].last60Minutes.count).toBe(7);
    });
    test('a history failure cannot discard a successfully collected summary', async () => {
        const { meta, collector } = setup(async url => url.endsWith('work-summary')
            ? { status: 200, json: async () => snapshot() } : { status: 503 });
        await collector.collectWork();
        expect(meta.workTotals.totals['work.wishlist-retail.retail_cp_evaluated'].last60Minutes.count).toBe(7);
        expect(collector.state.errors.work.message).toBe('HTTP_503');
        expect(collector.state.errors.workSummary).toBeUndefined();
    });
    test('malformed and failed responses preserve the prior observed snapshot', async () => {
        const fetchImpl = jest.fn()
            .mockResolvedValueOnce({ status: 200, json: async () => snapshot() })
            .mockResolvedValueOnce({ status: 200, json: async () => ({ error: 'unavailable' }) })
            .mockResolvedValueOnce({ status: 503 });
        const { meta, collector } = setup(fetchImpl);
        await collector.collectWorkSummary();
        const before = JSON.stringify(meta);
        await collector.collectWorkSummary();
        expect(collector.state.errors.workSummary.message).toBe('INVALID_WORK_SUMMARY');
        expect(JSON.stringify(meta)).toBe(before);
        await collector.collectWorkSummary();
        expect(collector.state.errors.workSummary.message).toBe('HTTP_503');
        expect(JSON.stringify(meta)).toBe(before);
    });
    test('overlapping refreshes share one request and a later refresh can run again', async () => {
        let release, started;
        const ready = new Promise(resolve => { started = resolve; });
        const wait = new Promise(resolve => { release = resolve; });
        const fetchImpl = jest.fn(async () => { started(); await wait; return { status: 200, json: async () => snapshot() }; });
        const { collector } = setup(fetchImpl);
        const first = collector.collectWorkSummary();
        await ready;
        const second = collector.collectWorkSummary();
        expect(second).toBe(first);
        release();
        await Promise.all([first, second]);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        await collector.collectWorkSummary();
        expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
    test('summary runs every minute while history retains its half-hour schedule', async () => {
        const jobs = new Map();
        const cron = { schedule: jest.fn((expression, run) => { jobs.set(expression, run); return { stop() {} }; }) };
        const fetchImpl = jest.fn(async () => ({ status: 200, json: async () => snapshot() }));
        const { pool } = setup(fetchImpl);
        const scheduled = ops.startCollector(() => pool, { cron, fetchImpl, now: () => now, bootstrapDelayMs: 600000, log: { error() {} } });
        try {
            expect(jobs.has('* * * * *')).toBe(true);
            expect(jobs.has('7,37 * * * *')).toBe(true);
            await jobs.get('* * * * *')();
            expect(fetchImpl).toHaveBeenCalledTimes(1);
            expect(fetchImpl.mock.calls[0][0]).toMatch(/\/work-summary$/);
        } finally { scheduled.stop(); }
    });
    // 2026-11-27: `2-59/5` meant 5,10,…,55 to node-cron 3, so the status read skipped minute 0 of every hour.
    test('the status read runs twelve times an hour, and no schedule uses a range with a step', () => {
        const expressions = [];
        const cron = { schedule: jest.fn(expression => { expressions.push(expression); return { stop() {} }; }) };
        const { pool } = setup(jest.fn());
        const scheduled = ops.startCollector(() => pool, { cron, now: () => now, bootstrapDelayMs: 600000, log: { error() {} } });
        try {
            for (const e of expressions) {
                expect(require('node-cron').validate(e)).toBe(true);
                expect(e).not.toMatch(/\d-\d+\/\d/);          // the form the installed node-cron expands to something else
            }
            const minutes = expressions.map(e => e.split(' ')[0]).filter(m => /^\d+(,\d+)+$/.test(m)).map(m => m.split(',').map(Number));
            const status = minutes.find(m => m.length === 12);
            expect(status).toBeDefined();
            const gaps = status.map((m, i) => (status[(i + 1) % 12] - m + 60) % 60);
            expect(new Set(gaps)).toEqual(new Set([5]));       // no hole anywhere in the hour, the top of the hour included
            expect(status.every(m => m % 5 !== 0)).toBe(true);  // not on top of the CPU read
        } finally { scheduled.stop(); }
    });
});

// 12/24：原價查價從 12/14 起看起來像停掉，其實是改由雲端 AI 代理做，而 worker 的數字只讀得到 Mac 上那支工具的收據。
// 上架報表開始提供不分誰查的每日寫入件數（wishlist-app#579），Wishlist.AI 那張圖改讀它；「AI 工作量」照舊寫明只算 Mac。
describe('原價寫入：每天一個數字，不分誰查的', () => {
    const fs = require('fs'), path = require('path');
    const file = name => fs.readFileSync(path.join(__dirname, '../../public/AiHankApps/ops', name), 'utf8');
    const day = d => Date.parse(d + 'T00:00:00+08:00');
    // 正式站 2026-12-24 21:34 的回答（節錄）
    const prices = { kind: 'actual', asOf: '2026-12-24T13:34:13.623Z', daily: [{ date: '2026-12-22', pricesWritten: 15 }, { date: '2026-10-26', pricesWritten: 0 }, { date: '2026-12-24', pricesWritten: 52, partial: true }] };

    test('每天的件數存在那一天的開頭；真的 0 照存，讀不到時不補 0', () => {
        const { daily, summary } = ops.listingPoints({ ...listingReport, referencePrices: prices });
        expect(daily).toEqual([
            { series: 'wishlist.pricesWritten', at: day('2026-12-22'), value: 15 },
            { series: 'wishlist.pricesWritten', at: day('2026-10-26'), value: 0 },
            { series: 'wishlist.pricesWritten', at: day('2026-12-24'), value: 52 },
        ]);
        expect(summary.referencePrices).toEqual({ asOf: Date.parse(prices.asOf), latest: { at: day('2026-12-24'), count: 52 } });
        for (const bad of [undefined, null, { asOf: null, daily: null, state: 'unavailable', reason: 'PRICE_COUNT_INCOMPLETE' }, { daily: [{ date: '2026-12-24', pricesWritten: null }, { date: '12/24', pricesWritten: 5 }, null] }]) {
            const r = ops.listingPoints({ ...listingReport, referencePrices: bad });
            expect(r.daily).toEqual([]); expect(r.summary.referencePrices).toBeNull(); expect(r.hourly.length).toBe(4);
        }
    });
    test('看「時」不會變成半夜一次寫入；看「日」照常加總', async () => {
        const catalog = ops.catalogFrom({}), at = new Date(day('2026-12-24'));
        const pool = { query: async sql => ({ rows: /date_trunc/.test(sql)
            ? [{ series: 'wishlist.pricesWritten', bucket: at, total: 52, mean: 52, peak: 52, n: 1 }]
            : [{ series: 'wishlist.pricesWritten', at, value: 52, peak: null }, { series: 'wishlist.listed', at, value: 30, peak: null }] }) };
        const read = step => ops.readSeries(pool, { ids: ['wishlist.pricesWritten', 'wishlist.listed'], from: at.getTime(), to: at.getTime() + 86400000, step }, catalog);
        const hour = await read('hour');
        expect(hour['wishlist.pricesWritten'].points).toEqual([]);
        expect(hour['wishlist.listed'].points).toEqual([[at.getTime(), 30]]);
        expect((await read('day'))['wishlist.pricesWritten']).toEqual({ kind: 'count', points: [[at.getTime(), 52]] });
    });
    test('Wishlist.AI 那張圖不再出現「只算 Mac 這台」；工作量的原價名稱仍寫明範圍', () => {
        const js = file('ops-view.js'), html = file('index.html');
        const chart = js.slice(js.indexOf('const wishlistSeries = ['), js.indexOf('charts.wishlist.setSeries'));
        expect(chart).toContain("wl('wishlist.pricesWritten')");
        expect(chart).not.toMatch(/只算 Mac|retail_lookups|retail_prices/);
        const labels = [...js.matchAll(/retail_(?:lookups|prices|proposals)_\w+: '(原價[^']*)'/g)].map(m => m[1]);
        expect(labels.length).toBe(5);
        for (const label of labels) expect(label).toMatch(/（只算 Mac 這台）$/);
        expect(html).toContain('不是停掉了');
        expect(html).not.toContain('原價的數字只算 Mac 這台');
        expect(js).toContain('暫時讀不到');
    });
});

test('監控完整度：量的是監控有沒有漏，標題不可以寫成系統穩定度', () => {
    const html = require('fs').readFileSync(require('path').join(__dirname, '../../public/AiHankApps/ops/index.html'), 'utf8');
    expect(html).toMatch(/<div class="metric-header">監控完整度<\/div><div class="metric-value is-pending" id="m-health">/);
    expect(html).toContain('<b>監控完整度</b>：近 7 天裡監控完整量到所有 worker 的小時數佔比');
    expect(html).not.toContain('穩定度');
});
