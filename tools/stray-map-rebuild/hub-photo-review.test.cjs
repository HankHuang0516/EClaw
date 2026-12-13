'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { applyHubPhotoReview, HUB_URL, OLD_PAGES, REPLACEMENTS, PAGE_HEADERS_START, ENTRY_SHA256, PATCHED_ENTRY_SHA256 } = require('./hub-photo-review.cjs');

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
    assert.ok(after.includes('import { randomUUID } from "node:crypto";'));
    assert.ok(after.includes('else if (input.decision === "restore") {'));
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
