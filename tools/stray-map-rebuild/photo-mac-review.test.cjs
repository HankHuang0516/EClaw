'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const mac = require('./photo-mac-review.cjs');
const hold = require('./photo-safety-hold.cjs');
const back = require('./photo-hold-return.cjs');

const sha = text => createHash('sha256').update(text).digest('hex');
const HOLD = 'adult_content_uncertain';

// The compiled photoSafety.js as every release carried it before 2026-12-13, written the way apps/api/dist writes it
// (the model and the image reading left out), and the queue's part the change touches.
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
const compiledQueue = `import { transaction } from "./db.js";
import { inspectPhotoSafety } from "./photoSafety.js";
async function claimPhotoReviews() { return []; }
async function prepareLegacyPhotoReviews() { return 0; }
async function completeApproval(photo) {}
async function completeRejection(photo) {}
async function retryOrReject(photo, error) {}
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
        }
    }
    return outcome;
}
`;
const heldSafety = hold.applyPhotoSafetyHold(compiledSafety), heldQueue = hold.applyPhotoReviewHold(compiledQueue);

async function load(name, text) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `photo-mac-${name}-`));
    const file = path.join(dir, 'photoSafety.mjs');
    fs.writeFileSync(file, text);
    const module = await import(pathToFileURL(file).href);
    fs.rmSync(dir, { recursive: true, force: true });
    return module;
}
let original, held, now;
test.before(async () => {
    original = await load('original', compiledSafety);
    held = await load('held', heldSafety);
    now = await load('now', mac.applyPhotoSafetyMac(heldSafety));
});
const scores = s => Object.entries(s).map(([className, probability]) => ({ className: className[0].toUpperCase() + className.slice(1), probability }));

test('every photo keeps its decision; everything the thresholds catch now waits for the Mac worker', () => {
    const fine = Array.from({ length: 101 }, (_, i) => i / 100);
    const some = [0, 0.1, 0.2, 0.25, 0.3, 0.36, 0.4, 0.47, 0.5, 0.74, 0.75, 0.8, 0.9, 0.94, 0.95, 0.96, 1];
    let flagged = 0, nearCertain = 0, safe = 0;
    for (const porn of fine) for (const hentai of some) for (const sexy of fine) {
        if (porn + hentai + sexy > 1.0001) continue;
        const input = scores({ porn, hentai, sexy, neutral: Math.max(0, 1 - porn - hentai - sexy) });
        const was = original.decidePhotoSafety(input), is = now.decidePhotoSafety(input);
        assert.equal(is.decision, was.decision, JSON.stringify({ porn, hentai, sexy }));
        assert.deepEqual(is.scores, was.scores);
        assert.equal(is.model, was.model);
        if (was.decision === 'approve') { assert.equal(is.reason, 'safe_image'); safe++; continue; }
        assert.equal(is.reason, HOLD, JSON.stringify({ porn, hentai, sexy }));
        flagged++;
        if (held.decidePhotoSafety(input).reason === 'adult_or_sexual_content') nearCertain++;
    }
    assert.ok(flagged > 600 && nearCertain > 100 && safe > 1000, JSON.stringify({ flagged, nearCertain, safe }));
    assert.equal(now.PHOTO_HOLD_REASON, HOLD);
});

test('the scores seen on 12/13 all wait for the Mac worker, the near-certain ones too', () => {
    const reason = s => { const v = now.decidePhotoSafety(scores(s)); return v.decision + ' ' + v.reason; };
    for (const s of [{ porn: 0.62, hentai: 0.3, neutral: 0.08 }, { porn: 0.78, neutral: 0.2 }, { porn: 0.9499, neutral: 0.05 },
        { porn: 0.96, neutral: 0.03 }, { porn: 0.97, neutral: 0.03 }, { porn: 0.999 }, { hentai: 0.96, neutral: 0.04 },
        { porn: 0.5, hentai: 0.47, neutral: 0.03 }, { sexy: 0.93, neutral: 0.07 }, { sexy: 0.985, neutral: 0.015 }])
        assert.equal(reason(s), `reject ${HOLD}`, JSON.stringify(s));
    assert.equal(reason({ porn: 0.74, neutral: 0.26 }), 'approve safe_image');
    assert.equal(reason({ sexy: 0.91, neutral: 0.09 }), 'approve safe_image');
});

test('the queue changes only in the comment on holding', () => {
    const after = mac.applyPhotoReviewMac(heldQueue);
    const code = text => text.split('\n').filter(line => !line.startsWith('//')).join('\n');
    assert.equal(code(after), code(heldQueue));
    assert.ok(after.includes('Mac worker judges it'));
    assert.equal(after.includes('until a person approves it'), false);
});

// The verdict route, run on its own with a stand-in for each thing the entry gives it.
const fakeZ = {
    strictObject(shape) {
        return { parse(value) {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('ZOD object');
            for (const key of Object.keys(value)) if (!(key in shape)) throw new Error('ZOD unknown ' + key);
            return Object.fromEntries(Object.entries(shape).map(([key, field]) => [key, field.parse(value[key])]));
        } };
    },
    enum(values) { return { parse(value) { if (!values.includes(value)) throw new Error('ZOD enum'); return value; } }; },
    string() {
        const checks = [];
        let trim = false;
        const field = {
            regex(re) { checks.push(v => re.test(v)); return field; }, trim() { trim = true; return field; },
            min(n) { checks.push(v => v.length >= n); return field; }, max(n) { checks.push(v => v.length <= n); return field; },
            parse(value) {
                if (typeof value !== 'string') throw new Error('ZOD string');
                const v = trim ? value.trim() : value;
                if (!checks.every(check => check(v))) throw new Error('ZOD check');
                return v;
            },
        };
        return field;
    },
};
const ID = '0c1f6a4e-5b6d-4e8a-9f0a-1b2c3d4e5f60';
const waiting = extra => ({ id: ID, animal_id: 'animal-1', storage_provider: 'flickr', storage_key: 'key-1', owner_device_id: 'device-1',
    moderation_status: 'pending', hidden_at: null, auto_moderation_reason: HOLD, auto_moderation_completed_at: new Date(), ...extra });

async function verdict(body, { photo = waiting(), updated = 1, now: current = null, admin = true } = {}) {
    let handler = null;
    const app = { post(route, fn) { assert.equal(route, '/v1/admin/photos/:photoId/worker-verdict'); handler = fn; } };
    const calls = [], statements = [], told = [], answer = {};
    const pool = { async query(sql, values) {
        if (/^SELECT id, animal_id/.test(sql)) return photo ? { rowCount: 1, rows: [photo] } : { rowCount: 0, rows: [] };
        if (/^SELECT moderation_status, hidden_at/.test(sql)) return { rowCount: current ? 1 : 0, rows: current ? [current] : [] };
        throw new Error('unexpected query ' + sql);
    } };
    const transaction = async work => work({ async query(sql, values) { statements.push({ sql, values }); return { rowCount: /^UPDATE/.test(sql) ? updated : 1 }; } });
    const storage = { async publishImage(key) { calls.push(['publish', key]); }, async hideImage(key) { calls.push(['hide', key]); } };
    const notify = async (client, input) => { told.push(input); };
    const schemaOf = new Function('app', 'z', 'requireAdmin', 'photoUuidParamSchema', 'pool', 'config', 'PHOTO_HOLD_REASON', 'storage', 'transaction',
        'queuePhotoModerationNotification', `${mac.VERDICT}\nreturn photoWorkerVerdictSchema;`);
    schemaOf(app, fakeZ, () => admin, { parse: params => params }, pool, { STORAGE_PROVIDER: 'flickr' }, HOLD, storage, transaction, notify);
    const reply = { status(code) { answer.code = code; return this; }, send(payload) { answer.body = payload; return this; } };
    const result = await handler({ params: { photoId: ID }, body }, reply);
    return { result, answer, calls, statements, told };
}
const CLEAN = { verdict: 'clean', model: 'minimax-vision', summary: '一隻橘貓趴在路邊' };
const SEXUAL = { verdict: 'sexual', model: 'minimax-vision', summary: '裸露的人體' };

test('clean: published on Flickr first, then approved as the queue approves, with the worker in the audit log', async () => {
    const { result, answer, calls, statements, told } = await verdict(CLEAN);
    assert.deepEqual(result, { ok: true, moderationStatus: 'approved' });
    assert.deepEqual(answer, {});
    assert.deepEqual(calls, [['publish', 'key-1']]);
    assert.equal(statements.length, 2);
    assert.match(statements[0].sql, /^UPDATE photos SET moderation_status='approved', moderation_reviewed_at=now\(\), moderation_reviewer_note=\$2,/);
    assert.doesNotMatch(statements[0].sql, /hidden_at=now|removal_source/);
    assert.match(statements[0].sql, /WHERE id=\$1 AND moderation_status='pending' AND hidden_at IS NULL AND auto_moderation_reason=\$5/);
    assert.deepEqual(statements[0].values, [ID, 'auto:safe_image', 'mac-worker:minimax-vision', 'safe_image', HOLD]);
    assert.match(statements[1].sql, /^INSERT INTO admin_audit_log/);
    assert.deepEqual(statements[1].values, ['mac-worker:minimax-vision', 'approve', ID, 'device-1', '一隻橘貓趴在路邊']);
    assert.deepEqual(told, [{ animalId: 'animal-1', recipientDeviceId: 'device-1', eventType: 'photo_approved', photoId: ID, reason: 'safe_image' }]);
});

test('sexual: made private first, then turned down as the queue turns down, deleted seven days later', async () => {
    const { result, calls, statements, told } = await verdict(SEXUAL);
    assert.deepEqual(result, { ok: true, moderationStatus: 'rejected' });
    assert.deepEqual(calls, [['hide', 'key-1']]);
    assert.equal(statements.length, 3);
    assert.match(statements[0].sql, /^UPDATE photos SET moderation_status='rejected', hidden_at=now\(\), moderation_reviewed_at=now\(\), moderation_reviewer_note=\$2,\s+removal_source='automatic',/);
    assert.deepEqual(statements[0].values, [ID, 'auto:adult_or_sexual_content', 'mac-worker:minimax-vision', 'adult_or_sexual_content', HOLD]);
    assert.deepEqual(statements[1].values, ['mac-worker:minimax-vision', 'reject', ID, 'device-1', '裸露的人體']);
    assert.match(statements[2].sql, /^INSERT INTO deletion_jobs .*now\(\)\+interval '7 days'/s);
    assert.deepEqual(statements[2].values, [ID, 'flickr', 'key-1']);
    // The poster reads the same message the automatic check sends, and the app the same reason.
    assert.deepEqual(told, [{ animalId: 'animal-1', recipientDeviceId: 'device-1', eventType: 'photo_rejected', photoId: ID, reason: 'adult_or_sexual_content' }]);
});

test('only a photo still waiting for the worker is taken; nothing is touched otherwise', async () => {
    for (const extra of [{ moderation_status: 'approved' }, { moderation_status: 'rejected' }, { hidden_at: new Date() }, { animal_id: null },
        { auto_moderation_reason: 'safe_image' }, { auto_moderation_reason: 'adult_or_sexual_content' }, { auto_moderation_reason: 'processing_failed' },
        { auto_moderation_reason: null }, { auto_moderation_completed_at: null }]) {
        for (const body of [CLEAN, SEXUAL]) {
            const { answer, calls, statements, told } = await verdict(body, { photo: waiting(extra) });
            assert.deepEqual(answer, { code: 409, body: { error: 'photo_not_waiting' } }, JSON.stringify(extra));
            assert.deepEqual([calls, statements, told], [[], [], []]);
        }
    }
    assert.deepEqual((await verdict(CLEAN, { photo: null })).answer, { code: 404, body: { error: 'photo_not_found' } });
    assert.deepEqual((await verdict(CLEAN, { photo: waiting({ storage_provider: 'local' }) })).answer, { code: 409, body: { error: 'storage_provider_mismatch' } });
    const refused = await verdict(CLEAN, { admin: false });
    assert.deepEqual([refused.result, refused.calls, refused.statements], [undefined, [], []]);
});

test('a photo someone decided in between is left as they decided, Flickr included', async () => {
    // Approved by someone: a clean verdict leaves it public; a sexual verdict makes it public again.
    let r = await verdict(CLEAN, { updated: 0, now: { moderation_status: 'approved', hidden_at: null } });
    assert.deepEqual([r.answer, r.calls, r.told], [{ code: 409, body: { error: 'photo_review_conflict' } }, [['publish', 'key-1']], []]);
    r = await verdict(SEXUAL, { updated: 0, now: { moderation_status: 'approved', hidden_at: null } });
    assert.deepEqual([r.answer, r.calls], [{ code: 409, body: { error: 'photo_review_conflict' } }, [['hide', 'key-1'], ['publish', 'key-1']]]);
    // Turned down by someone (or gone): a clean verdict makes it private again; a sexual verdict leaves it private.
    for (const current of [{ moderation_status: 'rejected', hidden_at: new Date() }, null]) {
        r = await verdict(CLEAN, { updated: 0, now: current });
        assert.deepEqual([r.answer, r.calls], [{ code: 409, body: { error: 'photo_review_conflict' } }, [['publish', 'key-1'], ['hide', 'key-1']]]);
        r = await verdict(SEXUAL, { updated: 0, now: current });
        assert.deepEqual([r.answer, r.calls], [{ code: 409, body: { error: 'photo_review_conflict' } }, [['hide', 'key-1']]]);
    }
});

test('the verdict must be exactly what the worker sends', async () => {
    for (const body of [{ ...CLEAN, verdict: 'unsure' }, { ...CLEAN, verdict: undefined }, { ...CLEAN, extra: 1 }, { ...CLEAN, model: 'MiniMax' },
        { ...CLEAN, model: 'a'.repeat(30) }, { ...CLEAN, model: '' }, { ...CLEAN, model: 'mini max' }, { ...CLEAN, summary: '   ' },
        { ...CLEAN, summary: 'x'.repeat(201) }, { verdict: 'clean', model: 'minimax-vision' }, null, 'clean']) {
        await assert.rejects(verdict(body), /ZOD/, JSON.stringify(body));
    }
    // The label fits the audit log's 40 characters.
    assert.equal(('mac-worker:' + 'a'.repeat(29)).length, 40);
    assert.ok((await verdict({ ...CLEAN, model: 'a'.repeat(29) })).result.ok);
});

test('the admin photo list returns the worker note, the latest one only', () => {
    const [, , subquery] = mac.ENTRY_REPLACEMENTS.find(([name]) => name === 'list worker note');
    for (const part of ["l.target_type='photo'", 'l.target_id=p.id', "l.admin_label LIKE 'mac-worker:%'", 'ORDER BY l.created_at DESC LIMIT 1) worker_note'])
        assert.ok(subquery.includes(part), part);
    assert.ok(mac.ENTRY_REPLACEMENTS.find(([name]) => name === 'list worker answer')[2].includes('workerNote: row.worker_note ?? null'));
});

// The hold step (photo-hold-return.cjs) with the new rule: a photo turned down on its scores alone, near-certain ones
// included, can go back to waiting for the worker.
test('a photo turned down on near-certain scores can now go back to waiting', async () => {
    const step = new Function('decidePhotoSafety', 'PHOTO_HOLD_REASON',
        `return async function (input, photo, photoId, reply, transaction) {\n    if (false) {}\n${back.HOLD}    return "held";\n};`)(now.decidePhotoSafety, now.PHOTO_HOLD_REASON);
    for (const porn of [0.81, 0.96, 0.97, 0.999]) {
        const statements = [];
        const result = await step({ decision: 'hold' }, { id: 'p1', moderation_status: 'rejected', removal_source: 'automatic', auto_moderation_reason: 'adult_or_sexual_content',
            auto_moderation_scores: { porn, neutral: +(1 - porn).toFixed(4) }, record_id: 'a1', record_live: true, image_deleted: false, appeal_open: false }, 'p1',
        { status() { throw new Error('refused'); } }, async work => work({ async query(sql, values) { statements.push(values); return { rowCount: 1 }; } }));
        assert.equal(result, 'held', String(porn));
        assert.deepEqual(statements[0], ['p1', HOLD]);
    }
});

test('anything it does not recognise, or already changed, is refused', () => {
    assert.throws(() => mac.applyPhotoSafetyMac(mac.applyPhotoSafetyMac(heldSafety)), /PHOTO_SAFETY_MAC_ALREADY_APPLIED/);
    assert.throws(() => mac.applyPhotoSafetyMac(compiledSafety), /PHOTO_SAFETY_MAC_NEEDS PHOTO_HOLD_REASON/);
    assert.throws(() => mac.applyPhotoSafetyMac(heldSafety.replace('|| scores.sexy >= 0.98;', '|| scores.sexy >= 0.99;')), /PHOTO_SAFETY_MAC_ANCHOR nothing by scores alone/);
    assert.throws(() => mac.applyPhotoReviewMac(mac.applyPhotoReviewMac(heldQueue)), /PHOTO_REVIEW_MAC_ALREADY_APPLIED/);
    assert.throws(() => mac.applyPhotoReviewMac(compiledQueue), /PHOTO_REVIEW_MAC_NEEDS holdForReview/);
    const entry = ['import Fastify from "fastify";', '// photo_not_holdable PHOTO_HOLD_REASON queuePhotoModerationNotification',
        ...mac.ENTRY_REPLACEMENTS.map(([, from]) => from + '// unchanged line'), 'export default app;', ''].join('\n');
    const changed = mac.applyPhotoMacReview(entry);
    assert.equal(changed.split('// unchanged line').length - 1, mac.ENTRY_REPLACEMENTS.length);
    assert.ok(changed.indexOf('worker-verdict') < changed.indexOf('const appealDecisionSchema'));
    assert.throws(() => mac.applyPhotoMacReview(changed), /PHOTO_MAC_REVIEW_ALREADY_APPLIED/);
    assert.throws(() => mac.applyPhotoMacReview(entry.replace('// photo_not_holdable ', '// ')), /PHOTO_MAC_REVIEW_NEEDS photo_not_holdable/);
    for (const [name, from] of mac.ENTRY_REPLACEMENTS) {
        assert.throws(() => mac.applyPhotoMacReview(entry.replace(from, '')), new RegExp(`PHOTO_MAC_REVIEW_ANCHOR ${name}`));
        assert.throws(() => mac.applyPhotoMacReview(entry + from), new RegExp(`PHOTO_MAC_REVIEW_ANCHOR ${name}`));
    }
    assert.throws(() => mac.applyPhotoMacReview(entry + 'const workerNote = 1;\n'), /PHOTO_MAC_REVIEW_NAME_TAKEN workerNote/);
    assert.throws(() => mac.applyPhotoMacReview(null), TypeError);
});

test('the Linux build applies the change after the earlier ones and checks every step', () => {
    const build = fs.readFileSync(path.join(__dirname, 'linux-build.cjs'), 'utf8');
    assert.ok(build.includes("require('./photo-mac-review.cjs')"));
    assert.ok(build.includes('applyPhotoMacReview(applyPhotoHoldReturn(applyHubPhotoReview(applyReportAdminKey('));
    for (const name of ['applyPhotoSafetyMac', 'applyPhotoReviewMac', 'MAC_PHOTO_SAFETY_SHA256', 'MAC_PHOTO_REVIEW_QUEUE_SHA256'])
        assert.ok(build.split(name).length >= 3, name);
});

// With STRAY_MAP_MAC_BASE set to release 030b097d0's apps/api, the deployed modules are checked too.
test('the deployed modules turn into the ones the release carries', { skip: !process.env.STRAY_MAP_MAC_BASE }, () => {
    const base = process.env.STRAY_MAP_MAC_BASE;
    for (const [file, apply, from, to] of [['dist/photoSafety.js', mac.applyPhotoSafetyMac, mac.PHOTO_SAFETY_SHA256, mac.MAC_PHOTO_SAFETY_SHA256],
        ['dist/photoReviewQueue.js', mac.applyPhotoReviewMac, mac.PHOTO_REVIEW_QUEUE_SHA256, mac.MAC_PHOTO_REVIEW_QUEUE_SHA256],
        ['server.text-pilot.mjs', mac.applyPhotoMacReview, mac.ENTRY_SHA256, mac.MAC_ENTRY_SHA256]]) {
        const text = fs.readFileSync(path.join(base, file), 'utf8');
        assert.equal(sha(text), from, file);
        assert.equal(sha(apply(text)), to, file);
    }
    assert.equal(mac.PHOTO_SAFETY_SHA256, hold.PATCHED_PHOTO_SAFETY_SHA256);
    assert.equal(mac.PHOTO_REVIEW_QUEUE_SHA256, hold.PATCHED_PHOTO_REVIEW_QUEUE_SHA256);
    assert.equal(mac.ENTRY_SHA256, back.PATCHED_ENTRY_SHA256);
});
