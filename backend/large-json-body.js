'use strict';
// Routes whose own JSON body limit is larger than the global parser's 100 KB
// default (看板卡 1617). The global parser in index.js runs ahead of every
// router, so it refused these bodies at 100 KB and the routes' own limits
// never applied (the daily video-line ingest stopped updating at 120 KB).
//
// The global parser skips exactly these paths; each route then parses with
// its own limit. Auth still comes first wherever the route has it: the hub
// ingest/finance/video-views/tasks routes authenticate before their parser,
// so an unauthenticated caller cannot make the server read a large body.
// The remaining two are bounded by their own 256 KB limit either way.
// Adding a route here is a deliberate act: large-json-body.test.js scans the
// backend for JSON limits over 100 KB and fails on any that is not accounted
// for there.
const LARGE_JSON_BODY_PATHS = [
    // Hub ingest (aihankapps-hub-ops.js): auth, then 768/256/128/128 KB.
    '/api/aihankapps/hub/ops/ingest/video-line',
    '/api/aihankapps/hub/ops/ingest/gap-scan',
    '/api/aihankapps/hub/ops/ingest/muse-schedules',
    '/api/aihankapps/hub/ops/ingest/mac-queue',
    // Hub finance ingest (aihankapps-hub-finance.js): collector auth, then 2 MB.
    '/api/aihankapps/hub/finance/ingest',
    // Hub video views (aihankapps-hub-video-views.js): auth, then 256 KB.
    '/api/aihankapps/hub/video-views',
    // Task board (aihankapps-hub-tasks.js): auth, then 120 KB JSON
    // (attachments are raw bytes and were never affected).
    '/api/aihankapps/hub/tasks',
    // Agent improvement episode (agent-improvement.js): 256 KB; credentials
    // may ride in the body, so the body is read first, bounded at 256 KB.
    '/api/agent-improvement/episode',
    // Dot progress (dot-progress.js): router-wide 256 KB, admin routes behind
    // auth; bounded at 256 KB for everyone else.
    '/api/dot-progress',
];

function isLargeJsonBodyPath(pathname) {
    return typeof pathname === 'string' && LARGE_JSON_BODY_PATHS.some(
        base => pathname === base || pathname.startsWith(base + '/'));
}

// Wrap the global JSON parser so the paths above reach their own parser
// untouched. Everything else keeps the 100 KB default exactly as before.
function skipLargeJsonBodies(parser) {
    return (req, res, next) => (isLargeJsonBodyPath(req.path) ? next() : parser(req, res, next));
}

module.exports = { LARGE_JSON_BODY_PATHS, isLargeJsonBodyPath, skipLargeJsonBodies };
