/**
 * GET /api/usage/snapshot and /timeline used to load every snapshot (claude_json + codex_json) of up to 30 days
 * into memory at once. The snapshot route only needs the latest row and three counts; the timeline needs a few
 * numbers per row, so it reads the rows in batches.
 */
'use strict';

const mockQuery = jest.fn();
jest.mock('pg', () => ({ Pool: jest.fn(() => ({ query: (...args) => mockQuery(...args) })) }));

const express = require('express');
const request = require('supertest');
const usageApi = require('../../usage-api');

const DAY = 24 * 60 * 60 * 1000;
const creds = 'deviceId=dev-1&deviceSecret=secret-1';
const row = (id, agoMs, input) => ({
    id, device_id: 'dev-1', entity_id: 1, captured_at: new Date(Date.now() - agoMs), received_at: new Date(Date.now() - agoMs),
    daemon_version: '1', pricing_source: 'x',
    claude_json: { sessions: [{ input_tokens: input, output_tokens: 1, cost_usd: 0.5 }], live: { five_hour_pct: input % 100 } },
    codex_json: { sessions: [], rate_limits: { five_hour_pct: 10, seven_day_pct: 20, plan_type: 'pro' } },
});

let table;
let blobRows; // largest number of rows with JSON blobs returned by a single query
function fakeDatabase(sql, params) {
    if (!params) return Promise.resolve({ rows: [] }); // table and index creation
    const since = i => table.filter(r => r.captured_at >= new Date(params[i]));
    let rows = [];
    if (/COUNT\(\*\)/.test(sql)) rows = [{ today: since(1).length, week: since(2).length, month: since(3).length }];
    else if (/LIMIT 1/.test(sql)) rows = [...table].sort((a, b) => b.captured_at - a.captured_at).slice(0, 1);
    else if (/SELECT id FROM/.test(sql)) rows = since(1).map(r => ({ id: r.id }));
    else if (/ANY\(\$1/.test(sql)) rows = table.filter(r => params[0].includes(r.id));
    else if (/claude_json/.test(sql)) rows = since(1);
    if (/claude_json/.test(sql)) blobRows = Math.max(blobRows, rows.length);
    return Promise.resolve({ rows });
}
const app = () => {
    const a = express();
    a.use('/api/usage', usageApi({ 'dev-1': { deviceSecret: 'secret-1', entities: {} } }).router);
    return a;
};
beforeEach(() => { blobRows = 0; mockQuery.mockReset(); mockQuery.mockImplementation(fakeDatabase); });

test('snapshot: sums from the latest row, counts from the database, one row of JSON in memory', async () => {
    table = [...Array.from({ length: 600 }, (_, i) => row(i + 1, 30 * DAY - (i + 1) * 3600e3, i)), row(601, 60e3, 1234)];
    const res = await request(app()).get(`/api/usage/snapshot?${creds}`);
    expect(res.status).toBe(200);
    const { today, week, month } = res.body.aggregates;
    expect(res.body.latest.id).toBe(601);
    for (const range of [today, week, month]) {
        expect(range.claude).toEqual({ session_count: 1, sum_input_tokens: 1234, sum_output_tokens: 1, sum_cost_usd: 0.5 });
    }
    expect([today.snapshot_count, week.snapshot_count, month.snapshot_count]).toEqual([1, 49, 601]);
    expect(blobRows).toBe(1);
});

test('snapshot: a range without rows stays zero although an older latest row exists', async () => {
    table = [row(1, 3 * DAY, 77)];
    const { aggregates } = (await request(app()).get(`/api/usage/snapshot?${creds}`)).body;
    expect(aggregates.today).toEqual({
        claude: { session_count: 0, sum_input_tokens: 0, sum_output_tokens: 0, sum_cost_usd: 0 },
        codex: { session_count: 0, sum_input_tokens: 0, sum_output_tokens: 0, sum_cost_usd: 0 },
        snapshot_count: 0,
    });
    expect(aggregates.week.claude.sum_input_tokens).toBe(77);
    expect(aggregates.month.snapshot_count).toBe(1);
});

test('snapshot: no rows at all', async () => {
    table = [];
    const res = await request(app()).get(`/api/usage/snapshot?${creds}`);
    expect(res.body.latest).toBeNull();
    expect(res.body.aggregates.month.snapshot_count).toBe(0);
});

test('timeline: every point in order, never more than one batch of JSON in memory', async () => {
    table = Array.from({ length: 501 }, (_, i) => row(i + 1, 501e3 - i * 1000, i));
    const res = await request(app()).get(`/api/usage/timeline?${creds}&hours=720`);
    expect(res.body.points).toHaveLength(501);
    expect(res.body.points.map(p => p.claude_total_tokens)).toEqual(table.map((_, i) => i + 1));
    expect(res.body.points[42]).toMatchObject({ claude_5h_pct: 42, codex_7d_pct: 20 });
    expect(blobRows).toBe(200);
});
