'use strict';

const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const { findContact } = require('./aihankapps-hub-contact-check');

const TASK_TABLE = 'aihankapps_hub_tasks';
const EVENT_TABLE = 'aihankapps_hub_task_events';
const ATTACHMENT_TABLE = 'aihankapps_hub_task_attachments';
const AVAILABILITY_TABLE = 'aihankapps_hub_muse_availability';
const REFUSAL_TABLE = 'aihankapps_hub_task_refusals';
const { ARCHIVE_SCHEMA, readArchived } = require('./hub-attachment-archive');
const video = require('./hub-task-video');
const regression = require('./aihankapps-hub-regression');
const deputy = require('./aihankapps-hub-deputy');
const friendly = require('./aihankapps-hub-friendly');
const flow = require('./aihankapps-hub-desk-flow');
const blockedInfo = require('./aihankapps-hub-blocked');
const { isSocial } = require('./aihankapps-hub-desk-social');
// Slots (2026-12-17, Hank asked to relax 「名額卡住」): a Muse's slot only counts cards it has in hand —
// claimed, or coding with itself as the coder. Reviewing, verifying, blocked and Dot-coding cards wait on
// someone else and no longer hold the slot. Each lane (code, ops/other, verify) has one slot, checked when
// claiming new work under a per-Muse advisory lock. Returned work (reopen, fix, unblock) is always accepted.
// The old unique indexes (one active card per Muse, one coding card per coder) are dropped; only Dot keeps
// a database-enforced single coding card. Rolling back to older code re-creates the old indexes and fails
// while any Muse holds two active cards: move the extras out of the active states before rolling back.
const MUSE_INDEX = 'aihankapps_hub_tasks_one_muse';
const MUSE_MAIN_INDEX = 'aihankapps_hub_tasks_one_muse_main';
const CODER_INDEX = 'aihankapps_hub_tasks_one_coder';
const DOT_CODER_INDEX = 'aihankapps_hub_tasks_one_dot_coder';
const ATTACHMENT_MAX_BYTES = 2 * 1024 * 1024; // stored size cap, checked after WebP conversion (#476)
const ATTACHMENT_UPLOAD_MAX_BYTES = 10 * 1024 * 1024; // raw upload cap before conversion
// Counts only pictures still in the database (看板 #371): the ones already moved to Flickr take no space.
// 12/26 看板 #1060: a card that is fixed and re-tested round after round hit the old 60 within 3 days, so every
// card now gets the count routine cards had. Database space is held by the total bytes below, not by the count.
const ATTACHMENT_MAX_COUNT = 150;
const ATTACHMENT_MAX_TOTAL_BYTES = 40 * 1024 * 1024; // per-card total cap (看板 #97)
const PICTURE_LIMIT_HINT = '這張卡的圖片滿了。每張卡留最新的 80 張（最多 20 MB），更早的圖傳上來滿 1 小時後會自動搬走、空出位置，原本的連結照常打得開。約 10 分鐘搬一輪，請晚點再傳；要馬上交，請把幾張畫面拼成一張再上傳。';
const ATTACHMENT_TYPES = {
    'image/png': ['.png'],
    'image/jpeg': ['.jpg', '.jpeg'],
    'image/webp': ['.webp'],
};
const STATUSES = ['open', 'claimed', 'coding', 'reviewing', 'verifying', 'awaiting_acceptance', 'accepted', 'blocked', 'cancelled'];
const KINDS = ['code', 'ops', 'verify', 'other'];
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
const DEFAULT_PRIORITY = 'P2';
const ACTIVE = ['claimed', 'coding', 'reviewing', 'verifying', 'blocked'];
const HANDS_ON = ['claimed', 'coding'];
const laneOf = kind => (kind === 'verify' ? 'verify' : kind === 'code' ? 'code' : 'ops');
const TERMINAL = ['accepted', 'cancelled'];
const TEXT_MAX = 8 * 1024;
const STALE_MS = 6 * 60 * 60 * 1000;
const sqlList = values => values.map(value => "'" + value + "'").join(', ');
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${TASK_TABLE} (
        id BIGSERIAL PRIMARY KEY, title TEXT NOT NULL, requirements TEXT NOT NULL, acceptance TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN (${sqlList(KINDS)})), repo TEXT,
        status TEXT NOT NULL CHECK (status IN (${sqlList(STATUSES)})),
        claimed_by TEXT, coder TEXT CHECK (coder IS NULL OR coder = 'dot' OR coder ~ '^muse-[0-9]+$'),
        reviewer TEXT CHECK (reviewer IS NULL OR reviewer ~ '^muse-[0-9]+$'),
        pr_urls TEXT[] NOT NULL DEFAULT '{}', merge_sha TEXT, evidence TEXT,
        blocked_from TEXT, blocked_by TEXT, submitted_by TEXT, submitted_coder TEXT, created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    // A constant default fills existing P1 rows without touching their timestamps or event history.
    `ALTER TABLE ${TASK_TABLE} ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT '${DEFAULT_PRIORITY}'
        CHECK (priority IN (${sqlList(PRIORITIES)}))`,
    // #62: a muse may be the designated coder, reviewed by another muse. Widen the old
    // coder='dot' check and add reviewer; both steps are rerun-safe on existing data.
    `ALTER TABLE ${TASK_TABLE} ADD COLUMN IF NOT EXISTS reviewer TEXT
        CHECK (reviewer IS NULL OR reviewer ~ '^muse-[0-9]+$')`,
    // #92 Dot 必修: who submitted this round for acceptance, kept apart from claimed_by/coder so a
    // role reassign in awaiting_acceptance cannot erase the self-acceptance guard's identity.
    `ALTER TABLE ${TASK_TABLE} ADD COLUMN IF NOT EXISTS submitted_by TEXT`,
    `ALTER TABLE ${TASK_TABLE} ADD COLUMN IF NOT EXISTS submitted_coder TEXT`,
    // 12/18 急件 938: a long-running routine card (例行：每 2 小時巡社團、每天 10:05 排程) stays claimed
    // forever, so it must not hold the Muse's lane slot; the seat holder marks it with PATCH { routine }.
    `ALTER TABLE ${TASK_TABLE} ADD COLUMN IF NOT EXISTS routine BOOLEAN NOT NULL DEFAULT false`,
    // 12/25 急件 5076: a blocked card may wait on the Mac or on Hank instead of the person who holds it.
    `ALTER TABLE ${TASK_TABLE} ADD COLUMN IF NOT EXISTS waiting_on TEXT
        CHECK (waiting_on IS NULL OR waiting_on IN ('mac', 'hank'))`,
    // 12/25 急件 5077: who cannot take a card right now (one row, replaced by the work console every few minutes).
    `CREATE TABLE IF NOT EXISTS ${AVAILABILITY_TABLE} (
        id SMALLINT PRIMARY KEY CHECK (id = 1), unavailable JSONB NOT NULL,
        reported_by TEXT NOT NULL, reported_at TIMESTAMPTZ NOT NULL
    )`,
    // 2026-12-31 急件 8642: what the board really refused, so that nobody has to guess it from the words on a card.
    // Codes and names only: never the request body, a note or a title. Kept for REFUSAL_KEEP_DAYS.
    `CREATE TABLE IF NOT EXISTS ${REFUSAL_TABLE} (
        id BIGSERIAL PRIMARY KEY, actor TEXT NOT NULL, task_id BIGINT, action TEXT NOT NULL, code TEXT NOT NULL,
        reason TEXT, from_status TEXT, to_status TEXT, at TIMESTAMPTZ NOT NULL
    )`,
    `ALTER TABLE ${TASK_TABLE} DROP CONSTRAINT IF EXISTS ${TASK_TABLE}_coder_check`,
    `DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${TASK_TABLE}_coder_roles_check') THEN
            ALTER TABLE ${TASK_TABLE} ADD CONSTRAINT ${TASK_TABLE}_coder_roles_check
                CHECK (coder IS NULL OR coder = 'dot' OR coder ~ '^muse-[0-9]+$');
        END IF;
    END $$`,
    `DROP INDEX IF EXISTS ${MUSE_INDEX}`,
    `DROP INDEX IF EXISTS ${MUSE_MAIN_INDEX}`,
    `DROP INDEX IF EXISTS ${CODER_INDEX}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS ${DOT_CODER_INDEX} ON ${TASK_TABLE} (coder)
        WHERE status = 'coding' AND coder = 'dot'`,
    `CREATE TABLE IF NOT EXISTS ${EVENT_TABLE} (
        id BIGSERIAL PRIMARY KEY, task_id BIGINT NOT NULL REFERENCES ${TASK_TABLE}(id),
        actor TEXT NOT NULL, from_status TEXT, to_status TEXT NOT NULL, note TEXT,
        at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_task_events_task ON ${EVENT_TABLE} (task_id, id DESC)`,
    `CREATE OR REPLACE FUNCTION aihankapps_hub_preserve_task_events() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Task events are append-only'; END;
    $$`,
    `DROP TRIGGER IF EXISTS aihankapps_hub_preserve_task_events ON ${EVENT_TABLE}`,
    `CREATE TRIGGER aihankapps_hub_preserve_task_events BEFORE UPDATE OR DELETE OR TRUNCATE ON ${EVENT_TABLE}
        FOR EACH STATEMENT EXECUTE FUNCTION aihankapps_hub_preserve_task_events()`,
    // Card screenshots live in the hub database itself: no new storage key, and the bytes are only
    // ever served back with the fixed image Content-Type recorded after the magic-bytes check.
    `CREATE TABLE IF NOT EXISTS ${ATTACHMENT_TABLE} (
        id BIGSERIAL PRIMARY KEY, task_id BIGINT NOT NULL REFERENCES ${TASK_TABLE}(id),
        filename TEXT NOT NULL, mime TEXT NOT NULL CHECK (mime IN (${sqlList(Object.keys(ATTACHMENT_TYPES))})),
        size INT NOT NULL CHECK (size > 0 AND size <= ${ATTACHMENT_MAX_BYTES}),
        data BYTEA NOT NULL, uploaded_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_task_attachments_task ON ${ATTACHMENT_TABLE} (task_id, id)`,
    // Pictures past 3 days, or behind the newest ones of a busy card, live on Flickr; the row keeps the link
    // (hub-attachment-archive.js).
    ...ARCHIVE_SCHEMA,
    // Routine cards also take finished clips (hub-task-video.js).
    ...video.VIDEO_SCHEMA(`mime IN (${sqlList(Object.keys(ATTACHMENT_TYPES))}) AND size <= ${ATTACHMENT_MAX_BYTES}`),
];

const isMuse = actor => mailbox.MUSE_IDS.includes(actor);
const secretPattern = /(?:\bsk-(?=[A-Za-z0-9_-]{12})|\bghp_|\bgithub_pat_|\bwmcp_)[A-Za-z0-9_-]+|\bBearer\s+[A-Za-z0-9._~+\/-]{12,}/i;
const bareEvidenceHash = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
function looksLikeSecret(value) {
    // Explicit credential markers win even if the token that follows looks like a hash.
    return secretPattern.test(value) || (value.match(/[A-Za-z0-9]{32,}/g) || [])
        .some(token => !bareEvidenceHash.test(token));
}
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const taskErrors = new Map(Object.entries({
    TASK_UNAUTHORIZED: 401, TASK_FORBIDDEN: 403, TASK_NOT_FOUND: 404, TASK_METHOD: 405,
    TASK_TAKEN: 409, TASK_LIMIT: 409, CODER_BUSY: 409, TASK_TRANSITION: 409, TASK_ASSIGNEE: 409,
    TASK_SHAPE: 400, TASK_SECRET: 400, TASK_CONTACT: 400, TASK_TEXT_LIMIT: 400, TASK_MAILBOX_BUSY: 503,
    TASK_ATTACHMENT_TYPE: 400, TASK_ATTACHMENT_SIZE: 413, TASK_ATTACHMENT_LIMIT: 409,
    TASK_ATTACHMENT_EXPIRED: 410, TASK_ATTACHMENT_UNAVAILABLE: 502,
    TASK_VIDEO_ROUTINE_ONLY: 409, TASK_VIDEO_DUPLICATE: 409, TASK_ATTACHMENT_BUSY: 503,
}));
function fail(code, detail) {
    throw Object.assign(new Error(code), { code, status: taskErrors.get(code), detail });
}
// #103: shape errors name the offending fields and the allowed shape, without echoing values.
// `example` has to work when it is copied: callers with a real one pass it, the rest only list the allowed fields.
const ROLE_FIELDS = ['coder', 'reviewer', 'assignee', 'claimedBy'];
function shape(body, names, example = null) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        fail('TASK_SHAPE', { reason: 'body_must_be_object', actualType: Array.isArray(body) ? 'array' : typeof body,
            allowedFields: names, ...(example ? { example } : {}) });
    }
    const extraFields = Object.keys(body).filter(key => !names.includes(key));
    if (extraFields.length) {
        fail('TASK_SHAPE', { reason: 'extra_fields', extraFields, allowedFields: names,
            fix: '拿掉 ' + extraFields.join('、') + (extraFields.some(field => ROLE_FIELDS.includes(field)) && names.includes('to') ? '。換人是另一個動作：PATCH /tasks/<卡號>' : ''), ...(example ? { example } : {}) });
    }
}
// 待接的卡只能由要做的 muse 自己接。寫的人已經指定（coder 是 muse）時，claim 只收那一個人。
const claimHint = task => ({
    ...(isMuse(task.coder) ? { whoCanTransition: task.coder } : {}),
    hint: `待接的卡用 POST /tasks/${task.id}/claim 接，不是轉狀態` + (isMuse(task.coder) ? `；只有 ${task.coder} 能接` : ''),
});
const namesVerifier = task => isMuse(task.reviewer) && task.reviewer !== (task.coder || 'dot');
// #103: every 409 says where the card is, where it was headed, why it was refused, what is
// missing (with an example shape), who can move it next, and which transitions are allowed.
function transitionDetail(task, to, reason, holder = null, extra = {}) {
    return { currentStatus: task.status, targetStatus: to, reason,
        waitingFor: waitingFor(task, holder), ...extra };
}
function safeText(value, { required = false, max = TEXT_MAX, field = null } = {}) {
    if ((value === undefined || value === null) && !required) return null;
    if (typeof value !== 'string') {
        fail('TASK_SHAPE', { reason: value == null ? 'missing_field' : 'wrong_type', field,
            actualType: value === null ? 'null' : typeof value, example: { [field || 'text']: '…' } });
    }
    const control = CONTROL.exec(value);
    if (control) {
        fail('TASK_SHAPE', { reason: 'control_character', field, position: control.index,
            category: 'U+' + control[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0') });
    }
    if (looksLikeSecret(value)) fail('TASK_SECRET');
    const bytes = Buffer.byteLength(value, 'utf8');
    if (bytes > max) fail('TASK_TEXT_LIMIT', { reason: 'text_too_long', field, length: value.length, bytes, maxBytes: max });
    const trimmed = value.trim();
    if (required && !trimmed) fail('TASK_SHAPE', { reason: 'missing_field', field, example: { [field || 'text']: '…' } });
    return trimmed || null;
}
// Comments and evidence stay on the card for good: a mailbox or phone number is sent back with what to write instead.
function safeNote(value, options = {}) {
    const text = safeText(value, options), kind = text && findContact(text);
    if (kind) {
        const name = kind === 'email' ? '信箱' : '電話';
        fail('TASK_CONTACT', { reason: 'contact_in_text', field: options.field || 'note', kind,
            fix: `內文有${name}，留言存了就不能改，所以沒有寫入。請改寫代號再送，例如「商家A的${name}」「申請人K003的${name}」；真的要用時到原信或原頁面看。系統寄件地址（noreply 這類）可以寫` });
    }
    return text;
}
function safePrUrl(value) {
    const url = safeText(value, { max: 500 });
    if (url && !/^https:\/\/github\.com\/[a-z\d_.-]+\/[a-z\d_.-]+\/pull\/[1-9]\d*\/?$/i.test(url)) {
        fail('TASK_SHAPE', { reason: 'invalid_pr_url', field: 'prUrl',
            example: { prUrl: 'https://github.com/<owner>/<repo>/pull/<number>' } });
    }
    // One canonical shape (no trailing slash) so re-sending the same PR dedupes (#135).
    return url ? url.replace(/\/$/, '') : url;
}
function prUrlRepo(url) {
    const match = /^https:\/\/github\.com\/([a-z\d_.-]+\/[a-z\d_.-]+)\/pull\/[1-9]\d*$/i.exec(url || '');
    return match ? match[1] : null;
}
// 12/27 escalate-5961: a card created with a bare repo name (「repo：wishlist-app」) kept it as is, so every PR was refused 400
// pr_repo_mismatch and nobody could edit the field. A bare name means the portfolio owner's repo: stored in full on
// creation, and read the same way for cards that already have it.
const PORTFOLIO_OWNER = 'HankHuang0516';
function fullRepo(repo) {
    const value = String(repo || '').trim();
    return /^[a-z\d_.-]+$/i.test(value) ? PORTFOLIO_OWNER + '/' + value : value || null;
}
// 12/18 escalate-1158: a kids-app card (repo chinesewords-web) also needs its EClaw PR (sitemap, deploy folder);
// attaching it was refused 400 pr_repo_mismatch, so the console's title autolink kept failing and the patrol kept
// listing it. A PR from another repo of the same owner is part of the same work; another owner is still a mistake.
function prRepoAllowed(prUrl, taskRepo) {
    if (!fullRepo(taskRepo)) return true;
    const pr = String(prUrlRepo(prUrl) || '').toLowerCase(), want = fullRepo(taskRepo).toLowerCase();
    return pr === want || (pr.split('/')[0] !== '' && pr.split('/')[0] === want.split('/')[0]);
}
// #62 roles: explicit coder/reviewer fields win; otherwise the requirements first line may say
// 「寫：muse-N｜審：muse-M」 (parenthetical notes after each id are allowed). Unspecified keeps the
// old behaviour: coder resolves to dot at claimed→coding and the assignee reviews.
// 12/19 escalate-1309: UI cards put 「照共用設計手冊」 on the first line (design handbook rule), which pushed
// 「寫：muse-2｜驗：muse-10」 to line 2 — #229 was stored with no reviewer, so the verifier's E2E pass 409'd twice.
// Roles are read from the first three lines; the first line that names a role wins.
const ROLE_LINES = 3;
function parseRoles(requirements) {
    const lines = String(requirements || '').split('\n', ROLE_LINES);
    const find = re => { for (const line of lines) { const m = re.exec(line); if (m) return m[1]; } return undefined; };
    // 12/17 merge-then-E2E: 「驗：muse-M」 names the same role as 「審：」 — the agent who tests it after the merge.
    // #141: non-code cards name the same role 「核對：muse-M」 (e.g. 「執行：muse-8｜核對：muse-13」);
    // the executor is whoever claims the card, so 執行 is not stored as coder.
    return { coder: find(/(?:^|[｜|])\s*寫：\s*(dot|muse-\d+)/), reviewer: find(/(?:^|[｜|])\s*(?:審|驗|核對)：\s*(muse-\d+)/) };
}
// 12/19 急件 1557：改派只改欄位，需求前三行的「寫：／驗：／指定：」還是舊人（需求建卡後改不了），巡檢、muse、值班照文字
//   讀到舊人——#302 改派 muse-24 後，巡檢照「指定：muse-10」報「指定給用量用完的人」55 分鐘，值班也沒辦法消掉。
//   → 改派時把前三行裡的角色同步改寫成欄位現在的人：只換 muse 代號，其他字不動；非程式卡沒有指定的人就在第一行前面補上。
const EXECUTOR_RE = /((?:^|[｜|])\s*(?:指定|執行)[：:]\s*)(muse-\d+)/;
function namedExecutor(requirements) {
    for (const line of String(requirements || '').split('\n', ROLE_LINES)) { const m = EXECUTOR_RE.exec(line); if (m) return m[2]; }
    return null;
}
// Who a card names to do it: a muse coder on a code card, otherwise 「執行／指定」 in the first lines or 【指定 muse-N】 in the title.
function designated(task) {
    return (task.kind === 'code' && isMuse(task.coder) ? task.coder : null) ||
        namedExecutor(task.requirements) || assignedOf(task.title);
}
// 附件載體卡只放附件、不用人接（工作總站自動開），不查指定的人。
const isCarrier = task => /【[^】]*載體[^】]*】/.test(String(task.title || ''));
function syncRoleLines(requirements, { coder, reviewer, executor }) {
    const lines = String(requirements || '').split('\n');
    const n = Math.min(ROLE_LINES, lines.length);
    const swap = (line, re, who) => (who ? line.replace(re, (m, pre) => pre + who) : line);
    let hasExecutor = false;
    for (let i = 0; i < n; i++) {
        let line = swap(lines[i], /((?:^|[｜|])\s*寫[：:]\s*)(?:dot|muse-\d+)/, coder);
        line = swap(line, /((?:^|[｜|])\s*(?:審|驗|核對)[：:]\s*)muse-\d+/, reviewer);
        if (EXECUTOR_RE.test(line)) hasExecutor = true;
        lines[i] = swap(line, EXECUTOR_RE, executor);
    }
    if (executor && !hasExecutor) lines[0] = `指定：${executor}｜${lines[0]}`;
    return lines.join('\n');
}
// Cards created before the line-2 fix kept reviewer null although the requirements name one: read it from there
// (never the writer), and the next transition stores it, so the card heals itself.
// 12/27 escalate-5938: the same goes for the writer. A code card whose 「寫：muse-N」 was added after creation kept coder null,
// so claimed→coding stored 'dot': the work was mailed to Dot, and sending the card back hit CODER_BUSY on Dot's single slot.
// Only when that Muse holds the card and somebody else reviews it (a Muse writer always needs another reviewer).
function withNamedRoles(task) {
    if (!task || (task.reviewer && task.coder)) return task;
    const named = parseRoles(task.requirements);
    if (!task.reviewer && named.reviewer && named.reviewer !== task.coder) task = { ...task, reviewer: named.reviewer };
    if (!task.coder && task.kind === 'code' && isMuse(named.coder) && named.coder === task.claimed_by &&
        task.reviewer && task.reviewer !== named.coder) task = { ...task, coder: named.coder };
    return task;
}
function newTask(actor, body, holder = null, desk = null) {
    if (!['commander', 'console', 'admin'].includes(actor) && actor !== holder && !deputy.isDeputy(desk, actor)) fail('TASK_FORBIDDEN');
    shape(body, ['title', 'requirements', 'acceptance', 'kind', 'repo', 'priority', 'coder', 'reviewer', 'assignee', 'routine', 'assignAnyway', 'reason'], friendly.EXAMPLES.create);
    const example = body.kind === 'code' ? friendly.EXAMPLES.createCode : friendly.EXAMPLES.create;
    const wrong = (field, reason, fix, extra = {}) => fail('TASK_SHAPE', { reason, field, fix, ...extra, example });
    const priority = body.priority === undefined ? DEFAULT_PRIORITY : body.priority;
    if (!KINDS.includes(body.kind)) wrong('kind', body.kind == null ? 'missing_field' : 'invalid_value', 'kind 只能填 ' + KINDS.join('、'), { allowed: KINDS });
    if (!PRIORITIES.includes(priority)) wrong('priority', 'invalid_value', 'priority 只能填 ' + PRIORITIES.join('、') + '，不填就是 ' + DEFAULT_PRIORITY, { allowed: PRIORITIES });
    if (body.routine !== undefined && typeof body.routine !== 'boolean') wrong('routine', 'wrong_type', 'routine 只能填 true 或 false');
    if (body.assignee !== undefined && !isMuse(body.assignee)) wrong('assignee', 'invalid_value', 'assignee 要寫 muse-N');
    let requirements = safeText(body.requirements, { required: true, field: 'requirements' });
    const parsed = parseRoles(requirements);
    let coder = body.coder === undefined ? parsed.coder : body.coder;
    const reviewer = body.reviewer === undefined ? parsed.reviewer : body.reviewer;
    if (body.assignee !== undefined) {
        if (body.kind !== 'code') {
            const named = namedExecutor(requirements);
            if (named && named !== body.assignee) wrong('assignee', 'two_people', '需求前三行寫的是 ' + named + '，assignee 是 ' + body.assignee + '，留一個');
            requirements = syncRoleLines(requirements, { executor: body.assignee });
        } else if (coder && coder !== body.assignee) wrong('assignee', 'two_people', '寫的人是 ' + coder + '，assignee 是 ' + body.assignee + '，留一個');
        else coder = body.assignee;
    }
    if (coder !== undefined && coder !== null && coder !== 'dot' && !isMuse(coder)) wrong('coder', 'invalid_value', 'coder 要寫 dot 或 muse-N');
    if (reviewer !== undefined && reviewer !== null && !isMuse(reviewer)) wrong('reviewer', 'invalid_value', 'reviewer 要寫 muse-N');
    // #141: coder only makes sense on code cards, but every kind may name a reviewer (驗的人)
    // so the checker can note/attach/transition on verify/ops/other cards too. A muse coder
    // must name a different muse to review, so nobody can review their own work by omission.
    if (coder && body.kind !== 'code') wrong('coder', 'coder_is_for_code', '只有 kind 是 code 的卡有寫的人。這張是 ' + body.kind + '：拿掉 coder（需求裡的「寫：」也改掉），要做的人用 assignee，或在第一行寫「執行：muse-N」');
    if (coder && reviewer && coder === reviewer) wrong('reviewer', 'same_person', '寫的人和驗的人不能都是 ' + coder);
    if (coder && coder !== 'dot' && !reviewer) wrong('reviewer', 'missing_field', '寫的人是 ' + coder + '，要再寫 reviewer（驗的人，另一個 muse）');
    return {
        title: safeText(body.title, { required: true, max: 512, field: 'title' }),
        requirements,
        acceptance: safeText(body.acceptance, { required: true, field: 'acceptance' }),
        kind: body.kind, priority, routine: body.routine === true,
        repo: fullRepo(safeText(body.repo, { max: 300 })),
        coder: coder || null, reviewer: reviewer || null,
        assignAnyway: assignReason(body.assignAnyway),
    };
}
const assignReason = value => safeText(value, { field: 'assignAnyway', max: 1024 });
const WAITING_ON = { mac: 'Mac', hank: 'Hank' };
function safeWaitingOn(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || !Object.hasOwn(WAITING_ON, value)) {
        fail('TASK_SHAPE', { reason: 'unknown_waiting_on', field: 'waitingOn', allowed: Object.keys(WAITING_ON),
            fix: 'waitingOn 只收 mac 或 hank。在等別的 muse 就不要帶 waitingOn，把等誰寫在 note，並用 muse.send 告訴對方', example: { waitingOn: 'mac' } });
    }
    return value;
}
function transitionInput(body) {
    shape(body, ['to', 'note', 'prUrl', 'mergeSha', 'evidence', 'waitingOn', 'seenEvent', 'basis', 'submittedFor'], friendly.EXAMPLES.move);
    if (!STATUSES.includes(body.to) && body.to !== 'reopened') {
        fail('TASK_TRANSITION', { reason: 'unknown_status',
            targetStatus: typeof body.to === 'string' && /^[a-z_]{1,30}$/.test(body.to) ? body.to : null,
            allowedTransitions: [...STATUSES, 'reopened'],
            example: { to: 'awaiting_acceptance', evidence: '…' } });
    }
    const note = safeNote(body.note, { field: 'note' }), evidence = safeNote(body.evidence, { field: 'evidence' }),
        prUrl = safePrUrl(body.prUrl);
    const mergeSha = body.mergeSha == null ? null : body.mergeSha;
    if (mergeSha !== null && (typeof mergeSha !== 'string' || !/^[0-9a-f]{7,40}$/i.test(mergeSha))) {
        fail('TASK_SHAPE', { reason: 'invalid_value', field: 'mergeSha', fix: 'mergeSha 是合併後的 commit 編號，7 到 40 個 0-9a-f 字元；沒有就不要帶', example: { to: 'verifying', mergeSha: 'abcdef123' } });
    }
    // 看板卡 1539: the seat submitting on the checker's behalf names who it submits for, so the
    // submitter recorded is the checker — not the seat, who then could not accept the card.
    const submittedFor = body.submittedFor == null ? null : body.submittedFor;
    if (submittedFor !== null && (!isMuse(submittedFor) || body.to !== 'awaiting_acceptance')) {
        fail('TASK_SHAPE', { reason: 'invalid_value', field: 'submittedFor',
            fix: 'submittedFor 只在轉 awaiting_acceptance 時填核對人的 muse-N', example: { to: 'awaiting_acceptance', evidence: '…', submittedFor: 'muse-5' } });
    }
    const waitingOn = safeWaitingOn(body.waitingOn);
    if (waitingOn && body.to !== 'blocked') {
        fail('TASK_SHAPE', { reason: 'waiting_on_requires_blocked', field: 'waitingOn',
            example: { to: 'blocked', waitingOn, note: '等 Mac 錄完音' } });
    }
    return { to: body.to, note, evidence, prUrl, mergeSha, waitingOn, submittedFor };
}

// 12/29 escalate-6762: #1326 was a code card the Mac finished without a PR. Its checker had verified everything, yet every move
// was a 409 (submitting from coding is the seat's, verifying wants a mergeSha), so the seat had to submit it. A code card with
// no PR at all may be submitted by its named checker, who is neither the writer nor the person holding it, with the result in
// the evidence (「未解釋 0」). As soon as the card has a PR or a merge SHA, the PR rules apply again.
const CHECKED_CLEAN = /未解釋\s*(?:數|項)?\s*(?:[:：=]|為|是)?\s*0(?![\d.])/;
const hasPr = task => (Array.isArray(task.pr_urls) && task.pr_urls.length > 0) || !!task.merge_sha;
const namedChecker = (task, actor) => isMuse(actor) && actor === task.reviewer && actor !== (task.coder || 'dot') && actor !== task.claimed_by;

// A card waiting on the Mac for work that arrives in batches (escalate-8600).
const BATCH_NOTE = /本批\s*[:：]\s*\S/;
const BATCH_HINT = '分批的卡：note 寫「本批：這次要做的範圍」。做完這批再轉 blocked，note 寫在等什麼、哪天再看；全部做完照常驗證、等驗收';
const batchResume = (task, from, to) => from === 'blocked' && to === 'coding' && task.kind === 'code' &&
    task.waiting_on === 'mac' && !!task.claimed_by && !!task.coder;

// Decide without side effects; persistence below owns the concurrency and audit trail.
// `asDeputy`: a deputy accepting or returning a finished card (transition() below decides when that applies).
function decideTransition(task, actor, input, holder = null, asDeputy = false) {
    task = withNamedRoles(task);
    const { to, note, evidence, prUrl, mergeSha } = input;
    const submittedFor = input.submittedFor || null;
    const from = task.status;
    const owner = isMuse(actor) && actor === task.claimed_by;
    // #62 roles: an unspecified coder is dot (old behaviour); an unspecified reviewer is the assignee.
    const coder = task.coder || (task.kind === 'code' ? 'dot' : null);
    const museCoder = coder !== null && coder !== 'dot';
    const reviewer = task.reviewer || task.claimed_by;
    const isCoder = actor === coder;
    const isReviewer = isMuse(actor) && actor === reviewer && actor !== coder;
    // muse→muse mail cannot use 'review' (mailbox MUSE_TO_MUSE), so role notices use info there.
    const roleNotice = (fromId, recipient, action) =>
        notice(fromId, recipient, isMuse(fromId) && isMuse(recipient) ? 'info' : 'review', action);
    const maySupervise = actor === 'commander' || actor === 'admin' || (holder !== null && actor === holder) || asDeputy;
    // Nobody accepts/reopens their own submission — including after a role reassign overwrote
    // claimed_by/coder, which is why the submitter identity is stored separately (#92).
    const ownSubmission = actor === task.claimed_by || actor === coder || actor === task.reviewer ||
        actor === task.submitted_by || actor === task.submitted_coder;
    // 看板卡 1539: a refusal to accept must say who can close the card now, or that it needs the Mac.
    const ownIdentities = [task.claimed_by, coder, task.reviewer, task.submitted_by, task.submitted_coder];
    const whoCanAccept = holder && !ownIdentities.includes(holder) ? [holder] : '要 Mac';
    const ownRefusal = () => fail('TASK_FORBIDDEN', transitionDetail(task, to, 'own_submission', holder,
        { whoCanAccept, hint: '自己做、自己核對或自己交的卡不能自己結。現在誰可以結：' +
            (Array.isArray(whoCanAccept) ? whoCanAccept.join('、') : whoCanAccept) }));
    // The seat holder supervises under their own identity — never as commander, whose mailbox quota is Claude's.
    const supervisorSender = actor === 'admin' ? 'hank' : actor;
    const supervisorName = actor === 'admin' ? '管理者' : holder !== null && actor === holder ? '總指揮（' + actor + '）' : asDeputy ? '副指揮（' + actor + '）' : '總指揮';
    // 12/17 (Hank：「整個流程必須考慮到各種場景 盡量放寬限制 必須要提高任務結案效率」): everyone on the card — assignee,
    // writer, verifier, the seat — can move it along; the console (the executor, right after it merges) can hand a
    // merged card to the verifier.
    const worker = owner || isCoder || isReviewer;
    const workerSender = isMuse(actor) || actor === 'dot' ? actor : supervisorSender;
    const actorName = actor === 'console' ? '工作總站（合併後自動）' : worker && !maySupervise ? actor : supervisorName;
    const toCoder = action => (!coder || coder === actor ? null
        : isMuse(actor) || actor === 'dot' ? roleNotice(actor, coder, action) : notice(supervisorSender, coder, 'info', supervisorName + action));
    if (submittedFor && !(maySupervise && !asDeputy && ['ops', 'verify'].includes(task.kind) &&
        submittedFor === task.reviewer && submittedFor !== actor && evidence)) {
        fail('TASK_TRANSITION', transitionDetail(task, to, 'submitted_for_not_checker', holder,
            { whoCanTransition: [task.reviewer, holder || 'commander'].filter(Boolean),
              hint: '代交只限值班替核對人交：submittedFor 要寫卡面核對人 ' + (task.reviewer || '（這張卡沒有核對人）') +
                '，並附 evidence；核對人也可以自己轉等驗收' }));
    }
    const submitted = () => {
        // Evidence in: ask the seat to accept (from a worker), or tell the assignee (from a supervisor).
        if (worker && !(maySupervise && !owner && !isCoder && !isReviewer)) {
            message = notice(workerSender, 'commander', 'done', '驗證證據已附在看板，請驗收');
            if (holder && holder !== actor) extraMessages.push(notice(workerSender, holder, 'info', '驗證證據已附在看板，請驗收'));
        } else if (task.claimed_by && task.claimed_by !== actor) {
            message = notice(supervisorSender, task.claimed_by, 'info', supervisorName + '已把任務轉等驗收');
        }
    };
    const next = { ...task, status: to };
    const notice = (fromId, recipient, type, action) => ({ fromId, to: recipient, type, body: action + '（任務 #' + task.id + '）' });
    let message = null;
    const extraMessages = [];

    if (to === 'cancelled' && maySupervise) {
        if (from === 'cancelled') return { next: task, message: null, unchanged: true };
    } else if (from === 'blocked' && to === task.blocked_from && (maySupervise || actor === task.blocked_by ||
        (worker && task.waiting_on === 'mac'))) {
        // 12/27 escalate-5938: #1177 and #1179 were blocked by Dot waiting on the Mac; the Mac finished, but the writer and the
        // checker both got a 409 and the cards sat until the seat noticed. Whoever is on the card can put it back once the Mac
        // is done. Waiting on Hank stays with the person who blocked it and the supervisors: his answer may not be in yet.
        // No new evidence here: restoring a blocked state is not a new workflow step.
    } else if (batchResume(task, from, to) && maySupervise && !asDeputy) {
        // 12/31 escalate-8600: #996 waits for recordings the Mac delivers in batches. One batch was ready, but the card had been
        // blocked from awaiting_acceptance, so going back to work was a 409 and it stayed blocked on an old reason. The seat puts
        // it back to coding for this batch only; blocking it again gives a new reason. Nothing is submitted or accepted here.
        if (!BATCH_NOTE.test(note || '')) {
            fail('TASK_TRANSITION', transitionDetail(task, to, 'missing_fields', holder,
                { missingFields: ['note'], example: { to, note: '本批：這次要做的範圍' }, hint: BATCH_HINT }));
        }
        next.submitted_by = null;   // a new round: whoever submits this batch is recorded again
        next.submitted_coder = null;
        message = toCoder('這一批可以做了，範圍請看任務紀錄');
    } else if (['open', 'blocked'].includes(from) && to === 'awaiting_acceptance' &&
        ['ops', 'verify'].includes(task.kind) && evidence && CHECKED_CLEAN.test(evidence) &&
        isReviewer && actor !== task.claimed_by) {
        // 看板卡 1539 (1495): the checker had posted 未解釋 0 but the card was open, so only the seat
        // could submit it — and then the seat was recorded as submitter and could not accept it.
        next.evidence = evidence;
        submitted();
    } else if (['open', 'blocked'].includes(from) && to === 'awaiting_acceptance' &&
        ((from === 'blocked' && task.claimed_by) || submittedFor) &&
        (actor === 'commander' || actor === 'console' || (holder !== null && actor === holder))) {
        // 12/26 escalate-5795: the Mac took #1151 over while it was blocked (waiting on the Mac) and shipped it, and the
        // verifier passed every item, yet submitting it was a 409: the seat had to unblock, move to verifying, then submit.
        // The seat, commander and console submit it in one step, always with proof (merge SHA or what went live).
        if (!evidence && !mergeSha) {
            fail('TASK_TRANSITION', transitionDetail(task, to, 'missing_fields', holder,
                { missingFields: ['evidence'], example: { to, evidence: '已上線：…', mergeSha: '<合併 SHA>' },
                    hint: '卡住直接轉等驗收要附證據：evidence 寫上線說明，或帶 mergeSha（兩個給一個就可以）' }));
        }
        if (mergeSha) next.merge_sha = mergeSha;
        next.evidence = evidence || note || '已合併：' + mergeSha;
        if (actor === 'console') {
            message = notice('console', holder || 'commander', 'info', '工作總站：已附上線證據並轉等驗收，請驗收');
        } else submitted();
    } else if (to === 'blocked' && from !== 'blocked' && !TERMINAL.includes(from) && (owner || actor === task.coder || (isReviewer && task.reviewer === actor) || maySupervise) && note) {
        if (flow.holdWithoutDay(note)) {
            fail('TASK_TRANSITION', transitionDetail(task, to, 'missing_fields', holder,
                { missingFields: ['note'], example: { to, note: '緩辦，MM/DD HH:MM 再看。原因：…' }, hint: flow.HOLD_HINT }));
        }
        // 看板卡 1570: 轉卡住一定要填等誰、等什麼、哪天幾點再看（或等哪張卡），少一項退回並寫缺哪一項。
        const missingBlocked = blockedInfo.parse(note, { waitingOn: input.waitingOn }).missing;
        if (missingBlocked.length) {
            fail('TASK_TRANSITION', transitionDetail(task, to, 'missing_fields', holder,
                { missingFields: missingBlocked, example: blockedInfo.EXAMPLE,
                    hint: '轉卡住缺：' + missingBlocked.join('、') + '。note 照抄範例寫：等誰：Mac；等什麼：錄完音；再看：01/03 09:00（等別的 muse 就寫等誰：muse-N；等外部就寫等誰：外部；等哪張卡就寫等看板卡 N，再看時間照樣要寫）。' }));
        }
        next.blocked_from = from;
        // 12/24 escalate-4256: #928 only waited on Hank, but the seat holder could not mark it blocked (409), so it kept
        // muse-1's slot and #941 could not be claimed. A supervisor may block it too; the card still belongs to the person
        // doing it, who can put it back without asking.
        next.blocked_by = owner || actor === task.coder || (isReviewer && task.reviewer === actor)
            ? actor : task.claimed_by || task.coder || actor;
        next.waiting_on = input.waitingOn ?? null;
    } else if (from === 'claimed' && to === 'coding' && task.kind === 'code' &&
        ((museCoder ? isCoder : owner) || maySupervise)) {
        next.coder = coder;
        if (!museCoder) {
            // The mailbox reserves dispatch for commander. Use info under the assignee's actual identity.
            const fromId = owner ? actor : supervisorSender;
            message = { fromId, to: 'dot', type: 'info', body: (owner ? actor : supervisorName) + ' 把程式任務 #' + task.id + ' 交給你，需求在看板' };
        }
    } else if (from === 'coding' && ['reviewing', 'verifying', 'awaiting_acceptance'].includes(to) &&
        // #49 takeover stays for dot-coded cards; a muse coder cannot take over their own card
        // past the reviewer, only a supervisor can.
        ((owner && !museCoder) || maySupervise) && note) {
        // Dot has delivered (PR pushed / delivery event) but cannot move the card itself (#49 gap 1):
        // the assignee or the commander takes it over from coding, stating the delivery in the note.
        if (prUrl) next.pr_urls = [...new Set([...(task.pr_urls || []), prUrl])];
        if (mergeSha) next.merge_sha = mergeSha;
        if (to === 'awaiting_acceptance') {
            next.evidence = evidence || note;
            if (actor === task.claimed_by) {
                message = notice(actor, 'commander', 'done', '驗證證據已附在看板，請驗收');
                if (holder && holder !== actor) extraMessages.push(notice(actor, holder, 'info', '驗證證據已附在看板，請驗收'));
            } else if (task.claimed_by) {
                message = notice(supervisorSender, task.claimed_by, 'info', supervisorName + '已把任務轉等驗收');
                if (holder && actor === holder) extraMessages.push(notice(actor, 'commander', 'info', '任務已轉等驗收'));
            }
        } else if (actor !== task.claimed_by && task.claimed_by) {
            message = notice(supervisorSender, task.claimed_by, 'info',
                supervisorName + '已把任務轉' + (to === 'reviewing' ? '審查中' : '驗證中'));
        }
    } else if (from === 'coding' && to === 'reviewing' && isCoder && prUrl) {
        next.pr_urls = [...new Set([...(task.pr_urls || []), prUrl])];
        if (reviewer && reviewer !== actor) message = roleNotice(actor, reviewer, '程式已送審');
    } else if (from === 'claimed' && to === 'reviewing' && (owner || isCoder || maySupervise)) {
        // #167: a designated takeover (e.g. a Dot tracking card claimed by a muse who is not the
        // coder) may attach the PR and go straight to reviewing, instead of a meaningless
        // claimed→coding hop that dispatch never asked for. The reviewer alone may not do this
        // for the writer, and a PR URL is mandatory so reviewing always names what awaits merge.
        if (!prUrl) {
            fail('TASK_TRANSITION', transitionDetail(task, to, 'missing_fields', holder,
                { missingFields: ['prUrl'], example: { to, prUrl: 'https://github.com/<owner>/<repo>/pull/<number>' },
                    hint: 'claimed 直接轉審查中必須帶 prUrl；還沒有 PR 就先轉 coding' }));
        }
        if (!prRepoAllowed(prUrl, task.repo)) {
            fail('TASK_SHAPE', { reason: 'pr_repo_mismatch', field: 'prUrl', expectedRepo: task.repo,
                example: { prUrl: 'https://github.com/' + task.repo + '/pull/<number>' } });
        }
        next.pr_urls = [...new Set([...(task.pr_urls || []), prUrl])];
        if (task.kind === 'code') next.coder = coder;
        if (reviewer && reviewer !== actor) message = roleNotice(actor, reviewer, '程式已送審');
    } else if (['claimed', 'coding'].includes(from) && to === 'verifying' && task.kind !== 'code' &&
        (owner || isReviewer || maySupervise)) {
        // #141/#173: a non-code card goes to its checker with no mergeSha — nothing was merged,
        // so requiring one (the code-card rule) only produced missing_fields 409s (#172). The
        // executor, the checker themself, or the seat may make this move; waitingFor follows
        // the status to the reviewer.
        if (mergeSha) next.merge_sha = mergeSha;
        if (task.reviewer && task.reviewer !== actor) message = notice(actor, task.reviewer, 'info',
            actorName + '：已交核對，請逐條核對附證據');
        else if (isReviewer && task.claimed_by && task.claimed_by !== actor) message = notice(actor, task.claimed_by, 'info',
            actorName + '：核對中');
    } else if (from === 'verifying' && to === 'claimed' && task.kind !== 'code' &&
        (isReviewer || maySupervise) && note) {
        // #141: the checker found a problem on a non-code card — back to the executor (claimed),
        // the non-code counterpart of verifying→coding.
        if (task.claimed_by && task.claimed_by !== actor) {
            message = notice(actor, task.claimed_by, 'info', actorName + '：核對退回，原因請看任務紀錄');
        }
    } else if (from === 'verifying' && to === 'coding' && task.kind !== 'code' && (isReviewer || maySupervise) && note) {
        // 12/19 escalate-1309: checkers say 「退回修」 and send coding; on a non-code card that means back to the
        // executor — same move as verifying→claimed above, instead of a 409.
        next.status = 'claimed';
        if (task.claimed_by && task.claimed_by !== actor) {
            message = notice(actor, task.claimed_by, 'info', actorName + '：核對退回，原因請看任務紀錄');
        }
    } else if (from === 'reviewing' && to === 'coding' && (worker || maySupervise) && note && coder) {
        message = toCoder('審查退回，原因請看任務紀錄');
    } else if (to === 'verifying' && mergeSha && (['claimed', 'coding', 'reviewing'].includes(from)
        ? worker || maySupervise || actor === 'console'
        // 12/29 escalate-6878: the Mac merged the fix for #1331 while the card was blocked on the Mac, and handing it to the
        // verifier was a 409: the seat had to put it back to claimed first and leave notes about the detour. The same people
        // who may submit a blocked card may hand it over, and whoever is on the card once it only waited for the Mac.
        // #1333: a card the Mac wrote itself was never claimed. The seat hands it over just the same when it names a verifier.
        : from === 'blocked' && (task.claimed_by ? maySupervise || actor === 'console' || (worker && task.waiting_on === 'mac')
            : namesVerifier(task) && (maySupervise || actor === 'console')))) {
        // 12/17 (Hank：「PR綠燈直接merge再給另一個Agent直接e2e測試驗證」): reviewing means "PR sent, waiting for the merge".
        // Once merged, the card goes straight to verifying in one step from wherever it lagged (claimed, coding or
        // reviewing — the step-by-step walk kept hitting 409), and the verifier tests it end to end.
        next.merge_sha = mergeSha;
        if (!task.claimed_by) next.claimed_by = task.reviewer;   // from here on somebody holds it: the one who tests it
        if (prUrl) next.pr_urls = [...new Set([...(task.pr_urls || []), prUrl])];
        if (from === 'claimed' && task.kind === 'code') next.coder = coder;
        const verifier = isMuse(reviewer) && reviewer !== coder ? reviewer : null;
        const sender = actor === 'console' ? 'console' : workerSender;
        if (verifier && verifier !== actor) message = notice(sender, verifier, 'info', actorName + '：已合併，輪到你做完整 E2E 驗證（功能、UI/UX、各尺寸、回歸，附截圖）');
        else if (!verifier && (holder || 'commander') !== actor) message = notice(sender, holder || 'commander', 'info', '已合併，這張卡還沒有另一個驗的人，請指定（需求第一行「驗：muse-M」或改派）');
    } else if (from === 'verifying' && to === 'coding' && (worker || maySupervise) && note && coder) {
        // E2E found a problem: back to the writer (no slot check — returned work is always accepted); the fix goes
        // through the same PR → merge → verify loop.
        message = toCoder('E2E 驗證退回，原因請看任務紀錄');
    } else if (from === 'awaiting_acceptance' && to === 'verifying') {
        // #138: evidence too thin to accept — the seat holder or the verifier sends the card back
        // to verifying to collect the missing proof, instead of it sitting in awaiting_acceptance
        // (where only accepted/coding were reachable). The note must name the missing evidence.
        // waitingFor follows the status (reviewer), the verify lane holds no coder slot, and
        // coder/prUrls/mergeSha/attachments/evidence are untouched. The coder may not use this
        // to bounce their own card, and nobody else may either.
        if (actor !== holder && !asDeputy && !isReviewer) {
            fail('TASK_FORBIDDEN', transitionDetail(task, to, 'evidence_return_forbidden', holder,
                { whoCanTransition: [holder, task.reviewer].filter(Boolean) }));
        }
        if (!note) {
            fail('TASK_SHAPE', transitionDetail(task, to, 'missing_fields', holder,
                { missingFields: ['note'], example: { to, note: '缺：逐條 E2E 截圖…' } }));
        }
        if (reviewer && reviewer !== actor) {
            message = notice(actor, reviewer, 'info', actorName + '：證據不足退回驗證中，缺項請看任務紀錄');
        } else if (holder && holder !== actor) {
            message = notice(actor, holder, 'info', actor + '：證據不足退回驗證中補證據，缺項請看任務紀錄');
        }
    } else if (from === 'awaiting_acceptance' && to === 'claimed' && maySupervise && note && !coder) {
        // #141: acceptance return on a non-code card goes back to the executor, not to coding.
        if (ownSubmission) ownRefusal();
        if (task.claimed_by && task.claimed_by !== actor) {
            message = notice(supervisorSender, task.claimed_by, 'info', supervisorName + '驗收退回修正，原因請看任務紀錄');
        }
    } else if (from === 'awaiting_acceptance' && to === 'coding' && maySupervise && note && coder) {
        // Acceptance found a fix: straight back to the writer instead of reopen → claimed → coding.
        if (ownSubmission) ownRefusal();
        message = toCoder('驗收退回修正，原因請看任務紀錄');
    } else if (from === 'reviewing' && to === 'awaiting_acceptance' && evidence && mergeSha && (isReviewer || maySupervise)) {
        // Merged and already verified end to end in one go.
        next.merge_sha = mergeSha;
        next.evidence = evidence;
        submitted();
    } else if (from === 'verifying' && to === 'awaiting_acceptance' && evidence &&
        task.reviewer && task.reviewer !== coder && task.reviewer !== task.claimed_by &&
        !(isReviewer || maySupervise)) {
        // #106 防自轉：有另一位驗的人時，寫的人/接手者/其他 muse 不能自己轉等驗收，
        // 只有 reviewer 或值班（maySupervise）能轉。錯誤沿用 409 TASK_TRANSITION。
        // 12/29 #1324: the bare 409 did not say whose move it is, so the writer tried twice and asked the seat.
        fail('TASK_TRANSITION', transitionDetail(task, to, 'checker_must_submit', holder,
            { whoCanTransition: [task.reviewer, holder || 'commander'], hint: '這一步由驗的人 ' + task.reviewer + ' 轉（帶 evidence），寫的人不能自己轉。留言請 ' + task.reviewer + ' 轉，不用找值班' }));
    } else if (from === 'verifying' && to === 'awaiting_acceptance' && evidence && (worker || maySupervise)) {
        next.evidence = evidence;
        submitted();
    } else if (['claimed', 'coding'].includes(from) && to === 'awaiting_acceptance' && task.kind !== 'code' &&
        evidence && (owner || isReviewer || maySupervise)) {
        // #173: on a non-code card the checker who verified the work (or the executor, or the
        // seat) submits it for acceptance straight from claimed/coding with the evidence —
        // before this only the executor could, so a passed check still 409'd (#172). Code
        // cards keep the anti-self-submit rules below untouched.
        next.evidence = evidence;
        submitted();
    } else if (['claimed', 'coding'].includes(from) && to === 'awaiting_acceptance' && task.kind === 'code' &&
        !hasPr(task) && !prUrl && !mergeSha && namedChecker(task, actor) && CHECKED_CLEAN.test(evidence || '')) {
        next.evidence = evidence;
        next.checkedWithoutPr = true;   // transition() still refuses it when a PR is only mentioned in the card's notes
        submitted();
    } else if (from === 'claimed' && to === 'awaiting_acceptance' && owner && !museCoder && evidence) {
        next.evidence = evidence;
        message = notice(actor, 'commander', 'done', '驗證證據已附在看板，請驗收');
        // The seat holder is asked to accept too (unless they submitted it themself).
        if (holder && holder !== actor) extraMessages.push(notice(actor, holder, 'info', '驗證證據已附在看板，請驗收')); // muse->muse mail cannot use 'done' (A)
    } else if (from === 'awaiting_acceptance' && to === 'accepted' && maySupervise) {
        if (ownSubmission) ownRefusal(); // nobody accepts their own card, holder included
        // 看板卡 1539: a checker-submitted card may have nobody claimed; tell the submitter, not nobody.
        const tell = task.claimed_by || task.submitted_by;
        if (tell && tell !== actor) message = notice(supervisorSender, tell, 'info', supervisorName + '已驗收結案');
    } else if (from === 'awaiting_acceptance' && to === 'reopened' && maySupervise && note) {
        if (ownSubmission) ownRefusal();
        next.status = 'claimed';
        const tell = task.claimed_by || task.submitted_by;
        if (tell && tell !== actor) message = notice(supervisorSender, tell, 'info', supervisorName + '驗收退回，原因請看任務紀錄');
    } else if (from === 'awaiting_acceptance' && to === 'accepted' && ownSubmission) {
        // 看板卡 1539: a non-supervisor who did/checked/submitted it gets the same answer as the
        // seat does — who can close it now, or 要 Mac — not a bare transition_not_allowed.
        fail('TASK_TRANSITION', transitionDetail(task, to, 'own_submission', holder,
            { whoCanAccept, hint: '自己做、自己核對或自己交的卡不能自己結。現在誰可以結：' +
                (Array.isArray(whoCanAccept) ? whoCanAccept.join('、') : whoCanAccept) }));
    } else {
        // #103: name the missing field when the move itself is a known one, instead of a bare 409.
        const required = {
            'reviewing>coding': 'note', 'reviewing>verifying': 'mergeSha',
            'blocked>verifying': task.claimed_by || namesVerifier(task) ? 'mergeSha' : null,
            // #173: mergeSha is a code-card requirement; non-code verifying needs none.
            'claimed>verifying': task.kind === 'code' ? 'mergeSha' : null,
            'coding>verifying': task.kind === 'code' ? 'mergeSha' : null,
            'claimed>awaiting_acceptance': 'evidence', 'verifying>awaiting_acceptance': 'evidence',
            'reviewing>awaiting_acceptance': evidence ? 'mergeSha' : 'evidence',
            'awaiting_acceptance>reopened': 'note', 'awaiting_acceptance>coding': 'note',
            'verifying>coding': 'note',
            'coding>reviewing': isCoder || actor === 'dot' ? 'prUrl' : 'note',
            'coding>awaiting_acceptance': task.kind !== 'code' && isReviewer && !owner && !maySupervise ? 'evidence' :
                task.kind === 'code' && !maySupervise && (isCoder || namedChecker(task, actor)) ? null : 'note',
        }[from + '>' + to] || (to === 'blocked' && from !== 'blocked' && !TERMINAL.includes(from) ? 'note' : null);
        const values = { note, evidence, prUrl, mergeSha };
        if (required && !values[required]) {
            fail('TASK_TRANSITION', transitionDetail(task, to, 'missing_fields', holder,
                { missingFields: [required], example: { to, [required]: '…' } }));
        }
        // 12/18 #182: the checker found the executor's evidence short while the non-code card was
        // still claimed and tried claimed→coding to send it back — 409 with no hint, so it handed the
        // card to the seat. There is nothing to move: the card is already with the executor.
        const checkerSendBack = task.kind !== 'code' && isReviewer && !owner && !maySupervise &&
            ['claimed', 'coding'].includes(from) && ['coding', 'claimed', 'reopened', 'open'].includes(to);
        const noPrSubmit = task.kind === 'code' && ['claimed', 'coding'].includes(from) && to === 'awaiting_acceptance' && !maySupervise;
        fail('TASK_TRANSITION', transitionDetail(task, to, 'transition_not_allowed', holder,
            // 12/29 #1348: allowedTransitions lists claimed, but an open card is taken with /claim — muse and seat tried three times.
            from === 'open' && ['claimed', 'coding'].includes(to) ? claimHint(task) :
            noPrSubmit && !hasPr(task) && !prUrl && !mergeSha && task.reviewer
                ? { whoCanTransition: [task.reviewer, holder || 'commander'], hint: '沒有 PR 的程式卡由驗的人 ' + task.reviewer + ' 轉等驗收，evidence 要寫核對結果和「未解釋 0」。有 PR 就照常轉審查中並帶 prUrl' } :
            noPrSubmit && namedChecker(task, actor)
                ? { hint: '這張卡有 PR：等合併後轉驗證中（帶 mergeSha），驗完再轉等驗收' } :
            from === 'claimed' && to === 'reviewing'
                ? { hint: 'claimed 轉審查中限 coder、接手者或值班席位現任並帶 prUrl；驗的人與非參與者不能代轉，請通知接手者掛 PR' }
                : from === 'blocked' && to === 'blocked'
                    ? { hint: '這張卡已經是卡住。只改在等誰：PATCH /tasks/' + task.id + ' 帶 { waitingOn: "mac"／"hank"／null, reason }；補說明用留言' }
                : batchResume(task, from, to)
                    ? { whoCanTransition: [holder || 'commander'], hint: '分批的卡由值班轉回寫程式中，note 寫「本批：這次要做的範圍」；請留言告訴值班' }
                : from === 'blocked' && to === 'verifying'
                    ? { hint: task.claimed_by || namesVerifier(task)
                        ? '卡住直接轉驗證中要帶 mergeSha，限值班席位現任、總指揮和 console；在等 Mac 的卡，接手、寫、驗的人也可以'
                        : '這張卡還沒有人接，不能直接轉驗證中：先指派接手的人或驗的人（需求第一行「驗：muse-M」），再帶 mergeSha 轉' }
                : from === 'blocked' && to === 'awaiting_acceptance'
                    ? { hint: task.claimed_by && worker && task.waiting_on === 'mac'   // 12/27 #1162: the checker could have done it
                        ? '卡住直接轉等驗收只限值班席位現任、總指揮和 console。這張在等 Mac：Mac 做完了，你可以自己先轉回 ' + task.blocked_from + '，再由驗的人轉等驗收，不用等值班'
                        : task.claimed_by
                        ? '卡住直接轉等驗收只限值班席位現任、總指揮和 console，並附 evidence 或 mergeSha；其他人留言附證據，請值班轉'
                        : '這張卡還沒有人接，不能直接等驗收：先回到待接，有人接手後再交件' }
                : checkerSendBack
                    ? { hint: '卡還在執行者手上，核對退回不用轉狀態：留言寫清楚缺什麼，執行者補完你再核對；核對通過就直接轉 awaiting_acceptance 並帶 evidence' }
                    : {}));
    }
    if (next.status !== 'blocked') {
        next.blocked_from = null;
        next.blocked_by = null;
        next.waiting_on = null;
    }
    if (next.status === 'awaiting_acceptance' && from !== 'awaiting_acceptance' &&
        !(from === 'blocked' && task.blocked_from === 'awaiting_acceptance')) {
        // Record this round's submitter identity (the assignee/coder the guard checks), apart from
        // claimed_by/coder themselves: a later reassign must not let the submitter accept their own card.
        // Restoring from blocked keeps the original submission; it is not a new round.
        // 看板卡 1539 (Mac 再核): clear the seat from claimed_by only when the card names
        // somebody else as executor (執行／指定) — then the seat was only dispatching, and
        // keeping it would block accepting the checker's submission. When the executor is
        // the seat themself, or nobody is named, claimed_by stays: the seat may have done
        // the work, so it still cannot accept its own card.
        const executor = designated(task);
        const seatOnlyDispatching = who => !!who && task.claimed_by === who && !!executor && executor !== who;
        if (submittedFor) {
            next.submitted_by = submittedFor;
            next.submitted_coder = coder;
            if (seatOnlyDispatching(actor)) next.claimed_by = null;
        } else if (['ops', 'verify'].includes(task.kind) && isReviewer && actor !== task.claimed_by) {
            next.submitted_by = actor;
            next.submitted_coder = coder;
            if (seatOnlyDispatching(holder)) next.claimed_by = null;
        } else {
            next.submitted_by = task.claimed_by;
            next.submitted_coder = coder;
        }
    } else if ((next.status === 'blocked' && from === 'awaiting_acceptance') ||
        (next.status === 'awaiting_acceptance' && from === 'blocked' && task.blocked_from === 'awaiting_acceptance')) {
        // Legacy card with no stored submitter (#92 Dot 第2次必修): pin claimed_by/coder while they
        // still name the submitter — entering blocked, and again on restore in case it was blocked
        // before submitted_* existed. Never overwrite an existing pin (a reassign while blocked
        // already pinned the original; claimed_by/coder by then name someone else).
        if (task.submitted_by == null) next.submitted_by = task.claimed_by;
        if (task.submitted_coder == null) next.submitted_coder = coder;
    } else if (from === 'awaiting_acceptance' && ['coding', 'claimed', 'verifying'].includes(next.status)) {
        next.submitted_by = null;
        next.submitted_coder = null;
    }
    return { next, message, messages: message ? [message, ...extraMessages] : extraMessages };
}

// 看板卡 1387: one probe, shared by the card read and the 409 reply. A target is listed in
// allowedTransitions only when decideTransition itself accepts a bare { to } from this actor;
// targets that pass once fields are added go to conditionalTransitions with what is missing.
function transitionOptions(task, actor, holder = null) {
    const allowed = [], conditional = [], who = new Set();
    for (const to of [...STATUSES, 'reopened']) {
        if (to === task.status) continue;
        try {
            decideTransition(task, actor, { to, note: null, evidence: null, prUrl: null, mergeSha: null }, holder);
            allowed.push(to);
        } catch (error) {
            const detail = error.detail || {};
            for (const name of [].concat(detail.whoCanTransition || [])) if (name) who.add(name);
            if (detail.reason === 'missing_fields' && Array.isArray(detail.missingFields) && detail.missingFields.length) {
                conditional.push({ to, missingFields: detail.missingFields,
                    example: to === 'blocked' ? blockedInfo.EXAMPLE
                        : { to, ...Object.fromEntries(detail.missingFields.map(f => [f, f === 'mergeSha' ? '<合併後的 commit SHA>' : '…'])) } });
            }
        }
    }
    return { allowedTransitions: allowed, conditionalTransitions: conditional,
        ...(who.size ? { whoCanTransition: [...who] } : {}) };
}
function plainTransitionHint(task, actor, detail, options) {
    const can = options.allowedTransitions.length ? options.allowedTransitions.join('、') : '（沒有可以直接轉的）';
    const cond = options.conditionalTransitions.map(c => `${c.to}（還缺 ${c.missingFields.join('、')}）`).join('、');
    const missing = detail.missingFields && detail.missingFields.length ? `這次還缺：${detail.missingFields.join('、')}。` : '';
    const who = detail.whoCanTransition || options.whoCanTransition;
    const whoText = who ? `該誰轉：${[].concat(who).join('、')}。` : '該誰轉：這次回覆沒指定，請看 waitingFor。';
    const target = options.conditionalTransitions.find(c => c.to === detail.targetStatus);
    const cmd = target ? `可照抄：POST /tasks/${task.id}/transition ${JSON.stringify(target.example)}`
        : options.allowedTransitions.includes(detail.targetStatus) ? `可照抄：POST /tasks/${task.id}/transition ${JSON.stringify({ to: detail.targetStatus })}` : '';
    return `現在是 ${task.status}；你（${actor}）能直接轉到：${can}。` +
        (cond ? `補齊欄位能轉到：${cond}。` : '') + missing + whoText + cmd;
}

function isoMs(date) { return date == null ? null : new Date(date).getTime(); }
function waitingFor(task, holder = null) {
    task = withNamedRoles(task);
    if (TERMINAL.includes(task.status)) return null;
    const museCoder = task.coder && task.coder !== 'dot' ? task.coder : null;
    if (task.status === 'open') return museCoder || (task.kind !== 'code' && namedExecutor(task.requirements)) || 'muse';
    if (task.status === 'awaiting_acceptance') return holder || 'commander';
    if (task.status === 'coding') return task.coder;
    // 12/17: reviewing = PR sent, waiting for the merge (the seat); verifying = the verifier's E2E after the merge.
    if (task.status === 'reviewing') return holder || 'commander';
    if (task.status === 'verifying') return task.reviewer && task.reviewer !== museCoder ? task.reviewer : museCoder || task.claimed_by;
    if (task.status === 'claimed') return museCoder || task.claimed_by;
    if (task.status === 'blocked') return task.waiting_on || task.blocked_by;
    return task.claimed_by;
}
function present(task, now, holder = null, actor = null, blockedSets = null) {
    const lastEventAt = isoMs(task.last_event_at ?? task.updated_at);
    return {
        id: Number(task.id), title: task.title, requirements: task.requirements, acceptance: task.acceptance,
        kind: task.kind, repo: task.repo, status: task.status, priority: task.priority, claimedBy: task.claimed_by, coder: task.coder, reviewer: task.reviewer ?? null,
        // #135: prUrls stays the plain ordered list (old links kept for traceability);
        // the last entry is the current PR, also surfaced as currentPrUrl for patrols.
        prUrls: task.pr_urls, currentPrUrl: Array.isArray(task.pr_urls) && task.pr_urls.length
            ? task.pr_urls[task.pr_urls.length - 1] : null,
        mergeSha: task.merge_sha, evidence: task.evidence,
        createdBy: task.created_by, createdAt: isoMs(task.created_at), updatedAt: isoMs(task.updated_at),
        lastEventAt, stale: !TERMINAL.includes(task.status) && lastEventAt !== null && now - lastEventAt > STALE_MS,
        waitingFor: waitingFor(task, holder),
        waitingLabel: task.status === 'awaiting_acceptance' ? (holder ? '總指揮 Muse ' + holder.replace('muse-', '') + ' 號' : '總指揮')
            : (task.status === 'blocked' && WAITING_ON[task.waiting_on]) || null,
        waitingOn: task.status === 'blocked' ? task.waiting_on ?? null : null,
        blockedFrom: task.blocked_from, blockedBy: task.blocked_by,
        submittedBy: task.submitted_by ?? null, submittedCoder: task.submitted_coder ?? null,
        routine: task.routine === true,
        blockedReason: task.blocked_reason ?? null,
        // 看板卡 1570: 排好時間在等／真的卡住，判定在 aihankapps-hub-blocked.js，畫面只用這組欄位。
        ...(() => { const found = blockedInfo.classify({ status: task.status, routine: task.routine === true,
            blockedReason: task.blocked_reason, waitingOn: task.waiting_on }, now,
            blockedSets && blockedSets.done, blockedSets && blockedSets.known);
            return found ? { blockedKind: found.kind, blockedWho: found.who, blockedWhoName: found.whoName,
                blockedWhat: found.what, blockedRecheckAt: found.recheckAt, blockedWaitingCardId: found.waitingCardId }
                : { blockedKind: null, blockedWho: null, blockedWhoName: null, blockedWhat: null,
                    blockedRecheckAt: null, blockedWaitingCardId: null }; })(),
        fromHank: flow.isHankCard(task),
        ...(actor ? transitionOptions(task, actor, holder) : {}),
    };
}
function presentEvent(row) {
    return { id: Number(row.id), taskId: Number(row.task_id), actor: row.actor, fromStatus: row.from_status,
        toStatus: row.to_status, note: row.note, at: isoMs(row.at) };
}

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
        // Serialize the lazy schema migration across processes. Trigger replacement is atomic.
        const promise = transaction(pool, async client => {
            await client.query('SELECT pg_advisory_xact_lock(29424729)');
            for (const sql of SCHEMA) await client.query(sql);
        }).catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}

function constraintError(error) {
    if (error.code === '23505') {
        if (error.constraint === MUSE_MAIN_INDEX || error.constraint === MUSE_INDEX) {
            fail('TASK_LIMIT', { reason: 'slot_occupied', hint: '名額已被另一張進行中卡佔用，重讀看板確認佔名額卡號' });
        }
        if (error.constraint === CODER_INDEX || error.constraint === DOT_CODER_INDEX) {
            fail('CODER_BUSY', { reason: 'coder_busy', hint: '該 coder 已有一張 coding 卡，重讀看板確認卡號' });
        }
    }
    throw error;
}

async function record(client, taskId, actor, from, to, note) {
    const result = await client.query(`INSERT INTO ${EVENT_TABLE} (task_id, actor, from_status, to_status, note, at)
        VALUES ($1, $2, $3, $4, $5, clock_timestamp()) RETURNING at`, [taskId, actor, from, to, note]);
    return result.rows[0].at;
}

// 12/19 21:3x (commander escalate 1761): #333-#336 and #337-#340 were the same card created 3-4 times
// 2-3 seconds apart (identical title and requirements) - the client retried a create the server had
// already done. Creating is now idempotent: the same creator, title and requirements while that card
// is still open and under 10 minutes old returns the existing card (duplicate: true) instead of a new one.
// 12/29 escalate-6762: a code card with no repository and no PR in sight is usually Mac or operations work, and then waits for a
// PR that never comes. Only a hint: some PRs are opened later. General reminders (「公開 repo 不放金鑰」) name no repository.
const NAMES_CODE = /github\.com\/|(?:repo|儲存庫|程式庫)\s*(?:[:：=]|是|為)\s*[A-Za-z0-9]|HankHuang0516\/|[A-Za-z][A-Za-z0-9_.-]*#\d+|\bPR\s*#?\d+/i;
const kindHint = card => (card.kind !== 'code' || card.repo || NAMES_CODE.test(`${card.requirements || ''}\n${card.acceptance || ''}`) ? null
    : '這張開成程式卡（code），但沒有寫 repo，也沒有 PR。如果是 Mac 直接改、查核或營運的工作，建議取消這張、改開 ops 或 other（第一行寫「執行：muse-N｜核對：muse-M」）。之後會開 PR 就不用改。不改也做得完：由驗的人寫「未解釋 0」轉等驗收。');
const DUPLICATE_WINDOW = '10 minutes';
async function create(pool, actor, body, now, holder = null, desk = null) {
    const input = newTask(actor, body, holder, desk);
    if (input.routine && deputy.isDeputy(desk, actor)) fail('TASK_FORBIDDEN', { reason: 'routine_is_seat_only', field: 'routine', hint: '副指揮開卡不能標成例行，拿掉 routine；要標請在卡上留言請總指揮標' });   // the same people who may mark it later
    const reason = safeText(body.reason, { field: 'reason', max: 1024 });
    if (deputy.isDeputy(desk, actor) && !reason) deputy.stop('DESK_REASON', { reason: 'reason_required', field: 'reason', hint: '副指揮開卡要帶一句理由（reason）：為什麼要開這張。' });
    await prepare(pool);
    return transaction(pool, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['aihankapps-hub-task-create:' + actor]);
        const same = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE created_by = $1 AND title = $2
            AND requirements IS NOT DISTINCT FROM $3 AND status NOT IN (${sqlList(TERMINAL)})
            AND created_at > clock_timestamp() - interval '${DUPLICATE_WINDOW}' ORDER BY id DESC LIMIT 1`,
        [actor, input.title, input.requirements])).rows[0];
        if (same) return { ...present(same, now(), holder), duplicate: true };
        keepDeputyFree(desk, actor, input, designated(input), input.assignAnyway);
        const assigned = await checkAssignee(client, input, designated(input), { actor, holder, now, anyway: input.assignAnyway });
        const task = (await client.query(`INSERT INTO ${TASK_TABLE} (title, requirements, acceptance, kind, repo, status, created_by, priority, coder, reviewer, routine)
            VALUES ($1, $2, $3, $4, $5, 'open', $6, $7, $8, $9, $10) RETURNING *`,
        [input.title, input.requirements, input.acceptance, input.kind, input.repo, actor, input.priority,
            input.coder, input.reviewer, input.routine])).rows[0];
        task.last_event_at = await record(client, task.id, actor, null, 'open', [reason, assigned?.note].filter(Boolean).join('\n') || null);
        await deputy.created(client, desk, actor, Number(task.id), reason);
        return withNotice(present(task, now(), holder), assigned);
    });
}

// 12/25 急件 5077：開卡、改派時指定的人分頁凍住或用量用完，要等下一輪巡檢才發現，卡白等一段。只有工作總站看得到分頁和用量，
//   所以由它每輪把「現在不能接的人」整份送上來（POST /tasks/availability），開卡、改派、改卡面換人時當場查：
//   30 分鐘內的回報 → 擋下並附可以接的人；更舊（總站停了）→ 只提醒，不擋。一定要那個人做就帶 assignAnyway 寫原因。
//   網站管理者（Hank 本人）指定的一律照做，只提醒。核對的人不能接自己要核對的卡（claim 本來就會回 403），寫原因也一樣擋。
const AVAILABILITY_FRESH_MS = 30 * 60 * 1000;
const UNAVAILABLE = { frozen: 'assignee_frozen', quota: 'assignee_out_of_quota' };
async function readAvailability(client, now) {
    const row = (await client.query(`SELECT unavailable, reported_at FROM ${AVAILABILITY_TABLE} WHERE id = 1`)).rows[0];
    const reportedAt = row ? isoMs(row.reported_at) : null;
    return { reportedAt, fresh: reportedAt !== null && now() - reportedAt <= AVAILABILITY_FRESH_MS, unavailable: row ? row.unavailable : [] };
}
async function reportAvailability(pool, actor, body, now) {
    if (!['console', 'commander', 'admin'].includes(actor)) fail('TASK_FORBIDDEN');
    shape(body, ['unavailable']);
    const example = { unavailable: [{ who: 'muse-26', reason: 'frozen', why: '分頁凍住' }] };
    if (!Array.isArray(body.unavailable) || body.unavailable.length > mailbox.MUSE_IDS.length) fail('TASK_SHAPE', { reason: 'wrong_type', field: 'unavailable', example });
    const seen = new Set();
    const unavailable = body.unavailable.map(entry => {
        shape(entry, ['who', 'reason', 'why']);
        if (!isMuse(entry.who) || seen.has(entry.who) || !Object.hasOwn(UNAVAILABLE, String(entry.reason))) fail('TASK_SHAPE', { reason: 'unavailable_entry', example });
        seen.add(entry.who);
        return { who: entry.who, reason: entry.reason, why: safeText(entry.why, { required: true, field: 'why', max: 400 }) };
    });
    await prepare(pool);
    await pool.query(`INSERT INTO ${AVAILABILITY_TABLE} (id, unavailable, reported_by, reported_at) VALUES (1, $1::jsonb, $2, $3)
        ON CONFLICT (id) DO UPDATE SET unavailable = EXCLUDED.unavailable, reported_by = EXCLUDED.reported_by, reported_at = EXCLUDED.reported_at`,
    [JSON.stringify(unavailable), actor, new Date(now())]);
    return { reportedAt: now(), unavailable };
}
// ---- refusals (2026-12-31 急件 8642) ---------------------------------------------------------------------------------
// The console counted "refused with 409" from sentences on cards, so a card quoting another service's 409 was counted as
// a refused status change. The board now records what it refused itself; the console reads it here.
const REFUSAL_KEEP_DAYS = 7, REFUSAL_MAX = 200;
const REFUSAL_WORD = /^[a-z][a-z0-9_-]{0,59}$/i;
const refusalWord = value => (typeof value === 'string' && REFUSAL_WORD.test(value) ? value : null);
async function recordRefusal(pool, { actor, id, action, error, to }, now) {
    const detail = error.detail || {}, at = new Date(now());
    await pool.query(`INSERT INTO ${REFUSAL_TABLE} (actor, task_id, action, code, reason, from_status, to_status, at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [actor, id, action, error.code, refusalWord(detail.reason),
        STATUSES.includes(detail.currentStatus) ? detail.currentStatus : null, STATUSES.includes(to) ? to : null, at]);
    await pool.query(`DELETE FROM ${REFUSAL_TABLE} WHERE at < $1`, [new Date(at.getTime() - REFUSAL_KEEP_DAYS * 86400000)]);
}
async function readRefusals(pool, actor, query, holder, now) {
    if (!['console', 'commander', 'admin'].includes(actor) && actor !== holder) fail('TASK_FORBIDDEN');
    const hours = query.hours === undefined ? 24 : Number(query.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > REFUSAL_KEEP_DAYS * 24) fail('TASK_SHAPE', { reason: 'wrong_type', field: 'hours', hint: '1～' + REFUSAL_KEEP_DAYS * 24 + ' 的整數' });
    await prepare(pool);
    const { rows } = await pool.query(`SELECT id, actor, task_id, action, code, reason, from_status, to_status, at FROM ${REFUSAL_TABLE}
        WHERE at >= $1 ORDER BY id DESC LIMIT ${REFUSAL_MAX}`, [new Date(now() - hours * 3600000)]);
    return { hours, refusals: rows.map(row => ({ id: Number(row.id), actor: row.actor, taskId: row.task_id === null ? null : Number(row.task_id),
        action: row.action, code: row.code, reason: row.reason, from: row.from_status, to: row.to_status, at: new Date(row.at).getTime() })) };
}
async function checkAssignee(client, card, who, { actor, holder = null, now, anyway = null, skip = [] }) {
    if (!isMuse(who) || isCarrier(card)) return null;
    card = withNamedRoles(card);   // the reviewer may only be named in the text so far
    if (card.reviewer === who) {
        fail('TASK_SHAPE', { reason: 'assignee_is_reviewer', who,
            hint: who + ' 是這張的核對人，不能接自己要核對的卡（claim 會被擋）。換一個人做，或先換核對人' });
    }
    const state = await readAvailability(client, now);
    const hit = state.unavailable.find(entry => entry.who === who);
    if (!hit) return null;
    const ago = Math.max(0, Math.round((now() - state.reportedAt) / 60000));
    const status = who + ' 現在可能接不了：' + hit.why + '（工作總站 ' + ago + ' 分鐘前回報）';
    if (state.fresh && !anyway && actor !== 'admin') {
        const alternatives = alternativesOf(await slotBoard(client, card.kind, holder, now), [who, holder, card.reviewer, ...skip]);
        fail('TASK_ASSIGNEE', { reason: UNAVAILABLE[hit.reason], who, why: hit.why, reportedAt: state.reportedAt, alternatives,
            hint: status + '，沒有寫入。改指定 alternatives 裡的人；一定要 ' + who + ' 做，就加 assignAnyway 寫原因再送一次' });
    }
    return { notice: status + (state.fresh ? '' : '，回報已經過期，先不擋'),
        note: '照樣指定 ' + who + (anyway ? '，原因：' + anyway : actor === 'admin' ? '（管理者指定）' : '（回報過期，先不擋）') + '｜' + status };
}
// 12/29 #1343: written by one deputy and checked by the other, so neither could accept it. While 副指揮試行 is on, a card
// keeps at least one deputy off it. `before`: who was on it already; an unchanged card is never refused.
function keepDeputyFree(desk, actor, card, who, anyway, before = null) {
    if (!desk || !desk.deputies.length || anyway || ['commander', 'console', 'admin'].includes(actor)) return;
    const taken = (roles, owner) => { const on = withNamedRoles(roles); return desk.deputies.every(muse => [owner, on.claimed_by, on.coder, on.reviewer].includes(muse)); };
    if (!taken(card, who) || (before && taken(before, before.claimed_by || designated(before)))) return;
    fail('TASK_ASSIGNEE', { reason: 'no_deputy_left', who: desk.deputies,
        hint: desk.deputies.join('、') + ' 是副指揮，不能都排在同一張卡上，不然沒有副指揮能驗收。寫的人或驗的人換一位；一定要這樣排，就加 assignAnyway 寫原因再送一次' });
}
const withNotice = (task, assigned) => (assigned ? { ...task, assignNotice: assigned.notice } : task);

// One card in hand per lane (code, ops/other, verify); the seat holder is exempt from the verify cap.
// In hand = claimed by this Muse, or coding with this Muse as the coder (a card Dot is coding waits on Dot).
// Being reviewer never counts, and neither does a routine (例行) card. The advisory lock serializes
// one Muse's claims so the count cannot race.
async function assertSlot(client, actor, kind, holder, excludeId = null, skip = [], now = Date.now) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['aihankapps-hub-task-slot:' + actor]);
    if (kind === 'verify' && actor === holder) return;
    const rows = (await client.query(`SELECT id, title, kind, status FROM ${TASK_TABLE}
        WHERE status IN (${sqlList(HANDS_ON)}) AND ($2::bigint IS NULL OR id <> $2)
            AND ((status = 'claimed' AND claimed_by = $1) OR (status = 'coding' AND COALESCE(coder, claimed_by) = $1))
            AND NOT COALESCE(routine, false)`,
    [actor, excludeId])).rows;
    const occupying = rows.filter(row => laneOf(row.kind) === laneOf(kind));
    if (occupying.length) {
        const board = await slotBoard(client, kind, holder, now);
        fail('TASK_LIMIT', { reason: 'slot_occupied', actor, kind,
            occupyingTasks: occupying.map(row => ({ id: Number(row.id), title: row.title, status: row.status })),
            alternatives: alternativesOf(board, [actor, holder, ...skip]),
            hint: actor + ' 這條線（' + board.lane + '）的名額被 #' + occupying.map(row => Number(row.id)).join('、#') +
                ' 佔著。改派給 alternatives 裡的人（這條線現在沒有進行中的卡、最近 24 小時有動靜；週額度另外看），' +
                'PATCH 回 200 之後才送訊息叫它開工。改派前可先查 GET /tasks/slots?kind=' + kind + '&who=muse-N' });
    }
}

// 12/21 急件 3436（值班 #3435）：TASK_LIMIT 6 小時 2 次（#702、#721）——值班改派時 PATCH 才回 409，
// 有一次訊息已經先送給新的人（#683 muse.send #3153 作廢）。手冊寫了「改派前查名額」照樣再犯：要查得先讀整個看板自己算。
// → 中樞直接算：每個 Muse 這條線有沒有正在動手的卡（claimed，或 coding 而 coder 是自己）、手上共幾張、最近 24 小時有沒有動靜；
//   GET /tasks/slots 改派前先查，409 TASK_LIMIT 也直接附替代人選（這條線有空、手上卡最少、最近有動靜的排前面）。
async function slotBoard(client, kind, holder = null, now = Date.now) {
    const state = await readAvailability(client, now);
    const down = new Map(state.fresh ? state.unavailable.map(entry => [entry.who, { reason: entry.reason, why: entry.why }]) : []);
    const lane = laneOf(kind);
    const hands = (await client.query(`SELECT id, title, kind, status, claimed_by, coder FROM ${TASK_TABLE}
        WHERE status IN (${sqlList(HANDS_ON)}) AND NOT COALESCE(routine, false)`)).rows;
    const recent = (await client.query(`SELECT actor, MAX(at) AS last_at FROM ${EVENT_TABLE}
        WHERE at > clock_timestamp() - interval '24 hours' GROUP BY actor`)).rows;
    const lastAt = new Map(recent.filter(row => isMuse(row.actor)).map(row => [row.actor, new Date(row.last_at).toISOString()]));
    const inHand = who => hands.filter(row => (row.status === 'claimed' && row.claimed_by === who) ||
        (row.status === 'coding' && (row.coder || row.claimed_by) === who));
    const muses = mailbox.MUSE_IDS.map(who => {
        const all = inHand(who);
        const occupying = all.filter(row => laneOf(row.kind) === lane);
        return { who, free: !occupying.length || (lane === 'verify' && who === holder), inHand: all.length,
            occupying: occupying.map(row => ({ id: Number(row.id), title: row.title, status: row.status })),
            lastActiveAt: lastAt.get(who) || null, unavailable: down.get(who) || null };
    });
    return { lane, muses };
}
function alternativesOf(board, exclude = []) {
    return board.muses.filter(m => m.free && !m.unavailable && m.lastActiveAt && !exclude.includes(m.who))
        .sort((a, b) => a.inHand - b.inHand || Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt))
        .slice(0, 6).map(m => ({ who: m.who, inHand: m.inHand, lastActiveAt: m.lastActiveAt }));
}
async function slots(pool, query, holder = null, now = Date.now) {
    const kind = query && query.kind;
    const who = query && query.who;
    if (!KINDS.includes(kind) || (who !== undefined && !isMuse(who))) {
        fail('TASK_SHAPE', { reason: 'slots_query', allowedFields: ['kind', 'who'], example: { kind: 'code', who: 'muse-12' } });
    }
    await prepare(pool);
    const board = await slotBoard(pool, kind, holder, now);
    const mine = who ? board.muses.find(m => m.who === who) : null;
    return { lane: board.lane, ...(mine ? { who: mine } : {}),
        alternatives: alternativesOf(board, [who, holder].filter(Boolean)),
        muses: board.muses.filter(m => m.lastActiveAt || m.inHand || m.unavailable) };
}

async function claim(pool, id, actor, now, holder = null) {
    if (!isMuse(actor)) fail('TASK_FORBIDDEN');
    await prepare(pool);
    return transaction(pool, async client => {
        const open = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!open) fail('TASK_NOT_FOUND');
        if (open.status !== 'open') {
            fail('TASK_TAKEN', transitionDetail(open, 'claimed', 'already_claimed', holder,
                { claimedBy: open.claimed_by }));
        }
        if (open.reviewer && open.reviewer === actor) {
            // #141: the checker may not claim (and then self-verify) their own card.
            fail('TASK_FORBIDDEN', transitionDetail(open, 'claimed', 'reviewer_cannot_claim', holder,
                { whoCanTransition: 'muse（驗的人 ' + open.reviewer + ' 除外）' }));
        }
        if (open.coder && open.coder !== 'dot' && open.coder !== actor) {
            fail('TASK_FORBIDDEN', transitionDetail(open, 'claimed', 'designated_coder_only', holder,
                { whoCanTransition: open.coder }));
        }
        // A routine card never occupies a slot, so claiming one needs no free slot either.
        if (!open.routine) await assertSlot(client, actor, open.kind, holder, null, [], now);
        // The conditional UPDATE is the claim. PostgreSQL rechecks the predicate after acquiring the row lock.
        const task = (await client.query(`UPDATE ${TASK_TABLE} SET status = 'claimed', claimed_by = $2, updated_at = clock_timestamp()
            WHERE id = $1 AND status = 'open' RETURNING *`, [id, actor])).rows[0];
        if (!task) fail('TASK_TAKEN', { currentStatus: open.status, targetStatus: 'claimed', reason: 'already_claimed' });
        task.last_event_at = await record(client, task.id, actor, 'open', 'claimed', null);
        return present(task, now(), holder);
    }).catch(constraintError);
}

// 12/20 卡點 #216：需求寫了要截圖，卡上卻 0 個附件就交件。值班判讀後才退回 verifying 補附件，
// 這張卡多停了 1.5 小時。12/19 有 10 張以上同樣情形（#216、#269、#282、#285、#286、#287、#300、#308…），
// 每次多停 0.5～1.5 小時。→ 交件（轉 awaiting_acceptance）時就擋下：需求或驗收寫到截圖、卡上 0 個附件、
// evidence 也沒附件連結，回 409 並說明怎麼上傳。截圖附在別張卡上，就在 evidence 貼附件連結；
// 確定不用截圖，就在 evidence 寫「免截圖：理由」。
const SHOT_WANTED = /截圖|screenshot/i;
const SHOT_WAIVED = /(?:免|不用|不需要?|無需)截圖/;
const SHOT_LINKED = /\/attachments\/\d+|附件\s*#?\s*\d{2,}/;
async function screenshotsMissing(client, task, evidenceText) {
    const asked = `${task.requirements || ''}\n${task.acceptance || ''}`;
    if (!SHOT_WANTED.test(asked) || SHOT_WAIVED.test(asked)) return false;
    const evidence = String(evidenceText || '');
    if (SHOT_LINKED.test(evidence) || SHOT_WAIVED.test(evidence)) return false;
    const usage = (await client.query(`SELECT COUNT(*)::int AS n FROM ${ATTACHMENT_TABLE} WHERE task_id = $1`, [task.id])).rows[0];
    return !(Number(usage && usage.n) > 0);
}
async function requireScreenshots(client, task, next, holder) {
    if (!await screenshotsMissing(client, task, next.evidence)) return;
    fail('TASK_TRANSITION', transitionDetail(task, 'awaiting_acceptance', 'screenshots_not_attached', holder, {
        missingFields: ['attachments'],
        hint: `需求寫到截圖，卡上附件 0 張：先 POST /api/aihankapps/hub/tasks/${task.id}/attachments 上傳截圖（PNG／JPEG／WebP，單檔 2 MB 內），再帶 evidence 交件；截圖附在別張卡就在 evidence 貼附件連結；確定不用截圖在 evidence 寫「免截圖：理由」`,
    }));
}

// A PR the writer (or the console) only wrote in a note is still this card's PR: attach it and follow the PR rules.
const PR_IN_NOTE = 'github[.]com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[0-9]+';
async function requireNoPrInNotes(client, task, holder) {
    const found = (await client.query(`SELECT substring(note from $3::text) AS pr FROM ${EVENT_TABLE}
        WHERE task_id = $1 AND actor = ANY($2) AND note ~ $3::text ORDER BY id DESC LIMIT 1`,
    [task.id, [task.claimed_by, task.coder || 'dot', 'console'].filter(Boolean), PR_IN_NOTE])).rows[0];
    if (!found) return;
    fail('TASK_TRANSITION', transitionDetail(task, 'awaiting_acceptance', 'pr_not_attached', holder,
        { pr: 'https://' + found.pr, hint: '寫的人在留言貼過 PR，這張要照有 PR 的規則：先請寫的人轉審查中並帶 prUrl，合併後再驗' }));
}

// #1338: a card the station opened for a failed daily check closes only with its three lines (aihankapps-hub-regression.js).
async function requireRegressionLines(client, task, note, holder) {
    const written = (await client.query(`SELECT note FROM ${EVENT_TABLE} WHERE task_id = $1 AND note ~ $2::text ORDER BY id`,
        [task.id, regression.NOTE_FILTER])).rows.map(row => row.note);
    const missing = regression.missingLines([...written, task.evidence, note]);
    if (missing.length) fail('TASK_TRANSITION', transitionDetail(task, 'accepted', 'regression_lines_missing', holder,
        { missingFields: missing, hint: regression.hint(missing) }));
}

// 副指揮試行 (aihankapps-hub-deputy.js): which supervising step this transition is, or null when it is somebody's own work on
// the card (or the trial is off). A deputy supervises finished cards only: accept, or send back.
// 社群副指揮: the same two things, on 社群 cards only; on any other card they are an ordinary Muse.
const RETURN_TO = ['reopened', 'coding', 'claimed', 'verifying'];
function deskAction(desk, actor, task, to) {
    const role = deputy.roleOf(desk, actor), finished = task.status === 'awaiting_acceptance';
    const action = finished && to === 'accepted' ? 'accept' : finished && RETURN_TO.includes(to) ? 'return' : to === 'cancelled' ? 'cancel' : 'move';
    if (!role || (['deputy', 'community'].includes(role) && !['accept', 'return'].includes(action))) return null;
    if (role === 'community' && (actor !== desk.community || !isSocial(task))) return null;
    const own = [task.claimed_by, task.coder, withNamedRoles(task).reviewer].includes(actor);
    return own && (action === 'move' || to === 'verifying') ? null : action;
}
const DEPUTY_HINT = '副指揮可以驗收、退回、改派、開卡和傳話；取消、解除卡住、代轉狀態、合併請留言給總指揮。';
async function transition(pool, id, actor, body, now, sendMessage = mailbox.sendMessage, holder = null, desk = null, outside = null) {
    const input = transitionInput(body), meta = deputy.metaOf(body);
    if (actor === 'duet-ro') fail('TASK_TRANSITION');
    await prepare(pool);
    if (sendMessage === mailbox.sendMessage) await mailbox.prepare(pool);
    let before = null;
    const moved = await transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        if (input.submittedFor) {
            // 看板卡 1539: on-behalf submission needs the checker's own check on the card first,
            // and (Mac 再核) it is the checker's LATEST 未解釋 count that counts — an earlier
            // 0 followed by a 1 must not pass. Naming someone with no check record is refused.
            const latest = (await client.query(`SELECT note FROM ${EVENT_TABLE} WHERE task_id = $1 AND actor = $2 AND note ~ $3 ORDER BY id DESC LIMIT 1`,
                [task.id, input.submittedFor, '未解釋\\s*(數|項)?\\s*([:：=]|為|是)?\\s*[0-9]+'])).rows[0];
            const counts = latest ? [...String(latest.note || '').matchAll(/未解釋\s*(?:數|項)?\s*(?:[:：=]|為|是)?\s*(\d+)/g)] : [];
            const lastCount = counts.length ? Number(counts[counts.length - 1][1]) : null;
            if (lastCount !== 0) fail('TASK_TRANSITION', transitionDetail(task, input.to, 'submitted_for_no_check_record', holder,
                { whoCanTransition: [task.reviewer].filter(Boolean),
                  hint: '代交要替核對通過的人交：' + input.submittedFor + (lastCount === null
                      ? ' 還沒有在卡上貼「未解釋 0」'
                      : ' 最後一次貼的是「未解釋 ' + lastCount + '」') + '，請先請他核到未解釋 0，或由他自己轉等驗收' }));
        }
        const action = deskAction(desk, actor, task, input.to), asDeputy = !!action && (deputy.isDeputy(desk, actor) || deputy.isCommunity(desk, actor));
        if (asDeputy) await deputy.assertOutsider(client, desk, actor, withNamedRoles(task));
        const step = action ? await deputy.begin(client, desk, actor, { taskId: Number(task.id), action, reason: input.note, reasonField: 'note', ...meta }) : null;
        let decided;
        try { decided = decideTransition(task, actor, input, holder, asDeputy); }
        catch (error) {
            if (error.detail && error.detail.currentStatus) {
                const options = transitionOptions(task, actor, holder);
                error.detail = { ...error.detail, ...options,
                    ...(error.detail.whoCanTransition ? { whoCanTransition: error.detail.whoCanTransition } : {}),
                    hint: plainTransitionHint(task, actor, error.detail, options) + (error.detail.hint ? ' ' + error.detail.hint : '') };
            }
            if (deputy.isDeputy(desk, actor) && error.detail && error.detail.reason === 'transition_not_allowed') error.detail = { ...error.detail, hint: (error.detail.hint ? error.detail.hint + ' ' : '') + DEPUTY_HINT };
            if (input.to === 'accepted' && error.detail && error.detail.whoCanAccept === '要 Mac' && desk) {
                const own = [task.claimed_by, task.coder, task.reviewer, task.submitted_by, task.submitted_coder];
                const deputies = (desk.deputies || []).filter(who => !own.includes(who));
                if (deputies.length) error.detail = { ...error.detail, whoCanAccept: deputies,
                    hint: '自己做、自己核對或自己交的卡不能自己結。現在誰可以結：' + deputies.join('、') };
            }
            throw error;
        }
        const { next, messages, unchanged } = decided;
        if (unchanged) return present(task, now(), holder);
        const checks = action === 'accept' ? await deputy.acceptChecks(client, task, { note: input.note, outside,
            screenshotsMissing: await screenshotsMissing(client, task, String(task.evidence || '') + '\n' + (input.note || '')) }) : null;
        if (checks) deputy.requireChecks(step, checks);
        const restored = task.status === 'blocked' && task.blocked_from === 'awaiting_acceptance';
        if (next.status === 'awaiting_acceptance' && task.status !== 'awaiting_acceptance' && !restored) {
            await requireScreenshots(client, task, next, holder);
            if (next.checkedWithoutPr) await requireNoPrInNotes(client, task, holder);
        }
        if (next.status === 'accepted' && regression.isRegression(task)) await requireRegressionLines(client, task, input.note, holder);
        // Returned work (reopen, fix, unblock) is always accepted, even if the Muse has taken new work since:
        // refusing it would strand the card. Only claiming new work checks the slot.
        const updated = (await client.query(`UPDATE ${TASK_TABLE} SET status = $2, coder = $3, pr_urls = $4,
            merge_sha = $5, evidence = $6, blocked_from = $7, blocked_by = $8, reviewer = $9,
            submitted_by = $10, submitted_coder = $11, waiting_on = $12, claimed_by = $13, updated_at = clock_timestamp()
            WHERE id = $1 RETURNING *`, [id, next.status, next.coder, next.pr_urls, next.merge_sha, next.evidence,
            next.blocked_from, next.blocked_by, next.reviewer ?? null,
            next.submitted_by ?? null, next.submitted_coder ?? null, next.waiting_on ?? null, next.claimed_by ?? null])).rows[0];
        updated.last_event_at = await record(client, id, actor, task.status, next.status, input.note);
        if (updated.status === 'blocked') updated.blocked_reason = input.note;
        // 副指揮試行: a finished card goes to one deputy first, who then gets the holder's 「請驗收」 instead.
        const offered = updated.status === 'awaiting_acceptance' && task.status !== 'awaiting_acceptance' ? await deputy.offer(client, desk, withNamedRoles(updated)) : null;
        const forDeputy = m => (offered && m.to === holder && m.body.includes('請驗收')
            ? { ...m, to: offered.to, body: m.body + '。這張配給你，保留 5 分鐘：先 POST /desk/next 接下來，再看卡和證據' } : m);
        for (const message of messages.map(forDeputy)) {
            const { fromId, to, type, body: mailBody } = message;
            try {
                // A single transaction commits both the state/event and its mailbox receipt. Mail only references
                // the task; requirements and evidence stay in the board and aren't sent through a digest.
                await sendMessage(client, fromId, { to, type, re: 'task:' + id, body: mailBody },
                    { now, alreadyPrepared: true });
            } catch (error) {
                if (error.code === 'MAILBOX_RATE_LIMIT') fail('TASK_MAILBOX_BUSY');
                throw error;
            }
        }
        await deputy.finish(client, desk, step, { done: TERMINAL.includes(next.status), detail: checks });
        before = task;
        return { ...present(updated, now(), holder), ...(offered ? { handling: { by: offered.to, until: offered.until, offered: true } } : {}) };
    }).catch(constraintError);
    // After the commit: a reminder is only words in the answer, it cannot undo or delay the move.
    const reminders = before && await flow.remind(pool, before, actor, { from: before.status, to: input.to, note: input.note, waitingOn: input.waitingOn });
    return reminders ? { ...moved, reminders } : moved;
}

// #135/#143: a replacement or second PR opened after the card left coding could not be
// attached (re-sending the reviewing transition 409s; #140's second PR arrived while
// verifying), so patrols had to recognise cards by PR title. This attaches a prUrl without
// touching status, waitingFor, coder/reviewer, mergeSha or slots: only the coder, the seat
// holder, commander or admin, only while reviewing/verifying/awaiting_acceptance, only a
// well-formed GitHub PR URL whose repo matches the card's repo (a card without a repo
// accepts any repo — there is nothing to match against, and the event log still records
// who attached what). Links are de-duplicated; the newly attached one moves last
// (= current, see present().currentPrUrl), re-sending the current one is idempotent.
// This grants no transition or PATCH rights.
async function addPrUrl(pool, id, actor, body, now, holder = null) {
    shape(body, ['prUrl']);
    const prUrl = safePrUrl(body.prUrl);
    if (!prUrl) {
        fail('TASK_SHAPE', { reason: 'missing_field', field: 'prUrl',
            example: { prUrl: 'https://github.com/<owner>/<repo>/pull/<number>' } });
    }
    await prepare(pool);
    return transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        const coder = task.coder || (task.kind === 'code' ? 'dot' : null);
        // 12/18 escalate-1014: the second PR of a multi-PR card (title「看板 #N」) kept missing prUrls after the
        // first one merged; the console now attaches it itself, so it may attach like the seat can.
        // 12/18 escalate-1190: #61's claimer (coder unset, so it resolved to dot) could not attach the PR it opened
        // itself; the claimer may attach too. The reviewer still may not: whoever verifies does not add code to
        // the card it verifies.
        const claimer = isMuse(task.claimed_by) ? task.claimed_by : null;
        if (actor !== coder && actor !== claimer && actor !== holder && !['commander', 'console', 'admin'].includes(actor)) {
            fail('TASK_FORBIDDEN', transitionDetail(task, task.status, 'pr_url_attach_forbidden', holder,
                { whoCanAttach: [...new Set([coder, claimer, holder, 'commander', 'console', 'admin'].filter(Boolean))] }));
        }
        if (TERMINAL.includes(task.status)) {
            fail('TASK_TRANSITION', transitionDetail(task, task.status, 'terminal_task', holder));
        }
        if (!['reviewing', 'verifying', 'awaiting_acceptance'].includes(task.status)) {
            fail('TASK_TRANSITION', transitionDetail(task, task.status,
                'pr_url_attach_requires_reviewing_or_later', holder,
                { allowedStatuses: ['reviewing', 'verifying', 'awaiting_acceptance'],
                    hint: '補掛 prUrl 只在審查中／驗證中／等驗收；寫程式中請照常轉審查中並帶 prUrl' }));
        }
        if (!prRepoAllowed(prUrl, task.repo)) {
            fail('TASK_SHAPE', { reason: 'pr_repo_mismatch', field: 'prUrl', expectedRepo: task.repo,
                example: { prUrl: 'https://github.com/' + task.repo + '/pull/<number>' } });
        }
        const existing = [...new Set((Array.isArray(task.pr_urls) ? task.pr_urls : [])
            .map(url => String(url).replace(/\/$/, '')))];
        if (existing.at(-1) === prUrl) return present(task, now(), holder);
        const updated = (await client.query(`UPDATE ${TASK_TABLE} SET pr_urls = $2, updated_at = clock_timestamp()
            WHERE id = $1 RETURNING *`, [id, [...existing.filter(url => url !== prUrl), prUrl]])).rows[0];
        updated.last_event_at = await record(client, id, actor, task.status, task.status,
            '補掛現行 PR：' + prUrl);
        return present(updated, now(), holder);
    });
}

// #92 role sync: the seat holder (and the existing commander/console/admin identities) may reassign
// coder/reviewer on a live card. waitingFor is derived in present(), so updating the fields is enough
// for it to follow the status (open/claimed→coder, awaiting→holder). A muse coder taking
// over a claimed card also becomes claimed_by, so the new coder can note/transition and the old coder
// loses both rights at once; on an open card claimed_by stays null and the new coder claims normally.
// 12/19 急件 1539：非程式卡（例行、營運、驗證）沒有 coder，已接的人用完額度時值班換不了執行的人
//   （PATCH coder 一律 400 TASK_SHAPE，claimedBy 留在舊人，新人 claim 被擋、或兩邊各跑一份）。
//   → 非程式卡可帶 assignee：已接（或之後狀態）的卡把 claimedBy 換給新的 muse，舊人失去轉狀態的權限；
//   程式卡照舊用 coder。待接的卡帶 assignee 只改需求第一行的「指定：」（急件 1557），由指定的人自己 claim。
function roleUpdateInput(task, actor, body, holder = null, desk = null) {
    if (!['commander', 'console', 'admin'].includes(actor) && actor !== holder && !deputy.isDeputy(desk, actor)) patchForbidden(task.id);
    const example = task.kind === 'code' ? friendly.EXAMPLES.assignCode : friendly.EXAMPLES.assign;
    const wrong = (field, reason, fix) => fail('TASK_SHAPE', { reason, field, fix, example });
    shape(body, ['coder', 'reviewer', 'assignee', 'reason', 'assignAnyway', 'seenEvent', 'basis'], example);
    if (body.coder === undefined && body.reviewer === undefined && body.assignee === undefined) {
        wrong(task.kind === 'code' ? 'coder' : 'assignee', 'nothing_to_change', 'PATCH 是換人或改卡面，這次沒有寫要換誰。要改「在等誰」：卡住的卡帶 waitingOn（mac 或 hank）和 reason；只是補一句話用 POST /tasks/' + task.id + '/note 帶 note');
    }
    if (TERMINAL.includes(task.status)) fail('TASK_TRANSITION', transitionDetail(task, task.status, 'terminal_task', holder));
    let assignee;
    if (body.assignee !== undefined) {
        if (!isMuse(body.assignee)) fail('TASK_SHAPE', { reason: 'wrong_type', field: 'assignee', example: { assignee: 'muse-26' } });
        if (task.kind === 'code' || body.coder !== undefined) {
            fail('TASK_SHAPE', { reason: 'use_coder_for_code', field: 'assignee', example: { coder: body.assignee } });
        }
        assignee = body.assignee;   // 待接的卡只改指定的人（需求第一行），已接之後 claimedBy 跟著換
    }
    const coder = body.coder === undefined ? task.coder : body.coder;
    const reviewer = body.reviewer === undefined ? (task.reviewer ?? null) : body.reviewer;
    if (coder !== null && coder !== 'dot' && !isMuse(coder)) wrong('coder', 'invalid_value', 'coder 要寫 dot 或 muse-N');
    if (reviewer !== null && !isMuse(reviewer)) wrong('reviewer', 'invalid_value', 'reviewer 要寫 muse-N');
    // #141: reviewer may be (re)assigned on any kind; coder stays code-only, and the checker
    // may not be the executor who already claimed the card.
    if (coder && task.kind !== 'code') wrong('coder', 'coder_is_for_code', '這張不是程式卡，沒有寫的人。換人用 assignee');
    if (coder && reviewer && coder === reviewer) wrong('reviewer', 'same_person', '寫的人和驗的人不能都是 ' + coder + '，另一個也要一起換');
    if (reviewer && (assignee || task.claimed_by) && reviewer === (assignee || task.claimed_by)) wrong('reviewer', 'same_person', '做的人和驗的人不能都是 ' + reviewer + '，另一個也要一起換');
    if (coder && coder !== 'dot' && !reviewer) wrong('reviewer', 'missing_field', '寫的人是 ' + coder + '，要再寫 reviewer（驗的人，另一個 muse）');
    return { coder, reviewer, assignee, reason: safeText(body.reason), assignAnyway: assignReason(body.assignAnyway) };
}

async function updateRoles(pool, id, actor, body, now, holder = null, desk = null) {
    await prepare(pool);
    return transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        const input = roleUpdateInput(task, actor, body, holder, desk);
        await deputy.assertOutsider(client, desk, actor, withNamedRoles(task));
        const step = await deputy.begin(client, desk, actor, { taskId: Number(task.id), action: 'assign', reason: input.reason, ...deputy.metaOf(body) });
        const executor = input.assignee || (task.kind === 'code' && input.coder && input.coder !== 'dot' ? input.coder : null);
        const requirements = syncRoleLines(task.requirements, { coder: input.coder, reviewer: input.reviewer, executor });
        // 欄位沒變、文字也已經跟欄位一致才是什麼都不做；欄位一樣但文字還是舊人（急件 1557 以前改派的卡）照樣改寫
        if (input.coder === task.coder && input.reviewer === (task.reviewer ?? null) &&
            (!input.assignee || input.assignee === task.claimed_by || (task.status === 'open' && input.assignee === namedExecutor(task.requirements))) &&
            requirements === task.requirements) {
            return present(task, now(), holder);
        }
        // Only a person this request puts on the card is checked: re-sending the same names, or changing the reviewer alone,
        // is never refused over the state of whoever already has it.
        const wasOn = task.status === 'open' ? designated(task) : task.claimed_by;
        const putOn = input.assignee || (input.coder !== task.coder ? input.coder : null);
        keepDeputyFree(desk, actor, { ...task, claimed_by: putOn && putOn !== 'dot' ? null : task.claimed_by, coder: input.coder, reviewer: input.reviewer, requirements }, putOn || wasOn, input.assignAnyway, task);
        const assigned = putOn && putOn !== wasOn
            ? await checkAssignee(client, { ...task, reviewer: input.reviewer }, putOn, { actor, holder, now, anyway: input.assignAnyway,
                skip: [task.claimed_by, task.coder].filter(Boolean) }) : null;
        if (!putOn && task.status === 'open' && input.reviewer !== task.reviewer && input.reviewer && !isCarrier(task) && designated(task) === input.reviewer) {
            fail('TASK_SHAPE', { reason: 'assignee_is_reviewer', who: input.reviewer,
                hint: input.reviewer + ' 是這張指定要做的人，不能同時當核對人' });
        }
        let claimedBy = task.claimed_by;
        const takeover = input.assignee || (input.coder !== 'dot' ? input.coder : null);
        if (task.status !== 'open' && takeover && claimedBy !== takeover) {
            // Only an ACTIVE card occupies the new coder's slot; awaiting_acceptance (and any other
            // non-active state) hands claimedBy over without the TASK_LIMIT check.
            // 替代人選不列這張卡現在的人（改派就是要換掉它）
            if (ACTIVE.includes(task.status) && !task.routine) await assertSlot(client, takeover, task.kind, holder, id, [task.claimed_by, task.coder].filter(Boolean), now);
            claimedBy = takeover;
        }
        // blocked_by follows the handover when it pointed at the old owner — the old claimed_by
        // (dot-coded cards are blocked by their assignee, not by coder='dot') or the old coder —
        // so waitingFor and unblock rights move to the new coder together.
        const blockedBy = task.blocked_by &&
            (task.blocked_by === task.claimed_by || task.blocked_by === task.coder) &&
            claimedBy !== task.blocked_by
            ? claimedBy : task.blocked_by;
        // A card already awaiting acceptance before submitted_* existed has no stored submitter:
        // pin the current claimed_by/coder now, before this reassign overwrites them (#92 Dot 必修).
        // Same for a legacy card blocked from awaiting_acceptance (Dot 第2次必修): it returns to
        // awaiting on unblock, so the pin must happen here while claimed_by/coder are still original.
        const awaiting = task.status === 'awaiting_acceptance' ||
            (task.status === 'blocked' && task.blocked_from === 'awaiting_acceptance');
        const submittedBy = task.submitted_by ?? (awaiting ? task.claimed_by : null);
        const submittedCoder = task.submitted_coder ??
            (awaiting ? (task.coder || (task.kind === 'code' ? 'dot' : null)) : null);
        const updated = (await client.query(`UPDATE ${TASK_TABLE} SET coder = $2, reviewer = $3, claimed_by = $4,
            blocked_by = $5, submitted_by = $6, submitted_coder = $7, requirements = $8, updated_at = clock_timestamp()
            WHERE id = $1 RETURNING *`,
        [id, input.coder, input.reviewer, claimedBy, blockedBy, submittedBy, submittedCoder, requirements])).rows[0];
        const who = task.status === 'open'
            ? (input.assignee ? ' 指定: ' + (namedExecutor(task.requirements) || '無') + '→' + input.assignee : '')
            : (input.assignee ? ' 執行: ' + (task.claimed_by || '無') + '→' + input.assignee : '');
        const note = '欄位同步 coder: ' + (task.coder || '無') + '→' + (input.coder || '無') +
            ' reviewer: ' + (task.reviewer || '無') + '→' + (input.reviewer || '無') + who +
            (requirements !== task.requirements ? '（需求前三行的寫／驗／指定已同步）' : '') +
            (input.reason ? ' 原因：' + input.reason : '') + (assigned ? '\n' + assigned.note : '');
        updated.last_event_at = await record(client, id, actor, task.status, task.status, note);
        await deputy.finish(client, desk, step);
        return withNotice(present(updated, now(), holder), assigned);
    }).catch(constraintError);
}

// 12/24 急件 4520：需求方把日期、規則改掉以後，值班只能留言說「舊的作廢」，卡面還寫舊日期和舊規則，接手的人照舊的做。
//   → 值班席位（和總指揮、console、管理者）可以改標題、需求、完成條件，一定要寫原因；改前的全文留在事件裡，查得回來。
//   角色（寫／驗／指定）照欄位為準，改字不會換人；已結案、已取消的卡不能改。
const TEXT_FIELDS = { title: '標題', requirements: '需求', acceptance: '完成條件' };
// 12/29 #950: muse-7 finished a round, sent the result as PATCH twice and got a bare TASK_FORBIDDEN, so the round was
// marked failed although the work was done. PATCH edits the card itself; say where a report goes.
const patchForbidden = id => fail('TASK_FORBIDDEN', { reason: 'patch_is_seat_only',
    hint: '改卡面、換人只限值班席位現任、總指揮、console 和管理者。要回報或補紀錄用留言：POST /tasks/' + id + '/note 帶 { note }，不要重送 PATCH' });
// 12/31 escalate-8870: a reassignment was written as new card text only. The names were put back to the current people
// without a word, so the new writer's transition got 409 for eight minutes. Say that nobody was swapped, and how to do it.
function roleNotice(task, text) {
    if (text === undefined || task.status === 'open') return null;
    const named = parseRoles(text), executor = namedExecutor(text), wrong = [], patch = {};
    const check = (label, field, want, have) => { if (isMuse(want) && want !== have) { wrong.push(label + ' ' + want + '（目前是 ' + (have || '無') + '）'); patch[field] = want; } };
    if (task.kind === 'code') check('寫', 'coder', named.coder || executor, task.coder);
    else check('做', 'assignee', executor, task.claimed_by);
    check('驗', 'reviewer', named.reviewer, withNamedRoles(task).reviewer);
    if (!wrong.length) return null;
    return { reason: 'roles_not_changed', send: patch,
        hint: '改卡面不會換人：你寫' + wrong.join('、') + '，卡上的人沒有變，新的人現在還不能轉狀態。要換人請再送 PATCH /tasks/' + task.id + '，內容 ' + JSON.stringify({ ...patch, reason: '改派原因' }) };
}
async function updateText(pool, id, actor, body, now, holder = null) {
    if (!['commander', 'console', 'admin'].includes(actor) && actor !== holder) patchForbidden(id);
    shape(body, [...Object.keys(TEXT_FIELDS), 'reason', 'assignAnyway']);
    const anyway = assignReason(body.assignAnyway);
    const reason = safeText(body.reason, { required: true, field: 'reason', max: 1024 });
    const next = {};
    for (const field of Object.keys(TEXT_FIELDS)) {
        if (body[field] !== undefined) next[field] = safeText(body[field], { required: true, field, ...(field === 'title' ? { max: 512 } : {}) });
    }
    await prepare(pool);
    return transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        if (TERMINAL.includes(task.status)) fail('TASK_TRANSITION', transitionDetail(task, task.status, 'terminal_task', holder));
        const title = next.title ?? task.title, acceptance = next.acceptance ?? task.acceptance;
        const requirements = next.requirements === undefined ? task.requirements : syncRoleLines(next.requirements,
            { coder: task.coder, reviewer: task.reviewer, executor: namedExecutor(task.requirements) });
        const after = { title, requirements, acceptance };
        const changed = Object.keys(TEXT_FIELDS).filter(field => after[field] !== task[field]);
        const people = roleNotice(task, next.requirements);
        const told = view => (people ? { ...view, roleNotice: people } : view);
        if (!changed.length) return told(present(task, now(), holder));
        // New wording can name someone on a card that named nobody (an existing name is written back above).
        const putOn = designated({ ...task, ...after });
        // Naming the same Muse as reviewer afterwards is refused too; checkAssignee says so.
        const nowOwnReviewer = putOn && withNamedRoles({ ...task, ...after }).reviewer === putOn && withNamedRoles(task).reviewer !== putOn;
        const assigned = task.status === 'open' && (putOn !== designated(task) || nowOwnReviewer)
            ? await checkAssignee(client, { ...task, ...after }, putOn, { actor, holder, now, anyway }) : null;
        const updated = (await client.query(`UPDATE ${TASK_TABLE} SET title = $2, requirements = $3, acceptance = $4, updated_at = clock_timestamp()
            WHERE id = $1 RETURNING *`, [id, title, requirements, acceptance])).rows[0];
        const note = '改卡面（' + changed.map(field => TEXT_FIELDS[field]).join('、') + '） 原因：' + reason + (people ? '\n【還沒換人】' + people.hint : '') + '\n以下是改之前的內容，已作廢：' +
            changed.map(field => '\n【改前' + TEXT_FIELDS[field] + '】\n' + task[field]).join('') + (assigned ? '\n' + assigned.note : '');
        updated.last_event_at = await record(client, id, actor, task.status, task.status, note);
        return told(withNotice(present(updated, now(), holder), assigned));
    });
}

// 12/25 急件 5076：#809 在等 Mac 錄音，「等」欄卻固定是接卡的人，巡檢就算那個人閒置。轉卡住時帶 waitingOn 就寫對；
//   已經卡住的卡用這支改（null＝改回等接卡的人）。只改「等誰」，狀態、接手人、解除卡住的權限都不變；解除卡住時自動清掉。
async function setWaitingOn(pool, id, actor, body, now, holder = null) {
    shape(body, ['waitingOn', 'reason']);
    const waitingOn = safeWaitingOn(body.waitingOn);
    const reason = safeText(body.reason, { required: true, field: 'reason', max: 1024 });
    await prepare(pool);
    let before = null;
    const saved = await transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        if (!['commander', 'console', 'admin', holder, task.claimed_by, task.coder, task.blocked_by].filter(Boolean).includes(actor)) fail('TASK_FORBIDDEN');
        if (task.status !== 'blocked') {
            fail('TASK_TRANSITION', transitionDetail(task, task.status, 'waiting_on_requires_blocked', holder,
                { hint: '只有「卡住」的卡能設在等 Mac 或 Hank：轉 blocked 時一起帶 waitingOn 和原因' }));
        }
        const changed = (task.waiting_on ?? null) !== waitingOn;
        const at = changed ? await record(client, id, actor, 'blocked', 'blocked', '在等的人：' +
            (WAITING_ON[task.waiting_on] || task.blocked_by || '無') + '→' + (WAITING_ON[waitingOn] || task.blocked_by || '無') + ' 原因：' + reason) : task.updated_at;
        const updated = (await client.query(`UPDATE ${TASK_TABLE} t SET waiting_on = $2, updated_at = $3
            WHERE t.id = $1 RETURNING t.*, ${BLOCKED_REASON}`, [id, waitingOn, at])).rows[0];
        if (changed) before = task;
        return present({ ...updated, last_event_at: at }, now(), holder);
    });
    const reminders = before && waitingOn === 'mac' && await flow.remind(pool, before, actor, { from: 'blocked', to: 'blocked', note: reason, waitingOn });
    return reminders ? { ...saved, reminders } : saved;
}

// 12/18 急件 938: the seat holder (or Mac console/admin) marks a long-running routine card so it stops
// holding the Muse's lane slot. Only the flag changes; status, roles and history stay as they are.
// #881: the card's own claimedBy may remove it from the schedule (routine: false) from the task page;
// marking routine (true, slot exemption) and touching anyone else's card stay seat/console/admin only.
async function setRoutine(pool, id, actor, body, now, holder = null) {
    const privileged = ['commander', 'console', 'admin'].includes(actor) || actor === holder;
    if (!privileged && !(body && body.routine === false)) fail('TASK_FORBIDDEN');
    shape(body, ['routine', 'reason']);
    if (typeof body.routine !== 'boolean') fail('TASK_SHAPE', { reason: 'wrong_type', field: 'routine', fix: 'routine 只能填 true 或 false', example: { routine: true, reason: '每天固定做的事' } });
    const reason = safeText(body.reason);
    await prepare(pool);
    return transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        if (!privileged && actor !== task.claimed_by) fail('TASK_FORBIDDEN');
        if (TERMINAL.includes(task.status)) fail('TASK_TRANSITION', transitionDetail(task, task.status, 'terminal_task', holder));
        if ((task.routine === true) === body.routine) return present(task, now(), holder);
        const updated = (await client.query(`UPDATE ${TASK_TABLE} SET routine = $2, updated_at = clock_timestamp()
            WHERE id = $1 RETURNING *`, [id, body.routine])).rows[0];
        const note = (body.routine ? '標成例行卡：不佔名額' : '取消例行卡：照常佔名額') + (reason ? ' 原因：' + reason : '');
        updated.last_event_at = await record(client, id, actor, task.status, task.status, note);
        return present(updated, now(), holder);
    });
}

async function isBlocked(pool, id) {
    await prepare(pool);
    return (await pool.query(`SELECT 1 FROM ${TASK_TABLE} WHERE id = $1 AND status = 'blocked'`, [id])).rows.length > 0;
}
const BLOCKED_REASON = `CASE WHEN t.status = 'blocked' THEN (
    SELECT note FROM ${EVENT_TABLE} WHERE task_id = t.id AND to_status = 'blocked'
        AND from_status IS DISTINCT FROM to_status ORDER BY id DESC LIMIT 1
) END AS blocked_reason`;

async function addNote(pool, id, actor, body, now, holder = null, desk = null) {
    // Deny identities that can never write a note without reading task data.
    if (!isMuse(actor) && !['dot', 'commander', 'console', 'admin'].includes(actor)) fail('TASK_FORBIDDEN');
    await prepare(pool);
    return transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        // #144: console (Mac sim runner) may note the sim.run result only on the card named in
        // a queued/running sim.run command (/commands results are holder-only, the verifier
        // reads the card); no blanket console note right. Same scope as attachments.
        // ci.results has the same need: the failed test names must reach the writer on that card, and the
        // command's own result is only read by the seat, so writers waited two hours for lines already read.
        let simExecutor = false;
        if (actor === 'console') {
            try {
                simExecutor = !!(await client.query(`SELECT id FROM aihankapps_hub_commands
                    WHERE verb IN ('sim.run', 'ci.results') AND state IN ('queued', 'running') AND args->>'card' = $1 LIMIT 1`,
                [String(id)])).rows[0];
            } catch { simExecutor = false; }
        }
        // #165: any authenticated muse (and dot) may note any non-terminal card, so a cross-card
        // coordinator can notify the participants without being one. Only the note is relaxed:
        // claim/transition/PATCH/attachments keep their participant rules, console keeps its
        // sim.run scope above, and duet-ro (read-only) was already refused at the top.
        if (!simExecutor && !isMuse(actor) && actor !== 'dot' &&
            !['commander', 'admin'].includes(actor) && actor !== holder) fail('TASK_FORBIDDEN');
        if (TERMINAL.includes(task.status)) {
            fail('TASK_TRANSITION', transitionDetail(task, task.status, 'terminal_task', holder));
        }
        shape(body, ['note']);
        const note = safeNote(body.note, { required: true });
        // 12/22 (commander #3849): a reply that broke off was retried and #816 got the same note three times in one
        // second; every copy is relayed to the people on the card. Same rule as create above: the same actor's latest
        // entry on this card, same text, same status, under 10 minutes old, is the note the server already saved.
        const last = (await client.query(`SELECT note, from_status, to_status, at,
            at > clock_timestamp() - interval '${DUPLICATE_WINDOW}' AS recent FROM ${EVENT_TABLE}
            WHERE task_id = $1 AND actor = $2 ORDER BY id DESC LIMIT 1`, [id, actor])).rows[0];
        if (last && last.recent && last.note === note && last.from_status === task.status && last.to_status === task.status) {
            return { ...present({ ...task, last_event_at: last.at }, now(), holder), duplicate: true };
        }
        const at = await record(client, id, actor, task.status, task.status, note);
        await deputy.noted(client, desk, actor, id);
        const updated = (await client.query(`UPDATE ${TASK_TABLE} t SET updated_at = $2
            WHERE t.id = $1 RETURNING t.*, ${BLOCKED_REASON}`, [id, at])).rows[0];
        return present({ ...updated, last_event_at: at }, now(), holder);
    });
}

function presentAttachment(row) {
    return {
        id: Number(row.id), taskId: Number(row.task_id), filename: row.filename, mime: row.mime,
        size: Number(row.size), uploadedBy: row.uploaded_by, createdAt: isoMs(row.created_at),
        url: '/api/aihankapps/hub/tasks/' + Number(row.task_id) + '/attachments/' + Number(row.id),
        ...(row.mime !== video.VIDEO_MIME && row.archived ? { archived: true } : {}), // takes no place on the card any more
        ...(row.mime === video.VIDEO_MIME && row.removed_at ? { removedAt: isoMs(row.removed_at) } : {}),
    };
}

function isImageBytes(mime, data) {
    if (mime === 'image/png') {
        return data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }
    if (mime === 'image/jpeg') return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    return data.length >= 12 && data.subarray(0, 4).toString('latin1') === 'RIFF' &&
        data.subarray(8, 12).toString('latin1') === 'WEBP';
}

// Uploads arrive as raw image bytes (Content-Type image/png|jpeg|webp, filename in the query):
// the production app mounts a global express.json() (100 kb) ahead of the hub router, so a base64
// JSON body would be refused there before this router's parser ever ran.
function attachmentName(value) {
    const filename = safeText(value, { required: true, max: 255 });
    if (/[/\\]/.test(filename) || filename === '.' || filename === '..') fail('TASK_SHAPE');
    return filename;
}
// #1518: a refused upload says which of the three things is wrong — the format itself,
// the filename extension, or the bytes — instead of a bare TASK_ATTACHMENT_TYPE.
// Only a plain mime / extension shape is echoed back; anything else reads as unreadable.
const safeMime = mime => (typeof mime === 'string' && mime.length <= 100 &&
    /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mime) ? mime : null);
const extensionOf = filename => {
    const dot = typeof filename === 'string' ? filename.lastIndexOf('.') : -1;
    const extension = dot < 0 ? '' : filename.slice(dot).toLowerCase();
    return /^\.[a-z0-9]{1,10}$/.test(extension) ? extension : '';
};
function unsupportedAttachment(mime, filename) {
    const contentType = safeMime(mime);
    const sending = contentType === 'multipart/form-data' ? '表單（multipart/form-data）送法不支援'
        : contentType === 'application/json' ? 'JSON／base64 送法不支援'
        : contentType === 'application/octet-stream' ? 'application/octet-stream 送法不支援'
        : '這個格式不支援' + (contentType ? '（Content-Type: ' + contentType + '）' : '');
    fail('TASK_ATTACHMENT_TYPE', { reason: 'unsupported_format', category: '格式不支援',
        contentType, extension: extensionOf(filename) || null,
        hint: '格式不支援：' + sending + '。圖片只收 png、jpg、webp，請送原始位元組並寫對應的 Content-Type（image/png、image/jpeg 或 image/webp），不要用表單、base64 或 octet-stream；例行卡另外收 .mp4 影片（Content-Type: video/mp4）。txt 不收。' });
}
function attachmentInput(filenameValue, mime, data) {
    const filename = attachmentName(filenameValue);
    if (typeof mime !== 'string' || !ATTACHMENT_TYPES[mime]) unsupportedAttachment(mime, filename);
    const extension = extensionOf(filename);
    if (!ATTACHMENT_TYPES[mime].includes(extension)) {
        fail('TASK_ATTACHMENT_TYPE', { reason: 'extension_mismatch', category: '副檔名不符',
            contentType: mime, extension: extension || null, expectedExtensions: ATTACHMENT_TYPES[mime],
            hint: '副檔名不符：Content-Type 是 ' + mime + '，檔名副檔名卻是 ' + (extension || '（沒有副檔名）') +
                '，應該是 ' + ATTACHMENT_TYPES[mime].join(' 或 ') + '。請把檔名改成跟真正格式一致再傳。' });
    }
    if (!Buffer.isBuffer(data) || !data.length) fail('TASK_SHAPE');
    if (data.length > ATTACHMENT_UPLOAD_MAX_BYTES) fail('TASK_ATTACHMENT_SIZE');
    // The declared mime and extension are not trusted: HTML renamed to .png dies here.
    if (!isImageBytes(mime, data)) {
        const detected = Object.keys(ATTACHMENT_TYPES).find(type => isImageBytes(type, data)) || null;
        fail('TASK_ATTACHMENT_TYPE', { reason: 'content_not_image', category: '內容不是圖片',
            contentType: mime, extension, detectedFormat: detected,
            hint: detected
                ? '內容不是圖片：Content-Type 寫 ' + mime + '，檔案內容看起來卻是 ' + detected + '，兩邊不一致。請寫跟檔案一致的 Content-Type 和副檔名再傳。'
                : '內容不是圖片：Content-Type 寫 ' + mime + '，但檔案內容不是 png、jpg 或 webp 圖片。請傳真正的圖片檔，不要把文字或網頁改名成圖片。' });
    }
    return { filename, mime, data };
}

// Clips are stored as they arrive. Only routine cards take them; alert images and every other card stay pictures only.
function videoInput(task, upload) {
    if (task.routine !== true) fail('TASK_VIDEO_ROUTINE_ONLY', { reason: 'not_a_routine_card', hint: video.HINTS.routine(Number(task.id)) });
    const filename = attachmentName(upload.filename);
    if (!/\.mp4$/i.test(filename)) fail('TASK_ATTACHMENT_TYPE', { reason: 'video_filename', hint: video.HINTS.name });
    const data = Buffer.isBuffer(upload.data) ? upload.data : Buffer.alloc(0);
    if (data.length > video.VIDEO_MAX_BYTES) fail('TASK_ATTACHMENT_SIZE', videoTooLarge(data.length));
    const problem = video.mp4Problem(data);
    if (problem) fail('TASK_ATTACHMENT_TYPE', { reason: problem, hint: video.HINTS[problem] });
    return { filename, mime: video.VIDEO_MIME, data, sha256: video.sha256(data) };
}
const videoTooLarge = size => ({ reason: 'video_too_large', limit: video.VIDEO_MAX_BYTES, ...(size ? { current: size } : {}), hint: video.HINTS.too_large(size) });

// #476: screenshots are stored compressed. PNG/JPEG go through sharp to WebP quality 80 and
// the WebP bytes are kept only when smaller; conversion failure or a larger result keeps the
// original file untouched. The 2 MB cap applies to what is stored, so it is checked here,
// after conversion. Old attachments of closed cards are batch-converted by the
// daily retention cleanup (#888, retention-cleanup.js convertClosedTaskAttachments).
let sharpImpl = null;
async function compressAttachment(input, sharpFn) {
    let stored = input;
    if (input.mime === 'image/png' || input.mime === 'image/jpeg') {
        try {
            const sharp = sharpFn || (sharpImpl || (sharpImpl = require('sharp')));
            const webp = await sharp(input.data).webp({ quality: 80 }).toBuffer();
            if (webp.length < input.data.length && isImageBytes('image/webp', webp)) {
                stored = { filename: input.filename.replace(/\.[^.]+$/, '.webp'), mime: 'image/webp', data: webp };
            }
        } catch { /* conversion failed: store the original */ }
    }
    if (stored.data.length > ATTACHMENT_MAX_BYTES) fail('TASK_ATTACHMENT_SIZE');
    return stored;
}

async function addAttachment(pool, id, actor, upload, now, holder = null) {
    if (!isMuse(actor) && !['dot', 'commander', 'console', 'admin'].includes(actor)) fail('TASK_FORBIDDEN');
    await prepare(pool);
    return transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        // #144: console (Mac executor) may attach sim.run screenshots only to the card named
        // in a queued/running sim.run command; no blanket console upload right.
        let simExecutor = false;
        if (actor === 'console') {
            try {
                simExecutor = !!(await client.query(`SELECT id FROM aihankapps_hub_commands
                    WHERE verb = 'sim.run' AND state IN ('queued', 'running') AND args->>'card' = $1 LIMIT 1`,
                [String(id)])).rows[0];
            } catch { simExecutor = false; }
        }
        // 12/18 escalate-1190: like notes (#165), any muse may attach evidence to a non-terminal card —
        // the seat asks cross-card evaluators (#159 muse-8 re-scoring #57) for screenshots, and the holder
        // had to re-upload them by hand. Count/size limits still apply; dot keeps its coder rule, console
        // its sim.run scope, duet-ro stays read-only.
        if (!simExecutor && !['commander', 'admin'].includes(actor) && actor !== holder && !isMuse(actor) &&
            actor !== task.coder && actor !== task.reviewer) fail('TASK_FORBIDDEN');
        if (TERMINAL.includes(task.status)) {
            fail('TASK_TRANSITION', transitionDetail(task, task.status, 'terminal_task', holder));
        }
        const isVideo = upload.mime === video.VIDEO_MIME;
        if (!isVideo && !ATTACHMENT_TYPES[upload.mime]) unsupportedAttachment(upload.mime, upload.filename);
        const input = isVideo ? videoInput(task, upload)
            : await compressAttachment(attachmentInput(upload.filename, upload.mime, upload.data));
        let replaces = null;
        if (isVideo) {
            // A clip whose file is still here is refused. Once the file has been cleared, the same clip may be sent again
            // (#990: 50 finished films were lost to the 3-day limit while their makers still had them). The old row stays,
            // and the answer says which one is replaced. The card row is locked above, so of two at once only one gets in.
            const same = (await client.query(`SELECT id, uploaded_by, (data IS NOT NULL) AS here FROM ${ATTACHMENT_TABLE}
                WHERE task_id = $1 AND sha256 = $2 AND mime = '${video.VIDEO_MIME}' ORDER BY (data IS NOT NULL) DESC, id`, [id, input.sha256])).rows[0];
            if (same && !same.here) replaces = Number(same.id);
            if (same && same.here) {
                fail('TASK_VIDEO_DUPLICATE', { reason: 'video_already_submitted', attachmentId: Number(same.id),
                    uploadedBy: same.uploaded_by, hint: video.HINTS.duplicate(Number(same.id)) });
            }
        }
        // Pictures and clips each have their own limits, so clips never push out the screenshots of a card.
        const usage = (await client.query(
            `SELECT COUNT(*)::int AS n, COALESCE(SUM(size), 0)::bigint AS total FROM ${ATTACHMENT_TABLE}
             WHERE task_id = $1 AND data IS NOT NULL AND mime ${isVideo ? '=' : '<>'} '${video.VIDEO_MIME}'`, [id])).rows[0];
        const maxCount = isVideo ? video.VIDEO_MAX_COUNT : ATTACHMENT_MAX_COUNT;
        const maxTotal = isVideo ? video.VIDEO_MAX_TOTAL_BYTES : ATTACHMENT_MAX_TOTAL_BYTES;
        if (usage.n >= maxCount) {
            fail('TASK_ATTACHMENT_LIMIT', { reason: isVideo ? 'video_limit' : 'attachment_limit', limit: maxCount, current: usage.n,
                hint: isVideo ? video.HINTS.count : PICTURE_LIMIT_HINT });
        }
        if (Number(usage.total) + input.data.length > maxTotal) {
            fail('TASK_ATTACHMENT_LIMIT', { reason: isVideo ? 'video_total_limit' : 'attachment_total_limit', limit: maxTotal,
                current: Number(usage.total), hint: isVideo ? video.HINTS.total : PICTURE_LIMIT_HINT });
        }
        const row = (await client.query(`INSERT INTO ${ATTACHMENT_TABLE} (task_id, filename, mime, size, data, uploaded_by, sha256)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING id, task_id, filename, mime, size, uploaded_by, created_at`,
        [id, input.filename, input.mime, input.data.length, input.data, actor, input.sha256 || null])).rows[0];
        return { ...presentAttachment(row),
            ...(replaces ? { replacesExpired: replaces, message: '取代已過期附件 #' + replaces } : {}) };
    });
}

// 看板附件換圖（2026-12-26）: a picture on a card can be exchanged for a new one; its id and address stay, so every link
// to it shows the new picture. Whoever uploaded it, the seat holder and the supervisors may do it, also on a closed card.
// The per-card limits are not checked: no picture is added. The old bytes are gone at once; a copy already on Flickr is
// unlinked and its id kept in replaced_archive_ids, because this server may upload there but not delete.
const REPLACE_REASON_MAX = 500;
const replaceNote = (attachmentId, reason) => '附件 #' + attachmentId + ' 換成遮好的圖（' + reason + '）';
async function replaceAttachment(pool, id, attachmentId, actor, upload, holder = null) {
    if (!isMuse(actor) && !['dot', 'commander', 'console', 'admin'].includes(actor)) fail('TASK_FORBIDDEN');
    await prepare(pool);
    return transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        const row = (await client.query(`SELECT id, task_id, filename, mime, size, data, uploaded_by, created_at, archive_id, removed_at
            FROM ${ATTACHMENT_TABLE} WHERE task_id = $1 AND id = $2 FOR UPDATE`, [id, attachmentId])).rows[0];
        if (!row) fail('TASK_NOT_FOUND');
        if (actor !== row.uploaded_by && actor !== holder && !['commander', 'console', 'admin'].includes(actor)) {
            fail('TASK_FORBIDDEN', { reason: 'not_the_uploader', uploadedBy: row.uploaded_by,
                hint: '只有上傳這張圖的人、值班席位和總指揮可以換。請上傳的人換，或留言請值班處理。' });
        }
        if (row.mime === video.VIDEO_MIME || upload.mime === video.VIDEO_MIME) {
            fail('TASK_ATTACHMENT_TYPE', { reason: 'video_not_replaceable', hint: '只能用圖片換圖片，影片不能換。' });
        }
        if (row.removed_at || (!row.data && !row.archive_id)) fail('TASK_ATTACHMENT_EXPIRED');
        const reason = safeText(upload.reason, { required: true, max: REPLACE_REASON_MAX, field: 'reason' });
        const input = await compressAttachment(attachmentInput(upload.filename, upload.mime, upload.data));
        // A reply that broke off is sent again: the picture is already there, so no second entry in the history.
        if (row.data && input.filename === row.filename && input.data.equals(Buffer.from(row.data))) {
            return { ...presentAttachment(row), unchanged: true };
        }
        const updated = (await client.query(`UPDATE ${ATTACHMENT_TABLE} SET filename = $2, mime = $3, size = $4, data = $5,
            replaced_archive_ids = CASE WHEN archive_id IS NULL THEN replaced_archive_ids ELSE array_append(replaced_archive_ids, archive_id) END,
            archive_id = NULL, archive_sha256 = NULL, archive_mime = NULL, archived_at = NULL
            WHERE id = $1 RETURNING id, task_id, filename, mime, size, uploaded_by, created_at`,
        [attachmentId, input.filename, input.mime, input.data.length, input.data])).rows[0];
        await record(client, id, actor, task.status, task.status, replaceNote(attachmentId, reason));
        return presentAttachment(updated);
    });
}

// The list keeps every clip ever handed in (removedAt marks the cleared ones); a card's detail, which is read
// far more often, leaves the cleared ones out.
async function listAttachments(pool, id, { clearedVideos = true } = {}) {
    await prepare(pool);
    const task = (await pool.query(`SELECT 1 FROM ${TASK_TABLE} WHERE id = $1`, [id])).rows[0];
    if (!task) fail('TASK_NOT_FOUND');
    const rows = (await pool.query(`SELECT id, task_id, filename, mime, size, uploaded_by, created_at, removed_at, data IS NULL AS archived
        FROM ${ATTACHMENT_TABLE} WHERE task_id = $1${clearedVideos ? '' : ` AND (mime <> '${video.VIDEO_MIME}' OR data IS NOT NULL)`}
        ORDER BY id`, [id])).rows;
    return rows.map(presentAttachment);
}

async function getAttachment(pool, id, attachmentId, fetchArchived = readArchived) {
    await prepare(pool);
    const row = (await pool.query(`SELECT id, task_id, filename, mime, size, data, uploaded_by, created_at,
        archive_id, archive_sha256, archive_mime, removed_at
        FROM ${ATTACHMENT_TABLE} WHERE task_id = $1 AND id = $2`, [id, attachmentId])).rows[0];
    if (!row) fail('TASK_NOT_FOUND');
    if (row.data) return { ...presentAttachment(row), data: Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data) };
    if (row.removed_at || !row.archive_id) fail('TASK_ATTACHMENT_EXPIRED');
    let data;
    try { data = await fetchArchived(row); } catch (err) {
        console.warn('[HubArchive] read back failed for attachment', Number(row.id), err.message);
        fail(err && [404, 410].includes(err.status) ? 'TASK_ATTACHMENT_EXPIRED' : 'TASK_ATTACHMENT_UNAVAILABLE');
    }
    // The Flickr link never leaves the server: whoever has it can open the picture.
    const mime = row.archive_mime === 'image/png' ? 'image/png' : 'image/jpeg';
    return { ...presentAttachment(row), mime, size: data.length, data,
        filename: mime === row.mime ? row.filename : row.filename.replace(/\.[^.]+$/, '') + (mime === 'image/png' ? '.png' : '.jpg') };
}

const READ_EXTRAS = `(SELECT at FROM ${EVENT_TABLE} WHERE task_id = t.id ORDER BY id DESC LIMIT 1) AS last_event_at,
    ${BLOCKED_REASON}`;
const READ_BASE = `SELECT t.*, ${READ_EXTRAS}`;
// 12/25 (cost): the list is polled more than once a minute and most of it was the long text of cards that are already
// over. Those cards leave requirements, acceptance and evidence out and say so (textOmitted: true); GET /:id has them,
// and ?full=1 lists every card whole. Cards still in progress are always whole.
const LONG_TEXT = ['requirements', 'acceptance', 'evidence'];
const LIST_COLUMNS = ['id', 'title', 'kind', 'repo', 'status', 'claimed_by', 'coder', 'reviewer', 'pr_urls', 'merge_sha',
    'blocked_from', 'blocked_by', 'waiting_on', 'submitted_by', 'submitted_coder', 'created_by', 'created_at', 'updated_at', 'priority', 'routine'];
const LIGHT_BASE = `SELECT ${LIST_COLUMNS.map(column => 't.' + column).join(', ')},
    ${LONG_TEXT.map(column => `CASE WHEN t.status IN (${sqlList(TERMINAL)}) THEN NULL ELSE t.${column} END AS ${column}`).join(', ')},
    ${READ_EXTRAS}`;
function presentLight(task, now, holder, blockedSets = null) {
    const card = present(task, now, holder, null, blockedSets);
    if (!TERMINAL.includes(card.status)) return card;
    for (const key of LONG_TEXT) delete card[key];
    return { ...card, textOmitted: true };
}
async function list(pool, actor, query, now, holder = null) {
    const { status, mine } = query, full = query.full === '1';
    if ((status !== undefined && status !== '' && !STATUSES.includes(status)) ||
        (mine !== undefined && mine !== '' && mine !== '1')) fail('TASK_SHAPE');
    await prepare(pool);
    const result = await pool.query(`${full ? READ_BASE : LIGHT_BASE} FROM ${TASK_TABLE} t
        WHERE ($1::text IS NULL OR t.status = $1)
        AND ($2::text IS NULL OR $2 IN (t.claimed_by, t.coder, t.reviewer, t.created_by))
        ORDER BY CASE t.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END,
            t.updated_at DESC, t.id DESC`, [status || null, mine === '1' ? actor : null]);
    const time = now();
    // 等的那張卡已結案或不存在，就不再靠它算排好時間在等（看板卡 1570）；篩選狀態時清單不全，
    // 不存在的判定只在沒篩選（全清單）時給 known，篩選時只認已結案集合裡看得到的。
    const sets = { done: new Set(result.rows.filter(t => TERMINAL.includes(t.status)).map(t => Number(t.id))),
        known: status || mine === '1' ? null : new Set(result.rows.map(t => Number(t.id))) };
    return result.rows.map(task => full ? present(task, time, holder, null, sets) : presentLight(task, time, holder, sets));
}

async function detail(pool, id, now, holder = null, actor = null) {
    await prepare(pool);
    const task = (await pool.query(`${READ_BASE},
        (SELECT COALESCE(json_agg(e ORDER BY e.id), '[]'::json) FROM ${EVENT_TABLE} e WHERE e.task_id = t.id) AS events
        FROM ${TASK_TABLE} t WHERE t.id = $1`, [id])).rows[0];
    if (!task) fail('TASK_NOT_FOUND');
    // 單卡也要跟清單同判定（看板卡 1570）：等的那張卡查存在與結案狀態，查不到就是不存在。
    let sets = null;
    const waitingId = task.status === 'blocked'
        ? blockedInfo.parse(task.blocked_reason, { waitingOn: task.waiting_on }).waitingCardId : null;
    if (waitingId) {
        const waited = (await pool.query(`SELECT status FROM ${TASK_TABLE} WHERE id = $1`, [waitingId])).rows[0];
        sets = { done: new Set(waited && TERMINAL.includes(waited.status) ? [waitingId] : []),
            known: new Set(waited ? [waitingId] : []) };
    }
    return { task: present(task, now(), holder, actor, sets), events: task.events.map(presentEvent),
        attachments: await listAttachments(pool, id, { clearedVideos: false }),
        clearedVideos: (await pool.query(`SELECT COUNT(*)::int AS n FROM ${ATTACHMENT_TABLE}
            WHERE task_id = $1 AND mime = '${video.VIDEO_MIME}' AND data IS NULL`, [id])).rows[0].n };
}

// #70: 子卡留言憑 ID 查全文；權限與讀任務詳情相同（已登入的看板讀者），不放寬。
async function getEvent(pool, id, eventId) {
    const row = (await pool.query(`SELECT * FROM ${EVENT_TABLE} WHERE task_id = $1 AND id = $2`,
        [id, eventId])).rows[0];
    if (!row) fail('TASK_NOT_FOUND');
    return presentEvent(row);
}

function taskId(value) {
    const id = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) fail('TASK_NOT_FOUND');
    return id;
}

// ---- Agent 動態任務卡（看板 #23）: compact task data riding the /data agents share -------------------------
// /data is administrator-only and /tasks accepts the administrator session or an agent passcode, so a /data
// reader can always read tasks; attachTasks still refuses to attach titles without task-read permission.
const assignedOf = title => {
    const m = /【指定\s*(muse-\d+)】/.exec(String(title || ''));
    return m ? m[1] : null;
};
const msOf = v => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v) || null);
function compactTask(row, events = []) {
    const evs = (events || []).slice(-5).map(e => ({ actor: e.actor, from: e.from_status ?? e.from ?? null,
        to: e.to_status ?? e.to, note: e.note || null, at: msOf(e.at) }));
    return { id: Number(row.id), title: String(row.title || ''), status: row.status,
        assigned: assignedOf(row.title), claimedBy: row.claimed_by || null, coder: row.coder || null,
        reviewer: row.reviewer || null,
        priority: row.priority || DEFAULT_PRIORITY, updatedAt: msOf(row.updated_at),
        lastEventAt: msOf(row.last_event_at) || (evs.length ? evs[evs.length - 1].at : msOf(row.updated_at)),
        events: evs };
}
async function loadCompact(pool, now = Date.now) {
    await prepare(pool);
    const since = new Date(now() - 24 * 60 * 60 * 1000);
    const rows = (await pool.query(`SELECT t.id, t.title, t.status, t.claimed_by, t.coder, t.reviewer, t.priority, t.updated_at,
        (SELECT at FROM ${EVENT_TABLE} WHERE task_id = t.id ORDER BY id DESC LIMIT 1) AS last_event_at,
        (SELECT COALESCE(json_agg(e ORDER BY e.id), '[]'::json) FROM (
            SELECT id, actor, from_status, to_status, note, at FROM ${EVENT_TABLE}
            WHERE task_id = t.id ORDER BY id DESC LIMIT 5) e) AS events
        FROM ${TASK_TABLE} t
        WHERE t.status NOT IN ('accepted', 'cancelled') OR t.updated_at >= $1
        ORDER BY t.updated_at DESC, t.id DESC LIMIT 100`, [since])).rows;
    // events stay old→new (json_agg ORDER BY id); the detail view reverses for newest-first.
    return rows.map(row => compactTask(row, row.events || []));
}
async function attachTasks(payload, { canReadTasks, load } = {}) {
    const agents = payload && payload.sources && payload.sources.imports
        && payload.sources.imports.collectors && payload.sources.imports.collectors.agents;
    if (!agents) return payload;
    if (!canReadTasks) { agents.tasks = { visible: false, items: [] }; return payload; }
    try { agents.tasks = { visible: true, items: await load() }; }
    catch { agents.tasks = { visible: true, error: true, items: [] }; }
    return payload;
}

const leftOut = tidied => (tidied.ignored ? { ignoredFields: tidied.ignored } : {});
const mimeOf = req => String(req.get('content-type') || '').split(';')[0].trim().toLowerCase();

function mount(router, { getPool, secret, isAdmin, sessionIdentity, isReady = () => true, version, disabled, now = Date.now,
    sendMessage, getHolder = async () => null, getDesk = async () => null, fetcher, log = console } = {}) {
    const api = express.Router();
    const parseJson = express.json({ limit: '120kb' });
    // Raw image bytes only: the global JSON parser in backend/index.js skips non-JSON bodies,
    // so screenshots reach this parser instead of dying at its 100 kb limit.
    const parseAttachmentRaw = express.raw({ type: Object.keys(ATTACHMENT_TYPES), limit: ATTACHMENT_UPLOAD_MAX_BYTES });
    const parseVideoRaw = express.raw({ type: video.VIDEO_MIME, limit: video.VIDEO_MAX_BYTES });
    const enterUpload = video.uploadGate();
    const reply = (res, status, error, detail) => res.status(status).json(
        { success: false, error, ...(detail ? { detail } : {}) });
    const guard = work => async (req, res, next) => {
        try { return await work(req, res, next); }
        catch (error) {
            if (error.status === 409 && taskErrors.has(error.code) && req.taskActor) {
                // Never waited for, never able to change the answer.
                const id = /^[1-9]\d{0,9}$/.test(String(req.params.id || '')) ? Number(req.params.id) : null;
                const action = req.method === 'PATCH' ? 'patch' : (/^\/\d+\/([a-z-]+)/.exec(req.path) || [])[1] || 'create';
                Promise.resolve().then(() => recordRefusal(getPool(), { actor: req.taskActor, id, action, error, to: req.body && req.body.to }, now)).catch(() => {});
            }
            if (taskErrors.has(error.code) && error.status === taskErrors.get(error.code)) return reply(res, error.status, error.code, error.detail);
            if (error.desk) return reply(res, error.status, error.code, error.detail);
            // Exception messages and DB detail can contain user text. Never print them or reflect input.
            log.error('[AiHankAppsHub] task board request failed');
            return reply(res, 503, 'TASK_UNAVAILABLE');
        }
    };
    api.use(guard(async (req, res, next) => {
        const header = req.get('authorization');
        const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
        const actor = (match && mailbox.identify(secret, match[1], { version, disabled }))
            || (typeof sessionIdentity === 'function' ? sessionIdentity(req) : null); // 看板 #121: passcode session = same actor/role as its Bearer passcode
        if (actor) req.taskActor = actor;
        else if (await isAdmin?.(req)) req.taskActor = 'admin';
        else fail('TASK_UNAUTHORIZED');
        if (!isReady()) return reply(res, 503, 'TASK_UNAVAILABLE');
        return next();
    }));
    api.use(guard(async (req, res, next) => {
        const replacing = req.method === 'POST' && /^\/\d+\/attachments\/\d+\/replace$/.test(req.path); // pictures only
        const attachment = replacing || (req.method === 'POST' && /^\/\d+\/attachments$/.test(req.path));
        const isVideo = attachment && !replacing && mimeOf(req) === video.VIDEO_MIME;
        if (isVideo && !await enterUpload(res)) {
            if (res.destroyed) return undefined;
            res.set('Retry-After', '60');
            fail('TASK_ATTACHMENT_BUSY', { reason: 'too_many_uploads', hint: video.HINTS.busy });
        }
        return (isVideo ? parseVideoRaw : attachment ? parseAttachmentRaw : parseJson)(req, res, error => {
            if (error) {
                const tooLarge = error.type === 'entity.too.large';
                return reply(res, tooLarge ? 413 : 400, tooLarge && attachment ? 'TASK_ATTACHMENT_SIZE' : 'TASK_SHAPE',
                    tooLarge && isVideo ? videoTooLarge(error.length) : undefined);
            }
            return next();
        });
    }));
    // 副指揮試行: `desk` is null while the trial is off, and then every line below that names it does nothing.
    const onDesk = async (req, action, work) => {
        const holder = await getHolder(), desk = await getDesk(holder), body = req.body && typeof req.body === 'object' ? req.body : {};
        const short = value => (typeof value === 'string' && !looksLikeSecret(value) ? value.replace(CONTROL, ' ').slice(0, 300) : null);
        if (!deputy.roleOf(desk, req.taskActor)) return work(holder, desk);
        return deputy.guarded(getPool(), desk, req.taskActor, { action, taskId: req.params.id ? taskId(req.params.id) : null,
            reason: short(body.reason ?? body.note), basis: short(body.basis) }, () => work(holder, desk));
    };
    api.get('/', guard(async (req, res) => {
        const holder = await getHolder(), desk = await getDesk(holder);
        const mark = desk && desk.holder === req.taskActor ? await deputy.boardMark(getPool()) : null;
        const tasks = await list(getPool(), req.taskActor, req.query, now, holder);
        if (desk) {
            const busy = await deputy.handling(getPool(), desk);
            for (const task of tasks) if (busy.has(task.id)) task.handling = busy.get(task.id);
            if (mark !== null && Object.keys(req.query).length) await deputy.sawCards(getPool(), desk, req.taskActor, tasks.map(task => task.id), mark);
            else if (mark !== null) await deputy.saw(getPool(), desk, req.taskActor, 0, mark);
        }
        res.json({ success: true, me: req.taskActor === 'admin' ? 'hank' : req.taskActor, ...(desk ? { deputies: deputy.presentDesk(desk) } : {}), tasks });
    }));
    // 12/21 急件 3436：改派前先查名額（放在 /:id 前面）
    api.get('/slots', guard(async (req, res) => res.json({ success: true, ...await slots(getPool(), req.query, await getHolder(), now) })));
    // 12/25 急件 5077：工作總站定時送「現在不能接的人」；開卡、改派時照這份擋。
    api.post('/availability', guard(async (req, res) => res.json({ success: true, ...await reportAvailability(getPool(), req.taskActor, req.body, now) })));
    api.get('/availability', guard(async (_req, res) => { await prepare(getPool()); res.json({ success: true, ...await readAvailability(getPool(), now) }); }));
    api.get('/refusals', guard(async (req, res) => res.json({ success: true, ...await readRefusals(getPool(), req.taskActor, req.query, await getHolder(), now) })));
    api.get('/:id', guard(async (req, res) => {
        const id = taskId(req.params.id), holder = await getHolder(), desk = await getDesk(holder);
        const card = await detail(getPool(), id, now, holder, req.taskActor);
        if (desk) {
            const busy = (await deputy.handling(getPool(), desk, id)).get(id);
            if (busy) card.task.handling = busy;
            await deputy.saw(getPool(), desk, req.taskActor, id, card.events.length ? card.events[card.events.length - 1].id : 0);
        }
        res.json({ success: true, ...card });
    }));
    api.get('/:id/events/:eventId', guard(async (req, res) => res.json({ success: true,
        event: await getEvent(getPool(), taskId(req.params.id), taskId(req.params.eventId)) })));
    api.post('/', guard(async (req, res) => {
        const tidied = friendly.tidyTask('create', req.body), left = leftOut(tidied);
        const { duplicate, ...task } = await onDesk(req, 'create', (holder, desk) => create(getPool(), req.taskActor, tidied.body, now, holder, desk));
        const tip = kindHint(task);
        if (!duplicate) return res.status(201).json({ success: true, task, ...left, ...(tip ? { hint: tip } : {}) });
        return res.status(200).json({ success: true, task, ...left, duplicate: true,
            hint: '10 分鐘內你建過同標題、同需求、還開著的卡，沒有另建，回的是原本那張（#' + task.id + '）' });
    }));
    api.post('/:id/claim', guard(async (req, res) => res.json({ success: true, task: await claim(getPool(), taskId(req.params.id), req.taskActor, now, await getHolder()) })));
    api.post('/:id/attachments', guard(async (req, res) => res.status(201).json({ success: true,
        attachment: await addAttachment(getPool(), taskId(req.params.id), req.taskActor, {
            filename: req.query.filename,
            mime: mimeOf(req),
            data: req.body,
        }, now, await getHolder()) })));
    api.post('/:id/attachments/:attachmentId/replace', guard(async (req, res) => res.json({ success: true,
        attachment: await replaceAttachment(getPool(), taskId(req.params.id), taskId(req.params.attachmentId), req.taskActor, {
            filename: req.query.filename,
            reason: req.query.reason,
            mime: mimeOf(req),
            data: req.body,
        }, await getHolder()) })));
    api.get('/:id/attachments', guard(async (req, res) => res.json({ success: true,
        attachments: await listAttachments(getPool(), taskId(req.params.id)) })));
    api.get('/:id/attachments/:attachmentId', guard(async (req, res) => {
        const [id, attachmentId] = [taskId(req.params.id), taskId(req.params.attachmentId)];
        await prepare(getPool());
        const clip = await video.findVideo(getPool(), id, attachmentId);
        if (clip) {
            if (!await video.sendVideo(getPool(), req, res, clip)) fail('TASK_ATTACHMENT_EXPIRED', { reason: 'video_cleared', hint: video.HINTS.expired });
            return undefined;
        }
        const attachment = await getAttachment(getPool(), id, attachmentId);
        // Fixed image type from the magic-bytes check, never sniffed or executed as HTML.
        res.set({
            'Content-Type': attachment.mime,
            'X-Content-Type-Options': 'nosniff',
            'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(attachment.filename),
            'Cache-Control': 'private, no-store',
            'Content-Length': attachment.data.length,
        });
        return res.send(attachment.data);
    }));
    api.post('/:id/transition', guard(async (req, res) => { const tidied = friendly.tidyTask('move', req.body); req.body = tidied.body; return res.json({ success: true, ...leftOut(tidied), task: await onDesk(req, { accepted: 'accept', reopened: 'return', cancelled: 'cancel' }[req.body && req.body.to] || 'move',
        async (holder, desk) => transition(getPool(), taskId(req.params.id), req.taskActor, req.body, now, sendMessage, holder, desk,
            desk && req.body && req.body.to === 'accepted' ? await deputy.lookOutside(getPool(), desk, req.taskActor, taskId(req.params.id), typeof req.body.note === 'string' ? req.body.note : '', fetcher) : null)) }); }));
    api.patch('/:id', guard(async (req, res) => {
        const waits = req.body && typeof req.body === 'object' && 'waitingFor' in req.body && await isBlocked(getPool(), taskId(req.params.id));
        const tidied = friendly.tidyTask('assign', req.body, waits);
        req.body = tidied.body;
        const has = field => !!req.body && typeof req.body === 'object' && Object.prototype.hasOwnProperty.call(req.body, field);
        const run = has('waitingOn') ? setWaitingOn : has('routine') ? setRoutine : Object.keys(TEXT_FIELDS).some(has) ? updateText : updateRoles;
        return res.json({ success: true, ...leftOut(tidied), task: await onDesk(req, run === updateRoles ? 'assign' : 'move',
            (holder, desk) => run(getPool(), taskId(req.params.id), req.taskActor, req.body, now, holder, desk)) });
    }));
    api.post('/:id/note', guard(async (req, res) => {
        const holder = await getHolder();
        return res.json({ success: true, task: await addNote(getPool(), taskId(req.params.id), req.taskActor, req.body, now, holder, await getDesk(holder)) });
    }));
    api.post('/:id/pr-url', guard(async (req, res) => res.json({ success: true, task: await addPrUrl(getPool(), taskId(req.params.id),
        req.taskActor, req.body, now, await getHolder()) })));
    api.use((_req, res) => reply(res, 405, 'TASK_METHOD'));
    router.use('/tasks', api);
}

module.exports = { SCHEMA, STATUSES, STALE_MS, ATTACHMENT_MAX_BYTES, ATTACHMENT_UPLOAD_MAX_BYTES, ATTACHMENT_MAX_COUNT,
    attachmentInput, compressAttachment,
    prepare, decideTransition, transitionOptions, present, mount, updateRoles, roleUpdateInput, addPrUrl, compactTask, loadCompact, attachTasks, assignedOf };
