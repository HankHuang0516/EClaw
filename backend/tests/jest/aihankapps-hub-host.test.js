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
    expect(p.now.errors['host.cpuPct']).toBe('第一次跑，還沒有上一分鐘');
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

describe('Dot 複審 5 點', () => {
  test('1 history 缺/舊只標走勢，now 新鮮整體 ok、ageMs 對得上', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000 - 30, host: { cpuPct: 8 } });
    const p = hubHost.hostPayload(dir, NOW);
    expect(p.state).toBe('ok'); expect(p.ageMs).toBe(30_000);
    expect(p.files.history.state).toBe('missing'); expect(p.history).toBeNull();
    write(dir, 'history.json', { at: NOW / 1000 - 3600, points5m: [] });
    const p2 = hubHost.hostPayload(dir, NOW);
    expect(p2.state).toBe('ok'); expect(p2.files.history.state).toBe('stale');
  });
  test('2 未來>30秒/非數字/負數時間 corrupt；30秒內容許', () => {
    for (const at of [NOW / 1000 + 31, 'x', -5, null]) {
      const dir = tmpDir();
      write(dir, 'now.json', { at, host: {} });
      write(dir, 'history.json', { at: NOW / 1000, points5m: [] });
      expect(hubHost.hostPayload(dir, NOW).state).toBe('corrupt');
    }
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000 + 20, host: {} });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [] });
    expect(hubHost.hostPayload(dir, NOW).state).toBe('ok');
  });
  test('3 now 是 null/陣列/只有時間沒 host → corrupt 不丟錯、不影響 history', () => {
    for (const body of ['null', '[]', JSON.stringify({ at: NOW / 1000 })]) {
      const dir = tmpDir();
      write(dir, 'now.json', body);
      write(dir, 'history.json', { at: NOW / 1000, points5m: [{ at: 1, load1: 1 }] });
      const p = hubHost.hostPayload(dir, NOW);
      expect(p.state).toBe('corrupt'); expect(p.now).toBeNull();
      expect(p.files.history.state).toBe('ok'); expect(p.history.points5m).toHaveLength(1);
    }
  });
  test('4 只挑列出欄位，假欄位最外層與巢狀都不出現；errors 只送固定白話', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, hostAddress: 'x', providerAccount: 'y', unknownMetadata: { a: 1 },
      host: { cpuPct: 8, hostAddress: 'x' },
      services: { items: [{ name: 'a', memBytes: 1, unknownMetadata: 2 }], otherMemBytes: 3, providerAccount: 'y' },
      checks: { missingCount: 0, hostAddress: 'x' }, images: { imagesBytes: 1, unknownMetadata: 1 },
      events: [{ at: 1, text: 't', hostAddress: 'x' }],
      errors: { 'host.cpuPct': 'Permission denied /secret/path', 'x.y': '第一次跑，還沒有上一分鐘' } });
    write(dir, 'history.json', { at: NOW / 1000, unknownMetadata: 1,
      points5m: [{ at: 1, load1: 1, hostAddress: 'x' }], points1h: [] });
    const p = hubHost.hostPayload(dir, NOW);
    const s = JSON.stringify(p);
    for (const k of ['hostAddress', 'providerAccount', 'unknownMetadata', '/secret/path']) expect(s).not.toContain(k);
    expect(p.now.host.cpuPct).toBe(8);
    expect(Object.values(p.now.errors)).toEqual(expect.arrayContaining(['讀不到', '第一次跑，還沒有上一分鐘']));
  });
  test('5 實跑：沒登入 /host 401、警示唯讀金鑰讀不到 /host、/data 與 /services 照舊', async () => {
    const { createRouters } = require('../../aihankapps-hub');
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: {} });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [] });
    const key = 'k'.repeat(40), pool = { query: jest.fn() };
    const routers = createRouters({
      authMiddleware: (req, res, next) => req.get('x-test-role') === 'admin'
        ? next() : res.status(401).json({ success: false }),
      adminMiddleware: (req, res, next) => next(),
      getPool: () => pool, getAuthPool: () => pool, isReady: () => true,
      hostMonitorDir: dir, now: () => NOW, readKey: key,
    });
    const app = express();
    app.use('/api/aihankapps/hub', routers.api);
    expect((await request(app).get('/api/aihankapps/hub/host')).status).toBe(401);
    expect((await request(app).get('/api/aihankapps/hub/host')
      .set('Authorization', 'Bearer ' + key)).status).toBe(401);
    expect((await request(app).get('/api/aihankapps/hub/data')).status).toBe(401);
    const admin = { 'x-test-role': 'admin' };
    expect((await request(app).get('/api/aihankapps/hub/host').set(admin)).status).toBe(200);
    expect((await request(app).get('/api/aihankapps/hub/services').set(admin)).status).toBe(200);
  });
});
