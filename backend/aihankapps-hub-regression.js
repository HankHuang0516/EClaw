'use strict';
// 看板 #1338（Hank 12/29 #641「有任何錯誤都要有負責人跟除錯紀錄 以及流程RSI作業」）：
// 總站為每日回歸沒過的項目自動開的卡（需求帶【回歸項：識別碼】），結案那一刻要有「原因／修在哪／怎麼不再發生」三行。
// 少一行就不給結案，並說缺哪一行。別的卡不檢查。寫在留言、交件證據或結案備註都算；總站自己貼的格式說明不算。
const MARK = '【回歸項：';
const LINES = ['原因', '修在哪', '怎麼不再發生'];
const NOTE_FILTER = '原因|修在哪|怎麼不再發生';
const isRegression = task => String((task && task.requirements) || '').includes(MARK);

const real = text => (String(text || '').match(/[\p{L}\p{N}]/gu) || []).length >= 4; // 「…」「無」「待補」不算寫了
function linesIn(texts) {
    const found = {};
    for (const text of texts) {
        if (/^\s*【巡檢回歸/.test(String(text || ''))) continue;
        // 一行一項，或同一行用｜／；隔開
        const parts = String(text || '').split(/\n|[｜|／；;](?=[\s【]*(?:原因|修在哪|怎麼不再發生))/);
        for (const part of parts) {
            const hit = /^[\s\-*•>#\d.、()（）]*【?(原因|修在哪裡?|怎麼不再發生)】?\s*[：:]\s*(.+)$/u.exec(part);
            if (hit && real(hit[2])) found[hit[1].replace(/裡$/, '')] = hit[2].trim();
        }
    }
    return found;
}
const missingLines = texts => { const found = linesIn(texts); return LINES.filter(key => !found[key]); };
const hint = missing => '這是每日回歸自動開的卡，還缺 ' + missing.map(key => '「' + key + '：」').join('、')
    + '，不能結案。請寫修的人在卡上留言補上（或寫在這次結案的備註），一行一項：原因：…、修在哪：…、怎麼不再發生：…，補好再送一次。';

module.exports = { MARK, NOTE_FILTER, isRegression, linesIn, missingLines, hint };
