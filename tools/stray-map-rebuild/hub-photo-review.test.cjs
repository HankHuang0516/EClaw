'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { applyHubPhotoReview, hubGuard, HUB_URL, HUB_REVIEW_PUBLIC_KEY, OLD_PAGES, REPLACEMENTS, PAGE_HEADERS_START, ENTRY_SHA256, PATCHED_ENTRY_SHA256 } = require('./hub-photo-review.cjs');

// An entry with every part the change touches, written the way the deployed entry writes them, between lines it must
// leave alone.
const oldPages = [
    PAGE_HEADERS_START,
    '    return reply',
    '        .header("content-type", contentType);',
    '}',
    ...OLD_PAGES.map(page => `app.get("${page}", async (_request, reply) => adminPageHeaders(reply, "text/plain").send(page));`),
].join('\n');
const entry = () => ['import Fastify from "fastify";', 'const keep = 1;', oldPages, 'app.get("/privacy", async () => "privacy");',
    ...REPLACEMENTS.map(([, from]) => from + '// unchanged line'), 'export default app;', ''].join('\n');

test('the change turns the entry into the hub one, and every other line stays as it was', () => {
    const before = entry(), after = applyHubPhotoReview(before);
    for (const line of ['import Fastify from "fastify";', 'const keep = 1;', 'app.get("/privacy", async () => "privacy");', 'export default app;'])
        assert.equal(after.split('\n').filter(l => l === line).length, 1, line);
    for (const [name, from, to] of REPLACEMENTS) {
        if (!to.includes(from)) assert.equal(after.includes(from), false, `${name}: the old text is gone`);
        assert.ok(after.includes(to), `${name}: the new text is there`);
    }
    assert.equal(after.includes('adminPageHeaders'), false);
    assert.equal(after.includes('adminPhotos') || after.includes('adminReports'), false);
    assert.ok(after.includes(`const REVIEW_HUB_URL = "${HUB_URL}";`));
    assert.ok(after.includes('for (const oldPage of ["/admin/photos", "/admin/reports"])'));
    assert.ok(after.includes('import { createHash, createPublicKey, randomUUID, verify as verifySignature } from "node:crypto";'));
    assert.ok(after.includes('else if (input.decision === "restore") {'));
    assert.equal(after.split(`Buffer.from("${HUB_REVIEW_PUBLIC_KEY}", "base64url")`).length, 2);
});

// The admin check as the deployed entry has it after the part the change replaces, run on its own.
const GUARD_REST = [
    '        reply.status(503).send({ error: "admin_disabled" });',
    '        return false;',
    '    }',
    '    const provided = String(request.headers["x-admin-token"] ?? "");',
    '    if (!provided || provided.length !== adminToken.length || !timingSafeEqual(provided, adminToken)) {',
    '        reply.status(401).send({ error: "admin_unauthorized" });',
    '        return false;',
    '    }',
    '    return true;',
    '}',
    'function timingSafeEqual(a, b) {',
    '    let diff = 0;',
    '    for (let i = 0; i < a.length; i++)',
    '        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);',
    '    return diff === 0;',
    '}',
].join('\n');
// Made by the hub's own code (backend/aihankapps-hub-stray-map-review.js) from a test secret; the same example is in
// backend/tests/jest/aihankapps-hub-stray-map-review.test.js, so the two sides cannot drift apart.
const VECTOR = {
    publicKey: 'uoq2NZW97t_7KnzT8MQ9pxxsSdRctr3rwDtKy8QsFUA', now: Date.UTC(2026, 11, 13, 6, 0, 0), expires: 1797141660,
    readUrl: '/v1/admin/photos?status=rejected&limit=50&offset=0&attached=any',
    read: 'v1.1797141660.AAAAAAAAAAAAAAAAAAAAAA.q2fkcnBklGXHIisMtORLMvs2eCVHmbKy2-jF_QVWNspAqxwgWaD6wXWBdU52pmtaCbPp7B8wMjRrksSPC3r2Aw',
    decideUrl: '/v1/admin/photos/00000000-0000-4000-8000-000000000001/decision',
    decide: 'v1.1797141660.BBBBBBBBBBBBBBBBBBBBBB.vDPCyvcZKUVKwQEpei1CTqZPUjjDnjBfEZzjpiyob8JXGUma6RGZxumO0rXqNrODHAFhGmyyqzBRTjeTQoW9AA',
};
function admin(publicKey, { token = 'admin-token-for-tests', now = VECTOR.now } = {}) {
    return new Function('createHash', 'createPublicKey', 'verifySignature', 'process', 'Date', hubGuard(publicKey) + GUARD_REST + '\nreturn requireAdmin;')(
        crypto.createHash, crypto.createPublicKey, crypto.verify, { env: token === null ? {} : { ADMIN_TOKEN: token } }, { now: () => now });
}
function ask(requireAdmin, { method = 'GET', url, headers = {}, body }) {
    const sent = {};
    const ok = requireAdmin({ method, url, headers, body }, { status(code) { sent.status = code; return { send(payload) { sent.body = payload; } }; } });
    return { ok, ...sent };
}
const refused = { ok: false, status: 401, body: { error: 'admin_unauthorized' } };

test('the hub signature is taken once, only for the method, address and body the hub signed', () => {
    const requireAdmin = admin(VECTOR.publicKey);
    const read = { url: VECTOR.readUrl, headers: { 'x-hub-signature': VECTOR.read } };
    const decide = { method: 'POST', url: VECTOR.decideUrl, headers: { 'x-hub-signature': VECTOR.decide }, body: { decision: 'restore', note: '是貓' } };
    for (const other of [{ ...read, method: 'POST' }, { ...read, url: read.url.replace('rejected', 'approved') }, { ...read, body: {} },
        { ...decide, body: { decision: 'approve' } }, { ...decide, body: { decision: 'restore', note: '是狗' } }, { ...decide, url: decide.url.replace('001/', '002/') }]) {
        assert.deepEqual(ask(requireAdmin, other), refused);
    }
    assert.deepEqual(ask(requireAdmin, read), { ok: true });
    assert.deepEqual(ask(requireAdmin, decide), { ok: true });
    assert.deepEqual(ask(requireAdmin, read), refused);
    assert.deepEqual(ask(requireAdmin, decide), refused);
});

test('a hub signature holds until its expiry, at most two minutes ahead; a broken one or one by another key is refused', () => {
    const read = { url: VECTOR.readUrl, headers: { 'x-hub-signature': VECTOR.read } };
    for (const [seconds, ok] of [[VECTOR.expires + 1, false], [VECTOR.expires, true], [VECTOR.expires - 120, true], [VECTOR.expires - 121, false]])
        assert.equal(ask(admin(VECTOR.publicKey, { now: seconds * 1000 }), read).ok, ok, String(seconds));
    const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
    assert.deepEqual(ask(admin(other), read), refused);
    for (const header of ['', 'v1', 'v2' + VECTOR.read.slice(2), VECTOR.read + 'A', VECTOR.read + ', ' + VECTOR.read, VECTOR.read.replace('.AAAA', '.AAA')])
        assert.deepEqual(ask(admin(VECTOR.publicKey), { ...read, headers: { 'x-hub-signature': header } }), refused, header);
});

test('without the hub signature the token works as before; the hub needs no token, and a bad signature is never tried as one', () => {
    const requireAdmin = admin(VECTOR.publicKey);
    assert.deepEqual(ask(requireAdmin, { url: '/v1/admin/reports', headers: { 'x-admin-token': 'admin-token-for-tests' } }), { ok: true });
    assert.deepEqual(ask(requireAdmin, { url: '/v1/admin/reports', headers: { 'x-admin-token': 'admin-token-for-test5' } }), refused);
    assert.deepEqual(ask(requireAdmin, { url: '/v1/admin/reports' }), refused);
    assert.deepEqual(ask(requireAdmin, { url: '/v1/admin/reports', headers: { 'x-admin-token': 'admin-token-for-tests', 'x-hub-signature': 'v1.0.x.y' } }), refused);
    const noToken = admin(VECTOR.publicKey, { token: null });
    assert.deepEqual(ask(noToken, { url: '/v1/admin/reports', headers: { 'x-admin-token': 'anything' } }), { ok: false, status: 503, body: { error: 'admin_disabled' } });
    assert.deepEqual(ask(noToken, { url: VECTOR.readUrl, headers: { 'x-hub-signature': VECTOR.read } }), { ok: true });
});

test('a test entry differs from the release one only in the public key it holds', () => {
    const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
    const release = applyHubPhotoReview(entry()).split('\n'), test = applyHubPhotoReview(entry(), { hubPublicKey: other }).split('\n');
    const differ = release.flatMap((line, i) => (line === test[i] ? [] : [i]));
    assert.equal(release.length, test.length);
    assert.equal(differ.length, 1);
    assert.ok(release[differ[0]].includes(HUB_REVIEW_PUBLIC_KEY) && test[differ[0]].includes(other));
    for (const bad of ['', 'short', HUB_REVIEW_PUBLIC_KEY + 'A', HUB_REVIEW_PUBLIC_KEY.slice(0, -1) + '!', 5])
        assert.throws(() => applyHubPhotoReview(entry(), { hubPublicKey: bad }), /HUB_PHOTO_REVIEW_PUBLIC_KEY/);
});

test('the old page addresses send the browser to the hub, and their files are not served', async () => {
    const after = applyHubPhotoReview(entry());
    const routes = new Map();
    const reply = () => {
        const sent = { headers: {} };
        const self = { code(c) { sent.code = c; return self; }, header(k, v) { sent.headers[k] = v; return self; }, send() { return sent; } };
        return self;
    };
    const app = { get(path, handler) { routes.set(path, handler); } };
    const block = after.slice(after.indexOf('const REVIEW_HUB_URL'), after.indexOf('app.get("/privacy"'));
    new Function('app', block)(app);
    assert.deepEqual([...routes.keys()], ['/admin/photos', '/admin/reports']);
    for (const handler of routes.values()) {
        const sent = await handler({}, reply());
        assert.equal(sent.code, 302);
        assert.equal(sent.headers.location, HUB_URL);
        assert.equal(sent.headers['cache-control'], 'no-store');
    }
});

test('an entry it does not recognise is refused, and so is one that already has it', () => {
    assert.throws(() => applyHubPhotoReview(applyHubPhotoReview(entry())), /HUB_PHOTO_REVIEW_ALREADY_APPLIED/);
    for (const [name, from] of REPLACEMENTS) {
        assert.throws(() => applyHubPhotoReview(entry().replace(from, '')), new RegExp(`HUB_PHOTO_REVIEW_ANCHOR ${name}`), name);
        assert.throws(() => applyHubPhotoReview(entry().replace(from, from + from)), new RegExp(`HUB_PHOTO_REVIEW_ANCHOR ${name}`), name);
    }
    assert.throws(() => applyHubPhotoReview(entry().replace(PAGE_HEADERS_START, 'function otherHeaders() {')), /HUB_PHOTO_REVIEW_OLD_PAGES/);
    assert.throws(() => applyHubPhotoReview(entry().replace('app.get("/admin/reports/app.js"', 'app.get("/admin/other.js"')), /HUB_PHOTO_REVIEW_OLD_PAGE \/admin\/reports\/app.js/);
    assert.throws(() => applyHubPhotoReview('import { createHash } from "node:crypto";\n' + entry()), /HUB_PHOTO_REVIEW_CRYPTO_IMPORT/);
    for (const name of ['createHash', 'createPublicKey', 'verifySignature', 'HUB_REVIEW_KEY', 'hubReviewTaken', 'hubSigned'])
        assert.throws(() => applyHubPhotoReview(`const ${name} = 1;\n` + entry()), new RegExp(`HUB_PHOTO_REVIEW_NAME_TAKEN ${name}$`), name);
    assert.throws(() => applyHubPhotoReview(entry() + 'const header = "x-hub-signature";\n'), /HUB_PHOTO_REVIEW_ALREADY_APPLIED/);
    assert.throws(() => applyHubPhotoReview(null), TypeError);
});

test('the Linux build makes its entry with the change, after the report admin key', () => {
    const build = fs.readFileSync(require.resolve('./linux-build.cjs'), 'utf8');
    assert.ok(build.includes("const {applyHubPhotoReview}=require('./hub-photo-review.cjs');"));
    assert.equal(build.split('applyHubPhotoReview(applyReportAdminKey(').length, 2);
});

test('the deployed entry turns into the one the release carries', { skip: !process.env.STRAY_MAP_DEPLOYED_ENTRY }, () => {
    const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
    const deployed = fs.readFileSync(process.env.STRAY_MAP_DEPLOYED_ENTRY);
    assert.equal(sha256(deployed), ENTRY_SHA256);
    assert.equal(sha256(Buffer.from(applyHubPhotoReview(deployed.toString('utf8')), 'utf8')), PATCHED_ENTRY_SHA256);
});
