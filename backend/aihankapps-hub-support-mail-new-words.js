'use strict';
// What this letter's writer newly wrote, for aihankapps-hub-support-mail.js. An answer usually carries the older letters
// under it, and a signature: other people's names, addresses and words, with little around them that a mask could
// recognise. Those parts are not kept at all.
//
// When in doubt a piece goes: the whole letter is in the owner's mailbox, and the reader is told that something was left out.
// Every pattern here has one bounded or unambiguous repetition, because the text comes from anybody.

const LOOK_MAX = 8000;        // twice what the mask looks at; later words would not be kept anyway
const CJK = '\\u4e00-\\u9fff';

// Lines are matched in half width, one character for one, so a position found there is right in the line itself.
const half = line => line.replace(/[\uff01-\uff5e]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
const bare = line => line.replace(/^[*_#| ]+/, '');

// Three things show an older letter in any language, so there is no list of languages here:
//   the line before it names a date and ends in a colon (dated);
//   the paragraph right before quoted lines ends in a colon (dropLead);
//   its header is three or more lines of 「short label: value」 (labelsFrom).
// Somebody's own list of 「label: value」 lines goes with them. The rules with words in them are for the shapes these miss.
const LABEL = /^\p{L}[^:]{0,29}(?:(?<!\d):|:(?!\d))(?!\/\/)/u, LABELS_MIN = 3, LABELS_LOOK = 12;
const DAY = /\d{4}|\d{1,2}[./-]\d{1,2}[./-]\d{2}/, TIME = /\d{1,2} ?[:.h點点時时시] ?\d{2}/;
const dated = text => text.endsWith(':') && DAY.test(text) && (text.includes('@') || TIME.test(text));

// 「某某 <信箱> 於 … 寫道：」, "On …, somebody wrote:", also with the older words on the same line.
const WROTE = /(?:\bwrote|寫道|写道) ?:|(?:寫道|写道|\bwrote)$/i;
const ON_DATE = /\bOn\b(?=.{0,30}\d)/i;
const DATE = /\d{4} ?[年/.-] ?\d{1,2}/;
// The header lines of an older letter. The first group alone is enough; the second can also be somebody describing a problem.
const STRONG = /^(?:From|To|Cc|Bcc|Reply-To|寄件者|寄件人|發件人|发件人|收件者|收件人|副本|抄送)[* ]{0,3}:/i;
const WEAK = /^(?:Date|Sent|Subject|Importance|日期|時間|时间|寄件日期|傳送日期|傳送時間|寄送時間|发送时间|發送時間|主旨|主題|主题)[* ]{0,3}:/i;
const INLINE = / (?:From|寄件者|寄件人|發件人|发件人) ?:(?=.{0,200}@)/i;
const SEPARATOR = /^(?:[-–—]{2,}|_{3,}|Begin forwarded message|開始轉寄|轉寄的郵件|原始郵件|原始邮件|Original Message)/i;
const DEVICE = /^(?:Sent (?:from|with|via) |Get Outlook for |(?:從|从|寄自|傳送自|由)我的 ?.{1,30}(?:傳送|发送|發送|寄出|$))/i;

// Endings of a letter. What stands after one is a name, a company, a telephone number.
const CLOSING = '(?:(?:many |best |kind |warm |kindest |warmest )?(?:thanks|regards|wishes)|thanks (?:in advance|a lot|so much|very much|again)|thank you(?: (?:very much|so much|in advance|again))?|thx|best|sincerely|(?:yours|sincerely|respectfully|truly) (?:truly|sincerely|yours|faithfully)|respectfully|cheers'
    + '|(?:非常|十分|萬分)?(?:謝謝|感謝|谢谢|感谢|感恩)(?:您|你|你們|您們|大家|幫忙|協助|您的(?:幫忙|協助))?|(?:再)?麻煩(?:您|你)?了?|辛苦了|此致|敬禮|敬礼|祝好|順頌|順祝|敬祝|敬頌)';
const ENDS = new RegExp('^' + CLOSING + '[ ,.!~。、]*$', 'i');
// 「Thanks, John」, 「謝謝 假人甲」: a name begins with a capital, or is a few characters long.
const ENDS_NAMED = new RegExp('^' + CLOSING + '([ ,.!~。、-]{1,5})(?=[^ ,.!~。、-])', 'i');
const A_NAME = new RegExp('^(?:(?:[A-Z][A-Za-z.\'-]{0,20} ?){1,4}|[' + CJK + ']{2,4})$'), ONE_WORD = /^[A-Za-z]{1,20}$/;
const endsNamed = text => {
    const found = ENDS_NAMED.exec(text), rest = found ? text.slice(found[0].length) : '';
    return A_NAME.test(rest) || (ONE_WORD.test(rest) && found[1].includes(','));
};
const RESPECT = /敬上|謹上|谨上|拜上|叩上|敬啟(?!者)|敬启(?!者)|謹啟|谨启/;
// 假人甲上. Everyday words end in 上 too: 晚上, 桌上, 以上.
const NAME_UP = new RegExp('^[' + CJK + ']{1,4}(?<![以早晚馬马線线網网桌手身路地臉牆床車船天海樓頭台臺架紙面圖心世加送趕遇碰愛閉關锁鎖貼附補戴穿帶接連登掛寫蓋合考跟配裝套換算傳放點按填打用坐追本際論實則會課班街山島版頁幕機板書口肩背腿鼻額之同如向往朝北南而且晨禮])上$');
const SPACED_UP = new RegExp('^(?:[' + CJK + ']{1,4}(?: [' + CJK + ']{1,4}){0,2}|[A-Za-z][A-Za-z.\' -]{0,40}) 上$');
const UP_NEAR_END = 5;

// Do three label lines begin here? Empty lines between them do not count, nor does a value under its label.
function labelsFrom(lines, n) {
    let found = 0, valueBelow = false;
    for (let at = n; at < lines.length && at < n + LABELS_LOOK; at++) {
        const text = bare(half(lines[at].slice(0, LOOK_MAX))).trim();
        if (text === '') continue;
        if (LABEL.test(text)) {
            if (++found === LABELS_MIN) return true;
            valueBelow = /:[* _]*$/.test(text);
        } else if (valueBelow) valueBelow = false;
        else return false;
    }
    return false;
}

const lastStop = line => Math.max(...['。', '!', '?', ';', ',', ':', '、'].map(mark => line.lastIndexOf(mark))) + 1;

// Where in this line the letter's own words end; null when they do not.
function endIn(line, left) {
    const text = bare(line);
    if (STRONG.test(text) || SEPARATOR.test(line) || DEVICE.test(text) || line === '上') return 0;
    if (line.endsWith(':') && line.includes('<') && line.includes('@')) return 0;             // 2026-12-24 18:00 somebody <address>:
    const inline = INLINE.exec(line);
    if (inline) return inline.index;
    const respect = RESPECT.exec(line);
    if (respect) return lastStop(line.slice(0, respect.index));
    if (ENDS.test(text) || endsNamed(text)) return 0;
    if (left <= UP_NEAR_END && line.endsWith('上')) {
        const from = lastStop(line), piece = line.slice(from).trim();
        if (NAME_UP.test(piece) || SPACED_UP.test(piece)) return from;
    }
    return null;
}

// text: tidied lines. Answers { text, trimmed: something was left out, ended: everything after a point was }.
function newWords(text) {
    const lines = text.replace(/\p{Cf}+/gu, '').split('\n'), kept = [];
    let trimmed = false, length = 0, underQuote = false;
    const answer = ended => ({ text: kept.join('\n').replace(/\n{3,}/g, '\n\n').trim(), trimmed: trimmed || ended, ended });
    const lastIsColon = () => half(kept[kept.length - 1] || '').trim().endsWith(':');
    const dropParagraph = () => { while (kept.length && kept[kept.length - 1] !== '') kept.pop(); };
    // What introduces a quote: the paragraph right before it, when it ends in a colon.
    const dropLead = () => { while (kept.length && kept[kept.length - 1] === '') kept.pop(); if (lastIsColon()) dropParagraph(); kept.push(''); };
    // The next line with words, when that is a quoted one: every old line is marked, so what follows them is new.
    const quoteAfter = n => { let next = n + 1; while (next < lines.length && lines[next] === '') next++; return next < lines.length && /^[>＞]/.test(lines[next]) ? next : null; };
    const some = () => kept.some(line => line !== '');
    for (let n = 0; n < lines.length && length <= LOOK_MAX; n++) {
        const own = lines[n].slice(0, LOOK_MAX), line = half(own).trim();
        if (line === '') { kept.push(''); underQuote = false; continue; }
        // A quoted line, and the rest of one that was broken in two.
        if (line[0] === '>' || underQuote) {
            if (!underQuote) dropLead();
            trimmed = true; underQuote = true;
            continue;
        }
        const wrote = WROTE.exec(line);
        if (wrote) {
            const on = ON_DATE.exec(line.slice(0, wrote.index));
            if (on) kept.push(own.slice(0, on.index).trim());
            else if (!line.includes('@') && /^(?:於|于|在|\d)/.test(line)) dropParagraph();        // whose name is on the line above
            else {
                // The sentence can have begun a line or two above.
                for (let back = 1; back <= 3 && kept.length >= back && kept[kept.length - back] !== ''; back++) {
                    const above = half(kept[kept.length - back]), began = ON_DATE.exec(above);
                    if (!began && !DATE.test(above) && !(back === 1 && (line[0] === '<' || wrote.index === 0))) continue;
                    kept.splice(kept.length - back, back, began ? kept[kept.length - back].slice(0, began.index).trim() : '');
                    break;
                }
            }
            const next = wrote.index + wrote[0].length === line.length ? quoteAfter(n) : null;
            if (next !== null) { trimmed = true; n = next - 1; continue; }
            return answer(true);
        }
        let above = line;
        for (let back = 1; back <= 2 && kept.length >= back && kept[kept.length - back] !== ''; back++) above = half(kept[kept.length - back]) + ' ' + above;
        if (line.endsWith(':') && dated(above)) {
            if (!(dated(line) && line.includes('@'))) dropParagraph();
            const next = quoteAfter(n);
            if (next === null) return answer(true);
            trimmed = true; n = next - 1;
            continue;
        }
        if (LABEL.test(bare(line)) && labelsFrom(lines, n)) return answer(true);
        const left = lines.length - n > 2 * UP_NEAR_END ? Infinity : lines.slice(n + 1).filter(Boolean).length;
        const end = endIn(line, left);
        if (end !== null) {
            // 「謝謝」 as the first line of a longer letter is a greeting, not its end.
            if (end === 0 && !some() && ENDS.test(bare(line)) && lines.slice(n + 1, n + 20).join('').length > 60) { trimmed = true; continue; }
            if (STRONG.test(bare(line))) while (kept.length && LABEL.test(bare(half(kept[kept.length - 1])))) kept.pop();
            if (STRONG.test(bare(line))) while (kept.length && (kept[kept.length - 1] === '' || WEAK.test(bare(half(kept[kept.length - 1]))))) kept.pop();
            kept.push(own.slice(0, end).trim());
            return answer(true);
        }
        kept.push(own);
        length += own.length + 1;
    }
    return answer(false);
}

module.exports = { newWords };
