'use strict';
// Photo review in the AiHankApps hub (Hank, 2026-12-13: 「去增強中樞頁面的浪浪地圖, 要有照片給人工審核的介面, 我可以直接在
// 中樞上面作業, 舊的審核頁面可以移除」).
//
// The hub (EClaw backend/aihankapps-hub-stray-map-review.js) reviews through the App API's existing /v1/admin routes.
// What the App API needs for that, and what this change does to its entry (apps/api/server.text-pilot.mjs):
//
//   - The hub signs its requests instead of sending a token (Hank, 2026-12-13: 「能統一走中樞密鑰就走 沒必要再額外多一把金
//     鑰」): its Ed25519 key is derived from the hub's own secret, and the App API holds only the public half
//     (HUB_REVIEW_PUBLIC_KEY), which grants nothing. A signature covers the method, the path with its query, the body
//     and an expiry at most two minutes ahead, and is taken once. ADMIN_TOKEN works as before.
//   - A photo the automatic check or a moderator turned down can be put back ("restore"): published again, approved,
//     its pending deletion (7 days after the decision) cancelled, an open appeal on it closed as approved, and the person
//     who posted it told the photo is up, as an approved appeal does. Only while the image is still kept, the record it
//     belongs to is still there, and never for a photo its own poster removed.
//   - The photo list can be narrowed to photos that belong to a record or to ones that do not (`attached=yes|no`):
//     a photo uploaded for a report that was never created stays pending and nobody can see it, so it is not review
//     work. The counts say how many of the pending photos are like that, and every photo says when its image will be
//     deleted, or that it already was, and whether the record it belongs to was removed. A hidden photo is listed neither as waiting nor as approved, and the turned-down
//     count is the number of photos the turned-down list holds, so a count over a tab matches what the tab shows.
//   - The old review pages (/admin/photos and /admin/reports, which asked for the token in the browser) are gone; their
//     addresses send the browser to the hub. The emails about a new report or a photo appeal point there too.
//
// applyHubPhotoReview() turns the deployed entry into the new one and refuses an entry it does not recognise: every part
// it changes has to be found exactly once.

const HUB_URL = 'https://eclawbot.com/AiHankApps/hub/#app-stray-map';
// The public half of the hub's review key, from publicKey() in EClaw backend/aihankapps-hub-stray-map-review.js. It
// changes when the hub's secret (JWT_SECRET of the EClaw server) changes.
const HUB_REVIEW_PUBLIC_KEY = 'CxdRGuA_Kus7MXY-2cqJCIlrwjeoxf9obR73ngTHQNA';
const OLD_PAGES = Object.freeze(['/admin/photos', '/admin/photos/styles.css', '/admin/photos/app.js',
    '/admin/reports', '/admin/reports/styles.css', '/admin/reports/app.js']);
const OLD_PAGE_IMPORTS = [
    'import { adminPhotosCss, adminPhotosHtml, adminPhotosJs } from "./dist/adminPhotosPage.js";\n',
    'import { adminReportsCss, adminReportsHtml, adminReportsJs } from "./dist/adminReportsPage.js";\n',
].join('');
const PAGE_HEADERS_START = 'function adminPageHeaders(reply, contentType) {';
const REDIRECTS = [
    '// The review pages that were here (/admin/photos, /admin/reports) moved to the AiHankApps hub (Hank, 2026-12-13), which',
    '// reviews through the /v1/admin routes below. An old bookmark is sent there. See tools/stray-map-rebuild/hub-photo-review.cjs',
    '// in HankHuang0516/EClaw.',
    `const REVIEW_HUB_URL = "${HUB_URL}";`,
    'for (const oldPage of ["/admin/photos", "/admin/reports"])',
    '    app.get(oldPage, async (_request, reply) => reply.code(302).header("cache-control", "no-store").header("location", REVIEW_HUB_URL).send());',
].join('\n');

const RESTORE = [
    '    else if (input.decision === "restore") {',
    '        // Put back a photo the automatic check or a moderator turned down (Hank, 2026-12-13, from the hub): only while its',
    '        // image is kept, its record is there and its poster did not remove it. Publish first, as an approval does.',
    '        if (photo.moderation_status !== "rejected" || photo.removal_source === "user") {',
    '            return reply.status(409).send({ error: "photo_not_restorable" });',
    '        }',
    '        if (photo.image_deleted) {',
    '            return reply.status(409).send({ error: "photo_image_deleted" });',
    '        }',
    '        if (!photo.record_id || !photo.record_live) {',
    '            return reply.status(409).send({ error: "photo_record_removed" });',
    '        }',
    '        await storage.publishImage(photo.storage_key);',
    '        const changed = await transaction(async (client) => {',
    "            const updated = await client.query(`UPDATE photos SET moderation_status='approved', hidden_at=NULL, removal_source=NULL,",
    '                           moderation_reviewed_at=now(), moderation_reviewer_note=$2, auto_moderation_claimed_at=NULL',
    "          WHERE id=$1 AND moderation_status='rejected' AND removal_source IS DISTINCT FROM 'user'",
    '            AND NOT EXISTS (SELECT 1 FROM deletion_jobs job WHERE job.target_id=photos.id AND job.completed_at IS NOT NULL)',
    '          RETURNING id`, [photoId, input.note ? `restore:${input.note}`.slice(0, 200) : "restore"]);',
    '            if (!updated.rowCount)',
    '                return false;',
    '            await client.query("DELETE FROM deletion_jobs WHERE target_id=$1 AND completed_at IS NULL", [photoId]);',
    "            await client.query(`UPDATE photo_review_appeals SET status='approved', resolved_at=now(), moderator_note=$2",
    "          WHERE photo_id=$1 AND status IN ('open','reviewing')`, [photoId, input.note ?? \"restore\"]);",
    '            await queuePhotoModerationNotification(client, {',
    '                animalId: photo.record_id, recipientDeviceId: photo.owner_device_id,',
    '                eventType: "photo_approved", photoId, reason: input.note ?? "manual_restore",',
    '                notificationKey: randomUUID()',
    '            });',
    '            return true;',
    '        });',
    '        if (!changed) {',
    '            const current = await pool.query("SELECT moderation_status, hidden_at FROM photos WHERE id=$1", [photoId]);',
    '            if (!current.rows[0] || current.rows[0].moderation_status !== "approved" || current.rows[0].hidden_at) {',
    '                await storage.hideImage(photo.storage_key);',
    '            }',
    '            return reply.status(409).send({ error: "photo_review_conflict" });',
    '        }',
    '    }',
    '',
].join('\n');

const GUARD_FROM = [
    '// ============================================================================',
    '// Admin endpoints (G01/G02/G03). All require ADMIN_TOKEN in the',
    '// `x-admin-token` header; the token is compared in constant time.',
    '// ============================================================================',
    'const adminToken = process.env["ADMIN_TOKEN"] ?? "";',
    'const adminTokenOk = adminToken.length > 0;',
    'function requireAdmin(request, reply) {',
    '    if (!adminTokenOk) {',
    '',
].join('\n');

function hubGuard(publicKey) {
    return [
        '// ============================================================================',
        '// Admin endpoints (G01/G02/G03). All require ADMIN_TOKEN in the',
        '// `x-admin-token` header (compared in constant time), or the AiHankApps',
        '// hub\'s signature in `x-hub-signature`.',
        '// ============================================================================',
        'const adminToken = process.env["ADMIN_TOKEN"] ?? "";',
        'const adminTokenOk = adminToken.length > 0;',
        '// The AiHankApps hub signs its requests instead of sending a token (Hank, 2026-12-13: 「能統一走中樞密鑰就走 沒必要再額外',
        '// 多一把金鑰」). Its key is derived from the hub\'s own secret; this server holds only the public half, which grants',
        '// nothing. A signature covers the method, the address, the body and an expiry at most two minutes ahead, and is taken',
        '// once. See tools/stray-map-rebuild/hub-photo-review.cjs in HankHuang0516/EClaw.',
        `const HUB_REVIEW_KEY = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from("${publicKey}", "base64url")]), format: "der", type: "spki" });`,
        'const hubReviewTaken = new Map();',
        'function hubSigned(request) {',
        '    const signed = /^v1\\.(\\d{10})\\.([\\w-]{22})\\.([\\w-]{86})$/.exec(String(request.headers["x-hub-signature"]));',
        '    const now = Math.floor(Date.now() / 1000);',
        '    if (!signed || Number(signed[1]) < now || Number(signed[1]) > now + 120 || hubReviewTaken.has(signed[2]))',
        '        return false;',
        '    const body = request.body == null ? "" : JSON.stringify(request.body);',
        '    const message = ["aihankapps-hub/stray-map-review/v1", request.method, request.url, signed[1], signed[2],',
        '        createHash("sha256").update(body).digest("hex")].join("\\n");',
        '    if (!verifySignature(null, Buffer.from(message), HUB_REVIEW_KEY, Buffer.from(signed[3], "base64url")))',
        '        return false;',
        '    for (const [nonce, expires] of hubReviewTaken)',
        '        if (expires < now)',
        '            hubReviewTaken.delete(nonce);',
        '    hubReviewTaken.set(signed[2], Number(signed[1]));',
        '    return true;',
        '}',
        'function requireAdmin(request, reply) {',
        '    // A request that carries the hub\'s signature is judged by it alone.',
        '    if (request.headers["x-hub-signature"] !== undefined) {',
        '        if (hubSigned(request))',
        '            return true;',
        '        reply.status(401).send({ error: "admin_unauthorized" });',
        '        return false;',
        '    }',
        '    if (!adminTokenOk) {',
        '',
    ].join('\n');
}

// [name, the text in the deployed entry, what it becomes]
const REPLACEMENTS = Object.freeze([
    ['old page imports', OLD_PAGE_IMPORTS, 'import { createHash, createPublicKey, randomUUID, verify as verifySignature } from "node:crypto";\n'],
    ['admin guard', GUARD_FROM, hubGuard(HUB_REVIEW_PUBLIC_KEY)],
    ['report email', '請於 24 小時內到管理後台處理。', `請於 24 小時內到管理中樞處理：${HUB_URL}`],
    ['appeal email', '請於 3 個工作日內到管理後台處理。', `請於 3 個工作日內到管理中樞處理：${HUB_URL}`],
    ['list filter', '    status: z.enum(["pending", "approved", "rejected"]).default("pending"),\n',
        '    status: z.enum(["pending", "approved", "rejected"]).default("pending"),\n    attached: z.enum(["any", "yes", "no"]).default("any"),\n'],
    ['list deletion', '              p.auto_moderation_completed_at, p.auto_moderation_last_error,\n',
        '              p.auto_moderation_completed_at, p.auto_moderation_last_error,\n'
        + '              (SELECT min(job.next_attempt_at) FROM deletion_jobs job WHERE job.target_id=p.id AND job.completed_at IS NULL) deletion_at,\n'
        + '              EXISTS (SELECT 1 FROM deletion_jobs job WHERE job.target_id=p.id AND job.completed_at IS NOT NULL) image_deleted,\n'
        + '              a.deleted_at IS NOT NULL record_removed,\n'],
    // The list and the counts above its tabs follow one rule: a hidden photo is neither waiting nor approved, and the
    // turned-down ones are the rejected photos their poster did not remove.
    ['list attached', "          AND ($1<>'rejected' OR p.removal_source IS DISTINCT FROM 'user')\n",
        "          AND ($1<>'rejected' OR p.removal_source IS DISTINCT FROM 'user')\n"
        + "          AND ($1='rejected' OR p.hidden_at IS NULL)\n"
        + "          AND ($4='any' OR ($4='yes') = (COALESCE(p.animal_id, sighting.animal_id) IS NOT NULL))\n"],
    ['list parameters', '[query.status, query.limit, query.offset]', '[query.status, query.limit, query.offset, query.attached]'],
    ['list counts', "              count(*) FILTER (WHERE moderation_status='approved' AND hidden_at IS NULL)::int approved,\n",
        "              count(*) FILTER (WHERE moderation_status='pending' AND hidden_at IS NULL AND animal_id IS NULL AND sighting_id IS NULL)::int \"pendingUnattached\",\n"
        + "              count(*) FILTER (WHERE moderation_status='approved' AND hidden_at IS NULL)::int approved,\n"],
    ['rejected count', "              count(*) FILTER (WHERE (moderation_status='rejected' OR hidden_at IS NOT NULL)\n"
        + "                                AND removal_source IS DISTINCT FROM 'user')::int rejected\n",
    "              count(*) FILTER (WHERE moderation_status='rejected' AND removal_source IS DISTINCT FROM 'user')::int rejected\n"],
    ['list rows', '            autoModerationLastError: row.auto_moderation_last_error,\n',
        '            autoModerationLastError: row.auto_moderation_last_error,\n'
        + '            deletionAt: row.deletion_at ? new Date(row.deletion_at).toISOString() : null, imageDeleted: row.image_deleted === true,\n'
        + '            recordRemoved: row.record_removed === true,\n'],
    ['decision values', '    decision: z.enum(["approve", "reject", "hide"]),\n', '    decision: z.enum(["approve", "reject", "hide", "restore"]),\n'],
    ['decision note', '    if (value.decision !== "approve" && !value.note) {\n',
        '    if ((value.decision === "reject" || value.decision === "hide") && !value.note) {\n'],
    ['decision photo',
        '    const result = await pool.query(`SELECT id, animal_id, storage_provider, storage_key, owner_device_id, moderation_status, hidden_at FROM photos\n'
        + '      WHERE id=$1`, [photoId]);\n',
        '    const result = await pool.query(`SELECT p.id, p.animal_id, p.storage_provider, p.storage_key, p.owner_device_id, p.moderation_status, p.hidden_at,\n'
        + '            p.removal_source, COALESCE(p.animal_id, sighting.animal_id) record_id,\n'
        + '            EXISTS (SELECT 1 FROM animals a WHERE a.id=COALESCE(p.animal_id, sighting.animal_id) AND a.deleted_at IS NULL) record_live,\n'
        + '            EXISTS (SELECT 1 FROM deletion_jobs job WHERE job.target_id=p.id AND job.completed_at IS NOT NULL) image_deleted\n'
        + '       FROM photos p LEFT JOIN sightings sighting ON sighting.id=p.sighting_id\n'
        + '      WHERE p.id=$1`, [photoId]);\n'],
    ['decision restore', '    else {\n        if (photo.moderation_status !== "approved" || photo.hidden_at) {\n            return reply.status(409).send({ error: "photo_not_visible" });\n',
        RESTORE + '    else {\n        if (photo.moderation_status !== "approved" || photo.hidden_at) {\n            return reply.status(409).send({ error: "photo_not_visible" });\n'],
    ['decision answer', '    return { ok: true, moderationStatus: input.decision === "approve" ? "approved" : "rejected" };\n',
        '    return { ok: true, moderationStatus: input.decision === "approve" || input.decision === "restore" ? "approved" : "rejected" };\n'],
]);

const count = (text, part) => text.split(part).length - 1;

// The old pages: the function that wrote their headers, then one route per page file, in this order.
function replaceOldPages(entry) {
    const lines = entry.split('\n');
    const start = lines.indexOf(PAGE_HEADERS_START);
    if (start < 0 || count(entry, PAGE_HEADERS_START) !== 1) throw new Error('HUB_PHOTO_REVIEW_OLD_PAGES');
    const end = lines.indexOf('}', start);
    if (end < 0 || end - start > 12) throw new Error('HUB_PHOTO_REVIEW_OLD_PAGES');
    OLD_PAGES.forEach((page, index) => {
        if (!lines[end + 1 + index].startsWith(`app.get("${page}", async (_request, reply) => adminPageHeaders(reply, `)) throw new Error(`HUB_PHOTO_REVIEW_OLD_PAGE ${page}`);
    });
    lines.splice(start, end - start + 1 + OLD_PAGES.length, REDIRECTS);
    const out = lines.join('\n');
    if (out.includes('adminPageHeaders') || out.includes('adminPhotos') || out.includes('adminReports')) throw new Error('HUB_PHOTO_REVIEW_OLD_PAGES_LEFT');
    return out;
}

// hubPublicKey: only for a test entry, signed by a test key; a release carries HUB_REVIEW_PUBLIC_KEY.
function applyHubPhotoReview(entry, { hubPublicKey = HUB_REVIEW_PUBLIC_KEY } = {}) {
    if (typeof entry !== 'string') throw new TypeError('HUB_PHOTO_REVIEW_ENTRY');
    if (typeof hubPublicKey !== 'string' || !/^[\w-]{43}$/.test(hubPublicKey) || Buffer.from(hubPublicKey, 'base64url').length !== 32) throw new Error('HUB_PHOTO_REVIEW_PUBLIC_KEY');
    if (entry.includes('REVIEW_HUB_URL') || entry.includes('photo_not_restorable') || entry.includes('x-hub-signature')) throw new Error('HUB_PHOTO_REVIEW_ALREADY_APPLIED');
    if (entry.includes('node:crypto')) throw new Error('HUB_PHOTO_REVIEW_CRYPTO_IMPORT');
    for (const name of ['createHash', 'createPublicKey', 'verifySignature', 'HUB_REVIEW_KEY', 'hubReviewTaken', 'hubSigned']) {
        if (new RegExp(`\\b${name}\\b`).test(entry)) throw new Error(`HUB_PHOTO_REVIEW_NAME_TAKEN ${name}`);
    }
    let out = entry;
    for (const [name, from, fixed] of REPLACEMENTS) {
        const to = name === 'admin guard' ? hubGuard(hubPublicKey) : fixed;
        if (count(out, from) !== 1) throw new Error(`HUB_PHOTO_REVIEW_ANCHOR ${name}`);
        out = out.replace(from, () => to);
    }
    return replaceOldPages(out);
}

// The deployed entry this was made for (release 49e539723, the phone rule) and what it turns into.
const ENTRY_SHA256 = 'd8c52ccdaf605a114cd718efe74274dcda157e9dd90aaf987ba140c600a684b2';
const PATCHED_ENTRY_SHA256 = '418e1424c5b0a656df07fc331248afc2b4e98f813e75c75166ee0951f3d86500';

module.exports = { applyHubPhotoReview, hubGuard, HUB_URL, HUB_REVIEW_PUBLIC_KEY, OLD_PAGES, REPLACEMENTS, PAGE_HEADERS_START, ENTRY_SHA256, PATCHED_ENTRY_SHA256 };
