/**
 * 看板 #1205 社群平台管理總表：把看板上固定格式的留言讀成數字、15 分鐘接力、依題目整理的排程、頂部目錄。
 * 全部假資料。更正主辦人投稿的社團連結在 aihankapps-coop-gaps.test.js（那一份也用真的 PostgreSQL 跑）。
 */
/* global describe, test, expect, jest, beforeEach */
'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('./helpers/local-supertest');
const { openTab } = require('./helpers/mini-dom');
const social = require('../../aihankapps-hub-social');
const ops = require('../../aihankapps-hub-ops');
const mailbox = require('../../aihankapps-hub-mailbox');

const root = path.resolve(__dirname, '../..');
const file = name => fs.readFileSync(path.join(root, name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const at = (hm, day = '27') => Date.parse(`2026-12-${day}T${hm}:00+08:00`);
const NOW = at('15:05');
let nextId = 0;
const note = (card, when, text, actor = 'muse-7') => ({ id: ++nextId, card, actor, note: text, at: at(when) });
const relay = (when, slot, muse, rest) => note(950, when, `【接力 ${slot} ${muse}】${rest}`, muse);
const FULL = '臉書 0｜申請 0｜待審 0｜Threads 2（已回 2）｜IG －｜YT －｜TikTok －｜海巡 1｜交給下一棒：無';

describe('#1205 看板留言讀成數字', () => {
    test('共好圈人數分項：臉書總數和會員數不同要看得出差在哪；格式說明不算；總數變了照接力那棒（#1337）', () => {
        const line = '【社團人數】總 30｜有點數 20｜等補三題 5｜管理 2｜我們自己的帳號 1｜不明 2';
        const group = (...events) => social.read(events, NOW).group;
        // 看板卡 1347：人數列附 I3 數字核對列（分項和＝總數、全對彙總＋時間）
        expect(group(note(950, '12:00', line))).toEqual({ total: 30, points: 20, fill: 5, admin: 2, own: 1, unknown: 2, seenTotal: 30, seenAt: at('12:00'), at: at('12:00'),
            invariantCheck: { at: '2026-12-27T04:00:00.000Z', checked: 1, unchecked: 0, ok: true, rows: [
                { id: 'I3', name: '社團人數＝有點數＋等補＋管理＋自己＋不明', written: 30, computed: 30, diff: 0, owner: 'muse-7', ok: true,
                    detail: 'recorded=30 breakdown sum=30 external=30 explained=2' },
                { id: 'summary', name: '數字核對', written: 1, computed: 1, diff: 0, owner: 'muse-17', ok: true,
                    detail: '查了 1 項、都對 2026-12-27T04:00:00.000Z' }] } });
        expect(group(note(950, '12:00', '臉書總30｜管理員版主2（粉專1個人1）｜已補三題有點數20（都對得到）｜已核准未補5（申請者A）｜其他3位個人成員'))).toMatchObject({ total: 30, points: 20, fill: 5, admin: 2, unknown: 3 });
        expect(group(note(950, '12:00', line, 'commander'), note(950, '12:01', '【社團人數】總 N｜有點數 N'))).toBeNull();
        // 有數字但缺欄位：照收並寫「沒查到」、不算通過（看板卡 1347），不整列消失
        const partial = group(note(950, '12:02', '【社團人數】總 30｜有點數 20'));
        expect(partial).toMatchObject({ total: 30, points: 20, fill: null, admin: null });
        expect(partial.invariantCheck.ok).toBe(false);
        expect(partial.invariantCheck.rows[0].detail).toContain('最新一則缺 等補三題、管理');
        // 缺欄位那則不蓋掉上一筆完整的數字（Mac 2026-12-29），只在 invariantCheck 寫缺哪幾欄
        const kept = group(note(950, '12:00', line), note(950, '12:02', '【社團人數】有點數 20'));
        expect(kept).toMatchObject({ total: 30, points: 20, fill: 5, admin: 2 });
        expect(kept.invariantCheck.rows[0].detail).toContain('最新一則缺 總、等補三題、管理');
        expect(group(note(954, '12:00', line), relay('14:03', '14:00', 'muse-7', '臉書 0｜申請 0｜待審 0｜社團人數 31｜海巡 0'))).toMatchObject({ total: 30, seenTotal: 31, seenAt: at('14:03') });
    });
    test('接力：沒看的「－」是空的，不是 0；讀不到也不是 0', () => {
        const [b] = social.read([relay('14:03', '14:00', 'muse-7', '臉書 0｜Threads 讀不到｜IG －｜海巡 2｜交給下一棒：看待審那篇')], NOW).relay.batons;
        expect(b).toMatchObject({ slot: at('14:00'), by: 'muse-7', next: '看待審那篇' });
        expect(b.seen.fb).toEqual({ n: 0 });
        expect(b.seen.ig).toEqual({ n: null });
        expect(b.seen.threads).toEqual({ n: null, note: '讀不到' });
        expect(b.seen.patrol.n).toBe(2);
        expect(b.seen.yt).toBeUndefined();
    });
    test('先寫警告的不算則數：後面的數字是時間，不是看到幾則', () => {
        for (const text of ['警告', '警告未查完', '警告，15:00 再看', '警告 3 小時後再看']) {
            const facts = social.read([relay('14:23', '14:15', 'muse-1', '臉書 0｜YT ' + text + '｜海巡 0')], NOW);
            expect(facts.relay.batons[0].seen.yt).toEqual({ n: null, note: text });
            expect(facts.today.replied.YouTube).toBeUndefined();
        }
        const [b] = social.read([relay('14:03', '14:00', 'muse-7', 'Threads 2（已回 2）｜YT 0（警告已解除）')], NOW).relay.batons;
        expect([b.seen.threads.n, b.seen.yt.n]).toEqual([2, 0]);
    });
    test('有人在等：照等多久排；處理完、或之後看過是 0，就不再列', () => {
        const events = [note(954, '14:20', '【入社申請】申請者 B｜14:10 送出｜處理中'), note(950, '14:40', '【有人回】IG｜假帳號一｜13:50｜問怎麼加入')];
        expect(social.read(events, NOW).waiting.map(w => [w.kind, w.who, w.since])).toEqual([['reply', '假帳號一', at('13:50')], ['join', '申請者 B', at('14:10')]]);
        const later = [...events, note(954, '14:50', '【入社申請】申請者 B｜14:10 送出｜已放行'), note(950, '14:55', '【有人回】IG｜假帳號一｜13:50｜已回 14:54')];
        expect(social.read(later, NOW).waiting).toEqual([]);
        expect(social.read([events[0], relay('15:01', '15:00', 'muse-7', FULL)], NOW).waiting).toEqual([]);
    });
    test('格式說明、改卡面附的舊文字、Mac 寫的範例，都不是有人在等', () => {
        expect(social.read([note(950, '14:00', '【有人回】平台｜對方帳號｜幾點｜內容', 'commander'), note(950, '14:00', '【有人回】Threads｜帳號｜14:00｜內容'),
            note(954, '14:00', '改卡面（原文）\n【入社申請】申請者 Z｜13:00 送出'), note(954, '14:01', '【入社申請】有人申請就照這個格式寫')], NOW).waiting).toEqual([]);
    });
    test('海巡：卡上寫的總數加上之後每一棒的；昨天的只留上限，今天沒有紀錄是空的', () => {
        const today = social.read([note(971, '12:00', '今日共好圈海巡留言 6/12（帶社團 3/4）\nThreads 今天第 1/2 位'), relay('14:03', '14:00', 'muse-7', FULL)], NOW).today;
        expect(today.patrol.Threads).toMatchObject({ n: 7, cap: 12, invite: 3 });
        expect(today.dm.Threads).toMatchObject({ n: 1, cap: 2 });
        expect(today.replied.Threads.n).toBe(2);
        const y = { ...note(971, '12:00', '今日共好圈海巡留言 6/12'), at: at('12:00', '26') };
        expect(social.read([y], NOW).today.patrol.Threads).toEqual({ n: null, cap: 12 });
    });

    const SECRET = 'fake-only-jwt-secret-for-social-tests';
    function api() {
        const rows = [], pool = { rows, query: jest.fn(async (sql, args = []) => {
            if (/^\s*(CREATE|ALTER)/.test(sql)) return { rows: [] };
            if (/MAX\(id\)/.test(sql)) return { rows: [{ last: rows.reduce((m, r) => Math.max(m, r.id), 0) }] };
            if (/FROM aihankapps_hub_task_events/.test(sql)) return { rows: rows.filter(r => args[0].includes(r.card)).map(r => ({ id: r.id, task_id: r.card, actor: r.actor, note: r.note, at: new Date(r.at) })) };
            if (/FROM aihankapps_hub_ops_ingest/.test(sql)) return { rows: [] };
            throw new Error('unmocked SQL: ' + sql);
        }) };
        const app = express(), router = express.Router();
        ops.mount(router, { getPool: () => pool, secret: SECRET, version: '1', isAdmin: async () => false, disabled: new Set(), now: () => NOW, log: { error: jest.fn() } });
        app.use('/hub', router);
        const auth = { Authorization: 'Bearer ' + mailbox.passcode(SECRET, 'muse-3', '1') };
        return request(app).then(client => ({ rows, fullReads: () => pool.query.mock.calls.filter(c => /SELECT id, task_id/.test(c[0])).length, get: headers => client.get('/hub/ops/social').set({ ...auth, ...headers }), out: () => client.get('/hub/ops/social') }));
    }
    test('GET /ops/social：沒登入 401；沒變動回 304；有新留言才重送', async () => {
        const { rows, get, out, fullReads } = await api();
        await out().expect(401);
        rows.push(relay('14:03', '14:00', 'muse-7', FULL));
        const first = await get().expect(200);
        expect(first.body.social).toMatchObject({ listing: null, relay: { batons: [{ by: 'muse-7' }] } });
        expect(first.headers['cache-control']).toBe('private, no-cache');
        await get({ 'If-None-Match': first.headers.etag }).expect(304);
        expect(fullReads()).toBe(1); // 沒有新留言就不再讀全文
        rows.push(relay('14:17', '14:15', 'muse-1', FULL));
        expect((await get({ 'If-None-Match': first.headers.etag }).expect(200)).body.social.relay.batons).toHaveLength(2);
    });
});

describe('#1205 失敗的排程帶原因', () => {
    const body = fail => ({ at: NOW, muses: { 'muse-1': { readAt: NOW, why: null, items: [{ name: '假排程', what: '假工作', platforms: ['IG'], social: true, on: true, last: '失敗', lastAt: NOW, nextAt: null, ...fail }] } } });
    const clean = fail => ops.cleanMuseSchedules(body(fail)).muses['muse-1'].items[0];
    test('沒有 fail 的舊資料照收，格式不變；有的留下原因和補做', () => {
        expect(clean({})).not.toHaveProperty('fail');
        expect(clean({ fail: { id: 'S-1', at: NOW, why: '假原因', doneAt: NOW + MIN, doneBy: 'card', result: null, closed: true, other: 'x' } }).fail)
            .toEqual({ id: 'S-1', at: NOW, why: '假原因', doneAt: NOW + MIN, doneBy: 'card', result: null, closed: true, alert: null, closedAt: null, waitAt: null, prevClosedAt: null });
        expect(clean({ fail: { at: NOW, doneBy: '別的' } }).fail).toMatchObject({ doneBy: null, doneAt: null, closed: false });
        expect(() => clean({ fail: 'x' })).toThrow('OPS_SHAPE');
    });
});

describe('#1205 畫面', () => {
    let tab, S, H, facts, sched;
    const item = extra => ({ name: '假排程', what: '假工作', platforms: ['Threads'], social: true, kind: '巡檢', card: 971, rule: '每2小時', once: false, on: true, nextAt: NOW + HOUR, lastAt: NOW - HOUR, last: '成功', ...extra });
    const data = (items, extra = {}) => ({ at: NOW, muses: { 'muse-1': { readAt: NOW, why: null, items }, ...extra } });
    beforeEach(() => {
        facts = social.read([relay('14:03', '14:00', 'muse-7', FULL), relay('14:47', '14:45', 'muse-1', FULL)], NOW); facts.listing = null;
        facts.relay.since = at('14:00'); sched = data([item()]);
        const setup = (document, El) => {
            El.prototype.getBoundingClientRect = function () { return { top: (this.y || 0) - tab.window.scrollY, height: 60, left: 0, width: 10 }; };
            El.prototype.getAttribute = function (k) { return this.attrs[k] ?? null; };
            El.prototype.insertBefore = function (n, ref) { this.append(n); this.children = this.children.filter(c => c !== n); this.children.splice(this.children.indexOf(ref), 0, n); return n; };
            El.prototype.removeAttribute = function (k) { delete this.attrs[k]; };
            El.prototype.contains = function (x) { return this === x || this.all().includes(x); };
            document.createElementNS = (_, t) => new El(t);
            document.documentElement = { scrollHeight: 99999 };
        };
        const get = url => (/ops\/social$/.test(url) ? { social: facts } : { schedules: sched });
        tab = openTab({ ids: ['view'], now: () => NOW, globals: { scrollBy: () => {}, innerHeight: 800, getComputedStyle: () => ({ top: '52px' }) },
            fetch: jest.fn(async url => ({ ok: true, status: 200, headers: { get: () => '"v"' }, json: async () => get(url) })) });
        tab.load(file('aihankapps-hub/hub-social.js') + '\n' + file('aihankapps-hub/hub-schedules.js'), setup);
        S = tab.window.HubSchedules; H = tab.window.HubSocial;
        tab.window.scrollTo = (x, y) => { tab.window.scrollY = typeof x === 'object' ? x.top : y; };
    });
    const settled = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
    const view = async mount => { const el = tab.get('view'); el.replaceChildren(); const back = mount(el); await settled(); return { el, back }; };

    test('接力：做了、沒有紀錄、進行中、還沒到分得開；開始之前的不算漏', () => {
        const r = H.relayNow(facts.relay, NOW), state = hm => r.slots.find(s => s.at === at(hm)).state;
        expect([state('08:00'), state('14:00'), state('14:15'), state('14:30'), state('14:45'), state('15:00'), state('15:15')]).toEqual(['none', 'ok', 'bad', 'bad', 'ok', 'now', 'next']);
        expect(r.missed.map(s => s.who)).toEqual(['muse-1', 'muse-7']);
        expect(H.hm(r.last.at)).toBe('14:45'); expect(H.hm(r.next.at)).toBe('15:15');
        expect(H.relayNode(facts.relay, NOW).querySelectorAll('.so-who').map(n => n.textContent)).toEqual(['muse-7', 'muse-1']);
    });

    test('同一件事好幾條排程合成一題；登入檢查不放在接力底下', () => {
        const t = S.topics(data([item({ name: '#971 Threads 海巡 9:00' }), item({ name: '#971 Threads 海巡 21:00' }), item({ name: 'Login check', what: '登入', card: 950, platforms: ['Threads', 'IG', '臉書'] }), item({ name: '#950 社群接力', card: 950 })]), NOW);
        expect(plain(t.list.map(x => [x.group, x.title, x.items.length]))).toEqual([['relay', '社群接力', 1], ['coop', 'Threads 海巡', 2], ['other', '五站登入檢查', 1]]);
    });

    const bad = (name, fail) => item({ name, card: 1071, last: '失敗', lastAt: NOW - HOUR, fail });
    const fixed = { at: NOW - HOUR, why: '假的原因', doneAt: NOW - 50 * MIN, doneBy: 'card', result: null, closed: false };
    test('失敗：沒補好的才算失敗；別輪的紀錄不能拿來抵', () => {
        const count = fail => S.topics(data([bad('a', fail)]), NOW).fails.length;
        expect([count(undefined), count({ ...fixed, doneAt: null }), count(fixed), count({ ...fixed, doneAt: null, closed: true }), count({ ...fixed, at: NOW - DAY })]).toEqual([1, 1, 0, 0, 1]);
        expect(S.groupItems([bad('a', fixed)])[0].mended).toBe(true);
        expect(S.groupItems([bad('a')])[0].mended).toBeUndefined();
    });
    test.each([['還沒查到', undefined, ['還沒查到原因', '還沒查到有沒有補做'], 'is-bad'], ['還沒補', { ...fixed, doneAt: null }, ['假的原因', '還沒補做'], 'is-bad'],
        ['排程重新打開', { ...fixed, doneBy: null }, ['今天 14:15 已經恢復'], 'is-fixed'],
        ['補好了', fixed, ['假的原因', '今天 14:15 看板上有做完的紀錄'], 'is-fixed']])('點開失敗的那一件看得到原因和有沒有補做：%s', async (_, fail, words, mark) => {
        sched = data([bad('a', fail)]); S.openTopic('coop|主辦人投稿');
        const { el } = await view(e => S.mount(e));
        for (const w of words) expect(el.querySelector('.agt-why').textContent).toContain(w);
        expect(el.querySelector('.agt-ms').querySelectorAll('.' + mark)).toHaveLength(1);
        expect(el.querySelectorAll('.agt-fail')).toHaveLength(mark === 'is-bad' ? 1 : 0);
    });

    describe('#1322 失敗標記跟著警示走', () => {
        const YDAY = at('08:08', '26'), NEXT = at('08:08', '28');
        const run = (fail, extra) => item({ name: 'a', card: 1071, last: '失敗', lastAt: YDAY, nextAt: NEXT, ...extra, fail: { id: 'S-1', at: YDAY, why: '假的原因', doneAt: null, doneBy: null, result: null, closed: false, alert: true, closedAt: null, waitAt: null, prevClosedAt: null, ...fail } });
        const today = { lastAt: at('08:08'), nextAt: NEXT };
        const board = async i => { sched = data([ops.cleanMuseSchedules(data([i])).muses['muse-1'].items[0]]); S.openTopic('coop|主辦人投稿'); return (await view(e => S.mount(e))).el; };
        test('昨天失敗、警示還開著：不算現在失敗，寫得出是哪一次、等哪一輪驗證', async () => {
            const t = S.topics(data([run({ doneAt: YDAY + HOUR, doneBy: 'card', waitAt: NEXT })]), NOW);
            expect(t.fails).toHaveLength(0); expect(t.waits).toHaveLength(1);
            expect(t.waits[0].text).toMatch(/^昨天 08:08 那次，事情已做完，等明天 08:08 驗證$/);
            const el = await board(run({ waitAt: NEXT }));
            expect(el.querySelector('.agt-ms').querySelectorAll('.is-bad')).toHaveLength(0);
            expect(el.querySelector('.agt-fail').textContent).toContain('1 件之前失敗，處理中');
            expect(el.querySelector('.agt-why').textContent).toContain('明天 08:08 那一輪正常就結案');
        });
        test('今天剛失敗、或沒有連到警示的：還是紅字', () => {
            const count = i => { const t = S.topics(data([i]), NOW); return [t.fails.length, t.waits.length]; };
            expect(count(run({ at: at('08:08') }, today))).toEqual([1, 0]);
            expect(count(run({ alert: false }))).toEqual([1, 0]);
            expect(count(run({}))).toEqual([0, 1]);
        });
        test('警示結案：兩邊都不列，紀錄還在而且寫幾點結案；停用的也不算現在失敗', async () => {
            const t = S.topics(data([run({ closed: true, closedAt: at('09:30') })]), NOW);
            expect([t.fails.length, t.waits.length]).toEqual([0, 0]);
            const el = await board(run({ closed: true, closedAt: at('09:30') }));
            expect(el.querySelector('.agt-why').textContent).toContain('今天 09:30 已經結案'); expect(el.querySelectorAll('.agt-fail')).toHaveLength(0);
            expect(S.topics(data([run({}, { on: false, nextAt: null })]), NOW).fails).toHaveLength(0);
        });
        test('結案後又失敗：紅字，寫幾點結案、幾點又發生', async () => {
            const again = run({ at: at('08:08'), prevClosedAt: at('12:00', '26') }, today);
            const [f] = S.topics(data([again]), NOW).fails; expect(f.text).toContain('昨天 12:00 結案，今天 08:08 又發生');
            expect((await board(again)).querySelector('.agt-why').textContent).toContain('昨天 12:00 結案，今天 08:08 又發生');
        });
    });

    test('依 muse 的原本排法還在，按一下就切過去', async () => {
        const { el } = await view(e => S.mount(e));
        expect(el.querySelectorAll('.agt')).toHaveLength(1);
        el.querySelectorAll('button').find(b => b.dataset.key === 'seg:muse').click();
        expect(el.querySelectorAll('.ags-m')).toHaveLength(1);
        expect(el.querySelectorAll('.ags-table').length).toBeGreaterThan(0);
    });

    test('目錄：點了到那一區，連點兩區，返回一次就回到原本的位置', () => {
        const nodes = [100, 3000, 9000].map(y => { const n = tab.document.createElement('section'); n.y = y; return n; });
        const bar = H.jumpBar('假目錄', nodes.map((n, i) => ({ icon: 'sum', name: '區' + i, find: () => n })));
        tab.window.scrollY = 1234;
        const [, b, c] = bar.node.querySelectorAll('button');
        b.click(); expect(tab.window.scrollY).toBe(3000 - 120);
        c.click(); expect(tab.window.scrollY).toBe(9000 - 120);
        tab.emit('scroll'); expect(c.attrs['aria-current']).toBe('location'); expect(b.attrs['aria-current']).toBeUndefined();
        tab.back(); expect(tab.window.scrollY).toBe(1234);
        bar.count(1, 2); expect(b.querySelector('em').textContent).toBe('2');
        bar.count(1, 0); expect(b.querySelector('em')).toBeNull();
        bar.dispose();
    });

    test('總表：先寫有沒有人在等；共好圈等著的一起排，等最久的第一', async () => {
        let api;
        const { el } = await view(e => { api = H.mount(e); return api; });
        expect(el.querySelector('.so-hero').textContent).toContain('現在沒有人在等');
        expect(el.querySelector('.so-trouble').textContent).toContain('接力沒有紀錄 2 棒');
        expect(el.querySelectorAll('tr')).toHaveLength(7); // 標題列＋Threads、IG、臉書、X、YouTube、TikTok
        facts.waiting = [{ kind: 'join', who: '申請者 B', platform: '臉書', since: NOW - 10 * MIN, card: 954 }];
        api.setCoop({ members: 3, busy: true, submissions: [], appeals: [], pending: [{ at: new Date(NOW - 40 * MIN).toISOString(), displayName: '假社員' }] });
        expect(el.querySelectorAll('.so-w').map(n => n.textContent)).toEqual(['假社員回饋等給點40 分', '申請者 B入社申請10 分']);
        expect(el.querySelector('.so-hero').textContent).toContain('等最久 40 分');
        api.dispose();
    });

    test('幾分鐘沒看才變黃：YouTube 一天三次、TikTok 一小時一次，其他照每 15 分鐘', async () => {
        const row = async (key, name, ago, rest = '0') => {
            const label = { fb: '臉書', yt: 'YT', tt: 'TikTok' }[key];
            facts.relay.batons = social.read([relay('08:03', '08:00', 'muse-7', label + ' ' + rest)], NOW).relay.batons;
            facts.relay.batons[0].at = NOW - ago * MIN;
            let api; const { el } = await view(e => { api = H.mount(e); return api; });
            const small = el.querySelectorAll('tr').find(r => r.textContent.includes(name)).querySelector('small'); api.dispose();
            return small.className;
        };
        expect([await row('fb', '臉書', 44), await row('fb', '臉書', 46)]).toEqual(['is-ok', 'is-warn']);
        expect([await row('yt', 'YouTube', 46), await row('yt', 'YouTube', 310), await row('yt', 'YouTube', 331)]).toEqual(['is-ok', 'is-ok', 'is-warn']);
        expect([await row('tt', 'TikTok', 70), await row('tt', 'TikTok', 81)]).toEqual(['is-ok', 'is-warn']);
        expect([await row('yt', 'YouTube', 10, '警告，15:00 再看'), await row('yt', 'YouTube', 10, '0（警告已解除）'), await row('yt', 'YouTube', 10, '0（沒有警告）')]).toEqual(['is-bad', 'is-ok', 'is-ok']);
    });
    test('YT 警告：算有問題；之後沒看的棒不會把它蓋掉，真的看過才消', async () => {
        const trouble = async lines => {
            facts.relay = { ...social.read(lines, NOW).relay, since: at('15:00') };
            let api; const { el } = await view(e => { api = H.mount(e); return api; });
            const box = el.querySelector('.so-trouble'); api.dispose(); return box ? box.textContent : '';
        };
        const warn = relay('14:23', '14:15', 'muse-1', '臉書 0｜YT 警告'), skip = relay('14:34', '14:30', 'muse-7', '臉書 0｜YT －');
        expect(await trouble([warn, skip])).toContain('YouTube警告');
        expect(await trouble([warn, skip, relay('15:03', '15:00', 'muse-7', '臉書 0｜YT 0')])).not.toContain('YouTube');
        const [b] = social.read([warn], NOW).relay.batons, node = H.relayNode({ ...facts.relay, batons: [b] }, NOW);
        const cell = node.querySelectorAll('.so-seen').find(n => /YouTube/.test(n.getAttribute('aria-label')));
        expect([cell.textContent, cell.className, cell.getAttribute('aria-label')]).toEqual(['!', 'so-seen is-bad', 'YouTube 有問題 警告']);
    });

    test('名字當文字放，不組 HTML；頁面有載入、在排程之前；網址和原本的一樣', () => {
        expect(file('aihankapps-hub/hub-social.js')).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
        const html = file('aihankapps-hub/index.html');
        expect(html.indexOf('hub-social.js')).toBeGreaterThan(0);
        expect(html.indexOf('hub-social.js')).toBeLessThan(html.indexOf('hub-schedules.js'));
        expect(html).toContain('hub-social.css');
        // 看板卡 1359：九入口改五分區，社群總表在 PAGES 是應用區子頁（區／名稱／圖示），不再是 VIEWS 的 [名稱, 圖示]。
        expect(file('aihankapps-hub/hub-app.js')).toContain("'coop-admin': ['apps-zone', '社群總表', 'kpi']");
    });
});
