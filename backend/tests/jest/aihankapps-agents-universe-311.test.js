/**
 * Agent 動態 3D 宇宙視角（看板 #311，Hank 確認的第四版目標圖）。
 * Synthetic data only; every private-looking value here is made up.
 */
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SHARED = path.join(__dirname, '../../public/AiHankApps/shared');
const readShared = name => fs.readFileSync(path.join(SHARED, name), 'utf8');
const plain = v => JSON.parse(JSON.stringify(v));
const NOW = 1766000000000;
const HOUR = 3600000;

function hub() {
  const window = {};
  vm.runInNewContext(readShared('agents-constellation.js'),
    { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
  return window.HubAgents;
}

// 8 個 Agent（7 muse＋Dot）：coding 2、verify 2、ops 1、idle 2（其一卡住、其一充電中），夠分四種軌道面。
function snap() {
  return { v: 1, asOf: NOW,
    nodes: [
      { id: 'commander', kind: 'commander', label: '總指揮', status: 'working' },
      { id: 'dot', kind: 'agent', label: 'Dot', status: 'working', group: 'Dot', work: { done24h: 3, unit: '批' } },
      { id: 'muse-1', kind: 'agent', label: 'muse-1', status: 'working', group: 'Muse',
        usage: { leftPct: 23 }, work: { done24h: 45, unit: '件' }, comm: { perHour: 6 } },
      { id: 'muse-2', kind: 'agent', label: 'muse-2', status: 'waiting', group: 'Muse',
        usage: { leftPct: 8 }, work: { done24h: 9, unit: '件' }, comm: { perHour: 3 } },
      { id: 'muse-3', kind: 'agent', label: 'muse-3', status: 'stuck', group: 'Muse',
        usage: { leftPct: 0 }, work: { done24h: 0, unit: '件' } },
      { id: 'muse-4', kind: 'agent', label: 'muse-4', status: 'working', group: 'Muse',
        usage: { leftPct: 45 }, work: { done24h: 12, unit: '件' } },
      { id: 'muse-5', kind: 'agent', label: 'muse-5', status: 'resting', group: 'Muse',
        usage: { leftPct: 0 }, work: { done24h: 5, unit: '件' } },
      { id: 'muse-6', kind: 'agent', label: 'muse-6', status: 'working', group: 'Muse',
        work: { done24h: 2, unit: '件' } },
      { id: 'muse-7', kind: 'agent', label: 'muse-7', status: 'working', group: 'Muse',
        work: { done24h: 18, unit: '件' } },
      { id: 'p-fb', kind: 'platform', label: 'FB', status: 'ok', work: { done24h: 12, unit: '件' } },
      { id: 'console', kind: 'tool', label: '工作總站', status: 'ok', work: { done24h: 210, unit: '張' } },
    ],
    links: [
      { from: 'commander', to: 'muse-1', kind: 'dispatch', perHour: 3 },
      { from: 'muse-2', to: 'commander', kind: 'report', perHour: 2 },
      { from: 'commander', to: 'muse-4', kind: 'dispatch' },
      { from: 'muse-1', to: 'p-fb', kind: 'assign' },
      { from: 'muse-7', to: 'p-fb', kind: 'assign' },
    ],
    events: [] };
}

// t-901 coding（muse-1 寫、muse-2 驗）、t-902 reviewing（muse-4 寫、muse-2 驗）、
// t-903 已結案（不算）、t-904 coding（muse-6 自己寫自己驗——不成對，不畫搭檔弧）。
function tasks() {
  return { visible: true, items: [
    { id: 't-901', title: '寫一個小功能', status: 'coding', coder: 'muse-1', reviewer: 'muse-2' },
    { id: 't-902', title: '等合併的修復', status: 'reviewing', coder: 'muse-4', reviewer: 'muse-2' },
    { id: 't-903', title: '已結案的舊卡', status: 'accepted', coder: 'muse-6', reviewer: 'muse-1' },
    { id: 't-904', title: '自己寫自己驗', status: 'coding', coder: 'muse-6', reviewer: 'muse-6' },
  ] };
}
const node = (s, id) => s.nodes.find(n => n.id === id);
const btn = (html, id) => (html.match(new RegExp('<button[^>]*data-v="' + id + '"[^>]*>')) || [''])[0];
// 整顆按鈕（含球裡的弧／衛星／環）：開標籤只驗得到 class，內容要收到 </button> 才驗得到。
const btnFull = (html, id) => (html.match(new RegExp('<button[^>]*data-v="' + id + '"[^>]*>([\\s\\S]*?)</button>')) || ['', ''])[0];
const nameSpan = (html, id) => (html.match(new RegExp('<span class="ag-name[^>]*data-x="' + id + '"[^>]*>[\\s\\S]*?</span>')) || [''])[0];

describe('work kind from cards and lines (board 311 #1)', () => {
  test('workKindOf: coding card blue, reviewer green, assign line gold, nothing grey; coding beats verify', () => {
    const H = hub(), s = snap(), t = tasks();
    expect(H.workKindOf(node(s, 'muse-1'), t, s)).toBe('coding');
    expect(H.workKindOf(node(s, 'muse-6'), t, s)).toBe('coding');
    expect(H.workKindOf(node(s, 'muse-2'), t, s)).toBe('verify');
    expect(H.workKindOf(node(s, 'muse-4'), t, s)).toBe('verify');
    expect(H.workKindOf(node(s, 'muse-7'), t, s)).toBe('ops');
    expect(H.workKindOf(node(s, 'muse-3'), t, s)).toBe('idle');
    expect(H.workKindOf(node(s, 'muse-5'), t, s)).toBe('idle');
    expect(H.workKindOf(node(s, 'dot'), t, s)).toBe('idle');
    // muse-1 同時是 t-903（已結案）的 reviewer：結案卡不算，仍是 coding；沒有卡時只剩上架線推導
    //（muse-1 是 p-fb 的主力 → ops），沒有線也沒有卡的 muse-3 才是 idle。
    expect(H.workKindOf(node(s, 'muse-1'), null, s)).toBe('ops');
    expect(H.workKindOf(node(s, 'muse-3'), null, s)).toBe('idle');
    expect(H.workKindOf(node(s, 'muse-1'), { visible: true, items: [] }, s)).toBe('ops');
    expect(H.kindModeOn(t)).toBe(true);
    expect(H.kindModeOn(null)).toBe(false);
    expect(H.kindModeOn({ visible: true, items: [] })).toBe(false);
    expect(H.kindModeOn({ visible: true, items: [tasks().items[2]] })).toBe(false);
  });

  test('same kind shares one tilted orbit plane; idle sits on the outermost ring', () => {
    const H = hub(), s = snap(), t = tasks();
    const pos = plain(H.layout(s, null, 0, t));
    // 同一種工作：同一個軌道編號、同一組傾角／朝向。
    expect(pos['muse-1'].orbit).toBe(pos['muse-6'].orbit);
    expect([pos['muse-1'].otilt, pos['muse-1'].orot]).toEqual([pos['muse-6'].otilt, pos['muse-6'].orot]);
    expect(pos['muse-2'].orbit).toBe(pos['muse-4'].orbit);
    expect(pos['muse-2'].orbit).not.toBe(pos['muse-1'].orbit);
    expect(pos['muse-7'].orbit).not.toBe(pos['muse-1'].orbit);
    expect(pos['muse-7'].orbit).not.toBe(pos['muse-2'].orbit);
    // 四種工作至少佔三個不同的軌道面（像原子，不是同一平面）。
    const planes = new Set(['muse-1', 'muse-2', 'muse-7', 'muse-3'].map(id => pos[id].orbit));
    expect(planes.size).toBeGreaterThanOrEqual(3);
    // 閒著的在最外圈：單環時閒著的半徑 ×1.06，比同環寫程式的大。
    expect(pos['muse-3'].orad).toBeGreaterThan(pos['muse-1'].orad);
    expect(pos['muse-5'].orad).toBeGreaterThan(pos['muse-2'].orad);
  });

  test('no tasks: layout is exactly the legacy id-hash layout (old view untouched)', () => {
    const H = hub(), s = snap();
    const a = plain(H.layout(s, null)), b = plain(H.layout(s, null, 0, null));
    for (const n of s.nodes) {
      if (a[n.id] && b[n.id]) {
        expect([b[n.id].x, b[n.id].y, b[n.id].d]).toEqual([a[n.id].x, a[n.id].y, a[n.id].d]);
      }
    }
    expect(H.layout(s, null, 0, null)['muse-1'].orbit).toBe(H.orbitOf('muse-1', H.orbits.length));
  });

  test('idle outermost with two rings: idle agents sort onto the outer ring', () => {
    const H = hub();
    const nodes = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' }];
    for (let i = 1; i <= 22; i++) {
      nodes.push({ id: 'muse-' + i, kind: 'agent', label: 'muse-' + i, status: 'working', group: 'Muse',
        work: { done24h: 9, unit: '件' } });
    }
    const s = { v: 1, asOf: NOW, nodes, links: [], events: [] };
    const t = { visible: true, items: [
      { id: 't-911', title: '寫程式', status: 'coding', coder: 'muse-1', reviewer: 'muse-2' },
    ] };
    const pos = plain(H.layout(s, null, 0, t));
    // 22 顆分兩圈；只有 muse-22 閒著（沒有卡、沒有線），它必須在外圈（半徑比寫程式的 muse-1 大）。
    expect(H.workKindOf(node(s, 'muse-22'), t, s)).toBe('idle');
    expect(pos['muse-22'].orad).toBeGreaterThan(pos['muse-1'].orad);
  });
});

describe('planet size is the 24h workload (board 311 default 1)', () => {
  test('sizeBucket: done24h buckets, tier parity for the public page, default middle', () => {
    const H = hub();
    expect(H.sizeBucket({ work: { done24h: 45 } })).toBe('大');
    expect(H.sizeBucket({ work: { done24h: 30 } })).toBe('大');
    expect(H.sizeBucket({ work: { done24h: 29 } })).toBe('中');
    expect(H.sizeBucket({ work: { done24h: 9 } })).toBe('中');
    expect(H.sizeBucket({ work: { done24h: 1 } })).toBe('中');
    expect(H.sizeBucket({ work: { done24h: 0 } })).toBe('小');
    // 公開頁只有 tier：同一組分檔，tier 2/1/0 對大／中／小。
    expect(H.sizeBucket({ tier: 2 })).toBe('大');
    expect(H.sizeBucket({ tier: 1 })).toBe('中');
    expect(H.sizeBucket({ tier: 0 })).toBe('小');
    expect(H.sizeBucket({})).toBe('中');
    expect(H.sizeBucket({ work: { donePerHour: 2.6 } })).toBe('中');
    expect(H.SIZE_FORMULA).toContain('大 ≥30 件、中 1–29 件、小 0 件');
    expect(H.SIZE_FORMULA).toContain('tier');
  });

  test('nodeDetail says the kind and the size bucket with the formula', () => {
    const H = hub(), s = snap(), t = tasks();
    const d1 = H.nodeDetail(s, node(s, 'muse-1'), t);
    expect(d1).toContain('在做哪類工作');
    expect(d1).toContain('寫程式');
    expect(d1).toContain('球體大小');
    expect(d1).toContain('大');
    expect(d1).toContain('24 小時工作量');
    expect(H.nodeDetail(s, node(s, 'muse-2'), t)).toContain('驗證審查');
    expect(H.nodeDetail(s, node(s, 'muse-7'), t)).toContain('上架營運');
    // muse-3 卡住：種類列寫「卡住（發熱）」，不是閒著；閒著寫在沒卡住的 muse-5 身上。
    expect(H.nodeDetail(s, node(s, 'muse-3'), t)).toContain('卡住（發熱）');
    expect(H.nodeDetail(s, node(s, 'muse-5'), t)).toContain('閒著');
    expect(H.nodeDetail(s, node(s, 'muse-3'), t)).toContain('小');
  });
});

describe('distance from the sun is last-hour contact (board 311 default 3)', () => {
  test('commPerHour / maxCommPerHour / commRadiusFactor: more contact, closer to the sun', () => {
    const H = hub(), s = snap();
    expect(H.commPerHour(node(s, 'muse-1'))).toBe(6);
    expect(H.commPerHour(node(s, 'muse-2'))).toBe(3);
    // 沒有 comm 欄位就是讀不到（null），不是 0 次；半徑係數把它當 0 次算。
    expect(H.commPerHour(node(s, 'muse-4'))).toBeNull();
    expect(H.maxCommPerHour(s.nodes)).toBe(6);
    expect(H.commRadiusFactor(node(s, 'muse-1'), 6)).toBeLessThan(H.commRadiusFactor(node(s, 'muse-2'), 6));
    expect(H.commRadiusFactor(node(s, 'muse-2'), 6)).toBeLessThan(H.commRadiusFactor(node(s, 'muse-4'), 6));
    expect(H.commRadiusFactor(node(s, 'muse-4'), 6)).toBe(1);
    expect(H.commRadiusFactor(node(s, 'muse-1'), 0)).toBe(1);
  });

  test('layout: same orbit, the chattier planet sits closer to the sun', () => {
    const H = hub(), s = snap(), t = tasks();
    const pos = plain(H.layout(s, null, 0, t));
    // muse-1（6 次／時）與 muse-6（0 次）同是 coding、同一個軌道面：聯絡多的離太陽近。
    expect(pos['muse-1'].orbit).toBe(pos['muse-6'].orbit);
    expect(pos['muse-1'].orad).toBeLessThan(pos['muse-6'].orad);
    expect(H.nodeDetail(s, node(s, 'muse-1'), t)).toContain('（離太陽越近＝聯絡越多）');
  });
});

describe('weekly usage arc, charging, low-usage names (board 311 #3/#4)', () => {
  test('usageArcTone: pale over 30, yellow 11–30, red 10 and under; unreadable is null', () => {
    const H = hub();
    expect(H.usageArcTone({ leftPct: 45 })).toBe('pale');
    expect(H.usageArcTone({ leftPct: 31 })).toBe('pale');
    expect(H.usageArcTone({ leftPct: 30 })).toBe('yell');
    expect(H.usageArcTone({ leftPct: 11 })).toBe('yell');
    expect(H.usageArcTone({ leftPct: 10 })).toBe('red');
    expect(H.usageArcTone({ leftPct: 0 })).toBe('red');
    expect(H.usageArcTone({})).toBeNull();
    expect(H.usageArcTone(null)).toBeNull();
  });

  test('isCharging follows the existing resting determination, not a bare zero', () => {
    const H = hub(), s = snap();
    expect(H.isCharging(node(s, 'muse-5'))).toBe(true); // resting
    expect(H.isCharging(node(s, 'muse-1'))).toBe(false);
    // muse-3 每週剩 0% 但狀態是 stuck（卡住發熱）：不是充電中，紅色優先。
    expect(H.isCharging(node(s, 'muse-3'))).toBe(false);
    expect(H.isCharging(null)).toBe(false);
    expect(H.nodeDetail(s, node(s, 'muse-5'), tasks())).toContain('充電中');
  });

  test('isRinged: only Dot has a ring', () => {
    const H = hub(), s = snap();
    expect(H.isRinged(node(s, 'dot'))).toBe(true);
    expect(H.isRinged(node(s, 'muse-1'))).toBe(false);
    expect(H.isRinged(node(s, 'commander'))).toBe(false);
  });

  test('namePriority: stuck, charging, low, Dot, then everyone else', () => {
    const H = hub(), s = snap();
    expect(H.namePriority(node(s, 'muse-3'))).toBe(0); // stuck
    expect(H.namePriority(node(s, 'muse-5'))).toBe(1); // resting / charging
    expect(H.namePriority(node(s, 'muse-2'))).toBe(2); // leftPct 8
    expect(H.namePriority(node(s, 'dot'))).toBe(3);
    expect(H.namePriority(node(s, 'muse-1'))).toBe(4); // leftPct 23, general
    expect(H.namePriority(node(s, 'muse-4'))).toBe(4);
    expect(H.namePriority(node(s, 'p-fb'))).toBe(2); // platforms keep the old tone rank
    expect(H.namePriority(null)).toBe(4);
  });

  test('pageHtml: usage arc tones, sun arc, Dot ring without an arc, low tag, dimmed charging', () => {
    const H = hub(), s = snap(), t = tasks();
    const html = H.pageHtml(s, '', t, null, 'hub');
    // 用量弧：muse-1 黃（剩 23%，11–30）、muse-2 紅（剩 8%，≤10）、muse-3 紅（剩 0%，在各自的球裡）。
    expect(btnFull(html, 'muse-1')).toContain('ag-arc u-yell');
    expect(btnFull(html, 'muse-2')).toContain('ag-arc u-red');
    expect(btnFull(html, 'muse-3')).toContain('ag-arc u-red');
    // Dot 有環、沒有用量弧（Dot 沒有用量）。
    expect(btnFull(html, 'dot')).toContain('ag-ringed');
    expect(btnFull(html, 'dot')).not.toContain('ag-arc');
    // 剩 10% 以下的名字旁寫剩幾 %；夠用的不寫；卡住的寫卡住、不寫剩幾 %。
    expect(nameSpan(html, 'muse-2')).toContain('ag-low');
    expect(nameSpan(html, 'muse-2')).toContain('剩 8%');
    expect(nameSpan(html, 'muse-1')).not.toContain('ag-low');
    expect(nameSpan(html, 'muse-3')).not.toContain('ag-low');
    // 充電中的球變暗、名字寫充電中；卡住的發熱紅、不變暗。
    expect(btn(html, 'muse-5')).toContain('is-dim');
    expect(btn(html, 'muse-5')).not.toContain('is-hot');
    expect(btn(html, 'muse-3')).toContain('is-hot');
    expect(btn(html, 'muse-3')).not.toContain('is-dim');
    expect(nameSpan(html, 'muse-5')).toContain('充電中');
    // 太陽沒有用量就不畫弧；有用量就畫同一組細弧。
    expect(html).not.toContain('ag-sunring');
    const s2 = plain(s);
    node(s2, 'commander').usage = { leftPct: 45 };
    const html2 = H.pageHtml(s2, '', t, null, 'hub');
    expect(html2).toContain('ag-sunring');
    expect(btnFull(html2, 'commander')).toContain('ag-arc u-pale');
  });

  test('pageHtml public-shaped data: no usage arc, no low tag, no sun arc, no dimming', () => {
    const H = hub(), s = snap(), t = tasks();
    const pub = plain(s);
    pub.nodes.forEach(n => { delete n.usage; });
    const html = H.pageHtml(pub, '', t, null, 'public');
    expect(html).not.toContain('ag-arc');
    expect(html).not.toContain('ag-low');
    expect(html).not.toContain('ag-sunring');
    // 充電中是狀態（resting），不是用量數字：公開頁沒有用量也照樣變暗、寫充電中。
    expect(btn(html, 'muse-5')).toContain('is-dim');
    expect(nameSpan(html, 'muse-5')).toContain('充電中');
    // 但種類顏色兩處一致（同一份 workKindOf）。
    expect(btn(html, 'muse-1')).toContain('wk-coding');
    expect(btn(html, 'muse-2')).toContain('wk-verify');
  });

  test('pageHtml: kind colours on the balls; hot balls stay red, not kind-coloured', () => {
    const H = hub(), s = snap(), t = tasks();
    const html = H.pageHtml(s, '', t, null, 'hub');
    expect(btn(html, 'muse-1')).toContain('wk-coding');
    expect(btn(html, 'muse-6')).toContain('wk-coding');
    expect(btn(html, 'muse-2')).toContain('wk-verify');
    expect(btn(html, 'muse-4')).toContain('wk-verify');
    expect(btn(html, 'muse-7')).toContain('wk-ops');
    expect(btn(html, 'muse-5')).toContain('wk-idle');
    expect(btn(html, 'dot')).toContain('wk-idle');
    expect(btn(html, 'muse-3')).not.toMatch(/wk-/);
    // 沒有卡時不掛種類色（舊版面不動）。
    const plainHtml = H.pageHtml(s, '', { visible: true, items: [] }, null, 'hub');
    expect(plainHtml).not.toMatch(/wk-/);
  });
});

describe('pair arcs and flow dots (board 311 #4, default 3)', () => {
  test('pairArcs: one dashed arc per open card coder+reviewer; same person, missing node, closed card give none', () => {
    const H = hub(), s = snap(), t = tasks();
    const arcs = H.pairArcs(s, t);
    expect(arcs.map(a => a.task).sort()).toEqual(['t-901', 't-902']);
    expect(arcs.find(a => a.task === 't-901')).toEqual({ from: 'muse-1', to: 'muse-2', task: 't-901' });
    expect(H.pairArcs(s, null)).toEqual([]);
    expect(H.pairArcs(s, { visible: true, items: [] })).toEqual([]);
    // reviewer 不在節點清單上：不成對。
    const t2 = { visible: true, items: [{ id: 't-921', title: '驗的人不在圖上', status: 'coding', coder: 'muse-1', reviewer: 'muse-99' }] };
    expect(H.pairArcs(s, t2)).toEqual([]);
  });

  test('pageHtml: pair arcs on the hub page only, never on the public page', () => {
    const H = hub(), s = snap(), t = tasks();
    const hubHtml = H.pageHtml(s, '', t, null, 'hub');
    expect(hubHtml).toContain('class="ag-pairs"');
    expect((hubHtml.match(/class="ag-pair"/g) || []).length).toBe(2);
    expect(hubHtml).toContain('data-task="t-901"');
    expect(hubHtml).toContain('data-task="t-902"');
    const pubHtml = H.pageHtml(s, '', t, null, 'public');
    expect(pubHtml).not.toContain('ag-pairs');
    expect(pubHtml).not.toContain('ag-pair');
  });

  test('flow dots: gold out on dispatch, blue in on report, only when the line has a frequency', () => {
    const H = hub(), s = snap(), t = tasks();
    const html = H.pageHtml(s, '', t, null, 'hub');
    // commander→muse-1 dispatch 3 次／時：金點往外，速度跟光條同一公式。
    expect(html).toContain('<circle r="1.1" class="ag-fdot out"><animateMotion dur="' + H.flowDur(3) + '"');
    // muse-2→commander report 2 次／時：藍點往內。
    expect(html).toContain('<circle r="1.1" class="ag-fdot in"><animateMotion dur="' + H.flowDur(2) + '"');
    // commander→muse-4 dispatch 沒有次數：線不流動、也沒有光點。
    const dots = (html.match(/class="ag-fdot/g) || []).length;
    expect(dots).toBe(2);
    // assign 線不是派工／回報：沒有光點。
    expect(H.flowDur(0)).toBeNull();
    expect(H.flowDur(3)).toBe('1.33s');
    expect(H.flowDur(2)).toBe('1.55s');
  });
});

describe('legend (board 311)', () => {
  test('legendHtml: hub five lines, public four, public leaves out arcs and extra tokens', () => {
    const H = hub();
    const hubLg = H.legendHtml(false), pubLg = H.legendHtml(true);
    for (const lg of [hubLg, pubLg]) {
      expect(lg).toContain('太陽＝總指揮／值班');
      expect(lg).toContain('星球大小＝24 小時工作量');
      expect(lg).toContain('藍＝寫程式、綠＝驗證審查、黃＝上架營運、紫＝美術影片、灰＝閒著、紅色發熱＝卡住');
      expect(lg).toContain('同一類工作同一個傾斜的軌道面（像原子）');
      expect(lg).toContain('離太陽越近＝近 1 小時跟總指揮聯絡越多');
      expect(lg).toContain('小衛星＝平均每小時完成數');
      expect(lg).toContain('右上角電池＝全體 muse 剩多少用量（含額外符元）');
    }
    expect(hubLg).toContain('星球之間的虛線弧＝同一張卡寫程式和驗證的兩位在溝通');
    expect(hubLg).toContain('星球、太陽外圈的細弧＝每週剩餘用量');
    expect(hubLg).toContain('＋N億＝還有額外符元');
    expect(pubLg).not.toContain('虛線弧');
    expect(pubLg).not.toContain('細弧');
    expect(pubLg).not.toContain('＋N億');
    expect(hubLg.split('<br>').length).toBe(5);
    expect(pubLg.split('<br>').length).toBe(4);
  });

  test('pageHtml: the legend keeps its line breaks (not flattened to plain text)', () => {
    const H = hub(), s = snap();
    const html = H.pageHtml(s, '', tasks(), null, 'hub');
    expect(html).toContain('<p class="ag-legend">太陽＝總指揮／值班；星球大小＝24 小時工作量');
    expect(html).toContain('<br>同一類工作同一個傾斜的軌道面');
    expect(H.pageHtml(s, '', tasks(), null, 'public')).toContain('太陽＝總指揮／值班；星球大小＝24 小時工作量');
  });
});

describe('spacing floor and portrait atom (board 311 #2)', () => {
  // 10 顆 Agent 擠一圈：夠擠，間隙約束才有意義。
  function crowded() {
    const nodes = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' }];
    for (let i = 1; i <= 10; i++) {
      nodes.push({ id: 'muse-' + i, kind: 'agent', label: 'muse-' + i, status: 'working', group: 'Muse',
        usage: { leftPct: 50 }, work: { done24h: 9, unit: '件' } });
    }
    return { v: 1, asOf: NOW, nodes, links: [], events: [] };
  }
  function crowdedTasks() {
    return { visible: true, items: [
      { id: 't-931', title: '寫程式 A', status: 'coding', coder: 'muse-1', reviewer: 'muse-2' },
      { id: 't-932', title: '寫程式 B', status: 'coding', coder: 'muse-3', reviewer: 'muse-4' },
      { id: 't-933', title: '驗證', status: 'verifying', coder: 'muse-5', reviewer: 'muse-6' },
    ] };
  }

  test('spacingOf/minGapPx: desktop 780 wide keeps at least 14px, phone 336 wide keeps at least 20px', () => {
    const H = hub(), s = crowded(), t = crowdedTasks();
    const desk = plain(H.layout(s, null, 0, t, { gapPct: 14 / 780 * 100 }));
    // 浮點誤差容許 1e-6 px（%→px 換算的捨入）；真正留的餘量是目標 14px 對下限 12px 的 2px。
    expect(H.minGapPx(desk, 780).minPx).toBeGreaterThanOrEqual(14 - 1e-6);
    const phone = plain(H.layout(s, null, 0, t, { portrait: true, gapPct: 20 / 336 * 100 }));
    expect(H.minGapPx(phone, 336).minPx).toBeGreaterThanOrEqual(20 - 1e-6);
    const sp = H.spacingOf(desk);
    expect(Array.isArray(sp.pair) && sp.pair.length).toBe(2);
    expect(sp.minPct).toBeGreaterThan(0);
  });

  test('bestOrbitOffset: the least-crowded angle, ties take the smallest angle', () => {
    const H = hub(), s = crowded(), t = crowdedTasks();
    const opts = { gapPct: 14 / 780 * 100 };
    const best = H.bestOrbitOffset(s, null, t, opts);
    expect(best).toBeGreaterThanOrEqual(0);
    expect(best).toBeLessThan(360);
    expect(best % 5).toBe(0);
    const atBest = H.spacingOf(plain(H.layout(s, null, best, t, opts))).minPct;
    const atZero = H.spacingOf(plain(H.layout(s, null, 0, t, opts))).minPct;
    expect(atBest).toBeGreaterThanOrEqual(atZero - 1e-9);
    // 沒有卡時 mount 不挑角度（kindModeOn 才調 bestOrbitOffset）；函式本身對舊版面也算得出一個角，
    // 只是不用——這裡不釘它（橢圓傾角讓間隙隨角度變，不一定是 0）。
    expect(H.bestOrbitOffset(s, null, null, opts)).toBeGreaterThanOrEqual(0);
  });

  test('portrait: at most 2 planets per orbit plane (board 311 fix: no 90 degree turn)', () => {
    const H = hub(), s = crowded(), t = crowdedTasks();
    const port = plain(H.layout(s, null, 0, t, { portrait: true, gapPct: 20 / 336 * 100 }));
    // 同一種工作在手機上切成每面最多 2 顆。
    const byOrbit = {};
    for (const n of s.nodes) {
      if (n.kind !== 'agent' || !port[n.id]) continue;
      byOrbit[port[n.id].orbit] = (byOrbit[port[n.id].orbit] || 0) + 1;
    }
    expect(Math.max(...Object.values(byOrbit))).toBeLessThanOrEqual(2);
    expect(Object.keys(byOrbit).length).toBeGreaterThanOrEqual(3);
    // 手機版仍有多條傾斜軌道面（不是同一平面）。
    expect(port.orbits.length).toBeGreaterThanOrEqual(3);
  });

  test('portrait is a tall atom, not a 90 degree turn (board 311 fix)', () => {
    const H = hub(), s = crowded();
    const port = plain(H.layout(s, null, 0, null, { portrait: true }));
    // 舞台是直立的：高寬比 1.8（pos.ar），軌道視覺比 tilt×ar > 1.3，明顯直立（舊做法轉 90° 在方形舞台上
    // 視覺上幾乎等於沒轉，獨立驗證不通過，已刪）。
    expect(port.ar).toBeCloseTo(1.8, 5);
    expect(H.portraitAr).toBeCloseTo(1.8, 5);
    expect(port.orbits.length).toBeGreaterThanOrEqual(1);
    for (const o of port.orbits) expect(o.tilt * port.ar).toBeGreaterThan(1.3);
    // 不是剛性旋轉：直立版面與橫向版面至少有一顆位置差超過 1%（貪心重排）。
    const land = plain(H.layout(s, null, 0, null));
    let diff = 0;
    for (const n of s.nodes) {
      if (!port[n.id] || !land[n.id] || typeof land[n.id].d !== 'number') continue;
      const rx = 50 - (land[n.id].y - 50), ry = 50 + (land[n.id].x - 50);
      diff = Math.max(diff, Math.hypot(port[n.id].x - rx, port[n.id].y - ry));
    }
    expect(diff).toBeGreaterThan(1);
  });

  // 31 顆 Agent（接近正式站 21:13 快照的量體：31 muse＋6 方塊＋值班 holder）：合成資料，數值全是編造的。
  function bigSnap() {
    const nodes = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' }];
    for (let i = 1; i <= 31; i++) {
      const done = i % 5 === 0 ? 0 : i % 3 === 0 ? 45 : 9;
      const n = { id: 'muse-' + i, kind: 'agent', label: 'muse-' + i, status: 'working', group: 'Muse',
        usage: { leftPct: 10 + (i * 7) % 80 }, work: { done24h: done, donePerHour: done / 24, unit: '件' } };
      if (i === 3) n.status = 'stuck';
      if (i === 5) n.status = 'resting';
      if (i === 1) n.comm = { perHour: 6 };
      if (i === 2) n.comm = { perHour: 3 };
      nodes.push(n);
    }
    nodes.push({ id: 'p-fb', kind: 'platform', label: 'FB', status: 'ok', work: { done24h: 12, unit: '件' } });
    nodes.push({ id: 'p-dcard', kind: 'platform', label: 'Dcard', status: 'ok', work: { done24h: 8, unit: '件' } });
    nodes.push({ id: 'p-ruten', kind: 'platform', label: '露天', status: 'ok', work: { done24h: 4, unit: '件' } });
    nodes.push({ id: 'p-carousell', kind: 'platform', label: '旋轉', status: 'ok', work: { done24h: 2, unit: '件' } });
    nodes.push({ id: 'console', kind: 'tool', label: '工作總站', status: 'ok', work: { done24h: 210, unit: '張' } });
    nodes.push({ id: 'verifier', kind: 'tool', label: '驗證器', status: 'ok', work: { done24h: 40, unit: '件' } });
    return { v: 1, asOf: NOW, nodes,
      links: [
        { from: 'commander', to: 'muse-1', kind: 'dispatch', perHour: 3 },
        { from: 'muse-2', to: 'commander', kind: 'report', perHour: 2 },
        { from: 'commander', to: 'muse-4', kind: 'dispatch' },
        { from: 'muse-1', to: 'p-fb', kind: 'assign' },
        { from: 'muse-7', to: 'p-fb', kind: 'assign' },
        { from: 'muse-12', to: 'p-dcard', kind: 'assign' },
      ], events: [] };
  }
  function bigTasks() {
    return { visible: true, items: [
      { id: 't-951', title: '寫程式 A', status: 'coding', coder: 'muse-1', reviewer: 'muse-2' },
      { id: 't-952', title: '等合併的修復', status: 'reviewing', coder: 'muse-4', reviewer: 'muse-2' },
      { id: 't-953', title: '自己寫自己驗', status: 'coding', coder: 'muse-6', reviewer: 'muse-6' },
      { id: 't-954', title: '驗證', status: 'verifying', coder: 'muse-8', reviewer: 'muse-9' },
    ] };
  }

  test('portrait: 31 agents keep readable spheres at 336 wide (board 311 fix)', () => {
    const H = hub(), s = bigSnap(), t = bigTasks();
    const port = plain(H.layout(s, 'muse-11', 0, t, { portrait: true, gapPct: 20 / 336 * 100 }));
    // 球面＝外框的 62%（.ag-sphere inset 19%）；舊版方形舞台＋等距環：平均 6.6px、最小 3.0px，
    // 這個測試在舊版上失敗（反例），新版通過。
    const ds = Object.entries(port).filter(([id, p]) => p && typeof p.d === 'number' && p.ring === 1 && !p.mergedInto)
      .map(([, p]) => p.d);
    expect(ds.length).toBe(30);
    const mean = ds.reduce((a, b) => a + b, 0) / ds.length, min = Math.min(...ds);
    expect(mean * 0.62 / 100 * 336).toBeGreaterThanOrEqual(11);
    expect(min * 0.62 / 100 * 336).toBeGreaterThanOrEqual(6.5);
    expect(H.minGapPx(port, 336).minPx).toBeGreaterThanOrEqual(20 - 1e-6);
    expect(port['muse-11'].d / mean).toBeCloseTo(3, 1);
    expect(port.ar).toBeCloseTo(1.8, 5);
    expect(port.orbits.length).toBeGreaterThanOrEqual(3);
  });

  test('portrait: idle sits outermost (8-node and 22-node)', () => {
    const H = hub(), s = snap(), t = tasks();
    const p8 = plain(H.layout(s, null, 0, t, { portrait: true, gapPct: 20 / 336 * 100 }));
    expect(p8['muse-3'].orad).toBeGreaterThan(p8['muse-1'].orad);
    expect(p8['muse-5'].orad).toBeGreaterThan(p8['muse-2'].orad);
    const nodes22 = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' }];
    for (let i = 1; i <= 22; i++) {
      nodes22.push({ id: 'muse-' + i, kind: 'agent', label: 'muse-' + i, status: 'working', group: 'Muse',
        work: { done24h: 9, unit: '件' } });
    }
    const s22 = { v: 1, asOf: NOW, nodes: nodes22, links: [], events: [] };
    const t22 = { visible: true, items: [{ id: 't-911', title: '寫程式', status: 'coding', coder: 'muse-1', reviewer: 'muse-2' }] };
    const p22 = plain(H.layout(s22, null, 0, t22, { portrait: true, gapPct: 20 / 336 * 100 }));
    expect(p22['muse-22'].orad).toBeGreaterThan(p22['muse-1'].orad);
  });

  test('portrait: same orbit, the chattier planet sits closer to the sun (8-node)', () => {
    const H = hub(), s = snap(), t = tasks();
    const port = plain(H.layout(s, null, 0, t, { portrait: true, gapPct: 20 / 336 * 100 }));
    expect(port['muse-1'].orbit).toBe(port['muse-6'].orbit);
    expect(port['muse-1'].orad).toBeLessThan(port['muse-6'].orad);
  });

  test('portrait: stage carries is-portrait, stylesheet makes it tall and shows names', () => {
    const H = hub(), s = snap(), t = tasks();
    const html = H.pageHtml(s, '', t, null, 'hub', undefined, { portrait: true });
    expect(html).toContain('ag-stage is-portrait');
    const css = readShared('agents-constellation.css');
    expect(css).toContain('.ag-stage.is-portrait{aspect-ratio:1/1.8}');
    expect(css).toContain('.ag-stage.is-portrait .ag-name.nk-agent:not(.is-off){display:flex}');
    // :not(.is-off) 不可少：沒有它，這條 (0,5,0) 蓋過 .ag-name.is-off (0,2,0)，arrange() 收起的
    // 名字全部重新顯示、中心疊成一團（2026-12-19 實測：28/31 被標 is-off 卻仍顯示）。
    expect(css).not.toContain('.ag-stage.is-portrait .ag-name.nk-agent{display:flex}');
  });

  test('portrait: the in-sphere second line (nt-u, 剩%) is hidden, only the short code stays', () => {
    // 13px 球上「M16／剩 98%」兩行比球寬、左右鄰球的字互疊，還壓到太陽下的 holder 名稱；
    // 用量狀態仍由外圈細弧看，剩 10% 以下的紅字在圓旁名稱處留著（目標圖同款）。
    const css = readShared('agents-constellation.css');
    expect(css).toContain('.ag-stage.is-portrait .ag-nt i.nt-u{display:none}');
  });

  test('portrait: the holder name under the sun sits on a dark pill (target image)', () => {
    // 太陽下的「M11 總指揮／值班」約 110px 寬、貼著內圈球的字，目標圖同款是深色藥丸底；
    // 只蓋軌道線，不壓球。電腦版不動（規則限 is-portrait）。
    const css = readShared('agents-constellation.css');
    expect(css).toContain('.ag-stage.is-portrait .ag-name.is-holder-name{background:rgba(4,7,13,.88);border-radius:999px;padding:2px 8px}');
  });

  test('portrait: agent names beside the ball are short (M1), desktop keeps the full label', () => {
    const H = hub(), s = snap(), t = tasks();
    // 目標圖寫法：M16、M5 剩 2% ＋10億、M11 總指揮／值班——全名 muse-16 在 334px 舞台上約 55px 寬、
    // 31 顆一擺就互疊；簡稱約 22px，擺不下的仍由 arrange() 收起。
    const port = H.pageHtml(s, '', t, null, 'hub', undefined, { portrait: true });
    expect(nameSpan(port, 'muse-1')).toContain('<b>M1</b>');
    expect(nameSpan(port, 'muse-1')).not.toContain('<b>muse-1</b>');
    expect(nameSpan(port, 'muse-6')).toContain('<b>M6</b>');
    // Dot 不是 muse-N：簡稱不動它；方塊（FB／工作總站）也不縮寫。
    expect(nameSpan(port, 'dot')).toContain('<b>Dot</b>');
    expect(nameSpan(port, 'p-fb')).toContain('<b>FB</b>');
    // 電腦版照舊用全名。
    const desk = H.pageHtml(s, '', t, null, 'hub');
    expect(nameSpan(desk, 'muse-1')).toContain('<b>muse-1</b>');
    expect(nameSpan(desk, 'muse-1')).not.toContain('<b>M1</b>');
  });
});

describe('battery verdict: will it last until reset (board 311 default 6)', () => {
  function battSnap(leftPct) {
    const s = snap();
    node(s, 'muse-1').usage = { leftPct, resetAt: NOW + 48 * HOUR };
    return s;
  }
  function history(pts) { return { points24h: pts }; }
  test('no history, one point, under an hour of history: honest not-enough-data', () => {
    const H = hub(), s = battSnap(50), batt = H.batteryOf(s.nodes);
    expect(H.batteryVerdict(s.nodes, batt, null, NOW)).toEqual({ ok: null, text: '資料不足（歷史序列讀不到，不編造）' });
    expect(H.batteryVerdict(s.nodes, batt, history([[NOW, 80]]), NOW).text).toContain('只有 1 筆');
    expect(H.batteryVerdict(s.nodes, batt, history([[NOW - 30 * 60000, 80], [NOW, 79]]), NOW).text).toContain('不足 1 小時');
  });
  test('falling slowly: lasts; falling fast: does not; flat or rising: lasts', () => {
    const H = hub();
    const slow = battSnap(50), slowBatt = H.batteryOf(slow.nodes);
    const vSlow = H.batteryVerdict(slow.nodes, slowBatt, history([[NOW - 24 * HOUR, 80], [NOW - 12 * HOUR, 78], [NOW, 76]]), NOW);
    expect(vSlow.ok).toBe(true);
    expect(vSlow.text).toContain('撐得到');
    expect(vSlow.text).toContain('重設');
    const fast = battSnap(20), fastBatt = H.batteryOf(fast.nodes);
    const vFast = H.batteryVerdict(fast.nodes, fastBatt, history([[NOW - 24 * HOUR, 80], [NOW, 40]]), NOW);
    expect(vFast.ok).toBe(false);
    expect(vFast.text).toContain('撐不到');
    const flat = battSnap(50), flatBatt = H.batteryOf(flat.nodes);
    const vFlat = H.batteryVerdict(flat.nodes, flatBatt, history([[NOW - 24 * HOUR, 60], [NOW, 60]]), NOW);
    expect(vFlat.ok).toBe(true);
    expect(vFlat.text).toContain('沒有下降');
  });
  test('no reset time: honest not-enough-data, never invented', () => {
    const H = hub(), s = snap();
    const batt = H.batteryOf(s.nodes);
    const v = H.batteryVerdict(s.nodes, batt, history([[NOW - 24 * HOUR, 80], [NOW, 76]]), NOW);
    expect(v.ok).toBeNull();
    expect(v.text).toContain('沒有重置時間');
  });
  test('pageHtml: the verdict line sits under the battery button, never inside it', () => {
    const H = hub(), s = battSnap(50);
    const html = H.pageHtml(s, '', tasks(), null, 'hub', undefined,
      { history: history([[NOW - 24 * HOUR, 80], [NOW, 76]]) });
    expect(html).toContain('<p class="ag-batt-v t-ok">照目前速度撐得到');
    const grab = h => h.match(/<button type="button" class="ag-batt[\s\S]*?<\/button>/)[0];
    expect(grab(html)).not.toContain('ag-batt-v');
    expect(grab(html)).not.toContain('撐得到');
    // 沒有歷史時：同一位置寫資料不足。
    const html2 = H.pageHtml(s, '', tasks(), null, 'hub');
    expect(html2).toContain('<p class="ag-batt-v t-dim">資料不足（歷史序列讀不到，不編造）</p>');
  });
});

describe('stylesheet for the 311 drawing (board 311)', () => {
  test('kind sphere colours, dimming, Dot ring, thin arcs, sun ring, flow dots, pair arcs, battery verdict, low tag', () => {
    const css = readShared('agents-constellation.css');
    for (const rule of ['.ag-node.wk-coding .ag-sphere', '.ag-node.wk-verify .ag-sphere', '.ag-node.wk-ops .ag-sphere',
      '.ag-node.wk-art .ag-sphere', '.ag-node.wk-idle .ag-sphere', '.ag-node.is-dim', '.ag-ringed',
      '.ag-arc.u-pale', '.ag-arc.u-yell', '.ag-arc.u-red', '.ag-sunring', '.ag-fdot.out', '.ag-fdot.in',
      '.ag-pairs', '.ag-pair', '.ag-batt-w', '.ag-batt-v', '.ag-name .ag-low']) {
      expect(css).toContain(rule);
    }
    expect(css).toMatch(/\.ag-arc\.u-pale[^{]*\{[^}]*stroke-width:2\.5/);
    // 種類色在 holder 太陽色之前，太陽色在卡住紅色之前（後寫的優先）。
    expect(css.indexOf('.ag-node.wk-coding .ag-sphere')).toBeLessThan(css.indexOf('.ag-node.is-holder .ag-sphere'));
    expect(css.indexOf('.ag-node.is-holder .ag-sphere')).toBeLessThan(css.indexOf('.ag-node.is-hot .ag-sphere'));
    // 光點在 reduced-motion 下藏起來（SMIL 不受 animation:none 管）。
    expect(css).toMatch(/@media \(prefers-reduced-motion:reduce\)\{[\s\S]*?\.ag-fdot\{display:none\}/);
    // 電池區塊不帶 animation（公開頁測試也禁 .ag-batt* 規則帶 animation）。
    expect(css).not.toContain('ag-batt-pulse');
    expect(css).not.toMatch(/\.ag-batt[^{]*\{[^}]*animation/);
  });
});

describe('mount: pitch keys, vertical drag, first frame, reduced motion (board 311 #11)', () => {
  function mount311({ mode = 'hub', taskList = null, reduced = false } = {}) {
    const callbacks = new Map(), events = new Map();
    let nextFrame = 1;
    const browser = {
      requestAnimationFrame(fn) { const id = nextFrame++; callbacks.set(id, fn); return id; },
      cancelAnimationFrame(id) { callbacks.delete(id); },
      matchMedia: () => ({ matches: reduced }),
    };
    class EpochDate extends Date { static now() { return NOW; } }
    vm.runInNewContext(readShared('agents-constellation.js'), { window: browser, Date: EpochDate });
    const H = browser.HubAgents, s = snap();
    const satellite = { style: {}, classList: { toggle() {} }, getAttribute: () => 'muse-1' };
    const stage = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
      addEventListener(type, fn) { events.set(type, fn); },
      removeEventListener(type) { events.delete(type); },
      classList: { add() {}, remove() {} },
    };
    const detail = { innerHTML: '' };
    const el = {
      querySelector: selector => selector === '.ag-stage' ? stage : selector === '.ag-detail' ? detail : null,
      querySelectorAll: selector => selector === '.ag-node' ? [satellite] : [],
      addEventListener() {}, removeEventListener() {},
    };
    const data = { snapshot: s };
    if (taskList) data.tasks = taskList;
    const dispose = H.mount(el, { mode, holder: null, data });
    function frame(time) {
      const [[id, fn]] = callbacks;
      callbacks.delete(id);
      fn(time);
    }
    return { H, s, frame, events, dispose, satellite, callbacks };
  }
  const tiltPos = (H, s, tiltK) => H.layout(s, null, 0, null, { tiltK })['muse-1'];

  test('ArrowDown makes the view rounder, ArrowUp makes it flatter', () => {
    const { H, s, frame, events, satellite, dispose } = mount311();
    frame(1000);
    events.get('keydown')({ key: 'ArrowDown' });
    expect(parseFloat(satellite.style.top)).toBeCloseTo(tiltPos(H, s, 1.05).y, 5);
    events.get('keydown')({ key: 'ArrowUp' });
    expect(parseFloat(satellite.style.top)).toBeCloseTo(tiltPos(H, s, 1).y, 5);
    dispose();
  });

  test('a mostly-vertical drag changes pitch instead of turning; a horizontal drag still turns', () => {
    const { H, s, frame, events, satellite, dispose } = mount311();
    frame(1000);
    events.get('pointerdown')({ button: 0, clientX: 0, clientY: -50 });
    events.get('pointermove')({ clientX: 0, clientY: 50 });
    events.get('pointerup')();
    // 往下拉 100px：俯角 ＋0.02，角度不動（還在 0°）。
    expect(parseFloat(satellite.style.top)).toBeCloseTo(tiltPos(H, s, 1.02).y, 5);
    expect(parseFloat(satellite.style.left)).toBeCloseTo(tiltPos(H, s, 1.02).x, 5);
    dispose();
  });

  test('with open cards, the first frame is the least-crowded angle', () => {
    const { H, s, frame, satellite, dispose } = mount311({ taskList: tasks() });
    const expected = H.bestOrbitOffset(s, null, tasks(), { portrait: false, gapPct: 14 / 756 * 100, tiltK: 1 });
    frame(1000);
    const p = H.layout(s, null, expected, tasks(), { portrait: false, gapPct: 14 / 756 * 100, tiltK: 1 })['muse-1'];
    expect(parseFloat(satellite.style.left)).toBeCloseTo(p.x, 5);
    expect(parseFloat(satellite.style.top)).toBeCloseTo(p.y, 5);
    dispose();
  });

  test('reduced motion: no animation frame is queued, the first frame is still laid out', () => {
    const { H, s, satellite, callbacks, dispose } = mount311({ reduced: true });
    expect(callbacks.size).toBe(0);
    const p = H.layout(s, null, 0)['muse-1'];
    expect(parseFloat(satellite.style.left)).toBeCloseTo(p.x, 5);
    expect(parseFloat(satellite.style.top)).toBeCloseTo(p.y, 5);
    dispose();
  });
});
