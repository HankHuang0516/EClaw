'use strict';
/**
 * 每小時回報「要問 Hank」的每一題，都要是警示頁上他真的還沒回答的。
 *
 * 2026-12-29 19:29 的回報列了 5 題，其中 3 題他已經答過或已經在做，1 題沒說警示在哪，1 題根本沒開警示。
 * 寫入回報時逐題核對：
 *   - 題目要帶警示代號（human-… 或 decision-N）。
 *   - 那則警示已經結案、他已經回答、或已經在處理：退回，列出哪題、他回了什麼。
 *   - 沒寫代號或查無代號：先退一次，附現在真的還開著的警示；30 分鐘內同一份再送就放行並留紀錄，不讓回報卡死。
 * 沒有題目寫「無」照過。讀不到警示時也放行（回報比檢查重要）。
 */
const crypto = require('crypto');

const TABLE = 'aihankapps_hub_commander_hourly_asks';
const SCHEMA = [`CREATE TABLE IF NOT EXISTS ${TABLE} (
    hash TEXT PRIMARY KEY, holder TEXT NOT NULL,
    refused_at TIMESTAMPTZ NOT NULL, passed_at TIMESTAMPTZ)`];
const RETRY_MS = 30 * 60000;
const ANSWERED_MS = 3 * 86400000;

const HEADING = /^要問\s*Hank(?:\s*的問題)?\s*[：:]/;
const NONE = /^(?:目前|現在|這小時)?(?:無|沒有|暫無)(?:問題|要問的)?[。.]?$/;
const CODE = /(?<![A-Za-z0-9-])(?:human-[a-z0-9][a-z0-9-]{2,90}|decision-[1-9]\d{0,8})(?![A-Za-z0-9])/gi;
const WORKING = /正在處理中/;
const clip = (value, max) => { const t = String(value || '').replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max - 1) + '…' : t; };
const ms = value => (value ? new Date(value).getTime() : 0);

/** 「要問 Hank」底下的每一題。題號①②、1.、- 都認；沒有題號就一行一題。 */
function questionsOf(body) {
    const lines = String(body || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const at = lines.findIndex(line => HEADING.test(line));
    if (at < 0) return [];
    const parts = [lines[at].replace(HEADING, ''), ...lines.slice(at + 1)];
    return parts.flatMap(line => line.split(/(?=[①-⑳])/))
        .map(part => part.replace(/^\s*(?:[①-⑳]|[-・•*]|\d{1,2}[.、)）])\s*/, '').replace(/[；;]\s*$/, '').trim())
        .filter(part => part && !NONE.test(part));
}
const codesOf = question => [...new Set((question.match(CODE) || []).map(code => code.toLowerCase().replace(/-+$/, '')))];

// 沒寫代號時猜是哪一則，只用來提示，不拿來擋。
const bigrams = text => {
    const t = String(text || '').toLowerCase().replace(/需要你處理|需要你決定|正在處理中/g, '').replace(/[^\p{L}\p{N}]/gu, '');
    return new Set(Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2)));
};
function closest(question, alerts) {
    const q = bigrams(question);
    let best = null, top = 0.35;
    for (const alert of alerts) {
        const t = bigrams(alert.title);
        if (t.size < 4) continue;
        const score = [...t].filter(x => q.has(x)).length / Math.min(t.size, q.size || 1);
        if (score > top) { best = alert; top = score; }
    }
    return best;
}

async function readAlerts(pool, codes, now) {
    const refs = codes.filter(code => code.startsWith('human-'));
    const decisions = codes.filter(code => code.startsWith('decision-')).map(code => Number(code.slice(9)));
    const rows = (await pool.query(`SELECT n.ref, n.state, n.title, n.note, n.updated_at, a.plan, a.plan_at
        FROM aihankapps_hub_notes n LEFT JOIN aihankapps_hub_acks a ON a.ref = n.ref
        WHERE n.ref = ANY($1::text[]) OR (n.ref LIKE 'human-%' AND n.ref NOT LIKE 'human-commander-escalate-%'
            AND (n.state = 'human' OR n.updated_at >= $2 OR a.plan_at >= $2))
        ORDER BY (n.ref = ANY($1::text[])) DESC, n.updated_at DESC LIMIT 300`, [refs, new Date(now - ANSWERED_MS)])).rows;
    const alerts = rows.map(row => {
        const working = WORKING.test(String(row.title || '').slice(0, 20)) || /^正在處理中/.test(row.note || '');
        // 他回答之後警示又改問新的（更新時間比較晚、又不是標「正在處理中」）→ 現在這個問題他還沒回
        const answer = row.plan && (row.state === 'done' || working || ms(row.plan_at) >= ms(row.updated_at)) ? clip(row.plan, 120) : null;
        return { ref: row.ref, title: clip(row.title, 80), note: clip(row.note, 120), done: row.state === 'done', working, answer };
    });
    if (decisions.length) {
        const found = (await pool.query('SELECT id, title, status, kind, answer FROM aihankapps_hub_decisions WHERE id = ANY($1::bigint[])', [decisions])).rows;
        for (const row of found) alerts.push({ ref: 'decision-' + row.id, title: clip(row.title, 80), note: clip(row.answer, 120), done: row.status !== 'open',
            working: false, answer: row.answer ? clip(row.answer, 120) : null, mac: row.kind === 'escalate' });
    }
    return alerts;
}

function judge(question, alerts) {
    const byRef = new Map(alerts.map(alert => [alert.ref, alert])), codes = codesOf(question);
    const about = { question: clip(question, 60) };
    const known = codes.map(code => byRef.get(code)).filter(Boolean);
    for (const alert of known) {
        const base = { ...about, alert: alert.ref, ...(alert.answer ? { answer: alert.answer } : {}) };
        if (alert.mac || alert.ref.startsWith('human-commander-escalate-')) return { ...base, reason: 'for_mac', say: `${alert.ref} 是交給 Mac 的事，不是問 Hank，請拿掉` };
        if (alert.answer) return { ...base, reason: 'answered', say: `他已經回「${alert.answer}」，照做就好，這題拿掉` };
        if (alert.done) return { ...base, reason: 'closed', say: `${alert.ref} 已經結案（${alert.note}），這題拿掉` };
        if (alert.working) return { ...base, reason: 'in_progress', say: `${alert.ref} 已經在處理（${alert.note}），不用他決定，這題拿掉` };
    }
    if (known.length) return null;
    const guess = closest(question, alerts), like = guess && { alert: guess.ref, ...(guess.answer ? { answer: guess.answer } : {}) };
    const tip = !guess ? '請先用 alert.raise 開警示，再把代號寫進這題'
        : guess.answer ? `很像 ${guess.ref}，他已經回「${guess.answer}」；是同一件就拿掉`
            : guess.done || guess.working ? `很像 ${guess.ref}，已經${guess.done ? '結案' : '在處理'}；是同一件就拿掉`
                : `很像 ${guess.ref}，是同一件就把代號寫進這題`;
    return { ...about, ...like, soft: true, reason: codes.length ? 'unknown_alert' : 'missing_alert',
        say: (codes.length ? `查無 ${codes.join('、')}。` : '沒有寫警示代號。') + tip };
}

/** 回 null＝可以寫入；回 { note }＝放行但有話要說；回 { detail }＝退回。 */
async function check(pool, holder, body, now = Date.now()) {
    const questions = questionsOf(body);
    if (!questions.length) return null;
    let alerts;
    try { alerts = await readAlerts(pool, questions.flatMap(codesOf), now); } catch (error) {
        console.warn('[hub] hourly asks: alerts unreadable, report let through:', error.message);
        return { note: { reason: 'alerts_unreadable' } };
    }
    const problems = questions.map(question => judge(question, alerts)).filter(Boolean);
    if (!problems.length) return null;
    if (problems.every(problem => problem.soft)) {
        const hash = crypto.createHash('sha256').update(questions.join('\n').replace(/\s+/g, '')).digest('hex');
        const before = (await pool.query(`SELECT refused_at, passed_at FROM ${TABLE} WHERE hash = $1`, [hash])).rows[0];
        if (before && !before.passed_at && now - ms(before.refused_at) <= RETRY_MS) {
            await pool.query(`UPDATE ${TABLE} SET passed_at = $2 WHERE hash = $1`, [hash, new Date(now)]);
            console.warn('[hub] hourly asks: second try let through without alert codes, questions:', problems.length);
            return { note: { reason: 'passed_without_alert', questions: problems.map(({ soft: _soft, ...rest }) => rest) } };
        }
        await pool.query(`INSERT INTO ${TABLE} (hash, holder, refused_at, passed_at) VALUES ($1, $2, $3, NULL)
            ON CONFLICT (hash) DO UPDATE SET holder = EXCLUDED.holder, refused_at = EXCLUDED.refused_at, passed_at = NULL`, [hash, holder, new Date(now)]);
    }
    const open = alerts.filter(alert => alert.ref.startsWith('human-') && !alert.ref.startsWith('human-commander-escalate-') && !alert.done && !alert.working && !alert.answer);
    return { detail: {
        field: 'body', reason: 'hourly_asks',
        questions: problems.map(({ soft: _soft, ...rest }) => rest),
        openAlerts: open.slice(0, 12).map(alert => ({ alert: alert.ref, title: alert.title })),
        hint: '「要問 Hank」只放他還沒回答的，每一題寫上警示代號。' + problems.map(problem => `「${problem.question}」：${problem.say}。`).join('')
            + (open.length ? '' : '現在沒有等他回答的警示；沒有要問的就寫「要問 Hank：無」。')
            + (problems.every(problem => problem.soft) ? '真的沒辦法補代號，30 分鐘內原文再送一次會放行並留紀錄。' : ''),
    } };
}

module.exports = { SCHEMA, TABLE, check, questionsOf, codesOf };
