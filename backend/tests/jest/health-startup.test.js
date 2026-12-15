/**
 * /api/health while persistence is still loading (2026-12-15).
 *
 * railway.json points Railway's healthcheck at /api/health, and Railway makes a new deployment active on the first
 * 2xx. The probe used to pass a few seconds before the data was loaded, while the Startup gate answered 503 on every
 * other /api route: each deploy handed live traffic to a server that could only refuse it, and the admin hub raised
 * `ops-down`. The probe now answers 503 `starting` until persistence is ready.
 *
 * Jest never runs the Startup gate (NODE_ENV === 'test'), and the probe has the same exclusion, so the suites that load
 * index.js keep their 200. This suite opts in with ENABLE_STARTUP_HEALTH_IN_TEST=1 and holds the data load open, so
 * the real route is exercised in both states.
 */
require('./helpers/mock-setup');

const request = require('supertest');

const SWITCH = 'ENABLE_STARTUP_HEALTH_IN_TEST';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function withProbeGate(fn) {
    process.env[SWITCH] = '1';
    try { return await fn(); } finally { delete process.env[SWITCH]; }
}
// The answers initPersistence() waits for. Plain functions on purpose: the rest of initPersistence() runs after
// `restoreMocks` has reset the shared jest.fn() answers.
function persistence(db, loadAllDevices) {
    Object.assign(db, { initDatabase: async () => true, loadAllDevices, loadOfficialBots: async () => ({}),
        loadAllOfficialBindings: async () => [], getApprovedSkillContributions: async () => [] });
}

// This suite's server: its data load stays open until a test lets it finish.
let finishLoading;
const loading = new Promise(resolve => { finishLoading = resolve; });
persistence(require('../../db'), () => loading);
const app = require('../../index');
const evaluateStartup = app._evaluateStartupHealth;
const resolveStatus = app._resolveHealthStatus;
const health = () => request(app).get('/api/health');

afterAll(async () => {
    delete process.env[SWITCH];
    await new Promise(resolve => app.httpServer.close(resolve));
});

describe('evaluateStartupHealth: is the probe still waiting for persistence?', () => {
    test('not ready → starting; ready → not starting', () => {
        expect(evaluateStartup(false, false)).toEqual({ ready: false, starting: true });
        expect(evaluateStartup(true, false)).toEqual({ ready: true, starting: false });
    });

    test('where the check is switched off it never says starting, and still reports readiness', () => {
        expect(evaluateStartup(false, true)).toEqual({ ready: false, starting: false });
        expect(evaluateStartup(true, true)).toEqual({ ready: true, starting: false });
    });

    test('the default follows the environment: off under Jest, on with the opt-in, always on outside tests', () => {
        const before = { env: process.env.NODE_ENV, opt: process.env[SWITCH] };
        try {
            process.env.NODE_ENV = 'test'; delete process.env[SWITCH];
            expect(evaluateStartup(false).starting).toBe(false);
            process.env[SWITCH] = '1';
            expect(evaluateStartup(false).starting).toBe(true);
            // The opt-in only exists for tests: production and an unset NODE_ENV wait for persistence either way.
            for (const env of ['production', 'development', undefined]) {
                if (env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = env;
                delete process.env[SWITCH];
                expect(evaluateStartup(false).starting).toBe(true);
                process.env[SWITCH] = '0';
                expect(evaluateStartup(false).starting).toBe(true);
                expect(evaluateStartup(true).starting).toBe(false);
            }
        } finally {
            if (before.env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = before.env;
            if (before.opt === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before.opt;
        }
    });
});

describe('resolveHealthStatus: one answer from the three reasons for a 503', () => {
    test('every combination', () => {
        const all = [false, true];
        for (const starting of all) for (const deliverySevere of all) for (const persistenceSevere of all) {
            const answer = resolveStatus({ starting, deliverySevere, persistenceSevere });
            if (deliverySevere || persistenceSevere) expect(answer).toEqual({ httpStatus: 503, status: 'unhealthy' });
            else if (starting) expect(answer).toEqual({ httpStatus: 503, status: 'starting' });
            else expect(answer).toEqual({ httpStatus: 200, status: 'ok' });
        }
    });

    test('H1.5 is not masked: a severely stuck server stays unhealthy whether or not it has finished loading', () => {
        expect(resolveStatus({ starting: false, deliverySevere: true, persistenceSevere: false })).toEqual({ httpStatus: 503, status: 'unhealthy' });
        expect(resolveStatus({ starting: true, deliverySevere: true, persistenceSevere: false })).toEqual({ httpStatus: 503, status: 'unhealthy' });
    });

    test('a loaded, healthy server is the only 200', () => {
        expect(resolveStatus({ starting: false, deliverySevere: false, persistenceSevere: false }).httpStatus).toBe(200);
        expect(resolveStatus({ starting: true, deliverySevere: false, persistenceSevere: false }).httpStatus).toBe(503);
    });
});

describe('GET /api/health while persistence loads, then once it is ready', () => {
    test('still loading: 503 `starting`, with the usual body so a reader can see why', async () => {
        const res = await withProbeGate(health);
        expect(res.status).toBe(503);
        expect(res.body.status).toBe('starting');
        expect(res.body.persistence.ready).toBe(false);
        expect(res.body.delivery.severe).toBe(false);                 // H1.5 has nothing to say during startup
        expect(res.body.build).toMatch(/^v5\.6-\d{8}$/);
        expect(new Date(res.body.startedAt).getTime()).not.toBeNaN();
    });

    test('still loading: /api/version stays open', async () => {
        const res = await withProbeGate(() => request(app).get('/api/version'));
        expect(res.status).toBe(200);
    });

    test('still loading, without the opt-in: Jest keeps its 200 (what every other suite relies on)', async () => {
        const res = await health();
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('ok');
        expect(res.body.persistence.ready).toBe(false);
    });

    test('the data arrives: the same probe turns 200 `ok`', async () => {
        expect((await withProbeGate(health)).status).toBe(503);
        finishLoading({});
        let res = null;
        for (let i = 0; i < 100; i++) {
            res = await withProbeGate(health);
            if (res.status === 200) break;
            await sleep(20);
        }
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('ok');
        expect(res.body.persistence.ready).toBe(true);
    });
});

// What a deploy whose data never loads looks like to Railway: the server stays up and keeps refusing the probe, so the
// healthcheck times out, the deploy is marked failed and the previous deployment goes on serving. It must not exit:
// restartPolicyType ON_FAILURE would then restart it again and again inside the healthcheck window.
describe('persistence that fails to load', () => {
    test('the probe stays 503 `starting` and the process is not exited', async () => {
        const exit = jest.spyOn(process, 'exit').mockImplementation(() => undefined);
        let failed = null;
        jest.isolateModules(() => {
            persistence(require('../../db'), async () => { throw new Error('synthetic load failure'); });
            failed = require('../../index');
        });
        try {
            for (let i = 0; i < 5; i++) {
                const res = await withProbeGate(() => request(failed).get('/api/health'));
                expect([res.status, res.body.status, res.body.persistence.ready]).toEqual([503, 'starting', false]);
                await sleep(20);
            }
            expect(exit).not.toHaveBeenCalled();
        } finally {
            await new Promise(resolve => failed.httpServer.close(resolve));
        }
    });
});
