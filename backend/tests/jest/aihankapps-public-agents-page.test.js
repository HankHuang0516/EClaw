/**
* 公開版 Agent 動態的頁面 /AiHankApps/agents/（看板 #197 更正 #131）：跟中樞同一張圖、同一份渲染框架。
* 這一頁只讀公開端點（遮蔽過的任務流在內），一分鐘最多讀一次，分頁看不到時不讀；
* 星圖、總覽、任務流由共用檔案 backend/public/AiHankApps/shared/agents-constellation.js 畫，
* 中樞頁載入的是同一份。中文句子是伺服器寫的固定句型（事件原文照樣顯示）。
* Synthetic data only; every private-looking value here is made up.
*/
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const pub = require('../../aihankapps-public-agents');
const { NOW, MIN, HOUR, SECRET, ACCOUNTS, rich} = require('./__fixtures__/public-agents-snapshot');

const DIR = path.join(__dirname, '../../public/AiHankApps/agents');
const SHARED = path.join(__dirname, '../../public/AiHankApps/shared');
const read = name => fs.readFileSync(path.join(DIR, name), 'utf8');
const readShared = name => fs.readFileSync(path.join(SHARED, name), 'utf8');
const plain = v => JSON.parse(JSON.stringify(v));

// Compact tasks shaped like hubTasks.loadCompact returns them (private-looking content).
function tasks() {
return [
{ id: 197, title: 'Agent 動態兩處 100% 同圖，公開頁工作流卡資訊亂碼遮蔽', status: 'coding',
assigned: 'muse-2', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10', priority: 'P1',
updatedAt: NOW - 5 * MIN, lastEventAt: NOW - MIN,
events: [{ actor: 'muse-2', from: 'claimed', to: 'coding', note: '收到，開始做。PR 見 https://github.com/HankHuang0516/EClaw/pull/999 ' + SECRET, at: NOW - MIN}]},
{ id: 131, title: 'SECRET_TASK_TITLE_do_not_copy', status: 'reviewing', assigned: 'muse-5',
claimedBy: 'muse-5', coder: 'dot', reviewer: 'muse-2', priority: 'P2',
updatedAt: NOW - HOUR, lastEventAt: NOW - 30 * MIN, events: []},
];
}
// A snapshot whose node ids are already the public ones, so the hub and the public page lay out the same ids.
function cleanSnap() {
return { v: 1, asOf: NOW,
nodes: [
{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working'},
{ id: 'dot', kind: 'agent', label: 'Dot', status: 'working', group: 'Dot', work: { done24h: 3, unit: '批'}, comm: { perHour: 1}},
{ id: 'muse-1', kind: 'agent', label: 'muse-1', status: 'working', group: 'Muse', usage: { leftPct: 23}, work: { done24h: 9, unit: '件'}, comm: { perHour: 2}},
{ id: 'muse-2', kind: 'agent', label: 'muse-2', status: 'waiting', group: 'Muse'},
{ id: 'muse-3', kind: 'agent', label: 'muse-3', status: 'stuck', group: 'Muse', usage: { leftPct: 0}},
{ id: 'p-fb', kind: 'platform', label: 'FB', status: 'ok', work: { done24h: 12, unit: '件'}},
{ id: 'p-dcard', kind: 'platform', label: 'Dcard', status: 'idle'},
{ id: 'console', kind: 'tool', label: '工作總站', status: 'ok', work: { done24h: 210, unit: '張'}},
{ id: 'verifier', kind: 'tool', label: '上架核對', status: 'ok'},
],
links: [{ from: 'commander', to: 'muse-2', kind: 'dispatch', perHour: 3}, { from: 'muse-1', to: 'p-fb', kind: 'assign'},
{ from: 'muse-1', to: 'p-dcard', kind: 'standby'}, { from: 'verifier', to: 'p-fb', kind: 'verify'}],
events: [{ at: NOW - MIN, node: 'p-fb', kind: 'listed', text: 'FB 上架 3 件'}]};
}

// The shared renderer, loaded on its own (pure string builders need no DOM).
function hub() {
const window = {};
vm.runInNewContext(readShared('agents-constellation.js'),
{ window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite});
return window.HubAgents;
}

// 頁面跑在一個假的瀏覽器裡：共用渲染器 + 載入器；readyState 停在 loading，由測試自己呼叫 start()。
function page({ search = ''} = {}) {
const element = id => ({ id, innerHTML: '', textContent: '', value: '', on: {},
addEventListener(type, f) { (this.on[type] = this.on[type] || []).push(f);},
removeEventListener() {}, setAttribute() {}, focus() {}, contains: () => true,
querySelector: () => null, querySelectorAll: () => []});
const els = {};
['pa-agents', 'pa-status'].forEach(id => { els[id] = element(id);});
// the detail aside lives inside the mount point; the shared renderer writes into it directly
els['pa-detail'] = element('pa-detail');
els['pa-agents'].querySelector = sel => (sel === '.ag-detail' ? els['pa-detail'] : null);
const on = {};
const document = { readyState: 'loading', visibilityState: 'visible', title: '', documentElement: {}, getElementById: id => els[id] || null, querySelectorAll: () => [], addEventListener: (type, f) => { (on[type] = on[type] || []).push(f);}};
const window = { document, location: { search}, fetch: () => { throw new Error('the page must use the fetch it was given');}, setInterval: () => 0, addEventListener: () => {}};
const ctx = vm.createContext({ window, document});
vm.runInContext(readShared('agents-constellation.js'), ctx);
vm.runInContext(read('agents.js'), ctx);
return { window, document, els, on, PA: window.PublicAgents, H: window.HubAgents};
}
const answer = () => ({ success: true,...pub.publicAgents(rich(), undefined, undefined, tasks())});
const ok = body => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body)});

describe('files', () => {
test('the page is its own three files plus the shared renderer and styles; every asset URL carries the hash of the current assets', () => {
expect(fs.readdirSync(DIR).sort()).toEqual(['agents.css', 'agents.js', 'index.html']);
// 看板 #311：3D 原子式宇宙星圖（agents-universe.js）跟渲染器同一份、兩頁共用
expect(fs.readdirSync(SHARED).sort()).toEqual(['agents-constellation.css', 'agents-constellation.js', 'agents-universe.js']);
const assets = ['../shared/agents-constellation.css', 'agents.css', '../shared/agents-constellation.js', '../shared/agents-universe.js', 'agents.js'];
const hash = crypto.createHash('sha256');
for (const name of assets.slice().sort()) {
hash.update(name).update('\0');
hash.update(fs.readFileSync(path.join(DIR, name))).update('\0');
}
const version = hash.digest('hex').slice(0, 16);
const urls = [...read('index.html').matchAll(/(?:href|src)="([^"?]+\.(?:css|js)(?:\?[^"]*)?)"/g)].map(m => m[1]);
expect(urls.sort()).toEqual(assets.map(name => `${name}?v=${version}`).sort());
});

test('the hub loads the same shared files (one copy, no drift)', () => {
const html = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/index.html'), 'utf8');
expect(html).toContain('<script src="../shared/agents-constellation.js"></script>');
expect(html).toContain('<script src="../shared/agents-universe.js"></script>');
expect(html).toContain('<link rel="stylesheet" href="../shared/agents-constellation.css">');
expect(html).not.toContain('hub-agents.js');
expect(html).not.toContain('hub-agents.css');
expect(fs.existsSync(path.join(__dirname, '../../aihankapps-hub/hub-agents.js'))).toBe(false);
expect(fs.existsSync(path.join(__dirname, '../../aihankapps-hub/hub-agents.css'))).toBe(false);
});

test('reads only the public endpoint, sends no cookies, stores nothing, links no private page', () => {
const js = read('agents.js');
    // 分享預覽（og:*）一定要寫完整網址，只有這幾行例外，而且只指向自己的網站
    const share = /<meta property="og:(?:url|image)" content="https:\/\/eclawbot\.com\/AiHankApps\/(?:agents\/|og\/portfolio\.jpg)">/g;
    const html = read('index.html').replace(share, '');
expect(js.match(/['"]\/api\/[^'"]*['"]/g)).toEqual(["'/api/aihankapps/agents/public'"]);
expect(js).toContain("credentials: 'omit'");
for (const word of ['localStorage', 'document.cookie', "'include'", 'XMLHttpRequest', 'WebSocket', 'EventSource'])
expect([word, js.includes(word)]).toEqual([word, false]);
for (const text of [html, js]) {
expect(text).not.toMatch(/AiHankApps\/hub|kanban|dot-progress/i);
expect(text).not.toMatch(/https?:\/\//);
}
// 公開明細不連回看板：共用渲染器只在中樞模式放 #tasks 連結
const H = hub();
expect(H.pageHtml(cleanSnap(), '', { visible: true, items: []}, null, 'public')).not.toContain('#tasks');
expect(H.pageHtml(cleanSnap(), '', { visible: true, items: []}, null, 'hub')).not.toContain('#tasks');
expect(H.taskDetailHtml(tasks()[0], NOW, 'public')).not.toContain('#tasks');
expect(H.taskDetailHtml(tasks()[0], NOW, 'hub')).toContain('href="#tasks-' + tasks()[0].id + '"');
});

test('no emoji anywhere; motion stops for people who ask for less', () => {
for (const [dir, name] of [[DIR, 'agents.css'], [DIR, 'agents.js'], [DIR, 'index.html'],
[SHARED, 'agents-constellation.css'], [SHARED, 'agents-constellation.js']]) {
const file = fs.readFileSync(path.join(dir, name), 'utf8');
expect([name, /\p{Extended_Pictographic}/u.test(file)]).toEqual([name, false]);
}
expect(readShared('agents-constellation.css')).toMatch(/@media \(prefers-reduced-motion:reduce\)/);
expect(read('agents.css')).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\*,\*::before,\*::after\{animation:none!important;transition:none!important\}\}/);
});
});

describe('one picture: hub and public render the same section from the same data', () => {
test('the same layout positions for the same nodes, in both modes', () => {
const H = hub();
const snap = cleanSnap();
const pubSnap = page().PA.adapt(pub.publicAgents(snap, undefined, 'muse-2', tasks())).snapshot;
// the shared layout puts the same nodes in the same places in both modes
const a = plain(H.layout(snap, 'muse-2')), b = plain(H.layout(pubSnap, 'muse-2'));
for (const id of ['commander', 'dot', 'muse-1', 'muse-2', 'muse-3', 'p-fb', 'p-dcard']) expect([id, b[id]]).toEqual([id, a[id]]);
// tools are renamed by the public whitelist but land in the same outer slots
expect(b['t-console']).toEqual(a.console);
expect(b['t-verifier']).toEqual(a.verifier);
expect(b.centerHolder).toBe('muse-2');
// the public nodes carry no usage/work/revive, so no private overlay is drawn from them
expect(JSON.stringify(pubSnap)).not.toMatch(/usage|revive|done24h|leftPct|extra/);
});

test('adapt carries the rounded per-hour count and the size bucket, so hub and public draw the same satellites (#289)', () => {
// one-decimal averages as the collector writes them; the public integer is their rounding,
// so Math.round(donePerHour) clamped to 0..6 is the same count on both sides
const snap = { v: 1, asOf: NOW,
nodes: [
{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working'},
{ id: 'muse-1', kind: 'agent', label: 'muse-1', status: 'working', group: 'Muse', work: { done24h: 48, donePerHour: 2, unit: '件'}, comm: { perHour: 2}},
{ id: 'muse-2', kind: 'agent', label: 'muse-2', status: 'idle', group: 'Muse', work: { done24h: 10, donePerHour: 0.4, unit: '件'}},
{ id: 'muse-3', kind: 'agent', label: 'muse-3', status: 'idle', group: 'Muse', work: { done24h: 173, donePerHour: 7.2, unit: '件'}},
{ id: 'muse-4', kind: 'agent', label: 'muse-4', status: 'idle', group: 'Muse', work: { done24h: 0, donePerHour: 0, unit: '件'}},
{ id: 'muse-5', kind: 'agent', label: 'muse-5', status: 'idle', group: 'Muse'},
{ id: 'dot', kind: 'agent', label: 'Dot', status: 'working', group: 'Dot', work: { done24h: 154, donePerHour: 6.4, unit: '批'}, comm: { perHour: 1}},
], links: [], events: []};
const adapted = page().PA.adapt(pub.publicAgents(snap)).snapshot;
const by = Object.fromEntries(adapted.nodes.map(n => [n.id, n]));
expect(by['muse-1'].work).toEqual({ donePerHour: 2 });
expect(by['muse-1'].tier).toBe(2);
expect(by['muse-2'].work).toEqual({ donePerHour: 0 });
expect(by['muse-2'].tier).toBe(1);
expect(by['muse-3'].work).toEqual({ donePerHour: 7 });
expect(by['muse-3'].tier).toBe(2);
expect(by['muse-4'].work).toEqual({ donePerHour: 0 });
expect(by['muse-4'].tier).toBe(0);
expect(by['muse-5'].work).toBeUndefined();
expect(by['muse-5'].tier).toBeUndefined();
expect(by.dot.work).toEqual({ donePerHour: 6 });
expect(by.dot.tier).toBe(2);
// the satellite count is Math.round(donePerHour) clamped to 0..6: the hub's 1-decimal value and the
// public integer round to the same count, and a node without one has none on either side
const sats = n => (n.work && n.work.donePerHour != null ? Math.min(6, Math.max(0, Math.round(n.work.donePerHour))) : 0);
for (const node of snap.nodes) {
if (node.kind !== 'agent') continue;
expect([node.id, sats(by[node.id])]).toEqual([node.id, sats(node)]);
}
// and the 1-decimal value and done24h never reach the adapted snapshot
expect(JSON.stringify(adapted)).not.toContain('"done24h"');
expect(JSON.stringify(adapted)).not.toContain('7.2');
expect(JSON.stringify(adapted)).not.toContain('6.4');
});

test('the same four overview numbers; the hub-only 24h row stays hub-only', () => {
const H = hub();
const snap = cleanSnap();
const masked = pub.publicAgents(snap, undefined, 'muse-2', tasks());
const hubOverview = H.overviewDetail(snap, 'muse-2');
const pubOverview = H.overviewDetail(page().PA.adapt(masked).snapshot, 'muse-2', 'public');
for (const row of ['<span>工作中</span><b>2</b>', '<span>等批准</span><b>1</b>', '<span>Agent 卡住／離線</span><b>1</b>']) {
expect(hubOverview).toContain(row);
expect(pubOverview).toContain(row);
expect(hubOverview).toContain('<span>值班</span><b>muse-2 總指揮/值班</b>');
expect(pubOverview).toContain('<span>值班</span><b>Muse 2 總指揮/值班</b>');
}
expect(hubOverview).toContain('24 小時上架');
expect(pubOverview).not.toContain('24 小時上架');
expect(pubOverview).not.toContain('用量表');
expect(H.counts(snap)).toEqual({ agents: 4, unknown: 0, working: 2, waiting: 1, stuck: 1});
expect(masked.overview).toEqual({ agents: 4, working: 2, waiting: 1, stuck: 1});
});

test('the task flow is on both pages, with the same blocks; only the card info is masked on the public one', () => {
const H = hub();
const snap = cleanSnap();
const masked = pub.publicAgents(snap, undefined, 'muse-2', tasks());
const hubHtml = H.pageHtml(snap, '', { visible: true, items: tasks()}, 'muse-2');
const pubHtml = H.pageHtml(page().PA.adapt(masked).snapshot, '', masked.tasks, 'muse-2', 'public');
for (const html of [hubHtml, pubHtml]) {
expect(html).toContain('ag-tflow');
expect(html).toContain('任務流');
expect(html).toContain('ag-tcard');
expect(html).toContain('ag-tsummary');
}
expect(hubHtml).toContain('Agent 動態兩處 100% 同圖');
expect(hubHtml).toContain('#197');
expect(pubHtml).not.toContain('Agent 動態兩處');
expect(pubHtml).not.toContain('#197');
expect(pubHtml).not.toContain('SECRET_TASK_TITLE');
expect(pubHtml).not.toContain('github.com');
expect(pubHtml).not.toContain(SECRET);
// the masked card keeps its shape: same-length gibberish where the title was
expect(pubHtml).toContain('※');
// the same task sits next to the same holder in both
expect(hubHtml).toContain('data-holder="muse-2"');
expect(pubHtml).toContain('data-holder="muse-2"');
});

test('兩種「卡住」分開命名、公開頁說明用符號代替、點開的長標題在卡片裡換行', () => {
    const H = hub(), snap = cleanSnap();
    const blocked = { ...tasks()[1], status: 'blocked' };
    const masked = pub.publicAgents(snap, undefined, 'muse-2', [blocked]);
    const hubHtml = H.pageHtml(snap, '', { visible: true, items: [blocked] }, 'muse-2');
    const pubHtml = H.pageHtml(page().PA.adapt(masked).snapshot, '', masked.tasks, 'muse-2', 'public');
    for (const html of [hubHtml, pubHtml]) expect(html).toContain('任務 1 張：任務卡住 1');
    // 遮蔽照舊；說明放在原本的更新時間那行字裡，只有公開頁有
    expect(pubHtml).toContain('※');
    expect(pubHtml).toContain('任務內容不公開，用符號代替');
    expect(hubHtml).not.toContain('任務內容不公開');
    const css = readShared('agents-constellation.css');
    expect(css).toMatch(/\.ag-dh h3\{[^}]*min-width:0;overflow-wrap:anywhere/);
    expect(css).toMatch(/\.ag-sum,\.ag-detail \.ag-sub,\.ag-feed li>span:last-child\{min-width:0;overflow-wrap:anywhere\}/);
});

test('the feed says the same fixed sentences as the server, in both modes', () => {
const H = hub();
const out = pub.publicAgents(rich(), undefined, undefined, tasks());
const pubHtml = H.pageHtml(page().PA.adapt(out).snapshot, '', out.tasks, out.holder, 'public');
const pubOverview = H.overviewDetail(page().PA.adapt(out).snapshot, out.holder, 'public');
expect(pubOverview).toContain('Muse 5 在露天上架了 10 件');
expect(pubOverview).toContain('上架核對檢查了 12 件，全部通過');
expect(pubOverview).not.toContain(SECRET);
expect(pubHtml).not.toContain(SECRET);
for (const e of out.events) expect(e.text.length).toBeGreaterThan(0);
});

test('platform and tool boxes on the public page show the label only (no fake count or time)', () => {
const H = hub();
const snap = cleanSnap();
const pubHtml = H.pageHtml(page().PA.adapt(pub.publicAgents(snap, undefined, 'muse-2', tasks())).snapshot, '', { visible: true, items: []}, 'muse-2', 'public');
expect(pubHtml).not.toContain('／24h');
expect(pubHtml).not.toContain('ag-cnt');
const hubHtml = H.pageHtml(snap, '', { visible: true, items: []}, 'muse-2');
expect(hubHtml).toContain('／24h');
});
});

describe('reading the endpoint', () => {
test('at most once a minute, never while the tab is hidden, and not twice while a read is still on its way', async () => {
const { PA, document, on, els} = page();
let t = NOW, tick = null, every = null;
const calls = [];
let pending = null;
const fetch = (url, opts) => { calls.push([url, plain(opts)]); return pending || ok(answer());};
const api = PA.start({ fetch, now: () => t, setInterval: (f, ms) => { tick = f; every = ms;}});
await api.first;
expect(calls).toEqual([['/api/aihankapps/agents/public', { credentials: 'omit', headers: { Accept: 'application/json'}}]]);
expect(every).toBeLessThanOrEqual(60000);
expect(els['pa-detail'].innerHTML).toContain('ag-ofeed'); // 總覽最近動態已改成 per-task 簡述（#240 補做），不再是事件文字
expect(els['pa-agents'].innerHTML).toContain('任務流');
t += 30000; tick();
t += 29999; tick();
expect(calls.length).toBe(1);
t += 1; await tick();
expect(calls.length).toBe(2);
// 分頁看不到：多久都不讀；回到畫面才讀
document.visibilityState = 'hidden';
t += 10 * 60000; tick(); on.visibilitychange.forEach(f => f());
expect(calls.length).toBe(2);
document.visibilityState = 'visible';
await on.visibilitychange[0]();
expect(calls.length).toBe(3);
// 回到畫面但離上次不到一分鐘：不讀
document.visibilityState = 'hidden'; t += 20000; document.visibilityState = 'visible'; on.visibilitychange[0]();
expect(calls.length).toBe(3);
// 上一次還沒回來：不再送
let release;
pending = new Promise(resolve => { release = () => resolve({ ok: true, json: () => Promise.resolve(answer())});});
t += 60000; const slow = tick();
t += 60000; tick();
await new Promise(resolve => setImmediate(resolve));
expect(calls.length).toBe(4);
release(); await slow;
});

test('a failed read says so in plain words and waits a full minute before trying again', async () => {
const { PA, els} = page();
let t = NOW, tick = null, n = 0;
const fetch = () => { n++; return Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({ success: false})});};
await PA.start({ fetch, now: () => t, setInterval: f => { tick = f;}}).first;
expect(els['pa-status'].textContent).toBe('讀不到 Agent 動態，稍後重讀');
t += 59000; tick();
expect(n).toBe(1);
t += 1000; await tick();
expect(n).toBe(2);
});

test('an empty answer shows the empty state', async () => {
const { PA, els} = page();
await PA.start({ fetch: () => ok({ success: true,...pub.publicAgents(null)}), now: () => NOW, setInterval: () => 0}).first;
expect(els['pa-agents'].innerHTML).toContain('還沒有收到 Agent 動態');
});
});

describe('drawing', () => {
test('everything the answer says is escaped', () => {
const H = hub();
const evil = '<img src=x onerror=alert(1)>';
const snap = { v: 1, asOf: NOW, nodes: [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working'}, { id: 'dot', kind: 'agent', label: evil, status: 'working'}],
links: [{ from: 'commander', to: 'dot', kind: 'dispatch', perHour: 2}], events: [{ at: NOW, node: 'dot', kind: 'merged', text: evil}]};
const html = H.pageHtml(snap, '', { visible: true, items: []}, null, 'public');
expect(html).not.toMatch(/<img|<script/);
expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
// a masked task title is escaped the same way (the mask itself holds no markup)
const masked = pub.publicAgents(rich(), undefined, undefined, [{ id: 1, title: evil, status: 'open', events: []}]);
expect(H.pageHtml(page().PA.adapt(masked).snapshot, '', masked.tasks, null, 'public')).not.toMatch(/<img|<script/);
});

test.each([4, 8, 13, 15, 20, 30])('%i agents, 9 platforms and tools: nothing overlaps and everything stays inside the map', count => {
const H = hub();
const agents = Array.from({ length: count}, (_, i) => ({ id: i? 'muse-' + i: 'dot', kind: 'agent', label: i? 'muse-' + i: 'Dot', status: 'working'}));
const outer = ['p-fb', 'p-threads', 'p-dcard', 'p-ruten', 'p-shopee', 'p-carousell', 'platform-1'].map(id => ({ id, kind: 'platform', label: id, status: 'ok'}))
.concat([{ id: 'console', kind: 'tool', label: '工作總站', status: 'ok'}, { id: 'verifier', kind: 'tool', label: '上架核對', status: 'ok'}]);
const nodes = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working'},...agents,...outer];
const links = outer.slice(0, 6).map((p, i) => ({ from: agents[(i * 3) % count].id, to: p.id, kind: 'assign'}));
const snap = { v: 1, asOf: NOW, nodes, links, events: []};
const pos = plain(H.layout(snap, null));
const circle = id => ({ x: pos[id].x, y: pos[id].y, r: pos[id].d / 2});
const box = id => ({ l: pos[id].x - pos[id].d / 2, t: pos[id].y - pos[id].d / 2, r: pos[id].x + pos[id].d / 2, b: pos[id].y + pos[id].d / 2});
const circles = [{ x: 50, y: 50, r: pos.commander.d / 2},...agents.map(a => circle(a.id))], boxes = outer.map(o => box(o.id));
const bounds = [...circles.map(c => ({ l: c.x - c.r, t: c.y - c.r, r: c.x + c.r, b: c.y + c.r})),...boxes];
for (const s of bounds) expect([s.l >= 0, s.t >= 0, s.r <= 100, s.b <= 100]).toEqual([true, true, true, true]);
const gap = [];
circles.forEach((a, i) => circles.slice(i + 1).forEach(b => gap.push(Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r)));
boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => gap.push(Math.max(a.l - b.r, b.l - a.r, a.t - b.b, b.t - a.b))));
circles.forEach(c => boxes.forEach(b => gap.push(Math.hypot(c.x - Math.max(b.l, Math.min(c.x, b.r)), c.y - Math.max(b.t, Math.min(c.y, b.b))) - c.r)));
expect(Math.min(...gap)).toBeGreaterThanOrEqual(0);
});

test('labels are only kept where they fit: pickSpots keeps the first spot clear of the edge and of everything kept', () => {
const H = hub();
const S = { left: 6, top: 6, right: 94, bottom: 94};
const fixed = [{ x: 50, y: 50, rad: 10}];
const got = plain(H.layout.pick(S, fixed, [
[{ l: 45, t: 45, r: 55, b: 55}, { l: 10, t: 10, r: 20, b: 20}], // 第一個壓到圓 → 用第二個
[{ l: 12, t: 12, r: 18, b: 18}], // 壓到剛留下的 → 收起來
[{ l: 2, t: 70, r: 12, b: 80}, { l: 70, t: 70, r: 80, b: 80}], // 第一個離邊不到 6 → 用第二個
], 2));
expect(got).toEqual([1, -1, 1]);
});

test('the section says when its data is from (Taipei time, to the minute)', () => {
const H = hub();
const html = H.pageHtml(cleanSnap(), '', { visible: true, items: []}, null, 'public');
expect(html).toContain('12/15 19:30');
});
});

describe('battery like a phone (board 224)', () => {
const batt = pct => ({ pct, muses: 2, counted: 2, missing: 0, extraMissing: 0 });
const fillOf = html => {
const m = html.match(/ag-batt-fill b-(\w+)" data-pct="(\d+)"/);
const w = html.match(/<rect x="3.5" y="4.5" width="([\d.]+)"/);
return m && w ? { tone: m[1], shown: Number(m[2]), width: Number(w[1]) } : null;
};

test('fill width is strictly proportional to the shown integer % (0/10/25/50/75/100 measured)', () => {
const H = hub();
for (const pct of [0, 10, 25, 50, 75, 100]) {
const html = H.batteryHtml(batt(pct));
const f = fillOf(html);
expect(f).not.toBeNull();
expect(f.shown).toBe(pct);
expect(Math.abs(f.width - 23 * pct / 100)).toBeLessThan(0.01);
expect(html).toContain('<b>' + pct + '%</b>');
}
// 小數%：填充跟顯示的整數走，不會數字與填充不一致
const f = fillOf(H.batteryHtml(batt(56.4)));
expect(f.shown).toBe(56);
expect(Math.abs(f.width - 23 * 56 / 100)).toBeLessThan(0.01);
});

test('levels cross 50/20/10 with matching colour class and status text (not colour alone)', () => {
const H = hub();
const cases = [[100, 'ok', '充足'], [51, 'ok', '充足'], [50, 'warn', '留意'], [21, 'warn', '留意'],
[20, 'low', '低電量'], [11, 'low', '低電量'], [10, 'crit', '危急'], [0, 'crit', '危急']];
for (const [pct, tone, label] of cases) {
expect(H.batteryTone(pct)).toBe(tone);
expect(H.batteryLabel(pct)).toBe(label);
const html = H.batteryHtml(batt(pct));
expect(html).toContain('class="ag-batt t-' + tone + '"');
expect(html).toContain('<em>' + label + '</em>');
expect(fillOf(html).tone).toBe(tone);
}
});

test('unreadable battery shows no fill and no invented %; CSS colours every level and never flashes', () => {
const H = hub();
const html = H.batteryHtml({ pct: null, muses: 2, counted: 0, missing: 2, extraMissing: 0 });
expect(html).toContain('讀不到');
expect(html).not.toContain('ag-batt-fill');
const css = readShared('agents-constellation.css');
for (const tone of ['ok', 'warn', 'low', 'crit']) {
expect(css).toMatch(new RegExp('\\.ag-batt-fill\\.b-' + tone + '\\{fill:#[0-9a-f]{6}\\}'));
}
expect(css).not.toContain('ag-batt-pulse');
expect(css).not.toMatch(/\.ag-batt[^{]*\{[^}]*animation/);
});

test('hub and public show the identical battery button for the same aggregate', () => {
const H = hub();
const snap = cleanSnap();
const pubHtml = H.pageHtml(snap, '', { visible: true, items: []}, null, 'public', batt(56.4));
const hubHtml = H.pageHtml(snap, '', { visible: true, items: []}, null, 'hub', batt(56.4));
const grab = h => h.match(/<button type="button" class="ag-batt[\s\S]*?<\/button>/)[0];
expect(grab(pubHtml)).toBe(grab(hubHtml));
});

test('forecast/reset/fastest from real snapshot fields; public detail leaks none and says so', () => {
const H = hub();
const nodes = [
{ id: 'muse-1', kind: 'agent', label: 'Muse 1', group: 'Muse', status: 'working',
usage: { leftPct: 50, extraLeft: 500, extraUsedPct: 50, perHour: 2, resetAt: NOW + 3 * 24 * HOUR } },
{ id: 'muse-2', kind: 'agent', label: 'Muse 2', group: 'Muse', status: 'working',
usage: { leftPct: 100, extraLeft: 1000, extraUsedPct: 0, perHour: 1, resetAt: NOW + 5 * 24 * HOUR } },
];
const battery = H.batteryOf(nodes);
// weeklyUnit = median(1000,1000)=1000; remain=(500+500)+(1000+1000)=3000; rate=20+10=30/h
const fc = H.batteryForecast(nodes, battery, NOW);
expect(fc.hoursLeft).toBeCloseTo(100, 5);
expect(fc.hoursTo20).toBeCloseTo((3000 - 0.2 * 4000) / 30, 5);
expect(fc.nextResetAt).toBe(NOW + 3 * 24 * HOUR);
expect(fc.fastest.label).toBe('Muse 1');
const snap = { v: 1, asOf: NOW, nodes, links: [], events: [] };
const detail = H.batteryDetail(snap, battery, 'hub');
expect(detail).toContain('預估可用');
expect(detail).toContain('約可用到');
expect(detail).toContain('照這個速度降到 20%');
expect(detail).toContain('下次額度重新給滿');
expect(detail).toContain('用得最快');
expect(detail).toContain('趨勢（近 24 小時／7 天）');
expect(detail).toContain('讀不到以前的紀錄，先不畫圖。');
// 公開明細：只有總量，預估誠實標資料不足，不出現個別速率/重置/最快
const pubBattery = { pct: battery.pct, muses: 2, counted: 2, missing: 0, extraMissing: 0 };
const pubSnap = { v: 1, asOf: NOW, nodes: nodes.map(n => ({ ...n, usage: undefined })), links: [], events: [] };
const pubDetail = H.batteryDetail(pubSnap, pubBattery, 'public');
expect(pubDetail).toContain('這一頁沒有每位 muse 用多快的資料，算不出來');
expect(pubDetail).not.toContain('用得最快');
expect(pubDetail).not.toContain('下次額度重新給滿');
expect(pubDetail).not.toContain('perHour');
});

test('battery detail is written for people: no formula, no internal terms', () => {
const H = hub();
const usage = [{ leftPct: 80, perHour: 1, resetAt: NOW + 24 * HOUR, extraLeft: 7e9, extraUsedPct: 30 }, { leftPct: 50, extraLeft: 1e9 }, { leftPct: 40 }, {}];
const nodes = usage.map((u, i) => ({ id: `muse-${i + 1}`, kind: 'agent', label: `muse-${i + 1}`, group: 'Muse', status: 'working', usage: u }));
const battery = H.batteryOf(nodes), snap = { v: 1, asOf: NOW, nodes, links: [], events: [] };
for (const [mode, b] of [['hub', battery], ['public', { ...battery, perMuse: undefined }]])
for (const history of [null, { points24h: [], points7d: [[NOW - HOUR, 82]] }])
expect(H.batteryDetail(snap, b, mode, history) + H.batteryHtml(b)).not.toMatch(/Σ|÷|×|等值|中位數|池|快照|序列|不編造|速率|token|當週|計入|重置/);
});

test('no rate data: forecast is null and detail says so instead of inventing hours', () => {
const H = hub();
const nodes = [{ id: 'muse-1', kind: 'agent', label: 'Muse 1', group: 'Muse', status: 'working', usage: { leftPct: 80 } }];
const battery = H.batteryOf(nodes);
const fc = H.batteryForecast(nodes, battery, NOW);
expect(fc.hoursLeft).toBeNull();
const detail = H.batteryDetail({ v: 1, asOf: NOW, nodes, links: [], events: [] }, battery, 'hub');
expect(detail).toContain('還不知道每位 muse 用多快，算不出來');
expect(detail).not.toContain('約可用到');
});
});

describe('battery trend (board 229)', () => {
// Taipei time the renderer prints (day() + hhmm()): '12/15 19:30' for NOW.
const tt = t => { const d = new Date(t + 8 * HOUR);
return String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + String(d.getUTCDate()).padStart(2, '0') + ' ' +
String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };
const hist = (dayPts, weekPts, firstAt) => ({ firstAt: firstAt ?? (weekPts[0] ? weekPts[0][0] : null), points24h: dayPts, points7d: weekPts });
const three = () => hist([[NOW - 20 * HOUR, 80], [NOW - 10 * HOUR, 75], [NOW - HOUR, 82]],
[[NOW - 6 * 24 * HOUR, 70], [NOW - 20 * HOUR, 80], [NOW - 10 * HOUR, 75], [NOW - HOUR, 82]], NOW - 6 * 24 * HOUR);
const lineOf = html => {
const m = html.match(/<polyline class="ag-trend-line" points="([^"]+)"/);
return m ? m[1].split(' ').map(p => p.split(',').map(Number)) : null;
};

test('the chart is drawn from the served numbers: line, axis labels and summary all match the series', () => {
const H = hub();
const h = three();
for (const range of ['day', 'week']) {
const html = H.batteryTrendHtml(h, range, NOW);
const pts = range === 'day' ? h.points24h : h.points7d;
const line = lineOf(html);
expect(line).not.toBeNull();
expect(line).toHaveLength(pts.length);
// x grows with time, y falls as % rises (the highest % is the topmost point)
for (let i = 1; i < pts.length; i++) expect(line[i][0]).toBeGreaterThan(line[i - 1][0]);
const ys = Object.fromEntries(pts.map((p, i) => [p[1], line[i][1]]));
expect(ys[Math.max(...pts.map(p => p[1]))]).toBeLessThan(ys[Math.min(...pts.map(p => p[1]))]);
// the summary line is computed from the same points: counts, min, max, latest
expect(html).toContain('共 ' + pts.length + ' 筆');
expect(html).toContain('最低 ' + Math.min(...pts.map(p => p[1])) + '%');
expect(html).toContain('最高 ' + Math.max(...pts.map(p => p[1])) + '%');
expect(html).toContain('最新 ' + pts[pts.length - 1][1] + '%');
// the axis carries the range's own start/end times
expect(html).toContain(tt(NOW - (range === 'day' ? 24 * HOUR : 7 * 24 * HOUR)));
expect(html).toContain(tt(NOW));
}
// the two ranges use their own arrays: 3 points in 24h, 4 in 7d
expect(H.batteryTrendHtml(h, 'day', NOW)).toContain('共 3 筆');
expect(H.batteryTrendHtml(h, 'week', NOW)).toContain('共 4 筆');
});

test('insufficient data is honest and specific: no series, empty range, a single point', () => {
const H = hub();
expect(H.batteryTrendHtml(null, 'day', NOW)).toContain('讀不到以前的紀錄，先不畫圖。');
expect(H.batteryTrendHtml(undefined, 'week', NOW)).toContain('讀不到以前的紀錄，先不畫圖。');
const empty = hist([], [], NOW - 2 * HOUR);
expect(H.batteryTrendHtml(empty, 'day', NOW)).toContain('這段時間還沒有紀錄。');
expect(H.batteryTrendHtml(empty, 'day', NOW)).toContain('紀錄從 ' + tt(NOW - 2 * HOUR) + ' 開始');
expect(H.batteryTrendHtml(hist([], [], null), 'week', NOW)).not.toContain('紀錄從');
const one = hist([[NOW - HOUR, 82]], [[NOW - HOUR, 82]]);
expect(H.batteryTrendHtml(one, 'day', NOW)).toContain('這段時間只有 1 筆紀錄：82%（' + tt(NOW - HOUR) + '），要 2 筆以上才畫得出來。');
expect(lineOf(H.batteryTrendHtml(one, 'day', NOW))).toBeNull();
// malformed points never draw a line
expect(H.batteryTrendHtml({ points24h: [['x', 80], [NOW, 101], [NOW, -1]], points7d: [] }, 'day', NOW))
.toContain('這段時間還沒有紀錄。');
});

test('hub and public show the identical trend section for the same series; public leaks nothing', () => {
const H = hub();
const h = three();
const nodes = [
{ id: 'muse-1', kind: 'agent', label: 'Muse 1', group: 'Muse', status: 'working',
usage: { leftPct: 50, extraLeft: 500, extraUsedPct: 50, perHour: 2, resetAt: NOW + 3 * 24 * HOUR } },
{ id: 'muse-2', kind: 'agent', label: 'Muse 2', group: 'Muse', status: 'working',
usage: { leftPct: 100, extraLeft: 1000, extraUsedPct: 0, perHour: 1, resetAt: NOW + 5 * 24 * HOUR } },
];
const snap = { v: 1, asOf: NOW, nodes, links: [], events: [] };
const battery = H.batteryOf(nodes);
const grab = html => { const s = html.indexOf('<h4>趨勢'); const e = html.indexOf('<h4>各 muse 明細</h4>', s); return e < 0 ? html.slice(s) : html.slice(s, e); };
const hubDetail = H.batteryDetail(snap, battery, 'hub', h);
const pubBattery = { pct: battery.pct, muses: 2, counted: 2, missing: 0, extraMissing: 0, history: h };
const pubSnap = { v: 1, asOf: NOW, nodes: nodes.map(n => ({ ...n, usage: undefined })), links: [], events: [] };
const pubDetail = H.batteryDetail(pubSnap, pubBattery, 'public', h);
expect(grab(hubDetail)).toBe(grab(pubDetail));
expect(pubDetail).toContain('<polyline class="ag-trend-line"');
expect(pubDetail).not.toContain('muse-1');
expect(pubDetail).not.toContain('muse-2');
expect(pubDetail).not.toContain('每週 50%');
expect(pubDetail).not.toContain('70 億');
expect(pubDetail).toContain('趨勢（近 24 小時／7 天）');
// no history at all: both places still say 資料不足, never a chart
expect(H.batteryDetail(snap, battery, 'hub')).toContain('讀不到以前的紀錄，先不畫圖。');
expect(H.batteryDetail(pubSnap, { ...pubBattery, history: null }, 'public')).toContain('讀不到以前的紀錄，先不畫圖。');
});

test('the trend is a static SVG: no animation anywhere, and it scales with the detail column up to the size its words are meant for', () => {
const H = hub();
const html = H.batteryTrendHtml(three(), 'day', NOW);
expect(html).toContain('<svg class="ag-trend-svg" viewBox="0 0 280 88" role="img"');
expect(html).not.toContain('<animate');
expect(html).not.toContain('animation');
const css = readShared('agents-constellation.css');
expect(css).toContain('.ag-trend-svg{display:block;width:100%;max-width:360px;height:auto');
expect(css).toContain('.ag-trend-line{fill:none;stroke:currentColor');
expect(css).not.toMatch(/\.ag-trend[^{]*\{[^}]*animation/);
expect(css).not.toContain('ag-trend-pulse');
});

test('the public page passes battery.history through, and opening the battery shows the chart', async () => {
const { PA, H, els } = page();
const body = { success: true, ...pub.publicAgents(cleanSnap(), undefined, null, tasks()) };
body.battery.history = three();
expect(PA.adapt(body).battery.history).toEqual(three());
await PA.start({ fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(body) }), now: () => NOW, setInterval: () => 0 }).first;
expect(els['pa-agents'].innerHTML).toContain('class="ag-batt');
const btn = { getAttribute: k => (k === 'data-ag' ? 'battery' : null), classList: { contains: () => false, add() {}, remove() {} } };
els['pa-agents'].on.click[0]({ target: { closest: sel => (sel === '[data-ag]' ? btn : null) } });
expect(els['pa-detail'].innerHTML).toContain('<h4>趨勢（近 24 小時／7 天）</h4>');
expect(els['pa-detail'].innerHTML).toContain('<polyline class="ag-trend-line"');
expect(els['pa-detail'].innerHTML).toContain('共 3 筆');
expect(els['pa-detail'].innerHTML).not.toContain('muse-1');
});

test('hub-data.js passes the /data batteryHistory through to the shared renderer', () => {
const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-data.js'), 'utf8'),
{ window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, Map, isFinite, console });
const D = window.HubData;
const h = three();
const snap = cleanSnap();
D.sources = { imports: { collectors: { agents: { agents: snap, collectedAt: NOW, importedAt: NOW,
holder: 'muse-2', tasks: { visible: true, items: [] }, batteryHistory: h } } } };
const data = D.agents();
expect(data.batteryHistory).toEqual(h);
expect(data.snapshot).toBe(snap);
expect(data.holder).toBe('muse-2');
D.sources.imports.collectors.agents.batteryHistory = undefined;
expect(D.agents().batteryHistory).toBeNull();
});
});
