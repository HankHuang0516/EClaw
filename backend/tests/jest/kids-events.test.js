// #383: anonymous kids-app events (POST /events + passcode-gated GET read-back).
// #1381: hub-passcode-gated src-stats read-back (four columns only).
const express = require('express');
const request = require('supertest');
const crypto = require('crypto');

const kidsEvents = require('../../kids-events');
const hubMailbox = require('../../aihankapps-hub-mailbox');

const READ_KEY = 'test-read-key-that-is-long-enough-0123456789';
// Test-only hub secret (never a real passcode): valid hub passcodes for the
// tests are derived from it with hubMailbox.passcode, exactly as production
// derives them from JWT_SECRET.
const HUB_SECRET = 'test-hub-secret-that-is-long-enough-0123456789';
const hubPasscode = (id = 'muse-30') => hubMailbox.passcode(HUB_SECRET, id);
const ORIGIN = 'https://eclawbot.com';
const uuid = () => crypto.randomUUID();
const base = (overrides = {}) => ({
    eventId: uuid(), app: 'chinesewords', event: 'app_open', src: 'qa383', ...overrides,
});

describe('kids-events validation (pure)', () => {
    test('accepts all six events with their required dimensions', () => {
        expect(kidsEvents.validateEvent(base()).ok).toBe(true);
        expect(kidsEvents.validateEvent(base({ event: 'first_complete', grade: 3 })).ok).toBe(true);
        expect(kidsEvents.validateEvent(base({ event: 'return', bucket: 'D7' })).ok).toBe(true);
        expect(kidsEvents.validateEvent(base({ event: 'paywall_view' })).ok).toBe(true);
        expect(kidsEvents.validateEvent(base({ event: 'pay_click' })).ok).toBe(true);
        expect(kidsEvents.validateEvent(base({ event: 'pay_success', plan: 'fb30' })).ok).toBe(true);
        expect(kidsEvents.validateEvent(base({ event: 'pay_success' })).ok).toBe(true);
        expect(kidsEvents.validateEvent(base({ app: 'bpmf' })).ok).toBe(true);
    });

    test('rejects any unknown field, including PII fields', () => {
        for (const extra of [{ email: 'a@b.c' }, { deviceId: 'x' }, { name: 'kid' },
            { phone: '0912' }, { ip: '1.2.3.4' }, { userAgent: 'x' }]) {
            const checked = kidsEvents.validateEvent(base(extra));
            expect(checked.ok).toBe(false);
            expect(checked.error).toBe('unknown_field');
        }
    });

    test('rejects unknown event names', () => {
        expect(kidsEvents.validateEvent(base({ event: 'purchase' })).error).toBe('event_not_allowed');
        expect(kidsEvents.validateEvent(base({ event: 'pay' })).error).toBe('event_not_allowed');
    });

    test('rejects bad src formats', () => {
        for (const src of ['', 'has space', 'bad/slash', 'bad.dot', 'x'.repeat(65), '中文', null, 12]) {
            expect(kidsEvents.validateEvent(base({ src })).ok).toBe(false);
        }
        expect(kidsEvents.validateEvent(base({ src: 'th01' })).ok).toBe(true);
        expect(kidsEvents.validateEvent(base({ src: 'qr-poster_2' })).ok).toBe(true);
        expect(kidsEvents.validateEvent(base({ src: 'x'.repeat(64) })).ok).toBe(true);
    });

    test('grade is required 1-6 on first_complete and forbidden elsewhere', () => {
        expect(kidsEvents.validateEvent(base({ event: 'first_complete' })).error).toBe('grade_must_be_1_to_6');
        expect(kidsEvents.validateEvent(base({ event: 'first_complete', grade: 0 })).ok).toBe(false);
        expect(kidsEvents.validateEvent(base({ event: 'first_complete', grade: 7 })).ok).toBe(false);
        expect(kidsEvents.validateEvent(base({ event: 'first_complete', grade: 3.5 })).ok).toBe(false);
        expect(kidsEvents.validateEvent(base({ event: 'first_complete', grade: '3' })).ok).toBe(false);
        expect(kidsEvents.validateEvent(base({ grade: 3 })).error).toBe('grade_only_on_first_complete');
    });

    test('bucket is required D1/D7/D30 on return and forbidden elsewhere', () => {
        expect(kidsEvents.validateEvent(base({ event: 'return' })).error).toBe('bucket_must_be_D1_D7_or_D30');
        expect(kidsEvents.validateEvent(base({ event: 'return', bucket: 'D2' })).ok).toBe(false);
        expect(kidsEvents.validateEvent(base({ bucket: 'D1' })).error).toBe('bucket_only_on_return');
    });

    test('plan is only allowed on pay_success', () => {
        expect(kidsEvents.validateEvent(base({ plan: 'fb30' })).error).toBe('plan_only_on_pay_success');
        expect(kidsEvents.validateEvent(base({ event: 'pay_success', plan: 'bad plan!' })).ok).toBe(false);
    });

    test('rejects bad eventId and app', () => {
        expect(kidsEvents.validateEvent(base({ eventId: 'not-a-uuid' })).ok).toBe(false);
        const nonV4 = (() => { const u = uuid().split(''); u[14] = '5'; return u.join(''); })();
        expect(kidsEvents.validateEvent(base({ eventId: nonV4 })).ok).toBe(false);
        expect(kidsEvents.validateEvent(base({ app: 'other' })).ok).toBe(false);
        expect(kidsEvents.validateEvent(base({ app: undefined })).ok).toBe(false);
    });

    test('readKey needs 32+ characters with no whitespace', () => {
        expect(kidsEvents.readKey(undefined)).toBeNull();
        expect(kidsEvents.readKey('short')).toBeNull();
        expect(kidsEvents.readKey('a'.repeat(31))).toBeNull();
        expect(kidsEvents.readKey('a'.repeat(32))).toBe('a'.repeat(32));
        expect(kidsEvents.readKey('a'.repeat(31) + ' b')).toBeNull();
    });
});

describe('kids-events HTTP (in-memory Postgres-faithful fake pool)', () => {
    // pg-mem cannot execute the atomic WITH...INSERT CTE (same construct as
    // the production app-portfolio-analytics.js traffic module, which has no
    // pg-mem test either). The fake below implements PostgreSQL semantics for
    // exactly the SQL this module issues: CREATE TABLE/INDEX, the 7-day
    // prune DELETE, the dedupe INSERT ... ON CONFLICT DO NOTHING RETURNING
    // inside the CTE, the daily upsert, and the read-back SELECTs. It asserts
    // the module's parameter order/values; it does not prove real Postgres
    // accepts the CTE — that rests on the byte-identical traffic-module CTE
    // already running in production. See report.md.
    const taipeiDay = () => new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    function fakePool() {
        const dedupe = new Map(); // event_id -> created_at ISO string
        const daily = new Map(); // day|app|event|src|grade|bucket|plan -> count
        const tables = new Set();
        return {
            _dedupe: dedupe, _daily: daily,
            async query(sql, values = []) {
                const text = String(sql);
                if (/CREATE TABLE IF NOT EXISTS kids_event_dedupe/.test(text)) {
                    tables.add('dedupe'); return { rows: [], rowCount: 0 };
                }
                if (/CREATE INDEX IF NOT EXISTS kids_event_dedupe/.test(text)) return { rows: [], rowCount: 0 };
                if (/CREATE TABLE IF NOT EXISTS kids_event_daily/.test(text)) {
                    tables.add('daily'); return { rows: [], rowCount: 0 };
                }
                if (/DELETE FROM kids_event_dedupe WHERE created_at < \$1/.test(text)) {
                    const cutoff = values[0];
                    let n = 0;
                    for (const [id, at] of [...dedupe]) {
                        if (at < cutoff) { dedupe.delete(id); n++; }
                    }
                    return { rows: [], rowCount: n };
                }
                if (/INSERT INTO kids_event_dedupe \(event_id, created_at\) VALUES/.test(text)) {
                    dedupe.set(values[0], values[1]);
                    return { rows: [], rowCount: 1 };
                }
                if (/SELECT COUNT\(\*\)::text AS n FROM kids_event_dedupe/.test(text)) {
                    return { rows: [{ n: String(dedupe.size) }], rowCount: 1 };
                }
                if (/SELECT event_id FROM kids_event_dedupe/.test(text)) {
                    return { rows: [...dedupe.keys()].map(event_id => ({ event_id })), rowCount: dedupe.size };
                }
                if (/WITH accepted AS/.test(text)) {
                    // Atomic CTE, PostgreSQL semantics: dedupe insert wins ->
                    // upsert daily +1; duplicate event_id -> nothing.
                    const [eventId, app, event, src, grade, bucket, plan] = values;
                    if (dedupe.has(eventId)) return { rows: [], rowCount: 0 };
                    dedupe.set(eventId, new Date().toISOString());
                    const day = taipeiDay();
                    const k = [day, app, event, src, grade, bucket, plan].join('|');
                    const count = (daily.get(k) || 0) + 1;
                    daily.set(k, count);
                    return { rows: [{ count }], rowCount: 1 };
                }
                if (/FROM kids_event_daily/.test(text) && /GROUP BY day, src, event/.test(text)) {
                    // #1381 src-stats: aggregate across app/grade/bucket/plan.
                    const agg = new Map();
                    for (const [k, count] of daily) {
                        const [day, app, event, src] = k.split('|');
                        const ak = [day, src, event].join('|');
                        agg.set(ak, (agg.get(ak) || 0) + count);
                    }
                    let rows = [...agg].map(([k, count]) => {
                        const [day, src, event] = k.split('|');
                        return { day, src, event, count: String(count) };
                    });
                    if (values.length === 1) rows = rows.filter(r => r.day === values[0]);
                    if (values.length === 2) rows = rows.filter(r => r.day >= values[0] && r.day <= values[1]);
                    rows.sort((a, b) => b.day.localeCompare(a.day) || a.src.localeCompare(b.src)
                        || a.event.localeCompare(b.event));
                    return { rows, rowCount: rows.length };
                }
                if (/FROM kids_event_daily/.test(text) && /ORDER BY day DESC/.test(text)) {
                    let rows = [...daily].map(([k, count]) => {
                        const [day, app, event, src, grade, bucket, plan] = k.split('|');
                        return { day, app, event, src, grade: Number(grade), bucket, plan, count: String(count) };
                    });
                    if (values.length) rows = rows.filter(r => r.day === values[0]);
                    rows.sort((a, b) => b.day.localeCompare(a.day) || a.app.localeCompare(b.app)
                        || a.event.localeCompare(b.event) || a.src.localeCompare(b.src));
                    return { rows, rowCount: rows.length };
                }
                if (/TO_CHAR\(NOW\(\) AT TIME ZONE 'Asia\/Taipei'/.test(text)) {
                    const days = [...daily.keys()].map(k => k.split('|')[0]).sort();
                    return { rows: [{ day: taipeiDay(), startedAt: days[0] || null }], rowCount: 1 };
                }
                throw new Error('fake pool: unexpected SQL: ' + text.slice(0, 120));
            },
            async end() {},
        };
    }
    let pool, app;
    beforeEach(async () => {
        pool = fakePool();
        app = express();
        app.use(express.json());
        app.use('/api/aihankapps/kids-events', kidsEvents.createRouter(() => pool, { readKey: READ_KEY, hubSecret: HUB_SECRET }));
    });

    const post = body => request(app).post('/api/aihankapps/kids-events/events')
        .set('Origin', ORIGIN).send(body);
    const read = key => {
        const req = request(app).get('/api/aihankapps/kids-events/');
        return key === undefined ? req : req.set('Authorization', 'Bearer ' + key);
    };
    const srcStats = (key, query = '') => {
        const req = request(app).get('/api/aihankapps/kids-events/src-stats' + query);
        return key === undefined ? req : req.set('Authorization', 'Bearer ' + key);
    };

    test('valid event is accepted and appears in the passcode-gated read-back', async () => {
        const posted = await post(base());
        expect(posted.status).toBe(200);
        expect(posted.body).toEqual({ success: true, accepted: true });
        const denied = await read();
        expect(denied.status).toBe(401);
        expect((await read('wrong-key-that-is-long-enough-0123456789')).status).toBe(401);
        const got = await read(READ_KEY);
        expect(got.status).toBe(200);
        expect(got.body.success).toBe(true);
        expect(got.body.paySuccessMeaning).toBe('self_reported_confirmation_not_verified_payment');
        expect(got.body.rows).toHaveLength(1);
        expect(got.body.rows[0]).toMatchObject({
            app: 'chinesewords', event: 'app_open', src: 'qa383',
            grade: 0, bucket: '', plan: '', count: 1,
        });
        expect(got.body.rows[0].day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(JSON.stringify(got.body)).not.toContain('eventId');
    });

    test('replaying the same eventId does not double-count', async () => {
        const body = base();
        expect((await post(body)).body).toEqual({ success: true, accepted: true });
        const replay = await post(body);
        expect(replay.status).toBe(200);
        expect(replay.body).toEqual({ success: true, accepted: false });
        const got = await read(READ_KEY);
        expect(got.body.rows).toHaveLength(1);
        expect(got.body.rows[0].count).toBe(1);
    });

    test('all six events aggregate under their own dimensions', async () => {
        await post(base({ event: 'app_open' }));
        await post(base({ event: 'first_complete', grade: 1 }));
        await post(base({ event: 'first_complete', grade: 1 }));
        await post(base({ event: 'return', bucket: 'D1' }));
        await post(base({ event: 'paywall_view' }));
        await post(base({ event: 'pay_click' }));
        await post(base({ event: 'pay_success', plan: 'fb30' }));
        const got = await read(READ_KEY);
        expect(got.status).toBe(200);
        const byEvent = Object.fromEntries(got.body.rows.map(r => [r.event, r]));
        expect(byEvent.app_open.count).toBe(1);
        expect(byEvent.first_complete.count).toBe(2);
        expect(byEvent.first_complete.grade).toBe(1);
        expect(byEvent.return.count).toBe(1);
        expect(byEvent.return.bucket).toBe('D1');
        expect(byEvent.paywall_view.count).toBe(1);
        expect(byEvent.pay_click.count).toBe(1);
        expect(byEvent.pay_success.count).toBe(1);
        expect(byEvent.pay_success.plan).toBe('fb30');
    });

    test('PII fields, unknown events and bad src are 400 and count nothing', async () => {
        for (const bad of [
            base({ email: 'a@b.c' }),
            base({ deviceId: 'x' }),
            base({ event: 'purchase' }),
            base({ src: 'has space' }),
            base({ event: 'first_complete' }),
            base({ event: 'return', bucket: 'D2' }),
        ]) {
            const res = await post(bad);
            expect(res.status).toBe(400);
            expect(res.body.success).toBe(false);
        }
        const got = await read(READ_KEY);
        expect(got.body.rows).toHaveLength(0);
    });

    test('text/plain (sendBeacon) bodies are accepted', async () => {
        const res = await request(app).post('/api/aihankapps/kids-events/events')
            .set('Origin', ORIGIN).set('Content-Type', 'text/plain').send(JSON.stringify(base()));
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, accepted: true });
    });

    test('missing or foreign Origin is 403', async () => {
        expect((await request(app).post('/api/aihankapps/kids-events/events').send(base())).status).toBe(403);
        expect((await request(app).post('/api/aihankapps/kids-events/events')
            .set('Origin', 'https://evil.example').send(base())).status).toBe(403);
    });

    test('dedupe UUIDs older than 7 days are pruned on the next POST', async () => {
        const oldId = uuid();
        const oldAt = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
        await pool.query('INSERT INTO kids_event_dedupe (event_id, created_at) VALUES ($1, $2)', [oldId, oldAt]);
        const before = await pool.query('SELECT COUNT(*)::text AS n FROM kids_event_dedupe');
        expect(Number(before.rows[0].n)).toBe(1);
        expect((await post(base())).status).toBe(200);
        const after = await pool.query('SELECT event_id FROM kids_event_dedupe');
        expect(after.rows.map(r => r.event_id)).not.toContain(oldId);
        expect(after.rows).toHaveLength(1);
    });

    describe('src-stats read-back (hub passcode only, #1381)', () => {
        test('no passcode, a wrong passcode, or the kids-events read key is 401', async () => {
            expect((await srcStats()).status).toBe(401);
            expect((await srcStats('wrong-passcode-that-is-long-enough-0123456789')).status).toBe(401);
            // The kids-events read key reads a wider scope and is NOT a
            // credential for this endpoint.
            expect((await srcStats(READ_KEY)).status).toBe(401);
        });

        test('hub passcode returns 200 with exactly the four columns, summed across app/grade/bucket/plan', async () => {
            await post(base({ event: 'app_open', src: 'qa383' }));
            await post(base({ app: 'bpmf', event: 'app_open', src: 'qa383' }));
            await post(base({ event: 'first_complete', grade: 1, src: 'qa383' }));
            await post(base({ event: 'first_complete', grade: 1, src: 'qa383' }));
            await post(base({ event: 'return', bucket: 'D1', src: 'qa383' }));
            await post(base({ event: 'pay_success', plan: 'fb30', src: 'th01' }));
            const got = await srcStats(hubPasscode());
            expect(got.status).toBe(200);
            expect(got.body.success).toBe(true);
            const byKey = Object.fromEntries(got.body.rows.map(r => [[r.day, r.src, r.event].join('|'), r]));
            const day = taipeiDay();
            expect(byKey[[day, 'qa383', 'app_open'].join('|')].count).toBe(2);
            expect(byKey[[day, 'qa383', 'first_complete'].join('|')].count).toBe(2);
            expect(byKey[[day, 'qa383', 'return'].join('|')].count).toBe(1);
            expect(byKey[[day, 'th01', 'pay_success'].join('|')].count).toBe(1);
            expect(got.body.rows).toHaveLength(4);
            for (const row of got.body.rows) {
                expect(Object.keys(row).sort()).toEqual(['count', 'day', 'event', 'src']);
                expect(row).not.toHaveProperty('app');
                expect(row).not.toHaveProperty('grade');
                expect(row).not.toHaveProperty('bucket');
                expect(row).not.toHaveProperty('plan');
                expect(row).not.toHaveProperty('deviceId');
            }
        });

        test('any hub identity passcode works; day/from/to filter, bad dates are 400', async () => {
            await post(base({ event: 'app_open', src: 'qa383' }));
            const day = taipeiDay();
            expect((await srcStats(hubPasscode('dot'))).status).toBe(200);
            expect((await srcStats(hubPasscode('muse-1'))).status).toBe(200);
            const one = await srcStats(hubPasscode(), '?day=' + day);
            expect(one.status).toBe(200);
            expect(one.body.rows).toHaveLength(1);
            expect(one.body.rows[0].day).toBe(day);
            const range = await srcStats(hubPasscode(), '?from=' + day + '&to=' + day);
            expect(range.status).toBe(200);
            expect(range.body.rows).toHaveLength(1);
            expect((await srcStats(hubPasscode(), '?day=not-a-date')).status).toBe(400);
            expect((await srcStats(hubPasscode(), '?day=2026-02-30')).status).toBe(400);
            expect((await srcStats(hubPasscode(), '?from=' + day)).status).toBe(400);
            expect((await srcStats(hubPasscode(), '?from=2026-12-31&to=2026-12-01')).status).toBe(400);
        });

        test('empty table returns 200 with no rows', async () => {
            const got = await srcStats(hubPasscode());
            expect(got.status).toBe(200);
            expect(got.body.rows).toEqual([]);
        });

        test('hub passcode does not open the old read-back (credentials do not cross)', async () => {
            await post(base());
            expect((await read(hubPasscode())).status).toBe(401);
            expect((await read(READ_KEY)).status).toBe(200);
        });
    });
});
