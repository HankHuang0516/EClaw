'use strict';
// Gives the App API the web map's rules for what a marked animal's record may say (backend/aihankapps-stray-map-text.js):
// a notice about a pet lost more than 90 days ago is not "recently seen", house numbers and phone numbers are not
// shown, and a place is shown to about 100 metres. Only what is sent out changes; nothing in the database does.
// It also has the App API say what only its database knows: which records were copied from other sites, whether anybody
// has seen the animal since, and that there is a photo that may show an injured animal, which it never puts in a list.
// The rules are copied byte for byte into the release, so there is one set of them; the entry and the share page are
// changed at a few places, each of which must be found exactly once in the exact files that are live.
//   node tools/stray-map-app-api/honest-output.cjs <release folder>/upload
// See README.md for making, checking, deploying and rolling back a release.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const RULES = path.join(__dirname, '../../backend/aihankapps-stray-map-text.js');
const YEARS_NAME = 'aihankapps-stray-map-years.json', YEARS = path.join(__dirname, '../../backend', YEARS_NAME);
const RULES_SHA256 = '436a8efdae0d6ac43b10004d6efeccb9f718e5aac8e507f17c3c4a693f3faf99';
// The live release of 2026-12-24 (fe44f615, Railway 2d22dff6), and the same files with this change.
const ENTRY_SHA256 = '86b1e9a577d261ab720342e59daa445312c5d94dd98bd3b59bd6e56c2ca07a1e', NEW_ENTRY_SHA256 = 'fc818c748997ef6af108dbd717767e944898f6df5aa2848a93d66200472d5ab3';
const SHARE_SHA256 = '1cb8e505fced47593ca9df43fbef09bcfc18a58993e5f99c97ede0aa08939f88', NEW_SHARE_SHA256 = '9e74d528f35c0b41d66200b8dad070aaed0de1c1a01f0bcbdec3b0df2be1a5bf';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// [what is there, what is there instead, how often it is there: once unless it says otherwise]
function replaced(text, changes) {
    for (const [from, to, times = 1] of changes) {
        const found = text.split(from).length - 1;
        if (found !== times) throw new Error(`found ${found} times, not ${times}: ${from.slice(0, 90)}`);
        text = text.split(from).join(to);
    }
    return text;
}
const ENTRY_CHANGES = [
    // Who copies: known by how many records a device made, or by three of them within ten seconds. Until that has been
    // read once nobody knows, and "not known" is what is said, never "nobody copies".
    ['// The devices that copy from other sites, not people: nobody marks this many animals by hand.\nconst COLLECTED_FROM = 500, COLLECTORS_FOR_MS = 10 * 60 * 1000;\nlet collectors = { at: 0, ids: new Set(), reading: null };',
        '// The devices that copy from other sites, not people: nobody marks this many animals by hand, nor three in ten seconds.\nconst COLLECTED_FROM = 500, THREE_WITHIN_SECONDS = 10, COLLECTORS_FOR_MS = 10 * 60 * 1000;\nlet collectors = { at: 0, ids: null, reading: null };'],
    ['pool.query("SELECT created_by_device_id FROM animals GROUP BY created_by_device_id HAVING count(*) >= $1", [COLLECTED_FROM])',
        'pool.query(`SELECT created_by_device_id FROM (SELECT created_by_device_id,\n            created_at - lag(created_at, 2) OVER (PARTITION BY created_by_device_id ORDER BY created_at) AS three_took FROM animals) made\n      GROUP BY created_by_device_id HAVING count(*) >= $1 OR min(three_took) < make_interval(secs => $2)`, [COLLECTED_FROM, THREE_WITHIN_SECONDS])'],
    ['const shownTo = (viewer, copied) => (record, creator) => forApp(record, { mine: Boolean(viewer) && creator === viewer, collected: copied.has(creator) });',
        `// collected: copied from another site. sighted: the last sighting is somebody's, not the moment it was copied.
const toldOf = (copied, creator, seenBy) => ({ collected: copied ? copied.has(creator) : null, sighted: copied ? !copied.has(seenBy) : null });
const shownTo = (viewer, copied) => (record, creator, seenBy = creator) => forApp(record, { mine: Boolean(viewer) && creator === viewer, ...toldOf(copied, creator, seenBy) });
// A row as it is sent: the record, and what its words cannot say.
const sentTo = (viewer, copied) => (row) => ({
    ...shownTo(viewer, copied)(mapSummary(row), row.created_by_device_id, row.last_seen_by),
    ...toldOf(copied, row.created_by_device_id, row.last_seen_by), hasSensitivePhoto: row.has_sensitive_photo === true
});
// A photo that may show an injured animal is not put in a list, only that there is one.
const HAS_SENSITIVE_PHOTO = \`EXISTS (SELECT 1 FROM photos hp
              WHERE hp.animal_id = a.id AND hp.moderation_status='approved' AND hp.hidden_at IS NULL AND hp.sensitive_content) AS has_sensitive_photo\`;`],
    // The map and nearby.
    ['            s.seen_at AS last_seen_at,\n', '            s.seen_at AS last_seen_at, s.created_by_device_id AS last_seen_by, ${HAS_SENSITIVE_PHOTO},\n', 2],
    ['         SELECT location, seen_at FROM sightings\n          WHERE animal_id = a.id ORDER BY seen_at DESC LIMIT 1\n', '         SELECT location, seen_at, created_by_device_id FROM sightings\n          WHERE animal_id = a.id ORDER BY seen_at DESC LIMIT 1\n'],
    ['       JOIN LATERAL (SELECT location, seen_at FROM sightings WHERE animal_id = a.id ORDER BY seen_at DESC LIMIT 1) s ON true\n      WHERE a.deleted_at IS NULL AND a.type = $3\n',
        '       JOIN LATERAL (SELECT location, seen_at, created_by_device_id FROM sightings WHERE animal_id = a.id ORDER BY seen_at DESC LIMIT 1) s ON true\n      WHERE a.deleted_at IS NULL AND a.type = $3\n'],
    ['    const shown = shownTo(viewer, await collectorDevices());\n    const records = result.rows.map((row) => shown(mapSummary(row), row.created_by_device_id));\n',
        '    const records = result.rows.map(sentTo(viewer, await collectorDevices()));\n'],
    ['    const shown = shownTo(viewer, await collectorDevices());\n    return result.rows.map((row) => ({ ...shown(mapSummary(row), row.created_by_device_id), distanceMeters: Number(row.distance_meters) }));',
        '    const sent = sentTo(viewer, await collectorDevices());\n    return result.rows.map((row) => ({ ...sent(row), distanceMeters: Number(row.distance_meters) }));'],
    // One record.
    ['            s.seen_at last_seen_at, (SELECT count(*)::int FROM sightings WHERE animal_id=a.id) sightings_count,\n',
        '            s.seen_at last_seen_at, s.created_by_device_id last_seen_by, ${HAS_SENSITIVE_PHOTO}, (SELECT count(*)::int FROM sightings WHERE animal_id=a.id) sightings_count,\n'],
    ['       JOIN LATERAL (SELECT location, seen_at FROM sightings WHERE animal_id=a.id ORDER BY seen_at DESC LIMIT 1) s ON true\n      WHERE a.id=$1 AND a.deleted_at IS NULL\n        AND NOT EXISTS',
        '       JOIN LATERAL (SELECT location, seen_at, created_by_device_id FROM sightings WHERE animal_id=a.id ORDER BY seen_at DESC LIMIT 1) s ON true\n      WHERE a.id=$1 AND a.deleted_at IS NULL\n        AND NOT EXISTS'],
    ['    const shown = shownTo(owner, await collectorDevices());\n    return {\n        ...shown(mapSummary(row), row.created_by_device_id),\n',
        '    const sent = sentTo(owner, await collectorDevices());\n    return {\n        ...sent(row),\n'],
    // The shared page: it says "last seen" only of what somebody saw.
    ['    // A page anybody may open: nobody\'s own.\n    const animal = stored && shownTo(null, await collectorDevices())({ ...stored, latitude: Number(stored.latitude), longitude: Number(stored.longitude), lastSeenAt: new Date(stored.last_seen_at).toISOString() }, stored.created_by_device_id);\n',
        '    // A page anybody may open: nobody\'s own.\n    const copied = await collectorDevices();\n    const animal = stored && { ...shownTo(null, copied)({ ...stored, latitude: Number(stored.latitude), longitude: Number(stored.longitude), lastSeenAt: new Date(stored.last_seen_at).toISOString() }, stored.created_by_device_id, stored.last_seen_by), ...toldOf(copied, stored.created_by_device_id, stored.last_seen_by) };\n'],
];
// The web map's own words for the moment a record was put here, and for somebody who gave no name.
const SHARE_WORDS = [['最後目擊', '整理上網', '匿名'], ['最后目击', '整理上网', '匿名'], ['Last seen', 'Added here', 'Anonymous'], ['最終目撃', '掲載', '匿名'],
    ['마지막 목격', '등록', '익명'], ['พบล่าสุด', 'เพิ่มที่นี่', 'ไม่ระบุชื่อ'], ['Lần cuối nhìn thấy', 'Đưa lên đây', 'Ẩn danh'], ['Terakhir terlihat', 'Ditambahkan', 'Anonim']];
const SHARE_CHANGES = [
    ...SHARE_WORDS.map(([seen, added, nobody]) => [` lastSeen: "${seen}",`, ` lastSeen: "${seen}", addedHere: "${added}", anonymous: "${nobody}",`]),
    ['            s.seen_at last_seen_at,\n', '            s.seen_at last_seen_at,s.created_by_device_id last_seen_by,\n'],
    ['(SELECT location,seen_at FROM sightings WHERE', '(SELECT location,seen_at,created_by_device_id FROM sightings WHERE'],
    ['function sharePageLink(', 'const personName = (name, t) => /^\\s*(?:anonymous)?\\s*$/i.test(String(name ?? "")) ? t.anonymous : name;\nfunction sharePageLink('],
    ['    const preview = `${place} · ${t.lastSeen}:', '    const seen = animal.sighted === false ? t.addedHere : t.lastSeen;\n    const preview = `${place} · ${seen}:'],
    ['◷ ${escapeHtml(t.lastSeen)} ·', '◷ ${escapeHtml(seen)} ·'],
    ['escapeHtml(animal.reporter_name)', 'escapeHtml(personName(animal.reporter_name, t))'],
    ['escapeHtml(comment.display_name)', 'escapeHtml(personName(comment.display_name, t))'],
];
const applyEntry = text => replaced(text, ENTRY_CHANGES);
const applySharePage = text => replaced(text, SHARE_CHANGES);

function applyTo(upload) {
    const api = path.join(upload, 'apps/api'), entry = path.join(api, 'server.text-pilot.mjs'), share = path.join(api, 'dist/sharePage.js');
    const rules = fs.readFileSync(RULES), years = fs.readFileSync(YEARS);
    const [entryNow, shareNow] = [entry, share].map(file => fs.readFileSync(file, 'utf8'));
    if (sha(rules) !== RULES_SHA256) throw new Error('the rules are not the ones this was made for: update RULES_SHA256 after reading the change');
    if (sha(entryNow) !== ENTRY_SHA256 || sha(shareNow) !== SHARE_SHA256) throw new Error('this is not the release this change was made for');
    const entryNew = applyEntry(entryNow), shareNew = applySharePage(shareNow);
    if (sha(entryNew) !== NEW_ENTRY_SHA256 || sha(shareNew) !== NEW_SHARE_SHA256) throw new Error(`the changed files are not the reviewed ones: ${sha(entryNew)} ${sha(shareNew)}`);
    fs.writeFileSync(path.join(api, 'dist/strayText.cjs'), rules); fs.writeFileSync(path.join(api, 'dist', YEARS_NAME), years);
    fs.writeFileSync(entry, entryNew); fs.writeFileSync(share, shareNew);
}
module.exports = { applyEntry, applySharePage, applyTo, RULES_SHA256, ENTRY_SHA256, NEW_ENTRY_SHA256, SHARE_SHA256, NEW_SHARE_SHA256 };
if (require.main === module) { applyTo(path.resolve(process.argv[2] || '')); console.log(`changed: server.text-pilot.mjs, dist/sharePage.js, dist/strayText.cjs; added: dist/${YEARS_NAME}`); }
