'use strict';
// #888: closed-card old attachments batch-convert to WebP + capacity prune includes
// attachments of cards closed 14+ days. Synthetic fixtures only.
const {
    convertClosedTaskAttachments, pruneIfOverCapacity,
} = require('../../retention-cleanup');

const DAY = 86400000;

// In-memory stand-in for the hub tables the cleanup touches. It pattern-matches
// the exact SQL shapes retention-cleanup.js issues, so a query change that
// widens the scope (non-terminal cards, recent closures) fails here.
function fakeHub({ tasks, attachments, sizeBytes = 810, relationBytes = null, now = Date.UTC(2026, 11, 23) }) {
    const state = {
        tasks: tasks.map(t => ({ ...t })),
        attachments: attachments.map(a => ({ ...a })),
        events: [],
        order: [],
        failNoteFor: new Set(),
        markers: {},
        relationBytes,
        now,
    };
    const closedAt = task => {
        if (!task.events) return task.closed_at;
        const times = task.events
            .filter(e => ['accepted', 'cancelled'].includes(e.to_status) && e.from_status !== e.to_status)
            .map(e => e.at);
        return times.length ? new Date(Math.max(...times)) : task.closed_at;
    };
    const eligible = (a, cutoff) => {
        const task = state.tasks.find(t => t.id === a.task_id);
        return task && ['accepted', 'cancelled'].includes(task.status) &&
            (cutoff === null || closedAt(task) <= cutoff);
    };
    async function query(sql, params = []) {
        if (sql.includes('pg_database_size')) return { rows: [{ bytes: String(sizeBytes) }] };
        if (sql.includes('pg_total_relation_size')) {
            const live = state.attachments.reduce((sum, a) => sum + a.size, 0);
            const relation = state.relationBytes === null ? live : state.relationBytes;
            return { rows: [{ relation_bytes: String(relation), live_bytes: String(live) }] };
        }
        if (sql.includes('CREATE TABLE IF NOT EXISTS aihankapps_hub_cleanup_runs')) return { rows: [] };
        if (sql.includes('FROM aihankapps_hub_cleanup_runs')) {
            const ranAt = state.markers[params[0]];
            return { rows: ranAt ? [{ ran_at: ranAt }] : [] };
        }
        if (sql.includes('INSERT INTO aihankapps_hub_cleanup_runs')) {
            state.markers[params[0]] = params[1];
            return { rowCount: 1 };
        }
        if (sql.includes('FROM aihankapps_hub_task_events') && sql.includes('note = $1')) {
            const [note, since] = params;
            const hit = state.events.some(e => e.note === note && e.at > since);
            return { rows: hit ? [{ one: 1 }] : [] };
        }
        if (/SELECT COUNT\(\*\)::bigint AS n FROM (server_logs|usage_snapshots)/.test(sql)) {
            return { rows: [{ n: '0' }] };
        }
        if (sql.includes('FROM aihankapps_hub_task_attachments a') && sql.includes('COUNT(*)')) {
            const cutoff = params[0];
            const n = state.attachments.filter(a => eligible(a, cutoff)).length;
            return { rows: [{ n: String(n) }] };
        }
        if (sql.includes('FROM aihankapps_hub_task_attachments a') && sql.includes("a.mime IN")) {
            const [afterId, limit] = params;
            const rows = state.attachments
                .filter(a => eligible(a, null) && ['image/png', 'image/jpeg'].includes(a.mime) && a.id > afterId)
                .sort((x, y) => x.id - y.id).slice(0, limit);
            return { rows };
        }
        if (sql.includes('FROM aihankapps_hub_task_attachments a') && sql.includes('ORDER BY a.created_at')) {
            const [cutoff, limit] = params;
            const rows = state.attachments
                .filter(a => eligible(a, cutoff))
                .sort((x, y) => x.created_at - y.created_at || x.id - y.id).slice(0, limit)
                .map(a => ({ ...a, task_status: state.tasks.find(t => t.id === a.task_id).status }));
            return { rows };
        }
        if (sql.startsWith('UPDATE aihankapps_hub_task_attachments')) {
            const [filename, mime, size, data, id, hash] = params;
            const row = state.attachments.find(a => a.id === id);
            if (!row || (sql.includes('md5(data) = $6') && require('crypto').createHash('md5').update(row.data).digest('hex') !== hash)) return { rowCount: 0 };
            Object.assign(row, { filename, mime, size, data });
            state.order.push(`update:${id}`);
            return { rowCount: 1 };
        }
        if (sql.startsWith('INSERT INTO aihankapps_hub_task_events')) {
            const [taskId, status, note] = params;
            if (state.failNoteFor.has(taskId)) throw new Error('note insert failed');
            state.events.push({ task_id: taskId, actor: 'console', from_status: status, to_status: status, note, at: new Date(state.now) });
            state.order.push(`note:${taskId}`);
            return { rowCount: 1 };
        }
        if (sql.startsWith('DELETE FROM aihankapps_hub_task_attachments')) {
            const [ids] = params;
            const before = state.attachments.length;
            state.attachments = state.attachments.filter(a => !ids.includes(a.id));
            state.order.push(`delete:${ids.join(',')}`);
            return { rowCount: before - state.attachments.length };
        }
        throw new Error('unexpected SQL: ' + sql);
    }
    return { state, query };
}

describe('convertClosedTaskAttachments (#888)', () => {
    test('batches of 50 with pauses; smaller replaces, larger/failing keeps original, open cards untouched', async () => {
        const now = Date.UTC(2026, 11, 23);
        const tasks = [
            { id: 1, status: 'accepted', closed_at: new Date(now - 30 * DAY) },
            { id: 2, status: 'coding', closed_at: null },
        ];
        const attachments = [
            ...Array.from({ length: 55 }, (_, i) => ({
                id: i + 1, task_id: 1, filename: `s${i}.png`, mime: 'image/png',
                size: 1000, data: Buffer.alloc(1000), created_at: new Date(now - 40 * DAY),
            })),
            { id: 100, task_id: 1, filename: 'tiny.png', mime: 'image/png', size: 10, data: Buffer.alloc(10), created_at: new Date(now - 40 * DAY) },
            { id: 101, task_id: 1, filename: 'bad.jpg', mime: 'image/jpeg', size: 500, data: Buffer.alloc(500), created_at: new Date(now - 40 * DAY) },
            { id: 102, task_id: 2, filename: 'open.png', mime: 'image/png', size: 1000, data: Buffer.alloc(1000), created_at: new Date(now - 40 * DAY) },
            { id: 103, task_id: 1, filename: 'done.webp', mime: 'image/webp', size: 100, data: Buffer.alloc(100), created_at: new Date(now - 40 * DAY) },
        ];
        const hub = fakeHub({ tasks, attachments });
        const pauses = [];
        const compressAttachment = async input => {
            if (input.filename === 'tiny.png') return { ...input, data: Buffer.alloc(20) }; // larger: keep
            if (input.filename === 'bad.jpg') throw new Error('sharp exploded');
            return { filename: input.filename.replace(/\.[^.]+$/, '.webp'), mime: 'image/webp', data: Buffer.alloc(100) };
        };
        const result = await convertClosedTaskAttachments(hub, {
            compressAttachment, batchSize: 50, pauseMs: 7, sleep: async ms => pauses.push(ms),
        });
        expect(result.converted).toBe(55);
        expect(result.kept).toBe(1);
        expect(result.failed).toBe(1);
        expect(result.savedBytes).toBe(55 * 900);
        expect(result.batches).toBe(2);
        expect(pauses).toEqual([7]); // one pause between the two batches
        // per-attachment verdicts, not just totals
        const byId = Object.fromEntries(result.items.map(i => [i.id, i]));
        expect(byId[1]).toMatchObject({ action: 'converted', oldSize: 1000, newSize: 100 });
        expect(byId[100]).toMatchObject({ action: 'kept', oldSize: 10, newSize: 10 });
        expect(byId[101]).toMatchObject({ action: 'failed', oldSize: 500, newSize: 500 });
        expect(byId[102]).toBeUndefined();
        expect(byId[103]).toBeUndefined();
        const kept = hub.state.attachments.find(a => a.id === 100);
        expect(kept).toMatchObject({ filename: 'tiny.png', mime: 'image/png', size: 10 });
        const failed = hub.state.attachments.find(a => a.id === 101);
        expect(failed).toMatchObject({ filename: 'bad.jpg', mime: 'image/jpeg', size: 500 });
        const open = hub.state.attachments.find(a => a.id === 102);
        expect(open).toMatchObject({ filename: 'open.png', mime: 'image/png', size: 1000 });
        const converted = hub.state.attachments.find(a => a.id === 1);
        expect(converted).toMatchObject({ filename: 's0.webp', mime: 'image/webp', size: 100 });
    });

    test('a picture exchanged on its card while it is being converted is left alone', async () => {
        const hub = fakeHub({ tasks: [{ id: 1, status: 'accepted', closed_at: new Date(0) }],
            attachments: [{ id: 1, task_id: 1, filename: 'a.png', mime: 'image/png', size: 1000, data: Buffer.alloc(1000), created_at: new Date(0) }] });
        const next = Buffer.alloc(900, 7);
        const result = await convertClosedTaskAttachments({ query: async (sql, params) => {
            const res = await hub.query(sql, params);
            return res.rows ? { rows: res.rows.map(r => ({ ...r })) } : res; // rows are copies, like from a database
        } }, { pauseMs: 0, compressAttachment: async input => {
            Object.assign(hub.state.attachments[0], { filename: 'b.png', size: 900, data: next });
            return { filename: 'a.webp', mime: 'image/webp', data: Buffer.alloc(100) };
        } });
        expect(result).toMatchObject({ converted: 0, failed: 1 });
        expect(hub.state.attachments[0]).toMatchObject({ filename: 'b.png', mime: 'image/png', data: next });
    });

    test('a round cut short by a restart continues next time; a finished round waits 24h', async () => {
        const now = Date.UTC(2026, 11, 23);
        const hub = fakeHub({
            tasks: [{ id: 1, status: 'accepted', closed_at: new Date(now - 30 * DAY) }],
            attachments: Array.from({ length: 70 }, (_, i) => ({
                id: i + 1, task_id: 1, filename: `s${i}.png`, mime: 'image/png',
                size: 1000, data: Buffer.alloc(1000), created_at: new Date(now - 40 * DAY),
            })),
        });
        const compressAttachment = async input => ({
            filename: input.filename.replace(/\.png$/, '.webp'), mime: 'image/webp', data: Buffer.alloc(100),
        });
        const run = (pool, at) => convertClosedTaskAttachments(pool, {
            compressAttachment, batchSize: 50, pauseMs: 0, now: at,
        });
        // the server goes away before the second batch is read
        let reads = 0;
        const dying = { query: async (sql, params) => {
            if (sql.includes('a.mime IN') && ++reads === 2) throw new Error('Connection terminated');
            return hub.query(sql, params);
        } };
        await expect(run(dying, now)).rejects.toThrow('Connection terminated');
        expect(hub.state.attachments.filter(a => a.mime === 'image/png')).toHaveLength(20);
        // ten minutes after the next startup the remaining 20 are converted
        const resumed = await run(hub, now + 20 * 60000);
        expect(resumed.skipped).toBeUndefined();
        expect(resumed.converted).toBe(20);
        expect(hub.state.attachments.filter(a => a.mime === 'image/png')).toHaveLength(0);
        // finished: another restart within 24h does not re-read anything
        expect((await run(hub, now + 40 * 60000)).skipped).toBe('ran_within_24h');
        expect((await run(hub, now + 25 * 3600000)).skipped).toBeUndefined();
    });
});

describe('capacity prune includes attachments (#888)', () => {
    const now = Date.UTC(2026, 11, 23);
    function fixture() {
        const tasks = [
            { id: 1, status: 'accepted', closed_at: new Date(now - 30 * DAY) },
            { id: 2, status: 'accepted', closed_at: new Date(now - 13 * DAY) }, // too recent
            { id: 3, status: 'coding', closed_at: null },
            { id: 4, status: 'cancelled', closed_at: new Date(now - 14 * DAY) }, // boundary: exactly 14d
        ];
        const attachments = [
            ...Array.from({ length: 10 }, (_, i) => ({
                id: i + 1, task_id: 1, filename: `a${i}.webp`, mime: 'image/webp',
                size: 100, data: Buffer.alloc(100), created_at: new Date(now - (50 - i) * DAY),
            })),
            { id: 20, task_id: 2, filename: 'recent.webp', mime: 'image/webp', size: 100, data: Buffer.alloc(100), created_at: new Date(now - 60 * DAY) },
            { id: 21, task_id: 3, filename: 'open.webp', mime: 'image/webp', size: 100, data: Buffer.alloc(100), created_at: new Date(now - 60 * DAY) },
            { id: 22, task_id: 4, filename: 'edge.webp', mime: 'image/webp', size: 100, data: Buffer.alloc(100), created_at: new Date(now - 20 * DAY) },
        ];
        return fakeHub({ tasks, attachments });
    }

    test('over 80%: oldest ceil(20% of eligible) deleted, note before delete, recent/open untouched', async () => {
        const hub = fixture();
        // eligible = 10 (task 1) + 1 (task 4, exactly 14 days) = 11; target ceil(2.2) = 3 oldest
        const result = await pruneIfOverCapacity(hub, { capacityBytes: 1000, now });
        expect(result.attachments).toMatchObject({ eligible: 11, target: 3, deleted: 3, deletedBytes: 300 });
        expect(hub.state.attachments.map(a => a.id)).not.toEqual(expect.arrayContaining([1, 2, 3]));
        expect(hub.state.attachments.map(a => a.id)).toEqual(expect.arrayContaining([4, 20, 21, 22]));
        expect(hub.state.events).toEqual([
            { task_id: 1, actor: 'console', from_status: 'accepted', to_status: 'accepted', note: '附件已照容量規則清理', at: new Date(now) },
        ]);
        expect(hub.state.order.indexOf('note:1')).toBeLessThan(
            hub.state.order.findIndex(o => o.startsWith('delete:')));
    });

    test('note failure means that card attachments are not deleted', async () => {
        const hub = fixture();
        hub.state.failNoteFor.add(1);
        const result = await pruneIfOverCapacity(hub, { capacityBytes: 1000, now });
        expect(result.attachments.deleted).toBe(0);
        expect(result.attachments.failed).toBe(3);
        expect(hub.state.attachments).toHaveLength(13);
        expect(hub.state.order.some(o => o.startsWith('delete:'))).toBe(false);
    });

    test('under threshold deletes no attachments', async () => {
        const hub = fixture();
        hub.state.attachments = hub.state.attachments; // sizeBytes default 810/1000 is over; use bigger capacity
        const result = await pruneIfOverCapacity(hub, { capacityBytes: 100000, now });
        expect(result.skipped).toBe('under_threshold');
        expect(hub.state.attachments).toHaveLength(13);
        expect(hub.state.events).toHaveLength(0);
    });

    test('second run within 24h deletes nothing (restart guard)', async () => {
        const hub = fixture();
        const first = await pruneIfOverCapacity(hub, { capacityBytes: 1000, now });
        expect(first.attachments.deleted).toBe(3);
        const second = await pruneIfOverCapacity(hub, { capacityBytes: 1000, now: now + 3600000 });
        expect(second.attachments.deleted).toBe(0);
        expect(second.attachments.skipped).toBe('ran_within_24h');
        expect(hub.state.attachments).toHaveLength(10);
    });

    test('usage deducts reusable attachment space, so it drops after deletion', async () => {
        const hub = fixture();
        // file size fixed; relation holds 1300 bytes of which 1300 is live size
        // at first (13 x 100), so effective usage starts at 810/1000.
        hub.state.relationBytes = 1300;
        const result = await pruneIfOverCapacity(hub, { capacityBytes: 1000, now });
        expect(result.attachments.deleted).toBe(3);
        expect(result.usageBefore).toBeCloseTo(0.81);
        // 300 bytes freed for reuse: effective 510/1000 even though file size is unchanged
        expect(result.usageAfter).toBeCloseTo(0.51);
    });

    test('note after closing does not push closed_at later', async () => {
        const tasks = [{
            id: 1, status: 'accepted', closed_at: null,
            events: [
                { from_status: 'verifying', to_status: 'accepted', at: now - 20 * DAY },
                { from_status: 'accepted', to_status: 'accepted', at: now - 1 * DAY },
            ],
        }];
        const attachments = Array.from({ length: 5 }, (_, i) => ({
            id: i + 1, task_id: 1, filename: `a${i}.webp`, mime: 'image/webp',
            size: 100, data: Buffer.alloc(100), created_at: new Date(now - 30 * DAY),
        }));
        const hub = fakeHub({ tasks, attachments });
        const result = await pruneIfOverCapacity(hub, { capacityBytes: 1000, now });
        // the real SQL must only count status-changing events as closing
        const src = require('fs').readFileSync(require('path').join(__dirname, '../../retention-cleanup.js'), 'utf8');
        expect(src).toContain('e.from_status IS DISTINCT FROM e.to_status');
        expect(result.attachments.eligible).toBe(5);
        expect(result.attachments.deleted).toBe(1);
    });
});
