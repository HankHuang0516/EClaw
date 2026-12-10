'use strict';
// Report admin key (Hank, 2026-12-11: "給我浪浪地圖通報數量沒有上限的管理者模式+key").
//
// A request to the App API that carries the key in the `x-report-admin-key` header is not counted by the hourly
// limits on the three requests a report is made of: creating a record (12 an hour), uploading a photo for it (30 an
// hour) and reporting a sighting (30 an hour). Nothing else about those requests changes: terms acceptance, device
// bans, the content check, photo review and the ten minutes between two sightings of one animal still apply, and no
// other request is affected.
//
// The key is only ever in the service's REPORT_ADMIN_KEY variable. While that is unset or shorter than 32 characters
// the header does nothing. The header is compared with the same equal-length, constant-time comparison the server
// already uses for its moderation token.
//
// The App API is deployed as a package whose entry (apps/api/server.text-pilot.mjs) is carried from release to
// release; applyReportAdminKey() turns an entry without the key into one with it, and refuses an entry it does not
// recognise rather than leave a limit half lifted.

const HEADER = 'x-report-admin-key';
const VARIABLE = 'REPORT_ADMIN_KEY';
const MINIMUM_LENGTH = 32;
const ANCHOR = 'const deviceIdSchema = z.uuid();';
const ALLOWED = 'reportAdminKeyAllowed';
const ROUTES = Object.freeze([
    ['POST /v1/animals', 'app.post("/v1/animals", { config: { rateLimit: { max: 12, timeWindow: "1 hour" } } }'],
    ['POST /v1/animals/:animalId/sightings', 'app.post("/v1/animals/:animalId/sightings", { config: { rateLimit: { max: 30, timeWindow: "1 hour" } } }'],
    ['POST /v1/uploads', 'app.post("/v1/uploads", { config: { rateLimit: { max: 30, timeWindow: "1 hour" } } }'],
]);
const BLOCK = [
    '// Report admin key: requests carrying it are not counted by the hourly report limits below. See',
    '// tools/stray-map-rebuild/report-admin-key.cjs in HankHuang0516/EClaw.',
    `const reportAdminKey = String(process.env["${VARIABLE}"] ?? "");`,
    `const ${ALLOWED} = (request) => {`,
    `    const provided = request.headers["${HEADER}"];`,
    `    if (reportAdminKey.length < ${MINIMUM_LENGTH} || typeof provided !== "string" || provided.length !== reportAdminKey.length)`,
    '        return false;',
    '    return timingSafeEqual(provided, reportAdminKey);',
    '};',
    '',
].join('\n');

const count = (text, part) => text.split(part).length - 1;

function applyReportAdminKey(entry) {
    if (typeof entry !== 'string') throw new TypeError('REPORT_ADMIN_KEY_ENTRY');
    if (entry.includes(ALLOWED)) throw new Error('REPORT_ADMIN_KEY_ALREADY_APPLIED');
    if (count(entry, ANCHOR) !== 1) throw new Error('REPORT_ADMIN_KEY_ANCHOR');
    // The comparison is the server's own function declaration, so it is there for the block to call.
    if (count(entry, 'function timingSafeEqual(a, b) {') !== 1) throw new Error('REPORT_ADMIN_KEY_COMPARISON');
    let out = entry.replace(ANCHOR, () => BLOCK + ANCHOR);
    for (const [name, line] of ROUTES) {
        if (count(out, line) !== 1) throw new Error(`REPORT_ADMIN_KEY_ROUTE ${name}`);
        out = out.replace(line, () => line.replace('timeWindow: "1 hour" }', `timeWindow: "1 hour", allowList: ${ALLOWED} }`));
    }
    return out;
}

module.exports = { applyReportAdminKey, HEADER, VARIABLE, MINIMUM_LENGTH, ROUTES };
