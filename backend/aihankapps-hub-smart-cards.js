'use strict';
/**
 * 每小時回報智慧卡資料契約 v1（看板卡 1422，qa-playbook issue 335 之1）
 *
 * 指揮官寫每小時回報時，每一條有效事項同時產生一張結構化智慧卡，
 * 正文關鍵字與卡片有明確引用關係（keyword 必須逐字出現在正文）。
 * 「該小時變化」是歷史快照（snapshot + doneThisHour/judgement/remaining/
 * nextStep），寫入後不可被新狀態覆寫；「現在狀態」另放 currentState，
 * 由有權限的最新正式資料源讀取，與歷史快照分開。
 *
 * 狀態三種：ok（正常資料）／no-data（尚未提供，不假裝有成品）／
 * no-permission（無權限，payload 必須缺席，不洩漏內容）。
 * 舊報告沒有結構化資料：legacy 讀取路徑正常顯示、不猜歷史；
 * 新報告出送前缺結構化資料則擋下並列缺口。
 */
const SCHEMA = 'hourly-report-smart-cards/v1';
const TYPES = ['voice', 'video', 'post', 'task', 'decision', 'metric', 'app', 'alert', 'document', 'chart'];
const STATES = ['ok', 'no-data', 'no-permission'];
const SCOPES = ['hank-only', 'hub', 'public'];
const REQUIRED = ['cardId', 'type', 'keyword', 'entity', 'snapshot', 'owner', 'reviewer',
    'doneThisHour', 'judgement', 'remaining', 'nextStep', 'needsHankDecision', 'evidence', 'permission'];
const PAYLOAD_REQUIRED = {
    voice: ['attachmentId', 'durationSec', 'transcript', 'listened'],
    video: ['attachmentId', 'durationSec', 'version'],
    post: ['platform', 'copy', 'status', 'version'],
    task: ['status'],
    decision: ['alertId', 'question', 'options'],
    metric: ['value', 'unit', 'source'],
};
const SECRET_RE = /(passcode|token|secret|password|api[_-]?key)=/i;

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = v => typeof v === 'string' && v.trim().length > 0;

/**
 * 出送前檢查。ctx.resolveEntity(entity) -> true/false（經驗證、權限有效的實體）；
 * ctx.attachmentExists(id) -> true/false。沒給 ctx 時只做結構檢查並在 gaps 標明未驗證。
 * 回 { ok, legacy, gaps: [{cardId, field, reason, owner}] }
 */
function validateReport(report, ctx = {}) {
    const gaps = [];
    const gap = (cardId, field, reason, owner) => gaps.push({ cardId: cardId || null, field, reason, owner: owner || null });
    if (!isObj(report)) { gap(null, 'report', '回報不是物件'); return { ok: false, legacy: false, gaps }; }
    // 舊報告：沒有結構化資料，正常顯示、不猜歷史（讀取路徑）
    if (report.legacy === true && !report.items) return { ok: true, legacy: true, gaps: [] };
    if (report.schema !== SCHEMA) gap(null, 'schema', `schema 必須是 ${SCHEMA}`);
    if (!nonEmpty(report.reportId)) gap(null, 'reportId', '缺穩定 report ID');
    if (!nonEmpty(report.generatedAt) || Number.isNaN(Date.parse(report.generatedAt))) gap(null, 'generatedAt', '缺有效產生時間');
    if (!nonEmpty(report.body)) gap(null, 'body', '缺正文');
    if (!Array.isArray(report.items) || report.items.length === 0) {
        gap(null, 'items', '新報告缺結構化智慧卡資料（舊報告請走 legacy 讀取，不可冒充新報告出送）', report.authorSeat);
        return { ok: false, legacy: false, gaps };
    }
    const seen = new Set();
    for (const item of report.items) {
        const id = isObj(item) && nonEmpty(item.cardId) ? item.cardId : null;
        if (!isObj(item)) { gap(null, 'items', '智慧卡不是物件'); continue; }
        for (const f of REQUIRED) if (item[f] === undefined || item[f] === null || item[f] === '') gap(id, f, `缺欄位 ${f}`, item.owner);
        if (id) { if (seen.has(id)) gap(id, 'cardId', 'card ID 重複', item.owner); seen.add(id); }
        if (item.type && !TYPES.includes(item.type)) gap(id, 'type', `未知型別 ${item.type}`, item.owner);
        // 文字引用關係：關鍵字必須逐字出現在正文，不得丟裸卡號充數
        if (nonEmpty(item.keyword) && nonEmpty(report.body) && !report.body.includes(item.keyword))
            gap(id, 'keyword', '關鍵字未逐字出現在正文，引用關係無效', item.owner);
        if (nonEmpty(item.keyword) && /^\d+$/.test(item.keyword.trim()))
            gap(id, 'keyword', '關鍵字是裸數字，不得把一般數字猜成任務卡', item.owner);
        // 實體引用必須經驗證
        const e = item.entity;
        if (isObj(e)) {
            if (!nonEmpty(e.kind) || e.sourceId === undefined || e.sourceId === '') gap(id, 'entity', '缺實體類別或來源 ID', item.owner);
            if (e.verified !== true) gap(id, 'entity.verified', '實體未經驗證，不得連動', item.owner);
            if (ctx.resolveEntity && e.kind && e.sourceId !== undefined && !ctx.resolveEntity(e))
                gap(id, 'entity', `無效引用：${e.kind}/${e.sourceId} 查無或無權限`, item.owner);
            // 一般數字誤連：metric 不得連到任務實體
            if (item.type === 'metric' && (e.kind === 'task' || e.kind === 'board-task'))
                gap(id, 'entity', '一般數字誤連任務卡', item.owner);
        } else if (item.entity !== undefined) gap(id, 'entity', 'entity 必須是物件', item.owner);
        // 快照
        const s = item.snapshot;
        if (isObj(s)) {
            if (!nonEmpty(s.at) || Number.isNaN(Date.parse(s.at))) gap(id, 'snapshot.at', '缺資料快照時間', item.owner);
            if (s.version === undefined || s.version === '') gap(id, 'snapshot.version', '缺資料快照版本', item.owner);
        } else if (item.snapshot !== undefined) gap(id, 'snapshot', 'snapshot 必須是物件', item.owner);
        if (typeof item.needsHankDecision !== 'boolean' && item.needsHankDecision !== undefined)
            gap(id, 'needsHankDecision', '必須是布林', item.owner);
        if (item.type === 'decision' && item.needsHankDecision !== true)
            gap(id, 'needsHankDecision', '待裁決卡必須標 needsHankDecision=true', item.owner);
        // 權限與狀態
        const perm = item.permission;
        let state = 'ok';
        if (isObj(perm)) {
            if (!SCOPES.includes(perm.scope)) gap(id, 'permission.scope', `未知權限範圍 ${perm.scope}`, item.owner);
            state = perm.state || 'ok';
            if (!STATES.includes(state)) gap(id, 'permission.state', `未知狀態 ${state}`, item.owner);
        } else if (item.permission !== undefined) gap(id, 'permission', 'permission 必須是物件', item.owner);
        if (state === 'no-permission' && item.payload !== undefined)
            gap(id, 'payload', '無權限卡不得帶 payload（私密資料不進公開站）', item.owner);
        if (state === 'no-data' && !nonEmpty(item.noDataReason))
            gap(id, 'noDataReason', '無資料卡必須寫明尚未提供的原因', item.owner);
        if (state === 'ok') {
            const need = PAYLOAD_REQUIRED[item.type] || [];
            if (!isObj(item.payload)) { if (need.length) gap(id, 'payload', `${item.type} 卡缺 payload`, item.owner); }
            else for (const f of need) if (item.payload[f] === undefined || item.payload[f] === '') gap(id, `payload.${f}`, `缺 ${f}`, item.owner);
            if (item.type === 'decision' && isObj(item.payload) && Array.isArray(item.payload.options) && item.payload.options.length < 2)
                gap(id, 'payload.options', '待裁決至少要有兩個真選項', item.owner);
        }
        // 證據／附件：有寫就要交得到；未交列缺口，不假裝已交付
        if (Array.isArray(item.evidence)) {
            for (const ev of item.evidence) {
                if (!isObj(ev) || !nonEmpty(ev.kind)) { gap(id, 'evidence', '證據缺 kind', item.owner); continue; }
                if (ev.kind === 'attachment') {
                    if (ev.id === undefined || ev.id === '') gap(id, 'evidence.id', '附件證據缺附件編號', item.owner);
                    else if (ctx.attachmentExists && !ctx.attachmentExists(ev.id))
                        gap(id, 'evidence.id', `附件 ${ev.id} 未交或查無`, item.owner);
                }
                if (ev.url && SECRET_RE.test(String(ev.url))) gap(id, 'evidence.url', '證據網址帶秘密參數，不得出送', item.owner);
            }
        } else if (item.evidence !== undefined) gap(id, 'evidence', 'evidence 必須是陣列', item.owner);
        if (state === 'ok' && ['voice', 'video'].includes(item.type) && isObj(item.payload) && ctx.attachmentExists
            && item.payload.attachmentId !== undefined && !ctx.attachmentExists(item.payload.attachmentId))
            gap(id, 'payload.attachmentId', `附件 ${item.payload.attachmentId} 未交或查無`, item.owner);
    }
    return { ok: gaps.length === 0, legacy: false, gaps };
}

/** 歷史快照凍結：出送後深凍結，回報物件不可再改。 */
function freezeReport(report) {
    const walk = v => { if (v && typeof v === 'object') { Object.values(v).forEach(walk); Object.freeze(v); } return v; };
    return walk(structuredClone(report));
}

/**
 * 現在狀態另讀：回新物件帶 currentState，歷史快照欄位一字不改。
 * currentByCardId: { [cardId]: { fetchedAt, status, source } }
 */
function withCurrentState(report, currentByCardId) {
    const next = structuredClone(report);
    for (const item of next.items || []) {
        const cur = currentByCardId && currentByCardId[item.cardId];
        item.currentState = cur ? { ...cur } : { fetchedAt: null, status: 'unknown', source: null };
    }
    return next;
}

// ── 接線（看板卡 1422 之1）：出送前檢查、歷史快照儲存、讀取過濾 ──────────
// 儲存形狀：
//   - aihankapps_hub_commander_hourly 加 report_id / smart_cards（目前這一份，
//     浮窗 UI 卡 1423 讀這裡）；
//   - aihankapps_hub_commander_hourly_smart_history 只增不改（report_id 主鍵），
//     同一 reportId 內容不同再送會被擋，歷史快照不被新狀態覆寫。
const crypto = require('crypto');
const HISTORY_TABLE = 'aihankapps_hub_commander_hourly_smart_history';
const REFUSAL_TABLE = 'aihankapps_hub_commander_hourly_smart_refusals';
const DB_SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${HISTORY_TABLE} (
        report_id TEXT PRIMARY KEY, holder TEXT NOT NULL,
        generated_at TIMESTAMPTZ NOT NULL, body TEXT NOT NULL,
        report JSONB NOT NULL, report_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS ${REFUSAL_TABLE} (
        hash TEXT PRIMARY KEY, holder TEXT NOT NULL,
        refused_at TIMESTAMPTZ NOT NULL, passed_at TIMESTAMPTZ)`,
    `ALTER TABLE aihankapps_hub_commander_hourly
        ADD COLUMN IF NOT EXISTS report_id TEXT,
        ADD COLUMN IF NOT EXISTS smart_cards JSONB`,
];
const RETRY_MS = 30 * 60000;

const hashOf = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * 出送前檢查（非同步版）：先查實體與附件真的存在，再跑 validateReport。
 * board-task/task 查任務表、attachment 查附件表；其餘 kind（metric、post-draft、
 * alert 等外部來源）只認 verified=true，不猜、不連未驗證數字。
 * 讀不到資料庫時回 { ok:false, unavailable:true }，呼叫端照 hourlyAsks 慣例
 * 放行並留紀錄（回報比檢查重要），不假裝驗過。
 */
async function checkReport(pool, report) {
    const items = isObj(report) && Array.isArray(report.items) ? report.items : [];
    const taskIds = new Set(), attachmentIds = new Set();
    for (const item of items) {
        if (!isObj(item)) continue;
        const e = item.entity;
        if (isObj(e) && (e.kind === 'board-task' || e.kind === 'task') && Number.isSafeInteger(Number(e.sourceId)))
            taskIds.add(Number(e.sourceId));
        if (isObj(e) && e.kind === 'attachment' && Number.isSafeInteger(Number(e.sourceId)))
            attachmentIds.add(Number(e.sourceId));
        if (isObj(item.payload) && Number.isSafeInteger(Number(item.payload.attachmentId)))
            attachmentIds.add(Number(item.payload.attachmentId));
        for (const ev of Array.isArray(item.evidence) ? item.evidence : [])
            if (isObj(ev) && ev.kind === 'attachment' && Number.isSafeInteger(Number(ev.id)))
                attachmentIds.add(Number(ev.id));
    }
    let knownTasks = new Set(), knownAttachments = new Set();
    try {
        if (taskIds.size) knownTasks = new Set((await pool.query(
            'SELECT id FROM aihankapps_hub_tasks WHERE id = ANY($1::bigint[])', [[...taskIds]]))
            .rows.map(r => Number(r.id)));
        if (attachmentIds.size) knownAttachments = new Set((await pool.query(
            'SELECT id FROM aihankapps_hub_task_attachments WHERE id = ANY($1::bigint[])', [[...attachmentIds]]))
            .rows.map(r => Number(r.id)));
    } catch (err) {
        return { ok: false, unavailable: true, gaps: [{ cardId: null, field: 'entity',
            reason: '實體驗證讀不到資料庫，未驗證不假裝通過', owner: report && report.authorSeat || null }] };
    }
    return validateReport(report, {
        resolveEntity: e => (e.kind === 'board-task' || e.kind === 'task')
            ? knownTasks.has(Number(e.sourceId))
            : e.kind === 'attachment' ? knownAttachments.has(Number(e.sourceId)) : true,
        attachmentExists: id => knownAttachments.has(Number(id)),
    });
}

/**
 * 沒附智慧卡的出送：先退一次列缺口（照 hourlyAsks 防卡死慣例），
 * 30 分鐘內同一份正文再送放行並回 note；有附但不合格不在這裡放行。
 * 回 null = 放行（附 note 時帶 { note }），回 { detail } = 擋下。
 */
async function checkMissing(pool, holder, body, now = Date.now()) {
    const hash = hashOf({ holder, body });
    try {
        const row = (await pool.query(
            `SELECT refused_at, passed_at FROM ${REFUSAL_TABLE} WHERE hash = $1`, [hash])).rows[0];
        if (row && !row.passed_at && now - new Date(row.refused_at).getTime() <= RETRY_MS) {
            await pool.query(`UPDATE ${REFUSAL_TABLE} SET passed_at = $2 WHERE hash = $1`,
                [hash, new Date(now)]);
            return { note: '這份回報沒附結構化智慧卡，第一次已退回列缺口；30 分鐘內同一份再送照慣例放行並留紀錄，下次請附 smartCards。' };
        }
        await pool.query(`INSERT INTO ${REFUSAL_TABLE} (hash, holder, refused_at) VALUES ($1, $2, $3)
            ON CONFLICT (hash) DO UPDATE SET refused_at = EXCLUDED.refused_at, passed_at = NULL`,
            [hash, holder, new Date(now)]);
    } catch (err) {
        return { note: '智慧卡缺件檢查讀不到資料庫，照慣例放行並留紀錄，未假裝驗過。' };
    }
    return { detail: { reason: 'smart_cards_required', field: 'smartCards',
        gaps: [{ cardId: null, field: 'smartCards',
            reason: '每小時回報要同時附結構化智慧卡（schema ' + SCHEMA + '）：每條有效事項一張卡，關鍵字逐字出現在正文。同一份正文 30 分鐘內再送會放行並留紀錄。',
            owner: holder }] } };
}

/** 歷史快照只增不改：同 reportId 同內容冪等，同 reportId 不同內容回 conflict。 */
async function saveHistory(pool, holder, report) {
    const frozen = freezeReport(report);
    const hash = hashOf(frozen);
    const inserted = (await pool.query(
        `INSERT INTO ${HISTORY_TABLE} (report_id, holder, generated_at, body, report, report_hash)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6) ON CONFLICT (report_id) DO NOTHING
         RETURNING report_id`,
        [frozen.reportId, holder, new Date(frozen.generatedAt), frozen.body,
            JSON.stringify(frozen), hash])).rows[0];
    if (inserted) return { saved: true, hash };
    const existing = (await pool.query(
        `SELECT report_hash FROM ${HISTORY_TABLE} WHERE report_id = $1`, [frozen.reportId])).rows[0];
    return existing && existing.report_hash === hash
        ? { saved: false, idempotent: true, hash }
        : { saved: false, conflict: true, hash };
}

/** 讀取過濾：hank-only 卡對非 Hank 讀者不帶 payload，私密資料不進公開站。 */
function filterForActor(report, actor) {
    if (!isObj(report) || !Array.isArray(report.items)) return report;
    if (actor === 'hank' || actor === 'console') return report;
    const next = structuredClone(report);
    for (const item of next.items) {
        if (isObj(item.permission) && item.permission.scope === 'hank-only') {
            delete item.payload;
            item.permission = { ...item.permission, state: 'no-permission' };
        }
    }
    return next;
}

/** 現在狀態另讀：任務卡的 currentState 從任務表即時讀，不覆寫歷史快照欄位。 */
async function withLiveState(pool, report, now = Date.now()) {
    if (!isObj(report) || !Array.isArray(report.items)) return report;
    const ids = [...new Set(report.items
        .filter(i => isObj(i) && isObj(i.entity) && (i.entity.kind === 'board-task' || i.entity.kind === 'task'))
        .map(i => Number(i.entity.sourceId)).filter(Number.isSafeInteger))];
    if (!ids.length) return withCurrentState(report, {});
    let rows = [];
    try {
        rows = (await pool.query(
            'SELECT id, status FROM aihankapps_hub_tasks WHERE id = ANY($1::bigint[])', [ids])).rows;
    } catch (err) { rows = []; }
    const byId = new Map(rows.map(r => [Number(r.id), r.status]));
    const current = {};
    for (const item of report.items) {
        if (!isObj(item) || !isObj(item.entity)) continue;
        const status = byId.get(Number(item.entity.sourceId));
        if (status) current[item.cardId] = {
            fetchedAt: new Date(now).toISOString(), status, source: 'aihankapps_hub_tasks' };
    }
    return withCurrentState(report, current);
}

module.exports = { SCHEMA, TYPES, STATES, SCOPES, validateReport, freezeReport, withCurrentState,
    HISTORY_TABLE, REFUSAL_TABLE, DB_SCHEMA, checkReport, checkMissing, saveHistory,
    filterForActor, withLiveState };
