/**
 * A feedback report shows the server lines of the reporting device.
 */
const feedback = require('../../device-feedback');

const line = (message, entityId = null) => ({ level: 'info', category: 'bind', message, entityId, metadata: null, createdAt: '2026-12-01T00:00:00.000Z' });
const poolWith = log_snapshot => ({
    query: jest.fn(async () => ({ rows: [{ id: 7, device_id: 'reporter', message: 'example', category: 'bug', created_at: '1766000000000', log_snapshot }] })),
});
const messages = report => report.log_snapshot.serverLogs.map(l => l.message);

describe('getFeedbackById', () => {
    const older = { telemetry: [{ type: 'error', ts: 1766000000000 }], serverLogs: [line('line without a device'), line('line about entity 0', 0), line('line about entity 3', 3)] };

    it('leaves out lines without a device from an older report', async () => {
        const report = await feedback.getFeedbackById(poolWith(older), 7);
        expect(messages(report)).toEqual(['line about entity 0', 'line about entity 3']);
        expect(report.log_snapshot.telemetry).toHaveLength(1);
    });

    it('leaves them out of the prompt as well', async () => {
        const report = await feedback.getFeedbackById(poolWith(older), 7);
        const prompt = feedback.generateAiPrompt(report, []);
        expect(prompt).toContain('line about entity 3');
        expect(prompt).not.toContain('line without a device');
    });

    it('does not write to the stored report', async () => {
        const pool = poolWith(older);
        await feedback.getFeedbackById(pool, 7);
        expect(pool.query).toHaveBeenCalledTimes(1);
        expect(older.serverLogs).toHaveLength(3);
    });

    it('returns a report without a snapshot, or with one of another kind, as it is', async () => {
        expect((await feedback.getFeedbackById(poolWith(null), 7)).log_snapshot).toBeNull();
        const health = { source: 'passive-health', entityId: '2', failingSignals: [] };
        expect((await feedback.getFeedbackById(poolWith(health), 7)).log_snapshot).toEqual(health);
    });
});

describe('captureLogSnapshot', () => {
    it('reads the lines of one device, and a new report keeps all of them', async () => {
        const query = jest.fn(async text => ({
            rows: /FROM server_logs/.test(text) ? [{ level: 'info', category: 'bind', message: 'own line', entity_id: null }] : [],
        }));
        const snapshot = await feedback.captureLogSnapshot({ query }, 'reporter');
        const text = query.mock.calls.map(([sql]) => sql).find(sql => /FROM server_logs/.test(sql));
        expect(text).toMatch(/WHERE device_id = \$1\s+AND created_at > \$2/);
        const report = await feedback.getFeedbackById(poolWith(JSON.parse(JSON.stringify(snapshot))), 7);
        expect(messages(report)).toEqual(['own line']);
    });
});
