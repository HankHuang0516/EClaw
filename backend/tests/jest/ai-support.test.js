/**
 * AI Support Chat — endpoint validation (Jest + Supertest)
 *
 * Tests submit/poll endpoint existence, auth rejection, and body parsing.
 * Issue: #248 (AiChatBottomSheet ViewModel refactor)
 */

// ── Same mocks as other Jest tests ──
jest.mock('pg', () => ({
    Pool: jest.fn().mockImplementation(() => ({
        query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
        connect: jest.fn().mockResolvedValue({
            query: jest.fn().mockResolvedValue({ rows: [] }),
            release: jest.fn(),
        }),
        end: jest.fn().mockResolvedValue(undefined),
    })),
}));

jest.mock('../../db', () => ({
    initDatabase: jest.fn().mockResolvedValue(true),
    saveDeviceData: jest.fn().mockResolvedValue(true),
    saveAllDevices: jest.fn().mockResolvedValue(true),
    loadAllDevices: jest.fn().mockResolvedValue({}),
    deleteDevice: jest.fn().mockResolvedValue(true),
    getStats: jest.fn().mockResolvedValue({}),
    closeDatabase: jest.fn().mockResolvedValue(undefined),
    saveOfficialBot: jest.fn().mockResolvedValue(true),
    loadOfficialBots: jest.fn().mockResolvedValue({}),
    deleteOfficialBot: jest.fn().mockResolvedValue(true),
    saveOfficialBinding: jest.fn().mockResolvedValue(true),
    removeOfficialBinding: jest.fn().mockResolvedValue(true),
    getOfficialBinding: jest.fn().mockResolvedValue(null),
    getDeviceOfficialBindings: jest.fn().mockResolvedValue([]),
    updateSubscriptionVerified: jest.fn().mockResolvedValue(true),
    loadAllOfficialBindings: jest.fn().mockResolvedValue([]),
    getExpiredPersonalBindings: jest.fn().mockResolvedValue([]),
    getPaidBorrowSlots: jest.fn().mockResolvedValue(0),
    incrementPaidBorrowSlots: jest.fn().mockResolvedValue(true),
    saveFeedback: jest.fn().mockResolvedValue({ id: 1 }),
}));

jest.mock('../../flickr', () => ({
    initFlickr: jest.fn(),
    uploadPhoto: jest.fn().mockResolvedValue(null),
    isAvailable: jest.fn().mockReturnValue(false),
}));

jest.mock('../../scheduler', () => ({
    init: jest.fn(),
    createSchedule: jest.fn().mockResolvedValue({ id: 1 }),
    updateSchedule: jest.fn().mockResolvedValue(true),
    deleteSchedule: jest.fn().mockResolvedValue(true),
    getSchedules: jest.fn().mockResolvedValue([]),
    getSchedule: jest.fn().mockResolvedValue(null),
    getSchedulesForBot: jest.fn().mockResolvedValue([]),
}));

jest.mock('../../device-telemetry', () => ({
    initTelemetryTable: jest.fn().mockResolvedValue(undefined),
    appendEntries: jest.fn().mockResolvedValue(undefined),
    captureApiCall: jest.fn().mockResolvedValue(undefined),
    getEntries: jest.fn().mockResolvedValue([]),
    getSummary: jest.fn().mockResolvedValue({}),
    clearEntries: jest.fn().mockResolvedValue(undefined),
    createMiddleware: jest.fn().mockReturnValue((_req, _res, next) => next()),
    sanitize: jest.fn().mockImplementation((v) => v),
    MAX_BUFFER_BYTES: 1024 * 1024,
    MAX_ENTRIES: 500,
}));

jest.mock('../../device-feedback', () => ({
    initFeedbackTable: jest.fn().mockResolvedValue(undefined),
    initFeedbackPhotosTable: jest.fn().mockResolvedValue(undefined),
    captureLogSnapshot: jest.fn().mockResolvedValue([]),
    captureDeviceState: jest.fn().mockResolvedValue({}),
    autoTriage: jest.fn().mockResolvedValue('low'),
    generateAiPrompt: jest.fn().mockReturnValue(''),
    saveFeedback: jest.fn().mockResolvedValue({ id: 1 }),
    getFeedbackList: jest.fn().mockResolvedValue([]),
    getFeedbackById: jest.fn().mockResolvedValue(null),
    updateFeedback: jest.fn().mockResolvedValue(true),
    createGithubIssue: jest.fn().mockResolvedValue(null),
    getPendingDebugFeedback: jest.fn().mockResolvedValue([]),
    saveDebugResult: jest.fn().mockResolvedValue(true),
    setMark: jest.fn().mockResolvedValue(undefined),
    getMark: jest.fn().mockResolvedValue(null),
    clearMark: jest.fn().mockResolvedValue(undefined),
    LOG_WINDOW_MS: 60000,
    MAX_PHOTOS_PER_FEEDBACK: 10,
    MAX_PHOTO_SIZE: 5 * 1024 * 1024,
    saveFeedbackPhoto: jest.fn().mockResolvedValue({ id: 1 }),
    getFeedbackPhotos: jest.fn().mockResolvedValue([]),
    getFeedbackPhoto: jest.fn().mockResolvedValue(null),
    deleteFeedbackPhotos: jest.fn().mockResolvedValue(undefined),
    cleanupResolvedFeedbackPhotos: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../gatekeeper', () => ({
    detectMaliciousMessage: jest.fn().mockReturnValue({ isMalicious: false }),
    detectAndMaskLeaks: jest.fn().mockImplementation((text) => text),
    initGatekeeperTable: jest.fn().mockResolvedValue(undefined),
    loadBlockedDevices: jest.fn().mockResolvedValue(undefined),
    recordViolation: jest.fn().mockResolvedValue(undefined),
    isDeviceBlocked: jest.fn().mockReturnValue(false),
    getStrikeInfo: jest.fn().mockResolvedValue({ strikes: 0, blocked: false }),
    getFreeBotTOS: jest.fn().mockResolvedValue(null),
    hasAgreedToTOS: jest.fn().mockResolvedValue(false),
    recordTOSAgreement: jest.fn().mockResolvedValue(undefined),
    setServerLog: jest.fn(),
    MAX_STRIKES: 3,
    FREE_BOT_TOS_VERSION: '1.0',
}));

jest.mock('../../mission', () => {
    const express = jest.requireActual('express');
    return jest.fn().mockReturnValue({
        router: express.Router(),
        initMissionDatabase: jest.fn().mockResolvedValue(undefined),
        setNotifyCallback: jest.fn(),
        setPushToBot: jest.fn(),
        setPushToChannelCallback: jest.fn(),
    });
});

jest.mock('../../auth', () => {
    const express = jest.requireActual('express');
    const noop = (_req, _res, next) => next();
    return jest.fn().mockReturnValue({
        router: express.Router(),
        authMiddleware: noop,
        softAuthMiddleware: noop,
        adminMiddleware: noop,
        initAuthDatabase: jest.fn().mockResolvedValue(undefined),
        setOnEmailVerified: jest.fn(),
        pool: {
            query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
        },
    });
});

jest.mock('../../subscription', () => {
    const express = jest.requireActual('express');
    return jest.fn().mockReturnValue({
        router: express.Router(),
        loadPremiumStatus: jest.fn().mockResolvedValue(undefined),
    });
});

const request = require('supertest');
let app;

const post = (path) => request(app).post(path).set('Host', 'localhost');
const get = (path) => request(app).get(path).set('Host', 'localhost');

beforeAll(() => {
    app = require('../../index');
});

afterAll(async () => {
    const { httpServer } = require('../../index');
    await new Promise(resolve => httpServer.close(resolve));
    jest.resetModules();
});

// ════════════════════════════════════════════════════════════════
// POST /api/ai-support/chat/submit — input validation
// ════════════════════════════════════════════════════════════════
describe('POST /api/ai-support/chat/submit — validation', () => {
    it('rejects when no credentials provided', async () => {
        const res = await post('/api/ai-support/chat/submit')
            .send({ requestId: '00000000-0000-0000-0000-000000000001', message: 'hello' });
        expect(res.status).toBe(401);
    });

    it('rejects when deviceSecret is wrong', async () => {
        const res = await post('/api/ai-support/chat/submit')
            .send({
                requestId: '00000000-0000-0000-0000-000000000002',
                deviceId: 'nonexistent',
                deviceSecret: 'wrong',
                message: 'hello'
            });
        expect(res.status).toBe(401);
    });

    it('returns valid JSON error body on auth failure', async () => {
        const res = await post('/api/ai-support/chat/submit')
            .send({
                requestId: '00000000-0000-0000-0000-000000000003',
                deviceId: 'fake',
                deviceSecret: 'fake',
                message: 'hello'
            });
        expect(res.body).toHaveProperty('success', false);
        expect(res.body).toHaveProperty('error');
    });

    it('endpoint exists and accepts JSON', async () => {
        const res = await post('/api/ai-support/chat/submit')
            .send({});
        // Should return 400 (bad body) or 401 (no auth), but NOT 404
        expect(res.status).not.toBe(404);
    });
});

// ════════════════════════════════════════════════════════════════
// GET /api/ai-support/chat/poll/:requestId — validation
// ════════════════════════════════════════════════════════════════
describe('GET /api/ai-support/chat/poll/:requestId — validation', () => {
    it('rejects when no credentials provided', async () => {
        const res = await get('/api/ai-support/chat/poll/00000000-0000-0000-0000-000000000001');
        expect(res.status).toBe(401);
    });

    it('rejects when deviceSecret is wrong', async () => {
        const res = await get('/api/ai-support/chat/poll/00000000-0000-0000-0000-000000000001?deviceId=fake&deviceSecret=wrong');
        expect(res.status).toBe(401);
    });

    it('endpoint exists (not 404)', async () => {
        const res = await get('/api/ai-support/chat/poll/00000000-0000-0000-0000-000000000001');
        expect(res.status).not.toBe(404);
    });
});

// ════════════════════════════════════════════════════════════════
// Assistant answered by an outside agent — how index.js mounts it (cases in ai-helper-muse.test.js)
// ════════════════════════════════════════════════════════════════
describe('/api/ai-helper/muse — closed by default', () => {
    it('the counts sit behind the administrator check (auth is mocked open in this file, so read the mount)', () => {
        const source = require('fs').readFileSync(require('path').join(__dirname, '../../index.js'), 'utf8');
        const guarded = source.indexOf("app.get('/api/ai-helper/muse/stats', adminAuth, adminCheck,");
        expect(guarded).toBeGreaterThan(0);
        expect(guarded).toBeLessThan(source.indexOf("app.use('/api/ai-helper/muse',"));
    });

    it('the agent calls exist and refuse everyone', async () => {
        expect((await post('/api/ai-helper/muse/next').set('Authorization', 'Bearer ' + 'x'.repeat(40)).send({})).status).toBe(403);
        expect((await get('/api/ai-helper/muse/pending')).body).toEqual({ pending: false, trouble: false, filling: false, another: false });
    });

    it('the published privacy page is unchanged', async () => {
        const res = await get('/privacy-policy.html');
        expect(res.status).toBe(200);
        expect(res.text).not.toMatch(/7-1\./);
    });
});
