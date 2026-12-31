/**
 * The size limit of a photo, video or file sent in chat: lower than Cloudflare's 100 MB a request, the same number on the
 * page and the server, and an answer that a person can read. An answer Cloudflare gives by itself is a page, not JSON.
 */

// ── Same mocks as avatar-upload.test.js ──
jest.mock('pg', () => ({
    Pool: jest.fn().mockImplementation(() => ({
        query: jest.fn().mockResolvedValue({ rows: [{ id: 'fake-uuid' }], rowCount: 1 }),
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
    uploadPhoto: jest.fn().mockResolvedValue({ success: true, url: 'https://x/y.jpg', photoId: '1' }),
    isAvailable: jest.fn().mockReturnValue(true),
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

jest.mock('../../notifications', () => {
    const express = jest.requireActual('express');
    const actual = jest.requireActual('../../notifications');
    return {
        init: jest.fn(),
        router: express.Router(),
        initNotificationTables: jest.fn().mockResolvedValue(undefined),
        truncateUtf8: actual.truncateUtf8,
        isRichCardQuestion: actual.isRichCardQuestion,
        buildRichCardNotification: actual.buildRichCardNotification,
        createRichCardNotifLimiter: actual.createRichCardNotifLimiter,
    };
});

jest.mock('../../chat-integrity', () => ({
    init: jest.fn().mockReturnValue({
        verify: jest.fn().mockReturnValue({ valid: true }),
        sign: jest.fn().mockReturnValue('sig'),
    }),
    initIntegrityTable: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../device-preferences', () => ({
    init: jest.fn(),
    initTable: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../org-chart', () => ({
    initTable: jest.fn().mockResolvedValue(undefined),
    getOrgChart: jest.fn().mockResolvedValue({ hierarchy: {}, options: { kanbanReviewer: false, taskForward: false, allForward: false } }),
    updateOrgChart: jest.fn().mockResolvedValue({ success: true, orgChart: { hierarchy: {}, options: {} } }),
    getSuperior: jest.fn().mockReturnValue(null),
    getSubordinates: jest.fn().mockReturnValue([]),
    buildDefault: jest.fn().mockReturnValue({ USER: [] }),
    pruneHierarchy: jest.fn().mockImplementation((h) => h),
    validateHierarchy: jest.fn().mockReturnValue({ valid: true }),
    validateOptions: jest.fn().mockImplementation((o) => o),
    onEntityDeleted: jest.fn().mockResolvedValue(undefined),
    invalidateCache: jest.fn(),
    DEFAULT_OPTIONS: { kanbanReviewer: false, taskForward: false, allForward: false },
}));

const request = require('supertest');
const app = require('../../index');

const fs = require('fs'), path = require('path'), vm = require('vm');
const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const MAX = 90 * 1024 * 1024;
const send = size => request(app).post('/api/chat/upload-media').field('mediaType', 'file').attach('file', Buffer.alloc(size), { filename: 'big.bin', contentType: 'application/octet-stream' });

test('a file over 90 MB is refused with the reason, also for a page from before', async () => {
    const res = await send(MAX + 1);
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ success: false, code: 'LIMIT_FILE_SIZE' });
    for (const text of [res.body.error, res.body.message]) expect(text).toMatch(/90 MB/);
}, 60000);
test('a file just under 90 MB is read', async () => expect((await send(MAX - 1)).status).toBe(400), 60000); // no sender given

test('the page has the same limit and says it before a file is chosen', () => {
    const page = read('portal/chat.html');
    expect(page).toContain('const MAX_FILE_SIZE = 90 * 1024 * 1024;');
    const menu = page.slice(page.indexOf('id="attachMenu"'), page.indexOf('id="envVarPopup"'));
    expect(menu).toContain('data-i18n="chat_attach_photo_hint"');
    const texts = [...read('shared/i18n.js').matchAll(/"(chat_file_too_large|chat_attach_photo_hint|cmp_eclaw_attach_desc)": "(.*)"/g)];
    expect(texts.filter(t => t[1] === 'chat_attach_photo_hint')).toHaveLength(15);
    for (const [, key, text] of texts) expect(`${key} ${text}`).toMatch(/90/);
});

test.each([
    ['our own refusal', 413, JSON.stringify({ success: false, message: 'x' }), 'chat_file_too_large: a.mp4'],
    ['a page from Cloudflare', 413, '<html>413 Request Entity Too Large</html>', 'chat_file_too_large: a.mp4'],
    ['a gateway page', 502, '<html>Bad gateway</html>', 'chat_upload_failed: a.mp4'],
    ['no connection', 0, '', 'chat_upload_failed: a.mp4'],
])('what the person sees: %s', async (_, status, body, shown) => {
    const page = read('portal/chat.html'), from = page.indexOf('async function uploadPendingFile(entry)'), toasts = [];
    const code = page.slice(from, page.indexOf('function removePendingFile', from)), entry = { file: 'x', fileName: 'a.mp4', type: 'video' };
    await vm.runInNewContext(code + ';uploadPendingFile(entry)', { entry, API_BASE: '', currentUser: {}, FormData: class { append() {} }, console: { error() {} }, renderFilePreviewBar() {},
        i18n: { t: key => key }, showToast: text => toasts.push(text), fetch: async () => { if (!status) throw new TypeError('Failed to fetch'); return new Response(body, { status }); }, Object, Error });
    expect(toasts).toEqual([shown]); expect(entry.status).toBe('error');
});
