/**
 * Regression: retire the Cloud_Zeabur_MiniMax2.5 free bot at boot.
 *
 * Zeabur is shutting down (all dedicated servers closed by 2026-12-31), and
 * this free bot runs on the Zeabur server Eclaw_A. db.initDatabase() must
 * disable it with a sticky retirement_reason, guarded on
 * retirement_reason IS NULL so an admin re-enable is not reverted at boot.
 */

const executed = [];

jest.mock('pg', () => {
    const client = {
        query: jest.fn((sql) => {
            executed.push(typeof sql === 'string' ? sql : (sql && sql.text) || '');
            return Promise.resolve({ rows: [], rowCount: 0 });
        }),
        release: jest.fn(),
    };
    return {
        Pool: jest.fn().mockImplementation(() => ({
            query: jest.fn((sql) => {
                executed.push(typeof sql === 'string' ? sql : (sql && sql.text) || '');
                return Promise.resolve({ rows: [], rowCount: 0 });
            }),
            connect: jest.fn().mockResolvedValue(client),
            end: jest.fn().mockResolvedValue(undefined),
            on: jest.fn(),
        })),
    };
});

const normalize = (sql) => sql.replace(/\s+/g, ' ').trim();

describe('Zeabur shutdown: Cloud_Zeabur_MiniMax2.5 retirement', () => {
    const originalUrl = process.env.DATABASE_URL;

    beforeAll(async () => {
        process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/test';
        const db = require('../../db');
        await db.initDatabase();
    });

    afterAll(async () => {
        if (originalUrl === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = originalUrl;
        const db = require('../../db');
        if (typeof db.closeDatabase === 'function') {
            try { await db.closeDatabase(); } catch (_) { /* mocked pool */ }
        }
        jest.resetModules();
    });

    it('disables the Zeabur-hosted free bot with a sticky retirement_reason', () => {
        const retire = executed
            .map(normalize)
            .find(sql => sql.startsWith('UPDATE official_bots')
                && sql.includes("display_name = 'Cloud_Zeabur_MiniMax2.5'")
                && sql.includes("status = 'disabled'"));

        expect(retire).toBeTruthy();
        expect(retire).toContain('retirement_reason = ');
        expect(retire).toContain('Zeabur shutdown');
        // Guard so an admin re-enable (clearing retirement_reason) sticks.
        expect(retire).toContain('AND retirement_reason IS NULL');
    });

    it('does not touch the remaining Local_Mac_MiniMax2.7 free bot', () => {
        const touchesMac = executed
            .map(normalize)
            .some(sql => sql.startsWith('UPDATE official_bots')
                && sql.includes("status = 'disabled'")
                && sql.includes("'Local_Mac_MiniMax2.7'"));
        expect(touchesMac).toBe(false);
    });
});
