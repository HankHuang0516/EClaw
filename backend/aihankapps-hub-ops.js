'use strict';

// 營運摘要 (看板 #50, G2): what the duty muse can see without asking the Mac — every muse's usage from
// the snapshot the hub already keeps, plus listing pace / verifier / Dot / schedules pushed in by the
// Mac work console (console passcode only). Readers: administrator session, commander, console and the
// current seat holder; other muse, a former holder and dot get 403. No new keys: passcodes and the
// administrator session as elsewhere, holder from the commander seat.
//
// Ingest bodies (Mac console, POST /ops/ingest/<kind>, console passcode only, ≤64KB):
//   listing-pace { platforms: [{ platform, last1h, last6h, last24h, lastRunAt }] }
//   verifier     { at, passed, failed, reasons: [string] }
//   dot          { jobs: [{ title, status, at, reply }] }        (latest 3 kept, reply clipped 300)
//   schedules    { schedules: [{ muse, name, enabled, lastRunAt }] }
//   muse-schedules (#1151) { at, muses: { 'muse-N': { readAt, why, items: [{ name, what, platforms, social, kind,
//                  card, rule, once, on, nextAt, lastAt, last }] } } }   (≤128KB; only the latest row is kept)
//                  macWakes (看板卡 1628, optional, beside muses): [{ muse, name, platforms, card, rule,
//                  once, on, nextAt, lastAt, last }] — Mac wake-ups, at most 60 kept; a missing/non-array
//                  group or a bad row never rejects muses (the bad row is dropped, the group omitted).
//                  items may carry fail: { id, at, why, doneAt, doneBy: 'card'|'next'|null, result, closed } (#1205),
//                  plus { alert, closedAt, waitAt, prevClosedAt } (#1322):
//                  why that last run failed and whether it was made up for.
//                  What the work console read from each muse's own "排定任務" list. Shown in the signed-in hub only:
//                  GET /ops/muse-schedules (any hub identity), never part of /ops/summary or a public endpoint.
//   gap-scan (#1338) daily regression snapshot from the work console (gaps.json shape), see cleanGapScan below
//   mac-queue (看板卡 1344) Mac work queue snapshot from the work console, see cleanMacQueue below
//   video-line (#1284) the daily video line snapshot, see aihankapps-hub-video-line.js (only the latest row is kept)
// Times are epoch milliseconds. Only the latest payload per kind is shown; rows older than 24h are
// deleted on write. Every string is control-stripped and secret-masked before it is stored.

const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const commander = require('./aihankapps-hub-commander');
const social = require('./aihankapps-hub-social');
const videoLine = require('./aihankapps-hub-video-line');
const hubVideoViews = require('./aihankapps-hub-video-views');
const invariantWiring = require('./aihankapps-invariant-wiring'); // 看板卡 1347：收資料時跑數字不變量檢查，結果寫進同一份報告

const OPS_TABLE = 'aihankapps_hub_ops_ingest';
const KINDS = ['listing-pace', 'verifier', 'dot', 'schedules'];
const BODY_MAX = '64kb';
const MUSE_SCHEDULES = 'muse-schedules', MUSE_SCHEDULES_MAX = '128kb';
const KEEP_MS = 24 * 3600000;
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${OPS_TABLE} (
        id BIGSERIAL PRIMARY KEY, kind TEXT NOT NULL, payload JSONB NOT NULL,
        at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_ops_ingest_kind ON ${OPS_TABLE} (kind, id DESC)`,
];

const errors = new Map(Object.entries({
    OPS_UNAUTHORIZED: 401, OPS_FORBIDDEN: 403, OPS_NOT_FOUND: 404, OPS_SHAPE: 400,
}));
function fail(code) { throw Object.assign(new Error(code), { code, status: errors.get(code) }); }

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
function cleanString(value, max) {
    if (typeof value !== 'string') fail('OPS_SHAPE');
    return commander.maskSecrets(value.replace(CONTROL, ' ')).trim().slice(0, max);
}
function cleanCount(value) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 1000000) fail('OPS_SHAPE');
    return value;
}
function cleanTime(value) {
    if (value === null || value === undefined) return null;
    if (!Number.isSafeInteger(value) || value < 0) fail('OPS_SHAPE');
    return value;
}
function shape(body, names) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !names.includes(k))) fail('OPS_SHAPE');
}
function cleanList(value, max, clean) {
    if (!Array.isArray(value) || value.length > max) fail('OPS_SHAPE');
    return value.map(clean);
}

const CLEANERS = Object.assign(Object.create(null), {
    'listing-pace': body => {
        shape(body, ['platforms']);
        return { platforms: cleanList(body.platforms, 20, row => {
            shape(row, ['platform', 'last1h', 'last6h', 'last24h', 'lastRunAt']);
            return { platform: cleanString(row.platform, 40), last1h: cleanCount(row.last1h),
                last6h: cleanCount(row.last6h), last24h: cleanCount(row.last24h), lastRunAt: cleanTime(row.lastRunAt) };
        }) };
    },
    verifier: body => {
        shape(body, ['at', 'passed', 'failed', 'reasons']);
        return { at: cleanTime(body.at), passed: cleanCount(body.passed), failed: cleanCount(body.failed),
            reasons: cleanList(body.reasons ?? [], 20, reason => cleanString(reason, 200)) };
    },
    dot: body => {
        shape(body, ['jobs']);
        return { jobs: cleanList(body.jobs, 3, row => {
            shape(row, ['title', 'status', 'at', 'reply']);
            return { title: cleanString(row.title, 200), status: cleanString(row.status, 40),
                at: cleanTime(row.at), reply: cleanString(row.reply ?? '', 300) };
        }) };
    },
    schedules: body => {
        shape(body, ['schedules']);
        return { schedules: cleanList(body.schedules, 100, row => {
            shape(row, ['muse', 'name', 'enabled', 'lastRunAt']);
            if (!mailbox.MUSE_IDS.includes(row.muse) || typeof row.enabled !== 'boolean') fail('OPS_SHAPE');
            return { muse: row.muse, name: cleanString(row.name, 120), enabled: row.enabled,
                lastRunAt: cleanTime(row.lastRunAt) };
        }) };
    },
});

// #1151: a wrong type or an oversize list rejects the whole body (the stored row stays); unknown fields are dropped.
const bool = value => { if (typeof value !== 'boolean') fail('OPS_SHAPE'); return value; };
const plainObject = value => { if (!value || typeof value !== 'object' || Array.isArray(value)) fail('OPS_SHAPE'); return value; };
const optional = (value, max) => (value === null || value === undefined ? null : cleanString(value, max));
function cleanRunFail(value) {
    plainObject(value);
    return { id: optional(value.id, 20), at: cleanTime(value.at), why: optional(value.why, 200), doneAt: cleanTime(value.doneAt),
        doneBy: ['card', 'next'].includes(value.doneBy) ? value.doneBy : null, result: optional(value.result, 160), closed: value.closed === undefined ? false : bool(value.closed),
        // #1322: the alert this failure belongs to: has one, when it was closed, which run it is waiting for, and an earlier close it came back after
        alert: value.alert === undefined ? null : bool(value.alert), closedAt: cleanTime(value.closedAt), waitAt: cleanTime(value.waitAt), prevClosedAt: cleanTime(value.prevClosedAt) };
}
// #1323: what each card that has not moved for 6 hours is waiting for, sorted out by the work console:
//   sched (next run), mac (which request), date (who / until when), carrier (not work), none (nobody is on it)
const IDLE_CARDS = 'idle-cards', IDLE_CATS = ['none', 'mac', 'sched', 'date', 'carrier'];
const cardId = value => { if (!Number.isSafeInteger(value) || value < 1) fail('OPS_SHAPE'); return value; };
function cleanIdleCards(body) {
    plainObject(body);
    const at = cleanTime(body.at);
    if (at === null) fail('OPS_SHAPE');
    return { at,
        rows: cleanList(body.rows, 200, row => {
            plainObject(row);
            if (!IDLE_CATS.includes(row.cat)) fail('OPS_SHAPE');
            return { id: cardId(row.id), cat: row.cat, why: optional(row.why, 120), todo: optional(row.todo, 120), next: cleanTime(row.next), until: cleanTime(row.until),
                every: optional(row.every, 40), who: optional(row.who, 20), person: optional(row.person, 40), ref: optional(row.ref, 40), loud: row.loud === true };
        }),
        beats: cleanList(body.beats ?? [], 200, row => { plainObject(row); return { id: cardId(row.id), every: optional(row.every, 40), next: cleanTime(row.next), runner: optional(row.runner, 20) }; }) };
}

// #1338: daily regression report. The work console pushes its gap-scan snapshot (gaps.json shape):
//   { v, 時間, 類別: [{ 類別, 查了, 缺, 已補, 已派工, 在等, 讀不到 }], rows: [{ id, 名稱, 類別, 應該是, 實際是, 差,
//     狀態: 過|沒過|沒跑|讀不到|正在做, 負責人, 卡號, 證據, 時間 }] }
// 沒跑 / 讀不到 / 已派工還沒成品都不算過。rows 裡「過」的只列平台×動作，總數與過幾項一律看「類別」數字，
// 不拿 rows 筆數當總數。副手 id 是 deputy-muse-N，照樣收。
const GAP_SCAN = 'gap-scan', GAP_SCAN_MAX = '256kb', GAP_STATES = ['過', '沒過', '沒跑', '讀不到', '正在做'];
const gapText = (value, max) => (value === null || value === undefined ? '' : cleanString(String(value), max));
function cleanGapScan(body) {
    plainObject(body);
    const cats = cleanList(body['類別'], 20, row => {
        plainObject(row);
        const out = { '類別': cleanString(row['類別'], 40) };
        for (const k of ['查了', '缺', '已補', '已派工', '在等', '讀不到']) out[k] = row[k] === undefined ? 0 : cleanCount(row[k]);
        return out;
    });
    const rows = cleanList(body.rows, 500, row => {
        plainObject(row);
        if (!GAP_STATES.includes(row['狀態'])) fail('OPS_SHAPE');
        return { id: cleanString(String(row.id ?? ''), 60), '名稱': gapText(row['名稱'], 160), '類別': gapText(row['類別'], 40),
            '應該是': gapText(row['應該是'], 200), '實際是': gapText(row['實際是'], 200), '差': gapText(row['差'], 200),
            '狀態': row['狀態'], '負責人': gapText(row['負責人'], 40),
            '卡號': row['卡號'] === null || row['卡號'] === undefined || row['卡號'] === '' ? null : cardId(Number(row['卡號'])),
            '證據': gapText(row['證據'], 300), '時間': gapText(row['時間'], 40) };
    });
    if (!cats.length) fail('OPS_SHAPE');
    // 同 ID 重複列去重（留第一列），總數不因重複列誤增
    const seen = new Set(), unique = rows.filter(r => !r.id || (seen.has(r.id) ? false : seen.add(r.id)));
    return { v: cleanCount(body.v ?? 1), '時間': gapText(body['時間'], 40), '類別': cats, rows: unique };
}
// Headline numbers: totals and passes come from the category counts, never from how many rows were listed.
function gapSummary(scan, nowMs = Date.now()) {
    if (!scan) return null;
    const sum = k => scan['類別'].reduce((n, c) => n + (c[k] || 0), 0);
    const total = sum('查了'), unread = sum('讀不到'), waiting = sum('在等'), dispatched = sum('已派工'), missing = sum('缺');
    const seen = new Set(), rows = (scan.rows || []).filter(r => !r.id || (seen.has(r.id) ? false : seen.add(r.id)));
    const count = st => rows.filter(r => r['狀態'] === st).length;
    // 「缺」已經包含「在等」（#1338 Mac 16:37）：過＝查了－缺－已派工，正在做＝已派工＋在等，
    // 沒過＋沒跑＝缺－在等；五數相加＝總數。保守列紅（Dot 複核）：逐列狀態與分類「讀不到」
    // 都作下限，分類有讀不到/缺但 rows 沒列出來時不推算通過、寫原因。
    const doing = Math.max(dispatched + waiting, count('正在做'));
    const redTotal = Math.max(0, missing - waiting);
    let notRun = count('沒跑');
    const failed = Math.max(redTotal - notRun, count('沒過') + count('讀不到'), unread);
    let passed = Math.max(0, total - failed - notRun - doing);
    const warnings = [];
    if (unread > count('讀不到')) warnings.push('分類有讀不到 ' + unread + ' 項，但清單只列 ' + count('讀不到') + ' 項，差的保守列紅');
    if (redTotal > count('沒過') + count('沒跑')) warnings.push('分類有缺 ' + missing + ' 項，但清單沒列出沒過或沒跑的明細，保守列紅');
    // 資料不是今天（台北日期）：過期，昨天的通過不算今天過，改列沒跑並寫日期
    const day = String(scan['時間'] || '').slice(0, 10), today = new Date(nowMs + 8 * 3600000).toISOString().slice(0, 10);
    const stale = !/^\d{4}-\d{2}-\d{2}$/.test(day) || day !== today;
    if (stale) { warnings.push(day ? '資料是 ' + day + ' 的，不是今天的，已過期' : '資料沒有時間，保守列紅'); notRun += passed; passed = 0; }
    const totalOut = Math.max(total, passed + failed + notRun + doing);
    return { total: totalOut, passed, failed, notRun, doing, unread, waiting, dispatched, missing, red: failed + notRun, stale, day, warnings };
}
async function gapScan(pool, nowMs = Date.now()) {
    await prepare(pool);
    const row = (await pool.query(`SELECT payload, at FROM ${OPS_TABLE} WHERE kind = $1 ORDER BY id DESC LIMIT 1`, [GAP_SCAN])).rows[0];
    return row ? { ...row.payload, ingestedAt: isoMs(row.at), summary: gapSummary(row.payload, nowMs) } : null;
}

// 看板卡 1344: Mac 工作排隊。工作總站推最新一份；只留最新一份加最近 50 筆動態（每一筆推送算一筆）。
const MAC_QUEUE = 'mac-queue', MAC_QUEUE_MAX = '128kb', MAC_GROUPS = ['錄音', '模擬器', '其他程式'],
    MAC_STATES = ['正在做', '排隊中', '閒著', '停了', '讀不到'], MAC_BUSY = ['可以接工作', '很忙', '太滿先暫停', '讀不到'];
const macText = (value, max) => {
    if (value === null || value === undefined) return '';
    if (typeof value !== 'string') fail('OPS_SHAPE');
    // 不放路徑、主機名、帳號、金鑰：看起來像的直接退回，不遮罩後照收
    if (/^\/|\/Users\/|\\|[\w.-]+\.(local|lan|home)\b|@|token|secret|passcode|password|api[_-]?key/i.test(value)) fail('OPS_SHAPE');
    return cleanString(value, max);
};
const macCard = value => (value === null || value === undefined || value === '' ? null : cardId(Number(value)));
function cleanMacQueue(body) {
    plainObject(body); shape(body, ['v', '時間', '電腦', '組']);
    if (body.v !== 1) fail('OPS_SHAPE');
    const pc = plainObject(body['電腦']); shape(pc, ['忙不忙', '記憶體可用', '負載', '硬碟可用']);
    if (!MAC_BUSY.includes(pc['忙不忙'])) fail('OPS_SHAPE');
    const groups = cleanList(body['組'], 3, g => {
        plainObject(g); shape(g, ['名稱', '狀態', '正在做', '排隊', '最近']);
        if (!MAC_GROUPS.includes(g['名稱']) || !MAC_STATES.includes(g['狀態'])) fail('OPS_SHAPE');
        return { '名稱': g['名稱'], '狀態': g['狀態'],
            '正在做': cleanList(g['正在做'] ?? [], 50, r => { plainObject(r); shape(r, ['名稱', '做到', '共', '單位', '開始', '預計完成', '誰', '卡號', '說明']);
                return { '名稱': macText(r['名稱'], 120), '做到': r['做到'] == null ? null : cleanCount(r['做到']), '共': r['共'] == null ? null : cleanCount(r['共']),
                    '單位': macText(r['單位'], 20), '開始': macText(r['開始'], 40), '預計完成': macText(r['預計完成'], 40), '誰': macText(r['誰'], 40), '卡號': macCard(r['卡號']), '說明': macText(r['說明'], 120) }; }),
            '排隊': cleanList(g['排隊'] ?? [], 50, r => { plainObject(r); shape(r, ['順位', '名稱', '數量', '誰', '卡號', '為什麼在等']);
                return { '順位': cleanCount(r['順位']), '名稱': macText(r['名稱'], 120), '數量': r['數量'] == null ? '' : (typeof r['數量'] === 'number' ? cleanCount(r['數量']) : macText(r['數量'], 40)),
                    '誰': macText(r['誰'], 40), '卡號': macCard(r['卡號']), '為什麼在等': macText(r['為什麼在等'], 120) }; }),
            '最近': cleanList(g['最近'] ?? [], 10, r => { plainObject(r); shape(r, ['時間', '名稱', '結果', '誰']);
                return { '時間': macText(r['時間'], 40), '名稱': macText(r['名稱'], 120), '結果': macText(r['結果'], 120), '誰': macText(r['誰'], 40) }; }) };
    });
    if (groups.length !== 3 || new Set(groups.map(g => g['名稱'])).size !== 3) fail('OPS_SHAPE');
    return { v: 1, '時間': macText(body['時間'], 40),
        '電腦': { '忙不忙': pc['忙不忙'], '記憶體可用': macText(pc['記憶體可用'], 40), '負載': pc['負載'] == null || pc['負載'] === '' ? '' : (typeof pc['負載'] === 'number' && Number.isFinite(pc['負載']) ? pc['負載'] : macText(pc['負載'], 40)), '硬碟可用': macText(pc['硬碟可用'], 40) },
        '組': MAC_GROUPS.map(name => groups.find(g => g['名稱'] === name)) };
}
async function ingestMacQueue(pool, actor, body, { now = Date.now } = {}) {
    if (actor !== 'console') fail('OPS_FORBIDDEN');
    const payload = cleanMacQueue(body);
    await prepare(pool);
    const row = (await pool.query(`INSERT INTO ${OPS_TABLE} (kind, payload, at) VALUES ($1, $2::jsonb, $3) RETURNING *`,
        [MAC_QUEUE, JSON.stringify(payload), new Date(now())])).rows[0];
    await pool.query(`DELETE FROM ${OPS_TABLE} WHERE kind = $1 AND id NOT IN (SELECT id FROM ${OPS_TABLE} WHERE kind = $1 ORDER BY id DESC LIMIT 50)`, [MAC_QUEUE]);
    return { kind: MAC_QUEUE, at: isoMs(row.at) };
}
async function macQueue(pool) {
    await prepare(pool);
    const rows = (await pool.query(`SELECT payload, at FROM ${OPS_TABLE} WHERE kind = $1 ORDER BY id DESC LIMIT 50`, [MAC_QUEUE])).rows;
    if (!rows.length) return null;
    const seen = [];
    for (const r of rows) { const key = JSON.stringify({ ...r.payload, '時間': '' }); if (seen[seen.length - 1] !== key) seen.push(key); else r.dup = true; }
    return { ...rows[0].payload, ingestedAt: isoMs(rows[0].at),
        '動態': rows.filter(r => !r.dup).map(r => ({ '時間': r.payload['時間'], ingestedAt: isoMs(r.at),
            '組': (r.payload['組'] || []).map(g => ({ '名稱': g['名稱'], '狀態': g['狀態'], '正在做': (g['正在做'] || []).length, '排隊': (g['排隊'] || []).length })) })) };
}

// 看板卡 1479：GitHub 目前正在錄的。伺服器端用既有 GITHUB_TOKEN（有才帶）讀 GitHub Actions
// 正在跑／排隊中、名稱像錄音工作（錄音／voice／audio／tts／speech）的工作；金鑰不回前端。
// 實際錄音流程是 chinesewords-web 的 rec-trial（.github/workflows/rec-trial.yml），名稱與路徑
// 都不含上面的字，須精確認得（名稱剛好 rec-trial 或路徑結尾 /rec-trial.yml，近似名不算）。
// 要看哪幾個 repo：HUB_GITHUB_RECORDING_REPOS（逗號分隔 owner/repo）有設就照它（可覆寫／擴充）；
// 沒設預設看 GITHUB_REPO 加同 owner 的 chinesewords-web，未設該變數也不會漏列／誤寫無。
// 結果快取 60 秒（至少 1 分鐘讀一次，不每次開頁都讀 GitHub）。
// 讀不到回 status:'failed'，不假裝 0；沒有正在錄的回 status:'ok'、items:[]。
// 錄到第幾句讀不到（progress:'讀不到'）；清單共幾句讀 rec/lines.jsonl 行數，讀不到 totalLines:null。
const RECORDING_RE = /錄音|配音|voice|audio|tts|speech/i;
const isRecordingRun = (name, runPath) => name === 'rec-trial' || String(runPath || '').endsWith('/rec-trial.yml')
    || RECORDING_RE.test(name + ' ' + (runPath || ''));
let recordingCache = { at: 0, value: null };
async function githubRecording({ now = Date.now, fetchImpl = globalThis.fetch, env = process.env } = {}) {
    if (recordingCache.value && now() - recordingCache.at < 60000) return recordingCache.value;
    const parseRepos = s => String(s || '').split(',').map(r => r.trim()).filter(r => /^[\w.-]+\/[\w.-]+$/.test(r));
    let repos;
    if (env.HUB_GITHUB_RECORDING_REPOS) repos = parseRepos(env.HUB_GITHUB_RECORDING_REPOS);
    else {
        const base = parseRepos(env.GITHUB_REPO)[0];
        repos = base ? [...new Set([base, base.split('/')[0] + '/chinesewords-web'])] : [];
    }
    let value;
    if (!repos.length || typeof fetchImpl !== 'function') {
        value = { status: 'failed', checkedAt: now(), items: [] };
    } else {
        try {
            const items = [], headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
                ...(env.GITHUB_TOKEN ? { Authorization: 'Bearer ' + env.GITHUB_TOKEN } : {}) };
            for (const repo of repos) {
                for (const status of ['in_progress', 'queued']) {
                    const res = await fetchImpl('https://api.github.com/repos/' + repo + '/actions/runs?status=' + status + '&per_page=30', { headers });
                    if (!res.ok) throw new Error('github ' + res.status);
                    const body = await res.json();
                    for (const run of body.workflow_runs || []) {
                        const name = String(run.name || run.display_title || '');
                        if (!isRecordingRun(name, run.path)) continue;
                        items.push({ name: cleanString(name, 120), repo: repo.split('/')[1], repoFull: repo,
                            state: status === 'queued' ? '排隊中' : '正在做',
                            startedAt: run.run_started_at || run.created_at || '', progress: '讀不到', totalLines: null,
                            url: typeof run.html_url === 'string' && run.html_url.startsWith('https://github.com/') ? run.html_url : '' });
                    }
                }
            }
            // rec-trial 清單共幾句：只在真的有在錄時唯讀抓 rec/lines.jsonl 數行；失敗不拖垮整份清單，留 null 寫讀不到。
            for (const item of items) {
                if (item.name !== 'rec-trial' || !item.repoFull.endsWith('/chinesewords-web')) continue;
                try {
                    const res = await fetchImpl('https://api.github.com/repos/' + item.repoFull + '/contents/rec/lines.jsonl?ref=voice/rec-trial',
                        { headers: { ...headers, Accept: 'application/vnd.github.raw+json' } });
                    if (res.ok && typeof res.text === 'function') {
                        const lines = (await res.text()).split('\n').filter(l => l.trim()).length;
                        if (lines > 0) item.totalLines = lines;
                    }
                } catch (_) { /* 共幾句讀不到，totalLines 維持 null */ }
            }
            for (const item of items) delete item.repoFull;
            value = { status: 'ok', checkedAt: now(), items: items.slice(0, 50) };
        } catch (_) { value = { status: 'failed', checkedAt: now(), items: [] }; }
    }
    recordingCache = { at: now(), value };
    return value;
}

function cleanMuseSchedules(body) {
    const muses = {};
    for (const [id, entry] of Object.entries(plainObject(plainObject(body).muses))) {
        if (!mailbox.MUSE_IDS.includes(id)) fail('OPS_SHAPE');
        plainObject(entry);
        muses[id] = {
            readAt: cleanTime(entry.readAt), why: optional(entry.why, 160),
            items: cleanList(entry.items, 120, item => {
                plainObject(item);
                if (item.card !== null && item.card !== undefined && !(Number.isSafeInteger(item.card) && item.card > 0)) fail('OPS_SHAPE');
                return {
                    name: cleanString(item.name, 120), what: optional(item.what, 120),
                    platforms: cleanList(item.platforms, 8, name => cleanString(name, 20)),
                    social: bool(item.social), kind: optional(item.kind, 20), card: item.card ?? null,
                    rule: optional(item.rule, 80), once: item.once === undefined ? false : bool(item.once), on: bool(item.on),
                    nextAt: cleanTime(item.nextAt), lastAt: cleanTime(item.lastAt), last: optional(item.last, 20),
                    ...(item.fail === null || item.fail === undefined ? {} : { fail: cleanRunFail(item.fail) }),
                };
            }),
        };
    }
    const at = cleanTime(body.at);
    if (at === null || !Object.keys(muses).length) fail('OPS_SHAPE');
    // 看板卡 1628：Mac 叫醒與 muses 並排，不併進 muse 排程（排程頁／每人幾支／
    // 社群總表數字不變）。這一組還沒送、不是陣列：照舊只收 muses，不整份退掉；
    // 單筆壞掉只丟那一筆。欄位長度照 items 的規則，最多留 60 筆。
    let macWakes;
    if (Array.isArray(body.macWakes)) {
        macWakes = [];
        for (const row of body.macWakes.slice(0, 60)) {
            try {
                plainObject(row);
                if (!mailbox.MUSE_IDS.includes(row.muse)) fail('OPS_SHAPE');
                if (row.card !== null && row.card !== undefined &&
                    !(Number.isSafeInteger(row.card) && row.card > 0)) fail('OPS_SHAPE');
                if (row.last !== null && row.last !== undefined &&
                    !['做成', '做了但 0 則', '沒做成', '讀不到'].includes(row.last)) fail('OPS_SHAPE');
                macWakes.push({
                    muse: row.muse, name: cleanString(row.name, 120),
                    platforms: cleanList(row.platforms, 8, name => cleanString(name, 20)),
                    card: row.card ?? null, rule: optional(row.rule, 80),
                    once: row.once === undefined ? false : bool(row.once), on: bool(row.on),
                    nextAt: cleanTime(row.nextAt), lastAt: cleanTime(row.lastAt),
                    last: row.last ?? null,
                });
            } catch (_) { /* 壞的那筆丟掉，muses 與其他叫醒照收 */ }
        }
    }
    return { at, muses, ...(macWakes === undefined ? {} : { macWakes }) };
}

// ---- storage ----------------------------------------------------------------------------------------------------
const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
    if (!preparations.has(pool)) {
        const promise = (async () => { for (const sql of SCHEMA) await pool.query(sql); })()
            .catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}
const isoMs = date => (date == null ? null : new Date(date).getTime());

async function ingest(pool, actor, kind, body, { now = Date.now } = {}) {
    if (actor !== 'console') fail('OPS_FORBIDDEN');
    if (!Object.hasOwn(CLEANERS, kind)) fail('OPS_NOT_FOUND');
    const payload = CLEANERS[kind](body);
    await prepare(pool);
    const row = (await pool.query(`INSERT INTO ${OPS_TABLE} (kind, payload, at) VALUES ($1, $2::jsonb, $3) RETURNING *`,
        [kind, JSON.stringify(payload), new Date(now())])).rows[0];
    // Keep the latest per kind plus the last 24 hours; older rows go on every write.
    await pool.query(`DELETE FROM ${OPS_TABLE} WHERE at < $1 AND id NOT IN (SELECT MAX(id) FROM ${OPS_TABLE} GROUP BY kind)`, [new Date(now() - KEEP_MS)]);
    return { kind, at: isoMs(row.at) };
}

// Kinds of which only the newest row is ever shown.
async function ingestLatest(pool, actor, kind, clean, body, { now = Date.now } = {}, check = null) {
    if (actor !== 'console') fail('OPS_FORBIDDEN');
    const cleaned = clean(body);
    // 看板卡 1347：資料照收、不退件；檢查結果附在同一份 payload，報告那一列看得到。
    const payload = check ? { ...cleaned, invariantCheck: check(cleaned, now()) } : cleaned;
    await prepare(pool);
    const row = (await pool.query(`INSERT INTO ${OPS_TABLE} (kind, payload, at) VALUES ($1, $2::jsonb, $3) RETURNING *`,
        [kind, JSON.stringify(payload), new Date(now())])).rows[0];
    // Only the latest is ever shown, so older rows of this kind go right away.
    await pool.query(`DELETE FROM ${OPS_TABLE} WHERE kind = $1 AND id < $2`, [kind, row.id]);
    return { kind, at: isoMs(row.at), ...(payload.invariantCheck ? { invariantCheck: payload.invariantCheck } : {}) };
}
async function latestVideoLine(pool) {
    await prepare(pool);
    return videoLine.readLine((sql, args) => pool.query(sql, args));
}
// #1325: the work console reads this every 10 minutes to reconcile
// produced = uploaded + waiting + dropped against its own records, so the
// accounting here is the same one the overview shows (legacy films included).
async function latestAccounting(pool, nowMs = Date.now()) {
    if (!pool || typeof pool.connect !== 'function') return null;
    const client = await pool.connect();
    try {
        await client.query('BEGIN READ ONLY');
        const query = (sql, args) => client.query(sql, args);
        const today = new Date(nowMs + 8 * 3600000).toISOString().slice(0, 10);
        const since = new Date(Date.parse(today + 'T00:00:00Z') - 13 * 86400000).toISOString().slice(0, 10);
        const parts = await hubVideoViews.readRows(query, since);
        const accounting = hubVideoViews.buildVideoViews({ ...parts, today, generatedAt: nowMs }).accounting;
        await client.query('COMMIT');
        return accounting;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        if (typeof client.release === 'function') client.release();
    }
}
async function idleCards(pool) {
    await prepare(pool);
    const row = (await pool.query(`SELECT payload, at FROM ${OPS_TABLE} WHERE kind = $1 ORDER BY id DESC LIMIT 1`, [IDLE_CARDS])).rows[0];
    return row ? { ...row.payload, ingestedAt: isoMs(row.at) } : null;
}
async function museSchedules(pool) {
    await prepare(pool);
    const row = (await pool.query(`SELECT payload, at FROM ${OPS_TABLE} WHERE kind = $1 ORDER BY id DESC LIMIT 1`, [MUSE_SCHEDULES])).rows[0];
    return row ? { ...row.payload, ingestedAt: isoMs(row.at) } : null;
}

// Usage for every muse from the agents snapshot the hub already stores (same source as the seat
// eligibility check); reset/extra fields pass through only when the snapshot carries them.
async function usageSummary(pool) {
    try {
        const row = (await pool.query("SELECT detail, collected_at FROM aihankapps_hub_sources WHERE id = 'agents'")).rows[0];
        const nodes = row && row.detail && row.detail.agents && row.detail.agents.nodes;
        if (!Array.isArray(nodes)) return { collectedAt: null, muses: [] };
        const muses = [];
        for (const id of mailbox.MUSE_IDS) {
            const node = nodes.find(n => n && (n.label === id || n.id === id));
            if (!node || !node.usage || typeof node.usage.leftPct !== 'number') continue;
            const reset = node.usage.resetAt ?? node.usage.resetDate ?? null;
            muses.push({ id, leftPct: node.usage.leftPct,
                resetAt: typeof reset === 'number' ? reset : (reset ? isoMs(reset) : null),
                extraLeft: typeof node.usage.extraLeft === 'number' ? node.usage.extraLeft : null });
        }
        return { collectedAt: isoMs(row.collected_at), muses };
    } catch (_) { return { collectedAt: null, muses: [] }; }
}

async function summary(pool, actor, { now = Date.now } = {}) {
    const holder = await commander.currentHolder(pool);
    if (!['admin', 'commander', 'console'].includes(actor) && actor !== holder) fail('OPS_FORBIDDEN');
    await prepare(pool);
    const latest = {};
    for (const kind of KINDS) {
        const row = (await pool.query(`SELECT payload, at FROM ${OPS_TABLE} WHERE kind = $1 ORDER BY id DESC LIMIT 1`,
            [kind])).rows[0];
        latest[kind] = row ? { ...row.payload, ingestedAt: isoMs(row.at) } : null;
    }
    return {
        holder, at: now(), usage: await usageSummary(pool),
        listingPace: latest['listing-pace'], verifier: latest.verifier,
        dot: latest.dot, schedules: latest.schedules,
    };
}

// ---- routes -----------------------------------------------------------------------------------------------------
function mount(router, { getPool, secret, isAdmin, sessionIdentity, isReady = () => true, version = mailbox.versionOf(), disabled = mailbox.disabledOf(), now = Date.now, log = console, onVideoLine, fetchImpl } = {}) {
    const api = express.Router();
    const parseJson = express.json({ limit: BODY_MAX });
    const reply = (res, status, error) => res.status(status).json({ success: false, error });
    const guard = work => async (req, res, next) => {
        try { return await work(req, res, next); }
        catch (error) {
            if (errors.has(error.code) && error.status === errors.get(error.code)) {
                return res.status(error.status).json({ success: false, error: error.code });
            }
            log.error('[AiHankAppsHub] ops request failed');
            return reply(res, 503, 'OPS_UNAVAILABLE');
        }
    };
    const auth = guard(async (req, res, next) => {
        const header = req.get('authorization');
        const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
        const actor = (match && mailbox.identify(secret, match[1], { version, disabled }))
            || (typeof sessionIdentity === 'function' ? sessionIdentity(req) : null);
        if (actor) req.opsActor = actor;
        else if (await isAdmin?.(req)) req.opsActor = 'admin';
        else fail('OPS_UNAUTHORIZED');
        if (!isReady()) return reply(res, 503, 'OPS_UNAVAILABLE');
        return next();
    });
    const jsonWith = parse => (req, res, next) => parse(req, res, error => {
        if (error) return reply(res, error.type === 'entity.too.large' ? 413 : 400, 'OPS_SHAPE');
        return next();
    });
    const json = jsonWith(parseJson);
    // #1151: about 40 muses × their schedules need more than the 64KB of the other kinds; both routes sit before the shared parser.
    api.get('/ops/muse-schedules', auth, guard(async (req, res) => res.set('Cache-Control', 'no-store').json({ success: true,
        schedules: await museSchedules(getPool()) })));
    api.post('/ops/ingest/' + MUSE_SCHEDULES, auth, jsonWith(express.json({ limit: MUSE_SCHEDULES_MAX })), guard(async (req, res) =>
        res.status(201).json({ success: true, ...(await ingestLatest(getPool(), req.opsActor, MUSE_SCHEDULES, cleanMuseSchedules, req.body, { now })) })));
    api.get('/ops/video-line', auth, guard(async (req, res) => {
        const line = await latestVideoLine(getPool());
        const accounting = await latestAccounting(getPool(), now());
        return res.set('Cache-Control', 'no-store').json({ success: true,
            videoLine: line ? { ...line, accounting } : null, accounting });
    }));
    api.get('/ops/' + GAP_SCAN, auth, guard(async (req, res) => res.set('Cache-Control', 'no-store').json({ success: true, gap: await gapScan(getPool(), now()) })));
    api.post('/ops/ingest/' + GAP_SCAN, auth, jsonWith(express.json({ limit: GAP_SCAN_MAX })), guard(async (req, res) =>
        res.status(201).json({ success: true, ...(await ingestLatest(getPool(), req.opsActor, GAP_SCAN, cleanGapScan, req.body, { now }, invariantWiring.gapCheck)) })));
    api.get('/ops/' + MAC_QUEUE, auth, guard(async (req, res) => res.set('Cache-Control', 'no-store').json({ success: true, mac: await macQueue(getPool()), githubRecording: await githubRecording({ now, fetchImpl }) })));
    api.post('/ops/ingest/' + MAC_QUEUE, auth, jsonWith(express.json({ limit: MAC_QUEUE_MAX })), guard(async (req, res) =>
        res.status(201).json({ success: true, ...(await ingestMacQueue(getPool(), req.opsActor, req.body, { now })) })));
    api.get('/ops/' + IDLE_CARDS, auth, guard(async (req, res) => res.set('Cache-Control', 'no-store').json({ success: true, idle: await idleCards(getPool()) })));
    api.post('/ops/ingest/' + IDLE_CARDS, auth, json, guard(async (req, res) =>
        res.status(201).json({ success: true, ...(await ingestLatest(getPool(), req.opsActor, IDLE_CARDS, cleanIdleCards, req.body, { now })) })));
    api.post('/ops/ingest/' + videoLine.KIND, auth, jsonWith(express.json({ limit: videoLine.BODY_MAX })), guard(async (req, res) => {
        const saved = await ingestLatest(getPool(), req.opsActor, videoLine.KIND, videoLine.cleanVideoLine, req.body, { now }, invariantWiring.videoCheck);
        onVideoLine?.();
        return res.status(201).json({ success: true, ...saved });
    }));
    // 看板 #1205：社群總表。資料是看板上固定格式的留言，任何中樞身分本來就讀得到；沒變動回 304。
    api.get('/ops/social', auth, guard(async (req, res) => {
        const { body, tag } = await social.load(getPool(), now(), async () => {
            await prepare(getPool());
            const row = (await getPool().query(`SELECT payload, at FROM ${OPS_TABLE} WHERE kind = $1 ORDER BY id DESC LIMIT 1`, ['listing-pace'])).rows[0];
            return row ? { platforms: row.payload.platforms.map(({ platform, last1h, last24h, lastRunAt }) => ({ platform, last1h, last24h, lastRunAt })), ingestedAt: isoMs(row.at) } : null;
        });
        res.set({ 'Cache-Control': 'private, no-cache', ETag: tag });
        if (req.get('if-none-match') === tag) return res.status(304).end();
        return res.json({ success: true, social: body });
    }));
    api.use('/ops', auth, json);
    api.get('/ops/summary', guard(async (req, res) => res.json({ success: true,
        summary: await summary(getPool(), req.opsActor, { now }) })));
    api.post('/ops/ingest/:kind', guard(async (req, res) => res.status(201).json({ success: true,
        ...(await ingest(getPool(), req.opsActor, req.params.kind, req.body, { now })) })));
    router.use('/', api);
}

module.exports = { OPS_TABLE, SCHEMA, KINDS, BODY_MAX, prepare, ingest, summary, cleanMuseSchedules, museSchedules, cleanIdleCards, idleCards, cleanGapScan, gapScan, gapSummary, cleanMacQueue, macQueue, ingestMacQueue, githubRecording, latestAccounting, mount };
