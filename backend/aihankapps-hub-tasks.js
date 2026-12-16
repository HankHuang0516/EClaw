'use strict';

const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');

const TASK_TABLE = 'aihankapps_hub_tasks';
const EVENT_TABLE = 'aihankapps_hub_task_events';
const ATTACHMENT_TABLE = 'aihankapps_hub_task_attachments';
// Pre-#49 index capped every active card at one per Muse. The verify lane is counted separately now:
// the database keeps the one-main-card guarantee, while claim/reopen enforce the one-verify-card cap
// in the transaction (the seat holder is exempt from that cap, which an index cannot know).
const MUSE_INDEX = 'aihankapps_hub_tasks_one_muse';
const MUSE_MAIN_INDEX = 'aihankapps_hub_tasks_one_muse_main';
const CODER_INDEX = 'aihankapps_hub_tasks_one_coder';
const ATTACHMENT_MAX_BYTES = 2 * 1024 * 1024;
const ATTACHMENT_MAX_COUNT = 20;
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
// #103: a card in reviewing waits on the reviewer, not the coder, so it does not occupy the
// coder/claimedBy slot — the coder may claim the next card while review runs. Returning to
// coding re-checks the slot (transition()). blocked still occupies: unblocking must never
// collide with a card claimed in the meantime (trade-off recorded on the PR).
const SLOT = ['claimed', 'coding', 'verifying', 'blocked'];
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
        blocked_from TEXT, blocked_by TEXT, created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    // A constant default fills existing P1 rows without touching their timestamps or event history.
    `ALTER TABLE ${TASK_TABLE} ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT '${DEFAULT_PRIORITY}'
        CHECK (priority IN (${sqlList(PRIORITIES)}))`,
    // #62: a muse may be the designated coder, reviewed by another muse. Widen the old
    // coder='dot' check and add reviewer; both steps are rerun-safe on existing data.
    `ALTER TABLE ${TASK_TABLE} ADD COLUMN IF NOT EXISTS reviewer TEXT
        CHECK (reviewer IS NULL OR reviewer ~ '^muse-[0-9]+$')`,
    `ALTER TABLE ${TASK_TABLE} DROP CONSTRAINT IF EXISTS ${TASK_TABLE}_coder_check`,
    `DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${TASK_TABLE}_coder_roles_check') THEN
            ALTER TABLE ${TASK_TABLE} ADD CONSTRAINT ${TASK_TABLE}_coder_roles_check
                CHECK (coder IS NULL OR coder = 'dot' OR coder ~ '^muse-[0-9]+$');
        END IF;
    END $$`,
    `DROP INDEX IF EXISTS ${MUSE_INDEX}`,
    // #103 narrowed the slot to SLOT (reviewing excluded); drop+recreate so existing databases
    // pick up the new predicate. The new predicate is narrower, so existing rows cannot violate it.
    `DROP INDEX IF EXISTS ${MUSE_MAIN_INDEX}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS ${MUSE_MAIN_INDEX} ON ${TASK_TABLE} (claimed_by)
        WHERE status IN (${sqlList(SLOT)}) AND claimed_by IS NOT NULL AND kind <> 'verify'`,
    `CREATE UNIQUE INDEX IF NOT EXISTS ${CODER_INDEX} ON ${TASK_TABLE} (coder)
        WHERE status = 'coding' AND coder IS NOT NULL`,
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
];

const isMuse = actor => mailbox.MUSE_IDS.includes(actor);
const secretPattern = /(?:\bsk-|\bghp_|\bgithub_pat_|\bwmcp_)[A-Za-z0-9_-]+|\bBearer\s+[A-Za-z0-9._~+\/-]{12,}/i;
const bareEvidenceHash = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
function looksLikeSecret(value) {
    // Explicit credential markers win even if the token that follows looks like a hash.
    return secretPattern.test(value) || (value.match(/[A-Za-z0-9]{32,}/g) || [])
        .some(token => !bareEvidenceHash.test(token));
}
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const taskErrors = new Map(Object.entries({
    TASK_UNAUTHORIZED: 401, TASK_FORBIDDEN: 403, TASK_NOT_FOUND: 404, TASK_METHOD: 405,
    TASK_TAKEN: 409, TASK_LIMIT: 409, CODER_BUSY: 409, TASK_TRANSITION: 409,
    TASK_SHAPE: 400, TASK_SECRET: 400, TASK_TEXT_LIMIT: 400, TASK_MAILBOX_BUSY: 503,
    TASK_ATTACHMENT_TYPE: 400, TASK_ATTACHMENT_SIZE: 413, TASK_ATTACHMENT_LIMIT: 409,
}));
function fail(code, detail) {
    throw Object.assign(new Error(code), { code, status: taskErrors.get(code), detail });
}
// #103: shape errors name the offending fields and the allowed shape, without echoing values.
function shape(body, names) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        fail('TASK_SHAPE', { reason: 'body_must_be_object', actualType: Array.isArray(body) ? 'array' : typeof body,
            allowedFields: names, example: Object.fromEntries(names.map(name => [name, '…'])) });
    }
    const extraFields = Object.keys(body).filter(key => !names.includes(key));
    if (extraFields.length) {
        fail('TASK_SHAPE', { reason: 'extra_fields', extraFields, allowedFields: names,
            example: Object.fromEntries(names.map(name => [name, '…'])) });
    }
}
function allowedTransitions(task) {
    const byStatus = {
        open: ['claimed', 'blocked', 'cancelled'],
        claimed: ['coding', 'awaiting_acceptance', 'blocked', 'cancelled'],
        coding: ['reviewing', 'verifying', 'awaiting_acceptance', 'blocked', 'cancelled'],
        reviewing: ['coding', 'verifying', 'awaiting_acceptance', 'blocked', 'cancelled'],
        verifying: ['awaiting_acceptance', 'blocked', 'cancelled'],
        awaiting_acceptance: ['accepted', 'reopened', 'blocked', 'cancelled'],
        blocked: [task.blocked_from, 'cancelled'].filter(Boolean),
        accepted: [], cancelled: [],
    };
    return byStatus[task.status] || [];
}
// #103: every 409 says where the card is, where it was headed, why it was refused, what is
// missing (with an example shape), who can move it next, and which transitions are allowed.
function transitionDetail(task, to, reason, holder = null, extra = {}) {
    return { currentStatus: task.status, targetStatus: to, reason,
        waitingFor: waitingFor(task, holder), allowedTransitions: allowedTransitions(task), ...extra };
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
function safePrUrl(value) {
    const url = safeText(value, { max: 500 });
    if (url && !/^https:\/\/github\.com\/[a-z\d_.-]+\/[a-z\d_.-]+\/pull\/[1-9]\d*\/?$/i.test(url)) fail('TASK_SHAPE');
    return url;
}
// #62 roles: explicit coder/reviewer fields win; otherwise the requirements first line may say
// 「寫：muse-N｜審：muse-M」 (parenthetical notes after each id are allowed). Unspecified keeps the
// old behaviour: coder resolves to dot at claimed→coding and the assignee reviews.
function parseRoles(requirements) {
    const firstLine = String(requirements || '').split('\n', 1)[0];
    const coder = /(?:^|[｜|])\s*寫：\s*(dot|muse-\d+)/.exec(firstLine);
    const reviewer = /(?:^|[｜|])\s*審：\s*(muse-\d+)/.exec(firstLine);
    return { coder: coder ? coder[1] : undefined, reviewer: reviewer ? reviewer[1] : undefined };
}
function newTask(actor, body, holder = null) {
    if (!['commander', 'console', 'admin'].includes(actor) && actor !== holder) fail('TASK_FORBIDDEN');
    shape(body, ['title', 'requirements', 'acceptance', 'kind', 'repo', 'priority', 'coder', 'reviewer']);
    const priority = body.priority === undefined ? DEFAULT_PRIORITY : body.priority;
    if (!KINDS.includes(body.kind) || !PRIORITIES.includes(priority)) fail('TASK_SHAPE');
    const requirements = safeText(body.requirements, { required: true });
    const parsed = parseRoles(requirements);
    const coder = body.coder === undefined ? parsed.coder : body.coder;
    const reviewer = body.reviewer === undefined ? parsed.reviewer : body.reviewer;
    if (coder !== undefined && coder !== null && coder !== 'dot' && !isMuse(coder)) fail('TASK_SHAPE');
    if (reviewer !== undefined && reviewer !== null && !isMuse(reviewer)) fail('TASK_SHAPE');
    // Roles only make sense on code cards; a muse coder must name a different muse to review,
    // so nobody can review their own work by omission.
    if ((coder || reviewer) && body.kind !== 'code') fail('TASK_SHAPE');
    if (coder && reviewer && coder === reviewer) fail('TASK_SHAPE');
    if (coder && coder !== 'dot' && !reviewer) fail('TASK_SHAPE');
    return {
        title: safeText(body.title, { required: true, max: 512 }),
        requirements,
        acceptance: safeText(body.acceptance, { required: true }),
        kind: body.kind, priority,
        repo: safeText(body.repo, { max: 300 }),
        coder: coder || null, reviewer: reviewer || null,
    };
}
function transitionInput(body) {
    shape(body, ['to', 'note', 'prUrl', 'mergeSha', 'evidence']);
    if (!STATUSES.includes(body.to) && body.to !== 'reopened') {
        fail('TASK_TRANSITION', { reason: 'unknown_status',
            targetStatus: typeof body.to === 'string' && /^[a-z_]{1,30}$/.test(body.to) ? body.to : null,
            allowedTransitions: [...STATUSES, 'reopened'],
            example: { to: 'awaiting_acceptance', evidence: '…' } });
    }
    const note = safeText(body.note, { field: 'note' }), evidence = safeText(body.evidence, { field: 'evidence' }),
        prUrl = safePrUrl(body.prUrl);
    const mergeSha = body.mergeSha == null ? null : body.mergeSha;
    if (mergeSha !== null && (typeof mergeSha !== 'string' || !/^[0-9a-f]{7,40}$/i.test(mergeSha))) fail('TASK_SHAPE');
    return { to: body.to, note, evidence, prUrl, mergeSha };
}

// Decide without side effects; persistence below owns the concurrency and audit trail.
function decideTransition(task, actor, input, holder = null) {
    const { to, note, evidence, prUrl, mergeSha } = input;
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
    const maySupervise = actor === 'commander' || actor === 'admin' || (holder !== null && actor === holder);
    // The seat holder supervises under their own identity — never as commander, whose mailbox quota is Claude's.
    const supervisorSender = actor === 'admin' ? 'hank' : actor;
    const supervisorName = actor === 'admin' ? '管理者' : holder !== null && actor === holder ? '總指揮（' + actor + '）' : '總指揮';
    const next = { ...task, status: to };
    const notice = (fromId, recipient, type, action) => ({ fromId, to: recipient, type, body: action + '（任務 #' + task.id + '）' });
    let message = null;
    let eventNote = note;
    const extraMessages = [];

    if (to === 'cancelled' && maySupervise) {
        if (from === 'cancelled') return { next: task, message: null, unchanged: true };
    } else if (from === 'blocked' && to === task.blocked_from && (maySupervise || actor === task.blocked_by)) {
        // No new evidence here: restoring a blocked state is not a new workflow step.
    } else if (to === 'blocked' && from !== 'blocked' && !TERMINAL.includes(from) && (owner || actor === task.coder) && note) {
        next.blocked_from = from;
        next.blocked_by = actor;
    } else if (from === 'claimed' && to === 'coding' && task.kind === 'code' &&
        (museCoder ? isCoder : owner)) {
        next.coder = coder;
        if (!museCoder) {
            // The mailbox reserves dispatch for commander. Use info under the assignee's actual identity.
            message = { fromId: actor, to: 'dot', type: 'info', body: actor + ' 把程式任務 #' + task.id + ' 交給你，需求在看板' };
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
    } else if (['reviewing', 'verifying'].includes(from) && to === 'awaiting_acceptance' &&
        !(from === 'verifying' && (museCoder ? isCoder : owner))) {
        // #103 (Hank #68): the seat holder may move a reviewing/verifying card straight to
        // awaiting_acceptance with evidence, instead of the 2b coding round-trip. Only the
        // holder (commander/admin keep their existing supervisor reach); a general muse or
        // the reviewer cannot, and the holder may not skip review on their own card.
        if (!maySupervise) {
            fail('TASK_FORBIDDEN', transitionDetail(task, to, 'holder_only', holder,
                { whoCanTransition: holder || 'commander' }));
        }
        if (actor === coder || actor === task.claimed_by) {
            fail('TASK_FORBIDDEN', transitionDetail(task, to, 'holder_is_coder_or_owner', holder,
                { whoCanTransition: holder && holder !== actor ? holder : 'commander' }));
        }
        if (!evidence) {
            fail('TASK_TRANSITION', transitionDetail(task, to, 'missing_fields', holder,
                { missingFields: ['evidence'], example: { to: 'awaiting_acceptance', evidence: '…' } }));
        }
        next.evidence = evidence;
        eventNote = (note ? note + '\n' : '') + '證據：' + evidence;
        if (task.claimed_by) {
            message = notice(supervisorSender, task.claimed_by, 'info', supervisorName + '已把任務轉等驗收');
            if (holder && actor === holder) extraMessages.push(notice(actor, 'commander', 'info', '任務已轉等驗收'));
        }
    } else if (from === 'coding' && to === 'reviewing' && isCoder && prUrl) {
        next.pr_urls = [...new Set([...(task.pr_urls || []), prUrl])];
        if (reviewer && reviewer !== actor) message = roleNotice(actor, reviewer, '程式已送審');
    } else if (from === 'reviewing' && to === 'coding' && isReviewer && note) {
        message = roleNotice(actor, coder, '審查退回，原因請看任務紀錄');
    } else if (from === 'reviewing' && to === 'verifying' && isReviewer && mergeSha) {
        next.merge_sha = mergeSha;
    } else if (from === 'verifying' && to === 'awaiting_acceptance' && evidence &&
        (museCoder ? isCoder : owner)) {
        next.evidence = evidence;
        message = notice(actor, 'commander', 'done', '驗證證據已附在看板，請驗收');
        if (holder && holder !== actor) extraMessages.push(notice(actor, holder, 'info', '驗證證據已附在看板，請驗收'));
    } else if (from === 'claimed' && to === 'awaiting_acceptance' && owner && !museCoder && evidence) {
        next.evidence = evidence;
        message = notice(actor, 'commander', 'done', '驗證證據已附在看板，請驗收');
        // The seat holder is asked to accept too (unless they submitted it themself).
        if (holder && holder !== actor) extraMessages.push(notice(actor, holder, 'info', '驗證證據已附在看板，請驗收')); // muse->muse mail cannot use 'done' (A)
    } else if (from === 'awaiting_acceptance' && to === 'accepted' && maySupervise) {
        if (actor === task.claimed_by || actor === coder) fail('TASK_FORBIDDEN'); // nobody accepts their own card, holder included
        message = notice(supervisorSender, task.claimed_by, 'info', supervisorName + '已驗收結案');
    } else if (from === 'awaiting_acceptance' && to === 'reopened' && maySupervise && note) {
        if (actor === task.claimed_by || actor === coder) fail('TASK_FORBIDDEN');
        next.status = 'claimed';
        message = notice(supervisorSender, task.claimed_by, 'info', supervisorName + '驗收退回，原因請看任務紀錄');
    } else {
        // #103: name the missing field when the move itself is a known one, instead of a bare 409.
        const required = {
            'reviewing>coding': 'note', 'reviewing>verifying': 'mergeSha',
            'claimed>awaiting_acceptance': 'evidence', 'verifying>awaiting_acceptance': 'evidence',
            'awaiting_acceptance>reopened': 'note',
            'coding>reviewing': isCoder || actor === 'dot' ? 'prUrl' : 'note',
            'coding>verifying': 'note', 'coding>awaiting_acceptance': 'note',
        }[from + '>' + to] || (to === 'blocked' && !TERMINAL.includes(from) ? 'note' : null);
        const values = { note, evidence, prUrl, mergeSha };
        if (required && !values[required]) {
            fail('TASK_TRANSITION', transitionDetail(task, to, 'missing_fields', holder,
                { missingFields: [required], example: { to, [required]: '…' } }));
        }
        fail('TASK_TRANSITION', transitionDetail(task, to, 'transition_not_allowed', holder));
    }
    if (next.status !== 'blocked') {
        next.blocked_from = null;
        next.blocked_by = null;
    }
    return { next, message, eventNote, messages: message ? [message, ...extraMessages] : extraMessages };
}

function isoMs(date) { return date == null ? null : new Date(date).getTime(); }
function waitingFor(task, holder = null) {
    if (TERMINAL.includes(task.status)) return null;
    const museCoder = task.coder && task.coder !== 'dot' ? task.coder : null;
    if (task.status === 'open') return museCoder || 'muse';
    if (task.status === 'awaiting_acceptance') return holder || 'commander';
    if (task.status === 'coding') return task.coder;
    if (task.status === 'reviewing') return task.reviewer || task.claimed_by;
    if (task.status === 'claimed' || task.status === 'verifying') return museCoder || task.claimed_by;
    if (task.status === 'blocked') return task.blocked_by;
    return task.claimed_by;
}
function present(task, now, holder = null) {
    const lastEventAt = isoMs(task.last_event_at ?? task.updated_at);
    return {
        id: Number(task.id), title: task.title, requirements: task.requirements, acceptance: task.acceptance,
        kind: task.kind, repo: task.repo, status: task.status, priority: task.priority, claimedBy: task.claimed_by, coder: task.coder, reviewer: task.reviewer ?? null,
        prUrls: task.pr_urls, mergeSha: task.merge_sha, evidence: task.evidence,
        createdBy: task.created_by, createdAt: isoMs(task.created_at), updatedAt: isoMs(task.updated_at),
        lastEventAt, stale: !TERMINAL.includes(task.status) && lastEventAt !== null && now - lastEventAt > STALE_MS,
        waitingFor: waitingFor(task, holder),
        waitingLabel: task.status === 'awaiting_acceptance' ? (holder ? '總指揮 Muse ' + holder.replace('muse-', '') + ' 號' : '總指揮') : null,
        blockedFrom: task.blocked_from, blockedBy: task.blocked_by,
        blockedReason: task.blocked_reason ?? null,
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
        if (error.constraint === CODER_INDEX) {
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

async function create(pool, actor, body, now, holder = null) {
    const input = newTask(actor, body, holder);
    await prepare(pool);
    return transaction(pool, async client => {
        const task = (await client.query(`INSERT INTO ${TASK_TABLE} (title, requirements, acceptance, kind, repo, status, created_by, priority, coder, reviewer)
            VALUES ($1, $2, $3, $4, $5, 'open', $6, $7, $8, $9) RETURNING *`,
        [input.title, input.requirements, input.acceptance, input.kind, input.repo, actor, input.priority,
            input.coder, input.reviewer])).rows[0];
        task.last_event_at = await record(client, task.id, actor, null, 'open', null);
        return present(task, now(), holder);
    });
}

// One main card plus one verify card per Muse (#49 gap 2); the seat holder is exempt from the
// verify cap. The advisory lock serializes one Muse's claims/reopens so the count cannot race.
async function assertSlot(client, actor, kind, holder, excludeId = null) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['aihankapps-hub-task-slot:' + actor]);
    if (kind === 'verify' && actor === holder) return;
    // #62: being the designated coder counts as that muse's one card; being reviewer does not.
    // #103: reviewing does not occupy the slot either (SLOT); claimed/coding/verifying/blocked do.
    const rows = (await client.query(`SELECT id, title, kind, status FROM ${TASK_TABLE}
        WHERE (claimed_by = $1 OR coder = $1) AND status IN (${sqlList(SLOT)}) AND ($2::bigint IS NULL OR id <> $2)`,
    [actor, excludeId])).rows;
    const occupying = rows.filter(row => (row.kind === 'verify') === (kind === 'verify'));
    if (occupying.length) {
        fail('TASK_LIMIT', { reason: 'slot_occupied', actor, kind,
            occupyingTasks: occupying.map(row => ({ id: Number(row.id), title: row.title, status: row.status })) });
    }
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
        if (open.coder && open.coder !== 'dot' && open.coder !== actor) {
            fail('TASK_FORBIDDEN', transitionDetail(open, 'claimed', 'designated_coder_only', holder,
                { whoCanTransition: open.coder }));
        }
        await assertSlot(client, actor, open.kind, holder);
        // The conditional UPDATE is the claim. PostgreSQL rechecks the predicate after acquiring the row lock.
        const task = (await client.query(`UPDATE ${TASK_TABLE} SET status = 'claimed', claimed_by = $2, updated_at = clock_timestamp()
            WHERE id = $1 AND status = 'open' RETURNING *`, [id, actor])).rows[0];
        if (!task) fail('TASK_TAKEN', { currentStatus: open.status, targetStatus: 'claimed', reason: 'already_claimed' });
        task.last_event_at = await record(client, task.id, actor, 'open', 'claimed', null);
        return present(task, now(), holder);
    }).catch(constraintError);
}

async function transition(pool, id, actor, body, now, sendMessage = mailbox.sendMessage, holder = null) {
    const input = transitionInput(body);
    if (actor === 'duet-ro') fail('TASK_TRANSITION');
    await prepare(pool);
    if (sendMessage === mailbox.sendMessage) await mailbox.prepare(pool);
    return transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        const { next, messages, unchanged, eventNote } = decideTransition(task, actor, input, holder);
        if (unchanged) return present(task, now(), holder);
        // Entering a slot status from outside it (reopen from awaiting, return from reviewing
        // to coding) re-checks the per-Muse caps; reviewing itself holds no slot (#103).
        if (SLOT.includes(next.status) && !SLOT.includes(task.status) && next.claimed_by) {
            await assertSlot(client, next.claimed_by, task.kind, holder, id);
            if (next.coder && next.coder !== 'dot' && next.coder !== next.claimed_by) {
                await assertSlot(client, next.coder, task.kind, holder, id);
            }
        }
        const updated = (await client.query(`UPDATE ${TASK_TABLE} SET status = $2, coder = $3, pr_urls = $4,
            merge_sha = $5, evidence = $6, blocked_from = $7, blocked_by = $8, reviewer = $9, updated_at = clock_timestamp()
            WHERE id = $1 RETURNING *`, [id, next.status, next.coder, next.pr_urls, next.merge_sha, next.evidence,
            next.blocked_from, next.blocked_by, next.reviewer ?? null])).rows[0];
        updated.last_event_at = await record(client, id, actor, task.status, next.status, eventNote ?? input.note);
        if (updated.status === 'blocked') updated.blocked_reason = input.note;
        for (const message of messages) {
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
        return present(updated, now(), holder);
    }).catch(constraintError);
}


// #92 role sync: the seat holder (and the existing commander/console/admin identities) may reassign
// coder/reviewer on a live card. waitingFor is derived in present(), so updating the fields is enough
// for it to follow the status (open→coder, reviewing→reviewer, awaiting→holder). A muse coder taking
// over a claimed card also becomes claimed_by, so the new coder can note/transition and the old coder
// loses both rights at once; on an open card claimed_by stays null and the new coder claims normally.
function roleUpdateInput(task, actor, body, holder = null) {
    if (!['commander', 'console', 'admin'].includes(actor) && actor !== holder) fail('TASK_FORBIDDEN');
    shape(body, ['coder', 'reviewer', 'reason']);
    if (body.coder === undefined && body.reviewer === undefined) fail('TASK_SHAPE');
    if (TERMINAL.includes(task.status)) {
        fail('TASK_TRANSITION', transitionDetail(task, task.status, 'terminal_task', holder));
    }
    const coder = body.coder === undefined ? task.coder : body.coder;
    const reviewer = body.reviewer === undefined ? (task.reviewer ?? null) : body.reviewer;
    if (coder !== null && coder !== 'dot' && !isMuse(coder)) fail('TASK_SHAPE');
    if (reviewer !== null && !isMuse(reviewer)) fail('TASK_SHAPE');
    if ((coder || reviewer) && task.kind !== 'code') fail('TASK_SHAPE');
    if (coder && reviewer && coder === reviewer) fail('TASK_SHAPE');
    if (coder && coder !== 'dot' && !reviewer) fail('TASK_SHAPE');
    return { coder, reviewer, reason: safeText(body.reason) };
}

async function updateRoles(pool, id, actor, body, now, holder = null) {
    await prepare(pool);
    return transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        const input = roleUpdateInput(task, actor, body, holder);
        if (input.coder === task.coder && input.reviewer === (task.reviewer ?? null)) {
            return present(task, now(), holder);
        }
        let claimedBy = task.claimed_by;
        if (task.status !== 'open' && input.coder && input.coder !== 'dot' && claimedBy !== input.coder) {
            // Only a SLOT card occupies the new coder's slot; reviewing/awaiting_acceptance hand
            // claimedBy over without the TASK_LIMIT check (#92, #103).
            if (SLOT.includes(task.status)) await assertSlot(client, input.coder, task.kind, holder, id);
            claimedBy = input.coder;
        }
        // blocked_by follows the handover when it pointed at the old owner — the old claimed_by
        // (dot-coded cards are blocked by their assignee, not by coder='dot') or the old coder —
        // so waitingFor and unblock rights move to the new coder together.
        const blockedBy = task.blocked_by &&
            (task.blocked_by === task.claimed_by || task.blocked_by === task.coder) &&
            claimedBy !== task.blocked_by
            ? claimedBy : task.blocked_by;
        const updated = (await client.query(`UPDATE ${TASK_TABLE} SET coder = $2, reviewer = $3, claimed_by = $4,
            blocked_by = $5, updated_at = clock_timestamp() WHERE id = $1 RETURNING *`,
        [id, input.coder, input.reviewer, claimedBy, blockedBy])).rows[0];
        const note = '欄位同步 coder: ' + (task.coder || '無') + '→' + (input.coder || '無') +
            ' reviewer: ' + (task.reviewer || '無') + '→' + (input.reviewer || '無') +
            (input.reason ? ' 原因：' + input.reason : '');
        updated.last_event_at = await record(client, id, actor, task.status, task.status, note);
        return present(updated, now(), holder);
    }).catch(constraintError);
}

const BLOCKED_REASON = `CASE WHEN t.status = 'blocked' THEN (
    SELECT note FROM ${EVENT_TABLE} WHERE task_id = t.id AND to_status = 'blocked'
        AND from_status IS DISTINCT FROM to_status ORDER BY id DESC LIMIT 1
) END AS blocked_reason`;

async function addNote(pool, id, actor, body, now, holder = null) {
    // Deny identities that can never write a note without reading task data.
    if (!isMuse(actor) && !['dot', 'commander', 'admin'].includes(actor)) fail('TASK_FORBIDDEN');
    await prepare(pool);
    return transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        if (!['commander', 'admin'].includes(actor) && actor !== holder &&
            !(isMuse(actor) && task.claimed_by === actor) &&
            actor !== task.coder && actor !== task.reviewer) fail('TASK_FORBIDDEN');
        if (TERMINAL.includes(task.status)) {
            fail('TASK_TRANSITION', transitionDetail(task, task.status, 'terminal_task', holder));
        }
        shape(body, ['note']);
        const note = safeText(body.note, { required: true });
        const at = await record(client, id, actor, task.status, task.status, note);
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
function attachmentInput(filenameValue, mime, data) {
    const filename = safeText(filenameValue, { required: true, max: 255 });
    if (/[/\\]/.test(filename) || filename === '.' || filename === '..') fail('TASK_SHAPE');
    if (typeof mime !== 'string' || !ATTACHMENT_TYPES[mime]) fail('TASK_ATTACHMENT_TYPE');
    const dot = filename.lastIndexOf('.');
    const extension = dot < 0 ? '' : filename.slice(dot).toLowerCase();
    if (!ATTACHMENT_TYPES[mime].includes(extension)) fail('TASK_ATTACHMENT_TYPE');
    if (!Buffer.isBuffer(data) || !data.length) fail('TASK_SHAPE');
    if (data.length > ATTACHMENT_MAX_BYTES) fail('TASK_ATTACHMENT_SIZE');
    // The declared mime and extension are not trusted: HTML renamed to .png dies here.
    if (!isImageBytes(mime, data)) fail('TASK_ATTACHMENT_TYPE');
    return { filename, mime, data };
}

async function addAttachment(pool, id, actor, upload, now, holder = null) {
    if (!isMuse(actor) && !['dot', 'commander', 'admin'].includes(actor)) fail('TASK_FORBIDDEN');
    await prepare(pool);
    return transaction(pool, async client => {
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!task) fail('TASK_NOT_FOUND');
        if (!['commander', 'admin'].includes(actor) && actor !== holder &&
            !(isMuse(actor) && task.claimed_by === actor) &&
            actor !== task.coder && actor !== task.reviewer) fail('TASK_FORBIDDEN');
        if (TERMINAL.includes(task.status)) {
            fail('TASK_TRANSITION', transitionDetail(task, task.status, 'terminal_task', holder));
        }
        const input = attachmentInput(upload.filename, upload.mime, upload.data);
        const count = (await client.query(`SELECT COUNT(*)::int AS n FROM ${ATTACHMENT_TABLE} WHERE task_id = $1`, [id])).rows[0].n;
        if (count >= ATTACHMENT_MAX_COUNT) {
            fail('TASK_ATTACHMENT_LIMIT', { reason: 'attachment_limit', limit: ATTACHMENT_MAX_COUNT, current: count });
        }
        const row = (await client.query(`INSERT INTO ${ATTACHMENT_TABLE} (task_id, filename, mime, size, data, uploaded_by)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id, task_id, filename, mime, size, uploaded_by, created_at`,
        [id, input.filename, input.mime, input.data.length, input.data, actor])).rows[0];
        return presentAttachment(row);
    });
}

async function listAttachments(pool, id) {
    await prepare(pool);
    const task = (await pool.query(`SELECT 1 FROM ${TASK_TABLE} WHERE id = $1`, [id])).rows[0];
    if (!task) fail('TASK_NOT_FOUND');
    const rows = (await pool.query(`SELECT id, task_id, filename, mime, size, uploaded_by, created_at
        FROM ${ATTACHMENT_TABLE} WHERE task_id = $1 ORDER BY id`, [id])).rows;
    return rows.map(presentAttachment);
}

async function getAttachment(pool, id, attachmentId) {
    await prepare(pool);
    const row = (await pool.query(`SELECT id, task_id, filename, mime, size, data, uploaded_by, created_at
        FROM ${ATTACHMENT_TABLE} WHERE task_id = $1 AND id = $2`, [id, attachmentId])).rows[0];
    if (!row) fail('TASK_NOT_FOUND');
    return { ...presentAttachment(row), data: Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data) };
}

const READ_BASE = `SELECT t.*, (SELECT at FROM ${EVENT_TABLE} WHERE task_id = t.id ORDER BY id DESC LIMIT 1) AS last_event_at,
    ${BLOCKED_REASON}`;
async function list(pool, actor, query, now, holder = null) {
    const { status, mine } = query;
    if ((status !== undefined && status !== '' && !STATUSES.includes(status)) ||
        (mine !== undefined && mine !== '' && mine !== '1')) fail('TASK_SHAPE');
    await prepare(pool);
    const result = await pool.query(`${READ_BASE} FROM ${TASK_TABLE} t
        WHERE ($1::text IS NULL OR t.status = $1)
        AND ($2::text IS NULL OR $2 IN (t.claimed_by, t.coder, t.reviewer, t.created_by))
        ORDER BY CASE t.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END,
            t.updated_at DESC, t.id DESC`, [status || null, mine === '1' ? actor : null]);
    const time = now();
    return result.rows.map(task => present(task, time, holder));
}

async function detail(pool, id, now, holder = null) {
    await prepare(pool);
    const task = (await pool.query(`${READ_BASE},
        (SELECT COALESCE(json_agg(e ORDER BY e.id), '[]'::json) FROM ${EVENT_TABLE} e WHERE e.task_id = t.id) AS events
        FROM ${TASK_TABLE} t WHERE t.id = $1`, [id])).rows[0];
    if (!task) fail('TASK_NOT_FOUND');
    return { task: present(task, now(), holder), events: task.events.map(presentEvent),
        attachments: await listAttachments(pool, id) };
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

function mount(router, { getPool, secret, isAdmin, isReady = () => true, version, disabled, now = Date.now,
    sendMessage, getHolder = async () => null, log = console } = {}) {
    const api = express.Router();
    const parseJson = express.json({ limit: '120kb' });
    // Raw image bytes only: the global JSON parser in backend/index.js skips non-JSON bodies,
    // so screenshots reach this parser instead of dying at its 100 kb limit.
    const parseAttachmentRaw = express.raw({ type: Object.keys(ATTACHMENT_TYPES), limit: '2mb' });
    const reply = (res, status, error, detail) => res.status(status).json(
        { success: false, error, ...(detail ? { detail } : {}) });
    const guard = work => async (req, res, next) => {
        try { return await work(req, res, next); }
        catch (error) {
            if (taskErrors.has(error.code) && error.status === taskErrors.get(error.code)) return reply(res, error.status, error.code, error.detail);
            // Exception messages and DB detail can contain user text. Never print them or reflect input.
            log.error('[AiHankAppsHub] task board request failed');
            return reply(res, 503, 'TASK_UNAVAILABLE');
        }
    };
    api.use(guard(async (req, res, next) => {
        const header = req.get('authorization');
        const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
        const actor = match && mailbox.identify(secret, match[1], { version, disabled });
        if (actor) req.taskActor = actor;
        else if (await isAdmin?.(req)) req.taskActor = 'admin';
        else fail('TASK_UNAUTHORIZED');
        if (!isReady()) return reply(res, 503, 'TASK_UNAVAILABLE');
        return next();
    }));
    api.use((req, res, next) => {
        const attachment = req.method === 'POST' && /^\/\d+\/attachments$/.test(req.path);
        return (attachment ? parseAttachmentRaw : parseJson)(req, res, error => {
            if (error) {
                const tooLarge = error.type === 'entity.too.large';
                return reply(res, tooLarge ? 413 : 400, tooLarge && attachment ? 'TASK_ATTACHMENT_SIZE' : 'TASK_SHAPE');
            }
            return next();
        });
    });
    api.get('/', guard(async (req, res) => res.json({ success: true, me: req.taskActor === 'admin' ? 'hank' : req.taskActor, tasks: await list(getPool(), req.taskActor, req.query, now, await getHolder()) })));
    api.get('/:id', guard(async (req, res) => res.json({ success: true, ...await detail(getPool(), taskId(req.params.id), now, await getHolder()) })));
    api.get('/:id/events/:eventId', guard(async (req, res) => res.json({ success: true,
        event: await getEvent(getPool(), taskId(req.params.id), taskId(req.params.eventId)) })));
    api.post('/', guard(async (req, res) => res.status(201).json({ success: true, task: await create(getPool(), req.taskActor, req.body, now, await getHolder()) })));
    api.post('/:id/claim', guard(async (req, res) => res.json({ success: true, task: await claim(getPool(), taskId(req.params.id), req.taskActor, now, await getHolder()) })));
    api.post('/:id/attachments', guard(async (req, res) => res.status(201).json({ success: true,
        attachment: await addAttachment(getPool(), taskId(req.params.id), req.taskActor, {
            filename: req.query.filename,
            mime: String(req.get('content-type') || '').split(';')[0].trim().toLowerCase(),
            data: req.body,
        }, now, await getHolder()) })));
    api.get('/:id/attachments', guard(async (req, res) => res.json({ success: true,
        attachments: await listAttachments(getPool(), taskId(req.params.id)) })));
    api.get('/:id/attachments/:attachmentId', guard(async (req, res) => {
        const attachment = await getAttachment(getPool(), taskId(req.params.id), taskId(req.params.attachmentId));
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
    api.post('/:id/transition', guard(async (req, res) => res.json({ success: true, task: await transition(getPool(), taskId(req.params.id), req.taskActor,
        req.body, now, sendMessage, await getHolder()) })));
    api.patch('/:id', guard(async (req, res) => res.json({ success: true, task: await updateRoles(getPool(), taskId(req.params.id),
        req.taskActor, req.body, now, await getHolder()) })));
    api.post('/:id/note', guard(async (req, res) => res.json({ success: true, task: await addNote(getPool(), taskId(req.params.id),
        req.taskActor, req.body, now, await getHolder()) })));
    api.use((_req, res) => reply(res, 405, 'TASK_METHOD'));
    router.use('/tasks', api);
}

module.exports = { SCHEMA, STATUSES, SLOT, STALE_MS, ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_COUNT,
    prepare, decideTransition, present, mount, updateRoles, roleUpdateInput, compactTask, loadCompact, attachTasks, assignedOf };
