'use strict';
// What a feedback record holds (device-feedback.js), on a real table in pg-mem.
const { newDb } = require('pg-mem');
const feedback = require('../../device-feedback');

const SECRET = 'synthetic-device-secret';
let pool;
beforeEach(async () => {
    for (const level of ['log', 'error']) jest.spyOn(console, level).mockImplementation(() => {});
    const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg();
    pool = new Pool();
    await pool.query(`CREATE TABLE feedback (id SERIAL PRIMARY KEY, device_id TEXT NOT NULL, message TEXT NOT NULL, app_version TEXT DEFAULT '', created_at BIGINT)`);
    await feedback.initFeedbackTable(pool);
});
afterEach(async () => { jest.restoreAllMocks(); await pool.end(); });

const input = { deviceId: 'phone', deviceSecret: SECRET, message: 'The chat does not open', category: 'bug', appVersion: '1.1.16', source: 'android',
    logSnapshot: { telemetry: [], serverLogs: [] }, deviceState: { entityCount: 1 }, markTs: 123 };

test('a new record holds every field in its place and no credentials', async () => {
    const { id } = await feedback.saveFeedback(pool, input);
    const row = (await pool.query('SELECT * FROM feedback')).rows[0];
    expect(row).toMatchObject({ id, device_id: 'phone', message: 'The chat does not open', category: 'bug', app_version: '1.1.16', source: 'android', status: 'open',
        debug_status: 'pending', device_state: { entityCount: 1 }, log_snapshot: { telemetry: [], serverLogs: [] } });
    expect(Number(row.mark_ts)).toBe(123);
    expect(JSON.stringify(row)).not.toContain(SECRET);
    expect(row).not.toHaveProperty('device_secret');
});
test('a record from before is read without them, everything else is there', async () => {
    const { id } = await feedback.saveFeedback(pool, input);
    await pool.query('ALTER TABLE feedback ADD COLUMN IF NOT EXISTS device_secret TEXT');
    await pool.query('UPDATE feedback SET device_secret = $1', [SECRET]);
    const { device_secret: _, ...stored } = (await pool.query('SELECT * FROM feedback')).rows[0];
    expect(await feedback.getFeedbackById(pool, id)).toEqual(stored);
    expect(await feedback.getFeedbackById(pool, id + 1)).toBeNull();
});
