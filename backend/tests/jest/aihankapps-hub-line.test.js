'use strict';
// 2026-12-31: the line out of the machine broke towards one network for thirteen minutes; two healthy back-ends behind that
// network were reported as not answering, severe, each on its own. A broken line is one warning; a back-end that is down
// while the line works stays severe, at the same moment as before.
const store = require('../../aihankapps-hub-store');
const hub = require('../../aihankapps-hub');
const { check } = require('../../scripts/aihankapps-hub-alerts');

const T = Date.UTC(2026, 11, 30, 21, 48), MIN = 60000, BUCKET = 5 * MIN;
const services = store.SERVICES.filter(s => ['eclaw', 'wishlist', 'timehut-public', 'monitor'].includes(s.id));
const healthy = { status: 'ok', workers: [] }, reply = status => ({ status, body: null, json: async () => healthy });
const CDN = /timehut\.eclawbot|minimax-monitor|cloudflare|one\.one/;
// state: line = the network towards the CDN is reachable; down = url part → status, or 0 for no answer
function world(state) {
    const db = [];
    const pool = { query: async (sql, values = []) => {
        if (/^\s*INSERT INTO aihankapps_hub_probes/.test(sql)) values[0].forEach((id, i) => { if (values[1][i] === 'q') { const r = db.find(x => x.id === id && +x.at === +values[2][i]) || (db.push({ id, at: values[2][i], checks: 0, failures: 0, ms_total: 0 }), db[db.length - 1]); r.checks++; r.failures += values[4][i]; } });
        if (/^SELECT/.test(sql)) return { rows: db.filter(r => r.id === values[0] && (!values[1] || r.at >= values[1])).sort((a, b) => b.at - a.at) };
        return { rows: [] };
    } };
    const asked = [];
    const fetchImpl = async url => {
        asked.push(url);
        const hit = Object.keys(state.down || {}).find(k => url.includes(k));
        if (hit && !(CDN.test(url) && !state.line)) { if (!state.down[hit]) throw new Error('timeout'); return reply(state.down[hit]); }
        if (CDN.test(url) && !state.line) throw new Error('timeout');
        return reply(url.includes('generate_204') ? 204 : 200);
    };
    state.t = T;
    const probes = store.createProbes({ getPool: () => pool, fetchImpl, now: () => state.t, services });
    const alerts = hub.createAlerts({ now: () => state.t, fetchOps: async () => ({ ok: false, status: 404, json: async () => ({}) }), latestServices: () => ({ success: true, checkedAt: state.t, services: probes.latest() }),
        loadHub: async () => ({ success: true, daily: { start: '2026-10-03' }, generatedAt: state.t, today: '2026-12-31', services: services.map(s => ({ id: s.id, name: s.name, apps: s.apps })) }) });
    const mine = async () => (await alerts.load({ fresh: true })).alerts.filter(a => /^(svc-down|host-line)/.test(a.type)).map(a => [a.type, a.severity]);
    const round = async (after = MIN) => { state.t += after; await probes.run(); return mine(); };
    return { state, probes, pool, db, asked, round, alerts,
        script: s => { let t = state.t; return check(services.find(x => x.id === s), { pool, probe: store.probeOne, fetchImpl, now: () => t, wait: async ms => { t += ms; } }); } };
}

test('the line is broken: one warning that names the back-ends, no severe alert for any of them', async () => {
    const w = world({ line: false });
    await w.round(0); await w.round();
    expect(await w.round()).toEqual([['host-line', 'warn']]);
    const [a] = (await w.alerts.load({ fresh: true })).alerts.filter(x => x.type === 'host-line');
    expect(a).toMatchObject({ since: T, basis: { services: 'timehut-public,monitor' } });
    expect(a.detail).toMatch(/時光相簿新網址、AI worker 監控：從主機連不到/);
    expect(w.db.find(r => r.id === store.LINE_ID)).toMatchObject({ failures: expect.any(Number) });      // on record beside the checks
    expect((await w.script('timehut-public')).line).toBe(true);                                          // what the operator's schedules read
    w.state.line = true;
    expect(await w.round()).toEqual([]);
});

test('the line works and one back-end gives no answer: severe at the same moment as before', async () => {
    const w = world({ line: true, down: { 'timehut.eclawbot': 0 } });
    expect(await w.round(0)).toEqual([]);
    expect(await w.round()).toEqual([]);
    expect(await w.round(30000)).toEqual([['svc-down-timehut-public', 'crit']]);
    expect('line' in await w.script('timehut-public')).toBe(false);
});

test('a back-end that answers with an error was reached: severe whatever the line does, and the line is not even asked', async () => {
    const w = world({ line: true, down: { 'minimax-monitor': 502 } });
    await w.round(0); await w.round();
    expect(await w.round()).toEqual([['svc-down-monitor', 'crit']]);
    expect(w.asked.some(u => /cloudflare|google/.test(u))).toBe(false);
});

test('a back-end on this same machine needs no line: its silence is severe even while the line is broken', async () => {
    const w = world({ line: false, down: { 'wishlist.eclawbot': 0 } });
    await w.round(0); await w.round();
    expect(await w.round()).toEqual([['svc-down-wishlist', 'crit'], ['host-line', 'warn']]);
});

test('still down once the line is back: severe within two checks', async () => {
    const w = world({ line: false, down: { 'timehut.eclawbot': 0 } });
    await w.round(0); await w.round(); await w.round();
    w.state.line = true;
    await w.round();
    expect(await w.round()).toEqual([['svc-down-timehut-public', 'crit']]);
});

test('already down before the line broke: it stays severe, for the page and for the operator script', async () => {
    const w = world({ line: true, down: { 'timehut.eclawbot': 0 } });
    for (let i = 0; i < 8; i++) await w.round();
    w.state.line = false;
    for (let i = 0; i < 6; i++) await w.round();
    expect(await w.round()).toEqual([['svc-down-timehut-public', 'crit'], ['host-line', 'warn']]);
    expect(w.state.t - T).toBeGreaterThan(BUCKET);
    expect('line' in await w.script('timehut-public')).toBe(false);
});

test('one of two sites on a network failing is that site\'s trouble, not the line', async () => {
    const broken = gone => store.lineBroken({ fetchImpl: async url => { if (gone.some(g => url.includes(g))) throw new Error('timeout'); return reply(200); } });
    expect(await broken(['www.cloudflare'])).toBe(false);
    expect(await broken(['www.cloudflare', 'one.one'])).toBe(true);
    expect(await broken(['google', 'gstatic'])).toBe(true);
});
