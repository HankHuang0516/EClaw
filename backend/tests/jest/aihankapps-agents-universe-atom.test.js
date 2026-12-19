/**
 * Agent 動態 3D 原子式宇宙（看板 #311；Hank 12/19 15:38 確認第四版目標圖，23:3x「你可以親自做嗎」）。
 * shared/agents-universe.js 的 modelFrom：真資料怎麼對應到軌道面、大小、遠近、用量弧、搭檔弧、電池。
 * Synthetic data only; every private-looking value here is made up.
 */
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SHARED = path.join(__dirname, '../../public/AiHankApps/shared');
const read = name => fs.readFileSync(path.join(SHARED, name), 'utf8');

function load() {
  const window = {};
  const ctx = { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, Map, isFinite, performance: { now: () => 0 } };
  vm.runInNewContext(read('agents-constellation.js'), ctx);
  vm.runInNewContext(read('agents-universe.js'), ctx);
  return window.HubUniverse;
}

const AS_OF = 1766000000000;
function data() {
  const n = (id, status, extra) => ({ id, kind: 'agent', label: id.replace('muse-', 'Muse '), status, ...extra });
  return {
    holder: 'muse-11',
    snapshot: {
      v: 1, asOf: AS_OF,
      nodes: [
        { id: 'commander', kind: 'commander', label: '總指揮', status: 'working' },
        n('muse-11', 'working', { usage: { leftPct: 42, resetAt: AS_OF + 86400e3 } }),
        n('dot', 'working', { label: 'Dot', work: { done24h: 2 } }),
        n('muse-1', 'working', { usage: { leftPct: 7, extraLeft: 1.2e9 }, work: { done24h: 40, donePerHour: 2.4 } }),
        n('muse-2', 'working', { usage: { leftPct: 80 }, work: { done24h: 0 } }),
        n('muse-3', 'stuck', { usage: { leftPct: 55 } }),
        n('muse-4', 'resting', { usage: { leftPct: 0 }, revive: { pct: 60 } }),
        n('muse-5', 'idle', {}),
        n('muse-6', 'working', {}),
        { id: 'wishlist', kind: 'platform', label: 'Wishlist', status: 'working' },
      ],
      links: [
        { from: 'commander', to: 'muse-1', kind: 'dispatch', perHour: 5 },
        { from: 'muse-1', to: 'commander', kind: 'report', perHour: 3 },
        { from: 'muse-6', to: 'wishlist', kind: 'assign', perHour: 1 },
      ],
      events: [],
    },
    tasks: { items: [
      { id: 1, status: 'coding', coder: 'muse-1', kind: 'code' },
      { id: 2, status: 'verifying', coder: 'muse-1', reviewer: 'muse-2' },
      { id: 3, status: 'claimed', claimedBy: 'muse-3', kind: 'video' },
      { id: 4, status: 'accepted', coder: 'muse-5', reviewer: 'muse-6' },
    ] },
  };
}

describe('modelFrom：真資料 → 原子式星圖', () => {
  const U = load();
  const m = U.model(data(), { mode: 'hub' });
  const by = id => m.agents.find(a => a.id === id);

  test('太陽是值班，不當星球；平台、總指揮節點不畫成星球', () => {
    expect(m.agents.map(a => a.id).sort()).toEqual(['dot', 'muse-1', 'muse-2', 'muse-3', 'muse-4', 'muse-5', 'muse-6']);
    expect(m.sunName).toBe('Muse 11 · 總指揮／值班');
    expect(m.sunShort).toBe('M11 總指揮／值班');
    expect(m.boss).toEqual({ left: 42, extra: 0, resting: false });
  });

  test('軌道面＝在做哪類工作：驗證中的驗的人＞寫程式的寫的人＞平台上架；結案的卡不算', () => {
    expect(by('muse-1').line).toBe('code');
    expect(by('muse-2').line).toBe('verify');
    expect(by('muse-3').line).toBe('art');
    expect(by('muse-6').line).toBe('ops');
    expect(by('muse-5').line).toBe('idle');
    expect(by('muse-3').stuck).toBe(true);
    expect(by('muse-3').kind).toBe('lava');
  });

  test('大小＝24 小時工作量、衛星＝每小時完成數（最多 6）、Dot 最大有環', () => {
    expect(by('muse-1').size).toBeGreaterThan(by('muse-2').size);
    expect(by('muse-1').perHour).toBe(2);
    expect(by('dot').dot).toBe(true);
    expect(by('dot').size).toBe(1);
    expect(by('dot').usage).toBeNull();
  });

  test('光束：派工往外、回報往內，取跟總指揮／值班的聯絡次數；聯絡越多越內圈', () => {
    expect(by('muse-1').out).toBe(5);
    expect(by('muse-1').inn).toBe(3);
    const active = m.agents.filter(a => !a.idle);
    expect(by('muse-1').rank).toBe(0);                 // 聯絡最多：排第一，它那一圈依整圈平均排內外
    expect(by('muse-1').R).toBeLessThan(by('muse-6').R);
    expect(by('muse-5').R).toBeGreaterThan(Math.max(...active.map(a => a.R)) - 1e-9);
  });

  test('用量細弧、額外符元、充電中的紫弧照中樞的資料（extraOf／revive），不另外算', () => {
    expect(by('muse-1').usage).toMatchObject({ left: 7, extraText: '12億' });
    expect(by('muse-4').usage).toMatchObject({ left: 0, resting: true, revive: 0.6 });
  });

  test('搭檔虛線弧＝同一張卡在審查／驗證的寫的人和驗的人', () => {
    expect(m.pairs.map(p => [p.a.id, p.b.id])).toEqual([['muse-1', 'muse-2']]);
  });

  test('右上角電池跟中樞同一個總電量公式', () => {
    const H = (() => { const window = {}; vm.runInNewContext(read('agents-constellation.js'), { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite }); return window.HubAgents; })();
    const b = H.batteryOf(data().snapshot.nodes);
    expect(m.battPct).toBe(Math.round(b.pct));
  });

  test('公開頁：沒有個別用量、額外符元、搭檔弧，也不畫太陽的用量弧', () => {
    const p = U.model(data(), { mode: 'public' });
    expect(p.agents.every(a => a.usage === null)).toBe(true);
    expect(p.pairs).toEqual([]);
    expect(p.boss).toBeNull();
  });

  test('手機一圈最多 2 顆、電腦最多 3 顆（星球不能靠太近）', () => {
    const many = data();
    for (let i = 20; i < 30; i++) many.snapshot.nodes.push({ id: 'muse-' + i, kind: 'agent', label: 'Muse ' + i, status: 'working' });
    for (const phone of [false, true]) {
      const mm = U.model(many, { mode: 'hub', phone });
      const per = new Map();
      for (const a of mm.agents) if (!a.idle) per.set(a.ringRef, (per.get(a.ringRef) || 0) + 1);
      expect(Math.max(...per.values())).toBeLessThanOrEqual(phone ? 2 : 3);
    }
  });
});

describe('接到頁面', () => {
  test('兩頁都載入宇宙星圖；沒有畫布能力（測試環境）時照舊用平面星圖', () => {
    const js = read('agents-constellation.js');
    expect(js).toContain("typeof window.CanvasRenderingContext2D === 'function'");
    expect(js).toContain('U.mount(canvasEl');
    expect(read('agents-constellation.css')).toContain('.ag-has-uni .ag-stage-wrap>.ag-stage{display:none}');
  });
});
