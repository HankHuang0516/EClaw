'use strict';

// 哪些是社群的卡 (副指揮試行, 2026-12-29). Decided by the title, which only the seat and the Mac side can change. Uploading goods to a
// marketplace and its automatic checks mention Facebook too, but they are not community work.
const SOCIAL = /共好圈|社群|社團|臉書|粉專|海巡|Facebook|Threads|Instagram|(?:^|[^A-Za-z])(?:FB|IG)(?![A-Za-z0-9])/i;
const NOT_SOCIAL = /上架|驗證器|Wishlist/i;
const isSocial = task => task.kind !== 'code' && SOCIAL.test(task.title || '') && !NOT_SOCIAL.test(task.title || '');
// 「【社群留言巡查】muse-7／muse-1 每 15 分鐘接力」 is the work of both, whoever holds the card.
const namedIn = (title, actor) => new RegExp('(?:^|[^A-Za-z0-9-])' + actor + '(?![0-9])', 'i').test(title || '');

const FIRST = [
    [/人數|會員|成員|名冊|名單|入社|申請/, '人數：打開社團的成員頁和申請頁自己數一次，跟看板 #950 最近一行「社團人數」和名單比'],
    [/點數|總榜|積分|賺/, '點數：挑 3 位社員，拿他真的留言過的貼文跟點數比'],
    [/回覆|留言|私訊|海巡/, '對外回覆：看有沒有人在等我們回，超過 30 分鐘沒回的寫出來'],
];
const rank = task => { const at = FIRST.findIndex(([test]) => test.test(task.title || '')); return at < 0 ? FIRST.length : at; };
const todo = task => (FIRST[rank(task)] || [null, '照卡上寫的，打開真的頁面看有沒有做到'])[1] + '。';

// A result somebody else can follow: at least a few words, not a row of numbers.
const readable = reason => (String(reason || '').match(/[\u4e00-\u9fff]/g) || []).length >= 4;
const PEOPLE = 0; // the member count is taken by the community helper, so the backup checks it, never the one who counted

// 臉書時鐘 (看板 #950): two Muses share one Facebook account and must never be on it together. [from minute, how many minutes]
const CLOCK = { 'muse-1': [10, 20], 'muse-7': [30, 40] }, NEEDS = 5;
// Minutes until this person may open Facebook with enough time left for one check; 0 = now.
function waitMinutes(actor, at) {
    if (!CLOCK[actor]) return 0;
    const [from, length] = CLOCK[actor], into = (Math.floor(at / 60000) % 60 - from + 60) % 60;
    return into <= length - NEEDS ? 0 : 60 - into;
}

module.exports = { isSocial, namedIn, rank, todo, waitMinutes, readable, PEOPLE };
