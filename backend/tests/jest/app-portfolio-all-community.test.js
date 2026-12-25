const express = require('express');
const request = require('supertest');
const community = require('../../app-portfolio-community');

// Rows as the database returns them: newest first, at most 51 an APP, each with its APP's total.
const rows = (appId, count, total = count) => Array.from({ length: Math.min(count, 51) }, (_, index) => ({
    appId, id: String(count - index), nickname: `reader-${index}`, content: `${appId} ${index}`, createdAt: '2026-12-25T00:00:00.000Z', total,
}));

function fixturePool(answer) {
    const reads = [];
    const pool = {
        reads,
        query: jest.fn(async (sql, params) => {
            if (/CREATE (?:TABLE|INDEX)/.test(sql)) return { rows: [], rowCount: 0 };
            if (/INSERT INTO app_portfolio_comments/.test(sql)) return { rows: [{ id: '9', nickname: 'a', content: 'b', createdAt: '2026-12-25T00:00:00.000Z' }], rowCount: 1 };
            if (/INTERVAL '30 seconds'/.test(sql)) return { rows: [], rowCount: 0 };
            if (/PARTITION BY app_id/.test(sql)) { reads.push(params); return answer(); }
            throw new Error(`Unexpected SQL: ${sql}`);
        }),
    };
    return pool;
}

function testApp(pool, options) {
    const app = express();
    app.use('/api/app-portfolio', community.createRouter(() => pool, options));
    return app;
}
const read = app => request(app).get('/api/app-portfolio/community');

describe('every APP\'s comments in one read', () => {
    test('answers for every portfolio APP, with no comments counted as zero and a cursor only when there is more', async () => {
        const pool = fixturePool(async () => ({ rows: [...rows('eclawbot', 2), ...rows('stray-map', 60)] }));
        const response = await read(testApp(pool));
        expect(response.status).toBe(200);
        expect(Object.keys(response.body.apps).sort()).toEqual([...community.APP_IDS].sort());
        expect(pool.reads).toEqual([[[...community.APP_IDS]]]);
        const { eclawbot, 'stray-map': strayMap, weesh } = response.body.apps;
        expect(eclawbot).toEqual({ commentCount: 2, nextCursor: null, comments: rows('eclawbot', 2).map(({ appId, total, ...comment }) => comment) });
        expect(strayMap.commentCount).toBe(60);
        expect(strayMap.comments).toHaveLength(50);
        expect(strayMap.nextCursor).toBe(strayMap.comments[49].id);
        expect(weesh).toEqual({ commentCount: 0, comments: [], nextCursor: null });
    });

    test('shares one database read between visitors, and reads again after a new comment', async () => {
        const pool = fixturePool(async () => ({ rows: [] }));
        const app = testApp(pool);
        await Promise.all([read(app), read(app), read(app)]);
        await read(app);
        expect(pool.reads).toHaveLength(1);
        const posted = await request(app).post('/api/app-portfolio/apps/stray-map/comments').send({ visitorId: 'visitor-1234567890', nickname: 'a', content: 'b' });
        expect(posted.status).toBe(201);
        await read(app);
        expect(pool.reads).toHaveLength(2);
    });

    test('a failed read answers unavailable and is not kept', async () => {
        const logger = jest.spyOn(console, 'error').mockImplementation(() => {});
        let up = false;
        const app = testApp(fixturePool(async () => { if (!up) throw new Error('isolated unavailable fixture'); return { rows: [] }; }));
        try {
            const down = await read(app);
            expect(down.status).toBe(503);
            expect(down.body).not.toHaveProperty('apps');
            up = true;
            expect((await read(app)).status).toBe(200);
        } finally { logger.mockRestore(); }
    });

    test('limits how often one address may ask', async () => {
        const app = testApp(fixturePool(async () => ({ rows: [] })), { allCommunityPerMinute: 2 });
        expect([(await read(app)).status, (await read(app)).status, (await read(app)).status]).toEqual([200, 200, 429]);
    });
});

test('the counts for every card come in one answer: likes, the visitor\'s own like, and comments', async () => {
    const pool = { query: jest.fn(async (sql, params) => {
        if (/CREATE (?:TABLE|INDEX)/.test(sql)) return { rows: [], rowCount: 0 };
        if (/FROM app_portfolio_likes GROUP BY app_id/.test(sql)) return { rows: [{ app_id: 'stray-map', count: 7, liked: params[0] !== null }, { app_id: 'retired-app', count: 1, liked: false }] };
        if (/FROM app_portfolio_comments GROUP BY app_id/.test(sql)) return { rows: [{ app_id: 'stray-map', count: 51 }] };
        throw new Error(`Unexpected SQL: ${sql}`);
    }) };
    const counts = query => request(testApp(pool)).get('/api/app-portfolio/community/counts' + query);
    const mine = await counts('?visitorId=visitor-1234567890');
    expect(mine.headers['cache-control']).toBe('no-store');
    expect(Object.keys(mine.body.apps).sort()).toEqual([...community.APP_IDS].sort());
    expect(mine.body.apps['stray-map']).toEqual({ likeCount: 7, liked: true, commentCount: 51 });
    expect(mine.body.apps.weesh).toEqual({ likeCount: 0, liked: false, commentCount: 0 });
    expect((await counts('')).body.apps['stray-map'].liked).toBe(false);
});
