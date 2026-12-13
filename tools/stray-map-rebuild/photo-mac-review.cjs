'use strict';
// The Mac worker judges every photo the automatic check flags as possibly sexual (2026-12-13).
//
// The App API checks every uploaded photo with a local image model (nsfwjs). From 2026-12-13 the photos it flagged but
// was unsure about waited for a person in the hub (photo-safety-hold.cjs), and only near-certain ones were turned down
// by themselves. On the first evening every photo that waited was approved by hand: the model flags ordinary pet
// photos. Hank: 「疑似色情95%以上交給mac worker來判斷 不要人工審核」「我發現疑似色情的機制太不準確了 浪費人力」.
//
// Now nothing is turned down on the model's scores alone. Every photo the thresholds catch, near-certain or not, waits
// (pending, private on Flickr, shown only to its poster as 審核中) for the Mac worker
// (tools/stray-map-photo-worker on main), which has a vision model look at it and sends its verdict to the new route
//   POST /v1/admin/photos/:photoId/worker-verdict  { verdict: clean | sexual, model, summary }
// signed as the hub signs (no other key: Hank, 2026-12-13, 「能統一走中樞密鑰就走 沒必要再額外多一把金鑰」).
//   - clean: published on Flickr, then approved, exactly as the automatic queue approves (reason safe_image);
//   - sexual: made private on Flickr, then turned down as the automatic queue turns down (removal_source 'automatic',
//     reason adult_or_sexual_content): the poster is told, can appeal, and the image is deleted seven days later.
// The route takes only a photo that is still waiting for this (pending, not hidden, part of a record, held with the
// reason adult_content_uncertain and its automatic review complete); anything else is 409 photo_not_waiting, and a
// decision someone else made in between is 409 photo_review_conflict, with Flickr left matching what the photo is. Each
// verdict is in the audit log under mac-worker:<model> with the worker's one-line summary, which the admin photo list
// now returns as workerNote. A person can still decide in the hub, as before.
//
// The database allows only approve and reject as the automatic decision (migration 011): decidePhotoSafety() keeps the
// same decision for every photo, so an older release still turns these photos down, as it always did, and going back
// never publishes one. The hold route's check (photo-hold-return.cjs) follows the rule, so a photo turned down on its
// scores alone, near-certain ones included, can go back to waiting for the worker.
//
// The functions here turn the modules of release 030b097d0 (compiled photoSafety.js and photoReviewQueue.js after
// photo-safety-hold.cjs; the entry after photo-hold-return.cjs) into the new ones, and refuse anything they do not
// recognise: every part they change has to be found exactly once.

const MARK = '(2026-12-13, tools/stray-map-rebuild/photo-mac-review.cjs)';
const WORKER_LABEL = 'mac-worker:';
const MODEL = /^[a-z0-9][a-z0-9._-]{0,28}$/;

const SAFETY_REPLACEMENTS = Object.freeze([
    ['hold comment',
        '// Photos the automatic check is unsure about wait for a person in the hub (2026-12-13, tools/stray-map-rebuild/photo-safety-hold.cjs).\n',
        `// Photos the automatic check flags wait for the Mac worker to judge them ${MARK}.\n`],
    ['nothing by scores alone',
        '    // Only near-certain explicit content is turned down by itself: ordinary pet photos can score high here too.\n' +
        '    // The rest of what the thresholds above catch keeps the same decision, so an older queue still turns it down,\n' +
        '    // with a reason that tells this queue to leave it pending for a person to decide in the hub.\n' +
        '    const certain = scores.porn >= 0.95\n' +
        '        || scores.hentai >= 0.95\n' +
        '        || scores.porn + scores.hentai >= 0.97\n' +
        '        || scores.sexy >= 0.98;\n' +
        '    return {\n' +
        '        decision: explicit ? "reject" : "approve",\n' +
        '        reason: explicit ? (certain ? "adult_or_sexual_content" : PHOTO_HOLD_REASON) : "safe_image",\n',
        '    // Nothing is turned down on these scores alone: ordinary pet photos score high here too, even near-certain ones.\n' +
        '    // What the thresholds above catch keeps the same decision, so an older queue still turns it down, with a reason\n' +
        '    // that tells this queue to leave it pending for the Mac worker to judge.\n' +
        '    return {\n' +
        '        decision: explicit ? "reject" : "approve",\n' +
        '        reason: explicit ? PHOTO_HOLD_REASON : "safe_image",\n'],
]);

const QUEUE_REPLACEMENTS = Object.freeze([
    ['hold comment',
        '// A photo the automatic check was unsure about stays pending: private on Flickr and shown to no one but its poster\n' +
        '// until a person approves it or turns it down in the hub. Marking the automatic review complete keeps this queue\n' +
        '// from claiming it again (2026-12-13, tools/stray-map-rebuild/photo-safety-hold.cjs).\n',
        '// A photo the automatic check flagged stays pending: private on Flickr and shown to no one but its poster until the\n' +
        '// Mac worker judges it (or a person decides in the hub). Marking the automatic review complete keeps this queue from\n' +
        `// claiming it again (2026-12-13, tools/stray-map-rebuild/photo-safety-hold.cjs and photo-mac-review.cjs).\n`],
]);

const VERDICT = [
    "// The Mac worker's verdict on a photo the automatic check flagged (tools/stray-map-rebuild/photo-mac-review.cjs). Hank,",
    '// 2026-12-13: 「疑似色情95%以上交給mac worker來判斷 不要人工審核」. Clean is approved and sexual is turned down, both as the',
    '// automatic queue does it; only a photo still waiting for this is taken.',
    'const photoWorkerVerdictSchema = z.strictObject({',
    '    verdict: z.enum(["clean", "sexual"]),',
    `    model: z.string().regex(${MODEL}),`,
    '    summary: z.string().trim().min(1).max(200)',
    '});',
    'app.post("/v1/admin/photos/:photoId/worker-verdict", async (request, reply) => {',
    '    if (!requireAdmin(request, reply))',
    '        return;',
    '    const { photoId } = photoUuidParamSchema.parse(request.params);',
    '    const input = photoWorkerVerdictSchema.parse(request.body);',
    '    const found = await pool.query(`SELECT id, animal_id, storage_provider, storage_key, owner_device_id, moderation_status, hidden_at,',
    '            auto_moderation_reason, auto_moderation_completed_at',
    '       FROM photos WHERE id=$1`, [photoId]);',
    '    if (!found.rowCount)',
    '        return reply.status(404).send({ error: "photo_not_found" });',
    '    const photo = found.rows[0];',
    '    if (photo.storage_provider !== config.STORAGE_PROVIDER) {',
    '        return reply.status(409).send({ error: "storage_provider_mismatch" });',
    '    }',
    '    if (photo.moderation_status !== "pending" || photo.hidden_at || !photo.animal_id',
    '        || photo.auto_moderation_reason !== PHOTO_HOLD_REASON || !photo.auto_moderation_completed_at) {',
    '        return reply.status(409).send({ error: "photo_not_waiting" });',
    '    }',
    `    const label = \`${WORKER_LABEL}\${input.model}\`, clean = input.verdict === "clean";`,
    '    const reason = clean ? "safe_image" : "adult_or_sexual_content";',
    '    // Flickr first, as the queue does: public before the approval shows it, private before the rejection is recorded.',
    '    if (clean)',
    '        await storage.publishImage(photo.storage_key);',
    '    else',
    '        await storage.hideImage(photo.storage_key);',
    '    const changed = await transaction(async (client) => {',
    '        const updated = await client.query(clean',
    "            ? `UPDATE photos SET moderation_status='approved', moderation_reviewed_at=now(), moderation_reviewer_note=$2,",
    '                   auto_moderation_model=$3, auto_moderation_reason=$4, auto_moderation_claimed_at=NULL, auto_moderation_last_error=NULL',
    "          WHERE id=$1 AND moderation_status='pending' AND hidden_at IS NULL AND auto_moderation_reason=$5",
    '          RETURNING id`',
    "            : `UPDATE photos SET moderation_status='rejected', hidden_at=now(), moderation_reviewed_at=now(), moderation_reviewer_note=$2,",
    "                   removal_source='automatic', auto_moderation_model=$3, auto_moderation_reason=$4, auto_moderation_claimed_at=NULL, auto_moderation_last_error=NULL",
    "          WHERE id=$1 AND moderation_status='pending' AND hidden_at IS NULL AND auto_moderation_reason=$5",
    '          RETURNING id`, [photoId, `auto:${reason}`, label, reason, PHOTO_HOLD_REASON]);',
    '        if (!updated.rowCount)',
    '            return false;',
    '        await client.query(`INSERT INTO admin_audit_log (admin_label, action, target_type, target_id, target_device_id, notes)',
    "       VALUES ($1,$2,'photo',$3,$4,$5)`, [label, clean ? \"approve\" : \"reject\", photoId, photo.owner_device_id, input.summary]);",
    '        if (!clean)',
    '            await client.query(`INSERT INTO deletion_jobs (target_type, target_id, storage_provider, storage_key, next_attempt_at)',
    "         VALUES ('photo',$1,$2,$3,now()+interval '7 days')",
    '         ON CONFLICT (target_id) WHERE completed_at IS NULL DO NOTHING`, [photo.id, photo.storage_provider, photo.storage_key]);',
    '        await queuePhotoModerationNotification(client, {',
    '            animalId: photo.animal_id, recipientDeviceId: photo.owner_device_id,',
    '            eventType: clean ? "photo_approved" : "photo_rejected", photoId, reason',
    '        });',
    '        return true;',
    '    });',
    '    if (!changed) {',
    '        // Someone decided first: leave Flickr matching what the photo is now.',
    '        const current = await pool.query("SELECT moderation_status, hidden_at FROM photos WHERE id=$1", [photoId]);',
    '        const visible = current.rows[0]?.moderation_status === "approved" && !current.rows[0].hidden_at;',
    '        if (clean && !visible)',
    '            await storage.hideImage(photo.storage_key);',
    '        if (!clean && visible)',
    '            await storage.publishImage(photo.storage_key);',
    '        return reply.status(409).send({ error: "photo_review_conflict" });',
    '    }',
    '    return { ok: true, moderationStatus: clean ? "approved" : "rejected" };',
    '});',
    '',
].join('\n');

const APPEAL_SCHEMA = 'const appealDecisionSchema = z.object({\n';

// [name, the text in the deployed entry, what it becomes]
const ENTRY_REPLACEMENTS = Object.freeze([
    ['list worker note', '              p.auto_moderation_completed_at, p.auto_moderation_last_error,\n',
        '              p.auto_moderation_completed_at, p.auto_moderation_last_error,\n'
        + `              (SELECT l.notes FROM admin_audit_log l WHERE l.target_type='photo' AND l.target_id=p.id AND l.admin_label LIKE '${WORKER_LABEL}%'\n`
        + '                ORDER BY l.created_at DESC LIMIT 1) worker_note,\n'],
    ['list worker answer', '            autoModerationLastError: row.auto_moderation_last_error,\n',
        '            autoModerationLastError: row.auto_moderation_last_error, workerNote: row.worker_note ?? null,\n'],
    ['hold comment',
        '        // Back to 待審 (Hank, 2026-12-13): a photo the automatic check turned down under its thresholds before that day,\n'
        + '        // and the current rule would leave waiting for a person. See tools/stray-map-rebuild/photo-hold-return.cjs.\n',
        '        // Back to 待審 (Hank, 2026-12-13): a photo the automatic check turned down on its scores alone, which the current\n'
        + '        // rule leaves waiting for the Mac worker. See tools/stray-map-rebuild/photo-hold-return.cjs and photo-mac-review.cjs.\n'],
    ['worker verdict', APPEAL_SCHEMA, VERDICT + APPEAL_SCHEMA],
]);

const count = (text, part) => text.split(part).length - 1;

function apply(code, replacements, label, { done, needs = [], names = [] }) {
    if (typeof code !== 'string') throw new TypeError(`${label}_MODULE`);
    if (code.includes(done)) throw new Error(`${label}_ALREADY_APPLIED`);
    for (const need of needs) if (!code.includes(need)) throw new Error(`${label}_NEEDS ${need}`);
    for (const name of names) if (new RegExp(`\\b${name}\\b`).test(code)) throw new Error(`${label}_NAME_TAKEN ${name}`);
    let out = code;
    for (const [name, from, to] of replacements) {
        if (count(out, from) !== 1) throw new Error(`${label}_ANCHOR ${name}`);
        out = out.replace(from, () => to);
    }
    return out;
}

const applyPhotoSafetyMac = photoSafety => apply(photoSafety, SAFETY_REPLACEMENTS, 'PHOTO_SAFETY_MAC',
    { done: 'photo-mac-review.cjs', needs: ['PHOTO_HOLD_REASON'] });
const applyPhotoReviewMac = queue => apply(queue, QUEUE_REPLACEMENTS, 'PHOTO_REVIEW_MAC',
    { done: 'photo-mac-review.cjs', needs: ['holdForReview'] });
const applyPhotoMacReview = entry => apply(entry, ENTRY_REPLACEMENTS, 'PHOTO_MAC_REVIEW',
    { done: 'worker-verdict', needs: ['photo_not_holdable', 'PHOTO_HOLD_REASON', 'queuePhotoModerationNotification'],
        names: ['photoWorkerVerdictSchema', 'worker_note', 'workerNote'] });

// What these were made for (release 030b097d0) and what they turn into.
const PHOTO_SAFETY_SHA256 = '3a8a1dd2c06b01c106a5fdedba1083768e4a8e19c08b7f19535ddb2eaf246704';
const PHOTO_REVIEW_QUEUE_SHA256 = '2177d896650ae73ae5377b064f647a8fa511dd5dba037752e0d3993b543033b6';
const ENTRY_SHA256 = 'c0798452fb09ae47afeca24003a05b26eb5917ca0a5da5eec50b5668b8c03394';
const MAC_PHOTO_SAFETY_SHA256 = 'c5d8388be3a2c43cf872c6a4a8fc2ce9f12450d7dfc352fc02e492c505f900e2';
const MAC_PHOTO_REVIEW_QUEUE_SHA256 = 'faea47e036dc86191c67b4c7020b3481dfd8300ea2aac4c772bf81ba7d6f9311';
const MAC_ENTRY_SHA256 = 'f66533584b6b3c171b7b3e348cfd4fdbbf4a52665ef02d59d7b5888e3b5241d0';

module.exports = {
    applyPhotoSafetyMac, applyPhotoReviewMac, applyPhotoMacReview, VERDICT, WORKER_LABEL, MODEL,
    SAFETY_REPLACEMENTS, QUEUE_REPLACEMENTS, ENTRY_REPLACEMENTS,
    PHOTO_SAFETY_SHA256, PHOTO_REVIEW_QUEUE_SHA256, ENTRY_SHA256, MAC_PHOTO_SAFETY_SHA256, MAC_PHOTO_REVIEW_QUEUE_SHA256, MAC_ENTRY_SHA256,
};
