'use strict';
// 發警示（triage.js raise）：問 Hank 的問題，他一定要看得到。
//
// 2026-12-31：他回過的警示，用同一個代號改成新問題再發，頁面照舊放在「已確認」，「要你回的」是 0，他看不到新問題，
// 發的人卻收到成功。所以檢查、寫入、讀回在這裡一次做完：
//   1. 這個代號他確認過，而問題或標題跟他當時看到的不同，或那則已經結案 → 不寫，回 ALREADY_ANSWERED 和他的回答。
//      只更新說明或進度（問題、標題沒變，或開頭寫「正在處理中」）照舊可以。
//   2. 寫入後讀回，用頁面自己的規則（hub-data.js）看是不是在「要你回的」；該在而不在 → RAISE_NOT_LISTED。
//      本來就不是問他的（不用你處理、讓你知道、值班或 Mac 處理）不擋，不然停機這種警示會發不出去。
//   recur：自動監看用的。該擋的時候不退，自己換成 -v2、-v3…；數字不算問題變了（硬碟 91% 變 92% 還是同一件）。
//   check：只檢查、不寫。發警示前要先掛圖的，用它確認代號可以用。
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const inbox = require('./aihankapps-hub-inbox');

const MAX_RECUR = 99, SLUG_MAX = 61;
const fault = (code, detail) => Object.assign(new Error(code), { code, ...(detail ? { detail } : {}) });

let page = null;
function pageRules() {
    if (!page) {
        const sandbox = { window: {}, fetch: async () => { throw new Error('NO_FETCH'); }, encodeURIComponent, Date };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'aihankapps-hub', 'hub-data.js'), 'utf8'), sandbox, { timeout: 2000, filename: 'hub-data.js' });
        page = sandbox.window.HubData;
    }
    return page;
}

const squash = text => String(text || '').replace(/\s+/g, '');
const plainer = (text, recur) => (recur ? squash(text).replace(/[\d.,:：]+/g, '#') : squash(text));
function sameTitle(a, b, recur) {
    const bare = t => plainer(String(pageRules().bareTitle(t || '')).replace(/^\s*(?:(?:值班|Mac)\s*處理|已補上|讓你知道)\s*[：:｜|]\s*/, ''), recur).slice(0, 100);
    return bare(a) === bare(b);
}
// 他確認的時候看到的問題：回過字的有存；只按確認的，用那個時間點之前最後一次的問題
function askThen(ack, row) {
    if (ack.ask) return ack.ask;
    const at = new Date(ack.acked_at).getTime();
    const seen = (Array.isArray(row && row.history) ? row.history : []).filter(h => h && h.ask && Date.parse(h.at) <= at).pop();
    return (seen && seen.ask) || (row && row.ask) || null;
}
// → null 可以寫；不然是給發的人看的一句話
function refusal(note, row, ack, recur = false) {
    if (!ack || !pageRules().waitsForHank({ ...note, state: 'human' }, null)) return null;
    const said = ack.plan ? '已回過：' + String(ack.plan).replace(/\s+/g, ' ').slice(0, 200) : '他按過確認（沒有寫字）';
    if (row && row.state === 'done') return said + '，那則也已經結案；再問他請換新代號';
    const was = askThen(ack, row), titleThen = ack.title || (row && row.title);
    const changed = (was && plainer(was, recur) !== plainer(note.ask, recur)) || (titleThen && !sameTitle(titleThen, note.title, recur));
    return changed ? said + '；問新問題請換新代號' : null;
}

async function read(pool, ref) {
    const row = (await pool.query('SELECT ref, state, title, note, ask, history FROM aihankapps_hub_notes WHERE ref = $1', [ref])).rows[0] || null;
    const ack = (await pool.query("SELECT ref, title, plan, acked_at, to_jsonb(aihankapps_hub_acks)->>'ask' AS ask FROM aihankapps_hub_acks WHERE ref = $1 AND acked_at >= $2",
        [ref, new Date(Date.now() - inbox.ACK_DAYS * 86400000)])).rows[0] || null;   // 頁面也只看這段時間內的確認
    return { row, ack };
}
function refFor(ref, n) {
    if (n === 1) return ref;
    const tail = '-v' + n, base = ref.slice('human-'.length).replace(/-v\d{1,3}$/, '');
    return 'human-' + base.slice(0, SLUG_MAX - tail.length).replace(/-+$/, '') + tail;
}

async function raiseNote(pool, input, { appIds, recur = false, check = false } = {}) {
    const note = inbox.validateNote({ ...input, state: 'human' }, appIds instanceof Set ? appIds : null);
    if (!note.ref.startsWith('human-')) throw fault('NOTE_REF');
    await inbox.prepare(pool);
    let ref = note.ref, why = null, before = null;
    for (let n = 1; n <= (recur ? MAX_RECUR : 1); n += 1) {
        ref = refFor(note.ref, n);
        before = await read(pool, ref);
        why = refusal(note, before.row, before.ack, recur);
        if (!why) break;
    }
    if (why) throw fault('ALREADY_ANSWERED', why);
    if (check) return { ref, ok: true };
    const saved = await inbox.setNote(pool, { ...input, ref, state: 'human' }, { appIds });
    const after = await read(pool, ref);
    const waits = pageRules().waitsForHank;
    const listed = !!after.row && waits(after.row, after.ack);
    // 本來就不是要他回的（Mac 或值班處理、讓你知道、正在處理中），或他回過、這次只更新進度：不在名單是對的
    const should = waits({ ...note, state: 'human' }, null) && !before.ack;
    if (should && !listed) throw fault('RAISE_NOT_LISTED', '寫進去了，但不在「要你回的」名單，Hank 看不到；請換新代號再發一次');
    return { saved, waiting: listed };
}
// 自動監看結案：原代號和它換過的 -v2、-v3… 還開著的一起結
async function resolveFamily(pool, input, { appIds } = {}) {
    const saved = await inbox.setNote(pool, { ...input, state: 'done' }, { appIds });
    const base = String(input.ref).slice('human-'.length);
    const open = (await pool.query("SELECT ref FROM aihankapps_hub_notes WHERE state <> 'done' AND ref LIKE 'human-%-v%'", [])).rows.map(r => r.ref);
    const also = [];
    for (const ref of open) {
        const m = /^human-.+-v(\d{1,3})$/.exec(ref);
        if (!m || Number(m[1]) < 2 || ref !== refFor('human-' + base, Number(m[1]))) continue;
        await inbox.setNote(pool, { ...input, ref, state: 'done' }, { appIds });
        also.push(ref);
    }
    return { saved, also };
}

module.exports = { raiseNote, resolveFamily, refusal };
