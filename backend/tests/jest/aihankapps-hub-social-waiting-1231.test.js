/**
 * 看板 #1231「有人在等」：同平台同一人之後已回就全部結掉、收尾類不用等、換代號同原句算同一人、
 * 【被問】之後可以回／已回結掉；對話原句解析成 talk（不帶帳號名）。全部虛構句子與代號。
 */
/* global describe, test, expect */
'use strict';
const social = require('../../aihankapps-hub-social');
const at = hm => Date.parse(`2026-12-27T${hm}:00+08:00`);
const NOW = at('20:00');
let nextId = 0;
const note = (when, text, actor = 'muse-7') => ({ id: ++nextId, card: 950, actor, note: text, at: at(when) });

describe('#1231 有人在等結案邏輯', () => {
    test('誤算一：15:59 寫有人回、16:01 已回（時間寫法不同）是同一件，不再顯示等很久', () => {
        const events = [
            note('16:00', '【有人回】Threads｜假代號甲｜15:59｜「假的提問一」'),
            note('16:22', '【有人回】Threads｜假代號甲｜16:01｜已回 16:22「假的回覆一」'),
        ];
        expect(social.read(events, NOW).waiting).toEqual([]);
    });
    test('誤算二：只回謝謝、寫收尾勿重回，不算在等', () => {
        for (const tail of ['收尾、勿重回', '不用回', '誤報', '收尾']) {
            const events = [note('17:00', `【有人回】IG｜假代號乙｜16:58｜「假的謝謝」｜${tail}`)];
            expect(social.read(events, NOW).waiting).toEqual([]);
        }
    });
    test('換了代號但原句相同算同一人：之後已回就結掉', () => {
        const events = [
            note('16:00', '【有人回】Threads｜假代號甲｜15:59｜「假的同一句」'),
            note('16:30', '【有人回】Threads｜假代號丙｜16:01｜「假的同一句」｜已回 16:22'),
        ];
        expect(social.read(events, NOW).waiting).toEqual([]);
    });
    test('已回時間早於那則不結掉（舊的已回不能抵新的提問）', () => {
        const events = [
            note('15:00', '【有人回】Threads｜假代號甲｜14:58｜已回 14:59'),
            note('16:00', '【有人回】Threads｜假代號甲｜15:59｜「假的新提問」'),
        ];
        const w = social.read(events, NOW).waiting;
        expect(w).toHaveLength(1);
        expect(w[0].since).toBe(at('15:59'));
    });
    test('【被問】之後有【可以回】或已回就結掉；沒有就等 Hank 決定', () => {
        const asked = note('17:44', '【被問】Threads｜假代號丁｜他說「假的問句」');
        const w = social.read([asked], NOW).waiting;
        expect(w).toHaveLength(1);
        expect(w[0]).toMatchObject({ kind: 'asked', needsHank: true });
        expect(w[0].why).toContain('等你決定');
        expect(social.read([asked, note('18:00', '【可以回】Threads｜假代號丁')], NOW).waiting).toEqual([]);
        expect(social.read([asked, note('18:00', '【有人回】Threads｜假代號丁｜17:44｜已回 17:58')], NOW).waiting).toEqual([]);
    });
    test('talk：對方與我們的原句分邊、標時間、新的在下面，不帶帳號名', () => {
        const events = [
            note('16:00', '【有人回】Threads｜假代號甲｜15:59｜「假的提問一」'),
            note('16:10', '【有人回】Threads｜假代號甲｜16:05｜「假的補充二」'),
        ];
        const [w] = social.read(events, NOW).waiting;
        expect(w.talk).toEqual([
            { side: 'them', at: at('15:59'), text: '假的提問一' },
            { side: 'them', at: at('16:05'), text: '假的補充二' },
        ]);
        expect(JSON.stringify(w.talk)).not.toContain('假代號甲');
        expect(w.why).toBeTruthy();
    });
    test('沒有記到對話：talk 空陣列，不編句子', () => {
        const [w] = social.read([note('16:00', '【有人回】IG｜假代號戊｜15:59｜問加入方式')], NOW).waiting;
        expect(w.talk).toEqual([]);
    });
});

describe('#1231 有人在等彈窗（畫面）', () => {
    const fs = require('fs'), path = require('path');
    const { openTab } = require('./helpers/mini-dom');
    const root = path.resolve(__dirname, '../..');
    const file = name => fs.readFileSync(path.join(root, name), 'utf8');
    test('點一列跳視窗三塊齊全、返回鍵關閉、關閉鈕關閉、不連到卡片', async () => {
        const facts = social.read([
            { id: 1, card: 950, actor: 'muse-7', at: at('17:44'), note: '【被問】Threads｜假代號丁｜他說「假的問句」' },
            { id: 2, card: 950, actor: 'muse-7', at: at('18:30'), note: '【有人回】IG｜假代號甲｜18:28｜「假的提問」' },
            { id: 3, card: 950, actor: 'muse-7', at: at('19:10'), note: '【有人回】Threads｜假代號戊｜19:08｜問加入方式' },
        ], at('20:05'));
        facts.listing = null;
        const tab = openTab({ ids: ['view'], now: () => at('20:05'),
            globals: { innerHeight: 800, getComputedStyle: () => ({ top: '52px' }) },
            fetch: async () => ({ ok: true, status: 200, headers: { get: () => '"v"' }, json: async () => ({ social: facts }) }) });
        tab.load(file('aihankapps-hub/hub-social.js'), (document, El) => {
            El.prototype.getBoundingClientRect = function () { return { top: 0, height: 60, left: 0, width: 10 }; };
            El.prototype.getAttribute = function (k) { return this.attrs[k] ?? null; };
            El.prototype.removeAttribute = function (k) { delete this.attrs[k]; };
            El.prototype.contains = function (x) { return this === x || this.all().includes(x); };
            document.createElementNS = (_, t) => new El(t);
            document.documentElement = { scrollHeight: 99999 };
        });
        const el = tab.get('view');
        const api = tab.window.HubSocial.mount(el);
        for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
        const rows = el.querySelectorAll('.so-w');
        expect(rows).toHaveLength(3);
        expect(rows[0].tagName).toBe('BUTTON'); // 不再是連到 #950 的連結
        rows[0].click();
        const dialog = tab.document.querySelector('.so-wait-dialog');
        expect(dialog.open).toBe(true);
        for (const s of ['對話', '假的問句', '為什麼這樣處理', '等你決定', '下次什麼時候回', '等你點頭', '去警示頁決定', '看原始紀錄'])
            expect(dialog.textContent).toContain(s);
        tab.back(); // 返回鍵關視窗
        expect(dialog.open).toBe(false);
        rows[1].click();
        expect(dialog.open).toBe(true);
        expect(dialog.textContent).toContain('20:15，muse-1'); // 下一棒從接力表算
        dialog.querySelector('.so-wait-close').click();
        expect(dialog.open).toBe(false);
        rows[2].click();
        expect(dialog.textContent).toContain('這則沒有記下對話');
        api.dispose();
    });
});

describe('#1231 Hank #576 逾時標示與通知判定', () => {
    const waitingAt = minutes => {
        const since = NOW - minutes * 60000;
        const d = new Date(since + 8 * 3600000);
        const hm = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
        return social.read([{ id: 1, card: 950, actor: 'muse-7', at: since, note: `【有人回】Threads｜假代號甲｜${hm}｜「假的提問」` }], NOW);
    };
    test.each([[59, 0], [60, 0], [61, 1], [119, 1], [120, 1], [121, 2]])('等 %i 分 → 逾時等級 %i（超過才算）', (min, level) => {
        const f = waitingAt(min);
        expect(f.waiting[0].overdue).toBe(level);
        expect(f.overdueNotices.map(n => n.level)).toEqual(level ? [level] : []);
    });
    test('逾 2 小時通知內容含等多久、卡在哪、已做什麼；同一人同一門檻去重只一則', () => {
        const f = waitingAt(121);
        const dup = social.overdueNotices([...f.waiting, ...f.waiting], NOW);
        expect(dup).toHaveLength(1);
        expect(dup[0]).toMatchObject({ level: 2, platform: 'Threads', card: 950 });
        expect(dup[0].waitedMinutes).toBe(121);
        expect(dup[0].why).toBeTruthy();
        expect(dup[0].did).toBeTruthy();
        expect(dup[0].key).toContain('Threads');
    });
    test('已回、收尾、等他回不觸發', () => {
        const done = social.read([note('17:00', '【有人回】Threads｜假代號甲｜16:59｜「假的提問」｜已回 17:05')], NOW);
        expect(done.overdueNotices).toEqual([]);
        const closed = social.read([note('17:00', '【有人回】Threads｜假代號乙｜16:59｜「假的謝謝」｜收尾、勿重回')], NOW);
        expect(closed.overdueNotices).toEqual([]);
        // 最後一句是我們回的＝等他回，不觸發
        const theirs = social.overdueNotices([{ kind: 'reply', who: '假代號丙', platform: 'IG', since: NOW - 180 * 60000, card: 950, talk: [{ side: 'us', at: NOW - 170 * 60000, text: '假的回覆' }], why: '等他下一句' }], NOW);
        expect(theirs).toEqual([]);
    });
});

test('去警示頁、看原始紀錄：只關視窗，不同時退回上一步', () => {
    const js = require('fs').readFileSync(require('path').join(__dirname, '../../aihankapps-hub/hub-social.js'), 'utf8');
    for (const name of ['a', 'raw']) expect(js).toMatch(new RegExp('\\b' + name + "\\.addEventListener\\('click', \\(\\) => closeWait\\(true\\)\\)"));
});
