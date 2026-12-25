'use strict';
// Gives the App API the web map's rules for what a marked animal's record may say (backend/aihankapps-stray-map-text.js):
// a notice about a pet lost more than 90 days ago is not "recently seen", house numbers and phone numbers are not
// shown, and a place is shown to about 100 metres. Only what is sent out changes; nothing in the database does.
// It also has the App API keep the address of the original with every record copied from another site, refuse a copied
// record that comes without one, and show it, or say whom to tell where nobody kept it.
// The rules are copied byte for byte into the release, so there is one set of them; the entry and the share page are
// changed at a few places, each of which must be found exactly once in the exact files that are live.
//   node tools/stray-map-app-api/honest-output.cjs <release folder>/upload
// See README.md for making, checking, deploying and rolling back a release.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const RULES = path.join(__dirname, '../../backend/aihankapps-stray-map-text.js');
const YEARS_NAME = 'aihankapps-stray-map-years.json', YEARS = path.join(__dirname, '../../backend', YEARS_NAME);
const RULES_SHA256 = 'af3c318242fab0675f54365286dbdff0d09916f649666e7f3d1a05ab882b7269';
// The live release of 2026-12-25 (fd154f6d, Railway d1147bf3), and the same files with this change.
const ENTRY_SHA256 = 'fc818c748997ef6af108dbd717767e944898f6df5aa2848a93d66200472d5ab3', NEW_ENTRY_SHA256 = '2f9f54925f54dcceefa8bdd281d90b6c464bb99b3c8c99e513bc964cbc10e89e';
const SHARE_SHA256 = '9e74d528f35c0b41d66200b8dad070aaed0de1c1a01f0bcbdec3b0df2be1a5bf', NEW_SHARE_SHA256 = 'cf9553a16d23f6e4e3449b6b552b694cf926628fb2b19f9e078017a02c3656b2';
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
    // Where a copied record came from. A table of its own, so that nothing stored before is touched and the release
    // before this one works with it as it did. Made before the server listens: if it cannot be, the live one stays.
    ['const { forApp } = strayText;\n', `const { forApp, postAddress } = strayText;
await pool.query(\`CREATE TABLE IF NOT EXISTS animal_sources (
    animal_id uuid PRIMARY KEY REFERENCES animals(id) ON DELETE CASCADE,
    url text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())\`);
const SOURCE_URL = "(SELECT o.url FROM animal_sources o WHERE o.animal_id = a.id) AS source_url";
`],
    // A device that gave the address of an original copies from other sites, however few it has made.
    ['HAVING count(*) >= $1 OR min(three_took) < make_interval(secs => $2)`, [', 'HAVING count(*) >= $1 OR min(three_took) < make_interval(secs => $2)\n      UNION SELECT a.created_by_device_id FROM animal_sources o JOIN animals a ON a.id = o.animal_id`, ['],
    // Making one. Whoever copies says where from; what somebody saw themselves needs no address, and keeps none.
    ['app.post("/v1/animals", {', `// Asked of the devices that called themselves an agent when they accepted the terms, and of the others known to copy,
// but never of the phone App or the web page: records kept on a phone without a connection also arrive all at once.
const sourceSchema = z.object({ sourceUrl: z.string().max(2048).nullish() });
const SOURCE_HELP = "整理來的通報一定要帶原文網址：在 JSON 加 sourceUrl，填原本那篇協尋文或貼文自己的網址（不是網站首頁）。A record copied from another site needs sourceUrl, the address of the original post itself.";
async function copiesFromElsewhere(device) {
    const names = (await pool.query("SELECT user_agent FROM terms_acceptances WHERE device_id=$1", [device])).rows.map((row) => row.user_agent ?? "");
    if (names.some((name) => /\\b(?:agent|muse)\\b/i.test(name)))
        return true;
    return !names.some((name) => name === "mobile-app" || name === "aihankapps-web") && Boolean((await collectorDevices())?.has(device));
}
function sourceRefused(reply, given) {
    return reply.status(422).send({ error: given ? "source_url_invalid" : "source_url_required", detail: SOURCE_HELP });
}
app.post("/v1/animals", {`],
    ['    const owner = deviceId(request);\n    // Run moderation on every user-provided text field before any DB work.\n', `    const owner = deviceId(request);
    const { sourceUrl } = sourceSchema.parse(request.body);
    const copies = await copiesFromElsewhere(owner), source = copies ? postAddress(sourceUrl) : null;
    if (copies && !source)
        return sourceRefused(reply, sourceUrl);
    // Run moderation on every user-provided text field before any DB work.
`],
    ['[animalId, owner, input.location.longitude, input.location.latitude, cleanDescription]);\n        if (input.photoUploadIds.length) {\n            const attached = await client.query(`WITH requested(id, sort_order) AS (\n           SELECT id, (ordinality - 1)::smallint\n             FROM unnest($3::uuid[]) WITH ORDINALITY AS input(id, ordinality)\n         )\n         UPDATE photos p\n            SET animal_id=$1, sighting_id=$2, sort_order=requested.sort_order,\n                sensitive_content=$5,\n                sensitive_reason=CASE WHEN $5 THEN \'animal_rescue_injury\' ELSE NULL END\n           FROM requested\n          WHERE p.id=requested.id AND p.owner_device_id=$4 AND p.animal_id IS NULL\n          RETURNING p.id`, [animalId, sighting.rows[0].id,',
        '[animalId, owner, input.location.longitude, input.location.latitude, cleanDescription]);\n        if (source)\n            await client.query("INSERT INTO animal_sources (animal_id, url) VALUES ($1,$2)", [animalId, source]);\n        if (input.photoUploadIds.length) {\n            const attached = await client.query(`WITH requested(id, sort_order) AS (\n           SELECT id, (ordinality - 1)::smallint\n             FROM unnest($3::uuid[]) WITH ORDINALITY AS input(id, ordinality)\n         )\n         UPDATE photos p\n            SET animal_id=$1, sighting_id=$2, sort_order=requested.sort_order,\n                sensitive_content=$5,\n                sensitive_reason=CASE WHEN $5 THEN \'animal_rescue_injury\' ELSE NULL END\n           FROM requested\n          WHERE p.id=requested.id AND p.owner_device_id=$4 AND p.animal_id IS NULL\n          RETURNING p.id`, [animalId, sighting.rows[0].id,'],
    ['        return animalId;\n    });\n    void processPhotoReviewQueue().catch((error) => app.log.error(error, "photo review after animal creation failed"));\n    return reply.status(201).send({ id: result });\n});\n', `        return animalId;
    });
    if (source)
        collectors.ids?.add(owner);   // from its first record on
    void processPhotoReviewQueue().catch((error) => app.log.error(error, "photo review after animal creation failed"));
    return reply.status(201).send({ id: result });
});
// The address of an original for a record copied before it was asked for: only by the device that copied the record.
app.put("/v1/animals/:animalId/source", { config: { rateLimit: { max: 2000, timeWindow: "1 hour" } } }, async (request, reply) => {
    const { animalId } = uuidParamSchema.parse(request.params);
    const owner = deviceId(request);
    const { sourceUrl } = sourceSchema.parse(request.body);
    if (!(await copiesFromElsewhere(owner)) || !(await pool.query("SELECT 1 FROM animals WHERE id=$1 AND created_by_device_id=$2 AND deleted_at IS NULL", [animalId, owner])).rowCount)
        return reply.status(404).send({ error: "not_found" });
    const source = postAddress(sourceUrl);
    if (!source)
        return sourceRefused(reply, sourceUrl);
    await pool.query("INSERT INTO animal_sources (animal_id, url) VALUES ($1,$2) ON CONFLICT (animal_id) DO UPDATE SET url=EXCLUDED.url", [animalId, source]);
    return { id: animalId, sourceUrl: source };
});
`],
    // Reading: one record, and a device's own.
    ['${HAS_SENSITIVE_PHOTO}, (SELECT count(*)::int FROM sightings WHERE animal_id=a.id) sightings_count,\n', '${HAS_SENSITIVE_PHOTO}, ${SOURCE_URL}, (SELECT count(*)::int FROM sightings WHERE animal_id=a.id) sightings_count,\n'],
    ['        ...sent(row),\n        reporterName: row.reporter_name,\n', '        ...sent(row),\n        sourceUrl: postAddress(row.source_url),\n        reporterName: row.reporter_name,\n'],
    ['            ST_Y(s.location::geometry) latitude, ST_X(s.location::geometry) longitude, s.seen_at last_seen_at,\n            (SELECT COALESCE(p.thumbnail_url,p.url) FROM photos p\n', '            ST_Y(s.location::geometry) latitude, ST_X(s.location::geometry) longitude, s.seen_at last_seen_at, ${SOURCE_URL},\n            (SELECT COALESCE(p.thumbnail_url,p.url) FROM photos p\n'],
    ['    return result.rows.map(mapSummary);\n', '    return result.rows.map((row) => ({ ...mapSummary(row), sourceUrl: postAddress(row.source_url) }));\n'],
];
// The shared page: the original of a copied notice, or, when nobody kept its address, whom to tell. The web map's own words.
const SHARE_WORDS = [
    ['整理上網', '看原本的協尋文', '看原本的貼文', '這是從網路整理的協尋，看到牠請通報當地動物保護單位。', '這是從網路整理的通報，想幫牠請聯絡當地動物保護單位。', '可撥 1959 動保專線'],
    ['整理上网', '看原本的协寻文', '看原本的帖文', '这是从网络整理的协寻，看到它请通报当地动物保护单位。', '这是从网络整理的通报，想帮它请联系当地动物保护单位。', '可拨 1959 动保专线'],
    ['Added here', 'See the original notice', 'See the original post', 'This notice was collected from the web. If you see this animal, please tell the local animal protection office.', 'This report was collected from the web. To help this animal, please contact the local animal protection office.', 'Call 1959, Taiwan’s animal protection hotline'],
    ['掲載', '元の迷子情報を見る', '元の投稿を見る', 'ネットから集めた迷子情報です。見かけたら、地域の動物保護窓口に知らせてください。', 'ネットから集めた情報です。助けたいときは、地域の動物保護窓口に連絡してください。', '台湾の動物保護ホットライン 1959 に電話'],
    ['등록', '원본 실종 글 보기', '원본 글 보기', '인터넷에서 모은 실종 글입니다. 이 동물을 보면 지역 동물보호 기관에 알려 주세요.', '인터넷에서 모은 제보입니다. 돕고 싶다면 지역 동물보호 기관에 연락해 주세요.', '대만 동물보호 전화 1959로 연락하기'],
    ['เพิ่มที่นี่', 'ดูประกาศต้นฉบับ', 'ดูโพสต์ต้นฉบับ', 'ประกาศนี้รวบรวมจากอินเทอร์เน็ต หากพบสัตว์ตัวนี้ โปรดแจ้งหน่วยงานคุ้มครองสัตว์ในพื้นที่', 'รายงานนี้รวบรวมจากอินเทอร์เน็ต หากต้องการช่วยสัตว์ตัวนี้ โปรดติดต่อหน่วยงานคุ้มครองสัตว์ในพื้นที่', 'โทร 1959 สายด่วนคุ้มครองสัตว์ของไต้หวัน'],
    ['Đưa lên đây', 'Xem tin tìm gốc', 'Xem bài gốc', 'Tin tìm này được tổng hợp từ mạng. Nếu thấy con vật này, hãy báo cho cơ quan bảo vệ động vật tại địa phương.', 'Tin báo này được tổng hợp từ mạng. Nếu muốn giúp con vật này, hãy liên hệ cơ quan bảo vệ động vật tại địa phương.', 'Gọi 1959, đường dây bảo vệ động vật của Đài Loan'],
    ['Ditambahkan', 'Lihat pengumuman asli', 'Lihat kiriman asli', 'Pengumuman ini dikumpulkan dari internet. Jika melihat hewan ini, beri tahu lembaga perlindungan hewan setempat.', 'Laporan ini dikumpulkan dari internet. Untuk membantu hewan ini, hubungi lembaga perlindungan hewan setempat.', 'Telepon 1959, saluran perlindungan hewan Taiwan'],
];
const SHARE_CHANGES = [
    ['import { shareLexicon } from "./shareLexicon.js";\n', 'import { shareLexicon } from "./shareLexicon.js";\nimport strayText from "./strayText.cjs";\n'],
    ...SHARE_WORDS.map(([added, notice, post, copiedNotice, copiedPost, hotline]) => [` addedHere: "${added}",`, ` addedHere: "${added}", sourceNotice: "${notice}", sourcePost: "${post}", copiedNotice: "${copiedNotice}", copiedPost: "${copiedPost}", hotlineTaiwan: "${hotline}",`]),
    ['s.seen_at last_seen_at,s.created_by_device_id last_seen_by,\n', 's.seen_at last_seen_at,s.created_by_device_id last_seen_by,(SELECT o.url FROM animal_sources o WHERE o.animal_id=a.id) source_url,\n'],
    ['function sharePageLink(', `function copiedFrom(animal, t) {
    if (animal.collected !== true)
        return "";
    const notice = strayText.isNotice(animal), original = strayText.postAddress(animal.source_url);
    if (original)
        return \`<p class="copied-from"><a href="\${escapeHtml(original)}" target="_blank" rel="noopener noreferrer nofollow">\${escapeHtml(notice ? t.sourceNotice : t.sourcePost)}</a></p>\`;
    if (!["recently_seen", "not_seen_recently", "unknown"].includes(animal.status))
        return "";
    return \`<p class="copied-from">\${escapeHtml(notice ? t.copiedNotice : t.copiedPost)}\${strayText.inTaiwan(animal) ? \` <a href="tel:1959">\${escapeHtml(t.hotlineTaiwan)}</a>\` : ""}</p>\`;
}
function sharePageLink(`],
    ['<p class="description">${escapeHtml(animal.description)}</p>', '<p class="description">${escapeHtml(animal.description)}</p>${copiedFrom(animal, t)}'],
    ['.byline{font-size:.88rem;color:#6b7d72}', '.copied-from{margin:14px 0;padding:11px 14px;border-radius:12px;background:#eef5ef}.copied-from a{display:inline-block;padding:9px 0;font-weight:750}.byline{font-size:.88rem;color:#6b7d72}'],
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
