'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const hold = require('./photo-safety-hold.cjs');

const sha = text => createHash('sha256').update(text).digest('hex');

// The parts of the compiled modules the change touches, written the way apps/api/dist writes them. The model, the image
// reading and the database work around them are left out: the queue's helpers only record what they were asked to do.
const safety = `export const PHOTO_SAFETY_MODEL = "nsfwjs-mobilenet-v2-4.4.0";
function emptyScores() {
    return { drawing: 0, hentai: 0, neutral: 0, porn: 0, sexy: 0 };
}
export function decidePhotoSafety(predictions) {
    const scores = emptyScores();
    for (const prediction of predictions) {
        const key = prediction.className.toLowerCase();
        scores[key] = Math.max(0, Math.min(1, prediction.probability));
    }
    const explicit = scores.porn >= 0.75
        || scores.hentai >= 0.75
        || scores.porn + scores.hentai >= 0.85
        || scores.sexy >= 0.92;
    return {
        decision: explicit ? "reject" : "approve",
        reason: explicit ? "adult_or_sexual_content" : "safe_image",
        scores,
        model: PHOTO_SAFETY_MODEL
    };
}
export async function inspectPhotoSafety() { throw new Error("not in this test"); }
`;
const queue = `import { transaction } from "./db.js";
import { inspectPhotoSafety } from "./photoSafety.js";
export const done = [];
let waiting = [];
export function claimable(rows) { waiting = rows; }
async function claimPhotoReviews() { const rows = waiting; waiting = []; return rows; }
async function prepareLegacyPhotoReviews() { return 0; }
async function completeApproval(photo) { done.push(["approve", photo.id]); }
async function completeRejection(photo) { done.push(["reject", photo.id]); }
async function retryOrReject(photo, error) { done.push(["retry", photo.id, error.message]); }
export async function processPhotoReviewQueue() {
    let rows = await claimPhotoReviews();
    if (!rows.length && await prepareLegacyPhotoReviews())
        rows = await claimPhotoReviews();
    const outcome = { claimed: rows.length, approved: 0, rejected: 0, retried: 0 };
    for (const photo of rows) {
        try {
            if (photo.auto_moderation_decision === "approve") {
                await completeApproval(photo);
                outcome.approved += 1;
            }
            else {
                await completeRejection(photo);
                outcome.rejected += 1;
            }
        }
        catch (error) {
            await retryOrReject(photo, error);
            if (photo.auto_moderation_attempts >= 5)
                outcome.rejected += 1;
            else
                outcome.retried += 1;
        }
    }
    return outcome;
}
`;
// The database: every statement is recorded; updated decides whether the conditional update found the photo pending.
const db = `export const statements = [];
export const state = { updated: 1, fail: null };
export async function transaction(work) {
    if (state.fail) throw new Error(state.fail);
    return work({ async query(sql, values) { statements.push({ sql, values }); return { rowCount: /^UPDATE/.test(sql) ? state.updated : 1 }; } });
}
`;

async function load(name, files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `photo-hold-${name}-`));
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
    const modules = {};
    for (const file of Object.keys(files)) modules[file] = await import(pathToFileURL(path.join(dir, file)).href);
    fs.rmSync(dir, { recursive: true, force: true });
    return modules;
}

let before, after;
test.before(async () => {
    before = await load('before', { 'db.js': db, 'photoSafety.js': safety, 'queue.mjs': queue });
    after = await load('after', { 'db.js': db, 'photoSafety.js': hold.applyPhotoSafetyHold(safety), 'queue.mjs': hold.applyPhotoReviewHold(queue) });
});

const scores = s => Object.entries(s).map(([className, probability]) => ({ className: className[0].toUpperCase() + className.slice(1), probability }));

test('every photo keeps its decision; only the reason of the unsure ones changes', () => {
    const fine = Array.from({ length: 101 }, (_, i) => i / 100);
    const some = [0, 0.1, 0.2, 0.25, 0.3, 0.36, 0.4, 0.47, 0.5, 0.74, 0.75, 0.8, 0.9, 0.94, 0.95, 0.96, 1];
    let unsure = 0, certain = 0, safe = 0;
    for (const porn of fine) for (const hentai of some) for (const sexy of fine) {
        if (porn + hentai + sexy > 1.0001) continue;
        const input = scores({ porn, hentai, sexy, neutral: Math.max(0, 1 - porn - hentai - sexy) });
        const old = before['photoSafety.js'].decidePhotoSafety(input), now = after['photoSafety.js'].decidePhotoSafety(input);
        assert.equal(now.decision, old.decision, JSON.stringify({ porn, hentai, sexy }));
        assert.deepEqual(now.scores, old.scores);
        assert.equal(now.model, old.model);
        const sure = porn >= 0.95 || hentai >= 0.95 || porn + hentai >= 0.97 || sexy >= 0.98;
        if (old.decision === 'approve') { assert.equal(now.reason, 'safe_image'); safe++; }
        else if (sure) { assert.equal(now.reason, 'adult_or_sexual_content'); certain++; }
        else { assert.equal(now.reason, hold.HOLD_REASON); unsure++; }
    }
    assert.ok(unsure > 500 && certain > 100 && safe > 1000, JSON.stringify({ unsure, certain, safe }));
});

test('the scores seen on 12/13 decide as asked', () => {
    const decide = s => after['photoSafety.js'].decidePhotoSafety(scores(s));
    const reason = s => { const v = decide(s); return v.decision + ' ' + v.reason; };
    // Pet photos turned down that day scored porn 0.75 to 0.968: under 0.95 they now wait for a person.
    assert.equal(reason({ porn: 0.78, neutral: 0.2 }), 'reject adult_content_uncertain');
    assert.equal(reason({ porn: 0.9499, neutral: 0.05 }), 'reject adult_content_uncertain');
    assert.equal(reason({ porn: 0.5, hentai: 0.36, neutral: 0.14 }), 'reject adult_content_uncertain');
    assert.equal(reason({ sexy: 0.93, neutral: 0.07 }), 'reject adult_content_uncertain');
    // Near-certain ones are still turned down by themselves.
    assert.equal(reason({ porn: 0.95, neutral: 0.05 }), 'reject adult_or_sexual_content');
    assert.equal(reason({ porn: 0.968, neutral: 0.032 }), 'reject adult_or_sexual_content');
    assert.equal(reason({ hentai: 0.96, neutral: 0.04 }), 'reject adult_or_sexual_content');
    assert.equal(reason({ porn: 0.5, hentai: 0.47, neutral: 0.03 }), 'reject adult_or_sexual_content');
    assert.equal(reason({ sexy: 0.985, neutral: 0.015 }), 'reject adult_or_sexual_content');
    // What was approved before is approved the same way.
    assert.equal(reason({ porn: 0.74, neutral: 0.26 }), 'approve safe_image');
    assert.equal(reason({ sexy: 0.91, neutral: 0.09 }), 'approve safe_image');
    assert.equal(after['photoSafety.js'].PHOTO_HOLD_REASON, hold.HOLD_REASON);
});

const photo = (id, decision, reason) => ({ id, auto_moderation_decision: decision, auto_moderation_reason: reason, auto_moderation_model: 'nsfwjs-mobilenet-v2-4.4.0', owner_device_id: 'device-' + id, auto_moderation_attempts: 1 });
const rows = () => [photo('a', 'approve', 'safe_image'), photo('b', 'reject', 'adult_or_sexual_content'), photo('c', 'reject', hold.HOLD_REASON)];

test('the queue leaves an unsure photo pending, marks it reviewed and records a hold', async () => {
    const q = after['queue.mjs'], d = after['db.js'];
    q.done.length = 0; d.statements.length = 0; d.state.updated = 1; d.state.fail = null;
    q.claimable(rows());
    assert.deepEqual(await q.processPhotoReviewQueue(), { claimed: 3, approved: 1, rejected: 1, retried: 0, held: 1 });
    assert.deepEqual(q.done, [['approve', 'a'], ['reject', 'b']]);
    assert.equal(d.statements.length, 2);
    const [update, audit] = d.statements;
    assert.match(update.sql, /^UPDATE photos\s+SET auto_moderation_completed_at=now\(\), auto_moderation_claimed_at=NULL, auto_moderation_last_error=NULL\s+WHERE id=\$1 AND moderation_status='pending' AND hidden_at IS NULL/);
    assert.doesNotMatch(update.sql, /moderation_status='(approved|rejected)'|hidden_at=now|removal_source|deletion_jobs/);
    assert.deepEqual(update.values, ['c']);
    assert.match(audit.sql, /INSERT INTO admin_audit_log .*VALUES \(\$1,'hold','photo',\$2,\$3,\$4\)/s);
    assert.deepEqual(audit.values, ['auto:nsfwjs-mobilenet-v2-4.4.0', 'c', 'device-c', hold.HOLD_REASON]);
});

test('a photo a person already decided is left alone, and a failed hold is tried again', async () => {
    const q = after['queue.mjs'], d = after['db.js'];
    q.done.length = 0; d.statements.length = 0; d.state.updated = 0; d.state.fail = null;
    q.claimable([photo('c', 'reject', hold.HOLD_REASON)]);
    assert.deepEqual(await q.processPhotoReviewQueue(), { claimed: 1, approved: 0, rejected: 0, retried: 0, held: 1 });
    assert.equal(d.statements.length, 1, 'no audit entry when the photo was no longer pending');
    d.statements.length = 0; d.state.fail = 'database unavailable';
    q.claimable([photo('c', 'reject', hold.HOLD_REASON)]);
    assert.deepEqual(await q.processPhotoReviewQueue(), { claimed: 1, approved: 0, rejected: 0, retried: 1, held: 0 });
    assert.deepEqual(q.done, [['retry', 'c', 'database unavailable']]);
    d.state.fail = null;
});

test('a queue from before the change still turns an unsure photo down, so going back never publishes one', async () => {
    const q = before['queue.mjs'];
    q.done.length = 0;
    q.claimable(rows());
    assert.deepEqual(await q.processPhotoReviewQueue(), { claimed: 3, approved: 1, rejected: 2, retried: 0 });
    assert.deepEqual(q.done, [['approve', 'a'], ['reject', 'b'], ['reject', 'c']]);
});

test('modules it does not recognise, or already changed, are refused', () => {
    assert.throws(() => hold.applyPhotoSafetyHold(hold.applyPhotoSafetyHold(safety)), /PHOTO_SAFETY_HOLD_ALREADY_APPLIED/);
    assert.throws(() => hold.applyPhotoReviewHold(hold.applyPhotoReviewHold(queue)), /PHOTO_REVIEW_HOLD_ALREADY_APPLIED/);
    assert.throws(() => hold.applyPhotoSafetyHold(safety.replace('|| scores.sexy >= 0.92;', '|| scores.sexy >= 0.9;')), /PHOTO_SAFETY_HOLD_ANCHOR certain only/);
    assert.throws(() => hold.applyPhotoReviewHold(queue.replace('retried: 0 };', 'retried: 0, skipped: 0 };')), /PHOTO_REVIEW_HOLD_ANCHOR route/);
    assert.throws(() => hold.applyPhotoReviewHold(queue + 'function holdForReview() {}\n'), /PHOTO_REVIEW_HOLD_NAME_TAKEN holdForReview/);
    assert.throws(() => hold.applyPhotoSafetyHold(safety + 'const certain = 1;\n'), /PHOTO_SAFETY_HOLD_NAME_TAKEN certain/);
    assert.throws(() => hold.applyPhotoSafetyHold(null), TypeError);
});

test('the thresholds in the code are the ones described', () => {
    const changed = hold.applyPhotoSafetyHold(safety);
    for (const [key, value] of Object.entries(hold.TURNED_DOWN)) assert.ok(changed.includes(`${value}`), key);
    for (const key of Object.keys(hold.UNSURE)) assert.ok(hold.TURNED_DOWN[key] > hold.UNSURE[key], key);
    assert.ok(changed.includes(`scores.porn >= ${hold.UNSURE.porn}`) && changed.includes(`scores.sexy >= ${hold.UNSURE.sexy};`));
});

test('linux-build applies both changes and checks what it starts from and makes', () => {
    const build = fs.readFileSync(path.join(__dirname, 'linux-build.cjs'), 'utf8');
    assert.match(build, /require\('\.\/photo-safety-hold\.cjs'\)/);
    for (const name of ['applyPhotoSafetyHold', 'applyPhotoReviewHold', 'COMPILED_PHOTO_SAFETY_SHA256', 'PATCHED_PHOTO_SAFETY_SHA256',
        'COMPILED_PHOTO_REVIEW_QUEUE_SHA256', 'PATCHED_PHOTO_REVIEW_QUEUE_SHA256']) assert.ok(build.split(name).length >= 3, name);
});

// With STRAY_MAP_COMPILED_DIST set to a release's apps/api/dist, the real compiled modules are checked too.
test('the deployed compiled modules turn into the expected ones', { skip: !process.env.STRAY_MAP_COMPILED_DIST }, () => {
    const dir = process.env.STRAY_MAP_COMPILED_DIST;
    const s = fs.readFileSync(path.join(dir, 'photoSafety.js'), 'utf8'), q = fs.readFileSync(path.join(dir, 'photoReviewQueue.js'), 'utf8');
    assert.equal(sha(s), hold.COMPILED_PHOTO_SAFETY_SHA256);
    assert.equal(sha(q), hold.COMPILED_PHOTO_REVIEW_QUEUE_SHA256);
    assert.equal(sha(hold.applyPhotoSafetyHold(s)), hold.PATCHED_PHOTO_SAFETY_SHA256);
    assert.equal(sha(hold.applyPhotoReviewHold(q)), hold.PATCHED_PHOTO_REVIEW_QUEUE_SHA256);
});
