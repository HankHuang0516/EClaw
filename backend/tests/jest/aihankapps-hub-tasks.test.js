/* global describe, test, expect, jest */
'use strict';

const express = require('express');
const request = require('./helpers/local-supertest');
const tasks = require('../../aihankapps-hub-tasks');
const mailbox = require('../../aihankapps-hub-mailbox');
const hub = require('../../aihankapps-hub');

const SECRET = 'fake-only-jwt-secret-for-task-board-in-tests';
const API = '/api/aihankapps/hub/tasks';
const ORIGIN = 'https://eclawbot.com';
const EPOCH = Date.parse('2026-12-14T07:00:00Z');
const OWN = 'muse-1';
const OTHER = 'muse-2';
const PR = 'https://github.com/example/demo/pull/42';
const SHA = '1234567890abcdef'.repeat(2) + '12345678';
const BODY = { title: '測試看板', requirements: '新增測試', acceptance: '測試通過', kind: 'code' };
const bearer = actor => ({ Authorization: 'Bearer ' + mailbox.passcode(SECRET, actor, '1') });
const auth = actor => actor === 'admin' ? { 'x-test-admin': '1', Origin: ORIGIN } : bearer(actor);
const active = ['claimed', 'coding', 'reviewing', 'verifying', 'blocked'];
const terminal = ['cancelled', 'accepted'];

// The mock emulates statement shapes and commit/rollback visibility. SQL race guarantees are the conditional
// UPDATE predicate and partial unique indexes; this mock serializes transactions but isn't a PostgreSQL test.
function fakePool(initial = {}) {
    let data = { tasks: [], events: [], mail: [], attachments: [], ...initial };
    let tail = Promise.resolve();
    let refusals = [];   // a log of its own, not part of any card
    const rows = values => ({ rows: structuredClone(values) });
    const empty = () => rows([]);
    const query = async (state, sql, args = []) => {
        sql = sql.replace(/\s+/g, ' ').trim();
        if (/^(CREATE|DROP TRIGGER|DROP INDEX|SELECT pg_advisory_xact_lock|DO \$\$|ALTER TABLE aihankapps_hub_tasks DROP CONSTRAINT|ALTER TABLE aihankapps_hub_task_attachments ADD COLUMN)/.test(sql)) return empty();
        const { tasks: board, events, mail, attachments } = state;
        if (sql.startsWith('ALTER TABLE aihankapps_hub_tasks ADD COLUMN IF NOT EXISTS waiting_on')) return empty();
        if (sql.startsWith('SELECT unavailable, reported_at FROM aihankapps_hub_muse_availability')) return rows(state.availability ? [state.availability] : []);
        if (sql.startsWith('INSERT INTO aihankapps_hub_muse_availability')) {
            if (!sql.includes('ON CONFLICT (id) DO UPDATE')) throw new Error('Expected one replaced row');
            state.availability = { unavailable: JSON.parse(args[0]), reported_by: args[1], reported_at: args[2] };
            return empty();
        }
        if (sql.startsWith('ALTER TABLE aihankapps_hub_tasks ADD COLUMN IF NOT EXISTS submitted_')) {
            for (const task of board) {
                if (task.submitted_by === undefined) task.submitted_by = null;
                if (task.submitted_coder === undefined) task.submitted_coder = null;
            }
            return empty();
        }
        if (sql === 'ALTER TABLE aihankapps_hub_tasks ADD COLUMN IF NOT EXISTS routine BOOLEAN NOT NULL DEFAULT false') {
            for (const task of board) if (task.routine === undefined) task.routine = false;
            return empty();
        }
        if (sql.startsWith('ALTER TABLE aihankapps_hub_tasks ADD COLUMN IF NOT EXISTS reviewer')) {
            for (const task of board) if (task.reviewer === undefined) task.reviewer = null;
            return empty();
        }
        if (sql === "ALTER TABLE aihankapps_hub_tasks ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'P2' CHECK (priority IN ('P0', 'P1', 'P2', 'P3'))") {
            for (const task of board) if (task.priority === undefined) task.priority = 'P2';
            return empty();
        }
        // #1338: what was written on the card about 原因／修在哪／怎麼不再發生
        if (sql.startsWith('SELECT note FROM aihankapps_hub_task_events WHERE task_id = $1 AND note ~ $2::text')) {
            return rows(events.filter(event => event.task_id === args[0] && new RegExp(args[1]).test(event.note || '')).map(event => ({ note: event.note })));
        }
        // 看板卡 1539: the checker's latest 未解釋 count note, newest first
        if (sql.startsWith('SELECT note FROM aihankapps_hub_task_events WHERE task_id = $1 AND actor = $2 AND note ~ $3')) {
            if (!sql.includes('ORDER BY id DESC LIMIT 1')) throw new Error('Expected latest check note only');
            const hit = events.filter(event => event.task_id === args[0] && event.actor === args[1] &&
                new RegExp(args[2]).test(event.note || '')).at(-1);
            return rows(hit ? [{ note: hit.note }] : []);
        }
        // 12/29 escalate-6762: a PR the writer or the console only wrote in a note
        if (sql.startsWith('SELECT 1 FROM aihankapps_hub_task_events WHERE task_id = $1 AND actor = $2 AND note ~ $3')) {
            return rows(events.some(event => event.task_id === args[0] && event.actor === args[1] && new RegExp(args[2]).test(event.note || '')) ? [{}] : []);
        }
        if (sql.startsWith('SELECT substring(note from $3::text) AS pr FROM aihankapps_hub_task_events')) {
            if (!sql.includes('actor = ANY($2)')) throw new Error('Expected only the writer, holder and console');
            const hit = events.filter(event => event.task_id === args[0] && args[1].includes(event.actor))
                .map(event => new RegExp(args[2]).exec(event.note || '')).filter(Boolean).pop();
            return rows(hit ? [{ pr: hit[0] }] : []);
        }
        if (sql.startsWith('SELECT id, title, kind, status FROM aihankapps_hub_tasks')) {
            // In hand only: claimed by the Muse, or coding with the Muse as coder (Dot-coding cards wait on Dot).
            // 12/18 急件 938: routine cards hold no slot — only when the real SQL says so.
            const skipRoutine = sql.includes('AND NOT COALESCE(routine, false)');
            return rows(board.filter(task => (args[1] == null || task.id !== args[1]) && !(skipRoutine && task.routine) &&
                ((task.status === 'claimed' && task.claimed_by === args[0]) ||
                    (task.status === 'coding' && (task.coder ?? task.claimed_by) === args[0])))
                .map(task => ({ id: task.id, title: task.title, kind: task.kind, status: task.status })));
        }
        // 12/21 急件 3436：改派前查名額、409 附替代人選
        if (sql.startsWith('SELECT id, title, kind, status, claimed_by, coder FROM aihankapps_hub_tasks')) {
            if (!sql.includes("status IN ('claimed', 'coding')") || !sql.includes('NOT COALESCE(routine, false)')) throw new Error('Expected hands-on, non-routine cards');
            return rows(board.filter(task => ['claimed', 'coding'].includes(task.status) && !task.routine)
                .map(task => ({ id: task.id, title: task.title, kind: task.kind, status: task.status, claimed_by: task.claimed_by, coder: task.coder })));
        }
        if (sql.startsWith('SELECT actor, MAX(at) AS last_at FROM aihankapps_hub_task_events')) {
            if (!sql.includes("interval '24 hours'") || !sql.includes('GROUP BY actor')) throw new Error('Expected 24-hour activity per actor');
            const last = new Map();
            for (const event of events) if (!last.has(event.actor) || last.get(event.actor) < event.at) last.set(event.actor, event.at);
            return rows([...last].map(([actor, at]) => ({ actor, last_at: at })));
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_task_attachments')) {
            const [taskId, filename, mime, size, bytes, uploadedBy, sha256] = args;
            const row = { id: attachments.length + 1, task_id: taskId, filename, mime, size,
                data: bytes, uploaded_by: uploadedBy, created_at: new Date(EPOCH), sha256, removed_at: null };
            attachments.push(row);
            const { data: _bytes, ...meta } = row;
            return rows([meta]);
        }
        if (sql.startsWith('SELECT COUNT(*)::int AS n')) {
            // Pictures and clips are counted apart, and only when the real SQL says so.
            const mine = attachments.filter(row => row.task_id === args[0] && (!sql.includes('data IS NOT NULL') || row.data) &&
                (!sql.includes('data IS NULL') || !row.data) && (!sql.includes("mime = 'video/mp4'") || row.mime === 'video/mp4') &&
                (!sql.includes("mime <> 'video/mp4'") || row.mime !== 'video/mp4'));
            return rows([{ n: mine.length, total: mine.reduce((sum, row) => sum + row.size, 0) }]);
        }
        if (sql.startsWith('SELECT substring(data FROM $2::int FOR $3::int) AS part')) {
            const row = attachments.find(item => item.id === args[0]);
            if (!row) return empty();
            state.pieces = [...(state.pieces || []), args[2]];
            return rows([{ part: row.data ? Buffer.from(row.data).subarray(args[1] - 1, args[1] - 1 + args[2]) : null }]);
        }
        if (sql.startsWith('SELECT id, uploaded_by, (data IS NOT NULL) AS here FROM aihankapps_hub_task_attachments WHERE task_id = $1 AND sha256 = $2')) {
            return rows(attachments.filter(row => row.task_id === args[0] && row.sha256 === args[1] && row.mime === 'video/mp4')
                .map(row => ({ id: row.id, uploaded_by: row.uploaded_by, here: row.data != null })).sort((a, b) => b.here - a.here || a.id - b.id));
        }
        if (sql.includes('data IS NOT NULL AS stored')) {
            if (!sql.includes("mime = 'video/mp4'")) throw new Error('Expected clips only');
            return rows(attachments.filter(row => row.task_id === args[0] && row.id === args[1] && row.mime === 'video/mp4')
                .map(({ data: bytes, ...meta }) => ({ ...meta, stored: !!bytes })));
        }
        if (sql.startsWith('UPDATE aihankapps_hub_task_attachments SET filename = $2')) {
            const row = attachments.find(item => item.id === args[0]);
            if (row.archive_id) row.replaced_archive_ids = [...(row.replaced_archive_ids || []), row.archive_id];
            Object.assign(row, { filename: args[1], mime: args[2], size: args[3], data: args[4] });
            for (const column of ['archive_id', 'archive_sha256', 'archive_mime', 'archived_at']) if (sql.includes(column + ' = NULL')) row[column] = null;
            const { data: _bytes, ...meta } = row;
            return rows([meta]);
        }
        if (sql.includes('FROM aihankapps_hub_task_attachments')) {
            const noCleared = sql.includes("(mime <> 'video/mp4' OR data IS NOT NULL)");
            const found = attachments.filter(row => row.task_id === args[0] &&
                (args[1] === undefined || row.id === args[1]) && !(noCleared && row.mime === 'video/mp4' && !row.data));
            return rows(sql.includes(', data,') ? found : found.map(({ data: _bytes, ...meta }) => meta));
        }
        if (sql.startsWith('SELECT * FROM aihankapps_hub_tasks WHERE created_by = $1 AND title = $2')) {
            // 12/19 escalate 1761: idempotent create. Only pools built with { dedupe: true } model it, so the
            // older tests that create the same BODY twice on purpose keep getting two cards.
            if (!state.dedupe) return empty();
            if (!sql.includes("status NOT IN ('accepted', 'cancelled')") || !sql.includes("interval '10 minutes'")) throw new Error('Expected open-card 10-minute duplicate window');
            const [actor, title, requirements] = args;
            return rows(board.filter(task => task.created_by === actor && task.title === title &&
                (task.requirements ?? null) === (requirements ?? null) && !['accepted', 'cancelled'].includes(task.status))
                .sort((a, b) => b.id - a.id).slice(0, 1));
        }
        const item = board.find(task => task.id === args[0]);
        if (sql.startsWith('INSERT INTO aihankapps_hub_tasks ')) {
            const [title, requirements, acceptance, kind, repo, createdBy, priority, coder, reviewer] = args;
            const task = { id: board.length + 1, title, requirements, acceptance, kind, repo, priority, created_by: createdBy,
                status: 'open', claimed_by: null, coder: coder ?? null, reviewer: reviewer ?? null, routine: false, pr_urls: [], merge_sha: null, evidence: null,
                blocked_from: null, blocked_by: null, submitted_by: null, submitted_coder: null, created_at: new Date(EPOCH), updated_at: new Date(EPOCH) };
            board.push(task);
            return rows([task]);
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_task_events')) {
            const [taskId, actor, from, to, note] = args;
            const at = new Date(EPOCH + events.length);
            events.push({ id: events.length + 1, task_id: taskId, actor, from_status: from, to_status: to, note, at });
            return rows([{ at }]);
        }
        if (sql.startsWith('SELECT note, from_status, to_status, at,')) {
            // 12/22: idempotent note, the actor's latest entry on the card
            if (!sql.includes("interval '10 minutes'") || !sql.includes('ORDER BY id DESC LIMIT 1')) throw new Error('Expected 10-minute duplicate window on the latest entry');
            const mine = events.filter(event => event.task_id === args[0] && event.actor === args[1]).at(-1);
            return rows(mine ? [{ ...mine, recent: state.oldNotes !== true }] : []);
        }
        if (sql.startsWith('SELECT * FROM aihankapps_hub_task_events')) {
            const found = events.filter(event => event.task_id === args[0] && event.id === args[1]);
            return rows(found);
        }
        if (sql.startsWith('SELECT * FROM aihankapps_hub_tasks')) return rows(item ? [item] : []);
        if (sql.startsWith('SELECT 1 FROM aihankapps_hub_tasks')) return rows(item ? [{}] : []);
        if (sql.startsWith('SELECT t.*,') || sql.startsWith('SELECT t.id, t.title,')) {
            // The plain list names its columns: whatever it does not name does not come back, and the
            // long text of a finished card comes back empty only when the real SQL says so.
            const picked = task => sql.startsWith('SELECT t.*,') ? task : Object.fromEntries(Object.entries(task)
                .filter(([key]) => sql.includes('t.' + key + ',') || sql.includes(' END AS ' + key))
                .map(([key, value]) => [key, ['accepted', 'cancelled'].includes(task.status) &&
                    sql.includes(`CASE WHEN t.status IN ('accepted', 'cancelled') THEN NULL ELSE t.${key} END AS ${key}`) ? null : value]));
            const withEvents = task => {
                const log = events.filter(event => event.task_id === task.id);
                return { ...picked(task), last_event_at: log.at(-1)?.at, events: log,
                    blocked_reason: task.status === 'blocked'
                        ? log.filter(event => event.to_status === 'blocked' && event.from_status !== event.to_status).at(-1)?.note
                        : null };
            };
            if (sql.includes('json_agg')) return rows(item ? [withEvents(item)] : []);
            const [status, actor] = args;
            return rows(board.filter(task => (!status || task.status === status) &&
                (!actor || [task.claimed_by, task.coder, task.reviewer, task.created_by].includes(actor)))
                .sort((a, b) => {
                    if (!sql.includes("ORDER BY CASE t.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END, t.updated_at DESC, t.id DESC")) {
                        throw new Error('Expected priority/updated timestamp/id ordering');
                    }
                    return a.priority.localeCompare(b.priority) || b.updated_at - a.updated_at || b.id - a.id;
                }).map(withEvents));
        }
        if (sql.startsWith('UPDATE aihankapps_hub_tasks')) {
            if (!item) return empty();
            const next = { ...item, updated_at: new Date(EPOCH + events.length) };
            if (sql.includes("WHERE id = $1 AND status = 'open'")) {
                if (item.status !== 'open') return empty();
                next.status = 'claimed';
                next.claimed_by = args[1];
            } else if (sql.startsWith('UPDATE aihankapps_hub_tasks t SET updated_at = $2')) {
                item.updated_at = args[1];
                const reason = item.status === 'blocked' ? events.filter(event => event.task_id === item.id &&
                    event.to_status === 'blocked' && event.from_status !== event.to_status).at(-1)?.note : null;
                return rows([{ ...item, blocked_reason: reason }]);
            } else if (sql.startsWith('UPDATE aihankapps_hub_tasks t SET waiting_on = $2')) {
                Object.assign(item, { waiting_on: args[1], updated_at: args[2] });
                return rows([{ ...item, blocked_reason: events.filter(event => event.task_id === item.id &&
                    event.to_status === 'blocked' && event.from_status !== event.to_status).at(-1)?.note }]);
            } else if (sql.includes('SET title = $2, requirements = $3, acceptance = $4')) {
                [next.title, next.requirements, next.acceptance] = args.slice(1);
            } else if (sql.includes('SET routine = $2')) {
                next.routine = args[1];
            } else if (sql.includes('SET pr_urls = $2')) {
                next.pr_urls = args[1];
            } else if (sql.includes('SET coder = $2, reviewer = $3, claimed_by = $4')) {
                [next.coder, next.reviewer, next.claimed_by, next.blocked_by, next.submitted_by, next.submitted_coder] = args.slice(1);
                if (args.length > 7) next.requirements = args[7];
            } else {
                [next.status, next.coder, next.pr_urls, next.merge_sha, next.evidence, next.blocked_from, next.blocked_by, next.reviewer,
                    next.submitted_by, next.submitted_coder, next.waiting_on, next.claimed_by] = args.slice(1);
            }
            const conflicting = board.filter(other => other.id !== next.id);
            // 12/17: only Dot keeps a database-enforced single coding card; Muse slots are checked at claim.
            if (next.status === 'coding' && next.coder === 'dot' &&
                conflicting.some(other => other.status === 'coding' && other.coder === 'dot')) {
                throw Object.assign(new Error('unique'), { code: '23505', constraint: 'aihankapps_hub_tasks_one_dot_coder' });
            }
            Object.assign(item, next);
            return rows([item]);
        }
        if (sql.startsWith('SELECT COUNT(*)::int AS n, MIN(created_at) AS oldest FROM aihankapps_hub_messages')) return rows([{ n: mail.length, oldest: null }]);
        if (sql.startsWith('INSERT INTO aihankapps_hub_messages')) {
            mail.push(args);
            return rows([{ id: mail.length, created_at: new Date(EPOCH) }]);
        }
        // 2026-12-31 急件 8642: refusals live outside any transaction and never decide an answer
        if (sql.startsWith('INSERT INTO aihankapps_hub_task_refusals')) {
            const [actor, task_id, action, code, reason, from_status, to_status, at] = args;
            refusals.push({ id: refusals.length + 1, actor, task_id, action, code, reason, from_status, to_status, at });
            return empty();
        }
        if (sql.startsWith('DELETE FROM aihankapps_hub_task_refusals')) { refusals = refusals.filter(row => row.at >= args[0]); return empty(); }
        if (sql.startsWith('SELECT id, actor, task_id, action, code, reason, from_status, to_status, at FROM aihankapps_hub_task_refusals')) return rows(refusals.filter(row => row.at >= args[0]).reverse());
        throw new Error('Unexpected task SQL');
    };
    return {
        get data() { return data; },
        get refusals() { return refusals; },
        query: (...args) => query(data, ...args),
        async connect() {
            const previous = tail;
            let release;
            tail = new Promise(resolve => { release = resolve; });
            await previous;
            let staged;
            return {
                async query(sql, args) {
                    if (sql === 'BEGIN') { staged = structuredClone(data); return empty(); }
                    if (sql === 'COMMIT') { data = staged; return empty(); }
                    if (sql === 'ROLLBACK') { staged = null; return empty(); }
                    return query(staged, sql, args);
                },
                release,
            };
        },
    };
}

async function setup(options = {}) {
    const pool = options.pool || fakePool();
    const app = express();
    const router = express.Router();
    const log = { error: jest.fn() };
    tasks.mount(router, {
        getPool: () => pool, secret: SECRET, version: '1',
        isAdmin: async req => req.get('x-test-admin') === '1' &&
            (['GET', 'HEAD'].includes(req.method) || req.get('origin') === ORIGIN),
        disabled: options.disabled || new Set(), now: options.now || (() => EPOCH),
        isReady: options.isReady, sendMessage: options.sendMessage, log,
        getHolder: async () => options.holder || null,
    });
    // Simulate backend/index.js: a default express.json() (100 kb) mounted ahead of the hub router.
    if (options.globalJson) app.use(express.json());
    app.use('/api/aihankapps/hub', router);
    return { client: await request(app), pool, log };
}

const create = (client, actor = 'commander', body = BODY) => client.post(API).set(auth(actor)).send(body);
const claim = (client, id, actor = OWN) => client.post(API + '/' + id + '/claim').set(auth(actor));
const move = (client, id, actor, to, extra = {}) => client.post(API + '/' + id + '/transition').set(auth(actor)).send({ to, ...extra });
const detail = (client, id, actor = 'duet-ro') => client.get(API + '/' + id).set(auth(actor));

describe('task board transition graph', () => {
    const task = { id: 1, kind: 'code', claimed_by: OWN, coder: 'dot', pr_urls: [], blocked_by: 'dot', blocked_from: 'coding' };
    const rows = [
        ['claimed', 'coding', OWN, 'coding', 'info'],
        // #167: claimed may attach a PR and go straight to reviewing (assignee/coder/seat).
        ['claimed', 'reviewing', OWN, 'reviewing', null],
        ['claimed', 'reviewing', 'dot', 'reviewing', 'review'],
        ['claimed', 'reviewing', 'commander', 'reviewing', 'review'],
        ['claimed', 'reviewing', 'admin', 'reviewing', 'review'],
        ['coding', 'reviewing', 'dot', 'reviewing', 'review'],
        // #49 gap 1: after Dot delivers, the assignee or the commander takes the card over from coding.
        ['coding', 'reviewing', OWN, 'reviewing', null],
        ['coding', 'verifying', OWN, 'verifying', null],
        ['coding', 'awaiting_acceptance', OWN, 'awaiting_acceptance', 'done'],
        ['coding', 'reviewing', 'commander', 'reviewing', 'info'],
        ['coding', 'verifying', 'commander', 'verifying', 'info'],
        ['coding', 'awaiting_acceptance', 'commander', 'awaiting_acceptance', 'info'],
        ['coding', 'reviewing', 'admin', 'reviewing', 'info'],
        ['coding', 'verifying', 'admin', 'verifying', 'info'],
        ['coding', 'awaiting_acceptance', 'admin', 'awaiting_acceptance', 'info'],
        ['reviewing', 'coding', OWN, 'coding', 'review'],
        ['reviewing', 'verifying', OWN, 'verifying', null],
        ['claimed', 'awaiting_acceptance', OWN, 'awaiting_acceptance', 'done'],
        ['verifying', 'awaiting_acceptance', OWN, 'awaiting_acceptance', 'done'],
        ['awaiting_acceptance', 'accepted', 'commander', 'accepted', 'info'],
        ['awaiting_acceptance', 'reopened', 'commander', 'claimed', 'info'],
        ['blocked', 'coding', 'dot', 'coding', null],
        ['blocked', 'coding', 'commander', 'coding', null],
        // 12/26 escalate-5795: the seat, commander and console submit a blocked card in one step, with proof.
        ['blocked', 'awaiting_acceptance', 'commander', 'awaiting_acceptance', 'info'],
        ['blocked', 'awaiting_acceptance', 'console', 'awaiting_acceptance', 'info'],
        // 12/29 escalate-6878: merged while blocked: one step to the verifier.
        ['blocked', 'verifying', 'commander', 'verifying', 'info'],
        ['blocked', 'verifying', 'admin', 'verifying', 'info'],
        ['blocked', 'verifying', 'console', 'verifying', 'info'],
        ['awaiting_acceptance', 'accepted', 'admin', 'accepted', 'info'],
        ['awaiting_acceptance', 'reopened', 'admin', 'claimed', 'info'],
        ['blocked', 'coding', 'admin', 'coding', null],
        // 12/17 merge-then-E2E, relaxed: everyone on the card and the seat move it along; console after merging.
        ['claimed', 'coding', 'commander', 'coding', 'info'],
        ['claimed', 'coding', 'admin', 'coding', 'info'],
        ['claimed', 'verifying', OWN, 'verifying', null],
        ['claimed', 'verifying', 'dot', 'verifying', 'info'],
        ['claimed', 'verifying', 'commander', 'verifying', 'info'],
        ['claimed', 'verifying', 'admin', 'verifying', 'info'],
        ['claimed', 'verifying', 'console', 'verifying', 'info'],
        ['coding', 'verifying', 'dot', 'verifying', 'info'],
        ['coding', 'verifying', 'console', 'verifying', 'info'],
        ['reviewing', 'verifying', 'dot', 'verifying', 'info'],
        ['reviewing', 'verifying', 'commander', 'verifying', 'info'],
        ['reviewing', 'verifying', 'admin', 'verifying', 'info'],
        ['reviewing', 'verifying', 'console', 'verifying', 'info'],
        ['reviewing', 'coding', 'dot', 'coding', null],
        ['reviewing', 'coding', 'commander', 'coding', 'info'],
        ['reviewing', 'coding', 'admin', 'coding', 'info'],
        ['reviewing', 'awaiting_acceptance', OWN, 'awaiting_acceptance', 'done'],
        ['reviewing', 'awaiting_acceptance', 'commander', 'awaiting_acceptance', 'info'],
        ['reviewing', 'awaiting_acceptance', 'admin', 'awaiting_acceptance', 'info'],
        ['verifying', 'coding', OWN, 'coding', 'review'],
        ['verifying', 'coding', 'dot', 'coding', null],
        ['verifying', 'coding', 'commander', 'coding', 'info'],
        ['verifying', 'coding', 'admin', 'coding', 'info'],
        ['verifying', 'awaiting_acceptance', 'dot', 'awaiting_acceptance', 'done'],
        ['verifying', 'awaiting_acceptance', 'commander', 'awaiting_acceptance', 'info'],
        ['verifying', 'awaiting_acceptance', 'admin', 'awaiting_acceptance', 'info'],
        ['awaiting_acceptance', 'coding', 'commander', 'coding', 'info'],
        ['awaiting_acceptance', 'coding', 'admin', 'coding', 'info'],
        // #138: the verifier (here the assignee, no explicit reviewer) returns thin evidence.
        ['awaiting_acceptance', 'verifying', OWN, 'verifying', null],
    ];
    const input = to => ({ to, note: '等誰：Mac；等什麼：原因；再看：01/03 09:00', evidence: '驗證', prUrl: PR, mergeSha: SHA });
    test.each(rows)('%s → %s by %s', (from, to, actor, status, message) => {
        const result = tasks.decideTransition({ ...task, status: from }, actor, input(to));
        expect(result.next.status).toBe(status);
        expect(result.message?.type ?? null).toBe(message);
    });
    test.each(tasks.STATUSES)('commander and admin may cancel from %s', from => {
        for (const role of ['commander', 'admin']) expect(tasks.decideTransition({ ...task, status: from }, role, input('cancelled')).next.status).toBe('cancelled');
    });
    test.each(tasks.STATUSES.filter(from => !terminal.includes(from) && from !== 'blocked'))('Dot may block from %s', from => {
        const { next } = tasks.decideTransition({ ...task, status: from }, 'dot', input('blocked'));
        expect(next).toMatchObject({ status: 'blocked', blocked_from: from, blocked_by: 'dot' });
        expect(() => tasks.decideTransition({ ...task, status: from, coder: null }, 'dot', input('blocked'))).toThrow('TASK_TRANSITION');
    });
    test('all unlisted state/role/target triples are refused', () => {
        const actors = [OWN, OTHER, 'dot', 'console', 'commander', 'admin', 'duet-ro'];
        const targets = [...tasks.STATUSES, 'reopened', 'anything'];
        const allowed = new Set(rows.map(([from, to, actor]) => [from, to, actor].join('/')));
        for (const from of tasks.STATUSES) {
            for (const actor of ['commander', 'admin']) allowed.add([from, 'cancelled', actor].join('/'));
            if (from !== 'blocked' && !terminal.includes(from)) {
                for (const actor of [OWN, 'dot', 'commander', 'admin']) allowed.add([from, 'blocked', actor].join('/'));
            }
        }
        for (const from of tasks.STATUSES) {
            for (const to of targets) {
                for (const actor of actors) {
                    const key = [from, to, actor].join('/');
                    // #138: awaiting→verifying by a non-holder/non-reviewer is a 403, covered below.
                    if (from === 'awaiting_acceptance' && to === 'verifying' && actor !== OWN) {
                        expect(() => tasks.decideTransition({ ...task, status: from }, actor, input(to))).toThrow('TASK_FORBIDDEN');
                    } else if (!allowed.has(key)) expect(() => tasks.decideTransition({ ...task, status: from }, actor, input(to))).toThrow('TASK_TRANSITION');
                }
            }
        }
    });
    test.each([
        ['coding', 'reviewing', 'dot', 'prUrl'],
        ['coding', 'reviewing', OWN, 'note'],
        ['coding', 'verifying', 'commander', 'note,mergeSha'],   // 12/17: either a takeover note or a merge SHA
        ['coding', 'awaiting_acceptance', OWN, 'note'],
        ['reviewing', 'coding', OWN, 'note'],
        ['reviewing', 'verifying', OWN, 'mergeSha'],
        ['claimed', 'awaiting_acceptance', OWN, 'evidence'],
        ['claimed', 'reviewing', OWN, 'prUrl'],
        ['verifying', 'awaiting_acceptance', OWN, 'evidence'],
        ['awaiting_acceptance', 'reopened', 'commander', 'note'],
        ['claimed', 'blocked', OWN, 'note'],
        ['blocked', 'awaiting_acceptance', 'commander', 'evidence,mergeSha'],
        ['blocked', 'verifying', 'commander', 'mergeSha'],
    ])('%s → %s requires its evidence', (from, to, actor, missing) => {
        expect(() => tasks.decideTransition({ ...task, status: from }, actor, { ...input(to), ...Object.fromEntries(missing.split(',').map(k => [k, null])) })).toThrow('TASK_TRANSITION');
    });
    test.each(['claimed', 'coding'])('待接的卡轉 %s：409 說清楚用 claim 接、誰能接（看板卡 1348）', to => {
        const refused = (card, actor) => {
            try { tasks.decideTransition({ ...task, id: 1348, status: 'open', claimed_by: null, ...card }, actor, input(to)); } catch (error) { return error; }
        };
        const free = refused({ coder: null }, OWN);
        expect(free.message).toBe('TASK_TRANSITION');
        expect(free.detail.hint).toBe('待接的卡用 POST /tasks/1348/claim 接，不是轉狀態');
        const named = refused({ coder: OTHER }, OWN);
        expect(named.detail.hint).toBe('待接的卡用 POST /tasks/1348/claim 接，不是轉狀態；只有 ' + OTHER + ' 能接');
        expect(named.detail.whoCanTransition).toBe(OTHER);
        // claim 本來就不替 dot 擋人，不能寫成「只有 dot 能接」
        expect(refused({ coder: 'dot' }, OWN).detail.hint).not.toContain('只有');
    });
    test.each(['ops', 'verify', 'other'])('%s tasks cannot enter coding', kind => {
        expect(() => tasks.decideTransition({ ...task, kind, status: 'claimed' }, OWN, input('coding'))).toThrow('TASK_TRANSITION');
    });
    test('putting a card on hold needs a day still to come, or the card it waits for (#1209)', () => {
        const flow = require('../../aihankapps-hub-desk-flow'), now = Date.parse('2026-12-31T06:00:00+08:00');
        for (const note of ['13:39 緩辦：先停，等值班通知恢復', '緩辦，MM/DD HH:MM 再看', '12/27 13:39 說先緩緩', '【處置 2027-01-02】先緩',
            '說過「1/7 再看」，先放著', '緩辦，1/30 再看', '緩辦，12/31 05:00 再看', '先擱置，看過 #1423']) expect([note, flow.holdWithoutDay(note, now)]).toEqual([note, true]);
        for (const note of ['緩辦，等到 2027-01-07 09:00 再看', '緩辦，1/7 再看', '【處置 2026-12-31】12/27 說緩辦，01/07 09:00 再看', '緩辦，明天再看', '先緩，今晚再看',
            '先緩，等看板卡 1423 合併', '等 Mac 錄音', '等 12/29 10:00 的排程', '改派中', '', null]) expect([note, flow.holdWithoutDay(note, now)]).toEqual([note, false]);
        const go = (actor, note) => tasks.decideTransition({ ...task, status: 'claimed' }, actor, { to: 'blocked', note, evidence: null, prUrl: null, mergeSha: null, waitingOn: null }, 'muse-10');
        for (const actor of ['muse-10', 'commander', OWN]) {
            expect(() => go(actor, '緩辦，等通知恢復')).toThrow(expect.objectContaining({ code: 'TASK_TRANSITION',
                detail: expect.objectContaining({ reason: 'missing_fields', missingFields: ['note'], hint: flow.HOLD_HINT }) }));
            expect(go(actor, '緩辦，明天 09:00 再看').next.status).toBe('blocked');
        }
    });

    test('a card waiting on the Mac in batches goes back to coding for one batch, and only the seat may do it (escalate-8600)', () => {
        const HOLDER = 'muse-10', waits = { ...task, status: 'blocked', coder: OWN, reviewer: OTHER, blocked_from: 'awaiting_acceptance', waiting_on: 'mac', merge_sha: SHA, submitted_by: OWN, submitted_coder: OWN };
        const go = (card, actor, to, note = '本批：正式站 abc1234 的 650 句') => tasks.decideTransition(card, actor, { to, note, evidence: null, prUrl: null, mergeSha: null, waitingOn: null }, HOLDER);
        for (const actor of [HOLDER, 'commander', 'admin']) {
            const { next, message } = go(waits, actor, 'coding');
            expect(next).toMatchObject({ status: 'coding', claimed_by: OWN, coder: OWN, reviewer: OTHER, blocked_from: null, blocked_by: null, waiting_on: null, submitted_by: null, submitted_coder: null });
            expect(message.to).toBe(OWN);
        }
        for (const note of [null, '可以做了']) expect(() => go(waits, HOLDER, 'coding', note)).toThrow(expect.objectContaining({ code: 'TASK_TRANSITION', detail: expect.objectContaining({ reason: 'missing_fields', missingFields: ['note'] }) }));
        for (const actor of [OWN, OTHER, 'dot', 'console']) expect(() => go(waits, actor, 'coding')).toThrow('TASK_TRANSITION');
        for (const card of [{ ...waits, waiting_on: 'hank' }, { ...waits, waiting_on: null }, { ...waits, kind: 'ops' }, { ...waits, claimed_by: null }]) expect(() => go(card, HOLDER, 'coding')).toThrow('TASK_TRANSITION');
        // It opens no shortcut: finished still needs evidence, a submission and somebody else's acceptance.
        const batch = go(waits, HOLDER, 'coding').next;
        for (const from of [waits, batch]) for (const actor of [HOLDER, 'commander', OWN, OTHER]) expect(() => go(from, actor, 'accepted')).toThrow('TASK_TRANSITION');
        expect(() => go(waits, HOLDER, 'awaiting_acceptance')).not.toThrow();   // restoring where it came from, as before
        expect(() => go(batch, OWN, 'awaiting_acceptance')).toThrow('TASK_TRANSITION');
        // Done with this batch: blocked again with a new reason, and the next batch opens the same way.
        const again = go(batch, HOLDER, 'blocked', '等誰：Mac；等什麼：剩下 5 支；再看：01/01 18:00').next;
        expect(again).toMatchObject({ status: 'blocked', blocked_from: 'coding' });
    });
    test('a second batch replaces the blocked reason; blocking without a recheck day is refused naming it (escalate-8600, 看板卡 1570)', async () => {
        const HOLDER = 'muse-10', { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, coder: OWN, reviewer: OTHER }).expect(201);
        await claim(client, 1, OWN).expect(200);
        await move(client, 1, OWN, 'coding').expect(200);
        await move(client, 1, OWN, 'reviewing', { prUrl: PR }).expect(200);
        const bare = await move(client, 1, HOLDER, 'blocked', { note: '等 Mac 錄音', waitingOn: 'mac' }).expect(409);
        expect(bare.body.detail).toMatchObject({ reason: 'missing_fields', missingFields: ['哪天幾點再看'] });
        expect(bare.body.detail.hint).toContain('缺：哪天幾點再看');
        await move(client, 1, HOLDER, 'blocked', { note: '等 Mac 錄音；等誰：Mac；等什麼：處理；再看：01/03 09:00', waitingOn: 'mac' }).expect(200);
        expect((await move(client, 1, OWN, 'coding', { note: '本批：650 句' }).expect(409)).body.detail.whoCanTransition).toEqual([HOLDER]);
        const asked = await move(client, 1, HOLDER, 'coding').expect(409);
        expect(asked.body.detail).toMatchObject({ missingFields: ['note'], example: { to: 'coding', note: expect.stringContaining('本批：') } });
        expect((await move(client, 1, HOLDER, 'coding', { note: '本批：650 句' }).expect(200)).body.task).toMatchObject({ status: 'coding', waitingFor: OWN, blockedReason: null });
        const again = await move(client, 1, HOLDER, 'blocked', { note: '等剩下 5 支，01/01 18:00 再看', waitingOn: 'mac' }).expect(200);
        expect(again.body.task).toMatchObject({ status: 'blocked', blockedReason: '等剩下 5 支，01/01 18:00 再看' });
        expect(again.body.task.reminders).toBeUndefined();
        await move(client, 1, HOLDER, 'accepted').expect(409);
    });
    test('a blocked card with a merge SHA goes to the verifier, unblocked; who may do it depends on what it waits for (escalate-6878)', () => {
        const blocked = { ...task, status: 'blocked', reviewer: OTHER, blocked_from: 'claimed', waiting_on: 'mac' };
        for (const actor of ['console', 'commander', OWN, OTHER, 'dot']) {
            const { next, message } = tasks.decideTransition(blocked, actor, input('verifying'));
            expect(next).toMatchObject({ status: 'verifying', merge_sha: SHA, blocked_from: null, blocked_by: null, waiting_on: null, claimed_by: OWN });
            if (actor !== OTHER) expect(message.to).toBe(OTHER);
        }
        for (const waiting_on of ['hank', null]) for (const actor of [OWN, OTHER, 'dot']) {
            expect(() => tasks.decideTransition({ ...blocked, waiting_on }, actor, input('verifying'))).toThrow('TASK_TRANSITION');
        }
        const unclaimed = { ...blocked, claimed_by: null, blocked_from: 'open' };
        for (const actor of ['console', 'commander']) {   // #1333: written by the Mac, nobody ever claimed it
            const { next, message } = tasks.decideTransition(unclaimed, actor, input('verifying'));
            expect(next).toMatchObject({ status: 'verifying', merge_sha: SHA, blocked_from: null, waiting_on: null, claimed_by: OTHER });
            expect(message.to).toBe(OTHER);
        }
        expect(() => tasks.decideTransition(unclaimed, OTHER, input('verifying'))).toThrow('TASK_TRANSITION');
        expect(() => tasks.decideTransition({ ...unclaimed, reviewer: null }, 'commander', input('verifying'))).toThrow('TASK_TRANSITION');
        expect(() => tasks.decideTransition({ ...unclaimed, reviewer: OTHER, coder: OTHER }, 'commander', input('verifying'))).toThrow('TASK_TRANSITION');
    });
    // 看板卡 1387: listed transitions must really pass for that actor; field-gated ones are
    // conditional with the missing fields, never listed as directly allowed.
    test('transitionOptions: every status × actor, listed passes bare, unlisted refuses bare', () => {
        const actors = [OWN, OTHER, 'dot', 'console', 'commander', 'admin'];
        const bare = to => ({ to, note: null, evidence: null, prUrl: null, mergeSha: null });
        for (const from of tasks.STATUSES) {
            for (const actor of actors) {
                const card = { ...task, status: from, reviewer: OTHER };
                const options = tasks.transitionOptions(card, actor);
                for (const to of options.allowedTransitions) {
                    expect(() => tasks.decideTransition(card, actor, bare(to))).not.toThrow();
                }
                for (const cond of options.conditionalTransitions) {
                    expect(options.allowedTransitions).not.toContain(cond.to);
                    expect(cond.missingFields.length).toBeGreaterThan(0);
                    expect(cond.example.to).toBe(cond.to);
                    let error;
                    try { tasks.decideTransition(card, actor, bare(cond.to)); } catch (e) { error = e; }
                    expect(error.detail.reason).toBe('missing_fields');
                }
                const listed = new Set([...options.allowedTransitions, ...options.conditionalTransitions.map(c => c.to)]);
                for (const to of tasks.STATUSES) {
                    if (to !== from && !listed.has(to)) expect(() => tasks.decideTransition(card, actor, bare(to))).toThrow();
                }
            }
        }
        // The reported case: coder on a claimed code card must not see verifying/awaiting as direct.
        const mine = tasks.transitionOptions({ ...task, status: 'claimed', coder: OWN, reviewer: OTHER }, OWN);
        expect(mine.allowedTransitions).not.toContain('verifying');
        expect(mine.conditionalTransitions.find(c => c.to === 'verifying')?.missingFields).toContain('mergeSha');
    });
    test('event schema guards update, delete and truncate', () => {
        expect(tasks.SCHEMA.join(' ')).toContain('BEFORE UPDATE OR DELETE OR TRUNCATE ON aihankapps_hub_task_events');
    });
});

describe('task board HTTP API with synthetic identities', () => {
    test('a card nobody claimed goes blocked → verifying → accepted, held by its verifier (#1333)', async () => {
        const { client } = await setup();
        const id = (await create(client, 'commander', { ...BODY, kind: 'code', coder: 'muse-1', reviewer: 'muse-2' }).expect(201)).body.task.id;
        await move(client, id, 'commander', 'blocked', { note: '等 Mac 寫；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
        const sent = await move(client, id, 'commander', 'verifying', { mergeSha: SHA }).expect(200);
        expect(sent.body.task).toMatchObject({ status: 'verifying', claimedBy: 'muse-2', waitingFor: 'muse-2' });
        await move(client, id, 'muse-2', 'awaiting_acceptance', { evidence: '逐條驗過，未解釋 0' }).expect(200);
        await move(client, id, 'commander', 'accepted').expect(200);
    });

    describe('每日回歸自動開的卡：結案當下要有三行 (#1338)', () => {
        const MARKED = { ...BODY, kind: 'ops', requirements: '修好它\n識別碼：【回歸項：demo-item】' };
        const ALL = ['原因：排程被停掉沒有人發現', '修在哪：排程檔重新建立', '怎麼不再發生：停掉十分鐘就通知值班'];
        const ready = async (body = MARKED, evidence = '修好了，連續兩輪過') => {
            const { client, pool } = await setup();
            const id = (await create(client, 'commander', body).expect(201)).body.task.id;
            await claim(client, id).expect(200);
            await move(client, id, OWN, 'awaiting_acceptance', { evidence }).expect(200);
            return { client, id, pool };
        };
        const note = (client, id, actor, text) => client.post(`${API}/${id}/note`).set(auth(actor)).send({ note: text });
        const refused = async (client, id, missing, actor = 'commander', extra) => {
            const { body } = await move(client, id, actor, 'accepted', extra).expect(409);
            expect(body.error).toBe('TASK_TRANSITION');
            expect(body.detail).toMatchObject({ reason: 'regression_lines_missing', missingFields: missing });
            missing.forEach(key => expect(body.detail.hint).toContain('「' + key + '：」'));
            expect((await detail(client, id).expect(200)).body.task.status).toBe('awaiting_acceptance');
        };

        test('一行都沒有、只有一行、寫了「待補」都不給結案，並說缺哪行；補齊就能結案', async () => {
            const { client, id } = await ready();
            await refused(client, id, ['原因', '修在哪', '怎麼不再發生']);
            await refused(client, id, ['原因', '修在哪', '怎麼不再發生'], 'admin');
            await note(client, id, OWN, ALL[0] + '\n修在哪：…\n怎麼不再發生：待補').expect(200);
            await refused(client, id, ['修在哪', '怎麼不再發生']);
            await note(client, id, OWN, '【' + ALL[1].replace('：', '】：') + '｜' + ALL[2]).expect(200);
            await move(client, id, 'commander', 'accepted').expect(200);
        });
        test('寫在交件證據、或結案備註也算', async () => {
            const one = await ready(MARKED, ALL.join('\n'));
            await move(one.client, one.id, 'commander', 'accepted').expect(200);
            const two = await ready();
            await refused(two.client, two.id, ['怎麼不再發生'], 'commander', { note: ALL[0] + '\n' + ALL[1] });
            await move(two.client, two.id, 'commander', 'accepted', { note: ALL.join('；') }).expect(200);
        });
        test('總站貼的格式說明不算；別張卡寫的不算', async () => {
            const { client, id } = await ready();
            await note(client, id, 'commander', '【巡檢回歸｜還沒過】\n' + ALL.join('\n')).expect(200);
            const other = (await create(client, 'commander', { ...BODY, title: '另一張', kind: 'ops' }).expect(201)).body.task.id;
            await note(client, other, 'commander', ALL.join('\n')).expect(200);
            await refused(client, id, ['原因', '修在哪', '怎麼不再發生']);
        });
        test('一般的卡不檢查；退回和取消也不檢查', async () => {
            const plain = await ready({ ...BODY, kind: 'ops', requirements: '一般工作，標題有回歸兩個字' });
            await move(plain.client, plain.id, 'commander', 'accepted').expect(200);
            const back = await ready();
            await move(back.client, back.id, 'commander', 'reopened', { note: '再看一次' }).expect(200);
            await move(back.client, back.id, 'commander', 'cancelled').expect(200);
        });
    });

    test.each([...mailbox.IDENTITIES, 'admin'])('%s can read; only authorized identities can create or claim', async actor => {
        const { client } = await setup();
        await client.get(API).set(auth(actor)).expect(200);
        const canCreate = ['commander', 'console', 'admin'].includes(actor);
        await create(client, actor).expect(canCreate ? 201 : 403);
        const created = await create(client).expect(201);
        const id = created.body.task.id;
        await detail(client, id, actor).expect(200);
        const canClaim = actor.startsWith('muse-');
        await claim(client, id, actor).expect(canClaim ? 200 : 403);
        const canCancel = ['commander', 'admin'].includes(actor);
        await move(client, id, actor, 'cancelled').expect(canCancel ? 200 : 409);
    });

    test('anonymous, forged, disabled and cross-origin administrator requests are refused', async () => {
        const { client } = await setup({ disabled: new Set(['muse-9']) });
        await client.get(API).expect(401);
        await client.get(API).set({ Authorization: 'Bearer fake' }).expect(401);
        await client.get(API).set(bearer('muse-9')).expect(401);
        await client.post(API).set({ 'x-test-admin': '1', Origin: 'https://example.invalid' }).send(BODY).expect(401);
        await client.delete(API + '/1').set(bearer('commander')).expect(405);
    });

    test('only one simultaneous claim wins, with exactly one claim event', async () => {
        const { client, pool } = await setup();
        await create(client).expect(201);
        const answers = await Promise.all([claim(client, 1), claim(client, 1, OTHER)]);
        expect(answers.map(answer => answer.status).sort()).toEqual([200, 409]);
        expect(answers.find(answer => answer.status === 409).body.error).toBe('TASK_TAKEN');
        expect(pool.data.events.map(event => event.to_status)).toEqual(['open', 'claimed']);
        expect(pool.data.tasks[0].claimed_by).toBe(answers.find(answer => answer.status === 200).body.task.claimedBy);
    });

    test('one Muse cannot claim two different tasks; awaiting acceptance frees the slot; returned work is accepted', async () => {
        const { client } = await setup();
        await create(client).expect(201);
        await create(client).expect(201);
        const answers = await Promise.all([claim(client, 1), claim(client, 2)]);
        const refused = answers.find(answer => answer.status === 409);
        const accepted = answers.find(answer => answer.status === 200);
        expect(refused.body.error).toBe('TASK_LIMIT');
        const id = accepted.body.task.id;
        await move(client, id, OWN, 'awaiting_acceptance', { evidence: '本機畫面通過' }).expect(200);
        await claim(client, id === 1 ? 2 : 1).expect(200);
        // 12/17: a reopened card comes back even though the Muse took new work meanwhile (refusing would strand it).
        await move(client, id, 'commander', 'reopened', { note: '請補資料' }).expect(200);
        const mine = await client.get(API + '?mine=1&status=claimed').set(bearer(OWN)).expect(200);
        expect(mine.body.tasks.map(task => task.id).sort()).toEqual([1, 2]);
        // With two in hand it still cannot claim a third.
        await create(client).expect(201);
        expect((await claim(client, 3).expect(409)).body.error).toBe('TASK_LIMIT');
    });

    test('Dot has only one coding slot; review frees it and resume cannot exceed it', async () => {
        const { client } = await setup();
        await create(client).expect(201);
        await create(client).expect(201);
        await claim(client, 1).expect(200);
        await claim(client, 2, OTHER).expect(200);
        const answers = await Promise.all([move(client, 1, OWN, 'coding'), move(client, 2, OTHER, 'coding')]);
        expect(answers.find(answer => answer.status === 409).body.error).toBe('CODER_BUSY');
        const won = answers.find(answer => answer.status === 200).body.task;
        const lose = won.id === 1 ? 2 : 1;
        await move(client, won.id, 'dot', 'blocked', { note: '等待本機；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
        await move(client, lose, lose === 1 ? OWN : OTHER, 'coding').expect(200);
        const blocked = await move(client, won.id, 'dot', 'coding').expect(409);
        expect(blocked.body.error).toBe('CODER_BUSY');
        await move(client, lose, 'dot', 'reviewing', { prUrl: PR }).expect(200);
        await move(client, won.id, 'commander', 'coding').expect(200);
        const mine = await client.get(API + '?mine=1&status=coding').set(bearer('dot')).expect(200);
        expect(mine.body.tasks.map(task => task.id)).toEqual([won.id]);
    });

    test('mail goes to the right role on assignment, review, return, handoff, reopen and acceptance', async () => {
        const sendMessage = jest.fn(async () => ({}));
        const { client } = await setup({ sendMessage });
        await create(client).expect(201);
        await claim(client, 1).expect(200);
        await move(client, 1, OWN, 'coding').expect(200);
        await move(client, 1, 'dot', 'reviewing', { prUrl: PR }).expect(200);
        await move(client, 1, OWN, 'coding', { note: '再補說明' }).expect(200);
        await move(client, 1, 'dot', 'reviewing', { prUrl: PR }).expect(200);
        await move(client, 1, OWN, 'verifying', { mergeSha: SHA }).expect(200);
        await move(client, 1, OWN, 'awaiting_acceptance', { evidence: '測試已通過' }).expect(200);
        await move(client, 1, OWN, 'accepted').expect(409);
        await move(client, 1, 'commander', 'reopened', { note: '補頁面截圖' }).expect(200);
        await move(client, 1, OWN, 'awaiting_acceptance', { evidence: '補了頁面截圖' }).expect(200);
        await move(client, 1, 'commander', 'accepted').expect(200);
        expect(sendMessage.mock.calls.map(([, from, mail]) => [from, mail.to, mail.type])).toEqual([
            [OWN, 'dot', 'info'], ['dot', OWN, 'review'], [OWN, 'dot', 'review'], ['dot', OWN, 'review'],
            [OWN, 'commander', 'done'], ['commander', OWN, 'info'], [OWN, 'commander', 'done'], ['commander', OWN, 'info'],
        ]);
        expect(sendMessage.mock.calls[0][2].body).toBe(OWN + ' 把程式任務 #1 交給你，需求在看板');
        expect(sendMessage.mock.calls.every(([, , mail]) => mail.re === 'task:1')).toBe(true);
        const response = await detail(client, 1).expect(200);
        expect(response.body.task).toMatchObject({ status: 'accepted', prUrls: [PR], mergeSha: SHA, evidence: '補了頁面截圖', waitingFor: null });
        expect(response.body.events.map(event => event.toStatus)).toEqual([
            'open', 'claimed', 'coding', 'reviewing', 'coding', 'reviewing', 'verifying', 'awaiting_acceptance',
            'claimed', 'awaiting_acceptance', 'accepted',
        ]);
        expect(response.body.events[8]).toMatchObject({ actor: 'commander', note: '補頁面截圖' });
    });

    test('default mailbox sender validates Muse info and stores it within the transaction', async () => {
        const { client, pool } = await setup();
        await create(client).expect(201);
        await claim(client, 1).expect(200);
        await move(client, 1, OWN, 'coding').expect(200);
        expect(pool.data.mail[0]).toEqual([OWN, 'dot', 'info', 'task:1', false, OWN + ' 把程式任務 #1 交給你，需求在看板']);
        expect(pool.data.events[2]).toMatchObject({ actor: OWN, to_status: 'coding' });
    });

    test('mailbox failure rolls back both state and event; error text is never returned or logged', async () => {
        const sent = jest.fn(async () => { throw new Error('sensitive internal diagnostic'); });
        const { client, log, pool } = await setup({ sendMessage: sent });
        await create(client).expect(201);
        await claim(client, 1).expect(200);
        const res = await move(client, 1, OWN, 'coding').expect(503);
        expect(res.body).toEqual({ success: false, error: 'TASK_UNAVAILABLE' });
        expect(pool.data.events).toHaveLength(2);
        expect(pool.data.tasks[0].status).toBe('claimed');
        expect(log.error.mock.calls.flat().join(' ')).not.toContain('sensitive internal diagnostic');
    });

    test.each(['sk-syntheticValue', 'ghp_syntheticValue', 'github_pat_example',
        'wmcp_example', 'Bearer syntheticPlaceholder', 'X'.repeat(32), 'aZ7'.repeat(12),
        'Bearer ' + SHA, 'ghp_' + SHA, 'f' + SHA, 'z' + SHA])('rejects secret-like input without echo', async value => {
        const { client, pool, log } = await setup();
        for (const field of ['title', 'requirements', 'acceptance', 'repo']) {
            const res = await create(client, 'commander', { ...BODY, [field]: value }).expect(400);
            expect(res.body).toEqual({ success: false, error: 'TASK_SECRET' });
        }
        await create(client).expect(201);
        await claim(client, 1).expect(200);
        for (const field of ['note', 'evidence', 'prUrl']) {
            const res = await move(client, 1, OWN, 'awaiting_acceptance', { evidence: '驗證', [field]: value }).expect(400);
            expect(res.body.error).toBe('TASK_SECRET');
            expect(JSON.stringify(res.body)).not.toContain(value);
        }
        expect(pool.data.events).toHaveLength(2);
        expect(log.error).not.toHaveBeenCalled();
    });

    test.each([SHA, 'AB0192ef'.repeat(8)])('permits a bare commit or photo hash in evidence beside ordinary text', async hash => {
        const { client } = await setup();
        await create(client, 'commander', { ...BODY, requirements: '來源 (' + hash + ')' }).expect(201);
        await claim(client, 1).expect(200);
        const evidence = '驗證結果：' + hash;
        const res = await move(client, 1, OWN, 'awaiting_acceptance', { evidence }).expect(200);
        expect(res.body.task.evidence).toBe(evidence);
    });

    test('each text limit counts UTF-8 bytes, not UTF-16 characters', async () => {
        const { client } = await setup();
        const value = '漢'.repeat(2731);
        for (const field of ['requirements', 'acceptance']) {
            const res = await create(client, 'commander', { ...BODY, [field]: value }).expect(400);
            expect(res.body.error).toBe('TASK_TEXT_LIMIT');
        }
        await create(client, 'commander', { ...BODY, requirements: '漢'.repeat(2730) + 'ab' }).expect(201);
        await claim(client, 1).expect(200);
        for (const field of ['note', 'evidence']) {
            const res = await move(client, 1, OWN, 'awaiting_acceptance', { evidence: '驗證', [field]: value }).expect(400);
            expect(res.body.error).toBe('TASK_TEXT_LIMIT');
        }
    });

    test('staleness uses the latest event and is computed only on reads, never for closed tasks', async () => {
        let clock = EPOCH;
        const { client, pool } = await setup({ now: () => clock });
        await create(client).expect(201);
        await claim(client, 1).expect(200);
        const lastEvent = pool.data.events.at(-1).at.getTime();
        clock = lastEvent + tasks.STALE_MS;
        expect((await detail(client, 1).expect(200)).body.task).toMatchObject({ stale: false, waitingFor: OWN, lastEventAt: lastEvent });
        clock += 1;
        expect((await detail(client, 1).expect(200)).body.task).toMatchObject({ stale: true, waitingFor: OWN, lastEventAt: lastEvent });
        expect(pool.data.events).toHaveLength(2);
        await move(client, 1, 'commander', 'cancelled').expect(200);
        expect((await detail(client, 1).expect(200)).body.task).toMatchObject({ stale: false, waitingFor: null });
    });
});

test('live hub router admits Bearer writes before the generic same-origin gate and guards session writes', async () => {
    const app = express();
    const pool = fakePool();
    const authMiddleware = (req, res, next) => req.get('x-test-admin') || req.get('x-test-member') ? next() : res.sendStatus(401);
    const adminMiddleware = (req, res, next) => req.get('x-test-admin') ? next() : res.sendStatus(403);
    const routers = hub.createRouters({ authMiddleware, adminMiddleware, getPool: () => pool, getAuthPool: () => pool,
        isReady: () => true, mailboxSecret: SECRET, now: () => EPOCH });
    app.use('/api/aihankapps/hub', routers.api);
    const client = await request(app);
    const created = await create(client).expect(201);
    const id = created.body.task.id;
    await claim(client, id).expect(200);
    await create(client, 'admin').expect(201);
    await client.post(API).set({ 'x-test-admin': '1' }).send(BODY).expect(401);
    await client.post(API).set({ 'x-test-admin': '1', Origin: 'https://example.invalid' }).send(BODY).expect(401);
    await client.get(API).set({ 'x-test-member': '1' }).expect(401);
    const read = await client.get(API).set({ 'x-test-admin': '1' }).expect(200);
    expect(read.body.tasks).toHaveLength(2);
    await client.post(API + '/' + id + '/note').set({ 'x-test-admin': '1' }).send({ note: '不可寫入' }).expect(401);
    await client.post(API + '/' + id + '/note').set(auth('admin')).send({ note: '同源管理員回報' }).expect(200);
    await client.post(API + '/' + id + '/note').set(bearer(OWN)).send({ note: '接手 Muse 回報' }).expect(200);
    const noted = await detail(client, id).expect(200);
    expect(noted.body.events.slice(-2).map(event => event.actor)).toEqual(['admin', OWN]);
    expect(read.headers['cache-control']).toContain('no-store');
    await move(client, id, 'dot', 'blocked', { note: '尚未指派給 Dot' }).expect(409);
    await move(client, id, OWN, 'blocked', { note: '暫停驗證；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
    await client.post(API + '/' + id + '/transition')
        .set({ 'x-test-admin': '1', Origin: 'https://example.invalid' }).send({ to: 'claimed' }).expect(401);
    await move(client, id, 'admin', 'claimed').expect(200);
    await move(client, id, OWN, 'awaiting_acceptance', { evidence: '已驗證' }).expect(200);
    await move(client, id, 'admin', 'reopened', { note: '補充驗證結果' }).expect(200);
    await move(client, id, OWN, 'awaiting_acceptance', { evidence: '已補充' }).expect(200);
    await move(client, id, 'admin', 'accepted').expect(200);
    await move(client, id, 'admin', 'cancelled').expect(200);
    expect(pool.data.events.filter(event => event.actor === 'admin' && event.from_status !== event.to_status).map(event => event.to_status))
        .toEqual(['open', 'claimed', 'claimed', 'accepted', 'cancelled']);
    expect(pool.data.mail.filter(([sender]) => sender === 'hank').map(row => row.slice(1, 4)))
        .toEqual([[OWN, 'info', 'task:' + id], [OWN, 'info', 'task:' + id]]);
});

describe('V2 priority and same-status notes', () => {
    const note = (client, id, actor, body) => client.post(API + '/' + id + '/note').set(auth(actor)).send(body);
    test('existing P1 rows default to P2 without changing activity or resetting explicitly set priority', async () => {
        const legacy = { id: 1, status: 'open', created_at: new Date(EPOCH), updated_at: new Date(EPOCH) };
        const explicit = { ...legacy, id: 2, priority: 'P0' };
        const event = { task_id: 1, actor: 'commander', from_status: null, to_status: 'open', at: new Date(EPOCH) };
        const pool = fakePool({ tasks: [legacy, explicit], events: [event] });
        const { client } = await setup({ pool });
        const r = await detail(client, 1).expect(200);
        expect(r.body.task).toMatchObject({ priority: 'P2', updatedAt: EPOCH, lastEventAt: EPOCH });
        expect(r.body.events).toHaveLength(1);
        expect((await detail(client, 2).expect(200)).body.task.priority).toBe('P0');
        const secondPool = fakePool(pool.data); // second process/pool retries the migration
        const again = await setup({ pool: secondPool });
        expect((await detail(again.client, 2).expect(200)).body.task.priority).toBe('P0');
        expect(secondPool.data.events).toHaveLength(1);
    });

    test.each(['P0', 'P1', 'P2', 'P3', undefined])('create permits priority %s', async priority => {
        const { client } = await setup();
        const r = await create(client, 'commander', { ...BODY, priority }).expect(201);
        expect(r.body.task.priority).toBe(priority ?? 'P2');
    });

    test.each([null, false, 2, 'p1', 'P4', ' P2 ', []])('rejects invalid priority %j', async priority => {
        const { client } = await setup();
        const r = await create(client, 'commander', { ...BODY, priority }).expect(400);
        expect(r.body.error).toBe('TASK_SHAPE');
    });

    test('lists P0 through P3 first, then newest updatedAt and id within priority', async () => {
        const { client } = await setup();
        for (const priority of ['P1', 'P3', 'P0', undefined, 'P0', 'P2']) {
            await create(client, 'commander', { ...BODY, priority }).expect(201);
        }
        let r = await client.get(API).set(bearer(OWN)).expect(200);
        expect(r.body.tasks.map(task => task.id)).toEqual([5, 3, 1, 6, 4, 2]);
        await note(client, 3, 'commander', { note: '更新急件' }).expect(200);
        r = await client.get(API).set(bearer(OWN)).expect(200);
        expect(r.body.tasks.map(task => task.id)).toEqual([3, 5, 1, 6, 4, 2]);
    });

    test.each([...mailbox.IDENTITIES, 'admin'])('note policy for %s: any authenticated muse or dot may note a non-terminal card (#165)', async actor => {
        const { client, pool } = await setup();
        await create(client).expect(201);
        await claim(client, 1).expect(200);
        if (actor === 'dot') await move(client, 1, actor, 'blocked', { note: '未指派' }).expect(409);
        // #165: dot is not this card's coder yet, but an authenticated identity may still note it.
        if (actor === 'dot') await note(client, 1, actor, { note: '跨卡通知' }).expect(200);
        await move(client, 1, OWN, 'coding').expect(200);
        // Only console (sim.run / ci.results scope) and duet-ro (read-only) stay refused.
        const permitted = !['console', 'duet-ro'].includes(actor);
        const r = await note(client, 1, actor, { note: '  假進度  ' }).expect(permitted ? 200 : 403);
        if (permitted) {
            expect(r.body.task).toMatchObject({ status: 'coding', priority: 'P2' });
            expect(pool.data.events.at(-1)).toMatchObject({ actor, note: '假進度', from_status: 'coding', to_status: 'coding' });
        } else expect(r.body.error).toBe('TASK_FORBIDDEN');
        expect(pool.data.events).toHaveLength(permitted ? (actor === 'dot' ? 5 : 4) : 3);
        expect(pool.data.mail).toHaveLength(1);
    });

    test('console may post a CI failure note only on the card named in a running ci.results command', async () => {
        const pool = fakePool(); const asked = [];
        const live = [{ verb: 'ci.results', card: '1' }, { verb: 'muse.send', card: '2' }];
        const wrap = run => async (sql, args) => {
            if (!/FROM aihankapps_hub_commands/.test(sql)) return run(sql, args);
            asked.push(sql);
            const verbs = [...(/verb IN \(([^)]+)\)|verb = ('[^']+')/.exec(sql) || [''])[0].matchAll(/'([^']+)'/g)].map(m => m[1]);
            return { rows: live.filter(c => verbs.includes(c.verb) && c.card === args[0]).map(() => ({ id: 1 })) };
        };
        const connect = pool.connect.bind(pool);
        pool.connect = async () => { const c = await connect(); const run = c.query.bind(c); return { query: wrap(run), release: () => c.release && c.release() }; };
        const { client } = await setup({ pool });
        await create(client).expect(201);
        await create(client, 'commander', { ...BODY, title: '另一張卡' }).expect(201);
        await note(client, 1, 'console', { note: '失敗的測試：a.test.js' }).expect(200);
        expect((await detail(client, 1).expect(200)).body.events.at(-1)).toMatchObject({ actor: 'console', note: '失敗的測試：a.test.js' });
        await note(client, 2, 'console', { note: '別張卡不行' }).expect(403);
        live.length = 0;
        await note(client, 1, 'console', { note: '指令結束後不行' }).expect(403);
        expect(asked).toHaveLength(3);
    });

    test('#165 non-participant muse notes a card and reads back its own actor; other writes stay refused', async () => {
        const { client, pool } = await setup();
        await create(client, 'commander', { ...BODY, requirements: '寫：muse-3｜驗：muse-11\n跨卡留言' }).expect(201);
        await claim(client, 1, 'muse-3').expect(200);
        // muse-12 is neither coder, reviewer nor claimedBy: the note now lands (#165).
        await note(client, 1, 'muse-12', { note: 'BUILD 已換版，請驗的人重跑 E2E' }).expect(200);
        const read = await detail(client, 1).expect(200);
        expect(read.body.events.at(-1)).toMatchObject({ actor: 'muse-12', note: 'BUILD 已換版，請驗的人重跑 E2E' });
        // Only the note was relaxed: PATCH roles and pr-url still refuse a non-participant.
        expect((await client.patch(API + '/1').set(bearer('muse-12')).send({ reviewer: 'muse-12' }).expect(403)).body.error)
            .toBe('TASK_FORBIDDEN');
        await move(client, 1, 'muse-3', 'coding').expect(200);
        await move(client, 1, 'muse-3', 'reviewing', { prUrl: PR }).expect(200);
        expect((await client.post(API + '/1/pr-url').set(bearer('muse-12')).send({ prUrl: PR }).expect(403)).body.error)
            .toBe('TASK_FORBIDDEN');
        // Transition stays refused for a non-participant (evidence return is 403, #138).
        await move(client, 1, 'commander', 'verifying', { mergeSha: SHA }).expect(200);
        await move(client, 1, 'muse-11', 'awaiting_acceptance', { evidence: 'E2E 逐條通過' }).expect(200);
        expect((await move(client, 1, 'muse-12', 'verifying', { note: '證據不足' }).expect(403)).body.error)
            .toBe('TASK_FORBIDDEN');
        // Unauthenticated note is still 401, and a closed card still refuses notes with 409.
        await client.post(API + '/1/note').send({ note: '未驗證' }).expect(401);
        await move(client, 1, 'commander', 'accepted').expect(200);
        const before = structuredClone(pool.data);
        expect((await note(client, 1, 'muse-12', { note: '結案後留言' }).expect(409)).body.error).toBe('TASK_TRANSITION');
        expect(pool.data).toEqual(before);
    });

    test('#167 claimed card goes straight to reviewing with a PR; counterexamples stay refused', async () => {
        const { client, pool } = await setup({ holder: 'muse-10' });
        // Dot tracking card: coder dot, designated takeover muse-7, verifier muse-11.
        await create(client, 'commander', { ...BODY, repo: 'example/demo',
            requirements: '寫：dot｜驗：muse-11\nDot PR 追蹤' }).expect(201);
        await claim(client, 1, 'muse-7').expect(200);
        // No PR URL: refused, and the error names the missing field and the next step.
        const noPr = await move(client, 1, 'muse-7', 'reviewing', { note: '掛 PR' }).expect(409);
        expect(noPr.body.error).toBe('TASK_TRANSITION');
        expect(noPr.body.detail.missingFields).toEqual(['prUrl']);
        expect(noPr.body.detail.hint).toContain('prUrl');
        // Reviewer and non-participant may not do it for the writer.
        const byReviewer = await move(client, 1, 'muse-11', 'reviewing', { prUrl: PR }).expect(409);
        expect(byReviewer.body.detail.hint).toContain('不能代轉');
        await move(client, 1, 'muse-12', 'reviewing', { prUrl: PR }).expect(409);
        // PR from another repo is refused.
        expect((await move(client, 1, 'muse-7', 'reviewing',
            { prUrl: 'https://github.com/other/repo/pull/9' }).expect(400)).body.detail.reason).toBe('pr_repo_mismatch');
        // Unauthenticated is still 401.
        await client.post(API + '/1/transition').send({ to: 'reviewing', prUrl: PR }).expect(401);
        // The takeover attaches the PR and lands in reviewing, waiting on the seat.
        const reviewing = await move(client, 1, 'muse-7', 'reviewing', { prUrl: PR, note: 'Dot PR 已開' }).expect(200);
        expect(reviewing.body.task).toMatchObject({ status: 'reviewing', prUrls: [PR], currentPrUrl: PR,
            waitingFor: 'muse-10', coder: 'dot', claimedBy: 'muse-7' });
        const read = await detail(client, 1).expect(200);
        expect(read.body.task.prUrls).toEqual([PR]);
        expect(read.body.events.at(-1)).toMatchObject({ actor: 'muse-7', fromStatus: 'claimed', toStatus: 'reviewing' });
        // A closed card cannot be moved to reviewing.
        await move(client, 1, 'commander', 'cancelled').expect(200);
        const before = structuredClone(pool.data);
        await move(client, 1, 'muse-7', 'reviewing', { prUrl: PR }).expect(409);
        expect(pool.data).toEqual(before);
    });

    test.each(['accepted', 'cancelled'])('closed task %s refuses notes without a side effect', async status => {
        const { client, pool } = await setup();
        await create(client).expect(201);
        await claim(client, 1).expect(200);
        await move(client, 1, OWN, 'awaiting_acceptance', { evidence: '本機驗證' }).expect(200);
        await move(client, 1, 'commander', status).expect(200);
        const before = structuredClone(pool.data);
        expect((await note(client, 1, 'commander', { note: '不應寫入' }).expect(409)).body.error).toBe('TASK_TRANSITION');
        expect(pool.data).toEqual(before);
    });

    test('note body only accepts a nonblank note field', async () => {
        const { client } = await setup();
        await create(client).expect(201);
        for (const body of [{}, { note: '  \n' }, { note: 42 }, { note: '文', to: 'accepted' }]) {
            expect((await note(client, 1, 'commander', body).expect(400)).body.error).toBe('TASK_SHAPE');
        }
        await note(client, 999, 'commander', { note: '查無任務' }).expect(404);
        await client.post(API + '/1/note').set({ 'x-test-admin': '1', Origin: 'https://example.invalid' })
            .send({ note: '非同源登入' }).expect(401);
    });

    test('a mailbox or phone number in a note or evidence is refused with what to write instead, never echoed', async () => {
        const { client, pool, log } = await setup();
        await create(client).expect(201);
        await claim(client, 1).expect(200);
        const before = pool.data.events.length;
        for (const [value, kind] of [['店家信箱 fake.shop@mail-host.tw 已回', 'email'], ['電話 0900-000-000', 'phone']]) {
            const r = await note(client, 1, 'commander', { note: value }).expect(400);
            expect(r.body).toMatchObject({ error: 'TASK_CONTACT', detail: { kind, fix: expect.stringContaining('代號') } });
            const m = await move(client, 1, OWN, 'awaiting_acceptance', { evidence: value }).expect(400);
            expect(m.body).toMatchObject({ error: 'TASK_CONTACT', detail: { field: 'evidence' } });
            expect(JSON.stringify([r.body, m.body, log.error.mock.calls])).not.toMatch(/fake\.shop|0900-000/);
        }
        expect(pool.data.events).toHaveLength(before);
        await note(client, 1, 'commander', { note: '收到 registration@facebookmail.com 的確認信；商家A的信箱在原信' }).expect(200);
    });

    test('secret-like notes are not stored, returned or logged, and length is measured in UTF-8 bytes', async () => {
        const { client, pool, log } = await setup();
        await create(client).expect(201);
        for (const value of ['Bearer syntheticPlaceholder', 'wmcp_simulated', 'X'.repeat(32)]) {
            const r = await note(client, 1, 'commander', { note: value }).expect(400);
            expect(r.body).toEqual({ success: false, error: 'TASK_SECRET' });
        }
        expect((await note(client, 1, 'commander', { note: '漢'.repeat(2731) }).expect(400)).body.error).toBe('TASK_TEXT_LIMIT');
        expect(pool.data.events).toHaveLength(1);
        await note(client, 1, 'commander', { note: '漢'.repeat(2730) + 'ab' }).expect(200);
        expect(pool.data.events).toHaveLength(2);
        expect(pool.data.mail).toHaveLength(0);
        expect(log.error).not.toHaveBeenCalled();
    });

    test('progress refreshes timing but the blocked reason remains the latest actual transition into blocked', async () => {
        let clock = EPOCH;
        const { client, pool } = await setup({ now: () => clock });
        await create(client).expect(201);
        await claim(client, 1).expect(200);
        await move(client, 1, OWN, 'blocked', { note: '第一個原因；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
        await move(client, 1, OWN, 'claimed').expect(200);
        await move(client, 1, OWN, 'blocked', { note: '第二個原因；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
        clock = pool.data.events.at(-1).at.getTime() + tasks.STALE_MS + 1;
        expect((await detail(client, 1).expect(200)).body.task).toMatchObject({ stale: true, blockedReason: '第二個原因；等誰：Mac；等什麼：處理；再看：01/03 09:00' });
        const r = await note(client, 1, OWN, { note: '處理進度' }).expect(200);
        expect(r.body.task).toMatchObject({ status: 'blocked', stale: false, waitingFor: OWN, blockedReason: '第二個原因；等誰：Mac；等什麼：處理；再看：01/03 09:00',
            lastEventAt: EPOCH + 5, updatedAt: EPOCH + 5 });
        expect((await detail(client, 1).expect(200)).body.task.blockedReason).toBe('第二個原因；等誰：Mac；等什麼：處理；再看：01/03 09:00');
        expect((await client.get(API).set(bearer(OWN)).expect(200)).body.tasks[0].blockedReason).toBe('第二個原因；等誰：Mac；等什麼：處理；再看：01/03 09:00');
        await move(client, 1, OWN, 'claimed').expect(200);
        expect((await detail(client, 1).expect(200)).body.task.blockedReason).toBeNull();
        expect(pool.data.mail).toHaveLength(0);
    });
});

describe('#49 hub gaps: coding takeover, verify lane, attachments', () => {
    const verifyBody = { ...BODY, kind: 'verify' };

    test('assignee and commander can take a coding card to reviewing, verifying or awaiting acceptance with a note', async () => {
        const { client } = await setup();
        // Dot codes one card at a time, so each takeover frees the coder slot for the next card.
        for (const actor of [OWN, OTHER, 'muse-3']) {
            await create(client).expect(201);
            const id = actor === OWN ? 1 : actor === OTHER ? 2 : 3;
            await claim(client, id, actor).expect(200);
        }
        await move(client, 1, OWN, 'coding').expect(200);
        await move(client, 1, OTHER, 'reviewing', { note: 'Dot 已交件' }).expect(409);
        await move(client, 1, OWN, 'reviewing').expect(409);
        const reviewing = await move(client, 1, OWN, 'reviewing', { note: 'Dot 已推 PR，接手審查', prUrl: PR }).expect(200);
        expect(reviewing.body.task).toMatchObject({ status: 'reviewing', prUrls: [PR] });
        await move(client, 2, OTHER, 'coding').expect(200);
        const verifying = await move(client, 2, 'commander', 'verifying', { note: 'Dot 已交件，總指揮轉驗證' }).expect(200);
        expect(verifying.body.task.status).toBe('verifying');
        await move(client, 3, 'muse-3', 'coding').expect(200);
        const awaiting = await move(client, 3, 'muse-3', 'awaiting_acceptance', { note: 'Dot 已交件，本機驗證通過' }).expect(200);
        expect(awaiting.body.task).toMatchObject({ status: 'awaiting_acceptance', evidence: 'Dot 已交件，本機驗證通過' });
    });

    test('escalate-1190: the claimer (not the coder) may attach its own second PR to the card (#61)', async () => {
        const { client } = await setup();
        await create(client).expect(201);
        await claim(client, 1, OWN).expect(200);
        await move(client, 1, OWN, 'coding').expect(200);            // coder resolves to dot; OWN stays the claimer
        await move(client, 1, OWN, 'reviewing', { note: '接手送審', prUrl: PR }).expect(200);
        const second = PR.replace(/\d+$/, '190');
        const r = await client.post(API + '/1/pr-url').set(bearer(OWN)).send({ prUrl: second }).expect(200);
        expect(r.body.task.prUrls).toEqual([PR, second]);
        const refused = await client.post(API + '/1/pr-url').set(bearer(OTHER)).send({ prUrl: second }).expect(403);
        expect(refused.body.detail.whoCanAttach).toEqual(expect.arrayContaining(['dot', OWN, 'commander']));
    });

    test('verify cards count separately: one main plus one verify, a second of either lane is refused', async () => {
        const { client } = await setup();
        await create(client).expect(201);
        await create(client, 'commander', verifyBody).expect(201);
        await create(client, 'commander', verifyBody).expect(201);
        await create(client).expect(201);
        await claim(client, 1).expect(200);
        await claim(client, 2).expect(200);
        expect((await claim(client, 3).expect(409)).body.error).toBe('TASK_LIMIT');
        expect((await claim(client, 4).expect(409)).body.error).toBe('TASK_LIMIT');
        await move(client, 2, OWN, 'awaiting_acceptance', { evidence: '驗證完成' }).expect(200);
        await claim(client, 3).expect(200);
        await move(client, 2, 'commander', 'reopened', { note: '再驗一次' }).expect(200); // returned work is accepted
    });

    test('the seat holder is exempt from the verify cap but not from the main cap', async () => {
        const { client } = await setup({ holder: OWN });
        for (let i = 0; i < 3; i++) await create(client, 'commander', verifyBody).expect(201);
        await create(client).expect(201);
        await create(client).expect(201);
        await claim(client, 1).expect(200);
        await claim(client, 2).expect(200);
        await claim(client, 3).expect(200);
        await claim(client, 4).expect(200);
        expect((await claim(client, 5).expect(409)).body.error).toBe('TASK_LIMIT');
        await move(client, 1, OWN, 'awaiting_acceptance', { evidence: '驗證完成' }).expect(200);
        await move(client, 1, 'commander', 'reopened', { note: '再驗一次' }).expect(200);
    });

    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')]);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fake-jpeg-body')]);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([16, 0, 0, 0]), Buffer.from('WEBPfake-webp')]);
    const upload = (client, id, actor, body) => client
        .post(API + '/' + id + '/attachments?filename=' + encodeURIComponent(body.filename))
        .set(auth(actor)).set('Content-Type', body.mime).send(body.bytes);
    const shot = (bytes = png, filename = 'shot.png', mime = 'image/png') => ({ filename, mime, bytes });

    async function claimedCard(options) {
        const setupResult = await setup(options);
        await create(setupResult.client).expect(201);
        await claim(setupResult.client, 1).expect(200);
        return setupResult;
    }

    test('attachments upload, list, show in detail and download with a fixed image type and nosniff', async () => {
        const { client } = await claimedCard();
        const created = await upload(client, 1, OWN, shot()).expect(201);
        expect(created.body.attachment).toMatchObject({ id: 1, taskId: 1, filename: 'shot.png',
            mime: 'image/png', size: png.length, uploadedBy: OWN,
            url: '/api/aihankapps/hub/tasks/1/attachments/1' });
        await upload(client, 1, 'commander', shot(jpeg, 'a.jpg', 'image/jpeg')).expect(201);
        await upload(client, 1, 'admin', shot(webp, 'b.webp', 'image/webp')).expect(201);
        const listed = await client.get(API + '/1/attachments').set(bearer('duet-ro')).expect(200);
        expect(listed.body.attachments.map(row => row.mime)).toEqual(['image/png', 'image/jpeg', 'image/webp']);
        expect((await detail(client, 1).expect(200)).body.attachments).toHaveLength(3);
        const binary = await client.get(API + '/1/attachments/1').set(bearer('duet-ro'))
            .buffer(true).parse((res, callback) => {
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => callback(null, Buffer.concat(chunks)));
            }).expect(200);
        expect(binary.headers['content-type']).toContain('image/png');
        expect(binary.headers['x-content-type-options']).toBe('nosniff');
        expect(binary.body.equals(png)).toBe(true);
        await client.get(API + '/1/attachments/1').expect(401);
        await client.get(API + '/2/attachments/1').set(bearer(OWN)).expect(404);
        await client.get(API + '/99/attachments').set(bearer(OWN)).expect(404);
    });

    // Owner decision 2026-12-23: 3 days in the database, 90 days on Flickr, then removed.
    describe('pictures that left the database', () => {
        const original = global.fetch;
        const LINK = 'https://live.staticflickr.com/1/9_s_o.jpg?s=signed', flickr = require('../../flickr');
        let link;
        beforeEach(() => { link = jest.spyOn(flickr, 'originalUrl').mockResolvedValue(LINK); });
        afterEach(() => { global.fetch = original; link.mockRestore(); });
        const moved = async change => {
            const setupResult = await claimedCard();
            await upload(setupResult.client, 1, OWN, shot(webp, 'b.webp', 'image/webp')).expect(201);
            Object.assign(setupResult.pool.data.attachments[0], { data: null, archive_id: '9',
                archive_sha256: require('crypto').createHash('sha256').update(jpeg).digest('hex'), archive_mime: 'image/jpeg', removed_at: null, ...change });
            return setupResult.client;
        };
        const read = client => client.get(API + '/1/attachments/1').set(bearer('duet-ro')).buffer(true).parse((res, callback) => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => callback(null, Buffer.concat(chunks)));
        });

        test('same address still shows the picture, read from Flickr without revealing the link', async () => {
            const client = await moved();
            global.fetch = jest.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => jpeg }));
            const res = await read(client).expect(200);
            expect(res.headers['content-type']).toContain('image/jpeg');
            expect(res.headers['content-disposition']).toContain('b.jpg');
            expect(res.body.equals(jpeg)).toBe(true);
            expect(link).toHaveBeenCalledWith('9');
            expect(global.fetch.mock.calls[0][0]).toBe(LINK);
            const listed = await client.get(API + '/1/attachments').set(bearer('duet-ro')).expect(200);
            expect(JSON.stringify(listed.body)).not.toContain('staticflickr');
            await client.get(API + '/1/attachments/1').expect(401);
        });

        test('after 90 days: 410; Flickr unreachable: 502; a link elsewhere is never fetched', async () => {
            global.fetch = jest.fn(async () => { throw new Error('timeout'); });
            await read(await moved({ removed_at: new Date() })).expect(410);
            expect(global.fetch).not.toHaveBeenCalled();
            await read(await moved()).expect(502);
            global.fetch = jest.fn(async () => ({ ok: false, status: 404 }));
            await read(await moved()).expect(410);
            global.fetch = jest.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => png }));
            await read(await moved()).expect(502); // not the picture that was sent
            global.fetch = jest.fn();
            link.mockResolvedValue('https://example.com/x.jpg');
            await read(await moved()).expect(502);
            expect(global.fetch).not.toHaveBeenCalled();
        });
    });

    describe('exchanging a picture (2026-12-26)', () => {
        const swap = (client, id, actor, body, reason = '換成新的截圖', attachmentId = 1) => client
            .post(API + '/' + id + '/attachments/' + attachmentId + '/replace')
            .query({ filename: body.filename, ...(reason === undefined || reason === null ? {} : { reason }) })
            .set(auth(actor)).set('Content-Type', body.mime).send(body.bytes);
        const bytesOf = async (client, attachmentId = 1) => (await client.get(API + '/1/attachments/' + attachmentId).set(bearer('duet-ro'))
            .buffer(true).parse((res, callback) => {
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => callback(null, Buffer.concat(chunks)));
            }).expect(200));
        const card = async options => {
            const result = await claimedCard(options);
            await upload(result.client, 1, OWN, shot()).expect(201);
            await upload(result.client, 1, OTHER, shot(webp, 'other.webp', 'image/webp')).expect(201);
            return result;
        };

        test('same id and address, new bytes; one history entry; nothing else on the card changes', async () => {
            const { client, pool } = await card();
            const before = structuredClone(pool.data), shown = (await detail(client, 1).expect(200)).body;
            const res = await swap(client, 1, OWN, shot(jpeg, 'new.jpg', 'image/jpeg'), '裁掉多餘的邊').expect(200);
            expect(res.body.attachment).toEqual({ ...shown.attachments[0], filename: 'new.jpg', mime: 'image/jpeg', size: jpeg.length });
            const read = await bytesOf(client);
            expect(read.body.equals(jpeg)).toBe(true);
            expect(read.headers['content-type']).toContain('image/jpeg');
            expect(pool.data.tasks).toEqual(before.tasks);
            expect(pool.data.attachments[1]).toEqual(before.attachments[1]);
            expect(pool.data.events.slice(0, -1)).toEqual(before.events);
            expect(pool.data.events.at(-1)).toMatchObject({ task_id: 1, actor: OWN, from_status: 'claimed', to_status: 'claimed',
                note: '附件 #1 換成遮好的圖（裁掉多餘的邊）' }); // no file name
            expect((await detail(client, 1).expect(200)).body.attachments.map(row => row.id)).toEqual([1, 2]);
        });

        test('the uploader, the seat holder and the supervisors may; everybody else is refused and nothing changes', async () => {
            const { client, pool } = await card({ holder: 'muse-3' });
            for (const actor of [OTHER, 'muse-4', 'dot', 'duet-ro']) {
                expect((await swap(client, 1, actor, shot(jpeg, 'x.jpg', 'image/jpeg')).expect(403)).body.error).toBe('TASK_FORBIDDEN');
            }
            await client.post(API + '/1/attachments/1/replace?filename=x.png&reason=x').set('Content-Type', 'image/png').send(png).expect(401);
            expect(pool.data.attachments[0].filename).toBe('shot.png');
            const events = pool.data.events.length;
            let n = 0;
            for (const actor of [OWN, 'muse-3', 'commander', 'console', 'admin']) {
                const bytes = Buffer.concat([png, Buffer.from(String(n++))]);
                const res = await swap(client, 1, actor, shot(bytes)).expect(200);
                expect(res.body.attachment).toMatchObject({ id: 1, uploadedBy: OWN });
                expect((await bytesOf(client)).body.equals(bytes)).toBe(true);
            }
            expect(pool.data.events).toHaveLength(events + 5);
        });

        test.each(['accepted', 'cancelled'])('a closed card (%s) still takes the exchange, and stays closed', async status => {
            const { client, pool } = await card();
            pool.data.tasks[0].status = status;
            await upload(client, 1, OWN, shot()).expect(409);
            await swap(client, 1, OWN, shot(jpeg, 'x.jpg', 'image/jpeg')).expect(200);
            expect(pool.data.tasks[0].status).toBe(status);
            expect(pool.data.events.at(-1)).toMatchObject({ from_status: status, to_status: status });
        });

        test('broken files, a missing or secret-like reason, clips and unknown pictures are refused; the old picture stays', async () => {
            const { client, pool } = await card();
            const before = structuredClone(pool.data);
            const tooBig = Buffer.alloc(tasks.ATTACHMENT_MAX_BYTES + 1);
            png.copy(tooBig);
            const good = shot(jpeg, 'x.jpg', 'image/jpeg');
            const cases = [
                [shot(Buffer.from('<html></html>')), undefined, 400, 'TASK_ATTACHMENT_TYPE'],
                [shot(jpeg), undefined, 400, 'TASK_ATTACHMENT_TYPE'],
                [shot(png, 'x.png', 'application/json'), undefined, 400, 'TASK_ATTACHMENT_TYPE'],
                [shot(png, 'x.mp4', 'video/mp4'), undefined, 400, 'TASK_ATTACHMENT_TYPE'],
                [shot(Buffer.alloc(0)), undefined, 400, 'TASK_SHAPE'],
                [shot(png, '../x.png'), undefined, 400, 'TASK_SHAPE'],
                [shot(tooBig), undefined, 413, 'TASK_ATTACHMENT_SIZE'],
                [good, null, 400, 'TASK_SHAPE'],
                [good, '  ', 400, 'TASK_SHAPE'],
                [good, 'ghp_syntheticValue', 400, 'TASK_SECRET'],
                [good, '長'.repeat(200), 400, 'TASK_TEXT_LIMIT'],
            ];
            for (const [body, reason, status, error] of cases) {
                expect((await swap(client, 1, OWN, body, ...(reason === undefined ? [] : [reason])).expect(status)).body.error).toBe(error);
            }
            await swap(client, 1, OWN, good, '換', 9).expect(404);
            await swap(client, 99, OWN, good).expect(404);
            expect(structuredClone(pool.data)).toEqual(before);
            Object.assign(pool.data.attachments[0], { mime: 'video/mp4', filename: 'clip.mp4' });
            expect((await swap(client, 1, OWN, good).expect(400)).body.detail.reason).toBe('video_not_replaceable');
        });

        test('sending the same picture twice adds one history entry; a full card can still exchange', async () => {
            const { client, pool } = await card();
            await fillPictures(client, pool, tasks.ATTACHMENT_MAX_COUNT);
            await upload(client, 1, OWN, shot()).expect(409);
            const events = pool.data.events.length, next = shot(jpeg, 'x.jpg', 'image/jpeg');
            await swap(client, 1, OWN, next).expect(200);
            expect((await swap(client, 1, OWN, next).expect(200)).body.attachment).toMatchObject({ id: 1, unchanged: true });
            expect(pool.data.events).toHaveLength(events + 1);
        });

        test('a picture already on Flickr: the new one is served from the database, the old link is gone but its id is kept', async () => {
            const { client, pool } = await card();
            const link = jest.spyOn(require('../../flickr'), 'originalUrl');
            Object.assign(pool.data.attachments[0], { data: null, archive_id: '9', archive_sha256: 'a', archive_mime: 'image/jpeg', archived_at: new Date(EPOCH) });
            await swap(client, 1, OWN, shot(jpeg, 'x.jpg', 'image/jpeg')).expect(200);
            expect(pool.data.attachments[0]).toMatchObject({ archive_id: null, archive_sha256: null, archive_mime: null, archived_at: null, replaced_archive_ids: ['9'] });
            expect((await bytesOf(client)).body.equals(jpeg)).toBe(true);
            expect(link).not.toHaveBeenCalled();
            link.mockRestore();
            Object.assign(pool.data.attachments[1], { data: null, archive_id: '10', removed_at: new Date(EPOCH) });
            expect((await swap(client, 1, OTHER, shot(), '換', 2).expect(410)).body.error).toBe('TASK_ATTACHMENT_EXPIRED');
        });

        test('a big PNG passes the global express.json() and is stored as WebP under the new name', async () => {
            const { client } = await card({ globalJson: true });
            const real = await require('sharp')({ create: { width: 900, height: 900, channels: 3, background: '#336699', noise: { type: 'gaussian', mean: 120, sigma: 20 } } }).png().toBuffer();
            expect(real.length).toBeGreaterThan(200 * 1024);
            const res = await swap(client, 1, OWN, shot(real, 'big.png')).expect(200);
            expect(res.body.attachment).toMatchObject({ id: 1, filename: 'big.webp', mime: 'image/webp' });
            expect((await bytesOf(client)).body.subarray(8, 12).toString()).toBe('WEBP');
        });
    });

    test('any muse, the coder, the commander, the admin or the seat holder may upload (escalate-1190)', async () => {
        const { client } = await claimedCard();
        for (const actor of ['duet-ro', 'console', 'dot']) {
            expect((await upload(client, 1, actor, shot()).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        }
        // A cross-card evaluator (not claimer, coder or reviewer) attaches its evidence itself, like a #165 note.
        await upload(client, 1, OTHER, shot()).expect(201);
        await move(client, 1, OWN, 'coding').expect(200);
        await upload(client, 1, 'dot', shot()).expect(201);
        const holderSetup = await claimedCard({ holder: OTHER });
        await upload(holderSetup.client, 1, OTHER, shot()).expect(201);
        await upload(client, 99, OWN, shot()).expect(404);
        await move(client, 1, 'commander', 'cancelled').expect(200);
        expect((await upload(client, 1, OWN, shot()).expect(409)).body.error).toBe('TASK_TRANSITION');
    });

    test('disguised HTML, wrong mime or extension, empty body and path filenames are refused', async () => {
        const { client, pool } = await claimedCard();
        const html = Buffer.from('<html><script>alert(1)</script></html>');
        const cases = [
            [shot(html), 'TASK_ATTACHMENT_TYPE'],
            [shot(png, 'shot.gif', 'image/gif'), 'TASK_ATTACHMENT_TYPE'],
            [shot(png, 'shot.jpg', 'image/png'), 'TASK_ATTACHMENT_TYPE'],
            [shot(jpeg, 'shot.png', 'image/png'), 'TASK_ATTACHMENT_TYPE'],
            [shot(Buffer.alloc(0)), 'TASK_SHAPE'],
            [shot(png, '../shot.png'), 'TASK_SHAPE'],
            [shot(png, 'shot.png', 'application/json'), 'TASK_ATTACHMENT_TYPE'],
        ];
        for (const [body, error] of cases) {
            expect((await upload(client, 1, OWN, body).expect(400)).body.error).toBe(error);
        }
        expect(pool.data.attachments).toHaveLength(0);
    });

    // #1518: the 400 says which of the three things is wrong, in words.
    test('a refused upload names its category: unsupported format, extension mismatch, or not an image', async () => {
        const { client, pool } = await claimedCard();
        const refused = async body => (await upload(client, 1, OWN, body).expect(400)).body;
        const txt = await refused(shot(Buffer.from('hello'), 'note.txt', 'text/plain'));
        expect(txt.error).toBe('TASK_ATTACHMENT_TYPE');
        expect(txt.detail).toMatchObject({ reason: 'unsupported_format', category: '格式不支援', contentType: 'text/plain', extension: '.txt' });
        expect(txt.detail.hint).toMatch(/格式不支援.*text\/plain.*txt 不收/);
        for (const [mime, wording] of [['application/octet-stream', /octet-stream 送法不支援/],
            ['application/json', /base64 送法不支援/], ['multipart/form-data', /表單.*送法不支援/]]) {
            const sent = await refused(shot(png, 'shot.png', mime));
            expect(sent.detail).toMatchObject({ reason: 'unsupported_format', category: '格式不支援', contentType: mime });
            expect(sent.detail.hint).toMatch(wording);
        }
        const renamed = await refused(shot(png, 'shot.jpg', 'image/png'));
        expect(renamed.detail).toMatchObject({ reason: 'extension_mismatch', category: '副檔名不符',
            contentType: 'image/png', extension: '.jpg', expectedExtensions: ['.png'] });
        expect(renamed.detail.hint).toMatch(/副檔名不符.*\.jpg.*\.png/);
        const fake = await refused(shot(Buffer.from('not an image')));
        expect(fake.detail).toMatchObject({ reason: 'content_not_image', category: '內容不是圖片',
            contentType: 'image/png', detectedFormat: null });
        expect(fake.detail.hint).toMatch(/內容不是圖片/);
        const mismatched = await refused(shot(jpeg, 'shot.png', 'image/png'));
        expect(mismatched.detail).toMatchObject({ reason: 'content_not_image', category: '內容不是圖片',
            contentType: 'image/png', detectedFormat: 'image/jpeg' });
        expect(mismatched.detail.hint).toMatch(/不一致/);
        expect(pool.data.attachments).toHaveLength(0);
        await upload(client, 1, OWN, shot()).expect(201);
        await upload(client, 1, OWN, shot(jpeg, 'a.jpg', 'image/jpeg')).expect(201);
    });

    test('raw upload survives a global express.json() ahead of the hub router (production index.js shape)', async () => {
        const { client } = await claimedCard({ globalJson: true });
        const big = Buffer.alloc(Math.floor(1.5 * 1024 * 1024));
        png.copy(big);
        const created = await upload(client, 1, OWN, shot(big)).expect(201);
        expect(created.body.attachment.size).toBe(big.length);
        const tooBig = Buffer.alloc(tasks.ATTACHMENT_MAX_BYTES + 1);
        png.copy(tooBig);
        expect((await upload(client, 1, OWN, shot(tooBig)).expect(413)).body.error).toBe('TASK_ATTACHMENT_SIZE');
        expect((await upload(client, 1, OWN, shot(jpeg, 'shot.png', 'image/png')).expect(400)).body.error)
            .toBe('TASK_ATTACHMENT_TYPE');
    });

    // One real upload, then copies of its row: the count is what matters here, not the bytes.
    const fillPictures = async (client, pool, count) => {
        if (!pool.data.attachments.length) await upload(client, 1, OWN, shot()).expect(201);
        const rows = pool.data.attachments; // read after the upload: a commit swaps the array
        while (rows.length < count) rows.push({ ...rows[0], id: rows.length + 1 });
    };

    test('an image over 2 MB is refused with 413 and a full card refuses the next picture', async () => {
        const { client, pool } = await claimedCard();
        const big = Buffer.alloc(tasks.ATTACHMENT_MAX_BYTES + 1);
        png.copy(big);
        expect((await upload(client, 1, OWN, shot(big)).expect(413)).body.error).toBe('TASK_ATTACHMENT_SIZE');
        await fillPictures(client, pool, tasks.ATTACHMENT_MAX_COUNT);
        const full = (await upload(client, 1, OWN, shot()).expect(409)).body;
        expect(full.error).toBe('TASK_ATTACHMENT_LIMIT');
        expect(full.detail.hint).toMatch(/最新的 80 張.*20 MB.*1 小時.*連結照常打得開/); // same numbers as the mover's
        const { KEEP_PER_CARD, KEEP_BYTES_PER_CARD, FRESH_MS } = require('../../hub-attachment-archive');
        expect([KEEP_PER_CARD, KEEP_BYTES_PER_CARD, FRESH_MS]).toEqual([80, 20 * 1024 * 1024, 3600000]);
    });

    test('#371: pictures already moved to Flickr do not use up the per-card cap', async () => {
        const { client, pool } = await claimedCard();
        await fillPictures(client, pool, tasks.ATTACHMENT_MAX_COUNT);
        await upload(client, 1, OWN, shot()).expect(409);
        pool.data.attachments.slice(0, 5).forEach(row => { row.data = null; });
        for (let i = 0; i < 5; i++) await upload(client, 1, OWN, shot()).expect(201);
        await upload(client, 1, OWN, shot()).expect(409);
    });

    test('#1060: a card re-tested round after round still takes pictures after the 60th; routine cards get the same count', async () => {
        for (const routine of [false, true]) {
            const { client, pool } = await claimedCard();
            pool.data.tasks[0].routine = routine;
            await fillPictures(client, pool, 60);
            await upload(client, 1, OWN, shot()).expect(201);
            await fillPictures(client, pool, 150);
            const res = await upload(client, 1, OWN, shot()).expect(409);
            expect(res.body.detail).toMatchObject({ reason: 'attachment_limit', limit: 150, current: 150 });
        }
    });

    describe('clips on routine cards (2026-12-24)', () => {
        const video = require('../../hub-task-video');
        const box = (type, payload = Buffer.alloc(0)) => {
            const head = Buffer.alloc(8);
            head.writeUInt32BE(8 + payload.length); head.write(type, 4, 'latin1');
            return Buffer.concat([head, payload]);
        };
        const clip = (body = 'frames', brand = 'isom') => Buffer.concat([box('ftyp', Buffer.from(brand + '\0\0\0\0' + brand)),
            box('moov', Buffer.from('index')), box('mdat', Buffer.isBuffer(body) ? body : Buffer.from(body))]);
        const film = (bytes = clip(), filename = 'clip.mp4', mime = 'video/mp4') => ({ bytes, filename, mime });
        const routineCard = async options => {
            const result = await claimedCard(options);
            result.pool.data.tasks[0].routine = true;
            return result;
        };
        const read = (client, id = 1, headers = {}) => client.get(API + '/1/attachments/' + id).set({ ...bearer('duet-ro'), ...headers })
            .buffer(true).parse((res, callback) => {
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => callback(null, Buffer.concat(chunks)));
            });
        const errorOf = async (req, status) => { const { body } = await req.expect(status); return [body.error, body.detail]; };

        test('a routine card takes an .mp4 as it is; any other card refuses it and says why', async () => {
            const { client, pool } = await claimedCard();
            const [code, detail] = await errorOf(upload(client, 1, OWN, film()), 409);
            expect([code, detail.reason]).toEqual(['TASK_VIDEO_ROUTINE_ONLY', 'not_a_routine_card']);
            expect(detail.hint).toContain('#1 不是例行卡');
            expect(pool.data.attachments).toHaveLength(0);
            pool.data.tasks[0].routine = true;
            const created = await upload(client, 1, OTHER, film()).expect(201);
            expect(created.body.attachment).toMatchObject({ id: 1, filename: 'clip.mp4', mime: 'video/mp4', size: clip().length, uploadedBy: OTHER });
            expect(Buffer.from(pool.data.attachments[0].data).equals(clip())).toBe(true);
            // same people as pictures
            for (const actor of ['duet-ro', 'console', 'dot']) await upload(client, 1, actor, film(clip(actor))).expect(403);
        });

        test('only a whole mp4 counts, whatever the name and Content-Type say', async () => {
            const { client, pool } = await routineCard();
            const whole = clip('x'.repeat(500));
            const cases = [
                [film(Buffer.from('<html><script>alert(1)</script></html>')), 'not_mp4'],
                [film(png), 'not_mp4'],
                [film(clip('x', 'qt  ')), 'not_mp4'],
                [film(clip('x', 'heic')), 'not_mp4'],
                [film(whole.subarray(0, whole.length - 100)), 'incomplete_mp4'],
                [film(Buffer.from(whole.filter(byte => byte !== 0))), 'incomplete_mp4'], // what curl -d @clip.mp4 sends
                [film(Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0')), box('mdat', Buffer.from('frames'))])), 'incomplete_mp4'],
                [film(whole, 'clip.mov'), 'video_filename'],
                [film(whole, 'clip.mp4', 'video/quicktime'), 'unsupported_format'],
                [film(whole, 'clip.mp4', 'application/octet-stream'), 'unsupported_format'],
            ];
            for (const [body, reason] of cases) {
                const [code, detail] = await errorOf(upload(client, 1, OWN, body), 400);
                expect([code, detail.reason]).toEqual(['TASK_ATTACHMENT_TYPE', reason]);
                expect(detail.hint).toMatch(/mp4/);
            }
            await upload(client, 1, OWN, film(whole, 'clip.png', 'image/png')).expect(400);
            // shared with the alert images, which stay pictures only
            expect(() => tasks.attachmentInput('clip.mp4', 'video/mp4', whole)).toThrow('TASK_ATTACHMENT_TYPE');
            expect(pool.data.attachments).toHaveLength(0);
        });

        test('6 MB each: at the limit goes in, one byte more is refused before the card is touched; pictures keep 2 MB', async () => {
            const { client, pool } = await routineCard({ globalJson: true });
            const overhead = clip('').length;
            await upload(client, 1, OWN, film(clip(Buffer.alloc(video.VIDEO_MAX_BYTES - overhead)))).expect(201);
            const [code, detail] = await errorOf(upload(client, 1, OWN, film(clip(Buffer.alloc(video.VIDEO_MAX_BYTES - overhead + 1)))), 413);
            expect(code).toBe('TASK_ATTACHMENT_SIZE');
            expect(detail).toMatchObject({ reason: 'video_too_large', limit: 6 * 1024 * 1024 });
            expect(detail.hint).toContain('最多 6 MB');
            const big = Buffer.alloc(tasks.ATTACHMENT_MAX_BYTES + 1); png.copy(big);
            await upload(client, 1, OWN, shot(big)).expect(413);
            expect(pool.data.attachments).toHaveLength(1);
        });

        test('the same clip twice on a card: 409 while the first file is here; once cleared it may come back, saying what it replaces', async () => {
            const { client, pool } = await routineCard();
            await upload(client, 1, OWN, film()).expect(201);
            const [code, detail] = await errorOf(upload(client, 1, OTHER, film(clip(), 'renamed.mp4')), 409);
            expect(code).toBe('TASK_VIDEO_DUPLICATE');
            expect(detail).toMatchObject({ attachmentId: 1, uploadedBy: OWN });
            expect(detail.hint).toContain('已經交過了，是附件 #1');
            Object.assign(pool.data.attachments[0], { data: null, removed_at: new Date(EPOCH) });
            // two people send it back at the same moment: one gets in, the other is told which attachment it is now
            const both = await Promise.all([OWN, OTHER].map(who => upload(client, 1, who, film(clip(), 'back.mp4'))));
            expect(both.map(res => res.status).sort()).toEqual([201, 409]);
            const back = both.find(res => res.status === 201).body.attachment, refused = both.find(res => res.status === 409).body;
            expect(back).toMatchObject({ id: 2, replacesExpired: 1, message: '取代已過期附件 #1' });
            expect(refused.detail).toMatchObject({ reason: 'video_already_submitted', attachmentId: 2 });
            expect(pool.data.attachments).toHaveLength(2);
            expect(pool.data.attachments[0]).toMatchObject({ id: 1, data: null }); // the old record stays
            expect(pool.data.attachments[0].sha256).toBe(pool.data.attachments[1].sha256);
            const fresh = (await upload(client, 1, OWN, film(clip('another'))).expect(201)).body.attachment;
            expect(fresh).not.toHaveProperty('replacesExpired');
            pool.data.tasks.push({ ...pool.data.tasks[0], id: 2 });
            await upload(client, 2, OWN, film()).expect(201);
        });

        test('300 clips or 900 MB still in the database; clips and pictures do not use up each other', async () => {
            const { client, pool } = await routineCard();
            await upload(client, 1, OWN, film()).expect(201);
            const rows = () => pool.data.attachments; // replaced by every commit
            while (rows().length < video.VIDEO_MAX_COUNT) rows().push({ ...rows()[0], id: rows().length + 1, sha256: 'other' + rows().length });
            const [code, detail] = await errorOf(upload(client, 1, OWN, film(clip('new'))), 409);
            expect(code).toBe('TASK_ATTACHMENT_LIMIT');
            expect(detail).toMatchObject({ reason: 'video_limit', limit: 300, current: 300 });
            expect(detail.hint).toContain('300 支');
            await upload(client, 1, OWN, shot()).expect(201); // 300 clips on the card, pictures still fit
            Object.assign(rows()[5], { data: null, removed_at: new Date(EPOCH) });
            await upload(client, 1, OWN, film(clip('new'))).expect(201); // a cleared clip gives its place back
            rows().splice(0, rows().length - 1); // only the clip just sent is left
            rows()[0].size = video.VIDEO_MAX_TOTAL_BYTES - clip('last').length;
            await upload(client, 1, OWN, film(clip('last'))).expect(201);
            const [, full] = await errorOf(upload(client, 1, OWN, film(clip('over'))), 409);
            expect(full).toMatchObject({ reason: 'video_total_limit', limit: 900 * 1024 * 1024 });
            await upload(client, 1, OWN, shot()).expect(201); // the 40 MB of pictures is counted apart
        });

        test('plays in ranges, read in small pieces, only for people who can see the card', async () => {
            const { client, pool } = await routineCard();
            const body = Buffer.alloc(1300 * 1024, 7); body.write('tail', body.length - 4);
            const whole = clip(body);
            await upload(client, 1, OWN, film(whole)).expect(201);
            const all = await read(client).expect(200);
            expect(all.headers).toMatchObject({ 'content-type': 'video/mp4', 'content-length': String(whole.length),
                'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' });
            expect(all.body.equals(whole)).toBe(true);
            expect(pool.data.pieces).toHaveLength(3);
            expect(Math.max(...pool.data.pieces)).toBeLessThanOrEqual(video.VIDEO_CHUNK_BYTES);
            const last = whole.length - 1;
            for (const [range, from, to] of [['bytes=0-1', 0, 1], ['bytes=600000-', 600000, last], ['bytes=-4', last - 3, last], ['bytes=10-99999999', 10, last]]) {
                const part = await read(client, 1, { Range: range }).expect(206);
                expect(part.headers).toMatchObject({ 'content-range': `bytes ${from}-${to}/${whole.length}`, 'content-length': String(to - from + 1) });
                expect(part.body.equals(whole.subarray(from, to + 1))).toBe(true);
            }
            const outside = await read(client, 1, { Range: 'bytes=99999999-' }).expect(416);
            expect(outside.headers['content-range']).toBe('bytes */' + whole.length);
            await read(client, 1, { Range: 'nonsense' }).expect(200);
            const head = await client.head(API + '/1/attachments/1').set(bearer('duet-ro')).expect(200);
            expect(head.headers['content-length']).toBe(String(whole.length));
            await client.get(API + '/1/attachments/1').expect(401);
            await client.get(API + '/1/attachments/1').set('Range', 'bytes=0-1').expect(401);
            await client.get(API + '/2/attachments/1').set(bearer(OWN)).expect(404);
        });

        test('cleared after 3 days: 410 in plain words, off the card, still in the list of what was handed in', async () => {
            const { client, pool } = await routineCard();
            await upload(client, 1, OWN, film()).expect(201);
            await upload(client, 1, OWN, film(clip('two'), 'two.mp4')).expect(201);
            await upload(client, 1, OWN, shot()).expect(201);
            Object.assign(pool.data.attachments[0], { data: null, removed_at: new Date(EPOCH) });
            Object.assign(pool.data.attachments[2], { data: null, archive_id: '9' }); // a picture on Flickr stays on the card
            for (const headers of [{}, { Range: 'bytes=0-1' }]) {
                const res = await client.get(API + '/1/attachments/1').set({ ...bearer(OWN), ...headers }).expect(410);
                expect(res.body).toMatchObject({ error: 'TASK_ATTACHMENT_EXPIRED', detail: { hint: expect.stringContaining('滿 3 天') } });
            }
            const card = (await detail(client, 1).expect(200)).body;
            expect(card.attachments.map(row => row.id)).toEqual([2, 3]);
            expect(card.clearedVideos).toBe(1);
            const listed = (await client.get(API + '/1/attachments').set(bearer(OWN)).expect(200)).body.attachments;
            expect(listed.map(row => [row.id, row.uploadedBy, row.removedAt])).toEqual([[1, OWN, EPOCH], [2, OWN, undefined], [3, OWN, undefined]]);
        });

        test('at most 3 clips are read at a time; the rest wait, and leaving gives the place back', async () => {
            const { EventEmitter } = require('events');
            const enter = video.uploadGate(3, 50), res = () => new EventEmitter();
            const inside = [res(), res(), res()], state = {};
            expect(await Promise.all(inside.map(enter))).toEqual([true, true, true]);
            const next = res(), gone = res(), late = res();
            const waits = Promise.all([enter(next).then(ok => { state.next = ok; }), enter(gone).then(ok => { state.gone = ok; }), enter(late).then(ok => { state.late = ok; })]);
            await Promise.resolve();
            expect(state).toEqual({});
            gone.emit('close'); // left while waiting: must not use up a place later
            inside[0].emit('close');
            await waits;
            expect(state).toEqual({ next: true, gone: false, late: false }); // late waited too long
            inside[1].emit('close'); inside[2].emit('close'); next.emit('close');
            expect(await Promise.all([res(), res(), res()].map(enter))).toEqual([true, true, true]);
            // left before it got here: 'close' will not come again, so it must not take the free place
            expect(await video.uploadGate(1, 50)(Object.assign(res(), { destroyed: true }))).toBe(false);
        });
    });
});

describe('#62 muse coder / muse reviewer roles', () => {
    const CODER = 'muse-8';
    const REVIEWER = 'muse-10';
    const roleBody = { ...BODY, coder: CODER, reviewer: REVIEWER };

    test('create carries explicit coder/reviewer and parses the requirements first line', async () => {
        const { client } = await setup();
        const explicit = await create(client, 'commander', roleBody).expect(201);
        expect(explicit.body.task).toMatchObject({ coder: CODER, reviewer: REVIEWER, waitingFor: CODER });
        const parsed = await create(client, 'commander', { ...BODY,
            requirements: '寫：muse-8（自己寫、自己開 PR）｜審：muse-10（另一個 muse）\n做事' }).expect(201);
        expect(parsed.body.task).toMatchObject({ coder: CODER, reviewer: REVIEWER });
        const plain = await create(client).expect(201);
        expect(plain.body.task).toMatchObject({ coder: null, reviewer: null, waitingFor: 'muse' });
        const dotReviewer = await create(client, 'commander', { ...BODY, coder: 'dot', reviewer: REVIEWER }).expect(201);
        expect(dotReviewer.body.task).toMatchObject({ coder: 'dot', reviewer: REVIEWER });
    });

    test.each([
        { coder: CODER }, // muse coder without a reviewer could self-review
        { coder: CODER, reviewer: CODER },
        { coder: 'muse-99', reviewer: REVIEWER },
        { coder: 'hank', reviewer: REVIEWER },
        { reviewer: 'dot' },
        { coder: CODER, reviewer: REVIEWER, kind: 'other' },
    ])('create refuses invalid roles %j', async extra => {
        const { client } = await setup();
        expect((await create(client, 'commander', { ...BODY, ...extra }).expect(400)).body.error).toBe('TASK_SHAPE');
    });

    test('full muse-write muse-review flow with role notices and waitingFor', async () => {
        const sendMessage = jest.fn(async () => ({}));
        const { client } = await setup({ sendMessage });
        await create(client, 'commander', roleBody).expect(201);
        // Only the designated coder may claim; the reviewer claiming would blur the roles.
        expect((await claim(client, 1, REVIEWER).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        await claim(client, 1, CODER).expect(200);
        expect((await detail(client, 1).expect(200)).body.task.waitingFor).toBe(CODER);
        // Coder cannot skip coding/review straight to awaiting acceptance.
        await move(client, 1, CODER, 'awaiting_acceptance', { evidence: '跳過審查' }).expect(409);
        await move(client, 1, REVIEWER, 'coding').expect(409);
        await move(client, 1, CODER, 'coding').expect(200);
        // Coder cannot take over their own card past the reviewer (#49 takeover is dot-only).
        await move(client, 1, CODER, 'verifying', { note: '自己轉驗證' }).expect(409);
        await move(client, 1, CODER, 'awaiting_acceptance', { note: '自己轉等驗收' }).expect(409);
        const reviewing = await move(client, 1, CODER, 'reviewing', { prUrl: PR }).expect(200);
        expect(reviewing.body.task).toMatchObject({ status: 'reviewing', waitingFor: 'commander', prUrls: [PR] });   // 12/17: waiting for the merge
        // 12/17 relaxed: people on the card move it along; third parties are still refused.
        await move(client, 1, OTHER, 'verifying', { mergeSha: SHA }).expect(409);
        await move(client, 1, OTHER, 'coding', { note: '路人退回' }).expect(409);
        const returned = await move(client, 1, REVIEWER, 'coding', { note: '補測試' }).expect(200);
        expect(returned.body.task.waitingFor).toBe(CODER);
        await move(client, 1, CODER, 'reviewing', { prUrl: PR }).expect(200);
        const verifying = await move(client, 1, REVIEWER, 'verifying', { mergeSha: SHA }).expect(200);
        expect(verifying.body.task).toMatchObject({ status: 'verifying', waitingFor: REVIEWER, mergeSha: SHA });
        await move(client, 1, OTHER, 'awaiting_acceptance', { evidence: '別人附證據' }).expect(409);
        await move(client, 1, REVIEWER, 'awaiting_acceptance', { evidence: '正式站 E2E 通過，截圖附在卡上' }).expect(200);
        await move(client, 1, 'commander', 'accepted').expect(200);
        expect(sendMessage.mock.calls.map(([, from, mail]) => [from, mail.to, mail.type])).toEqual([
            [CODER, REVIEWER, 'info'], [REVIEWER, CODER, 'info'], [CODER, REVIEWER, 'info'],
            [REVIEWER, 'commander', 'done'], ['commander', CODER, 'info'],
        ]);
    });

    test('merge then E2E (12/17): the seat moves a merged card to verifying, the verifier returns or passes it', async () => {
        const sendMessage = jest.fn(async () => ({}));
        const { client } = await setup({ sendMessage });
        await create(client, 'commander', roleBody).expect(201);
        await claim(client, 1, CODER).expect(200);
        await move(client, 1, CODER, 'coding').expect(200);
        await move(client, 1, CODER, 'reviewing', { prUrl: PR }).expect(200);
        await move(client, 1, 'commander', 'verifying').expect(409);                     // needs the merge SHA
        await move(client, 1, OTHER, 'verifying', { mergeSha: SHA }).expect(409);
        const merged = await move(client, 1, 'commander', 'verifying', { mergeSha: SHA }).expect(200);
        expect(merged.body.task).toMatchObject({ status: 'verifying', waitingFor: REVIEWER, mergeSha: SHA });
        // E2E failed: anyone on the card or the seat returns it, with a reason; the coder's slot is not checked.
        await move(client, 1, OTHER, 'coding', { note: '路人退回' }).expect(409);
        await move(client, 1, REVIEWER, 'coding').expect(409);
        const back = await move(client, 1, REVIEWER, 'coding', { note: '手機版按鈕被裁掉，截圖在卡上' }).expect(200);
        expect(back.body.task).toMatchObject({ status: 'coding', waitingFor: CODER });
        await move(client, 1, CODER, 'reviewing', { prUrl: PR }).expect(200);
        await move(client, 1, REVIEWER, 'verifying', { mergeSha: SHA }).expect(200);
        await move(client, 1, 'commander', 'coding', { note: '值班看了也不行' }).expect(200);
        expect(sendMessage.mock.calls.map(([, from, mail]) => [from, mail.to, mail.type])).toEqual([
            [CODER, REVIEWER, 'info'], ['commander', REVIEWER, 'info'], [REVIEWER, CODER, 'info'],
            [CODER, REVIEWER, 'info'], ['commander', CODER, 'info'],
        ]);
    });

    test('「驗：muse-M」 names the verifier like 「審：」 (12/17)', async () => {
        const { client } = await setup();
        const body = { ...BODY, requirements: `寫：${CODER}｜驗：${REVIEWER}\n新增測試` };
        const made = await create(client, 'commander', body).expect(201);
        expect(made.body.task.reviewer).toBe(REVIEWER);
    });

    test('muse coder counts as the one card; reviewer does not occupy a slot', async () => {
        const { client } = await setup();
        await create(client, 'commander', roleBody).expect(201);
        await create(client).expect(201);
        await create(client, 'commander', { ...BODY, coder: 'muse-3', reviewer: REVIEWER }).expect(201);
        await claim(client, 1, CODER).expect(200);
        // The coder already holds one main card, so a second claim hits TASK_LIMIT.
        expect((await claim(client, 2, CODER).expect(409)).body.error).toBe('TASK_LIMIT');
        // Reviewing card 1 does not block the reviewer from claiming their own main card.
        await claim(client, 2, REVIEWER).expect(200);
        // A second designated-coder card for the same muse cannot be claimed while the first is active.
        await create(client, 'commander', roleBody).expect(201);
        expect((await claim(client, 4, CODER).expect(409)).body.error).toBe('TASK_LIMIT');
        await move(client, 1, CODER, 'coding').expect(200);
        await claim(client, 3, 'muse-3').expect(200);
        await move(client, 3, 'muse-3', 'coding').expect(200); // different coder, no CODER_BUSY
    });

    test('slot counts cards in hand only: reviewing, Dot coding and blocked free it; fixes come back anyway (12/17)', async () => {
        const { client } = await setup();
        await create(client, 'commander', roleBody).expect(201);               // 1: CODER writes
        await create(client).expect(201);                                       // 2: plain code card
        await create(client).expect(201);                                       // 3: plain code card
        await claim(client, 1, CODER).expect(200);
        expect((await claim(client, 2, CODER).expect(409)).body.error).toBe('TASK_LIMIT');   // claimed = in hand
        await move(client, 1, CODER, 'coding').expect(200);
        expect((await claim(client, 2, CODER).expect(409)).body.error).toBe('TASK_LIMIT');   // coding itself = in hand
        await move(client, 1, CODER, 'reviewing', { prUrl: PR }).expect(200);
        await claim(client, 2, CODER).expect(200);                                            // waiting on reviewer: free
        // The reviewer asks for a fix: card 1 comes back to coding although CODER holds card 2.
        await move(client, 1, REVIEWER, 'coding', { note: '補測試' }).expect(200);
        expect((await claim(client, 3, CODER).expect(409)).body.error).toBe('TASK_LIMIT');
        // Handing card 2 to Dot (coder dot) frees CODER; Dot itself still writes one at a time.
        await move(client, 1, CODER, 'reviewing', { prUrl: PR }).expect(200);
        await move(client, 2, CODER, 'coding').expect(200);
        await claim(client, 3, CODER).expect(200);
        expect((await move(client, 3, CODER, 'coding').expect(409)).body.error).toBe('CODER_BUSY');
        await move(client, 3, CODER, 'blocked', { note: '等 Dot；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
        await create(client).expect(201);
        await claim(client, 4, CODER).expect(200);                                            // blocked: free
    });

    test('the seat holder may block a card that waits on someone else: the slot frees, the worker puts it back (12/24 escalate-4256)', async () => {
        const HOLDER = 'muse-11';
        const { client } = await setup({ holder: HOLDER });
        await create(client).expect(201);
        await create(client).expect(201);
        await claim(client, 1, OWN).expect(200);
        expect((await claim(client, 2, OWN).expect(409)).body.error).toBe('TASK_LIMIT');
        await move(client, 1, OTHER, 'blocked', { note: '不相干的人' }).expect(409);
        await move(client, 1, HOLDER, 'blocked').expect(409);                                  // no reason given
        const held = await move(client, 1, HOLDER, 'blocked', { note: '等本人處理；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
        expect(held.body.task).toMatchObject({ status: 'blocked', blockedFrom: 'claimed', blockedBy: OWN, claimedBy: OWN, blockedReason: '等本人處理；等誰：Mac；等什麼：處理；再看：01/03 09:00' });
        await claim(client, 2, OWN).expect(200);
        expect((await move(client, 1, OWN, 'claimed').expect(200)).body.task.status).toBe('claimed');
    });

    test('lanes: an ops line in hand does not block a code card; one per lane (12/17)', async () => {
        const { client } = await setup();
        await create(client, 'commander', { ...BODY, kind: 'other' }).expect(201);   // 1: ops line, stays claimed
        await create(client).expect(201);                                               // 2: code
        await create(client, 'commander', { ...BODY, kind: 'ops' }).expect(201);     // 3: ops
        await create(client).expect(201);                                               // 4: code
        await claim(client, 1, CODER).expect(200);
        await claim(client, 2, CODER).expect(200);
        expect((await claim(client, 3, CODER).expect(409)).body.error).toBe('TASK_LIMIT');   // ops and other share a lane
        expect((await claim(client, 4, CODER).expect(409)).body.error).toBe('TASK_LIMIT');
    });

    test('routine (例行) card holds no ops slot; only the seat may mark it (12/18 急件 938)', async () => {
        const { client } = await setup({ holder: 'muse-10' });
        const routine = (id, actor, body) => client.patch(API + '/' + id).set(auth(actor)).send(body);
        await create(client, 'commander', { ...BODY, kind: 'other' }).expect(201);   // 1: 每 2 小時巡社團，一直掛著
        await create(client, 'commander', { ...BODY, kind: 'other' }).expect(201);   // 2: 每天 10:05 排程
        await create(client, 'commander', { ...BODY, kind: 'ops' }).expect(201);     // 3: 一般營運卡
        await claim(client, 1, CODER).expect(200);
        expect((await claim(client, 2, CODER).expect(409)).body.error).toBe('TASK_LIMIT');
        // Only the seat holder / commander / console / admin may mark; the worker itself may not.
        expect((await routine(1, CODER, { routine: true }).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        expect((await routine(1, 'muse-10', { routine: 'yes' }).expect(400)).body.error).toBe('TASK_SHAPE');
        expect((await routine(1, 'muse-10', { routine: true, coder: null }).expect(400)).body.error).toBe('TASK_SHAPE');
        const marked = (await routine(1, 'muse-10', { routine: true, reason: '每 2 小時心跳' }).expect(200)).body.task;
        expect(marked).toMatchObject({ id: 1, status: 'claimed', claimedBy: CODER, routine: true });
        const log = (await detail(client, 1).expect(200)).body.events || (await detail(client, 1)).body.task.events;
        expect(JSON.stringify(log)).toContain('標成例行卡：不佔名額 原因：每 2 小時心跳');
        await claim(client, 2, CODER).expect(200);                                       // the routine card no longer blocks
        expect((await claim(client, 3, CODER).expect(409)).body.error).toBe('TASK_LIMIT');   // card 2 is a normal ops card
        // A routine card can be claimed even when the lane is full, and unmarking makes it count again.
        await create(client, 'commander', { ...BODY, kind: 'other' }).expect(201);   // 4
        await routine(4, 'commander', { routine: true }).expect(200);
        await claim(client, 4, CODER).expect(200);
        await routine(1, 'muse-10', { routine: false }).expect(200);
        expect((await detail(client, 1).expect(200)).body.task.routine).toBe(false);
        await move(client, 2, CODER, 'awaiting_acceptance', { evidence: '做完了' }).expect(200);
        expect((await claim(client, 3, CODER).expect(409)).body.error).toBe('TASK_LIMIT');   // card 1 counts again
    });

    test('new names written only in the card text are reported as not swapped (12/31 escalate-8870)', async () => {
        const { client } = await setup({ holder: 'muse-10' });
        const edit = body => client.patch(API + '/1').set(auth('muse-10')).send(body);
        await create(client, 'commander', { ...BODY, requirements: '寫：muse-3｜驗：muse-4\n新增測試' }).expect(201);
        await claim(client, 1, 'muse-3').expect(200);
        const text = (await edit({ requirements: '寫：muse-5｜驗：muse-4\n新增測試，改派', reason: '改派' }).expect(200)).body.task;
        expect(text).toMatchObject({ coder: 'muse-3', claimedBy: 'muse-3', reviewer: 'muse-4' });
        expect(text.roleNotice).toMatchObject({ reason: 'roles_not_changed', send: { coder: 'muse-5' } });
        expect(text.roleNotice.hint).toContain('寫 muse-5（目前是 muse-3）');
        expect(text.roleNotice.hint).not.toContain('驗 muse-4');
        const events = (await detail(client, 1).expect(200)).body, last = (events.events || events.task.events).filter(e => /改卡面/.test(e.note || '')).pop();
        expect(last.note.indexOf('【還沒換人】')).toBeGreaterThan(0);
        expect(last.note.indexOf('【還沒換人】')).toBeLessThan(last.note.indexOf('以下是改之前的內容'));
        // The body it suggests really swaps the writer, and the same text is then silent.
        const swapped = (await edit({ ...text.roleNotice.send, reason: '改派' }).expect(200)).body.task;
        expect(swapped).toMatchObject({ coder: 'muse-5', claimedBy: 'muse-5', waitingFor: 'muse-5' });
        expect((await edit({ requirements: '寫：muse-5｜驗：muse-4\n再改一次', reason: '補字' }).expect(200)).body.task.roleNotice).toBeUndefined();
        expect((await edit({ title: '只改標題', reason: '補字' }).expect(200)).body.task.roleNotice).toBeUndefined();
    });

    test('the seat can correct a card whose dates or rules changed; old text stays in history (12/24 急件 4520)', async () => {
        const { client } = await setup({ holder: 'muse-10' });
        const edit = (id, actor, body) => client.patch(API + '/' + id).set(auth(actor)).send(body);
        const OLD = '執行：muse-1｜核對：muse-24\n2026-12-27 10:00 開放，三位回饋才刊出';
        await create(client, 'commander', { ...BODY, title: '每日運行（12/27開放前）', requirements: OLD, kind: 'ops' }).expect(201);
        await claim(client, 1, 'muse-1').expect(200);
        // 接手的人、核對的人、別人都不能改；一定要寫原因；不能夾帶換人
        for (const who of ['muse-1', 'muse-24', 'muse-9']) expect((await edit(1, who, { title: '新', reason: '改' }).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        expect((await edit(1, 'muse-10', { title: '新' }).expect(400)).body.error).toBe('TASK_SHAPE');
        expect((await edit(1, 'muse-10', { title: '新', reason: '改', assignee: 'muse-9' }).expect(400)).body.error).toBe('TASK_SHAPE');
        expect((await edit(1, 'muse-10', { requirements: ' ', reason: '改' }).expect(400)).body.error).toBe('TASK_SHAPE');
        const done = (await edit(1, 'muse-10', { title: '每日運行（已開放）', requirements: '執行：muse-9｜核對：muse-8\n已開放，muse-1 看過就刊出', reason: '需求方 12/24 作廢舊日期' }).expect(200)).body.task;
        // 改字不換人：前幾行的名字照欄位寫回
        expect(done.roleNotice.send).toEqual({ assignee: 'muse-9', reviewer: 'muse-8' });
        expect(done).toMatchObject({ title: '每日運行（已開放）', status: 'claimed', claimedBy: 'muse-1', reviewer: 'muse-24', acceptance: BODY.acceptance });
        expect(done.requirements).toBe('執行：muse-1｜核對：muse-24\n已開放，muse-1 看過就刊出');
        const full = (await detail(client, 1).expect(200)).body, log = (full.events || full.task.events).filter(e => /改卡面/.test(e.note || ''));
        expect(log).toHaveLength(1);
        expect(log[0]).toMatchObject({ actor: 'muse-10', fromStatus: 'claimed', toStatus: 'claimed' });
        expect(log[0].note).toContain('改卡面（標題、需求） 原因：需求方 12/24 作廢舊日期');
        expect(log[0].note).toContain('【改前需求】\n' + OLD);
        // 一樣的內容再送一次不留第二筆；結案後不能改
        await edit(1, 'muse-10', { title: '每日運行（已開放）', reason: '重送' }).expect(200);
        const again = (await detail(client, 1).expect(200)).body;
        expect((again.events || again.task.events).filter(e => /改卡面/.test(e.note || ''))).toHaveLength(1);
        await client.post(API + '/1/transition').set(auth('commander')).send({ to: 'cancelled', note: '測試' }).expect(200);
        expect((await edit(1, 'muse-10', { title: '再改', reason: '改' }).expect(409)).body.error).toBe('TASK_TRANSITION');
    });

    test('claimedBy may remove own routine card only (#881 schedule removal)', async () => {
        const { client } = await setup({ holder: 'muse-10' });
        const routine = (id, actor, body) => client.patch(API + '/' + id).set(auth(actor)).send(body);
        await create(client, 'commander', { ...BODY, kind: 'other' }).expect(201);   // 1: own schedule
        await create(client, 'commander', { ...BODY, kind: 'other' }).expect(201);   // 2: unclaimed schedule
        await claim(client, 1, CODER).expect(200);
        await routine(1, 'muse-10', { routine: true }).expect(200);
        await routine(2, 'muse-10', { routine: true }).expect(200);
        // Anyone else's card, and marking routine (slot exemption), stay forbidden for the worker.
        expect((await routine(1, 'muse-9', { routine: false }).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        expect((await routine(2, CODER, { routine: false }).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        expect((await routine(1, CODER, { routine: true }).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        // No other field rides along with the removal.
        expect((await routine(1, CODER, { routine: false, coder: null }).expect(400)).body.error).toBe('TASK_SHAPE');
        expect((await detail(client, 1).expect(200)).body.task.routine).toBe(true);
        // The responsible unit removes its own schedule; status, roles and history stay.
        const removed = (await routine(1, CODER, { routine: false, reason: '任務頁移除排程（#881）' }).expect(200)).body.task;
        expect(removed).toMatchObject({ id: 1, status: 'claimed', claimedBy: CODER, routine: false });
        const log = (await detail(client, 1).expect(200)).body.events || (await detail(client, 1)).body.task.events;
        expect(JSON.stringify(log)).toContain('取消例行卡：照常佔名額 原因：任務頁移除排程（#881）');
        expect((await detail(client, 2).expect(200)).body.task.routine).toBe(true);
    });

    test('reviewer may note and attach; unspecified roles keep the dot flow unchanged', async () => {
        const { client } = await setup();
        await create(client, 'commander', roleBody).expect(201);
        await claim(client, 1, CODER).expect(200);
        await client.post(API + '/1/note').set(bearer(REVIEWER)).send({ note: '審查中留言' }).expect(200);
        await client.post(API + '/1/note').set(bearer(OTHER)).send({ note: '路人留言' }).expect(200); // #165: any authenticated muse may note
        const mine = await client.get(API + '?mine=1').set(bearer(REVIEWER)).expect(200);
        expect(mine.body.tasks.map(task => task.id)).toEqual([1]);
        // Old flow: no roles, assignee reviews dot's PR.
        await create(client).expect(201);
        await claim(client, 2, OWN).expect(200);
        await move(client, 2, OWN, 'coding').expect(200);
        await move(client, 2, 'dot', 'reviewing', { prUrl: PR }).expect(200);
        expect((await detail(client, 2).expect(200)).body.task).toMatchObject({ coder: 'dot', reviewer: null, waitingFor: 'commander' });   // 12/17: waiting for the merge
        await move(client, 2, OWN, 'verifying', { mergeSha: SHA }).expect(200);
    });

    test('schema widening is rerun-safe and keeps existing rows', async () => {
        const legacy = { id: 1, title: '舊卡', requirements: 'x', acceptance: 'y', kind: 'code', repo: null,
            priority: 'P1', status: 'coding', claimed_by: OWN, coder: 'dot', pr_urls: [], merge_sha: null,
            evidence: null, blocked_from: null, blocked_by: null, created_by: 'commander',
            created_at: new Date(EPOCH), updated_at: new Date(EPOCH) };
        const pool = fakePool({ tasks: [legacy], events: [] });
        const first = await setup({ pool });
        expect((await detail(first.client, 1).expect(200)).body.task).toMatchObject({ coder: 'dot', reviewer: null });
        const second = await setup({ pool: fakePool(pool.data) });
        expect((await detail(second.client, 1).expect(200)).body.task).toMatchObject({ coder: 'dot', reviewer: null });
        expect(tasks.SCHEMA.join(' ')).toContain('ADD COLUMN IF NOT EXISTS reviewer');
        expect(tasks.SCHEMA.join(' ')).toContain('DROP CONSTRAINT IF EXISTS aihankapps_hub_tasks_coder_check');
    });
});

describe('#70 event quote IDs', () => {
    test('detail events carry stable id; single event readable by ID; wrong task 404', async () => {
        const { client } = await setup();
        const created = await create(client).expect(201);
        const id = created.body.task.id;
        await claim(client, id).expect(200);
        await client.post(API + '/' + id + '/note').set(auth(OWN)).send({ note: '這則留言要引用' }).expect(200);
        const res = await detail(client, id, 'commander').expect(200);
        const ev = res.body.events.find(e => e.note === '這則留言要引用');
        expect(Number.isSafeInteger(ev.id)).toBe(true);
        const single = await client.get(API + '/' + id + '/events/' + ev.id).set(auth('commander')).expect(200);
        expect(single.body.event).toMatchObject({ id: ev.id, taskId: id, note: '這則留言要引用' });
        await client.get(API + '/' + id + '/events/999').set(auth('commander')).expect(404);
        const other = await create(client).expect(201);
        await client.get(API + '/' + other.body.task.id + '/events/' + ev.id).set(auth('commander')).expect(404);
        await client.get(API + '/' + id + '/events/' + ev.id).expect(401);
    });

    test('#70 board list me is hank for admin (same identity as chat), others unchanged', async () => {
        const { client } = await setup();
        expect((await client.get(API).set(auth('admin')).expect(200)).body.me).toBe('hank');
        expect((await client.get(API).set(auth('commander')).expect(200)).body.me).toBe('commander');
        expect((await client.get(API).set(auth(OWN)).expect(200)).body.me).toBe(OWN);
    });

    test('#70 role matrix: task detail and single event share the same read permission', async () => {
        const { client } = await setup();
        const created = await create(client).expect(201);
        const id = created.body.task.id;
        await claim(client, id).expect(200);
        await client.post(API + '/' + id + '/note').set(auth(OWN)).send({ note: '矩陣留言' }).expect(200);
        const ev = (await detail(client, id, 'commander').expect(200)).body.events.find(e => e.note === '矩陣留言');
        // Board reading is by design open to every signed-in identity; both endpoints must agree.
        for (const who of ['commander', 'console', 'admin', OWN, OTHER, 'dot']) {
            await detail(client, id, who).expect(200);
            const single = await client.get(API + '/' + id + '/events/' + ev.id).set(auth(who)).expect(200);
            expect(single.body.event).toMatchObject({ id: ev.id, taskId: id });
        }
        await detail(client, id, null).expect(401);
        await client.get(API + '/' + id + '/events/' + ev.id).expect(401);
        // The list carries the verified identity the draft store keys on.
        const list = await client.get(API).set(auth(OWN)).expect(200);
        expect(list.body.me).toBe(OWN);
    });
});

describe('#92 holder role sync (PATCH coder/reviewer)', () => {
    const HOLDER = 'muse-10';
    const patch = (client, id, actor, body) => client.patch(API + '/' + id).set(auth(actor)).send(body);
    const note = (client, id, actor) => client.post(API + '/' + id + '/note').set(auth(actor)).send({ note: '留言' });

    test('holder reassigns coder on an open card: waitingFor follows, new coder claims/notes, old coder blocked', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, coder: 'muse-8', reviewer: HOLDER }).expect(201);
        const res = await patch(client, 1, HOLDER, { coder: 'muse-2', reason: '改派避免閒置' }).expect(200);
        expect(res.body.task).toMatchObject({ coder: 'muse-2', claimedBy: null, waitingFor: 'muse-2' });
        await claim(client, 1, 'muse-8').expect(403);
        await claim(client, 1, 'muse-2').expect(200);
        await note(client, 1, 'muse-2').expect(200);
        await note(client, 1, 'muse-8').expect(200); // #165: old coder may still note, just not claim/transition
        // the sync event carries actor, old/new values and the reason
        const sync = (await detail(client, 1, 'commander').expect(200)).body.events
            .find(e => e.note && e.note.includes('欄位同步'));
        expect(sync.actor).toBe(HOLDER);
        expect(sync.note).toContain('coder: muse-8→muse-2');
        expect(sync.note).toContain('改派避免閒置');
    });

    test('holder reassigns a claimed card: claimedBy moves, old coder may note (#165) but cannot transition', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, coder: 'muse-8', reviewer: HOLDER }).expect(201);
        await claim(client, 1, 'muse-8').expect(200);
        const res = await patch(client, 1, HOLDER, { coder: 'muse-2' }).expect(200);
        expect(res.body.task).toMatchObject({ coder: 'muse-2', claimedBy: 'muse-2', waitingFor: 'muse-2' });
        await note(client, 1, 'muse-8').expect(200); // #165
        await move(client, 1, 'muse-8', 'coding').expect(409);
        await move(client, 1, 'muse-2', 'coding').expect(200);
    });

    test('changing reviewer while reviewing keeps waitingFor on the seat (12/17 merge flow)', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, coder: 'muse-8', reviewer: 'muse-9' }).expect(201);
        await claim(client, 1, 'muse-8').expect(200);
        await move(client, 1, 'muse-8', 'coding').expect(200);
        await move(client, 1, 'muse-8', 'reviewing', { prUrl: PR }).expect(200);
        const res = await patch(client, 1, HOLDER, { reviewer: HOLDER }).expect(200);
        expect(res.body.task).toMatchObject({ reviewer: HOLDER, waitingFor: HOLDER }); // reviewing waits on the seat
        await move(client, 1, 'muse-9', 'coding', { note: '舊審退回' }).expect(409);
    });

    test('general muse cannot patch fields; commander/console/admin can', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, coder: 'muse-8', reviewer: HOLDER }).expect(201);
        expect((await patch(client, 1, 'muse-8', { coder: 'muse-2' }).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        expect((await patch(client, 1, OTHER, { reviewer: 'muse-3' }).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        // 12/29 #950：把回報當成改卡面送，403 要說清楚該走留言
        for (const body of [{ note: '這輪做完' }, { requirements: '這輪做完', reason: '回報' }]) {
            const refused = (await patch(client, 1, 'muse-8', body).expect(403)).body;
            expect(refused).toMatchObject({ error: 'TASK_FORBIDDEN', detail: { reason: 'patch_is_seat_only', hint: expect.stringContaining('POST /tasks/1/note') } });
        }
        await patch(client, 1, 'commander', { coder: 'muse-2' }).expect(200);
        await patch(client, 1, 'console', { coder: 'muse-3' }).expect(200);
        await patch(client, 1, 'admin', { coder: 'muse-4' }).expect(200);
    });

    test.each([
        { coder: 'hank' }, { coder: 'muse-99' }, { reviewer: 'dot' },
        { coder: HOLDER }, // coder === reviewer (self-review)
        { coder: 'muse-2', reviewer: null }, // muse coder without reviewer
        { title: 'x' }, {},
    ])('invalid role patch %j is refused', async body => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, coder: 'muse-8', reviewer: HOLDER }).expect(201);
        await patch(client, 1, HOLDER, body).expect(400);
    });

    test('reassigning a blocked dot card moves blockedBy/waitingFor and unblock rights to the new coder', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, coder: 'dot', reviewer: HOLDER }).expect(201);
        await claim(client, 1, 'muse-8').expect(200);
        await move(client, 1, 'muse-8', 'blocked', { note: '等外部；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
        const res = await patch(client, 1, HOLDER, { coder: 'muse-2' }).expect(200);
        expect(res.body.task).toMatchObject({ coder: 'muse-2', claimedBy: 'muse-2', blockedBy: 'muse-2', waitingFor: 'muse-2' });
        await move(client, 1, 'muse-8', 'claimed').expect(409);
        await move(client, 1, 'muse-2', 'claimed').expect(200);
    });

    test('awaiting_acceptance reassigns to a busy muse without TASK_LIMIT; reviewing still checks the slot', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, coder: 'muse-8', reviewer: HOLDER }).expect(201);
        await claim(client, 1, 'muse-8').expect(200);
        await move(client, 1, 'muse-8', 'coding').expect(200);
        await move(client, 1, 'muse-8', 'reviewing', { prUrl: PR }).expect(200);
        // muse-2 already holds a claimed card.
        await create(client, 'commander', { ...BODY, coder: 'muse-2', reviewer: HOLDER }).expect(201);
        await claim(client, 2, 'muse-2').expect(200);
        // reviewing is ACTIVE: reassigning to the busy muse is refused.
        expect((await patch(client, 1, HOLDER, { coder: 'muse-2' }).expect(409)).body.error).toBe('TASK_LIMIT');
        await move(client, 1, HOLDER, 'verifying', { mergeSha: SHA }).expect(200);
        // #106 防自轉（#5725）：有另一位驗的人時寫的人不能自己轉等驗收，由驗的人（這裡是值班）轉。
        await move(client, 1, 'muse-8', 'awaiting_acceptance', { evidence: '驗證通過' }).expect(409);
        await move(client, 1, HOLDER, 'awaiting_acceptance', { evidence: '驗證通過' }).expect(200);
        // awaiting_acceptance occupies no slot: the same reassign now succeeds.
        const res = await patch(client, 1, HOLDER, { coder: 'muse-2' }).expect(200);
        expect(res.body.task).toMatchObject({ coder: 'muse-2', claimedBy: 'muse-2', status: 'awaiting_acceptance' });
    });

    test('12/19 急件 1539：非程式的例行卡用 assignee 換執行的人；舊人不能再轉狀態', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, kind: 'other', reviewer: 'muse-5' }).expect(201);
        await claim(client, 1, 'muse-13').expect(200);
        expect((await patch(client, 1, HOLDER, { coder: 'muse-26' }).expect(400)).body.error).toBe('TASK_SHAPE');
        const res = await patch(client, 1, HOLDER, { assignee: 'muse-26', reason: 'muse-13 剩 3%' }).expect(200);
        expect(res.body.task).toMatchObject({ claimedBy: 'muse-26', coder: null, waitingFor: 'muse-26' });
        await move(client, 1, 'muse-13', 'blocked', { note: '舊人' }).expect(409);
        await move(client, 1, 'muse-26', 'blocked', { note: '新人；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
        const sync = (await detail(client, 1, 'commander').expect(200)).body.events
            .find(e => e.note && e.note.includes('執行: muse-13→muse-26'));
        expect(sync.note).toContain('muse-13 剩 3%');
    });

    test.each([
        [{ assignee: 'muse-26' }, 'code', 'claimed'],          // 程式卡用 coder
        [{ assignee: 'dot' }, 'other', 'claimed'],
        [{ assignee: 'muse-5' }, 'other', 'claimed'],           // 跟核對的人同一個
        [{ assignee: 'muse-5' }, 'other', 'open'],              // 待接也不能指定成核對的人
    ])('invalid assignee %j on %s/%s is refused', async (body, kind, status) => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, kind, ...(kind === 'code' ? { coder: 'muse-8' } : {}), reviewer: 'muse-5' }).expect(201);
        if (status === 'claimed') await claim(client, 1, kind === 'code' ? 'muse-8' : 'muse-13').expect(200);
        expect((await patch(client, 1, HOLDER, body).expect(400)).body.error).toBe('TASK_SHAPE');
    });

    test('12/19 急件 1557：改派時需求前三行的寫／驗／指定跟著改；欄位一樣但文字是舊人也會改寫', async () => {
        const pool = fakePool();
        const { client } = await setup({ holder: HOLDER, pool });
        const requirements = '照共用設計手冊\n寫：muse-10（前端）｜驗：muse-12｜指定：muse-10\n內文提到 寫：muse-10 不動';
        await create(client, 'commander', { ...BODY, requirements }).expect(201);
        const res = await patch(client, 1, HOLDER, { coder: 'muse-24', reason: 'muse-10 每週剩 0%' }).expect(200);
        expect(res.body.task).toMatchObject({ coder: 'muse-24', reviewer: 'muse-12', claimedBy: null, waitingFor: 'muse-24' });
        expect(res.body.task.requirements).toBe('照共用設計手冊\n寫：muse-24（前端）｜驗：muse-12｜指定：muse-24\n內文提到 寫：muse-10 不動');
        const ev = (await detail(client, 1, 'commander').expect(200)).body.events.find(e => e.note && e.note.includes('已同步'));
        expect(ev.note).toContain('muse-10 每週剩 0%');
        // 急件 1557 以前改派的卡：欄位已經是新人、文字還是舊人 → 同樣的 PATCH 也會把文字改寫
        await create(client, 'commander', { ...BODY, requirements: '寫：muse-10｜驗：muse-12｜指定：muse-10' }).expect(201);
        pool.data.tasks[1].coder = 'muse-24';
        const healed = await patch(client, 2, HOLDER, { coder: 'muse-24' }).expect(200);
        expect(healed.body.task.requirements).toBe('寫：muse-24｜驗：muse-12｜指定：muse-24');
        // 已經一致就什麼都不做（不記事件）
        const before = (await detail(client, 2, 'commander').expect(200)).body.events.length;
        await patch(client, 2, HOLDER, { coder: 'muse-24' }).expect(200);
        expect((await detail(client, 2, 'commander').expect(200)).body.events.length).toBe(before);
    });

    test('12/19 急件 1557：待接的非程式卡用 assignee 改指定的人（只改文字、不佔名額），沒有指定的補在第一行', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, kind: 'other', requirements: '執行：muse-13｜核對：muse-5\n每小時上架', reviewer: 'muse-5' }).expect(201);
        const res = await patch(client, 1, HOLDER, { assignee: 'muse-26', reason: 'muse-13 離線' }).expect(200);
        expect(res.body.task).toMatchObject({ status: 'open', claimedBy: null, waitingFor: 'muse-26' });
        expect(res.body.task.requirements).toBe('執行：muse-26｜核對：muse-5\n每小時上架');
        const ev = (await detail(client, 1, 'commander').expect(200)).body.events.find(e => e.note && e.note.includes('指定: muse-13→muse-26'));
        expect(ev.note).toContain('muse-13 離線');
        await claim(client, 1, 'muse-26').expect(200);
        await create(client, 'commander', { ...BODY, kind: 'other', requirements: '盤點素材' }).expect(201);
        const added = await patch(client, 2, HOLDER, { assignee: 'muse-7' }).expect(200);
        expect(added.body.task.requirements).toBe('指定：muse-7｜盤點素材');
        expect(added.body.task.waitingFor).toBe('muse-7');
    });

    test('accepted/cancelled cards cannot be patched', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, coder: 'muse-8', reviewer: HOLDER }).expect(201);
        await move(client, 1, 'commander', 'cancelled').expect(200);
        expect((await patch(client, 1, HOLDER, { coder: 'muse-2' }).expect(409)).body.error).toBe('TASK_TRANSITION');
    });

    test('Dot 必修: reassigning in awaiting_acceptance keeps the original submitter barred from self-acceptance', async () => {
        const { client } = await setup({ holder: HOLDER });
        // The holder themself coded and submitted this card.
        await create(client, 'commander', { ...BODY, coder: HOLDER, reviewer: 'muse-9' }).expect(201);
        await claim(client, 1, HOLDER).expect(200);
        await move(client, 1, HOLDER, 'coding').expect(200);
        await move(client, 1, HOLDER, 'reviewing', { prUrl: PR }).expect(200);
        await move(client, 1, 'muse-9', 'verifying', { mergeSha: SHA }).expect(200);
        const submitted = await move(client, 1, HOLDER, 'awaiting_acceptance', { evidence: 'E2E 通過' }).expect(200);
        expect(submitted.body.task).toMatchObject({ submittedBy: HOLDER, submittedCoder: HOLDER });
        // Self-acceptance is already barred before any reassign.
        await move(client, 1, HOLDER, 'accepted').expect(403);
        // Reassigning coder/claimedBy away must not launder the submitter identity.
        const res = await patch(client, 1, 'commander', { coder: 'muse-2' }).expect(200);
        expect(res.body.task).toMatchObject({ coder: 'muse-2', claimedBy: 'muse-2',
            submittedBy: HOLDER, submittedCoder: HOLDER, status: 'awaiting_acceptance' });
        expect((await move(client, 1, HOLDER, 'accepted').expect(403)).body.error).toBe('TASK_FORBIDDEN');
        expect((await move(client, 1, HOLDER, 'reopened', { note: '自己退回' }).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        // Someone who did not submit can still accept.
        await move(client, 1, 'commander', 'accepted').expect(200);
    });

    test('Dot 必修: legacy awaiting card without submitted_* pins the submitter on first reassign', async () => {
        const { client, pool } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, coder: HOLDER, reviewer: 'muse-9' }).expect(201);
        await claim(client, 1, HOLDER).expect(200);
        await move(client, 1, HOLDER, 'coding').expect(200);
        await move(client, 1, HOLDER, 'reviewing', { prUrl: PR }).expect(200);
        await move(client, 1, 'muse-9', 'verifying', { mergeSha: SHA }).expect(200);
        await move(client, 1, HOLDER, 'awaiting_acceptance', { evidence: 'E2E 通過' }).expect(200);
        // Simulate a card that reached awaiting_acceptance before submitted_* existed.
        pool.data.tasks[0].submitted_by = null;
        pool.data.tasks[0].submitted_coder = null;
        const res = await patch(client, 1, 'commander', { coder: 'muse-2' }).expect(200);
        expect(res.body.task).toMatchObject({ claimedBy: 'muse-2', submittedBy: HOLDER, submittedCoder: HOLDER });
        await move(client, 1, HOLDER, 'accepted').expect(403);
        await move(client, 1, 'commander', 'accepted').expect(200);
    });

    test('Dot 第2次必修: legacy card blocked from awaiting pins submitter on reassign, still barred after unblock', async () => {
        const { client, pool } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, coder: HOLDER, reviewer: 'muse-9' }).expect(201);
        await claim(client, 1, HOLDER).expect(200);
        await move(client, 1, HOLDER, 'coding').expect(200);
        await move(client, 1, HOLDER, 'reviewing', { prUrl: PR }).expect(200);
        await move(client, 1, 'muse-9', 'verifying', { mergeSha: SHA }).expect(200);
        await move(client, 1, HOLDER, 'awaiting_acceptance', { evidence: 'E2E 通過' }).expect(200);
        // Legacy card: reached awaiting before submitted_* existed, then went blocked.
        pool.data.tasks[0].submitted_by = null;
        pool.data.tasks[0].submitted_coder = null;
        pool.data.tasks[0].status = 'blocked';
        pool.data.tasks[0].blocked_from = 'awaiting_acceptance';
        pool.data.tasks[0].blocked_by = HOLDER;
        // Reassign while blocked must pin the original submitter before overwriting claimed_by/coder.
        const res = await patch(client, 1, 'commander', { coder: 'muse-2' }).expect(200);
        expect(res.body.task).toMatchObject({ claimedBy: 'muse-2', status: 'blocked',
            submittedBy: HOLDER, submittedCoder: HOLDER });
        // Unblocking back to awaiting must not lose the pin: self-acceptance stays barred.
        await move(client, 1, 'muse-2', 'awaiting_acceptance').expect(200);
        expect((await move(client, 1, HOLDER, 'accepted').expect(403)).body.error).toBe('TASK_FORBIDDEN');
        expect((await move(client, 1, HOLDER, 'reopened', { note: '自己退回' }).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        await move(client, 1, 'commander', 'accepted').expect(200);
    });
});

describe('#103 structured 409/400 detail (409/429/COMMANDER_SHAPE說明)', () => {
    const HOLDER = 'muse-10';
    async function reviewingCard(client, coder = 'muse-8', reviewer = 'muse-9') {
        await create(client, 'commander', { ...BODY, coder, reviewer }).expect(201);
        await claim(client, 1, coder).expect(200);
        await move(client, 1, coder, 'coding').expect(200);
        await move(client, 1, coder, 'reviewing', { prUrl: PR }).expect(200);
    }

    test('missing evidence is a 409 naming the missing field and example', async () => {
        const { client } = await setup({ holder: HOLDER });
        await reviewingCard(client);
        const res = await move(client, 1, HOLDER, 'awaiting_acceptance', {}).expect(409);
        expect(res.body.error).toBe('TASK_TRANSITION');
        expect(res.body.detail).toMatchObject({ currentStatus: 'reviewing', targetStatus: 'awaiting_acceptance',
            reason: 'missing_fields', missingFields: ['evidence'], waitingFor: HOLDER });
        expect(res.body.detail.example).toEqual({ to: 'awaiting_acceptance', evidence: '…' });
        expect(res.body.detail.allowedTransitions).not.toContain('awaiting_acceptance');
        expect(res.body.detail.conditionalTransitions).toContainEqual(expect.objectContaining({ to: 'awaiting_acceptance', missingFields: ['evidence'] }));
        expect(res.body.detail.hint).toContain('現在是 reviewing');
    });

    test('open/cancelled cannot jump to awaiting; 409 lists allowed transitions', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client).expect(201);
        const open = await move(client, 1, HOLDER, 'awaiting_acceptance', { evidence: 'x' }).expect(409);
        expect(open.body.detail).toMatchObject({ currentStatus: 'open', reason: 'transition_not_allowed' });
        expect(open.body.detail.allowedTransitions).toEqual(['cancelled']);
        expect(open.body.detail.conditionalTransitions.map(c => c.to)).toEqual(['blocked']);
        // Listing claimed here made people retry a move that is always refused; the hint names the claim route instead.
        const claimed = await move(client, 1, HOLDER, 'claimed', {}).expect(409);
        expect(claimed.body.detail.allowedTransitions).not.toContain('claimed');
        expect(claimed.body.detail.hint).toContain('/tasks/1/claim');
        await move(client, 1, 'commander', 'cancelled').expect(200);
        const cancelled = await move(client, 1, HOLDER, 'awaiting_acceptance', { evidence: 'x' }).expect(409);
        expect(cancelled.body.detail.allowedTransitions).toEqual([]);
    });

    test('TASK_LIMIT 409 carries the occupying card id, title and status', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, title: '佔名額的卡' }).expect(201);
        await create(client).expect(201);
        await claim(client, 1, OWN).expect(200);
        const res = await claim(client, 2, OWN).expect(409);
        expect(res.body.error).toBe('TASK_LIMIT');
        expect(res.body.detail).toMatchObject({ reason: 'slot_occupied', actor: OWN,
            occupyingTasks: [{ id: 1, title: '佔名額的卡', status: 'claimed' }] });
    });

    test('unknown status and extra fields name the allowed shape without echoing values', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client).expect(201);
        const unknown = await move(client, 1, OWN, 'done').expect(409);
        expect(unknown.body.detail).toMatchObject({ reason: 'unknown_status', targetStatus: 'done' });
        expect(unknown.body.detail.allowedTransitions).toContain('awaiting_acceptance');
        const extra = await client.post(API + '/1/transition').set(auth(OWN))
            .send({ to: 'blocked', note: 'x', bogus: 'secret-value' }).expect(400);
        expect(extra.body.error).toBe('TASK_SHAPE');
        expect(extra.body.detail).toMatchObject({ reason: 'extra_fields', extraFields: ['bogus'] });
        expect(JSON.stringify(extra.body)).not.toContain('secret-value');
    });
});

describe('#135 attach a replacement prUrl while reviewing', () => {
    const CODER = 'muse-8';
    const REVIEWER = 'muse-13';
    const HOLDER = 'muse-10';
    const NEW_PR = 'https://github.com/example/demo/pull/43';
    const attach = (client, id, actor, prUrl) =>
        client.post(API + '/' + id + '/pr-url').set(auth(actor)).send({ prUrl });

    async function reviewingCard(client, extra = {}) {
        await create(client, 'commander',
            { ...BODY, repo: 'example/demo', coder: CODER, reviewer: REVIEWER, ...extra }).expect(201);
        await claim(client, 1, CODER).expect(200);
        await move(client, 1, CODER, 'coding').expect(200);
        await move(client, 1, CODER, 'reviewing', { prUrl: PR }).expect(200);
    }

    test('coder attaches the new PR: links grow, current moves, status/waitingFor stay, event logged', async () => {
        const { client } = await setup({ holder: HOLDER });
        await reviewingCard(client);
        const res = await attach(client, 1, CODER, NEW_PR).expect(200);
        expect(res.body.task).toMatchObject({ status: 'reviewing', waitingFor: HOLDER,
            prUrls: [PR, NEW_PR], currentPrUrl: NEW_PR });
        const shown = await detail(client, 1).expect(200);
        expect(shown.body.task.prUrls).toEqual([PR, NEW_PR]);
        const notes = shown.body.events.map(event => event.note).filter(Boolean);
        expect(notes).toContain('補掛現行 PR：' + NEW_PR);
        const last = shown.body.events.at(-1);
        expect(last).toMatchObject({ actor: CODER, fromStatus: 'reviewing', toStatus: 'reviewing' });
    });

    test('re-sending the same URL (even with a trailing slash) is idempotent', async () => {
        const { client } = await setup({ holder: HOLDER });
        await reviewingCard(client);
        await attach(client, 1, CODER, NEW_PR).expect(200);
        const before = (await detail(client, 1).expect(200)).body.events.length;
        const again = await attach(client, 1, CODER, NEW_PR + '/').expect(200);
        expect(again.body.task.prUrls).toEqual([PR, NEW_PR]);
        expect((await detail(client, 1).expect(200)).body.events.length).toBe(before);
    });

    test('seat holder, commander and admin may attach on the coder\'s behalf', async () => {
        const { client } = await setup({ holder: HOLDER });
        await reviewingCard(client);
        await attach(client, 1, HOLDER, NEW_PR).expect(200);
        await attach(client, 1, 'commander', 'https://github.com/example/demo/pull/44').expect(200);
        const res = await attach(client, 1, 'admin', 'https://github.com/example/demo/pull/45').expect(200);
        expect(res.body.task.currentPrUrl).toBe('https://github.com/example/demo/pull/45');
        expect(res.body.task.prUrls).toHaveLength(4);
        // 12/18 escalate-1014: the console attaches a second PR whose title names the card
        const byConsole = await attach(client, 1, 'console', 'https://github.com/example/demo/pull/46').expect(200);
        expect(byConsole.body.task.currentPrUrl).toBe('https://github.com/example/demo/pull/46');
        expect(byConsole.body.task.prUrls).toHaveLength(5);
    });

    test('counterexamples: reviewer/other muse 403, bad format and repo mismatch 400 with reasons', async () => {
        const { client } = await setup({ holder: HOLDER });
        await reviewingCard(client);
        expect((await attach(client, 1, REVIEWER, NEW_PR).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        expect((await attach(client, 1, OTHER, NEW_PR).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        expect((await attach(client, 1, 'duet-ro', NEW_PR).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        const bad = await attach(client, 1, CODER, 'https://example.com/pull/43').expect(400);
        expect(bad.body.detail).toMatchObject({ reason: 'invalid_pr_url', field: 'prUrl' });
        const mismatch = await attach(client, 1, CODER, 'https://github.com/other/repo/pull/43').expect(400);
        expect(mismatch.body.detail).toMatchObject({ reason: 'pr_repo_mismatch', expectedRepo: 'example/demo' });
        const missing = await client.post(API + '/1/pr-url').set(auth(CODER)).send({}).expect(400);
        expect(missing.body.detail).toMatchObject({ reason: 'missing_field', field: 'prUrl' });
        // None of the refused attempts changed the card.
        expect((await detail(client, 1).expect(200)).body.task.prUrls).toEqual([PR]);
    });

    test('not before reviewing: coding and terminal cards are refused', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander',
            { ...BODY, repo: 'example/demo', coder: CODER, reviewer: REVIEWER }).expect(201);
        await claim(client, 1, CODER).expect(200);
        await move(client, 1, CODER, 'coding').expect(200);
        const early = await attach(client, 1, CODER, NEW_PR).expect(409);
        expect(early.body.detail).toMatchObject({ reason: 'pr_url_attach_requires_reviewing_or_later',
            currentStatus: 'coding' });
        await move(client, 1, CODER, 'reviewing', { prUrl: PR }).expect(200);
        await move(client, 1, 'commander', 'cancelled').expect(200);
        const closed = await attach(client, 1, CODER, NEW_PR).expect(409);
        expect(closed.body.detail).toMatchObject({ reason: 'terminal_task', currentStatus: 'cancelled' });
    });

    test('a card without a repo accepts any repo; repo match is case-insensitive', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, coder: CODER, reviewer: REVIEWER }).expect(201);
        await claim(client, 1, CODER).expect(200);
        await move(client, 1, CODER, 'coding').expect(200);
        await move(client, 1, CODER, 'reviewing', { prUrl: PR }).expect(200);
        await attach(client, 1, CODER, 'https://github.com/anyone/anything/pull/7').expect(200);
    });
});

describe('#143 attach prUrl while verifying / awaiting acceptance (multi-PR cards)', () => {
    const CODER = 'muse-8';
    const REVIEWER = 'muse-13';
    const HOLDER = 'muse-10';
    const SECOND_PR = 'https://github.com/example/demo/pull/105';
    const attach = (client, id, actor, prUrl) =>
        client.post(API + '/' + id + '/pr-url').set(auth(actor)).send({ prUrl });

    async function verifyingCard(client) {
        await create(client, 'commander',
            { ...BODY, repo: 'example/demo', coder: CODER, reviewer: REVIEWER }).expect(201);
        await claim(client, 1, CODER).expect(200);
        await move(client, 1, CODER, 'coding').expect(200);
        await move(client, 1, CODER, 'reviewing', { prUrl: PR }).expect(200);
        await move(client, 1, 'commander', 'verifying', { mergeSha: SHA }).expect(200);
    }

    test('verifying: second PR appends, current moves, status/coder/reviewer/mergeSha unchanged', async () => {
        const { client } = await setup({ holder: HOLDER });
        await verifyingCard(client);
        const res = await attach(client, 1, CODER, SECOND_PR).expect(200);
        expect(res.body.task).toMatchObject({ status: 'verifying', coder: CODER, reviewer: REVIEWER,
            mergeSha: SHA, prUrls: [PR, SECOND_PR], currentPrUrl: SECOND_PR });
        const shown = await detail(client, 1).expect(200);
        expect(shown.body.task).toMatchObject({ status: 'verifying', mergeSha: SHA });
        const last = shown.body.events.at(-1);
        expect(last).toMatchObject({ actor: CODER, fromStatus: 'verifying', toStatus: 'verifying',
            note: '補掛現行 PR：' + SECOND_PR });
    });

    test('awaiting_acceptance: holder/commander may attach; re-attaching an older link makes it current again', async () => {
        const { client } = await setup({ holder: HOLDER });
        await verifyingCard(client);
        await attach(client, 1, CODER, SECOND_PR).expect(200);
        await move(client, 1, REVIEWER, 'awaiting_acceptance', { evidence: 'E2E 全過' }).expect(200);
        const third = 'https://github.com/example/demo/pull/106';
        const res = await attach(client, 1, HOLDER, third).expect(200);
        expect(res.body.task).toMatchObject({ status: 'awaiting_acceptance',
            prUrls: [PR, SECOND_PR, third], currentPrUrl: third, mergeSha: SHA });
        // De-duplicated: attaching an already-listed link moves it last instead of duplicating it.
        const again = await attach(client, 1, 'commander', PR + '/').expect(200);
        expect(again.body.task.prUrls).toEqual([SECOND_PR, third, PR]);
        expect(again.body.task.currentPrUrl).toBe(PR);
        // Re-sending the current link stays idempotent (no new event).
        const before = (await detail(client, 1).expect(200)).body.events.length;
        await attach(client, 1, CODER, PR).expect(200);
        expect((await detail(client, 1).expect(200)).body.events.length).toBe(before);
    });

    test('a card created with a bare repo name takes that owner\'s PRs (12/27 escalate-5961)', async () => {
        const { client, pool } = await setup({ holder: HOLDER });
        const made = await create(client, 'commander', { ...BODY, repo: 'wishlist-app', coder: CODER, reviewer: REVIEWER }).expect(201);
        expect(made.body.task.repo).toBe('HankHuang0516/wishlist-app');
        // A card stored before this fix still has the bare name.
        pool.data.tasks[0].repo = 'wishlist-app';
        await claim(client, 1, CODER).expect(200);
        const pr = 'https://github.com/HankHuang0516/wishlist-app/pull/609';
        expect((await move(client, 1, CODER, 'reviewing', { prUrl: 'https://github.com/other/wishlist-app/pull/7' }).expect(400)).body.detail.reason).toBe('pr_repo_mismatch');
        expect((await move(client, 1, CODER, 'reviewing', { prUrl: pr }).expect(200)).body.task.prUrls).toEqual([pr]);
    });
    test('a PR from another repo of the same owner attaches (12/18 escalate-1158: kids card + its EClaw PR)', async () => {
        const { client } = await setup({ holder: HOLDER });
        await verifyingCard(client);
        const sameOwner = 'https://github.com/example/site/pull/5836';
        const ok = await attach(client, 1, 'console', sameOwner).expect(200);
        expect(ok.body.task.prUrls).toEqual([PR, sameOwner]);
        // A different owner is still refused.
        expect((await attach(client, 1, 'console', 'https://github.com/other/demo/pull/7').expect(400)).body.detail.reason).toBe('pr_repo_mismatch');
    });

    test('counterexamples in verifying: reviewer/other 403, bad format 400, accepted 409', async () => {
        const { client } = await setup({ holder: HOLDER });
        await verifyingCard(client);
        expect((await attach(client, 1, REVIEWER, SECOND_PR).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        expect((await attach(client, 1, OTHER, SECOND_PR).expect(403)).body.error).toBe('TASK_FORBIDDEN');
        const bad = await attach(client, 1, CODER, 'https://example.com/pull/105').expect(400);
        expect(bad.body.detail).toMatchObject({ reason: 'invalid_pr_url', field: 'prUrl' });
        const mismatch = await attach(client, 1, CODER, 'https://github.com/other/repo/pull/105').expect(400);
        expect(mismatch.body.detail).toMatchObject({ reason: 'pr_repo_mismatch', expectedRepo: 'example/demo' });
        expect((await detail(client, 1).expect(200)).body.task.prUrls).toEqual([PR]);
        await move(client, 1, REVIEWER, 'awaiting_acceptance', { evidence: 'E2E 全過' }).expect(200);
        await move(client, 1, HOLDER, 'accepted').expect(200);
        const closed = await attach(client, 1, CODER, SECOND_PR).expect(409);
        expect(closed.body.detail).toMatchObject({ reason: 'terminal_task', currentStatus: 'accepted' });
    });
});

describe('#138 return to verifying when acceptance evidence is too thin', () => {
    const CODER = 'muse-8';
    const REVIEWER = 'muse-13';
    const HOLDER = 'muse-10';

    async function awaitingCard(client) {
        await create(client, 'commander',
            { ...BODY, repo: 'example/demo', coder: CODER, reviewer: REVIEWER }).expect(201);
        await claim(client, 1, CODER).expect(200);
        await move(client, 1, CODER, 'coding').expect(200);
        await move(client, 1, CODER, 'reviewing', { prUrl: PR }).expect(200);
        await move(client, 1, HOLDER, 'verifying', { mergeSha: SHA }).expect(200);
        await move(client, 1, REVIEWER, 'awaiting_acceptance', { evidence: '程式實查通過' }).expect(200);
    }

    test('holder returns it: waitingFor=reviewer, coder/prUrls/mergeSha/evidence kept, missing items logged and mailed', async () => {
        const { client, pool } = await setup({ holder: HOLDER });
        await awaitingCard(client);
        const res = await move(client, 1, HOLDER, 'verifying',
            { note: '缺：逐條 E2E 截圖（360/390/1280）、舊功能回歸' }).expect(200);
        expect(res.body.task).toMatchObject({ status: 'verifying', waitingFor: REVIEWER, coder: CODER,
            reviewer: REVIEWER, prUrls: [PR], mergeSha: SHA, evidence: '程式實查通過' });
        const shown = await detail(client, 1).expect(200);
        expect(shown.body.events.at(-1)).toMatchObject({ actor: HOLDER, fromStatus: 'awaiting_acceptance',
            toStatus: 'verifying', note: '缺：逐條 E2E 截圖（360/390/1280）、舊功能回歸' });
        expect(pool.data.mail.at(-1).slice(0, 3)).toEqual([HOLDER, REVIEWER, 'info']);
    });

    test('reviewer returns it, supplements evidence, and only the reviewer re-submits', async () => {
        const { client } = await setup({ holder: HOLDER });
        await awaitingCard(client);
        const back = await move(client, 1, REVIEWER, 'verifying', { note: '缺：手機尺寸截圖' }).expect(200);
        expect(back.body.task).toMatchObject({ status: 'verifying', waitingFor: REVIEWER });
        // The coder cannot use the return to self-submit for acceptance (#106 guard still applies).
        await move(client, 1, CODER, 'awaiting_acceptance', { evidence: '我補好了' }).expect(409);
        const again = await move(client, 1, REVIEWER, 'awaiting_acceptance',
            { evidence: '逐條對驗收：360/390/1280 截圖附卡、回歸通過、console 0' }).expect(200);
        expect(again.body.task).toMatchObject({ status: 'awaiting_acceptance', waitingFor: HOLDER,
            evidence: '逐條對驗收：360/390/1280 截圖附卡、回歸通過、console 0' });
    });

    test('missing note is 400 for holder and reviewer, and changes nothing', async () => {
        const { client } = await setup({ holder: HOLDER });
        await awaitingCard(client);
        const noNote = await move(client, 1, HOLDER, 'verifying').expect(400);
        expect(noNote.body.detail).toMatchObject({ reason: 'missing_fields', missingFields: ['note'] });
        await move(client, 1, REVIEWER, 'verifying', { note: '   ' }).expect(400);
        expect((await detail(client, 1).expect(200)).body.task.status).toBe('awaiting_acceptance');
    });

    test('counterexamples: coder, other muse and non-holder supervisor 403; forged identity fields 400', async () => {
        const { client } = await setup({ holder: HOLDER });
        await awaitingCard(client);
        for (const actor of [CODER, OTHER, 'commander', 'admin']) {
            const res = await move(client, 1, actor, 'verifying', { note: '缺截圖' }).expect(403);
            expect(res.body.error).toBe('TASK_FORBIDDEN');
        }
        const forged = await client.post(API + '/1/transition').set(auth(CODER))
            .send({ to: 'verifying', note: '缺截圖', actor: REVIEWER }).expect(400);
        expect(forged.body.detail).toMatchObject({ reason: 'extra_fields', extraFields: ['actor'] });
        expect((await detail(client, 1).expect(200)).body.task.status).toBe('awaiting_acceptance');
    });

    test('an accepted card cannot be returned to verifying', async () => {
        const { client } = await setup({ holder: HOLDER });
        await awaitingCard(client);
        await move(client, 1, HOLDER, 'accepted').expect(200);
        await move(client, 1, HOLDER, 'verifying', { note: '缺截圖' }).expect(409);
        await move(client, 1, REVIEWER, 'verifying', { note: '缺截圖' }).expect(409);
        expect((await detail(client, 1).expect(200)).body.task.status).toBe('accepted');
    });
});

describe('#141 non-code cards can name a reviewer (checker)', () => {
    const EXEC = 'muse-8';
    const CHECKER = 'muse-13';
    const HOLDER = 'muse-10';
    const patch = (client, id, actor, body) => client.patch(API + '/' + id).set(auth(actor)).send(body);
    const note = (client, id, actor) => client.post(API + '/' + id + '/note').set(auth(actor)).send({ note: '核對留言' });
    const nonCode = kind => ({ title: '核對卡', requirements: '執行：' + EXEC + '｜核對：' + CHECKER + '\n做事',
        acceptance: '核對通過', kind });

    test.each(['verify', 'ops', 'other'])('%s card: 核對 parsed to reviewer, read back, PATCH reassigns', async kind => {
        const { client } = await setup({ holder: HOLDER });
        const made = await create(client, 'commander', nonCode(kind)).expect(201);
        expect(made.body.task).toMatchObject({ kind, coder: null, reviewer: CHECKER, status: 'open' });
        const shown = await detail(client, 1, 'commander').expect(200);
        expect(shown.body.task.reviewer).toBe(CHECKER);
        const res = await patch(client, 1, HOLDER, { reviewer: 'muse-9' }).expect(200);
        expect(res.body.task).toMatchObject({ reviewer: 'muse-9', coder: null });
        // explicit reviewer field also works on non-code; coder on non-code stays refused
        await create(client, 'commander', { ...nonCode(kind), requirements: '做事', reviewer: CHECKER }).expect(201);
        await create(client, 'commander', { ...nonCode(kind), coder: EXEC, reviewer: CHECKER }).expect(400);
    });

    test('checker notes, executor hands over, checker submits / returns evidence (#138 rules)', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', nonCode('verify')).expect(201);
        await claim(client, 1, CHECKER).expect(403); // checker may not claim and self-verify
        await claim(client, 1, EXEC).expect(200);
        await note(client, 1, CHECKER).expect(200); // the #136 403 is fixed
        await note(client, 1, OTHER).expect(200); // #165: cross-card note allowed
        const handed = await move(client, 1, EXEC, 'verifying', { note: '做完了，請核對' }).expect(200);
        expect(handed.body.task).toMatchObject({ status: 'verifying', waitingFor: CHECKER });
        await move(client, 1, EXEC, 'awaiting_acceptance', { evidence: '自己說過' }).expect(409);
        await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: '逐條核對通過' }).expect(200);
        await move(client, 1, CHECKER, 'verifying').expect(400); // missing-items note required (#138)
        const back = await move(client, 1, CHECKER, 'verifying', { note: '缺：截圖' }).expect(200);
        expect(back.body.task).toMatchObject({ status: 'verifying', waitingFor: CHECKER });
        await move(client, 1, CHECKER, 'claimed', { note: '第 2 條不符，退回執行者' }).expect(200);
        await move(client, 1, EXEC, 'verifying').expect(200);
        await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: '補齊，逐條通過' }).expect(200);
    });

    test('counterexamples: reviewer=executor, forged identity, accepted card, unauthorized', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', nonCode('ops')).expect(201);
        await claim(client, 1, EXEC).expect(200);
        await patch(client, 1, HOLDER, { reviewer: EXEC }).expect(400); // checker = claimed executor
        await patch(client, 1, OTHER, { reviewer: 'muse-9' }).expect(403);
        const forged = await client.post(API + '/1/transition').set(auth(OTHER))
            .send({ to: 'verifying', actor: CHECKER }).expect(400);
        expect(forged.body.detail).toMatchObject({ reason: 'extra_fields', extraFields: ['actor'] });
        await move(client, 1, EXEC, 'verifying').expect(200);
        await move(client, 1, OTHER, 'awaiting_acceptance', { evidence: '路人' }).expect(409);
        await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: '核對通過' }).expect(200);
        await move(client, 1, HOLDER, 'accepted').expect(200);
        await note(client, 1, CHECKER).expect(409);
        await move(client, 1, CHECKER, 'verifying', { note: '缺證據' }).expect(409);
        expect((await detail(client, 1, 'commander').expect(200)).body.task.status).toBe('accepted');
    });
});

describe('#173 non-code claimed/coding submit and verifying without mergeSha', () => {
    const EXEC = 'muse-13';
    const CHECKER = 'muse-5';
    const HOLDER = 'muse-10';
    const nonCode = kind => ({ title: '核對卡', requirements: '執行：' + EXEC + '｜核對：' + CHECKER + '\n做事',
        acceptance: '核對通過', kind });

    test.each(['ops', 'verify', 'other'])('%s: checker submits claimed card with evidence (#172)', async kind => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', nonCode(kind)).expect(201);
        await claim(client, 1, EXEC).expect(200);
        await move(client, 1, CHECKER, 'awaiting_acceptance').expect(409); // evidence required
        await move(client, 1, OTHER, 'awaiting_acceptance', { evidence: '路人' }).expect(409);
        await move(client, 1, OTHER, 'verifying').expect(409);
        const done = await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: '逐條核對通過' }).expect(200);
        expect(done.body.task).toMatchObject({ status: 'awaiting_acceptance', evidence: '逐條核對通過', waitingFor: HOLDER });
        await move(client, 1, HOLDER, 'accepted').expect(200);
        await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: '結案卡' }).expect(409);
        await move(client, 1, CHECKER, 'verifying').expect(409);
    });

    test('verifying needs no mergeSha on non-code; executor and seat can also submit', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', nonCode('verify')).expect(201);
        await claim(client, 1, EXEC).expect(200);
        const checking = await move(client, 1, CHECKER, 'verifying').expect(200); // no mergeSha
        expect(checking.body.task).toMatchObject({ status: 'verifying', waitingFor: CHECKER, mergeSha: null });
        await move(client, 1, CHECKER, 'claimed', { note: '退回' }).expect(200);
        await move(client, 1, EXEC, 'awaiting_acceptance', { evidence: '執行者附證據' }).expect(200);
        await move(client, 1, HOLDER, 'claimed', { note: '驗收退回' }).expect(200);
        const bySeat = await move(client, 1, HOLDER, 'awaiting_acceptance', { evidence: '值班附證據' }).expect(200);
        expect(bySeat.body.task).toMatchObject({ status: 'awaiting_acceptance', evidence: '值班附證據' });
        // no reviewer named: executor still hands to verifying without mergeSha
        await create(client, 'commander', { title: '雜事', requirements: '做事', acceptance: '完成', kind: 'other' }).expect(201);
        await claim(client, 2, EXEC).expect(200);
        await move(client, 2, EXEC, 'verifying').expect(200);
    });

    test('coding non-code: checker/seat submit with evidence, counterexamples refused', () => {
        const base = { id: 1, kind: 'ops', status: 'coding', claimed_by: EXEC, coder: null, reviewer: CHECKER, pr_urls: [] };
        const input = extra => ({ to: 'awaiting_acceptance', note: null, evidence: '證據', prUrl: null, mergeSha: null, ...extra });
        expect(tasks.decideTransition(base, CHECKER, input(), HOLDER).next).toMatchObject({ status: 'awaiting_acceptance', evidence: '證據' });
        expect(tasks.decideTransition(base, HOLDER, input(), HOLDER).next.status).toBe('awaiting_acceptance');
        expect(tasks.decideTransition({ ...base, status: 'claimed' }, CHECKER, input(), HOLDER).next.status).toBe('awaiting_acceptance');
        expect(() => tasks.decideTransition(base, CHECKER, input({ evidence: null }), HOLDER)).toThrow('TASK_TRANSITION');
        expect(() => tasks.decideTransition(base, OTHER, input(), HOLDER)).toThrow('TASK_TRANSITION');
        expect(() => tasks.decideTransition({ ...base, status: 'accepted' }, CHECKER, input(), HOLDER)).toThrow('TASK_TRANSITION');
        // verifying from coding without mergeSha, checker included
        const verify = { to: 'verifying', note: null, evidence: null, prUrl: null, mergeSha: null };
        expect(tasks.decideTransition(base, CHECKER, verify, HOLDER).next.status).toBe('verifying');
        expect(() => tasks.decideTransition(base, OTHER, verify, HOLDER)).toThrow('TASK_TRANSITION');
    });

    test('checker sending back a claimed non-code card gets a hint: just leave a note (12/18 #182)', () => {
        const base = { id: 1, kind: 'verify', status: 'claimed', claimed_by: EXEC, coder: null, reviewer: CHECKER, pr_urls: [] };
        const input = to => ({ to, note: '截圖沒附卡', evidence: null, prUrl: null, mergeSha: null });
        for (const [status, to] of [['claimed', 'coding'], ['coding', 'claimed'], ['claimed', 'reopened']]) {
            let err;
            try { tasks.decideTransition({ ...base, status }, CHECKER, input(to), HOLDER); } catch (e) { err = e; }
            expect(err && err.code).toBe('TASK_TRANSITION');
            expect(err.detail.hint).toMatch(/留言寫清楚缺什麼/);
        }
        // others keep the bare refusal (no checker hint)
        let other;
        try { tasks.decideTransition(base, OTHER, input('coding'), HOLDER); } catch (e) { other = e; }
        expect(other && other.detail && other.detail.hint).toBeUndefined();
        // code cards: no checker hint
        let code;
        try { tasks.decideTransition({ ...base, kind: 'code', coder: 'muse-3' }, CHECKER, input('claimed'), HOLDER); } catch (e) { code = e; }
        expect(code && code.detail && code.detail.hint).toBeUndefined();
    });

    test('code cards unchanged: muse coder/reviewer cannot self-submit from claimed', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { ...BODY, requirements: '寫：muse-3｜驗：' + CHECKER }).expect(201);
        await claim(client, 1, 'muse-3').expect(200);
        await move(client, 1, 'muse-3', 'awaiting_acceptance', { evidence: '自己轉' }).expect(409);
        await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: '驗的人代轉' }).expect(409);
        await move(client, 1, CHECKER, 'verifying').expect(409); // code still needs mergeSha
        await move(client, 1, 'muse-3', 'verifying').expect(409);
    });
});


describe('看板卡 1539: checker submit and on-behalf submit do not deadlock acceptance', () => {
    const EXEC = 'muse-13', CHECKER = 'muse-5', HOLDER = 'muse-10';
    const card = kind => ({ title: '核對卡', requirements: '執行：' + EXEC + '｜核對：' + CHECKER + '\n做事',
        acceptance: '核對通過', kind });
    const note = (client, id, actor, text) => client.post(API + '/' + id + '/note').set(auth(actor)).send({ note: text });

    test.each(['ops', 'verify'])('%s replay 1495: checker submits an open card after 未解釋 0, holder accepts', async kind => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', card(kind)).expect(201);
        await note(client, 1, CHECKER, '逐條核對，未解釋 0').expect(200);
        const done = await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: '逐條核對，未解釋 0' }).expect(200);
        expect(done.body.task).toMatchObject({ status: 'awaiting_acceptance', submittedBy: CHECKER, waitingFor: HOLDER });
        await move(client, 1, CHECKER, 'accepted').expect(409);
        await move(client, 1, HOLDER, 'accepted').expect(200);
    });

    test('replay 1204: holder submits on behalf of the checker, submitter is the checker, holder can accept', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', card('ops')).expect(201);
        await claim(client, 1, HOLDER).expect(200);
        await note(client, 1, CHECKER, '再核，未解釋 0').expect(200);
        const done = await move(client, 1, HOLDER, 'awaiting_acceptance',
            { evidence: '核對人未解釋 0，值班代轉', submittedFor: CHECKER }).expect(200);
        expect(done.body.task).toMatchObject({ status: 'awaiting_acceptance', submittedBy: CHECKER, claimedBy: null });
        await move(client, 1, CHECKER, 'accepted').expect(409);
        await move(client, 1, HOLDER, 'accepted').expect(200);
    });

    test('on-behalf submit for someone with no check record, or by a non-supervisor, is refused', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', card('verify')).expect(201);
        await claim(client, 1, EXEC).expect(200);
        await move(client, 1, HOLDER, 'awaiting_acceptance', { evidence: '代轉', submittedFor: CHECKER }).expect(409);
        await note(client, 1, OTHER, '未解釋 0').expect(200);
        await move(client, 1, HOLDER, 'awaiting_acceptance', { evidence: '代轉', submittedFor: OTHER }).expect(409);
        await note(client, 1, CHECKER, '未解釋 0').expect(200);
        await move(client, 1, EXEC, 'awaiting_acceptance', { evidence: '代轉', submittedFor: CHECKER }).expect(409);
        await move(client, 1, HOLDER, 'awaiting_acceptance', { evidence: '代轉', submittedFor: CHECKER }).expect(200);
    });

    test('self-accept stays blocked and the refusal names who can accept, or 要 Mac', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', card('ops')).expect(201);
        await claim(client, 1, EXEC).expect(200);
        await move(client, 1, EXEC, 'awaiting_acceptance', { evidence: '做完了' }).expect(200);
        const own = await move(client, 1, EXEC, 'accepted').expect(409);
        expect(own.body.detail.whoCanAccept).toContain(HOLDER);
        // holder did and submitted it themself: nobody on the desk can close it
        await create(client, 'commander', card('ops')).expect(201);
        await claim(client, 2, HOLDER).expect(200);
        await move(client, 2, HOLDER, 'awaiting_acceptance', { evidence: '自己做的' }).expect(200);
        const stuck = await move(client, 2, HOLDER, 'accepted').expect(403);
        expect(stuck.body.detail.whoCanAccept).toBe('要 Mac');
        expect(stuck.body.detail.hint).toContain('要 Mac');
    });

    test('executor is the holder: on-behalf submit keeps claimed_by, holder cannot accept own work', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { title: '核對卡', kind: 'ops', acceptance: '核對通過',
            requirements: '執行：' + HOLDER + '｜核對：' + CHECKER + '\n做事' }).expect(201);
        await claim(client, 1, HOLDER).expect(200);
        await note(client, 1, CHECKER, '逐條核對，未解釋 0').expect(200);
        const done = await move(client, 1, HOLDER, 'awaiting_acceptance',
            { evidence: '核對人未解釋 0，值班代轉', submittedFor: CHECKER }).expect(200);
        expect(done.body.task).toMatchObject({ status: 'awaiting_acceptance', submittedBy: CHECKER, claimedBy: HOLDER });
        const refused = await move(client, 1, HOLDER, 'accepted').expect(403);
        expect(refused.body.detail.whoCanAccept).toBe('要 Mac');
    });

    test('executor is the holder: checker submitting themself also keeps claimed_by', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { title: '核對卡', kind: 'verify', acceptance: '核對通過',
            requirements: '執行：' + HOLDER + '｜核對：' + CHECKER + '\n做事' }).expect(201);
        await claim(client, 1, HOLDER).expect(200);
        const done = await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: '逐條核對，未解釋 0' }).expect(200);
        expect(done.body.task).toMatchObject({ status: 'awaiting_acceptance', submittedBy: CHECKER, claimedBy: HOLDER });
        const refused = await move(client, 1, HOLDER, 'accepted').expect(403);
        expect(refused.body.detail.whoCanAccept).toBe('要 Mac');
    });

    test('no executor named: on-behalf submit keeps claimed_by, holder cannot accept', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { title: '核對卡', kind: 'ops', acceptance: '核對通過',
            requirements: '核對：' + CHECKER + '\n做事' }).expect(201);
        await claim(client, 1, HOLDER).expect(200);
        await note(client, 1, CHECKER, '逐條核對，未解釋 0').expect(200);
        const done = await move(client, 1, HOLDER, 'awaiting_acceptance',
            { evidence: '核對人未解釋 0，值班代轉', submittedFor: CHECKER }).expect(200);
        expect(done.body.task).toMatchObject({ status: 'awaiting_acceptance', submittedBy: CHECKER, claimedBy: HOLDER });
        const refused = await move(client, 1, HOLDER, 'accepted').expect(403);
        expect(refused.body.detail.whoCanAccept).toBe('要 Mac');
    });

    test('on-behalf submit reads the checker latest 未解釋 count, not any earlier 0', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', card('ops')).expect(201);
        await claim(client, 1, HOLDER).expect(200);
        await note(client, 1, CHECKER, '先核，未解釋 0').expect(200);
        await note(client, 1, CHECKER, '再核，未解釋 1').expect(200);
        await move(client, 1, HOLDER, 'awaiting_acceptance',
            { evidence: '值班代轉', submittedFor: CHECKER }).expect(409);
        await note(client, 1, CHECKER, '修好再核，未解釋 0').expect(200);
        await move(client, 1, HOLDER, 'awaiting_acceptance',
            { evidence: '值班代轉', submittedFor: CHECKER }).expect(200);
        await move(client, 1, HOLDER, 'accepted').expect(200);
    });

    test('checker who checked cannot accept even as holder; refusal names 要 Mac', async () => {
        const { client } = await setup({ holder: CHECKER });
        await create(client, 'commander', card('verify')).expect(201);
        await claim(client, 1, EXEC).expect(200);
        await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: '未解釋 0' }).expect(200);
        const refused = await move(client, 1, CHECKER, 'accepted').expect(403);
        expect(refused.body.detail.whoCanAccept).toBe('要 Mac');
    });
});

describe('12/29 escalate-6762: a code card without a PR is submitted by its checker', () => {
    const WRITER = 'muse-27', CHECKER = 'muse-22', HOLDER = 'muse-11', PR = 'https://github.com/example/demo/pull/9';
    const CLEAN = 'Mac 直接改中樞上線；逐條核對，未解釋 0';
    const card = { title: '#1326 重播', requirements: '寫：' + WRITER + '｜驗：' + CHECKER + '\nMac 改巡檢', acceptance: '核對通過', kind: 'code' };
    const started = async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', card).expect(201);
        await claim(client, 1, WRITER).expect(200);
        return client;
    };

    test.each(['claimed', 'coding'])('from %s: the checker submits with 未解釋 0, then the seat accepts', async from => {
        const client = await started();
        if (from === 'coding') await move(client, 1, WRITER, 'coding').expect(200);
        const done = await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: CLEAN }).expect(200);
        expect(done.body.task).toMatchObject({ status: 'awaiting_acceptance', evidence: CLEAN, waitingFor: HOLDER });
        await move(client, 1, WRITER, 'accepted').expect(409);
        await move(client, 1, HOLDER, 'accepted').expect(200);
    });

    test('the writer, a passer-by and an unfinished check are refused, and the 409 names who can', async () => {
        const client = await started();
        const own = await move(client, 1, WRITER, 'awaiting_acceptance', { evidence: CLEAN }).expect(409);
        expect(own.body.detail).toMatchObject({ whoCanTransition: [CHECKER, HOLDER], hint: expect.stringContaining('由驗的人 ' + CHECKER) });
        await move(client, 1, OTHER, 'awaiting_acceptance', { evidence: CLEAN }).expect(409);
        for (const evidence of ['看過了', '未解釋 1', '未解釋 0.5', '未解釋 10']) await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence }).expect(409);
        // a card whose holder is also named as checker, or that names no checker, gets no shortcut
        const base = { id: 1, kind: 'code', status: 'coding', claimed_by: WRITER, coder: WRITER, reviewer: CHECKER, pr_urls: [], merge_sha: null };
        const input = { to: 'awaiting_acceptance', note: null, evidence: CLEAN, prUrl: null, mergeSha: null };
        expect(tasks.decideTransition(base, CHECKER, input, HOLDER).next.status).toBe('awaiting_acceptance');
        for (const over of [{ claimed_by: CHECKER }, { coder: CHECKER }, { reviewer: null }]) {
            expect(() => tasks.decideTransition({ ...base, ...over }, CHECKER, input, HOLDER)).toThrow('TASK_TRANSITION');
        }
    });

    test('once there is a PR or a merge the PR rules are back', async () => {
        const base = { id: 1, kind: 'code', status: 'coding', claimed_by: WRITER, coder: WRITER, reviewer: CHECKER, pr_urls: [], merge_sha: null };
        const input = extra => ({ to: 'awaiting_acceptance', note: null, evidence: CLEAN, prUrl: null, mergeSha: null, ...extra });
        for (const over of [{ pr_urls: [PR] }, { merge_sha: 'abc1234' }]) expect(() => tasks.decideTransition({ ...base, ...over }, CHECKER, input(), HOLDER)).toThrow('TASK_TRANSITION');
        expect(() => tasks.decideTransition(base, CHECKER, input({ prUrl: PR }), HOLDER)).toThrow('TASK_TRANSITION');
        // the writer attached one later
        const client = await started();
        await move(client, 1, WRITER, 'coding').expect(200);
        await move(client, 1, WRITER, 'reviewing', { prUrl: PR }).expect(200);
        await move(client, 1, HOLDER, 'coding', { note: '退回' }).expect(200);
        const refused = await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: CLEAN }).expect(409);
        expect(refused.body.detail.hint).toContain('這張卡有 PR');
    });

    test('a PR the writer only wrote in a note still counts', async () => {
        const client = await started();
        await move(client, 1, WRITER, 'blocked', { note: 'PR 在 ' + PR + ' 等 Mac；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
        await move(client, 1, WRITER, 'claimed').expect(200);
        const refused = await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: CLEAN }).expect(409);
        expect(refused.body.detail).toMatchObject({ reason: 'pr_not_attached', pr: PR });
    });

    test('#1324 replay: the writer trying to submit a card in verifying is told whose move it is', async () => {
        const client = await started();
        await move(client, 1, WRITER, 'verifying', { mergeSha: '87deefa604f4' }).expect(200);
        const refused = await move(client, 1, WRITER, 'awaiting_acceptance', { evidence: CLEAN }).expect(409);
        expect(refused.body.detail).toMatchObject({ reason: 'checker_must_submit', whoCanTransition: [CHECKER, HOLDER] });
        await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: CLEAN }).expect(200);
    });

    test('#1162 replay: blocked on the Mac, the checker is told the two steps, and they work', async () => {
        const client = await started();
        await move(client, 1, WRITER, 'blocked', { note: '等 Mac；等誰：Mac；等什麼：處理；再看：01/03 09:00', waitingOn: 'mac' }).expect(200);
        const refused = await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: CLEAN }).expect(409);
        expect(refused.body.detail.hint).toContain('先轉回 claimed');
        await move(client, 1, CHECKER, 'claimed').expect(200);
        await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: CLEAN }).expect(200);
    });

    test('creating a code card that names no repository gets a hint, never a refusal', async () => {
        const { client } = await setup({ holder: HOLDER });
        const hint = async over => (await create(client, 'commander', { ...card, ...over }).expect(201)).body.hint;
        expect(await hint({})).toContain('ops 或 other');
        expect(await hint({ requirements: '寫：muse-4｜驗：muse-26\n公開 repo／對外文字不放金鑰，PR 不貼正式站數字' })).toContain('ops 或 other');
        for (const over of [{ repo: 'EClaw' }, { requirements: '改 repo：wishlist-app 的首頁' }, { acceptance: 'EClaw#6731 合併' },
            { requirements: '看 https://github.com/example/demo' }, { kind: 'ops', requirements: '執行：muse-4\n查核' }]) expect(await hint(over)).toBeUndefined();
    });
});

describe('12/19 escalate-1309: roles below 「照共用設計手冊」, legacy null reviewer, non-code send-back via coding', () => {
    const HOLDER = 'muse-11';
    const UI = { ...BODY, repo: 'example/demo', requirements: '照共用設計手冊\n寫：muse-2｜驗：muse-10\n做事' };

    test('roles on line 2 are stored; a role on line 4 is not a role', async () => {
        const { client } = await setup({ holder: HOLDER });
        const made = await create(client, 'commander', UI).expect(201);
        expect(made.body.task).toMatchObject({ coder: 'muse-2', reviewer: 'muse-10' });
        const far = await create(client, 'commander', { ...UI, requirements: 'a\nb\nc\n寫：muse-2｜驗：muse-10' }).expect(201);
        expect(far.body.task).toMatchObject({ coder: null, reviewer: null });
    });

    test('#229: card stored without a reviewer — the verifier named in requirements submits, the card keeps it', async () => {
        const { client, pool } = await setup({ holder: HOLDER });
        await create(client, 'commander', UI).expect(201);
        await claim(client, 1, 'muse-2').expect(200);
        await move(client, 1, 'muse-2', 'verifying', { mergeSha: SHA, prUrl: PR }).expect(200);
        // what #229 looked like: created before the fix, 寫程式 dot, no reviewer
        pool.data.tasks[0].reviewer = null;
        pool.data.tasks[0].coder = null;
        expect((await detail(client, 1, 'commander').expect(200)).body.task.waitingFor).toBe('muse-10');
        await move(client, 1, 'muse-2', 'awaiting_acceptance', { evidence: '自己說過' }).expect(409); // #106 still holds
        await move(client, 1, OTHER === 'muse-2' ? 'muse-3' : OTHER, 'awaiting_acceptance', { evidence: '路人' }).expect(409);
        const done = await move(client, 1, 'muse-10', 'awaiting_acceptance', { evidence: '完整 E2E 通過' }).expect(200);
        expect(done.body.task).toMatchObject({ status: 'awaiting_acceptance', reviewer: 'muse-10' });
    });

    test('non-code: the checker\'s 「退回修」 sent as coding goes back to the executor; the 409 lists claimed', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', { title: '核對卡', requirements: '執行：muse-27｜核對：muse-18\n做事', acceptance: '核對通過', kind: 'other' }).expect(201);
        await claim(client, 1, 'muse-27').expect(200);
        await move(client, 1, 'muse-27', 'verifying', { note: '做完了' }).expect(200);
        const refused = await move(client, 1, 'muse-3', 'coding', { note: '路人' }).expect(409);
        expect(refused.body.detail.allowedTransitions).toEqual([]);
        expect(refused.body.detail.conditionalTransitions.map(c => c.to)).toContain('awaiting_acceptance');
        const noNote = await move(client, 1, 'muse-18', 'coding');
        expect([400, 409]).toContain(noNote.status);
        const back = await move(client, 1, 'muse-18', 'coding', { note: '第 6 條筆誤：上2、下2' }).expect(200);
        expect(back.body.task).toMatchObject({ status: 'claimed', waitingFor: 'muse-27' });
        await move(client, 1, 'muse-27', 'verifying', { note: '已更正' }).expect(200);
        await move(client, 1, 'muse-18', 'awaiting_acceptance', { evidence: '逐條核對通過' }).expect(200);
    });

    test('code cards keep verifying→coding (allowed list unchanged)', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', UI).expect(201);
        await claim(client, 1, 'muse-2').expect(200);
        await move(client, 1, 'muse-2', 'verifying', { mergeSha: SHA, prUrl: PR }).expect(200);
        const refused = await move(client, 1, 'muse-3', 'coding', { note: '路人' }).expect(409);
        expect(refused.body.detail.allowedTransitions).toEqual([]);
        expect(refused.body.detail.conditionalTransitions.map(c => c.to)).toContain('awaiting_acceptance');
        const back = await move(client, 1, 'muse-10', 'coding', { note: 'E2E 第 3 條失敗' }).expect(200);
        expect(back.body.task).toMatchObject({ status: 'coding', waitingFor: 'muse-2' });
    });
});

describe('idempotent note (12/22 commander #3849: the same note landed three times on #816)', () => {
    const note = (client, id, actor, text) => client.post(API + '/' + id + '/note').set(auth(actor)).send({ note: text });
    test('a retry of the same note returns the card with duplicate: true and writes nothing; other text, actor or status is a new note', async () => {
        const { client, pool } = await setup();
        const id = (await create(client)).body.task.id;
        const count = () => pool.data.events.filter(event => event.note).length;
        expect((await note(client, id, OWN, '正式站未換版，等部署').expect(200)).body.task.duplicate).toBeUndefined();
        const before = pool.data.events.length;
        for (let i = 0; i < 2; i++) {
            const again = await note(client, id, OWN, '正式站未換版，等部署').expect(200);
            expect(again.body.task).toMatchObject({ id, duplicate: true });
        }
        expect(pool.data.events).toHaveLength(before);
        await note(client, id, OWN, '已換版，開始驗').expect(200);
        await note(client, id, OWN, '正式站未換版，等部署').expect(200); // not the latest entry any more: a real new note
        await note(client, id, 'commander', '正式站未換版，等部署').expect(200);
        expect(count()).toBe(4);
        pool.data.tasks[0].status = 'claimed';
        await note(client, id, OWN, '正式站未換版，等部署').expect(200); // the card has moved on since
        expect(count()).toBe(5);
    });
    test('the same text after 10 minutes is written again', async () => {
        const { client, pool } = await setup({ pool: fakePool({ oldNotes: true }) });
        const id = (await create(client)).body.task.id;
        await note(client, id, OWN, '例行：沒有新動靜').expect(200);
        await note(client, id, OWN, '例行：沒有新動靜').expect(200);
        expect(pool.data.events.filter(event => event.note)).toHaveLength(2);
    });
});

describe('idempotent create (12/19 escalate 1761: #333-#336 created 4 times 2 seconds apart)', () => {
    test('same creator, title and requirements while open returns the existing card; a closed one or a different body makes a new card', async () => {
        const { client, pool } = await setup({ pool: fakePool({ dedupe: true }) });
        const first = await create(client);
        expect(first.status).toBe(201);
        const again = await create(client);
        expect(again.status).toBe(200);
        expect(again.body).toMatchObject({ success: true, duplicate: true, task: { id: first.body.task.id } });
        expect(again.body.hint).toMatch(/沒有另建/);
        expect(pool.data.tasks).toHaveLength(1);
        expect(pool.data.events).toHaveLength(1);
        const other = await create(client, 'commander', { ...BODY, requirements: BODY.requirements + '（另一段）' });
        expect(other.status).toBe(201);
        expect(other.body.task.id).not.toBe(first.body.task.id);
        const otherActor = await create(client, 'admin');
        expect(otherActor.status).toBe(201);
        pool.data.tasks.find(task => task.id === first.body.task.id).status = 'cancelled';
        const afterCancel = await create(client);
        expect(afterCancel.status).toBe(201);
        expect(pool.data.tasks).toHaveLength(4);
    });
});

describe('12/20 卡點 #216：需求寫了要截圖、卡上 0 個附件，交件就擋（12/19 有 10 張以上被值班退回補附件）', () => {
    const EXEC = 'muse-13';
    const CHECKER = 'muse-5';
    const HOLDER = 'muse-10';
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')]);
    const upload = (client, id, actor) => client.post(API + '/' + id + '/attachments?filename=shot.png')
        .set(auth(actor)).set('Content-Type', 'image/png').send(png);
    const card = requirements => ({ title: '驗證卡', requirements: '執行：' + EXEC + '｜核對：' + CHECKER + '\n' + requirements,
        acceptance: '核對通過', kind: 'verify' });

    test('需求要截圖：沒附件、沒連結 → 409 並說怎麼上傳；上傳後、貼別張卡的附件連結、寫免截圖都放行', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', card('三尺寸截圖貼中樞附件連結')).expect(201);
        await claim(client, 1, EXEC).expect(200);
        const refused = await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: '截圖在 /tmp/shots/a.png' }).expect(409);
        expect(refused.body.detail).toMatchObject({ reason: 'screenshots_not_attached', targetStatus: 'awaiting_acceptance',
            missingFields: ['attachments'] });
        expect(refused.body.detail.hint).toMatch(/\/api\/aihankapps\/hub\/tasks\/1\/attachments/);
        expect(refused.body.detail.hint).toMatch(/免截圖/);
        await upload(client, 1, EXEC).expect(201);
        await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: '逐條核對通過，截圖見附件' }).expect(200);

        await create(client, 'commander', card('附截圖')).expect(201);
        await claim(client, 2, EXEC).expect(200);
        await move(client, 2, CHECKER, 'awaiting_acceptance', { evidence: '截圖：/api/aihankapps/hub/tasks/1/attachments/1' }).expect(200);

        await create(client, 'commander', card('附截圖（UI 沒變就免）')).expect(201);
        await claim(client, 3, EXEC).expect(200);
        await move(client, 3, CHECKER, 'awaiting_acceptance', { evidence: '只改資料檔，免截圖：畫面沒變' }).expect(200);
    });

    test('需求沒寫截圖、或寫「不用截圖」：照舊放行', async () => {
        const { client } = await setup({ holder: HOLDER });
        await create(client, 'commander', card('核對數字')).expect(201);
        await claim(client, 1, EXEC).expect(200);
        await move(client, 1, CHECKER, 'awaiting_acceptance', { evidence: '數字全對' }).expect(200);
        await create(client, 'commander', card('核對數字，不用截圖')).expect(201);
        await claim(client, 2, EXEC).expect(200);
        await move(client, 2, CHECKER, 'awaiting_acceptance', { evidence: '數字全對' }).expect(200);
    });
});

// 12/21 急件 3436（值班 #3435）：TASK_LIMIT 6 小時 2 次（#702 改配 muse-12、#721 改派 muse-25），PATCH 才回 409，
// 有一次訊息已先送給新的人。中樞直接算名額：改派前 GET /tasks/slots 先查，409 也附替代人選。
describe('急件 3436：改派前查名額、撞到 TASK_LIMIT 直接給替代人選', () => {
    const HOLDER = 'muse-11';
    const patch = (client, id, actor, body) => client.patch(API + '/' + id).set(auth(actor)).send(body);
    const board = async () => {
        const ctx = await setup({ holder: HOLDER });
        const { client } = ctx;
        // #1 muse-12 已接（佔 code 名額）；#2 muse-25 已接的營運卡（佔 ops 名額、不佔 code）
        await create(client, 'commander', { ...BODY, coder: 'muse-12', reviewer: 'muse-9' }).expect(201);
        await claim(client, 1, 'muse-12').expect(200);
        await create(client, 'commander', { ...BODY, kind: 'ops', title: '營運卡' }).expect(201);
        await claim(client, 2, 'muse-25').expect(200);
        // #3 要改派的寫程式卡：muse-16 接著、卡在 blocked（ACTIVE）
        await create(client, 'commander', { ...BODY, coder: 'muse-16', reviewer: 'muse-9', title: '要改派的卡' }).expect(201);
        await claim(client, 3, 'muse-16').expect(200);
        await move(client, 3, 'muse-16', 'blocked', { note: '影片額度用完；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
        // muse-30 最近有動靜、手上沒卡（在一張卡上留言）；muse-11 是值班（不列替代）
        await client.post(API + '/2/note').set(auth('muse-30')).send({ note: '我有空' }).expect(200);
        await client.post(API + '/2/note').set(auth(HOLDER)).send({ note: '值班巡檢' }).expect(200);
        return ctx;
    };

    test('PATCH 改派給名額被佔的人：409 附佔名額的卡與替代人選（這條線有空、最近有動靜，值班與本人不列）', async () => {
        const { client, pool } = await board();
        const refused = await patch(client, 3, HOLDER, { coder: 'muse-12', reason: '改派' }).expect(409);
        expect(refused.body.error).toBe('TASK_LIMIT');
        const d = refused.body.detail;
        expect(d.occupyingTasks.map(t => t.id)).toEqual([1]);
        const alt = d.alternatives.map(a => a.who);
        expect(alt).toEqual(expect.arrayContaining(['muse-30', 'muse-25']));
        expect(alt).not.toContain('muse-12');
        expect(alt).not.toContain(HOLDER);
        expect(alt).not.toContain('muse-16');   // 這張卡現在的人（改派就是要換掉它）不列
        expect(alt.indexOf('muse-30')).toBeLessThan(alt.indexOf('muse-25'));   // 手上沒卡的排前面
        expect(d.hint).toContain('GET /tasks/slots');
        expect(pool.data.tasks[2].claimed_by).toBe('muse-16');   // 沒改動
        // 照替代人選改派就成功
        await patch(client, 3, HOLDER, { coder: alt[0], reason: '照替代人選改派' }).expect(200);
    });

    test('GET /tasks/slots：改派前先查這個人這條線有沒有空、被哪張佔著、有空的人是誰', async () => {
        const { client } = await board();
        const res = await client.get(API + '/slots?kind=code&who=muse-12').set(auth(HOLDER)).expect(200);
        expect(res.body.lane).toBe('code');
        expect(res.body.who).toMatchObject({ who: 'muse-12', free: false, inHand: 1 });
        expect(res.body.who.occupying.map(t => t.id)).toEqual([1]);
        expect(res.body.alternatives.map(a => a.who)).toEqual(expect.arrayContaining(['muse-30', 'muse-25']));
        // ops 線：muse-25 被 #2 佔著、muse-12 有空
        const ops = await client.get(API + '/slots?kind=ops&who=muse-25').set(auth(HOLDER)).expect(200);
        expect(ops.body.who).toMatchObject({ free: false });
        expect(ops.body.alternatives.map(a => a.who)).toContain('muse-12');
        expect(ops.body.alternatives.map(a => a.who)).not.toContain('muse-25');
        // 參數錯
        expect((await client.get(API + '/slots?kind=bogus').set(auth(HOLDER)).expect(400)).body.error).toBe('TASK_SHAPE');
        expect((await client.get(API + '/slots?kind=code&who=nobody').set(auth(HOLDER)).expect(400)).body.error).toBe('TASK_SHAPE');
    });
});

describe('12/25 (cost): the list leaves the long text of finished cards out', () => {
    const LONG = ['requirements', 'acceptance', 'evidence'];
    const byId = body => Object.fromEntries(body.tasks.map(task => [task.id, task]));
    async function board() {
        const app = await setup();
        for (let i = 0; i < 3; i++) await create(app.client).expect(201);
        await claim(app.client, 1).expect(200);
        await move(app.client, 1, OWN, 'awaiting_acceptance', { evidence: '本機畫面通過' }).expect(200);
        await move(app.client, 1, 'commander', 'accepted').expect(200);
        await move(app.client, 2, 'commander', 'cancelled').expect(200);
        return app;
    }

    test('accepted and cancelled cards say textOmitted; open cards are whole; everything else is unchanged', async () => {
        const { client } = await board();
        const light = byId((await client.get(API).set(auth(OWN)).expect(200)).body);
        const full = byId((await client.get(API + '?full=1').set(auth(OWN)).expect(200)).body);
        expect(full[1].evidence).toBe('本機畫面通過');
        for (const id of [1, 2]) {
            expect(light[id].textOmitted).toBe(true);
            for (const key of LONG) expect(light[id]).not.toHaveProperty(key);
            expect(full[id]).not.toHaveProperty('textOmitted');
            expect(full[id].requirements).toBe(BODY.requirements);
            const { textOmitted: _flag, ...rest } = light[id];
            expect({ ...rest, requirements: full[id].requirements, acceptance: full[id].acceptance, evidence: full[id].evidence }).toEqual(full[id]);
        }
        expect(light[3]).toEqual(full[3]);
    });

    test('a filtered list follows the same rule, and one card alone is always whole', async () => {
        const { client } = await board();
        const closed = (await client.get(API + '?status=accepted').set(auth(OWN)).expect(200)).body.tasks;
        expect(closed).toHaveLength(1);
        expect(closed[0].textOmitted).toBe(true);
        expect((await client.get(API + '?status=accepted&full=1').set(auth(OWN)).expect(200)).body.tasks[0].evidence).toBe('本機畫面通過');
        const one = (await detail(client, 1).expect(200)).body.task;
        expect(one.evidence).toBe('本機畫面通過');
        expect(one).not.toHaveProperty('textOmitted');
    });

    test('an unchanged list answers 304 to If-None-Match, a changed one 200, and nobody without a passcode gets either', async () => {
        const { client } = await board();
        const first = await client.get(API).set(auth(OWN)).expect(200);
        const again = { ...auth(OWN), 'If-None-Match': first.headers.etag };
        await client.get(API).set(again).expect(304);
        await client.get(API).set({ 'If-None-Match': first.headers.etag }).expect(401);
        await claim(client, 3).expect(200);
        await client.get(API).set(again).expect(200);
    });
});

// 12/25 急件 5077（值班）：開卡、改派指定到分頁凍住的人，要等下一輪巡檢才發現。工作總站定時送「現在不能接的人」，中樞當場擋。
describe('急件 5077：指定的人現在接不了，開卡和改派當場擋', () => {
    const HOLDER = 'muse-11', MIN = 60000;
    const patch = (client, id, actor, body) => client.patch(API + '/' + id).set(auth(actor)).send(body);
    const FROZEN = { who: 'muse-26', reason: 'frozen', why: '分頁凍住，總站重開幾次都沒用' };
    const NOQUOTA = { who: 'muse-27', reason: 'quota', why: '每週剩 0%、額外符元沒有' };
    const report = (client, unavailable, actor = 'console') => client.post(API + '/availability').set(auth(actor)).send({ unavailable });
    const ops = (who, extra = {}) => ({ ...BODY, kind: 'ops', title: '營運卡 ' + who, requirements: '執行：' + who + '｜核對：muse-5\n做事', ...extra });
    const code = (coder, extra = {}) => ({ ...BODY, title: '程式卡 ' + coder, coder, reviewer: 'muse-5', ...extra });
    async function board() {
        const clock = { at: EPOCH }, ctx = await setup({ holder: HOLDER, now: () => clock.at });
        await create(ctx.client, HOLDER, ops('muse-4')).expect(201);
        for (const who of ['muse-4', 'muse-26', 'muse-5']) await ctx.client.post(API + '/1/note').set(auth(who)).send({ note: who + ' 在' }).expect(200);
        await report(ctx.client, [FROZEN, NOQUOTA]).expect(200);
        return { ...ctx, clock };
    }

    test('開卡指定給凍住、或兩種用量都快用完的人：409，沒有建卡，附可以接的人', async () => {
        const { client, pool } = await board();
        for (const [body, who, reason] of [[ops('muse-26'), 'muse-26', 'assignee_frozen'], [code('muse-26'), 'muse-26', 'assignee_frozen'],
            [ops('muse-27'), 'muse-27', 'assignee_out_of_quota'], [{ ...ops('muse-4'), title: '【指定 muse-26】標題指定', requirements: '沒有寫誰做' }, 'muse-26', 'assignee_frozen']]) {
            const res = await create(client, HOLDER, body).expect(409);
            expect(res.body.error).toBe('TASK_ASSIGNEE');
            expect(res.body.detail).toMatchObject({ reason, who });
            expect(res.body.detail.hint).toContain('assignAnyway');
            const alt = res.body.detail.alternatives.map(a => a.who);
            expect(alt).toContain('muse-4');
            for (const no of ['muse-26', HOLDER]) expect(alt).not.toContain(no);   // 凍住的、值班不列
            expect(alt.includes('muse-5')).toBe(!body.requirements.includes('核對：muse-5') && body.reviewer !== 'muse-5');   // 核對人不列
        }
        expect(pool.data.tasks).toHaveLength(1);
        await create(client, HOLDER, ops('muse-4', { title: '指定給能接的人' })).expect(201);
        await create(client, HOLDER, { ...BODY, title: '沒有指定人' }).expect(201);
    });

    test('寫 assignAnyway 就照樣指定，原因留在事件；Hank 本人（管理者）不擋、只提醒', async () => {
        const { client, pool } = await board();
        const res = await create(client, HOLDER, ops('muse-26', { assignAnyway: 'Hank 指定要它做' })).expect(201);
        expect(res.body.task.assignNotice).toContain('分頁凍住');
        expect(pool.data.events.at(-1).note).toContain('照樣指定 muse-26，原因：Hank 指定要它做');
        const own = await create(client, 'admin', ops('muse-27')).expect(201);
        expect(own.body.task.assignNotice).toContain('每週剩 0%');
        expect((await create(client, HOLDER, ops('muse-4', { title: '正常', assignAnyway: '順手寫' })).expect(201)).body.task).not.toHaveProperty('assignNotice');
    });

    test('改派、改卡面換人一樣擋；寫原因就過；沒換人不擋', async () => {
        const { client, pool } = await board();
        expect((await patch(client, 1, HOLDER, { assignee: 'muse-26', reason: '改派' }).expect(409)).body.detail.who).toBe('muse-26');
        await create(client, HOLDER, code('muse-4')).expect(201);
        expect((await patch(client, 2, HOLDER, { coder: 'muse-27', reason: '改派' }).expect(409)).body.error).toBe('TASK_ASSIGNEE');
        await create(client, HOLDER, { ...BODY, kind: 'ops', title: '沒指定' }).expect(201);
        expect((await patch(client, 3, HOLDER, { requirements: '執行：muse-26\n做', reason: '補指定' }).expect(409)).body.error).toBe('TASK_ASSIGNEE');
        expect(pool.data.tasks[2].requirements).toBe(BODY.requirements);
        expect((await patch(client, 1, HOLDER, { assignee: 'muse-26', reason: '改派', assignAnyway: '它等一下就回來' }).expect(200)).body.task.waitingFor).toBe('muse-26');
        expect(pool.data.events.at(-1).note).toContain('原因：它等一下就回來');
        await patch(client, 1, HOLDER, { reviewer: 'muse-9', reason: '只換核對人' }).expect(200);
        await patch(client, 1, HOLDER, { acceptance: '改完成條件', reason: '只改字' }).expect(200);
        // 已接的卡換人
        await claim(client, 2, 'muse-4').expect(200);
        await patch(client, 2, HOLDER, { coder: 'muse-26', reason: '換人' }).expect(409);
        expect(pool.data.tasks[1].claimed_by).toBe('muse-4');
    });

    test('指定的人就是核對人：擋，寫原因也一樣；附件載體卡不查', async () => {
        const { client } = await board();
        const res = await create(client, HOLDER, ops('muse-5', { assignAnyway: '就是要它' })).expect(400);
        expect(res.body.detail).toMatchObject({ reason: 'assignee_is_reviewer', who: 'muse-5' });
        await create(client, 'console', ops('muse-26', { title: '【#181載體】附件續傳' })).expect(201);
        expect((await patch(client, 1, HOLDER, { reviewer: 'muse-4', reason: '換核對人' }).expect(400)).body.detail.reason).toBe('assignee_is_reviewer');
        await create(client, HOLDER, { ...BODY, kind: 'ops', title: '沒寫角色' }).expect(201);
        expect((await patch(client, 3, HOLDER, { requirements: '執行：muse-5｜核對：muse-5\n做', reason: '補角色' }).expect(400)).body.detail.reason).toBe('assignee_is_reviewer');
        await create(client, HOLDER, ops('muse-26', { title: '修正附件載體上傳' })).expect(409);
        await create(client, HOLDER, { ...BODY, kind: 'ops', title: '只寫執行', requirements: '執行：muse-5\n做' }).expect(201);
        expect((await patch(client, 4, HOLDER, { requirements: '執行：muse-5｜核對：muse-5\n做', reason: '補核對' }).expect(400)).body.detail.reason).toBe('assignee_is_reviewer');
        await patch(client, 4, HOLDER, { requirements: '執行：muse-5｜核對：muse-9\n做', reason: '補核對' }).expect(200);
    });

    test('總站 30 分鐘沒回報：不擋，只提醒；從來沒回報過也照常開卡', async () => {
        const { client, clock, pool } = await board();
        clock.at += 30 * MIN;
        await create(client, HOLDER, ops('muse-26')).expect(409);
        clock.at += 1;
        const res = await create(client, HOLDER, ops('muse-26')).expect(201);
        expect(res.body.task.assignNotice).toMatch(/30 分鐘前回報.*已經過期，先不擋/);
        expect(pool.data.events.at(-1).note).toContain('回報過期');
        const fresh = await setup({ holder: HOLDER });
        await create(fresh.client, HOLDER, ops('muse-26')).expect(201);
    });

    test('回報：每次整份換掉；只有總站、總指揮、管理者能送；格式不對不收', async () => {
        const { client } = await board();
        await report(client, []).expect(200);
        await create(client, HOLDER, ops('muse-26')).expect(201);
        for (const actor of ['muse-4', HOLDER, 'dot', 'duet-ro']) await report(client, [], actor).expect(403);
        for (const bad of [[{ who: 'muse-26', reason: 'x', why: 'y' }], [{ who: 'nobody', reason: 'frozen', why: 'y' }], [FROZEN, FROZEN], [{ who: 'muse-26', reason: 'frozen' }], 'x', [null]]) {
            expect((await report(client, bad).expect(400)).body.error).toBe('TASK_SHAPE');
        }
        expect((await client.get(API + '/availability').set(auth(OWN)).expect(200)).body).toMatchObject({ fresh: true, unavailable: [] });
    });

    test('GET /tasks/slots 標出現在不能接的人，替代人選不列他們', async () => {
        const { client } = await board();
        const res = await client.get(API + '/slots?kind=ops&who=muse-26').set(auth(HOLDER)).expect(200);
        expect(res.body.who).toMatchObject({ who: 'muse-26', unavailable: { reason: 'frozen' } });
        expect(res.body.alternatives.map(a => a.who)).toEqual(['muse-5', 'muse-4']);
    });
});

// 12/27 急件 5938：建卡時寫「值班指定」、後來才改成「寫：muse-4」的程式卡，coder 欄位是空的，轉寫程式中會填成 dot
describe('急件 5938：開工時照卡面寫的人，不預設成 dot', () => {
    const row = (requirements, over = {}) => ({ id: 1179, kind: 'code', status: 'claimed', claimed_by: OWN, coder: null, reviewer: null, pr_urls: [], requirements, ...over });
    const coderAfter = task => tasks.decideTransition(task, 'commander', { to: 'coding', note: '開工' }, 'muse-11').next.coder;
    test('「寫：」就是接卡的人、另有驗的人：記成他', () => {
        expect(coderAfter(row(`寫：${OWN}｜驗：${OTHER}`))).toBe(OWN);
        expect(coderAfter(row(`寫：${OWN}`, { reviewer: OTHER }))).toBe(OWN);
    });
    test('沒寫、寫別人、沒有驗的人、驗的人就是自己、欄位已經有人：照舊', () => {
        for (const text of ['寫、驗：值班指定', `寫：muse-9｜驗：${OTHER}`, `寫：${OWN}`, `寫：${OWN}｜驗：${OWN}`, `寫：dot｜驗：${OTHER}`]) expect([text, coderAfter(row(text))]).toEqual([text, 'dot']);
        expect(coderAfter(row(`寫：${OWN}｜驗：${OTHER}`, { coder: 'dot' }))).toBe('dot');
    });
});

// 12/25 急件 5076（值班）：#809 在等 Mac 錄音，「等」欄固定是接卡的人，巡檢就算 muse-21 閒置。
describe('急件 5076：卡住的卡可以寫在等 Mac 或 Hank', () => {
    const patch = (client, id, actor, body) => client.patch(API + '/' + id).set(auth(actor)).send(body);
    const board = async () => {
        const ctx = await setup({ holder: 'muse-11' });
        await create(ctx.client, 'commander', { ...BODY, kind: 'ops' }).expect(201);
        await claim(ctx.client, 1).expect(200);
        return ctx;
    };

    test('轉卡住時帶 waitingOn：「等」變成 Mac，名額空出來；解除卡住後回到接卡的人', async () => {
        const { client } = await board();
        const blocked = (await move(client, 1, OWN, 'blocked', { note: '等 Mac 錄完音；等誰：Mac；等什麼：處理；再看：01/03 09:00', waitingOn: 'mac' }).expect(200)).body.task;
        expect(blocked).toMatchObject({ waitingFor: 'mac', waitingLabel: 'Mac', waitingOn: 'mac', blockedBy: OWN, claimedBy: OWN, blockedReason: '等 Mac 錄完音；等誰：Mac；等什麼：處理；再看：01/03 09:00' });
        for (const query of ['', '?full=1']) expect((await client.get(API + query).set(auth(OWN)).expect(200)).body.tasks[0].waitingFor).toBe('mac');
        await create(client, 'commander', { ...BODY, kind: 'ops', title: '下一張' }).expect(201);
        await claim(client, 2).expect(200);
        const back = (await move(client, 1, OWN, 'claimed').expect(200)).body.task;
        expect(back).toMatchObject({ waitingFor: OWN, waitingLabel: null, waitingOn: null });
        expect((await move(client, 1, OWN, 'blocked', { note: '又卡住；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200)).body.task).toMatchObject({ waitingFor: OWN, waitingOn: null });
    });

    test('已經卡住的卡用 PATCH 改成等 Mac／Hank／改回接卡的人；卡住原因不變，事件寫清楚', async () => {
        const { client, pool } = await board();
        await move(client, 1, OWN, 'blocked', { note: '等錄音；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
        const mac = (await patch(client, 1, 'commander', { waitingOn: 'mac', reason: 'Mac 在錄' }).expect(200)).body.task;
        expect(mac).toMatchObject({ status: 'blocked', waitingFor: 'mac', blockedReason: '等錄音；等誰：Mac；等什麼：處理；再看：01/03 09:00', claimedBy: OWN, blockedBy: OWN });
        expect(pool.data.events.at(-1).note).toBe('在等的人：' + OWN + '→Mac 原因：Mac 在錄');
        const count = pool.data.events.length;
        await patch(client, 1, OWN, { waitingOn: 'mac', reason: '重送' }).expect(200);
        expect(pool.data.events).toHaveLength(count);
        expect((await patch(client, 1, 'muse-11', { waitingOn: 'hank', reason: '要 Hank 選' }).expect(200)).body.task).toMatchObject({ waitingFor: 'hank', waitingLabel: 'Hank' });
        expect((await patch(client, 1, OWN, { waitingOn: null, reason: '選好了' }).expect(200)).body.task).toMatchObject({ waitingFor: OWN, waitingLabel: null });
    });

    test('卡住時改派：在等的人不變；取消就清掉', async () => {
        const { client, pool } = await board();
        await move(client, 1, OWN, 'blocked', { note: '等 Mac；等誰：Mac；等什麼：處理；再看：01/03 09:00', waitingOn: 'mac' }).expect(200);
        expect((await patch(client, 1, 'muse-11', { assignee: OTHER, reason: '換人' }).expect(200)).body.task).toMatchObject({ claimedBy: OTHER, waitingFor: 'mac' });
        await move(client, 1, 'commander', 'cancelled', { note: '不做了' }).expect(200);
        expect(pool.data.tasks[0].waiting_on).toBeNull();
    });

    test('Mac 接手的卡上線後：值班、總指揮、console 附證據就能從卡住直接轉等驗收（急件 5795，以前 409）', async () => {
        for (const [who, proof, evidence] of [['muse-11', { evidence: '已上線：七項全過' }, '已上線：七項全過'],
            ['commander', { mergeSha: SHA }, '已合併：' + SHA], ['console', { mergeSha: SHA, note: '正式站已換版' }, '正式站已換版']]) {
            const { client, pool } = await board();
            await move(client, 1, OWN, 'blocked', { note: 'Mac 整件接手；等誰：Mac；等什麼：處理；再看：01/03 09:00', waitingOn: 'mac' }).expect(200);
            const bare = (await move(client, 1, who, 'awaiting_acceptance', { note: '好了' }).expect(409)).body.detail;
            expect(bare).toMatchObject({ reason: 'missing_fields', missingFields: ['evidence'], allowedTransitions: who === 'console' ? [] : ['claimed', 'cancelled'] });
            expect(bare.conditionalTransitions.map(c => c.to)).toEqual(expect.arrayContaining(['verifying', 'awaiting_acceptance']));
            const done = (await move(client, 1, who, 'awaiting_acceptance', proof).expect(200)).body.task;
            expect(done).toMatchObject({ status: 'awaiting_acceptance', evidence, mergeSha: proof.mergeSha || null, waitingFor: 'muse-11', waitingOn: null,
                blockedFrom: null, blockedBy: null, claimedBy: OWN, submittedBy: OWN });
            expect(pool.data.events.at(-1)).toMatchObject({ actor: who, from_status: 'blocked', to_status: 'awaiting_acceptance' });
            await move(client, 1, OWN, 'accepted').expect(409);           // 接卡的人照樣不能自己驗收
            await move(client, 1, 'muse-11', 'accepted').expect(200);
        }
    });

    test('卡住直接轉等驗收：其他身分照舊 409；沒人接的卡不行；要截圖的卡沒附圖照樣擋', async () => {
        const { client } = await board();
        await move(client, 1, OWN, 'blocked', { note: '等 Mac；等誰：Mac；等什麼：處理；再看：01/03 09:00', waitingOn: 'mac' }).expect(200);
        for (const actor of [OWN, OTHER, 'dot', 'admin']) {
            const refused = (await move(client, 1, actor, 'awaiting_acceptance', { evidence: '已上線', mergeSha: SHA }).expect(409)).body;
            expect([actor, refused.error, refused.detail.hint]).toEqual([actor, 'TASK_TRANSITION', expect.stringContaining('只限值班席位現任')]);
        }
        await create(client, 'commander', { ...BODY, kind: 'ops', title: '沒人接' }).expect(201);
        await move(client, 2, 'commander', 'blocked', { note: '等 Mac；等誰：Mac；等什麼：處理；再看：01/03 09:00', waitingOn: 'mac' }).expect(200);
        expect((await move(client, 2, 'muse-11', 'awaiting_acceptance', { evidence: '已上線' }).expect(409)).body.detail.hint).toContain('還沒有人接');
        await create(client, 'commander', { ...BODY, kind: 'ops', title: '要截圖', acceptance: '附截圖' }).expect(201);
        await claim(client, 3, OTHER).expect(200);
        await move(client, 3, OTHER, 'blocked', { note: '等 Mac；等誰：Mac；等什麼：處理；再看：01/03 09:00', waitingOn: 'mac' }).expect(200);
        expect((await move(client, 3, 'muse-11', 'awaiting_acceptance', { evidence: '已上線' }).expect(409)).body.detail.reason).toBe('screenshots_not_attached');
        await move(client, 3, 'muse-11', 'awaiting_acceptance', { evidence: '已上線，附件 14467' }).expect(200);
    });

    // 12/27 急件 5938：#1177、#1179 是 dot 按「等 Mac」，Mac 做完後寫的人、驗的人轉狀態都回 409，只能等值班
    describe('急件 5938：等 Mac 的卡，卡上的人都能回到卡住前的狀態', () => {
        const blockedOn = async waitingOn => {
            const ctx = await setup({ holder: 'muse-11' });
            await create(ctx.client, 'commander', { ...BODY, coder: 'dot', reviewer: OTHER }).expect(201);
            await claim(ctx.client, 1).expect(200);
            await move(ctx.client, 1, OWN, 'coding').expect(200);
            await move(ctx.client, 1, 'dot', 'blocked', { note: '等 Mac 套回原 PR；等誰：Mac；等什麼：處理；再看：01/03 09:00', ...(waitingOn ? { waitingOn } : {}) }).expect(200);
            return ctx;
        };
        test('接卡的人、驗的人解得開；不相干的人照舊 409；別的狀態不能跳', async () => {
            for (const actor of [OWN, OTHER]) {
                const { client } = await blockedOn('mac');
                await move(client, 1, 'muse-9', 'coding').expect(409);
                await move(client, 1, actor, 'reviewing', { prUrl: 'https://github.com/HankHuang0516/EClaw/pull/1' }).expect(409);
                expect((await move(client, 1, actor, 'coding').expect(200)).body.task).toMatchObject({ status: 'coding', waitingOn: null, blockedBy: null });
            }
        });
        test('等 Hank、或沒寫在等誰的：照舊只有按卡住的人和值班解得開', async () => {
            for (const waitingOn of ['hank', null]) {
                const { client } = await blockedOn(waitingOn);
                for (const actor of [OWN, OTHER]) await move(client, 1, actor, 'coding').expect(409);
                await move(client, 1, 'dot', 'coding').expect(200);
            }
        });
    });

    test('不是卡住的卡、不相干的人、沒寫原因、別的值都不收', async () => {
        const { client } = await board();
        expect((await patch(client, 1, 'commander', { waitingOn: 'mac', reason: 'x' }).expect(409)).body.detail.reason).toBe('waiting_on_requires_blocked');
        expect((await move(client, 1, OWN, 'awaiting_acceptance', { evidence: '好了', waitingOn: 'mac' }).expect(400)).body.detail.reason).toBe('waiting_on_requires_blocked');
        expect((await move(client, 1, OWN, 'blocked', { note: 'x', waitingOn: 'muse-3' }).expect(400)).body.detail.reason).toBe('unknown_waiting_on');
        await move(client, 1, OWN, 'blocked', { note: 'x；等誰：Mac；等什麼：處理；再看：01/03 09:00' }).expect(200);
        expect((await move(client, 1, OWN, 'blocked', { waitingOn: 'mac' }).expect(409)).body.detail.hint).toContain('PATCH /tasks/1');
        await patch(client, 1, OTHER, { waitingOn: 'mac', reason: 'x' }).expect(403);
        await patch(client, 1, OWN, { waitingOn: 'mac' }).expect(400);
        await patch(client, 1, OWN, { waitingOn: 'mac', reason: 'x', coder: 'dot' }).expect(400);
    });
});

describe('refusals the board records itself (2026-12-31 急件 8642)', () => {
    const HOLDER = 'muse-11', HOUR = 3600000, settle = () => new Promise(resolve => setImmediate(resolve));
    const read = (client, actor = 'console', query = '') => client.get(API + '/refusals' + query).set(auth(actor));
    async function board() {
        const clock = { at: EPOCH }, ctx = await setup({ holder: HOLDER, now: () => clock.at });
        await create(ctx.client).expect(201);
        await claim(ctx.client, 1).expect(200);
        return { ...ctx, clock };
    }

    test('a refused status change is recorded: who, which card, from where to where, which code', async () => {
        const { client } = await board();
        const refused = await move(client, 1, OWN, 'accepted').expect(409);
        await settle();
        const { body } = await read(client).expect(200);
        expect(body.refusals).toEqual([{ id: 1, actor: OWN, taskId: 1, action: 'transition', code: refused.body.error,
            reason: refused.body.detail.reason, from: 'claimed', to: 'accepted', at: EPOCH }]);
    });

    test('a note that quotes a 409, a change that works and a 400 record nothing', async () => {
        const { client } = await board();
        await client.post(API + '/1/note').set(auth(OWN)).send({ note: '重新綁定 2 張 gateway 回 409 INVALID_OBJECT' }).expect(200);
        await move(client, 1, OWN, 'coding').expect(200);
        await move(client, 1, OWN, 'nowhere-at-all');
        await settle();
        expect((await read(client).expect(200)).body.refusals.filter(row => row.code !== 'TASK_TRANSITION')).toEqual([]);
        expect((await read(client).expect(200)).body.refusals.filter(row => row.action === 'note')).toEqual([]);
    });

    test('nothing the caller wrote is kept: no note, no evidence, no token, no made-up status', async () => {
        const { client, pool } = await board(), token = 'ghp' + '_' + 'Ab1'.repeat(12);
        await move(client, 1, OWN, 'accepted', { note: '看這裡 ' + 'private words', evidence: 'private words' });
        await move(client, 1, OWN, token);
        await move(client, 1, OWN, 'accepted', { note: token });
        await settle();
        expect(JSON.stringify(pool.refusals)).not.toMatch(/private words|看這裡|ghp_|測試看板/);
        for (const row of pool.refusals) expect(Object.keys(row).sort()).toEqual(['action', 'actor', 'at', 'code', 'from_status', 'id', 'reason', 'task_id', 'to_status']);
    });

    test('only the console, the commander, the seat holder and the admin may read it; hours are bounded; a week is kept', async () => {
        const { client, clock, pool } = await board();
        await move(client, 1, OWN, 'accepted').expect(409); await settle();
        for (const actor of ['console', 'commander', HOLDER, 'admin']) await read(client, actor).expect(200);
        for (const actor of [OWN, 'duet-ro']) await read(client, actor).expect(403);
        for (const hours of ['0', '169', 'x', '1.5']) await read(client, 'console', '?hours=' + hours).expect(400);
        clock.at += 25 * HOUR;
        expect((await read(client).expect(200)).body.refusals).toEqual([]);
        expect((await read(client, 'console', '?hours=48').expect(200)).body.refusals).toHaveLength(1);
        clock.at += 7 * 24 * HOUR;
        await move(client, 1, OWN, 'accepted').expect(409); await settle();
        expect(pool.refusals).toHaveLength(1);
    });

    test('a record that cannot be written changes nothing for the caller', async () => {
        const pool = fakePool(), real = pool.query;
        pool.query = async (sql, args) => { if (/task_refusals \(actor/.test(sql)) throw new Error('down'); return real(sql, args); };
        const { client, log } = await setup({ pool, holder: HOLDER });
        await create(client).expect(201); await claim(client, 1).expect(200);
        const res = await move(client, 1, OWN, 'accepted').expect(409); await settle();
        expect(res.body.error).toBe('TASK_TRANSITION'); expect(log.error).not.toHaveBeenCalled();
    });
});
