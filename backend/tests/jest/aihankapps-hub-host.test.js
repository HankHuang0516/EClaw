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
    write(dir, 'history.json', { at: NOW / 1000 - 30, points5m: [], points1h: [], prev: { cpu: [1, 2] }, svcDaily: [] });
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
    write(dir, 'history.json', { at: NOW / 1000 - 360, points5m: [], points1h: [] });
    const p = hubHost.hostPayload(dir, NOW);
    expect(p.state).toBe('stale');
    expect(p.stale).toBe(true);
    expect(p.updatedAt).toBe(NOW - 360_000);
    expect(p.now.host.cpuPct).toBe(8);
  });

  test('少一個檔：missing，不假裝有數字', () => {
    const dir = tmpDir();
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
    const p = hubHost.hostPayload(dir, NOW);
    expect(p.state).toBe('missing');
    expect(p.now).toBeNull();
    expect(p.files.now.state).toBe('missing');
    expect(p.files.history.state).toBe('ok');
  });

  test('檔案壞掉：corrupt', () => {
    const dir = tmpDir();
    write(dir, 'now.json', '{not json');
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
    const p = hubHost.hostPayload(dir, NOW);
    expect(p.state).toBe('corrupt');
    expect(p.now).toBeNull();
  });

  test('某一項讀不到：null 加原因原樣帶出，不變 0', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: null },
                             errors: { 'host.cpuPct': '第一次跑' } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
    const p = hubHost.hostPayload(dir, NOW);
    expect(p.now.host.cpuPct).toBeNull();
    expect(p.now.errors['host.cpuPct']).toBe('第一次跑，還沒有上一分鐘');
  });
});

describe('mount', () => {
  test('GET /host 回 payload；沒登入由主路由閘門擋（掛在 admin 閘門之後）', async () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: 1 } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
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
    write(dir, 'history.json', { at: NOW / 1000 - 3600, points5m: [], points1h: [] });
    const p2 = hubHost.hostPayload(dir, NOW);
    expect(p2.state).toBe('ok'); expect(p2.files.history.state).toBe('stale');
  });
  test('2 未來>30秒/非數字/負數時間 corrupt；30秒內容許', () => {
    for (const at of [NOW / 1000 + 31, 'x', -5, null]) {
      const dir = tmpDir();
      write(dir, 'now.json', { at, host: { cpuPct: 1 } });
      write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
      expect(hubHost.hostPayload(dir, NOW).state).toBe('corrupt');
    }
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000 + 20, host: { cpuPct: 1 } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
    expect(hubHost.hostPayload(dir, NOW).state).toBe('ok');
  });
  test('3 now 是 null/陣列/只有時間沒 host → corrupt 不丟錯、不影響 history', () => {
    for (const body of ['null', '[]', JSON.stringify({ at: NOW / 1000 })]) {
      const dir = tmpDir();
      write(dir, 'now.json', body);
      write(dir, 'history.json', { at: NOW / 1000, points5m: [{ at: 1, load1: 1 }], points1h: [] });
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
    expect(Object.values(p.now.errors)).toEqual(['讀不到']);
  });
  test('5 實跑：沒登入 /host 401、警示唯讀金鑰讀不到 /host、/data 與 /services 照舊', async () => {
    const { createRouters } = require('../../aihankapps-hub');
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: 1 } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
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

describe('Dot 複審第3、4點', () => {
  test('3 空 host、history 缺走勢結構 → corrupt；真空走勢 ok；null 欄位保留', () => {
    let dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: {} });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
    expect(hubHost.hostPayload(dir, NOW).state).toBe('corrupt');
    dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: null } });
    write(dir, 'history.json', { at: NOW / 1000 });
    let p = hubHost.hostPayload(dir, NOW);
    expect(p.state).toBe('ok'); expect(p.now.host.cpuPct).toBeNull();
    expect(p.files.history.state).toBe('corrupt'); expect(p.history).toBeNull();
    dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: 1 } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: null, points1h: [] });
    expect(hubHost.hostPayload(dir, NOW).files.history.state).toBe('corrupt');
    dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: 1 } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
    p = hubHost.hostPayload(dir, NOW);
    expect(p.files.history.state).toBe('ok'); expect(p.history.points5m).toEqual([]);
  });
  test('4 數值欄位只收有限數字/null；errors 鍵只准核准欄位；白話文字清敏感內容', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000,
      host: { cpuPct: 'TEST-PRIVATE-VALUE', load1: 1.5 },
      services: { items: [{ name: 'svc', memBytes: 'x', cpuCores: 0.5 }] },
      events: [{ at: 1, service: 'svc', text: '連到 private.hostname.test 失敗' },
               { at: 2, service: 'svc', text: 'svc 換了新版' }],
      errors: { 'private.hostname.test': 'secret', 'host.cpuPct': '讀不到' } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [{ at: 1, load1: 'x', cpu: 3 }], points1h: [] });
    const p = hubHost.hostPayload(dir, NOW);
    const s = JSON.stringify(p);
    for (const k of ['TEST-PRIVATE-VALUE', 'private.hostname.test', 'secret']) expect(s).not.toContain(k);
    expect(p.now.host.cpuPct).toBeNull(); expect(p.now.host.load1).toBe(1.5);
    expect(p.now.services.items[0].memBytes).toBeNull();
    expect(p.history.points5m[0].load1).toBeNull(); expect(p.history.points5m[0].cpu).toBe(3);
    expect(Object.keys(p.now.errors)).toEqual(['host.cpuPct']);
    expect(p.now.events[0].text).toBe('svc 換了新版');
  });
});

describe('Dot 資料契約', () => {
  test('otherMemBytes 數字驗證、事件範本、實際欄位與讀不到原因保留', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: 1, updatedAt: NOW / 1000 },
      services: { updatedAt: NOW / 1000, otherMemBytes: 'TEST-PRIVATE-VALUE',
        items: [{ name: 'wishlist-db', state: 'running', memBytes: null, dbAt: NOW / 1000 }] },
      checks: { blackboxAt: null, missing: ['wishlist-db'], missingCount: 1 },
      images: { imagesBytes: null, updatedAt: NOW / 1000 },
      events: [{ at: 1, service: 'wishlist-db', text: 'sample.invalid 2001:db8::1' },
               { at: 2, service: 'wishlist-db', text: 'wishlist-db 換了新版' }],
      errors: { 'services.wishlist-db.memBytes': '讀不到 cgroup 記憶體',
                'checks.blackboxAt': '讀不到', 'images.imagesBytes': 'docker system df 沒有這一項' } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [{ at: 1, cpu: 3, cpuPeak: 9 }], points1h: [] });
    const p = hubHost.hostPayload(dir, NOW), s = JSON.stringify(p);
    for (const k of ['TEST-PRIVATE-VALUE', 'sample.invalid', '2001:db8']) expect(s).not.toContain(k);
    expect(p.now.services.otherMemBytes).toBeNull();
    expect(p.now.services.items[0].dbAt).toBe(NOW / 1000);
    expect(p.now.images.updatedAt).toBe(NOW / 1000);
    expect(p.now.checks.missing).toEqual(['wishlist-db']);
    expect(p.history.points5m[0].cpuPeak).toBe(9);
    expect(Object.keys(p.now.errors).sort()).toEqual(
      ['checks.blackboxAt', 'images.imagesBytes', 'services.wishlist-db.memBytes']);
    expect(p.now.events).toEqual([{ at: 2, service: 'wishlist-db', text: 'wishlist-db 換了新版' }]);
  });
  test('契約負控：services.net24h 錯誤原因保留、未知鍵剔除', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: 1 },
      errors: { 'services.net24h': '讀不到', 'services.otherMemBytes': '讀不到', 'x.unknown': '讀不到' } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
    const p = hubHost.hostPayload(dir, NOW);
    expect(p.now.errors).toEqual({ 'services.net24h': '讀不到', 'services.otherMemBytes': '讀不到' });
  });
});

describe('Mac 對帳三欄位（主機原檔欄位名）', () => {
  test('1 原因文字：沒有設記憶體上限、已累積 X 小時帶小時數，不變讀不到', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: 1, oomKills24h: null },
      services: { items: [{ name: 'eclaw', memLimitBytes: null, restarts24h: null }] },
      errors: { 'services.eclaw.memLimitBytes': '這個服務沒有設記憶體上限',
                'services.eclaw.restarts24h': '已累積 3.5 小時，目前累計 2，滿 23 小時才算近 24 小時',
                'host.oomKills24h': '已累積 3.5 小時，目前累計 11 次，滿 23 小時才算近 24 小時' } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
    const p = hubHost.hostPayload(dir, NOW);
    expect(p.now.errors['services.eclaw.memLimitBytes']).toBe('這個服務沒有設記憶體上限');
    expect(p.now.errors['services.eclaw.restarts24h']).toContain('已累積 3.5 小時');
    expect(p.now.errors['services.eclaw.restarts24h']).toContain('滿 23 小時才算近 24 小時');
    expect(p.now.errors['host.oomKills24h']).toContain('已累積 3.5 小時');
  });
  test('2 備份 bytes/drilled_at 對齊 size/restoreAt 送出', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: 1 },
      checks: { backups: [{ name: 'db', at: NOW / 1000 - 3600, bytes: 123456, drilled_at: NOW / 1000 - 86400 }] } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
    const b = hubHost.hostPayload(dir, NOW).now.checks.backups[0];
    expect(b.size).toBe(123456);
    expect(b.restoreAt).toBe(NOW / 1000 - 86400);
  });
  test('3 回歸只送 name/ok/at/passed，summary 接口自組固定句，why 原文不送', () => {
    const bad = ['database user QA_PRIVATE_DB', '執行指令 cat /tmp/QA_PRIVATE_CMD',
      '連線 2001:db8::1', '環境變數 QA_PRIVATE_ENV=VALUE', '登入者 QA_PRIVATE_USER', '連線 db.example'];
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: 1 },
      checks: { regress: [
        ...bad.map((why, i) => ({ name: 'bad' + i, ok: false, at: NOW / 1000 - 3600, passed: 41, why, summary: why })),
        { name: 'daily', ok: true, at: NOW / 1000 - 3600, passed: 41, why: '有 2 項失敗', summary: '舊摘要原文' },
        { name: 'nonum', ok: true, at: NOW / 1000 - 3600, passed: -1 },
        { name: 'unknown', ok: 'yes', at: NOW / 1000 - 3600, passed: 1.5 },
      ] } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
    const p = hubHost.hostPayload(dir, NOW);
    const out = JSON.stringify(p);
    for (const s of [...bad, 'QA_PRIVATE', '有 2 項失敗', '舊摘要原文']) expect(out).not.toContain(s);
    const rows = p.now.checks.regress;
    for (let i = 0; i < bad.length; i++) {
      expect(rows[i]).toEqual({ name: 'bad' + i, ok: false, at: NOW / 1000 - 3600, passed: 41,
        summary: '沒過，原因看主機紀錄' });
    }
    expect(rows[6]).toEqual({ name: 'daily', ok: true, at: NOW / 1000 - 3600, passed: 41, summary: '通過 41 項' });
    expect(rows[7].passed).toBeNull();
    expect(rows[7].summary).toBe('通過');
    expect(rows[8].passed).toBeNull();
    expect(rows[8].summary).toBeNull();
  });
});

describe('看板卡 1440 對外線路欄位', () => {
  test('points 三欄與 host.line 現在值放行，空值保留 null，未知鍵不送', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: 1,
      line: { updatedAt: NOW / 1000, hostAddress: 'x',
        lossPct: { cht: 100, cloudflare: null, google: 20, other: 1 },
        avgMs: { cht: null, cloudflare: 30, google: 90 },
        badSince: { cht: NOW / 1000 - 600, cloudflare: null, google: null } } },
      errors: { 'host.line.lossPct.cloudflare': '讀不到', 'host.line.unknown': '讀不到' } });
    write(dir, 'history.json', { at: NOW / 1000,
      points5m: [{ at: 1, lineLossCht: 100, lineLossCloudflare: null, lineLossGoogle: 20, hostAddress: 'x' }],
      points1h: [{ at: 1, lineLossCht: 80, lineLossCloudflare: 0, lineLossGoogle: null }] });
    const p = hubHost.hostPayload(dir, NOW), s = JSON.stringify(p);
    expect(p.history.points5m[0]).toEqual({ at: 1, lineLossCht: 100, lineLossCloudflare: null, lineLossGoogle: 20 });
    expect(p.history.points1h[0].lineLossCht).toBe(80);
    expect(p.now.host.line.lossPct).toEqual({ cht: 100, cloudflare: null, google: 20 });
    expect(p.now.host.line.avgMs.cht).toBeNull();
    expect(p.now.host.line.badSince.cht).toBe(NOW / 1000 - 600);
    expect(s).not.toContain('hostAddress');
    expect(Object.keys(p.now.errors)).toEqual(['host.line.lossPct.cloudflare']);
  });
  test('掉包超出 0～100 或非數字回 null，不假裝 0', () => {
    const dir = tmpDir();
    write(dir, 'now.json', { at: NOW / 1000, host: { cpuPct: 1,
      line: { lossPct: { cht: 150, cloudflare: 'x', google: -1 } } } });
    write(dir, 'history.json', { at: NOW / 1000, points5m: [], points1h: [] });
    expect(hubHost.hostPayload(dir, NOW).now.host.line.lossPct)
      .toEqual({ cht: null, cloudflare: null, google: null });
  });
});
