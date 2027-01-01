'use strict';

// Hank 的卡：做對再動工（Hank 2026-12-29：「好照建議優化」; handbook board-sop 3b).
// Two reminders that never hold anything up, and four numbers for the daily report. The reminders are worked out after the
// transition is already saved, so a failure here can only lose a reminder, never a status change.
const MARK_TABLE = 'aihankapps_hub_desk_flow_marks', EVENT_TABLE = 'aihankapps_hub_task_events', TASK_TABLE = 'aihankapps_hub_tasks';
const ATTACHMENT_TABLE = 'aihankapps_hub_task_attachments';
const SCHEMA = [`CREATE TABLE IF NOT EXISTS ${MARK_TABLE} (
    id BIGSERIAL PRIMARY KEY, task_id BIGINT NOT NULL REFERENCES ${TASK_TABLE}(id), actor TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('looks_like', 'mac_work', 'waits_mac')), missing TEXT[], at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`];
const prepared = new WeakMap();
function prepare(pool) {
    if (!prepared.has(pool)) {
        prepared.set(pool, (async () => { for (const sql of SCHEMA) await pool.query(sql); })().catch(error => { prepared.delete(pool); throw error; }));
    }
    return prepared.get(pool);
}

// Hank asked for it: his name in the title, or his own words with a message number or a date in the requirements. A quote of one
// of his general rules (「照 Hank 12/20 流程」, 「Hank 原話：「所有 BUG…」」) is not a request for this card.
const DOT_FIX = /^\s*Dot 自修/;
const OWN_WORDS = /【Hank 原話】|Hank[^\n：:「」]{0,12}(?:#\d{2,}|\d{4}-\d\d-\d\d|\d{1,2}\/\d{1,2})[^\n：:「」]{0,12}原話[^\n：:「」]{0,6}[：:]\s*「/;
const isDotFix = card => DOT_FIX.test(card.title || '');
const isHankCard = card => !isDotFix(card) && (/Hank(?!Huang)/.test(card.title || '') || OWN_WORDS.test(String(card.requirements || '').slice(0, 600)));

// 「做完長這樣」：what is still missing from the writer's own notes. Pure fixes may show the fault reproduced, with a picture, instead.
const PARTS = [['正常的例子', /正常/], ['沒有資料時的例子', /沒有?資料|無資料|空的|空白/], ['最容易弄錯的例子', /最容易|弄錯|搞錯/], ['Hank 原話逐句對到哪一項', /原話|逐句/]];
function looksLikeMissing(notes, pictured) {
    const linked = text => /\/attachments\/\d+|附件\s*#?\s*\d{2,}/.test(text), said = notes.filter(note => note.includes('做完長這樣'));
    if (notes.some(note => note.includes('重現') && (pictured || linked(note)))) return [];
    if (!said.length) return ['「做完長這樣」留言'];
    const all = said.join('\n');
    return [...(pictured || linked(all) ? [] : ['草圖或範例圖（改畫面才要）']), ...PARTS.filter(([, seen]) => !seen.test(all)).map(([name]) => name)];
}

// 「等 Mac」 for work a Muse can write. Accounts, keys and payments go to Mac whole; recordings and simulators exist only there.
const FOR_MAC = /登入|登出|通行碼|權限|金鑰|密鑰|付款|扣款|收費|密碼|驗證碼|憑證|passkey|token|錄音|配音|模擬器|實機|鑰匙圈|商店/i;
const SAYS_MAC = /[等請]\s*Mac|Mac\s*正在|→\s*Mac|waiting(?:On|For)\s*[=:]\s*"?mac/i;
const saysMac = note => SAYS_MAC.test(note || '');
const musesWork = (task, note) => task.kind === 'code' && !(task.pr_urls || []).length && !FOR_MAC.test((task.title || '') + '\n' + (note || ''));

// 12/31 escalate-8600: a card put on hold without saying until when lost 65 points overnight before anyone was told. Say it at once,
// in the answer to the move itself. A date, a time or the card it waits for is enough; waiting on Hank has its own list.
const SAYS_WHEN = /\d{1,2}\/\d{1,2}|20\d\d-\d{1,2}-\d{1,2}|\d{1,2}[:：]\d{2}|今天|今晚|明天|後天|#\d{2,}|看板卡?\s*#?\d{2,}/;
const onCard = (task, actor) => [task.claimed_by, task.coder, task.reviewer].includes(actor);
const lacksDate = (task, actor, step) => step.to === 'blocked' && step.waitingOn !== 'hank' && !SAYS_WHEN.test(step.note || '') &&
    !(onCard(task, actor) && (step.waitingOn === 'mac' || saysMac(step.note)));   // the person doing it cannot know when the Mac is done
const NO_DATE = { code: 'no_date', text: '缺「哪天再看」：留一則寫「緩辦，MM/DD HH:MM 再看」，或寫在等哪張看板卡。有寫就不扣分，沒寫會一直扣。狀態已經轉好，不用重送。' };

// 12/31 #1209: the reminder above let 「13:39 緩辦，等通知恢復」 through, because the time it found was when Hank said it. A card put on hold
// needs a day still to come (at most 14 days off, the longest the score accepts) or the card it waits for; without one the move is refused.
const ON_HOLD = /緩辦|先緩|暫緩|先放著|先不做|擱置|通知恢復/, DAY = 86400000, TAIPEI = 8 * 3600000, HOLD_DAYS = 14;
const AFTER_CARD = /等(?!待)[^。；;\n]{0,20}?(?:看板卡?\s*#?|#)\d{2,}/;
function namesDay(note, now) {
    const today = Math.floor((now + TAIPEI) / DAY) * DAY - TAIPEI, year = new Date(now + TAIPEI).getUTCFullYear(), found = [];
    const at = (day, hour, minute, usual = 9) => found.push(day + (hour === undefined ? usual * 60 : Number(hour) * 60 + Number(minute)) * 60000);
    for (const m of note.matchAll(/(今天|今晚|明天|明早|明晚|後天)\s*(?:(\d{1,2})[:：](\d{2}))?/g)) {
        at(today + (m[1] === '後天' ? 2 : m[1][0] === '明' ? 1 : 0) * DAY, m[2], m[3], m[1][1] === '晚' ? 20 : 9);
    }
    for (const m of note.matchAll(/(?<![\d/.-])(?:(20\d\d)[-/])?(\d{1,2})[-/](\d{1,2})(?![\d/-])\s*(?:(\d{1,2})[:：](\d{2}))?/g)) {
        if (Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[3]) < 1 || Number(m[3]) > 31) continue;
        const day = y => Date.UTC(y, Number(m[2]) - 1, Number(m[3])) - TAIPEI, y = Number(m[1] || year);
        at(!m[1] && day(y) < now - 180 * DAY ? day(y + 1) : day(y), m[4], m[5]);
    }
    return found.some(time => time > now && time - now <= HOLD_DAYS * DAY);
}
// The heading 【…】 and quoted words carry their own dates; they do not say when to look again.
function holdWithoutDay(note, now = Date.now()) {
    const said = String(note || '').replace(/^\s*(?:【[^】]*】\s*)+/, ''), own = said.replace(/「[^「」]*」/g, ' ');
    return ON_HOLD.test(said) && !AFTER_CARD.test(own) && !namesDay(own, now);
}
const HOLD_HINT = '緩辦要寫哪天再看：note 加「緩辦，MM/DD HH:MM 再看」（14 天內，填真的日期），或寫「等看板卡 N 合併，MM/DD HH:MM 再看」。沒有寫，這張卡會一直扣值班的分。到那天還沒恢復，再寫下一個日期就好';

const TEXT = {
    looks_like: missing => 'Hank 的卡，卡上還缺：' + missing.join('、') + '。補一則留言就好（純修錯的改貼「重現」加截圖）。狀態已經轉好，不用停、不用重送。',
    mac_work: () => '程式由 muse 寫、另一個 muse 審，Mac 只做最後審和合併。這張不像登入、通行碼、權限、金鑰、付款：能寫就轉回寫程式中開 PR；真的只有 Mac 能做，在卡上寫一句是哪一件。狀態已經轉好，不用停。',
};
// before: the card as it was; step: { from, to, note, waitingOn }. Returns the reminders to hand back, or null.
async function remind(pool, before, actor, step, log = console) {
    const dated = lacksDate(before, actor, step) ? [NO_DATE] : [];
    try {
        const marks = [], muse = /^muse-\d+$/.test(actor);
        if (step.to === 'reviewing' && ['coding', 'claimed'].includes(step.from) && before.kind === 'code' && isHankCard(before)) {
            const writers = [before.coder, before.claimed_by, before.coder === 'dot' ? 'console' : null].filter(Boolean);
            const notes = (await pool.query(`SELECT note FROM ${EVENT_TABLE} WHERE task_id = $1 AND actor = ANY($2) AND note ~ '做完長這樣|重現'`, [before.id, writers])).rows.map(row => row.note);
            const pictured = (await pool.query(`SELECT 1 FROM ${ATTACHMENT_TABLE} WHERE task_id = $1 AND uploaded_by = ANY($2) LIMIT 1`, [before.id, writers])).rows.length > 0;
            const missing = looksLikeMissing(notes, pictured);
            if (missing.length) marks.push({ kind: 'looks_like', missing });
        }
        if (step.to === 'blocked' && (step.waitingOn === 'mac' || (step.waitingOn !== 'hank' && saysMac(step.note)))) {
            marks.push({ kind: 'waits_mac', missing: null });
            if (muse && ['open', 'claimed', 'coding', 'blocked'].includes(step.from) && musesWork(before, step.note)) marks.push({ kind: 'mac_work', missing: null });
        }
        if (!marks.length) return dated.length ? dated : null;
        await prepare(pool);
        for (const mark of marks) await pool.query(`INSERT INTO ${MARK_TABLE} (task_id, actor, kind, missing) VALUES ($1, $2, $3, $4)`, [before.id, actor, mark.kind, mark.missing]);
        const told = dated.concat(marks.filter(mark => TEXT[mark.kind]).map(mark => ({ code: mark.kind, ...(mark.missing ? { missing: mark.missing } : {}), text: TEXT[mark.kind](mark.missing) })));
        return told.length ? told : null;
    } catch (error) {
        log.error('[AiHankAppsHub] flow reminder failed');
        return dated.length ? dated : null;
    }
}

// ---- 每天四個數字 ----------------------------------------------------------------------------------------------------------
const HOUR = 3600000, round = value => Math.round(value * 10) / 10;
function median(list) {
    if (!list.length) return null;
    const sorted = [...list].sort((a, b) => a - b), half = sorted.length >> 1;
    return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}
// Sent back to the writer by somebody else. Asking the checker for more proof, or the writer adding a second PR, is not that.
const BACK_FROM = ['reviewing', 'verifying', 'awaiting_acceptance', 'accepted'], BACK_TO = ['claimed', 'coding', 'reopened'];
function readCard(card, waits = []) {
    const events = card.events, done = events.filter(e => e.to === 'accepted' && e.from !== 'accepted').at(-1);
    const returned = events.filter(e => BACK_FROM.includes(e.from) && BACK_TO.includes(e.to) && (!e.actor || ![card.coder, card.claimedBy].includes(e.actor)));
    let since = null, waitedMs = 0;
    for (const e of events) {
        if (e.to !== 'blocked') { if (since !== null) waitedMs += e.at - since; since = null; }
        else if (since === null && (saysMac(e.note) || waits.some(at => Math.abs(at - e.at) < 5000))) since = e.at;
        else if (since !== null && /在等的人：Mac→/.test(e.note || '')) { waitedMs += e.at - since; since = null; }
    }
    return { id: card.id, hours: (done.at - card.createdAt) / HOUR, waitedMs,
        returned: returned.map(e => String(e.note || '沒有寫原因').replace(/\s+/g, ' ').slice(0, 120)) };
}
// cards: finished ones, each { id, title, requirements, coder, claimedBy, createdAt, events: [{ actor, from, to, at, note }] }; waits: { [id]: [time] }.
function numbers(cards, waits = {}) {
    const read = list => list.map(card => readCard(card, waits[card.id]));
    const group = list => ({ count: list.length, medianHours: list.length ? round(median(list.map(c => c.hours))) : null,
        returned: list.filter(c => c.returned.length).map(c => ({ id: c.id, times: c.returned.length, reasons: c.returned })) });
    const hank = read(cards.filter(isHankCard)), waited = hank.filter(c => c.waitedMs > 0);
    return { hank: { ...group(hank), waitedMac: { count: waited.length, medianMin: waited.length ? Math.round(median(waited.map(c => c.waitedMs)) / 60000) : null, totalMin: Math.round(waited.reduce((sum, c) => sum + c.waitedMs, 0) / 60000) } },
        // One card may carry a whole batch (「Dot 自修批次…（6 件）」): count the fixes as well as the cards.
        dot: { ...group(read(cards.filter(isDotFix))), fixes: cards.filter(isDotFix).reduce((sum, card) => sum + (Number((/^\s*Dot 自修批次.*（(\d+) 件/.exec(card.title) || [])[1]) || 1), 0) } };
}
// 2026-12-28～12-29 finished cards (75), counted by numbers() above, before any of this was in place.
const BASELINE = { label: '12/28～12/29（兩天）', hank: { count: 14, medianHours: 1.6, returned: 4, waitedMac: { count: 6, medianMin: 60, totalMin: 357 } }, dot: { count: 53, fixes: 53, medianHours: 0.8, returned: 0 } };
async function daily(pool, from, to) {
    await prepare(pool);
    const span = [new Date(from), new Date(to)];
    const rows = (await pool.query(`SELECT t.id, t.title, LEFT(t.requirements, 600) AS requirements, t.coder, t.claimed_by, t.created_at,
        (SELECT json_agg(json_build_object('actor', e.actor, 'from', e.from_status, 'to', e.to_status, 'at', e.at, 'note', LEFT(e.note, 300)) ORDER BY e.id) FROM ${EVENT_TABLE} e WHERE e.task_id = t.id AND e.at < $2) AS events
        FROM ${TASK_TABLE} t WHERE t.status = 'accepted' AND NOT COALESCE(t.routine, FALSE) AND t.title !~ '【測試】'
        AND (SELECT MAX(e.at) FROM ${EVENT_TABLE} e WHERE e.task_id = t.id AND e.to_status = 'accepted' AND e.from_status IS DISTINCT FROM 'accepted') BETWEEN $1 AND $2`, span)).rows;
    const marks = (await pool.query(`SELECT task_id, kind, at FROM ${MARK_TABLE} WHERE at < $1 ORDER BY id`, [span[1]])).rows, waits = {};
    for (const mark of marks) if (mark.kind === 'waits_mac') (waits[mark.task_id] || (waits[mark.task_id] = [])).push(new Date(mark.at).getTime());
    const cards = rows.map(row => ({ id: Number(row.id), title: row.title, requirements: row.requirements, coder: row.coder, claimedBy: row.claimed_by, createdAt: new Date(row.created_at).getTime(),
        events: (row.events || []).map(e => ({ ...e, at: new Date(e.at).getTime() })) }));
    const told = kind => [...new Set(marks.filter(mark => mark.kind === kind && new Date(mark.at) >= span[0]).map(mark => Number(mark.task_id)))];
    return { ...numbers(cards, waits), reminded: { looksLike: told('looks_like'), macWork: told('mac_work') }, baseline: BASELINE };
}

module.exports = { isHankCard, isDotFix, looksLikeMissing, saysMac, musesWork, holdWithoutDay, HOLD_HINT, remind, numbers, daily, BASELINE };
