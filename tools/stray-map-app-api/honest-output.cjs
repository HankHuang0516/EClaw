'use strict';
// Gives the App API the web map's rules for what a marked animal's record may say (backend/aihankapps-stray-map-text.js):
// a notice about a pet lost more than 90 days ago is not "recently seen", house numbers and phone numbers are not
// shown, and a place is shown to about 100 metres. Only what is sent out changes; nothing in the database does.
// What an owner lost and what somebody only saw are told apart ("走失日期", "看到日期"), here as on the web map.
// The rules are copied byte for byte into the release, so there is one set of them; the entry and the share page are
// changed at a few places, each of which must be found exactly once in the exact files that are live.
//   node tools/stray-map-app-api/honest-output.cjs <release folder>/upload
// See README.md for making, checking, deploying and rolling back a release.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const RULES = path.join(__dirname, '../../backend/aihankapps-stray-map-text.js');
const YEARS_NAME = 'aihankapps-stray-map-years.json', YEARS = path.join(__dirname, '../../backend', YEARS_NAME);
const RULES_SHA256 = '3c9f5eb37158b4907a726b4f969a264fcd7e84972846b433331fbd08b6c52cfd';
// The live release of 2026-12-25 13:23 (d02d6162, Railway b2f1399f), and the same files with this change.
const ENTRY_SHA256 = '2f9f54925f54dcceefa8bdd281d90b6c464bb99b3c8c99e513bc964cbc10e89e', NEW_ENTRY_SHA256 = 'da36075fcba8d989d79fcb9d2ef765b86e0dda03915f337a7b1b88fd340b089d';
const SHARE_SHA256 = '39ad867b8c536efba6bc5dedcef18e9301c14c5161edaf90cf1877c3e26a93b6', NEW_SHARE_SHA256 = '3677a90348612b4ac47a79bf95218a177d71ed90a6438e5112c3111f58476772';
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
// "Condition" of an owner's notice that names the day: lost, and the owner is looking. The page says it, and the App is told.
const ENTRY_CHANGES = [
    ['import { loadSharedAnimal, renderSharedAnimal,', 'import { loadSharedAnimal, ownerLooking, renderSharedAnimal,'],
    ['    const sent = sentTo(owner, await collectorDevices());\n    return {\n        ...sent(row),\n        sourceUrl: postAddress(row.source_url),',
        '    const sent = sentTo(owner, await collectorDevices())(row);\n    return {\n        ...sent,\n        sourceUrl: postAddress(row.source_url),\n        ownerLooking: ownerLooking(sent),'],
];
// The words, put before each language's line about the hotline; the same ones as conditionLostOwnerLooking on the web map.
const LOOKING = [
    ['可撥 1959 動保專線', '走失，飼主在找'],
    ['可拨 1959 动保专线', '走失，主人在找'],
    ['Call 1959, Taiwan’s animal protection hotline', 'Lost, owner is looking'],
    ['台湾の動物保護ホットライン 1959 に電話', '迷子（飼い主が探しています）'],
    ['대만 동물보호 전화 1959로 연락하기', '실종, 보호자가 찾는 중'],
    ['โทร 1959 สายด่วนคุ้มครองสัตว์ของไต้หวัน', 'หายไป เจ้าของกำลังตามหา'],
    ['Gọi 1959, đường dây bảo vệ động vật của Đài Loan', 'Bị lạc, chủ đang tìm'],
    ['Telepon 1959, saluran perlindungan hewan Taiwan', 'Hilang, pemilik sedang mencari'],
];
const OWNER_LOOKING = `// A pet its owner put a notice out for, with the day it was lost, is lost, not "may be lost": that is for an animal
// somebody only saw. What became of it since is said by its status, and then nobody is said to be looking any more.
export function ownerLooking(animal) {
    if (animal.condition !== "possibly_lost_pet" || !["recently_seen", "not_seen_recently", "unknown"].includes(animal.status))
        return false;
    const { notice, lostDate, lostDay } = strayText.honest(animal).record;
    return notice && Boolean(lostDate || lostDay);
}
`;
const SHARE_CHANGES = [
    ...LOOKING.map(([hotline, words]) => [` hotlineTaiwan: "${hotline}",`, ` ownerLooking: "${words}", hotlineTaiwan: "${hotline}",`]),
    ['function sharePageLink(', `${OWNER_LOOKING}function sharePageLink(`],
    ['escapeHtml(lexicon(locale, animal.condition))', 'escapeHtml(ownerLooking(animal) ? t.ownerLooking : lexicon(locale, animal.condition))'],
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
if (require.main === module) { applyTo(path.resolve(process.argv[2] || '')); console.log('changed: server.text-pilot.mjs, dist/sharePage.js, dist/strayText.cjs'); }
