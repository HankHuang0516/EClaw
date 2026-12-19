/**
 * Agent 動態宇宙 3D 背景（看板 #230，Hank #183/#187 定案）。
 * 中心恆星單一合併圓、兩處同圖、軌道慢速繞行、拖曳旋轉、reduced-motion 停轉。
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

function hub() {
  const window = {};
  vm.runInNewContext(readShared('agents-constellation.js'),
    { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite });
  return window.HubAgents;
}

function snap(extraCommanders) {
  const nodes = [
    { id: 'commander', kind: 'commander', label: '總指揮', status: 'working' },
    { id: 'dot', kind: 'agent', label: 'Dot', status: 'working', group: 'Dot', work: { done24h: 3, unit: '批' } },
    { id: 'muse-1', kind: 'agent', label: 'muse-1', status: 'working', group: 'Muse', usage: { leftPct: 23 }, work: { done24h: 9, unit: '件' } },
    { id: 'muse-2', kind: 'agent', label: 'muse-2', status: 'waiting', group: 'Muse' },
    { id: 'muse-3', kind: 'agent', label: 'muse-3', status: 'stuck', group: 'Muse', usage: { leftPct: 0 } },
    { id: 'p-fb', kind: 'platform', label: 'FB', status: 'ok', work: { done24h: 12, unit: '件' } },
    { id: 'console', kind: 'tool', label: '工作總站', status: 'ok', work: { done24h: 210, unit: '張' } },
  ];
  for (let i = 0; i < (extraCommanders || 0); i++) {
    nodes.push({ id: 'commander-' + (i + 2), kind: 'commander', label: '總指揮' + (i + 2), status: 'working' });
  }
  return { v: 1, asOf: NOW, nodes,
    links: [{ from: 'commander', to: 'muse-2', kind: 'dispatch', perHour: 3 }, { from: 'muse-1', to: 'p-fb', kind: 'assign' }],
    events: [] };
}

// 注意：正則要收到整個開標籤（含 aria-label）才驗得到「總指揮/值班」；只收到 style 一半會永遠驗不到。
const centreButtons = html => (html.match(/<button type="button" class="ag-node[^>]*style="left:50\.00%;top:50\.00%[^>]*>/g) || []);
const cmdButtons = html => (html.match(/class="ag-node ag-cmd/g) || []).length;
const close = (a, b) => Math.abs(a - b) < 0.01;

describe('the centre star is one merged circle (board 230 #1)', () => {
  test('centerStar: holder is the star, commander merged in; empty seat falls back to the commander', () => {
    const H = hub();
    const s = snap();
    expect(H.centerStar(s, 'muse-2')).toEqual({ centerId: 'muse-2', commanderId: 'commander', holderId: 'muse-2',
      commanderLabel: '總指揮', holderLabel: 'muse-2', emptySeat: false, merged: true });
    expect(H.centerStar(s, null)).toEqual({ centerId: 'commander', commanderId: 'commander', holderId: null,
      commanderLabel: '總指揮', holderLabel: null, emptySeat: true, merged: false });
    expect(H.centerStar(s, 'muse-9')).toEqual({ centerId: 'commander', commanderId: 'commander', holderId: null,
      commanderLabel: '總指揮', holderLabel: null, emptySeat: true, merged: false });
  });

  test('layout with a holder: exactly one node at the centre, commander merged into it, aria and detail name the duty', () => {
    const H = hub();
    const s = snap();
    const pos = plain(H.layout(s, 'muse-2'));
    const atCentre = Object.entries(pos).filter(([id, p]) => p.x === 50 && p.y === 50 && !p.mergedInto);
    expect(atCentre.map(([id]) => id)).toEqual(['muse-2']);
    expect(pos.commander.mergedInto).toBe('muse-2');
    expect(pos['muse-2'].holder).toBe(true);
    expect(pos.centerHolder).toBe('muse-2');
    const html = H.pageHtml(s, '', { visible: true, items: [] }, 'muse-2');
    expect(centreButtons(html).length).toBe(1);
    expect(centreButtons(html)[0]).toContain('總指揮/值班');
    expect(cmdButtons(html)).toBe(0);
    expect(H.overviewDetail(s, 'muse-2')).toContain('<span>值班</span><b>muse-2 總指揮/值班</b>');
  });

  test('two commander nodes still draw one centre circle (old code drew the second at 59%)', () => {
    const H = hub();
    const s = snap(1);
    const pos = plain(H.layout(s, 'muse-2'));
    expect(pos['commander-2'].mergedInto).toBe('muse-2');
    const html = H.pageHtml(s, '', { visible: true, items: [] }, 'muse-2');
    expect(centreButtons(html).length).toBe(1);
    expect(cmdButtons(html)).toBe(0);
    const posNoHolder = plain(H.layout(s, null));
    expect(posNoHolder['commander-2'].mergedInto).toBe('commander');
    expect(cmdButtons(H.pageHtml(s, '', { visible: true, items: [] }, null))).toBe(1);
  });

  test('when the duty changes, the star follows: new holder at the centre, old holder back on the ring', () => {
    const H = hub();
    const s = snap();
    s.nodes.push({ id: 'muse-5', kind: 'agent', label: 'muse-5', status: 'working', group: 'Muse' });
    const a = plain(H.layout(s, 'muse-2'));
    const b = plain(H.layout(s, 'muse-5'));
    expect([a['muse-2'].x, a['muse-2'].y]).toEqual([50, 50]);
    expect([b['muse-5'].x, b['muse-5'].y]).toEqual([50, 50]);
    expect(b['muse-2'].x !== 50 || b['muse-2'].y !== 50).toBe(true);
    expect(b.commander.mergedInto).toBe('muse-5');
    expect(b.centerHolder).toBe('muse-5');
  });

  test('empty seat: commander alone at the centre and the overview says 空席', () => {
    const H = hub();
    const s = snap();
    const pos = plain(H.layout(s, null));
    expect([pos.commander.x, pos.commander.y]).toEqual([50, 50]);
    expect(H.overviewDetail(s, null)).toContain('<span>值班</span><b>空席</b>');
    expect(H.overviewDetail(s, 'muse-9')).toContain('<span>值班</span><b>空席</b>');
  });
});

describe('slow orbit (board 230 #3)', () => {
  test('rotatePoint turns around the centre (50,50)', () => {
    const H = hub();
    expect([H.rotatePoint(76, 50, 90).x, H.rotatePoint(76, 50, 90).y].map(v => Math.round(v * 100) / 100)).toEqual([50, 76]);
    expect([H.rotatePoint(50, 24, 90).x, H.rotatePoint(50, 24, 90).y].map(v => Math.round(v * 100) / 100)).toEqual([76, 50]);
    expect(H.rotatePoint(76, 50, 0)).toEqual({ x: 76, y: 50 });
    const full = H.rotatePoint(76, 50, 360);
    expect(close(full.x, 76) && close(full.y, 50)).toBe(true);
    const back = H.rotatePoint(76, 50, -90);
    expect(close(back.x, 50) && close(back.y, 24)).toBe(true);
  });

  test('layout with an orbit angle rotates the whole picture rigidly on its tilted plane: plane radii and gaps unchanged', () => {
    const H = hub();
    const s = snap();
    const a = plain(H.layout(s, 'muse-2', 0));
    const b = plain(H.layout(s, 'muse-2', 90));
    const ids = ['dot', 'muse-1', 'muse-2', 'muse-3', 'p-fb', 'console'];
    // 太陽系透視（看板 #289）：畫面 y 壓縮 TILT，所以畫面半徑／畫面距離會隨轉角變；軌道面上的
    // 半徑與兩兩距離不變——把畫面 y 解壓（除以 TILT）還原成平面座標再比（舊版直接比畫面距離）。
    const tilt = H.perspective.tilt;
    const plane = p => ({ x: p.x, y: 50 + (p.y - 50) / tilt });
    for (const id of ids) {
      const pa = plane(a[id]), pb = plane(b[id]);
      const ra = Math.hypot(pa.x - 50, pa.y - 50);
      const rb = Math.hypot(pb.x - 50, pb.y - 50);
      expect(close(ra, rb)).toBe(true);
      const r = H.rotatePoint(pa.x, pa.y, 90);
      expect(close(r.x, pb.x) && close(r.y, pb.y)).toBe(true);
    }
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const pa = plane(a[ids[i]]), pb = plane(a[ids[j]]), qa = plane(b[ids[i]]), qb = plane(b[ids[j]]);
      const da = Math.hypot(pa.x - pb.x, pa.y - pb.y);
      const db = Math.hypot(qa.x - qb.x, qa.y - qb.y);
      expect(close(da, db)).toBe(true);
    }
    // the centre star does not move
    expect([b['muse-2'].x, b['muse-2'].y]).toEqual([50, 50]);
  });

  test('labels follow the orbit: the inward side flips after half a turn', () => {
    const H = hub();
    const s = snap();
    for (let i = 4; i <= 10; i++) s.nodes.push({ id: 'muse-' + i, kind: 'agent', label: 'muse-' + i, status: 'working', group: 'Muse' });
    const a = plain(H.layout(s, 'muse-2', 0));
    const b = plain(H.layout(s, 'muse-2', 180));
    // Dot 在環頂（-90°）：字貼在圓下方；轉半圈後（90°）字改貼在圓上方
    expect(a.dot.cap.k).toBe('t');
    expect(b.dot.cap.k).toBe('b');
  });

  test('dragDelta takes the short way across ±180', () => {
    const H = hub();
    expect(H.dragDelta(170, -170)).toBe(20);
    expect(H.dragDelta(-170, 170)).toBe(-20);
    expect(H.dragDelta(10, 30)).toBe(20);
    expect(H.dragDelta(350, 10)).toBe(20);
    expect(H.dragDelta(0, 0)).toBe(0);
  });
});

describe('the space canvas (board 230 #2/#6)', () => {
  test('spaceStars is deterministic: same sky on both pages, three parallax layers', () => {
    const H = hub();
    const a = plain(H.spaceStars(150));
    const b = plain(H.spaceStars(150));
    expect(a).toEqual(b);
    expect(a.length).toBe(150);
    expect(new Set(a.map(s => s.layer))).toEqual(new Set([1, 2, 3]));
    for (const s of a) {
      expect(s.x >= 0 && s.x <= 100 && s.y >= 0 && s.y <= 100).toBe(true);
      expect(s.r).toBeGreaterThan(0);
      expect(s.a > 0 && s.a <= 1).toBe(true);
    }
    expect(H.spaceStars(0)).toEqual([]);
    expect(H.spaceStars(9999).length).toBe(400);
  });

  test('paintSpace draws the sky, and silently skips a canvas it cannot use', () => {
    const H = hub();
    const calls = [];
    const grad = { addColorStop() {} };
    const ctx = {
      clearRect() { calls.push('clear'); },
      createRadialGradient() { calls.push('grad'); return grad; },
      fillRect() { calls.push('fill'); },
      beginPath() {},
      arc() { calls.push('star'); },
      fill() {},
    };
    const canvas = { width: 0, height: 0, getContext: () => ctx };
    expect(H.paintSpace(canvas, 30, 780, 780)).toBe(true);
    expect(calls).toContain('clear');
    expect(calls.filter(c => c === 'star').length).toBe(150);
    expect(canvas.width).toBe(780);
    expect(H.paintSpace({ getContext: () => null }, 0, 100, 100)).toBe(false);
    expect(H.paintSpace(null, 0, 100, 100)).toBe(false);
    expect(H.paintSpace(canvas, 0, 0, 0)).toBe(false);
  });

  test('both pages carry the same space canvas and the same centre button', () => {
    const H = hub();
    const s = snap();
    const hubHtml = H.pageHtml(s, '', { visible: true, items: [] }, 'muse-2');
    const pubHtml = H.pageHtml(s, '', { visible: true, items: [] }, 'muse-2', 'public');
    expect(hubHtml).toContain('<canvas class="ag-space" aria-hidden="true"></canvas>');
    expect(pubHtml).toContain('<canvas class="ag-space" aria-hidden="true"></canvas>');
    expect(centreButtons(hubHtml)).toEqual(centreButtons(pubHtml));
    expect(hubHtml).toContain('tabindex="0"');
    expect(hubHtml).toContain('aria-label="Agent 動態星圖"');
  });

  test('CSS: the canvas sits under the nodes and never takes events; drag cursor only when motion is allowed', () => {
    const css = readShared('agents-constellation.css');
    expect(css).toMatch(/\.ag-space\{position:absolute;inset:0;width:100%;height:100%;pointer-events:none\}/);
    expect(css).toContain('touch-action:pan-y');
    expect(css).toMatch(/@media \(prefers-reduced-motion:no-preference\)\{\.ag-stage\{cursor:grab\}\.ag-stage\.is-drag\{cursor:grabbing\}\}/);
    expect(css).toMatch(/\.ag-stage:focus-visible\{outline:2px solid #fde68a;outline-offset:3px\}/);
  });

  test('the drag and keyboard wiring is present in the shared renderer', () => {
    const js = readShared('agents-constellation.js');
    expect(js).toContain("stage.addEventListener('pointerdown', onPointerDown)");
    expect(js).toContain("stage.addEventListener('keydown', onStageKey)");
    expect(js).toContain("'ArrowLeft'");
    expect(js).toContain('prefers-reduced-motion: reduce');
  });
});

describe.each(['hub', 'public'])('orbit frame clock (%s)', mode => {
  function mountOrbit() {
    const callbacks = new Map(), events = new Map();
    let nextFrame = 1;
    const browser = {
      requestAnimationFrame(fn) { const id = nextFrame++; callbacks.set(id, fn); return id; },
      cancelAnimationFrame(id) { callbacks.delete(id); },
    };
    class EpochDate extends Date {
      static now() { return NOW; }
    }
    vm.runInNewContext(readShared('agents-constellation.js'), {window: browser, Date: EpochDate});
    const H = browser.HubAgents, s = snap();
    const satellite = {style: {}, classList: {toggle() {}}, getAttribute: () => 'muse-1'};
    const stage = {
      getBoundingClientRect: () => ({left: 0, top: 0, width: 0, height: 0}),
      addEventListener(type, fn) { events.set(type, fn); },
      removeEventListener(type) { events.delete(type); },
      classList: {add() {}, remove() {}},
    };
    const detail = {innerHTML: ''};
    const el = {
      querySelector: selector => selector === '.ag-stage' ? stage : selector === '.ag-detail' ? detail : null,
      querySelectorAll: selector => selector === '.ag-node' ? [satellite] : [],
      addEventListener() {}, removeEventListener() {},
    };
    const dispose = H.mount(el, {mode, holder: null, data: {snapshot: s}});
    function frame(time) {
      const [[id, fn]] = callbacks;
      callbacks.delete(id);
      fn(time);
    }
    function expectAngle(degrees) {
      const p = H.layout(s, null, degrees)['muse-1'];
      expect(parseFloat(satellite.style.left)).toBeCloseTo(p.x, 5);
      expect(parseFloat(satellite.style.top)).toBeCloseTo(p.y, 5);
    }
    return {frame, expectAngle, events, dispose};
  }

  test('left and right turn exactly 15 degrees across the next frame', () => {
    const {frame, expectAngle, events, dispose} = mountOrbit();
    frame(1000);
    events.get('keydown')({key: 'ArrowRight'});
    frame(1016);
    expectAngle(15);
    events.get('keydown')({key: 'ArrowLeft'});
    frame(1032);
    expectAngle(0);
    frame(2032);
    expectAngle(1);
    dispose();
  });

  test('quick drag and release between frames turns 90 degrees with no after-jump', () => {
    const {frame, expectAngle, events, dispose} = mountOrbit();
    frame(1000);
    events.get('pointerdown')({button: 0, clientX: 0, clientY: -50});
    events.get('pointermove')({clientX: 50, clientY: 0});
    events.get('pointerup')();
    frame(1016);
    expectAngle(90);
    frame(2016);
    expectAngle(91);
    dispose();
  });
});

describe('solar-system perspective (board 289 #1/#2)', () => {
  function agentSnap(count, doneFn) {
    const nodes = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' }];
    for (let i = 0; i < count; i++) {
      nodes.push({ id: 'muse-' + (i + 1), kind: 'agent', label: 'muse-' + (i + 1), status: 'working', group: 'Muse',
        work: { done24h: doneFn ? doneFn(i) : 9, unit: '件' } });
    }
    return { v: 1, asOf: NOW, nodes, links: [], events: [] };
  }

  test('sizeTier: three tiers by 24h workload, compressed at 21+ nodes, public tier fallback, default medium', () => {
    const H = hub();
    const n = done24h => ({ work: { done24h } });
    expect(H.sizeTier(n(0), false)).toBe(10);
    expect(H.sizeTier(n(1), false)).toBe(12);
    expect(H.sizeTier(n(29), false)).toBe(12);
    expect(H.sizeTier(n(30), false)).toBe(14);
    expect(H.sizeTier(n(100), false)).toBe(14);
    expect(H.sizeTier(n(0), true)).toBe(10);
    expect(H.sizeTier(n(1), true)).toBe(11);
    expect(H.sizeTier(n(30), true)).toBe(12);
    expect(H.sizeTier({ tier: 0 }, false)).toBe(10);
    expect(H.sizeTier({ tier: 1 }, false)).toBe(12);
    expect(H.sizeTier({ tier: 2 }, false)).toBe(14);
    expect(H.sizeTier({ tier: 2 }, true)).toBe(12);
    expect(H.sizeTier({}, false)).toBe(12);
    expect(H.sizeTier({ work: {} }, false)).toBe(12);
  });

  test('perspective: the orbit is an ellipse (y compressed by TILT), far nodes smaller and behind, near nodes bigger and in front', () => {
    const H = hub();
    const s = agentSnap(4);
    const pos = plain(H.layout(s, null, 0));
    const top = pos['muse-1'], right = pos['muse-2'], bottom = pos['muse-3'], left = pos['muse-4'];
    // 4 顆在環頂（-90°）、右（0°）、底（90°）、左（180°）：橢圓——頂底 y 離中心是 r*TILT，左右 x 離中心是 r
    expect(close(top.y, 50 - 26 * H.perspective.tilt)).toBe(true);
    expect(close(bottom.y, 50 + 26 * H.perspective.tilt)).toBe(true);
    expect(close(right.x, 50 + 26)).toBe(true);
    expect(close(left.x, 50 - 26)).toBe(true);
    // 遠近：頂部遠（小、z=2），底部近（大、z=3）；左右在中間深度，直徑介於頂底之間
    expect(top.d).toBeLessThan(bottom.d);
    expect(top.z).toBe(2);
    expect(bottom.z).toBe(3);
    expect(top.depth).toBeLessThan(bottom.depth);
    expect(right.d).toBeGreaterThan(top.d);
    expect(right.d).toBeLessThan(bottom.d);
    expect(right.z).toBe(3);
  });

  test('size order: large > medium > small on the same ring', () => {
    const H = hub();
    // 3 顆：muse-1 環頂（中檔）、muse-2／muse-3 對稱在同一深度（大／小），直徑只差在檔位
    const s = agentSnap(3, i => (i === 1 ? 100 : i === 2 ? 0 : 9));
    const pos = plain(H.layout(s, null, 0));
    expect(pos['muse-2'].d).toBeGreaterThan(pos['muse-1'].d);
    expect(pos['muse-1'].d).toBeGreaterThan(pos['muse-3'].d);
  });

  test('no overlap on screen for 1–30 agents, worst case all large; every circle stays inside the stage', () => {
    const H = hub();
    for (const count of [1, 2, 5, 8, 9, 13, 14, 20, 21, 25, 30]) {
      const s = agentSnap(count, () => 100);
      const pos = plain(H.layout(s, null, 0));
      const circles = Object.entries(pos).filter(([id, p]) => p.ring === 0 || p.ring === 1)
        .map(([id, p]) => ({ id, x: p.x, y: p.y, d: p.d }));
      for (let i = 0; i < circles.length; i++) for (let j = i + 1; j < circles.length; j++) {
        const dist = Math.hypot(circles[i].x - circles[j].x, circles[i].y - circles[j].y);
        expect(dist).toBeGreaterThanOrEqual((circles[i].d + circles[j].d) / 2 + 0.9);
      }
      for (const c of circles) {
        expect(c.x - c.d / 2).toBeGreaterThanOrEqual(-0.01);
        expect(c.x + c.d / 2).toBeLessThanOrEqual(100.01);
        expect(c.y - c.d / 2).toBeGreaterThanOrEqual(-0.01);
        expect(c.y + c.d / 2).toBeLessThanOrEqual(100.01);
      }
    }
  });

  test('CSS: orbit rings are ellipses, the sphere gradient and the heat styles exist, reduced-motion stops the pulse', () => {
    const H = hub();
    const css = readShared('agents-constellation.css');
    // 軌道圈的 y 壓縮必須與渲染器 TILT 同值，否則圈與節點軌道對不上
    const m = css.match(/\.ag-orbit\.o2\{[^}]*scale:1 ([0-9.]+)/);
    expect(m).not.toBeNull();
    expect(parseFloat(m[1])).toBeCloseTo(H.perspective.tilt, 5);
    expect(css).toContain('.ag-sphere{position:absolute;inset:19%');
    expect(css).toContain('radial-gradient(circle at var(--lx');
    expect(css).toContain('.ag-node.is-hot');
    expect(css).toContain('@keyframes ag-heat');
    // 熱光暈是 animation，reduced-motion 的全域規則把它停掉，只剩靜態紅色
    expect(css).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\.ag \*\{animation:none!important/);
  });

  test('the sphere highlight points toward the centre star and moves with the orbit', () => {
    const H = hub();
    const s = agentSnap(4);
    const html0 = H.pageHtml(s, '', { visible: true, items: [] }, null, 'hub');
    // 環頂的 muse-1：中心在正下方，高光該在節點框下半（--ly > 50%）；環底的 muse-3：中心在正上方（--ly < 50%）
    const btn = (html, id) => (html.match(new RegExp('<button[^>]*data-v="' + id + '"[^>]*>')) || [''])[0];
    const ly = b => parseFloat((b.match(/--ly:([\d.]+)%/) || [])[1]);
    expect(ly(btn(html0, 'muse-1'))).toBeGreaterThan(50);
    expect(ly(btn(html0, 'muse-3'))).toBeLessThan(50);
  });
});

describe('stuck nodes run hot red (board 289 #3)', () => {
  test('isHot: stuck and offline are hot, waiting and working are not', () => {
    const H = hub();
    expect(H.isHot({ status: 'stuck' })).toBe(true);
    expect(H.isHot({ status: 'offline' })).toBe(true);
    expect(H.isHot({ status: 'waiting' })).toBe(false);
    expect(H.isHot({ status: 'working' })).toBe(false);
    expect(H.isHot({})).toBe(false);
  });

  test('stuck and offline nodes get is-hot, waiting does not; aria, detail and legend say so; recovery removes it', () => {
    const H = hub();
    const s = snap();
    s.nodes.find(n => n.id === 'muse-3').status = 'stuck';
    s.nodes.push({ id: 'muse-4', kind: 'agent', label: 'muse-4', status: 'offline', group: 'Muse' });
    const btn = (html, id) => (html.match(new RegExp('<button[^>]*data-v="' + id + '"[^>]*>')) || [''])[0];
    let html = H.pageHtml(s, '', { visible: true, items: [] }, null);
    expect(btn(html, 'muse-3')).toContain('is-hot');
    expect(btn(html, 'muse-4')).toContain('is-hot');
    expect(btn(html, 'muse-2')).not.toContain('is-hot');
    expect(btn(html, 'muse-1')).not.toContain('is-hot');
    expect(btn(html, 'muse-3')).toContain('卡住，紅色發熱');
    expect(html).toContain('紅色發熱＝卡住');
    expect(H.nodeDetail(s, s.nodes.find(n => n.id === 'muse-3'))).toContain('紅色發熱');
    expect(H.overviewDetail(s, null, 'hub')).toContain('紅色發熱＝卡住');
    // 恢復：狀態改回 working，is-hot 消失
    s.nodes.find(n => n.id === 'muse-3').status = 'working';
    html = H.pageHtml(s, '', { visible: true, items: [] }, null);
    expect(btn(html, 'muse-3')).not.toContain('is-hot');
    expect(H.nodeDetail(s, s.nodes.find(n => n.id === 'muse-3'))).not.toContain('紅色發熱');
  });
});

describe('mini-satellites are average hourly completions (board 289 #4)', () => {
  test('satCount maps donePerHour to 0–6 satellites, rounding half up, null means unreadable', () => {
    const H = hub();
    const n = v => ({ work: { donePerHour: v } });
    expect(H.satCount(n(0))).toBe(0);
    expect(H.satCount(n(0.4))).toBe(0);
    expect(H.satCount(n(0.5))).toBe(1);
    expect(H.satCount(n(1))).toBe(1);
    expect(H.satCount(n(5.5))).toBe(6);
    expect(H.satCount(n(6))).toBe(6);
    expect(H.satCount(n(20))).toBe(6);
    expect(H.satCount({ work: { donePerHour: null } })).toBe(0);
    expect(H.satCount({ work: {} })).toBe(0);
    expect(H.satCount({})).toBe(0);
  });

  test('sats() renders exactly the satCount number of satellites, and none when unreadable', () => {
    const H = hub();
    const countSats = html => (html.match(/<i style="left:/g) || []).length;
    expect(countSats(H.sats({ work: { donePerHour: 2.6 } }))).toBe(3);
    expect(countSats(H.sats({ work: { donePerHour: 0.4 } }))).toBe(0);
    expect(countSats(H.sats({ work: { donePerHour: null } }))).toBe(0);
    expect(countSats(H.sats({ work: { done24h: 48 } }))).toBe(0);
    expect(H.sats({ work: { donePerHour: 0.4 } })).toBe('');
  });

  test('hub and public pageHtml render the same satellite count for the same snapshot', () => {
    const H = hub();
    const s = snap();
    s.nodes.find(n => n.id === 'muse-1').work.donePerHour = 2.6;
    s.nodes.find(n => n.id === 'muse-2').work = { donePerHour: 0.4 };
    s.nodes.find(n => n.id === 'muse-3').work = { donePerHour: null };
    const btnSats = (html, id) => {
      const m = html.match(new RegExp('<button[^>]*data-v="' + id + '"[^>]*>([\\s\\S]*?)</button>'));
      return m ? (m[1].match(/<i style="left:/g) || []).length : -1;
    };
    for (const mode of ['hub', 'public']) {
      const html = H.pageHtml(s, '', { visible: true, items: [] }, null, mode);
      expect(btnSats(html, 'muse-1')).toBe(3);
      expect(btnSats(html, 'muse-2')).toBe(0);
      expect(btnSats(html, 'muse-3')).toBe(0);
    }
    expect(H.pageHtml(s, '', { visible: true, items: [] }, null, 'hub')).toContain('小衛星＝平均每小時完成數');
    expect(H.pageHtml(s, '', { visible: true, items: [] }, null, 'public')).toContain('小衛星＝平均每小時完成數');
  });

  test('node detail shows 平均每小時 X.X 件（過去 24 小時共 Y 件）, or 讀不到', () => {
    const H = hub();
    const s = snap();
    const m1 = s.nodes.find(n => n.id === 'muse-1');
    m1.work.donePerHour = 2.6;
    expect(H.nodeDetail(s, m1)).toContain('2.6 件（過去 24 小時共 9 件）');
    const m2 = s.nodes.find(n => n.id === 'muse-2');
    m2.work = {};
    expect(H.nodeDetail(s, m2)).toContain('讀不到');
  });
});
