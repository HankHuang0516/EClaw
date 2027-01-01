'use strict';

// 回頭看一張卡、算一段時間的數字（副指揮試行，2026-12-28）。Pure functions over the board's own events and the desk records
// (aihankapps-hub-deputy.js), so the days before the trial, which have events only, are counted the same way.

const MINUTE = 60000;
const blockedInfo = require('./aihankapps-hub-blocked');
const SAME_MOMENT = 10 * MINUTE; // two people doing the same thing to a card this close together = done twice
const FLIP = 60 * MINUTE;
const NEXT = { open: '等人來接', claimed: '接手的人做', coding: '寫程式的人做', reviewing: '等總指揮合併', verifying: '驗的人做', awaiting_acceptance: '等總指揮或副指揮驗收',
    blocked: '等卡住的事解決', accepted: '結束', cancelled: '結束' };
const LABEL = { take: '開始處理', release: '放開', expire: '自動放開', send: '傳話', create: '開卡', assign: '改派', accept: '驗收', return: '退回', move: '轉狀態', cancel: '取消', skip: '跳過', help: '幫忙補一部分', audit: '抽查', roster: '改名單', offer: '配給他驗收', ask: '來拿卡，沒拿到', snooze: '到哪天再看', check: '社群核對' };
const STEPS = ['send', 'create', 'assign', 'accept', 'return', 'move', 'cancel', 'check'];

// What a board event was, as a decision. Role edits are logged by the board as 「欄位同步 coder: …」.
function decisionOf(event) {
    if (event.from === 'awaiting_acceptance' && event.to === 'accepted') return 'accept';
    if (event.from === 'awaiting_acceptance' && ['claimed', 'coding', 'verifying'].includes(event.to)) return 'return';
    if (event.from === event.to && /^欄位同步/.test(event.note || '')) return 'assign';
    return null;
}
const target = event => [...String(event.note || '').split('\n')[0].matchAll(/→(muse-\d+|dot)/g)].map(m => m[1]).join(',');

// Decisions about one card, oldest first → the same thing done twice, and decisions that contradict each other.
function clashes(decisions, events) {
    const twice = [], against = [];
    for (let i = 1; i < decisions.length; i += 1) {
        for (let j = i - 1; j >= 0; j -= 1) {
            const a = decisions[j], b = decisions[i], gap = b.at - a.at;
            if (gap > FLIP) break;
            if (a.actor === b.actor) continue;
            if (a.kind === b.kind && gap <= SAME_MOMENT && (a.kind !== 'assign' || a.to === b.to)) { twice.push([a, b]); break; }
            // Work done in between (a new hand-in) makes a different answer normal.
            const worked = events.some(e => e.at > a.at && e.at < b.at && e.from !== e.to && !decisionOf(e));
            if (!worked && ((a.kind === 'return' && b.kind === 'accept') || (a.kind === 'accept' && b.kind === 'return') ||
                (a.kind === 'assign' && b.kind === 'assign' && a.to !== b.to))) { against.push([a, b]); break; }
        }
    }
    return { twice, against };
}
function decisionsOf(events, actions) {
    const list = events.map(e => ({ kind: decisionOf(e), actor: e.actor, at: e.at, to: target(e), event: e.id })).filter(d => d.kind);
    // A message to a Muse is not a board event; only the desk records know about it.
    for (const a of actions) if (a.action === 'send' && a.result === 'ok') list.push({ kind: 'send', actor: a.actor, at: a.at, to: '', action: a.id });
    return list.sort((a, b) => a.at - b.at);
}

function timeline(events, actions) {
    const byEvent = new Map(actions.filter(a => a.eventId).map(a => [a.eventId, a]));
    const steps = events.map(event => {
        const action = byEvent.get(event.id), decision = decisionOf(event);
        return { at: event.at, who: event.actor, did: action ? LABEL[action.action] : decision ? LABEL[decision] : event.from === event.to ? '留言' : '轉狀態',
            from: event.from, to: event.to, event: event.id, note: event.note, next: NEXT[event.to] || null,
            ...(action ? { action: action.id, role: action.role, lock: action.lockId, saw: action.seenEvent, latestThen: action.latestEvent, basis: action.basis, reason: action.reason, prev: action.prevId } : {}),
            doubts: [] };
    });
    for (const a of actions) {
        if (a.eventId) continue;
        steps.push({ at: a.at, who: a.role === 'system' ? '系統' : a.actor, did: (LABEL[a.action] || a.action) + (a.result === 'refused' ? '（被擋）' : ''), action: a.id, role: a.role, lock: a.lockId,
            saw: a.seenEvent, latestThen: a.latestEvent, basis: a.basis, reason: a.reason, prev: a.prevId, ...(a.code ? { code: a.code } : {}),
            ...(a.commandId ? { command: a.commandId } : {}), ...(a.detail ? { detail: a.detail } : {}), doubts: [] });
    }
    steps.sort((a, b) => a.at - b.at || (a.action || 0) - (b.action || 0));
    const stepOf = d => steps.find(s => (d.event && s.event === d.event) || (d.action && s.action === d.action));
    const doubt = (step, kind, why) => { if (step) step.doubts.push({ kind, why }); };

    const expired = new Map(); // actor -> when their lock on this card last ran out
    for (const a of actions) {
        if (a.action === 'expire') { expired.set(a.actor, a.at); continue; }
        if (a.result !== 'ok' || !STEPS.includes(a.action)) continue;
        const step = steps.find(s => s.action === a.id);
        if (a.detail && a.detail.unseen) doubt(step, 'old_view', '動手時還有 ' + a.detail.unseen + ' 則新紀錄沒看到');
        else if (a.seenEvent === null && a.action !== 'create') doubt(step, 'no_view', '沒有他讀過這張卡的紀錄');
        if (expired.has(a.actor)) {
            const others = actions.some(o => o.result === 'ok' && o.at >= expired.get(a.actor) && o.id < a.id && o.actor !== a.actor && STEPS.includes(o.action));
            doubt(step, 'after_expiry', '他的處理時間到期之後才動手' + (others ? '，中間還有別人處理過' : ''));
            expired.delete(a.actor);
        }
        if (a.action === 'accept' && a.detail && (a.detail.missing || []).length) doubt(step, 'weak_accept', '驗收時缺：' + a.detail.missing.join('；'));
        else if (a.action === 'accept' && a.detail && [...(a.detail.unsure || []), ...(a.detail.holderOnly || [])].length) {
            doubt(step, 'weak_accept', [...(a.detail.unsure || []), ...(a.detail.holderOnly || [])].join('；'));
        }
    }
    for (const a of actions) if (a.action === 'audit' && a.detail && !a.detail.passed) doubt(steps.find(s => s.action === a.detail.of), 'wrong_accept', '抽查發現其實沒過：' + a.reason);
    const { twice, against } = clashes(decisionsOf(events, actions), events);
    for (const [a, b] of twice) doubt(stepOf(b), 'twice', a.actor + ' 剛做過同一件事（' + LABEL[b.kind] + '）');
    for (const [a, b] of against) doubt(stepOf(b), 'contradiction', '跟 ' + a.actor + ' 的「' + LABEL[a.kind] + (a.to ? ' ' + a.to : '') + '」互相矛盾，中間沒有新的交件');
    return { steps, doubts: steps.flatMap(s => s.doubts.map(d => ({ at: s.at, who: s.who, did: s.did, event: s.event, action: s.action, ...d }))) };
}

function spread(list) {
    if (!list.length) return { count: 0, medianMin: null, p90Min: null, averageMin: null, longestMin: null };
    const sorted = [...list].sort((a, b) => a - b), at = p => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    const min = ms => Math.round(ms / 6000) / 10;
    return { count: list.length, medianMin: min(at(0.5)), p90Min: min(at(0.9)), averageMin: min(list.reduce((s, v) => s + v, 0) / list.length), longestMin: min(sorted.at(-1)) };
}
const HOUR = 60 * MINUTE, hourOf = at => Math.floor(at / HOUR + 8) % 24; // Taipei
function stats(events, actions, from, to, { shift = [0, 24] } = {}) {
    const cards = new Map(), inside = at => at >= from && at < to;
    for (const e of events) { if (!cards.has(e.taskId)) cards.set(e.taskId, []); cards.get(e.taskId).push(e); }
    const acts = new Map();
    for (const a of actions) if (a.taskId) { if (!acts.has(a.taskId)) acts.set(a.taskId, []); acts.get(a.taskId).push(a); }
    const waited = { awaiting_acceptance: [], blocked: [] }, still = { awaiting_acceptance: 0, blocked: 0 };
    // 看板卡 1570: 每日數字把卡住分兩種（排好時間在等／真的卡住），再分等誰。
    // 解開的那段照進卡住時寫的再看時間分：還沒到就解開算排好時間在等，到期還沒解開的那段算真的卡住
    // （從再看時間起算）；沒寫再看時間的整段算真的卡住。還卡著的照窗口結束那一刻分。
    const split = { scheduled: [], stuck: [] }, splitStill = { scheduled: 0, stuck: 0 };
    const byWhoOf = () => ({ mac: 0, hank: 0, muse: 0, external: 0, unknown: 0 });
    // byWho 只算已解開的段（合計＝count），還卡著的等誰另放 stillByWho，不混加。
    const splitByWho = { scheduled: byWhoOf(), stuck: byWhoOf() };
    const splitStillByWho = { scheduled: byWhoOf(), stuck: byWhoOf() };
    // 等的那張卡何時結案（事件裡看得到的），等卡的段在那之後算真的卡住。
    const doneAt = new Map();
    for (const e of events) if (['accepted', 'cancelled'].includes(e.to) && e.from !== e.to && !doneAt.has(e.taskId)) doneAt.set(e.taskId, e.at);
    // Finished cards by who they went to first: a deputy (offered), or straight to the holder; nights apart, deputies are off then.
    const offers = new Map(actions.filter(a => a.action === 'offer' && a.detail).map(a => [a.detail.event, a])), first = { deputy: [], holder: [], night: [] };
    let byDeputy = 0;
    let twice = 0, against = 0;
    const samples = [];
    for (const [id, list] of cards) {
        for (const status of Object.keys(waited)) {
            let since = null, entry = null, entryNote = null, entryWaitingOn = null, entryRoutine = false;
            for (const e of list) {
                if (e.to === status && e.from !== status) { since = e.at; entry = e.id; entryNote = e.note; entryWaitingOn = e.waitingOn ?? null; entryRoutine = e.routine === true; }
                else if (since !== null && e.from === status && e.to !== status) {
                    if (inside(e.at)) {
                        waited[status].push(e.at - since);
                        if (status === 'blocked' && !entryRoutine) { // 例行卡不進每日卡住數字，跟總覽同口徑
                            const parsed = blockedInfo.parse(entryNote, { now: since, waitingOn: entryWaitingOn });
                            const who = parsed.who || 'unknown';
                            if (parsed.recheckAt !== null && parsed.recheckAt > since && e.at <= parsed.recheckAt) {
                                split.scheduled.push(e.at - since); splitByWho.scheduled[who] += 1;
                            } else if (parsed.recheckAt !== null && parsed.recheckAt > since) {
                                split.scheduled.push(parsed.recheckAt - since); splitByWho.scheduled[who] += 1;
                                split.stuck.push(e.at - parsed.recheckAt); splitByWho.stuck[who] += 1;
                            } else if (parsed.waitingCardId !== null && parsed.recheckAt === null
                                && !(doneAt.get(parsed.waitingCardId) <= since)) {
                                const gone = doneAt.get(parsed.waitingCardId);
                                if (gone && gone < e.at) { // 等的卡結案後還沒動的那段算真的卡住
                                    split.scheduled.push(gone - since); splitByWho.scheduled[who] += 1;
                                    split.stuck.push(e.at - gone); splitByWho.stuck[who] += 1;
                                } else { split.scheduled.push(e.at - since); splitByWho.scheduled[who] += 1; }
                            } else { split.stuck.push(e.at - since); splitByWho.stuck[who] += 1; }
                        }
                        if (status === 'awaiting_acceptance') {
                            const offer = offers.get(entry), hour = hourOf(since);
                            first[offer ? 'deputy' : hour < shift[0] || hour >= shift[1] ? 'night' : 'holder'].push(e.at - since);
                            if (offer && offer.actor === e.actor) byDeputy += 1;
                        }
                    }
                    since = null;
                }
            }
            if (since !== null) {
                still[status] += 1;
                if (status === 'blocked' && !entryRoutine) {
                    const done = new Set([...doneAt].filter(([, at]) => at <= to).map(([taskId]) => taskId));
                    const found = blockedInfo.classify({ status: 'blocked', routine: false,
                        blockedReason: entryNote, waitingOn: entryWaitingOn }, to, done);
                    splitStill[found.kind] += 1; splitStillByWho[found.kind][found.who || 'unknown'] += 1;
                }
            }
        }
        const found = clashes(decisionsOf(list, acts.get(id) || []), list);
        for (const [kind, pairs] of [['重複處理', found.twice], ['互相矛盾', found.against]]) for (const [a, b] of pairs.filter(([, b_]) => inside(b_.at))) {
            if (kind === '重複處理') twice += 1; else against += 1;
            if (samples.length < 40) samples.push({ card: id, kind, what: LABEL[b.kind], first: a.actor, second: b.actor, at: b.at });
        }
    }
    const people = {};
    for (const [list, kindOf] of [[events, decisionOf]]) for (const e of list) { const kind = inside(e.at) && kindOf(e); if (kind) { const p = people[e.actor] || (people[e.actor] = {}); p[kind] = (p[kind] || 0) + 1; } }
    const done = actions.filter(a => a.result === 'ok' && STEPS.includes(a.action)), refused = {};
    for (const a of done) if (a.action === 'send') { const p = people[a.actor] || (people[a.actor] = {}); p.send = (p.send || 0) + 1; }
    for (const a of done) if (a.action === 'check') { const p = people[a.actor] || (people[a.actor] = {}); p.check = (p.check || 0) + 1; }
    const refusedBy = {}, desk = {};
    for (const a of actions) if (a.result === 'refused') {
        refused[a.code] = (refused[a.code] || 0) + 1;
        const mine = refusedBy[a.actor] || (refusedBy[a.actor] = {}); mine[a.code] = (mine[a.code] || 0) + 1;
    }
    // What each person did with the work list, besides decisions. A card somebody else decided while it was kept is not a miss
    // (records written before 12/29 evening say 'missed' for those too).
    const settled = a => (cards.get(a.taskId) || []).some(e => e.from === 'awaiting_acceptance' && e.to !== e.from && e.at <= a.detail.expiredAt && e.at > a.detail.expiredAt - 5 * MINUTE);
    for (const a of actions) if (a.result === 'ok') {
        const kind = a.action === 'expire' ? (a.detail && a.detail.offer === 'missed' && !settled(a) ? 'missed' : null) : ['offer', 'ask', 'skip', 'help'].includes(a.action) ? a.action : null;
        if (!kind) continue;
        const d = desk[a.actor] || (desk[a.actor] = { offer: 0, missed: 0, ask: 0, skip: 0, help: 0, lastSkip: null, lastAsk: null });
        d[kind] += 1;
        if (kind === 'skip') d.lastSkip = a.reason; else if (kind === 'ask') d.lastAsk = a.reason;
    }
    const audited = actions.filter(a => a.action === 'audit' && a.result === 'ok' && a.detail), wrong = audited.filter(a => !a.detail.passed).length;
    const spent = {};
    for (const a of done) if (a.spentMs !== null) (spent[a.actor] || (spent[a.actor] = [])).push(a.spentMs);
    return { waitingAcceptance: { ...spread(waited.awaiting_acceptance), stillWaiting: still.awaiting_acceptance }, blocked: { ...spread(waited.blocked), stillBlocked: still.blocked },
        blockedSplit: { scheduled: { ...spread(split.scheduled), still: splitStill.scheduled, byWho: splitByWho.scheduled, stillByWho: splitStillByWho.scheduled },
            stuck: { ...spread(split.stuck), still: splitStill.stuck, byWho: splitByWho.stuck, stillByWho: splitStillByWho.stuck } },
        doneTwice: twice, contradictions: against, samples, decisions: people, refused, refusedBy, desk,
        firstTo: { deputy: { ...spread(first.deputy), decidedByDeputy: byDeputy }, holder: spread(first.holder), night: spread(first.night) },
        audits: { checked: audited.length, wrong, wrongPct: audited.length ? Math.round(wrong / audited.length * 1000) / 10 : null }, timePerDecision: Object.fromEntries(Object.entries(spent).map(([who, list]) => [who, spread(list)])) };
}

// 一位副手今天做了幾件；0 件就說原因。Passing on a card is not counted as a piece of work, but it is said.
const DID = ['accept', 'return', 'assign', 'send', 'check'];
function helper(who, day) {
    const did = day.decisions[who] || {}, desk = day.desk[who] || {}, refused = day.refusedBy[who] || {};
    const count = DID.reduce((sum, kind) => sum + (did[kind] || 0), 0), codes = Object.entries(refused);
    const why = [];
    if (desk.missed) why.push('配到 ' + desk.offer + ' 張等驗收，' + desk.missed + ' 張 5 分鐘內沒有動手');
    if (desk.skip) why.push('拿了 ' + desk.skip + ' 張都跳過，最後一次的理由：' + desk.lastSkip);
    if (codes.length) why.push('被擋 ' + codes.reduce((sum, [, n]) => sum + n, 0) + ' 次（' + codes.map(([code, n]) => code + ' ' + n).join('、') + '）');
    if (desk.ask) why.push('來拿 ' + desk.ask + ' 次沒拿到：' + desk.lastAsk);
    return { count, did, skipped: desk.skip || 0, helped: desk.help || 0, offered: desk.offer || 0, missed: desk.missed || 0, asked: desk.ask || 0, refused,
        reason: count ? null : why.join('；') || '一次都沒有來拿卡（排程沒跑，或沒有被叫醒）' };
}

// 停止條件（Hank 2026-12-28）：任何一項成立就建議停。Waiting for acceptance was already short before the trial, so it only has to
// stay short; the real wait was on blocked cards, so that is what has to improve. Too few cards prove nothing either way.
const ENOUGH = 5, CLASHES = 3, WRONG_PCT = 10, ACCEPT_MIN = 10;
function verdict(day, base) {
    const reasons = [], notJudged = [], clash = day.doneTwice + day.contradictions;
    if (clash >= CLASHES) reasons.push('重複處理或互相矛盾 ' + clash + ' 次（一天 ' + CLASHES + ' 次以上）');
    if (day.audits.checked < ENOUGH) notJudged.push('誤放行：抽查 ' + day.audits.checked + ' 張，件數太少，不判斷');
    else if (day.audits.wrongPct > WRONG_PCT) reasons.push('副指揮誤放行 ' + day.audits.wrongPct + '%（超過 ' + WRONG_PCT + '%）');
    if (day.blocked.count < ENOUGH) notJudged.push('卡住：解開 ' + day.blocked.count + ' 張，件數太少，不判斷');
    else if (base.blocked.medianMin === null) notJudged.push('卡住：試行前沒有數字可以比，不判斷');
    else if (day.blocked.medianMin >= base.blocked.medianMin) reasons.push('卡住沒有變短：中位數 ' + day.blocked.medianMin + ' 分鐘，試行前 ' + base.blocked.medianMin + ' 分鐘');
    const wait = day.waitingAcceptance.medianMin;
    if (wait !== null && wait > ACCEPT_MIN) reasons.push('等驗收變慢：中位數 ' + wait + ' 分鐘（超過 ' + ACCEPT_MIN + ' 分鐘）');
    return { suggestStop: reasons.length > 0, reasons, notJudged,
        summary: (reasons.length ? '建議停：' + reasons.join('；') : '沒有碰到停止條件') + (notJudged.length ? '。' + notJudged.join('；') : '') };
}

module.exports = { verdict, timeline, stats, helper, decisionOf, clashes };
