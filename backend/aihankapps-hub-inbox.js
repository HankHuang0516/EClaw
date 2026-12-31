/**
 * AiHankApps 管理中樞 — problem reports as alerts, and what the alert schedule decided about each alert.
 *
 * Hank, 2026-11-13: "拾光相簿的APP的問題回饋以及其他APP的問題回饋都需要連結上管理中樞的警示 … 確保排程可以自主處理判斷
 * 所有的警示問題 如果需要人為介入就讓排程發一個警示把詳情打上去 讓我看到需要我怎麼幫忙 我全程只盯管理中樞".
 *
 * 1. Problem reports (read for the hub's data answer, inside its read-only transaction):
 *    - EClawbot:   feedback (the app's own /api/feedback). Its automatic "[passive-health]" reports (an entity still unhealthy
 *                  after self-repair, a dozen a day from one reporter) are folded into one alert per entity and day.
 *    - 詐騙帝國:    fraud_app_feedback_reports (/api/fraud-app-feedback)
 *    - every app:  app_portfolio_beta_feedback rows that carry a comment or a low rating (the portfolio's 內測回饋)
 *    - 拾光AI雲端相簿 (App 內回報、LINE 問題回饋): its server keeps them; the operator's collector reads them with the
 *      hub's key and imports them here (aihankapps_hub_feedback), like every other back-end number.
 *    Only reports from the last FEEDBACK_DAYS days are shown. The data answer is admin-only and private/no-store.
 *
 * 2. Alert notes (aihankapps_hub_notes): one row per notification ID, written by the alert schedule on the operator's
 *    Mac through the existing deployment channel (scripts/aihankapps-hub-note.js over `railway ssh`). No HTTP write API.
 *      auto  — the schedule is handling it, or it clears by itself; the note says how and when.
 *      human — only Hank can clear it; `ask` says exactly what he needs to do. The hub shows it as a severe alert.
 *      done  — the schedule closed it (a report that needed nothing, a duplicate, a fixed problem…).
 *    A note may also stand alone (a problem the schedule found that no rule shows): ref "human-<slug>".
 *
 * 3. Muted alert kinds (aihankapps_hub_mutes; Hank, 2026-11-13: 「新增一個以後略過類似警告 按下之後類似警告會被合併成同一件並以
 *    info方式留存在頁面上」): one row per alert type Hank chose to stop being reminded of. The page folds every alert of that type
 *    into one information item (and keeps it, with zero members, so the mute can be undone). Written by the hub page's own
 *    admin-only POST/DELETE /api/aihankapps/hub/mutes.
 * 4. Confirmations (aihankapps_hub_acks; Hank, 2026-11-13: 「"確認，我知道了" 旁邊加 對話框讓我可以輸入對策…排程可以讀取我是否
 *    按了該狀態以及讀取對策」): one row per notification ID he confirmed on the page, with the countermeasure he typed, if any.
 *    It used to live in his browser only, so no schedule could see it and the sidebar kept its dot. Written by the page's
 *    own admin-only POST/DELETE /api/aihankapps/hub/acks; read by the page (the alert stops counting as firing) and by the
 *    alert schedule (a countermeasure is an instruction to it). Mutes and confirmations are the hub's only HTTP writes.
 *
 * Everything written lives in the hub's own three tables here; no existing table is written.
 */

'use strict';
const { choiceOf, options, withOptions } = require('./aihankapps-hub-answer');

const DAY_MS = 86400000;
const FEEDBACK_DAYS = 30;
const PER_SOURCE = 60;                 // newest reports per source in the data answer
const TEXT_MAX = 1200;                 // characters of a report kept in the data answer
const NOTE_STATES = ['auto', 'human', 'done'];
const REF = /^[A-Za-z0-9._@:-]{1,200}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{1,60}$/;
const ECLAW_APP = 'eclawbot', FRAUD_APP = 'com.hankhuang.fraudempire', TIMEHUT_APP = 'timehut';
// Imported report sources and the one app each may report for.
const IMPORT_SOURCES = { 'timehut-app': TIMEHUT_APP, 'timehut-line': TIMEHUT_APP };
const MAX_IMPORT_ITEMS = 200, MAX_HISTORY = 20;
const ACK_DAYS = 60;                   // how long a confirmation is kept in the data answer
const PLAN_MAX = 1000;                 // characters of a countermeasure

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_feedback (
        source TEXT NOT NULL, ext_id TEXT NOT NULL, app_id TEXT NOT NULL, channel TEXT, category TEXT, message TEXT NOT NULL,
        version TEXT, reporter TEXT, has_image BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL,
        imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (source, ext_id))`,
    'CREATE INDEX IF NOT EXISTS idx_aihankapps_hub_feedback_created ON aihankapps_hub_feedback (created_at DESC)',
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_notes (
        ref TEXT PRIMARY KEY, app_id TEXT, state TEXT NOT NULL CHECK (state IN ('auto', 'human', 'done')), title TEXT,
        note TEXT NOT NULL, ask TEXT, standalone BOOLEAN NOT NULL DEFAULT FALSE, by_who TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), history JSONB NOT NULL DEFAULT '[]'::jsonb)`,
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_mutes (
        type TEXT PRIMARY KEY, label TEXT NOT NULL, sample_ref TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS aihankapps_hub_acks (
        ref TEXT PRIMARY KEY, title TEXT, plan TEXT, acked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), plan_at TIMESTAMPTZ)`,
    // 2026-12-29: the question as he saw it when he answered; closing the alert clears the note's own ask.
    'ALTER TABLE aihankapps_hub_acks ADD COLUMN IF NOT EXISTS ask TEXT',
];
const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
    if (!preparations.has(pool)) {
        const promise = (async () => { for (const sql of SCHEMA) await pool.query(sql); })().catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}

function fail(code) { const error = new Error(code); error.code = code; throw error; }
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const clean = (value, max) => (typeof value === 'string' ? value.replace(CONTROL, ' ').trim().slice(0, max) : '');
const ms = value => { const t = value instanceof Date ? value.getTime() : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : typeof value === 'number' ? value : Date.parse(value); return Number.isFinite(t) ? t : null; };
const safeRef = value => String(value).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);

// EClaw's passive health check files "[passive-health] Entity #18 still unhealthy after 3 self-repair attempts.
// Channel provider: custom. Failing signals: callback_unhealthy." as feedback, many times a day. One alert per entity and
// Taipei day (the newest report's day), saying how often it was reported in the last 24 hours.
const PASSIVE = 'passive-health';
function passiveHealth(rows) {
    const byEntity = new Map();
    for (const r of rows) {
        const text = String(r.message || ''), entity = (text.match(/Entity #(\d{1,6})/) || [])[1];
        if (!entity) continue;
        const at = ms(r.created_at), e = byEntity.get(entity) || { entity, count: 0, at: 0, signals: new Set(), provider: null };
        e.count += 1;
        if (at > e.at) { e.at = at; e.provider = clean((text.match(/Channel provider: ([^\n.]{1,40})/) || [])[1], 40) || null; }
        for (const s of clean((text.match(/Failing signals: ([^\n]{1,200})/) || [])[1], 200).replace(/\.$/, '').split(/,\s*/)) if (s) e.signals.add(s);
        byEntity.set(entity, e);
    }
    return [...byEntity.values()].map(e => {
        const day = new Date(e.at + 8 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
        return { ref: 'fb-eclaw-health-e' + e.entity + '@' + day, source: 'eclaw-health', app: ECLAW_APP, category: 'health',
            text: '被動健康檢查在過去 24 小時回報 ' + e.count + ' 次：實體 #' + e.entity + ' 自我修復 3 次後仍不健康（' + ([...e.signals].join('、') || '沒有寫原因') + (e.provider ? '；通道 ' + e.provider : '') + '）。',
            version: null, channel: e.provider, reporter: null, rating: null, hasImage: false, at: e.at, entity: Number(e.entity), count: e.count };
    });
}

// Notes and reports must not carry secrets or phone numbers: they are shown on a page and kept in a table.
const SENSITIVE = [/[A-Za-z0-9_\-+/]{40,}={0,2}/, /\b09\d{2}[- ]?\d{3}[- ]?\d{3}\b/, /\b(?:sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9]{12,}/i, /BEGIN [A-Z ]*PRIVATE KEY/];
// 12/19 Hank #260: a decision alert must lead with a link to the result, but the 40-character rule read a whole link
// as one token (eclawbot.com/api/aihankapps/hub/tasks/282/attachments/2600 and any GitHub PR link did), so every alert
// with a link failed NOTE_SENSITIVE. Links are now checked part by part (path segments, query values): a long random
// segment such as a signed file token still counts, an ordinary path does not.
const linkParts = text => String(text).replace(/https?:\/\/[^\s<>"'）」]+/g, url => url.split(/[/?&=#]/).join(' '));
// 12/31: a divider line (the same mark typed 8 times or more, e.g. 62 hyphens) is not a token; shortened before the check, so
// a real key next to one is still refused.
const collapseRuns = text => String(text).replace(/([-=_*·~.#+/—─━…])\1{7,}/g, (_, mark) => mark.repeat(3));
const sensitive = text => { const plain = linkParts(collapseRuns(text)); return SENSITIVE.some(re => re.test(plain)); };

// ---- reading (inside the hub answer's read-only transaction) ---------------------------------------------------------
async function exists(query, table) {
    return !!(await query('SELECT to_regclass($1) AS t', ['public.' + table])).rows[0].t;
}

// → { feedback: [{ ref, source, app, category, text, version, channel, reporter, rating, hasImage, at }], notes: [...], partial: [...] }
async function readInbox(query, { now = Date.now(), appIds = null } = {}) {
    const since = now - FEEDBACK_DAYS * DAY_MS, feedback = [], partial = [];
    const known = appIds instanceof Set ? appIds : null;
    const push = item => { if (!known || known.has(item.app)) feedback.push(item); };

    if (await exists(query, 'feedback')) {
        const rows = (await query(`SELECT id, message, category, app_version, source, created_at::text AS created_at FROM feedback
            WHERE created_at >= $1 AND COALESCE(app_version, '') <> '${PASSIVE}' ORDER BY created_at DESC LIMIT ${PER_SOURCE}`, [since])).rows;
        for (const r of rows) push({ ref: 'fb-eclaw-' + safeRef(r.id), source: 'eclaw', app: ECLAW_APP, category: clean(r.category, 32) || null,
            text: clean(r.message, TEXT_MAX), version: clean(r.app_version, 64) || null, channel: clean(r.source, 32) || null, reporter: null, rating: null, hasImage: false, at: ms(r.created_at) });
        const health = (await query(`SELECT message, created_at::text AS created_at FROM feedback
            WHERE created_at >= $1 AND app_version = '${PASSIVE}' ORDER BY created_at DESC LIMIT 500`, [now - DAY_MS])).rows;
        for (const item of passiveHealth(health)) push(item);
    } else partial.push('feedback');

    if (await exists(query, 'fraud_app_feedback_reports')) {
        const rows = (await query(`SELECT id::text AS id, category, description, app_version, screen, created_at FROM fraud_app_feedback_reports
            WHERE created_at >= $1 ORDER BY created_at DESC LIMIT ${PER_SOURCE}`, [new Date(since)])).rows;
        for (const r of rows) push({ ref: 'fb-fraud-' + safeRef(r.id), source: 'fraud', app: FRAUD_APP, category: clean(r.category, 32) || null,
            text: clean(r.description, TEXT_MAX), version: clean(r.app_version, 64) || null, channel: clean(r.screen, 64) || null, reporter: null, rating: null, hasImage: false, at: ms(r.created_at) });
    } else partial.push('fraud_app_feedback_reports');

    if (await exists(query, 'app_portfolio_beta_feedback')) {
        // A five-star "keep going" with nothing written is a vote, not a problem report.
        const rows = (await query(`SELECT id::text AS id, app_id, rating, continuation, comment, app_version, platform, created_at FROM app_portfolio_beta_feedback
            WHERE created_at >= $1 AND (comment <> '' OR rating <= 3) ORDER BY created_at DESC LIMIT ${PER_SOURCE}`, [new Date(since)])).rows;
        for (const r of rows) push({ ref: 'fb-beta-' + safeRef(r.id), source: 'beta', app: String(r.app_id), category: 'beta',
            text: clean(r.comment, TEXT_MAX), version: clean(r.app_version, 32) || null, channel: clean(r.platform, 32) || null, reporter: null,
            rating: Number.isInteger(r.rating) ? r.rating : null, continuation: clean(r.continuation, 8) || null, hasImage: false, at: ms(r.created_at) });
    } else partial.push('app_portfolio_beta_feedback');

    const rows = (await query(`SELECT source, ext_id, app_id, channel, category, message, version, reporter, has_image, created_at FROM aihankapps_hub_feedback
        WHERE created_at >= $1 ORDER BY created_at DESC LIMIT ${PER_SOURCE * 2}`, [new Date(since)])).rows;
    for (const r of rows) push({ ref: 'fb-' + r.source + '-' + safeRef(r.ext_id), source: r.source, app: r.app_id, category: r.category || null,
        text: clean(r.message, TEXT_MAX), version: r.version || null, channel: r.channel || null, reporter: r.reporter || null, rating: null, hasImage: r.has_image === true, at: ms(r.created_at) });

    feedback.sort((a, b) => (b.at || 0) - (a.at || 0));
    // What the operator confirmed on the page, and the countermeasure he wrote with it.
    const acks = (await query("SELECT ref, title, plan, acked_at, plan_at, to_jsonb(aihankapps_hub_acks)->>'ask' AS ask FROM aihankapps_hub_acks WHERE acked_at >= $1 ORDER BY acked_at DESC LIMIT 500", [new Date(now - ACK_DAYS * DAY_MS)])).rows
        .map(r => ({ ref: r.ref, title: r.title || null, plan: r.plan || null, at: ms(r.acked_at), planAt: ms(r.plan_at), ...(r.plan ? { ask: r.ask || null, choice: choiceOf(r.ask, r.plan) } : {}) }));
    // Open notes, and closed ones recent enough to still matter (a closed report is hidden only while it is shown).
    // 2026-12-27: 450 of the 500 newest notes were closed human-* ones (escalations), so the closed note of a 7-day-old
    // report fell off the list, the report came back as 急件・新意見回饋, and marking it pushed the next one off. The rows the
    // page needs come first (open, on a report or a computed alert, or answering what Hank wrote); the rest fill the limit.
    const notes = (await query(`SELECT ref, app_id, state, title, note, ask, standalone, by_who, created_at, updated_at FROM aihankapps_hub_notes
        WHERE state <> 'done' OR updated_at >= $1
        ORDER BY (state = 'done' AND standalone IS TRUE AND NOT (ref = ANY($2::text[]))),
            updated_at DESC LIMIT 500`, [new Date(since), acks.filter(k => k.plan).map(k => k.ref)])).rows
        .map(r => ({ ref: r.ref, app: r.app_id || null, state: r.state, title: r.title || null, note: r.note, ask: r.ask || null, standalone: r.standalone === true,
            by: r.by_who, createdAt: ms(r.created_at), updatedAt: ms(r.updated_at) }));
    const mutes = (await query('SELECT type, label, sample_ref, created_at FROM aihankapps_hub_mutes ORDER BY created_at LIMIT 200')).rows
        .map(r => ({ type: r.type, label: r.label, sampleRef: r.sample_ref || null, at: ms(r.created_at) }));
    // 警示直接掛圖 (12/21 Hank #350): which alerts carry images (metadata only; the bytes stay behind their own URL).
    let alertImages = {};
    try { alertImages = await require('./aihankapps-hub-alert-images').imagesByRef(query, notes.map(n => n.ref)); }
    catch (_) { partial.push('aihankapps_hub_alert_images'); }
    // 警示直接播影片（看板 #1333）：有影片的警示另外帶題目的選項，頁面做成按鈕；解析跟「他選了哪個」用同一套，不會對不上。
    let alertVideos = {};
    try { alertVideos = await require('./aihankapps-hub-alert-videos').videosByRef(query, notes.map(n => n.ref)); }
    catch (_) { partial.push('aihankapps_hub_alert_videos'); }
    for (const n of notes) if (alertVideos[n.ref]) n.options = Object.entries(options(n.ask, 'ABCDEFGH')).map(([key, text]) => ({ key, text }));
    return { feedback, notes, mutes, acks, alertImages, alertVideos, partial, days: FEEDBACK_DAYS };
}

// ---- confirmations and countermeasures (the page's own admin-only write) ---------------------------------------------
// Keyed by the notification ID, which changes when the problem or its start changes: a confirmation covers this
// occurrence only, and the next one fires again.
function validateAck(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('ACK_SHAPE');
    if (Object.keys(input).some(k => !['ref', 'title', 'plan'].includes(k))) fail('ACK_SHAPE');
    if (typeof input.ref !== 'string' || !REF.test(input.ref)) fail('ACK_REF');
    if (input.title !== undefined && input.title !== null && typeof input.title !== 'string') fail('ACK_SHAPE');
    if (input.plan !== undefined && input.plan !== null && (typeof input.plan !== 'string' || input.plan.length > PLAN_MAX)) fail('ACK_PLAN');
    return { ref: input.ref, title: clean(input.title, 200) || null, plan: clean(input.plan, PLAN_MAX) || null };
}
// The question he answered: the note's ask, or, when the alert was closed a moment before, the last one it carried;
// options that stood only in that same entry's explanation come with it.
// closed: he answered from a page that still showed an alert already dealt with; the page tells him when that was.
async function askedFor(pool, ref) {
    const n = (await pool.query('SELECT state, note, ask, updated_at, history FROM aihankapps_hub_notes WHERE ref = $1', [ref])).rows[0];
    if (!n) return { ask: null, closed: null };
    const last = (Array.isArray(n.history) ? n.history : []).filter(h => h && h.ask).pop();
    const at = n.ask ? n : last;
    return { ask: at ? withOptions(at.ask, at.note) : null, closed: n.state === 'done' ? { at: ms(n.updated_at), note: n.note || null } : null };
}
async function setAck(pool, input) {
    const a = validateAck(input);
    await prepare(pool);
    const { ask, closed } = await askedFor(pool, a.ref);
    // Confirming again keeps the first confirmation's time; plan_at moves only when the countermeasure's words change.
    const row = (await pool.query(`INSERT INTO aihankapps_hub_acks (ref, title, plan, ask, plan_at) VALUES ($1, $2, $3, $4, CASE WHEN $3::text IS NULL THEN NULL ELSE NOW() END)
        ON CONFLICT (ref) DO UPDATE SET title = COALESCE(EXCLUDED.title, aihankapps_hub_acks.title), plan = EXCLUDED.plan,
            ask = CASE WHEN EXCLUDED.plan IS DISTINCT FROM aihankapps_hub_acks.plan THEN EXCLUDED.ask ELSE COALESCE(aihankapps_hub_acks.ask, EXCLUDED.ask) END,
            plan_at = CASE WHEN EXCLUDED.plan IS NULL THEN NULL WHEN EXCLUDED.plan IS DISTINCT FROM aihankapps_hub_acks.plan THEN NOW() ELSE aihankapps_hub_acks.plan_at END
        RETURNING acked_at, plan_at`, [a.ref, a.title, a.plan, a.plan ? ask : null])).rows[0];
    return { ref: a.ref, title: a.title, plan: a.plan, at: row ? ms(row.acked_at) : null, planAt: row ? ms(row.plan_at) : null, closed };
}
async function removeAck(pool, ref) {
    if (typeof ref !== 'string' || !REF.test(ref)) fail('ACK_REF');
    await prepare(pool);
    const r = await pool.query('DELETE FROM aihankapps_hub_acks WHERE ref = $1', [ref]);
    return { ref, removed: (r && r.rowCount) || 0 };
}

// ---- muted alert kinds (the page's own admin-only write) --------------------------------------------------------------
// The type is the alert's kind as the page computes it (worker-bad-timehut-mcode, feedback-eclaw-health, rating-alpha…).
// Never muted: the schedule's own "needs you" items, a fold, and individual people's reports (muting one would silence a
// whole app's users); those keep being shown one by one.
const UNMUTABLE = /^(human|fyi|muted|feedback-(eclaw|fraud|beta|timehut-app|timehut-line|discord|stray-map-web|parent-web))$/;
const MUTE_TYPE = /^[A-Za-z0-9._:-]{1,120}$/;
function validateMute(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('MUTE_SHAPE');
    if (Object.keys(input).some(k => !['type', 'label', 'sampleRef'].includes(k))) fail('MUTE_SHAPE');
    if (typeof input.type !== 'string' || !MUTE_TYPE.test(input.type) || UNMUTABLE.test(input.type)) fail('MUTE_TYPE');
    const label = clean(input.label, 120);
    if (!label) fail('MUTE_LABEL');
    if (input.sampleRef !== undefined && input.sampleRef !== null && (typeof input.sampleRef !== 'string' || !REF.test(input.sampleRef))) fail('MUTE_REF');
    return { type: input.type, label, sampleRef: input.sampleRef || null };
}
async function setMute(pool, input) {
    const m = validateMute(input);
    await prepare(pool);
    const row = (await pool.query(`INSERT INTO aihankapps_hub_mutes (type, label, sample_ref) VALUES ($1, $2, $3)
        ON CONFLICT (type) DO UPDATE SET label = EXCLUDED.label, sample_ref = EXCLUDED.sample_ref RETURNING type, label, created_at`, [m.type, m.label, m.sampleRef])).rows[0];
    return { type: m.type, label: m.label, at: row ? ms(row.created_at) : null };
}
async function removeMute(pool, type) {
    if (typeof type !== 'string' || !MUTE_TYPE.test(type)) fail('MUTE_TYPE');
    await prepare(pool);
    const r = await pool.query('DELETE FROM aihankapps_hub_mutes WHERE type = $1', [type]);
    return { type, removed: (r && r.rowCount) || 0 };
}

// ---- writing (operator scripts only) ---------------------------------------------------------------------------------
// { ref, state, note, ask?, title?, app?, by } → stored. A "human" note must say what Hank should do (ask).
function validateNote(input, appIds) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('NOTE_SHAPE');
    if (Object.keys(input).some(k => !['ref', 'state', 'note', 'ask', 'title', 'app', 'by', 'standalone'].includes(k))) fail('NOTE_SHAPE');
    if (typeof input.ref !== 'string' || !REF.test(input.ref)) fail('NOTE_REF');
    if (!NOTE_STATES.includes(input.state)) fail('NOTE_STATE');
    const note = clean(input.note, 1000), ask = clean(input.ask, 1000), title = clean(input.title, 120), by = clean(input.by, 40) || 'schedule';
    if (!note) fail('NOTE_TEXT');
    if (input.state === 'human' && !ask) fail('NOTE_ASK_REQUIRED');
    if ([note, ask, title].some(sensitive)) fail('NOTE_SENSITIVE');
    const standalone = input.standalone === true || input.ref.startsWith('human-');
    if (standalone && !SLUG.test(input.ref.slice('human-'.length))) fail('NOTE_REF');
    if (standalone && input.state !== 'done' && !title) fail('NOTE_TITLE_REQUIRED');
    let app = null;
    if (input.app !== undefined && input.app !== null) {
        if (typeof input.app !== 'string' || (appIds && !appIds.has(input.app))) fail('NOTE_APP');
        app = input.app;
    }
    return { ref: input.ref, state: input.state, note, ask: ask || null, title: title || null, app, by, standalone };
}

async function setNote(pool, input, { appIds } = {}) {
    const n = validateNote(input, appIds instanceof Set ? appIds : null);
    await prepare(pool);
    const entry = { at: new Date().toISOString(), state: n.state, note: n.note, by: n.by, ...(n.ask ? { ask: n.ask } : {}) };
    const row = (await pool.query(`INSERT INTO aihankapps_hub_notes (ref, app_id, state, title, note, ask, standalone, by_who, history)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, jsonb_build_array($9::jsonb))
        ON CONFLICT (ref) DO UPDATE SET app_id = COALESCE(EXCLUDED.app_id, aihankapps_hub_notes.app_id), state = EXCLUDED.state,
            title = COALESCE(EXCLUDED.title, aihankapps_hub_notes.title), note = EXCLUDED.note, ask = EXCLUDED.ask,
            standalone = aihankapps_hub_notes.standalone OR EXCLUDED.standalone, by_who = EXCLUDED.by_who, updated_at = NOW(),
            history = (SELECT COALESCE(jsonb_agg(h), '[]'::jsonb) FROM (SELECT h FROM jsonb_array_elements(aihankapps_hub_notes.history || jsonb_build_array($9::jsonb)) AS h
                OFFSET GREATEST(jsonb_array_length(aihankapps_hub_notes.history) + 1 - ${MAX_HISTORY}, 0)) AS kept)
        RETURNING ref, state, updated_at`, [n.ref, n.app, n.state, n.title, n.note, n.ask, n.standalone, n.by, JSON.stringify(entry)])).rows[0];
    return { ref: row.ref, state: row.state, updatedAt: ms(row.updated_at) };
}

// Three sizes of the same list (2026-12-31: every row with its whole history had grown to 1.1 MB, 78% of it history):
//   default   open notes and those closed in the last 7 days; `history` holds only the first entry (what was asked), cut short
//   full      the same rows with their whole history
//   refs      every note ever written, but only { ref, state, updatedAt }: for "was this ID used before?"
// `truncated` is true when a limit was reached, so that a reader never takes a missing row for "there is none".
const NOTES_LIMIT = 2000;
const REFS_LIMIT = 50000;
const FIRST_NOTE_CHARS = 200;
const firstEntry = history => (Array.isArray(history) ? history : []).slice(0, 1).map(h => ({ ...h, note: typeof h.note === 'string' && h.note.length > FIRST_NOTE_CHARS ? h.note.slice(0, FIRST_NOTE_CHARS) + '…' : h.note }));
async function listNotes(pool, { all = false, full = false, refs = false } = {}) {
    await prepare(pool);
    if (refs) {
        const found = (await pool.query(`SELECT ref, state, updated_at FROM aihankapps_hub_notes ORDER BY updated_at DESC LIMIT ${REFS_LIMIT}`)).rows;
        return { notes: found.map(r => ({ ref: r.ref, state: r.state, updatedAt: ms(r.updated_at) })), truncated: found.length >= REFS_LIMIT };
    }
    const rows = (await pool.query(`SELECT ref, app_id, state, title, note, ask, standalone, by_who, created_at, updated_at, history FROM aihankapps_hub_notes
        ${all ? '' : "WHERE state <> 'done' OR updated_at >= NOW() - INTERVAL '7 days'"} ORDER BY updated_at DESC LIMIT ${NOTES_LIMIT}`)).rows;
    return { truncated: rows.length >= NOTES_LIMIT, notes: rows.map(r => ({ ref: r.ref, app: r.app_id, state: r.state, title: r.title, note: r.note, ask: r.ask, standalone: r.standalone, by: r.by_who,
        createdAt: ms(r.created_at), updatedAt: ms(r.updated_at), history: full ? r.history : firstEntry(r.history) })) };
}

// { schemaVersion: 1, source: 'timehut-app' | 'timehut-line', collectedAt, feedback: [{ id, category?, message, version?,
//   channel?, reporter?, hasImage?, createdAt }] } → upserted reports. Anything unexpected is refused whole.
function validateFeedbackEnvelope(envelope, appIds) {
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) fail('FEEDBACK_SHAPE');
    if (Object.keys(envelope).some(k => !['schemaVersion', 'source', 'collectedAt', 'feedback'].includes(k))) fail('FEEDBACK_SHAPE');
    if (envelope.schemaVersion !== 1 || !Object.prototype.hasOwnProperty.call(IMPORT_SOURCES, envelope.source)) fail('FEEDBACK_SOURCE');
    const app = IMPORT_SOURCES[envelope.source];
    if (appIds && !appIds.has(app)) fail('FEEDBACK_APP');
    const at = envelope.collectedAt;
    if (!Number.isSafeInteger(at) || at < Date.UTC(2026, 0, 1) || at > Date.now() + 3600000) fail('FEEDBACK_TIME');
    if (!Array.isArray(envelope.feedback) || envelope.feedback.length > MAX_IMPORT_ITEMS) fail('FEEDBACK_SHAPE');
    const ids = new Set();
    const items = envelope.feedback.map(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) fail('FEEDBACK_ITEM');
        if (Object.keys(item).some(k => !['id', 'category', 'message', 'version', 'channel', 'reporter', 'hasImage', 'createdAt'].includes(k))) fail('FEEDBACK_ITEM');
        if (typeof item.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(item.id) || ids.has(item.id)) fail('FEEDBACK_ITEM');
        ids.add(item.id);
        const message = clean(item.message, 4000);
        if (!message) fail('FEEDBACK_ITEM');
        if (!Number.isSafeInteger(item.createdAt) || item.createdAt < Date.UTC(2025, 0, 1) || item.createdAt > at + 3600000) fail('FEEDBACK_ITEM');
        if (item.hasImage !== undefined && typeof item.hasImage !== 'boolean') fail('FEEDBACK_ITEM');
        return { id: item.id, category: clean(item.category, 40) || null, message, version: clean(item.version, 80) || null, channel: clean(item.channel, 40) || null,
            reporter: clean(item.reporter, 60) || null, hasImage: item.hasImage === true, createdAt: item.createdAt };
    });
    return { source: envelope.source, app, collectedAt: at, items };
}

async function importFeedback(pool, envelope, { appIds } = {}) {
    const clean = validateFeedbackEnvelope(envelope, appIds instanceof Set ? appIds : null);
    await prepare(pool);
    let added = 0;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        for (const item of clean.items) {
            const r = await client.query(`INSERT INTO aihankapps_hub_feedback (source, ext_id, app_id, channel, category, message, version, reporter, has_image, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                ON CONFLICT (source, ext_id) DO UPDATE SET channel = EXCLUDED.channel, category = EXCLUDED.category, message = EXCLUDED.message,
                    version = EXCLUDED.version, reporter = EXCLUDED.reporter, has_image = EXCLUDED.has_image
                RETURNING (xmax = 0) AS inserted`,
            [clean.source, item.id, clean.app, item.channel, item.category, item.message, item.version, item.reporter, item.hasImage, new Date(item.createdAt)]);
            if (r.rows[0] && r.rows[0].inserted) added += 1;
        }
        await client.query(`INSERT INTO aihankapps_hub_sources (id, collected_at, detail) VALUES ($1, $2, $3::jsonb)
            ON CONFLICT (id) DO UPDATE SET collected_at = EXCLUDED.collected_at, imported_at = NOW(), detail = EXCLUDED.detail`,
        ['feedback-' + clean.source, new Date(clean.collectedAt), JSON.stringify({ values: clean.items.length, facts: 0, notes: [] })]);
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    return { source: clean.source, received: clean.items.length, added };
}


// 看板 #384：兩款兒童 App 家長頁意見回饋（免登入公開收件，#297 推薦 A）。
// 只收分類、文字、選填聯絡方式與自動附的 App/BUILD/route/viewport；不收孩子姓名、進度、裝置識別碼。
const PARENT_FEEDBACK_APPS = { chinesewords: 'chinesewords', bpmf: 'bpmf' };
const PARENT_FEEDBACK_CATEGORIES = ['內容錯誤', '聲音', '操作', '建議', '其他'];
function validateParentFeedback(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('FEEDBACK_SHAPE');
    if (Object.keys(input).some(k => !['app', 'category', 'message', 'contact', 'build', 'route', 'viewport', 'website', 'clientId'].includes(k))) fail('FEEDBACK_SHAPE');
    // 蜜罐命中：假裝成功、不進清單（回傳 null 由路由照常回成功）。
    if (typeof input.website === 'string' && input.website.trim()) return null;
    if (!Object.prototype.hasOwnProperty.call(PARENT_FEEDBACK_APPS, input.app)) fail('FEEDBACK_APP');
    if (!PARENT_FEEDBACK_CATEGORIES.includes(input.category)) fail('FEEDBACK_CATEGORY');
    if (typeof input.message !== 'string' || !input.message.trim() || input.message.trim().length > 1000) fail('FEEDBACK_MESSAGE');
    if (input.contact !== undefined && (typeof input.contact !== 'string' || input.contact.trim().length > 120)) fail('FEEDBACK_CONTACT');
    if (typeof input.clientId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(input.clientId)) fail('FEEDBACK_ID');
    const route = clean(input.route, 80), viewport = clean(input.viewport, 20);
    return {
        app: PARENT_FEEDBACK_APPS[input.app], category: input.category,
        message: clean(input.message, 1000), contact: clean(input.contact, 120) || null,
        build: clean(input.build, 80) || null,
        channel: [route, viewport].filter(Boolean).join(' ').slice(0, 80) || null,
        clientId: input.clientId,
    };
}

async function submitParentFeedback(pool, input) {
    const item = validateParentFeedback(input);
    if (!item) return { received: true, stored: false };
    await prepare(pool);
    // clientId 去重：同一則背景重送只進一筆。
    const r = await pool.query(`INSERT INTO aihankapps_hub_feedback (source, ext_id, app_id, channel, category, message, version, reporter, has_image, created_at)
        VALUES ('parent-web', $1, $2, $3, $4, $5, $6, $7, FALSE, NOW())
        ON CONFLICT (source, ext_id) DO NOTHING RETURNING ext_id`,
    [item.clientId, item.app, item.channel, item.category, item.message, item.build, item.contact]);
    return { received: true, stored: r.rows.length > 0 };
}

module.exports = { SCHEMA, FEEDBACK_DAYS, NOTE_STATES, IMPORT_SOURCES, prepare, readInbox, validateNote, setNote, listNotes, validateFeedbackEnvelope, importFeedback, sensitive, collapseRuns,
    validateMute, setMute, removeMute, UNMUTABLE, validateAck, setAck, removeAck, ACK_DAYS, PLAN_MAX,
    validateParentFeedback, submitParentFeedback, PARENT_FEEDBACK_CATEGORIES };
