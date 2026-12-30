/**
 * AiHankApps 管理中樞 — problem reports and the alert schedule's notes (aihankapps-hub-inbox.js, scripts/aihankapps-hub-note.js,
 * the feedback branch of scripts/aihankapps-hub-import.js). Everything here is synthetic.
 */
const inbox = require('../../aihankapps-hub-inbox');
const noteScript = require('../../scripts/aihankapps-hub-note');

const APPS = new Set(['timehut', 'eclawbot', 'alpha']);
const NOW = Date.UTC(2026, 10, 13, 2, 0);

// Records every statement; answers what each test sets up.
function recordingPool(answers = {}) {
    const pool = { direct: [], tx: [], released: 0 };
    const answer = (sql, values) => {
        for (const [needle, rows] of Object.entries(answers)) if (sql.includes(needle)) return { rows: typeof rows === 'function' ? rows(sql, values) : rows };
        return { rows: [] };
    };
    pool.query = async (sql, values) => { pool.direct.push({ sql, values }); return answer(sql, values); };
    pool.connect = async () => ({ query: async (sql, values) => { pool.tx.push({ sql, values }); return answer(sql, values); }, release: () => { pool.released += 1; } });
    return pool;
}

describe('alert notes: what the schedule may write', () => {
    const ok = { ref: 'worker-bad-timehut-mcode.minimax_quota_exhausted@20261113-0830', state: 'auto', note: 'MiniMax 額度用完，15:00 自動重試', by: 'alert-schedule' };
    test('a plain note, a closed one, and a human one with what Hank should do', () => {
        expect(inbox.validateNote(ok, APPS)).toEqual({ ref: ok.ref, state: 'auto', note: ok.note, ask: null, title: null, app: null, by: 'alert-schedule', standalone: false });
        expect(inbox.validateNote({ ref: 'fb-eclaw-41', state: 'done', note: '重複回報' }, APPS).by).toBe('schedule');
        expect(inbox.validateNote({ ref: 'fb-timehut-line-L1', state: 'human', note: '要改伺服器上限', ask: '請決定要不要開 session 修', app: 'timehut' }, APPS))
            .toMatchObject({ state: 'human', ask: '請決定要不要開 session 修', app: 'timehut' });
    });
    test('refused: no ask for a human note, unknown fields, bad refs, unknown apps, secrets and phone numbers', () => {
        const code = input => { try { inbox.validateNote(input, APPS); return 'accepted'; } catch (error) { return error.code; } };
        expect(code({ ...ok, state: 'human' })).toBe('NOTE_ASK_REQUIRED');
        expect(code({ ...ok, extra: 1 })).toBe('NOTE_SHAPE');
        expect(code({ ...ok, ref: 'has space' })).toBe('NOTE_REF');
        expect(code({ ...ok, state: 'maybe' })).toBe('NOTE_STATE');
        expect(code({ ...ok, note: '   ' })).toBe('NOTE_TEXT');
        expect(code({ ...ok, app: 'ghost' })).toBe('NOTE_APP');
        expect(code({ ...ok, note: '金鑰是 ' + 'a'.repeat(48) })).toBe('NOTE_SENSITIVE');
        expect(code({ ...ok, note: '請打 0912-345-678' })).toBe('NOTE_SENSITIVE');
        expect(code({ ...ok, note: 'token sk-ABCDEFGHIJKLMNOP' })).toBe('NOTE_SENSITIVE');
        // 12/19 Hank #260: ordinary links pass (checked part by part); a long random segment in a link still does not
        expect(code({ ...ok, note: '成片 https://eclawbot.com/api/aihankapps/hub/tasks/282/attachments/2600' })).toBe('accepted');
        expect(code({ ...ok, note: 'https://github.com/HankHuang0516/chinesewords-web/pull/249 與 https://eclawbot.com/AiHankApps/chinesewords/b/20261219-2134/promo.mp4' })).toBe('accepted');
        expect(code({ ...ok, note: 'https://muse.example/files/' + 'aB3xK9'.repeat(8) })).toBe('NOTE_SENSITIVE');
        expect(code({ ...ok, note: 'https://eclawbot.com/x?sig=' + 'Zq81Lw'.repeat(8) })).toBe('NOTE_SENSITIVE');
        expect(code({ ...ok, note: 'https://eclawbot.com/x 金鑰是 ' + 'a'.repeat(48) })).toBe('NOTE_SENSITIVE');
        // a standalone note needs a readable slug and a title
        expect(code({ ref: 'human-line-quota', state: 'human', note: '本月已用 70%', ask: '請決定是否升級方案' })).toBe('NOTE_TITLE_REQUIRED');
        expect(code({ ref: 'human-Line Quota', state: 'human', note: 'x', ask: 'y', title: 't' })).toBe('NOTE_REF');
        expect(code({ ref: 'human-line-quota', state: 'human', note: '本月已用 70%', ask: '請決定是否升級方案', title: 'LINE 推播額度快用完' })).toBe('accepted');
        expect(code({ ref: 'human-line-quota', state: 'done', note: '已升級' })).toBe('accepted');
    });
    test('control characters are flattened and long text is cut, never passed through', () => {
        const n = inbox.validateNote({ ...ok, note: 'a\u0000b\u0007c' + '字'.repeat(2000) }, APPS);
        expect(n.note.startsWith('a b c')).toBe(true);
        expect(n.note).toHaveLength(1000);
    });
    test('saving creates the table once, upserts, and keeps a short history', async () => {
        const pool = recordingPool({ 'RETURNING ref, state, updated_at': [{ ref: ok.ref, state: 'auto', updated_at: new Date(NOW) }] });
        expect(await inbox.setNote(pool, ok, { appIds: APPS })).toEqual({ ref: ok.ref, state: 'auto', updatedAt: NOW });
        await inbox.setNote(pool, { ...ok, state: 'done', note: '已恢復' }, { appIds: APPS });
        const creates = pool.direct.filter(q => /^(CREATE|ALTER)/.test(q.sql.trim()));
        expect(creates).toHaveLength(inbox.SCHEMA.length);           // prepared once per pool
        const upserts = pool.direct.filter(q => q.sql.includes('INSERT INTO aihankapps_hub_notes'));
        expect(upserts).toHaveLength(2);
        expect(upserts[0].sql).toMatch(/ON CONFLICT \(ref\) DO UPDATE/);
        expect(upserts[0].sql).toMatch(/OFFSET GREATEST\(jsonb_array_length\(aihankapps_hub_notes.history\) \+ 1 - 20, 0\)/);
        expect(upserts[1].values.slice(0, 8)).toEqual([ok.ref, null, 'done', null, '已恢復', null, false, 'alert-schedule']);
        expect(JSON.parse(upserts[1].values[8])).toMatchObject({ state: 'done', note: '已恢復', by: 'alert-schedule' });
        // nothing outside the hub's own table is written
        expect(pool.direct.map(q => q.sql).join('\n')).not.toMatch(/INSERT INTO (?!aihankapps_hub_notes)|UPDATE (?!SET)|DELETE/);
    });
});

describe('the note script (railway ssh)', () => {
    test('set and list; anything else is refused', async () => {
        const pool = recordingPool({ 'RETURNING ref, state, updated_at': [{ ref: 'fb-eclaw-41', state: 'done', updated_at: new Date(NOW) }],
            'FROM aihankapps_hub_notes': [{ ref: 'fb-eclaw-41', app_id: 'eclawbot', state: 'done', title: null, note: '重複', ask: null, standalone: false, by_who: 'schedule', created_at: new Date(NOW), updated_at: new Date(NOW), history: [] }] });
        expect(await noteScript.run(pool, { action: 'set', ref: 'fb-eclaw-41', state: 'done', note: '重複' }, { appIds: APPS })).toEqual({ saved: { ref: 'fb-eclaw-41', state: 'done', updatedAt: NOW } });
        const listed = await noteScript.run(pool, { action: 'list' }, { appIds: APPS });
        expect(listed.notes[0]).toMatchObject({ ref: 'fb-eclaw-41', app: 'eclawbot', state: 'done', note: '重複' });
        expect(pool.direct.filter(q => q.sql.includes('SELECT ref, app_id')).pop().sql).toMatch(/WHERE state <> 'done' OR updated_at >= NOW\(\) - INTERVAL '7 days'/);
        await noteScript.run(pool, { action: 'list', all: true }, { appIds: APPS });
        expect(pool.direct.filter(q => q.sql.includes('SELECT ref, app_id')).pop().sql).not.toMatch(/WHERE/);
        await expect(noteScript.run(pool, { action: 'delete', ref: 'x' }, { appIds: APPS })).rejects.toMatchObject({ code: 'NOTE_ACTION' });
        await expect(noteScript.run(pool, [], { appIds: APPS })).rejects.toMatchObject({ code: 'NOTE_SHAPE' });
    });

    test('the list stays small: history only when asked for, IDs alone for "used before?", and it says when it was cut', async () => {
        const history = Array.from({ length: 20 }, (_, i) => ({ at: 'T' + i, by: 'x', state: 'human', note: `看板 #${i} ` + '長'.repeat(900) }));
        const row = i => ({ ref: 'human-commander-escalate-' + i, app_id: null, state: 'done', title: 't', note: 'n', ask: null, standalone: true, by_who: 'x', created_at: new Date(NOW), updated_at: new Date(NOW), history });
        const pool = recordingPool({ 'FROM aihankapps_hub_notes': Array.from({ length: 500 }, (_, i) => row(i)) });
        const run = more => noteScript.run(pool, { action: 'list', ...more }, { appIds: APPS });
        const small = await run();
        expect(small.truncated).toBe(false);
        expect(Buffer.byteLength(JSON.stringify(small))).toBeLessThan(600 * 1024);
        expect(small.notes[0].history).toHaveLength(1);
        expect(small.notes[0].history[0].note).toMatch(/^看板 #0 長+…$/);
        expect((await run({ full: true })).notes[0].history).toEqual(history);
        const refs = await run({ refs: true });
        expect(refs.notes[0]).toEqual({ ref: 'human-commander-escalate-0', state: 'done', updatedAt: NOW });
        expect(pool.direct.at(-1).sql).not.toMatch(/WHERE|history/);
        const many = recordingPool({ 'FROM aihankapps_hub_notes': Array.from({ length: 2000 }, (_, i) => row(i)) });
        expect((await noteScript.run(many, { action: 'list' }, { appIds: APPS })).truncated).toBe(true);
    });
});

describe('imported reports (拾光AI雲端相簿)', () => {
    const envelope = (feedback, more = {}) => ({ schemaVersion: 1, source: 'timehut-line', collectedAt: NOW, feedback, ...more });
    const item = { id: 'L-1', category: 'upload', message: '照片傳不上去', channel: 'line', createdAt: NOW - 3600000 };
    test('each source may only report for its own app; the batch is all or nothing', () => {
        expect(inbox.validateFeedbackEnvelope(envelope([item]), APPS)).toEqual({ source: 'timehut-line', app: 'timehut', collectedAt: NOW,
            items: [{ id: 'L-1', category: 'upload', message: '照片傳不上去', version: null, channel: 'line', reporter: null, hasImage: false, createdAt: NOW - 3600000 }] });
        const code = e => { try { inbox.validateFeedbackEnvelope(e, APPS); return 'accepted'; } catch (error) { return error.code; } };
        expect(code(envelope([item], { source: 'eclaw' }))).toBe('FEEDBACK_SOURCE');
        expect(code(envelope([item], { app: 'alpha' }))).toBe('FEEDBACK_SHAPE');
        expect(code(envelope([item, item]))).toBe('FEEDBACK_ITEM');                       // duplicate id
        expect(code(envelope([{ ...item, message: ' ' }]))).toBe('FEEDBACK_ITEM');
        expect(code(envelope([{ ...item, lineUserId: 'U123' }]))).toBe('FEEDBACK_ITEM');  // nothing beyond the listed fields
        expect(code(envelope([{ ...item, createdAt: NOW + 7200000 }]))).toBe('FEEDBACK_ITEM');
        expect(code(envelope(new Array(201).fill(0).map((_, i) => ({ ...item, id: 'L-' + i }))))).toBe('FEEDBACK_SHAPE');
        expect(code(envelope([item], { collectedAt: Date.now() + 2 * 3600000 }))).toBe('FEEDBACK_TIME');
        expect(code({ ...envelope([item]), feedback: 'x' })).toBe('FEEDBACK_SHAPE');
        expect(code(envelope([item], { source: 'timehut-app' }))).toBe('accepted');
        expect((() => { try { inbox.validateFeedbackEnvelope(envelope([item]), new Set(['eclawbot'])); return 'accepted'; } catch (error) { return error.code; } })()).toBe('FEEDBACK_APP');
    });
    test('importing upserts each report and records the receipt, in one transaction', async () => {
        const pool = recordingPool({ 'RETURNING (xmax = 0) AS inserted': [{ inserted: true }] });
        expect(await inbox.importFeedback(pool, envelope([item, { ...item, id: 'L-2', message: '第二則' }]), { appIds: APPS })).toEqual({ source: 'timehut-line', received: 2, added: 2 });
        const sql = pool.tx.map(q => q.sql.trim().split(/\s+/).slice(0, 3).join(' '));
        expect(sql[0]).toBe('BEGIN');
        expect(sql.at(-1)).toBe('COMMIT');
        expect(pool.tx.filter(q => q.sql.includes('INSERT INTO aihankapps_hub_feedback'))).toHaveLength(2);
        const receipt = pool.tx.find(q => q.sql.includes('INSERT INTO aihankapps_hub_sources'));
        expect(receipt.values[0]).toBe('feedback-timehut-line');
        expect(pool.released).toBe(1);
    });
    test('a failed write rolls the whole batch back', async () => {
        const pool = recordingPool({ 'INSERT INTO aihankapps_hub_feedback': () => { throw new Error('boom'); } });
        await expect(inbox.importFeedback(pool, envelope([item]), { appIds: APPS })).rejects.toThrow('boom');
        expect(pool.tx.map(q => q.sql)).toContain('ROLLBACK');
        expect(pool.released).toBe(1);
    });
});

describe('reading the inbox', () => {
    test('EClaw\'s automatic passive-health reports become one alert per entity and day, not one per report', async () => {
        const msg = n => '[passive-health] Entity #' + n + ' still unhealthy after 3 self-repair attempts.\nChannel provider: custom.\nFailing signals: callback_unhealthy.';
        const pool = recordingPool({ 'to_regclass': [{ t: 'x' }],
            "app_version = 'passive-health'": [{ message: msg(18), created_at: String(NOW - 1000) }, { message: msg(18), created_at: String(NOW - 9000) }, { message: msg(15), created_at: String(NOW - 5000) }, { message: 'no entity here', created_at: String(NOW) }],
            "COALESCE(app_version, '') <> 'passive-health'": [] });
        const client = await pool.connect();
        const read = await inbox.readInbox((sql, values) => client.query(sql, values), { now: NOW, appIds: APPS });
        expect(read.feedback.map(f => [f.ref, f.source, f.count])).toEqual([['fb-eclaw-health-e18@20261113', 'eclaw-health', 2], ['fb-eclaw-health-e15@20261113', 'eclaw-health', 1]]);
        expect(read.feedback[0].text).toBe('被動健康檢查在過去 24 小時回報 2 次：實體 #18 自我修復 3 次後仍不健康（callback_unhealthy；通道 custom）。');
        expect(pool.tx.find(q => q.sql.includes("app_version = 'passive-health'")).values).toEqual([NOW - 86400000]);
    });

    test('maps every source, skips a table that does not exist, and only keeps apps the catalog knows', async () => {
        const rows = {
            'to_regclass': (_sql, values) => [{ t: values[0] === 'public.fraud_app_feedback_reports' ? null : 'x' }],
            'FROM feedback': [{ id: 3, message: '登入失敗', category: 'bug', app_version: '2.0', source: 'ios', created_at: String(NOW - 1000) }],
            "comment <> ''": [{ id: '9', app_id: 'ghost', rating: 1, continuation: 'no', comment: 'x', app_version: '1', platform: 'web', created_at: new Date(NOW - 2000) },
                { id: '10', app_id: 'alpha', rating: 5, continuation: 'yes', comment: '很好用但會閃退', app_version: '1', platform: 'web', created_at: new Date(NOW - 3000) }],
            'FROM aihankapps_hub_feedback': [{ source: 'timehut-app', ext_id: 'a/b', app_id: 'timehut', channel: 'ios-appstore', category: null, message: '閃退', version: '1.0.18', reporter: '小…明', has_image: true, created_at: new Date(NOW - 500) }],
            'FROM aihankapps_hub_notes': [{ ref: 'fb-eclaw-3', app_id: 'eclawbot', state: 'auto', title: null, note: '查看中', ask: null, standalone: false, by_who: 'schedule', created_at: new Date(NOW), updated_at: new Date(NOW) }],
        };
        const pool = recordingPool(rows);
        const client = await pool.connect();
        const read = await inbox.readInbox((sql, values) => client.query(sql, values), { now: NOW, appIds: APPS });
        expect(read.partial).toEqual(['fraud_app_feedback_reports']);
        expect(read.feedback.map(f => [f.ref, f.app, f.source])).toEqual([['fb-timehut-app-a_b', 'timehut', 'timehut-app'], ['fb-eclaw-3', 'eclawbot', 'eclaw'], ['fb-beta-10', 'alpha', 'beta']]);
        expect(read.feedback[0]).toMatchObject({ text: '閃退', version: '1.0.18', channel: 'ios-appstore', reporter: '小…明', hasImage: true, at: NOW - 500 });
        expect(read.feedback[2]).toMatchObject({ rating: 5, continuation: 'yes', text: '很好用但會閃退' });
        expect(read.notes).toEqual([{ ref: 'fb-eclaw-3', app: 'eclawbot', state: 'auto', title: null, note: '查看中', ask: null, standalone: false, by: 'schedule', createdAt: NOW, updatedAt: NOW }]);
        // the 30-day window, and the EClawbot feedback table's own millisecond clock
        const eclaw = pool.tx.find(q => q.sql.includes('FROM feedback'));
        expect(eclaw.values).toEqual([NOW - 30 * 86400000]);
        expect(eclaw.sql).not.toMatch(/device_secret|log_snapshot|device_state|device_id/);
        expect(pool.tx.map(q => q.sql).join('\n')).not.toMatch(/\b(INSERT|UPDATE|DELETE|CREATE)\b/);
    });
});

describe('muted alert kinds (以後略過類似警告)', () => {
    test('only real alert kinds; never the schedule\'s asks, a fold, or people\'s reports', () => {
        const code = input => { try { inbox.validateMute(input); return 'accepted'; } catch (error) { return error.code; } };
        expect(inbox.validateMute({ type: 'feedback-eclaw-health', label: ' EClawbot 被動健康檢查 ', sampleRef: 'fb-eclaw-health-e18@20261113' }))
            .toEqual({ type: 'feedback-eclaw-health', label: 'EClawbot 被動健康檢查', sampleRef: 'fb-eclaw-health-e18@20261113' });
        expect(code({ type: 'worker-bad-timehut-mcode', label: 'x' })).toBe('accepted');
        for (const type of ['human', 'muted', 'feedback-eclaw', 'feedback-fraud', 'feedback-beta', 'feedback-timehut-app', 'feedback-timehut-line']) expect(code({ type, label: 'x' })).toBe('MUTE_TYPE');
        expect(code({ type: 'has space', label: 'x' })).toBe('MUTE_TYPE');
        expect(code({ type: 'rating-alpha', label: '  ' })).toBe('MUTE_LABEL');
        expect(code({ type: 'rating-alpha', label: 'x', other: 1 })).toBe('MUTE_SHAPE');
        expect(code({ type: 'rating-alpha', label: 'x', sampleRef: 'bad ref' })).toBe('MUTE_REF');
    });
    test('mute upserts one row per kind; unmute deletes it; both only touch the hub\'s own table', async () => {
        const pool = recordingPool({ 'RETURNING type, label, created_at': [{ type: 'rating-alpha', label: 'L', created_at: new Date(NOW) }] });
        expect(await inbox.setMute(pool, { type: 'rating-alpha', label: 'L' })).toEqual({ type: 'rating-alpha', label: 'L', at: NOW });
        expect(await inbox.removeMute(pool, 'rating-alpha')).toEqual({ type: 'rating-alpha', removed: 0 });
        await expect(inbox.removeMute(pool, 'a b')).rejects.toMatchObject({ code: 'MUTE_TYPE' });
        const writes = pool.direct.map(q => q.sql).filter(sql => /INSERT|DELETE|UPDATE/.test(sql));
        expect(writes.every(sql => /aihankapps_hub_mutes/.test(sql))).toBe(true);
    });
});


describe('confirmations and countermeasures (確認，我知道了／確認，送出對策)', () => {
    test('a notification ID, an optional title and an optional countermeasure; nothing else', () => {
        const code = input => { try { inbox.validateAck(input); return 'accepted'; } catch (error) { return error.code; } };
        expect(inbox.validateAck({ ref: 'worker-bad-x@20261113-0900', title: ' worker 出錯 ', plan: ' 先觀察兩天\n還在再說 ' }))
            .toEqual({ ref: 'worker-bad-x@20261113-0900', title: 'worker 出錯', plan: '先觀察兩天\n還在再說' });
        expect(inbox.validateAck({ ref: 'human-x' })).toEqual({ ref: 'human-x', title: null, plan: null });
        expect(inbox.validateAck({ ref: 'human-x', plan: '   ' }).plan).toBeNull();                 // only spaces is no countermeasure
        expect(inbox.validateAck({ ref: 'a', plan: 'x'.repeat(inbox.PLAN_MAX) }).plan).toHaveLength(inbox.PLAN_MAX);
        expect(code({ ref: 'bad ref' })).toBe('ACK_REF');
        expect(code({})).toBe('ACK_REF');
        expect(code({ ref: 'a', plan: 5 })).toBe('ACK_PLAN');
        expect(code({ ref: 'a', plan: 'x'.repeat(inbox.PLAN_MAX + 1) })).toBe('ACK_PLAN');           // refused, never silently cut
        expect(code({ ref: 'a', title: 5 })).toBe('ACK_SHAPE');
        expect(code({ ref: 'a', other: 1 })).toBe('ACK_SHAPE');
        expect(code([])).toBe('ACK_SHAPE');
    });
    test('confirming upserts one row per notification ID; taking it back deletes it; both only touch the hub\'s own table', async () => {
        const pool = recordingPool({ 'RETURNING acked_at, plan_at': [{ acked_at: new Date(NOW - 5000), plan_at: new Date(NOW) }] });
        expect(await inbox.setAck(pool, { ref: 'r@1', title: 'T', plan: '先觀察' })).toEqual({ ref: 'r@1', title: 'T', plan: '先觀察', at: NOW - 5000, planAt: NOW, closed: null });
        const insert = pool.direct.find(q => q.sql.includes('INSERT INTO aihankapps_hub_acks'));
        expect(insert.values).toEqual(['r@1', 'T', '先觀察', null]);
        expect(insert.sql).toMatch(/ON CONFLICT \(ref\) DO UPDATE/);
        // the countermeasure's time moves only when its words change: that is what tells the schedule there is something new to answer
        expect(insert.sql).toMatch(/EXCLUDED\.plan IS DISTINCT FROM aihankapps_hub_acks\.plan THEN NOW\(\) ELSE aihankapps_hub_acks\.plan_at/);
        expect(await inbox.removeAck(pool, 'r@1')).toEqual({ ref: 'r@1', removed: 0 });
        await expect(inbox.removeAck(pool, 'a b')).rejects.toMatchObject({ code: 'ACK_REF' });
        const writes = pool.direct.map(q => q.sql).filter(sql => /INSERT|DELETE|UPDATE/.test(sql));
        expect(writes).toHaveLength(2);
        expect(writes.every(sql => /aihankapps_hub_acks/.test(sql))).toBe(true);
    });
    test('the inbox answer lists the confirmations of the last 60 days', async () => {
        const pool = recordingPool({ 'to_regclass': [{ t: null }],
            'FROM aihankapps_hub_acks': [{ ref: 'r@1', title: 'T', plan: '先觀察', acked_at: new Date(NOW - 1000), plan_at: new Date(NOW - 500) }, { ref: 'r@2', title: null, plan: null, acked_at: new Date(NOW - 2000), plan_at: null }] });
        const client = await pool.connect();
        const read = await inbox.readInbox((sql, values) => client.query(sql, values), { now: NOW, appIds: APPS });
        expect(read.acks).toEqual([{ ref: 'r@1', title: 'T', plan: '先觀察', at: NOW - 1000, planAt: NOW - 500, ask: null, choice: null }, { ref: 'r@2', title: null, plan: null, at: NOW - 2000, planAt: null }]);
        expect(pool.tx.find(q => q.sql.includes('FROM aihankapps_hub_acks')).values).toEqual([new Date(NOW - inbox.ACK_DAYS * 86400000)]);
    });
});

describe('parent feedback (#384)', () => {
    const good = { app: 'chinesewords', category: '內容錯誤', message: '第1課有個字寫錯', contact: '',
        build: 'abc1234', route: '#/parent', viewport: '390x844', website: '', clientId: 'fb-test-1234' };
    test('valid submission is stored once, resend dedupes by clientId', async () => {
        const pool = recordingPool({ 'INSERT INTO aihankapps_hub_feedback': [{ ext_id: 'fb-test-1234' }] });
        await expect(inbox.submitParentFeedback(pool, good)).resolves.toEqual({ received: true, stored: true });
        const insert = pool.direct.find(q => q.sql.includes('INSERT INTO aihankapps_hub_feedback'));
        expect(insert.sql).toContain('ON CONFLICT (source, ext_id) DO NOTHING');
        expect(insert.values).toContain('chinesewords');
    });
    test('honeypot pretends success and stores nothing', async () => {
        const pool = recordingPool();
        await expect(inbox.submitParentFeedback(pool, { ...good, website: 'spam' }))
            .resolves.toEqual({ received: true, stored: false });
        expect(pool.direct).toEqual([]);
    });
    test('abuse shapes are refused whole', () => {
        for (const bad of [
            { ...good, app: 'other' }, { ...good, category: '廣告' }, { ...good, message: '  ' },
            { ...good, message: 'x'.repeat(1001) }, { ...good, contact: 'x'.repeat(121) },
            { ...good, clientId: 'x' }, { ...good, childName: 'nope' },
        ]) expect(() => inbox.validateParentFeedback(bad)).toThrow(/^FEEDBACK_/);
    });
});

describe('parent feedback alert severity (#765)', () => {
    const fs = require('fs'), path = require('path'), vm = require('vm');
    async function alertsFor(notes) {
        const at = Date.UTC(2026, 11, 21, 9, 20);
        const hub = { success: true, generatedAt: at, today: '2026-12-21', sources: {}, latest: {}, eclaw: {}, services: [], infra: [], accounts: [],
            apps: [{ id: 'bpmf', name: '幼稚園ㄅㄆㄇ', category: '工具', platforms: [{ public: true }] },
                   { id: 'chinesewords', name: '國小國語', category: '工具', platforms: [{ public: true }] }],
            daily: { start: '2026-12-21', series: {} },
            inbox: { feedback: [{ ref: 'fb-parent-web-test1', source: 'parent-web', app: 'bpmf', category: '其他',
                        text: '測試回饋內容', version: 'abc1234', channel: '#/parent 390x844', reporter: 'secret-contact', hasImage: false, at }],
                     notes, mutes: [], acks: [], days: 30 } };
        const stub = async url => ({ ok: true, status: 200, json: async () => url.includes('/hub/data') ? hub
            : url.includes('/ops/catalog') ? { success: true, series: [] }
            : url.includes('/ops/latest') ? { success: true, serverNow: at, status: { workers: [] } }
            : url.includes('/hub/services') ? { success: true, services: [] } : { success: true, series: {} } });
        const sandbox = { window: {}, fetch: stub, encodeURIComponent, Date: class extends Date { static now() { return at; } } };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-data.js'), 'utf8'), sandbox);
        await sandbox.window.HubData.load();
        return sandbox.window.HubData.ALERTS.filter(a => a.ref === 'fb-parent-web-test1');
    }
    test('unseen parent feedback is crit immediately, with app/category/time/ref, no contact leak', async () => {
        const [a] = await alertsFor([]);
        expect(a).toBeDefined();
        expect(a.sev).toBe('crit');
        expect(a.title).toContain('幼稚園ㄅㄆㄇ');
        expect(a.title).toContain('其他');
        expect(a.detail).toContain('fb-parent-web-test1');
        expect(JSON.stringify(a)).not.toContain('secret-contact');
    });
    test('working/auto note downgrades, done hides', async () => {
        const base = { ref: 'fb-parent-web-test1', title: null, ask: null, standalone: false, by: 'duty', createdAt: 1, updatedAt: 2 };
        expect((await alertsFor([{ ...base, state: 'auto', note: '正在處理中' }]))[0].sev).toBe('warn');
        expect((await alertsFor([{ ...base, state: 'auto', note: '已看' }]))[0].sev).toBe('info');
        expect(await alertsFor([{ ...base, state: 'done', note: '結案' }])).toEqual([]);
    });
    test('parent-web feedback cannot be muted away', () => {
        expect(() => inbox.validateMute({ type: 'feedback-parent-web', label: 'x' })).toThrow(/^MUTE_/);
    });
});

// 2026-12-27: ten reports closed on 12/20 came back as new ones, one every two minutes, once 500 newer notes existed.
describe('closed notes: the ones that hide a report are never crowded out', () => {
    test('open notes, notes on reports and alerts, and answered countermeasures are read before closed standalone ones', async () => {
        const pool = recordingPool({ to_regclass: [{ t: null }],
            'FROM aihankapps_hub_acks': [{ ref: 'human-a', title: 't', plan: '照做', acked_at: new Date(NOW), plan_at: new Date(NOW) }, { ref: 'human-b', title: 't', plan: null, acked_at: new Date(NOW), plan_at: null }] });
        await inbox.readInbox((sql, values) => pool.query(sql, values), { now: NOW, appIds: APPS });
        const { sql, values } = pool.direct.find(q => /FROM aihankapps_hub_notes/.test(q.sql));
        expect(sql).toMatch(/ORDER BY \(state = 'done' AND standalone IS TRUE AND NOT \(ref = ANY\(\$2::text\[\]\)\)\),\s+updated_at DESC LIMIT 500/);
        expect(values[1]).toEqual(['human-a']);
    });
});
