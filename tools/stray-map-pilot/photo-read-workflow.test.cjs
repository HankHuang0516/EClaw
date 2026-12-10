'use strict';
// Execute the actual workflow script with synthetic GitHub OIDC and HTTP replies.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/stray-map-dot-photo-read.yml'), 'utf8');
const match = /node --input-type=module <<'NODE'\n([\s\S]*?)\n\s+NODE/.exec(workflow);
assert.ok(match, 'expected one embedded workflow script');
const script = match[1].split('\n').map(line => line.replace(/^          /, '')).join('\n');
const id = 'photo_' + 'a'.repeat(32);
const baseReceipt = { id, status: 'PUBLISHED', publicVisible: true,
    submittedAt: '2026-12-04T09:10:30.000Z', visibleUntil: '2026-12-04T10:10:30.000Z',
    photoStorage: { provider: 'flickr', status: 'STORED' }, privateField: 'DO_NOT_PRINT' };

function run(mode, receipt = baseReceipt, ref = 'refs/heads/dot-photo-read/v1/' + 'a'.repeat(32)) {
    const fake = `{
      const mode = ${JSON.stringify(mode)}, receipt = ${JSON.stringify(receipt)};
      const claims = { event_name: 'create', ref: process.env.GITHUB_REF, workflow_sha: process.env.GITHUB_SHA };
      const token = 'fake.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fake';
      globalThis.fetch = async (input, options = {}) => {
        const u = new URL(input), route = u.pathname;
        const reply = (body, status = 200) => new Response(JSON.stringify(body), {status});
        if (u.hostname === 'oidc.example.test') return reply({value: token});
        if (u.hostname !== 'api-production-8bc1.up.railway.app' || options.redirect !== 'error') throw Error('UNEXPECTED_REQUEST');
        if (route.endsWith('/photo-status')) return reply({success:true});
        if (route.endsWith('/open')) return reply({}, 403);
        if (route.endsWith('/photo-stats')) return reply({success:true,received:1,flickrStored:1,flickrPending:0,flickrUncertain:0,flickrUntracked:0,visible:1,withdrawn:0});
        if (route.endsWith('/photo-receipts/' + ${JSON.stringify(id)})) {
          if (mode === 'missing') return reply({},404);
          if (mode === 'denied') return reply({},403);
          return reply({success:true,receipt});
        }
        throw Error('UNEXPECTED_REQUEST');
      };
    }\n`;
    return spawnSync(process.execPath, ['--input-type=module', '-e', fake + script], {
        encoding: 'utf8', timeout: 15000, env: { PATH: process.env.PATH,
            ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/token', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'fake',
            GITHUB_REF: ref, GITHUB_SHA: 'b'.repeat(40) }
    });
}

test('existing read identity reports a missing random receipt without failing the probe', () => {
    const r = run('missing');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /PHOTO_RECEIPT_CHECK \{"exists":false\}/);
    assert.match(r.stdout, /PHOTO_READ_FRESH_EXECUTION read=200 write=403/);
});

test('matching receipt yields bounded metadata and omits unrelated fields', () => {
    const r = run('found');
    assert.equal(r.status, 0, r.stderr);
    const line = r.stdout.split('\n').find(x => x.startsWith('PHOTO_RECEIPT_CHECK '));
    assert.deepEqual(JSON.parse(line.slice('PHOTO_RECEIPT_CHECK '.length)), {
        exists: true, status: 'PUBLISHED', publicVisible: true, submittedAt: baseReceipt.submittedAt,
        visibleUntil: baseReceipt.visibleUntil, photoStorage: 'STORED'
    });
    assert.doesNotMatch(r.stdout, /DO_NOT_PRINT/);
});

test('withdrawn storage is represented without claiming public visibility', () => {
    const r = run('found', { ...baseReceipt, status: 'WITHDRAWN', publicVisible: false,
        photoStorage: {provider:'flickr',status:'WITHDRAWN'} });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /"status":"WITHDRAWN","publicVisible":false/);
});

test('mismatched and inconsistent receipts fail closed', () => {
    for (const receipt of [{...baseReceipt, id:'photo_'+'b'.repeat(32)},
        {...baseReceipt, publicVisible:false}, {...baseReceipt, submittedAt:'invalid'},
        {...baseReceipt, photoStorage:{provider:'unknown',status:'STORED'}}]) {
        const r = run('found', receipt);
        assert.notEqual(r.status, 0);
        assert.match(r.stderr, /PHOTO_RECEIPT_INVALID/);
        assert.doesNotMatch(r.stdout, /PHOTO_RECEIPT_CHECK/);
    }
});

test('receipt authorization errors and malformed branches do not report success', () => {
    const denied = run('denied');
    assert.notEqual(denied.status, 0);
    assert.match(denied.stderr, /PHOTO_RECEIPT_UNAVAILABLE/);
    const malformed = run('missing', baseReceipt, 'refs/heads/dot-photo-read/v1/not-an-id');
    assert.notEqual(malformed.status, 0);
    assert.match(malformed.stderr, /PHOTO_READ_REF_INVALID/);
});
