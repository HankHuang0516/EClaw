'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { applyReportAdminKey, HEADER, VARIABLE, ROUTES } = require('./report-admin-key.cjs');

// The parts of the App API entry the change touches, written the way the deployed entry writes them, plus two
// limited requests that are not part of a report and must stay limited.
const entry = (fastify = 'fastify', rateLimit = '@fastify/rate-limit') => `import Fastify from "${fastify}";
import rateLimit from "${rateLimit}";
const app = Fastify();
await app.register(rateLimit, {
    max: 1000,
    timeWindow: "1 minute",
    keyGenerator: (request) => \`\${request.ip}:\${String(request.headers["x-device-id"] ?? "anonymous")}\`
});
const z = { uuid: () => null };
const deviceIdSchema = z.uuid();
app.post("/v1/animals", { config: { rateLimit: { max: 12, timeWindow: "1 hour" } } }, async (request, reply) => reply.status(403).send({ error: "terms_acceptance_required" }));
app.post("/v1/animals/:animalId/sightings", { config: { rateLimit: { max: 30, timeWindow: "1 hour" } } }, async (request, reply) => reply.status(403).send({ error: "terms_acceptance_required" }));
app.post("/v1/animals/:animalId/comments", { config: { rateLimit: { max: 30, timeWindow: "1 hour" } } }, async (request, reply) => reply.status(403).send({ error: "terms_acceptance_required" }));
app.post("/v1/uploads", { config: { rateLimit: { max: 30, timeWindow: "1 hour" } } }, async (request, reply) => reply.status(406).send({ error: "multipart_required" }));
app.post("/v1/reports", { config: { rateLimit: { max: 10, timeWindow: "1 hour" } } }, async (request, reply) => reply.status(403).send({ error: "terms_acceptance_required" }));
function timingSafeEqual(a, b) {
    let diff = 0;
    for (let i = 0; i < a.length; i++)
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}
export default app;
`;

test('the key is let past the hourly limits of exactly the three report requests, and nothing else changes', () => {
    const before = entry(), after = applyReportAdminKey(before);
    const changed = after.split('\n').filter(line => !before.split('\n').includes(line));
    for (const [name, line] of ROUTES) assert.ok(after.includes(line.replace('"1 hour" }', '"1 hour", allowList: reportAdminKeyAllowed }')), name);
    assert.equal(changed.filter(line => line.startsWith('app.')).length, 3, changed.join('\n'));
    assert.ok(after.includes('app.post("/v1/animals/:animalId/comments", { config: { rateLimit: { max: 30, timeWindow: "1 hour" } } }'));
    assert.ok(after.includes('app.post("/v1/reports", { config: { rateLimit: { max: 10, timeWindow: "1 hour" } } }'));
    assert.ok(after.indexOf('const reportAdminKeyAllowed') < after.indexOf('const deviceIdSchema'));
    assert.ok(after.includes(`process.env["${VARIABLE}"]`) && after.includes(`request.headers["${HEADER}"]`));
});

test('an entry the change does not recognise is refused instead of being half changed', () => {
    const before = entry();
    assert.throws(() => applyReportAdminKey(applyReportAdminKey(before)), /REPORT_ADMIN_KEY_ALREADY_APPLIED/);
    assert.throws(() => applyReportAdminKey(before.replace('const deviceIdSchema = z.uuid();', '')), /REPORT_ADMIN_KEY_ANCHOR/);
    assert.throws(() => applyReportAdminKey(before.replace('function timingSafeEqual(a, b) {', 'function same(a, b) {')), /REPORT_ADMIN_KEY_COMPARISON/);
    assert.throws(() => applyReportAdminKey(before.replace('max: 12, timeWindow', 'max: 20, timeWindow')), /REPORT_ADMIN_KEY_ROUTE POST \/v1\/animals$/);
    assert.throws(() => applyReportAdminKey(before.replace('app.post("/v1/uploads", ', 'app.put("/v1/uploads", ')), /REPORT_ADMIN_KEY_ROUTE POST \/v1\/uploads/);
    assert.throws(() => applyReportAdminKey(null), TypeError);
});

// With the App API's own server library: STRAY_MAP_API_MODULES names a node_modules folder that has fastify and
// @fastify/rate-limit (the release check image has them in /app/node_modules).
function modules() {
    for (const root of [process.env.STRAY_MAP_API_MODULES, '/app/node_modules'].filter(Boolean)) {
        try {
            return { fastify: require.resolve('fastify', { paths: [root] }), rateLimit: require.resolve('@fastify/rate-limit', { paths: [root] }) };
        } catch (_) { /* try the next */ }
    }
    return null;
}
const found = modules();

async function server(key, patched = true) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-admin-key-'));
    const file = path.join(dir, 'entry.mjs'), text = entry(pathToFileURL(found.fastify).href, pathToFileURL(found.rateLimit).href);
    fs.writeFileSync(file, patched ? applyReportAdminKey(text) : text);
    const saved = process.env[VARIABLE];
    if (key === undefined) delete process.env[VARIABLE]; else process.env[VARIABLE] = key;
    try { return (await import(pathToFileURL(file).href)).default; }
    finally { if (saved === undefined) delete process.env[VARIABLE]; else process.env[VARIABLE] = saved; fs.rmSync(dir, { recursive: true, force: true }); }
}
async function statuses(app, url, times, headers) {
    const out = [];
    for (let i = 0; i < times; i++) out.push((await app.inject({ method: 'POST', url, headers: { 'x-device-id': headers.device, ...headers.extra }, payload: {} })).statusCode);
    return out;
}
const device = () => crypto.randomUUID();
const only = list => [...new Set(list)];   // the distinct answers, in the order they first came
const ANIMAL = '/v1/animals/' + '7'.repeat(8) + '-7777-4777-8777-' + '7'.repeat(12);

test('with the App API server library: the key lifts the report limits, a wrong key or no key does not', { skip: !found && 'fastify and @fastify/rate-limit are not available here' }, async () => {
    const key = crypto.randomBytes(32).toString('base64url'), wrong = key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A');
    const app = await server(key);
    const withKey = { [HEADER]: key };
    try {
        // Without the key the thirteenth record in an hour is refused, as before.
        assert.deepEqual((await statuses(app, '/v1/animals', 13, { device: device() })).slice(-2), [403, 429]);
        // With it, every one reaches the request's own answer (never a limit, never an error).
        assert.deepEqual(only(await statuses(app, '/v1/animals', 40, { device: device(), extra: withKey })), [403]);
        assert.deepEqual(only(await statuses(app, '/v1/uploads', 70, { device: device(), extra: withKey })), [406]);
        assert.deepEqual(only(await statuses(app, ANIMAL + '/sightings', 70, { device: device(), extra: withKey })), [403]);
        // On one device: requests with the key are not counted, and the key still works once the hour is used up.
        const shared = device();
        assert.deepEqual(only(await statuses(app, '/v1/animals', 20, { device: shared, extra: withKey })), [403]);
        assert.deepEqual(only(await statuses(app, '/v1/animals', 12, { device: shared })), [403]);
        assert.deepEqual(await statuses(app, '/v1/animals', 1, { device: shared }), [429]);
        assert.deepEqual(only(await statuses(app, '/v1/animals', 5, { device: shared, extra: withKey })), [403]);
        assert.deepEqual(await statuses(app, '/v1/animals', 1, { device: shared }), [429]);
        // A wrong key, a longer or shorter one, or the header twice counts like no key.
        for (const extra of [{ [HEADER]: wrong }, { [HEADER]: key + 'x' }, { [HEADER]: key.slice(1) }, { [HEADER]: [key, key] }]) {
            assert.equal((await statuses(app, '/v1/animals', 13, { device: device(), extra })).at(-1), 429, JSON.stringify(Object.keys(extra)));
        }
        assert.equal((await statuses(app, '/v1/uploads', 31, { device: device() })).at(-1), 429);
        assert.equal((await statuses(app, ANIMAL + '/sightings', 31, { device: device() })).at(-1), 429);
        // Requests that are not part of a report keep their limits even with the key.
        assert.equal((await statuses(app, ANIMAL + '/comments', 31, { device: device(), extra: withKey })).at(-1), 429);
        assert.equal((await statuses(app, '/v1/reports', 11, { device: device(), extra: withKey })).at(-1), 429);
    } finally { await app.close(); }
    // Over a real connection, the header sent twice arrives as one joined value and counts like no key.
    const wire = await server(key);
    try {
        await wire.listen({ port: 0, host: '127.0.0.1' });
        const one = device(), answers = [];
        const twice = () => new Promise((resolve, reject) => {
            const request = http.request({ port: wire.server.address().port, host: '127.0.0.1', method: 'POST', path: '/v1/animals' }, response => { response.resume(); resolve(response.statusCode); });
            request.setHeader('x-device-id', one);
            request.setHeader(HEADER, [key, key]);   // two header lines
            request.on('error', reject);
            request.end();
        });
        for (let i = 0; i < 13; i++) answers.push(await twice());
        assert.deepEqual(answers.slice(-2), [403, 429]);
    } finally { await wire.close(); }
    // Without the variable, or with one too short to be a key, the header does nothing.
    for (const configured of [undefined, '', 'short-key']) {
        const plain = await server(configured);
        try {
            assert.equal((await statuses(plain, '/v1/animals', 13, { device: device(), extra: { [HEADER]: configured || key } })).at(-1), 429, String(configured));
        } finally { await plain.close(); }
    }
});

test('before the change the key made no difference (the check above fails on the old entry)', { skip: !found && 'fastify and @fastify/rate-limit are not available here' }, async () => {
    const key = crypto.randomBytes(32).toString('base64url'), app = await server(key, false);
    try {
        assert.equal((await statuses(app, '/v1/animals', 13, { device: device(), extra: { [HEADER]: key } })).at(-1), 429);
    } finally { await app.close(); }
});
