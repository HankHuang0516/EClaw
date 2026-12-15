/* global describe, test, expect, jest */
'use strict';

const express = require('express');
const request = require('./helpers/local-supertest');
const commander = require('../../aihankapps-hub-commander');
const mailbox = require('../../aihankapps-hub-mailbox');
const tasks = require('../../aihankapps-hub-tasks');

const SECRET = 'fake-only-jwt-secret-for-commander-seat-tests';
const API = '/api/aihankapps/hub';
const ORIGIN = 'https://eclawbot.com';
const EPOCH = Date.parse('2026-12-15T12:00:00Z');
const bearer = actor => ({ Authorization: 'Bearer ' + mailbox.passcode(SECRET, actor, '1') });
const auth = actor => actor === 'admin' ? { 'x-test-admin': '1', Origin: ORIGIN } : bearer(actor);

// In-memory pool emulating only the commander module's statement shapes.
function fakePool({ usage = { 'muse-5': { leftPct: 80, extraLeft: 0 }, 'muse-6': { leftPct: 10, extraLeft: 2000000000 }, 'muse-7': { leftPct: 10, extraLeft: 0 } } } = {}) {
    const data = {
        seat: { id: 1, holder: null, since: null, by: null, handbook_version: null, version: 0, commands_enabled: false },
        commands: [], reviews: [], reads: new Map(), notes: [],
    };
    const rows = values => ({ rows: structuredClone(values) });
    const query = async (sql, args = []) => {
        sql = sql.replace(/\s+/g, ' ').trim();
        if (/^(CREATE|INSERT INTO aihankapps_hub_commander_seat \(id\)|SELECT pg_advisory)/.test(sql)) return rows([]);
        if (sql.startsWith('SELECT * FROM aihankapps_hub_commander_seat')) return rows([data.seat]);
        if (sql.startsWith('SELECT detail FROM aihankapps_hub_sources')) {
            if (!usage) return rows([]);
            return rows([{ detail: { agents: { nodes: Object.entries(usage).map(([label, u]) => ({ id: label, label, usage: u })) } } }]);
        }
        if (sql.startsWith('SELECT version FROM aihankapps_hub_commander_handbook_reads')) {
            const v = data.reads.get(args[0]);
            return rows(v === undefined ? [] : [{ version: v }]);
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_commander_handbook_reads')) {
            data.reads.set(args[0], Math.max(data.reads.get(args[0]) || 0, args[1]));
            return rows([{ muse: args[0], version: data.reads.get(args[0]) }]);
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_seat SET holder')) {
            Object.assign(data.seat, { holder: args[0], since: args[1], by: args[2], handbook_version: args[3], version: data.seat.version + 1 });
            return rows([data.seat]);
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_seat SET handbook_version')) {
            if (data.seat.holder === args[0]) data.seat.handbook_version = Math.max(data.seat.handbook_version || 0, args[1]);
            return rows([data.seat]);
        }
        if (sql.startsWith('UPDATE aihankapps_hub_commander_seat SET commands_enabled')) {
            data.seat.commands_enabled = args[0];
            return rows([data.seat]);
        }
        if (sql.startsWith('SELECT verb, COUNT')) {
            const since = args[0].getTime();
            const counts = {};
            for (const c of data.commands) if (c.created_at.getTime() >= since) counts[c.verb] = (counts[c.verb] || 0) + 1;
            return rows(Object.entries(counts).map(([verb, n]) => ({ verb, n })));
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
        if (sql.startsWith('INSERT INTO aihankapps_hub_notes')) {
            const note = { ref: args[0], app_id: args[1], state: args[2], title: args[3], note: args[4],
                ask: args[5], standalone: args[6], by_who: args[7] };
            data.notes.push(note);
            return rows([{ ref: note.ref, state: note.state, updated_at: new Date(EPOCH) }]);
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
        isAdmin: async req => req.get('x-test-admin') === '1' &&
            (['GET', 'HEAD'].includes(req.method) || req.get('origin') === ORIGIN),
        disabled: options.disabled || new Set(), now: options.now || (() => EPOCH),
        log: { error: jest.fn(), log: jest.fn() },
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

    test('hourly limits: 30 total, 4 deploy, 6 merge, 2 pace.kick', async () => {
        const { client, pool } = await seated();
        await enable(client).expect(200);
        for (let i = 0; i < 4; i++) await sendCmd(client, 'muse-5', 'kids.deploy', { app: 'bpmf', branch: 'main' }).expect(201);
        await sendCmd(client, 'muse-5', 'kids.deploy', { app: 'bpmf', branch: 'main' }).expect(429);
        for (let i = 0; i < 6; i++) await sendCmd(client, 'muse-5', 'pr.merge', { repo: 'HankHuang0516/EClaw', number: i + 1, head: 'abcdef123' }).expect(201);
        await sendCmd(client, 'muse-5', 'pr.merge', { repo: 'HankHuang0516/EClaw', number: 9, head: 'abcdef123' }).expect(429);
        for (let i = 0; i < 2; i++) await sendCmd(client, 'muse-5', 'pace.kick', {}).expect(201);
        await sendCmd(client, 'muse-5', 'pace.kick', {}).expect(429);
        // Fill to the 30/hour total with a cheap verb.
        while (pool.data.commands.length < 30) await sendCmd(client, 'muse-5', 'pace.report', {}).expect(201);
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

    test('awaiting acceptance shows the holder as 總指揮（muse-N）', () => {
        const shown = tasks.present({ ...task, status: 'awaiting_acceptance', priority: 'P1',
            pr_urls: ['https://github.com/HankHuang0516/EClaw/pull/5660'],
            created_at: EPOCH, updated_at: EPOCH }, EPOCH, 'muse-5');
        expect(shown.waitingFor).toBe('muse-5');
        expect(shown.waitingLabel).toBe('總指揮（muse-5）');
        // Executor merge checks read the implementer and PR URL off the card (v1.2).
        expect(shown.claimedBy).toBe('muse-2');
        expect(shown).toHaveProperty('coder');
        expect(shown.prUrls).toEqual(['https://github.com/HankHuang0516/EClaw/pull/5660']);
    });
});

describe('escalate alerts (v1.2)', () => {
    test('holder, commander and console write a masked commander-escalate hub alert; others 403', async () => {
        const { client, pool } = await setup();
        await seatTo(client, 'commander', 'muse-5').expect(200);
        await client.post(API + '/alerts').set(auth('muse-6')).send({ text: '急件' }).expect(403);
        await client.post(API + '/alerts').set(auth('muse-5')).send({ text: 'x'.repeat(501) }).expect(400);
        await client.post(API + '/alerts').set(auth('muse-5')).send({ kind: 'other', text: '急件' }).expect(400);
        const res = await client.post(API + '/alerts').set(auth('console'))
            .send({ kind: 'commander-escalate', text: '需要 Claude 看：Bearer <redacted>' }).expect(201);
        expect(res.body.alert).toMatchObject({ kind: 'commander-escalate', by: 'console' });
        expect(res.body.alert.text).not.toContain('abcdefghijklmnop');
        expect(pool.data.notes).toHaveLength(1);
        expect(pool.data.notes[0]).toMatchObject({ state: 'human', standalone: true, by_who: 'console' });
        expect(pool.data.notes[0].ref).toMatch(/^human-commander-escalate-/);
        expect(pool.data.notes[0].ask).not.toContain('abcdefghijklmnop');
        await client.post(API + '/alerts').set(auth('muse-5')).send({ text: '現任急件' }).expect(201);
        await client.post(API + '/alerts').set(auth('commander')).send({ text: '總指揮急件' }).expect(201);
    });
});
