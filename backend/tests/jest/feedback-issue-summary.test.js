'use strict';
/**
 * 意見回饋開 issue 只帶編號和分類: what each path posts to the GitHub issue tracker.
 */

const DEVICE = '3f2b8c1e-5a4d-4c7b-9e21-0a1b2c3d4e5f';
const SECRET = '0123456789abcdef0123456789abcdef';
const PRIVATE = [
    DEVICE, DEVICE.slice(0, 8), SECRET, 'someone@example.com', '0912-345-678', 'line_friend_01',
    '我的原文句子', 'server log line', 'client error line', 'entity says hello', 'photo-of-me.jpg', 'diagnosis text',
    '/api/secret-endpoint', '王小明'
];

function row(over = {}) {
    return {
        id: 42, device_id: DEVICE, device_secret: SECRET,
        message: '我的原文句子 王小明 someone@example.com 0912-345-678 LINE: line_friend_01',
        category: 'bug', severity: 'high', status: 'open', app_version: '1.0.96', source: 'web',
        tags: ['endpoint:GET /api/secret-endpoint', 'someone@example.com', 'ux_issue'],
        ai_diagnosis: 'diagnosis text', created_at: String(Date.UTC(2026, 0, 2)),
        photos: [{ file_name: 'photo-of-me.jpg' }],
        log_snapshot: {
            windowMs: 300000,
            telemetry: [
                { type: 'api_req', ts: 1, action: 'GET /api/secret-endpoint', output: { status: 500 } },
                { type: 'error', ts: 1, action: 'client error line', meta: { email: 'someone@example.com' } }
            ],
            serverLogs: [{ level: 'info', category: 'auth', message: 'server log line ' + DEVICE, createdAt: 1 }]
        },
        device_state: { boundCount: 1, entityCount: 1, entities: [{ entityId: 0, character: 'LOBSTER', isBound: true, state: 'IDLE', webhookMode: 'push', message: 'entity says hello' }] },
        ...over
    };
}

let posted;
const env = { token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPO };
const realFetch = global.fetch;
beforeEach(() => {
    posted = [];
    process.env.GITHUB_TOKEN = 'test-token';
    process.env.GITHUB_REPO = 'owner/repo';
    global.fetch = jest.fn(async (url, init = {}) => {
        posted.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : null });
        return { ok: true, status: 201, json: async () => ({ html_url: 'https://github.com/owner/repo/issues/7', number: 7, title: 't' }), text: async () => '' };
    });
});
afterAll(() => {
    global.fetch = realFetch;
    for (const [key, value] of [['GITHUB_TOKEN', env.token], ['GITHUB_REPO', env.repo]]) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
});
const expectClean = body => {
    const text = JSON.stringify(body);
    for (const word of PRIVATE) expect(text).not.toContain(word);
};

describe('createGithubIssue', () => {
    const feedback = require('../../device-feedback');

    it('posts the number, category, severity, platform and version, and nothing from the report', async () => {
        const issue = await feedback.createGithubIssue(row(), [{ file_name: 'photo-of-me.jpg' }]);
        expect(issue).toEqual({ url: 'https://github.com/owner/repo/issues/7', number: 7 });
        expect(posted).toHaveLength(1);
        const { title, body, labels } = posted[0].body;
        expectClean(posted[0].body);
        expect(title).toBe('[Bug #42] 意見回饋');
        expect(body).toBe('**回饋編號:** 42\n**分類:** Bug\n**嚴重度:** high\n**平台:** web\n**App 版本:** 1.0.96\n\n內容請到後台看。');
        expect(labels).toEqual(['bug', 'ai-feedback', 'severity:high', 'platform:web']);
    });

    it.each(['category', 'severity', 'source', 'app_version'])('does not repeat free text sent as %s', async field => {
        for (const value of PRIVATE.concat('__proto__', '0912.345.678', '203.0.113.77')) {
            posted = [];
            await feedback.createGithubIssue(row({ [field]: value }));
            expectClean(posted[0].body);
            expect(JSON.stringify(posted[0].body)).not.toMatch(/__proto__|0912\.345\.678|203\.0\.113\.77/);
        }
    });

    it.each([['feature', 'Feature', 'enhancement'], ['question', 'Question', 'question'], ['rental_demand', 'Rental Demand', 'rental-demand']])(
        'keeps the %s category', async (category, name, label) => {
            await feedback.createGithubIssue(row({ category, source: 'android', app_version: '' }));
            expect(posted[0].body.title).toBe(`[${name} #42] 意見回饋`);
            expect(posted[0].body.labels).toEqual([label, 'ai-feedback', 'platform:android']);
            expect(posted[0].body.body).toContain('**App 版本:** unknown');
        });

    it('names an automatic health check as one, without its text', async () => {
        await feedback.createGithubIssue(row({ app_version: 'passive-health', source: 'unknown', message: '[passive-health] Entity #18 我的原文句子' }));
        expect(posted[0].body.title).toBe('[Health Check #42] 意見回饋');
        expectClean(posted[0].body);
    });

    it('leaves the owner-only diagnostic prompt as it was', () => {
        expect(feedback.generateAiPrompt(row())).toContain('我的原文句子');
    });
});

describe('AI assistant actions', () => {
    function client(actions) {
        jest.resetModules();
        jest.doMock('../../anthropic-client', () => ({ chatWithClaude: jest.fn().mockResolvedValue({ response: 'ok', actions }) }), { virtual: false });
        process.env.ANTHROPIC_API_KEY = 'test';
        const express = require('express');
        const real = require('../../device-feedback');
        const saved = [];
        const feedbackModule = {
            captureLogSnapshot: async () => row().log_snapshot,
            captureDeviceState: () => ({ ...row().device_state, appVersion: '1.0.96' }),
            saveFeedback: jest.fn(async (_pool, input) => { saved.push(input); return { id: 42, severity: 'high', tags: [] }; }),
            getFeedbackById: async () => row({ message: saved[0].message, category: saved[0].category, source: saved[0].source, device_id: saved[0].deviceId }),
            updateFeedback: jest.fn(async () => true),
            createGithubIssue: real.createGithubIssue
        };
        const pool = { query: jest.fn(async sql => ({ rows: /is_admin FROM user_accounts/.test(sql) ? [{ is_admin: true }] : [], rowCount: 0 })) };
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => { req.user = { userId: req.get('x-admin') ? '00000000-0000-4000-8000-000000000001' : 'u1', email: 'someone@example.com', deviceId: req.get('x-no-device') ? null : DEVICE }; next(); });
        const made = require('../../ai-support')({ [DEVICE]: { deviceSecret: SECRET, entities: {}, appVersion: '1.0.96' } }, pool,
            { serverLog: () => {}, getWebhookFixInstructions: () => '', feedbackModule });
        app.use('/', made.router || made);
        return { app, saved, feedbackModule };
    }
    const github = () => posted.filter(p => p.url.startsWith('https://api.github.com/'));
    const report = { type: 'create_issue', title: '我的原文句子', body: '王小明 someone@example.com 0912-345-678', labels: ['bug', '王小明'] };

    it.each([[false], [true]])('keeps the report in the feedback record and posts only its number (no device: %s)', async noDevice => {
        const { app, saved, feedbackModule } = client([report]);
        let call = require('supertest')(app).post('/chat').send({ message: 'please report it' });
        if (noDevice) call = call.set('x-no-device', '1');
        const res = await call;
        expect(res.status).toBe(200);
        expect(github()).toHaveLength(1);
        expectClean(github()[0].body);
        expect(github()[0].body.title).toBe('[Bug #42] 意見回饋');
        expect(saved[0].message).toBe(report.title + '\n\n' + report.body);
        expect(saved[0].deviceId).toBe(noDevice ? 'unknown' : DEVICE);
        expect(JSON.stringify(saved)).not.toContain(SECRET);
        expect(feedbackModule.updateFeedback).toHaveBeenCalledWith(expect.anything(), 42, { github_issue_url: 'https://github.com/owner/repo/issues/7' });
        expect(res.body.response).toContain('GitHub issue [#7](https://github.com/owner/repo/issues/7) created');
        expect(res.body.response).toContain('Feedback #42 recorded');
        expect(res.body.feedbackId).toBe(42);
    });

    it('closes an issue with a fixed sentence', async () => {
        const { app } = client([{ type: 'close_issue', issue_number: 9, comment: '王小明 someone@example.com' }]);
        const res = await require('supertest')(app).post('/chat').set('x-admin', '1').send({ message: 'done with it' });
        expect(res.status).toBe(200);
        const comments = github().filter(p => p.url.endsWith('/issues/9/comments'));
        expect(comments).toHaveLength(1);
        expect(comments[0].body).toEqual({ body: 'Closed by E-Claw AI assistant per user request.' });
    });
});

describe('POST /api/bot/github-issue', () => {
    it('masks contact details and ids and names no device', async () => {
        jest.resetModules();
        const express = require('express');
        const app = express();
        app.use(express.json());
        const botTools = require('../../bot-tools');
        botTools.setCallerCheck(({ deviceId, botSecret }) => (deviceId === DEVICE && botSecret === SECRET ? 0 : null));
        app.use('/', botTools.router);
        const res = await require('supertest')(app).post('/github-issue').send({
            deviceId: DEVICE, botSecret: SECRET, title: 'Stale skill someone@example.com',
            body: `Broken link in the skill template\nmail someone@example.com tel 0912-345-678 LINE: line_friend_01 device ${DEVICE} key ${SECRET}`
        });
        expect(res.status).toBe(200);
        const text = JSON.stringify(posted[0].body);
        for (const word of [DEVICE, DEVICE.slice(0, 8), SECRET, 'someone@example.com', '0912-345-678', 'line_friend_01']) expect(text).not.toContain(word);
        expect(posted[0].body.body).toContain('Broken link in the skill template');
        expect(posted[0].body.title).toContain('Stale skill');
    });
});

describe('places that open an issue', () => {
    it('are these three, so a new one gets the same check', () => {
        const fs = require('fs'), path = require('path');
        const root = path.join(__dirname, '../..');
        const found = [];
        const walk = dir => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                if (['node_modules', 'tests', 'public'].includes(entry.name)) continue;
                const file = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(file);
                else if (/\.(?:js|cjs|mjs)$/.test(entry.name)) {
                    const hits = fs.readFileSync(file, 'utf8').match(/api\.github\.com\/repos\/[^`'"\s]*\/issues[`'"]/g) || [];
                    if (hits.length) found.push(path.relative(root, file) + ':' + hits.length);
                }
            }
        };
        walk(root);
        // ai-support.js: the administrator's own "Create Issue" button, whose text he confirms before it is posted.
        expect(found.sort()).toEqual(['ai-support.js:1', 'bot-tools.js:1', 'device-feedback.js:1']);
    });
});
