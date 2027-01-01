'use strict';

// 12/30: the seat holder was refused for the shape of a request many times a day. Two causes were on our side:
//   1. what the board prints (fromHank, waitingFor, blockedReason…) was refused when the same names came back in a write;
//   2. a refusal showed every field as '…', which is refused again when it is copied, or gave no reason at all.
// This file reads the spellings that can only mean one thing, and holds an example of each write that works as it stands.
// Nothing is dropped silently: whatever is left out of a write is named, with the reason, in `ignoredFields` of the answer.

// ---- board writes ---------------------------------------------------------------------------------------------------
// Printed by the board and worked out by the server, so a copy of them asks for nothing.
const PRINTED = {
    fromHank: '伺服器自己看標題和需求判斷，不用帶',
    waitingLabel: '伺服器自己算的，不用帶',
    waitingFor: '伺服器照狀態自己算在等誰，不用帶。在等 Mac 或 Hank 用 waitingOn（mac 或 hank）；在等別的 muse 就寫在 note 裡，並用 muse.send 告訴對方',
    blockedReason: '卡住的原因寫在 note，不用另外帶',
};
const WAITS = { mac: 'mac', hank: 'hank' };
const EXAMPLES = {
    create: { title: '範例標題', requirements: '執行：muse-1｜核對：muse-2\n要做的事', acceptance: '怎樣算完成', kind: 'ops', priority: 'P2' },
    createCode: { title: '範例標題', requirements: '要改的地方', acceptance: '怎樣算完成', kind: 'code', repo: 'HankHuang0516/EClaw', coder: 'muse-1', reviewer: 'muse-2' },
    move: { to: 'blocked', waitingOn: 'mac', note: '等誰：Mac；等什麼：錄完音；再看：01/03 09:00' },
    assign: { assignee: 'muse-1', reason: '為什麼換人' },
    assignCode: { coder: 'muse-1', reviewer: 'muse-2', reason: '為什麼換人' },
};
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const empty = value => value === null || value === undefined || value === '';

// action: 'create' | 'move' | 'assign'. Returns a new body plus what was left out; the caller's own checks still apply.
function tidyTask(action, raw, blocked = false) {
    if (!isObject(raw)) return { body: raw, ignored: null };
    const body = { ...raw }, ignored = {};
    const drop = key => { if (!empty(body[key]) && body[key] !== false) ignored[key] = PRINTED[key]; delete body[key]; };
    if (action === 'create') {
        // The person to do it: a code card has a field for that, every other kind names them in the first line.
        for (const key of ['claimedBy', 'assignee']) if (key in body && empty(body[key])) delete body[key];
        if ('assignee' in body && body.claimedBy === body.assignee) delete body.claimedBy;
        if ('claimedBy' in body && !('assignee' in body)) { body.assignee = body.claimedBy; delete body.claimedBy; }
    }
    if ('blockedReason' in body) {
        if (action === 'move' && body.to === 'blocked' && typeof body.blockedReason === 'string' && empty(body.note)) { body.note = body.blockedReason; delete body.blockedReason; }
        else if (body.blockedReason === body.note) delete body.blockedReason;
        else drop('blockedReason');
    }
    if ('waitingFor' in body) {
        const who = typeof body.waitingFor === 'string' ? WAITS[body.waitingFor.trim().toLowerCase()] : null;
        const waits = action === 'move' ? body.to === 'blocked' : action === 'assign' && blocked;
        if (who && waits && empty(body.waitingOn)) { body.waitingOn = who; delete body.waitingFor; }
        else if (who && body.waitingOn === who) delete body.waitingFor;
        else drop('waitingFor');
    }
    for (const key of ['fromHank', 'waitingLabel']) if (key in body) drop(key);
    return { body, ignored: Object.keys(ignored).length ? ignored : null };
}

// ---- commands -------------------------------------------------------------------------------------------------------
const TARGET_NAMES = ['who', 'muse', 'target'];   // all of them can only be the Muse a message goes to
// `verbs`: name → { required, optional }. `meta`: what may stand beside args of a muse.send.
function tidyCommand(raw, verbs, meta = []) {
    if (!isObject(raw)) return raw;
    let body = raw;
    if (isObject(body.command) && Object.keys(body).length === 1) body = body.command;            // one wrapper too many
    if (!('verb' in body) && typeof body.command === 'string' && Object.hasOwn(verbs, body.command)) { const { command, ...rest } = body; body = { verb: command, ...rest }; }
    if (typeof body.verb !== 'string' || !Object.hasOwn(verbs, body.verb)) return body;
    if (typeof body.args === 'string') {
        try { const args = JSON.parse(body.args); if (isObject(args)) body = { ...body, args }; } catch (_) { /* refused below as it is */ }
    }
    const { required = [], optional = [] } = verbs[body.verb], names = [...required, ...optional];
    const known = key => names.includes(key) || (names.includes('to') && TARGET_NAMES.includes(key));
    if (!('args' in body)) {                                                                       // the args written one level too high
        const top = {}, args = {};
        for (const [key, value] of Object.entries(body)) (known(key) && !(body.verb === 'muse.send' && meta.includes(key)) ? args : top)[key] = value;
        if (Object.keys(args).length) body = { ...top, args };
    }
    if (isObject(body.args) && names.includes('to')) {
        const others = TARGET_NAMES.filter(key => key in body.args), said = [...new Set([...others, 'to'].filter(key => key in body.args).map(key => body.args[key]))];
        if (others.length && said.length === 1) body = { ...body, args: { ...Object.fromEntries(Object.entries(body.args).filter(([key]) => !others.includes(key))), to: said[0] } };
    }
    return body;
}
// Names only, never what was written in them: enough to see next time what was really sent.
function sentNames(raw) {
    const clean = value => (isObject(value) ? Object.keys(value).slice(0, 12).map(key => key.replace(/[^\w.-]/g, '').slice(0, 30)) : [value === undefined ? '(none)' : '(' + (Array.isArray(value) ? 'array' : typeof value) + ')']);
    return isObject(raw) ? { body: clean(raw), ...('args' in raw ? { args: clean(raw.args) } : {}) } : { body: clean(raw) };
}

module.exports = { EXAMPLES, tidyTask, tidyCommand, sentNames };
