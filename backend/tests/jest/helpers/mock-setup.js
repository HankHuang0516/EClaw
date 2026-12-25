/**
 * Shared mock setup for Jest tests against index.js (Express app).
 *
 * Usage — at the TOP of each test file, before any require():
 *   require('./helpers/mock-setup');
 *
 * This installs all jest.mock() calls needed to load index.js
 * without real DB, Flickr, scheduler, etc.
 */

// Ensure JWT_SECRET is set for auth module (fail-fast guard)
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'test-jwt-secret-for-jest';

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

jest.mock('../../../db', () => {
    // Shared in-memory pool for code that calls db._getPool().query(...)
    // Tests can override: require('../../../db')._mockPool.query.mockResolvedValueOnce(result)
    const _mockPool = { query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }) };
    return {
    _mockPool,
    _getPool: () => _mockPool,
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
    getCardHolder: jest.fn().mockResolvedValue([]),
    addCard: jest.fn().mockResolvedValue(null),
    updateCard: jest.fn().mockResolvedValue(null),
    refreshCardSnapshot: jest.fn().mockResolvedValue(null),
    searchCards: jest.fn().mockResolvedValue([]),
    getCardByCode: jest.fn().mockResolvedValue(null),
    removeCard: jest.fn().mockResolvedValue(true),
    getCardCount: jest.fn().mockResolvedValue(0),
    incrementInteraction: jest.fn().mockResolvedValue(undefined),
    getRecentInteractions: jest.fn().mockResolvedValue([]),
    upsertRecentInteraction: jest.fn().mockResolvedValue(null),
    isBlocked: jest.fn().mockResolvedValue(false),
    getContacts: jest.fn().mockResolvedValue([]),
    addContact: jest.fn().mockResolvedValue(null),
    removeContact: jest.fn().mockResolvedValue(true),
    getContactCount: jest.fn().mockResolvedValue(0),
    deleteEntity: jest.fn().mockResolvedValue(true),
    getSkillContributions: jest.fn().mockResolvedValue([]),
    getSoulContributions: jest.fn().mockResolvedValue([]),
    getRuleContributions: jest.fn().mockResolvedValue([]),
    getApprovedSkillContributions: jest.fn().mockResolvedValue([]),
    savePendingCrossMessage: jest.fn().mockResolvedValue(1),
    getPendingCrossMessages: jest.fn().mockResolvedValue([]),
    deletePendingCrossMessages: jest.fn().mockResolvedValue(0),
    cleanupExpiredPendingMessages: jest.fn().mockResolvedValue(0),
    getDeviceVars: jest.fn().mockResolvedValue(null),
    getDeviceVarsMeta: jest.fn().mockResolvedValue(null),
    upsertDeviceVars: jest.fn().mockResolvedValue(true),
    deleteDeviceVars: jest.fn().mockResolvedValue(true),
    logDeviceVarsAudit: jest.fn().mockResolvedValue(true),
    getDeviceVarsAudit: jest.fn().mockResolvedValue([]),
    getCommunityStats: jest.fn().mockResolvedValue({ total_bots: 0, new_today: 0, active_7d: 0, top_categories: [] }),
    searchPublicCards: jest.fn().mockResolvedValue([]),
    upsertCommunityRating: jest.fn().mockResolvedValue(null),
    logInviteClick: jest.fn().mockResolvedValue(false),
    getInviteClickStats: jest.fn().mockResolvedValue([]),
    saveEntityToTrash: jest.fn().mockResolvedValue(true),
    };
});

jest.mock('../../../flickr', () => ({
    initFlickr: jest.fn(),
    uploadPhoto: jest.fn().mockResolvedValue(null),
    isAvailable: jest.fn().mockReturnValue(false),
}));

jest.mock('../../../scheduler', () => ({
    init: jest.fn(),
    createSchedule: jest.fn().mockResolvedValue({ id: 1 }),
    updateSchedule: jest.fn().mockResolvedValue(true),
    deleteSchedule: jest.fn().mockResolvedValue(true),
    getSchedules: jest.fn().mockResolvedValue([]),
    getSchedule: jest.fn().mockResolvedValue(null),
    getSchedulesForBot: jest.fn().mockResolvedValue([]),
    togglePause: jest.fn().mockResolvedValue({ id: 1, is_paused: true }),
    getExecutions: jest.fn().mockResolvedValue([]),
    getExecutionContext: jest.fn().mockResolvedValue(null),
}));

jest.mock('../../../device-telemetry', () => ({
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

jest.mock('../../../device-feedback', () => ({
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

jest.mock('../../../gatekeeper', () => ({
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

jest.mock('../../../notifications', () => {
    const express = jest.requireActual('express');
    // Pull through the rich-card-question helpers (pure functions, no DB) so
    // index.js can wire its limiter at module-load without crashing — see
    // card_a9edf960. The helpers are tested directly in
    // tests/jest/rich-card-notification.test.js against the un-mocked module.
    const actual = jest.requireActual('../../../notifications');
    return {
        init: jest.fn(),
        router: express.Router(),
        initNotificationTables: jest.fn().mockResolvedValue(undefined),
        savePushSubscription: jest.fn().mockResolvedValue(true),
        removePushSubscription: jest.fn().mockResolvedValue(true),
        // Pref gates default to permissive in tests (existing behavior).
        getPrefs: jest.fn().mockResolvedValue({ ...actual.DEFAULT_PREFS }),
        isCategoryEnabled: actual.isCategoryEnabled,
        DEFAULT_PREFS: actual.DEFAULT_PREFS,
        // Rich-card helpers (card_a9e) — pure, safe to expose un-mocked.
        truncateUtf8: actual.truncateUtf8,
        isRichCardQuestion: actual.isRichCardQuestion,
        buildRichCardNotification: actual.buildRichCardNotification,
        createRichCardNotifLimiter: actual.createRichCardNotifLimiter,
        // FCM data builder — pure, mirrors prod so sendFcm() resolves it in tests.
        buildFcmNotificationData: actual.buildFcmNotificationData,
        // Save/save-misc no-ops so notifyDevice() doesn't blow up if reached.
        saveNotification: jest.fn().mockResolvedValue(null),
        getNotifications: jest.fn().mockResolvedValue([]),
        getUnreadCount: jest.fn().mockResolvedValue(0),
        markRead: jest.fn().mockResolvedValue(true),
        markAllRead: jest.fn().mockResolvedValue(true),
        pruneOldNotifications: jest.fn().mockResolvedValue(undefined),
        updatePrefs: jest.fn().mockResolvedValue(true),
        getPushSubscriptions: jest.fn().mockResolvedValue([]),
    };
});

jest.mock('../../../chat-integrity', () => ({
    init: jest.fn().mockReturnValue({
        verify: jest.fn().mockReturnValue({ valid: true }),
        sign: jest.fn().mockReturnValue('sig'),
    }),
    initIntegrityTable: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../../device-preferences', () => ({
    init: jest.fn(),
    initTable: jest.fn().mockResolvedValue(undefined),
    getPrefs: jest.fn().mockResolvedValue({}),
}));

jest.mock('../../../org-chart', () => ({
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

jest.mock('../../../entity-cross-device-settings', () => {
    const express = jest.requireActual('express');
    return {
        init: jest.fn(),
        initTable: jest.fn().mockResolvedValue(undefined),
        router: express.Router(),
        getSettings: jest.fn().mockResolvedValue({
            blacklist: [], whitelist: [], whitelist_enabled: false,
            forbidden_words: [], allowed_media: ['text', 'photo', 'voice', 'video', 'file'],
            rate_limit_seconds: 0, reject_message: ''
        }),
    };
});

jest.mock('../../../article-publisher', () => {
    const express = jest.requireActual('express');
    return {
        router: express.Router(),
        initPublisherTable: jest.fn().mockResolvedValue(undefined),
        setDeviceVarResolver: jest.fn(),
        setAccessChecks: jest.fn(),
    };
});

jest.mock('../../../mission', () => {
    const express = jest.requireActual('express');
    return jest.fn().mockReturnValue({
        router: express.Router(),
        initMissionDatabase: jest.fn().mockResolvedValue(undefined),
        setNotifyCallback: jest.fn(),
        setPushToBot: jest.fn(),
        setPushToChannelCallback: jest.fn(),
    });
});

jest.mock('../../../auth', () => {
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
            connect: jest.fn().mockResolvedValue({
                query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
                release: jest.fn(),
            }),
        },
    });
});

jest.mock('../../../subscription', () => {
    const express = jest.requireActual('express');
    return jest.fn().mockReturnValue({
        router: express.Router(),
        loadPremiumStatus: jest.fn().mockResolvedValue(undefined),
    });
});
