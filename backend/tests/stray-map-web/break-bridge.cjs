'use strict';
// Breaks the card bridge in one place at a time and runs tests/jest/stray-map-web-cards.test.js against each
// broken version. Every one of them should make at least one test fail; a version that passes every test
// means the behaviour it breaks is not tested. Run it after changing the bridge or its tests:
//   node backend/tests/stray-map-web/break-bridge.cjs
// The broken copy is written to backend/bridge-mutant.tmp.js and removed when the run ends.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const backend = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(backend, 'aihankapps-stray-map-web.js'), 'utf8');
const temp = path.join(backend, 'bridge-mutant.tmp.js');

const MUTANTS = [
    // what is passed on
    ['the cursor pattern is not anchored at its start', "const ID = /^photo_[a-f0-9]{32}$/;", "const ID = /photo_[a-f0-9]{32}$/;"],
    ['the cursor pattern is not anchored at its end', "const ID = /^photo_[a-f0-9]{32}$/;", "const ID = /^photo_[a-f0-9]{32}/;"],
    ['the cursor pattern takes capitals', "const ID = /^photo_[a-f0-9]{32}$/;", "const ID = /^photo_[a-f0-9]{32}$/i;"],
    ['the type of the answer is not checked', " || !/^application\\/json\\b/i.test(upstream.headers.get('content-type') || '')", ''],
    ['an answer that says it failed is taken', 'body?.success !== true || ', ''],
    ['an empty page after a cursor is passed on', "if (cursor && !body.cards.length) throw problem('expired');", ''],
    ['the kept copy is sent with a cache lifetime', "res.set('Cache-Control', 'no-store');\n        const keys", "res.set('Cache-Control', 'max-age=30');\n        const keys"],
    ['the age header is always zero', "'X-Stray-Map-Age': String(Math.max(0, Math.floor((now() - page.at) / 1000))) });", "'X-Stray-Map-Age': '0' });"],
    ['page tags repeat from one run to the next', "`W/\"${page.bytes.toString(16)}-${boot}-${(++reads).toString(36)}\"`", "`W/\"${page.bytes.toString(16)}-${(++reads).toString(36)}\"`"],
    // a source that stops answering
    ['the wait for the source has no end of its own', 'try { return await Promise.race([readTries(cursor, wait, smaller), gaveUp]); } finally { clearTimeout(timer); }', 'try { return await readTries(cursor, wait, smaller); } finally { clearTimeout(timer); }'],
    ['a request that has had no answer yet is not called off', "            wait.end = () => controller.abort();\n", ''],
    ['the request to the source cannot be called off', " redirect: 'error', signal: controller.signal,", " redirect: 'error',"],
    ['a stalled answer is abandoned but not ended', 'wait.end = () => { controller.abort(); reader.cancel().catch(() => {}); };', 'wait.end = () => { controller.abort(); };'],
    ['an answer that arrives after the limit is left to run', 'if (wait.over) wait.end();', ''],
    ['an answer that is too large is left to run', 'if (size > MAX_BYTES) { tooLarge = true; reader.cancel().catch(() => {}); break; }', 'if (size > MAX_BYTES) { tooLarge = true; break; }'],
    ['an answer that is refused is left to run', 'if (upstream.body) upstream.body.cancel().catch(() => {});', ''],
    ['the wait for the source is two minutes', 'const SOURCE_WAIT_MS = 12000;', 'const SOURCE_WAIT_MS = 120000;'],
    // what is kept
    ['a first page is served past thirty seconds', "if (held && (time - held.at < freshMs || (copy !== null && held.copy === copy))) {", "if (held && (time - held.at < freshMs || !key || (copy !== null && held.copy === copy))) {"],
    ['thirty seconds includes the thirtieth', "if (held && (time - held.at < freshMs || ", "if (held && (time - held.at <= freshMs || "],
    ['a reader\'s own copy is not served past thirty seconds', "if (held && (time - held.at < freshMs || (copy !== null && held.copy === copy))) {", 'if (held && (time - held.at < freshMs)) {'],
    ['a new first page does not start a new copy', "copy: key ? copy : { born: time } };", "copy: key ? copy : ((pages.get('') || {}).copy || { born: time }) };"],
    ['a copy of the list lasts from its last hand-out, not from its first page', '        issued.set(page.next, copy);\n    }', '        copy.born = time; issued.set(page.next, copy);\n    }'],
    ['a copy of the list never ends', 'const alive = (copy, time) => Boolean(copy) && time - copy.born < chainMs;', 'const alive = (copy) => Boolean(copy);'],
    ['a copy of the list lasts five minutes', 'const CHAIN_MS = 120000;', 'const CHAIN_MS = 300000;'],
    ['an older copy takes a cursor back from a newer one', 'if (alive(has, time) && (copy.broken || has.born > copy.born)) return;', ''],
    ['readers who waited are not handed the next cursor', 'if (own) handOut(page, key ? copy : page.copy, now());', "if (own && state === 'miss') handOut(page, key ? copy : page.copy, now());"],
    ['readers answered from the kept copy are not handed the next cursor', 'if (own) handOut(held, key ? copy : held.copy, time);', ''],
    ['readers do not share a read in progress', "let job = pending.get(key), state = 'shared';", "let job = null, state = 'shared';"],
    ['a refreshed page is counted twice', 'if (began === letGo) { drop(key); pages.set(key, page); kept += page.bytes; }', 'if (began === letGo) { pages.set(key, page); kept += page.bytes; }'],
    ['kept pages are not bounded in size', 'for (const key of pages.keys()) { if (kept <= keepBytes) break; drop(key); }', ''],
    ['nothing is let go when its copy is over', "for (const [key, page] of pages) if (!(time - page.at < freshMs || alive(page.copy, time))) drop(key);", ''],
    ['cursors of copies that are over are never forgotten', 'for (const [cursor, copy] of issued) if (!alive(copy, time)) issued.delete(cursor);', ''],
    // failures
    ['a failure is forgotten after one second', 'if (failure && time - failure.at < failedMs)', 'if (failure && time - failure.at < 1000)'],
    ['a failed read is never remembered', "else { failed.delete(key); failed.set(key, { at: time, kind }); }", 'else { failed.delete(key); }'],
    ['remembered failures pile up for ever', 'for (const [key, failure] of failed) { if (time - failure.at < failedMs) break; failed.delete(key); }', ''],
    ['a remembered lost cursor is answered as an outage', 'if (failure && time - failure.at < failedMs) return refuse(res, failure.kind);', "if (failure && time - failure.at < failedMs) return refuse(res, 'unavailable');"],
    ['a busy source is remembered as a failure', "if (kind === 'busy') notice('busy', 'reads of the source are at their limit; requests are being turned away');\n                else {", "if (kind === 'busy') notice('busy', 'reads of the source are at their limit; requests are being turned away');\n                {"],
    // a lost cursor
    ['any failed read ends the copy', "const lost = kind === 'expired' ? issued.get(key) : null;", "const lost = kind !== 'busy' ? issued.get(key) : null;"],
    ['a copy that lost a cursor is not ended', 'lost.broken = true;', ''],
    ['kept pages survive a lost cursor', 'pages.clear(); kept = 0; letGo++;', 'letGo++;'],
    ['a page read while the kept pages were let go is kept', 'if (began === letGo) { drop(key); pages.set(key, page); kept += page.bytes; }', '{ drop(key); pages.set(key, page); kept += page.bytes; }'],
    ['readers of an ended copy are sent to the source', "if (handed && handed.broken) return refuse(res, 'expired');", ''],
    // counting
    ['the allowance saves up without a cap', 'left = Math.min(burst, left + (time - at) * perMinute / 60000); at = time;', 'left = left + (time - at) * perMinute / 60000; at = time;'],
    ['the source allowance is 100 a minute', 'const SOURCE_PER_MINUTE = 80, SOURCE_BURST = 30;', 'const SOURCE_PER_MINUTE = 100, SOURCE_BURST = 30;'],
    ['strangers get 120 a minute', 'const STRANGER_PER_MINUTE = 12, STRANGER_BURST = 4;', 'const STRANGER_PER_MINUTE = 120, STRANGER_BURST = 4;'],
    ['strangers are never turned away', 'if (!own && !strangers()) {', 'if (false) {'],
    ['a stranger pays for joining a read in progress', "if (!job) {\n            if (!own && !strangers()) {", "if (!own && !strangers()) { return refuse(res, 'busy'); }\n        if (!job) {\n            if (false) {"],
    ['every cursor counts as this server\'s own', 'const own = !key || copy !== null;', 'const own = true;'],
    ['a stranger is answered as if on the newest copy of the list', 'const copy = alive(handed, time) ? handed : null;', "const copy = alive(handed, time) ? handed : (pages.get('') || {}).copy || null;"],
    ['a stranger has a page that is too large asked for again in smaller pages', "if (tooLarge) { if (limit === 1 || !smaller) throw problem('unavailable'); continue; }", "if (tooLarge) { if (limit === 1) throw problem('unavailable'); continue; }"],
    ['a try at an oversized page is not counted', "if (!source()) throw problem('busy');", "if (limit === PAGE_LIMIT && !source()) throw problem('busy');"],
    ['one count of requests for all addresses', "windowMs: 60000, max: visitorPerMinute, standardHeaders: true, legacyHeaders: false,", "windowMs: 60000, max: visitorPerMinute, standardHeaders: true, legacyHeaders: false, keyGenerator: () => 'everyone',"],
    ['a line is logged for every refusal', 'if (time - record.at < 60000) return;', ''],
];

const jest = path.join(backend, 'node_modules/jest/bin/jest.js');
const mapper = JSON.stringify({ '^\\.\\./\\.\\./aihankapps-stray-map-web$': '<rootDir>/bridge-mutant.tmp.js' });
const survivors = []; let notApplied = 0;
try {
    for (const [name, find, replace] of MUTANTS) {
        if (source.split(find).length !== 2) { console.log(`  ?? ${name}: the text to change was found ${source.split(find).length - 1} times`); notApplied++; continue; }
        fs.writeFileSync(temp, source.replace(find, replace));
        const run = spawnSync(process.execPath, [jest, '--testPathPattern=tests/jest/stray-map-web-cards', `--moduleNameMapper=${mapper}`, '--silent'], { cwd: backend, encoding: 'utf8', timeout: 240000 });
        const failed = (run.stderr + run.stdout).match(/Tests:\s+(\d+) failed/);
        if (run.status === 0) { survivors.push(name); console.log(`  SURVIVED  ${name}`); }
        else console.log(`  caught    ${name}${failed ? ` (${failed[1]} test${failed[1] === '1' ? '' : 's'})` : ' (run did not finish)'}`);
    }
} finally { fs.rmSync(temp, { force: true }); }
console.log(`\n${MUTANTS.length - notApplied - survivors.length} of ${MUTANTS.length - notApplied} broken versions were caught.${survivors.length ? ` Not caught: ${survivors.join('; ')}.` : ''}${notApplied ? ` ${notApplied} could not be made.` : ''}`);
process.exit(survivors.length || notApplied ? 1 : 0);
