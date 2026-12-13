'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const back = require('./photo-hold-return.cjs');
const hold = require('./photo-safety-hold.cjs');

const sha = text => createHash('sha256').update(text).digest('hex');

// An entry with every part the change touches, written the way the deployed entry writes them, between lines it must
// leave alone. Like the deployed entry, it has the hub review (photo_not_restorable).
const entry = () => ['import Fastify from "fastify";', 'const keep = 1;', '// photo_not_restorable',
    ...back.REPLACEMENTS.map(([, from]) => from + '// unchanged line'), 'export default app;', ''].join('\n');

test('the change adds the hold decision, and every other line stays as it was', () => {
    const before = entry(), after = back.applyPhotoHoldReturn(before);
    for (const line of ['import Fastify from "fastify";', 'const keep = 1;', 'export default app;'])
        assert.equal(after.split('\n').filter(l => l === line).length, 1, line);
    for (const [name, from, to] of back.REPLACEMENTS) {
        if (!to.includes(from)) assert.equal(after.includes(from), false, `${name}: the old text is gone`);
        assert.ok(after.includes(to), `${name}: the new text is there`);
    }
    assert.equal(after.split('// unchanged line').length - 1, back.REPLACEMENTS.length);
    assert.ok(after.includes('    decision: z.enum(["approve", "reject", "hide", "restore", "hold"]),'));
    // The hold step comes before the last branch (hide), which answers every decision not named before it.
    assert.ok(after.indexOf('else if (input.decision === "hold") {') < after.indexOf('error: "photo_not_visible"'));
});

test('an entry it does not recognise is refused, and so is one that already has it or lacks the hub review', () => {
    const good = entry();
    assert.throws(() => back.applyPhotoHoldReturn(back.applyPhotoHoldReturn(good)), /PHOTO_HOLD_RETURN_ALREADY_APPLIED/);
    assert.throws(() => back.applyPhotoHoldReturn(good.replace('// photo_not_restorable', '')), /PHOTO_HOLD_RETURN_NEEDS_HUB_REVIEW/);
    for (const [name, from] of back.REPLACEMENTS) {
        assert.throws(() => back.applyPhotoHoldReturn(good.replace(from, '')), new RegExp(`PHOTO_HOLD_RETURN_ANCHOR ${name}`));
        assert.throws(() => back.applyPhotoHoldReturn(good + from), new RegExp(`PHOTO_HOLD_RETURN_ANCHOR ${name}`));
    }
    assert.throws(() => back.applyPhotoHoldReturn(good + 'const appeal_open = 1;\n'), /PHOTO_HOLD_RETURN_NAME_TAKEN appeal_open/);
    assert.throws(() => back.applyPhotoHoldReturn(null), TypeError);
});

// The rule the release's photoSafety.js applies, made from the compiled module the way photo-safety-hold.test.cjs
// makes it.
const compiledSafety = `export const PHOTO_SAFETY_MODEL = "nsfwjs-mobilenet-v2-4.4.0";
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
let rule;
test.before(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-hold-return-'));
    const file = path.join(dir, 'photoSafety.mjs');
    fs.writeFileSync(file, hold.applyPhotoSafetyHold(compiledSafety));
    rule = await import(pathToFileURL(file).href);
    fs.rmSync(dir, { recursive: true, force: true });
});

// The hold step of the changed route, run on its own: the photo as the route reads it, a reply that records the answer
// and a transaction that records every statement (updated decides whether the conditional update found the photo).
async function run(photo, updated = 1) {
    const step = new Function('decidePhotoSafety', 'PHOTO_HOLD_REASON',
        `return async function (input, photo, photoId, reply, transaction) {\n    if (false) {}\n${back.HOLD}    return "held";\n};`)(rule.decidePhotoSafety, rule.PHOTO_HOLD_REASON);
    const statements = [], answer = {};
    const reply = { status(code) { answer.code = code; return this; }, send(body) { answer.body = body; return this; } };
    const transaction = async work => work({ async query(sql, values) { statements.push({ sql, values }); return { rowCount: /^UPDATE/.test(sql) ? updated : 1 }; } });
    const result = await step({ decision: 'hold' }, photo, photo.id, reply, transaction);
    return { result, answer, statements };
}
// A photo as the automatic check turned it down before 2026-12-13, read the way the route reads it.
const turnedDown = (porn, extra = {}) => ({
    id: 'p1', moderation_status: 'rejected', removal_source: 'automatic', auto_moderation_reason: 'adult_or_sexual_content',
    auto_moderation_scores: { drawing: 0.01, hentai: 0.01, neutral: +(0.96 - porn).toFixed(4), porn, sexy: 0.02 },
    record_id: 'a1', record_live: true, image_deleted: false, appeal_open: false, ...extra,
});

test('a photo the old thresholds turned down and the current rule holds goes back to waiting; its deletion is called off', async () => {
    for (const porn of [0.75, 0.78, 0.81, 0.87, 0.9499]) {
        const { result, answer, statements } = await run(turnedDown(porn));
        assert.equal(result, 'held', String(porn));
        assert.deepEqual(answer, {});
        assert.equal(statements.length, 2);
        assert.match(statements[0].sql, /^UPDATE photos SET moderation_status='pending', hidden_at=NULL, removal_source=NULL,/);
        assert.deepEqual(statements[0].values, ['p1', 'adult_content_uncertain']);
        assert.equal(statements[1].sql, 'DELETE FROM deletion_jobs WHERE target_id=$1 AND completed_at IS NULL');
        assert.deepEqual(statements[1].values, ['p1']);
    }
    for (const scores of [{ sexy: 0.95, neutral: 0.05 }, { porn: 0.5, hentai: 0.36, neutral: 0.14 }, { hentai: 0.8, neutral: 0.2 }])
        assert.equal((await run(turnedDown(0, { auto_moderation_scores: scores }))).result, 'held', JSON.stringify(scores));
});

test('a near-certain photo, or one whose scores the rule does not hold, stays turned down', async () => {
    for (const scores of [{ porn: 0.95 }, { porn: 0.99 }, { hentai: 0.96 }, { sexy: 0.985 }, { porn: 0.6, hentai: 0.38 }, { porn: 0.5 }, {}, null]) {
        const { answer, statements } = await run(turnedDown(0, { auto_moderation_scores: scores }));
        assert.deepEqual(answer, { code: 409, body: { error: 'photo_not_uncertain' } }, JSON.stringify(scores));
        assert.equal(statements.length, 0);
    }
});

test('only a photo the automatic check turned down for adult content can go back', async () => {
    for (const extra of [{ moderation_status: 'pending' }, { moderation_status: 'approved' }, { removal_source: 'moderator' },
        { removal_source: 'user' }, { removal_source: null }, { auto_moderation_reason: 'processing_failed' },
        { auto_moderation_reason: 'adult_content_uncertain' }, { auto_moderation_reason: 'safe_image' }]) {
        const { answer, statements } = await run(turnedDown(0.81, extra));
        assert.deepEqual(answer, { code: 409, body: { error: 'photo_not_holdable' } }, JSON.stringify(extra));
        assert.equal(statements.length, 0);
    }
});

test('not when its image is gone, its record removed or an appeal on it open', async () => {
    for (const [extra, error] of [[{ image_deleted: true }, 'photo_image_deleted'], [{ record_id: null }, 'photo_record_removed'],
        [{ record_live: false }, 'photo_record_removed'], [{ appeal_open: true }, 'photo_appeal_open']]) {
        const { answer, statements } = await run(turnedDown(0.81, extra));
        assert.deepEqual(answer, { code: 409, body: { error } }, JSON.stringify(extra));
        assert.equal(statements.length, 0);
    }
});

test('a photo that changed in the meantime is left alone', async () => {
    const { answer, statements } = await run(turnedDown(0.81), 0);
    assert.deepEqual(answer, { code: 409, body: { error: 'photo_review_conflict' } });
    assert.equal(statements.length, 1);
});

test('the update checks again what the route checked; Flickr and the poster are left alone', () => {
    const where = back.HOLD.split('WHERE id=$1')[1];
    for (const part of ["moderation_status='rejected'", "removal_source='automatic'", "auto_moderation_reason='adult_or_sexual_content'",
        'auto_moderation_completed_at IS NOT NULL', 'job.completed_at IS NOT NULL', "appeal.status IN ('open','reviewing')"])
        assert.ok(where.includes(part), part);
    // A waiting photo stays private on Flickr until a person approves it, and its poster is not messaged.
    assert.equal(/storage\./.test(back.HOLD), false);
    assert.equal(/Notification/.test(back.HOLD), false);
    // The automatic review stays complete, so the queue does not take the photo up again.
    assert.equal(/auto_moderation_completed_at\s*=/.test(back.HOLD), false);
});

test('the route answers pending for a hold, and as before for every other decision', () => {
    const answer = new Function('input', back.REPLACEMENTS.find(([name]) => name === 'decision answer')[2]);
    for (const [decision, status] of [['hold', 'pending'], ['approve', 'approved'], ['restore', 'approved'], ['reject', 'rejected'], ['hide', 'rejected']])
        assert.deepEqual(answer({ decision }), { ok: true, moderationStatus: status }, decision);
});

test('the Linux build makes its entry with the change, after the hub review', () => {
    const build = fs.readFileSync(path.join(__dirname, 'linux-build.cjs'), 'utf8');
    assert.ok(build.includes("require('./photo-hold-return.cjs')"));
    assert.ok(build.includes('applyPhotoHoldReturn(applyHubPhotoReview(applyReportAdminKey('));
});

// With STRAY_MAP_HUB_ENTRY set to the deployed entry (release 812f8dc78, carried unchanged by 2b3808295), the real entry
// is checked too.
test('the deployed entry turns into the one the release carries', { skip: !process.env.STRAY_MAP_HUB_ENTRY }, () => {
    const deployed = fs.readFileSync(process.env.STRAY_MAP_HUB_ENTRY);
    assert.equal(sha(deployed), back.ENTRY_SHA256);
    assert.equal(sha(Buffer.from(back.applyPhotoHoldReturn(deployed.toString('utf8')), 'utf8')), back.PATCHED_ENTRY_SHA256);
});
