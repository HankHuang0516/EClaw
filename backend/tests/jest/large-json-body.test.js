/**
 * 看板卡 1617: the global express.json() (100 KB default) in index.js ran
 * ahead of the hub router, so ingest routes whose own limit is larger
 * (video-line 768 KB, gap-scan 256 KB, muse-schedules/mac-queue 128 KB)
 * were refused at 100 KB and the daily video numbers stopped updating.
 * The global parser now skips the paths in large-json-body.js; each route
 * authenticates first and then parses with its own limit.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { LARGE_JSON_BODY_PATHS, isLargeJsonBodyPath, globalJsonType } = require('../../large-json-body');

const INGEST = [
    ['video-line', '768kb', [120, 700], 800],
    ['gap-scan', '256kb', [120, 240], 300],
    ['muse-schedules', '128kb', [120], 140],
    ['mac-queue', '128kb', [120], 140],
];

// Same order as production: global parser (skipping large-body paths), then
// the hub routes with auth before their own parser.
function app() {
    const a = express();
    a.use(express.json({ type: globalJsonType }));
    const auth = (req, res, next) => (req.get('authorization') === 'Bearer test'
        ? next() : res.status(401).json({ success: false, error: 'OPS_UNAUTHORIZED' }));
    for (const [kind, limit] of INGEST) {
        a.post('/api/aihankapps/hub/ops/ingest/' + kind, auth, express.json({ limit }),
            (req, res) => res.status(201).json({ success: true }));
    }
    a.post('/api/other', (req, res) => res.json({ ok: true }));
    // Error handler so an over-limit body answers 413 instead of HTML.
    a.use((err, req, res, next) => res.status(err.type === 'entity.too.large' ? 413 : 400).json({}));
    return a;
}
const body = kb => ({ pad: 'x'.repeat(kb * 1024) });
const post = (kind, kb, auth = true) => {
    const r = request(app()).post('/api/aihankapps/hub/ops/ingest/' + kind);
    if (auth) r.set('authorization', 'Bearer test');
    return r.send(body(kb));
};

test.each(INGEST)('%s accepts up to its own limit and refuses over it', async (kind, _limit, okKbs, overKb) => {
    for (const kb of okKbs) expect((await post(kind, kb)).status).toBe(201);
    expect((await post(kind, overKb)).status).toBe(413);
});

test('without a passcode the answer is 401, never a large-body read first', async () => {
    for (const [kind] of INGEST) {
        expect((await post(kind, 700, false)).status).toBe(401);
    }
});

test('other routes keep the 100 KB default', async () => {
    expect((await request(app()).post('/api/other').send(body(90))).status).toBe(200);
    expect((await request(app()).post('/api/other').send(body(120))).status).toBe(413);
});

test('path matching is exact or a real sub-path, never a look-alike prefix', () => {
    expect(isLargeJsonBodyPath('/api/aihankapps/hub/ops/ingest/video-line')).toBe(true);
    expect(isLargeJsonBodyPath('/api/aihankapps/hub/tasks/1617/note')).toBe(true);
    expect(isLargeJsonBodyPath('/api/aihankapps/hub/tasksXYZ')).toBe(false);
    expect(isLargeJsonBodyPath('/api/aihankapps/hub/ops/ingest/video-line2')).toBe(false);
    expect(isLargeJsonBodyPath('/api/aihankapps/hub/ops/summary')).toBe(false);
    expect(LARGE_JSON_BODY_PATHS).toHaveLength(9);
});

test('index.js wraps the global parser with the skip', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
    expect(source).toContain("app.use(express.json({\n    type: require('./large-json-body').globalJsonType,");
});

// Guard: every express.json limit over 100 KB in the backend must be
// accounted for — either effective (its path is skipped by the global
// parser, or its parser is mounted in index.js ahead of the global one)
// or listed here with the reason it is not. A new large limit that nobody
// registered fails this test instead of silently dying at 100 KB.
const ACCOUNTED = new Set([
    // Mounted in index.js ahead of the global parser: already effective.
    "index.js:'10mb'", // /api/ai-support/chat
    "index.js:'5mb'", // /api/mission/dashboard
    'index.js:require(\'./usage-api\').SNAPSHOT_BODY_LIMIT', // /api/usage/snapshot, 200 KB
    "index.js:'6mb'", // taaze bundle, admin auth ahead of the parser
    "taaze-demo-share.js:'6mb'", // same route's router-side parser
    "scam-records.js:'2mb'", // mounted ahead of the global parser
    "usage-api.js:SNAPSHOT_BODY_LIMIT", // 200 KB, see index.js line above
    // Effective through large-json-body.js (global parser skips the path,
    // route authenticates before its own parser unless noted there).
    'aihankapps-hub-ops.js:MUSE_SCHEDULES_MAX', // 128 KB
    'aihankapps-hub-ops.js:GAP_SCAN_MAX', // 256 KB
    'aihankapps-hub-ops.js:MAC_QUEUE_MAX', // 128 KB
    'aihankapps-hub-ops.js:videoLine.BODY_MAX', // 768 KB
    "aihankapps-hub-finance.js:'2mb'",
    "aihankapps-hub-video-views.js:'256kb'",
    "aihankapps-hub-tasks.js:'120kb'",
    "agent-improvement.js:'256kb'",
    "dot-progress.js:'256kb'",
    // NOT effective, deliberately: PUT /api/bot/file declares 20 MB but the
    // bot secret rides inside the JSON body, so the body cannot be
    // authenticated before it is read. Opening 20 MB to unauthenticated
    // callers to fix that needs its own design (header auth / streaming);
    // until then the 100 KB default stands. See 看板卡 1617.
    "index.js:'20mb'",
]);

function limitKb(expr, source) {
    const literal = /^'(\d+(?:\.\d+)?)(kb|mb)'$/.exec(expr);
    if (literal) return Number(literal[1]) * (literal[2] === 'mb' ? 1024 : 1);
    if (/^\d+$/.test(expr)) return Number(expr) / 1024;
    if (expr.includes('.') || expr.includes('(')) return null; // another file's constant
    const text = new RegExp(expr + "\\s*=\\s*'(\\d+(?:\\.\\d+)?)(kb|mb)'").exec(source);
    if (text) return Number(text[1]) * (text[2] === 'mb' ? 1024 : 1);
    const bytes = new RegExp(expr + '\\s*=\\s*(\\d+)\\s*\\*\\s*1024\\b').exec(source);
    return bytes ? Number(bytes[1]) : null;
}

test('every JSON limit over 100 KB in the backend is accounted for', () => {
    const backend = path.join(__dirname, '../..');
    const found = [];
    const walk = dir => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name === 'public' || entry.name === 'tests') continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.js')) {
                const source = fs.readFileSync(full, 'utf8');
                for (const m of source.matchAll(/express\.json\(\{\s*limit:\s*([^,}]+)/g)) {
                    const expr = m[1].trim();
                    const kb = limitKb(expr, source);
                    // Unresolvable expressions (a constant from another file)
                    // are still recorded so they cannot slip in unreviewed.
                    if (kb === null || kb > 100) found.push(entry.name + ':' + expr);
                }
            }
        }
    };
    walk(backend);
    expect(found.filter(item => !ACCOUNTED.has(item))).toEqual([]);
    // And no stale entries: removing a large limit means removing its line.
    expect([...ACCOUNTED].filter(item => !found.includes(item))).toEqual([]);
});
