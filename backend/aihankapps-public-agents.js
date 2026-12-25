'use strict';

// 公開版 Agent 動態 (Hank 2026-12-15「把APP作品集內的dot專案進度移除 然後把Agent動態移到APP作品集的層級並公開展示，不洩漏任何
// 私密信息」, and 「公開版 Agent 動態上，平台名稱要照實寫」；看板 #197 Hank #159 更正 #131：兩邊 Agent 動態圖
// 100% 長得一樣，公開頁只是把工作流卡資訊亂碼遮蔽）。
//
// GET /api/aihankapps/agents/public, no sign-in. It reads the one row the hub's Agent 動態 already comes from
// (aihankapps_hub_sources, id 'agents', detail.agents; its shape is in aihankapps-hub-agents.js) and builds a new object
// from a whitelist. Nothing of the stored snapshot is passed on as it is, and no text of it is ever copied:
//   nodes  — { id, kind, name, status, perHour?, donePerHour?, tier? }
//            donePerHour is the whole-number hourly average (看板 #289: the collector's one-decimal average,
//            rounded here; the same kind of 「次數」 as comm.perHour), tier the size bucket from work.done24h
//            (0: none done in 24h, 1: 1–29, 2: 30 or more). The one-decimal value and done24h itself stay
//            hub-only. If the duty officer does not agree to publishing these two, mask them again.
//            id and name come from fixed rules: 總指揮, Dot, Muse N (the number only, whatever the label says), the
//            platforms by the PLATFORMS table (real names, as Hank decided), the tools by the TOOLS table; any other
//            platform is 上架平台, any other tool 工具, any other agent Agent. kind and status from fixed lists.
//   links  — { from, to, kind, perHour? }
//   events — { at, kind, who?, to?, n?, m?, text }: one of the fixed sentences in SAY, filled with the names above and
//            numbers only. An event that does not fit one is dropped.
//   overview — { agents, working, waiting, stuck, unknown?, asOf? }: the same counts the hub's 總覽 shows (stuck counts
//            stuck + offline agents), computed here from the public nodes so both places read one number.
//            unknown: how many could not be read, when any. With more than half unread the three numbers are those of
//            the last snapshot that could be read (asOf says when), or null when there is none — never a misleading 0.
//            The hub's other overview rows (24 小時上架, the usage table) stay hub-only: work counts and
//            usage are private (below), so they are not part of the shared overview.
//   holder — the duty holder's public id ('muse-N' or 'dot') or null (empty seat, holder not on the map, or
//            no commander node to merge with). Only the code name the map already shows; no seat history,
//            no since/by, nothing else of the seat row. Both places draw the one merged centre circle (#130).
//   tasks  — the task flow, masked (看板 #197): the same compact tasks the hub's /data attaches to its
//            agents share (hubTasks.loadCompact), each item rebuilt by maskTask() before it leaves here:
//            id → same-length gibberish that is unique within this answer but carries no real number;
//            title and every event note → same-length gibberish (only length, spaces and the broad kind of
//            each character survive, so the layout does not move); actor/claimedBy/coder/assigned/reviewer
//            stay only when they are a public code name (commander, dot, muse-N), anything else is masked
//            the same way. Status, priority and times stay (they are not work content). The page renders
//            them with the same shared renderer as the hub (backend/public/AiHankApps/shared/
//            agents-constellation.js), so the map, overview and task flow sit in the same places.
//   battery — the fleet battery (看板 #199, Hank #161): one aggregate % over every muse's weekly quota
//            plus extra tokens, computed here from the stored snapshot with the same formula the shared
//            renderer uses on the hub (batteryOf in agents-constellation.js; a sync test holds the two to
//            the same number on the same snapshot). Only { pct, muses, counted, missing, extraMissing }
//            leaves: no per-muse usage, no token totals. pct null when no muse's usage could be read.
//            battery.history (看板 #229) is the recorded series of that same aggregate % (see below):
//            { firstAt, points24h, points7d }, each point [at, pct] only — still no per-muse anything.
//   at, asOf — to the minute.
// Never in it: individual weekly usage, individual extra tokens, the revive ring, roles, groups, detail rows,
// work counts, dispatch or task numbers, titles, pull request or file names, any text from the snapshot,
// hosts, addresses, deployment ids. The one usage-derived number that leaves is the aggregate battery %
// above (Hank #161 asked for it on both pages, same place, same number).
// The exceptions are the two count-like numbers on a node (看板 #289): donePerHour, the hourly average as a
// whole number, and tier, a three-bucket size from done24h — both coarser than the counts they come from, and
// neither carries the one-decimal value or done24h itself. If the duty officer does not agree to publishing
// them, mask them again (drop the two fields from the node below).
// A task's real number, title, note (which may hold a PR link) or non-public actor never appears here:
// maskTask() is the only way a task reaches the answer, and a test holds that no real task string survives.
//
// Cost (Hank 2026-12-13「不要把成本轉嫁到後端」): no table, no timer, no polling. One SELECT (the agents row, with the
// seat holder read in the same statement) plus the compact task read, at most once a minute
// per server (the answer is kept in memory for TTL_MS; readers at the same moment share one read), and a public
// one-minute cache header. The page reads it at most once a minute, and not while its tab is hidden.
// A failed task read only breaks the task-flow block ({ visible: true, error: true, items: [] }), never the map.
// 看板 #229 adds one small table and one 15-minute recorder for the battery history (below): the public
// answer's history read rides the same one-minute refresh (one more SELECT in the same transaction;
// a missing table or a failed read only means history null, never a broken map), and the recorder writes
// at most one row per snapshot version (INSERT ... ON CONFLICT DO NOTHING) plus a 7-day prune per tick.
//
// The old portfolio page /AiHankApps/dot-progress/ now goes back to the portfolio home (redirectDotProgress);
// /api/dot-progress stays as it is.

const express = require('express');
const path = require('path');
const HUB = require('./aihankapps-hub-agents');

const TTL_MS = 60000;
const MINUTE = 60000, HOUR = 3600000;
const QUERY_TIMEOUT_MS = 5000;
// What is read of the stored snapshot (the most the hub can keep; anything past it is not looked at) and the public
// answer's own limits. Like the hub's (2026-12-23, Hank「Agent 動態 為何沒有同步最新的代理數量 必須走長期方案的修復方式」),
// these grow with the agents: the nodes that are not agents keep the fixed allowance below, and each agent brings one
// node, four links and 512 bytes (a public agent takes about 110 bytes and two links). They used to be a fixed 40 nodes
// read and shown, so with the hub taking every Muse, the last nodes read (Dot and the tools) would have fallen off this
// page. A snapshot at the hub's limits fits as it is, at any number of agents (a test holds that).
const READ = Object.freeze({ nodes: HUB.LARGEST.nodes, links: HUB.LARGEST.links, events: HUB.LARGEST.events });
const LIMITS = Object.freeze({ nodes: 40, links: 80, events: 20, bytes: 16 * 1024, perAgent: Object.freeze({ nodes: 1, links: 4, bytes: 512 }), tasks: 100, taskBytes: 128 * 1024 });
// The limits for an answer with `agents` agents (a set of limits without perAgent stays as it is).
function limitsAt(limits, agents) {
    const per = (limits && limits.perAgent) || {};
    const grow = (key, base) => base + (Number(per[key]) || 0) * agents;
    return { ...limits, nodes: grow('nodes', limits.nodes), links: grow('links', limits.links), bytes: grow('bytes', limits.bytes) };
}

const KINDS = Object.freeze(['commander', 'agent', 'platform', 'tool']);
const STATUSES = Object.freeze(['working', 'idle', 'waiting', 'stuck', 'offline', 'standby', 'resting', 'ok', 'warn', 'crit', 'unknown']);
const LINK_KINDS = Object.freeze(['dispatch', 'assign', 'standby', 'verify', 'approve', 'report']);
// Platforms by the collector's node id (nodeId('p-' + roster key)): written as they are.
const PLATFORMS = Object.freeze({ 'p-fb': 'FB', 'p-threads': 'Threads', 'p-fb-threads': 'FB＋Threads', 'p-dcard': 'Dcard', 'p-ruten': '露天', 'p-shopee': '蝦皮', 'p-carousell': '旋轉拍賣' });
// Tools by the collector's node id: a general name each. A tool not listed here is 工具.
const TOOLS = Object.freeze({ console: Object.freeze({ id: 't-console', name: '工作總站' }), verifier: Object.freeze({ id: 't-verifier', name: '上架核對' }) });
const GENERIC = Object.freeze({ commander: '總指揮', agent: 'Agent', platform: '上架平台', tool: '工具' });

// The only sentences an event can say (zh-TW). The page says the same in every language from kind, who, to, n and m.
const SAY = Object.freeze({
    listed: '{who}在{to}上架了{n}件',
    listed_plain: '{to}上架了{n}件',
    skipped: '{to}這輪跳過',
    verified: '{who}檢查了{n}件，全部通過',
    failed: '{who}檢查了{n}件，{m}件待複查',
    merged: '{who}合併了{n}個 PR',
    dispatch: '{who}派工給{to}',
    done: '{who}回報完成',
    stuck: '{who}回報卡住',
    ack: '{who}收到派工',
    joined: '{who}開始入職',
    repaired: '{who}的分頁已自動修復',
});
const EVENT_KINDS = Object.freeze(Object.keys(SAY).filter(k => k !== 'listed_plain'));

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
const toMinute = t => (typeof t === 'number' && Number.isFinite(t) && t > 0 ? Math.floor(t / MINUTE) * MINUTE : null);
const count = (v, max = 10000) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : undefined);
// work.done24h as a three-bucket size (看板 #289, Agent 節點才有——球體大小是 Agent 的概念，平台／工具沒有球體):
// 0 done in 24h → 0 (small), 1–29 → 1 (medium), 30 or more → 2 (large). No done24h read → no tier;
// the renderer then falls back to medium.
const tierOf = d => (typeof d === 'number' && Number.isFinite(d) ? (d >= 30 ? 2 : d >= 1 ? 1 : 0) : undefined);
// A number written in the collector's fixed line, e.g. 「露天 上架 10 件」: digits only, never any word around them.
const numberIn = (text, re) => { const m = typeof text === 'string' ? re.exec(text) : null; return m ? m.slice(1).map(Number) : null; };
// A space between Chinese and Latin letters or digits (「Muse 5 在露天上架了 10 件」).
const spaced = s => s.replace(/([㐀-鿿])(?=[A-Za-z0-9])/g, '$1 ').replace(/([A-Za-z0-9])(?=[㐀-鿿])/g, '$1 ');
function sentence(kind, names) {
    return spaced(SAY[kind].replace(/\{(who|to|n|m)\}/g, (_, k) => String(names[k])));
}

// ---- 任務流遮蔽（看板 #197）-----------------------------------------------------------
// 公開頁要有任務流區塊（跟中樞同一版面），但卡號、標題、需求／留言、PR 連結、指派細節不能離開後端。
// 遮蔽在這裡做、一次做完：公開答案裡只有亂碼，任何真實卡資訊都不進 JSON、HTML 或 JS。
// 亂碼只保留版面需要的東西：字元數（同長度才不會改排版）、空格（不斷行）、字元大類（數字／拉丁／其他，
// 寬度才對得上）。內容不可讀、不可還原：同一個字在不同位置可能變成不同亂碼，亂碼也對不回原文。
//   數字 → '•' 類小點（跟數字同寬）；拉丁字母 → '×'；其他（含中文、標點）→ '※'；空格 → 空格。
// 卡號是例外：同一份答案裡每張卡的亂碼卡號必須不同（渲染器拿它當 key 找卡、排位、開明細），
// 又不能是真的號碼。做法是「同位數裡的第幾張」：把該位數的卡依出現順序編 0、1、2…，
// 用十個小點字（MASK_DIGITS）寫成同位數的十進位。只洩漏「同位數裡第幾張」，不含真實卡號。
const MASK_DIGITS = Object.freeze(['•', '◦', '·', '∙', '⋅', '․', '°', '¤', '∗', '⁃']);
const MASK_LETTER = '×', MASK_OTHER = '※';
const MASKED_RE = /^[•◦·∙⋅․°¤∗⁃×※ ]*$/;
const TASK_STATUSES = Object.freeze(['open', 'claimed', 'coding', 'reviewing', 'verifying', 'awaiting_acceptance', 'accepted', 'blocked', 'cancelled']);
const PRIORITIES = Object.freeze(['P0', 'P1', 'P2', 'P3']);
// 公開頁上可以出現的身分：地圖上本來就有的代號。其他身分（admin、console、duet-ro……）一樣遮掉。
const PUBLIC_IDENTITY = /^(?:commander|dot|muse-[1-9]\d?)$/;
const maskChar = c => c === ' ' ? ' ' : /[0-9]/.test(c) ? MASK_DIGITS[0] : /[A-Za-z]/.test(c) ? MASK_LETTER : MASK_OTHER;
const maskText = s => typeof s !== 'string' ? '' : Array.from(s).map(maskChar).join('');
const maskWho = v => (typeof v === 'string' && PUBLIC_IDENTITY.test(v) ? v : (typeof v === 'string' && v ? maskText(v) : null));
const maskId = (id, ordinal) => {
    const digits = String(Number.isSafeInteger(id) && id > 0 ? id : 1).length;
    let n = ordinal % (10 ** digits), out = '';
    for (let i = 0; i < digits; i++) { out = MASK_DIGITS[n % 10] + out; n = Math.floor(n / 10); }
    return out;
};
const firstLine = (s, max) => String(s).split('\n')[0].slice(0, max);
// 一張 compact 任務 → 公開版（ordinal 是同位數裡第幾張，見 maskId）。
function maskTask(row, ordinal = 0) {
    const t = isObj(row) ? row : {};
    const events = (Array.isArray(t.events) ? t.events : []).slice(-5).map(e => {
        const ev = isObj(e) ? e : {};
        return { actor: maskWho(ev.actor), from: typeof ev.from === 'string' && TASK_STATUSES.includes(ev.from) ? ev.from : null,
            to: typeof ev.to === 'string' && TASK_STATUSES.includes(ev.to) ? ev.to : null,
            note: typeof ev.note === 'string' ? maskText(firstLine(ev.note, 120)) : null,
            at: toMinute(ev.at) };
    });
    return { id: maskId(Number(t.id), ordinal), title: maskText(String(t.title || '')),
        status: TASK_STATUSES.includes(t.status) ? t.status : 'open',
        assigned: maskWho(t.assigned), claimedBy: maskWho(t.claimedBy), coder: maskWho(t.coder), reviewer: maskWho(t.reviewer),
        priority: PRIORITIES.includes(t.priority) ? t.priority : 'P2',
        updatedAt: toMinute(t.updatedAt), lastEventAt: toMinute(t.lastEventAt), events };
}
// 讀不到任務（loadCompact 失敗）只壞任務流那一欄：{ error: true }；沒有任務就是空清單。
// 超過任務位元組上限時，先丟最舊的已結案卡（未結案卡絕對不先丟）：清單照更新時間新到舊排，
// 舊端在尾；看板 #197：舊寫法從尾端 pop，先丟到最舊的未結卡 #119。closedTotal 是 loadCompact
// 回傳清單裡的已結案總數（只在 >0 時附上，空答案形狀不變），供「近 24 小時結案」顯示。
const CLOSED_STATUSES = ['accepted', 'cancelled'];
function publicTasks(tasks, limits = LIMITS) {
    if (isObj(tasks) && tasks.error === true) return { visible: true, error: true, items: [] };
    const rows = Array.isArray(tasks) ? tasks : [];
    const seen = new Map();
    const items = rows.slice(0, limits.tasks).map(row => {
        const id = Number(isObj(row) ? row.id : NaN);
        const digits = String(Number.isSafeInteger(id) && id > 0 ? id : 1).length;
        const ordinal = seen.get(digits) || 0;
        seen.set(digits, ordinal + 1);
        return maskTask(row, ordinal);
    });
    const closedTotal = rows.slice(0, limits.tasks).filter(r => isObj(r) && CLOSED_STATUSES.includes(r.status)).length;
    const out = { visible: true, items };
    if (closedTotal > 0) out.closedTotal = closedTotal;
    while (size(out) > limits.taskBytes && out.items.length) {
        let idx = -1;
        for (let i = out.items.length - 1; i >= 0; i--) if (CLOSED_STATUSES.includes(out.items[i].status)) { idx = i; break; }
        if (idx < 0) out.items.pop(); else out.items.splice(idx, 1);
    }
    return out;
}

// ---- 總電量彙總（看板 #199）-------------------------------------------------------------------
// 全體 muse 當週額度＋額外 token 換算成一個 %，公式與共用渲染器的 batteryOf 完全相同
// （agents-constellation.js 有完整說明；同步測試把兩邊放在同一份快照上對數字，改一邊要改另一邊）：
//   計入的 muse＝kind agent 且 group 'Muse' 或 id muse-N，且 usage.leftPct 讀得到（0–100）。
//   額外池大小 extraCap：extraLeft 與 extraUsedPct 都讀得到且已用 <100% 時
//     extraCap = extraLeft ÷ (1 − extraUsedPct/100)；只讀得到 extraLeft 時 extraCap = extraLeft（下限）；
//     extraLeft 讀不到（null）或已用 100% 時這位 muse 的額外不計入，記 extraMissing；
//     沒有 extraLeft 欄位＝沒有額外池（0）。
//   當週額度等值 weeklyUnit＝已知 extraCap（>0）的中位數（智慧調整，不寫死；新增/移除 muse、
//     額度重置、池大小改變自動重算）；沒有已知 extraCap 時電量＝當週剩餘% 平均。
//   電量% = 100 × Σ(leftPct/100 × weeklyUnit ＋ extraLeft) ÷ Σ(weeklyUnit ＋ extraCap)。
//   一位都讀不到時 pct＝null（畫面顯示「讀不到」），不編造。
// 只回彙總：{ pct, muses, counted, missing, extraMissing }。個別 muse 用量、token 總量都不出後端。
const finNum = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
function batteryOf(nodes) {
    const muses = (Array.isArray(nodes) ? nodes : []).filter(n => isObj(n) && n.kind === 'agent' &&
        (n.group === 'Muse' || /^muse-\d+$/.test(typeof n.id === 'string' ? n.id : '')));
    const rows = [];
    let extraMissing = 0;
    for (const n of muses) {
        const u = isObj(n.usage) ? n.usage : null, leftPct = u ? finNum(u.leftPct) : null;
        if (leftPct == null || leftPct < 0 || leftPct > 100) continue;
        let extraLeft = 0, extraCap = 0;
        if (u.extraLeft !== undefined) {
            const left = finNum(u.extraLeft), used = finNum(u.extraUsedPct);
            if (left != null && left >= 0 && (used == null || (used >= 0 && used < 100))) {
                extraLeft = left;
                extraCap = used != null && used > 0 ? left / (1 - used / 100) : left;
            } else extraMissing++;
        }
        rows.push({ leftPct, extraLeft, extraCap });
    }
    const caps = rows.map(r => r.extraCap).filter(c => c > 0).sort((a, b) => a - b);
    const weeklyUnit = caps.length ? (caps.length % 2 ? caps[(caps.length - 1) / 2]
        : (caps[caps.length / 2 - 1] + caps[caps.length / 2]) / 2) : null;
    let pct = null;
    if (rows.length && weeklyUnit == null) pct = rows.reduce((s, r) => s + r.leftPct, 0) / rows.length;
    else if (rows.length) {
        const numSum = rows.reduce((s, r) => s + r.leftPct / 100 * weeklyUnit + r.extraLeft, 0);
        const denSum = rows.reduce((s, r) => s + weeklyUnit + r.extraCap, 0);
        pct = denSum > 0 ? 100 * numSum / denSum : null;
    }
    return { pct: pct == null ? null : Math.round(pct * 10) / 10,
        muses: muses.length, counted: rows.length, missing: muses.length - rows.length, extraMissing };
}

// ---- 總電量歷史序列（看板 #229，#224 後續）-------------------------------------------------------
// #224 的明細趨勢圖因快照沒有歷史序列、誠實標資料不足未做；這裡補齊。後端每 15 分鐘記一筆總電量 pct
// （只記 batteryOf 的彙總 %，不記個別 muse 用量、不記 token 總量），保留 7 天；公開頁與中樞共用同一份
// 序列畫 24 小時／7 天趨勢圖（共用渲染器的 batteryTrendHtml），圖與序列數字一致。
//   記一筆的時間點是快照的 asOf（資料本身的時間，不是寫入時間）：同一份快照重讀不會多記一筆
//   （at 是主鍵，INSERT ... ON CONFLICT DO NOTHING）；快照沒變時序列就是平的，那是真實資料，不是補零。
//   序列開始前、表還沒建立、讀不到：一律 history null，畫面誠實標資料不足，不編造、不回填。
//   點數上限：24 小時最多 48 點、7 天最多 96 點（等距抽樣，首尾一定保留），公開答案的位元組上限
//   不含歷史（跟任務流一樣走自己的上限），一整份答案最多約 16KB（地圖）＋3.5KB（歷史）。
const BATTERY_HISTORY_TABLE = 'aihankapps_hub_battery_history';
const HISTORY_RETENTION_MS = 7 * 24 * 3600000;
const HISTORY_INTERVAL_MS = 15 * 60 * 1000;
const HISTORY_POINTS = Object.freeze({ day: 48, week: 96 });

async function prepareBatteryHistory(pool) {
    if (!pool || typeof pool.query !== 'function') throw new Error('POOL_UNAVAILABLE');
    await pool.query(`CREATE TABLE IF NOT EXISTS ${BATTERY_HISTORY_TABLE} (at TIMESTAMPTZ PRIMARY KEY, pct NUMERIC(4,1) NOT NULL CHECK (pct >= 0 AND pct <= 100))`);
}

// Rows the history SELECT returns, in any shape the driver gives them (pg returns NUMERIC as a string
// and TIMESTAMPTZ as a Date): keep only finite [at, pct] pairs, sorted, de-duplicated, never from the future.
function parseHistoryPoint(row) {
    if (!isObj(row)) return null;
    const at = row.at instanceof Date ? row.at.getTime()
        : typeof row.at === 'number' ? row.at
        : typeof row.at === 'string' ? Date.parse(row.at) : NaN;
    const raw = row.pct;
    const pct = typeof raw === 'string' ? Number(raw) : finNum(raw);
    if (!Number.isFinite(at) || !Number.isFinite(pct) || pct < 0 || pct > 100) return null;
    return { at, pct: Math.round(pct * 10) / 10 };
}
// Even stride over the sorted points, first and last always kept (so the chart's ends are the real ends).
function downsampleHistory(points, max) {
    const list = (Array.isArray(points) ? points : []).map(p => [p.at, p.pct]);
    if (list.length <= max) return list;
    const out = [list[0]], step = (list.length - 1) / (max - 1);
    for (let i = 1; i < max - 1; i++) out.push(list[Math.round(i * step)]);
    out.push(list[list.length - 1]);
    return out;
}
// Rows (oldest first) → the served shape, or null when there is nothing recorded yet.
// nowMs is the reader's clock: points after it are dropped, never shown as if they already happened.
function buildBatteryHistory(rows, nowMs) {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const seen = new Set(), points = [];
    for (const row of Array.isArray(rows) ? rows : []) {
        const p = parseHistoryPoint(row);
        if (!p || p.at > now || p.at < now - HISTORY_RETENTION_MS || seen.has(p.at)) continue;
        seen.add(p.at);
        points.push(p);
    }
    points.sort((a, b) => a.at - b.at);
    if (!points.length) return null;
    const inRange = ms => points.filter(p => p.at >= now - ms);
    return { firstAt: points[0].at,
        points24h: downsampleHistory(inRange(24 * 3600000), HISTORY_POINTS.day),
        points7d: downsampleHistory(inRange(HISTORY_RETENTION_MS), HISTORY_POINTS.week) };
}
// The history SELECT on an already-open client (readStored's transaction, or any caller that owns one).
async function readBatteryHistoryRows(client, now = Date.now) {
    const result = await client.query(`SELECT at, pct FROM ${BATTERY_HISTORY_TABLE} WHERE at >= to_timestamp($1 / 1000.0) ORDER BY at ASC`,
        [now() - HISTORY_RETENTION_MS]);
    return buildBatteryHistory(result.rows, now());
}
// Pool-level read for callers without a transaction (the hub's /data attaches the same series):
// a missing table or any failure is null, never a throw — the page then says 資料不足.
async function readBatteryHistory(pool, now = Date.now) {
    if (!pool || typeof pool.connect !== 'function') return null;
    let client;
    try { client = await pool.connect(); }
    catch { return null; }
    try { return await readBatteryHistoryRows(client, now); }
    catch { return null; }
    finally { client.release(); }
}
// One recording tick: read the stored snapshot, compute the same aggregate %, store one point at the
// snapshot's asOf (deduped by the primary key), prune points older than 7 days. Nothing readable
// (no snapshot, no battery, no asOf) records nothing and is not an error — the series just stays empty.
async function recordBatteryPoint(pool, now = Date.now) {
    if (!pool || typeof pool.connect !== 'function') throw new Error('POOL_UNAVAILABLE');
    await prepareBatteryHistory(pool);
    const client = await pool.connect();
    try {
        const result = await client.query("SELECT detail->'agents' AS agents FROM aihankapps_hub_sources WHERE id = 'agents'");
        const row = result.rows && result.rows[0];
        const snap = row ? row.agents : null;
        const asOf = isObj(snap) && Number.isFinite(snap.asOf) ? snap.asOf : null;
        const { pct } = batteryOf(Array.isArray(snap && snap.nodes) ? snap.nodes : []);
        if (pct == null || asOf == null) return { recorded: false, reason: pct == null ? 'no-battery' : 'no-asof' };
        await client.query(`INSERT INTO ${BATTERY_HISTORY_TABLE} (at, pct) VALUES (to_timestamp($1 / 1000.0), $2) ON CONFLICT (at) DO NOTHING`,
            [asOf, pct]);
        await client.query(`DELETE FROM ${BATTERY_HISTORY_TABLE} WHERE at < to_timestamp($1 / 1000.0)`, [now() - HISTORY_RETENTION_MS]);
        return { recorded: true, at: asOf, pct };
    } finally { client.release(); }
}
// The 15-minute recorder (started once from backend/index.js, next to the ops collector). One tick right
// away so the first point lands within seconds of a deploy, then every interval. A failed tick only logs;
// the next tick retries. Returns a stop function. The timer is unref'd so it never holds the process open.
function startBatteryHistoryRecorder(getPool, { now = Date.now, intervalMs = HISTORY_INTERVAL_MS,
    setIntervalImpl = setInterval, clearIntervalImpl = clearInterval, log = console } = {}) {
    if (typeof getPool !== 'function') throw new Error('Battery history recorder needs getPool');
    let stopped = false, running = null;
    const tick = () => {
        if (stopped || running) return;
        running = (async () => {
            try { await recordBatteryPoint(getPool(), now); }
            catch (error) { log.error('[AiHankAppsBatteryHistory] record failed:', error && error.code ? error.code : 'error'); }
        })().finally(() => { running = null; });
    };
    tick();
    const timer = setIntervalImpl(tick, intervalMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return () => { stopped = true; if (timer != null) clearIntervalImpl(timer); };
}

// The public id and name of a stored node, or null when it is not shown.
function identify(n, seq, taken) {
    let id, name;
    if (n.kind === 'commander') { id = 'commander'; name = GENERIC.commander; }
    else if (n.kind === 'agent') {
        const m = /^muse-(\d{1,4})$/.exec(n.id);
        if (n.id === 'dot') { id = 'dot'; name = 'Dot'; }
        else if (m && Number(m[1]) > 0) { id = 'muse-' + Number(m[1]); name = 'Muse ' + Number(m[1]); }
        else { id = 'agent-' + (++seq.agent); name = GENERIC.agent; }
    } else if (n.kind === 'platform') {
        if (Object.hasOwn(PLATFORMS, n.id)) { id = n.id; name = PLATFORMS[n.id]; }
        else { id = 'platform-' + (++seq.platform); name = GENERIC.platform; }
    } else if (n.kind === 'tool') {
        if (Object.hasOwn(TOOLS, n.id)) ({ id, name } = TOOLS[n.id]);
        else { id = 'tool-' + (++seq.tool); name = GENERIC.tool; }
    } else return null;
    return taken.has(id) || seq.agent > 99 || seq.platform > 99 || seq.tool > 99 ? null : { id, name };
}

// One stored event → its public line, or null. `node` is the public node the event is about.
function eventOf(e, node, ownerOf, hasCommander) {
    const text = e.text;
    if (e.kind === 'listed' && node.kind === 'platform') {
        const [n] = numberIn(text, /上架\s*(\d{1,6})\s*件/) || [];
        if (!n) return null;
        const who = ownerOf(node.id);
        return who ? { kind: 'listed', who, to: node.id, n, say: 'listed' } : { kind: 'listed', to: node.id, n, say: 'listed_plain' };
    }
    if (e.kind === 'skipped' && node.kind === 'platform') return { kind: 'skipped', to: node.id, say: 'skipped' };
    if (e.kind === 'verified' && node.kind === 'tool') {
        const [n] = numberIn(text, /新檢查\s*(\d{1,6})\s*件/) || [];
        return n ? { kind: 'verified', who: node.id, n, say: 'verified' } : null;
    }
    if (e.kind === 'failed' && node.kind === 'tool') {
        const [n, m] = numberIn(text, /新檢查\s*(\d{1,6})\s*件[，,]\s*(\d{1,6})\s*件沒通過/) || [];
        return n && m ? { kind: 'failed', who: node.id, n, m, say: 'failed' } : null;
    }
    if (e.kind === 'merged' && node.kind === 'agent') return { kind: 'merged', who: node.id, n: 1, say: 'merged' };
    // Only 「總指揮派工 #N 給 muse-N」: a release (放行) or a note (補充) is not a new piece of work.
    if (e.kind === 'dispatch' && node.kind === 'agent' && hasCommander && /派工\s*#\d{1,4}\s*給/.test(String(text))) return { kind: 'dispatch', who: 'commander', to: node.id, say: 'dispatch' };
    if (e.kind === 'report' && node.kind === 'agent') {
        const kind = /卡住/.test(String(text)) ? 'stuck' : /完成/.test(String(text)) ? 'done' : /收到/.test(String(text)) ? 'ack' : null;
        return kind ? { kind, who: node.id, say: kind } : null;
    }
    if (e.kind === 'status' && node.kind === 'agent' && /開始入職/.test(String(text))) return { kind: 'joined', who: node.id, say: 'joined' };
    if (e.kind === 'reconnect' && node.kind === 'agent') return { kind: 'repaired', who: node.id, say: 'repaired' };
    return null;
}

const size = value => Buffer.byteLength(JSON.stringify(value));
// Over the byte limit: the oldest events go first, then links (代按 lines, then 核對 lines, then any from the end), then
// nodes from the end (the commander, first, stays), with their links and events.
function fit(out, limits) {
    const drop = node => {
        out.nodes = out.nodes.filter(n => n.id !== node);
        out.links = out.links.filter(l => l.from !== node && l.to !== node);
        out.events = out.events.filter(e => e.who !== node && e.to !== node);
    };
    while (size(out) > limits.bytes) {
        if (out.events.length) { out.events.pop(); continue; }
        const at = ['approve', 'verify'].map(kind => out.links.map(l => l.kind).lastIndexOf(kind)).find(i => i >= 0);
        if (at !== undefined) { out.links.splice(at, 1); continue; }
        if (out.links.length) { out.links.pop(); continue; }
        if (out.nodes.length > 1) { drop(out.nodes[out.nodes.length - 1].id); continue; }
        break;
    }
    return out;
}

// The shared overview counts, from public nodes only. The hub page counts its raw snapshot with the same
// rule (counts() in agents-constellation.js); a sync test holds the two to the same numbers on the same snapshot.
function overviewOf(nodes, lastRead) {
    const c = HUB.agentCounts(nodes), { unknown, ...o } = c;
    if (!unknown) return o;
    if (!HUB.mostlyUnread(c)) return { ...o, unknown };
    const last = isObj(lastRead) ? { asOf: toMinute(lastRead.asOf), working: count(lastRead.working), waiting: count(lastRead.waiting), stuck: count(lastRead.stuck) } : null;
    const usable = last && last.asOf && [last.working, last.waiting, last.stuck].every(v => v !== undefined);
    return { agents: o.agents, unknown, ...(usable ? last : { working: null, waiting: null, stuck: null }) };
}

// The holder as the public page may show it: its public id, only when that agent and the commander are both
// on the map (the merged centre circle needs both, as on the hub). Anything else — empty seat, a holder
// that is not a shown muse/dot, free text — is null, never copied through.
function holderOf(holder, nodes) {
    if (typeof holder !== 'string' || !/^(?:dot|muse-[1-9]\d?)$/.test(holder)) return null;
    const shown = new Set((nodes || []).map(n => n && n.id));
    return shown.has(holder) && shown.has('commander') ? holder : null;
}

// The public answer for a stored snapshot (anything else: the empty answer). `holder` is the seat holder's
// raw id as stored (or null); only holderOf() of it ever leaves. `tasks` is the compact task list as
// loadCompact returns it (or { error: true } when that read failed); only publicTasks() of it ever leaves.
// `history` is the battery series as readBatteryHistory returns it (or null); it rides outside the map's
// byte budget like the tasks (its own point caps keep it small), so a long series never trims the map.
function publicAgents(snapshot, limits = LIMITS, holder = null, tasks = null, history = null) {
    const empty = { v: 1, asOf: null, holder: null, overview: overviewOf([]), battery: { ...batteryOf([]), history: null }, nodes: [], links: [], events: [], tasks: { visible: true, items: [] } };
    if (!isObj(snapshot) || !Array.isArray(snapshot.nodes)) return empty;
    const asOf = toMinute(snapshot.asOf);
    const pubOf = new Map(), taken = new Set(), seq = { agent: 0, platform: 0, tool: 0 };
    let nodes = [];
    for (const n of list(snapshot.nodes, READ.nodes)) {
        if (!isObj(n) || typeof n.id !== 'string' || pubOf.has(n.id) || !KINDS.includes(n.kind)) continue;
        const who = identify(n, seq, taken);
        if (!who) continue;
        taken.add(who.id);
        const node = { id: who.id, kind: n.kind, name: who.name, status: STATUSES.includes(n.status) ? n.status : 'unknown' };
        const perHour = isObj(n.comm) ? count(n.comm.perHour) : undefined;
        if (perHour !== undefined) node.perHour = perHour;
        // 看板 #289: the hourly average as a whole number (count() rounds, like the link perHour above:
        // 2.6 → 3, 0.4 → 0; null or unread → no field) and the size bucket from done24h.
        // tier 只給 Agent 節點（球體大小是 Agent 的概念）；平台／工具沒有球體，不帶 tier。
        const donePerHour = isObj(n.work) ? count(n.work.donePerHour) : undefined;
        if (donePerHour !== undefined) node.donePerHour = donePerHour;
        const tier = n.kind === 'agent' ? tierOf(isObj(n.work) ? n.work.done24h : undefined) : undefined;
        if (tier !== undefined) node.tier = tier;
        pubOf.set(n.id, node);
        nodes.push(node);
    }
    // This answer's limits for the agents read: they grow with them, like the hub's.
    const lim = limitsAt(limits, nodes.filter(n => n.kind === 'agent').length);
    nodes = nodes.slice(0, lim.nodes);
    const shown = new Set(nodes.map(n => n.id));
    const pub = id => { const node = typeof id === 'string' ? pubOf.get(id) : null; return node && shown.has(node.id) ? node : null; };

    const links = [], pairs = new Set();
    for (const l of list(snapshot.links, READ.links)) {
        if (!isObj(l) || !LINK_KINDS.includes(l.kind)) continue;
        const a = pub(l.from), b = pub(l.to), key = a && b && a.id + '\n' + b.id + '\n' + l.kind;
        if (!key || a.id === b.id || pairs.has(key)) continue;
        pairs.add(key);
        const link = { from: a.id, to: b.id, kind: l.kind }, perHour = count(l.perHour);
        if (perHour !== undefined) link.perHour = perHour;
        links.push(link);
    }
    const kept = links.slice(0, lim.links);
    // Who does a platform's rounds: the agent on its 主力 line.
    const ownerOf = platform => { const l = kept.find(x => x.kind === 'assign' && x.to === platform); return l && /^(?:dot|muse-\d+|agent-\d+)$/.test(l.from) ? l.from : null; };
    const names = Object.fromEntries(nodes.map(n => [n.id, n.name]));

    const events = [];
    for (const e of list(snapshot.events, READ.events)) {
        if (!isObj(e)) continue;
        const node = pub(e.node), at = toMinute(e.at);
        if (!node || !at || (asOf && at > asOf + HOUR)) continue;
        const ev = eventOf(e, node, ownerOf, shown.has('commander'));
        if (!ev) continue;
        const { say, ...fields } = ev;
        events.push({ at, ...fields, text: sentence(say, { who: names[ev.who], to: names[ev.to], n: ev.n, m: ev.m }) });
    }
    events.sort((a, b) => b.at - a.at);

    // Overview and holder are settled after fit(): if the byte limit dropped a node, the counts and the
    // merged circle must describe the map that is actually shown, not the one before trimming.
    // Tasks ride their own byte budget (publicTasks), outside the map's: a long task list must never
    // trim nodes, links or events off the map.
    // 總電量算全體 muse（跟中樞同一份快照、同一公式），不因位元組上限裁掉節點而變：
    // 它是艦隊總量，不是畫面上剩下節點的總量。只帶彙總，個別用量不出後端（見 batteryOf）。
    // 放在 fit 之前算，位元組上限把電量欄位一起算進去。
    const out = fit({ v: 1, asOf, holder: holderOf(holder, nodes), overview: overviewOf(nodes, snapshot.lastRead),
        battery: batteryOf(snapshot.nodes), nodes, links: kept, events: events.slice(0, lim.events) }, lim);
    out.overview = overviewOf(out.nodes, snapshot.lastRead);
    out.holder = holderOf(holder, out.nodes);
    out.tasks = publicTasks(tasks, limits);
    out.battery.history = history || null;
    return out;
}

// One SELECT in a read-only transaction with a time limit (the hub reads the same way): the agents row and,
// in the same statement, the seat holder (the hub's /data attaches the same holder to its agents answer, so
// both places merge the same centre circle). Only the holder id is read of the seat row. A database where
// the seat table does not exist yet falls back to the agents row alone (holder null), never to no answer.
// The compact task list is read alongside (same one-minute cache): the hub's /data attaches the same list
// to its agents share, so both places read one source. A failed task read is reported as { error: true }
// and only breaks the task-flow block, never the map. The battery history (看板 #229) is read in the same
// transaction, behind its own savepoint (see readStored): a missing table or a failed read only means
// history null, never a broken map.
async function readStored(pool, now, loadTasks) {
    if (!pool || typeof pool.connect !== 'function') throw new Error('POOL_UNAVAILABLE');
    const client = await pool.connect();
    try {
        await client.query('BEGIN READ ONLY');
        await client.query('SET LOCAL statement_timeout = ' + QUERY_TIMEOUT_MS);
        await client.query('SAVEPOINT agents_read');
        let result;
        try {
            result = await client.query("SELECT detail->'agents' AS agents, (SELECT holder FROM aihankapps_hub_commander_seat WHERE id = 1) AS holder FROM aihankapps_hub_sources WHERE id = 'agents'");
        } catch (error) {
            if (!error || error.code !== '42P01') throw error;
            await client.query('ROLLBACK TO SAVEPOINT agents_read');
            result = await client.query("SELECT detail->'agents' AS agents FROM aihankapps_hub_sources WHERE id = 'agents'");
        }
        // The battery history rides the same read (看板 #229): one more SELECT in this transaction, behind
        // its own savepoint — a table that does not exist yet (or any failure) only means history null,
        // never a broken map. It is read even when there is no snapshot: the series is historical.
        let history = null;
        try {
            await client.query('SAVEPOINT battery_history_read');
            history = await readBatteryHistoryRows(client, now);
            await client.query('RELEASE SAVEPOINT battery_history_read');
        } catch (error) {
            await client.query('ROLLBACK TO SAVEPOINT battery_history_read').catch(() => {});
            history = null;
        }
        await client.query('COMMIT');
        const row = result.rows && result.rows[0];
        const stored = row ? { snapshot: row.agents, holder: row.holder || null } : { snapshot: null, holder: null };
        let tasks = null;
        try { tasks = await loadTasks(pool, now); } catch (error) { tasks = { error: true }; }
        return { ...stored, tasks, history };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

function createRouter({ getPool, now = Date.now, ttlMs = TTL_MS, limits = LIMITS, log = console,
    loadTasks = (pool, at) => require('./aihankapps-hub-tasks').loadCompact(pool, at) } = {}) {
    if (typeof getPool !== 'function') throw new Error('Public agents need getPool');
    let kept = null, keptAt = 0, reading = null;
    // The answer of the last minute; a failed read keeps the last good answer, or says unavailable (no detail).
    function answer() {
        if (kept && now() - keptAt < ttlMs) return Promise.resolve(kept);
        if (reading) return reading;
        reading = (async () => {
            try {
                let stored = { snapshot: null, holder: null, tasks: null, history: null };
                try { stored = await readStored(getPool(), now, loadTasks); } catch (error) { if (!error || error.code !== '42P01') throw error; }
                kept = { status: 200, body: { success: true, ...publicAgents(stored.snapshot, limits, stored.holder, stored.tasks, stored.history) } };
            } catch (error) {
                log.error('[AiHankAppsPublicAgents] read failed:', error && error.code ? error.code : 'error');
                if (!kept || kept.status !== 200) kept = { status: 503, body: { success: false, errorCode: 'AGENTS_UNAVAILABLE' } };
            }
            keptAt = now();
            return kept;
        })().finally(() => { reading = null; });
        return reading;
    }
    const router = express.Router();
    router.get('/public', async (_req, res) => {
        const a = await answer();
        res.status(a.status).set('Cache-Control', a.status === 200 ? 'public, max-age=60' : 'no-store').json(a.body);
    });
    return router;
}

// The old page (any spelling of it) goes back to the portfolio home; its API and assets are left alone.
const DOT_PROGRESS_PAGE = /^\/aihankapps\/dot-progress(?:\/(?:index\.html)?)?$/;
function redirectDotProgress(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let at;
    try { at = path.posix.normalize(decodeURIComponent(req.path)); } catch (_error) { return next(); }
    if (!DOT_PROGRESS_PAGE.test(at.toLowerCase())) return next();
    res.set('Cache-Control', 'no-store');
    return res.redirect(302, '/AiHankApps/');
}

module.exports = { TTL_MS, LIMITS, READ, limitsAt, KINDS, STATUSES, LINK_KINDS, EVENT_KINDS, PLATFORMS, TOOLS, SAY, TASK_STATUSES, MASKED_RE, overviewOf, holderOf, batteryOf, maskText, maskTask, publicTasks, publicAgents, createRouter, redirectDotProgress,
    BATTERY_HISTORY_TABLE, HISTORY_RETENTION_MS, HISTORY_INTERVAL_MS, HISTORY_POINTS, prepareBatteryHistory, recordBatteryPoint, readBatteryHistory, buildBatteryHistory, downsampleHistory, startBatteryHistoryRecorder };
