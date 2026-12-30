'use strict';
// 看板卡 1398：/host 端點的檔案狀態（ok/stale/missing/corrupt）與掛載位置。
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const hubHost = require('../../aihankapps-hub-host');

const NOW = 1_800_000_000_000;

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hub-host-'));
}
function write(dir, name, obj) {
  fs.writeFileSync(path.join(dir, name), typeof obj === 'string' ? obj : JSON.stringify(obj));
}

describe('hostPayload', () => {
  test('兩檔新鮮：ok，數字原樣帶出', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000 - 30, host: { cpuPct: 8 } });
    write(dir, 'history.json', { at: NOW / 1000 - 30, points5m: [], prev: { cpu: [1, 2] }, svcDaily: [] });
    const p = hubHost.hostPayload(dir, NOW);
    expect(p.state).toBe('ok');
    expect(p.stale).toBe(false);
    expect(p.now.host.cpuPct).toBe(8);
    expect(p.ageMs).toBe(30_000);
    expect(p.history.prev).toBeUndefined();
    expect(p.history.svcDaily).toBeUndefined();
  });

  test('資料停 6 分鐘：stale，標明最後時間、數字保留', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000 - 360, host: { cpuPct: 8 } });
    write(dir, 'history.json', { at: NOW / 1000 - 360, points5m: [] });
    const p = hubHost.hostPayload(dir, NOW);
    expect(p.state).toBe('stale');
    expect(p.stale).toBe(true);
    expect(p.updatedAt).toBe(NOW - 360_000);
    expect(p.now.host.cpuPct).toBe(8);
  });

  test('少一個檔：missing，不假裝有數字', () => {
    const dir = tmpDir();
    write(dir, 'history.json', { at: NOW / 1000, points5m: [] });
    const p = hubHost.hostPayload(dir, NOW);
    expect(p.state).toBe('missing');
    expect(p.now).toBeNull();
    expect(p.files.now.state).toBe('missing');
    expect(p.files.history.state).toBe('ok');
  });

  test('檔案壞掉：corrupt', () => {
    const dir = tmpDir();
    write(dir, 'now.json', '{not json');
    write(dir, 'history.json', { at: NOW / 1000, points5m: [] });
    const p = hubHost.hostPayload(dir, NOW);
    expect(p.state).toBe('corrupt');
    expect(p.now).toBeNull();
  });

  test('某一項讀不到：null 加原因原樣帶出，不變 0', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: null },
                             errors: { 'host.cpuPct': '第一次跑' } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [] });
    const p = hubHost.hostPayload(dir, NOW);
    expect(p.now.host.cpuPct).toBeNull();
    expect(p.now.errors['host.cpuPct']).toBe('第一次跑');
  });
});

describe('mount', () => {
  test('GET /host 回 payload；沒登入由主路由閘門擋（掛在 admin 閘門之後）', async () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: {} });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [] });
    const app = express();
    const api = express.Router();
    hubHost.mount(api, { dir, now: () => NOW });
    app.use('/api/aihankapps/hub', api);
    const res = await request(app).get('/api/aihankapps/hub/host');
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('ok');
  });

  test('主檔把 /host 掛在 admin 閘門之後、/services 旁邊（沒登入 401 由閘門負責）', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub.js'), 'utf8');
    const gate = src.indexOf('return adminOnly(req, res, next);');
    const mountAt = src.indexOf('hubHost.mount(api');
    expect(gate).toBeGreaterThan(-1);
    expect(mountAt).toBeGreaterThan(gate);
    expect(src).toContain("require('./aihankapps-hub-host')");
  });
});
