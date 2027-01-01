'use strict';
/**
 * 每小時回報智慧卡資料契約 v1（看板卡 1422，qa-playbook issue 335 之1）
 * 正文每一條有效事項先列在 matters（穩定 matterId＋關鍵字＋第幾次出現），
 * 每條恰好一張卡，卡帶 matterId 與 reference（occurrence/start/end），
 * 同詞重複出現也能唯一對應。歷史快照只增不改；現在狀態另讀正式來源。
 * 狀態：ok／no-data（不帶 payload 與附件證據）／no-permission（只留安全占位）。
 * 舊報告 legacy 只准讀取路徑（ctx.allowLegacy），新報告不得走 legacy。
 */
const SCHEMA = 'hourly-report-smart-cards/v1';
const TYPES = ['voice', 'video', 'post', 'task', 'decision', 'metric', 'app', 'alert', 'document', 'chart'];
const STATES = ['ok', 'no-data', 'no-permission'];
const SCOPES = ['hank-only', 'hub', 'public'];
const REQUIRED = ['cardId', 'matterId', 'type', 'keyword', 'reference', 'entity', 'snapshot', 'owner', 'reviewer',
    'doneThisHour', 'judgement', 'remaining', 'nextStep', 'needsHankDecision', 'evidence', 'permission'];
const PAYLOAD_REQUIRED = {
    voice: ['attachmentId', 'durationSec', 'transcript', 'listened'],
    video: ['attachmentId', 'durationSec', 'version'],
    post: ['platform', 'copy', 'status', 'version'],
    task: ['status'],
    decision: ['decisionId', 'question', 'options'],
    metric: ['value', 'unit', 'source'],
    app: ['name', 'version', 'status'],
    alert: ['alertId', 'question'],
    document: ['attachmentId', 'version'],
    chart: ['attachmentId', 'version'],
};
// 實體類別必須對得上卡型別；正式來源只有 board-task／attachment／alert 三種
// 能在中樞資料庫核實，其餘 kind 自稱 verified 不算數（checkReport 會擋）。
const ENTITY_KINDS = {
    voice: ['attachment'], video: ['attachment'], document: ['attachment'], chart: ['attachment'],
    task: ['board-task'], decision: ['decision'], alert: ['alert'],
    post: ['post-draft', 'board-task', 'attachment'],
    metric: ['metric', 'board-task', 'attachment'],
    app: ['app', 'board-task'],
};
const SECRET_RE = /(passcode|token|secret|password|api[_-]?key)=/i;
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = v => typeof v === 'string' && v.trim().length > 0;
const posInt = v => Number.isSafeInteger(v) && v > 0;

/** Hank 本人身分接線（Mac 2026-12-31 核對身分判定）：伺服器設定
 *  HUB_OWNER_USER_IDS（帳號編號、逗號分隔）；管理員登入且帳號編號
 *  在名單內才算 Hank 本人。名單空白、讀不到或格式不對，一律照
 *  非 Hank 處理（fail-closed）。帳號編號只能由登入驗證後的伺服器端
 *  資料取得（commander 從 req.user 取），不收前端、網址或標頭傳來
 *  的值；通行碼登入、actor=admin 但拿不到帳號編號都不算。名單的值
 *  不寫進程式、測試、卡片、紀錄或回應，也不回「在不在名單」的
 *  原因——這裡只回布林。 */
function parseOwnerUserIds(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return new Set();
    const parts = raw.split(',').map(s => s.trim());
    if (!parts.length || parts.length > 64
        || parts.some(p => !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(p)))
        return new Set();
    return new Set(parts);
}
function isHubOwner(reader, ownerUserIds) {
    if (!isObj(reader) || reader.isAdmin !== true) return false;
    const id = typeof reader.userId === 'string' || typeof reader.userId === 'number'
        ? String(reader.userId).trim() : '';
    if (!id) return false;
    const ids = ownerUserIds instanceof Set ? ownerUserIds : parseOwnerUserIds(ownerUserIds);
    return ids.has(id);
}
/** 讀者是否 Hank 本人：actor hank（既有本人登入）或伺服器端已核實
 *  的管理員＋名單內帳號（reader.isHubOwner 由 commander 依
 *  isHubOwner 算好才傳入，不接受前端自填）。admin／console 角色
 *  本身不算。 */
const isPrivilegedReader = (actor, reader) =>
    actor === 'hank' || (isObj(reader) && reader.isHubOwner === true);

function occurrences(body, keyword) {
    const starts = []; let i = body.indexOf(keyword);
    while (i >= 0) { starts.push(i); i = body.indexOf(keyword, i + 1); }
    return starts;
}

/** 明確逐項對應（Dot 複審第 1 組）：每條事項宣告 bodyText——它在正文裡
 *  完整對應的那一段原文（第 occurrence 次出現），關鍵字落在段內。
 *  覆蓋檢查只認這些明確範圍，不靠標點或中文字數猜子句。 */
function matterSpan(body, matter) {
    if (!nonEmpty(body) || !isObj(matter) || !nonEmpty(matter.bodyText)) return null;
    const starts = occurrences(body, matter.bodyText);
    const at = starts[(matter.bodyOccurrence || 1) - 1];
    return at === undefined ? null : { start: at, end: at + matter.bodyText.length };
}
const GLUE_RE = /^[\s；;。．.，,、：:｜|/／\-—_()（）\[\]【】「」『』"'`~·•*#>＋+＝=]+$/;
/** 標題豁免只限正文開頭固定格式＋實際席位代號（Dot 第三輪第 1 組）：
 *  【每小時回報】(日期 時間)?｜在職總指揮：muse-<編號>，席位須與
 *  authorSeat 一致（有給時）；正文中段出現同樣字樣不豁免、不能吞正文。
 *  欄位名只認行首的 Hank 交代事項：／要問 Hank：，要問 Hank：無 只在
 *  「無」單獨成行時豁免。 */
function markStructural(body, mark, authorSeat) {
    const title = /^\s*【每小時回報】(?:\s*(?:\d{4}-\d{2}-\d{2}\s+)?\d{1,2}:\d{2})?(?:\s*[｜|]\s*在職總指揮\s*[：:]?\s*(muse-\d+))?/.exec(body);
    if (title && (!title[1] || !nonEmpty(authorSeat) || title[1] === authorSeat))
        mark(0, title[0].length);
    else if (title) mark(0, body.indexOf('】') + 1);
    for (const hit of body.matchAll(/(?:^|\n)[ \t]*(?:Hank\s*交代(?:的)?事項\s*[：:]|要問\s*Hank(?:\s*的問題)?\s*[：:](?:[ \t]*(?:無|沒有)[ \t]*(?=\n|$))?)/g))
        mark(hit.index, hit.index + hit[0].length);
}
/** 正文未被任何事項 bodyText 涵蓋、也不是固定欄位名／分隔符的片段。 */
function uncoveredChunks(body, matters, authorSeat) {
    if (!nonEmpty(body)) return [];
    const covered = new Array(body.length).fill(false);
    const mark = (a, b) => { for (let i = Math.max(0, a); i < Math.min(body.length, b); i++) covered[i] = true; };
    for (const m of matters || []) { const span = matterSpan(body, m); if (span) mark(span.start, span.end); }
    markStructural(body, mark, authorSeat);
    const chunks = []; let from = null;
    for (let i = 0; i <= body.length; i++) {
        if (i < body.length && !covered[i]) { if (from === null) from = i; continue; }
        if (from !== null) {
            const text = body.slice(from, i).trim();
            if (text && !GLUE_RE.test(text)) chunks.push({ text, start: from, end: i });
            from = null;
        }
    }
    return chunks;
}

/** 正文單位（Dot 第四輪第 1 組，正向契約）：正文由逐項結構化事項產生，
 *  一個事項恰好對應一個正文單位、一張卡。單位由伺服器獨立切分，不信任
 *  matters 宣告的範圍：固定標頭／欄位名除外，其餘以 ；;。換行，、 與
 *  非數字逗號為單位邊界；空白兩側皆為中文實質片段時也是邊界，連續空白
 *  （兩個空格、兩個 Tab、混合空白、全形空格）視為同一個分隔區間，不逐
 *  字元判（Dot 第五輪第 1 組）。單一事項的 bodyText 擴大涵蓋兩個單位
 *  （吞掉另一事項）即列缺口，字元全覆蓋不代表事項全覆蓋。事項內細節放
 *  卡欄位，正文一單位只寫一事項。 */
function bodyUnits(body, authorSeat) {
    if (!nonEmpty(body)) return [];
    const structural = new Array(body.length).fill(false);
    markStructural(body, (a, b) => {
        for (let i = Math.max(0, a); i < Math.min(body.length, b); i++) structural[i] = true;
    }, authorSeat);
    const cjk = t => (t.match(/[一-鿿]/g) || []).length;
    const units = []; let from = 0;
    const push = end => {
        let a = from, b = end;
        const substantive = i => !structural[i] && !GLUE_RE.test(body[i]);
        while (a < b && !substantive(a)) a++;
        while (b > a && !substantive(b - 1)) b--;
        if (a < b) units.push({ start: a, end: b, text: body.slice(a, b) });
    };
    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (/\s/.test(ch)) {
            // 連續空白整段是一個分隔區間：以區間兩側的實質片段判邊界
            let j = i + 1;
            while (j < body.length && /\s/.test(body[j])) j++;
            const before = (body.slice(0, i).match(/[^\s；;。\n，、,]+$/) || [''])[0];
            const after = (body.slice(j).match(/^[^\s；;。\n，、,]+/) || [''])[0];
            if (body.slice(i, j).includes('\n') || (cjk(before) >= 2 && cjk(after) >= 2)) {
                push(i); from = j;
            }
            i = j - 1;
            continue;
        }
        if ('；;。\n，、'.includes(ch)
            || (ch === ',' && !(/\d/.test(body[i - 1] || '') && /\d/.test(body[i + 1] || '')))) {
            push(i); from = i + 1;
        }
    }
    push(body.length);
    return units;
}
/** 由逐項事項產生正文：每事項 bodyText 是一個單位，依序以；連接。 */
function generatedBody(matters) {
    const list = (Array.isArray(matters) ? matters : [])
        .map(m => isObj(m) && nonEmpty(m.bodyText) ? m.bodyText.trim() : null).filter(Boolean);
    return list.length ? list.join('；') + '。' : '';
}

/** 正文子句：獨立檢查正文遺漏，不信任 matters 自行宣告。
 *  每個子句（；。換行，、, 分隔；數字間的逗號不切）都必須有事項關鍵字
 *  落在子句內，空格連寫的實質片段（3 個以上中文字）同樣逐段檢查，
 *  避免逗號／頓號／空格連寫繞過漏宣告；標題與固定欄位名除外。 */
function bodyClauses(body) {
    if (!nonEmpty(body)) return [];
    const parts = [];
    let from = 0;
    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        const digitComma = ch === ',' && /\d/.test(body[i - 1] || '') && /\d/.test(body[i + 1] || '');
        if ('；;。\n，、'.includes(ch) || (ch === ',' && !digitComma)) {
            parts.push({ raw: body.slice(from, i), offset: from });
            from = i + 1;
        }
    }
    parts.push({ raw: body.slice(from), offset: from });
    const clauses = [];
    for (const { raw, offset } of parts) {
        let text = raw.trim().replace(/^[-*•]\s*/, '');
        const start = offset + raw.indexOf(text);
        if (!text) continue;
        if (/^【每小時回報】/.test(text)) text = text.replace(/^【每小時回報】(?:\s*(?:\d{4}-\d{2}-\d{2}\s+)?\d{1,2}:\d{2})?(?:\s*[｜|]\s*在職總指揮\s*[：:]?\s*muse-\d+)?/, '').trim();
        if (!text) continue;
        if (/^Hank\s*交代(?:的)?事項\s*[：:]?$/.test(text)) continue;
        const ask = text.match(/^要問\s*Hank(?:\s*的問題)?\s*[：:]\s*(.*)$/);
        const clause = ask ? ask[1].trim() : text;
        if (!clause || /^(無|沒有|無問題)$/.test(clause)) continue;
        const clauseStart = ask ? start + text.indexOf(clause) : start;
        const segments = [...clause.matchAll(/\S+/g)];
        if (segments.length <= 1) {
            clauses.push({ text: clause, start: clauseStart, end: clauseStart + clause.length });
            continue;
        }
        for (const seg of segments) {
            // 空格片段：數字、單位、短尾巴不另列；實質片段逐段要宣告
            if ((seg[0].match(/[一-鿿]/g) || []).length < 3) continue;
            clauses.push({ text: seg[0], start: clauseStart + seg.index,
                end: clauseStart + seg.index + seg[0].length });
        }
    }
    return clauses;
}
// 指標只能讀正式資料算出的值；來源鍵固定，任意數字不算數。
const METRIC_SOURCES = ['tasks:total', 'tasks:open', 'attachments:total', 'decisions:open', 'alerts:human'];
const ATTACHMENT_MIME = {
    voice: /^audio\//, video: /^video\//, chart: /^image\//,
    document: /^(image\/|application\/pdf|text\/)/,
};
// 看板卡 1424 次要素材契約（Dot 退回必修 1）：封面、字幕、多素材、
// UI Before/After/目標圖、程式卡截圖都必須以宣告物件進契約——
// {attachmentId, taskId, version, sha256}（media 另帶 kind），由伺服器
// 以正式附件表核實歸屬、類型、版本（=快照版本且雜湊對上正式
// sha256）、有效性（未移除）與權限（no-permission 卡不得帶 payload
// 已在 validateReport 擋）。只給裸編號（舊 *AttachmentId 欄位）
// 未經核實，不得當正式成品，一律列缺口。
const ASSET_FIELDS = {
    cover: { types: ['video', 'post'], mime: /^image\//, label: '封面' },
    caption: { types: ['video'], mime: /^(text\/vtt|text\/plain|application\/x-subrip)/, label: '字幕' },
    screenshot: { types: ['task'], mime: /^image\//, label: '截圖' },
    before: { types: ['app', 'task', 'document', 'chart'], mime: /^image\//, label: 'Before 圖' },
    after: { types: ['app', 'task', 'document', 'chart'], mime: /^image\//, label: 'After 圖' },
    target: { types: ['app', 'task', 'document', 'chart'], mime: /^image\//, label: '目標圖' },
};
const LEGACY_ASSET_FIELDS = ['coverAttachmentId', 'captionAttachmentId',
    'screenshotAttachmentId', 'beforeAttachmentId', 'afterAttachmentId', 'targetAttachmentId'];
const MEDIA_MIME = { image: /^image\//, video: /^video\// };
const decisionIdOf = v => posInt(v) ? v
    : (typeof v === 'string' && /^decision-(\d+)$/.test(v) ? Number(v.slice(9)) : null);

/** 真正的產生入口：指揮官列 matters 與每條的卡，這裡算出唯一引用位置組報告。 */
function buildReport({ reportId, generatedAt, authorSeat, body, matters }) {
    const list = Array.isArray(matters) ? matters : [];
    // 正文由逐項結構化事項產生（未給正文時）；給了正文也照單位一對一核，
    // 不能用單一事項的 bodyText 擴大範圍吞掉另一事項。
    if (!nonEmpty(body)) body = generatedBody(list);
    return {
        schema: SCHEMA, reportId, generatedAt, authorSeat, body,
        matters: list.map(m => ({ matterId: m.matterId, keyword: m.keyword, occurrence: m.occurrence || 1,
            ...(nonEmpty(m.bodyText) ? { bodyText: m.bodyText } : {}),
            ...(m.bodyOccurrence ? { bodyOccurrence: m.bodyOccurrence } : {}) })),
        items: list.filter(m => isObj(m.card)).map(m => {
            const occ = m.occurrence || 1;
            const starts = nonEmpty(body) && nonEmpty(m.keyword) ? occurrences(body, m.keyword) : [];
            const start = starts[occ - 1];
            return { ...m.card, matterId: m.matterId, keyword: m.keyword,
                ...(nonEmpty(m.bodyText) ? { bodyText: m.bodyText } : {}),
                reference: { keyword: m.keyword, occurrence: occ,
                    start: start === undefined ? -1 : start,
                    end: start === undefined ? -1 : start + m.keyword.length } };
        }),
    };
}

function validateReport(report, ctx = {}) {
    const gaps = [];
    const fallbackOwner = isObj(report) && nonEmpty(report.authorSeat) ? report.authorSeat : 'muse-11';
    const gap = (cardId, field, reason, owner) => gaps.push({ cardId: cardId || null, field, reason, owner: nonEmpty(owner) ? owner : fallbackOwner });
    if (!isObj(report)) { gap(null, 'report', '回報不是物件'); return { ok: false, legacy: false, gaps }; }
    if (report.legacy === true) {
        if (ctx.allowLegacy === true && !report.items) return { ok: true, legacy: true, gaps: [] };
        gap(null, 'legacy', '新報告禁止走 legacy，舊報告只准讀取路徑', report.authorSeat);
        return { ok: false, legacy: false, gaps };
    }
    if (report.schema !== SCHEMA) gap(null, 'schema', `schema 必須是 ${SCHEMA}`, report.authorSeat);
    if (!nonEmpty(report.reportId)) gap(null, 'reportId', '缺穩定 report ID', report.authorSeat);
    if (!nonEmpty(report.generatedAt) || Number.isNaN(Date.parse(report.generatedAt))) gap(null, 'generatedAt', '缺有效產生時間', report.authorSeat);
    if (!nonEmpty(report.body)) gap(null, 'body', '缺正文', report.authorSeat);
    // 逐項覆蓋：matters 是正文有效事項清單，每條恰好一張卡
    const matters = Array.isArray(report.matters) ? report.matters : null;
    if (!matters || matters.length === 0) {
        gap(null, 'matters', '缺逐項有效事項清單（matters），無法證明每條都有卡', report.authorSeat);
    }
    const matterById = new Map();
    for (const m of matters || []) {
        if (!isObj(m) || !nonEmpty(m.matterId) || !nonEmpty(m.keyword) || !posInt(m.occurrence || 1)) {
            gap(null, 'matters', '有效事項缺 matterId／keyword／occurrence', report.authorSeat); continue;
        }
        if (matterById.has(m.matterId)) gap(null, 'matters', `matterId 重複：${m.matterId}`, report.authorSeat);
        matterById.set(m.matterId, m);
        if (nonEmpty(report.body) && occurrences(report.body, m.keyword).length < (m.occurrence || 1))
            gap(null, 'matters', `事項 ${m.matterId} 關鍵字第 ${m.occurrence || 1} 次出現不存在於正文`, report.authorSeat);
        if (!nonEmpty(m.bodyText))
            gap(null, 'matters.bodyText', `事項 ${m.matterId} 缺 bodyText 明確正文範圍，無法逐項對應`, report.authorSeat);
        else if (!m.bodyText.includes(m.keyword))
            gap(null, 'matters.bodyText', `事項 ${m.matterId} bodyText 不含關鍵字`, report.authorSeat);
        else if (nonEmpty(report.body) && !matterSpan(report.body, m))
            gap(null, 'matters.bodyText', `事項 ${m.matterId} bodyText 第 ${m.bodyOccurrence || 1} 次出現不存在於正文`, report.authorSeat);
        else if (nonEmpty(report.body)) {
            // 一對一連動（Dot 第五輪第 1 組）：事項宣告的關鍵字第 occurrence
            // 次出現必須落在自己 bodyText 的唯一正文範圍內；同詞 occurrence
            // 交換（甲事項指到乙段、乙事項指到甲段）在此擋下。
            const span = matterSpan(report.body, m);
            const at = occurrences(report.body, m.keyword)[(m.occurrence || 1) - 1];
            if (!span || at === undefined || at < span.start || at + m.keyword.length > span.end)
                gap(null, 'matters',
                    `事項 ${m.matterId} 關鍵字第 ${m.occurrence || 1} 次出現不在自己 bodyText 正文範圍內，引用與事項未一對一連動`,
                    report.authorSeat);
        }
    }
    // 正文遺漏獨立檢查：未被任一事項 bodyText 明確涵蓋的片段逐段列缺口
    for (const chunk of uncoveredChunks(report.body, [...matterById.values()], report.authorSeat))
        gap(null, 'matters', `正文片段未宣告事項、缺卡：「${chunk.text.slice(0, 60)}」`, report.authorSeat);
    // 事項與正文單位一對一（Dot 第四輪第 1 組）：獨立切分的每個單位恰好
    // 一個事項、每個事項恰好一個單位、範圍不重疊且依正文順序。單一事項
    // bodyText 填整句涵蓋兩單位＝吞掉另一事項，逐單位列缺口。
    if (nonEmpty(report.body) && matterById.size) {
        const units = bodyUnits(report.body, report.authorSeat);
        const spans = [...matterById.values()].map(m => ({ m, span: matterSpan(report.body, m) }));
        const intersects = (span, u) => span && span.start < u.end && u.start < span.end;
        for (const { m, span } of spans) {
            if (!span) continue;
            const hit = units.filter(u => intersects(span, u));
            if (hit.length !== 1)
                gap(null, 'matters.bodyText',
                    `事項 ${m.matterId} 涵蓋 ${hit.length} 個正文單位，須一事項一單位逐項宣告、一對一對卡（不得吞掉另一事項）`,
                    report.authorSeat);
        }
        for (const u of units) {
            const hit = spans.filter(({ span }) => intersects(span, u));
            if (hit.length !== 1)
                gap(null, 'matters',
                    `正文單位未逐項宣告一對一事項、缺卡：「${u.text.slice(0, 60)}」`, report.authorSeat);
        }
        let prevEnd = -1;
        for (const { m, span } of spans) {
            if (!span) continue;
            if (span.start < prevEnd)
                gap(null, 'matters.bodyText',
                    `事項 ${m.matterId} 正文範圍與前一事項重疊或順序不符產生順序`, report.authorSeat);
            prevEnd = Math.max(prevEnd, span.end);
        }
    }
    if (!Array.isArray(report.items) || report.items.length === 0) {
        gap(null, 'items', '新報告缺結構化智慧卡資料，不可冒充已交付', report.authorSeat);
        for (const m of matterById.values()) gap(null, 'items', `事項 ${m.matterId} 缺卡`, report.authorSeat);
        return { ok: false, legacy: false, gaps };
    }
    const seenCards = new Set(), covered = new Map(), seenRefs = new Set();
    for (const item of report.items) {
        const id = isObj(item) && nonEmpty(item.cardId) ? item.cardId : null;
        if (!isObj(item)) { gap(null, 'items', '智慧卡不是物件', report.authorSeat); continue; }
        for (const f of REQUIRED) if (item[f] === undefined || item[f] === null || item[f] === '') gap(id, f, `缺欄位 ${f}`, item.owner);
        if (id) { if (seenCards.has(id)) gap(id, 'cardId', 'card ID 重複', item.owner); seenCards.add(id); }
        for (const f of ['cardId', 'matterId', 'keyword', 'owner', 'reviewer', 'doneThisHour', 'remaining', 'nextStep'])
            if (item[f] !== undefined && !nonEmpty(item[f])) gap(id, f, `${f} 必須是非空字串`, item.owner);
        if (item.judgement !== undefined && (!isObj(item.judgement) || !nonEmpty(item.judgement.reason)))
            gap(id, 'judgement', 'judgement 必須帶非空 reason', item.owner);
        if (!TYPES.includes(item.type)) gap(id, 'type', `未知型別 ${item.type}`, item.owner);
        // 覆蓋與唯一引用
        const matter = nonEmpty(item.matterId) ? matterById.get(item.matterId) : null;
        if (nonEmpty(item.matterId) && matters && !matter) gap(id, 'matterId', `卡對不到任何有效事項：${item.matterId}`, item.owner);
        if (matter) {
            if (covered.has(item.matterId)) gap(id, 'matterId', `事項 ${item.matterId} 有兩張卡，引用不唯一`, item.owner);
            covered.set(item.matterId, id);
            if (item.keyword !== matter.keyword) gap(id, 'keyword', '卡關鍵字與事項關鍵字不一致', item.owner);
        }
        const ref = item.reference;
        if (isObj(ref) && nonEmpty(report.body) && nonEmpty(item.keyword)) {
            const starts = occurrences(report.body, item.keyword);
            const occ = ref.occurrence;
            if (!posInt(occ) || starts[occ - 1] === undefined || ref.start !== starts[occ - 1]
                || ref.end !== starts[occ - 1] + item.keyword.length || ref.keyword !== item.keyword)
                gap(id, 'reference', '引用位置（occurrence/start/end）對不到正文唯一位置', item.owner);
            else {
                const key = `${ref.start}:${ref.end}`;
                if (seenRefs.has(key)) gap(id, 'reference', '兩張卡引用正文同一位置', item.owner);
                seenRefs.add(key);
                // 每張卡的 reference.start/end 必須確實落在自己事項的唯一
                // 正文範圍（bodyText span）內；同詞 occurrence 交換使甲卡
                // 引用乙段、乙卡引用甲段時，位置雖對得到正文仍擋下。
                const span = matter ? matterSpan(report.body, matter) : null;
                if (matter && (!span || ref.start < span.start || ref.end > span.end))
                    gap(id, 'reference',
                        `引用位置不在自己事項 ${matter.matterId} 的唯一正文範圍內，卡與事項未一對一連動`,
                        item.owner);
            }
            if (matter && occ !== (matter.occurrence || 1)) gap(id, 'reference', '引用次序與事項宣告不一致', item.owner);
        } else if (item.reference !== undefined) gap(id, 'reference', 'reference 必須是物件', item.owner);
        if (nonEmpty(item.keyword) && /^\d+$/.test(item.keyword.trim()))
            gap(id, 'keyword', '關鍵字是裸數字，不得把一般數字猜成任務卡', item.owner);
        // 實體：型別對應、來源 ID 型別、正式來源核實（自稱 verified 不夠）
        const e = item.entity;
        if (isObj(e)) {
            if (!nonEmpty(e.kind)) gap(id, 'entity', '缺實體類別', item.owner);
            else if (TYPES.includes(item.type) && !ENTITY_KINDS[item.type].includes(e.kind))
                gap(id, 'entity', `${item.type} 卡實體類別 ${e.kind} 不對應`, item.owner);
            if (['board-task', 'attachment'].includes(e.kind) && !posInt(e.sourceId))
                gap(id, 'entity.sourceId', '來源 ID 必須是正整數', item.owner);
            if (e.kind === 'decision' && !decisionIdOf(e.sourceId))
                gap(id, 'entity.sourceId', '裁決來源 ID 必須是正整數或 decision-<編號>', item.owner);
            if (!['board-task', 'attachment', 'decision'].includes(e.kind) && !nonEmpty(e.sourceId))
                gap(id, 'entity.sourceId', '來源 ID 必須是非空字串', item.owner);
            if (e.kind === 'attachment' && !posInt(e.taskId))
                gap(id, 'entity.taskId', '附件實體必須宣告歸屬看板卡 taskId 供正式來源核對', item.owner);
            if (e.verified !== true) gap(id, 'entity.verified', '實體未經驗證，不得連動', item.owner);
            if (!ctx.resolveEntity) gap(id, 'entity', '實體未經正式來源核實（無 resolver），不假裝驗過', item.owner);
            else if (nonEmpty(e.kind) && e.sourceId !== undefined && !ctx.resolveEntity(e))
                gap(id, 'entity', `無效引用：${e.kind}/${e.sourceId} 查無、無權限或無正式來源`, item.owner);
            if (item.type === 'metric' && e.kind === 'board-task' && /^\d+$/.test(String(item.keyword || '').trim()))
                gap(id, 'entity', '一般數字誤連任務卡', item.owner);
        } else if (item.entity !== undefined) gap(id, 'entity', 'entity 必須是物件', item.owner);
        const s = item.snapshot;
        if (isObj(s)) {
            if (!nonEmpty(s.at) || Number.isNaN(Date.parse(s.at))) gap(id, 'snapshot.at', '缺資料快照時間', item.owner);
            if (!nonEmpty(s.version)) gap(id, 'snapshot.version', '快照版本必須是非空字串', item.owner);
        } else if (item.snapshot !== undefined) gap(id, 'snapshot', 'snapshot 必須是物件', item.owner);
        if (typeof item.needsHankDecision !== 'boolean' && item.needsHankDecision !== undefined)
            gap(id, 'needsHankDecision', '必須是布林', item.owner);
        if (['decision', 'alert'].includes(item.type) && item.needsHankDecision !== true)
            gap(id, 'needsHankDecision', '待裁決卡必須標 needsHankDecision=true', item.owner);
        const perm = item.permission;
        let state = 'ok';
        if (isObj(perm)) {
            if (!SCOPES.includes(perm.scope)) gap(id, 'permission.scope', `未知權限範圍 ${perm.scope}`, item.owner);
            state = perm.state || 'ok';
            if (!STATES.includes(state)) gap(id, 'permission.state', `未知狀態 ${state}`, item.owner);
        } else if (item.permission !== undefined) gap(id, 'permission', 'permission 必須是物件', item.owner);
        if (state !== 'ok') {
            if (item.payload !== undefined) gap(id, 'payload', `${state} 卡不得帶 payload`, item.owner);
            if (Array.isArray(item.evidence) && item.evidence.length) gap(id, 'evidence', `${state} 卡不得帶證據附件`, item.owner);
        }
        if (state === 'no-data' && !nonEmpty(item.noDataReason))
            gap(id, 'noDataReason', '無資料卡必須寫明尚未提供的原因', item.owner);
        if (state === 'ok') {
            const need = PAYLOAD_REQUIRED[item.type] || [];
            if (!isObj(item.payload)) gap(id, 'payload', `${item.type} 卡缺 payload`, item.owner);
            else {
                for (const f of need) {
                    const v = item.payload[f];
                    if (v === undefined || v === null || v === '') { gap(id, `payload.${f}`, `缺 ${f}`, item.owner); continue; }
                    if (f === 'attachmentId' && !posInt(v)) gap(id, 'payload.attachmentId', '附件編號必須是正整數', item.owner);
                    else if (f === 'durationSec' && !(typeof v === 'number' && Number.isFinite(v) && v > 0)) gap(id, 'payload.durationSec', '時長必須是正數', item.owner);
                    else if (f === 'listened' && typeof v !== 'boolean') gap(id, 'payload.listened', 'listened 必須是布林', item.owner);
                    else if (f === 'value' && !(typeof v === 'number' && Number.isFinite(v))) gap(id, 'payload.value', 'value 必須是有限數字', item.owner);
                    else if (f === 'options' && !(Array.isArray(v) && v.length >= 2 && v.every(nonEmpty) && new Set(v).size === v.length))
                        gap(id, 'payload.options', '待裁決至少要有兩個不同的真選項', item.owner);
                    else if (f === 'decisionId' && !decisionIdOf(v)) gap(id, 'payload.decisionId', '裁決編號必須是正整數或 decision-<編號>', item.owner);
                    else if (!['attachmentId', 'durationSec', 'listened', 'value', 'options', 'decisionId'].includes(f) && !nonEmpty(v))
                        gap(id, `payload.${f}`, `${f} 必須是非空字串`, item.owner);
                }
                // 來源與 payload 必須是同一個實體
                if (isObj(e) && e.kind === 'attachment' && item.payload.attachmentId !== undefined
                    && item.payload.attachmentId !== e.sourceId)
                    gap(id, 'payload.attachmentId', '來源附件與 payload 附件不一致', item.owner);
                if (isObj(e) && e.kind === 'alert' && item.payload.alertId !== undefined
                    && item.payload.alertId !== e.sourceId)
                    gap(id, 'payload.alertId', '來源警示與 payload 警示不一致', item.owner);
                if (item.type === 'decision' && item.payload.decisionId !== undefined
                    && decisionIdOf(item.payload.decisionId) !== decisionIdOf(isObj(e) ? e.sourceId : null))
                    gap(id, 'payload.decisionId', '來源裁決與 payload 裁決不一致', item.owner);
                if (item.type === 'metric') {
                    if (!METRIC_SOURCES.includes(item.payload.source))
                        gap(id, 'payload.source', `指標來源必須是正式資料來源鍵（${METRIC_SOURCES.join('／')}），自填來源不算數`, item.owner);
                    else if (!ctx.metricValue)
                        gap(id, 'payload.value', '指標未經正式資料核實', item.owner);
                    else {
                        const actual = ctx.metricValue(item.payload.source);
                        if (actual === null || actual === undefined)
                            gap(id, 'payload.value', `指標來源 ${item.payload.source} 讀不到正式資料`, item.owner);
                        else if (item.payload.value !== actual)
                            gap(id, 'payload.value', `指標數字與正式資料不符：宣稱 ${item.payload.value}、正式資料 ${actual}（${item.payload.source}）`, item.owner);
                    }
                }
                if (isObj(s) && nonEmpty(s.version) && nonEmpty(item.payload.version) && item.payload.version !== s.version)
                    gap(id, 'payload.version', `錯版：payload 版本 ${item.payload.version} 與快照版本 ${s.version} 不一致`, item.owner);
                if (posInt(item.payload.attachmentId)) {
                    const info = ctx.attachmentInfo ? ctx.attachmentInfo(item.payload.attachmentId) : null;
                    if (!ctx.attachmentInfo && !ctx.attachmentExists)
                        gap(id, 'payload.attachmentId', '附件未經正式來源核實', item.owner);
                    else if (ctx.attachmentInfo && !info)
                        gap(id, 'payload.attachmentId', `附件 ${item.payload.attachmentId} 未交或查無`, item.owner);
                    else if (!ctx.attachmentInfo && !ctx.attachmentExists(item.payload.attachmentId))
                        gap(id, 'payload.attachmentId', `附件 ${item.payload.attachmentId} 未交或查無`, item.owner);
                    if (info) {
                        const mimeRe = ATTACHMENT_MIME[item.type];
                        if (mimeRe && !mimeRe.test(info.mime || ''))
                            gap(id, 'payload.attachmentId', `附件實際類型 ${info.mime || '未知'} 與 ${item.type} 卡不符`, item.owner);
                        if (isObj(e) && posInt(e.taskId) && Number(info.task_id) !== e.taskId)
                            gap(id, 'payload.attachmentId', `附件歸屬看板卡 ${info.task_id} 與宣告 ${e.taskId} 不一致`, item.owner);
                        if (info.version !== undefined && info.version !== null
                            && String(info.version) !== String(isObj(s) ? s.version : ''))
                            gap(id, 'payload.version', `附件實際版本 ${info.version} 與快照版本 ${isObj(s) ? s.version : ''} 不一致`, item.owner);
                        const claimedHash = item.payload.sha256 || item.payload.hash;
                        // 附件表沒有 version 欄位：版本宣稱要有正式依據——
                        // 正式版本欄位對得上，或雜湊與正式 sha256 對得上；
                        // 兩者皆無（如自填 invented-v9）列缺口，不假裝驗過。
                        if (nonEmpty(item.payload.version)
                            && (info.version === undefined || info.version === null)
                            && !(claimedHash && info.sha256
                                && String(claimedHash).toLowerCase() === String(info.sha256).toLowerCase()))
                            gap(id, 'payload.version', `附件版本 ${item.payload.version} 無正式版本依據可核（附件表無版本欄位、雜湊未對上正式 sha256）`, item.owner);
                        if (claimedHash !== undefined && (!info.sha256 || String(claimedHash).toLowerCase() !== String(info.sha256).toLowerCase()))
                            gap(id, 'payload.sha256', '附件雜湊與正式來源不符或正式來源無雜湊可核，自填雜湊不算數', item.owner);
                        // snapshot.version 直接檢查所有附件型別（Dot 第三輪第 3 組）：
                        // 不以選填 payload.version 為觸發；語音等 payload 無 version／
                        // hash 時，自填 snapshot.version（如 invented-v9）同樣要有
                        // 正式依據——正式版本欄位對得上，或 payload／同附件證據的
                        // 雜湊對上正式 sha256。payload.version 與 snapshot 相同時
                        // 已由上面的 payload.version 缺口涵蓋，不重複列。
                        if ((ATTACHMENT_MIME[item.type] || (isObj(e) && e.kind === 'attachment'))
                            && isObj(s) && nonEmpty(s.version)
                            && !(nonEmpty(item.payload.version) && item.payload.version === s.version)) {
                            const evidenceHash = (Array.isArray(item.evidence) ? item.evidence : [])
                                .filter(ev => isObj(ev) && ev.kind === 'attachment'
                                    && ev.id === item.payload.attachmentId
                                    && (!nonEmpty(ev.version) || ev.version === s.version))
                                .map(ev => ev.sha256 || ev.hash).find(Boolean);
                            const hashBasis = [claimedHash, evidenceHash].some(h => h && info.sha256
                                && String(h).toLowerCase() === String(info.sha256).toLowerCase());
                            const versionBasis = info.version !== undefined && info.version !== null
                                && String(info.version) === String(s.version);
                            if (!hashBasis && !versionBasis)
                                gap(id, 'snapshot.version', `附件快照版本 ${s.version} 無正式版本依據可核（附件表無版本欄位、雜湊未對上正式 sha256）`, item.owner);
                        }
                        if (info.removed_at) gap(id, 'payload.attachmentId', '附件已過期移除，不得當已交付', item.owner);
                    }
                }
                // 次要素材（看板卡 1424）：封面/字幕/多素材/UI 前後圖/截圖
                // 逐件經正式附件表核實歸屬、類型、版本、有效性；裸編號
                // 舊欄位未核實不得當正式成品。
                const declaredTaskId = (isObj(e) && posInt(e.taskId)) ? e.taskId
                    : (isObj(e) && e.kind === 'board-task' && posInt(e.sourceId)) ? e.sourceId
                    : posInt(item.payload.taskId) ? item.payload.taskId : null;
                const checkAsset = (field, asset, mimeRe, label) => {
                    if (!isObj(asset) || !posInt(asset.attachmentId)) {
                        gap(id, `payload.${field}`, `${label}必須以宣告物件 {attachmentId, taskId, version, sha256} 進契約，裸編號未經核實不得當正式成品`, item.owner);
                        return;
                    }
                    if (!posInt(asset.taskId) || !declaredTaskId || asset.taskId !== declaredTaskId)
                        gap(id, `payload.${field}.taskId`, `${label}歸屬宣告 ${asset.taskId} 與卡宣告歸屬 ${declaredTaskId} 不一致或未宣告`, item.owner);
                    if (!nonEmpty(asset.version) || !isObj(s) || asset.version !== s.version)
                        gap(id, `payload.${field}.version`, `錯版：${label}版本 ${asset.version} 與快照版本 ${isObj(s) ? s.version : ''} 不一致`, item.owner);
                    if (!nonEmpty(asset.sha256))
                        gap(id, `payload.${field}.sha256`, `${label}缺 sha256，版本無正式依據可核`, item.owner);
                    if (!ctx.attachmentInfo) {
                        gap(id, `payload.${field}`, `${label}未經正式來源核實`, item.owner);
                        return;
                    }
                    const info = ctx.attachmentInfo(asset.attachmentId);
                    if (!info) {
                        gap(id, `payload.${field}`, `${label}附件 ${asset.attachmentId} 未交或查無（缺件）`, item.owner);
                        return;
                    }
                    if (mimeRe && !mimeRe.test(info.mime || ''))
                        gap(id, `payload.${field}`, `${label}附件實際類型 ${info.mime || '未知'} 不符`, item.owner);
                    if (Number(info.task_id) !== asset.taskId)
                        gap(id, `payload.${field}.taskId`, `${label}附件實際歸屬看板卡 ${info.task_id} 與宣告 ${asset.taskId} 不一致`, item.owner);
                    if (nonEmpty(asset.sha256) && (!info.sha256
                        || String(asset.sha256).toLowerCase() !== String(info.sha256).toLowerCase()))
                        gap(id, `payload.${field}.sha256`, `${label}雜湊與正式來源不符或正式來源無雜湊可核`, item.owner);
                    if (info.removed_at)
                        gap(id, `payload.${field}`, `${label}附件已過期移除，不得當正式成品`, item.owner);
                };
                for (const f of LEGACY_ASSET_FIELDS)
                    if (item.payload[f] !== undefined)
                        gap(id, `payload.${f}`, `舊欄位 ${f} 裸編號未納入資料契約核實，改用宣告物件欄位`, item.owner);
                for (const [f, spec] of Object.entries(ASSET_FIELDS)) {
                    if (item.payload[f] === undefined) continue;
                    if (!spec.types.includes(item.type))
                        gap(id, `payload.${f}`, `${spec.label}欄位不適用 ${item.type} 卡`, item.owner);
                    else checkAsset(f, item.payload[f], spec.mime, spec.label);
                }
                if (item.payload.media !== undefined) {
                    if (item.type !== 'post')
                        gap(id, 'payload.media', '多素材欄位只適用貼文卡', item.owner);
                    else if (!Array.isArray(item.payload.media)
                        || item.payload.media.length < 1 || item.payload.media.length > 10)
                        gap(id, 'payload.media', '貼文多素材必須是 1–10 件陣列', item.owner);
                    else item.payload.media.forEach((m, i) => {
                        if (!isObj(m) || !MEDIA_MIME[m.kind])
                            gap(id, `payload.media[${i}].kind`, '素材 kind 必須是 image 或 video', item.owner);
                        else checkAsset(`media[${i}]`, m, MEDIA_MIME[m.kind], `貼文素材${i + 1}`);
                    });
                }
                if (item.payload.uiFormal !== undefined) {
                    if (typeof item.payload.uiFormal !== 'boolean')
                        gap(id, 'payload.uiFormal', 'uiFormal 必須是布林', item.owner);
                    else if (item.payload.uiFormal === true
                        && (item.payload.before === undefined || item.payload.after === undefined))
                        gap(id, 'payload.uiFormal', '宣稱正式結果必須同時附經核實的 Before 與 After 圖', item.owner);
                }
            }
        }
        if (Array.isArray(item.evidence)) {
            for (const ev of item.evidence) {
                if (!isObj(ev) || !nonEmpty(ev.kind)) { gap(id, 'evidence', '證據缺 kind', item.owner); continue; }
                if (ev.kind === 'attachment') {
                    if (!posInt(ev.id)) gap(id, 'evidence.id', '附件證據編號必須是正整數', item.owner);
                    else if (!ctx.attachmentInfo && !ctx.attachmentExists) gap(id, 'evidence.id', '附件未經正式來源核實', item.owner);
                    else if (ctx.attachmentInfo && !ctx.attachmentInfo(ev.id)) gap(id, 'evidence.id', `附件 ${ev.id} 未交或查無`, item.owner);
                    else if (!ctx.attachmentInfo && !ctx.attachmentExists(ev.id)) gap(id, 'evidence.id', `附件 ${ev.id} 未交或查無`, item.owner);
                    else if (ctx.attachmentInfo) {
                        const info = ctx.attachmentInfo(ev.id);
                        const claimedHash = ev.sha256 || ev.hash;
                        if (claimedHash !== undefined && (!info.sha256 || String(claimedHash).toLowerCase() !== String(info.sha256).toLowerCase()))
                            gap(id, 'evidence.sha256', '證據附件雜湊與正式來源不符或無雜湊可核', item.owner);
                        if (info.version !== undefined && info.version !== null && ev.version !== undefined
                            && String(info.version) !== String(ev.version))
                            gap(id, 'evidence.version', `證據附件實際版本 ${info.version} 與宣告 ${ev.version} 不一致`, item.owner);
                        if (nonEmpty(ev.version) && (info.version === undefined || info.version === null)
                            && !(claimedHash && info.sha256
                                && String(claimedHash).toLowerCase() === String(info.sha256).toLowerCase()))
                            gap(id, 'evidence.version', `證據附件版本 ${ev.version} 無正式版本依據可核（附件表無版本欄位、雜湊未對上正式 sha256）`, item.owner);
                        if (info.removed_at) gap(id, 'evidence.id', '證據附件已過期移除', item.owner);
                    }
                    if (ev.version !== undefined && !nonEmpty(ev.version)) gap(id, 'evidence.version', '證據版本必須是非空字串', item.owner);
                    else if (isObj(s) && nonEmpty(s.version) && nonEmpty(ev.version) && ev.version !== s.version)
                        gap(id, 'evidence.version', `錯版：證據版本 ${ev.version} 與快照版本 ${s.version} 不一致`, item.owner);
                }
                if (ev.url && SECRET_RE.test(String(ev.url))) gap(id, 'evidence.url', '證據網址帶秘密參數，不得出送', item.owner);
            }
        } else if (item.evidence !== undefined) gap(id, 'evidence', 'evidence 必須是陣列', item.owner);
    }
    for (const m of matterById.values())
        if (!covered.has(m.matterId)) gap(null, 'items', `事項 ${m.matterId}（${m.keyword}）缺卡`, report.authorSeat);
    return { ok: gaps.length === 0, legacy: false, gaps };
}

function freezeReport(report) {
    const walk = v => { if (v && typeof v === 'object') { Object.values(v).forEach(walk); Object.freeze(v); } return v; };
    return walk(structuredClone(report));
}
function withCurrentState(report, currentByCardId) {
    const next = structuredClone(report);
    for (const item of next.items || []) {
        const cur = currentByCardId && currentByCardId[item.cardId];
        item.currentState = cur ? { ...cur }
            : { fetchedAt: null, status: 'unknown', source: null, reason: 'no-live-source' };
    }
    return next;
}
/** 缺件／未驗證報告（Mac 審查 2026-12-31，取代 Dot 第四輪整份占位）：
 *  正文精簡回報照舊、原文照存，歷史快照同樣保留原文，讀取時才依身分遮。
 *  1) missing（沒附智慧卡）：正文照原樣存、照原樣給所有人看，跟上線前一樣，
 *     只是沒有卡可以連動，另標 smartCardsMissing「這份沒有智慧卡」。
 *  2) unverified（有附卡但驗證讀不到資料庫）：原文存下來，Hank 本人看得到
 *     原文、不顯示未驗證的卡（items 一律空）；其他人只遮事項標 hank-only
 *     的那幾段，其餘照看，分不出範圍才整份遮（見 filterGapReport）。
 *  穩定 ID（同小時同內容同 ID 重送冪等、跨小時新 ID）、時間、逐項事項與
 *  缺口清單寫入歷史可追蹤；state 明示 missing／unverified，不冒充已交付。
 *  source 是送出者附的報告（unverified 時）：只留事項的範圍與權限標記
 *  （matterId／keyword／bodyText／permission），未驗證卡的 payload 不存。
 *  source 未給、或未通過不依賴資料庫的結構及權限一致性檢查
 *  （structuralScopeOk：全正文一對一範圍、scope 合法、卡與事項無矛盾）
 *  時 state=unverified 表示範圍不明（scopeUnknown），非 Hank 讀取整份遮，
 *  原文仍保存供 Hank 本人恢復；不能信任未驗證輸入自稱的權限範圍
 *  （matters 漏掉私密項、空陣列、事項與卡 scope 矛盾、未知 scope
 *  都不能讓非授權讀者讀到私密正文，Dot 2026-12-31 複審第 1 項）。 */
const GAP_PLACEHOLDER_BODY = '（智慧卡未驗證，內容不顯示）';
/** 固定安全占位常數（Mac 定版 2026-12-31）：章對不上時所有讀者一律
 *  回這一份，不從壞掉的報告抄任何東西（reportId／時間／席位／項目數
 *  都不抄；席位與時間用資料列外層欄位）。回傳複本，常數本身凍結。 */
const UNVERIFIED_PLACEHOLDER = Object.freeze({
    schema: SCHEMA, state: 'unverified', permissionUnverified: true,
    body: GAP_PLACEHOLDER_BODY, matters: Object.freeze([]), items: Object.freeze([]),
    gaps: Object.freeze([Object.freeze({ cardId: null, field: null,
        reason: '智慧卡未驗證，內容不顯示', owner: null })]),
});
const unverifiedPlaceholder = () => structuredClone(UNVERIFIED_PLACEHOLDER);
/** 不依賴資料庫的結構及權限一致性檢查：確認 matters 與 items 一對一、
 *  每個事項恰好涵蓋一個正文單位且全正文無未宣告片段、每張卡的
 *  permission scope/state 合法、事項與卡的 permission 無矛盾。
 *  全部成立才准 unverified 部分遮蔽；任一不成立範圍視為不明。
 *  items 未給（已存的缺口報告）時以 matters 自身的 permission 為準，
 *  但 matters 仍須逐項有合法 permission 與明確 bodyText 範圍。 */
function structuralScopeOk(body, authorSeat, matters, items) {
    if (!nonEmpty(body) || !Array.isArray(matters) || matters.length === 0) return false;
    if (items !== undefined && (!Array.isArray(items) || items.length !== matters.length)) return false;
    const matterById = new Map();
    for (const m of matters) {
        if (!isObj(m) || !nonEmpty(m.matterId) || !nonEmpty(m.keyword)
            || !posInt(m.occurrence || 1) || matterById.has(m.matterId)) return false;
        if (!nonEmpty(m.bodyText) || !m.bodyText.includes(m.keyword)) return false;
        const span = matterSpan(body, m);
        if (!span) return false;
        const at = occurrences(body, m.keyword)[(m.occurrence || 1) - 1];
        if (at === undefined || at < span.start || at + m.keyword.length > span.end) return false;
        matterById.set(m.matterId, m);
    }
    const units = bodyUnits(body, authorSeat);
    if (units.length !== matters.length) return false;
    if (uncoveredChunks(body, matters, authorSeat).length) return false;
    let prevEnd = -1;
    for (const m of matters) {
        const span = matterSpan(body, m);
        if (span.start < prevEnd) return false;
        prevEnd = Math.max(prevEnd, span.end);
        const hit = units.filter(u => span.start < u.end && u.start < span.end);
        if (hit.length !== 1) return false;
    }
    for (const u of units) {
        const hit = matters.filter(m => {
            const span = matterSpan(body, m);
            return span.start < u.end && u.start < span.end;
        });
        if (hit.length !== 1) return false;
    }
    // 正向契約（Dot 2026-12-31 複審）：permission 必須恰好是
    // {scope, state?} 且值在已知集合內；多出巢狀欄位、錯型或未知值
    // 一律結構不可信，不靠收集程式猜錯型。
    const permOk = perm => isObj(perm)
        && Object.keys(perm).every(k => k === 'scope' || k === 'state')
        && SCOPES.includes(perm.scope)
        && (perm.state === undefined || STATES.includes(perm.state));
    if (items === undefined)
        return matters.every(m => permOk(m.permission));
    const seenCards = new Set(), covered = new Set();
    for (const item of items) {
        if (!isObj(item) || !nonEmpty(item.cardId) || seenCards.has(item.cardId)) return false;
        seenCards.add(item.cardId);
        const matter = matterById.get(item.matterId);
        if (!matter || covered.has(item.matterId)) return false;
        covered.add(item.matterId);
        if (item.keyword !== matter.keyword) return false;
        if (nonEmpty(item.bodyText) && item.bodyText !== matter.bodyText) return false;
        if (!permOk(item.permission)) return false;
        if (matter.permission !== undefined
            && (!permOk(matter.permission)
                || matter.permission.scope !== item.permission.scope
                || (matter.permission.state || 'ok') !== (item.permission.state || 'ok')))
            return false;
        const ref = item.reference;
        if (!isObj(ref) || ref.keyword !== item.keyword
            || ref.occurrence !== (matter.occurrence || 1)) return false;
        const start = occurrences(body, item.keyword)[ref.occurrence - 1];
        const span = matterSpan(body, matter);
        if (start === undefined || ref.start !== start
            || ref.end !== start + item.keyword.length
            || ref.start < span.start || ref.end > span.end) return false;
    }
    return covered.size === matters.length;
}
/** 一組權限宣告取最嚴格者：任一 hank-only／未知 scope 照 hank-only，
 *  任一 no-permission／未知 state 照 no-permission（結構失敗時不能
 *  確認允許就拒絕）；permission 錯型寫成字串 'no-permission'／
 *  'hank-only' 同樣是明確拒絕宣告，不因錯型丟失。 */
const permToken = v => typeof v === 'string' ? v.trim().toLowerCase() : null;
function strictestPermission(declared) {
    const list = (Array.isArray(declared) ? declared : [])
        .filter(p => isObj(p) || typeof p === 'string');
    if (!list.length) return undefined;
    return {
        scope: list.some(p => ['hank-only', 'no-permission'].includes(permToken(p))
            || (typeof p === 'string' && !SCOPES.includes(permToken(p))
                && !STATES.includes(permToken(p)))
            || (isObj(p) && (permToken(p.scope) === 'hank-only'
                || !SCOPES.includes(permToken(p.scope)))))
            ? 'hank-only' : list.some(p => isObj(p) && permToken(p.scope) === 'hub'
                || permToken(p) === 'hub') ? 'hub' : 'public',
        state: list.some(p => permToken(p) === 'no-permission'
            || (isObj(p) && (permToken(p.state) === 'no-permission'
                || !STATES.includes(permToken(p.state) || 'ok'))))
            ? 'no-permission' : list.some(p => isObj(p) && permToken(p.state) === 'no-data')
                ? 'no-data' : 'ok',
    };
}
/** 已驗證識別資料的正向格式（Dot 2026-12-31 複審）：占位與遮蔽輸出
 *  只回固定安全欄位及符合已知格式的識別資料，未驗證自由文字（就算
 *  長得像編號）不直接沿用輸入。 */
const safeSeat = (v, fallback = 'muse-11') =>
    typeof v === 'string' && /^muse-\d{1,3}$/.test(v) ? v : fallback;
const safeGapReportId = v =>
    typeof v === 'string' && /^gap-[0-9a-f]{24}$/.test(v) ? v : null;
const safeId = v => typeof v === 'string'
    && /^[a-z0-9][a-z0-9._:-]{0,63}$/.test(v) ? v : null;
const safeGeneratedAt = v => typeof v === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/.test(v)
    && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null;
const safeGapField = v => typeof v === 'string'
    && /^[A-Za-z][A-Za-z0-9.]{0,63}$/.test(v) ? v : null;
/** 收集所有宣告位置的權限（共同規則，Dot 2026-12-31 複審）：報告層、
 *  matters 物件或陣列、items、巢狀欄位、permission 物件／字串／陣列、
 *  直接寫在物件上的 state／scope，任一處宣告 no-permission 都算拒絕
 *  宣告，不因錯型、位置或後來 hub 宣告被忽略或覆蓋。accountedPaths
 *  是可定位的正式宣告位置（matters[i].permission／items[i].permission）；
 *  拒絕宣告出現在其他位置＝結構不可信、範圍不可定位。 */
function collectPermissionDeclarations(value) {
    const found = [], seen = new WeakSet();
    let malformed = false;
    const declValid = x => (isObj(x)
        && Object.keys(x).every(k => k === 'scope' || k === 'state')
        && SCOPES.includes(permToken(x.scope))
        && (x.state === undefined || STATES.includes(permToken(x.state))))
        || (typeof x === 'string'
            && (SCOPES.includes(permToken(x)) || STATES.includes(permToken(x))));
    // 正向契約：全深度走訪、不跳過任何巢狀位置。permission 物件裡再
    // 藏一層、state／scope 值是物件、陣列裡的宣告，全部照樣收集；
    // permission 值不符合嚴格格式就標 malformed（結構不可信）。
    const walk = (v, path) => {
        if (typeof v === 'string') {
            const t = permToken(v);
            if (t === 'no-permission' || t === 'hank-only')
                found.push({ permission: t, path });
            return;
        }
        if (!v || typeof v !== 'object' || seen.has(v)) return;
        seen.add(v);
        if (Array.isArray(v)) { v.forEach((x, i) => walk(x, path + '[' + i + ']')); return; }
        if (permToken(v.state) === 'no-permission'
            || permToken(v.scope) === 'no-permission')
            found.push({ permission: { scope: 'hank-only', state: 'no-permission' }, path });
        for (const [k, x] of Object.entries(v)) {
            if (k === 'permission') {
                if (!declValid(x)) malformed = true;
                if (isObj(x) || typeof x === 'string')
                    found.push({ permission: x, path: path + '.permission' });
                else if (x !== undefined && x !== null) malformed = true;
            }
            walk(x, path + '.' + k);
        }
    };
    walk(value, '$');
    found.malformed = malformed;
    return found;
}
const isRefusalDecl = p => {
    const s = strictestPermission([p]);
    return !!(s && s.state === 'no-permission');
};
const isHankOnlyDecl = p => {
    const s = strictestPermission([p]);
    return !!(s && s.scope === 'hank-only' && s.state !== 'no-permission');
};
function refusalInfo(value) {
    const decls = collectPermissionDeclarations(value);
    const accounted = /^\$\.(matters|items)\[\d+\]\.permission(\.(state|scope))?$/;
    return {
        any: decls.some(d => isRefusalDecl(d.permission)),
        extra: decls.some(d => isRefusalDecl(d.permission) && !accounted.test(d.path)),
        hankOnlyExtra: decls.some(d => isHankOnlyDecl(d.permission)
            && !accounted.test(d.path)),
        malformed: decls.malformed === true,
        strict: strictestPermission(decls.map(d => d.permission)),
    };
}
function gapMatters(holder, body, source) {
    const owner = nonEmpty(holder) ? holder : 'muse-11';
    // items 錯型成單一物件也讀它的權限宣告，不因錯型丟失拒絕標記。
    const itemsList = isObj(source)
        ? (Array.isArray(source.items) ? source.items
            : isObj(source.items) ? [source.items] : []) : [];
    let list;
    if (isObj(source) && Array.isArray(source.matters)) {
        const permByMatter = new Map();
        for (const item of itemsList)
            if (isObj(item) && nonEmpty(item.matterId) && item.permission !== undefined)
                // 同 matterId 多個宣告取最嚴格，不可被後來 hub 覆蓋
                permByMatter.set(item.matterId,
                    strictestPermission([permByMatter.get(item.matterId), item.permission]));
        const declaredMatters = source.matters.filter(isObj);
        list = declaredMatters.map((m, i) => {
            // 事項與卡的權限標記取較嚴格者存：任一標 hank-only／
            // no-permission／未知 scope，存下的事項就照受限標記，
            // 不讓事項自稱 hub 蓋掉卡的 hank-only（矛盾另由
            // structuralScopeOk 判範圍不明、非 Hank 整份遮）。
            const perm = strictestPermission([m.permission, permByMatter.get(m.matterId)]);
            return { matterId: nonEmpty(m.matterId) ? m.matterId : 'gap-matter-' + (i + 1),
                keyword: nonEmpty(m.keyword) ? m.keyword : '（未驗證）',
                occurrence: posInt(m.occurrence) ? m.occurrence : 1,
                ...(nonEmpty(m.bodyText) ? { bodyText: m.bodyText } : {}),
                ...(posInt(m.bodyOccurrence) ? { bodyOccurrence: m.bodyOccurrence } : {}),
                owner: nonEmpty(m.owner) ? m.owner : owner,
                ...(perm ? { permission: perm } : {}) };
        });
        // matters 漏掉的卡也留一筆事項紀錄（範圍與權限標記），讓
        // no-permission 段落對 Hank 也遮得掉、缺口可追蹤；範圍是否
        // 可信另由 structuralScopeOk 判，漏項一律範圍不明。
        const declaredIds = new Set(declaredMatters.map(m => m.matterId));
        const orphans = new Map();
        for (const item of itemsList) {
            if (!isObj(item) || declaredIds.has(item.matterId)) continue;
            const id = nonEmpty(item.matterId) ? item.matterId : 'gap-matter-orphan';
            const prev = orphans.get(id);
            // 同 matterId 孤兒卡多個宣告同樣取最嚴格，順序不影響結果
            orphans.set(id, { matterId: id,
                keyword: prev && prev.keyword !== '（未驗證）' ? prev.keyword
                    : nonEmpty(item.keyword) ? item.keyword : '（未驗證）',
                occurrence: prev ? prev.occurrence
                    : isObj(item.reference) && posInt(item.reference.occurrence)
                        ? item.reference.occurrence : 1,
                ...((prev && prev.bodyText) || nonEmpty(item.bodyText)
                    ? { bodyText: (prev && prev.bodyText) || item.bodyText } : {}),
                owner: nonEmpty(item.owner) ? item.owner : owner,
                permission: strictestPermission(
                    [prev && prev.permission, item.permission]) });
        }
        for (const orphan of orphans.values()) {
            if (!orphan.permission) delete orphan.permission;
            list.push(orphan);
        }
    } else {
        // matters 整個缺欄或錯型（null／字串／物件／數字）走備援分支：
        // 正文單位逐項留紀錄，權限標記在下方統一補回，不丟失。
        list = bodyUnits(body, holder).map((u, i) => ({
            matterId: 'gap-matter-' + (i + 1), keyword: '（未驗證）', occurrence: 1, owner }));
    }
    // 所有結構失敗分支保留最嚴格拒絕權限（Dot 2026-12-31 最後一項）：
    // 輸入任何一處（matters／items／報告層）宣告 no-permission 或
    // hank-only、但存下的事項沒有對應標記時，補一筆無 bodyText 的
    // 受限事項紀錄。讀取時該段定位不到範圍就整份遮（filterGapReport），
    // 原文仍照存；Hank 本人也不能因 matters 缺欄讀到禁止所有角色的正文。
    const refusal = isObj(source) ? refusalInfo(source) : { any: false, extra: false };
    const strict = refusal.strict;
    if (strict) {
        const refusalMissing = strict.state === 'no-permission'
            && (refusal.extra
                || !list.some(m => isObj(m.permission) && m.permission.state === 'no-permission'));
        const hankOnlyMissing = strict.scope === 'hank-only'
            && !list.some(m => isObj(m.permission) && m.permission.scope === 'hank-only');
        if (refusalMissing || hankOnlyMissing)
            list.push({ matterId: 'gap-matter-refusal', keyword: '（未驗證）',
                occurrence: 1, owner, permission: strict });
    }
    return list;
}
function gapReport(holder, body, gaps, state = 'missing', now = Date.now(), source) {
    const owner = nonEmpty(holder) ? holder : 'muse-11';
    const list = (Array.isArray(gaps) ? gaps : []).map(g => ({
        cardId: isObj(g) ? g.cardId || null : null,
        field: isObj(g) ? g.field || null : null,
        reason: isObj(g) && nonEmpty(g.reason) ? g.reason
            : state === 'unverified' ? '智慧卡驗證無法完成' : '這份沒有智慧卡',
        owner: isObj(g) && nonEmpty(g.owner) ? g.owner : owner }));
    const matters = gapMatters(holder, body, source);
    const hourBucket = Math.floor(now / 3600000);
    const id = 'gap-' + hashOf({ holder, body, state, gaps: list, matters, hourBucket }).slice(0, 24);
    return { schema: SCHEMA, reportId: id, generatedAt: new Date(now).toISOString(),
        authorSeat: holder, body, matters, items: [], state, gaps: list,
        ...(state === 'missing' ? { smartCardsMissing: true } : {}),
        ...(state === 'unverified' ? { permissionUnverified: true,
            // 結構完整且拒絕宣告都在可定位位置才准部分遮蔽；任一層
            // 額外 no-permission（報告層、matters 錯型物件、巢狀欄位）
            // 視為結構不可信，讀取全角色安全占位（原文照存歷史）。
            ...(() => { const r = isObj(source) ? refusalInfo(source) : null;
                return r && !r.extra && !r.hankOnlyExtra && !r.malformed
                    && structuralScopeOk(body, holder, source.matters, source.items)
                    ? {} : { scopeUnknown: true }; })() } : {}) };
}
/** 缺件／未驗證報告讀取過濾（Mac 審查第 1、2、3 點）：missing 正文照原樣
 *  給所有人；unverified Hank 本人看原文（未驗證卡不顯示），其他人只遮
 *  hank-only 事項段落、其餘照看，範圍分不出（scopeUnknown、事項缺權限
 *  標記、受限段落定位不到）才整份遮。no-permission 事項對所有角色遮。
 *  舊版已存占位正文的報告原文已不在，只能照存的樣子回。 */
function filterGapReport(report, actor, reader) {
    if (report.state === 'missing') {
        // missing 正式形狀不帶權限宣告；帶受限宣告即形狀竄改，整包占位
        // （與 filterForActor 同一閘門，直接呼叫也不繞過）。
        const refusal = refusalInfo(report);
        if (refusal.any || refusal.hankOnlyExtra || refusal.malformed
            || (refusal.strict && refusal.strict.scope === 'hank-only')
            || (Array.isArray(report.items) && report.items.length > 0))
            return unverifiedPlaceholder();
        // 正文照原樣給所有人（Mac 第 1 點），但輸出照白名單：額外欄位
        // 與未驗證自由文字中繼資料不沿用輸入（正向契約）。
        const body = typeof report.body === 'string' ? report.body : '';
        return { schema: SCHEMA, reportId: safeGapReportId(report.reportId),
            generatedAt: safeGeneratedAt(report.generatedAt),
            authorSeat: safeSeat(report.authorSeat, null), body,
            matters: (Array.isArray(report.matters) ? report.matters.filter(isObj) : [])
                .map((m, i) => ({ matterId: safeId(m.matterId) || 'gap-matter-' + (i + 1),
                    keyword: nonEmpty(m.keyword) && body.includes(m.keyword)
                        ? m.keyword : '（未驗證）',
                    occurrence: posInt(m.occurrence) ? m.occurrence : 1,
                    ...(nonEmpty(m.bodyText) && body.includes(m.bodyText)
                        ? { bodyText: m.bodyText } : {}),
                    owner: safeSeat(m.owner) })),
            items: [], state: 'missing',
            gaps: (Array.isArray(report.gaps) ? report.gaps : []).map(g => ({
                cardId: null, field: isObj(g) ? safeGapField(g.field) : null,
                reason: '這份沒有智慧卡',
                owner: safeSeat(isObj(g) ? g.owner : null) })),
            smartCardsMissing: true };
    }
    // Hank 本人：actor hank，或管理員登入且帳號編號在伺服器設定
    // HUB_OWNER_USER_IDS 名單內（Mac 身分判定；reader 由 commander
    // 伺服器端算好）。admin 角色本身不足以證明是 Hank。
    const privileged = isPrivilegedReader(actor, reader);
    const matters = Array.isArray(report.matters) ? report.matters.filter(isObj) : [];
    // 正文有實質單位但 matters 為空：宣告被拿掉、形狀不可信，所有
    // 讀者整包占位（原文照存歷史），不因沒有受限宣告就照原樣給。
    if (!matters.length && typeof report.body === 'string'
        && bodyUnits(report.body, report.authorSeat).length > 0)
        return unverifiedPlaceholder();
    const legacyItems = Array.isArray(report.items) ? report.items.filter(isObj)
        : isObj(report.items) ? [report.items] : [];
    // 同 matterId 多個宣告取最嚴格，不可被後來 hub 覆蓋，也不能用
    // 一張已遮抵銷另一張未遮。
    const permByMatter = new Map();
    for (const item of legacyItems)
        if (nonEmpty(item.matterId) && item.permission !== undefined)
            permByMatter.set(item.matterId, strictestPermission(
                [permByMatter.get(item.matterId), item.permission]));
    const permOfMatter = m => strictestPermission(
        [m.permission, permByMatter.get(m.matterId)]);
    const ownerOf = m => safeSeat(m.owner, safeSeat(report.authorSeat));
    const cleanGaps = () => (Array.isArray(report.gaps) ? report.gaps : []).map(g => ({
        cardId: null, field: isObj(g) ? safeGapField(g.field) : null,
        reason: '智慧卡未驗證，內容不顯示',
        owner: safeSeat(isObj(g) ? g.owner : null, safeSeat(report.authorSeat)) }));
    // 整包安全占位：固定常數，不抄報告任何欄位（Mac 定版）。
    const wholePlaceholder = unverifiedPlaceholder;
    const restricted = matters.filter(m => {
        const perm = permOfMatter(m);
        return !isObj(perm) ? !privileged
            : perm.state === 'no-permission'
                || (!privileged && perm.scope === 'hank-only');
    });
    // 讀取時再驗結構一致性（已存報告也一樣）。
    const scopeKnown = report.scopeUnknown !== true
        && structuralScopeOk(report.body, report.authorSeat, matters,
            legacyItems.length ? legacyItems : undefined);
    // 共同規則（Dot 2026-12-31 複審）：結構不可信且任一層（報告層、
    // matters 物件或陣列、items、permission 物件或字串等所有宣告位置）
    // 存在 no-permission，所有讀者一律安全占位；拒絕宣告在可定位位置
    // 之外（extra）同樣不可信。結構完整且可定位才按事項遮段。
    const refusal = refusalInfo(report);
    if (refusal.any && (!scopeKnown || refusal.extra || refusal.malformed))
        return wholePlaceholder();
    if (!privileged && (!scopeKnown || refusal.hankOnlyExtra || refusal.malformed))
        return wholePlaceholder();
    // 白名單輸出：未驗證卡不顯示，額外欄位不外流。
    const baseOut = body => ({
        schema: SCHEMA,
        reportId: safeGapReportId(report.reportId),
        generatedAt: safeGeneratedAt(report.generatedAt),
        authorSeat: safeSeat(report.authorSeat, null),
        body,
        matters: matters.map((m, i) => restricted.includes(m)
            ? { matterId: 'gap-matter-' + (i + 1), keyword: '（無權限）',
                occurrence: posInt(m.occurrence) ? m.occurrence : 1, owner: ownerOf(m),
                permission: { scope: permOfMatter(m).scope, state: 'no-permission' } }
            : { matterId: safeId(m.matterId) || 'gap-matter-' + (i + 1),
                keyword: nonEmpty(m.keyword) && report.body.includes(m.keyword)
                    ? m.keyword : '（未驗證）',
                occurrence: posInt(m.occurrence) ? m.occurrence : 1,
                ...(nonEmpty(m.bodyText) && report.body.includes(m.bodyText)
                    ? { bodyText: m.bodyText } : {}),
                ...(posInt(m.bodyOccurrence) ? { bodyOccurrence: m.bodyOccurrence } : {}),
                owner: ownerOf(m),
                ...(permOfMatter(m) ? { permission: permOfMatter(m) } : {}) }),
        items: [], state: 'unverified', gaps: cleanGaps(),
        permissionUnverified: true,
        ...(report.scopeUnknown === true ? { scopeUnknown: true } : {}) });
    if (!restricted.length) return baseOut(report.body);
    const spans = [], tokens = new Set();
    for (const m of restricted) {
        const span = matterSpan(report.body, m);
        if (!span) return wholePlaceholder(); // 受限段分不出範圍：整份遮，不猜
        spans.push(span);
        if (nonEmpty(m.keyword)) tokens.add(m.keyword.trim());
        if (nonEmpty(m.bodyText)) tokens.add(m.bodyText.trim());
    }
    let body = report.body;
    for (const span of spans.sort((a, b) => b.start - a.start))
        body = body.slice(0, span.start) + '（無權限）' + body.slice(span.end);
    for (const t of [...tokens].sort((a, b) => b.length - a.length))
        if (t) body = body.split(t).join('（無權限）');
    return baseOut(body);
}
const gapPlaceholder = filterGapReport;

const crypto = require('crypto');
const HISTORY_TABLE = 'aihankapps_hub_commander_hourly_smart_history';
const REFUSAL_TABLE = 'aihankapps_hub_commander_hourly_smart_refusals';
const DB_SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${HISTORY_TABLE} (
        report_id TEXT PRIMARY KEY, holder TEXT NOT NULL,
        generated_at TIMESTAMPTZ NOT NULL, body TEXT NOT NULL,
        report JSONB NOT NULL, report_hash TEXT NOT NULL,
        smart_cards_sha TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS ${REFUSAL_TABLE} (
        hash TEXT PRIMARY KEY, holder TEXT NOT NULL,
        refused_at TIMESTAMPTZ NOT NULL, passed_at TIMESTAMPTZ)`,
    `ALTER TABLE aihankapps_hub_commander_hourly
        ADD COLUMN IF NOT EXISTS report_id TEXT,
        ADD COLUMN IF NOT EXISTS smart_cards JSONB,
        ADD COLUMN IF NOT EXISTS smart_cards_sha TEXT`,
    `ALTER TABLE ${HISTORY_TABLE}
        ADD COLUMN IF NOT EXISTS smart_cards_sha TEXT`,
];
const RETRY_MS = 30 * 60000;
/** 鍵順序無關的正規化序列化＋深度比較（Dot 第三輪第 2 組）：PostgreSQL
 *  JSONB 回讀會重排物件鍵順序，JSON.stringify 直接比較會誤判 conflict。 */
function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (isObj(value)) return Object.fromEntries(Object.keys(value).sort()
        .map(k => [k, canonical(value[k])]));
    return value;
}
const deepEqual = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const hashOf = value => crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
/** 寫入蓋章／讀取認章（Mac 定版 2026-12-31）：報告通過完整驗證
 *  （或缺件／未驗證由伺服器自己產生）後，伺服器對實際要存的那份
 *  JSON 用 hashOf 算章存進 smart_cards_sha（每小時表與歷史表都存）；
 *  章只由伺服器算，送來的內容帶什麼都不採用。讀取重算相同才進
 *  既有權限過濾；沒有章、章不同（空白／錯值／大小寫不同都算不同）、
 *  JSON 不是物件，一律固定占位常數，不再寫第二套形狀判斷。 */
const stampOf = report => hashOf(report);
const stampMatches = (report, sha) => isObj(report)
    && typeof sha === 'string' && sha === stampOf(report);

/** 正式裁決選項格式：TEXT 欄位，JSON 陣列字串或普通文字分隔清單。 */
function parseDecisionOptions(value) {
    if (Array.isArray(value))
        return value.length && value.every(nonEmpty) ? value.map(v => v.trim()) : null;
    if (!nonEmpty(value)) return null;
    const text = value.trim();
    if (text.startsWith('[')) {
        try {
            const parsed = JSON.parse(text);
            return Array.isArray(parsed) && parsed.length && parsed.every(nonEmpty)
                ? parsed.map(v => v.trim()) : null;
        } catch (_) { return null; }
    }
    const parts = text.split(/[\n、／\/；;|]+/).map(v => v.trim()).filter(Boolean);
    return parts.length ? parts : null;
}

/** 正式來源核實：board-task 查任務表、attachment 查附件表（類型／歸屬／雜湊）、
 *  decision 查裁決表（status=open）、alert 查警示 notes（state=human 才算待處理，
 *  普通 note 不算）；指標由正式資料計數；其餘 kind 無正式來源一律不通過。 */
async function checkReport(pool, report) {
    const items = isObj(report) && Array.isArray(report.items) ? report.items : [];
    const taskIds = new Set(), attachmentIds = new Set(), alertIds = new Set(), decisionIds = new Set();
    let needMetric = false;
    for (const item of items) {
        if (!isObj(item)) continue;
        const e = item.entity;
        if (isObj(e) && e.kind === 'board-task' && posInt(e.sourceId)) taskIds.add(e.sourceId);
        if (isObj(e) && e.kind === 'attachment' && posInt(e.sourceId)) attachmentIds.add(e.sourceId);
        if (isObj(e) && e.kind === 'alert' && nonEmpty(e.sourceId)) alertIds.add(e.sourceId);
        if (isObj(e) && e.kind === 'decision' && decisionIdOf(e.sourceId)) decisionIds.add(decisionIdOf(e.sourceId));
        if (isObj(item.payload) && posInt(item.payload.attachmentId)) attachmentIds.add(item.payload.attachmentId);
        // 次要素材（看板卡 1424）一併查正式附件表核實
        if (isObj(item.payload)) {
            for (const f of Object.keys(ASSET_FIELDS))
                if (isObj(item.payload[f]) && posInt(item.payload[f].attachmentId))
                    attachmentIds.add(item.payload[f].attachmentId);
            for (const m of Array.isArray(item.payload.media) ? item.payload.media : [])
                if (isObj(m) && posInt(m.attachmentId)) attachmentIds.add(m.attachmentId);
        }
        if (item.type === 'metric') needMetric = true;
        for (const ev of Array.isArray(item.evidence) ? item.evidence : [])
            if (isObj(ev) && ev.kind === 'attachment' && posInt(ev.id)) attachmentIds.add(ev.id);
    }
    let knownTasks = new Set(), attachments = new Map(), knownAlerts = new Set(), decisions = new Map(), metrics = {};
    try {
        if (taskIds.size) knownTasks = new Set((await pool.query(
            'SELECT id, status FROM aihankapps_hub_tasks WHERE id = ANY($1::bigint[])', [[...taskIds]]))
            .rows.map(r => Number(r.id)));
        if (attachmentIds.size) attachments = new Map((await pool.query(
            'SELECT id, task_id, filename, mime, size, sha256, removed_at FROM aihankapps_hub_task_attachments WHERE id = ANY($1::bigint[])', [[...attachmentIds]]))
            .rows.map(r => [Number(r.id), r]));
        if (alertIds.size) knownAlerts = new Set((await pool.query(
            "SELECT ref, state FROM aihankapps_hub_notes WHERE ref = ANY($1::text[]) AND state = 'human'", [[...alertIds]]))
            .rows.filter(r => r.state === 'human').map(r => r.ref));
        if (decisionIds.size) decisions = new Map((await pool.query(
            'SELECT id, task_id, title, question, options, status FROM aihankapps_hub_decisions WHERE id = ANY($1::bigint[])', [[...decisionIds]]))
            .rows.map(r => [Number(r.id), r]));
        if (needMetric) {
            const count = async sql => Number((await pool.query(sql)).rows[0].n);
            metrics = {
                'tasks:total': await count('SELECT COUNT(*)::int AS n FROM aihankapps_hub_tasks'),
                'tasks:open': await count("SELECT COUNT(*)::int AS n FROM aihankapps_hub_tasks WHERE status NOT IN ('accepted','cancelled')"),
                'attachments:total': await count('SELECT COUNT(*)::int AS n FROM aihankapps_hub_task_attachments'),
                'decisions:open': await count("SELECT COUNT(*)::int AS n FROM aihankapps_hub_decisions WHERE status = 'open'"),
                'alerts:human': await count("SELECT COUNT(*)::int AS n FROM aihankapps_hub_notes WHERE state = 'human'"),
            };
        }
    } catch (err) {
        return { ok: false, unavailable: true, gaps: [{ cardId: null, field: 'entity',
            reason: '實體驗證讀不到資料庫，未驗證不假裝通過', owner: report && nonEmpty(report.authorSeat) ? report.authorSeat : 'muse-11' }] };
    }
    const checked = validateReport(report, {
        resolveEntity: e => e.kind === 'board-task' ? knownTasks.has(e.sourceId)
            : e.kind === 'attachment' ? attachments.has(e.sourceId)
            : e.kind === 'alert' ? knownAlerts.has(e.sourceId)
            : e.kind === 'decision' ? (decisions.has(decisionIdOf(e.sourceId))
                && decisions.get(decisionIdOf(e.sourceId)).status === 'open') : false,
        attachmentInfo: id => attachments.get(id) || null,
        metricValue: source => metrics[source],
    });
    // 裁決內容與正式來源逐字對：問題與選項自填不算數
    for (const item of items) {
        if (!isObj(item) || item.type !== 'decision' || !isObj(item.payload)) continue;
        const row = decisions.get(decisionIdOf(item.payload.decisionId));
        if (!row) continue;
        const owner = nonEmpty(item.owner) ? item.owner : (nonEmpty(report.authorSeat) ? report.authorSeat : 'muse-11');
        if (!nonEmpty(row.question) || item.payload.question !== row.question)
            checked.gaps.push({ cardId: item.cardId || null, field: 'payload.question',
                reason: '裁決問題與正式來源不一致或正式來源讀不到問題', owner });
        // 正式 options 是可空 TEXT：JSON 陣列字串或普通文字（以／、換行等分隔）。
        // 讀不到／解析不出選項就列缺口，不接受自填假選項。
        const rowOptions = parseDecisionOptions(row.options);
        if (!rowOptions)
            checked.gaps.push({ cardId: item.cardId || null, field: 'payload.options',
                reason: '正式裁決選項讀不到或無法解析，自填選項不算數', owner });
        else if (JSON.stringify(rowOptions) !== JSON.stringify(item.payload.options))
            checked.gaps.push({ cardId: item.cardId || null, field: 'payload.options',
                reason: '裁決選項與正式來源不一致', owner });
    }
    checked.ok = checked.gaps.length === 0;
    return checked;
}

/** 沒附智慧卡：先退一次列缺口；30 分鐘內同一份再送正文照存照看＋標記沒有智慧卡，不冒充交付。 */
async function checkMissing(pool, holder, body, now = Date.now()) {
    const hash = hashOf({ holder, body });
    const gaps = [{ cardId: null, field: 'smartCards',
        reason: '每小時回報要同時附結構化智慧卡（schema ' + SCHEMA + '）：matters 逐項列有效事項、每條一張卡、關鍵字引用位置唯一。',
        owner: nonEmpty(holder) ? holder : 'muse-11' }];
    try {
        const row = (await pool.query(
            `SELECT refused_at, passed_at FROM ${REFUSAL_TABLE} WHERE hash = $1`, [hash])).rows[0];
        if (row && !row.passed_at && now - new Date(row.refused_at).getTime() <= RETRY_MS) {
            await pool.query(`UPDATE ${REFUSAL_TABLE} SET passed_at = $2 WHERE hash = $1`,
                [hash, new Date(now)]);
            return { note: '這份回報沒附結構化智慧卡，第一次已退回列缺口；同一份再送正文照存照看、標記這份沒有智慧卡，不冒充已交付，下次請附 smartCards。',
                gapReport: gapReport(holder, body, gaps, 'missing', now) };
        }
        await pool.query(`INSERT INTO ${REFUSAL_TABLE} (hash, holder, refused_at) VALUES ($1, $2, $3)
            ON CONFLICT (hash) DO UPDATE SET refused_at = EXCLUDED.refused_at, passed_at = NULL`,
            [hash, holder, new Date(now)]);
    } catch (err) {
        // 這份本來就沒附卡、沒有任何 hank-only 宣告：照 missing 存，
        // 正文照原樣給所有人看並標這份沒有智慧卡，不因缺件檢查讀不到
        // 資料庫就把正文遮掉（Mac 審查第 1 點）。
        return { note: '智慧卡缺件檢查讀不到資料庫，正文照存照看、標記這份沒有智慧卡，未假裝驗過。',
            gapReport: gapReport(holder, body, gaps, 'missing', now) };
    }
    return { detail: { reason: 'smart_cards_required', field: 'smartCards', gaps } };
}

async function saveHistory(pool, holder, report) {
    const frozen = freezeReport(report);
    const hash = hashOf(frozen);
    const inserted = (await pool.query(
        `INSERT INTO ${HISTORY_TABLE} (report_id, holder, generated_at, body, report, report_hash, smart_cards_sha)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7) ON CONFLICT (report_id) DO NOTHING
         RETURNING report_id`,
        [frozen.reportId, holder, new Date(frozen.generatedAt), frozen.body,
            JSON.stringify(frozen), hash, hash])).rows[0];
    if (inserted) return { saved: true, hash, sha: hash };
    const existing = (await pool.query(
        `SELECT report_hash, report, smart_cards_sha FROM ${HISTORY_TABLE} WHERE report_id = $1`, [frozen.reportId])).rows[0];
    const prev = existing && existing.report;
    // 冪等重送沿用原本那份和原本的章。舊列沒有章就是沒通過寫入
    // 完整驗證的證明：不替舊快照補章（Dot 2026-12-31 複審），維持
    // 無章，讀取照「無章一律不信任」回固定占位；要變成已驗證只能
    // 以新 reportId 重新走完整寫入驗證。
    const reuseSha = () => (existing && existing.smart_cards_sha) || null;
    if (existing && existing.report_hash === hash)
        return { saved: false, idempotent: true, hash, sha: reuseSha(), report: prev || frozen };
    // 同次重送冪等、沿用原歷史快照：鍵順序無關深度比較（JSONB 回讀重排鍵
    // 順序不算不同內容）；同小時缺口報告只有 generatedAt 不同同樣冪等，
    // 跨小時 ID 已不同，各寫一筆歷史。
    if (prev && deepEqual(prev, frozen))
        return { saved: false, idempotent: true, hash, sha: reuseSha(), report: prev };
    if (prev && frozen.state && prev.state === frozen.state && prev.body === frozen.body
        && deepEqual(prev.gaps, frozen.gaps) && deepEqual(prev.matters, frozen.matters))
        return { saved: false, idempotent: true, hash, sha: reuseSha(), report: prev };
    return { saved: false, conflict: true, hash };
}
async function getHistory(pool, reportId) {
    const row = (await pool.query(
        `SELECT report, smart_cards_sha FROM ${HISTORY_TABLE} WHERE report_id = $1`, [reportId])).rows[0];
    return row ? { report: row.report, sha: row.smart_cards_sha || null } : null;
}

/** 歷史＋目前欄位同一交易寫入：任一步失敗整批回滾，不留半套。 */
async function saveHourly(pool, { holder, body, now, report, storedCards }) {
    const client = pool.connect ? await pool.connect() : null;
    const q = client ? client.query.bind(client) : pool.query.bind(pool);
    try {
        if (client) await q('BEGIN');
        // 缺口報告也寫歷史（穩定 ID 可追蹤），不冒充已交付
        const histReport = report || (isObj(storedCards) && storedCards.state ? storedCards : null);
        let sha = null;
        if (histReport) {
            const history = await saveHistory({ query: q }, holder, histReport);
            if (history.conflict) {
                if (client) await q('ROLLBACK');
                return { conflict: true };
            }
            // 同次重送沿用原歷史快照（含原 generatedAt）與原本的章，
            // 不以新時間戳或新章覆寫。
            if (history.idempotent && history.report) storedCards = history.report;
            sha = history.sha || null;
        }
        // 蓋章對象是實際要存的那份 JSON；沒寫歷史的存法（本次新產生、
        // 已通過寫入驗證）同樣伺服器算章。寫了歷史卻沒章＝沿用的是
        // 無章舊快照，不得在這裡補蓋，維持無章讀占位。
        if (!histReport && !sha && isObj(storedCards)) sha = stampOf(storedCards);
        // Mac 審查第 1、3 點：missing／unverified 目前欄位與歷史都保留原文，
        // 讀取時才依身分遮（filterGapReport），原文不因沒附卡或驗證失敗消失。
        const effectiveBody = body;
        const saved = (await q(`INSERT INTO aihankapps_hub_commander_hourly (id, holder, body, updated_at, report_id, smart_cards, smart_cards_sha)
            VALUES (1, $1, $2, $3, $4, $5::jsonb, $6) ON CONFLICT (id) DO UPDATE
            SET holder = EXCLUDED.holder, body = EXCLUDED.body, updated_at = EXCLUDED.updated_at,
                report_id = EXCLUDED.report_id, smart_cards = EXCLUDED.smart_cards,
                smart_cards_sha = EXCLUDED.smart_cards_sha
            RETURNING holder, body, updated_at, report_id, smart_cards, smart_cards_sha`,
            [holder, effectiveBody, new Date(now), histReport ? histReport.reportId : null,
                storedCards ? JSON.stringify(storedCards) : null,
                storedCards ? sha : null])).rows[0];
        if (client) await q('COMMIT');
        return { saved, sha: storedCards ? sha : null };
    } catch (err) {
        if (client) { try { await q('ROLLBACK'); } catch (_) { /* 原錯誤優先 */ } }
        throw err;
    } finally { if (client && client.release) client.release(); }
}

/** 失權過濾（Dot 複審第 4 組）：hank-only 卡對非 Hank 只留安全占位；
 *  no-permission 卡對所有角色（hank／console／admin 也一樣）只留安全占位，
 *  不得因角色回復私密內容或即時狀態。整個事項、正文受限子句與外層引用
 *  （matters／gaps）照讀者實際權限過濾：正文含受限關鍵字或私密字串的
 *  子句整段遮蔽，只遮關鍵字會讓同子句的細節外流。不信任送出者填的
 *  scope 內容欄位（doneThisHour／evidence／payload／currentState 全不外流）。 */
function filterForActor(report, actor, currentPermissions, reader, sha) {
    // 讀取只認章（Mac 定版）：重算與 smart_cards_sha 相同才進既有
    // 權限過濾；沒有章、章不同、JSON 不是物件，一律固定占位常數。
    // smart_cards 欄位是空的（舊回報）由呼叫端照舊顯示，不進這裡。
    if (!stampMatches(report, sha)) return unverifiedPlaceholder();
    if (!Array.isArray(report.items)) return unverifiedPlaceholder();
    // 缺件／未驗證：missing 正文照看；unverified Hank 看原文、其他人遮
    // hank-only 段落（Mac 審查第 1、2 點，filterGapReport）。
    if (report.state === 'missing' || report.state === 'unverified')
        return filterGapReport(report, actor, reader);
    // Hank 本人：actor hank，或管理員登入且帳號編號在伺服器設定
    // HUB_OWNER_USER_IDS 名單內（Mac 2026-12-31 身分判定；正式站
    // 管理員不只一個，admin 角色本身、chatAuthor 顯示名稱都不算
    // 本人證明）。名單空白／讀不到／格式不對、通行碼登入、拿不到
    // 帳號編號，一律照非 Hank 遮蔽，不以身分推測放行。讀取當下以
    // 目前權限（currentPermissions 覆寫）為準，不只相信儲存當時的
    // scope/state；permission 缺失或不合法照受限處理。
    const privileged = isPrivilegedReader(actor, reader);
    const permOf = item => {
        const cur = currentPermissions && item && currentPermissions[item.cardId];
        return isObj(cur) ? { ...(isObj(item.permission) ? item.permission : {}), ...cur }
            : (isObj(item) ? item.permission : null);
    };
    const restrictedOf = item => {
        if (!isObj(item)) return false;
        const perm = permOf(item);
        if (!isObj(perm) || !SCOPES.includes(perm.scope)
            || !STATES.includes(perm.state || 'ok'))
            return !privileged || (isObj(perm) && perm.state === 'no-permission');
        return perm.state === 'no-permission'
            || (!privileged && perm.scope === 'hank-only');
    };
    if (!report.items.some(restrictedOf)) return report;
    const next = structuredClone(report);
    // 正向契約：有受限卡時頂層只留已知欄位，中繼資料只回已驗證格式，
    // 未驗證自由文字不沿用輸入。
    for (const k of Object.keys(next))
        if (!['schema', 'reportId', 'generatedAt', 'authorSeat', 'body',
            'matters', 'items', 'gaps', 'state', 'permissionUnverified',
            'smartCardsMissing', 'scopeUnknown'].includes(k)) delete next[k];
    next.schema = SCHEMA;
    next.reportId = safeId(next.reportId);
    next.generatedAt = safeGeneratedAt(next.generatedAt);
    next.authorSeat = safeSeat(next.authorSeat, null);
    // 中繼資料只回固定安全值（muse-37 未解釋 2）：已驗證報告無 state，
    // 缺口旗標只認布林 true，未驗證自由文字不沿用輸入。
    delete next.state;
    for (const k of ['permissionUnverified', 'smartCardsMissing', 'scopeUnknown'])
        if (next[k] !== true) delete next[k];
    const sensitive = new Set();
    const collect = (v, skip = []) => {
        if (typeof v === 'string') { if (v.trim().length >= 4) sensitive.add(v.trim()); }
        else if (Array.isArray(v)) v.forEach(x => collect(x, skip));
        else if (isObj(v)) for (const [k, x] of Object.entries(v)) if (!skip.includes(k)) collect(x, skip);
    };
    const restrictedIds = new Set(), restrictedMatters = new Set();
    for (const item of next.items) {
        if (!restrictedOf(item)) continue;
        restrictedIds.add(item.cardId); restrictedMatters.add(item.matterId);
        if (nonEmpty(item.keyword)) sensitive.add(item.keyword.trim());
        collect(item.doneThisHour); collect(item.judgement);
        collect(item.remaining); collect(item.nextStep);
        collect(item.payload, ['platform', 'status', 'version', 'source', 'unit']);
        collect(item.evidence, ['kind', 'version']);
        if (isObj(item.currentState)) collect(item.currentState.status);
        if (isObj(item.entity) && typeof item.entity.sourceId === 'string') collect(item.entity.sourceId);
    }
    const tokens = [...sensitive].sort((a, b) => b.length - a.length);
    if (nonEmpty(next.body)) {
        // 以事項明確 bodyText 範圍整段遮蔽；舊報告無 bodyText 時以關鍵字
        // 出現位置到下一個事項起點為範圍，不靠比對已知私密字串猜細節。
        const matterById = new Map((next.matters || []).map(m => [m.matterId, m]));
        const starts = [];
        for (const m of next.matters || []) {
            const span = matterSpan(next.body, m);
            if (span) starts.push(span.start);
            else if (nonEmpty(m.keyword)) {
                const at = occurrences(next.body, m.keyword)[(m.occurrence || 1) - 1];
                if (at !== undefined) starts.push(at);
            }
        }
        const spans = [];
        for (const item of next.items) {
            if (!restrictedOf(item)) continue;
            const matter = matterById.get(item.matterId);
            let span = matter ? matterSpan(next.body, matter) : null;
            if (!span && nonEmpty(item.bodyText)) span = matterSpan(next.body, item);
            if (!span && nonEmpty(item.keyword)) {
                const at = occurrences(next.body, item.keyword)
                    [(isObj(item.reference) ? item.reference.occurrence : 1) - 1];
                if (at !== undefined) {
                    const later = starts.filter(x => x > at).sort((a, b) => a - b)[0];
                    span = { start: at, end: later === undefined ? next.body.length : later };
                }
            }
            if (span) spans.push(span);
        }
        for (const span of spans.sort((a, b) => b.start - a.start))
            next.body = next.body.slice(0, span.start) + '（無權限）' + next.body.slice(span.end);
        if (tokens.length) {
            next.body = next.body.split(/([；;。\n，、,])/)
                .map(seg => tokens.some(t => seg.includes(t)) ? '（無權限）' : seg).join('');
            for (const t of tokens) next.body = next.body.split(t).join('（無權限）');
        }
    }
    if (Array.isArray(next.matters)) {
        next.matters = next.matters.map((m, i) => restrictedMatters.has(m.matterId)
            ? { matterId: 'gap-matter-' + (i + 1), keyword: '（無權限）',
                occurrence: posInt(m.occurrence) ? m.occurrence : 1 }
            : { ...m, matterId: safeId(m.matterId) || 'gap-matter-' + (i + 1) });
    }
    if (Array.isArray(next.gaps)) {
        next.gaps = next.gaps.map(g => restrictedIds.has(g.cardId)
            ? { cardId: safeId(g.cardId), field: safeGapField(g.field),
                reason: '無權限，內容不顯示', owner: safeSeat(g.owner, null) } : g);
    }
    const scrub = v => {
        if (Array.isArray(v)) v.forEach(scrub);
        else if (isObj(v)) for (const k of Object.keys(v)) {
            if (typeof v[k] === 'string') for (const t of tokens) v[k] = v[k].split(t).join('（無權限）');
            else scrub(v[k]);
        }
    };
    scrub(next.matters); scrub(next.gaps);
    for (const item of next.items) {
        if (!restrictedOf(item)) continue;
        // permission 缺失／錯型不得 throw（形狀閘門已擋，覆寫路徑再防一層）
        const perm = permOf(item);
        const unverified = isObj(perm) && perm.unverified === true;
        if (unverified) next.permissionUnverified = true;
        const keep = { cardId: safeId(item.cardId),
            matterId: safeId(item.matterId),
            type: TYPES.includes(item.type) ? item.type : null,
            keyword: '（無權限）',
            permission: { scope: isObj(perm) && SCOPES.includes(perm.scope)
                    ? perm.scope : 'hank-only', state: 'no-permission',
                ...(unverified ? { unverified: true } : {}) },
            noDataReason: unverified ? '權限無法核實，內容不顯示' : '無權限，內容不顯示',
            currentState: { fetchedAt: null, status: 'unknown', source: null,
                reason: unverified ? 'permission-unverified' : 'no-permission' } };
        for (const k of Object.keys(item)) delete item[k];
        Object.assign(item, keep);
    }
    return next;
}

/** 讀取時核實目前權限（看板卡 1424 Dot 唯一必修）：主實體、證據附件、
 *  payload 主附件與全部次要素材（cover／caption／media／before／after／
 *  target／screenshot）讀取當下逐件重核正式附件表——存在、未移除、
 *  歸屬與宣告一致、類型符合、版本＝快照版本、雜湊對上正式 sha256；
 *  任一無法核實或已失效（移除、權限喪失、版本／雜湊不符、查無、舊
 *  裸編號欄位）整卡即時降為無權限占位，不再顯示成正式成品，也不回
 *  私密摘要與附件引用，不只相信儲存當時的 scope/state 與寫入時核實；
 *  權限查詢資料庫失敗明示無法核實、全卡占位，不照舊放行。 */
async function filterForActorLive(pool, report, actor, reader, sha) {
    if (!stampMatches(report, sha)) return unverifiedPlaceholder();
    if (report.state === 'missing' || report.state === 'unverified'
        || !Array.isArray(report.items) || !report.items.length)
        return filterForActor(report, actor, undefined, reader, sha);
    const taskIds = new Set(), attachmentIds = new Set(), decisionIds = new Set(), alertIds = new Set();
    for (const item of report.items) {
        if (!isObj(item)) continue;
        const e = item.entity;
        if (isObj(e)) {
            if (e.kind === 'board-task' && posInt(e.sourceId)) taskIds.add(e.sourceId);
            else if (e.kind === 'attachment' && posInt(e.sourceId)) attachmentIds.add(e.sourceId);
            else if (e.kind === 'decision' && decisionIdOf(e.sourceId)) decisionIds.add(decisionIdOf(e.sourceId));
            else if (e.kind === 'alert' && nonEmpty(e.sourceId)) alertIds.add(e.sourceId);
        }
        if (isObj(item.payload) && posInt(item.payload.attachmentId))
            attachmentIds.add(item.payload.attachmentId);
        // 次要素材一併查正式附件表，讀取時逐件重核（Dot 唯一必修）
        if (isObj(item.payload)) {
            for (const f of Object.keys(ASSET_FIELDS))
                if (isObj(item.payload[f]) && posInt(item.payload[f].attachmentId))
                    attachmentIds.add(item.payload[f].attachmentId);
            for (const m of Array.isArray(item.payload.media) ? item.payload.media : [])
                if (isObj(m) && posInt(m.attachmentId)) attachmentIds.add(m.attachmentId);
        }
        for (const ev of Array.isArray(item.evidence) ? item.evidence : [])
            if (isObj(ev) && ev.kind === 'attachment' && posInt(ev.id)) attachmentIds.add(ev.id);
    }
    const alive = new Set(), attachmentRows = new Map();
    try {
        if (taskIds.size) for (const r of (await pool.query(
            'SELECT id, status FROM aihankapps_hub_tasks WHERE id = ANY($1::bigint[])', [[...taskIds]])).rows)
            alive.add(`board-task:${Number(r.id)}`);
        if (attachmentIds.size) for (const r of (await pool.query(
            'SELECT id, task_id, filename, mime, size, sha256, removed_at FROM aihankapps_hub_task_attachments WHERE id = ANY($1::bigint[])', [[...attachmentIds]])).rows) {
            attachmentRows.set(Number(r.id), r);
            if (!r.removed_at) alive.add(`attachment:${Number(r.id)}`);
        }
        if (decisionIds.size) for (const r of (await pool.query(
            'SELECT id, task_id, title, question, options, status FROM aihankapps_hub_decisions WHERE id = ANY($1::bigint[])', [[...decisionIds]])).rows)
            alive.add(`decision:${Number(r.id)}`);
        if (alertIds.size) for (const r of (await pool.query(
            'SELECT ref, state FROM aihankapps_hub_notes WHERE ref = ANY($1::text[])', [[...alertIds]])).rows)
            alive.add(`alert:${r.ref}`);
    } catch (err) {
        const overrides = {};
        for (const item of report.items)
            if (isObj(item)) overrides[item.cardId] = { state: 'no-permission', unverified: true };
        return filterForActor(report, actor, overrides, reader, sha);
    }
    const overrides = {};
    for (const item of report.items) {
        if (!isObj(item)) continue;
        const e = item.entity;
        let gone = false;
        if (isObj(e) && ['board-task', 'attachment', 'decision', 'alert'].includes(e.kind)) {
            const key = e.kind === 'decision' ? `decision:${decisionIdOf(e.sourceId)}` : `${e.kind}:${e.sourceId}`;
            if (!alive.has(key)) gone = true;
        }
        if (isObj(item.payload) && posInt(item.payload.attachmentId)
            && !alive.has(`attachment:${item.payload.attachmentId}`)) gone = true;
        // 主附件讀取時重核歸屬／類型／雜湊（有宣告才核，缺宣告不放寬）
        if (isObj(item.payload) && posInt(item.payload.attachmentId)) {
            const row = attachmentRows.get(item.payload.attachmentId);
            const claimedHash = item.payload.sha256 || item.payload.hash;
            if (row && ((isObj(e) && posInt(e.taskId) && Number(row.task_id) !== e.taskId)
                || (ATTACHMENT_MIME[item.type] && !ATTACHMENT_MIME[item.type].test(row.mime || ''))
                || (claimedHash !== undefined && (!row.sha256
                    || String(claimedHash).toLowerCase() !== String(row.sha256).toLowerCase()))))
                gone = true;
        }
        // 次要素材讀取時逐件重核：任一失效整卡安全降級，不顯示正式成品
        if (isObj(item.payload)) {
            const declaredTaskId = (isObj(e) && posInt(e.taskId)) ? e.taskId
                : (isObj(e) && e.kind === 'board-task' && posInt(e.sourceId)) ? e.sourceId
                : posInt(item.payload.taskId) ? item.payload.taskId : null;
            const assetAlive = (asset, mimeRe) => {
                if (!isObj(asset) || !posInt(asset.attachmentId)) return false;
                if (!posInt(asset.taskId) || !declaredTaskId || asset.taskId !== declaredTaskId)
                    return false;
                if (!nonEmpty(asset.version) || !isObj(item.snapshot)
                    || asset.version !== item.snapshot.version) return false;
                if (!nonEmpty(asset.sha256)) return false;
                const row = attachmentRows.get(asset.attachmentId);
                if (!row || row.removed_at) return false;
                if (Number(row.task_id) !== asset.taskId) return false;
                if (mimeRe && !mimeRe.test(row.mime || '')) return false;
                return !!row.sha256
                    && String(asset.sha256).toLowerCase() === String(row.sha256).toLowerCase();
            };
            for (const f of LEGACY_ASSET_FIELDS)
                if (item.payload[f] !== undefined) gone = true;
            for (const [f, spec] of Object.entries(ASSET_FIELDS)) {
                if (item.payload[f] === undefined) continue;
                if (!spec.types.includes(item.type) || !assetAlive(item.payload[f], spec.mime))
                    gone = true;
            }
            if (item.payload.media !== undefined) {
                if (item.type !== 'post' || !Array.isArray(item.payload.media)
                    || item.payload.media.length < 1 || item.payload.media.length > 10)
                    gone = true;
                else for (const m of item.payload.media)
                    if (!isObj(m) || !MEDIA_MIME[m.kind] || !assetAlive(m, MEDIA_MIME[m.kind]))
                        gone = true;
            }
            if (item.payload.uiFormal === true
                && (item.payload.before === undefined || item.payload.after === undefined))
                gone = true;
        }
        for (const ev of Array.isArray(item.evidence) ? item.evidence : []) {
            if (!isObj(ev) || ev.kind !== 'attachment' || !posInt(ev.id)) continue;
            if (!alive.has(`attachment:${ev.id}`)) gone = true;
            const row = attachmentRows.get(ev.id);
            const claimedHash = ev.sha256 || ev.hash;
            if (row && claimedHash !== undefined && (!row.sha256
                || String(claimedHash).toLowerCase() !== String(row.sha256).toLowerCase()))
                gone = true;
        }
        if (gone) overrides[item.cardId] = { state: 'no-permission' };
    }
    return filterForActor(report, actor, overrides, reader, sha);
}

/** 現在狀態以類型＋來源為鍵即時讀：只有 board-task 實體讀任務狀態，
 *  附件等其他類型不串任務狀態，回 unknown＋原因。歷史欄位不改。 */
async function withLiveState(pool, report, now = Date.now()) {
    if (!isObj(report) || !Array.isArray(report.items)) return report;
    const ids = [...new Set(report.items
        .filter(i => isObj(i) && isObj(i.entity) && i.entity.kind === 'board-task' && posInt(i.entity.sourceId))
        .map(i => i.entity.sourceId))];
    const decisionIds = [...new Set(report.items
        .filter(i => isObj(i) && isObj(i.entity) && i.entity.kind === 'decision' && decisionIdOf(i.entity.sourceId))
        .map(i => decisionIdOf(i.entity.sourceId)))];
    const alertIds = [...new Set(report.items
        .filter(i => isObj(i) && isObj(i.entity) && i.entity.kind === 'alert' && nonEmpty(i.entity.sourceId))
        .map(i => i.entity.sourceId))];
    let byKey = new Map();
    try {
        if (ids.length) {
            const rows = (await pool.query(
                'SELECT id, status FROM aihankapps_hub_tasks WHERE id = ANY($1::bigint[])', [ids])).rows;
            for (const r of rows) byKey.set(`board-task:${Number(r.id)}`, r.status);
        }
        if (decisionIds.length) {
            const rows = (await pool.query(
                'SELECT id, status, updated_at FROM aihankapps_hub_decisions WHERE id = ANY($1::bigint[])', [decisionIds])).rows;
            // 看板卡 1425：作答帶目前版本，問題更新過就衝突不誤裁決。
            for (const r of rows) byKey.set(`decision:${Number(r.id)}`,
                { status: r.status, version: r.updated_at ? new Date(r.updated_at).getTime() : null });
        }
        if (alertIds.length) {
            const rows = (await pool.query(
                'SELECT ref, state FROM aihankapps_hub_notes WHERE ref = ANY($1::text[])', [alertIds])).rows;
            for (const r of rows) byKey.set(`alert:${r.ref}`, r.state);
        }
    } catch (err) { byKey = new Map(); }
    const current = {};
    for (const item of report.items) {
        if (!isObj(item) || !isObj(item.entity)) continue;
        const key = item.entity.kind === 'decision' ? `decision:${decisionIdOf(item.entity.sourceId)}`
            : `${item.entity.kind}:${item.entity.sourceId}`;
        const live = byKey.get(key);
        const status = live && typeof live === 'object' ? live.status : live;
        if (status) current[item.cardId] = {
            fetchedAt: new Date(now).toISOString(), status,
            ...(live && typeof live === 'object' && live.version != null ? { version: live.version } : {}),
            source: item.entity.kind === 'decision' ? 'aihankapps_hub_decisions'
                : item.entity.kind === 'alert' ? 'aihankapps_hub_notes' : 'aihankapps_hub_tasks' };
    }
    return withCurrentState(report, current);
}

module.exports = { SCHEMA, TYPES, STATES, SCOPES, METRIC_SOURCES, bodyClauses, validateReport, buildReport, freezeReport,
    withCurrentState, gapReport, HISTORY_TABLE, REFUSAL_TABLE, DB_SCHEMA, checkReport,
    checkMissing, saveHistory, getHistory, saveHourly, filterForActor, filterForActorLive,
    parseDecisionOptions, parseOwnerUserIds, isHubOwner, matterSpan, uncoveredChunks, bodyUnits, generatedBody, gapPlaceholder, filterGapReport, withLiveState, deepEqual, structuralScopeOk, stampOf, stampMatches, UNVERIFIED_PLACEHOLDER, unverifiedPlaceholder };
