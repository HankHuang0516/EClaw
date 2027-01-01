'use strict';
// Whose job an alert is: upkeep belongs to the Mac (no 「需要你處理」, no push); only what Hank alone can do is his.
const fs = require('fs'), path = require('path'), vm = require('vm');
const FILE = path.join(__dirname, '../../../tools/aihankapps-hub/triage.js'), { decideRule, withOwner } = require(FILE);
const NOW = Date.parse('2027-01-01T10:00:00+08:00'), at = h => NOW - h * 3600000;
const alert = (id, more = {}) => ({ id, type: id.split(/[.@]/)[0], severity: 'crit', title: id, detail: 'd', triage: null, since: at(7), ...more });
const page = (() => { const s = { window: {}, fetch: async () => {}, encodeURIComponent, Date }; vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-data.js'), 'utf8'), s); return s.window.HubData; })();
const waits = note => page.waitsForHank({ ref: 'human-x', state: 'human', note: 'n', ...note }, null);

// Every rule that hands an alert to Hank. A new one fails here until someone decides it is his; anything else uses mac().
const HANKS = ['問題回饋：帳號／付款／個資類', 'worker 金鑰或登入被拒', '浪浪地圖：嚴重檢舉'];
test('rules: only the listed titles are for Hank, the rest say whose they are', () => {
    const src = fs.readFileSync(FILE, 'utf8'), named = [...src.matchAll(/(?<![\w.])human\('([^']+)'/g)].map(m => m[1]);
    expect(named.sort()).toEqual([...HANKS].sort());
    expect((src.match(/(?<![\w.])human\((?!')/g) || []).length).toBe(2);   // mac() itself, and the recheck that repeats the same judgement
});

test.each([
    ['worker-off-demo.heartbeat@1', 'recheck-auto', {}], ['ops-stale', 'recheck-auto', {}], ['svc-down-demo', 'new', {}], ['svc-down-timehut-public', 'new', {}], ['deploy-demo', 'new', {}],
    ['space-demo', 'new', { basis: { percent: 94 } }], ['sm-photo-backlog', 'recheck-auto', {}], ['th-refused-demo.FILE_TOO_LARGE', 'new', { basis: { today: 12, recentCodes: [] } }],
])('%s is the Mac’s', (id, reason, more) => {
    const d = decideRule(alert(id, more), reason, [], NOW);
    if (d === null) return;   // the model reads this one
    expect(d).toMatchObject({ state: 'human', title: expect.stringMatching(/^Mac 處理：/) }); expect(d.ask).not.toMatch(/貼給 Claude/); expect(waits(d)).toBe(false);
});
test('「worker 還沒恢復」 stays the Mac’s on every recheck', () => {
    const d = decideRule(alert('worker-off-demo.heartbeat@1'), 'recheck-auto', [], NOW); expect(d.title).toBe('Mac 處理：worker 還沒恢復');
    expect(decideRule(alert('worker-off-demo.heartbeat@1', { title: d.title, triage: { state: 'human', ask: d.ask, note: d.note } }), 'recheck-human', [], NOW).title).toBe(d.title);
});
test('a rejected key and a severe report still go to Hank', () => {
    for (const a of [alert('worker-off-demo.worker_auth_problem@1'), alert('sm-report-severe')]) { const d = decideRule(a, 'new', [], NOW); expect(d.title).not.toMatch(/Mac/); expect(waits(d)).toBe(true); }
});
test('raise: a question is Hank’s, an unmarked one is the Mac’s, --owner decides', () => {
    const who = (title, ask, owner) => withOwner({ state: 'human', title, ask }, owner).title;
    for (const [t, a] of [['要不要搬', 'A 先搬（建議）\nB 先不要'], ['登出了', '請在視窗登入原本的帳號'], ['改稿', '回「可以」就發'], ['範圍', '要不要拿掉？B 先不用處理']]) expect(who(t, a)).toBe(t);
    for (const [t, a] of [['備份停了', '不用你處理，Mac 會看。'], ['新來源', '第三台沒有回報'], ['搬家卡住', '請把這則貼給 Claude']]) { expect(who(t, a)).toBe('Mac 處理：' + t); expect(waits({ title: who(t, a), ask: a })).toBe(false); }
    expect(who('備份停了', '查原因', 'hank')).toBe('備份停了'); expect(who('要不要搬', '請選 A 或 B', 'mac')).toBe('Mac 處理：要不要搬'); expect(who('值班處理：補發', '派人')).toBe('值班處理：補發');
    expect(() => who('x', 'y', 'muse')).toThrow();
});
