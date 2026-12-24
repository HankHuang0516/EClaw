'use strict';
// Gives the App API the web map's rules for what a marked animal's record may say (backend/aihankapps-stray-map-text.js):
// a notice about a pet lost more than 90 days ago is not "recently seen", house numbers and phone numbers are not
// shown, and a place is shown to about 100 metres. Only what is sent out changes; nothing in the database does.
// The rules are copied byte for byte into the release, so there is one set of them; the entry and the share page are
// changed at a few places, each of which must be found exactly once in the exact files that are live.
//   node tools/stray-map-app-api/honest-output.cjs <release folder>/upload
// See README.md for making, checking, deploying and rolling back a release.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const RULES = path.join(__dirname, '../../backend/aihankapps-stray-map-text.js');
const RULES_SHA256 = 'bfb1018b0ea77709e591bceb79882af66660cb8127d37a71478b90e2ac9096bd';
// The live release of 2026-12-13 (edfecb59e, Railway 529e2708), and the same files with this change.
const ENTRY_SHA256 = 'f66533584b6b3c171b7b3e348cfd4fdbbf4a52665ef02d59d7b5888e3b5241d0', HONEST_ENTRY_SHA256 = '86b1e9a577d261ab720342e59daa445312c5d94dd98bd3b59bd6e56c2ca07a1e';
const SHARE_SHA256 = 'c2c524952656c701700c41d64498929e535632bd9bbbaa9f072dab2a2853cb9c', HONEST_SHARE_SHA256 = '1cb8e505fced47593ca9df43fbef09bcfc18a58993e5f99c97ede0aa08939f88';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function replaced(text, changes) {
    for (const [from, to] of changes) {
        const times = text.split(from).length - 1;
        if (times !== 1) throw new Error(`found ${times} times, not once: ${from.slice(0, 90)}`);
        text = text.replace(from, () => to);
    }
    return text;
}
const HELPERS = `
// ============================================================================
// What a record may say when it is read (2026-12-24). Most records are lost-pet notices copied from other sites,
// some ten years old, stored with the day they were copied as "last seen". The rules are the web map's, copied byte for
// byte: HankHuang0516/EClaw backend/aihankapps-stray-map-text.js, by tools/stray-map-app-api/honest-output.cjs. The
// database keeps what was stored, a reader's own records are shown as they wrote them, and so is what App users marked.
// ============================================================================
const { forApp } = strayText;
// The devices that copy from other sites, not people: nobody marks this many animals by hand.
const COLLECTED_FROM = 500, COLLECTORS_FOR_MS = 10 * 60 * 1000;
let collectors = { at: 0, ids: new Set(), reading: null };
async function collectorDevices() {
    if (Date.now() - collectors.at < COLLECTORS_FOR_MS)
        return collectors.ids;
    collectors.reading ??= pool.query("SELECT created_by_device_id FROM animals GROUP BY created_by_device_id HAVING count(*) >= $1", [COLLECTED_FROM])
        .then((result) => { collectors.ids = new Set(result.rows.map((row) => row.created_by_device_id)); collectors.at = Date.now(); })
        // The notices are known by their own words; only copied reports of strays wait for the next try, a minute later.
        .catch((error) => { app.log.error(error, "collector devices could not be read"); collectors.at = Date.now() - COLLECTORS_FOR_MS + 60000; })
        .finally(() => { collectors.reading = null; });
    if (!collectors.at)
        await collectors.reading;
    return collectors.ids;
}
const shownTo = (viewer, copied) => (record, creator) => forApp(record, { mine: Boolean(viewer) && creator === viewer, collected: copied.has(creator) });
// The statuses a reader may find under a stored one: an old notice stored as "recently seen" reads "not seen recently".
const CHANGING = ["recently_seen", "not_seen_recently", "unknown"];
`;
const ENTRY_CHANGES = [
    ['import { loadSharedAnimal, renderSharedAnimal,', 'import strayText from "./dist/strayText.cjs";\nimport { loadSharedAnimal, renderSharedAnimal,'],
    ['const visibleAnimalsFilter = (viewerParameter) => `', `${HELPERS.trimStart()}const visibleAnimalsFilter = (viewerParameter) => \``],
    // The map: a reader who asks for some statuses is answered by what the records read, not by what is stored, so all
    // that may read so are looked at, four answers' worth at most.
    ['    const viewer = deviceId(request);\n    const result = await pool.query(`SELECT a.id, a.type, a.status, a.condition, a.description, a.city, a.district, a.created_by_device_id,\n            ST_Y(s.location::geometry) AS latitude, ST_X(s.location::geometry) AS longitude,\n            s.seen_at AS last_seen_at,\n            (SELECT COALESCE(p.thumbnail_url, p.url) FROM photos p\n              LEFT JOIN sightings ps ON ps.id = p.sighting_id\n              WHERE p.animal_id = a.id AND p.moderation_status=\'approved\' AND p.hidden_at IS NULL AND p.sensitive_content=false\n              ORDER BY ps.seen_at DESC NULLS LAST, p.sort_order ASC, p.created_at DESC LIMIT 1) AS photo_url,\n            EXISTS',
        '    const viewer = deviceId(request);\n    const byStatus = CHANGING.some((status) => requestedStatuses.includes(status)) && !CHANGING.every((status) => requestedStatuses.includes(status));\n    const storedStatuses = byStatus ? [...new Set([...requestedStatuses, ...CHANGING])] : requestedStatuses;\n    const result = await pool.query(`SELECT a.id, a.type, a.status, a.condition, a.description, a.city, a.district, a.created_by_device_id,\n            ST_Y(s.location::geometry) AS latitude, ST_X(s.location::geometry) AS longitude,\n            s.seen_at AS last_seen_at,\n            (SELECT COALESCE(p.thumbnail_url, p.url) FROM photos p\n              LEFT JOIN sightings ps ON ps.id = p.sighting_id\n              WHERE p.animal_id = a.id AND p.moderation_status=\'approved\' AND p.hidden_at IS NULL AND p.sensitive_content=false\n              ORDER BY ps.seen_at DESC NULLS LAST, p.sort_order ASC, p.created_at DESC LIMIT 1) AS photo_url,\n            EXISTS'],
    ['      LIMIT 1000`, [requestedTypes, query.south, query.north, query.west, query.east, requestedStatuses, requestedConditions, requestedEarTipped, requestedSterilizations, query.seenWithinMinutes ?? null, viewer]);\n    return result.rows.map(mapSummary);',
        '      LIMIT $12`, [requestedTypes, query.south, query.north, query.west, query.east, storedStatuses, requestedConditions, requestedEarTipped, requestedSterilizations, query.seenWithinMinutes ?? null, viewer, byStatus ? 4000 : 1000]);\n    const shown = shownTo(viewer, await collectorDevices());\n    const records = result.rows.map((row) => shown(mapSummary(row), row.created_by_device_id));\n    return byStatus ? records.filter((record) => requestedStatuses.includes(record.status)).slice(0, 1000) : records;'],
    ['    return result.rows.map((row) => ({ ...mapSummary(row), distanceMeters: Number(row.distance_meters) }));',
        '    const shown = shownTo(viewer, await collectorDevices());\n    return result.rows.map((row) => ({ ...shown(mapSummary(row), row.created_by_device_id), distanceMeters: Number(row.distance_meters) }));'],
    ['    const isMine = row.created_by_device_id === owner;\n    return {\n        ...mapSummary(row),', '    const isMine = row.created_by_device_id === owner;\n    const shown = shownTo(owner, await collectorDevices());\n    return {\n        ...shown(mapSummary(row), row.created_by_device_id),'],
    // The search: the words around what was found, cut after the house numbers are out, so none is cut in half and left.
    ['       SELECT a.id, a.type, a.description, a.city, a.district, l.location,\n              CASE', '       SELECT a.id, a.type, a.status, a.condition, a.description, a.city, a.district, a.created_by_device_id, l.location,\n              CASE'],
    ['     SELECT id animal_id, type, left(snippet,160) snippet, city, district,', '     SELECT id animal_id, type, status, condition, description, created_by_device_id, snippet, city, district,'],
    ['    return result.rows.map((row) => ({ animalId: row.animal_id, type: row.type, snippet: row.snippet, city: row.city, district: row.district, latitude: Number(row.latitude), longitude: Number(row.longitude), rank: Number(row.rank) }));',
        '    const shown = shownTo(viewer, await collectorDevices());\n    return result.rows.map((row) => {\n        // What was found may be a comment: whether the record is a notice is told by its own words.\n        const notice = shown({ ...row, latitude: Number(row.latitude), longitude: Number(row.longitude), lastSeenAt: null }, row.created_by_device_id);\n        const snippet = notice.description === row.description ? row.snippet : strayText.mask(row.snippet);\n        return { animalId: row.animal_id, type: row.type, snippet: [...snippet].slice(0, 160).join(""), city: row.city, district: notice.district, latitude: notice.latitude, longitude: notice.longitude, rank: Number(row.rank) };\n    });'],
    ['    const animal = await loadSharedAnimal(pool, id.data, query.data.sort, query.data.page);\n', '    const stored = await loadSharedAnimal(pool, id.data, query.data.sort, query.data.page);\n    // A page anybody may open: nobody\'s own.\n    const animal = stored && shownTo(null, await collectorDevices())({ ...stored, latitude: Number(stored.latitude), longitude: Number(stored.longitude), lastSeenAt: new Date(stored.last_seen_at).toISOString() }, stored.created_by_device_id);\n'],
];
const SHARE_CHANGES = [
    ['a.ear_tipped,a.sterilization_status,\n', 'a.ear_tipped,a.sterilization_status,a.created_by_device_id,\n'],
];
const applyEntry = text => replaced(text, ENTRY_CHANGES);
const applySharePage = text => replaced(text, SHARE_CHANGES);

function applyTo(upload) {
    const api = path.join(upload, 'apps/api'), entry = path.join(api, 'server.text-pilot.mjs'), share = path.join(api, 'dist/sharePage.js');
    const rules = fs.readFileSync(RULES);
    const [entryNow, shareNow] = [entry, share].map(file => fs.readFileSync(file, 'utf8'));
    if (sha(rules) !== RULES_SHA256) throw new Error('the rules are not the ones this was made for: update RULES_SHA256 after reading the change');
    if (sha(entryNow) !== ENTRY_SHA256 || sha(shareNow) !== SHARE_SHA256) throw new Error('this is not the release this change was made for');
    const entryNew = applyEntry(entryNow), shareNew = applySharePage(shareNow);
    if (sha(entryNew) !== HONEST_ENTRY_SHA256 || sha(shareNew) !== HONEST_SHARE_SHA256) throw new Error('the changed files are not the reviewed ones');
    fs.writeFileSync(path.join(api, 'dist/strayText.cjs'), rules);
    fs.writeFileSync(entry, entryNew); fs.writeFileSync(share, shareNew);
}
module.exports = { applyEntry, applySharePage, applyTo, RULES_SHA256, ENTRY_SHA256, HONEST_ENTRY_SHA256, SHARE_SHA256, HONEST_SHARE_SHA256 };
if (require.main === module) { applyTo(path.resolve(process.argv[2] || '')); console.log('changed: server.text-pilot.mjs, dist/sharePage.js; added: dist/strayText.cjs'); }
