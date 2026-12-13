'use strict';
// Photos the automatic check turned down under its old thresholds can go back to 待審 (2026-12-13).
//
// Until 2026-12-13 the App API turned down by itself every photo with a porn or hentai score of 0.75, the two together
// 0.85, or a sexy score of 0.92. Since then only near-certain ones are turned down, and the rest wait for a person in the
// hub (photo-safety-hold.cjs). The photos turned down before that change are deleted with their Flickr original seven
// days after the decision. Asked whether those should be moved to 待審, Hank answered 「好」.
//
// The admin decision route gains "hold" (退回待審). It moves a photo back to waiting when the current rule would have
// left it waiting:
//   - the automatic check turned it down (removal_source 'automatic') for adult_or_sexual_content, and the scores it
//     stored are ones the current rule holds (decidePhotoSafety gives adult_content_uncertain). A near-certain one, or
//     one a moderator turned down, is refused;
//   - its image is still kept, the record it belongs to is still there, and no appeal on it is open (an open appeal is
//     answered where it is).
// It then waits like a held photo: pending, private on Flickr and shown only to its poster, with the reason
// adult_content_uncertain and its automatic review complete, so the queue does not take it up again. Its deletion is
// called off and its poster gets no message. The route records the decision in the audit log, as it does every decision.
//
// applyPhotoHoldReturn() turns the deployed entry (apps/api/server.text-pilot.mjs, with hub-photo-review.cjs) into the
// new one and refuses an entry it does not recognise: every part it changes has to be found exactly once.

const HOLD = [
    '    else if (input.decision === "hold") {',
    '        // Back to 待審 (Hank, 2026-12-13): a photo the automatic check turned down under its thresholds before that day,',
    '        // and the current rule would leave waiting for a person. See tools/stray-map-rebuild/photo-hold-return.cjs.',
    '        if (photo.moderation_status !== "rejected" || photo.removal_source !== "automatic" || photo.auto_moderation_reason !== "adult_or_sexual_content") {',
    '            return reply.status(409).send({ error: "photo_not_holdable" });',
    '        }',
    '        const storedScores = photo.auto_moderation_scores ?? {};',
    '        if (decidePhotoSafety(Object.keys(storedScores).map((className) => ({ className, probability: Number(storedScores[className]) }))).reason !== PHOTO_HOLD_REASON) {',
    '            return reply.status(409).send({ error: "photo_not_uncertain" });',
    '        }',
    '        if (photo.image_deleted) {',
    '            return reply.status(409).send({ error: "photo_image_deleted" });',
    '        }',
    '        if (!photo.record_id || !photo.record_live) {',
    '            return reply.status(409).send({ error: "photo_record_removed" });',
    '        }',
    '        if (photo.appeal_open) {',
    '            return reply.status(409).send({ error: "photo_appeal_open" });',
    '        }',
    '        const changed = await transaction(async (client) => {',
    "            const updated = await client.query(`UPDATE photos SET moderation_status='pending', hidden_at=NULL, removal_source=NULL,",
    '                           moderation_reviewed_at=NULL, moderation_reviewer_note=NULL, auto_moderation_reason=$2,',
    '                           auto_moderation_claimed_at=NULL, auto_moderation_last_error=NULL',
    "          WHERE id=$1 AND moderation_status='rejected' AND removal_source='automatic' AND auto_moderation_reason='adult_or_sexual_content'",
    '            AND auto_moderation_completed_at IS NOT NULL',
    '            AND NOT EXISTS (SELECT 1 FROM deletion_jobs job WHERE job.target_id=photos.id AND job.completed_at IS NOT NULL)',
    "            AND NOT EXISTS (SELECT 1 FROM photo_review_appeals appeal WHERE appeal.photo_id=photos.id AND appeal.status IN ('open','reviewing'))",
    '          RETURNING id`, [photoId, PHOTO_HOLD_REASON]);',
    '            if (!updated.rowCount)',
    '                return false;',
    '            await client.query("DELETE FROM deletion_jobs WHERE target_id=$1 AND completed_at IS NULL", [photoId]);',
    '            return true;',
    '        });',
    '        if (!changed) {',
    '            return reply.status(409).send({ error: "photo_review_conflict" });',
    '        }',
    '    }',
    '',
].join('\n');

const HIDE_BRANCH = '    else {\n        if (photo.moderation_status !== "approved" || photo.hidden_at) {\n            return reply.status(409).send({ error: "photo_not_visible" });\n';

// [name, the text in the deployed entry, what it becomes]
const REPLACEMENTS = Object.freeze([
    ['safety import', 'import { inspectPhotoSafety } from "./dist/photoSafety.js";\n',
        'import { decidePhotoSafety, inspectPhotoSafety, PHOTO_HOLD_REASON } from "./dist/photoSafety.js";\n'],
    ['decision values', '    decision: z.enum(["approve", "reject", "hide", "restore"]),\n',
        '    decision: z.enum(["approve", "reject", "hide", "restore", "hold"]),\n'],
    ['decision photo', '            p.removal_source, COALESCE(p.animal_id, sighting.animal_id) record_id,\n',
        '            p.removal_source, p.auto_moderation_reason, p.auto_moderation_scores, COALESCE(p.animal_id, sighting.animal_id) record_id,\n'
        + "            EXISTS (SELECT 1 FROM photo_review_appeals appeal WHERE appeal.photo_id=p.id AND appeal.status IN ('open','reviewing')) appeal_open,\n"],
    ['decision hold', HIDE_BRANCH, HOLD + HIDE_BRANCH],
    ['decision answer', '    return { ok: true, moderationStatus: input.decision === "approve" || input.decision === "restore" ? "approved" : "rejected" };\n',
        '    return { ok: true, moderationStatus: input.decision === "approve" || input.decision === "restore" ? "approved" : input.decision === "hold" ? "pending" : "rejected" };\n'],
]);

const count = (text, part) => text.split(part).length - 1;

function applyPhotoHoldReturn(entry) {
    if (typeof entry !== 'string') throw new TypeError('PHOTO_HOLD_RETURN_ENTRY');
    if (entry.includes('photo_not_holdable')) throw new Error('PHOTO_HOLD_RETURN_ALREADY_APPLIED');
    if (!entry.includes('photo_not_restorable')) throw new Error('PHOTO_HOLD_RETURN_NEEDS_HUB_REVIEW');
    for (const name of ['decidePhotoSafety', 'PHOTO_HOLD_REASON', 'storedScores', 'appeal_open']) {
        if (new RegExp(`\\b${name}\\b`).test(entry)) throw new Error(`PHOTO_HOLD_RETURN_NAME_TAKEN ${name}`);
    }
    let out = entry;
    for (const [name, from, to] of REPLACEMENTS) {
        if (count(out, from) !== 1) throw new Error(`PHOTO_HOLD_RETURN_ANCHOR ${name}`);
        out = out.replace(from, () => to);
    }
    return out;
}

// The deployed entry this was made for (release 812f8dc78, the hub review; release 2b3808295 carries it unchanged) and
// what it turns into.
const ENTRY_SHA256 = '418e1424c5b0a656df07fc331248afc2b4e98f813e75c75166ee0951f3d86500';
const PATCHED_ENTRY_SHA256 = 'c0798452fb09ae47afeca24003a05b26eb5917ca0a5da5eec50b5668b8c03394';

module.exports = { applyPhotoHoldReturn, HOLD, REPLACEMENTS, ENTRY_SHA256, PATCHED_ENTRY_SHA256 };
