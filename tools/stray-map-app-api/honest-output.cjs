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
// The live release of 2026-12-25 09:00 (6f629bf1, Railway 46d6763f), and the same files with this change.
const ENTRY_SHA256 = '2f9f54925f54dcceefa8bdd281d90b6c464bb99b3c8c99e513bc964cbc10e89e', NEW_ENTRY_SHA256 = '2f9f54925f54dcceefa8bdd281d90b6c464bb99b3c8c99e513bc964cbc10e89e';
const SHARE_SHA256 = 'cf9553a16d23f6e4e3449b6b552b694cf926628fb2b19f9e078017a02c3656b2', NEW_SHARE_SHA256 = '39ad867b8c536efba6bc5dedcef18e9301c14c5161edaf90cf1877c3e26a93b6';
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
const ENTRY_CHANGES = [];   // the entry stays as it is: what changes is in the rules and on the shared page
// The shared page: of an animal somebody only saw, that it may be lost, and not that an owner is looking for it.
const SHARE_WORDS = [
    ['這是從網路整理的通報，想幫牠請聯絡當地動物保護單位。', '這是從網路整理的：有人看到牠，可能是走失的。認得牠，或又看到牠，請通報當地動物保護單位。'],
    ['这是从网络整理的通报，想帮它请联系当地动物保护单位。', '这是从网络整理的：有人看到它，可能是走失的。认得它，或又看到它，请通报当地动物保护单位。'],
    ['This report was collected from the web. To help this animal, please contact the local animal protection office.', 'Collected from the web: somebody saw this animal, and it may be lost. If you know it or see it again, please tell the local animal protection office.'],
    ['ネットから集めた情報です。助けたいときは、地域の動物保護窓口に連絡してください。', 'ネットから集めた目撃情報です。迷子かもしれません。心当たりがある、またはまた見かけたら、地域の動物保護窓口に知らせてください。'],
    ['인터넷에서 모은 제보입니다. 돕고 싶다면 지역 동물보호 기관에 연락해 주세요.', '인터넷에서 모은 목격 글입니다. 길을 잃은 동물일 수 있습니다. 아는 동물이거나 다시 보면 지역 동물보호 기관에 알려 주세요.'],
    ['รายงานนี้รวบรวมจากอินเทอร์เน็ต หากต้องการช่วยสัตว์ตัวนี้ โปรดติดต่อหน่วยงานคุ้มครองสัตว์ในพื้นที่', 'รวบรวมจากอินเทอร์เน็ต: มีคนเห็นสัตว์ตัวนี้และอาจพลัดหลงมา หากรู้จักหรือพบอีก โปรดแจ้งหน่วยงานคุ้มครองสัตว์ในพื้นที่'],
    ['Tin báo này được tổng hợp từ mạng. Nếu muốn giúp con vật này, hãy liên hệ cơ quan bảo vệ động vật tại địa phương.', 'Tổng hợp từ mạng: có người thấy con vật này, có thể bị lạc. Nếu biết hoặc thấy lại nó, hãy báo cho cơ quan bảo vệ động vật tại địa phương.'],
    ['Laporan ini dikumpulkan dari internet. Untuk membantu hewan ini, hubungi lembaga perlindungan hewan setempat.', 'Dikumpulkan dari internet: ada yang melihat hewan ini dan mungkin tersesat. Jika mengenalinya atau melihatnya lagi, beri tahu lembaga perlindungan hewan setempat.'],
];
const SHARE_CHANGES = [
    ...SHARE_WORDS.map(([post, seen]) => [` copiedPost: "${post}",`, ` copiedPost: "${post}", copiedSeen: "${seen}",`]),
    ['escapeHtml(notice ? t.copiedNotice : t.copiedPost)', 'escapeHtml(notice ? t.copiedNotice : strayText.isSpotted(animal) ? t.copiedSeen : t.copiedPost)'],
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
if (require.main === module) { applyTo(path.resolve(process.argv[2] || '')); console.log(`changed: dist/sharePage.js, dist/strayText.cjs`); }
