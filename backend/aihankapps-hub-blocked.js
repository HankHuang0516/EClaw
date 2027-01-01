'use strict';

// 看板卡 1570：卡住分兩種，判定集中在這裡，總覽、看板、每日數字都用同一份。
//   排好時間在等（scheduled）：寫了哪天幾點再看而且還沒到，或寫了等哪張看板卡而且那張還沒結案。
//   真的卡住（stuck）：其餘卡住的卡；再看時間到了還沒動、或等的卡已結案，自動變真的卡住。
// 例行卡（routine）兩種都不算，它在排程區。
// 轉卡住要填三項：等誰、等什麼、哪天幾點再看（或等哪張卡）。寫法照抄範例：
//   等誰：Mac；等什麼：錄完音；再看：01/03 09:00
// 舊寫法也讀得懂：「等 Mac 錄音，01/03 09:00 再看」「等看板卡 1423 合併，01/03 09:00 再看」、
// waitingOn=mac/hank 算等誰。讀不到的那一項就是缺的那一項，退回時直接寫缺哪一項。

const DAY = 86400000, TAIPEI = 8 * 3600000;
const WHO_LABEL = { mac: 'Mac', hank: 'Hank', muse: 'muse', external: '外部' };
const MISSING = { who: '等誰', what: '等什麼', when: '哪天幾點再看' };
const EXAMPLE = { to: 'blocked', waitingOn: 'mac', note: '等誰：Mac；等什麼：錄完音；再看：01/03 09:00' };

// 明寫的等誰優先；沒明寫就看 waitingOn，再看 note 裡等的是誰。
function whoOf(note, waitingOn) {
    const said = /等誰\s*[:：]\s*([^；;，,。\n]{1,30})/.exec(note);
    const text = said ? said[1] : '';
    const pick = value => {
        if (/mac|本機/i.test(value)) return 'mac';
        if (/hank/i.test(value)) return 'hank';
        if (/muse|dot|本人|自己/i.test(value)) return 'muse';
        if (/外部|商店|平台|apple|google|meta|審查|工單/i.test(value)) return 'external';
        return null;
    };
    if (text) return { who: pick(text), whoName: text.trim() };
    if (waitingOn === 'mac' || waitingOn === 'hank') return { who: waitingOn, whoName: WHO_LABEL[waitingOn] };
    const muse = /等\s*(muse-\d+|dot)/i.exec(note);
    if (muse) return { who: 'muse', whoName: muse[1].toLowerCase() };
    if (/等\s*Mac|Mac\s*正在|等本機|等待本機/i.test(note)) return { who: 'mac', whoName: 'Mac' };
    if (/等\s*Hank/i.test(note)) return { who: 'hank', whoName: 'Hank' };
    if (/等外部|商店審查|Meta\s*工單|平台審查|等審查|額度用完|等額度/i.test(note)) return { who: 'external', whoName: '外部' };
    if (/等本人|等自己/.test(note)) return { who: 'muse', whoName: '本人' };
    if (/緩辦|先緩|暫緩/.test(note)) return { who: 'hank', whoName: 'Hank' }; // Hank 說緩辦的卡（看板卡 1375）
    return { who: null, whoName: null };
}

// 等什麼：明寫的優先；不然 note 本身就是在等什麼（拿掉等誰、再看那幾段，剩下的要有字）。
function whatOf(note) {
    const said = /等什麼\s*[:：]\s*([^；;。\n]{1,120})/.exec(note);
    if (said && said[1].trim()) return said[1].trim();
    const rest = note
        .replace(/等誰\s*[:：][^；;，,。\n]*/g, ' ')
        .replace(/再看\s*[:：]?[^；;。\n]*/g, ' ')
        .replace(/(?:20\d\d[-/])?\d{1,2}[-/]\d{1,2}\s*(?:\d{1,2}[:：]\d{2})?/g, ' ')
        .replace(/\d{1,2}[:：]\d{2}/g, ' ')
        .replace(/等\s*(?:Mac|Hank|muse-\d+|dot|外部|本人|自己|本機)/gi, ' ')
        .replace(/[；;，,、。\s]/g, '');
    return rest.length >= 2 ? note.split(/\r?\n/)[0].trim() : null;
}

// 哪天幾點再看：明寫「再看：…」優先，不然 note 裡的日期時刻、今天／明天／後天。
// 只寫時刻（22:00）算今天那個時刻；已經過了就是到期，變真的卡住，不自動推到明天。
function recheckOf(note, now) {
    const today = Math.floor((now + TAIPEI) / DAY) * DAY - TAIPEI;
    const year = new Date(now + TAIPEI).getUTCFullYear();
    const found = [];
    const at = (day, hour, minute, usual = 9) =>
        found.push(day + (hour === undefined ? usual * 60 : Number(hour) * 60 + Number(minute)) * 60000);
    for (const m of note.matchAll(/(今天|今晚|明天|明早|明晚|後天)\s*(?:(\d{1,2})[:：](\d{2}))?/g)) {
        at(today + (m[1] === '後天' ? 2 : m[1][0] === '明' ? 1 : 0) * DAY, m[2], m[3], m[1][1] === '晚' ? 20 : 9);
    }
    for (const m of note.matchAll(/(?<![\d/.-])(20\d\d)[-/](\d{1,2})[-/](\d{1,2})(?![\d/-])\s*(?:(\d{1,2})[:：](\d{2}))?/g)) {
        if (Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[3]) < 1 || Number(m[3]) > 31) continue;
        at(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - TAIPEI, m[4], m[5]);
    }
    for (const m of note.matchAll(/(?<![\d/.-])(\d{1,2})[-/](\d{1,2})(?![\d/-])\s*(?:(\d{1,2})[:：](\d{2}))?/g)) {
        if (Number(m[1]) < 1 || Number(m[1]) > 12 || Number(m[2]) < 1 || Number(m[2]) > 31) continue;
        const day = y => Date.UTC(y, Number(m[1]) - 1, Number(m[2])) - TAIPEI;
        // 沒寫年份：離現在超過半年的日期換一年（12 月寫 01/03 是明年，1 月寫 12/31 是去年、已到期）。
        at(day(year) < now - 180 * DAY ? day(year + 1) : day(year) > now + 180 * DAY ? day(year - 1) : day(year), m[3], m[4]);
    }
    if (!found.length) {
        // 只寫時刻：再看那一段裡的，或「等 22:00」「等 09:18 排程」。
        const clock = /再看[^；;。\n]{0,20}?(\d{1,2})[:：](\d{2})/.exec(note)
            || /等[^，。；\n]{0,40}?(\d{1,2})[:：](\d{2})/.exec(note);
        if (clock && Number(clock[1]) <= 23 && Number(clock[2]) <= 59) at(today, clock[1], clock[2]);
    }
    return found.length ? Math.min(...found) : null;
}

const waitingCardOf = note => {
    const m = /等(?!待)[^。；;\n]{0,20}?(?:看板卡?|#)\s*#?(\d{2,})/.exec(note)
        || /等誰\s*[:：][^；;。\n]{0,20}?(?:看板卡?|#)\s*#?(\d{2,})/.exec(note);
    return m ? Number(m[1]) : null;
};

// 一次解析三項。now 用來算「今天／明天」和沒寫年份的日期；缺哪一項就列哪一項。
function parse(note, { waitingOn = null, now = Date.now() } = {}) {
    const text = String(note || '');
    const { who, whoName } = whoOf(text, waitingOn);
    const what = whatOf(text);
    const recheckAt = recheckOf(text, now);
    const waitingCardId = waitingCardOf(text);
    const missing = [];
    if (!who && !waitingCardId) missing.push(MISSING.who);
    if (!what) missing.push(MISSING.what);
    if (recheckAt === null && !waitingCardId) missing.push(MISSING.when);
    return { who, whoName, what, recheckAt, waitingCardId, missing };
}

// task: { status, routine, blockedReason, waitingOn }；doneCardIds: 已結案（accepted/cancelled）的卡號集合，
// 讀不到就傳 null——等哪張卡的先算排好時間在等，不猜那張結案了沒。
function classify(task, now = Date.now(), doneCardIds = null) {
    if (!task || task.status !== 'blocked' || task.routine) return null;
    const parsed = parse(task.blockedReason, { waitingOn: task.waitingOn, now });
    const scheduled = (parsed.recheckAt !== null && parsed.recheckAt > now)
        || (parsed.waitingCardId !== null && !(doneCardIds && doneCardIds.has(parsed.waitingCardId))
            && !(parsed.recheckAt !== null && parsed.recheckAt <= now));
    return { kind: scheduled ? 'scheduled' : 'stuck', ...parsed };
}

const emptyByWho = () => ({ mac: 0, hank: 0, muse: 0, external: 0, unknown: 0 });
// 一批卡現在的兩種數字，再分等誰。等誰讀不到的舊卡算 unknown，不猜。
function summarize(tasks, now = Date.now()) {
    const done = new Set(tasks.filter(t => ['accepted', 'cancelled'].includes(t.status)).map(t => t.id));
    const out = { scheduled: { count: 0, byWho: emptyByWho() }, stuck: { count: 0, byWho: emptyByWho() } };
    for (const task of tasks) {
        const found = classify(task, now, done);
        if (!found) continue;
        out[found.kind].count += 1;
        out[found.kind].byWho[found.who || 'unknown'] += 1;
    }
    return out;
}

module.exports = { parse, classify, summarize, WHO_LABEL, MISSING, EXAMPLE };
