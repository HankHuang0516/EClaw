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

  test('layout with an orbit angle rotates the whole picture rigidly: radii and gaps unchanged', () => {
    const H = hub();
    const s = snap();
    const a = plain(H.layout(s, 'muse-2', 0));
    const b = plain(H.layout(s, 'muse-2', 90));
    const ids = ['dot', 'muse-1', 'muse-2', 'muse-3', 'p-fb', 'console'];
    for (const id of ids) {
      const ra = Math.hypot(a[id].x - 50, a[id].y - 50);
      const rb = Math.hypot(b[id].x - 50, b[id].y - 50);
      expect(close(ra, rb)).toBe(true);
      const r = H.rotatePoint(a[id].x, a[id].y, 90);
      expect(close(r.x, b[id].x) && close(r.y, b[id].y)).toBe(true);
    }
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const da = Math.hypot(a[ids[i]].x - a[ids[j]].x, a[ids[i]].y - a[ids[j]].y);
      const db = Math.hypot(b[ids[i]].x - b[ids[j]].x, b[ids[i]].y - b[ids[j]].y);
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
