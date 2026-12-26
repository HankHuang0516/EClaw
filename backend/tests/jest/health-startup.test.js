'use strict';
/**
 * The platform moves the traffic to a new release as soon as /api/health answers 200. While the saved data is still
 * being loaded the startup gate answers every other API request with 503, so health must not say "ok" before that.
 */
let finishLoading;
jest.mock('pg', () => ({
    Pool: jest.fn().mockImplementation(() => ({
        query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
        connect: jest.fn().mockResolvedValue({ query: jest.fn().mockResolvedValue({ rows: [] }), release: jest.fn() }),
        end: jest.fn().mockResolvedValue(undefined),
        on: jest.fn(),
    })),
}));
jest.mock('../../db', () => ({
    initDatabase: jest.fn(() => new Promise(resolve => { finishLoading = () => resolve(true); })),
    saveDeviceData: jest.fn().mockResolvedValue(true),
    saveAllDevices: jest.fn().mockResolvedValue(true),
    loadAllDevices: jest.fn().mockResolvedValue({}),
    deleteDevice: jest.fn().mockResolvedValue(true),
    getStats: jest.fn().mockResolvedValue({}),
    closeDatabase: jest.fn().mockResolvedValue(undefined),
    saveOfficialBot: jest.fn().mockResolvedValue(true),
    loadOfficialBots: jest.fn().mockResolvedValue({}),
    loadAllOfficialBindings: jest.fn().mockResolvedValue([]),
    deleteOfficialBot: jest.fn().mockResolvedValue(true),
    loadSubscriptions: jest.fn().mockResolvedValue({}),
    saveSubscription: jest.fn().mockResolvedValue(true),
    pool: { query: jest.fn().mockResolvedValue({ rows: [] }) },
}));

const request = require('supertest');
const MAP = '/api/aihankapps/stray-map/app/not-a-route';

test('health says "starting" with 503 for as long as the API refuses requests, and "ok" once it takes them', async () => {
    const mode = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';   // the startup gate is off under "test"
    try {
        const app = require('../../index');
        const early = await request(app).get('/api/health');
        expect(early.status).toBe(503);
        expect(early.body.status).toBe('starting');
        expect((await request(app).get(MAP)).status).toBe(503);

        finishLoading();
        let late;
        for (let i = 0; i < 100; i++) {
            late = await request(app).get('/api/health');
            if (late.status === 200) break;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        expect(late.status).toBe(200);
        expect(late.body.status).toBe('ok');
        expect((await request(app).get(MAP)).status).not.toBe(503);
    } finally { process.env.NODE_ENV = mode; }
}, 60000);
