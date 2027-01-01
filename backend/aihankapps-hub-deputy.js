'use strict';

// 副指揮 (2026-12-28, Hank chose 「先試 3 天」): while a roster is set and not expired, the Muses on it may create and
// reassign cards, accept or return finished ones and send muse.send, next to the one seat holder. Everything else the
// seat may do stays with the holder. With no roster (never set, cleared, or past its end time) nothing here applies and the
// board behaves exactly as it did with one holder: no locks, no extra checks, no records.
//
// While the trial is on, every supervising step on a card (holder or deputy) goes through begin()/finish():
//   1. one person per card: the step takes the card's lock by itself (one row per card, the primary key decides who won);
//      others get 409 with who has it and until when. 10 minutes without a step releases it.
//   2. nobody acts on old news: the server knows the last event each person was shown; if the card moved since, 409 + the new events.
//   3. a deputy gives a one-line reason; the holder's existing calls still pass and are recorded as 「沒寫理由」.
//   4. accepting needs what the hub can check by itself (evidence, screenshots, attachment links, merge recorded).
//   5. one append-only record per step, refused ones included, chained by the previous step on the same card.
//   6. (2026-12-29) a card handed in for acceptance is kept for one deputy for 5 minutes, then it is the holder's as before.
//   7. (2026-12-29) 社群副指揮: one more person who only checks 社群 cards. Not a deputy anywhere else, so every other gate refuses
//      them by default.
// New tables and nullable columns only; an older version of the server runs on the same database unchanged.

const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const review = require('./aihankapps-hub-desk-review');
const flow = require('./aihankapps-hub-desk-flow');
const social = require('./aihankapps-hub-desk-social');
const { look } = require('./aihankapps-hub-desk-checks');

const ROSTER_TABLE = 'aihankapps_hub_commander_deputies';
const LOCK_TABLE = 'aihankapps_hub_commander_desk_locks';
const VIEW_TABLE = 'aihankapps_hub_commander_desk_views';
const ACTION_TABLE = 'aihankapps_hub_commander_desk_actions';
const SNOOZE_TABLE = 'aihankapps_hub_commander_desk_snoozes';
const TASK_TABLE = 'aihankapps_hub_tasks';
const EVENT_TABLE = 'aihankapps_hub_task_events';
const ATTACHMENT_TABLE = 'aihankapps_hub_task_attachments';

const MINUTE = 60000;
const LOCK_MS = 10 * MINUTE;
const OFFER_MS = 5 * MINUTE; // a finished card is kept this long for the deputy it was given to
const REST_MS = 60 * MINUTE; // a card somebody just handled stays out of the work list this long, unless it moved
const MAX_DEPUTIES = 3; // with the holder, four people at most
const MIN_WEEKLY_PCT = 20; // a deputy at or below this weekly allowance gets no more cards from the work list ...
const MIN_EXTRA = 1_000_000_000; // ... unless this much extra allowance is left (the same line as for the seat itself)
const AUDITS_A_DAY = 10;
const DAY = 24 * 60 * MINUTE, TAIPEI = 8 * 60 * MINUTE;
const dayStart = at => Math.floor((at + TAIPEI) / DAY) * DAY - TAIPEI;
const MAX_DAYS = 14, MAX_SNOOZE_DAYS = 31, MAX_SNOOZE_CARDS = 50;
const SHIFT = [8, 22]; // the hours (Taipei) deputies are on: outside them a finished card goes straight to the holder
const hourOf = at => Math.floor((at + TAIPEI) % DAY / (60 * MINUTE));
const REASON_MAX = 300;
const REASON_MIN = 4;
const WAIT_BEFORE = { blocked: 30 * MINUTE, open: 20 * MINUTE, idle: 60 * MINUTE };

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${ROSTER_TABLE} (
        id INT PRIMARY KEY CHECK (id = 1), muses TEXT[] NOT NULL, started_at TIMESTAMPTZ, expires_at TIMESTAMPTZ,
        set_by TEXT NOT NULL, set_at TIMESTAMPTZ NOT NULL, note TEXT)`,
    `CREATE TABLE IF NOT EXISTS ${LOCK_TABLE} (
        task_id BIGINT PRIMARY KEY, lock_id BIGSERIAL NOT NULL, actor TEXT NOT NULL, acted BOOLEAN NOT NULL DEFAULT FALSE,
        acquired_at TIMESTAMPTZ NOT NULL, last_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${VIEW_TABLE} (
        actor TEXT NOT NULL, task_id BIGINT NOT NULL, event_id BIGINT NOT NULL, at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (actor, task_id))`,
    `CREATE TABLE IF NOT EXISTS ${ACTION_TABLE} (
        id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL, actor TEXT NOT NULL, role TEXT NOT NULL, action TEXT NOT NULL,
        task_id BIGINT, lock_id BIGINT, seen_event BIGINT, latest_event BIGINT, basis TEXT, reason TEXT, prev_id BIGINT,
        result TEXT NOT NULL CHECK (result IN ('ok', 'refused')), code TEXT, detail JSONB, event_id BIGINT, command_id BIGINT,
        spent_ms BIGINT)`,
    // 2026-12-29. days = run this many days from the first thing a deputy really did (first_act_at).
    `ALTER TABLE ${ROSTER_TABLE} ADD COLUMN IF NOT EXISTS community TEXT, ADD COLUMN IF NOT EXISTS community_backup TEXT,
        ADD COLUMN IF NOT EXISTS days INT, ADD COLUMN IF NOT EXISTS first_act_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS shift_from INT, ADD COLUMN IF NOT EXISTS shift_to INT`,
    `ALTER TABLE ${LOCK_TABLE} ADD COLUMN IF NOT EXISTS offered_at TIMESTAMPTZ`,
    `CREATE TABLE IF NOT EXISTS ${SNOOZE_TABLE} (
        task_id BIGINT PRIMARY KEY, until TIMESTAMPTZ NOT NULL, event_id BIGINT NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_desk_actions_task ON ${ACTION_TABLE} (task_id, id DESC)`,
    `CREATE INDEX IF NOT EXISTS aihankapps_hub_desk_actions_at ON ${ACTION_TABLE} (at)`,
    `CREATE OR REPLACE FUNCTION aihankapps_hub_preserve_desk_actions() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Desk actions are append-only'; END;
    $$`,
    `DROP TRIGGER IF EXISTS aihankapps_hub_preserve_desk_actions ON ${ACTION_TABLE}`,
    `CREATE TRIGGER aihankapps_hub_preserve_desk_actions BEFORE UPDATE OR DELETE OR TRUNCATE ON ${ACTION_TABLE}
        FOR EACH STATEMENT EXECUTE FUNCTION aihankapps_hub_preserve_desk_actions()`,
];

const ERRORS = { DESK_UNAUTHORIZED: 401, DESK_FORBIDDEN: 403, DESK_NOT_FOUND: 404, DESK_SHAPE: 400, DESK_REASON: 400,
    DESK_BUSY: 409, DESK_STALE: 409, DESK_CHECKS: 409, DESK_OFF: 409, DESK_INELIGIBLE: 409 };
function stop(code, detail) {
    throw Object.assign(new Error(code), { code, status: ERRORS[code], detail, desk: true });
}
const isMuse = actor => mailbox.MUSE_IDS.includes(actor);
const msOf = value => (value == null ? null : new Date(value).getTime());
const numberOf = value => (value == null ? null : Number(value));
const minutes = ms => Math.max(1, Math.ceil(ms / MINUTE));
const nameOf = actor => (isMuse(actor) ? 'Muse ' + actor.slice(5) + ' 號' : actor === 'admin' ? '管理者' : actor === 'commander' ? 'Mac 總指揮' : String(actor));

async function transaction(pool, work) {
    const client = await pool.connect();
    let broken;
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { broken = rollbackError; }
        throw error;
    } finally { client.release(broken); }
}
const preparations = new WeakMap();
function prepare(pool) {
    if (!pool) return Promise.reject(new Error('POOL_UNAVAILABLE'));
    if (!preparations.has(pool)) {
        const promise = transaction(pool, async client => {
            await client.query('SELECT pg_advisory_xact_lock(29424733)');
            for (const sql of SCHEMA) await client.query(sql);
        }).catch(error => { preparations.delete(pool); throw error; });
        preparations.set(pool, promise);
    }
    return preparations.get(pool);
}

// ---- who may supervise right now ----------------------------------------------------------------------------------
// null = the trial is off (or cannot be read): one holder, exactly as before.
async function current(pool, holder, now = Date.now, usageOf = null) {
    try {
        await prepare(pool);
        const row = (await pool.query(`SELECT * FROM ${ROSTER_TABLE} WHERE id = 1`)).rows[0];
        if (!row || !row.muses.length || !row.expires_at || msOf(row.expires_at) <= now()) return null;
        const other = muse => (muse && muse !== holder ? muse : null);
        return { holder: holder || null, deputies: row.muses.filter(muse => muse !== holder), until: msOf(row.expires_at),
            community: other(row.community), communityBackup: other(row.community_backup), days: row.days ?? null, firstActAt: msOf(row.first_act_at),
            shift: [row.shift_from ?? SHIFT[0], row.shift_to ?? SHIFT[1]], startedAt: msOf(row.started_at), usageOf, now };
    } catch (_) { return null; }
}
function roleOf(desk, actor) {
    if (!desk) return null;
    if (actor === 'commander' || actor === 'admin') return actor;
    if (desk.holder !== null && actor === desk.holder) return 'holder';
    return desk.deputies.includes(actor) ? 'deputy' : [desk.community, desk.communityBackup].includes(actor) ? 'community' : null;
}
const isCommunity = (desk, actor) => roleOf(desk, actor) === 'community';
const onDuty = desk => { const hour = hourOf(desk.now()); return hour >= desk.shift[0] && hour < desk.shift[1]; };
// Weekly allowance used up is fine while enough extra is left; an unreadable allowance never stops anybody.
const spentOut = usage => !!usage && usage.leftPct <= MIN_WEEKLY_PCT && !(usage.extraLeft >= MIN_EXTRA);
const isDeputy = (desk, actor) => roleOf(desk, actor) === 'deputy';
const people = desk => [desk.holder, ...desk.deputies, desk.community, desk.communityBackup].filter(Boolean);
// `muses` stays the full deputies only: the executor lets exactly these send messages.
const presentDesk = desk => ({ active: !!desk, muses: desk ? desk.deputies : [], until: desk ? desk.until : null,
    ...(desk ? { community: desk.community, communityBackup: desk.communityBackup, days: desk.days, firstActAt: desk.firstActAt, shift: desk.shift } : {}) });

async function setRoster(pool, actor, body, { holder = null, now = Date.now, disabled = mailbox.disabledOf(), handbook = async () => null } = {}) {
    if (!['commander', 'admin'].includes(actor)) stop('DESK_FORBIDDEN', { hint: '副指揮名單只有 Mac 總指揮和管理者能設定。' });
    const names = ['muses', 'until', 'days', 'firstActAt', 'community', 'communityBackup', 'shift', 'note'];
    const example = { muses: ['muse-33', 'muse-34'], community: 'muse-7', communityBackup: 'muse-1', days: 3, shift: [8, 22], note: '從副手第一次動手起算 3 天' };
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !names.includes(key))) stop('DESK_SHAPE', { allowedFields: names, example });
    const { muses } = body, community = body.community ?? null, backup = body.communityBackup ?? null, shift = body.shift ?? SHIFT, days = body.days ?? null;
    if (!Array.isArray(muses) || muses.length > MAX_DEPUTIES || new Set(muses).size !== muses.length || !muses.every(isMuse)) {
        stop('DESK_SHAPE', { field: 'muses', max: MAX_DEPUTIES, hint: '副指揮最多 ' + MAX_DEPUTIES + ' 位，加上總指揮一共 ' + (MAX_DEPUTIES + 1) + ' 位。', example });
    }
    if ([community, backup].some(muse => muse !== null && !isMuse(muse)) || (backup && !community) || new Set([...muses, community, backup].filter(Boolean)).size !== [...muses, community, backup].filter(Boolean).length) {
        stop('DESK_SHAPE', { field: 'community', hint: '社群副指揮和他的替補各寫一位，不能跟副指揮重複。', example });
    }
    if (muses.length + (community ? 1 : 0) > MAX_DEPUTIES) stop('DESK_SHAPE', { field: 'community', max: MAX_DEPUTIES, hint: '副指揮加社群副指揮最多 ' + MAX_DEPUTIES + ' 位，加上總指揮一共 ' + (MAX_DEPUTIES + 1) + ' 位。', example });
    if (!Array.isArray(shift) || shift.length !== 2 || !shift.every(Number.isInteger) || shift[0] < 0 || shift[1] > 24 || shift[0] >= shift[1]) stop('DESK_SHAPE', { field: 'shift', hint: '值勤時間寫 [開始, 結束] 兩個整點。', example });
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > MAX_DAYS || body.until !== undefined)) stop('DESK_SHAPE', { field: 'days', hint: 'days 寫 1 到 ' + MAX_DAYS + '，從副手第一次動手起算；寫了 days 就不要寫 until。', example });
    // The day the count began can be set by hand (a time that has passed), instead of waiting for the next thing a deputy does.
    const first = body.firstActAt === undefined ? null : typeof body.firstActAt === 'number' ? body.firstActAt : Date.parse(body.firstActAt);
    if (first !== null && (!Number.isFinite(first) || days === null || first > now() || first + days * DAY <= now())) stop('DESK_SHAPE', { field: 'firstActAt', hint: 'firstActAt 寫已經過去的起算時間，要跟 days 一起寫，而且還沒到期。', example: { ...example, firstActAt: '2026-12-29T17:33:00+08:00' } });
    const note = textOf(body.note, 'note');
    let until = null;
    if (muses.length && days !== null) until = first !== null ? first + days * DAY : now() + MAX_DAYS * DAY; // nobody has done anything yet; firstAct() sets the real end
    if (muses.length) {
        if (days === null) until = typeof body.until === 'number' ? body.until : typeof body.until === 'string' ? Date.parse(body.until) : NaN;
        if (!Number.isFinite(until) || until <= now() || until > now() + MAX_DAYS * 24 * 60 * MINUTE) stop('DESK_SHAPE', { field: 'until', hint: '要寫到期時間：在現在之後、' + MAX_DAYS + ' 天以內。', example });
        if (muses.includes(holder)) stop('DESK_INELIGIBLE', { who: holder, hint: holder + ' 現在就是總指揮，不用列進副指揮。' });
        const off = [...muses, community, backup].find(muse => disabled.has(muse));
        if (off) stop('DESK_INELIGIBLE', { who: off, hint: off + ' 已停用。' });
        const { unread = [], version = null } = (await handbook(muses)) || {};
        if (unread.length) stop('DESK_INELIGIBLE', { who: unread, hint: unread.join('、') + ' 還沒讀過目前的手冊' + (version ? '（v' + version + '）' : '') + '。' });
    }
    await prepare(pool);
    await transaction(pool, async client => {
        const at = new Date(now());
        await client.query(`INSERT INTO ${ROSTER_TABLE} (id, muses, started_at, expires_at, set_by, set_at, note, community, community_backup, days, shift_from, shift_to, first_act_at)
                VALUES (1, $1, $2, $3, $4, $2, $5, $6, $7, $8, $9, $10, $11)
            ON CONFLICT (id) DO UPDATE SET muses = EXCLUDED.muses, expires_at = EXCLUDED.expires_at, set_by = EXCLUDED.set_by,
                set_at = EXCLUDED.set_at, note = EXCLUDED.note, community = EXCLUDED.community, community_backup = EXCLUDED.community_backup,
                days = EXCLUDED.days, shift_from = EXCLUDED.shift_from, shift_to = EXCLUDED.shift_to, first_act_at = EXCLUDED.first_act_at, started_at = CASE WHEN cardinality(EXCLUDED.muses) > 0
                    AND cardinality(${ROSTER_TABLE}.muses) > 0 AND ${ROSTER_TABLE}.expires_at > EXCLUDED.set_at
                    THEN ${ROSTER_TABLE}.started_at ELSE EXCLUDED.started_at END`,
        [muses, at, until === null ? null : new Date(until), actor, note, muses.length ? community : null, muses.length ? backup : null, days, shift[0], shift[1], first === null || !muses.length ? null : new Date(first)]);
        await write(client, { at, actor, role: actor, action: 'roster', result: 'ok', reason: note, detail: { muses, until, community, backup, days, ...(first === null ? {} : { firstActAt: first }) } });
    });
    return presentDesk(await current(pool, holder, now));
}

// The trial runs `days` days from the first thing a deputy really did (accept, return, reassign, message, check): handing cards on
// does not count, and neither does a card made only for testing.
const REAL = ['accept', 'return', 'assign', 'send', 'create', 'check'];
async function firstAct(client, desk, role, action, taskId) {
    if (!['deputy', 'community'].includes(role) || !REAL.includes(action) || desk.firstActAt) return;
    await client.query(`UPDATE ${ROSTER_TABLE} SET first_act_at = $1::timestamptz, expires_at = CASE WHEN days IS NULL THEN expires_at ELSE $1::timestamptz + days * interval '1 day' END
        WHERE id = 1 AND first_act_at IS NULL AND NOT EXISTS (SELECT 1 FROM ${TASK_TABLE} WHERE id = $2 AND title LIKE '%【測試】%')`, [new Date(desk.now()), taskId]);
}

// ---- small text checks ----------------------------------------------------------------------------------------------
function textOf(value, field) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || value.length > REASON_MAX) stop('DESK_SHAPE', { field, maxLength: REASON_MAX });
    if (/(?:\bsk-(?=[A-Za-z0-9_-]{12})|\bghp_|\bgithub_pat_|\bwmcp_)[A-Za-z0-9_-]+|\bBearer\s+\S{12,}/i.test(value)) stop('DESK_SHAPE', { field, reason: 'looks_like_a_secret' });
    return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || null;
}
function seenOf(value) {
    if (value === undefined || value === null) return null;
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 0) stop('DESK_SHAPE', { field: 'seenEvent', hint: 'seenEvent 填你看到的最後一則紀錄編號（數字）。' });
    return id;
}
// The optional fields a step may carry beside its own body.
function metaOf(body) {
    const source = body && typeof body === 'object' ? body : {};
    return { seenEvent: seenOf(source.seenEvent), basis: textOf(source.basis, 'basis') };
}

// ---- records --------------------------------------------------------------------------------------------------------
async function write(client, row) {
    const detail = row.detail == null ? null : JSON.stringify(row.detail);
    return numberOf((await client.query(`INSERT INTO ${ACTION_TABLE} (at, actor, role, action, task_id, lock_id, seen_event, latest_event, basis,
            reason, prev_id, result, code, detail, event_id, command_id, spent_ms)
        VALUES ($1, $2, $3, $4, $5::bigint, $6, $7, $8, $9, $10,
            (SELECT MAX(id) FROM ${ACTION_TABLE} WHERE task_id = $5::bigint), $11, $12, $13::jsonb, $14, $15, $16) RETURNING id`,
    [row.at, row.actor, row.role, row.action, row.taskId ?? null, row.lockId ?? null, row.seen ?? null, row.latest ?? null, row.basis ?? null,
        row.reason ?? null, row.result, row.code ?? null, detail, row.eventId ?? null, row.commandId ?? null, row.spentMs ?? null])).rows[0].id);
}
// What was wrong with the form, for finding a mistake that keeps coming back: names and lengths only, never what was written.
function aboutShape(detail) {
    const name = value => String(value).replace(/[^\w.[\]-]/g, '').slice(0, 40), out = {};
    if (typeof detail.field === 'string') out.field = name(detail.field);
    if (Array.isArray(detail.extraFields)) out.extraFields = detail.extraFields.slice(0, 8).map(name);
    if (typeof detail.actualType === 'string') out.actualType = name(detail.actualType);
    if (Array.isArray(detail.missingFields)) out.missingFields = detail.missingFields.slice(0, 8).map(name);
    for (const key of ['currentStatus', 'targetStatus']) if (typeof detail[key] === 'string') out[key] = name(detail[key]);
    if (detail.sent) out.sent = detail.sent;   // field names only, see sentNames
    for (const key of ['length', 'maxLength', 'position']) if (Number.isFinite(detail[key])) out[key] = detail[key];
    return out;
}
// Runs one supervising step and records it when it is refused; the refusal is written after the step rolled back.
async function guarded(pool, desk, actor, meta, work) {
    const role = roleOf(desk, actor);
    try { return await work(); }
    catch (error) {
        if (role && error && error.code && error.status) {
            const taskId = error.deskTask ?? meta.taskId ?? null;
            const detail = error.detail || {};
            try {
                await transaction(pool, async client => {
                    await write(client, { at: new Date(desk.now()), actor, role, action: meta.action, taskId, lockId: detail.lockId,
                        seen: detail.seenEvent, latest: detail.latestEvent, basis: meta.basis, reason: meta.reason, result: 'refused', code: error.code,
                        detail: { ...(detail.reason ? { reason: detail.reason } : {}), ...(detail.by ? { by: detail.by } : {}),
                            ...(detail.missing ? { missing: detail.missing } : {}), ...aboutShape(detail) } });
                    // The refusal itself showed the new events: trying again with them in hand is fine.
                    if (error.code === 'DESK_STALE' && detail.shown === true) await saw(client, desk, actor, taskId, detail.latestEvent);
                });
            } catch (_) { /* the answer to the caller matters more than the record of a refusal */ }
        }
        throw error;
    }
}

// ---- locks ----------------------------------------------------------------------------------------------------------
// Drops locks that ran out, or whose owner may no longer supervise, and records each once (DELETE ... RETURNING).
async function sweep(client, desk, taskId = null) {
    const at = desk.now();
    const gone = (await client.query(`DELETE FROM ${LOCK_TABLE} WHERE ($1::bigint IS NULL OR task_id = $1::bigint)
        AND (expires_at <= $2 OR NOT (actor = ANY($3)) OR (offered_at IS NOT NULL AND EXISTS (SELECT 1 FROM ${EVENT_TABLE} e
            WHERE e.task_id = ${LOCK_TABLE}.task_id AND e.at > offered_at AND e.from_status = 'awaiting_acceptance' AND e.to_status <> e.from_status))) RETURNING *`, [taskId, new Date(at), people(desk)])).rows;
    for (const lock of gone) {
        // Somebody else (Mac) decided the card while it was being kept: the deputy it was kept for missed nothing.
        const settled = lock.offered_at && (await client.query(`SELECT 1 FROM ${EVENT_TABLE} WHERE task_id = $1 AND at > $2 AND at <= $3 AND from_status = 'awaiting_acceptance'
            AND to_status <> from_status LIMIT 1`, [lock.task_id, lock.offered_at, lock.expires_at])).rows.length > 0;
        if (settled) {
            await write(client, { at: new Date(at), actor: lock.actor, role: 'system', action: 'expire', taskId: lock.task_id, lockId: lock.lock_id, result: 'ok', detail: { offer: 'settled', why: '保留期間卡已經由別人處理，不算漏接' } });
            continue;
        }
        const over = msOf(lock.expires_at) <= at;
        await write(client, { at: new Date(at), actor: lock.actor, role: 'system', action: 'expire', taskId: lock.task_id, lockId: lock.lock_id, result: 'ok',
            detail: { expiredAt: msOf(lock.expires_at), ...(lock.offered_at && over ? { offer: 'missed' } : {}), why: lock.offered_at && over ? '配給他驗收，5 分鐘內沒有動手，改由總指揮處理' : over ? '10 分鐘沒有動作，自動放開' : '已經不是總指揮或副指揮，自動放開' } });
    }
}
// 前一位留下的決定: the last thing anybody decided on this card.
async function previous(client, taskId) {
    const last = (await client.query(`SELECT * FROM ${ACTION_TABLE} WHERE task_id = $1 AND result = 'ok' AND action NOT IN ('take', 'expire', 'ask')
        AND role <> 'system' ORDER BY id DESC LIMIT 1`, [taskId])).rows[0];
    return last ? { from: last.actor, actionId: numberOf(last.id), action: last.action, at: msOf(last.at), reason: last.reason, eventId: numberOf(last.event_id) } : null;
}
async function lockCard(client, desk, actor, taskId) {
    const role = roleOf(desk, actor), at = desk.now();
    await sweep(client, desk, taskId);
    const offered = (await client.query(`SELECT offered_at FROM ${LOCK_TABLE} WHERE task_id = $1 AND actor = $2 AND offered_at IS NOT NULL FOR UPDATE`, [taskId, actor])).rows[0];
    const lock = (await client.query(`INSERT INTO ${LOCK_TABLE} (task_id, actor, acquired_at, last_at, expires_at) VALUES ($1, $2, $3, $3, $4)
        ON CONFLICT (task_id) DO UPDATE SET last_at = EXCLUDED.last_at, expires_at = EXCLUDED.expires_at, offered_at = NULL
            WHERE ${LOCK_TABLE}.actor = EXCLUDED.actor RETURNING *, (xmax = 0) AS fresh`,
    [taskId, actor, new Date(at), new Date(at + LOCK_MS)])).rows[0];
    if (!lock) {
        const other = (await client.query(`SELECT * FROM ${LOCK_TABLE} WHERE task_id = $1`, [taskId])).rows[0];
        const until = other ? msOf(other.expires_at) : at + LOCK_MS;
        stop('DESK_BUSY', { reason: 'handled_by_other', by: other ? other.actor : null, lockId: other ? numberOf(other.lock_id) : null,
            since: other ? msOf(other.acquired_at) : null, until, retryAfterSeconds: Math.max(1, Math.ceil((until - at) / 1000)),
            hint: '看板 #' + taskId + ' 現在由 ' + (other ? nameOf(other.actor) : '別人') + ' 處理中，沒有新動作的話 ' + minutes(until - at) + ' 分鐘後放開。先做別張：POST /desk/next。' });
    }
    let handover = null;
    if (lock.fresh || offered) {
        const last = await previous(client, taskId);
        if (last && last.from !== actor) handover = last;
        await write(client, { at: new Date(at), actor, role, action: 'take', taskId, lockId: lock.lock_id, result: 'ok',
            detail: handover || offered ? { ...(handover ? { handover } : {}), ...(offered ? { offer: 'taken', afterMs: at - msOf(offered.offered_at) } : {}) } : null });
    }
    return { id: numberOf(lock.lock_id), since: msOf(lock.acquired_at), until: msOf(lock.expires_at), fresh: lock.fresh, handover };
}
async function unlock(client, taskId, actor = null) {
    return (await client.query(`DELETE FROM ${LOCK_TABLE} WHERE task_id = $1 AND ($2::text IS NULL OR actor = $2::text) RETURNING *`, [taskId, actor])).rows[0] || null;
}
// 轉等驗收的那一刻就配給一位副指揮 (2026-12-29): deputies ask every 30 minutes and finished cards were gone in under five, so they never met one.
// The offer is an ordinary lock that lasts 5 minutes; a note, a take or any step by that deputy turns it into the usual 10-minute one.
// Never in the way of the hand-in itself: whatever goes wrong here, the card simply goes to the holder as before.
async function offer(client, desk, task) {
    if (!desk || !desk.deputies.length || !onDuty(desk)) return null;
    await client.query('SAVEPOINT desk_offer');
    try {
        const given = await offerTo(client, desk, task);
        await client.query('RELEASE SAVEPOINT desk_offer');
        return given;
    } catch (_) { await client.query('ROLLBACK TO SAVEPOINT desk_offer'); return null; }
}
async function offerTo(client, desk, task) {
    const taskId = Number(task.id), at = desk.now();
    await sweep(client, desk, taskId);
    const had = (await client.query(`SELECT actor FROM ${LOCK_TABLE} WHERE task_id = $1`, [taskId])).rows[0];
    if (had && !isDeputy(desk, had.actor)) return null; // the holder sent it back minutes ago and is still on it
    const turns = (await client.query(`SELECT m AS muse, (SELECT MAX(id) FROM ${ACTION_TABLE} WHERE action = 'offer' AND actor = m) AS last,
            EXISTS (SELECT 1 FROM ${LOCK_TABLE} WHERE actor = m AND NOT acted AND task_id <> $2 AND expires_at > $3) AS busy
        FROM unnest($1::text[]) AS m ORDER BY last ASC NULLS FIRST, m`, [desk.deputies, taskId, new Date(at)])).rows;
    for (const { muse, busy } of had ? [{ muse: had.actor }] : turns) {
        if (busy || !await outsider(client, muse, task) || (desk.usageOf && spentOut(await desk.usageOf(client, muse, desk.now)))) continue;
        const until = at + OFFER_MS;
        const lock = (await client.query(`INSERT INTO ${LOCK_TABLE} (task_id, actor, acquired_at, last_at, expires_at, offered_at) VALUES ($1, $2, $3, $3, $4, $3)
            ON CONFLICT (task_id) DO UPDATE SET acted = FALSE, acquired_at = EXCLUDED.acquired_at, last_at = EXCLUDED.last_at, expires_at = EXCLUDED.expires_at, offered_at = EXCLUDED.offered_at
            RETURNING lock_id`, [taskId, muse, new Date(at), new Date(until)])).rows[0];
        const event = numberOf((await client.query(`SELECT MAX(id) AS id FROM ${EVENT_TABLE} WHERE task_id = $1`, [taskId])).rows[0].id);
        await write(client, { at: new Date(at), actor: muse, role: 'system', action: 'offer', taskId, lockId: lock.lock_id, latest: event, result: 'ok', detail: { until, event } });
        return { to: muse, until };
    }
    return null;
}
// A note by the deputy the card was given to means they are on it.
async function noted(client, desk, actor, taskId) {
    if (!isDeputy(desk, actor)) return;
    if ((await client.query(`SELECT 1 FROM ${LOCK_TABLE} WHERE task_id = $1 AND actor = $2 AND offered_at IS NOT NULL AND expires_at > $3`, [taskId, actor, new Date(desk.now())])).rows.length) {
        await lockCard(client, desk, actor, taskId);
    }
}

// ---- what somebody was shown ----------------------------------------------------------------------------------------
// task 0 = the whole board list: it shows every card's state, so it counts for the holder, who has always worked from it.
async function saw(client, desk, actor, taskId, eventId) {
    if (!['holder', 'deputy', 'community'].includes(roleOf(desk, actor)) || eventId == null) return;
    await client.query(`INSERT INTO ${VIEW_TABLE} (actor, task_id, event_id, at) VALUES ($1, $2, $3, $4)
        ON CONFLICT (actor, task_id) DO UPDATE SET event_id = GREATEST(${VIEW_TABLE}.event_id, EXCLUDED.event_id), at = EXCLUDED.at`,
    [actor, taskId, eventId, new Date(desk.now())]);
}
// A filtered list shows only the cards in it.
async function sawCards(client, desk, actor, taskIds, eventId) {
    if (roleOf(desk, actor) !== 'holder' || eventId == null || !taskIds.length) return;
    await client.query(`INSERT INTO ${VIEW_TABLE} (actor, task_id, event_id, at) SELECT $1, id, $3, $4 FROM unnest($2::bigint[]) AS id
        ON CONFLICT (actor, task_id) DO UPDATE SET event_id = GREATEST(${VIEW_TABLE}.event_id, EXCLUDED.event_id), at = EXCLUDED.at`,
    [actor, taskIds, eventId, new Date(desk.now())]);
}
const boardMark = async client => numberOf((await client.query(`SELECT MAX(id) AS id FROM ${EVENT_TABLE}`)).rows[0].id);

const EVENT_NOTE = 600, EVENT_SHOWN = 5;
async function freshness(client, desk, actor, role, taskId, seenEvent) {
    const latest = numberOf((await client.query(`SELECT MAX(id) AS id FROM ${EVENT_TABLE} WHERE task_id = $1`, [taskId])).rows[0].id);
    let seen = seenEvent;
    if (seen === null && ['holder', 'deputy', 'community'].includes(role)) {
        seen = numberOf((await client.query(`SELECT MAX(event_id) AS id FROM ${VIEW_TABLE} WHERE actor = $1 AND (task_id = $2 OR ($3 AND task_id = 0))`,
            [actor, taskId, role === 'holder'])).rows[0].id);
    }
    const unseen = seen === null ? [] : (await client.query(`SELECT id, actor, from_status, to_status, note, at FROM ${EVENT_TABLE}
        WHERE task_id = $1 AND id > $2 AND actor <> $3 ORDER BY id`, [taskId, seen, actor])).rows;
    return { latest, seen, unseen };
}

// ---- one supervising step -------------------------------------------------------------------------------------------
// opts: { taskId, action, reason, seenEvent, basis, strict }  strict=false records a stale view without refusing it.
async function begin(client, desk, actor, opts) {
    const role = roleOf(desk, actor);
    if (!role) return null;
    const { taskId, action, reason = null, seenEvent = null, basis = null, strict = true } = opts;
    const helper = role === 'deputy' || role === 'community', mustLock = role === 'holder' || helper;
    if (helper && (!reason || [...reason].length < REASON_MIN)) {
        stop('DESK_REASON', { reason: 'reason_required', field: opts.reasonField || 'reason',
            hint: '副指揮每個動作都要帶一句理由（至少 ' + REASON_MIN + ' 個字），寫你為什麼這樣決定，例如「#1234 三尺寸截圖都有、PR 已合併」。欄位：' + (opts.reasonField || 'reason') + '。' });
    }
    const about = error => { error.deskTask = taskId; throw error; }; // the refusal is recorded on the card it was about
    const lock = mustLock ? await lockCard(client, desk, actor, taskId).catch(about) : null;
    const refuse = (code, detail) => { try { stop(code, detail); } catch (error) { about(error); } };
    const { latest, seen, unseen } = await freshness(client, desk, actor, role, taskId, seenEvent);
    if (helper && seen === null) {
        refuse('DESK_STALE', { reason: 'card_not_read', latestEvent: latest, hint: '你還沒讀過這張卡：先 GET /tasks/' + taskId + ' 看完，再送一次。' });
    }
    if (mustLock && strict && unseen.length) {
        const events = unseen.slice(-EVENT_SHOWN).map(e => ({ id: numberOf(e.id), actor: e.actor, from: e.from_status, to: e.to_status, at: msOf(e.at),
            note: e.note && e.note.length > EVENT_NOTE ? e.note.slice(0, EVENT_NOTE) + '…' : e.note }));
        const shown = unseen.length <= EVENT_SHOWN && unseen.every(e => !e.note || e.note.length <= EVENT_NOTE);
        refuse('DESK_STALE', { reason: 'card_moved', seenEvent: seen, latestEvent: latest, newEvents: events, shown,
            hint: '你看的是舊的：你看完之後這張卡又有 ' + unseen.length + ' 則新紀錄，沒有執行。' + (shown ? '新紀錄在 newEvents，看完再決定，還要做就再送一次。' : '先 GET /tasks/' + taskId + ' 重看，再決定。') });
    }
    return { role, actor, taskId, action, reason, basis, lock, seen, latest, stale: unseen.length };
}
async function finish(client, desk, step, { done = false, commandId = null, detail = null } = {}) {
    if (!step) return null;
    const at = desk.now();
    const eventId = step.action === 'send' ? null
        : numberOf((await client.query(`SELECT MAX(id) AS id FROM ${EVENT_TABLE} WHERE task_id = $1`, [step.taskId])).rows[0].id);
    const extra = { ...detail, ...(step.stale ? { unseen: step.stale } : {}), ...(step.lock && step.lock.handover ? { handover: step.lock.handover } : {}) };
    const id = await write(client, { at: new Date(at), actor: step.actor, role: step.role, action: step.action, taskId: step.taskId, lockId: step.lock && step.lock.id,
        seen: step.seen, latest: step.latest, basis: step.basis || (step.seen === null ? null : '看到紀錄 #' + step.seen), reason: step.reason || '沒寫理由', result: 'ok',
        detail: Object.keys(extra).length ? extra : null, eventId: eventId === step.latest ? null : eventId, commandId,
        spentMs: step.lock ? at - step.lock.since : null });
    await firstAct(client, desk, step.role, step.action, step.taskId);
    if (done) {
        const lock = await unlock(client, step.taskId);
        if (lock) await write(client, { at: new Date(at), actor: lock.actor, role: 'system', action: 'release', taskId: step.taskId, lockId: lock.lock_id, result: 'ok', detail: { why: '這張卡結束了' } });
    } else if (step.lock) await client.query(`UPDATE ${LOCK_TABLE} SET acted = TRUE WHERE task_id = $1 AND actor = $2`, [step.taskId, step.actor]);
    return id;
}

async function created(client, desk, actor, taskId, reason) {
    const role = roleOf(desk, actor);
    if (!role) return;
    await write(client, { at: new Date(desk.now()), actor, role, action: 'create', taskId, reason: reason || '沒寫理由', result: 'ok',
        eventId: numberOf((await client.query(`SELECT MAX(id) AS id FROM ${EVENT_TABLE} WHERE task_id = $1`, [taskId])).rows[0].id) });
    await firstAct(client, desk, role, 'create', taskId);
}

// ---- before accepting -----------------------------------------------------------------------------------------------
// 第一關是程式確認，第二關才是人看。missing = refused for everybody; holderOnly = the hub could not confirm it, so a deputy may not
// decide and the holder may (recorded as unsure).
const MERGE_WAIVED = /(?:免|不用|不需要?|無需)(?:合併|PR)/i;
const saidOn = (task, note) => String(task.evidence || '') + '\n' + String(note || '');
// The executor merges only when every check is green, then moves the card itself: that event is the hub's own proof.
const mergedByConsole = async (client, taskId) => (await client.query(`SELECT 1 FROM ${EVENT_TABLE} WHERE task_id = $1 AND actor = 'console'
    AND to_status = 'verifying' LIMIT 1`, [taskId])).rows.length > 0;
// Network part, outside any transaction. Null when the trial is off or the card is not up for acceptance.
async function lookOutside(pool, desk, actor, taskId, note = '', fetcher) {
    if (!roleOf(desk, actor)) return null;
    const task = (await pool.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1`, [taskId])).rows[0];
    if (!task || task.status !== 'awaiting_acceptance') return null;
    const prUrls = await mergedByConsole(pool, taskId) ? [] : task.pr_urls || [];
    return look({ prUrls, text: saidOn(task, note) }, fetcher);
}
// 完成條件 asks for pictures or program output, and nothing was attached since the work last came back (or since the merge):
// 12/29 #1342, a sentence that reads as if everything had been seen. The person accepting has to name what is not there.
const ATTACH_WANTED = /附圖|截圖|screenshot|附?輸出/i, ATTACH_WAIVED = /(?:免|不用|不需要?|無需)附?(?:截圖|圖|輸出)/;
const GAP_SAID = /缺[：:]\s*\S{4,}/;
async function nothingAttached(client, task, said) {
    const asked = String(task.acceptance || '');
    if (!ATTACH_WANTED.test(asked) || ATTACH_WAIVED.test(asked)) return false;
    const links = [...said.matchAll(/\/attachments\/(\d{1,12})/g)].map(m => m[1]).slice(0, 100);
    return !(await client.query(`SELECT 1 FROM ${ATTACHMENT_TABLE} WHERE (task_id = $1 OR id = ANY($2::bigint[])) AND removed_at IS NULL AND created_at >= COALESCE(
        (SELECT MAX(at) FROM ${EVENT_TABLE} WHERE task_id = $1 AND from_status = 'awaiting_acceptance' AND to_status <> 'awaiting_acceptance'),
        (SELECT MAX(at) FROM ${EVENT_TABLE} WHERE task_id = $1 AND actor = 'console' AND to_status = 'verifying'), '-infinity') LIMIT 1`, [task.id, links])).rows.length;
}
async function acceptChecks(client, task, options = {}) {
    const checks = await confirm(client, task, options);
    if (!await nothingAttached(client, task, saidOn(task, options.note))) return checks;
    return { ...checks, nothingNew: '完成條件要附圖或輸出，這次交件沒有新附件' };
}
async function confirm(client, task, { screenshotsMissing = false, note = '', outside = null } = {}) {
    const said = saidOn(task, note), missing = [], unsure = [], holderOnly = [];
    if (!String(task.evidence || '').trim()) missing.push('卡上沒有附證據');
    if (screenshotsMissing) missing.push('需求寫到截圖，卡上附件 0 張');
    const links = [...new Set([...said.matchAll(/\/tasks\/(\d{1,9})\/attachments\/(\d{1,12})/g)].map(m => m[1] + '/' + m[2]))].slice(0, 100);
    if (links.length) {
        const found = new Set((await client.query(`SELECT task_id, id FROM ${ATTACHMENT_TABLE} WHERE id = ANY($1::bigint[]) AND removed_at IS NULL`,
            [links.map(link => link.split('/')[1])])).rows.map(row => row.task_id + '/' + row.id));
        const dead = links.filter(link => !found.has(link));
        if (dead.length) missing.push('證據裡的附件連結打不開：' + dead.slice(0, 5).map(link => '#' + link.replace('/', ' 附件 ')).join('、'));
    }
    if (outside && outside.dead.length) missing.push('證據裡的網頁連結打不開：' + outside.dead.join('、'));
    const prs = Array.isArray(task.pr_urls) ? task.pr_urls : [];
    if (!prs.length && task.kind !== 'code') return { missing, unsure, holderOnly };
    if (MERGE_WAIVED.test(said)) unsure.push('寫了免合併，沒有查合併');
    else if (!task.merge_sha) missing.push((prs.length ? 'PR 還沒有合併紀錄' : '程式卡沒有 PR 也沒有合併紀錄') + '（真的不用合併，就在理由或證據寫「免合併：原因」）');
    else if (!await mergedByConsole(client, task.id)) {
        const states = prs.map(url => [url, (outside && outside.prs[url]) || 'unknown']);
        const say = (state, text, into) => { const hit = states.filter(([, s]) => s === state); if (hit.length) into.push(text + '：' + hit.map(([url]) => url).join('、')); };
        say('open', 'PR 其實還沒合併', missing);
        say('red', 'PR 的檢查沒有全綠', missing);
        say('unknown', '系統查不到這個 PR 合併了沒、檢查綠不綠', holderOnly);
        if (!prs.length) holderOnly.push('合併版本是人填的，卡上沒有 PR 可以核對');
    }
    return { missing, unsure, holderOnly };
}
function requireChecks(step, checks) {
    if (!step || !['holder', 'deputy', 'community'].includes(step.role)) return;
    const missing = step.role !== 'holder' ? [...checks.missing, ...checks.holderOnly] : checks.missing;
    if (missing.length) {
        stop('DESK_CHECKS', { reason: 'acceptance_checks', missing, seenEvent: step.seen, latestEvent: step.latest,
            hint: '程式確認沒過，還不能驗收：' + missing.join('；') + '。' + (checks.missing.length ? '請退回補齊，或補好再送。' : '請留言給總指揮來驗。') });
    }
    if (checks.nothingNew && !GAP_SAID.test(step.reason || '')) {
        stop('DESK_CHECKS', { reason: 'say_what_is_missing', field: 'note', missing: [checks.nothingNew], seenEvent: step.seen, latestEvent: step.latest,
            hint: '還沒驗收：' + checks.nothingNew + '。證據不夠就退回補；確定可以過，就在 note 加一句「缺：哪一點只有文字、為什麼還是可以過」再送。',
            example: { to: 'accepted', note: '功能照完成條件都過。缺：360 和 1280 的畫面只有文字沒有圖，390 有另一張卡的圖可以對' } });
    }
}
// A deputy never decides on a card they are on, or worked on earlier (even after being taken off it).
async function outsider(client, actor, task) {
    return ![task.claimed_by, task.coder, task.reviewer, task.submitted_by, task.submitted_coder].includes(actor)
        && !(await client.query(`SELECT 1 FROM ${EVENT_TABLE} WHERE task_id = $1 AND actor = $2 AND from_status IS NOT NULL
            AND from_status <> to_status AND from_status <> 'awaiting_acceptance' LIMIT 1`, [task.id, actor])).rows.length;
}
async function assertOutsider(client, desk, actor, task) {
    if (!isDeputy(desk, actor) && !isCommunity(desk, actor)) return;
    if (!await outsider(client, actor, task) || (isCommunity(desk, actor) && social.namedIn(task.title, actor))) {
        const own = [task.claimed_by, task.coder, task.reviewer, task.submitted_by, task.submitted_coder];
        const can = [desk.holder, ...(desk.deputies || [])].filter(who => who && who !== actor && !own.includes(who));
        const whoCanAccept = can.length ? can : '要 Mac';
        stop('DESK_FORBIDDEN', { reason: 'own_card', whoCanAccept,
            hint: '這張卡你做過或核對過，驗收、退回、改派要由總指揮或另一位副指揮來做。現在誰可以結：' +
                (Array.isArray(whoCanAccept) ? whoCanAccept.join('、') : whoCanAccept) });
    }
}

// ---- the work list --------------------------------------------------------------------------------------------------
const WORK = {
    accept: { label: '等驗收', todo: '讀完整張卡和證據：過了就驗收結案（to: accepted，note 寫理由），不過就退回（to: verifying 補證據，或 to: reopened 重做，note 寫缺什麼）。' },
    blocked: { label: '卡住', todo: '看卡住的原因：能解就用 muse.send 告訴接手的人怎麼做；人不在就改派（PATCH，reason 寫理由）；要 Mac 或 Hank 才能解的，留言請總指揮處理。' },
    open: { label: '沒人接', todo: '叫指定的人來接（muse.send），或改派給有空的人（先查 GET /tasks/slots）。' },
    idle: { label: '太久沒動', todo: '用 muse.send 問做到哪、還要多久、卡在哪；沒回應就改派。' },
};
function workKind(task, last, now) {
    const quiet = now - last;
    if (task.status === 'awaiting_acceptance') return 'accept';
    if (task.status === 'blocked') return !task.waiting_on && quiet >= WAIT_BEFORE.blocked ? 'blocked' : null;
    if (task.status === 'open') return quiet >= WAIT_BEFORE.open ? 'open' : null;
    return ['claimed', 'coding', 'verifying'].includes(task.status) && quiet >= WAIT_BEFORE.idle ? 'idle' : null;
}
// 簡單的卡: one person did it, so one person closes it; nobody else is added.
const solo = task => new Set([task.claimed_by, task.coder, task.reviewer].filter(Boolean)).size <= 1;
async function queue(client, desk, actor, limit = 20) {
    const now = desk.now();
    const rows = (await client.query(`SELECT t.id, t.title, t.kind, t.status, t.priority, t.waiting_on, z.until AS snoozed_until, z.event_id AS snoozed_event, t.claimed_by, t.coder, t.reviewer,
            e.last_at, e.last_id, s.since, a.id AS action_id, a.at AS action_at, a.latest AS action_event, p.at AS passed_at, p.latest_event AS passed_event
        FROM ${TASK_TABLE} t
        JOIN LATERAL (SELECT MAX(id) AS last_id, MAX(at) AS last_at FROM ${EVENT_TABLE} WHERE task_id = t.id) e ON TRUE
        JOIN LATERAL (SELECT MAX(at) AS since FROM ${EVENT_TABLE} WHERE task_id = t.id AND to_status = t.status AND from_status IS DISTINCT FROM to_status) s ON TRUE
        LEFT JOIN LATERAL (SELECT id, at, COALESCE(event_id, latest_event) AS latest FROM ${ACTION_TABLE}
            WHERE task_id = t.id AND result = 'ok' AND action NOT IN ('take', 'expire', 'release', 'skip', 'help', 'audit', 'offer', 'check', 'snooze') ORDER BY id DESC LIMIT 1) a ON TRUE
        LEFT JOIN LATERAL (SELECT at, latest_event FROM ${ACTION_TABLE} WHERE task_id = t.id AND result = 'ok' AND action IN ('skip', 'help', 'release')
            AND actor = $2 AND role <> 'system' ORDER BY id DESC LIMIT 1) p ON TRUE
        LEFT JOIN LATERAL (SELECT until, event_id FROM ${SNOOZE_TABLE} s2 WHERE s2.task_id = t.id AND s2.until > $1
            AND NOT EXISTS (SELECT 1 FROM ${EVENT_TABLE} n WHERE n.task_id = t.id AND n.id > s2.event_id
                AND (n.from_status IS DISTINCT FROM n.to_status OR NOT (n.actor = ANY($4))))) z ON TRUE
        WHERE t.status NOT IN ('accepted', 'cancelled', 'reviewing') AND NOT COALESCE(t.routine, FALSE) AND t.title !~ '【[^】]*載體[^】]*】'
            AND NOT EXISTS (SELECT 1 FROM ${LOCK_TABLE} l WHERE l.task_id = t.id AND l.expires_at > $1 AND l.actor <> $2 AND l.actor = ANY($3))
            AND NOT ($2 = ANY(ARRAY[t.claimed_by, t.coder, t.reviewer, t.submitted_by, t.submitted_coder]) IS TRUE)
            AND NOT EXISTS (SELECT 1 FROM ${EVENT_TABLE} w WHERE w.task_id = t.id AND w.actor = $2 AND w.from_status IS NOT NULL
                AND w.from_status <> w.to_status AND w.from_status <> 'awaiting_acceptance')`,
    [new Date(now), actor, people(desk), [...people(desk), 'commander', 'console', 'admin']])).rows;
    return rows.filter(row => !row.snoozed_until).map(row => {
        const since = msOf(row.since) ?? msOf(row.last_at), kind = workKind(row, msOf(row.last_at), now);
        // Somebody just handled it, or this person just passed on it, and nothing happened since.
        const quiet = (at, event, rest = REST_MS) => at && now - msOf(at) < rest && numberOf(row.last_id) <= numberOf(event);
        return kind && !quiet(row.action_at, row.action_event) && !quiet(row.passed_at, row.passed_event, DAY) ? { id: numberOf(row.id), title: row.title, kind: row.kind, status: row.status, priority: row.priority, work: kind,
            why: WORK[kind].label + ' ' + minutes(now - since) + ' 分鐘', since, latestEvent: numberOf(row.last_id), simple: solo(row) } : null;
    }).filter(Boolean).sort((a, b) => (b.work === 'accept') - (a.work === 'accept') || a.since - b.since).slice(0, limit); // finished cards first, then the longest wait
}
// 一次拿一張: picks the card that waited longest and nobody has, and locks it in the same step. The previous person's decision comes
// with it; the caller then chooses: handle it, help with a part, or pass (both with a reason).
async function next(pool, desk, actor, options = {}) {
    if (isCommunity(desk, actor)) return nextCheck(pool, desk, actor, options);
    const { usageOf, fetcher } = options;
    const usage = isDeputy(desk, actor) && usageOf ? await usageOf(pool, actor, desk.now) : null;
    if (spentOut(usage)) return nothing(pool, desk, actor, '你這週用量只剩 ' + usage.leftPct + '%（' + MIN_WEEKLY_PCT + '% 以下不再派新的），手上的做完就好。');
    const picked = await pick(pool, desk, actor);
    if (!picked.card) return nothing(pool, desk, actor, picked.hint);
    if (!picked.card || picked.card.status !== 'awaiting_acceptance') return picked;
    const outside = await lookOutside(pool, desk, actor, picked.card.id, '', fetcher);
    const task = (await pool.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1`, [picked.card.id])).rows[0];
    const checks = await acceptChecks(pool, task, { outside });
    if (checks.nothingNew && !checks.missing.length) return { ...picked, checks, todo: picked.todo + checks.nothingNew + '：退回補，或在 note 寫「缺：哪一點」。' };
    return { ...picked, checks, ...(checks.missing.length ? { todo: '程式確認沒過：' + checks.missing.join('；') + '。退回補齊就好，不用再細看。' } : {}) };
}
// Coming to ask and leaving with nothing is written down too: it is the difference between 「沒來」 and 「來了，沒有卡」.
async function nothing(pool, desk, actor, hint) {
    if (['deputy', 'community'].includes(roleOf(desk, actor))) await transaction(pool, client => write(client, { at: new Date(desk.now()), actor, role: roleOf(desk, actor), action: 'ask', result: 'ok', reason: hint }));
    return { card: null, hint };
}
function pick(pool, desk, actor) {
    return transaction(pool, async client => {
        await client.query('SELECT pg_advisory_xact_lock(29424734)'); // one pick at a time, so two people get two cards
        await sweep(client, desk);
        // Asking again (a lost reply, a second click) gives the same card back until something was decided on it.
        const mine = (await client.query(`SELECT * FROM ${LOCK_TABLE} WHERE actor = $1 AND NOT acted ORDER BY acquired_at LIMIT 1`, [actor])).rows[0];
        const list = await queue(client, desk, actor, 50);
        const held = mine && (list.find(card => card.id === numberOf(mine.task_id)) || await cardOf(client, mine.task_id));
        for (const card of [held, ...list].filter(Boolean)) {
            await client.query('SAVEPOINT pick');
            let lock;
            try { lock = await lockCard(client, desk, actor, card.id); }
            catch (error) { if (error.code !== 'DESK_BUSY') throw error; await client.query('ROLLBACK TO SAVEPOINT pick'); continue; }
            const now = await cardOf(client, card.id);
            if (!now || (card !== held && now.status !== card.status)) { await client.query('ROLLBACK TO SAVEPOINT pick'); continue; }
            return { card: { ...now, ...card }, ...(card.work ? { todo: WORK[card.work].todo } : {}), again: card === held, lock: { id: lock.id, until: lock.until }, previous: await previous(client, card.id),
                choices: { handle: '我來處理：照 todo 做', help: '我幫忙補一部分：POST /desk/cards/' + card.id + '/pass { choice: "help", reason: 補了什麼 }', skip: '這張我不適合：POST /desk/cards/' + card.id + '/pass { choice: "skip", reason: 為什麼 }。要等到某一天的，加 until: "2027-01-03T09:00:00+08:00"，到那天之前大家都不會再拿到' },
                read: '/tasks/' + card.id, hint: '先 GET /tasks/' + card.id + ' 讀完再動手。10 分鐘沒有動作會自動放開；看比較久就 POST /desk/cards/' + card.id + '/take 續 10 分鐘。' };
        }
        return { card: null, hint: '現在沒有等處理的卡。' };
    });
}
async function cardOf(client, id) {
    const row = (await client.query(`SELECT id, title, kind, status, priority FROM ${TASK_TABLE} WHERE id = $1 AND status NOT IN ('accepted', 'cancelled')`, [id])).rows[0];
    return row ? { ...row, id: numberOf(row.id) } : null;
}
async function take(pool, desk, actor, taskId) {
    return guarded(pool, desk, actor, { taskId, action: 'take' }, () => transaction(pool, async client => {
        if (!await cardOf(client, taskId)) stop('DESK_NOT_FOUND', { hint: '找不到這張卡，或已經結案。' });
        const lock = await lockCard(client, desk, actor, taskId);
        return { lock: { id: lock.id, until: lock.until }, handover: lock.handover };
    }));
}
async function release(pool, desk, actor, taskId, body) {
    const reason = textOf(body && body.reason, 'reason');
    return guarded(pool, desk, actor, { taskId, action: 'release', reason }, () => transaction(pool, async client => {
        const lock = await unlock(client, taskId, ['commander', 'admin'].includes(actor) ? null : actor);
        if (!lock) stop('DESK_NOT_FOUND', { hint: '這張卡現在不是你在處理。' });
        const latest = numberOf((await client.query(`SELECT MAX(id) AS id FROM ${EVENT_TABLE} WHERE task_id = $1`, [taskId])).rows[0].id);
        await write(client, { at: new Date(desk.now()), actor, role: roleOf(desk, actor), action: 'release', taskId, lockId: lock.lock_id, latest, reason: reason || '沒寫理由', result: 'ok',
            detail: lock.actor === actor ? null : { from: lock.actor }, spentMs: desk.now() - msOf(lock.acquired_at) });
        return { released: true };
    }));
}
// 幫忙補一部分 / 跳過: both leave a reason and hand the card to whoever asks next. Passing is a normal choice, not a failure.
async function pass(pool, desk, actor, taskId, body) {
    const choice = body && body.choice, reason = textOf(body && body.reason, 'reason');
    return guarded(pool, desk, actor, { taskId, action: ['skip', 'help'].includes(choice) ? choice : 'skip', reason }, () => transaction(pool, async client => {
        if (!['skip', 'help'].includes(choice)) stop('DESK_SHAPE', { field: 'choice', allowed: ['skip', 'help'], example: { choice: 'skip', reason: '這張要看手機畫面，我這邊開不了' } });
        if (!reason || [...reason].length < REASON_MIN) stop('DESK_REASON', { reason: 'reason_required', field: 'reason', hint: '跳過或幫忙都要寫一句：為什麼跳過、或補了什麼。' });
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1`, [taskId])).rows[0];
        if (!task) stop('DESK_NOT_FOUND', { hint: '找不到這張卡。' });
        if (choice === 'help' && solo(task)) stop('DESK_INELIGIBLE', { reason: 'simple_card', hint: '這張是一個人做的簡單卡，一位處理完就好：直接處理，或跳過。' });
        const lock = await unlock(client, taskId, actor);
        if (!lock) stop('DESK_NOT_FOUND', { hint: '這張卡現在不是你在處理。' });
        const latest = numberOf((await client.query(`SELECT MAX(id) AS id FROM ${EVENT_TABLE} WHERE task_id = $1`, [taskId])).rows[0].id);
        if (body.until !== undefined && isCommunity(desk, actor)) stop('DESK_FORBIDDEN', { hint: '要放到以後，請總指揮填。直接跳過就好。' });
        const until = body.until === undefined ? null : untilOf(body.until, desk.now());
        if (until !== null) await rest(client, desk, actor, task, latest, until, reason);
        await write(client, { at: new Date(desk.now()), actor, role: roleOf(desk, actor), action: choice, taskId, lockId: lock.lock_id, latest, reason, result: 'ok',
            detail: until === null ? null : { until }, spentMs: desk.now() - msOf(lock.acquired_at) });
        return { passed: true, ...(until === null ? {} : { until }), hint: '記下了。下一件：POST /desk/next。' };
    }));
}
// 到哪天再看: nobody is handed the card before that day, unless its status changes or somebody outside the desk writes on it.
function untilOf(value, now) {
    const until = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isFinite(until) || until <= now || until > now + MAX_SNOOZE_DAYS * DAY) stop('DESK_SHAPE', { field: 'until', hint: '寫到哪一天再看：在現在之後、' + MAX_SNOOZE_DAYS + ' 天以內。', example: { until: '2027-01-03T09:00:00+08:00' } });
    return until;
}
async function rest(client, desk, actor, task, latest, until, reason) {
    if (task.status === 'awaiting_acceptance') stop('DESK_INELIGIBLE', { reason: 'awaiting_acceptance', hint: '#' + Number(task.id) + ' 在等驗收，不能放到以後：驗收或退回。' });
    await client.query(`INSERT INTO ${SNOOZE_TABLE} (task_id, until, event_id, actor, reason) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (task_id) DO UPDATE SET until = EXCLUDED.until, event_id = EXCLUDED.event_id, actor = EXCLUDED.actor, reason = EXCLUDED.reason`,
    [Number(task.id), new Date(until), latest, actor, reason]);
}
// 值班一次填好幾張。until: null 收回。
async function snooze(pool, desk, actor, body) {
    const example = { cards: [1195, 1203], until: '2027-01-03T09:00:00+08:00', reason: '等商店審查結果' }, names = ['cards', 'until', 'reason'];
    return transaction(pool, async client => {
        if (!body || typeof body !== 'object' || Object.keys(body).some(key => !names.includes(key)) || body.until === undefined || !Array.isArray(body.cards) || !body.cards.length || body.cards.length > MAX_SNOOZE_CARDS
            || !body.cards.every(id => Number.isSafeInteger(id) && id > 0)) stop('DESK_SHAPE', { allowedFields: names, example });
        const reason = textOf(body.reason, 'reason'), until = body.until === null ? null : untilOf(body.until, desk.now());
        if (!reason || [...reason].length < REASON_MIN) stop('DESK_REASON', { reason: 'reason_required', field: 'reason', hint: '寫一句在等什麼。', example });
        const cards = [...new Set(body.cards)];
        const rows = (await client.query(`SELECT t.*, (SELECT MAX(id) FROM ${EVENT_TABLE} WHERE task_id = t.id) AS latest FROM ${TASK_TABLE} t WHERE id = ANY($1::bigint[]) AND status NOT IN ('accepted', 'cancelled')`, [cards])).rows;
        const lost = cards.filter(id => !rows.some(row => Number(row.id) === id));
        if (lost.length) stop('DESK_NOT_FOUND', { missing: lost, hint: '找不到或已結案：' + lost.map(id => '#' + id).join('、') + '，整批都沒有寫入。' });
        for (const task of rows) {
            if (until === null) await client.query(`DELETE FROM ${SNOOZE_TABLE} WHERE task_id = $1`, [task.id]);
            else {
                await rest(client, desk, actor, task, task.latest, until, reason);
                await unlock(client, Number(task.id), actor);
            }
            await write(client, { at: new Date(desk.now()), actor, role: roleOf(desk, actor), action: 'snooze', taskId: Number(task.id), latest: task.latest, reason, result: 'ok', detail: { until } });
        }
        return { cards, until };
    });
}
async function snoozed(pool, desk) {
    return (await pool.query(`SELECT s.*, t.title FROM ${SNOOZE_TABLE} s JOIN ${TASK_TABLE} t ON t.id = s.task_id WHERE s.until > $1 AND t.status NOT IN ('accepted', 'cancelled') ORDER BY s.until`, [new Date(desk.now())])).rows
        .map(row => ({ id: numberOf(row.task_id), title: row.title, until: msOf(row.until), by: row.actor, reason: row.reason }));
}

// ---- 社群核對 (2026-12-29) ------------------------------------------------------------------------------------------
// Only somebody signed in to the social accounts can compare a card with the real page, and community cards are routine ones that
// never come up for acceptance. So the community helper looks, says passed or not with one sentence, and that is all they may do.
const CHECKS_A_DAY = 3, BUSY_CARDS = 2;
const checksToday = async (client, desk, actor) => (await client.query(`SELECT COUNT(*)::int AS n FROM ${ACTION_TABLE} WHERE actor = $1 AND result = 'ok' AND at >= $2
    AND role = 'community' AND action IN ('check', 'accept', 'return')`, [actor, new Date(dayStart(desk.now()))])).rows[0].n;
// The backup steps in for everything once the first one has no allowance left; otherwise they only look at what the first one works on.
async function covering(pool, desk, usageOf) {
    return !desk.community || (!!usageOf && spentOut(await usageOf(pool, desk.community, desk.now)));
}
// { own } = may only be a first look that the holder repeats; null = not theirs to check.
async function mayCheck(client, desk, actor, task, cover) {
    if (!social.isSocial(task)) return null;
    if (social.rank(task) === social.PEOPLE) return actor === desk.communityBackup ? { own: false } : null;
    const own = !await outsider(client, actor, task) || social.namedIn(task.title, actor);
    if (actor !== desk.communityBackup) return own ? null : { own: false };
    if (cover) return { own };
    return own || task.claimed_by !== desk.community ? null : { own: false };
}
async function nextCheck(pool, desk, actor, { usageOf } = {}) {
    if (usageOf && spentOut(await usageOf(pool, actor, desk.now))) return nothing(pool, desk, actor, '每週用量用完、額外額度也不到 10 億，先不核對，由替補接手。');
    const wait = social.waitMinutes(actor, desk.now());
    if (wait) return nothing(pool, desk, actor, '現在是另一位的臉書時段，' + wait + ' 分鐘後再來拿。');
    const cover = await covering(pool, desk, usageOf);
    const picked = await transaction(pool, async client => {
        await client.query('SELECT pg_advisory_xact_lock(29424734)');
        await sweep(client, desk);
        const done = await checksToday(client, desk, actor);
        if (done >= CHECKS_A_DAY) return { hint: '今天已經核對 ' + done + ' 張，夠了，其他的明天再來。' };
        const hand = (await client.query(`SELECT COUNT(*)::int AS n FROM ${TASK_TABLE} WHERE claimed_by = $1 AND status IN ('claimed', 'coding', 'verifying') AND NOT COALESCE(routine, FALSE)`, [actor])).rows[0].n;
        if (hand >= BUSY_CARDS) return { hint: '你手上有 ' + hand + ' 件還沒做完，先做那些，這次不給核對。' };
        const rows = (await client.query(`SELECT t.*, (SELECT MAX(at) FROM ${ACTION_TABLE} a WHERE a.task_id = t.id AND a.action = 'check' AND a.result = 'ok') AS checked_at FROM ${TASK_TABLE} t
            WHERE t.status NOT IN ('accepted', 'cancelled', 'open') AND t.kind <> 'code'
                AND NOT EXISTS (SELECT 1 FROM ${LOCK_TABLE} l WHERE l.task_id = t.id AND l.expires_at > $1 AND l.actor <> $2)
                AND NOT EXISTS (SELECT 1 FROM ${ACTION_TABLE} s WHERE s.task_id = t.id AND s.actor = $2 AND s.action = 'skip' AND s.result = 'ok' AND s.at > $3)`,
        [new Date(desk.now()), actor, new Date(desk.now() - DAY)])).rows
            .filter(task => !(msOf(task.checked_at) >= dayStart(desk.now())))
            .sort((a, b) => social.rank(a) - social.rank(b) || (msOf(a.checked_at) ?? 0) - (msOf(b.checked_at) ?? 0) || Number(a.id) - Number(b.id));
        for (const task of rows) {
            const allowed = await mayCheck(client, desk, actor, task, cover);
            if (!allowed) continue;
            const id = Number(task.id), lock = await lockCard(client, desk, actor, id);
            return { card: { id, title: task.title, kind: task.kind, status: task.status, work: 'check' }, todo: social.todo(task), left: CHECKS_A_DAY - done, lock: { id: lock.id, until: lock.until },
                ...(allowed.own ? { review: '這張是你自己做的：你先查一次，總指揮會再看一次。' } : {}), previous: await previous(client, id), read: '/tasks/' + id,
                hint: '先 GET /tasks/' + id + ' 讀完，再打開頁面核對，然後 POST /desk/cards/' + id + '/check { passed: true 或 false, reason: 哪一頁看到多少、卡上多少，寫成一句話 }。只核對，不用派工，也不用改東西。' };
        }
        return { hint: '現在沒有要核對的社群卡。' };
    });
    return picked.card ? picked : nothing(pool, desk, actor, picked.hint);
}
async function check(pool, desk, actor, taskId, body, { usageOf, sendMessage = mailbox.sendMessage } = {}) {
    const reason = textOf(body && body.reason, 'reason'), cover = await covering(pool, desk, usageOf);
    await mailbox.prepare(pool);
    return guarded(pool, desk, actor, { taskId, action: 'check', reason }, () => transaction(pool, async client => {
        if (!body || typeof body.passed !== 'boolean') stop('DESK_SHAPE', { field: 'passed', hint: 'passed 填 true（對得上）或 false（對不上），reason 寫看到什麼。', example: { passed: false, reason: '社團顯示 9 位成員，名單只有 7 位' } });
        // 12/29: the first check said 「3;0,0,30;0,0,30」. Numbers without words cannot be looked at again by anybody.
        if (!social.readable(reason)) stop('DESK_REASON', { reason: 'words_needed', field: 'reason', hint: '寫成看得懂的一句話：哪一頁、看到多少、卡上多少。只有數字別人看不懂。', example: { passed: true, reason: '抽 3 位：第 1 位貼文下留言 2 則、點數表 2 點，對得上；另外 2 位都是 0' } });
        const task = (await client.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1 AND status NOT IN ('accepted', 'cancelled') FOR UPDATE`, [taskId])).rows[0];
        if (!task) stop('DESK_NOT_FOUND', { hint: '找不到這張卡，或已經結案。' });
        const role = roleOf(desk, actor);
        const allowed = role === 'community' ? await mayCheck(client, desk, actor, task, cover) : social.isSocial(task) ? { own: !await outsider(client, actor, task) } : null;
        if (!allowed) stop('DESK_FORBIDDEN', { reason: social.isSocial(task) ? 'own_card' : 'not_social', hint: social.isSocial(task) ? '這張是你做的，或輪不到你核對，由另一位或總指揮來看。' : '這張不是社群的卡，你只核對社群的卡。' });
        if (role === 'community' && await checksToday(client, desk, actor) >= CHECKS_A_DAY) stop('DESK_INELIGIBLE', { reason: 'daily_limit', hint: '今天已經核對 ' + CHECKS_A_DAY + ' 張，夠了。' });
        const step = await begin(client, desk, actor, { taskId, action: 'check', reason, ...metaOf(body), strict: false });
        const { passed } = body, again = role === 'community' && (allowed.own || actor === desk.communityBackup && cover);
        await client.query(`INSERT INTO ${EVENT_TABLE} (task_id, actor, from_status, to_status, note, at) VALUES ($1, $2, $3, $3, $4, clock_timestamp())`,
            [taskId, actor, task.status, '【社群核對】' + (passed ? '對得上' : '對不上') + '：' + reason + (again ? '（請總指揮再看一次）' : '')]);
        await client.query(`UPDATE ${TASK_TABLE} SET updated_at = clock_timestamp() WHERE id = $1`, [taskId]);
        await finish(client, desk, step, { detail: { passed, ...(again ? { review: true } : {}) } });
        await unlock(client, taskId, actor);
        if ((!passed || again) && desk.holder && desk.holder !== actor) {
            await sendMessage(client, actor, { to: desk.holder, type: 'info', re: 'task:' + taskId, body: '社群核對：看板 #' + taskId + (passed ? ' 對得上，請再看一次：' : ' 對不上，請處理：') + reason }, { now: desk.now, alreadyPrepared: true });
        }
        return { recorded: true, passed, hint: '記下了。' + (passed ? '' : '已經告訴總指揮，你不用自己改。') };
    }));
}
// 總指揮每天抽 10 張副指揮驗過的卡重看: the same ten all day, so asking twice shows what is left.
// One accepted within two minutes of starting on it is always looked at again, on top of the ten (2026-12-29 #1342: 7 seconds).
const QUICK_SECONDS = 120;
async function audits(pool, at) {
    const from = dayStart(at);
    const done = (await pool.query(`SELECT detail->>'of' AS of FROM ${ACTION_TABLE} WHERE action = 'audit' AND at >= $1`, [new Date(from)])).rows.map(row => Number(row.of));
    const began = `(SELECT MAX(k.at) FROM ${ACTION_TABLE} k WHERE k.task_id = a.task_id AND k.actor = a.actor AND k.action = 'take' AND k.id < a.id)`;
    const rows = (await pool.query(`SELECT a.id, a.task_id, a.actor, a.at, a.reason, t.title, EXTRACT(EPOCH FROM a.at - ${began})::float8 AS took FROM ${ACTION_TABLE} a JOIN ${TASK_TABLE} t ON t.id = a.task_id
        WHERE a.action = 'accept' AND a.result = 'ok' AND a.role = 'deputy' AND a.at >= $1
            AND t.title NOT LIKE '%【測試】%'
            AND NOT EXISTS (SELECT 1 FROM ${ACTION_TABLE} o WHERE o.action = 'audit' AND o.detail->>'of' = a.id::text)
        ORDER BY md5(a.id::text || $2)`, [new Date(from - DAY), String(from)])).rows.map(row => ({ ...row, quick: row.took === null || row.took < QUICK_SECONDS }));
    const chosen = [...rows.filter(row => row.quick), ...rows.filter(row => !row.quick).slice(0, Math.max(0, AUDITS_A_DAY - done.length))];
    return { wanted: AUDITS_A_DAY, done: done.length, cards: chosen.map(row => ({ id: numberOf(row.task_id), title: row.title, by: row.actor, at: msOf(row.at), reason: row.reason,
        ...(row.took === null ? {} : { tookSeconds: Math.round(row.took) }), ...(row.quick ? { why: '從開始看到驗收不到 2 分鐘' } : {}) })) };
}
async function audit(pool, actor, role, taskId, body, at) {
    const reason = textOf(body && body.reason, 'reason');
    if (!body || typeof body.passed !== 'boolean' || !reason) stop('DESK_SHAPE', { hint: 'passed 填 true（真的有過）或 false（其實沒過），reason 寫一句看到什麼。', example: { passed: false, reason: '手機版按鈕按不到' } });
    return transaction(pool, async client => {
        await client.query('SELECT pg_advisory_xact_lock(29424734)');
        const of = (await client.query(`SELECT a.id, a.actor FROM ${ACTION_TABLE} a WHERE a.task_id = $1 AND a.action = 'accept' AND a.result = 'ok' AND a.role = 'deputy'
            AND NOT EXISTS (SELECT 1 FROM ${ACTION_TABLE} o WHERE o.action = 'audit' AND o.detail->>'of' = a.id::text) ORDER BY a.id DESC LIMIT 1`, [taskId])).rows[0];
        if (!of) stop('DESK_NOT_FOUND', { hint: '這張沒有副指揮的驗收可以抽查，或已經抽查過。' });
        if (of.actor === actor) stop('DESK_FORBIDDEN', { hint: '自己驗的卡不能自己抽查。' });
        await write(client, { at: new Date(at), actor, role, action: 'audit', taskId, reason, result: 'ok', detail: { of: numberOf(of.id), by: of.actor, passed: body.passed } });
        return { recorded: true };
    });
}
// Cards being handled now, for the board: { [taskId]: { by, since, until } }.
async function handling(pool, desk, taskId = null) {
    if (!desk) return new Map();
    const rows = (await pool.query(`SELECT * FROM ${LOCK_TABLE} WHERE expires_at > $1 AND actor = ANY($2) AND ($3::bigint IS NULL OR task_id = $3::bigint)`,
        [new Date(desk.now()), people(desk), taskId])).rows;
    return new Map(rows.map(row => [numberOf(row.task_id), { by: row.actor, since: msOf(row.acquired_at), until: msOf(row.expires_at), ...(row.offered_at ? { offered: true } : {}) }]));
}

// ---- looking back ---------------------------------------------------------------------------------------------------
const presentAction = row => ({ id: numberOf(row.id), at: msOf(row.at), actor: row.actor, role: row.role, action: row.action, taskId: numberOf(row.task_id), lockId: numberOf(row.lock_id),
    seenEvent: numberOf(row.seen_event), latestEvent: numberOf(row.latest_event), basis: row.basis, reason: row.reason, prevId: numberOf(row.prev_id), result: row.result,
    code: row.code, detail: row.detail, eventId: numberOf(row.event_id), commandId: numberOf(row.command_id), spentMs: numberOf(row.spent_ms) });
const presentEvent = row => ({ id: numberOf(row.id), taskId: numberOf(row.task_id), actor: row.actor, from: row.from_status, to: row.to_status, note: row.note, at: msOf(row.at),
    ...(row.waiting_on !== undefined ? { waitingOn: row.waiting_on } : {}), ...(row.routine !== undefined ? { routine: row.routine === true } : {}) });
async function timeline(pool, taskId) {
    await prepare(pool);
    const task = (await pool.query(`SELECT * FROM ${TASK_TABLE} WHERE id = $1`, [taskId])).rows[0];
    if (!task) stop('DESK_NOT_FOUND', { hint: '找不到這張卡。' });
    const events = (await pool.query(`SELECT * FROM ${EVENT_TABLE} WHERE task_id = $1 ORDER BY id`, [taskId])).rows.map(presentEvent);
    const actions = (await pool.query(`SELECT * FROM ${ACTION_TABLE} WHERE task_id = $1 ORDER BY id`, [taskId])).rows.map(presentAction);
    return { task: { id: taskId, title: task.title, status: task.status }, ...review.timeline(events, actions) };
}
async function stats(pool, from, to, shift = SHIFT) {
    await prepare(pool);
    // Routine cards never finish, so they are left out. Events before the window are needed too: a card accepted today may have been waiting since yesterday.
    // waiting_on／routine 一起帶（看板卡 1570 每日數字分等誰、例行卡不算）；waiting_on 是卡現在的值，舊段照這個分。
    const events = (await pool.query(`SELECT e.id, e.task_id, e.actor, e.from_status, e.to_status, LEFT(e.note, 200) AS note, e.at,
            t.waiting_on, COALESCE(t.routine, FALSE) AS routine
        FROM ${EVENT_TABLE} e JOIN ${TASK_TABLE} t ON t.id = e.task_id
        WHERE e.at < $2 AND e.task_id IN (SELECT e2.task_id FROM ${EVENT_TABLE} e2 JOIN ${TASK_TABLE} t2 ON t2.id = e2.task_id
            WHERE e2.at >= $1 AND e2.at < $2 AND NOT COALESCE(t2.routine, FALSE)) ORDER BY e.id`, [new Date(from), new Date(to)])).rows.map(presentEvent);
    const actions = (await pool.query(`SELECT * FROM ${ACTION_TABLE} WHERE at >= $1 AND at < $2 ORDER BY id`, [new Date(from), new Date(to)])).rows.map(presentAction);
    return { from, to, ...review.stats(events, actions, from, to, { shift }) };
}
// 看板卡 1570 每日數字：總覽「今日卡住數字」一般登入席位也要看得到（驗的人親核），
// 只送 blockedSplit 兩種卡住的件數／等誰／中位數；其餘 desk 統計仍只有總指揮和副指揮能看。
const blockedDailyOf = value => ({ blockedSplit: value && value.blockedSplit ? value.blockedSplit : null });

// Every refused step, newest first: which form, which field, when. Read by the Mac side to find what keeps being refused.
async function refusals(pool, from, to) {
    await prepare(pool);
    return (await pool.query(`SELECT id, at, actor, role, action, task_id, code, detail, reason FROM ${ACTION_TABLE}
        WHERE result = 'refused' AND at >= $1 AND at < $2 ORDER BY id DESC LIMIT 1000`, [new Date(from), new Date(to)])).rows
        .map(row => ({ id: numberOf(row.id), at: msOf(row.at), actor: row.actor, role: row.role, action: row.action, taskId: numberOf(row.task_id), code: row.code, detail: row.detail, reason: row.reason }));
}

// 每天算一次：要不要建議停。Baseline = the three whole days before the trial began, unless the caller names another stretch.
// 副手還沒動手的那幾天標明不算 (2026-12-29); every helper gets a line of their own, with the reason when it says 0.
async function daily(pool, day, base) {
    let [from, to] = base;
    const row = (await pool.query(`SELECT * FROM ${ROSTER_TABLE} WHERE id = 1`)).rows[0];
    const shift = row && row.shift_from !== null ? [row.shift_from, row.shift_to] : SHIFT;
    if (from === null) {
        if (!row || !row.started_at) stop('DESK_SHAPE', { hint: '試行還沒開過，請給 baseFrom、baseTo。' });
        to = dayStart(msOf(row.started_at)); from = to - 3 * DAY;
    }
    const [today, before] = [await stats(pool, day, day + DAY, shift), await stats(pool, from, to, shift)];
    const first = row ? msOf(row.first_act_at) : null, counted = first !== null && day + DAY > first;
    const helpers = !row ? [] : [...row.muses.map(who => ({ who, scope: 'deputy' })), ...(row.community ? [{ who: row.community, scope: 'community' }] : [])]
        .map(one => ({ ...one, ...review.helper(one.who, today) }));
    const judged = review.verdict(today, before);
    return { day: today, baseline: before, helpers, flow: await flow.daily(pool, day, day + DAY), shift, firstActAt: first, counted,
        ...(counted ? judged : { suggestStop: false, reasons: [], notJudged: [], summary: '副手沒動，這天不算' }) };
}

// ---- routes ---------------------------------------------------------------------------------------------------------
function mount(router, { getPool, secret, isAdmin, sessionIdentity, isReady = () => true, version, disabled, now = Date.now,
    getHolder = async () => null, handbook, usageOf, fetcher, log = console } = {}) {
    const api = express.Router();
    const guard = work => async (req, res, next_) => {
        try { return await work(req, res, next_); }
        catch (error) {
            if (error.desk) {
                if (error.detail && error.detail.retryAfterSeconds) res.set('Retry-After', String(error.detail.retryAfterSeconds));
                return res.status(error.status).json({ success: false, error: error.code, ...(error.detail ? { detail: error.detail } : {}) });
            }
            log.error('[AiHankAppsHub] deputy desk request failed');
            return res.status(503).json({ success: false, error: 'DESK_UNAVAILABLE' });
        }
    };
    const json = express.json({ limit: '16kb' });
    const enter = guard(async (req, res, next_) => {
        const match = /^Bearer\s+(\S+)$/i.exec(String(req.get('authorization') || '').trim());
        const actor = (match && mailbox.identify(secret, match[1], { version, disabled }))
            || (typeof sessionIdentity === 'function' ? sessionIdentity(req) : null) || (await isAdmin?.(req) ? 'admin' : null);
        if (!actor) stop('DESK_UNAUTHORIZED');
        if (!isReady()) return res.status(503).json({ success: false, error: 'DESK_UNAVAILABLE' });
        req.deskActor = actor;
        req.deskHolder = await getHolder();
        req.desk = await current(getPool(), req.deskHolder, now, usageOf);
        return json(req, res, error => (error ? res.status(400).json({ success: false, error: 'DESK_SHAPE', detail: { reason: 'invalid_json' } }) : next_()));
    });
    api.use(['/desk', '/seat/deputies'], enter);
    const working = req => {
        if (!req.desk) stop('DESK_OFF', { hint: '現在沒有副指揮試行，照原本的方式由總指揮一個人處理。' });
        if (!['holder', 'deputy'].includes(roleOf(req.desk, req.deskActor))) stop('DESK_FORBIDDEN', { hint: isCommunity(req.desk, req.deskActor) ? '社群副指揮只有三件事：POST /desk/next 拿一張、POST /desk/cards/<卡號>/check 寫結果、用 /pass 跳過。' : '只有總指揮和副指揮能用。' });
    };
    const helping = req => { if (!isCommunity(req.desk, req.deskActor)) working(req); };
    // Reading back what happened: anyone who supervises now, plus the Mac side, also after the trial ended.
    const reader = req => {
        if (!['commander', 'console', 'admin', req.deskHolder].includes(req.deskActor) && !isDeputy(req.desk, req.deskActor)) stop('DESK_FORBIDDEN', { hint: '只有總指揮和副指揮能看。' });
    };
    const idOf = value => { const id = Number(value); if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) stop('DESK_NOT_FOUND'); return id; };
    api.get('/seat/deputies', guard(async (req, res) => res.json({ success: true, deputies: presentDesk(req.desk) })));
    api.post('/seat/deputies', guard(async (req, res) => res.json({ success: true,
        deputies: await setRoster(getPool(), req.deskActor, req.body, { holder: req.deskHolder, now, disabled, handbook: handbook && (muses => handbook(getPool(), muses)) }) })));
    api.get('/desk/queue', guard(async (req, res) => { working(req); res.json({ success: true, cards: await queue(getPool(), req.desk, req.deskActor) }); }));
    api.post('/desk/next', guard(async (req, res) => { helping(req); res.json({ success: true, ...await next(getPool(), req.desk, req.deskActor, { usageOf, fetcher }) }); }));
    api.post('/desk/cards/:id/pass', guard(async (req, res) => { helping(req); res.json({ success: true, ...await pass(getPool(), req.desk, req.deskActor, idOf(req.params.id), req.body) }); }));
    api.post('/desk/cards/:id/check', guard(async (req, res) => { helping(req); res.json({ success: true, ...await check(getPool(), req.desk, req.deskActor, idOf(req.params.id), req.body, { usageOf }) }); }));
    const mac = req => ['commander', 'admin'].includes(req.deskActor) && req.desk;
    api.get('/desk/snooze', guard(async (req, res) => { if (!mac(req)) working(req); res.json({ success: true, cards: await snoozed(getPool(), req.desk) }); }));
    api.post('/desk/snooze', guard(async (req, res) => { if (!mac(req)) working(req); res.json({ success: true, ...await snooze(getPool(), req.desk, req.deskActor, req.body) }); }));
    // Deputies cannot see which of their cards will be looked at again.
    const auditor = req => {
        const role = ['commander', 'admin'].includes(req.deskActor) ? req.deskActor : req.deskHolder && req.deskActor === req.deskHolder ? 'holder' : null;
        if (!role) stop('DESK_FORBIDDEN', { hint: '抽查由總指揮做。' });
        return role;
    };
    api.get('/desk/audits', guard(async (req, res) => { auditor(req); await prepare(getPool()); res.json({ success: true, ...await audits(getPool(), now()) }); }));
    api.post('/desk/cards/:id/audit', guard(async (req, res) => { const role = auditor(req); await prepare(getPool()); res.json({ success: true, ...await audit(getPool(), req.deskActor, role, idOf(req.params.id), req.body, now()) }); }));
    api.post('/desk/cards/:id/take', guard(async (req, res) => { working(req); res.json({ success: true, ...await take(getPool(), req.desk, req.deskActor, idOf(req.params.id)) }); }));
    api.post('/desk/cards/:id/release', guard(async (req, res) => {
        if (!['commander', 'admin'].includes(req.deskActor) || !req.desk) working(req);
        res.json({ success: true, ...await release(getPool(), req.desk, req.deskActor, idOf(req.params.id), req.body) });
    }));
    api.get('/desk/cards/:id/timeline', guard(async (req, res) => { reader(req); res.json({ success: true, ...await timeline(getPool(), idOf(req.params.id)) }); }));
    const span = req => {
        const [from, to] = [Date.parse(req.query.from), req.query.to === undefined ? now() : Date.parse(req.query.to)];
        if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 31 * 24 * 60 * MINUTE) {
            stop('DESK_SHAPE', { hint: '給 from、to 兩個時間（最多 31 天）。', example: { from: '2026-12-25T00:00:00+08:00', to: '2026-12-28T00:00:00+08:00' } });
        }
        return [from, to];
    };
    api.get('/desk/stats', guard(async (req, res) => { reader(req); res.json({ success: true, ...await stats(getPool(), ...span(req)) }); }));
    // enter 已擋未登入；登入席位只讀得到每日卡住兩種數字，不含其他 desk 統計。
    api.get('/desk/blocked-daily', guard(async (req, res) => {
        res.json({ success: true, ...blockedDailyOf(await stats(getPool(), ...span(req))) });
    }));
    api.get('/desk/refusals', guard(async (req, res) => { reader(req); res.json({ success: true, refusals: await refusals(getPool(), ...span(req)) }); }));
    api.get('/desk/daily', guard(async (req, res) => {
        reader(req);
        const day = req.query.day === undefined ? dayStart(now()) : /^\d{4}-\d{2}-\d{2}$/.test(req.query.day) ? Date.parse(req.query.day + 'T00:00:00+08:00') : NaN;
        const base = ['baseFrom', 'baseTo'].map(key => (req.query[key] === undefined ? null : Date.parse(req.query[key])));
        if (!Number.isFinite(day) || base.some(Number.isNaN) || (base[0] === null) !== (base[1] === null) || (base[0] !== null && (base[1] <= base[0] || base[1] - base[0] > 31 * DAY))) {
            stop('DESK_SHAPE', { hint: 'day 寫日期（台北時間）；baseFrom、baseTo 要一起給。', example: { day: '2026-12-29', baseFrom: '2026-12-25T00:00:00+08:00', baseTo: '2026-12-28T00:00:00+08:00' } });
        }
        await prepare(getPool());
        res.json({ success: true, ...await daily(getPool(), day, base) });
    }));
    router.use('/', api);
}

module.exports = { SCHEMA, ERRORS, LOCK_MS, OFFER_MS, prepare, current, roleOf, isDeputy, isCommunity, offer, noted, check, snooze, presentDesk, setRoster, metaOf, textOf, guarded, begin, finish, created, saw, sawCards, boardMark,
    lookOutside, acceptChecks, requireChecks, assertOutsider, queue, next, take, release, pass, audits, daily, handling, timeline, stats, blockedDailyOf, stop, mount };
