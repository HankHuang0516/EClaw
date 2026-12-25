'use strict';
const express = require('express');
const { randomUUID } = require('node:crypto');
const request = require('./helpers/local-supertest');
const { createRouter } = require('../../app-portfolio-analytics');
const apps = require('../../public/AiHankApps/app-catalog.json').apps;

// The two tables as they were made in production before web versions were counted: the rule on "action" is kept, and a
// row it refuses is an error, as in PostgreSQL. Only the statements this module sends are understood.
function oldTables(rows = []) {
    const daily = new Map(rows.map(([day, app, action, count]) => [`${day}|${app}|${action}`, count])), seen = new Set(), today = '2026-12-25';
    let allowed = ['view', 'intro', 'google', 'apple'];
    return { daily, async query(sql, values = []) {
        if (/^\s*CREATE TABLE IF NOT EXISTS/.test(sql)) return { rows: [] };
        if (/^\s*DO \$\$/.test(sql)) {
            if (!/IF NOT EXISTS \(SELECT 1 FROM pg_constraint/.test(sql)) throw new Error('the rule must be changed only once');
            allowed = [...sql.match(/ADD CONSTRAINT \w+ CHECK \(action IN \(([^)]*)\)\)/)[1].matchAll(/'(\w+)'/g)].map(match => match[1]);
            return { rows: [] };
        }
        if (/INSERT INTO app_portfolio_traffic_events/.test(sql)) {
            const [event, app, action] = values, key = `${today}|${app}|${action}`;
            if (!allowed.includes(action)) throw new Error('violates check constraint "app_portfolio_traffic_daily_action_check"');
            if (seen.has(event)) return { rows: [], rowCount: 0 };
            seen.add(event); daily.set(key, (daily.get(key) || 0) + 1);
            return { rows: [{ count: daily.get(key) }], rowCount: 1 };
        }
        if (/GROUP BY app_id, action/.test(sql)) {
            const sums = new Map();
            for (const [key, count] of daily) { const [day, app, action] = key.split('|'), sum = sums.get(`${app}|${action}`) || { app_id: app, action, total: 0, today: 0 }; sum.total += count; if (day === today) sum.today += count; sums.set(`${app}|${action}`, sum); }
            return { rows: [...sums.values()].map(row => ({ ...row, total: String(row.total), today: String(row.today) })) };
        }
        if (/AS "startedAt"/.test(sql)) return { rows: [{ day: today, startedAt: '2026-09-07' }] };
        throw new Error(`not modelled: ${sql}`);
    } };
}
async function setup(rows) {
    const pool = oldTables(rows), app = express(); app.use('/traffic', createRouter(() => pool));
    const agent = await request(app);
    const press = (appId, action, eventId = randomUUID()) => agent.post('/traffic/events').set('Origin', 'https://eclawbot.com').set('Content-Type', 'text/plain').send(JSON.stringify({ eventId, appId, action }));
    return { pool, press, read: async () => (await agent.get('/traffic').expect(200)).body };
}

test('opening the web version counts once per press, in its own row and in the total', async () => {
    const { press, read } = await setup();
    await press('bpmf', 'web').expect(200, { success: true, accepted: true });
    expect((await read()).apps.bpmf).toEqual({ today: 1, total: 1, intro: { today: 0, total: 0 }, web: { today: 1, total: 1 }, google: { today: 0, total: 0 }, apple: { today: 0, total: 0 } });
    // The same press sent again by a slow network is one press; pressing again is another, as for the other links.
    const again = randomUUID();
    await press('bpmf', 'web', again).expect(200, { success: true, accepted: true });
    await press('bpmf', 'web', again).expect(200, { success: true, accepted: false });
    expect((await read()).apps.bpmf.web).toEqual({ today: 2, total: 2 });
});

test('every APP with a web version can be counted, and what was counted before stays', async () => {
    const { pool, press, read } = await setup([['2026-12-01', 'coop-leaderboard', 'intro', 7], ['2026-12-01', 'timehut', 'google', 3], ['2026-12-01', '__site__', 'view', 90]]);
    const before = await read();
    expect([before.site.total, before.apps['coop-leaderboard'].total, before.apps.timehut.total]).toEqual([90, 7, 3]);
    const web = apps.filter(app => app.publicWeb === true).map(app => app.communityId);
    expect(web).toEqual(expect.arrayContaining(['bpmf', 'chinesewords', 'ten-lab', 'scam-records', 'coop-leaderboard']));
    for (const id of web) await press(id, 'web').expect(200);
    const after = await read();
    for (const id of web) expect(after.apps[id].total).toBe(before.apps[id].total + 1);
    expect(after.apps['coop-leaderboard'].intro).toEqual({ today: 0, total: 7 });
    expect(after.site).toEqual(before.site);
    expect(pool.daily.get('2026-12-01|coop-leaderboard|intro')).toBe(7);
});

test('an unknown action, an unknown APP and the site itself have no web version', async () => {
    const { press } = await setup();
    await press('bpmf', 'official').expect(400); await press('nobody', 'web').expect(400); await press('__site__', 'web').expect(400);
});
