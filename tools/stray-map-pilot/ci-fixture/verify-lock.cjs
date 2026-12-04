'use strict';
// Fail closed before downloading/executing dependency code. An agent or
// reviewer must also verify the actual committed transitive lock.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const expected = { '@fastify/rate-limit':'10.3.0', fastify:'5.12.1', pg:'8.23.0', sharp:'0.35.4' };
const manifest = JSON.parse(fs.readFileSync('/app/package.json','utf8'));
const lock = JSON.parse(fs.readFileSync('/app/package-lock.json','utf8'));
assert.deepEqual(Object.keys(manifest).sort(),['dependencies','name','private','version']);
assert.deepEqual(manifest.dependencies,expected);
assert.equal(manifest.name,'stray-map-synthetic-facility-ci');
assert.equal(manifest.version,'1.0.0');
assert.equal(manifest.private,true);
assert.equal(manifest.scripts,undefined);
assert.equal(lock.lockfileVersion,3);
assert.deepEqual(lock.packages?.['']?.dependencies,expected);
for (const [name,version] of Object.entries(expected)) assert.equal(lock.packages[`node_modules/${name}`]?.version,version);
for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path) continue;
    assert.match(path,/^node_modules\/(?:@?[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/);
    assert.equal(entry.link,undefined);
    assert.match(entry.version,/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/);
    assert.match(entry.integrity,/^sha512-[A-Za-z0-9+/]+=*$/);
    const url = new URL(entry.resolved);
    assert.equal(url.origin,'https://registry.npmjs.org');
    assert.equal(url.username,''); assert.equal(url.password,''); assert.equal(url.search,''); assert.equal(url.hash,'');
    assert.ok(url.pathname.endsWith('.tgz'));
}
console.log('FIXTURE_LOCK_POLICY_VALID');
