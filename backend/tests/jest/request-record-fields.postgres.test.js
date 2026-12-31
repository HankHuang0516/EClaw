'use strict';
// The request record keeps which fields were sent, not their wording. Runs on a real PostgreSQL:
// DREAM_BUDDY_TEST_DATABASE_URL, a local throwaway database (backend CI has one).
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const { Pool } = require('pg');
const telemetry = require('../../device-telemetry');
const url = process.env.DREAM_BUDDY_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

const WORDS = 'sample wording 範例文字';
// Routes that take typed text: chats, feedback, help desk, private messages, posts on somebody's behalf.
const ROUTES = [
    ['/api/app-bot/chat', { appId: 'dream-buddy', personaId: 'p1', message: WORDS }],
    ['/api/client/speak', { entityId: 0, text: WORDS }],
    ['/api/client/cross-speak', { targetCode: 'abc123', text: WORDS }],
    ['/api/entity/speak-to', { fromEntityId: 0, toEntityId: 1, text: WORDS, expects_reply: true }],
    ['/api/transform', { entityId: 0, state: 'IDLE', message: WORDS, parts: { hat: WORDS } }],
    ['/api/feedback', { category: 'bug', message: WORDS }],
    ['/api/ai-support/chat', { message: WORDS }],
    ['/api/mission/note/add', { title: WORDS, content: WORDS }],
    ['/api/community/post', { body: { blocks: [{ type: 'p', words: WORDS }] }, tags: [WORDS] }],
    ['/api/a-route-of-tomorrow', { anything: WORDS, type: WORDS, one: 'word' }],
];

suite('request record on PostgreSQL', () => {
    let pool;
    let app;
    const id = 'record-test';
    const rows = async () => (await pool.query('SELECT * FROM device_telemetry WHERE device_id=$1 ORDER BY id', [id])).rows;
    const settled = async count => {
        for (let i = 0; i < 100 && (await rows()).length < count; i++) await new Promise(done => setTimeout(done, 20));
        return rows();
    };
    beforeAll(async () => {
        const { hostname, pathname } = new URL(url);
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostname) || !pathname.startsWith('/dream_buddy_')) {
            throw new Error('Only a local throwaway test database is permitted');
        }
        pool = new Pool({ connectionString: url });
        await telemetry.initTelemetryTable(pool);
        app = express();
        app.use(express.json(), telemetry.createMiddleware(pool, () => true));
        app.get(/.*/, (req, res) => res.json({ success: true, items: [WORDS] }));
        app.post('/api/fails', (req, res) => res.status(400).json({ success: false, error: 'invalid_device', message: 'Device not found' }));
        app.post('/api/quotes', (req, res) => res.status(404).json({ success: false, error: `Note not found: "${req.body.title}"` }));
        app.post(/.*/, (req, res) => res.json({ success: true, message: req.body.reply || { text: WORDS } }));
    });
    beforeEach(() => telemetry.clearEntries(pool, id));
    afterAll(async () => { if (pool) { await telemetry.clearEntries(pool, id); await pool.end(); } });

    test('a string is recorded by its length on every route; ids, types and states keep their value', async () => {
        for (const [route, body] of ROUTES) await request(app).post(route).send({ deviceId: id, deviceSecret: 's', reply: WORDS, ...body });
        await request(app).get('/api/search').query({ deviceId: id, q: WORDS, limit: 5 });
        const found = await settled(ROUTES.length + 1);
        expect(found).toHaveLength(ROUTES.length + 1);
        expect(JSON.stringify(found)).not.toMatch(/sample|wording|範例/);
        const at = route => found.find(row => row.action === 'POST ' + route).input;
        expect(at('/api/app-bot/chat')).toMatchObject({ appId: 'dream-buddy', personaId: 'p1', deviceId: id, message: `[text ${WORDS.length}]` });
        expect(at('/api/client/speak')).toMatchObject({ entityId: 0, text: `[text ${WORDS.length}]` });
        expect(at('/api/transform')).toMatchObject({ state: 'IDLE' });
        expect(at('/api/a-route-of-tomorrow')).toMatchObject({ one: '[text 4]', type: `[text ${WORDS.length}]` });
        expect(at('/api/ai-support/chat')).toBeNull();
        expect(found.every(row => row.output.status === 200 && row.output.success === true)).toBe(true);
    });

    test('entries sent by an installed app follow the same rule', async () => {
        const result = await telemetry.appendEntries(pool, id, [
            { type: 'api_call', action: 'POST /api/client/speak', input: { entityId: '0', text: WORDS }, output: { status: 200, success: true, message: WORDS } },
            { type: 'user_input', action: 'speak', input: { text: WORDS }, meta: { text: WORDS } },
            { type: 'bot_response', action: 'transform', output: { text: WORDS } },
        ]);
        expect(result).toMatchObject({ accepted: 3, dropped: 0 });
        expect(JSON.stringify(await rows())).not.toMatch(/sample|wording|範例/);
    });

    test('what the debug page and the feedback report read is still there', async () => {
        await request(app).post('/api/fails').send({ deviceId: id, message: WORDS });
        await telemetry.appendEntries(pool, id, [
            { type: 'error', action: 'window.onerror', page: 'GAME-001', meta: { message: 'x is not a function' } },
            { type: 'api_call', action: 'POST /api/minigame/score', input: { gameId: 'GAME-001', score: 7 } },
        ]);
        const [failed, error, game] = await telemetry.getEntries(pool, id).then(list => ['POST /api/fails', 'window.onerror', 'POST /api/minigame/score'].map(a => list.find(e => e.action === a)));
        expect(failed.output).toMatchObject({ status: 400, error: 'invalid_device', message: 'Device not found' });
        await request(app).post('/api/quotes').send({ deviceId: id, title: 'a "quoted" title' });
        expect((await settled(4))[3].output).toEqual({ success: false, status: 404, error: 'Note not found: "…"' });
        expect(error).toMatchObject({ page: 'GAME-001', meta: { message: 'x is not a function' } });
        expect(game.input).toEqual({ gameId: 'GAME-001', score: 7 });
    });
});

test('no line of the server log or the console gives the text of a message, a note or a task', () => {
    const TEXT = /\b(?:text|message|content|title|\w+(?:Text|Msg|Message|Title))\b/;
    const found = [];
    for (const file of ['index.js', 'channel-api.js', 'mission.js', 'a2a-compat.js']) {
        for (const line of fs.readFileSync(path.join(__dirname, '../..', file), 'utf8').split('\n')) {
            if (!/(?:serverLog|console\.\w+)\((?:.*?)`/.test(line)) continue;
            for (const [, part] of line.matchAll(/\$\{((?:[^{}`]|`[^`]*`)*)\}/g)) {
                const plain = part.replace(/`len=[^`]*`/g, '');
                if (TEXT.test(plain) && !/\.length|^!!|^levelMsg$|err|Err|\be\d?\.message|response|restartData|retryText|resp\w*\.|text\.substring\(0, 500\)/.test(plain)) found.push(`${file}: ${part}`);
            }
        }
    }
    expect(found).toEqual([]);
});
