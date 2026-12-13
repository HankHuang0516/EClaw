/* 浪浪地圖每日違規與通報 (smDaily) and the 浪浪地圖每日回報 mail. Synthetic numbers only; no production rows or credentials. */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { validateEnvelope } = require('../../aihankapps-hub-store');
const { AGGREGATES, strayMapDailyBody, STRAY_REASONS } = require('../../../tools/aihankapps-hub/backends');
const collect = require('../../../tools/aihankapps-hub/collect');

const H = 3600000, NOW = Date.UTC(2026, 11, 10, 22, 20), READ = NOW - 60000;
const zeroReports = () => Object.fromEntries(STRAY_REASONS.map(r => [r, 0]));
const daily = (over = {}) => ({ v: 1, asOf: READ, since: READ - 24 * H, posts: { animals: 12, animalsDeleted: 1, sightings: 3 },
    reports: { ...zeroReports(), spam: 1, threat: 1, other: 2 }, reportsUnlisted: 1, photos: { pending: 4, pendingOver24h: 1, held: 2, heldOver24h: 1, rejected24h: 2, macRejected24h: 1 },
    heavy: { devices: 1, threshold: 10, agentDevices: 1 }, duplicates: { groups: 1, records: 2, radiusM: 50, capped: false }, ...over });
const envelope = (value, over = {}) => ({ schemaVersion: 1, source: 'stray-map-daily', collectedAt: NOW, series: [], facts: [{ app: 'stray-map', key: 'smDaily', value }], notes: [], ...over });
const APPS = new Set(['stray-map', 'weesh']);

describe('smDaily import boundary', () => {
    test('a consistent reading from its own source is accepted', () => {
        expect(validateEnvelope(envelope(daily()), APPS).facts[0].value.reports.threat).toBe(1);
    });
    test('a reading from a collector before held photos were counted is still accepted', () => {
        expect(validateEnvelope(envelope(daily({ photos: { pending: 4, pendingOver24h: 1, rejected24h: 2 } })), APPS).facts[0].value.photos).toEqual({ pending: 4, pendingOver24h: 1, rejected24h: 2 });
    });
    test('a reading from a collector before the Mac worker\'s verdicts were counted apart is still accepted', () => {
        const photos = { pending: 4, pendingOver24h: 1, held: 2, heldOver24h: 1, rejected24h: 2 };
        expect(validateEnvelope(envelope(daily({ photos })), APPS).facts[0].value.photos).toEqual(photos);
        expect(validateEnvelope(envelope(daily({ photos: { ...photos, macRejected24h: 2 } })), APPS).facts[0].value.photos.macRejected24h).toBe(2);
    });
    test('extra or private fields, inconsistent counts and changed rules are refused whole', () => {
        const bad = [
            { deviceId: 'x' }, { posts: { animals: 1, animalsDeleted: 2, sightings: 0 } }, { reports: { ...zeroReports(), description: 1 } },
            { reports: { ...zeroReports(), other: 0 }, reportsUnlisted: 1 }, { photos: { pending: 1, pendingOver24h: 2, rejected24h: 0 } },
            { heavy: { devices: 1, threshold: 5, agentDevices: 0 } }, { duplicates: { groups: 1, records: 1, radiusM: 50, capped: false } },
            { duplicates: { groups: 0, records: 0, radiusM: 100, capped: false } }, { since: READ - 12 * H }, { asOf: NOW + 2 * H, since: NOW - 22 * H },
            { posts: { animals: -1, animalsDeleted: 0, sightings: 0 } }, { photos: { pending: 1.5, pendingOver24h: 0, rejected24h: 0 } },
            { photos: { pending: 2, pendingOver24h: 1, held: 2, heldOver24h: 0, rejected24h: 0 } }, { photos: { pending: 2, pendingOver24h: 0, held: -1, heldOver24h: 0, rejected24h: 0 } },
            { photos: { pending: 2, pendingOver24h: 0, held: 1, heldOver24h: 0, rejected24h: 0, extra: 1 } }, { photos: { pending: 2, pendingOver24h: 0, held: 0.5, heldOver24h: 0, rejected24h: 0 } },
            { photos: { pending: 2, pendingOver24h: 0, held: 1, heldOver24h: 2, rejected24h: 0 } }, { photos: { pending: 2, pendingOver24h: 0, held: 1, rejected24h: 0 } },
            // the Mac's verdicts are a part of those turned down, and only travel next to held
            { photos: { pending: 2, pendingOver24h: 0, held: 1, heldOver24h: 0, rejected24h: 1, macRejected24h: 2 } },
            { photos: { pending: 2, pendingOver24h: 0, held: 1, heldOver24h: 0, rejected24h: 1, macRejected24h: -1 } },
            { photos: { pending: 2, pendingOver24h: 0, held: 1, heldOver24h: 0, rejected24h: 1, macRejected24h: 0.5 } },
            { photos: { pending: 2, pendingOver24h: 0, rejected24h: 1, macRejected24h: 1 } }
        ];
        for (const over of bad) expect(() => validateEnvelope(envelope(daily(over)), APPS)).toThrow('IMPORT_STRAY_MAP_DAILY');
    });
    test('smDaily only travels alone from stray-map-daily; that source carries nothing else', () => {
        expect(() => validateEnvelope(envelope(daily(), { source: 'stray-map' }), APPS)).toThrow();
        expect(() => validateEnvelope(envelope(daily(), { source: 'wishlist' }), APPS)).toThrow('IMPORT_STRAY_MAP_DAILY');
        expect(() => validateEnvelope({ ...envelope(daily()), facts: [{ app: 'weesh', key: 'smDaily', value: daily() }] }, APPS)).toThrow('IMPORT_STRAY_MAP_DAILY');
        expect(() => validateEnvelope({ ...envelope(daily()), facts: [...envelope(daily()).facts, { app: 'stray-map', key: 'other', value: { n: 1 } }] }, APPS)).toThrow('IMPORT_STRAY_MAP_DAILY');
        expect(() => validateEnvelope({ ...envelope(daily()), series: [{ app: 'stray-map', metric: 'newUsers', start: '2026-12-01', values: [1] }] }, APPS)).toThrow();
    });
});

describe('the stray-map-daily read script', () => {
    function fakeClient({ reasons = [], pairs = [] } = {}) {
        const calls = [];
        return { calls, query: async (text, params) => {
            calls.push({ text, params });
            if (/json_build_object/.test(text)) return { rows: [{ c: { asOf: String(READ), since: String(READ - 24 * H), animals: 12, animalsDeleted: 1, sightings: 3, reasons,
                pending: 4, pendingOver24h: 1, held: 2, heldOver24h: 1, rejected24h: 2, macRejected24h: 1, heavyDevices: 1, agentDevices: 1 } }] };
            if (/ST_DWithin/.test(text)) return { rows: pairs };
            return { rows: [] };
        } };
    }
    test('reads in one read-only snapshot with a time limit, and returns counts only', async () => {
        const client = fakeClient({ reasons: [['spam', 2], ['threat', 1], ['other', 1], ['weird_new_reason', 3]],
            pairs: [{ a: 'id-1', b: 'id-2' }, { a: 'id-2', b: 'id-3' }, { a: 'id-4', b: 'id-5' }, { a: 'id-5', b: 'id-4' }] });
        const value = await strayMapDailyBody(client, STRAY_REASONS, 10, 50, 5000, 'stray-map-agent');
        expect(client.calls[0].text).toBe('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        expect(client.calls[1].text).toMatch(/statement_timeout = 20000/);
        expect(client.calls.slice(2).every(c => /^\s*WITH /.test(c.text) && !/\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE)\b/i.test(c.text))).toBe(true);
        expect(value.reports).toEqual({ ...zeroReports(), spam: 2, threat: 1, other: 4 });
        expect(value.reportsUnlisted).toBe(3);
        expect(value.duplicates).toEqual({ groups: 2, records: 5, radiusM: 50, capped: false });   // 1-2-3 and 4-5
        expect(value.photos).toEqual({ pending: 4, pendingOver24h: 1, held: 2, heldOver24h: 1, rejected24h: 2, macRejected24h: 1 });
        expect(JSON.stringify(value)).not.toMatch(/id-\d/);                                       // the row IDs stay in the container
        expect(validateEnvelope(envelope(value), APPS).facts).toHaveLength(1);
    });
    test('the selected columns never include text, device IDs, coordinates or photo URLs in the result', () => {
        const src = strayMapDailyBody.toString(), result = src.slice(src.indexOf('SELECT json_build_object'), src.indexOf('AS c'));
        // every key of the one result object, and every value is a COUNT, a time, or the reason with its count
        expect([...result.matchAll(/'([a-zA-Z0-9]+)', /g)].map(m => m[1])).toEqual(['asOf', 'since', 'animals', 'animalsDeleted', 'sightings', 'reasons',
            'pending', 'pendingOver24h', 'held', 'heldOver24h', 'rejected24h', 'macRejected24h', 'heavyDevices', 'agentDevices']);
        // the Mac's verdicts: turned down automatically by the worker's route, never by a person (moderator) or the poster (2026-12-14)
        expect(src).toMatch(/COALESCE\(removal_source = 'automatic' AND auto_moderation_model LIKE 'mac-worker:%', false\) AS by_mac FROM photos\s+WHERE moderation_status = 'rejected' AND removal_source IS DISTINCT FROM 'user'\)/);
        expect(result).toMatch(/'macRejected24h', \(SELECT COUNT\(\*\)::int FROM reviewed r, win WHERE r\.by_mac AND r\.at >= win\.since AND r\.at < win\.until\)/);
        // waiting photos belong to a record; stuck ones have no automatic result after 24 hours, held ones have one (2026-12-13)
        expect(src).toMatch(/waiting AS \(SELECT created_at, auto_moderation_completed_at AS auto_done_at FROM photos WHERE moderation_status = 'pending' AND hidden_at IS NULL\s+AND \(animal_id IS NOT NULL OR sighting_id IS NOT NULL\)\)/);
        expect(result).toMatch(/'pendingOver24h', \(SELECT COUNT\(\*\)::int FROM waiting w, win WHERE w\.auto_done_at IS NULL AND w\.created_at < win\.since\)/);
        expect(result).toMatch(/'held', \(SELECT COUNT\(\*\)::int FROM waiting WHERE auto_done_at IS NOT NULL\)/);
        expect(result).toMatch(/'heldOver24h', \(SELECT COUNT\(\*\)::int FROM waiting w, win WHERE w\.auto_done_at IS NOT NULL AND w\.created_at < win\.since\)/);
        expect(result).toMatch(/json_build_array\(reason, n\)/);
        expect(result).not.toMatch(/description|reporter_name|details|moderator_note|url|storage_key|location/);
        const pairsSql = src.slice(src.indexOf('ST_DWithin') - 600, src.indexOf('LIMIT $2'));
        expect(pairsSql).toMatch(/SELECT n\.id::text AS a, k\.id::text AS b FROM/);                // only the two row IDs come back to the container
        expect(src).toMatch(/user_agent LIKE \$1/);
    });
    test('the source runs in the Stray Map container through the existing channel and scrubs failures', async () => {
        const backend = AGGREGATES.find(b => b.id === 'stray-map-daily');
        expect(backend.railway.projectId).toBe(AGGREGATES.find(b => b.id === 'stray-map').railway.projectId);
        const lines = [];
        const sandbox = { require: name => name === 'pg' ? { Client: class { connect() { throw new Error('postgres://secret@host'); } query() { return Promise.resolve(); } end() { return Promise.resolve(); } } } : require(name),
            console: { log: l => lines.push(l) }, process: { env: {}, exitCode: 0 } };
        vm.runInNewContext(backend.script('2026-12-11'), sandbox);
        await new Promise(r => setTimeout(r, 20));
        expect(lines).toEqual(['GIFT_RESULT {"error":"stray_map_daily_read_failed"}']);
    });
});

describe('stray-map view: daily section', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../aihankapps-hub/hub-stray-map.js'), 'utf8');
    const load = (lang = 'zh-Hant') => { const window = {}; vm.runInNewContext(source, { window, document: { documentElement: { lang } }, Date }); return window.HubStrayMap; };
    const render = (api, facts) => { const el = { innerHTML: '', querySelector: () => ({ focus: jest.fn() }) }; api.mount(el, api.fromFacts(facts, { ok: true }, NOW)); return el.innerHTML; };
    test('numbers per reason, photo review, heavy posting and duplicates are shown with the window', () => {
        const html = render(load(), { smDaily: { ...daily(), source: 'stray-map-daily' } });
        expect(html).toContain('每日違規與通報');
        expect(html).toContain('<th scope="row">威脅</th><td class="num">1</td>');
        expect(html).toContain('<th scope="row">其中理由不在名單內</th><td class="num">1</td>');
        expect(html).toContain('<th scope="row">超過一天沒有自動審核結果</th><td class="num">1</td>');
        expect(html).toContain('<th scope="row">疑似色情、等 Mac 判斷</th><td class="num">2</td>');
        expect(html).toContain('<th scope="row">等 Mac 判斷超過一天</th><td class="num">1</td>');
        expect(html).toContain('<th scope="row">審核沒通過的照片</th><td class="num">2</td></tr><tr><th scope="row">其中 Mac 判斷是色情</th><td class="num">1</td>');
        expect(render(load(), { smDaily: { ...daily({ photos: { pending: 4, pendingOver24h: 1, rejected24h: 2 } }), source: 'stray-map-daily' } })).not.toContain('等 Mac 判斷');
        expect(render(load(), { smDaily: { ...daily({ photos: { pending: 4, pendingOver24h: 1, held: 2, heldOver24h: 1, rejected24h: 2 } }), source: 'stray-map-daily' } })).not.toContain('其中 Mac 判斷是色情');
        expect(html).toContain('<th scope="row">張貼超過 10 筆的裝置</th><td class="num">1</td>');
        expect(html).toContain('統計區間（前 24 小時）');
    });
    test('missing, stale or foreign readings are not shown as zero; every locale has every new label', () => {
        expect(render(load(), {})).toContain('尚未匯入每日違規統計');
        expect(render(load(), { smDaily: { ...daily(), source: 'other' } })).toContain('尚未匯入每日違規統計');
        expect(render(load(), { smDaily: { ...daily({ asOf: NOW - 40 * H, since: NOW - 64 * H }), source: 'stray-map-daily' } })).toContain('每日統計超過一天沒有更新');
        const api = load();
        for (const locale of Object.keys(api.messages)) for (const key of ['dailyTitle', 'dPostsTitle', 'dReports', 'dPendingOld', 'dHeld', 'dHeldOld', 'dRejected', 'dMacRejected', 'dHeavy', 'dDup', ...STRAY_REASONS]) expect(api.messages[locale][key]).toBeTruthy();
        expect(render(load('en'), { smDaily: { ...daily(), source: 'stray-map-daily' } })).toContain('Daily violations and reports');
    });
});

describe('浪浪地圖每日回報 mail', () => {
    let dir;
    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-mail-')); fs.writeFileSync(path.join(dir, 'to'), 'owner@example.com\n'); });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
    const files = () => ({ toFile: path.join(dir, 'to'), stateFile: path.join(dir, 'state.json') });

    test('plain text with the fixed subject line, every count and the items over threshold', () => {
        const text = collect.strayMailText(daily());
        expect(text.split('\n')[0]).toBe('浪浪地圖每日回報');
        expect(text).toContain('統計區間：12/10 06:19 – 12/11 06:19（台北時間，前 24 小時）');
        expect(text).toContain('新通報：12（其中已刪除 1）');
        expect(text).toContain('檢舉：4（垃圾內容 1、威脅 1、其他 2）');
        expect(text).toContain('待審照片：4（超過一天沒有自動審核結果 1）\n其中疑似色情、等 Mac 判斷：2（超過一天 1）\n');
        expect(text).toContain('審核沒通過的照片：2（其中 Mac 判斷是色情 1）\n');
        // the Mac's own verdicts need no second look (2026-12-14): only the other one is listed
        expect(text).toContain('需要注意：嚴重檢舉 1 件、檢舉 3 件、照片沒通過審核 1 張、照片等 Mac 判斷超過一天 1 張、照片超過一天沒有自動審核結果 1 張、大量張貼的裝置 1 個、疑似重複標記 1 組（提醒）');
        const held = { pending: 4, pendingOver24h: 1, held: 2, heldOver24h: 1 };
        const mac = (rejected24h, macRejected24h) => collect.strayMailText(daily({ photos: { ...held, rejected24h, macRejected24h } })).split('\n').find(l => l.startsWith('需要注意：'));
        expect(mac(3, 3)).not.toMatch(/照片沒通過審核|Mac 判斷是色情/);
        expect(mac(5, 3)).toContain('照片沒通過審核 2 張');
        expect(mac(5, 3)).not.toContain('Mac 判斷是色情');
        expect(mac(5, 4)).toContain('照片沒通過審核 1 張、Mac 判斷是色情的照片 4 張（超過 3 張，Mac 可能判錯）');
        expect(mac(4, 4)).not.toContain('照片沒通過審核');
        // a reading from before the split lists all of them, as before
        const older = collect.strayMailText(daily({ photos: { ...held, rejected24h: 2 } }));
        expect(older).toContain('審核沒通過的照片：2\n');
        expect(older).toContain('照片沒通過審核 2 張');
        // held photos from today only are counted, not listed as needing attention (the hub card shows them)
        expect(collect.strayMailText(daily({ photos: { pending: 4, pendingOver24h: 1, held: 2, heldOver24h: 0, rejected24h: 2 } }))).not.toContain('照片等 Mac 判斷超過一天');
        const before = collect.strayMailText(daily({ photos: { pending: 4, pendingOver24h: 1, rejected24h: 2 } }));
        expect(before).toContain('待審照片：4（超過一天沒有自動審核結果 1）');
        expect(before).not.toContain('等 Mac 判斷');
        expect(collect.strayMailText(daily({ reports: zeroReports(), reportsUnlisted: 0, photos: { pending: 0, pendingOver24h: 0, held: 0, heldOver24h: 0, rejected24h: 0 },
            heavy: { devices: 0, threshold: 10, agentDevices: 0 }, duplicates: { groups: 0, records: 0, radiusM: 50, capped: false } }))).toContain('沒有達到違規門檻的項目。');
        expect(collect.strayMailText(null, 'no_result')).toContain('今天沒有讀到浪浪地圖的數字（no_result）');
    });
    test('Mail.app gets the address, subject and text as arguments, never inside the script', () => {
        let seen;
        const spawn = (cmd, args) => { seen = { cmd, args }; return { status: 0 }; };
        expect(collect.sendMail({ to: 'owner@example.com', subject: '浪浪地圖每日回報', body: 'a"b\nc' }, { spawn })).toEqual({ ok: true });
        expect(seen.cmd).toBe('/usr/bin/osascript');
        expect(seen.args.slice(-3)).toEqual(['owner@example.com', '浪浪地圖每日回報', 'a"b\nc']);
        expect(seen.args.filter((a, i) => seen.args[i - 1] === '-e').join('\n')).not.toMatch(/owner@|a"b/);
    });
    test('once a day; a failure notice is followed by a good mail the same day; no recipient means no mail', () => {
        const sent = [], send = m => { sent.push(m); return { ok: true }; };
        expect(collect.maybeSendStrayMail(null, 'no_result', { now: NOW, ...files(), send })).toEqual({ sent: true, ok: false });
        expect(collect.maybeSendStrayMail(null, 'no_result', { now: NOW + H, ...files(), send })).toEqual({ skipped: 'already_sent_today' });
        expect(collect.maybeSendStrayMail(daily(), null, { now: NOW + 2 * H, ...files(), send })).toEqual({ sent: true, ok: true });
        expect(collect.maybeSendStrayMail(daily(), null, { now: NOW + 3 * H, ...files(), send })).toEqual({ skipped: 'already_sent_today' });
        expect(collect.maybeSendStrayMail(daily(), null, { now: NOW + 24 * H, ...files(), send })).toEqual({ sent: true, ok: true });
        expect(sent.map(m => [m.to, m.subject])).toEqual(Array(3).fill(['owner@example.com', '浪浪地圖每日回報']));
        fs.writeFileSync(path.join(dir, 'to'), '');
        expect(collect.maybeSendStrayMail(daily(), null, { now: NOW + 48 * H, ...files(), send })).toEqual({ skipped: 'no_recipient' });
        expect(collect.maybeSendStrayMail(daily(), null, { now: NOW + 48 * H, ...files(), send: () => ({ ok: false, detail: 'x' }), toFile: path.join(dir, 'missing') })).toEqual({ skipped: 'no_recipient' });
    });
    test('the daily full run with --commit mails; hourly --only runs and dry runs do not; --mail forces, --no-mail stops', async () => {
        const backend = { ...AGGREGATES.find(b => b.id === 'stray-map-daily') };
        const run = target => target.service === 'eclaw' ? { value: { success: true, values: 0, facts: 1 } } : { value: { series: [], facts: [{ app: 'stray-map', key: 'smDaily', value: daily() }], notes: [] } };
        const other = { id: 'railway', name: 'Railway', apps: [], collect: async () => ({ value: { series: [], facts: [], notes: [] } }) };
        const calls = [];
        const go = argv => collect.main(argv, { run, log: () => {}, now: () => NOW, sources: [backend, other], mail: (v, e) => { calls.push(argv.join(' ')); return { sent: true, ok: !!v }; } });
        expect(await go(['--commit'])).toBe(0);
        await go(['--commit', '--only', 'railway']);
        await go([]);
        await go(['--commit', '--no-mail']);
        await go(['--only', 'stray-map-daily', '--mail']);
        expect(calls).toEqual(['--commit', '--only stray-map-daily --mail']);
    });
});
