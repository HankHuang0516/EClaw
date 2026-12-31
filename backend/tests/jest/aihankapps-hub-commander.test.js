/* global describe, test, expect, jest */
'use strict';

const express = require('express');
const request = require('./helpers/local-supertest');
const commander = require('../../aihankapps-hub-commander');
const mailbox = require('../../aihankapps-hub-mailbox');
const tasks = require('../../aihankapps-hub-tasks');
const smartCardsModule = require('../../aihankapps-hub-smart-cards');

const SECRET = 'fake-only-jwt-secret-for-commander-seat-tests';
const API = '/api/aihankapps/hub';
const ORIGIN = 'https://eclawbot.com';
const EPOCH = Date.parse('2026-12-15T12:00:00Z');
const bearer = actor => ({ Authorization: 'Bearer ' + mailbox.passcode(SECRET, actor, '1') });
const auth = actor => actor === 'admin' ? { 'x-test-admin': '1', Origin: ORIGIN } : bearer(actor);

// 看板卡 1422：每小時回報附一張最小合格智慧卡（關鍵字逐字在正文裡）。
const smartCardsFor = (keyword, reportId, extraMatters = [], bodyText) => ({
    schema: 'hourly-report-smart-cards/v1', reportId,
    generatedAt: '2026-12-15T20:00:00+08:00', authorSeat: 'muse-5', body: '',
    matters: [{ matterId: reportId + '-matter', keyword, occurrence: 1, bodyText: bodyText || keyword + '。',
        card: { cardId: reportId + '-card', type: 'task', keyword,
            entity: { kind: 'board-task', sourceId: 1422, verified: true },
            snapshot: { at: '2026-12-15T20:00:00+08:00', version: 'v1' },
            owner: 'muse-5', reviewer: 'muse-6', doneThisHour: '示意',
            judgement: { reason: '示意' }, remaining: '無', nextStep: '無',
            needsHankDecision: false, evidence: [],
            permission: { scope: 'hub', state: 'ok' },
            payload: { status: 'claimed' } } }, ...extraMatters],
});

// In-memory pool emulating only the commander module's statement shapes.
function fakePool({ notesTableMissing = false, usage = { 'muse-5': { leftPct: 80, extraLeft: 0 }, 'muse-6': { leftPct: 10, extraLeft: 2000000000 }, 'muse-7': { leftPct: 10, extraLeft: 0 }, 'muse-8': { leftPct: 90, extraLeft: 0 } }, collectedAt = new Date(EPOCH) } = {}) {
    const data = {
        seat: { id: 1, holder: null, since: null, by: null, handbook_version: null, handbook_current: null, version: 0, commands_enabled: false },
        commands: [], reviews: [], reads: new Map(), notes: [], history: [], tasks: [], events: [], mail: [], chat: [], chatEdits: [], chatSeq: 0, hourly: null, smartHistory: {}, smartRefusals: {},
    };
    const rows = values => ({ rows: structuredClone(values) });
    const query = async (sql, args = []) => {
        sql = sql.replace(/\s+/g, ' ').trim();
        if (sql.startsWith('DROP INDEX')) return rows([]); // task board verify-lane index swap (#49)
        if (/^(CREATE|ALTER TABLE|DO \$\$|INSERT INTO aihankapps_hub_commander_seat \(id\)|SELECT pg_advisory|BEGIN|COMMIT|ROLLBACK|DROP TRIGGER)/.test(sql)) return rows([]);
        if (sql.startsWith("SELECT nextval('aihankapps_hub_commander_chat_seq')")) return rows([{ seq: ++data.chatSeq }]);
        if (sql.startsWith('SELECT * FROM aihankapps_hub_commander_seat WHERE')) return rows([data.seat]);
        if (sql.startsWith('SELECT detail, collected_at FROM aihankapps_hub_sources')) {
            if (!usage) return rows([]);
            return rows([{ collected_at: collectedAt, detail: { agents: { nodes: Object.entries(usage).map(([label, u]) => ({ id: label, label, usage: u })) } } }]);
        }
        if (sql.startsWith('SELECT muse, version, at FROM aihankapps_hub_commander_handbook_reads')) {
            return rows([...data.reads.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([muse, version]) => ({ muse, version, at: new Date() })));
        }
        if (sql.startsWith('SELECT version FROM aihankapps_hub_commander_handbook_reads')) {
            const v = data.reads.get(args[0]);
            return rows(v === undefined ? [] : [{ version: v }]);
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_commander_handbook_reads')) {
            // Mirrors the SQL: only forward, except reporting exactly the current version ($3) stores as-is.
            const stored = data.reads.get(args[0]);
            data.reads.set(args[0], stored === undefined || args[1] === args[2] ? args[1] : Math.max(stored, args[1]));
            return rows([{ muse: args[0], version: data.reads.get(args[0]) }]);
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_seat SET holder')) {
            Object.assign(data.seat, { holder: args[0], since: args[1], by: args[2], handbook_version: args[3], version: data.seat.version + 1 });
            return rows([data.seat]);
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_seat SET handbook_version')) {
            if (data.seat.holder === args[0]) data.seat.handbook_version = args[1];
            return rows([data.seat]);
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_seat SET commands_enabled')) {
            data.seat.commands_enabled = args[0];
            return rows([data.seat]);
        }
        if (sql.startsWith('SELECT verb, COUNT')) {
            const since = args[0].getTime();
            const counts = {};
            for (const c of data.commands) if (c.created_at.getTime() >= since) {
                const entry = counts[c.verb] || (counts[c.verb] = { n: 0, oldest: c.created_at });
                entry.n += 1;
                if (c.created_at < entry.oldest) entry.oldest = c.created_at;
            }
            return rows(Object.entries(counts).map(([verb, e]) => ({ verb, n: e.n, oldest: e.oldest })));
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_commands')) {
            const cmd = { id: data.commands.length + 1, verb: args[0], args: JSON.parse(args[1]), state: 'queued',
                requested_by: args[2], created_at: args[3], output: null, completed_at: null };
            data.commands.push(cmd);
            return rows([cmd]);
        }
        if (sql.startsWith('SELECT * FROM aihankapps_hub_commands WHERE state')) {
            return rows(data.commands.filter(c => c.state === args[0]).slice(0, 50));
        }
        if (sql.startsWith('SELECT * FROM aihankapps_hub_commands WHERE requested_by')) {
            return rows(data.commands.filter(c => c.requested_by === args[0]).slice(-50).reverse());
        }
        if (sql.startsWith('SELECT * FROM aihankapps_hub_commands ORDER BY')) {
            return rows(data.commands.slice(-50).reverse());
        }
        if (sql.startsWith("UPDATE aihankapps_hub_commands SET state = 'refused'")) {
            for (const c of data.commands) if (c.requested_by === args[0] && c.state === 'queued') {
                c.state = 'refused'; c.output = args[1]; c.completed_at = args[2];
            }
            return rows([]);
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commands SET state')) {
            const cmd = data.commands.find(c => c.id === args[0] && c.state === 'queued');
            if (!cmd) return rows([]);
            Object.assign(cmd, { state: args[1], output: args[2], completed_at: args[3] });
            return rows([cmd]);
        }
        if (sql.startsWith('SELECT 1 FROM aihankapps_hub_commands')) {
            return rows(data.commands.some(c => c.id === args[0]) ? [{}] : []);
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_reviews')) {
            const review = { id: data.reviews.length + 1, repo: args[0], pr: args[1], head: args[2], verdict: args[3],
                note: args[4], reviewer: args[5], created_at: args[6] };
            data.reviews.push(review);
            return rows([review]);
        }
        if (sql.startsWith('SELECT * FROM aihankapps_hub_reviews')) {
            return rows(data.reviews.filter(r => r.repo === args[0] && r.pr === args[1]).slice().reverse());
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_commander_seat_history')) {
            const h = { id: data.history.length + 1, at: args[0], by: args[1], from_holder: args[2], to_holder: args[3], note: args[4] };
            data.history.push(h); return rows([h]);
        }
        if (sql.startsWith('SELECT * FROM aihankapps_hub_commander_seat_history')) return rows(data.history.slice(-5).reverse());
        if (sql.startsWith('UPDATE aihankapps_hub_commander_seat SET handbook_current')) {
            data.seat.handbook_current = args[0]; return rows([data.seat]);
        }
        if (sql.startsWith('SELECT * FROM aihankapps_hub_commands WHERE id')) {
            const c = data.commands.find(x => x.id === args[0]); return rows(c ? [c] : []);
        }
        if (sql.startsWith('SELECT COUNT(*)::int AS n FROM aihankapps_hub_commands')) {
            return rows([{ n: data.commands.filter(c => c.state === 'queued' && /^muse-/.test(c.requested_by) &&
                c.requested_by !== data.seat.holder).length }]);
        }
        if (sql.startsWith('SELECT ref') && sql.includes('FROM aihankapps_hub_notes')) {
            if (notesTableMissing && !data.notesTableCreated) throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
            const n = data.notes.find(x => x.ref === args[0]);
            return rows(n ? [{ ref: n.ref, note: n.note, ask: n.ask, by_who: n.by_who, state: n.state, created_at: n.created_at }] : []);
        }
        if (sql.startsWith('SELECT COUNT(*)::int AS n, MIN(created_at) AS oldest FROM aihankapps_hub_notes')) {
            if (notesTableMissing && !data.notesTableCreated) throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
            const since = args[0].getTime();
            const recent = data.notes.filter(n => n.created_at && n.created_at.getTime() >= since);
            return rows([{ n: recent.length,
                oldest: recent.length ? new Date(Math.min(...recent.map(n => n.created_at.getTime()))) : null }]);
        }
        if (sql.startsWith('SELECT * FROM aihankapps_hub_tasks')) {
            const t = data.tasks.find(x => x.id === args[0]); return rows(t ? [t] : []);
        }
        if (sql.startsWith('UPDATE aihankapps_hub_tasks SET status')) {
            const t = data.tasks.find(x => x.id === args[0]);
            [t.status, t.coder, t.pr_urls, t.merge_sha, t.evidence, t.blocked_from, t.blocked_by, t.reviewer] = args.slice(1);
            return rows([t]);
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_task_events')) {
            const at = new Date(EPOCH + data.events.length);
            data.events.push({ task_id: args[0], actor: args[1], from_status: args[2], to_status: args[3], note: args[4], at });
            return rows([{ at }]);
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_notes')) {
            const note = { ref: args[0], app_id: args[1], state: args[2], title: args[3], note: args[4],
                ask: args[5], standalone: args[6], by_who: args[7], created_at: new Date(EPOCH) };
            data.notesTableCreated = true; // inbox prepare() creates the table on first write
            const existing = data.notes.findIndex(n => n.ref === note.ref);
            if (existing >= 0) data.notes[existing] = note; else data.notes.push(note); // ON CONFLICT (ref) upsert
            return rows([{ ref: note.ref, state: note.state, updated_at: new Date(EPOCH) }]);
        }

        if (sql.startsWith('SELECT COUNT(*)::int AS n, MIN(created_at) AS oldest FROM aihankapps_hub_commander_chat WHERE author')) {
            const recent = data.chat.filter(m => m.author === args[0] && m.created_at.getTime() >= args[1].getTime());
            return rows([{ n: recent.length,
                oldest: recent.length ? new Date(Math.min(...recent.map(m => m.created_at.getTime()))) : null }]);
        }
        if (sql.startsWith('SELECT id, seq, author, body') && sql.includes('NOT EXISTS')) {
            const [author, from, text, quote] = args;
            return rows(data.chat.filter(m => m.author === author && m.created_at >= from && m.body === text && !m.image_type && (m.quote_id || null) === quote
                && !data.chat.some(h => h.author === 'hank' && h.id > m.id)).slice(0, 1));
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_commander_chat (')) {
            const m = { id: data.chat.length + 1, seq: args[0], author: args[1], body: args[2],
                created_at: args[3], edited_at: null, seen_by: null, seen_at: null, image: args[4] || null, image_type: args[5] || null, image_size: args[4] ? args[4].length : null, quote_id: args[6] || null, quote_author: args[7] || null, quote_excerpt: args[8] || null };
            data.chat.push(m); return rows([m]);
        }
        if (sql.startsWith('SELECT holder, body, updated_at, report_id, smart_cards, smart_cards_sha FROM aihankapps_hub_commander_hourly')) {
            return rows(data.hourly ? [data.hourly] : []);
        }
        if (sql.startsWith('SELECT COUNT(*)::int AS n FROM')) return rows([{ n: 1 }]);
        if (sql.startsWith('SELECT ref, state FROM aihankapps_hub_notes')) {
            return rows((data.alerts || []).filter(a => args[0].includes(a.ref))
                .map(a => ({ ref: a.ref, state: a.state || 'human' })));
        }
        if (sql.startsWith('SELECT id, task_id, title, question, options, status FROM aihankapps_hub_decisions')) {
            return rows((data.decisions || []).filter(d => args[0].includes(d.id)));
        }
        if (sql.startsWith('SELECT report, smart_cards_sha FROM aihankapps_hub_commander_hourly_smart_history')) {
            const h = data.smartHistory[args[0]];
            return rows(h && h.report ? [{ report: h.report, smart_cards_sha: h.smart_cards_sha }] : []);
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_hourly_smart_history')) {
            const h = data.smartHistory[args[0]];
            if (h && !h.smart_cards_sha) h.smart_cards_sha = args[1];
            return rows([]);
        }
        if (sql.startsWith('SELECT id, status FROM aihankapps_hub_tasks WHERE id = ANY')) {
            const found = data.tasks.filter(t => args[0].includes(t.id))
                .map(t => ({ id: t.id, status: t.status }));
            if (args[0].includes(1422) && !found.some(t => t.id === 1422))
                found.push({ id: 1422, status: 'coding' }); // 看板卡 1422 本身存在
            return rows(found);
        }
        if (sql.startsWith('SELECT id, task_id, filename, mime, size, sha256, removed_at FROM aihankapps_hub_task_attachments')) {
            return rows((data.attachments || []).filter(a => args[0].includes(typeof a === 'object' ? a.id : a))
                .map(a => typeof a === 'object' ? a : { id: a, task_id: 1422, mime: 'image/png' }));
        }
        if (sql.startsWith('SELECT refused_at, passed_at FROM aihankapps_hub_commander_hourly_smart_refusals')) {
            return rows(data.smartRefusals[args[0]] ? [data.smartRefusals[args[0]]] : []);
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_commander_hourly_smart_refusals')) {
            data.smartRefusals[args[0]] = { refused_at: args[2], passed_at: null }; return rows([]);
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_hourly_smart_refusals')) {
            data.smartRefusals[args[0]].passed_at = args[1]; return rows([]);
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_commander_hourly_smart_history')) {
            if (data.smartHistory[args[0]]) return rows([]);
            data.smartHistory[args[0]] = { report_hash: args[5], smart_cards_sha: args[6], report: JSON.parse(args[4]) };
            return rows([{ report_id: args[0] }]);
        }
        if (sql.startsWith('SELECT report_hash')) {
            return rows(data.smartHistory[args[0]] ? [data.smartHistory[args[0]]] : []);
        }
        if (sql.startsWith('SELECT n.ref, n.state, n.title')) return rows(data.alerts || []);
        if (sql.startsWith('SELECT refused_at, passed_at FROM aihankapps_hub_commander_hourly_asks')) return rows(data.asks && data.asks.hash === args[0] ? [data.asks] : []);
        if (sql.startsWith('INSERT INTO aihankapps_hub_commander_hourly_asks')) { data.asks = { hash: args[0], refused_at: args[2], passed_at: null }; return rows([]); }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_hourly_asks')) { data.asks.passed_at = args[1]; return rows([]); }
        if (sql.startsWith('INSERT INTO aihankapps_hub_commander_hourly (')) {
            data.hourly = { holder: args[0], body: args[1], updated_at: args[2],
                report_id: args[3] || null,
                smart_cards: args[4] ? JSON.parse(args[4]) : null,
                smart_cards_sha: args[5] || null };
            return rows([data.hourly]);
        }
        if (sql.includes("body ~ '^\\s*【每小時回報】'")) {
            const hit = data.chat.filter(m => m.author !== 'hank' && /^\s*【每小時回報】/.test(m.body))
                .sort((a, b) => b.id - a.id)[0];
            return rows(hit ? [hit] : []);
        }
        if (sql.includes('ORDER BY seq DESC LIMIT 200')) {
            // #759 no-since first load: latest 200, presented oldest-first.
            return rows([...data.chat].sort((a, b) => b.seq - a.seq).slice(0, 200)
                .sort((a, b) => a.seq - b.seq));
        }
        if (sql.includes('FROM aihankapps_hub_commander_chat WHERE seq')) {
            return rows(data.chat.filter(m => m.seq > args[0]).sort((a, b) => a.seq - b.seq).slice(0, 200));
        }
        if (sql.includes('FROM aihankapps_hub_commander_chat WHERE id')) {
            const m = data.chat.find(x => x.id === args[0]); return rows(m ? [m] : []);
        }
        if (sql.startsWith('SELECT COALESCE(MAX(seq)')) {
            return rows([{ seq: data.chat.reduce((mx, m) => Math.max(mx, m.seq), 0) }]);
        }
        if (sql.startsWith('SELECT msg_id, COUNT')) {
            const counts = {};
            for (const e of data.chatEdits) if (!args[0] || args[0].includes(e.msg_id)) counts[e.msg_id] = (counts[e.msg_id] || 0) + 1;
            return rows(Object.entries(counts).map(([msg_id, n]) => ({ msg_id: Number(msg_id), n })));
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_commander_chat_edits')) {
            const e = { id: data.chatEdits.length + 1, msg_id: args[0], body: args[1], at: args[2] };
            data.chatEdits.push(e); return rows([e]);
        }
        if (sql.startsWith('SELECT * FROM aihankapps_hub_commander_chat_edits')) {
            return rows(data.chatEdits.filter(e => e.msg_id === args[0]));
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_chat SET body')) {
            const m = data.chat.find(x => x.id === args[0]); if (!m) return rows([]);
            Object.assign(m, { body: args[1], seq: args[2], edited_at: args[3], seen_by: null, seen_at: null });
            return rows([m]);
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_chat SET seen_by')) {
            const m = data.chat.find(x => x.id === args[0]); if (!m) return rows([]);
            if (args.length > 4 && (m.edited_at ? m.edited_at.getTime() : null) !== (args[4] ? new Date(args[4]).getTime() : null)) return rows([]);
            Object.assign(m, { seen_by: args[1], seen_at: args[2], seq: args[3] });
            return rows([m]);
        }
        throw new Error('unmocked SQL: ' + sql);
    };
    return { data, query, connect: async () => ({ query, release: () => {} }) };
}

async function setup(options = {}) {
    const pool = options.pool || fakePool(options);
    const app = express();
    const router = express.Router();
    commander.mount(router, {
        getPool: () => pool, secret: SECRET, version: '1',
        ownerUserIds: options.ownerUserIds,
        // 模擬 authMiddleware：登入驗證後伺服器端 req.user 帶帳號編號
        // （測試替身用標頭注入，正式站不收前端傳來的編號）。
        isAdmin: async req => {
            if (req.get('x-test-admin') !== '1') return false;
            if (!(['GET', 'HEAD'].includes(req.method) || req.get('origin') === ORIGIN)) return false;
            const uid = req.get('x-test-user-id');
            if (uid) req.user = { userId: uid };
            return true;
        },
        ...(options.omitDisabled ? {} : { disabled: options.disabled || new Set() }),
        now: options.now || (() => EPOCH),
        log: { error: jest.fn(), log: jest.fn() },
    });
    tasks.mount(router, {
        getPool: () => pool, secret: SECRET, version: '1',
        isAdmin: async req => req.get('x-test-admin') === '1' &&
            (['GET', 'HEAD'].includes(req.method) || req.get('origin') === ORIGIN),
        disabled: options.disabled || new Set(), now: options.now || (() => EPOCH),
        getHolder: () => commander.currentHolder(pool),
        sendMessage: async (client, fromId, mail) => { mailbox.validateMessage(fromId, mail); pool.data.mail.push({ fromId, ...mail }); return {}; },
        log: { error: jest.fn() },
    });
    app.use(API, router);
    return { client: await request(app), pool };
}
const seatTo = (client, actor, to) => client.post(API + '/seat').set(auth(actor)).send({ to });
const enable = client => client.post(API + '/seat/switch').set(auth('admin')).send({ enabled: true });
const sendCmd = (client, actor, verb, args) => client.post(API + '/commands').set(auth(actor)).send({ verb, args });

describe('commander seat', () => {
    test('any hub identity reads the seat; empty seat means commander acts', async () => {
        const { client } = await setup();
        const res = await client.get(API + '/seat').set(auth('muse-9')).expect(200);
        expect(res.body.seat).toMatchObject({ holder: null, commandsEnabled: false });
        await client.get(API + '/seat').expect(401);
    });

    test('admin/commander/current holder may seat an eligible muse; others 403', async () => {
        const { client } = await setup();
        await seatTo(client, 'muse-5', 'muse-5').expect(403);
        await seatTo(client, 'console', 'muse-5').expect(403);
        await client.post(API + '/seat/handbook').set(auth('commander')).send({ current: 1 }).expect(200);
        await client.post(API + '/seat/handbook').set(auth('muse-5')).send({ version: 1 }).expect(200);
        await client.post(API + '/seat/handbook').set(auth('muse-6')).send({ version: 1 }).expect(200);
        const res = await seatTo(client, 'commander', 'muse-5').expect(200);
        expect(res.body.seat).toMatchObject({ holder: 'muse-5', by: 'commander', version: 1 });
        // Current holder hands over; extra tokens alone qualify.
        await seatTo(client, 'muse-5', 'muse-6').expect(200);
        // Vacating back to commander is allowed.
        const vacated = await seatTo(client, 'admin', null).expect(200);
        expect(vacated.body.seat.holder).toBeNull();
    });

    test('ineligible, disabled, unknown or unreadable usage is refused 409', async () => {
        const { client } = await setup({ disabled: new Set(['muse-8']) });
        await seatTo(client, 'admin', 'muse-7').expect(409); // 10% and no extra tokens
        await seatTo(client, 'admin', 'muse-8').expect(409); // disabled / no usage
        await seatTo(client, 'admin', 'muse-99').expect(409);
        await seatTo(client, 'admin', 'dot').expect(409);
        const noUsage = await setup({ usage: null });
        await seatTo(noUsage.client, 'admin', 'muse-5').expect(409);
    });

    test('handbook read is recorded for the muse themself', async () => {
        const { client } = await setup();
        await client.post(API + '/seat/handbook').set(auth('commander')).send({ version: 1 }).expect(403);
        await client.post(API + '/seat/handbook').set(auth('commander')).send({ current: 2 }).expect(200);
        await client.post(API + '/seat/handbook').set(auth('muse-5')).send({ version: 2 }).expect(200);
        const res = await seatTo(client, 'admin', 'muse-5').expect(200);
        expect(res.body.seat.handbookVersion).toBe(2);
    });
});

describe('command queue', () => {
    async function seated() {
        const ctx = await setup();
        await seatTo(ctx.client, 'admin', 'muse-5').expect(200);
        return ctx;
    }

    test('switch off refuses 423; only admin flips the switch', async () => {
        const { client } = await seated();
        await sendCmd(client, 'muse-5', 'pace.report', {}).expect(423);
        await client.post(API + '/seat/switch').set(auth('muse-5')).send({ enabled: true }).expect(403);
        await client.post(API + '/seat/switch').set(auth('commander')).send({ enabled: true }).expect(403);
        await enable(client).expect(200);
        await sendCmd(client, 'muse-5', 'pace.report', {}).expect(201);
    });

    test('non-holder muse 403, unknown verb and bad args 400', async () => {
        const { client } = await seated();
        await enable(client).expect(200);
        await sendCmd(client, 'muse-6', 'pace.report', {}).expect(403);
        await sendCmd(client, 'console', 'pace.report', {}).expect(403);
        await sendCmd(client, 'muse-5', 'shell.run', {}).expect(400);
        await sendCmd(client, 'muse-5', 'board.list', {}).expect(400);
        await sendCmd(client, 'muse-5', 'muse.send', { to: 'muse-99', text: 'hi' }).expect(400);
        await sendCmd(client, 'muse-5', 'muse.send', { to: 'muse-6', text: 'x'.repeat(2001) }).expect(400);
        await sendCmd(client, 'muse-5', 'pr.merge', { repo: 'HankHuang0516/wishlist-app', number: 1, head: 'abcdef123' }).expect(400);
        await sendCmd(client, 'muse-5', 'pr.merge', { repo: 'HankHuang0516/EClaw', number: 1, head: 'xyz' }).expect(400);
        await sendCmd(client, 'muse-5', 'kids.deploy', { app: 'timehut', branch: 'main' }).expect(400);
        await sendCmd(client, 'commander', 'console.pending', {}).expect(201);
        await sendCmd(client, 'muse-5', 'escalate', { text: '需要 Claude 看' }).expect(201);
    });

    test('alert verbs (v1.7): list, raise and resolve hub alerts through the executor', async () => {
        const { client } = await seated();
        await enable(client).expect(200);
        await sendCmd(client, 'muse-5', 'alert.list', {}).expect(201);
        await sendCmd(client, 'muse-5', 'alert.list', { all: true }).expect(400);
        await sendCmd(client, 'muse-5', 'alert.raise', { slug: 'card15-decision', title: '請決定 #15', ask: 'A／B／C' }).expect(201);
        await sendCmd(client, 'muse-5', 'alert.raise', { slug: 'Bad Slug', title: 't', ask: 'a' }).expect(400);
        // 12/21 Hank #350：alert.raise 可帶卡上的圖（最多 6 張），完整網址收成路徑；別的網址、空陣列、超過 6 張都擋
        const withImages = await sendCmd(client, 'muse-5', 'alert.raise', { slug: 'card748-uiux', title: '注音碰邊框', ask: 'https://eclawbot.com/x\nA／B',
            images: ['https://eclawbot.com/api/aihankapps/hub/tasks/748/attachments/9301?filename=before.png', '/api/aihankapps/hub/tasks/748/attachments/9302'] }).expect(201);
        expect(withImages.body.command.args.images).toEqual(['/api/aihankapps/hub/tasks/748/attachments/9301', '/api/aihankapps/hub/tasks/748/attachments/9302']);
        await sendCmd(client, 'muse-5', 'alert.raise', { slug: 'card748-uiux', title: 't', ask: 'a', images: ['https://evil.example/x.png'] }).expect(400);
        await sendCmd(client, 'muse-5', 'alert.raise', { slug: 'card748-uiux', title: 't', ask: 'a', images: [] }).expect(400);
        // 12/21 急件 3333：alert.working 標「正在處理中」
        await sendCmd(client, 'muse-5', 'alert.working', { id: 'human-card748-uiux', note: '值班開始處理，派 muse-24 修' }).expect(201);
        await sendCmd(client, 'muse-5', 'alert.working', { id: 'human-card748-uiux' }).expect(400);
        // 12/21 急件 3420：ci.results 讀一個 commit 的 CI 測試結果（muse 讀 job log 會 403）
        await sendCmd(client, 'muse-5', 'ci.results', { repo: 'HankHuang0516/chinesewords-web', head: '729e866ea', card: 456 }).expect(201);
        await sendCmd(client, 'muse-5', 'ci.results', { repo: 'evil/x', head: '729e866ea' }).expect(400);
        await sendCmd(client, 'muse-5', 'ci.results', { repo: 'HankHuang0516/chinesewords-web' }).expect(400);
        await sendCmd(client, 'muse-5', 'alert.raise', { slug: 'card748-uiux', title: 't', ask: 'a',
            images: Array.from({ length: 7 }, (_, i) => '/api/aihankapps/hub/tasks/1/attachments/' + (i + 1)) }).expect(400);
        await sendCmd(client, 'muse-5', 'alert.raise', { slug: 'card15-decision', title: '請決定 #15' }).expect(400);
        await sendCmd(client, 'muse-5', 'alert.resolve', { id: 'fb-eclaw-1557', note: 'Hank 中樞對話 #86 說撤掉' }).expect(201);
        await sendCmd(client, 'muse-5', 'alert.resolve', { id: 'fb-eclaw-1557' }).expect(400);
        await sendCmd(client, 'muse-5', 'alert.resolve', { id: 'attention-retail-chrome-disconnected@20261215-0246', note: 'Chrome 已重連' }).expect(201);
        await sendCmd(client, 'muse-5', 'alert.resolve', { id: '../acks', note: 'x' }).expect(400);
        await sendCmd(client, 'muse-6', 'alert.resolve', { id: 'fb-eclaw-1557', note: 'x' }).expect(403);
    });

    test('assets.decode: seat asks Mac to turn a PR\'s .b64 files into binaries; only safe repos and asset folders (12/18)', async () => {
        const { client } = await seated();
        await enable(client).expect(200);
        const ok = { repo: 'HankHuang0516/chinesewords-web', number: 210, head: 'abc123def', prefix: 'public/art/nani-g1-a-l01/' };
        await sendCmd(client, 'muse-5', 'assets.decode', ok).expect(201);
        await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, card: 210 }).expect(201);
        const all = await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, card: 211, all: true }).expect(201);
        expect(JSON.stringify(all.body)).toContain('"all":true');
        await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, all: 'yes' }).expect(400);
        await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, repo: 'HankHuang0516/EClaw', prefix: 'backend/public/AiHankApps/promo/timehut/' }).expect(201);
        // 12/25：EClaw 多收 backend/public/shared/（推大的 i18n.js），別的 repo 不因此多收
        await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, repo: 'HankHuang0516/EClaw', prefix: 'backend/public/shared/' }).expect(201);
        await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, repo: 'HankHuang0516/EClaw', prefix: 'hub-app/pwa/icons/' }).expect(201);
        await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, prefix: 'hub-app/' }).expect(400);
        await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, prefix: 'backend/public/shared/' }).expect(400);
        for (const prefix of ['backend/', 'backend/public/', 'backend/public/portal/', 'backend/public/sharedx/', 'backend/public/shared/../../secrets/', 'backend/public/AiHankApps/../../secrets/']) {
            await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, repo: 'HankHuang0516/EClaw', prefix }).expect(400);
        }
        // 12/25 急件 4750：Wishlist 只收 client/public/ 底下，別的 repo 不因此多收，合併照舊不收
        const wl = { ...ok, repo: 'HankHuang0516/wishlist-app', number: 583, prefix: 'client/public/features/' };
        await sendCmd(client, 'muse-5', 'assets.decode', wl).expect(201);
        for (const prefix of ['public/features/', 'client/src/', 'client/public/../src/']) {
            await sendCmd(client, 'muse-5', 'assets.decode', { ...wl, prefix }).expect(400);
        }
        await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, prefix: 'client/public/features/' }).expect(400);
        await sendCmd(client, 'muse-5', 'pr.merge', { repo: wl.repo, number: 583, head: 'abc123def' }).expect(400);
        for (const prefix of ['src/app/', '../public/', 'public/../src/', '/public/art/', undefined]) {
            await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, prefix }).expect(400);
        }
        await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, repo: 'someone/else' }).expect(400);
        await sendCmd(client, 'muse-5', 'assets.decode', { ...ok, head: 'main' }).expect(400);
        await sendCmd(client, 'muse-6', 'assets.decode', ok).expect(403);
    });

    test('review.add: seat records its own process-review row instead of escalating to Mac (12/20)', async () => {
        const { client } = await seated();
        await enable(client).expect(200);
        const ok = { symptom: '卡 #218 合好後 2 小時沒人送合併', cause: 'pr.update 合好就結束', fix: '帶 card 的 pr.update 排定自動合併', check: '巡檢不再列' };
        const r = await sendCmd(client, 'muse-5', 'review.add', ok).expect(201);
        expect(JSON.stringify(r.body)).toContain('review.add');
        await sendCmd(client, 'muse-5', 'review.add', { ...ok, status: '已上線', card: 218 }).expect(201);
        await sendCmd(client, 'muse-5', 'review.add', { ...ok, check: undefined }).expect(400);
        await sendCmd(client, 'muse-5', 'review.add', { ...ok, fix: 'x'.repeat(601) }).expect(400);
        await sendCmd(client, 'muse-5', 'review.add', { ...ok, cause: '第一行\n第二行' }).expect(201);   // 換行由 Mac 執行器併成表格的一行
        await sendCmd(client, 'muse-5', 'review.add', { ...ok, cause: 'a\u0007b' }).expect(400);
        await sendCmd(client, 'muse-5', 'review.add', { ...ok, card: '218' }).expect(400);
        await sendCmd(client, 'muse-5', 'review.add', { ...ok, extra: 1 }).expect(400);
        await sendCmd(client, 'muse-6', 'review.add', ok).expect(403);
    });

    test('pr.update: seat asks Mac to merge the base into a conflicting PR branch; same checks as pr.merge (12/19)', async () => {
        const { client } = await seated();
        await enable(client).expect(200);
        const ok = { repo: 'HankHuang0516/chinesewords-web', number: 216, head: 'abc123def' };
        await sendCmd(client, 'muse-5', 'pr.update', ok).expect(201);
        const withCard = await sendCmd(client, 'muse-5', 'pr.update', { ...ok, card: 220 }).expect(201);
        expect(JSON.stringify(withCard.body)).toContain('"card":220');
        await sendCmd(client, 'muse-5', 'pr.update', { ...ok, repo: 'someone/else' }).expect(400);
        await sendCmd(client, 'muse-5', 'pr.update', { ...ok, head: 'main' }).expect(400);
        await sendCmd(client, 'muse-5', 'pr.update', { ...ok, number: 0 }).expect(400);
        await sendCmd(client, 'muse-5', 'pr.update', { ...ok, branch: 'art/b-impl' }).expect(400);
        await sendCmd(client, 'muse-6', 'pr.update', ok).expect(403);
    });

    test('hourly limits: 60 total, 20 merge, 2 pace.kick; kids.deploy unlimited and not counted (12/17)', async () => {
        const { client, pool } = await seated();
        await enable(client).expect(200);
        for (let i = 0; i < 8; i++) await sendCmd(client, 'muse-5', 'kids.deploy', { app: 'bpmf', branch: 'bpmf/main' }).expect(201);
        for (let i = 0; i < 20; i++) await sendCmd(client, 'muse-5', 'pr.merge', { repo: 'HankHuang0516/EClaw', number: i + 1, head: 'abcdef123' }).expect(201);
        const limited = await sendCmd(client, 'muse-5', 'pr.merge', { repo: 'HankHuang0516/EClaw', number: 99, head: 'abcdef123' }).expect(429);
        expect(limited.body.detail).toMatchObject({ reason: 'rate_limit', scope: 'pr.merge', remaining: 0 });
        expect(limited.body.detail.nextAvailableAt).toBeGreaterThan(EPOCH);
        expect(limited.headers['retry-after']).toBeDefined();
        for (let i = 0; i < 2; i++) await sendCmd(client, 'muse-5', 'pace.kick', {}).expect(201);
        await sendCmd(client, 'muse-5', 'pace.kick', {}).expect(429);
        // Fill to the 60/hour total with a cheap verb; the 8 deploys do not count toward it.
        const counted = () => pool.data.commands.filter(c => c.verb !== 'kids.deploy').length;
        while (counted() < 60) await sendCmd(client, 'muse-5', 'pace.report', {}).expect(201);
        await sendCmd(client, 'muse-5', 'pace.report', {}).expect(429);
        // A full total still lets a deploy through.
        await sendCmd(client, 'muse-5', 'kids.deploy', { app: 'chinesewords' }).expect(201);
    });

    test('muse.send has its own 80/hour and does not use up the 60 total (12/19)', async () => {
        const { client, pool } = await seated();
        await enable(client).expect(200);
        for (let i = 0; i < 80; i++) await sendCmd(client, 'muse-5', 'muse.send', { to: 'muse-6', text: '第 ' + i + ' 則' }).expect(201);
        const limited = await sendCmd(client, 'muse-5', 'muse.send', { to: 'muse-6', text: '第 81 則' }).expect(429);
        expect(limited.body.detail).toMatchObject({ reason: 'rate_limit', scope: 'muse.send', remaining: 0 });
        const counted = () => pool.data.commands.filter(c => !['kids.deploy', 'muse.send'].includes(c.verb)).length;
        expect(counted()).toBe(0);
        while (counted() < 60) await sendCmd(client, 'muse-5', 'pace.report', {}).expect(201);
        await sendCmd(client, 'muse-5', 'pace.report', {}).expect(429);
    });

    test('queued/result are console-only; output is capped and secrets masked', async () => {
        const { client } = await seated();
        await enable(client).expect(200);
        const created = await sendCmd(client, 'muse-5', 'muse.status', { to: 'muse-6' }).expect(201);
        const id = created.body.command.id;
        await client.get(API + '/commands?state=queued').set(auth('muse-5')).expect(403);
        const queued = await client.get(API + '/commands?state=queued').set(auth('console')).expect(200);
        expect(queued.body.commandsEnabled).toBe(true); // v1.2: switch rides along for the executor
        expect(queued.body.commands.map(c => c.id)).toEqual([id]);
        expect(Object.keys(queued.body.commands[0]).sort()).toEqual(
            ['args', 'by', 'createdAt', 'id', 'output', 'state', 'verb']); // v1.2 executor fields, exactly
        expect(queued.body.commands[0].by).toBe('muse-5');
        await client.post(API + '/commands/' + id + '/result').set(auth('muse-5'))
            .send({ state: 'done', output: 'ok' }).expect(403);
        await client.post(API + '/commands/' + id + '/result').set(auth('console'))
            .send({ state: 'done', output: 'x'.repeat(4001) }).expect(400);
        const done = await client.post(API + '/commands/' + id + '/result').set(auth('console'))
            .send({ state: 'done', output: 'token Bearer abcdefghijklmnop and sk-livefake123456' }).expect(200);
        expect(done.body.command.output).not.toContain('abcdefghijklmnop');
        expect(done.body.command.output).not.toContain('sk-livefake');
        await client.post(API + '/commands/' + id + '/result').set(auth('console'))
            .send({ state: 'done', output: 'again' }).expect(409);
        const mine = await client.get(API + '/commands?mine=1').set(auth('muse-5')).expect(200);
        expect(mine.body.commands[0]).toMatchObject({ id, state: 'done' });
        await client.get(API + '/commands?mine=1').set(auth('muse-6')).expect(403);
        const recent = await client.get(API + '/commands?recent=50').set(auth('admin')).expect(200);
        expect(recent.body.commands).toHaveLength(1);
    });
});

describe('reviews', () => {
    test('any muse or commander writes with identity stored; executor reads', async () => {
        const { client } = await setup();
        const body = { repo: 'HankHuang0516/EClaw', pr: 5639, head: 'a'.repeat(40), verdict: 'ship', note: '可上線' };
        await client.post(API + '/reviews').set(auth('console')).send(body).expect(403);
        await client.post(API + '/reviews').set(auth('muse-9')).send({ ...body, verdict: 'maybe' }).expect(400);
        await client.post(API + '/reviews').set(auth('muse-9')).send({ ...body, head: 'abcdef123' }).expect(400); // full SHA only
        const created = await client.post(API + '/reviews').set(auth('muse-9')).send(body).expect(201);
        expect(created.body.review).toMatchObject({ by: 'muse-9', verdict: 'ship', head: 'a'.repeat(40) });
        await client.get(API + '/reviews?repo=HankHuang0516/EClaw&pr=5639').set(auth('muse-9')).expect(403);
        const list = await client.get(API + '/reviews?repo=HankHuang0516/EClaw&pr=5639').set(auth('console')).expect(200);
        expect(list.body.reviews).toHaveLength(1);
    });
});

describe('board permissions for the holder', () => {
    const task = { id: 1, kind: 'code', claimed_by: 'muse-2', coder: null, pr_urls: [], blocked_by: null, blocked_from: null };
    const input = to => ({ to, note: '原因', evidence: '證據', prUrl: null, mergeSha: null });

    test('holder may accept, reopen and cancel; non-holder muse may not', () => {
        const awaiting = { ...task, status: 'awaiting_acceptance' };
        expect(tasks.decideTransition(awaiting, 'muse-5', input('accepted'), 'muse-5').next.status).toBe('accepted');
        expect(tasks.decideTransition(awaiting, 'muse-5', input('reopened'), 'muse-5').next.status).toBe('claimed');
        expect(tasks.decideTransition({ ...task, status: 'claimed' }, 'muse-5', input('cancelled'), 'muse-5').next.status).toBe('cancelled');
        expect(() => tasks.decideTransition(awaiting, 'muse-6', input('accepted'), 'muse-5')).toThrow('TASK_TRANSITION');
        // Old identities keep working without a holder.
        expect(tasks.decideTransition(awaiting, 'commander', input('accepted')).next.status).toBe('accepted');
    });

    test('awaiting acceptance shows the holder as 總指揮 Muse N 號', () => {
        const shown = tasks.present({ ...task, status: 'awaiting_acceptance', priority: 'P1',
            pr_urls: ['https://github.com/HankHuang0516/EClaw/pull/5660'],
            created_at: EPOCH, updated_at: EPOCH }, EPOCH, 'muse-5');
        expect(shown.waitingFor).toBe('muse-5');
        expect(shown.waitingLabel).toBe('總指揮 Muse 5 號');
        // Executor merge checks read the implementer and PR URL off the card (v1.2).
        expect(shown.claimedBy).toBe('muse-2');
        expect(shown).toHaveProperty('coder');
        expect(shown.prUrls).toEqual(['https://github.com/HankHuang0516/EClaw/pull/5660']);
    });
});

describe('escalate alerts (v1.3)', () => {
    async function escalateCommand(client) {
        await seatTo(client, 'admin', 'muse-5').expect(200);
        await enable(client).expect(200);
        const cmd = await sendCmd(client, 'muse-5', 'escalate', { text: '急件' }).expect(201);
        return cmd.body.command.id;
    }
    test('only console/commander write, commandId required, by comes from the command record', async () => {
        const { client, pool } = await setup();
        const commandId = await escalateCommand(client);
        // Holder must go through the escalate verb, not POST /alerts directly.
        await client.post(API + '/alerts').set(auth('muse-5'))
            .send({ kind: 'commander-escalate', text: '急件', commandId }).expect(403);
        await client.post(API + '/alerts').set(auth('muse-6'))
            .send({ kind: 'commander-escalate', text: '急件', commandId }).expect(403);
        await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '急件' }).expect(400); // no commandId
        await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '急件', commandId: 9999 }).expect(400);
        await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '急件', commandId, by: 'muse-9' }).expect(400); // by not accepted
        await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'other', text: '急件', commandId }).expect(400);
        await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: 'x'.repeat(901), commandId }).expect(400);
        const res = await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '需要 Claude 看', commandId }).expect(201);
        expect(res.body.alert.by).toBe('muse-5'); // from the command, not the request
        expect(pool.data.notes[0]).toMatchObject({ state: 'human', standalone: true, by_who: 'muse-5' });
        // 12/28 Hank #599: the work order is for the Mac; under "what you need to do" he only reads that he need not act.
        expect(pool.data.notes[0].note).toContain('需要 Claude 看');
        expect(pool.data.notes[0].ask).toMatch(/^你不用做什麼/);
        expect(pool.data.notes[0].ask).not.toContain('需要 Claude 看');
    });

    test('switch off: console escalate 423; hourly cap 12 then 429', async () => {
        const { client } = await setup();
        const commandId = await escalateCommand(client);
        await client.post(API + '/seat/switch').set(auth('admin')).send({ enabled: false }).expect(200);
        await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '急件', commandId }).expect(423);
        await enable(client).expect(200);
        for (let i = 0; i < 12; i++) {
            const cmd = await sendCmd(client, 'muse-5', 'escalate', { text: '急件 ' + i }).expect(201);
            await client.post(API + '/alerts').set(auth('console'))
                .send({ kind: 'commander-escalate', text: '急件 ' + i, commandId: cmd.body.command.id }).expect(201);
        }
        const extra = await sendCmd(client, 'muse-5', 'escalate', { text: '第十三筆' }).expect(201);
        await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '第十三筆', commandId: extra.body.command.id }).expect(429);
    });

    // 急件 6418: the executor appends a second escalation for the same card to the first alert while it is still open.
    test('same commandId with taskId appends in place, uses no hourly slot, and leaves a handled alert alone', async () => {
        const { client, pool } = await setup();
        const commandId = await escalateCommand(client);
        const send = (text, extra = {}) => client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text, commandId, ...extra }).expect(201);
        const first = '看板 #1133 ' + '甲'.repeat(400);
        await send(first);
        const both = first + '〔補充 2，15:30，指令 #6402〕看板 #1133 ' + '乙'.repeat(420);
        const merged = await send(both, { title: '（補充 2）看板 #1133', taskId: 1133 });
        expect(merged.body.alert.text).toContain('指令 #6402〕');
        expect(pool.data.notes).toHaveLength(1);
        expect(pool.data.notes[0].note).toContain('乙'.repeat(420));
        expect(pool.data.notes[0].title).toBe('（補充 2）看板 #1133');
        pool.data.notes[0].state = 'done';
        const late = await send(both + '〔補充 3，15:40，指令 #6403〕', { title: '（補充 3）看板 #1133', taskId: 1133 });
        expect(late.body.alert.text).not.toContain('指令 #6403〕'); // the executor sees this and sends a new alert
        expect(pool.data.notes).toHaveLength(1);
    });

    test('SHA, long paths and key prefixes are masked, not 503', async () => {
        const { client, pool } = await setup();
        const commandId = await escalateCommand(client);
        const sha = 'a1b2c3d4e5'.repeat(4);
        const res = await client.post(API + '/alerts').set(auth('console')).send({
            kind: 'commander-escalate', commandId,
            text: 'head ' + sha + ' 在 /Users/hank/some/very/long/path/to/the/file.js，鑰匙 sk-livefake123456789 與 Bearer abcdefghijklmnop',
        }).expect(201);
        expect(res.body.alert.text).not.toContain(sha);
        expect(res.body.alert.text).not.toContain('/Users/hank/some/very/long/path');
        expect(res.body.alert.text).not.toContain('sk-livefake');
        expect(res.body.alert.text).not.toContain('abcdefghijklmnop');
        expect(pool.data.notes[0].note).toBe(res.body.alert.text);
    });
});

describe('review fixes 1-11 (v1.3)', () => {
    async function seated() {
        const ctx = await setup();
        await seatTo(ctx.client, 'admin', 'muse-5').expect(200);
        await enable(ctx.client).expect(200);
        return ctx;
    }

    test('1: prototype verbs cannot bypass the whitelist', async () => {
        const { client, pool } = await seated();
        for (const verb of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
            await sendCmd(client, 'muse-5', verb, {}).expect(400);
        }
        expect(pool.data.commands).toHaveLength(0);
    });

    test('5: disabled muse with usage cannot sit; default disabled list comes from the environment', async () => {
        const { client } = await setup({ disabled: new Set(['muse-8']) });
        await seatTo(client, 'admin', 'muse-8').expect(409); // has usage, but disabled
        process.env.AIHANKAPPS_HUB_MAILBOX_DISABLED = 'muse-8';
        try {
            const env = await setup({ omitDisabled: true });
            await seatTo(env.client, 'admin', 'muse-8').expect(409);
        } finally { delete process.env.AIHANKAPPS_HUB_MAILBOX_DISABLED; }
    });

    test('6: current handbook version gates non-admin handover; self-report above current 400', async () => {
        const { client } = await setup();
        await client.post(API + '/seat/handbook').set(auth('muse-5')).send({ current: 3 }).expect(403);
        await client.post(API + '/seat/handbook').set(auth('commander')).send({ current: 3 }).expect(200);
        await client.post(API + '/seat/handbook').set(auth('muse-6')).send({ version: 4 }).expect(400);
        await client.post(API + '/seat/handbook').set(auth('muse-6')).send({ version: 2 }).expect(200);
        await seatTo(client, 'commander', 'muse-6').expect(409); // read v2, current is v3
        await seatTo(client, 'admin', 'muse-6').expect(200); // admin exempt
        await client.post(API + '/seat/handbook').set(auth('muse-5')).send({ version: 3 }).expect(200);
        await seatTo(client, 'muse-6', 'muse-5').expect(200); // holder handover, read current
        const seat = await client.get(API + '/seat').set(auth('admin')).expect(200);
        expect(seat.body.seat.handbookCurrent).toBe(3);
        // standby readers: the console reads who has read which version
        const reads = seat.body.seat.handbookReads.map(r => [r.muse, r.version]);
        expect(reads).toEqual([['muse-5', 3], ['muse-6', 2]]);
        expect(typeof seat.body.seat.handbookReads[0].at).toBe('number');
    });

    test('9/10: pr.merge card optional; kids.deploy branch optional but must be the default', async () => {
        const { client } = await seated();
        const merged = await sendCmd(client, 'muse-5', 'pr.merge',
            { repo: 'HankHuang0516/EClaw', number: 1, head: 'abcdef123', card: 38 }).expect(201);
        expect(merged.body.command.args.card).toBe(38);
        await sendCmd(client, 'muse-5', 'pr.merge',
            { repo: 'HankHuang0516/EClaw', number: 1, head: 'abcdef123', card: 0 }).expect(400);
        await sendCmd(client, 'muse-5', 'pr.merge',
            { repo: 'HankHuang0516/EClaw', number: 1, head: 'abcdef123', card: '38' }).expect(400);
        const deploy = await sendCmd(client, 'muse-5', 'kids.deploy', { app: 'chinesewords' }).expect(201);
        expect(deploy.body.command.args.branch).toBe('art/b-impl');
        await sendCmd(client, 'muse-5', 'kids.deploy', { app: 'chinesewords', branch: 'main' }).expect(400);
        await sendCmd(client, 'muse-5', 'kids.deploy', { app: 'bpmf', branch: 'bpmf/main' }).expect(201);
        await sendCmd(client, 'muse-5', 'kids.deploy', { app: 'bpmf', branch: 'art/b-impl' }).expect(400);
    });

    test('11: control characters in result output become spaces, newline/tab kept', async () => {
        const { client } = await seated();
        const cmd = await sendCmd(client, 'muse-5', 'pace.report', {}).expect(201);
        const res = await client.post(API + '/commands/' + cmd.body.command.id + '/result').set(auth('console'))
            .send({ state: 'done', output: 'a\u001b[31mred\u0007\n\tb' }).expect(200);
        expect(res.body.command.output).toBe('a [31mred \n\tb');
        const cmd2 = await sendCmd(client, 'muse-5', 'pace.report', {}).expect(201);
        await client.post(API + '/commands/' + cmd2.body.command.id + '/result').set(auth('console'))
            .send({ state: 'queued', output: 'x' }).expect(400); // bad state value
    });

    test('extra fields and __proto__ in args are refused; reviews by cannot be supplied', async () => {
        const { client } = await seated();
        await sendCmd(client, 'muse-5', 'pace.report', { extra: 1 }).expect(400);
        await client.post(API + '/commands').set(auth('muse-5')).set('Content-Type', 'application/json')
            .send('{"verb":"pace.report","args":{"__proto__":{"polluted":true}}}').expect(400);
        expect({}.polluted).toBeUndefined();
        await client.post(API + '/reviews').set(auth('muse-9')).send({
            repo: 'HankHuang0516/EClaw', pr: 1, head: 'a'.repeat(40), verdict: 'ship', by: 'commander',
        }).expect(400);
    });

    test('commands older than an hour do not count toward the cap', async () => {
        let clock = EPOCH;
        const { client } = await setup({ now: () => clock });
        await seatTo(client, 'admin', 'muse-5').expect(200);
        await enable(client).expect(200);
        for (let i = 0; i < 2; i++) await sendCmd(client, 'muse-5', 'pace.kick', {}).expect(201);
        await sendCmd(client, 'muse-5', 'pace.kick', {}).expect(429);
        clock = EPOCH + 3600001;
        await sendCmd(client, 'muse-5', 'pace.kick', {}).expect(201);
    });

    test('masking covers Google keys, live payment keys, JWT, PEM and password=', () => {
        const masked = commander.maskSecrets([
            'AIza' + 'A'.repeat(35), 'sk_live_' + 'B'.repeat(24), 'rk_live_' + 'C'.repeat(24),
            'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart',
            '-----BEGIN RSA PRIVATE KEY-----\nabc123\n-----END RSA PRIVATE KEY-----',
            'password=hunter2secret',
        ].join(' '));
        for (const leak of ['AIza', 'sk_live_', 'rk_live_', 'eyJhbGci', 'PRIVATE KEY', 'hunter2secret']) {
            expect(masked).not.toContain(leak);
        }
    });

    test('usage snapshot older than 2 hours counts as unreadable', async () => {
        const stale = await setup({ collectedAt: new Date(EPOCH - 2 * 3600000 - 1) });
        await seatTo(stale.client, 'admin', 'muse-5').expect(409);
        const fresh = await setup({ collectedAt: new Date(EPOCH - 2 * 3600000 + 60000) });
        await seatTo(fresh.client, 'admin', 'muse-5').expect(200);
    });

    test('seat changes are recorded; old holder queued commands stay queued for the executor (B)', async () => {
        const { client, pool } = await seated();
        const cmd = await sendCmd(client, 'muse-5', 'pace.report', {}).expect(201);
        await client.post(API + '/seat').set(auth('admin')).send({ to: 'muse-6', note: '交班' }).expect(200);
        expect(pool.data.commands.find(c => c.id === cmd.body.command.id))
            .toMatchObject({ state: 'queued', output: null });
        const seat = await client.get(API + '/seat').set(auth('admin')).expect(200);
        expect(seat.body.seat.history[0]).toMatchObject({ by: 'admin', from: 'muse-5', to: 'muse-6', note: '交班' });
    });

    test('dot and duet-ro are refused on every write endpoint', async () => {
        const { client } = await seated();
        for (const actor of ['dot', 'duet-ro']) {
            await seatTo(client, actor, 'muse-6').expect(403);
            await client.post(API + '/seat/handbook').set(auth(actor)).send({ version: 1 }).expect(403);
            await client.post(API + '/seat/switch').set(auth(actor)).send({ enabled: false }).expect(403);
            await sendCmd(client, actor, 'pace.report', {}).expect(403);
            await client.get(API + '/commands?state=queued').set(auth(actor)).expect(403);
            await client.post(API + '/commands/1/result').set(auth(actor)).send({ state: 'done', output: 'x' }).expect(403);
            await client.get(API + '/commands?mine=1').set(auth(actor)).expect(403);
            await client.get(API + '/commands?recent=50').set(auth(actor)).expect(403);
            await client.post(API + '/alerts').set(auth(actor))
                .send({ kind: 'commander-escalate', text: '急件', commandId: 1 }).expect(403);
            await client.post(API + '/reviews').set(auth(actor)).send({
                repo: 'HankHuang0516/EClaw', pr: 1, head: 'a'.repeat(40), verdict: 'ship',
            }).expect(403);
            await client.get(API + '/reviews?repo=HankHuang0516/EClaw&pr=1').set(auth(actor)).expect(403);
        }
    });
});

describe('board: holder self-acceptance, sender identity, revocation (3/4)', () => {
    function seedTask(pool, claimedBy) {
        const task = { id: pool.data.tasks.length + 1, title: 't', requirements: 'r', acceptance: 'a',
            kind: 'code', repo: null, priority: 'P2', status: 'awaiting_acceptance', claimed_by: claimedBy,
            coder: null, pr_urls: [], merge_sha: null, evidence: 'e', blocked_from: null, blocked_by: null,
            created_by: 'commander', created_at: new Date(EPOCH), updated_at: new Date(EPOCH) };
        pool.data.tasks.push(task);
        return task;
    }
    const move = (client, id, actor, to, extra = {}) =>
        client.post(API + '/tasks/' + id + '/transition').set(auth(actor)).send({ to, ...extra });

    test('holder cannot accept or reopen own card (full request); notices use holder identity', async () => {
        const { client, pool } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        const own = seedTask(pool, 'muse-5');
        await move(client, own.id, 'muse-5', 'accepted').expect(403);
        await move(client, own.id, 'muse-5', 'reopened', { note: '退回' }).expect(403);
        const other = seedTask(pool, 'muse-2');
        await move(client, other.id, 'muse-5', 'accepted').expect(200);
        expect(pool.data.mail.at(-1).fromId).toBe('muse-5'); // not commander
        expect(pool.data.mail.at(-1).body).toContain('總指揮（muse-5）');
    });

    test('awaiting-acceptance notice also goes to the holder; replaced holder loses board powers at once', async () => {
        const { client, pool } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        const task = seedTask(pool, 'muse-2');
        task.status = 'claimed';
        await move(client, task.id, 'muse-2', 'awaiting_acceptance', { evidence: '證據' }).expect(200);
        expect(pool.data.mail.map(m => m.to).sort()).toEqual(['commander', 'muse-5']);
        await seatTo(client, 'admin', 'muse-6').expect(200);
        await move(client, task.id, 'muse-5', 'accepted').expect(409); // powers revoked immediately
        await move(client, task.id, 'muse-6', 'accepted').expect(200);
    });
});

describe('re-review fixes A-E', () => {
    async function seatedWithEscalate(options) {
        const ctx = await setup(options);
        await seatTo(ctx.client, 'admin', 'muse-5').expect(200);
        await enable(ctx.client).expect(200);
        const cmd = await sendCmd(ctx.client, 'muse-5', 'escalate', { text: '急件' }).expect(201);
        return { ...ctx, commandId: cmd.body.command.id };
    }

    test('A: holder seated, another muse submits for acceptance (real mailbox type rules)', async () => {
        const { client, pool } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        pool.data.tasks.push({ id: 1, title: 't', requirements: 'r', acceptance: 'a', kind: 'code', repo: null,
            priority: 'P2', status: 'claimed', claimed_by: 'muse-7', coder: null, pr_urls: [], merge_sha: null,
            evidence: null, blocked_from: null, blocked_by: null, created_by: 'commander',
            created_at: new Date(EPOCH), updated_at: new Date(EPOCH) });
        await client.post(API + '/tasks/1/transition').set(auth('muse-7'))
            .send({ to: 'awaiting_acceptance', evidence: '證據' }).expect(200);
        expect(pool.data.mail.find(m => m.to === 'commander').type).toBe('done');
        expect(pool.data.mail.find(m => m.to === 'muse-5').type).toBe('info'); // muse->muse cannot use done
    });

    test('B: handover does not refuse queued commands; seat reports stale queued count', async () => {
        const { client, pool } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        await enable(client).expect(200);
        const cmd = await sendCmd(client, 'muse-5', 'pr.merge',
            { repo: 'HankHuang0516/EClaw', number: 5660, head: 'abcdef123' }).expect(201);
        await seatTo(client, 'admin', 'muse-6').expect(200);
        expect(pool.data.commands[0]).toMatchObject({ state: 'queued', output: null });
        const seat = await client.get(API + '/seat').set(auth('admin')).expect(200);
        expect(seat.body.seat.staleQueued).toBe(1);
        // The executor can still report the real result afterwards.
        await client.post(API + '/commands/' + cmd.body.command.id + '/result').set(auth('console'))
            .send({ state: 'refused', output: '送的人已不是現任' }).expect(200);
    });

    test('C: escalate commandId accepts a number or a pure-digit string', async () => {
        const { client } = await seatedWithEscalate();
        const cmd2 = await sendCmd(client, 'muse-5', 'escalate', { text: '第二筆' }).expect(201);
        await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '急件', commandId: String(cmd2.body.command.id) }).expect(201);
        for (const bad of ['1.5', ' 1', '1 ', '-1', '', 'abc', 1.5, 0, true, null]) {
            await client.post(API + '/alerts').set(auth('console'))
                .send({ kind: 'commander-escalate', text: '急件', commandId: bad }).expect(400);
        }
    });

    test('D: no current handbook version: non-admin handover 409, self-report 400', async () => {
        const { client } = await setup();
        await client.post(API + '/seat/handbook').set(auth('muse-5')).send({ version: 1 }).expect(400);
        const res = await seatTo(client, 'commander', 'muse-5').expect(409);
        expect(res.body.reason).toContain('還沒設定目前手冊版本');
        await seatTo(client, 'admin', 'muse-5').expect(200); // admin exempt
        await seatTo(client, 'muse-5', 'muse-6').expect(409); // holder handover also blocked
    });

    test('D: read version must equal current exactly; a new current invalidates old reads', async () => {
        const { client } = await setup();
        await client.post(API + '/seat/handbook').set(auth('commander')).send({ current: 999 }).expect(200);
        await client.post(API + '/seat/handbook').set(auth('muse-5')).send({ version: 999 }).expect(200);
        await client.post(API + '/seat/handbook').set(auth('commander')).send({ current: 2 }).expect(200);
        await seatTo(client, 'commander', 'muse-5').expect(409); // read 999, current is 2
        await client.post(API + '/seat/handbook').set(auth('muse-5')).send({ version: 2 }).expect(200);
        await seatTo(client, 'commander', 'muse-5').expect(200);
    });

    test('E: masking covers token/secret/api_key/passcode values, Slack bot, short GitHub, AWS, Basic', () => {
        const masked = commander.maskSecrets([
            'token=fakevalue123', 'secret: fakevalue456', 'api_key=fakevalue789', 'passcode: fakevalue000',
            'xoxb-123456789012-abcdefghijkl', 'gho_' + 'F'.repeat(20), 'AKIA' + 'FAKE'.repeat(4),
            'Authorization: Basic dXNlcjpwYXNzd29yZA==',
        ].join(' '));
        for (const leak of ['fakevalue123', 'fakevalue456', 'fakevalue789', 'fakevalue000',
            'xoxb-123456789012', 'gho_FFFF', 'AKIAFAKE', 'dXNlcjpwYXNzd29yZA']) {
            expect(masked).not.toContain(leak);
        }
    });

    test('escalate on a fresh database (notes table missing) counts as zero, not 503', async () => {
        const { client } = await seatedWithEscalate({ notesTableMissing: true });
        await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '急件', commandId: 1 }).expect(201);
    });

    test('escalate dedupes by commandId: a resend writes one alert', async () => {
        const { client, pool, commandId } = await seatedWithEscalate();
        const first = await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '急件', commandId }).expect(201);
        const again = await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '急件重送', commandId }).expect(201);
        expect(again.body.alert.ref).toBe(first.body.alert.ref);
        expect(pool.data.notes).toHaveLength(1);
    });

    test('seat history table is append-only in the schema', () => {
        const schema = commander.SCHEMA.join('\n');
        expect(schema).toContain('aihankapps_hub_preserve_commander_seat_history');
        expect(schema).toMatch(/BEFORE UPDATE OR DELETE OR TRUNCATE ON aihankapps_hub_commander_seat_history/);
    });
});

describe('third review: four small fixes', () => {
    test('1: escalate resend returns the original alert, never updates or reopens it', async () => {
        const { client, pool } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        await enable(client).expect(200);
        const cmd = await sendCmd(client, 'muse-5', 'escalate', { text: '急件' }).expect(201);
        const commandId = cmd.body.command.id;
        const first = await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '原本的急件', commandId }).expect(201);
        pool.data.notes[0].state = 'done'; // already handled
        const again = await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '重送改過的內容', commandId }).expect(201);
        expect(again.body.alert).toMatchObject({ ref: first.body.alert.ref, text: '原本的急件' });
        expect(pool.data.notes).toHaveLength(1);
        expect(pool.data.notes[0]).toMatchObject({ note: '原本的急件', state: 'done' });
    });

    test('2: masking covers JSON and prefixed key names, but not a percentage value', () => {
        const masked = commander.maskSecrets([
            '{"access_token": "fakejsonvalue1", "client_secret": "fakejsonvalue2", "token": "fakejsonvalue3"}',
            'access_token=fakeprefix1 client_secret: fakeprefix2 my_password=fakeprefix3',
        ].join(' '));
        for (const leak of ['fakejsonvalue1', 'fakejsonvalue2', 'fakejsonvalue3',
            'fakeprefix1', 'fakeprefix2', 'fakeprefix3']) {
            expect(masked).not.toContain(leak);
        }
        const usage = 'token: 62% 用量 62% "token": "62%" access_token=62%';
        expect(commander.maskSecrets(usage)).toBe(usage);
    });

    test('3: status summary has no stray space; opened result stays open after "more"', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        class El {
            constructor(tag) {
                this.tagName = tag; this.children = []; this.listeners = {};
                this.className = ''; this._text = ''; this.hidden = false; this.open = false;
            }
            set textContent(value) { this._text = value; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...kids) { this.children.push(...kids); }
            prepend(kid) { this.children.unshift(kid); }
            replaceChildren(...kids) { this.children = kids; }
            setAttribute() {}
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
            dispatch(type) { (this.listeners[type] || []).forEach(fn => fn()); }
            remove() {}
        }
        const commands = [{ id: 1, verb: 'muse.status', args: { to: 'muse-6' }, by: 'muse-5',
            createdAt: EPOCH, state: 'done', output: '結果一' }];
        for (let id = 2; id <= 6; id++) commands.push({ id, verb: 'pace.report', args: {}, by: 'muse-5',
            createdAt: EPOCH, state: 'done', output: '結果 ' + id });
        const fetch = async url => ({
            ok: true,
            json: async () => url.endsWith('/seat')
                ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                    commandsEnabled: true, history: [], staleQueued: 0 } }
                : { success: true, commands },
        });
        const sandbox = { document: { createElement: tag => new El(tag), visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
            window: { innerWidth: 390, confirm: () => true, setInterval: () => 1, clearInterval: () => {} }, fetch, console, Intl, Date };
        const draftsSource = fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8');
        vm.runInNewContext(draftsSource, sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        const source = fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8');
        vm.runInNewContext(source, sandbox);
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
        await flush();
        const section = root.children[0];
        const findDeep = (el, pred) => pred(el) ? el
            : (el.children || []).map(c => findDeep(c, pred)).find(Boolean);
        const list = findDeep(section, el => el.className === 'commander-commands');
        const more = findDeep(section, el => (el.className || '').includes('commander-more'));
        expect(list.children).toHaveLength(5);
        expect(list.children[0].textContent).toContain('看 Muse 6 號的狀態');
        expect(list.children[0].textContent).not.toContain('號 的');
        const details = list.children[0].children.find(el => el.tagName === 'details');
        details.open = true;
        details.dispatch('toggle');
        more.dispatch('click');
        await flush();
        expect(list.children).toHaveLength(6);
        expect(list.children[0].children.find(el => el.tagName === 'details').open).toBe(true);
    });

    test('4: holder reporting an older handbook version does not move their read record back', async () => {
        const { client } = await setup();
        await client.post(API + '/seat/handbook').set(auth('commander')).send({ current: 3 }).expect(200);
        await client.post(API + '/seat/handbook').set(auth('muse-5')).send({ version: 3 }).expect(200);
        await seatTo(client, 'commander', 'muse-5').expect(200);
        const res = await client.post(API + '/seat/handbook').set(auth('muse-5')).send({ version: 2 }).expect(200);
        expect(res.body.handbook.version).toBe(3);
        const seat = await client.get(API + '/seat').set(auth('admin')).expect(200);
        expect(seat.body.seat.handbookVersion).toBe(3);
    });
});

describe('Agent 動態 for the duty desk (12/16)', () => {
    const agents = API + '/commander/agents';
    test('holder, commander, console and admin read the snapshot; other muses, dot and anonymous do not', async () => {
        const { client } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        for (const who of ['muse-5', 'commander', 'console', 'admin']) {
            const res = await client.get(agents).set(auth(who)).expect(200);
            expect(res.body.agents.nodes.map(n => n.id)).toContain('muse-5');
            expect(typeof res.body.collectedAt).toBe('number');
        }
        await client.get(agents).set(auth('muse-6')).expect(403);
        await client.get(agents).set(auth('dot')).expect(403);
        await client.get(agents).expect(401);
        await client.post(agents).set(auth('muse-5')).send({}).expect(404);
    });

    test('former holder loses it with the seat', async () => {
        const { client } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        await client.post(API + '/seat/handbook').set(auth('commander')).send({ current: 1 }).expect(200);
        await client.post(API + '/seat/handbook').set(auth('muse-6')).send({ version: 1 }).expect(200);
        await seatTo(client, 'muse-5', 'muse-6').expect(200);
        await client.get(agents).set(auth('muse-5')).expect(403);
        await client.get(agents).set(auth('muse-6')).expect(200);
    });

    test('no snapshot yet: null, not an error', async () => {
        const { client } = await setup({ usage: null });
        const res = await client.get(agents).set(auth('commander')).expect(200);
        expect(res.body).toMatchObject({ success: true, agents: null, collectedAt: null });
    });
});

describe('commander chat (#43)', () => {
    const chat = API + '/commander/chat';
    async function seatedChat(options) {
        const ctx = await setup(options);
        await seatTo(ctx.client, 'admin', 'muse-5').expect(200);
        return ctx;
    }

    test('12/31：同一段話 10 分鐘內重送只留一則；Hank 說的、中間他又說話、改過字的、過 10 分鐘的都照留', async () => {
        let at = EPOCH;
        const { client, pool: { data } } = await seatedChat({ now: () => at });
        const say = (who, body) => client.post(chat).set(auth(who)).send({ body }).expect(201).then(r => r.body.message);
        await say('admin', '這樣寫太像廣告');
        const first = await say('muse-5', '照辦，改掉結尾那句。');
        for (let i = 0; i < 3; i += 1) { at += 4000; expect(await say('muse-5', '照辦，改掉結尾那句。')).toMatchObject({ id: first.id, duplicate: true }); }
        expect(data.chat).toHaveLength(2);
        expect(first.duplicate).toBeUndefined();
        await say('muse-5', '照辦，改掉結尾那句，補一個例子。');
        await say('admin', '好'); await say('admin', '好');
        await say('muse-5', '照辦，改掉結尾那句。');
        expect(data.chat).toHaveLength(6);
        at += 11 * 60 * 1000;
        await say('muse-5', '照辦，改掉結尾那句。');
        expect(data.chat).toHaveLength(7);
    });
    test('read/write permissions: admin, commander, console(read), holder only', async () => {
        const { client } = await seatedChat();
        // Empty-seat / non-holder muse and dot cannot read or write.
        await client.get(chat).set(auth('muse-6')).expect(403);
        await client.post(chat).set(auth('muse-6')).send({ body: 'hi' }).expect(403);
        await client.get(chat).set(auth('dot')).expect(403);
        await client.post(chat).set(auth('dot')).send({ body: 'hi' }).expect(403);
        await client.get(chat).expect(401);
        // Console reads (wake-up poller) but does not write as a person.
        await client.get(chat).set(auth('console')).expect(200);
        await client.post(chat).set(auth('console')).send({ body: 'hi' }).expect(403);
        const hank = await client.post(chat).set(auth('admin')).send({ body: '值班在嗎' }).expect(201);
        expect(hank.body.message).toMatchObject({ author: 'hank', body: '值班在嗎', edited: false, versions: 1, seen: false });
        const reply = await client.post(chat).set(auth('muse-5')).send({ body: '在，請說' }).expect(201);
        expect(reply.body.message.author).toBe('muse-5');
        const claude = await client.post(chat).set(auth('commander')).send({ body: '我在旁邊看' }).expect(201);
        expect(claude.body.message.author).toBe('commander');
        const list = await client.get(chat + '?since=0').set(auth('admin')).expect(200);
        expect(list.body.messages.map(m => m.author)).toEqual(['hank', 'muse-5', 'commander']);
        expect(list.body.holder).toBe('muse-5');
        // Old holder loses access immediately after handover.
        await client.post(API + '/seat/handbook').set(auth('commander')).send({ current: 1 }).expect(200);
        await client.post(API + '/seat/handbook').set(auth('muse-6')).send({ version: 1 }).expect(200);
        await seatTo(client, 'muse-5', 'muse-6').expect(200);
        await client.get(chat).set(auth('muse-5')).expect(403);
        await client.post(chat).set(auth('muse-5')).send({ body: '還在嗎' }).expect(403);
        await client.get(chat).set(auth('muse-6')).expect(200);
    });

    test('#759 no since returns latest 200, explicit since stays incremental', async () => {
        const { client, pool } = await seatedChat();
        for (let i = 1; i <= 250; i++) {
            pool.data.chat.push({ id: i, seq: i, author: 'hank', body: 'm' + i,
                created_at: new Date(EPOCH + i * 1000), edited_at: null,
                seen_by: null, seen_at: null, image: null, image_type: null,
                image_size: null, quote_id: null, quote_author: null, quote_excerpt: null });
        }
        pool.data.chatSeq = 250;
        // First load / reload: latest 200 including the newest message.
        const first = await client.get(chat).set(auth('admin')).expect(200);
        expect(first.body.messages).toHaveLength(200);
        expect(first.body.messages[0].id).toBe(51);
        expect(first.body.messages[199].id).toBe(250);
        expect(first.body.seq).toBe(250);
        // Explicit since is unchanged: next incremental batch, cursor not skipped.
        const inc = await client.get(chat + '?since=240').set(auth('admin')).expect(200);
        expect(inc.body.messages.map(m => m.id)).toEqual([241, 242, 243, 244, 245, 246, 247, 248, 249, 250]);
        expect(inc.body.seq).toBe(250);
        const fromZero = await client.get(chat + '?since=0').set(auth('console')).expect(200);
        expect(fromZero.body.messages).toHaveLength(200);
        expect(fromZero.body.messages[0].id).toBe(1);
        expect(fromZero.body.seq).toBe(200);
    });

    test('#315 hourly narrow endpoint: any signed-in identity reads only latest duty report, chat stays closed', async () => {
        const { client } = await seatedChat();
        const hourly = API + '/commander/hourly';
        await client.get(hourly).expect(401);
        const none = await client.get(hourly).set(auth('muse-6')).expect(200);
        expect(none.body).toMatchObject({ success: true, holder: 'muse-5', report: null });
        await client.post(chat).set(auth('admin')).send({ body: '【每小時回報】假的\nHank 交代事項：\n- 不算\n要問 Hank：無' }).expect(201);
        await client.post(chat).set(auth('muse-5')).send({ body: '一般訊息' }).expect(201);
        await client.post(chat).set(auth('muse-5')).send({ body: '【每小時回報】｜在職總指揮：muse-5\nHank 交代事項：\n- 事項一。\n要問 Hank：無' }).expect(201);
        const res = await client.get(hourly).set(auth('muse-6')).expect(200);
        expect(res.body.report.body).toContain('事項一');
        expect(res.body.report).not.toHaveProperty('image');
        expect(JSON.stringify(res.body)).not.toContain('一般訊息');
        expect(JSON.stringify(res.body)).not.toContain('假的');
        await client.get(chat).set(auth('muse-6')).expect(403);
    });

    test('#473 hourly field: only current holder writes, never enters chat, field beats legacy chat', async () => {
        const { client, pool } = await seatedChat(); // holder muse-5
        const hourly = API + '/commander/hourly';
        const report = '【每小時回報】｜在職總指揮：muse-5\nHank 交代事項：\n- 欄位事項。\n要問 Hank：無';
        // Unauthenticated 401; non-holder muse, admin, commander, console all 403.
        await client.post(hourly).send({ body: report }).expect(401);
        for (const actor of ['muse-6', 'admin', 'commander', 'console']) {
            await client.post(hourly).set(auth(actor)).send({ body: report }).expect(403);
        }
        expect(pool.data.hourly).toBeNull();
        // Legacy chat report is the fallback before the first field write.
        await client.post(chat).set(auth('muse-5'))
            .send({ body: '【每小時回報】｜在職總指揮：muse-5\nHank 交代事項：\n- 舊對話事項。\n要問 Hank：無' }).expect(201);
        const legacy = await client.get(hourly).set(auth('muse-6')).expect(200);
        expect(legacy.body.report).toMatchObject({ source: 'chat' });
        expect(legacy.body.report.body).toContain('舊對話事項');
        // Holder writes the field: chat does not grow.
        const chatBefore = pool.data.chat.length;
        const written = await client.post(hourly).set(auth('muse-5'))
            .send({ body: report, smartCards: smartCardsFor('欄位事項', 'hourly-test-473') }).expect(200);
        expect(written.body.report).toMatchObject({ source: 'field', author: 'muse-5', id: null });
        expect(written.body.report.updatedAt).toBe(EPOCH);
        expect(pool.data.chat.length).toBe(chatBefore);
        // A newer chat report can never overwrite the stored field.
        await client.post(chat).set(auth('muse-5'))
            .send({ body: '【每小時回報】｜在職總指揮：muse-5\nHank 交代事項：\n- 蓋不掉事項。\n要問 Hank：無' }).expect(201);
        const after = await client.get(hourly).set(auth('muse-6')).expect(200);
        expect(after.body.report).toMatchObject({ source: 'field' });
        expect(after.body.report.body).toContain('欄位事項');
        expect(after.body.report.body).not.toContain('蓋不掉事項');
        // Malformed reports are refused, field unchanged.
        await client.post(hourly).set(auth('muse-5'))
            .send({ body: '【每小時回報】｜在職總指揮：muse-5\n要問 Hank：無\nHank 交代事項：\n- 順序錯。' }).expect(400);
        await client.post(hourly).set(auth('muse-5'))
            .send({ body: '【每小時回報】｜在職總指揮：muse-6\nHank 交代事項：\n- 冒名。\n要問 Hank：無' }).expect(400);
        expect(pool.data.hourly.body).toContain('欄位事項');
    });

    test('12/29 每小時回報：他答過的題目退回、欄位不動；沒代號退一次、第二次放行', async () => {
        const { client, pool } = await seatedChat(); // holder muse-5
        const hourly = API + '/commander/hourly', put = ask => client.post(hourly).set(auth('muse-5'))
            .send({ body: '【每小時回報】｜在職總指揮：muse-5\nHank 交代事項：\n- 事項一。\n要問 Hank：' + ask,
                // 要問 Hank 的問題本身也是有效事項，附 decision 卡逐項覆蓋
                smartCards: smartCardsFor('事項一', 'hourly-test-asks-' + ask.length, [{
                    matterId: 'ask-matter', keyword: '要不要換字型', occurrence: 1, bodyText: '要不要換字型？',
                    card: { cardId: 'ask-card', type: 'decision', keyword: '要不要換字型',
                        entity: { kind: 'decision', sourceId: 'decision-42', verified: true },
                        snapshot: { at: '2026-12-15T20:00:00+08:00', version: 'v1' },
                        owner: 'muse-5', reviewer: 'muse-6', doneThisHour: '示意',
                        judgement: { reason: '示意' }, remaining: '無', nextStep: '無',
                        needsHankDecision: true, evidence: [],
                        permission: { scope: 'hub', state: 'ok' },
                        payload: { decisionId: 42, question: '要不要換字型？', options: ['A', 'B'] } } }]) });
        pool.data.decisions = [{ id: 42, task_id: 1422, question: '要不要換字型？',
            options: '["A","B"]', status: 'open' }];
        pool.data.alerts = [{ ref: 'human-settings-tabs-1229', state: 'done', title: '設定頁上面的三個頁籤要不要拿掉', note: '照舊', updated_at: new Date(EPOCH), plan: 'B', plan_at: new Date(EPOCH) }];
        const refused = await put('設定頁三頁籤要不要拿掉（human-settings-tabs-1229）').expect(400);
        expect(refused.body.detail).toMatchObject({ reason: 'hourly_asks', questions: [{ reason: 'answered', answer: 'B' }] });
        expect(pool.data.hourly).toBeNull();
        expect((await put('要不要換字型？').expect(400)).body.detail.questions[0].reason).toBe('missing_alert');
        const passed = await put('要不要換字型？').expect(200);
        expect(passed.body.asksNote.reason).toBe('passed_without_alert');
        expect(pool.data.hourly.body).toContain('要不要換字型');
    });

    test('看板卡 1422 智慧卡：沒附先退一次、同一份再送放行；不合格擋下；合格存欄位讀得回', async () => {
        const { client, pool } = await seatedChat(); // holder muse-5
        const hourly = API + '/commander/hourly';
        const report = '【每小時回報】｜在職總指揮：muse-5\nHank 交代事項：\n- 智慧卡事項。\n要問 Hank：無';
        const missing = await client.post(hourly).set(auth('muse-5')).send({ body: report }).expect(400);
        expect(missing.body.detail).toMatchObject({ field: 'smartCards', reason: 'smart_cards_required' });
        expect(missing.body.detail.gaps[0].owner).toBe('muse-5');
        expect(pool.data.hourly).toBeNull();
        const passed = await client.post(hourly).set(auth('muse-5')).send({ body: report }).expect(200);
        expect(passed.body.smartCardsNote).toContain('這份沒有智慧卡');
        // Mac 審查第 1 點：沒附卡正文照原樣存、照原樣回，另標沒有智慧卡
        expect(passed.body.report.body).toBe(report);
        expect(passed.body.report.smartCards.body).toBe(report);
        expect(passed.body.report.smartCards.smartCardsMissing).toBe(true);
        expect(passed.body.report.smartCards.items).toEqual([]);
        expect(passed.body.report.smartCards.gaps).toHaveLength(1);
        const missingRead = await client.get(hourly).set(auth('muse-6')).expect(200);
        expect(missingRead.body.report.body).toBe(report);
        // Mac 定版：缺件報告伺服器產生也蓋章，每小時表與歷史表同章
        expect(pool.data.hourly.smart_cards_sha)
            .toBe(smartCardsModule.stampOf(pool.data.hourly.smart_cards));
        expect(pool.data.smartHistory[pool.data.hourly.report_id].smart_cards_sha)
            .toBe(pool.data.hourly.smart_cards_sha);
        // 附了但關鍵字不在正文：擋下並列缺口，欄位不動。
        const badCards = smartCardsFor('正文沒有這句', 'hourly-test-1422-bad');
        const refused = await client.post(hourly).set(auth('muse-5'))
            .send({ body: report, smartCards: badCards }).expect(400);
        expect(refused.body.detail).toMatchObject({ field: 'smartCards', reason: 'smart_cards_invalid' });
        expect(refused.body.detail.gaps.some(g => ['keyword','reference','matters','matters.bodyText'].includes(g.field))).toBe(true);
        expect(pool.data.hourly.smart_cards.items).toEqual([]);
        // 合格：存進欄位，讀回帶 reportId 與智慧卡。
        const goodCards = smartCardsFor('智慧卡事項', 'hourly-test-1422');
        goodCards.smart_cards_sha = 'f'.repeat(64); // 送來的章不採用
        const good = await client.post(hourly).set(auth('muse-5'))
            .send({ body: report, smartCards: goodCards }).expect(200);
        expect(pool.data.hourly.smart_cards.smart_cards_sha).toBeUndefined();
        expect(pool.data.hourly.smart_cards_sha)
            .toBe(smartCardsModule.stampOf(pool.data.hourly.smart_cards));
        expect(pool.data.hourly.smart_cards_sha).not.toBe('f'.repeat(64));
        expect(pool.data.smartHistory['hourly-test-1422'].smart_cards_sha)
            .toBe(pool.data.hourly.smart_cards_sha);
        expect(good.body.report.reportId).toBe('hourly-test-1422');
        expect(good.body.report.smartCards.items).toHaveLength(1);
        const read = await client.get(hourly).set(auth('muse-6')).expect(200);
        expect(read.body.report.reportId).toBe('hourly-test-1422');
        expect(read.body.report.smartCards.items[0].keyword).toBe('智慧卡事項');
        // 同 reportId 不同內容：歷史快照不被覆寫。
        const changedCards = smartCardsFor('智慧卡事項', 'hourly-test-1422');
        changedCards.generatedAt = '2026-12-15T21:00:00+08:00';
        const conflict = await client.post(hourly).set(auth('muse-5'))
            .send({ body: report, smartCards: changedCards }).expect(400);
        expect(conflict.body.detail.reason).toBe('smart_cards_history_conflict');
        // 存下後竄改 smart_cards：章對不上，讀取回固定占位常數
        pool.data.hourly.smart_cards.body = '竄改正文';
        const tamperedRead = await client.get(hourly).set(auth('muse-6')).expect(200);
        expect(tamperedRead.body.report.smartCards)
            .toEqual(smartCardsModule.UNVERIFIED_PLACEHOLDER);
        expect(tamperedRead.body.report.body)
            .toBe(smartCardsModule.UNVERIFIED_PLACEHOLDER.body);
    });

    test('看板卡 1422 Hank 本人接線：名單內管理員看 hank-only、其他管理員／空白名單遮、一般帳號進不來', async () => {
        const hourly = API + '/commander/hourly';
        const report = '【每小時回報】｜在職總指揮：muse-5\nHank 交代事項：\n- 公開事項。\n- 私密事項 PRIVATE-SECRET-1422 細節。\n要問 Hank：無';
        const cards = smartCardsFor('公開事項', 'hourly-test-owner-1422', [{
            matterId: 'owner-secret-matter', keyword: '私密事項', occurrence: 1,
            bodyText: '私密事項 PRIVATE-SECRET-1422 細節。',
            card: { cardId: 'owner-secret-card', type: 'task', keyword: '私密事項',
                entity: { kind: 'board-task', sourceId: 1422, verified: true },
                snapshot: { at: '2026-12-15T20:00:00+08:00', version: 'v1' },
                owner: 'muse-5', reviewer: 'muse-6', doneThisHour: '示意',
                judgement: { reason: '示意' }, remaining: '無', nextStep: '無',
                needsHankDecision: false, evidence: [],
                permission: { scope: 'hank-only', state: 'ok' },
                payload: { status: 'reviewing' } } }]);
        // 名單內假編號的管理員：看得到 hank-only 原文與 payload
        const { client } = await seatedChat({ ownerUserIds: 'fake-owner-1' });
        await client.post(hourly).set(auth('muse-5')).send({ body: report, smartCards: cards }).expect(200);
        const owner = await client.get(hourly)
            .set({ ...auth('admin'), 'x-test-user-id': 'fake-owner-1' }).expect(200);
        expect(owner.body.report.body).toContain('PRIVATE-SECRET-1422');
        expect(owner.body.report.smartCards.items[1].payload).toEqual({ status: 'reviewing' });
        // 另一個管理員：只遮 hank-only 段，公開段照看
        const other = await client.get(hourly)
            .set({ ...auth('admin'), 'x-test-user-id': 'fake-other-admin' }).expect(200);
        expect(JSON.stringify(other.body)).not.toContain('PRIVATE-SECRET-1422');
        expect(other.body.report.body).toContain('公開事項');
        expect(other.body.report.smartCards.items[1].payload).toBeUndefined();
        // 管理員但拿不到帳號編號：照非 Hank 遮
        const noId = await client.get(hourly).set(auth('admin')).expect(200);
        expect(JSON.stringify(noId.body)).not.toContain('PRIVATE-SECRET-1422');
        // 一般帳號（無管理員資格）就算編號在名單也進不來
        await client.get(hourly).set({ 'x-test-user-id': 'fake-owner-1', Origin: ORIGIN }).expect(401);
        // 名單空白：全遮，連假編號本人也遮（Mac 未設定前維持全遮）
        const blank = await seatedChat({ ownerUserIds: '' });
        await blank.client.post(hourly).set(auth('muse-5')).send({ body: report, smartCards: cards }).expect(200);
        const blankRead = await blank.client.get(hourly)
            .set({ ...auth('admin'), 'x-test-user-id': 'fake-owner-1' }).expect(200);
        expect(JSON.stringify(blankRead.body)).not.toContain('PRIVATE-SECRET-1422');
        expect(blankRead.body.report.body).toContain('公開事項');
    });

    test('#929 hourly report cap: 500 chars writes whole, 501 refused with counts, stored report untouched', async () => {
        const { client, pool } = await seatedChat(); // holder muse-5
        const hourly = API + '/commander/hourly';
        const head = '【每小時回報】｜在職總指揮：muse-5\nHank 交代事項：\n- ';
        const tail = '\n要問 Hank：無';
        const sized = total => head + '事'.repeat(total - [...head].length - [...tail].length) + tail;
        const exact = sized(500);
        expect([...exact].length).toBe(500);
        const written = await client.post(hourly).set(auth('muse-5'))
            .send({ body: exact, smartCards: smartCardsFor('事事', 'hourly-test-929', [], '事'.repeat([...exact].length - [...head].length - [...tail].length)) }).expect(200);
        expect(written.body.report.body).toBe(exact);
        expect(pool.data.hourly.body).toBe(exact);
        const over = sized(501);
        expect([...over].length).toBe(501);
        const refused = await client.post(hourly).set(auth('muse-5')).send({ body: over }).expect(400);
        expect(refused.body.detail).toMatchObject(
            { field: 'body', reason: 'text_too_long', length: 501, maxLength: 500 });
        // Refused, not truncated: the stored 500-char report is byte-for-byte intact.
        expect(pool.data.hourly.body).toBe(exact);
        const read = await client.get(hourly).set(auth('muse-6')).expect(200);
        expect(read.body.report.body).toBe(exact);
        // 字數 counts characters, not UTF-16 units: 500 code points with emoji still writes.
        const emoji = head + '🙂'.repeat(500 - [...head].length - [...tail].length) + tail;
        expect([...emoji].length).toBe(500);
        expect(emoji.length).toBeGreaterThan(500);
        await client.post(hourly).set(auth('muse-5'))
            .send({ body: emoji, smartCards: smartCardsFor('🙂🙂', 'hourly-test-929-emoji', [], '🙂'.repeat(500 - [...head].length - [...tail].length)) }).expect(200);
        expect(pool.data.hourly.body).toBe(emoji);
    });

    test('#442 structured quote: quoteId stored and returned, plain/old messages quote null', async () => {
        const { client } = await seatedChat();
        const first = await client.post(chat).set(auth('admin')).send({ body: '先不動' }).expect(201);
        expect(first.body.message.quote).toBeNull();
        const quoted = await client.post(chat).set(auth('muse-5'))
            .send({ body: '收到，照這則', quoteId: first.body.message.id }).expect(201);
        expect(quoted.body.message.quote).toEqual(
            { id: first.body.message.id, author: 'hank', excerpt: '先不動' });
        const list = await client.get(chat + '?since=0').set(auth('console')).expect(200);
        expect(list.body.messages[0].quote).toBeNull();
        expect(list.body.messages[1].quote).toEqual(
            { id: first.body.message.id, author: 'hank', excerpt: '先不動' });
        const one = await client.get(chat + '/' + quoted.body.message.id).set(auth('admin')).expect(200);
        expect(one.body.message.quote.id).toBe(first.body.message.id);
        await client.post(chat).set(auth('admin')).send({ body: 'x', quoteId: 99999 }).expect(404);
        await client.post(chat).set(auth('admin')).send({ body: 'x', quoteId: '1' }).expect(400);
    });

    test('empty seat: muse cannot write, hank message waits for next holder', async () => {
        const { client } = await setup();
        await client.post(chat).set(auth('muse-5')).send({ body: 'hi' }).expect(403);
        await client.post(chat).set(auth('admin')).send({ body: '等下一位' }).expect(201);
        const list = await client.get(chat).set(auth('console')).expect(200);
        expect(list.body.holder).toBeNull();
        expect(list.body.messages).toHaveLength(1);
    });

    test('only the author edits; old versions kept append-only; since picks up edits', async () => {
        const { client, pool } = await seatedChat();
        const first = await client.post(chat).set(auth('admin')).send({ body: '第一版' }).expect(201);
        const id = first.body.message.id;
        const seqBefore = first.body.message.seq;
        await client.patch(chat + '/' + id).set(auth('muse-5')).send({ body: '別人改' }).expect(403);
        await client.patch(chat + '/' + id).set(auth('commander')).send({ body: '別人改' }).expect(403);
        await client.delete(chat + '/' + id).set(auth('admin')).expect(403); // no delete; withdraw by editing
        const edited = await client.patch(chat + '/' + id).set(auth('admin')).send({ body: '第二版' }).expect(200);
        expect(edited.body.message).toMatchObject({ body: '第二版', edited: true, versions: 2 });
        expect(edited.body.message.seq).toBeGreaterThan(seqBefore);
        // since=old seq returns the edited message (wake-up poller sees modifications).
        const delta = await client.get(chat + '?since=' + seqBefore).set(auth('console')).expect(200);
        expect(delta.body.messages.map(m => m.id)).toEqual([id]);
        expect(delta.body.messages[0].body).toBe('第二版');
        const history = await client.get(chat + '?history=' + id).set(auth('admin')).expect(200);
        expect(history.body.versions.map(v => v.body)).toEqual(['第一版', '第二版']);
        expect(pool.data.chatEdits).toHaveLength(1);
        // Append-only is enforced in the schema, like seat history.
        expect(commander.SCHEMA.join('\n')).toMatch(/commander_chat_edits[\s\S]*append-only/);
        await client.get(chat + '?history=999').set(auth('admin')).expect(404);
        await client.get(chat + '?since=-1').set(auth('admin')).expect(400);
        await client.get(chat + '?bogus=1').set(auth('admin')).expect(400);
    });

    test('seen: holder marks read; an edit clears it until re-marked', async () => {
        const { client } = await seatedChat();
        const msg = await client.post(chat).set(auth('admin')).send({ body: '看一下' }).expect(201);
        const id = msg.body.message.id;
        await client.post(chat + '/' + id + '/seen').set(auth('admin')).send({}).expect(403);
        await client.post(chat + '/' + id + '/seen').set(auth('muse-6')).send({}).expect(403);
        const seen = await client.post(chat + '/' + id + '/seen').set(auth('muse-5')).send({}).expect(200);
        expect(seen.body.message).toMatchObject({ seen: true, seenBy: 'muse-5' });
        expect(seen.body.message.seq).toBeGreaterThan(msg.body.message.seq); // Hank polling sees the receipt
        await client.patch(chat + '/' + id).set(auth('admin')).send({ body: '改過了' }).expect(200);
        const list = await client.get(chat).set(auth('admin')).expect(200);
        expect(list.body.messages[0].seen).toBe(false);
        await client.post(chat + '/999/seen').set(auth('muse-5')).send({}).expect(404);
    });

    test('body shape, control characters and secret masking', async () => {
        const { client } = await seatedChat();
        await client.post(chat).set(auth('admin')).send({ body: '' }).expect(400);
        await client.post(chat).set(auth('admin')).send({ body: 'x'.repeat(2001) }).expect(400);
        await client.post(chat).set(auth('admin')).send({ body: 'hi', author: 'muse-5' }).expect(400);
        const res = await client.post(chat).set(auth('admin'))
            .send({ body: 'key 是 sk-fakefakefake1234\u0007 token=abc123fake' }).expect(201);
        expect(res.body.message.body).not.toContain('sk-fakefakefake1234');
        expect(res.body.message.body).not.toContain('abc123fake');
        expect(res.body.message.body).not.toContain('\u0007');
    });

    test('hourly rate limits: hank 30, holder 60, commander 30', async () => {
        const { client, pool } = await seatedChat();
        for (let i = 0; i < 30; i++) await client.post(chat).set(auth('admin')).send({ body: 'm' + i }).expect(201);
        await client.post(chat).set(auth('admin')).send({ body: 'over' }).expect(429);
        // Seed the holder near the cap instead of sending 60 requests.
        for (let i = 0; i < 59; i++) {
            pool.data.chat.push({ id: 1000 + i, seq: 1000 + i, author: 'muse-5', body: 'x',
                created_at: new Date(EPOCH), edited_at: null, seen_by: null, seen_at: null });
        }
        await client.post(chat).set(auth('muse-5')).send({ body: 'last' }).expect(201);
        await client.post(chat).set(auth('muse-5')).send({ body: 'over' }).expect(429);
        for (let i = 0; i < 30; i++) await client.post(chat).set(auth('commander')).send({ body: 'c' + i }).expect(201);
        await client.post(chat).set(auth('commander')).send({ body: 'over' }).expect(429);
    });

    test('since paging: 250 messages read in two batches, none skipped', async () => {
        const { client, pool } = await seatedChat();
        for (let i = 1; i <= 250; i++) {
            pool.data.chat.push({ id: i, seq: i, author: 'hank', body: 'm' + i,
                created_at: new Date(EPOCH), edited_at: null, seen_by: null, seen_at: null });
        }
        pool.data.chatSeq = 250;
        const first = await client.get(chat + '?since=0').set(auth('console')).expect(200);
        expect(first.body.messages).toHaveLength(200);
        expect(first.body.seq).toBe(200); // batch end, not table max: reader must not jump over 201-250
        const second = await client.get(chat + '?since=' + first.body.seq).set(auth('console')).expect(200);
        expect(second.body.messages).toHaveLength(50);
        expect(second.body.seq).toBe(250);
        const ids = [...first.body.messages, ...second.body.messages].map(m => m.id);
        expect(new Set(ids).size).toBe(250);
        const empty = await client.get(chat + '?since=250').set(auth('console')).expect(200);
        expect(empty.body.messages).toHaveLength(0);
        expect(empty.body.seq).toBe(250); // no rows: echo since, never go backwards
    });

    test('polling does not rebuild the chat while an edit is in progress', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        class El {
            constructor(tag) {
                this.tagName = tag; this.children = []; this.listeners = {};
                this.className = ''; this._text = ''; this.hidden = false; this.open = false; this.value = '';
            }
            set textContent(value) { this._text = value; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...kids) { this.children.push(...kids); }
            prepend(kid) { this.children.unshift(kid); }
            replaceChildren(...kids) { this.children = kids; }
            setAttribute() {}
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
            dispatch(type) { (this.listeners[type] || []).forEach(fn => fn()); }
            remove() {}
            findAll(tag, out = []) {
                if (this.tagName === tag) out.push(this);
                for (const c of this.children) c.findAll(tag, out);
                return out;
            }
            byClass(cls, out = []) {
                if ((this.className || '').split(' ').includes(cls)) out.push(this);
                for (const c of this.children) if (c.byClass) c.byClass(cls, out);
                return out;
            }
        }
        let pollFn = null;
        const fetch = async url => ({
            ok: true,
            json: async () => url.endsWith('/seat')
                ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                    commandsEnabled: false, history: [], staleQueued: 0 } }
                : url.includes('/commander/chat')
                    ? { success: true, holder: 'muse-5', me: 'hank', seq: 1, messages: [
                        { id: 1, seq: 1, author: 'hank', body: '原訊息', createdAt: EPOCH,
                            edited: false, editedAt: null, versions: 1, seen: false, seenBy: null, seenAt: null }] }
                    : { success: true, commands: [] },
        });
        const sandbox = { document: { createElement: tag => new El(tag), visibilityState: 'visible', addEventListener() {} },
            window: { innerWidth: 390, confirm: () => true,
                setInterval: fn => { pollFn = fn; return 1; }, clearInterval: () => {} },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
        const draftsSource = fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8');
        vm.runInNewContext(draftsSource, sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        const source = fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8');
        vm.runInNewContext(source, sandbox);
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        for (let i = 0; i < 8; i++) await new Promise(setImmediate);
        root.byClass('commander-chat-menubtn')[0].dispatch('click');
        const editBtn = root.findAll('button').find(b => b.textContent === '編輯');
        expect(editBtn).toBeTruthy();
        editBtn.dispatch('click');
        const editor = root.findAll('textarea').find(t => t.value === '原訊息');
        expect(editor).toBeTruthy();
        editor.value = '打到一半';
        pollFn(); // 10s poll fires mid-edit
        for (let i = 0; i < 8; i++) await new Promise(setImmediate);
        const after = root.findAll('textarea').find(t => t.value === '打到一半');
        expect(after).toBe(editor); // same element, typed text and focus survive
    });

    const validPng = (size = 64) => { const b = Buffer.alloc(size); Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12); b.write('IEND', size - 8); return b; };
    const b64 = buf => buf.toString('base64');
    test('#93 pasted image: image-only send, readers fetch bytes, others 403, headers safe', async () => {
        const { client } = await seatedChat();
        const png = validPng();
        const msg = await client.post(chat).set(auth('admin'))
            .send({ body: '', image: { type: 'image/png', data: png.toString('base64') } }).expect(201);
        expect(msg.body.message.image).toEqual({ type: 'image/png', size: png.length });
        expect(JSON.stringify(msg.body)).not.toContain(png.toString('base64')); // list never carries bytes
        const id = msg.body.message.id;
        for (const who of ['admin', 'commander', 'console', 'muse-5']) {
            const res = await client.get(chat + '/' + id + '/image').set(auth(who)).buffer(true).expect(200);
            expect(res.headers['content-type']).toMatch(/image\/png/);
            expect(res.headers['x-content-type-options']).toBe('nosniff');
            expect(res.headers['content-security-policy']).toContain('sandbox');
            expect(Buffer.from(res.body)).toEqual(png);
        }
        await client.get(chat + '/' + id + '/image').set(auth('muse-6')).expect(403);
        await client.get(chat + '/' + id + '/image').set(auth('dot')).expect(403);
        await client.get(chat + '/' + id + '/image').expect(401);
        const text = await client.post(chat).set(auth('admin')).send({ body: '純文字還行' }).expect(201);
        expect(text.body.message.image).toBeNull();
        await client.get(chat + '/' + text.body.message.id + '/image').set(auth('admin')).expect(404);
    });

    test('12/20 cost: ?size=thumb serves a small WebP made once, same reader rules; the original stays the full bytes', async () => {
        const sharp = require('sharp');
        const big = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 200, g: 120, b: 40 } } })
            .composite([{ input: await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 10, g: 90, b: 200 } } }).png().toBuffer(), left: 200, top: 150 }])
            .png({ compressionLevel: 0 }).toBuffer();
        const { client } = await seatedChat();
        // big pastes go the raw path the page uses (production's global JSON parser is 100 kb)
        const msg = await client.post(chat + '/image').set(auth('admin')).set('Content-Type', 'application/octet-stream')
            .send(Buffer.concat([Buffer.from(JSON.stringify({ body: '', type: 'image/png' }) + '\n'), big])).expect(201);
        const id = msg.body.message.id;
        const full = await client.get(chat + '/' + id + '/image').set(auth('admin')).buffer(true).expect(200);
        expect(Buffer.from(full.body)).toEqual(big);
        const thumb = await client.get(chat + '/' + id + '/image?size=thumb').set(auth('commander')).buffer(true).expect(200);
        expect(thumb.headers['content-type']).toMatch(/image\/webp/);
        expect(thumb.headers['cache-control']).toContain('immutable');
        expect(thumb.headers['content-security-policy']).toContain('sandbox');
        const tb = Buffer.from(thumb.body);
        expect(tb.length * 10).toBeLessThan(big.length);
        const m = await sharp(tb).metadata();
        expect([m.width, m.height]).toEqual([640, 480]);
        expect(big.length).toBeLessThan(3 * 1024 * 1024);
        const again = await client.get(chat + '/' + id + '/image?size=thumb').set(auth('console')).buffer(true).expect(200);
        expect(Buffer.from(again.body)).toEqual(tb);
        await client.get(chat + '/' + id + '/image?size=thumb').set(auth('muse-6')).expect(403);
        await client.get(chat + '/' + id + '/image?size=thumb').expect(401);
        // something sharp cannot decode (the tiny test PNG): the original bytes, unchanged
        const png = validPng();
        const small = await client.post(chat).set(auth('admin')).send({ body: '', image: { type: 'image/png', data: png.toString('base64') } }).expect(201);
        const st = await client.get(chat + '/' + small.body.message.id + '/image?size=thumb').set(auth('admin')).buffer(true).expect(200);
        expect(Buffer.from(st.body)).toEqual(png);
        expect(st.headers['content-type']).toMatch(/image\/png/);
    }, 60000);

    test('#482 stale-page image dest, ETag 304, poll appVersion', async () => {
        const sharp = require('sharp');
        const big = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 40, g: 160, b: 90 } } })
            .composite([{ input: await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 220, g: 30, b: 30 } } }).png().toBuffer(), left: 100, top: 100 }])
            .png({ compressionLevel: 0 }).toBuffer();
        const { client } = await seatedChat();
        const msg = await client.post(chat + '/image').set(auth('admin')).set('Content-Type', 'application/octet-stream')
            .send(Buffer.concat([Buffer.from(JSON.stringify({ body: '', type: 'image/png' }) + '\n'), big])).expect(201);
        const id = msg.body.message.id;
        // old page <img> bare URL -> thumb, smaller than original
        const asImg = await client.get(chat + '/' + id + '/image').set(auth('admin')).set('Sec-Fetch-Dest', 'image').buffer(true).expect(200);
        expect(asImg.headers['content-type']).toMatch(/image\/webp/);
        expect(Buffer.from(asImg.body).length).toBeLessThan(big.length);
        expect(asImg.headers.etag).toMatch(/^"thumb-/);
        // navigation -> original
        const asDoc = await client.get(chat + '/' + id + '/image').set(auth('admin')).set('Sec-Fetch-Dest', 'document').buffer(true).expect(200);
        expect(Buffer.from(asDoc.body)).toEqual(big);
        expect(asDoc.headers.etag).toMatch(/^"full-/);
        expect(asDoc.headers.etag).not.toEqual(asImg.headers.etag);
        // explicit size unchanged even with image dest
        const sized = await client.get(chat + '/' + id + '/image?size=thumb').set(auth('admin')).set('Sec-Fetch-Dest', 'document').buffer(true).expect(200);
        expect(Buffer.from(sized.body)).toEqual(Buffer.from(asImg.body));
        // ETag hit -> 304 empty; mismatch -> 200; thumb etag does not validate full
        const hit = await client.get(chat + '/' + id + '/image').set(auth('admin')).set('Sec-Fetch-Dest', 'image')
            .set('If-None-Match', asImg.headers.etag).expect(304);
        expect(hit.body).toEqual({});
        await client.get(chat + '/' + id + '/image').set(auth('admin')).set('Sec-Fetch-Dest', 'image')
            .set('If-None-Match', '"nope"').buffer(true).expect(200);
        await client.get(chat + '/' + id + '/image').set(auth('admin')).set('Sec-Fetch-Dest', 'document')
            .set('If-None-Match', asImg.headers.etag).buffer(true).expect(200);
        // permissions unchanged
        await client.get(chat + '/' + id + '/image').set(auth('muse-6')).set('Sec-Fetch-Dest', 'image').expect(403);
        // poll carries a stable appVersion
        const poll1 = await client.get(chat + '?since=0').set(auth('admin')).expect(200);
        const poll2 = await client.get(chat + '?since=0').set(auth('admin')).expect(200);
        expect(typeof poll1.body.appVersion).toBe('string');
        expect(poll1.body.appVersion.length).toBeGreaterThan(0);
        expect(poll2.body.appVersion).toEqual(poll1.body.appVersion);
    }, 60000);

    test('#93 Hank #151/#152: seen/single-read keep image; preview uses data URL not blob (CSP img-src)', async () => {
        const { client } = await seatedChat();
        const png = validPng();
        const msg = await client.post(chat).set(auth('admin'))
            .send({ body: '', image: { type: 'image/png', data: png.toString('base64') } }).expect(201);
        const id = msg.body.message.id;
        const seen = await client.post(chat + '/' + id + '/seen').set(auth('muse-5')).send({}).expect(200);
        expect(seen.body.message.image).toEqual({ type: 'image/png', size: png.length });
        const single = await client.get(chat + '/' + id).set(auth('admin')).expect(200);
        expect(single.body.message.image).toEqual({ type: 'image/png', size: png.length });
        const edited = await client.patch(chat + '/' + id).set(auth('admin')).send({ body: '改字' }).expect(200);
        expect(edited.body.message.image).toEqual({ type: 'image/png', size: png.length });
        // Hub CSP img-src 'self' data: https: blocks blob: previews on the
        // real page; the preview must be a FileReader data URL.
        const front = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8');
        expect(front).not.toContain('createObjectURL');
        expect(front).toContain('readAsDataURL');
    });

    test('#93 image validation: non-image, svg, type mismatch, bad base64, oversize all 400', async () => {
        const { client } = await seatedChat();
        const b64 = buf => buf.toString('base64');
        await client.post(chat).set(auth('admin')).send({ body: 'x',
            image: { type: 'image/png', data: b64(Buffer.from('not an image')) } }).expect(400);
        await client.post(chat).set(auth('admin')).send({ body: 'x',
            image: { type: 'image/svg+xml', data: b64(Buffer.from('<svg onload=alert(1)>')) } }).expect(400);
        const png = validPng();
        await client.post(chat).set(auth('admin')).send({ body: 'x',
            image: { type: 'image/jpeg', data: b64(png) } }).expect(400); // declared type must match magic
        await client.post(chat).set(auth('admin')).send({ body: 'x',
            image: { type: 'image/png', data: '!!!not-base64!!!' } }).expect(400);
        // Truncated headers (magic only) are refused, not stored as broken images.
        for (const [type, bytes] of [['image/png', png.subarray(0, 8)],
            ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff])],
            ['image/gif', Buffer.from('GIF89a')],
            ['image/webp', Buffer.from('RIFFxxxxWEBP')]]) {
            await client.post(chat).set(auth('admin')).send({ body: 'x',
                image: { type, data: b64(bytes) } }).expect(400);
        }
        const big = validPng(commander.CHAT_IMAGE_MAX + 8);
        await client.post(chat).set(auth('admin')).send({ body: 'x',
            image: { type: 'image/png', data: b64(big) } }).expect(413); // global JSON cap (Dot #93-1)
        await client.post(chat).set(auth('admin')).send({ body: '',
            image: { type: 'image/png', data: b64(png), name: '../../evil.png' } }).expect(400); // no filename field
    });

    test('#93 large images pass the chat parser; other endpoints keep 32kb; list selects no bytes', async () => {
        const { client, pool } = await seatedChat();
        for (const size of [100 * 1024, 2 * 1024 * 1024]) {
            const png = validPng(size);
            const msg = await client.post(chat + '/image').set(auth('admin'))
                .set('Content-Type', 'application/octet-stream').send(Buffer.concat([Buffer.from(JSON.stringify({ body: '', type: 'image/png' }) + '\n'), png])).expect(201);
            expect(msg.body.message.image).toEqual({ type: 'image/png', size });
            const res = await client.get(chat + '/' + msg.body.message.id + '/image')
                .set(auth('admin')).buffer(true).expect(200);
            expect(Buffer.from(res.body)).toEqual(png); // bytes round-trip identical
        }
        // Other endpoints were not widened: a big payload still hits the 32kb cap.
        await client.post(API + '/commands').set(auth('admin'))
            .send({ verb: 'x', args: { blob: 'a'.repeat(100 * 1024) } }).expect(413);
        const list = await client.get(chat).set(auth('admin')).expect(200);
        expect(list.body.messages.filter(m => m.image).map(m => m.image.size))
            .toEqual([100 * 1024, 2 * 1024 * 1024]);
    }, 60000);

    test('#93 raw image endpoint: mismatch 400, oversize 413, body text kept', async () => {
        const { client } = await seatedChat();
        const png = validPng(200 * 1024);
        const msg = await client.post(chat + '/image').set(auth('admin'))
            .set('Content-Type', 'application/octet-stream')
            .send(Buffer.concat([Buffer.from(JSON.stringify({ body: '附圖說明', type: 'image/png' }) + '\n'), png])).expect(201);
        expect(msg.body.message.body).toBe('附圖說明');
        expect(msg.body.message.image.size).toBe(200 * 1024);
        await client.post(chat + '/image').set(auth('admin')).set('Content-Type', 'application/octet-stream')
            .send(Buffer.concat([Buffer.from(JSON.stringify({ body: '', type: 'image/jpeg' }) + '\n'), validPng()])).expect(400);
        await client.post(chat + '/image').set(auth('admin')).set('Content-Type', 'application/octet-stream')
            .send(Buffer.concat([Buffer.from(JSON.stringify({ body: '', type: 'image/png' }) + '\n'), validPng(commander.CHAT_IMAGE_MAX + 8)])).expect(400); // image cap; parser cap 413 beyond envelope
    }, 60000);

    test('#70 single message by ID: readers only, edited body, 404 for missing', async () => {
        const { client } = await seatedChat();
        const msg = await client.post(chat).set(auth('admin')).send({ body: '引用我' }).expect(201);
        const id = msg.body.message.id;
        await client.patch(chat + '/' + id).set(auth('admin')).send({ body: '引用我（改過）' }).expect(200);
        for (const who of ['admin', 'commander', 'console', 'muse-5']) {
            const res = await client.get(chat + '/' + id).set(auth(who)).expect(200);
            expect(res.body.message).toMatchObject({ id, body: '引用我（改過）', edited: true });
        }
        await client.get(chat + '/' + id).set(auth('muse-6')).expect(403);
        await client.get(chat + '/' + id).set(auth('dot')).expect(403);
        await client.get(chat + '/' + id).expect(401);
        await client.get(chat + '/999').set(auth('admin')).expect(404);
    });

    test('#70 former holder with same passcode reads single message 403 after handover', async () => {
        const { client } = await seatedChat();
        const msg = await client.post(chat).set(auth('admin')).send({ body: '換班後還讀得到嗎' }).expect(201);
        const id = msg.body.message.id;
        await client.get(chat + '/' + id).set(auth('muse-5')).expect(200);
        await client.post(API + '/seat/handbook').set(auth('commander')).send({ current: 1 }).expect(200);
        await client.post(API + '/seat/handbook').set(auth('muse-6')).send({ version: 1 }).expect(200);
        await seatTo(client, 'muse-5', 'muse-6').expect(200);
        await client.get(chat + '/' + id).set(auth('muse-5')).expect(403); // same passcode, no longer holder
        await client.get(chat + '/' + id).set(auth('muse-6')).expect(200);
    });

    test('#70 drafts: identity-isolated session storage, switch/logout clears, credentials never stored', () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        const store = new Map();
        const sessionStorage = { getItem: k => store.get(k) ?? null,
            get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
            setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
        const sandbox = { window: {}, sessionStorage, console };
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        const drafts = sandbox.window.HubDrafts;
        const input = { value: '', listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } };
        drafts.bind(input, 'commander-chat');
        input.value = '驗證前打的'; input.listeners.input();
        expect(store.size).toBe(0); // nothing stored before identity is verified
        drafts.verify('hank');
        expect([...store.keys()]).toEqual(['hub-draft:hank:commander-chat']);
        expect(input.value).toBe('驗證前打的');
        // Mistyped credential stays in memory only, never in browser storage.
        const fakePasscode = 'Ab3' + 'xY9'.repeat(13) + 'z'; // 43-char token shape, not a real credential
        input.value = '誤貼 ' + fakePasscode; input.listeners.input();
        expect([...store.values()].join(' ')).not.toContain(fakePasscode);
        expect(drafts.get('commander-chat')).toContain(fakePasscode); // memory only
        input.value = '正常草稿'; input.listeners.input();
        expect([...store.values()]).toEqual(['正常草稿']);
        // Identity switch: old draft is cleared and not restored for the next identity.
        drafts.verify('muse-6');
        expect(store.size).toBe(0);
        expect(input.value).toBe(''); // open input cleared too, old text not left for next identity
        const input2 = { value: '', listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } };
        drafts.bind(input2, 'commander-chat');
        expect(input2.value).toBe(''); // not restored across identities
        // Logout / 401 / 403 path clears everything.
        input2.value = '第二位草稿'; input2.listeners.input();
        expect(store.size).toBe(1);
        drafts.clear();
        expect(store.size).toBe(0);
        expect(input2.value).toBe('');
        expect(drafts.get('commander-chat')).toBe('');
    });

    test('#70 drafts: hank/admin are one identity, chat 403 keeps board draft, 401 clears all', () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        const store = new Map();
        const sessionStorage = { getItem: k => store.get(k) ?? null,
            get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
            setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
        const sandbox = { window: {}, sessionStorage, console };
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        const drafts = sandbox.window.HubDrafts;
        const mk = () => ({ value: '', listeners: {}, addEventListener(t, fn) { this.listeners[t] = fn; } });
        const input = mk();
        drafts.bind(input, 'task-note-70');
        drafts.verify('hank', 'commander'); // chat poll identity
        input.value = 'Hank 的草稿'; input.listeners.input();
        drafts.verify('admin', 'tasks'); // board list identity for the same person
        expect([...store.keys()]).toEqual(['hub-draft:hank:task-note-70']); // admin draft identity fixed to hank
        drafts.verify('hank', 'commander');
        drafts.verify('admin', 'tasks');
        expect(drafts.get('task-note-70')).toBe('Hank 的草稿');
        const remount = mk();
        drafts.bind(remount, 'task-note-70');
        expect(remount.value).toBe('Hank 的草稿'); // restored after remount
        // Board identity still valid, chat poll 403 (not holder): board draft survives.
        drafts.forbidden('commander');
        expect(drafts.get('task-note-70')).toBe('Hank 的草稿');
        // Switching to another muse still clears.
        drafts.verify('muse-6', 'tasks');
        expect(drafts.get('task-note-70')).toBe('');
        expect(store.size).toBe(0);
        // 401 path (drafts.clear) wipes everything.
        const input2 = mk();
        drafts.bind(input2, 'task-note-70');
        input2.value = '第二份'; input2.listeners.input();
        expect(store.size).toBe(1);
        drafts.clear();
        expect(store.size).toBe(0);
        expect(input2.value).toBe('');
    });

    test('#70 drafts: reload race — chat 403 before board verify keeps draft, both 403 clears', () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        const store = new Map([['hub-draft:muse-8:task-note-70', '競態也不能丟'],
            ['hub-draft:muse-8:commander-chat', '失權區舊草稿']]);
        const sessionStorage = { getItem: k => store.get(k) ?? null,
            get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
            setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
        const load = () => { // fresh verifier, like a full page reload
            const sandbox = { window: {}, sessionStorage, console };
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
            return sandbox.window.HubDrafts;
        };
        const mk = () => ({ value: '', listeners: {}, addEventListener(t, fn) { this.listeners[t] = fn; } });
        // Reload: chat poll 403 arrives first (non-holder muse), board list not back yet.
        let drafts = load();
        const input = mk();
        const chatInput = mk();
        drafts.bind(input, 'task-note-70');
        drafts.bind(chatInput, 'commander-chat');
        drafts.forbidden('commander');
        expect(store.get('hub-draft:muse-8:task-note-70')).toBe('競態也不能丟'); // not wiped pre-verification
        drafts.verify('muse-8', 'tasks'); // board verifies the same identity afterwards
        expect(input.value).toBe('競態也不能丟'); // authorized area restored
        expect(drafts.get('task-note-70')).toBe('競態也不能丟');
        // Forbidden mark survives first verify: lost area's old draft neither restored nor kept.
        expect(chatInput.value).toBe('');
        expect(drafts.get('commander-chat')).toBe('');
        expect(store.has('hub-draft:muse-8:commander-chat')).toBe(false);
        // Both identity-read surfaces 403 before any verification: identity lost, drafts cleared.
        drafts = load();
        const input2 = mk();
        drafts.bind(input2, 'task-note-70');
        drafts.forbidden('commander');
        expect(store.size).toBe(1);
        drafts.forbidden('tasks');
        expect(store.size).toBe(0);
    });

    test('#70 drafts: full reload (new verifier) restores, embedded 43-char passcode never stored, switch resets open input', () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        const store = new Map();
        const sessionStorage = { getItem: k => store.get(k) ?? null,
            get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
            setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
        const load = () => { // a fresh verifier each time, like a full page reload
            const sandbox = { window: {}, sessionStorage, console };
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
            return sandbox.window.HubDrafts;
        };
        const mk = () => ({ value: '', listeners: {}, addEventListener(t, fn) { this.listeners[t] = fn; } });
        // Before reload: Hank drafts on the board, another identity's draft also sits in storage.
        let drafts = load();
        const input = mk();
        drafts.bind(input, 'task-note-70');
        drafts.verify('hank', 'tasks');
        input.value = '重載後還要在'; input.listeners.input();
        store.set('hub-draft:muse-6:task-note-70', '別人的草稿');
        // Full reload: new verifier, same sessionStorage. First verify must not wipe own draft;
        // both endpoints on the same page report the same account id ('hank').
        drafts = load();
        const reloaded = mk();
        drafts.bind(reloaded, 'task-note-70');
        drafts.verify('hank', 'commander'); // chat endpoint me
        drafts.verify('hank', 'tasks'); // board endpoint me, same account
        expect(reloaded.value).toBe('重載後還要在');
        expect(store.get('hub-draft:hank:task-note-70')).toBe('重載後還要在');
        expect(store.has('hub-draft:muse-6:task-note-70')).toBe(false); // other identity wiped
        // Issued passcode shape: exactly 43-char Base64URL, embedded in text/punctuation,
        // even all-lowercase/digits — memory only, never sessionStorage.
        const code = 'a1-_'.repeat(10) + 'xyz'; // 43 chars, no uppercase
        expect(code).toHaveLength(43);
        for (const text of ['看這個' + code + '不要外流', '(' + code + ')。', 'x' + code]) {
            reloaded.value = text; reloaded.listeners.input();
            expect([...store.values()].join(' ')).not.toContain(code);
            expect(drafts.get('task-note-70')).toBe(text); // memory only
        }
        // Switch identity: open editor blanked (never refilled with the old message), draft gone.
        const editor = mk();
        drafts.bind(editor, 'commander-chat-edit-1', '原訊息');
        editor.value = '改到一半'; editor.listeners.input();
        drafts.verify('muse-6', 'tasks');
        expect(editor.value).toBe('');
        expect(reloaded.value).toBe('');
        expect(store.size).toBe(0);
    });

    test('#70 drafts: actual 401 on chat poll clears open input and stored draft (logout flow)', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        class El {
            constructor(tag) {
                this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
                this.className = ''; this._text = ''; this.hidden = false; this.open = false; this.value = '';
            }
            set textContent(value) { this._text = value; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...kids) { this.children.push(...kids); }
            prepend(kid) { this.children.unshift(kid); }
            replaceChildren(...kids) { this.children = kids; }
            setAttribute(k, v) { this.attrs[k] = v; }
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
            dispatch(type) { (this.listeners[type] || []).forEach(fn => fn()); }
            remove() {}
            findAll(tag, out = []) {
                if (this.tagName === tag) out.push(this);
                for (const c of this.children) if (c.findAll) c.findAll(tag, out);
                return out;
            }
        }
        const store = new Map();
        let pollFn = null;
        let expired = false;
        const fetch = async url => expired
            ? { ok: false, status: 401, json: async () => ({ success: false }) }
            : { ok: true, status: 200, json: async () => url.endsWith('/seat')
                ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                    commandsEnabled: false, history: [], staleQueued: 0 } }
                : url.includes('/commander/chat')
                    ? { success: true, holder: 'muse-5', me: 'hank', seq: 1, messages: [] }
                    : { success: true, commands: [] } };
        const sandbox = { document: { createElement: tag => new El(tag), visibilityState: 'visible', addEventListener() {} },
            window: { innerWidth: 390, confirm: () => true,
                setInterval: fn => { pollFn = fn; return 1; }, clearInterval: () => {} },
            sessionStorage: { getItem: k => store.get(k) ?? null,
                get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
                setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-linkify.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8'), sandbox);
        const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        await flush();
        const input = root.findAll('textarea').find(t => t.id === 'commander-chat-input');
        input.value = '登出前打的'; input.dispatch('input');
        expect(store.size).toBe(1);
        expired = true; // session expires; next poll hits the real 401 path
        pollFn();
        await flush();
        expect(input.value).toBe(''); // open input cleared
        expect(store.size).toBe(0); // stored draft cleared
    });

    test('#482 poll reuses unchanged message DOM; edited rebuilds; version reload respects input', async () => {
        const fs = require('fs'); const vm = require('vm');
        class El {
            constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
                this.className = ''; this._text = ''; this.hidden = false; this.value = ''; this.style = {}; }
            set textContent(v) { this._text = v; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...k) { this.children.push(...k); } prepend(k) { this.children.unshift(k); }
            replaceChildren(...k) { this.children = k; } setAttribute(k, v) { this.attrs[k] = v; }
            addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
            dispatch(t) { (this.listeners[t] || []).forEach(fn => fn()); } remove() {} focus() {}
            findAll(tag, out = []) { if (this.tagName === tag) out.push(this);
                for (const c of this.children) if (c.findAll) c.findAll(tag, out); return out; }
        }
        const store = new Map(); let pollFn = null; let reloads = 0; let appVersion = 'v1';
        let messages = [{ id: 1, seq: 1, author: 'hank', body: '附圖訊息', createdAt: EPOCH, edited: false,
            editedAt: null, versions: 1, seen: false, image: { type: 'image/png', size: 123 }, quote: null }];
        const fetch = async url => ({ ok: true, status: 200, json: async () => url.endsWith('/seat')
            ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null, commandsEnabled: false, history: [], staleQueued: 0 } }
            : url.includes('/commander/chat') ? { success: true, holder: 'muse-5', me: 'hank', appVersion, seq: messages[0].seq, messages }
            : url.includes('/commander/hourly') ? { success: true, holder: 'muse-5', me: 'hank', report: null }
            : { success: true, commands: [] } });
        const sandbox = { document: { createElement: t => new El(t), visibilityState: 'visible', addEventListener() {} },
            window: { innerWidth: 390, confirm: () => true, location: { reload: () => { reloads++; } },
                setInterval: fn => { pollFn = fn; return 1; }, clearInterval: () => {} },
            sessionStorage: { getItem: k => store.get(k) ?? null, get length() { return store.size; },
                key: i => [...store.keys()][i] ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
        const load = f => vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', f), 'utf8'), sandbox);
        load('hub-drafts.js'); load('hub-photo.js'); load('hub-linkify.js'); load('hub-commander.js');
        const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };
        const root = new El('div'); sandbox.window.HubCommander.mount(root); await flush();
        const img1 = root.findAll('img')[0]; expect(img1).toBeTruthy();
        pollFn(); await flush(); pollFn(); await flush();
        expect(root.findAll('img')[0]).toBe(img1); // unchanged: same element, no reload of image
        messages = [{ ...messages[0], seq: 2, body: '改過', edited: true, editedAt: EPOCH + 1, versions: 2 }];
        pollFn(); await flush();
        expect(root.findAll('img')[0]).not.toBe(img1); // edited: rebuilt
        expect(root.textContent).toContain('改過');
        const input = root.findAll('textarea').find(t => t.id === 'commander-chat-input');
        input.value = '打字中'; appVersion = 'v2'; pollFn(); await flush();
        expect(reloads).toBe(0); // unsent input: no reload, nothing lost
        expect(input.value).toBe('打字中');
        input.value = ''; pollFn(); await flush();
        expect(reloads).toBe(1); // idle stale page refreshes itself
    });

    test('#70 editing handover: chat 403 clears chat area only, board draft stays; 401 leaves no old message', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        class El {
            constructor(tag) {
                this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
                this.className = ''; this._text = ''; this.hidden = false; this.open = false; this.value = '';
            }
            set textContent(value) { this._text = value; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...kids) { this.children.push(...kids); }
            prepend(kid) { this.children.unshift(kid); }
            replaceChildren(...kids) { this.children = kids; }
            setAttribute(k, v) { this.attrs[k] = v; }
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
            dispatch(type) { (this.listeners[type] || []).forEach(fn => fn()); }
            remove() {}
            findAll(tag, out = []) {
                if (this.tagName === tag) out.push(this);
                for (const c of this.children) if (c.findAll) c.findAll(tag, out);
                return out;
            }
            byClass(cls, out = []) {
                if ((this.className || '').split(' ').includes(cls)) out.push(this);
                for (const c of this.children) if (c.byClass) c.byClass(cls, out);
                return out;
            }
        }
        async function scenario(lostStatus) {
            const store = new Map();
            let pollFn = null;
            let lost = false;
            const fetch = async url => (lost && url.includes('/commander/chat'))
                ? { ok: false, status: lostStatus, json: async () => ({ success: false }) }
                : { ok: true, status: 200, json: async () => url.endsWith('/seat')
                    ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                        commandsEnabled: false, history: [], staleQueued: 0 } }
                    : url.includes('/commander/chat')
                        ? { success: true, holder: 'muse-5', me: 'muse-5', seq: 1, messages: [
                            { id: 1, seq: 1, author: 'muse-5', body: '舊訊息全文', createdAt: EPOCH,
                                edited: false, editedAt: null, versions: 1, seen: false, seenBy: null, seenAt: null }] }
                        : { success: true, commands: [] } };
            const sandbox = { document: { createElement: tag => new El(tag), visibilityState: 'visible', addEventListener() {} },
                window: { innerWidth: 390, confirm: () => true,
                    setInterval: fn => { pollFn = fn; return 1; }, clearInterval: () => {} },
                sessionStorage: { getItem: k => store.get(k) ?? null,
                    get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
                    setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
                fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-linkify.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8'), sandbox);
            const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
            const root = new El('div');
            sandbox.window.HubCommander.mount(root);
            await flush();
            const drafts = sandbox.window.HubDrafts;
            drafts.verify('muse-5', 'tasks'); // board still readable for the same identity
            drafts.set('task-note-70', '看板草稿');
            const chatInput = root.findAll('textarea').find(t => t.id === 'commander-chat-input');
            chatInput.value = '對話草稿'; chatInput.dispatch('input');
            root.byClass('commander-chat-menubtn')[0].dispatch('click');
            root.findAll('button').find(b => b.textContent === '編輯').dispatch('click');
            const editor = root.findAll('textarea').find(t => t.id === 'commander-chat-edit-1');
            expect(editor.value).toBe('舊訊息全文');
            editor.value = '改到一半'; editor.dispatch('input');
            lost = true; // handover / session loss while editing; permission poll must still run
            pollFn();
            await flush();
            return { root, store, editor, chatInput, drafts };
        }
        // Chat 403, board still authorized: chat drafts/editor/loaded messages cleared at once,
        // board draft untouched.
        const a = await scenario(403);
        expect(a.editor.value).toBe('');
        expect(a.chatInput.value).toBe('');
        expect(a.root.textContent).not.toContain('舊訊息全文');
        expect(a.root.textContent).not.toContain('改到一半');
        expect(a.store.get('hub-draft:muse-5:task-note-70')).toBe('看板草稿');
        expect([...a.store.keys()].filter(k => k.includes(':commander-'))).toEqual([]);
        expect(a.drafts.get('task-note-70')).toBe('看板草稿');
        // 401 full clear: editor must not be refilled with the old message body.
        const b = await scenario(401);
        expect(b.editor.value).toBe('');
        expect(b.root.textContent).not.toContain('舊訊息全文');
        expect(b.store.size).toBe(0);
    });

    test('#70 stale chat response after 403 does not write messages back, board draft unaffected', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        class El {
            constructor(tag) {
                this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
                this.className = ''; this._text = ''; this.hidden = false; this.open = false; this.value = '';
            }
            set textContent(value) { this._text = value; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...kids) { this.children.push(...kids); }
            prepend(kid) { this.children.unshift(kid); }
            replaceChildren(...kids) { this.children = kids; }
            setAttribute(k, v) { this.attrs[k] = v; }
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
            dispatch(type) { (this.listeners[type] || []).forEach(fn => fn()); }
            remove() {}
            findAll(tag, out = []) {
                if (this.tagName === tag) out.push(this);
                for (const c of this.children) if (c.findAll) c.findAll(tag, out);
                return out;
            }
        }
        const store = new Map();
        let pollFn = null;
        let mode = 'ok'; // ok -> hang (old request in flight) -> lost (403)
        let releaseStale = null;
        const msg = body => ({ id: 1, seq: 1, author: 'muse-5', body, createdAt: EPOCH,
            edited: false, editedAt: null, versions: 1, seen: false, seenBy: null, seenAt: null });
        const fetch = async url => {
            if (url.includes('/commander/chat')) {
                if (mode === 'hang') return new Promise(resolve => { releaseStale = () => resolve(
                    { ok: true, status: 200, json: async () => ({ success: true, holder: 'muse-5',
                        me: 'muse-5', seq: 1, messages: [msg('晚到的舊訊息')] }) }); });
                if (mode === 'lost') return { ok: false, status: 403, json: async () => ({ success: false }) };
                return { ok: true, status: 200, json: async () => ({ success: true, holder: 'muse-5',
                    me: 'muse-5', seq: 1, messages: [msg('原訊息')] }) };
            }
            return { ok: true, status: 200, json: async () => url.endsWith('/seat')
                ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                    commandsEnabled: false, history: [], staleQueued: 0 } }
                : { success: true, commands: [] } };
        };
        const sandbox = { document: { createElement: tag => new El(tag), visibilityState: 'visible', addEventListener() {} },
            window: { innerWidth: 390, confirm: () => true,
                setInterval: fn => { pollFn = fn; return 1; }, clearInterval: () => {} },
            sessionStorage: { getItem: k => store.get(k) ?? null,
                get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
                setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-linkify.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8'), sandbox);
        const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        await flush();
        expect(root.textContent).toContain('原訊息');
        const drafts = sandbox.window.HubDrafts;
        drafts.verify('muse-5', 'tasks'); // board still authorized
        drafts.set('task-note-70', '看板草稿');
        mode = 'hang';
        pollFn(); // old poll goes out and hangs
        await flush();
        mode = 'lost';
        pollFn(); // newer poll 403s first: chat cleared, epoch bumped
        await flush();
        expect(root.textContent).not.toContain('原訊息');
        releaseStale(); // old 200 arrives after the loss
        await flush();
        expect(root.textContent).not.toContain('晚到的舊訊息'); // stale response dropped
        expect(root.textContent).toContain('這個身分看不到值班對話');
        expect(store.get('hub-draft:muse-5:task-note-70')).toBe('看板草稿'); // board unaffected
        expect(drafts.get('task-note-70')).toBe('看板草稿');
    });

    test('#70 board 401 first, stale chat 200 later: old messages do not come back', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        // Board 401 paths (list + attachment upload) must route through the unified
        // full clear, which notifies the chat area — not just wipe board drafts.
        const tasksSource = fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-tasks.js'), 'utf8');
        expect(tasksSource.match(/response\.status===401\) drafts\.clear\(\)/g)).toHaveLength(2);
        class El {
            constructor(tag) {
                this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
                this.className = ''; this._text = ''; this.hidden = false; this.open = false; this.value = '';
            }
            set textContent(value) { this._text = value; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...kids) { this.children.push(...kids); }
            prepend(kid) { this.children.unshift(kid); }
            replaceChildren(...kids) { this.children = kids; }
            setAttribute(k, v) { this.attrs[k] = v; }
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
            dispatch(type) { (this.listeners[type] || []).forEach(fn => fn()); }
            remove() {}
            findAll(tag, out = []) {
                if (this.tagName === tag) out.push(this);
                for (const c of this.children) if (c.findAll) c.findAll(tag, out);
                return out;
            }
        }
        const store = new Map();
        let pollFn = null;
        let mode = 'ok'; // ok -> hang (old chat request in flight)
        let releaseStale = null;
        const msg = body => ({ id: 1, seq: 1, author: 'muse-5', body, createdAt: EPOCH,
            edited: false, editedAt: null, versions: 1, seen: false, seenBy: null, seenAt: null });
        const fetch = async url => {
            if (url.includes('/commander/chat')) {
                if (mode === 'hang') return new Promise(resolve => { releaseStale = () => resolve(
                    { ok: true, status: 200, json: async () => ({ success: true, holder: 'muse-5',
                        me: 'muse-5', seq: 1, messages: [msg('晚到的舊訊息')] }) }); });
                return { ok: true, status: 200, json: async () => ({ success: true, holder: 'muse-5',
                    me: 'muse-5', seq: 1, messages: [msg('原訊息')] }) };
            }
            return { ok: true, status: 200, json: async () => url.endsWith('/seat')
                ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                    commandsEnabled: false, history: [], staleQueued: 0 } }
                : { success: true, commands: [] } };
        };
        const sandbox = { document: { createElement: tag => new El(tag), visibilityState: 'visible', addEventListener() {} },
            window: { innerWidth: 390, confirm: () => true,
                setInterval: fn => { pollFn = fn; return 1; }, clearInterval: () => {} },
            sessionStorage: { getItem: k => store.get(k) ?? null,
                get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
                setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-linkify.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8'), sandbox);
        const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        await flush();
        expect(root.textContent).toContain('原訊息');
        const drafts = sandbox.window.HubDrafts;
        drafts.verify('muse-5', 'tasks');
        drafts.set('task-note-70', '看板草稿');
        mode = 'hang';
        pollFn(); // old chat poll goes out and hangs
        await flush();
        drafts.clear(); // board 401 arrives first: unified full-page loss
        await flush();
        expect(root.textContent).not.toContain('原訊息'); // chat messages cleared at once
        expect(store.get('hub-draft:muse-5:task-note-70')).toBeUndefined(); // full clear
        releaseStale(); // old chat 200 arrives after the 401
        await flush();
        expect(root.textContent).not.toContain('晚到的舊訊息'); // stale response dropped
        expect(root.textContent).toContain('還沒有訊息');
    });

    test('#70 repeated mount/unmount does not pile up clear listeners or keep old messages', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        class El {
            constructor(tag) {
                this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
                this.className = ''; this._text = ''; this.hidden = false; this.open = false; this.value = '';
            }
            set textContent(value) { this._text = value; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...kids) { this.children.push(...kids); }
            prepend(kid) { this.children.unshift(kid); }
            replaceChildren(...kids) { this.children = kids; }
            setAttribute(k, v) { this.attrs[k] = v; }
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
            remove() {}
        }
        const store = new Map();
        const fetch = async url => ({ ok: true, status: 200, json: async () => url.endsWith('/seat')
            ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                commandsEnabled: false, history: [], staleQueued: 0 } }
            : url.includes('/commander/chat')
                ? { success: true, holder: 'muse-5', me: 'muse-5', seq: 1, messages: [
                    { id: 1, seq: 1, author: 'muse-5', body: '卸載後不該留的舊訊息', createdAt: EPOCH,
                        edited: false, editedAt: null, versions: 1, seen: false, seenBy: null, seenAt: null }] }
                : { success: true, commands: [] } });
        const sandbox = { document: { createElement: tag => new El(tag), visibilityState: 'visible',
                addEventListener() {}, removeEventListener() {} },
            window: { innerWidth: 390, confirm: () => true, setInterval: () => 1, clearInterval: () => {} },
            sessionStorage: { getItem: k => store.get(k) ?? null,
                get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
                setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-linkify.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8'), sandbox);
        const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
        const drafts = sandbox.window.HubDrafts;
        expect(drafts.clearListenerCount()).toBe(0);
        for (let i = 0; i < 5; i++) {
            const root = new El('div');
            const unmount = sandbox.window.HubCommander.mount(root);
            await flush();
            expect(root.textContent).toContain('卸載後不該留的舊訊息');
            expect(drafts.clearListenerCount()).toBe(1); // one live mount, one listener
            unmount();
            expect(drafts.clearListenerCount()).toBe(0); // listener released on unmount
            expect(root.textContent).not.toContain('卸載後不該留的舊訊息'); // messages dropped
        }
        // Loss after unmounts: nothing stale is notified or retained.
        const root = new El('div');
        const unmount = sandbox.window.HubCommander.mount(root);
        await flush();
        drafts.clear(); // full-page loss while mounted
        await flush();
        expect(root.textContent).not.toContain('卸載後不該留的舊訊息');
        unmount();
        expect(drafts.clearListenerCount()).toBe(0);
        expect(root.textContent).not.toContain('卸載後不該留的舊訊息');
    });

    test('#70 chat shows stable ID, copies quote, draft survives a refresh (remount)', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        class El {
            constructor(tag) {
                this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
                this.className = ''; this._text = ''; this.hidden = false; this.open = false; this.value = '';
            }
            set textContent(value) { this._text = value; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...kids) { this.children.push(...kids); }
            prepend(kid) { this.children.unshift(kid); }
            replaceChildren(...kids) { this.children = kids; }
            setAttribute(k, v) { this.attrs[k] = v; }
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
            dispatch(type) { (this.listeners[type] || []).forEach(fn => fn()); }
            remove() {}
            findAll(tag, out = []) {
                if (this.tagName === tag) out.push(this);
                for (const c of this.children) if (c.findAll) c.findAll(tag, out);
                return out;
            }
        }
        El.prototype.byClass = function (cls, out = []) {
            if ((this.className || '').split(' ').includes(cls)) out.push(this);
            for (const c of this.children) if (c.byClass) c.byClass(cls, out);
            return out;
        };
        const store = new Map();
        const copied = [];
        const fetch = async url => ({
            ok: true,
            json: async () => url.endsWith('/seat')
                ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                    commandsEnabled: false, history: [], staleQueued: 0 } }
                : url.includes('/commander/chat')
                    ? { success: true, holder: 'muse-5', me: 'hank', seq: 11, messages: [
                        { id: 11, seq: 11, author: 'hank', body: '這則要引用', createdAt: EPOCH,
                            edited: false, editedAt: null, versions: 1, seen: false, seenBy: null, seenAt: null }] }
                    : { success: true, commands: [] },
        });
        const sandbox = { document: { createElement: tag => new El(tag),
                createTextNode: text => { const e = new El('#text'); e._text = text; return e; },
                visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
            window: { innerWidth: 390, confirm: () => true, setInterval: () => 1, clearInterval: () => {} },
            navigator: { clipboard: { writeText: async text => copied.push(text) } },
            sessionStorage: { getItem: k => store.get(k) ?? null,
                get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
                setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
        const draftsSource = fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8');
        vm.runInNewContext(draftsSource, sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        const source = fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8');
        vm.runInNewContext(source, sandbox);
        const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        await flush();
        // 看板卡 1354: no id pill above the bubble; id lives in the message menu.
        expect(root.byClass('commander-chat-id')).toHaveLength(0);
        const menuBtn = root.byClass('commander-chat-menubtn')[0];
        expect(menuBtn).toBeTruthy();
        menuBtn.dispatch('click');
        const idBtn = root.findAll('button').find(b => b.textContent === '複製編號引用');
        expect(idBtn).toBeTruthy();
        idBtn.dispatch('click');
        await flush();
        expect(copied).toEqual(['📌 中樞訊息 #11: 這則要引用']);
        expect(root.textContent).toContain('已複製引用');
        // Type a draft, then simulate a full refresh by remounting from scratch.
        const input = root.findAll('textarea').find(t => t.id === 'commander-chat-input');
        expect(input).toBeTruthy();
        input.value = '打到一半還沒送';
        input.dispatch('input');
        const root2 = new El('div');
        sandbox.window.HubCommander.mount(root2);
        await flush();
        const restored = root2.findAll('textarea').find(t => t.id === 'commander-chat-input');
        expect(restored.value).toBe('打到一半還沒送'); // refresh must not clear typing
    });

    test('chat box renders message text as plain text, never HTML', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        class El {
            constructor(tag) {
                this.tagName = tag; this.children = []; this.listeners = {};
                this.className = ''; this._text = ''; this.hidden = false; this.open = false; this.value = '';
            }
            set textContent(value) { this._text = value; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...kids) { this.children.push(...kids); }
            prepend(kid) { this.children.unshift(kid); }
            replaceChildren(...kids) { this.children = kids; }
            setAttribute() {}
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
            dispatch(type) { (this.listeners[type] || []).forEach(fn => fn()); }
            remove() {}
            findAll(tag, out = []) {
                if (this.tagName === tag) out.push(this);
                for (const c of this.children) c.findAll(tag, out);
                return out;
            }
        }
        const payload = '<img src=x onerror=alert(1)>';
        const fetch = async url => ({
            ok: true,
            json: async () => url.endsWith('/seat')
                ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                    commandsEnabled: false, history: [], staleQueued: 0 } }
                : url.includes('/commander/chat')
                    ? { success: true, holder: 'muse-5', me: 'hank', seq: 1, messages: [
                        { id: 1, seq: 1, author: 'hank', body: payload, createdAt: EPOCH,
                            edited: true, editedAt: EPOCH, versions: 2, seen: true, seenBy: 'muse-5', seenAt: EPOCH }] }
                    : { success: true, commands: [] },
        });
        const sandbox = { document: { createElement: tag => new El(tag), visibilityState: 'visible', addEventListener() {} },
            window: { innerWidth: 390, confirm: () => true, setInterval: () => 1, clearInterval: () => {} },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
        const draftsSource = fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8');
        vm.runInNewContext(draftsSource, sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        const source = fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8');
        vm.runInNewContext(source, sandbox);
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        for (let i = 0; i < 8; i++) await new Promise(setImmediate);
        expect(root.findAll('img')).toHaveLength(0); // payload stayed text
        expect(root.textContent).toContain(payload);
        expect(root.textContent).toContain('已編輯');
        expect(root.textContent).toContain('已讀');
        expect(root.textContent).toContain('值班總指揮');
    });

    test('#83 task refs: context formats clickable, plain # numbers not misjudged', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        class El {
            constructor(tag) {
                this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
                this.className = ''; this._text = ''; this.hidden = false; this.open = false; this.value = '';
            }
            set textContent(value) { this._text = value; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...kids) { this.children.push(...kids); }
            prepend(kid) { this.children.unshift(kid); }
            replaceChildren(...kids) { this.children = kids; }
            setAttribute(k, v) { this.attrs[k] = v; }
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
            dispatch(type) { (this.listeners[type] || []).forEach(fn => fn()); }
            remove() {}
            findAll(tag, out = []) {
                if (this.tagName === tag) out.push(this);
                for (const c of this.children) if (c.findAll) c.findAll(tag, out);
                return out;
            }
        }
        const body = '【回報 看板 #86】完成，任務卡 #83 開工，#93「貼圖」改派；' +
            '中樞訊息 #62、PR #5697、用量剩 11%、看板 #83 留言 #12、Hank #62：「原文」都不算。';
        const fetch = async url => ({ ok: true, status: 200, json: async () => url.endsWith('/seat')
            ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                commandsEnabled: false, history: [], staleQueued: 0 } }
            : url.includes('/commander/chat')
                ? { success: true, holder: 'muse-5', me: 'hank', seq: 1, messages: [
                    { id: 62, seq: 1, author: 'muse-5', body, createdAt: EPOCH,
                        edited: false, editedAt: null, versions: 1, seen: false, seenBy: null, seenAt: null }] }
                : { success: true, commands: [] } });
        const sandbox = { document: { createElement: tag => new El(tag), visibilityState: 'visible', addEventListener() {} },
            window: { innerWidth: 390, confirm: () => true, setInterval: () => 1, clearInterval: () => {} },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-linkify.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8'), sandbox);
        expect(sandbox.window.HubCommander.taskRefs(body).map(r => r.id)).toEqual([86, 83, 93, 83]);
        // Bare #N is clickable; non-task contexts are not.
        const refsOf = s => sandbox.window.HubCommander.taskRefs(s).map(r => r.id);
        expect(refsOf('#83 開工了')).toEqual([83]);
        expect(refsOf('#83、#84')).toEqual([83, 84]);
        expect(refsOf('（#83）')).toEqual([83]);
        expect(refsOf('看板 #83、#84')).toEqual([83, 84]);
        expect(refsOf('Hank #62')).toEqual([]);
        expect(refsOf('Hank #62「原文」')).toEqual([]);
        expect(refsOf('PR #5708')).toEqual([]);
        expect(refsOf('訊息 #72')).toEqual([]);
        expect(refsOf('中樞訊息 #72')).toEqual([]);
        expect(refsOf('留言 #12')).toEqual([]);
        expect(refsOf('cw#61')).toEqual([]);
        expect(refsOf('cw #61')).toEqual([]);
        expect(refsOf('用量剩 83%')).toEqual([]);
        expect(refsOf('#83%')).toEqual([]);
        expect(refsOf('#83.5')).toEqual([]);
        // Guard must not block prefixed refs after a keyword.
        expect(refsOf('Hank 看板 #83 說要改')).toEqual([83]);
        expect(refsOf('訊息 看板 #83 提到')).toEqual([83]);
        expect(refsOf('PR 看板 #83 已開')).toEqual([83]);
        expect(refsOf('留言 看板 #83 補充')).toEqual([83]);
        const opened = [];
        sandbox.window.HubTasks = { openTask: id => opened.push(id), isTaskOpen: () => false };
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        for (let i = 0; i < 8; i++) await new Promise(setImmediate);
        const refs = root.findAll('button').filter(b => b.className === 'commander-task-ref');
        expect(refs.map(b => b.textContent)).toEqual(['看板 #86', '任務卡 #83', '#93', '看板 #83']);
        expect(root.textContent).toContain(body); // full text preserved around buttons
        refs[1].dispatch('click');
        expect(opened).toEqual([83]);
        // Read-only popup wiring lives in hub-tasks: backdrop close + no write controls.
        const tasksSource = fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-tasks.js'), 'utf8');
        expect(tasksSource).toContain('showDetail(id,target,true)');
        expect(tasksSource).toContain('e.target===dialog');
        expect(tasksSource).toContain('task-detail-meta');
        // Loss path empties the dialog instead of leaving task details in hidden DOM.
        expect(tasksSource).toContain('dialog.replaceChildren()');
        expect(tasksSource).toContain('window.HubTasks.closeTask=closeTask');
    });

    test('#129 scroll kept on refresh, 訊息 label vs task ref, resizable chat box', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        class El {
            constructor(tag) {
                this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
                this.className = ''; this._text = ''; this.hidden = false; this.open = false;
                this.value = ''; this.style = {}; this.scrollTop = 0;
                this.scrollHeight = 1000; this.clientHeight = 300; this.clientWidth = 600;
            }
            set textContent(value) { this._text = value; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...kids) { this.children.push(...kids); }
            prepend(kid) { this.children.unshift(kid); }
            replaceChildren(...kids) { this.children = kids; }
            setAttribute(k, v) { this.attrs[k] = v; }
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
            dispatch(type, event) { (this.listeners[type] || []).forEach(fn => fn(event || {})); }
            remove() {}
            findAll(tag, out = []) {
                if (this.tagName === tag) out.push(this);
                for (const c of this.children) if (c.findAll) c.findAll(tag, out);
                return out;
            }
            byClass(cls, out = []) {
                if (this.className === cls) out.push(this);
                for (const c of this.children) if (c.byClass) c.byClass(cls, out);
                return out;
            }
        }
        const msg = (id, body) => ({ id, seq: id, author: 'muse-5', body, createdAt: EPOCH,
            edited: false, editedAt: null, versions: 1, seen: false, seenBy: null, seenAt: null });
        let messages = [msg(100, '任務 #100 在這裡'), msg(101, '第二則')];
        let pollFn = null;
        const fetch = async url => ({ ok: true, status: 200, json: async () => url.endsWith('/seat')
            ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                commandsEnabled: false, history: [], staleQueued: 0 } }
            : url.includes('/commander/chat')
                ? { success: true, holder: 'muse-5', me: 'hank',
                    seq: messages.length ? messages[messages.length - 1].id : 0, messages }
                : { success: true, commands: [] } });
        const store = new Map();
        const local = new Map();
        const docListeners = {};
        const sandbox = { document: { createElement: tag => new El(tag), visibilityState: 'visible',
                addEventListener: (t, fn) => { (docListeners[t] ||= []).push(fn); },
                removeEventListener: (t, fn) => {
                    docListeners[t] = (docListeners[t] || []).filter(f => f !== fn); } },
            window: { innerWidth: 390, innerHeight: 800, confirm: () => true,
                setInterval: fn => { pollFn = fn; return 1; }, clearInterval: () => {},
                localStorage: { getItem: k => local.get(k) ?? null,
                    setItem: (k, v) => local.set(k, v), removeItem: k => local.delete(k) } },
            sessionStorage: { getItem: k => store.get(k) ?? null,
                get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
                setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-linkify.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8'), sandbox);
        const opened = [];
        sandbox.window.HubTasks = { openTask: id => opened.push(id), isTaskOpen: () => false };
        const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
        const root = new El('div');
        const dispose1 = sandbox.window.HubCommander.mount(root);
        await flush();
        const list = root.byClass('commander-chat-list')[0];
        const newBtn = root.byClass('commander-chat-new')[0];
        // Message label is distinguishable; body task #100 is still a task ref.
        expect(root.byClass('commander-chat-id')).toHaveLength(0); // 看板卡 1354: no id pill
        const refs = root.byClass('commander-task-ref');
        expect(refs.map(b => b.textContent)).toEqual(['任務 #100']);
        refs[0].dispatch('click');
        expect(opened).toEqual([100]);
        // Scrolled up + draft typed: a poll with a new message keeps both.
        const input = root.findAll('textarea').find(t => t.id === 'commander-chat-input');
        input.value = '草稿不要吃掉'; input.dispatch('input');
        list.scrollTop = 200;
        messages = [...messages, msg(102, '新訊息來了')];
        pollFn(); await flush();
        expect(list.scrollTop).toBe(200);
        expect(newBtn.hidden).toBe(false);
        expect(input.value).toBe('草稿不要吃掉');
        // Clicking the pill is what goes to the bottom.
        list.scrollHeight = 1100;
        newBtn.dispatch('click');
        expect(list.scrollTop).toBe(1100);
        expect(newBtn.hidden).toBe(true);
        // Near the bottom, the next message auto-scrolls.
        list.scrollTop = 780; // 1100-780-300 = 20 <= 80
        messages = [...messages, msg(103, '又一則')];
        pollFn(); await flush();
        expect(list.scrollTop).toBe(1100);
        expect(newBtn.hidden).toBe(true);
        // Resize: drag handle down 120px from the 300px fake height.
        list.scrollTop = 250;
        const handle = root.byClass('commander-chat-resize')[0];
        handle.dispatch('pointerdown', { button: 0, clientX: 100, clientY: 500, target: handle, preventDefault() {} });
        (docListeners.pointermove || []).forEach(fn => fn({ clientX: 100, clientY: 620 }));
        (docListeners.pointerup || []).forEach(fn => fn({}));
        expect(list.style.height).toBe('420px');
        expect(list.scrollTop).toBe(250); // resize does not reset scroll
        expect(input.value).toBe('草稿不要吃掉');
        expect(JSON.parse(local.get('hub-commander-chat-size'))).toEqual({ h: 420, w: null });
        // Remount (background page redraw, Hank #309 / board #445) restores
        // the remembered size AND the scrolled-up reading position instead
        // of throwing the reader back to the latest message; a message
        // that arrived while unmounted only flags the new-message pill.
        list.scrollTop = 200; list.dispatch('scroll');
        dispose1();
        messages = [...messages, msg(104, '重掛期間的新訊息')];
        const root2 = new El('div');
        const dispose2 = sandbox.window.HubCommander.mount(root2);
        await flush();
        const list2 = root2.byClass('commander-chat-list')[0];
        expect(list2.style.height).toBe('420px');
        expect(list2.scrollTop).toBe(200);
        expect(root2.byClass('commander-chat-new')[0].hidden).toBe(false);
        root2.byClass('commander-chat-new')[0].dispatch('click');
        expect(list2.scrollTop).toBe(list2.scrollHeight);
        // A reader who was at the bottom still follows on remount.
        list2.dispatch('scroll');
        dispose2();
        const root3 = new El('div');
        sandbox.window.HubCommander.mount(root3);
        await flush();
        const list3 = root3.byClass('commander-chat-list')[0];
        expect(list3.scrollTop).toBe(list3.scrollHeight);
        expect(root3.byClass('commander-chat-new')[0].hidden).toBe(true);
        // Reset button clears back to default and forgets the size.
        root2.byClass('commander-chat-reset-size')[0].dispatch('click');
        expect(root2.byClass('commander-chat-list')[0].style.height).toBe('');
        expect(local.has('hub-commander-chat-size')).toBe(false);
        // Corner drag resizes width too, clamped to the section width.
        const handle2 = root2.byClass('commander-chat-resize')[0];
        const corner = root2.byClass('commander-chat-resize-corner')[0];
        handle2.dispatch('pointerdown', { button: 0, clientX: 500, clientY: 500, target: corner, preventDefault() {} });
        (docListeners.pointermove || []).forEach(fn => fn({ clientX: 100, clientY: 500 }));
        (docListeners.pointerup || []).forEach(fn => fn({}));
        const box2 = root2.byClass('commander-chat')[0];
        expect(box2.style.width).toBe('260px'); // 600-400 clamped at min 260
    });

    test('#83 task popup open: 401/403 loss still clears old messages, draft and popup', async () => {
        const fs = require('fs');
        const path = require('path');
        const vm = require('vm');
        class El {
            constructor(tag) {
                this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
                this.className = ''; this._text = ''; this.hidden = false; this.open = false; this.value = '';
            }
            set textContent(value) { this._text = value; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...kids) { this.children.push(...kids); }
            prepend(kid) { this.children.unshift(kid); }
            replaceChildren(...kids) { this.children = kids; }
            setAttribute(k, v) { this.attrs[k] = v; }
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
            dispatch(type) { (this.listeners[type] || []).forEach(fn => fn()); }
            remove() {}
            findAll(tag, out = []) {
                if (this.tagName === tag) out.push(this);
                for (const c of this.children) if (c.findAll) c.findAll(tag, out);
                return out;
            }
        }
        async function scenario(lostStatus) {
            const store = new Map();
            let pollFn = null;
            let lost = false;
            const fetch = async url => (lost && url.includes('/commander/chat'))
                ? { ok: false, status: lostStatus, json: async () => ({ success: false }) }
                : { ok: true, status: 200, json: async () => url.endsWith('/seat')
                    ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                        commandsEnabled: false, history: [], staleQueued: 0 } }
                    : url.includes('/commander/chat')
                        ? { success: true, holder: 'muse-5', me: 'muse-5', seq: 1, messages: [
                            { id: 1, seq: 1, author: 'muse-5', body: '看板 #83 舊訊息全文', createdAt: EPOCH,
                                edited: false, editedAt: null, versions: 1, seen: false, seenBy: null, seenAt: null }] }
                        : { success: true, commands: [] } };
            const sandbox = { document: { createElement: tag => new El(tag), visibilityState: 'visible', addEventListener() {} },
                window: { innerWidth: 390, confirm: () => true,
                    setInterval: fn => { pollFn = fn; return 1; }, clearInterval: () => {} },
                sessionStorage: { getItem: k => store.get(k) ?? null,
                    get length() { return store.size; }, key: i => [...store.keys()][i] ?? null,
                    setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
                fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-linkify.js'), 'utf8'), sandbox);
            vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8'), sandbox);
            // Task popup opens after messages render: normal polls must not rebuild,
            // but loss must force-clear.
            let taskOpen = false;
            let closeCalls = 0;
            sandbox.window.HubTasks = { openTask: () => {}, isTaskOpen: () => taskOpen,
                closeTask: () => { closeCalls++; taskOpen = false; } };
            const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
            const root = new El('div');
            sandbox.window.HubCommander.mount(root);
            await flush();
            const drafts = sandbox.window.HubDrafts;
            drafts.verify('muse-5', 'tasks');
            drafts.set('task-note-83', '看板草稿');
            const chatInput = root.findAll('textarea').find(t => t.id === 'commander-chat-input');
            chatInput.value = '對話草稿'; chatInput.dispatch('input');
            expect(root.textContent).toContain('舊訊息全文');
            taskOpen = true; // reader opened the task popup from the reference
            lost = true;
            pollFn();
            await flush();
            return { root, store, chatInput, closeCalls: () => closeCalls, taskOpen: () => taskOpen };
        }
        // 403 chat loss with popup open: old message gone from DOM, popup closed,
        // chat draft cleared, board draft (still authorized) untouched.
        const a = await scenario(403);
        expect(a.closeCalls()).toBeGreaterThan(0);
        expect(a.taskOpen()).toBe(false);
        expect(a.root.textContent).not.toContain('舊訊息全文');
        expect(a.chatInput.value).toBe('');
        expect(a.store.get('hub-draft:muse-5:task-note-83')).toBe('看板草稿');
        expect([...a.store.keys()].filter(k => k.includes(':commander-'))).toEqual([]);
        // 401 full loss with popup open: everything cleared, nothing restored.
        const b = await scenario(401);
        expect(b.closeCalls()).toBeGreaterThan(0);
        expect(b.taskOpen()).toBe(false);
        expect(b.root.textContent).not.toContain('舊訊息全文');
        expect(b.chatInput.value).toBe('');
        expect(b.store.size).toBe(0);
    });
});

describe('#103 COMMANDER_SHAPE detail', () => {
    test('extra fields, missing fields, wrong types and long text name the field', async () => {
        const { client } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        await enable(client).expect(200);
        const extra = await sendCmd(client, 'muse-5', 'muse.send', { to: 'muse-1', text: 'hi', bogus: 1 }).expect(400);
        expect(extra.body.error).toBe('COMMANDER_SHAPE');
        expect(extra.body.detail).toMatchObject({ reason: 'extra_fields', extraFields: ['bogus'],
            allowedFields: ['to', 'text'] });
        const missing = await sendCmd(client, 'muse-5', 'muse.send', { text: 'hi' }).expect(400);
        expect(missing.body.detail).toMatchObject({ field: 'to', reason: 'missing_field' });
        const wrongType = await sendCmd(client, 'muse-5', 'muse.send', { to: 'muse-1', text: 42 }).expect(400);
        expect(wrongType.body.detail).toMatchObject({ field: 'text', reason: 'wrong_type', actualType: 'number' });
        const long = await sendCmd(client, 'muse-5', 'muse.send', { to: 'muse-1', text: '字'.repeat(2001) }).expect(400);
        expect(long.body.detail).toMatchObject({ field: 'text', reason: 'text_too_long', length: 2001, maxLength: 2000 });
        const control = await sendCmd(client, 'muse-5', 'muse.send', { to: 'muse-1', text: 'ab\u0001cd' }).expect(400);
        expect(control.body.detail).toMatchObject({ field: 'text', reason: 'control_character', position: 2, category: 'U+0001' });
        expect(JSON.stringify(control.body)).not.toContain('abcd');
        const verb = await client.post(API + '/commands').set(auth('muse-5'))
            .send({ verb: 'muse.explode', args: {} }).expect(400);
        expect(verb.body.detail).toMatchObject({ field: 'verb', reason: 'invalid_value' });
        expect(verb.body.detail.allowedValues).toContain('muse.send');
        expect(verb.body.detail.example).toEqual({ verb: 'muse.send', args: { to: 'muse-1', text: '…' } });
    });
});

describe('指令格式錯：一次講清楚允許的欄位和完整範例（12/28 急件 6578）', () => {
    const shapeOf = (verb, args) => {
        try { commander.validateCommand({ verb, args }); } catch (error) { return error; }
        return null;
    };
    test('escalate 多帶 card、review.add 少欄位：回應直接列必填、選填和範例，而且沒有送出', async () => {
        const { client } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        await enable(client).expect(200);
        const extra = await sendCmd(client, 'muse-5', 'escalate', { text: 'hi', card: 9 }).expect(400);
        expect(extra.body.error).toBe('COMMANDER_SHAPE');
        expect(extra.body.detail).toMatchObject({ reason: 'extra_fields', extraFields: ['card'], allowedFields: ['text'],
            format: { verb: 'escalate', requiredFields: ['text'], optionalFields: [], example: { verb: 'escalate' } } });
        expect(extra.body.detail.format.hint).toContain('沒有送出');
        const row = await sendCmd(client, 'muse-5', 'review.add', { symptom: 'x' }).expect(400);
        expect(row.body.detail).toMatchObject({ field: 'cause', reason: 'missing_field',
            format: { requiredFields: ['symptom', 'cause', 'fix', 'check'], optionalFields: ['status', 'card'] } });
        const list = await client.get(API + '/commands?mine=1').set(auth('muse-5')).expect(200);
        expect(list.body.commands).toHaveLength(0);
    });
    test('忘了格式用讀的：一次看到全部，照抄就能送；退回那次寫明要改哪裡（12/29）', async () => {
        const { client } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        await enable(client).expect(200);
        const { formats } = (await client.get(API + '/commands/formats').set(auth('muse-5')).expect(200)).body;
        expect(formats.map(one => one.verb).sort()).toEqual(Object.keys(commander.VERBS).sort());
        for (const one of formats) {
            expect(commander.validateCommand(one.example).verb).toBe(one.verb);
            for (const [field, max] of Object.entries(one.maxLength || {})) {
                expect(shapeOf(one.verb, { ...one.example.args, [field]: '字'.repeat(max) })).toBeNull();
                expect(shapeOf(one.verb, { ...one.example.args, [field]: '字'.repeat(max + 1) }).detail).toMatchObject({ field, maxLength: max, fix: expect.stringContaining('縮短 1 字') });
            }
        }
        const say = async body => (await client.post(API + '/commands').set(auth('muse-5')).send(body).expect(400)).body.detail;
        expect((await say({})).formats).toHaveLength(formats.length);
        expect((await say({ verb: '__probe__' })).fix).toContain('/commands/formats');
        expect((await say({ verb: 'escalate', args: { text: 'hi', card: 9 } })).fix).toBe('拿掉 card：escalate 的 args 只收 text');
        expect((await say({ verb: 'escalate', args: {} })).fix).toBe('args 少了 text。escalate 必填：text');
        expect(await say({ verb: 'escalate', text: 'hi', bogus: 1 })).toMatchObject({ fix: expect.stringContaining('放進 args'), format: { verb: 'escalate' } });
    });
    test('只有一種意思的寫法直接收；認不出來的照樣退，附照抄就能送的一份和這次送了哪些欄位名（12/30）', async () => {
        const { client } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        await enable(client).expect(200);
        const post = body => client.post(API + '/commands').set(auth('muse-5')).send(body), want = { to: 'muse-1', text: '看板 #7：進度' };
        for (const body of [
            { command: { verb: 'muse.send', args: want } }, { command: 'muse.send', args: want }, { verb: 'muse.send', ...want },
            { verb: 'muse.send', card: 7, ...want }, { verb: 'muse.send', args: JSON.stringify(want) },
            { verb: 'muse.send', args: { target: 'muse-1', text: want.text } }, { verb: 'muse.send', args: { ...want, who: 'muse-1' } },
        ]) {
            const made = await post(body).expect(201);
            expect(made.body.command).toMatchObject({ verb: 'muse.send', args: want });
        }
        expect((await post({ verb: 'muse.status', args: { muse: 'muse-1' } }).expect(201)).body.command.args).toEqual({ to: 'muse-1' });
        const refused = async body => (await post(body).expect(400)).body.detail;
        // Two different people, a guess at the verb, and an empty body are not guessed at.
        expect(await refused({ verb: 'muse.send', args: { ...want, who: 'muse-2' } })).toMatchObject({ reason: 'extra_fields', extraFields: ['who'] });
        expect(await refused({ to: 'muse-1', text: 'hi' })).toMatchObject({ reason: 'extra_fields', sent: { body: ['to', 'text'] } });
        expect(await refused({ command: { verb: 'constructor' } })).toMatchObject({ field: 'verb', sent: { body: ['command'] } });
        const empty = await refused({}), bare = await refused({ verb: 'muse.send', args: { text: '不能留下的內容' } });
        expect(empty).toMatchObject({ reason: 'missing_field', field: 'verb', sent: { body: [] } });
        expect(bare).toMatchObject({ reason: 'missing_field', field: 'to', sent: { body: ['verb', 'args'], args: ['text'] } });
        expect(JSON.stringify(bare)).not.toContain('不能留下的內容');
        for (const detail of [empty, bare]) {
            expect(Object.keys(detail)[0]).toBe('writeLikeThis');
            expect(commander.validateCommand(detail.writeLikeThis).verb).toBe('muse.send');
        }
    });
    test('席位頁帶著每一種指令的寫法，每一行照抄都過得了檢查（12/30）', async () => {
        const { client } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        const { commandFormats } = (await client.get(API + '/seat').set(auth('muse-5')).expect(200)).body.seat;
        expect(Object.keys(commandFormats.lines).sort()).toEqual(Object.keys(commander.VERBS).sort());
        for (const [verb, line] of Object.entries(commandFormats.lines)) expect(commander.validateCommand(JSON.parse(line)).verb).toBe(verb);
        expect(commandFormats.how).toContain('/commands');
    });
    test('card 放在 args 裡面或外面都收：意思一樣', async () => {
        const { client } = await setup();
        await seatTo(client, 'admin', 'muse-5').expect(200);
        await enable(client).expect(200);
        const row = { symptom: 'a', cause: 'b', fix: 'c', check: 'd' };
        const outside = await client.post(API + '/commands').set(auth('muse-5')).send({ verb: 'review.add', card: 7, args: row }).expect(201);
        expect(outside.body.command.args).toEqual({ ...row, card: 7 });
        const inside = await client.post(API + '/commands').set(auth('muse-5')).send({ verb: 'muse.send', args: { to: 'muse-1', text: 'hi', reason: '停了' } }).expect(201);
        expect(inside.body.command.args).toEqual({ to: 'muse-1', text: 'hi' });
        await client.post(API + '/commands').set(auth('muse-5')).send({ verb: 'escalate', card: 7, args: { text: 'hi' } }).expect(400);
    });
    test('每個指令都有說明；範例照抄就過得了檢查，必填少一格就被擋', () => {
        for (const verb of Object.keys(commander.VERBS)) {
            const { format } = shapeOf(verb, { bogus: 1 }).detail;
            expect(format.example.verb).toBe(verb);
            const { args } = commander.validateCommand(format.example);
            for (const field of format.requiredFields) {
                const { [field]: _gone, ...rest } = format.example.args;
                expect(shapeOf(verb, rest).code).toBe('COMMANDER_SHAPE');
            }
            const allowed = shapeOf(verb, { ...format.example.args, bogus: 1 }).detail.allowedFields;
            expect([...format.requiredFields, ...format.optionalFields].sort()).toEqual([...allowed].sort());
            expect(args).toBeTruthy();
        }
    });
    test('範例是編的：沒有真的卡號、網址、附件；回應不把送來的內容抄回去', () => {
        for (const verb of Object.keys(commander.VERBS)) {
            const error = shapeOf(verb, { bogus: '送來的私人內容' });
            expect(JSON.stringify(error.detail)).not.toContain('送來的私人內容');
            const shown = JSON.stringify(error.detail.format.example);
            expect(shown).not.toMatch(/#\d{2,}|attachments|@|"card":(?!1[,}])|https?:\/\/(?!example\.com)/);
        }
    });
});

describe('在職總指揮每小時任務回報 (Hank #256, 看板 #315)', () => {
    const fs = require('fs');
    const path = require('path');
    const vm = require('vm');
    class El {
        constructor(tag) {
            this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
            this.className = ''; this._text = ''; this.hidden = false; this.open = false;
        }
        set textContent(value) { this._text = value; this.children = []; }
        get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
        append(...kids) { this.children.push(...kids); }
        prepend(kid) { this.children.unshift(kid); }
        replaceChildren(...kids) { this.children = kids; }
        setAttribute(name, value) { this.attrs[name] = value; }
        getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
        dispatch(type) { (this.listeners[type] || []).forEach(fn => fn()); }
        remove() {}
        find(cls) {
            if (this.className.split(' ').includes(cls)) return this;
            for (const kid of this.children) { const hit = kid.find && kid.find(cls); if (hit) return hit; }
            return null;
        }
        tags() { return [this.tagName, ...this.children.flatMap(c => c.tags())]; }
    }
    function load(messages, opts = {}) {
        const fetched = [];
        const fetch = async url => { fetched.push(url);
            if (url.includes('/commander/hourly')) {
                if (opts.hourlyStatus) return { ok: false, status: opts.hourlyStatus,
                    json: async () => ({ success: false, error: 'COMMANDER_FORBIDDEN' }) };
                const reports = messages.filter(m => m.body.trim().startsWith('【每小時回報】'));
                return { ok: true, status: 200, json: async () => ({ success: true, holder: 'muse-5',
                    report: reports.length ? reports[reports.length - 1] : null }) };
            }
            return ({
            ok: true,
            json: async () => url.includes('/commander/chat')
                ? { success: true, holder: 'muse-5', me: 'hank', seq: 99, messages }
                : url.endsWith('/seat')
                    ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null,
                        commandsEnabled: true, history: [], staleQueued: 0 } }
                    : { success: true, commands: [] },
        }); };
        const sandbox = { document: { createElement: tag => new El(tag), visibilityState: 'visible',
                addEventListener() {}, removeEventListener() {} },
            window: { innerWidth: 390, confirm: () => true, setInterval: () => 1, clearInterval: () => {} },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', 'hub-linkify.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8'), sandbox);
        return { sandbox, fetched };
    }
    const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
    const report = (id, at, body) => ({ id, author: 'muse-5', body, createdAt: at, seq: id });

    test('latest report wins, two sections in order, no ops summary anywhere', async () => {
        const now = Date.now();
        const messages = [
            report(1, now - 2 * 60 * 60 * 1000,
                '【每小時回報】舊的\nHank 交代事項：\n- 舊事項\n要問 Hank：無'),
            report(2, now - 5 * 60 * 1000,
                '【每小時回報】2026-12-19 21:00｜在職總指揮：muse-5\n' +
                'Hank 交代事項：\n- 事項一已送驗收。\n- 事項二進行中。\n' +
                '要問 Hank：\n- 方案 A／B 請選一。'),
            report(3, now - 60 * 1000, '一般訊息，不是回報'),
        ];
        const { sandbox, fetched } = load(messages);
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        await flush();
        const hourly = root.find('commander-hourly');
        expect(hourly).toBeTruthy();
        expect(hourly.textContent).toContain('每小時回報');
        expect(hourly.textContent).toContain('在職總指揮：muse-5');
        expect(hourly.textContent).toContain('事項一已送驗收');
        // #929: the report block shows its character count against the 500 cap.
        expect(hourly.textContent).toContain('字數 ' + [...messages[1].body].length + '/500');
        expect(hourly.textContent).not.toContain('舊事項');
        expect(hourly.textContent.indexOf('Hank 交代事項'))
            .toBeLessThan(hourly.textContent.indexOf('要問 Hank'));
        expect(hourly.textContent).not.toContain('已超過 1 小時');
        expect(root.textContent).not.toContain('營運摘要');
        expect(root.find('commander-ops')).toBeNull();
        expect(fetched.some(u => u.includes('/ops/summary'))).toBe(false);
        expect(fetched.some(u => u.includes('/commander/hourly'))).toBe(true);
    });

    test('no questions renders 要問 Hank：無; no report renders 尚無每小時回報', async () => {
        const { sandbox } = load([report(1, Date.now(),
            '【每小時回報】｜在職總指揮：muse-5\nHank 交代事項：\n- 事項一。\n要問 Hank：無')]);
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        await flush();
        expect(root.find('commander-hourly').textContent).toContain('要問 Hank：無');

        const empty = load([]);
        const root2 = new El('div');
        empty.sandbox.window.HubCommander.mount(root2);
        await flush();
        expect(root2.find('commander-hourly').textContent).toContain('尚無每小時回報');
    });

    test('hourly read failure shows reason, never 尚無每小時回報', async () => {
        const { sandbox } = load([], { hourlyStatus: 403 });
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        await flush();
        const text = root.find('commander-hourly').textContent;
        expect(text).toContain('讀取失敗（HTTP 403）');
        expect(text).not.toContain('尚無每小時回報');
    });

    test('fixture F1/F2: reversed sections invalid; stale only after 60 minutes', () => {
        const { sandbox } = load([]);
        const parse = sandbox.window.HubCommander.hourlyReport;
        const now = 1797687600000;
        const reversed = [report(1, now,
            '【每小時回報】21:00｜在職總指揮：muse-5\n要問 Hank：\n- 方案請選一。\nHank 交代事項：\n- 事項一。')];
        expect(parse(reversed, now).valid).toBe(false);
        const good = at => [report(1, at,
            '【每小時回報】｜在職總指揮：muse-5\nHank 交代事項：\n- 事項一。\n要問 Hank：無')];
        expect(parse(good(now), now).valid).toBe(true);
        expect(parse(good(now - 60 * 60 * 1000), now).stale).toBe(false);
        expect(parse(good(now - 61 * 60 * 1000), now).stale).toBe(true);
        expect(parse([], now)).toBeNull();
    });

    test('real duty shape: 的事項/的問題 headings and holder without colon parse', () => {
        const { sandbox } = load([]);
        const parse = sandbox.window.HubCommander.hourlyReport;
        const now = 1797687600000;
        const real = [report(273, now - 61 * 60 * 1000,
            '【每小時回報】23:30｜在職總指揮 muse-11\nHank 交代的事項：\n- 事項一。\n- 事項二。\n- 事項三。\n要問 Hank 的問題：\n- 問題一？\n- 問題二？')];
        const r = parse(real, now);
        expect(r.valid).toBe(true);
        expect(r.holder).toBe('muse-11');
        expect(r.tasks).toEqual(['事項一。', '事項二。', '事項三。']);
        expect(r.questions).toEqual(['問題一？', '問題二？']);
        expect(r.stale).toBe(true);
        const none = [report(274, now,
            '【每小時回報】｜在職總指揮 muse-11\nHank 交代的事項：\n- 事項一。\n要問 Hank 的問題：無')];
        expect(parse(none, now).questions).toEqual([]);
        const reversed = [report(275, now,
            '【每小時回報】｜在職總指揮 muse-11\n要問 Hank 的問題：\n- 問題一？\nHank 交代的事項：\n- 事項一。')];
        expect(parse(reversed, now).valid).toBe(false);
    });

    test('stale report is marked, and report text never becomes HTML or links', async () => {
        const messages = [report(1, Date.now() - 61 * 60 * 1000,
            '【每小時回報】｜在職總指揮：muse-5\nHank 交代事項：\n' +
            '- <img src=x onerror=alert(1)> https://example.com/a 看板 #315\n要問 Hank：無')];
        const { sandbox } = load(messages);
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        await flush();
        const hourly = root.find('commander-hourly');
        expect(hourly.textContent).toContain('已超過 1 小時未更新');
        expect(hourly.textContent).toContain('<img src=x onerror=alert(1)>');
        const hourlyBody = root.find('commander-hourly-body');
        expect(hourlyBody.tags()).not.toContain('img');
        expect(hourlyBody.tags()).not.toContain('a');
        expect(hourlyBody.tags()).not.toContain('button');
    });

    test('看板卡 1354: chat list height is bounded by the viewport (css)', async () => {
        const fs = require('fs'); const path = require('path');
        const css = fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.css'), 'utf8');
        const after = css.slice(css.indexOf('看板卡 1354'));
        expect(after).toMatch(/\.commander-after \{[^}]*height:calc\(100dvh/);
        expect(after).toMatch(/\.commander-after \.commander-chat-list \{[^}]*flex:1; min-height:0;[^}]*overflow-y:auto/);
        expect(after).not.toMatch(/min-height:min\(78dvh/);
    });

    test('看板卡 1354: 60 messages, 40 with task refs, opening reads at most 10 tasks', async () => {
        const fs = require('fs'); const path = require('path'); const vm = require('vm');
        class El {
            constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
                this.className = ''; this._text = ''; this.hidden = false; this.value = ''; this.style = {}; }
            set textContent(v) { this._text = v; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...k) { this.children.push(...k); } prepend(k) { this.children.unshift(k); }
            replaceChildren(...k) { this.children = k; }
            setAttribute(k, v) { this.attrs[k] = v; }
            addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
            dispatch(t, e = {}) { (this.listeners[t] || []).forEach(f => f(e)); }
            remove() {}
            findAll(t, out = []) { if (this.tagName === t) out.push(this); for (const c of this.children) if (c.findAll) c.findAll(t, out); return out; }
            byClass(c, out = []) { if ((this.className || '').split(' ').includes(c)) out.push(this);
                for (const k of this.children) if (k.byClass) k.byClass(c, out); return out; }
        }
        const now = Date.now();
        const messages = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, seq: i + 1,
            author: i % 2 ? 'muse-11' : 'hank',
            body: i < 40 ? '進度 看板卡 ' + (1000 + i) : '一般訊息 ' + i, createdAt: now - (60 - i) * 60000 }));
        let taskReads = 0; let inFlight = 0; let maxInFlight = 0;
        const fetch = async url => {
            if (/\/tasks\/\d+$/.test(url)) { taskReads++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise(r => setTimeout(r, 5)); inFlight--;
                return { ok: true, status: 200, json: async () => ({ success: true,
                    task: { id: 1, title: '卡', status: 'coding', coder: 'muse-35', reviewer: 'muse-9' } }) }; }
            return { ok: true, status: 200, json: async () => url.endsWith('/seat')
                ? { success: true, seat: { holder: 'muse-11', since: now, by: 'commander', usage: null, commandsEnabled: true, history: [], staleQueued: 0 } }
                : url.includes('/commander/hourly') ? { success: true, report: null, me: 'hank', holder: 'muse-11' }
                : url.includes('/commander/chat') ? { success: true, holder: 'muse-11', me: 'hank', seq: 60, messages }
                : { success: true, commands: [] } };
        };
        const sandbox = { document: { createElement: t => new El(t), visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, querySelector: () => null },
            window: { innerWidth: 390, innerHeight: 844, confirm: () => true, setInterval: () => 1, clearInterval: () => {},
                localStorage: { getItem: () => null, setItem() {}, removeItem() {} } },
            sessionStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {}, setTimeout, clearTimeout, navigator: {} };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', 'hub-drafts.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', 'hub-photo.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', 'hub-linkify.js'), 'utf8'), sandbox);
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.js'), 'utf8'), sandbox);
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 10));
        expect(taskReads).toBeLessThanOrEqual(10);
        expect(maxInFlight).toBeLessThanOrEqual(2);
        expect(root.byClass('commander-task-card')).toHaveLength(40);
    });
    test('看板卡 1354: 非程式卡執行人、選單 Esc、席位頁返回、引用卡片帶卡號', async () => {
        const fs = require('fs'); const path = require('path'); const vm = require('vm');
        class El {
            constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
                this.className = ''; this._text = ''; this.hidden = false; this.value = ''; this.style = {}; }
            set textContent(v) { this._text = v; this.children = []; }
            get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
            append(...k) { this.children.push(...k); } prepend(k) { this.children.unshift(k); }
            replaceChildren(...k) { this.children = k; }
            setAttribute(k, v) { this.attrs[k] = v; }
            addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
            dispatch(t, e = {}) { (this.listeners[t] || []).forEach(f => f(e)); }
            click() { this.dispatch('click', { target: this }); }
            focus() {}
            remove() {}
            byClass(c, out = []) { if ((this.className || '').split(' ').includes(c)) out.push(this);
                for (const k of this.children) if (k.byClass) k.byClass(c, out); return out; }
            buttons(out = []) { if (this.tagName === 'button') out.push(this);
                for (const k of this.children) if (k.buttons) k.buttons(out); return out; }
        }
        const now = Date.now();
        const messages = [
            { id: 1, seq: 1, author: 'hank', body: '先看 看板卡 1355', createdAt: now - 3000 },
            { id: 2, seq: 2, author: 'muse-11', body: '看板卡 1356 進行中', createdAt: now - 2000 },
            { id: 3, seq: 3, author: 'hank', body: '看板卡 1357 也看', createdAt: now - 1000 }];
        const tasks = { 1355: { coder: 'muse-24' }, 1356: { claimedBy: 'muse-22' }, 1357: { assignee: 'muse-23' } };
        const fetch = async url => ({ ok: true, status: 200, json: async () => {
            const m = /\/tasks\/(\d+)$/.exec(url);
            if (m) return { success: true, task: { id: Number(m[1]), title: '卡' + m[1],
                status: 'coding', reviewer: 'muse-9', ...tasks[m[1]] } };
            return url.endsWith('/seat')
                ? { success: true, seat: { holder: 'muse-11', since: now, by: 'commander', usage: null, commandsEnabled: true, history: [], staleQueued: 0 } }
                : url.includes('/commander/hourly') ? { success: true, report: null, me: 'hank', holder: 'muse-11' }
                : url.includes('/commander/chat') ? { success: true, holder: 'muse-11', me: 'hank', seq: 3, messages }
                : { success: true, commands: [] };
        } });
        const docListeners = {};
        const sandbox = { document: { createElement: t => new El(t), visibilityState: 'visible',
                addEventListener: (t, fn) => { (docListeners[t] ||= []).push(fn); },
                removeEventListener() {}, querySelector: () => null },
            window: { innerWidth: 390, innerHeight: 844, confirm: () => true, setInterval: () => 1, clearInterval: () => {},
                localStorage: { getItem: () => null, setItem() {}, removeItem() {} } },
            sessionStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null },
            fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {}, setTimeout, clearTimeout, navigator: {} };
        for (const f of ['hub-drafts.js', 'hub-photo.js', 'hub-linkify.js', 'hub-commander.js'])
            vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', f), 'utf8'), sandbox);
        const root = new El('div');
        sandbox.window.HubCommander.mount(root);
        for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 10));
        const cards = root.byClass('commander-task-card').map(c => c.textContent).join('\n');
        expect(cards).toContain('執行\u3000muse-22'); // claimedBy（非程式卡）
        expect(cards).toContain('執行\u3000muse-23'); // assignee
        expect(root.byClass('commander-chat-dot')[0].className).not.toContain('is-empty');
        const btn = text => root.buttons().find(b => b.textContent === text);
        const wrap = root.byClass('commander-chat-sheet-wrap')[0];
        root.buttons().find(b => b.attrs['aria-label'] === '更多操作').click();
        expect(wrap.hidden).toBe(false);
        (docListeners.keydown || []).forEach(f => f({ key: 'Escape' }));
        expect(wrap.hidden).toBe(true);
        const chatList = root.byClass('commander-chat-list')[0];
        const listHeight = chatList.style.height; const listKids = chatList.children.length;
        root.buttons().find(b => b.attrs['aria-label'] === '更多操作').click();
        btn('總指揮席位').click();
        const admin = root.byClass('commander-admin')[0];
        expect(admin.hidden).toBe(false);
        expect(root.byClass('commander-admin-seat')[0].hidden).toBe(false);
        expect(root.byClass('commander-admin-queue')[0].hidden).toBe(true);
        btn('← 返回').click();
        expect(admin.hidden).toBe(true);
        expect(chatList.style.height).toBe(listHeight);
        expect(chatList.children.length).toBe(listKids);
        btn('引用卡片').click();
        expect(wrap.hidden).toBe(false);
        root.byClass('commander-chat-sheet-item').find(b => b.textContent.startsWith('看板卡 1356')).click();
        expect(root.byClass('commander-chat-input')[0].value).toMatch(/^引用看板卡 1356：/);
        const css = fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.css'), 'utf8');
        expect(css).toMatch(/\.commander-after \.commander-chat-send \{[^}]*place-items:center/);
        expect(css).toMatch(/--cc-dot:#2e9e62;[\s\S]*\.commander-chat-dot \{ color:var\(--cc-dot\)/);
        expect(css).toMatch(/\.commander-chat-sheet-wrap \{ position:absolute; inset:0;[^}]*rgba\(20,43,49,\.45\)/);
        expect(css).toMatch(/\.commander-admin \{ position:absolute; inset:0/);
    });
});

// 12/30 muse-9 看板卡 1354：深色模式時聊天室還是淺色、每小時回報標題看不見 → 聊天室顏色一律走變數，深色有自己的一套
test('聊天室顏色跟著深色模式：不寫死顏色，深淺兩套變數一樣多', () => {
  const css = require('fs').readFileSync(require('path').join(__dirname, '../../aihankapps-hub/hub-commander.css'), 'utf8');
  const block = css.slice(css.indexOf('/* 聊天室顏色'));
  const defs = [...block.matchAll(/^(.*)\{ ((?:--cc-[\w-]+:#[0-9a-f]+; ?)+)\}/gm)].map(m => [...m[2].matchAll(/--cc-[\w-]+/g)].map(x => x[0]).join());
  expect(defs.length).toBe(3);
  expect(new Set(defs).size).toBe(1);
  const used = [...block.matchAll(/var\((--cc-[\w-]+)\)/g)].map(m => m[1]);
  used.forEach(name => expect(defs[0].split(',')).toContain(name));
  const rest = block.replace(/--cc-[\w-]+:#[0-9a-f]+;/g, '').replace(/color:#fff;/g, '').replace(/box-shadow:[^;}]*/g, '');
  expect(rest.match(/#[0-9a-f]{3,8}\b/g)).toBeNull();
});

// 看板卡 1418：輸入框依視覺行數自動增高（min 44、cap 約 54%）＋展開/收合同一草稿
test('1418 輸入框自動增高與展開編輯：高度、行數、草稿同步', async () => {
    const fs = require('fs'); const vm = require('vm');
    class El {
        constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {};
            this.className = ''; this._text = ''; this.hidden = false; this.value = ''; this.style = {}; }
        set textContent(v) { this._text = v; this.children = []; }
        get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
        append(...k) { this.children.push(...k); } prepend(k) { this.children.unshift(k); }
        replaceChildren(...k) { this.children = k; } setAttribute(k, v) { this.attrs[k] = v; }
        addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
        dispatch(t, e) { (this.listeners[t] || []).forEach(fn => fn(e || {})); }
        click() { this.dispatch('click'); } remove() {} focus() { this.focused = true; }
        setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
        byClass(cls, out = []) { if ((this.className || '').split(' ').includes(cls)) out.push(this);
            for (const c of this.children) if (c.byClass) c.byClass(cls, out); return out; }
        findAll(tag, out = []) { if (this.tagName === tag) out.push(this);
            for (const c of this.children) if (c.findAll) c.findAll(tag, out); return out; }
    }
    const store = new Map();
    const fetch = async url => ({ ok: true, status: 200, json: async () => url.endsWith('/seat')
        ? { success: true, seat: { holder: 'muse-5', since: EPOCH, by: 'commander', usage: null, commandsEnabled: false, history: [], staleQueued: 0 } }
        : url.includes('/commander/chat') ? { success: true, holder: 'muse-5', me: 'hank', seq: 0, messages: [] }
        : url.includes('/commander/hourly') ? { success: true, holder: 'muse-5', me: 'hank', report: null }
        : { success: true, commands: [] } });
    const sandbox = { document: { createElement: t => new El(t), visibilityState: 'visible', addEventListener() {} },
        window: { innerWidth: 390, innerHeight: 800, confirm: () => true, addEventListener() {},
            getComputedStyle: el => ({ lineHeight: (el && el.__lineHeight) || '24px', paddingTop: '10px', paddingBottom: '10px' }),
            setInterval: () => 1, clearInterval: () => {}, setTimeout: (fn) => { fn(); return 1; } },
        sessionStorage: { getItem: k => store.get(k) ?? null, get length() { return store.size; },
            key: i => [...store.keys()][i] ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
        fetch, console, Intl, Date, setInterval: () => 1, clearInterval: () => {} };
    const load = f => vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', f), 'utf8'), sandbox);
    load('hub-drafts.js'); load('hub-photo.js'); load('hub-linkify.js'); load('hub-commander.js');
    const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };
    const root = new El('div'); sandbox.window.HubCommander.mount(root); await flush();
    const input = root.findAll('textarea').find(t => t.id === 'commander-chat-input');
    const box = root.byClass('commander-chat')[0]; box.clientHeight = 600; // cap = min(324, 600-320) = 280
    input.scrollHeight = 44; input.dispatch('input');
    expect(input.style.height).toBe('44px');
    expect(root.byClass('commander-chat-linecount')[0].textContent).toBe('1 行');
    input.value = '一\n二\n三\n四\n五'; input.scrollHeight = 144; input.dispatch('input');
    expect(input.style.height).toBe('144px');
    expect(input.style.overflowY).toBe('hidden');
    expect(root.byClass('commander-chat-linecount')[0].textContent).toBe('5 行');
    input.scrollHeight = 744; input.dispatch('input'); // 30 行：封頂 54% 內部捲動
    expect(input.style.height).toBe('280px');
    expect(input.style.overflowY).toBe('auto');
    expect(root.byClass('commander-chat-linecount')[0].textContent).toContain('可展開');
    input.value = '短'; input.scrollHeight = 44; input.dispatch('compositionend');
    expect(input.style.height).toBe('44px');
    // 大字型：line-height 36px、scrollHeight 236（含 padding 20）＝實際 6 行，
    // 不能硬除 24 標成 9 行（muse-18 合併前核對未解釋 2）。
    input.__lineHeight = '36px'; input.scrollHeight = 236; input.dispatch('input');
    expect(root.byClass('commander-chat-linecount')[0].textContent).toBe('6 行');
    delete input.__lineHeight;
    // 展開 overlay 必須完整遮住底層（inset:0），矮視窗收起固定列保送出列在卡內
    // （muse-18 未解釋 1、3）。
    const css = fs.readFileSync(require('path').join(__dirname, '..', '..', 'aihankapps-hub', 'hub-commander.css'), 'utf8');
    expect(css).toContain('.commander-chat-expand-overlay { position:absolute; inset:0;');
    expect(css).not.toContain('inset:6px');
    expect(css).toContain('.commander-after .commander-hourly, .commander-chat-filters, .commander-chat-quick { display:none; }');
    // 展開：同一草稿、游標帶過去；展開裡改字同步回原框與草稿儲存
    input.value = '草稿內容'; input.selectionStart = 2; input.selectionEnd = 2;
    root.byClass('commander-chat-expand')[0].click();
    const overlay = root.byClass('commander-chat-expand-overlay')[0];
    const full = root.findAll('textarea').find(t => t.id === 'commander-chat-expand-input');
    expect(overlay.hidden).toBe(false);
    expect(root.byClass('commander-chat-editor-actions')[0].style.visibility).toBe('hidden');
    expect(full.value).toBe('草稿內容');
    expect(full.selectionStart).toBe(2);
    full.value = '草稿改過了'; full.dispatch('input');
    expect(input.value).toBe('草稿改過了');
    full.selectionStart = 3; full.selectionEnd = 3;
    root.byClass('commander-chat-expand')[1].click(); // 收合
    expect(overlay.hidden).toBe(true);
    expect(root.byClass('commander-chat-editor-actions')[0].style.visibility).toBe('');
    expect(input.value).toBe('草稿改過了');
    expect(input.selectionStart).toBe(3);
});
