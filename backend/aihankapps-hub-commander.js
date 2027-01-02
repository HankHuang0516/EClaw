'use strict';

// 總指揮席位 (看板 #38, 2026-12-15): any eligible muse can sit in the commander seat. Spec: qa-playbook
// commander/seat docs/commander/SPEC.md v1 (+v1.1, v1.2 executor alignment). This module is the hub side only (§2): the seat row,
// the command queue the Mac executor drains, and the review records its merge checks read. Endpoint names,
// fields and status codes follow the spec; the executor and handbook live elsewhere.
//
// Safety shape: the switch starts OFF (rollout §7: switch off first, rehearse with a fake holder), verbs are
// a fixed whitelist with per-verb argument checks (no arbitrary command), hourly caps bound a runaway holder,
// and result output is length-capped and secret-masked on the server before it is stored. The seat holder
// gains the commander's board powers (see aihankapps-hub-tasks.js) but cannot change anyone's permissions
// or flip the switch — only the administrator session flips it.

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mailbox = require('./aihankapps-hub-mailbox');
const inbox = require('./aihankapps-hub-inbox');
const deputy = require('./aihankapps-hub-deputy');
const friendly = require('./aihankapps-hub-friendly');
const hourlyAsks = require('./aihankapps-hub-hourly-asks');
const smartCards = require('./aihankapps-hub-smart-cards');

const SEAT_TABLE = 'aihankapps_hub_commander_seat';
const COMMAND_TABLE = 'aihankapps_hub_commands';
const REVIEW_TABLE = 'aihankapps_hub_reviews';
const READ_TABLE = 'aihankapps_hub_commander_handbook_reads';
const HISTORY_TABLE = 'aihankapps_hub_commander_seat_history';
const CHAT_TABLE = 'aihankapps_hub_commander_chat';
const CHAT_EDIT_TABLE = 'aihankapps_hub_commander_chat_edits';
const CHAT_SEQ = 'aihankapps_hub_commander_chat_seq';
const HOURLY_TABLE = 'aihankapps_hub_commander_hourly';
// #482: version for stale-page reload. The open page polls the chat every 10 s and reloads itself when this
// value differs from the one it first saw (and nothing is being typed).
// 2026-12-25: it used to be the commit id, so every merge to main — other projects included, dozens a day —
// reloaded every open hub page. It is now a fingerprint of the files the hub page itself loads, computed once
// at start: the page reloads only when the page changed.
//   - Material: index.html, hub*.js, hub*.css and icons in backend/aihankapps-hub/, plus the shared files the
//     page loads from the portfolio (HUB_PAGE_SHARED). A page asset added anywhere else must be listed here;
//     tests/jest/aihankapps-hub-app-version.test.js fails until it is.
//   - HUB_PAGE_EPOCH: add 1 when a server-only change needs every open page to reload once.
//   - Unreadable files: fall back to the commit id, else a per-start id. Never an empty string.
// Reads the folder itself: requiring ./aihankapps-hub here would be a cycle (it requires this module).
const HUB_PAGE_EPOCH = 1;
const HUB_PAGE_DIR = path.join(__dirname, 'aihankapps-hub');
const HUB_PORTFOLIO_DIR = path.join(__dirname, 'public', 'AiHankApps');
const HUB_PAGE_FILE_RE = /^(?:index\.html|hub[a-z0-9-]*\.(?:js|css)|[a-z0-9-]+\.(?:png|svg|ico|webp))$/;
const HUB_PAGE_SHARED = ['ops/ops-view.js', 'shared/agents-constellation.css', 'shared/agents-constellation.js', 'shared/agents-universe.js'];
const BOOT_VERSION = 'boot-' + Date.now().toString(36);
// Names are the paths under /AiHankApps/ the browser asks for (hub/hub-app.js, shared/agents-universe.js).
function hubPageFiles({ pageDir = HUB_PAGE_DIR, portfolioDir = HUB_PORTFOLIO_DIR } = {}) {
    const own = fs.readdirSync(pageDir, { withFileTypes: true })
        .filter(entry => entry.isFile() && HUB_PAGE_FILE_RE.test(entry.name))
        .map(entry => ({ name: 'hub/' + entry.name, file: path.join(pageDir, entry.name) }));
    if (!own.some(entry => entry.name === 'hub/index.html')) throw new Error('hub page folder has no index.html');
    const shared = HUB_PAGE_SHARED.map(name => ({ name, file: path.join(portfolioDir, ...name.split('/')) }));
    return [...own, ...shared].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
function hubPageVersion({ pageDir = HUB_PAGE_DIR, portfolioDir = HUB_PORTFOLIO_DIR, epoch = HUB_PAGE_EPOCH, log = console } = {}) {
    try {
        const hash = crypto.createHash('sha256').update('epoch\0' + epoch + '\0');
        for (const { name, file } of hubPageFiles({ pageDir, portfolioDir })) {
            const bytes = fs.readFileSync(file);
            hash.update(name + '\0' + bytes.length + '\0').update(bytes);
        }
        return 'hub-' + hash.digest('hex').slice(0, 16);
    } catch (error) {
        log.error('[AiHankAppsHub] page files unreadable, page version falls back to the deploy id:', error.code || error.message);
        return process.env.RAILWAY_GIT_COMMIT_SHA || process.env.GIT_COMMIT_SHA || BOOT_VERSION;
    }
}
const APP_VERSION = hubPageVersion();
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${SEAT_TABLE} (
        id INT PRIMARY KEY CHECK (id = 1), holder TEXT, since TIMESTAMPTZ, by TEXT,
        handbook_version INT, version INT NOT NULL DEFAULT 0,
        commands_enabled BOOLEAN NOT NULL DEFAULT FALSE, handbook_current INT)`,
    `ALTER TABLE ${SEAT_TABLE} ADD COLUMN IF NOT EXISTS handbook_current INT`,
    `INSERT INTO ${SEAT_TABLE} (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
    `CREATE TABLE IF NOT EXISTS ${HISTORY_TABLE} (
        id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT NOW(), by TEXT NOT NULL,
        from_holder TEXT, to_holder TEXT, note TEXT)`,
    // Handover history is append-only, like the task-board event table.
    `CREATE OR REPLACE FUNCTION aihankapps_hub_preserve_commander_seat_history() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Commander seat history is append-only'; END;
    $$`,
    `DROP TRIGGER IF EXISTS aihankapps_hub_preserve_commander_seat_history ON ${HISTORY_TABLE}`,
    `CREATE TRIGGER aihankapps_hub_preserve_commander_seat_history BEFORE UPDATE OR DELETE OR TRUNCATE ON ${HISTORY_TABLE}
        FOR EACH STATEMENT EXECUTE FUNCTION aihankapps_hub_preserve_commander_seat_history()`,
    `CREATE TABLE IF NOT EXISTS ${COMMAND_TABLE} (
        id BIGSERIAL PRIMARY KEY, verb TEXT NOT NULL, args JSONB NOT NULL,
        state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'refused', 'failed')),
        requested_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        output TEXT, completed_at TIMESTAMPTZ)`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_commands_state ON ${COMMAND_TABLE} (state, id)`,
    // #144: claim marks a command running before the Mac executor runs it; widen the state check
    // on tables created before 'running' existed.
    `DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${COMMAND_TABLE}_state_check'
            AND pg_get_constraintdef(oid) NOT LIKE '%running%') THEN
            ALTER TABLE ${COMMAND_TABLE} DROP CONSTRAINT ${COMMAND_TABLE}_state_check;
            ALTER TABLE ${COMMAND_TABLE} ADD CONSTRAINT ${COMMAND_TABLE}_state_check
                CHECK (state IN ('queued', 'running', 'done', 'refused', 'failed'));
        END IF;
    END $$`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_commands_created ON ${COMMAND_TABLE} (created_at DESC)`,
    // 副指揮試行 (2026-12-28): 'deputy' on what a deputy sent, so their messages never use up the seat's own hourly allowance.
    `ALTER TABLE ${COMMAND_TABLE} ADD COLUMN IF NOT EXISTS sender_role TEXT`,
    `CREATE TABLE IF NOT EXISTS ${REVIEW_TABLE} (
        id BIGSERIAL PRIMARY KEY, repo TEXT NOT NULL, pr INT NOT NULL, head TEXT NOT NULL,
        verdict TEXT NOT NULL CHECK (verdict IN ('ship', 'fix')), note TEXT,
        reviewer TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_reviews_pr ON ${REVIEW_TABLE} (repo, pr, id DESC)`,
    `CREATE TABLE IF NOT EXISTS ${READ_TABLE} (
        muse TEXT PRIMARY KEY, version INT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    // Chat with the seat holder (#43): one row per message. seq is global and every create, edit and
    // seen-mark takes a fresh one, so a reader polling since=<seq> gets new, edited and read messages.
    `CREATE SEQUENCE IF NOT EXISTS ${CHAT_SEQ}`,
    `CREATE TABLE IF NOT EXISTS ${CHAT_TABLE} (
        id BIGSERIAL PRIMARY KEY, seq BIGINT NOT NULL UNIQUE, author TEXT NOT NULL, body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), edited_at TIMESTAMPTZ,
        seen_by TEXT, seen_at TIMESTAMPTZ, image BYTEA, image_type TEXT,
        quote_id BIGINT, quote_author TEXT, quote_excerpt TEXT)`,
    `ALTER TABLE ${CHAT_TABLE} ADD COLUMN IF NOT EXISTS image BYTEA`,
    `ALTER TABLE ${CHAT_TABLE} ADD COLUMN IF NOT EXISTS image_type TEXT`,
    // #442: structured quote (Hank #307) — snapshot id/author/excerpt so the duty
    // side can identify the quoted message from the API alone.
    `ALTER TABLE ${CHAT_TABLE} ADD COLUMN IF NOT EXISTS quote_id BIGINT`,
    `ALTER TABLE ${CHAT_TABLE} ADD COLUMN IF NOT EXISTS quote_author TEXT`,
    `ALTER TABLE ${CHAT_TABLE} ADD COLUMN IF NOT EXISTS quote_excerpt TEXT`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_commander_chat_seq_idx ON ${CHAT_TABLE} (seq)`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_commander_chat_author ON ${CHAT_TABLE} (author, created_at DESC)`,
    `CREATE TABLE IF NOT EXISTS ${CHAT_EDIT_TABLE} (
        id BIGSERIAL PRIMARY KEY, msg_id BIGINT NOT NULL, body TEXT NOT NULL,
        at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_commander_chat_edits_msg ON ${CHAT_EDIT_TABLE} (msg_id, id)`,
    // Edit history is append-only, like the seat history: old versions can be read, never rewritten.
    `CREATE OR REPLACE FUNCTION aihankapps_hub_preserve_commander_chat_edits() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Commander chat edits are append-only'; END;
    $$`,
    `DROP TRIGGER IF EXISTS aihankapps_hub_preserve_commander_chat_edits ON ${CHAT_EDIT_TABLE}`,
    `CREATE TRIGGER aihankapps_hub_preserve_commander_chat_edits BEFORE UPDATE OR DELETE OR TRUNCATE ON ${CHAT_EDIT_TABLE}
        FOR EACH STATEMENT EXECUTE FUNCTION aihankapps_hub_preserve_commander_chat_edits()`,
    // #473 (Hank #321): the hourly report lives in its own single-row field, not in
    // the commander chat — updating it must not bury the chat history. Only the
    // current seat holder writes it; updated_at is what patrol staleness reads.
    `CREATE TABLE IF NOT EXISTS ${HOURLY_TABLE} (
        id INT PRIMARY KEY CHECK (id = 1), holder TEXT NOT NULL, body TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    ...hourlyAsks.SCHEMA,
    ...smartCards.DB_SCHEMA,
];

// §1 eligibility: muse-1…50, not disabled, weekly left ≥30% or extra tokens ≥1e9, from the usage snapshot
// the hub already keeps (agents source detail). Unreadable usage refuses — never guess someone eligible.
const MIN_LEFT_PCT = 30;
const MIN_EXTRA_LEFT = 1_000_000_000;
const HOUR_MS = 3600000;
// 12/17（Hank：「必須要加快合併的速度」「盡量放寬限制」）：綠燈直接合併後 merge 6→20、總數 30→60。
// 12/17 16:3x（Hank：「部署上限調成無限 用CI跟conflict自己阻擋」）：kids.deploy 不設每小時上限、也不算進總數。
//   擋重複的是執行器：同一款 App 前一個部署 PR 還開著就不開新的；部署 PR 照常要 CI 綠、能合併才合。
// 12/19（Hank 12/17「盡量放寬限制」；12/18 起 29 位 muse、派工一次配完）：傳話 muse.send 自己一個額度 80，不算進總數，
//   跟 Mac 執行器一樣（執行器的總數本來就不算傳話），傳話多的時候合併、求助不會被擠掉。
// 12/28 急件 6418：一小時 7 則急件都是不同張卡的真事，第 7 則晚 4 分鐘才到 → escalate 6→12，跟 Mac 執行器一起改。
//   同一張卡 30 分鐘內再送的，執行器會附加到同一則警示（同一個 commandId 再送一次、帶 taskId），不算新的一則。
const LIMITS = { total: 60, merge: 20, paceKick: 2, escalate: 12, sim: 6, museSend: 80,
    // 副指揮：每人 40；全部副指揮合計 60（Mac 一則一則送，一小時的量有限，總指揮的 80 另外算）
    deputySend: 40, deputySendAll: 60 };
// 12/28 Hank #599: the whole Mac work order used to show twice, once under "what you need to do". It is not for him.
const ESCALATE_ASK = '你不用做什麼。這是值班交給 Mac 處理的事，下面是工作內容，做完會自動結案。';
const ESCALATE_ALERT_TEXT_MAX = 900; // the holder still writes at most 500; an appended alert carries several of them (a note keeps 1000)
const UNCOUNTED_VERBS = new Set(['kids.deploy', 'muse.send']);
const USAGE_MAX_AGE_MS = 2 * 3600000; // a snapshot older than this is unreadable, not evidence of eligibility
const KIDS_BRANCH = Object.assign(Object.create(null), { chinesewords: 'art/b-impl', bpmf: 'bpmf/main' });
const OUTPUT_MAX = 4000;
const MERGE_REPOS = ['HankHuang0516/EClaw', 'HankHuang0516/chinesewords-web', 'HankHuang0516/qa-playbook'];
// 12/25 急件 4750（wishlist-app#583）：只有 assets.decode 多收 Wishlist 的圖檔資料夾；合併、更新分支照舊不收
const DECODE_ONLY_PREFIX = Object.assign(Object.create(null), {
    'HankHuang0516/wishlist-app': /^client\/public\/[A-Za-z0-9_./@+-]{0,200}$/,
});
const DECODE_REPOS = [...MERGE_REPOS, ...Object.keys(DECODE_ONLY_PREFIX)];
const DECODE_PREFIX = Object.assign(Object.create(null), DECODE_ONLY_PREFIX, {
    'HankHuang0516/EClaw': /^(public|docs|assets|src\/assets|backend\/public\/(?:AiHankApps|shared)|hub-app)\/[A-Za-z0-9_./@+-]{0,200}$/,
});

const errors = new Map(Object.entries({
    COMMANDER_UNAUTHORIZED: 401, COMMANDER_FORBIDDEN: 403, COMMANDER_NOT_FOUND: 404,
    COMMANDER_SHAPE: 400, COMMANDER_SECRET: 400, COMMANDER_INELIGIBLE: 409,
    COMMANDER_CONFLICT: 409, COMMANDER_RATE_LIMIT: 429, COMMANDS_DISABLED: 423,
}));
function fail(code, reason, detail) {
    throw Object.assign(new Error(code), { code, status: errors.get(code), reason, detail });
}
// #103: COMMANDER_SHAPE says which fields are extra/missing/wrong-typed, the allowed fields and
// an example shape — never echoing the submitted values.
function shapeFail(detail) { fail('COMMANDER_SHAPE', undefined, detail); }
function fieldFail(field, reason, extra = {}) {
    shapeFail({ field, reason, example: { [field]: '…' }, ...extra });
}

const isMuse = actor => mailbox.MUSE_IDS.includes(actor);
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const secretPattern = /(?:\bsk-(?=[A-Za-z0-9_-]{12})|\bghp_|\bgithub_pat_|\bwmcp_)[A-Za-z0-9_-]+|\bBearer\s+[A-Za-z0-9._~+\/-]{12,}/i;
// `example` is left to the caller: a list of '…' is refused again when it is copied.
function shape(body, names) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        shapeFail({ reason: 'body_must_be_object', actualType: Array.isArray(body) ? 'array' : typeof body,
            allowedFields: names });
    }
    const extraFields = Object.keys(body).filter(k => !names.includes(k));
    if (extraFields.length) {
        shapeFail({ reason: 'extra_fields', extraFields, allowedFields: names });
    }
}
function text(value, { required = false, max, field = null }) {
    if ((value === undefined || value === null) && !required) return null;
    if (typeof value !== 'string') {
        fieldFail(field, value == null ? 'missing_field' : 'wrong_type',
            { actualType: value === null ? 'null' : typeof value, maxLength: max });
    }
    const control = CONTROL.exec(value);
    if (control) {
        fieldFail(field, 'control_character', { position: control.index,
            category: 'U+' + control[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0'), maxLength: max });
    }
    if (value.length > max) fieldFail(field, 'text_too_long', { length: value.length, maxLength: max });
    if (secretPattern.test(value)) fail('COMMANDER_SECRET');
    const trimmed = value.trim();
    if (required && !trimmed) fieldFail(field, 'missing_field', { maxLength: max });
    return trimmed || null;
}
function museField(value, field = 'to') {
    if (value === undefined || value === null) fieldFail(field, 'missing_field', { example: { [field]: 'muse-1' } });
    if (!isMuse(value)) {
        fieldFail(field, 'invalid_value', { allowedValues: 'muse-1…muse-' + mailbox.MUSE_MAX,
            example: { [field]: 'muse-1' } });
    }
    return value;
}
// key=value / key: value, the JSON spelling ("access_token": "…"), and prefixed names
// (access_token, client_secret). A digits-plus-percent value is a usage figure, not a secret.
const KEY_VALUE = /(["']?)([A-Za-z0-9_-]*?(?:password|token|secret|api_key|passcode))\1(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,}\]]+)/gi;
function maskKeyValue(match, quote, name, separator, value) {
    const bare = value.replace(/^["']|["']$/g, '');
    if (/^\d+(?:\.\d+)?%$/.test(bare)) return match;
    const masked = /^["']/.test(value) ? value[0] + '[遮罩]' + value[0] : '[遮罩]';
    return quote + name + quote + separator + masked;
}
// Result output comes from the executor; mask key-shaped strings before storing or showing them.
function maskSecrets(value) {
    return String(value)
        .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[遮罩]')
        .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]{8,}/gi, 'Bearer [遮罩]')
        .replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, '[遮罩]') // Google API key
        .replace(/\b(?:sk|rk|pk)_live_[A-Za-z0-9]{16,}\b/g, '[遮罩]') // live payment keys
        .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[遮罩]') // JWT
        .replace(KEY_VALUE, maskKeyValue)
        .replace(/\bBasic\s+[A-Za-z0-9+/]{12,}={0,2}/g, 'Basic [遮罩]')
        .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, '[遮罩]') // Slack bot/app tokens
        .replace(/\bxapp-[A-Za-z0-9-]{10,}/g, '[遮罩]')
        .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[遮罩]') // AWS access key id
        .replace(/\b(?:sk-|gh[pousr]_|github_pat_|wmcp_)[A-Za-z0-9_-]+/g, '[遮罩]')
        .replace(/\b[A-Za-z0-9_-]{40,}\b/g, token => (/^[a-f0-9]{40}$/i.test(token) ? token : '[遮罩]'));
}
// Escalation text lands in the alert table, whose SENSITIVE rules refuse 40+ char tokens (a full SHA, a long
// path), key prefixes and phone numbers. Mask to those rules first so a real emergency is stored, not 503'd.
function maskForAlert(value) {
    return maskSecrets(value)
        .replace(/[A-Za-z0-9_\-+/]{40,}={0,2}/g, run => (inbox.collapseRuns(run).length < 40 ? run : '[遮罩]'))
        .replace(/\b(?:sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9]{12,}/gi, '[遮罩]')
        .replace(/\b09\d{2}[- ]?\d{3}[- ]?\d{3}\b/g, '[遮罩]');
}

// ---- command verbs (§3 + v1.1 console.pending / escalate; board.list is deliberately not a verb) ----
const museArg = args => {
    shape(args, ['to']);
    return { to: museField(args.to) };
};
const noArgs = args => { shape(args ?? {}, []); return {}; };
const ALERT_SLUG = /^[a-z0-9][a-z0-9-]{2,47}$/;
// Alert ids look like attention-<slug>@20261213-0042 (the '@' stamp); the executor also takes a unique tail of one.
const ALERT_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{2,119}$/;

// #144 sim.run: cloud muse -> hub queue -> Mac executor leases a test simulator and runs mobile-mcp.
// Validation is the security boundary: fixed actions, allowlisted hosts only, no shell/app/login/payment.
const SIM_HOSTS = ['eclawbot.com', 'example.com'];
const SIM_ACTIONS = ['open', 'screenshot', 'elements', 'tap', 'type', 'scroll', 'back'];
const SIM_FORBIDDEN_TEXT = /password|passcode|passwd|secret|token|api[_-]?key|信用卡|付款|支付|登入|密碼|金鑰|拾光|otp|驗證碼|login|sign[-_]?in|checkout|\/pay\b/i;
function simStep(step, index) {
    const field = 'steps[' + index + ']';
    if (!step || typeof step !== 'object' || Array.isArray(step)) fieldFail(field, 'wrong_type', {});
    if (!SIM_ACTIONS.includes(step.action)) {
        fieldFail(field + '.action', step.action == null ? 'missing_field' : 'invalid_value',
            { allowedValues: SIM_ACTIONS, example: { action: 'screenshot' } });
    }
    if (step.action === 'open') {
        shape(step, ['action', 'url']);
        let url;
        try { url = new URL(step.url); } catch { fieldFail(field + '.url', 'invalid_value', { allowedValues: SIM_HOSTS }); }
        if (url.protocol !== 'https:' || !SIM_HOSTS.includes(url.hostname) || url.username || url.password) {
            fieldFail(field + '.url', 'invalid_value', { allowedValues: SIM_HOSTS, example: { url: 'https://eclawbot.com/' } });
        }
        if (SIM_FORBIDDEN_TEXT.test(url.pathname + url.search)) fieldFail(field + '.url', 'invalid_value', {});
        return { action: 'open', url: url.href };
    }
    if (step.action === 'tap') {
        shape(step, ['action', 'x', 'y']);
        for (const axis of ['x', 'y']) {
            if (typeof step[axis] !== 'number' || !(step[axis] >= 0 && step[axis] <= 1)) {
                fieldFail(field + '.' + axis, 'invalid_value', { example: { [axis]: 0.5 } });
            }
        }
        return { action: 'tap', x: step.x, y: step.y };
    }
    if (step.action === 'type') {
        shape(step, ['action', 'text']);
        const value = text(step.text, { required: true, max: 100, field: field + '.text' });
        if (SIM_FORBIDDEN_TEXT.test(value)) fail('COMMANDER_SECRET');
        return { action: 'type', text: value };
    }
    if (step.action === 'scroll') {
        shape(step, ['action', 'direction']);
        if (!['up', 'down'].includes(step.direction)) {
            fieldFail(field + '.direction', 'invalid_value', { allowedValues: ['up', 'down'] });
        }
        return { action: 'scroll', direction: step.direction };
    }
    shape(step, ['action']);
    return { action: step.action };
}
function simArgs(args) {
    shape(args, ['card', 'platform', 'steps', 'timeoutSec', 'idempotencyKey']);
    if (!Number.isSafeInteger(args.card) || args.card < 1) {
        fieldFail('card', args.card == null ? 'missing_field' : 'wrong_type', { example: { card: 144 } });
    }
    if (!['ios', 'android'].includes(args.platform)) {
        fieldFail('platform', args.platform == null ? 'missing_field' : 'invalid_value',
            { allowedValues: ['ios', 'android'], example: { platform: 'ios' } });
    }
    if (!Array.isArray(args.steps) || args.steps.length < 1 || args.steps.length > 12) {
        fieldFail('steps', 'invalid_value', { example: { steps: [{ action: 'screenshot' }] } });
    }
    const timeoutSec = args.timeoutSec === undefined ? 180 : args.timeoutSec;
    if (!Number.isSafeInteger(timeoutSec) || timeoutSec < 30 || timeoutSec > 600) {
        fieldFail('timeoutSec', 'invalid_value', { example: { timeoutSec: 180 } });
    }
    if (typeof args.idempotencyKey !== 'string' || !/^[A-Za-z0-9._-]{8,80}$/.test(args.idempotencyKey)) {
        fieldFail('idempotencyKey', args.idempotencyKey == null ? 'missing_field' : 'invalid_value',
            { pattern: '^[A-Za-z0-9._-]{8,80}$', example: { idempotencyKey: 'sim-144-1' } });
    }
    return { card: args.card, platform: args.platform, steps: args.steps.map(simStep),
        timeoutSec, idempotencyKey: args.idempotencyKey };
}

const VERBS = Object.assign(Object.create(null), {
    'muse.send': args => {
        shape(args, ['to', 'text']);
        return { to: museField(args.to), text: text(args.text, { required: true, max: 2000, field: 'text' }) };
    },
    'muse.wake': museArg,
    'muse.status': museArg,
    'dot.send': args => {
        shape(args, ['title', 'text']);
        return { title: text(args.title, { required: true, max: 80, field: 'title' }),
            text: text(args.text, { required: true, max: 4000, field: 'text' }) };
    },
    'dot.result': args => {
        shape(args, ['run']);
        if (typeof args.run !== 'string' || !/^[A-Za-z0-9._-]{1,100}$/.test(args.run)) {
            fieldFail('run', args.run == null ? 'missing_field' : 'invalid_value',
                { pattern: '^[A-Za-z0-9._-]{1,100}$', example: { run: 'run-1' } });
        }
        return { run: args.run };
    },
    'sim.run': simArgs,
    'pace.report': noArgs,
    'pace.kick': noArgs,
    'verifier.latest': noArgs,
    'console.pending': noArgs,
    'kids.deploy': args => {
        shape(args, ['app', 'branch']);
        if (!Object.hasOwn(KIDS_BRANCH, args.app)) {
            fieldFail('app', args.app == null ? 'missing_field' : 'invalid_value',
                { allowedValues: Object.keys(KIDS_BRANCH), example: { app: 'chinesewords' } });
        }
        // Branch is optional; when given it must be the app's default — no deploying arbitrary branches.
        if (args.branch !== undefined && args.branch !== KIDS_BRANCH[args.app]) {
            fieldFail('branch', 'invalid_value', { allowedValues: [KIDS_BRANCH[args.app]],
                example: { app: args.app, branch: KIDS_BRANCH[args.app] } });
        }
        return { app: args.app, branch: KIDS_BRANCH[args.app] };
    },
    'pr.merge': args => {
        shape(args, ['repo', 'number', 'head', 'card']);
        if (!MERGE_REPOS.includes(args.repo)) {
            fieldFail('repo', args.repo == null ? 'missing_field' : 'invalid_value',
                { allowedValues: MERGE_REPOS, example: { repo: MERGE_REPOS[0] } });
        }
        if (!Number.isSafeInteger(args.number) || args.number < 1) {
            fieldFail('number', args.number == null ? 'missing_field' : 'wrong_type',
                { actualType: typeof args.number, example: { number: 1 } });
        }
        if (typeof args.head !== 'string' || !/^[0-9a-f]{9}$/i.test(args.head)) {
            fieldFail('head', args.head == null ? 'missing_field' : 'invalid_value',
                { pattern: '^[0-9a-f]{9}$', example: { head: 'abcdef123' } });
        }
        if (args.card !== undefined && (!Number.isSafeInteger(args.card) || args.card < 1)) {
            fieldFail('card', 'wrong_type', { actualType: typeof args.card, example: { card: 1 } });
        }
        return { repo: args.repo, number: args.number, head: args.head.toLowerCase(),
            ...(args.card === undefined ? {} : { card: args.card }) };
    },
    // 12/19 (escalation 1472): muse's GitHub connector cannot push a merge commit (it only ever has one parent), so a PR
    // that conflicts with its base stayed CONFLICTING and went to Mac every time. pr.update: the Mac executor merges the
    // base into the PR's own branch (never a base branch; JSON unioned by id, tests/docs unioned, code conflicts refused).
    'pr.update': args => VERBS['pr.merge'](args),
    // 12/21 (escalation 3420, #456): muse's GitHub connector gets 403 "Must have admin rights" on Actions job logs, so nobody
    // but Mac could read an e2e job's passed/skipped split. ci.results: the Mac executor reads the job logs of one commit
    // (read-only) and reports each job's test totals and the most-skipped spec files.
    'ci.results': args => {
        shape(args, ['repo', 'head', 'card']);
        if (!MERGE_REPOS.includes(args.repo)) {
            fieldFail('repo', args.repo == null ? 'missing_field' : 'invalid_value',
                { allowedValues: MERGE_REPOS, example: { repo: MERGE_REPOS[1] } });
        }
        if (typeof args.head !== 'string' || !/^[0-9a-f]{9}$/i.test(args.head)) {
            fieldFail('head', args.head == null ? 'missing_field' : 'invalid_value',
                { pattern: '^[0-9a-f]{9}$', example: { head: 'abcdef123' } });
        }
        if (args.card !== undefined && (!Number.isSafeInteger(args.card) || args.card < 1)) {
            fieldFail('card', 'wrong_type', { actualType: typeof args.card, example: { card: 1 } });
        }
        return { repo: args.repo, head: args.head.toLowerCase(), ...(args.card === undefined ? {} : { card: args.card }) };
    },
    // 12/20 (observer): the seat escalated to Mac every time it had a process-review row to record ("代記值班": 13 rows,
    // 3 escalations in one hour). review.add: the Mac executor appends one row to the handbook's process-review.md itself.
    'review.add': args => {
        shape(args, ['symptom', 'cause', 'fix', 'check', 'status', 'card']);
        const out = {};
        for (const field of ['symptom', 'cause', 'fix', 'check']) out[field] = text(args[field], { required: true, max: 600, field });
        const status = text(args.status, { max: 60, field: 'status' });
        if (status) out.status = status;
        if (args.card !== undefined) {
            if (!Number.isSafeInteger(args.card) || args.card < 1) {
                fieldFail('card', 'wrong_type', { actualType: typeof args.card, example: { card: 1 } });
            }
            out.card = args.card;
        }
        return out;
    },
    escalate: args => {
        shape(args, ['text']);
        return { text: text(args.text, { required: true, max: 500, field: 'text' }) };
    },
    // v1.7 (12/17, Hank: relax what the seat escalates only for lack of access): GET /alerts is admin-only, so the
    // seat read, raised and closed hub alerts only by escalating to Mac. The Mac executor now does those three itself.
    'alert.list': noArgs,
    'alert.raise': args => {
        shape(args, ['slug', 'title', 'ask', 'note', 'images']);
        if (typeof args.slug !== 'string' || !ALERT_SLUG.test(args.slug)) {
            fieldFail('slug', args.slug == null ? 'missing_field' : 'invalid_value',
                { pattern: ALERT_SLUG.source, example: { slug: 'card15-decision' } });
        }
        const note = text(args.note, { max: 300, field: 'note' });
        // 12/21 Hank #350（警示直接掛圖）：images＝看板卡上的圖（附件網址），Mac 執行器建好警示後複製一份掛到警示自己名下
        //   （之後卡上的圖刪了、換了，警示的圖照樣在）。也可以建好後直接 POST /alert-images/human-<slug> 上傳。
        let images = null;
        if (args.images !== undefined) {
            const ATT = /^(?:https:\/\/eclawbot\.com)?(\/api\/aihankapps\/hub\/tasks\/\d{1,9}\/attachments\/\d{1,12})(?:\?[^\s]*)?$/;
            const example = { images: ['/api/aihankapps/hub/tasks/748/attachments/9301'] };
            if (!Array.isArray(args.images) || !args.images.length || args.images.length > 6) {
                fieldFail('images', Array.isArray(args.images) ? 'invalid_value' : 'wrong_type', { maxItems: 6, example });
            }
            images = args.images.map(u => {
                const m = typeof u === 'string' && ATT.exec(u.trim());
                if (!m) fieldFail('images', 'invalid_value', { pattern: ATT.source, example });
                return m[1];
            });
        }
        return { slug: args.slug, title: text(args.title, { required: true, max: 80, field: 'title' }),
            ask: text(args.ask, { required: true, max: 600, field: 'ask' }), ...(note ? { note } : {}), ...(images ? { images } : {}) };
    },
    // 12/18 (escalation 1248): muse's GitHub connector cannot push binaries, so audio/art/screenshots went to Mac as
    // zips or stayed as .b64 text. The seat now sends assets.decode: the Mac executor decodes the PR's "<name>.b64"
    // files under `prefix` into real binaries and pushes them back to the PR's own branch (never a base branch).
    'assets.decode': args => {
        // 12/19 (escalation 1383): `all: true` decodes every .b64 under `prefix` in the PR's head commit, including ones
        // already merged into the base (cw#203 merged 1,678 undecoded files); the executor skips folders the app reads as .b64.
        shape(args, ['repo', 'number', 'head', 'prefix', 'card', 'all']);
        if (args.all !== undefined && typeof args.all !== 'boolean') {
            fieldFail('all', 'wrong_type', { actualType: typeof args.all, example: { all: true } });
        }
        if (!DECODE_REPOS.includes(args.repo)) {
            fieldFail('repo', args.repo == null ? 'missing_field' : 'invalid_value',
                { allowedValues: DECODE_REPOS, example: { repo: MERGE_REPOS[1] } });
        }
        if (!Number.isSafeInteger(args.number) || args.number < 1) {
            fieldFail('number', args.number == null ? 'missing_field' : 'wrong_type',
                { actualType: typeof args.number, example: { number: 1 } });
        }
        if (typeof args.head !== 'string' || !/^[0-9a-f]{9}$/i.test(args.head)) {
            fieldFail('head', args.head == null ? 'missing_field' : 'invalid_value',
                { pattern: '^[0-9a-f]{9}$', example: { head: 'abcdef123' } });
        }
        // 12/24 急件 4537：EClaw 的作品集、介紹頁圖片在 backend/public/AiHankApps/ 底下；其他後端路徑照舊不收
        // 12/25：EClaw 多收 backend/public/shared/（i18n.js 太大，muse 只推得了 .b64）。執行器 lib/policy.mjs 要放行同一組
        const prefixRe = DECODE_PREFIX[args.repo] || /^(public|docs|assets|src\/assets|backend\/public\/AiHankApps)\/[A-Za-z0-9_./@+-]{0,200}$/;
        if (typeof args.prefix !== 'string' || !prefixRe.test(args.prefix) || /(^|\/)\.\.?(\/|$)/.test(args.prefix)) {
            fieldFail('prefix', args.prefix == null ? 'missing_field' : 'invalid_value',
                { pattern: prefixRe.source, example: { prefix: args.repo in DECODE_ONLY_PREFIX ? 'client/public/features/' : 'public/art/nani-g1-a-l01/' } });
        }
        if (args.card !== undefined && (!Number.isSafeInteger(args.card) || args.card < 1)) {
            fieldFail('card', 'wrong_type', { actualType: typeof args.card, example: { card: 1 } });
        }
        return { repo: args.repo, number: args.number, head: args.head.toLowerCase(), prefix: args.prefix,
            ...(args.card === undefined ? {} : { card: args.card }), ...(args.all === true ? { all: true } : {}) };
    },
    // 12/21 Hank（急件 3333）：「以後任何警示正在被處理, 必須要馬上標註"正在處理中", 請 Hank 知悉即可」：
    //   值班開始處理一則警示就送 alert.working，Mac 執行器在那則警示的標題、說明最前面標「正在處理中」（原本的說明留在後面）
    'alert.working': args => {
        shape(args, ['id', 'note']);
        if (typeof args.id !== 'string' || !ALERT_ID.test(args.id)) {
            fieldFail('id', args.id == null ? 'missing_field' : 'invalid_value',
                { pattern: ALERT_ID.source, example: { id: 'human-card15-decision' } });
        }
        return { id: args.id, note: text(args.note, { required: true, max: 300, field: 'note' }) };
    },
    'alert.resolve': args => {
        shape(args, ['id', 'note']);
        if (typeof args.id !== 'string' || !ALERT_ID.test(args.id)) {
            fieldFail('id', args.id == null ? 'missing_field' : 'invalid_value',
                { pattern: ALERT_ID.source, example: { id: 'human-card15-decision' } });
        }
        return { id: args.id, note: text(args.note, { required: true, max: 300, field: 'note' }) };
    },
});
// 12/28 急件 6578：值班送 escalate 多帶了 card，又為了試 review.add 的欄位送出一筆空白檢討。
//   以前的錯誤只講錯的那一格，範例也只有那一格 → 任何一種指令格式錯，都把那個指令的必填、選填和一份可以照抄的完整範例一起回。
//   範例全是編的，不放真的卡號、內容或人名；測試會把每一份範例真的送過同一套檢查。
const EXAMPLE_REPO = MERGE_REPOS[0], EXAMPLE_HEAD = 'abcdef123';
const VERB_HELP = Object.assign(Object.create(null), {
    'muse.send': { required: ['to', 'text'], example: { to: 'muse-1', text: '看板 #1：請貼目前做到哪一步' } },
    'muse.wake': { required: ['to'], example: { to: 'muse-1' } },
    'muse.status': { required: ['to'], example: { to: 'muse-1' } },
    'dot.send': { required: ['title', 'text'], example: { title: '複核範例', text: '請看看板 #1 的附件，回通過或不通過' } },
    'dot.result': { required: ['run'], example: { run: 'run-1' } },
    'sim.run': { required: ['card', 'platform', 'steps', 'idempotencyKey'], optional: ['timeoutSec'],
        example: { card: 1, platform: 'ios', steps: [{ action: 'open', url: 'https://example.com/' }, { action: 'screenshot' }], idempotencyKey: 'sim-example-1' } },
    'pace.report': {}, 'pace.kick': {}, 'verifier.latest': {}, 'console.pending': {}, 'alert.list': {},
    'kids.deploy': { required: ['app'], optional: ['branch'], example: { app: 'chinesewords' } },
    'pr.merge': { required: ['repo', 'number', 'head'], optional: ['card'], example: { repo: EXAMPLE_REPO, number: 1, head: EXAMPLE_HEAD, card: 1 } },
    'pr.update': { required: ['repo', 'number', 'head'], optional: ['card'], example: { repo: EXAMPLE_REPO, number: 1, head: EXAMPLE_HEAD, card: 1 } },
    'ci.results': { required: ['repo', 'head'], optional: ['card'], example: { repo: EXAMPLE_REPO, head: EXAMPLE_HEAD, card: 1 } },
    'review.add': { required: ['symptom', 'cause', 'fix', 'check'], optional: ['status', 'card'],
        example: { symptom: '發生什麼', cause: '為什麼會這樣', fix: '改了哪裡', check: '怎麼確認不再犯', status: '已改', card: 1 } },
    escalate: { required: ['text'], example: { text: '看板 #1：請 Mac 做什麼、資料在哪一則、做完交給誰' } },   // 卡號寫在 text 裡，沒有 card 這一格
    'alert.raise': { required: ['slug', 'title', 'ask'], optional: ['note', 'images'],
        example: { slug: 'card1-example', title: '要決定的事', ask: '請選 A 或 B', note: '補充說明' } },
    'assets.decode': { required: ['repo', 'number', 'head', 'prefix'], optional: ['card', 'all'],
        example: { repo: EXAMPLE_REPO, number: 1, head: EXAMPLE_HEAD, prefix: 'public/example/', card: 1 } },
    'alert.working': { required: ['id', 'note'], example: { id: 'human-card1-example', note: '正在查原因' } },
    'alert.resolve': { required: ['id', 'note'], example: { id: 'human-card1-example', note: '原因和處理結果' } },
});
function verbFormat(verb) {
    const { required = [], optional = [], example = {} } = VERB_HELP[verb] || {};
    return { verb, requiredFields: required, optionalFields: optional, ...(MAX_LENGTH[verb] ? { maxLength: MAX_LENGTH[verb] } : {}), example: { verb, args: example },
        hint: '這次沒有送出。照 example 改好 args 再送一次；不要用假內容試欄位，格式對了就會真的執行。' };
}
// 12/29: 176 refusals in a day, most of them an empty command (or a made-up verb) sent only to read the format out of the
// refusal. Reading it is its own request now, and a refusal without a known verb carries every format at once.
const MAX_LENGTH = { 'muse.send': { text: 2000 }, 'dot.send': { title: 80, text: 4000 }, 'review.add': { symptom: 600, cause: 600, fix: 600, check: 600, status: 60 },
    escalate: { text: 500 }, 'alert.raise': { title: 80, ask: 600, note: 300 }, 'alert.working': { note: 300 }, 'alert.resolve': { note: 300 } };
const FORMATS_AT = 'GET /api/aihankapps/hub/commands/formats';
// One line per command, on the seat the holder reads at the start of every round: the format is there before it is needed.
const FORMAT_LINES = () => ({ how: 'POST /api/aihankapps/hub/commands，內容照抄下面一行再改。commandsEnabled 是 true 就送得出去，不用先送空的或假的去試',
    lines: Object.fromEntries(Object.keys(VERBS).map(verb => [verb, JSON.stringify(verbFormat(verb).example)])) });
const allFormats = () => Object.keys(VERBS).map(verb => { const { hint: _hint, ...format } = verbFormat(verb); return format; });
// What to change, in one sentence. Field names only, never what was written in them.
function howToFix(verb, detail) {
    const { required = [], optional = [] } = VERB_HELP[verb] || {}, at = detail.field || '';
    if (detail.reason === 'extra_fields') return '拿掉 ' + detail.extraFields.join('、') + '：' + verb + ' 的 args 只收 ' + ([...required, ...optional].join('、') || '空的 {}');
    if (detail.reason === 'text_too_long') return at + ' 有 ' + detail.length + ' 字，最多 ' + detail.maxLength + ' 字，縮短 ' + (detail.length - detail.maxLength) + ' 字以上再送';
    if (detail.reason === 'missing_field') return 'args 少了 ' + at + '。' + verb + ' 必填：' + required.join('、');
    return at + ' 的格式不對，照 example 寫';
}
// `card` goes beside `args` in muse.send and inside `args` everywhere else, which is easy to mix up. The meaning is the same
// in both places, so it is moved to where it belongs instead of being refused.
function placeCard(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || !body.args || typeof body.args !== 'object' || Array.isArray(body.args)) return body;
    if (body.verb === 'muse.send') {
        const args = { ...body.args }, top = { ...body };
        for (const key of SEND_META) if (key in args && !(key in body)) { top[key] = args[key]; delete args[key]; }
        return { ...top, args };
    }
    const help = typeof body.verb === 'string' && Object.hasOwn(VERBS, body.verb) ? VERB_HELP[body.verb] : null;
    if (!('card' in body) || 'card' in body.args || !help || !(help.optional || []).includes('card')) return body;
    const { card, ...rest } = body;
    return { ...rest, args: { ...body.args, card } };
}
function validateCommand(body) {
    try { return checkCommand(body); } catch (error) {
        if (error.code !== 'COMMANDER_SHAPE') throw error;
        const verb = body && typeof body.verb === 'string' && Object.hasOwn(VERBS, body.verb) ? body.verb : null;
        // `writeLikeThis` comes first: a reader that shows only the start of the answer still gets something that works.
        error.detail = verb ? { writeLikeThis: verbFormat(verb).example, ...error.detail, fix: error.detail.top ? '最外層只放 verb 和 args，其他欄位放進 args' : howToFix(verb, error.detail), format: verbFormat(verb), formatsAt: FORMATS_AT }
            : { writeLikeThis: verbFormat('muse.send').example, ...error.detail, fix: 'verb 沒寫或寫錯。要看格式用 ' + FORMATS_AT + '（不會被記成退回），不要送空的來問', formats: allFormats(), formatsAt: FORMATS_AT };
        delete error.detail.top;
        throw error;
    }
}
function checkCommand(body) {
    try { shape(body, ['verb', 'args']); } catch (error) { if (error.detail) error.detail.top = true; throw error; }
    // hasOwn, not truthiness: 'constructor'/'toString' must not reach a prototype member.
    if (typeof body.verb !== 'string' || !Object.hasOwn(VERBS, body.verb)) {
        fieldFail('verb', body.verb == null ? 'missing_field' : 'invalid_value',
            { allowedValues: Object.keys(VERBS),
                example: { verb: 'muse.send', args: { to: 'muse-1', text: '…' } } });
    }
    return { verb: body.verb, args: VERBS[body.verb](body.args ?? {}) };
}

// ---- storage ----------------------------------------------------------------------------------------------------
async function transaction(pool, work) {
    const client = await pool.connect();
    let badConnection;
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { badConnection = rollbackError; }
        throw error;
    } finally {
        client.release(badConnection);
    }
}
const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
    if (!preparations.has(pool)) {
        // Serialize the lazy schema creation across processes, like the task board module.
        const promise = transaction(pool, async client => {
            await client.query('SELECT pg_advisory_xact_lock(29424730)');
            for (const sql of SCHEMA) await client.query(sql);
        }).catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}
const isoMs = date => (date == null ? null : new Date(date).getTime());

async function seatRow(pool) {
    await prepare(pool);
    return (await pool.query(`SELECT * FROM ${SEAT_TABLE} WHERE id = 1`)).rows[0] ||
        { holder: null, since: null, by: null, handbook_version: null, version: 0, commands_enabled: false };
}
async function currentHolder(pool) {
    try { return (await seatRow(pool)).holder || null; } catch (_) { return null; }
}
// Usage for one muse from the agents snapshot the hub already stores; null when it cannot be read.
async function usageOf(pool, muse, now = Date.now) {
    try {
        const row = (await pool.query("SELECT detail, collected_at FROM aihankapps_hub_sources WHERE id = 'agents'")).rows[0];
        const collected = row && isoMs(row.collected_at);
        if (collected === null || now() - collected > USAGE_MAX_AGE_MS) return null; // stale snapshot: unreadable
        const nodes = row && row.detail && row.detail.agents && row.detail.agents.nodes;
        if (!Array.isArray(nodes)) return null;
        const node = nodes.find(n => n && (n.label === muse || n.id === muse));
        if (!node || !node.usage || typeof node.usage.leftPct !== 'number') return null;
        return { leftPct: node.usage.leftPct, extraLeft: typeof node.usage.extraLeft === 'number' ? node.usage.extraLeft : null };
    } catch (_) { return null; }
}
function eligible(usage) {
    return !!usage && (usage.leftPct >= MIN_LEFT_PCT || (usage.extraLeft !== null && usage.extraLeft >= MIN_EXTRA_LEFT));
}
async function presentSeat(pool, row, now = Date.now) {
    const desk = await deputy.current(pool, row.holder || null, now);
    const usage = row.holder ? await usageOf(pool, row.holder, now) : null;
    // Queued commands from a previous holder stay queued (B): the executor refuses them before running,
    // because a command it already picked up must be able to report its real result.
    const stale = (await pool.query(`SELECT COUNT(*)::int AS n FROM ${COMMAND_TABLE}
        WHERE state = 'queued' AND requested_by LIKE 'muse-%' AND requested_by IS DISTINCT FROM $1 AND NOT (requested_by = ANY($2))`,
    [row.holder || null, desk ? desk.deputies : []])).rows[0];
    const history = (await pool.query(`SELECT * FROM ${HISTORY_TABLE} ORDER BY id DESC LIMIT 5`)).rows
        .map(h => ({ at: isoMs(h.at), by: h.by, from: h.from_holder || null, to: h.to_holder || null, note: h.note || null }));
    // Who has read which handbook version, so the console can keep standby readers of the current version
    // (12/18: an automatic handover failed because no eligible muse had read v4).
    const handbookReads = (await pool.query(`SELECT muse, version, at FROM ${READ_TABLE} ORDER BY muse`)).rows
        .map(r => ({ muse: r.muse, version: r.version, at: isoMs(r.at) }));
    return {
        holder: row.holder || null, since: isoMs(row.since), by: row.by || null,
        handbookVersion: row.handbook_version ?? null, handbookCurrent: row.handbook_current ?? null,
        version: row.version, commandsEnabled: row.commands_enabled === true,
        eligible: row.holder ? eligible(usage) : null, usage, history, handbookReads, staleQueued: stale ? stale.n : 0,
        ...(desk ? { deputies: deputy.presentDesk(desk) } : {}), commandFormats: FORMAT_LINES(),
    };
}

async function setSeat(pool, actor, body, { now = Date.now, disabled = mailbox.disabledOf() } = {}) {
    shape(body, ['to', 'note']);
    const note = text(body.note, { max: 500, field: 'note' });
    const row = await seatRow(pool);
    if (!['admin', 'commander'].includes(actor) && actor !== row.holder) fail('COMMANDER_FORBIDDEN');
    const to = body.to ?? null;
    let handbookVersion = null;
    if (to !== null) {
        if (!isMuse(to) || disabled.has(to)) fail('COMMANDER_INELIGIBLE');
        if (!eligible(await usageOf(pool, to, now))) fail('COMMANDER_INELIGIBLE');
        const read = (await pool.query(`SELECT version FROM ${READ_TABLE} WHERE muse = $1`, [to])).rows[0];
        handbookVersion = read ? read.version : null;
        // Non-admin handover requires the next holder to have read exactly the current handbook version
        // (shadow duty is confirmed by Claude by hand, not here — SPEC v1.3). With no current version set,
        // nobody can have read it, so the handover is refused until commander/admin declares one.
        if (actor !== 'admin') {
            if (row.handbook_current == null) fail('COMMANDER_INELIGIBLE', '還沒設定目前手冊版本');
            if (handbookVersion !== row.handbook_current) fail('COMMANDER_INELIGIBLE');
        }
    }
    const updated = await transaction(pool, async client => {
        const seat = (await client.query(`UPDATE ${SEAT_TABLE} SET holder = $1, since = $2, by = $3,
            handbook_version = $4, version = version + 1 WHERE id = 1 RETURNING *`,
        [to, to ? new Date(now()) : null, actor, handbookVersion])).rows[0];
        await client.query(`INSERT INTO ${HISTORY_TABLE} (at, by, from_holder, to_holder, note)
            VALUES ($1, $2, $3, $4, $5) RETURNING *`, [new Date(now()), actor, row.holder, to, note]);
        // The old holder's queued commands are NOT refused here (B): one may already be running on the
        // executor, and refusing it would lose the real result. The executor checks the sender is still
        // the holder before running each queued command and refuses stale ones itself.
        return seat;
    });
    return presentSeat(pool, updated, now);
}

// Which of these Muses have not read the current handbook (used when naming deputies).
async function unreadHandbook(pool, muses) {
    const version = (await seatRow(pool)).handbook_current ?? null;
    if (version === null) return { unread: muses, version };
    const read = new Set((await pool.query(`SELECT muse, version, at FROM ${READ_TABLE} ORDER BY muse`)).rows.filter(r => r.version === version).map(r => r.muse));
    return { unread: muses.filter(muse => !read.has(muse)), version };
}

async function markHandbook(pool, actor, body) {
    shape(body, ['version', 'current']);
    const validVersion = v => Number.isSafeInteger(v) && v >= 1 && v <= 999;
    if (body.current !== undefined) {
        // Only commander/admin declare which handbook version is current.
        if (!['commander', 'admin'].includes(actor)) fail('COMMANDER_FORBIDDEN');
        if (!validVersion(body.current) || body.version !== undefined) fail('COMMANDER_SHAPE');
        await prepare(pool);
        const row = (await pool.query(`UPDATE ${SEAT_TABLE} SET handbook_current = $1 WHERE id = 1 RETURNING *`,
            [body.current])).rows[0];
        return { current: row.handbook_current };
    }
    if (!isMuse(actor)) fail('COMMANDER_FORBIDDEN');
    if (!validVersion(body.version)) fail('COMMANDER_SHAPE');
    const seat = await seatRow(pool);
    // No current version declared: a self-reported read cannot be checked, so it is refused outright.
    if (seat.handbook_current == null || body.version > seat.handbook_current) fail('COMMANDER_SHAPE');
    await prepare(pool);
    // The read record only moves forward: reporting an older version never moves it back. The one
    // exception is reporting exactly the current version, which is stored as-is — handover requires
    // an exact match, so a record left above a lowered current version must be correctable.
    const read = (await pool.query(`INSERT INTO ${READ_TABLE} (muse, version) VALUES ($1, $2)
        ON CONFLICT (muse) DO UPDATE SET
            version = CASE WHEN EXCLUDED.version = $3 THEN EXCLUDED.version
                ELSE GREATEST(${READ_TABLE}.version, EXCLUDED.version) END,
            at = CASE WHEN EXCLUDED.version >= ${READ_TABLE}.version THEN NOW() ELSE ${READ_TABLE}.at END
        RETURNING muse, version`, [actor, body.version, seat.handbook_current])).rows[0];
    await pool.query(`UPDATE ${SEAT_TABLE} SET handbook_version = $2
        WHERE id = 1 AND holder = $1 RETURNING *`, [actor, read.version]);
    return { muse: actor, version: read.version };
}

async function setSwitch(pool, actor, body, now = Date.now) {
    if (actor !== 'admin') fail('COMMANDER_FORBIDDEN');
    shape(body, ['enabled']);
    if (typeof body.enabled !== 'boolean') fail('COMMANDER_SHAPE');
    await prepare(pool);
    const row = (await pool.query(`UPDATE ${SEAT_TABLE} SET commands_enabled = $1 WHERE id = 1 RETURNING *`,
        [body.enabled])).rows[0];
    return presentSeat(pool, row, now);
}

// v1.2 executor fields, exactly: { id, verb, args, by, createdAt, state, output }.
function presentCommand(row) {
    return {
        id: Number(row.id), verb: row.verb, args: row.args, by: row.requested_by,
        createdAt: isoMs(row.created_at), state: row.state, output: row.output ?? null,
    };
}
// Only an explicit true opens the queue; an unreadable seat row counts as off (v1.2).
async function commandsEnabled(pool) {
    try { return (await seatRow(pool)).commands_enabled === true; } catch (_) { return false; }
}

// #103: a 429 says how much is left (0) and when the oldest entry leaves the window.
function rateLimitDetail(scope, limit, used, oldestMs, nowMs, windowMs = HOUR_MS) {
    return { reason: 'rate_limit', scope, limit, used, remaining: Math.max(0, limit - used),
        nextAvailableAt: oldestMs == null ? null : oldestMs + windowMs,
        retryAfterSeconds: oldestMs == null ? null
            : Math.max(0, Math.ceil((oldestMs + windowMs - nowMs) / 1000)) };
}
// 副指揮試行: a message may carry which card it is about, why, and what the sender had seen. They are kept in the desk records;
// the queued command itself keeps its fixed { to, text } shape. Without `card` the numbers written as 「看板 #N」 are used.
const SEND_META = ['card', 'reason', 'seenEvent', 'basis'];
function splitSend(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || body.verb !== 'muse.send') return { body, meta: {} };
    const rest = { ...body }, meta = {};
    for (const key of SEND_META) if (key in rest) { meta[key] = rest[key]; delete rest[key]; }
    return { body: rest, meta };
}
function sendCards(meta, message) {
    if (meta.card !== undefined && meta.card !== null) {
        if (!Number.isSafeInteger(meta.card) || meta.card < 1) fieldFail('card', 'wrong_type', { actualType: typeof meta.card, example: { card: 1234 } });
        return [meta.card];
    }
    return [...new Set([...message.matchAll(/(?:看板|任務|卡片?)\s*[#＃]\s*(\d{1,7})(?!\d)/g)].map(m => Number(m[1])))].sort((a, b) => a - b).slice(0, 10);
}
async function createCommand(pool, actor, raw, { now = Date.now } = {}) {
    const { body, meta } = splitSend(placeCard(friendly.tidyCommand(raw, VERB_HELP, SEND_META)));
    const check = () => { try { return validateCommand(body); } catch (error) { if (error.code === 'COMMANDER_SHAPE' && error.detail) error.detail.sent = friendly.sentNames(raw); throw error; } };
    const row = await seatRow(pool);
    const desk = await deputy.current(pool, row.holder || null, now);
    if (!desk || !deputy.roleOf(desk, actor)) return queueCommand(pool, actor, check(), row, { now });
    const send = !!body && body.verb === 'muse.send', reason = send ? deputy.textOf(meta.reason, 'reason') : null, step = send ? deputy.metaOf(meta) : {};
    const verb = body && typeof body.verb === 'string' ? body.verb.slice(0, 40) : null;
    return deputy.guarded(pool, desk, actor, { action: send ? 'send' : 'command:' + verb, reason, basis: step.basis }, async () => {
        const asDeputy = deputy.isDeputy(desk, actor);
        if (asDeputy && !send) {
            deputy.stop('DESK_FORBIDDEN', { reason: 'deputy_verb', verb, allowed: ['muse.send'],
                hint: '副指揮只能送 muse.send。合併、部署、給 Mac 的急件、發警示、換值班只有總指揮' + (row.holder ? '（' + row.holder + '）' : '') + '能做，請在卡上留言請總指揮送。' });
        }
        const input = check();
        const cards = send ? sendCards(meta, input.args.text) : [];
        if (asDeputy && !cards.length) {
            deputy.stop('DESK_SHAPE', { field: 'card', reason: 'card_required', hint: '副指揮傳話要帶是哪張卡：加 card（卡號數字），或在內容寫「看板 #卡號」。',
                example: { verb: 'muse.send', card: 1234, reason: '停了兩小時沒動，問進度', args: { to: 'muse-5', text: '看板 #1234 …' } } });
        }
        return queueCommand(pool, actor, input, row, { now, desk, cards, reason, step, named: meta.card != null });
    });
}
async function queueCommand(pool, actor, input, row, { now, desk = null, cards = [], reason = null, step = {}, named = false }) {
    const asDeputy = deputy.isDeputy(desk, actor);
    if (actor !== 'commander' && actor !== row.holder && !asDeputy) fail('COMMANDER_FORBIDDEN');
    if (!(await commandsEnabled(pool))) fail('COMMANDS_DISABLED');
    // Count and insert in one locked transaction so parallel requests cannot both pass the cap.
    const created = await transaction(pool, async client => {
        await client.query('SELECT pg_advisory_xact_lock(29424731)');
        const counts = (await client.query(`SELECT verb, COUNT(*)::int AS n, MIN(created_at) AS oldest
            FROM ${COMMAND_TABLE} WHERE created_at >= $1 AND sender_role IS NULL GROUP BY verb`, [new Date(now() - HOUR_MS)])).rows;
        const byVerb = Object.fromEntries(counts.map(r => [r.verb, r.n]));
        const counted = counts.filter(r => !UNCOUNTED_VERBS.has(r.verb));
        const total = counted.reduce((sum, r) => sum + r.n, 0);
        const verbLimit = { 'pr.merge': LIMITS.merge, 'pace.kick': LIMITS.paceKick, 'sim.run': LIMITS.sim, 'muse.send': LIMITS.museSend }[input.verb];
        if (asDeputy) await assertDeputySends(client, actor, now);
        else if (verbLimit !== undefined && (byVerb[input.verb] || 0) >= verbLimit) {
            const row = counts.find(r => r.verb === input.verb);
            fail('COMMANDER_RATE_LIMIT', undefined,
                rateLimitDetail(input.verb, verbLimit, byVerb[input.verb], isoMs(row && row.oldest), now()));
        }
        if (!UNCOUNTED_VERBS.has(input.verb) && total >= LIMITS.total) {
            const oldest = counted.reduce((min, r) => {
                const at = isoMs(r.oldest);
                return at !== null && (min === null || at < min) ? at : min;
            }, null);
            fail('COMMANDER_RATE_LIMIT', undefined,
                rateLimitDetail('total', LIMITS.total, total, oldest, now()));
        }
        if (input.verb === 'sim.run') {
            const existing = (await client.query(`SELECT * FROM ${COMMAND_TABLE}
                WHERE verb = 'sim.run' AND requested_by = $1 AND args->>'idempotencyKey' = $2
                ORDER BY id ASC LIMIT 1`, [actor, input.args.idempotencyKey])).rows[0];
            if (existing) {
                if (JSON.stringify(existing.args) !== JSON.stringify(input.args)) fail('COMMANDER_CONFLICT');
                return existing;
            }
        }
        // Cards that do not exist (a PR number written as 任務 #N) are skipped, unless the sender named the card on purpose.
        const known = cards.length ? (await client.query('SELECT id FROM aihankapps_hub_tasks WHERE id = ANY($1::bigint[]) ORDER BY id', [cards])).rows.map(card => Number(card.id)) : [];
        if ((named || asDeputy) && !known.length) deputy.stop('DESK_NOT_FOUND', { field: 'card', hint: '找不到這張卡。' });
        const steps = [];
        for (const taskId of known) steps.push(await deputy.begin(client, desk, actor, { taskId, action: 'send', reason, ...step, strict: asDeputy || named }));
        const command = (await client.query(`INSERT INTO ${COMMAND_TABLE} (verb, args, requested_by, created_at, sender_role)
            VALUES ($1, $2::jsonb, $3, $4, $5) RETURNING *`,
        [input.verb, JSON.stringify(input.args), actor, new Date(now()), asDeputy ? 'deputy' : null])).rows[0];
        for (const one of steps) await deputy.finish(client, desk, one, { commandId: Number(command.id), detail: { to: input.args.to } });
        return command;
    });
    return presentCommand(created);
}
async function assertDeputySends(client, actor, now) {
    const rows = (await client.query(`SELECT requested_by, COUNT(*)::int AS n, MIN(created_at) AS oldest FROM ${COMMAND_TABLE}
        WHERE created_at >= $1 AND sender_role = 'deputy' GROUP BY requested_by`, [new Date(now() - HOUR_MS)])).rows;
    const mine = rows.find(r => r.requested_by === actor), all = rows.reduce((sum, r) => sum + r.n, 0);
    if (mine && mine.n >= LIMITS.deputySend) {
        fail('COMMANDER_RATE_LIMIT', undefined, rateLimitDetail('deputy:' + actor, LIMITS.deputySend, mine.n, isoMs(mine.oldest), now()));
    }
    if (all >= LIMITS.deputySendAll) {
        fail('COMMANDER_RATE_LIMIT', undefined, rateLimitDetail('deputies', LIMITS.deputySendAll, all, Math.min(...rows.map(r => isoMs(r.oldest))), now()));
    }
}

async function listCommands(pool, actor, query) {
    await prepare(pool);
    const keys = Object.keys(query);
    if (keys.length === 1 && query.state === 'queued') {
        if (actor !== 'console') fail('COMMANDER_FORBIDDEN');
        const rows = (await pool.query(`SELECT * FROM ${COMMAND_TABLE} WHERE state = $1 ORDER BY id ASC LIMIT 50`,
            ['queued'])).rows;
        return { commands: rows.map(presentCommand), commandsEnabled: await commandsEnabled(pool) };
    }
    if (keys.length === 1 && query.mine === '1') {
        const row = await seatRow(pool);
        if (actor !== 'commander' && actor !== row.holder && !deputy.isDeputy(await deputy.current(pool, row.holder || null), actor)) fail('COMMANDER_FORBIDDEN');
        const rows = (await pool.query(`SELECT * FROM ${COMMAND_TABLE} WHERE requested_by = $1
            ORDER BY id DESC LIMIT 50`, [actor])).rows;
        return { commands: rows.map(presentCommand), commandsEnabled: row.commands_enabled === true };
    }
    if (keys.length === 1 && query.recent === '50') {
        if (actor !== 'admin') fail('COMMANDER_FORBIDDEN');
        const rows = (await pool.query(`SELECT * FROM ${COMMAND_TABLE} ORDER BY id DESC LIMIT 50`)).rows;
        return { commands: rows.map(presentCommand), commandsEnabled: await commandsEnabled(pool) };
    }
    fail('COMMANDER_SHAPE');
}

// #144: the runner claims a queued command (queued -> running) before running it, so the Mac
// executor's 60s sweep and a second runner cannot both take the same sim.run. Console only.
async function claimCommand(pool, actor, id) {
    if (actor !== 'console') fail('COMMANDER_FORBIDDEN');
    if (!(await commandsEnabled(pool))) fail('COMMANDS_DISABLED');
    await prepare(pool);
    const updated = (await pool.query(`UPDATE ${COMMAND_TABLE} SET state = 'running'
        WHERE id = $1 AND state = 'queued' RETURNING *`, [id])).rows[0];
    if (!updated) {
        const exists = (await pool.query(`SELECT 1 FROM ${COMMAND_TABLE} WHERE id = $1`, [id])).rows[0];
        fail(exists ? 'COMMANDER_CONFLICT' : 'COMMANDER_NOT_FOUND');
    }
    return presentCommand(updated);
}
async function commandResult(pool, actor, id, body, { now = Date.now } = {}) {
    if (actor !== 'console') fail('COMMANDER_FORBIDDEN');
    shape(body, ['state', 'output']);
    if (!['done', 'refused', 'failed'].includes(body.state)) fail('COMMANDER_SHAPE');
    if (typeof body.output !== 'string' || body.output.length > OUTPUT_MAX) fail('COMMANDER_SHAPE');
    // Control characters become spaces (newline/tab kept): refusing the whole result would strand the
    // command in the queue forever.
    const output = body.output.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
    await prepare(pool);
    const updated = (await pool.query(`UPDATE ${COMMAND_TABLE} SET state = $2, output = $3, completed_at = $4
        WHERE id = $1 AND state IN ('queued', 'running') RETURNING *`,
    [id, body.state, maskSecrets(output), new Date(now())])).rows[0];
    if (!updated) {
        const exists = (await pool.query(`SELECT 1 FROM ${COMMAND_TABLE} WHERE id = $1`, [id])).rows[0];
        fail(exists ? 'COMMANDER_CONFLICT' : 'COMMANDER_NOT_FOUND');
    }
    return presentCommand(updated);
}

function presentReview(row) {
    return {
        id: Number(row.id), repo: row.repo, pr: row.pr, head: row.head, verdict: row.verdict,
        note: row.note ?? null, by: row.reviewer, createdAt: isoMs(row.created_at),
    };
}
async function createReview(pool, actor, body, { now = Date.now } = {}) {
    if (!isMuse(actor) && actor !== 'commander') fail('COMMANDER_FORBIDDEN');
    shape(body, ['repo', 'pr', 'head', 'verdict', 'note']);
    if (typeof body.repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(body.repo)) {
        fieldFail('repo', body.repo == null ? 'missing_field' : 'invalid_value',
            { pattern: 'owner/repo', example: { repo: 'HankHuang0516/EClaw' } });
    }
    if (!Number.isSafeInteger(body.pr) || body.pr < 1) {
        fieldFail('pr', body.pr == null ? 'missing_field' : 'wrong_type', { actualType: typeof body.pr, example: { pr: 1 } });
    }
    if (typeof body.head !== 'string' || !/^[0-9a-f]{40}$/i.test(body.head)) { // full SHA (v1.2); executor compares
        fieldFail('head', body.head == null ? 'missing_field' : 'invalid_value',
            { pattern: '^[0-9a-f]{40}$', example: { head: 'a'.repeat(40) } });
    }
    if (!['ship', 'fix'].includes(body.verdict)) {
        fieldFail('verdict', body.verdict == null ? 'missing_field' : 'invalid_value',
            { allowedValues: ['ship', 'fix'], example: { verdict: 'ship' } });
    }
    const note = text(body.note, { max: 2000, field: 'note' });
    await prepare(pool);
    const created = (await pool.query(`INSERT INTO ${REVIEW_TABLE} (repo, pr, head, verdict, note, reviewer, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [body.repo, body.pr, body.head.toLowerCase(), body.verdict, note, actor, new Date(now())])).rows[0];
    return presentReview(created);
}
async function listReviews(pool, actor, query) {
    const row = await seatRow(pool);
    if (!['console', 'commander', 'admin'].includes(actor) && actor !== row.holder) fail('COMMANDER_FORBIDDEN');
    const pr = Number(query.pr);
    if (typeof query.repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(query.repo) ||
        !Number.isSafeInteger(pr) || pr < 1 || Object.keys(query).some(k => !['repo', 'pr'].includes(k))) fail('COMMANDER_SHAPE');
    const rows = (await pool.query(`SELECT * FROM ${REVIEW_TABLE} WHERE repo = $1 AND pr = $2
        ORDER BY id DESC`, [query.repo, pr])).rows; // every record for the PR; the executor matches head
    return rows.map(presentReview);
}

// Escalate sink (v1.3): POST /alerts kind commander-escalate. Only console/commander write — the holder goes
// through the escalate verb so every emergency is tied to a queued command; `by` is read from that command
// record, never from the request. The switch gates console writes, and an hourly cap stops alert flooding.
async function createEscalation(pool, actor, body, { now = Date.now } = {}) {
    await prepare(pool);
    if (!['commander', 'console'].includes(actor)) fail('COMMANDER_FORBIDDEN');
    shape(body, ['kind', 'text', 'commandId', 'title', 'taskId', 'pr', 'head']);
    if (body.kind !== 'commander-escalate') fail('COMMANDER_SHAPE');
    // commandId is a number from the executor; a pure-digit string is accepted too so both sides stay robust.
    const commandId = typeof body.commandId === 'string' && /^\d+$/.test(body.commandId)
        ? Number(body.commandId) : body.commandId;
    if (!Number.isSafeInteger(commandId) || commandId < 1) fail('COMMANDER_SHAPE');
    if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > ESCALATE_ALERT_TEXT_MAX || CONTROL.test(body.text)) fail('COMMANDER_SHAPE');
    if (actor === 'console' && !(await commandsEnabled(pool))) fail('COMMANDS_DISABLED');
    const command = (await pool.query(`SELECT * FROM ${COMMAND_TABLE} WHERE id = $1`, [commandId])).rows[0];
    if (!command || command.verb !== 'escalate') fail('COMMANDER_SHAPE');
    // One alert per command: the ref is derived from commandId, so an executor resend upserts the same
    // note instead of writing a second one, and does not count against the hourly cap again.
    const ref = 'human-commander-escalate-' + commandId;
    const masked = maskForAlert(body.text.trim());
    const notesQuery = async (sql, args) => {
        try { return await pool.query(sql, args); }
        catch (error) {
            // Fresh database: the alert table is created by the inbox on first write, so a missing table
            // means zero alerts so far, not an outage.
            if (error.code === '42P01') return { rows: [] };
            throw error;
        }
    };
    const existing = (await notesQuery('SELECT ref, note, title, state, by_who, created_at FROM aihankapps_hub_notes WHERE ref = $1',
        [ref])).rows[0];
    // #120 標題直接寫要做什麼（例「請 Mac 合併：看板 #120 EClaw#5756」）；未給 title 就取內文第一句。
    const taskId = Number.isSafeInteger(body.taskId) && body.taskId >= 1 ? body.taskId : null;
    const pr = Number.isSafeInteger(body.pr) && body.pr >= 1 ? body.pr : null;
    const head = typeof body.head === 'string' && /^[0-9a-f]{9,40}$/i.test(body.head) ? body.head.toLowerCase() : null;
    const givenTitle = typeof body.title === 'string' && body.title.trim() && body.title.length <= 120 && !CONTROL.test(body.title)
        ? maskForAlert(body.title.trim()) : null;
    const title = givenTitle || (pr ? '請 Mac 合併：' + (taskId ? '看板 #' + taskId + ' ' : '') + 'EClaw#' + pr
        : maskForAlert(body.text.trim().split(/[。\n]/)[0].slice(0, 80)) || '請 Mac 處理急件 #' + commandId);
    const hasMeta = Boolean(givenTitle || taskId || pr || head);
    const detail = hasMeta ? masked + (taskId ? '；看板 #' + taskId + '（/AiHankApps/hub/#tasks-' + taskId + '）' : '') +
        (pr ? '；PR EClaw#' + pr + (head ? ' head ' + head.slice(0, 9) : '') : '') +
        '；急件編號 ' + commandId + '；目前等：Mac（工作總站）' : masked;
    if (existing) {
        // Resend of the same commandId: one alert only. Without new meta return the original
        // untouched (never update/reopen); with meta update the same alert unless already done.
        const handled = existing.state === 'done';
        if (hasMeta && !handled) {
            try {
                await inbox.setNote(pool, { ref, state: 'human', title, note: detail, ask: ESCALATE_ASK, by: command.requested_by, standalone: true });
            } catch (error) {
                if (typeof error.code === 'string' && error.code.startsWith('NOTE_')) fail('COMMANDER_SHAPE');
                throw error;
            }
        }
        return { kind: body.kind, ref, title: hasMeta && !handled ? title : (existing.title || title),
            text: hasMeta && !handled ? detail : existing.note, by: existing.by_who || command.requested_by,
            commandId, createdAt: isoMs(existing.created_at) ?? now() };
    }
    const recent = (await notesQuery(`SELECT COUNT(*)::int AS n, MIN(created_at) AS oldest FROM aihankapps_hub_notes
        WHERE ref LIKE 'human-commander-escalate-%' AND created_at >= $1`, [new Date(now() - HOUR_MS)])).rows[0];
    if (recent && recent.n >= LIMITS.escalate) {
        fail('COMMANDER_RATE_LIMIT', undefined,
            rateLimitDetail('escalate', LIMITS.escalate, recent.n, isoMs(recent.oldest), now()));
    }
    try {
        await inbox.setNote(pool, { ref, state: 'human', title,
            note: detail, ask: ESCALATE_ASK, by: command.requested_by, standalone: true });
    } catch (error) {
        if (typeof error.code === 'string' && error.code.startsWith('NOTE_')) fail('COMMANDER_SHAPE');
        throw error;
    }
    return { kind: body.kind, ref, title, text: detail, by: command.requested_by, commandId, createdAt: now() };
}


// ---- chat with the seat holder (#43) ---------------------------------------------------------------------------
// Hank talks to the duty muse from the hub page only. Readers: administrator session (Hank), commander
// (Claude alongside), console (the Mac wake-up poller) and the current holder. A former holder loses
// access the moment the seat moves. No new keys: passcodes and the administrator session as elsewhere.
const CHAT_LIMITS = { hank: 30, commander: 30, holder: 60 };
const CHAT_BODY_MAX = 2000;
function chatAuthor(actor, holder) {
    if (actor === 'admin') return 'hank';
    if (actor === 'commander') return 'commander';
    if (holder && actor === holder) return holder;
    return null;
}
function chatBody(value) {
    if (typeof value !== 'string') {
        fieldFail('body', value == null ? 'missing_field' : 'wrong_type',
            { actualType: value === null ? 'null' : typeof value, maxLength: CHAT_BODY_MAX });
    }
    // Control characters become spaces (newline/tab kept for multi-line messages).
    const cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
    if (!cleaned) fieldFail('body', 'missing_field', { maxLength: CHAT_BODY_MAX });
    if (cleaned.length > CHAT_BODY_MAX) {
        fieldFail('body', 'text_too_long', { length: cleaned.length, maxLength: CHAT_BODY_MAX });
    }
    return maskSecrets(cleaned);
}
// #93 pasted image: one per message, stored as bytes in the chat row. Type comes from the
// magic bytes only (declared type and any filename are never trusted); SVG is refused because
// it can carry script. Served back only to chat readers, nosniff + sandboxed CSP, never executed.
const CHAT_IMAGE_MAX = 3 * 1024 * 1024;
function chatImage(value) {
    if (value === undefined || value === null) return null;
    shape(value, ['type', 'data']);
    if (typeof value.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)
        || value.data.length % 4 !== 0) fail('COMMANDER_SHAPE');
    return chatImageBytes(Buffer.from(value.data, 'base64'), value.type);
}
// Raw bytes path (Dot #93-1): production mounts a global express.json() (100kb) ahead of
// the hub router, so base64 JSON dies there for normal-size pastes. Raw image bodies skip
// that parser; declared type still must match magic bytes.
function chatImageBytes(bytes, declaredType) {
    if (!Buffer.isBuffer(bytes)) fail('COMMANDER_SHAPE');
    if (!bytes.length || bytes.length > CHAT_IMAGE_MAX) fail('COMMANDER_SHAPE');
    const type = bytes.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])) ? 'image/png'
        : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? 'image/jpeg'
        : bytes.subarray(0, 6).toString('ascii') === 'GIF87a' || bytes.subarray(0, 6).toString('ascii') === 'GIF89a' ? 'image/gif'
        : bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP' ? 'image/webp'
        : null;
    if (!type || (declaredType !== undefined && declaredType !== type)) fail('COMMANDER_SHAPE');
    // Minimal structure beyond the magic bytes, so truncated headers are refused
    // instead of stored as broken images (#93 review).
    const structured = type === 'image/png'
        ? bytes.length >= 33 && bytes.readUInt32BE(8) === 13 && bytes.subarray(12, 16).toString('ascii') === 'IHDR'
        : type === 'image/jpeg'
        ? bytes.length >= 4 && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9
        : type === 'image/gif'
        ? bytes.length >= 14 && bytes[bytes.length - 1] === 0x3b
        : bytes.length >= 20 && bytes.readUInt32LE(4) === bytes.length - 8
            && ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.subarray(12, 16).toString('ascii'));
    if (!structured) fail('COMMANDER_SHAPE');
    return { bytes, type };
}
// Explicit columns everywhere except the image endpoint: polling must never load
// image BYTEA (up to 3MB each) just to report its size (#93 review).
const CHAT_COLUMNS = 'id, seq, author, body, created_at, edited_at, seen_by, seen_at, image_type, octet_length(image) AS image_size, quote_id, quote_author, quote_excerpt';
function presentChat(row, editCounts) {
    const seen = !!row.seen_at && (!row.edited_at || isoMs(row.seen_at) >= isoMs(row.edited_at));
    return {
        id: Number(row.id), seq: Number(row.seq), author: row.author, body: row.body,
        createdAt: isoMs(row.created_at), edited: !!row.edited_at, editedAt: isoMs(row.edited_at),
        versions: 1 + (editCounts.get(Number(row.id)) || 0),
        seen, seenBy: seen ? row.seen_by : null, seenAt: seen ? isoMs(row.seen_at) : null,
        // Rows from SELECT */RETURNING * carry the BYTEA itself, not image_size
        // (seen/edit/read paths) — derive the size so image never reads null
        // there and a poll cannot wash a shown image away (Hank #151).
        image: (row.image_size || (row.image && row.image.length))
            ? { type: row.image_type, size: Number(row.image_size || row.image.length) } : null,
        quote: row.quote_id ? { id: Number(row.quote_id), author: row.quote_author || null,
            excerpt: row.quote_excerpt || '' } : null,
    };
}
async function chatEditCounts(pool, ids) {
    if (!ids.length) return new Map();
    const rows = (await pool.query(`SELECT msg_id, COUNT(*)::int AS n FROM ${CHAT_EDIT_TABLE}
        WHERE msg_id = ANY($1::bigint[]) GROUP BY msg_id`, [ids])).rows;
    return new Map(rows.map(r => [Number(r.msg_id), r.n]));
}
async function requireChatReader(pool, actor) {
    const row = await seatRow(pool);
    if (!['admin', 'commander', 'console'].includes(actor) && actor !== row.holder) fail('COMMANDER_FORBIDDEN');
    return row;
}
// Agent 動態 for the duty desk (Hank 2026-12-16: 「中樞的 Agent 動態上面有需留意的 總指揮都要去看」「這個必須要讓值班的指揮可以看到」).
// The page draws it from the administrator-only /data answer, so the duty muse's passcode never saw it. Same readers
// as the chat (administrator, commander, console, current holder), read-only, the snapshot as validated on import
// (labels, states, numbers only); a former holder loses it with the seat.
async function readAgents(pool, actor) {
    await requireChatReader(pool, actor);
    const row = (await pool.query("SELECT detail, collected_at FROM aihankapps_hub_sources WHERE id = 'agents'")).rows[0];
    const agents = row && row.detail && row.detail.agents;
    return { agents: agents || null, collectedAt: row ? isoMs(row.collected_at) : null };
}
// #315 Mac ruling: do not widen the whole commander chat. This narrow endpoint
// returns only the duty 【每小時回報】; any authenticated hub identity may read
// it (auth middleware already ran), nothing else leaks.
// #473 (Hank #321): the report is stored in its own field (HOURLY_TABLE), written
// only by the current holder via POST, and never enters the chat. Before the
// first field write, read falls back to the latest legacy chat report; once the
// field exists, chat messages can never overwrite it.
// #929 (Hank #423): the whole report — first line and newlines included — is at
// most 500 characters, keeping only the latest few items. Over the cap is
// refused with the actual count, never truncated into a fake success. 字數
// counts characters (code points), so an emoji is one 字, not two UTF-16 units.
const HOURLY_BODY_MAX = 500;
const isObjLike = v => v && typeof v === 'object' && !Array.isArray(v);
function hourlyBody(value, holder) {
    if (typeof value !== 'string') {
        fieldFail('body', value == null ? 'missing_field' : 'wrong_type',
            { actualType: value === null ? 'null' : typeof value, maxLength: HOURLY_BODY_MAX });
    }
    const cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
    if (!cleaned) fieldFail('body', 'missing_field', { maxLength: HOURLY_BODY_MAX });
    const length = [...cleaned].length;
    if (length > HOURLY_BODY_MAX) {
        fieldFail('body', 'text_too_long', { length, maxLength: HOURLY_BODY_MAX });
    }
    // Same fixed shape the hub page renders: first line names the holder, then
    // Hank 交代事項 before 要問 Hank — a malformed report is refused, not stored.
    const lines = cleaned.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const taskAt = lines.findIndex(line => /^Hank\s*交代(?:的)?事項\s*[：:]/.test(line));
    const askAt = lines.findIndex(line => /^要問\s*Hank(?:\s*的問題)?\s*[：:]/.test(line));
    if (!/^【每小時回報】/.test(lines[0] || '')
        || !new RegExp('在職總指揮\\s*[：:]?\\s*' + holder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s|｜|$)').test(lines[0])
        || taskAt < 0 || askAt < 0 || askAt < taskAt) {
        fieldFail('body', 'hourly_format', { maxLength: HOURLY_BODY_MAX });
    }
    return maskSecrets(cleaned);
}
async function readHourly(pool, actor, reader) {
    const row = await seatRow(pool);
    const stored = (await pool.query(
        `SELECT holder, body, updated_at, report_id, smart_cards, smart_cards_sha FROM ${HOURLY_TABLE} WHERE id = 1`)).rows[0];
    if (stored) {
        // 看板卡 1422：智慧卡歷史快照照存的樣子回，現在狀態另讀即時任務表，
        // hank-only 卡對非 Hank 讀者不帶 payload；舊報告沒有智慧卡就回 null，不猜歷史。
        const hasCards = stored.smart_cards !== null && stored.smart_cards !== undefined
            && stored.smart_cards !== '';
        const filtered = hasCards ? await smartCards.filterForActorLive(pool, stored.smart_cards, actor, reader, stored.smart_cards_sha) : null;
        const storedCards = filtered ? await smartCards.withLiveState(pool, filtered) : null;
        return {
            holder: row.holder || null, me: chatAuthor(actor, row.holder) || actor,
            report: { id: null, author: stored.holder,
                body: filtered ? filtered.body : stored.body,
                createdAt: isoMs(stored.updated_at), updatedAt: isoMs(stored.updated_at),
                source: 'field', reportId: stored.report_id || null, smartCards: storedCards },
        };
    }
    const msg = (await pool.query(`SELECT id, author, body, created_at FROM ${CHAT_TABLE}
        WHERE author <> 'hank' AND body ~ '^\\s*【每小時回報】' ORDER BY id DESC LIMIT 1`)).rows[0];
    return {
        holder: row.holder || null, me: chatAuthor(actor, row.holder) || actor,
        report: msg ? { id: Number(msg.id), author: msg.author, body: msg.body,
            createdAt: isoMs(msg.created_at), updatedAt: isoMs(msg.created_at),
            source: 'chat' } : null,
    };
}
async function writeHourly(pool, actor, body, { now = Date.now } = {}) {
    shape(body, ['body', 'smartCards']);
    const row = await seatRow(pool);
    // Only the current seat holder writes the field — not admin, commander,
    // console, a former holder, or any other muse (Hank #321: 值班自己更新欄位).
    if (!row.holder || actor !== row.holder) fail('COMMANDER_FORBIDDEN');
    const cleaned = hourlyBody(body.body, row.holder);
    // 12/29：要問 Hank 的每一題都要是警示頁上他還沒回答的
    const asks = await hourlyAsks.check(pool, row.holder, body.body, now());
    if (asks && asks.detail) shapeFail(asks.detail);
    // 看板卡 1422（Hank：寫回報時有意識地把有效資訊推送到智慧卡內）：
    // 附了 smartCards 就出送前逐項檢查（缺欄位／無效引用／附件未交／一般數字
    // 誤連都擋下並列缺口與負責人，不填假資料）；沒附先退一次列缺口，同一份
    // 正文 30 分鐘內再送照 hourlyAsks 慣例放行留紀錄，不讓回報卡死。
    // 正文以欄位版 cleaned 為準，智慧卡 body 必須與出送正文一致，關鍵字才對得上。
    let smartNote = null, smartReport = null, storedCards = null;
    if (body.smartCards === undefined || body.smartCards === null) {
        const missing = await smartCards.checkMissing(pool, row.holder, cleaned, now());
        if (missing && missing.detail) shapeFail(missing.detail);
        smartNote = missing && missing.note;
        storedCards = missing && missing.gapReport;
    } else {
        // 產生入口：只給 matters（每條帶卡）時由 buildReport 算唯一引用位置；
        // 已組好的報告照原樣檢查。legacy 新報告在 checkReport 被擋。
        const input = isObjLike(body.smartCards) && Array.isArray(body.smartCards.matters)
            && !Array.isArray(body.smartCards.items)
            ? smartCards.buildReport({ ...body.smartCards, body: cleaned, authorSeat: row.holder })
            : body.smartCards;
        smartReport = { ...input, body: cleaned, authorSeat: row.holder };
        // 章只由伺服器算：送來的內容帶 smart_cards_sha 一律不採用。
        delete smartReport.smart_cards_sha;
        const checked = await smartCards.checkReport(pool, smartReport);
        if (!checked.ok && checked.unavailable) {
            // 驗證不可用（Mac 審查第 2 點）：原文存下來，Hank 本人看得到
            // 原文、不顯示未驗證的卡；其他人只遮 hank-only 事項段落。
            // 事項範圍與權限標記一併存，讀取時才依身分遮。
            smartNote = '智慧卡實體驗證讀不到資料庫，原文照存、未假裝驗過，未驗證卡不顯示。';
            storedCards = smartCards.gapReport(row.holder, cleaned, checked.gaps, 'unverified',
                undefined, smartReport);
            smartReport = null;
        } else if (!checked.ok) {
            shapeFail({ field: 'smartCards', reason: 'smart_cards_invalid', gaps: checked.gaps });
        } else storedCards = smartReport;
    }
    // 歷史快照與目前欄位同一交易：失敗整批回滾，衝突不覆寫歷史。
    const outcome = await smartCards.saveHourly(pool, { holder: row.holder, body: cleaned,
        now: now(), report: smartReport, storedCards });
    if (outcome.conflict) {
        shapeFail({ field: 'smartCards', reason: 'smart_cards_history_conflict',
            gaps: [{ cardId: null, field: 'reportId',
                reason: '同一 reportId 已有不同內容的歷史快照，歷史不被新狀態覆寫，請換新 reportId',
                owner: row.holder }] });
    }
    const saved = outcome.saved;
    // 冪等回應遵循同一驗證邊界（Dot 2026-12-31 複審）：沿用無章舊
    // 快照時回固定占位，不把未驗證舊內容當已驗證回給寫入者。
    const filtered = saved.smart_cards
        ? smartCards.filterForActor(saved.smart_cards, actor, undefined, undefined,
            saved.smart_cards_sha)
        : null;
    return {
        holder: row.holder, me: row.holder,
        report: { id: null, author: saved.holder,
            body: filtered ? filtered.body : saved.body,
            createdAt: isoMs(saved.updated_at), updatedAt: isoMs(saved.updated_at),
            source: 'field', reportId: saved.report_id || null,
            smartCards: filtered },
        ...(asks && asks.note ? { asksNote: asks.note } : {}),
        ...(smartNote ? { smartCardsNote: smartNote } : {}),
    };
}
// 看板 #1341: 編號撞號唯讀查詢。看板卡、指令、Hank 訊息共用 #數字，舊訊息的裸編號
// 點下去先當任務卡，卡不存在時前端改查這支，顯示它到底是什麼。指令只回種類、狀態、
// 送給誰、關聯卡與時間，不回指令全文（args 只取 to/card 這類欄位，text 不外流）。
const REF_VERB_LABEL = {
    escalate: '請 Mac 處理（escalate）', 'review.add': '審查紀錄（review.add）',
    'muse.send': '傳訊息給一位 Muse', 'pr.merge': '合併 PR', 'sim.run': '模擬器執行',
    'pace.kick': '催進度', 'board.note': '看板留言',
};
function refRelatedCard(args) {
    if (!args || typeof args !== 'object') return null;
    for (const key of ['card', 'taskId', 'cardId', 'task']) {
        const n = Number(args[key]);
        if (Number.isSafeInteger(n) && n > 0) return n;
    }
    const text = typeof args.text === 'string' ? args.text : '';
    const m = /(?:看板|任務卡)\s*#([1-9]\d{0,8})/.exec(text);
    return m ? Number(m[1]) : null;
}
async function lookupRef(pool, id) {
    const [task, command, chat] = await Promise.all([
        pool.query('SELECT id, title, status, claimed_by, coder, reviewer, created_at, updated_at FROM aihankapps_hub_tasks WHERE id = $1', [id]),
        pool.query(`SELECT id, verb, args, state, requested_by, created_at, completed_at FROM ${COMMAND_TABLE} WHERE id = $1`, [id]),
        pool.query(`SELECT id, author, created_at, seen_by, seen_at FROM ${CHAT_TABLE} WHERE id = $1`, [id]),
    ]);
    const found = [];
    const t = task.rows[0];
    if (t) found.push({ kind: 'task', id: Number(t.id), label: '看板卡', title: t.title,
        status: t.status, to: t.claimed_by || t.coder || null, reviewer: t.reviewer || null,
        relatedCard: Number(t.id), createdAt: isoMs(t.created_at), updatedAt: isoMs(t.updated_at) });
    const c = command.rows[0];
    if (c) found.push({ kind: 'command', id: Number(c.id), label: '內部指令', verb: c.verb,
        summary: REF_VERB_LABEL[c.verb] || c.verb, status: c.state,
        to: (c.args && typeof c.args.to === 'string') ? c.args.to : null,
        by: c.requested_by, relatedCard: refRelatedCard(c.args),
        createdAt: isoMs(c.created_at), completedAt: isoMs(c.completed_at) });
    const m = chat.rows[0];
    if (m) found.push({ kind: 'message', id: Number(m.id),
        label: m.author === 'hank' ? 'Hank 的訊息' : '總指揮訊息', author: m.author,
        status: m.seen_at ? 'seen' : 'unseen', to: null, relatedCard: null,
        createdAt: isoMs(m.created_at) });
    // 看板卡優先，其次指令、訊息；同編號其他種類一併附上。
    return { id, found: found.length > 0, ref: found[0] || null, also: found.slice(1) };
}
async function listChat(pool, actor, query) {
    const row = await requireChatReader(pool, actor);
    const keys = Object.keys(query);
    if (keys.length === 1 && query.history !== undefined) {
        if (!/^\d+$/.test(query.history)) fail('COMMANDER_SHAPE');
        const id = Number(query.history);
        const msg = (await pool.query(`SELECT * FROM ${CHAT_TABLE} WHERE id = $1`, [id])).rows[0];
        if (!msg) fail('COMMANDER_NOT_FOUND');
        const edits = (await pool.query(`SELECT * FROM ${CHAT_EDIT_TABLE} WHERE msg_id = $1 ORDER BY id ASC`, [id])).rows;
        const versions = edits.map(e => ({ body: e.body, at: isoMs(e.at) }));
        versions.push({ body: msg.body, at: isoMs(msg.edited_at || msg.created_at) });
        return { holder: row.holder || null, me: chatAuthor(actor, row.holder) || actor, appVersion: APP_VERSION, versions };
    }
    if (keys.some(k => k !== 'since') || (query.since !== undefined && !/^\d+$/.test(query.since))) fail('COMMANDER_SHAPE');
    // Hank #358 (看板 #759): no since = first load / reload, return the LATEST
    // 200 (presented oldest-first), not the oldest 200 — a reload used to land
    // on message #200 with the newest messages absent. An explicit since keeps
    // the incremental contract (seq > since, ASC, LIMIT 200) so polling and
    // the wake-up poller never jump past pending messages.
    const since = query.since === undefined ? 0 : Number(query.since);
    const rows = query.since === undefined
        ? (await pool.query(`SELECT id, seq, author, body, created_at, edited_at, seen_by, seen_at,
               image_type, image_size, quote_id, quote_author, quote_excerpt FROM (
               SELECT ${CHAT_COLUMNS} FROM ${CHAT_TABLE} ORDER BY seq DESC LIMIT 200
           ) latest ORDER BY seq ASC`)).rows
        : (await pool.query(`SELECT ${CHAT_COLUMNS} FROM ${CHAT_TABLE} WHERE seq > $1 ORDER BY seq ASC LIMIT 200`,
            [since])).rows;
    const counts = await chatEditCounts(pool, rows.map(r => Number(r.id)));
    // Report this batch's last seq, never the table max: with >200 pending the reader
    // would jump past the rest and never see them (the wake-up poller included).
    return {
        holder: row.holder || null, me: chatAuthor(actor, row.holder) || actor, appVersion: APP_VERSION,
        seq: rows.length ? Number(rows[rows.length - 1].seq) : since,
        messages: rows.map(r => presentChat(r, counts)),
    };
}
// #70: Claude 只拿 ID 就查得到該則全文。權限與讀列表相同，不放寬。
async function readChat(pool, actor, id) {
    await requireChatReader(pool, actor);
    const msg = (await pool.query(`SELECT * FROM ${CHAT_TABLE} WHERE id = $1`, [id])).rows[0];
    if (!msg) fail('COMMANDER_NOT_FOUND');
    return presentChat(msg, await chatEditCounts(pool, [id]));
}
// 12/31: a reply to Hank showed up four times, 4 seconds apart: a sender whose own script tried again after the message was
// already in. The same words from the same author within 10 minutes are one message; the first one is returned with
// duplicate: true (still 201, so a retry loop stops). Hank's own messages and pictures are always kept,
// and so is the same short answer to something he said in between.
const CHAT_SAME_MS = 10 * 60 * 1000;
async function sameChat(client, author, text, quoteId, at) {
    return (await client.query(`SELECT ${CHAT_COLUMNS} FROM ${CHAT_TABLE} AS mine
        WHERE author = $1 AND created_at >= $2 AND body = $3 AND image_type IS NULL AND quote_id IS NOT DISTINCT FROM $4
            AND NOT EXISTS (SELECT 1 FROM ${CHAT_TABLE} AS his WHERE his.author = 'hank' AND his.id > mine.id)
        ORDER BY id LIMIT 1`, [author, new Date(at - CHAT_SAME_MS), text, quoteId])).rows[0] || null;
}
async function createChat(pool, actor, body, { now = Date.now, imageBytes = null } = {}) {
    shape(body, ['body', 'image', 'quoteId']);
    const row = await seatRow(pool);
    const author = chatAuthor(actor, row.holder);
    if (!author) fail('COMMANDER_FORBIDDEN'); // console, non-holder muse, dot, empty-seat muse
    const image = imageBytes ? chatImageBytes(imageBytes.bytes, imageBytes.type) : chatImage(body.image);
    const cleaned = image && !(typeof body.body === 'string' && body.body.trim()) ? '' : chatBody(body.body);
    const quoteId = body.quoteId === undefined || body.quoteId === null ? null : body.quoteId;
    if (quoteId !== null && (!Number.isInteger(quoteId) || quoteId <= 0)) fail('COMMANDER_SHAPE');
    const limit = author === 'hank' ? CHAT_LIMITS.hank
        : author === 'commander' ? CHAT_LIMITS.commander : CHAT_LIMITS.holder;
    const created = await transaction(pool, async client => {
        await client.query('SELECT pg_advisory_xact_lock(29424732)');
        const same = author !== 'hank' && !image ? await sameChat(client, author, cleaned, quoteId, now()) : null;
        if (same) return { ...same, duplicate: true };
        const recent = (await client.query(`SELECT COUNT(*)::int AS n, MIN(created_at) AS oldest FROM ${CHAT_TABLE}
            WHERE author = $1 AND created_at >= $2`, [author, new Date(now() - HOUR_MS)])).rows[0];
        if (recent.n >= limit) {
            fail('COMMANDER_RATE_LIMIT', undefined,
                rateLimitDetail('chat:' + author, limit, recent.n, isoMs(recent.oldest), now()));
        }
        let quote = null;
        if (quoteId !== null) {
            const target = (await client.query(`SELECT id, author, body, image_type FROM ${CHAT_TABLE} WHERE id = $1`,
                [quoteId])).rows[0];
            if (!target) fail('COMMANDER_NOT_FOUND');
            const text = String(target.body || '').replace(/\s+/g, ' ').trim();
            quote = { id: Number(target.id), author: target.author,
                excerpt: text ? text.slice(0, 160) : (target.image_type ? '[圖片]' : '') };
        }
        const seq = (await client.query(`SELECT nextval('${CHAT_SEQ}') AS seq`)).rows[0].seq;
        return (await client.query(`INSERT INTO ${CHAT_TABLE} (seq, author, body, created_at, image, image_type, quote_id, quote_author, quote_excerpt)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${CHAT_COLUMNS}`,
            [seq, author, cleaned, new Date(now()), image ? image.bytes : null, image ? image.type : null,
                quote ? quote.id : null, quote ? quote.author : null, quote ? quote.excerpt : null])).rows[0];
    });
    return created.duplicate ? { ...presentChat(created, await chatEditCounts(pool, [Number(created.id)])), duplicate: true } : presentChat(created, new Map());
}
async function createChatImage(pool, actor, bodyText, bytes, declaredType, { now = Date.now, quoteId = null } = {}) {
    if (typeof bodyText !== 'string' || bodyText.length > CHAT_BODY_MAX) fail('COMMANDER_SHAPE');
    return createChat(pool, actor, { body: bodyText, quoteId }, { now, imageBytes: { bytes, type: declaredType } });
}
// 12/20 (cost; Hank: 「同意讓你去…壓縮」): the chat list showed every pasted photo at full size (~0.3–0.5 MB each) and one
// reader's browser pulled 224 of them (75 MB) in 18 minutes on 12/20 02:27. The list now asks for ?size=thumb: a WebP that fits
// 640×640 (twice the 320 px the list draws), made once per message with sharp and kept in memory — a posted image never changes.
// Opening the picture still gets the original bytes. If sharp cannot read it, the original is served as before.
const THUMB_MAX = 640;
const THUMB_QUALITY = 72;
const THUMB_CACHE_MAX = 200;
const thumbCache = new Map();
async function chatThumb(id, image) {
    let out = image;
    try {
        const sharp = require('sharp');
        const bytes = await sharp(image.bytes, { limitInputPixels: 50e6 }).rotate()
            .resize(THUMB_MAX, THUMB_MAX, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: THUMB_QUALITY }).toBuffer();
        if (bytes.length < image.bytes.length) out = { bytes, type: 'image/webp' };
    } catch { /* not decodable by sharp: keep the original */ }
    thumbCache.set(id, out);
    if (thumbCache.size > THUMB_CACHE_MAX) thumbCache.delete(thumbCache.keys().next().value);
    return out;
}
async function readChatThumb(pool, actor, id) {
    await requireChatReader(pool, actor);
    const hit = thumbCache.get(id);
    if (hit) { thumbCache.delete(id); thumbCache.set(id, hit); return hit; }
    return chatThumb(id, await readChatImage(pool, actor, id));
}
async function readChatImage(pool, actor, id) {
    await requireChatReader(pool, actor);
    const msg = (await pool.query(`SELECT image, image_type FROM ${CHAT_TABLE} WHERE id = $1`, [id])).rows[0];
    if (!msg || !msg.image) fail('COMMANDER_NOT_FOUND');
    return { bytes: msg.image, type: msg.image_type };
}
async function editChat(pool, actor, id, body, { now = Date.now } = {}) {
    shape(body, ['body']);
    const row = await seatRow(pool);
    const author = chatAuthor(actor, row.holder);
    if (!author) fail('COMMANDER_FORBIDDEN');
    const cleaned = chatBody(body.body);
    const updated = await transaction(pool, async client => {
        const msg = (await client.query(`SELECT * FROM ${CHAT_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!msg) fail('COMMANDER_NOT_FOUND');
        if (msg.author !== author) fail('COMMANDER_FORBIDDEN'); // only the author edits their own words
        await client.query(`INSERT INTO ${CHAT_EDIT_TABLE} (msg_id, body, at) VALUES ($1, $2, $3) RETURNING *`,
            [id, msg.body, new Date(now())]);
        const seq = (await client.query(`SELECT nextval('${CHAT_SEQ}') AS seq`)).rows[0].seq;
        // Edited means unseen again: the holder must mark the new version read.
        return (await client.query(`UPDATE ${CHAT_TABLE} SET body = $2, seq = $3, edited_at = $4,
            seen_by = NULL, seen_at = NULL WHERE id = $1 RETURNING ${CHAT_COLUMNS}`,
        [id, cleaned, seq, new Date(now())])).rows[0];
    });
    return presentChat(updated, await chatEditCounts(pool, [id]));
}
async function seenChat(pool, actor, id, body = {}, { now = Date.now } = {}) {
    if (body && Object.keys(body).length) shape(body, ['seq']);
    const row = await seatRow(pool);
    if (!row.holder || actor !== row.holder) fail('COMMANDER_FORBIDDEN');
    const updated = await transaction(pool, async client => {
        const msg = (await client.query(`SELECT * FROM ${CHAT_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!msg) fail('COMMANDER_NOT_FOUND');
        // The holder may pass the seq they actually read; if the message was edited
        // since, do not mark the new version seen.
        if (body && body.seq !== undefined && Number(body.seq) !== Number(msg.seq)) return msg;
        const seq = (await client.query(`SELECT nextval('${CHAT_SEQ}') AS seq`)).rows[0].seq;
        const done = (await client.query(`UPDATE ${CHAT_TABLE} SET seen_by = $2, seen_at = $3, seq = $4
            WHERE id = $1 AND edited_at IS NOT DISTINCT FROM $5 RETURNING ${CHAT_COLUMNS}`,
        [id, actor, new Date(now()), seq, msg.edited_at])).rows[0];
        return done || msg;
    });
    return presentChat(updated, await chatEditCounts(pool, [id]));
}

// ---- routes -----------------------------------------------------------------------------------------------------
function mount(router, { getPool, secret, isAdmin, sessionIdentity, ownerUserIds, verifiedOwnerUserId, isReady = () => true, version = mailbox.versionOf(), disabled = mailbox.disabledOf(), now = Date.now, log = console } = {}) {
    const api = express.Router();
    const parseChatRaw = express.raw({ type: 'application/octet-stream', limit: '3211264' });
    const parseJson = express.json({ limit: '32kb' });
    const reply = (res, status, error) => res.status(status).json({ success: false, error });
    const guard = work => async (req, res, next) => {
        try { return await work(req, res, next); }
        catch (error) {
            if (errors.has(error.code) && error.status === errors.get(error.code)) {
                if (error.detail && error.detail.retryAfterSeconds != null) {
                    res.set('Retry-After', String(error.detail.retryAfterSeconds));
                }
                return res.status(error.status).json({ success: false, error: error.code,
                    ...(error.reason ? { reason: error.reason } : {}),
                    ...(error.detail ? { detail: error.detail } : {}) });
            }
            if (error.desk) {
                if (error.detail && error.detail.retryAfterSeconds) res.set('Retry-After', String(error.detail.retryAfterSeconds));
                return res.status(error.status).json({ success: false, error: error.code, detail: error.detail });
            }
            log.error('[AiHankAppsHub] commander seat request failed');
            return reply(res, 503, 'COMMANDER_UNAVAILABLE');
        }
    };
    // Only the commander paths are guarded here; this router shares /api/aihankapps/hub with the rest.
    const auth = guard(async (req, res, next) => {
        const header = req.get('authorization');
        const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
        const actor = (match && mailbox.identify(secret, match[1], { version, disabled }))
            || (typeof sessionIdentity === 'function' ? sessionIdentity(req) : null); // 看板 #121: session actor, same role limits (chat/seat unchanged)
        if (actor) req.commanderActor = actor;
        else if (await isAdmin?.(req)) {
            req.commanderActor = 'admin';
            // Hank 本人接線（Mac 2026-12-31 身分判定）：管理員登入且
            // 帳號編號在伺服器設定 HUB_OWNER_USER_IDS 名單內才算本人。
            // 帳號編號只取登入驗證後的伺服器端 req.user，不收前端／
            // 網址／標頭的值；通行碼／Bearer 身分走上面 actor 分支，
            // 不算本人。名單空白／格式不對／拿不到編號一律非本人。
            // 只存布林，不記錄編號、名單或在不在名單的原因。
            // 看板卡1476: 正式登入過期只剩記住裝置時,帳號編號取主程式已核實的
            // 裝置綁定編號(verifiedOwnerUserId);通行碼裝置回 null,不算本人。
            req.commanderReader = { isHubOwner: smartCards.isHubOwner(
                { isAdmin: true, userId: (req.user && req.user.userId)
                    || (typeof verifiedOwnerUserId === 'function' ? verifiedOwnerUserId(req) : null) },
                ownerUserIds !== undefined ? ownerUserIds : process.env.HUB_OWNER_USER_IDS) };
        }
        else fail('COMMANDER_UNAUTHORIZED');
        if (!isReady()) return reply(res, 503, 'COMMANDER_UNAVAILABLE');
        return next();
    });
    const json = (req, res, next) => parseJson(req, res, error => {
        if (error) {
            return res.status(error.type === 'entity.too.large' ? 413 : 400).json({ success: false,
                error: 'COMMANDER_SHAPE',
                detail: { reason: error.type === 'entity.too.large' ? 'body_too_large' : 'invalid_json' } });
        }
        return next();
    });
    api.use(['/seat', '/commands', '/reviews', '/commander', '/ref'], auth, json);
    const idOf = value => {
        const id = Number(value);
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) fail('COMMANDER_NOT_FOUND');
        return id;
    };
    api.get('/seat', guard(async (req, res) => res.json({ success: true, seat: await presentSeat(getPool(), await seatRow(getPool()), now) })));
    // 看板 #1341: 唯讀分辨編號種類。任何已登入的中樞身分可讀（回的欄位比對話列表還少，
    // 不含指令全文與訊息內文）；未登入由上面的 auth 擋下。
    api.get('/ref/:id', guard(async (req, res) => res.json({ success: true,
        ...await lookupRef(getPool(), idOf(req.params.id)) })));
    api.post('/seat', guard(async (req, res) => res.json({ success: true,
        seat: await setSeat(getPool(), req.commanderActor, req.body, { now, disabled }) })));
    api.post('/seat/handbook', guard(async (req, res) => res.json({ success: true,
        handbook: await markHandbook(getPool(), req.commanderActor, req.body) })));
    api.post('/seat/switch', guard(async (req, res) => res.json({ success: true,
        seat: await setSwitch(getPool(), req.commanderActor, req.body, now) })));
    api.post('/commands', guard(async (req, res) => res.status(201).json({ success: true,
        command: await createCommand(getPool(), req.commanderActor, req.body, { now }) })));
    api.get('/commands/formats', guard(async (req, res) => res.json({ success: true, formats: allFormats(),
        note: '照 example 改內容再 POST /commands。card 放哪裡都收得到；maxLength 是字數上限。' })));
    api.get('/commands', guard(async (req, res) => res.json({ success: true,
        ...await listCommands(getPool(), req.commanderActor, req.query) })));
    // POST only: GET /alerts stays the administrator/reader alert list mounted later in aihankapps-hub.js.
    api.post('/alerts', auth, json, guard(async (req, res) => res.status(201).json({ success: true,
        alert: await createEscalation(getPool(), req.commanderActor, req.body, { now }) })));
    api.post('/commands/:id/claim', guard(async (req, res) => res.json({ success: true,
        command: await claimCommand(getPool(), req.commanderActor, idOf(req.params.id)) })));
    api.post('/commands/:id/result', guard(async (req, res) => res.json({ success: true,
        command: await commandResult(getPool(), req.commanderActor, idOf(req.params.id), req.body, { now }) })));
    api.post('/reviews', guard(async (req, res) => res.status(201).json({ success: true,
        review: await createReview(getPool(), req.commanderActor, req.body, { now }) })));
    api.get('/reviews', guard(async (req, res) => res.json({ success: true,
        reviews: await listReviews(getPool(), req.commanderActor, req.query) })));
    api.get('/commander/agents', guard(async (req, res) => res.json({ success: true,
        ...await readAgents(getPool(), req.commanderActor) })));
    // 看板卡 1636: 輕量版本檢查（任何已登入身分可讀，只回頁面指紋）——開著的舊頁面
    // 不在看板頁時也要能發現新版並自己重新整理，不用從作品集入口重進。
    api.get('/commander/app-version', guard(async (req, res) => res.json({ success: true, appVersion: APP_VERSION })));
    api.get('/commander/hourly', guard(async (req, res) => res.json({ success: true,
        ...await readHourly(getPool(), req.commanderActor, req.commanderReader) })));
    // #473 (Hank #321): the holder updates the hourly field directly; this never
    // creates a chat message. Unauthenticated 401 (auth above), non-holder 403.
    api.post('/commander/hourly', guard(async (req, res) => res.json({ success: true,
        ...await writeHourly(getPool(), req.commanderActor, req.body, { now }) })));
    // 看板卡 1422：同一報告的歷史快照可讀（照存的樣子＋即時狀態另讀，失權過濾同上）。
    api.get('/commander/hourly/history/:reportId', guard(async (req, res) => {
        const history = await smartCards.getHistory(getPool(), req.params.reportId);
        if (!history) fail('COMMANDER_NOT_FOUND');
        const filtered = await smartCards.filterForActorLive(getPool(), history.report, req.commanderActor, req.commanderReader, history.sha);
        res.json({ success: true, report: await smartCards.withLiveState(getPool(), filtered) });
    }));
    api.get('/commander/chat', guard(async (req, res) => res.json({ success: true,
        ...await listChat(getPool(), req.commanderActor, req.query) })));
    api.post('/commander/chat', guard(async (req, res) => res.status(201).json({ success: true,
        message: await createChat(getPool(), req.commanderActor, req.body, { now }) })));
    api.post('/commander/chat/image', (req, res, next) => parseChatRaw(req, res, error =>
        error ? reply(res, error.type === 'entity.too.large' ? 413 : 400, 'COMMANDER_SHAPE') : next()),
        guard(async (req, res) => res.status(201).json({ success: true,
            message: await (async () => { if (!Buffer.isBuffer(req.body)) fieldFail('image', 'wrong_type', {}); const nl = req.body.indexOf(10);
                if (nl < 0 || nl > 65536) fail('COMMANDER_SHAPE');
                let meta; try { meta = JSON.parse(req.body.subarray(0, nl).toString('utf8')); } catch { fail('COMMANDER_SHAPE'); }
                if (!meta || typeof meta !== 'object' || Array.isArray(meta)) fieldFail('image', 'wrong_type', {});
                return createChatImage(getPool(), req.commanderActor, meta.body, req.body.subarray(nl + 1), meta.type, { now, quoteId: meta.quoteId }); })() })));
    api.get('/commander/chat/:id/image', guard(async (req, res) => {
        const id = idOf(req.params.id);
        // #482: stale pages embed the bare URL in <img> (Sec-Fetch-Dest: image) — serve the thumb there;
        // opening the original is a navigation (document) and explicit size keeps its old meaning.
        const wantThumb = req.query.size === 'thumb'
            || (req.query.size === undefined && req.get('sec-fetch-dest') === 'image');
        const image = wantThumb ? await readChatThumb(getPool(), req.commanderActor, id)
            : await readChatImage(getPool(), req.commanderActor, id);
        const etag = '"' + (wantThumb ? 'thumb' : 'full') + '-' + id + '-'
            + crypto.createHash('sha256').update(image.bytes).digest('hex').slice(0, 32) + '"';
        res.set({ ETag: etag, 'Cache-Control': 'private, max-age=604800, immutable' });
        const inm = req.get('if-none-match');
        if (inm && inm.split(',').map(v => v.trim().replace(/^W\//, '')).includes(etag)) return res.status(304).end();
        res.set({ 'Content-Type': image.type, 'Content-Length': image.bytes.length,
            'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
            // 12/19 (cost): a chat image never changes once posted; let the reader's own browser keep it (still private, never
            // a shared cache) instead of downloading the same ~0.5 MB again on every chat refresh (22 times in 12 minutes).
            'Content-Disposition': 'inline; filename="chat-image"' });
        return res.end(image.bytes);
    }));
    api.get('/commander/chat/:id', guard(async (req, res) => res.json({ success: true,
        message: await readChat(getPool(), req.commanderActor, idOf(req.params.id)) })));
    api.patch('/commander/chat/:id', guard(async (req, res) => res.json({ success: true,
        message: await editChat(getPool(), req.commanderActor, idOf(req.params.id), req.body, { now }) })));
    api.post('/commander/chat/:id/seen', guard(async (req, res) => res.json({ success: true,
        message: await seenChat(getPool(), req.commanderActor, idOf(req.params.id), req.body || {}, { now }) })));
    // No delete: withdrawing a message means editing it to 「（已撤回）」, keeping the record.
    api.delete('/commander/chat/:id', guard(async () => fail('COMMANDER_FORBIDDEN')));
    router.use('/', api);
}

module.exports = {
    SCHEMA, VERBS, MERGE_REPOS, LIMITS, OUTPUT_MAX, prepare, currentHolder, unreadHandbook, usageOf, eligible,
    validateCommand, claimCommand, commandResult, simArgs, SIM_HOSTS, SIM_ACTIONS, maskSecrets, maskForAlert, createEscalation, CHAT_LIMITS, CHAT_IMAGE_MAX, chatImage, readHourly, writeHourly, mount, lookupRef,
    hubPageFiles, hubPageVersion, APP_VERSION,
};
