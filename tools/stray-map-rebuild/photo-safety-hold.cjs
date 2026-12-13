'use strict';
// Photos the automatic check is unsure about wait for a person in the hub (2026-12-13).
//
// The App API checks every uploaded photo with a local image model (nsfwjs) and turned down anything with a porn or
// hentai score of 0.75, the two together 0.85, or a sexy score of 0.92. Ordinary pet photos can score that high too,
// and a turned-down photo is deleted with its Flickr original seven days later. Asked whether only near-certain ones should be turned down automatically and the rest wait for him
// in the hub's 照片審核 → 待審, Hank answered 「好，改門檻」.
//
// Now a photo is turned down by itself only from a porn or hentai score of 0.95, the two together 0.97, or a sexy score
// of 0.98. What the old thresholds catch below that stays pending: private on Flickr and shown only to its poster (as
// 審核中) until a person approves it or turns it down in the hub, and it is never deleted by the clock. Photos the old
// thresholds let through are approved exactly as before.
//
// The database allows only approve and reject as the automatic decision (migration 011), so no new value is stored:
// decidePhotoSafety() keeps the same decision for every photo and gives the uncertain ones the reason
// adult_content_uncertain (PHOTO_HOLD_REASON). The queue (photoReviewQueue.js) leaves those pending, marks their
// automatic review complete so it does not claim them again, and records a 'hold' in the audit log. A queue from before
// this change still turns them down, as it always did, so going back to an older release never publishes one.
//
// The App API is deployed as a package whose compiled apps/api/dist/photoSafety.js and photoReviewQueue.js are carried
// from release to release; the two functions here turn the compiled modules without the change into ones with it, and
// refuse a module they do not recognise rather than leave the check half changed. linux-build.cjs also checks the
// modules it starts from and the ones it makes are the ones this was written for.

const HOLD_REASON = 'adult_content_uncertain';
const TURNED_DOWN = Object.freeze({ porn: 0.95, hentai: 0.95, pornAndHentai: 0.97, sexy: 0.98 });
const UNSURE = Object.freeze({ porn: 0.75, hentai: 0.75, pornAndHentai: 0.85, sexy: 0.92 });
const MARK = '(2026-12-13, tools/stray-map-rebuild/photo-safety-hold.cjs)';

const SAFETY_REPLACEMENTS = Object.freeze([
    ['hold reason',
        'export function decidePhotoSafety(predictions) {\n',
        `// Photos the automatic check is unsure about wait for a person in the hub ${MARK}.\n` +
        `export const PHOTO_HOLD_REASON = "${HOLD_REASON}";\n` +
        'export function decidePhotoSafety(predictions) {\n'],
    ['certain only',
        '        || scores.sexy >= 0.92;\n' +
        '    return {\n' +
        '        decision: explicit ? "reject" : "approve",\n' +
        '        reason: explicit ? "adult_or_sexual_content" : "safe_image",\n',
        '        || scores.sexy >= 0.92;\n' +
        '    // Only near-certain explicit content is turned down by itself: ordinary pet photos can score high here too.\n' +
        '    // The rest of what the thresholds above catch keeps the same decision, so an older queue still turns it down,\n' +
        '    // with a reason that tells this queue to leave it pending for a person to decide in the hub.\n' +
        `    const certain = scores.porn >= ${TURNED_DOWN.porn}\n` +
        `        || scores.hentai >= ${TURNED_DOWN.hentai}\n` +
        `        || scores.porn + scores.hentai >= ${TURNED_DOWN.pornAndHentai}\n` +
        `        || scores.sexy >= ${TURNED_DOWN.sexy};\n` +
        '    return {\n' +
        '        decision: explicit ? "reject" : "approve",\n' +
        '        reason: explicit ? (certain ? "adult_or_sexual_content" : PHOTO_HOLD_REASON) : "safe_image",\n'],
]);

const QUEUE_REPLACEMENTS = Object.freeze([
    ['import',
        'import { inspectPhotoSafety } from "./photoSafety.js";\n',
        'import { inspectPhotoSafety, PHOTO_HOLD_REASON } from "./photoSafety.js";\n'],
    ['hold',
        'export async function processPhotoReviewQueue() {\n',
        '// A photo the automatic check was unsure about stays pending: private on Flickr and shown to no one but its poster\n' +
        '// until a person approves it or turns it down in the hub. Marking the automatic review complete keeps this queue\n' +
        `// from claiming it again ${MARK}.\n` +
        'async function holdForReview(photo) {\n' +
        '    await transaction(async (client) => {\n' +
        '        const updated = await client.query(`UPDATE photos\n' +
        '          SET auto_moderation_completed_at=now(), auto_moderation_claimed_at=NULL, auto_moderation_last_error=NULL\n' +
        "        WHERE id=$1 AND moderation_status='pending' AND hidden_at IS NULL\n" +
        '        RETURNING id`, [photo.id]);\n' +
        '        if (!updated.rowCount)\n' +
        '            return;\n' +
        '        await client.query(`INSERT INTO admin_audit_log (admin_label, action, target_type, target_id, target_device_id, notes)\n' +
        "       VALUES ($1,'hold','photo',$2,$3,$4)`, [`auto:${photo.auto_moderation_model}`, photo.id, photo.owner_device_id, photo.auto_moderation_reason]);\n" +
        '    });\n' +
        '}\n' +
        'export async function processPhotoReviewQueue() {\n'],
    ['route',
        '    const outcome = { claimed: rows.length, approved: 0, rejected: 0, retried: 0 };\n' +
        '    for (const photo of rows) {\n' +
        '        try {\n' +
        '            if (photo.auto_moderation_decision === "approve") {\n',
        '    const outcome = { claimed: rows.length, approved: 0, rejected: 0, retried: 0, held: 0 };\n' +
        '    for (const photo of rows) {\n' +
        '        try {\n' +
        '            if (photo.auto_moderation_decision === "reject" && photo.auto_moderation_reason === PHOTO_HOLD_REASON) {\n' +
        '                await holdForReview(photo);\n' +
        '                outcome.held += 1;\n' +
        '            }\n' +
        '            else if (photo.auto_moderation_decision === "approve") {\n'],
]);

const count = (text, part) => text.split(part).length - 1;

function apply(code, replacements, label, names) {
    if (typeof code !== 'string') throw new TypeError(`${label}_MODULE`);
    if (code.includes('PHOTO_HOLD_REASON') || code.includes(HOLD_REASON)) throw new Error(`${label}_ALREADY_APPLIED`);
    for (const name of names) if (new RegExp(`\\b${name}\\b`).test(code)) throw new Error(`${label}_NAME_TAKEN ${name}`);
    let out = code;
    for (const [name, from, to] of replacements) {
        if (count(out, from) !== 1) throw new Error(`${label}_ANCHOR ${name}`);
        out = out.replace(from, () => to);
    }
    return out;
}

const applyPhotoSafetyHold = photoSafety => apply(photoSafety, SAFETY_REPLACEMENTS, 'PHOTO_SAFETY_HOLD', ['certain']);
const applyPhotoReviewHold = queue => apply(queue, QUEUE_REPLACEMENTS, 'PHOTO_REVIEW_HOLD', ['holdForReview']);

// The compiled modules this was made for (the same in every release since 2026-11-27) and what they turn into.
const COMPILED_PHOTO_SAFETY_SHA256 = 'a08cad7fb49b915f3222af475e72763379ff6bbae4487d9178fb06210e5ef4a8';
const COMPILED_PHOTO_REVIEW_QUEUE_SHA256 = '8a9a179e8fcb7345c85931227def65f6230ab2dd443f91ebb1ccb063f9fc9845';
const PATCHED_PHOTO_SAFETY_SHA256 = '3a8a1dd2c06b01c106a5fdedba1083768e4a8e19c08b7f19535ddb2eaf246704';
const PATCHED_PHOTO_REVIEW_QUEUE_SHA256 = '2177d896650ae73ae5377b064f647a8fa511dd5dba037752e0d3993b543033b6';

module.exports = {
    applyPhotoSafetyHold, applyPhotoReviewHold, HOLD_REASON, TURNED_DOWN, UNSURE, SAFETY_REPLACEMENTS, QUEUE_REPLACEMENTS,
    COMPILED_PHOTO_SAFETY_SHA256, COMPILED_PHOTO_REVIEW_QUEUE_SHA256, PATCHED_PHOTO_SAFETY_SHA256, PATCHED_PHOTO_REVIEW_QUEUE_SHA256,
};
